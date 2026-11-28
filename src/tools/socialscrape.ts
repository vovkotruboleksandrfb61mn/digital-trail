/**
 * `social_scrape`: the PUBLIC profile of a verified username or lead, logged-out, one polite
 * request per platform. Profile metadata only (display name, bio, external links, public
 * counters). No login, no cookies, no interaction that notifies the subject; a login wall is
 * reported as "closed profile" — itself a privacy-relevant finding. Bios are passed to the model
 * with third-party mentions redacted by the harness (gates.redactThirdParties).
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export const SOCIAL_PLATFORMS = ["telegram", "instagram", "tiktok", "facebook"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

const PLATFORM_UNION = Type.Union([
  Type.Literal("telegram"),
  Type.Literal("instagram"),
  Type.Literal("tiktok"),
  Type.Literal("facebook"),
]);

const params = Type.Object({
  platform: PLATFORM_UNION,
  username: Type.String({ description: "A verified username of the user or a registered lead." }),
});

export interface SocialProfile {
  available: boolean;
  reason?: string;
  displayName?: string | null;
  handle?: string | null;
  bio?: string | null;
  extra?: string | null;
  sourceUrl: string;
  urls: string[];
}

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function metaTag(html: string, prop: string): string | null {
  const m =
    html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]*content=["']([^"']*)["']`, "i")) ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*property=["']${prop}["']`, "i"));
  if (!m?.[1]) return null;
  return m[1]
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .trim() || null;
}

/** The platform's page for the profile, fetched logged-out. Returns null when not public. */
export function parseProfile(platform: SocialPlatform, html: string, sourceUrl: string): SocialProfile {
  const ogTitle = metaTag(html, "og:title");
  const ogDescription = metaTag(html, "og:description");
  const urls = [sourceUrl, ...matchLinks(html, sourceUrl)];

  if (platform === "telegram") {
    const title = html.match(/tgme_page_title[^>]*>\s*<span[^>]*>([^<]+)<\/span>/)?.[1]?.trim();
    const handle = html.match(/tgme_page_extra[^>]*>\s*@?([A-Za-z0-9_]+)/)?.[1] ?? null;
    if (!title) return { available: false, reason: "no public Telegram profile page (not found)", sourceUrl, urls: [sourceUrl] };
    const bio = ogDescription && !ogDescription.startsWith("You can contact @") ? ogDescription : null;
    return { available: true, displayName: title, handle, bio, sourceUrl, urls };
  }

  // Login walls: the platform answers with a page whose title/description is the login form.
  const loginWall = /log ?in|sign ?up|instagram|facebook.*log ?in/i.test(ogTitle ?? "") && !ogTitle?.includes("(");
  if (loginWall) {
    return { available: false, reason: "closed profile — only visible logged in (this is itself privacy-protective)", sourceUrl, urls: [sourceUrl] };
  }

  if (!ogTitle && !ogDescription) {
    return { available: false, reason: "no public profile metadata returned (page may require login)", sourceUrl, urls: [sourceUrl] };
  }
  return { available: true, displayName: ogTitle, bio: ogDescription, sourceUrl, urls };
}

const CHROME = /(^|\.)telegram\.org|(^|\.)facebook\.com|(^|\.)instagram\.com|(^|\.)tiktok\.com|(^|\.)tiktokv\.com/i;

function matchLinks(html: string, sourceUrl: string): string[] {
  const base = new URL(sourceUrl);
  return [...html.matchAll(/(?:href|content)="(https?:\/\/[^"]+)"/g)]
    .map((m) => m[1]!)
    .filter((u) => {
      try {
        const h = new URL(u!).hostname;
        return !h.endsWith(base.hostname.split(".").slice(-2).join(".")) && !CHROME.test(h);
      } catch {
        return false;
      }
    })
    .filter((u, i, a) => a.indexOf(u) === i)
    .slice(0, 10);
}

export function profileUrl(platform: SocialPlatform, username: string): string {
  switch (platform) {
    case "telegram":
      return `https://t.me/${username}`;
    case "instagram":
      return `https://www.instagram.com/${username}/`;
    case "tiktok":
      return `https://www.tiktok.com/@${username}`;
    case "facebook":
      return `https://www.facebook.com/${username}`;
  }
}

export async function fetchSocialProfile(
  platform: SocialPlatform,
  username: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<SocialProfile> {
  if (!USERNAME.test(username)) throw new Error(`invalid username: ${username}`);
  const sourceUrl = profileUrl(platform, username);
  let res: Response;
  try {
    res = await fetchImpl(sourceUrl, { headers: { "user-agent": UA }, redirect: "follow", signal });
  } catch {
    return { available: false, reason: "platform unreachable", sourceUrl, urls: [sourceUrl] };
  }
  if (res.status === 404) {
    return { available: false, reason: "profile does not exist (HTTP 404)", sourceUrl, urls: [sourceUrl] };
  }
  if (!res.ok) {
    return { available: false, reason: `platform answered HTTP ${res.status}`, sourceUrl, urls: [sourceUrl] };
  }
  return parseProfile(platform, await res.text(), sourceUrl);
}

export function describeProfile(p: SocialProfile): string {
  if (!p.available) return `Source: ${p.sourceUrl}\nNot publicly readable: ${p.reason}. Record this as a finding — a closed profile protects the user.`;
  const lines = [`Source: ${p.sourceUrl}`];
  if (p.displayName) lines.push(`Display name: ${p.displayName}`);
  if (p.handle) lines.push(`Handle: @${p.handle}`);
  if (p.bio) lines.push(`Bio (verbatim): ${p.bio}`);
  if (p.extra) lines.push(`Extra: ${p.extra}`);
  if (p.urls.length > 1) lines.push(`Links on the page (leads): ${p.urls.slice(1).join(", ")}`);
  if (lines.length === 1) lines.push("Profile page exists but exposes no metadata without login.");
  return lines.join("\n");
}

export function socialScrapeTool(
  fetchImpl: typeof fetch = fetch,
  redact: (text: string) => string = (t) => t,
): AgentTool<typeof params, { urls: string[] }> {
  return {
    name: "social_scrape",
    label: "Social profile",
    description:
      "Fetch the PUBLIC profile page of a verified username or lead on Telegram / Instagram / TikTok / Facebook, " +
      "logged-out: display name, bio, external links. One polite request, no login. A closed profile is also a finding.",
    parameters: params,
    execute: async (_id, { platform, username }, signal) => {
      const p = await fetchSocialProfile(platform, username, fetchImpl, signal);
      return {
        content: [{ type: "text", text: redact(describeProfile(p)) }],
        details: { urls: p.urls },
      };
    },
  };
}
