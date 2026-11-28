/**
 * `domain_recon`: passive public records for a domain the user controls — the domain of a
 * verified email, or a lead domain. WHOIS/RDAP registration events, DNS (MX / SPF / DMARC / NS),
 * and certificate-transparency subdomains. Reads public records only: no port scans, no
 * brute-forcing, no active probing — that is the "no hacking" line.
 */

import { promises as dnsPromises } from "node:dns";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

const params = Type.Object({
  domain: Type.String({ description: "A domain of the user: the domain of a verified email or a registered lead." }),
});

export interface DnsLookup {
  resolveMx: (d: string) => Promise<{ exchange: string; priority: number }[]>;
  resolveTxt: (d: string) => Promise<string[][]>;
  resolveNs: (d: string) => Promise<string[]>;
}

export function defaultDns(): DnsLookup {
  return {
    resolveMx: (d) => dnsPromises.resolveMx(d),
    resolveTxt: (d) => dnsPromises.resolveTxt(d),
    resolveNs: (d) => dnsPromises.resolveNs(d),
  };
}

interface RdapEvent {
  eventAction?: string;
  eventDate?: string;
}
interface RdapEntity {
  roles?: string[];
  vcardArray?: unknown;
  publicIds?: { identifier?: string }[];
}
interface RdapResponse {
  events?: RdapEvent[];
  nameservers?: { ldhName?: string }[];
  entities?: RdapEntity[];
  status?: string[];
}
interface CrtEntry {
  name_value?: string;
  issuer_name?: string;
  not_before?: string;
}

export interface DomainRecon {
  registration: string | null;
  registrar: string | null;
  nameservers: string[];
  statuses: string[];
  mx: string[];
  spf: string | null;
  dmarc: string | null;
  txt: string[];
  ns: string[];
  subdomains: string[];
}

function vcardName(entity: RdapEntity): string | null {
  const arr = entity.vcardArray;
  if (!Array.isArray(arr) || arr.length < 2 || !Array.isArray(arr[1])) return null;
  for (const field of arr[1] as unknown[]) {
    if (Array.isArray(field) && field[0] === "fn" && typeof field[3] === "string") return field[3];
  }
  return null;
}

export async function reconDomain(
  domain: string,
  fetchImpl: typeof fetch = fetch,
  dns: DnsLookup = defaultDns(),
  signal?: AbortSignal,
): Promise<DomainRecon> {
  const d = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!DOMAIN.test(d)) throw new Error(`not a valid domain: ${domain}`);

  const out: DomainRecon = {
    registration: null,
    registrar: null,
    nameservers: [],
    statuses: [],
    mx: [],
    spf: null,
    dmarc: null,
    txt: [],
    ns: [],
    subdomains: [],
  };

  const safe = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch {
      /* each source is optional; partial recon is fine */
    }
  };

  await safe("rdap", async () => {
    const res = await fetchImpl(`https://rdap.org/domain/${encodeURIComponent(d)}`, { redirect: "follow", signal });
    if (!res.ok) return;
    const rdap = (await res.json()) as RdapResponse;
    out.registration = rdap.events?.find((e) => e.eventAction === "registration")?.eventDate ?? null;
    out.nameservers = (rdap.nameservers ?? []).map((n) => n.ldhName ?? "").filter(Boolean);
    out.statuses = rdap.status ?? [];
    const registrar = rdap.entities?.find((e) => e.roles?.includes("registrar"));
    if (registrar) out.registrar = vcardName(registrar) ?? registrar.publicIds?.[0]?.identifier ?? null;
  });

  await safe("dns", async () => {
    const [mx, txt, ns] = await Promise.all([dns.resolveMx(d), dns.resolveTxt(d), dns.resolveNs(d)]);
    out.mx = mx.map((r) => `${r.exchange} (${r.priority})`).sort();
    out.ns = [...ns].sort();
    for (const recs of txt) {
      const v = recs.join("");
      out.txt.push(v);
      if (v.toLowerCase().startsWith("v=spf1")) out.spf = v;
    }
    await safe("dmarc", async () => {
      const dmarc = await dns.resolveTxt(`_dmarc.${d}`);
      for (const recs of dmarc) {
        const v = recs.join("");
        if (v.toLowerCase().startsWith("v=dmarc1")) out.dmarc = v;
      }
    });
  });

  await safe("crtsh", async () => {
    const res = await fetchImpl(`https://crt.sh/?q=${encodeURIComponent(d)}&output=json`, { signal });
    if (!res.ok || !res.headers.get("content-type")?.includes("json")) return;
    const entries = (await res.json()) as CrtEntry[];
    const names = new Set<string>();
    for (const e of entries) {
      for (const n of (e.name_value ?? "").split("\n")) {
        const host = n.trim().toLowerCase().replace(/^\*\./, "");
        if (host === d || host.endsWith(`.${d}`)) names.add(host);
      }
    }
    out.subdomains = [...names].sort().slice(0, 30);
  });

  return out;
}

function describe(r: DomainRecon, domain: string): string {
  const lines: string[] = [];
  if (r.registration) lines.push(`Registered: ${r.registration}${r.registrar ? ` via ${r.registrar}` : ""}`);
  if (r.statuses.length) lines.push(`Status: ${r.statuses.join(", ")}`);
  if (r.mx.length) lines.push(`Mail (MX): ${r.mx.join(", ")}`);
  if (r.spf) lines.push(`SPF: ${r.spf}`);
  if (r.dmarc) lines.push(`DMARC: ${r.dmarc}`);
  if (r.ns.length) lines.push(`NS: ${r.ns.join(", ")}`);
  if (r.nameservers.length && r.nameservers.join() !== r.ns.join()) lines.push(`NS (RDAP): ${r.nameservers.join(", ")}`);
  if (r.subdomains.length) lines.push(`Subdomains (certificate transparency): ${r.subdomains.join(", ")}`);
  // Interesting-but-not-secret records (e.g. ENS1 TXT) are shown verbatim: the user should know
  // they are public.
  const extra = r.txt.filter((t) => !t.toLowerCase().startsWith("v=spf1") && !t.startsWith("apple-domain="));
  if (extra.length) lines.push(`Other TXT records (public): ${extra.join(" | ")}`);
  if (lines.length === 0) lines.push("No public records found for this domain.");
  return `Source: https://rdap.org/domain/${domain}, https://crt.sh/?q=${domain}\n${lines.join("\n")}`;
}

export function domainReconTool(
  fetchImpl: typeof fetch = fetch,
  dns: DnsLookup = defaultDns(),
): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "domain_recon",
    label: "Domain recon",
    description:
      "Passive public records for a domain of the user (from a verified email or a lead): WHOIS/RDAP registration, " +
      "MX / SPF / DMARC / NS DNS records, certificate-transparency subdomains. Reads records only — no scanning. " +
      "Record what each record reveals (mail provider, registrar, exposed subdomains, public TXT records).",
    parameters: params,
    execute: async (_id, { domain }, signal) => {
      const d = domain.trim().toLowerCase();
      const r = await reconDomain(d, fetchImpl, dns, signal);
      return {
        content: [{ type: "text", text: describe(r, d) }],
        details: { urls: [`https://${d}`, `https://rdap.org/domain/${d}`, `https://crt.sh/?q=${d}`] },
      };
    },
  };
}
