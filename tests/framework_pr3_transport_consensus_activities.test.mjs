import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { ethers } from 'ethers';
import { connectMcpPairing, createMcpPairing } from '../shared/mcp/pairingService.mjs';
import { handleMcpJsonRpc } from '../shared/mcpService.mjs';
import {
  createLinkOrPropose,
  createTriggerOrPropose,
  respondToProposal
} from '../shared/proposalQueueService.mjs';
import { listTriggers } from '../shared/triggerService.mjs';
import { listLinks } from '../shared/linkService.mjs';
import {
  executeTransportRequest,
  listTransportRequests,
  proposeEntityTransport,
  resolveViewportTransport
} from '../shared/transportService.mjs';
import {
  getConsensusStatus,
  listPhysicalKeyObjects,
  registerPhysicalKeyObject,
  submitConsensusAttestation
} from '../shared/consensusKeyService.mjs';
import {
  createActivityOrPropose,
  listActivities,
  recordActivityProgress,
  validateActivityDefinition
} from '../shared/activityBuilderService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

async function createTestEnv() {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  sqlite.exec(schemaSql);
  const db = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    }
  };

  const now = new Date().toISOString();
  const ownerAWallet = ethers.Wallet.createRandom();
  const ownerBWallet = ethers.Wallet.createRandom();
  const human2Wallet = ethers.Wallet.createRandom();

  const ownerA = {
    id: 'user-owner-a',
    email: 'ownera@spray.land',
    name: 'Owner Alpha',
    username: 'ownera',
    wallet_address: ownerAWallet.address
  };
  const ownerB = {
    id: 'user-owner-b',
    email: 'ownerb@spray.land',
    name: 'Owner Beta',
    username: 'ownerb',
    wallet_address: ownerBWallet.address
  };
  const human2 = {
    id: 'user-human-2',
    email: 'human2@spray.land',
    name: 'Camera Buddy',
    username: 'buddy2',
    wallet_address: human2Wallet.address
  };

  for (const u of [ownerA, ownerB, human2]) {
    await db.run(
      `INSERT INTO users (id, email, name, username, picture, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, '', ?, '{}', ?, ?)`,
      [u.id, u.email, u.name, u.username, u.wallet_address, now, now]
    );
  }

  const parcelA = 'GLAND-9Q9P1AAA';
  const parcelB = 'GLAND-9Q9P1BBB';
  const parcelTiny = 'GLAND-9Q9P1TIN';

  for (const [pid, gh, owner, lat, lng, w, d, h] of [
    [parcelA, '9q9p1aaa', ownerA, 39.7388, -121.8479, 16, 16, 18],
    [parcelB, '9q9p1bbb', ownerB, 39.7392, -121.8475, 16, 16, 18],
    [parcelTiny, '9q9p1tin', ownerB, 39.7395, -121.8471, 2, 2, 2]
  ]) {
    await db.run(
      `INSERT INTO land_parcels (
        parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
        latest_claimant_address, sculpture_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [pid, gh, lat, lng, owner.id, owner.wallet_address, owner.wallet_address, now]
    );
    await db.run(
      `INSERT INTO land_volumes (
        parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [pid, lat, lng, w, d, h, now]
    );
    await db.run(
      `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_name, steward_address, steward_type, status, claimed_at, awakened_at, updated_at)
       VALUES (?, ?, ?, ?, 'human', 'awakened', ?, ?, ?)`,
      [pid, owner.id, owner.name, owner.wallet_address, now, now, now]
    );
  }

  const sculptureId = 'sc-pr3-trophy';
  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name,
      contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at
    ) VALUES (?, 'Neon Trophy', 'Portable trophy sculpture', ?, ?, ?, ?, 39.7388, -121.8479, ?, '9q9p1aaa', ?, 2, 90, '{}', '0xabc',
      'cid1', 'cid2', 'cid3', 'https://ipfs.io/ipfs/cid1', 46630, 'Robinhood Chain Testnet',
      '0x0000000000000000000000000000000000000001', '101', '0x101', ?, 'v1', ?)`,
    [
      sculptureId,
      ownerA.id,
      ownerA.name,
      ownerA.email,
      ownerA.wallet_address,
      parcelA,
      JSON.stringify([
        { x: 0, y: 0.2, z: 0, color: '#00f5d4' },
        { x: 0.5, y: 0.8, z: 0.5, color: '#ff2e93' }
      ]),
      ownerA.wallet_address,
      now
    ]
  );
  await db.run(
    `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, mesh_stats_json, updated_at)
     VALUES (?, ?, 0, 0, 0, 0, 1, ?, ?)`,
    [sculptureId, parcelA, JSON.stringify({ bbox: { width: 1.5, height: 1.5, depth: 1.5 } }), now]
  );

  // Oversized object that cannot fit into 2m x 2m x 2m parcelTiny
  const giantSculptureId = 'sc-pr3-giant';
  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name,
      contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at
    ) VALUES (?, 'Giant Monolith', 'Too big for tiny parcel', ?, ?, ?, ?, 39.7388, -121.8479, ?, '9q9p1aaa', '[]', 0, 90, '{}', '0xdef',
      'cid4', 'cid5', 'cid6', 'https://ipfs.io/ipfs/cid4', 46630, 'Robinhood Chain Testnet',
      '0x0000000000000000000000000000000000000001', '102', '0x102', ?, 'v1', ?)`,
    [
      giantSculptureId,
      ownerA.id,
      ownerA.name,
      ownerA.email,
      ownerA.wallet_address,
      parcelA,
      ownerA.wallet_address,
      now
    ]
  );
  await db.run(
    `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, mesh_stats_json, updated_at)
     VALUES (?, ?, 0, 0, 0, 0, 1, ?, ?)`,
    [giantSculptureId, parcelA, JSON.stringify({ bbox: { width: 10, height: 10, depth: 10 } }), now]
  );

  return {
    db,
    ownerA,
    ownerB,
    human2,
    parcelA,
    parcelB,
    parcelTiny,
    sculptureId,
    giantSculptureId
  };
}

