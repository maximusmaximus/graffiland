import assert from 'node:assert/strict';
import fs from 'node:fs';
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
import { computeProfileFeatureScore } from '../shared/profileRules.mjs';
import {
  buildGeneratedChangelogFromCommits,
  humanizeCommitRecord
} from '../scripts/sync-feature-changelog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe("Dynamic Feature Rating, new.spray.land What's New Hub & Icon-Only Link Buttons", () => {
  let dom;
  let tmpDir;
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
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  after(() => {
    try {
      RTL?.cleanup?.();
    } catch {
      // ignore
    }
    try {
      dom?.window?.close?.();
    } catch {
      // ignore
    }
    try {
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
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
  });
});
