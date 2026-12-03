import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import React from 'react';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import {
  capCombiningMarks,
  checkImpersonation,
  collapseCharFlood,
  detectProhibitedContent,
  sanitizeAndValidateText,
  stripInvisibleAndBidi
} from '../shared/textGuard.mjs';
import { validatePublishPayload } from '../server/services/moderation.mjs';
import { validateLandTitle } from '../shared/landVolume.mjs';
import { validateLandChatName } from '../shared/chatPolicy.mjs';
import { validateBio, validateUsername } from '../shared/profileRules.mjs';
import { updateUserProfile } from '../shared/profileService.mjs';
import { saveUserDraft } from '../shared/draftService.mjs';
import { createArtQuest } from '../shared/agentQuestService.mjs';
import {
  ABUSE_BUDGETS,
  AbuseGuardError,
  LEVEL2_STRIKE_THRESHOLD,
  LEVEL3_STRIKE_THRESHOLD,
  MAX_COOLDOWN_SECONDS,
  USERNAME_CHANGE_COOLDOWN_DAYS,
  adminClearAbuseActor,
  adminMuteAbuseActor,
  checkOrRecordMediaUploadDedupe,
  computeAccountTrust,
  computeDecayedStrikes,
  computeEffectiveAutoCooldownSec,
  enforceAbuseGuard,
  getBackoffSecondsForStrikes,
  getTickerSuppressedUserIds,
  issuePowChallenge,
  listAdminAbuseReport,
  pruneExpiredAbuseRecords,
  recordAbuseStrike,
  verifyPowResponse
} from '../shared/abuseGuard.mjs';
import { queryPublicActivityFeed } from '../shared/activityFeed.mjs';
import {
  clearAllActionCooldowns,
  getActionCooldown,
  getAnyActiveCooldown,
  recordActionCooldown,
  solveAbusePowChallenge
} from '../client/src/utils/abusePow.js';

function createMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../worker/migrations/0015_abuse_strikes.sql', import.meta.url), 'utf8'));
  const adapter = {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) ?? null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes), meta: { changes: Number(r.changes) } };
    }
  };
  return { sqlite, db: adapter };
}

function seedUser(sqlite, { id, email, username = '', createdAt = new Date().toISOString(), isAdmin = 0 }) {
  sqlite
    .prepare(
      `INSERT INTO users (
         id, email, name, picture, username, bio, username_updated_at,
         wallet_address, encrypted_wallet_json, custom_payout_address,
         is_admin, created_at, last_login_at
       ) VALUES (?, ?, ?, '', ?, '', '', ?, '{}', '', ?, ?, ?)`
    )
    .run(
      id,
      email,
      username || id,
      username,
      `0x${id.replace(/[^0-9a-f]/gi, '').padEnd(40, 'a').slice(0, 40)}`,
      isAdmin,
      createdAt,
      createdAt
    );
}

