/**
 * The report Mini App: one self-contained page. Report data comes from /api/report and is put
 * into the DOM with textContent; the only HTML inserted is the server-rendered (escaped) summary.
 */

const STYLE = String.raw`
:root {
  color-scheme: light dark;
  --bg: var(--tg-theme-bg-color, #ffffff);
  --text: var(--tg-theme-text-color, #1c1c1e);
  --hint: var(--tg-theme-hint-color, #6d6d72);
  --link: var(--tg-theme-link-color, #2f6bff);
  --card: var(--tg-theme-secondary-bg-color, #f2f2f7);
  --section-head: var(--tg-theme-section-header-text-color, var(--hint));
  --button: var(--tg-theme-button-color, #2481cc);
  --button-text: var(--tg-theme-button-text-color, #ffffff);
  --danger: var(--tg-theme-destructive-text-color, #d93a32);
  --brand: #2f6bff;
  --amber: #f5a524;
  --high: #1f8a4c;
  --medium: #b7791f;
  --low: #8e8e93;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--tg-theme-bg-color, #17212b);
    --text: var(--tg-theme-text-color, #f5f5f5);
    --hint: var(--tg-theme-hint-color, #8b9aa7);
    --link: var(--tg-theme-link-color, #62bcf9);
    --card: var(--tg-theme-secondary-bg-color, #232e3c);
    --danger: var(--tg-theme-destructive-text-color, #ec5f59);
    --high: #4fbf7a;
    --medium: #e0a84a;
    --low: #9aa4ad;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--text); }
.brand { display: flex; align-items: center; gap: 9px; max-width: 720px; margin: 0 auto; padding: 14px 16px 0; font-weight: 800; font-size: 17px; letter-spacing: -.2px; }
.brand svg { width: 27px; height: auto; flex: none; }
h2::before { content: ""; display: inline-block; width: 12px; height: 2px; background: var(--amber); vertical-align: middle; margin-right: 7px; border-radius: 2px; }
body {
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  padding: 16px 16px 32px;
  max-width: 720px;
  margin: 0 auto;
  overflow-wrap: anywhere;
}
h1 { font-size: 22px; line-height: 1.25; margin: 4px 0 4px; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--section-head); margin: 28px 0 8px; }
h3, h4, h5, h6 { font-size: 16px; margin: 16px 0 6px; }
p { margin: 0 0 10px; }
ul, ol { margin: 0 0 10px; padding-left: 22px; }
a { color: var(--link); }
.meta { color: var(--hint); font-size: 13px; margin: 0 0 8px; }
.card { background: var(--card); border-radius: 12px; padding: 12px 14px; margin: 0 0 8px; }
.summary > :first-child { margin-top: 0; }
.summary > :last-child { margin-bottom: 0; }
.group-title { display: flex; justify-content: space-between; gap: 8px; font-weight: 600; margin: 16px 0 6px; }
.group-title span:last-child { color: var(--hint); font-weight: 400; }
.finding { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; }
.num { color: var(--hint); font-variant-numeric: tabular-nums; min-width: 2ch; text-align: right; }
.claim { font-weight: 500; }
.evidence { grid-column: 2; color: var(--hint); font-size: 13px; }
.evidence::before { content: "«"; }
.evidence::after { content: "»"; }
.row { grid-column: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 13px; }
.badge { display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 12px; font-weight: 600; border: 1px solid currentColor; }
.badge.high { color: var(--high); }
.badge.medium { color: var(--medium); }
.badge.low { color: var(--low); }
.badge.notmine { color: var(--danger); }
.source { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inference .value { font-weight: 600; }
.cites a { margin-right: 4px; }
.empty { color: var(--hint); }
.danger-zone { margin-top: 32px; }
button.delete {
  width: 100%; min-height: 44px; border: 0; border-radius: 10px; font: inherit; font-weight: 600;
  background: var(--card); color: var(--danger); cursor: pointer;
}
button.delete:disabled { opacity: .6; }
.status { text-align: center; color: var(--hint); padding: 48px 8px; }
:target { outline: 2px solid var(--link); outline-offset: 2px; }
`;

