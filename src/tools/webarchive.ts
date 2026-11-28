/**
 * `web_archive`: what a page of the user looked like in the past — the Wayback Machine's CDX
 * index of snapshots. Deleted content that was once public (old bios, removed contacts, previous
 * handles) is still a finding. The tool returns the snapshot index; the agent then fetch_page's
 * the chosen snapshot URL, so fetching, robots/provenance and audit run through the existing
 * `fetch_page` pipeline (archive.org is allowlisted, not denylisted).
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const params = Type.Object({
  url: Type.String({ description: "A URL of the user (a verified identifier or a lead page) to look up in the archive." }),
  from: Type.Optional(Type.String({ description: "Optional start year, e.g. 2020." })),
  to: Type.Optional(Type.String({ description: "Optional end year, e.g. 2025." })),
});

/** CDX JSON: first row is the header, then rows of [urlkey, timestamp, original, mimetype, statuscode, digest, length]. */
export interface Snapshot {
  timestamp: string;
  url: string;
  status: string;
}

export function parseCdx(rows: unknown, limit = 20): Snapshot[] {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const idx = { ts: 1, orig: 2, status: 4 };
  const out: Snapshot[] = [];
  for (const row of rows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const ts = row[idx.ts];
    const orig = row[idx.orig];
    const status = String(row[idx.status] ?? "");
    if (typeof ts === "string" && typeof orig === "string") out.push({ timestamp: ts, url: orig, status });
    if (out.length >= limit) break;
  }
  return out;
}

export function snapshotUrl(s: { timestamp: string; url: string }): string {
  return `https://web.archive.org/web/${s.timestamp}/${s.url}`;
}

export async function archiveIndex(
  target: string,
  from: string | undefined,
  to: string | undefined,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Snapshot[]> {
  const u = new URL("https://web.archive.org/cdx/search/cdx");
  u.searchParams.set("url", target);
  u.searchParams.set("output", "json");
  u.searchParams.set("filter", "statuscode:200");
  u.searchParams.set("collapse", "timestamp:6"); // one snapshot per month
  if (from) u.searchParams.set("from", from);
  if (to) u.searchParams.set("to", to);
  const res = await fetchImpl(u.toString(), { signal });
  if (!res.ok) throw new Error(`wayback CDX failed: HTTP ${res.status}`);
  return parseCdx(await res.json());
}

export function webArchiveTool(fetchImpl: typeof fetch = fetch): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "web_archive",
    label: "Web archive",
    description:
      "List Wayback Machine snapshots of a URL of the user. Use it on the user's own pages (profiles, sites) to find " +
      "DELETED content: old bios, removed contacts, previous handles. Then fetch_page one or two snapshot URLs " +
      "(different years) and record what used to be public but is gone from the live page.",
    parameters: params,
    execute: async (_id, { url, from, to }, signal) => {
      let target = url.trim();
      if (!/^https?:\/\//i.test(target)) target = `https://${target}`;
      const host = new URL(target).hostname;
      const site = `https://${host}`;
      const snapshots = await archiveIndex(target, from, to, fetchImpl, signal);
      // A page lookup often misses while the site root or a path prefix has captures; fall back.
      const list = snapshots.length
        ? snapshots
        : await archiveIndex(`${host}${new URL(target).pathname.replace(/\/$/, "")}/*`, from, to, fetchImpl, signal).catch(() => [] as Snapshot[]);
      const urls = [site, ...list.slice(0, 5).map(snapshotUrl)];
      if (!list.length) {
        return {
          content: [{ type: "text", text: `Source: web.archive.org CDX\nNo archived snapshots for ${target}.` }],
          details: { urls: [site] },
        };
      }
      const lines = list.slice(0, 15).map((s) => `${s.timestamp} ${s.status} ${s.url}`);
      return {
        content: [
          {
            type: "text",
            text:
              `Source: web.archive.org CDX\n${list.length} snapshots (one per month), oldest last:\n` +
              lines.join("\n") +
              `\n\nOpen a snapshot with fetch_page, e.g. ${snapshotUrl(list[0]!)}`,
          },
        ],
        details: { urls },
      };
    },
  };
}
