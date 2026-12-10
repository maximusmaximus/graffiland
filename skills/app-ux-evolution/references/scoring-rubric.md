# Evidence-Weighted Scoring Rubric

Compute a transparent priority score for every candidate opportunity and record each input factor inside the submitted PR or RFC metadata.

```text
Score = ((Reach * Impact * Confidence * Severity) / Effort) * NoveltyFactor * ChurnFactor
```

## Factor Anchors

### Reach (`1` to `5`)
Measure distinct affected users (`unique_users`) over the active cadence window relative to active route/app users:
- `1` — Small niche segment clearing `min_affected_users` (`< 1%` of WAU)
- `2` — Noticeable cohort (`1% – 4.9%` of WAU)
- `3` — Core sub-flow (`5% – 14.9%` of WAU)
- `4` — Broad journey (`15% – 39.9%` of WAU)
- `5` — Critical shared chrome, onboarding, or `>= 40%` of WAU

### Impact (`0.5` to `3.0`)
Expected magnitude of improvement for affected users:
- `0.5` — Minor visual or wording clarity gain
- `1.0` — Moderate friction reduction (fewer misclicks or retries)
- `2.0` — Clear step-conversion, INP/LCP/CLS, or task-completion lift
- `3.0` — Unblocks users unable to complete a primary job-to-be-done

### Confidence (`0.3` to `1.0`)
Reward triangulation across independent signals:
- `0.3` — Single qualitative cluster with `< 5` unique accounts *or* borderline noisy metric
- `0.7` — Strong single signal (statistically meaningful telemetry delta *or* `>= 5` unique accounts reporting the same issue)
- `1.0` — Triangulated: telemetry signal **and** matching bug/feature cluster (plus reproducible code path confirmed in `HEAD`)

### Severity (`1.0` to `3.0`)
- `1.0` — Net-new feature request or convenience enhancement
- `1.2` — Moderate UX polish or discoverability gap
- `2.0` — High friction, repeated validation loop, broken responsive state, or major bug with workaround
- `3.0` — Broken primary flow, post-release crash spike, or WCAG 2.2 A/AA blocker (keyboard trap, missing focus, broken label)

### Effort (`1`, `2`, `4`, `8`)
- `1` (XS) — Copy, ARIA attribute, focus state, spacing token, empty/error text (`<= 50` lines, 1–2 files)
- `2` (S) — Scoped UI state fix, form hint/validation clarity, responsive layout repair (`<= 300` lines, `<= 6` files)
- `4` (M) — New screen section, redesigned multi-step view, or flagged interactive prototype (Tier 2)
- `8` (L) — Net-new capability spanning backend, data model, and UI journeys (Tier 3)

### Multipliers
- **NoveltyFactor:**
  - `1.0` — Not previously proposed.
  - `0.1` — Previously rejected in the Decision Ledger and evidence has grown `< 2.0x`.
  - `0.8` — Previously rejected, *but* unique reporters or affected users increased `>= 2.0x` (explicitly cite the prior proposal and what changed).
  - `0.0` — Open PR, active `in_progress` ticket, or peer agent claim lock already covers this item (exclude).
- **ChurnFactor:**
  - `1.0` — Primary route unchanged during cooldown window (default 14 days), **or** issue is a verified regression introduced by the recent change.
  - `0.4` — Primary route changed recently and this is non-regression polish (avoid oscillating UI).

## Tie-Breakers (In Order)
1. Verified regression introduced by the latest release.
2. Accessibility (WCAG 2.2 AA) defect.
3. Distinct paying/retained accounts affected (`unique_accounts`).
4. Smaller diff size / easier rollback.
