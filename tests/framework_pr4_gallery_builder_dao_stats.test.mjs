import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { ethers } from 'ethers';
import { ACTIVITY_TEMPLATES, listActivityTemplates } from '../shared/activityTemplates.mjs';
import { validateActivityDefinition } from '../shared/activityBuilderService.mjs';
import {
  activateLandDao,
  createDaoProposal,
  getLandDao,
  recordTreasuryDeposit,
  voteDaoProposal
} from '../shared/daoService.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('PR4-1: All 7 Starter Activity Gallery templates pass spray-activity-v1 validation & cover all PRD categories', () => {
  assert.ok(ACTIVITY_TEMPLATES.length >= 7, 'Gallery must ship 7+ playable seed templates');
  const categories = new Set();
  const difficulties = new Set();

  for (const tpl of ACTIVITY_TEMPLATES) {
    const check = validateActivityDefinition(tpl);
    assert.equal(check.valid, true, `Template ${tpl.templateId} failed validation: ${check.errors.join('; ')}`);
    categories.add(tpl.category);
    difficulties.add(tpl.difficulty);
  }

  for (const requiredCat of [
    'discovery',
    'collection',
    'transport',
    'chat_unlock',
    'collaborative_build',
    'consensus_key',
    'physics_blueprint'
  ]) {
    assert.ok(categories.has(requiredCat), `Missing starter category: ${requiredCat}`);
  }
  assert.ok(difficulties.has('simple') && difficulties.has('medium') && difficulties.has('advanced'));

  const physicsTpl = listActivityTemplates({ category: 'physics_blueprint' }).templates[0];
  assert.equal(physicsTpl.handInteraction.interactionMode, 'grab');
  assert.equal(physicsTpl.handInteraction.webxrTarget, 'post-v1');
  assert.equal(physicsTpl.physicsMeta.gravityEnabled, true);

  assert.ok(MCP_TOOLS.some((t) => t.name === 'list_activity_templates'));
});

test('PR4-2: getLandDao computes memberStats participation & overviewStats for Desktop DAO Stats tables', async () => {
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

  const now = new Date().toISOString();
  const users = [];
  for (let i = 0; i < 5; i += 1) {
    const w = ethers.Wallet.createRandom();
    const u = {
      id: `dao-u-${i}`,
      email: `u${i}@spray.land`,
      name: `Member ${i + 1}`,
      username: `member${i + 1}`,
      wallet_address: w.address
    };
    users.push(u);
    await db.run(
      `INSERT INTO users (id, email, name, username, picture, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, '', ?, '{}', ?, ?)`,
      [u.id, u.email, u.name, u.username, u.wallet_address, now, now]
    );
  }

  const parcelId = 'GLAND-9Q9P1DAO';
  await db.run(
    `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
     VALUES (?, '9q9p1dao', 39.7285, -121.8375, ?, ?, ?, 1, ?)`,
    [parcelId, users[0].id, users[0].wallet_address, users[0].wallet_address, now]
  );
  await db.run(
    `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at)
     VALUES (?, 39.7285, -121.8375, 16, 16, 18, ?)`,
    [parcelId, now]
  );
  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name,
      contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at
    ) VALUES ('sc-dao-anchor', 'Anchor', 'Anchor', ?, ?, ?, ?, 39.7285, -121.8375, ?, '9q9p1dao', '[]', 1, 80, '{}', '0x1',
      'c1', 'c2', 'c3', 'https://ipfs.io/ipfs/c1', 46630, 'Robinhood Chain Testnet',
      '0x0000000000000000000000000000000000000001', '1', '0x1', ?, 'v1', ?)`,
    [users[0].id, users[0].name, users[0].email, users[0].wallet_address, parcelId, users[0].wallet_address, now]
  );

  // Seed 5 chat members so 3-of-5 DAO activates
  for (let i = 0; i < 5; i += 1) {
    await db.run(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, ?, 1, ?, ?, '{}', 'iv', 'ct', '{}', 'sig', ?)`,
      [`msg-${i}`, parcelId, users[i].id, `fp-${i}`, new Date(Date.now() - (5 - i) * 1000).toISOString()]
    );
  }

  await activateLandDao(db, { parcelId, preset: '3-of-5', user: users[0] });
  await recordTreasuryDeposit(db, {
    parcelId,
    tokenSymbol: 'ETH',
    amountWei: ethers.parseEther('0.25').toString(),
    user: users[0]
  });

  const prop = await createDaoProposal(db, {
    parcelId,
    queueType: 'dao_config',
    action: 'update_dao_config',
    title: 'Require on-land presence for chat',
    payload: { requirePresenceChat: true },
    user: users[1]
  });
  await voteDaoProposal(db, { proposalId: prop.proposal.id, decision: 'accept', user: users[0] });
  await voteDaoProposal(db, { proposalId: prop.proposal.id, decision: 'accept', user: users[1] });

  const detail = await getLandDao(db, { parcelId, user: users[0] });
  assert.equal(detail.active, true);
  assert.equal(detail.memberStats.length, 5);
  assert.equal(detail.overviewStats.totalProposals, 1);
  assert.equal(detail.overviewStats.totalVotesCast, 2);
  const m0 = detail.memberStats.find((m) => m.userSub === users[0].id);
  assert.equal(m0.votesCast, 1);
  assert.equal(m0.accepts, 1);
  assert.equal(m0.isOriginalLandholder, true);
  assert.equal(detail.treasury.balances[0].balanceDisplay, '0.25');
});

