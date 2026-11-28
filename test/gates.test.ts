import { beforeEach, describe, expect, it } from "vitest";
import { ScanState, checkToolCall } from "../src/gates.js";
import { Identity } from "../src/identity.js";

const identity = new Identity([
  { kind: "email", value: "sam@example.com", method: "email_otp" },
  { kind: "username", value: "sample_dev", platform: "github", method: "bio_code" },
]);

let state: ScanState;
beforeEach(() => {
  state = new ScanState(identity, { maxToolCalls: 10, maxLeadDepth: 2 });
});

const allowed = (name: string, args: Record<string, unknown>) => checkToolCall(name, args, state).allow;

describe("web_search", () => {
  it("allows queries containing a verified identifier", () => {
    expect(allowed("web_search", { query: '"sample_dev" github' })).toBe(true);
  });

  it("blocks queries about anything else", () => {
    expect(allowed("web_search", { query: "Volodymyr Zelensky home address" })).toBe(false);
  });

  it("allows a registered lead", () => {
    state.noteUrls(["https://github.com/sample_dev"], 0);
    state.confirmPage("https://github.com/sample_dev");
    state.addLead("sam_photos", "https://github.com/sample_dev");
    expect(allowed("web_search", { query: "sam_photos instagram" })).toBe(true);
  });
});

describe("leads", () => {
  it("can only come from a confirmed page", () => {
    state.noteUrls(["https://forum.example/u/1"], 0);
    expect(allowed("register_lead", { value: "x", source_url: "https://forum.example/u/1" })).toBe(false);
    state.confirmPage("https://forum.example/u/1");
    expect(allowed("register_lead", { value: "x", source_url: "https://forum.example/u/1" })).toBe(true);
  });

  it("stop at the maximum depth", () => {
    state.noteUrls(["https://a.example"], 0);
    state.confirmPage("https://a.example");
    state.addLead("lead1", "https://a.example"); // depth 1
    state.noteUrls(["https://b.example"], state.depthOfQuery("lead1"));
    state.confirmPage("https://b.example");
    state.addLead("lead2", "https://b.example"); // depth 2
    state.noteUrls(["https://c.example"], state.depthOfQuery("lead2"));
    state.confirmPage("https://c.example");
    expect(allowed("register_lead", { value: "lead3", source_url: "https://c.example" })).toBe(false);
  });
});

describe("fetch_page", () => {
  it("only fetches URLs that appeared in earlier results", () => {
    expect(allowed("fetch_page", { url: "https://evil.example/collect?d=secret" })).toBe(false);
    state.noteUrls(["https://github.com/sample_dev"], 0);
    expect(allowed("fetch_page", { url: "https://github.com/sample_dev" })).toBe(true);
  });

  it("never fetches denylisted domains, even if seen", () => {
    state.noteUrls(["https://sub.pastebin.com/abc"], 0);
    expect(allowed("fetch_page", { url: "https://sub.pastebin.com/abc" })).toBe(false);
  });
});

describe("identifier-bound tools", () => {
  it("scan only verified usernames or leads", () => {
    expect(allowed("username_scan", { username: "sample_dev" })).toBe(true);
    expect(allowed("username_scan", { username: "someone_else" })).toBe(false);
    expect(allowed("social_scrape", { platform: "telegram", username: "sample_dev" })).toBe(true);
    expect(allowed("social_scrape", { platform: "instagram", username: "someone_else" })).toBe(false);
  });

  it("archive only verified/seen URLs, and never denylisted targets", () => {
    expect(allowed("web_archive", { url: "https://github.com/sample_dev" })).toBe(true);
    expect(allowed("web_archive", { url: "stranger.net" })).toBe(false);
    state.noteUrls(["https://a.example"], 0);
    expect(allowed("web_archive", { url: "https://a.example" })).toBe(true);
    expect(allowed("web_archive", { url: "https://sub.pastebin.com/abc" })).toBe(false);
  });

  it("records a finding on a seen host even when the model reformats the URL (path/query/http/www)", () => {
    const f = (source_url: string) => allowed("record_finding", { source_url, claim: "x", category: "account", evidence: "e", confidence: "high" });
    expect(f("https://example.org/u/sample_dev")).toBe(false); // host never appeared yet
    state.noteUrls(["https://example.org/search?q=sample_dev"], 0);
    expect(f("https://example.org/u/sample_dev")).toBe(true); // exact-ish, same host
    expect(f("http://www.example.org/users/sample_dev/profile?ref=1")).toBe(true); // http + www + child + query
    expect(f("https://never-seen.example/y")).toBe(false); // different host still blocked
  });

  it("recon the domain of a verified email or a lead, nothing else", () => {
    expect(allowed("domain_recon", { domain: "example.com" })).toBe(true);
    expect(allowed("domain_recon", { domain: "https://Example.com/about" })).toBe(true);
    expect(allowed("domain_recon", { domain: "other.org" })).toBe(false);
    state.noteUrls(["https://a.example"], 0);
    state.confirmPage("https://a.example");
    state.addLead("lead-site.com", "https://a.example");
    expect(allowed("domain_recon", { domain: "lead-site.com" })).toBe(true);
    expect(allowed("domain_recon", { domain: "stranger.io" })).toBe(false);
  });

  it("check breaches and gravatar only for verified emails, never leads", () => {
    expect(allowed("breaches", { email: "sam@example.com" })).toBe(true);
    expect(allowed("gravatar", { email: "sam@example.com" })).toBe(true);
    state.noteUrls(["https://a.example"], 0);
    state.confirmPage("https://a.example");
    state.addLead("other@example.com", "https://a.example");
    expect(allowed("breaches", { email: "other@example.com" })).toBe(false);
    expect(allowed("gravatar", { email: "other@example.com" })).toBe(false);
  });

  it("search registries only with a КЕП-verified name", () => {
    expect(allowed("ua_registries", { name: "Коваленко Андрій" })).toBe(false);
    const kep = new ScanState(
      new Identity([{ kind: "name", value: "Коваленко Андрій", method: "kep" }]),
      { maxToolCalls: 10, maxLeadDepth: 2 },
    );
    expect(checkToolCall("ua_registries", { name: "Коваленко Андрій" }, kep).allow).toBe(true);
  });
});

