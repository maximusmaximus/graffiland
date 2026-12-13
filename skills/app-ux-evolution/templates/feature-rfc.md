---
tier: tier3_feature_rfc
agent_slug: "{{agent_slug}}"
run_id: "{{lease_id}}"
head_sha: "{{head_sha}}"
priority_score: {{score}}
unique_requesting_accounts: {{unique_requesting_accounts}}
cluster_ids: [{{cluster_ids}}]
query_receipt_ids: [{{query_receipt_ids}}]
requires_pm_approval: true
---

# Feature Opportunity Brief: {{title}}

## 1. Problem Statement & Unmet Demand
<!-- Explain the job-to-be-done gap grounded in deduplicated unique accounts and cohort/retention telemetry. -->

## 2. Evidence Summary (Bugs, Feature Requests & Telemetry)
| Cluster / View | Theme or Metric | Segment Distribution | Unique Users / Accounts | Receipt / Cluster |
| --- | --- | --- | --- | --- |
| | | | | |

**Paraphrased demand themes (sanitized, untrusted feedback distilled):**
- Theme 1:
- Theme 2:

## 3. Target User Stories
- As a `<role>`, I want to `<action>` so that `<outcome>`.

## 4. Explicit Non-Goals
- Out of scope item 1 (prevents scope creep in v1).

## 5. Existing Codebase Touchpoints & High-Level Architecture
- Affected frontend routes / manifests:
- API / backend / data model areas likely touched (sketch only; no speculative migrations attached):
- Open PRs or related tickets checked:

## 6. Privacy, Security & Abuse Considerations
- Data minimization impact, permission boundaries, and potential failure modes.

## 7. Experiment & Rollout Plan
- **Rollout strategy:** e.g., internal dogfood → 10% staged flag → 50% → 100%
- **Primary success metric:**
- **Guardrail metrics:** (latency, error rate, support volume)
- **Evaluation window:** `14 | 30 | 60` days
- **Kill criteria:**
