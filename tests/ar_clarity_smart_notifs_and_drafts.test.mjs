import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  buildSavedDraftNotification,
  isNotificationInActiveFeature,
  resolveNotificationFeatureKey
} from '../client/src/utils/notificationFeatureContext.js';
import {
  computeOnLandModelSideCue,
  computeProximitySharpness
} from '../client/src/utils/arLandGuidance.js';
import { computeApproachedLandOpacityProfile } from '../client/src/utils/arWalkingApproach.js';
import { buildLiveLandChatNotification } from '../client/src/utils/landChatHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Smart Feature Notifications, On-Land Clarity + Side Arrow & Draft Notifications', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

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
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-smart-notifs-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Pure notificationFeatureContext matches active features and builds actionable single/multi saved draft notifications', () => {
    const chatItem = { isLiveLandChat: true, parcelId: 'GLAND-TP', actionType: 'open_land_chat' };
    assert.equal(resolveNotificationFeatureKey(chatItem), 'chat:GLAND-TP');
    assert.equal(
      isNotificationInActiveFeature(chatItem, { chatParcelIds: ['gland-tp'] }),
      true
    );
    assert.equal(
      isNotificationInActiveFeature(chatItem, { chatParcelIds: ['GLAND-OTHER'] }),
      false
    );

    // No drafts -> null
    assert.equal(buildSavedDraftNotification({ cloudDrafts: [], localVoxelsCount: 0 }), null);

    // Single cloud draft -> direct "Resume & Place"
    const oneDraft = buildSavedDraftNotification({
      cloudDrafts: [
        { id: 'draft-1', title: 'Neon Palm', voxelCount: 420, updatedAt: '2026-12-02T19:00:00Z' }
      ],
      localVoxelsCount: 0
    });
    assert.ok(oneDraft);
    assert.equal(oneDraft.isDraftAlert, true);
    assert.equal(oneDraft.draftCount, 1);
    assert.equal(oneDraft.actionType, 'resume_draft');
    assert.equal(oneDraft.actionLabel, 'Resume & Place');
    assert.match(oneDraft.title, /Neon Palm/);
    assert.match(oneDraft.message, /420 blocks/);
    assert.equal(resolveNotificationFeatureKey(oneDraft), 'drafts');
    assert.equal(isNotificationInActiveFeature(oneDraft, { draftsActive: true }), true);

    // Multiple drafts -> "2 saved drafts ready" + "Resume Draft"
    const multiDrafts = buildSavedDraftNotification({
      cloudDrafts: [
        { id: 'draft-1', title: 'Neon Palm', voxelCount: 420, updatedAt: '2026-12-02T19:00:00Z' },
        { id: 'draft-2', title: 'Sunset Arch', voxelCount: 180, updatedAt: '2026-12-02T18:00:00Z' }
      ],
      localVoxelsCount: 0
    });
    assert.equal(multiDrafts.draftCount, 2);
    assert.equal(multiDrafts.actionLabel, 'Resume Draft');
    assert.match(multiDrafts.title, /2 saved drafts/);
  });

  test('2. NotificationCenter hides badge alert when user is inside that feature, shows green ✓ check on the right, remembers visit after exit, and re-alerts on new chat message', async () => {
    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/notifications')) {
        return new Response(
          JSON.stringify({ ok: true, notifications: [], unreadCount: 0, preferences: {} }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, requests: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const twinPalmsLand = {
      parcelId: 'GLAND-TP',
      displayName: 'Twin Palms',
      isInside: true,
      chatInitialized: true,
      chatMessageCount: 1,
      sculptures: [{ id: 'sc-tp-1', title: 'Portal', parcelId: 'GLAND-TP' }]
    };
    const liveChatEntry = buildLiveLandChatNotification(twinPalmsLand, {
      isDesktop: false,
      isSignedIn: true,
      cameraReady: true,
      hasLocation: true
    });

    const actions = [];
    const renderWith = (activeFeatures, liveChats = [liveChatEntry], drafts = []) =>
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'u1', username: 'bigdog' },
          variant: 'mobile',
          liveLandChats: liveChats,
          draftAlerts: drafts,
          activeFeatures,
          onAction: (a) => actions.push(a)
        },
        React.createElement(GlobalNotificationBell, { testId: 'smart-notif-bell' })
      );

    // Step A: Outside Twin Palms Chat -> badge shows 1
    const view = RTL.render(renderWith({ chatParcelIds: [] }));
    assert.equal(view.getByTestId('notif-unread-badge').textContent.trim(), '1');

    // Step B: User enters Twin Palms Chat -> badge alert immediately hides (no notification needed while there!)
    view.rerender(renderWith({ chatParcelIds: ['GLAND-TP'] }));
    assert.equal(view.queryByTestId('notif-unread-badge'), null, 'Bell badge must hide while user is inside Twin Palms Chat');

    // Open bell while inside Twin Palms Chat -> green ✓ check appears on the right, no redundant Open Chat CTA, toolbar says "All caught up"
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));
    const liveRow = view.getByTestId('notif-live-land-chat-item');
    assert.equal(liveRow.getAttribute('data-in-feature'), 'true');
    assert.equal(liveRow.getAttribute('data-feature-visited'), 'true');
    const checkEl = view.getByTestId('notif-visited-check');
    assert.ok(checkEl, 'Visited checkmark must render on the right side of the notification');
    assert.equal(checkEl.getAttribute('data-in-feature'), 'true');
    assert.equal(
      view.queryByTestId('notif-open-land-chat-btn'),
      null,
      'Redundant Open Chat button must hide while already inside Twin Palms Chat'
    );
    assert.ok(view.getByTestId('notif-popover').textContent.includes('Here now'));

    // Close popover
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));

    // Step C: User exits Twin Palms Chat (stays on land) -> bell stays quiet AND ✓ stays visible when checking Notifications, while Open Chat button returns
    view.rerender(renderWith({ chatParcelIds: [] }));
    assert.equal(view.queryByTestId('notif-unread-badge'), null, 'Bell stays quiet after visiting Twin Palms Chat');
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));
    assert.equal(view.getByTestId('notif-live-land-chat-item').getAttribute('data-feature-visited'), 'true');
    assert.ok(view.getByTestId('notif-visited-check'));
    assert.ok(view.getByTestId('notif-open-land-chat-btn'));
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));

    // Step D: Brand-new chat message arrives while NOT in chat -> re-arms alert badge cleanly!
    const updatedChatEntry = buildLiveLandChatNotification(
      { ...twinPalmsLand, chatMessageCount: 2 },
      { isDesktop: false, isSignedIn: true, cameraReady: true, hasLocation: true }
    );
    view.rerender(renderWith({ chatParcelIds: [] }, [updatedChatEntry]));
    assert.equal(view.getByTestId('notif-unread-badge').textContent.trim(), '1');

    // Step E: Saved Draft notification shows "Resume & Place →", triggers resume_draft action, and hides alert + shows ✓ when inside Drafts
    const draftNotif = buildSavedDraftNotification({
      cloudDrafts: [{ id: 'd-99', title: 'Crystal Tree', voxelCount: 312, updatedAt: '2026-12-02T19:10:00Z' }]
    });
    view.rerender(renderWith({ chatParcelIds: [], draftsActive: false }, [], [draftNotif]));
    assert.equal(view.getByTestId('notif-unread-badge').textContent.trim(), '1');
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));
    assert.ok(view.getByTestId('notif-saved-draft-item').textContent.includes('Crystal Tree'));
    const resumeBtn = view.getByTestId('notif-resume-draft-btn');
    assert.ok(resumeBtn.textContent.includes('Resume & Place'));
    RTL.fireEvent.click(resumeBtn);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].actionType, 'resume_draft');
    assert.equal(actions[0].primaryDraft.id, 'd-99');

    // Once user is inside Drafts/editing view -> badge hidden and right-side ✓ check rendered
    view.rerender(renderWith({ chatParcelIds: [], draftsActive: true }, [], [draftNotif]));
    assert.equal(view.queryByTestId('notif-unread-badge'), null);
    RTL.fireEvent.click(view.getByTestId('smart-notif-bell'));
    assert.equal(view.getByTestId('notif-saved-draft-item').getAttribute('data-in-feature'), 'true');
    assert.ok(view.getByTestId('notif-visited-check'));
    assert.equal(view.queryByTestId('notif-resume-draft-btn'), null);
    cleanup();
  });

  test('3. Standing ON a land renders full zero-haze clarity for land & models, and computeOnLandModelSideCue directs left/right only when NOT facing any model', () => {
    // 3A. Stationary on-land in Review/Preview (baseFadeMultiplier=1) at 9m across the land -> 100% crisp clarity, 0 haze!
    const onLandProfile = computeApproachedLandOpacityProfile({
      distanceMeters: 9,
      baseSharpness: computeProximitySharpness(9),
      baseFadeMultiplier: 1,
      baseWireOpacity: 0.72,
      baseWallOpacity: 0.08,
      isWalking: false,
      isApproaching: false,
      insideParcel: true,
      isPainting: false
    });
    assert.equal(onLandProfile.isOnLandClarity, true);
    assert.equal(onLandProfile.sculptureOpacity, 1);
    assert.equal(onLandProfile.sharpnessProfile.atmosphericHaze, 0);
    assert.equal(onLandProfile.sharpnessProfile.canvasBlurPx, 0);
    assert.equal(onLandProfile.sharpnessProfile.sharpness, 1);
    assert.ok(onLandProfile.prismWireOpacity >= 0.94);
    assert.ok(onLandProfile.prismWallOpacity >= 0.14);

    // 3B. computeOnLandModelSideCue with Three.js PerspectiveCamera facing -Z
    const cam = new THREE.PerspectiveCamera(60, 0.5, 0.1, 120);
    cam.position.set(0, 1.6, 0);
    cam.lookAt(0, 1.6, -5);
    cam.updateMatrixWorld();

    // Model off to the right (+X = 5, Z = -1) -> side: 'right', facingAnyModel: false
    const rightRes = computeOnLandModelSideCue({
      camera: cam,
      models: [{ sculptureId: 'm1', title: 'Palm Portal', worldPosition: { x: 5, y: 1.5, z: -1 }, distanceMeters: 5.1 }]
    });
    assert.equal(rightRes.hasModels, true);
    assert.equal(rightRes.facingAnyModel, false);
    assert.equal(rightRes.cue.side, 'right');
    assert.equal(rightRes.cue.sculptureId, 'm1');

    // Model off to the left (-X = -5, Z = -1) -> side: 'left', facingAnyModel: false
    const leftRes = computeOnLandModelSideCue({
      camera: cam,
      models: [{ sculptureId: 'm2', title: 'Neon Arch', worldPosition: { x: -5, y: 1.5, z: -1 }, distanceMeters: 5.1 }]
    });
    assert.equal(leftRes.hasModels, true);
    assert.equal(leftRes.facingAnyModel, false);
    assert.equal(leftRes.cue.side, 'left');

    // User turns to face model (straight ahead Z = -4) -> facingAnyModel: true, cue: null!
    const facingRes = computeOnLandModelSideCue({
      camera: cam,
      models: [
        { sculptureId: 'm1', title: 'Palm Portal', worldPosition: { x: 5, y: 1.5, z: -1 }, distanceMeters: 5.1 },
        { sculptureId: 'm3', title: 'Center Cube', worldPosition: { x: 0.2, y: 1.5, z: -4 }, distanceMeters: 4 }
      ]
    });
    assert.equal(facingRes.hasModels, true);
    assert.equal(facingRes.facingAnyModel, true);
    assert.equal(facingRes.cue, null);
  });

  test('4. AROnLandModelArrow renders side arrow when off-screen, auto-hides temporarily, hides immediately when facing model, and MobileStudio removed the bottom AR Preview floater tip', async () => {
    const { default: AROnLandModelArrow } = await loadJsxModule(
      'client/src/components/studio/AROnLandModelArrow.jsx'
    );

    const cueOffRight = {
      parcelId: 'GLAND-TP',
      hasModels: true,
      facingAnyModel: false,
      cue: { side: 'right', sculptureId: 'm1', title: 'Portal', modelCount: 3, turnDegrees: 78 }
    };
    const cueFacing = {
      parcelId: 'GLAND-TP',
      hasModels: true,
      facingAnyModel: true,
      cue: null
    };

    // Renders right side arrow
    const view = RTL.render(
      React.createElement(AROnLandModelArrow, {
        modelCue: cueOffRight,
        landName: 'Twin Palms',
        visibleDurationMs: 220
      })
    );
    const arrow = view.getByTestId('ar-on-land-model-arrow');
    assert.equal(arrow.getAttribute('data-side'), 'right');
    assert.ok(arrow.textContent.includes('3 artworks'));
    assert.ok(arrow.textContent.includes('Turn right'));

    // Immediately hides when user faces a model
    view.rerender(
      React.createElement(AROnLandModelArrow, {
        modelCue: cueFacing,
        landName: 'Twin Palms',
        visibleDurationMs: 220
      })
    );
    assert.equal(Boolean(view.queryByTestId('ar-on-land-model-arrow')), false);

    // Re-arms when user pans away again, then auto-hides after temporary duration!
    view.rerender(
      React.createElement(AROnLandModelArrow, {
        modelCue: { ...cueOffRight, cue: { ...cueOffRight.cue, side: 'left' } },
        landName: 'Twin Palms',
        visibleDurationMs: 220
      })
    );
    assert.equal(view.getByTestId('ar-on-land-model-arrow').getAttribute('data-side'), 'left');
    await RTL.waitFor(
      () => {
        assert.equal(Boolean(view.queryByTestId('ar-on-land-model-arrow')), false);
      },
      { timeout: 1500 }
    );
    cleanup();

    // Verify bottom AR Preview + draft floater tip is completely removed from MobileStudio
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
    assert.ok(
      !mobileSrc.includes('nearby sculptures + your draft'),
      'Bottom AR Preview + your draft floater tip must be removed from MobileStudio.jsx'
    );
    assert.ok(mobileSrc.includes('buildSavedDraftNotification'));
    assert.ok(mobileSrc.includes('AROnLandModelArrow'));
    assert.ok(mobileSrc.includes('activeFeatures={activeNotificationFeatures}'));
  });
});
