/**
 * Tool-gap analytics across all recorded runs: what the agents tried to do that the
 * toolkit could not do. Reads runs/<dir>/audit.jsonl (dev runs only — production runs
 * store no arguments, so only tool-level stats are available there).
 *
 * Signals aggregated:
 *   1. Unknown tools — tool names called that are not registered (the agent guessed a capability).
 *   2. Blocked calls — gate denials by code × tool (capabilities the gates refuse).
 *   3. Zero-result calls — tool_result with 0 urls / isError (dead ends to give pivots for).
 *   4. Repeated queries — identical web_search queries in one run (the agent lacked a pivot).
 *   5. Unproductive leads — register_lead counts vs how many produced findings.
 *
 *   npx tsx scripts/toolgaps.ts [runs dir]   (default: runs)
 */

import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const runRoot = process.argv[2] ?? "runs";

/** Registered tool names (src/extension.ts) — anything else in the audit log is a guessed tool. */
const REGISTERED = new Set([
  "fetch_page", "web_search", "onchain_profile", "username_scan", "breaches", "social_scrape",
  "gravatar", "domain_recon", "web_archive", "commit_emails", "registry_lookup", "phone_lookup",
  "record_finding", "record_inference", "register_lead",
]);

type Row = { event: string; tool?: string; allowed?: boolean; code?: string; isError?: boolean; urls?: number; args?: Record<string, unknown>; stats?: { leads?: { registered?: number }; findings?: { total?: number } } };

const bump = (m: Record<string, number>, k: string, by = 1) => (m[k] = (m[k] ?? 0) + by);
const bumpMap = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

const runDirs = readdirSync(runRoot).filter((d) => existsSync(join(runRoot, d, "audit.jsonl")));

const unknownTools: Record<string, number> = {};
const blockedBy: Record<string, Record<string, number>> = {};
const zeroResult: Record<string, { zero: number; error: number; total: number }> = {};
const repeatedQueries: Record<string, Record<string, number>> = {};
let totalLeads = 0;
let totalFindings = 0;
let runsScanned = 0;

for (const dir of runDirs) {
  let rows: Row[];
  try {
    rows = readFileSync(join(runRoot, dir, "audit.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Row);
  } catch {
    continue;
  }
  runsScanned++;
  const searchQuery: string[] = [];
  for (const r of rows) {
    if (r.event === "tool_call" && r.tool) {
      if (!REGISTERED.has(r.tool)) bump(unknownTools, r.tool);
      if (r.allowed === false) {
        blockedBy[r.tool] ??= {};
        bump(blockedBy[r.tool]!, r.code ?? "unknown");
      }
      if (r.tool === "web_search" && r.args) searchQuery.push(String(r.args.query ?? ""));
    }
    if (r.event === "tool_result" && r.tool) {
      zeroResult[r.tool] ??= { zero: 0, error: 0, total: 0 };
      zeroResult[r.tool]!.total++;
      if (r.isError) zeroResult[r.tool]!.error++;
      else if ((r.urls ?? 0) === 0 && r.tool !== "record_finding" && r.tool !== "record_inference" && r.tool !== "register_lead" && r.tool !== "commit_emails" && r.tool !== "registry_lookup" && r.tool !== "phone_lookup")
        zeroResult[r.tool]!.zero++;
    }
    if (r.event === "scan_end") {
      totalLeads += r.stats?.leads?.registered ?? 0;
      totalFindings += r.stats?.findings?.total ?? 0;
    }
  }
  // identical queries within one run = the agent looped (no pivot ideas)
  const seen = new Map<string, number>();
  for (const q of searchQuery) bumpMap(seen, q);
  for (const [q, n] of seen) if (n > 1) {
    repeatedQueries[dir] ??= {};
    bump(repeatedQueries[dir]!, q, n);
  }
}

const h = (obj: Record<string, number>) => {
  const total = Object.values(obj).reduce((a, b) => a + b, 0);
  return Object.entries(obj)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `  ${k}: ${v} (${((v / total) * 100).toFixed(0)}%)`)
    .join("\n");
};

console.log(`runs analyzed: ${runsScanned}`);
console.log(`\n== 1. Guessed/unknown tools (capability the agent expected) ==`);
const uk = Object.entries(unknownTools);
console.log(uk.length ? h(unknownTools) : "  none — the toolkit matches what agents attempt");

console.log(`\n== 2. Blocked calls: gate code by tool ==`);
for (const [tool, codes] of Object.entries(blockedBy)) {
  console.log(` ${tool}:`);
  console.log(h(codes));
}

console.log(`\n== 3. Zero-result tool calls (dead ends worth a pivot recipe) ==`);
for (const [tool, z] of Object.entries(zeroResult).sort((a, b) => b[1].zero - a[1].zero)) {
  if (z.zero || z.error) console.log(`  ${tool}: ${z.zero}/${z.total} returned nothing, ${z.error} errored`);
}

console.log(`\n== 4. Repeated identical web_search queries in one run (agent had no pivot) ==`);
const repRuns = Object.entries(repeatedQueries);
console.log(repRuns.length ? repRuns.map(([d, qs]) => ` ${d}:\n${Object.entries(qs).map(([q, n]) => `    ×${n} "${q}"`).join("\n")}`).join("\n") : "  none");

console.log(`\n== 5. Lead productivity ==`);
console.log(`  leads registered across runs: ${totalLeads}`);
console.log(`  total findings across runs: ${totalFindings}`);
