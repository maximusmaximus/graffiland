import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildPublicStatusSnapshot,
  decodeCoarseGeohash,
  recordScheduledStatusProbe,
  renderStatusAtomFeed,
  renderStatusBadgeSvg,
  renderStatusMarkdown
} from '../shared/statusService.mjs';
import { auditPublicArchiveZeroPii } from '../shared/landArchiveExport.mjs';
import { handleMcpJsonRpc } from '../shared/mcpService.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import {
  AGENT_SKILL_DEFINITIONS,
  buildAgentSkillMarkdown,
  buildAgentSkillsIndex,
  buildOpenApiSpec,
  sha256Hex
} from '../shared/agentDiscovery.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.resolve(__dirname, '../worker/schema.sql'), 'utf8');

function createSeededStatusDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  const now = '2026-12-08T07:00:00.000Z';
  sqlite
    .prepare(
      `INSERT INTO users (id, email, name, username, profile_public, show_agent_names, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES ('google:111222333444', 'private@example.com', 'Ada', 'ada', 1, 0, '0x000000000000000000000000000000000000dEaD', '{"secret":"nope"}', ?, ?)`
    )
    .run(now, now);
  sqlite
    .prepare(
      `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
       VALUES ('GLAND-STAT0001', '9q8yyk8y', 37.7749, -122.4194, 'google:111222333444', '0x000000000000000000000000000000000000dEaD', '0x000000000000000000000000000000000000dEaD', 1, ?)`
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES ('GLAND-STAT0001', 'google:111222333444', '0x000000000000000000000000000000000000dEaD', 'Crystal Park', ?)`
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO land_view_stats (parcel_id, page_views, in_person_views, updated_at)
       VALUES ('GLAND-STAT0001', 42, 7, ?)`
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO sculptures (
        id, title, description, creator_sub, creator_name, creator_email, recipient_address,
        lat, lng, parcel_id, geohash, country, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
        ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
        chain_id, chain_name, contract_address, token_id, tx_hash,
        simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
      ) VALUES (
        'sc-st-1', 'Blaster A', 'Catalog model', 'google:111222333444', 'Ada', 'private@example.com',
        '0x000000000000000000000000000000000000dEaD', 37.7749, -122.4194, 'GLAND-STAT0001', '9q8yyk8y', 'US',
        '[]', 12, 98, '{}', '0x11', 'cid1', 'cid2', 'cid3', 'https://ipfs.example/1',
        46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '1', '0xabc1',
        0, 500, '0x000000000000000000000000000000000000dEaD', 'v1', 0, ?
      )`
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, model_url, byte_length, updated_at)
       VALUES ('sc-st-1', 'GLAND-STAT0001', 'glb', 'model/gltf-binary', 'url', 'https://cdn.jsdelivr.net/gh/maximusmaximus/kenney@3694c68/3d/blaster/blaster-a.glb', 24000, ?)`
    )
    .run(now);

  return {
    raw: sqlite,
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes || 0) };
    }
  };
}

