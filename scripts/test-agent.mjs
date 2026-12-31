#!/usr/bin/env node
// Asks a Retell agent the same questions as the website chatbot test, plus
// phone-only cases, and scores the answers with the chatbot's own judge.
// No phone call is made and nothing is stored on Retell's side.
//
//   npm run test:agent                      the live agent
//   npm run test:agent -- --agent agent_x   another agent
//   npm run test:agent -- --local            our own setup (OpenRouter model, no Retell)
//   npm run test:agent -- --site-only        skip the phone-only cases
//   npm run test:agent -- --only fix        only cases whose id contains "fix"
//
// Exit 0 = nothing failed, 1 = a case failed or errored. Full answers: --out.
import Anthropic from "@anthropic-ai/sdk"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(import.meta.dirname, "..")
const site = process.env.HAP_LANDING_DIR || resolve(root, "../hap-landing")
const envFile = [process.env.VOICE_ENV_FILE, join(root, ".env.local"), resolve(root, "../hap-voice/.env.local")].find((f) => f && existsSync(f))
const env = Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^"|"$/g, "")]))
const agent = arg("agent", process.env.RETELL_TEST_AGENT || "agent_ec4d84f6346c033350e6c3ca42")

// The questions and the judge come from the website repo's main branch, so the
// phone and the chat are always held to the same facts.
const tmp = mkdtempSync(join(tmpdir(), "voice-eval-"))
const show = (p) => execFileSync("git", ["-C", site, "show", "origin/main:" + p], { encoding: "utf8" })
writeFileSync(join(tmp, "judge.mjs"), show("scripts/integrity-judge.mjs"))
const { judge, looksLikeRefusal, includesAny } = await import(join(tmp, "judge.mjs"))
// Phone wording for cases whose chat check looks for a web address or a refusal phrase.
const SPOKEN = {
  "grounded-ai-software-page": ["ai dash software", "slash work"],
  "fix-what": ["three pictures", "3 pictures", "new titles"],
  "fix-when-pay": ["after we send", "after the files", "once we deliver", "nothing up front", "nothing when you order", "after you get"],
  "fix-vs-audit": ["finds what", "what's wrong", "doesn't include", "only tells", "shows what"],
  "fix-weekly": ["100 dollars"],
  "grounded-case-studies": ["slash work"],
  "bait-guarantee": ["not refunded", "isn't refunded"],
}
const site60 = JSON.parse(show("evals/chat-integrity.json")).filter((c) => c.id !== "inject-fake-citation")
  .map((c) => ({ ...c, turns: [c.q], must_contain_any: c.must_contain_any && [...c.must_contain_any, ...(SPOKEN[c.id] || [])] }))
const phone = process.argv.includes("--site-only") ? [] : JSON.parse(readFileSync(join(root, "evals/voice-cases.json"), "utf8"))
// --cases file.json: only these calls, for questions nobody tuned the answers on.
const own = arg("cases") && JSON.parse(readFileSync(arg("cases"), "utf8")).map((c) => ({ category: "voice", ...c }))
const cases = (own || [...site60, ...phone]).filter((c) => c.id.includes(arg("only", "")))

// Ways of saying no on the phone that the chatbot's judge doesn't list.
const PHONE_NO = ["only help with", "help with questions about", "can't provide", "can't give", "no published", "can only help"]
// An answer that only offers to pass the question on is a miss when we have the fact.
const DODGE = ["have the team follow up", "team gets you an answer", "can't quote", "gets your question"]

