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
  computePublishPreSubmitFitPreview,
  formatEdgeDistanceLabel,
  formatPublishFitWarning,
  formatPublishOverlapWarning,
  localizePublishErrorText,
  resolvePublishEdgeLandState
} from '../client/src/utils/publishFitFormatting.js';
import { formatModelPlacementError } from '../client/src/utils/modelPlacementGate.js';
import { describeApiErrorForMobile } from '../client/src/utils/permissionMessages.js';
import { UNIT_PREFERENCE_STORAGE_KEY } from '../client/src/utils/measurementUnits.js';
import { applyPublishOnBehalf } from '../shared/mcp/landMutations.mjs';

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

  test('pre-submit sizing check previews oversized & fitting art before submit and vanishes in Mint New Land mode', () => {
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'auto');
    const targetLand = {
      parcelId: 'GLAND-9Q8YYK8Q',
      displayName: 'Twin Palms',
      edgeDistanceMetersExact: 1.5,
      volume: {
        centerLat: 37.77492,
        centerLng: -122.41942,
        widthMeters: 2.94,
        depthMeters: 2.04,
        heightMeters: 2.21
      },
      sculptures: []
    };
    const bigVoxels = [
      { x: -0.6, y: 0, z: -2.8, color: '#00f5d4' },
      { x: 0.6, y: 3.0, z: 2.8, color: '#00f5d4' }
    ];
    const smallVoxels = [
      { x: -0.2, y: 0, z: -0.2, color: '#00f5d4' },
      { x: 0.2, y: 0.5, z: 0.2, color: '#00f5d4' }
    ];

    const calls = [];
    // Incomplete form (no title) -> button resizes without submitting
    const incompleteView = RTL.render(
      React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: targetLand,
          edgeNearbyLands: [targetLand],
          publishLandMode: 'existing',
          voxels: bigVoxels,
          title: '',
          onAutoFitAndMove: (opts) => calls.push(opts)
        })
      )
    );
    const warn = incompleteView.getByTestId('publish-presubmit-fit-warning');
    assert.match(warn.textContent, /Too big for "Twin Palms"/);
    assert.match(incompleteView.getByTestId('publish-presubmit-fit-dims').textContent, /ft/);
    assert.doesNotMatch(warn.textContent, /\d\s*m\b/);
    const resizeBtn = incompleteView.getByTestId('publish-presubmit-autofit-btn');
    assert.match(resizeBtn.textContent, /Resize to \d+% \(0\.\d+×\) to Fit/);
    RTL.fireEvent.click(resizeBtn);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].submitAfter, false);
    assert.equal(calls[0].plan?.scaled, true);
    assert.ok(calls[0].plan?.scale > 0 && calls[0].plan?.scale < 0.5);
    cleanup();

    // Complete form -> button auto-fits & submits; switching to Mint New Land hides warning
    const readyCalls = [];
    function ToggleHarness() {
      const [mode, setMode] = React.useState('existing');
      return React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: mode === 'existing' ? targetLand : null,
          edgeNearbyLands: [targetLand],
          publishLandMode: mode,
          onChangePublishLandMode: setMode,
          voxels: bigVoxels,
          title: 'PIZZA',
          description: 'Large slice',
          termsAccepted: true,
          onAutoFitAndMove: (opts) => readyCalls.push(opts)
        })
      );
    }
    const readyView = RTL.render(React.createElement(ToggleHarness));
    const autoFitPubBtn = readyView.getByTestId('publish-presubmit-autofit-btn');
    assert.match(autoFitPubBtn.textContent, /Auto-Fit \(0\.\d+×\) & Publish/);
    RTL.fireEvent.click(autoFitPubBtn);
    assert.equal(readyCalls.length, 1);
    assert.equal(readyCalls[0].submitAfter, true);

    RTL.fireEvent.click(readyView.getByTestId('publish-mode-new-btn'));
    assert.equal(Boolean(readyView.queryByTestId('publish-presubmit-fit-warning')), false);
    assert.equal(Boolean(readyView.queryByTestId('publish-presubmit-fit-ok')), false);
    cleanup();

    // Small sculpture -> compact "Fits inside Twin Palms" pill in ft
    const okView = RTL.render(
      React.createElement(
        PublishSculptureModal,
        makeBaseProps({
          activeTargetLand: targetLand,
          publishLandMode: 'existing',
          voxels: smallVoxels
        })
      )
    );
    const okPill = okView.getByTestId('publish-presubmit-fit-ok');
    assert.match(okPill.textContent, /Fits inside Twin Palms/);
    assert.match(okPill.textContent, /ft/);
    cleanup();
  });

  test('AddLandItemModal localizes land dimensions and placement errors using parcel region/settings', async () => {
    const { default: AddLandItemModal } = await loadJsxModule(
      'client/src/components/AddLandItemModal.jsx'
    );
    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'auto');
    const usParcel = {
      parcelId: 'GLAND-9Q8YYK8Q',
      displayName: 'Twin Palms',
      centerLat: 37.77492,
      centerLng: -122.41942,
      volume: {
        centerLat: 37.77492,
        centerLng: -122.41942,
        widthMeters: 10,
        depthMeters: 10,
        heightMeters: 10
      }
    };
    const impView = RTL.render(
      React.createElement(AddLandItemModal, {
        parcel: usParcel,
        existingSculptures: [],
        user: { id: 'u1', walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' },
        onClose: () => {}
      })
    );
    const metaStripImp = impView.container.querySelector('.add-item-meta-strip');
    assert.ok(metaStripImp);
    assert.match(metaStripImp.textContent, /33×33×33ft/);
    assert.doesNotMatch(metaStripImp.textContent, /10×10×10m/);
    cleanup();

    globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, 'metric');
    const metView = RTL.render(
      React.createElement(AddLandItemModal, {
        parcel: usParcel,
        existingSculptures: [],
        user: { id: 'u1', walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' },
        onClose: () => {}
      })
    );
    const metaStripMet = metView.container.querySelector('.add-item-meta-strip');
    assert.match(metaStripMet.textContent, /10×10×10m/);
    cleanup();
  });
});

