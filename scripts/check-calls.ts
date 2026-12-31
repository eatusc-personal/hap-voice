// Did every Retell call reach the dashboard? Compares Retell's list of recent
// calls with ours, and says why a call is missing.
//
//   npm run check:calls               look only
//   npm run check:calls -- --recover  also copy the missing ones into the dashboard
//
// Exit 0 = nothing is missing, 1 = something is, or the check could not run.
import "../lib/load-env" // must be first
import { config } from "../lib/config"
import { pool, queryOne, type Call } from "../lib/db"
import { signRetellBody } from "../lib/retell"

async function retell(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(config.retell.apiBase + path, {
    method,
    headers: { authorization: `Bearer ${config.retell.apiKey}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  if (!r.ok) throw new Error(`Retell ${path}: HTTP ${r.status}`)
  return r.json()
}

async function saved(call: any): Promise<Call | null> {
  const row = await queryOne<Call>(`SELECT * FROM calls WHERE retell_call_id = $1`, [call.call_id])
  return row && row.status !== "in_progress" ? row : null
}

async function main() {
  const recover = process.argv.includes("--recover")
  const { items } = await retell("POST", "/v3/list-calls", { limit: 20, sort_order: "descending" })
  const ended = items.filter((c: any) => c.call_status === "ended" || c.call_status === "error")
  let missing = 0
  const quiet = process.argv.includes("--quiet")
  for (const item of ended) {
    if (quiet && (await saved(item))) continue
    const call = await retell("GET", `/v2/get-call/${item.call_id}`)
    const when = new Date(call.start_timestamp).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })
    const log = call.public_log_url ? await fetch(call.public_log_url).then((r) => r.text()).catch(() => "") : ""
    const refused = log.includes("Invalid Retell signature")
    let row = await saved(call)
    if (!row && recover) {
      // Same route and checks as a real event, signed with our own key.
      const body = JSON.stringify({ event: "call_analyzed", call })
      const r = await fetch(`http://127.0.0.1:${config.port}/api/retell/events`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-retell-signature": signRetellBody(body, config.retell.apiKey) },
        body,
      })
      row = r.ok ? await saved(call) : null
      if (row) { console.log(`RECOVERED  ${when}`); continue }
    }
    if (!row) missing++
    console.log(`${row ? "saved     " : "MISSING   "} ${when}${refused ? "  (Retell's signature did not match)" : ""}`)
  }
  console.log(missing ? `${missing} of ${ended.length} calls are missing from the dashboard.` : `All ${ended.length} calls are in the dashboard.`)
  await pool.end()
  process.exit(missing ? 1 : 0)
}
main().catch((e) => { console.error("CHECK FAILED:", e.message); process.exit(1) })
