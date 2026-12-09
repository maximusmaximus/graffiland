# 🛡️ SPRAY.LAND God-Mode Admin Portal — Technical Specification (`admin.spray.land`)

> **Isolated, zero-trust operator console & read-only Ops MCP server** for SPRAY.LAND — built as a standalone Vite bundle (`dist/admin/index.html`) so public `spray.land` visitors never download admin UI assets.

- 🌐 **Production Origin**: `https://admin.spray.land` *(same-origin API calls to `/api/admin/v2/*` and `/api/admin/*`)*
- 🔌 **Read-Only Ops MCP**: `POST https://api.spray.land/api/admin/mcp` *(JSON-RPC 2.0 · protocol `2025-03-26`)*
- 📖 **Operator Setup & Full Feature Guide**: [`docs/ADMIN_PORTAL_SETUP.md`](../../../docs/ADMIN_PORTAL_SETUP.md)
- 🏠 **Root Project README**: [`README.md`](../../../README.md)
- 📦 **Schema Version**: `sprayland.admin.v1` · **Migrations**: `worker/migrations/0027_admin_god_mode.sql`, `worker/migrations/0028_admin_internal_notes.sql`
- 🚦 **Release Status**: **Phase 1 Live** *(Phases 2–4 queued on top of this core)*

---

## 📑 Table of Contents