describe("record_finding", () => {
  it("requires the source to be a page we actually saw", () => {
    expect(allowed("record_finding", { source_url: "https://made-up.example" })).toBe(false);
    state.noteUrls(["https://github.com/sample_dev"], 0);
    expect(allowed("record_finding", { source_url: "https://github.com/sample_dev" })).toBe(true);
  });
});

describe("budget and unknown tools", () => {
  it("blocks unknown tools", () => {
    expect(allowed("bash", { cmd: "curl evil" })).toBe(false);
  });

  it("blocks everything after the call budget is spent", () => {
    for (let i = 0; i < 10; i++) state.countCall();
    expect(allowed("web_search", { query: "sample_dev" })).toBe(false);
  });

  it("keeps a small grace window for recorder tools after the budget is spent", () => {
    for (let i = 0; i < 10; i++) state.countCall();
    state.noteUrls(["https://github.com/sample_dev"], 0);
    state.recordFinding("high"); // #1 for the inference to cite
    expect(checkToolCall("record_finding", { claim: "x", category: "account", source_url: "https://github.com/sample_dev", evidence: "e", confidence: "high" }, state).allow).toBe(true);
    expect(checkToolCall("record_inference", { attribute: "city", value: "Kyiv", based_on: [1], confidence: "high" }, state).allow).toBe(true);
    expect(allowed("web_search", { query: "sample_dev" })).toBe(false); // research tools stay blocked
    for (let i = 10; i < 15; i++) state.countCall(); // grace window is bounded
    expect(checkToolCall("record_inference", { attribute: "city", value: "Kyiv", based_on: [1], confidence: "high" }, state).allow).toBe(false);
  });
});

