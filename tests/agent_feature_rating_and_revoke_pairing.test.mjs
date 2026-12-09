import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  AGENT_TOOL_METADATA,
  buildAgentRatingOgImageUrl,
  computeAgentFeatureScore,
  computePublicAgentKey,
  formatUnusedAgentFeaturesPrompt,
  getAllAgentFeatureMilestones
} from '../shared/agentFeatureCatalog.mjs';
import {
  buildAgentRatingOgMetadata,
  renderAgentRatingOgPng
} from '../shared/agentRatingOgRenderer.mjs';
import { buildLlmsTxt } from '../shared/agentService.mjs';
import { allocateMilestonePoints, buildWhatsNewUrl } from '../shared/featureCatalog.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import { buildPrimitivesSpecMarkdown } from '../shared/primitivesSpec.mjs';
import {
  buildPublicAgentRatingUrl,
  computeProfileFeatureScore,
  parseAgentParamFromLocation
} from '../shared/profileRules.mjs';
import { normalizeTriedFeatureIds } from '../shared/profileService.mjs';
import { buildGeneratedChangelogFromCommits } from '../scripts/sync-feature-changelog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteAdapter(sqliteDb) {
  return {
    get: async (sql, params = []) => sqliteDb.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqliteDb.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const info = sqliteDb.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0), lastRowId: info?.lastInsertRowid };
    }
  };
}

