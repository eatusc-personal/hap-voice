// Emails the team inbox about each call and each text. Spam, and calls where
// nobody spoke, are left out. The receiving side fixes the address; this side
// only proves who it is. What fails keeps emailed_at empty and is retried by
// bin/sync-agent.sh.
import { sign } from "node:crypto"
import { readFileSync } from "node:fs"
import { config } from "./config"
import { getTurns, query, type Call, type Message, type TranscriptTurn } from "./db"

const when = (t: string | Date) =>
  new Date(t).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })
const link = (path: string) => (config.dashboardUrl ? `\nOpen it: ${config.dashboardUrl}${path}\n` : "")

export function callEmail(call: Call, turns: Pick<TranscriptTurn, "role" | "text">[]): { subject: string; text: string } {
  const left = !!(call.message || call.callback_number || call.caller_email)
  const facts: [string, string | null][] = [
    ["Name", call.caller_name],
    ["Business", call.caller_company],
    ["Call back", call.callback_number || call.from_number],
    ["Email", call.caller_email],
    ["Called from", call.from_number],
    ["When", `${when(call.started_at)} Pacific, ${call.duration_seconds ?? 0} seconds`],
    ["Message", call.message],
    ["Summary", call.summary],
  ]
  return {
    subject: `${left ? "Phone message" : "Phone call"} from ${call.caller_name || call.from_number}`,
    text:
      facts.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n") +
      (left ? "\n\nThe caller was told we reply within one business day." : "") +
      `\n${link(`/calls/${call.id}`)}\nWhat was said\n\n` +
      turns.map((t) => `${t.role === "caller" ? "Caller" : "Assistant"}: ${t.text}`).join("\n"),
  }
}

export function textEmail(m: Message): { subject: string; text: string } {
  // A login code is as good as a password, so it stays on the dashboard.
  const body = m.detected_code ? "(A verification code. Read it on the dashboard.)" : m.body || "(no words)"
  return {
    subject: `Text message from ${m.from_number}`,
    text: `From: ${m.from_number}\nWhen: ${when(m.received_at)} Pacific\n\n${body}\n${m.num_media ? `\nPictures or files: ${m.num_media}\n` : ""}${link("/messages")}`,
  }
}

async function send(email: { subject: string; text: string }): Promise<void> {
  const raw = JSON.stringify({ subject: email.subject, text: email.text.slice(0, 40_000), time: Date.now() })
  const res = await fetch(config.callEmailUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phone-signature": sign(null, Buffer.from(raw), readFileSync(config.callEmailKeyFile)).toString("base64"),
    },
    body: raw,
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

// Claims rows in one statement, so two events can't email the same one twice.
async function emailNew<T extends { id: number }>(table: "calls" | "messages", where: string, make: (row: T) => Promise<{ subject: string; text: string }>) {
  if (!config.callEmailUrl) return 0
  const rows = await query<T>(`UPDATE ${table} SET emailed_at = now() WHERE emailed_at IS NULL AND ${where} RETURNING *`)
  let failed = 0
  for (const row of rows) {
    try {
      await send(await make(row))
      console.log(`[email] ${table} ${row.id} sent`)
    } catch (err) {
      failed++
      await query(`UPDATE ${table} SET emailed_at = NULL WHERE id = $1`, [row.id])
      console.error(`[email] ${table} ${row.id} NOT sent (${(err as Error).message}); will retry`)
    }
  }
  return failed
}

export const emailNewCalls = () =>
  emailNew<Call>(
    "calls",
    `status = 'completed' AND NOT is_spam AND started_at > now() - interval '2 days'
       AND EXISTS (SELECT 1 FROM transcript_turns t WHERE t.call_id = calls.id AND t.role = 'caller')`,
    async (call) => callEmail(call, await getTurns(call.id)),
  )

export const emailNewTexts = () =>
  emailNew<Message>("messages", `direction = 'inbound' AND received_at > now() - interval '2 days'`, async (m) => textEmail(m))
