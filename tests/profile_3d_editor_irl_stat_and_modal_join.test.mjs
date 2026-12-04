import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { validateProfileImage } from '../shared/profileRules.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

function makeRichProfilePayload({
  username = 'studio_artist',
  bio = 'Sculpting AR portals worldwide',
  landsVisitedIrl = 4,
  actionCount = 12,
  avatarImage = '',
  headerImage = '',
  sculptures = [],
  snapshots = []
} = {}) {
  return {
    isPrivate: false,
    profile: {
      id: 'u-studio-1',
      userNumber: 19,
      userNumberLabel: '#0019',
      username,
      displayName: `@${username}`,
      bio,
      picture: '',
      avatarImage,
      headerImage,
      walletAddress: '0x2222222222222222222222222222222222222222',
      accountType: 'human',
      joinedAt: '2026-10-01T00:00:00.000Z',
      profilePublic: true,
      isPrivate: false,
      profileUrl: `https://spray.land/?u=${username}`
    },
    stats: {
      landCount: 2,
      sculptureCount: sculptures.length,
      activeListingCount: 0,
      questCount: 1,
      landsVisitedIrl,
      actionCount,
      snapshotCount: snapshots.length,
      totalBlocks: 256,
      awakenedLands: 2,
      totalXp: 750
    },
    lands: [],
    sculptures,
    listings: [],
    quests: [],
    actions: [],
    snapshots,
    snapshotStatus: {
      eligible: true,
      hasVisitedLand: true,
      hasMadeArtOnLand: true,
      optedIn: true,
      autoMintCount: snapshots.length,
      maxAutoMints: 10,
      remainingAutoMints: Math.max(0, 10 - snapshots.length),
      collectionName: 'SPRAY.LAND Camera Snapshots',
      collectionSymbol: 'SSNAP',
      royaltySplit: '5% Platform · 3% Land Steward · 2% Human Pool'
    }
  };
}

