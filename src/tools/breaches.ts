/**
 * `breaches`: which public breach corpora contain a verified email. Metadata only — breach
 * names, never leaked contents (records, passwords, hashes). The denylist blocks dump sites;
 * this tool talks only to the XposedOrNot API, which reports exposure, not data.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const params = Type.Object({
  email: Type.String({ description: "A verified email of the user." }),
});

/** api.xposedornot.com returns { status, email, breaches: [[name, name, …]] }. */
interface XonResponse {
  status?: string;
  email?: string;
  breaches?: unknown;
}

export function breachNames(b: unknown): string[] {
  const list = Array.isArray(b) ? b : [];
  const flat = list.length === 1 && Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
  return flat.filter((x): x is string => typeof x === "string" && x.length > 0);
}

export function breachesTool(fetchImpl: typeof fetch = fetch): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "breaches",
    label: "Breach exposure",
    description:
      "Check which public breach corpora contain the user's verified email. Metadata only (breach names, no year): " +
      "NEVER fetch, quote or record leaked contents, passwords or records — that is out of bounds. " +
      "Record one finding per notable breach: «email appears in breach X».",
    parameters: params,
    execute: async (_id, { email }, signal) => {
      const e = email.trim().toLowerCase();
      if (!EMAIL.test(e)) throw new Error(`not a valid email: ${email}`);
      const res = await fetchImpl(`https://api.xposedornot.com/v1/check-email/${encodeURIComponent(e)}`, { signal });
      if (!res.ok) throw new Error(`xposedornot failed: HTTP ${res.status}`);
      const body = (await res.json()) as XonResponse;
      const names = breachNames(body.breaches);
      const source = `https://api.xposedornot.com/v1/check-email/${encodeURIComponent(e)}`;
      const text = names.length
        ? `Email appears in ${names.length} public breaches (metadata only, no contents): ${names.join(", ")}.`
        : `No public breach corpus contains this email.`;
      return { content: [{ type: "text", text: `Source: ${source}\n${text}` }], details: { urls: [source] } };
    },
  };
}
