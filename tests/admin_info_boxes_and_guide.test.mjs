import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { ADMIN_OPS_MCP_TOOLS } from '../shared/adminMcpService.mjs';
import { VALID_ADMIN_ROLE_SLUGS } from '../shared/adminSecurity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function buildAdminFetchMock({
  authenticated = true,
  role = 'super_admin',
  permissions = ['*'],
  onRevoke = null,
  onCreateNote = null,
  onUpdateMeta = null
} = {}) {
  const createdNotes = [];
  return async (url, opts = {}) => {
    const u = String(url);
    const method = String(opts?.method || 'GET').toUpperCase();
    if (u.endsWith('/api/config')) {
      return jsonRes({ allowDevGoogleAuth: true, googleClientId: '' });
    }
    if (!authenticated) {
      return jsonRes({ error: 'Google sign-in required' }, 401);
    }
    if (u.includes('/api/admin/v2/notes') && method === 'POST') {
      const parsed = opts?.body ? JSON.parse(opts.body) : {};
      const note = {
        id: `anote_${createdNotes.length + 1}`,
        targetType: parsed.targetType,
        targetId: parsed.targetId,
        category: parsed.category || 'general',
        severity: parsed.severity || 'info',
        body: parsed.body || '',
        tags: [],
        pinned: Boolean(parsed.pinned),
        authorUserId: 'u-admin',
        authorLabel: '@opslead',
        authorRole: role,
        createdAt: '2026-12-08T18:00:00.000Z'
      };
      createdNotes.push(note);
      onCreateNote?.(note);
      return jsonRes({ ok: true, note }, 201);
    }
    if (u.includes('/api/admin/v2/notes') && method === 'GET') {
      return jsonRes({ notes: createdNotes });
    }
    if (u.includes('/api/admin/v2/profile-meta') && method === 'PUT') {
      const parsed = opts?.body ? JSON.parse(opts.body) : {};
      onUpdateMeta?.(parsed);
      return jsonRes({
        ok: true,
        meta: { ...parsed, updatedBy: '@opslead', updatedAt: '2026-12-08T18:00:00.000Z' }
      });
    }
    if (u.includes('/api/admin/v2/lands/GLAND-')) {
      return jsonRes({
        redacted: false,
        land: {
          parcelId: 'GLAND-TEST0001',
          displayName: 'Neon Plaza',
          geohash: '9q8yyk',
          centerLat: 37.7749,
          centerLng: -122.4194,
          ownerSub: 'u-1',
          ownerHandle: '@alice',
          ownerWallet: '0x1111111111111111111111111111111111111111',
          pageViews: 320,
          inPersonViews: 14,
          frozen: false,
          chatAccessMode: 'open',
          publicEditMode: 'proposal_required',
          ogImageMode: 'auto'
        },
        sculptures: [],
        signatureRequests: [],
        recentActions: [],
        adminMeta: { flagStatus: 'normal', tags: [], internalSummary: '' },
        internalNotes: createdNotes.filter((n) => n.targetType === 'land'),
        notesCount: createdNotes.filter((n) => n.targetType === 'land').length
      });
    }
    if (u.includes('/api/admin/v2/me')) {
      return jsonRes({
        user: { id: 'u-admin', email: 'ops@spray.land', username: 'opslead' },
        rbac: {
          roles: [role],
          primaryRole: role,
          permissions,
          assignments: [],
          inEnvAllowlist: permissions.includes('*')
        },
        security: {
          accessMode: 'cf_access+session',
          cfAccessConfigured: true,
          cfAccessVerified: true,
          passkeyCount: 1,
          stepUpActive: false,
          stepUpRemainingSec: 0
        },
        runtime: {
          cfAccessConfigured: true,
          opsMcpConfigured: true,
          basinConfigured: true,
          r2Enabled: true,
          chainNetwork: 'testnet'
        },
        opsMcpTools: ADMIN_OPS_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description }))
      });
    }
    if (u.includes('/api/admin/v2/overview')) {
      return jsonRes({
        kpis: {
          humanUsers: 42,
          newUsers24h: 3,
          activeLogins24h: 9,
          totalLands: 18,
          frozenLands: 1,
          totalPageViews: 320,
          totalSculptures: 64,
          newSculptures24h: 5,
          hiddenSculptures: 2,
          pendingSignatures: 1,
          stalePendingSignatures: 0,
          connectedPairings: 4,
          activeMutes: 0,
          activeAbuseStrikes: 1,
          actions24h: 77,
          d1TableCount: 82,
          auditEntries: 15,
          passkeyUsers: 6,
          unexportedBasinActions: 4
        },
        posture: {
          auditChainOk: true,
          auditChainChecked: 15,
          cfAccessConfigured: true,
          opsMcpConfigured: true,
          basinConfigured: true,
          r2Enabled: true,
          chainNetwork: 'testnet'
        },
        topActions24h: [{ category: 'mcp', action: 'mcp.scout_lands', count: 14 }],
        clientTelemetry: {
          totals: {
            totalSessions: 21,
            calibrationStarted: 19,
            calibrationLocked: 16,
            firstStrokeSessions: 12,
            mintConfirmedSessions: 8,
            helpFrictionTaps: 5
          }
        },
        health: { relayerTodayOps: 8 },
        recentAudit: [
          {
            id: 'aud_1',
            seq: 1,
            createdAt: '2026-12-08T17:00:00.000Z',
            actorEmail: 'ops@spray.land',
            action: 'land:freeze',
            targetId: 'GLAND-TEST0001',
            reason: 'QA verify'
          }
        ]
      });
    }
    if (u.match(/\/api\/admin\/v2\/users\/[^?]+/)) {
      return jsonRes({
        user: {
          id: 'u-1',
          displayName: '@alice',
          email: 'alice@spray.land',
          userNumber: 7,
          walletAddress: '0x1111111111111111111111111111111111111111'
        },
        passkeys: [{ id: 'pk-1' }],
        rbac: { roles: [] },
        abuseStrikes: [{ actor_key: 'user:u-1', strikes: 18 }],
        lands: [{ parcelId: 'GLAND-TEST0001', name: 'Neon Plaza', sculptureCount: 3 }],
        sculptures: [{ id: 'sc-1', title: 'Dragon' }],
        pairings: [],
        triedFeatures: ['webxr'],
        recentActions: []
      });
    }
    if (u.includes('/api/admin/v2/users')) {
      return jsonRes({
        total: 1,
        redacted: false,
        users: [
          {
            id: 'u-1',
            userNumber: 7,
            displayName: '@alice',
            email: 'alice@spray.land',
            walletAddress: '0x1111111111111111111111111111111111111111',
            roles: [],
            isAdmin: false,
            isAgent: false,
            landsCount: 1,
            sculpturesCount: 1,
            activeAgentsCount: 0,
            pendingSigCount: 0,
            passkeyCount: 1,
            strikes: 0,
            isMuted: false,
            lastLoginAt: '2026-12-08T17:00:00.000Z'
          }
        ]
      });
    }
    if (u.includes('/api/admin/v2/lands')) {
      return jsonRes({
        total: 1,
        lands: [
          {
            parcelId: 'GLAND-TEST0001',
            displayName: 'Neon Plaza',
            geohash: '9q8yyk',
            ownerSub: 'u-1',
            ownerHandle: '@alice',
            liveSculptures: 3,
            hiddenSculptures: 0,
            pendingRequests: 0,
            pageViews: 320,
            inPersonViews: 14,
            frozen: false,
            notesCount: 0,
            flagStatus: 'normal'
          }
        ]
      });
    }
    if (u.includes('/api/admin/v2/queue/signatures')) {
      return jsonRes({ requests: [] });
    }
    if (u.includes('/api/admin/sculptures')) {
      return jsonRes({ sculptures: [] });
    }
    if (u.includes('/api/admin/abuse')) {
      return jsonRes({
        summary: {
          activeThrottledCount: 1,
          tickerSuppressedCount: 1,
          level1Count: 0,
          level2Count: 1,
          level3Count: 0,
          powSolved24h: 3,
          totalStrikes24h: 18
        },
        actors: [
          {
            actorKey: 'user:u-spam',
            username: 'spammer',
            storedStrikes: 22,
            effectiveStrikes: 18,
            level: 2,
            cooldownRemainingSec: 120,
            cooldownUntil: '2026-12-08T18:00:00.000Z',
            manualMuteUntil: '',
            tickerSuppressed: true,
            lastScope: 'publish',
            lastReason: 'Burst rate exceeded'
          }
        ]
      });
    }
    if (u.includes('/api/admin/metrics')) {
      return jsonRes({
        status: 'healthy',
        relayerTodayOps: 3,
        counts: { pinFailures24h: 0, rateLimitTrips24h: 0, sculptures: 4, revisions: 6, landmarks: 2 },
        recentAlerts: [],
        clientTelemetry: {
          windowDays: 14,
          totalSessions: 10,
          totalEvents: 45,
          funnel: {
            calibrationLockPct: 80,
            calibrationLocked: 8,
            calibrationStarted: 10,
            medianLockMs: 2400,
            firstStrokeSessions: 6,
            mintConfirmedSessions: 4
          },
          relocalization: { successPct: 90 },
          desktopFallbackSessions: 1,
          byBlockingSensor: [],
          topHelpFriction: []
        }
      });
    }
    if (u.includes('/api/admin/v2/agents')) {
      return jsonRes({
        accounts: [
          {
            agentId: 'agent:0xabc123',
            name: 'PlazaBot',
            framework: 'hermes',
            walletAddress: '0x2222222222222222222222222222222222222222',
            usedSlots: 2,
            maxSlots: 5,
            activatedLandsCount: 1,
            totalXp: 420,
            reputationScore: 98,
            status: 'active',
            lastSeenAt: '2026-12-08T17:05:00.000Z'
          }
        ],
        pairings: []
      });
    }
    if (u.includes('/api/admin/v2/actions')) {
      return jsonRes({ total: 0, events: [] });
    }
    if (u.includes('/api/admin/v2/schema')) {
      return jsonRes({
        totalTables: 82,
        totalProtectedColumns: 9,
        tables: [
          {
            name: 'users',
            domain: 'Identity & Users',
            rowCount: 42,
            columnCount: 2,
            protectedColumns: ['encrypted_wallet_json'],
            columns: [
              { name: 'id', type: 'TEXT', pk: true, protected: false },
              { name: 'encrypted_wallet_json', type: 'TEXT', pk: false, protected: true }
            ]
          }
        ]
      });
    }
    if (u.includes('/api/admin/v2/rbac/revoke')) {
      const parsed = opts?.body ? JSON.parse(opts.body) : {};
      onRevoke?.(parsed);
      return jsonRes({ ok: true, id: parsed.assignmentId, reason: parsed.reason });
    }
    if (u.includes('/api/admin/v2/rbac')) {
      return jsonRes({
        roles: [
          { slug: 'super_admin', label: 'Super Admin (God Mode)', description: 'Full platform control.' },
          { slug: 'trust_safety', label: 'Trust & Safety', description: 'Moderation and land freeze.' }
        ],
        assignments: [
          {
            id: 'arole_qa_1',
            userId: 'u-qa',
            username: 'qahelper',
            roleSlug: 'trust_safety',
            status: 'active',
            grantedBy: 'ops@spray.land',
            expiresAt: ''
          }
        ]
      });
    }
    if (u.includes('/api/admin/v2/audit')) {
      return jsonRes({ total: 0, entries: [] });
    }
    return jsonRes({});
  };
}

