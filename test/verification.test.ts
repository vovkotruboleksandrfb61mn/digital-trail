import { describe, expect, it } from "vitest";
import { UserVerification } from "../src/bot/verification.js";

const githubWithBio = (bio: string | null) =>
  (async (url: string) =>
    String(url) === "https://api.github.com/users/sample-dev"
      ? new Response(JSON.stringify({ login: "sample-dev", bio }), { headers: { "content-type": "application/json" } })
      : new Response("{}", { status: 404 })) as unknown as typeof fetch;

describe("UserVerification", () => {
  it("counts the sender's own Telegram username as verified", () => {
    const v = new UserVerification(42, "sampleuser");
    expect(v.identity().identifiers).toEqual([
      { kind: "username", value: "sampleuser", platform: "telegram", method: "telegram_account" },
    ]);
  });

  it("accepts a shared contact only when it is the sender's own", () => {
    const v = new UserVerification(42);
    expect(v.acceptContact({ user_id: 99, phone_number: "+380671234567" })).toBe(false);
    expect(v.acceptContact({ phone_number: "+380671234567" })).toBe(false);
    expect(v.acceptContact({ user_id: 42, phone_number: "380671234567" })).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "phone", value: "+380671234567", method: "telegram_contact" });
  });

  it("verifies a GitHub username when the one-time code is in the bio", async () => {
    const v = new UserVerification(42);
    const code = v.startGithub("sample-dev");
    expect(code).toMatch(/^slid-[a-z0-9]{8}$/);
    expect(await v.checkGithub(githubWithBio("Solidity Engineer"))).toBe(false);
    expect(await v.checkGithub(githubWithBio(`Solidity Engineer ${code}`))).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "username", value: "sample-dev", platform: "github", method: "bio_code" });
  });

  it("forgets every identifier the user gave and any pending code, keeping only the Telegram account", async () => {
    const v = new UserVerification(42, "sampleuser");
    v.acceptContact({ user_id: 42, phone_number: "+380671234567" });
    v.startGithub("sample-dev");
    let sent = "";
    await v.startEmail("me@example.com", async (_to, code) => {
      sent = code;
    });
    v.forget();
    expect(v.identity().identifiers).toEqual([
      { kind: "username", value: "sampleuser", platform: "telegram", method: "telegram_account" },
    ]);
    expect(v.checkEmail(sent)).toBe(false);
    expect(await v.checkGithub(githubWithBio("slid-anything"))).toBe(false);
  });

  it("rejects invalid GitHub usernames", () => {
    const v = new UserVerification(42);
    expect(() => v.startGithub("../users")).toThrow();
  });

  it("verifies an email with a one-time code, once, before it expires", async () => {
    let sent = "";
    const v = new UserVerification(42, undefined, { now: () => 1_000 });
    await v.startEmail("Sam@Example.com", async (_to, code) => {
      sent = code;
    });
    expect(sent).toMatch(/^\d{6}$/);
    expect(v.checkEmail("000000")).toBe(sent === "000000");
    expect(v.checkEmail(sent)).toBe(true);
    expect(v.checkEmail(sent)).toBe(false); // single use
    expect(v.identity().identifiers).toContainEqual({ kind: "email", value: "sam@example.com", method: "email_otp" });
  });

  it("expires email codes after 10 minutes and locks after 5 wrong attempts", async () => {
    let t = 0;
    let sent = "";
    const v = new UserVerification(42, undefined, { now: () => t });
    await v.startEmail("a@b.co", async (_to, code) => {
      sent = code;
    });
    t = 11 * 60_000;
    expect(v.checkEmail(sent)).toBe(false);

    t = 0;
    await v.startEmail("a@b.co", async (_to, code) => {
      sent = code;
    });
    const wrong = sent === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) v.checkEmail(wrong);
    expect(v.checkEmail(sent)).toBe(false);
  });

  it("keeps no pending code when sending fails", async () => {
    const v = new UserVerification(42);
    let sent = "";
    await expect(
      v.startEmail("a@b.co", async (_to, code) => {
        sent = code;
        throw new Error("send failed");
      }),
    ).rejects.toThrow();
    expect(v.checkEmail(sent)).toBe(false);
  });

  it("rejects malformed emails", async () => {
    const v = new UserVerification(42);
    await expect(v.startEmail("not-an-email", async () => {})).rejects.toThrow();
  });
});