test('PR3-1: Viewport Transport resolves via simple Link & blocks pull-only outbound', async () => {
  const { db, ownerA, parcelA, parcelB } = await createTestEnv();

  const linkRes = await createLinkOrPropose(db, {
    parcelId: parcelA,
    input: {
      linkType: 'transport',
      direction: 'bidirectional',
      title: 'Portal to Plaza B',
      targetParcelId: parcelB
    },
    user: ownerA
  });
  assert.equal(linkRes.status, 'created');

  const vp = await resolveViewportTransport(db, {
    linkId: linkRes.link.id,
    sourceParcelId: parcelA,
    user: ownerA
  });
  assert.equal(vp.transportKind, 'viewport');
  assert.equal(vp.targetParcelId, parcelB);
  assert.ok(vp.ticketNonce.startsWith('vtp_'));

  const pullOnly = await createLinkOrPropose(db, {
    parcelId: parcelA,
    input: {
      linkType: 'land',
      direction: 'pull',
      title: 'Inbound Only',
      targetParcelId: parcelB
    },
    user: ownerA
  });
  await assert.rejects(
    () =>
      resolveViewportTransport(db, {
        linkId: pullOnly.link.id,
        sourceParcelId: parcelA,
        user: ownerA
      }),
    (err) => err?.extra?.code === 'LINK_DIRECTION_FORBIDDEN'
  );
});

