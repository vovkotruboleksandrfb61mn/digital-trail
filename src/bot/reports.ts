/** Per-user audit reports, held in memory only and dropped after 72 hours. Shared by the bot and the Mini App server. */

import type { Finding, Inference } from "../tools/findings.js";

export const REPORT_TTL_MS = 72 * 3_600_000;

export interface Report {
  summary: string;
  findings: Finding[];
  inferences: Inference[];
  /** Indexes of findings the user marked "не я". */
  notMine: Set<number>;
  rated: boolean;
  /** Index of the next inference to ask about; equals length when done. */
  asked: number;
  at: number;
}

export class ReportStore {
  private reports = new Map<number, Report>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Replaces the user's previous report. */
  set(userId: number, r: Pick<Report, "summary" | "findings" | "inferences">): Report {
    const report: Report = { ...r, notMine: new Set(), rated: false, asked: 0, at: this.now() };
    this.reports.set(userId, report);
    return report;
  }

  get(userId: number): Report | undefined {
    const r = this.reports.get(userId);
    if (r && this.expired(r)) {
      this.reports.delete(userId);
      return undefined;
    }
    return r;
  }

  delete(userId: number): boolean {
    return this.reports.delete(userId);
  }

  /** Drops expired reports; returns how many were removed. */
  sweep(): number {
    let n = 0;
    for (const [id, r] of this.reports) if (this.expired(r) && this.reports.delete(id)) n++;
    return n;
  }

  get size(): number {
    return this.reports.size;
  }

  private expired(r: Report): boolean {
    return this.now() - r.at > REPORT_TTL_MS;
  }
}
