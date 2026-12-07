import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  allocateMilestonePoints,
  buildAppFeatureClickthroughUrl,
  buildWhatsNewUrl,
  getAllProfileFeatureMilestones,
  getWhatsNewChangelogEntries
} from '../shared/featureCatalog.mjs';
import { injectOgMetaIntoSpaHtml } from '../shared/landOgImage.mjs';
import { computeProfileFeatureScore } from '../shared/profileRules.mjs';
import { normalizeTriedFeatureIds } from '../shared/profileService.mjs';
import {
  buildGeneratedChangelogFromCommits,
  humanizeCommitRecord
} from '../scripts/sync-feature-changelog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe("Dynamic Feature Rating, new.spray.land What's New Hub & Icon-Only Link Buttons", () => {
  let dom;
  let tmpDir;
  let dbTmpDir;
  let srv;
  let baseUrl;
  let React;
  let RTL;
  const loadedModules = new Map();

  async function loadJsxModule(relPath) {
    if (loadedModules.has(relPath)) return loadedModules.get(relPath);
    const outFile = path.join(tmpDir, `${relPath.replace(/[^a-z0-9]+/gi, '_')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      packages: 'external',
      outfile: outFile,
      plugins: [
        {
          name: 'stub-assets-and-css',
          setup(build) {
            build.onResolve({ filter: /(\?url|\.css|\.svg|\.png)$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-asset'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
              contents: 'export default "/stub-asset.svg";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    const mod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
    loadedModules.set(relPath, mod);
    return mod;
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-whats-new-'));
    dbTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-whats-new-db-'));
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://new.spray.land/#score=53&done=profile_setup,own_land,publish_art'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');

    process.env.GRAFFILAND_DB_PATH = path.join(dbTmpDir, 'whats-new.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(dbTmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    srv = server;
    await new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${srv.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try {
      RTL?.cleanup?.();
    } catch {
      // ignore
    }
    try {
      await new Promise((resolve) => (srv ? srv.close(resolve) : resolve()));
    } catch {
      // ignore
    }
    try {
      dom?.window?.close?.();
    } catch {
      // ignore
    }
    for (const dir of [tmpDir, dbTmpDir]) {
      try {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  test('Feature Rating includes governance & interactive features, sums to 100, and drops when new features launch', () => {
    const milestones = getAllProfileFeatureMilestones();
    assert.ok(milestones.length >= 19, `Expected >= 19 active features, got ${milestones.length}`);
    const totalPts = milestones.reduce((acc, m) => acc + m.points, 0);
    assert.equal(totalPts, 100, 'Allocated points must always sum to exactly 100');

    const ids = new Set(milestones.map((m) => m.id));
    for (const required of [
      'gov_dao',
      'gov_proposal_vote',
      'interactive_activity',
      'interactive_triggers',
      'physical_keys',
      'land_transport',
      'live_land_chat',
      'camera_snapshot',
      'push_alerts'
    ]) {
      assert.ok(ids.has(required), `Missing required milestone: ${required}`);
    }

    // Legacy "100/100" user who ONLY completed the original 10 core features now drops below 100!
    const legacyMaxed = computeProfileFeatureScore({
      profile: { username: 'veteran', bio: 'OG creator' },
      stats: {
        landCount: 3,
        sculptureCount: 5,
        totalBlocks: 120,
        awakenedLands: 1,
        activeListingCount: 1,
        questCount: 1
      },
      lands: [{ customName: 'Home Plaza', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      lastViewed: [{ parcelId: 'GLAND-1' }]
    });
    assert.equal(legacyMaxed.completedCount, 10);
    assert.ok(
      legacyMaxed.score >= 45 && legacyMaxed.score < 65,
      `Legacy 10-feature user should drop below 100 when new features exist, got ${legacyMaxed.score}`
    );
    assert.ok(legacyMaxed.newUncompletedCount >= 9);

    // Completing all 19 reaches exactly 100/100
    const allStats = {
      landCount: 3,
      sculptureCount: 5,
      totalBlocks: 120,
      awakenedLands: 1,
      activeListingCount: 1,
      questCount: 1,
      snapshotCount: 2,
      daoCount: 1,
      govProposalCount: 2,
      activityCount: 1,
      triggerOrLinkCount: 1,
      physicalKeyCount: 1,
      transportCount: 1,
      chatMessageCount: 3,
      browserPushEnabled: true
    };
    const fullScore = computeProfileFeatureScore({
      profile: { username: 'veteran', bio: 'OG creator' },
      stats: allStats,
      lands: [{ customName: 'Home Plaza', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      lastViewed: [{ parcelId: 'GLAND-1' }],
      extraMilestones: []
    });
    assert.equal(fullScore.score, 100);
    assert.equal(fullScore.newUncompletedCount, 0);

    // Adding a brand-new merged auto-release milestone immediately drops the 100/100 user below 100!
    const afterNewRelease = computeProfileFeatureScore({
      profile: { username: 'veteran', bio: 'OG creator' },
      stats: allStats,
      lands: [{ customName: 'Home Plaza', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      lastViewed: [{ parcelId: 'GLAND-1' }],
      extraMilestones: [
        {
          id: 'feat_pr_400',
          label: 'Portal Teleporter',
          tip: 'Try hopping between connected Lands!',
          isNew: true,
          isAutoRelease: true
        }
      ]
    });
    assert.ok(
      afterNewRelease.score <= 99 && afterNewRelease.score >= 90,
      `Expected score to drop below 100 after new release, got ${afterNewRelease.score}`
    );
    assert.equal(afterNewRelease.nextToTry[0]?.id, 'feat_pr_400');

    // Trying that auto-release restores 100/100!
    const restored = computeProfileFeatureScore({
      profile: { username: 'veteran', bio: 'OG creator' },
      stats: allStats,
      lands: [{ customName: 'Home Plaza', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      localActions: [{ type: 'tried_feature', featureId: 'feat_pr_400' }],
      lastViewed: [{ parcelId: 'GLAND-1' }],
      extraMilestones: [
        {
          id: 'feat_pr_400',
          label: 'Portal Teleporter',
          tip: 'Try hopping between connected Lands!',
          isNew: true,
          isAutoRelease: true
        }
      ]
    });
    assert.equal(restored.score, 100);

    // Apportionment sanity across arbitrary sizes
    for (const n of [1, 7, 13, 19, 27, 42]) {
      const alloc = allocateMilestonePoints(Array.from({ length: n }, (_, i) => ({ id: `m${i}` })));
      assert.equal(alloc.reduce((s, x) => s + x.points, 0), 100);
    }
  });

  test('Auto-sync script humanizes merged PR commits with zero technical jargon and builds new milestones', () => {
    // Skips internal chore/ci/test commits and PRs <= baseline
    assert.equal(humanizeCommitRecord({ sha: 'aaa', date: '2026-12-07', subject: 'chore(ci): bump eslint (#320)' }), null);
    assert.equal(humanizeCommitRecord({ sha: 'bbb', date: '2026-12-06', subject: 'feat(ui): older feature (#308)' }), null);

    const parsed = humanizeCommitRecord({
      sha: 'abc12345',
      date: '2026-12-07',
      subject: 'feat(governance): add instant DAO ballot polls with parcel rewards (#315)'
    });
    assert.ok(parsed?.entry);
    assert.ok(parsed?.milestone);
    assert.equal(parsed.entry.category, 'governance');
    assert.equal(parsed.entry.emoji, '🏛️');
    assert.doesNotMatch(parsed.entry.title, /feat\(|#315|\bPR\b|parcel/i);
    assert.doesNotMatch(parsed.entry.summary, /#315|D1|SQLite|JSDOM/i);
    assert.match(parsed.entry.ctaPath, /\/\?open=governance&tried=feat_pr_315$/);
    assert.equal(parsed.milestone.id, 'feat_pr_315');
    assert.equal(parsed.milestone.isAutoRelease, true);

    const batch = buildGeneratedChangelogFromCommits([
      { sha: '111', date: '2026-12-07', subject: 'feat(activities): add musical dance floor game (#316)' },
      { sha: '222', date: '2026-12-07', subject: 'fix(ui): smoother map zoom animation (#317)' },
      { sha: '333', date: '2026-12-07', subject: 'test: stabilize playwright flakes (#318)' }
    ]);
    assert.equal(batch.autoEntries.length, 2);
    assert.equal(batch.autoMilestones.length, 1, 'Only feat commits create new score milestones');
    assert.equal(batch.autoMilestones[0].id, 'feat_pr_316');

    // URL helpers keep production pointed at new.spray.land and localhost at /new (privacy-safe hash)
    assert.equal(
      buildWhatsNewUrl({ hostname: 'spray.land', origin: 'https://spray.land', score: 53, completedIds: ['own_land'] }),
      'https://new.spray.land/#score=53&done=own_land'
    );
    assert.equal(
      buildWhatsNewUrl({ hostname: 'localhost', origin: 'http://localhost:5173', score: 53, completedIds: ['own_land'] }),
      'http://localhost:5173/new/#score=53&done=own_land'
    );
    assert.equal(
      buildAppFeatureClickthroughUrl('/?open=governance', { hostname: 'new.spray.land' }),
      'https://spray.land/?open=governance'
    );

    // Every curated changelog entry uses clean plain English (no dev jargon)
    const curated = getWhatsNewChangelogEntries();
    assert.ok(curated.length >= 12);
    for (const e of curated) {
      assert.doesNotMatch(`${e.title} ${e.summary}`, /\b(SQLite|JSDOM|esbuild|JSON-RPC|wrangler|D1 migration|PR #\d+)\b/i);
    }
  });

  test('WhatsNewPage renders personalized score, visual previews, category filters, click-through links & icon-only 🔗 buttons', async () => {
    const { default: WhatsNewPage } = await loadJsxModule('client/src/components/WhatsNewPage.jsx');
    const copied = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: async (t) => copied.push(t) },
      configurable: true
    });

    const view = RTL.render(React.createElement(WhatsNewPage));
    assert.ok(view.getByTestId('whats-new-page'));
    assert.match(view.getByTestId('whats-new-checklist').textContent, /53\/100/);

    // Direct interactive click-through to governance on https://spray.land
    const govLink = view.getByTestId('whats-new-try-gov_dao');
    assert.equal(govLink.getAttribute('href'), 'https://spray.land/?open=governance');

    // Category filter narrows to Governance drops
    const allCount = view.getAllByTestId('whats-new-drop-card').length;
    RTL.fireEvent.click(view.getByTestId('whats-new-cat-governance'));
    const govCount = view.getAllByTestId('whats-new-drop-card').length;
    assert.ok(govCount >= 2 && govCount < allCount);

    // Copy link buttons are icon-only (no visible text label) with descriptive alt & aria-label
    const copyPageBtn = view.getByTestId('whats-new-copy-page-btn');
    assert.equal(copyPageBtn.textContent.trim(), '');
    assert.ok(copyPageBtn.getAttribute('aria-label')?.includes('Copy link'));
    assert.ok(copyPageBtn.querySelector('img')?.getAttribute('alt')?.includes('Copy link'));

    await RTL.act(async () => {
      RTL.fireEvent.click(copyPageBtn);
    });
    assert.equal(copied[0], 'https://new.spray.land/');
    assert.equal(copyPageBtn.textContent.trim(), '✓');
    RTL.cleanup();
  });

  test('ProfileModal, LandOgPreviewCard, LandQrCodePopover & wrangler.toml wire icon-only links and new.spray.land domain', () => {
    const profileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ProfileModal.jsx'), 'utf8');
    assert.match(profileSrc, /data-testid="profile-feature-info-link"/);
    assert.doesNotMatch(profileSrc, />Public Land Link</);
    assert.doesNotMatch(profileSrc, />Public Listing Link</);
    assert.doesNotMatch(profileSrc, />↗ Link</);
    assert.doesNotMatch(profileSrc, />↗ Listing</);
    assert.doesNotMatch(profileSrc, /'Copy Link'/);

    const wrangler = fs.readFileSync(path.join(ROOT, 'worker/wrangler.toml'), 'utf8');
    assert.match(wrangler, /pattern\s*=\s*"new\.spray\.land",\s*custom_domain\s*=\s*true/);

    const buildPages = fs.readFileSync(path.join(ROOT, 'scripts/build-pages.mjs'), 'utf8');
    assert.match(buildPages, /sync-feature-changelog\.mjs --write/);

    // Compact What's New shortcut badges are wired in both Desktop & Mobile menus (opening in a new tab)
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    assert.match(desktopSrc, /data-testid="desktop-whats-new-btn"/);
    assert.match(desktopSrc, /href=\{buildWhatsNewUrl\(\)\}/);
    assert.match(desktopSrc, /target="_blank"\s+rel="noopener noreferrer"[\s\S]{0,160}desktop-whats-new-btn/);

    const mobileHudSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/StudioHudTopBar.jsx'),
      'utf8'
    );
    assert.match(mobileHudSrc, /data-testid="mobile-whats-new-btn"/);
    assert.match(mobileHudSrc, /href=\{buildWhatsNewUrl\(\)\}/);
    assert.match(mobileHudSrc, /target="_blank"\s+rel="noopener noreferrer"[\s\S]{0,160}mobile-whats-new-btn/);

    // Canary workflow applies the 0023 user_tried_features D1 migration
    const canarySrc = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');
    assert.match(canarySrc, /0023_user_tried_features\.sql/);
  });

  test('POST /api/profile/tried-features syncs auto-releases across devices and rejects spoofing DB milestones', async () => {
    // Rejects unauthenticated requests
    const unauth = await fetch(`${baseUrl}/api/profile/tried-features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ featureIds: ['feat_pr_401'] })
    });
    assert.equal(unauth.status, 401);

    // normalizeTriedFeatureIds deduplicates, lowercases & drops invalid inputs
    assert.deepEqual(
      normalizeTriedFeatureIds(['FEAT_PR_309', 'feat_pr_309', '../bad', 'x', 'valid-id_2', 'has space']),
      ['feat_pr_309', 'valid-id_2']
    );

    const auth = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devProfile: { email: 'syncer@graffiland.test', name: 'Sync Artist' } })
    }).then((r) => r.json());
    assert.ok(auth.token);

    await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({ username: 'sync_artist', bio: 'Cross-device explorer' })
    });

    // Save valid + duplicate + invalid IDs, including attempting to spoof a DB-backed milestone ('gov_dao')
    const saveRes = await fetch(`${baseUrl}/api/profile/tried-features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        featureIds: ['FEAT_PR_401', 'feat_pr_401', 'gov_dao', 'bad id!!', '../escape'],
        source: 'whats_new'
      })
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.ok, true);
    assert.ok(saved.triedFeatureIds.includes('feat_pr_401'));
    assert.equal(saved.triedFeatureIds.filter((x) => x === 'feat_pr_401').length, 1);
    assert.ok(!saved.triedFeatureIds.some((x) => x.includes('escape') || x.includes('bad')));

    // Verify GET /api/profiles/:handle returns persisted triedFeatureIds for a brand-new device
    const pub = await fetch(`${baseUrl}/api/profiles/sync_artist`).then((r) => r.json());
    assert.ok(Array.isArray(pub.triedFeatureIds));
    assert.ok(pub.triedFeatureIds.includes('feat_pr_401'));
    assert.equal(pub.stats.triedFeatureCount, pub.triedFeatureIds.length);

    // Also verify GET /api/profile/me returns triedFeatureIds
    const me = await fetch(`${baseUrl}/api/profile/me`, {
      headers: { Authorization: `Bearer ${auth.token}` }
    }).then((r) => r.json());
    assert.ok(me.triedFeatureIds.includes('feat_pr_401'));

    // Second device (localActions: []) reaches 100/100 using synced triedFeatureIds
    const autoExtra = [
      { id: 'feat_pr_401', label: 'Synced Feature', tip: 'Try it!', isNew: true, isAutoRelease: true }
    ];
    const secondDeviceMax = computeProfileFeatureScore({
      profile: { username: 'sync_artist', bio: 'Cross-device explorer' },
      stats: {
        landCount: 1,
        sculptureCount: 1,
        totalBlocks: 60,
        awakenedLands: 1,
        activeListingCount: 1,
        questCount: 1,
        snapshotCount: 1,
        daoCount: 1,
        govProposalCount: 1,
        activityCount: 1,
        triggerOrLinkCount: 1,
        physicalKeyCount: 1,
        transportCount: 1,
        chatMessageCount: 1,
        browserPushEnabled: true
      },
      lands: [{ customName: 'Home', stewardStatus: 'awakened' }],
      sculptures: [{ modelType: 'custom-3d' }],
      actions: [{ type: 'signed_action' }],
      localActions: [],
      triedFeatureIds: pub.triedFeatureIds,
      lastViewed: [{ parcelId: 'GLAND-1' }],
      extraMilestones: autoExtra
    });
    assert.equal(secondDeviceMax.score, 100);

    // Even though 'gov_dao' was posted in triedFeatureIds, DB-backed gov_dao MUST stay incomplete when daoCount === 0!
    const spoofCheck = computeProfileFeatureScore({
      profile: { username: 'sync_artist', bio: 'Cross-device explorer' },
      stats: { daoCount: 0 },
      localActions: [],
      triedFeatureIds: pub.triedFeatureIds,
      extraMilestones: autoExtra
    });
    assert.ok(
      !spoofCheck.completed.some((m) => m.id === 'gov_dao'),
      'DB-backed gov_dao milestone must never be spoofed via triedFeatureIds'
    );
    assert.ok(
      spoofCheck.completed.some((m) => m.id === 'feat_pr_401'),
      'Auto-release milestone should unlock via synced triedFeatureIds'
    );
  });

  test('new.spray.land SSR OG meta rewrite & hyphenated/domain title capitalization work cleanly', () => {
    const baseHtml =
      '<!doctype html><html><head><title>SPRAY.LAND — Make 3D Art in the Real World</title>' +
      '<meta property="og:title" content="SPRAY.LAND" />' +
      '<meta property="og:url" content="https://spray.land/" /></head><body></body></html>';
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /ogTitle:\s*"What's New on SPRAY\.LAND ✨"/);
    assert.match(workerSrc, /targetAppUrl:\s*'https:\/\/new\.spray\.land\/'/);

    const rewritten = injectOgMetaIntoSpaHtml(baseHtml, {
      ogTitle: "What's New on SPRAY.LAND ✨",
      ogDescription: 'Explore all 20 interactive features on SPRAY.LAND.',
      ogImageUrl: 'https://spray.land/og-image.png',
      ogImageAlt: "What's New on SPRAY.LAND",
      targetAppUrl: 'https://new.spray.land/',
      sharePageUrl: 'https://new.spray.land/'
    });
    assert.match(rewritten, /<title>What(?:'|&#39;)s New on SPRAY\.LAND ✨<\/title>/);
    assert.match(rewritten, /property="og:title" content="What(?:'|&#39;)s New on SPRAY\.LAND ✨"/);
    assert.match(rewritten, /property="og:url" content="https:\/\/new\.spray\.land\/"/);
    assert.doesNotMatch(rewritten, /Make 3D Art in the Real World/);

    const polished = humanizeCommitRecord({
      sha: '4335bcda',
      date: '2026-12-06',
      subject: 'feat(profile): dynamic 19-feature rating, new.spray.land visual hub, auto-sync (#309)'
    });
    assert.ok(polished?.entry);
    assert.match(polished.entry.title, /19-Feature/);
    assert.match(polished.entry.title, /\bnew\.spray\.land\b/);
    assert.match(polished.entry.title, /Auto-Sync/);
  });

  test('StudioHudTopBar shows mobile What’s New gold dot only for unseen releases and clears it on view', async () => {
    const {
      WHATS_NEW_SEEN_STORAGE_KEY,
      getSeenWhatsNewReleaseId,
      hasUnseenWhatsNewRelease,
      markWhatsNewReleaseSeen
    } = await loadJsxModule('client/src/utils/whatsNewSeen.js');
    const { getLatestWhatsNewReleaseId } = await import('../shared/featureCatalog.mjs');
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );

    const latestId = getLatestWhatsNewReleaseId();
    assert.ok(latestId, 'Expected a non-empty latest What’s New release ID');

    // Pure helper checks: empty guard, unseen -> seen -> newer release drops
    globalThis.localStorage.removeItem(WHATS_NEW_SEEN_STORAGE_KEY);
    assert.equal(hasUnseenWhatsNewRelease(''), false);
    assert.equal(hasUnseenWhatsNewRelease(latestId), true);
    markWhatsNewReleaseSeen(latestId);
    assert.equal(getSeenWhatsNewReleaseId(), latestId);
    assert.equal(hasUnseenWhatsNewRelease(latestId), false);
    assert.equal(
      hasUnseenWhatsNewRelease('drop_pr_future_999'),
      true,
      'Gold dot must reappear when a newer release drops'
    );

    // 1. Fresh user sees the gold dot on StudioHudTopBar
    globalThis.localStorage.removeItem(WHATS_NEW_SEEN_STORAGE_KEY);
    const props = {
      user: null,
      mode: 'explore',
      onOpenInfo: () => {},
      onOpenGovernance: () => {},
      togglePairHub: () => {},
      pendingCount: 0,
      isPaired: false,
      pairHubOpen: false
    };
    const view = RTL.render(React.createElement(StudioHudTopBar, props));
    const btn = view.getByTestId('mobile-whats-new-btn');
    assert.equal(btn.tagName, 'A');
    assert.equal(btn.getAttribute('href'), 'https://new.spray.land');
    assert.equal(btn.getAttribute('target'), '_blank');
    assert.equal(btn.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(btn.textContent.trim(), '', 'Mobile What’s New button stays compact icon-only');
    assert.ok(btn.getAttribute('aria-label')?.includes("What's New"));
    assert.ok(btn.querySelector('img')?.getAttribute('alt')?.includes("What's New"));
    assert.equal(btn.getAttribute('data-has-unseen'), '1');
    assert.ok(view.getByTestId('mobile-whats-new-dot'));
    assert.equal(btn.classList.contains('is-seen'), false);

    // 2. Clicking the button clears the dot immediately & saves latestId
    await RTL.act(async () => {
      RTL.fireEvent.click(btn);
    });
    assert.equal(view.queryByTestId('mobile-whats-new-dot'), null);
    assert.equal(btn.getAttribute('data-has-unseen'), '0');
    assert.equal(btn.classList.contains('is-seen'), true);
    assert.equal(globalThis.localStorage.getItem(WHATS_NEW_SEEN_STORAGE_KEY), latestId);
    RTL.cleanup();

    // 3. Remounting stays cleared across reloads while on the same release
    const remount = RTL.render(React.createElement(StudioHudTopBar, props));
    assert.equal(remount.queryByTestId('mobile-whats-new-dot'), null);
    assert.equal(remount.getByTestId('mobile-whats-new-btn').getAttribute('data-has-unseen'), '0');
    RTL.cleanup();

    // 4. An older stored release ID (new release dropped) shows the dot again,
    //    and viewing from another link (e.g. ProfileModal `i`) clears it live via same-tab event!
    globalThis.localStorage.setItem(WHATS_NEW_SEEN_STORAGE_KEY, 'drop_pr_older_100');
    const afterDrop = RTL.render(React.createElement(StudioHudTopBar, props));
    assert.ok(afterDrop.getByTestId('mobile-whats-new-dot'));
    assert.equal(afterDrop.getByTestId('mobile-whats-new-btn').getAttribute('data-has-unseen'), '1');
    await RTL.act(async () => {
      markWhatsNewReleaseSeen();
    });
    assert.equal(afterDrop.queryByTestId('mobile-whats-new-dot'), null);
    assert.equal(afterDrop.getByTestId('mobile-whats-new-btn').getAttribute('data-has-unseen'), '0');
    RTL.cleanup();
  });
});