test('PR3-2: Entity Transport enforces cavity size validation, multi-party consent, default keep_all persistence & replay nonce', async () => {
  const { db, ownerA, ownerB, parcelA, parcelB, parcelTiny, sculptureId, giantSculptureId } =
    await createTestEnv();

  // Attach 1 Trigger + 1 Link onto Neon Trophy on parcelA
  await createTriggerOrPropose(db, {
    parcelId: parcelA,
    input: {
      sculptureId,
      targetType: 'sculpture',
      triggerType: 'press_tap',
      name: 'Trophy Sparkle',
      actionType: 'notify'
    },
    user: ownerA
  });
  await createLinkOrPropose(db, {
    parcelId: parcelA,
    input: {
      sculptureId,
      entityType: 'sculpture',
      linkType: 'web',
      title: 'Trophy Lore',
      targetUrl: 'https://spray.land/lore'
    },
    user: ownerA
  });

  // Oversized object rejected when autoFit = false
  await assert.rejects(
    () =>
      proposeEntityTransport(db, {
        sculptureId: giantSculptureId,
        targetParcelId: parcelTiny,
        autoFit: false,
        user: ownerA
      }),
    (err) => err?.extra?.code === 'TRANSPORT_CAVITY_FIT_FAILED'
  );

  // Owner A proposes moving Neon Trophy -> Owner B's Land (default keep_all per User Decision A1)
  const proposed = await proposeEntityTransport(db, {
    sculptureId,
    targetParcelId: parcelB,
    user: ownerA
  });
  assert.equal(proposed.mode, 'proposed');
  assert.equal(proposed.transport.sourceConsentStatus, 'approved');
  assert.equal(proposed.transport.targetConsentStatus, 'pending');
  assert.equal(proposed.transport.featurePersistencePolicy, 'keep_all');
  assert.ok(proposed.targetProposalId);

  // Cannot execute before Owner B consents
  await assert.rejects(
    () =>
      executeTransportRequest(db, {
        transportId: proposed.transport.id,
        replayNonce: proposed.transport.replayNonce,
        user: ownerA
      }),
    (err) => err?.extra?.code === 'TRANSPORT_CONSENT_INCOMPLETE'
  );

  // Owner B accepts inbound proposal (defaults to keep_all) -> automatically executes & consumes replayNonce!
  const resp = await respondToProposal(db, {
    proposalId: proposed.targetProposalId,
    decision: 'accept',
    user: ownerB
  });
  assert.equal(resp.status, 'accepted');

  // Verify sculpture moved to parcelB AND attached Trigger & Link migrated to parcelB!
  const movedSc = await db.get('SELECT parcel_id FROM sculptures WHERE id = ?', [sculptureId]);
  assert.equal(movedSc.parcel_id, parcelB);
  const trgsB = await listTriggers(db, { parcelId: parcelB, sculptureId, user: ownerB });
  const lnksB = await listLinks(db, { parcelId: parcelB, sculptureId, user: ownerB });
  assert.equal(trgsB.triggers.length, 1);
  assert.equal(lnksB.links.length, 1);

  // Replaying the same Transport request MUST fail with TRANSPORT_NONCE_REPLAYED!
  await assert.rejects(
    () =>
      executeTransportRequest(db, {
        transportId: proposed.transport.id,
        replayNonce: proposed.transport.replayNonce,
        user: ownerB
      }),
    (err) => err?.extra?.code === 'TRANSPORT_NONCE_REPLAYED'
  );

  // Now move back to parcelA with Owner A choosing strip_all override on acceptance!
  const moveBack = await proposeEntityTransport(db, {
    sculptureId,
    targetParcelId: parcelA,
    user: ownerB
  });
  assert.equal(moveBack.mode, 'proposed');
  await respondToProposal(db, {
    proposalId: moveBack.targetProposalId,
    decision: 'accept',
    featurePersistencePolicy: 'strip_all',
    user: ownerA
  });
  const trgsAfterStrip = await listTriggers(db, { parcelId: parcelA, sculptureId, user: ownerA });
  const lnksAfterStrip = await listLinks(db, { parcelId: parcelA, sculptureId, user: ownerA });
  assert.equal(trgsAfterStrip.triggers.length, 0);
  assert.equal(lnksAfterStrip.links.length, 0);

  const hist = await listTransportRequests(db, { sculptureId });
  assert.equal(hist.total, 2);
});

