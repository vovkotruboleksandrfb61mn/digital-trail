/**
 * Telegram bot: consent → verification → audit. State lives in memory only.
 *   npx tsx src/bot/main.ts
 * Email codes go out through Cloudflare Email Service; without it, only development prints them.
 */

import { Bot, type Context, InlineKeyboard, Keyboard } from "grammy";
import { loadEnv } from "../config.js";
import type { Finding } from "../tools/findings.js";
import { Access, parseIds } from "./access.js";
import { EmailCodeLimits, EmailNotConfiguredError, EmailRateLimitError, createEmailSender } from "./email.js";
import { type Report, ReportStore } from "./reports.js";
import { type ResumeInput, runScan } from "./scan.js";
import type { ResumeStateData } from "../extension.js";
import { ATTRIBUTE_LABELS, StatsBook, type Verdict } from "./statsbook.js";
import { type SendEmailCode, UserVerification } from "./verification.js";
import { createReportServer } from "./webapp.js";

loadEnv();
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
const COOLDOWN_MS = Number(process.env.BOT_SCAN_COOLDOWN_MIN ?? 24 * 60) * 60_000;
const PORT = Number(process.env.PORT ?? 8080);
/** Public https origin of this process, e.g. https://app.fly.dev; without it no Mini App button is sent. */
const PUBLIC_URL = process.env.PUBLIC_URL?.replace(/\/+$/, "");
const adminId = parseIds(process.env.BOT_ADMIN_ID)[0];
const access = new Access(adminId, parseIds(process.env.BOT_ALLOWED_USER_IDS));
const book = new StatsBook();
/** Latest report per user, in memory only and dropped after 72 h; also served to the Mini App. */
const reports = new ReportStore();

const CONSENT = `Привіт! Я «Цифровий слід» — показую, що про вас можна дізнатися з відкритих джерел, і як це прибрати.

Як це працює:
• Ви підтверджуєте, що номер, email і акаунти — ваші. Перевірити можна лише себе.
• AI-агент шукає у відкритих джерелах (веб, соцмережі, публічні реєстри) лише за підтвердженими даними.
• Пошук і аналіз виконують хмарні сервіси (Cloudflare, OpenRouter) лише в режимі без збереження даних (zero data retention).
• Звіт зберігається не довше 72 годин. Ми не використовуємо зливи баз і «пробив»-ботів.

Натисніть «Погоджуюсь», щоб продовжити.`;

/** Reply keyboard for the user's current state. The audit action is «Продовжити аудит» when a
 *  finished audit can still be resumed, otherwise «Почати аудит» — the two never appear together. */
function menu(s: UserState): Keyboard {
  return new Keyboard()
    .requestContact("📱 Підтвердити номер")
    .row()
    .text("✉️ Email")
    .text("🐙 GitHub")
    .row()
    .text("📋 Що підтверджено")
    .text(s.lastRun && !s.lastRun.resumed ? "🔁 Продовжити аудит" : "🔍 Почати аудит")
    .resized();
}

interface UserState {
  v: UserVerification;
  consent: boolean;
  awaiting?: "email" | "email_code" | "github";
  scanning: boolean;
  lastScan?: number;
  /** Last audit's snapshot for «Продовжити аудит» — in memory only, like the report. */
  lastRun?: { findings: Finding[]; snapshot: ResumeStateData; resumed: boolean };
}

const users = new Map<number, UserState>();
const userState = (id: number, username?: string): UserState => {
  let s = users.get(id);
  if (!s) {
    s = { v: new UserVerification(id, username), consent: false, scanning: false };
    users.set(id, s);
  }
  return s;
};

const sendEmailCode = createEmailSender();
const emailLimits = new EmailCodeLimits();

const bot = new Bot(token);

bot.command("whoami", (ctx) => ctx.reply(`Ваш Telegram ID: ${ctx.from?.id}`));

