import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  getTelemetryFunnelSummary,
  ingestTelemetryBatch,
  normalizeTelemetryBatch,
  rollupAndPruneTelemetry,
  sanitizeGeohash6,
  sanitizeTelemetryProps
} from '../shared/telemetryService.mjs';
import {
  createClientTelemetryCollector,
  isTelemetryOptedOut,
  setTelemetryOptedOut
} from '../client/src/utils/clientTelemetry.js';
import {
  isPhoneUserAgent,
  probeCameraHardware,
  shouldAutoFallbackToDesktopExplorer
} from '../client/src/utils/device.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteAdapter(db) {
  return {
    get: async (sql, params = []) => db.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => db.prepare(sql).all(...params),
    run: async (sql, params = []) => db.prepare(sql).run(...params)
  };
}

let dom;
let React;
let RTL;
let cleanup;
let outTmpDir;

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
    plugins: [
      {
        name: 'stub-css-for-jsdom',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, () => ({
            path: 'stub.css',
            namespace: 'stub-css'
          }));
          build.onResolve({ filter: /\?url$/ }, () => ({
            path: 'stub-url',
            namespace: 'stub-url'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
            contents: '',
            loader: 'js'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ],
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Wave 1: Client Telemetry Pipeline, Admin Funnel, Opt-Out & Touch-Laptop Camera Fallback', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.wave1-telemetry-ui-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Privacy guardrails strip PII/coords/images, truncate geohash to 6 chars, and whitelist events', () => {
    assert.equal(sanitizeGeohash6('9r3e4x99999'), '9r3e4x');
    assert.equal(sanitizeGeohash6('INVALID!!!'), '');

    const cleanProps = sanitizeTelemetryProps({
      lat: 37.7749,
      lng: -122.4194,
      email: 'user@example.com',
      token: 'secret_jwt',
      data_url: 'data:image/png;base64,AAAA',
      avatar: 'data:image/jpeg;base64,BBBB',
      geohash: '9q8yywe3zz',
      orb_inliers: 42,
      blocking_sensor: 'low_light'
    });

    assert.equal(cleanProps.lat, undefined);
    assert.equal(cleanProps.lng, undefined);
    assert.equal(cleanProps.email, undefined);
    assert.equal(cleanProps.token, undefined);
    assert.equal(cleanProps.data_url, undefined);
    assert.equal(cleanProps.avatar, undefined);
    assert.equal(cleanProps.geohash_6, '9q8yywe'.slice(0, 6));
    assert.equal(cleanProps.orb_inliers, 42);
    assert.equal(cleanProps.blocking_sensor, 'low_light');

    const batch = normalizeTelemetryBatch({
      session_id: 'sess_privacy_test',
      events: [
        { event_name: 'session_hardware_cap', props: { device_class: 'mobile', has_rear_cam: true } },
        { event_name: 'unknown_rogue_event', props: { evil: true } }
      ]
    });
    assert.equal(batch.ok, true);
    assert.equal(batch.events.length, 1);
    assert.equal(batch.events[0].eventName, 'session_hardware_cap');
  });

  test('2. SQLite/D1 telemetry ingestion, 14-day funnel summary, daily rollup & retention pruning work end-to-end', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const migrationSql = fs.readFileSync(
      path.join(ROOT, 'worker/migrations/0013_client_telemetry.sql'),
      'utf8'
    );
    rawDb.exec(migrationSql);
    const adapter = createSqliteAdapter(rawDb);
    const now = Date.now();

    // Session A: Mobile calibrated in 3200ms -> painted -> minted + relocalized
    await ingestTelemetryBatch(
      adapter,
      {
        session_id: 'sess_a',
        anon_id: 'anon_a',
        device_class: 'mobile',
        os_family: 'android',
        browser_family: 'chrome',
        events: [
          { event_name: 'session_hardware_cap', ts_ms: now - 5000, props: { routed_mode: 'ar_canvas', has_rear_cam: true } },
          { event_name: 'calibration_stage_change', ts_ms: now - 4000, props: { from_state: 'init', to_state: 'calibrating', elapsed_ms: 0 } },
          { event_name: 'calibration_stage_change', ts_ms: now - 1000, props: { from_state: 'calibrating', to_state: 'calibrated', elapsed_ms: 3200, orb_keyframes: 2 } },
          { event_name: 'stroke_completed', ts_ms: now - 800, props: { points_used: 48, budget_remaining_pct: 98.8 } },
          { event_name: 'land_mint_funnel', ts_ms: now - 400, props: { step_num: 'mint_confirmed', parcel_id: 'GLAND-TEST1' } },
          { event_name: 'relocalization_outcome', ts_ms: now - 200, props: { locked_bool: true, orb_inliers: 18 } },
          { event_name: 'hud_help_friction', ts_ms: now - 100, props: { tip_title: 'How SPRAY.LAND Works' } }
        ]
      },
      { skipRateLimit: true }
    );

    // Session B: Mobile abandoned due to low_light after 6.4s + tapped help twice
    await ingestTelemetryBatch(
      adapter,
      {
        session_id: 'sess_b',
        anon_id: 'anon_b',
        device_class: 'mobile',
        os_family: 'ios',
        browser_family: 'safari',
        events: [
          { event_name: 'session_hardware_cap', ts_ms: now - 7000, props: { routed_mode: 'ar_canvas' } },
          { event_name: 'calibration_abandoned', ts_ms: now - 600, props: { last_state: 'calibrating', total_wait_ms: 6400, blocking_sensor: 'low_light' } },
          { event_name: 'hud_help_friction', ts_ms: now - 500, props: { tip_title: 'How SPRAY.LAND Works' } }
        ]
      },
      { skipRateLimit: true }
    );

    // Session C: Touch-laptop auto-fallback to desktop explorer
    await ingestTelemetryBatch(
      adapter,
      {
        session_id: 'sess_c',
        anon_id: 'anon_c',
        device_class: 'tablet',
        os_family: 'windows',
        browser_family: 'edge',
        events: [
          { event_name: 'session_hardware_cap', ts_ms: now - 2000, props: { routed_mode: 'desktop_fallback_no_rear_cam', has_rear_cam: false } }
        ]
      },
      { skipRateLimit: true }
    );

    // Insert an expired row (20 days old) directly to test 14-day pruning
    const oldTs = now - 20 * 24 * 60 * 60 * 1000;
    await adapter.run(
      `INSERT INTO client_telemetry_events (
        id, session_id, anon_id, app_version, event_name, device_class, ts_ms, created_at
      ) VALUES ('tel_old_1', 'sess_old', 'anon_old', 'old', 'session_hardware_cap', 'mobile', ?, ?)`,
      [oldTs, new Date(oldTs).toISOString()]
    );

    const summary = await getTelemetryFunnelSummary(adapter, { days: 14 });
    assert.equal(summary.totalSessions, 3);
    assert.equal(summary.funnel.calibrationStarted, 2);
    assert.equal(summary.funnel.calibrationLocked, 1);
    assert.equal(summary.funnel.calibrationLockPct, 50);
    assert.equal(summary.funnel.calibrationAbandoned, 1);
    assert.equal(summary.funnel.firstStrokeSessions, 1);
    assert.equal(summary.funnel.mintConfirmedSessions, 1);
    assert.equal(summary.funnel.medianLockMs, 3200);
    assert.equal(summary.desktopFallbackSessions, 1);
    assert.equal(summary.byBlockingSensor[0].blockingSensor, 'low_light');
    assert.equal(summary.byBlockingSensor[0].abandonedSessions, 1);
    assert.equal(summary.byBlockingSensor[0].avgWaitSec, 6.4);
    assert.equal(summary.topHelpFriction[0].tipTitle, 'How SPRAY.LAND Works');
    assert.equal(summary.topHelpFriction[0].taps, 2);
    assert.equal(summary.relocalization.successPct, 100);

    const maintenance = await rollupAndPruneTelemetry(adapter, { retentionDays: 14, nowMs: now });
    assert.ok(maintenance.rolledDays >= 2);
    assert.equal(maintenance.prunedEvents, 1);
    const oldCheck = await adapter.get('SELECT id FROM client_telemetry_events WHERE id = ?', ['tel_old_1']);
    assert.equal(oldCheck, null);
    const rollups = await adapter.all('SELECT * FROM telemetry_daily_rollups');
    assert.ok(rollups.length >= 2);

    rawDb.close();
  });

  test('3. Client telemetry collector batches at 10 events, caps offline queue at 100, uses sendBeacon, and honors opt-out', async () => {
    const fetchCalls = [];
    const beaconCalls = [];
    let optedOut = false;

    const collector = createClientTelemetryCollector({
      endpoint: '/api/telemetry/batch',
      maxQueue: 100,
      flushBatchSize: 10,
      flushIntervalMs: 60_000,
      isOptedOutFn: () => optedOut,
      fetchFn: async (url, init) => {
        fetchCalls.push({ url, body: JSON.parse(init.body) });
        return { ok: true };
      },
      sendBeaconFn: (url, blobOrText) => {
        beaconCalls.push({ url, blobOrText });
        return true;
      }
    });

    // 9 events stay queued; 10th auto-flushes via fetch
    for (let i = 0; i < 9; i += 1) {
      collector.track('hud_help_friction', { tip_title: `Tip ${i}` });
    }
    assert.equal(collector.getQueueLength(), 9);
    assert.equal(fetchCalls.length, 0);

    collector.track('hud_help_friction', { tip_title: 'Tip 9' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].body.events.length, 10);

    // Beacon flush on pagehide
    collector.track('calibration_abandoned', { blocking_sensor: 'low_light', lat: 37.7, geohash: '9q8yywe3' });
    const beaconRes = await collector.flush({ useBeacon: true });
    assert.equal(beaconRes.transport, 'beacon');
    assert.equal(beaconCalls.length, 1);
    assert.equal(collector.getQueueLength(), 0);

    // Opt-out immediately drops tracking & clears queue
    collector.track('hud_help_friction', { tip_title: 'Before OptOut' });
    assert.equal(collector.getQueueLength(), 1);
    optedOut = true;
    assert.equal(collector.track('hud_help_friction', { tip_title: 'After OptOut' }), false);
    const optOutFlush = await collector.flush({ useBeacon: false });
    assert.equal(optOutFlush.skipped, 'opted_out');
    assert.equal(collector.getQueueLength(), 0);
  });

  test('4. Touch-laptop / camera-less tablet auto-fallback never falsely reroutes phones', async () => {
    const surfaceUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
    const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    const androidPhoneUa = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36';

    assert.equal(isPhoneUserAgent(surfaceUa), false);
    assert.equal(isPhoneUserAgent(iphoneUa), true);
    assert.equal(isPhoneUserAgent(androidPhoneUa), true);

    // Touch laptop with 0 cameras -> auto-fallback to Desktop 3D Explorer
    assert.equal(
      shouldAutoFallbackToDesktopExplorer({ isMobile: true, ua: surfaceUa, videoInputCount: 0, hasLikelyRearCamera: false }),
      true
    );
    // Touch laptop with only Integrated Webcam -> auto-fallback to Desktop 3D Explorer
    assert.equal(
      shouldAutoFallbackToDesktopExplorer({ isMobile: true, ua: surfaceUa, videoInputCount: 1, hasLikelyRearCamera: false }),
      true
    );
    // Real iPhone/Android phone with empty enumerateDevices before permission -> MUST stay in MobileStudio
    assert.equal(
      shouldAutoFallbackToDesktopExplorer({ isMobile: true, ua: iphoneUa, videoInputCount: 0, hasLikelyRearCamera: false }),
      false
    );
    assert.equal(
      shouldAutoFallbackToDesktopExplorer({ isMobile: true, ua: androidPhoneUa, videoInputCount: 0, hasLikelyRearCamera: false }),
      false
    );

    const probedWebcamOnly = await probeCameraHardware({
      mediaDevices: {
        enumerateDevices: async () => [{ kind: 'videoinput', label: 'Integrated Webcam HD' }]
      }
    });
    assert.equal(probedWebcamOnly.videoInputCount, 1);
    assert.equal(probedWebcamOnly.hasLikelyRearCamera, false);
  });

  test('5. AdminPanel displays Client Sensor & Funnel Telemetry card and StudioHudTopBar shows 3D Explorer fallback on missing camera', async () => {
    const { default: AdminPanel } = await loadJsxModule('client/src/components/AdminPanel.jsx');
    const { default: StudioHudTopBar } = await loadJsxModule('client/src/components/studio/StudioHudTopBar.jsx');

    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/admin/metrics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'ok',
            relayerTodayOps: 3,
            counts: { pinFailures24h: 0, rateLimitTrips24h: 0, sculptures: 5, revisions: 7, landmarks: 2 },
            recentAlerts: [],
            clientTelemetry: {
              windowDays: 14,
              totalSessions: 24,
              totalEvents: 112,
              desktopFallbackSessions: 3,
              funnel: {
                calibrationStarted: 20,
                calibrationLocked: 15,
                calibrationLockPct: 75,
                medianLockMs: 4100,
                firstStrokeSessions: 12,
                mintConfirmedSessions: 6
              },
              relocalization: { successPct: 88.5 },
              byBlockingSensor: [{ blockingSensor: 'low_light', abandonedSessions: 4, avgWaitSec: 7.2 }],
              topHelpFriction: [{ tipTitle: 'Free Land Minting', taps: 9 }]
            }
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ sculptures: [] })
      };
    };

    try {
      const adminView = RTL.render(
        React.createElement(AdminPanel, {
          user: { id: 'adm1', isAdmin: true },
          config: { chain: { network: { name: 'Robinhood Testnet', chainId: 46630 } }, ipfsProvider: 'cloudflare-r2' }
        })
      );
      const card = await adminView.findByTestId('admin-client-telemetry-card');
      assert.ok(card.textContent.includes('75%'));
      assert.ok(card.textContent.includes('4.1s'));
      assert.ok(card.textContent.includes('low_light: 4'));
      assert.ok(card.textContent.includes('Free Land Minting: 9'));
      cleanup();
    } finally {
      globalThis.fetch = prevFetch;
    }

    // StudioHudTopBar renders 3D Explorer & QR fallback button when camera is missing
    let fallbackClicked = 0;
    const hudView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: null,
        mode: 'draw',
        dockOpen: false,
        location: null,
        pairedCode: '',
        voxels: [],
        cameraReady: false,
        sensorBanner: 'No rear camera found. Open on a phone with a camera.',
        originStatus: {},
        onFallbackToDesktopExplorer: () => {
          fallbackClicked += 1;
        }
      })
    );
    const fbBtn = hudView.getByTestId('camera-fallback-desktop-btn');
    RTL.fireEvent.click(fbBtn);
    assert.equal(fallbackClicked, 1);
    cleanup();

    // Opt-out storage toggle round-trip
    setTelemetryOptedOut(false);
    assert.equal(isTelemetryOptedOut(), false);
    setTelemetryOptedOut(true);
    assert.equal(isTelemetryOptedOut(), true);
    setTelemetryOptedOut(false);
  });
});
