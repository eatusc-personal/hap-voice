import { Vad } from "../audio/vad"
import { mulawToPcm16, pcm16ToMulaw } from "../audio/mulaw"
import { getStt } from "../stt"
import { APOLOGY_TEXT, apology, getTts } from "../tts"
import {
  type ChatMessage,
  generateReply,
  splitEnd,
  warmUp,
  extractCallDetails,
  scoreSpam,
} from "../llm/openrouter"
import { sendAlerts } from "../alert"
import { config } from "../config"
import { restOf } from "../shape"
import { getSettings } from "../settings"
import {
  addTurn,
  getTurns,
  queryOne,
  updateCall,
  type Call,
} from "../db"
import {
  clearMessage,
  markMessage,
  mediaMessage,
  type TwilioInbound,
} from "./twilio-stream"

export interface Transport {
  send(text: string): void
  close?(): void
}

const MULAW_CHUNK = 3200 // ~400ms of 8kHz µ-law per media message

const END_SILENCE_MS = 800

type Heard = "heard" | "no" | "failed"

/** A turn's thinking: what the caller said, and the answer to it. */
interface Work {
  abort: AbortController
  heard: Promise<{ text: string; ms: number }>
  /** The first sentence, as soon as it is written; null when it came all at once. */
  first: Promise<string | null>
  reply: Promise<{ text: string; ms: number }>
}

export class CallSession {
  // Speaking starts after 0.8 s of quiet, but thinking starts at a 0.2 s pause.
  // If the caller goes on, that work is thrown away and nobody noticed.
  private vad = new Vad({ sampleRate: 8000, endSilenceMs: END_SILENCE_MS, pauseMs: 200 })
  private ahead: Work | null = null
  private stt = getStt()
  private tts = getTts()

  private streamSid = ""
  private callId: number | null = null
  private fromNumber = "unknown"
  private startedAtMs = Date.now()

  private history: ChatMessage[] = []
  private assistantSpeaking = false
  private currentMark = ""
  private hangUpAfter: string | null = null
  private llmFailures = 0
  private turnBusy = false
  private pendingUtterances: Int16Array[] = []
  private finalized = false
  private responseSeq = 0
  // Cancels the in-flight turn's LLM + TTS work when the caller barges in, so a
  // stale reply can't finish generating and get spoken over the new turn.
  private currentTurnAbort: AbortController | null = null

  constructor(private transport: Transport) {
    this.vad.onSpeechStart = () => this.onCallerSpeechStart()
    this.vad.onUtterance = (pcm) => this.onUtterance(pcm)
    this.vad.onPause = (pcm) => {
      if (!this.turnBusy && this.callId != null && !this.finalized) this.ahead = this.think(pcm)
    }
    this.vad.onResume = () => this.dropAhead()
  }

  private log(...args: any[]) {
    console.log(`[call ${this.callId ?? "?"}]`, ...args)
  }

  // ─── Inbound message router ───────────────────────────────────────────────

  async handleMessage(raw: string) {
    let msg: TwilioInbound
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }

