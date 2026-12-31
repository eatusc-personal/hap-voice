// What code can do better than any model on a phone call: collect a phone
// number, and keep answers short and speakable. No imports, so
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

// Code answers only when the caller said one number and nothing but these words
// around it. Anything else ("sorry", "not", "ending in", an extension, a second
// number) needs understanding: that is the model's job, and null hands it over.
const PLAIN = new Set("it it's its is my the a number phone cell mobile best yes yeah yep sure ok okay um uh well so that's thats that would be you can call reach me at on back please area code and hi hey hello thanks thank".split(" "))
const words = (s: string) => s.toLowerCase().match(/[a-z']+/g) ?? []
const isPlain = (said: string) => !/[$%#?]/.test(said) && words(said).every((w) => PLAIN.has(w) || w in DIGITS || w === "double" || w === "triple" || w === "dash")

function phoneReply(said: string, asked: string, before: string): string | null {
  const { runs } = digitRuns(said)

  if (/is that (right|correct)/i.test(asked)) {
    // Two corrections are clear enough, and only when nothing else is said.
    const read = tenDigits(spokenDigits(asked).digits)
    const fix = /^\W*(?:no|nope|not quite)\b[\s,.]*(?:it's |its )?(?:the )?(last four|area code)(?: digits)?(?: (?:is|are|should be))?[\s,:]+([\w\s,.-]+)$/i.exec(said)
    if (read.length !== 10 || !fix) return null
    const part = digitRuns(fix[2])
    if (part.others || part.runs.length !== 1) return null
    if (/four/i.test(fix[1])) return part.runs[0].length === 4 ? readBack(read.slice(0, 6) + part.runs[0]) : null
    return part.runs[0].length === 3 ? readBack(part.runs[0] + read.slice(3)) : null
  }

  if (runs.length !== 1 || !isPlain(said)) return null
  const d = tenDigits(runs[0])
  const areaCode = /\barea code\b/i.test(said)
  // "555 0147, area code 310": the pieces are not in order.
  if (areaCode && !/^\D*\barea code\b/i.test(said.replace(/\b(one|two|three|four|five|six|seven|eight|nine|zero|oh)\b/gi, "0"))) return null
  const wanted = /number|digits|area code|reach you|call you/i.test(asked)
  if (d.length === 10) return wanted || /\b(phone|cell|mobile|number|call|reach)\b/i.test(said) ? readBack(d) : null

  const had = digitRuns(before).runs
  if (d.length === 7 && asked === REST && had.length === 1 && had[0].length === 3) return readBack(had[0] + d)
  if (d.length === 3 && asked !== AGAIN && /area code/i.test(asked) && had.length === 1 && had[0].length === 7) return readBack(d + had[0])
  if (!wanted && d.length !== 7) return null
  if (d.length === 3) return asked === AGAIN ? AGAIN : REST
  // "213 555 0": a pause inside the number, not a missing area code.
  const groups = said.split(/[,.;-]+/).map((g) => spokenDigits(g).digits.length).filter(Boolean)
  const paused = /\d{3}\D+\d{3}\D+\d\b/.test(said) || (groups.length > 2 && groups.at(-1)! < 3)
  if (d.length === 7) return areaCode || paused ? AGAIN : AREA
  return d.length > 3 && d.length < 10 ? AGAIN : null
}

// ─── Replies that need no model ─────────────────────────────────────────────

/** A fixed reply for the caller's last words, or null when the model should answer. */
export function directReply(history: Turn[]): string | null {
  const said = history.at(-1)
  if (!said || said.role !== "user") return null
  return phoneReply(said.content, history.at(-2)?.content ?? "", history.at(-3)?.content ?? "")
}

// ─── Tidying a model's reply ────────────────────────────────────────────────

// Whole sentences that never carry anything a caller needs. Exact on purpose:
// every wider rule we tried deleted something useful sooner or later.
const FILLER_LINE = /^(is there (something|anything) (else|specific)( (i|we) can (help|assist)( you)?( with)?| you (need|want|would like)( to know)?( or need help with)?)?( today)?|can i help you with anything else( today)?|would you like (more|any more) (details|information)( (about|on) (it|this|that|either one))?|would you like to (know|hear) more|let me know if you (want|need|would like|have) (more|any|any more|any other) (details|information|questions))[?.!]*$/i
// Then "anything else?" is the right thing to ask.
const TOOK_MESSAGE = /\b(message|pass|team|sorry|don't have|can't)\b/i
const SELLING = /\b(offer(ing)? you|great deal|your (business|google) listing|pre-?approved|our (seo|services|solutions))\b/i
const BYE = /\b(good)?bye\b|adi[oó]s|\b(that's|that is) (all|it)\b|have a (good|great|nice)|\bno,? thank|nothing else|i'm (good|all set)|take care(?! of)/i
const count = (s: string) => s.split(/\s+/).filter(Boolean).length

// Pages the model may say without their dashes. They do not open without them.
const PAGES = [
  "ai-software", "amazon-listing-ads-fix", "free-audit", "sme-finance-command-center", "walmart-listing-ads-fix", "weekly-ad-updates",
]
const DASHES = ", with a dash between the words"

/** "slash a-b" becomes "slash a dash b". A longer one is said as words, and the dashes are explained once. */
function sayPages(text: string): string {
  let t = text
  for (const page of PAGES) t = t.replace(new RegExp(`\\bslash ${page.replaceAll("-", "(?: dash |-| )")}\\b`, "gi"), `slash ${page}`)
  t = t.replace(/\bslash ([a-z0-9]+(?: dash [a-z0-9]+)+)/gi, (_, slug: string) => "slash " + slug.replaceAll(/ dash /gi, "-"))
  const long = [...t.matchAll(/\bslash ([a-z0-9]+(?:-[a-z0-9]+){2,})/gi)].at(-1)
  if (long && !/(dash|dashes|hyphens?) (in )?between/i.test(t)) {
    const end = long.index + long[0].length
    t = t.slice(0, end) + DASHES + t.slice(end)
  }
  return t.replace(/\bslash ([a-z0-9]+(?:-[a-z0-9]+)+)/gi, (_, slug: string) => "slash " + slug.replaceAll("-", slug.split("-").length > 2 ? " " : " dash "))
}

/** The model's reply as it should be spoken. Keeps or drops the hang-up mark. */
export function shapeReply(reply: string, history: Turn[]): string {
  const said = history.at(-1)?.content ?? ""
  let end = reply.includes(END)
  const text = sayPages(reply
    .replaceAll(END, "")
    .replace(/\[kb:[^\]]*\]/g, "")
    .replace(/\*\*|__|`|^#+ /gm, "")
    .replace(/^\s*[-*•] /gm, "")
    .replace(/https?:\/\/(www\.)?/g, "")
    .replace(/helpaproduct\.com((?:\/[a-z0-9-]+)+)/gi, (_, path: string) => "helpaproduct.com" + path.replaceAll("/", " slash "))
    .replace(/\(?\b(\d{3})\)?[-. ](\d{3})[-. ](\d{4})\b/g, (_, a, b, c) => sayNumber(a + b + c))
    .replace(/\s+/g, " ")
    .trim())
  let parts = text.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? []

  if (parts.length > 2 && /^would you like me to do that\?$/i.test(parts.at(-1)!)) parts = parts.slice(0, -1)
  if (parts.length > 1 && FILLER_LINE.test(parts.at(-1)!)) {
    const rest = parts.slice(0, -1).join(" ")
    if (count(rest) >= 8 && !TOOK_MESSAGE.test(rest)) parts = parts.slice(0, -1)
  }
  const out = parts.join(" ")

  // Never hang up on someone who did not say goodbye and is not selling.
  const saysBye = /(\b(good)?bye|adi[oó]s|take care|have a (good|great|nice|wonderful) \w+)[\s.!]*$/i.test(out)
  if (end && !saysBye && !BYE.test(said)) end = false
  if (!end && saysBye && !/\?/.test(said + out) && (BYE.test(said) || SELLING.test(said))) end = true
  return end ? `${out || "Goodbye."} ${END}` : out
}
