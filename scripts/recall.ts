/**
 * Recall of a scan against a reference profile.
 *   npx tsx scripts/recall.ts runs/<scan> [data/reference/author-facts.json]
 * The reference facts are personal data and live under data/ (gitignored).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ReferenceFact, scoreRecall } from "../src/eval/recall.js";
import type { Finding } from "../src/tools/findings.js";

const [runDir, factsPath = "data/reference/author-facts.json"] = process.argv.slice(2);
if (!runDir) {
  console.error("usage: tsx scripts/recall.ts <run dir> [facts.json]");
  process.exit(2);
}
const facts = JSON.parse(readFileSync(factsPath, "utf8")) as ReferenceFact[];
const findings = JSON.parse(readFileSync(join(runDir, "findings.json"), "utf8")) as Finding[];
const r = scoreRecall(facts, findings);

console.log(`recall ${r.matched.length}/${r.inScope} = ${(r.recall * 100).toFixed(0)}%  (${findings.length} findings)`);
for (const m of r.matched) console.log(`  ✓ ${m.id.padEnd(16)} ${m.fact}`);
for (const m of r.missed) console.log(`  · ${m.id.padEnd(16)} ${m.fact}`);
