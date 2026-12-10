import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import DirectLinkIntroOverlay from './components/DirectLinkIntroOverlay.jsx';
import FirstVisitWelcomeOverlay from './components/FirstVisitWelcomeOverlay.jsx';
import GoogleLoginGate from './components/GoogleLoginGate.jsx';
import LaunchSplashOverlay from './components/LaunchSplashOverlay.jsx';
import MobilePortraitLockOverlay from './components/MobilePortraitLockOverlay.jsx';
import SecurityNoticeBar from './components/SecurityNoticeBar.jsx';
import SettingsSavedToast from './components/SettingsSavedToast.jsx';
import ShareHubModal from './components/ShareHubModal.jsx';
import SprayCanPendingLoader from './components/SprayCanPendingLoader.jsx';
import UsernameOnboardingModal from './components/UsernameOnboardingModal.jsx';
import { api, getStoredToken, setStoredToken } from './utils/api.js';
import { setDefaultChainContext } from './utils/chainLinks.js';
import {
  DIRECT_LINK_INTRO_SEEN_KEY,
  loadBoolPreference,
  saveBoolPreference,
  TUTORIAL_SEEN_KEY,
  WELCOME_OVERLAY_SEEN_KEY
} from './utils/clipboard.js';
import {
  isMobileDevice,
  probeCameraHardware,
  shouldAutoFallbackToDesktopExplorer
} from './utils/device.js';
import {
  detectClientTelemetryEnv,
  installTelemetryLifecycleListeners,
  trackTelemetryEvent
} from './utils/clientTelemetry.js';
import { notifySettingsSaved } from './utils/toastNotice.js';
import { installDesktopMapPinchZoom } from './utils/desktopMapPinchZoom.js';
import {
  createEngagementTimer,
  DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS,
  isInAppBrowser,
  parseDirectLinkTarget,
  shouldDeferDirectLinkOnboarding
} from './utils/directLinkOnboarding.js';
import {
  installMobileViewportLock,
  isMobileLandscapeOrientation,
  syncPortraitLockClass
} from './utils/mobilePortraitLock.js';
import { installWebMcpTools } from './utils/webMcpBridge.js';
import { setDetectedRegionCountry } from './utils/measurementUnits.js';
import { loadUserActionHistory, recordUserAction } from './utils/userHistory.js';
import { markWhatsNewReleaseSeen } from './utils/whatsNewSeen.js';

const DesktopHub = lazy(() => import('./components/DesktopHub.jsx'));
const MobileStudio = lazy(() => import('./components/MobileStudio.jsx'));
const WhatsNewPage = lazy(() => import('./components/WhatsNewPage.jsx'));
const DaoGuidePage = lazy(() => import('./components/DaoGuidePage.jsx'));
const SnapshotPage = lazy(() => import('./components/SnapshotPage.jsx'));

export function isSnapshotLocation(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc) return false;
  const host = String(loc.hostname || '').trim().toLowerCase();
  const pathname = String(loc.pathname || '').trim().toLowerCase();
  if (host === 'snapshot.spray.land' || host.startsWith('snapshot.')) return true;
  if (pathname === '/snapshot' || pathname === '/snapshot/') return true;
  return false;
}

export function isDaoGuideLocation(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc) return false;
  const pathname = String(loc.pathname || '').trim().toLowerCase();
  return (
    pathname === '/dao' ||
    pathname === '/dao/' ||
    pathname === '/dao-guide' ||
    pathname === '/dao-guide/'
  );
}

export function isWhatsNewLocation(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc) return false;
  const host = String(loc.hostname || '').trim().toLowerCase();
  const pathname = String(loc.pathname || '').trim().toLowerCase();
  if (host === 'new.spray.land' || host.startsWith('new.')) return true;
  if (pathname === '/new' || pathname === '/new/' || pathname === '/whats-new' || pathname === '/whats-new/') {
    return true;
  }
  return false;
}

function isDirectLinkLocation() {
  try {
    return parseDirectLinkTarget(window.location.search, window.location.pathname).isDirectLink;
  } catch {
    return false;
  }
}

