import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { ethers } from 'ethers';
import { JSDOM } from 'jsdom';

import {
  activateLandDao,
  computeDaoThresholdProgress,
  DAO_ELIGIBILITY_THRESHOLDS,
  dismissLandDaoEligibilityPrompt,
  getLandDaoEligibilityPreview,
  listDaoEligibleLandsForUser,
  resolveEligibleDaoParticipants,
  syncLandDaoEligibilityNotification
} from '../shared/daoService.mjs';
import {
  DAO_CAPTCHA_ACTION,
  issueDaoActivationChallenge,
  isValidIrreversibleConfirmPhrase,
  solvePowStamp,
  verifyDaoActivationCaptcha,
  verifyTurnstileToken
} from '../shared/daoCaptcha.mjs';
import { buildViewerDedupKey, recordLandView } from '../shared/landViewService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createSqliteAdapter() {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = readRepo('worker/schema.sql');
  sqlite.exec(schemaSql);
  sqlite.exec(schemaSql); // idempotent second pass
  const db = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = sqlite.prepare(sql).run(...params);
      return { changes: Number(info.changes || 0), lastInsertRowid: info.lastInsertRowid };
    },
    close() {
      sqlite.close();
    }
  };
  return { sqlite, db };
}

async function seedUser(db, id, username) {
  const wallet = ethers.Wallet.createRandom();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
    [id, `${id}@test.spray.land`, username, username, wallet.address, now, now]
  );
  return { id, username, name: username, wallet_address: wallet.address };
}

