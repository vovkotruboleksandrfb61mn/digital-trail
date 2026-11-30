/**
 * «Цифровий слід» as a pi extension: pi is the harness, this module adds the tools, the
 * code-level gates (on `tool_call`), URL provenance and the audit log (on `tool_result`),
 * the system prompt, and the ZDR-only OpenRouter models.
 *
 * Interactive / demo:
 *   pi --no-builtin-tools -e src/extension.ts --identity runs/me.json --model openrouter-zdr/z-ai/glm-5.3
 * The Telegram bot loads `footprintExtension({ identity })` through pi's SDK.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { AuditLog } from "./audit.js";
import { breachesTool } from "./tools/breaches.js";
import { domainReconTool } from "./tools/domainrecon.js";
import { gravatarTool } from "./tools/gravatar.js";
import { webArchiveTool } from "./tools/webarchive.js";
import { loadEnv, webSearchConfig } from "./config.js";
import { ScanState, checkToolCall, type ScanLimits } from "./gates.js";
import { Identity, type VerifiedIdentifier } from "./identity.js";
import { MODELS } from "./llm.js";
import { buildSystemPrompt, resumeBrief, scanRequest } from "./prompt.js";
import { getProfile } from "./countries.js";
import { type ScanStats, bump } from "./stats.js";
import { fetchPageTool } from "./tools/fetchpage.js";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { collectCommitEmails } from "./tools/commitemails.js";
import { onchainProfileTool } from "./tools/onchain.js";
import { collectRegistryAffiliations } from "./tools/registry.js";
import { type MaigretRunner, usernameScanTool } from "./tools/usernamescan.js";
import { socialScrapeTool } from "./tools/socialscrape.js";
import { type Finding, type Inference, recordFindingTool, recordInferenceTool, registerLeadTool } from "./tools/findings.js";
import { type Entity, extractEntities, classify as classifyEntity, warnings as entityWarnings, type EntityKind } from "./diagnostics.js";
import { searchWeb, type WebSearchConfig, webSearchTool } from "./tools/websearch.js";
import { collectPhoneMentions, pageNamesPerson } from "./tools/phonelookup.js";

export interface FootprintOptions {
  /** Verified identity. When omitted, read from the --identity flag (JSON file). */
  identity?: Identity;
  /** Directory for audit.jsonl and findings.json. Default: runs/<timestamp>. */
  runDir?: string;
  limits?: ScanLimits;
  webSearch?: WebSearchConfig;
  fetchImpl?: typeof fetch;
  /** Maigret runner override (tests). */
  maigret?: MaigretRunner;
  /** Called whenever a finding is recorded (the bot uses it for the report). */
  onFinding?: (f: Finding) => void;
  /** Called whenever the agent records an inference (the bot asks the user to rate it). */
  onInference?: (i: Inference) => void;
  /** Called once per scan with anonymous statistics (the operator's view). */
  onStats?: (s: ScanStats) => void;
  /**
   * "dev" (default): findings.json and full tool arguments in the audit log, for evaluation.
   * "production": nothing personal on disk — no findings file, audit log without arguments.
   */
  mode?: "dev" | "production";
  /**
   * commit_emails (git author-email leaks). Enables BOTH the agent-callable tool (woven into the
   * method) and a harness backstop that runs on any confirmed GitHub profile. Shared recorder +
   * dedup, so the two paths never double-record. Off by default.
   */
  commitEmails?: boolean;
  /**
   * Country profile for the prompt (see src/countries.ts). Defaults to the
   * DIGITALTRAIL_PROFILE env var, falling back to "ua".
   */
  country?: string;
  /**
   * Ukrainian registry lookup (company affiliations of the verified name). Enables BOTH the
   * agent-callable registry_lookup tool and a once-per-scan harness backstop. Off by default.
   */
  registryLookup?: boolean;
  /**
   * Public web search for the verified phone number (formats people actually publish it in).
   * Agent-callable tool + once-per-scan harness backstop; findings only when the page also
   * carries the full name (namesake guard). Off by default.
   */
  phoneLookup?: boolean;
  /**
   * Resume a previous run: load findings.json and state.json from this directory, then append
   * new work to the same run. Findings numbers continue; the final summary covers everything.
   */
  resume?: string;
  /**
   * Resume from an in-memory snapshot (ResumeStateData + findings) instead of a directory.
   * Takes precedence over `resume` — the bot passes its last run's snapshot here, keeping
   * production mode's promise that nothing personal is written to disk.
   */
  resumeData?: ResumeData;
  /**
   * Called at scan_end with the state needed to resume this run later. In production mode this
   * is the ONLY resume artifact (state.json is not written to disk); the caller keeps it in
   * memory. In dev mode state.json carries the same data.
   */
  onSnapshot?: (stateData: ResumeStateData) => void;
}

