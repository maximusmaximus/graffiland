import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  classifyLandClaimError,
  formatRetryCountdown
} from '../client/src/utils/landClaimErrors.js';
import { getMyLandsWorkspace } from '../shared/mcp/landMutations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  const adapter = {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) ?? null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes), meta: { changes: Number(r.changes) } };
    }
  };
  return { sqlite, db: adapter };
}

describe('Land claim 429 classification helpers', () => {
  test('classifies AbuseGuard ABUSE_COOLDOWN 429 as rate_limit and never fabricates 21/21', () => {
    const err = Object.assign(
      new Error(
        'Temporary new Land creation limit reached. Please wait 24h (new accounts graduate to higher limits after 24h or enrolling a Passkey).'
      ),
      {
        status: 429,
        retryAfterSec: 86400,
        data: {
          error:
            'Temporary new Land creation limit reached. Please wait 24h (new accounts graduate to higher limits after 24h or enrolling a Passkey).',
          code: 'ABUSE_COOLDOWN',
          scope: 'land_create',
          retryAfterSec: 86400,
          cooldownLevel: 1,
          strikes: 1,
          reason: 'Sustained limit exceeded on new Land creation'
        }
      }
    );

    const out = classifyLandClaimError(err, {
      mintedCount: 0,
      totalCount: 1,
      mintStatus: { usedSlots: 3, maxSlots: 21, remainingSlots: 18, forfeitedSlots: 0 },
      nowMs: 1_700_000_000_000
    });

    assert.equal(out.kind, 'rate_limit');
    assert.equal(out.code, 'ABUSE_COOLDOWN');
    assert.equal(out.retryAfterSec, 86400);
    assert.equal(out.usedSlots, 3);
    assert.equal(out.maxSlots, 21);
    assert.equal(out.remainingSlots, 18);
    assert.match(out.message, /Temporary new Land creation limit reached/i);
  });

  test('classifies bare HTTP 429 RateLimitError and DUPLICATE_CONTENT / ABUSE_COOLING_BOX as rate_limit', () => {
    const bare429 = Object.assign(new Error('Too many requests on land_claim. Please retry in 45s.'), {
      status: 429,
      retryAfterSec: 45,
      data: { error: 'Too many requests on land_claim. Please retry in 45s.', retryAfterSec: 45 }
    });
    const out1 = classifyLandClaimError(bare429, { mintedCount: 1, totalCount: 3 });
    assert.equal(out1.kind, 'rate_limit');
    assert.equal(out1.code, 'RATE_LIMITED');
    assert.equal(out1.retryAfterSec, 45);
    assert.equal(out1.mintedCount, 1);
    assert.equal(out1.totalCount, 3);
    assert.equal(out1.remainingDrafts, 2);
    assert.equal(out1.usedSlots, null);

    const dup429 = Object.assign(new Error('Duplicate new Land creation detected.'), {
      status: 429,
      data: { code: 'DUPLICATE_CONTENT', retryAfterSec: 120 }
    });
    assert.equal(classifyLandClaimError(dup429).kind, 'rate_limit');
    assert.equal(classifyLandClaimError(dup429).code, 'DUPLICATE_CONTENT');

    const cooling429 = Object.assign(new Error('Temporarily restricted for 24h.'), {
      status: 429,
      data: { code: 'ABUSE_COOLING_BOX', retryAfterSec: 86400 }
    });
    assert.equal(classifyLandClaimError(cooling429).kind, 'rate_limit');
    assert.equal(classifyLandClaimError(cooling429).code, 'ABUSE_COOLING_BOX');
  });

  test('classifies STARTER_FREE_LAND_LIMIT_REACHED as starter_limit with exact slot counts', () => {
    const err = Object.assign(new Error('Free Desktop land limit reached (21/21).'), {
      status: 429,
      data: {
        code: 'STARTER_FREE_LAND_LIMIT_REACHED',
        usedSlots: 21,
        forfeitedSlots: 3,
        maxSlots: 21,
        remainingSlots: 0,
        unbuiltParcels: [{ parcelId: 'GLAND-9Q8YYK9P', displayName: 'Minted Terrace' }]
      }
    });

    const out = classifyLandClaimError(err);
    assert.equal(out.kind, 'starter_limit');
    assert.equal(out.code, 'STARTER_FREE_LAND_LIMIT_REACHED');
    assert.equal(out.usedSlots, 21);
    assert.equal(out.forfeitedSlots, 3);
    assert.equal(out.maxSlots, 21);
    assert.equal(out.remainingSlots, 0);
    assert.equal(out.unbuiltParcels.length, 1);
  });

  test('classifies non-429 errors as generic and formats retry countdown cleanly', () => {
    const err = Object.assign(new Error('Land overlaps an existing parcel.'), {
      status: 409,
      data: { code: 'OVERLAP' }
    });
    const out = classifyLandClaimError(err);
    assert.equal(out.kind, 'generic');
    assert.equal(out.message, 'Land overlaps an existing parcel.');

    assert.equal(formatRetryCountdown(0), '0s');
    assert.equal(formatRetryCountdown(45), '45s');
    assert.equal(formatRetryCountdown(60), '1m');
    assert.equal(formatRetryCountdown(125), '2m 5s');
    assert.equal(formatRetryCountdown(3600), '1h');
    assert.equal(formatRetryCountdown(5400), '1h 30m');
    assert.equal(formatRetryCountdown(86400), '24h');
  });
});

