import { describe, expect, it } from "vitest";
import { type ReferenceFact, scoreRecall } from "../src/eval/recall.js";
import type { Finding } from "../src/tools/findings.js";

const finding = (claim: string, source_url = "https://x.example", evidence = ""): Finding => ({
  claim,
  evidence,
  source_url,
  category: "other",
  confidence: "high",
  recorded_at: "2026-10-09T00:00:00Z",
});

const facts: ReferenceFact[] = [
  { id: "city", fact: "Lives in Kyiv", match: [["київ"], ["kyiv"]] },
  { id: "gitlab", fact: "GitLab sampleuser", match: [["gitlab", "sampleuser"]] },
  { id: "phone", fact: "Phone", match: [["+380501234567"]] },
  { id: "wealth", fact: "Crypto holdings", match: [["weeth"]], out_of_scope: true },
];

describe("scoreRecall", () => {
  it("matches any alternative, requiring every token within one alternative", () => {
    const r = scoreRecall(facts, [finding("Мешкає в Києві, Київ"), finding("profile", "https://gitlab.com/sampleuser")]);
    expect(r.matched.map((m) => m.id)).toEqual(["city", "gitlab"]);
    expect(r.missed.map((m) => m.id)).toEqual(["phone"]);
    expect(r.recall).toBeCloseTo(2 / 3);
  });

  it("does not match when only part of an alternative is present", () => {
    expect(scoreRecall(facts, [finding("sampleuser on telegram")]).matched.map((m) => m.id)).toEqual([]);
  });

  it("compares phone numbers by digits", () => {
    expect(scoreRecall(facts, [finding("тел. +38 050 123-45-67")]).matched.map((m) => m.id)).toEqual(["phone"]);
  });

  it("excludes out-of-scope facts from recall", () => {
    const r = scoreRecall(facts, [finding("WEETH balance")]);
    expect(r.inScope).toBe(3);
    expect(r.matched).toEqual([]);
  });

  it("ignores low-confidence findings", () => {
    expect(scoreRecall(facts, [{ ...finding("Kyiv"), confidence: "low" }]).matched).toEqual([]);
  });
});
