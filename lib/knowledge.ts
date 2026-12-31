import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

// Two files, joined into one prompt section:
//   knowledge.md       how to talk on the phone (edited by hand or on the dashboard)
//   knowledge-site.md  the website's confirmed facts (npm run knowledge)
// Cached on mtime, so an edit applies to the next local call without a restart.
// A Retell agent holds its own copy: run a re-sync after a change.
const cache = new Map<string, { mtimeMs: number; content: string }>()

function read(name: string): string {
  try {
    const path = join(process.cwd(), name)
    const mtimeMs = statSync(path).mtimeMs
    const hit = cache.get(name)
    if (hit?.mtimeMs === mtimeMs) return hit.content
    const content = readFileSync(path, "utf8").trim()
    cache.set(name, { mtimeMs, content })
    return content
  } catch {
    return ""
  }
}

export const getPhoneRules = () => read("knowledge.md")
// SITE_FACTS_FILE lets a sync test new facts before callers hear them.
export const getSiteFacts = () => read(process.env.SITE_FACTS_FILE || "knowledge-site.md")
