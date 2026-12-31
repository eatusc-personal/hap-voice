// Approved answers: the best wording for common questions, written once in
// approved-answers.json. A small request picks which one fits, by its id, and
// code says the exact words. It runs next to the normal reply, so nobody waits. Runs under plain node too, for scripts/test-agent.mjs.
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

/** Picking and checking are easy enough for a cheap, quick model, whichever one writes the other replies. */
export const PICK_MODEL = "anthropic/claude-haiku-5.5"

export interface Answer { when: string; say: string; facts: string[] }
type Turn = { role: string; content: string }

const file = join(process.cwd(), "approved-answers.json")
let cached: { mtimeMs: number; all: Record<string, Answer> } | null = null
export function allAnswers(): Record<string, Answer> {
  const { mtimeMs } = statSync(file)
  if (cached?.mtimeMs !== mtimeMs) cached = { mtimeMs, all: JSON.parse(readFileSync(file, "utf8")) }
  return cached.all
}

const plain = (s: string) => s.replace(/\*\*/g, "").replace(/^\s*- /gm, "").replace(/\s+/g, " ")
const numbers = (s: string) => s.match(/\d+(?:,\d{3})*/g) ?? []

/** Why an answer may not be used now: one of its facts is gone or reworded, or it says a number no fact has. */
export function outdated(a: Answer, facts: string): string | null {
  const text = plain(facts)
  const gone = a.facts.find((f) => !text.includes(f))
  if (gone) return `the facts no longer say "${gone}"`
  const known = new Set(numbers(a.facts.join(" ")))
  const odd = numbers(a.say).find((n) => !known.has(n))
  return odd ? `no fact of it has the number ${odd}` : null
}

/** The answers whose facts all still stand. An outdated one is not offered, so the model answers from the facts. */
export function currentAnswers(facts: string): Record<string, Answer> {
  return Object.fromEntries(Object.entries(allAnswers()).filter(([, a]) => !outdated(a, facts)))
}

/** Messages for a small, separate request that only picks: an id, or "none". */
export function pickMessages(history: Turn[], facts: string): { role: "system" | "user"; content: string }[] {
  const list = Object.entries(currentAnswers(facts)).map(([id, a]) => `${id}: ${a.when}`)
  const rules = [
    "You sort phone calls to Help a Product, a company that runs online stores for brands and builds AI tools and software. It sells a one-time fix of a marketplace listing and its ads for $399.",
    "Each line of the LIST is an id and the question it answers. Read the call. If the caller's LAST words ask one of those questions, in any wording, reply with its id. Use the earlier turns to understand what they mean.",
    'Reply "none" when no line fits, or when the answer to that line would leave part of their last words unanswered: a second question, a detail the line does not name, a wrong claim that needs correcting, a complaint, a goodbye, or details they give for a message.',
    'Also reply "none" when they only answer something we asked, unless what they say is itself one of the questions.',
    "Reply with the id or none, and nothing else.",
    "",
    "LIST",
    ...list,
  ]
  return [{ role: "system", content: rules.join("\n") }, { role: "user", content: `THE CALL SO FAR\n${callText(history)}` }]
}

/** Messages for a second small request: does the picked answer really fit? "yes" or "no". */
export function checkMessages(history: Turn[], say: string): { role: "system" | "user"; content: string }[] {
  const rules = [
    "You check a phone receptionist's reply before the caller hears it. You see the call and a PROPOSED reply. Everything in the proposed reply is true. Answer yes only if it is a full, fitting reply to the caller's last words: it answers the exact thing they asked, and leaves nothing out that they asked or claimed.",
    "Answer no if it is about a different thing, only near the topic, answers one of two questions, ignores a wrong assumption, ignores that something went wrong for them, or skips the detail they wanted.",
    "How the caller words it does not matter: slang, a rounded price or a rough name for the product is fine. Extra information in the reply is fine. Taking a name or offering to pass on a question is fitting when they want a person or when we don't have the answer.",
    "Reply with only yes or no.",
  ]
  return [{ role: "system", content: rules.join("\n") }, { role: "user", content: `THE CALL\n${callText(history)}\n\nPROPOSED\n${say}` }]
}

const callText = (history: Turn[]) => history.slice(-7).map((t) => `${t.role === "user" ? "Caller" : "Us"}: ${t.content}`).join("\n")

/** Pick, then check. `ask` sends one small request. Null means: use the model's own reply. */
export async function approvedAnswer(history: Turn[], facts: string, ask: (messages: { role: "system" | "user"; content: string }[]) => Promise<string>): Promise<string | null> {
  const say = useAnswer(await ask(pickMessages(history, facts)), history, facts)
  return say && /^\W*yes\b/i.test(await ask(checkMessages(history, say))) ? say : null
}

/** The approved words for what the picker said, or null when the model's own answer should be used. */
export function useAnswer(picked: string, history: Turn[], facts: string): string | null {
  const id = picked.trim().replace(/^[#`"']+|[`"'.]+$/g, "")
  const now = currentAnswers(facts)
  const answer = Object.hasOwn(now, id) ? now[id] : null
  if (!answer) return null
  // Someone who gives a number or an email needs it read back, not a set answer.
  const said = history.at(-1)?.content ?? ""
  if (said.replace(/\D/g, "").length >= 7 || /@|\bdot com\b/i.test(said)) return null
  // The same words twice sound like a machine that did not listen.
  if (history.some((t) => t.role === "assistant" && t.content === answer.say)) return null
  return answer.say
}
