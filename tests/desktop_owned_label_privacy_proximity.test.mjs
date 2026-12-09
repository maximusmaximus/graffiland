import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  buildSafePublicSculptureMetadata,
  serializeSculptureRow
} from '../shared/sculpture.mjs';
import { isSculptureOwnedByUser } from '../client/src/utils/landMapHelpers.js';
import {
  DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS,
  DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  DESKTOP_MAP_MODEL_MIN_ZOOM,
  shouldLoadDesktopMapModel
} from '../client/src/utils/map3dSculptureLayer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Desktop Owned-Artwork Label Actions, Privacy Hardening & Proximity Model Loading', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let SculptureModal;
  let originalFetch;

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
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.ui-owned-label-privacy-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!dom.window.matchMedia) {
      dom.window.matchMedia = () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        }
      });
    }
    globalThis.matchMedia = dom.window.matchMedia;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 0,
        clipboard: {
          writeText: async (text) => {
            globalThis.__lastCopiedText = text;
          }
        }
      },
      configurable: true
    });
    Object.defineProperty(dom.window, 'navigator', {
      value: globalThis.navigator,
      configurable: true
    });
    originalFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    const mod = await loadJsxModule('client/src/components/SculptureModal.jsx');
    SculptureModal = mod.default;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    try {
      cleanup?.();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('isSculptureOwnedByUser matches creator, NFT wallet, or land owner only when signed in', () => {
    const owner = {
      id: 'user-owner-1',
      walletAddress: '0x1111111111111111111111111111111111111111'
    };
    const stranger = {
      id: 'user-stranger-2',
      walletAddress: '0x2222222222222222222222222222222222222222'
    };
    const sc = {
      id: 'sc-owned-1',
      title: 'Neon Totem',
      creatorSub: 'user-owner-1',
      recipientAddress: '0x1111111111111111111111111111111111111111',
      parcelId: 'GLAND-9Q8YYK'
    };
    assert.equal(isSculptureOwnedByUser(sc, { user: null }), false);
    assert.equal(isSculptureOwnedByUser(sc, { user: stranger }), false);
    assert.equal(isSculptureOwnedByUser(sc, { user: owner }), true);
    assert.equal(
      isSculptureOwnedByUser(
        { ...sc, creatorSub: 'other-artist', recipientAddress: '0x3333333333333333333333333333333333333333' },
        { user: stranger, ownedParcelIds: ['GLAND-9Q8YYK'] }
      ),
      true
    );
    assert.equal(
      isSculptureOwnedByUser({ ...sc, isPendingPreview: true }, { user: owner }),
      false
    );
  });

  test('Desktop SculptureModal label shows Edit, Delete (with warning confirmation), and Copy Link icons for owners only', async () => {
    let deleteCallCount = 0;
    let deletedCallbackId = '';
    globalThis.__lastCopiedText = '';
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts.method || 'GET').toUpperCase();
      if (u.includes('/api/sculptures/sc-desk-own') && method === 'DELETE') {
        deleteCallCount += 1;
        return new Response(JSON.stringify({ deleted: true, sculptureId: 'sc-desk-own' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/lands/')) {
        return new Response(
          JSON.stringify({
            parcel: {
              parcelId: 'GLAND-9Q8YYK',
              ownerSub: 'user-owner-1',
              customName: 'Cyber Plaza',
              volume: {
                centerLat: 37.7749,
                centerLng: -122.4194,
                widthMeters: 16,
                depthMeters: 16,
                heightMeters: 16
              }
            },
            sculptures: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const sampleSc = {
      id: 'sc-desk-own',
      title: 'Chrome Dragon',
      description: 'Owned desktop piece',
      creatorSub: 'user-owner-1',
      creatorName: '@owner',
      creatorUsername: 'owner',
      creatorEmail: 'secret-owner@example.com',
      hiddenBy: 'admin@secret.internal',
      recipientAddress: '0x1111111111111111111111111111111111111111',
      parcelId: 'GLAND-9Q8YYK',
      geohash: '9q8yyk8y',
      lat: 37.7749,
      lng: -122.4194,
      altitude: 0,
      modelType: 'voxel',
      voxelCount: 2,
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0, y: 1, z: 0, color: '#ff2e63' }
      ],
      chain: { royaltyPercent: 5, txHash: '0xabc' },
      ipfs: { metadataCid: 'bafy123' }
    };

    const ownerUser = {
      id: 'user-owner-1',
      username: 'owner',
      walletAddress: '0x1111111111111111111111111111111111111111'
    };

    // 1. Visitor (non-owner) must NOT see Edit / Delete / Copy action icons on label
    const visitorView = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: sampleSc,
        user: { id: 'user-other', walletAddress: '0x9999999999999999999999999999999999999999' },
        isDesktop: true,
        onClose: () => {}
      })
    );
    assert.ok(visitorView.getByTestId('viewer-art-callout-label'));
    assert.equal(visitorView.queryByTestId('viewer-art-callout-edit-btn'), null);
    assert.equal(visitorView.queryByTestId('viewer-art-callout-delete-btn'), null);
    assert.equal(visitorView.queryByTestId('viewer-art-callout-copy-btn'), null);
    visitorView.unmount();

    // 2. Owner on desktop sees Edit, Delete, and Copy Link icons right on the artwork label
    const ownerView = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: sampleSc,
        user: ownerUser,
        isDesktop: true,
        onSculptureDeleted: (id) => {
          deletedCallbackId = id;
        },
        onClose: () => {}
      })
    );

    const primaryLabel = ownerView.getByTestId('viewer-art-callout-label');
    assert.equal(primaryLabel.dataset.owner, 'true');
    const editBtn = ownerView.getByTestId('viewer-art-callout-edit-btn');
    const deleteBtn = ownerView.getByTestId('viewer-art-callout-delete-btn');
    const copyBtn = ownerView.getByTestId('viewer-art-callout-copy-btn');
    assert.ok(primaryLabel.contains(editBtn));
    assert.ok(primaryLabel.contains(deleteBtn));
    assert.ok(primaryLabel.contains(copyBtn));

    // Share button opens unified Share Hub with direct URL containing the sculpture ID
    const hubPayloads = [];
    const onHubOpen = (ev) => hubPayloads.push(ev.detail);
    dom.window.addEventListener('sprayland:open-share-hub', onHubOpen);
    try {
      await RTL.act(async () => {
        RTL.fireEvent.click(copyBtn);
      });
    } finally {
      dom.window.removeEventListener('sprayland:open-share-hub', onHubOpen);
    }
    assert.ok(
      String(hubPayloads.at(-1)?.shareUrl || globalThis.__lastCopiedText || '').includes('sc-desk-own'),
      'Share button should emit a direct URL containing the sculpture ID'
    );

    // Edit icon keeps Studio Editor open & focused
    await RTL.act(async () => {
      RTL.fireEvent.click(editBtn);
    });
    assert.ok(ownerView.getByTestId('sculpture-transform-studio'));

    // Delete icon MUST show warning confirmation modal BEFORE calling DELETE API
    await RTL.act(async () => {
      RTL.fireEvent.click(deleteBtn);
    });
    assert.equal(deleteCallCount, 0, 'Clicking delete icon must NOT delete before user confirms warning');
    const confirmModal = ownerView.getByTestId('delete-sculpture-confirm-modal');
    assert.equal(confirmModal.getAttribute('role'), 'alertdialog');
    assert.match(confirmModal.textContent || '', /cannot be undone/i);
    assert.match(confirmModal.textContent || '', /Chrome Dragon/i);

    // Clicking Cancel dismisses modal without deleting
    await RTL.act(async () => {
      RTL.fireEvent.click(ownerView.getByTestId('delete-sculpture-cancel-btn'));
    });
    assert.equal(ownerView.queryByTestId('delete-sculpture-confirm-modal'), null);
    assert.equal(deleteCallCount, 0);

    // Clicking Delete again -> Confirm Delete permanently calls DELETE API
    await RTL.act(async () => {
      RTL.fireEvent.click(deleteBtn);
    });
    await RTL.act(async () => {
      RTL.fireEvent.click(ownerView.getByTestId('delete-sculpture-confirm-btn'));
    });
    assert.equal(deleteCallCount, 1);
    assert.equal(deletedCallbackId, 'sc-desk-own');
    ownerView.unmount();
  });

  test('Data-leak hardening: public serializer, metadata export, land mutations & desktop snapshot never leak emails or hiddenBy', () => {
    const rawRow = {
      id: 'sc-priv-1',
      title: 'Stealth Cube',
      description: 'Public description',
      creator_sub: '1092837465',
      creator_name: '@stealth',
      creator_username: 'stealth',
      creator_email: 'private-artist@gmail.com',
      recipient_address: '0x1111111111111111111111111111111111111111',
      lat: 37.77,
      lng: -122.41,
      altitude: 0,
      parcel_id: 'GLAND-9Q8YYK',
      geohash: '9q8yyk8y',
      voxels_json: '[]',
      voxel_count: 1,
      proof_of_location_json: '{}',
      hidden: 1,
      hidden_reason: 'Moderation check',
      hidden_by: 'admin-mod@spray.land',
      royalty_bps: 500,
      created_at: '2026-11-30T00:00:00Z'
    };

    const nonAdminSerialized = serializeSculptureRow(rawRow, { includeAdminFields: false });
    assert.equal(nonAdminSerialized.creatorEmail, undefined, 'Non-admin view must not receive creatorEmail');
    assert.equal(nonAdminSerialized.hiddenBy, undefined, 'Non-admin view must not receive admin hiddenBy email');
    assert.equal(nonAdminSerialized.hiddenReason, 'Moderation check');

    const adminSerialized = serializeSculptureRow(rawRow, { includeAdminFields: true });
    assert.equal(adminSerialized.creatorEmail, 'private-artist@gmail.com');
    assert.equal(adminSerialized.hiddenBy, 'admin-mod@spray.land');

    // Public metadata JSON export strips all private/internal fields even if passed an admin object
    const publicMeta = buildSafePublicSculptureMetadata(adminSerialized, {
      ownerAddress: adminSerialized.ownerAddress,
      elevation: null,
      parcelFrozen: false
    });
    assert.equal(publicMeta.creatorEmail, undefined);
    assert.equal(publicMeta.creatorSub, undefined);
    assert.equal(publicMeta.hiddenBy, undefined);
    assert.equal(publicMeta.hiddenReason, undefined);
    assert.equal(publicMeta.voxels, undefined);
    assert.equal(publicMeta.previewDataUrl, undefined);

    // Static check: SculptureMetadataPanel copy button uses buildSafePublicSculptureMetadata (not raw { ...sculpture })
    const metaPanelSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'sculpture', 'SculptureMetadataPanel.jsx'),
      'utf8'
    );
    assert.ok(metaPanelSrc.includes('buildSafePublicSculptureMetadata('));
    assert.ok(!metaPanelSrc.includes('const metaClean = { ...sculpture }'));

    // Static check: landMutations.mjs does not emit email in contributor / whitelist / eligible visitor serializers
    const landMutSrc = fs.readFileSync(
      path.join(ROOT, 'shared', 'mcp', 'landMutations.mjs'),
      'utf8'
    );
    assert.ok(!landMutSrc.includes('email: row.email'));
    assert.ok(!landMutSrc.includes('email: row.contributor_email'));
    assert.ok(!landMutSrc.includes('email: r.email'));

    // Static check: DesktopHub localStorage snapshot omits raw voxels and ownerUserId
    const hubSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'DesktopHub.jsx'),
      'utf8'
    );
    const snapIdx = hubSrc.indexOf('function summarizeSculptureSnapshot');
    const snapBlock = hubSrc.slice(snapIdx, snapIdx + 700);
    assert.ok(!snapBlock.includes('voxels:'));
    assert.ok(!snapBlock.includes('ownerUserId:'));
  });

  test('Desktop 3D Map proximity model loading only loads models within a few blocks (~350m) at neighborhood zoom', () => {
    const centerLat = 37.7749;
    const centerLng = -122.4194;
    // ~111m per 0.001 deg latitude
    const near1BlockLat = centerLat + 0.001; // ~111m
    const near3BlocksLat = centerLat + 0.003; // ~333m
    const hysteresisLat = centerLat + 0.0037; // ~411m
    const far6BlocksLat = centerLat + 0.006; // ~667m

    assert.equal(DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS, 350);
    assert.equal(DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS, 460);
    assert.equal(DESKTOP_MAP_MODEL_MIN_ZOOM, 14.5);

    // Within 1–3 blocks at neighborhood zoom -> LOAD
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: near1BlockLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 16.5
      }),
      true
    );
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: near3BlocksLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 15.0
      }),
      true
    );

    // 6+ blocks away -> DO NOT LOAD
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: far6BlocksLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 17.0
      }),
      false
    );

    // Close geographically, but zoomed out at city level -> DO NOT LOAD
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: near1BlockLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 12.2
      }),
      false
    );

    // Hysteresis: already loaded at ~411m stays loaded; moves past 460m -> EVICTED
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: hysteresisLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 14.0,
        currentlyLoaded: true
      }),
      true
    );
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: far6BlocksLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 16.5,
        currentlyLoaded: true
      }),
      false
    );
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: near1BlockLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 13.0,
        currentlyLoaded: true
      }),
      false
    );

    // Selected sculpture or pending preview always loads even when farther away
    assert.equal(
      shouldLoadDesktopMapModel({
        scLat: far6BlocksLat,
        scLng: centerLng,
        viewCenterLat: centerLat,
        viewCenterLng: centerLng,
        viewZoom: 11.0,
        isSelected: true
      }),
      true
    );

    // Verify MapView3D enables proximityGating and DesktopHub avoids global voxel downloads
    const mapSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'MapView3D.jsx'),
      'utf8'
    );
    assert.ok(mapSrc.includes('proximityGating: true'));
    assert.ok(mapSrc.includes('threeLayerRef.current?.setViewport?.'));

    const hubSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'DesktopHub.jsx'),
      'utf8'
    );
    assert.match(hubSrc, /api\.listSculptures\(\{[\s\S]*?includeVoxels:\s*false[\s\S]*?compact:\s*true/);
    assert.match(hubSrc, /bbox:\s*initialBbox/);
    assert.ok(hubSrc.includes('radiusMeters: DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS'));
  });
});
