import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  abortPublishIdempotency,
  beginPublishIdempotency,
  completePublishIdempotency,
  extractPublishIdempotencyKey,
  IDEMPOTENCY_IN_PROGRESS_STALE_MS,
  IDEMPOTENCY_TTL_MS,
  pruneExpiredPublishIdempotencyKeys
} from '../shared/publishIdempotency.mjs';
import worker from '../worker/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteD1Env() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8'));
  sqlite.exec(
    fs.readFileSync(path.join(ROOT, 'worker/migrations/0020_publish_idempotency_keys.sql'), 'utf8')
  );

  const db = {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) ?? null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes), meta: { changes: Number(r.changes) } };
    }
  };

  const d1 = {
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...params) {
          bound = params;
          return stmt;
        },
        async first(col) {
          const row = sqlite.prepare(sql).get(...bound);
          if (!row) return null;
          return col ? row[col] : row;
        },
        async all() {
          const results = sqlite.prepare(sql).all(...bound);
          return { results, success: true };
        },
        async run() {
          const r = sqlite.prepare(sql).run(...bound);
          return { success: true, meta: { changes: Number(r.changes) } };
        }
      };
      return stmt;
    }
  };

  const kv = new Map();
  const env = {
    DB: d1,
    IPFS_KV: {
      async get(k) {
        return kv.get(k) ?? null;
      },
      async put(k, v) {
        kv.set(k, v);
      }
    },
    SESSION_SECRET: 'test-session-secret-idempotency-32bytes',
    WALLET_ENCRYPTION_KEY: 'test-wallet-key-idempotency-32bytes-min',
    ABUSE_GUARD_SECRET: 'test-abuse-secret-idempotency-32bytes',
    ALLOW_DEV_GOOGLE_AUTH: 'true',
    ABUSE_GUARD_STRICT: '1'
  };

  return { sqlite, db, env };
}

