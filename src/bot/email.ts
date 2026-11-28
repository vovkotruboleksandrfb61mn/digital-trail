/**
 * Email one-time codes through Resend, Mailgun or Cloudflare Email Service (REST APIs), plus per-user abuse limits.
 * Neither the address nor the code ever appears in an error message or, in production, a log.
 */

import { createHash } from "node:crypto";
import type { SendEmailCode } from "./verification.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CODES_PER_HOUR = 3;
const ADDRESSES_PER_DAY = 3;

/** Production without sender settings: the bot tells the user email verification is unavailable. */
export class EmailNotConfiguredError extends Error {
  constructor() {
    super("email sending is not configured (RESEND_API_KEY + EMAIL_FROM, or MAILGUN_SENDING_KEY + MAILGUN_DOMAIN, or CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_EMAIL_API_TOKEN + EMAIL_FROM)");
  }
}

/** The provider refused or could not be reached. Carries only the status and provider error codes. */
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export class EmailRateLimitError extends Error {
  constructor(readonly reason: "codes_per_hour" | "addresses_per_day") {
    super(`email code limit: ${reason}`);
  }
}

/** Plain text only: no links, no tracking, nothing but the code. */
export function emailCodeMessage(code: string): { subject: string; text: string } {
  return {
    subject: "Код підтвердження для «Цифрового сліду»",
    text: [
      `Ваш код підтвердження для «Цифрового сліду»: ${code}`,
      "",
      "Код дійсний 10 хвилин. Введіть його в чаті з ботом.",
      "",
      "Якщо ви не запитували код, просто проігноруйте цей лист.",
    ].join("\n"),
  };
}

type Env = Record<string, string | undefined>;

/**
 * Resend when RESEND_API_KEY and EMAIL_FROM are set, else Mailgun when MAILGUN_SENDING_KEY and MAILGUN_DOMAIN are,
 * else Cloudflare Email Service when its
 * three settings are, else (production) a sender that refuses or (development) one that logs the code.
 */
export function createEmailSender(
  env: Env = process.env,
  opts: { fetch?: typeof fetch; log?: (line: string) => void } = {},
): SendEmailCode {
  const fetchImpl = opts.fetch ?? fetch;
  const fromName = env.EMAIL_FROM_NAME || "Цифровий слід";
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    return resendSender(env.RESEND_API_KEY, env.EMAIL_FROM, fromName, fetchImpl);
  }
  if (env.MAILGUN_SENDING_KEY && env.MAILGUN_DOMAIN) {
    return mailgunSender(env.MAILGUN_SENDING_KEY, env.MAILGUN_DOMAIN, env, fromName, fetchImpl);
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_EMAIL_API_TOKEN && env.EMAIL_FROM) {
    return cloudflareSender(env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_EMAIL_API_TOKEN, env.EMAIL_FROM, fromName, fetchImpl);
  }
  if (env.NODE_ENV === "production") {
    return async () => {
      throw new EmailNotConfiguredError();
    };
  }
  const log = opts.log ?? console.log;
  // Development only: the operator relays the code by hand.
  return async (to, code) => log(`[email-otp] ${to}: ${code}`);
}

async function post(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, method: "POST", signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new EmailSendError(`email send failed: ${e instanceof Error ? e.name : "network error"}`);
  }
}

/** Resend Emails API. The key only needs sending access. */
function resendSender(key: string, from: string, fromName: string, fetchImpl: typeof fetch): SendEmailCode {
  const sender = `${fromName} <${from}>`;
  return async (to, code) => {
    const { subject, text } = emailCodeMessage(code);
    const res = await post(fetchImpl, "https://api.resend.com/emails", {
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: sender, to: [to], subject, text }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => undefined)) as { name?: string; message?: string } | undefined;
      const reason = [body?.name, body?.message].filter(Boolean).join(": ").split(to).join("<to>");
      throw new EmailSendError(`email send failed: HTTP ${res.status}${reason ? ` (${reason.slice(0, 200)})` : ""}`, res.status);
    }
  };
}

