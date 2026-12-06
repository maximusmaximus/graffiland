import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dom;
let React;
let RTL;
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

const sampleParcel = {
  parcelId: 'GLAND-TWIN01',
  geohash: '9r16561p',
  displayName: 'Twin Palms',
  customName: 'Twin Palms',
  centerLat: 39.729,
  centerLng: -121.84,
  volume: {
    parcelId: 'GLAND-TWIN01',
    centerLat: 39.729,
    centerLng: -121.84,
    widthMeters: 14,
    depthMeters: 14,
    heightMeters: 16,
    rotationDeg: 0
  },
  ownerSub: 'google:owner-1',
  ownerAddress: '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2',
  stewardName: '@dukenukem',
  inPersonViews: 10,
  pageViews: 4,
  chatInitialized: true,
  chatMessageCount: 2,
  landDeed: { tokenId: '2' }
};

const sampleSculptures = [
  {
    id: 'sc-1',
    title: 'First Plant 🌿',
    parcelId: 'GLAND-TWIN01',
    lat: 39.729,
    lng: -121.84,
    voxelCount: 12,
    voxels: [{ x: 0, y: 0.1, z: 0, color: '#00f5d4' }],
    chatSummary: { initialized: true, messageCount: 2 }
  }
];

describe('Mobile Land UI Polish — Inline Chat InfoTip, Emoji Directions, Full-Screen Details, Header Labels & Red X', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.mobile-ui-polish-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?parcel=GLAND-TWIN01'
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent:
          'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        clipboard: { writeText: async () => {} }
      }
    });
    Object.defineProperty(dom.window, 'innerWidth', {
      value: 390,
      writable: true,
      configurable: true
    });
    Object.defineProperty(dom.window, 'innerHeight', {
      value: 844,
      writable: true,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => {
      cb(Date.now());
      return 1;
    };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.HTMLCanvasElement.prototype.getContext = () => null;
    dom.window.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ parcel: sampleParcel, sculptures: sampleSculptures, parcels: [] })
    });
    globalThis.fetch = dom.window.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL.cleanup();
  });

  after(() => {
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('1. Notifications Chat lock "i" unfolds inline to expand the card instead of clipping as an absolute popover', async () => {
    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );
    const { buildLiveLandChatNotification } = await import(
      '../client/src/utils/landChatHelpers.js'
    );
    let scrolledIntoView = 0;
    const origScrollIntoView = dom.window.HTMLElement.prototype.scrollIntoView;
    dom.window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
      scrolledIntoView += 1;
    };
    try {
      const lockedEntry = buildLiveLandChatNotification(
        {
          parcelId: 'GLAND-9R1652QM',
          displayName: 'Stibblez Land',
          isInside: true,
          edgeDistanceMeters: 0,
          chatInitialized: true,
          chatMessageCount: 2,
          sculptures: [{ id: 'sc-1', title: 'Stibblez', chatSummary: { initialized: true, messageCount: 2 } }]
        },
        {
          isDesktop: false,
          isSignedIn: true,
          cameraReady: false,
          hasLocation: true
        }
      );
      const view = RTL.render(
        React.createElement(
          NotificationProvider,
          {
            variant: 'mobile',
            user: { id: 'google:u1', name: 'Tester' },
            liveLandChats: [lockedEntry]
          },
          React.createElement(GlobalNotificationBell, { testId: 'test-notif-bell' })
        )
      );

      RTL.fireEvent.click(view.getByTestId('test-notif-bell'));
      const slot = view.getByTestId('notif-land-chat-lock-info');
      assert.ok(slot.className.includes('chat-lock-info-slot'));

      const infoBtn = slot.querySelector('.info-tip-btn');
      assert.ok(infoBtn, 'Info "i" button must be rendered next to locked Chat button');
      RTL.fireEvent.click(infoBtn);

      const tooltip = slot.querySelector('[role="tooltip"]');
      assert.ok(tooltip, 'Tooltip must open when clicking "i"');
      assert.equal(
        tooltip.getAttribute('data-info-tip-mode'),
        'inline',
        'Notification chat lock InfoTip must unfold inline so the card expands visibly'
      );
      assert.ok(tooltip.className.includes('info-tip-unfold'));
      assert.ok(tooltip.textContent.includes('live mobile AR camera'));
      assert.ok(scrolledIntoView >= 1, 'Inline InfoTip should scrollIntoView when opened');
    } finally {
      dom.window.HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  test('2. Mobile Get Directions button uses map 🗺️ + target 🎯 emojis docked bottom-right without visible button text', async () => {
    const { default: PlotVisitView } = await loadJsxModule(
      'client/src/components/PlotVisitView.jsx'
    );
    // ~0.8 mi north of Twin Palms
    const userNear08Mi = { lat: 39.7406, lng: -121.84 };
    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        user: { id: 'google:u2', name: 'Visitor' },
        userLocation: userNear08Mi,
        onClose: () => {}
      })
    );

    const bar = view.getByTestId('plot-directions-bottom-bar');
    assert.ok(
      bar.className.includes('is-bottom-right-icon'),
      'Directions container must be anchored bottom-right'
    );

    const btn = view.getByTestId('plot-get-directions-btn');
    assert.ok(btn.className.includes('is-emoji-icon'));
    assert.equal(btn.getAttribute('data-directions-style'), 'emoji-icon');
    assert.ok(btn.querySelector('[data-emoji="🗺️"]'), 'Must include 🗺️ map emoji');
    assert.ok(btn.querySelector('[data-emoji="🎯"]'), 'Must include 🎯 target emoji badge');

    // Accessible text stays in .sr-only & aria-label; no visible text span outside .sr-only
    const srOnly = btn.querySelector('.sr-only');
    assert.ok(srOnly && srOnly.textContent.includes('Get Directions'));
    assert.match(btn.getAttribute('aria-label') || '', /Get directions to Twin Palms/i);
    assert.equal(btn.querySelector('.plot-get-directions-dist'), null);
  });

  test('3. Mobile Show Details expands full-screen up to the header, hides map strip/directions, and puts Chat "i" inline', async () => {
    const { default: PlotVisitView } = await loadJsxModule(
      'client/src/components/PlotVisitView.jsx'
    );
    const userNear08Mi = { lat: 39.7406, lng: -121.84 };
    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        user: { id: 'google:u2', name: 'Visitor' },
        userLocation: userNear08Mi,
        onClose: () => {}
      })
    );

    const shell = view.getByTestId('mobile-parcel-visit-view');
    assert.equal(shell.getAttribute('data-fullscreen-map'), 'true');
    assert.equal(shell.getAttribute('data-details-fullscreen'), 'false');

    // Open Details -> expands full screen up to header
    RTL.fireEvent.click(view.getByTestId('plot-details-toggle'));
    assert.equal(shell.getAttribute('data-details-fullscreen'), 'true');
    assert.ok(shell.className.includes('is-details-fullscreen'));
    assert.equal(shell.getAttribute('data-fullscreen-map'), 'false');

    const stage = shell.querySelector('.plot-visit-stage');
    assert.ok(stage && stage.className.includes('is-mobile-details-collapsed'));
    assert.equal(
      view.queryByTestId('plot-directions-bottom-bar'),
      null,
      'Map directions button must hide while details view is full-screen'
    );

    // Locked Chat "i" inside PlotVisitView details also unfolds inline
    const chatInfoSlot = view.getByTestId('plot-land-chat-lock-info');
    assert.ok(chatInfoSlot.className.includes('chat-lock-info-slot'));
    RTL.fireEvent.click(chatInfoSlot.querySelector('.info-tip-btn'));
    const tip = chatInfoSlot.querySelector('[role="tooltip"]');
    assert.ok(tip);
    assert.equal(tip.getAttribute('data-info-tip-mode'), 'inline');

    // Collapse back with Hide Details
    RTL.fireEvent.click(view.getByTestId('plot-details-toggle'));
    assert.equal(shell.getAttribute('data-details-fullscreen'), 'false');
    assert.equal(shell.getAttribute('data-fullscreen-map'), 'true');
  });

  test('4. Header close button uses distinct red ❌ styling next to the X share logo', async () => {
    const { default: PlotVisitView } = await loadJsxModule(
      'client/src/components/PlotVisitView.jsx'
    );
    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        onClose: () => {}
      })
    );

    const closeBtn = view.getByTestId('plot-close-btn');
    assert.ok(closeBtn.className.includes('plot-close-btn'));
    const src = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    assert.match(src, /data-testid="plot-close-btn"[\s\S]{0,220}emoji="❌"/);
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.plot-close-btn\s*\{[\s\S]*?#ff4d6d/);
    assert.match(css, /\.notif-item-slot:has\(\.info-tip-unfold\)\s+\.notif-item-slot-inner\s*\{\s*overflow:\s*visible;/);
    assert.match(css, /\.plot-visit-shell\.is-mobile\.is-details-fullscreen\s+\.plot-visit-stage/);
    assert.match(css, /\.plot-directions-bottom-bar\.is-bottom-right-icon\s*\{[\s\S]*?right:\s*12px;/);
    assert.match(css, /var\(--plot-header-offset/);
  });
});
