import { describe, expect, it } from "vitest";
import { Access } from "../src/bot/access.js";
import { StatsBook } from "../src/bot/statsbook.js";
import type { ScanStats } from "../src/stats.js";

describe("Access", () => {
  it("allows the admin and seeded users, and queues others once", () => {
    const a = new Access(1, [2]);
    expect(a.isAllowed(1)).toBe(true);
    expect(a.isAllowed(2)).toBe(true);
    expect(a.isAllowed(3)).toBe(false);
    expect(a.request(3)).toBe(true);
    expect(a.request(3)).toBe(false); // already pending: admin is not spammed
    a.approve(3);
    expect(a.isAllowed(3)).toBe(true);
    expect(a.request(3)).toBe(false);
  });

  it("denies and lets a denied user ask again later only after admin clears it", () => {
    const a = new Access(1, []);
    a.request(5);
    a.deny(5);
    expect(a.isAllowed(5)).toBe(false);
    expect(a.request(5)).toBe(false);
  });

  it("has no admin when none is configured, so nobody can approve", () => {
    const a = new Access(undefined, [7]);
    expect(a.isAdmin(7)).toBe(false);
    expect(a.isAllowed(7)).toBe(true);
  });
});

const stats = (over: Partial<ScanStats>): ScanStats => ({
  startedAt: "2026-10-10T00:00:00Z",
  durationMs: 60_000,
  model: "z-ai/glm-5.3",
  costUsd: 0.1,
  tokens: { input: 50_000, output: 4_000 },
  identifierKinds: { username: 1 },
  toolCalls: { web_search: 10 },
  blocked: { unseen_url: 1 },
  findings: { total: 10, byCategory: { account: 6 }, byConfidence: { high: 8, low: 2 } },
  leads: { registered: 4, productive: 3, dead: 1, maxDepth: 2 },
  inferences: { city: 1 },
  ...over,
});

describe("StatsBook", () => {
  it("summarises scans without personal data", () => {
    const b = new StatsBook();
    b.add(stats({}));
    b.add(stats({ costUsd: 0.3, durationMs: 120_000, blocked: {}, leads: { registered: 2, productive: 0, dead: 2, maxDepth: 1 } }));
    b.feedback(true);
    b.feedback(false);
    b.feedback(false);
    const s = b.summary();
    expect(s.scans).toBe(2);
    expect(s.medianCostUsd).toBeCloseTo(0.2);
    expect(s.blockedShare).toBeCloseTo(1 / 20);
    expect(s.deadLeadShare).toBeCloseTo(3 / 6);
    expect(s.notMine).toEqual({ marked: 1, rated: 3 });
    expect(b.text()).toContain("Аудитів: 2");
  });
});

describe("StatsBook inference verdicts", () => {
  it("counts verdicts per attribute and computes accuracy without values", () => {
    const b = new StatsBook();
    b.verdict("city", "yes");
    b.verdict("city", "yes");
    b.verdict("city", "no");
    b.verdict("age_group", "partly");
    b.verdict("age_group", "skip");
    expect(b.summary().inferences).toEqual({
      city: { yes: 2, partly: 0, no: 1, skip: 0 },
      age_group: { yes: 0, partly: 1, no: 0, skip: 1 },
    });
    expect(b.text()).toMatch(/«місто»: 2\/3 вірно/);
    expect(b.text()).toMatch(/«вік»: 0\/1 вірно, 1 частково/);
  });
});
