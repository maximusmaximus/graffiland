import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  MOBILE_3D_MAP_MAX_FOCUSED_LAND_MODELS,
  MOBILE_3D_MAP_MAX_MODELS_COMPACT,
  MOBILE_3D_MAP_MAX_MODELS_FULLSCREEN,
  MOBILE_3D_MAP_MAX_MODELS_OVERVIEW,
  selectPrioritizedThreeLayerSculptures
} from '../client/src/utils/mobileMapPerformance.js';

const ROOT = process.cwd();

describe('Mobile Focused Land Renders All Real 3D Models (No GeoJSON Block Monoliths)', () => {
  test('1. Reproduces DRUGDEN 6-model land: includeAllFocusedParcelModels mounts all 6 real GLB models including offset Christmas Tree', () => {
    const landCenter = { lat: 39.728305, lng: -121.838863 };
    const drugdenSculptures = [
      // Legacy offset lat/lng caused Christmas Tree to rank #6 and previously fall back to 77m teal/pink block tower!
      {
        id: 'sc-christmas-tree',
        title: 'Christmas Tree',
        parcelId: 'GLAND-9R1652RD',
        lat: 39.728364944458,
        lng: -121.838893890381,
        scale: 55,
        modelType: 'custom-3d'
      },
      {
        id: 'sc-santa-bunny',
        title: 'Santa Bunny',
        parcelId: 'GLAND-9R1652RD',
        lat: landCenter.lat,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      },
      {
        id: 'sc-clown-rat',
        title: 'Clown Rat',
        parcelId: 'GLAND-9R1652RD',
        lat: landCenter.lat,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      },
      {
        id: 'sc-sebuh',
        title: 'SEBUH — Colossal 3D Portrait',
        parcelId: 'GLAND-9R1652RD',
        lat: landCenter.lat,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      },
      {
        id: 'sc-tree',
        title: 'Tree',
        parcelId: 'GLAND-9R1652RD',
        lat: landCenter.lat,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      },
      {
        id: 'sc-jimmy',
        title: 'Jimmy Cliff-Hanger',
        parcelId: 'GLAND-9R1652RD',
        lat: landCenter.lat,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      }
    ];

    // Compact mobile Nearest Lands 3D view on DRUGDEN -> ALL 6 models mount as real Three.js models
    const compactPicked = selectPrioritizedThreeLayerSculptures(drugdenSculptures, {
      isDesktop: false,
      isFullExpanded: false,
      showcaseMode: false,
      overviewZoom: false,
      focusedParcelId: 'GLAND-9R1652RD',
      focusCoords: landCenter,
      includeAllFocusedParcelModels: true
    });
    assert.equal(compactPicked.length, 6, 'All 6 DRUGDEN models must mount in Three.js layer');
    assert.ok(
      compactPicked.some((s) => s.id === 'sc-christmas-tree'),
      'Christmas Tree must never be dropped into GeoJSON block fallback'
    );

    // Expanded fullscreen mobile map with 10 neighbor models -> all 6 DRUGDEN models still mount
    const withNeighbors = [
      ...drugdenSculptures,
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: `sc-neighbor-${idx + 1}`,
        parcelId: `GLAND-NEIGHBOR-${idx + 1}`,
        lat: landCenter.lat + (idx + 1) * 0.0002,
        lng: landCenter.lng,
        modelType: 'custom-3d'
      }))
    ];
    const expandedPicked = selectPrioritizedThreeLayerSculptures(withNeighbors, {
      isDesktop: false,
      isFullExpanded: true,
      showcaseMode: false,
      overviewZoom: false,
      focusedParcelId: 'GLAND-9R1652RD',
      focusCoords: landCenter,
      includeAllFocusedParcelModels: true
    });
    assert.equal(expandedPicked.length, 6);
    assert.ok(expandedPicked.every((s) => s.parcelId === 'GLAND-9R1652RD'));

    // Focused land with 2 models + neighbors still fills remaining slots up to MOBILE_3D_MAP_MAX_MODELS_FULLSCREEN
    const smallFocusedAndNeighbors = [
      ...drugdenSculptures.slice(0, 2),
      ...withNeighbors.slice(6)
    ];
    const filledPicked = selectPrioritizedThreeLayerSculptures(smallFocusedAndNeighbors, {
      isDesktop: false,
      isFullExpanded: true,
      showcaseMode: false,
      overviewZoom: false,
      focusedParcelId: 'GLAND-9R1652RD',
      focusCoords: landCenter,
      includeAllFocusedParcelModels: true
    });
    assert.equal(filledPicked.length, MOBILE_3D_MAP_MAX_MODELS_FULLSCREEN);
    assert.ok(filledPicked.some((s) => s.id === 'sc-christmas-tree'));
    assert.ok(filledPicked.some((s) => s.id === 'sc-santa-bunny'));

    // Safety ceiling still caps pathological 40-model focused land at MOBILE_3D_MAP_MAX_FOCUSED_LAND_MODELS
    const hugeLand = Array.from({ length: 40 }, (_, i) => ({
      id: `sc-huge-${i + 1}`,
      parcelId: 'GLAND-HUGE',
      lat: landCenter.lat,
      lng: landCenter.lng,
      modelType: 'custom-3d'
    }));
    const cappedHuge = selectPrioritizedThreeLayerSculptures(hugeLand, {
      isDesktop: false,
      isFullExpanded: false,
      overviewZoom: false,
      focusedParcelId: 'GLAND-HUGE',
      focusCoords: landCenter,
      includeAllFocusedParcelModels: true
    });
    assert.equal(cappedHuge.length, MOBILE_3D_MAP_MAX_FOCUSED_LAND_MODELS);

    // City overview zoom still enforces round-robin overview cap for GPU OOM safety
    const overviewPicked = selectPrioritizedThreeLayerSculptures(withNeighbors, {
      isDesktop: false,
      isFullExpanded: true,
      overviewZoom: true,
      visibleParcelIds: withNeighbors.map((s) => s.parcelId),
      focusedParcelId: 'GLAND-9R1652RD',
      focusCoords: landCenter,
      includeAllFocusedParcelModels: true
    });
    assert.equal(overviewPicked.length, MOBILE_3D_MAP_MAX_MODELS_OVERVIEW);
    assert.equal(MOBILE_3D_MAP_MAX_MODELS_COMPACT, 5);
  });

  test('2. MobileIsometricMap mounts all focused-land models and never renders 0.92 GeoJSON block monoliths when Three.js is active', () => {
    const isoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.match(isoSrc, /includeAllFocusedParcelModels:\s*!isOverviewNow/);
    assert.match(isoSrc, /'fill-extrusion-opacity':\s*threeMounted\s*\?\s*0\.001\s*:\s*0\.96/);
    assert.doesNotMatch(
      isoSrc,
      /\['case',\s*\['==',\s*\['get',\s*'inThreeLayer'\],\s*1\],\s*0\.001,\s*0\.92\]/,
      'Must never paint 0.92 opacity GeoJSON block monoliths when Three.js WebGL layer is mounted'
    );
  });
});
