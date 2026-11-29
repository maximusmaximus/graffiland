import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'node:test';
import worker from '../worker/src/index.js';
import {
  buildA2AAgentCard,
  buildAiCatalogManifest,
  buildAuthMd,
  buildOAuthAuthorizationServerMetadata,
  buildPoppyManifest,
  buildRobotsTxt,
  buildSearchResultsMarkdown,
  DEFAULT_API_ORIGIN
} from '../shared/agentDiscovery.mjs';
import {
  clearWebBotAuthCache,
  inspectWebBotAuthHeaders,
  jwkThumbprint,
  resolveSignatureAgentDirectory,
  verifyWebBotAuthRequest,
  webBotAuthRateLimit
} from '../shared/webBotAuth.mjs';

const AGENT_ORIGIN = 'https://signer.example.com';
const DIRECTORY_URL = `${AGENT_ORIGIN}/.well-known/http-message-signatures-directory`;

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicJwk = publicKey.export({ format: 'jwk' });
const keyid = await jwkThumbprint(publicJwk);
const other = crypto.generateKeyPairSync('ed25519');

function signRequest(
  targetUrl,
  {
    method = 'GET',
    created,
    expires,
    key = privateKey,
    kid = keyid,
    tag = 'web-bot-auth',
    agent = AGENT_ORIGIN,
    tamperAuthority
  } = {}
) {
  const url = new URL(targetUrl);
  const now = Math.floor(Date.now() / 1000);
  const c = created ?? now - 5;
  const e = expires ?? now + 60;
  const agentHeader = `"${agent}"`;
  const params = `("@authority" "signature-agent");created=${c};expires=${e};keyid="${kid}";alg="ed25519";tag="${tag}"`;
  const base = [
    `"@authority": ${tamperAuthority || url.host}`,
    `"signature-agent": ${agentHeader}`,
    `"@signature-params": ${params}`
  ].join('\n');
  const sig = crypto.sign(null, Buffer.from(base), key).toString('base64');
  return {
    method,
    headers: {
      'Signature-Agent': agentHeader,
      'Signature-Input': `sig1=${params}`,
      Signature: `sig1=:${sig}:`
    }
  };
}

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v) {
      store.set(k, v);
    }
  };
}

function directoryFetch(counter, jwks = { keys: [{ ...publicJwk }] }) {
  return async (url) => {
    counter.calls += 1;
    counter.urls.push(String(url));
    if (String(url) !== DIRECTORY_URL) return new Response('nope', { status: 404 });
    return new Response(JSON.stringify(jwks), {
      status: 200,
      headers: { 'Content-Type': 'application/http-message-signatures-directory+json' }
    });
  };
}

