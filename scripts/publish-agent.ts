// Publishes the current prompt and facts to the LIVE Retell agent.
import "../lib/load-env" // must be first
import { pool } from "../lib/db"
import { provisionRetellAgent } from "../lib/retell"

async function main() {
  const r = await provisionRetellAgent()
  console.log(`live agent ${r.created ? "created" : "updated and published"}: ${r.agentId}`)
  await pool.end()
}
main().catch((e) => { console.error("NOT published:", e.message); process.exit(1) })