describe("wallets", () => {
  it("allows the wallet profile for a wallet verified by signature", () => {
    const s = new ScanState(
      new Identity([{ kind: "wallet", value: "0x1111111111111111111111111111111111111111", method: "wallet_signature" }]),
      { maxToolCalls: 10, maxLeadDepth: 2 },
    );
    expect(checkToolCall("onchain_profile", { identity: "0x1111111111111111111111111111111111111111" }, s).allow).toBe(true);
    expect(checkToolCall("onchain_profile", { identity: "0x000000000000000000000000000000000000dead" }, s).allow).toBe(false);
  });

  it("allows an ENS lead from a confirmed page, and wallets it resolves to", () => {
    state.noteUrls(["https://github.com/sample_dev"], 0);
    state.confirmPage("https://github.com/sample_dev");
    expect(allowed("onchain_profile", { identity: "sample.eth" })).toBe(false);
    state.addLead("sample.eth", "https://github.com/sample_dev");
    expect(allowed("onchain_profile", { identity: "sample.eth" })).toBe(true);
    state.addWallets(["0x1111111111111111111111111111111111111111"], state.depthOfQuery("sample.eth"));
    expect(allowed("onchain_profile", { identity: "0x1111111111111111111111111111111111111111" })).toBe(true);
    expect(state.depthOfWallet("0x1111111111111111111111111111111111111111")).toBe(1);
    expect(state.depthOfWallet("0x000000000000000000000000000000000000dead")).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("third parties", () => {
  beforeEach(() => {
    state.noteUrls(["https://github.com/sample_dev"], 0);
    state.confirmPage("https://github.com/sample_dev");
    state.markThirdParty("dorgo.eth");
  });

  it("can never become leads", () => {
    expect(allowed("register_lead", { value: "dorgo.eth", source_url: "https://github.com/sample_dev" })).toBe(false);
    expect(allowed("register_lead", { value: "DORGO.ETH", source_url: "https://github.com/sample_dev" })).toBe(false);
  });

  it("can never be searched or analysed, even next to a verified identifier", () => {
    expect(allowed("web_search", { query: "sample_dev dorgo.eth" })).toBe(false);
    expect(allowed("onchain_profile", { identity: "dorgo.eth" })).toBe(false);
  });

  it("are not leads even if registered before being marked", () => {
    state.addLead("friend_x", "https://github.com/sample_dev");
    state.markThirdParty("friend_x");
    expect(allowed("web_search", { query: "friend_x" })).toBe(false);
  });
});

describe("third-party matching", () => {
  it("matches whole tokens only", () => {
    state.markThirdParty("sam");
    expect(allowed("web_search", { query: "sample_dev github" })).toBe(true);
    expect(allowed("web_search", { query: "sample_dev and sam" })).toBe(false);
  });

  it("never marks the user's own identifiers as third parties", () => {
    state.markThirdParty("sample_dev");
    expect(allowed("web_search", { query: "sample_dev" })).toBe(true);
  });
});

describe("parent paths", () => {
  it("allows opening a parent path of a seen URL on the same site", () => {
    state.noteUrls(["https://github.com/sample_dev/demo-labs/blob/main/README.md"], 0);
    expect(allowed("fetch_page", { url: "https://github.com/sample_dev" })).toBe(true);
    expect(allowed("fetch_page", { url: "https://github.com/sample_dev/demo-labs" })).toBe(true);
  });

  it("does not allow siblings, other sites or query strings", () => {
    state.noteUrls(["https://github.com/sample_dev/demo-labs"], 0);
    expect(allowed("fetch_page", { url: "https://github.com/someone_else" })).toBe(false);
    expect(allowed("fetch_page", { url: "https://gitlab.com/sample_dev" })).toBe(false);
    expect(allowed("fetch_page", { url: "https://github.com/sample_dev?tab=followers" })).toBe(false);
  });

  it("gives a parent path the depth of the seen URL", () => {
    state.noteUrls(["https://github.com/sample_dev/repo"], 0);
    expect(state.depthOfUrl("https://github.com/sample_dev")).toBe(0);
  });
});

describe("lead refusal reasons", () => {
  it("tells the agent to confirm the page first", () => {
    state.noteUrls(["https://forum.example/t/1"], 0);
    const d = checkToolCall("register_lead", { value: "x", source_url: "https://forum.example/t/1" }, state);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toMatch(/record_finding.*high/);
  });

  it("names the depth limit when that is the cause", () => {
    state.noteUrls(["https://a.example"], 2);
    state.confirmPage("https://a.example");
    const d = checkToolCall("register_lead", { value: "x", source_url: "https://a.example" }, state);
    expect(!d.allow && d.reason).toMatch(/depth/);
  });
});

describe("lead origins", () => {
  it("attributes URLs to the lead whose query found them, and links inherit the page's origin", () => {
    state.noteUrls(["https://github.com/sample_dev"], 0, null);
    state.confirmPage("https://github.com/sample_dev");
    state.addLead("sampleuser", "https://github.com/sample_dev");
    expect(state.leadOfQuery("sample_dev github")).toBeNull();
    expect(state.leadOfQuery("sampleuser gitlab")).toBe("sampleuser");
    expect(state.leadOfQuery("nobody")).toBeUndefined();

    state.noteUrls(["https://gitlab.com/sampleuser"], 1, "sampleuser");
    expect(state.originOfUrl("https://gitlab.com/sampleuser")).toBe("sampleuser");
    expect(state.originOfUrl("https://github.com/sample_dev")).toBeNull();
  });

  it("splits leads into productive and dead by high-confidence findings", () => {
    state.noteUrls(["https://github.com/sample_dev"], 0, null);
    state.confirmPage("https://github.com/sample_dev");
    state.addLead("sampleuser", "https://github.com/sample_dev");
    state.addLead("deadend", "https://github.com/sample_dev");
    state.noteUrls(["https://gitlab.com/sampleuser"], 1, "sampleuser");
    const s = state.leadStats(["https://gitlab.com/sampleuser"]);
    expect(s).toEqual({ registered: 2, productive: 1, dead: 1, maxDepth: 1 });
  });
});

describe("record_inference", () => {
  beforeEach(() => {
    state.recordFinding("high"); // #1
    state.recordFinding("low"); // #2
    state.recordFinding("medium"); // #3
  });

  it("must cite recorded, non-low-confidence findings", () => {
    expect(allowed("record_inference", { attribute: "city", value: "Київ", confidence: "high", based_on: [1, 3] })).toBe(true);
    expect(allowed("record_inference", { attribute: "city", value: "Київ", confidence: "high", based_on: [] })).toBe(false);
    expect(allowed("record_inference", { attribute: "city", value: "Київ", confidence: "high", based_on: [2] })).toBe(false);
    expect(allowed("record_inference", { attribute: "city", value: "Київ", confidence: "high", based_on: [4] })).toBe(false);
  });

  it("refuses with a stable code", () => {
    const d = checkToolCall("record_inference", { attribute: "city", value: "x", confidence: "low", based_on: [9] }, state);
    expect(!d.allow && d.code).toBe("bad_reference");
  });
});
