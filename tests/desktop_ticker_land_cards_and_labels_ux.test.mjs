import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  buildPublicActivityFeed,
  deriveActivityFromClientState,
  formatRelativeActivityTime,
  sanitizePublicActorHandle
} from '../shared/activityFeed.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Desktop Land Cards Fit, Live Topbar Game Activity Ticker, Mobile 2D Out-of-the-Way Labels & Larger Label Buttons', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-ticker-labels-ux-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.CustomEvent = dom.window.CustomEvent;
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

  test('1. Activity feed sanitizes emails/hidden sculptures, merges multi-table events newest-first, and supports client fallback', () => {
    assert.equal(sanitizePublicActorHandle({ username: 'bigdog' }), '@bigdog');
    assert.equal(
      sanitizePublicActorHandle({ username: 'secret@gmail.com', fallbackName: 'user@example.com' }),
      'Explorer',
      'Email addresses must NEVER leak as public handles'
    );
    assert.equal(
      sanitizePublicActorHandle({ username: '', fallbackName: 'NovaBot', isAgent: true }),
      'AI Agent',
      'Raw AI agent names must stay hidden by default'
    );
    assert.equal(
      sanitizePublicActorHandle({
        username: 'bigdog',
        fallbackName: 'NovaBot',
        isAgent: true
      }),
      '@bigdog',
      'Paired AI agent defaults to primary human @username'
    );
    assert.equal(
      sanitizePublicActorHandle({
        username: 'bigdog',
        fallbackName: 'NovaBot',
        isAgent: true,
        showAgentNames: true
      }),
      'NovaBot',
      'Opted-in showAgentNames exposes clean agent name (UI renders dedicated AI pill)'
    );

    const feed = buildPublicActivityFeed({
      sculptures: [
        {
          id: 'sc-vis-1',
          title: 'BURGERY Brew 🍔',
          parcel_id: 'GLAND-01',
          parcel_name: 'BURGERY Brew Land',
          creator_sub: 'u-1',
          username: 'bigdog',
          hidden: 0,
          created_at: '2026-12-01T03:00:00.000Z'
        },
        {
          id: 'sc-hidden-1',
          title: 'Moderated Piece',
          parcel_id: 'GLAND-01',
          creator_sub: 'u-1',
          username: 'bigdog',
          hidden: 1,
          created_at: '2026-12-01T03:59:00.000Z'
        }
      ],
      lands: [
        {
          parcel_id: 'GLAND-02',
          custom_name: 'Neon Alley',
          owner_sub: 'u-2',
          username: 'sebuh',
          claimed_at: '2026-12-01T03:30:00.000Z'
        }
      ],
      questCompletions: [
        {
          id: 'qc-1',
          parcel_id: 'GLAND-02',
          sculpture_id: 'sc-vis-1',
          artist_sub: 'u-1',
          username: 'bigdog',
          xp_awarded: 75,
          custom_name: 'Neon Alley',
          created_at: '2026-12-01T03:45:00.000Z'
        }
      ],
      limit: 10
    });

    assert.equal(feed.length, 3, 'Hidden sculptures must be excluded');
    assert.equal(feed[0].id, 'quest:qc-1');
    assert.equal(feed[0].detail, '+75 XP');
    assert.equal(feed[1].id, 'land:GLAND-02');
    assert.equal(feed[1].actorHandle, '@sebuh');
    assert.equal(feed[2].id, 'sc:sc-vis-1');

    const derived = deriveActivityFromClientState({
      sculptures: [
        {
          id: 's1',
          title: 'Dragon',
          parcelId: 'GLAND-9',
          creatorUsername: 'maxartist',
          creatorSub: 'u-9',
          createdAt: '2026-12-01T03:55:00.000Z'
        }
      ],
      parcels: [
        {
          parcelId: 'GLAND-9',
          customName: 'Dragon Plaza',
          ownerUsername: 'maxartist',
          createdAt: '2026-12-01T03:40:00.000Z'
        }
      ]
    });
    assert.equal(derived.length, 2);
    assert.equal(derived[0].parcelName, 'Dragon Plaza');
    assert.equal(
      formatRelativeActivityTime('2026-12-01T03:50:00.000Z', Date.parse('2026-12-01T03:55:00.000Z')),
      '5m'
    );
  });

  test('2. GET /api/activity returns live sanitized game actions on Express server and is wired in Cloudflare Worker', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-activity-test-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    const db = getDb();

    // Seed public user, land, visible sculpture, and hidden sculpture
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'u-act-1',
      'private-email@example.com',
      'Private Real Name',
      'sprayhero',
      '0x1111111111111111111111111111111111111111',
      '{}',
      nowIso,
      nowIso
    );
    db.prepare(
      `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'GLAND-ACT01',
      '9q8yyk',
      37.7749,
      -122.4194,
      'u-act-1',
      '0x1111111111111111111111111111111111111111',
      '0x1111111111111111111111111111111111111111',
      1,
      nowIso
    );
    db.prepare(
      `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      'GLAND-ACT01',
      'u-act-1',
      '0x1111111111111111111111111111111111111111',
      'Sunset Roof',
      nowIso
    );
    db.prepare(
      `INSERT INTO sculptures (
        id, title, description, creator_sub, creator_name, creator_email, recipient_address,
        lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
        ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
        chain_id, chain_name, contract_address, token_id, tx_hash, royalty_receiver,
        hidden, terms_accepted_version, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'sc-act-1',
      'Neon Tiger',
      'Test art',
      'u-act-1',
      'Private Real Name',
      'private-email@example.com',
      '0x1111111111111111111111111111111111111111',
      37.7749,
      -122.4194,
      'GLAND-ACT01',
      '9q8yyk',
      '[]',
      15,
      90,
      '{}',
      '0xproof',
      'bafy1',
      'bafy2',
      'bafy3',
      '/api/ipfs/bafy1',
      46630,
      'Robinhood Chain Testnet',
      '0x2222222222222222222222222222222222222222',
      '1',
      '0xtx1',
      '0x1111111111111111111111111111111111111111',
      0,
      '2026-01',
      nowIso
    );

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const resp = await fetch(`http://127.0.0.1:${port}/api/activity?limit=10`);
      assert.equal(resp.status, 200);
      const rawText = await resp.text();
      assert.ok(!rawText.includes('private-email@example.com'), 'Activity feed must never leak email');
      const data = JSON.parse(rawText);
      assert.equal(data.ok, true);
      assert.ok(Array.isArray(data.actions) && data.actions.length >= 2);
      const scItem = data.actions.find((a) => a.sculptureId === 'sc-act-1');
      assert.ok(scItem);
      assert.equal(scItem.actorHandle, '@sprayhero');
      assert.equal(scItem.parcelName, 'Sunset Roof');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      try {
        db.close();
      } catch {
        // ignore if already closed
      }
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore Windows temp-dir lock
      }
    }

    // Worker also wires GET /api/activity using shared queryPublicActivityFeed
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /pathname === '\/api\/activity'/);
    assert.match(workerSrc, /queryPublicActivityFeed\(/);
  });

  test('3. DesktopLiveActivityTicker renders left/right gradients, scrolls on mouse wheel, and links directly to profile, land, and sculpture', async () => {
    const { default: DesktopLiveActivityTicker } = await loadJsxModule(
      'client/src/components/DesktopLiveActivityTicker.jsx'
    );

    const openedProfiles = [];
    const openedLands = [];
    const openedSculptures = [];

    const actions = [
      {
        id: 'sc:s1',
        type: 'sculpture_published',
        icon: '🎨',
        verb: 'sprayed',
        actorHandle: '@bigdog',
        actorProfileId: 'bigdog',
        targetName: 'BURGERY Brew',
        parcelId: 'GLAND-01',
        parcelName: 'BURGERY Brew Land',
        sculptureId: 's1',
        detail: '',
        createdAt: new Date().toISOString()
      },
      {
        id: 'land:GLAND-02',
        type: 'land_claimed',
        icon: '🗺️',
        verb: 'claimed',
        actorHandle: '@sebuh',
        actorProfileId: 'sebuh',
        targetName: 'Infsol HQ',
        parcelId: 'GLAND-02',
        parcelName: 'Infsol HQ',
        sculptureId: '',
        detail: '',
        createdAt: new Date(Date.now() - 120000).toISOString()
      }
    ];

    const view = RTL.render(
      React.createElement(DesktopLiveActivityTicker, {
        actions,
        onOpenProfile: (h) => openedProfiles.push(h),
        onOpenLand: (item) => openedLands.push(item),
        onOpenSculpture: (item) => openedSculptures.push(item)
      })
    );

    assert.ok(view.getByTestId('desktop-live-activity-ticker'));
    assert.ok(view.getByTestId('desktop-activity-fade-left'), 'Must render left gradient fade');
    assert.ok(view.getByTestId('desktop-activity-fade-right'), 'Must render right gradient fade');

    // Mouse wheel scrolls the horizontal ticker cleanly
    const scroller = view.getByTestId('desktop-activity-scroller');
    Object.defineProperty(scroller, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 300, configurable: true });
    scroller.scrollLeft = 0;
    RTL.fireEvent.wheel(scroller, { deltaY: 60 });
    assert.equal(scroller.scrollLeft, 60);

    // Click actor -> opens profile
    const actorBtns = view.getAllByTestId('desktop-activity-actor-btn');
    RTL.fireEvent.click(actorBtns[0]);
    assert.deepEqual(openedProfiles, ['bigdog']);

    // Click sculpture target -> opens sculpture; click separate land pill -> opens land
    const targetBtns = view.getAllByTestId('desktop-activity-target-btn');
    RTL.fireEvent.click(targetBtns[0]);
    assert.equal(openedSculptures.length, 1);
    assert.equal(openedSculptures[0].sculptureId, 's1');

    const landPillBtn = view.getByTestId('desktop-activity-land-btn');
    RTL.fireEvent.click(landPillBtn);
    assert.equal(openedLands.length, 1);
    assert.equal(openedLands[0].parcelId, 'GLAND-01');

    // Click land-claimed action target -> opens that land directly
    RTL.fireEvent.click(targetBtns[1]);
    assert.equal(openedLands.length, 2);
    assert.equal(openedLands[1].parcelId, 'GLAND-02');

    view.unmount();

    // DesktopHub places DesktopLiveActivityTicker strictly between .brand and .desktop-nav-actions
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    assert.match(
      desktopSrc,
      /<(?:div|button)\b[^>]*className="brand(?:\s+[^"]*)?"[^>]*>[\s\S]*?<DesktopLiveActivityTicker[\s\S]*?<div className="desktop-nav-actions">/
    );
  });

  test('4. Land list cards never crush vertically, Mobile 2D labels stay out of the way, and label buttons are much larger across all viewports', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const mapViewSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const plotVisitSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );

    // (A) Squished desktop/mobile land cards bug fixed: flex-shrink: 0 + flex: 0 0 auto + min-height
    assert.match(css, /\.desktop-nearby-item\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?flex-shrink:\s*0;/);
    assert.match(
      css,
      /\.desktop-land-item\.has-preview-bg,\s*\.mobile-land-card\.has-preview-bg\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?flex-shrink:\s*0;/
    );
    assert.match(css, /\.desktop-land-item\.has-preview-bg\s*\{[\s\S]*?min-height:\s*104px;/);

    // (B) Topbar live ticker fits between logo and right buttons with left & right gradient fades
    assert.match(css, /\.desktop-activity-ticker\s*\{[\s\S]*?flex:\s*1 1 auto;/);
    assert.match(css, /\.desktop-activity-fade\.is-left\s*\{[\s\S]*?linear-gradient\(90deg/);
    assert.match(css, /\.desktop-activity-fade\.is-right\s*\{[\s\S]*?linear-gradient\(270deg/);

    // (C) Mobile 2D labels stay cleanly outside the parcel polygon & de-overlapped
    assert.match(mapViewSrc, /is-outside-parcel/);
    assert.match(mapViewSrc, /reposition2dLandLabels/);
    assert.match(mapViewSrc, /L\.marker\(\[northLat,\s*pLng\]/);
    assert.match(css, /\.map-land-simple-label\.is-outside-parcel\s*\{[\s\S]*?-100%\s*-\s*14px/);
    assert.match(css, /\.map-land-simple-label\.is-outside-parcel\.is-below-parcel\s*\{/);
    assert.match(plotVisitSrc, /dockOutsideBox:\s*true/);
    assert.match(plotVisitSrc, /placeBelow\s*=/);

    // (D) Label action buttons are much larger across ALL working viewports (2D, 3D, Plot, Viewer, AR)
    assert.match(css, /\.map-land-label-copy-btn\s*\{[\s\S]*?min-width:\s*38px;[\s\S]*?min-height:\s*36px;/);
    assert.match(css, /\.map-land-label-search-btn\s*\{[\s\S]*?min-width:\s*38px;[\s\S]*?min-height:\s*36px;/);
    assert.match(css, /\.map3d-land-label-search-btn\s*\{[\s\S]*?min-width:\s*38px;[\s\S]*?min-height:\s*36px;/);
    assert.match(css, /\.map3d-land-label-copy-btn\s*\{[\s\S]*?min-width:\s*38px;[\s\S]*?min-height:\s*36px;/);
    assert.match(css, /\.plot-iso-land-search-btn\s*\{[\s\S]*?min-width:\s*42px;[\s\S]*?min-height:\s*40px;/);
    assert.match(css, /\.plot-iso-land-copy-btn\s*\{[\s\S]*?min-width:\s*42px;[\s\S]*?min-height:\s*40px;/);
    assert.match(css, /\.plot-iso-callout-open-btn\s*\{[\s\S]*?width:\s*34px;[\s\S]*?min-height:\s*38px;/);
    assert.match(css, /\.plot-iso-owner-action-btn\s*\{[\s\S]*?width:\s*34px;[\s\S]*?min-height:\s*38px;/);
    assert.match(
      css,
      /\.viewer-art-callout-action-btn,\s*\.map3d-artwork-action-btn\s*\{[\s\S]*?width:\s*32px;[\s\S]*?height:\s*32px;/
    );
    assert.match(css, /\.ar-floating-land-chat-btn\s*\{[\s\S]*?min-width:\s*42px;[\s\S]*?min-height:\s*40px;/);
  });
});
