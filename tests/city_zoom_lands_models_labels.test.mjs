import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import {
  compute3DLandDistanceFade,
  computeOverviewVisualScale,
  DEFAULT_3D_DISTANCE_FADE,
  OVERVIEW_VISUAL_BOOST_MAX_SCALE,
  OVERVIEW_VISUAL_BOOST_MAX_ZOOM,
  resolveZoomAware3DFadeBounds,
  scaleVolumeForOverview
} from '../client/src/utils/prismDepthFade.js';
import {
  DESKTOP_MAP_IN_VIEW_MIN_ZOOM,
  DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS,
  selectDesktopActive3DLands
} from '../client/src/utils/map3dSculptureLayer.js';
import {
  MOBILE_3D_MAP_MAX_MODELS_OVERVIEW,
  selectPrioritizedThreeLayerSculptures
} from '../client/src/utils/mobileMapPerformance.js';
import { placeFloatingLabelRect, rectsOverlap } from '../client/src/utils/canvasLabelLayout.js';
import { computeNeighborEdgeArrows } from '../client/src/utils/neighborEdgeArrows.js';

describe('City & District Zoom: In-View Lands, 3D Models, Labels & Deduped Edge Arrows', () => {
  test('resolveZoomAware3DFadeBounds preserves 1-block street fade at zoom >= 16.5 and expands across viewport at city zoom', () => {
    const street = resolveZoomAware3DFadeBounds({
      zoom: 17,
      viewportWidth: 1280,
      viewportHeight: 800,
      centerLat: 36.118
    });
    assert.equal(street.blockFullMeters, DEFAULT_3D_DISTANCE_FADE.blockFullMeters);
    assert.equal(street.blockFadeEndMeters, DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters);
    assert.equal(street.isOverviewZoom, false);

    const city = resolveZoomAware3DFadeBounds({
      zoom: 12.8,
      viewportWidth: 1280,
      viewportHeight: 800,
      centerLat: 36.118
    });
    assert.equal(city.isOverviewZoom, true);
    assert.ok(
      city.blockFullMeters > 2500,
      `expected city-zoom full visibility radius > 2500m, got ${city.blockFullMeters}`
    );
    assert.ok(city.blockFadeEndMeters > city.blockFullMeters);

    // A Las Vegas Strip land 1.8km from viewport center must remain at full brightness at zoom 12.8
    const fadeCity = compute3DLandDistanceFade({
      avgDepth: 100,
      focusDepth: 100,
      pitchDeg: 52,
      distanceMeters: 1800,
      blockFullMeters: city.blockFullMeters,
      blockFadeEndMeters: city.blockFadeEndMeters
    });
    assert.equal(fadeCity.landAlpha, 1);
    assert.equal(fadeCity.labelAlpha, 1);
  });

  test('computeOverviewVisualScale & scaleVolumeForOverview keep exact 1:1 at street zoom and boost city-zoom prisms smoothly around center', () => {
    assert.equal(
      computeOverviewVisualScale({ zoom: OVERVIEW_VISUAL_BOOST_MAX_ZOOM, latitude: 36.118, footprintMeters: 20 }),
      1
    );
    assert.equal(computeOverviewVisualScale({ zoom: 17.5, latitude: 36.118, footprintMeters: 20 }), 1);

    const cityScale = computeOverviewVisualScale({ zoom: 12.8, latitude: 36.118, footprintMeters: 20 });
    assert.ok(
      cityScale >= 6 && cityScale <= OVERVIEW_VISUAL_BOOST_MAX_SCALE,
      `expected Las Vegas zoom 12.8 overview scale in [6, ${OVERVIEW_VISUAL_BOOST_MAX_SCALE}], got ${cityScale}`
    );

    const vol = {
      centerLat: 36.115,
      centerLng: -115.172,
      widthMeters: 20,
      depthMeters: 20,
      heightMeters: 18,
      corners: [
        [-115.1721, 36.1149],
        [-115.1719, 36.1149],
        [-115.1719, 36.1151],
        [-115.1721, 36.1151]
      ]
    };
    assert.equal(scaleVolumeForOverview(vol, 1), vol);

    const scaled = scaleVolumeForOverview(vol, cityScale);
    assert.equal(scaled.centerLat, vol.centerLat);
    assert.equal(scaled.centerLng, vol.centerLng);
    assert.ok(Math.abs(scaled.widthMeters - 20 * cityScale) < 1e-6);
    assert.ok(Math.abs(scaled.heightMeters - 18 * cityScale) < 1e-6);
    // Corner offsets from center scale identically in both axes
    const origDx = vol.corners[1][0] - vol.centerLng;
    const scaledDx = scaled.corners[1][0] - scaled.centerLng;
    assert.ok(Math.abs(scaledDx - origDx * cityScale) < 1e-9);
  });

  test('selectDesktopActive3DLands activates all visible Las Vegas artwork lands at city zoom when visibleParcelIds is passed while preserving legacy omission behavior', () => {
    const vegasParcels = [
      { parcelId: 'GLAND-9QQJ75VZ', centerLat: 36.1015, centerLng: -115.1727 },
      { parcelId: 'GLAND-9QQJ7JMS', centerLat: 36.1088, centerLng: -115.1726 },
      { parcelId: 'GLAND-9QQJ7NMX', centerLat: 36.1147, centerLng: -115.1725 },
      { parcelId: 'GLAND-9QQJE0QR', centerLat: 36.1264, centerLng: -115.1712 },
      { parcelId: 'GLAND-9QQJEEBB', centerLat: 36.1445, centerLng: -115.1558 },
      { parcelId: 'GLAND-FAR-AWAY', centerLat: 37.7955, centerLng: -122.3937 }
    ];
    const vegasSculptures = vegasParcels.slice(0, 5).map((p, idx) => ({
      id: `sc-${idx}`,
      parcelId: p.parcelId,
      lat: p.centerLat,
      lng: p.centerLng,
      modelType: 'custom-3d',
      customModel: { format: 'glb' }
    }));

    const cityVisible = selectDesktopActive3DLands({
      parcels: vegasParcels,
      sculptures: vegasSculptures,
      viewCenterLat: 36.118,
      viewCenterLng: -115.168,
      viewZoom: 12.8,
      visibleParcelIds: vegasParcels.slice(0, 5).map((p) => p.parcelId)
    });
    assert.equal(cityVisible.zoomedOut, false);
    assert.equal(cityVisible.activeParcelIds.size, 5);
    for (const p of vegasParcels.slice(0, 5)) {
      assert.ok(cityVisible.activeParcelIds.has(p.parcelId), `expected ${p.parcelId} active in view`);
    }
    assert.equal(cityVisible.activeParcelIds.has('GLAND-FAR-AWAY'), false);

    // Below DESKTOP_MAP_IN_VIEW_MIN_ZOOM (continental scale), still unmounts heavy models cleanly
    const continental = selectDesktopActive3DLands({
      parcels: vegasParcels,
      sculptures: vegasSculptures,
      viewCenterLat: 36.118,
      viewCenterLng: -115.168,
      viewZoom: DESKTOP_MAP_IN_VIEW_MIN_ZOOM - 1.5,
      visibleParcelIds: vegasParcels.slice(0, 5).map((p) => p.parcelId),
      alwaysIncludeClosestArtworkLand: false
    });
    assert.equal(continental.zoomedOut, true);
    assert.equal(continental.activeParcelIds.size, 0);

    // Legacy contract when visibleParcelIds is omitted remains zoomedOut at zoom 12.8
    const legacy = selectDesktopActive3DLands({
      parcels: vegasParcels,
      sculptures: vegasSculptures,
      viewCenterLat: 36.118,
      viewCenterLng: -115.168,
      viewZoom: 12.8,
      alwaysIncludeClosestArtworkLand: false
    });
    assert.equal(legacy.zoomedOut, true);
    assert.equal(legacy.activeParcelIds.size, 0);
    assert.ok(DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS >= 10);
  });

  test('computeNeighborEdgeArrows deduplicates identical truncated off-screen edge arrows (e.g. 5x PREMIUM Fremont 4.4mi)', () => {
    const fremontEntries = Array.from({ length: 6 }, (_, i) => ({
      parcel: {
        parcelId: `GLAND-FREMONT-${i + 1}`,
        name: `PREMIUM Fremont Bloom ${i + 1}`,
        volume: { centerLat: 36.1702 + i * 0.0001, centerLng: -115.143 + i * 0.0001 }
      },
      volume: { centerLat: 36.1702 + i * 0.0001, centerLng: -115.143 + i * 0.0001 },
      isSelected: false
    }));
    const distinctWest = {
      parcel: {
        parcelId: 'GLAND-WEST-1',
        name: 'SEBUH — Sky-High Plaza',
        volume: { centerLat: 37.7955, centerLng: -122.3937 }
      },
      volume: { centerLat: 37.7955, centerLng: -122.3937 },
      isSelected: false
    };

    const arrows = computeNeighborEdgeArrows({
      originCoords: { lat: 36.118, lng: -115.168 },
      otherEntries: [...fremontEntries, distinctWest],
      otherSculptures: [],
      projectLngLat: (lng, _lat) => {
        if (lng < -118) return { x: -800, y: -300, visible: true };
        return { x: 2200, y: 200, visible: true };
      },
      viewportWidth: 1280,
      viewportHeight: 800,
      bearingDeg: 0,
      maxArrows: 6,
      edgeOnly: true,
      unitSystem: 'imperial'
    });

    const fremontArrows = arrows.filter((a) => String(a.label || '').startsWith('PREMIUM Fremon'));
    assert.equal(
      fremontArrows.length,
      1,
      `expected 6 duplicate truncated Fremont edge arrows to deduplicate to 1, got ${fremontArrows.length}`
    );
    assert.ok(
      arrows.some((a) => String(a.label || '').startsWith('SEBUH')),
      'distinct off-screen neighbor arrow must remain visible'
    );
  });

  test('MapView3D and DesktopHub wire zoom-aware fade, overview scaling, visible parcel activation, and voxel hydration', () => {
    const map3dSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/components/MapView3D.jsx'),
      'utf8'
    );
    const hubSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    assert.match(map3dSrc, /resolveZoomAware3DFadeBounds/);
    assert.match(map3dSrc, /computeOverviewVisualScale/);
    assert.match(map3dSrc, /scaleVolumeForOverview/);
    assert.match(map3dSrc, /overviewVisualBoost:\s*true/);
    assert.match(map3dSrc, /visibleParcelIds/);
    assert.match(hubSrc, /for\s*\(\s*const\s+activeId\s+of\s+active3dLandIds/);
  });

  test('Mobile 3D map round-robin prioritizes visible city-zoom lands, fans dense mobile labels without overlap, and wires MobileIsometricMap', () => {
    // 1) Round-robin mobile overview model selection guarantees EVERY visible Strip land gets models
    //    even if an off-screen focused land has many models
    const offscreenFocusedModels = Array.from({ length: 8 }, (_, idx) => ({
      id: `sf-${idx}`,
      parcelId: 'GLAND-SF-OFFSCREEN',
      lat: 37.7955,
      lng: -122.3937
    }));
    const vegasIds = [
      'GLAND-9QQJ75VZ',
      'GLAND-9QQJ7JMS',
      'GLAND-9QQJ7NMX',
      'GLAND-9QQJE0QR',
      'GLAND-9QQJEEBB'
    ];
    const vegasModels = vegasIds.flatMap((pid, pIdx) =>
      Array.from({ length: 3 }, (_, mIdx) => ({
        id: `lv-${pIdx}-${mIdx}`,
        parcelId: pid,
        lat: 36.101 + pIdx * 0.01,
        lng: -115.172
      }))
    );

    const mobileOverview = selectPrioritizedThreeLayerSculptures(
      [...offscreenFocusedModels, ...vegasModels],
      {
        isDesktop: false,
        isFullExpanded: true,
        showcaseMode: false,
        overviewZoom: true,
        visibleParcelIds: vegasIds,
        focusedParcelId: 'GLAND-SF-OFFSCREEN',
        focusCoords: { lat: 36.118, lng: -115.168 }
      }
    );
    assert.equal(mobileOverview.length, MOBILE_3D_MAP_MAX_MODELS_OVERVIEW);
    assert.equal(
      mobileOverview.some((s) => s.parcelId === 'GLAND-SF-OFFSCREEN'),
      false,
      'off-screen SF models must not starve visible Las Vegas city-zoom lands on mobile'
    );
    const coveredVegasLands = new Set(mobileOverview.map((s) => s.parcelId));
    assert.equal(
      coveredVegasLands.size,
      5,
      `expected round-robin to cover all 5 visible Las Vegas lands, got ${coveredVegasLands.size}`
    );

    // 2) Dense diagonal mobile land labels on a 390x560 stage fan out cleanly with zero overlap
    const placed = [];
    const diagonalAnchors = [
      { x: 95, y: 340 },
      { x: 130, y: 312 },
      { x: 165, y: 282 },
      { x: 215, y: 242 },
      { x: 270, y: 196 }
    ];
    for (const pt of diagonalAnchors) {
      const rect = placeFloatingLabelRect({
        desiredX: pt.x - 58,
        desiredY: pt.y - 36,
        width: 116,
        height: 20,
        stageWidth: 390,
        stageHeight: 560,
        placedRects: placed,
        topMinY: 52,
        bottomMargin: 44
      });
      assert.ok(rect, `expected diagonal mobile label at (${pt.x}, ${pt.y}) to find a non-overlapping spot`);
      for (const prev of placed) {
        assert.equal(rectsOverlap(rect, prev, 4), false, 'mobile labels must never overlap each other');
      }
      placed.push(rect);
    }

    // 3) MobileIsometricMap wires zoom-aware fade, overview scaling, visible parcel sync, and showcase guard
    const mobileIsoSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.match(mobileIsoSrc, /resolveZoomAware3DFadeBounds/);
    assert.match(mobileIsoSrc, /computeOverviewVisualScale/);
    assert.match(mobileIsoSrc, /scaleVolumeForOverview/);
    assert.match(mobileIsoSrc, /overviewVisualBoost:\s*!showcaseModeRef\.current/);
    assert.match(mobileIsoSrc, /visibleParcelIds:\s*visibleParcelIdsRef\.current/);
    assert.match(mobileIsoSrc, /overviewZoom:\s*isOverviewNow/);
  });
});