describe('RFC 9421 Web Bot Auth verification', () => {
  beforeEach(() => clearWebBotAuthCache());

  test('verifies a valid Ed25519 signature against the Signature-Agent directory JWKS', async () => {
    const counter = { calls: 0, urls: [] };
    const target = 'https://spray.land/.well-known/api-catalog';
    const req = { url: target, ...signRequest(target) };
    const info = inspectWebBotAuthHeaders(req.headers);
    assert.equal(info.present, true);
    assert.equal(info.agent, AGENT_ORIGIN);
    assert.equal(info.keyid, keyid);
    assert.equal(info.isWebBotAuthTag, true);
    assert.deepEqual(info.components, ['@authority', 'signature-agent']);

    const verdict = await verifyWebBotAuthRequest(req, {
      kv: makeKv(),
      fetchImpl: directoryFetch(counter)
    });
    assert.equal(verdict.verified, true, verdict.reason);
    assert.equal(verdict.agentOrigin, AGENT_ORIGIN);
    assert.deepEqual(counter.urls, [DIRECTORY_URL]);
  });

  test('rejects tampered, wrong-key, expired, stale, untagged and unknown-key signatures', async () => {
    const target = 'https://spray.land/llms.txt';
    const fetchImpl = directoryFetch({ calls: 0, urls: [] });
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      [{ tamperAuthority: 'evil.example' }, 'bad_signature'],
      [{ key: other.privateKey }, 'bad_signature'],
      [{ created: now - 120, expires: now - 10 }, 'expired'],
      [{ created: now + 600, expires: now + 900 }, 'created_in_future'],
      [{ tag: 'other' }, 'missing_web_bot_auth_tag'],
      [{ kid: 'not-a-real-thumbprint' }, 'unknown_keyid']
    ];
    for (const [opts, reason] of cases) {
      clearWebBotAuthCache();
      const verdict = await verifyWebBotAuthRequest(
        { url: target, ...signRequest(target, opts) },
        { fetchImpl }
      );
      assert.equal(verdict.verified, false);
      assert.equal(verdict.reason, reason, JSON.stringify(opts));
    }
    const noExpires = signRequest(target, { created: now - 1000 });
    noExpires.headers['Signature-Input'] = noExpires.headers['Signature-Input'].replace(
      /;expires=\d+/,
      ''
    );
    const stale = await verifyWebBotAuthRequest({ url: target, ...noExpires }, { fetchImpl });
    assert.equal(stale.reason, 'stale');
  });

  test('refuses SSRF-prone Signature-Agent values without fetching', async () => {
    for (const bad of [
      'http://signer.example.com',
      'https://127.0.0.1',
      'https://localhost',
      'https://[::1]',
      'https://foo.internal',
      'https://u:p@x.example.com',
      'https://x.example.com:8443'
    ]) {
      assert.equal(resolveSignatureAgentDirectory(bad), null, bad);
    }
    assert.equal(
      resolveSignatureAgentDirectory('"https://signer.example.com/some/path"').directoryUrl,
      DIRECTORY_URL
    );
    const counter = { calls: 0, urls: [] };
    const target = 'https://spray.land/robots.txt';
    const verdict = await verifyWebBotAuthRequest(
      { url: target, ...signRequest(target, { agent: 'https://169.254.169.254' }) },
      { fetchImpl: directoryFetch(counter) }
    );
    assert.equal(verdict.reason, 'invalid_signature_agent');
    assert.equal(counter.calls, 0);
  });

  test('caches the agent JWKS in KV so repeat verifications skip the network', async () => {
    const counter = { calls: 0, urls: [] };
    const kv = makeKv();
    const target = 'https://api.spray.land/api/mcp';
    for (let i = 0; i < 3; i += 1) {
      clearWebBotAuthCache(); // drop per-isolate memory so the KV layer is exercised
      const verdict = await verifyWebBotAuthRequest(
        { url: target, ...signRequest(target, { method: 'POST' }) },
        { kv, fetchImpl: directoryFetch(counter) }
      );
      assert.equal(verdict.verified, true);
    }
    assert.equal(counter.calls, 1);
    assert.ok(kv.store.has(`wba:jwks:${DIRECTORY_URL}`));
  });

  test('verified agents get a higher read rate limit keyed by agent origin', () => {
    assert.deepEqual(webBotAuthRateLimit(null, { key: '1.2.3.4', maxRequests: 30 }), {
      key: '1.2.3.4',
      maxRequests: 30,
      verified: false
    });
    assert.deepEqual(
      webBotAuthRateLimit(
        { verified: true, agentOrigin: AGENT_ORIGIN },
        { key: '1.2.3.4', maxRequests: 30 }
      ),
      { key: `wba:${AGENT_ORIGIN}`, maxRequests: 90, verified: true }
    );
  });
});

function makeEnv(extra = {}) {
  return {
    PUBLIC_URL: 'https://spray.land',
    API_ORIGIN: 'https://api.spray.land',
    SESSION_SECRET: 'test-session-secret-32-chars-minimum-001',
    WALLET_ENCRYPTION_KEY: 'test-wallet-enc-key-32-chars-minimum-001',
    DB: {
      prepare(sql) {
        return {
          bind() {
            return this;
          },
          async first() {
            return /COUNT/i.test(sql) ? { cnt: 1 } : { ok: 1 };
          },
          async all() {
            if (/FROM land_parcels/i.test(sql)) {
              return {
                results: [
                  {
                    parcel_id: 'GLAND-1',
                    slug: 'twin-palms',
                    custom_name: 'Twin Palms',
                    updated_at: '2026-11-28'
                  }
                ]
              };
            }
            if (/FROM sculptures/i.test(sql))
              return {
                results: [
                  {
                    id: 'sc-1',
                    title: 'Palm Mural',
                    description: 'Twin palms',
                    place_name: 'LA',
                    created_at: '2026-11-28'
                  }
                ]
              };
            if (/FROM users/i.test(sql))
              return { results: [{ username: 'bigdog', created_at: '2026-11-28' }] };
            return { results: [] };
          }
        };
      }
    },
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/favicon.svg') {
          return new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } });
        }
        return new Response('<!doctype html><div id="root"></div>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
    },
    ...extra
  };
}

