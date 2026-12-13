import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import esbuild from 'esbuild';
import { ethers } from 'ethers';
import { JSDOM } from 'jsdom';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('LandInsightsCard Component (React + jsdom)', () => {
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
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.land-insights-ui-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(async () => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('renders popularity, IRL/Web visitors, formatted dwell time, occupancy, AR health & switches 7d/30d/all windows', async () => {
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      requestedUrls.push(u);
      const is7d = u.includes('window=7d');
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          tier: 'public',
          window: is7d ? '7d' : '30d',
          land: {
            parcelId: 'GLAND-9R16582E',
            popularityScore: is7d ? 62.5 : 48.2,
            visitors: {
              uniqueVisitors: is7d ? 9 : 24,
              irlVisitors: is7d ? 5 : 14,
              webVisitors: is7d ? 4 : 10,
              liveOccupancyBand: 'active'
            },
            dwell: {
              avgDwellSec: is7d ? 135 : 92,
              totalDwellSec: is7d ? 1215 : 2208,
              engagedVisitRate: 0.72
            },
            social: {
              starCount: 7,
              shareCount: 4,
              snapshotCount: 3,
              chat7d: 5
            },
            interactive: {
              activityPlays: 6,
              triggerFires: 11
            },
            arHealth: {
              driftRiskLevel: 'low'
            }
          }
        })
      };
    };

    const { default: LandInsightsCard, formatInsightsDuration } = await loadJsxModule(
      'client/src/components/LandInsightsCard.jsx'
    );

    assert.equal(formatInsightsDuration(0), '0s');
    assert.equal(formatInsightsDuration(42), '42s');
    assert.equal(formatInsightsDuration(95), '1m 35s');
    assert.equal(formatInsightsDuration(3600), '1h');
    assert.equal(formatInsightsDuration(3780), '1h 3m');

    const { getByTestId } = RTL.render(
      React.createElement(LandInsightsCard, { parcelId: 'GLAND-9R16582E', compact: true })
    );

    await RTL.waitFor(() => {
      assert.ok(getByTestId('land-insights-popularity').textContent.includes('48.2'));
    });

    assert.ok(getByTestId('land-insights-visitors').textContent.includes('24'));
    assert.ok(getByTestId('land-insights-visitors').textContent.includes('14 IRL'));
    assert.ok(getByTestId('land-insights-dwell').textContent.includes('1m 32s'));
    assert.ok(getByTestId('land-insights-social').textContent.includes('7'));
    assert.ok(getByTestId('land-insights-social').textContent.includes('AR Signal Good'));
    assert.ok(getByTestId('land-insights-occupancy').textContent.includes('Active now'));
    assert.ok(getByTestId('land-insights-secondary').textContent.includes('72% engaged'));
    assert.ok(
      !getByTestId('land-insights-card').textContent.toLowerCase().includes('virtual land'),
      'Client UI must never contain "Virtual Land" copy'
    );

    // Switch window tab to 7d and verify fresh fetch + updated popularity & dwell
    RTL.fireEvent.click(getByTestId('land-insights-win-7d'));
    await RTL.waitFor(() => {
      assert.ok(getByTestId('land-insights-popularity').textContent.includes('62.5'));
      assert.ok(getByTestId('land-insights-dwell').textContent.includes('2m 15s'));
    });
    assert.ok(requestedUrls.some((u) => u.includes('/api/lands/GLAND-9R16582E/analytics?window=7d')));
  });
});

