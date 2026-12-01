import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Published Art Square Showcase, 1.25s Confetti+Logo Burst, 360° >=15% Margins, Hosted Land More, Branded QR, Instagram Story & Site-Wide Land Terminology', () => {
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
      loader: { '.svg': 'dataurl' },
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-published-art-ux-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.MutationObserver = dom.window.MutationObserver;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir && fs.existsSync(outTmpDir)) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('1. computeIsometricModelFraming with fitMarginFraction=0.15 keeps every corner inside >=15% margins on all 4 sides across a full 360° spin', async () => {
    const { computeIsometricModelFraming } = await import(
      '../client/src/utils/isometricCameraFraming.js'
    );
    const { projectVoxelsToIsoCubes } = await loadJsxModule(
      'client/src/utils/sculptureThumbnailRenderer.js'
    );

    const shapes = [
      { label: 'cube', width: 2, height: 2, depth: 2 },
      { label: 'wide-flat', width: 5.2, height: 0.9, depth: 0.7 },
      { label: 'tall-tower', width: 0.8, height: 5.4, depth: 0.8 },
      { label: 'asymmetric', width: 3.4, height: 2.2, depth: 1.5 }
    ];

    for (const shape of shapes) {
      const framing = computeIsometricModelFraming({
        width: shape.width,
        height: shape.height,
        depth: shape.depth,
        centerX: 0,
        centerZ: 0,
        minY: 0,
        aspect: 1,
        fitMarginFraction: 0.15
      });

      const target = new THREE.Vector3(...framing.target);
      const elRad = (framing.elevationDeg * Math.PI) / 180;
      const hw = shape.width / 2;
      const hh = shape.height / 2;
      const hd = shape.depth / 2;
      const corners = [];
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          for (const sz of [-1, 1]) {
            corners.push(new THREE.Vector3(sx * hw, shape.height * 0.5 + sy * hh, sz * hd));
          }
        }
      }

      // Sweep full 360° azimuth in 10° increments
      for (let azDeg = 0; azDeg < 360; azDeg += 10) {
        const azRad = (azDeg * Math.PI) / 180;
        const cam = new THREE.PerspectiveCamera(framing.fov, 1, framing.near, framing.far);
        cam.position.set(
          target.x + framing.distance * Math.cos(elRad) * Math.sin(azRad),
          target.y + framing.distance * Math.sin(elRad),
          target.z + framing.distance * Math.cos(elRad) * Math.cos(azRad)
        );
        cam.lookAt(target);
        cam.updateMatrixWorld(true);
        cam.updateProjectionMatrix();

        for (const corner of corners) {
          const ndc = corner.clone().project(cam);
          const screenX = (ndc.x + 1) * 0.5;
          const screenY = (1 - ndc.y) * 0.5;
          assert.ok(
            screenX >= 0.15 && screenX <= 0.85,
            `${shape.label} @ ${azDeg}° exceeded 15% horizontal margin: screenX=${screenX.toFixed(4)}`
          );
          assert.ok(
            screenY >= 0.15 && screenY <= 0.85,
            `${shape.label} @ ${azDeg}° exceeded 15% vertical margin: screenY=${screenY.toFixed(4)}`
          );
        }
      }
    }

    // Verify SVG spin-safe fallback also enforces >=15% margins on all 4 sides in a 280x280 square
    const sampleVoxels = [
      { x: -1, y: 0, z: 0, color: '#00f5d4' },
      { x: 0, y: 0, z: 0, color: '#00f5d4' },
      { x: 1, y: 0, z: 0, color: '#ff3e7f' },
      { x: 0, y: 1, z: 0, color: '#ffd166' },
      { x: 0, y: 2, z: 0.5, color: '#38bdf8' }
    ];
    for (let yaw = 0; yaw < 360; yaw += 45) {
      const cubes = projectVoxelsToIsoCubes(sampleVoxels, {
        width: 280,
        height: 280,
        yawDeg: yaw,
        marginFraction: 0.16,
        spinSafe: true
      });
      assert.equal(cubes.length, sampleVoxels.length);
      for (const cube of cubes) {
        for (const poly of [cube.top, cube.left, cube.right]) {
          for (const pair of poly.split(' ')) {
            const [px, py] = pair.split(',').map(Number);
            assert.ok(px >= 280 * 0.15 - 1 && px <= 280 * 0.85 + 1, `SVG X out of 15% margin: ${px}`);
            assert.ok(py >= 280 * 0.15 - 1 && py <= 280 * 0.85 + 1, `SVG Y out of 15% margin: ${py}`);
          }
        }
      }
    }
  });

  test('2. resolvePublishedShareTarget links to Land for 1st model and Model view for 2nd+ model', async () => {
    const { resolvePublishedShareTarget } = await import(
      '../client/src/utils/publishedShareHelpers.js'
    );

    // Case A: Newly minted Land (1st model) -> links to Land
    const firstNewLand = resolvePublishedShareTarget(
      {
        addedToExistingLand: false,
        mintedNewLand: true,
        parcelSculptureCount: 1,
        landDisplayName: 'Twin Palms',
        sculpture: { id: 'sc-1', title: 'Spiral', parcelId: 'GLAND-TWINPALM', parcelName: 'Twin Palms' }
      },
      { origin: 'https://spray.land', pathname: '/' }
    );
    assert.equal(firstNewLand.isFirstModelOnLand, true);
    assert.equal(firstNewLand.shareTargetType, 'land');
    assert.ok(firstNewLand.shareUrl.includes('parcel=GLAND-TWINPALM'));
    assert.ok(!firstNewLand.shareUrl.includes('sculpture='));

    // Case B: First model placed on a previously empty pre-minted Land -> still links to Land
    const firstOnPreMinted = resolvePublishedShareTarget(
      {
        addedToExistingLand: true,
        mintedNewLand: false,
        parcelSculptureCount: 1,
        landDisplayName: 'Empty Lot',
        sculpture: { id: 'sc-first-empty', title: 'Dawn', parcelId: 'GLAND-EMPTY1' }
      },
      { origin: 'https://spray.land', pathname: '/' }
    );
    assert.equal(firstOnPreMinted.isFirstModelOnLand, true);
    assert.equal(firstOnPreMinted.shareTargetType, 'land');
    assert.ok(firstOnPreMinted.shareUrl.includes('parcel=GLAND-EMPTY1'));

    // Case C: Second model placed on an existing Land -> links to Model view
    const secondModel = resolvePublishedShareTarget(
      {
        addedToExistingLand: true,
        mintedNewLand: false,
        parcelSculptureCount: 2,
        landDisplayName: 'Twin Palms',
        sculpture: { id: 'sc-2nd-art', title: 'Spiral', parcelId: 'GLAND-TWINPALM', parcelName: 'Twin Palms' }
      },
      { origin: 'https://spray.land', pathname: '/' }
    );
    assert.equal(secondModel.isFirstModelOnLand, false);
    assert.equal(secondModel.shareTargetType, 'model');
    assert.equal(secondModel.shareUrl, 'https://spray.land/?sculpture=sc-2nd-art');

    // Case D: Legacy payload without parcelSculptureCount falls back cleanly to addedToExistingLand
    const legacySecond = resolvePublishedShareTarget(
      {
        addedToExistingLand: true,
        sculpture: { id: 'sc-legacy-2', title: 'Legacy Two', parcelId: 'GLAND-LEG2' }
      },
      { origin: 'https://spray.land', pathname: '/' }
    );
    assert.equal(legacySecond.shareTargetType, 'model');
    assert.equal(legacySecond.shareUrl, 'https://spray.land/?sculpture=sc-legacy-2');
  });

  test('3. PublishSculptureModal Published Art view: 🎊 title, 1.25s confetti+logo burst, square 360° preview, minted artwork copy, Hosted Land + More drawer, AR button, Qualified behind "i", Branded H-EC QR & 9:16 Open Sans Bold Instagram Story', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const baseVoxels = [
      { x: 0, y: 0, z: 0, color: '#00f5d4' },
      { x: 0.25, y: 0.25, z: 0, color: '#ff3e7f' },
      { x: -0.25, y: 0.5, z: 0.25, color: '#ffd166' }
    ];

    const baseProps = {
      config: { policy: {} },
      user: { id: 'u1', username: 'max', walletAddress: '0x66E6000000000000000000000000000000000Fe5' },
      voxels: baseVoxels,
      activeTargetLand: {
        parcelId: 'GLAND-TWINPALM',
        customName: 'Twin Palms',
        volume: { widthMeters: 12, depthMeters: 12, heightMeters: 8 }
      },
      title: 'Spiral',
      setTitle: () => {},
      description: 'Test',
      setDescription: () => {},
      cluePrompt: '',
      setCluePrompt: () => {},
      clueAnswer: '',
      setClueAnswer: () => {},
      termsAccepted: true,
      setTermsAccepted: () => {},
      publishing: false,
      publishError: '',
      setPublishError: () => {},
      mcpPairingsState: { mcpActive: false },
      onSubmitPublish: (e) => e?.preventDefault?.(),
      onOpenInfo: () => {},
      onOpenPair: () => {},
      onOpenManageLand: () => {},
      onViewInARPreview: () => {},
      onShowHint: () => {},
      onClose: () => {}
    };

    // 3A) Second model on Twin Palms (parcelSculptureCount: 2) -> QR links to MODEL view
    const secondView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        mintReceipt: {
          addedToExistingLand: true,
          mintedNewLand: false,
          parcelSculptureCount: 2,
          landDisplayName: 'Twin Palms',
          sculpture: {
            id: 'sc-spiral-2',
            title: 'Spiral',
            parcelId: 'GLAND-TWINPALM',
            parcelName: 'Twin Palms',
            voxels: baseVoxels
          },
          mint: { tokenId: 82, txHash: '0x51ed00000000000000000000000000000000a12e' },
          ipfs: { metadataCid: 'QmWqz9Wq1234567890LFymS7' },
          awakening: {
            awakenedParcel: false,
            xpAwarded: 150,
            qualifiesForContributorPool: true,
            slotsUnlockedForAgent: 0
          }
        }
      })
    );

    // Header title is "Published Art" with 🎊
    const heading = secondView.container.querySelector('.modal-title');
    assert.ok(heading.textContent.includes('Published Art'));
    assert.ok(!heading.textContent.includes('Publish Art'));

    // 1.25s celebration burst with SPRAY.LAND logo & confetti
    const burst = secondView.getByTestId('publish-celebration-burst');
    assert.equal(burst.getAttribute('data-duration-ms'), '1250');
    assert.ok(burst.querySelector('[data-testid="brand-logo-stacked"]'));
    assert.ok(burst.querySelectorAll('.publish-confetti-piece').length >= 24);

    // Square, clean art preview with >=15% margin & no overlay clutter pills
    const preview = secondView.getByTestId('publish-isolated-art-preview');
    assert.equal(preview.getAttribute('data-published-square'), 'true');
    assert.equal(preview.getAttribute('data-fit-margin'), '0.15');
    assert.equal(preview.getAttribute('data-auto-spin'), 'active');
    assert.ok(preview.classList.contains('is-published-square'));
    assert.equal(preview.querySelector('.publish-art-preview-pill'), null);
    assert.equal(preview.querySelector('.publish-art-preview-tag'), null);

    // Congrats copy uses "minted artwork" (never "minted NFT") and never says "Virtual Land"
    const congrats = secondView.getByTestId('publish-congrats-badge');
    assert.match(congrats.textContent, /Congrats!.*minted artwork/i);
    assert.ok(!secondView.container.textContent.toLowerCase().includes('minted nft'));
    assert.ok(!secondView.container.textContent.toLowerCase().includes('virtual land'));

    // Hosted Land shown, Token ID / IPFS CID / Tx Hash hidden under "More" until clicked
    assert.ok(secondView.getByTestId('publish-receipt-card').textContent.includes('Hosted Land:'));
    assert.equal(secondView.getByTestId('publish-hosted-land-name').textContent, 'Twin Palms');
    assert.equal(secondView.queryByTestId('publish-receipt-more-panel'), null);
    assert.equal(secondView.queryByTestId('publish-receipt-cid'), null);
    assert.equal(secondView.queryByTestId('publish-receipt-tx-hash'), null);

    RTL.fireEvent.click(secondView.getByTestId('publish-receipt-more-btn'));
    const morePanel = secondView.getByTestId('publish-receipt-more-panel');
    assert.ok(morePanel.textContent.includes('#82'));
    assert.ok(morePanel.textContent.includes('5% (ERC-2981)'));
    assert.ok(secondView.getByTestId('publish-receipt-cid'));
    assert.ok(secondView.getByTestId('publish-receipt-tx-hash'));

    // AR button says just "AR" with eye icon (not "View in AR Preview")
    const arBtn = secondView.getByTestId('publish-ar-btn');
    assert.equal(arBtn.textContent.trim(), 'AR');
    assert.ok(!secondView.container.textContent.includes('View in AR Preview'));

    // "Qualified for..." message is held behind the "i" next to "Published to Land (+150 XP)"
    const xpCard = secondView.getByTestId('publish-xp-card');
    assert.ok(xpCard.textContent.includes('Published to Land (+150 XP)'));
    assert.equal(secondView.queryByTestId('publish-qualified-info-body'), null);
    const xpInfoBtn = xpCard.querySelector('button[aria-expanded]');
    assert.ok(xpInfoBtn);
    RTL.fireEvent.click(xpInfoBtn);
    assert.match(
      secondView.getByTestId('publish-qualified-info-body').textContent,
      /Qualified for permanent 2% Human Contributor Pool share/i
    );

    // Barcode QR button opens high-EC ("H") QR popup with Land name, centered SPRAY.LAND logo & MODEL URL (2nd model!)
    RTL.fireEvent.click(secondView.getByTestId('publish-share-qr-btn'));
    const qrModal = secondView.getByTestId('publish-qr-share-modal');
    assert.equal(qrModal.getAttribute('data-error-correction'), 'H');
    assert.equal(qrModal.getAttribute('data-share-target-type'), 'model');
    assert.equal(qrModal.getAttribute('data-qr-url'), 'https://spray.land/?sculpture=sc-spiral-2');
    assert.equal(secondView.getByTestId('publish-qr-land-name').textContent, 'Twin Palms');
    await RTL.waitFor(() => {
      assert.ok(secondView.getByTestId('publish-qr-code-img').getAttribute('src').startsWith('data:image/svg+xml'));
      assert.ok(secondView.getByTestId('publish-qr-center-logo').querySelector('[data-testid="brand-logo-mark"]'));
    });
    RTL.fireEvent.click(secondView.getByTestId('publish-qr-close-btn'));

    // Instagram button opens 9:16 Instagram Story preview with Land+model, left-justified logo, Open Sans Bold model name & simple QR linking to MODEL view
    RTL.fireEvent.click(secondView.getByTestId('publish-share-insta-btn'));
    const storyCard = secondView.getByTestId('insta-story-preview-card');
    assert.equal(storyCard.getAttribute('data-aspect'), '9:16');
    assert.equal(storyCard.getAttribute('data-share-target-type'), 'model');
    assert.equal(storyCard.getAttribute('data-qr-url'), 'https://spray.land/?sculpture=sc-spiral-2');
    assert.ok(secondView.getByTestId('insta-story-land-img').getAttribute('src').length > 20);
    assert.ok(secondView.getByTestId('insta-story-logo-row').querySelector('[data-testid="brand-logo-lockup"]'));
    assert.equal(secondView.getByTestId('insta-story-model-name').textContent, 'Spiral');
    await RTL.waitFor(() => {
      assert.ok(secondView.getByTestId('insta-story-qr-img').getAttribute('src').startsWith('data:image/svg+xml'));
    });
    RTL.fireEvent.click(secondView.getByTestId('insta-story-close-btn'));
    cleanup();

    // 3B) First model on a Land (parcelSculptureCount: 1) -> BOTH Barcode QR & Insta Story QR link to LAND!
    const firstView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        mintReceipt: {
          addedToExistingLand: false,
          mintedNewLand: true,
          parcelSculptureCount: 1,
          landDisplayName: 'Sunburst Plaza',
          sculpture: {
            id: 'sc-first-1',
            title: 'First Bloom',
            parcelId: 'GLAND-SUNBURST',
            parcelName: 'Sunburst Plaza',
            voxels: baseVoxels
          },
          mint: { tokenId: 91, txHash: '0x1111' },
          ipfs: { metadataCid: 'QmFirst123' }
        }
      })
    );

    RTL.fireEvent.click(firstView.getByTestId('publish-share-qr-btn'));
    const firstQrModal = firstView.getByTestId('publish-qr-share-modal');
    assert.equal(firstQrModal.getAttribute('data-share-target-type'), 'land');
    assert.ok(firstQrModal.getAttribute('data-qr-url').includes('parcel=GLAND-SUNBURST'));
    assert.ok(!firstQrModal.getAttribute('data-qr-url').includes('sculpture='));
    RTL.fireEvent.click(firstView.getByTestId('publish-qr-close-btn'));

    RTL.fireEvent.click(firstView.getByTestId('publish-share-insta-btn'));
    const firstStoryCard = firstView.getByTestId('insta-story-preview-card');
    assert.equal(firstStoryCard.getAttribute('data-share-target-type'), 'land');
    assert.ok(firstStoryCard.getAttribute('data-qr-url').includes('parcel=GLAND-SUNBURST'));
    assert.ok(!firstStoryCard.getAttribute('data-qr-url').includes('sculpture='));
    cleanup();
  });

  test('4. Site-wide UI never uses "Virtual Land" anywhere in client/ and loads Open Sans Bold for Instagram Story styling', () => {
    function walkFiles(dir) {
      let out = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out = out.concat(walkFiles(full));
        else if (/\.(jsx?|mjs|css|html)$/.test(ent.name)) out.push(full);
      }
      return out;
    }

    const clientFiles = [
      path.join(ROOT, 'client', 'index.html'),
      ...walkFiles(path.join(ROOT, 'client', 'src'))
    ];
    const offending = [];
    for (const file of clientFiles) {
      const text = fs.readFileSync(file, 'utf8');
      if (/\bvirtual\s+land\b/i.test(text)) {
        offending.push(path.relative(ROOT, file));
      }
    }
    assert.deepEqual(
      offending,
      [],
      `Found prohibited "Virtual Land" copy in client files: ${offending.join(', ')}`
    );

    const html = fs.readFileSync(path.join(ROOT, 'client', 'index.html'), 'utf8');
    assert.ok(html.includes('Open+Sans:wght@700'), 'client/index.html must load Open Sans Bold (700)');

    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    assert.match(css, /\.insta-story-preview-card[\s\S]*aspect-ratio:\s*9\s*\/\s*16/);
    assert.match(
      css,
      /\.insta-story-model-name[\s\S]*font-family:\s*'Open Sans',\s*sans-serif;[\s\S]*font-weight:\s*700;[\s\S]*text-align:\s*left;/
    );
    assert.match(css, /\.publish-art-preview-card\.is-published-square[\s\S]*aspect-ratio:\s*1\s*\/\s*1/);
  });
});
