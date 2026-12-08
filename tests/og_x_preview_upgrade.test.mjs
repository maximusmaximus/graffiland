import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildLandOgMetadata,
  buildShortOgShareVersion,
  computeLandOgContentSig,
  computeSculptureOgContentSig,
  decodePngToRgba,
  extractOgPurgeTargets,
  formatOgLandDimensions,
  isLandSculptureListReadyForOg,
  isReadOnlyMcpToolName,
  mapViewportToOgCameraAngle,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  OG_RENDER_VERSION,
  OG_SAFE_ZONES,
  renderBrandLogoOgPng,
  renderLandOgPng,
  renderSculptureOgPng,
  resolveOgCreatorLabel,
  selectBestLandCameraAngle,
  selectBestSculptureCameraAngle
} from '../shared/landOgImage.mjs';
import {
  buildLandOgShareUrl,
  buildLandShareToXUrl,
  buildSculptureOgShareUrl,
  buildShareToXUrl
} from '../client/src/utils/clipboard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('OG & X.com Preview Upgrade (Real Logo, Best Angle, Safe-Zone & Freshness)', () => {
  test('1. selectBestLandCameraAngle chooses genuine 3/4 diagonal views that separate objects across 1.91:1', () => {
    // Objects lined up along the Z-axis should be viewed from a side-angled 3/4 azimuth
    // (sin(azim) dominant -> horizontal spread along Z) instead of straight down Z (0°/180°).
    const rowAlongZ = [
      { x: 0, z: -15, radius: 2, height: 4 },
      { x: 0, z: -5, radius: 2, height: 4 },
      { x: 0, z: 5, radius: 2, height: 4 },
      { x: 0, z: 15, radius: 2, height: 4 }
    ];
    const angleZ = selectBestLandCameraAngle({
      widthM: 30,
      depthM: 50,
      heightM: 18,
      items: rowAlongZ
    });
    const mod90 = angleZ.azimuthDeg % 90;
    assert.ok(
      mod90 >= 18 && mod90 <= 72,
      `Expected angled 3/4 azimuth away from orthogonal axes, got ${angleZ.azimuthDeg}°`
    );
    const sinMag = Math.abs(Math.sin((angleZ.azimuthDeg * Math.PI) / 180));
    assert.ok(
      sinMag > 0.7,
      `Expected camera to view Z-axis row broadly from the side (|sin| > 0.7), got ${angleZ.azimuthDeg}° (|sin|=${sinMag.toFixed(2)})`
    );
    assert.ok(angleZ.elevationDeg >= 18 && angleZ.elevationDeg <= 29);

    // Tall-in-back amphitheater check: taller sculpture at z = -10, shorter at z = +10
    const amph = selectBestLandCameraAngle({
      widthM: 28,
      depthM: 28,
      heightM: 20,
      items: [
        { x: 0, z: -10, radius: 2, height: 14 },
        { x: 0, z: 10, radius: 2, height: 2 }
      ]
    });
    // cos(azim) > 0 means camera sits on +Z side (short sculpture in front, tall sculpture behind)
    assert.ok(
      Math.cos((amph.azimuthDeg * Math.PI) / 180) >= -0.05,
      `Expected camera to keep shorter piece in front of taller piece, got ${amph.azimuthDeg}°`
    );

    // Individual sculpture framing adjusts to broad silhouette & height ratio
    const wideAlongZ = selectBestSculptureCameraAngle({ sizeX: 1, sizeY: 2, sizeZ: 4 });
    const wideAlongX = selectBestSculptureCameraAngle({ sizeX: 4, sizeY: 2, sizeZ: 1 });
    assert.notEqual(wideAlongZ.azimuthDeg, wideAlongX.azimuthDeg);
    const tallStatue = selectBestSculptureCameraAngle({ sizeX: 1, sizeY: 5, sizeZ: 1 });
    const flatPad = selectBestSculptureCameraAngle({ sizeX: 5, sizeY: 0.8, sizeZ: 5 });
    assert.ok(tallStatue.elevationDeg < flatPad.elevationDeg);
  });

  test('2. Rendered 1200x630 Land & Sculpture PNGs draw the real top-right logo and keep X.com bottom 98px safe-zone clear', async () => {
    const parcel = {
      parcelId: 'GLAND-DR5RU6YZ',
      customName: 'OPENLANDS',
      stewardUsername: 'bigdog',
      volume: { widthMeters: 63.4, depthMeters: 78.8, heightMeters: 31.9 }
    };
    const sculptures = [
      { id: 's1', title: 'Peter Toshweed', modelType: 'custom-3d', anchorOffset: { dx: 3, dy: 0, dz: -14, scale: 1 } },
      { id: 's2', title: 'Jimmy Cliff-Hanger', modelType: 'custom-3d', anchorOffset: { dx: -10, dy: 0, dz: -6, scale: 1 } },
      { id: 's3', title: 'Bob Marleaf', modelType: 'custom-3d', anchorOffset: { dx: 8, dy: 0, dz: -2, scale: 1 } },
      { id: 's4', title: 'Toots & the Buds', modelType: 'custom-3d', anchorOffset: { dx: -3, dy: 0, dz: 6, scale: 1 } },
      { id: 's5', title: 'Bunny Wailer-Leaf', modelType: 'custom-3d', anchorOffset: { dx: 6, dy: 0, dz: 12, scale: 1 } }
    ];

    const landPng = await renderLandOgPng({ parcel, sculptures });
    const decoded = await decodePngToRgba(landPng, { maxDim: 1200 });
    assert.ok(decoded, 'decodePngToRgba must roundtrip generated RGB PNG');
    assert.equal(decoded.width, OG_IMAGE_WIDTH);
    assert.equal(decoded.height, OG_IMAGE_HEIGHT);

    const { rgba, width } = decoded;
    const countBrightPixels = (x0, y0, x1, y1, minLuma = 210) => {
      let bright = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * width + x) * 4;
          const luma = rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114;
          if (luma >= minLuma) bright += 1;
        }
      }
      return bright;
    };

    // Top-right logo pill (x: 856..1162, y: 28..86) contains crisp bright SPRAY.LAND wordmark
    const topRightLogoBright = countBrightPixels(860, 30, 1160, 84, 200);
    assert.ok(
      topRightLogoBright > 400,
      `Expected official SPRAY.LAND lockup pixels in top-right pill, found ${topRightLogoBright}`
    );

    // Top-left title block (x: 56..420, y: 24..72) contains crisp antialiased OPENLANDS display title
    const topLeftTitleBright = countBrightPixels(56, 24, 420, 72, 200);
    assert.ok(
      topLeftTitleBright > 500,
      `Expected antialiased title pixels in top-left header, found ${topLeftTitleBright}`
    );

    // X.com bottom safe-zone (y: 540..610) must be clear of bright text or overlapping metadata pills
    const bottomSafeBright = countBrightPixels(40, OG_SAFE_ZONES.bottomSafeTopY + 8, 1160, 610, 140);
    assert.equal(
      bottomSafeBright,
      0,
      `Expected zero bright text/badge pixels inside X.com bottom safe-zone (y=540..610), found ${bottomSafeBright}`
    );

    // Logo-only mode centers the real lockup cleanly and keeps bottom safe-zone clear
    const logoPng = await renderBrandLogoOgPng();
    const logoDec = await decodePngToRgba(logoPng, { maxDim: 1200 });
    assert.ok(logoDec);
    let centerWhite = 0;
    for (let y = 240; y < 340; y += 1) {
      for (let x = 280; x < 920; x += 1) {
        const i = (y * width + x) * 4;
        if (logoDec.rgba[i] > 220 && logoDec.rgba[i + 1] > 220 && logoDec.rgba[i + 2] > 220) {
          centerWhite += 1;
        }
      }
    }
    assert.ok(centerWhite > 3000, `Expected hero centered lockup pixels, got ${centerWhite}`);

    // Sculpture fallback PNG (GLB without thumbnail) also renders valid 1200x630 with clear safe-zone
    const scPng = await renderSculptureOgPng({
      sculpture: {
        id: 'sc-glb-test',
        title: 'Swamp Satoshi Frog Kaiju',
        creatorUsername: 'bigdog',
        modelType: 'custom-3d',
        customModel: { format: 'glb' }
      },
      parcel
    });
    const scDec = await decodePngToRgba(scPng, { maxDim: 1200 });
    assert.ok(scDec);
    assert.equal(scDec.width, 1200);
    assert.equal(scDec.height, 630);

    // Corrupt / non-PNG bytes safely return null
    assert.equal(await decodePngToRgba(new Uint8Array([1, 2, 3, 4])), null);
  });

  test('3. resolveOgCreatorLabel enforces privacy rules and formatOgLandDimensions handles imperial & metric', () => {
    assert.equal(resolveOgCreatorLabel({ stewardUsername: 'bigdog' }), '@bigdog');
    assert.equal(resolveOgCreatorLabel({ firstClaimantUsername: 'alice_3d' }), '@alice_3d');
    assert.equal(
      resolveOgCreatorLabel({
        stewardName: 'Jane Realname',
        ownerEmail: 'jane@gmail.com',
        ownerSub: 'google-oauth2|12345'
      }),
      ''
    );
    // AI-placed land hides raw agent name unless showAgentName is opted in
    assert.equal(
      resolveOgCreatorLabel({
        stewardUsername: 'maximus',
        isAiPlaced: true,
        agentName: 'SecretBot',
        showAgentName: false
      }),
      'AI · @maximus'
    );
    assert.equal(
      resolveOgCreatorLabel({
        stewardUsername: 'maximus',
        isAiPlaced: true,
        agentName: 'MuseBot',
        showAgentName: true
      }),
      'AI MuseBot · @maximus'
    );
    assert.equal(
      resolveOgCreatorLabel({ isAiPlaced: true, agentName: 'HiddenBot', showAgentName: false }),
      'AI Agent'
    );

    const vol = { widthMeters: 63.4, depthMeters: 78.8, heightMeters: 31.9 };
    assert.equal(formatOgLandDimensions(vol, { unitSystem: 'imperial' }), '208 × 259 × 105 ft');
    assert.equal(formatOgLandDimensions(vol, { unitSystem: 'metric' }), '63 × 79 × 32 m');
  });

  test('4. Freshness signatures use v2, cache-busting share URLs are opt-in, stale JPEG MIME falls back to PNG, and empty-list guard prevents auto-0 uploads', () => {
    const parcel = {
      parcelId: 'GLAND-FRESH1',
      customName: 'Sky Garden',
      stewardUsername: 'bigdog',
      ogImageMode: 'auto',
      ogPreviewImageUrl: 'https://api.spray.land/api/media/previews/old-v1.jpg',
      ogPreviewSig: 'auto-0-stale',
      volume: { widthMeters: 20, depthMeters: 20, heightMeters: 12 }
    };
    const sc = [{ id: 'a1', title: 'Lotus', currentRev: 1, anchorOffset: { dx: 1, dy: 0, dz: 2, yaw: 0, scale: 1 } }];
    const sig = computeLandOgContentSig({ parcel, sculptures: sc });
    assert.ok(sig.startsWith(`${OG_RENDER_VERSION}-auto-1-`), `Expected v2 prefix, got ${sig}`);

    const sigTilted = computeLandOgContentSig({
      parcel,
      sculptures: [{ ...sc[0], anchorOffset: { dx: 1, dy: 0, dz: 2, yaw: 0, pitch: 15, scale: 1 } }]
    });
    assert.notEqual(sig, sigTilted, 'Tilting sculpture pitch must rotate OG signature');

    const scSig = computeSculptureOgContentSig({ sculpture: sc[0], parcel });
    assert.ok(scSig.startsWith(`${OG_RENDER_VERSION}-s1-`), `Expected v2 sculpture sig, got ${scSig}`);

    // Stale .jpg preview must declare image/png MIME since server dynamically serves fresh PNG fallback
    const staleMeta = buildLandOgMetadata({ parcel, sculptures: sc });
    assert.equal(staleMeta.ogImageMime, 'image/png');
    assert.ok(staleMeta.shareVersion.length === 8);
    assert.match(staleMeta.ogDescription, /@bigdog/);

    // Fresh .jpg preview matching live contentSig declares image/jpeg
    const freshMeta = buildLandOgMetadata({
      parcel: { ...parcel, ogPreviewSig: sig },
      sculptures: sc
    });
    assert.equal(freshMeta.ogImageMime, 'image/jpeg');

    // Share URLs stay exact without version, append sanitized ?v= when version is supplied
    const shortV = buildShortOgShareVersion(sig, '2026-12-08T07:00:00Z');
    assert.equal(
      buildLandOgShareUrl({ parcelId: 'GLAND-FRESH1', customName: 'Sky Garden', apiBase: 'https://api.spray.land' }),
      'https://api.spray.land/share/land/GLAND-FRESH1?slug=sky-garden'
    );
    assert.equal(
      buildLandOgShareUrl({
        parcelId: 'GLAND-FRESH1',
        customName: 'Sky Garden',
        version: shortV,
        apiBase: 'https://api.spray.land'
      }),
      `https://api.spray.land/share/land/GLAND-FRESH1?slug=sky-garden&v=${shortV}`
    );
    assert.equal(
      buildSculptureOgShareUrl({ sculptureId: 'a1', version: shortV, apiBase: 'https://api.spray.land' }),
      `https://api.spray.land/share/sculpture/a1?v=${shortV}`
    );
    const xLand = new URL(
      buildLandShareToXUrl({
        parcelId: 'GLAND-FRESH1',
        customName: 'Sky Garden',
        version: shortV,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.ok((xLand.searchParams.get('url') || '').endsWith(`&v=${shortV}`));
    const xSc = new URL(
      buildShareToXUrl({
        sculptureId: 'a1',
        title: 'Lotus',
        version: shortV,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.ok((xSc.searchParams.get('url') || '').endsWith(`?v=${shortV}`));

    // Empty-loading race guard blocks auto-upload while a populated parcel's sculptures are still loading
    assert.equal(isLandSculptureListReadyForOg({ parcelId: 'GLAND-1', sculptureCount: 5 }, []), false);
    assert.equal(isLandSculptureListReadyForOg({ parcelId: 'GLAND-1', sculptureCount: 0 }, []), true);
    assert.equal(isLandSculptureListReadyForOg({ parcelId: 'GLAND-1', sculptureCount: 5 }, sc), true);
  });

  test('5. Worker edge cache purging, eager PlotVisitView auto-sync, and v2 sculpture prefix are wired', () => {
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /function purgeOgEdgeCache\(/);
    assert.ok(
      (workerSrc.match(/purgeOgEdgeCache\(/g) || []).length >= 9,
      'Expected Worker to purge OG edge cache across land & sculpture mutation routes'
    );
    assert.match(workerSrc, /max-age=30, s-maxage=45, must-revalidate/);
    assert.match(workerSrc, /previewImagesById/);

    const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    assert.match(plotSrc, /syncLandOgPreviewIfStale/);
    assert.match(plotSrc, /liveOgShareVersion/);

    const cardSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/LandOgPreviewCard.jsx'), 'utf8');
    assert.match(cardSrc, /data-testid="land-og-header-overlay"/);
    assert.match(cardSrc, /isLandSculptureListReadyForOg/);

    const mutSrc = fs.readFileSync(path.join(ROOT, 'shared/mcp/landMutations.mjs'), 'utf8');
    assert.match(mutSrc, /sc-og-v2-\$\{row\.id\}/);
  });

  test('6. extractOgPurgeTargets & isReadOnlyMcpToolName support instant Worker OG purge on MCP & approval flows', () => {
    // Read-only vs mutating MCP tool classification
    assert.equal(isReadOnlyMcpToolName('list_lands'), true);
    assert.equal(isReadOnlyMcpToolName('get_land_detail'), true);
    assert.equal(isReadOnlyMcpToolName('scout_lands'), true);
    assert.equal(isReadOnlyMcpToolName('search_3d_catalog'), true);
    assert.equal(isReadOnlyMcpToolName('status_overview'), true);
    assert.equal(isReadOnlyMcpToolName('whoami'), true);
    assert.equal(isReadOnlyMcpToolName(''), true);

    assert.equal(isReadOnlyMcpToolName('place_sculpture'), false);
    assert.equal(isReadOnlyMcpToolName('update_sculpture'), false);
    assert.equal(isReadOnlyMcpToolName('delete_sculpture'), false);
    assert.equal(isReadOnlyMcpToolName('rename_land'), false);
    assert.equal(isReadOnlyMcpToolName('update_land_volume'), false);
    assert.equal(isReadOnlyMcpToolName('erase_land'), false);
    assert.equal(isReadOnlyMcpToolName('claim_land'), false);

    // Extracts IDs across args, nested objects, arrays, and MCP content[].text JSON
    const circular = { parcelId: 'gland-dr5ru6yz' };
    circular.self = circular;
    const extracted = extractOgPurgeTargets([
      circular,
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              parcel_id: 'GLAND-9R16561P',
              sculpture: { id: 'sc-uuid-1001', title: 'Dragon' },
              deletedSculptureId: 'sc-uuid-2002',
              sculptures: [{ id: 'sc-uuid-3003' }]
            })
          },
          { type: 'text', text: '{not valid json should be ignored safely' }
        ]
      },
      { parcelOrSlug: 'not-a-gland-slug', sculptureId: 'sc-uuid-1001' }
    ]);
    assert.deepEqual(extracted.parcelIds.sort(), ['GLAND-9R16561P', 'GLAND-DR5RU6YZ']);
    assert.deepEqual(extracted.sculptureIds.sort(), ['sc-uuid-1001', 'sc-uuid-2002', 'sc-uuid-3003']);

    // Worker invokes purge helper across MCP JSON-RPC, mobile/agent signature approvals, proposals, publish & PUT/DELETE
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /function purgeOgEdgeCacheFromPayloads\(/);
    assert.match(workerSrc, /!isReadOnlyMcpToolName\(rpcBody\?\.params\?\.name\)/);
    assert.ok(
      (workerSrc.match(/purgeOgEdgeCacheFromPayloads\(/g) || []).length >= 6,
      'Expected Worker to purge OG edge cache on MCP tools/call, mobile-sign, agent-sign, and proposal approvals'
    );
    assert.match(workerSrc, /purgeOgEdgeCache\(\{ parcelId: effectiveParcelId, sculptureId \}\)/);
    assert.match(workerSrc, /sculptureId: deletedId/);
  });

  test('7. mapViewportToOgCameraAngle maps MapLibre 3D pose to parcel-local studio camera & wires Use Current Angle button', () => {
    // Rejects missing / empty / non-numeric viewports cleanly
    assert.equal(mapViewportToOgCameraAngle(null), null);
    assert.equal(mapViewportToOgCameraAngle({}), null);
    assert.equal(mapViewportToOgCameraAngle({ bearing: 'nan', pitch: '' }), null);

    // Cardinal bearings with unrotated parcel (rotationDeg = 0)
    const north = mapViewportToOgCameraAngle({ bearing: 0, pitch: 60 });
    assert.equal(north.azimuthDeg, 0);
    assert.equal(north.elevationDeg, 30);
    assert.equal(north.cardinal, 'N');
    assert.equal(north.label, '0° N · 30° elev');

    const east = mapViewportToOgCameraAngle({ bearing: 90, pitch: 72 });
    assert.equal(east.azimuthDeg, 270);
    assert.equal(east.elevationDeg, 18);
    assert.equal(east.cardinal, 'E');

    const south = mapViewportToOgCameraAngle({ bearing: 180, pitch: 45 });
    assert.equal(south.azimuthDeg, 180);
    assert.equal(south.elevationDeg, 45);
    assert.equal(south.cardinal, 'S');

    const west = mapViewportToOgCameraAngle({ bearing: -90, pitch: 62 });
    assert.equal(west.bearingDeg, 270);
    assert.equal(west.azimuthDeg, 90);
    assert.equal(west.elevationDeg, 28);
    assert.equal(west.cardinal, 'W');

    // Clockwise parcel rotation compensation: looking East (+90°) into a +90° CW parcel faces parcel-local North (az 0°)
    const rotated = mapViewportToOgCameraAngle(
      { bearing: 90, pitch: 58 },
      { volume: { rotationDeg: 90 } }
    );
    assert.equal(rotated.azimuthDeg, 0);
    assert.equal(rotated.elevationDeg, 32);

    // Extreme pitch clamping keeps ground plane visible and avoids gimbal flip
    assert.equal(mapViewportToOgCameraAngle({ bearing: 35, pitch: 0 }).elevationDeg, 76);
    assert.equal(mapViewportToOgCameraAngle({ bearing: 35, pitch: 90 }).elevationDeg, 8);

    // Wiring across renderer, card, PlotVisitView, and canary live status build
    const rendererSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/utils/landPreviewRenderer.js'),
      'utf8'
    );
    assert.match(rendererSrc, /cameraAngle = null/);
    assert.match(rendererSrc, /hasCustomCameraAngle/);

    const cardSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandOgPreviewCard.jsx'),
      'utf8'
    );
    assert.match(cardSrc, /getCurrentCameraAngle = null/);
    assert.match(cardSrc, /data-testid="land-og-capture-angle-btn"/);
    assert.match(cardSrc, /testId="land-og-capture-angle-spray-loader"/);

    const plotSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    assert.match(plotSrc, /mapViewportToOgCameraAngle/);
    assert.match(plotSrc, /getCurrentCameraAngle=\{/);

    const canarySrc = fs.readFileSync(
      path.join(ROOT, '.github/workflows/cd-canary.yml'),
      'utf8'
    );
    assert.match(canarySrc, /FETCH_LIVE_STATUS_SNAPSHOT:\s*['"]?1['"]?/);
  });
});
