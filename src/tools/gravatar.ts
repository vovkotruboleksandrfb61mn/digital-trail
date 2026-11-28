/**
 * `gravatar`: the Gravatar profile a verified email's hash resolves to. Avatar reuse is one of
 * the cheapest cross-site pivots: the profile page shows display name, bio and verified links,
 * and the avatar itself is reused across sites. Only a verified email is hashed — the tool never
 * probes arbitrary emails (the gate enforces it too).
 */

import { createHash } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { htmlToText } from "./fetchpage.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const params = Type.Object({
  email: Type.String({ description: "A verified email of the user." }),
});

export interface GravatarProfile {
  hash: string;
  displayName: string | null;
  description: string | null;
  urls: string[];
}

function meta(html: string, prop: string): string | null {
  const m = html.match(new RegExp(`<meta[^>]+property=["']og:${prop}["'][^>]+content=["']([^"']*)["']`, "i"));
  const v = m?.[1];
  if (v) return decodeEntities(v).trim() || null;
  const m2 = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:${prop}["']`, "i"));
  const v2 = m2?.[1];
  return v2 ? decodeEntities(v2).trim() || null : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string | undefined) => String.fromCodePoint(Number(n ?? 0)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string | undefined) => String.fromCodePoint(parseInt(n ?? "0", 16)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'");
}

export function parseGravatarPage(html: string): GravatarProfile {
  const title = meta(html, "title");
  const displayName = title ? title.replace(/\s*\|\s*Gravatar\s*$/i, "").trim() || null : null;
  const description = meta(html, "description");
  const descriptionClean = description && !/^.*'s Gravatar Profile$/i.test(description.trim()) ? description : null;
  // External links on the profile page (verified links), excluding gravatar's own chrome.
  const urls = [...html.matchAll(/href="(https?:\/\/[^"]+)"/g)]
    .map((m) => m[1])
    .filter((u): u is string => typeof u === "string")
    .filter((u) => !/(https?:)?\/\/(www\.)?(gravatar\.com|wordpress\.com|automattic\.com|microformats\.org)|(^|\.)gravatar\.com/i.test(u))
    .filter((u, i, a) => a.indexOf(u) === i);
  return { hash: "", displayName, description: descriptionClean, urls };
}

export function gravatarTool(fetchImpl: typeof fetch = fetch): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "gravatar",
    label: "Gravatar profile",
    description:
      "Resolve a verified email's Gravatar profile: display name, bio and verified links — leads for cross-site " +
      "account linking (avatar reuse). The email itself is never published in the finding; describe the profile.",
    parameters: params,
    execute: async (_id, { email }, signal) => {
      const e = email.trim().toLowerCase();
      if (!EMAIL.test(e)) throw new Error(`not a valid email: ${email}`);
      const hash = createHash("md5").update(e).digest("hex");
      const pageUrl = `https://gravatar.com/${hash}`;
      const res = await fetchImpl(pageUrl, { redirect: "follow", signal });
      if (!res.ok) {
        return {
          content: [{ type: "text", text: `No Gravatar profile for this email (HTTP ${res.status}).` }],
          details: { urls: [pageUrl] },
        };
      }
      const html = await res.text();
      const p = parseGravatarPage(html);
      const profile: GravatarProfile = { ...p, hash };
      const lines = [`Source: ${pageUrl}`];
      if (profile.displayName) lines.push(`Display name: ${profile.displayName}`);
      if (profile.description) lines.push(`Bio: ${profile.description}`);
      if (profile.urls.length) lines.push(`Verified links (register as leads): ${profile.urls.join(", ")}`);
      if (lines.length === 1) lines.push("A Gravatar avatar exists, but the profile page is empty — the avatar itself may be reused on other sites.");
      return {
        content: [{ type: "text", text: lines.join("\n") + `\n\nPage text:\n${htmlToText(html, pageUrl).text.slice(0, 1500)}` }],
        details: { urls: [pageUrl, ...profile.urls] },
      };
    },
  };
}
