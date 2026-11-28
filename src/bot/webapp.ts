/**
 * HTTP server for the report Mini App, run inside the bot process so it shares the in-memory
 * reports. Every API call is authenticated with Telegram initData; a user only ever sees or
 * deletes their own report. Request bodies and report contents are never logged.
 */

import { createHash } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { verifyInitData } from "./initdata.js";
import { renderMarkdown } from "./markdown.js";
import { REPORT_PAGE, REPORT_SCRIPT } from "./report-page.js";
import { REPORT_TTL_MS, type Report, type ReportStore } from "./reports.js";
import { ATTRIBUTE_LABELS } from "./statsbook.js";

export interface ReportServerOptions {
  store: ReportStore;
  botToken: string;
  now?: () => number;
  /** Deletes the user's other in-memory personal data; true if there was any. */
  onDelete?: (userId: number) => boolean;
  /** Operational log lines (method, path, status only). */
  log?: (line: string) => void;
}

const scriptHash = createHash("sha256").update(REPORT_SCRIPT).digest("base64");
const CSP = [
  "default-src 'none'",
  `script-src 'sha256-${scriptHash}' https://telegram.org`,
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const COMMON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

/** The JSON the page renders: the user's own report, with links limited to http(s). */
export function reportView(r: Report) {
  return {
    summaryHtml: renderMarkdown(r.summary),
    expiresAt: new Date(r.at + REPORT_TTL_MS).toISOString(),
    findings: r.findings.map((f, i) => ({
      n: i + 1,
      claim: f.claim,
      category: f.category,
      evidence: f.evidence,
      confidence: f.confidence,
      source_url: httpUrl(f.source_url),
      notMine: r.notMine.has(i),
    })),
    inferences: r.inferences.map((inf) => ({
      attribute: inf.attribute,
      label: ATTRIBUTE_LABELS[inf.attribute] ?? inf.attribute,
      value: inf.value,
      confidence: inf.confidence,
      based_on: inf.based_on.filter((n) => n >= 1 && n <= r.findings.length),
    })),
  };
}

function httpUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export function createReportServer(opts: ReportServerOptions): Server {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));

  const send = (res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...COMMON_HEADERS, "Content-Type": type, ...extra });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, body: unknown) =>
    send(res, status, JSON.stringify(body), "application/json; charset=utf-8");

  const authenticate = (req: IncomingMessage): number | undefined => {
    const raw = req.headers["x-telegram-init-data"];
    if (typeof raw !== "string" || raw.length > 4096) return undefined;
    return verifyInitData(raw, opts.botToken, now())?.userId;
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    // The page and API take no request body; it is never read.
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const method = req.method ?? "GET";

    if (path === "/healthz") return send(res, 200, "ok", "text/plain; charset=utf-8");
    if (path === "/report") {
      if (method !== "GET" && method !== "HEAD") return send(res, 405, "", "text/plain", { Allow: "GET" });
      return send(res, 200, REPORT_PAGE, "text/html; charset=utf-8", { "Content-Security-Policy": CSP });
    }
    if (path === "/api/report" || path === "/api/report/delete") {
      const want = path === "/api/report" ? "GET" : "POST";
      if (method !== want) return json(res, 405, { error: "method_not_allowed" });
      const userId = authenticate(req);
      if (userId === undefined) return json(res, 401, { error: "unauthorized" });
      if (want === "POST") {
        const hadReport = opts.store.delete(userId);
        const hadOther = opts.onDelete?.(userId) ?? false;
        return hadReport || hadOther ? json(res, 200, { deleted: true }) : json(res, 404, { error: "not_found" });
      }
      const report = opts.store.get(userId);
      return report ? json(res, 200, reportView(report)) : json(res, 404, { error: "not_found" });
    }
    return send(res, 404, "Not found", "text/plain; charset=utf-8");
  };

  return createServer((req, res) => {
    res.on("finish", () => {
      if (res.statusCode >= 500) log(`[http] ${req.method} ${req.url?.split("?")[0]} ${res.statusCode}`);
    });
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) json(res, 500, { error: "internal" });
      else res.end();
    }
  });
}