describe('Seamless MODEL+LAND Join, Profile IRL Visits Stat & 3D/Snapshot Profile Media Editor', () => {
  const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-profile-3d-test-'));
  let srv;
  let baseUrl;
  let dbHandle;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.profile-3d-ui-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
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
        userAgent: 'jsdom',
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      }
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');

    process.env.GRAFFILAND_DB_PATH = path.join(tmpDbDir, 'profile3d.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDbDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

    const { createAppServer } = await import('../server/index.mjs');
    const { getDb } = await import('../server/db.mjs');
    const created = createAppServer();
    srv = created.server;
    dbHandle = getDb();
    await new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${srv.address().port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(async () => {
    await new Promise((resolve) => srv?.close(resolve));
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
    try {
      fs.rmSync(tmpDbDir, { recursive: true, force: true });
    } catch {
      // Windows SQLite WAL handle may release on exit
    }
  });

  test('MODEL and LAND map displays join seamlessly with zero gap and no inner rounded corners', () => {
    const stylesCss = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const viewerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureViewer3D.jsx'),
      'utf8'
    );
    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );

    // 1. SculptureModal passes seamlessBottom={showModelView3dMap} to SculptureViewer3D
    assert.match(
      modalSrc,
      /seamlessBottom=\{showModelView3dMap\}/,
      'SculptureModal must pass seamlessBottom={showModelView3dMap} into SculptureViewer3D'
    );

    // 2. SculptureViewer3D strips bottom border-radius & bottom border when seamlessBottom is true
    assert.match(
      viewerSrc,
      /seamlessBottom\s*\?\s*'12px 12px 0 0'\s*:\s*12/,
      'SculptureViewer3D must remove the two bottom corners when seamlessBottom is active'
    );
    assert.match(
      viewerSrc,
      /data-seamless-bottom=\{seamlessBottom \? 'true' : 'false'\}/,
      'SculptureViewer3D should expose data-seamless-bottom attribute'
    );

    // 3. CSS removes the vertical gap and inner corner radii between MODEL and LAND map
    const joinedBlockMatch = stylesCss.match(
      /\.preview-stage-shell\.has-large-art-3d-map\s*\{[\s\S]*?\}/
    );
    assert.ok(joinedBlockMatch, 'CSS must define .preview-stage-shell.has-large-art-3d-map');
    assert.match(joinedBlockMatch[0], /gap:\s*0;/, 'MODEL and LAND map container must have gap: 0');

    const viewerSeamMatch = stylesCss.match(
      /\.preview-stage-shell\.has-large-art-3d-map\s+\.sculpture-viewer-wrap[\s\S]*?\{[\s\S]*?\}/
    );
    assert.ok(viewerSeamMatch, 'CSS must define MODEL viewer seam rule');
    assert.match(viewerSeamMatch[0], /border-bottom-left-radius:\s*0/);
    assert.match(viewerSeamMatch[0], /border-bottom-right-radius:\s*0/);

    const landMapMatch = stylesCss.match(/\.sculpture-large-art-3d-map-wrap\s*\{[\s\S]*?\}/);
    assert.ok(landMapMatch, 'CSS must define .sculpture-large-art-3d-map-wrap');
    assert.match(landMapMatch[0], /border-top-left-radius:\s*0/);
    assert.match(landMapMatch[0], /border-top-right-radius:\s*0/);
  });

  test('validateProfileImage accepts same-origin snapshot & media URLs while blocking SVG/XSS/SSRF', () => {
    assert.equal(
      validateProfileImage('/api/snapshots/snap_123/image', { kind: 'avatar' }).ok,
      true,
      'Same-origin snapshot image path must be allowed for avatar'
    );
    assert.equal(
      validateProfileImage('/api/snapshots/snap_123/image', { kind: 'header' }).ok,
      true,
      'Same-origin snapshot image path must be allowed for header banner'
    );
    assert.equal(
      validateProfileImage('/api/media/profile/u1_avatar.webp', { kind: 'avatar' }).ok,
      true,
      'Same-origin offloaded R2 media path must be allowed'
    );
    assert.equal(
      validateProfileImage('/api/snapshots/../secret.png', { kind: 'avatar' }).ok,
      false,
      'Path traversal must be blocked'
    );
    assert.equal(
      validateProfileImage('/api/media/bad.svg', { kind: 'header' }).ok,
      false,
      'SVG relative path must be blocked'
    );
    assert.equal(
      validateProfileImage('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', { kind: 'header' }).ok,
      false
    );
    assert.equal(
      validateProfileImage('https://127.0.0.1/ssrf.png', { kind: 'avatar' }).ok,
      false
    );
  });

  test('Backend tracks distinct Lands Visited IRL and supports updating every editable profile field', async () => {
    // 1. Authenticate user and complete onboarding username
    const auth = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        devProfile: { email: 'irl.tester@spray.land', name: 'IRL Tester' }
      })
    }).then((r) => r.json());
    assert.ok(auth.token, 'Expected auth token');
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${auth.token}`
    };

    const onboard = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        username: 'irl_walker',
        bio: 'Initial artist bio'
      })
    }).then((r) => r.json());
    assert.equal(onboard.profile.username, 'irl_walker');
    assert.equal(onboard.profile.bio, 'Initial artist bio');

    // 2. Seed distinct IRL land visits (and a remote visit that MUST NOT count toward IRL)
    const now = new Date().toISOString();
    const viewerKey = `u:${auth.user.id}`;
    dbHandle
      .prepare(
        `INSERT INTO land_view_events (parcel_id, viewer_key, view_type, last_counted_at)
         VALUES (?, ?, ?, ?)`
      )
      .run('GLAND-9Q8YYK8Q', viewerKey, 'in_person', now);
    dbHandle
      .prepare(
        `INSERT INTO land_view_events (parcel_id, viewer_key, view_type, last_counted_at)
         VALUES (?, ?, ?, ?)`
      )
      .run('GLAND-9Q8YYK9R', viewerKey, 'in_person', now);
    dbHandle
      .prepare(
        `INSERT INTO land_view_events (parcel_id, viewer_key, view_type, last_counted_at)
         VALUES (?, ?, ?, ?)`
      )
      .run('GLAND-REMOTE01', viewerKey, 'remote', now);
    dbHandle
      .prepare(
        `INSERT INTO user_snapshot_prefs (user_sub, visited_land_at, visited_parcel_id, updated_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(auth.user.id, now, 'GLAND-9Q8YYKAA', now);

    // 3. Update Banner, Bio Image (from snapshot URL + data URL), Bio, and Public Profile WITHOUT resending username
    const patchMedia = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        bio: 'Updated bio with 3D render',
        avatarImage: TINY_PNG_DATA_URL,
        headerImage: '/api/snapshots/snap_irl_01/image',
        profilePublic: false
      })
    }).then((r) => r.json());
    assert.equal(patchMedia.profile.bio, 'Updated bio with 3D render');
    assert.equal(patchMedia.profile.avatarImage, TINY_PNG_DATA_URL);
    assert.equal(patchMedia.profile.headerImage, '/api/snapshots/snap_irl_01/image');
    assert.equal(patchMedia.profile.profilePublic, false);
    assert.equal(
      patchMedia.stats.landsVisitedIrl,
      3,
      'landsVisitedIrl must count 3 distinct IRL parcels and ignore remote views'
    );

    // 4. Clear Bio completely and re-enable Public Profile + preset header
    const patchClear = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        bio: '',
        headerImage: 'preset:neon-skyline',
        profilePublic: true
      })
    }).then((r) => r.json());
    assert.equal(patchClear.profile.bio, '', 'Clearing bio must persist as empty string');
    assert.equal(patchClear.profile.headerImage, 'preset:neon-skyline');
    assert.equal(patchClear.profile.profilePublic, true);

    // 5. Re-fetch public profile and verify everything persisted cleanly
    const fetched = await fetch(`${baseUrl}/api/profiles/irl_walker`, { headers }).then((r) =>
      r.json()
    );
    assert.equal(fetched.profile.bio, '');
    assert.equal(fetched.profile.avatarImage, TINY_PNG_DATA_URL);
    assert.equal(fetched.profile.headerImage, 'preset:neon-skyline');
    assert.equal(fetched.stats.landsVisitedIrl, 3);
  });

  test('ProfileModal displays Lands Visited IRL directly to the left of Actions', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const user = { id: 'u-studio-1', username: 'studio_artist' };

    const { getByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'studio_artist',
        user,
        onClose: () => {},
        fetchProfileFn: async () =>
          makeRichProfilePayload({
            landsVisitedIrl: 7,
            actionCount: 14
          })
      })
    );

    await RTL.waitFor(() => {
      assert.ok(getByTestId('profile-stat-lands-visited-irl'));
    });

    const irlBox = getByTestId('profile-stat-lands-visited-irl');
    const actionsBox = getByTestId('profile-stat-actions');
    const irlVal = getByTestId('profile-stat-lands-visited-irl-val');

    assert.equal(irlVal.textContent, '7');
    assert.match(irlBox.textContent || '', /Lands Visited IRL/i);
    assert.equal(
      irlBox.nextElementSibling,
      actionsBox,
      'Lands Visited IRL stat box must be positioned directly to the left of Actions'
    );
  });

  test('ProfileModal allows editing Bio/Banner/Bio Image via 3D object angle editor, saved snapshots, and image/presets without blocking on username', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const user = { id: 'u-studio-1', username: 'studio_artist', bio: 'Old bio' };

    const placedSculptures = [
      {
        id: 'sc-dragon-1',
        title: 'Neon Voxel Dragon',
        parcelId: 'GLAND-9Q8YYK8Q',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4' },
          { x: 1, y: 1, z: 0, color: '#ff2a85' },
          { x: 0, y: 2, z: 1, color: '#ffd166' }
        ],
        voxelCount: 3,
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    ];
    const savedSnapshots = [
      {
        id: 'snap-sunset-1',
        landName: 'Twin Palms',
        modelName: 'Neon Voxel Dragon',
        imageUrl: '/api/snapshots/snap-sunset-1/image',
        thumbUrl: TINY_PNG_DATA_URL
      }
    ];

    const savedPayloads = [];
    const currentState = makeRichProfilePayload({
      username: 'studio_artist',
      bio: 'Old bio',
      sculptures: placedSculptures,
      snapshots: savedSnapshots
    });

    const { getByTestId, getByLabelText, queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'studio_artist',
        user,
        onClose: () => {},
        fetchProfileFn: async () => currentState,
        saveProfileFn: async (payload) => {
          savedPayloads.push(payload);
          const nextProfile = {
            ...currentState.profile,
            bio: payload.bio !== undefined ? payload.bio : currentState.profile.bio,
            avatarImage:
              payload.avatarImage !== undefined
                ? payload.avatarImage
                : currentState.profile.avatarImage,
            headerImage:
              payload.headerImage !== undefined
                ? payload.headerImage
                : currentState.profile.headerImage
          };
          return {
            ...currentState,
            profile: nextProfile,
            user: { ...user, ...nextProfile }
          };
        }
      })
    );

    await RTL.waitFor(() => {
      assert.ok(getByTestId('profile-edit-btn'));
    });

    // Open Edit Profile
    RTL.fireEvent.click(getByTestId('profile-edit-btn'));
    await RTL.waitFor(() => {
      assert.ok(getByTestId('profile-edit-form'));
    });

    // 1. Choose a placed 3D object for Bio Image -> orient angle -> render HD (512x512)
    RTL.fireEvent.click(getByTestId('profile-avatar-tab-objects'));
    RTL.fireEvent.click(getByTestId('profile-avatar-pick-object-sc-dragon-1'));

    const avatarEditor = getByTestId('profile-3d-angle-editor');
    assert.equal(avatarEditor.getAttribute('data-target-kind'), 'avatar');
    assert.equal(avatarEditor.getAttribute('data-render-dims'), '512x512');

    // Change direction via preset button and fine yaw slider
    RTL.fireEvent.click(getByTestId('profile-3d-dir-side'));
    assert.equal(avatarEditor.getAttribute('data-yaw-deg'), '90');
    RTL.fireEvent.change(getByTestId('profile-3d-yaw-slider'), { target: { value: '125' } });
    assert.equal(avatarEditor.getAttribute('data-yaw-deg'), '125');

    // Render HD and apply to Bio Image
    RTL.fireEvent.click(getByTestId('profile-3d-render-apply-btn'));
    await RTL.waitFor(() => {
      assert.equal(queryByTestId('profile-3d-angle-editor'), null);
    });
    assert.ok(
      getByTestId('profile-banner-avatar-img').getAttribute('src')?.startsWith('data:image/'),
      'Rendered HD 3D image must immediately preview as the Bio Image'
    );

    // 2. Choose a placed 3D object for Profile Banner -> orient angle -> render HD (1200x400)
    RTL.fireEvent.click(getByTestId('profile-header-tab-objects'));
    RTL.fireEvent.click(getByTestId('profile-header-pick-object-sc-dragon-1'));

    const headerEditor = getByTestId('profile-3d-angle-editor');
    assert.equal(headerEditor.getAttribute('data-target-kind'), 'header');
    assert.equal(headerEditor.getAttribute('data-render-dims'), '1200x400');

    RTL.fireEvent.click(getByTestId('profile-3d-dir-three-quarter-l'));
    assert.equal(headerEditor.getAttribute('data-yaw-deg'), '-38');
    RTL.fireEvent.click(getByTestId('profile-3d-render-apply-btn'));
    await RTL.waitFor(() => {
      assert.equal(queryByTestId('profile-3d-angle-editor'), null);
    });
    assert.ok(
      getByTestId('profile-banner-bg-img').getAttribute('src')?.startsWith('data:image/'),
      'Rendered HD 3D banner must immediately preview in the profile header'
    );

    // 3. Edit Bio and Save WITHOUT modifying username
    const bioField = getByLabelText('Bio');
    RTL.fireEvent.change(bioField, { target: { value: 'Fresh bio with 3D avatar & banner!' } });
    const saveBtn = getByTestId('profile-save-btn');
    assert.equal(saveBtn.disabled, false, 'Save Profile button must be enabled');
    RTL.fireEvent.click(saveBtn);

    await RTL.waitFor(() => {
      assert.equal(savedPayloads.length, 1);
    });
    assert.equal(
      savedPayloads[0].username,
      undefined,
      'Unchanged username must not be sent in PATCH payload'
    );
    assert.equal(savedPayloads[0].bio, 'Fresh bio with 3D avatar & banner!');
    assert.ok(savedPayloads[0].avatarImage.startsWith('data:image/'));
    assert.ok(savedPayloads[0].headerImage.startsWith('data:image/'));

    // 4. Re-open Edit Profile and test selecting a Saved Camera Snapshot for BOTH Bio Image and Banner
    RTL.fireEvent.click(getByTestId('profile-edit-btn'));
    await RTL.waitFor(() => {
      assert.ok(getByTestId('profile-edit-form'));
    });

    RTL.fireEvent.click(getByTestId('profile-avatar-tab-snapshots'));
    RTL.fireEvent.click(getByTestId('profile-avatar-pick-snapshot-snap-sunset-1'));
    await RTL.waitFor(() => {
      assert.equal(
        getByTestId('profile-banner-avatar-img').getAttribute('src'),
        '/api/snapshots/snap-sunset-1/image'
      );
    });

    RTL.fireEvent.click(getByTestId('profile-header-tab-snapshots'));
    RTL.fireEvent.click(getByTestId('profile-header-pick-snapshot-snap-sunset-1'));
    await RTL.waitFor(() => {
      assert.equal(
        getByTestId('profile-banner-bg-img').getAttribute('src'),
        '/api/snapshots/snap-sunset-1/image'
      );
    });

    // Also verify traditional image upload/URL controls remain present on Image tabs
    RTL.fireEvent.click(getByTestId('profile-avatar-tab-upload'));
    assert.ok(getByLabelText('Bio image URL'), 'Bio image URL input must still be available');
    assert.ok(getByTestId('profile-avatar-file-input'), 'Avatar upload file input must remain');

    RTL.fireEvent.click(getByTestId('profile-header-tab-upload'));
    assert.ok(getByLabelText('Profile header URL'), 'Header URL input must still be available');
    assert.ok(getByTestId('profile-header-file-input'), 'Header upload file input must remain');

    // Save the snapshot-selected Avatar & Banner
    RTL.fireEvent.click(getByTestId('profile-save-btn'));
    await RTL.waitFor(() => {
      assert.equal(savedPayloads.length, 2);
    });
    assert.equal(savedPayloads[1].avatarImage, '/api/snapshots/snap-sunset-1/image');
    assert.equal(savedPayloads[1].headerImage, '/api/snapshots/snap-sunset-1/image');
  });
});
