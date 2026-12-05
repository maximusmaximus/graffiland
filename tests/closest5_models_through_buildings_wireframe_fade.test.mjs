import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

import {
  BUILDING_WIREFRAME_OCCLUDED_ALPHA,
  buildProjectedBuildingOccludersFromFeatures,
  isPointOccludedByBuilding,
  segmentEdgeByBuildingOcclusion
} from '../client/src/utils/buildingWireframeFade.js';
import {
  createSculptureThreeLayer,
  DESKTOP_MAP_MAX_ACTIVE_LANDS,
  MAP_MIN_CLOSEST_RENDERED_MODELS,
  selectClosestRenderedSculptures
} from '../client/src/utils/map3dSculptureLayer.js';
import {
  applyGraffilandMapLibreTheme,
  DEFAULT_BUILDING_3D_OPACITY
} from '../client/src/utils/mapTheme.js';
import {
  MOBILE_3D_MAP_MAX_MODELS_COMPACT,
  selectPrioritizedThreeLayerSculptures
} from '../client/src/utils/mobileMapPerformance.js';
import { drawDepthFadedPrismEdges } from '../client/src/utils/prismDepthFade.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeParcel(parcelId, lat, lng, heightMeters = 18) {
  const dLat = 0.00009;
  const dLng = 0.00011;
  return {
    parcelId,
    customName: parcelId,
    centerLat: lat,
    centerLng: lng,
    volume: {
      centerLat: lat,
      centerLng: lng,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters,
      baseAltitudeM: 0,
      rotationDeg: 0,
      corners: [
        [lng - dLng, lat - dLat],
        [lng + dLng, lat - dLat],
        [lng + dLng, lat + dLat],
        [lng - dLng, lat + dLat]
      ]
    }
  };
}

function makeVoxelSculpture(id, parcelId, lat, lng) {
  return {
    id,
    parcelId,
    title: id,
    lat,
    lng,
    modelType: 'voxel',
    voxels: [
      { x: 0, y: 0, z: 0, color: '#00f5d4' },
      { x: 0, y: 1, z: 0, color: '#ff1f8f' }
    ]
  };
}

