import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  DEFAULT_MODEL_SPLIT_RATIO,
  MAX_MODEL_SPLIT_RATIO,
  MIN_MODEL_SPLIT_RATIO,
  MODEL_SPLIT_STORAGE_KEY,
  clampModelSplitRatio,
  computeModelSplitFromPointerY,
  loadSavedModelSplitRatio,
  saveModelSplitRatio
} from '../client/src/utils/stageSplitRatio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dom;
let React;
let RTL;
let cleanup;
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

describe('SculptureModal MODEL / LAND adjustable split bar & 1/3-larger MODEL default', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-stage-split-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type !== '2d') return null;
      return new Proxy(
        {
          measureText: (txt) => ({ width: String(txt || '').length * 7 }),
          createLinearGradient: () => ({ addColorStop: () => {} }),
          createRadialGradient: () => ({ addColorStop: () => {} }),
          getImageData: () => ({ data: new Uint8ClampedArray(4) }),
          createImageData: () => ({ data: new Uint8ClampedArray(4) })
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
          }
        }
      );
    };

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('stageSplitRatio defaults to 58% top MODEL (>1/3 larger than 42% bottom LAND) and clamps & persists cleanly', () => {
    globalThis.localStorage.removeItem(MODEL_SPLIT_STORAGE_KEY);
    assert.equal(DEFAULT_MODEL_SPLIT_RATIO, 0.58);
    assert.ok(
      DEFAULT_MODEL_SPLIT_RATIO / (1 - DEFAULT_MODEL_SPLIT_RATIO) > 4 / 3,
      'Top MODEL share must be at least 1/3rd larger than bottom LAND share'
    );
    assert.equal(loadSavedModelSplitRatio(), 0.58);

    assert.equal(clampModelSplitRatio(0.05), MIN_MODEL_SPLIT_RATIO);
    assert.equal(clampModelSplitRatio(0.99), MAX_MODEL_SPLIT_RATIO);
    assert.equal(clampModelSplitRatio('not-a-number'), DEFAULT_MODEL_SPLIT_RATIO);

    assert.equal(
      computeModelSplitFromPointerY({ clientY: 420, containerTop: 100, containerHeight: 500 }),
      0.64
    );

    saveModelSplitRatio(0.71);
    assert.equal(loadSavedModelSplitRatio(), 0.71);
    globalThis.localStorage.removeItem(MODEL_SPLIT_STORAGE_KEY);
  });

  test('SculptureModal renders adjustable middle divider between MODEL and LAND supporting drag, keyboard & double-click reset', async () => {
    globalThis.localStorage.removeItem(MODEL_SPLIT_STORAGE_KEY);
    globalThis.fetch = async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const { default: SculptureModal } = await loadJsxModule(
      'client/src/components/SculptureModal.jsx'
    );

    const largeSculpture = {
      id: 'sc-large-1',
      title: 'Mushroom Garden',
      parcelId: 'GLAND-9Q8ZJF6X',
      parcelName: '1ST STREET PARTY',
      lat: 39.7285,
      lng: -121.8375,
      modelType: 'custom-3d',
      customModel: { format: 'glb', scale: 1, baseDimensions: { width: 12, height: 6, depth: 12 } },
      baseDimensions: { width: 12, height: 6, depth: 12 },
      voxels: [],
      voxelCount: 0,
      ownerSub: 'u-1',
      creatorName: 'owner'
    };

    const parcel = {
      parcelId: 'GLAND-9Q8ZJF6X',
      customName: '1ST STREET PARTY',
      centerLat: 39.7285,
      centerLng: -121.8375,
      volume: {
        parcelId: 'GLAND-9Q8ZJF6X',
        centerLat: 39.7285,
        centerLng: -121.8375,
        widthMeters: 20,
        depthMeters: 20,
        heightMeters: 18,
        ring: [
          [-121.8376, 39.7284],
          [-121.8374, 39.7284],
          [-121.8374, 39.7286],
          [-121.8376, 39.7286],
          [-121.8376, 39.7284]
        ]
      }
    };

    const { container, getByTestId } = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: largeSculpture,
        user: { id: 'u-1', username: 'owner' },
        allParcels: [parcel],
        allSculptures: [largeSculpture],
        onClose: () => {}
      })
    );

    const stageShell = container.querySelector('.preview-stage-shell.has-large-art-3d-map');
    assert.ok(stageShell, 'Joined MODEL + LAND preview-stage-shell must render');
    assert.equal(stageShell.getAttribute('data-model-split-pct'), '58');
    assert.equal(stageShell.style.getPropertyValue('--model-split-top-weight'), '58');
    assert.equal(stageShell.style.getPropertyValue('--model-split-bottom-weight'), '42');

    const splitBar = getByTestId('sculpture-stage-split-bar');
    assert.equal(splitBar.getAttribute('role'), 'separator');
    assert.equal(splitBar.getAttribute('aria-valuenow'), '58');

    // Mock container height for drag geometry
    stageShell.getBoundingClientRect = () => ({
      top: 100,
      bottom: 700,
      left: 0,
      right: 900,
      width: 900,
      height: 600
    });

    // Drag divider down to 70% (clientY = 100 + 420 = 520)
    RTL.fireEvent.pointerDown(splitBar, { button: 0, clientY: 448 });
    assert.ok(stageShell.className.includes('is-resizing-split'));
    RTL.fireEvent.mouseMove(globalThis.window, { clientY: 520 });
    assert.equal(stageShell.getAttribute('data-model-split-pct'), '70');
    assert.equal(splitBar.getAttribute('aria-valuenow'), '70');
    RTL.fireEvent.mouseUp(globalThis.window);
    assert.ok(!stageShell.className.includes('is-resizing-split'));
    assert.equal(loadSavedModelSplitRatio(), 0.7);

    // Keyboard ArrowUp shrinks top by 4% (70 -> 66)
    RTL.fireEvent.keyDown(splitBar, { key: 'ArrowUp' });
    assert.equal(stageShell.getAttribute('data-model-split-pct'), '66');

    // Double-click resets back to default 58%
    RTL.fireEvent.doubleClick(splitBar);
    assert.equal(stageShell.getAttribute('data-model-split-pct'), '58');
    assert.equal(loadSavedModelSplitRatio(), 0.58);
    cleanup();
  });

  test('CSS enforces symmetric 0% flex-basis split weights so MODEL is cleanly larger than LAND', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /\.preview-stage-shell\.has-large-art-3d-map\s+\.sculpture-viewer-wrap[\s\S]*?flex:\s*var\(--model-split-top-weight,\s*58\)\s+1\s+0%/
    );
    assert.match(
      css,
      /\.sculpture-large-art-3d-map-wrap\s*\{[\s\S]*?flex:\s*var\(--model-split-bottom-weight,\s*42\)\s+1\s+0%/
    );
    assert.match(css, /\.sculpture-stage-split-bar\s*\{[\s\S]*?cursor:\s*row-resize;/);
  });
});
