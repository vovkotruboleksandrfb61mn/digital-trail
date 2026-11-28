/**
 * Telegram Mini App initData check, as documented at
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_AGE_S = 3600;
/** Tolerated clock skew for an auth_date slightly in the future. */
const SKEW_S = 60;

/** The Telegram user the data was signed for, or null when it is forged, stale or malformed. */
export function verifyInitData(raw: string, botToken: string, now = Date.now()): { userId: number } | null {
  const params = new URLSearchParams(raw);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete("hash");

  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheck).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, "hex"))) return null;

  const authDate = Number(params.get("auth_date"));
  const age = now / 1000 - authDate;
  if (!Number.isFinite(authDate) || age > MAX_AGE_S || age < -SKEW_S) return null;

  try {
    const id = (JSON.parse(params.get("user") ?? "") as { id?: unknown }).id;
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { userId: id } : null;
  } catch {
    return null;
  }
}
