// Sends alerts for caller messages that were not delivered the first time.
import "../lib/load-env" // must be first
import { alertNewMessages } from "../lib/alert"
import { pool } from "../lib/db"

async function main() {
  const failed = await alertNewMessages()
  await pool.end()
  if (failed) throw new Error(`${failed} caller message(s) could not be sent`)
}
main().catch((e) => { console.error(e.message); process.exit(1) })
