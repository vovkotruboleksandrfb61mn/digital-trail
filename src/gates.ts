/**
 * Code-level gates for every agent tool call (wired into pi's `beforeToolCall`).
 *
 * The agent may only act on identifiers the user has proven they own, or on leads found on
 * pages it has already confirmed as the user's, up to a fixed depth. These rules live here,
 * not in the prompt, so a prompt-injected page cannot talk the agent out of them.
 */

import { Identity } from "./identity.js";

/** Stable refusal codes, so statistics can group refusals without reading arguments. */
export type DenyCode =
  | "budget"
  | "unverified_query"
  | "third_party"
  | "denylisted"
  | "unseen_url"
  | "unverified_username"
  | "unverified_email"
  | "domain_not_verified"
  | "registry_needs_kep"
  | "unowned_identity"
  | "unconfirmed_source"
  | "depth_limit"
  | "bad_reference"
  | "unknown_tool";

export type GateDecision = { allow: true } | { allow: false; code: DenyCode; reason: string };

export interface ScanLimits {
  maxToolCalls: number;
  maxLeadDepth: number;
}

/** Leak dumps, data-broker "пробив" services and paste sites where dumps get posted. */
export const DENYLIST = [
  "pastebin.com",
  "ghostbin.co",
  "rentry.co",
  "intelx.io",
  "leakcheck.io",
  "snusbase.com",
  "breachforums.st",
  "leakbase.io",
  "dehashed.com",
];

const NONE = Number.POSITIVE_INFINITY;

export class ScanState {
  private urlDepth = new Map<string, number>();
  /** Lead that led to each URL (null: a verified identifier). Only used for statistics. */
  private urlOrigin = new Map<string, string | null>();
  private confirmed = new Set<string>();
  private leads = new Map<string, number>();
  private wallets = new Map<string, number>();
  private thirdParties = new Set<string>();
  private calls = 0;
  /** Confidence of each recorded finding, in order (#1 is index 0). */
  private findingConfidence: ("high" | "medium" | "low")[] = [];

  constructor(
    readonly identity: Identity,
    readonly limits: ScanLimits,
  ) {}

  get toolCalls(): number {
    return this.calls;
  }

  /** Read-only view of confirmed page URLs (for diagnostics and reporting). */
  get confirmedPages(): ReadonlySet<string> {
    return this.confirmed;
  }

  /** Read-only view of registered leads and their depth (for diagnostics). */
  get registeredLeads(): ReadonlyMap<string, number> {
    return this.leads;
  }

  countCall(): void {
    this.calls++;
  }

  /** Grants a fresh tool-call budget to a resumed run (depth/lead state is kept). */
  resetCalls(): void {
    this.calls = 0;
  }

  /** Registers a finding and returns its number (1-based), which inferences cite. */
  recordFinding(confidence: "high" | "medium" | "low"): number {
    return this.findingConfidence.push(confidence);
  }

  /** A citable finding exists and is not a possible namesake. */
  citable(n: number): boolean {
    const c = this.findingConfidence[n - 1];
    return Number.isInteger(n) && c !== undefined && c !== "low";
  }

  /** Record URLs returned by a tool whose input had the given lead depth. */
  noteUrls(urls: string[], depth: number, origin: string | null = null): void {
    if (!Number.isFinite(depth)) return;
    for (const raw of urls) {
      const url = normalizeUrl(raw);
      if (url && depth < (this.urlDepth.get(url) ?? NONE)) {
        this.urlDepth.set(url, depth);
        this.urlOrigin.set(url, origin);
      }
    }
  }

  /** null if the text uses a verified identifier, the shallowest lead in it, or undefined. */
  leadOfQuery(text: string): string | null | undefined {
    if (this.mentionsThirdParty(text)) return undefined;
    if (this.identity.match(text)) return null;
    const lower = text.toLowerCase();
    let best: { lead: string; depth: number } | undefined;
    for (const [lead, depth] of this.leads) if (lower.includes(lead) && (!best || depth < best.depth)) best = { lead, depth };
    return best?.lead;
  }

