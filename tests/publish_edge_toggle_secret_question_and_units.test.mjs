import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { encodeGeohash } from '../server/services/pol.mjs';
import {
  buildObjectFittedLandVolume,
  computeOrientedFootprintLngLat,
  offsetLatLngByLocalXZ,
  resolveMobilePublishParcel
} from '../shared/landVolume.mjs';
import {
  formatEdgeDistanceLabel,
  formatPublishFitWarning,
  formatPublishOverlapWarning,
  localizePublishErrorText,
  resolvePublishEdgeLandState
} from '../client/src/utils/publishFitFormatting.js';
import { UNIT_PREFERENCE_STORAGE_KEY } from '../client/src/utils/measurementUnits.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeMockParcelRow({ parcelId, geohash, lat, lng, widthMeters = 2.94, depthMeters = 2.04, heightMeters = 2.21, customName = 'Twin Palms' }) {
  const { corners } = computeOrientedFootprintLngLat({
    lat,
    lng,
    widthMeters,
    depthMeters,
    rotationDeg: 0
  });
  return {
    parcel_id: parcelId,
    geohash,
    parcel_center_lat: lat,
    parcel_center_lng: lng,
    first_claimant_sub: 'owner-1',
    first_claimant_address: '0x0000000000000000000000000000000000000001',
    latest_claimant_address: '0x0000000000000000000000000000000000000001',
    sculpture_count: 1,
    vol_center_lat: lat,
    vol_center_lng: lng,
    width_meters: widthMeters,
    depth_meters: depthMeters,
    height_meters: heightMeters,
    rotation_deg: 0,
    corners_json: JSON.stringify(corners),
    steward_status: 'awakened',
    steward_sub: 'owner-1',
    steward_address: '0x0000000000000000000000000000000000000001',
    custom_name: customName,
    first_sculpture_title: 'First Plant'
  };
}