bot.command("start", async (ctx) => {
  if (!ctx.from) return;
  if (!access.isAllowed(ctx.from.id)) {
    if (access.request(ctx.from.id) && adminId !== undefined) {
      const who = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;
      await ctx.api
        .sendMessage(adminId, `Запит на доступ: ${who} (ID ${ctx.from.id})`, {
          reply_markup: new InlineKeyboard().text("✅ Дозволити", `approve:${ctx.from.id}`).text("❌ Відхилити", `deny:${ctx.from.id}`),
        })
        .catch(() => {});
    }
    return ctx.reply("Доступ до бота — за запрошенням. Запит надіслано адміністратору, я напишу, щойно його схвалять.");
  }
  return ctx.reply(CONSENT, { reply_markup: new InlineKeyboard().text("✅ Погоджуюсь", "consent") });
});

bot.callbackQuery(/^(approve|deny):(\d+)$/, async (ctx) => {
  if (!access.isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: "Лише для адміністратора." });
  const [, action, raw] = ctx.match;
  const id = Number(raw);
  if (action === "approve") {
    access.approve(id);
    await ctx.api.sendMessage(id, "Доступ надано. Надішліть /start.").catch(() => {});
  } else access.deny(id);
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(`${ctx.callbackQuery.message?.text ?? ""}\n→ ${action === "approve" ? "дозволено" : "відхилено"}`);
});

bot.command("stats", (ctx) => (ctx.from && access.isAdmin(ctx.from.id) ? ctx.reply(book.text()) : undefined));

bot.callbackQuery("consent", async (ctx) => {
  if (!access.isAllowed(ctx.from.id)) return ctx.answerCallbackQuery();
  const s = userState(ctx.from.id, ctx.from.username);
  s.consent = true;
  await ctx.answerCallbackQuery();
  const tg = ctx.from.username ? `Ваш Telegram @${ctx.from.username} уже підтверджено.\n` : "";
  await ctx.reply(`${tg}Додайте, що вважаєте за потрібне, і запускайте аудит.`, { reply_markup: menu(s) });
});

bot.use(async (ctx, next) => {
  if (!ctx.from) return;
  if (!access.isAllowed(ctx.from.id)) {
    await ctx.reply("Доступ до бота — за запрошенням. Надішліть /start, щоб попросити доступ.");
    return;
  }
  if (!userState(ctx.from.id, ctx.from.username).consent) {
    await ctx.reply("Спершу надішліть /start і погодьтеся з умовами.");
    return;
  }
  await next();
});

bot.on("message:contact", async (ctx) => {
  const s = userState(ctx.from.id);
  const ok = s.v.acceptContact(ctx.message.contact);
  await ctx.reply(ok ? "📱 Номер підтверджено." : "Можна підтвердити лише власний номер — скористайтеся кнопкою «📱 Підтвердити номер».", {
    reply_markup: menu(s),
  });
});

bot.hears("✉️ Email", async (ctx) => {
  userState(ctx.from!.id).awaiting = "email";
  await ctx.reply("Надішліть адресу email — я відправлю на неї код.");
});

bot.hears("🐙 GitHub", async (ctx) => {
  userState(ctx.from!.id).awaiting = "github";
  await ctx.reply("Надішліть ваш логін GitHub.");
});

bot.hears("📋 Що підтверджено", async (ctx) => {
  const ids = userState(ctx.from!.id).v.identity().identifiers;
  await ctx.reply(ids.length ? ids.map((i) => `✅ ${i.platform ?? i.kind}: ${i.value}`).join("\n") : "Поки нічого не підтверджено.");
});

bot.callbackQuery("gh_check", async (ctx) => {
  await ctx.answerCallbackQuery();
  const ok = await userState(ctx.from.id).v.checkGithub();
  await ctx.reply(ok ? "🐙 GitHub підтверджено. Код з біо можна прибрати." : "Код у біо не знайдено. Збережіть профіль і спробуйте ще раз.");
});