  originOfUrl(url: string): string | null | undefined {
    const u = normalizeUrl(url);
    if (!u) return undefined;
    if (this.urlOrigin.has(u)) return this.urlOrigin.get(u);
    for (const [seen, origin] of this.urlOrigin) if (seen.startsWith(`${u}/`)) return origin;
    return undefined;
  }

  /** Productive leads led to at least one of the given (high-confidence) finding URLs. */
  leadStats(highFindingUrls: string[]): { registered: number; productive: number; dead: number; maxDepth: number } {
    const productive = new Set(highFindingUrls.map((u) => this.originOfUrl(u)).filter((o): o is string => typeof o === "string"));
    const leads = [...this.leads.keys()];
    const hit = leads.filter((l) => productive.has(l)).length;
    return {
      registered: leads.length,
      productive: hit,
      dead: leads.length - hit,
      maxDepth: leads.length ? Math.max(...this.leads.values()) : 0,
    };
  }

  /** Seen directly, or a parent path of a seen URL on the same site (e.g. a repo's owner profile). */
  seen(url: string): boolean {
    return Number.isFinite(this.depthOfUrl(url));
  }

  /** Lead depth at which a seen URL was discovered (Infinity if never seen). */
  depthOfUrl(url: string): number {
    const u = normalizeUrl(url);
    if (!u) return NONE;
    const direct = this.urlDepth.get(u);
    if (direct !== undefined) return direct;
    if (new URL(u).search) return NONE;
    let best = NONE;
    for (const [seen, depth] of this.urlDepth) if (seen.startsWith(`${u}/`)) best = Math.min(best, depth);
    return best;
  }

  /** Laxer than seen(): a page on a host that already appeared in this scan's results.
   *  Tolerates child paths, query strings, and http/https/www reformatting. Used only to admit
   *  record_finding — the model routinely cites a seen page under a slightly rewritten URL, and an
   *  exact-match requirement silently dropped every finding. The host must still have appeared. */
  seenHost(url: string): boolean {
    const h = hostOf(url);
    if (!h) return false;
    for (const seen of this.urlDepth.keys()) if (hostOf(seen) === h) return true;
    return false;
  }

  confirmPage(url: string): void {
    const u = normalizeUrl(url);
    if (u && this.urlDepth.has(u)) this.confirmed.add(u);
  }

  isConfirmed(url: string): boolean {
    return this.confirmed.has(normalizeUrl(url) ?? "");
  }

  addLead(value: string, sourceUrl: string): void {
    const depth = this.leadDepthFrom(sourceUrl);
    if (depth <= this.limits.maxLeadDepth) {
      const key = value.toLowerCase();
      this.leads.set(key, Math.min(depth, this.leads.get(key) ?? NONE));
    }
  }

  /** Depth a lead registered from `sourceUrl` would get. */
  leadDepthFrom(sourceUrl: string): number {
    const u = normalizeUrl(sourceUrl);
    if (!u || !this.confirmed.has(u)) return NONE;
    return (this.urlDepth.get(u) ?? NONE) + 1;
  }

  /**
   * 0 if the text contains a verified identifier, else the depth of the shallowest lead in it.
   * Any mention of a known third party makes the text unusable, whatever else it contains.
   */
  depthOfQuery(text: string): number {
    if (this.mentionsThirdParty(text)) return NONE;
    if (this.identity.match(text)) return 0;
    const lower = text.toLowerCase();
    let best = NONE;
    for (const [lead, depth] of this.leads) if (lower.includes(lead)) best = Math.min(best, depth);
    return best;
  }

  isLead(value: string): boolean {
    return this.leads.has(value.toLowerCase()) && !this.mentionsThirdParty(value);
  }

  /** People linked to the user (counterparties, friends). They are recorded, never investigated. */
  markThirdParty(value: string): void {
    const v = value.trim().toLowerCase();
    if (v && !this.identity.match(v)) this.thirdParties.add(v);
  }