test('PR3-3: Physical Object Consensus Keys enforce multi-camera anti-spoofing, GPS bounds, PII minimization & human-only cameras', async () => {
  const { db, ownerA, human2, parcelA } = await createTestEnv();

  const reg = await registerPhysicalKeyObject(db, {
    parcelId: parcelA,
    input: {
      name: 'Golden Spray Can',
      description: 'Bring the real-world gold spray can to Plaza A',
      objectCategory: 'collectible',
      referenceDHash: 'a5c39f1e2d4b6870',
      requiredCameras: 2,
      sessionWindowSec: 120,
      outcomeType: 'faucet_reward',
      outcomePayload: { rewardLabel: 'Golden Key Faucet', rewardAmountEth: 0.002 }
    },
    user: ownerA
  });
  assert.equal(reg.mode, 'created');
  const keyId = reg.keyObject.id;

  // AI Agent camera attestation must be rejected (PRD Sec 3.4 deferred)
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        user: ownerA,
        lat: 39.7388,
        lng: -121.8479,
        visualDHash: 'a5c39f1e2d4b6870',
        isAgentRequest: true
      }),
    (err) => err?.extra?.code === 'AGENT_PHYSICAL_CONSENSUS_DEFERRED'
  );

  // Far-away GPS must be rejected
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        user: ownerA,
        lat: 40.7128,
        lng: -74.006,
        visualDHash: 'a5c39f1e2d4b6870',
        cameraFingerprint: 'cam-alpha-1'
      }),
    (err) => err?.extra?.code === 'CONSENSUS_OUT_OF_BOUNDS'
  );

  // Camera #1 (Owner A) verifies on-land -> 1/2 open session
  const att1 = await submitConsensusAttestation(db, {
    keyObjectId: keyId,
    user: ownerA,
    lat: 39.73881,
    lng: -121.84791,
    visualDHash: 'a5c39f1e2d4b6870',
    orbDescriptorHash: '1122334455667788',
    cameraFingerprint: 'cam-alpha-1',
    viewAngleDeg: 45,
    cameraFrames: 5
  });
  assert.equal(att1.consensusReached, false);
  assert.equal(att1.attestationCount, 1);

  // Same observer cannot double-vote
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        sessionId: att1.session.id,
        user: ownerA,
        lat: 39.73881,
        lng: -121.84791,
        visualDHash: 'a5c39f1e2d4b6871',
        cameraFingerprint: 'cam-alpha-2',
        viewAngleDeg: 110
      }),
    (err) => err?.extra?.code === 'CONSENSUS_DUPLICATE_OBSERVER'
  );

  // Exact spoof clone from same angle & same ORB rejected
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        sessionId: att1.session.id,
        user: human2,
        lat: 39.73882,
        lng: -121.84792,
        visualDHash: 'a5c39f1e2d4b6870',
        orbDescriptorHash: '1122334455667788',
        cameraFingerprint: 'cam-buddy-2',
        viewAngleDeg: 45.5
      }),
    (err) => err?.extra?.code === 'CONSENSUS_SPOOF_REPLAY_DETECTED'
  );

  // Camera #2 (Human 2) from a distinct viewpoint with similar visual dHash reaches 2/2 consensus!
  const att2 = await submitConsensusAttestation(db, {
    keyObjectId: keyId,
    sessionId: att1.session.id,
    user: human2,
    lat: 39.73882,
    lng: -121.84792,
    visualDHash: 'a5c39f1e2d4b6871',
    orbDescriptorHash: '9988776655443322',
    cameraFingerprint: 'cam-buddy-2',
    viewAngleDeg: 170,
    cameraFrames: 6
  });
  assert.equal(att2.consensusReached, true);
  assert.equal(att2.attestationCount, 2);
  assert.equal(att2.outcome.outcomeType, 'faucet_reward');
  assert.equal(att2.outcome.faucetReward.recipientCount, 2);

  // Verify PII minimization in getConsensusStatus (no raw user_sub or raw GPS lat/lng)
  const status = await getConsensusStatus(db, { sessionId: att1.session.id });
  const rawJson = JSON.stringify(status);
  assert.ok(!rawJson.includes('user-owner-a'));
  assert.ok(!rawJson.includes('39.73881'));
  assert.equal(status.session.views.length, 2);

  const list = await listPhysicalKeyObjects(db, { parcelId: parcelA });
  assert.equal(list.keys[0].consensusCount, 1);
});

