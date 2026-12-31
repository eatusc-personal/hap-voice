// Puts this folder's prompt on the TEST copy of the phone agent (made the first
// time). The live agent and the phone line are not touched.
import "../lib/load-env" // must be first
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { pool } from "../lib/db"
import { agentSpec, createTestAgent, updateTestAgent } from "../lib/retell"

const FILE = ".test-agent-id"
async function main() {
  const spec = await agentSpec({
    businessName: "Help a Product",
    greeting: "Thanks for calling Help a Product. This is Jessica, the AI assistant. How can I help you?",
  })
  let id = existsSync(FILE) ? readFileSync(FILE, "utf8").trim() : ""
  if (id) await updateTestAgent(id, spec)
  else writeFileSync(FILE, (id = await createTestAgent(spec, "11labs-Marissa")) + "\n")
  console.log(`test copy ready: ${id} (prompt ${spec.llm.general_prompt.length} characters)`)
  await pool.end()
}
main().catch((e) => { console.error(e.message); process.exit(1) })
