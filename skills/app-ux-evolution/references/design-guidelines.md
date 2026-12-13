# Design System & UX Quality Guidelines

## 1. Component & Token Reuse
- Always inspect `design_system_manifest` from `repo.get_context_manifests` before writing JSX/CSS.
- Reuse existing semantic tokens for color, spacing, radius, elevation, and typography. Do not introduce raw hex colors, arbitrary pixel overrides, or one-off CSS utility stacks when a token or primitive exists.
- Never import components listed under `deprecated_components` in the manifest.
- In Tier-2 Interface RFCs, explicitly separate **Reused Primitives** from **Proposed New Primitives** and justify every new primitive.

## 2. Required UI State Matrix
Every changed interactive surface (Tier 1) or proposed interface (Tier 2) must explicitly account for all five states:

| State | Expectation |
| --- | --- |
| **Loading** | Stable skeleton or inline spinner preserving layout height (avoid CLS). |
| **Empty** | Plain explanation of why nothing is shown plus one clear primary next action. |
| **Error** | Actionable, human-readable message explaining what failed and how to retry—never a blank screen or raw stack trace. |
| **Populated** | Clear visual hierarchy, truncation/wrapping rules for long strings, tabular numerals for changing metrics. |
| **Disabled / Permission-Gated** | Clear explanation (tooltip or inline hint) of *why* the action is unavailable or restricted. |

## 3. WCAG 2.2 AA Baseline Checklist
- Semantic native elements (`<button>`, `<a href>`, `<label for>`, landmark regions) over clickable `<div>`/`<span>`.
- Visible keyboard focus rings (`:focus-visible`) and logical tab order with no keyboard traps.
- Text contrast `>= 4.5:1` (normal text) and `>= 3:1` (large text & UI controls/borders).
- Icon-only buttons include concise `aria-label`; live toast/error feedback uses `aria-live="polite"` or `role="alert"`.
- Target sizes at least `24x24px` (prefer `40–44px` on touch/mobile controls).
- Respect `prefers-reduced-motion` for transitions and animations.

## 4. Responsive Verification
- Confirm no horizontal page overflow or clipped modals at mobile (`375x812`), tablet (`768x1024`), and desktop (`1440x900`) viewports, in both light and dark themes when supported.