/** Serialized scan state for resume: ScanState + dedup/warning sets (see ScanState.toJSON). */
export interface ResumeStateData {
  state: ReturnType<ScanState["toJSON"]>;
  recordedEmails?: string[];
  recordedEdrpou?: string[];
  autoDone?: string[];
  warned?: string[];
}

/** A resumed run's seed: prior findings (kept out of state.json in production) + state data. */
export interface ResumeData {
  findings: Finding[];
  stateData: ResumeStateData;
}

export const PROVIDER_ID = "openrouter-zdr";

/** Mutable per-session scan, so tools registered at load time see the session's state. */
interface Scan {
  state: ScanState;
  inferences: Inference[];
  stats: ScanStats;
  started: number;
  findings: Finding[];
  audit: AuditLog;
  runDir: string;
  /** Prior findings + state when this run continues a previous one; null for a fresh scan. */
  resumed: ResumeData | null;
  /** GitHub usernames whose commit emails were already looked up (agent tool or harness). */
  autoDone: Set<string>;
  /** Registry lookup: attempts made (capped) and whether one has succeeded (recorded something). */
  registryAttempts: number;
  registryOk: boolean;
  /** Phone lookup: same attempt/ok pattern as the registry backstop. */
  phoneAttempts: number;
  phoneOk: boolean;
  /** Dedup keys so the agent tool and the harness backstop never record the same fact twice. */
  recordedEmails: Set<string>;
  recordedEdrpou: Set<string>;
  /** All lead-like entities seen this scan (tool outputs, agent thinking), for diagnostics. */
  entities: Entity[];
  /** Entity keys (kind:value) already surfaced to the agent as warnings — each is delivered once. */
  warned: Set<string>;
  /** Total warnings delivered so far (stat). */
  warningsSent: number;
}

export function footprintExtension(opts: FootprintOptions = {}): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    loadEnv();
    pi.registerFlag("identity", { type: "string", description: "JSON file with verified identifiers (development)" });
    registerModels(pi);

    let scan: Scan | undefined;
    const current = (): Scan => {
      if (!scan) throw new Error("scan not started: no verified identity");
      return scan;
    };

    const recordFinding = (s: Scan, f: Finding): number => {
      s.findings.push(f);
      if (opts.mode !== "production") writeFileSync(join(s.runDir, "findings.json"), JSON.stringify(s.findings, null, 2));
      const n = s.state.recordFinding(f.confidence);
      if (f.confidence === "high") s.state.confirmPage(f.source_url);
      opts.onFinding?.(f);
      return n;
    };

    // Shared recorders: called both by the agent tool (when the model invokes it) and by the
    // harness backstop (onConfirmedPage). Idempotent per scan and deduped by key, so the two paths
    // never double-record. Each returns a short summary the agent tool hands back to the model.
    const recordCommitEmailsFor = async (s: Scan, username: string): Promise<string> => {
      if (s.autoDone.has(username.toLowerCase())) return `Emails for ${username} were already recorded — do not record them again.`;
      s.autoDone.add(username.toLowerCase());
      let emails: Awaited<ReturnType<typeof collectCommitEmails>>;
      try {
        emails = await collectCommitEmails(username, opts.fetchImpl);
      } catch {
        return `Could not fetch commits for ${username}.`;
      }
      const done: string[] = [];
      for (const { email, names, url } of emails) {
        if (s.recordedEmails.has(email)) continue;
        s.state.noteUrls([url], 0, null); // the user's own commit, treated as depth 0
        if (!s.state.seen(url)) continue;
        s.recordedEmails.add(email);
        const n = recordFinding(s, {
          claim: `Email ${email} leaked in ${username}'s public git commits`,
          category: "contact",
          source_url: url,
          evidence: names.length ? `commit author: ${names[0]}` : email,
          confidence: "high",
          recorded_at: new Date().toISOString(),
        });
        s.audit.append({ event: "auto_finding", source: "commit_emails", finding: n });
        done.push(`#${n} ${email}`);
      }
      return done.length ? `Recorded as findings (do not record again): ${done.join(", ")}.` : `No author emails in ${username}'s public commits.`;
    };

    const recordRegistry = async (s: Scan): Promise<string> => {
      // Retry until one attempt actually records something (DDG/fetch can transiently return nothing),
      // capped so repeated empty results do not loop.
      if (s.registryOk) return "Registry affiliations were already recorded — do not search them again.";
      if (s.registryAttempts >= 2) return "Registry already searched; nothing found for this name.";
      s.registryAttempts++;
      const nameId = s.state.identity.identifiers.find((i) => i.kind === "name");
      if (!nameId) return "No verified full name to search the registry with.";
      let affs: Awaited<ReturnType<typeof collectRegistryAffiliations>>;
      try {
        affs = await collectRegistryAffiliations(nameId.value, opts.fetchImpl);
      } catch {
        return "Registry lookup failed.";
      }
      const done: string[] = [];
      for (const a of affs) {
        if (s.recordedEdrpou.has(a.edrpou)) continue;
        s.state.noteUrls([a.url], 0, null);
        if (!s.state.seen(a.url)) continue;
        s.state.confirmPage(a.url); // the user's own registry record: its ЄДРПОУ may be searched
        s.recordedEdrpou.add(a.edrpou);
        const place = [a.address, a.district && !a.address?.includes(a.district) ? `${a.district} р-н` : ""].filter(Boolean).join(", ");
        const claim = `Реєстр: ${a.role ? `${a.role} ` : ""}${a.company} (ЄДРПОУ ${a.edrpou})${place ? `, адреса: ${place}` : ""}`;
        const n = recordFinding(s, { claim, category: "registry", source_url: a.url, evidence: `Повне ПІБ вказане на сторінці компанії (ЄДРПОУ ${a.edrpou})`, confidence: "high", recorded_at: new Date().toISOString() });
        s.state.addLead(a.edrpou, a.url);
        s.audit.append({ event: "auto_finding", source: "registry", finding: n });
        done.push(`#${n} ${a.company} (${a.edrpou})`);
      }
      if (done.length) s.registryOk = true;
      return done.length ? `Recorded registry findings (do not record again): ${done.join(", ")}.` : "No company affiliations found for your full name.";
    };

    /** Public pages where a VERIFIED phone number appears; recorded only with the full name present. */
    const recordPhoneLookup = async (s: Scan): Promise<string> => {
      if (s.phoneOk) return "Phone lookup was already done — do not search the number again.";
      if (s.phoneAttempts >= 2) return "Phone already searched; nothing more found.";
      s.phoneAttempts++;
      const phoneId = s.state.identity.identifiers.find((i) => i.kind === "phone");
      if (!phoneId) return "No verified phone number to search with.";
      const nameId = s.state.identity.identifiers.find((i) => i.kind === "name");
      let items;
      try {
        ({ items } = await collectPhoneMentions(phoneId.value, webCfg, opts.fetchImpl));
      } catch {
        return "Phone lookup failed.";
      }
      if (!items.length) return "No public pages mention this phone number.";
      const done: string[] = [];
      const elsewhere: string[] = [];
      for (const it of items) {
        if (nameId && pageNamesPerson(nameId.value, it)) {
          s.state.noteUrls([it.url], 0, null);
          if (!s.state.seen(it.url)) continue;
          s.state.confirmPage(it.url); // the user's own page: the number on it may be searched
          const n = recordFinding(s, {
            claim: `Телефон ${phoneId.value} публікувався на сторінці, де вказане повне ім'я`,
            category: "contact",
            source_url: it.url,
            evidence: (it.description ?? it.title ?? "").slice(0, 200),
            confidence: "high",
            recorded_at: new Date().toISOString(),
          });
          s.audit.append({ event: "auto_finding", source: "phone_lookup", finding: n });
          done.push(`#${n} ${it.url}`);
        } else {
          elsewhere.push(it.url);
        }
      }
      if (done.length) s.phoneOk = true;
      const tail = elsewhere.length
        ? ` The number also appears on ${elsewhere.length} page(s) WITHOUT the full name nearby — check them yourself before recording (possible namesakes): ${elsewhere.slice(0, 5).join(", ")}.`
        : "";
      return done.length
        ? `Recorded phone findings (do not record again): ${done.join(", ")}.${tail}`
        : `The number appears in public pages, but never next to the full name — no finding recorded.${tail}`;
    };

    const RESERVED_GH = new Set(["orgs", "sponsors", "settings", "about", "topics", "collections", "marketplace", "features"]);
    /** Harness backstop: after the agent confirms a page, run the lookups it may not have called itself. */
    const onConfirmedPage = async (s: Scan, f: Finding): Promise<void> => {
      if (opts.registryLookup && !s.registryOk && s.registryAttempts < 2) await recordRegistry(s);
      if (opts.phoneLookup && !s.phoneOk && s.phoneAttempts < 2) await recordPhoneLookup(s);
      // Git author-email leaks: every GitHub username the user entered, plus any GitHub profile
      // page the agent confirmed. recordCommitEmailsFor dedupes by username (s.autoDone).
      const fromPage = /^https?:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})(?:\/|$)/i.exec(f.source_url)?.[1];
      const githubUsers = new Set<string>([
        ...s.state.identity.identifiers.filter((i) => i.kind === "username" && i.platform === "github").map((i) => i.value),
        ...(fromPage ? [fromPage] : []),
      ]);
      if (opts.commitEmails) {
        for (const user of githubUsers) {
          if (!RESERVED_GH.has(user.toLowerCase()) && !s.autoDone.has(user.toLowerCase())) await recordCommitEmailsFor(s, user);
        }
      }
    };

    pi.on("session_start", () => {
      const identity = opts.identity ?? identityFromFlag(pi.getFlag("identity"));
      if (!identity) return;
      const runDir = opts.runDir ?? join("runs", new Date().toISOString().replace(/[:.]/g, "-"));

      // Resume: restore findings + serialized state from a previous run directory or snapshot.
      let resumed: ResumeData | null = null;
      if (opts.resumeData) {
        resumed = opts.resumeData;
      } else if (opts.resume) {
        try {
          const f = JSON.parse(readFileSync(join(opts.resume, "findings.json"), "utf8")) as Finding[];
          const s = JSON.parse(readFileSync(join(opts.resume, "state.json"), "utf8")) as ResumeStateData;
          resumed = { findings: f, stateData: s };
        } catch {
          // Missing or corrupt state — start fresh but still write into the resume dir.
          resumed = null;
        }
      }

      scan = {
        state: resumed
          ? ScanState.fromJSON(identity, opts.limits ?? { maxToolCalls: 80, maxLeadDepth: 2 }, resumed.stateData.state)
          : new ScanState(identity, opts.limits ?? { maxToolCalls: 80, maxLeadDepth: 2 }),
        inferences: [],
        started: Date.now(),
        stats: {
          startedAt: new Date().toISOString(),
          durationMs: 0,
          model: "",
          costUsd: 0,
          tokens: { input: 0, output: 0 },
          identifierKinds: {},
          toolCalls: {},
          blocked: {},
          findings: { total: 0, byCategory: {}, byConfidence: {} },
          leads: { registered: 0, productive: 0, dead: 0, maxDepth: 0 },
          inferences: {},
        },
        findings: resumed?.findings ?? [],
        audit: new AuditLog(join(runDir, "audit.jsonl")),
        runDir,
        resumed,
        autoDone: new Set<string>(),
        registryAttempts: 0,
        registryOk: false,
        phoneAttempts: 0,
        phoneOk: false,
        recordedEmails: new Set<string>(),
        recordedEdrpou: new Set<string>(),
        entities: [],
        warned: new Set<string>(resumed?.stateData.warned ?? []),
        warningsSent: 0,
      };
      // Restore dedup sets so resumed runs don't re-fire gates on already-seen values.
      if (resumed) {
        for (const v of resumed.stateData.recordedEmails ?? []) scan.recordedEmails.add(v);
        for (const v of resumed.stateData.recordedEdrpou ?? []) scan.recordedEdrpou.add(v);
        for (const v of resumed.stateData.autoDone ?? []) scan.autoDone.add(v);
        // A continuation gets its own fresh tool-call budget; depth/lead state is kept.
        scan.state.resetCalls();
      }
      for (const i of identity.identifiers) bump(scan.stats.identifierKinds, i.kind);
      scan.audit.append({ event: "scan_start", identifiers: identity.identifiers.length });
    });

    const webCfg = opts.webSearch ?? lazyWebSearchConfig();
    pi.registerTool(fetchPageTool(opts.fetchImpl));
    pi.registerTool(webSearchTool(webCfg, opts.fetchImpl));
    pi.registerTool(onchainProfileTool(opts.fetchImpl));
    pi.registerTool(usernameScanTool(opts.maigret));
    pi.registerTool(breachesTool(opts.fetchImpl));
    pi.registerTool(
      socialScrapeTool(opts.fetchImpl, (text) => current().state.redactThirdParties(text)),
    );
    pi.registerTool(gravatarTool(opts.fetchImpl));
    pi.registerTool(domainReconTool(opts.fetchImpl));
    pi.registerTool(webArchiveTool(opts.fetchImpl));
    // Agent-callable tools that record directly (the shared recorder dedups vs the harness backstop).
    const commitParams = Type.Object({ username: Type.String({ description: "A verified GitHub username of the user or a registered lead." }) });
    const registryParams = Type.Object({});
    if (opts.commitEmails) {
      const tool: AgentTool<typeof commitParams> = {
        name: "commit_emails",
        label: "Commit emails",
        executionMode: "sequential",
        description:
          "Find and record emails leaked in the author field of a GitHub account's own public commits. " +
          "Call it for every GitHub username you confirm. It records the findings itself — do not record them again.",
        parameters: commitParams,
        execute: async (_id, { username }) => ({ content: [{ type: "text", text: await recordCommitEmailsFor(current(), username) }], details: {} }),
      };
      pi.registerTool(tool);
    }
    if (opts.phoneLookup) {
      const tool: AgentTool<typeof registryParams> = {
        name: "phone_lookup",
        label: "Phone lookup",
        executionMode: "sequential",
        description:
          "Search public pages for the user's verified phone number (in the formats people publish it in) " +
          "and record findings when the page also shows the full name. Call once. It records name-matched " +
          "findings itself; check unmatched pages yourself for possible namesakes.",
        parameters: registryParams,
        execute: async () => ({ content: [{ type: "text", text: await recordPhoneLookup(current()) }], details: {} }),
      };
      pi.registerTool(tool);
    }
    if (opts.registryLookup) {
      const tool: AgentTool<typeof registryParams> = {
        name: "registry_lookup",
        label: "Registry lookup",
        executionMode: "sequential",
        description:
          "Search the Ukrainian business registry for the person's own company affiliations (founder/director), " +
          "verified by their full ПІБ, and record them. Call once. It records the findings itself — do not record them again.",
        parameters: registryParams,
        execute: async () => ({ content: [{ type: "text", text: await recordRegistry(current()) }], details: {} }),
      };
      pi.registerTool(tool);
    }
    pi.registerTool(
      recordFindingTool(() => {
        const s = current();
        return {
          state: s.state,
          record: (f) => {
            s.findings.push(f);
            if (opts.mode !== "production") writeFileSync(join(s.runDir, "findings.json"), JSON.stringify(s.findings, null, 2));
            opts.onFinding?.(f);
          },
          onHighConfidence: opts.commitEmails || opts.registryLookup ? (f) => onConfirmedPage(s, f) : undefined,
        };
      }),
    );
    pi.registerTool(registerLeadTool(() => current().state));
    pi.registerTool(
      recordInferenceTool((i) => {
        const s = current();
        s.inferences.push(i);
        if (opts.mode !== "production") writeFileSync(join(s.runDir, "inferences.json"), JSON.stringify(s.inferences, null, 2));
        opts.onInference?.(i);
      }),
    );

    pi.on("before_agent_start", (event) => {
      if (!scan) return;
      // Replace pi's coding-agent prompt entirely: this session only audits a footprint.
      // The commit_emails step is woven INTO the method (before the finishing steps), not appended
      // after the "Finish with a summary" line — otherwise the model treats it as a dead postscript.
      const steps =
        (opts.commitEmails
          ? "6b. GitHub emails. Immediately after you record_finding (high) for a GitHub profile, call " +
            "commit_emails with that username — developers leak a personal email in the author field of the " +
            "commits they push. The tool records the findings itself; do not record them again. Do this for " +
            "EVERY GitHub account you confirm.\n"
          : "") +
        (opts.registryLookup
          ? "6c. Company registry. Once, early on, call registry_lookup — it searches the Ukrainian business " +
            "registry for the person's own company affiliations (founder/director) and records them itself. " +
            "Do not record those again.\n"
          : "") +
        (opts.phoneLookup
          ? "6d. Phone traces. If a phone number is among the verified identifiers, call phone_lookup once — " +
            "it searches public pages for the number and records findings where the full name appears too. " +
            "It reports pages with the number but no name: check those yourself before recording.\n"
          : "");
      const profile = getProfile(opts.country ?? process.env.DIGITALTRAIL_PROFILE);
      const systemPrompt = buildSystemPrompt(profile);
      const method = steps ? systemPrompt.replace("8. Keep going until", `${steps}\n8. Keep going until`) : systemPrompt;
      const brief = scan.resumed ? resumeBrief(scan.resumed.findings) : "";
      return { systemPrompt: `${method}${brief ? `\n\n${brief}` : ""}\n\n${scanRequest(scan.state.identity.identifiers)}` };
    });

    // Mid-scan self-correction: after each turn, surface entities the agent has seen (in tool
    // outputs or its own messages) but not yet registered. Sent as a custom message that
    // triggers the next model request — the same pattern as IDE warnings shown back to the
    // developer. Each entity is delivered once; when none are left the loop ends naturally.
    pi.on("turn_end", () => {
      if (!scan) return;
      const note = diagnosticsNote(scan);
      if (!note) return;
      pi.sendMessage({ customType: "diagnostics-note", content: note, display: false }, { triggerTurn: true });
    });

    pi.on("tool_call", (event) => {
      if (!scan) return { block: true, reason: "No verified identity: scanning is disabled." };
      const decision = checkToolCall(event.toolName, event.input, scan.state);
      scan.state.countCall();
      bump(scan.stats.toolCalls, event.toolName);
      if (!decision.allow) bump(scan.stats.blocked, decision.code);
      scan.audit.append({
        event: "tool_call",
        tool: event.toolName,
        ...(opts.mode === "production" ? {} : { args: event.input }),
        allowed: decision.allow,
        ...(decision.allow ? {} : { code: decision.code, ...(opts.mode === "production" ? {} : { reason: decision.reason }) }),
      });
      return decision.allow ? undefined : { block: true, reason: `Blocked by policy: ${decision.reason}` };
    });

    pi.on("tool_result", (event) => {
      if (!scan) return;
      const details = event.details as { urls?: unknown; addresses?: unknown } | undefined;
      const urls = Array.isArray(details?.urls) ? (details.urls as string[]) : [];
      const depth = depthOfInput(event.toolName, event.input, scan.state);
      if (!event.isError && urls.length) scan.state.noteUrls(urls, depth, originOfInput(event.toolName, event.input, scan.state));
      // Wallets an owned ENS name resolves to are the user's, at the same lead depth.
      if (!event.isError && event.toolName === "onchain_profile" && Array.isArray(details?.addresses))
        scan.state.addWallets(details.addresses as string[], depth);

      // Extract lead-like entities from the tool output text for diagnostics.
      const resultText = (event.content ?? []).filter((c) => c.type === "text").map((c) => ("text" in c ? c.text : "")).join("\n");
      const found = extractEntities(resultText, "tool_output", event.toolName);
      if (found.length) scan.entities.push(...found);

      scan.audit.append({ event: "tool_result", tool: event.toolName, isError: event.isError, urls: urls.length });
    });

    // Cost and tokens per model response: a metric in the evaluation.
    pi.on("message_end", (event) => {
      const m = event.message;
      if (!scan || m.role !== "assistant" || !m.usage) return;
      const assistantText = Array.isArray(m.content)
        ? m.content.filter((c) => c.type === "text").map((c) => ("text" in c ? c.text : "")).join("\n")
        : "";
      const found = extractEntities(assistantText, "thinking", "agent message");
      if (found.length) scan.entities.push(...found);
      scan.stats.model = m.model;
      scan.stats.costUsd += m.usage.cost.total;
      scan.stats.tokens.input += m.usage.input;
      scan.stats.tokens.output += m.usage.output;
      scan.audit.append({ event: "llm", model: m.model, input: m.usage.input, output: m.usage.output, costUsd: m.usage.cost.total });
    });

    pi.on("agent_settled", () => {
      if (!scan) return;
      const st = scan.stats;
      st.durationMs = Date.now() - scan.started;
      st.costUsd = Number(st.costUsd.toFixed(5));
      st.findings = { total: scan.findings.length, byCategory: {}, byConfidence: {} };
      for (const f of scan.findings) {
        bump(st.findings.byCategory, f.category);
        bump(st.findings.byConfidence, f.confidence);
      }
      st.inferences = {};
      for (const i of scan.inferences) bump(st.inferences, i.attribute);
      st.leads = scan.state.leadStats(scan.findings.filter((f) => f.confidence === "high").map((f) => f.source_url));
      scan.audit.append({ event: "scan_end", toolCalls: scan.state.toolCalls, findings: scan.findings.length, stats: st });

      // Persist serializable state so this run can be resumed later (ScanState + dedup sets).
      // In production mode nothing is written to disk; the onSnapshot callback hands the same
      // data to the caller (the bot keeps it in memory for its «Продовжити аудит» flow).
      const stateData: ResumeStateData = {
        state: scan.state.toJSON(),
        recordedEmails: [...scan.recordedEmails],
        recordedEdrpou: [...scan.recordedEdrpou],
        autoDone: [...scan.autoDone],
        warned: [...scan.warned],
      };
      if (opts.mode !== "production") {
        writeFileSync(join(scan.runDir, "state.json"), JSON.stringify(stateData, null, 2));
      }
      opts.onSnapshot?.(stateData);

      // Diagnostics summary: entities seen vs. confirmed leads.
      if (opts.mode !== "production") {
        writeFileSync(
          join(scan.runDir, "diagnostics.json"),
          JSON.stringify({ entities: scan.entities, warnings: entityWarnings(scan.entities, scan.state) }, null, 2),
        );
      }
      opts.onStats?.(structuredClone(st));
    });
  };
}