/** Mailgun Messages API. MAILGUN_REGION "us" for api.mailgun.net; anything else means the EU endpoint. */
function mailgunSender(key: string, domain: string, env: Env, fromName: string, fetchImpl: typeof fetch): SendEmailCode {
  const host = env.MAILGUN_REGION?.toLowerCase() === "us" ? "api.mailgun.net" : "api.eu.mailgun.net";
  const url = `https://${host}/v3/${encodeURIComponent(domain)}/messages`;
  const from = `${fromName} <${env.EMAIL_FROM || `noreply@${domain}`}>`;
  const auth = `Basic ${Buffer.from(`api:${key}`).toString("base64")}`;

  return async (to, code) => {
    const { subject, text } = emailCodeMessage(code);
    const res = await post(fetchImpl, url, {
      headers: { Authorization: auth },
      body: new URLSearchParams({ from, to, subject, text }),
    });
    // Mailgun's error text gives the reason (e.g. "Account Inactivity"); the recipient is masked in case it is echoed.
    if (!res.ok) {
      const reason = ((await res.json().catch(() => undefined)) as { message?: string } | undefined)?.message?.split(to).join("<to>");
      throw new EmailSendError(`email send failed: HTTP ${res.status}${reason ? ` (${reason.slice(0, 200)})` : ""}`, res.status);
    }
  };
}

function cloudflareSender(accountId: string, apiToken: string, from: string, fromName: string, fetchImpl: typeof fetch): SendEmailCode {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/sending/send`;
  const sender = { address: from, name: fromName };

  return async (to, code) => {
    const { subject, text } = emailCodeMessage(code);
    const res = await post(fetchImpl, url, {
      headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to, from: sender, subject, text }),
    });
    const body = (await res.json().catch(() => undefined)) as
      | { success?: boolean; errors?: { code?: number }[]; result?: { permanent_bounces?: string[] } | null }
      | undefined;
    if (!res.ok || !body?.success) {
      const codes = (body?.errors ?? []).map((e) => e.code).filter((c) => c !== undefined);
      throw new EmailSendError(`email send failed: HTTP ${res.status}${codes.length ? ` (codes ${codes.join(", ")})` : ""}`, res.status);
    }
    if (body.result?.permanent_bounces?.length) throw new EmailSendError("email send failed: permanent bounce", res.status);
  };
}

/**
 * At most 3 codes per Telegram user per hour and 3 different addresses per user per day.
 * Memory only; addresses are kept as hashes so the limiter itself holds no emails.
 */
export class EmailCodeLimits {
  private readonly users = new Map<number, { sends: number[]; addresses: Map<string, number> }>();
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** Counts one code for this user and address, or throws EmailRateLimitError without counting. */
  take(userId: number, address: string): void {
    const t = this.now();
    const u = this.users.get(userId) ?? { sends: [], addresses: new Map<string, number>() };
    u.sends = u.sends.filter((at) => t - at < HOUR_MS);
    for (const [h, firstAt] of u.addresses) if (t - firstAt >= DAY_MS) u.addresses.delete(h);
    this.users.set(userId, u);

    const h = createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
    if (u.sends.length >= CODES_PER_HOUR) throw new EmailRateLimitError("codes_per_hour");
    if (!u.addresses.has(h) && u.addresses.size >= ADDRESSES_PER_DAY) throw new EmailRateLimitError("addresses_per_day");
    u.sends.push(t);
    if (!u.addresses.has(h)) u.addresses.set(h, t);
  }

  /** A sender that applies the limits to the (already validated) address it is given. */
  wrap(userId: number, send: SendEmailCode): SendEmailCode {
    return async (to, code) => {
      this.take(userId, to);
      await send(to, code);
    };
  }

  /** Drops users with nothing left inside either window. */
  prune(): void {
    const t = this.now();
    for (const [id, u] of this.users) {
      if (u.sends.every((at) => t - at >= HOUR_MS) && [...u.addresses.values()].every((at) => t - at >= DAY_MS)) this.users.delete(id);
    }
  }
}