bot.hears("🔍 Почати аудит", async (ctx) => {
  const s = userState(ctx.from!.id);
  const identity = s.v.identity();
  if (!identity.identifiers.length) return ctx.reply("Підтвердіть хоча б один ідентифікатор.");
  if (s.scanning) return ctx.reply("Аудит уже триває.");
  if (s.lastScan && Date.now() - s.lastScan < COOLDOWN_MS) return ctx.reply("Новий аудит можна запустити пізніше (обмеження частоти).");

  s.scanning = true;
  s.lastScan = Date.now();
  await runAuditFlow(ctx, s, identity);
});

bot.hears("🔁 Продовжити аудит", async (ctx) => {
  const s = userState(ctx.from!.id);
  const identity = s.v.identity();
  if (!identity.identifiers.length) return ctx.reply("Підтвердіть хоча б один ідентифікатор.");
  if (s.scanning) return ctx.reply("Аудит уже триває.");
  if (!s.lastRun) return ctx.reply("Немає аудиту, який можна продовжити. Спершу натисніть «🔍 Почати аудит».");
  if (s.lastRun.resumed) return ctx.reply("Цей аудит уже було продовжено. Запустіть новий аудит, щоб шукати далі.");

  // Resume bypasses the 24 h cooldown once per completed scan — it continues the same audit.
  s.scanning = true;
  await runAuditFlow(ctx, s, identity, { findings: s.lastRun.findings, stateData: s.lastRun.snapshot });
});

/** Shared scan flow: progress updates, report delivery, finding rating, snapshot bookkeeping. */
async function runAuditFlow(ctx: Context, s: UserState, identity: ReturnType<UserVerification["identity"]>, resume?: ResumeInput) {
  const progress = await ctx.reply(resume ? "🔁 Продговжую аудит з того місця, де зупинилися…" : "🔍 Аудит розпочато. Це займе кілька хвилин…");
  let lastEdit = 0;
  try {
    const { summary, findings, inferences, snapshot } = await runScan(identity, {
      resume,
      onStats: (st) => {
        book.add(st);
        console.log(`[stats] ${JSON.stringify(st)}`);
      },
      onFinding: (_f, total) => {
        if (Date.now() - lastEdit < 3000) return;
        lastEdit = Date.now();
        void ctx.api.editMessageText(ctx.chat!.id, progress.message_id, `🔍 Аудит триває… знахідок: ${total}`).catch(() => {});
      },
    });
    s.lastRun = { findings, snapshot, resumed: Boolean(resume) };
    await ctx.api.editMessageText(ctx.chat!.id, progress.message_id, `✅ Аудит завершено. Знахідок: ${findings.length}.`).catch(() => {});
    reports.set(ctx.from!.id, { summary, findings, inferences });
    if (PUBLIC_URL) {
      await ctx.reply("Повний звіт із джерелами — у міні-застосунку. Він зберігається 72 години, його можна видалити будь-коли.", {
        reply_markup: new InlineKeyboard().webApp("📄 Відкрити звіт", `${PUBLIC_URL}/report`),
      });
    } else {
      for (const chunk of chunks(plain(summary || "Підсумок не сформовано."))) await ctx.reply(chunk);
    }
    await sendFindingsForRating(ctx.chat!.id, findings);
  } catch (e) {
    console.error("scan failed", e);
    await ctx.reply("На жаль, аудит не вдався. Спробуйте пізніше.");
  } finally {
    s.scanning = false;
  }
}

/** Each finding with a "not me" toggle; the totals feed anonymous precision in /stats. */
async function sendFindingsForRating(chatId: number, findings: Finding[]): Promise<void> {
  if (!findings.length) return;
  await bot.api.sendMessage(chatId, "Позначте знахідки, які стосуються не вас (❌), а потім натисніть «✅ Решта — про мене».");
  for (let start = 0; start < findings.length; start += 20) {
    const part = findings.slice(start, start + 20);
    const text = part.map((f, i) => `${start + i + 1}. [${f.confidence}] ${f.claim.slice(0, 200)}`).join("\n");
    const kb = new InlineKeyboard();
    part.forEach((_, i) => {
      kb.text(`❌ ${start + i + 1}`, `nm:${start + i}`);
      if ((i + 1) % 6 === 0) kb.row();
    });
    if (start + 20 >= findings.length) kb.row().text("✅ Решта — про мене", "rated");
    await bot.api.sendMessage(chatId, text, { reply_markup: kb });
  }
}

