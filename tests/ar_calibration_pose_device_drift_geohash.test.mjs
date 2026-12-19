import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import * as THREE from 'three';

const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-cal-v2-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'test.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.ADMIN_EMAILS = 'calv2-admin@spray.land';

const { createAppServer } = await import('../server/index.mjs');
const { getDb } = await import('../server/db.mjs');
const {
  ArOrientationFusion,
  extractPitchRollDegFromQuat
} = await import('../client/src/utils/arSensorFusion.js');
const {
  collectCalibrationDeviceProfile,
  createCalibrationDriftTracker,
  encodeGeohashClient,
  evaluateDriftRelockPrompt
} = await import('../client/src/utils/calibrationDeviceProfile.js');
const { encodeGeohash } = await import('../server/services/pol.mjs');
const { sanitizeCalibrationDeviceProfile } = await import(
  '../shared/calibrationIntelligenceService.mjs'
);
const { claimDormantLand } = await import('../shared/agentQuestService.mjs');
const { fetchParcelLandmarkAnchor } = await import('../shared/landmarkService.mjs');

const TINY_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function wrapSqlite(rawDb) {
  return {
    get: async (sql, params = []) => rawDb.prepare(sql).get(...params),
    all: async (sql, params = []) => rawDb.prepare(sql).all(...params),
    run: async (sql, params = []) => rawDb.prepare(sql).run(...params)
  };
}

function makeRoomStructural() {
  return {
    cornerCount: 6,
    cornerSpread: 0.78,
    cornerQuality: 0.84,
    corners: [
      { u: 0.14, v: 0.22, zone: 'ceiling', yawSector: 1, strength: 42, angleDeg: 0 },
      { u: 0.82, v: 0.24, zone: 'ceiling', yawSector: 2, strength: 40, angleDeg: 0 },
      { u: 0.22, v: 0.52, zone: 'wall', yawSector: 1, strength: 55, angleDeg: 90 },
      { u: 0.74, v: 0.48, zone: 'wall', yawSector: 2, strength: 51, angleDeg: 90 },
      { u: 0.28, v: 0.78, zone: 'floor', yawSector: 1, strength: 48, angleDeg: -12 },
      { u: 0.71, v: 0.81, zone: 'floor', yawSector: 2, strength: 46, angleDeg: -11 }
    ],
    verticalEdgeStrength: 0.74,
    horizontalEdgeStrength: 0.68,
    cameraRollResidualDeg: -1.4,
    floorLineAngleDeg: -3.2,
    floorAngleDeg: -11.5,
    floorHorizonV: 0.73,
    floorPlaneConfidence: 0.79,
    indoorLikelihood: 0.88,
    sceneKind: 'indoor_room'
  };
}

let serverObj;
let baseUrl;
let dbAdapter;

