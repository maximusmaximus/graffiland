import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { planAngledLandLabelPlacement } from '../client/src/utils/map3dLabelOverlay.js';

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

function rectsIntersectStrict(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('Desktop Map Labels, Snapshot Gate, Sidebar Cleanup, Lazy Square Gallery, Minted Land Actions & Model Editor Polish', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.desktop-polish-ui-test-'));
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
    Object.defineProperty(dom.window, 'innerWidth', { value: 1280, writable: true, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: 800, writable: true, configurable: true });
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

  test('1. planAngledLandLabelPlacement fans nearby & distant land labels at clear angles with zero overlap and MapView3D hides unselected controls & artwork labels', () => {
    const hudReserved = [
      { x: 260, y: 8, w: 320, h: 46 }, // top toolbar
      { x: 10, y: 8, w: 220, h: 44 }, // search box
      { x: 10, y: 540, w: 280, h: 46 } // bottom-left legend
    ];
    const anchors = [
      { roofCenter: { x: 420, y: 290 }, highestTopY: 265 },
      { roofCenter: { x: 448, y: 280 }, highestTopY: 258 },
      { roofCenter: { x: 392, y: 312 }, highestTopY: 290 },
      { roofCenter: { x: 472, y: 325 }, highestTopY: 304 },
      { roofCenter: { x: 430, y: 245 }, highestTopY: 225 }
    ];
    const clusterCenter = {
      x: anchors.reduce((s, a) => s + a.roofCenter.x, 0) / anchors.length,
      y: anchors.reduce((s, a) => s + a.roofCenter.y, 0) / anchors.length
    };

    const placed = [];
    const results = [];
    for (let i = 0; i < anchors.length; i++) {
      const plan = planAngledLandLabelPlacement({
        anchor: anchors[i],
        labelWidth: i === 0 ? 220 : 124,
        labelHeight: i === 0 ? 48 : 28,
        viewportWidth: 900,
        viewportHeight: 600,
        placedRects: placed,
        reservedRects: hudReserved,
        isFocused: i === 0,
        clusterCenter
      });
      assert.ok(plan, `Expected valid placement for land #${i}`);
      // Verify zero overlap against every previously placed label
      for (const prev of placed) {
        assert.equal(
          rectsIntersectStrict(plan.rect, prev),
          false,
          `Land label #${i} must not overlap previously placed label (${JSON.stringify(plan.rect)} vs ${JSON.stringify(prev)})`
        );
      }
      // Verify leader line attaches cleanly to the pill boundary
      const onXEdge =
        Math.abs(plan.fromX - plan.x) < 1.5 || Math.abs(plan.fromX - (plan.x + plan.w)) < 1.5;
      const onYEdge =
        Math.abs(plan.fromY - plan.y) < 1.5 || Math.abs(plan.fromY - (plan.y + plan.h)) < 1.5;
      assert.ok(onXEdge || onYEdge, 'Leader line start must sit on the label pill edge');
      placed.push(plan.rect);
      results.push(plan);
    }

    const distinctAngles = new Set(results.map((r) => Math.round(r.angleDeg)));
    assert.ok(
      distinctAngles.size >= 3,
      `Expected labels in a dense cluster to fan across multiple angles, got ${[...distinctAngles].join(', ')}`
    );

    // Verify MapView3D & CSS gate unselected land action controls and unselected land artwork callouts
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(map3dSrc, /is-compact-name-only/);
    assert.match(map3dSrc, /belongsToFocusedLandInView/);
    assert.match(
      cssSrc,
      /\.map3d-owned-action-pin\.is-compact-name-only\s+\.map3d-owned-action-row/
    );
  });

  test('2. Main screen camera snapshot shortcut is strictly hidden when 0 or 1 snapshots exist, and appears when > 1 snapshot exists', async () => {
    const { default: MapView3D } = await loadJsxModule('client/src/components/MapView3D.jsx');
    const baseProps = {
      parcels: [],
      sculptures: [],
      showCameraSnapshotBtn: true,
      onOpenCameraSnapshots: () => {}
    };

    // 0 snapshots -> hidden
    let view = RTL.render(React.createElement(MapView3D, { ...baseProps, cameraSnapshotCount: 0 }));
    assert.equal(view.queryByTestId('desktop-camera-snapshot-btn'), null);
    RTL.cleanup();

    // 1 snapshot -> STILL hidden (user requested > 1 snapshot)
    view = RTL.render(React.createElement(MapView3D, { ...baseProps, cameraSnapshotCount: 1 }));
    assert.equal(view.queryByTestId('desktop-camera-snapshot-btn'), null);
    RTL.cleanup();

    // 2 snapshots -> visible with badge "2"
    view = RTL.render(React.createElement(MapView3D, { ...baseProps, cameraSnapshotCount: 2 }));
    assert.ok(view.getByTestId('desktop-camera-snapshot-btn'));
    assert.equal(view.getByTestId('desktop-camera-snapshot-badge').textContent.trim(), '2');
  });

  test('3 & 4. Desktop removes "Desktop Map Explorer", hides Market on Leaderboard, removes Mint Land under Sculptures, and loads Gallery 10 square previews at a time with scroll load-more', async () => {
    const origFetch = globalThis.fetch;
    const mockSculptures = Array.from({ length: 25 }, (_, i) => ({
      id: `sc-gal-${i + 1}`,
      title: `Gallery Sculpture ${i + 1}`,
      parcelId: `GLAND-GAL${String(i + 1).padStart(4, '0')}`,
      parcelName: `Plaza ${i + 1}`,
      lat: 37.7749 + i * 0.001,
      lng: -122.4194 + i * 0.001,
      voxelCount: 12 + i,
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 1, y: 1, z: 0, color: '#ff3e7f' }
      ],
      polScore: 90,
      createdAt: `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`
    }));

    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/sculptures')) {
        return { ok: true, status: 200, json: async () => ({ sculptures: mockSculptures }) };
      }
      if (u.includes('/api/parcels')) {
        return { ok: true, status: 200, json: async () => ({ parcels: [] }) };
      }
      if (u.includes('/api/marketplace/listings')) {
        return { ok: true, status: 200, json: async () => ({ listings: [] }) };
      }
      if (u.includes('/api/agents/leaderboard')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            aiStewards: [],
            humanArtists: [
              {
                userId: 'u-1',
                username: 'voxel_king',
                sculptureCount: 5,
                parcelsVisited: 2,
                totalXp: 500,
                landsAwakened: 2
              }
            ]
          })
        };
      }
      if (u.includes('/api/snapshots/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ snapshotStatus: { eligible: true, readySnapshotCount: 1 } })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: { policy: {} },
          user: { id: 'u-1', username: 'voxel_king', walletAddress: '0x1111111111111111111111111111111111111111' },
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('desktop-nearby-tab-sculptures'));
      });

      // 1) "Desktop Map Explorer" badge is gone
      assert.equal(
        (view.container.textContent || '').includes('Desktop Map Explorer'),
        false,
        '"Desktop Map Explorer" badge must be removed from desktop view'
      );

      // 2) Bottom-left camera icon hidden when readySnapshotCount === 1
      assert.equal(view.queryByTestId('desktop-camera-snapshot-btn'), null);

      // 3) Under Sculptures (and sidebar panel), there is NO "Mint Land" button (only in top header)
      RTL.fireEvent.click(view.getByTestId('desktop-nearby-tab-sculptures'));
      const sidebarAside = view.container.querySelector('aside.desktop-nearby-panel');
      assert.ok(sidebarAside);
      assert.equal(
        /Mint Land/i.test(sidebarAside.textContent || ''),
        false,
        '"Mint Land" must be removed from under Sculptures in the sidebar'
      );
      assert.ok(
        view.container.querySelector('header.desktop-nav')?.textContent?.includes('Mint Land'),
        'Primary Mint Land button remains accessible in top desktop navbar'
      );

      // 4) On Leaderboard view, Market button/icon is hidden
      RTL.fireEvent.click(view.getByTestId('nav-leaderboard-btn'));
      await RTL.waitFor(() => {
        assert.ok(view.getByLabelText('Creator Leaderboard'));
      });
      assert.equal(
        view.queryByTestId('desktop-sidebar-market-btn'),
        null,
        'Market icon/button must be hidden when viewing Leaderboard'
      );

      // 5) Gallery loads ONLY 10 square previews initially, then loads 10 more on scroll
      RTL.fireEvent.click(view.getByRole('button', { name: /^Gallery$/i }));
      await RTL.waitFor(() => {
        assert.equal(view.getAllByTestId('desktop-gallery-card').length, 10);
      });

      const initialThumbs = view.getAllByTestId('gallery-sculpture-thumb');
      assert.equal(initialThumbs.length, 10);
      for (const thumb of initialThumbs) {
        assert.equal(thumb.getAttribute('data-thumb-variant'), 'square');
        assert.equal(thumb.getAttribute('data-webgl-deferred'), 'false');
      }

      // Simulate scrolling near bottom of the gallery container -> loads next 10 (total 20)
      const galleryGrid = view.getByTestId('desktop-gallery-grid');
      Object.defineProperty(galleryGrid, 'scrollHeight', { value: 1200, configurable: true });
      Object.defineProperty(galleryGrid, 'clientHeight', { value: 500, configurable: true });
      Object.defineProperty(galleryGrid, 'scrollTop', { value: 650, configurable: true });
      RTL.fireEvent.scroll(galleryGrid);

      await RTL.waitFor(() => {
        assert.equal(view.getAllByTestId('desktop-gallery-card').length, 20);
      });

      // Click load-more fallback -> loads final 5 (total 25) and hides sentinel
      RTL.fireEvent.click(view.getByTestId('desktop-gallery-load-more-btn'));
      await RTL.waitFor(() => {
        assert.equal(view.getAllByTestId('desktop-gallery-card').length, 25);
        assert.equal(view.queryByTestId('desktop-gallery-load-more-btn'), null);
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('5. New Land Minted toast exposes Rename Land, Add 3D Item, and Copy Agent Prompt (with copy icon) buttons', async () => {
    const { default: SettingsSavedToast } = await loadJsxModule(
      'client/src/components/SettingsSavedToast.jsx'
    );
    const { notifySettingsSaved } = await import('../client/src/utils/toastNotice.js');

    let addClicked = false;
    let promptCopied = false;

    const view = RTL.render(React.createElement(SettingsSavedToast));

    await RTL.act(async () => {
      notifySettingsSaved(
        'Land "SHITTYHALL" minted! You can update your Land\'s name anytime in Land Settings.',
        {
          tone: 'success',
          title: 'New Land Minted',
          durationMs: 11000,
          actionLabel: 'Rename Land',
          actionType: 'open_land_manage',
          onAction: () => {},
          extraActions: [
            {
              label: 'Add 3D Item',
              emoji: '🧊',
              actionType: 'add_3d_item',
              testId: 'settings-toast-add-3d-item-btn',
              onAction: () => {
                addClicked = true;
              }
            },
            {
              label: 'Copy Agent Prompt',
              copiedLabel: 'Copied Prompt!',
              emoji: '📋',
              actionType: 'copy_agent_prompt',
              testId: 'settings-toast-copy-agent-prompt-btn',
              keepOpen: true,
              onAction: async () => {
                promptCopied = true;
              }
            }
          ]
        }
      );
    });

    assert.ok(view.getByTestId('settings-toast-action-btn').textContent.includes('Rename Land'));
    const addBtn = view.getByTestId('settings-toast-add-3d-item-btn');
    const copyBtn = view.getByTestId('settings-toast-copy-agent-prompt-btn');
    assert.ok(addBtn.textContent.includes('Add 3D Item'));
    assert.ok(copyBtn.textContent.includes('Copy Agent Prompt'));
    assert.ok(copyBtn.querySelector('img[src*="1f4cb"]'), 'Copy Agent Prompt button must include copy emoji');

    // Clicking Copy Agent Prompt triggers copy and keeps toast visible with confirmation
    await RTL.act(async () => {
      RTL.fireEvent.click(copyBtn);
    });
    assert.equal(promptCopied, true);
    assert.ok(view.getByTestId('settings-toast-copy-agent-prompt-btn').textContent.includes('Copied Prompt!'));

    // Clicking Add 3D Item triggers Add 3D Item flow and closes toast
    RTL.fireEvent.click(addBtn);
    assert.equal(addClicked, true);
    assert.equal(view.queryByTestId('settings-saved-toast'), null);

    // Also verify DesktopHub & MobileStudio wire both buttons into New Land Minted
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
    assert.match(desktopSrc, /settings-toast-add-3d-item-btn/);
    assert.match(desktopSrc, /settings-toast-copy-agent-prompt-btn/);
    assert.match(mobileSrc, /settings-toast-add-3d-item-btn/);
    assert.match(mobileSrc, /settings-toast-copy-agent-prompt-btn/);
  });

  test('6. Desktop model editing flashes the save disk button and folds top-right stats into an "i" button with explanations below key stats', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/parcels/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcel: {
              parcelId: 'GLAND-EDIT99',
              customName: 'Studio Den',
              ownerSub: 'u-owner',
              volume: {
                centerLat: 37.7749,
                centerLng: -122.4194,
                widthMeters: 40,
                depthMeters: 40,
                heightMeters: 40,
                rotationDeg: 0
              }
            },
            sculptures: []
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const { default: SculptureModal } = await loadJsxModule(
        'client/src/components/SculptureModal.jsx'
      );
      const sculpture = {
        id: 'sc-edit-1',
        title: 'Colossal Portrait',
        description: 'Desktop edit test model',
        parcelId: 'GLAND-EDIT99',
        parcelName: 'Studio Den',
        creatorSub: 'u-owner',
        parcelOwnerSub: 'u-owner',
        modelType: 'custom-3d',
        customModel: { format: 'glb', url: 'https://example.com/model.glb' },
        meshStats: { triangleCount: 80000, hasDraco: true },
        currentRev: 2,
        polScore: 95,
        chain: { royaltyPercent: 5 },
        qualifiesForContributorPool: true,
        scale: 2.5,
        anchorOffset: { dx: 3.2, dy: 0, dz: 1.5, yaw: 15 },
        voxels: [],
        voxelCount: 0
      };

      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user: { id: 'u-owner', username: 'sebah', walletAddress: '0x2222222222222222222222222222222222222222' },
          config: {},
          allParcels: [],
          allSculptures: [sculpture],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('viewer-save-btn'));
        assert.ok(view.getByTestId('sculpture-corner-stats'));
      });

      // 1) Save disk starts calm (not flashing) before edits
      const saveBtn = view.getByTestId('viewer-save-btn');
      assert.equal(saveBtn.getAttribute('data-flashing'), 'false');
      assert.equal(saveBtn.className.includes('is-flashing-save'), false);

      // Edit model position on desktop -> save disk immediately flashes!
      RTL.fireEvent.click(view.getByTestId('sculpture-studio-toggle'));
      const dxInput = view.getByTestId('sculpture-move-dx-input');
      RTL.fireEvent.change(dxInput, { target: { value: '5' } });

      await RTL.waitFor(() => {
        assert.equal(view.getByTestId('viewer-save-btn').getAttribute('data-flashing'), 'true');
        assert.ok(view.getByTestId('viewer-save-btn').className.includes('is-flashing-save'));
      });

      const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
      assert.match(cssSrc, /@keyframes viewerSaveDiskFlash/);
      assert.match(cssSrc, /\.viewer-edit-action-btn\.is-save\.is-dirty\.is-flashing-save/);

      // 2) Top-right stats are cleanly collapsed into an "i" button until clicked
      const cornerStats = view.getByTestId('sculpture-corner-stats');
      assert.equal(view.queryByTestId('sculpture-stats-popover'), null);
      const infoBtn = cornerStats.querySelector('.info-tip-btn');
      assert.ok(infoBtn, 'Top-right stats must render an "i" button');

      // Clicking "i" reveals Key Stats at top AND list of Explanations right below them
      RTL.fireEvent.click(infoBtn);
      const keyPills = view.getByTestId('sculpture-stats-key-pills');
      const explanations = view.getByTestId('sculpture-stats-explanations');
      assert.ok(keyPills.textContent.includes('GLB'));
      assert.ok(keyPills.textContent.includes('80,000 tris'));
      assert.ok(keyPills.textContent.includes('PoL 95/100'));
      assert.ok(keyPills.textContent.includes('5% Fee'));
      assert.ok(keyPills.textContent.includes('2.50×'));
      assert.ok(explanations.querySelectorAll('li').length >= 5);
      assert.match(explanations.textContent, /Proof of Location/i);
      assert.match(explanations.textContent, /Marketplace fee/i);
      assert.ok(
        Boolean(keyPills.compareDocumentPosition(explanations) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
        'Stat explanations list must appear strictly below the key stats pills'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