describe('Layer 1: Unified Field Hardening (shared/textGuard.mjs + all field validators)', () => {
  test('strips zero-width/bidi spoofing, preserves compound ZWJ emoji, blocks Zalgo & char floods', () => {
    const clean = stripInvisibleAndBidi('Hello\u200B \u202EWorld\uFEFF 👨‍👩‍👧', { singleLine: true });
    assert.equal(clean, 'Hello World 👨‍👩‍👧');

    const zalgo = `S${'\u0301\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u0309\u030A\u030B\u030C\u030D\u030E'}pray`;
    const zCheck = sanitizeAndValidateText(zalgo, { fieldLabel: 'Title', maxLen: 48 });
    assert.equal(zCheck.ok, false);
    assert.equal(zCheck.policyViolation, true);
    assert.equal(zCheck.category, 'zalgo_abuse');

    const capped = capCombiningMarks(`e\u0301\u0302\u0303\u0304`, 2);
    assert.equal(capped.strippedMarks, 2);

    const flood = collapseCharFlood('Heeeeeeeeeeey!!!!!!!!!', 4);
    assert.equal(flood.text, 'Heeeey!!!!');
  });

  test('detects homoglyph, leetspeak, zero-width, spaced prohibited terms, and bare phishing domains', () => {
    const badInputs = [
      'n\u200Ba\u200Bz\u200Bi tag',
      'n\u200Da\u200Dz\u200Di tag',
      'n.a.z.i',
      'Claim fr33 crypt0 now',
      'Enter s\u0435ed phr\u0430se here', // Cyrillic е and а
      'Visit scam-bonus.xyz today',
      'Join discord.gg/fake123',
      'DM t.me/scammer'
    ];
    for (const sample of badInputs) {
      const verdict = detectProhibitedContent(sample);
      assert.equal(verdict.ok, false, `Expected "${sample}" to be blocked`);
    }

    const goodInputs = [
      'Twin Palms Park',
      'Neon Dragon v2.0 (3.5m)',
      'Sunset Roof Garden — Dr. Lee',
      'Golden Prometheus 🔥'
    ];
    for (const sample of goodInputs) {
      const verdict = detectProhibitedContent(sample);
      assert.equal(verdict.ok, true, `Expected "${sample}" to be allowed, got: ${verdict.reason}`);
    }
  });

  test('blocks platform & staff impersonation in Land Name and Chat Name', () => {
    for (const bad of ['SPRAY.LAND Hub', 'Official Support', 'Admin Lounge', 'Moderator Chat', 'System Alerts']) {
      assert.equal(checkImpersonation(bad).ok, false, `Expected impersonation block for "${bad}"`);
      assert.equal(validateLandTitle(bad).ok, false);
      assert.equal(validateLandChatName(bad).ok, false);
    }
    assert.equal(validateLandTitle('Twin Palms').ok, true);
    assert.equal(validateLandChatName('Night Owls Lounge').ok, true);
  });

  test('enforces Layer 1 across publish payload, bio, username, drafts (including SVG block), and quests', async () => {
    const pubBad = validatePublishPayload({
      title: 'Fr33 Crypt0 Drop',
      description: 'Visit claim-airdrop.xyz to win tokens right now!',
      termsAccepted: true,
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'matte', scale: 1 }]
    });
    assert.equal(pubBad.ok, false);
    assert.equal(pubBad.policyViolation, true);

    assert.equal(validateBio('Check out my scam.xyz link').ok, false);
    assert.equal(validateBio('3D street artist painting downtown roofs!').ok, true);
    assert.equal(validateUsername('nazi_bot').ok, false);

    const { sqlite, db } = createMemoryDb();
    seedUser(sqlite, { id: 'u-draft', email: 'draft@test.local', username: 'drafter' });
    await assert.rejects(
      () =>
        saveUserDraft(db, {
          user: { id: 'u-draft' },
          body: { title: 'visit phishing.xyz', voxels: [] }
        }),
      (err) => err.statusCode === 400 && err.extra?.policyViolation === true
    );
    // SVG preview data URLs are stripped safely
    const safeDraft = await saveUserDraft(db, {
      user: { id: 'u-draft' },
      body: {
        title: 'Clean Sketch',
        previewDataUrl: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4='
      }
    });
    assert.equal(safeDraft.draft.previewDataUrl, '');

    // Quest title/prompt policy check
    sqlite
      .prepare(
        `INSERT INTO land_parcels (
           parcel_id, geohash, center_lat, center_lng,
           first_claimant_sub, first_claimant_address, latest_claimant_address,
           sculpture_count, updated_at
         ) VALUES ('GLAND-TEST0001', '9q8yyk8y', 37.77, -122.42, 'u-draft', '0x1111111111111111111111111111111111111111', '0x1111111111111111111111111111111111111111', 1, datetime('now'))`
      )
      .run();
    await assert.rejects(
      () =>
        createArtQuest(db, {
          parcelId: 'GLAND-TEST0001',
          user: { id: 'u-draft', wallet_address: '0x1111111111111111111111111111111111111111' },
          title: 'Free Crypt0 Quest',
          prompt: 'Send your seed phrase to claim.'
        }),
      (err) => err.statusCode === 400 && err.extra?.policyViolation === true
    );
  });
});

