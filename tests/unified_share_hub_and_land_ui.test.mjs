import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const ROOT = process.cwd();

describe('Unified Share Hub, Land Label Layout, Combined 2D/3D Land View & Shared View Gating', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;

  async function loadModule(relPath) {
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
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-unified-share-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          dom.window.__lastCopiedText = text;
        }
      },
      configurable: true
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('shareHistory builds standard platform bounce URLs and deduplicates/persists previously shared items', async () => {
    dom.window.localStorage.clear();
    const mod = await loadModule('client/src/utils/shareHistory.js');

    const links = mod.buildStandardPlatformShareLinks({
      shareUrl: 'https://api.spray.land/share/land/GLAND-TEST1',
      title: 'Prometheus',
      caption: 'Check out Prometheus in 3D!'
    });
    const ids = links.map((l) => l.id);
    for (const req of ['x', 'instagram', 'facebook', 'whatsapp', 'telegram', 'reddit', 'qr']) {
      assert.ok(ids.includes(req), `Missing standard platform: ${req}`);
    }
    const xLink = links.find((l) => l.id === 'x');
    assert.ok(xLink.href.includes('twitter.com/intent/tweet'));
    assert.ok(xLink.href.includes(encodeURIComponent('https://api.spray.land/share/land/GLAND-TEST1')));
    assert.ok(xLink.steps.length >= 2);
    const insta = links.find((l) => l.id === 'instagram');
    assert.ok(insta.steps.length >= 2);

    mod.recordSharedItem(
      { kind: 'land', title: 'Alpha Park', shareUrl: 'https://api.spray.land/share/land/GLAND-ALPHA' },
      'x'
    );
    mod.recordSharedItem(
      { kind: 'sculpture', title: 'Neon Dragon', shareUrl: 'https://api.spray.land/share/sculpture/sc-1' },
      'instagram'
    );
    // Re-sharing Alpha Park deduplicates across ?v= cache-busters and keeps newest first
    const list = mod.recordSharedItem(
      { kind: 'land', title: 'Alpha Park', shareUrl: 'https://api.spray.land/share/land/GLAND-ALPHA?v=99' },
      'copy'
    );
    assert.equal(list.length, 2);
    assert.equal(list[0].title, 'Alpha Park');
    assert.deepEqual(list[0].platforms, ['copy', 'x']);
    assert.equal(list[1].title, 'Neon Dragon');

    mod.clearShareHistory();
    assert.equal(mod.loadShareHistory().length, 0);
  });

  test('ShareHubModal opens via openShareHub, walks through X/Instagram/QR preview & post, displays other shared items, and exits via Esc/Done/close', async () => {
    dom.window.localStorage.clear();
    const historyMod = await loadModule('client/src/utils/shareHistory.js');
    const { default: ShareHubModal } = await loadModule('client/src/components/ShareHubModal.jsx');

    // Seed one earlier shared item so bottom "Previously Shared" tray displays it concisely
    historyMod.recordSharedItem(
      {
        kind: 'sculpture',
        title: 'Golden Prometheus',
        subtitle: 'Prometheus',
        shareUrl: 'https://api.spray.land/share/sculpture/sc-prev-1'
      },
      'x'
    );

    let escBubbled = 0;
    const onBubbleEsc = (e) => {
      if (e.key === 'Escape') escBubbled += 1;
    };
    dom.window.addEventListener('keydown', onBubbleEsc, false);

    try {
      const view = RTL.render(React.createElement(ShareHubModal));
      assert.equal(view.queryByTestId('share-hub-modal'), null);

      RTL.act(() => {
        historyMod.openShareHub({
          kind: 'land',
          parcelId: 'GLAND-9R1652ZF',
          title: 'VERY FUNNY',
          shareUrl: 'https://api.spray.land/share/land/GLAND-9R1652ZF',
          initialPlatform: 'x'
        });
      });

      const modal = view.getByTestId('share-hub-modal');
      assert.equal(modal.getAttribute('data-share-kind'), 'land');
      assert.equal(modal.getAttribute('data-share-platform'), 'x');
      assert.equal(view.getByTestId('share-hub-title').textContent, 'VERY FUNNY');
      assert.equal(
        view.getByTestId('share-hub-url-input').value,
        'https://api.spray.land/share/land/GLAND-9R1652ZF'
      );
      assert.ok(view.getByTestId('share-hub-og-preview'));
      assert.ok(view.getByTestId('share-hub-steps').children.length >= 2);

      // Copy link records current item into history
      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByTestId('share-hub-copy-link-btn'));
      });
      assert.equal(dom.window.__lastCopiedText, 'https://api.spray.land/share/land/GLAND-9R1652ZF');

      // Switch to Instagram tab -> shows guided 9:16 preview card & save/copy/open actions
      RTL.fireEvent.click(view.getByTestId('share-hub-tab-instagram'));
      assert.ok(view.getByTestId('share-hub-insta-stage'));
      assert.ok(view.getByTestId('share-hub-download-image-btn'));

      // Switch to QR tab -> renders branded QR stage
      RTL.fireEvent.click(view.getByTestId('share-hub-tab-qr'));
      assert.ok(view.getByTestId('share-hub-qr-stage'));

      // Bottom "Previously Shared" tray lists the other shared item (excludes current URL)
      const histItems = view.getAllByTestId('share-hub-history-item');
      assert.equal(histItems.length, 1);
      assert.match(histItems[0].textContent || '', /Golden Prometheus/);

      // Clicking a previously shared item switches Share Hub directly to it
      RTL.fireEvent.click(histItems[0].querySelector('.share-hub-history-select'));
      assert.equal(view.getByTestId('share-hub-title').textContent, 'Golden Prometheus');

      // Escape exits ONLY ShareHubModal without bubbling to underlying modals
      RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
      assert.equal(escBubbled, 0);
      assert.equal(view.queryByTestId('share-hub-modal'), null);

      // Re-open and close cleanly via Done button
      RTL.act(() => {
        historyMod.openShareHub({
          kind: 'land',
          parcelId: 'GLAND-9R1652ZF',
          title: 'VERY FUNNY',
          shareUrl: 'https://api.spray.land/share/land/GLAND-9R1652ZF'
        });
      });
      RTL.fireEvent.click(view.getByTestId('share-hub-done-btn'));
      assert.equal(view.queryByTestId('share-hub-modal'), null);
    } finally {
      dom.window.removeEventListener('keydown', onBubbleEsc, false);
      cleanup();
    }
  });

  test('SculptureOverviewPanel omits Published Art & supports hideMap when 2D map is docked side-by-side', () => {
    const overviewSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/sculpture/SculptureOverviewPanel.jsx'),
      'utf8'
    );
    assert.equal(overviewSrc.includes('Published Art'), false);
    assert.equal(overviewSrc.includes('overview-published-art-btn'), false);
    assert.equal(overviewSrc.includes('𝕏 Share'), false);
    assert.ok(overviewSrc.includes('hideMap = false'));

    const modalSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/SculptureModal.jsx'), 'utf8');
    assert.equal(modalSrc.includes('publishedArtShowcaseOpen'), false);
    assert.ok(modalSrc.includes('has-combined-2d-map'));
    assert.ok(modalSrc.includes('data-testid="sculpture-land-3d-pane"'));
    assert.ok(modalSrc.includes('hideMap={showModelView3dMap}'));

    // Signed-out shared view hides PrimitivesPanel & SculptureTransferPanel and shows updated Sign In gate below Metadata
    assert.match(modalSrc, /\{Boolean\(user\) && sculpture\?\.parcelId && \(\s*<PrimitivesPanel/);
    assert.match(modalSrc, /\{Boolean\(user\) && \(\s*<SculptureTransferPanel/);
    const metaIdx = modalSrc.indexOf('<SculptureMetadataPanel');
    const signInIdx = modalSrc.indexOf('data-testid="sculpture-guest-signin-bar"');
    assert.ok(metaIdx > 0 && signInIdx > metaIdx, 'Sign In gate must sit below collapsed Metadata');

    // Shared view top-right header exposes quick X, QR, Instagram + unified Share icon opening ShareHubModal
    assert.ok(modalSrc.includes('data-testid="sculpture-header-x-btn"'));
    assert.ok(modalSrc.includes('data-testid="sculpture-header-qr-btn"'));
    assert.ok(modalSrc.includes('data-testid="sculpture-header-insta-btn"'));
    assert.ok(modalSrc.includes('data-testid="sculpture-header-share-btn"'));
  });

  test('Map land labels remove magnifying glass, anchor (+) to top-right corner, place pencil right before QR, and use unified Share icon', () => {
    const map3d = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    assert.equal(map3d.includes('map3d-land-search-add-btn'), false);
    assert.equal(map3d.includes('map3d-land-x-share-btn'), false);
    assert.equal(map3d.includes('map3d-land-copy-btn'), false);
    assert.ok(map3d.includes('map3d-land-label-corner-plus'));
    assert.ok(map3d.includes('map3d-land-share-btn'));
    const editOrder = map3d.indexOf('if (titleBtn) pillChildren.push(titleBtn);');
    const qrOrder = map3d.indexOf('pillChildren.push(qrBtn);');
    assert.ok(editOrder > 0 && qrOrder > editOrder, 'Pencil must sit immediately before QR button in MapView3D');

    const plot = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    assert.equal(plot.includes('plot-land-label-search-add-btn'), false);
    assert.equal(plot.includes('plot-land-label-x-btn'), false);
    assert.equal(plot.includes('plot-land-label-copy-btn'), false);
    assert.equal(plot.includes('3D Artworks Here'), false, 'Duplicate artworks strip must be removed from Details menu');
    assert.ok(plot.includes('plot-land-label-share-btn'));
    assert.ok(plot.includes('plot-og-collapsible'));
    const mgmtIdx = plot.indexOf('data-testid="plot-land-management"');
    const ogIdx = plot.indexOf('data-testid="plot-og-collapsible"');
    assert.ok(mgmtIdx > 0 && ogIdx > mgmtIdx, 'Land Management should be organized above collapsible Share Preview');
    const plotEditIdx = plot.indexOf('data-testid="plot-land-label-owner-rename-btn"');
    const plotQrIdx = plot.indexOf('data-testid="plot-land-label-qr-btn"');
    assert.ok(plotEditIdx > 0 && plotQrIdx > plotEditIdx, 'Pencil must sit before QR button in PlotVisitView');

    const mobIso = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.equal(mobIso.includes('plot-land-label-search-add-btn'), false);
    assert.equal(mobIso.includes('plot-land-label-x-btn'), false);
    assert.equal(mobIso.includes('plot-land-label-copy-btn'), false);
    assert.ok(mobIso.includes('plot-land-label-share-btn'));
    assert.ok(mobIso.includes('map3d-land-label-corner-plus'));
  });

  test('CSS styles the combined 2D/3D land split, top-right (+) corner badge, and unified ShareHubModal', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.ok(css.includes('.sculpture-large-art-3d-map-wrap.has-combined-2d-map'));
    assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1\.85fr\)\s*minmax\(0,\s*1fr\)/);
    assert.ok(css.includes('.map3d-land-label-corner-plus'));
    assert.ok(css.includes('.map3d-land-label-edit-btn'));
    assert.ok(css.includes('.map3d-land-label-share-btn'));
    assert.ok(css.includes('.share-hub-backdrop'));
    assert.ok(css.includes('.share-hub-history'));

    // Regression guard: wrapping .plot-iso-land-label-pill in .map3d-land-label-pill-anchor
    // must keep the pill in-flow (position: relative), otherwise the anchor collapses to 0x0,
    // hides the land label pill, and leaves the corner (+) badge floating above a broken stem.
    const basePillBlock = css.match(/^\.plot-iso-land-label-pill\s*\{[^}]+\}/m);
    assert.ok(basePillBlock, 'Expected base .plot-iso-land-label-pill CSS rule');
    assert.match(basePillBlock[0], /position:\s*relative\s*;/);
    assert.doesNotMatch(basePillBlock[0], /position:\s*absolute\s*;/);
    assert.match(
      css,
      /\.map3d-land-label-pill-anchor\s*>\s*\.plot-iso-land-label-pill\s*\{[^}]*position:\s*relative\s*;[^}]*max-width:\s*100%\s*;/
    );
    // Solo (+) Land view mode hides the duplicate pill and places (+) in-flow centered on the stem
    assert.match(
      css,
      /\.plot-iso-land-label-stack\.is-solo-plus-pin\s+\.plot-iso-land-label-pill\s*\{[^}]*display:\s*none\s*;/
    );
    assert.match(
      css,
      /\.plot-iso-land-label-stack\.is-solo-plus-pin\s+\.map3d-land-label-corner-plus\s*\{[^}]*position:\s*relative\s*;[^}]*top:\s*auto\s*;[^}]*right:\s*auto\s*;/
    );
  });
});
