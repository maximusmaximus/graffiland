import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  computeSideArtworkCallouts,
  resolveArtworkCalloutSizing
} from '../client/src/utils/map3dLabelOverlay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('Preview mode centered enlarged label, hidden share buttons until minted, and post-mint land share highlight', () => {
  test('resolveArtworkCalloutSizing scales pending preview labels one size up above large tier with adequate PREVIEW badge chrome', () => {
    const narrowLarge = resolveArtworkCalloutSizing({ objectCount: 1, viewportWidth: 390 });
    const narrowPreview = resolveArtworkCalloutSizing({
      objectCount: 1,
      viewportWidth: 390,
      isPendingPreview: true
    });
    assert.equal(narrowPreview.sizeTier, 'preview-lg');
    assert.ok(narrowPreview.fontSizePx > narrowLarge.fontSizePx);
    assert.ok(narrowPreview.labelHeight > narrowLarge.labelHeight);
    assert.ok(narrowPreview.actionBtnPx > narrowLarge.actionBtnPx);
    assert.ok(narrowPreview.previewBadgePx >= 80);

    const wideLarge = resolveArtworkCalloutSizing({ objectCount: 1, viewportWidth: 960 });
    const widePreview = resolveArtworkCalloutSizing({
      objectCount: 1,
      viewportWidth: 960,
      isPendingPreview: true
    });
    assert.equal(widePreview.sizeTier, 'preview-lg');
    assert.ok(widePreview.fontSizePx > wideLarge.fontSizePx);
    assert.ok(widePreview.labelHeight > wideLarge.labelHeight);
    assert.ok(widePreview.actionBtnPx > wideLarge.actionBtnPx);
    assert.ok(widePreview.previewBadgePx >= 84);
  });

  test('computeSideArtworkCallouts centers pending preview callout cleanly below land without clipping title and shrinks live siblings when share buttons are hidden', () => {
    const vw = 390;
    const vh = 680;
    const landBox = { minX: 145, maxX: 245, minY: 270, maxY: 380, width: 100, height: 110 };
    const avoidRects = [{ x: 30, y: 120, w: 330, h: 38 }];

    const singlePreview = computeSideArtworkCallouts({
      sculptures: [
        {
          id: 'pending-preview:req-frog',
          pendingRequestId: 'req-frog',
          title: 'Cascades Frog',
          isPendingPreview: true,
          lat: 40.34,
          lng: -121.5
        }
      ],
      viewportWidth: vw,
      viewportHeight: vh,
      topInsetPx: 164,
      bottomInsetPx: 88,
      marginPx: 8,
      gapPx: 6,
      landBox,
      avoidRects,
      hasPendingQuickActions: true,
      hideShareButtons: true,
      projectScreenPt: () => ({ x: 195, y: 335 })
    });

    assert.equal(singlePreview.length, 1);
    const frog = singlePreview[0];
    assert.equal(frog.side, 'center');
    assert.equal(frog.sizeTier, 'preview-lg');
    assert.equal(frog.titleOverflowPx, 0, 'Cascades Frog must fit in full without clipping behind PREVIEW badge');
    assert.equal(frog.visibleTitleRatio, 1);
    const centerX = frog.x + frog.width / 2;
    assert.ok(
      Math.abs(centerX - vw / 2) <= 2,
      `Expected centered preview callout near x=${vw / 2}, got center=${centerX} (x=${frog.x}, w=${frog.width})`
    );
    assert.ok(frog.y >= landBox.maxY, `Expected preview pill below land box (${landBox.maxY}), got y=${frog.y}`);
    assert.equal(frog.fromY, frog.y, 'Leader line should attach cleanly to top edge of centered pill below target');

    // Mixed live + pending preview: centered preview reserves space so live siblings never overlap
    const liveSculptures = [
      { id: 'sc-left', title: 'Fern', lat: 40.34, lng: -121.5001 },
      { id: 'sc-right', title: 'Moss', lat: 40.34, lng: -121.4999 }
    ];
    const pts = { 'sc-left': { x: 160, y: 320 }, 'sc-right': { x: 230, y: 320 }, 'pending-preview:req-frog': { x: 195, y: 340 } };

    const withShare = computeSideArtworkCallouts({
      sculptures: liveSculptures,
      viewportWidth: vw,
      viewportHeight: vh,
      landBox,
      hideShareButtons: false,
      projectScreenPt: (_lng, _lat, _alt, sc) => pts[sc.id]
    });
    const withoutShare = computeSideArtworkCallouts({
      sculptures: liveSculptures,
      viewportWidth: vw,
      viewportHeight: vh,
      landBox,
      hideShareButtons: true,
      projectScreenPt: (_lng, _lat, _alt, sc) => pts[sc.id]
    });
    assert.ok(
      withoutShare[0].width < withShare[0].width,
      `Expected live callout width to shrink when share button is hidden (${withoutShare[0].width} vs ${withShare[0].width})`
    );

    const mixed = computeSideArtworkCallouts({
      sculptures: [
        ...liveSculptures,
        {
          id: 'pending-preview:req-frog',
          pendingRequestId: 'req-frog',
          title: 'Cascades Frog',
          isPendingPreview: true,
          lat: 40.34,
          lng: -121.5
        }
      ],
      viewportWidth: vw,
      viewportHeight: vh,
      topInsetPx: 164,
      bottomInsetPx: 88,
      landBox,
      avoidRects,
      hasPendingQuickActions: true,
      hideShareButtons: true,
      projectScreenPt: (_lng, _lat, _alt, sc) => pts[sc.id]
    });
    const mixedPreview = mixed.find((c) => c.isPendingPreview);
    assert.equal(mixedPreview?.side, 'center');
    assert.equal(mixedPreview?.sizeTier, 'preview-lg');
    const previewRect = { x: mixedPreview.x, y: mixedPreview.y, w: mixedPreview.width, h: mixedPreview.height };
    for (const c of mixed) {
      if (c.isPendingPreview) continue;
      assert.ok(c.side === 'left' || c.side === 'right');
      assert.equal(
        rectsOverlap(previewRect, { x: c.x, y: c.y, w: c.width, h: c.height }),
        false,
        `Sibling label "${c.title}" must not overlap centered preview label`
      );
    }
  });

  test('MapView3D, DesktopHub, MobileStudio, MobileMapSheet, PreviewCalloutActions, and styles.css wire full preview/share consistency', () => {
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
    const sheetSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/studio/MobileMapSheet.jsx'), 'utf8');
    const actionsSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PreviewCalloutActions.jsx'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Preview label open button uses 👀 XeroIcon (matching live model labels & Inspect Model)
    assert.match(actionsSrc, /data-testid="plot-preview-open-btn"[\s\S]{0,480}<XeroIcon emoji="👀"/);
    assert.doesNotMatch(actionsSrc, />\s*👁️\s*</);

    // 3D World Map hides share/X during preview mode and highlights minted land pin's share/X
    assert.match(map3dSrc, /pendingPreviewParcelIds/);
    assert.match(map3dSrc, /shareHighlightParcelId\s*=\s*''/);
    assert.match(map3dSrc, /if \(!parcelInPreviewMode\)\s*\{\s*pillChildren\.push\(shareBtn, xShareLink\);/);
    assert.match(map3dSrc, /if \(!pidUpper \|\| !pendingPreviewParcelIds\.has\(pidUpper\)\)/);
    assert.match(map3dSrc, /shareBtn\.classList\.add\('is-share-highlighted'\)/);
    assert.match(map3dSrc, /xShareLink\.classList\.add\('is-share-highlighted'\)/);
    assert.match(map3dSrc, /\[parcels, sculptures, ownedParcelIds, shareHighlightParcelId, drawWireframes\]/);

    // DesktopHub & MobileStudio propagate 28s post-mint highlight into MapView3D, MobileMapSheet & PlotVisitView
    assert.match(desktopSrc, /shareHighlightParcelId=\{shareHighlightParcelId\}/);
    assert.match(desktopSrc, /highlightedShareParcelId=\{shareHighlightParcelId\}/);
    assert.match(mobileSrc, /publishedParcelId[\s\S]{0,180}triggerLandShareHighlight\(publishedParcelId\)/);
    assert.match(mobileSrc, /shareHighlightParcelId=\{shareHighlightParcelId\}/);
    assert.match(mobileSrc, /highlightedShareParcelId=\{shareHighlightParcelId\}/);
    assert.match(sheetSrc, /highlightLandShareButtons=\{Boolean\(/);

    assert.match(css, /\.plot-iso-artwork-callout\.is-center\s*\{/);
    assert.match(css, /\.plot-iso-artwork-callout\.is-center \.plot-iso-callout-title-row\s*\{[^}]*justify-content:\s*flex-start;/);
    assert.match(css, /\.plot-iso-artwork-callout\.is-callout-preview-lg\s*\{[^}]*min-height:\s*42px;/);
    assert.match(css, /\.plot-iso-land-label-pill\.has-share-highlight,\s*\.map3d-land-label-pill\.has-share-highlight\s*\{/);
    assert.match(css, /\.plot-iso-land-copy-btn\.is-share-highlighted:not\(\.is-copied\),\s*\.map3d-land-label-copy-btn\.is-share-highlighted:not\(\.is-copied\)\s*\{/);
    assert.match(css, /\.plot-iso-land-x-btn\.is-share-highlighted,\s*\.map3d-land-label-x-btn\.is-share-highlighted\s*\{/);
    assert.match(css, /\.map3d-owned-action-pin\.is-compact-name-only \.map3d-land-label-pill\.has-share-highlight \.map3d-land-label-copy-btn\.is-share-highlighted/);
    assert.match(css, /\.plot-visit-header-actions \.btn\.is-share-highlighted\s*\{/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.map3d-land-label-x-btn\.is-share-highlighted/);
  });

  describe('PlotVisitView full preview → minted lifecycle (React + jsdom)', () => {
    let dom;
    let React;
    let RTL;
    let cleanup;
    let outTmpDir;
    let origFetch;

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
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'stub-css-for-jsdom',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
              build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
              build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
              build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
            }
          }
        ],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
    }

    before(async () => {
      outTmpDir = fs.mkdtempSync(path.join(ROOT, '.preview-share-highlight-cache-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'http://localhost:5173/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.Event = dom.window.Event;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      origFetch = globalThis.fetch;

      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    after(() => {
      cleanup?.();
      if (origFetch !== undefined) globalThis.fetch = origFetch;
      dom?.window?.close();
      if (outTmpDir) {
        fs.rmSync(outTmpDir, { recursive: true, force: true });
      }
    });

    test('hides share & X buttons on all labels during preview mode, centers enlarged preview label, then highlights share & X on the minted land only', async () => {
      const ownerUser = { id: 'u-owner-1', username: 'bigdog', type: 'human', walletAddress: '0xabc' };
      const hopParcel = {
        parcelId: 'GLAND-HOP1',
        customName: 'SMALLEST HOP IN TOWN',
        stewardUserId: ownerUser.id,
        stewardUsername: 'bigdog',
        stewardType: 'human',
        centerLat: 40.34,
        centerLng: -121.5,
        pageViews: 1,
        inPersonViews: 0,
        volume: {
          centerLat: 40.34,
          centerLng: -121.5,
          widthMeters: 4.3,
          depthMeters: 4.3,
          heightMeters: 3.0,
          rotationDeg: 0
        }
      };
      const otherParcel = {
        ...hopParcel,
        parcelId: 'GLAND-OTHER2',
        customName: 'PINE RIDGE'
      };
      const existingFern = {
        id: 'sc-fern-1',
        parcelId: 'GLAND-HOP1',
        title: 'Tiny Fern',
        creatorUsername: 'bigdog',
        lat: 40.34,
        lng: -121.50001
      };
      const mintedFrog = {
        id: 'sc-frog-minted',
        parcelId: 'GLAND-HOP1',
        title: 'Cascades Frog',
        creatorUsername: 'bigdog',
        lat: 40.34,
        lng: -121.5
      };
      let approved = false;

      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('/api/signatures/pending') && (!init?.method || init.method === 'GET')) {
          return new globalThis.Response(
            JSON.stringify({
              ok: true,
              requests: approved
                ? []
                : [
                    {
                      id: 'req-frog-1',
                      status: 'pending',
                      action: 'create_sculpture',
                      parcelId: 'GLAND-HOP1',
                      summaryTitle: 'Cascades Frog',
                      payload: {
                        parcelId: 'GLAND-HOP1',
                        title: 'Cascades Frog',
                        modelFormat: 'glb',
                        hasAttachedModel: true,
                        lat: 40.34,
                        lng: -121.5
                      }
                    }
                  ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/api/signatures/requests/req-frog-1/mobile-sign')) {
          approved = true;
          return new globalThis.Response(
            JSON.stringify({
              ok: true,
              result: { parcel: hopParcel, sculpture: mintedFrog }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/api/lands/GLAND-HOP1')) {
          return new globalThis.Response(
            JSON.stringify({
              ok: true,
              parcel: hopParcel,
              sculptures: approved ? [mintedFrog, existingFern] : [existingFern]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/api/lands/GLAND-OTHER2')) {
          return new globalThis.Response(
            JSON.stringify({ ok: true, parcel: otherParcel, sculptures: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new globalThis.Response(JSON.stringify({ ok: true, parcels: [hopParcel, otherParcel] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');

      const view = RTL.render(
        React.createElement(PlotVisitView, {
          variant: 'mobile',
          user: ownerUser,
          ownedParcelIds: ['GLAND-HOP1', 'GLAND-OTHER2'],
          parcel: hopParcel,
          sculptures: [existingFern],
          allParcels: [hopParcel, otherParcel],
          onClose: () => {}
        })
      );

      // 1) Preview mode active: centered, one-size-up preview label; ZERO share/X buttons on floating labels
      const previewLabelBtn = await view.findByTestId('plot-preview-label');
      const previewCallout = previewLabelBtn.closest('.plot-iso-artwork-callout');
      assert.ok(previewCallout);
      assert.equal(previewCallout.getAttribute('data-callout-side'), 'center');
      assert.equal(previewCallout.getAttribute('data-callout-size'), 'preview-lg');
      assert.ok(previewCallout.classList.contains('is-center'));
      assert.ok(previewCallout.classList.contains('is-callout-preview-lg'));
      assert.ok(previewLabelBtn.textContent.includes('Cascades Frog'));

      // Preview open button renders 👀 XeroIcon (1f440) matching live model labels
      const openPreviewBtn = view.getByTestId('plot-preview-open-btn');
      assert.ok(
        openPreviewBtn.innerHTML.includes('1f440') || openPreviewBtn.textContent.includes('👀'),
        'Preview label open button should use 👀 emoji icon'
      );

      assert.equal(
        view.queryByTestId('plot-land-label-copy-btn'),
        null,
        'Floating land label copy/share button must stay hidden during preview mode'
      );
      assert.equal(
        view.queryByTestId('plot-land-label-x-btn'),
        null,
        'Floating land label X.com button must stay hidden during preview mode'
      );
      assert.equal(
        view.queryByTestId('plot-artwork-label-copy-btn'),
        null,
        'Floating artwork label share buttons must stay hidden during preview mode'
      );
      assert.equal(
        view.queryByTestId('plot-share-btn'),
        null,
        'Top-right header Share button must also stay hidden during preview mode'
      );
      assert.equal(
        view.queryByTestId('plot-share-x-btn'),
        null,
        'Top-right header X.com button must also stay hidden during preview mode'
      );

      // 2) Approve / mint the preview model directly from its quick-approve button
      RTL.fireEvent.click(view.getByTestId('plot-preview-label-approve-btn'));

      await RTL.waitFor(() => {
        assert.equal(Boolean(view.queryByTestId('plot-preview-label')), false);
        const copyBtn = view.getByTestId('plot-land-label-copy-btn');
        const xBtn = view.getByTestId('plot-land-label-x-btn');
        assert.equal(copyBtn.getAttribute('data-share-highlighted'), 'true');
        assert.equal(xBtn.getAttribute('data-share-highlighted'), 'true');
        assert.ok(copyBtn.classList.contains('is-share-highlighted'));
        assert.ok(xBtn.classList.contains('is-share-highlighted'));
        assert.match(copyBtn.getAttribute('title') || '', /Model is live!/i);
        assert.match(xBtn.getAttribute('title') || '', /Model is live!/i);
      });

      const landPill = view.getByTestId('plot-land-label').closest('.plot-iso-land-label-pill');
      assert.ok(landPill?.classList.contains('has-share-highlight'));
      assert.equal(view.getByTestId('plot-share-btn').getAttribute('data-share-highlighted'), 'true');
      assert.equal(view.getByTestId('plot-share-x-btn').getAttribute('data-share-highlighted'), 'true');
      assert.ok(
        view.getAllByTestId('plot-artwork-label-copy-btn').length >= 1,
        'Artwork label share buttons should reappear once minted'
      );

      // Dismissing the confirmation banner keeps the Share & X highlight encouraging sharing
      const dismissBtn = view.queryByTestId('plot-approval-confirmed-dismiss-btn');
      if (dismissBtn) {
        RTL.fireEvent.click(dismissBtn);
      }
      assert.equal(view.getByTestId('plot-land-label-copy-btn').getAttribute('data-share-highlighted'), 'true');
      assert.equal(view.getByTestId('plot-land-label-x-btn').getAttribute('data-share-highlighted'), 'true');

      // 3) Switching to a DIFFERENT land clears the highlight so only the minted land glows
      view.rerender(
        React.createElement(PlotVisitView, {
          variant: 'mobile',
          user: ownerUser,
          parcel: otherParcel,
          sculptures: [],
          allParcels: [hopParcel, otherParcel],
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('plot-land-label').textContent.includes('PINE RIDGE'));
      });
      assert.equal(view.getByTestId('plot-land-label-copy-btn').getAttribute('data-share-highlighted'), null);
      assert.equal(view.getByTestId('plot-land-label-x-btn').getAttribute('data-share-highlighted'), null);
      assert.equal(view.getByTestId('plot-share-btn').getAttribute('data-share-highlighted'), null);

      // 4) External highlightedShareParcelId (e.g. from AR publish flow) lights up matching land immediately
      view.rerender(
        React.createElement(PlotVisitView, {
          variant: 'mobile',
          user: ownerUser,
          parcel: otherParcel,
          sculptures: [],
          allParcels: [hopParcel, otherParcel],
          highlightedShareParcelId: 'GLAND-OTHER2',
          onClose: () => {}
        })
      );
      assert.equal(view.getByTestId('plot-land-label-copy-btn').getAttribute('data-share-highlighted'), 'true');
      assert.equal(view.getByTestId('plot-land-label-x-btn').getAttribute('data-share-highlighted'), 'true');
      assert.equal(view.getByTestId('plot-share-btn').getAttribute('data-share-highlighted'), 'true');
      assert.equal(view.getByTestId('plot-share-x-btn').getAttribute('data-share-highlighted'), 'true');

      view.unmount();
    });
  });
});
