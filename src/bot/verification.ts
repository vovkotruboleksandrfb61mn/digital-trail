/**
 * Proof that identifiers belong to the person talking to the bot. Only what passes here
 * reaches the scan; nothing is ever taken on the user's word.
 */

import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Identity, type VerifiedIdentifier } from "../identity.js";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_TTL_MS = 10 * 60_000;
const EMAIL_MAX_ATTEMPTS = 5;

export type SendEmailCode = (to: string, code: string) => Promise<void>;

interface Pending {
  github?: { login: string; code: string };
  email?: { address: string; code: string; expires: number; attempts: number };
}

export class UserVerification {
  private verified: VerifiedIdentifier[] = [];
  private pending: Pending = {};
  private readonly now: () => number;

  constructor(
    readonly telegramUserId: number,
    telegramUsername?: string,
    opts: { now?: () => number } = {},
  ) {
    this.now = opts.now ?? Date.now;
    if (telegramUsername) this.add({ kind: "username", value: telegramUsername, platform: "telegram", method: "telegram_account" });
  }

  identity(): Identity {
    return new Identity([...this.verified]);
  }

  /** A contact shared with request_contact; accepted only if it is the sender's own account. */
  acceptContact(contact: { user_id?: number; phone_number: string }): boolean {
    if (contact.user_id !== this.telegramUserId) return false;
    const digits = contact.phone_number.replace(/\D/g, "");
    this.add({ kind: "phone", value: `+${digits}`, method: "telegram_contact" });
    return true;
  }

  /** Returns the code the user must put into their GitHub bio. */
  startGithub(login: string): string {
    if (!GITHUB_LOGIN.test(login)) throw new Error("invalid GitHub username");
    const code = `slid-${randomBytes(6).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "0").slice(0, 8)}`;
    this.pending.github = { login, code };
    return code;
  }

  async checkGithub(fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const p = this.pending.github;
    if (!p) return false;
    const res = await fetchImpl(`https://api.github.com/users/${p.login}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "tsyfrovyi-slid-bot" },
    });
    if (!res.ok) return false;
    const user = (await res.json()) as { login?: string; bio?: string | null };
    if (!user.bio?.includes(p.code)) return false;
    this.add({ kind: "username", value: user.login ?? p.login, platform: "github", method: "bio_code" });
    this.pending.github = undefined;
    return true;
  }

  async startEmail(address: string, send: SendEmailCode): Promise<void> {
    const a = address.trim().toLowerCase();
    if (!EMAIL.test(a)) throw new Error("invalid email");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    // Pending only once the code is actually out; a failed send leaves any earlier code in place.
    await send(a, code);
    this.pending.email = { address: a, code, expires: this.now() + EMAIL_TTL_MS, attempts: 0 };
  }

  checkEmail(code: string): boolean {
    const p = this.pending.email;
    if (!p || this.now() > p.expires || p.attempts >= EMAIL_MAX_ATTEMPTS) return false;
    p.attempts++;
    const given = Buffer.from(code.trim().padEnd(6).slice(0, 6));
    if (!timingSafeEqual(given, Buffer.from(p.code))) return false;
    this.add({ kind: "email", value: p.address, method: "email_otp" });
    this.pending.email = undefined;
    return true;
  }

  /**
   * Drops every identifier the user gave and any pending code. The Telegram account stays:
   * Telegram itself sends it with every message.
   */
  forget(): void {
    this.verified = this.verified.filter((v) => v.method === "telegram_account");
    this.pending = {};
  }

  private add(id: VerifiedIdentifier): void {
    const dup = this.verified.some((v) => v.kind === id.kind && v.value.toLowerCase() === id.value.toLowerCase() && v.platform === id.platform);
    if (!dup) this.verified.push(id);
  }
}