test('PR4-3: New PR4 UI components contain zero "Virtual Land" text & render Gallery, Builder, and DAO Stats cleanly', async () => {
  for (const rel of [
    'client/src/components/ActivityGalleryModal.jsx',
    'client/src/components/ActivityBuilderModal.jsx',
    'client/src/components/DaoStatsPanel.jsx'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/virtual land/i.test(src), `Forbidden "Virtual Land" wording found in ${rel}`);
    assert.ok(src.includes('InfoTip'), `Expected contextual InfoTip in ${rel}`);
  }

  const outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-pr4-ui-'));
  const entry = path.join(outTmpDir, 'entry.jsx');
  fs.writeFileSync(
    entry,
    `export { default as ActivityGalleryModal } from '${path.join(ROOT, 'client/src/components/ActivityGalleryModal.jsx').replace(/\\/g, '/')}';
     export { default as ActivityBuilderModal } from '${path.join(ROOT, 'client/src/components/ActivityBuilderModal.jsx').replace(/\\/g, '/')}';
     export { default as DaoStatsPanel } from '${path.join(ROOT, 'client/src/components/DaoStatsPanel.jsx').replace(/\\/g, '/')}';`,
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
    if (s.includes('/api/activities/templates')) {
      return new Response(JSON.stringify({ templates: ACTIVITY_TEMPLATES, total: ACTIVITY_TEMPLATES.length }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (s.includes('/api/activities')) {
      return new Response(JSON.stringify({ activities: [], total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (s.includes('/api/governance/lands')) {
      return new Response(JSON.stringify({ lands: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const React = (await import('react')).default;
    const { createRoot } = await import('react-dom/client');
    const { ActivityGalleryModal, ActivityBuilderModal, DaoStatsPanel } = await import(
      `file://${bundlePath.replace(/\\/g, '/')}`
    );

    const doc = dom.window.document;
    const root = createRoot(doc.getElementById('root'));
    const waitForSelector = async (selector, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const el = doc.querySelector(selector);
        if (el) return el;
        await new Promise((r) => setTimeout(r, 15));
      }
      return doc.querySelector(selector);
    };

    // 1. ActivityGalleryModal renders all 7 starter cards
    root.render(React.createElement(ActivityGalleryModal, { open: true, parcelId: 'GLAND-9Q9P1', user: { id: 'u1' } }));
    assert.ok(await waitForSelector('[data-testid="activity-template-card-hidden-signal-hunt"]'));
    assert.ok(await waitForSelector('[data-testid="activity-template-card-tactile-gravity-pedestal"]'));

    // 2. ActivityBuilderModal renders visual editor & handInteraction selector
    root.render(
      React.createElement(ActivityBuilderModal, {
        open: true,
        initialParcelId: 'GLAND-9Q9P1',
        initialTemplate: ACTIVITY_TEMPLATES[6],
        user: { id: 'u1' }
      })
    );
    const handSel = await waitForSelector('[data-testid="builder-hand-mode-select"]');
    assert.equal(handSel?.value, 'grab');

    // 3. DaoStatsPanel gracefully shows "Awaiting Vault Deploy" when contract address is empty
    root.render(
      React.createElement(DaoStatsPanel, {
        parcelId: 'GLAND-9Q9P1',
        user: { id: 'u1' },
        daoDetail: {
          active: true,
          dao: { preset: '3-of-5', memberCap: 5, treasuryContractAddress: '' },
          overviewStats: { totalProposals: 2, pendingProposals: 1, acceptedProposals: 1, rejectedProposals: 0, totalVotesCast: 4 },
          memberStats: [
            { id: 'm1', seatIndex: 1, displayName: 'Alice', walletAddress: '0x1111111111111111111111111111111111111111', votesCast: 2, accepts: 2, rejects: 0, presenceVerifiedVotes: 1, participationPct: 100, isOriginalLandholder: true }
          ],
          treasury: { balances: [{ tokenSymbol: 'ETH', balanceDisplay: '0.25' }], ledger: [] }
        }
      })
    );
    assert.ok(await waitForSelector('[data-testid="dao-vault-awaiting-badge"]'));
    assert.ok(await waitForSelector('[data-testid="dao-members-table"]'));
    root.unmount();
  } finally {
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  }
});
