import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  buildLandOgMetadata,
  buildLandSharePageHtml,
  buildRangeAwareResponsePayload,
  buildSculptureOgMetadata,
  buildSculptureSharePageHtml,
  detectOgImageMime,
  injectOgMetaIntoSpaHtml,
  parseByteRangeHeader
} from '../shared/landOgImage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-signal-og-'));
process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'signal-og.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

const { createAppServer } = await import('../server/index.mjs');
const workerMod = await import('../worker/src/index.js');
const workerDefault = workerMod.default;

describe('Signal Messenger OG Previews, Range/206 Delivery, Alt Tags & Object Sharing', () => {
  let server;
  let baseUrl;

  before(async () => {
    const created = createAppServer({ publishRateLimit: 100, mcpRateLimit: 300 });
    server = created.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite cleanup lock
    }
  });

  test('1. RFC 7233 byte-range parser & payload slicer handle 200, 206, suffix, clamped, and 416 responses', () => {
    const sample = new Uint8Array(5000);
    for (let i = 0; i < sample.length; i += 1) sample[i] = i % 251;

    const full = buildRangeAwareResponsePayload({ bytes: sample, rangeHeader: '' });
    assert.equal(full.status, 200);
    assert.equal(full.contentLength, 5000);
    assert.equal(full.contentRange, null);

    const partial = buildRangeAwareResponsePayload({
      bytes: sample,
      rangeHeader: 'bytes=0-1023'
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.contentLength, 1024);
    assert.equal(partial.contentRange, 'bytes 0-1023/5000');
    assert.equal(partial.body.byteLength, 1024);
    assert.equal(partial.body[0], sample[0]);
    assert.equal(partial.body[1023], sample[1023]);

    // Signal-style oversized chunk range clamps cleanly to end of file
    const clamped = buildRangeAwareResponsePayload({
      bytes: sample,
      rangeHeader: 'bytes=0-102399'
    });
    assert.equal(clamped.status, 206);
    assert.equal(clamped.contentLength, 5000);
    assert.equal(clamped.contentRange, 'bytes 0-4999/5000');

    // Suffix range
    const suffix = buildRangeAwareResponsePayload({
      bytes: sample,
      rangeHeader: 'bytes=-256'
    });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.contentLength, 256);
    assert.equal(suffix.contentRange, 'bytes 4744-4999/5000');

    // Unsatisfiable range returns 416
    const bad = buildRangeAwareResponsePayload({
      bytes: sample,
      rangeHeader: 'bytes=9000-9500'
    });
    assert.equal(bad.status, 416);
    assert.equal(bad.contentLength, 0);
    assert.equal(bad.contentRange, 'bytes */5000');
    assert.equal(parseByteRangeHeader('bytes=abc-def', 100)?.unsatisfiable, true);
  });

  test('2. Sculpture & Land share HTML pass Signal Android, Signal iOS, and Signal Desktop parsers with full alt & description tags', () => {
    const sculpture = {
      id: '606af03f-87f0-4977-bf58-22fcb065ae68',
      title: 'Swamp Satoshi Frog Kaiju',
      description:
        'A 157 m wet green frog kaiju with jagged back blades and a curled tail, wearing a heavy gold chain and an orange Bitcoin pendant. It turns its head toward the Golden Gate Bridge.',
      parcelId: 'GLAND-9Q8ZJ4R6',
      ogPreviewUrl: 'https://api.spray.land/api/media/previews/sc-og-frog.jpg',
      createdAt: '2026-12-05T21:24:47.157Z'
    };
    const parcel = {
      parcelId: 'GLAND-9Q8ZJ4R6',
      customName: 'SWAMP SATOSHI',
      updatedAt: '2026-12-05T21:25:14.597Z'
    };

    assert.equal(detectOgImageMime(sculpture.ogPreviewUrl), 'image/jpeg');
    assert.equal(detectOgImageMime('https://api.spray.land/x.png'), 'image/png');

    const scHtml = buildSculptureSharePageHtml({
      sculptureId: sculpture.id,
      sculpture,
      parcel,
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });

    // Signal-Android LinkPreviewUtil.java exact regex parser
    const androidOgPat = /<\s*meta[^>]*property\s*=\s*"\s*og:([^"]+)"[^>]*\/?\s*>/g;
    const contentPat = /content\s*=\s*"([^"]*)"/;
    const androidTags = {};
    for (const m of scHtml.matchAll(androidOgPat)) {
      const cm = m[0].match(contentPat);
      if (cm) androidTags[m[1].toLowerCase()] = cm[1];
    }
    assert.ok(androidTags.title.includes('Swamp Satoshi Frog Kaiju'));
    assert.ok(androidTags.description.includes('157 m wet green frog kaiju'));
    assert.match(androidTags.image, /^https:\/\/api\.spray\.land\/api\/og\/sculpture\/606af03f/);
    assert.equal(androidTags['image:url'], androidTags.image);
    assert.equal(androidTags['image:secure_url'], androidTags.image);
    assert.equal(androidTags['image:type'], 'image/jpeg');
    assert.equal(androidTags['image:width'], '1200');
    assert.equal(androidTags['image:height'], '630');
    assert.ok(
      androidTags['image:alt'].includes('Swamp Satoshi Frog Kaiju') &&
        androidTags['image:alt'].includes('SWAMP SATOSHI'),
      `expected rich og:image:alt, got: ${androidTags['image:alt']}`
    );

    // Signal-Desktop DOMParser check + body fallback img alt & description
    const dom = new JSDOM(scHtml);
    const doc = dom.window.document;
    assert.equal(
      doc.querySelector('meta[property="og:image"]')?.getAttribute('content'),
      androidTags.image
    );
    assert.equal(
      doc.querySelector('meta[property="og:image:url"]')?.getAttribute('content'),
      androidTags.image
    );
    assert.ok(
      doc.querySelector('meta[name="twitter:image:alt"]')?.getAttribute('content')?.includes('Swamp Satoshi Frog Kaiju')
    );
    assert.ok(
      doc.querySelector('meta[name="twitter:description"]')?.getAttribute('content')?.includes('wet green frog kaiju')
    );
    assert.ok(doc.querySelector('meta[property="article:modified_time"]')?.getAttribute('content'));
    const bodyImg = doc.querySelector('body img');
    assert.ok(bodyImg, 'Share page body must include accessible fallback preview image');
    assert.equal(bodyImg.getAttribute('src'), androidTags.image);
    assert.ok((bodyImg.getAttribute('alt') || '').includes('Swamp Satoshi Frog Kaiju'));
    dom.window.close();

    // Land share page also includes featured object names in alt & description
    const landHtml = buildLandSharePageHtml({
      parcelId: parcel.parcelId,
      parcel,
      sculptures: [sculpture],
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    assert.match(landHtml, /property="og:image:url"/);
    assert.match(landHtml, /property="og:image:alt"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(landHtml, /name="twitter:image:alt"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(landHtml, /property="og:description"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(landHtml, /<img src="https:\/\/api\.spray\.land\/api\/og\/land\/GLAND-9Q8ZJ4R6\.png\?v=/);

    // Word-boundary clean truncation never cuts a word in half
    const longDescSc = {
      id: 'sc-long',
      title: 'Compass Rose',
      description: `${'word '.repeat(55)}scrollwork and patina`
    };
    const longMeta = buildSculptureOgMetadata({
      sculptureId: longDescSc.id,
      sculpture: longDescSc,
      parcel
    });
    assert.ok(longMeta.ogDescription.endsWith('…'));
    assert.ok(!/\s\w{1,2}…$/.test(longMeta.ogDescription));
  });

  test('3. injectOgMetaIntoSpaHtml injects dynamic object & land OG tags (with alt & desc) into client/index.html', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8');
    // Baseline client/index.html itself has alt & twitter:description tags
    assert.match(indexHtml, /property="og:image:alt"/);
    assert.match(indexHtml, /property="og:image:url"/);
    assert.match(indexHtml, /name="twitter:description"/);
    assert.match(indexHtml, /name="twitter:image:alt"/);

    const scMeta = buildSculptureOgMetadata({
      sculptureId: 'sc-123',
      sculpture: {
        id: 'sc-123',
        title: 'Neon Dragon',
        description: 'A glowing cyberpunk dragon perched above the plaza.'
      },
      parcel: { parcelId: 'GLAND-DRAG1', customName: 'Dragon Plaza' },
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    const rewritten = injectOgMetaIntoSpaHtml(indexHtml, scMeta);
    assert.match(rewritten, /<title>Neon Dragon on Dragon Plaza/);
    assert.match(rewritten, /property="og:image" content="https:\/\/api\.spray\.land\/api\/og\/sculpture\/sc-123\.png\?v=/);
    assert.match(rewritten, /property="og:image:alt" content="Neon Dragon on Dragon Plaza/);
    assert.match(rewritten, /property="og:description" content="A glowing cyberpunk dragon perched above the plaza\."/);
    assert.match(rewritten, /name="twitter:image:alt" content="Neon Dragon on Dragon Plaza/);
    assert.ok(rewritten.includes('<div id="root"></div>'), 'SPA root mount must remain intact');

    // No duplicate og:image tags left over from static index.html
    assert.equal((rewritten.match(/property="og:image"/g) || []).length, 1);
    assert.equal((rewritten.match(/<title>/gi) || []).length, 1);

    const landMeta = buildLandOgMetadata({
      parcelId: 'GLAND-DRAG1',
      parcel: { parcelId: 'GLAND-DRAG1', customName: 'Dragon Plaza' },
      sculptures: [{ id: 'sc-123', title: 'Neon Dragon', hidden: false }],
      apiOrigin: 'https://api.spray.land',
      publicUrl: 'https://spray.land'
    });
    const rewrittenLand = injectOgMetaIntoSpaHtml(indexHtml, landMeta);
    assert.match(rewrittenLand, /property="og:image" content="https:\/\/api\.spray\.land\/api\/og\/land\/GLAND-DRAG1\.png\?v=/);
    assert.match(rewrittenLand, /property="og:image:alt"[^>]*Neon Dragon/);
  });

  test('4. Live Express server serves exact Content-Length, Accept-Ranges, HEAD, and 206 Partial Content for Signal (WhatsApp/2)', async () => {
    const authRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        devProfile: { email: 'signal-og@spray.test', name: 'Signal OG', username: 'signal_og' }
      })
    }).then((r) => r.json());
    const token = authRes.token;

    const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        lat: 37.8057,
        lng: -122.4654,
        customName: 'SWAMP SATOSHI',
        volume: { centerLat: 37.8057, centerLng: -122.4654, widthMeters: 20, depthMeters: 20, heightMeters: 16, rotationDeg: 0 }
      })
    }).then((r) => r.json());
    const parcelId = claimRes.parcelId || claimRes.parcel?.parcelId;

    const pubRes = await fetch(`${baseUrl}/api/lands/${encodeURIComponent(parcelId)}/sculptures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: 'Swamp Satoshi Frog Kaiju',
        description: 'A 157 m wet green frog kaiju wearing a gold chain and orange Bitcoin pendant.',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#22c55e' },
          { x: 0.4, y: 0.4, z: 0, color: '#f59e0b' }
        ]
      })
    }).then((r) => r.json());
    const scId = pubRes.sculpture?.id || pubRes.id;
    assert.ok(scId, `Expected published sculpture id, got ${JSON.stringify(pubRes)}`);

    // Test GET, HEAD, and Range (206) on /share/sculpture/:id with Signal User-Agent
    const shareUrl = `${baseUrl}/share/sculpture/${encodeURIComponent(scId)}`;
    const shareGet = await fetch(shareUrl, { headers: { 'User-Agent': 'WhatsApp/2' } });
    assert.equal(shareGet.status, 200);
    assert.equal(shareGet.headers.get('accept-ranges'), 'bytes');
    assert.equal(shareGet.headers.get('content-disposition'), 'inline');
    const shareHtml = await shareGet.text();
    const expectedHtmlLen = Buffer.byteLength(shareHtml, 'utf8');
    assert.equal(Number(shareGet.headers.get('content-length')), expectedHtmlLen);
    assert.match(shareHtml, /property="og:image:alt"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(shareHtml, /property="og:description"[^>]*wet green frog kaiju/);

    const shareHead = await fetch(shareUrl, { method: 'HEAD', headers: { 'User-Agent': 'WhatsApp/2' } });
    assert.equal(shareHead.status, 200);
    assert.equal(Number(shareHead.headers.get('content-length')), expectedHtmlLen);
    assert.equal(shareHead.headers.get('accept-ranges'), 'bytes');

    const shareRange = await fetch(shareUrl, {
      headers: { 'User-Agent': 'WhatsApp/2', Range: 'bytes=0-255' }
    });
    assert.equal(shareRange.status, 206);
    assert.equal(shareRange.headers.get('content-range'), `bytes 0-255/${expectedHtmlLen}`);
    assert.equal(Number(shareRange.headers.get('content-length')), 256);

    // Test GET, HEAD, and Range (206) on /api/og/sculpture/:id.png
    const ogImgUrl = `${baseUrl}/api/og/sculpture/${encodeURIComponent(scId)}.png`;
    const imgGet = await fetch(ogImgUrl, { headers: { 'User-Agent': 'WhatsApp/2' } });
    assert.equal(imgGet.status, 200);
    assert.equal(imgGet.headers.get('accept-ranges'), 'bytes');
    assert.equal(imgGet.headers.get('content-disposition'), 'inline');
    const imgBytes = new Uint8Array(await imgGet.arrayBuffer());
    assert.equal(Number(imgGet.headers.get('content-length')), imgBytes.byteLength);

    const imgHead = await fetch(ogImgUrl, { method: 'HEAD', headers: { 'User-Agent': 'WhatsApp/2' } });
    assert.equal(imgHead.status, 200);
    assert.equal(Number(imgHead.headers.get('content-length')), imgBytes.byteLength);

    const imgRange = await fetch(ogImgUrl, {
      headers: { 'User-Agent': 'WhatsApp/2', Range: 'bytes=0-1023' }
    });
    assert.equal(imgRange.status, 206);
    assert.equal(imgRange.headers.get('content-range'), `bytes 0-1023/${imgBytes.byteLength}`);
    assert.equal(Number(imgRange.headers.get('content-length')), 1024);
    const rangeBytes = new Uint8Array(await imgRange.arrayBuffer());
    assert.deepEqual(Array.from(rangeBytes.subarray(0, 8)), Array.from(imgBytes.subarray(0, 8)));
  });

  test('5. Cloudflare Worker serves fast Range/206 /share/sculpture & injects dynamic OG into spray.land/?sculpture= SPA HTML', async () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8');
    const mockRow = {
      id: '606af03f-87f0-4977-bf58-22fcb065ae68',
      title: 'Swamp Satoshi Frog Kaiju',
      description: 'A 157 m wet green frog kaiju wearing a gold chain and orange Bitcoin pendant.',
      parcel_id: 'GLAND-9Q8ZJ4R6',
      place_name: 'San Francisco',
      voxel_count: 0,
      preview_data_url: '',
      og_preview_url: '',
      created_at: '2026-12-05T21:24:47.157Z',
      custom_model_format: 'glb',
      current_rev: 1,
      parcel_custom_name: 'SWAMP SATOSHI',
      parcel_updated_at: '2026-12-05T21:25:14.597Z'
    };
    const mockDb = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (/FROM sculptures s/i.test(sql) && args[0] === mockRow.id) {
                  return mockRow;
                }
                return null;
              },
              async all() {
                return { results: [] };
              }
            };
          }
        };
      }
    };
    const mockEnv = {
      DB: mockDb,
      PUBLIC_URL: 'https://spray.land',
      API_ORIGIN: 'https://api.spray.land',
      SESSION_SECRET: 'test-session-secret-32-chars-minimum-002',
      WALLET_ENCRYPTION_KEY: 'test-wallet-enc-key-32-chars-minimum-002',
      ASSETS: {
        async fetch(req) {
          const byteLen = Buffer.byteLength(indexHtml, 'utf8');
          return new Response(req?.method === 'HEAD' ? null : indexHtml, {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Length': String(byteLen)
            }
          });
        }
      }
    };
    const mockCtx = { waitUntil() {} };

    // 5a) Worker /share/sculpture/:id GET + HEAD + Range 206
    const shareRes = await workerDefault.fetch(
      new Request('https://api.spray.land/share/sculpture/606af03f-87f0-4977-bf58-22fcb065ae68', {
        headers: { 'User-Agent': 'WhatsApp/2' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(shareRes.status, 200);
    assert.equal(shareRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(shareRes.headers.get('content-disposition'), 'inline');
    const shareBody = await shareRes.text();
    assert.equal(
      Number(shareRes.headers.get('content-length')),
      new TextEncoder().encode(shareBody).byteLength
    );
    assert.match(shareBody, /property="og:image:alt"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(shareBody, /property="og:image:url"/);

    const shareRangeRes = await workerDefault.fetch(
      new Request('https://api.spray.land/share/sculpture/606af03f-87f0-4977-bf58-22fcb065ae68', {
        headers: { 'User-Agent': 'WhatsApp/2', Range: 'bytes=0-199' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(shareRangeRes.status, 206);
    assert.equal(Number(shareRangeRes.headers.get('content-length')), 200);

    // 5b) Worker /api/og/sculpture/:id.png HEAD + Range 206
    const imgHead = await workerDefault.fetch(
      new Request('https://api.spray.land/api/og/sculpture/606af03f-87f0-4977-bf58-22fcb065ae68.png', {
        method: 'HEAD',
        headers: { 'User-Agent': 'WhatsApp/2' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(imgHead.status, 200);
    assert.ok(Number(imgHead.headers.get('content-length')) > 2000);
    assert.equal(imgHead.headers.get('accept-ranges'), 'bytes');

    const imgRange = await workerDefault.fetch(
      new Request('https://api.spray.land/api/og/sculpture/606af03f-87f0-4977-bf58-22fcb065ae68.png', {
        headers: { 'User-Agent': 'WhatsApp/2', Range: 'bytes=0-511' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(imgRange.status, 206);
    assert.equal(Number(imgRange.headers.get('content-length')), 512);

    // 5c) Worker frontend host spray.land/?sculpture=... injects dynamic object OG tags directly!
    const spaRes = await workerDefault.fetch(
      new Request('https://spray.land/?sculpture=606af03f-87f0-4977-bf58-22fcb065ae68', {
        headers: { 'User-Agent': 'WhatsApp/2', Accept: 'text/html,application/xhtml+xml' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(spaRes.status, 200);
    assert.equal(spaRes.headers.get('accept-ranges'), 'bytes');
    const spaHtml = await spaRes.text();
    const spaByteLen = Buffer.byteLength(spaHtml, 'utf8');
    assert.equal(Number(spaRes.headers.get('content-length')), spaByteLen);
    assert.match(spaHtml, /property="og:title" content="Swamp Satoshi Frog Kaiju on SWAMP SATOSHI/);
    assert.match(spaHtml, /property="og:image" content="https:\/\/api\.spray\.land\/api\/og\/sculpture\/606af03f/);
    assert.match(spaHtml, /property="og:image:alt"[^>]*Swamp Satoshi Frog Kaiju/);
    assert.match(spaHtml, /property="og:description"[^>]*wet green frog kaiju/);

    // 5d) HEAD and Range 206 on spray.land/?sculpture=... match exact rewritten byte length
    const spaHead = await workerDefault.fetch(
      new Request('https://spray.land/?sculpture=606af03f-87f0-4977-bf58-22fcb065ae68', {
        method: 'HEAD',
        headers: { 'User-Agent': 'WhatsApp/2', Accept: 'text/html,application/xhtml+xml' }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(spaHead.status, 200);
    assert.equal(Number(spaHead.headers.get('content-length')), spaByteLen);
    assert.equal(spaHead.headers.get('accept-ranges'), 'bytes');

    const spaRange = await workerDefault.fetch(
      new Request('https://spray.land/?sculpture=606af03f-87f0-4977-bf58-22fcb065ae68', {
        headers: {
          'User-Agent': 'WhatsApp/2',
          Accept: 'text/html,application/xhtml+xml',
          Range: 'bytes=0-255'
        }
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(spaRange.status, 206);
    assert.equal(Number(spaRange.headers.get('content-length')), 256);
    assert.equal(spaRange.headers.get('content-range'), `bytes 0-255/${spaByteLen}`);
  });

  test('6. Object copy/share buttons across desktop & mobile land views route to OG share URLs', () => {
    const files = [
      'client/src/components/DesktopHub.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/SculptureModal.jsx',
      'client/src/components/studio/MobileMapSheet.jsx',
      'client/src/components/studio/PublishSculptureModal.jsx'
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(src, /buildSculptureOgShareUrl/, `${rel} must use buildSculptureOgShareUrl`);
    }
    const mobileIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.match(mobileIsoSrc, /buildLandOgShareUrl/);
    const composerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/utils/ogShareComposer.js'),
      'utf8'
    );
    assert.match(composerSrc, /drawContainImageWithBackdrop/);
    assert.match(composerSrc, /image\/jpeg/);
  });

  test('7. First-time 3D OG backfill works once for signed-in viewers, blocks non-owner overwrites, and allows owner/admin Refresh', async () => {
    const TINY_PNG_1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const TINY_PNG_2 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const TINY_PNG_3 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

    const login = async (email, name, username) =>
      fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email, name, username } })
      }).then((r) => r.json());

    const ownerAuth = await login('og-backfill-owner@spray.test', 'Owner', 'og_owner_bf');
    const viewerAuth = await login('og-backfill-viewer@spray.test', 'Viewer', 'og_viewer_bf');
    const intruderAuth = await login('og-backfill-intruder@spray.test', 'Intruder', 'og_intruder_bf');

    const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAuth.token}` },
      body: JSON.stringify({
        lat: 37.8065,
        lng: -122.4642,
        customName: 'THE CHROME THINKER',
        volume: { centerLat: 37.8065, centerLng: -122.4642, widthMeters: 20, depthMeters: 20, heightMeters: 16, rotationDeg: 0 }
      })
    }).then((r) => r.json());
    const parcelId = claimRes.parcelId || claimRes.parcel?.parcelId;
    assert.ok(parcelId);

    const pubRes = await fetch(`${baseUrl}/api/lands/${encodeURIComponent(parcelId)}/sculptures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAuth.token}` },
      body: JSON.stringify({
        title: 'Chrome Thinker in a Top Hat',
        description: 'Mirror chrome thinker on Crissy Field beach.',
        voxels: [{ x: 0, y: 0, z: 0, color: '#cbd5e1' }]
      })
    }).then((r) => r.json());
    const scId = pubRes.sculpture?.id || pubRes.id;
    assert.ok(scId);

    // 7a) Non-owner WITHOUT backfillOnly is rejected (403) even when og_preview_url is empty
    const noFlagRes = await fetch(`${baseUrl}/api/sculptures/${encodeURIComponent(scId)}/og-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerAuth.token}` },
      body: JSON.stringify({ previewDataUrl: TINY_PNG_1 })
    });
    assert.equal(noFlagRes.status, 403);

    // 7b) Signed-in viewer WITH backfillOnly: true succeeds once when og_preview_url is empty
    const backfillRes = await fetch(`${baseUrl}/api/sculptures/${encodeURIComponent(scId)}/og-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerAuth.token}` },
      body: JSON.stringify({ previewDataUrl: TINY_PNG_1, backfillOnly: true })
    });
    assert.equal(backfillRes.status, 200);
    const backfillJson = await backfillRes.json();
    assert.equal(backfillJson.ok, true);
    assert.equal(backfillJson.backfilled, true);
    assert.equal(backfillJson.alreadyPopulated, false);

    // Live OG endpoint now serves the backfilled 3D preview!
    const ogAfterBackfill = await fetch(`${baseUrl}/api/og/sculpture/${encodeURIComponent(scId)}.png`);
    assert.equal(ogAfterBackfill.status, 200);
    assert.equal(ogAfterBackfill.headers.get('x-og-source'), 'sculpture-3d-og');
    const sigAfterBackfill = ogAfterBackfill.headers.get('x-og-content-sig');

    // 7c) Non-owner CANNOT overwrite the now-populated og_preview_url (even with backfillOnly: true)
    const overwriteAttempt = await fetch(`${baseUrl}/api/sculptures/${encodeURIComponent(scId)}/og-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${intruderAuth.token}` },
      body: JSON.stringify({ previewDataUrl: TINY_PNG_2, backfillOnly: true })
    });
    assert.equal(overwriteAttempt.status, 403);

    // 7d) Owner CAN always refresh/replace the 3D OG preview at any time, rotating content signature
    const ownerRefreshRes = await fetch(`${baseUrl}/api/sculptures/${encodeURIComponent(scId)}/og-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerAuth.token}` },
      body: JSON.stringify({ previewDataUrl: TINY_PNG_3 })
    });
    assert.equal(ownerRefreshRes.status, 200);
    const ownerRefreshJson = await ownerRefreshRes.json();
    assert.equal(ownerRefreshJson.ok, true);
    assert.equal(ownerRefreshJson.backfilled, false);

    const ogAfterRefresh = await fetch(`${baseUrl}/api/og/sculpture/${encodeURIComponent(scId)}.png`);
    assert.equal(ogAfterRefresh.status, 200);
    assert.equal(ogAfterRefresh.headers.get('x-og-source'), 'sculpture-3d-og');
    assert.notEqual(ogAfterRefresh.headers.get('x-og-content-sig'), sigAfterBackfill);
  });

  test('8. SculptureModal & SculptureViewer3D wire native 1200x630 auto-backfill, clean live capture, and Refresh 3D Preview button', () => {
    const thumbSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/utils/sculptureThumbnailRenderer.js'),
      'utf8'
    );
    assert.match(thumbSrc, /export function renderSculptureOgSnapshot/);
    assert.match(thumbSrc, /width = 1200, height = 630/);

    const viewerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureViewer3D.jsx'),
      'utf8'
    );
    assert.match(viewerSrc, /captureSnapshotRef = null/);
    assert.match(viewerSrc, /const captureCleanSnapshot = \(\) =>/);
    assert.match(viewerSrc, /hideTemp\(gizmoOverlay\)/);

    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );
    assert.match(modalSrc, /renderSculptureOgSnapshot/);
    assert.match(modalSrc, /hasLive3dThumbnailGeometry/);
    assert.match(modalSrc, /backfillOnly:\s*!canRefreshSculptureOg/);
    assert.match(modalSrc, /data-testid="sculpture-refresh-og-preview-btn"/);
    assert.match(modalSrc, /Refresh 3D Preview/);
    assert.match(modalSrc, /captureSnapshotRef=\{viewerSnapshotRef\}/);
  });
});
