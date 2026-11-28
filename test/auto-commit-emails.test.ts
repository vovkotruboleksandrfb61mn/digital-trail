import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FauxResponseStep, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { START_PROMPT, footprintExtension } from "../src/extension.js";
import { Identity } from "../src/identity.js";
import type { Finding } from "../src/tools/findings.js";

const identity = new Identity([{ kind: "username", value: "sample-dev", platform: "github", method: "dev_self" }]);

// GitHub API fixtures: one owned repo, one commit by the user leaking an email.
const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.includes("/users/sample-dev/repos")) return json([{ full_name: "sample-dev/dapp", fork: false }]);
  if (u.includes("/repos/sample-dev/dapp/commits")) return json([{ sha: "deadbeef", html_url: "https://github.com/sample-dev/dapp/commit/deadbeef", author: { login: "sample-dev" }, commit: { author: { name: "Sam", email: "sam@personal.dev" } } }]);
  if (u.includes("/users/sample-dev/events/public")) return json([]);
  if (u.includes("api.cloudflare.com")) return json({ items: [{ url: "https://github.com/sample-dev", title: "sample-dev" }] });
  return new Response("not found", { status: 404 });
}) as unknown as typeof fetch;

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });

async function run(responses: FauxResponseStep[], commitEmails: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "auto-ce-"));
  const faux = fauxProvider();
  faux.setResponses(responses);
  const findings: Finding[] = [];
  const rl = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    extensionFactories: [
      (pi) => pi.registerProvider(faux.provider),
      footprintExtension({ identity, runDir: dir, fetchImpl: fakeFetch, webSearch: { accountId: "a", apiToken: "t", provider: "ceramic", gatewayId: "default" }, onFinding: (f) => findings.push(f), commitEmails }),
    ],
  });
  await rl.reload();
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model: faux.getModel(), resourceLoader: rl, sessionManager: SessionManager.inMemory(dir), settingsManager: SettingsManager.inMemory(), noTools: "builtin" });
  try {
    await session.bindExtensions?.({});
    await session.prompt(START_PROMPT);
  } finally {
    session.dispose();
  }
  return findings;
}

const confirmGithub = (): FauxResponseStep[] => [
  fauxAssistantMessage([fauxToolCall("web_search", { query: "sample-dev github" })], { stopReason: "toolUse" }),
  fauxAssistantMessage(
    [fauxToolCall("record_finding", { claim: "GitHub profile", category: "account", source_url: "https://github.com/sample-dev", evidence: "sample-dev", confidence: "high" })],
    { stopReason: "toolUse" },
  ),
  fauxAssistantMessage([fauxText("Готово.")]),
];

describe("harness-driven commit_emails", () => {
  it("records a leaked commit email when a GitHub profile is confirmed", async () => {
    const findings = await run(confirmGithub(), true);
    expect(findings.some((f) => f.claim.includes("sam@personal.dev") && f.category === "contact" && f.source_url.includes("/commit/deadbeef"))).toBe(true);
  });

  it("does nothing without the option (the model never gets asked to)", async () => {
    const findings = await run(confirmGithub(), false);
    expect(findings.some((f) => f.claim.includes("sam@personal.dev"))).toBe(false);
  });

  it("records the email once when BOTH the agent tool and the harness backstop fire (dedup)", async () => {
    const responses: FauxResponseStep[] = [
      fauxAssistantMessage([fauxToolCall("web_search", { query: "sample-dev github" })], { stopReason: "toolUse" }),
      // Agent calls the tool itself, then confirms the profile (which triggers the backstop too).
      fauxAssistantMessage([fauxToolCall("commit_emails", { username: "sample-dev" })], { stopReason: "toolUse" }),
      fauxAssistantMessage(
        [fauxToolCall("record_finding", { claim: "GitHub profile", category: "account", source_url: "https://github.com/sample-dev", evidence: "sample-dev", confidence: "high" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage([fauxText("Готово.")]),
    ];
    const findings = await run(responses, true);
    expect(findings.filter((f) => f.claim.includes("sam@personal.dev"))).toHaveLength(1);
  });
});