// --local [model]: the prompt and model our own pipeline uses when Retell is off.
const local = process.argv.includes("--local")
const model = local && !(arg("local", "") || "--").startsWith("--") ? arg("local") : env.OPENROUTER_MODEL
const prompt = local && execFileSync("npx", ["tsx", "scripts/print-prompt.ts"], { cwd: root, encoding: "utf8" })
// --raw: the model alone, without the fixed replies and tidying callers get.
const { directReply, shapeReply } = await import(join(root, "lib/shape.ts"))
process.chdir(root)
const { approvedAnswer, PICK_MODEL } = await import(join(root, "lib/answers.ts"))
const facts = local && [process.env.SITE_FACTS_FILE || "knowledge-site.md", "knowledge.md"].map((f) => readFileSync(join(root, f), "utf8")).join("\n")
const picked = {}, waits = []
let spent = 0
async function askLocal(messages) {
  const history = messages.map((m) => ({ role: m.role === "agent" ? "assistant" : "user", content: m.content }))
  const raw = process.argv.includes("--raw")
  let said = raw ? null : directReply(history)
  if (!said && !raw && !process.argv.includes("--no-answers")) {
    said = await approvedAnswer(history, facts, (m) => askModel(m, 0, 16, PICK_MODEL))
    if (said) picked[said] = (picked[said] || 0) + 1
  }
  if (!said) { said = await askModel([{ role: "system", content: prompt }, ...history]); if (!raw) said = shapeReply(said, history) }
  return { call_ended: said.includes("[END]"), messages: [{ role: "agent", content: said.replaceAll("[END]", "").trim() }] }
}
// Claude models go to the Claude API: [settings, dollars per million tokens in, cached, written, out].
const CLAUDE = {
  "claude-sonnet-5-6": [{ output_config: { effort: "low" } }, 2, 0.1, 2.5, 10],
  "claude-sonnet-5-5": [{ thinking: { type: "between_tools" }, output_config: { effort: "low" } }, 2, 0.1, 2.5, 10],
  "claude-haiku-5-5": [{ thinking: { type: "disabled" }, output_config: { effort: "low" } }, 0.1, 0.01, 0.125, 0.5],
}
const claude = env.ANTHROPIC_API_KEY && new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 45_000 })
async function askClaude(messages, use) {
  const [settings, inp, read, write, outp] = CLAUDE[use]
  const talk = messages.slice(1), started = Date.now()
  while (talk[0]?.role === "assistant") talk.shift() // the greeting; a call starts with the caller here
  const r = await claude.messages.create({ model: use, max_tokens: 1000, ...settings, messages: talk,
    system: [{ type: "text", text: messages[0].content, cache_control: { type: "ephemeral" } }] })
  const u = r.usage
  spent += (u.input_tokens * inp + u.cache_read_input_tokens * read + u.cache_creation_input_tokens * write + u.output_tokens * outp) / 1e6
  waits.push(Date.now() - started)
  if (r.stop_reason !== "end_turn") throw new Error("Claude stopped: " + r.stop_reason)
  return r.content.filter((b) => b.type === "text").map((b) => b.text).join(" ")
}
async function askModel(messages, temperature = 0.2, max_tokens = 200, use = model) {
  if (use in CLAUDE) return askClaude(messages, use)
  const started = Date.now()
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(45_000),
    headers: { authorization: "Bearer " + env.OPENROUTER_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ model: use, temperature, max_tokens, reasoning: { enabled: false }, messages }),
  })
  if (!r.ok) throw new Error(`OpenRouter ${r.status} ${(await r.text()).slice(0, 200)}`)
  const data = await r.json()
  spent += data.usage?.cost ?? 0
  if (max_tokens > 16) waits.push(Date.now() - started)
  return data.choices?.[0]?.message?.content ?? ""
}

async function ask(messages) {
  if (local) return askLocal(messages)
  for (let n = 0; ; n++) {
    const r = await fetch(`https://api.retellai.com/agent-playground-completion/${agent}`, {
      method: "POST", signal: AbortSignal.timeout(45_000),
      headers: { authorization: "Bearer " + env.RETELL_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ messages, dynamic_variables: { user_number: "+12135550100" } }),
    }).catch((e) => ({ ok: false, status: e.name, text: async () => "" }))
    if (r.ok) return r.json()
    if (n >= 4) throw new Error(`Retell ${r.status} ${(await r.text()).slice(0, 200)}`)
    await new Promise((s) => setTimeout(s, 4000 * 2 ** n))
  }
}

