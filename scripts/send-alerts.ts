// Sends alerts for caller messages that were not delivered the first time.
import "../lib/load-env" // must be first
import { sendAlerts } from "../lib/alert"
import { pool } from "../lib/db"

async function main() {
  const failed = await sendAlerts()
  await pool.end()
  if (failed) throw new Error(`${failed} alert(s) about calls or texts could not be sent`)
}
main().catch((e) => { console.error(e.message); process.exit(1) })
