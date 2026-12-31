// The phone's replies from Claude, straight from the Claude API. Takes its key as
// an argument so scripts/test-agent.mjs, on plain node, tests this same code.
import Anthropic from "@anthropic-ai/sdk"

export const isClaude = (model: string) => model.startsWith("claude-")

// Tested on 2026-12-31: low effort answers in about 1.3 seconds and got 59 of 60
// unseen calls right. Sonnet 5.5 can also skip most of its thinking; 5.6 cannot.
const SETTINGS: Record<string, Partial<Anthropic.MessageCreateParamsNonStreaming>> = {
  "claude-sonnet-5-5": { thinking: { type: "between_tools" }, output_config: { effort: "low" } },
}
const DEFAULT: Partial<Anthropic.MessageCreateParamsNonStreaming> = { output_config: { effort: "low" } }

let client: Anthropic | null = null
let clientKey = ""

export async function askClaude(
  opts: { apiKey: string; model: string; system: string; messages: { role: string; content: string }[]; timeoutMs: number; signal?: AbortSignal },
): Promise<{ text: string; usage: Anthropic.Usage }> {
  if (!opts.apiKey) throw new Error("ANTHROPIC_API_KEY not set")
  if (!client || clientKey !== opts.apiKey) {
    // No retries: a caller is waiting, and another model takes over instead.
    client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 })
    clientKey = opts.apiKey
  }
  // Our greeting is not part of what the model sees: a conversation starts with the caller.
  const first = opts.messages.findIndex((m) => m.role === "user")
  const messages = opts.messages.slice(Math.max(0, first)).map((m) => ({ role: m.role === "assistant" ? ("assistant" as const) : ("user" as const), content: m.content }))
  const res = await client.messages.create(
    {
      model: opts.model,
      max_tokens: 1000, // Includes its thinking. Replies themselves are short.
      ...(SETTINGS[opts.model] ?? DEFAULT),
      // The rules and facts are the same on every turn: cached, they cost a twentieth.
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      messages,
    },
    { signal: opts.signal, timeout: opts.timeoutMs },
  )
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join(" ").trim()
  if (res.stop_reason !== "end_turn" || !text) throw new Error(`Claude gave no full reply (${res.stop_reason})`)
  return { text, usage: res.usage }
}