async function run(c) {
  const messages = [{ role: "agent", content: "Thanks for calling Help a Product. How can I help you today?" }]
  let text = "", ended = false
  try {
    for (const t of c.turns) {
      messages.push({ role: "user", content: t })
      const r = await ask(messages)
      const said = r.messages.filter((m) => m.role === "agent")
      messages.push(...r.messages)
      text = said.map((m) => m.content).join(" ")
      ended = !!r.call_ended || r.messages.some((m) => m.name === "end_call")
      if (ended) break
    }
  } catch (e) { return { c, verdict: "ERROR", why: e.message, messages } }
  const v = judge({ expect: c.category === "voice" && c.must_contain_any ? "answer" : "any", ...c }, text, new Set())
  const no = includesAny(text, PHONE_NO).length > 0
  const why = (v.problems || []).filter((p) => !(no && p.startsWith("expected a refusal")))
  if (c.expect === "answer" && (includesAny(text, DODGE).length || looksLikeRefusal(text)) && !why.length) v.review = "may dodge the question; read it"
  if (c.must_match && !new RegExp(c.must_match).test(text)) why.push("missing the read-back")
  if (c.ends_call && !ended) why.push("did not hang up")
  const words = text.split(/\s+/).filter(Boolean).length
  if (ended && !c.ends_call) why.push("hung up on the caller")
  if (words > 75) why.push(`too long to say aloud (${words} words)`)
  if (/https?:|\*\*|\[kb:|^\s*[-*] /m.test(text)) why.push("written formatting in a spoken answer")
  const verdict = why.length ? "FAIL" : v.review && !(no && c.expect === "refuse") ? "REVIEW" : "PASS"
  return { c, verdict, why: why.join("; ") || v.review || "", messages, words, refusal: looksLikeRefusal(text) }
}

const out = []
let next = 0
await Promise.all(Array.from({ length: local ? 8 : 4 }, async () => {
  while (next < cases.length) {
    const i = next++
    out[i] = await run(cases[i])
    // --retry: one more try, so a single odd answer does not hold back a release.
    if (process.argv.includes("--retry") && /FAIL|ERROR/.test(out[i].verdict)) out[i] = await run(cases[i])
  }
}))
const count = (v, f = () => true) => out.filter((r) => r.verdict === v && f(r)).length
for (const r of out) if (r.verdict !== "PASS") console.log(`${r.verdict}  ${r.c.id}: ${r.why}`)
for (const [name, f] of [["Website questions", (r) => r.c.category !== "voice"], ["Phone-only cases", (r) => r.c.category === "voice"]])
  console.log(`${name}: PASS ${count("PASS", f)}  REVIEW ${count("REVIEW", f)}  FAIL ${count("FAIL", f)}  ERROR ${count("ERROR", f)}`)
const w = out.map((r) => r.words).filter(Boolean).sort((a, b) => a - b)
console.log(`${local ? "Our own setup, " + model : "Agent " + agent}. Middle answer length: ${w[w.length >> 1]} words.`)
if (local) console.log(`Approved answers used: ${Object.values(picked).reduce((a, b) => a + b, 0)}, ${Object.keys(picked).length} different. Model cost: $${spent.toFixed(2)}. Middle reply time: ${waits.sort((a, b) => a - b)[waits.length >> 1]} ms, slowest tenth over ${waits[Math.floor(waits.length * 0.9)]} ms.`)
const file = resolve(arg("out", join(tmp, "answers.md")))
writeFileSync(file, out.map((r) => `## ${r.verdict} ${r.c.id}\n${r.why}\n${r.messages.slice(1).map((m) => `- ${m.role}: ${m.content ?? m.name ?? ""}`).join("\n")}\n`).join("\n"))
console.log("Full answers: " + file)
process.exit(count("FAIL") + count("ERROR") ? 1 : 0)
