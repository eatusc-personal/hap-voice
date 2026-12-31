#!/usr/bin/env node
// Could our own setup answer the phone right now, if Retell refused a call?
// Checks the credit of the two services it needs. Exit 1 with the reason if not.
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const file = join(resolve(import.meta.dirname, ".."), ".env.local")
const env = Object.fromEntries(readFileSync(file, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^"|"$/g, "")]))
const get = async (name, url, headers) => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
  if (!r.ok) throw new Error(`${name} answered HTTP ${r.status}`)
  return r.json()
}
const bad = []
await Promise.all([
  get("OpenRouter", "https://openrouter.ai/api/v1/key", { authorization: "Bearer " + env.OPENROUTER_API_KEY }).then(({ data: d }) => {
    if (d.limit_remaining != null && d.limit_remaining < 0.5) bad.push(`the OpenRouter key has $${Math.max(0, d.limit_remaining).toFixed(2)} left of its $${d.limit} ${d.limit_reset || ""} limit`)
  }).catch((e) => bad.push(e.message)),
  get("ElevenLabs", "https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": env.ELEVENLABS_API_KEY }).then((d) => {
    const left = d.character_limit - d.character_count
    if (left < 1500) bad.push(`ElevenLabs has ${left} characters left this month`)
  }).catch((e) => bad.push(e.message)),
])
if (bad.length) { console.log(bad.join("; ")); process.exit(1) }
console.log("backup ready")
