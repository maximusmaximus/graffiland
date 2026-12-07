import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canonicalAltitudeDatum,
  detectBrowserAltitudeDatum,
  estimateEgm96UndulationMeters,
  formatVerticalOffsetLabel,
  MAX_MANUAL_FLOOR_OFFSET_METERS,
  MIN_MANUAL_FLOOR_OFFSET_METERS,
  normalizeAltitudeToMsl,
  STANDARD_FLOOR_HEIGHT_METERS
} from '../shared/altitudeDatum.mjs';
import { computeOrientedFootprintLngLat } from '../shared/landVolume.mjs';
import {
  computeArLandPrismLocalGeometry,
  computeArSculptureVerticalY,
  resolveArLandVerticalFrame
} from '../client/src/utils/arLandHelpers.js';
import { resolveStableArWorldAnchor } from '../client/src/utils/arWalkingApproach.js';
import { ArPositionKalmanFilter } from '../client/src/utils/arSensorFusion.js';
import { verifyAndEnrichLocation } from '../server/services/pol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('EGM96 geoid undulation grid accurately normalizes major global datums and wraps longitude', () => {
  // Chico / Northern California (~39.7°N, -121.8°W): geoid lies ~27–33m below WGS84 ellipsoid
  const nCa = estimateEgm96UndulationMeters(39.7285, -121.8375);
  assert.ok(nCa !== null && nCa <= -24 && nCa >= -35, `Expected CA undulation around -29m, got ${nCa}`);

  // London (~51.5°N, -0.1°W): positive ~+45..+50m
  const nLondon = estimateEgm96UndulationMeters(51.5074, -0.1278);
  assert.ok(nLondon !== null && nLondon >= 40 && nLondon <= 55, `Expected London ~+46m, got ${nLondon}`);

  // Tokyo (~35.7°N, +139.7°E): positive ~+20..+42m
  const nTokyo = estimateEgm96UndulationMeters(35.6762, 139.6503);
  assert.ok(nTokyo !== null && nTokyo >= 18 && nTokyo <= 42, `Expected Tokyo ~+30m, got ${nTokyo}`);

  // Southern India (~8°N, +77°E): deep Indian Ocean geoid low (~-80..-95m)
  const nIndia = estimateEgm96UndulationMeters(8.0, 77.0);
  assert.ok(nIndia !== null && nIndia <= -70 && nIndia >= -100, `Expected India low, got ${nIndia}`);

  // Antimeridian wrap continuity (-180° === +180°)
  assert.equal(
    estimateEgm96UndulationMeters(15, -180),
    estimateEgm96UndulationMeters(15, 180)
  );
  assert.equal(estimateEgm96UndulationMeters(NaN, 0), null);
});

test('detectBrowserAltitudeDatum and normalizeAltitudeToMsl align Android WGS84 with iOS MSL', () => {
  const androidUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36';
  const iosUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';
  const macSafariUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15';
  const winChromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';

  assert.equal(detectBrowserAltitudeDatum(androidUa), 'wgs84');
  assert.equal(detectBrowserAltitudeDatum(iosUa), 'egm96');
  assert.equal(detectBrowserAltitudeDatum(macSafariUa), 'egm96');
  assert.equal(detectBrowserAltitudeDatum(winChromeUa), 'unknown');
  assert.equal(canonicalAltitudeDatum('android-wgs84-corrected'), 'egm96');
  assert.equal(canonicalAltitudeDatum('ellipsoidal'), 'wgs84');

  const lat = 39.7285;
  const lng = -121.8375;
  const nCa = estimateEgm96UndulationMeters(lat, lng);
  const iosNorm = normalizeAltitudeToMsl({ altitude: 65, lat, lng, userAgent: iosUa });
  const androidNorm = normalizeAltitudeToMsl({
    altitude: 65 + nCa, // h_WGS84 = H_MSL + N
    lat,
    lng,
    userAgent: androidUa
  });
  assert.equal(iosNorm.normalized, true);
  assert.equal(iosNorm.source, 'ios-msl');
  assert.equal(iosNorm.altitudeMslM, 65);
  assert.equal(androidNorm.normalized, true);
  assert.equal(androidNorm.source, 'android-wgs84-corrected');
  assert.ok(Math.abs(androidNorm.altitudeMslM - 65) <= 0.02);

  const missingNorm = normalizeAltitudeToMsl({ altitude: null, lat, lng, userAgent: androidUa });
  assert.equal(missingNorm.altitudeMslM, null);
  assert.equal(missingNorm.source, 'unavailable');
  assert.equal(missingNorm.normalized, false);
});

