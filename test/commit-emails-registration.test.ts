import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxText, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { START_PROMPT, footprintExtension } from "../src/extension.js";
import { Identity } from "../src/identity.js";

describe("commit_emails registration", () => {
  it("is in the toolset and the prompt when enabled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chk-"));
    const faux = fauxProvider();
    let tools: string[] = [];
    let note = false;
    faux.setResponses([
      (context) => {
        tools = (getCurrentTools(context.messages) ?? []).map((t) => t.name);
        note = (getCurrentSystemPrompt(context.messages) ?? "").includes("commit_emails");
        return fauxAssistantMessage([fauxText("ok")]);
      },
    ]);
    const rl = new DefaultResourceLoader({
      cwd: dir,
      agentDir: dir,
      extensionFactories: [
        (pi) => pi.registerProvider(faux.provider),
        footprintExtension({ identity: new Identity([{ kind: "name", value: "Test User", method: "dev_self" }]), runDir: dir, commitEmails: true }),
      ],
    });
    await rl.reload();
    const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model: faux.getModel(), resourceLoader: rl, sessionManager: SessionManager.inMemory(dir), settingsManager: SettingsManager.inMemory(), noTools: "builtin" });
    await session.bindExtensions?.({});
    await session.prompt(START_PROMPT);
    session.dispose();
    expect(tools).toContain("commit_emails");
    expect(note).toBe(true);
  });
});
