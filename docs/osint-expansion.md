# OSINT tool and skill expansion

Roadmap for widening the scan surface, decided 2026-10-11. Companion to the
design doc (§5.2 tools, §6 legal).

## Legal opinion (revised)

**The agent may use all available methods on public data — the only hard line
is no hacking.** That means:

- ✅ Scraping and fetching public pages of social networks (Telegram, Instagram,
  TikTok, Facebook), aggregators, registries, archives — logged-out or with own
  service accounts, respecting rate limits and robots.txt where feasible.
- ✅ Any technique that reads what the subject themselves published publicly,
  including archives of deleted content (Wayback, archive.today).
- ✅ Onchain data: any public chain analytics available via APIs
  (ENS/web3.bio, address labels, public tags). Transaction clustering for
  identity attribution is in scope (revises the 2026-10-09 "link-only" decision);
  wealth estimation stays out of the report.
- ❌ No unauthorized access: no credential use, no session hijacking, no
  exploiting, no buying leaked databases ("пробив" / dumps), no paid private
  lookup services that resell breaches.
- ❌ No interaction that notifies the subject (following, liking, messaging,
  story views) — observation only.
- ❌ Third parties are never leads (unchanged — design §5.2a): we profile the
  user, not their contacts, friends or family.

All public scraping is disclosed on the /start consent screen and the volunteer
consent form: «агент переглядає лише публічно доступні дані; злам, купівля
витоків і доступ до закритих акаунтів не використовуються».

## New tools (agent-callable)

| Tool | Sources | Cost | Notes |
|---|---|---|---|
| `breaches` | XposedOrNot (free API, verified up); metadata only | $0 | design §5.2, still unwritten |
| `domain_recon` | WHOIS/RDAP, DNS/MX/SPF/DMARC, crt.sh (verified 200) | $0 | for verified own-domain emails |
| `web_archive` | Wayback CDX API (verified), archive.today | $0 | deleted-but-once-public content; high surprise-rate value |
| `social_scrape` | t.me, Instagram/TikTok/Facebook public profiles (logged-out HTML/embeds; per-platform fetchers) | $0 | profile metadata, bio, links, follower counts, recent public posts; feeds `pattern-of-life` analysis |
| `gravatar` | Gravatar MD5(email) profile + avatar URL | $0 | avatar cross-matching across sites |
| `onchain` (extended) | web3.bio + public chain APIs (Etherscan/Blockscout labels, ENS records) | $0–free tier | identity attribution, not wealth analysis |
| `google_dork` (prompt skill, not a tool) | Ceramic/web_search with operator templates | existing | see skills below |

Gate impact: `social_scrape` and `web_archive` go through the same verified-
identifier / pivot-depth gates as `fetch_page`; denylist unchanged (no dump
sites, no пробив services).

## New prompt skills (in `src/prompt.ts` / agent system prompt)

- Name transliteration variants (Cyr↔Latin, patronymic abbreviations) per query.
- Dork templates: aggregators (`site:opendatabot.ua OR site:clarity-project.info
  OR site:vkursi.pro`), LinkedIn, Devpost/hackathons, Google Groups, university
  pages — the agent already invented these; codify them.
- Pivot recipes: email → domain recon → crt.sh → Wayback; handle → socials →
  bio links → archives; confidence rubric per source type.

## Study: useosint/skills (github.com/useosint/skills)

28 markdown skills (MIT) for AI agents, in the SKILL.md format pi supports:
10 workflows + 18 techniques, each with `reference/` query cookbooks. Core
tradecraft claims that match our needs:

- **`hunt-a-handle`** — enumeration (sherlock/maigret/WhatsMyName) produces
  *candidates*, not findings; confirmation requires profile-field correlation.
  We already run maigret; the value is the confirmation rubric + WhatsMyName
  list as a second independent check.
- **`pattern-of-life-from-socials`** — four layers: account metadata (numeric
  IDs survive handle changes; snowflake IDs encode signup time), network,
  content, temporal behavior. Directly reusable for our social_scrape analysis;
  includes a platform disclosure matrix (reference/platform-disclosure.md).
- **`read-deleted-pages`** — Wayback CDX + archive.today fetch recipes → our
  `web_archive` tool.
- **`who-owns-this-domain` / `find-hidden-subdomains`** — WHOIS/RDAP/DNS/SPF/CT
  tradecraft → our `domain_recon`.
- **`what-leaked-about-you`** — breach lookups, k-anonymity, never touching
  credentials → our `breaches` tool.
- **`secrets-in-git-history`** — beyond commit emails: deleted forks, README
  self-references → extension of `commit_emails`.
- **`follow-the-crypto`** — clustering/change addresses where identity
  attaches → extended onchain (identity attribution only).
- **`google-like-a-spy`** — working operators per engine → dork skill source.
- **`investigate-without-getting-made`** and **`write-the-intel-brief`** —
  useful for our own OPSEC during evaluation and for report structure
  (fact vs. inference separation, which we already enforce).

Also worth noting: the repo's own rules section mirrors our legal position
(public data only, no login to accounts, no leaked credentials) — good to cite
in the written description.

**How to use it here:** vendor the relevant SKILL.md + reference files (MIT,
declare the source in the report), distill them into our prompt skills and tool
recipes. Do not install the full set — many techniques (Shodan, exposed
servers, planes/ships) are out of scope for self-audit of ordinary users.

## Priority

1. `breaches`, `domain_recon`, `web_archive` — deterministic, free, gate-friendly.
2. `social_scrape` (t.me first, then IG/TikTok/FB public embeds) + pattern-of-life skill.
3. `gravatar`, extended onchain, dork/transliteration skills.