test('formatVerticalOffsetLabel formats same, fine, below, and above offsets cleanly', () => {
  assert.equal(formatVerticalOffsetLabel(0, 'imperial').relation, 'same');
  assert.equal(formatVerticalOffsetLabel(0, 'imperial').fullBadge, 'Same floor');

  const fine = formatVerticalOffsetLabel(-0.9, 'imperial');
  assert.equal(fine.relation, 'same');
  assert.match(fine.shortBadge, /↓ 3 ft/);

  const oneBelowImp = formatVerticalOffsetLabel(-STANDARD_FLOOR_HEIGHT_METERS, 'imperial');
  assert.equal(oneBelowImp.relation, 'below');
  assert.equal(oneBelowImp.floors, 1);
  assert.equal(oneBelowImp.shortBadge, '↓ 1F below');
  assert.match(oneBelowImp.fullBadge, /1 floor below · ~10 ft/);

  const twoAboveMetric = formatVerticalOffsetLabel(6.4, 'metric');
  assert.equal(twoAboveMetric.relation, 'above');
  assert.equal(twoAboveMetric.floors, 2);
  assert.equal(twoAboveMetric.shortBadge, '↑ 2F above');
  assert.match(twoAboveMetric.fullBadge, /2 floors above · ~6\.4 m/);
});

test('resolveArLandVerticalFrame gates cross-datum noise while auto-detecting confident upstairs climbs', () => {
  const lat = 39.7285;
  const lng = -121.8375;
  const nCa = estimateEgm96UndulationMeters(lat, lng);
  const land = {
    parcelId: 'GLAND-BARKINGLOT',
    volume: {
      parcelId: 'GLAND-BARKINGLOT',
      centerLat: lat,
      centerLng: lng,
      baseAltitudeM: 0,
      anchorAltitudeMslM: 65.0,
      altitudeAccuracyM: 1.5,
      altitudeSource: 'ios-msl'
    }
  };

  // Same floor: Android WGS84 viewer standing beside iOS ground-floor land stays on same plane
  const sameFloor = resolveArLandVerticalFrame({
    viewerLocation: {
      lat,
      lng,
      altitude: 65.0 + nCa,
      altitudeAccuracy: 1.5,
      altitudeDatum: 'wgs84'
    },
    parentLand: land
  });
  assert.equal(sameFloor.datumCompatible, true);
  assert.equal(sameFloor.autoDeltaY, 0);
  assert.equal(sameFloor.isBelowViewer, false);
  assert.equal(sameFloor.source, 'same-plane');
  assert.equal(sameFloor.floorY, -1.15);

  // Upstairs 1 floor (+3.4 m) with confident ±1.5 m accuracy: land shifts cleanly below viewer
  const upstairsAuto = resolveArLandVerticalFrame({
    viewerLocation: {
      lat,
      lng,
      altitude: 68.4 + nCa,
      altitudeAccuracy: 1.5,
      altitudeDatum: 'wgs84'
    },
    parentLand: land
  });
  assert.equal(upstairsAuto.confidenceOk, true);
  assert.equal(upstairsAuto.source, 'gps-auto');
  assert.equal(upstairsAuto.isBelowViewer, true);
  assert.ok(Math.abs(upstairsAuto.totalDeltaY - -3.4) <= 0.05);
  assert.ok(Math.abs(upstairsAuto.floorY - -4.55) <= 0.05);
  assert.ok(Math.abs(upstairsAuto.upstairsAnchorDyM - 3.4) <= 0.05);

  // Noisy indoor GPS (±15 m) with 4 m jump must NOT false-trigger automatic shift
  const noisyIndoor = resolveArLandVerticalFrame({
    viewerLocation: {
      lat,
      lng,
      altitude: 69.0,
      altitudeAccuracy: 15,
      altitudeDatum: 'egm96'
    },
    parentLand: land
  });
  assert.equal(noisyIndoor.confidenceOk, false);
  assert.equal(noisyIndoor.autoDeltaY, 0);
  assert.equal(noisyIndoor.source, 'same-plane');

  // Unknown datum must NEVER auto-shift across platforms
  const unknownDatum = resolveArLandVerticalFrame({
    viewerLocation: {
      lat,
      lng,
      altitude: 36.16,
      altitudeAccuracy: 1.2,
      altitudeDatum: 'unknown'
    },
    parentLand: land
  });
  assert.equal(unknownDatum.datumCompatible, false);
  assert.equal(unknownDatum.autoDeltaY, 0);

  // Sub-deadzone (< 1.8 m) difference stays same-plane
  const deadzone = resolveArLandVerticalFrame({
    viewerLocation: {
      lat,
      lng,
      altitude: 66.2,
      altitudeAccuracy: 1.0,
      altitudeDatum: 'egm96'
    },
    parentLand: land
  });
  assert.equal(deadzone.autoDeltaY, 0);
  assert.equal(deadzone.source, 'same-plane');

  // Manual floor stepper overrides immediately even when GPS is noisy
  const manualDown = resolveArLandVerticalFrame({
    viewerLocation: { lat, lng, altitude: null, altitudeAccuracy: null },
    parentLand: land,
    manualFloorOffsetMeters: -3.2
  });
  assert.equal(manualDown.source, 'manual');
  assert.equal(manualDown.isBelowViewer, true);
  assert.equal(manualDown.totalDeltaY, -3.2);
  assert.equal(manualDown.floorY, -4.35);
  assert.equal(manualDown.upstairsAnchorDyM, 3.2);

  // Manual clamps to [-64, +128]
  assert.equal(
    resolveArLandVerticalFrame({ parentLand: land, manualFloorOffsetMeters: -999 }).manualDeltaY,
    MIN_MANUAL_FLOOR_OFFSET_METERS
  );
  assert.equal(
    resolveArLandVerticalFrame({ parentLand: land, manualFloorOffsetMeters: 999 }).manualDeltaY,
    MAX_MANUAL_FLOOR_OFFSET_METERS
  );
});