export default function App() {
  const isWhatsNew = useMemo(() => isWhatsNewLocation(), []);
  const isDaoGuide = useMemo(() => isDaoGuideLocation(), []);
  const isSnapshotHub = useMemo(() => isSnapshotLocation(), []);
  const isStandaloneGuide = isWhatsNew || isDaoGuide || isSnapshotHub;
  const [config, setConfig] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => !isStandaloneGuide);
  const [isMobile, setIsMobile] = useState(() => isMobileDevice());
  const [forcedDesktopExplorer, setForcedDesktopExplorer] = useState(false);
  const wasMobileRef = useRef(isMobile);
  const syncedTriedFeaturesRef = useRef(new Set());
  const effectiveMobile = isMobile && !forcedDesktopExplorer;
  const [isLandscapeLocked, setIsLandscapeLocked] = useState(() =>
    isMobileDevice() ? isMobileLandscapeOrientation() : false
  );
  const initialDirectLinkRef = useRef(isDirectLinkLocation());
  const [welcomeOpen, setWelcomeOpen] = useState(() => {
    if (isStandaloneGuide || initialDirectLinkRef.current || isInAppBrowser()) {
      return false;
    }
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('open')) return false;
    } catch {
      // ignore
    }
    return !loadBoolPreference(WELCOME_OVERLAY_SEEN_KEY, false);
  });
  // Direct shared land/model links ALWAYS show the interactive 3D land/model FIRST — never
  // immediately block the preview. In native browsers, onboarding appears after 30s of engagement.
  const [directIntroOpen, setDirectIntroOpen] = useState(false);
  const [directIntroTriggered, setDirectIntroTriggered] = useState(false);
  const [directLoginOpen, setDirectLoginOpen] = useState(false);
  const [desktopAction, setDesktopAction] = useState(null);
  const [mobileOnboardingAction, setMobileOnboardingAction] = useState(null);
  const mobileActivateSensorsRef = useRef(null);

  useEffect(() => {
    const syncViewportState = () => {
      const detectedMobile = isMobileDevice();
      if (detectedMobile) wasMobileRef.current = true;
      const mobile = detectedMobile || wasMobileRef.current;
      setIsMobile(mobile);
      const locked = mobile ? syncPortraitLockClass(window, document) : false;
      setIsLandscapeLocked(locked);
    };
    syncViewportState();
    window.addEventListener('resize', syncViewportState);
    window.addEventListener('orientationchange', syncViewportState);
    window.visualViewport?.addEventListener?.('resize', syncViewportState);
    const screenOrient = window.screen?.orientation;
    screenOrient?.addEventListener?.('change', syncViewportState);
    const landscapeMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(orientation: landscape)')
        : null;
    landscapeMq?.addEventListener?.('change', syncViewportState);
    return () => {
      window.removeEventListener('resize', syncViewportState);
      window.removeEventListener('orientationchange', syncViewportState);
      window.visualViewport?.removeEventListener?.('resize', syncViewportState);
      screenOrient?.removeEventListener?.('change', syncViewportState);
      landscapeMq?.removeEventListener?.('change', syncViewportState);
    };
  }, []);

  useEffect(() => {
    if (isStandaloneGuide) return undefined;
    if (effectiveMobile) {
      return installMobileViewportLock();
    }
    return installDesktopMapPinchZoom();
  }, [effectiveMobile, isStandaloneGuide]);

  useEffect(() => {
    if (isStandaloneGuide) return;
    const validIdRe = /^[a-z0-9][a-z0-9_-]{1,47}$/;
    let urlTried = '';
    try {
      const sp = new URLSearchParams(window.location.search);
      const rawTried = String(sp.get('tried') || '').trim().toLowerCase();
      if (rawTried && validIdRe.test(rawTried)) {
        urlTried = rawTried;
        markWhatsNewReleaseSeen();
        recordUserAction(user?.id || 'guest', {
          type: 'tried_feature',
          featureId: rawTried,
          icon: '✨',
          title: 'Explored new feature',
          detail: rawTried
        });
      }
    } catch {
      // ignore
    }

    const uid = String(user?.id || '').trim();
    if (!uid || typeof api?.recordTriedFeatures !== 'function') return;

    try {
      const sessionKey = `graffiland_synced_tried_v1:${uid}`;
      const previouslySynced = new Set();
      try {
        const savedRaw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(sessionKey) : null;
        const parsed = savedRaw ? JSON.parse(savedRaw) : [];
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            const clean = String(id || '').trim().toLowerCase();
            if (clean) previouslySynced.add(clean);
          }
        }
      } catch {
        // ignore storage restrictions
      }

      const candidateSet = new Set();
      if (urlTried) candidateSet.add(urlTried);
      for (const scope of [uid, 'guest']) {
        const rows = loadUserActionHistory(scope);
        for (const act of Array.isArray(rows) ? rows : []) {
          if (act?.type !== 'tried_feature') continue;
          const id = String(act?.featureId || act?.detail || '').trim().toLowerCase();
          if (id && validIdRe.test(id)) candidateSet.add(id);
        }
      }

      const pending = [];
      for (const id of candidateSet) {
        const refKey = `${uid}:${id}`;
        if (previouslySynced.has(id) || syncedTriedFeaturesRef.current.has(refKey)) continue;
        syncedTriedFeaturesRef.current.add(refKey);
        pending.push(id);
      }
      if (pending.length === 0) return;

      Promise.resolve(api.recordTriedFeatures(pending, 'whats_new'))
        .then((res) => {
          try {
            if (typeof sessionStorage === 'undefined') return;
            const merged = new Set([...previouslySynced, ...pending]);
            if (Array.isArray(res?.triedFeatureIds)) {
              for (const id of res.triedFeatureIds) {
                const clean = String(id || '').trim().toLowerCase();
                if (clean) merged.add(clean);
              }
            }
            sessionStorage.setItem(sessionKey, JSON.stringify([...merged].slice(0, 200)));
          } catch {
            // ignore storage errors
          }
        })
        .catch(() => {
          for (const id of pending) {
            syncedTriedFeaturesRef.current.delete(`${uid}:${id}`);
          }
        });
    } catch {
      // ignore
    }
  }, [isStandaloneGuide, user?.id]);

  useEffect(() => installWebMcpTools(), []);

  // Install privacy-safe telemetry lifecycle listeners (beacon flush on pagehide/background)
  // and probe camera hardware at boot to auto-route camera-less touch laptops to Desktop 3D Explorer.
  useEffect(() => {
    const cleanupLifecycle = installTelemetryLifecycleListeners();
    let cancelled = false;
    probeCameraHardware().then((hw) => {
      if (cancelled) return;
      const env = detectClientTelemetryEnv();
      const autoFallback = shouldAutoFallbackToDesktopExplorer({
        isMobile: isMobileDevice(),
        videoInputCount: hw.videoInputCount,
        hasLikelyRearCamera: hw.hasLikelyRearCamera
      });
      if (autoFallback) {
        setForcedDesktopExplorer(true);
        notifySettingsSaved('No rear camera detected — opened 3D World Explorer & QR Pair.');
      }
      const routedMode = autoFallback
        ? 'desktop_fallback_no_rear_cam'
        : isMobileDevice()
          ? 'ar_canvas'
          : 'desktop_explorer';
      trackTelemetryEvent('session_hardware_cap', {
        ...env,
        has_rear_cam: hw.hasLikelyRearCamera === true,
        video_input_count: hw.videoInputCount ?? -1,
        routed_mode: routedMode
      });
    });
    return () => {
      cancelled = true;
      cleanupLifecycle();
    };
  }, []);

  // When a logged-out visitor opens a direct link to a land or 3D model in a native browser,
  // let them immediately view & explore the 3D land/model first, then show onboarding after
  // 30 seconds of active engagement (never auto-pop inside in-app WebView previews).
  useEffect(() => {
    if (loading || user || welcomeOpen || directIntroOpen || directIntroTriggered || directLoginOpen) {
      return undefined;
    }
    const policy = shouldDeferDirectLinkOnboarding({
      isDirectLink: initialDirectLinkRef.current,
      isLoggedIn: Boolean(user),
      hasSeenIntro: loadBoolPreference(DIRECT_LINK_INTRO_SEEN_KEY, false)
    });
    if (!policy.scheduleAfterEngagement) {
      return undefined;
    }
    const customDelay =
      typeof window !== 'undefined' &&
      Number.isFinite(Number(window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS)) &&
      Number(window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS) >= 0
        ? Number(window.__SPRAYLAND_DIRECT_ONBOARDING_DELAY_MS)
        : DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS;

    const timer = createEngagementTimer({
      thresholdMs: customDelay,
      onComplete: () => {
        if (loadBoolPreference(DIRECT_LINK_INTRO_SEEN_KEY, false)) return;
        setDirectIntroTriggered(true);
        setDirectIntroOpen(true);
      }
    });
    timer.start();
    return () => {
      timer.stop();
    };
  }, [loading, user, welcomeOpen, directIntroOpen, directIntroTriggered, directLoginOpen]);

  useEffect(() => {
    if (isStandaloneGuide) return undefined;
    let active = true;
    async function boot() {
      try {
        const cfg = await api.getConfig();
        if (!active) return;
        if (cfg?.visitorCountry) {
          setDetectedRegionCountry(cfg.visitorCountry);
        }
        setDefaultChainContext(cfg);
        setConfig(cfg);

        if (getStoredToken()) {
          try {
            const me = await api.me();
            if (active) {
              setUser(me.user);
              if (me.user) setDirectIntroOpen(false);
            }
          } catch (err) {
            // Only discard the stored JWT on a genuine HTTP 401; transient 503/network glitches
            // during deploys or brief D1 overload must not log the user out silently.
            if (Number(err?.status) === 401) {
              setStoredToken('');
            }
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    boot();
    return () => {
      active = false;
    };
  }, [isStandaloneGuide]);

  // Keep auth state synchronized if the user signs out in another browser tab
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStorage = (ev) => {
      if (ev?.key !== 'graffiland_jwt') return;
      if (!ev.newValue) {
        setUser(null);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function handleLogout() {
    setStoredToken('');
    setUser(null);
  }

  const lazyFallback = (
    <div className="app-boot-loading-fallback" role="status" aria-live="polite">
      <div className="land-models-loading-card">
        <div className="land-models-loading-orbit" aria-hidden="true">
          <span className="land-models-loading-pulse" />
          <SprayCanPendingLoader size={56} testId="app-boot-spray-loader" />
        </div>
        <div className="land-models-loading-meta is-always-visible">
          <span className="land-models-loading-text">
            Loading SPRAY.LAND
            <span className="land-models-loading-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </span>
          <span className="land-models-loading-bar" aria-hidden="true" />
        </div>
      </div>
    </div>
  );

  function dismissWelcome(dontShowAgain = true) {
    if (dontShowAgain) {
      saveBoolPreference(WELCOME_OVERLAY_SEEN_KEY, true);
    }
    if (isMobile) {
      saveBoolPreference(TUTORIAL_SEEN_KEY, true);
    }
    setWelcomeOpen(false);
  }

  function dismissDirectIntro() {
    saveBoolPreference(DIRECT_LINK_INTRO_SEEN_KEY, true);
    setDirectIntroOpen(false);
  }

  const onboardingModal =
    user && user.needsUsernameOnboarding ? (
      <UsernameOnboardingModal
        user={user}
        onComplete={(updatedUser) => setUser(updatedUser)}
        onLogout={handleLogout}
      />
    ) : null;

  const showDirectIntro = directIntroOpen && !user && !welcomeOpen && !onboardingModal;

  const welcomeOverlay = welcomeOpen ? (
    <FirstVisitWelcomeOverlay
      isMobile={effectiveMobile}
      onExplore={dismissWelcome}
      onSkipToMap={(dontShow) => {
        dismissWelcome(dontShow);
        if (effectiveMobile) {
          setMobileOnboardingAction({ type: 'skip_to_map', ts: Date.now() });
        }
      }}
      onActivateSensors={(dontShow) => {
        if (effectiveMobile) {
          // Invoke synchronously inside click gesture so iOS/Android preserve user activation
          // for DeviceOrientationEvent.requestPermission(), Camera, and GPS prompts.
          mobileActivateSensorsRef.current?.();
        }
        dismissWelcome(dontShow);
      }}
      onConnectAgent={(dontShow) => {
        dismissWelcome(dontShow);
        setDesktopAction({ type: 'agent', ts: Date.now() });
      }}
    />
  ) : null;

  const directLinkIntroOverlay = showDirectIntro ? (
    <DirectLinkIntroOverlay
      config={config}
      onClose={dismissDirectIntro}
      onAuthSuccess={(loggedInUser) => {
        setUser(loggedInUser);
        dismissDirectIntro();
      }}
      onSignIn={() => {
        dismissDirectIntro();
        setDirectLoginOpen(true);
      }}
    />
  ) : null;

  const directLoginModal =
    directLoginOpen && !user ? (
      <GoogleLoginGate
        config={config}
        backdropClassName="direct-link-login-backdrop"
        onSuccess={(loggedInUser) => {
          setUser(loggedInUser);
          setDirectLoginOpen(false);
        }}
        onClose={() => setDirectLoginOpen(false)}
      />
    ) : null;

  if (isWhatsNew) {
    return (
      <Suspense fallback={lazyFallback}>
        <WhatsNewPage />
      </Suspense>
    );
  }

  if (isDaoGuide) {
    return (
      <Suspense fallback={lazyFallback}>
        <DaoGuidePage user={user} />
      </Suspense>
    );
  }

  if (isSnapshotHub) {
    return (
      <Suspense fallback={lazyFallback}>
        <SnapshotPage />
      </Suspense>
    );
  }

  return (
    <>
      {config?.mainnetCutoverFreeze && (
        <div className="mainnet-freeze-banner" role="status" data-testid="mainnet-freeze-banner">
          <span>
            🧊 {config.mainnetCutoverMessage || 'Mainnet snapshot in progress — browsing & AR remain online.'}
          </span>
          <a href={config.snapshotUrl || 'https://snapshot.spray.land'} target="_blank" rel="noopener noreferrer">
            Live Progress ↗
          </a>
        </div>
      )}
      {loading ? (
        <div
          style={{
            height: '100dvh',
            background: '#060a14'
          }}
        />
      ) : effectiveMobile ? (
        <Suspense fallback={lazyFallback}>
          <MobileStudio
            config={config}
            user={user}
            onUserUpdate={setUser}
            onLogout={handleLogout}
            onboardingAction={mobileOnboardingAction}
            activateSensorsBridgeRef={mobileActivateSensorsRef}
            onFallbackToDesktopExplorer={() => {
              setForcedDesktopExplorer(true);
              notifySettingsSaved('Switched to 3D World Explorer & QR Pair.');
              trackTelemetryEvent('session_hardware_cap', {
                routed_mode: 'desktop_fallback_no_rear_cam',
                has_rear_cam: false
              });
            }}
            isWelcomeOpen={
              welcomeOpen || showDirectIntro || directLoginOpen || Boolean(onboardingModal)
            }
          />
        </Suspense>
      ) : (
        <Suspense fallback={lazyFallback}>
          <DesktopHub
            config={config}
            user={user}
            onUserUpdate={setUser}
            onLogout={handleLogout}
            welcomeRequest={desktopAction}
            onOpenWelcome={() => setWelcomeOpen(true)}
          />
        </Suspense>
      )}
      {!loading && welcomeOverlay}
      {!loading && directLinkIntroOverlay}
      {!loading && directLoginModal}
      {!loading && onboardingModal}
      {effectiveMobile && isLandscapeLocked && <MobilePortraitLockOverlay />}
      <LaunchSplashOverlay appReady={!loading} />
      <ShareHubModal user={user} />
      <SecurityNoticeBar />
      <SettingsSavedToast />
    </>
  );
}
