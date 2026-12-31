// What code can do better than any model on a phone call: collect a phone
// number, end a robocall, and keep answers short and speakable. No imports, so
// the tests (scripts/test-agent.mjs) run exactly what callers get.

type Turn = { role: string; content: string }
export const END = "[END]"

// ─── Phone numbers ──────────────────────────────────────────────────────────

const DIGITS: Record<string, string> = {
  zero: "0", oh: "0", o: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
}
const FILLER = new Set(["area", "code", "and", "then", "um", "uh", "dash"])
const REST = "Got it. And the rest of the number?"
const AREA = "That number sounds short. What's the area code?"
const AGAIN = "That number doesn't sound complete. Could you say all ten digits, with the area code first?"

/** The longest run of digits in what was said, and how many other words there were. */
export function spokenDigits(text: string): { digits: string; others: number } {
  let run = "", best = "", others = 0, times = 1
  for (const token of text.toLowerCase().replace(/(\d)[-.()\s,+]+(?=\d)/g, "$1 ").match(/[$]?\d+(?:[.,]\d+)?%?|[a-z']+/g) ?? []) {
    if (token === "double" || token === "triple") { times = token === "double" ? 2 : 3; continue }
    const d = /^\d+$/.test(token) ? token : DIGITS[token]
    if (d) run += d.repeat(times)
    else if (!FILLER.has(token) || !run) { if (run.length > best.length) best = run; run = ""; others++ }
    times = 1
  }
  return { digits: run.length > best.length ? run : best, others }
}

const sayNumber = (d: string) => [d.slice(0, 3), d.slice(3, 6), d.slice(6)].map((p) => p.split("").join(" ")).join(", ")

function phoneReply(said: string, asked: string, before: string): string | null {
  const { digits, others } = spokenDigits(said)
  let d = digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits
  const wanted = /number|digits|area code|reach you|call you/i.test(asked)
  const earlier = wanted ? spokenDigits(before).digits : ""
  if (d.length === 7 && earlier.length === 3) d = earlier + d
  else if (d.length === 3 && earlier.length === 7) d += earlier
  // "No, the last four are 0 1 4 8" after a read-back.
  const read = /is that (right|correct)|did i get that/i.test(asked) ? spokenDigits(asked.replace(/[^\d\s,.-]/g, " ")).digits : ""
  if (read.length === 10 && !/\b(yes|yeah|correct)\b/i.test(said)) {
    if (d.length === 4 || d.length === 7) d = read.slice(0, 10 - d.length) + d
    else if (d.length === 3 && /area|first|start|begin/i.test(said)) d += read.slice(3)
  }
  if (d.length === 10 && /^[2-9]/.test(d) && (wanted || read || /number|call me|reach me/i.test(said))) return `I have ${sayNumber(d)}. Is that right?`
  // Too short to call back. Not after a read-back: then it is a correction.
  if (read || others > 6 || !(wanted || (d.length === 7 && others < 3)) || /product|dollar|percent|year|employee|order|\$|%/i.test(said)) return null
  if (d.length === 3) return REST
  if (d.length === 7) return AREA
  return d.length > 3 && d.length < 10 ? AGAIN : null
}

// ─── Replies that need no model ─────────────────────────────────────────────

const ROBOCALL = /\bpress (\d|one|two|three|nine|zero|any key)\b.{0,20}\b(to|for|now|if)\b|\bthis is (an? )?(urgent|important|automated|final|recorded|pre-?recorded) (\w+ )?(notice|message|call|announcement)|\b(vehicle|car|auto) warranty\b.{0,40}\b(expir|notice|final)/i

/** A fixed reply for the caller's last words, or null when the model should answer. */
export function directReply(history: Turn[]): string | null {
  const said = history.at(-1)
  if (!said || said.role !== "user") return null
  if (ROBOCALL.test(said.content)) return `Goodbye. ${END}`
  return phoneReply(said.content, history.at(-2)?.content ?? "", history.at(-3)?.content ?? "")
}

// ─── Tidying a model's reply ────────────────────────────────────────────────

const OFFER = /^(would you like|do you want|is there anything else|can i help you with anything|let me know|may i take|can i take|i can (also )?(take|pass)|how (can|may) i (help|assist)|is there (something|anything) (specific|else)|if you (want|would like|like|have))\b/i
// An offer is right when we could not answer, or the caller wants something done.
const NEEDS_OFFER = /sorry|don't have|do not have|not published|no published|can't|cannot|nobody|unable|order form|pass (your|this|that|the|it)|message|team (will|can)/i
const WANTS_ACTION = /message|call me|call back|person|human|someone|speak|talk to|order|buy|hire|sign up|get started|interested|existing client|my (invoice|account|project)/i
const SELLING = /\b(offer(ing)? you|great deal|on behalf of|your (business|google) listing|pre-?approved|our (seo|services|solutions))\b/i
const BYE = /\b(bye|goodbye|adi[oó]s|that's (all|it)|have a (good|nice|great)|hang up|no,? thank|nothing else|i'm (good|all set))\b/i
const MAX_WORDS = 50
const count = (s: string) => s.split(/\s+/).filter(Boolean).length

/** The model's reply as it should be spoken. Keeps or drops the hang-up mark. */
export function shapeReply(reply: string, history: Turn[]): string {
  const said = history.at(-1)?.content ?? ""
  let end = reply.includes(END)
  const text = reply
    .replaceAll(END, "")
    .replace(/\[kb:[^\]]*\]/g, "")
    .replace(/\*\*|__|`|^#+ /gm, "")
    .replace(/^\s*[-*•] /gm, "")
    .replace(/https?:\/\/(www\.)?/g, "")
    // "helpaproduct.com/a-b" is spoken "helpaproduct.com slash a b".
    .replace(/helpaproduct\.com((?:(?:\/| slash )[a-z0-9-]+)+)/gi, (_, path: string) => "helpaproduct.com" + path.replaceAll("/", " slash ").replaceAll("-", " "))
    .replace(/ slash [a-z]+(?: dash [a-z]+)+/gi, (slug) => slug.replaceAll(/ dash /gi, " "))
    .replace(/\bslash ([a-z]+(?:-[a-z]+)+)/gi, (_, slug: string) => "slash " + slug.replaceAll("-", " "))
    // Without the dash these two addresses do not open.
    .replace(/slash (ai) (software)\b|slash (free) (audit)\b/gi, (_, a, b, c, d) => `slash ${a ?? c} dash ${b ?? d}`)
    .replace(/\(?\b(\d{3})\)?[-. ](\d{3})[-. ](\d{4})\b/g, (_, a, b, c) => sayNumber(a + b + c))
    .replace(/\s+/g, " ")
    .trim()
  let parts = text.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? []

  // "I can pass it on if you'd like. Would you like me to do that?" is one offer.
  if (parts.length > 2 && /^would you like (me to|to)\b/i.test(parts.at(-1)!) && /\bi can (take|pass)\b/i.test(parts.at(-2)!)) parts = parts.slice(0, -1)
  while (parts.length > 1 && OFFER.test(parts.at(-1)!)) {
    const rest = parts.slice(0, -1).join(" ")
    // "Yes, I can hear you. How can I help?" needs its question.
    if (count(rest) < 8 || NEEDS_OFFER.test(rest) || WANTS_ACTION.test(said)) break
    parts = parts.slice(0, -1)
  }
  // Too long to listen to: drop from the end, but keep a closing question.
  while (parts.length > 1 && count(parts.join(" ")) > MAX_WORDS) {
    const i = parts.at(-1)!.endsWith("?") && parts.length > 2 ? parts.length - 2 : parts.length - 1
    parts.splice(i, 1)
  }
  const out = parts.join(" ")

  // Never hang up on someone who did not say goodbye and is not selling.
  const saysBye = /\b(good)?bye\b|adi[oó]s/i.test(out)
  if (end && !saysBye && !BYE.test(said)) end = false
  if (!end && saysBye && (BYE.test(said) || SELLING.test(said))) end = true
  return end ? `${out || "Goodbye."} ${END}` : out
}
