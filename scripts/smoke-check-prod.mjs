#!/usr/bin/env node
/**
 * Synthetic end-to-end production & canary smoke verifier for SPRAY.LAND.
 *
 * Exits 0 only if every critical frontend, API, 3D catalog, D1 read, telemetry,
 * and agent-discovery route responds healthy within timeout. Used both after
 * manual deploys and as the automated canary rollback gate in CD workflows.
 *
 * Usage:
 *   node scripts/smoke-check-prod.mjs --url https://spray.land --api https://api.spray.land
 */

function parseArgs(argv) {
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

async function main() {
  const { url, api, timeoutMs } = parseArgs(process.argv);
  console.log(`Running SPRAY.LAND smoke checks (web=${url}, api=${api}, timeout=${timeoutMs}ms)`);

  const checks = [
    {
      name: 'Frontend HTML Shell (GET /)',
      run: async () => {
        const { res, text, elapsedMs } = await timedFetch(`${url}/`, {}, timeoutMs);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        if (!text.includes('id="root"') && !text.includes('SPRAY.LAND')) {
          throw new Error('HTML missing #root / SPRAY.LAND shell');
        }
        return `${res.status} (${elapsedMs}ms)`;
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
        return `${res.status} network=${json.chain.network} (${elapsedMs}ms)`;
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
    process.exit(1);
  }
  console.log(`\nSmoke verification PASSED (${checks.length}/${checks.length} healthy).`);
}

main().catch((err) => {
  console.error('Smoke check crashed:', err?.message || err);
  process.exit(1);
});
