import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

const ROOT = path.resolve(process.cwd());

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('SPRAY.LAND Logo Click -> Main View of Recent Items & Map', () => {
  test('DesktopHub top-nav logo is a clickable button wired to handleReturnToMainMapView', () => {
    const src = readSrc('client/src/components/DesktopHub.jsx');

    // Brand mark in desktop-nav must be an interactive button with accessible label & testid
    assert.match(
      src,
      /<button[\s\S]*?data-testid="desktop-brand-home-btn"[\s\S]*?onClick=\{handleReturnToMainMapView\}[\s\S]*?<BrandLogo variant="mark"/,
      'Desktop top-nav logo must be a clickable button calling handleReturnToMainMapView'
    );

    // handleReturnToMainMapView must reset to main recent items list + map, exit draw mode,
    // close open views/modals, restore & un-expand sidebar, clear search/selection, reset map, and clean URL
    const fnStart = src.indexOf('const handleReturnToMainMapView = () => {');
    assert.ok(fnStart > 0, 'Expected handleReturnToMainMapView in DesktopHub.jsx');
    const fnBody = src.slice(fnStart, fnStart + 2800);

    assert.match(fnBody, /setSidebarTab\('list'\)/);
    assert.match(fnBody, /setDrawMode\(false\)/);
    assert.match(fnBody, /setSidebarSearchQuery\(''\)/);
    assert.match(fnBody, /updateSelectedLandParcelId\(''\)/);
    assert.match(fnBody, /setVisitedParcel\(null\)/);
    assert.match(fnBody, /setSelected\(null\)/);
    assert.match(fnBody, /setProfileHandle\(''\)/);
    assert.match(fnBody, /setLandManageOpen\(false\)/);
    assert.match(fnBody, /setGovernanceOpen\(false\)/);
    assert.match(fnBody, /setActivitiesOpen\(false\)/);
    assert.match(fnBody, /setPairOpen\(false\)/);
    assert.match(fnBody, /setInfoOpen\(false\)/);
    assert.match(fnBody, /setArchiveOpen\(false\)/);
    assert.match(fnBody, /restoreDesktopWin\(SIDEBAR_WINDOW_ID\)/);
    assert.match(fnBody, /setExpandedDesktopWin\(SIDEBAR_WINDOW_ID,\s*false\)/);
    assert.match(fnBody, /setMapHomeResetTrigger\(/);
    assert.match(fnBody, /refreshData\(\)/);
    assert.match(fnBody, /window\.history\.replaceState\(\{\},\s*'',\s*'\/'\)/);

    // MapView3D receives homeResetTrigger
    assert.match(src, /homeResetTrigger=\{mapHomeResetTrigger\}/);

    // Pre-existing ?open=recent / ?open=map URL handler must set valid 'list' tab (never invalid 'explore')
    assert.doesNotMatch(src, /setSidebarTab\('explore'\)/);
    assert.match(
      src,
      /target === 'recent' \|\| target === 'map' \|\| target === 'explore'[\s\S]*?setSidebarTab\('list'\)/
    );
  });

  test('MapView3D handles homeResetTrigger by clearing region search and refitting closest lands', () => {
    const src = readSrc('client/src/components/MapView3D.jsx');
    assert.match(src, /homeResetTrigger\s*=\s*0/);
    const idx = src.indexOf('lastHomeResetTriggerRef');
    assert.ok(idx > 0, 'Expected homeResetTrigger effect in MapView3D.jsx');
    const block = src.slice(idx, idx + 700);
    assert.match(block, /handleClearActiveRegion\(\)/);
    assert.match(block, /setSearchQuery\(''\)/);
    assert.match(block, /setSearchOpen\(false\)/);
    assert.match(block, /handleFitClosestLandsRef\.current\?\.\(\)/);
  });

  test('Modal header logos (Guide & Terms, Land Archive) and standalone pages (DAO Guide, What\'s New) return to main recent items map', () => {
    const infoSrc = readSrc('client/src/components/InfoTermsModal.jsx');
    const archiveSrc = readSrc('client/src/components/LandArchiveModal.jsx');
    const desktopSrc = readSrc('client/src/components/DesktopHub.jsx');
    const mobileSrc = readSrc('client/src/components/MobileStudio.jsx');
    const daoSrc = readSrc('client/src/components/DaoGuidePage.jsx');
    const wnSrc = readSrc('client/src/components/WhatsNewPage.jsx');
    const cssSrc = readSrc('client/src/styles.css');

    assert.match(infoSrc, /data-testid="info-brand-home-btn"/);
    assert.match(infoSrc, /onGoHome \? onGoHome\(\) : onClose\?\.\(\)/);
    assert.match(archiveSrc, /data-testid="archive-brand-home-btn"/);
    assert.match(archiveSrc, /onGoHome \? onGoHome\(\) : onClose\?\.\(\)/);

    assert.match(desktopSrc, /<InfoTermsModal[\s\S]*?onGoHome=\{handleReturnToMainMapView\}/);
    assert.match(desktopSrc, /<LandArchiveModal[\s\S]*?onGoHome=\{handleReturnToMainMapView\}/);

    assert.match(mobileSrc, /<InfoTermsModal[\s\S]*?onGoHome=\{[\s\S]*?ar\.openAreaMap[\s\S]*?setAreaFilterMode\('recent'\)/);
    assert.match(mobileSrc, /<LandArchiveModal[\s\S]*?onGoHome=\{[\s\S]*?ar\.openAreaMap[\s\S]*?setAreaFilterMode\('recent'\)/);

    assert.match(daoSrc, /href="\/\?open=recent"[\s\S]*?data-testid="dao-guide-brand-home-link"/);
    assert.match(wnSrc, /buildAppFeatureClickthroughUrl\('\/\?open=recent'\)/);
    assert.match(wnSrc, /data-testid="whats-new-brand-home-link"/);

    assert.match(cssSrc, /\.desktop-nav \.desktop-brand-home-btn/);
    assert.match(cssSrc, /\.modal-brand-home-btn/);
  });

  test('Desktop top-bar logo stays clickable above full-screen overlays (Profile, Land Management, Plot Visit, Governance, Snapshots, Gallery Lightbox)', () => {
    const desktopSrc = readSrc('client/src/components/DesktopHub.jsx');
    const lightboxSrc = readSrc('client/src/components/SnapshotLightboxModal.jsx');
    const cssSrc = readSrc('client/src/styles.css');

    // DesktopHub tracks active overlays, syncs --desktop-nav-h, and elevates .desktop-nav
    assert.match(desktopSrc, /const desktopNavRef = useRef\(null\)/);
    assert.match(desktopSrc, /<header ref=\{desktopNavRef\} className="desktop-nav">/);
    assert.match(desktopSrc, /hasActiveDesktopOverlay/);
    assert.match(desktopSrc, /has-workspace-overlay/);
    assert.match(desktopSrc, /data-desktop-nav-open/);
    assert.match(desktopSrc, /--desktop-nav-h/);
    assert.match(desktopSrc, /data-desktop-overlay-open/);

    // Clicking Mint Land or Leaderboard from persistent top nav docks blocking overlays
    assert.match(desktopSrc, /const dockVisibleBlockingModals = useCallback/);
    assert.match(desktopSrc, /function openMintLandMode\(\)\s*\{\s*dockVisibleBlockingModals\(\);/);
    assert.match(desktopSrc, /function switchSidebarTab\(nextTab\)\s*\{\s*dockVisibleBlockingModals\(\);/);

    // Gallery SnapshotLightboxModal wires bottom-left SPRAY.LAND logo to return home
    assert.match(desktopSrc, /<SnapshotLightboxModal[\s\S]*?onGoHome=\{handleReturnToMainMapView\}/);
    assert.match(lightboxSrc, /data-testid="snapshot-lightbox-logo"[\s\S]*?onClick=\{\(\) => onGoHome\(\)\}/);

    // CSS elevates .desktop-nav to match bottom dock (10460) and frames all overlays cleanly below --desktop-nav-h
    assert.match(cssSrc, /\.desktop-shell\.has-workspace-overlay\s*>\s*\.desktop-nav\s*\{[\s\S]*?z-index:\s*10460;/);
    assert.match(
      cssSrc,
      /\.desktop-shell \.desktop-win-slot > \.modal-backdrop,[\s\S]*?\.desktop-shell \.desktop-win-slot > \.plot-visit-shell\.is-desktop,[\s\S]*?:root\[data-desktop-nav-open='true'\] \.desktop-snapshot-modal-backdrop,[\s\S]*?:root\[data-desktop-nav-open='true'\] \.notif-portal-backdrop\.is-desktop-win-expanded\s*\{[\s\S]*?top:\s*var\(--desktop-nav-h,\s*61px\);/
    );
    assert.match(
      cssSrc,
      /\.modal-card\.land-mgmt-modal\.is-desktop-workspace\s*\{[\s\S]*?height:\s*calc\(100dvh - var\(--desktop-nav-h,\s*0px\) - var\(--desktop-dock-h,\s*0px\)\)\s*!important;/
    );
    assert.match(
      cssSrc,
      /\.notif-popover\.is-desktop-win-expanded\s*\{[\s\S]*?inset:\s*calc\(var\(--desktop-nav-h,\s*0px\) \+ 12px\)/
    );
  });

  test('Clicking logo while hiding unsaved Mint Land drafts shows a gentle saved-drafts toast with 1-click Resume Drafts action', () => {
    const desktopSrc = readSrc('client/src/components/DesktopHub.jsx');
    const fnStart = desktopSrc.indexOf('const handleReturnToMainMapView = () => {');
    assert.ok(fnStart > 0, 'Expected handleReturnToMainMapView in DesktopHub.jsx');
    const fnBody = desktopSrc.slice(fnStart, fnStart + 2800);

    // Must check draftParcelsRawRef.current length & active Mint Land state without deleting drafts
    assert.match(fnBody, /draftParcelsRawRef\.current/);
    assert.match(fnBody, /wasHidingMintDrafts/);
    assert.doesNotMatch(fnBody, /setDraftParcelsRaw\(\[\]\)/);

    // Must emit gentle info toast with clear title, count, and Resume Drafts -> openMintLandMode()
    assert.match(fnBody, /notifySettingsSaved\(/);
    assert.match(fnBody, /tone:\s*'info'/);
    assert.match(fnBody, /title:\s*'Mint Land Drafts Saved'/);
    assert.match(fnBody, /actionLabel:\s*'Resume Drafts'/);
    assert.match(fnBody, /actionType:\s*'resume_mint_drafts'/);
    assert.match(fnBody, /openMintLandMode\(\)/);
  });
});