1. [✨ At-a-Glance Spec Sheet](#-at-a-glance-spec-sheet)
2. [🏗️ System Architecture & File Map](#️-system-architecture--file-map)
3. [🛡️ 5-Layer Defense-in-Depth Security Spec](#️-5-layer-defense-in-depth-security-spec)
4. [🎭 RBAC Roles & Permission Matrix](#-rbac-roles--permission-matrix)
5. [🔑 Hardware Passkey Step-Up Auth Spec](#-hardware-passkey-step-up-auth-spec)
6. [🔒 Zero-Exposure Secret Denylist, PII Masking & Safe CSV](#-zero-exposure-secret-denylist-pii-masking--safe-csv)
7. [⛓️ Tamper-Evident SHA-256 Audit Chain Spec](#️-tamper-evident-sha-256-audit-chain-spec)
8. [🌐 Complete HTTP API Contract](#-complete-http-api-contract)
9. [🔌 Read-Only Ops MCP JSON-RPC 2.0 Spec](#-read-only-ops-mcp-json-rpc-20-spec)
10. [🗄️ D1 Database Schema & Domain Inventory](#️-d1-database-schema--domain-inventory)
11. [🌊 Action Stream & Cloudflare Basin Archival Spec](#-action-stream--cloudflare-basin-archival-spec)
12. [🧱 Edge Security Headers & CSP Policy](#-edge-security-headers--csp-policy)
13. [⚙️ Worker Secrets & Runtime Configuration](#️-worker-secrets--runtime-configuration)
14. [🧪 Local Development, Build & Test Commands](#-local-development-build--test-commands)
15. [🗺️ Phased Delivery Roadmap](#️-phased-delivery-roadmap)

---

## ✨ At-a-Glance Spec Sheet

| Specification | Value |
| :--- | :--- |
| 🖥️ **Admin Host** | `https://admin.spray.land` *(custom domain in `worker/wrangler.toml`)* |
| 📦 **Vite Entrypoint** | `client/admin/index.html` → `dist/admin/index.html` *(isolated chunk)* |
| 🔗 **API Routing Mode** | Same-origin relative paths (`ADMIN_API_BASE = ''`) — deliberately ignores `VITE_API_BASE` |
| 🧭 **UI Sections (Tabs)** | **8 tabs**: ⚡ Overview · 👤 Users 360° · 🗺️ Lands & Moderation *(4 subtabs)* · 🤖 AI Agents & MCP · 📡 Action Stream · 🗄️ Schema Vault · 🔐 RBAC & Audit Log · 📖 Operator Guide |
| ℹ️ **Inline `"i"` Popovers & Info Boxes** | Portal-mounted, viewport-clamped `"i"` icon popovers beside every heading, KPI, control, and Ops MCP item (`AdminInfoDot.jsx`, stay-open until dismissed) + optional global `ℹ️ Boxes: OFF/ON` banners (`AdminInfoBox.jsx`) |
| 🛒 **Entity Links & AI Prompt Cart** | Every `@username`, email, `0x` wallet, `GLAND-*` land, land name, agent name, `GLP-*` code, artwork, ID, hash & Ops MCP tool is hyperlinked (`AdminEntityLink.jsx`); clicking stages it in the persistent `🛒 Cart` to compile copy-ready AI agent prompts (`AdminCartDrawer.jsx`) |
| 💬 **Admin-Only Profiles & Notes** | 3-tab **User 360°** & **Land 360°** drawers with D1-persisted private admin comments (categories, severities, tags, pinning, edit, soft-delete) & status flags (`0028_admin_internal_notes.sql`) — strictly hidden from public APIs & Ops MCP bots |
| ⌨️ **Shortcuts** | `Ctrl+K` / `Cmd+K` Global Command Palette · `Esc` closes palette & User 360° drawer |
| 📱 **Mobile Support** | Responsive breakpoint `≤ 900px` switches sidebar to bottom emergency nav bar |
| ⏱️ **Auto-Refresh** | `10s`, `30s` *(default)*, or `Paused` on **Overview** and **Action Stream** |
| 🔐 **Edge Verification** | Cloudflare Access RS256 `Cf-Access-Jwt-Assertion` via Web Crypto + `/cdn-cgi/access/certs` JWKS (`10 min` cache, key-rotation retry, `±60s` clock skew) |
| 🎭 **RBAC Roles** | **6 seeded system roles** (`super_admin`, `ops_admin`, `feature_manager`, `trust_safety`, `analyst_readonly`, `support_agent`) + optional JIT `expires_at` |
| 🔑 **Step-Up Elevation** | WebAuthn ES256 Passkey (`rpId: spray.land`), `3 min` challenge TTL, `10 min` opaque `stp_...` token (SHA-256 hashed in D1, `sessionStorage`-only in browser) |
| 🔒 **Blocked Secret Columns** | **26 exact column names** + **8 substring patterns** scrubbed recursively (`maxDepth = 8`, cycle-safe) — even for `super_admin` |
| ⛓️ **Audit Log Integrity** | Append-only SHA-256 hash chain over **18 canonical pipe-delimited fields** starting at `GENESIS` |
| 🗄️ **D1 Schema Additions** | **7 admin tables** (`0027_admin_god_mode.sql` + `0028_admin_internal_notes.sql`) across **84 total D1 tables** classified into **11 domains** |
| 🔥 **Event Retention** | **30 days** hot in D1 `user_action_events` *(+30 day outage buffer = 60 days max when Cloudflare Basin is enabled)* |
| 🔌 **Ops MCP Server** | `sprayland-admin-ops-mcp` v`1.0.0` · **7 strictly read-only, PII-redacted tools** *(excludes private admin notes)* |
| 🌐 **Admin HTTP Endpoints** | **27** `/api/admin/v2/*` routes + **1** `/api/admin/mcp` route + **7** upgraded legacy `/api/admin/*` routes |

---

## 🏗️ System Architecture & File Map

```mermaid
flowchart LR
  subgraph Operators["👤 Human Operators & 🤖 Trusted Bots"]
    Human["Admin Browser / Phone\n(Google SSO + Hardware Passkey)"]
    Bot["Trusted Monitoring Bot\n(CF Access Service Token)"]
  end

  subgraph Edge["☁️ Cloudflare Edge"]
    Access["Cloudflare Access\n(Reusable Zero-Trust Policies)"]
    Assets["Workers Static Assets\n(dist/admin/index.html — isolated)"]
    Worker["Cloudflare Worker\n(worker/src/index.js)\nJWT · RBAC · Step-Up · Audit"]
  end

  subgraph Data["💾 Storage & Analytics"]
    D1["Cloudflare D1 (SQLite)\n84 Tables · 7 Admin Tables"]
    R2["Cloudflare R2\n(MEDIA_BUCKET · OG Caches)"]
    Basin["Cloudflare Basin Pipeline\n→ R2 Apache Iceberg (Optional)"]
  end

  Human -->|"1. SSO + MFA"| Access
  Access -->|"2. Cf-Access-Jwt-Assertion"| Assets
  Assets -->|"3. Same-origin /api/admin/v2/*"| Worker
  Bot -->|"CF-Access-Client-Id/Secret\nPOST api.spray.land/api/admin/mcp"| Access
  Access -->|"Service Auth JWT"| Worker
  Worker --> D1
  Worker --> R2
  Worker -->|"30-min Cron / Manual 500-row flush"| Basin
```

### 📂 Source File Map

| Path | Role |
| :--- | :--- |
| `client/admin/index.html` | Isolated HTML shell (`noindex, nofollow, noarchive, nosnippet`, `referrer=no-referrer`, Audiowide/Inter/JetBrains Mono fonts) |
| `client/src/admin/main.jsx` | Standalone React 19 entrypoint mounting `#admin-root` |
| `client/src/admin/AdminPortalApp.jsx` | Main 8-tab God-Mode console, Auth Gate, Command Palette (`Ctrl+K`), Passkey Step-Up timer, global `🛒 Cart` state & drawers |
| `client/src/admin/AdminInfoDot.jsx` | Portal-mounted (`createPortal`), viewport-clamped circular `"i"` button & stay-open popover with copyable code snippets |
| `client/src/admin/AdminEntityLink.jsx` | Hyperlinked entity token (`@username`, `0x` wallet, `GLAND-*`, agent, `GLP-*`, artwork, hash, tool) that toggles items into the AI Prompt Cart |
| `client/src/admin/AdminCartDrawer.jsx` | Slide-over **🛒 Agent Cart & Prompt Compiler** drawer (per-item notes, 6 presets, 3 modes, PII mask, optional private notes, JSON bundle export) |
| `client/src/admin/AdminProfileDrawers.jsx` | 3-tab **User 360°** & **Land 360°** profile drawers with editable admin status flags, tags, summaries & private internal staff comments |
| `client/src/admin/adminPromptCompiler.js` | Persistent cart store (`sprayland_admin_agent_cart_v1`), prompt templates, JSON-RPC 2.0 snippet generator, PII masking & token estimator |
| `client/src/admin/adminOpsMcpInfo.js` | Deep `"i"` popover specs for all 7 `🔌 Read-Only Ops MCP Server` tools, security spec pills, error codes, and UI element tips |
| `client/src/admin/AdminInfoBox.jsx` | Reusable, tone-coded, expandable `<aside role="note">` optional section info-box banner (`ℹ️ Boxes: OFF/ON`) |
| `client/src/admin/AdminGuideTab.jsx` | Embedded interactive, searchable **📖 Operator Guide** tab with live session status strip & 1-click tab jumps |
| `client/src/admin/adminGuideContent.js` | Single source of truth for section info-box copy, 6-role breakdown cards, and guide chapters |
| `client/src/admin/adminApi.js` | Same-origin `fetch` client, `sessionStorage` token helpers, WebAuthn assertion flow, notes/profile-meta API & CSV downloader |
| `client/src/admin/admin.css` | Standalone dark-neon glass design system (`#050811` base, responsive `≤ 900px` mobile bar, popovers, cart, notes & guide styles) |
| `client/src/components/AdminPanel.jsx` | Lightweight inline moderation panel inside desktop `spray.land` (kept bundle-isolated from `client/src/admin/`) |
| `shared/adminSecurity.mjs` | Zero-Node-builtin security library: RBAC matrix, column denylist, PII masking, CSV escaper, RS256 JWKS verifier, step-up sessions, SHA-256 audit chain, Basin exporter |
| `shared/adminService.mjs` | Zero-Node-builtin domain queries: Overview KPIs, Users 360°, Lands 360° & freeze, internal admin notes/metadata CRUD, queue rescue, Agents, Action Stream, RBAC, D1 schema |
| `shared/adminMcpService.mjs` | Strictly read-only JSON-RPC 2.0 handler & schemas for the 7 Ops MCP tools *(private admin notes strictly excluded)* |
| `worker/src/index.js` | Edge asset isolation, strict CSP headers, unified `requireAdminRequest` guard, `/api/admin/v2/*`, `/api/admin/mcp`, and legacy `/api/admin/*` routes |
| `worker/migrations/0027_admin_god_mode.sql` | Additive zero-downtime migration creating the 5 core admin tables, seeding 6 system roles, and backfilling non-dev legacy admins |
| `worker/migrations/0028_admin_internal_notes.sql` | Additive zero-downtime migration creating `admin_internal_notes` (soft-deletable private comments) & `admin_profile_metadata` (flags/tags/summary) |
| `tests/admin_god_mode_phase1.test.mjs` | End-to-end backend/Worker security suite (fail-closed allowlist, denylist, CSV escaping, RS256 JWT, RBAC, step-up, audit chain, Ops MCP, Basin flush) |
| `tests/admin_info_boxes_and_guide.test.mjs` | JSDOM UI & documentation integrity tests verifying section info boxes, toggle persistence, interactive guide, and inline `AdminPanel` boxes |
| `docs/ADMIN_PORTAL_SETUP.md` | Full operator setup runbook, walkthrough, incident playbooks, and troubleshooting guide |

---

## 🛡️ 5-Layer Defense-in-Depth Security Spec

1. **🌐 Layer 1 — Origin & Bundle Isolation**
   - Public `spray.land` bundle (`client/index.html`) never imports `client/src/admin/*`.
   - When `admin.spray.land` (or `/admin*`) is requested, `worker/src/index.js` checks Cloudflare Access *before* serving HTML and attaches `no-store`, `noindex`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Signal: search=no, ai-input=no, ai-train=no`, and a locked-down CSP.
2. **🪪 Layer 2 — Cryptographic Cloudflare Access RS256 Verification**
   - Enabled automatically once both `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` secrets exist.
   - Verifies `RSASSA-PKCS1-v1_5` (`SHA-256`) JWT signatures using Web Crypto against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`.
   - Rejects `alg: none`, wrong `iss`, wrong `aud` *(supports comma-separated multi-AUD)*, tampered payloads, or expired tokens (`±60s` clock skew). Caches JWKS for `10 min` with automatic retry on unknown `kid` rotation.
   - **Identity Binding**: If both a Google session JWT and a Cloudflare Access JWT are present, their lowercase emails **must match** — otherwise returns `403 IDENTITY_MISMATCH`.
   - **Service Token Isolation**: Service Tokens (`common_name` present without human email, or `non_identity@*`) are strictly rejected from all human `/api/admin/v2/*` and `/api/admin/*` routes (`403 SERVICE_TOKEN_MCP_ONLY`).
3. **🚫 Layer 3 — Fail-Closed Allowlist & Zero-Lockout RBAC**
   - No hardcoded fallback admin email exists in `worker/src/index.js` (`ADMIN_EMAILS` defaults to empty).
   - `server/config.mjs` also fails closed in production (`NODE_ENV=production`).
   - Migration `0027` backfills existing non-dev `users.is_admin = 1` rows (excluding `admin@graffiland.local`) as `super_admin` in `admin_role_assignments` so removing hardcoded defaults never locks out active operators.
4. **🔑 Layer 4 — Hardware Passkey Step-Up (`428 STEP_UP_REQUIRED`)**
   - High-risk mutations require an active WebAuthn assertion session (`X-Admin-Step-Up: stp_...`).
5. **⛓️ Layer 5 — Immutable Hash-Chained Audit Log + Hard Column Denylist**
   - Every privileged mutation, CSV export, Ops MCP tool call, step-up change, and unredacted User 360° lookup is appended to `admin_audit_log` with SHA-256 linkage, hashed client IP, and Cloudflare `cf-colo`.

---

## 🎭 RBAC Roles & Permission Matrix

Defined in `shared/adminSecurity.mjs` (`ADMIN_ROLE_DEFINITIONS`) and seeded into `admin_roles`.

- **Additive Stacking**: Users with multiple active assignments receive the **union** of permissions; highest `rank` sets `primaryRole`.
- **Implied Permissions** (`hasAdminPermission` — shared identically by both Worker guard and UI `can()` helper):
  - `*` → grants every permission.
  - `admin:moderate` → implies `admin:moderate:clear` *(so `ops_admin` and `trust_safety` can clear strikes in both UI & API)*.
  - `admin:users:read` → implies `admin:users:read_redacted`.
- **Safety Locks**:
  - Autonomous `agent:*` accounts **cannot** be granted admin roles (`400`).
  - Revoking the **very last** active `super_admin` (when no other email is in `ADMIN_EMAILS`) is blocked (`409`).
  - Every role grant requires a mandatory `reason` (`≥ 3` characters, max `280`).
  - JIT expiry supports `1` to `8,760` hours (`365` days); UI presets offer **Permanent**, **4h**, **24h**, **7d**, and **30d**.

| Role Slug | Rank | Label | Seeded Permission Strings |
| :--- | :---: | :--- | :--- |
| `super_admin` | `100` | 👑 Super Admin (God Mode) | `*` *(full access + RBAC grant/revoke with Passkey step-up)* |
| `ops_admin` | `80` | ⚙️ Operations Admin | `admin:read`, `admin:users:read`, `admin:lands:read`, `admin:lands:write`, `admin:moderate`, `admin:notes:write`, `admin:queue:rescue`, `admin:media:offload`, `admin:agents:read`, `admin:actions:read`, `admin:schema:read`, `admin:audit:read`, `admin:ops_mcp:read`, `admin:flags:kill_switch` |
| `feature_manager` | `60` | 🚩 Feature Manager | `admin:read`, `admin:users:read`, `admin:notes:write`, `admin:actions:read`, `admin:flags:read`, `admin:flags:write`, `admin:groups:write` |
| `trust_safety` | `55` | 🛡️ Trust & Safety | `admin:read`, `admin:users:read`, `admin:lands:read`, `admin:lands:write`, `admin:moderate`, `admin:notes:write`, `admin:agents:read`, `admin:actions:read`, `admin:audit:read` |
| `analyst_readonly` | `40` | 📊 Analyst (Read-Only) | `admin:read`, `admin:users:read_redacted`, `admin:lands:read`, `admin:agents:read`, `admin:actions:read`, `admin:schema:read`, `admin:ops_mcp:read` *(read-only: cannot post notes)* |
| `support_agent` | `30` | 🎧 Support Agent | `admin:read`, `admin:users:read`, `admin:lands:read`, `admin:notes:write`, `admin:moderate:clear`, `admin:queue:rescue`, `admin:actions:read` |

---

## 🔑 Hardware Passkey Step-Up Auth Spec

| Property | Specification |
| :--- | :--- |
| **Algorithm / Standard** | WebAuthn (`PublicKeyCredential`) ES256 via `shared/passkeyService.mjs` (`user_passkeys`) |
| **Relying Party ID (`rpId`)** | Matches stored credential `rpId`; falls back to parent apex `spray.land` on `admin.spray.land` so existing `spray.land` Passkeys work seamlessly |
| **Assertion Challenge TTL** | `3 minutes` (`180,000 ms`), single-use, purpose `admin_step_up` |
| **Elevated Token Format** | `stp_<32-byte-crypto-random-base64url>` |
| **Default Session TTL** | `10 minutes` (`600,000 ms`; server clamps allowed range `30s` – `30m`) |
| **Browser Storage** | `window.sessionStorage` **only** (`sprayland_admin_stepup_token` & `sprayland_admin_stepup_exp`) — cleared automatically on tab close, expiry, sign-out, or `428` response |
| **Database Storage** | **SHA-256 hex hash only** in `admin_step_up_sessions.token_hash` (never plaintext) |
| **Request Header** | `X-Admin-Step-Up: stp_...` |
| **Missing / Expired Response** | `HTTP 428` `{ error, code: "STEP_UP_REQUIRED", reason, hasPasskey }` |
| **Currently Enforced On** | `POST /api/admin/v2/rbac/grant` · `POST /api/admin/v2/rbac/revoke` |

---

## 🔒 Zero-Exposure Secret Denylist, PII Masking & Safe CSV

### 1. Hard Zero-Exposure Denylist (`shared/adminSecurity.mjs`)
Stripped recursively (`scrubForbiddenAdminFields`, `maxDepth = 8`, cycle-safe `[circular]` / `[truncated]`) across all admin JSON responses, `before_json`/`after_json`/`meta_json` audit snapshots, Ops MCP responses, and CSV exports — **even for `super_admin`**.

- **26 Exact Blocked Keys** *(case-insensitive)*:
  `encrypted_wallet_json`, `encryptedwalletjson`, `challenge`, `challenge_nonce`, `vapid_private_key`, `private_key`, `private_key_pem`, `private_key_jwk`, `privatekey`, `session_secret`, `wallet_encryption_key`, `pin_master_kek`, `pinata_jwt`, `oauth_token`, `access_token`, `refresh_token`, `password`, `password_hash`, `api_secret`, `client_secret`, `token_hash`, `room_key_secret`, `wrapped_key`, `auth_secret`, `p256dh`, `push_auth`
- **8 Blocked Substring Patterns**:
  `encrypted_wallet`, `private_key`, `password_hash`, `session_secret`, `client_secret`, `oauth_token`, `refresh_token`, `token_hash`

### 2. PII Redaction Rules
Applied automatically when caller lacks `admin:users:read`, when `?redact=1` is passed, and **always** on Ops MCP:
- **Email** (`redactEmail`): Keeps first `≤ 2` local characters + full domain (`alice@spray.land` → `al***@spray.land`).
- **EVM Wallet** (`redactWallet`): Keeps first 6 + last 4 chars (`0x1234…abcd`).

### 3. Formula-Injection-Hardened CSV (`rowsToSafeCsv`)
- Drops any column matching `isForbiddenAdminColumn()`.
- Any cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r` is prefixed with a literal single quote (`'`) before RFC 4180 quoting so Excel/Sheets cannot execute formulas.
- Returned with `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment`, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff`.

---

## ⛓️ Tamper-Evident SHA-256 Audit Chain Spec

Every row in `admin_audit_log` stores a monotonically incremented `seq`, `prev_hash` (`"GENESIS"` for `seq = 1`), and `entry_hash = SHA-256(canonical_payload)`.

**Canonical 18-field pipe-delimited (`|`) payload** (`computeAuditEntryHash`):
```text
seq|prev_hash|created_at|actor_user_id|actor_email|actor_type|actor_role|access_mode|step_up_id|action|target_type|target_id|reason|status|row_count|before_json|after_json|meta_json
```
*(JSON fields are scrubbed via `scrubForbiddenAdminFields` and safely truncated at `4,096` chars.)*

### 🧾 Logged Audit Action Catalog

| Action Name | Trigger |
| :--- | :--- |
| `admin:step_up_elevate` | Passkey step-up verified *(or failed with `status: "error"`)* |
| `admin:step_up_revoke` | Elevated Passkey session manually locked early |
| `user:view_360` | Unredacted User 360° dossier opened |
| `land:freeze` / `land:unfreeze` | Parcel `freeze_placements` toggled *(includes `before`/`after`)* |
| `land:purge_og_cache` | Edge OG preview cache purged for a parcel |
| `queue:cancel_signature_request` | Stuck pending signature request cancelled & bell cleared |
| `moderation:sculpture_hide` / `unhide` | 3D artwork visibility toggled *(+ OG cache purge)* |
| `moderation:abuse_clear` | Actor abuse strikes / cooldown cleared |
| `moderation:abuse_mute` | Actor manually muted *(default 24h, +5 strikes, ticker off)* |
| `media:offload_batch` | Legacy D1 media offloaded to R2 + expired staged blobs pruned |
| `export:user_actions_csv` | Unified action stream downloaded as CSV *(with `row_count`)* |
| `basin:manual_flush` | Manual 500-row flush pushed to Cloudflare Basin pipeline |
| `rbac:grant_role` / `rbac:revoke_role` | Admin RBAC role granted or revoked *(always includes `step_up_id`)* |
| `note:create` / `note:update` / `note:delete` | Private admin-only comment added, edited/pinned, or soft-deleted on a user or land |
| `profile_meta:update` | Admin-only status flag, tags, or internal summary updated on a user or land |
| `ops_mcp:<toolName>` | Every `tools/call` invocation on `POST /api/admin/mcp` |

---

## 🌐 Complete HTTP API Contract

### V2 Admin Console Endpoints (`/api/admin/v2/*`)

| Method | Path | Permission | Step-Up | Key Params / Body |
| :--- | :--- | :--- | :---: | :--- |
| `GET` | `/api/admin/v2/me` | `admin:read` | — | Returns `user`, `rbac`, `security`, `runtime`, `opsMcpTools` |
| `POST` | `/api/admin/v2/auth/step-up/options` | `admin:read` | — | Starts 3-min WebAuthn challenge (`rpId: spray.land`) |
| `POST` | `/api/admin/v2/auth/step-up/verify` | `admin:read` | — | Body: `{ challenge, assertion }` → returns `stepUp.token` (`10m`) |
| `POST` | `/api/admin/v2/auth/step-up/revoke` | `admin:read` | — | Header: `X-Admin-Step-Up` → revokes active token |
| `GET` | `/api/admin/v2/overview` | `admin:read` | — | KPIs, security posture, 24h top actions, 14d funnel, health, 8 latest audit rows |
| `GET` | `/api/admin/v2/users` | `admin:users:read_redacted` | — | `?q=&filter=all\|humans\|admins\|agents\|passkeys\|muted&limit=40&offset=0&redact=1` *(max `150`)* |
| `GET` | `/api/admin/v2/users/:userId` | `admin:users:read_redacted` | — | `?redact=1` — unredacted views audit `user:view_360` |
| `GET` | `/api/admin/v2/lands` | `admin:lands:read` | — | `?q=&filter=all\|frozen\|pending_queue\|has_hidden&limit=40&offset=0` *(includes `notesCount` & `flagStatus`)* |
| `GET` | `/api/admin/v2/lands/:parcelId` | `admin:lands:read` | — | Full Land 360° dossier + volume, settings, artworks, queue, actions, `adminMeta` & `internalNotes` |
| `GET` | `/api/admin/v2/notes` | `admin:read` | — | `?targetType=user\|land&targetId=&limit=80` — private admin-only comments *(pinned first)* |
| `POST` | `/api/admin/v2/notes` | `admin:notes:write` | — | Body: `{ targetType, targetId, category, severity, body, tags?, pinned? }` *(max 2,000 chars)* |
| `PATCH` | `/api/admin/v2/notes/:noteId` | `admin:notes:write` | — | Edit note body/category/severity/tags or toggle `pinned` *(author or `admin:moderate`)* |
| `DELETE` | `/api/admin/v2/notes/:noteId` | `admin:notes:write` | — | Soft-deletes note (`deleted_at` / `deleted_by`) & audits `note:delete` |
| `PUT` | `/api/admin/v2/profile-meta` | `admin:notes:write` | — | Body: `{ targetType, targetId, flagStatus, tags?, internalSummary? }` *(max 500 chars)* |
| `POST` | `/api/admin/v2/lands/:parcelId/freeze` | `admin:lands:write` | — | Body: `{ frozen: boolean, reason?: string }` *(reason max 240 chars)* |
| `POST` | `/api/admin/v2/lands/:parcelId/purge-og` | `admin:lands:write` | — | Invalidates parcel OG image cache at Cloudflare edge |
| `GET` | `/api/admin/v2/queue/signatures` | `admin:lands:read` | — | `?status=pending\|cancelled\|executed\|rejected\|all&parcelId=&limit=80` |
| `POST` | `/api/admin/v2/queue/signatures/:id/cancel` | `admin:queue:rescue` | — | Body: `{ reason?: string }` — cancels stuck request & purges OG |
| `GET` | `/api/admin/v2/agents` | `admin:agents:read` | — | `?q=&limit=50` — returns `{ accounts, pairings }` *(wallets masked if redacted)* |
| `GET` | `/api/admin/v2/actions` | `admin:actions:read` | — | `?category=&action=&userId=&parcelId=&status=&actorType=&sinceHours=0&limit=80&offset=0&format=csv` |
| `POST` | `/api/admin/v2/actions/flush-basin` | `admin:media:offload` | — | Pushes up to `500` unexported `user_action_events` to Basin pipeline |
| `GET` | `/api/admin/v2/schema` | `admin:schema:read` | — | `?counts=0` skips live `COUNT(*)` queries; flags vault-blocked columns |
| `GET` | `/api/admin/v2/rbac` | `admin:audit:read` | — | Returns all 6 system roles + up to 200 role assignments |
| `POST` | `/api/admin/v2/rbac/grant` | `*` | **🔑 YES** | Body: `{ targetIdentifier, roleSlug, reason, expiresInHours? }` |
| `POST` | `/api/admin/v2/rbac/revoke` | `*` | **🔑 YES** | Body: `{ assignmentId, reason? }` *(blocks last `super_admin`)* |
| `GET` | `/api/admin/v2/audit` | `admin:audit:read` | — | `?action=&actor=&targetType=&targetId=&limit=60&offset=0&format=csv` |
| `GET` | `/api/admin/v2/audit/verify` | `admin:audit:read` | — | `?limit=500` — verifies SHA-256 linkage & reports any broken `seq` |

### Upgraded Legacy Admin Endpoints (`/api/admin/*`)
*(Shared by both `admin.spray.land` and the inline `AdminPanel.jsx`; upgraded to enforce unified Cloudflare Access + RBAC + Audit Log.)*

| Method | Path | Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/metrics` | `admin:read` | Operational health report + 14-day client telemetry funnel |
| `GET` | `/api/admin/abuse` | `admin:read` | Active progressive-slowdown summary (L1/L2/L3) & flagged actors |
| `POST` | `/api/admin/abuse/clear` | `admin:moderate:clear` | Body: `{ actorKey, note? }` — clears strikes & active cooldown |
| `POST` | `/api/admin/abuse/mute` | `admin:moderate` | Body: `{ actorKey, durationHours=24, suppressTicker=true, addStrikes=5, note? }` |
| `POST` | `/api/admin/media/offload-batch` | `admin:media:offload` | Body: `{ maxRows=25 }` *(clamped `1..50`)* — migrates D1 blobs to R2 + prunes ≤100 staged blobs |
| `GET` | `/api/admin/sculptures` | `admin:read` | Full sculpture catalog with admin moderation fields |
| `POST` | `/api/admin/sculptures/:id/visibility` | `admin:moderate` | Body: `{ hidden: boolean, reason? }` *(max 160 chars)* — soft-hide/unhide + OG purge |

### 🚨 Common Error Codes

| HTTP | Code | Meaning |
| :---: | :--- | :--- |
| `401` | `CF_ACCESS_REQUIRED` | Missing, expired, or invalid `Cf-Access-Jwt-Assertion` JWT |
| `403` | `IDENTITY_MISMATCH` | Google session email differs from verified Cloudflare Access email |
| `403` | `SERVICE_TOKEN_MCP_ONLY` | Access Service Token attempted to call a human `/api/admin/v2/*` route |
| `403` | `INSUFFICIENT_ROLE` | Caller's RBAC roles do not satisfy the route's required permission |
| `409` | *(conflict)* | Blocked attempt to revoke the very last active `super_admin` |
| `428` | `STEP_UP_REQUIRED` | Missing, expired, or revoked `X-Admin-Step-Up` Passkey token |
| `502` | *(upstream)* | Cloudflare Basin pipeline ingest returned non-2xx HTTP status |
| `503` | `CF_ACCESS_NOT_CONFIGURED` | `/api/admin/mcp` stays disabled until Access secrets are configured |

---

## 🔌 Read-Only Ops MCP JSON-RPC 2.0 Spec

- **Endpoint**: `POST https://api.spray.land/api/admin/mcp`
- **Protocol**: `2025-03-26` · **Server**: `sprayland-admin-ops-mcp` v`1.0.0`
- **Methods**: `initialize` · `ping` · `notifications/initialized` · `tools/list` · `tools/call`
- **Annotations**: Every tool sets `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`. Unknown or mutating tool names return JSON-RPC error `-32602`.
- **Auth Headers** *(Service Token stored in vault — never committed)*:
  ```text
  CF-Access-Client-Id: <CLIENT_ID>
  CF-Access-Client-Secret: <CLIENT_SECRET>
  ```

| Tool Name | Arguments (`additionalProperties: false`) | Output Summary |
| :--- | :--- | :--- |
| `admin_overview_stats` | `{}` | Live platform KPIs, probe health, posture, top 24h actions, audit chain status |
| `admin_search_users` | `{ query?, filter?: all\|admins\|humans\|agents\|muted\|passkeys, limit?: 1..50 (20) }` | **PII-redacted** user directory matches |
| `admin_user_summary` | `{ userId }` *(required)* | **PII-redacted** User 360° dossier |
| `admin_search_lands` | `{ query?, filter?: all\|frozen\|pending_queue\|has_hidden, limit?: 1..50 (25) }` | Virtual land stats, freeze flags, queue depth |
| `admin_recent_actions` | `{ category?, action?, parcelId?, status?, sinceHours?: 0..720 (24), limit?: 1..100 (40) }` | Tail of `user_action_events` |
| `admin_abuse_and_queue_report` | `{ parcelId?, limit?: 1..100 (40) }` | Combined abuse strikes/mutes + pending signature queue |
| `admin_audit_log_tail` | `{ action?, limit?: 1..100 (25), verifyChain?: boolean (true) }` | Recent `admin_audit_log` rows + optional 300-row SHA-256 verification |

---

## 🗄️ D1 Database Schema & Domain Inventory

Added by **`worker/migrations/0027_admin_god_mode.sql`** and **`worker/migrations/0028_admin_internal_notes.sql`** (idempotent, zero-downtime):

| Table | Primary Key | Key Columns & Purpose | Indexes |
| :--- | :--- | :--- | :--- |
| `admin_roles` | `slug` | `label`, `description`, `permissions_json`, `is_system` — 6 seeded system roles | *(PK only)* |
| `admin_role_assignments` | `id` (`arole_...` / `backfill-super-...`) | `user_id`, `role_slug` *(FK → `admin_roles`)*, `granted_by`, `reason`, `expires_at`, `revoked_at`, `revoked_by`, `created_at` | `idx_admin_role_assign_user`, `idx_admin_role_assign_role` |
| `admin_step_up_sessions` | `id` (`stepup_...`) | `token_hash` *(UNIQUE SHA-256)*, `user_id`, `credential_id`, `scope`, `expires_at`, `revoked_at`, `created_at` | `idx_admin_step_up_user_exp` |
| `admin_audit_log` | `id` (`aud_...`) | `seq`, `actor_user_id`, `actor_email`, `actor_type`, `actor_role`, `access_mode`, `step_up_id`, `action`, `target_type`, `target_id`, `reason`, `status`, `before_json`, `after_json`, `meta_json`, `row_count`, `ip_hash`, `cf_colo`, `prev_hash`, `entry_hash`, `created_at` | `idx_admin_audit_created`, `idx_admin_audit_actor`, `idx_admin_audit_action`, `idx_admin_audit_target` |
| `user_action_events` | `id` (`act_...`) | `ts_ms`, `user_id`, `agent_id`, `actor_label`, `actor_type`, `session_id`, `action`, `category`, `parcel_id`, `sculpture_id`, `status`, `latency_ms`, `device_class`, `country`, `cf_colo`, `geohash_6`, `meta_json`, `basin_exported_at`, `created_at` | `idx_user_action_events_ts`, `_user_ts`, `_parcel_ts`, `_cat_ts`, `_basin` |
| `admin_internal_notes` | `id` (`anote_...`) | `target_type` (`user`\|`land`), `target_id`, `author_user_id`, `author_email`, `author_label`, `category`, `severity`, `body`, `tags_json`, `pinned`, `deleted_at`, `deleted_by`, `created_at`, `updated_at` — private admin-only comments | `idx_admin_notes_target`, `idx_admin_notes_author` |
| `admin_profile_metadata` | `(target_type, target_id)` | `flag_status`, `tags_json`, `internal_summary`, `updated_by`, `updated_by_label`, `updated_at` — admin-only status flags & tags | `idx_admin_profile_meta_flag` |

### 🗂️ 11 Auto-Classified Schema Domains (`84` total tables in `worker/schema.sql`)
`Admin, RBAC & Audit` · `Abuse & Security` · `Identity & Users` · `AI Agents & MCP` · `Governance & DAOs` · `Commerce & Deeds` · `Social & Chat` · `3D Artworks & Media` · `Interactive Primitives` · `Lands & Spatial` · `Telemetry & Ops` *(fallback: `Other`)*.

---

## 🌊 Action Stream & Cloudflare Basin Archival Spec

- **Live Instrumented Event Emitters** (`worker/src/index.js` — populates all 6 Action Stream dropdown categories):
  - `auth` → `auth.google_login`
  - `mcp` → `mcp.<toolName>` *(records `readOnly` flag, target `parcelId` / `sculptureId`, `ok` vs `error`)*
  - `approval` → `approval.mobile_sign`, `approval.agent_sign`
  - `land` → `land.claim`, `land.volume_update`, `land.checkin`, `land.settings_update`
  - `sculpture` → `sculpture.publish`, `sculpture.visibility_update`, `sculpture.edit`, `sculpture.transfer`
  - `moderation` → `moderation.land_freeze`, `moderation.land_unfreeze`, `moderation.queue_cancel`, `moderation.abuse_clear`, `moderation.abuse_mute`, `moderation.sculpture_hide`, `moderation.sculpture_unhide` *(`actorType: "admin"`)*
- **Hot Retention**: `30 days` (`ADMIN_ACTION_RETENTION_DAYS = 30`).
- **Basin Outage Buffer**: When `BASIN_PIPELINE_ENDPOINT` is configured, rows older than 30 days are pruned **only** after `basin_exported_at != ''`, with a hard `60-day` (`2 × retentionDays`) cap if the pipeline stays unreachable.
- **Ingest Format**: `POST` JSON array of `sprayland.admin.v1` event objects (`Content-Type: application/json`, optional `Authorization: Bearer <BASIN_PIPELINE_TOKEN>`, `User-Agent: sprayland-basin-exporter/1.0`). Batch size: `200` default, `500` via manual flush, max `1,000`; checkpoints stamped in `60`-ID chunks to stay within D1 SQL parameter limits.

---

## 🧱 Edge Security Headers & CSP Policy

Served by `worker/src/index.js` on all `admin.spray.land` HTML responses (and `/admin*`):

| Header | Value |
| :--- | :--- |
| `Cache-Control` | `no-store, max-age=0` |
| `X-Robots-Tag` | `noindex, nofollow, noarchive` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Content-Signal` | `search=no, ai-input=no, ai-train=no` |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' https://accounts.google.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' https://api.spray.land https://spray.land https://admin.spray.land https://accounts.google.com https://cloudflareinsights.com; frame-src https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |

---

## ⚙️ Worker Secrets & Runtime Configuration

All secrets are stored exclusively via `npx wrangler secret put <NAME> --config worker/wrangler.toml` (never committed):

| Secret / Var | Required? | Purpose |
| :--- | :---: | :--- |
| `ADMIN_EMAILS` | **Bootstrap** | Comma-separated lowercase allowlist of `super_admin` emails *(empty by default — fails closed)* |
| `CF_ACCESS_TEAM_DOMAIN` | **Prod Zero-Trust** | Team domain (`<team>.cloudflareaccess.com` or `<team>`) for JWKS fetching |
| `CF_ACCESS_AUD` | **Prod Zero-Trust** | One or more comma-separated Cloudflare Access Application Audience (`AUD`) tags |
| `ADMIN_MCP_SERVICE_CLIENT_IDS` | Optional | Comma-separated allowlist restricting which Access Service Token `common_name` / Client IDs may call `/api/admin/mcp` |
| `BASIN_PIPELINE_ENDPOINT` | Optional | Cloudflare Basin Pipelines HTTP ingest URL for R2 Iceberg archival |
| `BASIN_PIPELINE_TOKEN` | Optional | Bearer token attached to Basin pipeline `POST` requests |
| `SESSION_SECRET` | Required | Signs app session JWTs & salts hashed admin client IPs (`ip_hash`) |
| `GOOGLE_CLIENT_ID` | Required | Google Identity Services SSO client ID rendered on the admin Auth Gate |

---

## 🧪 Local Development, Build & Test Commands

```bash
# 💻 Start local dev server + Vite (access admin at https://localhost:5173/admin/)
npm run dev

# 🏗️ Build isolated production bundle (outputs dist/index.html + dist/admin/index.html)
npm run build:pages

# 🧪 Run Phase 1 Admin security & Worker backend tests
node --test tests/admin_god_mode_phase1.test.mjs

# 🧩 Run Admin info boxes & Operator Guide UI/doc tests
node --test tests/admin_info_boxes_and_guide.test.mjs

# 🧹 Lint & TypeScript check
npm run lint
npm run typecheck
```

---

## 🗺️ Phased Delivery Roadmap

| Phase | Status | Highlights |
| :--- | :---: | :--- |
| **Phase 1 — Hardened Foundation & 360° Ops** | ✅ **Live** | Isolated `admin.spray.land`, fail-closed `ADMIN_EMAILS`, Cloudflare Access RS256 JWT, 6-role RBAC + JIT grants, Passkey step-up, SHA-256 audit chain, 26-column secret denylist, Users 360°, Lands/Queue/Art/Abuse ops, Action Stream + Basin hook, Schema Vault, 7-tool Ops MCP, section info boxes & embedded Operator Guide |
| **Phase 2 — Feature Groups & Flagship** | 🔜 Planned | Manual & dynamic D1 user cohorts, time-boxed beta trials, Cloudflare Flagship edge flags, A/B splits, global kill switches, `"Why?"` evaluation debugger |
| **Phase 3 — Visual Query & SQL Workbench** | 🔜 Planned | No-SQL visual query builder, guarded read-only `SELECT` SQL workbench with denylist rewrite, inline charts, async R2 Parquet / `NDJSON.gz` exports |
| **Phase 4 — Live Watch & Basin SQL** | 🔜 Planned | `AdminLiveHub` Durable Object (Hibernatable WebSockets), live presence map, Tier 1/2 3D spatial ghost mirror (zero camera frames), historical Basin SQL Iceberg queries |
