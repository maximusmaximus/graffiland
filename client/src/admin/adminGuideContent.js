/**
 * Structured info-box copy & interactive Operator Guide content for the
 * isolated SPRAY.LAND God-Mode Admin Portal (`admin.spray.land`).
 *
 * Kept strictly in sync with:
 *  - shared/adminSecurity.mjs (RBAC, column denylist, audit chain, Basin, CSV)
 *  - shared/adminService.mjs (overview, users, lands, queue, agents, actions, schema)
 *  - shared/adminMcpService.mjs (7 read-only Ops MCP tools)
 *  - worker/src/index.js (/api/admin/v2/*, /api/admin/mcp, /api/admin/*)
 */

export const ADMIN_SECTION_INFO = Object.freeze({
  authGate: {
    id: 'authGate',
    icon: '🛡️',
    tone: 'teal',
    title: 'How Admin Sign-In Works',
    summary:
      'This console is isolated on admin.spray.land so regular spray.land visitors never download admin code.',
    chips: ['🌐 Edge Zero-Trust SSO', '🔑 Same-Origin API', '🚫 Fail-Closed RBAC'],
    details: [
      'When Cloudflare Access is configured, the edge verifies your SSO session before this page even loads.',
      'Your Google sign-in email must match your verified Cloudflare Access email (mismatches are blocked with 403 IDENTITY_MISMATCH).',
      'Only accounts in ADMIN_EMAILS or holding an active role in admin_role_assignments can enter — the old hardcoded fallback email is permanently removed.'
    ]
  },

  overviewKpis: {
    id: 'overviewKpis',
    icon: '⚡',
    tone: 'teal',
    title: 'Live Platform Pulse & KPIs',
    summary:
      'Real-time snapshot of users, 3D lands, live artworks, stuck approval queues, abuse mutes, and 24-hour actions.',
    chips: ['⏱️ Auto-refreshes (10s / 30s)', '📊 Counts from D1', '🧯 Spot spikes fast'],
    permission: 'admin:read',
    endpoint: 'GET /api/admin/v2/overview',
    guideSection: 'overview',
    details: [
      'Total Users displays human accounts (excluding autonomous agent:* accounts) with 24h signups and logins underneath.',
      'Pending Queue highlights how many owner approval requests await a signature and how many have already expired.',
      'Use the top-right Live interval selector (10s, 30s, or Paused) to control background polling on Overview and Action Stream.'
    ]
  },

  securityPosture: {
    id: 'securityPosture',
    icon: '🔐',
    tone: 'blue',
    title: 'What Security & Infra Posture Checks',
    summary:
      'Live status checklist confirming which defense-in-depth protections, integrations, and storage layers are active right now.',
    chips: ['⛓️ Checks last 200 audit rows', '🔒 Denylist always ON', '🌊 Basin hook status'],
    permission: 'admin:read',
    endpoint: 'GET /api/admin/v2/overview',
    guideSection: 'security',
    details: [
      'Gold badges ("Awaiting Secrets" / "Locked") mean Worker secrets have not been added yet — set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD to lock the edge gate and unlock Ops MCP.',
      'Audit Chain OK means the Worker re-hashed recent admin_audit_log rows via SHA-256 and verified every prev_hash link.',
      'Zero-Exposure Denylist strips 26 secret column names + 8 substring patterns from every admin payload automatically.'
    ]
  },

  topActions: {
    id: 'topActions',
    icon: '📊',
    tone: 'blue',
    title: 'What Top Actions (24h) Shows',
    summary:
      'The 8 most frequent server-side user and AI agent actions recorded in user_action_events over the past 24 hours.',
    chips: ['🔑 Logins', '🤖 MCP tool calls', '✍️ Approval signatures'],
    permission: 'admin:read',
    endpoint: 'GET /api/admin/v2/overview',
    guideSection: 'actions',
    details: [
      'Groups events by category + action name to expose busy AI agents, sudden login bursts, or unusual tool loops at a glance.',
      'Click "Open Stream →" to filter individual rows, inspect JSON metadata, or export a formula-safe CSV.'
    ]
  },

  clientTelemetry: {
    id: 'clientTelemetry',
    icon: '📱',
    tone: 'pink',
    title: 'What AR Sensor & Micro-Funnel Health Measures',
    summary:
      'Rolling 14-day privacy-safe funnel showing how many mobile AR sessions lock calibration, paint a first stroke, and mint art.',
    chips: ['🎯 Lock conversion', '🖌️ Stroke → Mint', 'ℹ️ Help friction taps'],
    permission: 'admin:read',
    endpoint: 'GET /api/admin/v2/overview',
    guideSection: 'overview',
    details: [
      'Raw telemetry strips PII, exact GPS coordinates, and camera frames (geohashes are truncated to 6 chars ≈ 100m and pruned after 14 days).',
      'Help Friction Taps count clicks on in-app "i" InfoTip popovers — high counts flag confusing UI areas worth simplifying.',
      'Relayer Ops Today tracks gas-free mint/relayer transactions executed today on Robinhood Chain.'
    ]
  },

  recentAudit: {
    id: 'recentAudit',
    icon: '🧾',
    tone: 'gold',
    title: 'What Recent Admin Audit Log Previews',
    summary:
      'Shows the 8 latest append-only administrative actions recorded with SHA-256 tamper-evident hash linkage.',
    chips: ['📝 Who / What / Target / Why', '⛓️ Immutable chain', '🔍 Unredacted views logged'],
    permission: 'admin:read',
    endpoint: 'GET /api/admin/v2/overview',
    guideSection: 'access',
    details: [
      'Every moderation action, land freeze, queue rescue, CSV export, Ops MCP call, Passkey step-up, and unredacted User 360° lookup appends a row.',
      'Click "View Full Chain →" to filter history, run a 500-row SHA-256 verification check, or download an audit CSV.'
    ]
  },

  roadmap: {
    id: 'roadmap',
    icon: '🗺️',
    tone: 'purple',
    title: 'God-Mode Delivery Roadmap (Phases 2–4)',
    summary:
      'Preview of upcoming modules planned on top of this Phase 1 foundation — no action needed here yet.',
    chips: ['🚩 Phase 2: Flagship Flags', '🧮 Phase 3: Read-Only SQL', '👁️ Phase 4: Live Watch'],
    guideSection: 'security',
    details: [
      'Phase 1 (live now): Isolated admin.spray.land origin, Cloudflare Access JWT verification, 6-role RBAC, Passkey step-up, Users/Lands/Agents/Actions/Schema views, audit chain, and 7-tool Ops MCP.',
      'Phase 2–4 cards summarize the approved roadmap in docs/ADMIN_PORTAL_SETUP.md and client/src/admin/README.md.'
    ]
  },

  usersDirectory: {
    id: 'usersDirectory',
    icon: '👤',
    tone: 'teal',
    title: 'Users 360° Account Directory',
    summary:
      'Search and filter every human and AI agent account, toggle screen-share-safe PII masking, and click any row to inspect their full dossier.',
    chips: ['🔍 Search @handle / email / 0x / ID', '🙈 Mask PII toggle', '🖱️ Click row → 360° Drawer'],
    permission: 'admin:users:read_redacted / admin:users:read',
    endpoint: 'GET /api/admin/v2/users',
    guideSection: 'users',
    details: [
      'Cohort pills filter by: all, humans, admins (RBAC or legacy), agents (agent:*), passkeys (enrolled hardware keys), and muted (active mute or cooldown).',
      'analyst_readonly accounts always see masked emails (al***@domain) and wallets (0x1234…abcd) — the Mask PII checkbox locks ON.',
      'Encrypted wallet blobs (encrypted_wallet_json) are physically excluded from the query and can never be viewed.'
    ]
  },

  user360Drawer: {
    id: 'user360Drawer',
    icon: '🔎',
    tone: 'blue',
    title: 'User 360° Dossier Drawer',
    summary:
      'Single-user investigation panel combining wallet, passkeys, RBAC roles, owned lands, tried features, recent actions, and quick moderation buttons.',
    chips: ['🧾 Unredacted views are audited', '🔇 Quick 24h Mute', '✅ Clear Strikes'],
    permission: 'admin:users:read_redacted (mute: admin:moderate)',
    endpoint: 'GET /api/admin/v2/users/:userId',
    guideSection: 'users',
    details: [
      'Opening an unredacted dossier automatically appends a user:view_360 record to admin_audit_log for compliance.',
      'Press Esc or click outside the drawer to close it without losing your search filters.'
    ]
  },

  landsOpsHeader: {
    id: 'landsOpsHeader',
    icon: '🧭',
    tone: 'teal',
    title: 'Lands, Art & Moderation Operations Hub',
    summary:
      'Central workspace for freezing parcels, purging social OG caches, rescuing stuck notification bells, hiding abusive 3D art, and managing spam mutes.',
    chips: ['📝 Shared audit reason box', '☁️ R2 media offload batch', '⚡ All actions auto-audited'],
    permission: 'admin:lands:read / write · admin:moderate · admin:queue:rescue',
    endpoint: '/api/admin/v2/lands · /queue/signatures · /api/admin/sculptures · /abuse',
    guideSection: 'lands',
    details: [
      'Tip: Type a reason in the input bar BELOW the subtabs BEFORE clicking Freeze, Hide, Cancel, Mute, or Clear — that note is saved straight into admin_audit_log.',
      '☁️ Run R2 Offload Batch migrates up to 25 legacy inline D1 media blobs to R2 storage and prunes up to 100 expired staged blobs.'
    ]
  },

  landsSubtab: {
    id: 'landsSubtab',
    icon: '🗺️',
    tone: 'blue',
    title: 'Virtual Lands Management',
    summary:
      'Find any parcel by GLAND-* ID, custom name, @owner, or geohash to check artwork counts, views, freeze status, or refresh its social share image.',
    chips: ['❄️ Freeze blocks new placements', '🧹 Purge OG refreshes X/link cards', '↗ Open parcel live'],
    permission: 'admin:lands:read (actions: admin:lands:write)',
    endpoint: 'GET /api/admin/v2/lands · POST /:parcelId/freeze · POST /:parcelId/purge-og',
    guideSection: 'lands',
    details: [
      'Freezing a Land sets freeze_placements = 1 so no new community or agent placements can land on it until unfrozen, and automatically purges its OG edge cache.',
      'Purge OG forces Cloudflare edge cache to regenerate preview PNG cards for X, Discord, and Open Graph shares.',
      'Filter pills help you instantly spot lands with pending_queue items, frozen status, or has_hidden moderated art.'
    ]
  },

  queueSubtab: {
    id: 'queueSubtab',
    icon: '🧯',
    tone: 'gold',
    title: 'Pending Queue Rescue (Stuck Notification Bells)',
    summary:
      'Inspect agent/owner two-way signature requests and safely cancel stuck, expired, or orphaned pending items to clear a user’s notification bell.',
    chips: ['⏰ Flags EXPIRED items', '👻 Flags TARGET MISSING items', '🔔 Cancelling clears owner bell'],
    permission: 'admin:lands:read (cancel: admin:queue:rescue)',
    endpoint: 'GET /api/admin/v2/queue/signatures · POST /:id/cancel',
    guideSection: 'lands',
    details: [
      'EXPIRED means the request passed its expires_at deadline without being signed.',
      'TARGET MISSING means a delete/update request points to a sculpture that no longer exists (the #1 cause of stuck notification bells).',
      'Clicking "Cancel & Clear Bell" marks the request cancelled, purges the land OG cache, and writes a before/after audit record.'
    ]
  },

  sculpturesSubtab: {
    id: 'sculpturesSubtab',
    icon: '🗿',
    tone: 'pink',
    title: '3D Art Moderation (Hide / Unhide)',
    summary:
      'Review up to 120 matching artworks with Proof-of-Location scores and immediately hide or restore items for safety, spam, or DMCA takedowns.',
    chips: ['🔒 Soft-hide (non-destructive)', '🧹 Auto-purges OG cache', '⛓️ On-chain NFT stays intact'],
    permission: 'admin:read (toggle: admin:moderate)',
    endpoint: 'GET /api/admin/sculptures · POST /api/admin/sculptures/:id/visibility',
    guideSection: 'lands',
    details: [
      'Hiding an artwork removes it from public map, AR, and share feeds while keeping its on-chain ERC-721 provenance and IPFS history auditable.',
      'Enter a takedown/policy reason in the audit reason box above before pressing Hide (max 160 chars).',
      'Every Hide / Unhide automatically purges both the sculpture and parent parcel OG edge caches.'
    ]
  },

  abuseSubtab: {
    id: 'abuseSubtab',
    icon: '🚫',
    tone: 'danger',
    title: 'Abuse Guard Strikes & Mutes',
    summary:
      'View actors flagged by progressive rate limiting and either clear false-positive strikes or place spammers into a 24-hour cooling box.',
    chips: ['📉 Decay: −1 strike / 30 min', '🔇 Mute = 24h + 5 strikes + ticker off', '✅ Clear resets actor'],
    permission: 'admin:read (clear: admin:moderate:clear · mute: admin:moderate)',
    endpoint: 'GET /api/admin/abuse · POST /abuse/clear · POST /abuse/mute',
    guideSection: 'lands',
    details: [
      'Automatic strike ladder: L1 Cooldown at 3 strikes (5s → 180s backoff), L2 Micro-PoW at 15 strikes, L3 Cooling Box at 30 strikes. Max stored strikes: 100.',
      'Automatic limits NEVER issue 24h lockouts on their own — only an admin clicking "Mute 24h" applies a 24-hour manual mute + hides the actor from the live activity ticker.',
      'Use "Clear" to help legitimate power users or QA testers immediately exit a cooldown.'
    ]
  },

  opsMcp: {
    id: 'opsMcp',
    icon: '🔌',
    tone: 'blue',
    title: 'Read-Only Ops MCP Server (For Trusted Agents)',
    summary:
      'Dedicated JSON-RPC 2.0 MCP endpoint strictly for automated monitoring & triage bots — completely separate from the public 60-tool worldbuilding MCP.',
    chips: ['👀 100% Read-Only (0 writes)', '🙈 Auto PII-Redacted', '⛓️ Every call audited'],
    permission: 'Cloudflare Access Service Auth or admin:ops_mcp:read',
    endpoint: 'POST https://api.spray.land/api/admin/mcp (JSON-RPC 2.0)',
    guideSection: 'agents',
    details: [
      'Returns 503 CF_ACCESS_NOT_CONFIGURED until CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD Worker secrets are set.',
      'Service Tokens are locked out of human /api/admin/v2/* routes (403 SERVICE_TOKEN_MCP_ONLY) and may optionally be pinned via ADMIN_MCP_SERVICE_CLIENT_IDS.',
      'Supports initialize, ping, notifications/initialized, tools/list, and tools/call across the 7 fixed read-only tools shown below.'
    ]
  },

  pairedAgents: {
    id: 'pairedAgents',
    icon: '🤖',
    tone: 'teal',
    title: 'Paired AI Agents (Property Owner Pairings)',
    summary:
      'Lists GLP-* pairing codes linking human property owners to external AI assistants (Claude, Cursor, OpenClaw, GrokBot, Hermes, etc.).',
    chips: ['🔗 Shows GLP-* codes', '🟢 connected vs 🟡 pending', '🕒 Last active timestamp'],
    permission: 'admin:agents:read',
    endpoint: 'GET /api/admin/v2/agents',
    guideSection: 'agents',
    details: [
      'Filter by agent name, @owner handle, or pairing code substring — this same filter also searches the Autonomous EIP-191 Land Stewards table right below.',
      'For analyst_readonly callers, agent EVM wallet addresses returned by the API are automatically redacted.'
    ]
  },

  autonomousStewards: {
    id: 'autonomousStewards',
    icon: '🏛️',
    tone: 'purple',
    title: 'Autonomous EIP-191 Land Stewards',
    summary:
      'Displays independent AI agent accounts registered via EIP-191 wallet challenge (zero Google OAuth), including land slots, awakened parcels, XP, and reputation.',
    chips: ['🧩 Shows framework', '📦 Used / Max land slots', '⭐ Awakened + XP / Rep'],
    permission: 'admin:agents:read',
    endpoint: 'GET /api/admin/v2/agents (accounts)',
    guideSection: 'agents',
    details: [
      'Starter agents begin with 3 dormant land slots and unlock +2 slots per human-awakened land (up to 50 max).',
      'Shares the search box in the Paired AI Agents card above (matches steward name, framework, or agentId).',
      'EVM wallet addresses are automatically masked (0x1234…abcd) for analyst_readonly callers.'
    ]
  },

  actionStream: {
    id: 'actionStream',
    icon: '📡',
    tone: 'teal',
    title: 'Unified User & Agent Action Stream',
    summary:
      'Chronological server-side activity tape across all 6 categories (auth, mcp, approval, land, sculpture, moderation) — with expandable JSON and safe CSV export.',
    chips: ['🔥 30d hot in D1', '🖱️ Click row → full JSON', '🛡️ Formula-safe CSV export'],
    permission: 'admin:actions:read (flush: admin:media:offload)',
    endpoint: 'GET /api/admin/v2/actions · POST /actions/flush-basin',
    guideSection: 'actions',
    details: [
      'Live emitters cover all 6 filter categories: auth (google_login), mcp (mcp.<tool>), approval (mobile_sign, agent_sign), land (claim, volume_update, checkin, settings_update), sculpture (publish, visibility_update, edit, transfer), and moderation (land_freeze/unfreeze, queue_cancel, abuse_clear, abuse_mute, sculpture_hide/unhide).',
      'Export CSV downloads up to 250 filtered rows, neutralizes Excel formula injection (=, +, -, @, tab, CR), strips forbidden columns, and logs an audit entry.',
      'When Cloudflare Basin secrets are set, cron streams unexported rows to R2 Iceberg every 30 min (keeping a 60d outage buffer), or click 🌊 Flush to Basin to push 500 rows now.'
    ]
  },

  schemaVault: {
    id: 'schemaVault',
    icon: '🗄️',
    tone: 'danger',
    title: 'D1 Schema Vault & Zero-Exposure Column Denylist',
    summary:
      'Live read-only introspector of every D1 SQLite table, domain classification, row count, and secret column physically blocked by the security layer.',
    chips: ['🖱️ Click row → inspect columns', '🔑 Primary keys', '🔒 Vault-blocked secrets'],
    permission: 'admin:schema:read',
    endpoint: 'GET /api/admin/v2/schema',
    guideSection: 'schema',
    details: [
      'Rows marked 🔒 (such as encrypted_wallet_json, WebAuthn challenges, VAPID/private keys, and token_hash) are stripped recursively by shared/adminSecurity.mjs — even for super_admin.',
      '26 exact column names + 8 substring patterns are blocked across all admin API responses, audit before/after snapshots, Ops MCP outputs, and CSV exports.',
      'Tables are auto-grouped into 11 domain badges using live sqlite_master and PRAGMA table_info metadata.'
    ]
  },

  rbacAssignments: {
    id: 'rbacAssignments',
    icon: '👥',
    tone: 'gold',
    title: 'RBAC Role Assignments (Permanent & JIT)',
    summary:
      'Grant or revoke least-privilege admin roles for human accounts — including Just-In-Time (JIT) auto-expiring access for temporary QA or incident response.',
    chips: ['🔑 Requires Passkey Step-Up', '⏳ JIT: 4h / 24h / 7d / 30d', '🛟 Last super_admin protected'],
    permission: '* (super_admin + 10-min Passkey step-up)',
    endpoint: 'GET /api/admin/v2/rbac · POST /rbac/grant · POST /rbac/revoke',
    guideSection: 'access',
    details: [
      'Tap "🔑 Elevate Passkey" in the top bar BEFORE granting or revoking a role, otherwise the API returns 428 STEP_UP_REQUIRED.',
      'A mandatory reason (at least 3 characters) is required on every grant; use the dedicated revoke reason input right above the assignments table before clicking Revoke.',
      'Safety rails: autonomous agent:* accounts cannot receive human admin roles, and revoking the very last active super_admin is blocked (409) to prevent lockout.'
    ]
  },

  roleMatrix: {
    id: 'roleMatrix',
    icon: '📋',
    tone: 'blue',
    title: 'Least-Privilege Role Matrix (6 System Roles)',
    summary:
      'Reference catalog of the 6 seeded RBAC roles ranked from full super_admin down to read-only analyst and support agent.',
    chips: ['🎯 Assign minimum needed', '🧩 Roles stack additively', '🙈 Analyst = auto-masked PII'],
    permission: 'admin:audit:read',
    endpoint: 'GET /api/admin/v2/rbac',
    guideSection: 'access',
    details: [
      'If a user holds multiple active roles, their permissions combine (union) and the highest-rank role becomes their primary badge.',
      'When an operator logs in via Google OAuth, existing active RBAC roles keep users.is_admin = 1 automatically even while rotating ADMIN_EMAILS.'
    ]
  },

  auditLog: {
    id: 'auditLog',
    icon: '⛓️',
    tone: 'teal',
    title: 'Tamper-Evident SHA-256 Audit Log',
    summary:
      'Immutable append-only ledger of every privileged action where each row hashes its own fields together with the previous row’s SHA-256 hash.',
    chips: ['✓ Verify Hash Chain (500 rows)', '⬇ Export CSV (200 rows)', '🌐 Records colo + hashed IP'],
    permission: 'admin:audit:read',
    endpoint: 'GET /api/admin/v2/audit · GET /api/admin/v2/audit/verify',
    guideSection: 'access',
    details: [
      'Row #1 links back to prev_hash = "GENESIS". Modifying or deleting any past row immediately breaks verification and pinpoints the exact broken sequence number.',
      'Hash tips show the first 12 hex characters of the 64-char SHA-256 entry_hash. Filter by action prefix like rbac:, ops_mcp:, moderation:, land:, queue:, user:, or export:.',
      'Passkey-elevated actions display a 🔑 step-up tag under the actor column so auditors can confirm hardware key presence.'
    ]
  },

  guideTab: {
    id: 'guideTab',
    icon: '📖',
    tone: 'purple',
    title: 'Interactive Admin Operator Guide',
    summary:
      'Everything you need to operate admin.spray.land safely — plain-English feature walkthroughs, RBAC reference, incident playbooks, and troubleshooting.',
    chips: ['🔍 Instant topic search', '⚡ 1-click jump to any tab', '📄 Mirrors docs/ADMIN_PORTAL_SETUP.md'],
    details: [
      'Looking for full wire-level API contracts, database columns, and CSP specs? See client/src/admin/README.md in the repository.',
      'Need to toggle section info boxes on or off while working? Click "ℹ️ Info Boxes" in the top bar anytime.'
    ]
  }
});

