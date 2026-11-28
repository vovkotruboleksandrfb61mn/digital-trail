# OSINT expansion — new tools and skills for the scan — Design

Author: solo
Date: 2026-10-11
Builds on the base design (2026-10-09). Roadmap summary: `docs/osint-expansion.md`.
Budget: `docs/budget.md` (new tools add ~$0 per scan; worst case ~2× token usage).

## 1. Goal

Widen the scan surface from ~7 tools to the "all public data, no hacking"
perimeter, raising both evaluation metrics:

- **Precision** — deterministic free APIs (breach metadata, WHOIS/DNS, archives)
  add findings with no hallucination risk.
- **Surprise rate** — social media metadata and deleted-content archives
  routinely surface things the subject forgot were public.

## 2. Legal frame (revised, binding for implementation)

The agent may use all available methods on **public data**; the only hard line
is **no hacking**:

- ✅ Fetch/scrape public pages logged-out: Telegram, Instagram, TikTok,
  Facebook, aggregators, registries, archives (Wayback, archive.today).
- ✅ Onchain identity attribution via public APIs (clustering, labels, ENS
  records). Wealth estimation stays out of reports.
- ❌ No unauthorized access, no credentials/sessions, no bought dumps, no
  "пробив" services, no interactions that notify the subject (follows, likes,
  messages, story views).
- ❌ Denylist unchanged (leak dumps, paste dumps, пробив sites).
- ❌ Third parties are never leads — unchanged, enforced in `gates.ts`.

Disclosure text on /start and the consent form is updated accordingly.

## 3. New tools

All tools follow the existing pattern (`src/tools/*.ts`): typebox params, a
pure collector function with injectable `fetchImpl` for tests, a thin
`AgentTool` wrapper, gate checks in `gates.ts` `checkToolCall`, audit entries on
call and result. Everything targets **free, key-less APIs** — the $0.13/scan
budget must not move.

### 3.1 `breaches` (design §5.2 debt)

- **Source:** XposedOrNot `GET /v1/breach-analytics?email=` (verified live,
  key-less). Response: breach names + years, exposure summary. Optional second
  source: XposedOrNot per-breach endpoint for detail.
- **Params:** `email` — must be a **verified email** (existing gate reason
  `unverified_email`).
- **Gate:** same as the planned email_accounts tool — verified email only.
- **Output:** list of `{ breach, year, date? }` metadata only, plus a
  `record_finding` hint: «email зустрічався у витоці X (рік)».
- **Never** fetch or display breach contents; the denylist already blocks dump
  sites. This is stated in the tool description to keep the agent from trying.

### 3.2 `domain_recon`

For emails on the user's **own domain** (e.g. the leaked `sam@example.com`)
and any registered lead domains.

- **Sources (all key-less, verified working):**
  - WHOIS/RDAP: `rdap.org` redirector (RDAP over the old port-43 whois where
    available).
  - DNS: MX (mail provider), SPF/DMARC TXT (bulk senders like sendgrid leak
    vendor usage), A/AAAA, NS.
  - Certificate transparency: `crt.sh/?q=<domain>&output=json` — subdomains,
    incl. dead ones.
- **Params:** `domain`. Gate: domain must be derived from a verified email or a
  lead of depth ≤ 2 (reuse existing lead-depth machinery).
- **Output:** structured records; each becomes a finding with the raw record as
  evidence. MX/SPF findings read like: «пошта домену — Google Workspace; розсилка
  — через Mailchimp» (de-anonymizes hosting choices).
- **No active scanning:** no port scans, no ping sweeps, no dir brute-forcing.
  DNS resolution of names that appear in public records only. This line is what
  keeps the "no hacking" promise honest.

### 3.3 `web_archive`

Deleted-but-once-public content — historically the highest surprise-rate source.

- **Sources:** Wayback CDX `http://web.archive.org/cdx/search/cdx` (verified
  working; params `url=`, `output=json`, `from=`, `to=`, `filter=statuscode:200`)
  for the snapshot list; then fetch a chosen snapshot through
  `web.archive.org/web/<ts>/<url>` and parse with the existing `htmlToText`.
  archive.today as fallback (no API; scrape the rendered page, logged-out).