describe('Dynamic AI Agent Feature Rating (0–100), Multi-Agent Pairing & Single-Code Revocation', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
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
      jsx: 'automatic',
      packages: 'external',
      plugins: [
        {
          name: 'stub-assets',
          setup(build) {
            build.onResolve({ filter: /(\?url|\.css|\.svg|\.png|\.webp)$/ }, () => ({
              path: 'stub-asset',
              namespace: 'stub-asset'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    origFetch = globalThis.fetch;
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-agent-rating-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    globalThis.fetch = origFetch;
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Agent catalog auto-derives from all live MCP_TOOLS, drops score when new/updated features ship, and matches human dynamic weighting', async () => {
    const milestones = getAllAgentFeatureMilestones();
    assert.equal(
      milestones.length,
      MCP_TOOLS.length,
      'Agent Feature Rating must cover every single registered MCP tool'
    );
    const allocated = allocateMilestonePoints(milestones);
    assert.equal(
      allocated.reduce((sum, m) => sum + m.points, 0),
      100,
      'Allocated agent feature points must sum to exactly 100'
    );
    for (const tool of MCP_TOOLS) {
      assert.ok(
        AGENT_TOOL_METADATA[tool.name],
        `Missing curated AGENT_TOOL_METADATA entry for MCP tool "${tool.name}"`
      );
    }

    // Zero usage -> 0/100
    const zero = computeAgentFeatureScore({ usedTools: [] });
    assert.equal(zero.score, 0);
    assert.equal(zero.completedCount, 0);
    assert.equal(zero.totalFeatures, MCP_TOOLS.length);

    // Every live tool completed -> 100/100
    const allToolNames = MCP_TOOLS.map((t) => t.name);
    const maxed = computeAgentFeatureScore({ usedTools: allToolNames });
    assert.equal(maxed.score, 100);
    assert.equal(maxed.exactPercent, 100);
    assert.equal(maxed.completedCount, MCP_TOOLS.length);

    // Adding an uncataloged brand-new MCP tool automatically expands totalFeatures & drops score below 100
    const expandedTools = [
      ...MCP_TOOLS,
      { name: 'deploy_spatial_checkpoint_ring', description: 'Deploy an interactive spatial ring.' }
    ];
    const afterNewTool = computeAgentFeatureScore({
      usedTools: allToolNames,
      tools: expandedTools
    });
    assert.equal(afterNewTool.totalFeatures, MCP_TOOLS.length + 1);
    assert.ok(afterNewTool.score <= 99, `Expected score <= 99 after adding tool, got ${afterNewTool.score}`);
    assert.equal(afterNewTool.nextToTry[0]?.id, 'deploy_spatial_checkpoint_ring');
    assert.equal(afterNewTool.nextToTry[0]?.category, 'building');

    // Halfway agent's exactPercent also declines immediately when a new tool is added
    const halfNames = allToolNames.slice(0, 30);
    const halfBefore = computeAgentFeatureScore({ usedTools: halfNames });
    const halfAfter = computeAgentFeatureScore({ usedTools: halfNames, tools: expandedTools });
    assert.ok(halfAfter.exactPercent < halfBefore.exactPercent);

    // Updating an existing tool to version 2 drops a 100/100 v1 agent and flags needsRevisit until re-run on v2
    const versionedTools = MCP_TOOLS.map((t) =>
      t.name === 'search_3d_catalog' ? { ...t, version: 2 } : t
    );
    const afterUpgrade = computeAgentFeatureScore({
      usedTools: Object.fromEntries(allToolNames.map((n) => [n, { version: 1, count: 2 }])),
      tools: versionedTools
    });
    assert.ok(afterUpgrade.score <= 99);
    assert.equal(afterUpgrade.updatedUncompletedCount, 1);
    assert.equal(afterUpgrade.nextToTry[0]?.id, 'search_3d_catalog');
    assert.equal(afterUpgrade.nextToTry[0]?.needsRevisit, true);

    const afterRevisitV2 = computeAgentFeatureScore({
      usedTools: Object.fromEntries(
        allToolNames.map((n) => [n, { version: n === 'search_3d_catalog' ? 2 : 1, count: 2 }])
      ),
      tools: versionedTools
    });
    assert.equal(afterRevisitV2.score, 100);
    assert.equal(afterRevisitV2.updatedUncompletedCount, 0);

    // Human Feature Rating shares versioned auto-reweighting & no longer truncates auto-milestones at 12
    const manyFeatCommits = Array.from({ length: 18 }, (_, i) => ({
      sha: `sha${i}`,
      date: '2026-12-08',
      subject: `feat(interactive): launch mini experience number ${i + 1} (#${320 + i})`
    }));
    const generated = buildGeneratedChangelogFromCommits(manyFeatCommits);
    assert.equal(generated.autoMilestones.length, 18);

    const baseHumanArgs = {
      profile: { username: 'creator_one', bio: 'Hello' },
      stats: {
        landCount: 1,
        sculptureCount: 3,
        totalBlocks: 60,
        awakenedLands: 1,
        activeListingCount: 1,
        questCount: 1,
        snapshotCount: 1,
        daoCount: 1,
        govProposalCount: 1,
        activityCount: 1,
        triggerOrLinkCount: 1,
        physicalKeyCount: 1,
        transportCount: 1,
        chatMessageCount: 1,
        browserPushEnabled: true
      },
      lands: [{ customName: 'Studio', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      lastViewed: [{ parcelId: 'GLAND-1' }]
    };
    const hBefore = computeProfileFeatureScore({
      ...baseHumanArgs,
      extraMilestones: [{ id: 'feat_pr_500', label: 'Holo Stage', isAutoRelease: true, version: 1 }],
      triedFeatureIds: ['feat_pr_500']
    });
    assert.equal(hBefore.score, 100);
    const hUpdated = computeProfileFeatureScore({
      ...baseHumanArgs,
      extraMilestones: [{ id: 'feat_pr_500', label: 'Holo Stage', isAutoRelease: true, version: 2 }],
      triedFeatureIds: ['feat_pr_500']
    });
    assert.ok(hUpdated.score <= 99);
    assert.equal(hUpdated.updatedUncompletedCount, 1);
    const hUpdatedDone = computeProfileFeatureScore({
      ...baseHumanArgs,
      extraMilestones: [{ id: 'feat_pr_500', label: 'Holo Stage', isAutoRelease: true, version: 2 }],
      triedFeatureIds: ['feat_pr_500', 'feat_pr_500@v2']
    });
    assert.equal(hUpdatedDone.score, 100);

    // Distinct public keys per (pairingCode, agentName) and strict GLP-... blocking in share URLs
    const k1 = await computePublicAgentKey({ pairingCode: 'GLP-1111-2222-3333-4444', agentName: 'Clawndo' });
    const k2 = await computePublicAgentKey({ pairingCode: 'GLP-5555-6666-7777-8888', agentName: 'VoxelMuse' });
    const k3 = await computePublicAgentKey({ pairingCode: 'GLP-1111-2222-3333-4444', agentName: 'VoxelMuse' });
    assert.notEqual(k1, k2);
    assert.notEqual(k1, k3);
    assert.match(k1, /^ag_[0-9a-f]{16}$/);
    assert.equal(
      buildPublicAgentRatingUrl({ origin: 'https://spray.land', username: 'alice', agentKey: k1 }),
      `https://spray.land/?u=alice&agent=${k1}`
    );
    assert.equal(
      buildPublicAgentRatingUrl({
        origin: 'https://spray.land',
        username: 'alice',
        agentKey: 'GLP-1111-2222-3333-4444'
      }),
      'https://spray.land/?u=alice',
      'Raw pairing codes must never be placed in shareable URLs'
    );
    assert.equal(parseAgentParamFromLocation(`?u=alice&agent=${k1}`), k1);
    assert.equal(parseAgentParamFromLocation('?u=alice&agent=GLP-1111-2222-3333-4444'), '');
  });

  test('2. Multi-agent MCP usage tracking, legacy backfill, privacy filtering, and single-code revocation preserve other active agents', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-ag-rate-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const {
      connectMcpPairing,
      createMcpPairing,
      handleMcpJsonRpc,
      listMcpPairings
    } = await import('../shared/mcpService.mjs');
    const { getPublicProfile } = await import('../shared/profileService.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { issueSessionToken } = await import('../server/services/auth.mjs');

    const { server } = createAppServer();
    const rawDb = getDb();
    const db = createSqliteAdapter(rawDb);
    const nowIso = new Date().toISOString();

    try {
      const owner = {
        id: 'u-ag-owner',
        email: 'owner@spray.land',
        name: 'Alice',
        username: 'alicecreator',
        wallet_address: '0x1111111111111111111111111111111111111111'
      };
      const other = {
        id: 'u-ag-other',
        email: 'bob@spray.land',
        name: 'Bob',
        username: 'bobvisitor',
        wallet_address: '0x2222222222222222222222222222222222222222'
      };
      for (const u of [owner, other]) {
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO users (
              id, email, name, username, wallet_address, encrypted_wallet_json,
              profile_public, show_agent_names, created_at, last_login_at
            ) VALUES (?, ?, ?, ?, ?, '{}', 1, 0, ?, ?)`
          )
          .run(u.id, u.email, u.name, u.username, u.wallet_address, nowIso, nowIso);
      }

      // Create 3 pairing codes: 2 connected with distinct names + 1 pending unused
      const pA = await createMcpPairing(db, { user: owner });
      const pB = await createMcpPairing(db, { user: owner });
      const pC = await createMcpPairing(db, { user: owner });
      const codeA = pA.pairing.code;
      const codeB = pB.pairing.code;
      const codeC = pC.pairing.code;
      await connectMcpPairing(db, { pairingCode: codeA, agentName: 'Clawndo' });
      await connectMcpPairing(db, { pairingCode: codeB, agentName: 'VoxelMuse' });

      const listed = await listMcpPairings(db, { user: owner });
      assert.equal(listed.mcpActive, true);
      assert.equal(listed.activePairingsCount, 2);
      assert.equal(listed.pairings.length, 3);

      const callTool = (pairingCode, name, args = {}) =>
        handleMcpJsonRpc(db, {
          pairingCode,
          rpcBody: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
          apiOrigin: 'https://api.spray.land'
        });

      // Clawndo runs 3 distinct tools (+ repeat call); failed unknown tool must NOT count
      await callTool(codeA, 'get_spec');
      await callTool(codeA, 'get_spec');
      await callTool(codeA, 'get_my_profile');
      await callTool(codeA, 'list_activity_templates');
      await assert.rejects(() => callTool(codeA, 'nonexistent_mcp_tool_xyz'), /Unknown MCP tool/i);

      // VoxelMuse runs 1 live MCP tool + has 1 retroactive land_signature_requests entry
      await callTool(codeB, 'get_spec');
      rawDb
        .prepare(
          `INSERT INTO land_signature_requests (
            id, pairing_code, owner_sub, owner_address, action, parcel_id,
            payload_json, payload_hash, canonical_message, nonce, agent_name,
            status, created_at, updated_at, expires_at
          ) VALUES ('sig_hist_1', ?, ?, ?, 'load_3d_model', 'GLAND-HIST1', '{}', 'h', 'm', 'n', 'VoxelMuse', 'executed', ?, ?, ?)`
        )
        .run(codeB, owner.id, owner.wallet_address, nowIso, nowIso, nowIso);

      // Owner profile sees both Clawndo (3/60, 4 calls) and VoxelMuse (2/60) with masked codeHint and NO raw GLP codes
      const ownerProf = await getPublicProfile(db, {
        identifier: owner.username,
        viewerUserId: owner.id,
        origin: 'https://spray.land'
      });
      assert.equal(ownerProf.agents.length, 2, 'Unused unnamed pending code must not pollute scored agents');
      const clawndo = ownerProf.agents.find((a) => a.displayName === 'Clawndo');
      const voxelMuse = ownerProf.agents.find((a) => a.displayName === 'VoxelMuse');
      assert.ok(clawndo);
      assert.ok(voxelMuse);
      assert.equal(clawndo.rating.completedCount, 3);
      assert.equal(clawndo.rating.totalCalls, 4);
      assert.equal(voxelMuse.rating.completedCount, 2);
      assert.ok(voxelMuse.rating.completed.some((m) => m.id === 'load_3d_model_on_land'));
      assert.ok(clawndo.rating.score >= voxelMuse.rating.score);
      assert.ok(clawndo.codeHint?.startsWith('••••'));
      assert.match(clawndo.shareUrl, /\?u=alicecreator&agent=ag_[0-9a-f]{16}$/);
      const ownerJson = JSON.stringify(ownerProf.agents);
      assert.equal(ownerJson.includes(codeA), false);
      assert.equal(ownerJson.includes(codeB), false);

      // Public visitor with show_agent_names = 0 sees anonymized labels & NO codeHint
      const visitorAnonProf = await getPublicProfile(db, {
        identifier: owner.username,
        viewerUserId: other.id,
        origin: 'https://spray.land'
      });
      assert.equal(visitorAnonProf.agents.length, 2);
      assert.equal(visitorAnonProf.agents[0].displayName, 'AI Agent #1');
      assert.equal(visitorAnonProf.agents[0].codeHint, undefined);
      assert.equal(JSON.stringify(visitorAnonProf.agents).includes('Clawndo'), false);

      // Flipping show_agent_names = 1 reveals sanitized names publicly (still zero raw codes)
      rawDb.prepare('UPDATE users SET show_agent_names = 1 WHERE id = ?').run(owner.id);
      const visitorNamedProf = await getPublicProfile(db, {
        identifier: owner.username,
        viewerUserId: other.id,
        origin: 'https://spray.land'
      });
      assert.ok(visitorNamedProf.agents.some((a) => a.displayName === 'Clawndo'));
      assert.ok(visitorNamedProf.agents.some((a) => a.displayName === 'VoxelMuse'));

      // Private profile hides all agents from non-owner visitors
      rawDb.prepare('UPDATE users SET profile_public = 0 WHERE id = ?').run(owner.id);
      const privateVisitorProf = await getPublicProfile(db, {
        identifier: owner.username,
        viewerUserId: other.id,
        origin: 'https://spray.land'
      });
      assert.equal(privateVisitorProf.isPrivate, true);
      assert.deepEqual(privateVisitorProf.agents, []);

      // Live Express HTTP single-code revocation tests
      const ownerToken = issueSessionToken(owner);
      const otherToken = issueSessionToken(other);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const unauthRes = await origFetch(`${baseUrl}/api/mcp/pairings/${codeA}/revoke`, {
        method: 'POST'
      });
      assert.equal(unauthRes.status, 401);

      const wrongOwnerRes = await origFetch(`${baseUrl}/api/mcp/pairings/${codeA}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherToken}` }
      });
      assert.equal(wrongOwnerRes.status, 403);

      // Revoking codeA leaves codeB connected & mcpActive === true
      const revokeARes = await origFetch(`${baseUrl}/api/mcp/pairings/${codeA}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(revokeARes.status, 200);
      const revokeAJson = await revokeARes.json();
      assert.equal(revokeAJson.ok, true);
      assert.equal(revokeAJson.revoked, true);
      assert.equal(revokeAJson.mcpActive, true);
      assert.equal(revokeAJson.activePairingsCount, 1);

      await assert.rejects(() => callTool(codeA, 'get_spec'), /inactive|not connected/i);
      await assert.rejects(() => connectMcpPairing(db, { pairingCode: codeA }), /disconnected/i);
      // VoxelMuse (codeB) remains live!
      const stillLive = await callTool(codeB, 'list_activity_templates');
      assert.ok(stillLive?.result?.content?.[0]?.text);

      // Revoke pending codeC via DELETE alias
      const delCRes = await origFetch(`${baseUrl}/api/mcp/pairings/${codeC}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(delCRes.status, 200);
      const delCJson = await delCRes.json();
      assert.equal(delCJson.mcpActive, true);
      assert.equal(delCJson.activePairingsCount, 1);

      // Revoking final active codeB drops mcpActive to false
      const revokeBRes = await origFetch(`${baseUrl}/api/mcp/pairings/${codeB}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` }
      });
      assert.equal(revokeBRes.status, 200);
      const revokeBJson = await revokeBRes.json();
      assert.equal(revokeBJson.mcpActive, false);
      assert.equal(revokeBJson.activePairingsCount, 0);
    } finally {
      server.closeAllConnections?.();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore open SQLite handle on Windows
      }
    }
  });

  test('3. AgentFeatureRatingsSection, McpPairingCodesList, public Copy/Share visibility, deep-link expand, docs & Worker parity', async () => {
    const copied = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (txt) => {
          copied.push(txt);
        }
      },
      configurable: true
    });

    const { default: AgentFeatureRatingsSection } = await loadJsxModule(
      'client/src/components/AgentFeatureRatingsSection.jsx'
    );
    const { default: McpPairingCodesList } = await loadJsxModule(
      'client/src/components/McpPairingCodesList.jsx'
    );

    const agent1 = {
      agentKey: 'ag_1111222233334444',
      displayName: 'Clawndo',
      status: 'connected',
      isConnected: true,
      keyConnected: true,
      codeHint: '••••4444',
      shareUrl: 'https://spray.land/?u=alice&agent=ag_1111222233334444',
      rating: computeAgentFeatureScore({ usedTools: ['get_spec', 'search_3d_catalog', 'create_trigger'] })
    };
    const agent2 = {
      agentKey: 'ag_5555666677778888',
      displayName: 'VoxelMuse',
      status: 'revoked',
      isConnected: false,
      keyConnected: false,
      codeHint: '••••8888',
      shareUrl: 'https://spray.land/?u=alice&agent=ag_5555666677778888',
      rating: computeAgentFeatureScore({ usedTools: ['get_spec'] })
    };

    // Public profile: list starts collapsed, expands to show both agents, selecting Clawndo shows Copy & Share icons
    const pubView = RTL.render(
      React.createElement(AgentFeatureRatingsSection, {
        agents: [agent1, agent2],
        isOwner: true,
        isPublic: true,
        showAgentNames: true,
        username: 'alice',
        origin: 'https://spray.land',
        pathname: '/'
      })
    );
    assert.ok(pubView.getByTestId('profile-agents-toggle').textContent.includes('AI Agents (2)'));
    assert.equal(pubView.queryByTestId('profile-agents-list'), null);

    RTL.fireEvent.click(pubView.getByTestId('profile-agents-toggle'));
    assert.ok(pubView.getByTestId('profile-agent-row-ag_1111222233334444'));
    assert.ok(pubView.getByTestId('profile-agent-row-ag_5555666677778888'));

    RTL.fireEvent.click(pubView.getByTestId('profile-agent-row-ag_1111222233334444'));
    const detail = pubView.getByTestId('profile-agent-rating-panel-ag_1111222233334444');
    assert.ok(detail.textContent.includes('Clawndo'));
    assert.ok(detail.textContent.includes('search_3d_catalog'));
    const copyBtn = pubView.getByTestId('agent-rating-copy-btn-ag_1111222233334444');
    const shareBtn = pubView.getByTestId('agent-rating-share-btn-ag_1111222233334444');
    assert.ok(copyBtn);
    assert.ok(shareBtn);
    await RTL.act(async () => {
      RTL.fireEvent.click(copyBtn);
    });
    assert.equal(copied[0], 'https://spray.land/?u=alice&agent=ag_1111222233334444');
    pubView.unmount();

    // Private profile + deep link auto-expands selected agent and hides Copy & Share icons
    const privView = RTL.render(
      React.createElement(AgentFeatureRatingsSection, {
        agents: [agent1, agent2],
        isOwner: true,
        isPublic: false,
        showAgentNames: false,
        username: 'alice',
        initialSelectedAgentKey: 'ag_5555666677778888'
      })
    );
    assert.ok(privView.getByTestId('profile-agent-rating-panel-ag_5555666677778888'));
    assert.equal(privView.queryByTestId('agent-rating-copy-btn-ag_5555666677778888'), null);
    assert.equal(privView.queryByTestId('agent-rating-share-btn-ag_5555666677778888'), null);
    assert.ok(privView.getByTestId('profile-agent-rating-panel-ag_5555666677778888-private-pill'));
    privView.unmount();

    // McpPairingCodesList two-step revoke targets ONLY the selected code
    const revokedCodes = [];
    const codesView = RTL.render(
      React.createElement(McpPairingCodesList, {
        pairings: [
          { code: 'GLP-AAAA-BBBB-CCCC-1111', status: 'connected', agentName: 'Clawndo', keyConnected: true },
          { code: 'GLP-DDDD-EEEE-FFFF-2222', status: 'pending', agentName: '' },
          { code: 'GLP-9999-8888-7777-0000', status: 'disconnected', agentName: 'OldBot' }
        ],
        onRevokeCode: async (code) => {
          revokedCodes.push(code);
        }
      })
    );
    assert.ok(codesView.getByTestId('mcp-pairing-row-GLP-AAAA-BBBB-CCCC-1111'));
    assert.ok(codesView.getByTestId('mcp-pairing-row-GLP-DDDD-EEEE-FFFF-2222'));
    assert.equal(codesView.queryByTestId('mcp-pairing-row-GLP-9999-8888-7777-0000'), null);
    RTL.fireEvent.click(codesView.getByTestId('mcp-pairing-toggle-past'));
    assert.ok(codesView.getByTestId('mcp-pairing-row-GLP-9999-8888-7777-0000'));

    RTL.fireEvent.click(codesView.getByTestId('mcp-revoke-code-GLP-DDDD-EEEE-FFFF-2222'));
    assert.equal(revokedCodes.length, 0, 'First click must require inline confirmation');
    await RTL.act(async () => {
      RTL.fireEvent.click(codesView.getByTestId('mcp-confirm-revoke-code-GLP-DDDD-EEEE-FFFF-2222'));
    });
    assert.deepEqual(revokedCodes, ['GLP-DDDD-EEEE-FFFF-2222']);
    codesView.unmount();

    // Worker route, migration wiring, and documentation coverage checks
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /disconnect\|revoke/);
    const deployYml = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');
    assert.ok(deployYml.includes('0030_agent_feature_usage.sql'));
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    assert.match(readme, /Dynamic Feature Ratings \(Humans & AI Agents/);
    assert.match(readme, /\/api\/mcp\/pairings\/:code\/revoke/);
    const toolingDoc = fs.readFileSync(path.join(ROOT, 'docs/TOOLING_AND_EXAMPLES.md'), 'utf8');
    assert.match(toolingDoc, /Dynamic AI Agent Feature Rating/);
    assert.match(buildLlmsTxt('https://api.spray.land'), /Dynamic AI Agent Feature Rating/);
    assert.match(buildPrimitivesSpecMarkdown(), /Dynamic Feature Ratings \(0–100\)/);
  });

  test('4. Follow-ups: @vN tried-feature sync, Copy Unused prompt & chip copy, inline Show Agent Names toggle, mobile + New Code buttons & dynamic 1200x630 OG PNG cards', async () => {
    // 4a) Versioned @vN tags accepted cleanly and invalid variants dropped
    assert.deepEqual(
      normalizeTriedFeatureIds([
        'FEAT_PR_500@V2',
        'feat_pr_500@v2',
        'own_land@v10',
        'bad@v0',
        'bad@',
        'bad@abc',
        '../escape@v2',
        'x@v2'
      ]),
      ['feat_pr_500@v2', 'own_land@v10']
    );
    const wnUrl = buildWhatsNewUrl({
      hostname: 'spray.land',
      score: 88,
      completedIds: ['own_land', 'feat_pr_500@v2', 'bad@v0']
    });
    assert.ok(decodeURIComponent(wnUrl).includes('feat_pr_500@v2'));
    assert.equal(wnUrl.includes('bad@v0'), false);

    // 4b) Unused agent feature prompt formatter excludes already-used tools and respects category label
    const sampleRating = computeAgentFeatureScore({
      usedTools: { get_spec: { version: 1, count: 1 }, search_3d_catalog: { version: 1, count: 2 } },
      tools: MCP_TOOLS.map((t) => (t.name === 'get_spec' ? { ...t, version: 2 } : t))
    });
    const sampleAgent = {
      agentKey: 'ag_abcdef0123456789',
      displayName: 'Clawndo',
      status: 'connected',
      isConnected: true,
      lastActiveAt: '2026-12-09T12:00:00.000Z',
      rating: sampleRating
    };
    const promptAll = formatUnusedAgentFeaturesPrompt(sampleAgent, {
      apiOrigin: 'https://api.spray.land'
    });
    assert.ok(promptAll.includes('Clawndo'));
    assert.ok(promptAll.includes('POST https://api.spray.land/api/mcp'));
    assert.ok(promptAll.includes('`get_spec`'));
    assert.ok(promptAll.includes('[Updated v2]'));
    assert.equal(promptAll.includes('`search_3d_catalog`'), false);

    // 4c) Dynamic 1200x630 PNG OG banner renderer & metadata builder
    assert.equal(
      buildAgentRatingOgImageUrl({
        apiOrigin: 'https://api.spray.land',
        username: 'alice',
        agentKey: 'GLP-1111-2222-3333-4444'
      }),
      ''
    );
    const ogMeta = buildAgentRatingOgMetadata({
      username: 'alice',
      agent: sampleAgent,
      publicUrl: 'https://spray.land',
      apiOrigin: 'https://api.spray.land'
    });
    assert.ok(ogMeta.ogTitle.includes('Clawndo'));
    assert.ok(ogMeta.ogTitle.includes(`${sampleRating.score}/100`));
    assert.match(ogMeta.ogImageUrl, /^https:\/\/api\.spray\.land\/api\/profiles\/alice\/agents\/ag_abcdef0123456789\/og\.png\?v=v1-/);
    assert.equal(ogMeta.targetAppUrl, 'https://spray.land/?u=alice&agent=ag_abcdef0123456789');

    const pngBytes = await renderAgentRatingOgPng({ username: 'alice', agent: sampleAgent });
    assert.equal(pngBytes[0], 137);
    assert.equal(pngBytes[1], 80); // P
    assert.equal(pngBytes[2], 78); // N
    assert.equal(pngBytes[3], 71); // G
    const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    assert.equal(dv.getUint32(16, false), 1200);
    assert.equal(dv.getUint32(20, false), 630);
    assert.ok(pngBytes.byteLength > 2500);

    // 4d) Live Express HTTP OG endpoint returns 200 image/png publicly and 404 when private or raw GLP key
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-ag-og-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');
    const { getDb } = await import('../server/db.mjs');
    const { connectMcpPairing, createMcpPairing } = await import('../shared/mcpService.mjs');
    const { getPublicProfile } = await import('../shared/profileService.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    const rawDb = getDb();
    const db = createSqliteAdapter(rawDb);
    const nowIso = new Date().toISOString();
    try {
      const owner = {
        id: 'u-og-owner',
        email: 'og@spray.land',
        name: 'OGAlice',
        username: 'ogalice',
        wallet_address: '0x3333333333333333333333333333333333333333'
      };
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO users (
            id, email, name, username, wallet_address, encrypted_wallet_json,
            profile_public, show_agent_names, created_at, last_login_at
          ) VALUES (?, ?, ?, ?, ?, '{}', 1, 1, ?, ?)`
        )
        .run(owner.id, owner.email, owner.name, owner.username, owner.wallet_address, nowIso, nowIso);
      const p = await createMcpPairing(db, { user: owner });
      await connectMcpPairing(db, { pairingCode: p.pairing.code, agentName: 'Clawndo' });
      const pub = await getPublicProfile(db, { identifier: 'ogalice', origin: 'https://spray.land' });
      const agentKey = pub.agents[0].agentKey;

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const okRes = await origFetch(`${baseUrl}/api/profiles/ogalice/agents/${agentKey}/og.png`);
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('content-type'), 'image/png');
      const okBuf = new Uint8Array(await okRes.arrayBuffer());
      assert.equal(new DataView(okBuf.buffer).getUint32(16, false), 1200);

      const glpRes = await origFetch(`${baseUrl}/api/profiles/ogalice/agents/${p.pairing.code}/og.png`);
      assert.equal(glpRes.status, 404);

      rawDb.prepare('UPDATE users SET profile_public = 0 WHERE id = ?').run(owner.id);
      const privRes = await origFetch(`${baseUrl}/api/profiles/ogalice/agents/${agentKey}/og.png`);
      assert.equal(privRes.status, 404);
    } finally {
      server.closeAllConnections?.();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore open SQLite handle on Windows
      }
    }

    // 4e) UI: Copy Unused (respecting active category), click-to-copy tool chip, and inline Show Agent Names toggle
    const copied = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (txt) => {
          copied.push(txt);
        }
      },
      configurable: true
    });
    const { default: AgentFeatureRatingsSection } = await loadJsxModule(
      'client/src/components/AgentFeatureRatingsSection.jsx'
    );
    let toggledNames = 0;
    const view = RTL.render(
      React.createElement(AgentFeatureRatingsSection, {
        agents: [{ ...sampleAgent, isNameHiddenPublicly: true }],
        isOwner: true,
        isPublic: true,
        showAgentNames: false,
        username: 'alice',
        initialSelectedAgentKey: sampleAgent.agentKey,
        onToggleShowAgentNames: () => {
          toggledNames += 1;
        }
      })
    );
    const toggleNamesBtn = view.getByTestId('profile-agents-show-names-toggle');
    RTL.fireEvent.click(toggleNamesBtn);
    assert.equal(toggledNames, 1);

    const copyUnusedBtn = view.getByTestId(`agent-rating-copy-unused-btn-${sampleAgent.agentKey}`);
    assert.ok(copyUnusedBtn.textContent.includes(`Copy Unused (${sampleRating.nextToTry.length})`));
    await RTL.act(async () => {
      RTL.fireEvent.click(copyUnusedBtn);
    });
    assert.ok(copied[0].includes('`create_trigger`'));
    assert.equal(copied[0].includes('`search_3d_catalog`'), false);

    // Filter to Status category -> Copy Unused updates to that category's 4 unused tools
    const statusTab = view.getByRole('tab', { name: /Status/i });
    RTL.fireEvent.click(statusTab);
    assert.ok(copyUnusedBtn.textContent.includes('Copy Unused (4)'));
    await RTL.act(async () => {
      RTL.fireEvent.click(copyUnusedBtn);
    });
    assert.ok(copied[1].includes('Unused Status MCP features'));
    assert.ok(copied[1].includes('`get_network_status`'));
    assert.equal(copied[1].includes('`create_trigger`'), false);

    // Clicking an individual tool_name chip copies just that tool name
    const toolChip = view.getByRole('button', { name: 'Copy MCP tool name get_network_status' });
    await RTL.act(async () => {
      RTL.fireEvent.click(toolChip);
    });
    assert.equal(copied[2], 'get_network_status');
    view.unmount();

    // 4f) Mobile + New Code buttons & Worker dynamic OG injection wiring
    const agentPairModalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/AgentPairModals.jsx'),
      'utf8'
    );
    assert.match(agentPairModalSrc, /data-testid="mobile-modal-new-mcp-code-btn"/);
    const mobileDropdownSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobilePairApprovalDropdown.jsx'),
      'utf8'
    );
    assert.match(mobileDropdownSrc, /data-testid="mobile-dropdown-new-mcp-code-btn"/);
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /renderAgentRatingOgPng\(/);
    assert.match(workerSrc, /buildAgentRatingOgMetadata\(/);
  });
});
