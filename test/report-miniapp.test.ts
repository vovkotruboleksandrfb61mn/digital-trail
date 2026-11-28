import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { verifyInitData } from "../src/bot/initdata.js";
import { renderMarkdown } from "../src/bot/markdown.js";
import { REPORT_TTL_MS, ReportStore } from "../src/bot/reports.js";
import { createReportServer } from "../src/bot/webapp.js";
import type { Finding, Inference } from "../src/tools/findings.js";

const TOKEN = "123456:TEST-token";
const NOW = 1_800_000_000_000;

/** initData exactly as Telegram signs it (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). */
function sign(fields: Record<string, string>, token = TOKEN): string {
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(dcs).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const initFor = (userId: number, authDate = NOW / 1000, token = TOKEN) =>
  sign({ auth_date: String(Math.floor(authDate)), query_id: "AAE", user: JSON.stringify({ id: userId, first_name: "Тест" }) }, token);

const finding = (over: Partial<Finding> = {}): Finding => ({
  claim: "Профіль GitHub",
  category: "account",
  source_url: "https://github.com/example",
  evidence: "bio",
  confidence: "high",
  recorded_at: "2026-10-10T00:00:00Z",
  ...over,
});

const inference: Inference = { attribute: "city", value: "Київ", confidence: "medium", based_on: [1, 2] };

describe("verifyInitData", () => {
  it("accepts data signed with the bot token and returns the user id", () => {
    expect(verifyInitData(initFor(42), TOKEN, NOW)).toEqual({ userId: 42 });
  });

  it("rejects tampered data", () => {
    const tampered = initFor(42).replace(encodeURIComponent('"id":42'), encodeURIComponent('"id":43'));
    expect(tampered).not.toBe(initFor(42));
    expect(verifyInitData(tampered, TOKEN, NOW)).toBeNull();
  });

  it("rejects data signed with another bot's token", () => {
    expect(verifyInitData(initFor(42, NOW / 1000, "999:other"), TOKEN, NOW)).toBeNull();
  });

  it("rejects auth_date older than one hour", () => {
    expect(verifyInitData(initFor(42, NOW / 1000 - 3601), TOKEN, NOW)).toBeNull();
    expect(verifyInitData(initFor(42, NOW / 1000 - 3500), TOKEN, NOW)).toEqual({ userId: 42 });
  });

  it("rejects missing hash, garbage and a malformed user", () => {
    expect(verifyInitData("", TOKEN, NOW)).toBeNull();
    expect(verifyInitData("auth_date=1&user=x", TOKEN, NOW)).toBeNull();
    expect(verifyInitData(sign({ auth_date: String(NOW / 1000), user: "not json" }), TOKEN, NOW)).toBeNull();
    expect(verifyInitData(initFor(42).replace(/hash=[0-9a-f]+/, "hash=zz"), TOKEN, NOW)).toBeNull();
  });
});

describe("renderMarkdown", () => {
  it("renders script tags as text", () => {
    const html = renderMarkdown('<script>alert(1)</script> **<img src=x onerror=alert(1)>**');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<strong>&lt;img src=x onerror=alert(1)&gt;</strong>");
  });

  it("supports headings, bold and lists only", () => {
    const html = renderMarkdown("## Підсумок\nТекст з **жирним**.\n\n- один\n- два\n\n1. перше\n2. друге\n[link](javascript:alert(1))");
    expect(html).toContain("<h3>Підсумок</h3>");
    expect(html).toContain("<strong>жирним</strong>");
    expect(html).toContain("<ul><li>один</li><li>два</li></ul>");
    expect(html).toContain("<ol><li>перше</li><li>друге</li></ol>");
    expect(html).not.toContain("<a");
  });
});

describe("ReportStore", () => {
  it("keeps a report for 72 hours and drops it after", () => {
    let now = NOW;
    const store = new ReportStore(() => now);
    store.set(1, { summary: "s", findings: [finding()], inferences: [] });
    now += REPORT_TTL_MS - 1;
    expect(store.get(1)?.summary).toBe("s");
    now += 2;
    expect(store.get(1)).toBeUndefined();
  });

  it("sweeps expired reports and deletes on request", () => {
    let now = NOW;
    const store = new ReportStore(() => now);
    store.set(1, { summary: "a", findings: [], inferences: [] });
    store.set(2, { summary: "b", findings: [], inferences: [] });
    now += REPORT_TTL_MS + 1;
    store.set(3, { summary: "c", findings: [], inferences: [] });
    expect(store.sweep()).toBe(2);
    expect(store.size).toBe(1);
    expect(store.delete(3)).toBe(true);
    expect(store.delete(3)).toBe(false);
  });

  it("starts with rating and questionnaire state cleared", () => {
    const store = new ReportStore(() => NOW);
    const r = store.set(1, { summary: "", findings: [finding()], inferences: [inference] });
    expect(r).toMatchObject({ rated: false, asked: 0, at: NOW });
    expect(r.notMine.size).toBe(0);
  });
});

describe("report server", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  async function start(store: ReportStore, onDelete?: (userId: number) => boolean) {
    const server = createReportServer({ store, botToken: TOKEN, now: () => NOW, log: () => {}, onDelete });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    close = () => new Promise((r) => server.close(() => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return (path: string, init: RequestInit = {}) => fetch(base + path, init);
  }

  const auth = (userId: number) => ({ "X-Telegram-Init-Data": initFor(userId) });

  it("returns only the caller's own report", async () => {
    const store = new ReportStore(() => NOW);
    store.set(1, { summary: "## Перший\n<b>x</b>", findings: [finding(), finding({ category: "address", confidence: "low" })], inferences: [inference] });
    store.set(2, { summary: "Другий", findings: [], inferences: [] });
    store.get(1)!.notMine.add(1);
    const req = await start(store);

    const res = await req("/api/report", { headers: auth(1) });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.summaryHtml).toContain("<h3>Перший</h3>");
    expect(body.summaryHtml).toContain("&lt;b&gt;");
    expect(body.findings).toHaveLength(2);
    expect(body.findings[0]).toMatchObject({ n: 1, category: "account", confidence: "high", notMine: false });
    expect(body.findings[1]).toMatchObject({ n: 2, notMine: true });
    expect(body.inferences[0]).toMatchObject({ attribute: "city", label: "місто", value: "Київ", based_on: [1, 2] });
    expect(JSON.stringify(body)).not.toContain("Другий");

    const other = await (await req("/api/report", { headers: auth(2) })).json();
    expect(other.summaryHtml).toContain("Другий");
  });

  it("drops non-http source links", async () => {
    const store = new ReportStore(() => NOW);
    store.set(1, { summary: "", findings: [finding({ source_url: "javascript:alert(1)" })], inferences: [] });
    const req = await start(store);
    const body = await (await req("/api/report", { headers: auth(1) })).json();
    expect(body.findings[0].source_url).toBeNull();
  });

  it("answers 401 without valid initData and 404 when there is no report", async () => {
    const req = await start(new ReportStore(() => NOW));
    expect((await req("/api/report")).status).toBe(401);
    expect((await req("/api/report", { headers: { "X-Telegram-Init-Data": "user=%7B%22id%22%3A1%7D&hash=00" } })).status).toBe(401);
    expect((await req("/api/report", { headers: auth(1) })).status).toBe(404);
    expect((await req("/api/report/delete", { method: "POST" })).status).toBe(401);
  });

  it("deletes the caller's report and nobody else's", async () => {
    const store = new ReportStore(() => NOW);
    store.set(1, { summary: "a", findings: [], inferences: [] });
    store.set(2, { summary: "b", findings: [], inferences: [] });
    const req = await start(store);
    const del = await req("/api/report/delete", { method: "POST", headers: auth(1) });
    expect(del.status).toBe(200);
    expect(store.get(1)).toBeUndefined();
    expect(store.get(2)).toBeDefined();
    expect((await req("/api/report", { headers: auth(1) })).status).toBe(404);
    expect((await req("/api/report/delete", { method: "POST", headers: auth(1) })).status).toBe(404);
  });

  it("also forgets the caller's other personal data on delete", async () => {
    const store = new ReportStore(() => NOW);
    store.set(1, { summary: "a", findings: [], inferences: [] });
    const held = new Set([1, 2]);
    const req = await start(store, (id) => held.delete(id));
    expect((await req("/api/report/delete", { method: "POST", headers: auth(1) })).status).toBe(200);
    expect(store.get(1)).toBeUndefined();
    expect([...held]).toEqual([2]);
    // No report left, but verified contacts were still held: they are deleted too.
    expect((await req("/api/report/delete", { method: "POST", headers: auth(2) })).status).toBe(200);
    expect(held.size).toBe(0);
    expect((await req("/api/report/delete", { method: "POST", headers: auth(2) })).status).toBe(404);
    expect((await req("/api/report/delete", { method: "POST" })).status).toBe(401);
  });

  it("rejects the wrong method on the delete endpoint", async () => {
    const store = new ReportStore(() => NOW);
    store.set(1, { summary: "a", findings: [], inferences: [] });
    const req = await start(store);
    expect((await req("/api/report/delete", { headers: auth(1) })).status).toBe(405);
    expect(store.get(1)).toBeDefined();
  });

  it("serves a self-contained Ukrainian page with a restrictive CSP", async () => {
    const req = await start(new ReportStore(() => NOW));
    const res = await req("/report");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("https://telegram.org");
    const html = await res.text();
    expect(html).toContain('<html lang="uk">');
    expect(html).toContain("https://telegram.org/js/telegram-web-app.js");
    expect(html).toContain("Що може вивести атакувальник");
    expect(html).toContain("Видалити все");
    const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
    expect(scripts).toEqual(["https://telegram.org/js/telegram-web-app.js"]);
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
    expect((await req("/nope")).status).toBe(404);
    expect((await req("/healthz")).status).toBe(200);
  });
});
