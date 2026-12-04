import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  isTruncatedPngDataUrl,
  projectVoxelsToIsoCubes,
  resolveDirectPreviewUrl
} from '../client/src/utils/sculptureThumbnailRenderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dom;
let React;
let RTL;
let outTmpDir;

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
    plugins: [
      {
        name: 'stub-assets-for-jsdom',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, () => ({
            path: 'stub.css',
            namespace: 'stub-css'
          }));
          build.onResolve({ filter: /\?url$/ }, () => ({
            path: 'stub-url',
            namespace: 'stub-url'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
            contents: '',
            loader: 'js'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ],
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

function makeDenseVoxels(count = 2297) {
  const voxels = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % 24;
    const row = Math.floor(i / 24) % 24;
    const depth = Math.floor(i / 576);
    voxels.push({
      x: col * 0.05 + (i % 3) * 0.001,
      y: 0.6 + row * 0.05,
      z: depth * 0.05,
      color: i % 2 === 0 ? '#18b848' : '#d81b60'
    });
  }
  return voxels;
}

describe('Thumbnail Framing, Truncated PNG Guard, No blk Badge & Desktop Column Land Dimensions Removal', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.thumb-framing-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 0,
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      }
    });
    Object.defineProperty(dom.window, 'innerWidth', {
      value: 1280,
      writable: true,
      configurable: true
    });
    Object.defineProperty(dom.window, 'innerHeight', {
      value: 800,
      writable: true,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    RTL?.cleanup();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Truncated PNG guard, dense 2297-voxel isometric centering, and square CSS framing rules', () => {
    const truncatedPng = `data:image/png;base64,${'A'.repeat(449978)}`;
    const validLargePng = `data:image/png;base64,${'A'.repeat(70000)}AAAAAElFTkSuQmCC`;
    const tinyStubPng = 'data:image/png;base64,iVBORw0KGgo=';

    assert.equal(isTruncatedPngDataUrl(truncatedPng), true);
    assert.equal(isTruncatedPngDataUrl(validLargePng), false);
    assert.equal(isTruncatedPngDataUrl(tinyStubPng), false);

    assert.equal(resolveDirectPreviewUrl({ previewDataUrl: truncatedPng }), '');
    assert.equal(resolveDirectPreviewUrl({ previewDataUrl: validLargePng }), validLargePng);
    assert.equal(resolveDirectPreviewUrl({ previewDataUrl: tinyStubPng }), tinyStubPng);
    assert.ok(
      resolveDirectPreviewUrl({ previewDataUrl: '/api/media/thumb-1.png' }).endsWith(
        '/api/media/thumb-1.png'
      )
    );

    const cubes = projectVoxelsToIsoCubes(makeDenseVoxels(2297), {
      width: 120,
      height: 120,
      maxCubes: 160
    });
    assert.ok(cubes.length >= 60, 'Expected dense voxel sculpture to project visible cubes');

    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of cubes) {
      for (const poly of [c.top, c.left, c.right]) {
        for (const pair of poly.split(' ')) {
          const [, yStr] = pair.split(',');
          const y = Number(yStr);
          if (Number.isFinite(y)) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
    assert.ok(minY >= 6 && minY <= 38, `Expected balanced top margin (got minY=${minY})`);
    assert.ok(maxY >= 82 && maxY <= 116, `Expected balanced bottom margin (got maxY=${maxY})`);

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /\.gallery-thumb-img,\s*\.gallery-thumb-svg\s*\{[^}]*object-fit:\s*contain;[^}]*object-position:\s*center;/s,
      'Thumbnail images must use object-fit: contain + object-position: center so artwork is never cropped'
    );
    assert.match(
      css,
      /\.desktop-closest-land-preview-thumb\s*\{[^}]*width:\s*76px;[^}]*height:\s*76px;/s,
      'Closest land preview thumbnail container must be square (76x76)'
    );
    assert.match(
      css,
      /\.desktop-closest-land-preview-thumb\s+\.gallery-thumb-frame\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;/s,
      'Closest land preview must size .gallery-thumb-frame to 100% height so no dead strip remains at bottom'
    );
    assert.equal(
      css.includes('.sculpture-thumb-wrap'),
      false,
      'Dead .sculpture-thumb-wrap selector must be replaced with .gallery-thumb-frame'
    );
  });

  test('2. SculptureThumbnail never shows "blk" voxel badge, rejects truncated PNGs, and falls back on image error', async () => {
    const { default: SculptureThumbnail } = await loadJsxModule(
      'client/src/components/SculptureThumbnail.jsx'
    );
    const truncatedPng = `data:image/png;base64,${'B'.repeat(449978)}`;
    const voxels = makeDenseVoxels(2297);

    const view = RTL.render(
      React.createElement(SculptureThumbnail, {
        sculpture: {
          id: 'sc-hands',
          title: 'HANDS🙌',
          modelType: 'voxel',
          voxelCount: 2297,
          voxels,
          previewDataUrl: truncatedPng
        },
        variant: 'square',
        allowWebgl: false
      })
    );

    const frame = view.getByTestId('gallery-sculpture-thumb');
    assert.equal(frame.getAttribute('data-thumb-variant'), 'square');
    assert.equal(
      frame.getAttribute('data-thumb-kind'),
      'voxel-iso',
      'Truncated server-capped PNG must be rejected so centered isometric voxel art renders instead'
    );
    assert.equal(
      frame.querySelector('.gallery-thumb-badge'),
      null,
      'Voxel sculptures must NOT show a "2297 blk" badge overlaid on the image'
    );
    assert.equal(/\bblk\b/i.test(frame.textContent || ''), false);

    // Valid image that fails to load at runtime should fall back cleanly to isometric voxel SVG
    view.rerender(
      React.createElement(SculptureThumbnail, {
        sculpture: {
          id: 'sc-hands-broken-url',
          title: 'HANDS🙌',
          modelType: 'voxel',
          voxelCount: 2297,
          voxels,
          previewDataUrl: 'https://cdn.example.invalid/missing.png'
        },
        variant: 'square',
        allowWebgl: false
      })
    );

    const img = frame.querySelector('img.gallery-thumb-img');
    assert.ok(img, 'Expected valid external URL to render <img> initially');
    RTL.fireEvent.error(img);
    assert.equal(
      frame.getAttribute('data-thumb-kind'),
      'voxel-iso',
      'Broken thumbnail image must fall back to visible isometric voxel SVG'
    );
    assert.equal(frame.querySelector('.gallery-thumb-badge'), null);
  });

  test('3. DesktopHub Closest Land Art card uses square badge-free thumb and Land preview column omits feet dimensions', async () => {
    const truncatedPng = `data:image/png;base64,${'C'.repeat(449978)}`;
    const handsVoxels = makeDenseVoxels(2297);
    const parcels = [
      {
        parcelId: 'GLAND-HANDS1',
        customName: 'HANDS🙌 Land',
        centerLat: 39.7285,
        centerLng: -121.8375,
        lat: 39.7285,
        lng: -121.8375,
        widthMeters: 2.93,
        depthMeters: 2.04,
        heightMeters: 2.23,
        volume: {
          centerLat: 39.7285,
          centerLng: -121.8375,
          widthMeters: 2.93,
          depthMeters: 2.04,
          heightMeters: 2.23
        },
        permanenceState: 'permanent',
        ownerAddress: '0x1111111111111111111111111111111111111111'
      },
      {
        parcelId: 'GLAND-TWIN2',
        customName: 'Twin Palms',
        centerLat: 39.7295,
        centerLng: -121.8385,
        lat: 39.7295,
        lng: -121.8385,
        widthMeters: 12,
        depthMeters: 10,
        heightMeters: 8,
        volume: {
          centerLat: 39.7295,
          centerLng: -121.8385,
          widthMeters: 12,
          depthMeters: 10,
          heightMeters: 8
        },
        permanenceState: 'permanent',
        ownerAddress: '0x2222222222222222222222222222222222222222'
      }
    ];
    const sculptures = [
      {
        id: 'sc-hands-1',
        title: 'HANDS🙌',
        parcelId: 'GLAND-HANDS1',
        parcelName: 'HANDS🙌 Land',
        lat: 39.7285,
        lng: -121.8375,
        modelType: 'voxel',
        voxelCount: 2297,
        voxels: handsVoxels,
        previewDataUrl: truncatedPng,
        polScore: 94,
        creatorName: 'artist1',
        createdAt: '2026-12-01T00:00:00Z'
      }
    ];

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/sculptures')) {
        return { ok: true, status: 200, json: async () => ({ sculptures }) };
      }
      if (u.includes('/api/parcels')) {
        return { ok: true, status: 200, json: async () => ({ parcels }) };
      }
      if (u.includes('/api/my-lands')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ parcelCount: 1, parcels: [parcels[0]], mintStatus: null })
        };
      }
      if (u.includes('/api/snapshots/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ snapshotStatus: { eligible: true, readySnapshotCount: 0 } })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      dom.window.localStorage.setItem('sprayland_unit_system', 'imperial');
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: { policy: {} },
          user: {
            id: 'u-1',
            username: 'artist1',
            walletAddress: '0x1111111111111111111111111111111111111111'
          },
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('desktop-closest-land-preview'));
        assert.ok(view.getAllByTestId('desktop-land-item').length >= 2);
      });

      const closestCard = view.getByTestId('desktop-closest-land-preview');
      const closestThumb = closestCard.querySelector('[data-testid="gallery-sculpture-thumb"]');
      assert.ok(closestThumb, 'Closest Land Art card must render SculptureThumbnail');
      assert.equal(
        closestThumb.getAttribute('data-thumb-variant'),
        'square',
        'Closest Land Art card thumbnail must use square variant'
      );
      assert.equal(
        closestThumb.getAttribute('data-thumb-kind'),
        'voxel-iso',
        'Closest Land Art card must render visible isometric voxel art when legacy PNG is truncated'
      );
      assert.equal(
        closestThumb.querySelector('.gallery-thumb-badge'),
        null,
        'Closest Land Art card thumbnail must have no badge overlay'
      );
      assert.equal(
        /\bblk\b/i.test(closestCard.textContent || ''),
        false,
        'Closest Land Art card must not contain "blk"'
      );

      const landItems = view.getAllByTestId('desktop-land-item');
      for (const item of landItems) {
        const meta = item.querySelector('.desktop-land-item-meta');
        assert.ok(meta, 'Each desktop column land preview card must keep its meta row');
        const metaText = meta.textContent || '';
        assert.equal(
          /\d+(?:\.\d+)?×\d+(?:\.\d+)?×\d+(?:\.\d+)?\s*(?:ft|m)\b/i.test(metaText),
          false,
          `Desktop column land preview card must NOT display dimensions in feet/meters (got: ${metaText})`
        );
        assert.match(metaText, /\d+\s+sculptures?/i, 'Land sculpture count badge must remain intact');
      }
    } finally {
      globalThis.fetch = origFetch;
      dom.window.localStorage.removeItem('sprayland_unit_system');
    }
  });
});
