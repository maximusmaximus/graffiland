import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  clearCloudflareAccessJwksCache,
  createAdminStepUpSession,
  escapeCsvFormulaCell,
  flushUserActionEventsToBasin,
  isForbiddenAdminColumn,
  pruneOldUserActionEvents,
  recordAdminAuditEvent,
  recordUserActionEvent,
  revokeAdminStepUpSession,
  rowsToSafeCsv,
  scrubForbiddenAdminFields,
  verifyAdminAuditChain,
  verifyAdminStepUpToken,
  verifyCloudflareAccessJwt
} from '../shared/adminSecurity.mjs';
import { ADMIN_OPS_MCP_TOOLS, handleAdminOpsMcpJsonRpc } from '../shared/adminMcpService.mjs';
import { signJwt } from '../worker/src/crypto.js';
import worker from '../worker/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function b64Url(bytesOrStr) {
  const buf = typeof bytesOrStr === 'string' ? Buffer.from(bytesOrStr, 'utf8') : Buffer.from(bytesOrStr);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generateTestRsaKeypair(kid = 'cf-test-key-1') {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  );
  const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  return {
    privateKey: kp.privateKey,
    jwk: { ...pubJwk, kid, alg: 'RS256', use: 'sig' }
  };
}

async function signRs256Jwt(privateKey, header, claims) {
  const head = b64Url(JSON.stringify(header));
  const body = b64Url(JSON.stringify(claims));
  const data = new TextEncoder().encode(`${head}.${body}`);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, data);
  return `${head}.${body}.${b64Url(new Uint8Array(sig))}`;
}

