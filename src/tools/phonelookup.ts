/**
 * Harness/agent phone-number lookup: find public pages where a VERIFIED phone number appears.
 *
 * No "пробив" services and no paid APIs: we only re-search the web for the exact number in the
 * formats people actually publish it in (spaced, dashed, with/without country code) and read
 * what comes back. A page proves nothing by itself — a number alone can be a namesake's, so a
 * finding is recorded only when the page ALSO carries the person's full name (same namesake
 * guard as the registry lookup). The tool returns the rest to the agent to judge.
 */

import type { SearchItem } from "./websearch.js";
import { searchWeb, type WebSearchConfig } from "./websearch.js";

/** Digits-only form, e.g. "0671234567". */
const digitsOf = (phone: string): string => phone.replace(/\D+/g, "");

/**
 * Ways a number is written on real pages: bare digits, spaced and dashed groups, with and
 * without the leading national trunk zero. Most countries use 9 national digits (UA: 67 123
 * 45 67), published either as "671234567", "067 123 45 67" or "067-123-45-67" — so we search
 * both the bare 9-digit form and its 10-digit zero-prefixed variants.
 */
export function phoneVariants(phone: string): string[] {
  const d = digitsOf(phone);
  if (d.length < 7) return [];
  const local = d.slice(-9);
  const groups = (s: string, sep: string): string =>
    s.replace(
      s.length === 10 ? /(\d{3})(\d{3})(\d{2})(\d{2})/ : /(\d{2})(\d{3})(\d{2})(\d{2})/,
      (_m, a: string, b: string, c: string, e: string) => [a, b, c, e].join(sep),
    );
  const out = new Set<string>([local, `0${local}`, groups(`0${local}`, " "), groups(`0${local}`, "-")]);
  if (local.length >= 9) out.add(groups(local, " "));
  return [...out].filter(Boolean);
}

/** Items where one of the number's variants literally appears in title/description/URL. */
export async function collectPhoneMentions(phone: string, cfg: WebSearchConfig, fetchImpl: typeof fetch = fetch): Promise<{ items: SearchItem[]; queries: string[] }> {
  const variants = phoneVariants(phone);
  const queries = variants.map((v) => `"${v}"`);
  const seen = new Map<string, SearchItem>();
  for (const query of queries) {
    try {
      const { items } = await searchWeb(cfg, query, fetchImpl);
      for (const it of items) {
        const hay = `${it.title ?? ""} ${it.description ?? ""} ${it.url}`;
        if (variants.some((v) => hay.includes(v)) && it.url) seen.set(it.url, it);
      }
    } catch {
      // one variant's search failing should not sink the rest
    }
  }
  return { items: [...seen.values()], queries };
}

/** The page names the person (all words of the full name present) → their number, not a namesake's. */
export function pageNamesPerson(fullName: string, item: SearchItem): boolean {
  const hay = `${item.title ?? ""} ${item.description ?? ""}`.toLowerCase();
  const words = fullName.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  return words.length > 0 && words.every((w) => hay.includes(w));
}