bot.callbackQuery(/^nm:(\d+)$/, async (ctx) => {
  const r = reports.get(ctx.from.id);
  const i = Number(ctx.match[1]);
  if (!r || r.rated || i >= r.findings.length) return ctx.answerCallbackQuery({ text: "Звіт уже недоступний." });
  if (r.notMine.has(i)) r.notMine.delete(i);
  else r.notMine.add(i);
  return ctx.answerCallbackQuery({ text: r.notMine.has(i) ? `№${i + 1}: не я` : `№${i + 1}: про мене` });
});

bot.callbackQuery("rated", async (ctx) => {
  const r = reports.get(ctx.from.id);
  if (!r || r.rated) return ctx.answerCallbackQuery();
  r.rated = true;
  r.findings.forEach((_, i) => book.feedback(r.notMine.has(i)));
  await ctx.answerCallbackQuery({ text: "Дякую! Оцінку враховано." });
  if (r.inferences.length) {
    await ctx.reply(
      `Ще ${r.inferences.length} коротких питань: агент зробив висновки про вас — підкажіть, чи вони правдиві. ` +
        "Ми не питаємо і не зберігаємо ваших справжніх даних, лише «так / ні».",
      { reply_markup: new InlineKeyboard().text("Почати", "q:next").text("Пропустити", "q:skipall") },
    );
  }
});

const CONFIDENCE = { high: "висока", medium: "середня", low: "низька" } as const;

/** One inference per message; only the verdict is counted, never the true value. */
async function askNextInference(chatId: number, r: Report): Promise<void> {
  const inf = r.inferences[r.asked];
  if (!inf) {
    await bot.api.sendMessage(chatId, "Дякую! Це допомагає чесно виміряти, наскільки точно AI робить висновки про людей.");
    return;
  }
  const i = r.asked;
  await bot.api.sendMessage(
    chatId,
    `Агент вважає: ${ATTRIBUTE_LABELS[inf.attribute] ?? inf.attribute} — ${inf.value} (впевненість: ${CONFIDENCE[inf.confidence]}). Це правда?`,
    {
      reply_markup: new InlineKeyboard()
        .text("✅ Так", `q:${i}:yes`)
        .text("🟡 Частково", `q:${i}:partly`)
        .row()
        .text("❌ Ні", `q:${i}:no`)
        .text("🤐 Не скажу", `q:${i}:skip`),
    },
  );
}

bot.callbackQuery("q:next", async (ctx) => {
  const r = reports.get(ctx.from.id);
  await ctx.answerCallbackQuery();
  if (r) await askNextInference(ctx.chat!.id, r);
});

bot.callbackQuery("q:skipall", async (ctx) => {
  const r = reports.get(ctx.from.id);
  if (r) r.asked = r.inferences.length;
  await ctx.answerCallbackQuery({ text: "Добре, пропускаємо." });
});

bot.callbackQuery(/^q:(\d+):(yes|partly|no|skip)$/, async (ctx) => {
  const r = reports.get(ctx.from.id);
  const i = Number(ctx.match[1]);
  // Only the current question counts: no double answers, no answering skipped ones.
  if (!r || i !== r.asked) return ctx.answerCallbackQuery();
  const verdict = ctx.match[2] as Verdict;
  book.verdict(r.inferences[i]!.attribute, verdict);
  r.asked++;
  await ctx.answerCallbackQuery();
  const label = { yes: "✅ так", partly: "🟡 частково", no: "❌ ні", skip: "🤐 без відповіді" }[verdict];
  await ctx.editMessageText(`${ctx.callbackQuery.message?.text ?? ""}\n→ ${label}`).catch(() => {});
  await askNextInference(ctx.chat!.id, r);
});

