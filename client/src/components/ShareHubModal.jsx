import QRCode from 'qrcode';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import {
  SHARE_HISTORY_UPDATED_EVENT,
  SHARE_HUB_OPEN_EVENT,
  applyShareUrlVersion,
  buildStandardPlatformShareLinks,
  clearAccountShareHistory,
  clearShareHistory,
  formatSharePlatformLabel,
  formatShareRelativeTime,
  loadShareHistory,
  normalizeShareHubPayload,
  pushSharedItemToAccount,
  reconcileShareHistoryOwner,
  recordSharedItem,
  syncShareHistoryWithAccount
} from '../utils/shareHistory.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import BarcodeIcon from './BarcodeIcon.jsx';
import BrandLogo from './BrandLogo.jsx';
import InstagramIcon from './InstagramIcon.jsx';
import ShareIcon from './ShareIcon.jsx';
import XLogoIcon from './XLogoIcon.jsx';
import XeroIcon from './XeroIcon.jsx';

const KIND_BADGE = {
  land: { emoji: '🗺️', label: 'Land' },
  sculpture: { emoji: '🧊', label: '3D Art' },
  region: { emoji: '📍', label: 'Area' },
  profile: { emoji: '👤', label: 'Profile' },
  snapshot: { emoji: '📸', label: 'Snapshot' },
  page: { emoji: '✨', label: 'SPRAY.LAND' }
};

function stripVersionQueryParam(rawUrl = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    parsed.searchParams.delete('v');
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return clean.replace(/([?&])v=[^&]*(&?)/gi, (_, p1, p2) => (p2 ? p1 : '')).toLowerCase();
  }
}

function sanitizeFileBase(raw = 'sprayland-share') {
  return (
    String(raw || 'sprayland-share')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'sprayland-share'
  );
}

function getDisplayHost(rawUrl = '') {
  try {
    return new URL(rawUrl).host;
  } catch {
    return 'spray.land';
  }
}

/**
 * Unified Share Hub modal mounted once at app root (also usable standalone via props).
 * Consolidates copy-link, X, Instagram Story/Post, Facebook, WhatsApp, Telegram, Reddit,
 * branded QR code, native device share, guided preview-and-post walkthrough, and a concise
 * "Previously Shared" tray at the bottom.
 */
