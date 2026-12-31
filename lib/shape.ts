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
  if (d.length === 3 && /area code/i.test(asked) && had.length === 1 && had[0].length === 7) return readBack(d + had[0])
  if (!wanted && d.length !== 7) return null
  if (d.length === 3) return REST
  if (d.length === 7) return AREA
  return d.length > 3 && d.length < 10 ? AGAIN : null
}

// ─── Replies that need no model ─────────────────────────────────────────────

// A recording reads out a menu, or says what it is and then "press". One "press
// two" alone may be a customer explaining something, so the model decides.
const PRESS = /\bpress (\d|one|two|three|four|five|six|seven|eight|nine|zero|any key)\b/gi
const isRobocall = (said: string) =>
  !/\?|\b(i|i'm|i've|my|me|when you|call back)\b/i.test(said) &&
  ((said.match(PRESS)?.length ?? 0) > 1 || (/^\W*this is (a|an) (\w+ )?(message|notice|call|announcement|alert)\b/i.test(said) && /\bpress\b/i.test(said)))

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
const BYE = /\b(bye|goodbye|adi[oó]s|that's (all|it)|have a (good|nice|great)|hang up|no,? thank|nothing else|i'm (good|all set)|take care(?! of))\b/i
const MAX_WORDS = 60
const count = (s: string) => s.split(/\s+/).filter(Boolean).length

// Pages the model may say without their dashes. They do not open without them.
const PAGES = ["ai-software", "free-audit", "amazon-listing-ads-fix", "walmart-listing-ads-fix", "weekly-ad-updates"]
const DASHES = ", with a dash between the words"

/** "slash a-b" becomes "slash a dash b". A longer one is said as words, and the dashes are explained once. */
function sayPages(text: string): string {
  let t = text
  for (const page of PAGES) t = t.replace(new RegExp(`\\bslash ${page.replaceAll("-", "(?: dash |-| )")}\\b`, "gi"), `slash ${page}`)
  t = t.replace(/\bslash ([a-z0-9]+(?: dash [a-z0-9]+)+)/gi, (_, slug: string) => "slash " + slug.replaceAll(/ dash /gi, "-"))
  const long = [...t.matchAll(/\bslash ([a-z0-9]+(?:-[a-z0-9]+){2,})/gi)].at(-1)
  if (long && !/dash(es)? (in )?between/i.test(t)) {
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

  // "I can pass it on if you'd like. Would you like me to do that?" is one offer.
  if (parts.length > 2 && /^would you like (me to|to)\b/i.test(parts.at(-1)!) && /\bi can (take|pass)\b/i.test(parts.at(-2)!)) parts = parts.slice(0, -1)
  // "Would you like a store or software?" is a real question, not an offer.
  while (parts.length > 1 && OFFER.test(parts.at(-1)!) && !/ or /i.test(parts.at(-1)!)) {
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
  const saysBye = /(\b(good)?bye|adi[oó]s|take care|have a (good|great|nice|wonderful) \w+)[\s.!]*$/i.test(out)
  if (end && !saysBye && !BYE.test(said)) end = false
  if (!end && saysBye && (BYE.test(said) || SELLING.test(said))) end = true
  return end ? `${out || "Goodbye."} ${END}` : out
}
