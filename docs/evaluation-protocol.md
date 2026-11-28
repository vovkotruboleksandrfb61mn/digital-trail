# Evaluation protocol (frozen)

This pins the volunteer-panel evaluation before the first volunteer is scanned, so
results stay comparable across people and arms. Design basis: §7 of the footprint
audit design; costs from `docs/budget.md`.

## Panels and arms

10–15 volunteers. Per volunteer, three scans in a fixed order:

| Arm | Model | Config | Purpose |
|---|---|---|---|
| **A. full** | `glm-5.3` | `full` flags, single pass | Reference quality for this person |
| **B. flash** | `glm-5.3-flash` | `full` flags, single pass | Cheap-arm baseline |
| **C. flash+resume** | `glm-5.3-flash` | start as B, then resume until the agent stops finding new facts (max 2 resumes) | Does the resume loop close the gap to A? |

- Arms A and B run from the **same identity fixture** the volunteer verified in the
  bot; C reuses B's run directory (`--resume`), so C's findings include B's.
- Scan order within a volunteer is fixed (A → B → C) to keep audit logs
  attributable; the day-to-day order of volunteers is whatever recruitment allows.
- One arm set per volunteer is scanned on one day, on the same network/machine,
  to minimize drift between arms.

**Cost ceiling: ≈ $0.20 per volunteer** (A ≈ $0.13, B ≈ $0.03, C ≈ $0.03–0.05).
15 volunteers ⇒ ≈ $3 total for scans, well inside the evaluation budget.

## Identity verification and fixtures

- Volunteers verify through the bot (contact / email OTP / GitHub bio code);
  name-only verification is not accepted — at least one strong identifier.
- After the last arm, the volunteer exports their verified identifiers to the
  fixture file `data/reference/<alias>-identity.json` (kinds: phone, email,
  username, name; `method` records how each was verified). Files stay under
  `data/` (gitignored) — never in `runs/` or the repo.
- Consent: the bot's consent screen is the record; a volunteer may delete
  everything («Видалити все») and drop out at any point, and their numbers are
  excluded from aggregation.

## Gold sets

- Before scanning, the volunteer builds a gold set: 15–30 facts about themselves
  that ARE public somewhere online, with where they remember publishing them.
  Format: `ReferenceFact[]` (`src/eval/recall.ts`) — `id`, `fact`, `match`
  (alternatives as token lists), `out_of_scope` for facts the product
  deliberately does not chase.
- File: `data/reference/<alias>-facts.json` (gitignored, personal data).
- Scoring after each arm:
  `npx tsx scripts/recall.ts runs/<dir> data/reference/<alias>-facts.json`
- Also recorded per run: findings total, precision proxy (share of findings the
  volunteer marks «про мене» in the bot's rating flow), and surprise facts the
  volunteer did NOT remember publishing (design's "surprise rate").

## Metrics

Per arm, aggregated over volunteers:

- **Recall** (gold-set match, as above) — mean and per-volunteer spread.
- **Precision proxy** — fraction of rated findings marked «про мене».
- **Cost** — per-scan USD from `scan_end` stats.
- **Tool mix** — tool-call histogram from the audit log (per-model sanity).
- **Surprises** — count of confirmed findings the volunteer didn't know were
  public (interviewed right after arm A, before seeing B/C).

## Aggregation and publication rules

- Results are reported per arm; per-volunteer rows are anonymized (`v01…v15`).
- A volunteer's rows are dropped if fewer than 2 arms completed or the gold set
  has fewer than 10 in-scope facts.
- Junk-lead audit: `registeredLeads` and diagnostics.json are checked for
  third-party leakage; any leak is a bug report, not a data point.

## What disqualifies a run (re-run rules)

- Degenerate output (0 tool calls) — the bot retries automatically; for CLI arms,
  re-run and note the discard in the run log.
- Scan aborted mid-way (network/model outage) — resume where it stopped; a
  resumed run is valid for arm C, and for arm A/B re-run from scratch.
- Any manual intervention during a scan (answering the agent's questions,
  feeding it URLs) invalidates that run for scoring.