describe('Backend resolveMobilePublishParcel edge & preferNewLand rules', () => {
  const baseLat = 37.77492;
  const baseLng = -122.41942;
  const gh8 = encodeGeohash(baseLat, baseLng, 8);
  const existingParcelId = `GLAND-${gh8.toUpperCase()}`;

  test('edge requestedParcelId up to 6.0m matches the requested existing Land', async () => {
    const shifted = offsetLatLngByLocalXZ(baseLat, baseLng, 6.2, 0); // ~4.7m from 2.94m-wide edge
    const row = makeMockParcelRow({
      parcelId: existingParcelId,
      geohash: gh8,
      lat: baseLat,
      lng: baseLng
    });
    const db = { all: async () => [row] };
    const fitted = buildObjectFittedLandVolume({
      parcelId: existingParcelId,
      geohash: gh8,
      lat: shifted.lat,
      lng: shifted.lng,
      voxels: [{ x: 0, y: 0, z: 0 }]
    });
    const res = await resolveMobilePublishParcel(db, {
      lat: shifted.lat,
      lng: shifted.lng,
      defaultParcelId: existingParcelId,
      defaultGeohash: gh8,
      requestedParcelId: existingParcelId,
      preferNewLand: false,
      fittedVolume: fitted
    });
    assert.equal(res.matchedExisting, true);
    assert.equal(res.reason, 'requested_existing_land');
    assert.equal(res.parcelId, existingParcelId);
  });

  test('preferNewLand=true in same 8-char geohash (non-overlapping) allocates distinct 10-char GLAND parcelId', async () => {
    const shifted = offsetLatLngByLocalXZ(baseLat, baseLng, 6.0, 0); // well outside 2.94m box, same 8-char cell
    const shiftedGh8 = encodeGeohash(shifted.lat, shifted.lng, 8);
    const row = makeMockParcelRow({
      parcelId: `GLAND-${shiftedGh8.toUpperCase()}`,
      geohash: shiftedGh8,
      lat: baseLat,
      lng: baseLng
    });
    const db = { all: async () => [row] };
    const fitted = buildObjectFittedLandVolume({
      parcelId: `GLAND-${shiftedGh8.toUpperCase()}`,
      geohash: shiftedGh8,
      lat: shifted.lat,
      lng: shifted.lng,
      voxels: [
        { x: -0.3, y: 0, z: -0.3 },
        { x: 0.3, y: 0.6, z: 0.3 }
      ]
    });

    const newRes = await resolveMobilePublishParcel(db, {
      lat: shifted.lat,
      lng: shifted.lng,
      defaultParcelId: `GLAND-${shiftedGh8.toUpperCase()}`,
      defaultGeohash: shiftedGh8,
      preferNewLand: true,
      fittedVolume: fitted
    });
    assert.equal(newRes.matchedExisting, false);
    assert.equal(newRes.blockedOverlap, false);
    assert.equal(newRes.reason, 'new_land_distinct_parcel');
    assert.notEqual(newRes.parcelId, `GLAND-${shiftedGh8.toUpperCase()}`);
    assert.match(newRes.parcelId, /^GLAND-[0-9A-Z]{10}$/);
    assert.equal(newRes.geohash, shiftedGh8);

    // Legacy caller (preferNewLand omitted) keeps existing same_parcel_id behavior
    const legacyRes = await resolveMobilePublishParcel(db, {
      lat: shifted.lat,
      lng: shifted.lng,
      defaultParcelId: `GLAND-${shiftedGh8.toUpperCase()}`,
      defaultGeohash: shiftedGh8,
      fittedVolume: fitted
    });
    assert.equal(legacyRes.matchedExisting, true);
    assert.equal(legacyRes.reason, 'same_parcel_id');
  });

  test('preferNewLand=true with overlapping footprint returns blockedOverlap new_land_overlaps_existing and clearance', async () => {
    const shifted = offsetLatLngByLocalXZ(baseLat, baseLng, 2.2, 0); // ~0.73m outside edge, large art overlaps!
    const row = makeMockParcelRow({
      parcelId: existingParcelId,
      geohash: gh8,
      lat: baseLat,
      lng: baseLng
    });
    const db = { all: async () => [row] };
    const largeFitted = buildObjectFittedLandVolume({
      parcelId: existingParcelId,
      geohash: gh8,
      lat: shifted.lat,
      lng: shifted.lng,
      voxels: [
        { x: -1.5, y: 0, z: -0.6 },
        { x: 1.5, y: 2.0, z: 0.6 }
      ]
    });
    const res = await resolveMobilePublishParcel(db, {
      lat: shifted.lat,
      lng: shifted.lng,
      defaultParcelId: existingParcelId,
      defaultGeohash: gh8,
      preferNewLand: true,
      fittedVolume: largeFitted
    });
    assert.equal(res.matchedExisting, false);
    assert.equal(res.blockedOverlap, true);
    assert.equal(res.reason, 'new_land_overlaps_existing');
    assert.equal(res.conflictingParcelId, existingParcelId);
    assert.equal(res.conflictingLandName, 'Twin Palms');
    assert.ok(
      Number.isFinite(res.overlapClearanceMeters) && res.overlapClearanceMeters >= 0.5,
      `expected positive clearance meters, got ${res.overlapClearanceMeters}`
    );
  });

  test('preferNewLand=true when strictly inside (<= 0.35m) still attaches to existing Land', async () => {
    const row = makeMockParcelRow({
      parcelId: existingParcelId,
      geohash: gh8,
      lat: baseLat,
      lng: baseLng
    });
    const db = { all: async () => [row] };
    const res = await resolveMobilePublishParcel(db, {
      lat: baseLat,
      lng: baseLng,
      defaultParcelId: existingParcelId,
      defaultGeohash: gh8,
      preferNewLand: true
    });
    assert.equal(res.matchedExisting, true);
    assert.equal(res.reason, 'inside_existing_land');
  });
});