describe('Publish Idempotency Key (X-Idempotency-Key) — Dropped-Connection Retry Safety', () => {
  test('1. Shared publishIdempotency store handles reservation, concurrency, completion replay, failure abort, user scoping, and expiry', async () => {
    const { sqlite, db } = createSqliteD1Env();
    try {
      // Header & body extraction
      assert.equal(
        extractPublishIdempotencyKey({ headers: { 'x-idempotency-key': 'pub-abc12345' } }),
        'pub-abc12345'
      );
      const fetchHeaders = new Headers({ 'X-Idempotency-Key': 'pub-fetch-999' });
      assert.equal(extractPublishIdempotencyKey({ headers: fetchHeaders }), 'pub-fetch-999');
      assert.equal(extractPublishIdempotencyKey({ headers: {} }, { idempotencyKey: 'short' }), '');
      assert.equal(
        extractPublishIdempotencyKey({ headers: { 'x-idempotency-key': 'bad key with spaces!' } }),
        ''
      );

      const t0 = 1_760_000_000_000;
      const key = 'pub-key-0001';

      // Reserve atomically for user A
      const r1 = await beginPublishIdempotency(db, { userSub: 'user-a', idempotencyKey: key, nowMs: t0 });
      assert.equal(r1.reserved, true);

      // Concurrent duplicate from user A sees inProgress
      const r2 = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: key,
        nowMs: t0 + 1000
      });
      assert.equal(r2.inProgress, true);

      // User B using the exact same key is completely isolated
      const rUserB = await beginPublishIdempotency(db, {
        userSub: 'user-b',
        idempotencyKey: key,
        nowMs: t0 + 1000
      });
      assert.equal(rUserB.reserved, true);
      await abortPublishIdempotency(db, rUserB);

      // Complete user A's publish
      const receipt = { sculpture: { id: 'sc-minted-1', parcelId: 'GLAND-IDEMP1' }, ok: true };
      await completePublishIdempotency(db, r1, {
        sculptureId: 'sc-minted-1',
        status: 201,
        payload: receipt,
        nowMs: t0 + 2000
      });

      // Aborting after completion MUST be a no-op (never wipes completed receipt)
      await abortPublishIdempotency(db, r1);

      // Dropped-connection retry replays exact 201 receipt
      const replay = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: key,
        nowMs: t0 + 5000
      });
      assert.equal(replay.replay, true);
      assert.equal(replay.status, 201);
      assert.equal(replay.payload.sculpture.id, 'sc-minted-1');

      // Failed attempt abort releases lock immediately
      const failKey = 'pub-key-fail-1';
      const rf1 = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: failKey,
        nowMs: t0 + 6000
      });
      assert.equal(rf1.reserved, true);
      await abortPublishIdempotency(db, rf1);
      const rf2 = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: failKey,
        nowMs: t0 + 6100
      });
      assert.equal(rf2.reserved, true);

      // Stale in_progress lock (> 90s) is safely reclaimed
      const staleReclaim = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: failKey,
        nowMs: t0 + 6100 + IDEMPOTENCY_IN_PROGRESS_STALE_MS + 1000
      });
      assert.equal(staleReclaim.reserved, true);

      // Prune after 24h TTL cleans expired receipts
      await pruneExpiredPublishIdempotencyKeys(db, t0 + IDEMPOTENCY_TTL_MS + 60_000);
      const afterExpire = await beginPublishIdempotency(db, {
        userSub: 'user-a',
        idempotencyKey: key,
        nowMs: t0 + IDEMPOTENCY_TTL_MS + 61_000
      });
      assert.equal(afterExpire.reserved, true, 'Expired idempotency key should be reclaimable');
    } finally {
      sqlite.close();
    }
  });

  test('2. Full-stack strict Express /api/sculptures/publish replays minted 201 receipt on same X-Idempotency-Key without double-minting or 429', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-idemp-http-'));
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'idemp.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer({ strictAbuseGuard: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const mobileUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

    const apiReq = async (urlPath, opts = {}) => {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        ...opts,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': mobileUa,
          ...(opts.headers || {})
        }
      });
      const body = await res.json().catch(() => ({}));
      return { status: res.status, headers: res.headers, body };
    };

    try {
      const auth = await apiReq('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ devProfile: { email: 'idemp@test.dev', name: 'Idemp Artist' } })
      });
      assert.equal(auth.status, 200);
      const token = auth.body.token;

      const lat = 39.7402;
      const lng = -121.8411;
      const nowMs = Date.now();
      const validPol = {
        cameraReady: true,
        cameraFrames: 16,
        gyroSamples: 18,
        opticalFlowCorrelation: 0.88,
        sceneCoveragePct: 100,
        gpsSamples: [
          { lat, lng, accuracy: 4, ts: nowMs - 2000 },
          { lat: lat + 0.000001, lng, accuracy: 4, ts: nowMs - 1000 },
          { lat, lng, accuracy: 4, ts: nowMs }
        ],
        lat,
        lng,
        accuracy: 4,
        timestamp: new Date(nowMs).toISOString()
      };
      const voxels = [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0.2, z: 0, color: '#ff006e' },
        { x: 0.4, y: 0.4, z: 0, color: '#ffd166' }
      ];

      // 2A) Failed PoL with an idempotency key aborts reservation cleanly so immediate retry succeeds
      const failKey = 'pub-express-pol-retry-1';
      const failed = await apiReq('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'X-Idempotency-Key': failKey },
        body: JSON.stringify({
          title: 'Tunnel Art',
          description: 'Published right before 5G drop',
          termsAccepted: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels,
          proofOfLocation: { cameraReady: false, cameraFrames: 0, gyroSamples: 0 },
          deviceProfile: { isMobile: true, hasCamera: false, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(failed.status, 422);

      // 2B) Immediate retry with valid PoL + SAME key mints once (201)
      const firstMint = await apiReq('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'X-Idempotency-Key': failKey },
        body: JSON.stringify({
          title: 'Tunnel Art',
          description: 'Published right before 5G drop',
          termsAccepted: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels,
          proofOfLocation: validPol,
          deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(firstMint.status, 201, JSON.stringify(firstMint.body));
      assert.equal(firstMint.headers.get('x-idempotency-replayed'), null);
      const mintedId = firstMint.body.sculpture.id;

      // 2C) Simulated dropped-connection retry 50ms later with SAME X-Idempotency-Key:
      //     MUST replay the EXACT 201 receipt with X-Idempotency-Replayed: true (NOT 429, NO double-mint!)
      const replayed = await apiReq('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'X-Idempotency-Key': failKey },
        body: JSON.stringify({
          title: 'Tunnel Art',
          description: 'Published right before 5G drop',
          termsAccepted: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels,
          proofOfLocation: validPol,
          deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(replayed.status, 201, JSON.stringify(replayed.body));
      assert.equal(replayed.headers.get('x-idempotency-replayed'), 'true');
      assert.equal(replayed.body.sculpture.id, mintedId);

      // Verify strictly ONE sculpture exists on the server (no double mint!)
      const list = await apiReq('/api/sculptures');
      assert.equal((list.body.sculptures || []).length, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows SQLite handle release
      }
    }
  });

  test('3. Cloudflare Worker exposes X-Idempotency-Key CORS headers and replays minted 201 receipt without double-minting', async () => {
    const { sqlite, env } = createSqliteD1Env();
    const mobileUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36';

    try {
      // 3A) CORS preflight allows X-Idempotency-Key & exposes X-Idempotency-Replayed
      const optRes = await worker.fetch(
        new Request('https://api.spray.land/api/sculptures/publish', {
          method: 'OPTIONS',
          headers: { Origin: 'https://spray.land' }
        }),
        env
      );
      assert.match(optRes.headers.get('Access-Control-Allow-Headers') || '', /X-Idempotency-Key/);
      assert.match(optRes.headers.get('Access-Control-Expose-Headers') || '', /X-Idempotency-Replayed/);

      const authRes = await worker.fetch(
        new Request('https://api.spray.land/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.42' },
          body: JSON.stringify({ devProfile: { email: 'widemp@test.dev', name: 'Worker Idemp' } })
        }),
        env
      );
      const authBody = await authRes.json();
      assert.equal(authRes.status, 200);
      const token = authBody.token;

      const lat = 39.7415;
      const lng = -121.8405;
      const nowMs = Date.now();
      const payload = {
        title: 'Worker Tunnel Art',
        description: 'Testing dropped 5G replay on Worker',
        termsAccepted: true,
        location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4' },
          { x: 0.2, y: 0.2, z: 0, color: '#ff006e' },
          { x: 0.4, y: 0.4, z: 0, color: '#ffd166' }
        ],
        proofOfLocation: {
          cameraReady: true,
          cameraFrames: 16,
          gyroSamples: 18,
          opticalFlowCorrelation: 0.88,
          sceneCoveragePct: 100,
          gpsSamples: [
            { lat, lng, accuracy: 4, ts: nowMs - 2000 },
            { lat: lat + 0.000001, lng, accuracy: 4, ts: nowMs - 1000 },
            { lat, lng, accuracy: 4, ts: nowMs }
          ],
          lat,
          lng,
          accuracy: 4,
          timestamp: new Date(nowMs).toISOString()
        },
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
      };

      const idempKey = 'pub-worker-idemp-42';
      const firstRes = await worker.fetch(
        new Request('https://api.spray.land/api/sculptures/publish', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': mobileUa,
            'CF-Connecting-IP': '198.51.100.42',
            'X-Idempotency-Key': idempKey
          },
          body: JSON.stringify(payload)
        }),
        env
      );
      const firstBody = await firstRes.json();
      assert.equal(firstRes.status, 201, JSON.stringify(firstBody));
      assert.equal(firstRes.headers.get('X-Idempotency-Replayed'), null);

      const retryRes = await worker.fetch(
        new Request('https://api.spray.land/api/sculptures/publish', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': mobileUa,
            'CF-Connecting-IP': '198.51.100.42',
            'X-Idempotency-Key': idempKey
          },
          body: JSON.stringify(payload)
        }),
        env
      );
      const retryBody = await retryRes.json();
      assert.equal(retryRes.status, 201, JSON.stringify(retryBody));
      assert.equal(retryRes.headers.get('X-Idempotency-Replayed'), 'true');
      assert.equal(retryBody.sculpture.id, firstBody.sculpture.id);

      const countRow = sqlite.prepare('SELECT COUNT(*) AS c FROM sculptures').get();
      assert.equal(Number(countRow.c), 1, 'Worker must NOT double-mint on idempotent retry');
    } finally {
      sqlite.close();
    }
  });

  test('4. Client api.js sends X-Idempotency-Key header, marks dropped connections retryable, and MobileStudio manages per-attempt key lifecycle', () => {
    const apiSrc = fs.readFileSync(path.join(ROOT, 'client/src/utils/api.js'), 'utf8');
    assert.match(apiSrc, /'X-Idempotency-Key':\s*idempKey/);
    assert.match(apiSrc, /code === 'publish_in_progress'/);
    assert.match(apiSrc, /failed to fetch/);

    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(mobileSrc, /publishAttemptIdempRef/);
    assert.match(mobileSrc, /api\.publishSculpture\([\s\S]*\{\s*idempotencyKey\s*\}/);
    assert.match(
      mobileSrc,
      /resetFormAfterPublish[\s\S]*publishAttemptIdempRef\.current\s*=\s*\{\s*signature:\s*'',\s*key:\s*''\s*\}/
    );
  });
});