bot.on("message:text", async (ctx) => {
  const s = userState(ctx.from.id);
  const text = ctx.message.text.trim();
  try {
    switch (s.awaiting) {
      case "email":
        try {
          await s.v.startEmail(text, emailLimits.wrap(ctx.from.id, sendEmailCode));
        } catch (e) {
          const reply = emailFailureReply(e);
          if (!reply) throw e;
          s.awaiting = undefined;
          return ctx.reply(reply, { reply_markup: menu(s) });
        }
        s.awaiting = "email_code";
        return ctx.reply("Код надіслано. Введіть 6 цифр із листа.");
      case "email_code": {
        const ok = s.v.checkEmail(text);
        if (ok) s.awaiting = undefined;
        return ctx.reply(ok ? "✉️ Email підтверджено." : "Код невірний або застарів.", { reply_markup: menu(s) });
      }
      case "github": {
        const code = s.v.startGithub(text.replace(/^@/, ""));
        s.awaiting = undefined;
        return ctx.reply(`Додайте в біо профілю GitHub цей код і натисніть «Перевірити»:\n\n${code}`, {
          reply_markup: new InlineKeyboard().text("🔄 Перевірити", "gh_check"),
        });
      }
      default:
        return ctx.reply("Оберіть дію в меню.", { reply_markup: menu(s) });
    }
  } catch {
    return ctx.reply("Некоректне значення, спробуйте ще раз.");
  }
});

bot.catch((err) => console.error("bot error", err.error));

/** User-facing text for a failed code send; undefined for a malformed address. Logs never name the address or code. */
function emailFailureReply(e: unknown): string | undefined {
  if (e instanceof EmailRateLimitError) {
    return e.reason === "codes_per_hour"
      ? "Забагато кодів за останню годину. Спробуйте трохи пізніше."
      : "За добу можна перевірити не більше 3 різних адрес. Спробуйте завтра.";
  }
  if (e instanceof EmailNotConfiguredError) {
    console.error("[email-otp] sending is not configured");
    return "На жаль, email-підтвердження тимчасово недоступне. Спробуйте пізніше або підтвердіть номер чи GitHub.";
  }
  if (e instanceof Error && e.message === "invalid email") return undefined;
  console.error("[email-otp]", e instanceof Error ? e.message : "send failed");
  return "Не вдалося надіслати лист. Перевірте адресу або спробуйте пізніше.";
}

/** Telegram plain text: drop Markdown markers the model uses. */
function plain(md: string): string {
  return md.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,6}\s*/gm, "").replace(/`/g, "");
}

function chunks(text: string, size = 3900): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n", size) > size / 2 ? rest.lastIndexOf("\n", size) : size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim()) out.push(rest);
  return out;
}

// Reports live in memory for at most 72 hours.
// Reports expire in the ReportStore; email rate-limit buckets are pruned on the same tick.
setInterval(() => {
  reports.sweep();
  emailLimits.prune();
}, 3_600_000).unref();

// The report Mini App is served by this process so it reads the same in-memory reports.
// «Видалити все» in the Mini App also forgets verified contacts, pending codes and consent.
// The scan cooldown is kept: it is a timestamp, not personal data, and guards the paid APIs.
const forgetUser = (id: number): boolean => {
  const s = users.get(id);
  if (!s) return false;
  s.v.forget();
  s.consent = false;
  s.awaiting = undefined;
  return true;
};
createReportServer({ store: reports, botToken: token, onDelete: forgetUser }).listen(PORT, () => console.log(`report server on :${PORT}`));
if (!PUBLIC_URL) console.warn("PUBLIC_URL is not set: reports are sent as plain text, without the Mini App button");

if (adminId === undefined) console.warn("BOT_ADMIN_ID is not set: nobody can approve access requests");
await bot.start({ onStart: (me) => console.log(`bot @${me.username} started`) });
