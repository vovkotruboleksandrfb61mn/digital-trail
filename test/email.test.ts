import { describe, expect, it, vi } from "vitest";
import {
  createEmailSender,
  EmailCodeLimits,
  EmailNotConfiguredError,
  EmailRateLimitError,
  EmailSendError,
  emailCodeMessage,
} from "../src/bot/email.js";

const CONFIGURED = {
  CLOUDFLARE_ACCOUNT_ID: "acc123",
  CLOUDFLARE_EMAIL_API_TOKEN: "tok-secret",
  EMAIL_FROM: "codes@slid.example",
};

const ok = () =>
  new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { delivered: ["a@b.co"], permanent_bounces: [], queued: [] } }), {
    headers: { "content-type": "application/json" },
  });

function recordingFetch(respond: () => Response = ok) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("emailCodeMessage", () => {
  it("is short plain Ukrainian text with the code, validity and an ignore note, without links", () => {
    const m = emailCodeMessage("123456");
    expect(m.subject).toMatch(/код/i);
    expect(m.subject).not.toContain("123456"); // never in the subject: lock-screen / preview leak
    expect(m.text).toContain("123456");
    expect(m.text).toMatch(/10 хвилин/);
    expect(m.text).toMatch(/проігноруйте/i);
    expect(m.text).not.toMatch(/https?:|www\.|<[a-z]/i);
  });
});

describe("createEmailSender", () => {
  it("posts the code to the Cloudflare Email Sending REST API", async () => {
    const { f, calls } = recordingFetch();
    const send = createEmailSender(CONFIGURED, { fetch: f });
    await send("a@b.co", "123456");
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc123/email/sending/send");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-secret");
    expect(headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(String(init.body));
    expect(body.to).toBe("a@b.co");
    expect(body.from).toEqual({ address: "codes@slid.example", name: "Цифровий слід" });
    expect(body.subject).toBe(emailCodeMessage("123456").subject);
    expect(body.text).toBe(emailCodeMessage("123456").text);
    expect(body.html).toBeUndefined();
  });

  it("uses EMAIL_FROM_NAME when set", async () => {
    const { f, calls } = recordingFetch();
    await createEmailSender({ ...CONFIGURED, EMAIL_FROM_NAME: "Slid" }, { fetch: f })("a@b.co", "123456");
    expect(JSON.parse(String(calls[0]!.init.body)).from).toEqual({ address: "codes@slid.example", name: "Slid" });
  });

  it("surfaces a non-2xx response as an error without the address or the code", async () => {
    const { f } = recordingFetch(
      () =>
        new Response(JSON.stringify({ success: false, errors: [{ code: 10001, message: "email.sending.error.invalid_request_schema" }], result: null }), {
          status: 400,
        }),
    );
    const err = await createEmailSender(CONFIGURED, { fetch: f })("a@b.co", "123456").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as EmailSendError).status).toBe(400);
    expect((err as Error).message).toContain("10001");
    expect((err as Error).message).not.toContain("a@b.co");
    expect((err as Error).message).not.toContain("123456");
  });

  it("treats success:false or a permanent bounce as a failure", async () => {
    const { f } = recordingFetch(() => new Response(JSON.stringify({ success: false, errors: [], result: null })));
    await expect(createEmailSender(CONFIGURED, { fetch: f })("a@b.co", "123456")).rejects.toBeInstanceOf(EmailSendError);
    const bounced = recordingFetch(
      () => new Response(JSON.stringify({ success: true, errors: [], result: { delivered: [], permanent_bounces: ["a@b.co"], queued: [] } })),
    );
    await expect(createEmailSender(CONFIGURED, { fetch: bounced.f })("a@b.co", "123456")).rejects.toBeInstanceOf(EmailSendError);
  });

  it("surfaces a network failure as an error", async () => {
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(createEmailSender(CONFIGURED, { fetch: f })("a@b.co", "123456")).rejects.toBeInstanceOf(EmailSendError);
  });

  it("refuses in production when not configured, without touching the network", async () => {
    const { f, calls } = recordingFetch();
    const log = vi.fn();
    const send = createEmailSender({ NODE_ENV: "production", CLOUDFLARE_ACCOUNT_ID: "acc123" }, { fetch: f, log });
    await expect(send("a@b.co", "123456")).rejects.toBeInstanceOf(EmailNotConfiguredError);
    expect(calls).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it("prints the code to the console outside production when not configured", async () => {
    const { f, calls } = recordingFetch();
    const log = vi.fn();
    await createEmailSender({ NODE_ENV: "development" }, { fetch: f, log })("a@b.co", "123456");
    expect(calls).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("123456"));
  });
});

describe("createEmailSender with Resend", () => {
  const RESEND = { RESEND_API_KEY: "re_secret", EMAIL_FROM: "codes@slid.example" };
  const accepted = () => new Response(JSON.stringify({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }));

  it("posts JSON to the Emails API with a bearer key, ahead of Mailgun and Cloudflare settings", async () => {
    const { f, calls } = recordingFetch(accepted);
    await createEmailSender({ ...CONFIGURED, MAILGUN_SENDING_KEY: "k", MAILGUN_DOMAIN: "m.example", ...RESEND }, { fetch: f })("a@b.co", "123456");
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer re_secret");
    expect(headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      from: "Цифровий слід <codes@slid.example>",
      to: ["a@b.co"],
      subject: emailCodeMessage("123456").subject,
      text: emailCodeMessage("123456").text,
    });
  });

  it("is not used without EMAIL_FROM", async () => {
    const log = vi.fn();
    await createEmailSender({ RESEND_API_KEY: "re_secret" }, { fetch: recordingFetch(accepted).f, log })("a@b.co", "123456");
    expect(log).toHaveBeenCalled(); // fell through to the development logger
  });

  it("surfaces a refusal with Resend's reason but without the address or the code", async () => {
    const { f } = recordingFetch(
      () =>
        new Response(JSON.stringify({ statusCode: 403, name: "validation_error", message: "The slid.example domain is not verified (a@b.co)" }), {
          status: 403,
        }),
    );
    const err = await createEmailSender(RESEND, { fetch: f })("a@b.co", "123456").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as EmailSendError).status).toBe(403);
    expect((err as Error).message).toContain("not verified");
    expect((err as Error).message).not.toContain("a@b.co");
    expect((err as Error).message).not.toContain("123456");
  });
});

