import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE,
  buildProjectedLandBox,
  computeFloatingLandLabelBox,
  computeSideArtworkCallouts,
  estimateCalloutTextWidthPx,
  resolveArtworkCalloutSizing
} from '../client/src/utils/map3dLabelOverlay.js';
import {
  DIRECTIONS_MAX_DISTANCE_METERS,
  DIRECTIONS_MAX_DISTANCE_MILES,
  evaluateMobileLandDirectionsAccess,
  isWithinDirectionsRange
} from '../client/src/utils/landDirectionsQr.js';
import { evaluateLandChatAvailability } from '../client/src/utils/landChatHelpers.js';
import {
  UNIT_PREFERENCE_EVENT,
  UNIT_PREFERENCE_STORAGE_KEY,
  clearDetectedRegionCountry,
  clearLastKnownUnitLocation,
  detectUnitSystemForLocation,
  formatSmallStepLength
} from '../client/src/utils/measurementUnits.js';
import { validateAndNormalizeLandVolume } from '../shared/landVolume.mjs';
import worker from '../worker/src/index.js';

const ROOT = process.cwd();

describe('Fitted/Scaled Object Labels with Share Links, 10-Mile Directions Gate, and Region-Based Units', () => {
  let dom;
  let RTL;
  let jsxTmpDir;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-labels-dir-units-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  function setDomUnitPreference(pref) {
    if (!pref || pref === 'auto') {
      globalThis.localStorage.removeItem(UNIT_PREFERENCE_STORAGE_KEY);
    } else {
      globalThis.localStorage.setItem(UNIT_PREFERENCE_STORAGE_KEY, pref);
    }
    globalThis.window.dispatchEvent(
      new globalThis.CustomEvent(UNIT_PREFERENCE_EVENT, { detail: { preference: pref || 'auto' } })
    );
  }

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  const sfParcel = {
    parcelId: 'GLAND-FROG1',
    customName: 'BRIDGE FROG KAIJU',
    stewardUsername: 'kaiju',
    centerLat: 37.8077,
    centerLng: -122.475,
    stewardStatus: 'permanent',
    hadHumanInteraction: true,
    volume: {
      parcelId: 'GLAND-FROG1',
      centerLat: 37.8077,
      centerLng: -122.475,
      widthMeters: 24,
      depthMeters: 20,
      heightMeters: 42,
      footprintAreaSqM: 480,
      volumeCubicM: 20160,
      rotationDeg: 0
    }
  };

  function makeSculpture(id, title, offset = 0) {
    return {
      id,
      sculptureId: id,
      parcelId: sfParcel.parcelId,
      title,
      description: `${title} sculpture`,
      creatorSub: 'google:artist-1',
      creatorName: '@kaiju',
      lat: sfParcel.centerLat + offset * 0.00005,
      lng: sfParcel.centerLng + offset * 0.00005,
      voxelCount: 256,
      createdAt: '2026-12-01T00:00:00Z'
    };
  }

  test('1) Object callout sizing: <3 objects scales one size up, >=3 stays compact & tightly text-fitted with share URLs', () => {
    assert.equal(ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE, 3);

    const largeNarrow = resolveArtworkCalloutSizing({ objectCount: 1, viewportWidth: 390 });
    const largeTwoNarrow = resolveArtworkCalloutSizing({ objectCount: 2, viewportWidth: 390 });
    const compactNarrow = resolveArtworkCalloutSizing({ objectCount: 3, viewportWidth: 390 });
    assert.equal(largeNarrow.sizeTier, 'large');
    assert.equal(largeTwoNarrow.sizeTier, 'large');
    assert.equal(compactNarrow.sizeTier, 'compact');
    assert.ok(largeNarrow.fontSizePx > compactNarrow.fontSizePx);
    assert.ok(largeNarrow.labelHeight > compactNarrow.labelHeight);

    // Proportional text width estimation reflects real character widths (no inflated blank space)
    const orbW = estimateCalloutTextWidthPx('Orb', 12.5);
    const frogW = estimateCalloutTextWidthPx('Bridge Frog Kaiju', 12.5);
    assert.ok(
      orbW < frogW - 40,
      `Expected "Orb" (${orbW}px) to be much narrower than "Bridge Frog Kaiju" (${frogW}px)`
    );

    const landBox = buildProjectedLandBox([
      { x: 110, y: 120 },
      { x: 280, y: 120 },
      { x: 280, y: 460 },
      { x: 110, y: 460 }
    ]);
    const avoidRects = [
      computeFloatingLandLabelBox(
        {
          roofCenter: { x: 195, y: 120 },
          minX: 110,
          maxX: 280,
          minY: 120,
          maxY: 460
        },
        { viewportWidth: 390, viewportHeight: 740, labelWidth: 180, labelHeight: 36 }
      )
    ]
      .filter(Boolean)
      .map((b) => ({ x: b.x, y: b.y, w: b.width, h: b.height }));

    const projectScreenPt = (_lng, _lat, _alt, _sc, idx) => ({
      x: 195 + (idx % 2 === 0 ? -15 : 15),
      y: 260 + idx * 70,
      visible: true
    });

    // Single object ("Bridge Frog Kaiju") -> large tier, tightly fitted width, includes shareUrl
    const singleCallouts = computeSideArtworkCallouts({
      sculptures: [makeSculpture('sc-frog', 'Bridge Frog Kaiju', 0)],
      projectScreenPt,
      landBox,
      viewportWidth: 390,
      viewportHeight: 740,
      avoidRects
    });
    assert.equal(singleCallouts.length, 1);
    assert.equal(singleCallouts[0].sizeTier, 'large');
    assert.equal(singleCallouts[0].height, 32);
    assert.ok(
      singleCallouts[0].shareUrl && singleCallouts[0].shareUrl.includes('/share/sculpture/sc-frog'),
      `Expected canonical sculpture share URL, got ${singleCallouts[0].shareUrl}`
    );

    // Single short title ("Orb") fits tightly rather than bloating to wide dead space
    const shortSingle = computeSideArtworkCallouts({
      sculptures: [makeSculpture('sc-orb', 'Orb', 0)],
      projectScreenPt,
      landBox,
      viewportWidth: 390,
      viewportHeight: 740,
      avoidRects
    });
    assert.equal(shortSingle[0].sizeTier, 'large');
    assert.ok(
      shortSingle[0].width < singleCallouts[0].width - 50,
      `Expected "Orb" (${shortSingle[0].width}px) to fit tightly vs "Bridge Frog Kaiju" (${singleCallouts[0].width}px)`
    );

    // 3 objects -> compact tier with tight per-label text fit
    const multiCallouts = computeSideArtworkCallouts({
      sculptures: [
        makeSculpture('sc-orb', 'Orb', -1),
        makeSculpture('sc-frog', 'Bridge Frog Kaiju', 0),
        makeSculpture('sc-totem', 'Sun Totem', 1)
      ],
      projectScreenPt,
      landBox,
      viewportWidth: 390,
      viewportHeight: 740,
      avoidRects
    });
    assert.equal(multiCallouts.length, 3);
    for (const c of multiCallouts) {
      assert.equal(c.sizeTier, 'compact');
      assert.equal(c.height, 26);
      assert.ok(c.shareUrl.includes(`/share/sculpture/${c.sculptureId}`));
    }
    const multiOrb = multiCallouts.find((c) => c.sculptureId === 'sc-orb');
    const multiFrog = multiCallouts.find((c) => c.sculptureId === 'sc-frog');
    assert.ok(
      multiOrb.width < multiFrog.width - 35,
      `Expected compact "Orb" (${multiOrb.width}px) strictly narrower than "Bridge Frog Kaiju" (${multiFrog.width}px)`
    );
  });

  test('2) Mobile PlotVisitView renders large labels (<3) vs compact (>=3) AND universal model Share Link button for visitors', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');

    const copied = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          copied.push(text);
        }
      },
      configurable: true
    });

    // 1 object -> large tier + Share Link button works for logged-out visitor
    const singleView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures: [makeSculpture('sc-frog-1', 'Bridge Frog Kaiju', 0)],
        user: null,
        userLocation: { lat: 37.81, lng: -122.475 },
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    const singleLabels = singleView.getAllByTestId('plot-artwork-label');
    assert.equal(singleLabels.length, 1);
    const singleCalloutBox = singleLabels[0].closest('.plot-iso-artwork-callout');
    assert.ok(singleCalloutBox);
    assert.equal(singleCalloutBox.getAttribute('data-callout-size'), 'large');
    assert.ok(singleCalloutBox.className.includes('is-callout-lg'));

    const shareBtn = singleView.getByTestId('plot-artwork-label-share-btn');
    assert.ok(shareBtn, 'Visitors must see unified Share button directly on every object label');
    const hubPayloads = [];
    const onHubOpen = (ev) => hubPayloads.push(ev.detail);
    globalThis.window.addEventListener('sprayland:open-share-hub', onHubOpen);
    try {
      await RTL.act(async () => {
        RTL.fireEvent.click(shareBtn);
      });
    } finally {
      globalThis.window.removeEventListener('sprayland:open-share-hub', onHubOpen);
    }
    assert.equal(hubPayloads.length, 1);
    assert.ok(
      String(hubPayloads[0]?.shareUrl || '').includes('/share/sculpture/sc-frog-1'),
      `Expected sculpture OG share link in Share Hub payload, got ${hubPayloads[0]?.shareUrl}`
    );
    singleView.unmount();

    // 3 objects -> compact tier + Share Link button on all 3 labels
    const multiView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures: [
          makeSculpture('sc-1', 'Orb', -1),
          makeSculpture('sc-2', 'Bridge Frog Kaiju', 0),
          makeSculpture('sc-3', 'Sun Totem', 1)
        ],
        user: null,
        userLocation: { lat: 37.81, lng: -122.475 },
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );
    const multiLabels = multiView.getAllByTestId('plot-artwork-label');
    assert.equal(multiLabels.length, 3);
    for (const lbl of multiLabels) {
      const box = lbl.closest('.plot-iso-artwork-callout');
      assert.ok(box);
      assert.equal(box.getAttribute('data-callout-size'), 'compact');
      assert.ok(box.className.includes('is-callout-sm'));
    }
    assert.equal(multiView.getAllByTestId('plot-artwork-label-share-btn').length, 3);
    multiView.unmount();
  });

  test('3) Directions buttons ONLY appear when user is within 10 miles (hidden at 138 mi and when GPS is unknown)', async () => {
    assert.equal(DIRECTIONS_MAX_DISTANCE_MILES, 10);
    assert.ok(Math.abs(DIRECTIONS_MAX_DISTANCE_METERS - 16093.44) < 0.01);

    assert.equal(isWithinDirectionsRange(50), true);
    assert.equal(isWithinDirectionsRange(8046), true);
    assert.equal(isWithinDirectionsRange(DIRECTIONS_MAX_DISTANCE_METERS), true);
    assert.equal(isWithinDirectionsRange(DIRECTIONS_MAX_DISTANCE_METERS + 20), false);
    assert.equal(isWithinDirectionsRange(null), false);
    assert.equal(isWithinDirectionsRange(undefined), false);

    // ~5 miles north of Golden Gate Bridge (within 10 mi, beyond 300 ft viewing radius)
    const fiveMilesAway = { lat: 37.88, lng: -122.475 };
    // ~138 miles north (Chico, CA -> Golden Gate Bridge, matching screenshot!)
    const farAway138Mi = { lat: 39.7302, lng: -121.8407 };

    const nearEval = evaluateMobileLandDirectionsAccess({
      parcel: sfParcel,
      userLocation: fiveMilesAway
    });
    assert.equal(nearEval.isFar, true);
    assert.equal(nearEval.withinDirectionsRange, true);

    const farEval = evaluateMobileLandDirectionsAccess({
      parcel: sfParcel,
      userLocation: farAway138Mi
    });
    assert.equal(farEval.isFar, true);
    assert.equal(farEval.withinDirectionsRange, false);

    const unknownEval = evaluateMobileLandDirectionsAccess({
      parcel: sfParcel,
      userLocation: null
    });
    assert.equal(unknownEval.withinDirectionsRange, false);

    // Chat out-of-range resolution action respects the 10-mile directions gate
    const nearChat = evaluateLandChatAvailability({
      land: { ...sfParcel, edgeDistanceMeters: 5000, isInside: false },
      hasLocation: true,
      cameraReady: true,
      isSignedIn: true,
      unitSystem: 'imperial'
    });
    assert.equal(nearChat.resolution?.actionType, 'get_directions');

    const farChat = evaluateLandChatAvailability({
      land: { ...sfParcel, edgeDistanceMeters: 222000, isInside: false },
      hasLocation: true,
      cameraReady: true,
      isSignedIn: true,
      unitSystem: 'imperial'
    });
    assert.equal(farChat.resolution?.actionType, 'open_map');

    // Live UI verification on mobile PlotVisitView
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');
    const sculptures = [makeSculpture('sc-frog-1', 'Bridge Frog Kaiju', 0)];

    // At 5 miles -> no floating Get Directions map overlay; shows land label nav icon AND fitted bottom Distance + Navigate bar in details
    const viewNear = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures,
        user: null,
        userLocation: fiveMilesAway,
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );
    assert.equal(viewNear.queryByTestId('plot-get-directions-btn'), null);
    assert.equal(viewNear.queryByTestId('plot-directions-bottom-bar'), null);
    assert.ok(viewNear.getByTestId('plot-land-label-nav-btn'));
    RTL.fireEvent.click(viewNear.getByTestId('plot-details-toggle'));
    const nearRow = viewNear.getByTestId('parcel-directions-row');
    assert.equal(nearRow.getAttribute('data-has-navigate'), 'true');
    assert.ok(nearRow.className.includes('has-navigate'));
    assert.match(viewNear.getByTestId('parcel-proximity-far').textContent || '', /away/);
    assert.match(viewNear.getByTestId('plot-navigate-btn').textContent || '', /Navigate/);
    viewNear.unmount();

    // At 138 miles -> hides Get Directions overlay, Navigate button, AND land label nav icon (distance-only badge stays)
    const viewFar = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures,
        user: null,
        userLocation: farAway138Mi,
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );
    assert.equal(viewFar.queryByTestId('plot-get-directions-btn'), null);
    assert.equal(viewFar.queryByTestId('plot-directions-bottom-bar'), null);
    assert.equal(viewFar.queryByTestId('plot-land-label-nav-btn'), null);
    RTL.fireEvent.click(viewFar.getByTestId('plot-details-toggle'));
    const farRow = viewFar.getByTestId('parcel-directions-row');
    assert.equal(farRow.getAttribute('data-has-navigate'), 'false');
    assert.ok(farRow.className.includes('is-distance-only'));
    assert.equal(viewFar.queryByTestId('plot-navigate-btn'), null);
    viewFar.unmount();

    // Unknown user location -> hides all directions buttons
    const viewUnknown = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures,
        user: null,
        userLocation: null,
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );
    assert.equal(viewUnknown.queryByTestId('plot-get-directions-btn'), null);
    assert.equal(viewUnknown.queryByTestId('plot-land-label-nav-btn'), null);
    viewUnknown.unmount();
  });

  test('4) Worker /api/config exposes visitorCountry & region units render consistently across site panels', async () => {
    // 4A) Worker /api/config returns visitorCountry from cf-ipcountry header
    const resDe = await worker.fetch(
      new Request('https://api.spray.land/api/config', {
        headers: { 'cf-ipcountry': 'DE' }
      }),
      {}
    );
    assert.equal(resDe.status, 200);
    const cfgDe = await resDe.json();
    assert.equal(cfgDe.visitorCountry, 'DE');

    const resUs = await worker.fetch(
      new Request('https://api.spray.land/api/config', {
        headers: { 'cf-ipcountry': 'us' }
      }),
      {}
    );
    const cfgUs = await resUs.json();
    assert.equal(cfgUs.visitorCountry, 'US');

    const resUnknown = await worker.fetch(
      new Request('https://api.spray.land/api/config', {
        headers: { 'cf-ipcountry': 'XX' }
      }),
      {}
    );
    const cfgUnknown = await resUnknown.json();
    assert.equal(cfgUnknown.visitorCountry, null);

    // 4B) User region always overrides a viewed foreign parcel's coordinates
    clearLastKnownUnitLocation();
    clearDetectedRegionCountry();
    assert.equal(
      detectUnitSystemForLocation(null, {
        countryCode: 'DE',
        fallbackCoords: { lat: 37.8077, lng: -122.475 }
      }).system,
      'metric'
    );
    assert.equal(
      detectUnitSystemForLocation(null, {
        countryCode: 'US',
        fallbackCoords: { lat: 48.8566, lng: 2.3522 }
      }).system,
      'imperial'
    );
    assert.equal(formatSmallStepLength(0.1, 'imperial'), '4 in');
    assert.equal(formatSmallStepLength(0.1, 'metric'), '10 cm');

    // 4C) Site-wide UI components reflect Imperial vs Metric with zero hardcoded unit leakage
    const { default: DesktopLandBuilderPanel } = await loadJsxModule(
      'client/src/components/DesktopLandBuilderPanel.jsx'
    );
    const { default: ProfileModal } = await loadJsxModule(
      'client/src/components/ProfileModal.jsx'
    );
    const { default: StudioDockDrawer } = await loadJsxModule(
      'client/src/components/studio/StudioDockDrawer.jsx'
    );
    const { default: ARLandGuidanceOverlay } = await loadJsxModule(
      'client/src/components/studio/ARLandGuidanceOverlay.jsx'
    );
    const { default: ToolCarouselBar } = await loadJsxModule(
      'client/src/components/studio/ToolCarouselBar.jsx'
    );

    const draft = {
      id: 'draft-region-1',
      volume: validateAndNormalizeLandVolume({
        lat: 48.8566,
        lng: 2.3522,
        widthMeters: 20,
        depthMeters: 16,
        heightMeters: 18,
        rotationDeg: 0
      }).volume,
      customName: 'Paris Test Land',
      valid: true,
      hasOverlap: false,
      errors: []
    };

    const renderUnitSuite = (pref) => {
      setDomUnitPreference(pref);
      return RTL.render(
        React.createElement(
          'div',
          null,
          React.createElement(DesktopLandBuilderPanel, {
            draftParcels: [draft],
            ownedParcels: [],
            selectedDraftId: draft.id,
            drawMode: false,
            onToggleDrawMode: () => {},
            onAddDraftAtCenter: () => {},
            onSelectDraft: () => {},
            onUpdateDraft: () => {},
            onRemoveDraft: () => {},
            onClearDrafts: () => {},
            onMintDraft: () => {},
            onMintAll: () => {},
            user: { id: 'u1', name: 'Tester' }
          }),
          React.createElement(ProfileModal, {
            handle: 'tester',
            user: { id: 'u1', username: 'tester', name: 'Tester' },
            fetchProfileFn: async () => ({
              profile: { id: 'u1', username: 'tester', displayName: '@tester', profilePublic: true },
              stats: { landCount: 1, sculptureCount: 0, totalBlocks: 0, actionCount: 1 },
              mintStatus: { usedSlots: 15, maxSlots: 21, remainingSlots: 6, forfeitedSlots: 0, unbuiltParcels: [] },
              lands: [],
              sculptures: [],
              listings: [],
              actions: []
            }),
            onClose: () => {}
          }),
          React.createElement(StudioDockDrawer, {
            dockOpen: true,
            setDockOpen: () => {},
            tool: 'brush',
            setTool: () => {},
            brushSize: 1,
            setBrushSize: () => {},
            color: '#22d3ee',
            setColor: () => {},
            material: 'matte',
            setMaterial: () => {},
            reachMeters: 2.4,
            setReachMeters: () => {}
          }),
          React.createElement(ARLandGuidanceOverlay, {
            land: {
              parcelId: 'GLAND-FAR',
              displayName: 'Far Ridge Land',
              edgeDistanceMeters: 140,
              outOfArRange: true
            },
            guidance: null
          }),
          React.createElement(ToolCarouselBar, {
            activeKeyTool: 'transform',
            toolAvailability: {},
            canTouch: true,
            swipeDragPx: 0,
            isDraggingKey: false,
            painting: false,
            mode: 'transform',
            dockOpen: false,
            voxelsLength: 12,
            artTransform: {
              scale: 1,
              rotX: 0,
              rotY: 0,
              rotZ: 0,
              offsetX: 0,
              offsetY: 0,
              offsetZ: 0
            },
            onSetArtTransform: () => {},
            onToggleTransformLock: () => {},
            onStepKeyTool: () => {},
            onKeyPointerDown: () => {},
            onKeyPointerMove: () => {},
            onKeyPointerUp: () => {},
            onKeyPointerCancel: () => {}
          })
        )
      );
    };

    try {
      // Imperial mode (e.g. US user even when inspecting a Paris draft!)
      const impView = renderUnitSuite('imperial');
      const impLimitsEl = await impView.findByTestId('land-limits-card');
      const impLimits = impLimitsEl.textContent;
      assert.ok(impLimits.includes('53,820 ft²'), `Expected imperial area limit, got: ${impLimits}`);
      assert.ok(impLimits.includes('17,657,333 ft³'), `Expected imperial volume limit, got: ${impLimits}`);
      assert.equal(impView.getByTestId('land-mint-capacity-badge').textContent.trim(), '15/21 starter slots used');
      RTL.fireEvent.click(impView.getByTestId('land-sliders-toggle'));
      assert.ok(impView.getByLabelText('Width (ft)'));
      assert.ok(impView.getByLabelText('Depth (ft)'));
      assert.ok(impView.getByRole('button', { name: '7.9ft' }));
      assert.ok(
        impView.getByTestId('ar-land-out-of-range-badge').textContent.includes('Walk within 300 ft')
      );
      assert.ok(impView.getByTitle('Lower art (-4in)'));
      assert.ok(impView.getByTitle('Raise art (+4in)'));
      impView.unmount();

      // Metric mode (e.g. EU / DE / JP user)
      const metView = renderUnitSuite('metric');
      const metLimitsEl = await metView.findByTestId('land-limits-card');
      const metLimits = metLimitsEl.textContent;
      assert.ok(metLimits.includes('5,000 m²'), `Expected metric area limit, got: ${metLimits}`);
      assert.ok(metLimits.includes('500,000 m³'), `Expected metric volume limit, got: ${metLimits}`);
      RTL.fireEvent.click(metView.getByTestId('land-sliders-toggle'));
      assert.ok(metView.getByLabelText('Width (m)'));
      assert.ok(metView.getByLabelText('Depth (m)'));
      assert.ok(metView.getByRole('button', { name: '2.4m' }));
      assert.ok(
        metView.getByTestId('ar-land-out-of-range-badge').textContent.includes('Walk within 91 m')
      );
      assert.ok(metView.getByTitle('Lower art (-10cm)'));
      assert.ok(metView.getByTitle('Raise art (+10cm)'));
      metView.unmount();
    } finally {
      setDomUnitPreference('auto');
      clearLastKnownUnitLocation();
      clearDetectedRegionCountry();
    }
  });

  test('5) Bottom bar shows horizontal scroll-fade edge gradients into "👀 Details" button, and every object label puts 👀 immediately left of its Share Link button', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');
    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sfParcel,
        sculptures: [
          makeSculpture('sc-pawn', 'Black Chess Pawn', 0),
          makeSculpture('sc-rook', 'Obsidian Rook', 1)
        ],
        user: null,
        userLocation: { lat: 37.81, lng: -122.475 },
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    // 5A) Bottom toggle button is labeled "Details" with the 👀 emoji
    const detailsToggle = view.getByTestId('plot-details-toggle');
    assert.equal(detailsToggle.getAttribute('aria-expanded'), 'false');
    assert.equal((detailsToggle.textContent || '').trim(), 'Details');
    assert.ok(
      detailsToggle.innerHTML.includes('1f440') || (detailsToggle.textContent || '').includes('👀'),
      'Expected 👀 icon inside bottom Details button'
    );

    // 5B) Horizontal scroll fade wrapper dynamically enables right / both / left edge gradients
    const scrollWrap = view.getByTestId('plot-selector-scroll-wrap');
    const tablist = scrollWrap.querySelector('[role="tablist"]');
    assert.ok(tablist);

    // Simulate horizontal overflow (scrollWidth 420 > clientWidth 220)
    let mockScrollLeft = 0;
    Object.defineProperty(tablist, 'clientWidth', { configurable: true, get: () => 220 });
    Object.defineProperty(tablist, 'scrollWidth', { configurable: true, get: () => 420 });
    Object.defineProperty(tablist, 'scrollLeft', {
      configurable: true,
      get: () => mockScrollLeft,
      set: (v) => {
        mockScrollLeft = v;
      }
    });

    // At far left -> right edge gradient leading into Details button ONLY
    RTL.fireEvent.scroll(tablist);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'false');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'true');
    assert.equal(scrollWrap.classList.contains('has-scroll-left'), false);
    assert.equal(scrollWrap.classList.contains('has-scroll-right'), true);

    // Mid-scroll -> BOTH left and right edge gradients visible
    mockScrollLeft = 80;
    RTL.fireEvent.scroll(tablist);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'true');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'true');
    assert.equal(scrollWrap.classList.contains('has-scroll-left'), true);
    assert.equal(scrollWrap.classList.contains('has-scroll-right'), true);

    // Scrolled all the way right -> left edge gradient ONLY
    mockScrollLeft = 200;
    RTL.fireEvent.scroll(tablist);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'true');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'false');
    assert.equal(scrollWrap.classList.contains('has-scroll-left'), true);
    assert.equal(scrollWrap.classList.contains('has-scroll-right'), false);

    // 5C) Every non-pending object label includes 👀 button IMMEDIATELY to the left of the unified Share button
    const detailsBtns = view.getAllByTestId('plot-artwork-details-btn');
    const copyBtns = view.getAllByTestId('plot-artwork-label-share-btn');
    assert.equal(detailsBtns.length, 2);
    assert.equal(copyBtns.length, 2);
    for (let i = 0; i < detailsBtns.length; i += 1) {
      assert.ok(
        detailsBtns[i].innerHTML.includes('1f440') || (detailsBtns[i].textContent || '').includes('👀'),
        'Expected 👀 icon on object details button'
      );
      assert.equal(
        detailsBtns[i].nextElementSibling,
        copyBtns[i],
        'Expected 👀 details button to sit immediately to the left of the Share Link button on each object label'
      );
    }

    // 5D) Clicking 👀 on an object label selects that object and opens the Details drawer directly to its details
    assert.equal(view.queryByTestId('plot-artwork-details'), null);
    RTL.fireEvent.click(detailsBtns[0]);
    assert.ok(view.getByTestId('plot-artwork-details'));
    assert.equal(detailsToggle.getAttribute('aria-expanded'), 'true');
  });
});
