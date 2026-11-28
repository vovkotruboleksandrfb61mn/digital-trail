/**
 * Recall of a scan against a reference profile: which reference facts appear in the scan's
 * findings. Each fact lists alternatives; an alternative matches when all its tokens occur in
 * one finding (claim + evidence + source URL), case-insensitively. Phone-like tokens (starting
 * with "+") are compared by digits. Low-confidence findings (possible namesakes) do not count.
 */

import type { Finding } from "../tools/findings.js";

export interface ReferenceFact {
  id: string;
  fact: string;
  match: string[][];
  /** Facts from analyses the product deliberately does not do (e.g. transaction history). */
  out_of_scope?: boolean;
}

export interface RecallResult {
  inScope: number;
  matched: { id: string; fact: string; by: string }[];
  missed: { id: string; fact: string }[];
  recall: number;
}

export function scoreRecall(facts: ReferenceFact[], findings: Finding[]): RecallResult {
  const texts = findings
    .filter((f) => f.confidence !== "low")
    .map((f) => `${f.claim}\n${f.evidence}\n${f.source_url}`.toLowerCase());
  const digits = texts.map((t) => t.replace(/\D/g, ""));
  const inScope = facts.filter((f) => !f.out_of_scope);

  const matched: RecallResult["matched"] = [];
  const missed: RecallResult["missed"] = [];
  for (const fact of inScope) {
    const hit = texts.findIndex((t, i) =>
      fact.match.some((alt) =>
        alt.every((tok) => (tok.startsWith("+") ? digits[i]!.includes(tok.replace(/\D/g, "").slice(-9)) : t.includes(tok.toLowerCase()))),
      ),
    );
    if (hit >= 0) matched.push({ id: fact.id, fact: fact.fact, by: findings.filter((f) => f.confidence !== "low")[hit]!.claim });
    else missed.push({ id: fact.id, fact: fact.fact });
  }
  return { inScope: inScope.length, matched, missed, recall: inScope.length ? matched.length / inScope.length : 0 };
}