describe('getMyLandsWorkspace returns live mintStatus', () => {
  test('reports 3 unbuilt starter slots used and 18 open (excluding built lands)', async () => {
    const { sqlite, db } = createMemoryDb();
    const now = new Date().toISOString();
    const user = {
      id: 'user-three-lands',
      email: 'three@spray.land',
      name: 'Three Lands User',
      wallet_address: '0x1111111111111111111111111111111111111111'
    };

    sqlite
      .prepare(
        `INSERT INTO users (
           id, email, name, picture, username, bio, username_updated_at,
           wallet_address, encrypted_wallet_json, custom_payout_address,
           is_admin, created_at, last_login_at
         ) VALUES (?, ?, ?, '', 'threelands', '', '', ?, '{}', '', 0, ?, ?)`
      )
      .run(user.id, user.email, user.name, user.wallet_address, now, now);

    const insertParcel = sqlite.prepare(
      `INSERT INTO land_parcels (
         parcel_id, geohash, center_lat, center_lng,
         first_claimant_sub, first_claimant_address, latest_claimant_address, updated_at
       ) VALUES (?, ?, 37.77, -122.42, ?, ?, ?, ?)`
    );
    const insertSteward = sqlite.prepare(
      `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_type, status, claimed_at, updated_at)
       VALUES (?, ?, 'human', 'dormant', ?, ?)`
    );
    const insertCuration = sqlite.prepare(
      `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    );

    const parcelIds = ['GLAND-9Q8YYK1A', 'GLAND-9Q8YYK1B', 'GLAND-9Q8YYK1C', 'GLAND-9Q8YYK1D'];
    for (let i = 0; i < parcelIds.length; i += 1) {
      const pid = parcelIds[i];
      insertParcel.run(pid, `9q8yyk1${i}`, user.id, user.wallet_address, user.wallet_address, now);
      insertSteward.run(pid, user.id, now, now);
      insertCuration.run(pid, user.id, user.wallet_address, `Starter Plot ${i + 1}`, now);
    }

    // Add a visible sculpture to the 4th parcel so only 3 remain unbuilt
    sqlite
      .prepare(
        `INSERT INTO sculptures (
           id, title, description, creator_sub, creator_name, creator_email, recipient_address,
           lat, lng, parcel_id, geohash, place_name, voxels_json, voxel_count,
           pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
           ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
           royalty_receiver, hidden, terms_accepted_version, created_at
         ) VALUES (
           'sc-built-1', 'Built Art', 'Artwork on 4th land', ?, 'Three Lands User', ?, ?,
           37.77, -122.42, 'GLAND-9Q8YYK1D', '9q8yyk13', 'SF', '[]', 1,
           90, '{}', 'hash-b1', 'cid1', 'cid2', 'cid3',
           'https://ipfs.local', 46630, 'Robinhood Testnet', '0x0000000000000000000000000000000000000001', '1', '0xtxb1',
           '0x0000000000000000000000000000000000000002', 0, 'v5', ?
         )`
      )
      .run(user.id, user.email, user.wallet_address, now);

    const workspace = await getMyLandsWorkspace(db, { user });
    assert.ok(workspace.mintStatus, 'workspace should include mintStatus');
    assert.equal(workspace.mintStatus.usedSlots, 3);
    assert.equal(workspace.mintStatus.maxSlots, 21);
    assert.equal(workspace.mintStatus.remainingSlots, 18);
    assert.equal(workspace.mintStatus.forfeitedSlots, 0);
    assert.equal(workspace.mintStatus.unbuiltParcels.length, 3);
  });
});

describe('DesktopLandBuilderPanel cooldown vs starter-limit UI alerts', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let DesktopLandBuilderPanel;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.land-claim-429-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;

    const absIn = path.join(ROOT, 'client/src/components/DesktopLandBuilderPanel.jsx');
    const absOut = path.join(outTmpDir, 'DesktopLandBuilderPanel.mjs');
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
    const mod = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
    DesktopLandBuilderPanel = mod.default || mod.DesktopLandBuilderPanel;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('renders amber cooldown card with true 3/21 slots instead of false 21/21 limit on ABUSE_COOLDOWN', () => {
    cleanup();
    const view = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: [],
        ownedParcels: [],
        mintStatus: { usedSlots: 3, maxSlots: 21, remainingSlots: 18, forfeitedSlots: 0 },
        mintLimitError: {
          kind: 'rate_limit',
          code: 'ABUSE_COOLDOWN',
          message:
            'Temporary new Land creation limit reached. Please wait 24h (new accounts graduate to higher limits after 24h or enrolling a Passkey).',
          retryAfterSec: 86400,
          receivedAtMs: Date.now(),
          usedSlots: 3,
          maxSlots: 21,
          remainingSlots: 18,
          mintedCount: 1,
          totalCount: 3,
          remainingDrafts: 2
        },
        user: { id: 'u-new', name: 'New Artist' }
      })
    );

    // Static limits badge moved to User Profile; cooldown alert card preserves live true slot breakdown
    assert.equal(view.queryByTestId('land-limits-card'), null);
    assert.equal(view.queryByTestId('land-mint-capacity-badge'), null);

    const cooldownCard = view.getByTestId('mint-cooldown-notification');
    assert.ok(cooldownCard.textContent.includes('Anti-Spam Cooldown'));
    assert.ok(cooldownCard.textContent.includes('Temporary new Land creation limit reached'));
    assert.ok(view.getByTestId('mint-cooldown-timer').textContent.includes('Try again in 24h'));
    assert.ok(view.getByTestId('mint-cooldown-batch-note').textContent.includes('Minted 1 of 3 drafts'));
    assert.ok(view.getByTestId('mint-cooldown-slots-note').textContent.includes('3/21 used'));
    assert.ok(view.getByTestId('mint-cooldown-slots-note').textContent.includes('18 open'));

    // Crucially: must NEVER render the false 21/21 Free Desktop Land Limit Reached card
    assert.equal(view.queryByTestId('mint-limit-notification'), null);
    assert.ok(!cooldownCard.textContent.includes('21/21'));
    assert.ok(!cooldownCard.textContent.includes('21 unbuilt starter lands'));
    cleanup();
  });

  test('renders accurate expired-slot breakdown and avoids dangling colon when unbuiltParcels is empty', () => {
    cleanup();
    const view1 = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: [],
        ownedParcels: [],
        mintLimitError: {
          kind: 'starter_limit',
          usedSlots: 21,
          forfeitedSlots: 3,
          maxSlots: 21,
          unbuiltParcels: []
        },
        user: { id: 'u-full', name: 'Full User' }
      })
    );
    const limitCard1 = view1.getByTestId('mint-limit-notification');
    assert.ok(limitCard1.textContent.includes('18 unbuilt starter lands'));
    assert.ok(limitCard1.textContent.includes('3 expired starter slots'));
    assert.ok(!limitCard1.textContent.includes('existing lands first:'));
    assert.ok(limitCard1.textContent.includes('existing lands first.'));
    cleanup();

    const view2 = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: [],
        ownedParcels: [],
        mintLimitError: {
          kind: 'starter_limit',
          usedSlots: 21,
          forfeitedSlots: 21,
          maxSlots: 21,
          unbuiltParcels: []
        },
        user: { id: 'u-expired', name: 'Expired User' }
      })
    );
    const limitCard2 = view2.getByTestId('mint-limit-notification');
    assert.ok(limitCard2.textContent.includes('21/21 starter Desktop slots'));
    assert.ok(limitCard2.textContent.includes('expired unbuilt lands'));
    assert.ok(!limitCard2.textContent.includes('existing lands first:'));
    cleanup();
  });
});