export default function ShareHubModal({
  target: controlledTarget = null,
  onClose: controlledOnClose = null,
  listenGlobal = true,
  user = null,
  apiClient = null
}) {
  const [globalTarget, setGlobalTarget] = useState(null);
  const [switchedTarget, setSwitchedTarget] = useState(null);
  const isControlled = Boolean(controlledTarget);
  const activeTarget = switchedTarget || controlledTarget || globalTarget;
  const userId = String(user?.id || '').trim();
  const effectiveApi = apiClient || api;

  useEffect(() => {
    setSwitchedTarget(null);
  }, [controlledTarget]);

  const [selectedPlatform, setSelectedPlatform] = useState('x');
  const [captionDraft, setCaptionDraft] = useState('');
  const [imgFailed, setImgFailed] = useState(false);
  const [copiedState, setCopiedState] = useState(''); // '' | 'link' | 'caption' | <historyId>
  const [qrSvgUrl, setQrSvgUrl] = useState('');
  const [qrSvgMarkup, setQrSvgMarkup] = useState('');
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [ogSyncState, setOgSyncState] = useState('idle'); // 'idle' | 'syncing' | 'synced'
  const [syncedOgOverride, setSyncedOgOverride] = useState(null);
  const syncedOgRef = useRef(null);
  const ogSyncPromiseRef = useRef(null);
  const [history, setHistory] = useState(() => loadShareHistory());
  const [accountSynced, setAccountSynced] = useState(false);
  const historyEpochRef = useRef(0);
  const lastSyncRef = useRef({ userId: '', at: 0 });

  const handleClose = useCallback(() => {
    setStatusNote('');
    setCopiedState('');
    setSwitchedTarget(null);
    if (isControlled) {
      controlledOnClose?.();
    } else {
      setGlobalTarget(null);
      controlledOnClose?.();
    }
  }, [controlledOnClose, isControlled]);

  // Global event listener so any view or imperative map label opens this single clean hub
  useEffect(() => {
    if (!listenGlobal || typeof window === 'undefined') return undefined;
    const onOpen = (ev) => {
      const normalized = normalizeShareHubPayload(ev?.detail || {});
      if (!normalized) return;
      setSwitchedTarget(null);
      setGlobalTarget(normalized);
    };
    window.addEventListener(SHARE_HUB_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SHARE_HUB_OPEN_EVENT, onOpen);
  }, [listenGlobal]);

  // Keep bottom shared-items tray synced across opens/tabs
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const sync = () => setHistory(loadShareHistory());
    window.addEventListener(SHARE_HISTORY_UPDATED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SHARE_HISTORY_UPDATED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Sync "Previously Shared" history across devices on sign-in / account switch / modal open
  // Deduplicates back-to-back calls within 800ms and guards against stale responses after Clear.
  useEffect(() => {
    if (!userId) {
      lastSyncRef.current = { userId: '', at: 0 };
      setAccountSynced(false);
      setHistory(reconcileShareHistoryOwner(''));
      return undefined;
    }
    const now = Date.now();
    const isSameUser = lastSyncRef.current.userId === userId;
    if (isSameUser && !activeTarget) return undefined;
    if (isSameUser && now - lastSyncRef.current.at < 800) return undefined;
    lastSyncRef.current = { userId, at: now };

    let cancelled = false;
    const epoch = historyEpochRef.current;
    if (!isSameUser) {
      setHistory(reconcileShareHistoryOwner(userId));
    }
    syncShareHistoryWithAccount(userId, effectiveApi).then((res) => {
      if (cancelled || historyEpochRef.current !== epoch) return;
      if (res?.synced) setAccountSynced(true);
      if (Array.isArray(res?.items)) setHistory(res.items);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, activeTarget, effectiveApi]);

  // Reset local editor state whenever the active shared target changes
  useEffect(() => {
    if (!activeTarget) return;
    setSelectedPlatform(activeTarget.initialPlatform || 'x');
    setCaptionDraft(activeTarget.caption || '');
    setImgFailed(false);
    setCopiedState('');
    setStatusNote('');
    setOgSyncState('idle');
    setSyncedOgOverride(null);
    syncedOgRef.current = null;
    ogSyncPromiseRef.current = null;
    setHistory(loadShareHistory());
  }, [activeTarget]);

  // For Land shares opened by a signed-in user, eagerly ensure the server holds the fresh v2
  // 1200x630 WebGL 3D shot (owner refresh or atomic viewer backfill) before posting to X.
  useEffect(() => {
    if (!activeTarget || activeTarget.kind !== 'land' || !activeTarget.parcelId || !userId) {
      return undefined;
    }
    const targetPid = String(activeTarget.parcelId).trim().toUpperCase();
    const baseShareUrl = String(activeTarget.shareUrl || '').trim();
    const isOwn = Boolean(activeTarget.isOwnLand);
    let cancelled = false;

    const run = async () => {
      try {
        const [ogMetaMod, composerMod] = await Promise.all([
          import('../../../shared/landOgImage.mjs'),
          import('../utils/ogShareComposer.js')
        ]);
        if (cancelled) return null;
        const {
          buildShortOgShareVersion,
          computeLandOgContentSig,
          isLandSculptureListReadyForOg,
          normalizeLandOgImageMode
        } = ogMetaMod;
        const { getCachedLandOgComposition, syncLandOgPreviewIfStale } = composerMod;

        let parcelObj = activeTarget.parcel || null;
        let scList = Array.isArray(activeTarget.sculptures)
          ? activeTarget.sculptures
          : Array.isArray(parcelObj?.sculptures)
            ? parcelObj.sculptures
            : [];

        if (
          (!parcelObj || !isLandSculptureListReadyForOg(parcelObj, scList)) &&
          typeof effectiveApi?.getLandDetail === 'function'
        ) {
          const detail = await effectiveApi.getLandDetail(targetPid).catch(() => null);
          if (cancelled) return null;
          if (detail?.parcel?.parcelId) {
            parcelObj = detail.parcel;
            scList = Array.isArray(detail.sculptures)
              ? detail.sculptures
              : detail.parcel.sculptures || [];
          }
        }
        if (!parcelObj || cancelled) return null;
        const mode = normalizeLandOgImageMode(
          parcelObj.ogImageMode ?? parcelObj.settings?.ogImageMode ?? 'auto'
        );
        if (mode !== 'auto') return null;

        const visible = (scList || []).filter((s) => s && !s.hidden);
        if (!isLandSculptureListReadyForOg(parcelObj, visible)) return null;
        const liveSig = computeLandOgContentSig({ parcel: parcelObj, sculptures: visible });
        const storedUrl = String(
          parcelObj.ogPreviewImageUrl ?? parcelObj.settings?.ogPreviewImageUrl ?? ''
        ).trim();
        const storedSig = String(
          parcelObj.ogPreviewSig ?? parcelObj.settings?.ogPreviewSig ?? ''
        ).trim();

        const applySynced = (previewUrl, updatedAt) => {
          const nextVer = buildShortOgShareVersion(liveSig, updatedAt || '');
          const nextShareUrl = nextVer ? applyShareUrlVersion(baseShareUrl, nextVer) : baseShareUrl;
          const nextOverride = { previewUrl, shareUrl: nextShareUrl };
          syncedOgRef.current = nextOverride;
          if (!cancelled) {
            setSyncedOgOverride(nextOverride);
            setImgFailed(false);
            setOgSyncState('synced');
          }
          return nextOverride;
        };

        if (storedUrl && storedSig && storedSig === liveSig) {
          const cached = getCachedLandOgComposition(targetPid, liveSig);
          const stamp = parcelObj.ogPreviewUpdatedAt || parcelObj.settings?.ogPreviewUpdatedAt || '';
          const nextVer = buildShortOgShareVersion(liveSig, stamp);
          const nextShareUrl = nextVer ? applyShareUrlVersion(baseShareUrl, nextVer) : baseShareUrl;
          if (cached?.composed || nextShareUrl !== baseShareUrl) {
            applySynced(cached?.composed || storedUrl, stamp);
          }
          return null;
        }

        const cached = getCachedLandOgComposition(targetPid, liveSig);
        if (cached?.settings?.ogPreviewSig === liveSig) {
          return applySynced(
            cached.composed || cached.settings.ogPreviewImageUrl || '',
            cached.settings.ogPreviewUpdatedAt
          );
        }

        if (!cancelled) setOgSyncState('syncing');
        const res = await syncLandOgPreviewIfStale({
          parcel: parcelObj,
          sculptures: visible,
          isLandOwner: isOwn,
          allowBackfill: !isOwn && Boolean(userId),
          apiClient: apiClient || null
        });
        if (cancelled) return null;
        if (res?.settings && (res.settings.ogPreviewSig === liveSig || res.settings.ogPreviewImageUrl)) {
          return applySynced(
            res.composed || res.settings.ogPreviewImageUrl || '',
            res.settings.ogPreviewUpdatedAt
          );
        }
        setOgSyncState('idle');
        return null;
      } catch {
        if (!cancelled) setOgSyncState('idle');
        return null;
      }
    };

    const task = run();
    ogSyncPromiseRef.current = task;
    task.finally(() => {
      if (ogSyncPromiseRef.current === task) {
        ogSyncPromiseRef.current = null;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTarget, userId, effectiveApi, apiClient]);

  // Easy exit: Escape key closes ONLY ShareHubModal without closing underlying views
  useEffect(() => {
    if (!activeTarget || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeTarget, handleClose]);

  // Lazily generate Level-H branded QR code SVG when QR or Instagram tab is selected
  const shareUrl = syncedOgOverride?.shareUrl || activeTarget?.shareUrl || '';
  const effectivePreviewImageUrl =
    syncedOgOverride?.previewUrl || activeTarget?.previewImageUrl || '';

  const awaitFreshShareUrl = useCallback(
    async (timeoutMs = 4500) => {
      const pending = ogSyncPromiseRef.current;
      if (pending) {
        await Promise.race([
          pending.catch(() => null),
          new Promise((resolve) => setTimeout(resolve, timeoutMs))
        ]);
      }
      return syncedOgRef.current?.shareUrl || activeTarget?.shareUrl || '';
    },
    [activeTarget?.shareUrl]
  );
  useEffect(() => {
    if (!activeTarget || !shareUrl) {
      setQrSvgUrl('');
      setQrSvgMarkup('');
      return undefined;
    }
    if (selectedPlatform !== 'qr' && selectedPlatform !== 'instagram') return undefined;
    let cancelled = false;
    QRCode.toString(shareUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: selectedPlatform === 'qr' ? 'H' : 'M',
      color: { dark: '#060c18', light: '#ffffff' }
    })
      .then((svgMarkup) => {
        if (cancelled) return;
        setQrSvgMarkup(svgMarkup);
        setQrSvgUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`);
      })
      .catch(() => {
        if (!cancelled) {
          setQrSvgMarkup('');
          setQrSvgUrl('');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTarget, shareUrl, selectedPlatform]);

  const platforms = useMemo(
    () =>
      activeTarget
        ? buildStandardPlatformShareLinks({
            shareUrl,
            title: activeTarget.title,
            caption: captionDraft || activeTarget.caption
          })
        : [],
    [activeTarget, shareUrl, captionDraft]
  );

  const currentPlatform = useMemo(
    () => platforms.find((p) => p.id === selectedPlatform) || platforms[0] || null,
    [platforms, selectedPlatform]
  );

  const otherSharedItems = useMemo(() => {
    if (!history.length) return [];
    const activeClean = stripVersionQueryParam(shareUrl);
    return history
      .filter((item) => stripVersionQueryParam(item.shareUrl) !== activeClean)
      .slice(0, 6);
  }, [history, shareUrl]);

  const supportsNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const markShared = useCallback(
    (platformId, noteText = '') => {
      if (!activeTarget) return;
      const effectiveEntry = {
        ...activeTarget,
        shareUrl: syncedOgRef.current?.shareUrl || activeTarget.shareUrl
      };
      const updated = recordSharedItem(effectiveEntry, platformId);
      setHistory(updated);
      if (userId && updated[0]) {
        const epoch = historyEpochRef.current;
        pushSharedItemToAccount(updated[0], effectiveApi).then((merged) => {
          if (historyEpochRef.current !== epoch) return;
          if (Array.isArray(merged)) {
            setAccountSynced(true);
            setHistory(merged);
          }
        });
      }
      activeTarget.onShared?.(platformId, activeTarget);
      if (noteText) {
        setStatusNote(noteText);
        notifySettingsSaved(noteText);
      }
    },
    [activeTarget, userId, effectiveApi]
  );

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    const latestUrl = await awaitFreshShareUrl();
    const ok = await copyToClipboard(latestUrl || shareUrl);
    if (ok) {
      setCopiedState('link');
      setTimeout(() => setCopiedState((cur) => (cur === 'link' ? '' : cur)), 1800);
      markShared('copy', 'Share link copied!');
    } else {
      setStatusNote('Copy unavailable — select the link box to copy.');
    }
  };

  const handleCopyCaption = async () => {
    const latestUrl = await awaitFreshShareUrl();
    const text = `${(captionDraft || activeTarget?.caption || '').trim()} ${latestUrl || shareUrl}`.trim();
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedState('caption');
      setTimeout(() => setCopiedState((cur) => (cur === 'caption' ? '' : cur)), 1800);
      markShared(selectedPlatform, 'Caption & link copied!');
    }
  };

  const handleNativeShare = async () => {
    if (!supportsNativeShare || !activeTarget) return;
    try {
      const latestUrl = await awaitFreshShareUrl();
      await navigator.share({
        title: activeTarget.title,
        text: captionDraft || activeTarget.caption,
        url: latestUrl || shareUrl
      });
      markShared('native', 'Shared!');
    } catch {
      // User cancelled native share sheet
    }
  };

  const handleDownloadPreviewImage = async () => {
    const imgSrc = effectivePreviewImageUrl;
    if (!imgSrc) return;
    setDownloadBusy(true);
    try {
      const resp = await fetch(imgSrc);
      if (!resp.ok) throw new Error('preview fetch failed');
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${sanitizeFileBase(activeTarget.title)}-sprayland.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
      markShared('instagram', 'Preview image saved — ready for Instagram!');
    } catch {
      window.open(imgSrc, '_blank', 'noopener,noreferrer');
      markShared('instagram', 'Opened preview image in a new tab to save.');
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleLaunchSocialPost = async (e) => {
    if (!currentPlatform || !activeTarget) return;
    if (!ogSyncPromiseRef.current) {
      markShared(currentPlatform.id, `Opened ${currentPlatform.fullLabel} share`);
      return;
    }
    e.preventDefault();
    let pendingWin = null;
    try {
      pendingWin = window.open('', '_blank');
      if (pendingWin) pendingWin.opener = null;
    } catch {
      pendingWin = null;
    }
    const latestUrl = await awaitFreshShareUrl();
    const rebuilt = buildStandardPlatformShareLinks({
      shareUrl: latestUrl || shareUrl,
      title: activeTarget.title,
      caption: captionDraft || activeTarget.caption
    }).find((p) => p.id === currentPlatform.id);
    const finalHref = rebuilt?.href || currentPlatform.href;
    if (pendingWin && !pendingWin.closed) {
      try {
        pendingWin.location.href = finalHref;
      } catch {
        window.open(finalHref, '_blank', 'noopener,noreferrer');
      }
    } else {
      window.open(finalHref, '_blank', 'noopener,noreferrer');
    }
    markShared(currentPlatform.id, `Opened ${currentPlatform.fullLabel} share`);
  };

  const handleDownloadQrSvg = () => {
    if (!qrSvgMarkup || !activeTarget) return;
    const blob = new Blob([qrSvgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = `${sanitizeFileBase(activeTarget.title)}-qr.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
    markShared('qr', 'QR code SVG downloaded!');
  };

  const handleSwitchHistoryItem = (item) => {
    const normalized = normalizeShareHubPayload({
      kind: item.kind,
      title: item.title,
      subtitle: item.subtitle,
      landName: item.landName,
      parcelId: item.parcelId,
      sculptureId: item.sculptureId,
      shareUrl: item.shareUrl,
      previewImageUrl: item.previewImageUrl,
      initialPlatform: item.lastPlatform === 'copy' ? 'x' : item.lastPlatform
    });
    if (!normalized) return;
    if (isControlled) setSwitchedTarget(normalized);
    else {
      setSwitchedTarget(null);
      setGlobalTarget(normalized);
    }
  };

  if (!activeTarget) return null;

  const badge = KIND_BADGE[activeTarget.kind] || KIND_BADGE.page;
  const hostLabel = getDisplayHost(shareUrl);

  const renderPlatformGlyph = (id) => {
    if (id === 'x') return <XLogoIcon size={13} />;
    if (id === 'instagram') return <InstagramIcon size={13} />;
    if (id === 'qr') return <BarcodeIcon size={13} />;
    if (id === 'facebook') return <span className="share-hub-letter-glyph">f</span>;
    if (id === 'whatsapp') return <span className="share-hub-letter-glyph">W</span>;
    if (id === 'telegram') return <span className="share-hub-letter-glyph">✈</span>;
    if (id === 'reddit') return <span className="share-hub-letter-glyph">r/</span>;
    return <ShareIcon size={13} />;
  };

  const modalNode = (
    <div
      className="share-hub-backdrop"
      data-testid="share-hub-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Share ${activeTarget.title}`}
      onClick={(e) => {
        e.stopPropagation();
        handleClose();
      }}
    >
      <div
        className="share-hub-card"
        data-testid="share-hub-modal"
        data-share-kind={activeTarget.kind}
        data-share-platform={selectedPlatform}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with prominent exit button */}
        <div className="share-hub-header">
          <div className="share-hub-heading">
            <span className="share-hub-icon-pill" aria-hidden="true">
              <ShareIcon size={16} />
            </span>
            <div className="share-hub-title-stack">
              <div className="share-hub-title-row">
                <strong className="share-hub-title" data-testid="share-hub-title">
                  {activeTarget.title}
                </strong>
                <span className="badge teal share-hub-kind-badge">
                  <XeroIcon emoji={badge.emoji} size={11} />{' '}
                  {activeTarget.kind === 'region' && activeTarget.areaLabel
                    ? activeTarget.areaLabel
                    : badge.label}
                </span>
              </div>
              {activeTarget.subtitle && (
                <span className="share-hub-subtitle mono">{activeTarget.subtitle}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm is-red-close-btn share-hub-close-btn"
            data-testid="share-hub-close-btn"
            aria-label="Close share dialog"
            title="Exit Share (Esc)"
            onClick={handleClose}
          >
            <XeroIcon emoji="❌" size={14} />
          </button>
        </div>

        {/* Platform Switcher */}
        <div className="share-hub-platforms" role="tablist" aria-label="Share platforms">
          {platforms.map((plat) => (
            <button
              key={plat.id}
              type="button"
              role="tab"
              aria-selected={selectedPlatform === plat.id}
              className={`share-hub-platform-chip is-${plat.id} ${
                selectedPlatform === plat.id ? 'is-active' : ''
              }`.trim()}
              data-testid={`share-hub-tab-${plat.id}`}
              onClick={() => {
                setSelectedPlatform(plat.id);
                setStatusNote('');
              }}
            >
              {renderPlatformGlyph(plat.id)}
              <span>{plat.label}</span>
            </button>
          ))}
        </div>

        <div className="share-hub-body">
          {/* Guided Step 1: Preview */}
          <div className="share-hub-section">
            <div className="share-hub-step-label">
              <span className="share-hub-step-num">1</span>
              <span>
                {selectedPlatform === 'instagram'
                  ? 'Preview Story / Post Card'
                  : selectedPlatform === 'qr'
                  ? 'Scan or Download QR Code'
                  : `Preview ${currentPlatform?.fullLabel || 'Social'} Card`}
              </span>
            </div>

            {selectedPlatform === 'qr' ? (
              <div className="share-hub-qr-stage" data-testid="share-hub-qr-stage">
                <div className="share-hub-qr-box">
                  {qrSvgUrl ? (
                    <img src={qrSvgUrl} alt={`QR code for ${activeTarget.title}`} className="share-hub-qr-img" />
                  ) : (
                    <div className="share-hub-qr-fallback mono">Generating QR…</div>
                  )}
                  <span className="share-hub-qr-logo" aria-hidden="true">
                    <BrandLogo variant="mark" height={28} decorative />
                  </span>
                </div>
                <div className="share-hub-qr-meta">
                  <strong>{activeTarget.title}</strong>
                  <span className="mono">{hostLabel}</span>
                </div>
              </div>
            ) : selectedPlatform === 'instagram' ? (
              <div className="share-hub-insta-stage" data-testid="share-hub-insta-stage">
                <div className="share-hub-insta-card">
                  <div className="share-hub-insta-media">
                    {effectivePreviewImageUrl && !imgFailed ? (
                      <img
                        src={effectivePreviewImageUrl}
                        alt={`Instagram preview for ${activeTarget.title}`}
                        onError={() => setImgFailed(true)}
                      />
                    ) : (
                      <div className="share-hub-preview-fallback">
                        <BrandLogo variant="stacked" height={54} decorative />
                      </div>
                    )}
                  </div>
                  <div className="share-hub-insta-footer">
                    <div className="share-hub-insta-brand">
                      <BrandLogo variant="lockup" height={16} decorative />
                      <strong>{activeTarget.title}</strong>
                      {activeTarget.subtitle && <span>{activeTarget.subtitle}</span>}
                    </div>
                    {qrSvgUrl && (
                      <img src={qrSvgUrl} alt="" aria-hidden="true" className="share-hub-insta-qr" />
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="share-hub-og-card" data-testid="share-hub-og-preview">
                <div className="share-hub-og-media">
                  {effectivePreviewImageUrl && !imgFailed ? (
                    <img
                      src={effectivePreviewImageUrl}
                      alt={`Share preview for ${activeTarget.title}`}
                      onError={() => setImgFailed(true)}
                    />
                  ) : (
                    <div className="share-hub-preview-fallback">
                      <BrandLogo variant="lockup" height={34} decorative />
                    </div>
                  )}
                  {ogSyncState !== 'idle' && (
                    <span
                      className={`share-hub-og-sync-pill mono is-${ogSyncState}`}
                      data-testid="share-hub-og-sync-pill"
                    >
                      {ogSyncState === 'syncing'
                        ? '⏳ Syncing live 3D card…'
                        : '✓ Live 3D card synced'}
                    </span>
                  )}
                </div>
                <div className="share-hub-og-meta">
                  <span className="share-hub-og-host mono">{hostLabel}</span>
                  <strong className="share-hub-og-title">{activeTarget.title}</strong>
                </div>
              </div>
            )}
          </div>

          {/* Direct Share Link Box */}
          <div className="share-hub-link-row">
            <input
              type="text"
              readOnly
              value={shareUrl}
              aria-label="Shareable link URL"
              data-testid="share-hub-url-input"
              className="input mono share-hub-url-input"
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              className={`btn btn-sm ${copiedState === 'link' ? 'btn-primary is-copy-confirmed' : ''}`}
              data-testid="share-hub-copy-link-btn"
              onClick={handleCopyLink}
            >
              {copiedState === 'link' ? '✓ Copied' : 'Copy Link'}
            </button>
          </div>

          {/* Guided Step 2: Caption & Post Walkthrough */}
          {currentPlatform && (
            <div className="share-hub-section share-hub-post-box">
              <div className="share-hub-step-label">
                <span className="share-hub-step-num">2</span>
                <span>Post to {currentPlatform.fullLabel}</span>
              </div>

              {selectedPlatform !== 'qr' && (
                <textarea
                  rows={2}
                  value={captionDraft}
                  onChange={(e) => setCaptionDraft(e.target.value)}
                  className="textarea share-hub-caption-input"
                  data-testid="share-hub-caption-input"
                  aria-label="Share caption"
                  placeholder="Add a short note for your post…"
                />
              )}

              <ol className="share-hub-steps-list" data-testid="share-hub-steps">
                {currentPlatform.steps.map((stepText, idx) => (
                  <li key={idx}>{stepText}</li>
                ))}
              </ol>

              <div className="share-hub-cta-row">
                {selectedPlatform === 'instagram' ? (
                  <>
                    {typeof activeTarget.onOpenInstaStory === 'function' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary share-hub-insta-launch-btn"
                        data-testid="share-hub-insta-story-btn"
                        onClick={() => {
                          markShared('instagram');
                          const fn = activeTarget.onOpenInstaStory;
                          handleClose();
                          fn();
                        }}
                      >
                        <InstagramIcon size={14} /> Open 9:16 Story Builder
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn btn-sm ${
                        typeof activeTarget.onOpenInstaStory === 'function' ? '' : 'btn-primary'
                      }`}
                      data-testid="share-hub-download-image-btn"
                      disabled={downloadBusy}
                      onClick={handleDownloadPreviewImage}
                    >
                      {downloadBusy ? 'Saving…' : '⬇ Save Image'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="share-hub-copy-caption-btn"
                      onClick={handleCopyCaption}
                    >
                      {copiedState === 'caption' ? '✓ Copied Caption' : 'Copy Caption'}
                    </button>
                    <a
                      href={currentPlatform.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      data-testid="share-hub-post-btn"
                      onClick={() => markShared('instagram')}
                    >
                      Open Instagram ↗
                    </a>
                  </>
                ) : selectedPlatform === 'qr' ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="share-hub-download-qr-btn"
                      disabled={!qrSvgMarkup}
                      onClick={handleDownloadQrSvg}
                    >
                      ⬇ Download QR SVG
                    </button>
                    {typeof activeTarget.onOpenQrModal === 'function' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="share-hub-full-qr-btn"
                        onClick={() => {
                          markShared('qr');
                          const fn = activeTarget.onOpenQrModal;
                          handleClose();
                          fn();
                        }}
                      >
                        Full QR View
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <a
                      href={currentPlatform.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-primary share-hub-primary-cta"
                      data-testid="share-hub-post-btn"
                      onClick={handleLaunchSocialPost}
                    >
                      {renderPlatformGlyph(currentPlatform.id)}
                      <span>
                        {ogSyncState === 'syncing'
                          ? `Syncing & ${currentPlatform.ctaLabel} ↗`
                          : `${currentPlatform.ctaLabel} ↗`}
                      </span>
                    </a>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="share-hub-copy-caption-btn"
                      onClick={handleCopyCaption}
                    >
                      {copiedState === 'caption' ? '✓ Copied' : 'Copy Caption'}
                    </button>
                  </>
                )}

                {supportsNativeShare && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="share-hub-native-btn"
                    onClick={handleNativeShare}
                  >
                    <ShareIcon size={13} /> Device Share
                  </button>
                )}
              </div>

              {statusNote && (
                <div className="share-hub-status mono" role="status" data-testid="share-hub-status">
                  ✓ {statusNote}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Concise History Strip: other items the user has shared */}
        <div className="share-hub-history" data-testid="share-hub-history">
          <div className="share-hub-history-head">
            <span className="share-hub-history-label">
              Previously Shared{otherSharedItems.length > 0 ? ` (${otherSharedItems.length})` : ''}
              {userId && accountSynced && (
                <span
                  className="share-hub-history-synced mono"
                  data-testid="share-hub-history-synced"
                  title="Synced across your signed-in devices"
                >
                  Synced
                </span>
              )}
            </span>
            <div className="share-hub-history-head-actions">
              {otherSharedItems.length > 0 && (
                <button
                  type="button"
                  className="share-hub-text-btn"
                  data-testid="share-hub-history-clear-btn"
                  onClick={() => {
                    historyEpochRef.current += 1;
                    setHistory(clearShareHistory());
                    if (userId) {
                      clearAccountShareHistory('', effectiveApi);
                    }
                  }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                className="btn btn-xs share-hub-done-btn"
                data-testid="share-hub-done-btn"
                onClick={handleClose}
              >
                Done
              </button>
            </div>
          </div>

          {otherSharedItems.length > 0 ? (
            <div className="share-hub-history-list" data-testid="share-hub-history-list">
              {otherSharedItems.map((item) => {
                const kb = KIND_BADGE[item.kind] || KIND_BADGE.page;
                const isCopied = copiedState === item.id;
                return (
                  <div
                    key={item.id || item.shareUrl}
                    className="share-hub-history-row"
                    data-testid="share-hub-history-item"
                  >
                    <button
                      type="button"
                      className="share-hub-history-select"
                      title={`Switch Share Hub to ${item.title}`}
                      onClick={() => handleSwitchHistoryItem(item)}
                    >
                      <XeroIcon emoji={kb.emoji} size={13} />
                      <span className="share-hub-history-title">{item.title}</span>
                      <span className="share-hub-history-pill mono">
                        {formatSharePlatformLabel(item.lastPlatform)}
                      </span>
                      <span className="share-hub-history-time mono">
                        {formatShareRelativeTime(item.sharedAt)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`btn btn-xs share-hub-history-copy ${isCopied ? 'is-copy-confirmed' : ''}`}
                      aria-label={`Copy link for ${item.title}`}
                      title={`Copy link for ${item.title}`}
                      onClick={async () => {
                        const ok = await copyToClipboard(item.shareUrl);
                        if (ok) {
                          setCopiedState(item.id);
                          setTimeout(() => setCopiedState((cur) => (cur === item.id ? '' : cur)), 1500);
                        }
                      }}
                    >
                      {isCopied ? '✓' : 'Copy'}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="share-hub-history-empty" data-testid="share-hub-history-empty">
              Other lands, models, areas, and profiles you share show up here for quick re-sharing.
            </p>
          )}
        </div>
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  return portalRoot ? createPortal(modalNode, portalRoot) : modalNode;
}