  /** Replace whole-token third-party mentions in scraped text with a placeholder. */
  redactThirdParties(text: string): string {
    let out = text;
    for (const t of this.thirdParties) {
      if (!t) continue;
      const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(
        new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu"),
        "[third party]",
      );
    }
    return out;
  }

  mentionsThirdParty(text: string): boolean {
    const lower = text.toLowerCase();
    for (const t of this.thirdParties) {
      // Whole-token match, so a friend "sam" does not block the user's own "sample_dev".
      for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + 1)) {
        if (!isTokenChar(lower[i - 1]) && !isTokenChar(lower[i + t.length])) return true;
      }
    }
    return false;
  }

  /** Wallets resolved from a verified identifier or a lead inherit its depth. */
  addWallets(addresses: string[], depth: number): void {
    if (!Number.isFinite(depth) || depth > this.limits.maxLeadDepth) return;
    for (const a of addresses) {
      const k = a.toLowerCase();
      if (!this.mentionsThirdParty(k)) this.wallets.set(k, Math.min(depth, this.wallets.get(k) ?? NONE));
    }
  }

  /** 0 for a signature-verified wallet, the lead depth for a resolved one, else Infinity. */
  depthOfWallet(address: string): number {
    const a = address.toLowerCase();
    if (this.mentionsThirdParty(a)) return NONE;
    if (this.identity.identifiers.some((i) => i.kind === "wallet" && i.value.toLowerCase() === a)) return 0;
    return this.wallets.get(a) ?? NONE;
  }

  ownsWallet(address: string): boolean {
    const a = address.toLowerCase();
    if (this.mentionsThirdParty(a)) return false;
    return this.wallets.has(a) || this.identity.identifiers.some((i) => i.kind === "wallet" && i.value.toLowerCase() === a);
  }

  /** Serialize for resume: write to a run's state.json at scan_end, reload with fromJSON. */
  toJSON() {
    return {
      urlDepth: [...this.urlDepth.entries()],
      urlOrigin: [...this.urlOrigin.entries()],
      confirmed: [...this.confirmed],
      leads: [...this.leads.entries()],
      wallets: [...this.wallets.entries()],
      thirdParties: [...this.thirdParties],
      calls: this.calls,
      findingConfidence: this.findingConfidence,
    };
  }

  /** Rehydrate a ScanState saved by toJSON (same identity + limits required). */
  static fromJSON(identity: Identity, limits: ScanLimits, data: ReturnType<ScanState["toJSON"]>): ScanState {
    const s = new ScanState(identity, limits);
    s.urlDepth = new Map(data.urlDepth);
    s.urlOrigin = new Map(data.urlOrigin);
    s.confirmed = new Set(data.confirmed);
    s.leads = new Map(data.leads);
    s.wallets = new Map(data.wallets);
    s.thirdParties = new Set(data.thirdParties);
    s.calls = data.calls;
    s.findingConfidence = data.findingConfidence;
    return s;
  }
}

export function isDenied(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  return DENYLIST.some((d) => host === d || host.endsWith(`.${d}`));
}