test('resolveArLandVerticalFrame falls back to earliest human sculpture elevation for legacy lands', () => {
  const lat = 39.7285;
  const lng = -121.8375;
  const legacyLand = {
    parcelId: 'GLAND-LEGACY',
    volume: { parcelId: 'GLAND-LEGACY', centerLat: lat, centerLng: lng, baseAltitudeM: 0 }
  };
  const legacySculptures = [
    {
      id: 'agent-1',
      creatorSub: 'agent:0xabc',
      createdAt: '2026-01-01T00:00:00Z',
      elevation: { anchorAltitudeMslMeters: 99, altitudeMslSource: 'ios-msl', altitudeAccuracyMeters: 1 }
    },
    {
      id: 'human-1',
      creatorSub: 'user-1',
      createdAt: '2026-01-02T00:00:00Z',
      elevation: { anchorAltitudeMslMeters: 62, altitudeMslSource: 'ios-msl', altitudeAccuracyMeters: 1.5 }
    }
  ];
  const frame = resolveArLandVerticalFrame({
    viewerLocation: { lat, lng, altitude: 66.0, altitudeAccuracy: 1.5, altitudeDatum: 'egm96' },
    parentLand: legacyLand,
    landSculptures: legacySculptures
  });
  assert.equal(frame.landAltMsl, 62);
  assert.equal(frame.isBelowViewer, true);
  assert.equal(frame.totalDeltaY, -4);

  // Terrain DEM fallback uses conservative accuracy so a 3m hill drift won't trigger, but 12m balcony will
  const demLand = {
    parcelId: 'GLAND-DEM',
    volume: {
      parcelId: 'GLAND-DEM',
      centerLat: lat,
      centerLng: lng,
      baseAltitudeM: 0,
      anchorAltitudeMslM: 60,
      altitudeSource: 'terrain-dem'
    }
  };
  const slightSlope = resolveArLandVerticalFrame({
    viewerLocation: { lat, lng, altitude: 63.0, altitudeAccuracy: 2.0, altitudeDatum: 'egm96' },
    parentLand: demLand
  });
  assert.equal(slightSlope.autoDeltaY, 0);

  const highBalcony = resolveArLandVerticalFrame({
    viewerLocation: { lat, lng, altitude: 72.0, altitudeAccuracy: 2.0, altitudeDatum: 'egm96' },
    parentLand: demLand
  });
  assert.equal(highBalcony.isBelowViewer, true);
  assert.equal(highBalcony.totalDeltaY, -12);
});

