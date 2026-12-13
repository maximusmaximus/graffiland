## Summary
<!-- 2–3 plain sentences explaining what user friction or bug this draft fixes and why. -->

## Verified Evidence

| Signal | Metric / Count | Window | Sample (`n`) | Receipt / Cluster ID |
| --- | --- | --- | --- | --- |
| Telemetry | `<!-- e.g., rage_clicks +42% -->` | `<!-- YYYY-MM-DD..YYYY-MM-DD -->` | `<!-- n -->` | `<!-- rcpt_... -->` |
| User Feedback | `<!-- e.g., 14 bugs (11 accounts) -->` | `<!-- 14d -->` | `<!-- 11 -->` | `<!-- clst_... -->` |

**Priority Score:** `{{score}}` (`R={{reach}} · I={{impact}} · C={{confidence}} · S={{severity}} · E={{effort}} · Novelty={{novelty_factor}} · Churn={{churn_factor}}`)

## UX Change & Design-System Compliance
- **Affected routes:** `{{affected_routes}}`
- **Reused components:** `{{components_reused}}`
- **Reused semantic tokens:** `{{design_tokens_reused}}`
- **New runtime dependencies:** None
- **UI states checked:** Loading / Empty / Error / Populated / Disabled
- **Accessibility:** Keyboard navigation, visible focus ring, contrast, ARIA labels verified

## Visual Diff & Preview
<!-- Populated automatically by CI before notifying reviewers. -->
- Preview URL: _pending CI_
- Desktop (1440×900) & Mobile (375×812) Light/Dark diffs: _pending CI_
- Axe a11y scan: _pending CI_

## Measurement Hypothesis & Rollback
- **Hypothesis:** Changing `<surface>` will `<increase|decrease>` `<primary_metric>` over `{{evaluation_window_days}}` days without regressing `<guardrail_metrics>`.
- **Rollback:** `git revert <merge_sha>` (no schema migrations or flag dependencies).

## Reviewer Actions (Feeds Decision Ledger)
If closing without merging, apply one structured rejection label so agents do not recycle this proposal:
`reject:intentional_tradeoff` · `reject:off_roadmap` · `reject:insufficient_evidence` · `reject:design_mismatch` · `reject:duplicate` · `reject:too_risky` · `reject:noisy_nitpick`

---
`Generated-By: agent/{{agent_slug}}` · `Agent-Run-ID: {{lease_id}}` · `Head-SHA: {{head_sha}}` · `Query-Receipts: {{query_receipt_ids}}`
