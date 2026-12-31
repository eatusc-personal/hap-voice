// Records assets/apology.wav in the live ElevenLabs voice. Run again after
// changing the voice or the words: npx tsx scripts/record-apology.ts
import "../lib/load-env" // must be first
import { mkdirSync, writeFileSync } from "node:fs"
import { encodeWav } from "../lib/audio/wav"
import { pool } from "../lib/db"
import { APOLOGY_TEXT } from "../lib/tts"
import { synthesizeElevenLabs } from "../lib/tts/elevenlabs"

async function main() {
  mkdirSync("assets", { recursive: true })
  const pcm = await synthesizeElevenLabs(APOLOGY_TEXT)
  writeFileSync("assets/apology.wav", encodeWav(pcm, 8000))
  console.log(`assets/apology.wav: ${(pcm.length / 8000).toFixed(1)} seconds`)
  await pool.end()
}
main().catch((e) => { console.error(e.message); process.exit(1) })
