import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { ABUSE_BUDGETS, enforceAbuseGuard } from '../shared/abuseGuard.mjs';
import {
  buildApiCatalogLinkset,
  buildDiscoveryLinkHeader,
  buildLlmsFullTxt,
  buildPrimitivesSpecMarkdown,
  buildRobotsTxt,
  ROLE_MATRIX
} from '../shared/agentDiscovery.mjs';
import { buildLlmsTxt, buildWellKnownAgentCard } from '../shared/agentService.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import { generateAgentDiscoveryFiles } from '../scripts/generate-agent-discovery.mjs';
import {
  activateLandDao,
  createDaoProposal,
  recordTreasuryDeposit,
  voteDaoProposal
} from '../shared/daoService.mjs';
import { updateLandSettings } from '../shared/mcp/landMutations.mjs';
import { respondToProposal } from '../shared/proposalQueueService.mjs';
import {
  executeTransportRequest,
  proposeEntityTransport
} from '../shared/transportService.mjs';
import {
  getConsensusStatus,
  registerPhysicalKeyObject,
  submitConsensusAttestation
} from '../shared/consensusKeyService.mjs';
import { buildWebMcpTools } from '../client/src/utils/webMcpBridge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createInMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8'));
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
  return { sqlite, db };
}

async function seedDaoWorld(db) {
  const now = new Date().toISOString();
  const users = [];
  for (let i = 0; i < 6; i += 1) {
    const w = ethers.Wallet.createRandom();
    const u = {
      id: `sec-u-${i}`,
      email: `sec${i}@spray.land`,
      name: `SecUser ${i}`,
      username: `secuser${i}`,
      wallet_address: w.address
    };
    users.push(u);
    await db.run(
      `INSERT INTO users (id, email, name, username, picture, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, '', ?, '{}', ?, ?)`,
      [u.id, u.email, u.name, u.username, u.wallet_address, now, now]
    );
  }

  for (const [pid, gh, owner, lat, lng] of [
    ['GLAND-9Q9P1SEC', '9q9p1sec', users[0], 39.7285, -121.8375],
    ['GLAND-9Q9P1DST', '9q9p1dst', users[5], 39.7295, -121.8365]
  ]) {
    await db.run(
      `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [pid, gh, lat, lng, owner.id, owner.wallet_address, owner.wallet_address, now]
    );
    await db.run(
      `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at)
       VALUES (?, ?, ?, 16, 16, 18, ?)`,
      [pid, lat, lng, now]
    );
    await db.run(
      `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_name, steward_address, steward_type, status, claimed_at, awakened_at, updated_at)
       VALUES (?, ?, ?, ?, 'human', 'awakened', ?, ?, ?)`,
      [pid, owner.id, owner.name, owner.wallet_address, now, now, now]
    );
  }

  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name,
      contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at
    ) VALUES ('sc-sec-1', 'Vault Relic', 'Test artifact', ?, ?, ?, ?, 39.7285, -121.8375, 'GLAND-9Q9P1SEC', '9q9p1sec',
      '[{"x":0,"y":0.2,"z":0,"color":"#00f5d4"}]', 1, 90, '{}', '0x111',
      'c1', 'c2', 'c3', 'https://ipfs.io/ipfs/c1', 46630, 'Robinhood Chain Testnet',
      '0x0000000000000000000000000000000000000001', '1', '0x1', ?, 'v1', ?)`,
    [users[0].id, users[0].name, users[0].email, users[0].wallet_address, users[0].wallet_address, now]
  );
  await db.run(
    `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, mesh_stats_json, updated_at)
     VALUES ('sc-sec-1', 'GLAND-9Q9P1SEC', 0, 0, 0, 0, 1, '{"bbox":{"width":1.2,"height":1.2,"depth":1.2}}', ?)`,
    [now]
  );

  for (let i = 0; i < 5; i += 1) {
    await db.run(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, 'GLAND-9Q9P1SEC', 1, ?, ?, '{}', 'iv', 'ct', '{}', 'sig', ?)`,
      [`sec-msg-${i}`, users[i].id, `fp-${i}`, new Date(Date.now() - (5 - i) * 1000).toISOString()]
    );
  }

  return { users, parcelSrc: 'GLAND-9Q9P1SEC', parcelDst: 'GLAND-9Q9P1DST', sculptureId: 'sc-sec-1' };
}

test('PR5-SEC-1: Proposal spam & framework rate limits enforce strict 429 cooldowns', async () => {
  const { db } = createInMemoryDb();
  const spammer = { id: 'spammer-1', email: 'spam@test.local', created_at: new Date().toISOString() };

  // All 11 framework abuse budgets must exist
  for (const scope of [
    'trigger_create',
    'trigger_fire',
    'link_create',
    'proposal_create',
    'proposal_respond',
    'dao_activate',
    'dao_vote',
    'transport_propose',
    'transport_execute',
    'consensus_attest',
    'activity_create'
  ]) {
    assert.ok(ABUSE_BUDGETS[scope], `Missing ABUSE_BUDGETS.${scope}`);
  }

  // Rapid fire consensus_attest violates minSpacingSec (2s) under strict mode
  await enforceAbuseGuard(db, {
    scope: 'consensus_attest',
    user: spammer,
    strict: true,
    secret: 'test-secret'
  });
  await assert.rejects(
    () =>
      enforceAbuseGuard(db, {
        scope: 'consensus_attest',
        user: spammer,
        strict: true,
        secret: 'test-secret'
      }),
    (err) => err?.statusCode === 429
  );
});

test('PR5-SEC-2: Fake physical consensus & sybil multi-camera attacks are blocked with zero PII leaked', async () => {
  const { db } = createInMemoryDb();
  const { users, parcelSrc } = await seedDaoWorld(db);

  const reg = await registerPhysicalKeyObject(db, {
    parcelId: parcelSrc,
    input: {
      name: 'Obsidian Cube',
      referenceDHash: 'f0e1d2c3b4a59687',
      requiredCameras: 2,
      sessionWindowSec: 120,
      outcomeType: 'faucet_reward'
    },
    user: users[0]
  });
  const keyId = reg.keyObject.id;

  // 1. Agent cannot attest
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        user: users[0],
        lat: 39.7285,
        lng: -121.8375,
        visualDHash: 'f0e1d2c3b4a59687',
        isAgentRequest: true
      }),
    (err) => err?.extra?.code === 'AGENT_PHYSICAL_CONSENSUS_DEFERRED'
  );

  // 2. Mismatched visual dHash (completely different object) rejected
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        user: users[0],
        lat: 39.7285,
        lng: -121.8375,
        visualDHash: '0f1e2d3c4b5a6978',
        cameraFingerprint: 'cam-device-A'
      }),
    (err) => err?.extra?.code === 'CONSENSUS_VISUAL_MISMATCH'
  );

  // 3. Legitimate first camera attests
  const first = await submitConsensusAttestation(db, {
    keyObjectId: keyId,
    user: users[0],
    lat: 39.7285,
    lng: -121.8375,
    visualDHash: 'f0e1d2c3b4a59687',
    orbDescriptorHash: 'aaaa1111bbbb2222',
    cameraFingerprint: 'cam-device-A',
    viewAngleDeg: 30,
    attestationNonce: 'unique-nonce-001'
  });

  // 4. Sybil attack: different user account using SAME physical camera device fingerprint -> BLOCKED
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        sessionId: first.session.id,
        user: users[1],
        lat: 39.7285,
        lng: -121.8375,
        visualDHash: 'f0e1d2c3b4a59686',
        cameraFingerprint: 'cam-device-A',
        viewAngleDeg: 140
      }),
    (err) => err?.extra?.code === 'CONSENSUS_DUPLICATE_CAMERA'
  );

  // 5. Replayed attestation nonce -> BLOCKED
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        sessionId: first.session.id,
        user: users[1],
        lat: 39.7285,
        lng: -121.8375,
        visualDHash: 'f0e1d2c3b4a59686',
        cameraFingerprint: 'cam-device-B',
        viewAngleDeg: 140,
        attestationNonce: 'unique-nonce-001'
      }),
    (err) => err?.extra?.code === 'CONSENSUS_NONCE_REPLAY'
  );

  // 6. Status endpoint leaks zero raw user subs, emails, or GPS coordinates
  const status = await getConsensusStatus(db, { sessionId: first.session.id });
  const serialized = JSON.stringify(status);
  assert.ok(!serialized.includes('sec-u-0'));
  assert.ok(!serialized.includes('sec0@spray.land'));
  assert.ok(!serialized.includes('39.7285'));
});

test('PR5-SEC-3: Unauthorized Transport, rejection lock & nonce replay attacks are blocked', async () => {
  const { db } = createInMemoryDb();
  const { users, parcelDst, sculptureId } = await seedDaoWorld(db);

  // Non-owner user[2] proposes moving user[0]'s sculpture -> BOTH consents pending
  const prop = await proposeEntityTransport(db, {
    sculptureId,
    targetParcelId: parcelDst,
    user: users[2]
  });
  assert.equal(prop.mode, 'proposed');
  assert.equal(prop.transport.sourceConsentStatus, 'pending');
  assert.equal(prop.transport.targetConsentStatus, 'pending');

  // Wrong nonce rejected
  await assert.rejects(
    () =>
      executeTransportRequest(db, {
        transportId: prop.transport.id,
        replayNonce: 'tnonce_forged',
        user: users[2]
      }),
    (err) => err?.extra?.code === 'TRANSPORT_NONCE_INVALID'
  );

  // AI agent attempting to approve target proposal -> BLOCKED
  await assert.rejects(
    () =>
      respondToProposal(db, {
        proposalId: prop.targetProposalId,
        decision: 'accept',
        user: users[5],
        isAgentRequest: true
      }),
    (err) => err?.extra?.code === 'AGENT_APPROVAL_FORBIDDEN'
  );

  // Destination Landholder rejects -> Transport permanently rejected
  await respondToProposal(db, {
    proposalId: prop.targetProposalId,
    decision: 'reject',
    user: users[5]
  });
  await assert.rejects(
    () =>
      executeTransportRequest(db, {
        transportId: prop.transport.id,
        replayNonce: prop.transport.replayNonce,
        user: users[0]
      }),
    (err) => err?.extra?.code === 'TRANSPORT_REJECTED'
  );
});

test('PR5-SEC-4: Full-delegation DAO blocks original holder bypass, remote presence bypass, double votes & treasury drain', async () => {
  const { db } = createInMemoryDb();
  const { users, parcelSrc } = await seedDaoWorld(db);

  await activateLandDao(db, {
    parcelId: parcelSrc,
    preset: '3-of-5',
    requirePresenceMajorDecisions: true,
    requirePolMajorDecisions: true,
    user: users[0]
  });

  // 1. Original Landholder CANNOT bypass active DAO to directly edit settings
  await assert.rejects(
    () => updateLandSettings(db, { parcelId: parcelSrc, user: users[0], body: { frozen: true } }),
    (err) => err?.statusCode === 409 || err?.statusCode === 403
  );

  // 2. Deposit 0.1 ETH -> Attempt to spend 5.0 ETH (treasury drain) -> BLOCKED when quorum executes!
  await recordTreasuryDeposit(db, {
    parcelId: parcelSrc,
    tokenSymbol: 'ETH',
    amountWei: ethers.parseEther('0.1').toString(),
    user: users[0]
  });

  const drainProp = await createDaoProposal(db, {
    parcelId: parcelSrc,
    queueType: 'dao_treasury',
    action: 'treasury_spend',
    title: 'Drain attempt 5 ETH',
    payload: {
      recipient: users[2].wallet_address,
      amountWei: ethers.parseEther('5.0').toString(),
      tokenSymbol: 'ETH'
    },
    user: users[1],
    lat: 39.7285,
    lng: -121.8375,
    polProof: { score: 90, proofHash: '0x1234567890abcdef' }
  });

  // 3. Remote vote (no GPS) on major decision -> BLOCKED with LAND_PRESENCE_REQUIRED
  await assert.rejects(
    () => voteDaoProposal(db, { proposalId: drainProp.proposal.id, decision: 'accept', user: users[0] }),
    (err) => err?.extra?.code === 'LAND_PRESENCE_REQUIRED'
  );

  // 4. On-land GPS without Camera PoL -> BLOCKED with LAND_POL_REQUIRED
  await assert.rejects(
    () =>
      voteDaoProposal(db, {
        proposalId: drainProp.proposal.id,
        decision: 'accept',
        user: users[0],
        lat: 39.7285,
        lng: -121.8375
      }),
    (err) => err?.extra?.code === 'LAND_POL_REQUIRED'
  );

  // 5. Valid PoL votes from member 0 and 1, duplicate vote blocked, 3rd vote hits INSUFFICIENT_TREASURY_BALANCE!
  const polProof = { score: 92, proofHash: '0xabcdef1234567890' };
  await voteDaoProposal(db, {
    proposalId: drainProp.proposal.id,
    decision: 'accept',
    user: users[0],
    lat: 39.7285,
    lng: -121.8375,
    polProof
  });
  await assert.rejects(
    () =>
      voteDaoProposal(db, {
        proposalId: drainProp.proposal.id,
        decision: 'accept',
        user: users[0],
        lat: 39.7285,
        lng: -121.8375,
        polProof
      }),
    (err) => err?.extra?.code === 'DUPLICATE_DAO_VOTE'
  );
  await voteDaoProposal(db, {
    proposalId: drainProp.proposal.id,
    decision: 'accept',
    user: users[1],
    lat: 39.7285,
    lng: -121.8375,
    polProof
  });
  await assert.rejects(
    () =>
      voteDaoProposal(db, {
        proposalId: drainProp.proposal.id,
        decision: 'accept',
        user: users[2],
        lat: 39.7285,
        lng: -121.8375,
        polProof
      }),
    (err) => err?.extra?.code === 'INSUFFICIENT_TREASURY_BALANCE'
  );
});

test('PR5-SPEC-5: /primitives.md Open Spec, Discovery, CLI & WebMCP bridge achieve full 74-tool parity', async () => {
  assert.equal(MCP_TOOLS.length, 74, 'Expected 74 total MCP tools (34 baseline + 22 framework + 6 checkpoints + 4 public status + 4 starred lands + 4 activity space/demo/vault/badge)');
  assert.equal(ROLE_MATRIX.length, 4, 'Explicit 4-role matrix required');

  const primitivesMd = buildPrimitivesSpecMarkdown({
    publicOrigin: 'https://spray.land',
    apiOrigin: 'https://api.spray.land'
  });
  for (const needle of [
    'Landholder (pre-DAO)',
    'DAO Member',
    'Other Human User',
    'AI Agent (Autonomous / Paired)',
    'Swappable Interface Contract',
    'keep_all',
    'replayNonce',
    'spray-activity-v1',
    'list_activity_templates',
    'propose_transport',
    'get_consensus_status',
    'create_checkpoint_group',
    'add_checkpoints_batch',
    'Spatial Checkpoints'
  ]) {
    assert.ok(primitivesMd.includes(needle), `/primitives.md missing required section: ${needle}`);
  }

  // Verify Link header, robots.txt, llms.txt, llms-full.txt, api-catalog & agent.json include /primitives.md
  assert.ok(buildDiscoveryLinkHeader().includes('/primitives.md'));
  assert.ok(buildRobotsTxt().includes('Allow: /primitives.md'));
  assert.ok(buildLlmsTxt('https://api.spray.land').includes('/primitives.md'));
  assert.ok(buildLlmsFullTxt().includes('/primitives.md'));
  assert.ok(JSON.stringify(buildApiCatalogLinkset()).includes('/primitives.md'));
  const card = buildWellKnownAgentCard('https://api.spray.land');
  assert.equal(card.primitivesSpecUrl, 'https://spray.land/primitives.md');
  assert.equal(card.roleMatrix.length, 4);

  // Verify static discovery generator emits primitives.md
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-disc-pr5-'));
  try {
    const written = await generateAgentDiscoveryFiles({ outDir: tmpOut });
    assert.ok(written.includes('primitives.md'));
    assert.ok(fs.existsSync(path.join(tmpOut, 'primitives.md')));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }

  // Verify CLI help exposes all new framework subcommands
  const helpOut = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'graffiland.mjs'), 'help'], {
    encoding: 'utf8'
  });
  for (const sub of ['primitives', 'triggers', 'links', 'transport', 'proposals', 'dao', 'consensus', 'activities']) {
    assert.ok(helpOut.includes(sub), `CLI help missing subcommand: ${sub}`);
  }

  // Verify WebMCP bridge exposes framework tools + primitivesMd link
  const webTools = buildWebMcpTools();
  const webNames = new Set(webTools.map((t) => t.name));
  for (const name of [
    'sprayland_list_triggers_and_links',
    'sprayland_list_proposals',
    'sprayland_get_land_dao',
    'sprayland_get_consensus_status',
    'sprayland_list_activity_templates',
    'sprayland_list_activities'
  ]) {
    assert.ok(webNames.has(name), `WebMCP bridge missing tool: ${name}`);
  }
  const overview = await webTools.find((t) => t.name === 'sprayland_get_overview').execute();
  assert.ok(overview.discovery.primitivesMd.endsWith('/primitives.md'));
});
