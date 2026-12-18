import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-collab-cal-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'test.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.ADMIN_EMAILS = 'cal-admin@spray.land';

const { createAppServer } = await import('../server/index.mjs');
const { getDb } = await import('../server/db.mjs');
const {
  extractStructuralGeometry,
  matchStructuralGeometry
} = await import('../client/src/utils/orbMatcher.js');
const { evaluateCalibrationReadiness } = await import('../client/src/utils/arCalibrationManager.js');
const {
  evaluateWebXrIndoorCoarseGpsPrompt,
  evaluateWebXrUpgradePrompt
} = await import('../client/src/utils/webxrArSession.js');
const {
  mergeKeyframesRecursively,
  mergeStructuralProfiles
} = await import('../shared/calibrationIntelligenceService.mjs');
const { fetchParcelLandmarkAnchor } = await import('../shared/landmarkService.mjs');
const { claimDormantLand } = await import('../shared/agentQuestService.mjs');
const { PUBLIC_MEDIA_PREFIXES } = await import('../worker/src/mediaStore.js');

function wrapSqlite(rawDb) {
  return {
    get: async (sql, params = []) => rawDb.prepare(sql).get(...params),
    all: async (sql, params = []) => rawDb.prepare(sql).all(...params),
    run: async (sql, params = []) => rawDb.prepare(sql).run(...params)
  };
}

/**
 * Generates a synthetic 160x120 grayscale indoor room image with:
 * - Ceiling/wall boundary near y = 24 (v = 0.20)
 * - Vertical doorframe/window edges & wall corners at x = 32, 72, 118, 140
 * - High-contrast baseboard floor-wall boundary line across y = 86 (v ≈ 0.72)
 */
function buildSyntheticIndoorRoomGray(width = 160, height = 120) {
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let val = 155; // base wall
      if (y < 24) {
        val = 215; // bright ceiling
      } else if (y >= 86) {
        val = 68; // darker floor
      }
      // Left wall corner / shadow
      if (x < 32 && y >= 24 && y < 86) val = 110;
      // Framed window/poster rectangle (strong 4 corners)
      if (x >= 72 && x <= 118 && y >= 32 && y <= 70) {
        val = 232;
        if (x >= 76 && x <= 114 && y >= 36 && y <= 66) val = 55;
      }
      // Door jamb vertical strip on right
      if (x >= 136 && x <= 146 && y >= 24 && y < 86) val = 48;
      // High-contrast floor baseboard & tile grid
      if (y >= 85 && y <= 88) val = 24;
      if (y > 92 && (x % 28 < 2)) val = 92;
      gray[y * width + x] = val;
    }
  }
  return gray;
}

function makeOrbFeature(seed, { u, v, response = 64 } = {}) {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = (seed * 29 + i * 19) & 0xff;
  }
  return {
    u: u ?? 0.1 + (seed % 4) * 0.24,
    v: v ?? 0.16 + (Math.floor(seed / 4) % 3) * 0.28,
    x: 0.4,
    y: 0.1,
    z: -2.4,
    angle: 0.3,
    response,
    descB64: Buffer.from(bytes).toString('base64')
  };
}

function makeRichKeyframe({
  yawOffsetDeg = 0,
  headingFrame = 'true-north',
  lightingTag = 'daylight',
  seedBase = 1,
  count = 14,
  response = 68,
  structural = null
} = {}) {
  const features = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % 4;
    const row = Math.floor(i / 4) % 3;
    features.push(
      makeOrbFeature(seedBase + i, {
        u: 0.12 + col * 0.24,
        v: 0.15 + row * 0.3,
        response
      })
    );
  }
  return {
    yawOffsetDeg,
    pitchDeg: -4,
    ...(headingFrame ? { headingFrame } : {}),
    ...(structural ? { structural } : {}),
    frameWidth: 160,
    frameHeight: 120,
    lightingTag,
    features
  };
}

// Minimal valid 1x1 JPEG data URL for diagnostic image upload tests
const TINY_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

let server;
let baseUrl;
let rawDb;
let dbAdapter;

