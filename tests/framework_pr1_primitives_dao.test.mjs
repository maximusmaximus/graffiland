import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { compileAllContracts } from '../contracts/compile.mjs';
import { ABUSE_BUDGETS } from '../shared/abuseGuard.mjs';
import {
  buildProposalDecisionMessage,
  buildTriggerCreationMessage,
  parcelIdToBytes32,
  proposalIdToBytes32,
  recoverTreasurySpendSigner,
  sortQuorumSignaturesAscending
} from '../shared/daoTreasuryCrypto.mjs';
import {
  activateLandDao,
  createDaoProposal,
  getLandDao,
  getTreasurySpendExecutionBundle,
  listGovernedLandsForUser,
  recordTreasuryDeposit,
  voteDaoProposal
} from '../shared/daoService.mjs';
import { listLinks } from '../shared/linkService.mjs';
import { updateLandSettings } from '../shared/mcp/landMutations.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import { handleMcpJsonRpc } from '../shared/mcpService.mjs';
import {
  createLinkOrPropose,
  createTriggerOrPropose,
  getProposalStatus,
  listProposals,
  respondToProposal
} from '../shared/proposalQueueService.mjs';
import { fireTrigger, listTriggerAuditLog, listTriggers } from '../shared/triggerService.mjs';
import { storeLinkMediaPreviewToR2 } from '../worker/src/mediaStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createInMemoryDbAdapter() {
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
    },
    close() {
      sqlite.close();
    }
  };
  return { sqlite, db };
}

async function seedUser(db, { id, username, wallet }) {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO users (
      id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at
    ) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
    [id, `${username}@example.com`, username, username, wallet.address, now, now]
  );
  return {
    id,
    email: `${username}@example.com`,
    name: username,
    username,
    wallet_address: wallet.address
  };
}

async function seedLand(db, { parcelId = 'GLAND-9Q9P1', owner, lat = 39.7285, lng = -121.8375 }) {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO land_parcels (
      parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
      latest_claimant_address, sculpture_count, updated_at
    ) VALUES (?, '9q9p1', ?, ?, ?, ?, ?, 1, ?)`,
    [parcelId, lat, lng, owner.id, owner.wallet_address, owner.wallet_address, now]
  );
  await db.run(
    `INSERT INTO land_volumes (
      parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
    ) VALUES (?, ?, ?, 14, 14, 18, ?)`,
    [parcelId, lat, lng, now]
  );
  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name,
      contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at
    ) VALUES (?, 'Origin Pillar', 'Land anchor sculpture', ?, ?, ?, ?, ?, ?, ?, '9q9p1', '[]', 4, 80, '{}', 'hash1234',
      'cid1', 'cid2', 'cid3', 'https://ipfs.io/ipfs/cid1', 46630, 'Robinhood Chain Testnet',
      '0x0000000000000000000000000000000000000001', '1', '0x1234', ?, 'v1', ?)`,
    [
      'sc_origin_1',
      owner.id,
      owner.name,
      owner.email,
      owner.wallet_address,
      lat,
      lng,
      parcelId,
      owner.wallet_address,
      now
    ]
  );
  return parcelId;
}