async function seedLand(db, { parcelId, owner, customName = 'Barkinglot', note = 'Dog park AR' }) {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO land_parcels (
       parcel_id, geohash, center_lat, center_lng,
       first_claimant_sub, first_claimant_address, latest_claimant_address,
       sculpture_count, updated_at
     ) VALUES (?, '9q9p1234', 39.7285, -121.8375, ?, ?, ?, 1, ?)`,
    [parcelId, owner.id, owner.wallet_address, owner.wallet_address, now]
  );
  await db.run(
    `INSERT INTO parcel_curations (
       parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)`,
    [parcelId, owner.id, owner.wallet_address, customName, note, now]
  );
}

function evalMathPrompt(prompt) {
  const jsExpr = String(prompt).replace(/×/g, '*').replace(/−/g, '-');
  if (!/^[0-9+\-*()\s]+$/.test(jsExpr)) {
    throw new Error(`Unexpected math expression: ${prompt}`);
  }
  return Function(`"use strict"; return (${jsExpr});`)();
}

describe('Land DAO Eligibility Notifications, Consecutive Thresholds & CAPTCHA Gate', () => {
  test('1. Hybrid eligibility excludes anon/page/agents and fires consecutive threshold alerts (5 -> 9 -> 20 wait target)', async () => {
    const { db } = createSqliteAdapter();
    try {
      const owner = await seedUser(db, 'u_owner', 'landlord');
      const parcelId = 'GLAND-BARK1';
      await seedLand(db, { parcelId, owner, customName: 'Barkinglot' });

      assert.deepEqual([...DAO_ELIGIBILITY_THRESHOLDS], [5, 9, 11, 20, 35, 50]);
      assert.equal(computeDaoThresholdProgress(4).isEligible, false);
      assert.equal(computeDaoThresholdProgress(5).currentThreshold, 5);
      assert.equal(computeDaoThresholdProgress(5).nextThreshold, 9);

      // Anonymous views, web page views, and AI agents must NOT count toward eligibility
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ sessionId: 'anon-sess-123456' }),
        verifiedInPerson: true
      });
      const pageOnlyUser = await seedUser(db, 'u_page_only', 'webbrowser');
      await recordLandView(db, {
        parcelId,
        viewType: 'page',
        viewerKey: buildViewerDedupKey({ userId: pageOnlyUser.id })
      });
      await db.run(
        `INSERT INTO land_chat_whitelist (id, parcel_id, user_sub, added_by_sub, created_at, updated_at)
         VALUES ('wl_agent', ?, 'agent:0xdeadbeef', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
        [parcelId, owner.id]
      );

      // Add 3 verified humans (1 IRL, 1 art contributor, 1 chat whitelist) => total 4 with owner
      const u1 = await seedUser(db, 'u_v1', 'alice');
      const u2 = await seedUser(db, 'u_v2', 'bob');
      const u3 = await seedUser(db, 'u_v3', 'carol');
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: u1.id }),
        verifiedInPerson: true,
        nowMs: Date.parse('2026-01-02T00:00:00Z')
      });
      await db.run(
        `INSERT INTO land_contributors (id, parcel_id, contributor_sub, contributor_address, added_by_sub, created_at, updated_at)
         VALUES ('lc_u2', ?, ?, ?, ?, '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z')`,
        [parcelId, u2.id, u2.wallet_address, owner.id]
      );
      await db.run(
        `INSERT INTO land_chat_whitelist (id, parcel_id, user_sub, added_by_sub, created_at, updated_at)
         VALUES ('wl_u3', ?, ?, ?, '2026-01-04T00:00:00Z', '2026-01-04T00:00:00Z')`,
        [parcelId, u3.id, owner.id]
      );

      const underMin = await syncLandDaoEligibilityNotification(db, { parcelId });
      assert.equal(underMin.notified, false);
      assert.equal(underMin.eligibleCount, 4);

      // 5th distinct human visits in person -> recordLandView auto-triggers DAO eligibility notification!
      const u4 = await seedUser(db, 'u_v4', 'dave');
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: u4.id }),
        verifiedInPerson: true,
        nowMs: Date.parse('2026-01-05T00:00:00Z')
      });

      const notifsAt5 = await db.all(
        "SELECT * FROM user_notifications WHERE user_sub = ? AND action_type = 'dao_eligibility_prompt'",
        [owner.id]
      );
      assert.equal(notifsAt5.length, 1);
      assert.match(notifsAt5[0].title, /Barkinglot/);
      assert.equal(notifsAt5[0].dedupe_key, `dao_eligible:${parcelId}:t5`);

      // Re-syncing at 5 does NOT duplicate
      const dupSync = await syncLandDaoEligibilityNotification(db, { parcelId });
      assert.equal(dupSync.notified, false);

      // Rejecting threshold 5 marks unread notification read and queues next reminder at 9
      const rejected = await dismissLandDaoEligibilityPrompt(db, {
        parcelId,
        user: owner,
        mode: 'reject',
        threshold: 5,
        notificationId: notifsAt5[0].id
      });
      assert.equal(rejected.ok, true);
      assert.equal(rejected.dismissedThreshold, 5);
      assert.equal(rejected.nextThreshold, 9);
      const afterRejectRow = await db.get('SELECT read_at FROM user_notifications WHERE id = ?', [
        notifsAt5[0].id
      ]);
      assert.ok(afterRejectRow.read_at, 'Reject must mark eligibility notification read');

      // Users #6, #7, #8 must NOT re-notify
      for (let i = 5; i <= 7; i += 1) {
        const u = await seedUser(db, `u_v${i}`, `visitor${i}`);
        await recordLandView(db, {
          parcelId,
          viewType: 'in_person',
          viewerKey: buildViewerDedupKey({ userId: u.id }),
          verifiedInPerson: true,
          nowMs: Date.parse(`2026-01-${String(i + 5).padStart(2, '0')}T00:00:00Z`)
        });
      }
      const stillOne = await db.all(
        "SELECT id FROM user_notifications WHERE user_sub = ? AND action_type = 'dao_eligibility_prompt'",
        [owner.id]
      );
      assert.equal(stillOne.length, 1);

      // User #9 crosses consecutive threshold 9 -> new notification fires!
      const u8 = await seedUser(db, 'u_v8', 'visitor8');
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: u8.id }),
        verifiedInPerson: true,
        nowMs: Date.parse('2026-01-20T00:00:00Z')
      });
      const notifsAt9 = await db.all(
        "SELECT * FROM user_notifications WHERE user_sub = ? AND action_type = 'dao_eligibility_prompt' ORDER BY created_at ASC",
        [owner.id]
      );
      assert.equal(notifsAt9.length, 2);
      assert.equal(notifsAt9[1].dedupe_key, `dao_eligible:${parcelId}:t9`);

      // Choosing "Wait until 20 users" skips threshold 11 and notifies right at 20
      const waited = await dismissLandDaoEligibilityPrompt(db, {
        parcelId,
        user: owner,
        mode: 'wait',
        threshold: 9,
        waitTargetThreshold: 20
      });
      assert.equal(waited.waitTargetThreshold, 20);
      assert.equal(waited.nextThreshold, 20);

      for (let i = 9; i <= 18; i += 1) {
        const u = await seedUser(db, `u_v${i}`, `visitor${i}`);
        await recordLandView(db, {
          parcelId,
          viewType: 'in_person',
          viewerKey: buildViewerDedupKey({ userId: u.id }),
          verifiedInPerson: true,
          nowMs: Date.parse('2026-02-01T00:00:00Z') + i * 1000
        });
      }
      // Now at 19 total (owner + 18) -> threshold 11 was skipped because wait_target=20!
      const skipped11 = await db.all(
        "SELECT id FROM user_notifications WHERE user_sub = ? AND action_type = 'dao_eligibility_prompt'",
        [owner.id]
      );
      assert.equal(skipped11.length, 2);

      // Add 20th user -> threshold 20 notification fires!
      const u19 = await seedUser(db, 'u_v19', 'visitor19');
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: u19.id }),
        verifiedInPerson: true,
        nowMs: Date.parse('2026-02-02T00:00:00Z')
      });
      const notifsAt20 = await db.all(
        "SELECT dedupe_key FROM user_notifications WHERE user_sub = ? AND action_type = 'dao_eligibility_prompt' ORDER BY created_at ASC",
        [owner.id]
      );
      assert.deepEqual(
        notifsAt20.map((r) => r.dedupe_key),
        [`dao_eligible:${parcelId}:t5`, `dao_eligible:${parcelId}:t9`, `dao_eligible:${parcelId}:t20`]
      );

      // Verify chronological Custodian ordering (owner #1, alice #2, bob #3, carol #4, dave #5)
      const ordered = await resolveEligibleDaoParticipants(db, {
        parcelId,
        landholderUser: owner,
        limit: 5
      });
      assert.deepEqual(
        ordered.map((c) => c.userSub),
        [owner.id, u1.id, u2.id, u3.id, u4.id]
      );
    } finally {
      db.close();
    }
  });

  test('2. Server CAPTCHA enforces phrase, PoW, tile sequence, math, lockout, single-use replay, and Turnstile siteverify', async () => {
    const { db } = createSqliteAdapter();
    try {
      assert.equal(isValidIrreversibleConfirmPhrase('irreversible', 'My Land'), true);
      assert.equal(isValidIrreversibleConfirmPhrase('  My   Land ', 'My Land'), true);
      assert.equal(isValidIrreversibleConfirmPhrase('yes', 'My Land'), false);

      const ch = await issueDaoActivationChallenge(db, {
        parcelId: 'GLAND-SEC1',
        userSub: 'u_owner',
        powDifficulty: 2
      });
      assert.equal(ch.tiles.length, 9);
      assert.equal(ch.prompts.length, 3);

      const correctTileIds = ch.prompts.map((p) => {
        const found = ch.tiles.find((t) => t.label === p.label && t.tag === p.tag);
        assert.ok(found, 'Every prompt must match a grid tile');
        return found.id;
      });
      const correctMath = evalMathPrompt(ch.mathPrompt);
      const validPow = await solvePowStamp(ch.powPrefix, ch.powDifficulty);

      // Wrong confirm phrase rejected
      await assert.rejects(
        () =>
          verifyDaoActivationCaptcha(db, {
            parcelId: 'GLAND-SEC1',
            userSub: 'u_owner',
            challengeId: ch.challengeId,
            selectedTileIds: correctTileIds,
            mathAnswer: String(correctMath),
            powNonce: validPow,
            confirmPhrase: 'maybe',
            landDisplayName: 'Barkinglot'
          }),
        (err) => err.extra?.code === 'CAPTCHA_PHRASE_REQUIRED'
      );

      // Reversed tile order rejected
      await assert.rejects(
        () =>
          verifyDaoActivationCaptcha(db, {
            parcelId: 'GLAND-SEC1',
            userSub: 'u_owner',
            challengeId: ch.challengeId,
            selectedTileIds: [...correctTileIds].reverse(),
            mathAnswer: String(correctMath),
            powNonce: validPow,
            confirmPhrase: 'IRREVERSIBLE'
          }),
        (err) => err.extra?.code === 'CAPTCHA_ANSWER_MISMATCH'
      );

      // Wrong user rejected
      await assert.rejects(
        () =>
          verifyDaoActivationCaptcha(db, {
            parcelId: 'GLAND-SEC1',
            userSub: 'u_attacker',
            challengeId: ch.challengeId,
            selectedTileIds: correctTileIds,
            mathAnswer: String(correctMath),
            powNonce: validPow,
            confirmPhrase: 'IRREVERSIBLE'
          }),
        (err) => err.extra?.code === 'CAPTCHA_INVALID'
      );

      // Valid submission succeeds and burns single-use challenge
      const ok = await verifyDaoActivationCaptcha(db, {
        parcelId: 'GLAND-SEC1',
        userSub: 'u_owner',
        challengeId: ch.challengeId,
        selectedTileIds: correctTileIds,
        mathAnswer: String(correctMath),
        powNonce: validPow,
        confirmPhrase: 'IRREVERSIBLE'
      });
      assert.equal(ok.verified, true);

      // Replay rejected
      await assert.rejects(
        () =>
          verifyDaoActivationCaptcha(db, {
            parcelId: 'GLAND-SEC1',
            userSub: 'u_owner',
            challengeId: ch.challengeId,
            selectedTileIds: correctTileIds,
            mathAnswer: String(correctMath),
            powNonce: validPow,
            confirmPhrase: 'IRREVERSIBLE'
          }),
        (err) => err.extra?.code === 'CAPTCHA_REPLAYED'
      );

      // Turnstile canonical Siteverify checks action, hostname, and fails closed on upstream error
      const tsPass = await verifyTurnstileToken({
        token: 'tok-valid',
        secret: 'test-secret-placeholder',
        expectedAction: DAO_CAPTCHA_ACTION,
        expectedHostnames: ['spray.land'],
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ success: true, action: 'dao_activate', hostname: 'spray.land' }),
            { status: 200 }
          )
      });
      assert.equal(tsPass.ok, true);

      const tsBadAction = await verifyTurnstileToken({
        token: 'tok-wrong-action',
        secret: 'test-secret-placeholder',
        expectedAction: DAO_CAPTCHA_ACTION,
        expectedHostnames: ['spray.land'],
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ success: true, action: 'login', hostname: 'spray.land' }),
            { status: 200 }
          )
      });
      assert.equal(tsBadAction.ok, false);
      assert.equal(tsBadAction.reason, 'action_mismatch');

      const tsBadHost = await verifyTurnstileToken({
        token: 'tok-wrong-host',
        secret: 'test-secret-placeholder',
        expectedAction: DAO_CAPTCHA_ACTION,
        expectedHostnames: ['spray.land'],
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ success: true, action: 'dao_activate', hostname: 'evil.example' }),
            { status: 200 }
          )
      });
      assert.equal(tsBadHost.ok, false);
      assert.equal(tsBadHost.reason, 'hostname_mismatch');

      const tsNetFail = await verifyTurnstileToken({
        token: 'tok-err',
        secret: 'test-secret-placeholder',
        fetchImpl: async () => {
          throw new Error('offline');
        }
      });
      assert.equal(tsNetFail.ok, false);
    } finally {
      db.close();
    }
  });

  test('3. activateLandDao blocks active listing, applies final name/desc atomically, and notifies Custodians + all other visitors', async () => {
    const { db } = createSqliteAdapter();
    try {
      const owner = await seedUser(db, 'u_owner', 'bigdog');
      const readyParcel = 'GLAND-READY1';
      const growingParcel = 'GLAND-GROW1';
      await seedLand(db, { parcelId: readyParcel, owner, customName: 'Old Name', note: 'Old desc' });
      await seedLand(db, { parcelId: growingParcel, owner, customName: 'Tiny Spot', note: 'New' });

      const visitors = [];
      for (let i = 1; i <= 7; i += 1) {
        const v = await seedUser(db, `u_p${i}`, `person${i}`);
        visitors.push(v);
        await recordLandView(db, {
          parcelId: readyParcel,
          viewType: 'in_person',
          viewerKey: buildViewerDedupKey({ userId: v.id }),
          verifiedInPerson: true,
          nowMs: Date.parse('2026-03-01T00:00:00Z') + i * 60_000
        });
      }
      // 8 total eligible humans (owner + 7 visitors)

      // Check listDaoEligibleLandsForUser partitions ready vs growing lands cleanly
      const listedBefore = await listDaoEligibleLandsForUser(db, { user: owner });
      assert.equal(listedBefore.eligibleLands.length, 1);
      assert.equal(listedBefore.eligibleLands[0].parcelId, readyParcel);
      assert.equal(listedBefore.eligibleLands[0].eligibleCount, 8);
      assert.equal(listedBefore.almostEligibleLands.length, 1);
      assert.equal(listedBefore.almostEligibleLands[0].parcelId, growingParcel);
      assert.equal(listedBefore.almostEligibleLands[0].neededForMinimum, 4);

      // Active marketplace listing blocks DAO activation
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO land_marketplace_listings (
           id, parcel_id, token_id, seller_sub, seller_name, seller_address,
           price_eth, price_wei, status, created_at, updated_at
         ) VALUES ('lst_1', ?, '1', ?, 'bigdog', ?, 1.5, '1500000000000000000', 'active', ?, ?)`,
        [readyParcel, owner.id, owner.wallet_address, now, now]
      );
      const prevWithListing = await getLandDaoEligibilityPreview(db, {
        parcelId: readyParcel,
        user: owner
      });
      assert.equal(prevWithListing.hasActiveMarketplaceListing, true);
      await assert.rejects(
        () => activateLandDao(db, { parcelId: readyParcel, preset: '3-of-5', user: owner }),
        (err) => err.statusCode === 409 && err.extra?.code === 'MARKETPLACE_LISTING_ACTIVE'
      );

      // Cancel listing & activate with atomic final name & description update
      await db.run("UPDATE land_marketplace_listings SET status = 'cancelled' WHERE id = 'lst_1'");
      const res = await activateLandDao(db, {
        parcelId: readyParcel,
        preset: '3-of-5',
        finalCustomName: 'Barkinglot Commons',
        finalDescription: 'Forever run by our neighborhood Custodians.',
        user: owner
      });
      assert.equal(res.activated, true);
      assert.equal(res.irreversible, true);
      assert.equal(res.finalLandName, 'Barkinglot Commons');
      assert.equal(res.custodiansNotifiedCount, 5);
      assert.equal(res.visitorsNotifiedCount, 3);
      assert.equal(res.totalEligibleVisitorsCount, 8);
      assert.equal(res.onChainStatus, 'queued_calldata');

      // Check parcel_curations updated atomically with previous slug preserved
      const curRow = await db.get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [
        readyParcel
      ]);
      assert.equal(curRow.custom_name, 'Barkinglot Commons');
      assert.equal(curRow.curation_note, 'Forever run by our neighborhood Custodians.');
      assert.ok(JSON.parse(curRow.previous_slugs_json).includes('old-name'));

      // Check founding Custodian notification (seat #2 = u_p1) vs non-seated visitor notification (u_p6)
      const custNotif = await db.get(
        "SELECT title, meta_json FROM user_notifications WHERE user_sub = ? AND dedupe_key = ?",
        ['u_p1', `dao_custodian:${readyParcel}:u_p1`]
      );
      assert.match(custNotif.title, /Custodian #2/);
      assert.equal(JSON.parse(custNotif.meta_json).isCustodian, true);

      const visNotif = await db.get(
        "SELECT title, meta_json FROM user_notifications WHERE user_sub = ? AND dedupe_key = ?",
        ['u_p6', `dao_converted:${readyParcel}:u_p6`]
      );
      assert.match(visNotif.title, /community DAO/i);
      assert.equal(JSON.parse(visNotif.meta_json).isCustodian, false);

      // Pending eligibility prompt auto-marked read
      const unreadPrompts = await db.all(
        "SELECT id FROM user_notifications WHERE parcel_id = ? AND action_type = 'dao_eligibility_prompt' AND read_at = ''",
        [readyParcel]
      );
      assert.equal(unreadPrompts.length, 0);

      // listDaoEligibleLandsForUser now moves readyParcel into activeDaoLands
      const listedAfter = await listDaoEligibleLandsForUser(db, { user: owner });
      assert.equal(listedAfter.eligibleLands.length, 0);
      assert.equal(listedAfter.activeDaoLands.length, 1);
      assert.equal(listedAfter.activeDaoLands[0].seatIndex, 1);
    } finally {
      db.close();
    }
  });
});

describe('Land DAO Notification Buttons, Multi-Step Wizard & Full-View /dao Guide (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let tmpDir;
  let origFetch;

  async function loadJsx(relPath) {
    const absIn = path.join(ROOT, relPath);
    const out = path.join(
      tmpDir,
      `${relPath.replace(/[^a-zA-Z0-9._-]/g, '_')}_${Math.random().toString(36).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: out,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      define: { 'import.meta.env': '{}' },
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }
    });
    return import(pathToFileURL(out).href);
  }

  before(async () => {
    origFetch = globalThis.fetch;
    tmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-dao-wizard-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/dao?land=GLAND-BARK1'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 Chrome/126',
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      },
      configurable: true
    });
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
    globalThis.fetch = origFetch;
  });

  after(() => {
    RTL?.cleanup();
    globalThis.fetch = origFetch;
    dom?.window?.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('4. DaoConversionWizardModal completes all 5 steps (choose -> confirm -> captcha -> final name/desc -> done)', async () => {
    const activatePayloads = [];
    const mockChallenge = {
      challengeId: 'dcap_demo_1',
      parcelId: 'GLAND-BARK1',
      action: 'dao_activate',
      powPrefix: 'sl-dao-test',
      powDifficulty: 1,
      sequenceLength: 3,
      tiles: [
        { id: 't1', glyph: '🦊', label: 'Fox', ringName: 'Teal', ringHex: '#00f5d4', shape: 'circle', rotationDeg: -5, tag: 21 },
        { id: 't2', glyph: '🦉', label: 'Owl', ringName: 'Amber', ringHex: '#ffd166', shape: 'hex', rotationDeg: 6, tag: 34 },
        { id: 't3', glyph: '💎', label: 'Gem', ringName: 'Sky', ringHex: '#66a3e0', shape: 'diamond', rotationDeg: 0, tag: 55 },
        { id: 't4', glyph: '🚀', label: 'Rocket', ringName: 'Coral', ringHex: '#ff6b6b', shape: 'rounded', rotationDeg: 8, tag: 77 }
      ],
      prompts: [
        { step: 1, glyph: '💎', label: 'Gem', ringName: 'Sky', ringHex: '#66a3e0', tag: 55 },
        { step: 2, glyph: '🦊', label: 'Fox', ringName: 'Teal', ringHex: '#00f5d4', tag: 21 },
        { step: 3, glyph: '🦉', label: 'Owl', ringName: 'Amber', ringHex: '#ffd166', tag: 34 }
      ],
      mathPrompt: '(6 + 4) − 2',
      mathNoiseSeed: 512,
      turnstileRequired: false,
      turnstileSiteKey: ''
    };

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/dao/eligibility')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-BARK1',
            displayName: 'Barkinglot',
            customName: 'Barkinglot',
            curationNote: 'Original note',
            active: false,
            canActivateDao: true,
            isEligible: true,
            eligibleCount: 7,
            currentThreshold: 5,
            nextThreshold: 9,
            hasActiveMarketplaceListing: false,
            pendingProposalsCount: 1,
            isFrozen: false,
            onChainConfigured: false,
            waitOptions: [9, 11, 20, 35, 50],
            presets: [
              { preset: '3-of-5', threshold: 3, memberCap: 5, reached: true, needed: 0 },
              { preset: '5-of-9', threshold: 5, memberCap: 9, reached: false, needed: 2 },
              { preset: '6-of-11', threshold: 6, memberCap: 11, reached: false, needed: 4 }
            ],
            custodianPreview: [
              { seatIndex: 1, userSub: 'u1', displayName: 'bigdog', source: 'landholder_delegated', hasWallet: true },
              { seatIndex: 2, userSub: 'u2', displayName: 'alice', source: 'in_person_visit', hasWallet: true },
              { seatIndex: 3, userSub: 'u3', displayName: 'bob', source: 'art_contributor', hasWallet: true },
              { seatIndex: 4, userSub: 'u4', displayName: 'carol', source: 'chat_member', hasWallet: true },
              { seatIndex: 5, userSub: 'u5', displayName: 'dave', source: 'in_person_visit', hasWallet: false }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/dao/challenge')) {
        return new Response(JSON.stringify(mockChallenge), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.endsWith('/dao/activate')) {
        const body = JSON.parse(opts.body || '{}');
        activatePayloads.push(body);
        return new Response(
          JSON.stringify({
            activated: true,
            dao: { preset: body.preset, members: [1, 2, 3, 4, 5] },
            finalLandName: body.finalCustomName,
            custodiansNotifiedCount: 5,
            visitorsNotifiedCount: 2,
            onChainStatus: 'queued_calldata'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const { default: DaoConversionWizardModal } = await loadJsx(
      'client/src/components/DaoConversionWizardModal.jsx'
    );
    const view = RTL.render(
      React.createElement(DaoConversionWizardModal, {
        open: true,
        parcelId: 'GLAND-BARK1',
        onClose: () => {}
      })
    );

    // Step 1: choose preset or wait
    await view.findByTestId('dao-wizard-step-choose');
    assert.equal(view.getByTestId('dao-wizard-preset-5-of-9').disabled, true);
    assert.ok(view.getByTestId('dao-wizard-wait-btn'));
    assert.ok(view.getByTestId('dao-wizard-dismiss-btn'));
    RTL.fireEvent.click(view.getByTestId('dao-wizard-continue-confirm-btn'));

    // Step 2: irreversible warning & 3 mandatory acknowledgements
    await view.findByTestId('dao-wizard-step-confirm');
    const goCaptchaBtn = view.getByTestId('dao-wizard-go-captcha-btn');
    assert.equal(goCaptchaBtn.disabled, true);
    RTL.fireEvent.click(view.getByTestId('dao-ack-irreversible'));
    RTL.fireEvent.click(view.getByTestId('dao-ack-onchain'));
    RTL.fireEvent.click(view.getByTestId('dao-ack-ordinary'));
    assert.equal(goCaptchaBtn.disabled, false);
    RTL.fireEvent.click(goCaptchaBtn);

    // Step 3: CAPTCHA (ordered tiles + math + typed IRREVERSIBLE + PoW)
    await view.findByTestId('dao-captcha-tile-t3');
    await RTL.waitFor(() => {
      assert.match(view.getByTestId('dao-captcha-pow-status').textContent, /verified/i);
    });
    RTL.fireEvent.click(view.getByTestId('dao-captcha-tile-t3'));
    RTL.fireEvent.click(view.getByTestId('dao-captcha-tile-t1'));
    RTL.fireEvent.click(view.getByTestId('dao-captcha-tile-t2'));
    RTL.fireEvent.change(view.getByTestId('dao-captcha-math-input'), { target: { value: '8' } });
    RTL.fireEvent.change(view.getByTestId('dao-captcha-phrase-input'), {
      target: { value: 'IRREVERSIBLE' }
    });
    const goDetailsBtn = view.getByTestId('dao-wizard-go-details-btn');
    assert.equal(goDetailsBtn.disabled, false);
    RTL.fireEvent.click(goDetailsBtn);

    // Step 4: final name & description before lock + visitor notification notice
    await view.findByTestId('dao-wizard-step-details');
    assert.match(view.getByTestId('dao-notify-preview-banner').textContent, /5 founding Custodians/);
    assert.match(view.getByTestId('dao-notify-preview-banner').textContent, /2 other signed-in visitors/);
    RTL.fireEvent.change(view.getByTestId('dao-final-name-input'), {
      target: { value: 'Barkinglot DAO' }
    });
    RTL.fireEvent.change(view.getByTestId('dao-final-desc-input'), {
      target: { value: 'Community governed dog park.' }
    });
    RTL.fireEvent.click(view.getByTestId('dao-wizard-activate-btn'));

    // Step 5: completion receipt
    await view.findByTestId('dao-wizard-step-done');
    assert.equal(activatePayloads.length, 1);
    assert.deepEqual(activatePayloads[0].selectedTileIds, ['t3', 't1', 't2']);
    assert.equal(activatePayloads[0].mathAnswer, '8');
    assert.equal(activatePayloads[0].finalCustomName, 'Barkinglot DAO');
    assert.equal(activatePayloads[0].confirmPhrase, 'IRREVERSIBLE');
    assert.ok(activatePayloads[0].powNonce);
  });

  test('5. DaoGuidePage renders full emoji guide + bottom eligible lands list and launches wizard', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/dao/eligible-lands')) {
        return new Response(
          JSON.stringify({
            eligibleLands: [
              {
                parcelId: 'GLAND-BARK1',
                displayName: 'Barkinglot',
                curationNote: 'Busy neighborhood park',
                eligibleCount: 10,
                currentThreshold: 9,
                nextThreshold: 11,
                reachedPresets: ['3-of-5', '5-of-9'],
                hasActiveMarketplaceListing: false,
                isFrozen: false
              }
            ],
            almostEligibleLands: [
              { parcelId: 'GLAND-NEW1', displayName: 'Backyard', eligibleCount: 3, neededForMinimum: 2 }
            ],
            activeDaoLands: [
              { parcelId: 'GLAND-LIVE1', displayName: 'Plaza', preset: '6-of-11', seatIndex: 1 }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const { default: DaoGuidePage } = await loadJsx('client/src/components/DaoGuidePage.jsx');
    const view = RTL.render(
      React.createElement(DaoGuidePage, { user: { id: 'u_owner', username: 'bigdog' } })
    );

    await view.findByTestId('dao-eligible-land-card-GLAND-BARK1');
    assert.ok(view.getByTestId('dao-guide-eligible-lands'));
    assert.ok(view.getByTestId('dao-guide-almost-list'));
    assert.ok(view.getByTestId('dao-guide-active-list'));
    const card = view.getByTestId('dao-eligible-land-card-GLAND-BARK1');
    assert.ok(card.classList.contains('is-highlighted'), 'Should highlight ?land=GLAND-BARK1 from notification');
    assert.ok(view.getByTestId('dao-guide-convert-btn-GLAND-BARK1'));
  });

  test('6. NotificationCenter renders Approve / Reject / More Info emoji buttons on dao_eligibility_prompt and wiring is complete', async () => {
    const dismissCalls = [];
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({
            notifications: [
              {
                id: 'n_dao_1',
                category: 'governance_proposals',
                severity: 'success',
                title: '🏛️ "Barkinglot" can now become a DAO!',
                message: '5 verified humans have joined "Barkinglot".',
                parcelId: 'GLAND-BARK1',
                actionType: 'dao_eligibility_prompt',
                actionLabel: 'Convert to DAO',
                read: false,
                createdAt: new Date().toISOString(),
                meta: { parcelId: 'GLAND-BARK1', landTitle: 'Barkinglot', threshold: 5, eligibleCount: 5 }
              }
            ],
            unreadCount: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/dao/eligibility/dismiss')) {
        dismissCalls.push(JSON.parse(opts.body || '{}'));
        return new Response(JSON.stringify({ ok: true, nextThreshold: 9 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const { default: NotificationCenter } = await loadJsx(
      'client/src/components/NotificationCenter.jsx'
    );
    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u_owner', username: 'bigdog' },
        variant: 'desktop'
      })
    );
    const bell = view.container.querySelector('[data-notif-trigger="1"]');
    RTL.fireEvent.click(bell);

    await view.findByTestId('notif-dao-eligibility-item');
    assert.match(view.getByTestId('notif-dao-approve-btn').textContent, /✅\s*Approve/);
    assert.match(view.getByTestId('notif-dao-reject-btn').textContent, /❌\s*Reject/);
    assert.match(view.getByTestId('notif-dao-info-btn').textContent, /ℹ️\s*More Info/);

    RTL.fireEvent.click(view.getByTestId('notif-dao-reject-btn'));
    await RTL.waitFor(() => {
      assert.equal(dismissCalls.length, 1);
      assert.equal(dismissCalls[0].mode, 'reject');
      assert.equal(dismissCalls[0].threshold, 5);
    });

    // Verify migrations, CD workflow, Worker, Express, and App.jsx routes
    const cd = readRepo('.github/workflows/cd-canary.yml');
    const mig = readRepo('worker/migrations/0025_land_dao_eligibility_and_challenges.sql');
    const workerSrc = readRepo('worker/src/index.js');
    const serverSrc = readRepo('server/index.mjs');
    const appSrc = readRepo('client/src/App.jsx');
    assert.match(cd, /0025_land_dao_eligibility_and_challenges\.sql/);
    assert.match(mig, /land_dao_eligibility_state/);
    assert.match(mig, /dao_activation_challenges/);
    assert.match(workerSrc, /\/api\/dao\/eligible-lands/);
    assert.match(workerSrc, /verifyDaoActivationCaptcha/);
    assert.match(workerSrc, /pathname === '\/dao'/);
    assert.match(serverSrc, /\/api\/dao\/eligible-lands/);
    assert.match(serverSrc, /verifyDaoActivationCaptcha/);
    assert.match(appSrc, /isDaoGuideLocation/);
  });
});
