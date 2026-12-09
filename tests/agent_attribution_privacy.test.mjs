import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync as Database } from 'node:sqlite';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  formatPrivateAgentLabel,
  isEmailLikeOrPrefix,
  maskNotificationTextAgentName,
  resolveActorAttribution,
  resolvePublicUserHandle,
  sanitizeAgentDisplayName
} from '../shared/userDisplay.mjs';
import { runAttributionBackfill } from '../shared/attributionBackfill.mjs';
import {
  notifyMcpRepairNeeded,
  notifyPendingLandApproval
} from '../shared/notificationService.mjs';
import { suggestUsernameFromName } from '../shared/profileRules.mjs';
import { buildSculptureSelectSql, serializeSculptureRow } from '../shared/sculpture.mjs';
import {
  queryPublicActivityFeed,
  sanitizePublicActorHandle
} from '../shared/activityFeed.mjs';
import { getPublicProfile, updateUserProfile } from '../shared/profileService.mjs';
import { listLandsWithCurations } from '../shared/mcp/landMutations.mjs';
import { getDualLeaderboards } from '../shared/agentAuthService.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createTestDb() {
  const sqlite = new Database(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
  sqlite.exec(schemaSql);
  return {
    raw: sqlite,
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: res.changes, meta: { changes: res.changes } };
    }
  };
}