describe('publishFitFormatting helpers (edge state & region units)', () => {
  const usLoc = { lat: 37.77492, lng: -122.41942 };
  const gh8 = encodeGeohash(usLoc.lat, usLoc.lng, 8);

  test('resolvePublishEdgeLandState separates strictly inside, edge, same-geohash edge, and open space', () => {
    const strict = resolvePublishEdgeLandState({
      activeInsideLand: {
        parcelId: 'GLAND-STRICT01',
        displayName: 'Twin Palms',
        isInside: true,
        edgeDistanceMetersExact: 0.1
      },
      location: usLoc
    });
    assert.equal(strict.isStrictlyInside, true);
    assert.equal(strict.edgeLands.length, 0);
    assert.equal(strict.defaultMode, 'existing');

    // Standing 1.2m outside boundary (arLandHelpers marks isInside=true up to 1.5m) -> EDGE toggle!
    const closeEdge = resolvePublishEdgeLandState({
      activeInsideLand: {
        parcelId: 'GLAND-EDGE0001',
        displayName: 'Twin Palms',
        isInside: true,
        edgeDistanceMetersExact: 1.2
      },
      location: usLoc
    });
    assert.equal(closeEdge.isStrictlyInside, false);
    assert.equal(closeEdge.edgeLands.length, 1);
    assert.equal(closeEdge.defaultMode, 'existing');

    // Outside-approved land defaults toggle to Mint New Land
    const approvedOutside = resolvePublishEdgeLandState({
      immediateCameraLands: [
        {
          parcelId: 'GLAND-EDGE0001',
          displayName: 'Twin Palms',
          edgeDistanceMetersExact: 3.1
        }
      ],
      outsideLandApprovedParcelId: 'GLAND-EDGE0001',
      location: usLoc
    });
    assert.equal(approvedOutside.edgeLands.length, 1);
    assert.equal(approvedOutside.defaultMode, 'new');

    // Frozen edge land defaults toggle to Mint New Land
    const frozenEdge = resolvePublishEdgeLandState({
      immediateCameraLands: [
        {
          parcelId: 'GLAND-FROZEN01',
          displayName: 'Ice Box',
          isFrozen: true,
          edgeDistanceMetersExact: 2.0
        }
      ],
      location: usLoc
    });
    assert.equal(frozenEdge.edgeLands.length, 1);
    assert.equal(frozenEdge.defaultMode, 'new');

    // Same 8-char geohash land at 9m included in edgeLands
    const sameGhEdge = resolvePublishEdgeLandState({
      immediateCameraLands: [
        {
          parcelId: `GLAND-${gh8.toUpperCase()}`,
          geohash: gh8,
          displayName: 'Twin Palms',
          edgeDistanceMetersExact: 9.0
        }
      ],
      location: usLoc
    });
    assert.equal(sameGhEdge.edgeLands.length, 1);

    // Beyond 12m even in same geohash -> open space
    const openSpace = resolvePublishEdgeLandState({
      immediateCameraLands: [
        {
          parcelId: `GLAND-${gh8.toUpperCase()}`,
          geohash: gh8,
          displayName: 'Twin Palms',
          edgeDistanceMetersExact: 15.0
        }
      ],
      location: usLoc
    });
    assert.equal(openSpace.isStrictlyInside, false);
    assert.equal(openSpace.edgeLands.length, 0);
    assert.equal(openSpace.defaultMode, 'new');
  });

  test('formatPublishFitWarning renders clean present-tense copy in imperial ft and metric m with zero raw meter leak', () => {
    const issue = {
      code: 'exceeds_land_bounds',
      landName: 'Twin Palms',
      canAutoFit: true,
      pieceDimensions: { widthMeters: 1.2, heightMeters: 3.0, depthMeters: 5.6 },
      parcelDimensions: { widthMeters: 2.94, depthMeters: 2.04, heightMeters: 2.21 },
      autoFitPlacement: { ok: true, scaled: true, moved: true, scale: 0.357 }
    };
    const imp = formatPublishFitWarning({
      publishFitIssue: issue,
      targetLandName: 'Twin Palms',
      unitSystem: 'imperial',
      isEdgeMode: true
    });
    assert.equal(imp.headline, 'Too big for "Twin Palms"');
    assert.match(imp.dimsLine, /^Your art: 3\.9×9\.8×18\.4 ft · Land fits: 9\.6×7\.3×6\.7 ft$/);
    assert.doesNotMatch(`${imp.headline} ${imp.dimsLine} ${imp.hint}`, /\d\s*m\b/);
    assert.match(imp.hint, /We can resize it to 36% \(0\.36×\) and place it in an open spot/);
    assert.match(imp.hint, /switch to Mint New Land above/i);

    const met = formatPublishFitWarning({
      publishFitIssue: issue,
      targetLandName: 'Twin Palms',
      unitSystem: 'metric',
      isEdgeMode: false
    });
    assert.equal(met.headline, 'Too big for "Twin Palms"');
    assert.match(met.dimsLine, /^Your art: 1\.2×3×5\.6 m · Land fits: 2\.9×2\.2×2 m$/);
    assert.doesNotMatch(met.hint, /Mint New Land/i);

    // Fallback when structured dims are missing (parses legacy raw-meter server message)
    const legacyImp = formatPublishFitWarning({
      publishFitIssue: { code: 'exceeds_land_bounds', canAutoFit: false },
      publishError:
        'Your piece (1.2×3×5.6m) is too large for "Twin Palms" (2.94×2.04×2.21m).',
      unitSystem: 'imperial'
    });
    assert.equal(legacyImp.headline, 'Too big for "Twin Palms"');
    assert.match(legacyImp.dimsLine, /3\.9×9\.8×18\.4 ft/);
    assert.match(legacyImp.dimsLine, /9\.6×7\.3×6\.7 ft/);
    assert.doesNotMatch(legacyImp.dimsLine, /\dm\b/);

    // Standalone localizePublishErrorText preserves contractions and converts meter strings
    const localized = localizePublishErrorText(
      'I\'m 2.5m away — piece (1.2×3×5.6m) needs 1.5 m clearance.',
      'imperial'
    );
    assert.match(localized, /^I'm 8\.2 ft away/);
    assert.match(localized, /ft/);
    assert.doesNotMatch(localized, /\d\s*m\b/);

    assert.match(formatEdgeDistanceLabel(1.5, 'imperial'), /5 ft away/);
    assert.match(formatEdgeDistanceLabel(1.5, 'metric'), /1\.5 m away/);

    const overlapImp = formatPublishOverlapWarning({
      publishOverlapIssue: {
        conflictingParcelId: 'GLAND-TP',
        conflictingLandName: 'Twin Palms',
        overlapClearanceMeters: 1.5
      },
      unitSystem: 'imperial'
    });
    assert.equal(overlapImp.headline, 'Too close to "Twin Palms" for a new Land');
    assert.match(overlapImp.hint, /5 ft/);
  });
});

describe('PublishSculptureModal UI (edge toggle, secret spot gating, region units)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let PublishSculptureModal;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      jsx: 'automatic',
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'ignore-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'ignore-css'
            }));
            build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onResolve({ filter: /\?url$/ }, (args) => ({
              path: args.path,
              namespace: 'mock-url'
            }));
            build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  function makeBaseProps(overrides = {}) {
    return {
      config: { policy: { titleMax: 48, descriptionMax: 240 } },
      user: { id: 'u1', walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' },
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }],
      placedCatalogItem: null,
      location: { lat: 37.77492, lng: -122.41942 }, // US -> imperial ft under Auto
      title: 'PIZZA',
      setTitle: () => {},
      description: 'Slice of pizza',
      setDescription: () => {},
      cluePrompt: '',
      setCluePrompt: () => {},
      clueAnswer: '',
      setClueAnswer: () => {},
      termsAccepted: true,
      setTermsAccepted: () => {},
      publishing: false,
      publishError: '',
      setPublishError: () => {},
      publishFitIssue: null,
      publishOverlapIssue: null,
      onAutoFitAndMove: () => {},
      onSwitchToConflictLand: () => {},
      mintReceipt: null,
      mcpPairingsState: { mcpActive: false },
      onSubmitPublish: (e) => e.preventDefault(),
      onCopyAgentPublishPrompt: () => {},
      onManualSaveDraft: () => {},
      onOpenInfo: () => {},
      onOpenPair: () => {},
      onOpenManageLand: () => {},
      onViewInARPreview: () => {},
      onClose: () => {},
      ...overrides
    };
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-publish-edge-ui-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    ({ default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    ));
  });

  after(() => {
    try {
      cleanup?.();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('edge toggle switches between Add to "Twin Palms" (no secret question, ft resize warning) and Mint New Land (shows secret question, hides resize warning)', () => {
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'auto');
    const edgeLand = {
      parcelId: 'GLAND-9Q8YYK8Q',
      displayName: 'Twin Palms',
      edgeDistanceMetersExact: 1.5
    };
    const fitIssue = {
      code: 'exceeds_land_bounds',
      landName: 'Twin Palms',
      canAutoFit: true,
      pieceDimensions: { widthMeters: 1.2, heightMeters: 3.0, depthMeters: 5.6 },
      parcelDimensions: { widthMeters: 2.94, depthMeters: 2.04, heightMeters: 2.21 },
      autoFitPlacement: { ok: true, scaled: true, moved: true, scale: 0.357 }
    };

    function Harness() {
      const [mode, setMode] = React.useState('existing');
      return React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: mode === 'existing' ? edgeLand : null,
          edgeNearbyLands: [edgeLand],
          publishLandMode: mode,
          selectedEdgeParcelId: edgeLand.parcelId,
          onChangePublishLandMode: setMode,
          publishError:
            'Your piece (1.2×3×5.6m) is too large for "Twin Palms" (2.94×2.04×2.21m).',
          publishFitIssue: fitIssue
        })
      );
    }

    const view = RTL.render(React.createElement(Harness));
    // Default existing mode: toggle rendered, distance in ft, NO Secret Spot Question, clean ft resize warning
    const toggle = view.getByTestId('publish-land-mode-toggle');
    assert.ok(toggle);
    const card = view.getByTestId('publish-edge-land-card');
    assert.match(card.textContent, /5 ft away/);
    assert.equal(Boolean(view.queryByTestId('publish-secret-question-section')), false);
    assert.equal(Boolean(view.queryByTestId('publish-new-land-header-notice')), false);

    const dimsRow = view.getByTestId('publish-fit-dims');
    assert.match(dimsRow.textContent, /3\.9×9\.8×18\.4 ft/);
    assert.match(dimsRow.textContent, /9\.6×7\.3×6\.7 ft/);
    const errBanner = view.getByTestId('publish-error-banner');
    assert.match(errBanner.textContent, /Too big for "Twin Palms"/);
    assert.doesNotMatch(errBanner.textContent, /\d\s*m\b/);
    assert.match(
      view.getByTestId('publish-autofit-move-btn').textContent,
      /Auto-Fit \(0\.36×\) & Move to Open Spot/
    );

    // Flip to Mint New Land -> Secret Spot Question appears, existing-land resize warning hidden!
    RTL.fireEvent.click(view.getByTestId('publish-mode-new-btn'));
    assert.equal(Boolean(view.queryByTestId('publish-secret-question-section')), true);
    assert.equal(Boolean(view.queryByTestId('publish-error-banner')), false);

    // Flip back to Add to Twin Palms -> Secret Spot Question immediately gone again!
    RTL.fireEvent.click(view.getByTestId('publish-mode-existing-btn'));
    assert.equal(Boolean(view.queryByTestId('publish-secret-question-section')), false);
    cleanup();
  });

  test('respects explicit metric user setting (m) even at a US coordinate', () => {
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'metric');
    const edgeLand = {
      parcelId: 'GLAND-9Q8YYK8Q',
      displayName: 'Twin Palms',
      edgeDistanceMetersExact: 1.5
    };
    const view = RTL.render(
      React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: edgeLand,
          edgeNearbyLands: [edgeLand],
          publishLandMode: 'existing',
          publishError: 'Your piece (1.2×3×5.6m) is too large for "Twin Palms" (2.94×2.04×2.21m).',
          publishFitIssue: {
            code: 'exceeds_land_bounds',
            landName: 'Twin Palms',
            canAutoFit: true,
            pieceDimensions: { widthMeters: 1.2, heightMeters: 3.0, depthMeters: 5.6 },
            parcelDimensions: { widthMeters: 2.94, depthMeters: 2.04, heightMeters: 2.21 },
            autoFitPlacement: { ok: true, scaled: true, moved: true, scale: 0.357 }
          }
        })
      )
    );
    assert.match(view.getByTestId('publish-edge-land-card').textContent, /1\.5 m away/);
    assert.match(
      view.getByTestId('publish-fit-dims').textContent,
      /1\.2×3×5\.6 m · Land fits: 2\.9×2\.2×2 m/
    );
    cleanup();
  });

  test('strictly inside an existing Land hides both edge toggle and Secret Spot Question', () => {
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'auto');
    const view = RTL.render(
      React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: { parcelId: 'GLAND-9Q8YYK8Q', displayName: 'Twin Palms' },
          edgeNearbyLands: [],
          publishLandMode: 'existing'
        })
      )
    );
    assert.equal(Boolean(view.queryByTestId('publish-land-mode-toggle')), false);
    assert.equal(Boolean(view.queryByTestId('publish-secret-question-section')), false);
    assert.equal(Boolean(view.queryByTestId('publish-target-land-banner')), true);
    cleanup();
  });

  test('Mint New Land overlap conflict shows unit-aware step-back message and one-tap switch button', () => {
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'imperial');
    const switched = [];
    const issue = {
      code: 'new_land_overlaps_existing',
      conflictingParcelId: 'GLAND-9Q8YYK8Q',
      conflictingLandName: 'Twin Palms',
      overlapClearanceMeters: 1.5
    };
    const view = RTL.render(
      React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: null,
          edgeNearbyLands: [
            {
              parcelId: 'GLAND-9Q8YYK8Q',
              displayName: 'Twin Palms',
              edgeDistanceMetersExact: 1.5
            }
          ],
          publishLandMode: 'new',
          publishOverlapIssue: issue,
          onSwitchToConflictLand: (x) => switched.push(x)
        })
      )
    );
    const banner = view.getByTestId('publish-overlap-banner');
    assert.match(banner.textContent, /Too close to "Twin Palms" for a new Land/);
    assert.match(banner.textContent, /5 ft/);
    const switchBtn = view.getByTestId('publish-switch-to-existing-land-btn');
    RTL.fireEvent.click(switchBtn);
    assert.equal(switched.length, 1);
    assert.equal(switched[0].conflictingParcelId, 'GLAND-9Q8YYK8Q');
    cleanup();
  });
});
