/**
 * Isolated diagnostic: does pi + GLM actually call commit_emails when it is available and
 * relevant? Minimal identity (a verified GitHub username, so the gate allows it immediately),
 * a direct instruction. Prints every tool call GLM emitted.
 *   npx tsx scripts/tooltest.ts [glm-5.3|glm-5.3-flash] [low|medium|high]
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { footprintExtension } from "../src/extension.js";
import { Identity } from "../src/identity.js";
import { type ModelKey, openRouter } from "../src/llm.js";

const [modelKey = "glm-5.3", thinking = "low"] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "tooltest-"));
const identity = new Identity([{ kind: "username", value: "sample-dev", platform: "github", method: "dev_self" }]);

const resourceLoader = new DefaultResourceLoader({
  cwd: dir,
  agentDir: dir,
  noContextFiles: true,
  extensionFactories: [footprintExtension({ identity, runDir: dir, mode: "dev", commitEmails: true })],
});
await resourceLoader.reload();

const { session } = await createAgentSession({
  cwd: dir,
  agentDir: dir,
  model: openRouter(modelKey as ModelKey).model,
  thinkingLevel: thinking as "low" | "medium" | "high",
  resourceLoader,
  sessionManager: SessionManager.inMemory(dir),
  settingsManager: SettingsManager.inMemory(),
  noTools: "builtin",
});

try {
  await session.bindExtensions?.({});
  // Direct, unambiguous instruction — isolates "can GLM call this tool" from OSINT-loop salience.
  await session.prompt("Твоє завдання лише одне: виклич інструмент commit_emails для GitHub-акаунта sample-dev, потім коротко напиши, які email знайшов. Більше нічого не роби.");
} finally {
  session.dispose();
}

const audit = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const calls = audit.filter((e) => e.event === "tool_call");
console.log(`\nmodel=${modelKey} thinking=${thinking}`);
console.log("tool calls GLM emitted:", calls.map((c) => c.tool).join(", ") || "(none)");
console.log("commit_emails called:", calls.some((c) => c.tool === "commit_emails"));