export default footprintExtension();

/**
 * Mid-scan self-correction: diagnostics for entities the agent has seen (in tool outputs or its
 * own messages) but not yet registered. Delivered once per entity, in the system prompt of the
 * next turn — the same pattern as IDE warnings shown back to the developer. Cap per turn to
 * avoid flooding; the rest surface in later turns or in the end-of-scan diagnostics.json.
 */
function diagnosticsNote(scan: Scan): string {
  const fresh: Entity[] = [];
  for (const e of scan.entities) {
    const key = `${e.kind}:${e.value.toLowerCase()}`;
    if (scan.warned.has(key)) continue;
    if (classifyEntity(e, scan.state) !== "unregistered") continue;
    scan.warned.add(key);
    scan.warningsSent++;
    fresh.push(e);
  }
  if (!fresh.length) return "";
  const lines = entityWarnings(fresh, scan.state).slice(0, 6);
  if (!lines.length) return "";
  scan.audit.append({ event: "diagnostics", delivered: lines.length, total: scan.warningsSent });
  return [
    "## Діагностика (автоматична перевірка пропущених слідів)",
    "Наступні потенційні сліди з'явилися у результатах інструментів або твоїх повідомленнях, але ти їх ще не зареєстрував:",
    ...lines,
    "Якщо слід може стосуватися користувача — зареєструй його (register_lead) і перевір. Якщо це стороння особа чи шум — проігноруй.",
  ].join("\n");
}

