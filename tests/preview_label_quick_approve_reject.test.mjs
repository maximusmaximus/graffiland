import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { computeSideArtworkCallouts } from '../client/src/utils/map3dLabelOverlay.js';
import {
  PENDING_REQUEST_SLOW_MS,
  notifyPendingRequestResolved,
  startSlowPendingTimer,
  subscribePendingRequestResolved
} from '../client/src/utils/pendingRequestSync.js';

const ROOT = process.cwd();

describe('Floating PREVIEW label quick approve/reject, fast rejection with delayed pending loader, and notification clearing', () => {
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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-preview-quick-actions-'));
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

  function makeParcel() {
    return {
      parcelId: 'GLAND-TEST01',
      customName: 'Times Square Alpha',
      ownerUserId: 'user-owner',
      volume: {
        centerLat: 40.758,
        centerLng: -73.9855,
        widthMeters: 24,
        depthMeters: 24,
        heightMeters: 40,
        bearingDeg: 0,
        corners: [
          [-73.9856, 40.7581],
          [-73.9854, 40.7581],
          [-73.9854, 40.7579],
          [-73.9856, 40.7579]
        ]
      }
    };
  }

  function makePendingSculpture(id = 'req-peptide-1', title = 'Peptide Ad Sign') {
    return {
      id: `pending-preview:${id}`,
      title,
      parcelId: 'GLAND-TEST01',
      isPendingPreview: true,
      pendingRequestId: id,
      pendingRequest: {
        id,
        parcelId: 'GLAND-TEST01',
        action: 'place_sculpture',
        summaryTitle: title,
        status: 'pending'
      },
      lat: 40.758,
      lng: -73.9855,
      altitudeMeters: 0,
      modelType: 'custom-3d'
    };
  }

  function makePublishedSculpture() {
    return {
      id: 'sc-live-1',
      title: 'Live Obelisk',
      parcelId: 'GLAND-TEST01',
      isPendingPreview: false,
      lat: 40.758,
      lng: -73.9855,
      altitudeMeters: 0,
      modelType: 'custom-3d'
    };
  }

  test('1) pendingRequestSync broadcasts, subscribes, and startSlowPendingTimer fires only when slow', async () => {
    const events = [];
    const unsub = subscribePendingRequestResolved((ev) => events.push(ev));
    assert.equal(notifyPendingRequestResolved({ requestId: '' }), false);
    assert.equal(
      notifyPendingRequestResolved({
        requestId: 'req-sync-1',
        outcome: 'rejected',
        parcelId: 'GLAND-TEST01'
      }),
      true
    );
    unsub();
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      requestId: 'req-sync-1',
      outcome: 'rejected',
      parcelId: 'GLAND-TEST01',
      sculptureId: '',
      notificationId: '',
      result: null
    });

    // Fast cancel should never invoke onSlow
    let fastFired = false;
    const cancelFast = startSlowPendingTimer(() => {
      fastFired = true;
    }, 30);
    cancelFast();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fastFired, false);

    // Slow request should invoke onSlow once
    let slowCount = 0;
    const cancelSlow = startSlowPendingTimer(() => {
      slowCount += 1;
    }, 20);
    await new Promise((r) => setTimeout(r, 45));
    cancelSlow();
    assert.equal(slowCount, 1);
    assert.ok(PENDING_REQUEST_SLOW_MS >= 150 && PENDING_REQUEST_SLOW_MS <= 400);
  });

  test('2) computeSideArtworkCallouts budgets extra width when hasPendingQuickActions is enabled', () => {
    const sc = makePendingSculpture();
    const vol = makeParcel().volume;
    const base = {
      sculptures: [sc],
      volume: vol,
      viewportWidth: 640,
      viewportHeight: 360,
      projectScreenPt: () => ({ x: 320, y: 180 })
    };
    const [withoutQuick] = computeSideArtworkCallouts({ ...base, hasPendingQuickActions: false });
    const [withQuick] = computeSideArtworkCallouts({ ...base, hasPendingQuickActions: true });
    assert.ok(
      withQuick.width > withoutQuick.width,
      `Expected quick-action callout width (${withQuick.width}) > single-button width (${withoutQuick.width})`
    );
  });

  test('3) LandIsometricPreview renders ✅ approve & ❌ reject buttons only on pending previews and preserves label text', async () => {
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );
    const approved = [];
    const rejected = [];
    const opened = [];

    RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: makeParcel(),
        sculptures: [makePublishedSculpture()],
        pendingSculptures: [makePendingSculpture('req-1', 'Peptide Ad Sign')],
        onReviewPendingPreview: (sc) => opened.push(sc.id),
        onApprovePendingPreview: (sc) => approved.push(sc.pendingRequestId),
        onRejectPendingPreview: (sc) => rejected.push(sc.pendingRequestId)
      })
    );

    const previewLabel = RTL.screen.getByTestId('plot-preview-label');
    assert.match(previewLabel.textContent || '', /Peptide Ad Sign/);
    assert.ok(!RTL.screen.queryByTestId('plot-preview-approve-btn'), 'must not reuse detail panel testid');
    assert.ok(!RTL.screen.queryByTestId('plot-preview-reject-btn'), 'must not reuse detail panel testid');

    const approveBtns = RTL.screen.getAllByTestId('plot-preview-label-approve-btn');
    const rejectBtns = RTL.screen.getAllByTestId('plot-preview-label-reject-btn');
    assert.equal(approveBtns.length, 1, 'only pending preview gets ✅ button (not published artwork)');
    assert.equal(rejectBtns.length, 1, 'only pending preview gets ❌ button (not published artwork)');

    const approveImg = approveBtns[0].querySelector('img');
    const rejectImg = rejectBtns[0].querySelector('img');
    assert.ok(approveImg?.getAttribute('src')?.includes('2705.svg'), 'approve icon uses ✅ XeroIcon SVG');
    assert.ok(rejectImg?.getAttribute('src')?.includes('274c.svg'), 'reject icon uses ❌ XeroIcon SVG');

    RTL.fireEvent.click(approveBtns[0]);
    RTL.fireEvent.click(rejectBtns[0]);
    assert.deepEqual(approved, ['req-1']);
    assert.deepEqual(rejected, ['req-1']);
    assert.equal(opened.length, 0, 'clicking ✅/❌ must stop propagation and not open preview modal');
  });

  test('4) PreviewCalloutActions fast reject skips loader, slow reject shows SprayCanPendingLoader, approve shows loader immediately', async () => {
    const { default: PreviewCalloutActions } = await loadJsxModule(
      'client/src/components/PreviewCalloutActions.jsx'
    );
    const sc = makePendingSculpture('req-speed', 'Neon Sign');

    // Fast reject (in-flight, not yet slow): button disabled, NO pending loader yet
    const view = RTL.render(
      React.createElement(PreviewCalloutActions, {
        sculpture: sc,
        title: sc.title,
        requestId: 'req-speed',
        onApprove: () => {},
        onReject: () => {},
        busyRequestId: 'req-speed',
        busyAction: 'reject',
        slowRequestId: ''
      })
    );
    assert.equal(RTL.screen.getByTestId('plot-preview-label-reject-btn').disabled, true);
    assert.equal(RTL.screen.getByTestId('plot-preview-label-approve-btn').disabled, true);
    assert.equal(RTL.screen.queryByTestId('preview-label-pending-loader'), null);

    // Slow reject (>= 220ms): shows SprayCanPendingLoader + data-pending-slow="1"
    view.rerender(
      React.createElement(PreviewCalloutActions, {
        sculpture: sc,
        title: sc.title,
        requestId: 'req-speed',
        onApprove: () => {},
        onReject: () => {},
        busyRequestId: 'req-speed',
        busyAction: 'reject',
        slowRequestId: 'req-speed'
      })
    );
    assert.equal(
      RTL.screen.getByTestId('plot-preview-label-reject-btn').getAttribute('data-pending-slow'),
      '1'
    );
    assert.ok(RTL.screen.getByTestId('preview-label-pending-loader'));

    // Approve: shows SprayCanPendingLoader immediately while signing
    view.rerender(
      React.createElement(PreviewCalloutActions, {
        sculpture: sc,
        title: sc.title,
        requestId: 'req-speed',
        onApprove: () => {},
        onReject: () => {},
        busyRequestId: 'req-speed',
        busyAction: 'approve',
        slowRequestId: ''
      })
    );
    assert.ok(
      RTL.screen
        .getByTestId('plot-preview-label-approve-btn')
        .querySelector('[data-testid="preview-label-pending-loader"]')
    );
  });

  test('5) LandManagementModal handles fast reject removal, slow reject loader, and keeps item visible on API failure', async () => {
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );

    // Build a minimal controlled harness mirroring PlotVisitView/LandManagementModal reject lifecycle
    function Harness({ rejectImpl, slowDelayMs = 25 }) {
      const [items, setItems] = React.useState([makePendingSculpture('req-h1', 'Peptide Ad Sign')]);
      const [busyId, setBusyId] = React.useState('');
      const [busyType, setBusyType] = React.useState('');
      const [slowId, setSlowId] = React.useState('');
      const [errText, setErrText] = React.useState('');

      const handleReject = async (sc) => {
        const reqId = sc.pendingRequestId;
        setBusyId(reqId);
        setBusyType('reject');
        setSlowId('');
        const cancelSlow = startSlowPendingTimer(() => setSlowId(reqId), slowDelayMs);
        try {
          await rejectImpl(reqId);
          setItems((prev) => prev.filter((it) => it.pendingRequestId !== reqId));
          notifyPendingRequestResolved({ requestId: reqId, outcome: 'rejected', parcelId: 'GLAND-TEST01' });
        } catch (err) {
          setErrText(err.message);
        } finally {
          cancelSlow();
          setBusyId('');
          setBusyType('');
          setSlowId('');
        }
      };

      return React.createElement(
        'div',
        null,
        errText ? React.createElement('div', { 'data-testid': 'reject-err' }, errText) : null,
        React.createElement(LandIsometricPreview, {
          parcel: makeParcel(),
          sculptures: [],
          pendingSculptures: items,
          onRejectPendingPreview: handleReject,
          pendingActionBusyId: busyId,
          pendingActionBusyType: busyType,
          pendingActionSlowId: slowId
        })
      );
    }

    // Slow reject shows loader after threshold, then removes label immediately on resolve
    let resolveReject;
    const events = [];
    const unsub = subscribePendingRequestResolved((ev) => events.push(ev));
    const view = RTL.render(
      React.createElement(Harness, {
        slowDelayMs: 25,
        rejectImpl: () =>
          new Promise((res) => {
            resolveReject = res;
          })
      })
    );
    RTL.fireEvent.click(RTL.screen.getByTestId('plot-preview-label-reject-btn'));
    assert.equal(RTL.screen.queryByTestId('preview-label-pending-loader'), null, 'no loader before slow threshold');
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('preview-label-pending-loader'), 'pending loader appears when slow');
    });
    const callout = RTL.screen
      .getByTestId('plot-preview-label')
      .closest('.plot-iso-artwork-callout');
    assert.equal(callout?.getAttribute('data-pending-slow'), '1');
    assert.equal(callout?.getAttribute('data-pending-busy'), 'reject');

    await RTL.act(async () => {
      resolveReject({ ok: true });
    });
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('plot-preview-label'), null, 'preview removed immediately on resolve');
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].requestId, 'req-h1');
    unsub();

    // Reject error keeps preview visible so user can retry
    view.unmount();
    RTL.render(
      React.createElement(Harness, {
        rejectImpl: () => Promise.reject(new Error('Network timeout'))
      })
    );
    RTL.fireEvent.click(RTL.screen.getByTestId('plot-preview-label-reject-btn'));
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.getByTestId('reject-err').textContent, 'Network timeout');
    });
    assert.ok(RTL.screen.getByTestId('plot-preview-label'), 'item stays visible on API failure');
    assert.equal(RTL.screen.getByTestId('plot-preview-label-reject-btn').disabled, false);
  });

  test('6) NotificationCenter immediately clears matching notification & decrements unread badge on notifyPendingRequestResolved', async () => {
    const markedReadPayloads = [];
    let sigNotifRead = false;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/notifications/read')) {
        const body = JSON.parse(opts.body || '{}');
        markedReadPayloads.push(body);
        if (Array.isArray(body.ids) && body.ids.includes('notif-sig-1')) {
          sigNotifRead = true;
        }
        return new Response(JSON.stringify({ ok: true, unreadCount: sigNotifRead ? 1 : 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        const rows = [
          ...(sigNotifRead
            ? []
            : [
                {
                  id: 'notif-sig-1',
                  type: 'signature_request',
                  title: '✍️ Approval needed: Peptide Ad Sign',
                  body: 'Waiting for your review.',
                  dedupeKey: 'sigreq:req-clear-1',
                  read: false,
                  createdAt: new Date().toISOString(),
                  meta: { requestId: 'req-clear-1', parcelId: 'GLAND-TEST01' }
                }
              ]),
          {
            id: 'notif-other-2',
            type: 'land_chat',
            title: '💬 New message',
            body: 'Hello there',
            read: false,
            createdAt: new Date().toISOString(),
            meta: { parcelId: 'GLAND-TEST02' }
          }
        ];
        return new Response(
          JSON.stringify({
            ok: true,
            unreadCount: rows.length,
            notifications: rows
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/signature-requests')) {
        return new Response(
          JSON.stringify({
            ok: true,
            requests: sigNotifRead
              ? []
              : [
                  {
                    id: 'req-clear-1',
                    status: 'pending',
                    action: 'place_sculpture',
                    summaryTitle: 'Peptide Ad Sign',
                    parcelId: 'GLAND-TEST01'
                  }
                ]
          }),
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

    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'user-owner', username: 'maximus' },
          pendingSignatures: [
            {
              id: 'req-clear-1',
              status: 'pending',
              action: 'place_sculpture',
              summaryTitle: 'Peptide Ad Sign',
              parcelId: 'GLAND-TEST01'
            }
          ]
        },
        React.createElement(GlobalNotificationBell, { compact: false })
      )
    );

    await RTL.waitFor(
      () => {
        const badge = RTL.screen.getByTestId('notif-unread-badge');
        assert.equal(badge.textContent?.trim(), '2');
      },
      { timeout: 4000 }
    );

    // Simulate clicking ❌ Reject on a floating PREVIEW label elsewhere on screen
    await RTL.act(async () => {
      notifyPendingRequestResolved({
        requestId: 'req-clear-1',
        outcome: 'rejected',
        parcelId: 'GLAND-TEST01'
      });
    });

    await RTL.waitFor(
      () => {
        const badge = RTL.screen.getByTestId('notif-unread-badge');
        assert.equal(badge.textContent?.trim(), '1', 'bell badge decrements immediately');
      },
      { timeout: 4000 }
    );

    await RTL.waitFor(
      () => {
        assert.ok(
          markedReadPayloads.some((p) => Array.isArray(p.ids) && p.ids.includes('notif-sig-1')),
          'marks the matched persisted approval notification read in D1'
        );
      },
      { timeout: 4000 }
    );

    // Repeating the same event is idempotent and must NOT decrement badge to 0
    await RTL.act(async () => {
      notifyPendingRequestResolved({
        requestId: 'req-clear-1',
        outcome: 'rejected',
        parcelId: 'GLAND-TEST01'
      });
    });
    assert.equal(RTL.screen.getByTestId('notif-unread-badge').textContent?.trim(), '1');
  });

  test('7) MapView3D, MobileIsometricMap, PlotVisitView, and LandManagementModal wire preview quick actions cleanly', () => {
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    assert.match(map3dSrc, /map3d-preview-approve-btn/);
    assert.match(map3dSrc, /map3d-preview-reject-btn/);
    assert.match(map3dSrc, /preview-label-pending-loader/);
    assert.match(map3dSrc, /canQuickApprovePending/);
    assert.match(map3dSrc, /approveBtn\.addEventListener\('pointerdown', \(ev\) => ev\.stopPropagation\(\)\)/);
    assert.match(map3dSrc, /rejectBtn\.addEventListener\('pointerdown', \(ev\) => ev\.stopPropagation\(\)\)/);

    const mobileIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.match(mobileIsoSrc, /PreviewCalloutActions/);
    assert.match(mobileIsoSrc, /hasPendingQuickActions/);

    const plotVisitSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    assert.match(plotVisitSrc, /PreviewCalloutActions/);
    assert.match(plotVisitSrc, /notifyPendingRequestResolved/);
    assert.match(plotVisitSrc, /startSlowPendingTimer/);
    assert.match(plotVisitSrc, /subscribePendingRequestResolved/);

    const landMgmtSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandManagementModal.jsx'),
      'utf8'
    );
    assert.match(landMgmtSrc, /handleApprovePendingFromLabel/);
    assert.match(landMgmtSrc, /handleRejectPendingFromLabel/);
    assert.match(landMgmtSrc, /notifyPendingRequestResolved/);
    assert.match(landMgmtSrc, /startSlowPendingTimer/);

    const usePairingSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/usePairing.js'),
      'utf8'
    );
    assert.match(usePairingSrc, /refreshPendingSignatures\(\{ includeHistory: true \}\)\.catch/);
    assert.match(usePairingSrc, /pendingSigSlowId/);
  });
});