export const ADMIN_GUIDE_ROLES = Object.freeze([
  {
    slug: 'super_admin',
    rank: 100,
    emoji: '👑',
    label: 'Super Admin (God Mode)',
    tone: 'pink',
    summary: 'Wildcard (*) control over every tab, kill switch, RBAC grant/revoke, and elevated action.',
    can: ['Everything across all tabs', 'Grant & revoke RBAC roles (🔑 step-up)', 'Unredacted PII views & CSV exports'],
    cannot: ['View vault-blocked secret columns (e.g. encrypted_wallet_json)', 'Revoke the very last active super_admin']
  },
  {
    slug: 'ops_admin',
    rank: 80,
    emoji: '⚙️',
    label: 'Operations Admin',
    tone: 'teal',
    summary: 'Day-to-day platform operations, moderation, land freeze, queue rescue, R2 offload, Basin flush, and Ops MCP.',
    can: ['Full Users/Lands/Agents/Actions/Schema/Audit reads', 'Freeze lands, purge OG, hide art, mute/clear abuse', 'Rescue stuck queues, run R2 offload & Basin flush'],
    cannot: ['Grant or revoke RBAC roles']
  },
  {
    slug: 'feature_manager',
    rank: 60,
    emoji: '🚩',
    label: 'Feature Manager',
    tone: 'blue',
    summary: 'Scoped for user cohorts, feature groups, and progressive rollouts (Phase 2 ready).',
    can: ['Overview, Users 360°, and Action Stream reads', 'Feature flag & user group permissions'],
    cannot: ['Moderate art, freeze lands, view audit log, or touch RBAC']
  },
  {
    slug: 'trust_safety',
    rank: 55,
    emoji: '🛡️',
    label: 'Trust & Safety',
    tone: 'gold',
    summary: 'Focused moderation role for abusive content, spam mutes, cooldown clearing, land freezes, and audit inspection.',
    can: ['Hide/unhide 3D art, mute 24h, clear strikes, freeze lands', 'Read Users 360°, Agents, Actions & Audit Log'],
    cannot: ['Rescue signature queues, run R2 offload, use Ops MCP, or edit RBAC']
  },
  {
    slug: 'analyst_readonly',
    rank: 40,
    emoji: '📊',
    label: 'Analyst (Read-Only)',
    tone: 'blue',
    summary: 'Zero-mutation insight role with automatic PII masking on emails and wallet addresses.',
    can: ['Overview KPIs, redacted Users, Lands, Agents, Actions & Schema', 'Read-only Ops MCP tool queries'],
    cannot: ['See unmasked emails/wallets', 'Perform any write, mute, hide, or queue action']
  },
  {
    slug: 'support_agent',
    rank: 30,
    emoji: '🎧',
    label: 'Support Agent',
    tone: 'teal',
    summary: 'Customer helper role for investigating an account, clearing false-positive cooldowns, and unsticking bells.',
    can: ['Look up Users 360°, Lands & Action Stream', 'Clear abuse cooldowns/strikes', 'Cancel stuck pending signature requests'],
    cannot: ['Mute users, hide art, freeze lands, inspect schema/audit, or edit RBAC']
  }
]);

