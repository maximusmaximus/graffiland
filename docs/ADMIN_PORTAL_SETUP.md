# 📖 SPRAY.LAND God-Mode Admin Portal — Setup Runbook & Complete Feature Guide

> Everything you need to **set up**, **sign into**, and **operate** **`https://admin.spray.land`** safely — written in clear, broken-up sections with step-by-step checklists, role explanations, incident playbooks, and troubleshooting fixes.

- 🌐 **Admin Console URL**: **`https://admin.spray.land`** *(isolated `dist/admin/index.html` Vite bundle — regular `spray.land` visitors never download admin UI assets)*
- 🔌 **Read-Only Ops MCP URL**: **`POST https://api.spray.land/api/admin/mcp`** *(for trusted monitoring agents)*
- 📘 **Technical Specs & API Contract**: [`client/src/admin/README.md`](../client/src/admin/README.md)
- 💡 **In-App Help**: Every section inside `admin.spray.land` includes a toggleable **ℹ️ info box** (`ℹ️ Info: ON/OFF` in the top bar) plus a built-in searchable **📖 Operator Guide** tab!

---

## 📑 Quick-Jump Table of Contents

- **Part 1 — 🚀 First-Time Operator Setup (Zero-Trust & Secrets)**
  1. [🌐 Custom Domain Binding (`admin.spray.land`)](#1--custom-domain-binding-adminsprayland)
  2. [🚫 Fail-Closed Operator Allowlist (`ADMIN_EMAILS`)](#2--fail-closed-operator-allowlist-admin_emails)
  3. [🪪 Cloudflare Access (Zero-Trust Perimeter)](#3--cloudflare-access-zero-trust-perimeter)
  4. [🔌 Read-Only Ops MCP Setup (`/api/admin/mcp`)](#4--read-only-ops-mcp-setup-post-httpsapispraylandapiadminmcp)
  5. [🔑 Hardware Passkey Step-Up Setup](#5--hardware-passkey-step-up-setup)
  6. [🌊 Long-Term Analytics — Cloudflare Basin (R2 Iceberg)](#6--long-term-analytics--cloudflare-basin-r2-iceberg--basin-sql)
- **Part 2 — 🧭 Signing In & Navigating the Console**
  - [🔐 Auth Gate, Top Bar, Shortcuts & Mobile Mode](#part-2--signing-in--navigating-the-console)
- **Part 3 — 🧩 Complete Section-by-Section Feature Guide**
  - [⚡ Tab 1: Overview & Pulse](#-tab-1-overview--pulse)
  - [👤 Tab 2: Users 360° & Slide-Over Drawer](#-tab-2-users-360--slide-over-drawer)
  - [🗺️ Tab 3: Lands & Moderation (4 Subtabs)](#️-tab-3-lands--moderation-4-subtabs)
  - [🤖 Tab 4: AI Agents & Read-Only Ops MCP](#-tab-4-ai-agents--read-only-ops-mcp)
  - [📡 Tab 5: Action Stream & Safe CSV Export](#-tab-5-action-stream--safe-csv-export)
  - [🗄️ Tab 6: D1 Schema Vault](#️-tab-6-d1-schema-vault)
  - [🔐 Tab 7: RBAC & Tamper-Evident Audit Log](#-tab-7-rbac--tamper-evident-audit-log)
  - [📖 Tab 8: Built-In Operator Guide](#-tab-8-built-in-operator-guide)
  - [🛡️ Inline Desktop Admin Panel (`AdminPanel.jsx`)](#️-inline-desktop-admin-panel-vs-adminsprayland)
- **Part 4 — 📋 Common Incident Playbooks (Step-by-Step)**
- **Part 5 — 🧯 Troubleshooting & Error Code Reference**
- **Part 6 — 🔒 Hard Safety & Privacy Guarantees**

---

# Part 1 — 🚀 First-Time Operator Setup

> ✅ **Setup Order**: Complete Steps **1 → 3** for full Zero-Trust protection in production. Steps **4** (Ops MCP), **5** (Passkey Step-Up), and **6** (Basin Iceberg) unlock automated triage, role grants, and infinite analytics archival.

## 1. 🌐 Custom Domain Binding (`admin.spray.land`)

`worker/wrangler.toml` declares `{ pattern = "admin.spray.land", custom_domain = true }`.

- Because `cd-canary.yml` promotes via `wrangler versions deploy`, verify in **Cloudflare Dashboard → Workers & Pages → `graffiland-api` → Settings → Domains & Routes** that `admin.spray.land` is attached.
- If it isn't attached yet, add it once in the dashboard or run a single deploy:
  ```bash
  npx wrangler deploy --config worker/wrangler.toml
  ```
- **Why same-origin matters**: The console lives at `https://admin.spray.land` and calls its API on **that exact same origin** (`/api/config`, `/api/auth/google`, `/api/admin/v2/*`, `/api/admin/*`). One Cloudflare Access session covers both the HTML page and every API call with zero cross-origin redirect blocks!
- The read-only Ops MCP for automated bots stays on `https://api.spray.land/api/admin/mcp`.

---

## 2. 🚫 Fail-Closed Operator Allowlist (`ADMIN_EMAILS`)

The hardcoded default `ADMIN_EMAILS` fallback has been **permanently removed** from `worker/src/index.js` *(it now fails closed when unset)*.

- **🛡️ Zero-Lockout Backfill**: Existing production admins (`users.is_admin = 1`, excluding `admin@graffiland.local`) are automatically backfilled into `admin_role_assignments` as `super_admin` by `worker/migrations/0027_admin_god_mode.sql`.
- **🔑 Set your bootstrap allowlist** as a Worker secret *(comma-separated lowercase emails)*:
  ```bash
  npx wrangler secret put ADMIN_EMAILS --config worker/wrangler.toml
  ```

---

## 3. 🪪 Cloudflare Access (Zero-Trust Perimeter)

Follow **reusable policies** (`/access/policies` — avoid legacy inline app-scoped policies):

1. In **Cloudflare One → Access → Policies**, create **two reusable policies**:
   - 👤 **`SPRAYLAND Admin Humans` (`Allow`)**: your operator Google SSO email(s) or IdP group, requiring **phishing-resistant MFA / hardware key**, session duration **`1h–4h`**.
   - 🤖 **`SPRAYLAND Ops MCP Bots` (`Service Auth`)**: dedicated Service Token(s) for automated read-only agents. *(⚠️ Must use **`Service Auth`**, not `Allow`!)*
2. In **Cloudflare One → Access → Applications**, create self-hosted applications protecting:
   - `admin.spray.land/*` → attach **`SPRAYLAND Admin Humans`**
   - `api.spray.land/api/admin/*` → attach **`SPRAYLAND Admin Humans`**
   - `api.spray.land/api/admin/mcp` → attach **`SPRAYLAND Ops MCP Bots`** *(and optionally **`SPRAYLAND Admin Humans`**)*
3. Copy your team domain (`<your-team>.cloudflareaccess.com`) and the application Audience (`AUD`) tag(s) *(comma-separated if using separate apps for `admin.spray.land` and `api.spray.land`)*, then store them on the Worker:
   ```bash
   npx wrangler secret put CF_ACCESS_TEAM_DOMAIN --config worker/wrangler.toml
   npx wrangler secret put CF_ACCESS_AUD --config worker/wrangler.toml
   ```

> 🔐 **Automatic Fail-Closed Activation**: Once both secrets are present, the Worker **automatically fails closed** and verifies the RS256 `Cf-Access-Jwt-Assertion` JWT signature via Web Crypto against `/cdn-cgi/access/certs` *(cached 10 min with automatic key-rotation retry)* on every admin HTML page, `/api/admin/*`, `/api/admin/v2/*`, and `/api/admin/mcp` request.

---

## 4. 🔌 Read-Only Ops MCP Setup (`POST https://api.spray.land/api/admin/mcp`)

- ⛔ **Disabled by default** (`503 CF_ACCESS_NOT_CONFIGURED`) until `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are set.
- 🎯 **Optional Token Pinning**: Restrict which Service Token `common_name` / Client IDs may query Ops MCP:
  ```bash
  npx wrangler secret put ADMIN_MCP_SERVICE_CLIENT_IDS --config worker/wrangler.toml
  ```
- 🪪 **Bot Request Headers** *(load from your secret vault — never commit credentials to git)*:
  ```text
  CF-Access-Client-Id: <CLIENT_ID>
  CF-Access-Client-Secret: <CLIENT_SECRET>
  ```
- 🧪 **Quick Smoke Test** (`tools/list`):
  ```bash
  curl -sS -X POST https://api.spray.land/api/admin/mcp \
    -H "Content-Type: application/json" \
    -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
    -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
  ```
- 🛠️ **7 Fixed, Strictly Read-Only, PII-Redacted, Hash-Chain Audited Tools**:
  `admin_overview_stats` · `admin_search_users` · `admin_user_summary` · `admin_search_lands` · `admin_recent_actions` · `admin_abuse_and_queue_report` · `admin_audit_log_tail`.
- 🚫 **Hard Isolation**: Service tokens are blocked (`403 SERVICE_TOKEN_MCP_ONLY`) from all human `/api/admin/v2/*` and `/api/admin/*` routes.

---

## 5. 🔑 Hardware Passkey Step-Up Setup

- Sensitive mutations (**`POST /api/admin/v2/rbac/grant`**, **`POST /api/admin/v2/rbac/revoke`**) enforce **`428 STEP_UP_REQUIRED`** unless a fresh **10-minute** `X-Admin-Step-Up` token is presented.
- **No re-registration required**: Passkeys already registered on `https://spray.land` *(Profile → ⚙️ Settings)* work automatically on `https://admin.spray.land` because WebAuthn resolves the parent apex `rpId: spray.land`.
- Click **`🔑 Elevate Passkey`** in the top bar → tap your YubiKey / Touch ID / Face ID / Windows Hello.
- Tokens live **only** in browser `sessionStorage` *(cleared on tab close)* and are stored in D1 strictly as **SHA-256 hashes**.

---

## 6. 🌊 Long-Term Analytics — Cloudflare Basin (R2 Iceberg + Basin SQL)

`user_action_events` retains **30 days hot** in D1 with a `basin_exported_at` checkpoint column already built in. When you're ready for unlimited R2 Apache Iceberg archival:

1. Enable **Basin Catalog** on your analytics R2 bucket and create a **Basin Pipeline** (`wrangler basin catalog` / `wrangler basin pipelines`).
2. Point the Worker's 30-minute scheduled cron exporter at your pipeline's HTTP ingest endpoint:
   ```bash
   npx wrangler secret put BASIN_PIPELINE_ENDPOINT --config worker/wrangler.toml
   npx wrangler secret put BASIN_PIPELINE_TOKEN --config worker/wrangler.toml
   ```
3. The Worker automatically streams unexported `user_action_events` in JSON batches, stamps `basin_exported_at`, and keeps an extra **30-day outage buffer** *(60 days total)* if the pipeline is temporarily unreachable.
4. You can also trigger an immediate 500-row push anytime from **📡 Action Stream → `🌊 Flush to Basin`**.

---

# Part 2 — 🧭 Signing In & Navigating the Console

### 🔐 The Auth Gate
When you open `https://admin.spray.land` (or `https://localhost:5173/admin/` locally):

- **Google SSO (`Sign in with Google`)**: Standard production login. Your Google email **must** match your verified Cloudflare Access identity email.
- **Dev Sign In** *(local dev only, when `ALLOW_DEV_GOOGLE_AUTH=true`)*: Enter any email listed in `ADMIN_EMAILS`.
- **Paste Session Bearer Token** *(collapsible fallback)*: Paste an existing `graffiland_token` JWT to unlock without reloading Google Identity Services.
- **🛡️ Info Box on Gate**: Explains how origin isolation, Access SSO, and fail-closed RBAC protect login.

### 🎛️ Top Bar & Global Controls

| Control | What It Does | Pro Tip |
| :--- | :--- | :--- |
| **`🔍 Jump to @user, GLAND-*, tab…`** | Opens the **Global Command Palette** to search users, lands, and jump to any tab. | Press **`Ctrl+K`** *(Windows/Linux)* or **`Cmd+K`** *(Mac)* anywhere; **`Esc`** closes it. |
| **`● CF Access Verified`** / **`○ Pending`** | Live edge-security badge showing whether Cloudflare Access RS256 JWT validation is active. | **Teal** = full Zero Trust live. **Gold** = session auth only (add Access secrets). |
| **Role Pill** *(e.g. `super_admin`)* | Shows your highest-ranking active RBAC role. | If you have multiple roles, permissions stack additively. |
| **`🛒 Cart (N)`** | Opens the **Operator Agent Cart & Prompt Compiler** drawer with all hyperlinked entities you've clicked. | Click any underlined `@username`, `0x` wallet, `GLAND-*`, land name, agent name, `GLP-*`, artwork, ID, hash, or Ops MCP tool to add/remove it! |
| **`🔑 Elevate Passkey`** / **`🔓 Elevated 9:42`** | Starts or shows remaining time on your 10-minute hardware Passkey step-up session. | Click the **green countdown button** anytime to lock elevation early! |
| **`ℹ️ Boxes: OFF / ON`** | Optional toggle to expand or collapse inline section info banners globally. | Compact circular **`i`** popovers stay visible next to **every** heading, KPI, control, and Ops MCP tool even when `Boxes: OFF`. |
| **`Live 10s / 30s / Paused`** | Sets automatic background polling interval for **⚡ Overview** and **📡 Action Stream**. | Switch to **`Paused`** while reading fast-moving JSON rows. |
| **`↻ Refresh`** | Immediately reloads data for whichever tab you're currently viewing. | Never affects unsaved text inside filter boxes. |

### 🧭 Sidebar & 📱 Mobile Emergency Mode
- **Desktop (`> 900px`)**: Sticky left navigation rail showing all **8 tabs** + a live pink counter badge on **🗺️ Lands & Moderation** whenever pending signature requests `> 0`. Footer includes your `@handle`, role, access mode, quick links to **`App ↗`** & **`Status ↗`**, and **`Sign out`**.
- **Mobile (`≤ 900px`)**: Left rail automatically collapses into a thumb-friendly **scrollable bottom navigation bar** so you can check alerts, mute a spammer, hide abusive art, or rescue a stuck bell right from your phone.

### ℹ️ Compact `"i"` Popovers & 🛒 Universal Entity Hyperlinks
- **Compact `"i"` Popovers**: Every major section heading, KPI label, top-bar control, toolbar action, role card, and **`🔌 Read-Only Ops MCP Server`** concept/tool carries a crisp circular **`i`** button. Popovers stay open while you read (and clamp cleanly inside the viewport), include copyable JSON-RPC 2.0 snippets on every Ops MCP tool, and close on `✕`, outside click, or `Escape`.
- **🛒 Click-to-Stage Entity Links & AI Prompt Compiler**: Every `@username`, email, `0x` wallet, `GLAND-*` parcel, land name, agent name, owner, `GLP-*` code, sculpture title/ID, signature request ID, audit `#seq`/hash, D1 table name, and Ops MCP tool name is hyperlinked. Clicking adds/removes it from your persistent **🛒 Agent Cart** (`localStorage`). Inside **🛒 Cart**, add per-item context notes, pick a task preset (`Investigate`, `Trust & Safety`, `Land Rescue`, `Agent Audit`, `Analytics`, `Custom`), select a target format (`Ops MCP`, `Worldbuilding MCP`, or `Plain Briefing`), toggle **🙈 Mask PII** or **🔒 Include Admin-Only Notes**, and click **`📋 Copy AI Prompt`** or **`📦 Copy JSON Bundle`**.
- **🔒 Private Admin-Only Profile Comments (`0028_admin_internal_notes.sql`)**: Both **👤 User 360°** and **🗺️ Land 360°** drawers include 3 tabs (`📋 Profile/Parcel & Assets`, `💬 Admin Notes`, `📡 Activity`) plus editable admin-only status flags (`normal / vip / verified_creator / watch / restricted / escalated`), tags, and pinned summaries. Notes support categories, severities (`info / warn / critical`), tags, pinning, inline editing, and soft-deletion — strictly invisible to regular users, public APIs, and Ops MCP bots, with every write recorded in `admin_audit_log`.

---

# Part 3 — 🧩 Complete Section-by-Section Feature Guide

## ⚡ Tab 1: Overview & Pulse

> **Best for**: Instant mission-control health checks *(auto-refreshes every 10s or 30s)*.

1. **📊 6 Top KPI Cards**:
   - **Total Users** *(teal)* — Total human accounts *(excluding `agent:*`)*, plus `+24h` signups & `24h` active logins.
   - **3D Virtual Lands** *(blue)* — Total parcels claimed/minted, frozen parcel count, and total cumulative page views.
   - **Live 3D Artworks** *(pink)* — Visible sculptures (`hidden = 0`), `+24h` new creations, and hidden moderation count.
   - **Pending Queue** *(gold)* — Pending signature requests awaiting owner approval, expired count, and connected AI pairings.
   - **Abuse & Mutes** *(red)* — Active manual 24-hour mutes and actors currently holding `> 0` abuse strikes.
   - **Actions (24h)** *(green)* — Unified server-side events logged in the past 24h, live D1 table count, and total audit log rows.
2. **🔐 Security & Infra Posture**:
   - Live green/gold/red checklist for: removed `ADMIN_EMAILS` fallback, active Zero-Exposure column denylist, Cloudflare Access JWT gate, Read-Only Ops MCP status, Cloudflare Basin streaming status *(with queued unexported row count)*, Passkey-enrolled users, chain network, storage backend (`R2` vs `KV`), and last-200-row **Audit Chain OK** badge.
3. **📊 Top Actions (Last 24h)**:
   - Top 8 `(category, action)` combinations ranked by count over the last 24 hours — click **`Open Stream →`** to inspect individual events.
4. **📱 AR Sensor & Micro-Funnel Health (14d)**:
   - Privacy-safe 14-day mobile AR rollup: calibration started vs. locked, first brushstrokes vs. confirmed mints, **`"i"` help-friction taps**, and **relayer ops today**. *(Zero PII, zero camera frames, 6-char ≈100m geohashes.)*
5. **🧾 Recent Admin Audit Log**:
   - Compact preview of the **8 newest** hash-chained administrative actions — click **`View Full Chain →`** to inspect & verify the full ledger.
6. **🗺️ Roadmap Cards (Phases 2–4)**:
   - Informational preview cards for upcoming **Feature Groups & Flagship** (Phase 2), **Visual Query & SQL Workbench** (Phase 3), and **Live Watch & Basin SQL** (Phase 4).

---

## 👤 Tab 2: Users 360° & Slide-Over Drawer

> **Best for**: Looking up any creator, admin, or autonomous agent, checking their activity, and running safe screen-shares.

- **🔍 Search Box**: Matches `@username`, `email`, `0x` wallet address, `userId` (`sub`), or display name *(up to 60 rows per view)*.
- **🏷️ 6 Cohort Filter Pills**:
  - `all` — Every account
  - `humans` — Non-agent accounts (`id NOT LIKE 'agent:%'`)
  - `admins` — Accounts with active RBAC roles or legacy `is_admin = 1`
  - `agents` — Autonomous EIP-191 steward accounts (`agent:*`)
  - `passkeys` — Users with `≥ 1` enrolled WebAuthn Passkey
  - `muted` — Users under an active manual mute or rate-limit cooldown
- **🙈 `Mask PII (screen-share safe)` Checkbox**:
  - Masks emails (`alice@spray.land` → `al***@spray.land`) and wallets (`0x1234…abcd`) in **both** the table and the slide-over drawer.
  - Locked **ON** server-side for `analyst_readonly` accounts.
- **🔎 Clicking Any Row Opens the User 360° Drawer**:
  - Displays identity header (`displayName`, `email`, `#userNumber`, `id`), wallet badge, Passkey count, active RBAC roles, **4 KPI cards** (`Lands`, `Artworks`, `AI Pairings`, `Tried Features`), clickable **🗺️ Owned Lands** pills *(opening each parcel on `spray.land`)*, and **25 most recent action events**.
  - Quick moderation buttons: **`Mute 24h`** *(requires `admin:moderate`)* and **`Clear Strikes`** *(when active strikes exist)*.
  - 🧾 **Audit Note**: Opening an **unredacted** User 360° dossier automatically logs `user:view_360` into `admin_audit_log`!
  - Press **`Esc`** or click the dark backdrop to close.

---

## 🗺️ Tab 3: Lands & Moderation (4 Subtabs)

> **Best for**: All day-to-day land, artwork, notification-queue, storage, and abuse operations.

### Shared Controls at the Top
- **📝 Shared Audit Reason Input**: Type your reason **before** pressing any action button (`Freeze`, `Hide`, `Cancel`, `Mute`, `Clear`). It automatically saves into `admin_audit_log.reason`!
- **☁️ `Run R2 Offload Batch`** *(requires `admin:media:offload`)*: Migrates up to **25** legacy inline D1 media blobs into Cloudflare R2 `MEDIA_BUCKET` and prunes up to **100** expired staged blobs.

### 🗺️ Subtab A — Lands
- Search by `GLAND-*` parcel ID, custom name, `@owner`, or geohash; filter by `all`, `pending_queue`, `frozen`, or `has_hidden`.
- Columns: Land name & ID/geohash · Owner · Art (`Live / Hidden`) · Pending requests badge · Views (`Page / IRL`) · State (`OPEN` / `FROZEN`).
- **Actions** *(require `admin:lands:write`)*:
  - **`Freeze` / `Unfreeze`**: Toggles `land_settings.freeze_placements` to block or allow new placements, auto-purges parcel OG cache, and records `before`/`after` state.
  - **`Purge OG`**: Immediately invalidates Cloudflare edge cache for social link preview cards (X, Discord, Open Graph).
  - **`Open ↗`**: Opens the parcel live on `https://spray.land/?parcel=GLAND-...`.

### 🧯 Subtab B — Pending Queue Rescue
- Filter owner approval requests by `pending`, `cancelled`, `executed`, `rejected`, or `all`.
- Red diagnostic flag pills pinpoint stuck notification bells instantly:
  - **`EXPIRED`** — Passed its `expires_at` timestamp without being signed.
  - **`TARGET MISSING`** — A delete/update request targets a sculpture that no longer exists.
- **`Cancel & Clear Bell`** *(requires `admin:queue:rescue`)*: Cancels the stuck request, clears the owner's notification bell, purges parcel OG cache, and logs the rescue.

### 🗿 Subtab C — 3D Art Moderation
- Client-side instant filter across up to **120** artworks by title, `GLAND-*`, UUID, or creator name.
- Inspect each artwork's **Proof-of-Location (PoL)** score (`0–100`) and `LIVE` / `HIDDEN` badge.
- **`Hide` / `Unhide`** *(requires `admin:moderate`)*: **Soft, non-destructive** moderation — suppresses hidden items from public map, AR, and share feeds while keeping on-chain ERC-721 NFT provenance and IPFS history intact. Auto-purges both sculpture and parcel OG caches. *(Reason max `160` chars.)*

### 🚫 Subtab D — Abuse & Mutes
- Includes a **4-card summary strip** (`L1 Cooldown`, `L2 Micro-PoW + 24h solved`, `L3 Cooling Box`, `Throttled / Ticker Muted + 24h strike events`) plus a live actor table with color-coded **decayed `L0–L3 · N strikes`** pills *(shows `decayed from X` whenever decay has lowered stored strikes)*, formatted cooldown countdowns, and **Ticker (`Suppressed` / `Visible`)** status badges.
- Progressive slowdown ladder (`shared/abuseGuard.mjs`):
  - 🟡 **L1 Cooldown (`3+` strikes)**: Gentle stateless backoff `5s → 10s → 20s → 45s → 90s → 180s` *(3 min max — automatic limits never cause 24h lockouts!)*.
  - 🔵 **L2 Micro-PoW (`15+` strikes)**: Requires signed client micro Proof-of-Work challenge.
  - 🔴 **L3 Cooling Box (`30+` strikes)**: Longer spacing between actions *(max stored strikes: `100`)*.
  - 📉 **Automatic Decay**: **`−1 strike` every 30 minutes** of clean behavior.
- **Actions**:
  - **`Clear`**: Resets strikes & cooldown immediately for legitimate users / QA testers *(available to `super_admin`, `ops_admin`, `trust_safety`, and `support_agent`)*.
  - **`Mute 24h`**: Places actor in a **24-hour** manual mute, adds **5 strikes**, and **suppresses them from the live activity ticker** *(available to `super_admin`, `ops_admin`, and `trust_safety`)*.

---

## 🤖 Tab 4: AI Agents & Read-Only Ops MCP

> **Best for**: Reviewing Ops MCP readiness, monitoring `GLP-*` owner-paired AI assistants, and auditing autonomous EIP-191 Land Stewards.

1. **🔌 Read-Only Ops MCP Server Card**:
   - Displays live active/disabled status (`Service Auth` vs `Disabled until CF Access set`) and lists all **7 read-only tools** with descriptions.
   - Separate from the public **60-tool** worldbuilding MCP at `POST /api/mcp`.
2. **🤖 Paired AI Agents (`GLP-*`) Table**:
   - Displays `GLP-XXXX-XXXX-XXXX-XXXX` pairings linking human property owners to assistants like Claude, Cursor, OpenClaw, GrokBot, or Hermes.
   - Shared search box filters **both** tables by agent name, framework, `@owner`, or pairing code; shows `connected` (teal) vs `pending` (gold) and last active timestamp (UTC).
3. **🏛️ Autonomous EIP-191 Land Stewards Table**:
   - Displays independent AI agent accounts (`agent_accounts`, registered via EIP-191 wallet challenge with zero Google OAuth).
   - Columns: Steward name & `agentId` · Framework badge · Wallet *(masked for `analyst_readonly`)* · Land Slots (`used / max`) · Awakened Lands · `XP · Reputation` · Status · Last Seen (UTC).

---

## 📡 Tab 5: Action Stream & Safe CSV Export

> **Best for**: Auditing recent logins, MCP tool calls, land/sculpture activity, approvals, and admin moderation actions, exporting safe spreadsheets, and flushing events to Cloudflare Basin.

- **🎛️ 5 Live Filters**:
  1. **Category**: `All` · `auth` · `mcp` · `approval` · `land` · `sculpture` · `moderation`
  2. **Action substring**: e.g. `google_login`, `load_3d_model`, `mobile_sign`, `land.claim`, `sculpture.publish`, `moderation.abuse_mute`
  3. **Parcel ID**: exact `GLAND-*` parcel filter
  4. **Status**: `All` · `ok` · `error` · `blocked`
  5. **Time Window**: `Last 1h` · `Last 24h` *(default)* · `Last 7d` · `Last 30d` · `All retained`
- **Live Emitters (All 6 Categories Populated)**:
  - `auth`: `auth.google_login`
  - `mcp`: `mcp.<toolName>`
  - `approval`: `approval.mobile_sign`, `approval.agent_sign`
  - `land`: `land.claim`, `land.volume_update`, `land.checkin`, `land.settings_update`
  - `sculpture`: `sculpture.publish`, `sculpture.visibility_update`, `sculpture.edit`, `sculpture.transfer`
  - `moderation`: `moderation.land_freeze`, `moderation.land_unfreeze`, `moderation.queue_cancel`, `moderation.abuse_clear`, `moderation.abuse_mute`, `moderation.sculpture_hide`, `moderation.sculpture_unhide`
- **🖱️ Click Any Row**: Unfolds the full scrubbed JSON payload (`latencyMs`, `country`/`cfColo`, 6-char `geohash6`, `basinExportedAt`, `meta`).
- **⬇️ `Export CSV`**: Downloads up to **250** matching rows as **formula-injection-hardened CSV** *(cells starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'`, forbidden columns are dropped)* and logs `export:user_actions_csv` in the audit trail.
- **🌊 `Flush to Basin`** *(shown when Basin is configured + `admin:media:offload`)*: Immediately exports up to **500** unexported events to Cloudflare Basin Pipelines.

---

## 🗄️ Tab 6: D1 Schema Vault

> **Best for**: Auditing database table sizes and verifying which secret columns are physically blocked.

- Live-introspects **`sqlite_master`** and **`PRAGMA table_info`** across all **82** D1 tables with live row counts, column counts, and **11 domain badges**.
- **🔍 Instant Search**: Filter by table name, domain label, or column name.
- **🖱️ Click Any Table Row**: Expands pill chips for every column:
  - `🔑` Teal = Primary key
  - `🔒` Red = **Vault-Blocked Secret Column** *(physically stripped by `shared/adminSecurity.mjs` — even for `super_admin`!)*

---

## 🔐 Tab 7: RBAC & Tamper-Evident Audit Log

> **Best for**: Managing least-privilege team roles and cryptographically verifying the admin audit trail.

### 👥 RBAC Role Assignments *(Super Admin + 🔑 Passkey Step-Up)*
1. Tap **`🔑 Elevate Passkey`** in the top bar first *(otherwise you'll receive `428 STEP_UP_REQUIRED`)*.
2. Enter the target user's **`@username`**, **`email`**, or **`userId`**.
3. Pick one of the **6 least-privilege roles**:

| Role | Rank | Best For | PII Access | Can Write? |
| :--- | :---: | :--- | :---: | :---: |
| 👑 `super_admin` | `100` | Founders / primary owners | Full | Everything + RBAC *(🔑 step-up)* |
| ⚙️ `ops_admin` | `80` | Trusted site reliability / ops leads | Full | Lands, Art, Abuse, Queue, R2, Basin |
| 🚩 `feature_manager` | `60` | Product / rollout leads *(Phase 2 flags)* | Full | Flags & groups only |
| 🛡️ `trust_safety` | `55` | Community moderators | Full | Hide art, Mute/Clear, Freeze lands |
| 📊 `analyst_readonly` | `40` | Data analysts & advisors | **Masked** | ❌ Strictly read-only |
| 🎧 `support_agent` | `30` | Support / QA helpers | Full | Clear cooldowns & rescue queues only |

4. Enter a **mandatory reason** *(at least 3 characters, e.g. `Q4 QA cohort`)* and pick a duration: **`Permanent`**, **`JIT 4 hours`**, **`JIT 24 hours`**, **`JIT 7 days`**, or **`JIT 30 days`**.
5. Click **`Grant`**. To remove an active role early, enter an optional note in the **dedicated revoke reason box** directly above the assignments table and click **`Revoke`** *(cannot revoke the very last active `super_admin`!)*.

### ⛓️ Tamper-Evident SHA-256 Audit Log
- Displays up to **80** audit entries with sequence `#`, UTC timestamp, actor + role + access mode *(plus **`🔑 step-up`** tag when elevated)*, action, target, reason, and 12-char hash tip.
- Filter by **action prefix** (`rbac:`, `ops_mcp:`, `moderation:`, `land:`, `queue:`, `user:`, `media:`, `basin:`, `export:`) or **actor email/ID**.
- Click **`✓ Verify Hash Chain`**: Re-computes SHA-256 hashes across up to **500** entries from `GENESIS` and displays either a green **`INTACT`** banner or a red **`BROKEN @ seq #N`** alert with the exact failure reason.
- Click **`⬇ Export CSV`**: Downloads up to **200** filtered audit entries in formula-safe CSV *(including `prevHash` and `entryHash` for offline archival)*.

---

## 📖 Tab 8: Built-In Operator Guide

- Embedded right inside `admin.spray.land` (no need to switch back to GitHub!).
- Shows a **live session readiness strip** tailored to *your* current login (`Your Role`, `CF Access Gate`, `Passkey Step-Up`, `Ops MCP & Basin`).
- Includes **instant keyword search**, **topic filter pills**, **6 visual role cards** (`✅ Can Do` vs `⛔ Cannot Do`), and **1-click `Open Tab →` buttons**.

---

## 🛡️ Inline Desktop Admin Panel vs. `admin.spray.land`

Inside the main desktop app (`spray.land`), authorized admins also have a compact **🛡️ Admin Panel** (`client/src/components/AdminPanel.jsx`). Both surfaces share the **exact same backend RBAC guard and SHA-256 audit chain**:

| Capability | Inline `AdminPanel.jsx` (`spray.land`) | God-Mode Portal (`admin.spray.land`) |
| :--- | :---: | :---: |
| 📡 Operational Telemetry & 14d AR Funnel | ✅ Full breakdown | ✅ Summary cards |
| 🚫 Abuse Guard L1/L2/L3 + Clear / Mute 24h | ✅ | ✅ |
| 🗿 3D Art Hide / Unhide *(+ 3D inspect click)* | ✅ | ✅ |
| 👤 Users 360°, PII Mask & Dossier Drawer | — | ✅ |
| 🗺️ Lands Search, Freeze & OG Cache Purge | — | ✅ |
| 🧯 Stuck Pending Signature Queue Rescue | — | ✅ |
| ☁️ Manual R2 Media Offload Batch | — | ✅ |
| 🤖 Paired AI Agents & Ops MCP Reference | — | ✅ |
| 📡 Action Stream, CSV Export & Basin Flush | — | ✅ |
| 🗄️ 82-Table D1 Schema Vault | — | ✅ |
| 🔐 RBAC Grants, Passkey Step-Up & Audit Verifier | — | ✅ |
| 📱 Mobile Emergency Bottom Nav | — *(desktop only)* | ✅ |
| ℹ️ Toggleable Section Info Boxes | ✅ | ✅ |

---

# Part 4 — 📋 Common Incident Playbooks

### 🔔 Playbook 1: Rescue a Stuck Notification Bell
1. Open **`🗺️ Lands & Moderation`** → **`🧯 Pending Queue Rescue`**.
2. Filter to **`pending`** and find the owner's row marked **`EXPIRED`** or **`TARGET MISSING`**.
3. Type a short reason in the audit reason box *(e.g. `User ticket: deleted sculpture stuck bell`)*.
4. Click **`Cancel & Clear Bell`** → confirms cancellation, clears owner bell, purges OG cache, and logs to `admin_audit_log`.

### 🗿 Playbook 2: Take Down Abusive or DMCA 3D Artwork
1. Open **`🗺️ Lands & Moderation`** → **`🗿 3D Art Moderation`**.
2. Filter by title, `GLAND-*`, UUID, or creator name.
3. Enter the ticket/policy reason in the audit reason box *(e.g. `DMCA #402 takedown`)*.
4. Click **`Hide`** → immediately removes it from public map, AR, and share feeds while keeping on-chain provenance.
5. *(Optional)* Switch to **`🗺️ Lands`** and click **`Freeze`** if the parcel is being actively spammed.

### 🔇 Playbook 3: Stop Active Spam (or Clear a False Positive)
1. Locate the actor in **`🗺️ Lands & Moderation → 🚫 Abuse & Mutes`** *(or open their **`👤 Users 360°`** drawer)*.
2. **Active spammer**: Click **`Mute 24h`** *(24h lockout + 5 strikes + hidden from live ticker)*.
3. **False positive / QA tester**: Click **`Clear`** *(or **`Clear Strikes`**)* to restore immediate access.

### ⏳ Playbook 4: Grant Temporary JIT Access to a Helper
1. Tap **`🔑 Elevate Passkey`** in the top bar and complete biometric / security-key verification.
2. Go to **`🔐 RBAC & Audit Log`** → **`👥 RBAC Role Assignments`**.
3. Enter their `@username` or email, select the **minimum role needed** *(e.g. `support_agent` or `analyst_readonly`)*, type a reason *(≥ 3 chars)*, select **`JIT 4 hours`** or **`JIT 24 hours`**, and click **`Grant`**.
4. Click your green **`🔓 Elevated`** countdown in the top bar to lock step-up early once done.

### ⛓️ Playbook 5: Weekly Audit Chain Verification
1. Open **`🔐 RBAC & Audit Log`** → **`⛓️ Tamper-Evident Audit Log`**.
2. Click **`✓ Verify Hash Chain`** and confirm the green **`INTACT`** banner covers `seq #1–#N`.
3. *(Optional)* Click **`⬇ Export CSV`** for an offline SHA-256 chain snapshot.

### 🎥 Playbook 6: Safe Screen-Sharing / Demo Calls
1. Open **`👤 Users 360°`** and check **`Mask PII (screen-share safe)`** *before* sharing your window.
2. Verify emails look like `al***@domain.com` and wallets look like `0x1234…abcd`.
3. Avoid opening unredacted CSV files on stream.

---

# Part 5 — 🧯 Troubleshooting & Error Code Reference

| HTTP | Error Code | Why It Happened | How to Fix It |
| :---: | :--- | :--- | :--- |
| **`401`** | `CF_ACCESS_REQUIRED` | Missing, expired, or invalid `Cf-Access-Jwt-Assertion` header | Reload through Cloudflare Access SSO, or double-check `CF_ACCESS_TEAM_DOMAIN` & `CF_ACCESS_AUD` Worker secrets. |
| **`403`** | `IDENTITY_MISMATCH` | Google SSO session email ≠ Cloudflare Access email | Click **`Sign out`** in the sidebar and sign in with the **exact same email** you used in Cloudflare Access. |
| **`403`** | `SERVICE_TOKEN_MCP_ONLY` | A bot Service Token called a human `/api/admin/v2/*` endpoint | Point automated scripts strictly to `POST https://api.spray.land/api/admin/mcp`. |
| **`403`** | `INSUFFICIENT_ROLE` | Your assigned role doesn't include the required permission | Check the error message's permission name and request the appropriate role from a `super_admin`. |
| **`409`** | *(Last super_admin)* | You tried to revoke the final active `super_admin` | Grant `super_admin` to a second trusted operator (or add another email to `ADMIN_EMAILS`) first. |
| **`428`** | `STEP_UP_REQUIRED` | Your 10-min Passkey elevation is missing or expired | Click **`🔑 Elevate Passkey`** in the top bar. If you don't have a Passkey yet, register one first at `spray.land` → Profile → ⚙️ Settings. |
| **`502`** | *(Basin error)* | Basin pipeline HTTP ingest returned a non-2xx status | Check `BASIN_PIPELINE_ENDPOINT` and `BASIN_PIPELINE_TOKEN`; events stay safely buffered in D1 up to 60 days. |
| **`503`** | `CF_ACCESS_NOT_CONFIGURED` | `/api/admin/mcp` is locked because Access isn't configured yet | Complete [Step 3](#3--cloudflare-access-zero-trust-perimeter) (`CF_ACCESS_TEAM_DOMAIN` & `CF_ACCESS_AUD`). |

---

# Part 6 — 🔒 Hard Safety & Privacy Guarantees

Even a **`super_admin`** with an elevated hardware Passkey **can never**:
- 🔑 Read or export **`users.encrypted_wallet_json`** or any embedded wallet private key *(physically scrubbed across 26 exact column names + 8 substring patterns)*.
- 🔐 Read plaintext **WebAuthn challenges**, **VAPID private keys**, **OAuth/refresh tokens**, or raw **step-up session tokens**.
- 💬 Decrypt **location-locked E2EE Sculpture Chat** messages or **parcel-locked encrypted pinned notes** *(keys never leave client devices)*.
- 📷 View raw **Mobile AR / WebXR camera frames** *(never uploaded or stored in telemetry)*.
- 🧹 Silently edit or hide past admin actions without **breaking the SHA-256 `admin_audit_log` hash chain**.
- 💣 Trigger Excel formula execution when opening exported CSVs *(all `=`, `+`, `-`, `@`, `\t`, `\r` prefixes are neutralized)*.
