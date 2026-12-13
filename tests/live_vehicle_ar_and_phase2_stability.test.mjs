import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  activateVehicleArStopTracker,
  buildVehicleArExitMessage,
  createScreenWakeLockController,
  createVehicleArStopTracker,
  evaluateVehicleArStopTimer,
  selectClosestVehicleArTarget,
  stepVehicleArStopTracker,
  VEHICLE_AR_LOOKAHEAD_METERS,
  VEHICLE_AR_STOP_EXIT_MS
} from '../client/src/utils/vehicleArMode.js';
import {
  clearAllSpeedGuardNotifications,
  getActiveSpeedGuardNotifications,
  upsertSpeedGuardNotification,
  upsertVehicleArExitedNotification,
  VEHICLE_AR_EXIT_NOTIF_ID
} from '../client/src/utils/walkingSpeedGuard.js';
import {
  createOrbApproachScaleTracker,
  stepOrbApproachScaleLock
} from '../client/src/utils/orbApproachScaleLock.js';
import {
  evaluateWebXrInterferencePrompt,
  WEBXR_INTERFERENCE_DISMISS_COOLDOWN_MS
} from '../client/src/utils/webxrArSession.js';
import {
  normalizeTelemetryBatch,
  summarizeTelemetryRows
} from '../shared/telemetryService.mjs';
import {
  decodeCoarseGeohash6,
  encodeCoarseGeohash6
} from '../client/src/utils/clientTelemetry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Live Vehicle AR Mode & Phase 2 AR Stability + Admin Drift Telemetry', () => {
  test('1. Vehicle AR 10-minute continuous stop tracker resets on movement and auto-exits after >10 min parked', () => {
    const tracker = createVehicleArStopTracker();
    const t0 = 1_700_000_000_000;
    activateVehicleArStopTracker(tracker, t0);

    // Moving at highway speed keeps timer reset
    const moving = stepVehicleArStopTracker(tracker, {
      speedMps: 18,
      lat: 37.7749,
      lng: -122.4194,
      isTooFast: true,
      nowMs: t0 + 10_000
    });
    assert.equal(moving.isStopped, false);
    assert.equal(moving.shouldAutoExit, false);

    // Stopped at a red light for 9m 59s must NOT auto-exit
    const stopStart = t0 + 20_000;
    stepVehicleArStopTracker(tracker, {
      speedMps: 0,
      lat: 37.775,
      lng: -122.4194,
      isTooFast: false,
      nowMs: stopStart
    });
    const almostTenMin = stepVehicleArStopTracker(tracker, {
      speedMps: 0.2,
      lat: 37.775 + 10 / 111320, // 10m parked GPS wander ignored
      lng: -122.4194,
      isTooFast: false,
      nowMs: stopStart + VEHICLE_AR_STOP_EXIT_MS - 1000
    });
    assert.equal(almostTenMin.isStopped, true);
    assert.equal(almostTenMin.shouldAutoExit, false);

    // Resuming motion resets the stop clock
    const resumed = stepVehicleArStopTracker(tracker, {
      speedMps: 8,
      lat: 37.776,
      lng: -122.4194,
      isTooFast: true,
      nowMs: stopStart + VEHICLE_AR_STOP_EXIT_MS - 500
    });
    assert.equal(resumed.isStopped, false);
    assert.equal(resumed.stoppedElapsedMs, 0);

    // Parking continuously > 10 minutes triggers auto-exit (both via GPS tick and silent interval watchdog)
    const parkStart = stopStart + VEHICLE_AR_STOP_EXIT_MS + 10_000;
    stepVehicleArStopTracker(tracker, {
      speedMps: 0,
      lat: 37.777,
      lng: -122.4194,
      isTooFast: false,
      nowMs: parkStart
    });
    const timedOut = evaluateVehicleArStopTimer(tracker, parkStart + VEHICLE_AR_STOP_EXIT_MS + 500);
    assert.equal(timedOut.isStopped, true);
    assert.equal(timedOut.shouldAutoExit, true);
    assert.match(buildVehicleArExitMessage({ stoppedMinutes: 10 }), /over 10 minutes/i);
  });

  test('2. selectClosestVehicleArTarget picks closest modeled land within 400m road lookahead and honors map selection', () => {
    const loc = { lat: 37.7749, lng: -122.4194 };
    const farEmpty = {
      parcelId: 'GLAND-EMPTY',
      displayName: 'Empty Lot',
      lat: 37.7749 + 220 / 111320,
      lng: -122.4194
    };
    const modeledLand = {
      parcelId: 'GLAND-ART',
      displayName: 'Neon Plaza',
      lat: 37.7749 + 250 / 111320, // 30m further than empty lot (< 45m preference window), still < 400m
      lng: -122.4194
    };
    const tooFarLand = {
      parcelId: 'GLAND-FAR',
      displayName: 'Far Away',
      lat: 37.7749 + 650 / 111320, // > 400m
      lng: -122.4194
    };
    const sculptures = [
      {
        id: 'sc-1',
        parcelId: 'GLAND-ART',
        title: 'Chrome Dragon',
        lat: modeledLand.lat,
        lng: modeledLand.lng
      }
    ];

    const best = selectClosestVehicleArTarget({
      nearbyParcels: [farEmpty, modeledLand, tooFarLand],
      nearbySculptures: sculptures,
      location: loc,
      maxDistanceMeters: VEHICLE_AR_LOOKAHEAD_METERS
    });
    assert.ok(best);
    assert.equal(best.parcelId, 'GLAND-ART');
    assert.equal(best.closestModelName, 'Chrome Dragon');
    assert.match(best.displayName, /Chrome Dragon · Neon Plaza/);
    assert.equal(best.outOfArRange, false);

    // Preferred land tapped from Nearby Map overrides default sort
    const preferred = selectClosestVehicleArTarget({
      nearbyParcels: [farEmpty, modeledLand, tooFarLand],
      nearbySculptures: sculptures,
      location: loc,
      preferredParcelId: 'GLAND-EMPTY',
      maxDistanceMeters: VEHICLE_AR_LOOKAHEAD_METERS
    });
    assert.equal(preferred?.parcelId, 'GLAND-EMPTY');
  });

  test('3. Phase 2 visual ORB approach scale-lock drives smooth forward pull during GPS dropout and decays on clean GPS', () => {
    const tracker = createOrbApproachScaleTracker();
    let t = 10_000;

    // Fresh GPS calibrates baseline landmark scale without engaging visual pull
    const clean = stepOrbApproachScaleLock(tracker, {
      parcelId: 'GLAND-1',
      estimatedScale: 1.0,
      inlierCount: 18,
      reprojectionErrorPx: 1.8,
      anchorDistanceMeters: 20,
      gpsStaleMs: 400,
      gpsInterference: false,
      isWalking: true,
      nowMs: t
    });
    assert.equal(clean.locked, false);
    assert.equal(clean.visualForwardPullMeters, 0);

    // GPS stalls for 5s while user walks closer and ORB landmarks grow (1.25x -> 1.45x)
    t += 500;
    stepOrbApproachScaleLock(tracker, {
      parcelId: 'GLAND-1',
      estimatedScale: 1.25,
      inlierCount: 18,
      reprojectionErrorPx: 2.1,
      anchorDistanceMeters: 20,
      gpsStaleMs: 5000,
      gpsInterference: true,
      isWalking: true,
      nowMs: t
    });
    t += 500;
    const locked = stepOrbApproachScaleLock(tracker, {
      parcelId: 'GLAND-1',
      estimatedScale: 1.45,
      inlierCount: 20,
      reprojectionErrorPx: 1.9,
      anchorDistanceMeters: 20,
      gpsStaleMs: 5500,
      gpsInterference: true,
      isWalking: true,
      nowMs: t
    });
    assert.equal(locked.locked, true);
    assert.ok(
      locked.visualForwardPullMeters > 1.5 && locked.visualForwardPullMeters <= 12,
      `Expected smooth positive ORB forward pull during GPS dropout, got ${locked.visualForwardPullMeters}m`
    );

    // Clean GPS returns -> decays smoothly back down
    for (let i = 0; i < 6; i += 1) {
      t += 600;
      stepOrbApproachScaleLock(tracker, {
        parcelId: 'GLAND-1',
        estimatedScale: 1.45,
        inlierCount: 18,
        reprojectionErrorPx: 1.9,
        anchorDistanceMeters: 15,
        gpsStaleMs: 200,
        gpsInterference: false,
        isWalking: false,
        nowMs: t
      });
    }
    assert.ok(tracker.visualForwardPullMeters < locked.visualForwardPullMeters * 0.4);
  });

  test('4. evaluateWebXrInterferencePrompt triggers only on supported Android interference and honors dismiss cooldown', () => {
    const now = 500_000;
    assert.equal(
      evaluateWebXrInterferencePrompt({
        webxrSupported: true,
        webxrActive: false,
        trackingInterferenceActive: true,
        interferenceEventsCount: 1,
        interferenceSustainedMs: 2000,
        nowMs: now
      }),
      false
    );
    assert.equal(
      evaluateWebXrInterferencePrompt({
        webxrSupported: true,
        webxrActive: false,
        trackingInterferenceActive: true,
        interferenceEventsCount: 2,
        interferenceSustainedMs: 2000,
        nowMs: now
      }),
      true
    );
    assert.equal(
      evaluateWebXrInterferencePrompt({
        webxrSupported: true,
        webxrActive: false,
        trackingInterferenceActive: true,
        interferenceEventsCount: 3,
        vehicleArMode: true,
        nowMs: now
      }),
      false
    );
    assert.equal(
      evaluateWebXrInterferencePrompt({
        webxrSupported: true,
        webxrActive: false,
        trackingInterferenceActive: true,
        interferenceEventsCount: 3,
        dismissedAtMs: now - WEBXR_INTERFERENCE_DISMISS_COOLDOWN_MS + 5000,
        nowMs: now
      }),
      false
    );
  });

  test('5. summarizeTelemetryRows aggregates tracking_drift_event kinds, recoil blocks, raw GPS accuracy, reasons, and ~100m hotspots', () => {
    const summary = summarizeTelemetryRows([
      {
        session_id: 's1',
        event_name: 'tracking_drift_event',
        device_class: 'mobile_phone',
        geohash_6: '9q8yyk',
        props_json: JSON.stringify({
          kind: 'compass',
          reason: 'gradual_magnetic_drift',
          magnetic_interference: true,
          gps_interference: false,
          raw_gps_accuracy_m: 18,
          recoil_rejected_count: 0
        }),
        ts_ms: 1700000001000
      },
      {
        session_id: 's2',
        event_name: 'tracking_drift_event',
        device_class: 'mobile_phone',
        geohash_6: '9q8yyk',
        props_json: JSON.stringify({
          kind: 'gps',
          reason: 'gps_backward_recoil',
          magnetic_interference: false,
          gps_interference: true,
          raw_gps_accuracy_m: 26,
          recoil_rejected_count: 3
        }),
        ts_ms: 1700000005000
      },
      {
        session_id: 's2',
        event_name: 'tracking_drift_event',
        device_class: 'mobile_phone',
        geohash_6: '9q8yym',
        props_json: JSON.stringify({
          kind: 'combined',
          reason: 'magnetic_spike',
          magnetic_interference: true,
          gps_interference: true,
          raw_gps_accuracy_m: 22,
          recoil_rejected_count: 4
        }),
        ts_ms: 1700000025000
      }
    ]);

    assert.equal(summary.drift.events, 3);
    assert.equal(summary.drift.affectedSessions, 2);
    assert.equal(summary.drift.byKind.compass, 1);
    assert.equal(summary.drift.byKind.gps, 1);
    assert.equal(summary.drift.byKind.combined, 1);
    assert.equal(summary.drift.recoilRejectedTotal, 4); // max per session (s2: 4)
    assert.equal(summary.drift.avgRawGpsAccuracyM, 22);
    assert.equal(summary.drift.hotspots[0].geohash6, '9q8yyk');
    assert.equal(summary.drift.hotspots[0].events, 2);

    // Client-side privacy-safe coarse 6-char geohash encoder (never transmits exact lat/lng)
    const sfHash = encodeCoarseGeohash6(37.7749, -122.4194);
    assert.equal(sfHash, '9q8yyk');
    assert.equal(sfHash.length, 6);
    assert.equal(encodeCoarseGeohash6(0, 0), '');
    assert.equal(encodeCoarseGeohash6(NaN, -122), '');
    assert.equal(encodeCoarseGeohash6(95, 10), '');

    const batch = normalizeTelemetryBatch({
      session_id: 'sess-geo-1',
      events: [
        {
          event_name: 'tracking_drift_event',
          props: {
            kind: 'compass',
            reason: 'gradual_magnetic_drift',
            geohash_6: sfHash,
            lat: 37.7749, // must be stripped by privacy guardrail even if accidentally passed
            lng: -122.4194
          }
        }
      ]
    });
    assert.equal(batch.events.length, 1);
    assert.equal(batch.events[0].geohash6, '9q8yyk');
    assert.equal(batch.events[0].propsJson.includes('37.7749'), false);
  });

  describe('6. React UI Verification (VehicleArOverlay, ARLandGuidanceOverlay WebXR/HD, AdminPanel Drift Card & Source Wiring)', () => {
    const tmpDir = path.join(ROOT, 'tests', '.tmp-vehicle-ar-phase2-ui');
    let dom = null;
    let React = null;
    let createRoot = null;
    let act = null;
    let VehicleArOverlay = null;
    let VehicleArPassengerModal = null;
    let ARLandGuidanceOverlay = null;
    let AdminPanel = null;

    before(async () => {
      fs.mkdirSync(tmpDir, { recursive: true });
      const vehicleBundle = path.join(tmpDir, 'vehicle.mjs');
      const guidanceBundle = path.join(tmpDir, 'guidance.mjs');
      const adminBundle = path.join(tmpDir, 'admin.mjs');

      const commonOpts = {
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
        logLevel: 'silent'
      };
      await Promise.all([
        esbuild.build({
          ...commonOpts,
          entryPoints: [path.join(ROOT, 'client/src/components/studio/VehicleArOverlay.jsx')],
          outfile: vehicleBundle
        }),
        esbuild.build({
          ...commonOpts,
          entryPoints: [path.join(ROOT, 'client/src/components/studio/ARLandGuidanceOverlay.jsx')],
          outfile: guidanceBundle
        }),
        esbuild.build({
          ...commonOpts,
          entryPoints: [path.join(ROOT, 'client/src/components/AdminPanel.jsx')],
          outfile: adminBundle
        })
      ]);

      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;

      React = (await import('react')).default;
      ({ createRoot } = await import('react-dom/client'));
      ({ act } = await import('react'));
      ({ default: VehicleArOverlay, VehicleArPassengerModal } = await import(
        pathToFileURL(vehicleBundle).href
      ));
      ({ default: ARLandGuidanceOverlay } = await import(pathToFileURL(guidanceBundle).href));
      ({ default: AdminPanel } = await import(pathToFileURL(adminBundle).href));
    });

    after(() => {
      clearAllSpeedGuardNotifications();
      if (dom) dom.window.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('VehicleArOverlay renders only bottom-right Map & Camera buttons and passenger safety modal confirms cleanly', async () => {
      const container = dom.window.document.getElementById('root');
      const root = createRoot(container);
      let mapClicks = 0;
      let camClicks = 0;
      let confirmed = 0;

      await act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(VehicleArOverlay, {
              nearbyCount: 4,
              onOpenMap: () => {
                mapClicks += 1;
              },
              onTakeScreenshot: () => {
                camClicks += 1;
              }
            }),
            React.createElement(VehicleArPassengerModal, {
              open: true,
              onConfirm: () => {
                confirmed += 1;
              },
              onCancel: () => {}
            })
          )
        );
      });

      const dock = container.querySelector('[data-testid="vehicle-ar-bottom-dock"]');
      assert.ok(dock);
      const buttons = dock.querySelectorAll('button');
      assert.equal(buttons.length, 2, 'Live Vehicle AR dock must contain strictly 2 buttons (Camera + Map)');

      const camBtn = container.querySelector('[data-testid="vehicle-ar-camera-btn"]');
      const mapBtn = container.querySelector('[data-testid="vehicle-ar-map-btn"]');
      const confirmBtn = dom.window.document.querySelector('[data-testid="vehicle-ar-confirm-passenger-btn"]');
      assert.ok(camBtn && mapBtn && confirmBtn);

      await act(async () => {
        camBtn.click();
        mapBtn.click();
        confirmBtn.click();
      });
      assert.equal(camClicks, 1);
      assert.equal(mapClicks, 1);
      assert.equal(confirmed, 1);

      await act(async () => {
        root.unmount();
      });
    });

    test('ARLandGuidanceOverlay displays HD Vehicle AR mode and 1-tap Lock 6-DoF ARCore prompt during interference', async () => {
      const container = dom.window.document.getElementById('root');
      const root = createRoot(container);
      let xrStarted = 0;

      const land = { parcelId: 'GLAND-V1', displayName: 'Chrome Dragon · Plaza', lat: 37.77, lng: -122.41 };
      const guidance = {
        inView: true,
        edge: 'top',
        distanceMeters: 210,
        sharpnessPct: 100,
        tier: 'ultra',
        tierLabel: 'HD'
      };

      await act(async () => {
        root.render(
          React.createElement(ARLandGuidanceOverlay, {
            land,
            guidance,
            vehicleArMode: true
          })
        );
      });
      assert.match(container.textContent || '', /HD · Live Vehicle AR/);
      assert.equal(container.querySelector('[data-testid="ar-interference-webxr-btn"]'), null);

      await act(async () => {
        root.render(
          React.createElement(ARLandGuidanceOverlay, {
            land,
            guidance: { ...guidance, distanceMeters: 18 },
            vehicleArMode: false,
            trackingInterference: { active: true, kind: 'compass', label: 'Compass interference' },
            showWebXrPrompt: true,
            onStartWebXr: () => {
              xrStarted += 1;
            },
            onDismissWebXrPrompt: () => {}
          })
        );
      });
      const xrBtn = container.querySelector('[data-testid="ar-interference-webxr-btn"]');
      assert.ok(xrBtn, 'Expected 1-tap Lock 6-DoF ARCore button');
      await act(async () => {
        xrBtn.click();
      });
      assert.equal(xrStarted, 1);

      await act(async () => {
        root.unmount();
      });
    });

    test('AdminPanel surfaces live tracking_drift_event breakdown and coarse hotspots', async () => {
      const container = dom.window.document.getElementById('root');
      const root = createRoot(container);
      const prevFetch = globalThis.fetch;
      const prevWinFetch = dom.window.fetch;
      const metricsPayload = {
        status: 'ok',
        relayerTodayOps: 3,
        counts: { pinFailures24h: 0, rateLimitTrips24h: 0, sculptures: 200, revisions: 220, landmarks: 12 },
        recentAlerts: [],
        clientTelemetry: {
          windowDays: 14,
          totalSessions: 25,
          totalEvents: 110,
          funnel: { calibrationLockPct: 84, calibrationLocked: 21, calibrationStarted: 25 },
          relocalization: { successPct: 78 },
          desktopFallbackSessions: 2,
          drift: {
            events: 9,
            affectedSessions: 4,
            byKind: { compass: 5, gps: 3, combined: 1, other: 0 },
            recoilRejectedTotal: 6,
            avgRawGpsAccuracyM: 21.4,
            byReason: [{ reason: 'gradual_magnetic_drift', count: 5 }],
            hotspots: [{ geohash6: '9q8yyk', events: 4, kinds: ['compass', 'gps'] }]
          }
        }
      };

      const makeResp = (obj) => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => obj,
        text: async () => JSON.stringify(obj)
      });
      const mockFetch = async (url) => {
        const s = String(url || '');
        if (s.includes('/api/admin/metrics')) return makeResp(metricsPayload);
        return makeResp({ sculptures: [] });
      };
      globalThis.fetch = mockFetch;
      dom.window.fetch = mockFetch;

      let jumpedTarget = null;
      try {
        await act(async () => {
          root.render(
            React.createElement(AdminPanel, {
              user: { id: 'admin-1', isAdmin: true, username: 'admin' },
              config: { chain: { network: { name: 'Robinhood Testnet', chainId: 46630 } } },
              onJumpToLocation: (lat, lng, label, meta) => {
                jumpedTarget = { lat, lng, label, meta };
              }
            })
          );
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 40));
        });

        const driftSection = container.querySelector('[data-testid="admin-drift-telemetry-section"]');
        assert.ok(driftSection, 'Expected AdminPanel drift telemetry section');
        const txt = driftSection.textContent || '';
        assert.match(txt, /9 events · 4 sessions/);
        assert.match(txt, /Compass: 5/);
        assert.match(txt, /GPS: 3/);
        assert.match(txt, /Recoil Blocked: 6/);
        assert.match(txt, /#9q8yyk \(4\)/);

        const hotspotBtn = container.querySelector('[data-testid="admin-drift-hotspot-9q8yyk"]');
        assert.ok(hotspotBtn, 'Expected clickable drift hotspot button for #9q8yyk');
        await act(async () => {
          hotspotBtn.click();
        });
        assert.ok(jumpedTarget, 'Clicking drift hotspot should invoke onJumpToLocation');
        assert.equal(jumpedTarget.label, 'Drift Hotspot #9q8yyk');
        assert.equal(jumpedTarget.meta?.geohash6, '9q8yyk');
        assert.ok(
          Math.abs(jumpedTarget.lat - 37.7749) < 0.01 &&
            Math.abs(jumpedTarget.lng - -122.4194) < 0.02,
          `Expected decoded San Francisco coordinates, got ${JSON.stringify(jumpedTarget)}`
        );
      } finally {
        globalThis.fetch = prevFetch;
        dom.window.fetch = prevWinFetch;
        await act(async () => {
          root.unmount();
        });
      }
    });

    test('createScreenWakeLockController acquires, re-acquires on visibility return, prevents in-flight leaks, and releases cleanly', async () => {
      // Unsupported browser degrades cleanly without throwing
      const unsupported = createScreenWakeLockController({ nav: {}, doc: null });
      assert.equal(unsupported.supported, false);
      assert.equal(await unsupported.acquire(), false);
      await unsupported.dispose();

      // Supported browser lifecycle with visibilitychange re-acquire
      let visibilityState = 'visible';
      const docListeners = new Map();
      const fakeDoc = {
        get visibilityState() {
          return visibilityState;
        },
        addEventListener(type, fn) {
          docListeners.set(type, fn);
        },
        removeEventListener(type, fn) {
          if (docListeners.get(type) === fn) docListeners.delete(type);
        }
      };

      const sentinels = [];
      let requestCalls = 0;
      const fakeNav = {
        wakeLock: {
          async request(kind) {
            assert.equal(kind, 'screen');
            requestCalls += 1;
            const releaseListeners = new Set();
            const s = {
              released: false,
              releaseCount: 0,
              addEventListener(ev, fn) {
                if (ev === 'release') releaseListeners.add(fn);
              },
              removeEventListener(ev, fn) {
                if (ev === 'release') releaseListeners.delete(fn);
              },
              async release() {
                if (this.released) return;
                this.released = true;
                this.releaseCount += 1;
                for (const fn of [...releaseListeners]) fn();
              }
            };
            sentinels.push(s);
            return s;
          }
        }
      };

      const states = [];
      const ctrl = createScreenWakeLockController({
        nav: fakeNav,
        doc: fakeDoc,
        onStateChange: (st) => states.push(st)
      });
      assert.equal(ctrl.supported, true);
      assert.equal(await ctrl.acquire(), true);
      assert.equal(requestCalls, 1);
      assert.equal(ctrl.getState().active, true);
      assert.equal(docListeners.has('visibilitychange'), true);

      // Simulate OS releasing wake lock when tab backgrounds, then returning to foreground
      visibilityState = 'hidden';
      await sentinels[0].release();
      assert.equal(ctrl.getState().active, false);
      visibilityState = 'visible';
      docListeners.get('visibilitychange')?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(requestCalls, 2);
      assert.equal(ctrl.getState().active, true);

      // Clean dispose releases active sentinel and unbinds visibilitychange
      await ctrl.dispose();
      assert.equal(sentinels[1].released, true);
      assert.equal(docListeners.has('visibilitychange'), false);
      assert.equal(ctrl.getState().active, false);
      assert.ok(states.some((s) => s.active === true));

      // In-flight race: calling release() before request('screen') resolves must release immediately
      let resolvePending;
      const raceSentinel = { released: false, async release() { this.released = true; } };
      const raceCtrl = createScreenWakeLockController({
        nav: {
          wakeLock: {
            request: () => new Promise((resolve) => { resolvePending = resolve; })
          }
        },
        doc: fakeDoc
      });
      const pendingPromise = raceCtrl.acquire();
      await raceCtrl.release();
      resolvePending(raceSentinel);
      assert.equal(await pendingPromise, false);
      assert.equal(raceSentinel.released, true, 'In-flight sentinel must be released immediately if released mid-request');
    });

    test('decodeCoarseGeohash6 round-trips valid coarse cells and rejects malformed inputs', () => {
      const encoded = encodeCoarseGeohash6(37.7749, -122.4194);
      assert.equal(encoded, '9q8yyk');
      const decoded = decodeCoarseGeohash6(encoded);
      assert.ok(decoded);
      assert.equal(decoded.geohash, '9q8yyk');
      assert.ok(decoded.bounds.minLat < decoded.lat && decoded.lat < decoded.bounds.maxLat);
      assert.ok(decoded.bounds.minLng < decoded.lng && decoded.lng < decoded.bounds.maxLng);
      assert.equal(encodeCoarseGeohash6(decoded.lat, decoded.lng), '9q8yyk');
      assert.equal(decodeCoarseGeohash6(''), null);
      assert.equal(decodeCoarseGeohash6('abc'), null);
      assert.equal(decodeCoarseGeohash6('9q8yy!'), null);
      assert.equal(decodeCoarseGeohash6(null), null);
    });

    test('Speed-guard notification store & full MobileStudio / ARViewportCanvas / NotificationCenter / MobileMapSheet / Admin / App wiring', () => {
      clearAllSpeedGuardNotifications();
      upsertSpeedGuardNotification({
        speedMps: 15,
        unitSystem: 'imperial',
        onEnterVehicleAr: () => {},
        onOpenNearbyMap: () => {}
      });
      upsertVehicleArExitedNotification({ stoppedMinutes: 10 });
      const active = getActiveSpeedGuardNotifications();
      assert.equal(active.length, 2);
      assert.ok(active.some((n) => n.id === VEHICLE_AR_EXIT_NOTIF_ID));

      const mobileSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
        'utf8'
      );
      const canvasSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
        'utf8'
      );
      const notifSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/NotificationCenter.jsx'),
        'utf8'
      );
      const mapSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/studio/MobileMapSheet.jsx'),
        'utf8'
      );
      const polSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/hooks/useProofOfLocation.js'),
        'utf8'
      );
      const desktopSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
        'utf8'
      );
      const adminPortalSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/admin/AdminPortalApp.jsx'),
        'utf8'
      );
      const appSrc = fs.readFileSync(path.join(ROOT, 'client/src/App.jsx'), 'utf8');
      const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

      assert.match(mobileSrc, /<VehicleArOverlay/);
      assert.match(mobileSrc, /<VehicleArPassengerModal/);
      assert.match(mobileSrc, /createScreenWakeLockController/);
      assert.match(mobileSrc, /wakeLockActive=\{vehicleWakeLockActive\}/);
      assert.match(mobileSrc, /orbScaleLockRef=\{ar\.orbScaleLockRef\}/);
      assert.match(mobileSrc, /evaluateVehicleArStopTimer/);
      assert.match(canvasSrc, /VEHICLE_AR_LOOKAHEAD_METERS/);
      assert.match(canvasSrc, /smoothOrbPullM/);
      assert.match(notifSrc, /notif-speed-guard-vehicle-ar-btn/);
      assert.match(mapSrc, /mobile-map-enter-vehicle-ar-btn/);
      assert.match(mapSrc, /mobile-map-exit-vehicle-ar-btn/);
      assert.match(mapSrc, /mobile-map-header-vehicle-ar-btn/);
      assert.match(polSrc, /encodeCoarseGeohash6\(/);
      assert.match(polSrc, /geohash_6: coarseGeohash6/);
      assert.match(desktopSrc, /Drift Hotspot #/);
      assert.match(adminPortalSrc, /admin-portal-drift-hotspot-/);
      assert.match(appSrc, /Promise\.all\(\[cfgPromise, mePromise\]\)/);
      assert.match(cssSrc, /\.vehicle-ar-bottom-dock\s*\{/);
      assert.match(cssSrc, /\.mobile-map-vehicle-ar-btn\s*\{/);
      assert.match(cssSrc, /\.admin-drift-hotspot-btn\s*\{/);
      assert.match(cssSrc, /\.ar-interference-webxr-btn\s*\{/);
    });
  });
});