test('PR3-4: Declarative Activity Builder validates physics/hand hooks & MCP agent tools route through proposals', async () => {
  const { db, ownerA, parcelA, parcelB, sculptureId } = await createTestEnv();

  const activityDef = {
    title: 'Neon Signal & Portal Quest',
    description: 'Find the secret chat phrase and hop across linked Lands.',
    category: 'physics_blueprint',
    difficulty: 'medium',
    triggers: [
      {
        name: 'Whisper Gate',
        triggerType: 'chat_command',
        isHidden: true,
        chatCommand: '/neon',
        unlockHint: 'Say the glowing color',
        actionType: 'reveal_hidden'
      }
    ],
    links: [
      {
        title: 'Portal to Plaza B',
        linkType: 'transport',
        direction: 'bidirectional',
        targetParcelId: parcelB
      }
    ],
    transports: [
      {
        label: 'Hop to Plaza B',
        transportKind: 'viewport',
        targetParcelId: parcelB
      }
    ],
    rewards: [{ rewardType: 'badge', label: 'Neon Seeker' }],
    steps: [
      { title: 'Speak /neon in Land Chat', instruction: 'Unlocks the hidden portal' },
      { title: 'Enter the Portal', instruction: 'Teleports your viewport to Plaza B' }
    ],
    physicsMeta: { gravityEnabled: true, massKg: 2.5, restitution: 0.6, collisionMode: 'sphere' },
    handInteraction: { interactionMode: 'grab', twoHanded: false, hapticPulseMs: 25 }
  };

  // Validate standalone
  const validRes = validateActivityDefinition(activityDef);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.normalized.handInteraction.interactionMode, 'grab');
  assert.equal(validRes.normalized.handInteraction.webxrTarget, 'post-v1');
  assert.equal(validRes.stats.hasPhysicsHooks, true);

  // Create & connect MCP pairing for Owner A and invoke new PR3 MCP tools!
  const createdPairing = await createMcpPairing(db, {
    user: ownerA,
    agentName: 'QuestBot'
  });
  const pairingCode = createdPairing.pairing.code;
  await connectMcpPairing(db, {
    pairingCode,
    agentName: 'QuestBot'
  });

  // 1. MCP tools/list includes all 8 new PR3 tools (55 total)
  const listToolsRes = await handleMcpJsonRpc(db, {
    rpcBody: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    pairingCode
  });
  const names = new Set(listToolsRes.result.tools.map((t) => t.name));
  for (const expected of [
    'propose_transport',
    'execute_transport',
    'list_transports',
    'register_consensus_key',
    'get_consensus_status',
    'validate_activity',
    'create_activity',
    'list_activities'
  ]) {
    assert.ok(names.has(expected), `Expected MCP tool ${expected}`);
  }

  // 2. Agent calling create_activity MUST propose into the 'activity' queue (cannot self-publish!)
  const mcpActRes = await handleMcpJsonRpc(db, {
    rpcBody: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'create_activity',
        arguments: { parcelId: parcelA, definition: activityDef }
      }
    },
    pairingCode
  });
  const actContent = mcpActRes.result.structuredContent;
  assert.equal(actContent.mode, 'proposed');
  assert.equal(actContent.proposal.queueType, 'activity');

  // 3. Human Landholder accepts -> Activity is created AND its Triggers & Links materialize on parcelA!
  const approved = await respondToProposal(db, {
    proposalId: actContent.proposal.id,
    decision: 'accept',
    user: ownerA
  });
  assert.equal(approved.status, 'accepted');

  const acts = await listActivities(db, { parcelId: parcelA });
  assert.equal(acts.total, 1);
  assert.equal(acts.activities[0].title, 'Neon Signal & Portal Quest');
  assert.equal(acts.activities[0].definition.handInteraction.interactionMode, 'grab');

  const played = await recordActivityProgress(db, {
    activityId: acts.activities[0].id,
    completed: true
  });
  assert.equal(played.activity.playCount, 1);
  assert.equal(played.activity.completionCount, 1);

  // 4. Agent calling propose_transport ALWAYS requires human approval even for Owner A's own paired agent
  const mcpTrnRes = await handleMcpJsonRpc(db, {
    rpcBody: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'propose_transport',
        arguments: {
          transportKind: 'entity',
          sculptureId,
          targetParcelId: parcelB
        }
      }
    },
    pairingCode
  });
  assert.equal(mcpTrnRes.result.structuredContent.mode, 'proposed');
  assert.equal(mcpTrnRes.result.structuredContent.transport.sourceConsentStatus, 'pending');
  assert.equal(mcpTrnRes.result.structuredContent.transport.targetConsentStatus, 'pending');

  // Direct Landholder createActivityOrPropose works immediately
  const directAct = await createActivityOrPropose(db, {
    parcelId: parcelA,
    definition: { ...activityDef, title: 'Direct Plaza Game' },
    user: ownerA
  });
  assert.equal(directAct.mode, 'created');
});

