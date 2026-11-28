import { describe, expect, it } from "vitest";
import { onchainProfileTool } from "../src/tools/onchain.js";

const profile = [
  {
    platform: "ens",
    identity: "sample.eth",
    address: "0x1111111111111111111111111111111111111111",
    displayName: "sample.eth",
    description: null,
    location: "Kyiv",
    email: null,
    links: {
      github: { link: "https://github.com/sample-dev", handle: "sample-dev" },
      twitter: { link: "https://x.com/sample_dev_", handle: "sample_dev_" },
    },
  },
  {
    platform: "farcaster",
    identity: "sample.eth",
    address: "0x2222222222222222222222222222222222222222",
    displayName: "Sam",
    links: { farcaster: { link: "https://warpcast.com/sample.eth", handle: "sample.eth" } },
  },
];

function fetchReturning(status: number, body: unknown) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** URL-aware mock: web3.bio gets `web3Body`, Blockscout gets `chainBody`. */
function fetchRouted(web3Body: unknown, chainBody: unknown) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    const isChain = String(url).includes("eth.blockscout.com");
    return new Response(JSON.stringify(isChain ? chainBody : web3Body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("onchain_profile", () => {
  it("lists the identities linked to an ENS name, with their URLs and wallet addresses", async () => {
    const { impl, calls } = fetchReturning(200, profile);
    const res = await onchainProfileTool(impl).execute("1", { identity: "sample.eth" });
    expect(calls[0]).toBe("https://api.web3.bio/profile/sample.eth");
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("");
    expect(text).toContain("github: sample-dev");
    expect(text).toContain("Kyiv");
    expect(res.details.urls).toEqual([
      "https://web3.bio/sample.eth",
      "https://github.com/sample-dev",
      "https://x.com/sample_dev_",
      "https://warpcast.com/sample.eth",
    ]);
    expect(res.details.addresses).toEqual([
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
    ]);
  });

  it("reports when there is no public profile", async () => {
    const { impl } = fetchReturning(404, { error: "not found" });
    const res = await onchainProfileTool(impl).execute("1", { identity: "nobody.eth" });
    expect(res.details.urls).toEqual([]);
    expect(res.content.map((c) => ("text" in c ? c.text : "")).join("")).toMatch(/no public/i);
  });

  it("refuses identities that are neither ENS names nor addresses", async () => {
    const { impl } = fetchReturning(200, profile);
    await expect(onchainProfileTool(impl).execute("1", { identity: "../admin" })).rejects.toThrow();
  });

  it("adds public chain attribution (ENS name, labels) for a wallet address", async () => {
    const { impl, calls } = fetchRouted(profile, {
      ens_domain_name: "sample.eth",
      name: null,
      metadata: { tags: ["grantee"] },
      is_contract: false,
      is_verified: true,
    });
    const res = await onchainProfileTool(impl).execute("1", {
      identity: "0x1111111111111111111111111111111111111111",
    });
    expect(calls.some((c) => c.startsWith("https://eth.blockscout.com/api/v2/addresses/0x1111"))).toBe(true);
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("");
    expect(text).toContain("Chain attribution");
    expect(text).toContain("ENS: sample.eth");
    expect(text).toContain("EOA (personal wallet)");
    // Identity links still reported.
    expect(text).toContain("github: sample-dev");
    // No balance or wealth data ever reaches the report.
    expect(text).not.toMatch(/balance|coin_balance|exchange_rate/i);
  });

  it("degrades gracefully when Blockscout is unreachable", async () => {
    const impl = (async (url: string) => {
      if (String(url).includes("eth.blockscout.com")) throw new Error("network down");
      return new Response(JSON.stringify(profile), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const res = await onchainProfileTool(impl).execute("1", {
      identity: "0x1111111111111111111111111111111111111111",
    });
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("");
    expect(text).toContain("github: sample-dev");
    expect(text).not.toContain("Chain attribution");
  });
});
