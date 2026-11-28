/**
 * Diagnostics — highlights leads (domains, emails, handles, wallets) the agent
 * touches but has not confirmed as the user's, so that no pivot is silently missed.
 * Inspired by IDE diagnostics (warnings shown back to the agent): extracts entities
 * from tool outputs and the agent's own reasoning, compares them to the current
 * scan state (leads, confirmed identifiers, third parties), and produces warnings.
 */

import type { ScanState } from "./gates.js";

export type EntityKind = "domain" | "email" | "handle" | "ens" | "wallet" | "phone" | "url";

export interface Entity {
  kind: EntityKind;
  value: string;
  /** Where it came from (tool output, agent thinking, initial input). */
  source: "tool_output" | "thinking" | "input";
  /** Short context (e.g. the tool name or the first ~80 chars of the surrounding text). */
  context: string;
}

// Base regexes. Order matters: emails/urls/ens first, so they aren't picked up as bare domains.
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g;
const URL_RE = /https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[^\s"'<>)\]]*)?/g;
const ENS_RE = /\b[a-zA-Z0-9-]{3,}\.eth\b/g;
const WALLET_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const PHONE_RE = /\+?3?8?0\d{9}|\+380\d{9}|\+?1?\d{10,14}/g; // Broad international, incl. +380

// Handles: Telegram (t.me/x, @x), X/Twitter, GitHub, Instagram.
const TELEGRAM_LINK_RE = /t\.me\/([A-Za-z0-9_]{4,32})/g;
const SOCIAL_HANDLE_RE = /@(?:[A-Za-z0-9](?:[A-Za-z0-9_.-]{2,30}))\b/g;
const GITHUB_USER_RE = /github\.com\/([A-Za-z0-9_-]{1,39})(?=[\s,\.")/]|$)/g;

// Domains to ignore as noise (search/social infrastructure, common hosting).
const DOMAIN_NOISE = new Set([
  "google.com", "youtube.com", "facebook.com", "instagram.com", "twitter.com", "x.com",
  "github.com", "linkedin.com", "medium.com", "telegram.me", "t.me", "reddit.com",
  "wikipedia.org", "openstreetmap.org", "example.com", "yandex.ru", "mail.ru",
  "vk.com", "ok.ru", "tiktok.com", "twitch.tv", "discord.com", "discord.gg",
  "cloudflare.com", "cloudflarestorage.com", "amazonaws.com", "openrouter.ai",
  "arxiv.org", "npmjs.com", "pypi.org", "stackoverflow.com", "microsoft.com",
  // Ukrainian public registries and data aggregators the agent legitimately visits
  // on every scan (ЄДР lookups, company pages). Not leads, just infrastructure.
  "youcontrol.com.ua", "opendatabot.ua", "logos-ukraine.com.ua",
  "openbudget.gov.ua", "data.gov.ua", "eds-ivr.gov.ua", "zk.court.gov.ua",
  "registry.sfda.gov.ua", "dedsov.gov.ua", "torgi.gov.ua", "prozorro.gov.ua",
  "meetpoint.studio", "web.archive.org", "archive.org", "gravatar.com",
  // DOI resolver and scholarly-infrastructure hosts — pure search noise, never leads.
  "doi.org", "dx.doi.org", "orcid.org", "scholar.google.com",
]);

/**
 * Attempt to normalize a string by running it through a few common text encodings.
 * This is useful for internationalized strings (e.g. Cyrillic) that might arrive
 * percent-encoded in URLs or otherwise obfuscated in text inputs.
 */
export function normalizeEncoding(input: string): string {
  let text = input;
  // 1. Decode percent-encoded sequences (covers UTF-8 Cyrillic like %D0%B0).
  try {
    text = decodeURIComponent(text);
  } catch {
    // Malformed sequence; continue with what we have.
  }
  // 2. Normalize to a canonical Unicode form (NFC) to collapse visually identical
  //    sequences (e.g. 'и' vs 'i' variants, combining diacritics).
  try {
    text = text.normalize("NFC");
  } catch {
    // Normalization unsupported in this runtime; skip.
  }
  return text;
}

function normalizeDomain(url: string): string {
  try {
    const u = new URL(normalizeEncoding(url));
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** A domain we consider a "lead" (not infrastructure noise, not trivially generic). */
function isInterestingDomain(domain: string): boolean {
  if (!domain || DOMAIN_NOISE.has(domain)) return false;
  const parts = domain.split(".");
  if (parts.length < 2) return false;
  // Skip super-generic public suffixes for TLDs often used for random noise.
  const tld = parts[parts.length - 1];
  if (tld && ["co.uk", "ru", "tk", "ml", "ga", "cf"].includes(tld) && parts.length < 3) return false;
  return true;
}

/**
 * Extract lead-like entities from free text.
 * `source` describes where the text came from.
 */
export function extractEntities(text: string, source: Entity["source"], context = ""): Entity[] {
  const out: Entity[] = [];
  const seen = new Set<string>();
  const add = (kind: EntityKind, value: string) => {
    const key = `${kind}:${value}`;
    if (value && !seen.has(key)) {
      seen.add(key);
      out.push({ kind, value, source, context: context.slice(0, 120) });
    }
  };

  for (const urlMatch of text.matchAll(URL_RE)) {
    const decodedUrl = normalizeEncoding(urlMatch[0]);
    const domain = normalizeDomain(decodedUrl);
    if (isInterestingDomain(domain)) add("domain", domain);
    add("url", decodedUrl);
  }

  for (const m of text.matchAll(EMAIL_RE)) add("email", m[0].toLowerCase());

  for (const m of text.matchAll(ENS_RE)) add("ens", m[0].toLowerCase());

  for (const m of text.matchAll(WALLET_RE)) add("wallet", m[0]);

  for (const m of text.matchAll(TELEGRAM_LINK_RE)) add("handle", `t.me/${m[1]}`);

  for (const m of text.matchAll(GITHUB_USER_RE)) add("handle", `github.com/${m[1]}`);

  // Telegram / X / Instagram style handles — only if the local part isn't a normal word.
  for (const m of text.matchAll(SOCIAL_HANDLE_RE)) {
    const handle = m[0];
    const local = handle.slice(1);
    if (local.length < 3) continue;
    if (local.split(/[_.-]/).every((part) => ["eth", "ukraine", "ukr", "ua", "kyiv", "crypto", "dev", "priv"].includes(part.toLowerCase()))) continue;
    add("handle", handle);
  }

  for (const m of text.matchAll(PHONE_RE)) {
    // Very loose phone heuristic: only treat it as a lead if it looks like a local format or starts with +.
    const phone = m[0];
    if (phone.startsWith("+") || (phone.length === 10 && phone.startsWith("0"))) add("phone", phone);
  }

  return out;
}

/** Status of an entity relative to the current scan state. */
export type EntityStatus =
  | "confirmed" // it's a verified identifier or confirmed lead
  | "lead"      // already registered as a lead
  | "unregistered" // candidate lead, not registered yet -> warning
  | "noise";    // not relevant to the user / infrastructure

export function classify(entity: Entity, state: ScanState | undefined): EntityStatus {
  if (!state) return "noise";
  const valueLower = entity.value.toLowerCase();

  // Strong identifiers (emails, ENS names, wallets, phones, handles) must match a verified
  // identifier of the SAME kind exactly — no loose substring matching for these. A substring
  // match can easily be a coincidence (e.g. an email containing a username fragment).
  const strongKinds: EntityKind[] = ["email", "ens", "wallet", "phone", "handle"];
  if (strongKinds.includes(entity.kind)) {
    const exact = state.identity.identifiers.some(
      (i) => i.kind === entity.kind && i.value.toLowerCase() === valueLower,
    );
    if (exact) return "confirmed";

    // Not exactly confirmed — check registered leads next, then treat as an unregistered lead.
    if (state.registeredLeads.has(valueLower)) return "lead";
    return "unregistered";
  }

  // Domains and URLs can be confirmed pages or registered leads (loose matching is fine there,
  // as a domain often matches the base of a confirmed URL or a lead's host).
  if (entity.kind === "url" || entity.kind === "domain") {
    // Confirmed only when the URL genuinely contains a verified identifier as a whole word
    // (Identity.occursIn enforces boundaries — "sample_dev2" must not match "sample_dev").
    if (state.identity.match(valueLower)) return "confirmed";

    // Exact match, or a child page of an already-confirmed URL (e.g. a repo under a
    // confirmed GitHub account) counts as confirmed — exploring deeper is not a miss.
    if (state.confirmedPages.has(valueLower)) return "confirmed";
    if (isChildOf(valueLower, state.confirmedPages)) return "confirmed";

    // Registered-lead match, or a child page of a registered lead (its subpages).
    if (state.registeredLeads.has(valueLower)) return "lead";
    if (isChildOf(valueLower, state.registeredLeads.keys())) return "lead";
    return "unregistered";
  }

  return "noise";
}

/** Is `url` a deeper page under one of the given base URLs (scheme/host match + path prefix)? */
function isChildOf(url: string, bases: Iterable<string>): boolean {
  for (const base of bases) {
    const b = base.replace(/\/$/, "");
    if (b && url.startsWith(`${b}/`)) return true;
  }
  return false;
}

/**
 * Produce warnings for entities the agent should be aware of.
 * Warning format mimics linter output: concise, actionable.
 */
export function warnings(entities: Entity[], state: ScanState | undefined): string[] {
  const out: string[] = [];
  for (const e of entities) {
    const status = classify(e, state);
    if (status !== "unregistered") continue;
    switch (e.kind) {
      case "domain":
      case "url":
        out.push(`⚠ Unregistered domain/URL: ${e.value}. If this relates to the user, call register_lead for it.`);
        break;
      case "email":
        out.push(`⚠ Unregistered email: ${e.value}. If it may belong to the user, register_lead or record_finding.`);
        break;
      case "ens":
        out.push(`⚠ Unregistered ENS name: ${e.value}. Run onchain_profile on it now, then register_lead if it resolves to the user.`);
        break;
      case "wallet":
        out.push(`⚠ Unregistered wallet: ${e.value}. Run onchain_profile on it now, then register_lead if it resolves to the user.`);
        break;
      case "handle":
        out.push(`⚠ Unregistered handle: ${e.value}. Run username_scan on it now; if any account matches the user, register_lead it.`);
        break;
      case "phone":
        out.push(`⚠ Unregistered phone number: ${e.value}. If it may be the user's, register_lead.`);
        break;
    }
  }
  return out.slice(0, 10); // cap so we don't flood the agent
}