describe('Cloudflare edge: spray.land via Workers Static Assets + api.spray.land', () => {
  let realFetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    clearWebBotAuthCache();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test('frontend host serves the SPA HTML with Link, Content-Signal, Accept-Signature and Vary', async () => {
    const env = makeEnv();
    for (const method of ['GET', 'HEAD']) {
      const res = await worker.fetch(
        new Request('https://spray.land/', { method, headers: { Accept: 'text/html' } }),
        env,
        {}
      );
      assert.equal(res.status, 200);
      assert.match(res.headers.get('Content-Type'), /text\/html/);
      assert.match(res.headers.get('Link'), /rel="api-catalog"/);
      assert.equal(res.headers.get('Content-Signal'), 'search=yes, ai-input=yes, ai-train=no');
      assert.match(res.headers.get('Accept-Signature'), /web-bot-auth/);
      assert.match(res.headers.get('Vary'), /Accept/);
      if (method === 'HEAD') assert.equal(await res.text(), '');
    }
    const deep = await worker.fetch(
      new Request('https://spray.land/some/spa/route?p=twin-palms'),
      env,
      {}
    );
    assert.match(deep.headers.get('Content-Type'), /text\/html/);
    const asset = await worker.fetch(new Request('https://spray.land/favicon.svg'), env, {});
    assert.equal(asset.headers.get('Content-Type'), 'image/svg+xml');
    assert.equal(asset.headers.get('Link'), null);
  });

  test('frontend host negotiates Markdown and serves typed well-known JSON', async () => {
    const env = makeEnv();
    const md = await worker.fetch(
      new Request('https://spray.land/', { headers: { Accept: 'text/markdown' } }),
      env,
      {}
    );
    assert.equal(md.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
    assert.ok(Number(md.headers.get('x-markdown-tokens')) > 0);
    assert.match(md.headers.get('Vary'), /Accept/);
    const body = await md.text();
    assert.match(body, /endpoint: "https:\/\/spray\.land\/\.well-known\/search\?q=\{query\}"/);

    const catalog = await worker.fetch(
      new Request('https://spray.land/.well-known/api-catalog', { method: 'HEAD' }),
      env,
      {}
    );
    assert.match(catalog.headers.get('Content-Type'), /^application\/linkset\+json/);
    const prm = await worker.fetch(
      new Request('https://spray.land/.well-known/oauth-protected-resource'),
      env,
      {}
    );
    assert.match(prm.headers.get('Content-Type'), /^application\/json/);
    const prmJson = await prm.json();
    assert.equal(prmJson.resource, 'https://spray.land');
    assert.deepEqual(prmJson.authorization_servers, ['https://api.spray.land']);
    const apiPrm = await worker.fetch(
      new Request('https://api.spray.land/.well-known/oauth-protected-resource'),
      env,
      {}
    );
    assert.equal((await apiPrm.json()).resource, 'https://api.spray.land');

    for (const soft404 of [
      '/.well-known/http-message-signatures-directory',
      '/.well-known/ucp',
      '/missing.json'
    ]) {
      const miss = await worker.fetch(new Request(`https://spray.land${soft404}`), env, {});
      assert.equal(miss.status, 404, soft404);
      assert.match(miss.headers.get('Content-Type'), /application\/json/);
    }
  });

  test('www redirects to the apex; api/workers.dev hosts stay JSON-only', async () => {
    const env = makeEnv();
    const www = await worker.fetch(new Request('https://www.spray.land/path?x=1'), env, {});
    assert.equal(www.status, 301);
    assert.equal(www.headers.get('Location'), 'https://spray.land/path?x=1');

    for (const host of ['api.spray.land', 'graffiland-api.maxinfeld-artshow.workers.dev']) {
      const root = await worker.fetch(new Request(`https://${host}/`), env, {});
      assert.match(root.headers.get('Content-Type'), /application\/json/);
      const miss = await worker.fetch(new Request(`https://${host}/not-a-route`), env, {});
      assert.equal(miss.status, 404);
    }
  });

  test('Search for Agents returns Markdown results with Accept-Query', async () => {
    const env = makeEnv();
    const res = await worker.fetch(
      new Request('https://spray.land/.well-known/search?q=palm'),
      env,
      {}
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Accept-Query'), 'q');
    assert.match(res.headers.get('Content-Type'), /text\/markdown/);
    const text = await res.text();
    assert.match(text, /^# Search results for: "palm"/);
    assert.match(text, /Twin Palms/);
    const empty = await worker.fetch(new Request('https://spray.land/.well-known/search'), env, {});
    assert.equal(empty.status, 400);
  });

  test('signed agent requests are verified at the edge (X-Web-Bot-Auth)', async () => {
    const counter = { calls: 0, urls: [] };
    globalThis.fetch = directoryFetch(counter);
    const env = makeEnv({ IPFS_KV: makeKv() });
    const target = 'https://spray.land/.well-known/api-catalog';
    const signed = signRequest(target);
    const ok = await worker.fetch(new Request(target, { headers: signed.headers }), env, {});
    assert.equal(ok.headers.get('X-Web-Bot-Auth'), 'verified');

    const bad = signRequest(target, { key: other.privateKey });
    const res = await worker.fetch(new Request(target, { headers: bad.headers }), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Web-Bot-Auth'), 'unverified; reason=bad_signature');
  });
});

describe('isitagentready conformance builders', () => {
  test('A2A card, ARD catalog, agent_auth, Poppy, robots Agentmap and search markdown', () => {
    const opts = { publicOrigin: 'https://spray.land', apiOrigin: 'https://api.spray.land' };
    assert.equal(DEFAULT_API_ORIGIN, 'https://api.spray.land');
    const card = buildA2AAgentCard(opts);
    assert.ok(card.supportedInterfaces.length > 0);
    assert.equal(card.supportedInterfaces[0].url, 'https://api.spray.land/api/mcp');

    const cat = buildAiCatalogManifest(opts);
    assert.equal(typeof cat.specVersion, 'string');
    assert.equal(cat.host.identifier, 'did:web:spray.land');
    assert.ok(cat.entries.length >= 1);
    for (const e of cat.entries) {
      assert.ok(e.identifier.startsWith('urn:air:spray.land:'));
      assert.ok(e.displayName && e.type && e.url && !e.data);
      assert.ok(e.representativeQueries.length >= 2 && e.representativeQueries.length <= 5);
    }
    assert.ok(cat.resources.mcpServerCard);

    const as = buildOAuthAuthorizationServerMetadata(opts);
    assert.equal(as.issuer, 'https://api.spray.land');
    assert.equal(as.agent_auth.skill, 'https://spray.land/auth.md');
    assert.equal(as.agent_auth.register_uri, 'https://api.spray.land/api/agents/register');
    assert.equal(as.agent_auth.identity_endpoint, as.agent_auth.register_uri);
    assert.deepEqual(as.agent_auth.identity_types_supported, ['wallet_signature']);
    assert.deepEqual(as.agent_auth.wallet_signature.signature_types_supported, ['eip191']);
    assert.equal(as.agent_auth.challenge_uri, 'https://api.spray.land/api/agents/challenge');
    const authMd = buildAuthMd(opts);
    assert.match(authMd, /^# SPRAY\.LAND auth\.md$/m);
    assert.match(authMd, /You are an agent/);
    assert.match(authMd, /POST \/api\/agents\/register HTTP\/1\.1/);
    assert.match(authMd, /Authorization: Bearer <token>/);
    assert.match(authMd, /"register_uri": "https:\/\/api\.spray\.land\/api\/agents\/register"/);
    assert.doesNotMatch(
      authMd,
      /id-jag|verified_email|identity_types_supported": \["anonymous"\]/i
    );

    assert.deepEqual(buildPoppyManifest({ publicOrigin: 'https://www.spray.land' }).organization, {
      name: 'SPRAY.LAND',
      domain: 'spray.land'
    });
    assert.match(
      buildRobotsTxt(opts),
      /^Agentmap: https:\/\/spray\.land\/\.well-known\/ai-catalog\.json$/m
    );
    assert.match(buildSearchResultsMarkdown({ query: 'x' }), /^# Search results for: "x"/);
  });
});

describe('Live D1 discovery queries match the production schema', () => {
  // Production land_parcels has no slug/custom_name/created_at; names live in parcel_curations.
  const PROD_COLUMNS = {
    land_parcels: [
      'parcel_id',
      'geohash',
      'center_lat',
      'center_lng',
      'sculpture_count',
      'updated_at'
    ],
    sculptures: [
      'id',
      'title',
      'description',
      'place_name',
      'voxel_count',
      'parcel_id',
      'hidden',
      'created_at'
    ]
  };
  function strictDb() {
    const assertColumns = (sql) => {
      if (/\bslug\b|model_format|lp\.created_at|land_parcels\.created_at/i.test(sql)) {
        throw new Error(`D1_ERROR: no such column in: ${sql}`);
      }
      if (/SELECT parcel_id, slug|SELECT \* FROM land_parcels WHERE/i.test(sql))
        throw new Error('D1_ERROR');
      return PROD_COLUMNS;
    };
    return {
      prepare(sql) {
        assertColumns(sql);
        return {
          bind() {
            return this;
          },
          async first() {
            if (/COUNT/i.test(sql)) return { cnt: 3 };
            if (/FROM land_parcels lp LEFT JOIN parcel_curations/i.test(sql)) {
              return {
                parcel_id: 'GLAND-9R165834',
                center_lat: 39.7,
                center_lng: -121.8,
                custom_name: 'Chico Wall',
                curation_note: 'Open wall'
              };
            }
            return null;
          },
          async all() {
            if (/FROM land_parcels/i.test(sql)) {
              return {
                results: [
                  {
                    parcel_id: 'GLAND-9R165834',
                    custom_name: 'Chico Wall',
                    sculpture_count: 2,
                    updated_at: '2026-11-28'
                  }
                ]
              };
            }
            if (/FROM sculptures/i.test(sql))
              return {
                results: [
                  { id: 'sc-9', title: 'Chico Mural', voxel_count: 10, created_at: '2026-11-28' }
                ]
              };
            if (/FROM users/i.test(sql))
              return { results: [{ username: 'maxi', created_at: '2026-11-28' }] };
            return { results: [] };
          }
        };
      }
    };
  }

  test('sitemap, search, home and land Markdown return live rows', async () => {
    const env = makeEnv({ DB: strictDb() });
    const sitemap = await (
      await worker.fetch(new Request('https://spray.land/sitemap.xml'), env, {})
    ).text();
    assert.match(sitemap, /\?p=GLAND-9R165834/);
    assert.match(sitemap, /\?sculpture=sc-9/);
    assert.match(sitemap, /\?u=maxi/);

    const search = await (
      await worker.fetch(new Request('https://spray.land/.well-known/search?q=chico'), env, {})
    ).text();
    assert.match(search, /Chico Wall/);
    assert.match(search, /Chico Mural/);

    const home = await (
      await worker.fetch(
        new Request('https://spray.land/', { headers: { Accept: 'text/markdown' } }),
        env,
        {}
      )
    ).text();
    assert.match(home, /Chico Wall/);

    const land = await (
      await worker.fetch(
        new Request('https://spray.land/?p=GLAND-9R165834', {
          headers: { Accept: 'text/markdown' }
        }),
        env,
        {}
      )
    ).text();
    assert.match(land, /Chico Wall/);
  });
});
