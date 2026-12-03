import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

function makeSampleSnapshot(id, landName, modelName, tokenId = '1') {
  return {
    id,
    userSub: 'u-snap-1',
    username: 'graff_hero',
    parcelId: 'GLAND-9Q8YYK8Q',
    landName,
    sculptureId: `sc-${id}`,
    modelName,
    targetType: 'model',
    status: 'ready',
    imageUrl: TINY_PNG_DATA_URL,
    thumbUrl: TINY_PNG_DATA_URL,
    shareUrl: `https://spray.land/?sculpture=sc-${id}`,
    sortOrder: 0,
    nft: {
      autoMinted: true,
      tokenId,
      collectionName: 'SPRAY.LAND Camera Snapshots',
      collectionSymbol: 'SSNAP',
      royaltyBps: 1000,
      royaltySplit: '5% Platform · 3% Land Steward · 2% Human Pool'
    },
    createdAt: '2026-12-02T12:00:00.000Z',
    updatedAt: '2026-12-02T12:00:00.000Z'
  };
}

function makeProfileResponse({ eligible = true, snapshots = [] } = {}) {
  return {
    isPrivate: false,
    profile: {
      id: 'u-snap-1',
      userNumber: 7,
      userNumberLabel: '#7',
      username: 'graff_hero',
      displayName: '@graff_hero',
      bio: 'AR muralist',
      picture: '',
      avatarImage: '',
      headerImage: '',
      walletAddress: '0x1111111111111111111111111111111111111111',
      accountType: 'human',
      joinedAt: '2026-11-01T00:00:00.000Z',
      profilePublic: true,
      isPrivate: false,
      profileUrl: 'https://spray.land/?u=@graff_hero'
    },
    stats: {
      landCount: 1,
      sculptureCount: 1,
      activeListingCount: 0,
      questCount: 0,
      actionCount: 1,
      snapshotCount: snapshots.length,
      totalBlocks: 42,
      awakenedLands: 1,
      totalXp: 300
    },
    lands: [],
    sculptures: [],
    listings: [],
    quests: [],
    actions: [],
    snapshots,
    snapshotStatus: {
      eligible,
      hasVisitedLand: eligible,
      hasMadeArtOnLand: eligible,
      optedIn: eligible,
      autoMintCount: snapshots.length,
      maxAutoMints: 10,
      remainingAutoMints: Math.max(0, 10 - snapshots.length),
      collectionName: 'SPRAY.LAND Camera Snapshots',
      collectionSymbol: 'SSNAP',
      royaltySplit: '5% Platform · 3% Land Steward · 2% Human Pool'
    }
  };
}