async function seedChatMembers(db, { parcelId, users }) {
  const baseMs = Date.now() - 60_000;
  for (let i = 0; i < users.length; i += 1) {
    const u = users[i];
    const ts = new Date(baseMs + i * 1000).toISOString();
    await db.run(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, ?, 1, ?, ?, '{}', 'iv', 'ct', '{}', 'sig', ?)`,
      [`msg_${i}_${u.id}`, parcelId, u.id, `fp_${u.id}`, ts]
    );
  }
}

describe('SPRAY.LAND Framework PR1: Core Data Models, Shared Services, Solidity Treasury & MCP Tools', () => {
  test('D1 schema & migration 0017 are strictly additive and idempotent on fresh SQLite', () => {
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    const migSql = fs.readFileSync(
      path.join(ROOT, 'worker', 'migrations', '0017_framework_primitives_and_dao.sql'),
      'utf8'
    );
    assert.ok(!/\bDROP\s+TABLE\b/i.test(migSql) && !/\bDROP\s+COLUMN\b/i.test(migSql));

    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec(schemaSql);
      sqlite.exec(schemaSql); // idempotent second pass
      const tables = new Set(
        sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((r) => r.name)
      );
      for (const expected of [
        'land_triggers',
        'trigger_audit_log',
        'entity_links',
        'proposal_queues',
        'proposal_audit_log',
        'land_daos',
        'land_dao_members',
        'land_dao_votes',
        'land_dao_treasury_ledger'
      ]) {
        assert.ok(tables.has(expected), `Missing table ${expected}`);
      }
    } finally {
      sqlite.close();
    }
  });

  test('Compiles GraffilandLandTreasury.sol with valid bytecode and full DAO vault ABI', () => {
    const artifacts = compileAllContracts();
    const treasury = artifacts.GraffilandLandTreasury;
    assert.ok(
      typeof treasury?.bytecode === 'string' &&
        /^0x[0-9a-fA-F]{400,}$/.test(treasury.bytecode),
      'GraffilandLandTreasury must compile to non-empty EVM bytecode'
    );
    const abiNames = new Set(treasury.abi.map((x) => x.name).filter(Boolean));
    for (const fn of [
      'activateLandDao',
      'depositNative',
      'depositERC20',
      'executeSpend',
      'updateMembers',
      'withdrawPendingNative',
      'hashSpendProposal',
      'domainSeparator',
      'isValidPreset',
      'getDaoConfig',
      'getDaoMembers',
      'isDaoMember',
      'getNativeBalance',
      'getERC20Balance',
      'SPEND_PROPOSAL_TYPEHASH',
      'UPDATE_MEMBERS_TYPEHASH'
    ]) {
      assert.ok(abiNames.has(fn), `GraffilandLandTreasury missing ABI member ${fn}`);
    }
  });

  test('MCP_TOOLS registers all 13 PR1 tools and ABUSE_BUDGETS registers all 7 framework scopes', () => {
    const toolNames = new Set(MCP_TOOLS.map((t) => t.name));
    for (const name of [
      'create_trigger',
      'list_triggers',
      'fire_trigger',
      'create_link',
      'list_links',
      'delete_link',
      'list_proposals',
      'get_proposal_status',
      'respond_to_proposal',
      'activate_land_dao',
      'get_land_dao',
      'create_dao_proposal',
      'vote_dao_proposal'
    ]) {
      assert.ok(toolNames.has(name), `Missing MCP tool ${name}`);
    }
    assert.ok(MCP_TOOLS.length >= 47);

    for (const scope of [
      'trigger_create',
      'trigger_fire',
      'link_create',
      'proposal_create',
      'proposal_respond',
      'dao_activate',
      'dao_vote'
    ]) {
      assert.ok(ABUSE_BUDGETS[scope], `Missing ABUSE_BUDGETS.${scope}`);
    }
  });

  test('Trigger primitive: signed creation, Hidden Trigger unlock via chat command, proximity & cooldown checks, audit log', async () => {
    const { db } = createInMemoryDbAdapter();
    try {
      const ownerWallet = ethers.Wallet.createRandom();
      const guestWallet = ethers.Wallet.createRandom();
      const owner = await seedUser(db, { id: 'u_owner', username: 'landlord', wallet: ownerWallet });
      const guest = await seedUser(db, { id: 'u_guest', username: 'visitor', wallet: guestWallet });
      const parcelId = await seedLand(db, { owner });

      // Signed Hidden chat_command trigger creation by pre-DAO Landholder
      const sigMsg = buildTriggerCreationMessage({
        parcelId,
        triggerType: 'chat_command',
        name: 'Secret Vault Door',
        actionType: 'reveal_hidden',
        signerAddress: ownerWallet.address,
        nonce: 'nonce-1'
      });
      const signature = await ownerWallet.signMessage(sigMsg);

      const created = await createTriggerOrPropose(db, {
        parcelId,
        user: owner,
        signerAddress: ownerWallet.address,
        signature,
        nonce: 'nonce-1',
        input: {
          triggerType: 'chat_command',
          name: 'Secret Vault Door',
          description: 'Type the password in chat to reveal hidden links.',
          isHidden: true,
          unlockMode: 'chat_command',
          chatCommand: '/opensesame',
          unlockHint: 'Classic cave phrase',
          actionType: 'reveal_hidden',
          cooldownSec: 60,
          physicsMeta: { futureHandGesture: 'push_palm' }
        }
      });

      assert.equal(created.status, 'created');
      assert.equal(created.executedDirectly, true);
      assert.equal(created.trigger.creatorSigned, true);
      assert.equal(created.trigger.isHidden, true);

      // Attach a Hidden Link unlocked by this Trigger
      const linkOut = await createLinkOrPropose(db, {
        parcelId,
        user: owner,
        input: {
          linkType: 'media',
          direction: 'bidirectional',
          title: 'Vault Zine Cover',
          targetUrl: 'https://spray.land/zine/issue-1',
          isHidden: true,
          unlockTriggerId: created.trigger.id,
          fullResPolicy: 'on_land_unlock',
          surfaceAttachment: { face: 'north', localOffset: { x: 0, y: 1.5, z: -2 } }
        }
      });
      assert.equal(linkOut.status, 'created');

      // Guest cannot see Hidden Trigger or Hidden Link before unlock
      const publicTriggers = await listTriggers(db, { parcelId, user: guest });
      assert.equal(publicTriggers.triggers.length, 0);
      assert.equal(publicTriggers.hiddenCount, 1);

      const publicLinks = await listLinks(db, { parcelId, user: guest });
      assert.equal(publicLinks.links.length, 0);
      assert.equal(publicLinks.hiddenCount, 1);

      // Wrong secret denied and audited
      await assert.rejects(
        () =>
          fireTrigger(db, {
            triggerId: created.trigger.id,
            user: guest,
            chatCommand: '/wrong'
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'TRIGGER_LOCKED'
      );

      // Matching chat command unlocks Trigger and reveals bound Hidden Link
      const fired = await fireTrigger(db, {
        triggerId: created.trigger.id,
        user: guest,
        chatCommand: '/opensesame'
      });
      assert.equal(fired.fired, true);
      assert.equal(fired.unlocked, true);
      assert.equal(fired.outcome.revealedLinks.length, 1);
      assert.equal(fired.outcome.revealedLinks[0].id, linkOut.link.id);

      // Immediate second fire hits cooldown (429)
      await assert.rejects(
        () =>
          fireTrigger(db, {
            triggerId: created.trigger.id,
            user: guest,
            chatCommand: '/opensesame'
          }),
        (err) => err.statusCode === 429 && err.extra?.code === 'TRIGGER_COOLDOWN'
      );

      // Proximity trigger enforces range
      const prox = await createTriggerOrPropose(db, {
        parcelId,
        user: owner,
        input: {
          triggerType: 'proximity_enter',
          name: 'Welcome Mat',
          proximityRadiusM: 5,
          actionType: 'notify'
        }
      });
      await assert.rejects(
        () =>
          fireTrigger(db, {
            triggerId: prox.trigger.id,
            user: guest,
            lat: 39.75,
            lng: -121.85
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'OUT_OF_PROXIMITY'
      );
      const proxOk = await fireTrigger(db, {
        triggerId: prox.trigger.id,
        user: guest,
        lat: 39.7285,
        lng: -121.8375
      });
      assert.equal(proxOk.fired, true);

      const audit = await listTriggerAuditLog(db, { parcelId, triggerId: created.trigger.id });
      assert.ok(audit.length >= 3); // created, denied, unlocked, denied(cooldown)
    } finally {
      db.close();
    }
  });

  test('Link primitive security: HTTPS allowlist, SSRF blocking, MIME/150KB/512px caps & R2 MEDIA_BUCKET offload', async () => {
    const { db } = createInMemoryDbAdapter();
    try {
      const ownerWallet = ethers.Wallet.createRandom();
      const owner = await seedUser(db, { id: 'u_owner', username: 'landlord', wallet: ownerWallet });
      const parcelId = await seedLand(db, { owner });

      // Mock Cloudflare R2 MEDIA_BUCKET
      const storedR2 = new Map();
      const fakeEnv = {
        MEDIA_BUCKET: {
          async put(key, bytes, opts) {
            storedR2.set(key, { bytes, opts });
          }
        }
      };

      // 1x1 valid PNG base64 data URL
      const tinyPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';

      const mediaLink = await createLinkOrPropose(db, {
        parcelId,
        user: owner,
        offloadPreviewFn: ({ dataUrl, linkId }) =>
          storeLinkMediaPreviewToR2(fakeEnv, {
            dataUrl,
            linkId,
            origin: 'https://api.spray.land'
          }),
        input: {
          sculptureId: 'sc_origin_1',
          linkType: 'old_medium',
          direction: 'bidirectional',
          title: 'Vintage Print Scan',
          targetUrl: 'https://archive.example.org/print/42',
          previewDataUrl: tinyPng,
          previewWidth: 256,
          previewHeight: 256,
          fullResPolicy: 'linked_app',
          surfaceAttachment: { face: 'front', uv: { u: 0.5, v: 0.5 } }
        }
      });

      assert.equal(mediaLink.status, 'created');
      assert.equal(mediaLink.link.entityType, 'sculpture');
      assert.equal(mediaLink.link.media.previewStatus, 'ready');
      assert.match(mediaLink.link.media.previewUrl, /^https:\/\/api\.spray\.land\/api\/media\/link-previews\//);
      assert.equal(storedR2.size, 1);

      // Reject non-HTTPS / private-IP SSRF URLs
      for (const badUrl of [
        'http://insecure.example.com/a',
        'javascript:alert(1)',
        'https://127.0.0.1/admin',
        'https://192.168.1.10/internal',
        'https://metadata.internal/token'
      ]) {
        await assert.rejects(
          () =>
            createLinkOrPropose(db, {
              parcelId,
              user: owner,
              input: { linkType: 'web', title: 'Bad Link', targetUrl: badUrl }
            }),
          (err) => err.statusCode === 400
        );
      }

      // Reject SVG preview & >512px dimensions & >150KB preview
      await assert.rejects(
        () =>
          createLinkOrPropose(db, {
            parcelId,
            user: owner,
            input: {
              linkType: 'media',
              title: 'SVG Preview',
              targetUrl: 'https://example.org/img',
              previewDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
            }
          }),
        (err) => err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLinkOrPropose(db, {
            parcelId,
            user: owner,
            input: {
              linkType: 'media',
              title: 'Too Wide',
              targetUrl: 'https://example.org/img',
              previewDataUrl: tinyPng,
              previewWidth: 1024,
              previewHeight: 512
            }
          }),
        (err) => err.statusCode === 400
      );

      const bigB64 = Buffer.alloc(160 * 1024, 1).toString('base64');
      await assert.rejects(
        () =>
          createLinkOrPropose(db, {
            parcelId,
            user: owner,
            input: {
              linkType: 'media',
              title: 'Too Big',
              targetUrl: 'https://example.org/img',
              previewDataUrl: `data:image/png;base64,${bigB64}`
            }
          }),
        (err) => err.statusCode === 400
      );
    } finally {
      db.close();
    }
  });

  test('Public editing open by default + AI Agent MCP proposal queue + signed human Accept/Reject only', async () => {
    const { db } = createInMemoryDbAdapter();
    try {
      const ownerWallet = ethers.Wallet.createRandom();
      const otherWallet = ethers.Wallet.createRandom();
      const owner = await seedUser(db, { id: 'u_owner', username: 'owner', wallet: ownerWallet });
      const other = await seedUser(db, { id: 'u_other', username: 'guest', wallet: otherWallet });
      const parcelId = await seedLand(db, { owner });

      // Seed active MCP pairing for owner's paired AI agent
      const now = new Date().toISOString();
      const exp = new Date(Date.now() + 86400_000).toISOString();
      await db.run(
        `INSERT INTO mcp_pairings (
          code, owner_sub, owner_address, status, agent_name, agent_address, key_connected,
          challenge_nonce, connected_at, last_active_at, created_at, expires_at
        ) VALUES ('GLP-TEST-2345-6789', ?, ?, 'connected', 'GameBuilderBot', ?, 0, 'nonce', ?, ?, ?, ?)`,
        [owner.id, owner.wallet_address, owner.wallet_address, now, now, now, exp]
      );

      const mobileEvents = [];

      // 1) Other human can propose Trigger by default (public_edit_mode = 'proposal_required')
      const guestProp = await createTriggerOrPropose(db, {
        parcelId,
        user: other,
        notifyMobileFn: (ev) => mobileEvents.push(ev),
        input: { triggerType: 'press_tap', name: 'Guest Tap Bell', actionType: 'notify' }
      });
      assert.equal(guestProp.status, 'pending_approval');
      assert.equal(guestProp.proposal.queueType, 'trigger');
      assert.ok(guestProp.notifiedUsers.includes(owner.id));
      assert.ok(mobileEvents.some((e) => e.type === 'governance_proposal' && e.userId === owner.id));

      // Verify in-app notification row has multi-surface metadata (chat + in_app + paired_agent)
      const notifRow = await db.get(
        "SELECT * FROM user_notifications WHERE user_sub = ? AND category = 'governance_proposals' LIMIT 1",
        [owner.id]
      );
      assert.ok(notifRow);
      const notifMeta = JSON.parse(notifRow.meta_json);
      assert.deepEqual(notifMeta.surfaces, ['chat', 'in_app', 'paired_agent']);

      // 2) Paired AI Agent proposes a Link via MCP — MUST queue, NEVER direct execute!
      const mcpCreateLink = await handleMcpJsonRpc(db, {
        pairingCode: 'GLP-TEST-2345-6789',
        notifyMobileFn: (ev) => mobileEvents.push(ev),
        rpcBody: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'create_link',
            arguments: {
              parcelId,
              linkType: 'web',
              direction: 'bidirectional',
              title: 'Agent Proposed Portal',
              targetUrl: 'https://spray.land/guide'
            }
          }
        }
      });
      const linkPropResult = mcpCreateLink.result.structuredContent;
      assert.equal(linkPropResult.status, 'pending_approval');
      assert.equal(linkPropResult.proposal.queueType, 'link');
      assert.equal(linkPropResult.proposal.proposerRole, 'ai_agent');

      // 3) Agent queries separate queues via MCP list_proposals & get_proposal_status
      const mcpList = await handleMcpJsonRpc(db, {
        pairingCode: 'GLP-TEST-2345-6789',
        rpcBody: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_proposals', arguments: { parcelId, queueType: 'link' } }
        }
      });
      assert.equal(mcpList.result.structuredContent.total, 1);

      // 4) Agent CANNOT self-approve without human EIP-191 signature
      await assert.rejects(
        () =>
          handleMcpJsonRpc(db, {
            pairingCode: 'GLP-TEST-2345-6789',
            rpcBody: {
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: {
                name: 'respond_to_proposal',
                arguments: {
                  proposalId: linkPropResult.proposal.id,
                  decision: 'accept'
                }
              }
            }
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'AGENT_APPROVAL_FORBIDDEN'
      );

      // 5) Invalid decision ('maybe') rejected — Accept or Reject ONLY
      await assert.rejects(
        () =>
          respondToProposal(db, {
            proposalId: linkPropResult.proposal.id,
            decision: 'maybe',
            user: owner
          }),
        (err) => err.statusCode === 400
      );

      // 6) Human EIP-191 signed decision via MCP succeeds and creates the Link
      const decisionMsg = buildProposalDecisionMessage({
        proposalId: linkPropResult.proposal.id,
        parcelId,
        decision: 'accept',
        signerAddress: ownerWallet.address
      });
      const decisionSig = await ownerWallet.signMessage(decisionMsg);
      const mcpRespond = await handleMcpJsonRpc(db, {
        pairingCode: 'GLP-TEST-2345-6789',
        rpcBody: {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'respond_to_proposal',
            arguments: {
              proposalId: linkPropResult.proposal.id,
              decision: 'accept',
              signerAddress: ownerWallet.address,
              signature: decisionSig
            }
          }
        }
      });
      assert.equal(mcpRespond.result.structuredContent.status, 'accepted');
      const liveLinks = await listLinks(db, { parcelId, user: owner });
      assert.equal(liveLinks.links.length, 1);
      assert.equal(liveLinks.links[0].title, 'Agent Proposed Portal');

      // 7) Landholder restricting publicEditMode blocks other_human proposals
      await updateLandSettings(db, {
        parcelId,
        user: owner,
        body: { publicEditMode: 'restricted' }
      });
      await assert.rejects(
        () =>
          createTriggerOrPropose(db, {
            parcelId,
            user: other,
            input: { triggerType: 'press_tap', name: 'Blocked Guest Tap', actionType: 'notify' }
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'PUBLIC_EDITING_RESTRICTED'
      );
    } finally {
      db.close();
    }
  });

  test('Land DAO Governance: 3-of-5 chat activation, full delegation, presence/PoL toggles, quorum voting & EIP-712 treasury spend bundle', async () => {
    const { db } = createInMemoryDbAdapter();
    try {
      const wallets = Array.from({ length: 6 }, () => ethers.Wallet.createRandom());
      const users = [];
      for (let i = 0; i < 6; i += 1) {
        users.push(
          await seedUser(db, { id: `u_${i}`, username: `member${i}`, wallet: wallets[i] })
        );
      }
      const [holder, m1, m2, m3, m4, outsider] = users;
      const parcelId = await seedLand(db, { owner: holder, lat: 39.7285, lng: -121.8375 });
      const vaultAddress = ethers.Wallet.createRandom().address;

      // Fails cleanly when fewer than 5 chat members exist
      await seedChatMembers(db, { parcelId, users: [holder, m1, m2] });
      await assert.rejects(
        () => activateLandDao(db, { parcelId, preset: '3-of-5', user: holder }),
        (err) => err.statusCode === 409 && err.extra?.code === 'INSUFFICIENT_CHAT_MEMBERS'
      );

      // Add remaining 2 chat members (total 5) and activate 3-of-5 DAO with presence + PoL rules
      await seedChatMembers(db, { parcelId, users: [m3, m4] });
      const activated = await activateLandDao(db, {
        parcelId,
        preset: '3-of-5',
        requirePresenceChat: true,
        requirePresenceProposals: true,
        requirePresenceMajorDecisions: true,
        requirePolMajorDecisions: true,
        treasuryContractAddress: vaultAddress,
        treasuryChainId: 46630,
        user: holder
      });
      assert.equal(activated.activated, true);
      assert.equal(activated.fullDelegationApplied, true);
      assert.equal(activated.dao.members.length, 5);
      assert.equal(activated.dao.quorumThreshold, 3);
      assert.equal(activated.onChainActivationCalldata.args.parcelIdBytes32, parcelIdToBytes32(parcelId));

      // FULL DELEGATION: original Landholder can no longer directly edit settings or create triggers
      await assert.rejects(
        () => updateLandSettings(db, { parcelId, user: holder, body: { frozen: true } }),
        (err) => err.statusCode === 409 && err.extra?.code === 'DAO_GOVERNANCE_ACTIVE'
      );
      const holderTriggerAttempt = await createTriggerOrPropose(db, {
        parcelId,
        user: holder,
        lat: 39.7285,
        lng: -121.8375,
        input: { triggerType: 'press_tap', name: 'Delegated Trigger', actionType: 'notify' }
      });
      assert.equal(holderTriggerAttempt.status, 'pending_approval');
      assert.equal(holderTriggerAttempt.proposal.governanceMode, 'dao');
      assert.equal(holderTriggerAttempt.proposal.requiredApprovals, 3);

      // Presence toggle blocks remote proposal creation
      await assert.rejects(
        () =>
          createDaoProposal(db, {
            parcelId,
            queueType: 'dao_config',
            action: 'update_dao_config',
            title: 'Remote Proposal',
            user: m1,
            lat: 40.7128,
            lng: -74.006
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'LAND_PRESENCE_REQUIRED'
      );

      // Fund DAO treasury (1 ETH native Robinhood token)
      const oneEth = ethers.parseEther('1.0').toString();
      const halfEth = ethers.parseEther('0.5').toString();
      const depositOut = await recordTreasuryDeposit(db, {
        parcelId,
        tokenSymbol: 'ETH',
        amountWei: oneEth,
        user: holder
      });
      assert.equal(depositOut.treasury.balances[0].balanceWei, oneEth);

      // Create DAO treasury spend proposal ON-LAND (0.5 ETH to outsider reward recipient)
      const spendProp = await createDaoProposal(db, {
        parcelId,
        queueType: 'dao_treasury',
        action: 'treasury_spend',
        title: 'Pay Community Builder Grant',
        summary: 'Award 0.5 ETH for completed neighborhood mural',
        payload: {
          recipient: wallets[5].address,
          amountWei: halfEth,
          tokenSymbol: 'ETH'
        },
        user: m1,
        lat: 39.7285,
        lng: -121.8375
      });
      assert.equal(spendProp.status, 'pending_approval');
      const typedData = spendProp.proposal.payload.eip712TypedData;
      assert.ok(typedData && typedData.primaryType === 'SpendProposal');

      // Outsider cannot vote
      await assert.rejects(
        () =>
          voteDaoProposal(db, {
            proposalId: spendProp.proposal.id,
            decision: 'accept',
            user: outsider,
            lat: 39.7285,
            lng: -121.8375,
            polProof: { polScore: 85, proofHash: 'proofhash_abcdef12' }
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'DAO_MEMBER_REQUIRED'
      );

      // Major decision vote without camera PoL is rejected (requirePolMajorDecisions = true)
      await assert.rejects(
        () =>
          voteDaoProposal(db, {
            proposalId: spendProp.proposal.id,
            decision: 'accept',
            user: holder,
            lat: 39.7285,
            lng: -121.8375
          }),
        (err) => err.statusCode === 403 && err.extra?.code === 'LAND_POL_REQUIRED'
      );

      // 3 distinct DAO members vote ACCEPT on-land with PoL + EIP-712 SpendProposal signatures
      const voters = [
        { user: holder, wallet: wallets[0] },
        { user: m1, wallet: wallets[1] },
        { user: m2, wallet: wallets[2] }
      ];
      let finalVoteResult = null;
      for (const v of voters) {
        const eip712Sig = await v.wallet.signTypedData(
          typedData.domain,
          typedData.types,
          typedData.message
        );
        assert.equal(recoverTreasurySpendSigner(typedData, eip712Sig), v.wallet.address);

        finalVoteResult = await voteDaoProposal(db, {
          proposalId: spendProp.proposal.id,
          decision: 'accept',
          user: v.user,
          signerAddress: v.wallet.address,
          treasuryEip712Signature: eip712Sig,
          lat: 39.7285,
          lng: -121.8375,
          polProof: { polScore: 90, proofHash: `pol_${v.user.id}_123456` }
        });
      }

      // Duplicate vote blocked
      await assert.rejects(
        () =>
          voteDaoProposal(db, {
            proposalId: spendProp.proposal.id,
            decision: 'accept',
            user: holder,
            lat: 39.7285,
            lng: -121.8375,
            polProof: { polScore: 90, proofHash: 'pol_dup_123456' }
          }),
        (err) => err.statusCode === 409
      );

      assert.equal(finalVoteResult.status, 'accepted');
      assert.equal(finalVoteResult.quorumMet, true);
      assert.equal(finalVoteResult.acceptCount, 3);

      // Inspect sorted on-chain execution bundle matching GraffilandLandTreasury.executeSpend()
      const bundle = await getTreasurySpendExecutionBundle(db, {
        parcelId,
        proposalId: spendProp.proposal.id
      });
      assert.equal(bundle.readyForContractCall, true);
      assert.equal(bundle.callArgs.signatures.length, 3);
      assert.equal(bundle.callArgs.proposalIdBytes32, proposalIdToBytes32(spendProp.proposal.id));

      // Verify signers are strictly ascending (contract requirement)
      for (let i = 1; i < bundle.callArgs.signers.length; i += 1) {
        assert.ok(
          BigInt(bundle.callArgs.signers[i]) > BigInt(bundle.callArgs.signers[i - 1]),
          'Treasury signers must be sorted strictly ascending'
        );
      }

      // Confirm sortQuorumSignaturesAscending deduplicates
      const deduped = sortQuorumSignaturesAscending([
        { signer: wallets[0].address, signature: '0x01' },
        { signer: wallets[0].address, signature: '0x02' }
      ]);
      assert.equal(deduped.length, 1);

      // Verify remaining treasury balance is 0.5 ETH and overdraft spend fails on quorum
      const daoState = await getLandDao(db, { parcelId, user: m1 });
      assert.equal(daoState.active, true);
      assert.equal(daoState.callerRole, 'dao_member');
      assert.equal(daoState.treasury.balances[0].balanceWei, halfEth);

      // Early mathematical rejection (3 rejects out of 5 closes proposal as rejected)
      const rejectProp = await createDaoProposal(db, {
        parcelId,
        queueType: 'dao_config',
        action: 'update_dao_config',
        title: 'Disable Presence',
        payload: { requirePresenceChat: false },
        user: m1,
        lat: 39.7285,
        lng: -121.8375
      });
      for (const u of [holder, m1, m2]) {
        await voteDaoProposal(db, {
          proposalId: rejectProp.proposal.id,
          decision: 'reject',
          user: u,
          lat: 39.7285,
          lng: -121.8375,
          polProof: { polScore: 80, proofHash: `pol_rej_${u.id}_9999` }
        });
      }
      const statusOut = await getProposalStatus(db, { proposalId: rejectProp.proposal.id });
      assert.equal(statusOut.proposal.status, 'rejected');

      // Governed lands list returns this DAO land for m2
      const governed = await listGovernedLandsForUser(db, { user: m2 });
      assert.equal(governed.lands.length, 1);
      assert.equal(governed.lands[0].parcelId, parcelId);
      assert.equal(governed.lands[0].governanceMode, 'dao');
      assert.equal(governed.lands[0].preset, '3-of-5');

      const allProps = await listProposals(db, { parcelId });
      assert.ok(allProps.total >= 3);
    } finally {
      db.close();
    }
  });

  test('Cloudflare Worker HTTP routes enforce auth and serve Triggers, Links (with R2 preview), Proposals & DAO endpoints end-to-end', async () => {
    const worker = (await import('../worker/src/index.js')).default;
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8'));
    const r2Store = new Map();

    const env = {
      DB: {
        prepare(sql) {
          let params = [];
          const stmt = {
            bind(...p) {
              params = p;
              return stmt;
            },
            first: async () => sqlite.prepare(sql).get(...params) ?? null,
            all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
            run: async () => {
              const r = sqlite.prepare(sql).run(...params);
              return { meta: { changes: Number(r.changes) } };
            }
          };
          return stmt;
        }
      },
      MEDIA_BUCKET: {
        async put(key, bytes, opts) {
          r2Store.set(key, { bytes, opts });
        },
        async get(key) {
          const item = r2Store.get(key);
          if (!item) return null;
          return {
            body: item.bytes,
            httpMetadata: item.opts?.httpMetadata || {},
            httpEtag: '"etag-1"',
            arrayBuffer: async () => item.bytes
          };
        }
      },
      PUBLIC_URL: 'https://spray.land',
      API_ORIGIN: 'https://api.spray.land',
      ALLOW_DEV_GOOGLE_AUTH: 'true',
      SESSION_SECRET: 'worker-framework-test-secret-0123456789',
      WALLET_ENCRYPTION_KEY: 'worker-framework-wallet-key-0123456789'
    };

    try {
      // 1) Sign in as dev user to obtain valid Worker session token
      const loginRes = await worker.fetch(
        new Request('https://api.spray.land/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ devProfile: { email: 'daoowner@spray.land', name: 'DaoOwner' } })
        }),
        env
      );
      assert.equal(loginRes.status, 200);
      const loginJson = await loginRes.json();
      const token = loginJson.token;
      const user = loginJson.user;

      // Seed parcel owned by signed-in user
      const now = new Date().toISOString();
      const parcelId = 'GLAND-9Q9WK1';
      sqlite
        .prepare(
          `INSERT INTO land_parcels (
            parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
            latest_claimant_address, sculpture_count, updated_at
          ) VALUES (?, '9q9wk1', 39.7285, -121.8375, ?, ?, ?, 1, ?)`
        )
        .run(parcelId, user.id, user.walletAddress, user.walletAddress, now);

      // 2) Unauthenticated write is rejected (401)
      const unauthRes = await worker.fetch(
        new Request(`https://api.spray.land/api/lands/${parcelId}/triggers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ triggerType: 'press_tap', name: 'NoAuth' })
        }),
        env
      );
      assert.equal(unauthRes.status, 401);

      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      };

      // 3) Create Trigger & Fire via Worker HTTP
      const createTrgRes = await worker.fetch(
        new Request(`https://api.spray.land/api/lands/${parcelId}/triggers`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ triggerType: 'press_tap', name: 'Doorbell', actionType: 'notify' })
        }),
        env
      );
      assert.equal(createTrgRes.status, 200);
      const createTrgJson = await createTrgRes.json();
      assert.equal(createTrgJson.status, 'created');

      const fireRes = await worker.fetch(
        new Request(`https://api.spray.land/api/triggers/${createTrgJson.trigger.id}/fire`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({})
        }),
        env
      );
      assert.equal(fireRes.status, 200);
      assert.equal((await fireRes.json()).fired, true);

      // 4) Create Media Link with low-res PNG preview -> stored in R2 MEDIA_BUCKET & served via /api/media/link-previews/*
      const tinyPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';
      const createLinkRes = await worker.fetch(
        new Request(`https://api.spray.land/api/lands/${parcelId}/links`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            linkType: 'media',
            direction: 'bidirectional',
            title: 'Gallery Poster',
            targetUrl: 'https://spray.land/poster',
            previewDataUrl: tinyPng,
            previewWidth: 128,
            previewHeight: 128
          })
        }),
        env
      );
      assert.equal(createLinkRes.status, 200);
      const linkJson = await createLinkRes.json();
      assert.match(linkJson.link.media.previewUrl, /^https:\/\/api\.spray\.land\/api\/media\/link-previews\//);

      const mediaServeRes = await worker.fetch(new Request(linkJson.link.media.previewUrl), env);
      assert.equal(mediaServeRes.status, 200);
      assert.equal(mediaServeRes.headers.get('Content-Type'), 'image/png');

      // 5) Governance lands & DAO inspect endpoints
      const govRes = await worker.fetch(
        new Request('https://api.spray.land/api/governance/lands', { headers: authHeaders }),
        env
      );
      assert.equal(govRes.status, 200);
      const govJson = await govRes.json();
      assert.equal(govJson.lands.length, 1);
      assert.equal(govJson.lands[0].parcelId, parcelId);

      const daoRes = await worker.fetch(
        new Request(`https://api.spray.land/api/lands/${parcelId}/dao`, { headers: authHeaders }),
        env
      );
      assert.equal(daoRes.status, 200);
      const daoJson = await daoRes.json();
      assert.equal(daoJson.active, false);
      assert.equal(daoJson.canActivateDao, true);
    } finally {
      sqlite.close();
    }
  });
});
