/**
 * Run one audit as an evaluation (dev mode: findings.json is written for recall scoring).
 *   npx tsx scripts/scan.ts [identity.json] [model] [label] [ce|registry|full] [low|medium|high] [--resume <dir>]
 * e.g. npx tsx scripts/scan.ts runs/me-name.json glm-5.3 B
 * Score the result with: npx tsx scripts/recall.ts <printed run dir>
 * Continue a finished run (fresh tool-call budget, same run dir, prior findings seeded):
 *   npx tsx scripts/scan.ts runs/me-name.json glm-5.3 B full low --resume runs/B-2026-...
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { START_PROMPT, footprintExtension } from "../src/extension.js";
import { Identity, type VerifiedIdentifier } from "../src/identity.js";
import { type ModelKey, openRouter } from "../src/llm.js";
import type { ScanStats } from "../src/stats.js";

// --resume <dir> may appear anywhere; the rest stays positional.
const rawArgs = process.argv.slice(2);
const resumeIdx = rawArgs.indexOf("--resume");
const resumeDir = resumeIdx >= 0 ? rawArgs.splice(resumeIdx, 2)[1] : undefined;
const [identityPath = "runs/me-name.json", modelKey = "glm-5.3", label = "eval", commitEmailsArg, thinkArg] = rawArgs;
// 4th arg: "ce" = commit_emails; "registry" = registry_lookup; "full" = both. Each flag turns on
// the agent-callable tool AND the harness backstop.
const commitEmails = ["commit-emails", "ce", "full"].includes(commitEmailsArg ?? "");
const registryLookup = ["registry", "full"].includes(commitEmailsArg ?? "");
const phoneLookup = ["phone", "full"].includes(commitEmailsArg ?? "");
const thinkingLevel = (thinkArg ?? "low") as "low" | "medium" | "high";
const identity = new Identity(JSON.parse(readFileSync(identityPath, "utf8")) as VerifiedIdentifier[]);
const runDir = resumeDir ?? join("runs", `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const agentDir = join("data", "pi-agent");
mkdirSync(runDir, { recursive: true });
mkdirSync(agentDir, { recursive: true });

let stats: ScanStats | undefined;
const resourceLoader = new DefaultResourceLoader({
  cwd: runDir,
  agentDir,
  noContextFiles: true,
  extensionFactories: [
    footprintExtension({
      identity,
      runDir,
      mode: "dev",
      commitEmails,
      registryLookup,
      phoneLookup,
      resume: resumeDir,
      onStats: (s) => {
        stats = s;
      },
    }),
  ],
});
await resourceLoader.reload();

const { session } = await createAgentSession({
  cwd: runDir,
  agentDir,
  model: openRouter(modelKey as ModelKey).model,
  thinkingLevel,
  resourceLoader,
  sessionManager: SessionManager.inMemory(runDir),
  settingsManager: SettingsManager.inMemory(),
  noTools: "builtin",
});

try {
  await session.bindExtensions?.({});
  await session.prompt(START_PROMPT);
  const summary = session.getLastAssistantText() ?? "";
  writeFileSync(join(runDir, "summary.txt"), summary);
} finally {
  session.dispose();
}

console.log(`run dir: ${runDir}${resumeDir ? " (resumed)" : ""}`);
if (stats)
  console.log(
    `tool calls: ${stats.toolCalls ? (Object.values(stats.toolCalls) as number[]).reduce((a, b) => a + b, 0) : 0}` +
      `  findings: ${stats.findings.total}  cost: $${stats.costUsd}  model: ${stats.model}`,
  );
