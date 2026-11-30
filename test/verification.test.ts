import { describe, expect, it } from "vitest";
import { UserVerification } from "../src/bot/verification.js";

describe("UserVerification (self-declared)", () => {
  it("counts the sender's own Telegram username", () => {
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
    expect(v.identity().identifiers).toContainEqual({ kind: "phone", value: "+380671234567", method: "self_declared" });
  });

  it("takes a typed phone number, rejecting junk", () => {
    const v = new UserVerification(42);
    expect(v.setPhone("abc")).toBe(false);
    expect(v.setPhone("+38 (067) 123-45-67")).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "phone", value: "+380671234567", method: "self_declared" });
  });

  it("takes an email (lowercased), rejecting malformed ones", () => {
    const v = new UserVerification(42);
    expect(v.setEmail("not-an-email")).toBe(false);
    expect(v.setEmail("Sam@Example.com")).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "email", value: "sam@example.com", method: "self_declared" });
  });

  it("takes a GitHub login (stripping @), rejecting invalid ones", () => {
    const v = new UserVerification(42);
    expect(v.setGithub("../evil")).toBe(false);
    expect(v.setGithub("@sample-dev")).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "username", value: "sample-dev", platform: "github", method: "self_declared" });
  });

  it("takes a full ПІБ (2–4 words), rejecting a single word", () => {
    const v = new UserVerification(42);
    expect(v.setName("Коваленко")).toBe(false);
    expect(v.setName("Коваленко Андрій Ігорович")).toBe(true);
    expect(v.identity().identifiers).toContainEqual({ kind: "name", value: "Коваленко Андрій Ігорович", method: "self_declared" });
  });

  it("deduplicates and forgets everything but the Telegram account", () => {
    const v = new UserVerification(42, "sampleuser");
    v.setEmail("sam@example.com");
    v.setEmail("SAM@example.com"); // duplicate, case-insensitive
    v.setName("Коваленко Андрій Ігорович");
    expect(v.identity().identifiers.filter((i) => i.kind === "email")).toHaveLength(1);
    v.forget();
    expect(v.identity().identifiers).toEqual([
      { kind: "username", value: "sampleuser", platform: "telegram", method: "telegram_account" },
    ]);
  });
});
