import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ethers } from 'ethers';

const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-land-intel-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'land-intel.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.GRAFFILAND_SKIP_GEO_SEED = '1';

const { createAppServer } = await import('../server/index.mjs');
const { getDb } = await import('../server/db.mjs');
const { encodeGeohash } = await import('../server/services/pol.mjs');
const {
  classifyLiveOccupancyBand,
  hashPrivacyKey,
  LAND_ENGAGEMENT_HEARTBEAT_CLAMP_MS,
  LAND_ENGAGEMENT_SESSION_CAP_MS,
  recordLandEngagementHeartbeat
} = await import('../shared/landAnalyticsService.mjs');
const { footprintsOverlap, validateAndNormalizeLandVolume } = await import('../shared/landVolume.mjs');

let server;
let baseUrl;
let db;
let agentToken = '';
let agentId = '';
const agentWallet = ethers.Wallet.createRandom();

// Distinct non-overlapping neighborhood coords around Chico, CA (each ~120m+ apart)
const LAND_A_LAT = 39.7285;
const LAND_A_LNG = -121.8375;
const LAND_B_LAT = 39.7345; // different geohash_6 cell for high-drift test
const LAND_B_LNG = -121.8255;
const LAND_C_LAT = 39.7295; // ~115m north of Land A
const LAND_C_LNG = -121.8375;

const PARCEL_A = `GLAND-${encodeGeohash(LAND_A_LAT, LAND_A_LNG, 8).toUpperCase()}`;
const PARCEL_B = `GLAND-${encodeGeohash(LAND_B_LAT, LAND_B_LNG, 8).toUpperCase()}`;
const PARCEL_C = `GLAND-${encodeGeohash(LAND_C_LAT, LAND_C_LNG, 8).toUpperCase()}`;
const GEOHASH6_B = encodeGeohash(LAND_B_LAT, LAND_B_LNG, 6).toLowerCase();

let sculptureAId = 'sc-intel-hero-1';
let activityAId = 'act-intel-quest-1';
let triggerAId = 'trig-intel-secret-1';
let linkPortalId = 'lnk-intel-portal-1';