describe('Public Status API, Probe History, MCP Status Tools & Discovery', () => {
  test('recordScheduledStatusProbe & buildPublicStatusSnapshot emit zero-PII full telemetry + 8 model sources', async () => {
    const db = createSeededStatusDb();
    const mockR2 = {
      async get(key) {
        if (key === '_meta/dr-manifest-latest.json') {
          return {
            text: async () =>
              JSON.stringify({
                snapshotId: 'sprayland-dr-20261208T060000Z',
                capturedAt: '2026-12-08T06:00:00.000Z',
                encryption: { ciphertextBytes: 4200000, ciphertextSha256Short: 'deadbeef1234' },
                database: { rawSqlBytes: 32000000, tableCount: 73, totalRows: 4500 },
                kv: { keyCount: 19 },
                ipfs: { indexedCidCount: 1200 },
                destinations: [{ id: 'github-dr-vault', status: 'ok', immutable: false }]
              })
          };
        }
        if (key === '_meta/dr-drill-latest.json') {
          return {
            text: async () =>
              JSON.stringify({
                checkedAt: '2026-12-07T08:00:00.000Z',
                passed: true,
                mode: 'full-decrypt-restore',
                integrityCheck: 'ok',
                checkedTables: 73,
                totalActualRows: 4500
              })
          };
        }
        return null;
      }
    };

    const probe = await recordScheduledStatusProbe(db, {
      probeExternalModels: false,
      nowIso: '2026-12-08T07:00:00.000Z'
    });
    assert.equal(probe.overallStatus, 'operational');

    const snap = await buildPublicStatusSnapshot(db, {
      r2Bucket: mockR2,
      nowIso: '2026-12-08T07:30:00.000Z'
    });

    assert.equal(snap.overview.overallStatus, 'operational');
    assert.equal(snap.overview.uptime90dPct, 100);
    assert.equal(snap.network.uptimeDays90.length, 90);
    assert.equal(snap.models.sources.length, 8);
    assert.ok(snap.models.totalAssetsIndexed >= 13700);
    const kenney = snap.models.sources.find((s) => s.id === 'kenney');
    assert.equal(kenney.placedOnLands, 1);

    assert.equal(snap.features.items.length, 26);
    assert.equal(snap.stats.users, 1);
    assert.equal(snap.stats.lands, 1);
    assert.equal(snap.stats.activeSculptures, 1);
    assert.equal(snap.stats.totalPageViews, 42);
    assert.equal(snap.stats.totalInPersonViews, 7);
    assert.equal(snap.stats.countries, 1);
    assert.equal(snap.stats.worldDensity.length, 1);
    assert.equal(snap.backups.health, 'healthy');
    assert.equal(snap.backups.lastRestoreDrill.passed, true);

    // Zero-PII gate on full status response
    const serialized = JSON.stringify(snap);
    assert.equal(serialized.includes('private@example.com'), false);
    assert.equal(serialized.includes('google:111222333444'), false);
    assert.equal(serialized.includes('nope'), false);
    assert.equal(auditPublicArchiveZeroPii(snap).ok, true);

    // Coarse geohash decoder sanity check (San Francisco 9q8)
    const sf = decodeCoarseGeohash('9q8');
    assert.ok(sf.lat > 36 && sf.lat < 39 && sf.lng > -124 && sf.lng < -121);
  });

  test('renderStatusMarkdown, renderStatusAtomFeed, and renderStatusBadgeSvg produce valid output', async () => {
    const db = createSeededStatusDb();
    const snap = await buildPublicStatusSnapshot(db, { nowIso: '2026-12-08T07:30:00.000Z' });

    for (const sec of ['overview', 'network', 'models', 'features', 'stats', 'lands', 'backups']) {
      const md = renderStatusMarkdown(snap, sec);
      assert.ok(md.startsWith('---\n'), `${sec} should include YAML frontmatter`);
      assert.ok(md.includes('get_network_status'), `${sec} should list MCP tools`);
    }

    const xml = renderStatusAtomFeed(snap);
    assert.ok(xml.startsWith('<?xml version="1.0"'));
    assert.ok(xml.includes('<feed xmlns="http://www.w3.org/2005/Atom">'));
    assert.ok(xml.includes('All Systems Operational'));

    const svg = renderStatusBadgeSvg({ label: 'SPRAY.LAND', value: 'operational', tone: 'ok' });
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.includes('#00f5d4'));
  });

  test('4 new public MCP status tools execute with zero auth while protected tools still enforce auth', async () => {
    const db = createSeededStatusDb();
    assert.equal(MCP_TOOLS.length, 63);

    const callAnon = (name, args = {}) =>
      handleMcpJsonRpc(db, {
        rpcBody: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        apiOrigin: 'https://api.spray.land'
      });

    const netRes = await callAnon('get_network_status', { includeHistory: false });
    const netData = JSON.parse(netRes.result.content[0].text);
    assert.equal(netData.overview.overallStatus, 'operational');
    assert.equal(netData.uptimeDays90, undefined);

    const modRes = await callAnon('get_model_catalog_status', { source: 'kenney' });
    const modData = JSON.parse(modRes.result.content[0].text);
    assert.equal(modData.sources.length, 1);
    assert.equal(modData.sources[0].id, 'kenney');

    const featRes = await callAnon('get_feature_status', { category: 'agentic_mcp' });
    const featData = JSON.parse(featRes.result.content[0].text);
    assert.ok(featData.items.length >= 4);
    assert.ok(featData.items.every((f) => f.category === 'agentic_mcp'));

    const statsRes = await callAnon('get_global_stats', { includeTopLands: false });
    const statsData = JSON.parse(statsRes.result.content[0].text);
    assert.equal(statsData.stats.lands, 1);
    assert.equal(statsData.stats.topPublicLands, undefined);

    // Private write/read tools MUST still require pairing or agent JWT!
    await assert.rejects(() => callAnon('get_my_profile'), /pairing|auth/i);
  });

  test('OpenAPI spec and Agent Skills index register status endpoints & SHA-256 skill digest', async () => {
    const spec = buildOpenApiSpec();
    assert.ok(spec.paths['/api/public/status']);
    assert.ok(spec.paths['/api/public/status/{section}']);
    assert.ok(spec.paths['/api/public/lands/{parcelId}/export']);

    const def = AGENT_SKILL_DEFINITIONS.find((s) => s.name === 'sprayland-status-and-archive');
    assert.ok(def);
    const md = buildAgentSkillMarkdown('sprayland-status-and-archive');
    const idx = await buildAgentSkillsIndex();
    const entry = idx.skills.find((s) => s.name === 'sprayland-status-and-archive');
    assert.equal(entry.digest, `sha256:${await sha256Hex(md)}`);
  });

  test('Worker fetch() serves /api/public/status, Markdown negotiation, badge.svg, feed.xml & /share/status[.png] without TDZ errors', async () => {
    const workerMod = await import('../worker/src/index.js');
    const worker = workerMod.default;
    const db = createSeededStatusDb();
    const d1Shim = {
      prepare(sql) {
        let params = [];
        return {
          bind(...args) {
            params = args;
            return this;
          },
          first: async () => db.raw.prepare(sql).get(...params) || null,
          all: async () => ({ results: db.raw.prepare(sql).all(...params) || [] }),
          run: async () => {
            const r = db.raw.prepare(sql).run(...params);
            return { success: true, meta: { changes: Number(r.changes || 0) } };
          }
        };
      }
    };
    const env = {
      DB: d1Shim,
      PUBLIC_URL: 'https://spray.land',
      API_ORIGIN: 'https://api.spray.land',
      ROBINHOOD_NETWORK: 'testnet',
      SESSION_SECRET: 'test-session-secret-for-unit-test-only-32chars',
      WALLET_ENCRYPTION_KEY: 'test-wallet-enc-key-for-unit-test-only-32chars'
    };
    const ctx = { waitUntil() {} };

    const rJson = await worker.fetch(new Request('https://api.spray.land/api/public/status'), env, ctx);
    assert.equal(rJson.status, 200);
    const body = await rJson.json();
    assert.equal(body.overview.overallStatus, 'operational');
    assert.equal(body.stats.lands, 1);

    const rMd = await worker.fetch(
      new Request('https://spray.land/status/', { headers: { Accept: 'text/markdown' } }),
      env,
      ctx
    );
    assert.equal(rMd.status, 200);
    assert.match(rMd.headers.get('content-type') || '', /text\/markdown/);
    assert.ok(Number(rMd.headers.get('x-markdown-tokens')) > 0);

    const rBadge = await worker.fetch(new Request('https://spray.land/status/badge.svg'), env, ctx);
    assert.equal(rBadge.status, 200);
    assert.match(rBadge.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.equal(rBadge.headers.get('x-status-source'), 'live-status-d1');

    // Named /status/badge-<metric>.svg & /api/public/status/badge-<metric>.svg serve live D1 shields
    const namedBadgeChecks = [
      { url: 'https://spray.land/status/badge-lands.svg', expectLabel: 'virtual lands', expectVal: '>1<' },
      { url: 'https://spray.land/status/badge-artworks.svg', expectLabel: '3D artworks', expectVal: />[0-9]+</ },
      { url: 'https://spray.land/status/badge-uptime.svg', expectLabel: 'uptime 90d', expectVal: /%/ },
      { url: 'https://spray.land/status/badge-models.svg', expectLabel: '3D models', expectVal: /[0-9],[0-9]{3}/ },
      { url: 'https://spray.land/status/badge-backup.svg', expectLabel: 'DR backup', expectVal: /svg/ },
      { url: 'https://api.spray.land/api/public/status/badge-lands.svg', expectLabel: 'virtual lands', expectVal: '>1<' }
    ];
    for (const check of namedBadgeChecks) {
      const rNamed = await worker.fetch(new Request(check.url), env, ctx);
      assert.equal(rNamed.status, 200, check.url);
      assert.match(rNamed.headers.get('content-type') || '', /image\/svg\+xml/, check.url);
      assert.equal(rNamed.headers.get('x-status-source'), 'live-status-d1', check.url);
      const svg = await rNamed.text();
      assert.ok(svg.includes(check.expectLabel), `${check.url} should include label ${check.expectLabel}`);
      if (typeof check.expectVal === 'string') {
        assert.ok(svg.includes(check.expectVal), `${check.url} should include ${check.expectVal}`);
      } else {
        assert.match(svg, check.expectVal, check.url);
      }
    }

    const rFeed = await worker.fetch(new Request('https://spray.land/status/feed.xml'), env, ctx);
    assert.equal(rFeed.status, 200);
    assert.match(rFeed.headers.get('content-type') || '', /application\/atom\+xml/);

    const rShareHtml = await worker.fetch(
      new Request('https://api.spray.land/share/status/models?source=kenney'),
      env,
      ctx
    );
    assert.equal(rShareHtml.status, 200);
    const shareHtml = await rShareHtml.text();
    assert.ok(shareHtml.includes('property="og:image:width" content="1200"'));

    const rSharePng = await worker.fetch(
      new Request('https://api.spray.land/share/status/overview.png'),
      env,
      ctx
    );
    assert.equal(rSharePng.status, 200);
    assert.equal(rSharePng.headers.get('content-type'), 'image/png');
    assert.equal(rSharePng.headers.get('x-og-source'), 'live-status-d1');
    assert.match(rSharePng.headers.get('x-og-content-sig') || '', /^og-[0-9a-f]{8}$/);
    const pngBytes = new Uint8Array(await rSharePng.arrayBuffer());
    assert.equal(pngBytes[0], 137);
    assert.equal(pngBytes[1], 80);
    assert.equal(pngBytes[2], 78);
    assert.equal(pngBytes[3], 71);

    // spray.land/status/og/*.png serves live D1 counts (fixes 0/0 build-time fallback)
    const rLiveStatusOg = await worker.fetch(
      new Request('https://spray.land/status/og/overview.png?v=og-deadbeef'),
      env,
      ctx
    );
    assert.equal(rLiveStatusOg.status, 200);
    assert.equal(rLiveStatusOg.headers.get('content-type'), 'image/png');
    assert.equal(rLiveStatusOg.headers.get('x-og-source'), 'live-status-d1');
    assert.equal(
      rLiveStatusOg.headers.get('x-og-content-sig'),
      rSharePng.headers.get('x-og-content-sig'),
      'static /status/og/overview.png matches live /share/status/overview.png signature'
    );
    const liveOgBytes = new Uint8Array(await rLiveStatusOg.arrayBuffer());
    assert.equal(liveOgBytes[0], 137);
    assert.equal(liveOgBytes[1], 80);

    const rLiveModelOg = await worker.fetch(
      new Request('https://spray.land/status/og/model-kenney.png'),
      env,
      ctx
    );
    assert.equal(rLiveModelOg.status, 200);
    assert.equal(rLiveModelOg.headers.get('content-type'), 'image/png');
    assert.equal(rLiveModelOg.headers.get('x-og-source'), 'live-status-d1');

    // Outage-safe fallthrough: if D1 throws on /status/og/*.png, falls through to env.ASSETS
    const staticFallbackStub = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const envWithAssets = {
      ...env,
      ASSETS: {
        fetch: async (req) =>
          new Response(staticFallbackStub, {
            status: 200,
            headers: {
              'content-type': 'image/png',
              'x-static-fallback': new URL(req.url).pathname
            }
          })
      }
    };
    const rUnknownModel = await worker.fetch(
      new Request('https://spray.land/status/og/model-nonexistent999.png'),
      envWithAssets,
      ctx
    );
    assert.equal(rUnknownModel.headers.get('x-static-fallback'), '/status/og/model-nonexistent999.png');

    // Missing DB binding falls through directly to pre-rendered static env.ASSETS PNG & SVG badges
    const rNoDbFallback = await worker.fetch(
      new Request('https://spray.land/status/og/overview.png'),
      { ...envWithAssets, DB: null },
      ctx
    );
    assert.equal(rNoDbFallback.status, 200);
    assert.equal(rNoDbFallback.headers.get('x-static-fallback'), '/status/og/overview.png');

    const rNoDbBadgeFallback = await worker.fetch(
      new Request('https://spray.land/status/badge-lands.svg'),
      { ...envWithAssets, DB: null },
      ctx
    );
    assert.equal(rNoDbBadgeFallback.status, 200);
    assert.equal(rNoDbBadgeFallback.headers.get('x-static-fallback'), '/status/badge-lands.svg');

    // Simulated D1 query outage still returns a valid 200 image/png without 500ing
    const envOutage = {
      ...envWithAssets,
      DB: {
        prepare() {
          throw new Error('simulated D1 outage');
        }
      }
    };
    const rOutagePng = await worker.fetch(
      new Request('https://spray.land/status/og/overview.png'),
      envOutage,
      ctx
    );
    assert.equal(rOutagePng.status, 200);
    assert.equal(rOutagePng.headers.get('content-type'), 'image/png');
    const outageBytes = new Uint8Array(await rOutagePng.arrayBuffer());
    assert.equal(outageBytes[0], 137);
    assert.equal(outageBytes[1], 80);
  });
});
