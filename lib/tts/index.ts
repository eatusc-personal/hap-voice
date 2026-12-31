import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { resamplePcm16 } from "../audio/mulaw"
import { allAnswers } from "../answers"
import { decodeWav } from "../audio/wav"
import { getSettings } from "../settings"
import { synthesizeSay } from "./say"
import { synthesizePiper } from "./piper"
import { synthesizeElevenLabs } from "./elevenlabs"
import { synthesizeKokoro } from "./kokoro"

// All providers return PCM16 mono at 8 kHz — the rate Twilio Media Streams use.
export const TTS_RATE = 8000

export interface TtsProvider {
  synthesize(text: string, signal?: AbortSignal): Promise<Int16Array>
}

// Provider is resolved per utterance from live settings, so changing the voice in
// the dashboard takes effect on the next thing the assistant says — no restart.
// The signal is aborted on barge-in; network providers pass it to fetch so an
// interrupted reply stops synthesizing instead of finishing in the background.
async function synthesize(text: string, signal?: AbortSignal): Promise<Int16Array> {
  const settings = await getSettings()
  const { ttsProvider } = settings
  if (ttsProvider !== "elevenlabs") return speakWith(ttsProvider, text, signal)
  // The greeting and the approved answers are the same words on every call: keep
  // the recording, so they start at once and are paid for once. Nothing a
  // caller said is ever kept.
  const saved = text === settings.greeting || Object.values(allAnswers()).some((a) => a.say === text) ? recordingPath(text, settings) : null
  const hit = saved && readRecording(saved)
  if (hit) return hit
  const pcm = await fromElevenLabs(text, signal)
  if (saved) saveRecording(saved, pcm)
  return pcm
}

const RECORDINGS = join(process.cwd(), ".recordings")

function recordingPath(text: string, s: Awaited<ReturnType<typeof getSettings>>): string {
  const voice = [s.elevenLabsVoiceId, s.elevenLabsModel, s.ttsStability, s.ttsSpeed]
  return join(RECORDINGS, createHash("sha256").update(JSON.stringify([text, ...voice])).digest("hex").slice(0, 32) + ".pcm")
}

function readRecording(path: string): Int16Array | null {
  try {
    const b = readFileSync(path)
    return b.length > 1600 ? new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 2))) : null
  } catch {
    return null
  }
}

function saveRecording(path: string, pcm: Int16Array): void {
  try {
    mkdirSync(RECORDINGS, { recursive: true })
    writeFileSync(path + ".part", Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
    renameSync(path + ".part", path)
  } catch (err) {
    console.error("[tts] could not keep a recording:", (err as Error).message)
  }
}

async function fromElevenLabs(text: string, signal?: AbortSignal): Promise<Int16Array> {
  const ttsProvider = "elevenlabs"
  // Two tries of 5 seconds: a caller hears nothing while we wait. There is no
  // switch to a lesser voice on purpose (Eric, 2026-12-31); see apology().
  const limit = () => AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])])
  try {
    return await speakWith(ttsProvider, text, limit())
  } catch (err) {
    if (signal?.aborted) throw err
    console.error("[tts] ElevenLabs failed, trying once more:", (err as Error).message)
    return speakWith(ttsProvider, text, limit())
  }
}

/** A recording for when the voice service is down: same voice, no service needed. */
export const APOLOGY_TEXT =
  "I'm sorry, our phone system is having trouble right now. Please email info at help a product dot com, and we'll reply within one business day. Goodbye."

export function apology(): Int16Array {
  const { pcm, sampleRate } = decodeWav(readFileSync(join(process.cwd(), "assets/apology.wav")))
  return resamplePcm16(pcm, sampleRate, TTS_RATE)
}

async function speakWith(provider: string, text: string, signal?: AbortSignal): Promise<Int16Array> {
  switch (provider) {
    case "piper":
      return synthesizePiper(text)
    case "elevenlabs":
      return synthesizeElevenLabs(text, {}, signal)
    case "kokoro":
      return synthesizeKokoro(text, {}, signal)
    case "say":
    default:
      return synthesizeSay(text)
  }
}

export function getTts(): TtsProvider {
  return { synthesize }
}
