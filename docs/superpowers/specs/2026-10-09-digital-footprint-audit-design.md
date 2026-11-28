# «Цифровий слід» — AI audit of your own digital footprint — Design

Author: solo
Date: 2026-10-09
Supersedes the voice-deepfake detector design (kept on branch `deepfake-detector`).

## 1. Context and goal

Entry for the KPI cybersecurity pet-project competition.

| Milestone | Date |
|---|---|
| Registration (Google Form) | by 2026-10-10 |
| Written description + online prototype + demo video + private repo access for jury | by 2026-12-01 |
| Online presentation | ~2026-12-05 |

Judging criteria: relevance to cybersecurity, novelty, practical value, technical quality,
testing rigor and credibility of results, own contribution, demo/presentation quality.
Use of libraries, open code and AI tools is allowed but must be declared honestly.

## 2. Problem and users

**Users:** ordinary Ukrainians who want to know what the internet reveals about them and
how to reduce it.

**Why now:**
- LLM agents can link online traces to real people at scale and cheaply: Lermen, Paleka et
  al., *Large-scale online deanonymization with LLMs* (arXiv 2602.16800, ICLR 2026) report
  67 % recall at 90 % precision for $1–4 per target.
- Ukrainian specifics: the ЄДР open data was reopened on 2026-01-19 (FOP addresses and
  contacts stay closed under martial law), yet aggregators (Opendatabot etc.) still display
  historical FOP addresses incl. flat numbers. Russian doxxing campaigns (e.g. Project
  Nemesis) and "пробив" bots weaponise personal data.
- Existing services (DeleteMe, Incogni, Optery, Google "Results about you", HIBP) target
  US/EU data brokers and do not cover Ukrainian registries or aggregators, and none lets a
  person run an AI attacker against themselves.

## 3. Novelty and contribution

1. An **AI agent that plays the attacker against the user themself**, restricted to
   identifiers the user has proven they own.
2. **Ukrainian sources** (ЄДР, Prozorro, court register, aggregator pages) and advice in
   Ukrainian with concrete removal steps.
3. **Identity proof via КЕП / Дія.Підпис** signature (optional mode) — verified name and
   РНОКПП unlock name-based registry search.
4. **Safety enforced in tool code**, not in prompts: verified-identifier gates, pivot depth
   limit, domain denylist, audit log; tested against prompt injection.
5. An evaluation on a consenting volunteer panel with a no-AI baseline.

## 4. Scope

**In scope:** verification (phone, email, usernames, optional КЕП); agent scan; findings,
attacker inferences and advice; private report page; volunteer evaluation.
**Stretch:** scheduled re-scans with alerts on new findings.
**Future work:** local open-weight model; OPSEC mode for military and volunteers; linking
anonymous accounts to real identities (self-test); per-inference explanations; browser
extension.

## 5. Architecture

TypeScript / Node throughout.

### 5.1 Verification — Telegram bot (grammY)
- **Phone:** Telegram "share contact" (request_contact); accept only when the shared
  contact's `user_id` equals the sender's id (own number).
- **Email:** one-time code sent by email.
- **Usernames** (Instagram, X, GitHub, …): one-time code temporarily placed in the profile
  bio, checked by the bot.
- **КЕП (optional):** user signs a one-time challenge at id.gov.ua/sign (CAdES, detached
  `.p7s`) and uploads it. Verified with **UAPKI** (BSD-2, Node binding): chain to roots in
  the official `CACertificates.p7b` (never certificates embedded in the `.p7s`), validity at
  signing time, OCSP/CRL revocation, qualified status, signed content equals the
  single-use nonce, recent signing time. Reject certificates carrying an ЄДРПОУ (seals,
  employee certs). Extract ПІБ (CN/SN/G) and РНОКПП (subject serialNumber `TINUA…` / DRFO
  OID 1.2.804.2.1.1.1.11.1.4.1.1). Store only a hash of РНОКПП.
  Time-boxed at ~20 h; if it fails, КЕП moves to future work.
- Consent screen at /start (Bot Developer ToS §4.3), including that data is processed by
  a cloud model via OpenRouter, restricted to zero-data-retention providers.