describe('Profile Camera Snapshot Scrub Bar & Full-Bleed Branded Popup Viewer (React + jsdom)', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.camera-snap-ui-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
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
        userAgent: 'jsdom',
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      }
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('ProfileModal completely hides Camera Snapshots until user has visited lands and made art on land', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const user = { id: 'u-snap-1', username: 'graff_hero' };

    const { queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'graff_hero',
        user,
        onClose: () => {},
        fetchProfileFn: async () => makeProfileResponse({ eligible: false, snapshots: [] })
      })
    );

    await RTL.waitFor(() => {
      assert.ok(queryByTestId('profile-handle'));
    });

    assert.equal(
      queryByTestId('snapshot-scrub-section'),
      null,
      'Camera Snapshots scrub bar must NOT render at all when user has not visited lands & made art on land'
    );
    cleanup();
  });

  test('Hold-down enters Manage Mode with rotating icons, top-right ❌ delete, reordering, and click-off exit', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const user = { id: 'u-snap-1', username: 'graff_hero' };
    const snap1 = makeSampleSnapshot('snap-1', 'Mission Wall', 'Neon Tiger', '1');
    const snap2 = makeSampleSnapshot('snap-2', 'Pier Plaza', 'Voxel Crown', '2');
    const snap3 = makeSampleSnapshot('snap-3', 'Alleyway', 'Cyber Skull', '3');

    let persistedOrder = null;
    let deletedId = '';
    let modalClosed = false;

    const { getByTestId, getAllByTestId, queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'graff_hero',
        user,
        onClose: () => {
          modalClosed = true;
        },
        fetchProfileFn: async () =>
          makeProfileResponse({ eligible: true, snapshots: [snap1, snap2, snap3] }),
        reorderSnapshotsFn: async (ids) => {
          persistedOrder = ids;
          const byId = new Map([snap1, snap2, snap3].map((s) => [s.id, s]));
          return { reordered: true, snapshots: ids.map((id) => byId.get(id)).filter(Boolean) };
        },
        deleteSnapshotFn: async (id) => {
          deletedId = id;
          return {
            deleted: true,
            snapshots: [snap2, snap3].filter((s) => s.id !== id)
          };
        }
      })
    );

    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-scrub-section'));
    });

    // Verify "i" InfoTip exists on the scrubber preview
    const scrubInfoBtn = getByTestId('snapshot-scrub-info').querySelector('.info-tip-btn');
    assert.ok(scrubInfoBtn, 'Scrub bar must show an "i" info button');
    RTL.fireEvent.click(scrubInfoBtn);
    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-infotip-body'));
    });
    assert.match(getByTestId('snapshot-infotip-body').textContent, /10 screenshots per account/i);
    assert.match(getByTestId('snapshot-infotip-body').textContent, /SPRAY\.LAND Camera Snapshots/i);
    // Close info tip
    RTL.fireEvent.click(scrubInfoBtn);

    // Hold down on scrub track for >= 450ms to enter Manage Mode
    const track = getByTestId('snapshot-scrub-track');
    RTL.fireEvent.pointerDown(track, { clientX: 40, clientY: 40, button: 0, pointerId: 1 });
    await new Promise((r) => setTimeout(r, 480));
    RTL.fireEvent.pointerUp(track, { clientX: 40, clientY: 40, pointerId: 1 });

    await RTL.waitFor(() => {
      assert.equal(getByTestId('snapshot-scrub-section').getAttribute('data-manage-mode'), 'true');
    });

    const items = getAllByTestId('snapshot-scrub-item');
    assert.equal(items.length, 3);
    assert.ok(items[0].classList.contains('is-managing'), 'Manage icons must have slight-rotation jiggle class');

    // Every item has a top-right ❌ delete button in manage mode
    const delBtns = getAllByTestId('snapshot-manage-delete-btn');
    assert.equal(delBtns.length, 3);

    // Reorder first item right -> [snap-2, snap-1, snap-3]
    const moveRightBtns = getAllByTestId('snapshot-reorder-right-btn');
    RTL.fireEvent.click(moveRightBtns[0]);
    await RTL.waitFor(() => {
      assert.deepEqual(persistedOrder, ['snap-2', 'snap-1', 'snap-3']);
    });

    // Delete an item via top-right ❌
    const freshDelBtns = getAllByTestId('snapshot-manage-delete-btn');
    RTL.fireEvent.click(freshDelBtns[1]); // snap-1
    await RTL.waitFor(() => {
      assert.equal(deletedId, 'snap-1');
    });

    // Click OFF the scrub bar (on profile handle outside scrub bar) -> exits Manage Mode without closing ProfileModal
    RTL.fireEvent.pointerDown(getByTestId('profile-handle'));
    await RTL.waitFor(() => {
      assert.equal(getByTestId('snapshot-scrub-section').getAttribute('data-manage-mode'), 'false');
    });
    assert.equal(modalClosed, false, 'Clicking off scrub bar must exit manage mode without closing ProfileModal');
    assert.equal(queryByTestId('snapshot-manage-delete-btn'), null);

    cleanup();
  });

  test('Selecting a preview icon opens full-bleed popup viewer with bottom-left logo+QR, top-left "i", and Share/Download/Delete icons', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const user = { id: 'u-snap-1', username: 'graff_hero' };
    const snap1 = makeSampleSnapshot('snap-view-1', 'Downtown Arch', 'Holo Phoenix', '4');

    let deletedId = '';
    const { getByTestId, queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'graff_hero',
        user,
        onClose: () => {},
        fetchProfileFn: async () => makeProfileResponse({ eligible: true, snapshots: [snap1] }),
        deleteSnapshotFn: async (id) => {
          deletedId = id;
          return { deleted: true, snapshots: [] };
        }
      })
    );

    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-scrub-thumb-btn'));
    });

    // Click preview icon -> opens full-bleed popup viewer
    RTL.fireEvent.click(getByTestId('snapshot-scrub-thumb-btn'));

    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-lightbox-modal'));
    });

    // 1. Full-bleed image fills view
    const img = getByTestId('snapshot-lightbox-image');
    assert.equal(img.getAttribute('src'), TINY_PNG_DATA_URL);

    // 2. Bottom-left has SPRAY.LAND logo directly ABOVE the small QR code linking to THAT Land
    const brandQr = getByTestId('snapshot-lightbox-brand-qr');
    const logo = getByTestId('snapshot-lightbox-logo');
    const qrFrame = getByTestId('snapshot-lightbox-qr-frame');
    assert.ok(brandQr.contains(logo));
    assert.ok(brandQr.contains(qrFrame));
    assert.equal(
      brandQr.getAttribute('data-qr-url'),
      'https://spray.land/?parcel=GLAND-9Q8YYK8Q&slug=downtown-arch',
      'QR code URL must always link directly to the Land from where the image was screenshoted'
    );
    // Verify DOM order: logo precedes QR code vertically inside flex-column
    assert.ok(
      Boolean(logo.compareDocumentPosition(qrFrame) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
      'SPRAY.LAND logo must be placed directly above the bottom-left QR code'
    );
    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-lightbox-qr'));
    });

    // 3. Top-left "i" InfoTip explains saving & minting
    const topLeftInfoBtn = getByTestId('snapshot-lightbox-info').querySelector('.info-tip-btn');
    assert.ok(topLeftInfoBtn, 'Top-left "i" button must exist in popup viewer');
    RTL.fireEvent.click(topLeftInfoBtn);
    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-infotip-meta'));
    });
    assert.match(getByTestId('snapshot-infotip-meta').textContent, /Downtown Arch/);
    assert.match(getByTestId('snapshot-infotip-meta').textContent, /Holo Phoenix/);
    assert.match(getByTestId('snapshot-infotip-meta').textContent, /@graff_hero/);
    assert.match(getByTestId('snapshot-infotip-meta').textContent, /SSNAP #4/);

    // 4. Share, Download, and Delete custom SVG icon buttons exist
    const shareBtn = getByTestId('snapshot-lightbox-share-btn');
    const downloadBtn = getByTestId('snapshot-lightbox-download-btn');
    const deleteBtn = getByTestId('snapshot-lightbox-delete-btn');
    assert.ok(shareBtn.querySelector('svg'), 'Share button must have an icon');
    assert.ok(downloadBtn.querySelector('svg'), 'Download button must have an icon');
    assert.ok(deleteBtn.querySelector('svg'), 'Delete button must have an icon');

    // Share opens "Share to any site" tray when native Web Share API is absent
    RTL.fireEvent.click(shareBtn);
    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-share-tray'));
    });
    assert.ok(getByTestId('snapshot-share-site-x'));
    assert.ok(getByTestId('snapshot-share-site-whatsapp'));
    assert.ok(getByTestId('snapshot-share-site-telegram'));
    assert.ok(getByTestId('snapshot-share-copy-link-btn'));

    // Delete flow removes snapshot and closes popup viewer
    RTL.fireEvent.click(deleteBtn);
    await RTL.waitFor(() => {
      assert.ok(getByTestId('snapshot-confirm-delete-btn'));
    });
    RTL.fireEvent.click(getByTestId('snapshot-confirm-delete-btn'));
    await RTL.waitFor(() => {
      assert.equal(deletedId, 'snap-view-1');
      assert.equal(Boolean(queryByTestId('snapshot-lightbox-modal')), false);
    });

    cleanup();
  });
});