export function checkToolCall(name: string, args: Record<string, unknown>, state: ScanState): GateDecision {
  // Recorder tools (and any summary-producing call) get a small grace window past the research
  // budget: analytics showed 17 record_inference calls dying on 'budget' — the agent finishes
  // thinking and then cannot write down the conclusions, which the bot's rating flow needs.
  const RECORDER_GRACE = 5;
  const recorders = new Set(["record_finding", "record_inference", "register_lead"]);
  if (state.toolCalls >= state.limits.maxToolCalls && !(recorders.has(name) && state.toolCalls < state.limits.maxToolCalls + RECORDER_GRACE))
    return deny("budget", "scan budget exhausted");
  const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  const { identity } = state;

  switch (name) {
    case "web_search":
      return Number.isFinite(state.depthOfQuery(str("query")))
        ? ALLOW
        : deny(state.mentionsThirdParty(str("query")) ? "third_party" : "unverified_query", "query must contain a verified identifier or a registered lead");

    case "fetch_page": {
      const url = str("url");
      if (isDenied(url)) return deny("denylisted", "domain is denylisted");
      return state.seen(url) ? ALLOW : deny("unseen_url", "URL did not appear in earlier results");
    }

    case "username_scan":
    case "commit_emails":
    case "social_scrape": {
      const u = str("username");
      return identity.has("username", u) || state.isLead(u) ? ALLOW : deny("unverified_username", "username is not verified or a lead");
    }

    // Searches only the verified full name against the public business registry; no free-form input.
    case "registry_lookup":
      return ALLOW;

    // Searches only VERIFIED phone numbers; no free-form input.
    case "phone_lookup":
      return ALLOW;

    case "email_accounts":
    case "breaches":
    case "gravatar": {
      const email = str("email").toLowerCase();
      const ok = identity.identifiers.some((i) => i.kind === "email" && i.value.toLowerCase() === email);
      return ok ? ALLOW : deny("unverified_email", "only verified emails can be checked");
    }

    case "web_archive": {
      const raw = str("url").trim();
      const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      if (isDenied(target)) return deny("denylisted", "domain is denylisted — also not archived here");
      return Number.isFinite(state.depthOfQuery(raw)) || state.seen(raw)
        ? ALLOW
        : deny("unseen_url", "archive lookups need a verified identifier or a URL seen earlier in this scan");
    }

    case "domain_recon": {
      const d = str("domain").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const emailDomains = identity.identifiers
        .filter((i) => i.kind === "email" && i.value.includes("@"))
        .map((i) => i.value.split("@")[1]!.toLowerCase());
      const depth = state.depthOfQuery(d);
      return emailDomains.includes(d) || state.isLead(d) || Number.isFinite(depth)
        ? ALLOW
        : deny("domain_not_verified", "domain is not from a verified email or a lead");
    }

    case "ua_registries": {
      const name = str("name");
      const ok = identity.identifiers.some((i) => i.kind === "name" && i.method === "kep" && identity.has("name", name));
      return ok ? ALLOW : deny("registry_needs_kep", "registry search needs a КЕП-verified name");
    }

    case "onchain_profile": {
      const id = str("identity");
      return Number.isFinite(state.depthOfQuery(id)) || state.ownsWallet(id)
        ? ALLOW
        : deny("unowned_identity", "identity is not verified, a lead, or an owned wallet");
    }

    case "register_lead":
      if (state.mentionsThirdParty(str("value"))) return deny("third_party", "third parties are never investigated");
      if (!state.isConfirmed(str("source_url")))
        return deny("unconfirmed_source", "source page is not confirmed as the user's: call record_finding with confidence high for it first");
      return state.leadDepthFrom(str("source_url")) <= state.limits.maxLeadDepth
        ? ALLOW
        : deny("depth_limit", `lead depth limit (${state.limits.maxLeadDepth}) reached for this chain`);

    case "record_inference": {
      const refs = Array.isArray(args.based_on) ? (args.based_on as unknown[]) : [];
      return refs.length > 0 && refs.every((r) => typeof r === "number" && state.citable(r))
        ? ALLOW
        : deny("bad_reference", "based_on must list numbers of recorded findings that are not low-confidence");
    }

    case "record_finding":
      // Admit when the exact page was seen, or when its host already appeared in results. GLM
      // routinely cites a seen page under a reformatted URL (child path, query, http/https/www);
      // requiring an exact match silently dropped every finding, leaving reports empty.
      return state.seen(str("source_url")) || state.seenHost(str("source_url"))
        ? ALLOW
        : deny("unseen_url", "source URL's host never appeared in this scan");

    default:
      return deny("unknown_tool", `unknown tool ${name}`);
  }
}

const ALLOW: GateDecision = { allow: true };

function isTokenChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

function deny(code: DenyCode, reason: string): GateDecision {
  return { allow: false, code, reason };
}

/** Host of a URL, lowercased and without a leading "www.". Used for origin-level seen checks. */
function hostOf(raw: string): string | undefined {
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).host.replace(/^www\./, "").toLowerCase();
  } catch {
    return undefined;
  }
}

function normalizeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}
