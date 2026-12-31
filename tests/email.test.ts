import { describe, expect, it } from "vitest"
import type { Call, Message } from "../lib/db"
import { callEmail, textEmail } from "../lib/email"

const call = { id: 7, from_number: "+12135550100", caller_name: "Dana", callback_number: "+12135550147", message: "Help with Walmart ads", started_at: "2026-12-31T16:49:00Z", duration_seconds: 142 } as Call
const text = { id: 1, from_number: "+12135550100", body: "Your code is 482913", num_media: 0, received_at: "2026-12-31T16:49:00Z" } as Message

describe("callEmail", () => {
  it("puts the message, the number and what was said in the email", () => {
    const { subject, text } = callEmail(call, [{ role: "caller", text: "Hi" }, { role: "assistant", text: "Hello" }])
    expect(subject).toBe("Phone message from Dana")
    expect(text).toContain("Call back: +12135550147")
    expect(text).toContain("8:49")
    expect(text).toContain("Caller: Hi\nAssistant: Hello")
  })
  it("calls it a call when nothing was left", () => {
    expect(callEmail({ ...call, message: null, callback_number: null, caller_name: null } as Call, []).subject).toBe("Phone call from +12135550100")
  })
})

describe("textEmail", () => {
  it("never emails a login code", () => {
    expect(textEmail({ ...text, detected_code: "482913" } as Message).text).not.toContain("482913")
    expect(textEmail({ ...text, body: "Call me" } as Message).text).toContain("Call me")
  })
})
