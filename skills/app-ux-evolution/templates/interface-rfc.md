---
tier: tier2_interface_rfc
agent_slug: "{{agent_slug}}"
run_id: "{{lease_id}}"
head_sha: "{{head_sha}}"
feature_flag: "{{feature_flag_key}}"
priority_score: {{score}}
cluster_ids: [{{cluster_ids}}]
query_receipt_ids: [{{query_receipt_ids}}]
requires_design_approval: true
---

# Interface RFC: {{title}}

## 1. User Problem & Triangulated Evidence
<!-- Summarize funnel drop-offs, friction patterns, and paraphrased bug/feature cluster themes (no PII). -->

| Source | Finding | Window | Unique Users / Accounts | Receipt / Cluster |
| --- | --- | --- | --- | --- |
| Telemetry | | | | |
| Bugs / Feature Requests | | | | |

## 2. Proposed Interface & Interaction Flow
<!-- Wireframe (ASCII or Mermaid flowchart) showing layout hierarchy and user journey before vs. after. -->

## 3. UI State Completeness Matrix
- **Loading:**
- **Empty:**
- **Error:**
- **Populated:**
- **Disabled / Permission-Gated:**

## 4. Design System Audit
- **Reused primitives:**
- **Proposed new primitives (requires design-system sign-off):**

## 5. Accessibility & Responsive Plan
- Desktop (`1440×900`), tablet (`768×1024`), and mobile (`375×812`) adaptation notes.
- Keyboard order, screen-reader landmarks, focus restoration, and reduced-motion behavior.

## 6. Prototype & Rollout
- Feature flag: `{{feature_flag_key}}` (default `false`)
- Prototype / Storybook preview (fixture data only): `{{prototype_branch_url}}`
- Primary metric & `T+14d` / `T+30d` guardrails:
