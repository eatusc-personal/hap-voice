import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  transcribe: vi.fn(), generateReply: vi.fn(), addTurn: vi.fn(async () => {}), pieces: 2, failAfter: -1, gate: null as null | Promise<void>, said: [] as unknown[],
}))
vi.mock("../lib/stt", () => ({ getStt: () => ({ transcribe: m.transcribe }) }))
vi.mock("../lib/tts", () => ({
  APOLOGY_TEXT: "Apology.", apology: () => new Int16Array(160),
  getTts: () => ({
    async *stream(text: string, _signal: unknown, before?: string) {
      m.said.push([text, before])
      for (let i = 0; i < m.pieces; i++) {
        if (i === m.failAfter) throw new Error("voice down")
        if (i === 1 && m.gate) await m.gate
        yield Buffer.alloc(800)
      }
    },
  }),
}))
vi.mock("../lib/llm/openrouter", () => ({
  generateReply: m.generateReply, warmUp: async () => {}, extractCallDetails: vi.fn(), scoreSpam: vi.fn(),
  splitEnd: (r: string) => ({ text: r.replace("[END]", "").trim(), end: r.includes("[END]") }),
}))
vi.mock("../lib/alert", () => ({ sendAlerts: async () => {} }))
vi.mock("../lib/config", () => ({ config: { llm: { apiKey: "" } } }))
vi.mock("../lib/settings", () => ({ getSettings: async () => ({ greeting: "Hello." }) }))
vi.mock("../lib/db", () => ({ addTurn: m.addTurn, getTurns: async () => [], updateCall: async () => {}, queryOne: async () => ({ id: 1, from_number: "+1" }) }))
import { CallSession } from "../lib/telephony/call-session"
import { pcm16ToMulaw } from "../lib/audio/mulaw"

const frame = (loud: boolean) => JSON.stringify({ event: "media", media: { payload: pcm16ToMulaw(new Int16Array(160).fill(loud ? 4000 : 0)).toString("base64") } })
const settle = () => new Promise((r) => setTimeout(r, 5))

async function start() {
  const sent: { event: string; mark?: { name: string } }[] = []
  const close = vi.fn()
  const call = new CallSession({ send: (t) => sent.push(JSON.parse(t)), close })
  await call.handleMessage(JSON.stringify({ event: "start", start: { streamSid: "s", customParameters: { callId: "1" } } }))
  // The greeting has played.
  await call.handleMessage(JSON.stringify({ event: "mark", mark: sent.at(-1)!.mark }))
  sent.length = 0
  m.addTurn.mockClear()
  const feed = async (loud: boolean, ms: number) => {
    for (let i = 0; i < ms / 20; i++) void call.handleMessage(frame(loud))
    await settle()
  }
  return { call, sent, close, feed, sound: () => sent.filter((x) => x.event === "media").length }
}

