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

/** Every run of digits in what was said, in order, and how many other words there were. */
function digitRuns(text: string): { runs: string[]; others: number } {
  const runs: string[] = []
  let run = "", others = 0, times = 1
  const close = () => { if (run) runs.push(run); run = "" }
  for (const token of text.toLowerCase().replace(/(\d)[-.()\s,+]+(?=\d)/g, "$1 ").match(/[$]?\d+(?:[.,]\d+)?%?|[a-z']+/g) ?? []) {
    if (token === "double" || token === "triple") { times = token === "double" ? 2 : 3; continue }
    const d = /^\d+$/.test(token) ? token : DIGITS[token]
    if (d) run += d.repeat(times)
    else if (!FILLER.has(token) || !run) { close(); others++ }
    times = 1
  }
  close()
  return { runs, others }
}

/** The longest run of digits; the later one when two are as long. */
export function spokenDigits(text: string): { digits: string; others: number } {
  const { runs, others } = digitRuns(text)
  return { digits: runs.reduce((a, b) => (b.length >= a.length ? b : a), ""), others }
}

const sayNumber = (d: string) => [d.slice(0, 3), d.slice(3, 6), d.slice(6)].map((p) => p.split("").join(" ")).join(", ")
const readBack = (d: string) => (/^[2-9]\d{9}$/.test(d) ? `I have ${sayNumber(d)}. Is that right?` : null)
const tenDigits = (d: string) => (d.length === 11 && d[0] === "1" ? d.slice(1) : d)

const OTHER_NUMBER = /\b(order|invoice|account|case|tracking|ticket|asin|upc|sku|item|serial|ein|tax)\b.{0,14}\b(number|id|is)\b/i
const PHONE = /\b(phone|cell|mobile|call|reach|text)\b/i
const FIXING = /\b(sorry|no|wait|actually|i mean|correction|scratch)\b/i

/** "No, the last four are 0 1 4 8": the number with that part replaced. */
function corrected(said: string, read: string): string | null {
  const m = /\b(last|first)\s+(two|three|four|seven|[2347])\b(?:\s+(?:digits?|numbers?))?(.*)$/i.exec(said)
  const area = /\barea code\b(.*)$/i.exec(said)
  const size = m ? Number(DIGITS[m[2].toLowerCase()] ?? m[2]) : 3
  const part = m ? spokenDigits(m[3]).digits : area ? spokenDigits(area[1]).digits : ""
  if (part.length !== size) return null
  return m && /last/i.test(m[1]) ? read.slice(0, 10 - size) + part : part + read.slice(size)
}

function phoneReply(said: string, asked: string, before: string): string | null {
  if (OTHER_NUMBER.test(said) && !PHONE.test(said)) return null
  const { runs, others } = digitRuns(said)
  const full = [...new Set(runs.map(tenDigits).filter((d) => d.length === 10))]
  // Two different numbers and no "sorry": let the model ask which one.
  if (full.length > 1 && !FIXING.test(said)) return null
  const wanted = /number|digits|area code|reach you|call you/i.test(asked)

  // After a read-back, only a clear correction is ours. The rest is the model's.
  if (/is that (right|correct)/i.test(asked)) {
    const read = tenDigits(spokenDigits(asked).digits)
    if (read.length !== 10 || /\b(yes|yeah|yep|right|correct)\b/i.test(said.replace(/\b(not|isn't) (right|correct)\b/gi, ""))) return null
    return readBack(full.at(-1) ?? corrected(said, read) ?? "")
  }
  if (full.length) return wanted || PHONE.test(said) || /\bnumber\b/i.test(said) ? readBack(full.at(-1)!) : null

  const d = spokenDigits(said).digits
  if (d.length === 7 && asked === REST) return readBack(spokenDigits(before).digits + d)
  if (d.length === 3 && /area code|missing digits/i.test(asked) && spokenDigits(before).digits.length === 7) return readBack(d + spokenDigits(before).digits)
  // Too short to call back.
  if (others > 6 || !(wanted || (d.length === 7 && others < 3)) || /product|dollar|percent|year|employee|order|unit|sku|\$|%/i.test(said)) return null
  if (d.length === 3) return REST
  if (d.length === 7) return AREA
  return d.length > 3 && d.length < 10 ? AGAIN : null
}

// ─── Replies that need no model ─────────────────────────────────────────────

// Only a recording says "press one to..." without "I" or a question. Anything
// less certain goes to the model: hanging up on a customer is the worse mistake.
const PRESS = /\bpress (\d|one|two|three|four|five|nine|zero|any key)\b.{0,30}\b(to|for|now|if)\b|\b(to|for|now)\b.{0,60}\bpress (\d|one|two|three|four|five|nine|zero|any key)\b/i
const isRobocall = (said: string) => PRESS.test(said) && !/\?|\b(i|i'm|i've|my|me|we|do|does|should|can)\b/i.test(said)

/** A fixed reply for the caller's last words, or null when the model should answer. */
export function directReply(history: Turn[]): string | null {
  const said = history.at(-1)
  if (!said || said.role !== "user") return null
  if (isRobocall(said.content)) return `Goodbye. ${END}`
  return phoneReply(said.content, history.at(-2)?.content ?? "", history.at(-3)?.content ?? "")
}

// ─── Tidying a model's reply ────────────────────────────────────────────────

const OFFER = /^((would you like|do you want) (me to|us to|to (leave|know|hear|order|take)|more|any)\b|is there (something|anything) (specific|else)|can i help you with anything|let me know|may i take|can i take|i can (also )?(take|pass)|how (can|may) i (help|assist)|if you('d| would)? (want|like)\b.{0,12}\b(i can|just|let))/i
// An offer is right when we could not answer, or the caller wants something done.
const NEEDS_OFFER = /sorry|don't have|do not have|not published|no published|can't|cannot|nobody|unable|order form|pass (your|this|that|the|it)|message|team (will|can)/i
const WANTS_ACTION = /message|call me|call back|person|human|someone|speak|talk to|order|buy|hire|sign up|get started|interested|existing client|my (invoice|account|project)/i
const SELLING = /\b(offer(ing)? you|great deal|your (business|google) listing|pre-?approved|our (seo|services|solutions))\b/i
const BYE = /\b(bye|goodbye|adi[oó]s|that's (all|it)|have a (good|nice|great)|hang up|no,? thank|nothing else|i'm (good|all set)|take care)\b/i
const MAX_WORDS = 60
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
    // The page does not open without its dashes, so say so, once.
    .replace(/slash (amazon|walmart) listing ads fix\b/i, "$&, with a dash between the words")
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
  // Too long to listen to: drop from the end, but never a price, a "no" or a question.
  const keep = /\$|\b(not|no|never|cannot|only)\b|n't\b|\?$/i
  for (let i = parts.length - 1; i > 0 && count(parts.join(" ")) > MAX_WORDS; i--) if (!keep.test(parts[i])) parts.splice(i, 1)
  const out = parts.join(" ")

  // Never hang up on someone who did not say goodbye and is not selling.
  const saysBye = /\b(good)?bye\b|adi[oó]s|take care|have a (good|great|nice)/i.test(out)
  if (end && !saysBye && !BYE.test(said)) end = false
  if (!end && saysBye && (BYE.test(said) || SELLING.test(said))) end = true
  return end ? `${out || "Goodbye."} ${END}` : out
}