export const ADMIN_GUIDE_SECTIONS = Object.freeze([
  {
    id: 'quickstart',
    icon: '🚀',
    title: 'Quick Start & Top-Bar Controls',
    subtitle: 'Master navigation, keyboard shortcuts, Passkey elevation, and live polling in 60 seconds.',
    tone: 'teal',
    cards: [
      {
        heading: '🔐 How Authentication Works',
        items: [
          'Edge Gate: When Cloudflare Access secrets are active, Access verifies your SSO + MFA before admin.spray.land loads.',
          'App Session: Sign in with Google SSO (must match your Cloudflare Access email). In local dev with ALLOW_DEV_GOOGLE_AUTH=true, you can use Dev Sign In or paste a session JWT.',
          'Same-Origin API: All portal requests go to /api/admin/v2/* and /api/admin/* on admin.spray.land so one Access cookie covers both UI and API.'
        ]
      },
      {
        heading: '🎛️ Top-Bar Buttons Explained',
        items: [
          '🔍 Command Palette (Ctrl+K / Cmd+K): Fuzzy-jump to any tab, search @users, emails, or GLAND-* parcels from anywhere. Press Esc to close.',
          '🛒 Agent Cart & Prompt Compiler: Click ANY underlined @username, email, 0x wallet, GLAND-* land, agent name, GLP-* code, artwork, ID, hash, or Ops MCP tool across any table to add it to your cart. Open 🛒 Cart in the top bar to attach notes, pick a task preset, toggle PII masking or private admin notes, and copy a compiled AI agent prompt (or JSON bundle).',
          '● CF Access Badge: Teal = RS256 Cloudflare Access JWT verified at the edge. Gold = running on session auth only until Worker secrets are set.',
          '🔑 Elevate Passkey: Unlocks a 10-minute hardware WebAuthn session (rpId: spray.land) for sensitive actions like RBAC grants/revokes. Click the active timer to lock early.',
          'ℹ️ Compact "i" Icons & Boxes Toggle: Click any circular "i" icon next to a heading, KPI, control, or Ops MCP tool for instant stay-open specs & copyable JSON-RPC snippets. Use "ℹ️ Boxes: OFF / ON" in the top bar to expand or collapse inline section banners globally.',
          'Live 10s / 30s / Paused + ↻ Refresh: Controls background auto-polling on Overview & Action Stream, or forces an instant reload on any tab.'
        ]
      },
      {
        heading: '📱 Mobile Emergency Mode',
        items: [
          'On screens ≤ 900px wide, the left sidebar automatically switches to a scrollable bottom navigation bar.',
          'Great for checking live KPIs, muting a spammer, hiding abusive art, or cancelling a stuck notification bell right from your phone.'
        ]
      }
    ]
  },
  {
    id: 'overview',
    icon: '⚡',
    title: 'Overview & Pulse',
    subtitle: 'Your mission-control dashboard for platform health, security posture, and recent admin activity.',
    tone: 'teal',
    targetTab: 'overview',
    cards: [
      {
        heading: '📈 6 Live KPI Cards',
        items: [
          'Total Users — Human accounts (excluding agent:*), plus +24h new signups and 24h active logins.',
          '3D Virtual Lands — Total parcels minted/claimed, frozen count, and total cumulative page views.',
          'Live 3D Artworks — Visible sculptures (hidden = 0), +24h created, and hidden moderation count.',
          'Pending Queue — Unresolved signature requests waiting on owners, expired count, and connected AI pairings.',
          'Abuse & Mutes — Active manual 24h mutes and total actors currently holding > 0 strikes.',
          'Actions (24h) — Unified server events in the last 24h, live D1 table count, and total audit log rows.'
        ]
      },
      {
        heading: '🧩 Dashboard Cards Below the KPIs',
        items: [
          '🔐 Security & Infra Posture — Verifies removed ADMIN_EMAILS fallback, active Zero-Exposure denylist, CF Access, Ops MCP, Basin hook, passkey-enrolled users, chain network, and R2/KV storage.',
          '📊 Top Actions (24h) — Top 8 category/action pairs by volume over the last 24 hours.',
          '📱 AR Sensor & Micro-Funnel (14d) — Privacy-safe mobile calibration starts/locks, first strokes, confirmed mints, "i" help-friction taps, and relayer ops today.',
          '🧾 Recent Admin Audit Log — Preview of the 8 newest hash-chained admin events.',
          '🗺️ Roadmap Cards — Summary of upcoming Phase 2 (Flagship Flags), Phase 3 (SQL Workbench), and Phase 4 (Live Watch).'
        ]
      }
    ]
  },
  {
    id: 'users',
    icon: '👤',
    title: 'Users 360° & Dossier Drawer',
    subtitle: 'Investigate any human or AI account safely, mask PII on calls, and run quick moderation.',
    tone: 'blue',
    targetTab: 'users',
    cards: [
      {
        heading: '🔍 Searching & Cohort Filters',
        items: [
          'Search matches @username, email, 0x wallet address, user ID (sub), or display name.',
          '6 one-click filter chips: all · humans · admins · agents · passkeys · muted.',
          'Columns show user #, display name + wallet, email, RBAC roles, Lands / Art counts, connected Agents / pending Queue, Passkey count, Strikes / MUTED badge, and Last Login (UTC).'
        ]
      },
      {
        heading: '🙈 Screen-Share-Safe PII Masking',
        items: [
          'Check "Mask PII (screen-share safe)" to turn emails into al***@domain.com and wallets into 0x1234…abcd in both the table AND the slide-over drawer.',
          'analyst_readonly operators always get masked PII enforced server-side (cannot uncheck).'
        ]
      },
      {
        heading: '🔎 User 360° & 🗺️ Land 360° Profiles + 🔒 Private Admin Notes',
        items: [
          'Click any user row (or 💬 badge / 🔎 peek icon) to open their 3-tab User 360° profile: 📋 Profile & Assets (bio, payout wallet, passkeys, lands, artworks, GLP-* pairings, tried features), 💬 Admin Notes, and 📡 Activity.',
          'Click any land row (or 💬 badge / 🔎 peek icon) to open the 3-tab Land 360° profile: 📋 Parcel & Assets (owner, volume, chat/edit/OG settings, artworks, freeze/purge controls), 💬 Admin Notes, and 📡 Activity.',
          '🔒 Private Admin-Only Comments & Status Flags (normal / vip / verified_creator / watch / restricted / escalated): stored in D1 (`0028_admin_internal_notes.sql`), strictly invisible to regular users, public APIs, AND read-only Ops MCP bot tokens. Supports categories, severities, tags, pinning, inline edit, and soft-delete (all hash-chain audited).',
          'Compliance note: Viewing an unredacted User 360° dossier automatically logs a user:view_360 event to admin_audit_log.'
        ]
      }
    ]
  },
  {
    id: 'lands',
    icon: '🗺️',
    title: 'Lands, Art, Queue Rescue & Abuse',
    subtitle: 'Four specialized operational subtabs plus a shared audit reason box and R2 media offload tool.',
    tone: 'gold',
    targetTab: 'lands',
    cards: [
      {
        heading: '📝 Shared Controls (Top of Tab)',
        items: [
          'Audit Reason Box — Type your explanation BEFORE pressing Freeze, Hide, Cancel, Mute, or Clear so it records cleanly in admin_audit_log.',
          '☁️ Run R2 Offload Batch — Moves up to 25 legacy inline D1 media blobs into Cloudflare R2 and prunes up to 100 expired staged blobs.'
        ]
      },
      {
        heading: '🗺️ Subtab 1: Lands',
        items: [
          'Search by GLAND-* parcel ID, custom name, @owner, or geohash; filter by all, pending_queue, frozen, or has_hidden.',
          'Freeze / Unfreeze sets freeze_placements to block or re-open new community/agent art placements and auto-purges the parcel OG cache.',
          'Purge OG immediately invalidates edge-cached social preview images for X / Open Graph cards.'
        ]
      },
      {
        heading: '🧯 Subtab 2: Pending Queue Rescue',
        items: [
          'Filter two-way agent signature requests by pending, cancelled, executed, rejected, or all.',
          'Look for red EXPIRED or TARGET MISSING badges — those indicate stuck requests keeping a user’s notification bell lit.',
          'Click "Cancel & Clear Bell" to resolve the stuck request, purge the land OG cache, and log before/after state.'
        ]
      },
      {
        heading: '🗿 Subtab 3: 3D Art Moderation',
        items: [
          'Filter up to 120 artworks by title, GLAND-*, UUID, or creator name, checking Proof-of-Location (PoL) score (0–100).',
          'Hide / Unhide is non-destructive: hidden art disappears from public map/AR/share feeds while on-chain ERC-721 provenance and IPFS history remain intact.'
        ]
      },
      {
        heading: '🚫 Subtab 4: Abuse & Mutes',
        items: [
          'Automatic progressive slowdown ladder: L1 Cooldown at 3 strikes (5s → 10s → 20s → 45s → 90s → 180s), L2 Micro-PoW at 15 strikes, L3 Cooling Box at 30 strikes. Strikes decay automatically at −1 per 30 minutes of clean behavior.',
          'Clear resets cooldowns and strikes for false positives (requires admin:moderate:clear).',
          'Mute 24h locks an abusive actor for 24 hours, adds 5 strikes, and suppresses them from the live activity ticker (requires admin:moderate).'
        ]
      }
    ]
  },
  {
    id: 'agents',
    icon: '🤖',
    title: 'AI Agents & Read-Only Ops MCP',
    subtitle: 'Monitor paired owner agents and connect trusted automation to the zero-write Ops MCP server.',
    tone: 'blue',
    targetTab: 'agents',
    cards: [
      {
        heading: '🔌 Read-Only Ops MCP (POST https://api.spray.land/api/admin/mcp)',
        items: [
          'Protocol: MCP JSON-RPC 2.0 (2025-03-26), server sprayland-admin-ops-mcp v1.0.0.',
          'Strictly 7 read-only tools: admin_overview_stats · admin_search_users · admin_user_summary · admin_search_lands · admin_recent_actions · admin_abuse_and_queue_report · admin_audit_log_tail.',
          'All outputs enforce PII redaction (emails & wallets masked) and strip forbidden secret columns. Every tools/call is appended to admin_audit_log as ops_mcp:<tool>.',
          'Auth: Requires a Cloudflare Access Service Auth token (CF-Access-Client-Id + CF-Access-Client-Secret) — optionally pinned via ADMIN_MCP_SERVICE_CLIENT_IDS. Service tokens are blocked from human /api/admin/v2/* routes.'
        ]
      },
      {
        heading: '🤖 Paired AI Agents (GLP-*) & 🏛️ Autonomous Stewards',
        items: [
          'Paired Agents table tracks GLP-XXXX-XXXX-XXXX-XXXX pairing codes linking human property owners to personal AI assistants (connected vs pending + last active UTC).',
          'Autonomous EIP-191 Land Stewards table lists independent agent accounts with framework badge, wallet (masked for analyst_readonly), used/max land slots, awakened lands count, XP/reputation, status, and last seen timestamp.',
          'Both tables share the filter bar above. Public worldbuilding MCP lives at POST /api/mcp (60 tools); Ops MCP is exclusively for internal monitoring bots.'
        ]
      }
    ]
  },
  {
    id: 'actions',
    icon: '📡',
    title: 'Action Stream, CSV Export & Basin',
    subtitle: 'Filter server-side event logs, expand raw JSON payloads, export safe CSVs, and archive to R2 Iceberg.',
    tone: 'teal',
    targetTab: 'actions',
    cards: [
      {
        heading: '🎛️ Filters & Row Inspection',
        items: [
          'Filter by Category (auth, mcp, approval, land, sculpture, moderation), Action substring, GLAND-* parcel ID, Status (ok, error, blocked), and Time Window (1h, 24h, 7d, 30d, All retained).',
          'Live emitters cover all 6 categories: auth.google_login · mcp.<toolName> · approval.mobile_sign / agent_sign · land.claim / volume_update / checkin / settings_update · sculpture.publish / visibility_update / edit / transfer · moderation.land_freeze / land_unfreeze / queue_cancel / abuse_clear / abuse_mute / sculpture_hide / sculpture_unhide.',
          'Click any row to unfold the full scrubbed JSON payload (latency, actor, country/CF colo, 6-char geohash, Basin checkpoint, meta).'
        ]
      },
      {
        heading: '⬇ Formula-Safe CSV Export',
        items: [
          'Exports up to 250 matching rows as RFC 4180 CSV with Content-Disposition: attachment and Cache-Control: no-store.',
          'Neutralizes spreadsheet formula injection by prefixing values starting with =, +, -, @, tab, or CR with a single quote (\').',
          'Every export is recorded in admin_audit_log (export:user_actions_csv) with exported row count.'
        ]
      },
      {
        heading: '🌊 Cloudflare Basin Archival (30d Hot → Infinite Iceberg)',
        items: [
          'Events stay hot in D1 user_action_events for 30 days.',
          'When BASIN_PIPELINE_ENDPOINT (and optional BASIN_PIPELINE_TOKEN) are set, the 30-minute Worker cron streams unexported rows in JSON batches and stamps basin_exported_at.',
          'If Basin is temporarily unreachable, unexported rows stay buffered up to 60 days (2× retention) before pruning. Use 🌊 Flush to Basin to push 500 rows on demand.'
        ]
      }
    ]
  },
  {
    id: 'schema',
    icon: '🗄️',
    title: 'D1 Schema Vault & Secret Denylist',
    subtitle: 'Auto-introspect every database table and audit which secret columns are permanently blocked.',
    tone: 'danger',
    targetTab: 'schema',
    cards: [
      {
        heading: '🗂️ Live Table Introspection',
        items: [
          'Reads live sqlite_master and PRAGMA table_info metadata to list every D1 table (82 in schema.sql), live row count, column count, and domain badge.',
          '11 auto-classified domains: Admin/RBAC/Audit · Abuse & Security · Identity & Users · AI Agents & MCP · Governance & DAOs · Commerce & Deeds · Social & Chat · 3D Artworks & Media · Interactive Primitives · Lands & Spatial · Telemetry & Ops.',
          'Click any table row to expand its columns — 🔑 marks primary keys, 🔒 marks vault-blocked columns.'
        ]
      },
      {
        heading: '🔒 Zero-Exposure Column Denylist (Always Active)',
        items: [
          'Blocks 26 exact column names: encrypted_wallet_json, challenge, challenge_nonce, vapid_private_key, private_key, private_key_pem, private_key_jwk, session_secret, wallet_encryption_key, pin_master_kek, pinata_jwt, oauth_token, access_token, refresh_token, password, password_hash, api_secret, client_secret, token_hash, room_key_secret, wrapped_key, auth_secret, p256dh, push_auth (+ compact variants).',
          'Also blocks 8 substring matches: encrypted_wallet, private_key, password_hash, session_secret, client_secret, oauth_token, refresh_token, token_hash.',
          'Applied recursively (cycle-safe up to depth 8) across API JSON, audit before/after diffs, Ops MCP, and CSV exports — even for super_admin.'
        ]
      }
    ]
  },
  {
    id: 'access',
    icon: '🔐',
    title: 'RBAC, Passkey Step-Up & Audit Chain',
    subtitle: 'Manage least-privilege team access, temporary JIT grants, hardware key elevation, and SHA-256 chain verification.',
    tone: 'pink',
    targetTab: 'access',
    showRoleMatrix: true,
    cards: [
      {
        heading: '🔑 Hardware Passkey Step-Up Lifecycle',
        items: [
          '1. Register a WebAuthn Passkey on your account at spray.land (Profile → Settings). Because rpId defaults to parent apex spray.land, it works seamlessly on admin.spray.land.',
          '2. Click "🔑 Elevate Passkey" in the top bar. The Worker issues a 3-minute assertion challenge, verifies your signature, and mints an opaque stp_... token valid for 10 minutes.',
          '3. The raw token lives ONLY in browser sessionStorage (sent via X-Admin-Step-Up); D1 stores strictly its SHA-256 hash in admin_step_up_sessions.',
          '4. Click the active green countdown timer anytime to revoke your elevated session early.'
        ]
      },
      {
        heading: '👥 Granting & Revoking Roles (JIT Safety)',
        items: [
          'Only super_admin with an active Passkey step-up can call POST /rbac/grant or /rbac/revoke.',
          'Target any human user by @username, email, or userId; provide a mandatory reason (≥ 3 chars); choose Permanent or JIT auto-expiry (4h, 24h, 7d, 30d).',
          'Safety locks: autonomous agent:* accounts are rejected (400), and revoking the last active super_admin is rejected (409) so you can never lock yourself out.'
        ]
      },
      {
        heading: '⛓️ Tamper-Evident SHA-256 Audit Chain',
        items: [
          'Each entry computes SHA-256 over 18 canonical pipe-delimited fields including seq, prev_hash ("GENESIS" for #1), timestamp, actor, role, access_mode, step_up_id, action, target, reason, status, row_count, and scrubbed before/after/meta JSON.',
          'Click "✓ Verify Hash Chain" to cryptographically verify up to 500 entries — any edited or deleted row surfaces immediately with its broken sequence number.',
          'Filter by action prefix (rbac:, ops_mcp:, moderation:, land:, queue:, user:, media:, basin:, export:) or actor, and export up to 200 rows as formula-safe CSV.'
        ]
      }
    ]
  },
  {
    id: 'playbooks',
    icon: '📋',
    title: 'Common Incident Playbooks',
    subtitle: 'Step-by-step checklists for the 6 tasks operators run most often.',
    tone: 'gold',
    cards: [
      {
        heading: '🔔 1. Rescue a Stuck Notification Bell',
        items: [
          '1. Open Lands & Moderation → 🧯 Pending Queue Rescue.',
          '2. Filter to pending and look for red EXPIRED or TARGET MISSING badges for that owner.',
          '3. Enter a short note in the audit reason box (e.g., "User ticket: deleted art stuck bell").',
          '4. Click "Cancel & Clear Bell" — the owner’s bell clears and OG cache refreshes automatically.'
        ]
      },
      {
        heading: '🗿 2. Take Down Abusive or DMCA Artwork',
        items: [
          '1. Open Lands & Moderation → 🗿 3D Art Moderation and search by title, GLAND-*, UUID, or creator.',
          '2. Type the policy or DMCA ticket ID in the audit reason box (e.g., "DMCA #402 safety hide").',
          '3. Click "Hide" — public feeds & OG previews update immediately while on-chain history remains preserved.',
          '4. Optional: switch to 🗺️ Lands and click "Freeze" if the parcel is being actively spammed.'
        ]
      },
      {
        heading: '🔇 3. Mute a Spammer (or Unblock a False Positive)',
        items: [
          '1. Find the actor in Lands & Moderation → 🚫 Abuse & Mutes OR click them in 👤 Users 360°.',
          '2. To stop active spam: click "Mute 24h" (24h lockout + 5 strikes + hides from live ticker).',
          '3. To help a legitimate user stuck in cooldown: click "Clear" / "Clear Strikes".'
        ]
      },
      {
        heading: '⏳ 4. Grant Temporary JIT Access to a Helper',
        items: [
          '1. Click "🔑 Elevate Passkey" in the top bar and tap your hardware key / biometric.',
          '2. Go to 🔐 RBAC & Audit Log → 👥 RBAC Role Assignments.',
          '3. Enter their @username or email, pick the smallest role needed (e.g., support_agent or analyst_readonly), enter a clear reason, pick "JIT 4 hours" or "JIT 24 hours", and click Grant.',
          '4. Access expires automatically when the timer runs out — click your green elevated button to lock step-up early when finished.'
        ]
      },
      {
        heading: '⛓️ 5. Run a Weekly Audit Integrity Check',
        items: [
          '1. Open 🔐 RBAC & Audit Log → ⛓️ Tamper-Evident Audit Log.',
          '2. Click "✓ Verify Hash Chain" and confirm the green INTACT banner shows seq #1–#N.',
          '3. Optional: click "⬇ Export CSV" to archive a signed offline copy.'
        ]
      },
      {
        heading: '🎥 6. Safe Screen-Sharing / Demo Mode',
        items: [
          '1. Before sharing your screen on a call, open 👤 Users 360° and check "Mask PII (screen-share safe)".',
          '2. Emails and wallets immediately collapse to al***@domain and 0x1234…abcd in both table and drawer.',
          '3. Avoid opening unredacted CSV exports while recording.'
        ]
      }
    ]
  },
  {
    id: 'errors',
    icon: '🧯',
    title: 'Error Codes & Troubleshooting',
    subtitle: 'Exact HTTP status codes returned by the admin Worker guard and how to fix each one.',
    tone: 'danger',
    cards: [
      {
        heading: '🚨 Auth, Access & Permission Codes',
        items: [
          '401 CF_ACCESS_REQUIRED — Missing, expired, or invalid Cf-Access-Jwt-Assertion header. Re-authenticate through Cloudflare Access or verify CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD.',
          '403 IDENTITY_MISMATCH — Your Google SSO session email does not match your Cloudflare Access JWT email. Sign out and sign in with the same email.',
          '403 SERVICE_TOKEN_MCP_ONLY — A Cloudflare Access Service Token called a human /api/admin/v2/* endpoint. Route automated bots to POST https://api.spray.land/api/admin/mcp only.',
          '403 INSUFFICIENT_ROLE — Your active RBAC role lacks the permission listed in the error message (e.g., admin:moderate or admin:queue:rescue). Ask a super_admin for a role grant.',
          '409 Last super_admin — Blocked attempt to revoke the final active super_admin. Grant another super_admin first (or list another email in ADMIN_EMAILS).',
          '428 STEP_UP_REQUIRED — Action requires a fresh 10-minute Passkey session. Click "🔑 Elevate Passkey" in the top bar (or register a Passkey on spray.land first).',
          '503 CF_ACCESS_NOT_CONFIGURED — Ops MCP stays locked until both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD Worker secrets are configured.'
        ]
      }
    ]
  },
  {
    id: 'security',
    icon: '🛡️',
    title: 'Security Architecture & Legacy Panel',
    subtitle: 'How the 5-layer defense perimeter protects SPRAY.LAND and how admin.spray.land differs from the inline panel.',
    tone: 'purple',
    cards: [
      {
        heading: '🧱 5-Layer Defense in Depth',
        items: [
          'Layer 1 — Origin & Bundle Isolation: Built to dist/admin/index.html with strict CSP, X-Frame-Options: DENY, Referrer-Policy: no-referrer, Cache-Control: no-store, noindex, and Content-Signal: search=no, ai-input=no, ai-train=no.',
          'Layer 2 — Cloudflare Access RS256 Edge JWT: Verified cryptographically via Web Crypto against cached /cdn-cgi/access/certs JWKS (10-min TTL, auto key-rotation retry, ±60s clock skew).',
          'Layer 3 — Fail-Closed 6-Role RBAC: Hardcoded admin fallback removed; zero-lockout migration 0027 backfilled legacy admins into admin_role_assignments.',
          'Layer 4 — Hardware Passkey Step-Up: 10-min opaque stp_ tokens stored only as SHA-256 hashes in D1 for high-risk mutations.',
          'Layer 5 — Hash-Chained Audit + Secret Denylist: Every privileged action is chained via SHA-256 while 26 secret column names + 8 substrings are stripped before serialization.'
        ]
      },
      {
        heading: '🔀 God-Mode Portal vs. Inline Admin Panel',
        items: [
          'admin.spray.land (this portal): Full Phase 1 console — Users 360°, Lands & OG Purge, Pending Queue Rescue, 3D Art Moderation, Abuse Guard, AI Agents & Ops MCP, Action Stream + Basin, D1 Schema Vault, RBAC + Passkey Step-Up, and SHA-256 Audit Chain (desktop + mobile).',
          'Inline AdminPanel.jsx (inside spray.land desktop hub): Lightweight legacy shortcut for quick telemetry, funnel overview, abuse table, and sculpture hide/unhide — all backed by the same upgraded RBAC + audit log.'
        ]
      },
      {
        heading: '📚 Repo Documentation Pointers',
        items: [
          'client/src/admin/README.md — Full technical specification: architecture diagram, HTTP API contract, 5 D1 tables, CSP headers, RBAC strings, and Ops MCP JSON-RPC schemas.',
          'docs/ADMIN_PORTAL_SETUP.md — Step-by-step Cloudflare Access setup commands, Worker secrets, Basin setup, and full operator walkthrough.'
        ]
      }
    ]
  }
]);
