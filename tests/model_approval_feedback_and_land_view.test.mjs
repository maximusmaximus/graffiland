import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Model Approval Feedback, Land View Navigation & Null-Island Guard', () => {
  test('parseGeoNumber / isRealGeoCoord reject null, empty strings, and (0, 0) Null Island sentinel', async () => {
    const {
      cleanApprovedModelTitle,
      extractApprovalLandOutcome,
      isRealGeoCoord,
      mergeApprovedSculptureIntoList,
      parseGeoNumber
    } = await import('../client/src/utils/approvalNavigation.js');

    assert.equal(parseGeoNumber(null), null);
    assert.equal(parseGeoNumber(undefined), null);
    assert.equal(parseGeoNumber(''), null);
    assert.equal(parseGeoNumber(false), null);
    assert.equal(parseGeoNumber(37.7955), 37.7955);

    assert.equal(isRealGeoCoord(0, 0), false);
    assert.equal(isRealGeoCoord('0', '0'), false);
    assert.equal(isRealGeoCoord(null, null), false);
    assert.equal(isRealGeoCoord('', ''), false);
    assert.equal(isRealGeoCoord(95, -122), false);
    assert.equal(isRealGeoCoord(37.7955, -122.3937), true);

    assert.equal(cleanApprovedModelTitle('Place "Golden Phoenix"'), 'Golden Phoenix');
    assert.equal(
      cleanApprovedModelTitle('✍️ Approval needed: Place "Sky Lantern"'),
      'Sky Lantern'
    );

    const outcome = extractApprovalLandOutcome({
      signRes: {
        ok: true,
        autoFittedScale: 0.75,
        request: {
          id: 'sigreq-42',
          parcelId: 'GLAND-FERRY1',
          landDisplayName: 'Ferry Building Plaza',
          summaryTitle: 'Place "Golden Phoenix"'
        },
        result: {
          sculpture: {
            id: 'sc-phoenix-1',
            parcelId: 'GLAND-FERRY1',
            title: 'Golden Phoenix'
          }
        }
      },
      parcels: [
        {
          parcelId: 'GLAND-FERRY1',
          customName: 'Ferry Building Plaza',
          centerLat: 37.7955,
          centerLng: -122.3937
        }
      ]
    });

    assert.equal(outcome.parcelId, 'GLAND-FERRY1');
    assert.equal(outcome.landTitle, 'Ferry Building Plaza');
    assert.equal(outcome.modelTitle, 'Golden Phoenix');
    assert.equal(outcome.sculptureId, 'sc-phoenix-1');
    assert.equal(outcome.parcel.centerLat, 37.7955);
    assert.equal(outcome.toastTitle, 'Model Approved & Live');
    assert.match(outcome.toastMessage, /Golden Phoenix/);
    assert.match(outcome.toastMessage, /auto-fitted to 0\.75×/);
    assert.match(outcome.toastMessage, /Ferry Building Plaza/);
    assert.ok(outcome.notice);
    assert.equal(outcome.notice.parcelId, 'GLAND-FERRY1');

    const mergedOnce = mergeApprovedSculptureIntoList(
      [{ id: 'sc-old', title: 'Old' }],
      { id: 'sc-phoenix-1', title: 'Golden Phoenix' }
    );
    assert.equal(mergedOnce.length, 2);
    assert.equal(mergedOnce[0].id, 'sc-phoenix-1');

    const mergedUpdated = mergeApprovedSculptureIntoList(mergedOnce, {
      id: 'sc-phoenix-1',
      title: 'Golden Phoenix v2'
    });
    assert.equal(mergedUpdated.length, 2);
    assert.equal(mergedUpdated[0].title, 'Golden Phoenix v2');
  });

  test('buildPendingPreviewSculpture never treats null/empty payload coords as valid (0, 0) coordinates', async () => {
    const { buildPendingPreviewSculpture } = await import(
      '../client/src/utils/pendingApprovalPreview.js'
    );

    const reqWithNullCoords = {
      id: 'sigreq-null-coords',
      status: 'pending',
      action: 'create_sculpture',
      parcelId: 'GLAND-REAL123',
      landDisplayName: 'Embarcadero Plaza',
      summaryTitle: 'Place "Neon Duck"',
      payload: {
        title: 'Neon Duck',
        hasAttachedModel: true,
        lat: null,
        lng: ''
      }
    };

    // Without matching parcel and without fallback, null/empty coords must NOT coerce to (0, 0)
    assert.equal(buildPendingPreviewSculpture(reqWithNullCoords, { parcels: [] }), null);

    // With allowFallbackCoords=true, preview builds but marks coordsFallback=true so map never flies to (0, 0)
    const fallbackPreview = buildPendingPreviewSculpture(reqWithNullCoords, {
      parcels: [],
      allowFallbackCoords: true
    });
    assert.ok(fallbackPreview);
    assert.equal(fallbackPreview.hasValidCoords, false);
    assert.equal(fallbackPreview.coordsFallback, true);

    // When matching parcel exists, real coordinates are resolved and coordsFallback is false
    const realPreview = buildPendingPreviewSculpture(reqWithNullCoords, {
      parcels: [
        {
          parcelId: 'GLAND-REAL123',
          customName: 'Embarcadero Plaza',
          centerLat: 37.7955,
          centerLng: -122.3937
        }
      ],
      allowFallbackCoords: true
    });
    assert.ok(realPreview);
    assert.equal(realPreview.hasValidCoords, true);
    assert.equal(realPreview.coordsFallback, false);
    assert.equal(realPreview.lat, 37.7955);
    assert.equal(realPreview.lng, -122.3937);
  });

  test('DesktopHub, MobileStudio, MapView3D, and SculptureModal wire post-approval land view & Null-Island guards', () => {
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    const map3dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView3D.jsx'),
      'utf8'
    );
    const sculptureModalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );

    // DesktopHub: guards against coordsFallback / Null Island, opens approved land view from both preview & notifications
    assert.match(desktopSrc, /!sc\.coordsFallback && isRealGeoCoord\(sc\.lat, sc\.lng\)/);
    assert.match(desktopSrc, /openLandShowcase\(outcome\.parcel,\s*\{\s*approvalNotice:/);
    assert.match(desktopSrc, /approvalNotice=\{visitedParcel\.approvalNotice \|\| null\}/);
    assert.match(desktopSrc, /sprayland:close-notifications/);
    assert.match(desktopSrc, /parcels:\s*allKnownParcels/);

    // MobileStudio: opens approved land view from preview modal & notifications, passes approvalNotice
    assert.match(mobileSrc, /navigateToLandById\(outcome\.parcelId,\s*\{[\s\S]*?approvalNotice:/);
    assert.match(mobileSrc, /approvalNotice=\{parcelVisit\.approvalNotice \|\| null\}/);
    assert.match(mobileSrc, /sprayland:close-notifications/);

    // MapView3D: never flies to Null Island (0, 0)
    assert.match(map3dSrc, /if \(!focusTarget \|\| !isRealGeoCoord\(focusTarget\.lat, focusTarget\.lng\)\)/);

    // SculptureModal fallback approve also notifies with title and navigates to parcel when available
    assert.match(sculptureModalSrc, /title:\s*'Model Approved & Live'/);
    assert.match(sculptureModalSrc, /onSelectParcel\(res\?\.result\?\.parcel \|\| \{ parcelId: targetParcelId \}\)/);

    // styles.css defines pulse highlight animation, live badge, selector pill pulse, and reduced-motion fallback
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(cssSrc, /@keyframes plotApprovedCalloutPulse/);
    assert.match(cssSrc, /\.plot-iso-artwork-callout\.is-just-approved/);
    assert.match(cssSrc, /\.plot-selector-pill\.is-just-approved/);
    assert.match(cssSrc, /\.plot-callout-live-badge/);
    assert.match(cssSrc, /prefers-reduced-motion:\s*reduce[\s\S]*?\.plot-iso-artwork-callout\.is-just-approved/);
  });

  test('drawArtworkCalloutLeader uses luminous emerald color and anchor halo ring when isJustApproved is true', async () => {
    const { drawArtworkCalloutLeader } = await import(
      '../client/src/utils/map3dLabelOverlay.js'
    );
    const arcs = [];
    const strokes = [];
    const mockCtx = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      setLineDash() {},
      stroke() {
        strokes.push({
          strokeStyle: this.strokeStyle,
          lineWidth: this.lineWidth,
          shadowColor: this.shadowColor
        });
      },
      arc(x, y, r) {
        arcs.push({ x, y, r });
      }
    };

    drawArtworkCalloutLeader(mockCtx, {
      fromX: 40,
      fromY: 80,
      elbowX: 90,
      elbowY: 80,
      targetX: 160,
      targetY: 110,
      isJustApproved: true,
      fadeInsideBox: false
    });

    assert.ok(
      strokes.some((s) => String(s.strokeStyle).includes('#34f5a8') || String(s.shadowColor).includes('#34f5a8')),
      'Expected luminous emerald (#34f5a8) stroke for just-approved callout leader'
    );
    assert.ok(
      arcs.some((a) => a.r >= 6),
      'Expected outer emerald anchor halo ring (r >= 6) on the just-approved model'
    );
  });
});