- **Params:** `url` (or `domain` + optional path prefix), optional year range.
  Returns a snapshot index; the agent then calls `fetch_page` on the chosen
  archive URL (keeps one HTML pipeline, and `fetch_page`'s provenance/audit
  applies unchanged — archive.org is not denylisted).
- **Gate:** target URL must contain a verified identifier or be a lead page
  already fetched (same rule as `fetch_page`).
- **Method skill (prompt):** «спершу CDX-індекс, потім 1–2 знімки з
  різними роками; шукай старі біо, лінки, телефони, адреси, що зникли з
  живої сторінки».

### 3.4 `social_scrape`

Public-profile metadata and recent public posts, logged-out, per platform.
Phase order by value/effort:

| Phase | Platform | Method | What we get |
|---|---|---|---|
| 1 | Telegram | `t.me/<u>` HTML (verified pattern): name, bio, avatar, username; channel preview counts | bio links, display name links |
| 2 | Instagram | public profile page / `?__a`-style logged-out HTML or embed; degrade gracefully on login walls | display name, bio, external link, counts |
| 3 | TikTok | public profile page OG tags + embedded JSON | display name, bio, counts |
| 4 | Facebook | public page OG tags only (fb is the most login-walled) | name, og metadata |

- **Params:** `platform` (enum), `username` (verified or lead).
- **Gate:** existing `unverified_username` rule.
- **Anti-fragility rules:** every fetcher must (a) treat the page as untrusted
  data (same wrapping as `fetch_page`), (b) return `available: false` on login
  walls instead of erroring, (c) record the exact URL used in the finding so
  every claim has a reproducible source, (d) honour a per-platform timeout and
  a single retry — never aggressive retrying (we want the platforms to tolerate
  one polite logged-out request per user).
- **No archive-evasion, no login, no cookies, no mobile-API spoofing.** If a
  profile is only visible logged-in, the answer is «закритий профіль» — that
  itself is reported as a privacy-positive finding.
- **Pattern-of-life analysis (prompt skill, no extra tool):** posting-time
  rhythm and bio turnover are passed to the model only as aggregate text; the
  report may state «активність у вечірні години, Київський час» as an inference
  with the findings it uses — never as a precise address/route. Home-location
  inference stays behind the same confidence gate as other inferences.

### 3.5 `gravatar`

- **Source:** Gravatar profile API (hash of email → profile JSON incl. links,
  accounts; avatar URL for reverse-image pivots via existing web_search).
- **Params:** `email` — verified email only (same gate as breaches).
- **Output:** profile links/accounts as candidate leads (registered through
  `register_lead`, depth 1 — they must be confirmed by profile content before
  any finding).

### 3.6 Onchain extension

`onchain_profile` (web3.bio) stays; add public chain attribution:

- ENS records (web3.bio already covers most) + public address labels via free
  APIs (Etherscan free tier / Blockscout).
- Findings remain **identity links**: wallet ↔ accounts ↔ name. Explicitly out:
  balance/wealth, payment-pattern profiles of counterparties, third-party
  counterparty pivots (third-party rule).

## 4. Prompt skills (`src/prompt.ts` + a new `src/skills.ts`)

Distilled from `useosint/skills` (MIT; the report and README must declare the
source — the jury sees both repos):

1. **Transliteration variants** — Cyr↔Latin, о/e, і/i/yi, patronymic
   abbreviation; used on every name query (the agent does this ad hoc today).
2. **Dork templates** — per source class: UA aggregators
   (`site:opendatabot.ua OR site:clarity-project.info OR site:vkursi.pro`),
   LinkedIn, Devpost/hackathon pages, university/KPI pages, Google Groups,
   `intext:` email hunting. Codified with the note that operators are
   engine-dependent (Ceramic ≠ Google) and the agent should fall back to plain
   quoted queries.
