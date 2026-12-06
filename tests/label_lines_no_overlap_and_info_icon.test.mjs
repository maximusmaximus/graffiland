import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { validateAndNormalizeLandVolume } from '../shared/landVolume.mjs';
import {
  buildProjectedLandBox,
  computeSideArtworkCallouts,
  drawArtworkCalloutLeader,
  drawFloatingCenterArrow,
  drawFloatingLandLabelArrow,
  drawFloatingLandLabelPill,
  planFloatingLandLabel,
  routeLeaderPolyline,
  segmentIntersectsRect
} from '../client/src/utils/map3dLabelOverlay.js';
import { computeViewerArtworkCallouts } from '../client/src/utils/viewerArtworkCallouts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeRecordingCanvasCtx() {
  const ops = [];
  return {
    ops,
    canvas: { width: 360, height: 256, clientWidth: 360, clientHeight: 256 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      ops.push({ type: 'save' });
    },
    restore() {
      ops.push({ type: 'restore' });
    },
    beginPath() {
      ops.push({ type: 'beginPath' });
    },
    closePath() {},
    moveTo(x, y) {
      ops.push({ type: 'moveTo', x, y });
    },
    lineTo(x, y) {
      ops.push({ type: 'lineTo', x, y });
    },
    rect(x, y, w, h) {
      ops.push({ type: 'rect', x, y, w, h });
    },
    roundRect(x, y, w, h, r) {
      ops.push({ type: 'roundRect', x, y, w, h, r });
    },
    arc(x, y, r) {
      ops.push({ type: 'arc', x, y, r });
    },
    clip(rule) {
      ops.push({ type: 'clip', rule });
    },
    stroke() {
      ops.push({ type: 'stroke', strokeStyle: this.strokeStyle });
    },
    fill() {
      ops.push({ type: 'fill', fillStyle: this.fillStyle });
    },
    fillText(text, x, y) {
      ops.push({ type: 'fillText', text, x, y });
    },
    setLineDash() {},
    measureText(text) {
      return { width: String(text || '').length * 7.6 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    }
  };
}

function polylineIntersectsRect(pts, rect, pad = 1) {
  if (!Array.isArray(pts) || pts.length < 2) return false;
  for (let i = 1; i < pts.length; i += 1) {
    if (segmentIntersectsRect(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, rect, pad)) {
      return true;
    }
  }
  return false;
}

