import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditNoPlaintextSensitiveFields,
  buildPublicDrManifest,
  classifyGfsRetention,
  parseBackupPublicKey,
  renderFailoverWranglerToml,
  validateSqlDumpSanity,
  verifyTableRowParity
} from '../shared/drBackup.mjs';
import { generateNativeX25519Keypair, runDrBackup } from '../scripts/dr-backup.mjs';
import { runRestoreDrill } from '../scripts/dr-bootstrap.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(REPO_ROOT, 'worker/schema.sql'), 'utf8');
const FAILOVER_TEMPLATE = fs.readFileSync(
  path.join(REPO_ROOT, 'deploy/wrangler.failover.toml.template'),
  'utf8'
);

describe('3-2-1-1-0 Disaster Recovery helpers & encrypted round-trip', () => {
  test('parseBackupPublicKey accepts valid age1 / spraydr1 public keys and rejects secret keys', () => {
    const validAgePub = `age1${'q'.repeat(58)}`;
    const ageParsed = parseBackupPublicKey(validAgePub);
    assert.equal(ageParsed.ok, true);
    assert.equal(ageParsed.format, 'age');

    const kp = generateNativeX25519Keypair();
    const nativeParsed = parseBackupPublicKey(kp.publicKey);
    assert.equal(nativeParsed.ok, true);
    assert.equal(nativeParsed.format, 'native-x25519');

    // Secret keys MUST always be refused
    const fakeAgeSec = `${['AGE', 'SECRET', 'KEY'].join('-')}-1${'Q'.repeat(58)}`;
    const badAge = parseBackupPublicKey(fakeAgeSec);
    assert.equal(badAge.ok, false);
    assert.match(badAge.error || '', /Refused: secret key/i);

    const badNative = parseBackupPublicKey(kp.secretKey);
    assert.equal(badNative.ok, false);
    assert.match(badNative.error || '', /Refused: secret key/i);

    assert.equal(parseBackupPublicKey('').ok, false);
    assert.equal(parseBackupPublicKey('not-a-key').ok, false);
  });

  test('auditNoPlaintextSensitiveFields catches emails, OAuth subs, secret keys, JWTs, and forbidden keys', () => {
    const clean = buildPublicDrManifest({
      snapshotId: 'sprayland-dr-20261208T060000Z',
      capturedAt: '2026-12-08T06:00:00.000Z',
      commitSha: '8ec5fb18b95518a1cbbd71d620cff78550fa384a',
      ciphertextSha256: 'a'.repeat(64),
      ciphertextBytes: 4200000,
      d1BytesRaw: 32362496,
      d1BytesCompressed: 4199000,
      tableCount: 73,
      totalRows: 4500,
      kvKeyCount: 19,
      ipfsCidCount: 1200,
      mediaObjectCount: 435,
      mediaTotalBytes: 264310341
    });
    assert.equal(auditNoPlaintextSensitiveFields(clean).ok, true);
    assert.equal(clean.encryption.ciphertextSha256Short, 'aaaaaaaaaaaa');

    // Inject forbidden fields dynamically (never commit raw credentials)
    assert.equal(
      auditNoPlaintextSensitiveFields({ contact: 'alice' + '@' + 'example.com' }).ok,
      false
    );
    assert.equal(
      auditNoPlaintextSensitiveFields({ actor: 'google:' + '104375616585043575848' }).ok,
      false
    );
    assert.equal(
      auditNoPlaintextSensitiveFields({ encrypted_wallet_json: '{}' }).ok,
      false
    );
    assert.equal(
      auditNoPlaintextSensitiveFields({ note: `${['AGE', 'SECRET', 'KEY'].join('-')}-1TEST` }).ok,
      false
    );
    assert.equal(
      auditNoPlaintextSensitiveFields({ note: '0x' + 'b'.repeat(64) }).ok,
      false
    );
    const syntheticJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ0ZXN0In0', 'dGVzdHNpZ25hdHVyZTE'].join('.');
    assert.equal(auditNoPlaintextSensitiveFields({ note: syntheticJwt }).ok, false);
  });

  test('classifyGfsRetention keeps 6-hourly/daily/weekly/monthly anchors and enforces safety floor', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
    const snaps = [];
    // Generate 15 months of 6-hourly snapshots (~1800 snapshots)
    for (let h = 0; h <= 450 * 24; h += 6) {
      const iso = new Date(nowMs - h * 3600 * 1000).toISOString();
      snaps.push({ id: `sprayland-dr-${iso}`, createdAt: iso });
    }
    const plan = classifyGfsRetention(snaps, { nowMs });
    assert.ok(plan.keep.length > 50 && plan.keep.length < 100, `unexpected keep count ${plan.keep.length}`);
    assert.ok(plan.prune.length > 1600, `expected >1600 pruned, got ${plan.prune.length}`);

    const tiers = new Set(plan.keep.map((k) => k.tier));
    assert.ok(tiers.has('6-hourly'));
    assert.ok(tiers.has('daily'));
    assert.ok(tiers.has('weekly'));
    assert.ok(tiers.has('monthly'));

    // Safety floor: even if every backup is 5 years old, keep the newest 1!
    const ancient = [
      { id: 'old-1', createdAt: '2020-01-01T00:00:00.000Z' },
      { id: 'old-2', createdAt: '2021-06-01T00:00:00.000Z' }
    ];
    const ancientPlan = classifyGfsRetention(ancient, { nowMs });
    assert.equal(ancientPlan.keep.length, 1);
    assert.equal(ancientPlan.keep[0].id, 'old-2');
    assert.equal(ancientPlan.keep[0].tier, 'safety-floor');
  });

  test('validateSqlDumpSanity & verifyTableRowParity catch broken dumps and mismatched counts', () => {
    assert.equal(validateSqlDumpSanity(SCHEMA_SQL).ok, true);
    assert.equal(validateSqlDumpSanity('Error: auth failed').ok, false);
    assert.equal(validateSqlDumpSanity('BEGIN TRANSACTION;\nCREATE TABLE users(id TEXT);').ok, false);

    const exact = verifyTableRowParity({ users: 20, sculptures: 493 }, { users: 20, sculptures: 493, sqlite_sequence: 9 });
    assert.equal(exact.ok, true);
    assert.equal(exact.totalActualRows, 513);

    const mismatch = verifyTableRowParity({ users: 20, sculptures: 493 }, { users: 19 });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.mismatches.length, 2);
  });

  test('renderFailoverWranglerToml produces valid config with zero unresolved placeholders', () => {
    const rendered = renderFailoverWranglerToml(FAILOVER_TEMPLATE, {
      workerName: 'graffiland-api-dr',
      publicUrl: 'https://spray.land',
      apiOrigin: 'https://api.spray.land',
      d1Name: 'graffiland-db-dr',
      d1Id: '11111111-2222-3333-4444-555555555555',
      kvId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      r2Bucket: 'graffiland-media-dr',
      apiCustomDomain: 'api.spray.land',
      zoneName: 'spray.land'
    });
    assert.ok(!rendered.includes('{{'));
    assert.ok(rendered.includes('database_id = "11111111-2222-3333-4444-555555555555"'));
    assert.ok(rendered.includes('bucket_name = "graffiland-media-dr"'));
    assert.ok(rendered.includes('pattern = "api.spray.land"'));

    assert.throws(() =>
      renderFailoverWranglerToml(FAILOVER_TEMPLATE, {
        publicUrl: 'https://spray.land',
        apiOrigin: 'https://api.spray.land',
        d1Name: 'dr',
        d1Id: '',
        kvId: '',
        r2Bucket: 'dr'
      })
    );
  });

  test('end-to-end encrypted backup -> tamper check -> SQLite restore drill -> row parity', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-dr-test-'));
    try {
      const sourceDbPath = path.join(workDir, 'source.sqlite');
      const db = new DatabaseSync(sourceDbPath);
      db.exec(SCHEMA_SQL);
      const seededAdminRoles = Number(db.prepare('SELECT COUNT(*) AS c FROM admin_roles').get()?.c ?? 0);
      assert.equal(seededAdminRoles, 6);
      const expectedTotalRows = seededAdminRoles + 3;
      const now = '2026-12-08T06:00:00.000Z';
      db.prepare(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'google:999000111222',
        'private-user@example.com',
        'Test Artist',
        'testartist',
        '0x000000000000000000000000000000000000dEaD',
        '{"cipher":"sensitive-encrypted-blob"}',
        now,
        now
      );
      db.prepare(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES ('GLAND-TESTDR01', '9q8yyk8y', 37.7749, -122.4194, 'google:999000111222', '0x000000000000000000000000000000000000dEaD', '0x000000000000000000000000000000000000dEaD', 1, ?)`
      ).run(now);
      db.prepare(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash,
          simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
        ) VALUES (
          'sc-dr-1', 'Resilient Cube', 'Backup test', 'google:999000111222', 'Test Artist', 'private-user@example.com',
          '0x000000000000000000000000000000000000dEaD', 37.7749, -122.4194, 'GLAND-TESTDR01', '9q8yyk8y',
          '[]', 1, 99, '{}', '0x1234', 'bafyMeta1', 'bafyModel1', 'bafyImg1', 'https://ipfs.example/1',
          46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '1', '0x9999',
          1, 500, '0x000000000000000000000000000000000000dEaD', 'v1', 0, ?
        )`
      ).run(now);
      db.close();

      const kp = generateNativeX25519Keypair();
      const outDir = path.join(workDir, 'out');
      const res = await runDrBackup({
        sqlite: sourceDbPath,
        outDir,
        publicKey: kp.publicKey,
        commitSha: '8ec5fb18b95518a1cbbd71d620cff78550fa384a'
      });

      // Ciphertext MUST NOT leak plaintext email or wallet JSON
      const rawCipher = fs.readFileSync(res.artifactPath).toString('latin1');
      assert.equal(rawCipher.includes('private-user@example.com'), false);
      assert.equal(rawCipher.includes('sensitive-encrypted-blob'), false);

      // Public manifest MUST be strictly zero-PII
      const pubText = fs.readFileSync(res.manifestPath, 'utf8');
      assert.equal(pubText.includes('private-user@example.com'), false);
      assert.equal(pubText.includes('google:999000111222'), false);
      assert.equal(res.manifest.ipfs.indexedCidCount, 3);
      assert.equal(res.manifest.database.totalRows, expectedTotalRows);

      // Full restore drill with correct private key succeeds
      const drillJsonPath = path.join(workDir, 'drill.json');
      const { report } = runRestoreDrill({
        snapshot: res.artifactPath,
        shaFile: res.shaPath,
        secretKey: kp.secretKey,
        outDrillJson: drillJsonPath
      });
      assert.equal(report.passed, true);
      assert.equal(report.shaVerified, true);
      assert.equal(report.integrityCheck, 'ok');
      assert.equal(report.totalActualRows, expectedTotalRows);
      assert.equal(report.ipfsCidCount, 3);
      assert.ok(fs.existsSync(drillJsonPath));

      // Wrong key fails authentication tag
      const wrongKp = generateNativeX25519Keypair();
      assert.throws(() =>
        runRestoreDrill({
          snapshot: res.artifactPath,
          shaFile: res.shaPath,
          secretKey: wrongKp.secretKey
        })
      );

      // Tampered ciphertext fails SHA-256 verification before decryption
      const tamperedPath = path.join(workDir, 'tampered.bundle.zst.spraydr');
      const bytes = fs.readFileSync(res.artifactPath);
      bytes[bytes.length - 1] ^= 0xff;
      fs.writeFileSync(tamperedPath, bytes);
      assert.throws(
        () =>
          runRestoreDrill({
            snapshot: tamperedPath,
            shaFile: res.shaPath,
            secretKey: kp.secretKey
          }),
        /SHA-256 mismatch/i
      );
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
