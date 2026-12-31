import { describe, expect, it } from "vitest"
import { alertText } from "../lib/alert"
import type { Call } from "../lib/db"
import { splitEnd } from "../lib/llm/openrouter"

const call = { id: 7, from_number: "+12135550100", caller_name: "Dana", callback_number: "+12135550147", message: "Help with Walmart ads" } as Call

describe("alertText", () => {
  it("gives the number the caller asked us to use, and the one they called from", () => {
    const { subject, body } = alertText(call)
    expect(subject).toBe("Phone message from Dana")
    expect(body).toContain("Help with Walmart ads")
    expect(body).toContain("Call back: +12135550147")
    expect(body).toContain("Called from: +12135550100")
  })
  it("falls back to the caller's own number", () => {
    const { body } = alertText({ ...call, callback_number: null })
    expect(body).toContain("Call back: +12135550100")
    expect(body).not.toContain("Called from")
  })
})

describe("splitEnd", () => {
  it("never leaves the hang-up mark in the spoken text", () => {
    expect(splitEnd("Goodbye. [END]")).toEqual({ text: "Goodbye.", end: true })
    expect(splitEnd("How can I help?")).toEqual({ text: "How can I help?", end: false })
  })
})