### 5.2 Agent
- **pi-agent-core** loop with **pi-ai** connected to **GLM-5.3** (Z.ai open weights) via
  **OpenRouter** (Scaleway was the first choice but rejected Ukrainian cards; OpenRouter
  accepts crypto). Routing enforced on every request through pi-ai's `openRouterRouting`:
  `zdr: true` (zero-data-retention endpoints only), `data_collection: "deny"`, provider
  order Mistral (FR) → Nebius, `allow_fallbacks: false`. OpenRouter itself does not log
  prompts unless opted in; account-wide ZDR is also switched on in its privacy settings.
- **GLM-5.3-Flash** (same family, ~10× cheaper) for development runs and as the
  "cheap model" arm of the model comparison in the evaluation.
- Temperature 0; every step recorded (pi JSONL session) for audit and evaluation.
- Tools (pi extension):
  - `web_search`: **Cloudflare Web Search API** (open beta since 2026-10-02) via AI Gateway,
    provider **Ceramic.ai** ($0.25 / 1k queries) with Linkup as fallback; both reported to
    support zero data retention (Exa does not and is not used). Providers must respect
    robots.txt and return canonical source URLs.
  - `fetch_page`: own fetcher; respects robots.txt, size and time limits, returns page text
    wrapped as untrusted data plus the links it contains
  - `username_scan` (Maigret)
  - `email_accounts` (registration checks for a verified email)
  - `breaches` (public breach-lookup APIs, e.g. XposedOrNot / HIBP; metadata only)
  - `ua_registries` (ЄДР open-data dump, Prozorro API, court register, aggregator pages
    via search) — **only with a КЕП-verified name**
  - `record_finding` (structured: claim, source URL, evidence snippet, confidence)
  - `onchain_profile` (ENS name ↔ wallet link and the identities published with it, via
    web3.bio). The finding is the **link itself** ("your ENS name ties your wallet to your
    GitHub/X/Telegram, so your on-chain history is attributable to you"), with advice
    (separate wallets, drop the reverse record, keep ENS names out of profiles).
    Revised 2026-10-11: public chain attribution (clustering, labels, ENS records) is
    in scope — the link between wallet and identity is the finding; wealth estimation
    stays out of the report.

### 5.2a People linked to the user
- Only relationships visibly published on the user's own confirmed pages (e.g. listed
  collaborators) are reported, as exposure of the user.
- **Third parties are never leads**: the agent never searches for, fetches profiles of, or
  analyses the people it sees linked (enforced in gates).

### 5.3 Code-level gates (pi extension hooks)
- A search/lookup must contain a verified identifier, **or** follow a lead found on a page
  already confirmed as the user's; pivot depth ≤ 2.
- Domain denylist: leak dumps, "пробив" services, paste sites with dumps.
- Per-scan limits on steps, wall time and API cost; per-user daily scan limit.
- All tool calls appended to an audit log.
- Fetched page content is passed to the model as data; no tool can send data to arbitrary
  destinations.

### 5.4 Analysis
At the end of a scan the agent produces:
- **Findings** with sources and confidence. Low-confidence ones are labelled
  «можливо, це ви» and excluded from inferences.
- **Attacker inferences:** what can be concluded by combining findings (e.g. address +
  routine → where and when to find the person), each citing the findings it uses.
- **Advice in Ukrainian** per finding: removal forms (Google, aggregators), privacy
  settings, changing the FOP registration address, etc.

### 5.5 Report
Private web page behind a one-time link; TTL 72 h; «Видалити все» button.

### 5.6 Re-scans (stretch)
Scheduled re-scan; the bot reports new findings. Stores only verified identifiers and
hashes of findings.

## 6. Data, privacy and threats

**Retention:** identifiers and findings encrypted at rest during a scan; report deleted
after 72 h or on request; no long-term dossier archive. Breach results show only
"email appears in breach X (year)", never leaked contents.

**Sent to the model provider (via OpenRouter, ZDR only):** identifiers and fetched page text needed for the scan. Disclosed at
/start and in the volunteer consent form; declared as the main limitation.