const SCRIPT = String.raw`
(function () {
  "use strict";
  var tg = window.Telegram && window.Telegram.WebApp;
  var root = document.getElementById("app");
  var CATEGORIES = [
    ["address", "Адреси"], ["contact", "Контакти"], ["location", "Місцезнаходження"], ["registry", "Реєстри"],
    ["breach", "Витоки даних"], ["employment", "Робота"], ["education", "Освіта"], ["account", "Акаунти"],
    ["photo", "Фото"], ["other", "Інше"]
  ];
  var CONFIDENCE = { high: "висока", medium: "середня", low: "можливо, це ви" };

  if (tg) {
    tg.ready();
    tg.expand();
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function status(text) {
    root.replaceChildren(el("p", "status", text));
  }

  function api(path, method) {
    return fetch(path, { method: method || "GET", headers: { "X-Telegram-Init-Data": tg.initData }, cache: "no-store" });
  }

  function errorText(code) {
    if (code === 401) return "Сесія застаріла. Відкрийте звіт ще раз кнопкою в чаті з ботом.";
    if (code === 404) return "Звіту немає: його видалено або минуло 72 години. Запустіть новий аудит у боті.";
    return "Не вдалося завантажити звіт. Спробуйте пізніше.";
  }

  function badge(conf) {
    return el("span", "badge " + conf, CONFIDENCE[conf] || conf);
  }

  function render(r) {
    var frag = document.createDocumentFragment();
    frag.appendChild(el("h1", "", "Ваш цифровий слід"));
    var expires = new Date(r.expiresAt);
    frag.appendChild(el("p", "meta", "Знахідок: " + r.findings.length + ". Звіт буде видалено " +
      expires.toLocaleString("uk-UA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) + "."));

    frag.appendChild(el("h2", "", "Підсумок"));
    var summary = el("div", "card summary");
    if (r.summaryHtml) summary.innerHTML = r.summaryHtml; // escaped and rendered on the server
    else summary.appendChild(el("p", "empty", "Підсумок не сформовано."));
    frag.appendChild(summary);

    frag.appendChild(el("h2", "", "Знахідки"));
    if (!r.findings.length) frag.appendChild(el("p", "empty", "Агент нічого не знайшов."));
    var known = CATEGORIES.map(function (c) { return c[0]; });
    var groups = CATEGORIES.concat(
      r.findings.map(function (f) { return f.category; })
        .filter(function (c, i, all) { return known.indexOf(c) < 0 && all.indexOf(c) === i; })
        .map(function (c) { return [c, c]; })
    );
    groups.forEach(function (g) {
      var items = r.findings.filter(function (f) { return f.category === g[0]; });
      if (!items.length) return;
      var title = el("div", "group-title");
      title.appendChild(el("span", "", g[1]));
      title.appendChild(el("span", "", String(items.length)));
      frag.appendChild(title);
      items.forEach(function (f) {
        var card = el("div", "card finding");
        card.id = "f" + f.n;
        card.appendChild(el("span", "num", f.n + "."));
        card.appendChild(el("span", "claim", f.claim));
        if (f.evidence) card.appendChild(el("span", "evidence", f.evidence));
        var row = el("div", "row");
        row.appendChild(badge(f.confidence));
        if (f.notMine) row.appendChild(el("span", "badge notmine", "ви позначили: не я"));
        if (f.source_url) {
          var a = el("a", "source", hostOf(f.source_url));
          a.href = f.source_url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.addEventListener("click", function (ev) {
            if (tg && tg.openLink) { ev.preventDefault(); tg.openLink(f.source_url); }
          });
          row.appendChild(a);
        }
        card.appendChild(row);
        frag.appendChild(card);
      });
    });

    frag.appendChild(el("h2", "", "Що може вивести атакувальник"));
    if (!r.inferences.length) frag.appendChild(el("p", "empty", "Висновків, що спираються на знахідки, немає."));
    r.inferences.forEach(function (inf) {
      var card = el("div", "card inference");
      var head = el("p");
      head.appendChild(el("span", "", inf.label + ": "));
      head.appendChild(el("span", "value", inf.value));
      card.appendChild(head);
      var row = el("div", "row cites");
      row.appendChild(badge(inf.confidence));
      if (inf.based_on.length) {
        row.appendChild(el("span", "", "на основі знахідок"));
        inf.based_on.forEach(function (n) {
          var a = el("a", "", "№" + n);
          a.href = "#f" + n;
          row.appendChild(a);
        });
      }
      card.appendChild(row);
      frag.appendChild(card);
    });

    var zone = el("div", "danger-zone");
    var del = el("button", "delete", "Видалити все");
    del.type = "button";
    del.addEventListener("click", function () { confirmDelete(del); });
    zone.appendChild(del);
    zone.appendChild(el("p", "meta", "Звіт зберігається лише в пам'яті сервера не довше 72 годин."));
    frag.appendChild(zone);

    root.replaceChildren(frag);
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, "") + new URL(url).pathname.replace(/\/$/, ""); }
    catch (e) { return url; }
  }

  function confirmDelete(button) {
    var question = "Видалити з сервера звіт, підтверджені контакти та згоду на аудит? Відновити їх буде неможливо.";
    var go = function (ok) { if (ok) doDelete(button); };
    if (tg && tg.showConfirm && tg.isVersionAtLeast && tg.isVersionAtLeast("6.2")) tg.showConfirm(question, go);
    else go(window.confirm(question));
  }

  function doDelete(button) {
    button.disabled = true;
    api("/api/report/delete", "POST").then(function (res) {
      if (res.ok || res.status === 404) {
        if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
        status("Звіт і підтверджені контакти видалено. Для нового аудиту підтвердьте контакти в боті ще раз.");
      } else {
        button.disabled = false;
        status(errorText(res.status));
      }
    }, function () {
      button.disabled = false;
      status("Немає з'єднання. Спробуйте ще раз.");
    });
  }

  if (!tg || !tg.initData) {
    status("Відкрийте звіт кнопкою «Відкрити звіт» у чаті з ботом.");
    return;
  }
  api("/api/report").then(function (res) {
    if (!res.ok) return status(errorText(res.status));
    return res.json().then(render);
  }).catch(function () { status("Не вдалося завантажити звіт. Спробуйте пізніше."); });
})();
`;

export const REPORT_SCRIPT = SCRIPT;

export const REPORT_PAGE = `<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>Цифровий слід — звіт</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>${STYLE}</style>
</head>
<body>
<header class="brand">
<svg viewBox="11 10 42 47" fill="none" aria-label="Цифровий слід">
<path d="M14 14 H50 V30 C50 42 42 49.5 32 54 C22 49.5 14 42 14 30 Z" stroke="#2f6bff" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="0.1 5.4"/>
<path d="M24 31 l5.5 6.5 L42 23" stroke="#f5a524" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
<span>Цифровий слід</span>
</header>
<main id="app"><p class="status">Завантаження звіту…</p></main>
<script>${SCRIPT}</script>
</body>
</html>
`;
