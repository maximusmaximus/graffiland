import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const ROOT = process.cwd();

describe('SculptureViewer3D editing box: buttons stay strictly above single-line horizontally scrollable ghost items bar', () => {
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
    globalThis.WheelEvent = dom.window.WheelEvent || dom.window.MouseEvent;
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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-viewer-ghost-dock-'));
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

  async function loadViewer() {
    const absIn = path.resolve(ROOT, 'client/src/components/SculptureViewer3D.jsx');
    const outFile = path.join(
      jsxTmpDir,
      `SculptureViewer3D-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-assets',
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
    return (await import(`file://${outFile.replace(/\\/g, '/')}`)).default;
  }

  const sampleSiblings = [
    { id: 'sib-1', title: 'SEBUH — Sky-High 3D Portal', canEdit: true, w: 1, h: 1, d: 1, dx: 2, dy: 0, dz: 0 },
    { id: 'sib-2', title: 'Food Produce Banana (M01)', canEdit: true, w: 1, h: 1, d: 1, dx: -2, dy: 0, dz: 0 },
    { id: 'sib-3', title: 'Fire Hydrant', canEdit: true, w: 1, h: 1, d: 1, dx: 0, dy: 0, dz: 2 },
    { id: 'sib-4', title: 'Steamboat Snarl', canEdit: false, w: 1, h: 1, d: 1, dx: 0, dy: 0, dz: -2 }
  ];

  test('1. Mobile editing box places Undo/Redo/Save row strictly before the single-line ghost bar and stops gesture leak', async () => {
    const SculptureViewer3D = await loadViewer();
    let parentPointerDowns = 0;
    let selectedSibling = '';

    const view = RTL.render(
      React.createElement(
        'div',
        { onPointerDown: () => { parentPointerDowns += 1; } },
        React.createElement(SculptureViewer3D, {
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          minimalMobileHud: true,
          showLandBounds: true,
          siblingBoxes: sampleSiblings,
          onSelectSibling: (id) => { selectedSibling = id; },
          onUndoEdit: () => {},
          onRedoEdit: () => {},
          onSaveArtwork: () => {},
          canUndoEdit: true,
          canRedoEdit: false,
          canSaveArtwork: true,
          hasUnsavedChanges: true
        })
      )
    );

    const dock = view.getByTestId('sculpture-viewer-corner-bl');
    const actionsRow = view.getByTestId('viewer-bottom-actions-row');
    const editActions = view.getByTestId('sculpture-viewer-edit-actions');
    const ghostBar = view.getByTestId('viewer-ghost-siblings-bar');

    assert.equal(dock.getAttribute('data-viewer-bottom-dock'), 'true');
    assert.ok(dock.contains(actionsRow));
    assert.ok(actionsRow.contains(editActions));
    assert.ok(dock.contains(ghostBar));
    assert.equal(ghostBar.getAttribute('data-layout'), 'below-actions-single-row');

    // DOM order matches visual top-to-bottom stack: actions row strictly precedes ghost items row
    const orderMask = actionsRow.compareDocumentPosition(ghostBar);
    assert.ok(
      Boolean(orderMask & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
      'Ghost items bar must render strictly after/below the action buttons row'
    );

    // Compact label on mobile leaves immediate room for scrollable ghost pills
    const labelText = ghostBar.querySelector('.viewer-ghost-bar-label')?.textContent?.trim() || '';
    assert.match(labelText, /Edit:/);

    // Swiping/pressing on the ghost strip must not bubble to orbit the 3D scene
    RTL.fireEvent.pointerDown(ghostBar);
    assert.equal(parentPointerDowns, 0);

    // Clicking an editable sibling chip still switches to it
    RTL.fireEvent.click(view.getByTestId('viewer-ghost-chip-sib-3'));
    assert.equal(selectedSibling, 'sib-3');

    // Vertical mouse wheel over overflowing ghost bar scrolls horizontally without bubbling
    Object.defineProperty(ghostBar, 'scrollWidth', { value: 640, configurable: true });
    Object.defineProperty(ghostBar, 'clientWidth', { value: 300, configurable: true });
    ghostBar.scrollLeft = 0;
    RTL.fireEvent.wheel(ghostBar, { deltaY: 85, deltaX: 0 });
    assert.equal(ghostBar.scrollLeft, 85);
  });

  test('2. Desktop places camera controls + Undo/Redo/Save above ghost bar; mobile without siblings omits sculpture-viewer-corner-bl', async () => {
    const SculptureViewer3D = await loadViewer();
    const desktopView = RTL.render(
      React.createElement(SculptureViewer3D, {
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        minimalMobileHud: false,
        showLandBounds: true,
        siblingBoxes: sampleSiblings,
        cornerBottomLeft: React.createElement(
          'div',
          { className: 'viewer-corner-controls', 'data-testid': 'sculpture-camera-controls' },
          'Focus'
        ),
        onSelectSibling: () => {},
        onUndoEdit: () => {},
        onSaveArtwork: () => {}
      })
    );

    const actionsRow = desktopView.getByTestId('viewer-bottom-actions-row');
    const camControls = desktopView.getByTestId('sculpture-camera-controls');
    const editActions = desktopView.getByTestId('sculpture-viewer-edit-actions');
    const ghostBar = desktopView.getByTestId('viewer-ghost-siblings-bar');

    assert.ok(actionsRow.contains(camControls));
    assert.ok(actionsRow.contains(editActions));
    assert.ok(
      Boolean(actionsRow.compareDocumentPosition(ghostBar) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING)
    );
    assert.match(
      ghostBar.querySelector('.viewer-ghost-bar-label')?.textContent || '',
      /Click ghost to save & edit:/
    );
    RTL.cleanup();

    // Mobile with NO siblings keeps edit actions visible without exposing sculpture-viewer-corner-bl
    const noGhostMobile = RTL.render(
      React.createElement(SculptureViewer3D, {
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        minimalMobileHud: true,
        showLandBounds: true,
        siblingBoxes: [],
        onUndoEdit: () => {},
        onSaveArtwork: () => {}
      })
    );
    assert.equal(noGhostMobile.queryByTestId('sculpture-viewer-corner-bl'), null);
    assert.equal(noGhostMobile.queryByTestId('viewer-ghost-siblings-bar'), null);
    assert.ok(noGhostMobile.getByTestId('viewer-bottom-dock'));
    assert.ok(noGhostMobile.getByTestId('sculpture-viewer-edit-actions'));
  });

  test('3. CSS enforces non-overlapping flex column dock, static edit actions, single-line horizontal scroll, and callout reservation', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const src = fs.readFileSync(path.join(ROOT, 'client/src/components/SculptureViewer3D.jsx'), 'utf8');

    assert.match(
      css,
      /\.viewer-bottom-dock\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;/
    );
    assert.match(
      css,
      /\.viewer-corner-edit-actions\s*\{[\s\S]*?position:\s*static;/
    );
    assert.match(
      css,
      /\.viewer-ghost-siblings-bar\s*\{[\s\S]*?flex-wrap:\s*nowrap;[\s\S]*?overflow-x:\s*auto;[\s\S]*?overflow-y:\s*hidden;[\s\S]*?touch-action:\s*pan-x;/
    );
    assert.match(
      css,
      /\.viewer-ghost-chip\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?white-space:\s*nowrap;/
    );
    assert.match(
      src,
      /\.viewer-corner-edit-actions,\s*\.viewer-ghost-siblings-bar/
    );
  });
});