function createTempWorkerEnv(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-admin-p1-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const raw = new DatabaseSync(dbPath);
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
  raw.exec(schemaSql);

  const d1Shim = {
    prepare(sql) {
      let params = [];
      return {
        bind(...args) {
          params = args;
          return this;
        },
        first: async () => raw.prepare(sql).get(...params) || null,
        all: async () => ({ results: raw.prepare(sql).all(...params) || [] }),
        run: async () => {
          const r = raw.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(r.changes || 0) } };
        }
      };
    }
  };

  const adapter = {
    get: async (sql, params = []) => raw.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => raw.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const r = raw.prepare(sql).run(...params);
      return { changes: Number(r.changes || 0), meta: { changes: Number(r.changes || 0) } };
    }
  };

  const sessionSecret = 'unit-test-session-secret-min-32-chars-ok';
  const env = {
    DB: d1Shim,
    PUBLIC_URL: 'https://spray.land',
    API_ORIGIN: 'https://api.spray.land',
    ROBINHOOD_NETWORK: 'testnet',
    ALLOW_DEV_GOOGLE_AUTH: 'true',
    SESSION_SECRET: sessionSecret,
    WALLET_ENCRYPTION_KEY: 'unit-test-wallet-enc-key-min-32-chars-ok',
    ...extraEnv
  };

  const pending = [];
  const ctx = {
    waitUntil(p) {
      pending.push(Promise.resolve(p).catch(() => {}));
    },
    async flush() {
      await Promise.all(pending.splice(0, pending.length));
    }
  };

  const cleanup = () => {
    try {
      raw.close();
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { raw, adapter, env, ctx, sessionSecret, cleanup };
}

function seedUser(raw, { id, email, username, userNumber, isAdmin = 0, wallet = '0x1111111111111111111111111111111111111111' }) {
  const now = new Date().toISOString();
  raw
    .prepare(
      `INSERT INTO users (
        id, email, name, username, user_number, wallet_address, encrypted_wallet_json,
        custom_payout_address, is_admin, created_at, last_login_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    )
    .run(
      id,
      email,
      username || 'User',
      username || '',
      userNumber,
      wallet,
      '{"secret_ciphertext":"SUPER_SENSITIVE_WALLET_KEY_NEVER_EXPOSE"}',
      isAdmin,
      now,
      now
    );
}

describe('Phase 1 God-Mode Admin Portal (Zero Trust, RBAC, Step-Up, Audit Chain, Ops MCP & Basin)', () => {
  test('1. Hardcoded ADMIN_EMAILS fallback is removed and fails closed', () => {
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.doesNotMatch(workerSrc, /maxinfeld@gmail\.com/i, 'worker must not hardcode personal admin email');
    assert.doesNotMatch(workerSrc, /env\.ADMIN_EMAILS\s*\|\|\s*['"][^'"]+@/, 'worker ADMIN_EMAILS must default empty');

    const serverCfg = fs.readFileSync(path.join(ROOT, 'server/config.mjs'), 'utf8');
    assert.match(serverCfg, /isProdNodeEnv/, 'server/config.mjs must fail closed in production');

    const wrangler = fs.readFileSync(path.join(ROOT, 'worker/wrangler.toml'), 'utf8');
    assert.match(wrangler, /pattern\s*=\s*"admin\.spray\.land"/, 'wrangler.toml must declare admin.spray.land');

    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
    assert.match(viteCfg, /client\/admin\/index\.html/, 'vite.config.js must isolate admin entrypoint');
  });

  test('2. Zero-Exposure column denylist scrubs secrets recursively & CSV neutralizes formula injection', () => {
    assert.equal(isForbiddenAdminColumn('encrypted_wallet_json'), true);
    assert.equal(isForbiddenAdminColumn('VAPID_PRIVATE_KEY'), true);
    assert.equal(isForbiddenAdminColumn('token_hash'), true);
    assert.equal(isForbiddenAdminColumn('challenge_nonce'), true);
    assert.equal(isForbiddenAdminColumn('username'), false);

    const obj = {
      id: 'u1',
      encrypted_wallet_json: 'TOP_SECRET',
      nested: { private_key_pem: 'SECRET_KEY', safe: 'ok' }
    };
    obj.self = obj;
    const scrubbed = scrubForbiddenAdminFields(obj);
    assert.equal('encrypted_wallet_json' in scrubbed, false);
    assert.equal('private_key_pem' in scrubbed.nested, false);
    assert.equal(scrubbed.nested.safe, 'ok');
    assert.equal(scrubbed.self, '[circular]');

    assert.equal(escapeCsvFormulaCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
    assert.equal(escapeCsvFormulaCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
    assert.equal(escapeCsvFormulaCell('@evil'), "'@evil");
    const csv = rowsToSafeCsv([
      { username: 'alice', note: '=HYPERLINK("http://evil")', encrypted_wallet_json: 'NEVER' }
    ]);
    assert.ok(!csv.includes('encrypted_wallet_json'));
    assert.ok(!csv.includes('NEVER'));
    assert.ok(csv.includes("'=HYPERLINK"));
  });

  test('3. Cloudflare Access RS256 JWT verification validates real signatures & rejects tampering/expiry/wrong aud/alg:none', async () => {
    const { privateKey, jwk } = await generateTestRsaKeypair('kid-alpha');
    const nowSec = Math.floor(Date.now() / 1000);
    const aud = 'test-aud-tag-999';
    const iss = 'https://sprayland-team.cloudflareaccess.com';

    const goodToken = await signRs256Jwt(
      privateKey,
      { alg: 'RS256', kid: 'kid-alpha', typ: 'JWT' },
      { iss, aud: [aud], email: 'Operator@Spray.Land', sub: 'cf-sub-1', iat: nowSec, exp: nowSec + 300 }
    );
    const okRes = await verifyCloudflareAccessJwt(goodToken, {
      teamDomain: 'sprayland-team',
      audience: aud,
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(okRes.valid, true);
    assert.equal(okRes.email, 'operator@spray.land');
    assert.equal(okRes.isServiceToken, false);

    // Service token JWT carries common_name without human email
    const svcToken = await signRs256Jwt(
      privateKey,
      { alg: 'RS256', kid: 'kid-alpha', typ: 'JWT' },
      { iss, aud: [aud], common_name: 'svc-ops-agent-01.access', iat: nowSec, exp: nowSec + 300 }
    );
    const svcRes = await verifyCloudflareAccessJwt(svcToken, {
      teamDomain: 'sprayland-team',
      audience: aud,
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(svcRes.valid, true);
    assert.equal(svcRes.isServiceToken, true);
    assert.equal(svcRes.commonName, 'svc-ops-agent-01.access');

    // Tampered payload rejected
    const parts = goodToken.split('.');
    const evilClaims = b64Url(JSON.stringify({ iss, aud: [aud], email: 'attacker@evil.com', iat: nowSec, exp: nowSec + 300 }));
    const tampered = await verifyCloudflareAccessJwt(`${parts[0]}.${evilClaims}.${parts[2]}`, {
      teamDomain: 'sprayland-team',
      audience: aud,
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(tampered.valid, false);
    assert.equal(tampered.reason, 'signature_invalid');

    // Wrong aud, wrong iss, expired, alg:none all rejected
    const wrongAud = await verifyCloudflareAccessJwt(goodToken, {
      teamDomain: 'sprayland-team',
      audience: 'other-aud',
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(wrongAud.reason, 'audience_mismatch');

    const wrongIss = await verifyCloudflareAccessJwt(goodToken, {
      teamDomain: 'other-team',
      audience: aud,
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(wrongIss.reason, 'issuer_mismatch');

    const expired = await verifyCloudflareAccessJwt(goodToken, {
      teamDomain: 'sprayland-team',
      audience: aud,
      nowSec: nowSec + 1000,
      staticJwks: [jwk]
    });
    assert.equal(expired.reason, 'token_expired');

    const algNone = `${b64Url(JSON.stringify({ alg: 'none' }))}.${parts[1]}.sig`;
    const noneRes = await verifyCloudflareAccessJwt(algNone, {
      teamDomain: 'sprayland-team',
      audience: aud,
      nowSec,
      staticJwks: [jwk]
    });
    assert.equal(noneRes.reason, 'unsupported_alg');
  });

  test('4. Hash-chained admin_audit_log detects tampering & Passkey step-up tokens store only SHA-256 hashes', async () => {
    const h = createTempWorkerEnv();
    try {
      await recordAdminAuditEvent(h.adapter, {
        actorUserId: 'u-admin',
        actorEmail: 'boss@spray.land',
        actorRole: 'super_admin',
        action: 'land:freeze',
        targetType: 'land',
        targetId: 'GLAND-TEST1',
        reason: 'Maintenance',
        before: { frozen: false, encrypted_wallet_json: 'MUST_BE_SCRUBBED' },
        after: { frozen: true }
      });
      await recordAdminAuditEvent(h.adapter, {
        actorUserId: 'u-admin',
        actorEmail: 'boss@spray.land',
        actorRole: 'super_admin',
        action: 'land:unfreeze',
        targetType: 'land',
        targetId: 'GLAND-TEST1'
      });

      const rawFirst = h.raw.prepare('SELECT * FROM admin_audit_log WHERE seq = 1').get();
      assert.ok(!String(rawFirst.before_json).includes('MUST_BE_SCRUBBED'));

      const okCheck = await verifyAdminAuditChain(h.adapter);
      assert.equal(okCheck.ok, true);
      assert.equal(okCheck.checked, 2);

      // Tamper with reason directly in SQLite -> integrity verifier MUST catch it
      h.raw.prepare("UPDATE admin_audit_log SET reason = 'Rewritten history' WHERE seq = 1").run();
      const badCheck = await verifyAdminAuditChain(h.adapter);
      assert.equal(badCheck.ok, false);
      assert.equal(badCheck.brokenAtSeq, 1);

      // Step-up token stored strictly as SHA-256 hash
      const sess = await createAdminStepUpSession(h.adapter, { userId: 'u-admin', credentialId: 'pk-1' });
      assert.ok(sess.token.startsWith('stp_'));
      const stored = h.raw.prepare('SELECT token_hash FROM admin_step_up_sessions WHERE id = ?').get(sess.id);
      assert.notEqual(stored.token_hash, sess.token);
      assert.equal(stored.token_hash.length, 64);

      const goodVerify = await verifyAdminStepUpToken(h.adapter, { userId: 'u-admin', token: sess.token });
      assert.equal(goodVerify.valid, true);
      const wrongUser = await verifyAdminStepUpToken(h.adapter, { userId: 'u-other', token: sess.token });
      assert.equal(wrongUser.valid, false);

      const rev = await revokeAdminStepUpSession(h.adapter, { userId: 'u-admin', token: sess.token });
      assert.equal(rev.revoked, true);
      const afterRev = await verifyAdminStepUpToken(h.adapter, { userId: 'u-admin', token: sess.token });
      assert.equal(afterRev.valid, false);
      assert.equal(afterRev.reason, 'revoked_step_up');
    } finally {
      h.cleanup();
    }
  });

  test('5. Worker /api/admin/v2/* enforces RBAC, User 360 scrubbing, land freeze, queue rescue & step-up RBAC grants', async () => {
    const h = createTempWorkerEnv({ ADMIN_EMAILS: '' });
    try {
      seedUser(h.raw, { id: 'dev-google:founder@spray.land', email: 'founder@spray.land', username: 'founder', userNumber: 1, isAdmin: 1 });
      seedUser(h.raw, { id: 'u-analyst', email: 'data@spray.land', username: 'analyst', userNumber: 2, isAdmin: 1 });
      seedUser(h.raw, { id: 'u-regular', email: 'artist@spray.land', username: 'artist', userNumber: 3, isAdmin: 0 });
      const now = new Date().toISOString();
      h.raw
        .prepare(
          `INSERT INTO admin_role_assignments (id, user_id, role_slug, granted_by, reason, expires_at, revoked_at, revoked_by, created_at)
           VALUES ('r1', 'dev-google:founder@spray.land', 'super_admin', 'migration:0027', 'bootstrap', '', '', '', ?),
                  ('r2', 'u-analyst', 'analyst_readonly', 'founder@spray.land', 'BI access', '', '', '', ?)`
        )
        .run(now, now);
      h.raw
        .prepare(
          `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
           VALUES ('GLAND-ADM00001', 'dr5ru6yz', 40.7, -74.0, 'u-regular', '0x1111', '0x1111', 0, ?)`
        )
        .run(now);
      h.raw
        .prepare(
          `INSERT INTO land_signature_requests (
             id, pairing_code, owner_sub, owner_address, action, parcel_id, sculpture_id,
             payload_json, payload_hash, canonical_message, nonce, requested_by, agent_name,
             status, created_at, updated_at, expires_at
           ) VALUES ('sig-stuck-1', 'PAIR1', 'u-regular', '0x1111', 'delete_sculpture', 'GLAND-ADM00001', 'missing-sc-uuid',
             '{}', 'h', 'm', 'n1', 'agent', 'GrokBot', 'pending', ?, ?, '2020-01-01T00:00:00.000Z')`
        )
        .run(now, now);

      const superJwt = await signJwt({ sub: 'dev-google:founder@spray.land', email: 'founder@spray.land', isAdmin: true }, h.sessionSecret);
      const analystJwt = await signJwt({ sub: 'u-analyst', email: 'data@spray.land', isAdmin: true }, h.sessionSecret);
      const userJwt = await signJwt({ sub: 'u-regular', email: 'artist@spray.land', isAdmin: false }, h.sessionSecret);

      // Re-login with empty ADMIN_EMAILS preserves migrated super_admin (zero lockout!)
      const relogin = await worker.fetch(
        new Request('https://api.spray.land/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ devProfile: { sub: 'u-super', email: 'founder@spray.land', name: 'Founder' } })
        }),
        h.env,
        h.ctx
      );
      assert.equal(relogin.status, 200);
      const reloginBody = await relogin.json();
      assert.equal(reloginBody.user.isAdmin, true);
      await h.ctx.flush();

      // Regular user denied 403
      const rDenied = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/overview', {
          headers: { Authorization: `Bearer ${userJwt}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rDenied.status, 403);

      // Analyst gets redacted user emails & cannot freeze lands (403 INSUFFICIENT_ROLE)
      const rAnalystUsers = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/users', {
          headers: { Authorization: `Bearer ${analystJwt}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rAnalystUsers.status, 200);
      const auBody = await rAnalystUsers.json();
      assert.equal(auBody.redacted, true);
      assert.ok(auBody.users.every((u) => u.email.includes('***@')));

      const rAnalystFreeze = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/lands/GLAND-ADM00001/freeze', {
          method: 'POST',
          headers: { Authorization: `Bearer ${analystJwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ frozen: true })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rAnalystFreeze.status, 403);

      // Super admin User 360 never exposes encrypted_wallet_json
      const r360 = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/users/u-regular', {
          headers: { Authorization: `Bearer ${superJwt}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(r360.status, 200);
      const text360 = await r360.text();
      assert.ok(!text360.includes('SUPER_SENSITIVE_WALLET_KEY'));
      assert.ok(!text360.includes('encrypted_wallet_json'));
      await h.ctx.flush();

      // Super admin freezes land & cancels stuck signature request (expired + missing target)
      const rFreeze = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/lands/GLAND-ADM00001/freeze', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superJwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ frozen: true, reason: 'Safety check' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rFreeze.status, 200);
      assert.equal((await rFreeze.json()).frozen, true);

      const rQueue = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/queue/signatures?status=pending', {
          headers: { Authorization: `Bearer ${superJwt}` }
        }),
        h.env,
        h.ctx
      );
      const qBody = await rQueue.json();
      assert.equal(qBody.requests.length, 1);
      assert.equal(qBody.requests[0].isExpired, true);
      assert.equal(qBody.requests[0].missingTargetSculpture, true);

      const rCancel = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/queue/signatures/sig-stuck-1/cancel', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superJwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Target already removed' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rCancel.status, 200);
      assert.equal((await rCancel.json()).status, 'cancelled');

      // RBAC grant requires Passkey step-up (428 STEP_UP_REQUIRED)
      const rGrantNoStep = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/rbac/grant', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superJwt}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetIdentifier: '@artist', roleSlug: 'support_agent', reason: 'Helpdesk' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rGrantNoStep.status, 428);

      // With valid step-up session, grant succeeds & revoking last super_admin returns 409 lockout guard
      const stepSess = await createAdminStepUpSession(h.adapter, { userId: 'dev-google:founder@spray.land', credentialId: 'pk-1' });
      const rGrantOk = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/rbac/grant', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${superJwt}`,
            'X-Admin-Step-Up': stepSess.token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            targetIdentifier: '@artist',
            roleSlug: 'support_agent',
            reason: 'Weekend support rotation',
            expiresInHours: 48
          })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rGrantOk.status, 200);
      assert.equal((await rGrantOk.json()).assignment.roleSlug, 'support_agent');

      const rRevokeLast = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/rbac/revoke', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${superJwt}`,
            'X-Admin-Step-Up': stepSess.token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ assignmentId: 'r1', reason: 'test lockout' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rRevokeLast.status, 409);

      // Schema vault flags encrypted_wallet_json as protected
      const rSchema = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/schema', {
          headers: { Authorization: `Bearer ${superJwt}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rSchema.status, 200);
      const schemaBody = await rSchema.json();
      assert.ok(schemaBody.totalTables >= 80, `Expected >= 80 D1 tables, got ${schemaBody.totalTables}`);
      const usersTable = schemaBody.tables.find((t) => t.name === 'users');
      assert.ok(usersTable.protectedColumns.includes('encrypted_wallet_json'));

      // Audit chain endpoint verifies intact across all actions
      const rVerify = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/audit/verify', {
          headers: { Authorization: `Bearer ${superJwt}` }
        }),
        h.env,
        h.ctx
      );
      const vBody = await rVerify.json();
      assert.equal(vBody.ok, true);
      assert.ok(vBody.integrity.checked >= 4);

      // Actions endpoint recorded Google relogin & supports safe CSV export
      const rCsv = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/actions?format=csv', {
          headers: { Authorization: `Bearer ${superJwt}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rCsv.status, 200);
      assert.match(rCsv.headers.get('content-type') || '', /text\/csv/);
      assert.ok((await rCsv.text()).includes('auth.google_login'));
    } finally {
      h.cleanup();
    }
  });

  test('6. Read-only Ops MCP (/api/admin/mcp) fails closed & accepts Cloudflare Access Service Tokens + isolated admin.spray.land headers', async () => {
    const origFetch = globalThis.fetch;
    clearCloudflareAccessJwksCache();
    const { privateKey, jwk } = await generateTestRsaKeypair('ops-kid-1');
    const nowSec = Math.floor(Date.now() / 1000);
    const aud = 'ops-mcp-aud-123';
    const team = 'sprayland-zero';

    globalThis.fetch = async (url, opts) => {
      if (String(url) === `https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return origFetch(url, opts);
    };

    const hOff = createTempWorkerEnv();
    const hOn = createTempWorkerEnv({
      CF_ACCESS_TEAM_DOMAIN: team,
      CF_ACCESS_AUD: aud,
      ADMIN_MCP_SERVICE_CLIENT_IDS: 'trusted-bot-01.access',
      ASSETS: {
        fetch: async (req) =>
          new Response(`<!doctype html><title>Admin ${new URL(req.url).pathname}</title>`, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          })
      }
    });

    try {
      seedUser(hOn.raw, { id: 'u1', email: 'alice@spray.land', username: 'alice', userNumber: 1, isAdmin: 1 });

      // Disabled -> 503 fail-closed
      const rDisabled = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        }),
        hOff.env,
        hOff.ctx
      );
      assert.equal(rDisabled.status, 503);

      // Missing assertion -> 401
      const rNoJwt = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        }),
        hOn.env,
        hOn.ctx
      );
      assert.equal(rNoJwt.status, 401);

      // Unlisted service token -> 403
      const rogueJwt = await signRs256Jwt(
        privateKey,
        { alg: 'RS256', kid: 'ops-kid-1' },
        { iss: `https://${team}.cloudflareaccess.com`, aud: [aud], common_name: 'untrusted-bot.access', iat: nowSec, exp: nowSec + 300 }
      );
      const rRogue = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': rogueJwt },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        }),
        hOn.env,
        hOn.ctx
      );
      assert.equal(rRogue.status, 403);

      // Trusted service token succeeds on /api/admin/mcp, blocked on human /api/admin/v2/users
      const goodSvcJwt = await signRs256Jwt(
        privateKey,
        { alg: 'RS256', kid: 'ops-kid-1' },
        { iss: `https://${team}.cloudflareaccess.com`, aud: [aud], common_name: 'trusted-bot-01.access', iat: nowSec, exp: nowSec + 300 }
      );
      const rSvcOnHuman = await worker.fetch(
        new Request('https://api.spray.land/api/admin/v2/users', {
          headers: { 'Cf-Access-Jwt-Assertion': goodSvcJwt }
        }),
        hOn.env,
        hOn.ctx
      );
      assert.equal(rSvcOnHuman.status, 403);

      const rList = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': goodSvcJwt },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        }),
        hOn.env,
        hOn.ctx
      );
      const listBody = await rList.json();
      assert.equal(listBody.result.tools.length, ADMIN_OPS_MCP_TOOLS.length);
      assert.ok(listBody.result.tools.every((t) => t.annotations?.readOnlyHint === true));

      const rCall = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': goodSvcJwt },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'admin_search_users', arguments: { limit: 10 } }
          })
        }),
        hOn.env,
        hOn.ctx
      );
      const callBody = await rCall.json();
      assert.equal(callBody.result.structuredContent.redacted, true);
      assert.equal(callBody.result.structuredContent.users[0].email, 'al***@spray.land');
      assert.ok(!JSON.stringify(callBody).includes('SUPER_SENSITIVE_WALLET_KEY'));

      // Unknown / mutating tool name rejected
      const rBadTool = await worker.fetch(
        new Request('https://api.spray.land/api/admin/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': goodSvcJwt },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'delete_user', arguments: {} }
          })
        }),
        hOn.env,
        hOn.ctx
      );
      assert.equal((await rBadTool.json()).error.code, -32602);

      // Isolated admin.spray.land edge check & strict headers
      const rAdminNoJwt = await worker.fetch(new Request('https://admin.spray.land/'), hOn.env, hOn.ctx);
      assert.equal(rAdminNoJwt.status, 401);
      assert.match(rAdminNoJwt.headers.get('x-robots-tag') || '', /noindex/);

      const humanJwt = await signRs256Jwt(
        privateKey,
        { alg: 'RS256', kid: 'ops-kid-1' },
        { iss: `https://${team}.cloudflareaccess.com`, aud: [aud], email: 'alice@spray.land', iat: nowSec, exp: nowSec + 300 }
      );
      const rAdminOk = await worker.fetch(
        new Request('https://admin.spray.land/', { headers: { 'Cf-Access-Jwt-Assertion': humanJwt } }),
        hOn.env,
        hOn.ctx
      );
      assert.equal(rAdminOk.status, 200);
      assert.equal(rAdminOk.headers.get('x-frame-options'), 'DENY');
      assert.equal(rAdminOk.headers.get('referrer-policy'), 'no-referrer');
      assert.match(rAdminOk.headers.get('content-signal') || '', /ai-input=no/);
      assert.ok((await rAdminOk.text()).includes('/admin/index.html'));
    } finally {
      globalThis.fetch = origFetch;
      clearCloudflareAccessJwksCache();
      hOff.cleanup();
      hOn.cleanup();
    }
  });

  test('7. Cloudflare Basin Pipelines exporter streams unexported user_action_events & stamps checkpoint', async () => {
    const h = createTempWorkerEnv();
    try {
      const oldMs = Date.now() - 35 * 86_400_000;
      await recordUserActionEvent(h.adapter, {
        userId: 'u1',
        action: 'land.claim',
        category: 'land',
        parcelId: 'GLAND-BASIN01',
        tsMs: oldMs,
        meta: { encrypted_wallet_json: 'STRIP_ME', ok: true }
      });
      await recordUserActionEvent(h.adapter, {
        userId: 'u1',
        action: 'mcp.place_sculpture',
        category: 'mcp',
        parcelId: 'GLAND-BASIN01'
      });

      const noCfg = await flushUserActionEventsToBasin(h.adapter);
      assert.equal(noCfg.configured, false);

      // Before export, 35d-old row is buffered when basinConfigured=true
      const pBefore = await pruneOldUserActionEvents(h.adapter, { retentionDays: 30, basinConfigured: true });
      assert.equal(pBefore.deleted, 0);

      const sentBatches = [];
      const res1 = await flushUserActionEventsToBasin(h.adapter, {
        basinEndpoint: 'https://pipelines.example.invalid/ingest',
        basinToken: 'test-token',
        fetchImpl: async (_url, opts) => {
          sentBatches.push({ auth: opts.headers.Authorization, rows: JSON.parse(opts.body) });
          return new Response('{}', { status: 200 });
        }
      });
      assert.equal(res1.configured, true);
      assert.equal(res1.exported, 2);
      assert.equal(sentBatches[0].auth, 'Bearer test-token');
      assert.ok(!JSON.stringify(sentBatches).includes('STRIP_ME'));

      // Second flush is idempotent (0 remaining)
      const res2 = await flushUserActionEventsToBasin(h.adapter, {
        basinEndpoint: 'https://pipelines.example.invalid/ingest',
        fetchImpl: async () => {
          throw new Error('should not post when nothing pending');
        }
      });
      assert.equal(res2.exported, 0);

      // Once exported, 35d-old row is safely pruned while fresh row stays hot
      const pAfter = await pruneOldUserActionEvents(h.adapter, { retentionDays: 30, basinConfigured: true });
      assert.equal(pAfter.deleted, 1);
    } finally {
      h.cleanup();
    }
  });

  test('8. Worker emits land, sculpture & moderation action events into user_action_events', async () => {
    const h = createTempWorkerEnv({ ADMIN_EMAILS: 'ops@spray.land' });
    try {
      seedUser(h.raw, {
        id: 'u-ops',
        email: 'ops@spray.land',
        username: 'opslead',
        userNumber: 1,
        isAdmin: 1,
        wallet: '0x1111111111111111111111111111111111111111'
      });
      const now = new Date().toISOString();
      const token = await signJwt(
        { sub: 'u-ops', email: 'ops@spray.land', isAdmin: true },
        h.sessionSecret
      );
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      };

      // 1) Land claim -> category: land
      const rClaim = await worker.fetch(
        new Request('https://api.spray.land/api/lands/claim', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ lat: 37.7749, lng: -122.4194, customName: 'Telemetry Plaza' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rClaim.status, 201);
      const claimData = await rClaim.json();
      const parcelId = claimData?.parcel?.parcelId || claimData?.parcelId;
      assert.ok(parcelId);

      // Seed a sculpture on that parcel to test owner visibility (sculpture) & admin hide (moderation)
      h.raw
        .prepare(
          `INSERT INTO sculptures (
            id, title, description, creator_sub, creator_name, creator_email, recipient_address,
            lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
            ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
            chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
            royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 500, ?, 0, 'v1', ?)`
        )
        .run(
          'sc-action-1',
          'Test Totem',
          'Test sculpture for action stream',
          'u-ops',
          'opslead',
          'ops@spray.land',
          '0x1111111111111111111111111111111111111111',
          37.7749,
          -122.4194,
          parcelId,
          '9q8yyk',
          '[]',
          0,
          95,
          '{}',
          '0xproof',
          'bafymeta',
          'bafymodel',
          'bafyimg',
          'https://ipfs.example/ipfs/bafymeta',
          46630,
          'Robinhood Testnet',
          '0x0000000000000000000000000000000000000001',
          '1',
          '0xtx1',
          '0x1111111111111111111111111111111111111111',
          now
        );

      // 2) Land settings update -> category: land
      const rSet = await worker.fetch(
        new Request(`https://api.spray.land/api/lands/${encodeURIComponent(parcelId)}/settings`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ chatName: 'Plaza Chat' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rSet.status, 200);

      // 3) Owner sculpture visibility toggle -> category: sculpture
      const rVis = await worker.fetch(
        new Request('https://api.spray.land/api/sculptures/sc-action-1/visibility', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ hidden: true, reason: 'Owner hiding draft' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rVis.status, 200);

      // 4) Admin moderation actions -> category: moderation
      const rFrz = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/lands/${encodeURIComponent(parcelId)}/freeze`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ frozen: true, reason: 'QA freeze' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rFrz.status, 200);

      const rMute = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/abuse/mute', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ actorKey: 'user:u-troll', durationHours: 24, note: 'Spam' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rMute.status, 200);

      const rClear = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/abuse/clear', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ actorKey: 'user:u-troll', note: 'Resolved' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rClear.status, 200);

      const rAdmHide = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/sculptures/sc-action-1/visibility', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ hidden: false, reason: 'Restore' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rAdmHide.status, 200);

      await h.ctx.flush();

      const checkCat = async (cat) => {
        const res = await worker.fetch(
          new Request(`https://admin.spray.land/api/admin/v2/actions?category=${cat}&limit=20`, {
            headers: { Authorization: `Bearer ${token}` }
          }),
          h.env,
          h.ctx
        );
        assert.equal(res.status, 200);
        const body = await res.json();
        return (body.events || []).map((e) => e.action);
      };

      const landActions = await checkCat('land');
      assert.ok(landActions.includes('land.claim'), `expected land.claim in ${landActions}`);
      assert.ok(landActions.includes('land.settings_update'), `expected land.settings_update in ${landActions}`);

      const scActions = await checkCat('sculpture');
      assert.ok(scActions.includes('sculpture.visibility_update'), `expected sculpture.visibility_update in ${scActions}`);

      const modActions = await checkCat('moderation');
      for (const expected of [
        'moderation.land_freeze',
        'moderation.abuse_mute',
        'moderation.abuse_clear',
        'moderation.sculpture_unhide'
      ]) {
        assert.ok(modActions.includes(expected), `expected ${expected} in ${modActions}`);
      }
    } finally {
      h.cleanup();
    }
  });

  test('9. Admin-only private comments & profile metadata persist for Users & Lands, stay hidden from non-admins/Ops MCP, and audit cleanly', async () => {
    const h = createTempWorkerEnv({ ADMIN_EMAILS: 'ops@spray.land' });
    try {
      seedUser(h.raw, {
        id: 'u-ops',
        email: 'ops@spray.land',
        username: 'opslead',
        userNumber: 1,
        isAdmin: 1,
        wallet: '0x1111111111111111111111111111111111111111'
      });
      seedUser(h.raw, {
        id: 'u-bob',
        email: 'bob@spray.land',
        username: 'bobcreator',
        userNumber: 2,
        isAdmin: 0,
        wallet: '0x2222222222222222222222222222222222222222'
      });
      seedUser(h.raw, {
        id: 'u-analyst',
        email: 'analyst@spray.land',
        username: 'analyst1',
        userNumber: 3,
        isAdmin: 1,
        wallet: '0x3333333333333333333333333333333333333333'
      });
      h.raw
        .prepare(
          `INSERT INTO admin_role_assignments (id, user_id, role_slug, granted_by, reason, expires_at, revoked_at, revoked_by, created_at)
           VALUES ('arole-an-1', 'u-analyst', 'analyst_readonly', 'u-ops', 'Test analyst', '', '', '', ?)`
        )
        .run(new Date().toISOString());

      const opsToken = await signJwt(
        { sub: 'u-ops', email: 'ops@spray.land', isAdmin: true },
        h.sessionSecret
      );
      const bobToken = await signJwt(
        { sub: 'u-bob', email: 'bob@spray.land', isAdmin: false },
        h.sessionSecret
      );
      const analystToken = await signJwt(
        { sub: 'u-analyst', email: 'analyst@spray.land', isAdmin: true },
        h.sessionSecret
      );
      const opsHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${opsToken}` };

      // Claim a land for bob so we can comment on it too
      const rClaim = await worker.fetch(
        new Request('https://api.spray.land/api/lands/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
          body: JSON.stringify({ lat: 37.7755, lng: -122.4185, customName: 'Bob Corner' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rClaim.status, 201);
      const claimBody = await rClaim.json();
      const parcelId = claimBody?.parcel?.parcelId || claimBody?.parcelId;
      assert.ok(parcelId);

      // 1) Non-admin & analyst_readonly cannot post admin comments (403)
      const rBobNote = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
          body: JSON.stringify({ targetType: 'user', targetId: 'u-bob', body: 'Sneaky' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rBobNote.status, 403);

      const rAnalystWrite = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${analystToken}` },
          body: JSON.stringify({ targetType: 'user', targetId: 'u-bob', body: 'Readonly cannot write' })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rAnalystWrite.status, 403);

      // 2) Admin posts private comments on both user and land + updates admin profile metadata
      const rUserNote = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/notes', {
          method: 'POST',
          headers: opsHeaders,
          body: JSON.stringify({
            targetType: 'user',
            targetId: 'u-bob',
            category: 'vip',
            severity: 'info',
            body: 'SECRET_STAFF_NOTE_USER_ONLY',
            tags: 'vip, creator-council',
            pinned: true
          })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rUserNote.status, 201);
      const userNote = (await rUserNote.json()).note;
      assert.equal(userNote.pinned, true);

      const rLandNote = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/notes', {
          method: 'POST',
          headers: opsHeaders,
          body: JSON.stringify({
            targetType: 'land',
            targetId: parcelId,
            category: 'watch',
            severity: 'warn',
            body: 'SECRET_STAFF_NOTE_LAND_ONLY'
          })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rLandNote.status, 201);
      const landNote = (await rLandNote.json()).note;

      const rMeta = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/profile-meta', {
          method: 'PUT',
          headers: opsHeaders,
          body: JSON.stringify({
            targetType: 'user',
            targetId: 'u-bob',
            flagStatus: 'vip',
            tags: ['vip', 'verified'],
            internalSummary: 'Top community builder'
          })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rMeta.status, 200);

      // 3) Admin User 360 & Land 360 include private notes + metadata
      const rU360 = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/users/u-bob', {
          headers: { Authorization: `Bearer ${opsToken}` }
        }),
        h.env,
        h.ctx
      );
      const u360 = await rU360.json();
      assert.equal(u360.adminMeta.flagStatus, 'vip');
      assert.equal(u360.internalNotes.length, 1);
      assert.equal(u360.internalNotes[0].body, 'SECRET_STAFF_NOTE_USER_ONLY');

      const rL360 = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/lands/${encodeURIComponent(parcelId)}`, {
          headers: { Authorization: `Bearer ${opsToken}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rL360.status, 200);
      const l360 = await rL360.json();
      assert.equal(l360.internalNotes.length, 1);
      assert.equal(l360.internalNotes[0].body, 'SECRET_STAFF_NOTE_LAND_ONLY');

      // 4) Public endpoints (/api/auth/me, /api/lands) NEVER expose private admin notes
      const rMePub = await worker.fetch(
        new Request('https://api.spray.land/api/auth/me', {
          headers: { Authorization: `Bearer ${bobToken}` }
        }),
        h.env,
        h.ctx
      );
      assert.ok(!(await rMePub.text()).includes('SECRET_STAFF_NOTE'));

      const rLandsPub = await worker.fetch(new Request('https://api.spray.land/api/lands'), h.env, h.ctx);
      assert.ok(!(await rLandsPub.text()).includes('SECRET_STAFF_NOTE'));

      // 4b) Read-only Ops MCP bots NEVER receive private admin notes or admin-only profile flags
      const svcCtx = {
        actorId: 'svc:test-bot.access',
        actorEmail: '',
        actorType: 'service_token',
        actorRole: 'ops_mcp_readonly',
        accessMode: 'cf_access_service_token'
      };
      const mcpUser = await handleAdminOpsMcpJsonRpc(
        h.adapter,
        { jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'admin_user_summary', arguments: { userId: 'u-bob' } } },
        svcCtx
      );
      const mcpUsers = await handleAdminOpsMcpJsonRpc(
        h.adapter,
        { jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'admin_search_users', arguments: { query: 'bob', limit: 10 } } },
        svcCtx
      );
      const mcpLands = await handleAdminOpsMcpJsonRpc(
        h.adapter,
        { jsonrpc: '2.0', id: 103, method: 'tools/call', params: { name: 'admin_search_lands', arguments: { query: parcelId, limit: 10 } } },
        svcCtx
      );
      const mcpAudit = await handleAdminOpsMcpJsonRpc(
        h.adapter,
        { jsonrpc: '2.0', id: 104, method: 'tools/call', params: { name: 'admin_audit_log_tail', arguments: { limit: 20, verifyChain: true } } },
        svcCtx
      );
      const mcpBlob = JSON.stringify({ mcpUser, mcpUsers, mcpLands, mcpAudit });
      assert.ok(!mcpBlob.includes('SECRET_STAFF_NOTE'), 'Ops MCP must never leak private staff notes');
      assert.ok(!mcpBlob.includes('Top community builder'), 'Ops MCP must never leak internal summary');
      assert.equal(mcpUser.result?.structuredContent?.internalNotes, undefined);
      assert.equal(mcpUser.result?.structuredContent?.adminMeta, undefined);
      assert.equal(mcpUsers.result?.structuredContent?.users?.[0]?.notesCount, undefined);
      assert.equal(mcpLands.result?.structuredContent?.lands?.[0]?.notesCount, undefined);

      // 4c) Also verify non-admin cannot read /api/admin/v2/notes or /api/admin/v2/lands/:parcelId
      const rBobReadNotes = await worker.fetch(
        new Request('https://admin.spray.land/api/admin/v2/notes?targetType=user&targetId=u-bob', {
          headers: { Authorization: `Bearer ${bobToken}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rBobReadNotes.status, 403);
      const rBobReadLand = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/lands/${encodeURIComponent(parcelId)}`, {
          headers: { Authorization: `Bearer ${bobToken}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal(rBobReadLand.status, 403);

      // 5) Edit & soft-delete note + verify SHA-256 audit chain remains intact
      const rPatch = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/notes/${encodeURIComponent(landNote.id)}`, {
          method: 'PATCH',
          headers: opsHeaders,
          body: JSON.stringify({ body: 'Updated land watch note', pinned: true })
        }),
        h.env,
        h.ctx
      );
      assert.equal(rPatch.status, 200);
      assert.equal((await rPatch.json()).note.pinned, true);

      const rDel = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/notes/${encodeURIComponent(landNote.id)}`, {
          method: 'DELETE',
          headers: opsHeaders
        }),
        h.env,
        h.ctx
      );
      assert.equal(rDel.status, 200);

      const rAfterDel = await worker.fetch(
        new Request(`https://admin.spray.land/api/admin/v2/lands/${encodeURIComponent(parcelId)}`, {
          headers: { Authorization: `Bearer ${opsToken}` }
        }),
        h.env,
        h.ctx
      );
      assert.equal((await rAfterDel.json()).internalNotes.length, 0);

      await h.ctx.flush();
      const chain = await verifyAdminAuditChain(h.adapter, { limit: 100 });
      assert.equal(chain.ok, true);
    } finally {
      h.cleanup();
    }
  });
});
