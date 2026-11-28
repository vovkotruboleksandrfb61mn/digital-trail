import { describe, expect, it } from "vitest";
import { parseCdx, snapshotUrl, webArchiveTool } from "../src/tools/webarchive.js";

const CDX = [
  ["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"],
  ["com,sampledev)/", "20250714134926", "http://sampledev.com/", "text/html", "200", "AAA", "292"],
  ["com,sampledev)/", "20260117124617", "https://sampledev.com/", "text/html", "200", "BBB", "300"],
];

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.includes("sampledev.com") && !u.includes("%2F*")) return json(CDX);
  if (u.includes("url=") && u.includes("from=2020")) return json([CDX[0], CDX[1]]);
  return json([]);
}) as unknown as typeof fetch;

describe("parseCdx", () => {
  it("skips the header row and caps the list", () => {
    const rows = [CDX[0], ...Array.from({ length: 30 }, (_, i) => ["k", `2025010${i % 10}000000`, `http://s.com/${i}`, "text/html", "200", "d", "1"])];
    expect(parseCdx(rows)).toHaveLength(20);
    expect(parseCdx(rows)[0]!.timestamp).toBe("20250100000000");
  });

  it("returns nothing for an empty index", () => {
    expect(parseCdx([])).toEqual([]);
    expect(parseCdx([CDX[0]])).toEqual([]);
  });
});

describe("webArchiveTool", () => {
  it("lists snapshots as fetch_page-able archive URLs", async () => {
    const tool = webArchiveTool(fakeFetch);
    const r = await tool.execute("t" as never, { url: "sampledev.com", from: "2020" }, undefined as never);
    expect(r.details.urls[0]).toBe("https://sampledev.com");
    expect(r.details.urls).toContain(snapshotUrl({ timestamp: "20250714134926", url: "http://sampledev.com/" }));
    expect(r.content.map((c) => (c as { text?: string }).text).join("")).toContain("20260117124617");
  });

  it("falls back to a path-prefix query when the exact page has no captures", async () => {
    const strict = (async (url: string) =>
      String(url).includes("%2F") || String(url).includes("/*") ? json(CDX) : json([])) as unknown as typeof fetch;
    const tool = webArchiveTool(strict);
    const r = await tool.execute("t" as never, { url: "https://github.com/sample_dev" }, undefined as never);
    expect(r.content.map((c) => (c as { text?: string }).text).join("")).toContain("snapshots");
  });

  it("reports a clean no-snapshots result", async () => {
    const empty = (async () => json([])) as unknown as typeof fetch;
    const tool = webArchiveTool(empty);
    const r = await tool.execute("t" as never, { url: "neverarchived.example" }, undefined as never);
    expect(r.content.map((c) => (c as { text?: string }).text).join("")).toContain("No archived snapshots");
  });
});
