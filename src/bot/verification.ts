/**
 * The identifiers the user enters about themselves. This is a self-audit: the person scans their
 * own footprint, so identifiers are taken as entered (no cryptographic proof). Only the Telegram
 * account is intrinsic — Telegram sends it with every message. «Видалити все» forgets the rest.
 */

import { Identity, type VerifiedIdentifier } from "../identity.js";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
// Full name: 2–4 words of letters (Cyrillic or Latin), e.g. «Прізвище Ім'я По-батькові». The
// registry namesake guard wants the patronymic, so encourage three parts, but accept two.
const FULL_NAME = /^\p{L}[\p{L}'’-]+(?:\s+\p{L}[\p{L}'’-]+){1,3}$/u;

export class UserVerification {
  private entered: VerifiedIdentifier[] = [];

  constructor(
    readonly telegramUserId: number,
    telegramUsername?: string,
  ) {
    if (telegramUsername) this.add({ kind: "username", value: telegramUsername, platform: "telegram", method: "telegram_account" });
  }

  identity(): Identity {
    return new Identity([...this.entered]);
  }

  /** A contact shared via request_contact; only the sender's own account is taken. */
  acceptContact(contact: { user_id?: number; phone_number: string }): boolean {
    if (contact.user_id !== this.telegramUserId) return false;
    this.add({ kind: "phone", value: `+${contact.phone_number.replace(/\D/g, "")}`, method: "self_declared" });
    return true;
  }

  setPhone(raw: string): boolean {
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return false;
    this.add({ kind: "phone", value: `+${digits}`, method: "self_declared" });
    return true;
  }

  setEmail(address: string): boolean {
    const a = address.trim().toLowerCase();
    if (!EMAIL.test(a)) return false;
    this.add({ kind: "email", value: a, method: "self_declared" });
    return true;
  }

  setGithub(login: string): boolean {
    const l = login.trim().replace(/^@/, "");
    if (!GITHUB_LOGIN.test(l)) return false;
    this.add({ kind: "username", value: l, platform: "github", method: "self_declared" });
    return true;
  }

  setName(full: string): boolean {
    const name = full.trim().replace(/\s+/g, " ");
    if (!FULL_NAME.test(name)) return false;
    this.add({ kind: "name", value: name, method: "self_declared" });
    return true;
  }

  /** Drops everything the user entered. The Telegram account stays — Telegram re-sends it. */
  forget(): void {
    this.entered = this.entered.filter((v) => v.method === "telegram_account");
  }

  private add(id: VerifiedIdentifier): void {
    const dup = this.entered.some((v) => v.kind === id.kind && v.value.toLowerCase() === id.value.toLowerCase() && v.platform === id.platform);
    if (!dup) this.entered.push(id);
  }
}