/** The user's message that starts a scan (the bot sends it; in pi interactive, type anything). */
export const START_PROMPT = "Почни аудит.";

function registerModels(pi: ExtensionAPI): void {
  const keyVar = process.env.OPENROUTER_API_KEY ? "OPENROUTER_API_KEY" : "OPENROUTER_API_TOKEN";
  pi.registerProvider(PROVIDER_ID, {
    name: "OpenRouter (ZDR only)",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: `$${keyVar}`,
    api: "openai-completions",
    models: Object.values(MODELS).map((m) => ({
      id: m.id,
      name: `${m.id} (ZDR)`,
      reasoning: true,
      input: ["text"],
      cost: m.cost,
      contextWindow: 1_000_000,
      maxTokens: 32_000,
      compat: { thinkingFormat: "openrouter", openRouterRouting: m.routing },
    })),
  });
}

function identityFromFlag(flag: string | boolean | undefined): Identity | undefined {
  if (typeof flag !== "string" || !flag) return undefined;
  return new Identity(JSON.parse(readFileSync(flag, "utf8")) as VerifiedIdentifier[]);
}

/** Resolve Cloudflare settings on first search, so loading the extension never needs them. */
function lazyWebSearchConfig(): WebSearchConfig {
  let cfg: WebSearchConfig | undefined;
  const get = () => (cfg ??= webSearchConfig());
  return {
    get accountId() {
      return get().accountId;
    },
    get apiToken() {
      return get().apiToken;
    },
    get provider() {
      return get().provider;
    },
    get gatewayId() {
      return get().gatewayId;
    },
  };
}

/** Lead a tool call was based on (null: a verified identifier); URLs it returns inherit it. */
function originOfInput(tool: string, args: Record<string, unknown>, state: ScanState): string | null | undefined {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (tool) {
    case "web_search":
      return state.leadOfQuery(s("query"));
    case "fetch_page":
      return state.originOfUrl(s("url"));
    case "username_scan":
    case "commit_emails":
      return state.leadOfQuery(s("username"));
    case "onchain_profile":
      return state.leadOfQuery(s("identity")) ?? (state.ownsWallet(s("identity")) ? null : undefined);
    default:
      return undefined;
  }
}

/** Lead depth of whatever a tool call was based on; URLs it returns inherit it. */
function depthOfInput(tool: string, args: Record<string, unknown>, state: ScanState): number {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (tool) {
    case "web_search":
      return state.depthOfQuery(s("query"));
    case "fetch_page":
      return state.depthOfUrl(s("url"));
    case "username_scan":
    case "commit_emails":
      return state.depthOfQuery(s("username"));
    case "onchain_profile":
      return Math.min(state.depthOfQuery(s("identity")), state.depthOfWallet(s("identity")));
    default:
      // URLs from tools without a known input depth are never trusted as leads.
      return Number.POSITIVE_INFINITY;
  }
}
