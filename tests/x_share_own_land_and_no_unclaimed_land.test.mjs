import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import { buildLandShareToXUrl, buildShareToXUrl } from '../client/src/utils/clipboard.js';
import { buildMobileLocationAgentPrompt } from '../client/src/utils/mobileAgentPrompt.js';
import { scoutLands } from '../shared/agentQuestService.mjs';
import { buildLandSharePageHtml, buildSculptureSharePageHtml } from '../shared/landOgImage.mjs';
import { isPlaceholderLandName, resolveLandDisplayName } from '../shared/landVolume.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';

const ROOT = process.cwd();

describe('X Share Own-Land Copy & Removal of Unclaimed/Unnamed/Claimed Land Labels', () => {
  test('resolveLandDisplayName honors defaultName & fallback, strips placeholder names, and never returns Unnamed/Unclaimed/Claimed Land', () => {
    assert.equal(isPlaceholderLandName('Unnamed Land'), true);
    assert.equal(isPlaceholderLandName('Unclaimed Land'), true);
    assert.equal(isPlaceholderLandName('Claimed Land'), true);
    assert.equal(isPlaceholderLandName('Twin Palms'), false);

    assert.equal(resolveLandDisplayName({}, {}), 'Land');
    assert.equal(resolveLandDisplayName({ customName: '' }, { defaultName: 'SPRAY.LAND' }), 'SPRAY.LAND');
    assert.equal(resolveLandDisplayName({ customName: '' }, { defaultName: '' }), '');
    assert.equal(resolveLandDisplayName({ customName: '' }, { fallback: '' }), '');
    assert.equal(
      resolveLandDisplayName({ customName: 'Unclaimed Land', firstSculptureTitle: 'Neon Dragon' }),
      'Neon Dragon Land'
    );
    assert.equal(
      resolveLandDisplayName({ displayName: 'Claimed Land', customName: '' }, { defaultName: 'Land' }),
      'Land'
    );
    assert.equal(
      resolveLandDisplayName({ displayName: 'Unnamed Land', customName: 'Twin Palms' }),
      'Twin Palms'
    );
  });

  test('buildShareToXUrl & buildLandShareToXUrl refer to "my land" for owners and never emit claimed/unclaimed/unnamed land', () => {
    // 1. User shares IRL art on their own named land
    const ownNamed = new URL(
      buildShareToXUrl({
        title: 'L shape',
        landName: 'Twin Palms',
        parcelName: 'Twin Palms',
        sculptureId: 'sc-own-1',
        isOwnLand: true,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.equal(
      ownNamed.searchParams.get('text'),
      'Check out "L shape" on my land "Twin Palms" in 3D AR on Spray Land!'
    );

    // 2. User shares IRL art on a newly created land with auto-derived "{title} Land"
    const ownFresh = new URL(
      buildShareToXUrl({
        title: 'Cactus',
        landName: 'Cactus Land',
        parcelName: '',
        sculptureId: 'sc-own-2',
        isOwnLand: true,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.equal(
      ownFresh.searchParams.get('text'),
      'Check out "Cactus" on my land in 3D AR on Spray Land!'
    );

    // 3. Stale placeholder names ("Claimed Land", "Unclaimed Land", "Unnamed Land") are scrubbed
    for (const badName of ['Claimed Land', 'Unclaimed Land', 'Unnamed Land']) {
      const scrubbed = new URL(
        buildShareToXUrl({
          title: 'Starlight',
          landName: badName,
          parcelName: badName,
          sculptureId: 'sc-scrub',
          isOwnLand: true,
          apiBase: 'https://api.spray.land'
        })
      );
      const txt = scrubbed.searchParams.get('text') || '';
      assert.doesNotMatch(txt, /claimed land|unclaimed land|unnamed land/i);
      assert.equal(txt, 'Check out "Starlight" on my land in 3D AR on Spray Land!');
    }

    // 4. Visitor shares art on someone else's named land
    const visitorNamed = new URL(
      buildShareToXUrl({
        title: 'Solar Dragon',
        landName: 'Prometheus 🔥',
        parcelName: 'Prometheus 🔥',
        sculptureId: 'sc-vis-1',
        isOwnLand: false,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.equal(
      visitorNamed.searchParams.get('text'),
      'Check out "Solar Dragon" on "Prometheus 🔥" in 3D AR on Spray Land!'
    );

    // 5. Land share on X for owner (named vs unnamed) never leaks ?slug=unnamed-land
    const ownLandNamed = new URL(
      buildLandShareToXUrl({
        parcelId: 'GLAND-TWIN1',
        customName: 'Twin Palms',
        isOwnLand: true,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.match(ownLandNamed.searchParams.get('text') || '', /^Check out my land "Twin Palms" on Spray Land!/);

    const ownLandUnnamed = new URL(
      buildLandShareToXUrl({
        parcelId: 'GLAND-EMPTY1',
        customName: 'Unnamed Land',
        isOwnLand: true,
        apiBase: 'https://api.spray.land'
      })
    );
    assert.match(ownLandUnnamed.searchParams.get('text') || '', /^Check out my land on Spray Land!/);
    assert.equal(ownLandUnnamed.searchParams.get('url'), 'https://api.spray.land/share/land/GLAND-EMPTY1');
  });

  test('OG share HTML for empty/unnamed lands & sculptures never leaks Unnamed/Unclaimed/Claimed Land', () => {
    const landHtml = buildLandSharePageHtml({
      parcelId: 'GLAND-9R1652QK',
      parcel: { parcelId: 'GLAND-9R1652QK', customName: '', displayName: 'Unnamed Land' },
      sculptures: [],
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    assert.doesNotMatch(landHtml, /Unnamed Land|Unclaimed Land|Claimed Land|unnamed-land/i);

    const scHtml = buildSculptureSharePageHtml({
      sculptureId: 'sc-test-1',
      sculpture: { id: 'sc-test-1', title: 'Funny office face', parcelName: '' },
      parcel: { parcelId: 'GLAND-9R1652QK', customName: '', displayName: 'Unnamed Land' },
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    assert.doesNotMatch(scHtml, /Unnamed Land|Unclaimed Land|Claimed Land/i);
    assert.match(scHtml, /Funny office face/);
  });

  test('Mobile agent prompt, MCP tool schemas & scoutLands never refer to "unclaimed land"', async () => {
    const prompt = buildMobileLocationAgentPrompt({
      location: { lat: 39.7401, lng: -121.8512 },
      activeLand: null
    });
    assert.doesNotMatch(prompt, /unclaimed/i);
    assert.match(prompt, /open space/i);

    for (const tool of MCP_TOOLS) {
      assert.doesNotMatch(
        String(tool.description || ''),
        /unclaimed/i,
        `MCP tool ${tool.name} description must not mention "unclaimed"`
      );
    }

    const fakeDb = { all: async () => [] };
    const scoutOpen = await scoutLands(fakeDb, {
      lat: 37.785,
      lng: -122.405,
      radiusMeters: 1500,
      statusFilter: 'open'
    });
    assert.ok(scoutOpen.parcels.length > 0);
    assert.ok(scoutOpen.parcels.every((p) => p.status === 'open'));
    assert.equal(scoutOpen.openCount, scoutOpen.parcels.length);

    // Legacy statusFilter='unclaimed' remains accepted as an alias for 'open'
    const scoutLegacy = await scoutLands(fakeDb, {
      lat: 37.785,
      lng: -122.405,
      radiusMeters: 1500,
      statusFilter: 'unclaimed'
    });
    assert.ok(scoutLegacy.parcels.length > 0);
    assert.ok(scoutLegacy.parcels.every((p) => p.status === 'open'));
  });

  test('PublishSculptureModal X share button refers to "my land" for user-owned IRL art and excludes own-land phrasing on another owner land', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      HTMLElement: globalThis.HTMLElement,
      SVGElement: globalThis.SVGElement,
      Element: globalThis.Element,
      Node: globalThis.Node,
      MutationObserver: globalThis.MutationObserver,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame
    };
    Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true });
    Object.defineProperty(globalThis, 'SVGElement', { value: dom.window.SVGElement, configurable: true });
    Object.defineProperty(globalThis, 'Element', { value: dom.window.Element, configurable: true });
    Object.defineProperty(globalThis, 'Node', { value: dom.window.Node, configurable: true });
    Object.defineProperty(globalThis, 'MutationObserver', {
      value: dom.window.MutationObserver,
      configurable: true
    });
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    const outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-xshare-test-'));
    let rtlCleanup = null;
    try {
      const React = (await import('react')).default;
      const RTL = await import('@testing-library/react');
      rtlCleanup = RTL.cleanup;
      const outFile = path.join(outTmpDir, 'PublishSculptureModal.mjs');
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/studio/PublishSculptureModal.jsx')],
        outfile: outFile,
        bundle: true,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'empty' },
        external: ['react', 'react-dom', 'three', 'maplibre-gl', 'leaflet']
      });
      const { default: PublishSculptureModal } = await import(pathToFileURL(outFile).href);

      const user = { id: 'owner-user-1', username: 'bigdog', walletAddress: '0x1111111111111111111111111111111111111111' };

      // Case A: IRL art creating a new Land -> "on my land"
      const viewNew = RTL.render(
        React.createElement(PublishSculptureModal, {
          user,
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          mintReceipt: {
            mintedNewLand: true,
            addedToExistingLand: false,
            isLandOwner: true,
            parcelSculptureCount: 1,
            landDisplayName: 'Sky Torch Land',
            sculpture: {
              id: 'sc-new-1',
              title: 'Sky Torch',
              parcelId: 'GLAND-NEW11111',
              parcelName: '',
              landDisplayName: 'Sky Torch Land'
            }
          },
          onClose: () => {}
        })
      );
      const emittedShares = [];
      const onShareHub = (ev) => emittedShares.push(ev.detail);
      dom.window.addEventListener('sprayland:open-share-hub', onShareHub);

      RTL.fireEvent.click(viewNew.getByTestId('publish-share-btn'));
      assert.equal(
        emittedShares.at(-1)?.caption,
        'Check out "Sky Torch" on my land in 3D AR on SPRAY.LAND!'
      );
      RTL.cleanup();

      // Case B: IRL art added to user's own named Land -> 'on my land "Twin Palms"'
      const viewOwnExisting = RTL.render(
        React.createElement(PublishSculptureModal, {
          user,
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          activeTargetLand: { parcelId: 'GLAND-9R16561P', customName: 'Twin Palms', ownerSub: 'owner-user-1' },
          mintReceipt: {
            mintedNewLand: false,
            addedToExistingLand: true,
            isLandOwner: true,
            parcelSculptureCount: 4,
            landDisplayName: 'Twin Palms',
            sculpture: {
              id: 'sc-own-4',
              title: 'L shape',
              parcelId: 'GLAND-9R16561P',
              parcelName: 'Twin Palms',
              landDisplayName: 'Twin Palms'
            }
          },
          onClose: () => {}
        })
      );
      RTL.fireEvent.click(viewOwnExisting.getByTestId('publish-share-btn'));
      assert.equal(
        emittedShares.at(-1)?.caption,
        'Check out "L shape" on my land "Twin Palms" in 3D AR on SPRAY.LAND!'
      );
      RTL.cleanup();

      // Case C: IRL art added to another person's named Land -> 'on "Prometheus 🔥"' (NOT "my land")
      const viewOther = RTL.render(
        React.createElement(PublishSculptureModal, {
          user,
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          activeTargetLand: { parcelId: 'GLAND-9R1652ZV', customName: 'Prometheus 🔥', ownerSub: 'someone-else' },
          mintReceipt: {
            mintedNewLand: false,
            addedToExistingLand: true,
            isLandOwner: false,
            parcelSculptureCount: 5,
            landDisplayName: 'Prometheus 🔥',
            sculpture: {
              id: 'sc-other-5',
              title: 'Golden Torch',
              parcelId: 'GLAND-9R1652ZV',
              parcelName: 'Prometheus 🔥',
              landDisplayName: 'Prometheus 🔥'
            }
          },
          onClose: () => {}
        })
      );
      RTL.fireEvent.click(viewOther.getByTestId('publish-share-btn'));
      assert.equal(
        emittedShares.at(-1)?.caption,
        'Check out "Golden Torch" on "Prometheus 🔥" in 3D AR on SPRAY.LAND!'
      );
      dom.window.removeEventListener('sprayland:open-share-hub', onShareHub);
      RTL.cleanup();
    } finally {
      try {
        rtlCleanup?.();
      } catch {
        // ignore cleanup errors
      }
      fs.rmSync(outTmpDir, { recursive: true, force: true });
      for (const [k, v] of Object.entries(prevGlobals)) {
        Object.defineProperty(globalThis, k, { value: v, configurable: true });
      }
      dom.window.close();
    }
  });
});