describe('Leader Lines Never Overlap Labels & Land Management Header Info Icon', () => {
  let dom;
  let RTL;
  const tempFiles = [];

  async function loadJsxModule(relPath) {
    const absPath = path.join(repoRoot, relPath);
    const outFile = path.join(
      repoRoot,
      '.tmp-test-bundle-' +
        relPath.replace(/[^a-zA-Z0-9]/g, '_') +
        '-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2) +
        '.mjs'
    );
    await esbuild.build({
      entryPoints: [absPath],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'text' },
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'three'],
      define: { 'process.env.NODE_ENV': '"test"' },
      logLevel: 'silent'
    });
    tempFiles.push(outFile);
    return import(pathToFileURL(outFile).href);
  }

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/?parcel=GLAND-9R16561P'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    for (const f of tempFiles) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
    dom?.window?.close();
  });

  test('1) routeLeaderPolyline keeps clean paths untouched and routes blocked lines around land & sibling label pills', () => {
    const landLabelRect = { x: 112, y: 86, w: 118, h: 25 };
    const siblingPillRect = { x: 182, y: 126, w: 124, h: 26 };

    // Unblocked direct elbow stays untouched
    const clearBase = [
      { x: 108, y: 140 },
      { x: 118, y: 140 },
      { x: 158, y: 138 }
    ];
    const clearRouted = routeLeaderPolyline(clearBase, [landLabelRect], {
      pad: 3,
      clearance: 6,
      viewportWidth: 340,
      viewportHeight: 256
    });
    assert.equal(clearRouted.length, 3);
    assert.equal(polylineIntersectsRect(clearRouted, landLabelRect, 2), false);

    // Blocked line climbing straight through [ Twin Palms ] routes strictly outside it
    const blockedBase = [
      { x: 108, y: 148 },
      { x: 118, y: 148 },
      { x: 170, y: 74 }
    ];
    assert.equal(polylineIntersectsRect(blockedBase, landLabelRect, 2), true);
    const bypassed = routeLeaderPolyline(blockedBase, [landLabelRect, siblingPillRect], {
      pad: 3,
      clearance: 6,
      viewportWidth: 340,
      viewportHeight: 256
    });
    assert.equal(
      polylineIntersectsRect(bypassed, landLabelRect, 1),
      false,
      `Routed polyline ${JSON.stringify(bypassed)} must NOT cross land label ${JSON.stringify(landLabelRect)}`
    );
    assert.equal(
      polylineIntersectsRect(bypassed, siblingPillRect, 1),
      false,
      `Routed polyline ${JSON.stringify(bypassed)} must NOT cross sibling label ${JSON.stringify(siblingPillRect)}`
    );
  });

  test('2) computeSideArtworkCallouts routes every leader polyline clear of floating land label and sibling callout pills', () => {
    const vol = validateAndNormalizeLandVolume({
      lat: 39.73886,
      lng: -121.84792,
      widthMeters: 2.9,
      depthMeters: 2.0,
      heightMeters: 2.2,
      rotationDeg: 0
    }).volume;
    const landLabelRect = { x: 118, y: 112, w: 104, h: 25 };
    const neighborRect = { x: 18, y: 174, w: 120, h: 24 };
    const sculptures = [
      { id: 'sc-1', title: 'L shape', lat: 39.73886, lng: -121.84792 },
      { id: 'sc-2', title: 'Drawings fun', lat: 39.73886, lng: -121.84792 },
      { id: 'sc-3', title: 'First Plant', lat: 39.73886, lng: -121.84792 }
    ];
    const targetPts = [
      { x: 162, y: 92 },
      { x: 174, y: 95 },
      { x: 184, y: 98 }
    ];
    const landBox = buildProjectedLandBox([
      { x: 146, y: 88 },
      { x: 196, y: 88 },
      { x: 196, y: 146 },
      { x: 146, y: 146 }
    ]);

    const callouts = computeSideArtworkCallouts({
      sculptures,
      volume: vol,
      landBox,
      dockOutsideBox: true,
      viewportWidth: 340,
      viewportHeight: 256,
      topInsetPx: 46,
      bottomInsetPx: 40,
      marginPx: 8,
      gapPx: 6,
      avoidRects: [landLabelRect, neighborRect],
      projectScreenPt: (_lng, _lat, _alt, _sc, idx) => targetPts[idx]
    });

    assert.equal(callouts.length, 3);
    for (let i = 0; i < callouts.length; i += 1) {
      const c = callouts[i];
      assert.ok(Array.isArray(c.leaderPoints) && c.leaderPoints.length >= 2);
      assert.equal(
        polylineIntersectsRect(c.leaderPoints, landLabelRect, 1),
        false,
        `Callout "${c.title}" leader ${JSON.stringify(c.leaderPoints)} overlapped land label`
      );
      assert.equal(
        polylineIntersectsRect(c.leaderPoints, neighborRect, 1),
        false,
        `Callout "${c.title}" leader ${JSON.stringify(c.leaderPoints)} overlapped neighbor tag`
      );
      for (let j = 0; j < callouts.length; j += 1) {
        if (j === i) continue;
        const peer = callouts[j];
        const peerRect = { x: peer.x, y: peer.y, w: peer.width, h: peer.height };
        assert.equal(
          polylineIntersectsRect(c.leaderPoints, peerRect, 1),
          false,
          `Callout "${c.title}" leader overlapped sibling "${peer.title}"`
        );
      }
    }
  });

  test('3) Canvas leader drawers apply evenodd cutout clip & deferred pill paints strictly after all leaders', () => {
    const ctx = makeRecordingCanvasCtx();
    const geom = {
      top: [
        { x: 170, y: 112 },
        { x: 202, y: 124 },
        { x: 170, y: 136 },
        { x: 138, y: 124 }
      ],
      bottom: [
        { x: 170, y: 152 },
        { x: 202, y: 164 },
        { x: 170, y: 176 },
        { x: 138, y: 164 }
      ]
    };
    const placedRects = [];
    const planned = planFloatingLandLabel(ctx, geom, {
      label: 'Twin Palms',
      outerColor: '#ff1f8f',
      innerColor: '#ffe8f4',
      stageWidth: 340,
      stageHeight: 256,
      placedRects,
      isPrimary: true
    });
    assert.ok(planned);
    // Nothing painted during planning
    assert.equal(ctx.ops.some((op) => op.type === 'fillText' || op.type === 'stroke'), false);

    drawFloatingLandLabelArrow(ctx, planned, {
      excludeRects: [{ x: 20, y: 130, w: 96, h: 26 }]
    });
    drawArtworkCalloutLeader(ctx, {
      fromX: 116,
      fromY: 143,
      elbowX: 126,
      elbowY: 143,
      targetX: 170,
      targetY: 124,
      excludeRects: [planned.rect],
      viewportWidth: 340,
      viewportHeight: 256
    });
    drawFloatingLandLabelPill(ctx, planned);

    const clipOps = ctx.ops.filter((op) => op.type === 'clip' && op.rule === 'evenodd');
    assert.ok(clipOps.length >= 2, 'Both floating arrow and artwork callout leader should apply evenodd cutout clip');

    const lastLeaderStrokeIdx = ctx.ops.findLastIndex(
      (op) => op.type === 'stroke' && op.strokeStyle === '#00f5d4'
    );
    const landLabelTextIdx = ctx.ops.findIndex(
      (op) => op.type === 'fillText' && op.text === 'Twin Palms'
    );
    assert.ok(lastLeaderStrokeIdx >= 0 && landLabelTextIdx > lastLeaderStrokeIdx);

    // Direct drawFloatingCenterArrow also supports evenodd clip
    const ctx2 = makeRecordingCanvasCtx();
    drawFloatingCenterArrow(ctx2, {
      fromX: 170,
      fromY: 90,
      toX: 170,
      toY: 180,
      excludeRects: [{ x: 120, y: 120, w: 100, h: 24 }],
      viewportWidth: 340,
      viewportHeight: 256
    });
    assert.ok(ctx2.ops.some((op) => op.type === 'clip' && op.rule === 'evenodd'));

    // computeViewerArtworkCallouts also routes sibling leader lines clear of other pills
    const viewerCallouts = computeViewerArtworkCallouts({
      viewportWidth: 360,
      viewportHeight: 280,
      items: [
        { id: 'v1', title: 'Top Art', isPrimary: true, targetX: 180, targetY: 120 },
        { id: 'v2', title: 'Side Art', isPrimary: false, targetX: 182, targetY: 128 },
        { id: 'v3', title: 'Lower Art', isPrimary: false, targetX: 176, targetY: 134 }
      ]
    });
    for (let i = 0; i < viewerCallouts.length; i += 1) {
      const vc = viewerCallouts[i];
      if (!Array.isArray(vc.leaderPoints)) continue;
      for (let j = 0; j < viewerCallouts.length; j += 1) {
        if (j === i) continue;
        const peer = viewerCallouts[j];
        assert.equal(
          polylineIntersectsRect(
            vc.leaderPoints,
            { x: peer.pillX, y: peer.pillY, w: peer.pillW, h: peer.pillH },
            1
          ),
          false,
          `Viewer callout "${vc.title}" leader crossed sibling "${peer.title}"`
        );
      }
    }
  });

  test('4) SVG fallback in LandIsometricPreview masks leaders and paints artwork leaders strictly before land label text', async () => {
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );
    const vol = validateAndNormalizeLandVolume({
      lat: 39.73886,
      lng: -121.84792,
      widthMeters: 2.9,
      depthMeters: 2.0,
      heightMeters: 2.2,
      rotationDeg: 0
    }).volume;
    const view = RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: {
          parcelId: 'GLAND-9R16561P',
          customName: 'Twin Palms',
          centerLat: 39.73886,
          centerLng: -121.84792,
          volume: vol,
          sculptureCount: 2,
          sculptures: [
            { id: 's1', title: 'L shape', lat: 39.73886, lng: -121.84792 },
            { id: 's2', title: 'Drawings fun', lat: 39.73886, lng: -121.84792 }
          ]
        }
      })
    );
    const svg = view.getByTestId('land-preview-svg-fallback').querySelector('svg');
    assert.ok(svg);
    const mask = svg.querySelector('mask');
    assert.ok(mask, 'SVG fallback should define a cutout mask around label rectangles');
    const leaderGroup = view.getAllByTestId('plot-artwork-leader-line')[0];
    assert.ok(leaderGroup.getAttribute('mask')?.includes('url(#'));
    const textEl = svg.querySelector('text');
    assert.ok(textEl);
    // DOCUMENT_POSITION_FOLLOWING (4): land label <text> comes AFTER artwork leader <g>
    assert.ok(
      (leaderGroup.compareDocumentPosition(textEl) & globalThis.Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      'Artwork leader lines must be drawn before land label text in SVG fallback'
    );
  });

  test('5) LandManagementModal anchors the "i" InfoTip inline to the right of Management / Permissions without wrapping beneath', async () => {
    const { default: LandManagementModal } = await loadJsxModule(
      'client/src/components/LandManagementModal.jsx'
    );
    const cssText = fs.readFileSync(path.join(repoRoot, 'client/src/styles.css'), 'utf8');
    assert.match(
      cssText,
      /\.land-mgmt-title-tail\s*\{[\s\S]*display:\s*inline-flex;[\s\S]*align-items:\s*center;[\s\S]*white-space:\s*nowrap;/,
      '.land-mgmt-title-tail must lock the final title word and "i" icon side-by-side'
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) {
        return { ok: true, status: 200, json: async () => ({ parcels: [] }) };
      }
      if (u.includes('/api/signatures/pending')) {
        return { ok: true, status: 200, json: async () => ({ requests: [] }) };
      }
      if (u.includes('/api/passkeys')) {
        return { ok: true, status: 200, json: async () => ({ passkeys: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      // Multi-land header: "Land Management (i)"
      const multiView = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'google:u1', name: 'Owner' },
          singleLandOnly: false,
          isMobile: true,
          onClose: () => {}
        })
      );
      const tailMulti = multiView.getByTestId('land-mgmt-title-tail');
      const wordSpanMulti = tailMulti.querySelector('span');
      const infoBtnMulti = tailMulti.querySelector('button.info-tip-btn');
      assert.equal(wordSpanMulti?.textContent, 'Management');
      assert.ok(infoBtnMulti, 'InfoTip "i" button must live inside land-mgmt-title-tail');
      assert.ok(
        (wordSpanMulti.compareDocumentPosition(infoBtnMulti) &
          globalThis.Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        'InfoTip "i" must sit immediately to the right of "Management"'
      );
      // Clicking "i" still unfolds inline cleanly
      RTL.fireEvent.click(infoBtnMulti);
      assert.ok(tailMulti.querySelector('.info-tip-unfold'));
      multiView.unmount();

      // Single-land header: "Manage Land and Permissions (i)"
      const singleView = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'google:u1', name: 'Owner' },
          singleLandOnly: true,
          isMobile: true,
          onClose: () => {}
        })
      );
      const tailSingle = singleView.getByTestId('land-mgmt-title-tail');
      assert.equal(tailSingle.querySelector('span')?.textContent, 'Permissions');
      assert.ok(tailSingle.querySelector('button.info-tip-btn'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