async function bundleJsx(tmpDir, relPath) {
  const outFile = path.join(
    tmpDir,
    `${relPath.replace(/[^a-zA-Z0-9]+/g, '_')}.mjs`
  );
  await build({
    entryPoints: [path.join(ROOT, relPath)],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'empty' },
    plugins: [
      {
        name: 'stub-url-imports',
        setup(b) {
          b.onResolve({ filter: /\?url$/ }, (args) => ({
            path: args.path,
            namespace: 'stub-url'
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ]
  });
  return import(pathToFileURL(outFile).href);
}

describe('Paired AI Agent Attribution, Collaborator Info, History & Zero Email-Prefix Leaks', () => {
  let tmpDir = '';
  let dom = null;
  let RTL = null;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-agent-attr-'));
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    dom.window.matchMedia = () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {}
    });
    RTL = await import('@testing-library/react');
  });

  after(() => {
    RTL?.cleanup?.();
    dom?.window?.close?.();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('1. Shared attribution helper hides agent names by default, rejects email prefixes, and honors opt-in toggle', () => {
    assert.equal(isEmailLikeOrPrefix('mc@gmail.com'), true);
    assert.equal(isEmailLikeOrPrefix('mc', 'mc@gmail.com'), true);
    assert.equal(isEmailLikeOrPrefix('MC', ['other@x.com', 'mc@gmail.com']), true);
    assert.equal(isEmailLikeOrPrefix('bigdog', 'mc@gmail.com'), false);

    assert.equal(sanitizeAgentDisplayName('mc', 'mc@gmail.com'), '');
    assert.equal(sanitizeAgentDisplayName('mc@gmail.com'), '');
    assert.equal(sanitizeAgentDisplayName('mobile-delegated-publish'), '');
    assert.equal(sanitizeAgentDisplayName('SPRAY.LAND Land3000', 'mc@gmail.com'), 'SPRAY.LAND Land3000');

    // Paired agent defaults to primary human @username (never raw agent name)
    const defaultAttr = resolveActorAttribution({
      id: 'agent:0x1111111111111111111111111111111111111111',
      creatorName: 'SPRAY.LAND Land3000',
      pairedOwnerSub: 'google:owner1',
      pairedOwnerUsername: 'bigdog',
      pairedOwnerEmail: 'mc@gmail.com',
      showAgentNames: false
    });
    assert.equal(defaultAttr.displayHandle, '@bigdog');
    assert.equal(defaultAttr.isAiPlaced, true);
    assert.equal(defaultAttr.showAgentName, false);
    assert.equal(defaultAttr.agentName, '');
    assert.equal(defaultAttr.primaryUsername, 'bigdog');
    assert.match(defaultAttr.collaboratorNote, /@bigdog/);

    // Opt-in toggle ON exposes clean agent name while keeping collaborator info
    const optedInAttr = resolveActorAttribution({
      id: 'agent:0x1111111111111111111111111111111111111111',
      creatorName: 'SPRAY.LAND Land3000',
      pairedOwnerSub: 'google:owner1',
      pairedOwnerUsername: 'bigdog',
      pairedOwnerEmail: 'mc@gmail.com',
      showAgentNames: true
    });
    assert.equal(optedInAttr.displayHandle, 'SPRAY.LAND Land3000');
    assert.equal(optedInAttr.isAiPlaced, true);
    assert.equal(optedInAttr.showAgentName, true);
    assert.equal(optedInAttr.agentName, 'SPRAY.LAND Land3000');
    assert.equal(optedInAttr.primaryUsername, 'bigdog');
    assert.match(optedInAttr.collaboratorNote, /SPRAY\.LAND Land3000/);
    assert.match(optedInAttr.collaboratorNote, /@bigdog/);

    // Unpaired agent defaults to generic 'AI Agent'
    assert.equal(
      resolvePublicUserHandle({
        id: 'agent:0x2222222222222222222222222222222222222222',
        creatorName: 'SPRAY.LAND Land3000'
      }),
      'AI Agent'
    );

    // Email prefix MUST NEVER leak via suggestUsernameFromName or sanitizePublicActorHandle
    const suggestedEmpty = suggestUsernameFromName('', 'mc@gmail.com');
    assert.ok(!suggestedEmpty.includes('mc'), `Unexpected email prefix in "${suggestedEmpty}"`);
    const suggestedSame = suggestUsernameFromName('mc', 'mc@gmail.com');
    assert.ok(!suggestedSame.includes('mc'), `Unexpected email prefix in "${suggestedSame}"`);
    assert.equal(
      sanitizePublicActorHandle({ username: '', fallbackName: 'mc', isAgent: true, email: 'mc@gmail.com' }),
      'AI Agent'
    );
    assert.equal(
      sanitizePublicActorHandle({ username: '', fallbackName: 'mc', isAgent: false, email: 'mc@gmail.com' }),
      'Explorer'
    );
  });

  test('2. Static source audit confirms zero email.split("@") fallbacks, no email in InfoTermsModal, and D1 migration present', () => {
    const authSrc = fs.readFileSync(path.join(ROOT, 'server/services/auth.mjs'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    const rulesSrc = fs.readFileSync(path.join(ROOT, 'shared/profileRules.mjs'), 'utf8');
    const infoTermsSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/InfoTermsModal.jsx'),
      'utf8'
    );
    const migSql = fs.readFileSync(
      path.join(ROOT, 'worker/migrations/0022_show_agent_names.sql'),
      'utf8'
    );

    assert.doesNotMatch(authSrc, /\.email\.split\('@'\)/);
    assert.doesNotMatch(authSrc, /email\.split\('@'\)/);
    assert.doesNotMatch(workerSrc, /email\)\.split\('@'\)/);
    assert.doesNotMatch(workerSrc, /email\.split\('@'\)/);
    assert.doesNotMatch(rulesSrc, /split\('@'\)\[0\]/);
    assert.doesNotMatch(infoTermsSrc, /\{user\.email\}/);
    assert.match(migSql, /show_agent_names/i);
    assert.match(migSql, /sculpture_layers\s+ADD\s+COLUMN\s+agent_name/i);
  });

  test('3. End-to-end DB: sculptures, live ticker, lands, dual leaderboard & profile history hide agent names & email prefixes by default and flip cleanly on showAgentNames toggle', async () => {
    const db = createTestDb();
    const now = '2026-12-06T20:00:00.000Z';
    const earlier = '2026-12-06T19:50:00.000Z';
    const earliest = '2026-12-06T19:40:00.000Z';
    const agentWallet = '0x1111111111111111111111111111111111111111';
    const ownerWallet = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const noUserWallet = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const agentSub = `agent:${agentWallet}`;

    // Primary human user (with email prefix 'mc' and raw Google name 'mc' — reproducing Screenshot 2)
    await db.run(
      `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
       VALUES (?, 'mc@gmail.com', 'mc', 'bigdog', 1, ?, '{}', 1, 0, ?, ?)`,
      ['google:owner1', ownerWallet, earliest, now]
    );
    // Second human user WITHOUT username (email prefix 'secretprefix' must never leak)
    await db.run(
      `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
       VALUES (?, 'secretprefix@example.com', 'secretprefix', '', 9, ?, '{}', 1, 0, ?, ?)`,
      ['google:nouser', noUserWallet, earliest, now]
    );
    // Paired agent shadow user + agent_accounts + mcp_pairings
    await db.run(
      `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, 'agent@agent.graffiland.local', 'SPRAY.LAND Land3000', '', 2, ?, '{}', ?, ?)`,
      [agentSub, agentWallet, earliest, now]
    );
    await db.run(
      `INSERT INTO agent_accounts (agent_id, wallet_lower, wallet_address, name, total_xp, created_at, last_seen_at)
       VALUES (?, ?, ?, 'SPRAY.LAND Land3000', 300, ?, ?)`,
      [agentSub, agentWallet, agentWallet, earliest, now]
    );
    await db.run(
      `INSERT INTO mcp_pairings (code, owner_sub, owner_address, status, agent_name, agent_address, key_connected, challenge_nonce, connected_at, last_active_at, created_at, expires_at)
       VALUES ('GLP-TEST-0001', 'google:owner1', ?, 'connected', 'SPRAY.LAND Land3000', ?, 1, 'nonce1', ?, ?, ?, '2027-01-01T00:00:00.000Z')`,
      [ownerWallet, agentWallet, earliest, now, earliest]
    );

    // Parcel stewarded by paired agent with legacy email-prefix 'mc' in steward_name
    await db.run(
      `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
       VALUES ('GLAND-MAPLE', '9r1652wm', 39.73, -121.84, ?, ?, ?, 3, ?)`,
      [agentSub, agentWallet, agentWallet, now]
    );
    await db.run(
      `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES ('GLAND-MAPLE', ?, ?, 'Maple Grove', ?)`,
      [agentSub, agentWallet, now]
    );
    await db.run(
      `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_address, steward_name, steward_type, status, claimed_at, updated_at)
       VALUES ('GLAND-MAPLE', ?, ?, 'mc', 'agent', 'awakened', ?, ?)`,
      [agentSub, agentWallet, earliest, now]
    );

    const insertSc = async ({
      id,
      title,
      description,
      creatorSub,
      creatorName,
      creatorEmail,
      recipientAddress,
      voxelCount = 10,
      polScore = 0,
      proofHash,
      createdAt
    }) => {
      await db.run(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, place_name, voxels_json, voxel_count, pol_score, pol_json,
          proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
          royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 39.73, -121.84, 'GLAND-MAPLE', '9r1652wm', 'Chico', '[]', ?, ?, '{}', ?, 'cidm', 'cid3d', 'cidi', 'https://ipfs.local', 46630, 'Robinhood', '0x0', ?, ?, 1, 500, ?, 0, 'v1', ?)`,
        [
          id,
          title,
          description,
          creatorSub,
          creatorName,
          creatorEmail,
          recipientAddress,
          voxelCount,
          polScore,
          proofHash,
          `tok-${id}`,
          `0xtx-${id}`,
          recipientAddress,
          createdAt
        ]
      );
    };

    // 1) Maple: placed by paired agent:<wallet> (reproducing Screenshot 1 & 2)
    await insertSc({
      id: 'sc-maple',
      title: 'Maple',
      description: 'Tree model',
      creatorSub: agentSub,
      creatorName: 'SPRAY.LAND Land3000',
      creatorEmail: 'agent@local',
      recipientAddress: agentWallet,
      voxelCount: 10,
      polScore: 0,
      proofHash: 'h1',
      createdAt: now
    });
    await db.run(
      `INSERT INTO sculpture_layers (sculpture_id, parcel_id, layer_role, agent_id, agent_name, qual_contributor, created_at, updated_at)
       VALUES ('sc-maple', 'GLAND-MAPLE', 'steward_stage', ?, 'SPRAY.LAND Land3000', 0, ?, ?)`,
      [agentSub, now, now]
    );
    await db.run(
      `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, byte_length, scale, rotation_y, updated_at)
       VALUES ('sc-maple', 'GLAND-MAPLE', 'glb', 'model/gltf-binary', 'inline', 128, 1, 0, ?)`,
      [now]
    );

    // 2) Citrine: placed by paired MCP agent under primary human's creator_sub
    await insertSc({
      id: 'sc-citrine',
      title: 'Citrine',
      description: 'Gem model',
      creatorSub: 'google:owner1',
      creatorName: '@bigdog',
      creatorEmail: 'mc@gmail.com',
      recipientAddress: ownerWallet,
      voxelCount: 10,
      polScore: 0,
      proofHash: 'h2',
      createdAt: earlier
    });
    await db.run(
      `INSERT INTO sculpture_layers (sculpture_id, parcel_id, layer_role, agent_id, agent_name, qual_contributor, created_at, updated_at)
       VALUES ('sc-citrine', 'GLAND-MAPLE', 'artist_work', 'paired-agent', 'Land3000 MCP', 1, ?, ?)`,
      [earlier, earlier]
    );
    await db.run(
      `INSERT INTO land_signature_requests (id, pairing_code, owner_sub, owner_address, action, parcel_id, sculpture_id, payload_json, payload_hash, canonical_message, nonce, requested_by, agent_name, status, created_at, updated_at, expires_at)
       VALUES ('sig-1', 'GLP-TEST-0001', 'google:owner1', ?, 'create_sculpture', 'GLAND-MAPLE', 'sc-citrine', '{}', 'ph', 'msg', 'n1', 'agent', 'Land3000 MCP', 'executed', ?, ?, '2027-01-01T00:00:00.000Z')`,
      [ownerWallet, earlier, earlier]
    );

    // 3) ManualArt: placed manually by human owner (NOT AI)
    await insertSc({
      id: 'sc-manual',
      title: 'ManualArt',
      description: 'Hand sprayed',
      creatorSub: 'google:owner1',
      creatorName: '@bigdog',
      creatorEmail: 'mc@gmail.com',
      recipientAddress: ownerWallet,
      voxelCount: 24,
      polScore: 90,
      proofHash: 'h3',
      createdAt: earliest
    });
    await db.run(
      `INSERT INTO sculpture_layers (sculpture_id, parcel_id, layer_role, agent_id, agent_name, qual_contributor, created_at, updated_at)
       VALUES ('sc-manual', 'GLAND-MAPLE', 'artist_work', '', '', 1, ?, ?)`,
      [earliest, earliest]
    );

    // 4) Un-usernamed human piece (email prefix 'secretprefix' must never leak)
    await insertSc({
      id: 'sc-nouser',
      title: 'AnonPiece',
      description: 'Anon',
      creatorSub: 'google:nouser',
      creatorName: 'secretprefix',
      creatorEmail: 'secretprefix@example.com',
      recipientAddress: noUserWallet,
      voxelCount: 5,
      polScore: 0,
      proofHash: 'h4',
      createdAt: '2026-12-06T19:30:00.000Z'
    });

    // ---- DEFAULT (show_agent_names = 0 / OFF) ----
    const selectSql = buildSculptureSelectSql({ includeVoxels: false });
    const rowsOff = await db.all(`${selectSql} ORDER BY s.created_at DESC`);
    const scMapOff = new Map(rowsOff.map((r) => [r.id, serializeSculptureRow(r, { includeVoxels: false })]));

    const mapleOff = scMapOff.get('sc-maple');
    assert.equal(mapleOff.creatorName, '@bigdog');
    assert.equal(mapleOff.creatorUsername, 'bigdog');
    assert.equal(mapleOff.isAiPlaced, true);
    assert.equal(mapleOff.showAgentName, false);
    assert.equal(mapleOff.agentName, '');
    assert.equal(mapleOff.collaboratorUsername, 'bigdog');
    assert.equal(mapleOff.creatorEmail, undefined);
    assert.ok(!JSON.stringify(mapleOff).includes('SPRAY.LAND Land3000'));

    const citrineOff = scMapOff.get('sc-citrine');
    assert.equal(citrineOff.creatorName, '@bigdog');
    assert.equal(citrineOff.isAiPlaced, true);
    assert.equal(citrineOff.showAgentName, false);
    assert.equal(citrineOff.agentName, '');
    assert.ok(!JSON.stringify(citrineOff).includes('Land3000 MCP'));

    const manualOff = scMapOff.get('sc-manual');
    assert.equal(manualOff.creatorName, '@bigdog');
    assert.equal(manualOff.isAiPlaced, false);

    const noUserOff = scMapOff.get('sc-nouser');
    assert.equal(noUserOff.creatorName, 'Creator #9');
    assert.ok(!JSON.stringify(noUserOff).includes('secretprefix'));

    // Activity feed (default OFF)
    const feedOff = await queryPublicActivityFeed(db, { limit: 25 });
    const feedJsonOff = JSON.stringify(feedOff);
    assert.ok(!feedJsonOff.includes('SPRAY.LAND Land3000'), 'Raw agent name leaked in activity feed');
    assert.ok(!feedJsonOff.includes('Land3000 MCP'), 'Paired MCP agent name leaked in activity feed');
    assert.ok(!feedJsonOff.includes('secretprefix'), 'Email prefix leaked in activity feed');
    assert.ok(!feedJsonOff.includes('mc@gmail.com'), 'Email leaked in activity feed');

    const evMapleOff = feedOff.find((e) => e.id === 'sc:sc-maple');
    assert.equal(evMapleOff.actorHandle, '@bigdog');
    assert.equal(evMapleOff.actorProfileId, 'bigdog');
    assert.equal(evMapleOff.isAiPlaced, true);
    assert.equal(evMapleOff.collaboratorHandle, '@bigdog');
    assert.ok(!evMapleOff.actorHandle.includes('🤖'));
    assert.notEqual(evMapleOff.actorHandle, 'mc');

    const evCitrineOff = feedOff.find((e) => e.id === 'sc:sc-citrine');
    assert.equal(evCitrineOff.actorHandle, '@bigdog');
    assert.equal(evCitrineOff.isAiPlaced, true);

    const evManualOff = feedOff.find((e) => e.id === 'sc:sc-manual');
    assert.equal(evManualOff.actorHandle, '@bigdog');
    assert.equal(evManualOff.isAiPlaced, false);

    const evLandOff = feedOff.find((e) => e.id === 'land:GLAND-MAPLE');
    assert.equal(evLandOff.actorHandle, '@bigdog');
    assert.equal(evLandOff.isAiPlaced, true);

    const evAnonOff = feedOff.find((e) => e.id === 'sc:sc-nouser');
    assert.equal(evAnonOff.actorHandle, 'Creator #9');

    // Lands list (default OFF)
    const landsOff = await listLandsWithCurations(db);
    const mapleLandOff = landsOff.find((p) => p.parcelId === 'GLAND-MAPLE');
    assert.equal(mapleLandOff.stewardName, '@bigdog');
    assert.equal(mapleLandOff.isAiPlaced, true);
    assert.equal(mapleLandOff.showAgentName, false);
    assert.equal(mapleLandOff.agentName, '');
    assert.equal(mapleLandOff.collaboratorUsername, 'bigdog');

    // Human user's profile includes what their paired agent placed + self-only email
    const ownerProfOff = await getPublicProfile(db, {
      identifier: 'bigdog',
      viewerUserId: 'google:owner1'
    });
    assert.equal(ownerProfOff.profile.email, 'mc@gmail.com', 'Owner sees own email in private profile');
    assert.equal(ownerProfOff.profile.showAgentNames, false);
    const profScIds = ownerProfOff.sculptures.map((s) => s.id);
    assert.ok(profScIds.includes('sc-maple'), 'Paired agent:<wallet> sculpture appears in owner profile');
    assert.ok(profScIds.includes('sc-citrine'), 'Paired MCP sculpture appears in owner profile');
    assert.ok(profScIds.includes('sc-manual'), 'Manual human sculpture appears in owner profile');
    assert.equal(ownerProfOff.sculptures.find((s) => s.id === 'sc-maple').isAiPlaced, true);
    assert.equal(ownerProfOff.sculptures.find((s) => s.id === 'sc-citrine').isAiPlaced, true);
    assert.equal(ownerProfOff.sculptures.find((s) => s.id === 'sc-manual').isAiPlaced, false);

    const mapleActOff = ownerProfOff.actions.find((a) => a.id === 'sc-sc-maple');
    assert.ok(mapleActOff, 'Paired agent placement appears in user action history');
    assert.equal(mapleActOff.isAiPlaced, true);
    assert.equal(mapleActOff.actorHandle, '@bigdog');
    const sigActOff = ownerProfOff.actions.find((a) => a.id === 'sig-sig-1');
    assert.ok(sigActOff);
    assert.equal(sigActOff.isAiPlaced, true);
    assert.ok(!sigActOff.detail.includes('Land3000 MCP'), 'Signed action hides agent name when toggle OFF');
    assert.ok(!JSON.stringify(ownerProfOff.actions).includes('SPRAY.LAND Land3000'));

    const visitorProfOff = await getPublicProfile(db, {
      identifier: 'bigdog',
      viewerUserId: 'google:other'
    });
    assert.equal(visitorProfOff.profile.email, undefined, 'Non-owner visitor must NEVER receive email');
    assert.ok(!JSON.stringify(visitorProfOff).includes('mc@gmail.com'));
    assert.ok(!JSON.stringify(visitorProfOff).includes('SPRAY.LAND Land3000'));

    // Dual leaderboard (default OFF)
    const lbOff = await getDualLeaderboards(db, { limit: 10 });
    assert.equal(lbOff.aiStewards[0].name, '@bigdog');
    assert.equal(lbOff.aiStewards[0].collaboratorUsername, 'bigdog');
    assert.equal(lbOff.aiStewards[0].agentName, '');

    // ---- OPT-IN (show_agent_names = 1 / ON) ----
    const updatedUser = await updateUserProfile(db, {
      user: { id: 'google:owner1' },
      showAgentNames: true
    });
    assert.equal(Number(updatedUser.show_agent_names), 1);

    const rowsOn = await db.all(`${selectSql} ORDER BY s.created_at DESC`);
    const scMapOn = new Map(rowsOn.map((r) => [r.id, serializeSculptureRow(r, { includeVoxels: false })]));
    assert.equal(scMapOn.get('sc-maple').creatorName, 'SPRAY.LAND Land3000');
    assert.equal(scMapOn.get('sc-maple').showAgentName, true);
    assert.equal(scMapOn.get('sc-maple').collaboratorUsername, 'bigdog');
    assert.equal(scMapOn.get('sc-maple').isAiPlaced, true);
    assert.equal(scMapOn.get('sc-citrine').creatorName, 'Land3000 MCP');
    assert.equal(scMapOn.get('sc-citrine').isAiPlaced, true);
    assert.equal(scMapOn.get('sc-manual').creatorName, '@bigdog');
    assert.equal(scMapOn.get('sc-manual').isAiPlaced, false);

    const feedOn = await queryPublicActivityFeed(db, { limit: 25 });
    const evMapleOn = feedOn.find((e) => e.id === 'sc:sc-maple');
    assert.equal(evMapleOn.actorHandle, 'SPRAY.LAND Land3000');
    assert.equal(evMapleOn.isAiPlaced, true);
    assert.equal(evMapleOn.showAgentName, true);
    assert.equal(evMapleOn.collaboratorHandle, '@bigdog');
    assert.equal(evMapleOn.actorProfileId, 'bigdog');

    const evCitrineOn = feedOn.find((e) => e.id === 'sc:sc-citrine');
    assert.equal(evCitrineOn.actorHandle, 'Land3000 MCP');
    assert.equal(evCitrineOn.isAiPlaced, true);

    const profOn = await getPublicProfile(db, {
      identifier: 'bigdog',
      viewerUserId: 'google:owner1'
    });
    assert.equal(profOn.profile.showAgentNames, true);
    assert.equal(profOn.actions.find((a) => a.id === 'sc-sc-maple').actorHandle, 'SPRAY.LAND Land3000');
    assert.match(profOn.actions.find((a) => a.id === 'sig-sig-1').detail, /Land3000 MCP/);

    const lbOn = await getDualLeaderboards(db, { limit: 10 });
    assert.equal(lbOn.aiStewards[0].name, 'SPRAY.LAND Land3000');
    assert.equal(lbOn.aiStewards[0].collaboratorUsername, 'bigdog');

    // Flip back OFF -> immediately hides agent names again
    await updateUserProfile(db, {
      user: { id: 'google:owner1' },
      showAgentNames: false
    });
    const feedOffAgain = await queryPublicActivityFeed(db, { limit: 25 });
    assert.equal(feedOffAgain.find((e) => e.id === 'sc:sc-maple').actorHandle, '@bigdog');
    db.raw.close();
  });

  test('4. UserHandleBadge renders AI label + primary @username + sibling collaborator "i" InfoTip (zero nested buttons)', async () => {
    const { default: UserHandleBadge } = await bundleJsx(
      tmpDir,
      'client/src/components/UserHandleBadge.jsx'
    );
    let clicked = 0;
    try {
      const view = RTL.render(
        React.createElement(UserHandleBadge, {
          user: {
            id: 'agent:0x1111111111111111111111111111111111111111',
            creatorName: 'SPRAY.LAND Land3000',
            collaboratorUsername: 'bigdog',
            avatarImage: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
            isAiPlaced: true,
            showAgentName: false
          },
          onClick: () => {
            clicked += 1;
          }
        })
      );

      // Shows AI pill + custom human avatar + @bigdog (never raw agent name)
      assert.equal(view.getByTestId('user-handle-ai-pill').textContent, 'AI');
      assert.match(view.getByTestId('user-handle-badge').textContent, /@bigdog/);
      assert.doesNotMatch(view.container.textContent, /SPRAY\.LAND Land3000/);
      assert.ok(view.container.querySelector('img.user-handle-avatar'));

      // Verify zero nested <button> inside <button>
      assert.equal(view.container.querySelectorAll('button button').length, 0);

      // Clicking "i" opens collaborator explanation without firing badge onClick
      const infoWrap = view.getByTestId('user-handle-collab-info');
      const infoBtn = infoWrap.querySelector('button');
      assert.ok(infoBtn, 'Collaborator "i" InfoTip button must render');
      RTL.fireEvent.click(infoBtn);
      assert.equal(clicked, 0, 'Clicking "i" must not bubble into badge onClick');
      const collabTipText = view.getByRole('tooltip').textContent;
      assert.match(collabTipText, /human collaborator/i);
      assert.match(collabTipText, /@bigdog/);
    } finally {
      RTL.cleanup();
    }

    // Opted-in showAgentName = true renders agent name alongside AI pill and collaborator @bigdog inside "i"
    try {
      const viewOn = RTL.render(
        React.createElement(UserHandleBadge, {
          user: {
            id: 'agent:0x1111111111111111111111111111111111111111',
            agentName: 'SPRAY.LAND Land3000',
            collaboratorUsername: 'bigdog',
            isAiPlaced: true,
            showAgentName: true
          }
        })
      );
      assert.equal(viewOn.getByTestId('user-handle-ai-pill').textContent, 'AI');
      assert.match(viewOn.getByTestId('user-handle-badge').textContent, /SPRAY\.LAND Land3000/);
      const infoBtn = viewOn.getByTestId('user-handle-collab-info').querySelector('button');
      RTL.fireEvent.click(infoBtn);
      const collabTipOnText = viewOn.getByRole('tooltip').textContent;
      assert.match(collabTipOnText, /@bigdog/);
      assert.match(collabTipOnText, /primary account holder/i);
    } finally {
      RTL.cleanup();
    }
  });

  test('5. DesktopLiveActivityTicker renders AI pill, primary @username, and non-clipped collaborator "i" popover outside horizontal scroller', async () => {
    const { default: DesktopLiveActivityTicker } = await bundleJsx(
      tmpDir,
      'client/src/components/DesktopLiveActivityTicker.jsx'
    );
    try {
      const view = RTL.render(
        React.createElement(DesktopLiveActivityTicker, {
          actions: [
            {
              id: 'sc:maple',
              type: 'model_placed',
              icon: '🗿',
              verb: 'placed',
              actorHandle: '@bigdog',
              actorProfileId: 'bigdog',
              isAiPlaced: true,
              collaboratorHandle: '@bigdog',
              collaboratorUsername: 'bigdog',
              collaboratorNote: 'Placed by an AI agent collaborating with primary human account @bigdog.',
              showAgentName: false,
              targetName: 'Maple',
              parcelId: 'GLAND-MAPLE',
              parcelName: 'Maple Grove',
              sculptureId: 'sc-maple',
              createdAt: new Date().toISOString()
            }
          ]
        })
      );

      assert.equal(view.getByTestId('desktop-activity-ai-pill').textContent, 'AI');
      assert.equal(view.getByTestId('desktop-activity-actor-btn').textContent, '@bigdog');
      assert.doesNotMatch(view.container.textContent, /\bmc\b/);

      const infoBtn = view.getByTestId('desktop-activity-collab-info-btn');
      RTL.fireEvent.click(infoBtn);
      const popover = view.getByTestId('desktop-activity-collab-popover');
      assert.match(popover.textContent, /human collaborator/i);
      assert.match(popover.textContent, /@bigdog/);
      // Must be rendered OUTSIDE the overflow-x scroller so it is never vertically clipped
      const scroller = view.getByTestId('desktop-activity-scroller');
      assert.equal(scroller.contains(popover), false);

      // Escape dismisses popover
      RTL.fireEvent.keyDown(dom.window.document, { key: 'Escape' });
      assert.equal(view.queryByTestId('desktop-activity-collab-popover'), null);
    } finally {
      RTL.cleanup();
    }
  });

  test('6. ProfileModal shows Show Agent Names toggle (default OFF), owner-only email, and AI badge on agent history rows', async () => {
    const { default: ProfileModal } = await bundleJsx(
      tmpDir,
      'client/src/components/ProfileModal.jsx'
    );
    const savedPayloads = [];
    const ownerUser = {
      id: 'google:owner1',
      username: 'bigdog',
      email: 'mc@gmail.com',
      profilePublic: true,
      showAgentNames: false
    };
    const mockPayload = {
      isPrivate: false,
      profile: {
        id: 'google:owner1',
        userNumber: 1,
        userNumberLabel: '#1',
        username: 'bigdog',
        displayName: '@bigdog',
        bio: 'Builder',
        email: 'mc@gmail.com',
        profilePublic: true,
        showAgentNames: false,
        accountType: 'human',
        joinedAt: '2026-12-01T00:00:00.000Z'
      },
      stats: {
        landCount: 1,
        sculptureCount: 1,
        activeListingCount: 0,
        questCount: 0,
        landsVisitedIrl: 1,
        actionCount: 1,
        snapshotCount: 0,
        totalBlocks: 10,
        awakenedLands: 1,
        totalXp: 100
      },
      lands: [],
      sculptures: [
        {
          id: 'sc-maple',
          title: 'Maple',
          parcelId: 'GLAND-MAPLE',
          landDisplayName: 'Maple Grove',
          voxelCount: 10,
          modelType: 'custom-3d',
          isAiPlaced: true,
          creatorName: '@bigdog',
          collaboratorHandle: '@bigdog',
          createdAt: '2026-12-06T20:00:00.000Z'
        }
      ],
      listings: [],
      quests: [],
      actions: [
        {
          id: 'sc-sc-maple',
          type: 'agent_sculpture_placed',
          icon: '🗿',
          title: 'Placed "Maple"',
          detail: '@bigdog · Maple Grove · GLB 3D',
          isAiPlaced: true,
          actorHandle: '@bigdog',
          collaboratorHandle: '@bigdog',
          collaboratorUsername: 'bigdog',
          showAgentName: false,
          parcelId: 'GLAND-MAPLE',
          sculptureId: 'sc-maple',
          createdAt: '2026-12-06T20:00:00.000Z'
        }
      ],
      snapshots: []
    };

    try {
      const view = RTL.render(
        React.createElement(ProfileModal, {
          user: ownerUser,
          handle: 'bigdog',
          onClose: () => {},
          fetchProfileFn: async () => mockPayload,
          saveProfileFn: async (payload) => {
            savedPayloads.push(payload);
            const nextShow = Boolean(payload.showAgentNames);
            return {
              ...mockPayload,
              user: { ...ownerUser, showAgentNames: nextShow },
              profile: { ...mockPayload.profile, showAgentNames: nextShow }
            };
          }
        })
      );

      // Open Settings drawer / button if collapsed or wait for toggle
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('profile-bio'));
      });
      const settingsToggleBtn =
        view.queryByTestId('profile-settings-gear-btn') ||
        view.queryByTestId('profile-settings-toggle-btn');
      if (settingsToggleBtn) {
        RTL.fireEvent.click(settingsToggleBtn);
      }

      const switchBtn = await RTL.waitFor(() =>
        view.getByTestId('setting-toggle-show-agent-names')
      );
      assert.equal(switchBtn.getAttribute('aria-checked'), 'false');
      assert.match(view.getByTestId('profile-owner-email').textContent, /mc@gmail\.com/);

      RTL.fireEvent.click(switchBtn);
      await RTL.waitFor(() => {
        assert.equal(
          view.getByTestId('setting-toggle-show-agent-names').getAttribute('aria-checked'),
          'true'
        );
      });
      assert.equal(savedPayloads[0].showAgentNames, true);

      // Switch to History / Actions tab and confirm AI pill renders on agent-placed sculpture
      const historyTab =
        view.queryByTestId('profile-tab-actions') ||
        view.getByRole('button', { name: /activity|history|actions/i });
      RTL.fireEvent.click(historyTab);
      const aiPill = await RTL.waitFor(() => view.getByTestId('profile-action-ai-pill'));
      assert.equal(aiPill.textContent, 'AI');
    } finally {
      RTL.cleanup();
    }

    // Non-owner visitor must NEVER see email or toggle
    try {
      const visitorPayload = {
        ...mockPayload,
        profile: { ...mockPayload.profile, email: undefined }
      };
      const vView = RTL.render(
        React.createElement(ProfileModal, {
          user: { id: 'google:visitor', username: 'visitor', email: 'visitor@other.com' },
          handle: 'bigdog',
          onClose: () => {},
          fetchProfileFn: async () => visitorPayload
        })
      );
      await RTL.waitFor(() => {
        assert.ok(vView.getByTestId('profile-bio'));
      });
      assert.equal(vView.queryByTestId('profile-owner-email'), null);
      assert.equal(vView.queryByTestId('setting-toggle-show-agent-names'), null);
      assert.doesNotMatch(vView.container.textContent, /mc@gmail\.com/);
    } finally {
      RTL.cleanup();
    }
  });

  test('7. Private bell notifications & helper respect show_agent_names ON/OFF, guest proposals, and legacy text masking', async () => {
    assert.equal(
      formatPrivateAgentLabel({
        agentName: 'SPRAY.LAND Land3000',
        username: 'bigdog',
        showAgentNames: false
      }),
      'AI (@bigdog)'
    );
    assert.equal(
      formatPrivateAgentLabel({
        agentName: 'SPRAY.LAND Land3000',
        username: 'bigdog',
        showAgentNames: true
      }),
      'SPRAY.LAND Land3000'
    );
    assert.equal(
      formatPrivateAgentLabel({
        agentName: '@maya via NovaBot',
        username: 'bigdog',
        showAgentNames: false
      }),
      '@maya (AI)'
    );
    assert.equal(
      formatPrivateAgentLabel({
        agentName: '@maya via NovaBot',
        username: 'bigdog',
        showAgentNames: true
      }),
      '@maya via NovaBot'
    );
    assert.equal(
      maskNotificationTextAgentName(
        'SPRAY.LAND Land3000 requested "Maple" on "Maple Grove".',
        {
          rawAgentName: 'SPRAY.LAND Land3000',
          username: 'bigdog',
          showAgentNames: false
        }
      ),
      'AI (@bigdog) requested "Maple" on "Maple Grove".'
    );
    assert.equal(
      maskNotificationTextAgentName(
        'AI (@bigdog) requested "Maple" on "Maple Grove".',
        {
          rawAgentName: 'SPRAY.LAND Land3000',
          username: 'bigdog',
          showAgentNames: true
        }
      ),
      'SPRAY.LAND Land3000 requested "Maple" on "Maple Grove".'
    );

    const db = createTestDb();
    const now = '2026-12-06T22:00:00.000Z';
    await db.run(
      `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
       VALUES ('google:n1', 'mc@gmail.com', 'Creator', 'bigdog', 1, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '{}', 1, 0, ?, ?)`,
      [now, now]
    );

    const pendingOff = await notifyPendingLandApproval(db, {
      userSub: 'google:n1',
      request: {
        id: 'req-off',
        action: 'create_sculpture',
        parcelId: 'GLAND-1',
        parcelName: 'Maple Grove',
        summaryTitle: 'Maple',
        requestedBy: 'agent',
        agentName: 'SPRAY.LAND Land3000'
      }
    });
    assert.ok(pendingOff);
    assert.doesNotMatch(pendingOff.message, /SPRAY\.LAND Land3000/);
    assert.match(pendingOff.message, /AI \(@bigdog\)/);
    assert.equal(pendingOff.meta.isAiPlaced, true);

    const repairOff = await notifyMcpRepairNeeded(db, {
      userSub: 'google:n1',
      code: 'GLP-1234',
      reason: 'expired',
      agentName: 'SPRAY.LAND Land3000'
    });
    assert.ok(repairOff);
    assert.doesNotMatch(repairOff.title, /SPRAY\.LAND Land3000/);
    assert.match(repairOff.title, /AI \(@bigdog\)/);

    // Flip toggle ON -> newly emitted private bell notifications include the agent name
    await db.run('UPDATE users SET show_agent_names = 1 WHERE id = ?', ['google:n1']);
    const pendingOn = await notifyPendingLandApproval(db, {
      userSub: 'google:n1',
      request: {
        id: 'req-on',
        action: 'create_sculpture',
        parcelId: 'GLAND-1',
        parcelName: 'Maple Grove',
        summaryTitle: 'Citrine',
        requestedBy: 'agent',
        agentName: 'SPRAY.LAND Land3000'
      }
    });
    assert.match(pendingOn.message, /SPRAY\.LAND Land3000/);
    db.raw.close();

    // Also verify cd-canary.yml applies additive migration 0022 columns idempotently
    const cdSrc = fs.readFileSync(
      path.join(ROOT, '.github/workflows/cd-canary.yml'),
      'utf8'
    );
    assert.match(cdSrc, /ALTER TABLE users ADD COLUMN show_agent_names/i);
    assert.match(cdSrc, /ALTER TABLE sculpture_layers ADD COLUMN agent_name/i);
  });

  test('8. MobilePairApprovalDropdown hides agent name by default and flips live on profile-settings-updated event', async () => {
    const { default: MobilePairApprovalDropdown } = await bundleJsx(
      tmpDir,
      'client/src/components/studio/MobilePairApprovalDropdown.jsx'
    );
    const req = {
      id: 'sig-ui-1',
      action: 'update_parcel',
      parcelId: 'GLAND-MAPLE',
      parcelName: 'Maple Grove',
      summaryTitle: 'Rename Land',
      summaryDescription: 'Update title',
      agentName: 'SPRAY.LAND Land3000',
      requestedBy: 'agent',
      status: 'pending',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString()
    };
    try {
      const view = RTL.render(
        React.createElement(MobilePairApprovalDropdown, {
          open: true,
          activeTab: 'pending',
          onSelectTab: () => {},
          onClose: () => {},
          user: { id: 'google:owner1', username: 'bigdog', showAgentNames: false },
          pendingSignatures: [req],
          signatureHistory: [{ ...req, id: 'sig-ui-2', status: 'executed' }],
          onMobileSignPending: () => {},
          onMobileRejectPending: () => {},
          onRefreshSignatures: () => {}
        })
      );
      const pendingCard = view.getByTestId('mobile-pending-item');
      assert.doesNotMatch(pendingCard.textContent, /SPRAY\.LAND Land3000/);
      assert.match(pendingCard.textContent, /@bigdog/);
      assert.ok(pendingCard.querySelector('[data-testid="user-handle-ai-pill"]'));

      // Live toggle ON via custom window event flips dropdown badge without reload
      RTL.act(() => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent('graffiland:profile-settings-updated', {
            detail: { showAgentNames: true }
          })
        );
      });
      assert.match(view.getByTestId('mobile-pending-item').textContent, /SPRAY\.LAND Land3000/);
    } finally {
      RTL.cleanup();
    }
  });

  test('9. Idempotent backfill engine & CLI preserve agent names before scrubbing legacy human/email names and converge to 0 changes', async () => {
    const sqliteFile = path.join(tmpDir, 'legacy-backfill.db');
    const sqlite = new Database(sqliteFile);
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
    sqlite.exec(schemaSql);
    const now = '2026-12-06T22:00:00.000Z';
    const agentWallet = '0x3333333333333333333333333333333333333333';
    const ownerWallet = '0xcccccccccccccccccccccccccccccccccccccccc';
    const agentSub = `agent:${agentWallet}`;

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
         VALUES ('google:legacy1', 'mc@gmail.com', 'mc', 'bigdog', 1, ?, '{}', 1, 0, ?, ?)`
      )
      .run(ownerWallet, now, now);
    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, 'agent@agent.graffiland.local', 'SPRAY.LAND Land3000', '', 2, ?, '{}', ?, ?)`
      )
      .run(agentSub, agentWallet, now, now);
    sqlite
      .prepare(
        `INSERT INTO mcp_pairings (code, owner_sub, owner_address, status, agent_name, agent_address, key_connected, challenge_nonce, connected_at, last_active_at, created_at, expires_at)
         VALUES ('GLP-LEG-1', 'google:legacy1', ?, 'connected', 'SPRAY.LAND Land3000', ?, 1, 'n', ?, ?, ?, '2027-01-01T00:00:00.000Z')`
      )
      .run(ownerWallet, agentWallet, now, now, now);
    sqlite
      .prepare(
        `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_address, steward_name, steward_type, status, claimed_at, updated_at)
         VALUES ('GLAND-H', 'google:legacy1', ?, 'mc realname', 'human', 'awakened', ?, ?)`
      )
      .run(ownerWallet, now, now);
    sqlite
      .prepare(
        `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_address, steward_name, steward_type, status, claimed_at, updated_at)
         VALUES ('GLAND-A', ?, ?, 'SPRAY.LAND Land3000', 'agent', 'awakened', ?, ?)`
      )
      .run(agentSub, agentWallet, now, now);

    const insSc = sqlite.prepare(
      `INSERT INTO sculptures (
        id, title, description, creator_sub, creator_name, creator_email, recipient_address,
        lat, lng, parcel_id, geohash, place_name, voxels_json, voxel_count, pol_score, pol_json,
        proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
        chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
        royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
      ) VALUES (?, ?, 'd', ?, ?, ?, ?, 39.73, -121.84, ?, '9r1652wm', 'Chico', '[]', 10, 0, '{}', ?, 'm', '3', 'i', 'https://ipfs', 46630, 'Robinhood', '0x0', ?, ?, 1, 500, ?, 0, 'v1', ?)`
    );
    // Legacy agent sculpture with NO sculpture_layers row yet
    insSc.run('sc-leg-agent', 'Maple', agentSub, 'SPRAY.LAND Land3000', 'agent@local', agentWallet, 'GLAND-A', 'p1', 't1', 'x1', agentWallet, now);
    // Legacy MCP-placed sculpture on human sub, raw Google name in creator_name, empty sculpture_id in sigreq
    insSc.run('sc-leg-mcp', 'Citrine', 'google:legacy1', 'mc realname', 'mc@gmail.com', ownerWallet, 'GLAND-H', 'p2', 't2', 'x2', ownerWallet, now);
    sqlite
      .prepare(
        `INSERT INTO land_signature_requests (id, pairing_code, owner_sub, owner_address, action, parcel_id, sculpture_id, payload_json, payload_hash, canonical_message, nonce, requested_by, agent_name, status, result_json, created_at, updated_at, expires_at)
         VALUES ('sig-leg-1', 'GLP-LEG-1', 'google:legacy1', ?, 'create_sculpture', 'GLAND-H', '', '{}', 'ph', 'msg', 'n1', 'agent', 'Land3000 MCP', 'executed', ?, ?, ?, '2027-01-01T00:00:00.000Z')`
      )
      .run(ownerWallet, JSON.stringify({ sculpture: { id: 'sc-leg-mcp' } }), now, now);
    sqlite.close();

    // 1) CLI default --dry-run must NOT mutate the DB
    const dryOut = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(ROOT, 'scripts/backfill-agent-attribution.mjs'), '--sqlite', sqliteFile, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(dryOut.dryRun, true);
    assert.equal(dryOut.sigReqSculptureIdsLinked, 1);
    assert.equal(dryOut.layersBackfilledFromAgents, 1);
    assert.equal(dryOut.layersBackfilledFromSigReqs, 1);
    assert.equal(dryOut.stewardNamesScrubbed, 2);
    assert.equal(dryOut.sculptureCreatorNamesScrubbed, 2);
    assert.equal(dryOut.userEmailPrefixNamesScrubbed, 1);

    const checkDry = new Database(sqliteFile);
    assert.equal(
      checkDry.prepare('SELECT name FROM users WHERE id = ?').get('google:legacy1').name,
      'mc',
      'Dry-run must not write changes'
    );
    checkDry.close();

    // 2) CLI --apply writes cleanly
    const applyOut = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(ROOT, 'scripts/backfill-agent-attribution.mjs'), '--sqlite', sqliteFile, '--apply', '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(applyOut.dryRun, false);
    assert.equal(applyOut.totalChanges, dryOut.totalChanges);

    const verifyDb = new Database(sqliteFile);
    assert.equal(verifyDb.prepare('SELECT name FROM users WHERE id = ?').get('google:legacy1').name, 'Creator');
    assert.equal(verifyDb.prepare('SELECT steward_name FROM land_steward_state WHERE parcel_id = ?').get('GLAND-H').steward_name, '@bigdog');
    assert.equal(verifyDb.prepare('SELECT steward_name FROM land_steward_state WHERE parcel_id = ?').get('GLAND-A').steward_name, 'AI Steward');
    assert.equal(verifyDb.prepare('SELECT creator_name FROM sculptures WHERE id = ?').get('sc-leg-agent').creator_name, 'AI Agent');
    assert.equal(verifyDb.prepare('SELECT creator_name FROM sculptures WHERE id = ?').get('sc-leg-mcp').creator_name, '@bigdog');
    assert.equal(verifyDb.prepare('SELECT sculpture_id FROM land_signature_requests WHERE id = ?').get('sig-leg-1').sculpture_id, 'sc-leg-mcp');
    // Original agent names MUST remain preserved inside sculpture_layers.agent_name for opt-in toggle!
    assert.equal(verifyDb.prepare('SELECT agent_name FROM sculpture_layers WHERE sculpture_id = ?').get('sc-leg-agent').agent_name, 'SPRAY.LAND Land3000');
    assert.equal(verifyDb.prepare('SELECT agent_name FROM sculpture_layers WHERE sculpture_id = ?').get('sc-leg-mcp').agent_name, 'Land3000 MCP');

    // 3) Re-running runAttributionBackfill is strictly idempotent (0 changes!)
    const adapter = {
      async get(sql, p = []) { return verifyDb.prepare(sql).get(...p) ?? null; },
      async all(sql, p = []) { return verifyDb.prepare(sql).all(...p); },
      async run(sql, p = []) { return verifyDb.prepare(sql).run(...p); }
    };
    const secondRun = await runAttributionBackfill(adapter, { dryRun: false });
    assert.equal(secondRun.totalChanges, 0);
    verifyDb.close();
  });
});
