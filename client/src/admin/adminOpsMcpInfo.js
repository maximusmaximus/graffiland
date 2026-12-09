/**
 * Deep `"i"` popover definitions for:
 *  - Every element inside `🔌 Read-Only Ops MCP Server` (endpoint, status, auth headers,
 *    service-token pinning, PII & secret redaction, private-notes exclusion, audit chain,
 *    JSON-RPC methods, error codes, cURL/MCP config, and all 7 read-only tools)
 *  - Compact element-level `"i"` tips across Overview KPIs, Top Bar, Users, Lands,
 *    Action Stream, Schema Vault, and RBAC tabs.
 */

export const OPS_MCP_CURL_LIST = `curl -sS -X POST https://api.spray.land/api/admin/mcp \\
  -H "Content-Type: application/json" \\
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \\
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

export const OPS_MCP_INIT_SNIPPET = `{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "clientInfo": { "name": "ops-monitor-bot", "version": "1.0.0" }
  }
}`;

export const OPS_MCP_INFO_ITEMS = Object.freeze({
  serverHeader: {
    id: 'ops-mcp-header',
    icon: '🔌',
    tone: 'blue',
    title: 'Read-Only Ops MCP Server Overview',
    permission: 'CF Access Service Auth or admin:ops_mcp:read',
    endpoint: 'POST https://api.spray.land/api/admin/mcp',
    guideSection: 'agents',
    summary:
      'Dedicated JSON-RPC 2.0 Model Context Protocol server built strictly for internal monitoring, incident triage, and AI assistant queries — completely isolated from the public 60-tool worldbuilding MCP (/api/mcp).',
    chips: ['📦 sprayland-admin-ops-mcp v1.0.0', '📐 Protocol 2025-03-26', '👀 0 mutating tools'],
    bullets: [
      'Zero writes: even if a bot account is compromised, no tool exists to delete users, hide sculptures, freeze lands, transfer deeds, or edit RBAC.',
      'Supported JSON-RPC 2.0 methods: initialize, ping, notifications/initialized, tools/list, and tools/call.',
      'Every unknown or mutating tool name (e.g. delete_user) is rejected immediately with JSON-RPC error code -32602.',
      'Click any tool name below to add it straight into your 🛒 Agent Cart for prompt building!'
    ],
    codeSnippet: OPS_MCP_INIT_SNIPPET,
    copyLabel: 'Copy initialize JSON'
  },

  statusBadge: {
    id: 'ops-mcp-status',
    icon: '🚦',
    tone: 'gold',
    title: 'How Ops MCP Activation Status Works',
    guideSection: 'agents',
    summary:
      'Ops MCP intentionally fails closed (HTTP 503 CF_ACCESS_NOT_CONFIGURED) until Cloudflare Access Zero-Trust verification is enabled on the Worker.',
    bullets: [
      '🟢 Active · Service Auth — Both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD Worker secrets are configured and RS256 JWKS verification is live.',
      '🟡 Disabled until CF Access set — Add both secrets via `wrangler secret put` so unauthenticated callers can never reach Ops MCP.',
      '⚠️ In Cloudflare One → Access → Policies, you MUST choose policy action "Service Auth" (NOT "Allow") for bot Service Tokens.'
    ],
    codeSnippet: `npx wrangler secret put CF_ACCESS_TEAM_DOMAIN --config worker/wrangler.toml
