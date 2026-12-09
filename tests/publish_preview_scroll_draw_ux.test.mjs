import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Publish Thumb-Through Preview, :tm: + OBEY Emojis, Save Camera Fix, Mobile Scroll-Shrink, Tilt Brake, 2-Finger Side Peek & Haptic Edge Undo/Redo', () => {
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
      loader: { '.svg': 'dataurl' },
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-publish-draw-ux-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. :tm: converts to ™️ and OBEY / legal / common shortcodes resolve & autocomplete cleanly', async () => {
    const {
      replaceCompletedEmojiShortcodes,
      resolveExactEmojiShortcode,
      searchEmojiShortcodes
    } = await loadJsxModule('client/src/utils/emojiShortcodes.js');

    const tmReplaced = replaceCompletedEmojiShortcodes('BURGERY Brew :tm:');
    assert.ok(tmReplaced, 'Expected :tm: to auto-replace');
    assert.equal(tmReplaced.value, 'BURGERY Brew ™️');

    const tmSearch = searchEmojiShortcodes('tm', 5);
    assert.ok(tmSearch.length >= 1 && tmSearch[0].emoji === '™️', 'Expected ™️ as top hit for :tm');

    assert.equal(resolveExactEmojiShortcode('trademark'), '™️');
    assert.equal(resolveExactEmojiShortcode('copyright'), '©️');
    assert.equal(resolveExactEmojiShortcode('registered'), '®️');
    assert.equal(resolveExactEmojiShortcode('obey'), '👁️');
    assert.equal(resolveExactEmojiShortcode('fist'), '✊');
    assert.equal(resolveExactEmojiShortcode('megaphone'), '📣');
    assert.equal(resolveExactEmojiShortcode('salute'), '🫡');
    assert.equal(resolveExactEmojiShortcode('burger'), '🍔');
    assert.equal(resolveExactEmojiShortcode('beer'), '🍺');
    assert.equal(resolveExactEmojiShortcode('skull'), '💀');
  });

  test('2. PublishSculptureModal auto-spins preview with 2s pause on interaction, gates Secret Spot Question behind toggle + "i", adds Passkey "i", and pins header Bell/Close flush right', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const prevPKC = globalThis.window.PublicKeyCredential;
    const prevCreds = globalThis.navigator?.credentials;
    globalThis.window.PublicKeyCredential = function PublicKeyCredential() {};
    Object.defineProperty(globalThis.navigator, 'credentials', {
      value: { create: async () => ({}), get: async () => ({}) },
      configurable: true
    });

    let clearedPrompt = 'unset';
    let clearedAnswer = 'unset';

    const view = RTL.render(
      React.createElement(PublishSculptureModal, {
        config: { policy: { maxVoxels: 5000 } },
        user: { id: 'u1', walletAddress: '0x1111111111111111111111111111111111111111' },
        passkeyCount: 2,
        passkeyBusy: false,
        onEnrollPasskey: async () => {},
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'matte', scale: 1 },
          { x: 0.05, y: 0.05, z: 0.05, color: '#ff3e7f', material: 'neon', scale: 1 },
          { x: 0.1, y: 0, z: 0.05, color: '#ffd166', material: 'matte', scale: 1 }
        ],
        artPreviewUrl: 'data:image/png;base64,DRAFT_SNAP',
        title: 'BURGERY Brew ™️',
        setTitle: () => {},
        description: '',
        setDescription: () => {},
        cluePrompt: '',
        setCluePrompt: (v) => {
          clearedPrompt = v;
        },
        clueAnswer: '',
        setClueAnswer: (v) => {
          clearedAnswer = v;
        },
        termsAccepted: true,
        setTermsAccepted: () => {},
        publishing: false,
        publishError: '',
        setPublishError: () => {},
        mintReceipt: null,
        mcpPairingsState: { mcpActive: false },
        agentPublishPrompt: '',
        draftsBusy: false,
        draftStatusText: '',
        onSubmitPublish: (e) => e.preventDefault(),
        onCopyAgentPublishPrompt: () => {},
        onManualSaveDraft: () => {},
        onClose: () => {}
      })
    );

    try {
      // Solid full-viewport opaque shield sits behind Publish modal so camera NEVER bleeds through
      assert.ok(view.getByTestId('publish-opaque-shield'));
      const preview = view.getByTestId('publish-isolated-art-preview');
      assert.equal(preview.getAttribute('data-thumb-interactive'), 'true');
      assert.equal(preview.getAttribute('data-auto-spin'), 'active');
      assert.equal(preview.getAttribute('data-spin-resume-ms'), '2000');

      // Orientation buttons (Front / Side / Back / Top) are removed
      assert.equal(view.queryByTestId('publish-preview-angle-bar'), null);
      assert.equal(view.queryByTestId('publish-preview-angle-side'), null);
      assert.equal(view.queryByTestId('publish-preview-angle-top'), null);

      // Interacting with preview immediately pauses auto-spin
      const stage = preview.querySelector('.publish-art-preview-stage');
      RTL.fireEvent.pointerDown(stage, { pointerId: 1, clientX: 80, clientY: 80 });
      assert.equal(preview.getAttribute('data-auto-spin'), 'paused');
      RTL.fireEvent.pointerMove(stage, { pointerId: 1, clientX: 120, clientY: 90 });
      assert.ok(view.getByTestId('publish-art-preview-voxel-svg'));
      RTL.fireEvent.pointerUp(stage, { pointerId: 1, clientX: 120, clientY: 90 });

      // Secret Spot Question toggle replaces "Chat Clue": OFF by default (inputs hidden until toggled ON)
      assert.equal(view.container.textContent.includes('Chat Clue'), false);
      assert.ok(view.container.textContent.includes('Secret Spot Question'));
      const secretToggle = view.getByTestId('publish-secret-question-toggle');
      assert.equal(secretToggle.getAttribute('aria-checked'), 'false');
      assert.equal(view.queryByTestId('publish-clue-prompt-input'), null);
      assert.equal(view.queryByTestId('publish-clue-answer-input'), null);

      // InfoTip "i" sits right next to the Secret Spot Question toggle
      const secretSection = view.getByTestId('publish-secret-question-section');
      const secretInfoBtn = secretSection.querySelector('button[aria-expanded]');
      assert.ok(secretInfoBtn, 'Expected "i" InfoTip next to Secret Spot Question toggle');
      RTL.fireEvent.click(secretInfoBtn);
      const secretTipText = view.getByRole('tooltip').textContent;
      assert.ok(
        secretTipText.includes('IRL Chat') &&
          secretTipText.includes('never sent to our servers'),
        'Secret Spot Question "i" must explain solo IRL Chat unlock in clear simple terms'
      );

      // Flipping toggle ON reveals Question + Answer fields; flipping OFF hides and clears them
      RTL.fireEvent.click(secretToggle);
      assert.equal(secretToggle.getAttribute('aria-checked'), 'true');
      assert.ok(view.getByTestId('publish-clue-prompt-input'));
      assert.ok(view.getByTestId('publish-clue-answer-input'));

      RTL.fireEvent.click(secretToggle);
      assert.equal(secretToggle.getAttribute('aria-checked'), 'false');
      assert.equal(view.queryByTestId('publish-clue-prompt-input'), null);
      assert.equal(clearedPrompt, '');
      assert.equal(clearedAnswer, '');

      // Expand Security fold-down: Passkey sits alongside Wallet with an "i" explaining WHY and HOW Passkeys are used
      RTL.fireEvent.click(view.getByTestId('publish-security-toggle'));
      const passkeyGroup = view.getByTestId('publish-passkey-group');
      assert.ok(view.getByTestId('publish-passkey-btn'));
      const passkeyInfoBtn = passkeyGroup.querySelector('button[aria-expanded]');
      assert.ok(passkeyInfoBtn, 'Expected "i" InfoTip right next to Passkey button');
      RTL.fireEvent.click(passkeyInfoBtn);
      const passkeyTipText = view.getByRole('tooltip').textContent;
      assert.ok(
        passkeyTipText.includes('Face ID') &&
          passkeyTipText.includes('Why:') &&
          passkeyTipText.includes('How:'),
        'Passkey "i" must explain why and how Passkeys are used'
      );

      // Verify Bell and Close sit inside modal-header-actions pinned flush right via CSS
      const headerActions = view.getByTestId('publish-modal-header-actions');
      assert.ok(headerActions.querySelector('button[aria-label="Close publish sheet"]'));
      const publishSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/studio/PublishSculptureModal.jsx'),
        'utf8'
      );
      assert.match(
        publishSrc,
        /data-testid="publish-modal-header-actions"[\s\S]*?<GlobalNotificationBell[\s\S]*?testId="publish-modal-notif-bell-btn"[\s\S]*?aria-label="Close publish sheet"/
      );

      // Verify MobileStudio hides camera & pauses AR render when brush.mode === 'publish'
      const studioSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
        'utf8'
      );
      assert.match(studioSrc, /cameraHidden=\{Boolean\(catalogSearchOpen \|\| drafts\.agentOpen \|\| brush\.mode === 'publish'\)\}/);
      const viewerSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/SculptureViewer3D.jsx'),
        'utf8'
      );
      assert.match(viewerSrc, /autoRotateResumeDelayMs = 2000/);
      assert.match(viewerSrc, /controls\.addEventListener\('start', onControlsStart\)/);
      assert.match(viewerSrc, /controls\.addEventListener\('end', onControlsEnd\)/);

      const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
      assert.match(css, /html\.publish-modal-open \.camera-feed,\s*html\.publish-modal-open \.webgl-overlay/);
      assert.match(css, /\.modal-header-actions\s*\{[\s\S]*margin-left:\s*auto;/);
      assert.match(css, /\.publish-modal-header\s*\{[\s\S]*flex-wrap:\s*nowrap;/);
    } finally {
      globalThis.window.PublicKeyCredential = prevPKC;
      Object.defineProperty(globalThis.navigator, 'credentials', {
        value: prevCreds,
        configurable: true
      });
      view.unmount();
    }
  });

  test('3. Mobile SculptureModal & PlotVisitView shrink 3D stage smoothly on scroll up for easy land/model review & editing', async () => {
    const { computeMobileStageCollapse } = await loadJsxModule(
      'client/src/utils/sculpturePanelHelpers.js'
    );
    const full = computeMobileStageCollapse(0);
    assert.equal(full.isShrunk, false);
    assert.equal(full.heightPx, 232);

    const mid = computeMobileStageCollapse(55);
    assert.equal(mid.isShrunk, true);
    assert.ok(mid.heightPx < full.heightPx && mid.heightPx > 104);

    const min = computeMobileStageCollapse(160);
    assert.equal(min.isShrunk, true);
    assert.equal(min.heightPx, 104);

    const prevW = globalThis.window.innerWidth;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true });
    try {
      const { default: SculptureModal } = await loadJsxModule(
        'client/src/components/SculptureModal.jsx'
      );
      const sc = {
        id: 'sc-mob-scroll-1',
        title: 'BURGERY Brew 🍔',
        description: 'Mobile scroll review test',
        parcelId: 'GLAND-MOB01',
        parcelName: 'BURGERY Brew Land',
        lat: 37.7749,
        lng: -122.4194,
        voxelCount: 12,
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', scale: 1 }]
      };
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: sc,
          user: { id: 'owner-1' },
          onClose: () => {}
        })
      );
      const modal = view.getByTestId('sculpture-modal');
      assert.equal(modal.getAttribute('data-mobile-stage-shrunk'), 'false');
      assert.equal(view.queryByTestId('sculpture-mobile-expand-stage-btn'), null);

      const scrollBody = view.getByTestId('sculpture-scroll-body');
      Object.defineProperty(scrollBody, 'scrollTop', { value: 120, writable: true, configurable: true });
      RTL.fireEvent.scroll(scrollBody);

      assert.equal(modal.getAttribute('data-mobile-stage-shrunk'), 'true');
      const expandBtn = view.getByTestId('sculpture-mobile-expand-stage-btn');
      RTL.fireEvent.click(expandBtn);
      assert.equal(modal.getAttribute('data-mobile-stage-shrunk'), 'false');
      view.unmount();
    } finally {
      Object.defineProperty(globalThis.window, 'innerWidth', { value: prevW, configurable: true });
      globalThis.fetch = prevFetch;
    }
  });

  test('4. Fast upward phone tilt dramatically slows radial away-from-camera stroke extension', async () => {
    const { advanceFluidSprayPoint } = await loadJsxModule('shared/voxelStroke.mjs');

    const cam = { x: 0, y: 1.5, z: 0 };
    const prev = { x: 0, y: 1.5, z: -2.0 };
    // User tilts phone upward fast so raw target jumps 6 meters away into the distance (-8m Z, +3.5m Y)
    const farRaw = { x: 0, y: 3.5, z: -8.0 };

    const damped = advanceFluidSprayPoint(prev, farRaw, {
      dtMs: 16.67,
      cellStep: 0.05,
      cameraPosition: cam,
      prevPitchRad: 0.05,
      curPitchRad: 0.25 // ~11.5 deg upward flick in one frame
    });
    const undamped = advanceFluidSprayPoint(prev, farRaw, {
      dtMs: 16.67,
      cellStep: 0.05
    });

    const prevDist = Math.hypot(prev.x - cam.x, prev.y - cam.y, prev.z - cam.z);
    const dampedDist = Math.hypot(damped.x - cam.x, damped.y - cam.y, damped.z - cam.z);
    const undampedDist = Math.hypot(undamped.x - cam.x, undamped.y - cam.y, undamped.z - cam.z);

    const dampedStepAway = dampedDist - prevDist;
    const undampedStepAway = undampedDist - prevDist;
    assert.ok(
      dampedStepAway < undampedStepAway * 0.15,
      `Expected rapid upward tilt to dramatically throttle away extension (damped=${dampedStepAway.toFixed(4)}m vs undamped=${undampedStepAway.toFixed(4)}m)`
    );
    assert.ok(dampedStepAway < 0.08, `Expected tiny controlled away step, got ${dampedStepAway}`);
  });

  test('5. Two-finger side-view peek rotates cleanly around centroid, dims camera, and snaps back to zero on release', async () => {
    const {
      computeSidePeekYawRad,
      computeSidePeekTransformAroundPivot,
      stepSidePeekSnapBack
    } = await loadJsxModule('client/src/utils/drawSideViewPeek.js');

    const yawRight = computeSidePeekYawRad(180, 390);
    const yawLeft = computeSidePeekYawRad(-180, 390);
    assert.ok(yawRight > 1.2 && yawRight <= Math.PI);
    assert.ok(yawLeft < -1.2 && yawLeft >= -Math.PI);

    // Centroid pivot stays fixed in world space under any yaw
    const pivot = { x: 1.2, y: 0.4, z: -2.0 };
    const tr = computeSidePeekTransformAroundPivot(pivot, Math.PI / 2);
    const cosY = Math.cos(tr.rotY);
    const sinY = Math.sin(tr.rotY);
    const worldPivotX = tr.posX + (pivot.x * cosY + pivot.z * sinY);
    const worldPivotZ = tr.posZ + (-pivot.x * sinY + pivot.z * cosY);
    assert.ok(Math.abs(worldPivotX - pivot.x) < 1e-6);
    assert.ok(Math.abs(worldPivotZ - pivot.z) < 1e-6);

    // Snap-back decays swiftly to exact 0 within ~250ms
    let curYaw = Math.PI / 2;
    let settled = false;
    for (let i = 0; i < 20; i += 1) {
      const step = stepSidePeekSnapBack(curYaw, 16.67);
      curYaw = step.yawRad;
      settled = step.settled;
      if (settled) break;
    }
    assert.equal(settled, true);
    assert.equal(curYaw, 0);

    // ARViewportCanvas dims camera & displays side-view badge while sidePeekActive=true
    const viewportSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(viewportSrc, /draw-side-peek-camera-dim/);
    assert.match(viewportSrc, /draw-side-peek-badge/);
  });

  test('6. Haptics setting in Settings toggles tactile response & edge transparent Undo/Redo buttons appear conditionally', async () => {
    const { loadArSettings, resetArSettings, saveArSettings } = await loadJsxModule(
      'client/src/utils/arSettings.js'
    );
    const { triggerHaptic } = await loadJsxModule('client/src/utils/haptics.js');
    const { default: ArTrackingSettings } = await loadJsxModule(
      'client/src/components/ArTrackingSettings.jsx'
    );

    const vibrated = [];
    Object.defineProperty(globalThis.navigator, 'vibrate', {
      value: (pattern) => {
        vibrated.push(pattern);
        return true;
      },
      configurable: true
    });

    resetArSettings();
    assert.equal(loadArSettings().hapticsEnabled, true);
    assert.equal(triggerHaptic('undo'), true);
    assert.equal(triggerHaptic('redo'), true);
    assert.equal(vibrated.length, 2);

    // Turn OFF haptics in Settings UI -> suppresses vibration
    const settingsView = RTL.render(
      React.createElement(ArTrackingSettings, { webxrSupported: false })
    );
    const hapticSwitch = settingsView.getByTestId('setting-toggle-haptics');
    assert.equal(hapticSwitch.getAttribute('aria-checked'), 'true');

    RTL.fireEvent.click(hapticSwitch);
    assert.equal(hapticSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(loadArSettings().hapticsEnabled, false);
    assert.equal(triggerHaptic('undo'), false);
    assert.equal(vibrated.length, 2, 'Must NOT vibrate when Haptics setting is OFF');

    // Turn back ON -> fires confirmation haptic pulse
    RTL.fireEvent.click(hapticSwitch);
    assert.equal(hapticSwitch.getAttribute('aria-checked'), 'true');
    assert.equal(loadArSettings().hapticsEnabled, true);
    assert.equal(vibrated.length, 3);
    settingsView.unmount();
    saveArSettings({ hapticsEnabled: true });

    // Verify transparent left/right edge undo/redo buttons are wired conditionally in MobileStudio + CSS
    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(studioSrc, /brush\.canUndo[\s\S]*data-testid="ar-edge-undo-btn"/);
    assert.match(studioSrc, /brush\.canRedo[\s\S]*data-testid="ar-edge-redo-btn"/);
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.ar-edge-history-btn\s*\{[\s\S]*opacity:\s*0\.54/);
  });

  test('7. Mobile SculptureModal uses unified single-scroll sheet, single-line top-right header actions, and quick-jump section nav (including >25ft art)', async () => {
    const prevW = globalThis.window.innerWidth;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
    try {
      const { default: SculptureModal } = await loadJsxModule(
        'client/src/components/SculptureModal.jsx'
      );
      const largeSc = {
        id: 'sc-mob-large-1',
        title: 'Spiraling out',
        description: 'Just a little walk thru the hallway and spiraling out of control.',
        parcelId: 'GLAND-LARGE1',
        parcelName: 'Infsol, Inc. Headquarters',
        creatorSub: 'owner-1',
        creatorUsername: 'sebuh',
        lat: 34.1808,
        lng: -118.309,
        voxelCount: 420,
        baseDimensions: { width: 12.0, height: 3.0, depth: 8.5 }, // > 25 ft
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', scale: 1 }]
      };

      // Mobile (< 960px, e.g. 390px phone): unified single-scroll sheet + sticky single-line topbar + section jump nav
      Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true });
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: largeSc,
          user: { id: 'owner-1', username: 'sebuh' },
          onClose: () => {}
        })
      );

      const modal = view.getByTestId('sculpture-modal');
      assert.ok(
        modal.className.includes('is-mobile-unified-scroll'),
        'Mobile SculptureModal must use unified single-scroll layout class'
      );

      const topbar = view.getByTestId('sculpture-mobile-topbar');
      const header = view.getByTestId('sculpture-modal-header');
      const actions = view.getByTestId('sculpture-header-actions');
      assert.ok(topbar.contains(header), 'Single-line header must sit inside mobile sticky topbar');
      assert.ok(header.contains(actions), 'Top-right action buttons must sit inside header on the same row');
      assert.ok(view.getByTestId('sculpture-header-share-btn'));
      assert.ok(view.getByTestId('sculpture-modal-close-btn'));

      // Large art (> 25 ft) still renders its clean 3D map underneath inside the unified scroll flow
      const stageShell = modal.querySelector('.preview-stage-shell');
      assert.equal(stageShell?.getAttribute('data-large-art-3d-map'), 'on');

      // Quick-jump section bar gives 1-tap navigation to object sections (no Chat on objects — Land-only!)
      const nav = view.getByTestId('sculpture-section-nav');
      assert.ok(topbar.contains(nav));
      assert.ok(view.getByTestId('sculpture-nav-3d-btn'));
      assert.ok(view.getByTestId('sculpture-nav-overview-btn'));
      const modifyNavBtn = view.getByTestId('sculpture-nav-modify-btn');
      assert.equal(view.queryByTestId('sculpture-nav-chat-btn'), null);
      assert.ok(view.getByTestId('sculpture-nav-metadata-btn'));
      assert.ok(view.getByTestId('sculpture-nav-transfer-btn'));

      // Modify starts collapsed; tapping 🎛️ Modify in quick-jump nav opens it immediately
      const studioPanel = view.getByTestId('sculpture-transform-studio');
      assert.equal(studioPanel.getAttribute('data-modify-open'), 'false');
      RTL.fireEvent.click(modifyNavBtn);
      assert.equal(studioPanel.getAttribute('data-modify-open'), 'true');

      // Scrolling the unified modal card flips the 3D nav chip to ↑ 3D (expand/back-to-top) and tapping it resets scroll
      Object.defineProperty(modal, 'scrollTop', { value: 140, writable: true, configurable: true });
      RTL.fireEvent.scroll(modal);
      assert.equal(modal.getAttribute('data-mobile-stage-shrunk'), 'true');
      const backTo3dBtn = view.getByTestId('sculpture-mobile-expand-stage-btn');
      assert.match(backTo3dBtn.textContent || '', /3D/);
      RTL.fireEvent.click(backTo3dBtn);
      assert.equal(modal.getAttribute('data-mobile-stage-shrunk'), 'false');
      assert.equal(modal.scrollTop, 0);

      view.unmount();

      // Desktop (>= 960px) preserves 2-column split studio layout without mobile topbar
      Object.defineProperty(globalThis.window, 'innerWidth', { value: 1280, configurable: true });
      const desktopView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: largeSc,
          user: { id: 'owner-1', username: 'sebuh' },
          onClose: () => {}
        })
      );
      const desktopModal = desktopView.getByTestId('sculpture-modal');
      assert.ok(!desktopModal.className.includes('is-mobile-unified-scroll'));
      assert.equal(desktopView.queryByTestId('sculpture-mobile-topbar'), null);
      assert.equal(desktopView.queryByTestId('sculpture-section-nav'), null);
      desktopView.unmount();

      // CSS enforces single-line top-right header buttons & unified mobile scroll without trapped nested panes
      const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
      assert.match(css, /\.sculpture-modal-header\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
      assert.match(css, /\.sculpture-modal-top-actions\s*\{[\s\S]*?margin-left:\s*auto;[\s\S]*?flex-wrap:\s*nowrap/);
      assert.match(
        css,
        /\.modal-card\.sculpture-modal-card\.is-mobile-unified-scroll\s*\{[\s\S]*?overflow-y:\s*auto/
      );
      assert.match(
        css,
        /\.modal-card\.sculpture-modal-card\.is-mobile-unified-scroll\s+\.sculpture-modal-sticky-stage\s*\{[\s\S]*?position:\s*static;[\s\S]*?overflow:\s*visible/
      );
      assert.match(
        css,
        /\.modal-card\.sculpture-modal-card\.is-mobile-unified-scroll\s+\.sculpture-modal-scroll-body\s*\{[\s\S]*?overflow:\s*visible/
      );
    } finally {
      Object.defineProperty(globalThis.window, 'innerWidth', { value: prevW, configurable: true });
      globalThis.fetch = prevFetch;
    }
  });
});
