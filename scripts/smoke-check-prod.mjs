#!/usr/bin/env node
/**
 * Synthetic end-to-end production & deploy smoke verifier for SPRAY.LAND.
 *
 * Exits 0 only if every critical frontend shell, referenced Vite JS/CSS bundle,
 * anti-cache-poisoning 404 no-store check, canonical apex redirect, API, 3D catalog,
 * D1 read, telemetry, and agent-discovery route responds healthy within timeout.
 *
 * Usage:
 *   node scripts/smoke-check-prod.mjs --url https://spray.land --api https://api.spray.land
 */

import { pathToFileURL } from 'node:url';

export function parseArgs(argv) {
  const out = {
    url: 'https://spray.land',
    api: 'https://api.spray.land',
    timeoutMs: 12000
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      out.url = argv[++i];
    } else if (arg === '--api' && argv[i + 1]) {
      out.api = argv[++i];
    } else if (arg === '--timeout' && argv[i + 1]) {
      out.timeoutMs = Math.max(2000, Number(argv[++i]) || 12000);
    }
  }
  out.url = String(out.url).replace(/\/+$/, '');
  out.api = String(out.api).replace(/\/+$/, '');
  return out;
}

/**
 * Extract unique local `/assets/...` (and `/draco/...`) JS/CSS references emitted by Vite.
 */
export function extractAssetPathsFromHtml(html) {
  const src = String(html || '');
  const found = new Set();
  const attrRe = /\b(?:src|href)\s*=\s*["'](\/(?:assets|draco)\/[^"'?#\s]+)(?:[?#][^"']*)?["']/gi;
  let match;
  while ((match = attrRe.exec(src)) !== null) {
    found.add(match[1]);
  }
  return Array.from(found);
}

/**
 * Assert a referenced static bundle returned HTTP 200 with a truthful MIME type
 * (never a soft-404 HTML page disguised as JS or CSS).
 */
export function validateAssetResponse(
  assetPath,
  { status, contentType, cacheControl = '', bodyPrefix = '', requireImmutable = false }
) {
  const ct = String(contentType || '').toLowerCase();
  const cc = String(cacheControl || '').toLowerCase();
  const trimmed = String(bodyPrefix || '').trimStart().toLowerCase();
  if (status !== 200) {
    throw new Error(`${assetPath}: expected HTTP 200, got ${status}`);
  }
  if (ct.includes('text/html') || trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')) {
    throw new Error(`${assetPath}: served HTML instead of asset bundle (Content-Type="${contentType || ''}")`);
  }
  if (/\.(?:m?js)$/i.test(assetPath) && !/(?:javascript|ecmascript)/i.test(ct)) {
    throw new Error(`${assetPath}: expected JavaScript Content-Type, got "${contentType || ''}"`);
  }
  if (/\.css$/i.test(assetPath) && !ct.includes('text/css')) {
    throw new Error(`${assetPath}: expected text/css Content-Type, got "${contentType || ''}"`);
  }
  if (/\.wasm$/i.test(assetPath) && !ct.includes('application/wasm')) {
    throw new Error(`${assetPath}: expected application/wasm Content-Type, got "${contentType || ''}"`);
  }
  if (requireImmutable && !cc.includes('immutable')) {
    throw new Error(`${assetPath}: expected immutable Cache-Control on HTTP 200 bundle, got "${cacheControl || ''}"`);
  }
}

/**
 * Assert a missing `/assets/*` or `/draco/*` path returns a strict non-cacheable 404
 * so neither Cloudflare edge PoPs nor browsers can ever be poisoned across deploys.
 */
export function validateMissingAssetResponse(probePath, { status, contentType, cacheControl }) {
  const ct = String(contentType || '').toLowerCase();
  const cc = String(cacheControl || '').toLowerCase();
  if (status !== 404) {
    throw new Error(
      `${probePath}: expected HTTP 404 for missing asset, got ${status} (ct="${contentType || ''}", cc="${cacheControl || ''}")`
    );
  }
  if (ct.includes('text/html')) {
    throw new Error(`${probePath}: missing asset returned text/html soft-404`);
  }
  if (cc.includes('immutable') || cc.includes('31536000')) {
    throw new Error(`${probePath}: missing asset returned long-lived immutable Cache-Control="${cacheControl || ''}"`);
  }
  if (!cc.includes('no-store')) {
    throw new Error(`${probePath}: missing asset Cache-Control must include no-store, got "${cacheControl || ''}"`);
  }
}