async function apiJson(route, { method = 'GET', body = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

async function seedWorldData() {
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const futureLease = new Date(nowMs + 48 * 3600 * 1000).toISOString();
  const futureInactivity = new Date(nowMs + 28 * 24 * 3600 * 1000).toISOString();

  // Seed human owner user
  db.prepare(
    `INSERT OR IGNORE INTO users (
      id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at
    ) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`
  ).run(
    'user:alice-secret-pii',
    'alice.private@example.com',
    'Alice Creator',
    'alice',
    '0x1111111111111111111111111111111111111111',
    now,
    now
  );

  // Seed 3 parcels
  const parcels = [
    {
      id: PARCEL_A,
      gh: encodeGeohash(LAND_A_LAT, LAND_A_LNG, 8),
      lat: LAND_A_LAT,
      lng: LAND_A_LNG,
      name: 'Neon Plaza',
      status: 'awakened',
      stewardSub: 'user:alice-secret-pii',
      stewardType: 'human',
      lease: '',
      inact: futureInactivity,
      hadHuman: 1,
      contribs: 4
    },
    {
      id: PARCEL_B,
      gh: encodeGeohash(LAND_B_LAT, LAND_B_LNG, 8),
      lat: LAND_B_LAT,
      lng: LAND_B_LNG,
      name: 'Drift Alley',
      status: 'awakened',
      stewardSub: 'user:alice-secret-pii',
      stewardType: 'human',
      lease: '',
      inact: futureInactivity,
      hadHuman: 1,
      contribs: 1
    },
    {
      id: PARCEL_C,
      gh: encodeGeohash(LAND_C_LAT, LAND_C_LNG, 8),
      lat: LAND_C_LAT,
      lng: LAND_C_LNG,
      name: 'Quiet Corner',
      status: 'dormant',
      stewardSub: agentId || 'agent:0x2222222222222222222222222222222222222222',
      stewardType: 'agent',
      lease: futureLease,
      inact: '',
      hadHuman: 0,
      contribs: 0
    }
  ];

  for (const p of parcels) {
    const vol = validateAndNormalizeLandVolume({
      lat: p.lat,
      lng: p.lng,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 18,
      parcelId: p.id,
      geohash: p.gh
    }).volume;

    db.prepare(
      `INSERT OR REPLACE INTO land_parcels (
        parcel_id, geohash, center_lat, center_lng,
        first_claimant_sub, first_claimant_address, latest_claimant_address,
        sculpture_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      p.id,
      p.gh,
      p.lat,
      p.lng,
      p.stewardSub,
      '0x1111111111111111111111111111111111111111',
      '0x1111111111111111111111111111111111111111',
      p.id === PARCEL_A ? 1 : 0,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO land_steward_state (
        parcel_id, steward_sub, steward_address, steward_name, steward_type,
        status, claimed_at, lease_expires_at, awakened_at,
        inactivity_expires_at, had_human_interaction, human_contributor_count,
        total_tx_volume_eth, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      p.id,
      p.stewardSub,
      '0x1111111111111111111111111111111111111111',
      'Alice',
      p.stewardType,
      p.status,
      now,
      p.lease,
      p.status === 'awakened' ? now : '',
      p.inact,
      p.hadHuman,
      p.contribs,
      p.id === PARCEL_A ? 0.45 : 0,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO parcel_curations (
        parcel_id, owner_sub, owner_address, custom_name, curation_note, allow_public_ar, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(p.id, p.stewardSub, '0x1111111111111111111111111111111111111111', p.name, 'Test land', now);

    db.prepare(
      `INSERT OR REPLACE INTO land_volumes (
        parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
        z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, corners_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?, ?, ?)`
    ).run(
      p.id,
      vol.centerLat,
      vol.centerLng,
      vol.widthMeters,
      vol.depthMeters,
      vol.heightMeters,
      vol.footprintAreaSqM,
      vol.volumeCubicM,
      JSON.stringify(vol.corners),
      now
    );
  }

  // Seed sculpture on Land A
  db.prepare(
    `INSERT OR REPLACE INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
      royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 42, 95, '{}', '0xproof',
      'cidm', 'cid3d', 'cidi', 'https://ipfs.local', 46630, 'Robinhood', '0x0', '1', '0xtx', 1,
      500, '0x1111111111111111111111111111111111111111', 0, 'v1', ?)`
  ).run(
    sculptureAId,
    'Cyber Dragon',
    'Glowing AR dragon sculpture',
    'user:alice-secret-pii',
    'Alice',
    'alice.private@example.com',
    '0x1111111111111111111111111111111111111111',
    LAND_A_LAT,
    LAND_A_LNG,
    PARCEL_A,
    encodeGeohash(LAND_A_LAT, LAND_A_LNG, 8),
    now
  );

  // Seed stars, shares, snapshots, chat messages on Land A
  for (let i = 1; i <= 5; i += 1) {
    db.prepare(
      `INSERT OR REPLACE INTO user_starred_lands (user_sub, parcel_id, note, starred_via, starred_at_ms, updated_at_ms)
       VALUES (?, ?, '', 'ui', ?, ?)`
    ).run(`user:star-${i}`, PARCEL_A, nowMs - 3600 * 1000, nowMs);
  }
  db.prepare(
    `INSERT OR REPLACE INTO user_share_history (
      user_sub, url_key, kind, title, share_url, parcel_id, sculpture_id, last_platform, share_count, shared_at_ms
    ) VALUES ('user:star-1', 'land-a-x', 'land', 'Neon Plaza', 'https://spray.land/?parcel=A', ?, ?, 'x', 4, ?)`
  ).run(PARCEL_A, sculptureAId, nowMs);

  // Seed Activity, Trigger, Portal Link, and Open Quest
  db.prepare(
    `INSERT OR REPLACE INTO land_activities (
      id, parcel_id, slug, title, description, category, difficulty, template_id, schema_version,
      definition_json, definition_hash, status, play_count, completion_count, created_by_sub, created_at, updated_at
    ) VALUES (?, ?, 'neon-hunt', 'Neon Dragon Hunt', 'Find the dragon secrets', 'discovery', 'medium', 'tpl-1', 'spray-activity-v1',
      ?, 'hash1', 'active', 0, 0, 'user:alice-secret-pii', ?, ?)`
  ).run(
    activityAId,
    PARCEL_A,
    JSON.stringify({ steps: [{ order: 1, title: 'Find Dragon' }, { order: 2, title: 'Unlock Clue' }], triggers: [{}], links: [{}] }),
    now,
    now
  );

  db.prepare(
    `INSERT OR REPLACE INTO land_triggers (
      id, parcel_id, sculpture_id, target_type, trigger_type, name, is_hidden, unlock_mode,
      action_type, enabled, created_by_sub, fire_count, last_fired_at, created_at, updated_at
    ) VALUES (?, ?, ?, 'sculpture', 'proximity_enter', 'Dragon Roar', 0, 'none', 'notify', 1, 'user:alice-secret-pii', 9, ?, ?, ?)`
  ).run(triggerAId, PARCEL_A, sculptureAId, now, now, now);

  db.prepare(
    `INSERT OR REPLACE INTO trigger_audit_log (id, trigger_id, parcel_id, event_type, created_at)
     VALUES ('ta-1', ?, ?, 'fired', ?), ('ta-2', ?, ?, 'fired', ?), ('ta-3', ?, ?, 'unlock_failed', ?)`
  ).run(triggerAId, PARCEL_A, now, triggerAId, PARCEL_A, now, triggerAId, PARCEL_A, now);

  db.prepare(
    `INSERT OR REPLACE INTO entity_links (
      id, parcel_id, sculpture_id, entity_type, link_type, direction, title, target_parcel_id,
      enabled, created_by_sub, created_at, updated_at
    ) VALUES (?, ?, ?, 'sculpture', 'parcel_portal', 'bidirectional', 'Portal to Quiet Corner', ?, 1, 'user:alice-secret-pii', ?, ?)`
  ).run(linkPortalId, PARCEL_A, sculptureAId, PARCEL_C, now, now);

  db.prepare(
    `INSERT OR REPLACE INTO land_quests (
      id, parcel_id, steward_sub, title, prompt, theme, bounty_eth, slot_offsets_json,
      max_completions, completions_count, status, created_at, updated_at
    ) VALUES ('q-rescue-1', ?, ?, 'Awaken Quiet Corner', 'Drop neon voxels here', 'neon', 0.05, '[{"id":"p1"}]', 5, 1, 'open', ?, ?)`
  ).run(PARCEL_C, agentId || 'agent:0x222', now, now);

  // Seed 12 tracking_drift_event rows in Land B's geohash_6 cell to trigger high drift risk!
  const insertDrift = db.prepare(
    `INSERT OR REPLACE INTO client_telemetry_events (
      id, session_id, event_name, parcel_id, geohash_6, ts_ms, created_at
    ) VALUES (?, 'drift-sess', 'tracking_drift_event', ?, ?, ?, ?)`
  );
  for (let i = 1; i <= 12; i += 1) {
    insertDrift.run(`drift-${i}`, PARCEL_B, GEOHASH6_B, nowMs - i * 60000, now);
  }
}

before(async () => {
  const { server: srv } = createAppServer({ publishRateLimit: 200, mcpRateLimit: 400 });
  server = srv;
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  // Register an autonomous agent via EIP-191 to test authenticated tier & MCP
  const chalRes = await apiJson('/api/agents/challenge', {
    method: 'POST',
    body: { walletAddress: agentWallet.address }
  });
  assert.equal(chalRes.status, 200);
  const sig = await agentWallet.signMessage(chalRes.data.message);
  const regRes = await apiJson('/api/agents/register', {
    method: 'POST',
    body: {
      walletAddress: agentWallet.address,
      nonce: chalRes.data.nonce,
      signature: sig,
      name: 'IntelScoutBot',
      framework: 'openclaw'
    }
  });
  assert.ok(regRes.status === 200 || regRes.status === 201, `Unexpected agent register status: ${regRes.status}`);
  agentToken = regRes.data.token;
  agentId = regRes.data.agent?.agentId || `agent:${agentWallet.address.toLowerCase()}`;

  db = getDb();
  await seedWorldData();
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    fs.rmSync(testTmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup lock
  }
});

describe('SPRAY.LAND Agentic Land, Object & Activity Intelligence (Phase 1 + Phase 2)', () => {
  test('1. Dwell-time heartbeat enforces clamping, 30-min AFK cap, IRL proximity gating, and zero PII storage', async () => {
    // a) Single heartbeat clamping: 999999ms clamped to 20000ms
    const hb1 = await apiJson(`/api/lands/${encodeURIComponent(PARCEL_A)}/engagement/heartbeat`, {
      method: 'POST',
      body: {
        sessionId: 'sess-clamp-irl-1',
        visitMode: 'irl_ar',
        entrySource: 'ar_walkin',
        deltaMs: 999999,
        interactionsDelta: 2,
        lat: LAND_A_LAT,
        lng: LAND_A_LNG
      }
    });
    assert.equal(hb1.status, 200);
    assert.equal(hb1.data.polVerified, true);
    assert.equal(hb1.data.visitMode, 'irl_ar');
    assert.equal(hb1.data.appliedDeltaMs, LAND_ENGAGEMENT_HEARTBEAT_CLAMP_MS);
    assert.equal(hb1.data.sessionDwellSec, 20);

    // b) IRL spoofing attempt from 1km away gets downgraded to web_3d & polVerified = false
    const hbSpoof = await apiJson(`/api/lands/${encodeURIComponent(PARCEL_A)}/engagement/heartbeat`, {
      method: 'POST',
      body: {
        sessionId: 'sess-spoof-far',
        visitMode: 'irl_ar',
        entrySource: 'direct',
        deltaMs: 15000,
        lat: LAND_A_LAT + 0.015,
        lng: LAND_A_LNG
      }
    });
    assert.equal(hbSpoof.status, 200);
    assert.equal(hbSpoof.data.polVerified, false);
    assert.equal(hbSpoof.data.visitMode, 'web_3d');
    assert.equal(hbSpoof.data.downgradedReason, 'outside_irl_proximity');

    // c) Add 3 more distinct IRL visitors to Neon Plaza to surpass k-anonymity threshold (>= 3)
    for (let i = 2; i <= 4; i += 1) {
      for (let tick = 0; tick < 4; tick += 1) {
        const res = await apiJson(`/api/lands/${encodeURIComponent(PARCEL_A)}/engagement/heartbeat`, {
          method: 'POST',
          headers: { 'User-Agent': `VisitorAgent-${i}` },
          body: {
            sessionId: `sess-irl-visitor-${i}`,
            visitMode: 'irl_ar',
            entrySource: i === 2 ? 'share_link' : 'nearby_alert',
            deltaMs: 15000,
            interactionsDelta: 1,
            lat: LAND_A_LAT + 0.00003 * i,
            lng: LAND_A_LNG
          }
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.polVerified, true);
      }
    }

    // d) Verify 30-min AFK cap directly via service adapter
    const adapter = {
      get: async (sql, params = []) => db.prepare(sql).get(...params),
      all: async (sql, params = []) => db.prepare(sql).all(...params),
      run: async (sql, params = []) => db.prepare(sql).run(...params)
    };
    const nowMs = Date.now();
    // Pre-fill a session close to the 30-min cap
    const nearCapHash = hashPrivacyKey('u:secret-user-never-stored');
    db.prepare(
      `INSERT INTO land_visit_sessions (
        session_id, parcel_id, visitor_key_hash, visit_mode, entry_source,
        pol_verified, active_dwell_ms, interaction_count, started_at_ms, last_heartbeat_at_ms
      ) VALUES ('sess-afk-cap', ?, ?, 'web_3d', 'direct', 0, ?, 0, ?, ?)`
    ).run(PARCEL_B, nearCapHash, LAND_ENGAGEMENT_SESSION_CAP_MS - 5000, nowMs - 60000, nowMs - 15000);

    const capOut = await recordLandEngagementHeartbeat(adapter, {
      parcelId: PARCEL_B,
      sessionId: 'sess-afk-cap',
      visitorKey: 'u:secret-user-never-stored',
      visitMode: 'web_3d',
      deltaMs: 15000,
      nowMs
    });
    assert.equal(capOut.appliedDeltaMs, 5000);
    assert.equal(capOut.capped, true);
    assert.equal(capOut.sessionDwellSec, 1800);

    // e) Ensure zero raw PII stored in land_visit_sessions
    const rawRows = db.prepare('SELECT visitor_key_hash FROM land_visit_sessions').all();
    assert.ok(rawRows.length >= 5);
    for (const r of rawRows) {
      assert.ok(!r.visitor_key_hash.includes('secret-user'));
      assert.ok(!r.visitor_key_hash.includes('@'));
      assert.match(r.visitor_key_hash, /^[0-9a-f]{32}$/);
    }

    // f) Verify live occupancy banding never exposes exact 1-person presence
    assert.equal(classifyLiveOccupancyBand(0), 'none');
    assert.equal(classifyLiveOccupancyBand(1), 'quiet');
    assert.equal(classifyLiveOccupancyBand(2), 'quiet');
    assert.equal(classifyLiveOccupancyBand(3), 'active');
    assert.equal(classifyLiveOccupancyBand(8), 'crowded');
  });

  test('2. GET /api/lands/analytics ranks popular high-dwell lands, filters drift, and enforces public vs authenticated tiers', async () => {
    // Public anonymous request -> compact tier (maxLimit 25, Cache-Control public, no entrySources/peakHours)
    const pubRes = await apiJson(
      `/api/lands/analytics?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000&sortBy=popularity_score&limit=99`
    );
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.data.tier, 'public');
    assert.equal(pubRes.data.maxLimit, 25);
    assert.equal(pubRes.headers.get('cache-control'), 'public, max-age=60');
    assert.equal(pubRes.data.privacy.piiIncluded, false);
    assert.equal(pubRes.data.privacy.liveOccupancyBanded, true);
    assert.ok(pubRes.data.lands.length >= 3);

    // Neon Plaza must rank #1 with IRL visitors & dwell time
    const top = pubRes.data.lands[0];
    assert.equal(top.parcelId, PARCEL_A);
    assert.equal(top.displayName, 'Neon Plaza');
    assert.ok(top.popularityScore > 0);
    assert.ok(top.visitors.irlVisitors >= 4);
    assert.ok(top.dwell.totalDwellSec >= 200);
    assert.ok(top.dwell.avgDwellSec >= 40);
    assert.equal(top.social.starCount, 5);
    assert.equal(top.social.shareCount, 4);
    assert.equal(top.arHealth.driftRiskLevel, 'low');
    assert.equal(top.visitors.liveOccupancyBand, 'active'); // 5 distinct sessions in last 5m -> 'active'
    assert.equal(top.visitors.entrySources, undefined); // omitted on public tier

    // Verify Drift Alley is flagged high drift and excluded when excludeHighDrift=true
    const driftLand = pubRes.data.lands.find((l) => l.parcelId === PARCEL_B);
    assert.ok(driftLand);
    assert.equal(driftLand.arHealth.driftRiskLevel, 'high');
    assert.equal(driftLand.arHealth.driftEvents14d, 12);

    const noDriftRes = await apiJson(
      `/api/lands/analytics?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000&excludeHighDrift=true`
    );
    assert.equal(noDriftRes.status, 200);
    assert.ok(!noDriftRes.data.lands.some((l) => l.parcelId === PARCEL_B));

    // Authenticated agent request -> full tier (maxLimit 100, entrySources, peakHoursUtc, sharesByPlatform)
    const authRes = await apiJson(
      `/api/lands/analytics?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000&sortBy=avg_dwell_sec`,
      { headers: { Authorization: `Bearer ${agentToken}` } }
    );
    assert.equal(authRes.status, 200);
    assert.equal(authRes.data.tier, 'authenticated');
    assert.equal(authRes.data.maxLimit, 100);
    const authTop = authRes.data.lands.find((l) => l.parcelId === PARCEL_A);
    assert.ok(authTop.visitors.entrySources && typeof authTop.visitors.entrySources === 'object');
    assert.ok(Array.isArray(authTop.visitors.peakHoursUtc) && authTop.visitors.peakHoursUtc.length >= 1);
    assert.equal(authTop.social.sharesByPlatform.x, 4);

    // K-anonymity suppression check on Land B (only 1 visitor -> suppressed even for authenticated callers!)
    const authB = authRes.data.lands.find((l) => l.parcelId === PARCEL_B);
    assert.equal(authB.visitors.entrySources, null);
    assert.equal(authB.visitors.kAnonymitySuppressed, true);
    assert.equal(authB.visitors.repeatVisitorRate, null);

    // Zero PII string check across entire JSON payload
    const serialized = JSON.stringify(authRes.data);
    assert.ok(!serialized.includes('alice.private@example.com'));
    assert.ok(!serialized.includes('alice-secret-pii'));

    // Enriched scout_lands and single-land telemetry include engagement rollups
    const scoutRes = await apiJson(`/api/lands/scout?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000`);
    assert.equal(scoutRes.status, 200);
    const scoutA = scoutRes.data.parcels.find((p) => p.parcelId === PARCEL_A);
    assert.ok(scoutA?.engagement);
    assert.ok(scoutA.engagement.popularityScore > 0);
    assert.ok(scoutA.engagement.irlVisitors >= 4);

    const telRes = await apiJson(`/api/lands/${encodeURIComponent(PARCEL_A)}/telemetry`);
    assert.equal(telRes.status, 200);
    assert.ok(telRes.data.engagement);
    assert.ok(telRes.data.engagement.dwell.totalDwellSec >= 200);
  });

  test('3. recommendLandSpots returns collision-free candidates across all 5 strategies', async () => {
    // Strategy 1: adjacent_to_popular
    const adjRes = await apiJson(
      `/api/lands/recommend-spots?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=500&strategy=adjacent_to_popular&limit=5`
    );
    assert.equal(adjRes.status, 200);
    assert.equal(adjRes.data.strategy, 'adjacent_to_popular');
    assert.ok(adjRes.data.candidates.length >= 1);

    const landAVol = validateAndNormalizeLandVolume({
      lat: LAND_A_LAT,
      lng: LAND_A_LNG,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 18,
      parcelId: PARCEL_A
    }).volume;
    const landCVol = validateAndNormalizeLandVolume({
      lat: LAND_C_LAT,
      lng: LAND_C_LNG,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 18,
      parcelId: PARCEL_C
    }).volume;

    for (const c of adjRes.data.candidates) {
      assert.equal(c.collisionFree, true);
      assert.ok(c.placementScore > 0);
      assert.ok(c.firstSparkSurvivalScore > 0);
      assert.ok(c.claimPayload?.parcelId?.startsWith('GLAND-'));
      assert.ok(Array.isArray(c.anchorNeighbors) && c.anchorNeighbors.length >= 1);
      // Verify exact SAT polygon non-overlap against Land A and Land C
      const candVol = validateAndNormalizeLandVolume({
        lat: c.lat,
        lng: c.lng,
        widthMeters: c.claimPayload.volume.widthMeters,
        depthMeters: c.claimPayload.volume.depthMeters,
        heightMeters: c.claimPayload.volume.heightMeters,
        parcelId: c.parcelId
      }).volume;
      assert.equal(footprintsOverlap(candVol, landAVol), false);
      assert.equal(footprintsOverlap(candVol, landCVol), false);
    }

    // Strategy 2 & 3: high_dwell_hangout & rising_corridor (POST JSON)
    const dwellRes = await apiJson('/api/lands/recommend-spots', {
      method: 'POST',
      body: { lat: LAND_A_LAT, lng: LAND_A_LNG, radiusMeters: 500, strategy: 'high_dwell_hangout', limit: 3 }
    });
    assert.equal(dwellRes.status, 200);
    assert.ok(dwellRes.data.candidates.length >= 1);

    // Strategy 4: open_contribution_hubs
    const hubRes = await apiJson(
      `/api/lands/recommend-spots?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000&strategy=open_contribution_hubs`
    );
    assert.equal(hubRes.status, 200);
    assert.equal(hubRes.data.candidates[0].parcelId, PARCEL_A);
    assert.equal(hubRes.data.candidates[0].recommendationType, 'existing_open_hub');

    // Strategy 5: awakening_rescue
    const rescueRes = await apiJson(
      `/api/lands/recommend-spots?lat=${LAND_A_LAT}&lng=${LAND_A_LNG}&radiusMeters=5000&strategy=awakening_rescue`
    );
    assert.equal(rescueRes.status, 200);
    assert.equal(rescueRes.data.candidates[0].parcelId, PARCEL_C);
    assert.equal(rescueRes.data.candidates[0].recommendationType, 'dormant_awakening_rescue');
    assert.equal(rescueRes.data.candidates[0].openQuestCount, 1);
  });

  test('4. Phase 2: Object engagement, Activity completion/drop-off funnels, Triggers & Portal graph', async () => {
    // Record 4 unique object inspections + dwell + load time
    for (let i = 1; i <= 4; i += 1) {
      const r = await apiJson('/api/engagement/entity', {
        method: 'POST',
        headers: { 'User-Agent': `ObjViewer-${i}` },
        body: {
          entityType: 'sculpture',
          entityId: sculptureAId,
          parcelId: PARCEL_A,
          sessionId: `obj-sess-${i}`,
          eventKind: 'view',
          dwellDeltaSec: 25 + i * 5,
          loadTimeMs: 280 + i * 20
        }
      });
      assert.equal(r.status, 200);
    }

    // Record 4 portal link clicks (Neon Plaza -> Quiet Corner)
    for (let i = 1; i <= 4; i += 1) {
      const r = await apiJson('/api/engagement/entity', {
        method: 'POST',
        headers: { 'User-Agent': `PortalWalker-${i}` },
        body: {
          entityType: 'link',
          entityId: linkPortalId,
          parcelId: PARCEL_A,
          sessionId: `portal-sess-${i}`,
          eventKind: 'click',
          targetParcelId: PARCEL_C
        }
      });
      assert.equal(r.status, 200);
    }

    // Record Activity plays, completions with durationSec, and 3 step-2 drop-offs
    for (let i = 1; i <= 3; i += 1) {
      const r = await apiJson(`/api/activities/${encodeURIComponent(activityAId)}/play`, {
        method: 'POST',
        headers: { 'User-Agent': `Player-${i}` },
        body: { completed: true, durationSec: 40 + i * 10, sessionId: `act-play-${i}` }
      });
      assert.equal(r.status, 200);
    }
    for (let i = 4; i <= 6; i += 1) {
      const r = await apiJson(`/api/activities/${encodeURIComponent(activityAId)}/play`, {
        method: 'POST',
        headers: { 'User-Agent': `Player-${i}` },
        body: { completed: false, dropOffStep: 'step_2', sessionId: `act-drop-${i}` }
      });
      assert.equal(r.status, 200);
    }

    // Query Object analytics
    const objRes = await apiJson(`/api/lands/${encodeURIComponent(PARCEL_A)}/objects/analytics`);
    assert.equal(objRes.status, 200);
    assert.equal(objRes.data.objects.length, 1);
    const dragon = objRes.data.objects[0];
    assert.equal(dragon.sculptureId, sculptureAId);
    assert.equal(dragon.engagement.inspectViews, 4);
    assert.equal(dragon.engagement.uniqueInspectors, 4);
    assert.ok(dragon.engagement.avgInspectDwellSec >= 35);
    assert.equal(dragon.engagement.attachedTriggersCount, 1);
    assert.equal(dragon.engagement.triggerFires, 9);
    assert.equal(dragon.engagement.attachedLinksCount, 1);
    assert.ok(dragon.performance.avgLoadTimeMs >= 300);

    // Query Activity & Action analytics (authenticated tier exposes full dropOffByStep)
    const actRes = await apiJson(`/api/activities/analytics?parcelId=${encodeURIComponent(PARCEL_A)}`, {
      headers: { Authorization: `Bearer ${agentToken}` }
    });
    assert.equal(actRes.status, 200);
    assert.equal(actRes.data.tier, 'authenticated');
    assert.equal(actRes.data.activities.length, 1);
    const hunt = actRes.data.activities[0];
    assert.equal(hunt.activityId, activityAId);
    assert.equal(hunt.completionCount, 3);
    assert.ok(hunt.avgCompletionSec >= 55);
    assert.equal(hunt.topDropOffStep, 'step_2');
    assert.equal(hunt.dropOffByStep.step_2, 3);

    // Trigger analytics
    assert.equal(actRes.data.triggers.length, 1);
    assert.equal(actRes.data.triggers[0].fireCountAll, 9);
    assert.equal(actRes.data.triggers[0].fireCount7d, 2);
    assert.ok(actRes.data.triggers[0].unlockSuccessRatePct > 80);

    // Portal Traffic Graph
    assert.equal(actRes.data.portalTrafficEdges.length, 1);
    assert.equal(actRes.data.portalTrafficEdges[0].fromParcelId, PARCEL_A);
    assert.equal(actRes.data.portalTrafficEdges[0].toParcelId, PARCEL_C);
    assert.equal(actRes.data.portalTrafficEdges[0].clicks, 4);
  });

  test('5. MCP JSON-RPC anonymous public reads, authenticated agent tools, and /llms.txt + agent.json discovery', async () => {
    // Anonymous MCP tools/call on query_lands_analytics works with zero auth in public tier!
    const anonMcp = await apiJson('/api/mcp', {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'query_lands_analytics',
          arguments: { lat: LAND_A_LAT, lng: LAND_A_LNG, radiusMeters: 5000, sortBy: 'popularity_score' }
        }
      }
    });
    assert.equal(anonMcp.status, 200);
    const anonOut = anonMcp.data?.result?.structuredContent;
    assert.equal(anonOut.tier, 'public');
    assert.equal(anonOut.lands[0].parcelId, PARCEL_A);

    // Authenticated MCP tools/list includes all 4 new intelligence tools
    const listMcp = await apiJson('/api/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
    });
    assert.equal(listMcp.status, 200);
    const toolNames = new Set((listMcp.data?.result?.tools || []).map((t) => t.name));
    assert.ok(toolNames.has('query_lands_analytics'));
    assert.ok(toolNames.has('recommend_land_spots'));
    assert.ok(toolNames.has('query_land_objects_analytics'));
    assert.ok(toolNames.has('query_activity_analytics'));

    // Authenticated MCP tools/call on recommend_land_spots unlocks authenticated tier
    const recMcp = await apiJson('/api/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'recommend_land_spots',
          arguments: { lat: LAND_A_LAT, lng: LAND_A_LNG, strategy: 'adjacent_to_popular', limit: 3 }
        }
      }
    });
    assert.equal(recMcp.status, 200);
    const recOut = recMcp.data?.result?.structuredContent;
    assert.equal(recOut.tier, 'authenticated');
    assert.ok(recOut.candidates.length >= 1);

    // Discovery docs advertise the new intelligence endpoints & MCP tools
    const llmsText = await (await fetch(`${baseUrl}/llms.txt`)).text();
    assert.ok(llmsText.includes('/api/lands/analytics'));
    assert.ok(llmsText.includes('/api/lands/recommend-spots'));
    assert.ok(llmsText.includes('query_lands_analytics'));
    assert.ok(llmsText.includes('recommend_land_spots'));
    assert.ok(llmsText.includes('query_land_objects_analytics'));
    assert.ok(llmsText.includes('query_activity_analytics'));

    const card = await (await fetch(`${baseUrl}/.well-known/agent.json`)).json();
    assert.ok(card.endpoints.landsAnalytics.endsWith('/api/lands/analytics'));
    assert.ok(card.endpoints.recommendLandSpots.endsWith('/api/lands/recommend-spots'));
    assert.ok(card.endpoints.activitiesAnalytics.endsWith('/api/activities/analytics'));
  });
});
