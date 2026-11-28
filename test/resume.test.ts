/** Resume feature: ScanState roundtrip, state.json restore, and the resume brief. */

import { describe, expect, it } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScanState, checkToolCall } from "../src/gates.js";
import { Identity } from "../src/identity.js";
import { resumeBrief } from "../src/prompt.js";
import type { Finding } from "../src/tools/findings.js";

const identity = new Identity([
  { kind: "email", value: "sam@example.com", method: "email_otp" },
  { kind: "username", value: "sample_dev", platform: "github", method: "bio_code" },
]);
const limits = { maxToolCalls: 10, maxLeadDepth: 2 };

function populated(): ScanState {
  const s = new ScanState(identity, limits);
  s.countCall();
  s.countCall();
  s.noteUrls(["https://github.com/sample_dev", "https://github.com/sample_dev/?tab=repos"], 0);
  s.confirmPage("https://github.com/sample_dev");
  s.addLead("sam_photos", "https://github.com/sample_dev");
  s.noteUrls(["https://instagram.com/sam_photos"], 1, "sam_photos");
  s.confirmPage("https://instagram.com/sam_photos");
  s.recordFinding("high");
  s.recordFinding("medium");
  s.addWallets(["0xabc0000000000000000000000000000000000001"], 0);
  return s;
}

describe("ScanState serialization", () => {
  it("roundtrips through toJSON/fromJSON", () => {
    const s = populated();
    const t = ScanState.fromJSON(identity, limits, JSON.parse(JSON.stringify(s.toJSON())));
    expect(t.toolCalls).toBe(2);
    expect(t.seen("https://github.com/sample_dev")).toBe(true);
    expect(t.seen("https://github.com/sample_dev/?tab=repos")).toBe(true);
    expect([...t.confirmedPages]).toContain("https://github.com/sample_dev");
    expect(t.registeredLeads.get("sam_photos")).toBe(1);
    expect(t.citable(1)).toBe(true);
    expect(t.citable(2)).toBe(true);
    expect(t.citable(3)).toBe(false);
    expect(t.depthOfUrl("https://instagram.com/sam_photos")).toBe(1);
    expect(t.ownsWallet("0xABC0000000000000000000000000000000000001")).toBe(true);
    // The restored state enforces the same gates as the original.
    expect(checkToolCall("web_search", { query: "sam_photos instagram" }, t).allow).toBe(true);
    expect(checkToolCall("web_search", { query: "volodymyr zelensky" }, t).allow).toBe(false);
  });

  it("preserves finding numbering across a resume", () => {
    const s = populated();
    const t = ScanState.fromJSON(identity, limits, s.toJSON());
    expect(t.recordFinding("high")).toBe(3); // continues at #3, not #1
    expect(t.citable(3)).toBe(true);
  });
});

describe("resume from a run directory", () => {
  it("restores state.json written at scan_end", () => {
    const dir = mkdtempSync(join(tmpdir(), "dt-resume-"));
    const s = populated();
    const stateData = {
      state: s.toJSON(),
      recordedEmails: ["sam@example.com"],
      recordedEdrpou: [],
      autoDone: ["sample_dev"],
      warned: ["email:sam@example.com"],
    };
    writeFileSync(join(dir, "state.json"), JSON.stringify(stateData));
    const restored = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    const t = ScanState.fromJSON(identity, limits, restored.state);
    expect(t.seen("https://github.com/sample_dev")).toBe(true);
    expect(restored.autoDone).toContain("sample_dev");
  });
});

describe("resumeBrief", () => {
  const f = (claim: string, confidence: Finding["confidence"]): Finding => ({
    claim,
    category: "account",
    source_url: "https://github.com/sample_dev",
    evidence: claim,
    confidence,
    recorded_at: "2026-01-01T00:00:00.000Z",
  });

  it("lists findings with original numbering and instructs to go deeper", () => {
    const brief = resumeBrief([f("GitHub account sample_dev", "high"), f("Email sam@example.com", "medium")]);
    expect(brief).toContain("1. [high] (account) GitHub account sample_dev");
    expect(brief).toContain("2. [medium] (account) Email sam@example.com");
    expect(brief).toContain("Do NOT re-verify or re-record");
  });

  it("is empty for a scan with no findings", () => {
    expect(resumeBrief([])).toBe("");
  });
});
