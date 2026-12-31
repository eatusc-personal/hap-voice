import { execFileSync, spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { config } from "../config"
import { resamplePcm16 } from "../audio/mulaw"
import { encodeWav } from "../audio/wav"

// whisper.cpp wants 16 kHz mono PCM WAV.
const WHISPER_RATE = 16000

/**
 * Keep the model loaded in a whisper-server of our own. Started once with the
 * phone app and restarted if it dies. Without it, every call still works through
 * whisper-cli, only slower; scripts/check-backup.mjs reports that.
 */
export function startWhisperServer(): void {
  const { whisperServer, whisperModel, whisperPort, whisperPortGuard } = config.stt
  if (!whisperPort) return
  let stopping = false
  let child: ReturnType<typeof spawn> | null = null
  const start = () => {
    try {
      if (whisperPortGuard) execFileSync(whisperPortGuard, [whisperPort], { stdio: "pipe", timeout: 10_000 })
    } catch (err) {
      console.error(`[stt] port ${whisperPort} refused, using whisper-cli:`, (err as Error).message)
      return
    }
    child = spawn(whisperServer, ["-m", whisperModel, "--host", "127.0.0.1", "--port", whisperPort, "-l", "en", "-nt", "-t", "4"], { stdio: "ignore" })
    let ended = false
    const again = (why: string) => {
      if (ended || stopping) return
      ended = true
      console.error(`[stt] whisper-server stopped (${why}), starting it again in 10 s`)
      setTimeout(start, 10_000).unref()
    }
    child.on("error", (err) => again(err.message))
    child.on("exit", (code, sig) => again(String(code ?? sig)))
  }
  const stop = () => {
    stopping = true
    child?.kill()
  }
  process.once("exit", stop)
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => process.exit(0))
  start()
}

async function askServer(wav: Buffer, signal?: AbortSignal): Promise<string> {
  const form = new FormData()
  form.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "in.wav")
  form.set("response_format", "text")
  form.set("temperature", "0")
  const limit = AbortSignal.timeout(4000)
  const res = await fetch(`http://127.0.0.1:${config.stt.whisperPort}/inference`, {
    method: "POST",
    body: form,
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  })
  if (!res.ok) throw new Error(`whisper-server ${res.status}`)
  return cleanTranscript(await res.text())
}

let preparePromise: Promise<void> | null = null

/**
 * Pull the Whisper model into the OS file cache while the greeting is playing.
 * whisper-cli is process based, so this does not eliminate per-turn startup, but
 * it avoids making the caller's first answer pay the much larger cold disk read.
 */
export function prepareWhisper(): Promise<void> {
  if (!preparePromise) {
    preparePromise = transcribeWhisper(new Int16Array(WHISPER_RATE / 10), WHISPER_RATE)
      .then(() => undefined)
      .catch((err) => {
        preparePromise = null
        throw err
      })
  }
  return preparePromise
}

export async function transcribeWhisper(pcm: Int16Array, sampleRate: number, signal?: AbortSignal): Promise<string> {
  // A live utterance can arrive before the async Twilio start handler finishes.
  // In that case, do not contend with the warm-up for CPU and model file I/O.
  if (preparePromise) await preparePromise

  const resampled = resamplePcm16(pcm, sampleRate, WHISPER_RATE)
  const wav = encodeWav(resampled, WHISPER_RATE)

  if (config.stt.whisperPort) {
    try {
      return await askServer(wav, signal)
    } catch (err) {
      if (signal?.aborted) throw err
      console.error("[stt] whisper-server failed, using whisper-cli:", (err as Error).message)
    }
  }

  const dir = await mkdtemp(join(tmpdir(), "hapv-stt-"))
  const wavPath = join(dir, "in.wav")
  const outPrefix = join(dir, "out")
  await writeFile(wavPath, wav)

  try {
    await runWhisper(wavPath, outPrefix)
    const txt = await readFile(`${outPrefix}.txt`, "utf8").catch(() => "")
    return cleanTranscript(txt)
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

function runWhisper(wavPath: string, outPrefix: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      "-m", config.stt.whisperModel,
      "-f", wavPath,
      "-l", "en",
      "-otxt",
      "-of", outPrefix,
      "-nt", // no timestamps
      "-t", "4",
    ]
    const proc = spawn(config.stt.whisperCli, args, { stdio: ["ignore", "ignore", "pipe"] })
    let stderr = ""
    proc.stderr.on("data", (d) => (stderr += d.toString()))
    proc.on("error", reject)
    proc.on("close", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`whisper-cli exited ${code}: ${stderr.slice(-400)}`))
    })
  })
}

export function cleanTranscript(raw: string): string {
  // whisper emits bracketed non-speech tokens like [BLANK_AUDIO], (wind blowing) — drop them.
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:[^)]*)\)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}