describe('CLI bin/graffiland.mjs (intel & recommend) and Canary Smoke Probes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-cli-intel-'));
  let server;
  let baseUrl;
  let agentToken = '';
  const agentWallet = ethers.Wallet.createRandom();
  const testLat = 39.7285;
  const testLng = -121.8375;
  let seededParcelId = '';

  before(async () => {
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'cli-intel.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    process.env.GRAFFILAND_SKIP_GEO_SEED = '1';

    const { createAppServer } = await import('../server/index.mjs');
    const created = createAppServer({ publishRateLimit: 100, mcpRateLimit: 300 });
    server = created.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    // Register autonomous agent & claim a land so intel/recommend have real rows
    const chal = await fetch(`${baseUrl}/api/agents/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress: agentWallet.address })
    }).then((r) => r.json());
    const sig = await agentWallet.signMessage(chal.message);
    const reg = await fetch(`${baseUrl}/api/agents/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        walletAddress: agentWallet.address,
        nonce: chal.nonce,
        signature: sig,
        name: 'CliIntelBot',
        framework: 'cli'
      })
    }).then((r) => r.json());
    agentToken = reg.token;

    const claim = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentToken}`
      },
      body: JSON.stringify({
        lat: testLat,
        lng: testLng,
        customName: 'CLI Beacon Plaza'
      })
    }).then((r) => r.json());
    seededParcelId = claim.parcelId;
    assert.ok(seededParcelId);

    // Record an IRL dwell heartbeat on the claimed parcel
    await fetch(`${baseUrl}/api/lands/${encodeURIComponent(seededParcelId)}/engagement/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'cli-hb-1',
        visitMode: 'irl_ar',
        deltaMs: 18000,
        lat: testLat,
        lng: testLng
      })
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock
    }
  });

  test('CLI help, intel (lands/land/objects/activities), authenticated intel, and recommend execute cleanly', async () => {
    const { stdout: helpOut } = await execFileAsync(process.execPath, ['bin/graffiland.mjs', 'help'], {
      cwd: ROOT
    });
    assert.ok(helpOut.includes('intel [lands|land|objects|activities]'));
    assert.ok(helpOut.includes('recommend ['));

    // Public anonymous intel lands
    const { stdout: landsOut } = await execFileAsync(
      process.execPath,
      ['bin/graffiland.mjs', 'intel', '--api', baseUrl, '--sort', 'popularity_score', '--limit', '5'],
      { cwd: ROOT }
    );
    const landsJson = JSON.parse(landsOut);
    assert.equal(landsJson.tier, 'public');
    assert.ok(landsJson.lands.some((l) => l.parcelId === seededParcelId));

    // Authenticated intel lands via --token
    const { stdout: authOut } = await execFileAsync(
      process.execPath,
      ['bin/graffiland.mjs', 'intel', 'lands', '--api', baseUrl, '--token', agentToken],
      { cwd: ROOT }
    );
    assert.equal(JSON.parse(authOut).tier, 'authenticated');

    // Single land intel
    const { stdout: oneOut } = await execFileAsync(
      process.execPath,
      ['bin/graffiland.mjs', 'intel', 'land', '--parcel', seededParcelId, '--api', baseUrl],
      { cwd: ROOT }
    );
    const oneJson = JSON.parse(oneOut);
    assert.equal(oneJson.land.parcelId, seededParcelId);
    assert.equal(oneJson.land.dwell.totalDwellSec, 18);

    // Objects & activities intel
    const { stdout: objOut } = await execFileAsync(
      process.execPath,
      ['bin/graffiland.mjs', 'intel', 'objects', '--api', baseUrl],
      { cwd: ROOT }
    );
    assert.ok(Array.isArray(JSON.parse(objOut).objects));

    const { stdout: actOut } = await execFileAsync(
      process.execPath,
      ['bin/graffiland.mjs', 'intel', 'activities', '--api', baseUrl],
      { cwd: ROOT }
    );
    assert.ok(Array.isArray(JSON.parse(actOut).activities));

    // Smart spot recommendations
    const { stdout: recOut } = await execFileAsync(
      process.execPath,
      [
        'bin/graffiland.mjs',
        'recommend',
        '--lat',
        String(testLat),
        '--lng',
        String(testLng),
        '--strategy',
        'adjacent_to_popular',
        '--limit',
        '3',
        '--api',
        baseUrl
      ],
      { cwd: ROOT }
    );
    const recJson = JSON.parse(recOut);
    assert.equal(recJson.strategy, 'adjacent_to_popular');
    assert.ok(recJson.candidates.length >= 1);
    assert.equal(recJson.candidates[0].collisionFree, true);
  });

  test('scripts/smoke-check-prod.mjs includes Agentic Land Intelligence & Smart Spot Recommendation canary probes', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'smoke-check-prod.mjs'), 'utf8');
    assert.ok(src.includes('/api/lands/analytics?limit=3&sortBy=popularity_score'));
    assert.ok(src.includes('privacy?.piiIncluded !== false'));
    assert.ok(src.includes('/api/lands/recommend-spots?strategy=adjacent_to_popular&limit=2'));
  });
});
