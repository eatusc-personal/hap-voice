import { config } from "../config"
import { getSettings, type AppSettings } from "../settings"
import { resamplePcm16 } from "../audio/mulaw"

// ElevenLabs — premium, paid. Wired up as an optional upgrade. Requests raw
// PCM at 16 kHz and resamples to 8 kHz to match the rest of the pipeline. Voice,
// model, and delivery come from live settings; the API key stays in .env.
// `override` lets the preview endpoint synthesize unsaved settings.
async function request(
  text: string,
  path: string,
  override: Partial<AppSettings>,
  signal?: AbortSignal,
  before?: string,
): Promise<Response> {
  if (!config.tts.elevenLabsKey) throw new Error("ELEVENLABS_API_KEY not set")

  const s = { ...(await getSettings()), ...override }
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${s.elevenLabsVoiceId}${path}`
  const res = await fetch(url, {
    method: "POST",
    signal,
    headers: {
      "xi-api-key": config.tts.elevenLabsKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text,
      // What was just said, so the voice carries on instead of starting afresh.
      ...(before ? { previous_text: before } : {}),
      // flash_v2_5 = lowest latency (~75ms) and still natural; turbo_v2_5 = a bit
      // richer but slower. Higher stability = calmer/steadier; speed < 1 = slower.
      model_id: s.elevenLabsModel,
      voice_settings: { stability: s.ttsStability, similarity_boost: 0.75, speed: s.ttsSpeed },
    }),
  })

  if (!res.ok) {
    throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 200)}`)
  }

  return res
}

/** Phone audio (8 kHz µ-law) as it is made: the first piece after about 0.2 s. */
export async function* streamElevenLabs(text: string, signal?: AbortSignal, before?: string): AsyncGenerator<Buffer> {
  const res = await request(text, "/stream?output_format=ulaw_8000", {}, signal, before)
  if (!res.body) throw new Error("ElevenLabs sent no audio")
  for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) if (piece.length) yield Buffer.from(piece)
}

export async function synthesizeElevenLabs(
  text: string,
  override: Partial<AppSettings> = {},
  signal?: AbortSignal,
): Promise<Int16Array> {
  const res = await request(text, "?output_format=pcm_16000", override, signal)
  const buf = Buffer.from(await res.arrayBuffer())
  const pcm16k = new Int16Array(buf.length / 2)
  for (let i = 0; i < pcm16k.length; i++) pcm16k[i] = buf.readInt16LE(i * 2)
  return resamplePcm16(pcm16k, 16000, 8000)
}
