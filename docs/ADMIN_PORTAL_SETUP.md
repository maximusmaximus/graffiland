# SPRAY.LAND God-Mode Admin Portal — Operator Setup Runbook

The isolated admin portal is served from **`https://admin.spray.land`** (built into `dist/admin/index.html` with its own Vite entry chunk — public `spray.land` users never download admin UI assets).

## 1. Custom Domain Binding (`admin.spray.land`)
`worker/wrangler.toml` declares `{ pattern = "admin.spray.land", custom_domain = true }`.
- Because `cd-canary.yml` promotes via `wrangler versions deploy`, verify in **Cloudflare Dashboard → Workers & Pages → `graffiland-api` → Settings → Domains & Routes** that `admin.spray.land` is attached (add it once if not auto-created, or run a single `npx wrangler deploy --config worker/wrangler.toml`).
- The console lives at `https://admin.spray.land` and calls its API on that same origin (`/api/config`, `/api/auth/google`, `/api/admin/v2/*`), so the Cloudflare Access login covers both the page and every API call. The read-only Ops MCP for agents stays on `https://api.spray.land/api/admin/mcp`.

## 2. Fail-Closed Operator Allowlist (`ADMIN_EMAILS`)
The hardcoded default `ADMIN_EMAILS` fallback has been removed from `worker/src/index.js`.
- Existing production admins (`users.is_admin = 1`, excluding `admin@graffiland.local`) are automatically backfilled into `admin_role_assignments` as `super_admin` by `worker/migrations/0027_admin_god_mode.sql`.
- Set your bootstrap allowlist as a Worker secret (comma-separated lowercase emails):
  ```bash
  npx wrangler secret put ADMIN_EMAILS --config worker/wrangler.toml
  ```

## 3. Cloudflare Access (Zero Trust Perimeter)
Follow **reusable policies** (`/access/policies` — avoid legacy inline app-scoped policies):
1. In **Cloudflare One → Access → Policies**, create two reusable policies:
   - **`SPRAYLAND Admin Humans` (`Allow`)**: your operator Google SSO email(s) / IdP group, requiring phishing-resistant MFA / hardware key, session duration `1h–4h`.
   - **`SPRAYLAND Ops MCP Bots` (`Service Auth`)**: dedicated Service Token(s) for automated read-only agents. *(Must use **Service Auth**, not `Allow`.)*
2. In **Cloudflare One → Access → Applications**, create self-hosted applications protecting:
   - `admin.spray.land/*` → attach **`SPRAYLAND Admin Humans`**
   - `api.spray.land/api/admin/*` → attach **`SPRAYLAND Admin Humans`**
   - `api.spray.land/api/admin/mcp` → attach **`SPRAYLAND Ops MCP Bots`** (and optionally **`SPRAYLAND Admin Humans`**)
3. Copy your team domain (`<your-team>.cloudflareaccess.com`) and the application Audience (`AUD`) tag(s) (comma-separated if using separate apps for `admin.spray.land` and `api.spray.land`), then store them on the Worker:
   ```bash
   npx wrangler secret put CF_ACCESS_TEAM_DOMAIN --config worker/wrangler.toml
   npx wrangler secret put CF_ACCESS_AUD --config worker/wrangler.toml
   ```
   Once both secrets are present, the Worker **automatically fails closed** and verifies the RS256 `Cf-Access-Jwt-Assertion` JWT signature via Web Crypto against `/cdn-cgi/access/certs` on every admin HTML page, `/api/admin/*`, `/api/admin/v2/*`, and `/api/admin/mcp` request.

## 4. Read-Only Ops MCP (`POST https://api.spray.land/api/admin/mcp`)
- Disabled (`503 CF_ACCESS_NOT_CONFIGURED`) until `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are configured.
- Optionally restrict which Service Token `common_name` / Client IDs may query Ops MCP:
  ```bash
  npx wrangler secret put ADMIN_MCP_SERVICE_CLIENT_IDS --config worker/wrangler.toml
  ```
- Trusted agents send both Cloudflare Access service token headers (loaded from your secret vault, never committed to code):
  ```text
  CF-Access-Client-Id: <CLIENT_ID>
  CF-Access-Client-Secret: <CLIENT_SECRET>
  ```
- Exposes 7 strictly read-only, PII-redacted, hash-chain audited JSON-RPC 2.0 tools:
  `admin_overview_stats`, `admin_search_users`, `admin_user_summary`, `admin_search_lands`,
  `admin_recent_actions`, `admin_abuse_and_queue_report`, `admin_audit_log_tail`.
- Service tokens are blocked (`403 SERVICE_TOKEN_MCP_ONLY`) from all human `/api/admin/v2/*` routes.

## 5. Hardware Passkey Step-Up
- Sensitive mutations (`POST /api/admin/v2/rbac/grant`, `POST /api/admin/v2/rbac/revoke`) enforce `428 STEP_UP_REQUIRED` unless a valid 10-minute `X-Admin-Step-Up` token is presented.
- Passkeys already registered on `spray.land` work seamlessly on `admin.spray.land` (parent apex `rpId: spray.land`).
- Click **🔑 Elevate Passkey** in the top bar; tokens live only in `sessionStorage` and are stored in D1 strictly as SHA-256 hashes.

## 6. Queued Long-Term Analytics — Cloudflare Basin (R2 Iceberg + Basin SQL)
`user_action_events` retains 30 days hot in D1 with a `basin_exported_at` checkpoint column already in place. When ready to enable infinite R2 Iceberg archival:
1. Enable Basin Catalog on your analytics R2 bucket and create a Basin Pipeline (`wrangler basin catalog` / `wrangler basin pipelines`).
2. Point the Worker's scheduled 30-minute cron exporter at the pipeline's HTTP ingest endpoint:
   ```bash
   npx wrangler secret put BASIN_PIPELINE_ENDPOINT --config worker/wrangler.toml
   npx wrangler secret put BASIN_PIPELINE_TOKEN --config worker/wrangler.toml
   ```
3. The Worker will automatically stream unexported `user_action_events` in 500-row JSON batches, stamp `basin_exported_at`, and keep an extra 30-day buffer if the pipeline is temporarily unreachable. You can also trigger manual flushes from **Action Stream → 🌊 Flush to Basin**.

## 7. Land Contributors Management & Audit Flow
Operators with `admin:lands:read` and `admin:lands:write` can inspect and manage Contributors on any Virtual Land directly inside **Lands & Moderation → Lands**:
- **Search & Filter**: Filter lands by `has_contributors` or search by contributor `@username` in the Lands table (`GET /api/admin/v2/lands?filter=has_contributors`).
- **Contributors Slide-Over Drawer**: Click **🤝 N** or **Contributors** on any land row to view all added Contributors (`GET /api/admin/v2/lands/:parcelId/contributors`), search public accounts (`GET /api/admin/v2/users`), add a Contributor with immediate validation & automatic user notification (`POST /api/admin/v2/lands/:parcelId/contributors`), or remove a Contributor (`DELETE /api/admin/v2/lands/:parcelId/contributors/:contributorSub`).
- **Users 360° Visibility**: Opening any user dossier (`GET /api/admin/v2/users/:id`) displays a **🤝 Contributor On** card listing every land that user has been added to.
- **Tamper-Evident Audit & Action Stream**: Every contributor addition or removal records both a hash-chained `admin_audit_log` entry (`land:contributor_add` / `land:contributor_remove`) and a `user_action_events` event (`land.contributor_add` / `land.contributor_remove`) exportable via CSV.