async function timedFetch(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, { redirect: 'follow', ...options, signal: controller.signal });
    const text = await res.text();
    return { res, text, elapsedMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function runSmokeChecks({ url, api, timeoutMs = 12000 }) {
  console.log(`Running SPRAY.LAND smoke checks (web=${url}, api=${api}, timeout=${timeoutMs}ms)`);

  let shellHtml = '';
  const probeNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const checks = [
    {
      name: 'Frontend HTML Shell (GET /)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${url}/`,
          { headers: { 'Cache-Control': 'no-cache' } },
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html')) throw new Error(`Expected text/html, got "${ct}"`);
        const cc = String(res.headers.get('cache-control') || '').toLowerCase();
        if (cc.includes('immutable')) throw new Error(`HTML shell must never be immutable (cc="${cc}")`);
        if (!text.includes('id="root"') && !text.includes('SPRAY.LAND')) {
          throw new Error('HTML missing #root / SPRAY.LAND shell');
        }
        shellHtml = text;
        return `${res.status} bytes=${text.length} cc="${cc || 'none'}" (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Referenced Vite JS/CSS Bundles (MIME & Integrity)',
      run: async () => {
        const assetPaths = extractAssetPathsFromHtml(shellHtml);
        const jsCount = assetPaths.filter((p) => /\.(?:m?js)$/i.test(p)).length;
        const cssCount = assetPaths.filter((p) => /\.css$/i.test(p)).length;
        if (jsCount === 0 || cssCount === 0) {
          throw new Error(`Expected >=1 JS and >=1 CSS asset in HTML shell, found js=${jsCount} css=${cssCount}`);
        }
        const started = Date.now();
        await Promise.all(
          assetPaths.map(async (assetPath) => {
            const { res, text } = await timedFetch(`${url}${assetPath}`, {}, timeoutMs);
            validateAssetResponse(assetPath, {
              status: res.status,
              contentType: res.headers.get('content-type'),
              cacheControl: res.headers.get('cache-control'),
              bodyPrefix: text.slice(0, 128),
              requireImmutable: true
            });
          })
        );
        return `${assetPaths.length} verified (js=${jsCount}, css=${cssCount}, ${Date.now() - started}ms)`;
      }
    },
    {
      name: 'Missing Static Assets Fail Closed (404 no-store, Anti-Poisoning)',
      run: async () => {
        const probes = [
          `/assets/__smoke_missing_${probeNonce}.js`,
          `/assets/__smoke_missing_${probeNonce}.css`,
          `/draco/__smoke_missing_${probeNonce}.wasm`
        ];
        const started = Date.now();
        await Promise.all(
          probes.map(async (probePath) => {
            const { res } = await timedFetch(`${url}${probePath}`, {}, timeoutMs);
            validateMissingAssetResponse(probePath, {
              status: res.status,
              contentType: res.headers.get('content-type'),
              cacheControl: res.headers.get('cache-control')
            });
          })
        );
        return `${probes.length}/3 returned 404 no-store (${Date.now() - started}ms)`;
      }
    },
    {
      name: 'SPA Deep Link Route (GET /dao)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${url}/dao`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html') || !text.includes('id="root"')) {
          throw new Error(`Expected SPA HTML shell on /dao, got ct="${ct}"`);
        }
        return `${res.status} text/html (${elapsedMs}ms)`;
      }
    },
    {
      name: 'API Health & D1 Connectivity (GET /api/health)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${api}/api/health`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!json?.ok) throw new Error(`Health payload not ok: ${text.slice(0, 160)}`);
        return `${res.status} ok=true (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Public Config (GET /api/config)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${api}/api/config`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!json?.chain || !json?.policy) throw new Error('Config missing chain/policy');
        const networkLabel =
          typeof json.chain.network === 'object' && json.chain.network !== null
            ? json.chain.network.name || json.chain.network.id || 'configured'
            : json.chain.network;
        return `${res.status} network=${networkLabel} (${elapsedMs}ms)`;
      }
    },
    {
      name: '3D Catalog Search — Cross-Library & Zero SimReady (GET /api/catalog/search?q=tree)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/catalog/search?q=tree&limit=6`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!Array.isArray(json?.items) || json.items.length === 0) {
          throw new Error('Catalog returned 0 items for q=tree');
        }
        if (json.items.some((it) => it.source === 'simready')) {
          throw new Error('Removed simready source still appeared in catalog search');
        }
        return `${res.status} items=${json.items.length} total=${json.totalCatalogCount} (${elapsedMs}ms)`;
      }
    },
    {
      name: '3D Catalog Pinned CC0 SHA URL (GET /api/catalog/search?source=kenney)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/catalog/search?source=kenney&q=blaster&limit=3`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        const first = json?.items?.[0];
        if (!first || !/@[a-f0-9]{40}\//i.test(String(first.modelUrl || ''))) {
          throw new Error(`Kenney item missing immutable @SHA URL: ${first?.modelUrl || 'none'}`);
        }
        return `${res.status} sample=${first.id} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Virtual Lands Listing (GET /api/lands)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${api}/api/lands`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!Array.isArray(json?.parcels)) throw new Error('Expected parcels array');
        return `${res.status} parcels=${json.parcels.length} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Agentic Land Intelligence (GET /api/lands/analytics?limit=3)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/lands/analytics?limit=3&sortBy=popularity_score`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!Array.isArray(json?.lands)) throw new Error('Expected lands array');
        if (json?.privacy?.piiIncluded !== false) {
          throw new Error('Expected privacy.piiIncluded === false');
        }
        return `${res.status} tier=${json.tier} matched=${json.totalMatched} returned=${json.lands.length} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Smart Spot Recommendations (GET /api/lands/recommend-spots?limit=2)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/lands/recommend-spots?strategy=adjacent_to_popular&limit=2`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!Array.isArray(json?.candidates)) throw new Error('Expected candidates array');
        return `${res.status} strategy=${json.strategy} evaluated=${json.candidatesEvaluated ?? 0} returned=${json.candidates.length} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Public Gallery Snapshots (GET /api/snapshots/public?limit=4)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/snapshots/public?limit=4`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!Array.isArray(json?.snapshots)) throw new Error('Expected snapshots array');
        return `${res.status} snapshots=${json.snapshots.length} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Client Telemetry Ingestion (POST /api/telemetry/batch)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${api}/api/telemetry/batch`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: 'prod-smoke-check',
              device_class: 'desktop',
              events: []
            })
          },
          timeoutMs
        );
        if (res.status !== 202) throw new Error(`Expected 202, got ${res.status}: ${text.slice(0, 120)}`);
        return `${res.status} accepted=0 (${elapsedMs}ms)`;
      }
    },
    {
      name: 'Agent Discovery /llms.txt',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${url}/llms.txt`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        if (!text.includes('SPRAY.LAND')) throw new Error('/llms.txt missing SPRAY.LAND header');
        return `${res.status} bytes=${text.length} (${elapsedMs}ms)`;
      }
    },
    {
      name: 'A2A Agent Card (/.well-known/agent-card.json)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(
          `${url}/.well-known/agent-card.json`,
          {},
          timeoutMs
        );
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = JSON.parse(text);
        if (!json?.name) throw new Error('Agent card missing name field');
        return `${res.status} name="${json.name}" (${elapsedMs}ms)`;
      }
    }
  ];

  if (url === 'https://spray.land') {
    checks.splice(4, 0, {
      name: 'Canonical Apex Redirect (GET https://www.spray.land/)',
      run: async () => {
        const { res, elapsedMs } = await timedFetch(
          'https://www.spray.land/',
          { redirect: 'manual' },
          timeoutMs
        );
        const location = String(res.headers.get('location') || '');
        if (res.status !== 301 || !location.startsWith('https://spray.land/')) {
          throw new Error(`Expected 301 -> https://spray.land/, got ${res.status} -> "${location}"`);
        }
        return `${res.status} -> ${location} (${elapsedMs}ms)`;
      }
    });
  }

  let failures = 0;
  for (const check of checks) {
    try {
      const detail = await check.run();
      console.log(`  PASS  ${check.name} -> ${detail}`);
    } catch (err) {
      failures += 1;
      console.error(`  FAIL  ${check.name} -> ${err?.message || err}`);
    }
  }

  if (failures > 0) {
    console.error(`\nSmoke verification FAILED (${failures}/${checks.length} failed).`);
    return false;
  }
  console.log(`\nSmoke verification PASSED (${checks.length}/${checks.length} healthy).`);
  return true;
}

const isMainModule =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  runSmokeChecks(parseArgs(process.argv))
    .then((ok) => {
      if (!ok) process.exit(1);
    })
    .catch((err) => {
      console.error('Smoke check crashed:', err?.message || err);
      process.exit(1);
    });
}
