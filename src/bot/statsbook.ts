/** Aggregates anonymous scan stats and "not me" feedback for the admin's /stats. */

import type { ScanStats } from "../stats.js";

export type Verdict = "yes" | "partly" | "no" | "skip";
type Tally = Record<Verdict, number>;

export const ATTRIBUTE_LABELS: Record<string, string> = {
  city: "місто",
  district: "район",
  occupation: "робота / рід занять",
  education: "освіта",
  age_group: "вік",
  languages: "мови",
};

export class StatsBook {
  private scans: ScanStats[] = [];
  private ratings = { marked: 0, rated: 0 };
  private verdicts: Record<string, Tally> = {};

  /** The user's verdict on one inference. Only the attribute name and verdict are kept. */
  verdict(attribute: string, v: Verdict): void {
    const t = (this.verdicts[attribute] ??= { yes: 0, partly: 0, no: 0, skip: 0 });
    t[v]++;
  }

  add(s: ScanStats): void {
    this.scans.push(s);
  }

  /** One rated finding: notMine = the user said it is not about them. */
  feedback(notMine: boolean): void {
    this.ratings.rated++;
    if (notMine) this.ratings.marked++;
  }

  summary() {
    const sum = (f: (s: ScanStats) => number) => this.scans.reduce((a, s) => a + f(s), 0);
    const total = (counts: Partial<Record<string, number>>) => Object.values(counts).reduce<number>((a, n) => a + (n ?? 0), 0);
    const calls = sum((s) => total(s.toolCalls));
    const blocked = sum((s) => total(s.blocked));
    const leads = sum((s) => s.leads.registered);
    return {
      scans: this.scans.length,
      medianCostUsd: median(this.scans.map((s) => s.costUsd)),
      medianDurationS: median(this.scans.map((s) => s.durationMs / 1000)),
      medianFindings: median(this.scans.map((s) => s.findings.total)),
      blockedShare: calls ? blocked / calls : 0,
      deadLeadShare: leads ? sum((s) => s.leads.dead) / leads : 0,
      notMine: { ...this.ratings },
      inferences: structuredClone(this.verdicts),
    };
  }

  text(): string {
    const s = this.summary();
    const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
    return [
      `Аудитів: ${s.scans}`,
      `Медіана: ${s.medianFindings} знахідок, ${s.medianDurationS.toFixed(0)} с, $${s.medianCostUsd.toFixed(3)}`,
      `Заблоковано запобіжниками: ${pct(s.blockedShare)} викликів`,
      `Мертвих лідів: ${pct(s.deadLeadShare)}`,
      `«Це не я»: ${s.notMine.marked} з ${s.notMine.rated} оцінених знахідок`,
      ...Object.entries(s.inferences).map(([attr, t]) => {
        const answered = t.yes + t.partly + t.no;
        return `Висновок «${ATTRIBUTE_LABELS[attr] ?? attr}»: ${t.yes}/${answered} вірно, ${t.partly} частково, ${t.skip} без відповіді`;
      }),
    ].join("\n");
  }
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