test('computeArSculptureVerticalY and prism geometry shift custom-3d and voxel art rigidly below viewer', () => {
  const footprint = computeOrientedFootprintLngLat({
    lat: 39.7285,
    lng: -121.8375,
    widthMeters: 8,
    depthMeters: 8,
    rotationDeg: 0
  });
  const land = {
    parcelId: 'GLAND-BARKINGLOT',
    volume: {
      parcelId: 'GLAND-BARKINGLOT',
      centerLat: 39.7285,
      centerLng: -121.8375,
      widthMeters: 8,
      depthMeters: 8,
      heightMeters: 3.0,
      rotationDeg: 0,
      baseAltitudeM: 0,
      corners: footprint.corners
    }
  };
  const doghouse = {
    id: 'doghouse',
    modelType: 'custom-3d',
    customModel: { format: 'glb' },
    anchorOffset: { dy: 0 }
  };
  const upstairsChair = {
    id: 'upstairs-chair',
    modelType: 'custom-3d',
    customModel: { format: 'glb' },
    anchorOffset: { dy: 3.2 }
  };
  const heartVoxel = {
    id: 'heart',
    modelType: 'voxel',
    anchorOffset: { dy: 0 },
    elevation: { sculptureVerticalMinM: -0.4 }
  };

  // 1 floor below (-3.2 m => landFloorY = -4.35)
  assert.equal(
    computeArSculptureVerticalY({ sculpture: doghouse, parentLand: land, landFloorY: -4.35, landVerticalDeltaY: -3.2 }),
    -4.35
  );
  // Item published upstairs on the same land (+3.2 m anchorOffset.dy) lands right on viewer's floor (-1.15)
  assert.equal(
    computeArSculptureVerticalY({ sculpture: upstairsChair, parentLand: land, landFloorY: -4.35, landVerticalDeltaY: -3.2 }),
    -1.15
  );
  // Voxel heart shifts rigidly by -3.2 m (NO clamp back to -2.5 m or -1.15 m!)
  assert.equal(
    computeArSculptureVerticalY({ sculpture: heartVoxel, parentLand: land, landFloorY: -4.35, landVerticalDeltaY: -3.2 }),
    -3.2
  );
  // 3 floors below (-9.6 m => landFloorY = -10.75) also shifts rigidly without clipping
  assert.equal(
    computeArSculptureVerticalY({ sculpture: heartVoxel, parentLand: land, landFloorY: -10.75, landVerticalDeltaY: -9.6 }),
    -9.6
  );
  // Prism baseY honors unified landFloorY
  const prism = computeArLandPrismLocalGeometry({
    location: { lat: 39.7285, lng: -121.8375 },
    volume: land.volume,
    baseY: -4.35
  });
  assert.ok(prism);
  assert.equal(prism.baseY, -4.35);
  assert.ok(Math.abs(prism.topY - -1.35) <= 0.01);

  // Legacy callers without landFloorY remain backward compatible
  assert.equal(
    computeArSculptureVerticalY({
      sculpture: { modelType: 'custom-3d', customModel: { format: 'glb' }, altitude: 36.16 },
      viewerAltitude: 65,
      parentLand: land,
      groundY: -1.15
    }),
    -1.15
  );
});

