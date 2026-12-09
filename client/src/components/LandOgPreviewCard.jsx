import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildLandOgMetadata,
  computeLandOgContentSig,
  normalizeLandOgImageMode
} from '../../../shared/landOgImage.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api, getStoredToken } from '../utils/api.js';
import {
  buildLandOgShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { openShareHub } from '../utils/shareHistory.js';
import ShareIcon from './ShareIcon.jsx';
import {
  buildLandLowAngleSvgDataUrl,
  renderLandOgWebglShot
} from '../utils/landPreviewRenderer.js';
import {
  buildLandOgHeaderInfo,
  buildLandOgImageUrl,
  composeBrandedOgPng,
  isLandSculptureListReadyForOg,
  LAND_OG_SYNCED_EVENT,
  readImageFileAsDataUrl,
  RECOMMENDED_OG_DIMENSIONS,
  recordSyncedLandOgComposition
} from '../utils/ogShareComposer.js';
import { useMeasurementUnits } from '../utils/measurementUnits.js';
import BrandLogo from './BrandLogo.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Renders the ACTUAL Open Graph / Social Share Preview card (1200×630, 1.91:1) for a Land
 * with the SPRAY.LAND logotype centered in the middle.
 * - For all viewers: shows exactly what X.com, Facebook, Discord & iMessage render when shared.
 * - For the Land Holder: automatically refreshes stale 3D low-angle snapshots, lets them upload
 *   their own custom image (with suggested 1200×630 px dimensions), or toggle the preview OFF
 *   so shares fall back cleanly to the SPRAY.LAND logo.
 */
export default function LandOgPreviewCard({
  parcel,
  sculptures = [],
  isLandOwner = false,
  compact = false,
  getCurrentCameraAngle = null,
  onOgSettingsUpdated = null,
  onStatusMessage = null
}) {
  const parcelId = parcel?.parcelId || '';
  const { unitSystem } = useMeasurementUnits();
  const visibleSculptures = useMemo(
    () => (Array.isArray(sculptures) ? sculptures.filter((s) => s && !s.hidden) : []),
    [sculptures]
  );

  const serverMode = normalizeLandOgImageMode(
    parcel?.ogImageMode ?? parcel?.settings?.ogImageMode ?? 'auto'
  );
  const serverCustomUrl = String(
    parcel?.ogCustomImageUrl ?? parcel?.settings?.ogCustomImageUrl ?? ''
  ).trim();
  const serverAutoUrl = String(
    parcel?.ogPreviewImageUrl ?? parcel?.settings?.ogPreviewImageUrl ?? ''
  ).trim();
  const serverAutoSig = String(
    parcel?.ogPreviewSig ?? parcel?.settings?.ogPreviewSig ?? ''
  ).trim();

  const [ogMode, setOgMode] = useState(serverMode);
  const [customUrl, setCustomUrl] = useState(serverCustomUrl);
  const [autoSnapshotUrl, setAutoSnapshotUrl] = useState(serverAutoUrl);
  const [autoSnapshotSig, setAutoSnapshotSig] = useState(serverAutoSig);
  const [localComposedUrl, setLocalComposedUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [copied, setCopied] = useState(false);

  const fileInputRef = useRef(null);
  const autoSyncedKeyRef = useRef('');

  useEffect(() => {
    setOgMode(serverMode);
    setCustomUrl(serverCustomUrl);
    setAutoSnapshotUrl(serverAutoUrl);
    setAutoSnapshotSig(serverAutoSig);
  }, [parcelId, serverMode, serverCustomUrl, serverAutoUrl, serverAutoSig]);

  const effectiveParcel = useMemo(
    () => ({
      ...parcel,
      ogImageMode: ogMode,
      ogCustomImageUrl: customUrl,
      ogPreviewImageUrl: autoSnapshotUrl,
      ogPreviewSig: autoSnapshotSig
    }),
    [parcel, ogMode, customUrl, autoSnapshotUrl, autoSnapshotSig]
  );

  const landDisplayName = useMemo(
    () => resolveLandDisplayName(effectiveParcel || {}, { defaultName: 'Land' }),
    [effectiveParcel]
  );

  const liveContentSig = useMemo(
    () => computeLandOgContentSig({ parcel: effectiveParcel, sculptures: visibleSculptures }),
    [effectiveParcel, visibleSculptures]
  );

  const ogMeta = useMemo(
    () =>
      buildLandOgMetadata({
        parcelId,
        parcel: effectiveParcel,
        sculptures: visibleSculptures
      }),
    [parcelId, effectiveParcel, visibleSculptures]
  );

  const serverOgImageUrl = useMemo(
    () => buildLandOgImageUrl(effectiveParcel, visibleSculptures),
    [effectiveParcel, visibleSculptures]
  );

  const fallbackSvg = useMemo(
    () => (ogMode === 'auto' ? buildLandLowAngleSvgDataUrl(effectiveParcel, visibleSculptures) : ''),
    [effectiveParcel, visibleSculptures, ogMode]
  );

  const headerInfo = useMemo(
    () => buildLandOgHeaderInfo(effectiveParcel, visibleSculptures, { unitSystem }),
    [effectiveParcel, visibleSculptures, unitSystem]
  );

  const sculpturesReady = useMemo(
    () => isLandSculptureListReadyForOg(effectiveParcel, visibleSculptures),
    [effectiveParcel, visibleSculptures]
  );

  const isAutoFresh = Boolean(autoSnapshotUrl && autoSnapshotSig && autoSnapshotSig === liveContentSig);

  // Render live 1200x630 best-angled preview locally & auto-sync fresh 3D snapshot for Land Holder
  useEffect(() => {
    if (!parcelId) return undefined;
    let cancelled = false;

    async function syncPreview() {
      if (ogMode === 'logo') {
        const composed = await composeBrandedOgPng({ mode: 'logo' });
        if (!cancelled) setLocalComposedUrl(composed || '');
        return;
      }

      if (ogMode === 'custom') {
        setLocalComposedUrl('');
        return;
      }

      // ogMode === 'auto': use stored fresh snapshot if already matching liveContentSig
      if (isAutoFresh) {
        setLocalComposedUrl('');
        return;
      }

      // Prevent the empty-land race condition while a populated parcel's sculptures are still loading
      if (!sculpturesReady) {
        return;
      }

      const shot = await renderLandOgWebglShot(effectiveParcel, visibleSculptures, {
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      if (cancelled) return;

      const composed = await composeBrandedOgPng({
        backgroundDataUrl: shot?.dataUrl || '',
        mode: 'auto',
        parcel: effectiveParcel,
        sculptures: visibleSculptures,
        unitSystem,
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      if (cancelled) return;
      if (composed) setLocalComposedUrl(composed);

      // Persist fresh WebGL 3D snapshot when Land Holder — or any signed-in viewer with a complete
      // render (race-safe backfillOnly) — views a stale auto preview so X/Signal match the real art.
      const canPersistRealShot =
        Boolean(shot?.isRealWebgl) &&
        (shot.expectedArtworkCount === 0 || shot.mountedArtworkCount > 0);
      let hasViewerToken = false;
      try {
        hasViewerToken = typeof localStorage !== 'undefined' && Boolean(getStoredToken());
      } catch {
        hasViewerToken = false;
      }
      const canBackfillAsViewer =
        !isLandOwner &&
        hasViewerToken &&
        (shot.expectedArtworkCount === 0 || Boolean(shot?.isComplete));
      const syncKey = `${parcelId}:${liveContentSig}`;
      if (
        (isLandOwner || canBackfillAsViewer) &&
        composed &&
        canPersistRealShot &&
        autoSyncedKeyRef.current !== syncKey
      ) {
        autoSyncedKeyRef.current = syncKey;
        try {
          const res = await api.updateLandOgSettings(parcelId, {
            autoPreviewDataUrl: composed,
            contentSig: liveContentSig,
            ...(canBackfillAsViewer ? { backfillOnly: true } : {})
          });
          if (res?.settings) {
            if (shot.isComplete || !shot.expectedArtworkCount) {
              recordSyncedLandOgComposition(parcelId, liveContentSig, {
                composed,
                settings: res.settings
              });
            }
            if (!cancelled) {
              setAutoSnapshotUrl(res.settings.ogPreviewImageUrl || composed);
              setAutoSnapshotSig(res.settings.ogPreviewSig || liveContentSig);
              onOgSettingsUpdated?.(res.settings);
            }
          }
        } catch {
          // Non-fatal: server serves matching-count real capture or dynamic PNG fallback
        }
      }
    }

    syncPreview();
    return () => {
      cancelled = true;
    };
  }, [
    parcelId,
    ogMode,
    isAutoFresh,
    sculpturesReady,
    liveContentSig,
    isLandOwner,
    effectiveParcel,
    visibleSculptures,
    unitSystem,
    onOgSettingsUpdated
  ]);

  useEffect(() => {
    if (!parcelId || typeof window === 'undefined') return undefined;
    const targetPid = String(parcelId).trim().toUpperCase();
    const onSynced = (ev) => {
      const detail = ev?.detail;
      if (!detail || String(detail.parcelId || '').toUpperCase() !== targetPid) return;
      if (detail.settings?.ogPreviewImageUrl) {
        setAutoSnapshotUrl(detail.settings.ogPreviewImageUrl);
      }
      if (detail.settings?.ogPreviewSig) {
        setAutoSnapshotSig(detail.settings.ogPreviewSig);
      }
      if (detail.composed) {
        setLocalComposedUrl(detail.composed);
      }
    };
    window.addEventListener(LAND_OG_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(LAND_OG_SYNCED_EVENT, onSynced);
  }, [parcelId]);

  async function handleTogglePreviewEnabled(enabled) {
    if (!isLandOwner || !parcelId || busy) return;
    const nextMode = enabled ? (customUrl ? 'custom' : 'auto') : 'logo';
    setBusy('toggle');
    setErrorMsg('');
    try {
      const res = await api.updateLandOgSettings(parcelId, {
        previewEnabled: enabled,
        ogImageMode: nextMode
      });
      const updated = res?.settings;
      if (updated) {
        setOgMode(normalizeLandOgImageMode(updated.ogImageMode));
        setCustomUrl(updated.ogCustomImageUrl || '');
        setAutoSnapshotUrl(updated.ogPreviewImageUrl || '');
        setAutoSnapshotSig(updated.ogPreviewSig || '');
        onOgSettingsUpdated?.(updated);
      } else {
        setOgMode(nextMode);
      }
      onStatusMessage?.(
        enabled
          ? 'Share preview enabled for X, Facebook & social links.'
          : 'Custom/3D share preview turned off — sharing now uses the SPRAY.LAND logo.'
      );
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update share preview setting');
    } finally {
      setBusy('');
    }
  }

  async function handleCustomFileChange(e) {
    const file = e.target?.files?.[0];
    if (e.target) e.target.value = '';
    if (!file || !isLandOwner || !parcelId) return;

    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) {
      setErrorMsg('Please select a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg('Image is too large (max 8 MB). Recommended: 1200 × 630 px.');
      return;
    }

    setBusy('upload');
    setErrorMsg('');
    try {
      const rawDataUrl = await readImageFileAsDataUrl(file);
      // Composite organized title bar & official SPRAY.LAND lockup onto 1200x630 PNG (falls back to rawDataUrl in JSDOM)
      const composited = await composeBrandedOgPng({
        backgroundDataUrl: rawDataUrl,
        mode: 'custom',
        parcel: effectiveParcel,
        sculptures: visibleSculptures,
        unitSystem,
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      const payloadDataUrl = composited || rawDataUrl;

      const res = await api.updateLandOgSettings(parcelId, {
        customImageDataUrl: payloadDataUrl,
        ogImageMode: 'custom'
      });
      const updated = res?.settings;
      if (updated) {
        setOgMode(normalizeLandOgImageMode(updated.ogImageMode));
        setCustomUrl(updated.ogCustomImageUrl || payloadDataUrl);
        onOgSettingsUpdated?.(updated);
      } else {
        setOgMode('custom');
        setCustomUrl(payloadDataUrl);
      }
      onStatusMessage?.('Uploaded custom 1200×630 share image with official SPRAY.LAND branding!');
    } catch (err) {
      setErrorMsg(err?.message || 'Could not upload custom share image');
    } finally {
      setBusy('');
    }
  }

  async function handleResetToAuto3D() {
    if (!isLandOwner || !parcelId || busy) return;
    setBusy('reset');
    setErrorMsg('');
    try {
      const res = await api.updateLandOgSettings(parcelId, {
        clearCustomImage: true,
        ogImageMode: 'auto'
      });
      const updated = res?.settings;
      if (updated) {
        setOgMode(normalizeLandOgImageMode(updated.ogImageMode));
        setCustomUrl('');
        onOgSettingsUpdated?.(updated);
      } else {
        setOgMode('auto');
        setCustomUrl('');
      }
      autoSyncedKeyRef.current = '';
      onStatusMessage?.('Switched back to live low-angle 3D land preview.');
    } catch (err) {
      setErrorMsg(err?.message || 'Could not reset share preview');
    } finally {
      setBusy('');
    }
  }

  async function handleRefreshAutoSnapshot() {
    if (!isLandOwner || !parcelId || busy) return;
    setBusy('refresh');
    setErrorMsg('');
    try {
      const shot = await renderLandOgWebglShot(effectiveParcel, visibleSculptures, {
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height,
        force: true
      });
      const composed = await composeBrandedOgPng({
        backgroundDataUrl: shot?.dataUrl || '',
        mode: 'auto',
        parcel: effectiveParcel,
        sculptures: visibleSculptures,
        unitSystem,
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      if (composed) {
        setLocalComposedUrl(composed);
        if (shot?.isRealWebgl && (shot.expectedArtworkCount === 0 || shot.mountedArtworkCount > 0)) {
          const res = await api.updateLandOgSettings(parcelId, {
            autoPreviewDataUrl: composed,
            contentSig: liveContentSig,
            ogImageMode: 'auto'
          });
          if (res?.settings) {
            setAutoSnapshotUrl(res.settings.ogPreviewImageUrl || composed);
            setAutoSnapshotSig(res.settings.ogPreviewSig || liveContentSig);
            onOgSettingsUpdated?.(res.settings);
          }
        }
      }
      onStatusMessage?.('Refreshed 1200×630 best-angle OG share snapshot for X & social links!');
    } catch (err) {
      setErrorMsg(err?.message || 'Could not refresh 3D snapshot');
    } finally {
      setBusy('');
    }
  }

  async function handleCaptureCurrentCameraAngle() {
    if (!isLandOwner || !parcelId || busy || typeof getCurrentCameraAngle !== 'function') return;
    const angle = getCurrentCameraAngle();
    if (
      !angle ||
      !Number.isFinite(Number(angle.azimuthDeg)) ||
      !Number.isFinite(Number(angle.elevationDeg))
    ) {
      setErrorMsg('Switch to the 3D land view and rotate to choose a camera angle first.');
      return;
    }
    setBusy('capture-angle');
    setErrorMsg('');
    try {
      const shot = await renderLandOgWebglShot(effectiveParcel, visibleSculptures, {
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height,
        force: true,
        cameraAngle: angle
      });
      const canPersistRealShot =
        Boolean(shot?.isRealWebgl) &&
        (shot.expectedArtworkCount === 0 || shot.mountedArtworkCount > 0);
      if (!canPersistRealShot) {
        setErrorMsg(
          shot?.isRealWebgl
            ? '3D artworks are still loading — try capturing again in a moment.'
            : '3D WebGL capture is unavailable in this browser.'
        );
        return;
      }
      const composed = await composeBrandedOgPng({
        backgroundDataUrl: shot.dataUrl || '',
        mode: 'auto',
        parcel: effectiveParcel,
        sculptures: visibleSculptures,
        unitSystem,
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      if (!composed) {
        setErrorMsg('Could not compose 1200×630 share image from the current angle.');
        return;
      }
      setLocalComposedUrl(composed);
      autoSyncedKeyRef.current = `${parcelId}:${liveContentSig}`;
      const res = await api.updateLandOgSettings(parcelId, {
        autoPreviewDataUrl: composed,
        contentSig: liveContentSig,
        ogImageMode: 'auto',
        ...(ogMode === 'custom' ? { clearCustomImage: true } : {})
      });
      if (res?.settings) {
        setOgMode(normalizeLandOgImageMode(res.settings.ogImageMode));
        setCustomUrl(res.settings.ogCustomImageUrl || '');
        setAutoSnapshotUrl(res.settings.ogPreviewImageUrl || composed);
        setAutoSnapshotSig(res.settings.ogPreviewSig || liveContentSig);
        onOgSettingsUpdated?.(res.settings);
      } else {
        setOgMode('auto');
        if (ogMode === 'custom') setCustomUrl('');
        setAutoSnapshotUrl(composed);
        setAutoSnapshotSig(liveContentSig);
      }
      const angleSuffix = angle.label ? ` (${angle.label})` : '';
      onStatusMessage?.(`Saved 1200×630 share card from current 3D angle${angleSuffix}!`);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not capture current camera angle');
    } finally {
      setBusy('');
    }
  }

  async function handleCopyOgLink() {
    const shareUrl = buildLandOgShareUrl({
      parcelId,
      customName: parcel?.customName || landDisplayName,
      landName: landDisplayName,
      version: ogMeta.shareVersion
    });
    const ok = await copyToClipboard(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
    onStatusMessage?.(ok ? `Copied social OG share link for "${landDisplayName}"!` : shareUrl);
  }

  // Decide exact preview image to render in the 1200x630 card frame
  let displaySrc = '';
  let alreadyHasCenteredLogo = false;
  if (ogMode === 'logo') {
    displaySrc = localComposedUrl || '';
    alreadyHasCenteredLogo = Boolean(localComposedUrl);
  } else if (ogMode === 'custom' && customUrl) {
    displaySrc = customUrl;
    alreadyHasCenteredLogo = true;
  } else if (localComposedUrl) {
    displaySrc = localComposedUrl;
    alreadyHasCenteredLogo = true;
  } else if (isAutoFresh && autoSnapshotUrl) {
    displaySrc = autoSnapshotUrl;
    alreadyHasCenteredLogo = true;
  } else if (fallbackSvg) {
    displaySrc = fallbackSvg;
    alreadyHasCenteredLogo = false;
  } else {
    displaySrc = serverOgImageUrl;
    alreadyHasCenteredLogo = true;
  }

  const modeBadgeLabel =
    ogMode === 'logo'
      ? 'SPRAY.LAND Logo'
      : ogMode === 'custom'
      ? 'Custom Image'
      : 'Live 3D Preview';

  return (
    <div
      className={`land-og-preview-card ${compact ? 'is-compact' : ''}`}
      data-testid="land-og-preview-card"
      data-og-mode={ogMode}
      data-og-sig={liveContentSig}
    >
      <div className="land-og-preview-header">
        <div className="land-og-preview-heading">
          <XeroIcon emoji="🖼️" size={14} />
          <strong>Social Share Preview (X / Facebook)</strong>
          <span className="badge teal" style={{ fontSize: 9.5 }} data-testid="land-og-mode-badge">
            {modeBadgeLabel}
          </span>
        </div>
        <div className="land-og-preview-share-actions">
          <button
            type="button"
            className={`btn btn-xs ${copied ? 'is-copy-confirmed' : ''}`}
            data-testid="land-og-share-btn"
            onClick={() => {
              const shareUrl = buildLandOgShareUrl({
                parcelId,
                customName: parcel?.customName || landDisplayName,
                landName: landDisplayName,
                version: ogMeta.shareVersion
              });
              const syncedPreviewUrl =
                ogMode === 'custom'
                  ? customUrl
                  : ogMode === 'auto' && isAutoFresh
                    ? displaySrc || autoSnapshotUrl
                    : '';
              const opened = openShareHub({
                kind: 'land',
                parcelId,
                parcel: effectiveParcel,
                sculptures: visibleSculptures,
                title: landDisplayName,
                landName: landDisplayName,
                subtitle: parcelId,
                shareUrl,
                previewImageUrl: syncedPreviewUrl,
                isOwnLand: Boolean(isLandOwner),
                version: ogMeta.shareVersion
              });
              if (!opened) handleCopyOgLink();
            }}
            aria-label={`Share ${landDisplayName}`}
            title={`Share ${landDisplayName} (link, X, Instagram, QR & more)`}
          >
            <ShareIcon size={13} />
            <span>Share</span>
          </button>
        </div>
      </div>

      {/* Exact 1200x630 (1.91:1) Preview Frame as rendered on Signal, X.com, iMessage & Facebook */}
      <div className="land-og-preview-frame" data-testid="land-og-preview-frame">
        {displaySrc ? (
          <img
            src={displaySrc}
            alt={ogMeta.ogImageAlt || `Open Graph share preview for ${landDisplayName}`}
            className="land-og-preview-img"
            data-testid="land-og-preview-img"
          />
        ) : (
          <div className="land-og-logo-backdrop" data-testid="land-og-logo-fallback" />
        )}
        {!alreadyHasCenteredLogo &&
          (ogMode === 'logo' ? (
            <div
              className="land-og-centered-logo-overlay"
              data-testid="land-og-centered-logo-overlay"
              aria-hidden="true"
            >
              <BrandLogo variant="lockup" height={34} decorative />
            </div>
          ) : (
            <div
              className="land-og-header-overlay"
              data-testid="land-og-header-overlay"
              aria-hidden="true"
            >
              <div
                className="land-og-header-title-block"
                style={{ '--og-accent': headerInfo?.accentColor || '#00f5d4' }}
              >
                <span className="land-og-header-title">{headerInfo?.title || landDisplayName}</span>
                {headerInfo?.chips?.length > 0 && (
                  <div className="land-og-header-chips">
                    {headerInfo.chips.slice(0, 3).map((ch) => (
                      <span
                        key={ch.text}
                        className="land-og-header-chip"
                        style={{ color: ch.color, borderColor: ch.border, background: ch.bg }}
                      >
                        {ch.dot && (
                          <span className="land-og-header-dot" style={{ background: ch.dot }} />
                        )}
                        {ch.text}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="land-og-header-logo-pill">
                <BrandLogo variant="lockup" height={13} decorative />
              </div>
            </div>
          ))}
        <span className="land-og-dims-pill mono">
          1200 × 630 · {ogMode === 'auto' && isAutoFresh ? 'LIVE' : 'OG'}
        </span>
      </div>

      <div className="land-og-card-meta-strip">
        <span className="mono land-og-domain">spray.land</span>
        <span className="land-og-card-title">{ogMeta.ogTitle}</span>
        <span className="land-og-card-sub" data-testid="land-og-card-description">
          {ogMeta.ogDescription}
        </span>
      </div>

      {/* Land Holder Customization Controls */}
      {isLandOwner && (
        <div className="land-og-owner-controls" data-testid="land-og-owner-controls">
          <label className="land-og-toggle-row">
            <input
              type="checkbox"
              data-testid="land-og-preview-toggle"
              checked={ogMode !== 'logo'}
              disabled={Boolean(busy)}
              onChange={(e) => handleTogglePreviewEnabled(e.target.checked)}
            />
            <span>
              <strong>Show Land Preview Image</strong>
              <small>
                When off, shared links display only the SPRAY.LAND logo by default.
              </small>
            </span>
          </label>

          <div className="land-og-upload-row">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              data-testid="land-og-custom-upload"
              aria-label="Upload custom land share image"
              onChange={handleCustomFileChange}
            />
            <button
              type="button"
              className={`btn btn-xs${busy === 'upload' ? ' is-spray-pending' : ''}`}
              data-testid="land-og-upload-btn"
              disabled={Boolean(busy)}
              onClick={() => fileInputRef.current?.click()}
            >
              {busy === 'upload' ? (
                <SprayCanPendingLoader size={14} label="Uploading…" testId="land-og-upload-spray-loader" />
              ) : (
                <>
                  <XeroIcon emoji="📤" size={12} />{' '}
                  {customUrl ? 'Replace Custom Image' : 'Upload Custom Image'}
                </>
              )}
            </button>

            {ogMode === 'custom' && (
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                data-testid="land-og-reset-auto-btn"
                disabled={Boolean(busy)}
                onClick={handleResetToAuto3D}
              >
                {busy === 'reset' ? (
                  <SprayCanPendingLoader size={13} label="Resetting…" testId="land-og-reset-spray-loader" />
                ) : (
                  'Use Auto 3D Preview'
                )}
              </button>
            )}

            {ogMode !== 'logo' && typeof getCurrentCameraAngle === 'function' && (
              <button
                type="button"
                className={`btn btn-xs land-og-capture-angle-btn${busy === 'capture-angle' ? ' is-spray-pending' : ''}`}
                data-testid="land-og-capture-angle-btn"
                disabled={Boolean(busy)}
                onClick={handleCaptureCurrentCameraAngle}
                title="Capture 1200×630 share card from your current 3D camera angle (still auto-updates when new art is added)"
              >
                {busy === 'capture-angle' ? (
                  <SprayCanPendingLoader
                    size={13}
                    label="Capturing…"
                    testId="land-og-capture-angle-spray-loader"
                  />
                ) : (
                  <>
                    <XeroIcon emoji="📷" size={12} /> Use Current Angle
                  </>
                )}
              </button>
            )}

            {ogMode === 'auto' && (
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                data-testid="land-og-refresh-btn"
                disabled={Boolean(busy)}
                onClick={handleRefreshAutoSnapshot}
                title="Re-capture a fresh automatic best-angle 3D preview now"
              >
                {busy === 'refresh' ? (
                  <SprayCanPendingLoader size={13} label="Capturing…" testId="land-og-refresh-spray-loader" />
                ) : (
                  '↻ Refresh 3D'
                )}
              </button>
            )}

            <span className="land-og-suggested-dims mono" data-testid="land-og-suggested-dims">
              Suggested: {RECOMMENDED_OG_DIMENSIONS.width} × {RECOMMENDED_OG_DIMENSIONS.height} px (
              {RECOMMENDED_OG_DIMENSIONS.ratioLabel})
            </span>
          </div>

          {errorMsg && (
            <div className="land-og-error" role="alert" data-testid="land-og-error">
              ⚠️ {errorMsg}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
