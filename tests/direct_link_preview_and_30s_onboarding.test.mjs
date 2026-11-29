import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  createEngagementTimer,
  DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS,
  isInAppBrowser,
  isNativeBrowser,
  parseDirectLinkTarget,
  shouldDeferDirectLinkOnboarding
} from '../client/src/utils/directLinkOnboarding.js';
import {
  buildLandShareToXUrl,
  buildShareToXUrl,
  DIRECT_LINK_INTRO_SEEN_KEY
} from '../client/src/utils/clipboard.js';

const ROOT = path.resolve(process.cwd());

describe('Direct Land/Model Preview First & 30-Second Native-Browser Engagement Onboarding', () => {
  describe('1. In-app WebView vs native browser detection, direct link parsing & 30s engagement timer', () => {
    test('isInAppBrowser accurately flags social/app WebViews and preserves native browsers', () => {
      const inAppUas = [
        // X / Twitter Android WebView
        'Mozilla/5.0 (Linux; Android 14; SM-S918U Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.6613.88 Mobile Safari/537.36 TwitterAndroid',
        // X / Twitter iOS WKWebView (no Safari/ token)
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83',
        // Instagram
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 Instagram 350.0.0',
        // Facebook IAB
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21G80 [FBAN/FBIOS;FBAV/475.0]',
        // TikTok
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 BytedanceWebview/d8a21c6',
        // LinkedIn
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 [LinkedInApp]/9.29'
      ];
      for (const ua of inAppUas) {
        assert.equal(isInAppBrowser(ua), true, `Expected in-app browser for UA: ${ua}`);
        assert.equal(isNativeBrowser(ua), false);
      }

      const nativeUas = [
        // iOS Safari
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
        // iOS Chrome
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1',
        // Android Chrome
        'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.6668.70 Mobile Safari/537.36',
        // Samsung Internet
        'Mozilla/5.0 (Linux; Android 14; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
        // Desktop Chrome
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
        // Desktop Firefox
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:130.0) Gecko/20100101 Firefox/130.0'
      ];
      for (const ua of nativeUas) {
        assert.equal(isInAppBrowser(ua), false, `Expected native browser for UA: ${ua}`);
        assert.equal(isNativeBrowser(ua), true);
      }
    });

    test('parseDirectLinkTarget recognizes shared land, sculpture, and profile links', () => {
      const byParcel = parseDirectLinkTarget('?parcel=GLAND-9Q8YYK8Y&slug=prometheus', '/');
      assert.equal(byParcel.isDirectLink, true);
      assert.equal(byParcel.kind, 'land');
      assert.equal(byParcel.parcelId, 'GLAND-9Q8YYK8Y');
      assert.equal(byParcel.slug, 'prometheus');

      const byShareLandPath = parseDirectLinkTarget('', '/share/land/GLAND-9Q8YYK8Y');
      assert.equal(byShareLandPath.isDirectLink, true);
      assert.equal(byShareLandPath.kind, 'land');
      assert.equal(byShareLandPath.parcelId, 'GLAND-9Q8YYK8Y');

      const bySculpture = parseDirectLinkTarget('?sculpture=sc-1234', '/');
      assert.equal(bySculpture.isDirectLink, true);
      assert.equal(bySculpture.kind, 'sculpture');
      assert.equal(bySculpture.sculptureId, 'sc-1234');

      const byShareSculpturePath = parseDirectLinkTarget('', '/share/sculpture/sc-999');
      assert.equal(byShareSculpturePath.isDirectLink, true);
      assert.equal(byShareSculpturePath.kind, 'sculpture');
      assert.equal(byShareSculpturePath.sculptureId, 'sc-999');

      const rootHome = parseDirectLinkTarget('', '/');
      assert.equal(rootHome.isDirectLink, false);
      assert.equal(rootHome.kind, null);
    });

    test('shouldDeferDirectLinkOnboarding never blocks initial preview and schedules 30s onboarding only in native browsers', () => {
      const inAppPolicy = shouldDeferDirectLinkOnboarding({
        isDirectLink: true,
        isLoggedIn: false,
        hasSeenIntro: false,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; SM-S918U; wv) AppleWebKit/537.36 Chrome/128.0 Mobile Safari/537.36 TwitterAndroid'
      });
      assert.equal(inAppPolicy.showImmediately, false);
      assert.equal(inAppPolicy.scheduleAfterEngagement, false);
      assert.equal(inAppPolicy.reason, 'in_app_browser');

      const nativePolicy = shouldDeferDirectLinkOnboarding({
        isDirectLink: true,
        isLoggedIn: false,
        hasSeenIntro: false,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 Chrome/129.0 Mobile Safari/537.36'
      });
      assert.equal(nativePolicy.showImmediately, false);
      assert.equal(nativePolicy.scheduleAfterEngagement, true);
      assert.equal(nativePolicy.reason, 'native_browser_after_30s_engagement');

      const loggedInPolicy = shouldDeferDirectLinkOnboarding({
        isDirectLink: true,
        isLoggedIn: true,
        hasSeenIntro: false,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Safari/605.1.15'
      });
      assert.equal(loggedInPolicy.showImmediately, false);
      assert.equal(loggedInPolicy.scheduleAfterEngagement, false);
    });

    test('createEngagementTimer requires user engagement, pauses when hidden, and triggers at exactly 30 seconds', () => {
      assert.equal(DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS, 30_000);

      let fakeNow = 10_000;
      let visibility = 'visible';
      let completedCount = 0;
      const fakeDoc = {
        get visibilityState() {
          return visibility;
        },
        addEventListener() {},
        removeEventListener() {}
      };
      const fakeWin = {
        addEventListener() {},
        removeEventListener() {}
      };

      const timer = createEngagementTimer({
        targetWindow: fakeWin,
        targetDocument: fakeDoc,
        thresholdMs: DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS,
        tickMs: 60_000,
        nowFn: () => fakeNow,
        onComplete: () => {
          completedCount += 1;
        }
      });
      timer.start();

      // Passing 20s WITHOUT any engagement must NOT accumulate engaged time
      for (let i = 0; i < 20; i += 1) {
        fakeNow += 1000;
        timer.tick();
      }
      assert.equal(timer.hasEngaged(), false);
      assert.equal(timer.getEngagedMs(), 0);
      assert.equal(completedCount, 0);

      // User starts engaging with the 3D land/model -> 15 seconds of visible engagement
      timer.recordEngagement(false);
      assert.equal(timer.hasEngaged(), true);
      for (let i = 0; i < 15; i += 1) {
        fakeNow += 1000;
        timer.tick();
      }
      assert.equal(timer.getEngagedMs(), 15_000);
      assert.equal(completedCount, 0);

      // Tab hidden for 10 seconds -> timer pauses
      visibility = 'hidden';
      for (let i = 0; i < 10; i += 1) {
        fakeNow += 1000;
        timer.tick();
      }
      assert.equal(timer.getEngagedMs(), 15_000);
      assert.equal(completedCount, 0);

      // Tab visible again + user interacts for 15 more seconds -> hits 30,000 ms and triggers ONCE!
      visibility = 'visible';
      timer.recordEngagement(false);
      for (let i = 0; i < 15; i += 1) {
        fakeNow += 1000;
        timer.tick();
      }
      assert.equal(timer.getEngagedMs(), 30_000);
      assert.equal(completedCount, 1);
      assert.equal(timer.isCompleted(), true);

      // Additional ticks never fire twice
      fakeNow += 5000;
      timer.tick();
      assert.equal(completedCount, 1);
      timer.stop();
    });

    test('X share text avoids bare SPRAY.LAND domain auto-linking so the direct land/sculpture link is the sole URL', () => {
      const landX = new URL(
        buildLandShareToXUrl({
          parcelId: 'GLAND-PROM1',
          customName: 'Prometheus 🔥',
          apiBase: 'https://api.spray.land'
        })
      );
      const landText = landX.searchParams.get('text') || '';
      assert.equal(
        /\bSPRAY\.LAND\b/i.test(landText),
        false,
        `Tweet text must not include bare auto-linkable SPRAY.LAND domain: ${landText}`
      );
      assert.match(landText, /Prometheus/);
      assert.equal(
        landX.searchParams.get('url'),
        'https://api.spray.land/share/land/GLAND-PROM1?slug=prometheus'
      );

      const scX = new URL(
        buildShareToXUrl({
          title: 'Solar Dragon',
          landName: 'Prometheus 🔥',
          sculptureId: 'sc-prom-1',
          apiBase: 'https://api.spray.land'
        })
      );
      const scText = scX.searchParams.get('text') || '';
      assert.equal(
        /\bSPRAY\.LAND\b/i.test(scText),
        false,
        `Sculpture tweet text must not include bare auto-linkable SPRAY.LAND domain: ${scText}`
      );
      assert.equal(scX.searchParams.get('url'), 'https://api.spray.land/share/sculpture/sc-prom-1');
    });
  });

  describe('2. React JSDOM E2E: Immediate land/model preview, deferred camera & 30s native onboarding', () => {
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
        jsx: 'automatic',
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'ignore-css-and-url',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'ignore-css'
              }));
              build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onResolve({ filter: /\?url$/ }, (args) => ({
                path: args.path,
                namespace: 'mock-url'
              }));
              build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
            }
          }
        ],
        loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
    }

    before(async () => {
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-direct-link-ui-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/?parcel=GLAND-PROM1&slug=prometheus'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.Event = dom.window.Event;
      globalThis.MouseEvent = dom.window.MouseEvent;
      globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent;
      globalThis.KeyboardEvent = dom.window.KeyboardEvent;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
        if (type === '2d') {
          return {
            clearRect() {},
            fillRect() {},
            drawImage() {},
            getImageData: (_x, _y, w = 1, h = 1) => ({
              data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
              width: w,
              height: h
            }),
            putImageData() {},
            createImageData: (w = 1, h = 1) => ({
              data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
              width: w,
              height: h
            }),
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            arc() {},
            fill() {},
            save() {},
            restore() {},
            scale() {},
            translate() {}
          };
        }
        return null;
      };
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    after(() => {
      try {
        cleanup?.();
      } catch {
        // ignore
      }
      dom?.window?.close();
      if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    });

    test('MobileStudio immediately renders shared land on frame 0 without calling getUserMedia or showing Camera Needed / Tools prompt', async () => {
      const origFetch = globalThis.fetch;
      const origMediaDevices = globalThis.navigator.mediaDevices;
      let getUserMediaCalls = 0;

      Object.defineProperty(globalThis.navigator, 'userAgent', {
        value:
          'Mozilla/5.0 (Linux; Android 14; SM-S918U; wv) AppleWebKit/537.36 Chrome/128.0 Mobile Safari/537.36 TwitterAndroid',
        configurable: true
      });
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        value: {
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            throw new DOMException('Camera blocked', 'NotAllowedError');
          },
          addEventListener() {},
          removeEventListener() {}
        },
        configurable: true
      });

      dom.reconfigure({ url: 'https://spray.land/?parcel=GLAND-PROM1&slug=prometheus' });
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/lands/GLAND-PROM1')) {
          return {
            ok: true,
            json: async () => ({
              parcel: {
                parcelId: 'GLAND-PROM1',
                customName: 'Prometheus 🔥',
                centerLat: 37.7749,
                centerLng: -122.4194,
                volume: {
                  parcelId: 'GLAND-PROM1',
                  centerLat: 37.7749,
                  centerLng: -122.4194,
                  widthMeters: 16,
                  depthMeters: 16,
                  heightMeters: 12,
                  rotationDeg: 0
                }
              },
              sculptures: [
                {
                  id: 'sc-prom-1',
                  title: 'Flame Beacon',
                  parcelId: 'GLAND-PROM1',
                  lat: 37.7749,
                  lng: -122.4194,
                  voxels: [{ x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' }]
                }
              ]
            })
          };
        }
        return { ok: true, json: async () => ({ sculptures: [], parcels: [], notifications: [] }) };
      };

      try {
        const { default: MobileStudio } = await loadJsxModule(
          'client/src/components/MobileStudio.jsx'
        );
        const view = RTL.render(
          React.createElement(MobileStudio, {
            config: { policy: {} },
            user: null,
            onUserUpdate: () => {},
            onLogout: () => {},
            isWelcomeOpen: false
          })
        );

        // Immediately renders MobileParcelVisitView on frame 0 — zero camera lock / tools prompt!
        assert.ok(view.getByTestId('mobile-parcel-visit-view'));
        assert.equal(view.queryByTestId('scene-coverage-widget'), null);
        assert.equal(view.queryByTestId('camera-first-tools-prompt'), null);

        await RTL.waitFor(() => {
          assert.ok(
            view.getByTestId('mobile-parcel-visit-view').textContent.includes('Prometheus')
          );
        });

        assert.equal(
          getUserMediaCalls,
          0,
          'Must NOT call getUserMedia while user is inspecting a shared land direct link'
        );
        cleanup();
      } finally {
        globalThis.fetch = origFetch;
        Object.defineProperty(globalThis.navigator, 'mediaDevices', {
          value: origMediaDevices,
          configurable: true
        });
      }
    });

    test('App shows shared land first in native browser and opens onboarding ONLY after active engagement threshold (never in in-app WebView)', async () => {
      const origFetch = globalThis.fetch;
      globalThis.localStorage.clear();
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/config')) {
          return {
            ok: true,
            json: async () => ({ policy: {}, chain: {}, googleClientId: '' })
          };
        }
        if (u.includes('/api/lands/GLAND-PROM1')) {
          return {
            ok: true,
            json: async () => ({
              parcel: {
                parcelId: 'GLAND-PROM1',
                customName: 'Prometheus 🔥',
                centerLat: 37.7749,
                centerLng: -122.4194,
                volume: {
                  parcelId: 'GLAND-PROM1',
                  centerLat: 37.7749,
                  centerLng: -122.4194,
                  widthMeters: 16,
                  depthMeters: 16,
                  heightMeters: 12,
                  rotationDeg: 0
                }
              },
              sculptures: []
            })
          };
        }
        return { ok: true, json: async () => ({ sculptures: [], parcels: [], notifications: [] }) };
      };

      try {
        // A) Native desktop browser -> NO immediate intro; triggers after engagement!
        Object.defineProperty(globalThis.navigator, 'userAgent', {
          value:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/129.0.0.0 Safari/537.36',
          configurable: true
        });
        dom.reconfigure({ url: 'https://spray.land/?parcel=GLAND-PROM1&slug=prometheus' });
        globalThis.window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS = 180;

        const { default: App } = await loadJsxModule('client/src/App.jsx');
        const nativeView = RTL.render(React.createElement(App));

        // Wait for boot & land preview -> direct-link intro must NOT be showing yet!
        await RTL.waitFor(() => {
          assert.ok(nativeView.getByTestId('desktop-plot-visit-view'));
        });
        assert.equal(nativeView.queryByTestId('direct-link-intro-card'), null);
        assert.equal(nativeView.queryByTestId('first-visit-welcome-overlay'), null);

        // User engages with the page/model -> onboarding triggers after threshold
        await RTL.act(async () => {
          RTL.fireEvent.pointerDown(globalThis.window);
          await new Promise((r) => setTimeout(r, 320));
        });
        await RTL.waitFor(() => {
          assert.ok(nativeView.getByTestId('direct-link-intro-card'));
        });

        // Closing persists seen preference
        RTL.fireEvent.click(nativeView.getByTestId('direct-link-intro-close-btn'));
        assert.equal(nativeView.queryByTestId('direct-link-intro-card'), null);
        assert.equal(globalThis.localStorage.getItem(DIRECT_LINK_INTRO_SEEN_KEY), '1');
        cleanup();

        // B) X / Twitter in-app browser -> NEVER auto-triggers onboarding even after engagement!
        globalThis.localStorage.clear();
        Object.defineProperty(globalThis.navigator, 'userAgent', {
          value:
            'Mozilla/5.0 (Linux; Android 14; SM-S918U; wv) AppleWebKit/537.36 Chrome/128.0 Mobile Safari/537.36 TwitterAndroid',
          configurable: true
        });
        dom.reconfigure({ url: 'https://spray.land/?parcel=GLAND-PROM1&slug=prometheus' });
        globalThis.window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS = 120;

        const inAppView = RTL.render(React.createElement(App));
        await RTL.act(async () => {
          await new Promise((r) => setTimeout(r, 80));
          RTL.fireEvent.pointerDown(globalThis.window);
          await new Promise((r) => setTimeout(r, 320));
        });
        assert.equal(
          inAppView.queryByTestId('direct-link-intro-card'),
          null,
          'In-app WebView must NEVER auto-pop onboarding overlay over the shared 3D preview'
        );
        cleanup();
      } finally {
        delete globalThis.window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS;
        globalThis.fetch = origFetch;
      }
    });

    test('SceneCoverageWidget provides an Explore 3D Lands escape action whenever camera is blocked', async () => {
      const { default: SceneCoverageWidget } = await loadJsxModule(
        'client/src/components/studio/SceneCoverageWidget.jsx'
      );
      let exploreClicks = 0;
      const view = RTL.render(
        React.createElement(SceneCoverageWidget, {
          sceneScan: { coveragePct: 0, scannedCount: 0, targetCount: 7, sectors: Array(12).fill(false) },
          orbStatus: { keyframes: 0, features: 0 },
          scanBoxCollapsed: false,
          onToggleCollapse: () => {},
          dockOpen: false,
          mode: 'draw',
          calibrationState: 'calibrating',
          calibrationReadiness: { progressPct: 0, sweepTarget: 7 },
          cameraReady: false,
          onRetryCameraAccess: () => {},
          onExploreLands: () => {
            exploreClicks += 1;
          }
        })
      );

      const exploreBtn = view.getByTestId('calibration-explore-lands-btn');
      assert.match(exploreBtn.textContent, /Explore 3D Lands/i);
      RTL.fireEvent.click(exploreBtn);
      assert.equal(exploreClicks, 1);
      cleanup();
    });
  });
});