describe('Layers 2, 3 & 4: Budgets, Progressive Slowdown, Micro-PoW, Trust Ramp & Ticker Suppression', () => {
  test('enforces laid-back publish spacing, strike-free short duplicate blocking, relaxed chat slow-mode, SHA-256 media dedupe & 24h username cooldown', async () => {
    const { sqlite, db } = createMemoryDb();
    const oldDate = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    seedUser(sqlite, { id: 'u-trusted', email: 'trusted@test.local', username: '', createdAt: oldDate });
    const user = { id: 'u-trusted', username: 'trusted', created_at: oldDate };
    const t0 = Date.now();

    assert.equal(MAX_COOLDOWN_SECONDS, 180);
    assert.equal(USERNAME_CHANGE_COOLDOWN_DAYS, 1);
    assert.ok(ABUSE_BUDGETS.publish.burstMax >= 40);
    assert.ok(ABUSE_BUDGETS.land_create.burstMax >= 20);
    assert.ok(ABUSE_BUDGETS.chat_message.burstMax >= 80);
    assert.ok(!ABUSE_BUDGETS.land_create.level3BlockSec);

    // 1. Publish spacing (laid-back 2s min spacing, gentle 5s strike-1 cooldown)
    await enforceAbuseGuard(db, {
      scope: 'publish',
      user,
      duplicatePayload: ['Neon Dragon', 'Painted on roof', 'GLAND-1'],
      strict: true,
      nowMs: t0
    });
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'publish',
          user,
          duplicatePayload: ['Second Art', 'Different description', 'GLAND-2'],
          strict: true,
          nowMs: t0 + 1000
        }),
      (err) =>
        err instanceof AbuseGuardError &&
        err.statusCode === 429 &&
        err.retryAfterSec >= 5 &&
        err.retryAfterSec <= MAX_COOLDOWN_SECONDS
    );

    // 2. Duplicate-content blocking within 30s does NOT add abuse strikes and expires cleanly after 30s
    const beforeDupRow = await db.get('SELECT strikes FROM abuse_strikes WHERE actor_key = ?', ['user:u-trusted']);
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'publish',
          user,
          duplicatePayload: ['Neon Dragon', 'Painted on roof', 'GLAND-1'],
          strict: true,
          nowMs: t0 + 10_000 // > 2s spacing & > 5s strike-1 cooldown, still within 30s duplicate window
        }),
      (err) => err instanceof AbuseGuardError && err.code === 'DUPLICATE_CONTENT' && err.retryAfterSec <= 15
    );
    const afterDupRow = await db.get('SELECT strikes FROM abuse_strikes WHERE actor_key = ?', ['user:u-trusted']);
    assert.equal(
      Number(afterDupRow?.strikes || 0),
      Number(beforeDupRow?.strikes || 0),
      'Duplicate check must not add an abuse strike'
    );
    const afterDupWindow = await enforceAbuseGuard(db, {
      scope: 'publish',
      user,
      duplicatePayload: ['Neon Dragon', 'Painted on roof', 'GLAND-1'],
      strict: true,
      nowMs: t0 + 35_000 // past 30s duplicate window
    });
    assert.equal(afterDupWindow.allowed, true);

    // 3. Chat micro-burst slow-mode (>30 msgs in 10s triggers gentle 5s slow-mode)
    await adminClearAbuseActor(db, { actorKey: 'user:u-trusted' });
    for (let i = 0; i < 30; i += 1) {
      await enforceAbuseGuard(db, {
        scope: 'chat_message',
        user,
        resourceKey: 'room-1',
        duplicatePayload: ['room-1', `msg-${i}`],
        strict: true,
        nowMs: t0 + 100_000 + i * 200
      });
    }
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'chat_message',
          user,
          resourceKey: 'room-1',
          duplicatePayload: ['room-1', 'msg-31'],
          strict: true,
          nowMs: t0 + 106_500
        }),
      (err) =>
        err instanceof AbuseGuardError &&
        err.statusCode === 429 &&
        err.retryAfterSec >= 5 &&
        err.retryAfterSec <= MAX_COOLDOWN_SECONDS
    );

    // 4. SHA-256 media upload dedupe
    const d1 = await checkOrRecordMediaUploadDedupe(db, {
      actorKey: 'user:u-trusted',
      scope: 'land_og',
      content: 'data:image/png;base64,AAAA1111',
      storageUrl: 'https://api.spray.land/media/og1.png'
    });
    assert.equal(d1.deduplicated, false);
    const d2 = await checkOrRecordMediaUploadDedupe(db, {
      actorKey: 'user:u-trusted',
      scope: 'land_og',
      content: 'data:image/png;base64,AAAA1111'
    });
    assert.equal(d2.deduplicated, true);
    assert.equal(d2.storageUrl, 'https://api.spray.land/media/og1.png');

    // 5. Username change 24h cooldown (first-time onboarding allowed, immediate rename blocked <= 24h)
    await updateUserProfile(db, {
      user: { id: 'u-trusted' },
      username: 'first_handle',
      strictAbuseGuard: true
    });
    await assert.rejects(
      () =>
        updateUserProfile(db, {
          user: { id: 'u-trusted' },
          username: 'second_handle',
          strictAbuseGuard: true
        }),
      (err) =>
        err.statusCode === 429 &&
        err.extra?.code === 'USERNAME_COOLDOWN' &&
        err.extra?.retryAfterSec <= 86400 &&
        /24 hours/i.test(err.message)
    );
  });

  test('uses gentle 3m-capped cooldown ladder without 1.5x retry extension, auto-frees legacy 24h rows, isolates scopes & MCP agents, decays strikes every 30m, and enforces Level 2 PoW & Level 3 ticker suppression', async () => {
    const { sqlite, db } = createMemoryDb();
    const oldDate = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    seedUser(sqlite, { id: 'u-abuser', email: 'abuser@test.local', username: 'spammer', createdAt: oldDate });
    const user = { id: 'u-abuser', username: 'spammer', created_at: oldDate };
    const t0 = Date.now();

    assert.equal(getBackoffSecondsForStrikes(1), 5);
    assert.equal(getBackoffSecondsForStrikes(2), 10);
    assert.equal(getBackoffSecondsForStrikes(3), 20);
    assert.equal(getBackoffSecondsForStrikes(4), 45);
    assert.equal(getBackoffSecondsForStrikes(5), 90);
    assert.equal(getBackoffSecondsForStrikes(6), 180);
    assert.equal(getBackoffSecondsForStrikes(12), 180);

    // Strike 1 -> 5s cooldown on `publish`; retrying does NOT extend timer by 1.5x, AND unrelated scopes stay unblocked!
    await recordAbuseStrike(db, {
      actorKey: 'user:u-abuser',
      userId: 'u-abuser',
      username: 'spammer',
      scope: 'publish',
      reason: 'Policy test',
      nowMs: t0
    });
    let retryErr;
    try {
      await enforceAbuseGuard(db, {
        scope: 'publish',
        user,
        strict: true,
        nowMs: t0 + 1000 // 4s remaining -> MUST stay 4s, never multiplied by 1.5x
      });
    } catch (e) {
      retryErr = e;
    }
    assert.ok(retryErr instanceof AbuseGuardError);
    assert.equal(retryErr.statusCode, 429);
    assert.equal(retryErr.retryAfterSec, 4, `Expected remaining 4s without 1.5x extension, got ${retryErr.retryAfterSec}s`);

    // Unrelated scope (chat_message) MUST NOT be blocked by publish's automatic cooldown
    const otherScopeRes = await enforceAbuseGuard(db, {
      scope: 'chat_message',
      user,
      strict: true,
      nowMs: t0 + 1500
    });
    assert.equal(otherScopeRes.allowed, true);

    // Client cooldown store isolates scopes too (draft_save does NOT poison global or chat_message)
    clearAllActionCooldowns();
    recordActionCooldown({ scope: 'draft_save', retryAfterSec: 12, reason: 'Brief draft pause' });
    assert.equal(getActionCooldown('draft_save').active, true);
    assert.equal(getActionCooldown('global').active, false);
    assert.equal(getActionCooldown('chat_message').active, false);
    assert.equal(getAnyActiveCooldown().active, true);
    assert.equal(getAnyActiveCooldown().scope, 'draft_save');
    clearAllActionCooldowns();

    // Auto-free legacy 24h D1 lockouts (>3m since last strike -> immediately freed!)
    sqlite
      .prepare(
        `UPDATE abuse_strikes
         SET last_strike_at = ?, cooldown_until = ?
         WHERE actor_key = ?`
      )
      .run(
        new Date(t0 - 10 * 60 * 1000).toISOString(),
        new Date(t0 + 23 * 3600 * 1000).toISOString(),
        'user:u-abuser'
      );
    const legacyRow = await db.get('SELECT * FROM abuse_strikes WHERE actor_key = ?', ['user:u-abuser']);
    assert.equal(computeEffectiveAutoCooldownSec(legacyRow, t0), 0);
    const freedRes = await enforceAbuseGuard(db, {
      scope: 'publish',
      user,
      strict: true,
      nowMs: t0
    });
    assert.equal(freedRes.allowed, true, 'Legacy 24h lockout from >3m ago must be freed immediately');

    // MCP agent strikes in `mcp:<userId>` NEVER spill onto the human's `user:<userId>` UI
    await recordAbuseStrike(db, {
      actorKey: 'mcp:u-abuser',
      actorType: 'agent',
      userId: 'u-abuser',
      scope: 'publish',
      reason: 'Busy paired agent',
      nowMs: t0
    });
    const humanUnaffected = await enforceAbuseGuard(db, {
      scope: 'publish',
      user,
      strict: true,
      nowMs: t0 + 3000
    });
    assert.equal(humanUnaffected.allowed, true, 'MCP cooldown must not block human UI');

    // Strike decay check (-1 strike every 30m)
    await adminClearAbuseActor(db, { actorKey: 'user:u-abuser' });
    await recordAbuseStrike(db, {
      actorKey: 'user:u-abuser',
      userId: 'u-abuser',
      username: 'spammer',
      scope: 'publish',
      reason: 'Decay test',
      nowMs: t0
    });
    const row1 = await db.get('SELECT * FROM abuse_strikes WHERE actor_key = ?', ['user:u-abuser']);
    assert.equal(computeDecayedStrikes(row1, t0 + 30 * 60 * 1000 + 1000), 0);

    // Push to Level 2 (15 strikes), advance past 3m cooldown -> requires 428 Micro-PoW
    await recordAbuseStrike(db, {
      actorKey: 'user:u-abuser',
      userId: 'u-abuser',
      scope: 'publish',
      severity: LEVEL2_STRIKE_THRESHOLD - 1,
      nowMs: t0
    });
    const afterCooldown = t0 + 200_000;
    let powErr;
    try {
      await enforceAbuseGuard(db, {
        scope: 'land_settings',
        user,
        secret: 'test-sec',
        strict: true,
        powDifficultyOverride: 10,
        nowMs: afterCooldown
      });
    } catch (e) {
      powErr = e;
    }
    assert.ok(powErr instanceof AbuseGuardError);
    assert.equal(powErr.statusCode, 428);
    assert.equal(powErr.code, 'POW_REQUIRED');
    assert.ok(powErr.powChallenge?.token);

    // Solve with browser solver -> succeeds once
    const solved = await solveAbusePowChallenge(powErr.powChallenge);
    const fakeReq = {
      headers: {
        'x-abuse-pow-token': solved.token,
        'x-abuse-pow-nonce': solved.nonce
      }
    };
    const passRes = await enforceAbuseGuard(db, {
      scope: 'land_settings',
      user,
      req: fakeReq,
      secret: 'test-sec',
      strict: true,
      powDifficultyOverride: 10,
      nowMs: afterCooldown + 500
    });
    assert.equal(passRes.allowed, true);

    // Replaying exact same solved PoW token+nonce is strictly rejected
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'land_settings',
          user,
          req: fakeReq,
          secret: 'test-sec',
          strict: true,
          powDifficultyOverride: 10,
          nowMs: afterCooldown + 5000
        }),
      (err) => err instanceof AbuseGuardError && err.statusCode === 428
    );

    // Push to Level 3 (30 strikes -> ticker suppressed, NO 24h land_create lockout!)
    await recordAbuseStrike(db, {
      actorKey: 'user:u-abuser',
      userId: 'u-abuser',
      scope: 'publish',
      severity: LEVEL3_STRIKE_THRESHOLD - LEVEL2_STRIKE_THRESHOLD,
      nowMs: afterCooldown
    });
    const suppressedSet = await getTickerSuppressedUserIds(db, afterCooldown + 1000);
    assert.equal(suppressedSet.has('u-abuser'), true);

    // Insert sculpture for u-abuser and another clean user; verify Live Activity Ticker suppresses u-abuser
    seedUser(sqlite, { id: 'u-clean', email: 'clean@test.local', username: 'cleanartist', createdAt: oldDate });
    const insertSculpture = sqlite.prepare(
      `INSERT INTO sculptures (
         id, title, description, creator_sub, creator_name, creator_email, recipient_address,
         lat, lng, parcel_id, geohash, place_name, voxels_json, voxel_count,
         pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
         ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
         royalty_receiver, hidden, terms_accepted_version, created_at
       ) VALUES (?, ?, 'A nice clean 3D sculpture here', ?, ?, ?, ?, 37.77, -122.42, 'GLAND-9Q8YYK8Y', '9q8yyk8y', 'SF', '[]', 1, 90, '{}', 'hash1', 'cid1', 'cid2', 'cid3', 'https://ipfs.local', 46630, 'Robinhood Testnet', '0x0000000000000000000000000000000000000001', ?, ?, '0x0000000000000000000000000000000000000002', 0, 'v5', ?)`
    );
    insertSculpture.run(
      'sc-abuser',
      'Troll Art',
      'u-abuser',
      'spammer',
      'abuser@test.local',
      '0x1111111111111111111111111111111111111111',
      '1',
      '0xtx1',
      new Date(afterCooldown).toISOString()
    );
    insertSculpture.run(
      'sc-clean',
      'Clean Art',
      'u-clean',
      'cleanartist',
      'clean@test.local',
      '0x2222222222222222222222222222222222222222',
      '2',
      '0xtx2',
      new Date(afterCooldown).toISOString()
    );

    const feed = await queryPublicActivityFeed(db, { limit: 20 });
    assert.ok(feed.some((e) => e.sculptureId === 'sc-clean'), 'Clean artist should appear on ticker');
    assert.ok(!feed.some((e) => e.sculptureId === 'sc-abuser'), 'Level 3 abuser should be suppressed from ticker');

    // Level 3 NO LONGER hard-blocks land_create for 24h; instead asks for quick PoW (428)
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'land_create',
          user,
          strict: true,
          powDifficultyOverride: 10,
          nowMs: afterCooldown + 200_000
        }),
      (err) => err instanceof AbuseGuardError && err.statusCode === 428 && err.code === 'POW_REQUIRED'
    );

    // Admin manual mute on `user:u-abuser` still blocks their isolated `mcp:u-abuser` agent too
    await adminMuteAbuseActor(db, {
      actorKey: 'user:u-abuser',
      durationHours: 24,
      suppressTicker: true,
      nowMs: afterCooldown + 200_000
    });
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'publish',
          user,
          actorKeyPrefix: 'mcp',
          strict: true,
          nowMs: afterCooldown + 201_000
        }),
      (err) => err instanceof AbuseGuardError && err.statusCode === 429 && err.scope === 'global'
    );

    // Prune helper runs cleanly
    const pruned = await pruneExpiredAbuseRecords(db, afterCooldown + 10 * 86400 * 1000);
    assert.equal(pruned.ok, true);
  });

  test('enforces Layer 4 new-account trust ramp (10x relaxed new-account burst + Passkey graduation) and dual-key IP Sybil tracking', async () => {
    const { sqlite, db } = createMemoryDb();
    const freshNow = new Date().toISOString();
    seedUser(sqlite, { id: 'u-new1', email: 'new1@test.local', username: 'newbie1', createdAt: freshNow });
    seedUser(sqlite, { id: 'u-new2', email: 'new2@test.local', username: 'newbie2', createdAt: freshNow });

    const trustBefore = await computeAccountTrust(db, { id: 'u-new1', created_at: freshNow });
    assert.equal(trustBefore.tier, 'new');

    // Enrolling a Passkey immediately graduates new account to trusted
    sqlite
      .prepare(
        `INSERT INTO user_passkeys (id, user_id, credential_id, public_key_spki_b64, device_label, created_at)
         VALUES ('pk1', 'u-new1', 'cred1', 'spki1', 'Phone', ?)`
      )
      .run(freshNow);
    const trustAfter = await computeAccountTrust(db, { id: 'u-new1', created_at: freshNow });
    assert.equal(trustAfter.tier, 'trusted');
    assert.equal(trustAfter.hasPasskey, true);

    // Dual-key IP Sybil test: new2 has relaxed new-account burst limit of 10 on land_create (5s min spacing)
    const t0 = Math.floor(Date.now() / 600_000) * 600_000 + 10_000;
    const sharedIpReq = { headers: { 'cf-connecting-ip': '198.51.100.42' } };
    for (let i = 0; i < ABUSE_BUDGETS.land_create.newAccountBurstMax; i += 1) {
      await enforceAbuseGuard(db, {
        scope: 'land_create',
        user: { id: 'u-new2', created_at: freshNow },
        req: sharedIpReq,
        strict: true,
        nowMs: t0 + i * 6000
      });
    }
    await assert.rejects(
      () =>
        enforceAbuseGuard(db, {
          scope: 'land_create',
          user: { id: 'u-new2', created_at: freshNow },
          req: sharedIpReq,
          strict: true,
          nowMs: t0 + ABUSE_BUDGETS.land_create.newAccountBurstMax * 6000
        }),
      (err) => err instanceof AbuseGuardError && err.statusCode === 429
    );

    // Direct PoW challenge verification rejects forged signature
    const chal = await issuePowChallenge({ actorKey: 'user:u-new1', scope: 'publish', difficultyBits: 8, secret: 's1' });
    const badVerify = await verifyPowResponse(db, {
      token: `${chal.token.split('.')[0]}.deadbeef`,
      nonce: '0',
      expectedActorKey: 'user:u-new1',
      expectedScope: 'publish',
      secret: 's1'
    });
    assert.equal(badVerify.ok, false);
  });
});

