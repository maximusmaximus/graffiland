import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import worker from '../worker/src/index.js';
import { signJwt } from '../worker/src/crypto.js';
import {
  FRIENDLY_SESSION_EXPIRED_NOTICE,
  isAuthRequiredError
} from '../client/src/utils/api.js';
import {
  resolveErrorNextAction,
  subscribeErrorResolveAction
} from '../client/src/utils/errorResolution.js';

const ROOT = process.cwd();
const TEST_SECRET = 'test-session-secret-0123456789abcdef0123456789abcdef';
const TEST_WALLET_KEY = 'test-wallet-key-0123456789abcdef0123456789abcdef';

function makeMockD1(onFirst) {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            first: () => onFirst(sql, params),
            all: async () => ({ results: [] }),
            run: async () => ({ success: true, meta: { changes: 0 } })
          };
        },
        first: () => onFirst(sql, []),
        all: async () => ({ results: [] }),
        run: async () => ({ success: true, meta: { changes: 0 } })
      };
    }
  };
}

function makeWorkerEnv(db) {
  return {
    DB: db,
    PUBLIC_URL: 'https://spray.land',
    SESSION_SECRET: TEST_SECRET,
    WALLET_ENCRYPTION_KEY: TEST_WALLET_KEY,
    ENABLE_DEV_LOGIN: '0'
  };
}