before(async () => {
  const { server: srv } = createAppServer();
  server = srv;
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
  rawDb = getDb();
  dbAdapter = wrapSqlite(rawDb);
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    rawDb?.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(testTmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

describe('WebXR Indoor Auto-Prompt, Structural Room Geometry & Collaborative Recursive Calibration', () => {
  test('extractStructuralGeometry detects room corners, vertical walls, floor boundary angle & indoor scene', () => {
    const roomGray = buildSyntheticIndoorRoomGray(160, 120);
    const struct = extractStructuralGeometry(roomGray, 160, 120, { yawDeg: 45, pitchDeg: -6 });

    assert.ok(struct.cornerCount >= 4, `Expected >=4 room corners, got ${struct.cornerCount}`);
    assert.ok(struct.verticalEdgeStrength >= 0.2, `Expected strong vertical edges, got ${struct.verticalEdgeStrength}`);
    assert.ok(struct.floorPlaneConfidence >= 0.25, `Expected floor confidence >=0.25, got ${struct.floorPlaneConfidence}`);
    assert.ok(
      struct.floorHorizonV !== null && Math.abs(struct.floorHorizonV - 0.72) <= 0.08,
      `Expected floor horizon near v=0.72, got ${struct.floorHorizonV}`
    );
    assert.ok(Number.isFinite(struct.floorAngleDeg), `Expected finite floorAngleDeg, got ${struct.floorAngleDeg}`);
    assert.ok(struct.indoorLikelihood >= 0.55, `Expected indoorLikelihood >=0.55, got ${struct.indoorLikelihood}`);
    assert.equal(struct.sceneKind, 'indoor_room');
  });

  test('matchStructuralGeometry reuses crowd-fused room corners & floor angles to unlock Shared-Space Quick-Lock under coarse indoor GPS', () => {
    const roomGray = buildSyntheticIndoorRoomGray(160, 120);
    const liveStruct = extractStructuralGeometry(roomGray, 160, 120, { yawDeg: 45, pitchDeg: -6 });
    const consensus = mergeStructuralProfiles(null, [liveStruct, liveStruct], {
      floorOffsetMeters: 0.45,
      priorContributions: 1
    });

    const match = matchStructuralGeometry(liveStruct, consensus, { liveYawDeg: 48 });
    assert.equal(match.matched, true);
    assert.ok(match.score >= 0.7, `Expected high structural match score, got ${match.score}`);
    assert.ok(match.matchedCorners >= 3);
    assert.equal(match.recommendedFloorOffsetM, 0.45);

    // Without shared room prior, coarse indoor GPS (±35m) does NOT quick-lock
    const withoutShared = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 6,
      sceneContrast: 16,
      orientationInitialized: true,
      scannedCount: 2,
      orbKeyframes: 1,
      orbFeatures: 24,
      elapsedScanningMs: 1400,
      gpsAccuracyM: 35,
      hasLocation: true,
      hasSharedCalibrationPrior: false,
      sharedStructuralScore: 0
    });
    assert.equal(withoutShared.sufficient, false);

    // With shared room corners & floor angle match, coarse indoor GPS unlocks Shared-Space Quick-Lock!
    const withShared = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 6,
      sceneContrast: 16,
      orientationInitialized: true,
      scannedCount: 2,
      orbKeyframes: 1,
      orbFeatures: 24,
      elapsedScanningMs: 1400,
      gpsAccuracyM: 35,
      hasLocation: true,
      hasSharedCalibrationPrior: true,
      sharedStructuralScore: match.score
    });
    assert.equal(withShared.sufficient, true);
    assert.equal(withShared.sharedSpaceLocked, true);
    assert.equal(withShared.checks.sharedSpaceLock, true);
  });

  test('evaluateWebXrIndoorCoarseGpsPrompt auto-prompts 6-DoF ARCore indoors on Android and stays quiet outdoors or when suppressed', () => {
    // 1. Indoor room detected + GPS ±14m -> triggers immediately
    const indoorRoom = evaluateWebXrIndoorCoarseGpsPrompt({
      webxrSupported: true,
      webxrActive: false,
      gpsAccuracyM: 14,
      indoorLikelihood: 0.68,
      hasNearbyOrSelectedLand: true
    });
    assert.equal(indoorRoom.show, true);
    assert.equal(indoorRoom.reason, 'indoor_coarse_gps');
    assert.match(indoorRoom.label, /Indoor room/i);

    // 2. Coarse GPS >= 18m near a land -> triggers immediately even before room geometry
    const coarseNearLand = evaluateWebXrUpgradePrompt({
      webxrSupported: true,
      webxrActive: false,
      gpsAccuracyM: 24,
      hasNearbyOrSelectedLand: true
    });
    assert.equal(coarseNearLand.show, true);
    assert.equal(coarseNearLand.reason, 'indoor_coarse_gps');

    // 3. Sustained >= 12m GPS for >= 4s -> triggers
    const sustainedCoarse = evaluateWebXrIndoorCoarseGpsPrompt({
      webxrSupported: true,
      webxrActive: false,
      gpsAccuracyM: 13,
      coarseGpsSustainedMs: 4500,
      hasNearbyOrSelectedLand: false
    });
    assert.equal(sustainedCoarse.show, true);

    // 4. Crisp outdoor GPS (±5m) -> does NOT trigger
    const outdoorCrisp = evaluateWebXrIndoorCoarseGpsPrompt({
      webxrSupported: true,
      webxrActive: false,
      gpsAccuracyM: 5,
      coarseGpsSustainedMs: 0,
      indoorLikelihood: 0.2,
      hasNearbyOrSelectedLand: true
    });
    assert.equal(outdoorCrisp.show, false);

    // 5. Respects dismiss cooldown, painting lock, vehicle mode, and user opt-out
    assert.equal(
      evaluateWebXrIndoorCoarseGpsPrompt({
        webxrSupported: true,
        gpsAccuracyM: 24,
        hasNearbyOrSelectedLand: true,
        isPainting: true
      }).show,
      false
    );
    assert.equal(
      evaluateWebXrIndoorCoarseGpsPrompt({
        webxrSupported: true,
        gpsAccuracyM: 24,
        hasNearbyOrSelectedLand: true,
        dismissedAtMs: Date.now() - 10_000
      }).show,
      false
    );
    assert.equal(
      evaluateWebXrIndoorCoarseGpsPrompt({
        webxrSupported: true,
        gpsAccuracyM: 24,
        hasNearbyOrSelectedLand: true,
        useWebXr6Dof: false
      }).show,
      false
    );
  });

  test('mergeKeyframesRecursively upgrades legacy uncalibrated frames, adds multi-angle coverage, and rejects weaker downgrades', () => {
    const legacyKf = makeRichKeyframe({
      yawOffsetDeg: 0,
      headingFrame: '',
      seedBase: 1,
      count: 12,
      response: 42
    });
    const roomStruct = extractStructuralGeometry(buildSyntheticIndoorRoomGray(), 160, 120, {
      yawDeg: 0,
      pitchDeg: -5
    });
    const upgradedTrueNorthKf = makeRichKeyframe({
      yawOffsetDeg: 4,
      headingFrame: 'true-north',
      seedBase: 50,
      count: 18,
      response: 74,
      structural: roomStruct
    });
    const newAngleKf = makeRichKeyframe({
      yawOffsetDeg: 52,
      headingFrame: 'true-north',
      seedBase: 120,
      count: 16,
      response: 70,
      structural: roomStruct
    });

    const firstMerge = mergeKeyframesRecursively([legacyKf], [upgradedTrueNorthKf, newAngleKf]);
    assert.equal(firstMerge.promotedCount, 2);
    assert.equal(firstMerge.mergedKeyframes.length, 2);
    assert.equal(firstMerge.mergedKeyframes[0].headingFrame, 'true-north');
    assert.ok(firstMerge.mergedKeyframes[0].structural.cornerCount >= 4);

    // Attempt to downgrade with weaker relative frame at same angle -> 0 promoted
    const weakSpamKf = makeRichKeyframe({
      yawOffsetDeg: 2,
      headingFrame: 'relative',
      seedBase: 200,
      count: 8,
      response: 32
    });
    const rejectedMerge = mergeKeyframesRecursively(firstMerge.mergedKeyframes, [weakSpamKf]);
    assert.equal(rejectedMerge.promotedCount, 0);
  });

  test('Multi-user recursive calibration improves location quality, preserves private sample isolation, and feeds Admin Portal + Admin Menu APIs', async () => {
    const ownerAuth = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        devProfile: { email: 'cal-admin@spray.land', name: 'Cal Admin' }
      })
    });
    assert.equal(ownerAuth.status, 200);
    const adminToken = ownerAuth.body.token;

    const user2Auth = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        devProfile: { email: 'visitor-two@example.com', name: 'Visitor Two' }
      })
    });
    assert.equal(user2Auth.status, 200);
    const visitorToken = user2Auth.body.token;

    const pLat = 37.7812;
    const pLng = -122.4112;
    const claim = await claimDormantLand(dbAdapter, {
      agentUser: {
        id: ownerAuth.body.user.id,
        name: 'Cal Admin',
        wallet_address: ownerAuth.body.user.walletAddress
      },
      lat: pLat,
      lng: pLng,
      customName: 'Shared Studio Room 225',
      envTier: 'dense_urban',
      skipRemoteLookup: true
    });
    const parcelId = claim.parcelId;

    const roomStruct = extractStructuralGeometry(buildSyntheticIndoorRoomGray(), 160, 120, {
      yawDeg: 20,
      pitchDeg: -5
    });

    // Public /landmark-pack still rejects raw image data URLs (strict privacy invariant preserved)
    const privacyReject = await apiJson(`/api/lands/${parcelId}/landmark-pack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        keyframes: [makeRichKeyframe({ yawOffsetDeg: 0, count: 14 })],
        imageDataUrl: TINY_JPEG_DATA_URL
      })
    });
    assert.equal(privacyReject.status, 400);
    assert.match(String(privacyReject.body.error || ''), /raw camera imagery is prohibited/i);

    // User 1 contributes baseline calibration (single relative angle + diagnostic sample)
    const c1 = await apiJson(`/api/lands/${parcelId}/calibration/contribute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'User-Agent': 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36'
      },
      body: JSON.stringify({
        lat: pLat,
        lng: pLng,
        keyframes: [
          makeRichKeyframe({
            yawOffsetDeg: 0,
            headingFrame: 'relative',
            seedBase: 10,
            count: 18,
            response: 46,
            structural: { ...roomStruct, corners: roomStruct.corners.slice(0, 4), cornerCount: 4 }
          })
        ],
        sessionMetrics: {
          trackingSource: 'relative-sensor',
          gpsAccuracyM: 22,
          inlierCount: 6,
          reprojErrPx: 6.4,
          lockDurationMs: 2800,
          magneticInterference: true,
          webxrActive: false
        },
        diagnosticSample: {
          imageDataUrl: TINY_JPEG_DATA_URL,
          width: 320,
          height: 240,
          sampleKind: 'interference_diagnostic',
          yawDeg: 0,
          pitchDeg: -5,
          structural: roomStruct
        },
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(c1.status, 200, JSON.stringify(c1.body));
    assert.equal(c1.body.accepted, true);
    assert.equal(c1.body.sampleSaved, true);
    assert.equal(c1.body.uniqueContributorsCount, 1);
    const q1 = c1.body.qualityAfter;

    // User 2 enters the SAME space and contributes multi-angle True-North frames + full corners + 6-DoF WebXR
    const c2 = await apiJson(`/api/lands/${parcelId}/calibration/contribute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${visitorToken}`,
        'User-Agent': 'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 Mobile Safari/537.36'
      },
      body: JSON.stringify({
        lat: pLat,
        lng: pLng,
        keyframes: [
          makeRichKeyframe({
            yawOffsetDeg: 2,
            headingFrame: 'true-north',
            seedBase: 60,
            count: 20,
            response: 74,
            structural: roomStruct
          }),
          makeRichKeyframe({
            yawOffsetDeg: 55,
            headingFrame: 'true-north',
            seedBase: 110,
            count: 18,
            response: 72,
            structural: roomStruct
          }),
          makeRichKeyframe({
            yawOffsetDeg: -48,
            headingFrame: 'true-north',
            lightingTag: 'lowlight',
            seedBase: 160,
            count: 18,
            response: 66,
            structural: roomStruct
          })
        ],
        sessionMetrics: {
          trackingSource: 'webxr',
          gpsAccuracyM: 18,
          inlierCount: 14,
          reprojErrPx: 2.1,
          lockDurationMs: 1200,
          magneticInterference: false,
          webxrActive: true,
          floorOffsetMeters: 0.3
        },
        diagnosticSample: {
          imageDataUrl: TINY_JPEG_DATA_URL,
          width: 320,
          height: 240,
          sampleKind: 'multi_angle_refinement',
          yawDeg: 55,
          pitchDeg: -5,
          structural: roomStruct
        },
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(c2.status, 200, JSON.stringify(c2.body));
    assert.equal(c2.body.accepted, true);
    assert.ok(c2.body.promotedKeyframes >= 2);
    assert.equal(c2.body.uniqueContributorsCount, 2);
    assert.ok(c2.body.qualityAfter > q1, `Expected recursive quality gain (${c2.body.qualityAfter} > ${q1})`);
    assert.ok(c2.body.qualityDeltaFromInitial > 0);
    assert.ok(
      c2.body.structuralProfile.consensusCorners.some((c) => Number(c.observationCount) >= 2),
      'Recurring room corners across users should increment observationCount'
    );

    // Fetching parcel landmark pack returns crowd-fused structuralProfile + calibrationStats for next visitors!
    const fetchedPack = await fetchParcelLandmarkAnchor(dbAdapter, {
      parcelId,
      body: { lat: pLat, lng: pLng, deviceProfile: { isMobile: true } }
    });
    assert.equal(fetchedPack.available, true);
    assert.ok(fetchedPack.structuralProfile);
    assert.ok(fetchedPack.structuralProfile.cornerCount >= 4);
    assert.ok(Number.isFinite(fetchedPack.structuralProfile.floorAngleDeg));
    assert.equal(fetchedPack.calibrationStats.uniqueContributorsCount, 2);

    // Non-admin user is strictly blocked from admin calibration stats & private sample images
    const nonAdminLocs = await apiJson('/api/admin/v2/calibration/locations', {
      headers: { Authorization: `Bearer ${visitorToken}` }
    });
    assert.equal(nonAdminLocs.status, 403);
    const nonAdminImg = await fetch(
      `${baseUrl}/api/admin/v2/calibration/samples/${encodeURIComponent(c1.body.sampleId)}/image`,
      { headers: { Authorization: `Bearer ${visitorToken}` } }
    );
    assert.equal(nonAdminImg.status, 403);

    // Admin Menu `/api/admin/metrics` includes per-location calibrationOverview
    const metricsRes = await apiJson('/api/admin/metrics', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(metricsRes.status, 200);
    assert.ok(metricsRes.body.calibrationOverview);
    assert.equal(metricsRes.body.calibrationOverview.summary.calibratedLocations, 1);
    assert.equal(metricsRes.body.calibrationOverview.summary.uniqueContributors, 2);
    assert.equal(metricsRes.body.calibrationOverview.summary.sampleImages, 2);
    assert.equal(metricsRes.body.calibrationOverview.topLocations[0].parcelId, parcelId);

    // God-Mode Admin Portal `/api/admin/v2/calibration/locations` & detail drawer APIs
    const locsRes = await apiJson('/api/admin/v2/calibration/locations?filter=improved', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(locsRes.status, 200);
    assert.equal(locsRes.body.locations.length, 1);
    assert.equal(locsRes.body.locations[0].displayName, 'Shared Studio Room 225');
    assert.ok(locsRes.body.locations[0].qualityDelta > 0);
    assert.equal(locsRes.body.locations[0].webxrPct, 50);

    const detailRes = await apiJson(`/api/admin/v2/calibration/locations/${encodeURIComponent(parcelId)}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.contributions.length, 2);
    assert.equal(detailRes.body.samples.length, 2);
    assert.ok(detailRes.body.location.qualityHistory.length >= 2);
    assert.ok(Array.isArray(detailRes.body.samples[0].structuralOverlay.corners));

    // Authenticated admin fetches actual diagnostic JPEG bytes
    const sampleImgRes = await fetch(
      `${baseUrl}/api/admin/v2/calibration/samples/${encodeURIComponent(c1.body.sampleId)}/image`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(sampleImgRes.status, 200);
    assert.match(String(sampleImgRes.headers.get('content-type') || ''), /image\/jpeg/i);
    const bytes = new Uint8Array(await sampleImgRes.arrayBuffer());
    assert.ok(bytes.length > 20);

    // Admin prunes one diagnostic sample cleanly
    const delRes = await apiJson(
      `/api/admin/v2/calibration/samples/${encodeURIComponent(c1.body.sampleId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` }
      }
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);

    const afterDelDetail = await apiJson(`/api/admin/v2/calibration/locations/${encodeURIComponent(parcelId)}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(afterDelDetail.body.samples.length, 1);
    assert.equal(afterDelDetail.body.location.sampleImageCount, 1);
  });

  test('Privacy boundary & Admin UI source wiring audit', () => {
    assert.equal(
      PUBLIC_MEDIA_PREFIXES.some((p) => p.includes('calibration')),
      false,
      'calibration-samples/ must NEVER be in PUBLIC_MEDIA_PREFIXES'
    );

    const root = path.resolve(process.cwd());
    const adminPortalSrc = fs.readFileSync(path.join(root, 'client/src/admin/AdminPortalApp.jsx'), 'utf8');
    const adminPanelSrc = fs.readFileSync(path.join(root, 'client/src/components/AdminPanel.jsx'), 'utf8');
    const arSettingsSrc = fs.readFileSync(path.join(root, 'client/src/components/ArTrackingSettings.jsx'), 'utf8');
    const mobileStudioSrc = fs.readFileSync(path.join(root, 'client/src/components/MobileStudio.jsx'), 'utf8');

    assert.match(adminPortalSrc, /id:\s*'calibration'/);
    assert.match(adminPortalSrc, /CalibrationSampleCard/);
    assert.match(adminPortalSrc, /admin-calibration-detail-drawer/);
    assert.match(adminPanelSrc, /admin-calibration-overview-card/);
    assert.match(arSettingsSrc, /setting-toggle-calibration-diagnostics/);
    assert.match(mobileStudioSrc, /evaluateWebXrUpgradePrompt/);
    assert.match(mobileStudioSrc, /shareCalibrationDiagnostics/);
  });
});
