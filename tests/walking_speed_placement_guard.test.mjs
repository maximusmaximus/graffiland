import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import React from 'react';
import {
  buildWalkingSpeedBlockMessage,
  clearAllSpeedGuardNotifications,
  createWalkingSpeedTracker,
  dismissSpeedGuardNotification,
  evaluateStaleWalkingSpeed,
  formatSpeedLabel,
  getActiveSpeedGuardNotifications,
  MAX_WALKING_SPEED_MPS,
  SPEED_STALE_MS,
  stepWalkingSpeedTracker,
  subscribeSpeedGuardNotifications,
  upsertSpeedGuardNotification,
  WALKING_SPEED_NOTIF_ID
} from '../client/src/utils/walkingSpeedGuard.js';
import { evaluateMobileModelPlacementGate } from '../client/src/utils/modelPlacementGate.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Walking-Speed Art Placement Guard & Nearby Map Redirect', () => {
  test('1. stepWalkingSpeedTracker blocks faster-than-walking speed, filters GPS jitter, and recovers with hysteresis', () => {
    const tracker = createWalkingSpeedTracker();
    const t0 = 1_700_000_000_000;

    // Standing still and brisk walking remain allowed
    let snap = stepWalkingSpeedTracker(tracker, { lat: 39.7285, lng: -121.8375, accuracy: 8, rawSpeed: 0 }, t0);
    assert.equal(snap.isTooFast, false);
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72851, lng: -121.8375, accuracy: 8, rawSpeed: 1.4 }, t0 + 1000);
    assert.equal(snap.isTooFast, false);
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72853, lng: -121.8375, accuracy: 8, rawSpeed: 2.2 }, t0 + 2000);
    assert.equal(snap.isTooFast, false);

    // Coarse GPS fix is ignored even if speed is high
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.7289, lng: -121.8375, accuracy: 85, rawSpeed: 12.0 }, t0 + 3000);
    assert.equal(snap.isTooFast, false);

    // Moderate jogging speed (> 2.5 m/s, < 4.5 m/s) requires 2 consecutive fixes to confirm
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72856, lng: -121.8375, accuracy: 8, rawSpeed: 3.1 }, t0 + 4000);
    assert.equal(snap.isTooFast, false);
    assert.equal(snap.justExceeded, false);
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72859, lng: -121.8375, accuracy: 8, rawSpeed: 3.3 }, t0 + 5000);
    assert.equal(snap.isTooFast, true);
    assert.equal(snap.justExceeded, true);
    assert.equal(snap.speedSource, 'gps');

    // Hysteresis deadband (between 1.9 and 2.5 m/s) keeps the lock engaged without flapping
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72861, lng: -121.8375, accuracy: 8, rawSpeed: 2.1 }, t0 + 6000);
    assert.equal(snap.isTooFast, true);
    assert.equal(snap.justExceeded, false);
    assert.equal(snap.justCleared, false);

    // Slowing back to walking speed clears after 2 consecutive slow readings
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.72862, lng: -121.8375, accuracy: 8, rawSpeed: 1.3 }, t0 + 7000);
    assert.equal(snap.isTooFast, true);
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.728625, lng: -121.8375, accuracy: 8, rawSpeed: 1.0 }, t0 + 8000);
    assert.equal(snap.isTooFast, false);
    assert.equal(snap.justCleared, true);

    // Motorized Doppler speed (>= 4.5 m/s) with good accuracy blocks immediately on first fix
    snap = stepWalkingSpeedTracker(tracker, { lat: 39.7288, lng: -121.8375, accuracy: 10, rawSpeed: 8.5 }, t0 + 10000);
    assert.equal(snap.isTooFast, true);
    assert.equal(snap.justExceeded, true);

    // Auto-releases if GPS stops updating for SPEED_STALE_MS
    snap = evaluateStaleWalkingSpeed(tracker, t0 + 10000 + SPEED_STALE_MS - 500);
    assert.equal(snap.isTooFast, true);
    snap = evaluateStaleWalkingSpeed(tracker, t0 + 10000 + SPEED_STALE_MS + 100);
    assert.equal(snap.isTooFast, false);
    assert.equal(snap.justCleared, true);

    // Displacement-only fallback (when rawSpeed is null) rejects small multipath jitter and catches real speed
    const dispTracker = createWalkingSpeedTracker();
    stepWalkingSpeedTracker(dispTracker, { lat: 39.7285, lng: -121.8375, accuracy: 6, rawSpeed: null }, t0);
    // ~3.3m jitter in 1s is below 8m floor -> treated as 0 m/s
    snap = stepWalkingSpeedTracker(dispTracker, { lat: 39.72853, lng: -121.8375, accuracy: 6, rawSpeed: null }, t0 + 1000);
    assert.equal(snap.isTooFast, false);
    // Two ~20m leaps spaced 2s apart (~10 m/s each) lock placement
    snap = stepWalkingSpeedTracker(dispTracker, { lat: 39.72871, lng: -121.8375, accuracy: 6, rawSpeed: null }, t0 + 3000);
    assert.equal(snap.isTooFast, false);
    snap = stepWalkingSpeedTracker(dispTracker, { lat: 39.72889, lng: -121.8375, accuracy: 6, rawSpeed: null }, t0 + 5000);
    assert.equal(snap.isTooFast, true);
    assert.equal(snap.speedSource, 'displacement');

    // Extreme implausible teleport spike (> 120 m/s) is ignored
    const spikeTracker = createWalkingSpeedTracker();
    stepWalkingSpeedTracker(spikeTracker, { lat: 39.7285, lng: -121.8375, accuracy: 5, rawSpeed: null }, t0);
    snap = stepWalkingSpeedTracker(spikeTracker, { lat: 39.735, lng: -121.8375, accuracy: 5, rawSpeed: null }, t0 + 1000);
    assert.equal(snap.isTooFast, false);

    // Formatting respects imperial & metric unit systems
    assert.equal(MAX_WALKING_SPEED_MPS, 2.5);
    assert.equal(formatSpeedLabel(2.5, 'imperial'), '5.6 mph');
    assert.equal(formatSpeedLabel(2.5, 'metric'), '9 km/h');
    assert.equal(formatSpeedLabel(8.94, 'imperial'), '20 mph');
    assert.match(buildWalkingSpeedBlockMessage({ speedMps: 6.7, unitSystem: 'imperial', redirected: true }), /Nearby Map/);
  });

  test('2. evaluateMobileModelPlacementGate rejects placement with moving_too_fast and open_nearby_map', () => {
    const blocked = evaluateMobileModelPlacementGate({
      cameraReady: true,
      webxrActive: true,
      location: { lat: 39.7285, lng: -121.8375, accuracy: 5 },
      calibrationReady: true,
      sceneScan: { optimal: true, scannedCount: 12, targetCount: 12 },
      movingTooFast: true,
      movingSpeedMps: 7.2,
      unitSystem: 'imperial'
    });
    assert.equal(blocked.canPlace, false);
    assert.equal(blocked.code, 'moving_too_fast');
    assert.equal(blocked.actionType, 'open_nearby_map');
    assert.match(blocked.message, /faster than walking speed/i);
    assert.match(blocked.message, /16 mph/);

    const allowed = evaluateMobileModelPlacementGate({
      cameraReady: true,
      webxrActive: true,
      location: { lat: 39.7285, lng: -121.8375, accuracy: 5 },
      calibrationReady: true,
      sceneScan: { optimal: true, scannedCount: 12, targetCount: 12 },
      movingTooFast: false,
      movingSpeedMps: 1.1,
      unitSystem: 'imperial'
    });
    assert.equal(allowed.canPlace, true);
  });

  test('3. speed-guard notification store upserts idempotently, notifies listeners, and dismisses cleanly', () => {
    clearAllSpeedGuardNotifications();
    let changes = 0;
    const unsub = subscribeSpeedGuardNotifications(() => {
      changes += 1;
    });
    try {
      const first = upsertSpeedGuardNotification({ speedMps: 6.0, unitSystem: 'metric' });
      assert.equal(first.id, WALKING_SPEED_NOTIF_ID);
      assert.equal(first.actionType, 'walking_speed_guard');
      assert.equal(getActiveSpeedGuardNotifications().length, 1);
      assert.match(first.title, /22 km\/h/);

      // Second upsert replaces the same singleton alert instead of duplicating rows
      upsertSpeedGuardNotification({ speedMps: 8.0, unitSystem: 'metric' });
      assert.equal(getActiveSpeedGuardNotifications().length, 1);
      assert.match(getActiveSpeedGuardNotifications()[0].title, /29 km\/h/);
      assert.equal(changes, 2);

      assert.equal(dismissSpeedGuardNotification(), true);
      assert.equal(getActiveSpeedGuardNotifications().length, 0);
      assert.equal(changes, 3);
    } finally {
      unsub();
      clearAllSpeedGuardNotifications();
    }
  });

  test('4. NotificationCenter renders speed-guard alert with Nearby Map action even when signed out', async () => {
    clearAllSpeedGuardNotifications();
    const outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-speed-notif-'));
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    const savedGlobals = {};
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'Element',
      'Node',
      'Event',
      'MouseEvent',
      'CustomEvent',
      'localStorage',
      'sessionStorage',
      'navigator',
      'IS_REACT_ACT_ENVIRONMENT'
    ];
    for (const k of keys) {
      savedGlobals[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    }
    const setGlobal = (k, v) => {
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    };
    setGlobal('window', dom.window);
    setGlobal('document', dom.window.document);
    setGlobal('HTMLElement', dom.window.HTMLElement);
    setGlobal('Element', dom.window.Element);
    setGlobal('Node', dom.window.Node);
    setGlobal('Event', dom.window.Event);
    setGlobal('MouseEvent', dom.window.MouseEvent);
    setGlobal('CustomEvent', dom.window.CustomEvent);
    setGlobal('localStorage', dom.window.localStorage);
    setGlobal('sessionStorage', dom.window.sessionStorage);
    setGlobal('navigator', dom.window.navigator);
    setGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    let cleanup = () => {};
    try {
      const RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
      const absOut = path.join(outTmpDir, 'NotificationCenter.mjs');
      await build({
        entryPoints: [path.join(ROOT, 'client', 'src', 'components', 'NotificationCenter.jsx')],
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react/jsx-runtime', 'three'],
        outfile: absOut
      });
      const mod = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
      const NotificationCenter = mod.default;

      let mapOpens = 0;
      upsertSpeedGuardNotification({
        speedMps: 7.6,
        unitSystem: 'imperial',
        redirected: true,
        onOpenNearbyMap: () => {
          mapOpens += 1;
        }
      });

      const view = RTL.render(
        React.createElement(NotificationCenter, {
          user: null,
          variant: 'mobile'
        })
      );

      const bell = await RTL.waitFor(() => view.getByRole('button', { name: /notifications/i }));
      assert.match(bell.textContent || '', /1/);

      RTL.fireEvent.click(bell);
      const card = await RTL.waitFor(() => view.getByTestId('notif-speed-guard-item'));
      assert.match(card.textContent || '', /Slow down to place art/i);
      assert.match(card.textContent || '', /17 mph/);

      const mapBtn = view.getByTestId('notif-speed-guard-map-btn');
      RTL.fireEvent.click(mapBtn);
      assert.equal(mapOpens, 1);
    } finally {
      cleanup();
      clearAllSpeedGuardNotifications();
      for (const k of keys) {
        if (savedGlobals[k]) {
          Object.defineProperty(globalThis, k, savedGlobals[k]);
        } else {
          delete globalThis[k];
        }
      }
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('5. Mobile placement, brush, map fallback, and GPS hooks wire walking-speed guard end-to-end', () => {
    const polSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'hooks', 'useProofOfLocation.js'), 'utf8');
    const arSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'hooks', 'useARPreview.js'), 'utf8');
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'studio', 'MobileMapSheet.jsx'), 'utf8');
    const brushSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'hooks', 'useVoxelBrush.js'), 'utf8');
    const studioSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'MobileStudio.jsx'), 'utf8');

    assert.match(polSrc, /rawSpeed:\s*pos\.coords\.speed/);
    assert.match(arSrc, /fallbackReason === 'moving_too_fast'/);
    assert.match(mapSrc, /fallbackReason === 'moving_too_fast'/);
    assert.match(mapSrc, /data-testid="mobile-map-speed-back-btn"/);
    assert.match(brushSrc, /if \(movingTooFastRef\.current\)/);
    assert.match(brushSrc, /onMovingTooFastBlockedRef\.current\?\.\(\)/);
    assert.match(studioSrc, /stepWalkingSpeedTracker/);
    assert.match(studioSrc, /upsertSpeedGuardNotification/);
    assert.match(studioSrc, /fallbackReason:\s*'moving_too_fast'/);
    assert.match(studioSrc, /if \(item\.actionType === 'walking_speed_guard'\)/);
  });
});
