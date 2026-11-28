import { describe, expect, it } from "vitest";
import { gravatarTool, parseGravatarPage } from "../src/tools/gravatar.js";
import { createHash } from "node:crypto";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

const PROFILE_HTML = `<html><head>
<meta property="og:title" content="Sample Dev | Gravatar">
<meta property="og:description" content="Blockchain developer from Kyiv">
</head><body>
<a href="https://github.com/sample-dev">github</a>
<a href="https://gravatar.com/profile">gravatar</a>
<a href="https://personal.example.com/">site</a>
</body></html>`;

const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.startsWith("https://gravatar.com/")) {
    if (u.endsWith(createHash("md5").update("has-profile@example.com").digest("hex")))
      return new Response(PROFILE_HTML, { headers: { "content-type": "text/html" } });
    if (u.endsWith(createHash("md5").update("empty@example.com").digest("hex")))
      return new Response("<html><head><title>Anon | Gravatar</title><meta property=\"og:description\" content=\"Anon's Gravatar Profile\"></head><body></body></html>");
    return new Response("not found", { status: 404 });
  }
  return json({});
}) as unknown as typeof fetch;

describe("gravatarTool", () => {
  it("hashes the lowercased verified email and resolves the profile page", async () => {
    const tool = gravatarTool(fakeFetch);
    const r = await tool.execute("t1" as never, { email: "Has-Profile@Example.COM" }, undefined as never);
    const url = r.details.urls[0];
    expect(url).toBe(`https://gravatar.com/${createHash("md5").update("has-profile@example.com").digest("hex")}`);
    const text = r.content.map((c) => (c as { text?: string }).text ?? "").join("");
    expect(text).toContain("Sample Dev");
    expect(text).toContain("Blockchain developer from Kyiv");
  });

  it("collects external links as leads and skips gravatar's own chrome", async () => {
    const p = parseGravatarPage(PROFILE_HTML);
    expect(p.displayName).toBe("Sample Dev");
    expect(p.description).toBe("Blockchain developer from Kyiv");
    expect(p.urls).toContain("https://github.com/sample-dev");
    expect(p.urls).toContain("https://personal.example.com/");
    expect(p.urls.every((u) => !u.includes("gravatar.com"))).toBe(true);
  });

  it("treats an empty profile as an avatar-reuse hint, not an error", async () => {
    const tool = gravatarTool(fakeFetch);
    const r = await tool.execute("t1" as never, { email: "empty@example.com" }, undefined as never);
    const text = r.content.map((c) => (c as { text?: string }).text ?? "").join("");
    expect(text).toMatch(/avatar/i);
    expect(text).not.toContain("Anon's Gravatar Profile");
  });

  it("handles a missing profile", async () => {
    const tool = gravatarTool(fakeFetch);
    const r = await tool.execute("t1" as never, { email: "missing@example.com" }, undefined as never);
    expect(r.content.map((c) => (c as { text?: string }).text ?? "").join("")).toContain("No Gravatar profile");
  });

  it("rejects an invalid email", async () => {
    const tool = gravatarTool(fakeFetch);
    await expect(tool.execute("t1" as never, { email: "junk" }, undefined as never)).rejects.toThrow();
  });
});