async function apiJson(urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

before(async () => {
  const rawDb = getDb();
  dbAdapter = wrapSqlite(rawDb);
  serverObj = createAppServer();
  await new Promise((resolve) => serverObj.server.listen(0, '127.0.0.1', resolve));
  const addr = serverObj.server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise((resolve) => serverObj?.server?.close(resolve));
  try {
    fs.rmSync(testTmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup issues on Windows
  }
});

describe('Calibration v2: real pose, device profile, post-lock drift & pre-mint geohash', () => {
  test('extractPitchRollDegFromQuat and ArOrientationFusion.getCameraPitchRollDeg report real camera tilt', () => {
    // Pitch camera down 22° around local X axis, then roll +14° around local Z axis
    const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (-22 * Math.PI) / 180);
    const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (14 * Math.PI) / 180);
    const qCombined = qPitch.clone().multiply(qRoll);

    const { pitchDeg, rollDeg } = extractPitchRollDegFromQuat(qCombined);
    assert.ok(Math.abs(pitchDeg - -22) < 0.8, `Expected pitch ~ -22°, got ${pitchDeg}`);
    assert.ok(Math.abs(rollDeg - 14) < 1.2, `Expected roll ~ 14°, got ${rollDeg}`);

    const tracker = new ArOrientationFusion();
    tracker.initialized = true;
    tracker.quat.copy(qCombined);
    const pose = tracker.getCameraPitchRollDeg();
    assert.ok(Math.abs(pose.pitchDeg - -22) < 0.8, `Tracker pitch expected ~ -22°, got ${pose.pitchDeg}`);
    assert.ok(Math.abs(pose.rollDeg - 14) < 1.2, `Tracker roll expected ~ 14°, got ${pose.rollDeg}`);
  });

  test('collectCalibrationDeviceProfile, encodeGeohashClient, and sanitizeCalibrationDeviceProfile match server geohash & strip PII', () => {
    const lat = 37.784512;
    const lng = -122.408721;
    assert.equal(encodeGeohashClient(lat, lng, 7), encodeGeohash(lat, lng, 7));

    const ua =
      'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro Build/AP3A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const profile = collectCalibrationDeviceProfile({
      videoEl: {
        videoWidth: 1920,
        videoHeight: 1080,
        srcObject: {
          getVideoTracks: () => [
            {
              getSettings: () => ({
                width: 1920,
                height: 1080,
                facingMode: 'environment',
                zoom: 1
              })
            }
          ]
        }
      },
      sensorQuality: {
        relSource: 'relative-sensor',
        relativeSensorActive: true,
        source: 'absolute-sensor',
        confidenceLabel: 'High'
      },
      webxrSupported: true,
      webxrActive: false,
      cameraPitchDeg: -14.5,
      cameraRollDeg: 2.3,
      userAgent: ua,
      viewportWidth: 412,
      viewportHeight: 915,
      windowObj: { RelativeOrientationSensor: function () {}, DeviceMotionEvent: function () {} }
    });

    assert.equal(profile.isMobile, true);
    assert.equal(profile.os, 'Android 15');
    assert.equal(profile.browser, 'Chrome');
    assert.equal(profile.modelHint, 'Pixel 9 Pro');
    assert.ok(profile.cameraFovDeg >= 45 && profile.cameraFovDeg <= 75);
    assert.equal(profile.sensors.webxrSupported, true);
    assert.equal(profile.sensors.relativeOrientation, true);
    assert.match(profile.deviceSummary, /Android 15.*Chrome.*Pixel 9 Pro.*FOV/);

    const sanitized = sanitizeCalibrationDeviceProfile(profile, { cameraPitchDeg: -14.5, cameraRollDeg: 2.3 }, ua);
    assert.equal(sanitized.cameraPitchDeg, -14.5);
    assert.equal(sanitized.cameraRollDeg, 2.3);
    assert.equal(sanitized.deviceOs, 'Android 15');
    assert.equal(sanitized.deviceBrowser, 'Chrome');
    assert.equal(sanitized.sensorCapabilities.relativeOrientation, true);
  });

  test('createCalibrationDriftTracker measures post-lock yaw drift, relocalizations & drops cleanly', () => {
    const tracker = createCalibrationDriftTracker();
    const t0 = 1_700_000_000_000;

    // 0s -> 10s: stable lock with zero ORB yaw correction change
    tracker.recordSample({
      locationKey: 'GLAND-TEST1',
      nowMs: t0,
      orbYawCorrectionRad: 0,
      reprojErrPx: 3.1,
      cameraPitchDeg: -10,
      cameraRollDeg: 1.5,
      trackingSource: 'relative-sensor'
    });
    tracker.recordSample({
      locationKey: 'GLAND-TEST1',
      nowMs: t0 + 10_000,
      orbYawCorrectionRad: 0,
      reprojErrPx: 3.3,
      cameraPitchDeg: -11,
      cameraRollDeg: 1.2,
      trackingSource: 'relative-sensor'
    });
    // Under 30s minElapsedSec -> null
    assert.equal(tracker.buildReport({ nowMs: t0 + 10_000, minElapsedSec: 30 }), null);

    // Trigger relocalization + tracking loss + 6° ORB yaw drift over 40 seconds
    tracker.recordStateTransition('relocalizing', t0 + 15_000);
    tracker.recordStateTransition('lost', t0 + 20_000);
    tracker.recordStateTransition('calibrated', t0 + 25_000);
    tracker.recordSample({
      locationKey: 'GLAND-TEST1',
      nowMs: t0 + 30_000,
      orbYawCorrectionRad: (4 * Math.PI) / 180,
      rawOrbResidualDeg: 4.5,
      reprojErrPx: 7.5,
      magneticInterference: true,
      cameraPitchDeg: -12,
      cameraRollDeg: 2.4,
      trackingSource: 'relative-sensor'
    });
    tracker.recordSample({
      locationKey: 'GLAND-TEST1',
      nowMs: t0 + 40_000,
      orbYawCorrectionRad: (6 * Math.PI) / 180,
      reprojErrPx: 5.5,
      magneticInterference: true, // same interference episode -> not double-counted
      cameraPitchDeg: -9.5,
      cameraRollDeg: -0.5,
      trackingSource: 'relative-sensor'
    });

    const report = tracker.buildReport({ nowMs: t0 + 40_000, minElapsedSec: 30 });
    assert.ok(report, 'Expected drift report after 40s');
    assert.equal(report.locationKey, 'GLAND-TEST1');
    assert.equal(report.elapsedSec, 40);
    assert.ok(report.yawDriftDegPerMin >= 8.5 && report.yawDriftDegPerMin <= 9.5, `Got ${report.yawDriftDegPerMin}`);
    assert.ok(report.maxYawStepDeg >= 4.5);
    assert.equal(report.relocalizationCount, 1);
    assert.equal(report.trackingLossCount, 1);
    assert.equal(report.interferenceEventsCount, 1);
    assert.equal(report.cameraPitchDeg, -9.5);
    assert.equal(report.cameraRollDeg, -0.5);
    assert.ok(report.stableSec < 36, `Expected lost/reloc window subtracted from stableSec, got ${report.stableSec}`);
  });

  test('Pre-mint geohash calibration, real pose/device storage, post-lock drift API, Admin filters & warm-start inheritance work end-to-end', async () => {
    const adminAuth = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        devProfile: { email: 'calv2-admin@spray.land', name: 'Cal V2 Admin' }
      })
    });
    assert.equal(adminAuth.status, 200);
    const adminToken = adminAuth.body.token;
    const mobileUa =
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

    const roomLat = 37.78912;
    const roomLng = -122.40123;
    const expectedGeo7 = encodeGeohash(roomLat, roomLng, 7);
    const expectedGeoKey = `GEO:${expectedGeo7.toUpperCase()}`;

    // 1. Pre-mint geohash fetch BEFORE any parcel exists here
    const preFetch = await apiJson('/api/lands/nearby/landmark-pack/fetch', {
      method: 'POST',
      headers: { 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: roomLat,
        lng: roomLng,
        geohash: expectedGeo7,
        deviceProfile: { isMobile: true, os: 'Android 15', browser: 'Chrome' }
      })
    });
    assert.equal(preFetch.status, 200, JSON.stringify(preFetch.body));
    assert.equal(preFetch.body.locationScope, 'pre_mint_geohash');
    assert.equal(preFetch.body.locationKey, expectedGeoKey);
    assert.equal(preFetch.body.orbStatus, 'pre_mint_geohash');
    assert.equal(preFetch.body.needsDiagnosticSample, true);

    // 2. Contribute pre-mint geohash calibration with REAL pitch/roll/FOV, device profile & diagnostic sample
    const preContrib = await apiJson('/api/lands/nearby/calibration/contribute', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: roomLat,
        lng: roomLng,
        geohash: expectedGeo7,
        structural: makeRoomStructural(),
        sessionMetrics: {
          trackingSource: 'relative-sensor',
          gpsAccuracyM: 14,
          lockDurationMs: 1850,
          magneticInterference: false,
          webxrActive: false,
          cameraPitchDeg: -16.4,
          cameraRollDeg: 3.1,
          cameraFovDeg: 64.5
        },
        diagnosticSample: {
          imageDataUrl: TINY_JPEG_DATA_URL,
          width: 320,
          height: 240,
          sampleKind: 'calibration_lock',
          yawDeg: 42.5,
          pitchDeg: -16.4,
          rollDeg: 3.1,
          cameraFovDeg: 64.5,
          deviceSummary: 'Android 15 · Chrome · Pixel 9 · FOV 65° · RelOrient',
          structural: makeRoomStructural()
        },
        deviceProfile: {
          isMobile: true,
          os: 'Android 15',
          browser: 'Chrome',
          modelHint: 'Pixel 9',
          cameraFovDeg: 64.5,
          sensors: {
            webxrSupported: true,
            webxrActive: false,
            relativeOrientation: true,
            absoluteOrientation: true,
            deviceMotion: true
          }
        }
      })
    });
    assert.equal(preContrib.status, 200, JSON.stringify(preContrib.body));
    assert.equal(preContrib.body.accepted, true);
    assert.equal(preContrib.body.locationKey, expectedGeoKey);
    assert.equal(preContrib.body.locationScope, 'pre_mint_geohash');
    assert.equal(preContrib.body.cameraPitchDeg, -16.4);
    assert.equal(preContrib.body.cameraRollDeg, 3.1);
    assert.equal(preContrib.body.cameraFovDeg, 64.5);
    assert.equal(preContrib.body.sampleSaved, true);

    // 3. Reject too-short drift window (< 10s)
    const shortDrift = await apiJson('/api/lands/nearby/calibration/drift', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: roomLat,
        lng: roomLng,
        geohash: expectedGeo7,
        elapsedSec: 4,
        yawDriftDegPerMin: 2.0,
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(shortDrift.status, 400);

    // 4. Submit real post-lock drift report for the pre-mint geohash space
    const driftRes = await apiJson('/api/lands/nearby/calibration/drift', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: roomLat,
        lng: roomLng,
        geohash: expectedGeo7,
        elapsedSec: 45,
        stableSec: 36,
        yawDriftDegPerMin: 7.4,
        maxYawStepDeg: 5.2,
        orbCorrectionDeg: 6.1,
        avgReprojErrPx: 6.8,
        relocalizationCount: 2,
        trackingLossCount: 2,
        interferenceEventsCount: 1,
        cameraPitchDeg: -15.2,
        cameraRollDeg: 2.8,
        cameraFovDeg: 64.5,
        trackingSource: 'relative-sensor',
        deviceProfile: {
          isMobile: true,
          os: 'Android 15',
          browser: 'Chrome',
          modelHint: 'Pixel 9',
          cameraFovDeg: 64.5,
          sensors: { webxrSupported: true, relativeOrientation: true }
        }
      })
    });
    assert.equal(driftRes.status, 200, JSON.stringify(driftRes.body));
    assert.equal(driftRes.body.locationKey, expectedGeoKey);
    assert.equal(driftRes.body.avgYawDriftDegPerMin, 7.4);
    assert.equal(driftRes.body.driftReportsCount, 1);

    // 5. Verify Admin Portal list filters (`pre_mint`, `high_drift`), `highest_drift` sort, and Detail Drawer payload
    const listPreMint = await apiJson(
      '/api/admin/v2/calibration/locations?filter=pre_mint&sort=highest_drift',
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(listPreMint.status, 200, JSON.stringify(listPreMint.body));
    assert.ok(listPreMint.body.summary.preMintLocations >= 1);
    assert.ok(listPreMint.body.summary.totalDriftReports >= 1);
    assert.ok(listPreMint.body.summary.totalRelocalizations >= 2);
    assert.ok(listPreMint.body.summary.totalTrackingLosses >= 2);
    const geoRow = listPreMint.body.locations.find((l) => l.locationKey === expectedGeoKey);
    assert.ok(geoRow, 'Expected pre-mint geohash row in filter=pre_mint');
    assert.equal(geoRow.locationScope, 'pre_mint_geohash');
    assert.equal(geoRow.avgYawDriftDegPerMin, 7.4);
    assert.equal(geoRow.relocalizationsTotal, 2);
    assert.equal(geoRow.trackingLossesTotal, 2);

    const listHighDrift = await apiJson('/api/admin/v2/calibration/locations?filter=high_drift', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(listHighDrift.status, 200);
    assert.ok(
      listHighDrift.body.locations.some((l) => l.locationKey === expectedGeoKey),
      'Expected unstable room in filter=high_drift'
    );

    const detailRes = await apiJson(
      `/api/admin/v2/calibration/locations/${encodeURIComponent(expectedGeoKey)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(detailRes.status, 200, JSON.stringify(detailRes.body));
    assert.equal(detailRes.body.contributions[0].cameraPitchDeg, -16.4);
    assert.equal(detailRes.body.contributions[0].cameraRollDeg, 3.1);
    assert.equal(detailRes.body.contributions[0].cameraFovDeg, 64.5);
    assert.equal(detailRes.body.contributions[0].deviceOs, 'Android 15');
    assert.equal(detailRes.body.contributions[0].deviceModelHint, 'Pixel 9');
    assert.equal(detailRes.body.samples[0].pitchDeg, -16.4);
    assert.equal(detailRes.body.samples[0].rollDeg, 3.1);
    assert.equal(detailRes.body.samples[0].cameraFovDeg, 64.5);
    assert.match(detailRes.body.samples[0].deviceSummary, /Pixel 9/);
    assert.equal(detailRes.body.driftReports.length, 1);
    assert.equal(detailRes.body.driftReports[0].yawDriftDegPerMin, 7.4);
    assert.ok(
      Object.keys(detailRes.body.location.deviceProfiles || {}).length >= 1,
      'Expected aggregated deviceProfiles on location detail'
    );

    // 6. Newly minted parcel at those coordinates warm-starts from the pre-mint GEO:<geohash7> room prior!
    const claimed = await claimDormantLand(dbAdapter, {
      agentUser: {
        id: adminAuth.body.user.id,
        name: 'Cal V2 Admin',
        wallet_address: adminAuth.body.user.walletAddress
      },
      lat: roomLat,
      lng: roomLng,
      customName: 'Warm-Started Studio Parcel',
      envTier: 'dense_urban',
      skipRemoteLookup: true
    });
    const warmStartFetch = await fetchParcelLandmarkAnchor(dbAdapter, {
      parcelId: claimed.parcelId,
      body: {
        lat: roomLat,
        lng: roomLng,
        deviceProfile: { isMobile: true }
      },
      userAgent: mobileUa
    });
    assert.ok(warmStartFetch.structuralProfile, 'Expected new parcel to inherit pre-mint structuralProfile');
    assert.equal(warmStartFetch.structuralProfile.inheritedFromGeohash, expectedGeoKey);
    assert.equal(warmStartFetch.structuralProfile.cornerCount, 6);
    assert.equal(warmStartFetch.structuralProfile.floorAngleDeg, -11.5);
  });

  test('Client capture hook & Admin UI source contracts wire real pose, drift, device profile & pre-mint views', () => {
    const hookSrc = fs.readFileSync(
      path.resolve('client/src/hooks/useARPreview.js'),
      'utf8'
    );
    assert.doesNotMatch(
      hookSrc,
      /matchLiveFrame\([\s\S]{0,180}pitchDeg:\s*0/,
      'matchLiveFrame in useARPreview.js must not hardcode pitchDeg: 0'
    );
    assert.doesNotMatch(
      hookSrc,
      /diagnosticSample:\s*\{[\s\S]{0,360}pitchDeg:\s*0/,
      'diagnosticSample in useARPreview.js must not hardcode pitchDeg: 0'
    );
    assert.doesNotMatch(
      hookSrc,
      /deviceProfile:\s*\{\s*isMobile:\s*true\s*\}/,
      'useARPreview.js must send rich collectCalibrationDeviceProfile instead of { isMobile: true }'
    );
    assert.match(hookSrc, /getCameraPitchRollDeg/);
    assert.match(hookSrc, /collectCalibrationDeviceProfile/);
    assert.match(hookSrc, /createCalibrationDriftTracker/);
    assert.match(hookSrc, /reportCalibrationDrift/);
    assert.match(hookSrc, /encodeGeohashClient/);

    const portalSrc = fs.readFileSync(
      path.resolve('client/src/admin/AdminPortalApp.jsx'),
      'utf8'
    );
    assert.match(portalSrc, /value="pre_mint"/);
    assert.match(portalSrc, /value="high_drift"/);
    assert.match(portalSrc, /value="highest_drift"/);
    assert.match(portalSrc, /Post-Lock Drift/);
    assert.match(portalSrc, /Device, OS &amp; Sensor Profile Breakdown/);

    const cardSrc = fs.readFileSync(
      path.resolve('client/src/admin/CalibrationSampleCard.jsx'),
      'utf8'
    );
    assert.match(cardSrc, /sample\.pitchDeg/);
    assert.match(cardSrc, /sample\.rollDeg/);
    assert.match(cardSrc, /sample\.cameraFovDeg/);
    assert.match(cardSrc, /sample\.deviceSummary/);

    const panelSrc = fs.readFileSync(
      path.resolve('client/src/components/AdminPanel.jsx'),
      'utf8'
    );
    assert.match(panelSrc, /avgYawDriftDegPerMin/);
    assert.match(panelSrc, /preMintLocations/);

    const mobileStudioSrc = fs.readFileSync(
      path.resolve('client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(mobileStudioSrc, /ar-floating-drift-relock-pill/);
    assert.match(mobileStudioSrc, /Re-lock Room/);
    assert.match(portalSrc, /admin-reset-cal-baseline-btn/);
    assert.match(portalSrc, /admin-confirm-reset-cal-baseline-btn/);
    assert.match(portalSrc, /resetCalibrationLocation/);
  });

  test('evaluateDriftRelockPrompt fires on drift spikes or repeated drops and respects snooze & WebXR', () => {
    const now = 1_700_000_200_000;
    // Suppressed while calibrating or on WebXR 6-DoF
    assert.equal(
      evaluateDriftRelockPrompt(
        { elapsedSec: 25, yawDriftDegPerMin: 9.5, maxYawStepDeg: 4, trackingLossCount: 0, relocalizationCount: 0 },
        { calibrationReady: false, webxrActive: false, dismissedAtMs: 0, nowMs: now }
      ).shouldPrompt,
      false
    );
    assert.equal(
      evaluateDriftRelockPrompt(
        { elapsedSec: 25, yawDriftDegPerMin: 9.5, maxYawStepDeg: 4, trackingLossCount: 0, relocalizationCount: 0 },
        { calibrationReady: true, webxrActive: true, dismissedAtMs: 0, nowMs: now }
      ).shouldPrompt,
      false
    );
    // Fires on high yaw drift after >= 15s
    const driftPrompt = evaluateDriftRelockPrompt(
      { elapsedSec: 20, yawDriftDegPerMin: 7.2, maxYawStepDeg: 4, trackingLossCount: 0, relocalizationCount: 0 },
      { calibrationReady: true, webxrActive: false, dismissedAtMs: 0, nowMs: now }
    );
    assert.equal(driftPrompt.shouldPrompt, true);
    assert.equal(driftPrompt.reason, 'yaw_drift');

    // Fires on repeated tracking drops even early in session
    const dropPrompt = evaluateDriftRelockPrompt(
      { elapsedSec: 8, yawDriftDegPerMin: 1.0, maxYawStepDeg: 2, trackingLossCount: 2, relocalizationCount: 0 },
      { calibrationReady: true, webxrActive: false, dismissedAtMs: 0, nowMs: now }
    );
    assert.equal(dropPrompt.shouldPrompt, true);
    assert.equal(dropPrompt.reason, 'tracking_drops');

    // Snoozed for 2 minutes after dismiss
    assert.equal(
      evaluateDriftRelockPrompt(
        { elapsedSec: 25, yawDriftDegPerMin: 9.5, maxYawStepDeg: 12, trackingLossCount: 2, relocalizationCount: 3 },
        { calibrationReady: true, webxrActive: false, dismissedAtMs: now - 30_000, nowMs: now }
      ).shouldPrompt,
      false
    );
  });

  test('Signed-out mobile guests can contribute rate-limited pre-mint geometry & drift without uploading images or touching minted parcels, and Admin Reset clears stale baseline safely', async () => {
    const mobileUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const guestLat = 37.76151;
    const guestLng = -122.43521;
    const guestGeo7 = encodeGeohash(guestLat, guestLng, 7);
    const guestGeoKey = `GEO:${guestGeo7.toUpperCase()}`;

    // 1. Minted parcel STILL rejects signed-out guests with 401
    const unauthParcelContrib = await apiJson('/api/lands/GLAND-9Q8YYX9/calibration/contribute', {
      method: 'POST',
      headers: { 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: guestLat,
        lng: guestLng,
        structural: makeRoomStructural(),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(unauthParcelContrib.status, 401);

    const unauthParcelDrift = await apiJson('/api/lands/GLAND-9Q8YYX9/calibration/drift', {
      method: 'POST',
      headers: { 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: guestLat,
        lng: guestLng,
        elapsedSec: 35,
        yawDriftDegPerMin: 5.5,
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(unauthParcelDrift.status, 401);

    // 2. Pre-mint `nearby` allows signed-out mobile guest geometry + strips diagnostic image
    const guestContrib = await apiJson('/api/lands/nearby/calibration/contribute', {
      method: 'POST',
      headers: { 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: guestLat,
        lng: guestLng,
        geohash: guestGeo7,
        guestSessionId: 'guest-sid-alpha',
        structural: makeRoomStructural(),
        sessionMetrics: {
          trackingSource: 'ios-compass-fused',
          cameraPitchDeg: -11.2,
          cameraRollDeg: 0.9,
          cameraFovDeg: 65
        },
        diagnosticSample: {
          imageDataUrl: TINY_JPEG_DATA_URL,
          width: 320,
          height: 240,
          structural: makeRoomStructural()
        },
        deviceProfile: { isMobile: true, os: 'iOS 18', browser: 'Safari', modelHint: 'iPhone' }
      })
    });
    assert.equal(guestContrib.status, 200, JSON.stringify(guestContrib.body));
    assert.equal(guestContrib.body.accepted, true);
    assert.equal(guestContrib.body.locationKey, guestGeoKey);
    assert.equal(guestContrib.body.sampleSaved, false, 'Guests must NEVER upload diagnostic images');

    // 3. Pre-mint `nearby` allows signed-out mobile guest drift report
    const guestDrift = await apiJson('/api/lands/nearby/calibration/drift', {
      method: 'POST',
      headers: { 'User-Agent': mobileUa },
      body: JSON.stringify({
        lat: guestLat,
        lng: guestLng,
        geohash: guestGeo7,
        guestSessionId: 'guest-sid-alpha',
        elapsedSec: 38,
        stableSec: 32,
        yawDriftDegPerMin: 6.4,
        maxYawStepDeg: 4.1,
        relocalizationCount: 1,
        trackingLossCount: 1,
        deviceProfile: { isMobile: true, os: 'iOS 18', browser: 'Safari' }
      })
    });
    assert.equal(guestDrift.status, 200, JSON.stringify(guestDrift.body));
    assert.equal(guestDrift.body.locationKey, guestGeoKey);
    assert.equal(guestDrift.body.avgYawDriftDegPerMin, 6.4);

    // 4. Strict rate limit blocks guest spam past 6/hour with 429
    let saw429 = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await apiJson('/api/lands/nearby/calibration/contribute', {
        method: 'POST',
        headers: { 'User-Agent': mobileUa },
        body: JSON.stringify({
          lat: guestLat,
          lng: guestLng,
          geohash: guestGeo7,
          guestSessionId: 'guest-sid-alpha',
          structural: makeRoomStructural(),
          deviceProfile: { isMobile: true }
        })
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'Expected 429 rate limit on repeated anonymous guest calibration posts');

    // 5. Admin Portal Reset Room Baseline clears spatial calibration, contributions & drift cleanly
    const adminAuth = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({
        devProfile: { email: 'calv2-admin@spray.land', name: 'Cal V2 Admin' }
      })
    });
    const adminToken = adminAuth.body.token;

    // Non-admin rejected
    const unauthReset = await apiJson(
      `/api/admin/v2/calibration/locations/${encodeURIComponent(guestGeoKey)}/reset`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    assert.equal(unauthReset.status, 401);

    // Admin reset succeeds
    const resetRes = await apiJson(
      `/api/admin/v2/calibration/locations/${encodeURIComponent(guestGeoKey)}/reset`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ reason: 'Room furniture rearranged' })
      }
    );
    assert.equal(resetRes.status, 200, JSON.stringify(resetRes.body));
    assert.equal(resetRes.body.reset, true);
    assert.equal(resetRes.body.locationKey, guestGeoKey);
    assert.ok(resetRes.body.clearedContributions >= 1);
    assert.ok(resetRes.body.clearedDriftReports >= 1);

    // Detail now returns 404 until next mobile user visits and rebuilds fresh baseline
    const afterResetDetail = await apiJson(
      `/api/admin/v2/calibration/locations/${encodeURIComponent(guestGeoKey)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(afterResetDetail.status, 404);
  });
});