test('PR3-5: Client UI modals (MediaLinkPreviewModal, TransportModal, ConsensusKeyModal) render cleanly', async () => {
  const outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-pr3-ui-'));
  const entry = path.join(outTmpDir, 'entry.jsx');
  fs.writeFileSync(
    entry,
    `export { default as MediaLinkPreviewModal } from '${path.join(ROOT, 'client/src/components/MediaLinkPreviewModal.jsx').replace(/\\/g, '/')}';
     export { default as TransportModal } from '${path.join(ROOT, 'client/src/components/TransportModal.jsx').replace(/\\/g, '/')}';
     export { default as ConsensusKeyModal } from '${path.join(ROOT, 'client/src/components/ConsensusKeyModal.jsx').replace(/\\/g, '/')}';`,
    'utf8'
  );

  const bundlePath = path.join(outTmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    outfile: bundlePath
  });

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://spray.land/'
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.sessionStorage = dom.window.sessionStorage;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/api/governance/lands')) {
      return new Response(JSON.stringify({ lands: [{ parcelId: 'GLAND-9Q9P1BBB', displayName: 'Plaza B' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (s.includes('/api/transport')) {
      return new Response(JSON.stringify({ transports: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (s.includes('/consensus-keys')) {
      return new Response(
        JSON.stringify({
          keys: [
            {
              id: 'pkey_demo',
              name: 'Golden Spray Can',
              description: 'Hold up the golden spray can',
              objectCategory: 'collectible',
              requiredCameras: 2,
              sessionWindowSec: 120,
              outcomeType: 'faucet_reward',
              consensusCount: 0,
              activeSession: {
                id: 'cses_demo',
                status: 'open',
                attestationCount: 1,
                requiredCameras: 2,
                remainingSec: 94,
                views: [{ id: 'v1', cameraHashShort: 'a1b2c3d4', viewAngleDeg: 42, similarityScore: 0.96 }]
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const React = (await import('react')).default;
    const { createRoot } = await import('react-dom/client');
    const { MediaLinkPreviewModal, TransportModal, ConsensusKeyModal } = await import(
      `file://${bundlePath.replace(/\\/g, '/')}`
    );

    const doc = dom.window.document;
    const rootEl = doc.getElementById('root');
    const root = createRoot(rootEl);

    // 1. MediaLinkPreviewModal — on_land_unlock locked when remote
    root.render(
      React.createElement(MediaLinkPreviewModal, {
        open: true,
        onLandPresent: false,
        link: {
          id: 'lnk_1',
          parcelId: 'GLAND-9Q9P1AAA',
          title: '1984 Polaroid Archive',
          linkType: 'old_medium',
          targetUrl: 'https://archive.example/hi-res.jpg',
          media: {
            previewUrl: 'data:image/png;base64,iVBORw0KGgo=',
            fullResPolicy: 'on_land_unlock',
            width: 320,
            height: 240
          }
        }
      })
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(doc.querySelector('[data-testid="media-link-onland-locked"]'));

    // 2. TransportModal — defaults to keep_all per User Decision A1
    root.render(
      React.createElement(TransportModal, {
        open: true,
        mode: 'entity',
        sourceParcelId: 'GLAND-9Q9P1AAA',
        sculpture: { id: 'sc-1', title: 'Neon Trophy' },
        user: { id: 'u1', name: 'Owner' }
      })
    );
    await new Promise((r) => setTimeout(r, 50));
    const checkedRadio = doc.querySelector('input[name="transport-persistence"]:checked');
    assert.equal(checkedRadio?.value, 'keep_all');

    // 3. ConsensusKeyModal — renders live 1/2 camera quorum meter & verify button
    root.render(
      React.createElement(ConsensusKeyModal, {
        open: true,
        parcelId: 'GLAND-9Q9P1AAA',
        parcelName: 'Plaza A',
        user: { id: 'u1', name: 'Owner' },
        userLocation: { lat: 39.7388, lng: -121.8479 }
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(doc.querySelector('[data-testid="consensus-key-card-pkey_demo"]'));
    assert.ok(doc.querySelector('[data-testid="consensus-attest-btn-pkey_demo"]'));
    assert.ok(doc.body.textContent.includes('1/2'));
    root.unmount();
  } finally {
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  }
});
