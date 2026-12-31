// Tells a person when a caller left a message.
//
// CALL_ALERT_COMMAND is a program that takes a subject and a body and exits 0
// when the alert was delivered. A message whose alert failed keeps alerted_at
// empty, so bin/sync-agent.sh sends it again on its next run.
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { config } from "./config"
import { query, type Call } from "./db"
import { emailNewCalls, emailNewTexts } from "./email"

const run = promisify(execFile)

export function alertText(call: Call): { subject: string; body: string } {
  const who = call.caller_name || "Someone"
  const number = call.callback_number || call.from_number
  return {
    subject: `Phone message from ${who}`,
    body: [
      call.message || call.summary || call.reason,
      `Call back: ${number}${call.caller_email ? ` or ${call.caller_email}` : ""}`,
      call.callback_number && call.callback_number !== call.from_number ? `Called from: ${call.from_number}` : null,
      call.caller_company ? `Business: ${call.caller_company}` : null,
      `Call ${call.id} on the phone dashboard. The caller was told we reply within one business day.`,
    ].filter(Boolean).join("\n"),
  }
}

/** Sends everything not sent yet. Returns how many could not be delivered. */
export async function sendAlerts(): Promise<number> {
  const failed = await Promise.all([alertNewMessages(), emailNewCalls(), emailNewTexts()])
  return failed.reduce((a, b) => a + b, 0)
}

async function alertNewMessages(): Promise<number> {
  const [command, ...args] = config.callAlertCommand.split(" ").filter(Boolean)
  if (!command) return 0
  // Claimed in one statement, so two events for one call can't both send it.
  const calls = await query<Call>(
    `UPDATE calls SET alerted_at = now()
      WHERE alerted_at IS NULL AND status = 'completed' AND NOT is_spam
        AND started_at > now() - interval '2 days'
        AND (message IS NOT NULL OR callback_number IS NOT NULL OR caller_email IS NOT NULL)
      RETURNING *`,
  )
  let failed = 0
  for (const call of calls) {
    const { subject, body } = alertText(call)
    try {
      await run(command, [...args, subject, body], { timeout: 30_000 })
      console.log(`[alert] message from call ${call.id} sent`)
    } catch (err) {
      failed++
      await query(`UPDATE calls SET alerted_at = NULL WHERE id = $1`, [call.id])
      // Not err.message: it repeats the command line, with the caller's details.
      console.error(`[alert] call ${call.id} NOT sent (exit ${(err as { code?: unknown }).code ?? "timeout"}); will retry`)
    }
  }
  return failed
}
