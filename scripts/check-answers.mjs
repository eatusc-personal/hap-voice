#!/usr/bin/env node
// Lists approved answers that the facts no longer support. They are not used
// until fixed. Exit 1 when there are any. Usage: check-answers.mjs [facts file]
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
process.chdir(resolve(import.meta.dirname, ".."))
const { allAnswers, outdated } = await import(join(process.cwd(), "lib/answers.ts"))
const facts = [process.argv[2] || "knowledge-site.md", "knowledge.md"].map((f) => readFileSync(f, "utf8")).join("\n")
const off = Object.entries(allAnswers()).map(([id, a]) => [id, outdated(a, facts)]).filter(([, why]) => why)
for (const [id, why] of off) console.log(`${id}: ${why}`)
console.log(`${Object.keys(allAnswers()).length - off.length} approved answers in use`)
process.exit(off.length ? 1 : 0)
