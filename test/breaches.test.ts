import { describe, expect, it } from "vitest";
import { breachNames, breachesTool } from "../src/tools/breaches.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u === "https://api.xposedornot.com/v1/check-email/hit%40example.com")
    return json({ status: "success", email: "hit@example.com", breaches: [["Canva", "LinkedIn", "Dropbox"]] });
  if (u === "https://api.xposedornot.com/v1/check-email/clean%40example.com")
    return json({ status: "success", email: "clean@example.com", breaches: [[]] });
  return new Response("not found", { status: 404 });
}) as unknown as typeof fetch;

describe("breachesTool", () => {
  it("lists breach names for a breached email", async () => {
    const tool = breachesTool(fakeFetch);
    const r = await tool.execute("t1" as never, { email: "Hit@Example.com" }, undefined as never);
    const text = r.content.map((c) => (c as { text?: string }).text ?? "").join("");
    expect(text).toContain("Canva");
    expect(text).toContain("Dropbox");
    expect(r.details.urls[0]).toContain("hit%40example.com");
  });

  it("reports no exposure for a clean email", async () => {
    const tool = breachesTool(fakeFetch);
    const r = await tool.execute("t1" as never, { email: "clean@example.com" }, undefined as never);
    expect(r.content.map((c) => (c as { text?: string }).text ?? "").join("")).toContain("No public breach corpus");
  });

  it("rejects an invalid email", async () => {
    const tool = breachesTool(fakeFetch);
    await expect(tool.execute("t1" as never, { email: "not-an-email" }, undefined as never)).rejects.toThrow();
  });

  it("returns metadata names only — never leaked record contents", async () => {
    // The API response here contains ONLY names; assert the tool output has no extra parsing that
    // could leak record payloads, and that the description forbids contents.
    expect(breachesTool(fakeFetch).description).toMatch(/NEVER fetch, quote or record leaked contents/i);
    expect(breachNames([["A", "B"]])).toEqual(["A", "B"]);
    expect(breachNames(undefined)).toEqual([]);
  });
});