describe('Worker getAuthUser D1 resilience & NotificationCenter sign-in / retry bug fixes', () => {
  let dom;
  let RTL;
  let jsxTmpDir;
  let origFetch;

  before(async () => {
    origFetch = globalThis.fetch;
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-notif-signin-fix-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    globalThis.fetch = origFetch;
    dom?.window?.localStorage?.clear?.();
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    globalThis.fetch = origFetch;
    dom?.window?.close();
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  test('1) Worker getAuthUser retries transient D1 overload transparently instead of returning false 401 Google sign-in required', async () => {
    const token = await signJwt({ sub: 'google:owner-1', email: 'owner@spray.land' }, TEST_SECRET);
    let attempts = 0;
    const db = makeMockD1(async (sql) => {
      if (sql.includes('FROM users WHERE id = ?')) {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('D1 DB is overloaded');
        }
        return {
          id: 'google:owner-1',
          email: 'owner@spray.land',
          username: 'maximus',
          wallet_address: '0x1111111111111111111111111111111111111111',
          is_admin: 0,
          created_at: '2026-01-01T00:00:00Z'
        };
      }
      return null;
    });

    const req = new Request('https://spray.land/api/auth/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    // Call unbound fetch to verify no `this` binding hazard
    const unboundFetch = worker.fetch;
    const res = await unboundFetch(req, makeWorkerEnv(db), {});
    assert.equal(res.status, 200);
    assert.equal(attempts, 2, 'should retry once after transient D1 overload and succeed');
    const body = await res.json();
    assert.equal(body.user.username, 'maximus');
  });

  test('2) Worker returns 503 DB_BUSY (never 401 Google sign-in required) when D1 fails persistently for a valid JWT', async () => {
    const token = await signJwt({ sub: 'google:owner-2', email: 'owner@spray.land' }, TEST_SECRET);
    const db = makeMockD1(async () => {
      throw new Error('The Durable Object was reset because its code was updated');
    });
    const env = makeWorkerEnv(db);

    const meRes = await worker.fetch(
      new Request('https://spray.land/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      }),
      env,
      {}
    );
    assert.equal(meRes.status, 503);
    const meJson = await meRes.json();
    assert.equal(meJson.code, 'DB_BUSY');
    assert.doesNotMatch(String(meJson.error || ''), /google sign-in required/i);

    const signRes = await worker.fetch(
      new Request('https://spray.land/api/signatures/requests/req-1/mobile-sign', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      }),
      env,
      {}
    );
    assert.equal(signRes.status, 503);
    const signJson = await signRes.json();
    assert.equal(signJson.code, 'DB_BUSY');
    assert.doesNotMatch(String(signJson.error || ''), /google sign-in required/i);
  });

  test('3) Worker still fails closed with 401 on missing, tampered, or expired JWTs', async () => {
    const db = makeMockD1(async () => null);
    const env = makeWorkerEnv(db);

    const noAuth = await worker.fetch(
      new Request('https://spray.land/api/auth/me', { method: 'GET' }),
      env,
      {}
    );
    assert.equal(noAuth.status, 401);

    const badJwt = await worker.fetch(
      new Request('https://spray.land/api/auth/me', {
        method: 'GET',
        headers: { Authorization: 'Bearer invalid.jwt.token' }
      }),
      env,
      {}
    );
    assert.equal(badJwt.status, 401);

    const expiredJwt = await signJwt({ sub: 'google:old', email: 'old@spray.land' }, TEST_SECRET, -10);
    const expiredRes = await worker.fetch(
      new Request('https://spray.land/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${expiredJwt}` }
      }),
      env,
      {}
    );
    assert.equal(expiredRes.status, 401);
  });

  test('4) isAuthRequiredError & resolveErrorNextAction recognize hyphenated Google sign-in required and ignore DB_BUSY', () => {
    assert.equal(isAuthRequiredError({ status: 401, message: 'Google sign-in required' }), true);
    assert.equal(isAuthRequiredError('Google sign-in required'), true);
    assert.equal(isAuthRequiredError({ status: 503, data: { code: 'DB_BUSY' }, message: 'Busy' }), false);
    const action = resolveErrorNextAction('Google sign-in required');
    assert.equal(action.actionType, 'sign_in');
  });

  test('5) NotificationCenter hides raw "Google sign-in required" + broken Retry loop, shows Sign In button, and retries Reject as /reject (not /mobile-sign)', async () => {
    const hitUrls = [];
    let rejectCallCount = 0;
    let mode = 'auth401';

    globalThis.fetch = async (url) => {
      const u = String(url);
      hitUrls.push(u);
      if (u.includes('/api/signatures/requests/req-bug-1/mobile-sign')) {
        if (mode === 'auth401') {
          return new Response(JSON.stringify({ error: 'Google sign-in required' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/signatures/requests/req-bug-1/reject')) {
        rejectCallCount += 1;
        if (rejectCallCount === 1) {
          return new Response(JSON.stringify({ error: 'Temporary server hiccup' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({ ok: true, unreadCount: 0, notifications: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/governance')) {
        return new Response(JSON.stringify({ ok: true, proposals: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const dispatchedActions = [];
    const unsub = subscribeErrorResolveAction((act) => dispatchedActions.push(act));

    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    const pendingReq = {
      id: 'req-bug-1',
      status: 'pending',
      action: 'place_sculpture',
      summaryTitle: 'Peptide Ad Sign',
      parcelId: 'GLAND-CANDY1',
      landDisplayName: 'FREE CANDY'
    };

    RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'google:owner-1', username: 'maximus' },
          pendingApprovals: [pendingReq],
          pendingApprovalsLoaded: true
        },
        React.createElement(GlobalNotificationBell, { compact: false })
      )
    );

    // Open bell popover
    const bellBtn = await RTL.waitFor(() =>
      dom.window.document.querySelector('[data-notif-trigger="1"]')
    );
    RTL.fireEvent.click(bellBtn);

    // Part A: Approve receives genuine 401 -> must NOT show "Google sign-in required" or useless Retry
    const approveBtn = await RTL.waitFor(() =>
      RTL.screen.getByTestId('notif-inline-approve-btn')
    );
    RTL.fireEvent.click(approveBtn);

    const errBox = await RTL.waitFor(() => RTL.screen.getByTestId('notif-approval-error'));
    assert.doesNotMatch(
      errBox.textContent || '',
      /Google sign-in required/i,
      'must never expose raw "Google sign-in required" error in approval card'
    );
    assert.ok(
      (errBox.textContent || '').includes(FRIENDLY_SESSION_EXPIRED_NOTICE),
      'should display clear session-expired notice'
    );
    assert.equal(
      RTL.screen.queryByTestId('notif-approval-retry-btn'),
      null,
      '401 error must NOT show an infinite-loop Retry button'
    );
    const signInBtn = RTL.screen.getByTestId('notif-approval-signin-btn');
    RTL.fireEvent.click(signInBtn);
    assert.equal(dispatchedActions.length, 1);
    assert.equal(dispatchedActions[0].actionType, 'sign_in');
    unsub();

    // Part B: Re-open menu, click Reject -> fails once -> clicking 🔄 Retry must call /reject, NOT /mobile-sign!
    mode = 'normal';
    hitUrls.length = 0;
    RTL.fireEvent.click(bellBtn);
    const rejectBtn = await RTL.waitFor(() => RTL.screen.getByTestId('notif-inline-reject-btn'));
    RTL.fireEvent.click(rejectBtn);

    const retryBtn = await RTL.waitFor(() => RTL.screen.getByTestId('notif-approval-retry-btn'));
    const mobileSignCallsBefore = hitUrls.filter((u) => u.includes('/mobile-sign')).length;
    RTL.fireEvent.click(retryBtn);

    await RTL.waitFor(() => {
      assert.equal(rejectCallCount, 2, 'Retry after failed Reject must retry /reject');
    });
    const mobileSignCallsAfter = hitUrls.filter((u) => u.includes('/mobile-sign')).length;
    assert.equal(
      mobileSignCallsAfter,
      mobileSignCallsBefore,
      'Retry after failed Reject must NEVER accidentally invoke /mobile-sign (Approve)!'
    );
  });
});
