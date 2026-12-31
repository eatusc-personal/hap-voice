import { describe, expect, it } from "vitest"
import { allAnswers, approvedAnswer, currentAnswers, outdated, pickMessages, useAnswer } from "../lib/answers"
import { shapeReply } from "../lib/shape"

const all = allAnswers()
const facts = Object.values(all).flatMap((a) => a.facts).join("\n")
const user = (content: string) => [{ role: "user", content }]

describe("approved answers", () => {
  it("are short, speakable and never change on the way to the caller", () => {
    for (const [id, a] of Object.entries(all)) {
      expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/)
      expect(a.say.split(/\s+/).length, id).toBeLessThanOrEqual(52)
      expect(a.say, id).not.toMatch(/https?:|\*\*|\u2014|helpaproduct\.com\//)
      expect(outdated(a, facts), id).toBeNull()
      expect(shapeReply(a.say, user("Can I talk to someone about this?")), id).toBe(a.say)
    }
  })
  it("switch off when a fact changes", () => {
    const now = facts.replaceAll("costs $399, once", "costs $449, once")
    expect(currentAnswers(now)["price-one"]).toBeUndefined()
    expect(pickMessages(user("How much?"), now)[0].content).not.toContain("price-one:")
    expect(useAnswer("#price-one", user("How much?"), now)).toBeNull()
    expect(outdated({ ...all.hourly, say: "It's $90 an hour." }, facts)).toContain("90")
  })
  it("are used only for a known id", () => {
    for (const ok of ["hourly", "#hourly", "`hourly`.", " hourly\n"]) expect(useAnswer(ok, user("What's your rate?"), facts)).toBe(all.hourly.say)
    for (const no of ["none", "", "hourly where", "made-up", "constructor"]) expect(useAnswer(no, user("Hm?"), facts)).toBeNull()
  })
  it("need both a pick and a yes", async () => {
    const run = (...replies: string[]) => approvedAnswer(user("What's your rate?"), facts, async () => replies.shift() ?? "")
    expect(await run("hourly", "yes")).toBe(all.hourly.say)
    expect(await run("hourly", "no")).toBeNull()
    expect(await run("hourly", "")).toBeNull()
    expect(await run("none", "yes")).toBeNull()
  })
  it("never skip a read-back or repeat themselves", () => {
    expect(useAnswer("hourly", user("It's 213-555-0147, what's your rate?"), facts)).toBeNull()
    expect(useAnswer("hourly", user("dana at yahoo dot com, what's your rate?"), facts)).toBeNull()
    expect(useAnswer("hourly", [...user("Rate?"), { role: "assistant", content: all.hourly.say }, ...user("For apps too?")], facts)).toBeNull()
  })
})