| Threat | Mitigation |
|---|---|
| Checking a stranger | Every identifier verified; residual risk: attacker controls the victim's phone/email (declared) |
| Namesake confusion | Confidence per finding; low confidence excluded from inferences |
| Prompt injection from fetched pages | Content treated as data; gates enforced in tool code; tested with a planted injection page |
| Abuse of the service (mass scanning, harvesting) | Verification per scan, rate limits, audit log |
| Service as a dossier honeypot | Short retention, encryption, no archive |

**Legal (revised 2026-10-11):** users process their own data with consent. The agent
may use all available methods on public data — public-page scraping (Telegram,
Instagram, TikTok, Facebook), archives of deleted content, onchain attribution —
the only hard line is **no hacking**: no unauthorized access, no use of
credentials or sessions, no buying leaked databases or "пробив" services, no
interaction that notifies the subject. Third parties are never leads. Rate
limits and robots.txt are respected where feasible. See docs/osint-expansion.md
for the full revised opinion and tool roadmap; budget in docs/budget.md.

**Payments:** Scaleway rejected Ukrainian cards; OpenRouter is paid with crypto. Cloudflare
AI Gateway credits fund searches.

## 7. Evaluation

**Panel:** the author + 10–15 volunteers, each with signed consent that discloses cloud
processing via OpenRouter by zero-data-retention providers.

**Protocol per volunteer:** verify identifiers → 3 scans → label each finding
(«моє, знав» / «моє, не знав, що публічне» / «не я») → fill a ground-truth questionnaire
(city, district, employer/university, age group, …).

**Metrics:**
- Precision (share of findings that are really the person)
- Surprise rate (share of correct findings the person did not know were public)
- Inference accuracy per attribute vs. questionnaire
- Run-to-run stability (overlap of findings across the 3 scans)
- Time and cost per scan
- Mitigation effect: subset follows advice, re-scan, count removed findings

**Baseline:** no-AI scan (Maigret + email checks + breach lookup) on the same people:
extra findings and inferences the agent adds.

**Reference profile (author only):** a 5-page dossier a general-purpose Z.ai chat produced on
2026-10-07 from the author's full name alone (stored outside git). Used to (a) measure recall
for the author, (b) compare "general AI, name only" vs. "our agent, name only" vs. "our agent,
typical verified identifiers". N = 1, reported as such.

**Security tests:** planted prompt-injection page; forged self-signed КЕП must be rejected;
unit tests that tools refuse unverified identifiers.

**Recall:** measurable only for the author against the reference profile; not for volunteers.

## 8. Limitations (declared)
- Recall measured for the author only (N = 1).
- Personal data processed by third-party cloud models (OpenRouter → ZDR providers), relying
  on their documented no-retention policies rather than our own infrastructure.
- Small, non-representative panel.
- Agent not fully deterministic (mitigated by temperature 0 and 3 runs).
- Search quality of a beta API (Ceramic) on Ukrainian queries is unmeasured; Maigret false
  positives.

## 9. Timeline

| By | Deliverable |
|---|---|
| 2026-10-10 | Registration submitted (author) |
| 2026-10-19 | TS skeleton; pi agent + GLM-5.3 via OpenRouter (ZDR); web_search, fetch_page, username_scan, breaches; gates; audit log; first scan of the author |
| 2026-10-26 | Telegram bot verification (phone, email, usernames); report page; volunteer recruitment starts |
| 2026-11-02 | КЕП via UAPKI (≤ 20 h); `ua_registries` tool |
| 2026-11-09 | Inferences and advice; prompt-injection hardening; deploy to VPS |
| 2026-11-23 | Volunteer scans; no-AI baseline; post-advice re-scans |
| 2026-12-01 | Write-up (6 required items), demo video, declarations, jury repo access |
| 2026-12-05 | Presentation |

## 10. Submission mapping

| Required item | Source |
|---|---|
| Problem and target users | §2 |
| Solution and main functions | §5 |
| Technologies | TypeScript/Node, pi-agent-core/pi-ai, GLM-5.3 via OpenRouter (ZDR routing), grammY, UAPKI, Maigret, Cloudflare Web Search API |
| Novelty and contribution | §3 |
| Testing and results | §7 |
| State, limitations, plans | §4, §8 |
