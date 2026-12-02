import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Post-Mint "⚙️ Manage Land and Permissions 👀" Button, Specific-Land Focus & Hidden Wallet Info', () => {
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
      loader: { '.svg': 'dataurl' },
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
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-publish-manage-land-'));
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
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  afterEach(() => {
    cleanup?.();
    globalThis.fetch = origFetch;
  });

  after(() => {
    cleanup?.();
    globalThis.fetch = origFetch;
    try {
      dom?.window?.close?.();
    } catch {
      // ignore
    }
    if (outTmpDir) {
      try {
        fs.rmSync(outTmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  test('PublishSculptureModal bottom button shows "⚙️ Manage Land and Permissions 👀" and targets the exact published parcelId', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const openedParcelIds = [];
    const view = RTL.render(
      React.createElement(PublishSculptureModal, {
        config: {},
        user: {
          id: 'u-creator-1',
          name: 'Creator',
          username: 'creator',
          walletAddress: '0x1111111111111111111111111111111111111111'
        },
        isMobile: true,
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        polStats: { frames: 6, flow: 80 },
        location: { lat: 37.78, lng: -122.41, altitude: 10 },
        mintReceipt: {
          addedToExistingLand: false,
          mintedNewLand: true,
          parcelSculptureCount: 1,
          landDisplayName: 'Zebra Park',
          sculpture: {
            id: 'sc-zebra-1',
            title: 'Zebra Sculpture',
            parcelId: 'GLAND-ZEBRA99',
            parcelName: 'Zebra Park',
            voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
          },
          mint: { tokenId: 91, txHash: '0xabc123' },
          ipfs: { metadataCid: 'QmZebra123' }
        },
        onOpenManageLand: (pid) => openedParcelIds.push(pid),
        onViewInARPreview: () => {},
        onClose: () => {}
      })
    );

    const manageBtn = view.getByTestId('publish-manage-land-btn');
    assert.ok(manageBtn.textContent.includes('Manage Land and Permissions'));
    assert.ok(!manageBtn.textContent.includes('Manage Land & Contributors'));
    assert.ok(
      manageBtn.querySelector('img[src*="2699"], span'),
      'Button should include gear icon'
    );
    assert.ok(
      manageBtn.innerHTML.includes('2699') || manageBtn.textContent.includes('⚙️'),
      'Button should render gear emoji'
    );
    assert.ok(
      manageBtn.innerHTML.includes('1f440') || manageBtn.textContent.includes('👀'),
      'Button should render eyes emoji'
    );

    const congrats = view.getByTestId('publish-congrats-badge');
    assert.ok(!/wallet/i.test(congrats.textContent), 'Published congrats should not mention wallet');

    RTL.fireEvent.click(manageBtn);
    assert.deepEqual(openedParcelIds, ['GLAND-ZEBRA99']);
  });

  test('LandManagementModal in singleLandOnly + hideWalletInfo mode focuses ONLY the newly published Land and hides all wallet info', async () => {
    const { default: LandManagementModal } = await loadJsxModule(
      'client/src/components/LandManagementModal.jsx'
    );

    const makeParcel = (parcelId, customName, lat, lng) => ({
      parcelId,
      customName,
      displayName: customName,
      description: `Description for ${customName}`,
      centerLat: lat,
      centerLng: lng,
      settings: {
        allowAgentErase: true,
        allowContributorEdits: true,
        requireApproval: false,
        frozen: false,
        chatAccessMode: 'open',
        chatAllowAgents: true,
        chatName: ''
      },
      securityPolicy: {
        requirePasskeyUnlock: false,
        requireOrbUnlock: false,
        isAuto: true,
        lightingAdaptive: true
      },
      sculptures: [{ id: `sc-${parcelId}`, title: `${customName} Art`, voxelCount: 4 }],
      chatWhitelist: [
        {
          userSub: 'u-wl-1',
          username: 'friend_wl',
          name: '@friend_wl',
          walletAddress: '0x2222222222222222222222222222222222222222'
        }
      ],
      eligibleVisitors: [
        {
          userId: 'u-vis-1',
          username: 'visitor_irl',
          name: '@visitor_irl',
          isArtContributor: false,
          walletAddress: '0x3333333333333333333333333333333333333333'
        }
      ],
      contributors: [
        {
          contributorSub: 'u-con-1',
          username: 'artist_con',
          name: '@artist_con',
          walletAddress: '0x4444444444444444444444444444444444444444'
        }
      ],
      landDeed: {
        tokenId: 42,
        ownerAddress: '0x5555555555555555555555555555555555555555',
        chainName: 'Robinhood Chain Testnet',
        simulated: true
      }
    });

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) {
        return new Response(
          JSON.stringify({
            parcels: [
              makeParcel('GLAND-ALPHA01', 'Alpha Plaza', 37.77, -122.41),
              makeParcel('GLAND-MID02', 'Midtown Tower', 37.78, -122.42),
              makeParcel('GLAND-ZEBRA99', 'Zebra Park', 37.79, -122.43)
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/passkeys')) {
        return new Response(JSON.stringify({ passkeys: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const view = RTL.render(
      React.createElement(LandManagementModal, {
        user: {
          id: 'u-holder',
          name: 'Holder',
          username: 'holder',
          walletAddress: '0x5555555555555555555555555555555555555555'
        },
        initialParcelId: 'gland-zebra99',
        singleLandOnly: true,
        hideWalletInfo: true,
        isMobile: true,
        onClose: () => {}
      })
    );

    // Must load ONLY Zebra Park (matched case-insensitively), NOT Alpha Plaza!
    await RTL.waitFor(() => {
      const preview = view.getByTestId('land-mgmt-iso-preview');
      assert.equal(preview.getAttribute('data-parcel-id'), 'GLAND-ZEBRA99');
    });

    const modalEl = view.getByTestId('land-management-modal');
    assert.equal(modalEl.getAttribute('data-single-land'), 'true');
    assert.equal(modalEl.getAttribute('data-hide-wallet'), 'true');
    assert.ok(modalEl.textContent.includes('Manage Land and Permissions'));
    assert.ok(modalEl.textContent.includes('Zebra Park'));
    assert.ok(!modalEl.textContent.includes('Alpha Plaza'), 'Must not list other lands');
    assert.equal(
      view.queryByTestId('land-mgmt-lands-unfold-btn'),
      null,
      'Must hide My Lands all-lands selector bar'
    );

    // ALL wallet info must be hidden in this view!
    assert.equal(view.queryByTestId('land-deed-panel'), null, 'LandDeedPanel wallet section hidden');
    assert.equal(view.queryByTestId('land-deed-owner-wallet'), null);
    assert.equal(view.queryByTestId('land-whitelist-wallet'), null);
    assert.equal(view.queryByTestId('land-visitor-wallet'), null);
    assert.equal(view.queryByTestId('land-contributor-wallet'), null);
    assert.ok(!/0x[0-9a-f]{4}/i.test(modalEl.textContent), 'No 0x wallet addresses should be shown');
  });

  test('LandManagementModal falls back to /api/lands/:parcelId when newly published Land is not yet in /api/lands/mine', async () => {
    const { default: LandManagementModal } = await loadJsxModule(
      'client/src/components/LandManagementModal.jsx'
    );

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) {
        return new Response(
          JSON.stringify({
            parcels: [
              {
                parcelId: 'GLAND-OLD01',
                customName: 'Old Plaza',
                displayName: 'Old Plaza',
                settings: { chatAccessMode: 'open', chatAllowAgents: true },
                sculptures: []
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/lands/GLAND-BRANDNEW')) {
        return new Response(
          JSON.stringify({
            parcel: {
              parcelId: 'GLAND-BRANDNEW',
              customName: 'Fresh Sculpture Land',
              displayName: 'Fresh Sculpture Land',
              settings: { chatAccessMode: 'open', chatAllowAgents: true },
              securityPolicy: { isAuto: true, lightingAdaptive: true }
            },
            sculptures: [{ id: 'sc-new-1', title: 'Fresh Sculpture', voxelCount: 6 }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/passkeys')) {
        return new Response(JSON.stringify({ passkeys: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const view = RTL.render(
      React.createElement(LandManagementModal, {
        user: { id: 'u-holder', name: 'Holder', username: 'holder' },
        initialParcelId: 'GLAND-BRANDNEW',
        singleLandOnly: true,
        hideWalletInfo: true,
        isMobile: true,
        onClose: () => {}
      })
    );

    await RTL.waitFor(() => {
      const preview = view.getByTestId('land-mgmt-iso-preview');
      assert.equal(preview.getAttribute('data-parcel-id'), 'GLAND-BRANDNEW');
    });
    assert.ok(view.getByTestId('land-management-modal').textContent.includes('Fresh Sculpture Land'));
    assert.ok(!view.getByTestId('land-management-modal').textContent.includes('Old Plaza'));
  });
});