test('resolveStableArWorldAnchor tracks vertical upstairs climb without unfreezing lat/lng', () => {
  const initial = resolveStableArWorldAnchor(null, {
    lat: 39.7285,
    lng: -121.8375,
    accuracy: 5,
    altitude: 65.0,
    altitudeMsl: 65.0,
    altitudeAccuracy: 2.0,
    altitudeDatum: 'egm96',
    altitudeMslNormalized: true
  });
  assert.equal(initial.altitudeMsl, 65.0);

  // Walk straight upstairs (0 m horizontal, +3.4 m vertical, clean ±2.5 m accuracy)
  const upstairs = resolveStableArWorldAnchor(initial, {
    lat: 39.728505,
    lng: -121.837505,
    accuracy: 5,
    altitude: 68.4,
    altitudeMsl: 68.4,
    altitudeAccuracy: 2.5,
    altitudeDatum: 'egm96',
    altitudeMslNormalized: true
  });
  assert.equal(upstairs.lat, initial.lat, 'Horizontal lat should remain frozen during stationary vertical climb');
  assert.equal(upstairs.lng, initial.lng, 'Horizontal lng should remain frozen during stationary vertical climb');
  assert.equal(upstairs.altitudeMsl, 68.4);

  // Reject noisy vertical jump (±14 m altitudeAccuracy)
  const noisy = resolveStableArWorldAnchor(upstairs, {
    lat: 39.728505,
    lng: -121.837505,
    accuracy: 5,
    altitude: 80.0,
    altitudeMsl: 80.0,
    altitudeAccuracy: 14.0,
    altitudeDatum: 'egm96',
    altitudeMslNormalized: true
  });
  assert.equal(noisy, upstairs);

  // WebXR stays frozen under 35 m macro relocation
  const xrFrozen = resolveStableArWorldAnchor(
    upstairs,
    { lat: 39.728505, lng: -121.837505, accuracy: 3, altitude: 74, altitudeMsl: 74, altitudeAccuracy: 1 },
    { webxrActive: true }
  );
  assert.equal(xrFrozen, upstairs);
});

test('ArPositionKalmanFilter handles null altitude safely and rejects degraded indoor spikes', () => {
  const kf = new ArPositionKalmanFilter();
  const f1 = kf.updateGps(
    { coords: { latitude: 39.7285, longitude: -121.8375, accuracy: 5, altitude: null, altitudeAccuracy: null } },
    1000
  );
  assert.equal(f1.altitude, null, 'null altitude must NOT coerce to 0m sea level');
  assert.equal(f1.altitudeAccuracy, null, 'null altitudeAccuracy must NOT coerce to 0m');

  const f2 = kf.updateGps(
    { coords: { latitude: 39.7285, longitude: -121.8375, accuracy: 4, altitude: 65.0, altitudeAccuracy: 2.0 } },
    2000
  );
  assert.equal(f2.altitude, 65.0);
  assert.equal(f2.altitudeAccuracy, 2.0);

  // Degraded indoor spike (altitudeAccuracy = 25m) is ignored completely
  const fSpike = kf.updateGps(
    { coords: { latitude: 39.7285, longitude: -121.8375, accuracy: 6, altitude: 92.0, altitudeAccuracy: 25.0 } },
    3000
  );
  assert.equal(fSpike.altitude, 65.0);
  assert.equal(fSpike.altitudeAccuracy, 2.0);

  // Genuine clean climb (altitudeAccuracy = 1.5m) blends sharply upward
  const fClimb = kf.updateGps(
    { coords: { latitude: 39.7285, longitude: -121.8375, accuracy: 4, altitude: 68.4, altitudeAccuracy: 1.5 } },
    4000
  );
  assert.ok(fClimb.altitude > 66.5 && fClimb.altitude <= 68.4, `Expected climb blend, got ${fClimb.altitude}`);
});