3. **Pivot recipes** — ordered playbooks per verified identifier:
   email → gravatar + breaches + domain_recon (if own domain) → crt.sh →
   wayback; handle → maigret + social_scrape → bio links → archives;
   name → dorks → registries (КЕП only).
4. **Confirmation rubric** — enumeration hits are *candidates*; a finding needs
   profile-content corroboration (name/bio/avatar/repost overlap). Two hits on
   the same WhatsMyName-style rule are one source, not two.
5. **Report hygiene** — fact vs. inference separation (already enforced via
   `record_finding` / `record_inference`); add: every finding carries the exact
   source URL used (archive snapshot URLs included).

Skills live as markdown constants compiled into the system prompt; no runtime
file loading (bot runs single-process on Fly).

## 5. Gates changes

- New gate reasons: `social_loginwalled` (not an error, an empty result),
  `domain_not_verified`.
- `isDenied` additions: none required (dump sites already blocked); archive.org
  and archive.today must be **allowlisted** for provenance (fetch_page counts
  them as the original page's lead, depth inherited from the target URL).
- Third-party mentions in scraped bios: `mentionsThirdParty` already scans
  query text; extend the same check to social_scrape results before the model
  sees them — bios of *other* people are stripped, and scraped "followers"
  data is dropped at the tool boundary (never reaching the model).
- Rate limits: one polite request per platform per scan via the existing
  per-scan step/time budget; no new counters needed.

## 6. Testing

Follow the existing vitest patterns (fixture HTML + injected `fetchImpl`):

- `breaches`: live-response fixture; metadata-only assertion (no field from a
  leaked record ever appears in output).
- `domain_recon`: rdap/DNS/crt.sh fixtures; gate refuses unverified domain;
  assertion that no active-scan paths exist (the collector only reads records).
- `web_archive`: CDX fixture; snapshot URL rewriting; robots/provenance.
- `social_scrape`: per-platform fixture HTML incl. one login-wall case
  (→ `available: false`), one planted prompt-injection bio (must be inert), one
  third-party-mention case (stripped).
- `gravatar`: hash correctness (MD5 lowercased email), lead registration depth.
- Gates: new reasons; archive allowlist; third-party stripping.
- Security tests from the base design extend naturally: the planted injection
  page test gains a planted injection **bio**.

## 7. Evaluation impact

- Baseline (Maigret + email + breach checks) absorbs `breaches` and `gravatar`
  — the delta the agent must beat grows: archives, socials, domain recon,
  dorking remain agent-only.
- The surprise-rate metric gets its best ammunition from `web_archive` and
  social metadata; per-finding source URLs make the volunteer labeling
  («моє / не я») verifiable.
- Cost: no new paid APIs; token growth bounded by the step budget (existing
  `ScanLimits`); worst case doubles per-scan cost to ~$0.25 — still inside the
  docs/budget.md ceiling.

## 8. Milestones

| # | Deliverable | Est. |
|---|---|---|
| 1 | `breaches` + `gravatar` + tests | 4–6 h |
| 2 | `domain_recon` (rdap/DNS/crt.sh) + tests | 6–8 h |
| 3 | `web_archive` (CDX + snapshot fetch) + tests | 4–6 h |
| 4 | `social_scrape` phase 1 (Telegram) + phase 2–4 fetchers + tests | 8–12 h |
| 5 | Prompt skills (`src/skills.ts`), prompt.ts rewiring | 4–6 h |
| 6 | Gates changes + third-party stripping + audit tweaks | 3–4 h |
| 7 | Onchain extension | 3–4 h |

Order 1→6 is chosen so each step lands alone (each commit keeps
`npm test` green). #7 can slip past the Dec 1 deadline without hurting the
demo: socials and archives demo better than labels do.

## 9. Open questions

1. Instagram/TikTok logged-out HTML stability — if login walls harden, embed
   endpoints (`/embed`) are the fallback; if both fail, report the profile as
   closed and move on (accepting reduced recall on those platforms).
2. Does archive.today need a per-run mirror rotation? Decide at implementation.
3. Whether `social_scrape` should also capture the platform's public "joined
   date" where shown — cheap finding, yes by default.
