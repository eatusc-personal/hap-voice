#!/usr/bin/env node
// Writes knowledge-site.md: the website chatbot's confirmed facts, for the phone.
// Source: content/kb on the website repo's main branch. Do not edit the output.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const site = process.env.HAP_LANDING_DIR || resolve(root, "../hap-landing")
const git = (...a) => execFileSync("git", ["-C", site, ...a], { encoding: "utf8" })
// Most asked first. The other technical files describe how things are built, which callers don't ask.
const FILES = ["one-time-fix", "pricing-and-scoping", "refunds-and-satisfaction", "company-facts", "services-ecommerce", "client-results", "ai-software-examples", "services-custom-software", "marketplace-seller-support", "retail-catalog-projects", "ai-workflows-for-operations", "tech-project-catalog"]

git("fetch", "-q", "origin", "main")
const parts = FILES.map((f) => {
  const raw = git("show", `origin/main:content/kb/${f}.md`)
  const [, head, body] = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) || []
  if (!body) throw new Error(`${f}.md has no front matter`)
  if (!/^status:\s*confirmed\s*$/m.test(head)) throw new Error(`${f}.md is not confirmed, so it must not reach callers`)
  const title = head.match(/^title:\s*"?(.*?)"?\s*$/m)[1]
  // Stack lists are for readers, not callers.
  return `# ${title}\n\n${body.replace(/^\*\*Stack\.\*\*[\s\S]*?(?=\n\n|\n?$)/gm, "").replace(/\n{3,}/g, "\n\n").trim()}`
})
const text = parts.join("\n\n")
if (!text.includes("$399") || text.length < 15000) throw new Error("the facts look incomplete; not writing them")
const file = process.argv[2] || "knowledge-site.md"
writeFileSync(join(root, file), text + "\n")
console.log(`${file}: ${FILES.length} files, ${text.length} characters, website commit ${git("rev-parse", "--short", "origin/main").trim()}`)
