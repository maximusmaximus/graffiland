import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import { getOverlayPortalRoot } from '../client/src/utils/portalRoot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Published Art WebXR #root Portal Visibility, Post-Publish Top-Scroll & SculptureModal Access', () => {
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
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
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
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-published-webxr-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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

  test('1. getOverlayPortalRoot resolves #root (WebXR :xr-overlay container) and falls back cleanly when absent', () => {
    const rootEl = dom.window.document.getElementById('root');
    assert.equal(getOverlayPortalRoot(dom.window.document), rootEl);

    const noRootDoc = { getElementById: () => null, body: { tagName: 'BODY' } };
    assert.equal(getOverlayPortalRoot(noRootDoc), noRootDoc.body);
    assert.equal(getOverlayPortalRoot(null), null);
  });

  test('2. PublishCelebrationBurst, PublishQrShareModal, InstagramStoryShareModal & LandQrCodePopover all portal INSIDE #root (visible in WebXR)', async () => {
    const { default: PublishCelebrationBurst } = await loadJsxModule(
      'client/src/components/studio/PublishCelebrationBurst.jsx'
    );
    const { default: PublishQrShareModal } = await loadJsxModule(
      'client/src/components/studio/PublishQrShareModal.jsx'
    );
    const { default: InstagramStoryShareModal } = await loadJsxModule(
      'client/src/components/studio/InstagramStoryShareModal.jsx'
    );
    const { default: LandQrCodePopover } = await loadJsxModule(
      'client/src/components/LandQrCodePopover.jsx'
    );

    const rootEl = dom.window.document.getElementById('root');

    const v1 = RTL.render(
      React.createElement(PublishCelebrationBurst, { triggerKey: 'sc-xr-1', durationMs: 1250 })
    );
    const burst = v1.getByTestId('publish-celebration-burst');
    assert.ok(
      rootEl.contains(burst),
      'PublishCelebrationBurst must render inside #root so it is visible in WebXR :xr-overlay'
    );
    cleanup();

    const v2 = RTL.render(
      React.createElement(PublishQrShareModal, {
        open: true,
        landName: 'Twin Palms',
        modelTitle: 'L shape',
        shareUrl: 'https://spray.land/?sculpture=f1a8c731',
        shareTargetType: 'model'
      })
    );
    const qrBackdrop = v2.getByTestId('publish-qr-share-backdrop');
    assert.ok(
      rootEl.contains(qrBackdrop),
      'PublishQrShareModal must render inside #root so it is visible in WebXR :xr-overlay'
    );
    cleanup();

    const v3 = RTL.render(
      React.createElement(InstagramStoryShareModal, {
        open: true,
        landName: 'Twin Palms',
        modelTitle: 'L shape',
        shareUrl: 'https://spray.land/?sculpture=f1a8c731',
        shareTargetType: 'model',
        previewSourceVoxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
      })
    );
    const instaBackdrop = v3.getByTestId('insta-story-share-backdrop');
    assert.ok(
      rootEl.contains(instaBackdrop),
      'InstagramStoryShareModal must render inside #root so it is visible in WebXR :xr-overlay'
    );
    cleanup();

    const v4 = RTL.render(
      React.createElement(LandQrCodePopover, {
        parcel: { parcelId: 'GLAND-TP', customName: 'Twin Palms', centerLat: 39.7388, centerLng: -121.8478 }
      })
    );
    const landQrBackdrop = v4.getByTestId('land-qr-popover-backdrop');
    assert.ok(
      rootEl.contains(landQrBackdrop),
      'LandQrCodePopover must render inside #root so it is visible in WebXR :xr-overlay'
    );
    cleanup();
  });

  test('3. PublishSculptureModal blurs keyboard, resets scrollTop=0, shows Published Art + celebration + QR + Insta all inside #root when mintReceipt arrives', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const rootEl = dom.window.document.getElementById('root');
    const baseProps = {
      config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
      user: { id: 'u1', username: 'bigdog', walletAddress: '0x66e6000000000000000000000000000000000fe5' },
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
      polStats: { frames: 10, flow: 85 },
      location: { lat: 39.7388, lng: -121.8478 },
      orbStatus: { keyframes: 3, features: 40 },
      title: 'L shape',
      description: 'Just an L shape',
      termsAccepted: true,
      publishing: false,
      publishError: '',
      mintReceipt: null,
      mcpPairingsState: { mcpActive: false },
      onSubmitPublish: (e) => e.preventDefault(),
      onViewInARPreview: () => {},
      onOpenManageLand: () => {},
      onShowHint: () => {},
      returnLabel: 'Back to Painting',
      onClose: () => {}
    };

    const view = RTL.render(React.createElement(PublishSculptureModal, baseProps));
    const card = view.getByTestId('publish-sculpture-modal').querySelector('.publish-modal-card');
    const descArea = card.querySelector('textarea');
    descArea.focus();
    assert.equal(dom.window.document.activeElement, descArea);

    // Simulate user scrolling all the way down to press the Add Art submit button
    card.scrollTop = 540;

    // Now publish completes and mintReceipt arrives!
    const receipt = {
      sculpture: {
        id: 'f1a8c731-4b96-4126-b2f6-6e072c9b03d2',
        title: 'L shape',
        parcelId: 'GLAND-9R16561P',
        parcelName: 'Twin Palms',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4' },
          { x: 0, y: 0.05, z: 0, color: '#ff3e7f' }
        ]
      },
      mint: { tokenId: '85', txHash: '0x3b17a06cd514ba9ec3a32f3db1d79ca37468afef' },
      ipfs: { metadataCid: 'QmaixieKBuCuiKQNWPJSi3nBYr9iBwzrVrTZmRY5zNm4ok' },
      awakening: { xpAwarded: 150, qualifiesForContributorPool: true, awakenedParcel: false },
      addedToExistingLand: true,
      mintedNewLand: false,
      parcelSculptureCount: 8,
      landDisplayName: 'Twin Palms'
    };

    view.rerender(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        voxels: [],
        mintReceipt: receipt
      })
    );

    assert.equal(card.scrollTop, 0, 'Published Art view must immediately scroll back to top');
    assert.notEqual(
      dom.window.document.activeElement,
      descArea,
      'Published Art transition must dismiss focused input so virtual keyboard collapses'
    );
    assert.ok(view.container.textContent.includes('Published Art'));
    assert.ok(view.container.textContent.includes('Hosted Land'));
    assert.ok(
      rootEl.contains(view.getByTestId('publish-celebration-burst')),
      '1.25s celebration burst must mount inside #root'
    );

    // Open Barcode QR popup and verify it mounts inside #root with Model link (2nd+ model)
    RTL.fireEvent.click(view.getByTestId('publish-share-qr-btn'));
    const qrModal = view.getByTestId('publish-qr-share-modal');
    assert.ok(rootEl.contains(qrModal));
    assert.equal(qrModal.getAttribute('data-share-target-type'), 'model');

    // Close QR popup and open Instagram Story preview inside #root
    RTL.fireEvent.click(view.getByTestId('publish-qr-close-btn'));
    RTL.fireEvent.click(view.getByTestId('publish-share-insta-btn'));
    const instaModal = view.getByTestId('insta-story-share-modal');
    assert.ok(rootEl.contains(instaModal));
    const instaCard = view.getByTestId('insta-story-preview-card');
    assert.equal(instaCard.getAttribute('data-share-target-type'), 'model');
    cleanup();
  });

  test('4. SculptureOverviewPanel & SculptureModal expose Barcode QR, Instagram Story & Published Art showcase right next to X Share', async () => {
    const { default: SculptureOverviewPanel } = await loadJsxModule(
      'client/src/components/sculpture/SculptureOverviewPanel.jsx'
    );

    let qrOpened = 0;
    let instaOpened = 0;
    let showcaseOpened = 0;

    const view = RTL.render(
      React.createElement(SculptureOverviewPanel, {
        sculpture: {
          id: 'f1a8c731-4b96-4126-b2f6-6e072c9b03d2',
          title: 'L shape',
          parcelId: 'GLAND-9R16561P',
          parcelName: 'Twin Palms'
        },
        scLandDisplayName: 'Twin Palms',
        onOpenQrShare: () => {
          qrOpened += 1;
        },
        onOpenInstaStory: () => {
          instaOpened += 1;
        },
        onOpenPublishedArt: () => {
          showcaseOpened += 1;
        }
      })
    );

    RTL.fireEvent.click(view.getByTestId('overview-share-qr-btn'));
    RTL.fireEvent.click(view.getByTestId('overview-share-insta-btn'));
    RTL.fireEvent.click(view.getByTestId('overview-published-art-btn'));

    assert.equal(qrOpened, 1);
    assert.equal(instaOpened, 1);
    assert.equal(showcaseOpened, 1);
    cleanup();

    // Verify source wiring in SculptureModal and CSS guards
    const scModalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );
    assert.ok(scModalSrc.includes('onOpenPublishedArt={'));
    assert.ok(scModalSrc.includes('<PublishSculptureModal'));
    assert.ok(scModalSrc.includes('elevated={true}'));

    const notifSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/NotificationCenter.jsx'),
      'utf8'
    );
    assert.ok(notifSrc.includes('getOverlayPortalRoot()'));
    assert.equal(notifSrc.includes('document.body'), false);

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.publish-art-preview-stage:not\(\.is-published-square\)/);
    assert.match(css, /\.publish-art-preview-card\.is-published-square[\s\S]*?flex-shrink:\s*0;/);
    assert.match(css, /\.modal-backdrop\.publish-modal-backdrop\.is-elevated-showcase\s*\{[\s\S]*?z-index:\s*2650;/);
  });
});
