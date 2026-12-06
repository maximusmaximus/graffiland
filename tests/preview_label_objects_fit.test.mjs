import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  buildDefaultHudReservedRects,
  placeFloatingLabelRect,
  rectsOverlap
} from '../client/src/utils/canvasLabelLayout.js';
import {
  computeFloatingLandLabelBox,
  drawFloatingLandLabel
} from '../client/src/utils/map3dLabelOverlay.js';
import { computeIsometricCameraFit } from '../client/src/utils/landPreviewHelpers.js';
import { validateAndNormalizeLandVolume } from '../shared/landVolume.mjs';

const ROOT = process.cwd();

describe('Land Preview Label Clearance, Visible Land Objects (Approved + Pending), and Fit Framing', () => {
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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-preview-label-fit-'));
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

  function makeMockCanvasCtx() {
    return {
      globalAlpha: 1,
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      shadowColor: '',
      shadowBlur: 0,
      textAlign: 'center',
      textBaseline: 'middle',
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      stroke() {},
      fill() {},
      arc() {},
      rect() {},
      roundRect() {},
      fillText() {},
      measureText(txt) {
        return { width: String(txt || '').length * 7.5 };
      }
    };
  }

  test('1) Floating land label NEVER overlaps its own land prism or top HUD (canvas + HTML)', () => {
    const ctx = makeMockCanvasCtx();
    const stageW = 320;
    const stageH = 256;
    const reservedRects = buildDefaultHudReservedRects({
      stageWidth: stageW,
      stageHeight: stageH
    });

    // Case A: Prism sits high near top HUD (exact CHESTNUT CHESS: PAWN scenario!)
    const highPrismGeom = {
      top: [
        { x: 160, y: 60 },
        { x: 196, y: 76 },
        { x: 160, y: 92 },
        { x: 124, y: 76 }
      ],
      bottom: [
        { x: 160, y: 102 },
        { x: 196, y: 118 },
        { x: 160, y: 134 },
        { x: 124, y: 118 }
      ]
    };
    const highPrismRect = { x: 124, y: 60, w: 72, h: 74 };

    const placedHigh = drawFloatingLandLabel(ctx, highPrismGeom, {
      label: 'CHESTNUT CHESS: PAWN',
      outerColor: '#ff9f1c',
      innerColor: '#fff4dd',
      liftPx: 22,
      minY: 48,
      stageWidth: stageW,
      stageHeight: stageH,
      reservedRects,
      placedRects: [],
      isPrimary: true
    });
    assert.ok(placedHigh, 'Expected primary land label to render');
    const highLabelRect = {
      x: placedHigh.x,
      y: placedHigh.y,
      w: placedHigh.width,
      h: placedHigh.height
    };
    assert.equal(
      rectsOverlap(highLabelRect, highPrismRect, 2),
      false,
      `Land label ${JSON.stringify(highLabelRect)} must NEVER block its own land prism ${JSON.stringify(highPrismRect)}`
    );
    for (const hud of reservedRects) {
      assert.equal(
        rectsOverlap(highLabelRect, hud, 0),
        false,
        `Land label ${JSON.stringify(highLabelRect)} must stay clear of HUD ${JSON.stringify(hud)}`
      );
    }
    assert.equal(placedHigh.placement, 'south', 'When top is tight against HUD, label should flip cleanly below its prism');

    // Case B: Properly framed prism in open middle-lower band -> label floats cleanly ABOVE its own land
    const centeredPrismGeom = {
      top: [
        { x: 160, y: 104 },
        { x: 198, y: 120 },
        { x: 160, y: 136 },
        { x: 122, y: 120 }
      ],
      bottom: [
        { x: 160, y: 152 },
        { x: 198, y: 168 },
        { x: 160, y: 184 },
        { x: 122, y: 168 }
      ]
    };
    const centeredPrismRect = { x: 122, y: 104, w: 76, h: 80 };
    const placedCentered = drawFloatingLandLabel(ctx, centeredPrismGeom, {
      label: 'CHESTNUT CHESS: KNIGHT',
      outerColor: '#ff9f1c',
      innerColor: '#fff4dd',
      liftPx: 22,
      minY: 48,
      stageWidth: stageW,
      stageHeight: stageH,
      reservedRects,
      placedRects: [],
      isPrimary: true
    });
    assert.ok(placedCentered);
    const centeredLabelRect = {
      x: placedCentered.x,
      y: placedCentered.y,
      w: placedCentered.width,
      h: placedCentered.height
    };
    assert.equal(rectsOverlap(centeredLabelRect, centeredPrismRect, 2), false);
    assert.equal(placedCentered.placement, 'north');
    assert.ok(centeredLabelRect.y + centeredLabelRect.h <= centeredPrismRect.y - 4);

    // Case C: HTML computeFloatingLandLabelBox ALSO flips below its own prism when top is clamped
    const htmlHigh = computeFloatingLandLabelBox(highPrismGeom, {
      viewportWidth: 360,
      viewportHeight: 280,
      minY: 52,
      bottomInsetPx: 46,
      pillHeight: 28,
      approxWidth: 190,
      objectRects: []
    });
    assert.ok(htmlHigh);
    assert.equal(htmlHigh.placement, 'south');
    assert.ok(htmlHigh.y >= highPrismRect.y + highPrismRect.h);

    // Case D: placeFloatingLabelRect respects explicit avoidRects
    const placedAvoid = placeFloatingLabelRect({
      desiredX: 90,
      desiredY: 64,
      width: 140,
      height: 24,
      stageWidth: 320,
      stageHeight: 256,
      reservedRects,
      avoidRects: [highPrismRect],
      isPrimary: true,
      topMinY: 48
    });
    assert.ok(placedAvoid);
    assert.equal(rectsOverlap(placedAvoid, highPrismRect, 2), false);
  });

  test('2) computeIsometricCameraFit with preview headroom frames compact 4m plots crisply below HUD & label', () => {
    const compactVol = validateAndNormalizeLandVolume({
      lat: 37.80023,
      lng: -122.44095,
      widthMeters: 4,
      depthMeters: 4,
      heightMeters: 4,
      rotationDeg: 0
    }).volume;

    const previewFit = computeIsometricCameraFit(compactVol, {
      viewportWidth: 320,
      viewportHeight: 256,
      viewMode: 'isometric',
      topInsetPx: 76,
      bottomInsetPx: 40,
      maxZoom: 20.8
    });
    assert.ok(previewFit);
    assert.ok(
      previewFit.padding.top >= 76,
      `Expected top padding >= 76px for HUD + floating label headroom, got ${previewFit.padding.top}`
    );
    assert.ok(
      previewFit.zoom > 19.6 && previewFit.zoom <= 20.8,
      `Expected tight crisp zoom on 4m compact plot (19.6 < z <= 20.8), got ${previewFit.zoom}`
    );
    assert.equal(previewFit.pitch, 55);
  });

  test('3) LandIsometricPreview shows approved sculptures, pending approval previews, and upgrades Fit button', async () => {
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );

    const chessVol = validateAndNormalizeLandVolume({
      lat: 37.80041,
      lng: -122.43917,
      widthMeters: 4,
      depthMeters: 4,
      heightMeters: 4,
      rotationDeg: 0
    }).volume;
    const chessParcel = {
      parcelId: 'GLAND-9Q8ZJC6E',
      customName: 'CHESTNUT CHESS: KNIGHT',
      centerLat: 37.80041,
      centerLng: -122.43917,
      volume: chessVol,
      sculptureCount: 0,
      sculptures: []
    };
    const pendingKnight = {
      id: 'pending-req-knight-1',
      parcelId: 'GLAND-9Q8ZJC6E',
      title: 'Black Chess Knight',
      isPendingPreview: true,
      pendingRequestId: 'req-knight-1',
      modelType: 'custom-3d',
      customModel: {
        format: 'glb',
        proxyUrl: '/api/signatures/requests/req-knight-1/preview-model',
        scale: 1
      },
      lat: 37.80041,
      lng: -122.43917
    };

    const selected = [];
    const view = RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: chessParcel,
        pendingSculptures: [pendingKnight],
        onSelectSculpture: (sc) => selected.push(sc.id)
      })
    );

    // Pending 3D model preview renders on the land with golden Preview badge & header counter
    assert.ok(view.getByTestId('land-preview-pending-count').textContent.includes('1 preview'));
    const previewLabel = view.getByTestId('plot-preview-label');
    assert.ok(previewLabel.textContent.includes('Black Chess Knight'));
    assert.ok(view.getByTestId('map-preview-badge'));
    RTL.fireEvent.click(previewLabel);
    assert.deepEqual(selected, ['pending-req-knight-1']);

    // Fit button uses crisp XeroIcon 🎯, stops gesture leaks, and resets Area -> Iso cleanly
    const fitBtn = view.getByTestId('land-preview-fit-btn');
    assert.ok(fitBtn.textContent.includes('Fit'));
    assert.ok(fitBtn.innerHTML.includes('1f3af') || fitBtn.textContent.includes('🎯'));

    // Switch to Area mode, then click Fit -> snaps right back to Isometric mode with visual snap feedback
    const areaBtn = view.getByRole('button', { name: /Area/i });
    RTL.fireEvent.click(areaBtn);
    assert.equal(view.getByTestId('land-mgmt-iso-preview').getAttribute('data-view-mode'), 'context');
    RTL.fireEvent.click(fitBtn);
    assert.equal(view.getByTestId('land-mgmt-iso-preview').getAttribute('data-view-mode'), 'isometric');
    assert.ok(fitBtn.classList.contains('is-just-fitted'));
  });

  test('4) LandManagementModal fetches pending approval previews and displays them inside LandIsometricPreview', async () => {
    const { default: LandManagementModal } = await loadJsxModule(
      'client/src/components/LandManagementModal.jsx'
    );

    const chessVol = validateAndNormalizeLandVolume({
      lat: 37.80023,
      lng: -122.44095,
      widthMeters: 4,
      depthMeters: 4,
      heightMeters: 4,
      rotationDeg: 0
    }).volume;

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcels: [
              {
                parcelId: 'GLAND-9Q8ZJC34',
                customName: 'CHESTNUT CHESS: PAWN',
                centerLat: 37.80023,
                centerLng: -122.44095,
                volume: chessVol,
                sculptureCount: 0,
                sculptures: [],
                settings: { requireApproval: true, frozen: false }
              }
            ]
          })
        };
      }
      if (u.includes('/api/signatures/pending')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            requests: [
              {
                id: 'req-pawn-99',
                status: 'pending',
                action: 'create_sculpture',
                parcelId: 'GLAND-9Q8ZJC34',
                payload: {
                  title: 'Black Chess Pawn',
                  parcelId: 'GLAND-9Q8ZJC34',
                  modelFormat: 'glb',
                  hasAttachedModel: true,
                  lat: 37.80023,
                  lng: -122.44095
                }
              }
            ]
          })
        };
      }
      if (u.includes('/api/passkeys')) {
        return { ok: true, status: 200, json: async () => ({ passkeys: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const view = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'google:owner-1', name: 'Owner' },
          initialParcelId: 'GLAND-9Q8ZJC34',
          singleLandOnly: true,
          isMobile: true,
          onSelectSculpture: () => {},
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('land-mgmt-iso-preview'));
        assert.ok(view.getByTestId('plot-preview-label'));
      });
      assert.ok(view.getByTestId('plot-preview-label').textContent.includes('Black Chess Pawn'));
      const badgeBtn = view.getByTestId('land-preview-pending-count');
      assert.equal(badgeBtn.tagName, 'BUTTON');
      assert.ok(badgeBtn.textContent.includes('1 preview'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('5) Tapping pending preview badge opens approve/reject directly for 1 item, picker tray for 2+, and renders read-only span when unactionable', async () => {
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );
    const { default: LandManagementModal } = await loadJsxModule(
      'client/src/components/LandManagementModal.jsx'
    );

    const chessVol = validateAndNormalizeLandVolume({
      lat: 37.80041,
      lng: -122.43917,
      widthMeters: 4,
      depthMeters: 4,
      heightMeters: 4,
      rotationDeg: 0
    }).volume;
    const chessParcel = {
      parcelId: 'GLAND-9Q8ZJC6E',
      customName: 'CHESTNUT CHESS: KNIGHT',
      centerLat: 37.80041,
      centerLng: -122.43917,
      volume: chessVol,
      sculptureCount: 0,
      sculptures: []
    };
    const pendingOne = {
      id: 'pending-preview:req-1',
      parcelId: 'GLAND-9Q8ZJC6E',
      title: 'Black Chess Knight',
      isPendingPreview: true,
      pendingRequestId: 'req-1',
      pendingRequest: { id: 'req-1', status: 'pending', action: 'create_sculpture' },
      pendingAgentName: 'ChessBot',
      modelType: 'custom-3d',
      customModel: { format: 'glb', proxyUrl: '/api/signatures/requests/req-1/preview-model', scale: 1 },
      lat: 37.80041,
      lng: -122.43917
    };
    const pendingTwo = {
      id: 'pending-preview:req-2',
      parcelId: 'GLAND-9Q8ZJC6E',
      title: 'White Chess Rook',
      isPendingPreview: true,
      pendingRequestId: 'req-2',
      pendingRequest: { id: 'req-2', status: 'pending', action: 'create_sculpture' },
      pendingAgentName: 'ChessBot',
      modelType: 'custom-3d',
      customModel: { format: 'glb', proxyUrl: '/api/signatures/requests/req-2/preview-model', scale: 1 },
      lat: 37.80041,
      lng: -122.43917
    };

    // Case A: Read-only preview without handlers renders plain non-interactive <span>
    const roView = RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: chessParcel,
        pendingSculptures: [pendingOne]
      })
    );
    assert.equal(roView.getByTestId('land-preview-pending-count').tagName, 'SPAN');
    roView.unmount();

    // Case B: Multiple pending previews open inline chooser tray, support Escape + item pick + All in Inbox
    const reviewed = [];
    let inboxOpens = 0;
    const multiView = RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: chessParcel,
        pendingSculptures: [pendingOne, pendingTwo],
        onReviewPendingPreview: (sc) => reviewed.push(sc.id),
        onOpenPendingInbox: () => {
          inboxOpens += 1;
        }
      })
    );
    const multiBtn = multiView.getByTestId('land-preview-pending-count');
    assert.equal(multiBtn.tagName, 'BUTTON');
    assert.ok(multiBtn.textContent.includes('2 previews'));
    assert.equal(multiBtn.getAttribute('aria-expanded'), 'false');

    RTL.fireEvent.click(multiBtn);
    assert.equal(multiBtn.getAttribute('aria-expanded'), 'true');
    const picker = multiView.getByTestId('land-preview-pending-picker');
    const items = multiView.getAllByTestId('land-preview-pending-item');
    assert.equal(items.length, 2);
    assert.ok(items[1].textContent.includes('White Chess Rook'));

    // Escape closes picker
    RTL.fireEvent.keyDown(picker, { key: 'Escape' });
    assert.equal(multiView.queryByTestId('land-preview-pending-picker'), null);

    // Re-open and tap second pending item
    RTL.fireEvent.click(multiBtn);
    RTL.fireEvent.click(multiView.getAllByTestId('land-preview-pending-item')[1]);
    assert.deepEqual(reviewed, ['pending-preview:req-2']);
    assert.equal(multiView.queryByTestId('land-preview-pending-picker'), null);

    // Re-open and tap All in Inbox
    RTL.fireEvent.click(multiBtn);
    RTL.fireEvent.click(multiView.getByTestId('land-preview-pending-inbox-btn'));
    assert.equal(inboxOpens, 1);
    assert.equal(multiView.queryByTestId('land-preview-pending-picker'), null);
    multiView.unmount();

    // Case C: Single pending preview in LandManagementModal closes modal & opens Approve/Reject modal directly,
    // and multi-land dropdown displays the parcel's pending count pill
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcels: [
              {
                ...chessParcel,
                settings: { requireApproval: true, frozen: false }
              },
              {
                parcelId: 'GLAND-9Q8ZJC34',
                customName: 'CHESTNUT CHESS: PAWN',
                centerLat: 37.80023,
                centerLng: -122.44095,
                volume: chessVol,
                sculptureCount: 0,
                sculptures: [],
                settings: { requireApproval: false, frozen: false }
              }
            ]
          })
        };
      }
      if (u.includes('/api/signatures/pending')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            requests: [
              {
                id: 'req-knight-77',
                status: 'pending',
                action: 'create_sculpture',
                parcelId: 'GLAND-9Q8ZJC6E',
                agentName: 'ChessBot',
                payload: {
                  title: 'Black Chess Knight',
                  parcelId: 'GLAND-9Q8ZJC6E',
                  modelFormat: 'glb',
                  hasAttachedModel: true,
                  lat: 37.80041,
                  lng: -122.43917
                }
              }
            ]
          })
        };
      }
      if (u.includes('/api/passkeys')) {
        return { ok: true, status: 200, json: async () => ({ passkeys: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const openedSculptures = [];
      let modalClosed = 0;
      const modalView = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'google:owner-1', name: 'Owner' },
          initialParcelId: 'GLAND-9Q8ZJC6E',
          singleLandOnly: false,
          isMobile: true,
          onSelectSculpture: (sc) => openedSculptures.push(sc),
          onClose: () => {
            modalClosed += 1;
          }
        })
      );

      await RTL.waitFor(() => {
        assert.ok(modalView.getByTestId('land-preview-pending-count'));
      });

      // Open land selector dropdown and confirm pending pill shows on KNIGHT row
      const unfoldBtn = modalView.getByTestId('land-mgmt-lands-unfold-btn');
      RTL.fireEvent.click(unfoldBtn);
      const pendingPills = modalView.getAllByTestId('land-mgmt-land-row-pending');
      assert.equal(pendingPills.length, 1);
      assert.ok(pendingPills[0].textContent.includes('1'));

      // Tap ⏳ 1 preview badge -> closes Manage Land & opens SculptureModal approve/reject preview directly
      RTL.fireEvent.click(modalView.getByTestId('land-preview-pending-count'));
      assert.equal(modalClosed, 1);
      assert.equal(openedSculptures.length, 1);
      assert.equal(openedSculptures[0].isPendingPreview, true);
      assert.equal(openedSculptures[0].pendingRequestId, 'req-knight-77');
      assert.equal(openedSculptures[0].pendingRequest?.id, 'req-knight-77');
      assert.equal(openedSculptures[0].title, 'Black Chess Knight');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