describe("createEmailSender with Mailgun", () => {
  const MAILGUN = { MAILGUN_SENDING_KEY: "key-secret", MAILGUN_DOMAIN: "mail.slid.example" };
  const accepted = () => new Response(JSON.stringify({ id: "<x@mail.slid.example>", message: "Queued. Thank you." }));

  it("posts a form to the EU Messages API with basic auth, ahead of Cloudflare settings", async () => {
    const { f, calls } = recordingFetch(accepted);
    await createEmailSender({ ...CONFIGURED, ...MAILGUN }, { fetch: f })("a@b.co", "123456");
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.eu.mailgun.net/v3/mail.slid.example/messages");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(`Basic ${Buffer.from("api:key-secret").toString("base64")}`);
    const form = init.body as URLSearchParams;
    expect(form.get("to")).toBe("a@b.co");
    expect(form.get("from")).toBe("Цифровий слід <codes@slid.example>");
    expect(form.get("subject")).toBe(emailCodeMessage("123456").subject);
    expect(form.get("text")).toBe(emailCodeMessage("123456").text);
    expect(form.get("html")).toBeNull();
  });

  it("defaults the sender to noreply@ the domain and honours MAILGUN_REGION=us", async () => {
    const { f, calls } = recordingFetch(accepted);
    await createEmailSender({ ...MAILGUN, MAILGUN_REGION: "US" }, { fetch: f })("a@b.co", "123456");
    expect(calls[0]!.url).toBe("https://api.mailgun.net/v3/mail.slid.example/messages");
    expect((calls[0]!.init.body as URLSearchParams).get("from")).toBe("Цифровий слід <noreply@mail.slid.example>");
  });

  it("surfaces a refusal with Mailgun's reason but without the address or the code", async () => {
    const { f } = recordingFetch(
      () => new Response(JSON.stringify({ message: "Domain mail.slid.example is not allowed to send: Account Inactivity (a@b.co)" }), { status: 403 }),
    );
    const err = await createEmailSender(MAILGUN, { fetch: f })("a@b.co", "123456").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as EmailSendError).status).toBe(403);
    expect((err as Error).message).toContain("Account Inactivity");
    expect((err as Error).message).not.toContain("a@b.co");
    expect((err as Error).message).not.toContain("123456");
  });

  it("surfaces a network failure as an error", async () => {
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(createEmailSender(MAILGUN, { fetch: f })("a@b.co", "123456")).rejects.toBeInstanceOf(EmailSendError);
  });
});

describe("EmailCodeLimits", () => {
  it("allows at most 3 codes per user per hour", () => {
    let t = 0;
    const limits = new EmailCodeLimits({ now: () => t });
    for (let i = 0; i < 3; i++) limits.take(1, "a@b.co");
    expect(() => limits.take(1, "a@b.co")).toThrow(EmailRateLimitError);
    try {
      limits.take(1, "a@b.co");
    } catch (e) {
      expect((e as EmailRateLimitError).reason).toBe("codes_per_hour");
    }
    limits.take(2, "a@b.co"); // other users are unaffected
    t = 60 * 60_000 + 1;
    expect(() => limits.take(1, "a@b.co")).not.toThrow();
  });

  it("allows at most 3 different addresses per user per day", () => {
    let t = 0;
    const limits = new EmailCodeLimits({ now: () => t });
    limits.take(1, "a1@b.co");
    t += 61 * 60_000;
    limits.take(1, "a2@b.co");
    t += 61 * 60_000;
    limits.take(1, "A1@b.co"); // same address again, case-insensitive
    limits.take(1, "a3@b.co");
    t += 61 * 60_000;
    const err = (() => {
      try {
        limits.take(1, "a4@b.co");
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(EmailRateLimitError);
    expect((err as EmailRateLimitError).reason).toBe("addresses_per_day");
    expect(() => limits.take(1, "a2@b.co")).not.toThrow(); // known address still fine
    t = 24 * 60 * 60_000 + 1;
    expect(() => limits.take(1, "a4@b.co")).not.toThrow();
  });

  it("does not count a refused request", () => {
    let t = 0;
    const limits = new EmailCodeLimits({ now: () => t });
    limits.take(1, "a1@b.co");
    limits.take(1, "a2@b.co");
    limits.take(1, "a3@b.co");
    t = 61 * 60_000;
    expect(() => limits.take(1, "a4@b.co")).toThrow(EmailRateLimitError);
    expect(() => limits.take(1, "a4@b.co")).toThrow(EmailRateLimitError);
    for (let i = 0; i < 3; i++) limits.take(1, "a1@b.co");
  });

  it("wraps a sender so limits apply to the normalized address it receives", async () => {
    const limits = new EmailCodeLimits({ now: () => 0 });
    const inner = vi.fn(async () => {});
    const send = limits.wrap(7, inner);
    for (let i = 0; i < 3; i++) await send("a@b.co", "123456");
    await expect(send("a@b.co", "123456")).rejects.toBeInstanceOf(EmailRateLimitError);
    expect(inner).toHaveBeenCalledTimes(3);
  });
});
