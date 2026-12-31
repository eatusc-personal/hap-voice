// Prints the prompt our own pipeline uses. For scripts/test-agent.mjs --local.
import "../lib/load-env" // must be first
import { pool } from "../lib/db"
import { systemPrompt } from "../lib/llm/openrouter"

async function main() {
  process.stdout.write((await systemPrompt({ businessName: "Help a Product" }, { local: true })).content)
  await pool.end()
}
main().catch((e) => { console.error(e.message); process.exit(1) })
