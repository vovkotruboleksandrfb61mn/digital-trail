import { describe, expect, it } from "vitest";
import { classify, extractEntities, normalizeEncoding, warnings, type Entity } from "../src/diagnostics.js";
import { Identity, type VerifiedIdentifier } from "../src/identity.js";
import { ScanState } from "../src/gates.js";

const IDENTIFIERS: VerifiedIdentifier[] = [
  { kind: "email", value: "sam@example.com", method: "dev_self" },
  { kind: "username", value: "sample_dev", platform: "github", method: "dev_self" },
  { kind: "phone", value: "+380501234567", method: "dev_self" },
];

function mockState(opts: { confirmed?: string[]; leads?: [string, number][] } = {}): ScanState {
  const state = new ScanState(new Identity(IDENTIFIERS), {
    maxLeadDepth: 3,
    maxToolCalls: 50,
  });
  for (const url of opts.confirmed ?? []) {
    // A URL must have a recorded (finite) depth before confirmPage will register it.
    state.noteUrls([url], 0);
    state.confirmPage(url);
  }
  for (const [value, depth] of opts.leads ?? []) state.addLead(value, opts.confirmed?.[0] ?? "https://a.example");
  return state;
}

describe("normalizeEncoding", () => {
  it("decodes percent-encoded Cyrillic in a URL", () => {
    expect(normalizeEncoding("https://t.me/%D0%B0%D0%BB%D0%B5%D0%BA")).toBe("https://t.me/алек");
  });

  it("passes plain ASCII through unchanged", () => {
    expect(normalizeEncoding("https://example.com/road")).toBe("https://example.com/road");
  });

  it("does not throw on a malformed percent-encoded string", () => {
    expect(() => normalizeEncoding("https://t.me/%E0%A4%A")).not.toThrow();
  });
});

describe("extractEntities", () => {
  it("extracts a percent-encoded URL and its domain, decoded", () => {
    const entities = extractEntities("Read this: https://www.linkedin.com/in/%D0%BE%D0%BB%D0%B5%D0%BA-123", "tool_output");
    const url = entities.find((e) => e.kind === "url");
    expect(url?.value).toBe("https://www.linkedin.com/in/олек-123");
    // linkedin.com is a noise domain, so no 'domain' entity should be registered for it.
    expect(entities.some((e) => e.kind === "domain" && e.value === "linkedin.com")).toBe(false);
  });

  it("extracts emails, ENS names, wallets and phones", () => {
    const text = "Mail me at test@sample.org, see vitalik.eth or 0xabc123abc123abc123abc123abc123abc123abcd, phone +380991112233";
    const entities = extractEntities(text, "tool_output");
    expect(entities.some((e) => e.kind === "email" && e.value === "test@sample.org")).toBe(true);
    expect(entities.some((e) => e.kind === "ens" && e.value === "vitalik.eth")).toBe(true);
    expect(entities.some((e) => e.kind === "wallet" && e.value === "0xabc123abc123abc123abc123abc123abc123abcd")).toBe(true);
    expect(entities.some((e) => e.kind === "phone" && e.value === "+380991112233")).toBe(true);
  });

  it("extracts Telegram and GitHub handles, ignoring noise handles", () => {
    const text = "Telegram t.me/sample_user, GitHub github.com/sample_dev, and mention @eth";
    const entities = extractEntities(text, "tool_output");
    expect(entities.some((e) => e.kind === "handle" && e.value === "t.me/sample_user")).toBe(true);
    expect(entities.some((e) => e.kind === "handle" && e.value === "github.com/sample_dev")).toBe(true);
    // '@eth' is too short / on the noise list, so it must NOT be extracted.
    expect(entities.some((e) => e.kind === "handle" && e.value === "@eth")).toBe(false);
  });

  it("skips noise domains entirely", () => {
    const entities = extractEntities("Check https://github.com/sample-dev and https://google.com/search", "tool_output");
    expect(entities.some((e) => e.kind === "domain")).toBe(false);
  });

  it("deduplicates identical entities from one text blob", () => {
    const text = "Visit https://example.com/page and again https://example.com/page";
    const entities = extractEntities(text, "tool_output");
    expect(entities.filter((e) => e.value === "https://example.com/page")).toHaveLength(1);
  });
});

describe("classify", () => {
  const state = mockState({
    confirmed: ["https://a.example"],
    leads: [["someone-else", 1]],
  });

  it("matches strong identifiers (email, phone) exactly", () => {
    expect(classify({ kind: "email", value: "Sam@Example.com", source: "tool_output", context: "" }, state)).toBe("confirmed");
    expect(classify({ kind: "phone", value: "+380501234567", source: "tool_output", context: "" }, state)).toBe("confirmed");
    // A substring of a verified identifier must NOT be treated as confirmed.
    expect(classify({ kind: "email", value: "sam@other.org", source: "tool_output", context: "" }, state)).toBe("unregistered");
  });

  it("matches registered leads for identifiers", () => {
    expect(classify({ kind: "handle", value: "someone-else", source: "tool_output", context: "" }, state)).toBe("lead");
  });

  it("treats unknown identifiers as unregistered", () => {
    expect(classify({ kind: "email", value: "stranger@world.com", source: "tool_output", context: "" }, state)).toBe("unregistered");
    expect(classify({ kind: "ens", value: "unknown.eth", source: "tool_output", context: "" }, state)).toBe("unregistered");
  });

  it("matches domains and URLs against confirmed pages and registered leads", () => {
    expect(classify({ kind: "url", value: "https://a.example", source: "tool_output", context: "" }, state)).toBe("confirmed");
    expect(classify({ kind: "url", value: "https://unknown.org/x", source: "tool_output", context: "" }, state)).toBe("unregistered");
  });

  it("treats child pages of confirmed URLs and leads as confirmed/lead", () => {
    const state = mockState({ confirmed: ["https://github.com/sample_dev"], leads: [["https://lead-site.com", 1]] });
    // A repo under a confirmed GitHub account is exploring deeper — not a missed pivot.
    expect(classify({ kind: "url", value: "https://github.com/sample_dev/some-repo", source: "tool_output", context: "" }, state)).toBe("confirmed");
    // A subpage of a registered lead inherits its status.
    expect(classify({ kind: "url", value: "https://lead-site.com/page/post", source: "tool_output", context: "" }, state)).toBe("lead");
    // But a sibling path NOT under the confirmed/lead base is still unregistered.
    expect(classify({ kind: "url", value: "https://github.com/other_user", source: "tool_output", context: "" }, state)).toBe("unregistered");
    // String-prefix false positives must not match: "sample_dev2" is not "sample_dev".
    expect(classify({ kind: "url", value: "https://github.com/sample_dev2-repo", source: "tool_output", context: "" }, state)).toBe("unregistered");
  });

  it("returns noise when there is no state", () => {
    expect(classify({ kind: "email", value: "sam@example.com", source: "tool_output", context: "" }, undefined)).toBe("noise");
  });
});

describe("warnings", () => {
  it("produces warnings only for unregistered entities, capped at 10", () => {
    const state = mockState();
    const many: Entity[] = Array.from({ length: 15 }, (_, i) => ({
      kind: "handle" as const,
      value: `unknown_user_${i}`,
      source: "tool_output" as const,
      context: "",
    }));
    const w = warnings(many, state);
    expect(w).toHaveLength(10);
    expect(w[0]).toContain("unknown_user_0");
  });

  it("skips confirmed and lead entities", () => {
    const state = mockState({ leads: [["someone-else", 1]] });
    const w = warnings(
      [
        { kind: "email", value: "sam@example.com", source: "tool_output", context: "" },
        { kind: "handle", value: "someone-else", source: "tool_output", context: "" },
      ],
      state,
    );
    expect(w).toHaveLength(1);
  });
});