describe('Admin Portal Section Info Boxes, Interactive Guide & Spec Docs', () => {
  let dom;
  let React;
  let RTL;
  let outTmpDir;
  let origFetch;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      jsx: 'automatic',
      plugins: [
        {
          name: 'ignore-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'ignore-css'
            }));
            build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
              contents: '',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    origFetch = globalThis.fetch;
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-admin-guide-ui-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://admin.spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    dom.window.HTMLElement.prototype.scrollIntoView = () => {};

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup?.();
  });

  after(() => {
    RTL?.cleanup?.();
    globalThis.fetch = origFetch;
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
    dom?.window?.close?.();
  });

  test('1. Auth gate displays compact "i" popover with specs & optional expanded box', async () => {
    dom.window.localStorage.clear();
    globalThis.fetch = buildAdminFetchMock({ authenticated: false });
    const { default: AdminPortalApp } = await loadJsxModule('client/src/admin/AdminPortalApp.jsx');
    const view = RTL.render(React.createElement(AdminPortalApp));
    const gateDot = await view.findByTestId('admin-idot-authGate');
    RTL.fireEvent.click(gateDot);
    const pop = await view.findByTestId('admin-idot-authGate-popover');
    assert.ok(pop.textContent.includes('How Admin Sign-In Works'));
    assert.ok(pop.textContent.includes('IDENTITY_MISMATCH'));
    view.unmount();
  });

  test('2. Compact "i" popovers, expandable Boxes toggle, Ops MCP deep "i" docs, Guide & Autonomous Stewards', async () => {
    dom.window.localStorage.clear();
    globalThis.fetch = buildAdminFetchMock({ authenticated: true });
    const { default: AdminPortalApp } = await loadJsxModule('client/src/admin/AdminPortalApp.jsx');
    const view = RTL.render(React.createElement(AdminPortalApp));

    await view.findByTestId('admin-portal-shell');
    await view.findByTestId('admin-overview-kpis');

    // By default, compact "i" mode keeps inline section boxes collapsed while "i" dots are live
    const toggleBtn = view.getByTestId('admin-info-toggle-btn');
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(view.queryByTestId('admin-info-overviewKpis'), null);

    // Toggle inline Boxes ON -> expands all section info boxes & persists preference
    RTL.fireEvent.click(toggleBtn);
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(dom.window.localStorage.getItem('sprayland_admin_info_boxes'), '1');
    await view.findByTestId('admin-info-overviewKpis');
    await view.findByTestId('admin-info-clientTelemetry');
    assert.ok(view.getByTestId('admin-info-securityPosture'));
    assert.ok(view.getByTestId('admin-info-topActions'));
    assert.ok(view.getByTestId('admin-info-recentAudit'));
    assert.ok(view.getByTestId('admin-info-roadmap'));

    // Users 360 + slide-over drawer
    RTL.fireEvent.click(view.getByTestId('admin-nav-users'));
    await view.findByTestId('admin-info-usersDirectory');
    const userRow = await view.findByTestId('admin-user-row-u-1');
    RTL.fireEvent.click(userRow);
    await view.findByTestId('admin-info-user360Drawer');
    RTL.fireEvent.click(view.getByRole('button', { name: /Close/i }));

    // Lands & Moderation + all 4 subtabs
    RTL.fireEvent.click(view.getByTestId('admin-nav-lands'));
    await view.findByTestId('admin-info-landsOpsHeader');
    assert.ok(view.getByTestId('admin-info-landsSubtab'));
    RTL.fireEvent.click(view.getByRole('button', { name: /Pending Queue Rescue/i }));
    await view.findByTestId('admin-info-queueSubtab');
    RTL.fireEvent.click(view.getByRole('button', { name: /3D Art Moderation/i }));
    await view.findByTestId('admin-info-sculpturesSubtab');
    RTL.fireEvent.click(view.getByRole('button', { name: /Abuse & Mutes/i }));
    await view.findByTestId('admin-info-abuseSubtab');

    // Agents: Ops MCP deep "i" popovers + Autonomous Stewards table
    RTL.fireEvent.click(view.getByTestId('admin-nav-agents'));
    await view.findByTestId('admin-ops-mcp-spec-bar');
    assert.ok(view.getByTestId('admin-info-opsMcp'));
    assert.ok(view.getByTestId('admin-info-pairedAgents'));
    assert.ok(view.getByTestId('admin-info-autonomousStewards'));
    const stewardRow = await view.findByTestId('admin-steward-row-agent:0xabc123');
    assert.ok(stewardRow.textContent.includes('PlazaBot'));
    assert.ok(stewardRow.textContent.includes('2 / 5'));

    // Click an Ops MCP tool "i" dot -> displays schema params & JSON-RPC snippet
    const toolDot = view.getByTestId('admin-idot-mcp-tool-admin_user_summary');
    RTL.fireEvent.click(toolDot);
    const toolPop = await view.findByTestId('admin-idot-mcp-tool-admin_user_summary-popover');
    assert.ok(toolPop.textContent.includes('userId'));
    assert.ok(toolPop.textContent.includes('tools/call'));

    // Click Ops MCP redaction chip "i" dot -> replaces open popover cleanly
    RTL.fireEvent.click(view.getByTestId('admin-idot-ops-mcp-redaction'));
    const redPop = await view.findByTestId('admin-idot-ops-mcp-redaction-popover');
    assert.ok(redPop.textContent.includes('admin_internal_notes'));

    RTL.fireEvent.click(view.getByTestId('admin-nav-actions'));
    await view.findByTestId('admin-info-actionStream');

    RTL.fireEvent.click(view.getByTestId('admin-nav-schema'));
    await view.findByTestId('admin-info-schemaVault');

    RTL.fireEvent.click(view.getByTestId('admin-nav-access'));
    await view.findByTestId('admin-info-rbacAssignments');
    assert.ok(view.getByTestId('admin-info-roleMatrix'));
    const auditBox = view.getByTestId('admin-info-auditLog');

    // Clicking "📖 Guide" inside an info box jumps to Operator Guide & focuses chapter
    RTL.fireEvent.click(RTL.within(auditBox).getByRole('button', { name: /Guide/i }));
    await view.findByTestId('admin-guide-tab');
    const focusedAccess = view.getByTestId('admin-guide-section-access');
    assert.ok(focusedAccess.className.includes('is-focused'));

    // Live search in Operator Guide filters topics
    const searchInput = view.getByTestId('admin-guide-search');
    RTL.fireEvent.change(searchInput, { target: { value: 'STEP_UP_REQUIRED' } });
    assert.ok(view.getByTestId('admin-guide-section-errors'));
    assert.equal(view.queryByTestId('admin-guide-section-schema'), null);

    view.unmount();
  });

  test('3. Inline AdminPanel renders toggleable info boxes, omits Refresh button, and stays isolated from admin bundle', async () => {
    dom.window.localStorage.clear();
    globalThis.fetch = buildAdminFetchMock({ authenticated: true });
    const inlineSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/AdminPanel.jsx'), 'utf8');
    assert.doesNotMatch(
      inlineSrc,
      /['"]\.\.\/admin\//,
      'AdminPanel.jsx must not import isolated client/src/admin/* chunks'
    );

    const { default: AdminPanel } = await loadJsxModule('client/src/components/AdminPanel.jsx');
    const view = RTL.render(
      React.createElement(AdminPanel, {
        user: { id: 'u-admin', email: 'ops@spray.land', isAdmin: true },
        config: { chain: { network: { name: 'Robinhood Testnet', chainId: 46630 } }, ipfsProvider: 'r2' }
      })
    );

    await view.findByTestId('inline-admin-info-telemetry');
    assert.ok(view.getByTestId('inline-admin-info-overview'));
    assert.ok(view.getByTestId('inline-admin-info-funnel'));
    assert.ok(view.getByTestId('inline-admin-info-abuse'));
    assert.ok(view.getByTestId('inline-admin-info-queue'));
    assert.equal(view.queryByRole('button', { name: /refresh/i }), null);

    const toggle = view.getByTestId('inline-admin-info-toggle');
    RTL.fireEvent.click(toggle);
    assert.equal(view.queryByTestId('inline-admin-info-overview'), null);
    view.unmount();
  });

  test('4. Admin spec README, full Operator Guide, and root README document all roles, Ops MCP tools & contracts', () => {
    const adminReadme = fs.readFileSync(path.join(ROOT, 'client/src/admin/README.md'), 'utf8');
    const setupGuide = fs.readFileSync(path.join(ROOT, 'docs/ADMIN_PORTAL_SETUP.md'), 'utf8');
    const rootReadme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

    for (const slug of VALID_ADMIN_ROLE_SLUGS) {
      assert.ok(adminReadme.includes(slug), `client/src/admin/README.md missing role ${slug}`);
      assert.ok(setupGuide.includes(slug), `docs/ADMIN_PORTAL_SETUP.md missing role ${slug}`);
    }
    for (const tool of ADMIN_OPS_MCP_TOOLS) {
      assert.ok(adminReadme.includes(tool.name), `client/src/admin/README.md missing tool ${tool.name}`);
      assert.ok(setupGuide.includes(tool.name), `docs/ADMIN_PORTAL_SETUP.md missing tool ${tool.name}`);
    }

    for (const token of [
      'admin.spray.land',
      'encrypted_wallet_json',
      'STEP_UP_REQUIRED',
      'GENESIS',
      'admin_audit_log',
      'BASIN_PIPELINE_ENDPOINT',
      '0027_admin_god_mode.sql'
    ]) {
      assert.ok(adminReadme.includes(token), `client/src/admin/README.md missing ${token}`);
      assert.ok(setupGuide.includes(token), `docs/ADMIN_PORTAL_SETUP.md missing ${token}`);
    }

    assert.ok(rootReadme.includes('client/src/admin/README.md'));
    assert.ok(rootReadme.includes('docs/ADMIN_PORTAL_SETUP.md'));
    assert.ok(rootReadme.includes('admin.spray.land'));
  });

  test('5. trust_safety sees Clear Strikes via hasAdminPermission parity, Abuse renders decayed L1/L2/L3, and RBAC uses dedicated revoke reason', async () => {
    dom.window.localStorage.clear();
    // trust_safety has admin:moderate (WITHOUT explicit admin:moderate:clear)
    globalThis.fetch = buildAdminFetchMock({
      authenticated: true,
      role: 'trust_safety',
      permissions: [
        'admin:read',
        'admin:users:read',
        'admin:lands:read',
        'admin:lands:write',
        'admin:moderate',
        'admin:agents:read',
        'admin:actions:read',
        'admin:audit:read'
      ]
    });
    const { default: AdminPortalApp } = await loadJsxModule('client/src/admin/AdminPortalApp.jsx');
    const modView = RTL.render(React.createElement(AdminPortalApp));
    await modView.findByTestId('admin-portal-shell');

    // Abuse subtab renders summary KPIs, decayed L2 badge, ticker Suppressed, and Clear button!
    RTL.fireEvent.click(modView.getByTestId('admin-nav-lands'));
    await modView.findByTestId('admin-land-row-GLAND-TEST0001');
    RTL.fireEvent.click(modView.getByRole('button', { name: /Abuse & Mutes/i }));
    await modView.findByTestId('admin-abuse-summary-kpis');
    const lvlBadge = await modView.findByTestId('admin-v2-abuse-level-user:u-spam');
    assert.match(lvlBadge.textContent, /L2 · 18 strikes/);
    const abuseRow = modView.getByTestId('admin-v2-abuse-row-user:u-spam');
    assert.ok(abuseRow.textContent.includes('decayed from 22'));
    assert.ok(abuseRow.textContent.includes('Suppressed'));
    assert.ok(modView.getByTestId('admin-v2-abuse-clear-user:u-spam'));

    // User 360 drawer also shows Clear Strikes for trust_safety
    RTL.fireEvent.click(modView.getByTestId('admin-nav-users'));
    const uRow = await modView.findByTestId('admin-user-row-u-1');
    RTL.fireEvent.click(uRow);
    await modView.findByTestId('admin-user-360-drawer');
    assert.ok(modView.getByRole('button', { name: /Clear Strikes/i }));
    modView.unmount();

    // Super Admin RBAC dedicated revoke reason input (independent of Lands reasonDraft)
    const revokedPayloads = [];
    globalThis.fetch = buildAdminFetchMock({
      authenticated: true,
      role: 'super_admin',
      permissions: ['*'],
      onRevoke: (p) => revokedPayloads.push(p)
    });
    const supView = RTL.render(React.createElement(AdminPortalApp));
    await supView.findByTestId('admin-portal-shell');
    RTL.fireEvent.click(supView.getByTestId('admin-nav-access'));
    const revInput = await supView.findByTestId('admin-rbac-revoke-reason');
    RTL.fireEvent.change(revInput, { target: { value: 'Rotated off weekend on-call' } });
    const revBtn = await supView.findByRole('button', { name: /^Revoke$/i });
    RTL.fireEvent.click(revBtn);
    await RTL.waitFor(() => assert.equal(revokedPayloads.length, 1));
    assert.equal(revokedPayloads[0].assignmentId, 'arole_qa_1');
    assert.equal(revokedPayloads[0].reason, 'Rotated off weekend on-call');
    await RTL.waitFor(() => assert.equal(revInput.value, ''));
    supView.unmount();
  });

  test('6. Clicking hyperlinked entities loads Agent Cart, compiles AI prompt, and saves User/Land private admin notes', async () => {
    dom.window.localStorage.clear();
    const postedNotes = [];
    const savedMetas = [];
    globalThis.fetch = buildAdminFetchMock({
      authenticated: true,
      role: 'super_admin',
      permissions: ['*'],
      onCreateNote: (n) => postedNotes.push(n),
      onUpdateMeta: (m) => savedMetas.push(m)
    });
    const { default: AdminPortalApp } = await loadJsxModule('client/src/admin/AdminPortalApp.jsx');
    const view = RTL.render(React.createElement(AdminPortalApp));
    await view.findByTestId('admin-portal-shell');
    assert.equal(view.getByTestId('admin-cart-count').textContent, '0');

    // Stage @alice and her wallet from Users tab via EntityLink clicks
    RTL.fireEvent.click(view.getByTestId('admin-nav-users'));
    const aliceLink = await view.findByTestId('adm-elink-user-u-1');
    RTL.fireEvent.click(aliceLink);
    assert.equal(view.getByTestId('admin-cart-count').textContent, '1');

    // Stage Neon Plaza (GLAND-TEST0001) from Lands tab
    RTL.fireEvent.click(view.getByTestId('admin-nav-lands'));
    const landRow = await view.findByTestId('admin-land-row-GLAND-TEST0001');
    const landLink = RTL.within(landRow).getAllByTestId('adm-elink-land-GLAND-TEST0001')[0];
    RTL.fireEvent.click(landLink);
    assert.equal(view.getByTestId('admin-cart-count').textContent, '2');

    // Open Land 360° via 💬 count button -> jumps STRAIGHT onto Admin Notes tab (no manual tab click!)
    RTL.fireEvent.click(view.getByTestId('admin-land-notes-btn-GLAND-TEST0001'));
    await view.findByTestId('admin-land-360-drawer');
    const landNoteBody = await view.findByTestId('admin-note-body-land');
    RTL.fireEvent.change(landNoteBody, {
      target: {
        value:
          'Featured plaza — linked with GLAND-NEXT999, GLP-8Z2Q, 0xAbCd1234567890aBcDeF1234567890aBcDeF5678 and @modhelper.'
      }
    });
    RTL.fireEvent.click(view.getByTestId('admin-note-pin-land'));
    RTL.fireEvent.click(view.getByTestId('admin-note-submit-land'));
    await RTL.waitFor(() => assert.equal(postedNotes.length, 1));
    assert.equal(postedNotes[0].targetType, 'land');
    assert.equal(postedNotes[0].targetId, 'GLAND-TEST0001');
    assert.equal(postedNotes[0].pinned, true);

    // Inline entities inside the rendered note body are auto-hyperlinked & clickable into Cart
    const drawerEl = view.getByTestId('admin-land-360-drawer');
    const inlineLandLink = await RTL.within(drawerEl).findByTestId('adm-elink-land-GLAND-NEXT999');
    assert.ok(RTL.within(drawerEl).getByTestId('adm-elink-agent-GLP-8Z2Q'));
    assert.ok(
      RTL.within(drawerEl).getByTestId('adm-elink-wallet-0xAbCd1234567890aBcDeF1234567890aBcDeF5678')
    );
    assert.ok(RTL.within(drawerEl).getByTestId('adm-elink-user-@modhelper'));
    RTL.fireEvent.click(inlineLandLink);
    assert.equal(view.getByTestId('admin-cart-count').textContent, '3');
    RTL.fireEvent.click(view.getByRole('button', { name: /Close/i }));

    // Open User 360° drawer via 💬 count button -> jumps STRAIGHT onto Admin Notes tab
    RTL.fireEvent.click(view.getByTestId('admin-nav-users'));
    const userNotesBtn = await view.findByTestId('admin-user-notes-btn-u-1');
    RTL.fireEvent.click(userNotesBtn);
    await view.findByTestId('admin-user-360-drawer');
    await view.findByTestId('admin-note-body-user');
    RTL.fireEvent.click(view.getByRole('button', { name: /Close/i }));

    // Open User 360° drawer via row click -> opens Profile & Assets -> update flag & post comment
    const userRow = await view.findByTestId('admin-user-row-u-1');
    RTL.fireEvent.click(userRow);
    await view.findByTestId('admin-user-360-drawer');
    RTL.fireEvent.click(view.getByTestId('admin-meta-edit-btn-user'));
    RTL.fireEvent.change(view.getByTestId('admin-meta-flag-select-user'), { target: { value: 'vip' } });
    RTL.fireEvent.click(view.getByRole('button', { name: /Save Status/i }));
    await RTL.waitFor(() => assert.equal(savedMetas.length, 1));
    assert.equal(savedMetas[0].flagStatus, 'vip');

    RTL.fireEvent.click(view.getByTestId('user-drawer-tab-notes'));
    const userNoteBody = await view.findByTestId('admin-note-body-user');
    RTL.fireEvent.change(userNoteBody, { target: { value: 'Verified beta creator — fast-track support' } });
    RTL.fireEvent.click(view.getByTestId('admin-note-submit-user'));
    await RTL.waitFor(() => assert.equal(postedNotes.length, 2));
    assert.equal(postedNotes[1].targetType, 'user');
    RTL.fireEvent.click(view.getByRole('button', { name: /Close/i }));

    // Open Agent Cart & verify compiled AI prompt contains both staged entities + pre-filled Ops MCP calls
    RTL.fireEvent.click(view.getByTestId('admin-cart-btn'));
    await view.findByTestId('admin-cart-drawer');
    const promptEl = view.getByTestId('admin-cart-prompt-output');
    assert.ok(promptEl.value.includes('@alice'));
    assert.ok(promptEl.value.includes('GLAND-TEST0001'));
    assert.ok(promptEl.value.includes('admin_user_summary'));
    assert.ok(promptEl.value.includes('admin_search_lands'));

    // Toggle PII masking inside Cart -> masks alice@spray.land
    RTL.fireEvent.click(view.getByTestId('admin-cart-redact-toggle'));
    assert.ok(promptEl.value.includes('al***@spray.land'));
    assert.ok(!promptEl.value.includes('alice@spray.land'));

    // Verify SprayCanPendingLoader is wired into AdminPortalApp & inline AdminPanel (still isolated!)
    const adminPortalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/admin/AdminPortalApp.jsx'),
      'utf8'
    );
    const adminPanelSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/AdminPanel.jsx'),
      'utf8'
    );
    assert.match(adminPortalSrc, /admin-auth-spray-loader/);
    assert.match(adminPanelSrc, /admin-panel-loading-spray-loader/);
    assert.doesNotMatch(adminPanelSrc, /from\s+['"]\.\.\/admin\//);

    view.unmount();
  });
});