test('verifyAndEnrichLocation stores normalized EGM96/MSL elevation metadata and accurate heightAboveGround', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('open-meteo')) {
      return new Response(JSON.stringify({ elevation: [65.0] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ display_name: 'Chico, CA', address: { country: 'US' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  try {
    const lat = 39.7285;
    const lng = -121.8375;
    const nCa = estimateEgm96UndulationMeters(lat, lng);
    const bundle = await verifyAndEnrichLocation(
      {
        lat,
        lng,
        accuracy: 6,
        altitude: 68.2 + nCa, // Android WGS84, 3.2m above 65m ground DEM
        altitudeAccuracy: 2.0,
        altitudeDatum: 'wgs84'
      },
      {
        gpsSamples: [
          { lat, lng, ts: 1000 },
          { lat: lat + 0.00001, lng, ts: 2500 }
        ],
        gyroSamples: 12,
        cameraFrames: 8,
        opticalFlowCorrelation: 0.7,
        visualDHash: 'abcd1234abcd1234'
      },
      'user-test-1'
    );
    assert.equal(bundle.elevation.altitudeDatum, 'wgs84');
    assert.equal(bundle.elevation.altitudeMslSource, 'android-wgs84-corrected');
    assert.ok(Math.abs(bundle.elevation.anchorAltitudeMslMeters - 68.2) <= 0.05);
    assert.ok(
      Math.abs(bundle.elevation.heightAboveGroundMeters - 3.2) <= 0.05,
      `Expected ~+3.2m above DEM instead of bogus -27m geoid offset, got ${bundle.elevation.heightAboveGroundMeters}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('schema, D1 migrations, CD workflow, and AR UI/depth cue wiring are complete', () => {
  const schema = readRepo('worker/schema.sql');
  const migration = readRepo('worker/migrations/0024_land_volume_altitude_datum.sql');
  const cdCanary = readRepo('.github/workflows/cd-canary.yml');
  const dbMjs = readRepo('server/db.mjs');
  const useArPreview = readRepo('client/src/hooks/useARPreview.js');
  const viewport = readRepo('client/src/components/studio/ARViewportCanvas.jsx');
  const hud = readRepo('client/src/components/studio/StudioHudTopBar.jsx');
  const publishModal = readRepo('client/src/components/studio/PublishSculptureModal.jsx');
  const mobileStudio = readRepo('client/src/components/MobileStudio.jsx');
  const css = readRepo('client/src/styles.css');

  for (const col of ['anchor_altitude_msl_m', 'altitude_accuracy_m', 'altitude_source']) {
    assert.match(schema, new RegExp(col));
    assert.match(migration, new RegExp(col));
    assert.match(cdCanary, new RegExp(`ALTER TABLE land_volumes ADD COLUMN ${col}`));
    assert.match(dbMjs, new RegExp(`ALTER TABLE land_volumes ADD COLUMN ${col}`));
  }

  // Sub-floor x-ray tint + dashed floor-slice footprint ring + drop lines + sessionStorage persistence
  assert.match(useArPreview, /sprayland_ar_floor_offsets_v1/);
  assert.match(useArPreview, /SUB_FLOOR_XRAY_TINT_HEX = 0x66a3e0/);
  assert.match(useArPreview, /isFloorSliceGuide: true/);
  assert.match(useArPreview, /LineDashedMaterial/);
  assert.match(useArPreview, /computeLineDistances\(\)/);
  assert.match(useArPreview, /landFloorY: landFrame \? landFrame\.floorY : null/);

  // 60Hz loop preserves below-floor opacity scale & x-ray tint + emits pitch-based look cues
  assert.match(viewport, /ud\.prismWireScale/);
  assert.match(viewport, /ud\.prismWallScale/);
  assert.match(viewport, /ud\.isBelowFloor/);
  assert.match(viewport, /onVerticalLookCueChange/);
  assert.match(viewport, /↓ Look down ·/);
  assert.match(viewport, /↑ Look up ·/);

  // HUD floor stepper controls & look cue
  for (const id of [
    'ar-floor-offset-toggle',
    'ar-floor-stepper',
    'ar-floor-step-down',
    'ar-floor-nudge-down',
    'ar-floor-reset',
    'ar-floor-nudge-up',
    'ar-floor-step-up',
    'ar-vertical-look-cue'
  ]) {
    assert.match(hud, new RegExp(`data-testid="${id}"`));
  }

  // Upstairs publish anchorOffset.dy toggle + MobileStudio wiring
  assert.match(publishModal, /data-testid="publish-upstairs-floor-toggle"/);
  assert.match(publishModal, /Place on my floor/);
  assert.match(mobileStudio, /upstairsPublishDyM/);
  assert.match(mobileStudio, /onStepLandFloor=\{ar\.stepLandFloorOffset\}/);
  assert.match(mobileStudio, /onToggleAnchorOnViewerFloor=\{setAnchorOnViewerFloor\}/);

  // CSS classes present
  assert.match(css, /\.ar-floor-offset-toggle/);
  assert.match(css, /\.ar-floor-stepper/);
  assert.match(css, /\.ar-vertical-look-cue/);
  assert.match(css, /\.publish-upstairs-floor-toggle/);
});