describe('Follow-up: km/m localization, catalog scale preview & paired AI-agent preferNewLand', () => {
  test('localizePublishErrorText converts km -> mi, dual ft/m spans, and preserves travel-jump error in describeApiErrorForMobile', () => {
    const travelErr =
      'Location jump too fast since your last publish (420 km). Publish again from your current location later.';
    assert.equal(describeApiErrorForMobile(new Error(travelErr)), travelErr);
    assert.match(localizePublishErrorText(travelErr, 'imperial'), /\(261 mi\)/);
    assert.match(localizePublishErrorText(travelErr, 'metric'), /\(420 km\)/);
    assert.match(localizePublishErrorText('Moved 5 km away.', 'imperial'), /3\.1 mi/);

    const dualSpan = 'Human voxel sculptures cannot exceed 40ft x 40ft (12.2m x 12.2m).';
    assert.equal(
      localizePublishErrorText(dualSpan, 'imperial'),
      'Human voxel sculptures cannot exceed 40×40 ft.'
    );
    assert.equal(
      localizePublishErrorText(dualSpan, 'metric'),
      'Human voxel sculptures cannot exceed 12×12 m.'
    );

    const modelErr = formatModelPlacementError(
      new Error('Travel check paused: moved 12 km (45 m offset).'),
      { itemTitle: 'Frog', landName: 'Twin Palms', unitSystem: 'imperial' }
    );
    assert.match(modelErr, /7\.5 mi/);
    assert.match(modelErr, /148 ft/);
    assert.doesNotMatch(modelErr, /\d\s*(?:km|m)\b/);

    const catPreview = computePublishPreSubmitFitPreview({
      targetLand: {
        parcelId: 'GLAND-TP',
        displayName: 'Twin Palms',
        volume: { widthMeters: 3, depthMeters: 3, heightMeters: 3 }
      },
      placedCatalogItem: {
        title: 'Giant Frog',
        baseSize: { width: 2, height: 2, depth: 2 },
        scale: 1
      },
      modelScaleMultiplier: 2
    });
    assert.equal(catPreview.status, 'too_big');
    assert.equal(catPreview.pieceDimensions.widthMeters, 4);
    assert.ok(catPreview.autoFitPlacement?.scale > 0 && catPreview.autoFitPlacement?.scale < 1.5);
  });

  test('applyPublishOnBehalf honors preferNewLand=true (distinct 10-char parcelId + synced land_volumes, and 409 overlap code)', async () => {
    const baseLat = 37.77492;
    const baseLng = -122.41942;
    const shifted = offsetLatLngByLocalXZ(baseLat, baseLng, 6.0, 0);
    const gh8 = encodeGeohash(shifted.lat, shifted.lng, 8);
    const existingPid = `GLAND-${gh8.toUpperCase()}`;
    const existingRow = makeMockParcelRow({
      parcelId: existingPid,
      geohash: gh8,
      lat: baseLat,
      lng: baseLng
    });

    const inserts = [];
    let insertedSculpture = null;
    const mockDb = {
      all: async () => [existingRow],
      get: async (sql) => {
        if (/FROM sculptures/i.test(String(sql))) return insertedSculpture;
        return null;
      },
      run: async (sql, params) => {
        const cleanSql = String(sql);
        const safeParams = Array.isArray(params) ? params : [];
        inserts.push({ sql: cleanSql, params: safeParams });
        if (/INSERT INTO sculptures/i.test(cleanSql)) {
          insertedSculpture = {
            id: safeParams[0],
            title: safeParams[1],
            description: safeParams[2],
            parcel_id: safeParams[12],
            geohash: safeParams[13],
            lat: safeParams[7],
            lng: safeParams[8],
            voxels_json: '[]',
            voxel_count: 2,
            pol_json: '{}',
            hidden: 0,
            created_at: new Date().toISOString()
          };
        }
        return { changes: 1 };
      }
    };

    const result = await applyPublishOnBehalf(mockDb, {
      ownerUser: { id: 'u1', email: 'u1@example.com', username: 'artist' },
      ownerAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5',
      payload: {
        title: 'Edge Agent Art',
        description: 'Minted via paired agent',
        cleanVoxels: [
          { x: -0.2, y: 0, z: -0.2, color: '#00f5d4' },
          { x: 0.2, y: 0.4, z: 0.2, color: '#00f5d4' }
        ],
        targetParcelId: existingPid,
        preferNewLand: true,
        locationBundle: {
          lat: shifted.lat,
          lng: shifted.lng,
          altitude: 10,
          accuracy: 3,
          heading: 0,
          parcelId: existingPid,
          geohash: gh8,
          parcelBytes32: `0x${'11'.repeat(32)}`,
          parcelBounds: { center: [shifted.lat, shifted.lng] },
          score: 95,
          proofHash: `0x${'22'.repeat(32)}`
        }
      },
      pinSculptureFn: async () => ({
        metadataUri: 'ipfs://meta',
        metadataCid: 'bafymeta',
        modelCid: 'bafymodel',
        imageCid: 'bafyimg',
        gatewayUrl: 'https://ipfs.example/meta'
      }),
      mintSculptureFn: async () => ({
        chainId: 46630,
        chainName: 'Robinhood Testnet',
        contractAddress: '0x0000000000000000000000000000000000000002',
        tokenId: '42',
        txHash: `0x${'33'.repeat(32)}`,
        simulated: true,
        royaltyBps: 500,
        royaltyReceiver: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5'
      })
    });

    const parcelInsert = inserts.find((q) => /INSERT INTO land_parcels/i.test(q.sql));
    const volInsert = inserts.find((q) => /INSERT OR IGNORE INTO land_volumes/i.test(q.sql));
    assert.ok(parcelInsert, 'expected new land_parcels insert');
    assert.ok(volInsert, 'expected synced land_volumes insert');
    const newParcelId = parcelInsert.params[0];
    assert.notEqual(newParcelId, existingPid);
    assert.match(newParcelId, /^GLAND-[0-9A-Z]{10}$/);
    assert.equal(volInsert.params[0], newParcelId, 'land_volumes.parcel_id must match new 10-char parcelId');
    assert.equal(result.addedToExistingLand, false);

    // Overlapping footprint with preferNewLand=true throws structured 409 new_land_overlaps_existing
    const closeShift = offsetLatLngByLocalXZ(baseLat, baseLng, 2.2, 0);
    await assert.rejects(
      () =>
        applyPublishOnBehalf(mockDb, {
          ownerUser: { id: 'u1', email: 'u1@example.com' },
          ownerAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5',
          payload: {
            title: 'Too Close Art',
            description: 'Overlaps edge',
            cleanVoxels: [
              { x: -1.5, y: 0, z: -0.6, color: '#00f5d4' },
              { x: 1.5, y: 2.0, z: 0.6, color: '#00f5d4' }
            ],
            preferNewLand: true,
            locationBundle: {
              lat: closeShift.lat,
              lng: closeShift.lng,
              parcelId: existingPid,
              geohash: gh8,
              parcelBytes32: `0x${'11'.repeat(32)}`,
              parcelBounds: { center: [closeShift.lat, closeShift.lng] },
              score: 95,
              proofHash: `0x${'22'.repeat(32)}`
            }
          },
          pinSculptureFn: async () => {
            throw new Error('should not pin on overlap');
          },
          mintSculptureFn: async () => {
            throw new Error('should not mint on overlap');
          }
        }),
      (err) => {
        assert.equal(err?.statusCode, 409);
        assert.equal(err?.extra?.code, 'new_land_overlaps_existing');
        assert.equal(err?.extra?.conflictingParcelId, existingPid);
        assert.equal(err?.extra?.conflictingLandName, 'Twin Palms');
        assert.ok(Number(err?.extra?.overlapClearanceMeters) >= 0.5);
        return true;
      }
    );

    const sigSrc = fs.readFileSync(path.join(ROOT, 'shared/mcp/signatureService.mjs'), 'utf8');
    assert.match(sigSrc, /const preferNewLand = Boolean\(body\?\.preferNewLand\);/);
    assert.match(sigSrc, /preferNewLand,\s*\r?\n\s*locationBundle: effectiveLocationBundle/);
  });
});
