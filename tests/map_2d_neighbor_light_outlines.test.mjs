import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  resolveLandColorTheme,
  resolveNeighborLand2dStyle
} from '../client/src/utils/landMapHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function hexLuminance(hex) {
  const clean = String(hex || '').replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('2D Map Views: Much Lighter Neighboring Land Outlines', () => {
  test('resolveNeighborLand2dStyle returns lighter colors and softer opacity/weight than active focused lands', () => {
    const permanentParcel = { parcelId: 'GLAND-PERM', stewardStatus: 'awakened', frozen: false };
    const tempParcel = {
      parcelId: 'GLAND-TEMP',
      stewardStatus: 'dormant',
      leaseExpiresAt: new Date(Date.now() + 86400000).toISOString()
    };
    const frozenParcel = { parcelId: 'GLAND-FROZEN', stewardStatus: 'awakened', frozen: true };

    for (const p of [permanentParcel, tempParcel, frozenParcel]) {
      const activeTheme = resolveLandColorTheme(p);
      const darkNeighbor = resolveNeighborLand2dStyle(p, { isLightMap: false });
      const lightNeighbor = resolveNeighborLand2dStyle(p, { isLightMap: true });

      assert.ok(
        hexLuminance(darkNeighbor.color) > hexLuminance(activeTheme.outerColor),
        `Dark-map 2D neighbor outline for ${p.parcelId} must be lighter than active outline`
      );
      assert.ok(darkNeighbor.opacity <= 0.5, 'Focused 2D neighbor outline must use soft opacity');
      assert.ok(darkNeighbor.weight < 2, 'Focused 2D neighbor outline must be thinner than active land');
      assert.ok(darkNeighbor.fillOpacity <= 0.06, 'Focused 2D neighbor fill must stay whisper-soft');
      assert.ok(lightNeighbor.opacity <= 0.55, 'Light-map 2D neighbor outline must stay subtle');
    }

    const tempNeighbor = resolveNeighborLand2dStyle(tempParcel, { isLightMap: false });
    assert.ok(tempNeighbor.dashArray, 'Temporary needs-human-art neighbor keeps subtle dashed border');
  });

  test('PlotVisitView, MapView, and LandIsometricPreview render light neighbor outlines on 2D views', () => {
    const plotSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const previewSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandIsometricPreview.jsx'),
      'utf8'
    );

    // PlotVisitView renders neighboring lands unconditionally in 2D mode (not gated behind if (isMapFull))
    assert.ok(
      plotSrc.includes('resolveNeighborLand2dStyle(other'),
      'PlotVisitView 2D must style neighboring lands with resolveNeighborLand2dStyle'
    );
    assert.ok(
      plotSrc.includes("className: 'plot-2d-neighbor-land-outline'"),
      'PlotVisitView 2D must tag neighbor polygon outlines'
    );
    assert.ok(
      !/if\s*\(isMapFull\)\s*\{\s*for\s*\(const other of stageParcels\)/.test(plotSrc),
      'PlotVisitView 2D must NOT hide neighboring land outlines when isMapFull is false'
    );

    // MapView renders light neighbor outlines in focused & selected-land 2D views
    assert.ok(
      mapSrc.includes('resolveNeighborLand2dStyle(other') &&
        mapSrc.includes('isSoftNeighbor') &&
        mapSrc.includes('resolveNeighborLand2dStyle(p,'),
      'MapView 2D view must draw neighboring lands in a much lighter outline when a land is focused or selected'
    );

    // LandIsometricPreview populates preview-other-lands in 2D mode while keeping 3D isometric mode clean
    assert.ok(
      (previewSrc.includes("viewModeRef.current === '2d'") ||
        previewSrc.includes("viewModeRef.current === 'topdown'")) &&
        previewSrc.includes('resolveNeighborLand2dStyle(otherP'),
      'LandIsometricPreview must render lighter neighbor outlines in 2D mode'
    );
  });
});
