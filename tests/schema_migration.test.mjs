import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CATALOG_MANIFEST } from '../shared/catalogManifest.mjs';
import {
  CHUNK_SKEW_COOLDOWN_MS,
  CHUNK_SKEW_RELOAD_KEY,
  handleVitePreloadError
} from '../client/src/utils/chunkSkewGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Zero-Downtime Stability: D1 Schema Idempotency, Client Chunk-Skew Guard & Pinned Catalog Manifest', () => {
  test('worker/schema.sql and additive migration 0013_client_telemetry.sql apply cleanly and idempotently on fresh SQLite', () => {
    const schemaPath = path.join(ROOT, 'worker', 'schema.sql');
    const telemetryMigPath = path.join(ROOT, 'worker', 'migrations', '0013_client_telemetry.sql');
    const usageMigPath = path.join(ROOT, 'worker', 'migrations', '0021_catalog_model_usage.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    const telemetrySql = fs.readFileSync(telemetryMigPath, 'utf8');
    const usageSql = fs.readFileSync(usageMigPath, 'utf8');

    const db = new DatabaseSync(':memory:');
    try {
      // First apply: fresh database
      db.exec(schemaSql);
      db.exec(telemetrySql);
      db.exec(usageSql);

      // Second apply: verify complete idempotency (zero duplicate-table / duplicate-index crashes)
      db.exec(schemaSql);
      db.exec(telemetrySql);
      db.exec(usageSql);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name);

      assert.ok(tables.includes('users'));
      assert.ok(tables.includes('sculptures'));
      assert.ok(tables.includes('land_parcels'));
      assert.ok(tables.includes('client_telemetry_events'));
      assert.ok(tables.includes('telemetry_daily_rollups'));
      assert.ok(tables.includes('catalog_model_usage'));

      // Verify all worker/migrations/*.sql files are strictly additive (no DROP TABLE / DROP COLUMN)
      const migDir = path.join(ROOT, 'worker', 'migrations');
      const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql'));
      assert.ok(migFiles.length > 0);
      for (const f of migFiles) {
        const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
        assert.ok(
          !/\bDROP\s+TABLE\b/i.test(sql) && !/\bDROP\s+COLUMN\b/i.test(sql),
          `Migration ${f} must be strictly additive (no DROP TABLE / DROP COLUMN) for zero-downtime canary deploys`
        );
      }
    } finally {
      db.close();
    }
  });

  test('chunkSkewGuard reloads once on vite:preloadError, respects cooldown, and skips active unsaved AR drafts', () => {
    const memSession = new Map();
    const memLocal = new Map();
    const sessionStorageImpl = {
      getItem: (k) => (memSession.has(k) ? memSession.get(k) : null),
      setItem: (k, v) => memSession.set(k, String(v))
    };
    const localStorageImpl = {
      getItem: (k) => (memLocal.has(k) ? memLocal.get(k) : null),
      setItem: (k, v) => memLocal.set(k, String(v))
    };

    let reloads = 0;
    let prevented = 0;
    const fakeEvent = { preventDefault: () => (prevented += 1) };

    // 1. Clean session, no draft -> reloads once
    const r1 = handleVitePreloadError(fakeEvent, {
      now: 1_000_000,
      sessionStorageImpl,
      localStorageImpl,
      reloadFn: () => (reloads += 1)
    });
    assert.equal(r1.action, 'reloaded');
    assert.equal(reloads, 1);
    assert.equal(prevented, 1);
    assert.equal(memSession.get(CHUNK_SKEW_RELOAD_KEY), '1000000');

    // 2. Immediate second preload error within cooldown -> skipped (no infinite reload loop)
    const r2 = handleVitePreloadError(fakeEvent, {
      now: 1_000_000 + 5_000,
      sessionStorageImpl,
      localStorageImpl,
      reloadFn: () => (reloads += 1)
    });
    assert.equal(r2.action, 'skipped_cooldown');
    assert.equal(reloads, 1);

    // 3. After cooldown expires, if user has active unsaved voxel draft -> skipped to protect work
    memLocal.set('graffiland_local_draft', JSON.stringify({ voxels: [{ x: 0, y: 0, z: 0 }] }));
    const r3 = handleVitePreloadError(fakeEvent, {
      now: 1_000_000 + CHUNK_SKEW_COOLDOWN_MS + 1000,
      sessionStorageImpl,
      localStorageImpl,
      reloadFn: () => (reloads += 1)
    });
    assert.equal(r3.action, 'skipped_unsaved_draft');
    assert.equal(reloads, 1);

    // 4. Draft cleared & cooldown elapsed -> reloads cleanly again
    memLocal.delete('graffiland_local_draft');
    const r4 = handleVitePreloadError(fakeEvent, {
      now: 1_000_000 + CHUNK_SKEW_COOLDOWN_MS + 2000,
      sessionStorageImpl,
      localStorageImpl,
      reloadFn: () => (reloads += 1)
    });
    assert.equal(r4.action, 'reloaded');
    assert.equal(reloads, 2);
  });

  test('Pinned CC0 / Public-Domain catalog manifest contains verified immutable 40-char SHAs and zero SimReady entries', () => {
    const srcs = CATALOG_MANIFEST?.sources || {};
    assert.equal(srcs.simready, undefined);
    for (const key of ['kenney', 'quaternius', 'nasa', 'khronos', 'kaykit', 'babylon']) {
      const s = srcs[key];
      assert.ok(s, `Missing manifest source ${key}`);
      assert.match(String(s.commit || ''), /^[a-f0-9]{40}$/i, `${key} must pin an immutable 40-char Git SHA`);
      assert.ok(Array.isArray(s.items) && s.items.length > 0, `${key} must contain pinned GLB items`);
      assert.equal(s.count, s.items.length);
    }
    const total =
      srcs.kenney.count +
      srcs.quaternius.count +
      srcs.nasa.count +
      srcs.khronos.count +
      srcs.kaykit.count +
      srcs.babylon.count;
    assert.ok(total >= 6800, `Expected >= 6,800 pinned CC0/PD/open GLBs, got ${total}`);

    // Verify sync-catalog-manifest.mjs skips timestamp-only rewrites when sources are unchanged
    const syncSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'sync-catalog-manifest.mjs'), 'utf8');
    assert.ok(
      syncSrc.includes('JSON.stringify(existing.sources) === JSON.stringify(nextSources)'),
      'sync-catalog-manifest.mjs must skip rewriting shared/catalogManifest.mjs on timestamp-only runs'
    );
  });

  test('Every additive D1 migration (0014+) ALTER TABLE column and new table is wired into cd-canary.yml / schema.sql', () => {
    const cdSrc = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'cd-canary.yml'), 'utf8');
    const schemaSrc = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    const migDir = path.join(ROOT, 'worker', 'migrations');
    const migFiles = fs
      .readdirSync(migDir)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort();

    for (const file of migFiles) {
      const num = Number(file.slice(0, 4));
      if (num < 14) continue;
      const rawSql = fs.readFileSync(path.join(migDir, file), 'utf8');
      const strippedSql = rawSql.replace(/--[^\n]*/g, '');
      const invokesFileDirectly = cdSrc.includes(`worker/migrations/${file}`);

      const alterRe = /ALTER\s+TABLE\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+ADD\s+COLUMN\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi;
      let m;
      while ((m = alterRe.exec(strippedSql)) !== null) {
        const [, tableName, colName] = m;
        const inlineRe = new RegExp(
          `ALTER\\s+TABLE\\s+${tableName}\\s+ADD\\s+COLUMN\\s+${colName}\\b`,
          'i'
        );
        assert.ok(
          invokesFileDirectly || inlineRe.test(cdSrc),
          `Migration ${file} adds column ${tableName}.${colName}, which MUST be wired into .github/workflows/cd-canary.yml (CREATE TABLE IF NOT EXISTS does not add columns to existing D1 tables).`
        );
      }

      const createRe = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi;
      let cm;
      while ((cm = createRe.exec(strippedSql)) !== null) {
        const [, tableName] = cm;
        const schemaTableRe = new RegExp(
          `CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${tableName}\\b`,
          'i'
        );
        assert.ok(
          invokesFileDirectly || schemaTableRe.test(schemaSrc),
          `Migration ${file} creates table ${tableName}, which must exist in worker/schema.sql or be executed in .github/workflows/cd-canary.yml.`
        );
      }
    }

    // Verify no runtime code uses bare `no such column` regex without also matching SQLite INSERT `has no column named`
    const checkDirs = [
      path.join(ROOT, 'shared'),
      path.join(ROOT, 'worker', 'src'),
      path.join(ROOT, 'server')
    ];
    const walkJs = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkJs(full));
        else if (/\.(?:m?js|cjs)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    for (const dir of checkDirs) {
      for (const filePath of walkJs(dir)) {
        const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
        if (rel === 'shared/mcp/helpers.mjs') continue;
        const content = fs.readFileSync(filePath, 'utf8');
        const lines = content.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (/\/[^/\n]*no such column[^/\n]*\//i.test(line) && !/has no column named/i.test(line)) {
            assert.fail(
              `${rel}:${idx + 1} uses bare /no such column/ regex without SQLite INSERT "has no column named" — use isMissingColumnError() from shared/mcp/helpers.mjs.`
            );
          }
        });
      }
    }
  });
});
