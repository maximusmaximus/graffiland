import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  isLandAvailableForNightPlacement,
  resolveNightViewCalibrationAction
} from '../client/src/utils/arCalibrationManager.js';
import {
  canonicalizeCatalogUsageKey,
  CATALOG_SOURCES,
  extractUserModelSculptureId,
  hydrateCatalogUsageCounts,
  incrementCatalogModelUsage,
  listUserCreatedCatalogModels,
  loadUsageCountsMapForSearch,
  resetCatalogCacheForTests,
  resolveCatalogItemReference,
  search3dAssetCatalog
} from '../shared/catalogSearchService.mjs';
import { buildSculptureGlb } from '../shared/glb.mjs';
import {
  extractCustomModelInput,
  modelBytesToB64,
  validate3dModelUrl
} from '../shared/model3d.mjs';
import { upsertSculptureModelRow } from '../shared/mcp/landMutations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteAdapter(sqliteDb) {
  return {
    get: async (sql, params = []) => sqliteDb.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqliteDb.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => sqliteDb.prepare(sql).run(...params)
  };
}

function makeMockCatalogFetch() {
  return async (url) => {
    const u = String(url);
    if (u.includes('pixels/main/src/data/atlas-ids.json')) {
      return new Response(
        JSON.stringify([
          'acoustic_guitar',
          'cactus',
          'dragon_egg',
          'fire_sword',
          'office_chair',
          'race_car',
          'red_scarf'
        ]),
        { status: 200 }
      );
    }
    if (u.includes('xeroemoji-pile/main/src/data/top500.ts')) {
      return new Response(
        'export const TOP_EMOJI_IDS = ["1f525","1f409","1f680","1f451","1f335"] as const;',
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  };
}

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

describe('Night view pre-calibration routing & upgraded 3D model search/autocomplete/My Models/usage badges', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.night-search-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('1. resolveNightViewCalibrationAction auto-redirects to place_model on existing land and falls back to 2D map otherwise', () => {
    const activeLand = { parcelId: 'GLAND-NIGHT1', displayName: 'Ferry Plaza', isInside: true, frozen: false };
    const frozenLand = { parcelId: 'GLAND-FROZEN', displayName: 'Frozen Lot', isInside: true, frozen: true };
    const outsideLand = { parcelId: 'GLAND-FAR', displayName: 'Far Park', isInside: false, frozen: false };
    const archivedLand = { parcelId: 'GLAND-OLD', displayName: 'Old Lot', isInside: true, status: 'archived' };

    assert.equal(isLandAvailableForNightPlacement(activeLand), true);
    assert.equal(isLandAvailableForNightPlacement(frozenLand), false);
    assert.equal(isLandAvailableForNightPlacement(archivedLand), false);

    // Standing inside an active existing land -> automatic redirect to place model view
    const insideDecision = resolveNightViewCalibrationAction({ activeInsideLand: activeLand });
    assert.equal(insideDecision.action, 'place_model');
    assert.equal(insideDecision.land?.parcelId, 'GLAND-NIGHT1');

    // Active land frozen, but fallbackLands contains an open overlapping inside land
    const fallbackDecision = resolveNightViewCalibrationAction({
      activeInsideLand: frozenLand,
      fallbackLands: [outsideLand, activeLand]
    });
    assert.equal(fallbackDecision.action, 'place_model');
    assert.equal(fallbackDecision.land?.parcelId, 'GLAND-NIGHT1');

    // Not standing on any available existing land -> prompt with 2D map as primary button
    const mapDecision = resolveNightViewCalibrationAction({
      activeInsideLand: null,
      fallbackLands: [outsideLand, frozenLand]
    });
    assert.equal(mapDecision.action, 'prompt_2d_map');
    assert.equal(mapDecision.land, null);
  });

  test('2. AddLandItemModal displays night-view banner and 2D Map shortcut when opened via night view', async () => {
    const { default: AddLandItemModal } = await loadJsxModule('client/src/components/AddLandItemModal.jsx');
    let opened2DMap = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ items: [], totalMatches: 0, suggestions: [], sources: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    try {
      const view = RTL.render(
        React.createElement(AddLandItemModal, {
          parcel: {
            parcelId: 'GLAND-NIGHT1',
            customName: 'Ferry Building Plaza',
            volume: { widthMeters: 10, depthMeters: 10, heightMeters: 10 }
          },
          user: { id: 'u1', username: 'artist', walletAddress: '0x1234567890abcdef1234567890abcdef12345678' },
          nightViewNotice: { parcelId: 'GLAND-NIGHT1', landName: 'Ferry Building Plaza', autoRedirected: true },
          onOpen2DMap: () => {
            opened2DMap += 1;
          },
          onClose: () => {}
        })
      );

      const banner = view.getByTestId('add-item-night-view-banner');
      assert.match(banner.textContent, /night view detected/i);
      assert.match(banner.textContent, /existing lands/i);
      assert.match(banner.textContent, /until daytime/i);
      RTL.fireEvent.click(view.getByTestId('add-item-night-view-map-btn'));
      assert.equal(opened2DMap, 1);
    } finally {
      cleanup();
      globalThis.fetch = origFetch;
    }
  });

  test('3. KayKit (CC0) and BabylonJS repositories are indexed with immutable 40-char SHAs and resolve cleanly', async () => {
    resetCatalogCacheForTests();
    const fetchImpl = makeMockCatalogFetch();

    assert.ok(CATALOG_SOURCES.kaykit, 'Expected kaykit repository');
    assert.ok(CATALOG_SOURCES.babylon, 'Expected babylon repository');

    const kaykitRes = await search3dAssetCatalog({
      query: 'chest',
      source: 'kaykit',
      limit: 6,
      fetchImpl
    });
    assert.ok(kaykitRes.items.length > 0, 'Expected KayKit chest matches');
    assert.equal(kaykitRes.items[0].source, 'kaykit');
    assert.match(
      kaykitRes.items[0].modelUrl,
      /^https:\/\/cdn\.jsdelivr\.net\/gh\/KayKit-Game-Assets\/KayKit-Dungeon-Remastered-1\.0@[a-f0-9]{40}\/.+\.glb$/i
    );
    assert.ok(!kaykitRes.items[0].title.toLowerCase().includes('.gltf'), 'Title must strip .gltf');

    const resolvedKay = resolveCatalogItemReference({ catalogItemId: kaykitRes.items[0].id });
    assert.equal(resolvedKay?.modelUrl, kaykitRes.items[0].modelUrl);

    const babylonRes = await search3dAssetCatalog({
      query: 'cannon',
      source: 'babylon',
      limit: 6,
      fetchImpl
    });
    assert.ok(babylonRes.items.length > 0, 'Expected BabylonJS cannon match');
    assert.equal(babylonRes.items[0].source, 'babylon');
    assert.match(
      babylonRes.items[0].modelUrl,
      /^https:\/\/cdn\.jsdelivr\.net\/gh\/BabylonJS\/Assets@[a-f0-9]{40}\/meshes\/.+\.glb$/i
    );

    const resolvedBab = resolveCatalogItemReference({ catalogItemId: babylonRes.items[0].id });
    assert.equal(resolvedBab?.modelUrl, babylonRes.items[0].modelUrl);
  });

  test('4. Improved search relevance: partial word match, word-boundary precision, stemming, compounds, typos, and partial completion suggestions', async () => {
    resetCatalogCacheForTests();
    const fetchImpl = makeMockCatalogFetch();

    // Partial word match: "drag" -> Dragon / Dragon Egg top results + autocomplete suggestions
    const dragRes = await search3dAssetCatalog({
      query: 'drag',
      source: 'all',
      limit: 10,
      fetchImpl
    });
    assert.ok(dragRes.items.length > 0);
    assert.match(dragRes.items[0].title, /dragon/i);
    assert.ok(Array.isArray(dragRes.suggestions) && dragRes.suggestions.length > 0);
    assert.ok(
      dragRes.suggestions.some((s) => /^dragon/i.test(s.text) && s.completionSuffix.length > 0),
      `Expected partial completion for "drag", got ${JSON.stringify(dragRes.suggestions)}`
    );

    // Word-boundary relevance: "car" must rank Car / Race Car ahead of mid-word "Scarf"
    const carRes = await search3dAssetCatalog({
      query: 'car',
      source: 'pixels',
      limit: 10,
      fetchImpl
    });
    const raceCarIdx = carRes.items.findIndex((i) => i.rawId === 'race_car');
    const scarfIdx = carRes.items.findIndex((i) => i.rawId === 'red_scarf');
    assert.ok(raceCarIdx >= 0, 'Expected race_car match');
    if (scarfIdx >= 0) {
      assert.ok(raceCarIdx < scarfIdx, 'Word-boundary "Race Car" must outrank mid-word "Red Scarf"');
    }

    // Plural stemming: "chairs" matches "Office Chair"
    const chairsRes = await search3dAssetCatalog({
      query: 'chairs',
      source: 'pixels',
      limit: 6,
      fetchImpl
    });
    assert.ok(chairsRes.items.some((i) => i.rawId === 'office_chair'));

    // Compound matching: "racecar" matches "Race Car"
    const compoundRes = await search3dAssetCatalog({
      query: 'racecar',
      source: 'pixels',
      limit: 6,
      fetchImpl
    });
    assert.ok(compoundRes.items.some((i) => i.rawId === 'race_car'));

    // 1-edit typo tolerance: "dragn" still finds Dragon
    const typoRes = await search3dAssetCatalog({
      query: 'dragn',
      source: 'all',
      limit: 8,
      fetchImpl
    });
    assert.ok(typoRes.items.some((i) => /dragon/i.test(i.title)));

    // Multi-word partial completion: "fire sw" -> "fire Sword"
    const multiRes = await search3dAssetCatalog({
      query: 'fire sw',
      source: 'pixels',
      limit: 6,
      fetchImpl
    });
    assert.ok(multiRes.items.some((i) => i.rawId === 'fire_sword'));
    assert.ok(
      multiRes.suggestions.some((s) => /^fire sword$/i.test(s.text)),
      `Expected multi-word completion "Fire Sword", got ${JSON.stringify(multiRes.suggestions)}`
    );
  });

  test('5. My Models search by name, in-process GLB resolution (voxel + custom), and persistent usage count tracking', async () => {
    resetCatalogCacheForTests();
    const fetchImpl = makeMockCatalogFetch();
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(schemaSql);
    const db = createSqliteAdapter(sqlite);

    try {
      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'user-1',
          'artist@example.com',
          'Artist',
          'artist',
          '0x1111111111111111111111111111111111111111',
          '{}',
          now,
          now
        );
      // Insert a voxel sculpture made by user-1
      const sampleVoxels = [
        { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
        { x: 1, y: 0, z: 0, color: '#ff3e7f', material: 'matte' }
      ];
      sqlite
        .prepare(
          `INSERT INTO sculptures (
             id, title, description, creator_sub, creator_name, creator_email, recipient_address,
             lat, lng, parcel_id, geohash, voxels_json, voxel_count,
             pol_score, pol_json, proof_hash,
             ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
             chain_id, chain_name, contract_address, token_id, tx_hash,
             royalty_receiver, terms_accepted_version, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'sc_user_voxel_1',
          'Neon Phoenix Statue',
          'Hand-sprayed glowing phoenix',
          'user-1',
          '@artist',
          'artist@example.com',
          '0x1111111111111111111111111111111111111111',
          37.7955,
          -122.3937,
          'GLAND-HOME1',
          '9q8zn',
          JSON.stringify(sampleVoxels),
          sampleVoxels.length,
          95,
          '{}',
          'proof-1',
          'cid-meta-1',
          'cid-model-1',
          'cid-img-1',
          'https://gateway.pinata.cloud/ipfs/cid-meta-1',
          46630,
          'Robinhood Chain Testnet',
          '0x2222222222222222222222222222222222222222',
          '1',
          '0xabc',
          '0x1111111111111111111111111111111111111111',
          '2026-01',
          now
        );

      // 1. User's created model appears in listUserCreatedCatalogModels and ranks #1 when searching its name
      const userModels = await listUserCreatedCatalogModels(db, 'user-1', {
        apiOrigin: 'https://api.spray.land'
      });
      assert.equal(userModels.length, 1);
      assert.equal(userModels[0].id, 'user_model:sc_user_voxel_1');
      assert.equal(userModels[0].source, 'my_models');

      const searchRes = await search3dAssetCatalog({
        query: 'neon phoe',
        source: 'all',
        limit: 8,
        apiOrigin: 'https://api.spray.land',
        fetchImpl,
        userModels
      });
      assert.equal(searchRes.items[0].id, 'user_model:sc_user_voxel_1');
      assert.equal(searchRes.items[0].source, 'my_models');
      assert.ok(
        searchRes.suggestions.some((s) => s.isMyModel && /Neon Phoenix Statue/i.test(s.text)),
        'Expected autocomplete to suggest user-created model name'
      );

      // 2. In-process validation resolves `user_model:sc_user_voxel_1` into a valid GLB without external HTTP fetch
      assert.equal(
        extractUserModelSculptureId({ catalogItemId: 'user_model:sc_user_voxel_1' }),
        'sc_user_voxel_1'
      );
      const extracted = extractCustomModelInput({ catalogItemId: 'user_model:sc_user_voxel_1' });
      assert.equal(extracted.error, null);
      assert.equal(extracted.customModel.catalogItemId, 'user_model:sc_user_voxel_1');

      const validated = await validate3dModelUrl('user_model:sc_user_voxel_1', { db });
      assert.equal(validated.valid, true, validated.error || 'Expected valid in-process GLB');
      assert.equal(validated.format, 'glb');
      assert.ok(validated.bytes.length > 100);
      assert.equal(validated.suggestedTitle, 'Neon Phoenix Statue');

      // 3. Usage count starts at 1 for original user model, increments to 2 on re-placement, and catalog models start at 0 -> 1 -> 2
      const hydratedBefore = await hydrateCatalogUsageCounts(db, [
        searchRes.items[0],
        {
          id: 'kenney:blaster/blaster-a',
          source: 'kenney',
          modelUrl: 'https://cdn.jsdelivr.net/gh/maximusmaximus/kenney@deadbeefdeadbeefdeadbeefdeadbeefdeadbeef/3d/blaster/blaster-a.glb'
        }
      ]);
      assert.equal(hydratedBefore[0].usageCount, 1);
      assert.equal(hydratedBefore[1].usageCount, 0);

      // Canonicalization is commit-SHA agnostic
      assert.equal(
        canonicalizeCatalogUsageKey({
          modelUrl: 'https://cdn.jsdelivr.net/gh/shorepine/kenney@1111111111111111111111111111111111111111/3d/blaster/blaster-a.glb'
        }),
        'kenney:blaster/blaster-a'
      );

      // Simulate placing the user's model onto another land via upsertSculptureModelRow
      const glbBytes = buildSculptureGlb(sampleVoxels, { id: 'sc_user_voxel_1', title: 'Neon Phoenix Statue' });
      const checkedPlacement = extractCustomModelInput({
        modelFormat: 'glb',
        modelBase64: modelBytesToB64(glbBytes)
      });
      await upsertSculptureModelRow(db, {
        sculptureId: 'sc_placed_copy_1',
        parcelId: 'GLAND-OTHER',
        customModel: {
          ...checkedPlacement.customModel,
          externalUrl: '/api/sculptures/sc_user_voxel_1/model.glb',
          catalogItemId: 'user_model:sc_user_voxel_1'
        },
        ipfsResult: {}
      });
      // Re-updating the same sculpture row must NOT double count
      await upsertSculptureModelRow(db, {
        sculptureId: 'sc_placed_copy_1',
        parcelId: 'GLAND-OTHER',
        customModel: {
          ...checkedPlacement.customModel,
          scale: 1.5,
          externalUrl: '/api/sculptures/sc_user_voxel_1/model.glb',
          catalogItemId: 'user_model:sc_user_voxel_1'
        },
        ipfsResult: {}
      });

      // Also record 2 placements of the Kenney model
      await incrementCatalogModelUsage(db, { catalogItemId: 'kenney:blaster/blaster-a' });
      await incrementCatalogModelUsage(db, { catalogItemId: 'kenney:blaster/blaster-a' });

      const hydratedAfter = await hydrateCatalogUsageCounts(db, hydratedBefore);
      assert.equal(hydratedAfter[0].usageCount, 2, 'Original (1) + 1 re-placement = 2');
      assert.equal(hydratedAfter[1].usageCount, 2, 'Two catalog placements = 2');

      const usageMap = await loadUsageCountsMapForSearch(db);
      assert.equal(usageMap.get('kenney:blaster/blaster-a'), 2);
    } finally {
      sqlite.close();
    }
  });

  test('6. Catalog3DSearchBox renders KayKit/Babylon/My Models tabs, autocomplete chips + Tab completion, and circular usage badges on every model', async () => {
    const { default: Catalog3DSearchBox, formatCompactUsageCount } = await loadJsxModule(
      'client/src/components/Catalog3DSearchBox.jsx'
    );

    assert.equal(formatCompactUsageCount(0), '0');
    assert.equal(formatCompactUsageCount(42), '42');
    assert.equal(formatCompactUsageCount(1250), '1.3k');

    const origFetch = globalThis.fetch;
    const queriesSeen = [];
    globalThis.fetch = async (url) => {
      const u = new URL(String(url), 'https://api.spray.land');
      const q = u.searchParams.get('q') || '';
      queriesSeen.push(q);
      const isPartial = q.toLowerCase() === 'drag';
      return new Response(
        JSON.stringify({
          query: q,
          source: u.searchParams.get('source') || 'all',
          totalMatches: 3,
          suggestions: isPartial
            ? [
                { text: 'Dragon', completionSuffix: 'on', matchCount: 5, source: 'babylon', isMyModel: false },
                { text: 'Dragon Crown', completionSuffix: 'on Crown', matchCount: 1, source: 'my_models', isMyModel: true }
              ]
            : [],
          sources: [{ id: 'my_models', count: 2 }],
          items: [
            {
              id: 'user_model:sc_drag_1',
              rawId: 'sc_drag_1',
              source: 'my_models',
              sourceName: 'My Models',
              title: 'Dragon Crown',
              modelFormat: 'glb',
              modelUrl: 'https://api.spray.land/api/sculptures/sc_drag_1/model.glb',
              previewImageUrl: 'https://api.spray.land/preview.png',
              usageCount: 3
            },
            {
              id: 'babylon:Georgia-Tech-Dragon/dragonUV',
              rawId: 'Georgia-Tech-Dragon/dragonUV',
              source: 'babylon',
              sourceName: 'BabylonJS 3D',
              title: 'Dragon',
              modelFormat: 'glb',
              modelUrl: 'https://cdn.jsdelivr.net/gh/BabylonJS/Assets@c525fc55/meshes/Georgia-Tech-Dragon/dragonUV.glb',
              previewImageUrl: 'https://api.spray.land/preview2.png',
              usageCount: 0
            },
            {
              id: 'kaykit:chest_gold.gltf',
              rawId: 'chest_gold.gltf',
              source: 'kaykit',
              sourceName: 'KayKit 3D (CC0)',
              title: 'Chest Gold',
              modelFormat: 'glb',
              modelUrl: 'https://cdn.jsdelivr.net/gh/KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0@b0ca9bd9/addons/kaykit_dungeon_remastered/Assets/gltf/chest_gold.gltf.glb',
              previewImageUrl: 'https://api.spray.land/preview3.png',
              usageCount: 1420
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    try {
      const placed = [];
      const view = RTL.render(
        React.createElement(Catalog3DSearchBox, {
          onPlaceItem: async (item) => {
            placed.push(item.id);
          }
        })
      );

      // New repository tabs & My Models tab exist
      assert.ok(view.getByTestId('catalog-source-tab-kaykit'));
      assert.ok(view.getByTestId('catalog-source-tab-babylon'));
      assert.ok(view.getByTestId('catalog-source-tab-my_models'));

      // Wait for initial load & verify EVERY card has a circular usage badge (including 0, 3, 1.4k)
      const badges = await view.findAllByTestId('catalog-usage-badge');
      assert.equal(badges.length, 3);
      assert.deepEqual(
        badges.map((b) => b.textContent.trim()),
        ['3', '0', '1.4k']
      );

      // Type partial word "drag" -> inline ghost completion & clickable autocomplete chips render
      const input = view.getByTestId('catalog-search-input');
      RTL.fireEvent.change(input, { target: { value: 'drag' } });

      const chips = await view.findAllByTestId('catalog-autocomplete-chip');
      assert.equal(chips.length, 2);
      assert.match(chips[0].textContent, /Dragon/);
      assert.match(chips[1].textContent, /★Dragon Crown/);

      const ghost = view.getByTestId('catalog-inline-ghost');
      assert.equal(ghost.textContent, 'dragon'.replace(/^d/, 'd'));

      // Pressing Tab accepts the primary partial completion ("Dragon")
      RTL.fireEvent.keyDown(input, { key: 'Tab' });
      assert.equal(input.value, 'Dragon');

      // Placing a model optimistically increments its circle usage badge (0 -> 1)
      RTL.fireEvent.click(view.getByTestId('catalog-item-card-babylon:Georgia-Tech-Dragon/dragonUV'));
      RTL.fireEvent.click(view.getByTestId('catalog-place-selected-btn'));
      await RTL.waitFor(() => {
        assert.deepEqual(placed, ['babylon:Georgia-Tech-Dragon/dragonUV']);
      });
      const updatedBadges = view.getAllByTestId('catalog-usage-badge');
      assert.equal(updatedBadges[1].textContent.trim(), '1');
    } finally {
      cleanup();
      globalThis.fetch = origFetch;
    }
  });

  test('7. search3dAssetCatalog sort=most_used orders strictly by highest usageCount (including historical sculpture_models counts) without letting weak noise jump strong matches', async () => {
    resetCatalogCacheForTests();
    const fetchImpl = makeMockCatalogFetch();
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(schemaSql);
    const db = createSqliteAdapter(sqlite);

    try {
      const now = new Date().toISOString();
      // Record tracked usage in catalog_model_usage
      await incrementCatalogModelUsage(db, { catalogItemId: 'pixels:cactus' });
      await incrementCatalogModelUsage(db, { catalogItemId: 'pixels:cactus' });
      await incrementCatalogModelUsage(db, { catalogItemId: 'pixels:cactus' });
      await incrementCatalogModelUsage(db, { catalogItemId: 'pixels:dragon_egg' });
      // Also seed 5 historical rows directly in sculpture_models (simulating pre-migration placements)
      const histUrl =
        'https://huggingface.co/datasets/codepawl/pixel-atlas-glb/resolve/main/objects/acoustic_guitar/acoustic_guitar.glb';
      for (let i = 0; i < 5; i += 1) {
        sqlite
          .prepare(
            `INSERT INTO sculpture_models (
               sculpture_id, parcel_id, model_format, mime_type, source_type, model_url,
               model_cid, model_uri, gateway_url, inline_b64, byte_length, scale, rotation_y, updated_at
             ) VALUES (?, 'GLAND-HIST', 'glb', 'model/gltf-binary', 'ipfs', ?, '', '', '', '', 1024, 1, 0, ?)`
          )
          .run(`hist_sc_${i}`, histUrl, now);
      }

      const usageCounts = await loadUsageCountsMapForSearch(db);
      assert.equal(usageCounts.get('pixels:acoustic_guitar'), 5);
      assert.equal(usageCounts.get('pixels:cactus'), 3);
      assert.equal(usageCounts.get('pixels:dragon_egg'), 1);

      // Browse mode (empty query) with sort='most_used' overrides random=true and sorts strictly descending
      const browseMostUsed = await search3dAssetCatalog({
        query: '',
        source: 'pixels',
        sort: 'most_used',
        random: true,
        limit: 5,
        fetchImpl,
        usageCounts
      });
      assert.equal(browseMostUsed.sort, 'most_used');
      assert.deepEqual(
        browseMostUsed.items.slice(0, 3).map((it) => [it.id, it.usageCount]),
        [
          ['pixels:acoustic_guitar', 5],
          ['pixels:cactus', 3],
          ['pixels:dragon_egg', 1]
        ]
      );

      // Keyword search with sort='most_used': strong matches ("race_car") stay ahead of weak substring noise ("red_scarf")
      // even if "red_scarf" has a huge usage count!
      usageCounts.set('pixels:red_scarf', 99);
      usageCounts.set('pixels:race_car', 2);
      const carMostUsed = await search3dAssetCatalog({
        query: 'car',
        source: 'pixels',
        sort: 'most_used',
        limit: 6,
        fetchImpl,
        usageCounts
      });
      assert.equal(carMostUsed.sort, 'most_used');
      const raceIdx = carMostUsed.items.findIndex((it) => it.id === 'pixels:race_car');
      const scarfIdx = carMostUsed.items.findIndex((it) => it.id === 'pixels:red_scarf');
      assert.ok(raceIdx >= 0);
      if (scarfIdx >= 0) {
        assert.ok(raceIdx < scarfIdx, 'Strong word-boundary match must outrank weak substring match even in Most Used');
      }
    } finally {
      sqlite.close();
    }
  });

  test('8. Catalog3DSearchBox Most Used toggle requests sort=most_used without random=1, updates aria-pressed, and resets on New 6 shuffle', async () => {
    const { default: Catalog3DSearchBox } = await loadJsxModule(
      'client/src/components/Catalog3DSearchBox.jsx'
    );
    const origFetch = globalThis.fetch;
    const seenRequests = [];

    globalThis.fetch = async (url) => {
      const u = new URL(String(url), 'https://api.spray.land');
      const sort = u.searchParams.get('sort') || 'relevance';
      const random = u.searchParams.get('random') || '';
      seenRequests.push({ sort, random });
      const baseItems = [
        {
          id: 'kenney:tree',
          rawId: 'tree',
          source: 'kenney',
          sourceName: 'Kenney 3D (CC0)',
          title: 'Tree',
          modelFormat: 'glb',
          modelUrl: 'https://cdn.jsdelivr.net/gh/maximusmaximus/kenney@3694c687/3d/tree.glb',
          previewImageUrl: 'https://api.spray.land/t1.png',
          usageCount: 2
        },
        {
          id: 'kaykit:chest',
          rawId: 'chest',
          source: 'kaykit',
          sourceName: 'KayKit 3D (CC0)',
          title: 'Chest Gold',
          modelFormat: 'glb',
          modelUrl: 'https://cdn.jsdelivr.net/gh/KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0@b0ca9bd9/chest.glb',
          previewImageUrl: 'https://api.spray.land/t2.png',
          usageCount: 45
        }
      ];
      const ordered =
        sort === 'most_used'
          ? [...baseItems].sort((a, b) => b.usageCount - a.usageCount)
          : baseItems;
      return new Response(
        JSON.stringify({
          query: u.searchParams.get('q') || '',
          source: u.searchParams.get('source') || 'all',
          sort,
          totalMatches: ordered.length,
          suggestions: [],
          sources: [],
          items: ordered
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    try {
      const view = RTL.render(
        React.createElement(Catalog3DSearchBox, { onPlaceItem: async () => {} })
      );

      // Initial browse load uses random=1 and Most Used is off
      const initialBadges = await view.findAllByTestId('catalog-usage-badge');
      assert.deepEqual(initialBadges.map((b) => b.textContent.trim()), ['2', '45']);
      const mostUsedBtn = view.getByTestId('catalog-sort-most-used-btn');
      assert.equal(mostUsedBtn.getAttribute('aria-pressed'), 'false');

      // Clicking "Most Used" sets aria-pressed=true, sends sort=most_used with NO random=1, and reorders descending
      RTL.fireEvent.click(mostUsedBtn);
      assert.equal(mostUsedBtn.getAttribute('aria-pressed'), 'true');
      await RTL.waitFor(() => {
        const badges = view.getAllByTestId('catalog-usage-badge');
        assert.deepEqual(badges.map((b) => b.textContent.trim()), ['45', '2']);
      });
      const lastMostUsedReq = seenRequests[seenRequests.length - 1];
      assert.equal(lastMostUsedReq.sort, 'most_used');
      assert.equal(lastMostUsedReq.random, '');

      // Clicking "New 6" resets Most Used back to false and requests fresh random items
      RTL.fireEvent.click(view.getByTestId('catalog-shuffle-btn'));
      assert.equal(mostUsedBtn.getAttribute('aria-pressed'), 'false');
      await RTL.waitFor(() => {
        const lastReq = seenRequests[seenRequests.length - 1];
        assert.equal(lastReq.sort, 'relevance');
        assert.equal(lastReq.random, '1');
      });
    } finally {
      cleanup();
      globalThis.fetch = origFetch;
    }
  });
});