describe('Express + Cloudflare Worker Parity & Phase 3 Admin Visibility', () => {
  const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-sec-test-'));
  let server;
  let baseUrl;
  let userToken;
  let adminToken;
  let userId;

  before(async () => {
    process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'sec.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    const { createAppServer } = await import('../server/index.mjs');
    const created = createAppServer({ strictAbuseGuard: true, powDifficultyOverride: 10 });
    server = created.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devProfile: { email: 'creator@sec.test', name: 'Creator' } })
    });
    const loginBody = await loginRes.json();
    userToken = loginBody.token;
    userId = loginBody.user.id;

    const adminRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devProfile: { email: 'admin@graffiland.local', name: 'Admin' } })
    });
    adminToken = (await adminRes.json()).token;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(testTmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows sqlite lock
    }
  });

  test('Express enforces strict profile/text policy strikes, Retry-After 429s, and Admin clear/mute endpoints', async () => {
    // Send policy-violating bio -> 400 + records strike & sets active 15s cooldown
    const badBioRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ username: 'sec_creator', bio: 'Get fr33 crypt0 at scam.xyz' })
    });
    assert.equal(badBioRes.status, 400);

    // Immediate next profile save hits gentle 429 cooldown (5s <= Retry-After <= 180s)
    const throttledRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ username: 'sec_creator', bio: 'Clean bio now' })
    });
    assert.equal(throttledRes.status, 429);
    const expressRetry = Number(throttledRes.headers.get('Retry-After'));
    assert.ok(expressRetry >= 1 && expressRetry <= MAX_COOLDOWN_SECONDS, `Expected gentle Retry-After <= 180s, got ${expressRetry}`);
    const throttledBody = await throttledRes.json();
    assert.equal(throttledBody.code, 'ABUSE_COOLDOWN');

    // Admin inspects /api/admin/abuse -> sees flagged user
    const abuseRes = await fetch(`${baseUrl}/api/admin/abuse`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(abuseRes.status, 200);
    const abuseData = await abuseRes.json();
    assert.ok(abuseData.actors.some((a) => a.actorKey === `user:${userId}`));

    // Admin mutes actor -> level 3 + tickerSuppressed
    const muteRes = await fetch(`${baseUrl}/api/admin/abuse/mute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ actorKey: `user:${userId}`, durationHours: 24, suppressTicker: true })
    });
    assert.equal(muteRes.status, 200);
    assert.equal((await muteRes.json()).tickerSuppressed, true);

    // Admin clears actor -> profile save immediately works again!
    const clearRes = await fetch(`${baseUrl}/api/admin/abuse/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ actorKey: `user:${userId}`, note: 'False positive cleared' })
    });
    assert.equal(clearRes.status, 200);

    const okRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ username: 'sec_creator', bio: 'Clean bio now' })
    });
    assert.equal(okRes.status, 200);
  });

  test('Cloudflare Worker exposes PoW/Retry-After CORS headers, enforces strict AbuseGuard, and serves /api/admin/abuse', async () => {
    const worker = (await import('../worker/src/index.js')).default;
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
    sqlite.exec(fs.readFileSync(new URL('../worker/migrations/0015_abuse_strikes.sql', import.meta.url), 'utf8'));
    const prepare = (sql) => {
      let params = [];
      const stmt = {
        bind: (...p) => {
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
    };
    const env = {
      DB: { prepare },
      ALLOW_DEV_GOOGLE_AUTH: 'true',
      SESSION_SECRET: 'worker-sec-test-session-secret',
      WALLET_ENCRYPTION_KEY: 'worker-sec-test-wallet-key',
      ABUSE_GUARD_SECRET: 'worker-sec-test-abuse-secret',
      ABUSE_GUARD_STRICT: '1',
      ABUSE_POW_DIFFICULTY_OVERRIDE: '10',
      ADMIN_EMAILS: 'admin@graffiland.local'
    };

    // Check CORS preflight headers allow X-Abuse-Pow-Token, X-Abuse-Pow-Nonce and expose Retry-After
    const optRes = await worker.fetch(
      new Request('https://api.spray.land/api/profile', {
        method: 'OPTIONS',
        headers: { Origin: 'https://spray.land' }
      }),
      env
    );
    assert.match(optRes.headers.get('Access-Control-Allow-Headers') || '', /X-Abuse-Pow-Token/);
    assert.match(optRes.headers.get('Access-Control-Allow-Headers') || '', /X-Abuse-Pow-Nonce/);
    assert.match(optRes.headers.get('Access-Control-Expose-Headers') || '', /Retry-After/);

    // Sign in regular user + admin in Worker
    const uLogin = await worker.fetch(
      new Request('https://api.spray.land/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ devProfile: { email: 'wuser@sec.test', name: 'WUser' } })
      }),
      env
    );
    const uData = await uLogin.json();
    const aLogin = await worker.fetch(
      new Request('https://api.spray.land/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.78' },
        body: JSON.stringify({ devProfile: { email: 'admin@graffiland.local', name: 'WAdmin' } })
      }),
      env
    );
    const aData = await aLogin.json();

    // Policy violation on profile triggers strike -> immediate retry gets 429 + Retry-After
    const wBad = await worker.fetch(
      new Request('https://api.spray.land/api/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${uData.token}`,
          'CF-Connecting-IP': '198.51.100.77'
        },
        body: JSON.stringify({ username: 'w_creator', bio: 'Win a free crypto airdrop at scam.xyz' })
      }),
      env
    );
    assert.equal(wBad.status, 400);

    const w429 = await worker.fetch(
      new Request('https://api.spray.land/api/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${uData.token}`,
          'CF-Connecting-IP': '198.51.100.77'
        },
        body: JSON.stringify({ username: 'w_creator', bio: 'Clean bio' })
      }),
      env
    );
    assert.equal(w429.status, 429);
    const workerRetry = Number(w429.headers.get('Retry-After'));
    assert.ok(workerRetry >= 1 && workerRetry <= MAX_COOLDOWN_SECONDS, `Expected gentle Retry-After <= 180s, got ${workerRetry}`);

    // Verify read-only pin handshakes (/pins/owner-seal, /pins/challenge, /pins/unlock) never trip chat_admin 429s
    for (let i = 0; i < 6; i += 1) {
      const pinRes = await worker.fetch(
        new Request('https://api.spray.land/api/sculptures/nonexistent-sc/pins/owner-seal', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${uData.token}`,
            'CF-Connecting-IP': '198.51.100.77'
          },
          body: JSON.stringify({})
        }),
        env
      );
      assert.notEqual(pinRes.status, 429, 'Read-only pin owner-seal must not trigger 429 rate limits');
    }

    // Admin fetches /api/admin/abuse and clears actor in Worker
    const wAbuse = await worker.fetch(
      new Request('https://api.spray.land/api/admin/abuse', {
        headers: { Authorization: `Bearer ${aData.token}` }
      }),
      env
    );
    assert.equal(wAbuse.status, 200);
    const wReport = await wAbuse.json();
    assert.ok(wReport.actors.some((a) => a.actorKey === `user:${uData.user.id}`));

    const wClear = await worker.fetch(
      new Request('https://api.spray.land/api/admin/abuse/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aData.token}` },
        body: JSON.stringify({ actorKey: `user:${uData.user.id}` })
      }),
      env
    );
    assert.equal(wClear.status, 200);
  });

  test('Phase 3 AdminPanel renders Abuse Guard card and executes Clear Strikes & Mute 24h controls', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    let clearedActor = '';
    let mutedActor = '';
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s.endsWith('/api/admin/sculptures')) {
        return new Response(JSON.stringify({ sculptures: [] }), { status: 200 });
      }
      if (s.endsWith('/api/admin/metrics')) {
        return new Response(JSON.stringify({ status: 'healthy', counts: {}, recentAlerts: [] }), { status: 200 });
      }
      if (s.endsWith('/api/admin/abuse')) {
        return new Response(
          JSON.stringify({
            summary: {
              activeThrottledCount: 1,
              level1Count: 0,
              level2Count: 0,
              level3Count: 1,
              tickerSuppressedCount: 1,
              totalStrikes24h: 6,
              powSolved24h: 2
            },
            actors: [
              {
                actorKey: 'user:u-troll',
                actorType: 'user',
                userId: 'u-troll',
                username: 'troll99',
                email: 'troll@test.local',
                effectiveStrikes: 5,
                level: 3,
                cooldownRemainingSec: 3500,
                tickerSuppressed: true,
                lastScope: 'chat_message',
                lastReason: 'Chat burst exceeded'
              }
            ],
            recentEvents: []
          }),
          { status: 200 }
        );
      }
      if (s.endsWith('/api/admin/abuse/clear')) {
        clearedActor = JSON.parse(init.body || '{}').actorKey;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (s.endsWith('/api/admin/abuse/mute')) {
        mutedActor = JSON.parse(init.body || '{}').actorKey;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    let localTmpDir = '';
    try {
      const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
      localTmpDir = fs.mkdtempSync(path.join(rootDir, '.tmp-sec-jsx-'));
      const bundleOut = path.join(localTmpDir, 'AdminPanel.bundle.mjs');
      await esbuild.build({
        entryPoints: [path.join(rootDir, 'client/src/components/AdminPanel.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        loader: { '.svg': 'dataurl' },
        define: { 'import.meta.env': '{}' },
        outfile: bundleOut
      });
      const { default: AdminPanel } = await import(pathToFileURL(bundleOut).href);
      const container = dom.window.document.getElementById('root');
      const root = createRoot(container);
      await act(async () => {
        root.render(
          React.createElement(AdminPanel, {
            user: { id: 'admin-1', email: 'admin@graffiland.local', isAdmin: true },
            config: { chain: { network: { name: 'Robinhood Testnet', chainId: 46630 } }, ipfsProvider: 'pinata' },
            onModerationChange: () => {},
            onSelectSculpture: () => {}
          })
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });

      const card = container.querySelector('[data-testid="admin-abuse-guard-card"]');
      assert.ok(card, 'AdminPanel should render the Abuse Guard card');
      assert.match(card.textContent || '', /@troll99/);
      assert.match(card.textContent || '', /L3 · 5 strikes/);
      assert.match(card.textContent || '', /Suppressed/);

      const clearBtn = container.querySelector('[data-testid="admin-abuse-clear-user:u-troll"]');
      assert.ok(clearBtn);
      await act(async () => {
        clearBtn.click();
      });
      assert.equal(clearedActor, 'user:u-troll');

      const muteBtn = container.querySelector('[data-testid="admin-abuse-mute-user:u-troll"]');
      assert.ok(muteBtn);
      await act(async () => {
        muteBtn.click();
      });
      assert.equal(mutedActor, 'user:u-troll');

      await act(async () => {
        root.unmount();
      });
    } finally {
      globalThis.fetch = origFetch;
      dom.window.close();
      if (localTmpDir) {
        try {
          fs.rmSync(localTmpDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup lock
        }
      }
    }
  });

  test('Phase 3 unit report lists active actors after admin mute and clears cleanly', async () => {
    const { db } = createMemoryDb();
    await adminMuteAbuseActor(db, { actorKey: 'user:u-z', durationHours: 12, suppressTicker: true });
    const rep1 = await listAdminAbuseReport(db);
    assert.equal(rep1.summary.level3Count, 1);
    assert.equal(rep1.summary.tickerSuppressedCount, 1);
    await adminClearAbuseActor(db, { actorKey: 'user:u-z' });
    const rep2 = await listAdminAbuseReport(db);
    assert.equal(rep2.summary.level3Count, 0);
    assert.equal(rep2.summary.tickerSuppressedCount, 0);
  });
});
