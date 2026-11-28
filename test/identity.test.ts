import { describe, expect, it } from "vitest";
import { Identity, transliterate } from "../src/identity.js";

const me = new Identity([
  { kind: "phone", value: "+380671234567", method: "telegram_contact" },
  { kind: "email", value: "Sam@Example.com", method: "email_otp" },
  { kind: "username", value: "sample_dev", platform: "github", method: "bio_code" },
  { kind: "name", value: "Коваленко Андрій Ігорович", method: "kep" },
]);

describe("Identity.match", () => {
  it.each([
    "+380671234567",
    "+38 (067) 123-45-67",
    "067 123 45 67",
    "380671234567 viber",
  ])("finds the phone in %s", (text) => {
    expect(me.match(text)?.kind).toBe("phone");
  });

  it("does not match a different phone", () => {
    expect(me.match("+380671234568")).toBeUndefined();
  });

  it("matches email case-insensitively", () => {
    expect(me.match('"sam@example.com" leaks')?.kind).toBe("email");
  });

  it("matches username only as a whole word", () => {
    expect(me.match("github.com/sample_dev")?.kind).toBe("username");
    expect(me.match("sample_devereum")).toBeUndefined();
  });

  it("matches name by surname and first name, in either order", () => {
    expect(me.match("Андрій Коваленко, Київ")?.kind).toBe("name");
    expect(me.match("КОВАЛЕНКО АНДРІЙ")?.kind).toBe("name");
  });

  it("matches the Latin transliteration of the name", () => {
    expect(me.match("Andrii Kovalenko linkedin")?.kind).toBe("name");
  });

  it("does not match surname alone", () => {
    expect(me.match("Коваленко Іван")).toBeUndefined();
  });

  it("ignores identifiers without a verification method", () => {
    const unverified = new Identity([{ kind: "email", value: "x@y.z", method: "none" as never }]);
    expect(unverified.match("x@y.z")).toBeUndefined();
  });
});

describe("transliterate", () => {
  it("follows the 2010 Cabinet of Ministers table", () => {
    expect(transliterate("Андрій Коваленко")).toBe("Andrii Kovalenko");
    expect(transliterate("Юлія Щербак")).toBe("Yuliia Shcherbak");
    expect(transliterate("Згурський")).toBe("Zghurskyi");
  });
});