describe('Approval Confirmation Banner & Notification Routing UI (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

  async function loadJsxModule(relPath, { stubIsoMap = true } = {}) {
    const absIn = path.join(ROOT, relPath);
    const safeName = `${relPath.replace(/[^a-zA-Z0-9._-]/g, '_')}${stubIsoMap ? '_stub' : '_real'}`;
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-assets-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({
              path: 'stub.css',
              namespace: 'stub-css'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'stub-url'
            }));
            if (stubIsoMap) {
              build.onResolve({ filter: /MobileIsometricMap\.jsx$/ }, () => ({
                path: 'stub-iso-map',
                namespace: 'stub-iso-map'
              }));
              build.onLoad({ filter: /.*/, namespace: 'stub-iso-map' }, () => ({
                contents:
                  'import React from "react"; export default function StubIsoMap({ sculptures = [], selectedParcelId = "", highlightedSculptureId = "" }) { return React.createElement("div", { "data-testid": "stub-iso-map", "data-parcel-id": selectedParcelId, "data-sculpture-count": String(sculptures.length), "data-highlighted-sculpture-id": highlightedSculptureId }); }',
                loader: 'js',
                resolveDir: ROOT
              }));
            }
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

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.approval-land-ui-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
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
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(async () => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('PlotVisitView renders prominent approval confirmation banner with Inspect Model & Dismiss actions', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, requests: [], sculptures: [], parcels: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const inspected = [];
    const olderSculpture = {
      id: 'sc-old-statue-0',
      parcelId: 'GLAND-DRAGON1',
      title: 'Bronze Statue',
      modelType: 'custom-3d'
    };
    const approvedSculpture = {
      id: 'sc-live-dragon-1',
      parcelId: 'GLAND-DRAGON1',
      title: 'Jade Dragon',
      modelType: 'custom-3d'
    };
    const parcel = {
      parcelId: 'GLAND-DRAGON1',
      customName: 'Ferry Building Plaza',
      ownerSub: 'u-owner-1',
      centerLat: 37.7955,
      centerLng: -122.3937,
      volume: {
        parcelId: 'GLAND-DRAGON1',
        centerLat: 37.7955,
        centerLng: -122.3937,
        widthMeters: 18,
        depthMeters: 18,
        heightMeters: 16
      }
    };

    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel,
        sculptures: [olderSculpture, approvedSculpture],
        user: { id: 'u-owner-1', name: 'Owner' },
        ownedParcelIds: ['GLAND-DRAGON1'],
        approvalNotice: {
          id: 'approved:sigreq-1:100',
          parcelId: 'GLAND-DRAGON1',
          title: 'Jade Dragon',
          landTitle: 'Ferry Building Plaza',
          sculptureId: 'sc-live-dragon-1',
          message: 'Approved "Jade Dragon" — now live on "Ferry Building Plaza".',
          ts: Date.now()
        },
        onSelectSculpture: (sc) => inspected.push(sc),
        onClose: () => {}
      })
    );

    const banner = view.getByTestId('plot-approval-confirmed-banner');
    assert.ok(banner);
    assert.match(banner.textContent, /Model Approved & Live/i);
    assert.match(banner.textContent, /Jade Dragon/);
    assert.match(banner.textContent, /Ferry Building Plaza/);

    // Stub isometric stage received both sculptures and forwarded highlightedSculptureId for pulse highlight
    const stage = view.getByTestId('stub-iso-map');
    assert.equal(stage.getAttribute('data-parcel-id'), 'GLAND-DRAGON1');
    assert.equal(stage.getAttribute('data-sculpture-count'), '2');
    assert.equal(stage.getAttribute('data-highlighted-sculpture-id'), 'sc-live-dragon-1');

    // Bottom selector tab highlights ONLY the newly approved model with is-just-approved + Live badge
    const tabs = view.getAllByTestId('plot-tab-artwork');
    const oldTab = tabs.find((el) => el.getAttribute('data-sculpture-id') === 'sc-old-statue-0');
    const newTab = tabs.find((el) => el.getAttribute('data-sculpture-id') === 'sc-live-dragon-1');
    assert.ok(oldTab && newTab);
    assert.equal(oldTab.getAttribute('data-just-approved'), null);
    assert.equal(oldTab.classList.contains('is-just-approved'), false);
    assert.equal(newTab.getAttribute('data-just-approved'), 'true');
    assert.equal(newTab.classList.contains('is-just-approved'), true);
    assert.ok(view.getByTestId('plot-tab-live-badge'));

    // Inspect Model button uses the same 👀 eyes icon as model labels and selects the approved sculpture
    const inspectBtn = view.getByTestId('plot-approval-inspect-model-btn');
    const inspectImgSrc = inspectBtn.querySelector('img')?.getAttribute('src') || '';
    const inspectAlt = inspectBtn.querySelector('img')?.getAttribute('alt') || '';
    assert.ok(
      inspectImgSrc.includes('1f440') || inspectAlt.includes('👀') || (inspectBtn.textContent || '').includes('👀'),
      `Inspect Model button should use 👀 emoji matching labels (got src=${inspectImgSrc}, alt=${inspectAlt})`
    );
    RTL.fireEvent.click(inspectBtn);
    assert.equal(inspected.length, 1);
    assert.equal(inspected[0].id, 'sc-live-dragon-1');

    // Dismiss button hides the banner AND clears the pulse highlight in lockstep
    RTL.fireEvent.click(view.getByTestId('plot-approval-confirmed-dismiss-btn'));
    assert.equal(view.queryByTestId('plot-approval-confirmed-banner'), null);
    assert.equal(stage.getAttribute('data-highlighted-sculpture-id'), '');
    assert.equal(newTab.classList.contains('is-just-approved'), false);
    assert.equal(view.queryByTestId('plot-tab-live-badge'), null);
    cleanup();
  });

  test('MobileIsometricMap pulse-highlights only the newly approved model callout label & emerald leader line on a busy land', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx',
      { stubIsoMap: false }
    );

    const parcel = {
      parcelId: 'GLAND-BUSY99',
      customName: 'Embarcadero Plaza',
      centerLat: 37.7955,
      centerLng: -122.3937,
      volume: {
        parcelId: 'GLAND-BUSY99',
        centerLat: 37.7955,
        centerLng: -122.3937,
        widthMeters: 20,
        depthMeters: 20,
        heightMeters: 16,
        rotationDeg: 0
      }
    };
    const sculptures = [
      {
        id: 'sc-busy-1',
        parcelId: 'GLAND-BUSY99',
        title: 'Existing Arch',
        lat: 37.79552,
        lng: -122.39374,
        anchorOffset: { dx: -3, dy: 0, dz: -2 }
      },
      {
        id: 'sc-busy-new',
        parcelId: 'GLAND-BUSY99',
        title: 'Golden Lantern',
        lat: 37.7955,
        lng: -122.3937,
        anchorOffset: { dx: 0, dy: 0, dz: 0 }
      },
      {
        id: 'sc-busy-3',
        parcelId: 'GLAND-BUSY99',
        title: 'Marble Bench',
        lat: 37.79548,
        lng: -122.39366,
        anchorOffset: { dx: 3, dy: 0, dz: 2 }
      }
    ];

    const view = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcel],
        sculptures,
        selectedParcelId: 'GLAND-BUSY99',
        highlightedSculptureId: 'sc-busy-new',
        showcaseMode: true,
        isDesktop: true
      })
    );

    const labels = view.getAllByTestId('plot-artwork-label');
    assert.equal(labels.length, 3);
    const newLabelBtn = labels.find((el) => el.getAttribute('data-sculpture-id') === 'sc-busy-new');
    const oldLabelBtn = labels.find((el) => el.getAttribute('data-sculpture-id') === 'sc-busy-1');
    assert.ok(newLabelBtn && oldLabelBtn);

    const newCallout = newLabelBtn.closest('.plot-iso-artwork-callout');
    const oldCallout = oldLabelBtn.closest('.plot-iso-artwork-callout');
    assert.ok(newCallout && oldCallout);
    assert.equal(newCallout.classList.contains('is-just-approved'), true);
    assert.equal(newCallout.getAttribute('data-just-approved'), 'true');
    assert.equal(oldCallout.classList.contains('is-just-approved'), false);
    assert.equal(oldCallout.getAttribute('data-just-approved'), null);

    // Exactly one Live badge appears — inside the newly approved model's callout
    const liveBadges = view.getAllByTestId('plot-callout-live-badge');
    assert.equal(liveBadges.length, 1);
    assert.ok(newCallout.contains(liveBadges[0]));
    assert.match(liveBadges[0].textContent, /Live/i);

    // Leader line for the newly approved model is highlighted with emerald stroke
    const leaders = view.getAllByTestId('plot-artwork-leader-line');
    const newLeader = leaders.find((el) => el.getAttribute('data-sculpture-id') === 'sc-busy-new');
    assert.ok(newLeader);
    assert.equal(newLeader.getAttribute('data-just-approved'), 'true');
    assert.ok(
      newLeader.innerHTML.includes('#34f5a8'),
      'Expected emerald #34f5a8 leader stroke on newly approved model'
    );
    cleanup();
  });

  test('NotificationCenter passes remainingPendingCount, triggers Model Approved & Live toast, and honors sprayland:close-notifications', async () => {
    const { default: NotificationCenter } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );
    const { default: SettingsSavedToast } = await loadJsxModule(
      'client/src/components/SettingsSavedToast.jsx'
    );

    const parcelId = 'GLAND-NOTIFY88';
    const req1 = {
      id: 'sigreq-only-1',
      status: 'pending',
      action: 'create_sculpture',
      parcelId,
      landDisplayName: 'Sunlit Courtyard',
      summaryTitle: 'Place "Crystal Owl"',
      agentName: 'sculpt-bot',
      createdAt: new Date().toISOString()
    };

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/mobile-sign') && opts.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            request: {
              id: req1.id,
              parcelId,
              landDisplayName: 'Sunlit Courtyard',
              summaryTitle: 'Place "Crystal Owl"',
              status: 'executed'
            },
            result: {
              sculpture: { id: 'sc-owl-1', parcelId, title: 'Crystal Owl' }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/signatures/pending')) {
        return new Response(JSON.stringify({ requests: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, unreadCount: 0, notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const resolvedEvents = [];
    const view = RTL.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(NotificationCenter, {
          user: {
            id: 'u-owner-notif',
            name: 'Owner',
            walletAddress: '0x1111111111111111111111111111111111111111'
          },
          variant: 'desktop',
          pendingApprovals: [req1],
          onApprovalResolved: (ev) => {
            resolvedEvents.push(ev);
            if (ev?.remainingPendingCount === 0) {
              dom.window.dispatchEvent(new dom.window.CustomEvent('sprayland:close-notifications'));
            }
          }
        }),
        React.createElement(SettingsSavedToast)
      )
    );

    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });
    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('notif-inline-approve-btn'));
    });

    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('notif-inline-approve-btn'));
    });

    await RTL.waitFor(() => {
      assert.equal(resolvedEvents.length, 1);
    });
    assert.equal(resolvedEvents[0].type, 'approved');
    assert.equal(resolvedEvents[0].parcelId, parcelId);
    assert.equal(resolvedEvents[0].landTitle, 'Sunlit Courtyard');
    assert.equal(resolvedEvents[0].sculptureId, 'sc-owl-1');
    assert.equal(resolvedEvents[0].remainingPendingCount, 0);

    // Popover closed cleanly on sprayland:close-notifications when last item was approved
    await RTL.waitFor(() => {
      assert.equal(view.queryByRole('dialog'), null);
    });

    // Global toast shows explicit "Model Approved & Live" confirmation
    const toast = view.getByTestId('settings-saved-toast');
    assert.ok(toast);
    assert.match(view.getByTestId('settings-toast-title').textContent, /Model Approved & Live/);
    assert.match(view.getByTestId('settings-toast-message').textContent, /Crystal Owl/);
    assert.match(view.getByTestId('settings-toast-message').textContent, /Sunlit Courtyard/);
    cleanup();
  });
});
