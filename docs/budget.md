# Budget and payment commissions

Measured on real scan runs (see `runs/`), updated 2026-10-11.

## Cost per scan (measured)

12 runs with GLM-5.3 (temperature 0, ~21 LLM steps + ~66 tool calls per scan):

| Item | Cost per scan | Source |
|---|---|---|
| LLM — GLM-5.3 ($1.4 in / $4.4 out per M tok) | **$0.10–0.16** (avg ≈ $0.125) | measured in `runs/*/audit.jsonl` (`costUsd`) |
| LLM — GLM-5.3-Flash (dev runs, cheap eval arm) | ≈ $0.01–0.02 | pricing in `src/llm.ts` |
| Web search — Ceramic via Cloudflare AI Gateway (~9 queries/scan) | ≈ $0.002 ($0.25 / 1k queries) | Cloudflare; funded by credits anyway |
| `fetch_page`, Maigret, `commit_emails`, registry lookups | $0 | own fetcher / free APIs |
| **Total per scan** | **≈ $0.13** | |

Token profile of a typical run: ~21 LLM calls, ~26k input / ~4k output tokens
cost-weighted; `web_search` 16, `fetch_page` 19, `username_scan` 7,
`commit_emails` 3, `registry_lookup` 2, `onchain_profile` 2 calls per scan.

## Flash + resume vs full model (measured 2026-11-08, author recall set, 26 items)

| Run | Recall | Findings | Cost |
|---|---|---|---|
| Flash baseline (before homonym-filter / prescriptive warnings) | 62% | — | ≈ $0.03 |
| Flash, single pass, budget-capped (80 tool calls) | 65% | 21 | $0.074 |
| + resume #1 (fresh tool-call budget, same run dir) | 69% | 32 | +$0.032 |
| + resume #2 (registry backstop enabled) | **88%** | 40 | +$0.017 |
| Full GLM-5.3 single pass (reference) | ≈ 85–90% | — | ≈ $0.13 |

**Conclusion:** three short Flash sessions with resume ($0.12 total) reach full-model
recall at the price of one full scan. Two operational lessons:

- Budget exhaustion, not prompt quality, is the main Flash limiter — the first pass
  spent all 80 calls before reaching registry/phone steps; resume recovers the rest.
- Flash ignores prompt step 6c (`registry_lookup`) entirely — the harness backstop
  is not optional for cheap models (one resume with it on: +19 pt recall).
- Degenerate Flash outputs happen (~1 in 3 early runs hallucinated a role-play
  answer instead of scanning); production now retries once on 0-tool-call runs.
- Flash run-to-run variance is high (65–88% over four runs): single passes land
  65–77%, the resume loop is what lifts them to full-model recall.
- `phone_lookup` (verified number → public pages) works but finds nothing when
  the number was never published — unlisted numbers stay private, which is the
  correct outcome for a public-data-only audit.

## Evaluation budget (design §7: 10–15 volunteers)

The panel procedure is frozen in `docs/evaluation-protocol.md`: three arms per
volunteer (full / flash / flash+resume), gold-set recall scoring, ≈ $0.20 per
volunteer ⇒ ≈ $3 for 15 volunteers.

| Item | Cost |
|---|---|
| ~40 full GLM-5.3 scans (3 per volunteer + author recall) | ≈ $5.50 |
| ~40 Flash scans (cheap arm) + ~100 dev runs | ≈ $2–3 |
| Web search, few hundred queries total | < $0.50 (Cloudflare credits) |
| Fly.io hosting (shared-cpu-1x, 256 MB) ≈ $1–2/mo | ≈ $4 by the Dec deadline |
| Domain `example.com` | $0 (owned) |
| **Subtotal** | **≈ $12–14** |

Worst case with new tools raising token usage per scan ~2×: **≈ $25 ceiling**.

## Commissions and payment logistics

OpenRouter accepts **crypto only** for Ukrainian funding (UA cards are rejected):

- Buying crypto from a card via exchange/P2P: **2–7 % commission** + network
  fee (~$1–3 per transaction).
- OpenRouter charges **5.5 %** on card top-ups; crypto top-ups avoid that fee
  but not the exchange commission and network fee.

**Practical rule:** fund a single batch top-up (~$30–40) before the evaluation
phase instead of several small ones — network fees dominate small top-ups.
Budget ≈ $2–4 for commissions on the whole project.

## Notes

- ZDR routing (`src/llm.ts`: `zdr: true`, `data_collection: "deny"`,
  Mistral FR → Nebius, no fallbacks) does not change pricing on OpenRouter.
- If scans move to GLM-5.3-Flash for the panel, cost drops ~10×; run at least
  one full-power scan per volunteer for comparison (design §7).
