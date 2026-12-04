import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rectsOverlap } from '../client/src/utils/canvasLabelLayout.js';
import {
  computeExpandedMobileMapFit,
  resolveParcelVolume,
  selectNearbyExpandedLandGroup
} from '../client/src/utils/landPreviewHelpers.js';
import {
  buildProjectedLandBox,
  computeFloatingLandLabelBox,
  computeSideArtworkCallouts
} from '../client/src/utils/map3dLabelOverlay.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeLandEntry({ parcelId, customName, lat, lng, w = 3, d = 2.1, h = 2.2, rotationDeg = 0 }) {
  const parcel = {
    parcelId,
    customName,
    centerLat: lat,
    centerLng: lng,
    volume: {
      parcelId,
      centerLat: lat,
      centerLng: lng,
      widthMeters: w,
      depthMeters: d,
      heightMeters: h,
      baseAltitudeM: 0,
      rotationDeg
    }
  };
  return {
    parcel,
    volume: resolveParcelVolume(parcel)
  };
}

describe('Mobile Expanded Map 80-90% Fit & Object-Clear Label Placement', () => {
  test('1. Expanded mobile map excludes distant 0.3-0.5 mi lands and zooms targeted Twin Palms land to 80-90% of mobile viewport', () => {
    // Reproduces the exact screenshot scenario: #1 Twin Palms (9.6 x 6.7 x 7.3 ft = 2.93 x 2.04 x 2.22 m)
    // with other Nearest lands 0.3 mi (~480m), 0.4 mi (~640m), and 0.5 mi (~800m) away.
    const twinPalms = makeLandEntry({
      parcelId: 'GLAND-TWIN1',
      customName: 'Twin Palms',
      lat: 39.7285,
      lng: -121.8375,
      w: 2.93,
      d: 2.04,
      h: 2.22
    });
    const distantSuitable = makeLandEntry({
      parcelId: 'GLAND-DIST1',
      customName: 'SUITABLE FOR MINORS',
      lat: 39.7242, // ~478 m south (~0.3 mi)
      lng: -121.8375,
      w: 20,
      d: 18,
      h: 14
    });
    const distantOutdoor = makeLandEntry({
      parcelId: 'GLAND-DIST2',
      customName: 'OUTDOOR THEATER',
      lat: 39.7228, // ~634 m south (~0.4 mi)
      lng: -121.839,
      w: 25,
      d: 20,
      h: 16
    });
    const distantNoMasters = makeLandEntry({
      parcelId: 'GLAND-DIST3',
      customName: 'NO MASTERS',
      lat: 39.7285,
      lng: -121.8468, // ~800 m west (~0.5 mi)
      w: 18,
      d: 16,
      h: 12
    });

    const entries = [twinPalms, distantSuitable, distantOutdoor, distantNoMasters];
    const group = selectNearbyExpandedLandGroup(twinPalms, entries);
    assert.deepEqual(
      group.map((e) => e.parcel.parcelId),
      ['GLAND-TWIN1'],
      'Distant 0.3-0.5 mi lands must never pull the expanded mobile fit out to city scale'
    );

    const fit = computeExpandedMobileMapFit({
      targetEntry: twinPalms,
      entries,
      viewportWidth: 390,
      viewportHeight: 600,
      includeNearbyGroup: true
    });
    assert.ok(fit);
    assert.equal(fit.groupItems.length, 1);
    assert.ok(
      fit.zoom >= 21.8 && fit.zoom <= 22.5,
      `Expected close zoomed-in fit for Twin Palms, got z${fit.zoom}`
    );
    const dominantFill = Math.max(fit.viewportWidthFill, fit.viewportHeightFill);
    assert.ok(
      dominantFill >= 0.8 && dominantFill <= 0.9,
      `Expected Twin Palms to fill 80-90% of mobile viewport, got ${(dominantFill * 100).toFixed(1)}%`
    );

    // Medium land and tall tower land both hit 80-90% along their limiting axis without clipping
    const mediumLand = makeLandEntry({
      parcelId: 'GLAND-MED1',
      customName: 'Plaza Stage',
      lat: 39.7285,
      lng: -121.8375,
      w: 14,
      d: 11,
      h: 9
    });
    const mediumFit = computeExpandedMobileMapFit({
      targetEntry: mediumLand,
      entries: [mediumLand],
      viewportWidth: 390,
      viewportHeight: 600
    });
    const mediumDominant = Math.max(mediumFit.viewportWidthFill, mediumFit.viewportHeightFill);
    assert.ok(
      mediumDominant >= 0.8 && mediumDominant <= 0.9,
      `Expected medium land fill 80-90%, got ${(mediumDominant * 100).toFixed(1)}%`
    );

    const tallLand = makeLandEntry({
      parcelId: 'GLAND-TALL1',
      customName: 'Sky Spire',
      lat: 39.7285,
      lng: -121.8375,
      w: 8,
      d: 8,
      h: 34
    });
    const tallFit = computeExpandedMobileMapFit({
      targetEntry: tallLand,
      entries: [tallLand],
      viewportWidth: 390,
      viewportHeight: 600
    });
    const tallDominant = Math.max(tallFit.viewportWidthFill, tallFit.viewportHeightFill);
    assert.ok(
      tallDominant >= 0.8 && tallDominant <= 0.9,
      `Expected tall land fill 80-90%, got ${(tallDominant * 100).toFixed(1)}%`
    );
  });

  test('2. Expanded mobile map frames a tight nearby group of adjacent lands to 80-90% while excluding distant outliers', () => {
    // Tight downtown cluster: 3 adjacent lands within ~10-20m of each other, plus a distant 0.5mi land
    const landA = makeLandEntry({
      parcelId: 'GLAND-BLK-A',
      customName: 'Olde BCACTV',
      lat: 39.7285,
      lng: -121.8375,
      w: 14,
      d: 12,
      h: 10
    });
    const landB = makeLandEntry({
      parcelId: 'GLAND-BLK-B',
      customName: 'DRUGDEN',
      lat: 39.72868, // ~20 m north
      lng: -121.83735, // ~13 m east
      w: 16,
      d: 14,
      h: 12
    });
    const landC = makeLandEntry({
      parcelId: 'GLAND-BLK-C',
      customName: 'Post Office VR',
      lat: 39.72845,
      lng: -121.83776, // ~22 m west
      w: 12,
      d: 10,
      h: 9
    });
    const farOutlier = makeLandEntry({
      parcelId: 'GLAND-FAR',
      customName: 'ONEMILE OF FUN',
      lat: 39.735, // ~720 m away
      lng: -121.8375,
      w: 20,
      d: 20,
      h: 15
    });

    const entries = [farOutlier, landA, landB, landC];
    const group = selectNearbyExpandedLandGroup(landA, entries);
    assert.deepEqual(
      group.map((e) => e.parcel.parcelId).sort(),
      ['GLAND-BLK-A', 'GLAND-BLK-B', 'GLAND-BLK-C'],
      'Nearby block cluster should include all 3 adjacent lands and exclude the 720m outlier'
    );

    const groupFit = computeExpandedMobileMapFit({
      targetEntry: landA,
      entries,
      viewportWidth: 390,
      viewportHeight: 620,
      includeNearbyGroup: true
    });
    assert.ok(groupFit);
    assert.equal(groupFit.groupItems.length, 3);
    const groupDominant = Math.max(groupFit.viewportWidthFill, groupFit.viewportHeightFill);
    assert.ok(
      groupDominant >= 0.8 && groupDominant <= 0.9,
      `Expected nearby group fill 80-90%, got ${(groupDominant * 100).toFixed(1)}%`
    );
  });

  test('3. Zoomed-in mobile artwork labels move DOWN or UP out of the way of 3D objects on the land with zero overlap', () => {
    const vw = 390;
    const vh = 600;
    // Zoomed-in 85%-width land prism matching the Twin Palms expanded mobile screenshot
    const zoomedPrism = {
      bottom: [
        { x: 14, y: 375 },
        { x: 105, y: 295 },
        { x: 342, y: 345 },
        { x: 268, y: 445 }
      ],
      top: [
        { x: 14, y: 175 },
        { x: 105, y: 112 },
        { x: 342, y: 155 },
        { x: 268, y: 240 }
      ]
    };
    const landBox = buildProjectedLandBox(zoomedPrism);
    const topHudRect = { x: 0, y: 0, w: vw, h: 46 };
    const landPillRect = { x: 40, y: 52, w: 235, h: 36 };

    const sculptures = [
      { id: 'sc-l-shape', title: 'L shape', voxelCount: 44, lat: 39.7285, lng: -121.83751 },
      { id: 'sc-drawings', title: 'Drawings fun', voxelCount: 489, lat: 39.7285, lng: -121.8375 },
      { id: 'sc-plant', title: 'First Plant 🌿', voxelCount: 1084, lat: 39.7285, lng: -121.83749 }
    ];

    // Scenario A: All 3 artworks sit in the UPPER half of the land (exact Twin Palms screenshot!)
    const upperPositions = {
      'sc-l-shape': { pt: { x: 105, y: 140 }, bounds: { x: 88, y: 118, w: 34, h: 44 } },
      'sc-drawings': { pt: { x: 145, y: 172 }, bounds: { x: 112, y: 148, w: 66, h: 48 } },
      'sc-plant': { pt: { x: 274, y: 196 }, bounds: { x: 240, y: 170, w: 68, h: 52 } }
    };
    const upperCallouts = computeSideArtworkCallouts({
      sculptures,
      volume: { centerLat: 39.7285, centerLng: -121.8375, heightMeters: 2.22 },
      viewportWidth: vw,
      viewportHeight: vh,
      topInsetPx: 52,
      bottomInsetPx: 50,
      marginPx: 8,
      labelHeight: 26,
      gapPx: 6,
      landBox,
      dockOutsideBox: false,
      avoidRects: [topHudRect, landPillRect],
      avoidObjects: true,
      projectScreenPt: (_lng, _lat, _alt, sc) => upperPositions[sc.id].pt,
      projectObjectBounds: (sc) => upperPositions[sc.id].bounds
    });

    assert.equal(upperCallouts.length, 3);
    for (let i = 0; i < upperCallouts.length; i += 1) {
      const c = upperCallouts[i];
      const cRect = { x: c.x, y: c.y, w: c.width, h: c.height };
      assert.equal(rectsOverlap(cRect, topHudRect, 0), false, `${c.title} overlapped top HUD`);
      assert.equal(rectsOverlap(cRect, landPillRect, 0), false, `${c.title} overlapped land pill`);
      for (const sc of sculptures) {
        assert.equal(
          rectsOverlap(cRect, upperPositions[sc.id].bounds, 0),
          false,
          `Label "${c.title}" (${JSON.stringify(cRect)}) must NOT cover object "${sc.title}" (${JSON.stringify(upperPositions[sc.id].bounds)})`
        );
      }
      for (let j = i + 1; j < upperCallouts.length; j += 1) {
        const other = upperCallouts[j];
        assert.equal(
          rectsOverlap(cRect, { x: other.x, y: other.y, w: other.width, h: other.height }, 0),
          false,
          `Labels "${c.title}" and "${other.title}" must not overlap`
        );
      }
    }
    const plantLabel = upperCallouts.find((c) => c.sculptureId === 'sc-plant');
    assert.ok(
      plantLabel.y >= upperPositions['sc-plant'].bounds.y + upperPositions['sc-plant'].bounds.h,
      `Expected "First Plant" label to move cleanly DOWN below the plant sculpture, got y=${plantLabel.y}`
    );

    // Scenario B: All 3 artworks sit near the BOTTOM of the land -> labels move cleanly UP above objects!
    const lowerPositions = {
      'sc-l-shape': { pt: { x: 105, y: 448 }, bounds: { x: 88, y: 426, w: 34, h: 44 } },
      'sc-drawings': { pt: { x: 155, y: 478 }, bounds: { x: 122, y: 454, w: 66, h: 48 } },
      'sc-plant': { pt: { x: 274, y: 500 }, bounds: { x: 240, y: 472, w: 68, h: 54 } }
    };
    const lowerCallouts = computeSideArtworkCallouts({
      sculptures,
      volume: { centerLat: 39.7285, centerLng: -121.8375, heightMeters: 2.22 },
      viewportWidth: vw,
      viewportHeight: vh,
      topInsetPx: 52,
      bottomInsetPx: 50,
      marginPx: 8,
      labelHeight: 26,
      gapPx: 6,
      landBox,
      dockOutsideBox: false,
      avoidRects: [topHudRect, landPillRect],
      avoidObjects: true,
      projectScreenPt: (_lng, _lat, _alt, sc) => lowerPositions[sc.id].pt,
      projectObjectBounds: (sc) => lowerPositions[sc.id].bounds
    });

    assert.equal(lowerCallouts.length, 3);
    for (const c of lowerCallouts) {
      const cRect = { x: c.x, y: c.y, w: c.width, h: c.height };
      assert.ok(
        c.y + c.height <= lowerPositions['sc-l-shape'].bounds.y,
        `Expected label "${c.title}" to move UP above lower objects (<= 426), got y=${c.y}..${c.y + c.height}`
      );
      assert.equal(rectsOverlap(cRect, landPillRect, 0), false);
    }

    // Scenario C: Objects centered in the MIDDLE -> splits cleanly UP (top objects) and DOWN (bottom objects)!
    const midSculptures = [
      { id: 'sc-top-r', title: 'Upper Statue', voxelCount: 120, lat: 39.7285, lng: -121.83749 },
      { id: 'sc-bot-r', title: 'Lower Fountain', voxelCount: 240, lat: 39.7285, lng: -121.83748 }
    ];
    const midPositions = {
      'sc-top-r': { pt: { x: 270, y: 245 }, bounds: { x: 240, y: 222, w: 60, h: 46 } },
      'sc-bot-r': { pt: { x: 280, y: 315 }, bounds: { x: 250, y: 292, w: 60, h: 46 } }
    };
    const midCallouts = computeSideArtworkCallouts({
      sculptures: midSculptures,
      volume: { centerLat: 39.7285, centerLng: -121.8375, heightMeters: 2.22 },
      viewportWidth: vw,
      viewportHeight: vh,
      topInsetPx: 52,
      bottomInsetPx: 50,
      marginPx: 8,
      labelHeight: 26,
      gapPx: 6,
      landBox,
      dockOutsideBox: false,
      avoidRects: [topHudRect, landPillRect],
      avoidObjects: true,
      projectScreenPt: (_lng, _lat, _alt, sc) => midPositions[sc.id].pt,
      projectObjectBounds: (sc) => midPositions[sc.id].bounds
    });
    const topR = midCallouts.find((c) => c.sculptureId === 'sc-top-r');
    const botR = midCallouts.find((c) => c.sculptureId === 'sc-bot-r');
    assert.ok(topR && botR);
    assert.ok(
      topR.y + topR.height <= midPositions['sc-top-r'].bounds.y,
      `Expected upper object label to shift UP above objects, got y=${topR.y}`
    );
    assert.ok(
      botR.y >= midPositions['sc-bot-r'].bounds.y + midPositions['sc-bot-r'].bounds.h,
      `Expected lower object label to shift DOWN below objects, got y=${botR.y}`
    );
  });

  test('4. computeFloatingLandLabelBox shifts below land prism when top placement would cover tall objects and below is clear', () => {
    const tallTopPrism = {
      bottom: [
        { x: 40, y: 360 },
        { x: 350, y: 360 },
        { x: 350, y: 420 },
        { x: 40, y: 420 }
      ],
      top: [
        { x: 40, y: 65 },
        { x: 350, y: 65 },
        { x: 350, y: 120 },
        { x: 40, y: 120 }
      ]
    };
    // Object sits right behind where the clamped top land pill (y=52..86) would land
    const tallObjectRect = { x: 140, y: 58, w: 110, h: 120 };
    const shifted = computeFloatingLandLabelBox(tallTopPrism, {
      viewportWidth: 390,
      viewportHeight: 600,
      liftPx: 18,
      minY: 52,
      bottomInsetPx: 50,
      pillHeight: 34,
      approxWidth: 210,
      objectRects: [tallObjectRect]
    });
    assert.ok(shifted);
    assert.equal(shifted.placement, 'south');
    assert.ok(
      shifted.y >= 420,
      `Expected primary land pill to shift cleanly below prism when top collides with tall object, got y=${shifted.y}`
    );
  });

  test('5. MobileIsometricMap and MapView wire computeExpandedMobileMapFit and object-clear label projection', () => {
    const isoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const map2dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView.jsx'),
      'utf8'
    );
    assert.match(isoSrc, /computeExpandedMobileMapFit\(/);
    assert.match(isoSrc, /projectObjectBounds:\s*projectSculptureScreenBounds/);
    assert.match(isoSrc, /avoidObjects:\s*true/);
    assert.match(map2dSrc, /computeExpandedMobileMapFit\(/);
  });
});
