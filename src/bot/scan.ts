/** Run one audit for a verified identity inside a pi session (pi is the harness). */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { type ResumeStateData, START_PROMPT, footprintExtension } from "../extension.js";
import type { Identity } from "../identity.js";
import { type ModelKey, openRouter } from "../llm.js";
import type { ScanStats } from "../stats.js";
import type { Finding, Inference } from "../tools/findings.js";

export interface ScanOutcome {
  summary: string;
  findings: Finding[];
  inferences: Inference[];
  runDir: string;
  /** Serialized state of THIS run, for a later «Продовжити аудит» (kept in memory only). */
  snapshot: ResumeStateData;
}

export interface ResumeInput {
  findings: Finding[];
  stateData: ResumeStateData;
}

export async function runScan(
  identity: Identity,
  opts: {
    model?: ModelKey;
    onFinding?: (f: Finding, total: number) => void;
    onStats?: (s: ScanStats) => void;
    signal?: AbortSignal;
    /** Continue a previous run: seed state + findings from its snapshot (in memory, never disk). */
    resume?: ResumeInput;
  } = {},
): Promise<ScanOutcome> {
  // Degenerate Flash outputs happen (~1 in 3 observed 2026-11-08): the model answers with a
  // role-play one-liner and never calls a tool. Retry once; a real scan always uses tools.
  const MAX_ATTEMPTS = opts.resume ? 1 : 2;
  let last: ScanOutcome | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    last = await runScanOnce(identity, opts);
    if (last.findings.length > 0 || last.snapshot.state.calls > 0) return last;
    if (attempt < MAX_ATTEMPTS) console.warn(`[scan] degenerate output (0 tool calls, ${last.findings.length} findings) — retrying`);
  }
  return last!;
}

async function runScanOnce(
  identity: Identity,
  opts: {
    model?: ModelKey;
    onFinding?: (f: Finding, total: number) => void;
    onStats?: (s: ScanStats) => void;
    signal?: AbortSignal;
    resume?: ResumeInput;
  },
): Promise<ScanOutcome> {
  const runDir = join("runs", `bot-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  // A private pi home: user-level pi config and extensions never leak into bot scans.
  const agentDir = join("data", "pi-agent");
  mkdirSync(agentDir, { recursive: true });
  const findings: Finding[] = [];
  const inferences: Inference[] = [];
  let snapshot: ResumeStateData | undefined;

  const resourceLoader = new DefaultResourceLoader({
    cwd: runDir,
    agentDir,
    noContextFiles: true,
    extensionFactories: [
      footprintExtension({
        identity,
        runDir,
        onFinding: (f) => {
          findings.push(f);
          opts.onFinding?.(f, findings.length);
        },
        onInference: (i) => inferences.push(i),
        onStats: opts.onStats,
        // commit-email leaks, company-registry affiliations and public phone mentions:
        // agent-callable tools with a deterministic harness backstop (shared recorder + dedup).
        commitEmails: true,
        registryLookup: true,
        phoneLookup: true,
        resumeData: opts.resume ? { findings: opts.resume.findings, stateData: opts.resume.stateData } : undefined,
        onSnapshot: (s) => {
          snapshot = s;
        },
        // The bot is the production path: nothing personal is written to disk.
        mode: "production",
      }),
    ],
  });
  mkdirSync(runDir, { recursive: true });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd: runDir,
    agentDir,
    model: openRouter(opts.model ?? "glm-5.3").model,
    thinkingLevel: "low",
    resourceLoader,
    sessionManager: SessionManager.inMemory(runDir),
    settingsManager: SettingsManager.inMemory(),
    noTools: "builtin",
  });
  const abort = () => void session.abort();
  opts.signal?.addEventListener("abort", abort);
  try {
    await session.bindExtensions?.({});
    await session.prompt(START_PROMPT);
    return {
      summary: session.getLastAssistantText() ?? "",
      findings,
      inferences,
      runDir,
      snapshot: snapshot ?? {
        state: { urlDepth: [], urlOrigin: [], confirmed: [], leads: [], wallets: [], thirdParties: [], calls: 0, findingConfidence: [] },
      },
    };
  } finally {
    opts.signal?.removeEventListener("abort", abort);
    session.dispose();
  }
}
