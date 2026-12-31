#!/usr/bin/env node
// Can our own setup answer the phone right now? Asks Claude for one word, and
// checks the credit of the other two services. Exit 1 with the reason if not.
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
// A real request: only that shows whether the key works and has credit left.
const askClaude = async () => {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { "x-api-key": env.ANTHROPIC_API_KEY ?? "", "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 64, output_config: { effort: "low" }, messages: [{ role: "user", content: "Say ok" }] }),
  })
  if (!r.ok) throw new Error(`Claude answered HTTP ${r.status}, so gpt-4.1-mini is answering callers: ${(await r.text()).slice(0, 160)}`)
}
// Without it calls work, but every answer comes later.
const askWhisper = async () => {
  if (!env.WHISPER_PORT) return
  const ok = await fetch(`http://127.0.0.1:${env.WHISPER_PORT}/`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)
  if (!ok) throw new Error("the fast speech recognition is down, so answers come about half a second later")
}
await Promise.all([
  askWhisper().catch((e) => bad.push(e.message)),
  askClaude().catch((e) => bad.push(e.message)),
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