    switch (msg.event) {
      case "start":
        await this.onStart(msg)
        break
      case "media":
        this.onMedia(msg.media.payload)
        break
      case "mark":
        if (msg.mark.name === this.currentMark) {
          this.assistantSpeaking = false
          // The goodbye has finished playing. Closing the stream ends the call.
          if (this.hangUpAfter === this.currentMark) this.transport.close?.()
        }
        break
      case "stop":
        await this.finalize()
        break
    }
  }

  private async onStart(msg: Extract<TwilioInbound, { event: "start" }>) {
    const sttPrepareStarted = Date.now()
    const sttReady = this.stt.prepare?.().catch((err) => {
      this.log("STT warm-up error:", (err as Error).message)
    })

    this.streamSid = msg.start.streamSid
    const params = msg.start.customParameters ?? {}
    this.fromNumber = params.from ?? "unknown"

    // Streams must reference a live call created by the signature-validated
    // voice webhook (its TwiML always passes callId). The /media endpoint is
    // public, so anything without that handle is rejected before it can burn
    // STT/LLM/TTS resources.
    if (params.callId) {
      const existing = await queryOne<Call>(
        `SELECT * FROM calls WHERE id = $1 AND status = 'in_progress'`,
        [Number(params.callId)],
      )
      if (existing) {
        this.callId = existing.id
        this.fromNumber = existing.from_number
      }
    }
    if (this.callId == null) {
      console.warn("[media ws] rejected stream without a valid in-progress callId")
      this.finalized = true // nothing to record; skip finalize work on close
      this.transport.close?.()
      return
    }
    await updateCall(this.callId, { stream_sid: this.streamSid })

    this.startedAtMs = Date.now()
    this.log("started, from", this.fromNumber)
    void warmUp().catch((err) => this.log("model warm-up error:", (err as Error).message))
    const { greeting } = await getSettings()
    if ((await this.speak(greeting)) === "heard") await this.recordTurn("assistant", greeting)
    if (sttReady) {
      await sttReady
      this.log(`STT ready in ${Date.now() - sttPrepareStarted}ms`)
    }
  }

  private onMedia(payloadB64: string) {
    const mulaw = Buffer.from(payloadB64, "base64")
    const pcm = mulawToPcm16(mulaw)
    this.vad.push(pcm)
  }

  // ─── Barge-in ─────────────────────────────────────────────────────────────

  private onCallerSpeechStart() {
    // Cancel any in-flight LLM/TTS work first — whether or not audio is already
    // playing, the caller has moved on, so a reply still being generated must
    // not be spoken. The turn's post-await guards drop it once aborted.
    this.currentTurnAbort?.abort()
    this.hangUpAfter = null

    if (this.assistantSpeaking) {
      this.log("barge-in — caller interrupted")
      this.transport.send(clearMessage(this.streamSid))
      this.assistantSpeaking = false
      this.currentMark = ""
    }
  }

  // ─── Turn handling ────────────────────────────────────────────────────────

  private dropAhead() {
    this.ahead?.abort.abort()
    this.ahead = null
  }

  /** Transcribe and answer, without recording or saying anything yet. */
  private think(pcm: Int16Array): Work {
    const abort = new AbortController()
    const started = Date.now()
    const heard = this.stt.transcribe(pcm, 8000, abort.signal).then((t) => ({ text: t.trim(), ms: Date.now() - started }))
    let onFirst: (s: string | null) => void = () => {}
    const first = new Promise<string | null>((resolve) => { onFirst = resolve })
    const reply = heard.then(async ({ text }) => {
      if (!text || abort.signal.aborted) return { text: "", ms: 0 }
      const asked = Date.now()
      return { text: await generateReply([...this.history, { role: "user", content: text }], {}, abort.signal, onFirst), ms: Date.now() - asked }
    })
    // Whoever uses the work sees the error; work that is dropped has nobody.
    heard.catch(() => {})
    reply.then(() => onFirst(null), () => onFirst(null))
    return { abort, heard, first, reply }
  }

  private onUtterance(pcm: Int16Array) {
    const ahead = this.ahead
    this.ahead = null
    // Serialize turns: if we're mid-turn, buffer everything the caller says so the
    // next turn transcribes all of it — never drop what they told us.
    if (this.turnBusy) {
      this.pendingUtterances.push(pcm)
      return
    }
    void this.processTurn(ahead ?? this.think(pcm), Date.now() - END_SILENCE_MS)
  }

  private drainPending(): Int16Array | null {
    if (this.pendingUtterances.length === 0) return null
    const total = this.pendingUtterances.reduce((n, u) => n + u.length, 0)
    const merged = new Int16Array(total)
    let o = 0
    for (const u of this.pendingUtterances) {
      merged.set(u, o)
      o += u.length
    }
    this.pendingUtterances = []
    return merged
  }

  private async processTurn(work: Work, quietSince: number) {
    this.turnBusy = true
    const { abort } = work
    this.currentTurnAbort = abort
    try {
      const { text, ms: sttMs } = await work.heard
      if (!text) {
        this.log(`empty transcription, ignoring (STT ${sttMs}ms)`)
        return
      }
      this.log(`caller (STT ${sttMs}ms):`, text)
      await this.recordTurn("caller", text)
      this.history.push({ role: "user", content: text })

      // Start speaking the first sentence while the rest is being written.
      const first = await work.first
      if (abort.signal.aborted) return
      const opening = first ? this.speak(first, abort.signal, { quietSince, more: true }) : null

      let reply: string
      let llmMs = 0
      try {
        ;({ text: reply, ms: llmMs } = await work.reply)
        this.llmFailures = 0
      } catch (err) {
        // A barge-in aborts the request: expected, not an error.
        if (abort.signal.aborted) return void (await this.keep(first, opening))
        this.log("LLM error:", (err as Error).message)
        // Twice in a row is an outage, not a blip. Don't make the caller repeat
        // themselves forever: play the recording, which says how to reach us.
        if (++this.llmFailures >= 2) return this.playApology()
        reply = "Sorry, I'm having trouble hearing you. Could you say that again?"
      }
      const { text: spoken, end } = splitEnd(reply)
      reply = spoken || (end ? "Goodbye." : "Could you repeat that?")
      this.log(`assistant (LLM ${llmMs}ms):`, reply)

      if (!first || !opening) {
        // Caller interrupted while we were generating: abandon this reply so it
        // never lands on top of the new turn.
        if (abort.signal.aborted) return
        await this.keep(reply, this.speak(reply, abort.signal, { quietSince, hangUp: end }))
        return
      }
      const heardFirst = await opening
      if (heardFirst === "failed") return
      const rest = restOf(reply, first)
      const heardRest = heardFirst === "heard" && !abort.signal.aborted
        ? await this.speak(rest, abort.signal, { hangUp: end, before: first })
        : "no"
      // Keep only what the caller heard, so the next answer builds on that.
      await this.keep(heardRest === "heard" ? reply : first, opening)
      if (heardRest === "failed") await this.playApology()
    } catch (err) {
      this.log("turn error:", (err as Error).message)
    } finally {
      this.turnBusy = false
      if (this.currentTurnAbort === abort) this.currentTurnAbort = null
      // Drain anything the caller said while we worked, as one combined turn.
      const next = this.drainPending()
      if (next) void this.processTurn(this.think(next), Date.now() - END_SILENCE_MS)
    }
  }

  // ─── Speaking ─────────────────────────────────────────────────────────────

  /** Record a reply and remember it, but only if the caller heard it. */
  private async keep(text: string | null, spoken: Promise<Heard> | null) {
    if (!text || (await spoken) !== "heard") return
    this.history.push({ role: "assistant", content: text })
    await this.recordTurn("assistant", text)
  }

  // Plays the voice as it is made. "no": dropped by a barge-in before a sound.
  // "failed": the voice broke; without `before`, the apology is already playing.
  private async speak(
    text: string,
    signal?: AbortSignal,
    opts: { quietSince?: number; more?: boolean; hangUp?: boolean; before?: string } = {},
  ): Promise<Heard> {
    const started = Date.now()
    let heard = false
    try {
      if (text) {
        for await (const piece of this.tts.stream(text, signal, opts.before)) {
          if (signal?.aborted) break
          if (!heard) {
            heard = true
            if (!opts.before) this.startAudio()
            this.log(`voice started in ${Date.now() - started}ms` + (opts.quietSince ? `, caller waited ${Date.now() - opts.quietSince}ms` : ""))
          }
          this.sendMulaw(piece)
        }
      }
      if (signal?.aborted) return heard ? "heard" : "no"
      if (!opts.more) {
        if (opts.hangUp) this.hangUpAfter = this.currentMark
        this.endAudio()
      }
      return "heard"
    } catch (err) {
      if (signal?.aborted) return heard ? "heard" : "no"
      this.log("TTS error, playing the recorded apology:", (err as Error).message)
      if (!opts.before) await this.playApology()
      return "failed"
    }
  }

  /** The recording for an outage, then hang up. */
  private async playApology(): Promise<void> {
    await this.recordTurn("assistant", APOLOGY_TEXT)
    this.sendAudio(apology())
    this.hangUpAfter = this.currentMark
  }

  private sendAudio(pcm8k: Int16Array) {
    this.startAudio()
    this.sendMulaw(pcm16ToMulaw(pcm8k))
    this.endAudio()
  }

  private startAudio() {
    this.currentMark = `resp-${++this.responseSeq}`
    this.assistantSpeaking = true
  }

  private sendMulaw(mulaw: Buffer) {
    for (let off = 0; off < mulaw.length; off += MULAW_CHUNK) {
      this.transport.send(mediaMessage(this.streamSid, mulaw.subarray(off, off + MULAW_CHUNK).toString("base64")))
    }
  }

  /** Twilio sends the mark back when everything before it has played. */
  private endAudio() {
    this.transport.send(markMessage(this.streamSid, this.currentMark))
  }

  private async recordTurn(role: "caller" | "assistant", text: string) {
    if (this.callId == null) return
    try {
      await addTurn(this.callId, role, text)
    } catch (err) {
      this.log("addTurn error:", (err as Error).message)
    }
  }

  // ─── Finalize ─────────────────────────────────────────────────────────────

  async finalize() {
    if (this.finalized || this.callId == null) return
    this.finalized = true
    this.vad.flush()

    const durationSeconds = Math.round((Date.now() - this.startedAtMs) / 1000)
    this.log("ended, duration", durationSeconds, "s")

    const turns = await getTurns(this.callId)
    const transcript = turns
      .map((t) => `${t.role === "caller" ? "Caller" : "Assistant"}: ${t.text}`)
      .join("\n")

    const patch: Partial<Call> = {
      status: "completed",
      ended_at: new Date().toISOString(),
      duration_seconds: durationSeconds,
    }

    if (transcript && config.llm.apiKey) {
      try {
        const [details, spam] = await Promise.all([
          extractCallDetails(transcript),
          scoreSpam(transcript, this.fromNumber),
        ])
        Object.assign(patch, {
          caller_name: details.caller_name,
          caller_company: details.caller_company,
          caller_email: details.caller_email,
          reason: details.reason,
          callback_number: details.callback_number,
          message: details.message,
          summary: details.summary,
          spam_score: spam.spam_score,
          spam_reason: spam.spam_reason,
          is_spam: spam.is_spam,
        })
      } catch (err) {
        this.log("analysis error:", (err as Error).message)
      }
    }

    await updateCall(this.callId, patch)
    this.log("finalized")
    await sendAlerts().catch((err) => this.log("alert error:", (err as Error).message))
  }
}
