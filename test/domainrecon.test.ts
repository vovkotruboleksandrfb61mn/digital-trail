import { describe, expect, it } from "vitest";
import { reconDomain, type DnsLookup } from "../src/tools/domainrecon.js";

const RDAP = {
  events: [{ eventAction: "registration", eventDate: "2023-10-11T15:07:37Z" }],
  nameservers: [{ ldhName: "ns13.domaincontrol.com" }],
  status: ["client transfer prohibited"],
  entities: [
    { roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "NameCheap Inc."]]] },
  ],
};

const CRT = [
  { name_value: "sampledev.com\n*.sampledev.com" },
  { name_value: "staging.sampledev.com" },
  { name_value: "sampledev.com" },
  { name_value: "unrelated.example.com" },
];

const dns: DnsLookup = {
  resolveMx: async (d) => (d === "sampledev.com" ? [{ exchange: "mx01.mail.icloud.com", priority: 10 }] : []),
  resolveTxt: async (d) =>
    d === "sampledev.com"
      ? [["v=spf1 include:icloud.com ~all"], ["ENS1 0x238A8F792dFA6033814B18618aD4100654aeef01 0x4Fe8"]]
      : [],
  resolveNs: async (d) => (d === "sampledev.com" ? ["ns14.domaincontrol.com", "ns13.domaincontrol.com"] : []),
};

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.startsWith("https://rdap.org/domain/sampledev.com")) return json(RDAP);
  if (u.startsWith("https://crt.sh/?q=sampledev.com")) return json(CRT);
  if (u.startsWith("https://crt.sh/?q=empty")) return json([]);
  return new Response("nope", { status: 404 });
}) as unknown as typeof fetch;

describe("reconDomain", () => {
  it("collects registration, registrar, mail provider, SPF and subdomains", async () => {
    const r = await reconDomain("SampleDev.com", fakeFetch, dns);
    expect(r.registration).toBe("2023-10-11T15:07:37Z");
    expect(r.registrar).toBe("NameCheap Inc.");
    expect(r.mx).toEqual(["mx01.mail.icloud.com (10)"]);
    expect(r.spf).toBe("v=spf1 include:icloud.com ~all");
    expect(r.dmarc).toBeNull();
    expect(r.ns).toEqual(["ns13.domaincontrol.com", "ns14.domaincontrol.com"]);
    expect(r.subdomains).toContain("staging.sampledev.com");
    expect(r.subdomains).toContain("sampledev.com");
    expect(r.subdomains.every((s) => s.endsWith("sampledev.com"))).toBe(true);
    // Wildcards are stripped
    expect(r.subdomains.every((s) => !s.startsWith("*."))).toBe(true);
  });

  it("keeps public non-SPF TXT records (e.g. ENS1) — they are findings too", async () => {
    const r = await reconDomain("sampledev.com", fakeFetch, dns);
    expect(r.txt.some((t) => t.startsWith("ENS1"))).toBe(true);
  });

  it("tolerates dead sources: partial recon instead of an error", async () => {
    const r = await reconDomain("empty.com", fakeFetch, { resolveMx: async () => [], resolveTxt: async () => [], resolveNs: async () => [] });
    expect(r.registration).toBeNull();
    expect(r.mx).toEqual([]);
  });

  it("rejects an invalid domain", async () => {
    await expect(reconDomain("not a domain", fakeFetch, dns)).rejects.toThrow();
  });
});