describe('Closest 5 Models Rendered, See-Through Building Walls & 20% Building Wireframe Fade', () => {
  test('1. selectClosestRenderedSculptures and createSculptureThreeLayer always render the closest 5 models across separate lands', () => {
    assert.equal(MAP_MIN_CLOSEST_RENDERED_MODELS, 5);
    assert.equal(MOBILE_3D_MAP_MAX_MODELS_COMPACT, 5);

    const centerLat = 37.7955;
    const centerLng = -122.3937;
    // 7 distinct lands around Ferry Building Plaza, each holding 1 model
    const parcels = Array.from({ length: 7 }, (_, i) =>
      makeParcel(`FERRY-${i + 1}`, centerLat + i * 0.00025, centerLng)
    );
    const sculptures = parcels.map((p, i) =>
      makeVoxelSculpture(`sc-ferry-${i + 1}`, p.parcelId, p.centerLat, p.centerLng)
    );

    const picked = selectClosestRenderedSculptures({
      sculptures,
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
    });
    assert.deepEqual(picked.orderedSculptureIds, [
      'sc-ferry-1',
      'sc-ferry-2',
      'sc-ferry-3',
      'sc-ferry-4',
      'sc-ferry-5'
    ]);
    assert.equal(picked.closestParcelIds.size, 5);

    // Selected sculpture on land #7 gets promoted to slot #1 alongside the 4 closest models
    const withSel = selectClosestRenderedSculptures({
      sculptures,
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      selectedSculptureId: 'sc-ferry-7',
      minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
    });
    assert.equal(withSel.orderedSculptureIds[0], 'sc-ferry-7');
    assert.equal(withSel.orderedSculptureIds.length, 5);

    // Live Three.js layer with minClosestModels=5 mounts ALL 5 closest models even though maxActiveLands=3
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const mockMap = {
      getCanvas: () => dom.window.document.createElement('canvas'),
      getCenter: () => ({ lat: centerLat, lng: centerLng }),
      getZoom: () => 17.2,
      triggerRepaint: () => {}
    };
    const mockMaplibre = {
      MercatorCoordinate: {
        fromLngLat: () => ({ x: 0.5, y: 0.5, z: 0, meterInMercatorCoordinateUnits: () => 1e-7 })
      }
    };

    const layer = createSculptureThreeLayer({
      maplibregl: mockMaplibre,
      proximityGating: true,
      maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS,
      minClosestModels: MAP_MIN_CLOSEST_RENDERED_MODELS,
      clearDepthBeforeRender: true
    });
    layer.onAdd(mockMap, {});
    layer.setData({ sculptures, parcels, selectedSculptureId: '', selectedParcelId: '' });

    assert.equal(layer.getStats().loadedCount, 5);
    assert.deepEqual(layer.getClosestSculptureIds().sort(), [
      'sc-ferry-1',
      'sc-ferry-2',
      'sc-ferry-3',
      'sc-ferry-4',
      'sc-ferry-5'
    ]);
    for (let i = 1; i <= 5; i += 1) {
      assert.ok(layer.getTransform(`sc-ferry-${i}`), `Closest model #${i} must be rendered`);
    }
    assert.equal(layer.getTransform('sc-ferry-6'), null);
    assert.equal(layer.getTransform('sc-ferry-7'), null);

    // Distance fade maps must NEVER hide any of the closest 5 rendered models
    layer.setDistanceFadeMaps({
      byParcel: new Map([
        ['FERRY-4', 0],
        ['FERRY-5', 0]
      ]),
      active: true
    });
    assert.ok(layer.getTransform('sc-ferry-4'));
    assert.ok(layer.getTransform('sc-ferry-5'));
    layer.onRemove();

    // Mobile compact map also keeps 5 closest models
    const mobileCompact = selectPrioritizedThreeLayerSculptures(sculptures, {
      isDesktop: false,
      isFullExpanded: false,
      focusCoords: { lat: centerLat, lng: centerLng }
    });
    assert.equal(mobileCompact.length, 5);
  });

  test('2. 3D buildings stay translucent and strictly below sculptures-three-3d so models always show through building walls', () => {
    assert.equal(DEFAULT_BUILDING_3D_OPACITY, 0.58);

    const moved = [];
    const added = [];
    const paint = new Map();
    const layers = [
      { id: 'background', type: 'background' },
      { id: 'sculptures-three-3d', type: 'custom' },
      { id: 'building-3d', type: 'fill-extrusion' }
    ];
    const mockMap = {
      getStyle: () => ({ layers }),
      getSource: (id) => (id === 'openmaptiles' ? {} : null),
      getLayer: (id) => layers.find((l) => l.id === id) || null,
      addLayer: (def, beforeId) => {
        added.push({ def, beforeId });
        layers.push({ id: def.id, type: def.type });
      },
      moveLayer: (id, beforeId) => {
        moved.push({ id, beforeId });
      },
      setPaintProperty: (id, prop, val) => {
        paint.set(`${id}:${prop}`, val);
      }
    };

    applyGraffilandMapLibreTheme(mockMap, { theme: 'dark', showBuildings: true });
    assert.equal(paint.get('building-3d:fill-extrusion-opacity'), DEFAULT_BUILDING_3D_OPACITY);
    assert.deepEqual(moved, [{ id: 'building-3d', beforeId: 'sculptures-three-3d' }]);

    // When building-3d is freshly added after sculptures-three-3d exists and no earlier symbol layer exists,
    // it inserts strictly before sculptures-three-3d
    layers.pop(); // remove building-3d
    applyGraffilandMapLibreTheme(mockMap, { theme: 'dark', showBuildings: true });
    assert.equal(added.length, 1);
    assert.equal(added[0].def.id, 'building-3d');
    assert.equal(added[0].beforeId, 'sculptures-three-3d');

    // DesktopHub passes global sculpturesSorted to MapView3D (never GPS-clipped displayedSculptures)
    const desktopHubSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    assert.match(
      desktopHubSrc,
      /const mapViewSculptures = useMemo\(\s*\(\) => \[\.\.\.sculpturesSorted, \.\.\.pendingPreviewSculptures\]/
    );

    // MapView3D wires minClosestModels=5 and explicit clearDepthBeforeRender=true
    const map3dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView3D.jsx'),
      'utf8'
    );
    assert.match(map3dSrc, /minClosestModels:\s*MAP_MIN_CLOSEST_RENDERED_MODELS/);
    assert.match(map3dSrc, /clearDepthBeforeRender:\s*true/);
  });

  test('3. Land wireframes fade cleanly to 20% inside building volumes and behind building walls while staying crisp in open air', () => {
    assert.equal(BUILDING_WIREFRAME_OCCLUDED_ALPHA, 0.2);

    // Simple deterministic orthographic-like 3D projection:
    // x = lng * 1000, y = -lat * 1000 - alt * 5, depth = 100 + lat * 1000 (larger lat = farther from camera)
    const projectPt = (lng, lat, alt = 0) => ({
      x: 400 + lng * 1000,
      y: 400 - lat * 1000 - alt * 4,
      depth: 100 + lat * 1000,
      visible: true
    });

    // Building footprint spans lng [0.0, 0.1], lat [0.0, 0.1], height 0..20m
    const buildingFeature = {
      type: 'Feature',
      properties: { render_min_height: 0, render_height: 20 },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0.0, 0.0],
            [0.1, 0.0],
            [0.1, 0.1],
            [0.0, 0.1],
            [0.0, 0.0]
          ]
        ]
      }
    };

    const occluders = buildProjectedBuildingOccludersFromFeatures([buildingFeature], projectPt, {
      viewportWidth: 900,
      viewportHeight: 800
    });
    assert.equal(occluders.length, 1);

    // 3a) Point physically INSIDE building volume -> occluded
    const ptInside = { ...projectPt(0.05, 0.05, 8), lng: 0.05, lat: 0.05, alt: 8 };
    assert.equal(isPointOccludedByBuilding(ptInside, occluders), true);

    // 3b) Point physically ABOVE the building roof (alt 28m > 20m) in front/open air -> exposed
    const ptAbove = { ...projectPt(0.05, 0.05, 28), lng: 0.05, lat: 0.05, alt: 28 };
    assert.equal(isPointOccludedByBuilding(ptAbove, occluders), false);

    // 3c) Point visually BEHIND the building wall (same screen x/y as wall, larger depth) -> occluded
    const ptBehindWall = { x: 450, y: 360, depth: 300, lng: 0.05, lat: 0.2, alt: 4 };
    assert.equal(isPointOccludedByBuilding(ptBehindWall, occluders), true);

    // 3d) Point visually IN FRONT of the building wall (smaller depth) -> exposed
    const ptInFrontWall = { x: 450, y: 360, depth: 50, lng: 0.05, lat: -0.05, alt: 4 };
    assert.equal(isPointOccludedByBuilding(ptInFrontWall, occluders), false);

    // 3e) Edge piercing from open air (lng -0.08) through building (lng 0.0..0.1) out to open air (lng 0.18)
    const edgeA = { ...projectPt(-0.08, 0.05, 6), lng: -0.08, lat: 0.05, alt: 6 };
    const edgeB = { ...projectPt(0.18, 0.05, 6), lng: 0.18, lat: 0.05, alt: 6 };
    const runs = segmentEdgeByBuildingOcclusion(edgeA, edgeB, occluders);
    assert.equal(runs.length, 3, `Expected exposed -> occluded -> exposed runs, got ${JSON.stringify(runs)}`);
    assert.equal(runs[0].occluded, false);
    assert.equal(runs[1].occluded, true);
    assert.equal(runs[2].occluded, false);
    assert.ok(Math.abs(runs[0].t1 - 0.08 / 0.26) < 0.04, 'Left wall split should align accurately');
    assert.ok(Math.abs(runs[1].t1 - 0.18 / 0.26) < 0.04, 'Right wall split should align accurately');

    // 3f) drawDepthFadedPrismEdges emits ~0.20 alpha strokes for occluded segments and ~1.0 for exposed segments
    const strokeAlphas = [];
    const mockCtx = {
      save() {},
      restore() {},
      setLineDash() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      createLinearGradient() {
        const stops = [];
        return {
          addColorStop(offset, color) {
            stops.push({ offset, color });
          },
          __stops: stops
        };
      },
      stroke() {
        const s = this.strokeStyle;
        if (typeof s === 'string') {
          const m = s.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
          if (m) strokeAlphas.push({ color: s, alpha: Number(m[1]) });
        } else if (s?.__stops) {
          for (const st of s.__stops) {
            const m = st.color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
            if (m) strokeAlphas.push({ color: st.color, alpha: Number(m[1]) });
          }
        }
      }
    };

    const landBottom = [
      { ...projectPt(-0.08, 0.02, 0), lng: -0.08, lat: 0.02, alt: 0 },
      { ...projectPt(0.18, 0.02, 0), lng: 0.18, lat: 0.02, alt: 0 },
      { ...projectPt(0.18, 0.08, 0), lng: 0.18, lat: 0.08, alt: 0 },
      { ...projectPt(-0.08, 0.08, 0), lng: -0.08, lat: 0.08, alt: 0 }
    ];
    const landTop = landBottom.map((p) => ({
      ...projectPt(p.lng, p.lat, 12),
      lng: p.lng,
      lat: p.lat,
      alt: 12
    }));

    drawDepthFadedPrismEdges(
      mockCtx,
      { bottom: landBottom, top: landTop, topCenter: projectPt(0.05, 0.05, 12) },
      {
        outerColor: '#ffb703',
        innerColor: '#fff8dc',
        buildingOccluders: occluders,
        buildingOccludedAlpha: BUILDING_WIREFRAME_OCCLUDED_ALPHA
      }
    );

    const goldStrokes = strokeAlphas.filter((s) => s.color.includes('255, 183, 3'));
    assert.ok(goldStrokes.some((s) => s.alpha >= 0.7), 'Exposed wireframe segments must stay bright');
    assert.ok(
      goldStrokes.some((s) => s.alpha >= 0.09 && s.alpha <= 0.25),
      'In-building wireframe segments must fade cleanly to ~20% opacity'
    );

    // Verify all 3D map views wire collectProjectedBuildingOccluders
    for (const rel of [
      'client/src/components/MapView3D.jsx',
      'client/src/components/studio/MobileIsometricMap.jsx',
      'client/src/components/LandIsometricPreview.jsx'
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(src, /collectProjectedBuildingOccluders/, `${rel} must wire building wireframe fade`);
    }
  });

  test('4. Desktop MapView3D exposes subtle non-blocking hover name tooltips for the closest 5 rendered models', () => {
    const map3dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView3D.jsx'),
      'utf8'
    );
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Screen hit-boxes built for the closest 5 rendered models & integrated into pointer hover + click
    assert.match(map3dSrc, /threeLayerRef\.current\?\.getClosestSculptureIds\?\.\(\)/);
    assert.match(map3dSrc, /function hitTestClosestModelHitBox\(px, py\)/);
    assert.match(map3dSrc, /const boxHit = hitTestClosestModelHitBox\(px, py\);/);
    // Never duplicates a model that already has a visible permanent floating artwork label
    assert.match(map3dSrc, /const alreadyHasVisibleLabel = visibleArtworkLabelIdsRef\.current\.has\(scId\);/);
    assert.match(map3dSrc, /if \(matchedBox && !alreadyHasVisibleLabel\)/);
    // Renders subtle tooltip hidden during search / draw mode and cleared on leave / drag / down
    assert.match(map3dSrc, /\{!isSearchPopupVisible && !drawMode && hoveredModelTooltip && \(/);
    assert.match(map3dSrc, /data-testid="map3d-model-hover-tooltip"/);
    assert.match(map3dSrc, /clearHoveredModelTooltip\(\)/);

    // Non-blocking frosted glass pill positioned cleanly below top toolbar (z-index: 13 < 14)
    assert.match(
      cssSrc,
      /\.map3d-model-hover-tooltip\s*\{[\s\S]*?z-index:\s*13;[\s\S]*?pointer-events:\s*none;/
    );
  });
});