describe("a turn on a call", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {})
    m.transcribe.mockReset().mockResolvedValue("How much?")
    m.generateReply.mockReset().mockResolvedValue("It's $399.")
    Object.assign(m, { pieces: 2, failAfter: -1, gate: null })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it("thinks during the pause, but says nothing before the caller has finished", async () => {
    const c = await start()
    await c.feed(true, 400)
    await c.feed(false, 400)
    expect(m.generateReply).toHaveBeenCalledTimes(1)
    expect(c.sound()).toBe(0)
    expect(m.addTurn).not.toHaveBeenCalled()
    await c.feed(false, 500)
    expect(c.sound()).toBe(2)
    expect(m.generateReply).toHaveBeenCalledTimes(1)
    expect(m.addTurn.mock.calls).toEqual([[1, "caller", "How much?"], [1, "assistant", "It's $399."]])
  })

  it("throws the early answer away when the caller goes on, and answers all of it", async () => {
    const c = await start()
    await c.feed(true, 400)
    await c.feed(false, 400)
    m.transcribe.mockResolvedValue("How much, for Walmart?")
    m.generateReply.mockResolvedValue("Also $399.")
    await c.feed(true, 400)
    expect(m.generateReply.mock.calls[0][2].aborted).toBe(true)
    await c.feed(false, 900)
    expect(m.addTurn.mock.calls).toEqual([[1, "caller", "How much, for Walmart?"], [1, "assistant", "Also $399."]])
    expect(m.generateReply.mock.lastCall?.[0]).toEqual([{ role: "user", content: "How much, for Walmart?" }])
  })

  it("stops in the middle of the voice when interrupted, and does not hang up", async () => {
    const c = await start()
    m.generateReply.mockResolvedValue("Goodbye. [END]")
    let open = () => {}
    m.gate = new Promise((r) => { open = r })
    await c.feed(true, 400)
    await c.feed(false, 900)
    expect(c.sound()).toBe(1)
    await c.feed(true, 100)
    open()
    await settle()
    expect(c.sound()).toBe(1)
    expect(c.sent.map((x) => x.event)).toEqual(["media", "clear"])
    expect(m.addTurn.mock.lastCall).toEqual([1, "assistant", "Goodbye."])
    expect(c.close).not.toHaveBeenCalled()
  })

  it("starts with the first sentence, and says the rest once", async () => {
    let finish = (_: string) => { void _ }
    m.generateReply.mockImplementation((_h, _o, _s, onFirst) => { onFirst("It's $399, once."); return new Promise((r) => { finish = r }) })
    const c = await start()
    await c.feed(true, 400)
    await c.feed(false, 900)
    expect(c.sent.map((x) => x.event)).toEqual(["media", "media"])
    finish("It's $399, once. Goodbye. [END]")
    await settle()
    expect(c.sent.map((x) => x.event)).toEqual(["media", "media", "media", "media", "mark"])
    expect(m.said.slice(-2)).toEqual([["It's $399, once.", undefined], ["Goodbye.", "It's $399, once."]])
    expect(m.addTurn.mock.lastCall).toEqual([1, "assistant", "It's $399, once. Goodbye."])
    expect(c.close).not.toHaveBeenCalled()
    await c.call.handleMessage(JSON.stringify({ event: "mark", mark: c.sent.at(-1)!.mark }))
    expect(c.close).toHaveBeenCalledTimes(1)
  })

  it("remembers only the first sentence when interrupted before the rest", async () => {
    m.generateReply.mockImplementation((_h, _o, signal: AbortSignal, onFirst) => {
      onFirst("It's $399, once.")
      return new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))))
    })
    const c = await start()
    await c.feed(true, 400)
    await c.feed(false, 900)
    await c.feed(true, 200)
    expect(c.sent.map((x) => x.event)).toEqual(["media", "media", "clear"])
    expect(m.addTurn.mock.lastCall).toEqual([1, "assistant", "It's $399, once."])
    m.generateReply.mockResolvedValue("Sure.")
    await c.feed(false, 900)
    expect(m.generateReply.mock.lastCall?.[0].at(-2)).toEqual({ role: "assistant", content: "It's $399, once." })
  })

  it("hangs up only after the goodbye has played", async () => {
    const c = await start()
    m.generateReply.mockResolvedValue("Goodbye. [END]")
    await c.feed(true, 400)
    await c.feed(false, 900)
    expect(c.close).not.toHaveBeenCalled()
    await c.call.handleMessage(JSON.stringify({ event: "mark", mark: c.sent.at(-1)!.mark }))
    expect(c.close).toHaveBeenCalledTimes(1)
  })

  it("plays the recorded apology when the voice fails, also halfway", async () => {
    for (const failAfter of [0, 1]) {
      m.failAfter = failAfter
      const c = await start()
      await c.feed(true, 400)
      await c.feed(false, 900)
      expect(m.addTurn.mock.lastCall).toEqual([1, "assistant", "Apology."])
      expect(c.sent.at(-1)!.event).toBe("mark")
    }
  })
})