npx wrangler secret put CF_ACCESS_AUD --config worker/wrangler.toml`,
    copyLabel: 'Copy wrangler cmds'
  },

  endpointChip: {
    id: 'ops-mcp-endpoint',
    icon: '🌐',
    tone: 'teal',
    title: 'Why Ops MCP Lives on api.spray.land',
    endpoint: 'POST https://api.spray.land/api/admin/mcp',
    guideSection: 'agents',
    summary:
      'Human operators use admin.spray.land (same-origin browser SSO). Automated bots post JSON-RPC 2.0 requests to api.spray.land/api/admin/mcp under a separate Service Auth Access application.',
    bullets: [
      'Only HTTP POST is accepted; returns application/json with both MCP `content[0].text` and machine-readable `structuredContent`.',
      'Keeping bots on a separate Access app lets you attach hardware-key MFA rules to humans without blocking headless monitors.'
    ],
    codeSnippet: OPS_MCP_CURL_LIST,
    copyLabel: 'Copy tools/list cURL'
  },

  serviceAuthChip: {
    id: 'ops-mcp-auth',
    icon: '🪪',
    tone: 'gold',
    title: 'Cloudflare Access Service Token Auth',
    permission: 'CF-Access-Client-Id + CF-Access-Client-Secret',
    guideSection: 'agents',
    summary:
      'Bots authenticate at the Cloudflare edge using a dedicated Service Token pair stored in your secret vault (never committed to code or shared with human logins).',
    bullets: [
      'Cloudflare Access validates the token pair at the edge and forwards a signed RS256 Cf-Access-Jwt-Assertion header carrying `common_name` (without a human email).',
      'The Worker cryptographically verifies the RS256 signature against /cdn-cgi/access/certs (10-min JWKS cache, auto key-rotation retry, ±60s clock skew).',
      'Hard blast-radius lock: Service Tokens attempting to call any human /api/admin/v2/* or /api/admin/* route are rejected with HTTP 403 SERVICE_TOKEN_MCP_ONLY.'
    ]
  },

  tokenPinningChip: {
    id: 'ops-mcp-pinning',
    icon: '📌',
    tone: 'purple',
    title: 'Optional Service Token Allowlist Pinning',
    guideSection: 'agents',
    summary:
      'Add an extra Worker-side check limiting exactly which Cloudflare Access Service Token Client IDs or common_names may invoke Ops MCP.',
    bullets: [
      'Set comma-separated IDs in Worker secret ADMIN_MCP_SERVICE_CLIENT_IDS.',
      'Even if another Service Token exists inside your Cloudflare Zero Trust team, unlisted tokens are rejected before any D1 query runs.',
      'Leave unset to allow every Service Token attached to the `api.spray.land/api/admin/mcp` Access policy.'
    ],
    codeSnippet: 'npx wrangler secret put ADMIN_MCP_SERVICE_CLIENT_IDS --config worker/wrangler.toml',
    copyLabel: 'Copy secret cmd'
  },

  redactionChip: {
    id: 'ops-mcp-redaction',
    icon: '🙈',
    tone: 'pink',
    title: 'Strict PII Redaction & Secret Vault Scrubbing',
    guideSection: 'schema',
    summary:
      'Every single Ops MCP tool response is forced through PII masking and recursive secret scrubbing before leaving the Worker.',
    bullets: [
      'Emails are masked to domain-preserving form: alice@spray.land → al***@spray.land.',
      'EVM wallet addresses are masked: 0x1234…abcd (cannot be disabled via parameters).',
      '26 exact secret column names + 8 substring rules (encrypted_wallet_json, private keys, challenges, VAPID keys, token_hash) are physically deleted recursively up to depth 8.',
      '🔒 Private admin-only comments (`admin_internal_notes`) and `admin_profile_metadata` are NEVER included in Ops MCP outputs — staff notes stay human-admin only!'
    ]
  },

  auditChip: {
    id: 'ops-mcp-audit',
    icon: '⛓️',
    tone: 'teal',
    title: 'Tamper-Evident Audit Chain Logging',
    guideSection: 'access',
    summary:
      'Every `tools/call` invocation (both successful reads and errors) appends an immutable SHA-256 hash-chained row to `admin_audit_log`.',
    bullets: [
      'Action name format: `ops_mcp:<toolName>` (filter by `ops_mcp:` in RBAC & Audit Log to inspect all bot traffic).',
      'Records actorId / common_name, `actorType: "service_token"`, arguments (scrubbed), `row_count`, hashed client IP (`ip_hash`), and Cloudflare edge `cf_colo`.',
      'Verify integrity anytime from 🔐 RBAC & Audit Log → ✓ Verify Hash Chain.'
    ]
  },

  errorCodesChip: {
    id: 'ops-mcp-errors',
    icon: '🧯',
    tone: 'danger',
    title: 'Ops MCP HTTP & JSON-RPC Error Codes',
    guideSection: 'errors',
    summary:
      'Quick reference for diagnosing automated client connection or parameter errors.',
    bullets: [
      'HTTP 503 CF_ACCESS_NOT_CONFIGURED — CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD secrets not set yet.',
      'HTTP 401 CF_ACCESS_REQUIRED — Missing, expired, or invalid Access JWT / Service Token headers.',
      'HTTP 403 SERVICE_TOKEN_MCP_ONLY — Token tried calling a human /api/admin/v2/* endpoint instead of /api/admin/mcp.',
      'JSON-RPC -32600 — Body is missing `jsonrpc: "2.0"` or `method`.',
      'JSON-RPC -32601 — Unknown RPC method (only initialize, ping, notifications/initialized, tools/list, tools/call).',
      'JSON-RPC -32602 — Unknown or non-read-only tool name rejected.'
    ]
  },

  publicVsOpsChip: {
    id: 'ops-mcp-compare',
    icon: '🔀',
    tone: 'blue',
    title: 'Ops MCP vs. Public Worldbuilding MCP',
    guideSection: 'agents',
    summary:
      'Do not mix up the two MCP servers — give public AI builders /api/mcp and keep /api/admin/mcp strictly for trusted ops monitoring.',
    bullets: [
      '🔌 Ops MCP (`/api/admin/mcp`): 7 read-only platform triage tools · Cloudflare Access Service Token · PII-redacted · audit-chained.',
      '🌍 Public MCP (`/api/mcp`): 60 spatial/worldbuilding tools (scout lands, search 13,000+ 3D assets, place voxels, chat, DAO proposals) · GLP-* pairing code or EIP-191 agent wallet.'
    ]
  }
});

export const OPS_MCP_TOOL_DOCS = Object.freeze({
  admin_overview_stats: {
    icon: '⚡',
    tone: 'teal',
    whenToUse: 'Run on a cron or morning briefing to capture total platform KPIs, queue depth, probe latency, and security posture in a single call.',
    returns: 'Human/total user counts, 24h signups & logins, land/frozen counts, live/hidden artworks, pending & expired signature counts, active mutes/strikes, 24h action totals, top 8 actions, D1 table count, latest probe health, and 200-row audit chain status.',
    params: ['None — pass empty object `{}` (`additionalProperties: false`).'],
    example: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'admin_overview_stats', arguments: {} } }
  },
  admin_search_users: {
    icon: '👤',
    tone: 'blue',
    whenToUse: 'Locate accounts by @handle, display name, or user ID substring, or list cohorts such as muted users, passkey adopters, admins, or autonomous agents.',
    returns: 'Total match count, `redacted: true`, and user rows with masked email/wallet, active RBAC roles, land/art counts, active agents, pending queue, passkey count, max strikes, and last login. Excludes private admin notes & secrets.',
    params: [
      'query (string, optional): Substring matching @username, userId, or display name.',
      'filter (enum, optional): all | admins | humans | agents | muted | passkeys.',
      'limit (integer, 1–50, default 20): Max rows returned.'
    ],
    example: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'admin_search_users', arguments: { filter: 'muted', limit: 20 } }
    }
  },
  admin_user_summary: {
    icon: '🔎',
    tone: 'blue',
    whenToUse: 'Deep-dive a single userId discovered via admin_search_users or an alert to inspect all owned lands, artworks, pairings, pending queue, and recent actions.',
    returns: 'Redacted User 360° object (`email` & `walletAddress` masked). Never includes `encrypted_wallet_json`, WebAuthn challenges, or private staff comments (`admin_internal_notes`).',
    params: ['userId (string, REQUIRED): Exact user ID (`sub`), e.g. `"google:123..."` or `"u-1"`.'],
    example: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'admin_user_summary', arguments: { userId: 'u-123' } }
    }
  },
  admin_search_lands: {
    icon: '🗺️',
    tone: 'teal',
    whenToUse: 'Find virtual lands that are frozen, hold hidden moderated art, or have pending signature requests waiting on owners.',
    returns: 'Total match count and parcel rows with displayName, geohash, ownerHandle, live/hidden artwork counts, pendingRequests, frozen flag, page/IRL views, and OG image mode.',
    params: [
      'query (string, optional): Parcel ID (GLAND-*), custom name, @owner, or geohash.',
      'filter (enum, optional): all | frozen | pending_queue | has_hidden.',
      'limit (integer, 1–50, default 25): Max rows returned.'
    ],
    example: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'admin_search_lands', arguments: { filter: 'pending_queue', limit: 25 } }
    }
  },
  admin_recent_actions: {
    icon: '📡',
    tone: 'teal',
    whenToUse: 'Tail server-side user, agent, and moderation activity across all 6 event categories to diagnose error spikes, bot loops, or recent parcel edits.',
    returns: 'Total matches + chronological events from `user_action_events` (category, action, actorLabel, parcelId, sculptureId, country/cfColo, geohash6, latencyMs, status, scrubbed meta).',
    params: [
      'category (string, optional): auth | land | sculpture | mcp | moderation | approval.',
      'action (string, optional): Action substring filter (e.g. "mcp.load_3d_model").',
      'parcelId (string, optional): Exact GLAND-* parcel ID.',
      'status (string, optional): ok | error | blocked.',
      'sinceHours (number, 0–720, default 24): Lookback window (0 = all retained).',
      'limit (integer, 1–100, default 40): Max rows returned.'
    ],
    example: {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'admin_recent_actions', arguments: { status: 'error', sinceHours: 24, limit: 40 } }
    }
  },
  admin_abuse_and_queue_report: {
    icon: '🧯',
    tone: 'gold',
    whenToUse: 'Run automated triage for active spam waves or stuck notification bells — combines abuse strikes/mutes and pending signature queue in one request.',
    returns: '`abuse` summary (L1/L2/L3 counts, PoW solved 24h, active throttled actors with decayed effectiveStrikes) + `pendingQueue` array flagging `isExpired` and `missingTargetSculpture`.',
    params: [
      'parcelId (string, optional): Restrict pending queue rows to one GLAND-* parcel.',
      'limit (integer, 1–100, default 40): Max pending requests returned.'
    ],
    example: {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'admin_abuse_and_queue_report', arguments: { limit: 40 } }
    }
  },
  admin_audit_log_tail: {
    icon: '⛓️',
    tone: 'pink',
    whenToUse: 'Continuously monitor privileged admin/bot actions and cryptographically alert if the SHA-256 hash chain ever fails verification.',
    returns: 'Latest `admin_audit_log` rows plus `integrity` object (`ok`, `checked`, `firstSeq`, `lastSeq`, `latestHash`, or `brokenAtSeq` + `brokenReason`) across up to 300 entries.',
    params: [
      'action (string, optional): Action substring filter (e.g. "rbac:", "ops_mcp:", "note:").',
      'limit (integer, 1–100, default 25): Max entries returned.',
      'verifyChain (boolean, default true): Re-hash up to 300 rows to check tamper-evidence.'
    ],
    example: {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'admin_audit_log_tail', arguments: { verifyChain: true, limit: 25 } }
    }
  }
});

/** Compact element-level `"i"` explanations for KPIs, toolbar controls, & table headers */
export const ELEMENT_INFO_TIPS = Object.freeze({
  topbarAccess: {
    id: 'tb-access',
    icon: '🪪',
    tone: 'teal',
    title: 'Cloudflare Access Edge Status',
    summary: 'Teal means your RS256 Cf-Access-Jwt-Assertion header was cryptographically verified by the Worker. Gold means CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD secrets are not set yet.',
    guideSection: 'quickstart'
  },
  topbarStepUp: {
    id: 'tb-stepup',
    icon: '🔑',
    tone: 'gold',
    title: 'Hardware Passkey Step-Up (10 min)',
    summary: 'Required (HTTP 428 STEP_UP_REQUIRED) for sensitive RBAC grants and revocations. Uses WebAuthn ES256 passkeys enrolled on spray.land (parent apex rpId: spray.land).',
    bullets: [
      'Opaque `stp_...` token is stored ONLY in browser sessionStorage and cleared on tab close.',
      'D1 stores strictly its SHA-256 hash in `admin_step_up_sessions`.',
      'Click the active green timer anytime to lock your elevated session early.'
    ],
    guideSection: 'access'
  },
  topbarCart: {
    id: 'tb-cart',
    icon: '🛒',
    tone: 'teal',
    title: 'Operator Agent Cart & Prompt Compiler',
    summary: 'Click any underlined @username, email, 0x wallet, GLAND-* land, agent name, GLP-* code, artwork, ID, or Ops MCP tool across any table to add it to this cart.',
    bullets: [
      'Add per-item notes, toggle PII redaction, optionally attach private admin comments, and pick a goal preset.',
      'Outputs a ready-to-copy AI prompt with pre-filled Ops MCP / Worldbuilding MCP JSON-RPC calls or a JSON bundle.'
    ]
  },
  topbarInfoExpand: {
    id: 'tb-info-boxes',
    icon: 'ℹ️',
    tone: 'blue',
    title: 'Inline Section Info Boxes Mode',
    summary: 'Compact "i" icons always stay visible beside every heading and control. Toggle "Boxes: ON" if you want full inline info banners expanded below every section header at once.'
  },
  kpiUsers: {
    id: 'kpi-users',
    icon: '👤',
    tone: 'teal',
    title: 'Total Human Users',
    summary: 'Counts rows in `users` excluding autonomous `agent:*` accounts. Subtext shows new signups and active logins within the past 24 hours.'
  },
  kpiLands: {
    id: 'kpi-lands',
    icon: '🗺️',
    tone: 'blue',
    title: '3D Virtual Lands',
    summary: 'Total parcels in `land_parcels`. Subtext shows how many have `freeze_placements = 1` and cumulative remote page views.'
  },
  kpiArt: {
    id: 'kpi-art',
    icon: '🗿',
    tone: 'pink',
    title: 'Live 3D Artworks',
    summary: 'Visible sculptures (`hidden = 0`). Hidden artworks are soft-suppressed from public map/AR feeds while keeping on-chain ERC-721 provenance.'
  },
  kpiQueue: {
    id: 'kpi-queue',
    icon: '🧯',
    tone: 'gold',
    title: 'Pending Signature Queue',
    summary: 'Two-way agent-to-owner approval requests still marked `pending`. Expired items stay highlighted so you can rescue stuck notification bells.'
  },
  kpiAbuse: {
    id: 'kpi-abuse',
    icon: '🚫',
    tone: 'danger',
    title: 'Active Abuse & Mutes',
    summary: 'Headline shows active manual 24-hour mutes. Subtext shows total actors currently holding > 0 stored strikes.'
  },
  kpiActions: {
    id: 'kpi-actions',
    icon: '📡',
    tone: 'teal',
    title: 'Actions (Last 24h)',
    summary: 'Unified server-side events logged in `user_action_events` over the past 24 hours across auth, mcp, approval, land, sculpture, and moderation.'
  },
  maskPii: {
    id: 'users-mask-pii',
    icon: '🙈',
    tone: 'pink',
    title: 'Mask PII (Screen-Share Safe)',
    summary: 'Redacts emails (`al***@domain`) and wallets (`0x1234…abcd`) across the table, User 360° drawer, and Land 360° drawer. Always locked ON for `analyst_readonly` roles.'
  },
  sharedReason: {
    id: 'lands-reason',
    icon: '📝',
    tone: 'gold',
    title: 'Shared Audit Reason Box',
    summary: 'Text entered here is saved into `admin_audit_log.reason` the next time you click Freeze, Hide, Cancel & Clear Bell, Mute 24h, or Clear on this tab.'
  },
  r2Offload: {
    id: 'lands-r2-offload',
    icon: '☁️',
    tone: 'gold',
    title: 'Run R2 Offload Batch',
    permission: 'admin:media:offload',
    endpoint: 'POST /api/admin/media/offload-batch',
    summary: 'Migrates up to 25 legacy inline D1 media blobs into Cloudflare R2 (`MEDIA_BUCKET`) and prunes up to 100 expired staged blobs.'
  },
  basinFlush: {
    id: 'actions-basin',
    icon: '🌊',
    tone: 'blue',
    title: 'Flush to Cloudflare Basin',
    permission: 'admin:media:offload',
    endpoint: 'POST /api/admin/v2/actions/flush-basin',
    summary: 'Streams up to 500 unexported `user_action_events` rows to your Basin pipeline for infinite R2 Apache Iceberg archival and stamps `basin_exported_at`.'
  },
  csvExport: {
    id: 'actions-csv',
    icon: '⬇️',
    tone: 'teal',
    title: 'Formula-Safe CSV Export',
    summary: 'Neutralizes spreadsheet formula injection by prefixing cells starting with `=`, `+`, `-`, `@`, tab, or CR with a single quote (`\'`), strips secret columns, and audits the export.'
  },
  verifyChain: {
    id: 'audit-verify',
    icon: '✓',
    tone: 'teal',
    title: 'Verify SHA-256 Hash Chain',
    endpoint: 'GET /api/admin/v2/audit/verify?limit=500',
    summary: 'Re-hashes up to 500 entries over 18 canonical pipe-delimited fields starting at `GENESIS`. Any edited or deleted historical row flags its exact broken sequence number.'
  },
  adminNotes: {
    id: 'profile-notes',
    icon: '🔒',
    tone: 'purple',
    title: 'Private Admin-Only Comments',
    permission: 'Read: admin:read · Write: admin:notes:write',
    endpoint: 'GET/POST /api/admin/v2/notes · PATCH/DELETE /:id',
    summary: 'Comments and profile status flags stored here are visible ONLY to verified human admins inside admin.spray.land.',
    bullets: [
      'Strictly excluded from all public APIs (/api/auth/me, /api/lands/*, /api/sculptures/*, /api/mcp, /api/archive).',
      'Also excluded from Read-Only Ops MCP service tokens (/api/admin/mcp) so external bots never leak staff remarks.',
      'Soft-deleted comments stay archived in D1 with `deleted_at` / `deleted_by`, and every create/edit/delete is logged in `admin_audit_log`.'
    ]
  },
  stewardSlots: {
    id: 'steward-slots',
    icon: '📦',
    tone: 'purple',
    title: 'Autonomous Steward Land Slots',
    summary: 'Independent EIP-191 agents start with 3 free dormant land slots and earn +2 bonus slots each time a real human awakens a parcel with 3+ block Mobile AR art (up to 50 max).'
  },
  jitExpiry: {
    id: 'rbac-jit',
    icon: '⏳',
    tone: 'gold',
    title: 'Just-In-Time (JIT) Role Expiry',
    summary: 'Auto-expires temporary role grants after 4h, 24h, 7d, or 30d without needing manual cleanup — ideal for QA cohorts or incident response.'
  },
  revokeReason: {
    id: 'rbac-revoke-reason',
    icon: '📝',
    tone: 'gold',
    title: 'Dedicated RBAC Revoke Reason',
    summary: 'Attached to `admin_audit_log.reason` the next time you click Revoke on an active role assignment (clears automatically after success; separate from Lands tab reason).'
  }
});
