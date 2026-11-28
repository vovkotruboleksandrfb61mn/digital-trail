import { describe, expect, it } from "vitest";
import { collectCommitEmails } from "../src/tools/commitemails.js";

const repos = [{ full_name: "sample-dev/dapp", fork: false }];
const commits = [
  { sha: "abc123", html_url: "https://github.com/sample-dev/dapp/commit/abc123", author: { login: "sample-dev" }, commit: { author: { name: "Sam", email: "sampleuser@icloud.com" } } },
  // A commit by someone else in the same repo: must be ignored (author login differs).
  { sha: "def456", html_url: "https://github.com/sample-dev/dapp/commit/def456", author: { login: "colleague" }, commit: { author: { name: "Someone Else", email: "other@person.com" } } },
];

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.includes("/users/sample-dev/repos")) return json(repos);
  if (u.includes("/repos/sample-dev/dapp/commits")) return json(commits);
  if (u.includes("/users/sample-dev/events/public")) return json([]);
  return new Response("[]", { status: 404 });
}) as unknown as typeof fetch;

describe("collectCommitEmails", () => {
  it("returns only emails from commits the queried account itself authored", async () => {
    const found = await collectCommitEmails("sample-dev", fakeFetch);
    const emails = found.map((f) => f.email);
    expect(emails).toContain("sampleuser@icloud.com");
    expect(emails).not.toContain("other@person.com");
    expect(found.find((f) => f.email === "sampleuser@icloud.com")?.url).toBe("https://github.com/sample-dev/dapp/commit/abc123");
  });

  it("returns nothing when the private-email setting hides author addresses", async () => {
    const empty = (async () => new Response("[]", { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    expect(await collectCommitEmails("sample-dev", empty)).toEqual([]);
  });

  it("rejects an invalid username", async () => {
    await expect(collectCommitEmails("../evil", fakeFetch)).rejects.toThrow();
  });
});
