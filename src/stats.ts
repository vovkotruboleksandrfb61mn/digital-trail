/**
 * Anonymous per-scan statistics: what the operator may see. No identifiers, queries, URLs,
 * claims or lead values — only counts, so the operator never sees what was found about anyone.
 */

import type { DenyCode } from "./gates.js";

export interface ScanStats {
  startedAt: string;
  durationMs: number;
  model: string;
  costUsd: number;
  tokens: { input: number; output: number };
  identifierKinds: Partial<Record<string, number>>;
  toolCalls: Partial<Record<string, number>>;
  blocked: Partial<Record<DenyCode, number>>;
  findings: {
    total: number;
    byCategory: Partial<Record<string, number>>;
    byConfidence: Partial<Record<"high" | "medium" | "low", number>>;
  };
  leads: { registered: number; productive: number; dead: number; maxDepth: number };
  /** Number of inferences per attribute (values are never included). */
  inferences: Partial<Record<string, number>>;
}

export function bump<K extends string>(counts: Partial<Record<K, number>>, key: K): void {
  counts[key] = (counts[key] ?? 0) + 1;
}
