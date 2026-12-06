import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  isDeleteKeyEvent,
  isTextEditingKeyboardTarget
} from '../client/src/utils/draftLandHistory.js';

const ROOT = path.resolve(import.meta.dirname, '..');

async function bundleJsx(tmpDir, relPath) {
  const outFile = path.join(
    tmpDir,
    `${relPath.replace(/[^a-zA-Z0-9]+/g, '_')}.mjs`
  );
  await build({
    entryPoints: [path.join(ROOT, relPath)],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'empty' },
    plugins: [
      {
        name: 'stub-url-and-css-imports',
        setup(b) {
          b.onResolve({ filter: /(\?url|\.css)$/ }, (args) => ({
            path: args.path,
            namespace: 'stub-asset'
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ]
  });
  return import(pathToFileURL(outFile).href);
}

describe('Delete-Key Object Confirmation Warning & Deletion', () => {
  let tmpDir = '';
  let dom = null;
  let RTL = null;
  let origFetch = null;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-del-key-'));
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.HTMLCanvasElement = dom.window.HTMLCanvasElement;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.matchMedia = () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {}
    });
    origFetch = globalThis.fetch;
    RTL = await import('@testing-library/react');
  });

  after(() => {
    RTL?.cleanup?.();
    if (origFetch) globalThis.fetch = origFetch;
    dom?.window?.close?.();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('1. Keyboard helper guards text/number/select inputs while allowing sliders, buttons, and Delete/Backspace', () => {
    const doc = dom.window.document;
    const textInput = doc.createElement('input');
    textInput.type = 'text';
    const numInput = doc.createElement('input');
    numInput.type = 'number';
    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    const rangeInput = doc.createElement('input');
    rangeInput.type = 'range';
    const checkInput = doc.createElement('input');
    checkInput.type = 'checkbox';
    const textarea = doc.createElement('textarea');
    const select = doc.createElement('select');
    const editableDiv = doc.createElement('div');
    editableDiv.setAttribute('role', 'textbox');
    const button = doc.createElement('button');
    const canvas = doc.createElement('canvas');

    assert.equal(isTextEditingKeyboardTarget(textInput), true);
    assert.equal(isTextEditingKeyboardTarget(numInput), true);
    assert.equal(isTextEditingKeyboardTarget(searchInput), true);
    assert.equal(isTextEditingKeyboardTarget(textarea), true);
    assert.equal(isTextEditingKeyboardTarget(select), true);
    assert.equal(isTextEditingKeyboardTarget(editableDiv), true);

    assert.equal(isTextEditingKeyboardTarget(rangeInput), false);
    assert.equal(isTextEditingKeyboardTarget(checkInput), false);
    assert.equal(isTextEditingKeyboardTarget(button), false);
    assert.equal(isTextEditingKeyboardTarget(canvas), false);

    assert.equal(isDeleteKeyEvent({ key: 'Delete' }), true);
    assert.equal(isDeleteKeyEvent({ key: 'Backspace' }), true);
    assert.equal(isDeleteKeyEvent({ key: 'Delete', repeat: true }), false);
    assert.equal(isDeleteKeyEvent({ key: 'Delete', ctrlKey: true }), false);
    assert.equal(isDeleteKeyEvent({ key: 'Backspace', metaKey: true }), false);
    assert.equal(isDeleteKeyEvent({ key: 'Delete', altKey: true }), false);
    assert.equal(isDeleteKeyEvent({ key: 'Delete', defaultPrevented: true }), false);
    assert.equal(isDeleteKeyEvent({ key: 'Escape' }), false);
  });

  test('2. DeleteArtworkConfirmModal focuses Cancel safely, prevents Escape bleed, and shows spray loader while busy', async () => {
    const { default: DeleteArtworkConfirmModal } = await bundleJsx(
      tmpDir,
      'client/src/components/DeleteArtworkConfirmModal.jsx'
    );
    let cancels = 0;
    let confirms = 0;
    try {
      const view = RTL.render(
        React.createElement(DeleteArtworkConfirmModal, {
          sculpture: { id: 'sc-obelisk', title: 'Obelisk' },
          landName: 'Times Square Obelisk',
          busy: false,
          onCancel: () => {
            cancels += 1;
          },
          onConfirm: () => {
            confirms += 1;
          }
        })
      );
      const modal = view.getByTestId('delete-sculpture-confirm-modal');
      assert.match(modal.textContent, /Are you sure you want to permanently delete/i);
      assert.match(modal.textContent, /Obelisk/);
      assert.equal(
        dom.window.document.activeElement,
        view.getByTestId('delete-sculpture-cancel-btn'),
        'Cancel button must receive initial focus to prevent accidental double-tap delete'
      );

      const escEvent = new dom.window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      });
      dom.window.dispatchEvent(escEvent);
      assert.equal(cancels, 1);
      assert.equal(escEvent.defaultPrevented, true);

      // Re-render in busy state: shows spray-can loader and ignores Escape
      view.rerender(
        React.createElement(DeleteArtworkConfirmModal, {
          sculpture: { id: 'sc-obelisk', title: 'Obelisk' },
          landName: 'Times Square Obelisk',
          busy: true,
          onCancel: () => {
            cancels += 1;
          },
          onConfirm: () => {
            confirms += 1;
          }
        })
      );
      assert.ok(view.getByTestId('delete-artwork-spray-loader'));
      assert.ok(
        view.getByTestId('delete-sculpture-confirm-btn').classList.contains('is-spray-pending')
      );
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
      assert.equal(cancels, 1, 'Escape must not close while deletion is in flight');
      assert.equal(confirms, 0);
    } finally {
      RTL.cleanup();
    }
  });

  test('3. SculptureModal opens "Are you sure?" dialog on Delete/Backspace, ignores text/number inputs, allows range sliders, Escape cancels only dialog, and Confirm deletes', async () => {
    const { default: SculptureModal } = await bundleJsx(
      tmpDir,
      'client/src/components/SculptureModal.jsx'
    );
    const deleteCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url || '');
      const method = String(init?.method || 'GET').toUpperCase();
      if (method === 'DELETE' && u.includes('/api/sculptures/sc-obelisk')) {
        deleteCalls.push(u);
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ ok: true, deletedId: 'sc-obelisk' }),
          text: async () => JSON.stringify({ ok: true, deletedId: 'sc-obelisk' })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          sculpture: null,
          revisions: [],
          listings: [],
          parcel: {
            parcelId: 'GLAND-DR5RU7V2',
            ownerSub: 'google:owner1',
            customName: 'Obelisk',
            sculptures: []
          },
          messages: [],
          pins: []
        }),
        text: async () => '{}'
      };
    };

    const ownerUser = {
      id: 'google:owner1',
      username: 'bigdog',
      walletAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    };
    const baseSculpture = {
      id: 'sc-obelisk',
      title: 'Obelisk',
      description: 'Golden obelisk',
      creatorSub: 'google:owner1',
      creatorUsername: 'bigdog',
      creatorName: '@bigdog',
      recipientAddress: ownerUser.walletAddress,
      parcelId: 'GLAND-DR5RU7V2',
      parcelName: 'Obelisk',
      landDisplayName: 'Obelisk',
      lat: 40.758,
      lng: -73.9855,
      voxelCount: 8,
      voxels: [{ x: 0, y: 0, z: 0, color: '#ffd166' }],
      viewerIsLandOwner: true,
      createdAt: '2026-12-06T20:00:00.000Z'
    };

    const deletedIds = [];
    let closedCount = 0;

    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: baseSculpture,
          user: ownerUser,
          config: {},
          onSculptureUpdated: () => {},
          onSculptureDeleted: (id) => deletedIds.push(id),
          onClose: () => {
            closedCount += 1;
          }
        })
      );

      // 1) Pressing Delete inside a text or number input must NOT open confirm dialog
      const textField = dom.window.document.createElement('input');
      textField.type = 'text';
      view.container.appendChild(textField);
      RTL.fireEvent.keyDown(textField, { key: 'Delete' });
      assert.equal(view.queryByTestId('delete-sculpture-confirm-modal'), null);

      const numField = dom.window.document.createElement('input');
      numField.type = 'number';
      view.container.appendChild(numField);
      RTL.fireEvent.keyDown(numField, { key: 'Backspace' });
      assert.equal(view.queryByTestId('delete-sculpture-confirm-modal'), null);

      // 2) Pressing Delete from a range slider SHOULD open confirm dialog (warning only, no API call yet)
      const rangeSlider = dom.window.document.createElement('input');
      rangeSlider.type = 'range';
      view.container.appendChild(rangeSlider);
      RTL.fireEvent.keyDown(rangeSlider, { key: 'Delete' });
      const modal1 = await RTL.waitFor(() => view.getByTestId('delete-sculpture-confirm-modal'));
      assert.match(modal1.textContent, /Are you sure/i);
      assert.equal(deleteCalls.length, 0, 'Must warn first before deleting');

      // 3) Pressing Escape dismisses ONLY the warning dialog, NOT SculptureModal itself
      RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
      await RTL.waitFor(() => {
        assert.equal(view.queryByTestId('delete-sculpture-confirm-modal'), null);
      });
      assert.equal(closedCount, 0, 'Escape must not close SculptureModal while confirm dialog is open');

      // 4) Pressing Backspace (macOS Delete key) opens confirm dialog -> clicking Delete Permanently deletes object
      RTL.fireEvent.keyDown(dom.window, { key: 'Backspace' });
      await RTL.waitFor(() => view.getByTestId('delete-sculpture-confirm-modal'));
      RTL.fireEvent.click(view.getByTestId('delete-sculpture-confirm-btn'));

      await RTL.waitFor(() => {
        assert.equal(deleteCalls.length, 1);
      });
      assert.deepEqual(deletedIds, ['sc-obelisk']);
      assert.equal(closedCount, 1);
    } finally {
      RTL.cleanup();
    }

    // 5) Non-owner visitor pressing Delete must NOT open confirm dialog
    try {
      const visitorView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: { ...baseSculpture, viewerIsLandOwner: false },
          user: { id: 'google:visitor', username: 'visitor', walletAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
          config: {},
          onSculptureUpdated: () => {},
          onClose: () => {}
        })
      );
      RTL.fireEvent.keyDown(dom.window, { key: 'Delete' });
      assert.equal(visitorView.queryByTestId('delete-sculpture-confirm-modal'), null);
    } finally {
      RTL.cleanup();
    }

    // 6) Pending approval preview pressing Delete must NOT open confirm dialog
    try {
      const pendingView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: { ...baseSculpture, isPendingPreview: true, pendingRequestId: 'req-1' },
          user: ownerUser,
          config: {},
          onSculptureUpdated: () => {},
          onClose: () => {}
        })
      );
      RTL.fireEvent.keyDown(dom.window, { key: 'Delete' });
      assert.equal(pendingView.queryByTestId('delete-sculpture-confirm-modal'), null);
    } finally {
      RTL.cleanup();
    }
  });

  test('4. DesktopHub and PlotVisitView wire Delete-key confirmation safely with draft-land priority and modal layering guard', () => {
    const hubSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    const plotSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );

    // DesktopHub includes deleteConfirmSculpture in blocking modal guard
    assert.match(hubSrc, /hasBlockingDesktopModal = Boolean\(\s*selected \|\|\s*deleteConfirmSculpture \|\|/);
    // Draft land deletion stays first; published owned object falls through to DeleteArtworkConfirmModal
    assert.match(
      hubSrc,
      /handleRemoveDraft\(selId\);[\s\S]*?selectedMapSculptureForDeleteRef\.current[\s\S]*?setDeleteConfirmSculpture\(selectedMapSculptureForDeleteRef\.current\)/
    );
    // Deleting inside SculptureModal clears lastSculpture in DesktopHub
    assert.match(
      hubSrc,
      /onSculptureDeleted=\{\(deletedId\) => \{[\s\S]*?setLastSculpture\(\(prev\) => \(prev\?\.id === deletedId \? null : prev\)\)/
    );

    // PlotVisitView opens DeleteArtworkConfirmModal on Delete when an owned artwork is selected,
    // and bails if SculptureModal or an alertdialog is layered above it
    assert.match(plotSrc, /selectedTarget !== 'artwork'/);
    assert.match(plotSrc, /isDeleteKeyEvent\(e\)/);
    assert.match(plotSrc, /\[data-testid="sculpture-modal-header"\]/);
    assert.match(plotSrc, /setLabelDeleteTarget\(selectedArtwork\)/);
  });
});
