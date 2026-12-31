import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { create } = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock("@anthropic-ai/sdk", () => ({ default: class {
    messages = {
      stream: (...args: unknown[]) => {
        let onText = (_new: string, _all: string) => { void _new; void _all }
        return {
          on: (_: string, f: typeof onText) => { onText = f },
          finalMessage: async () => {
            const r = await create(...args)
            let all = ""
            for (const word of (r.content.at(-1).text as string).split(/(?<= )/)) onText(word, (all += word))
            if (r.breaks) throw new Error("connection lost")
            return r
          },
        }
      },
    }
  },
}))
vi.mock("../lib/settings", () => ({ getSettings: async () => ({ llmModel: "claude-sonnet-5-6", businessName: "Help a Product" }) }))
vi.mock("../lib/config", () => ({ config: { llm: { apiKey: "o", claudeKey: "c", baseUrl: "https://backup.test" } } }))
import { generateReply } from "../lib/llm/openrouter"

const ok = (text: string, stop_reason = "end_turn") => ({ content: [{ type: "thinking", thinking: "" }, { type: "text", text }], stop_reason, usage: {} })
const backup = vi.fn(async (_url: string, init: RequestInit) => {
  void init
  return new Response(JSON.stringify({ choices: [{ message: { content: "From the backup." } }] }))
})
const call = [{ role: "assistant" as const, content: "Hello." }, { role: "user" as const, content: "What do you do?" }]

describe("replies from Claude", () => {
  beforeEach(() => { create.mockReset(); backup.mockClear(); vi.stubGlobal("fetch", backup); vi.spyOn(console, "error").mockImplementation(() => {}) })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it("speaks Claude's words, and starts the talk with the caller", async () => {
    create.mockResolvedValue(ok("We run online stores."))
    expect(await generateReply(call)).toBe("We run online stores.")
    expect(create.mock.calls[0][0].messages).toEqual([{ role: "user", content: "What do you do?" }])
    expect(backup).not.toHaveBeenCalled()
  })
  it("uses the backup model when Claude fails, stops early or says nothing", async () => {
    for (const bad of [() => Promise.reject(new Error("credit balance is too low")), async () => ok("Half a", "max_tokens"), async () => ok("", "refusal")]) {
      create.mockImplementationOnce(bad)
      expect(await generateReply(call)).toBe("From the backup.")
      expect(JSON.parse(String(backup.mock.lastCall?.[1].body)).model).toBe("openai/gpt-4.1-mini")
    }
  })
  it("hands over the first sentence early, and the full reply starts with it", async () => {
    const firsts: string[] = []
    create.mockResolvedValue(ok("It's $399, once, for up to 5 products. You pay after we deliver. What's your name?"))
    const reply = await generateReply(call, {}, undefined, (s) => firsts.push(s))
    expect(firsts).toEqual(["It's $399, once, for up to 5 products."])
    expect(reply).toBe("It's $399, once, for up to 5 products. You pay after we deliver. What's your name?")
  })
  it("keeps to the first sentence when Claude breaks off after it", async () => {
    create.mockResolvedValue({ ...ok("It's $399, once, for up to 5 products. You pay af"), breaks: true })
    expect(await generateReply(call, {}, undefined, () => {})).toBe("It's $399, once, for up to 5 products.")
    expect(backup).not.toHaveBeenCalled()
  })
  it("asks nobody else when the caller interrupted", async () => {
    const stop = new AbortController()
    create.mockImplementationOnce(() => { stop.abort(); return Promise.reject(new Error("aborted")) })
    await expect(generateReply(call, {}, stop.signal)).rejects.toThrow()
    expect(backup).not.toHaveBeenCalled()
  })
})
