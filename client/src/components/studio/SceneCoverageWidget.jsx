import React from 'react';
import { formatShortLength, useMeasurementUnits } from '../../utils/measurementUnits.js';
import BrandLogo from '../BrandLogo.jsx';
import InfoTip from '../InfoTip.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import XeroIcon from '../XeroIcon.jsx';

export default function SceneCoverageWidget({
  sceneScan,
  orbStatus,
  scanBoxCollapsed,
  onToggleCollapse,
  dockOpen,
  mode,
  hasArSelectCard = false,
  onRefreshOrbRescan,
  mappingRestartPrompt = null,
  onRestartMapping = null,
  onStartFresh = null,
  calibrationState = null,
  calibrationReadiness = null,
  calibrationLoss = null,
  calibrationJustLocked = false,
  cameraReady = true,
  needsGyroTap = false,
  motionPermission = 'prompt',
  locationPermission = 'prompt',
  onActivateSensors = null,
  onEnableIosGyro = null,
  onRetryCameraAccess = null,
  onRetryLocation = null,
  sensorStatus = null,
  voxelCount = 0,
  hasUnsavedArt = false,
  onFinishAndPublish = null,
  showWebXrPreCalPrompt = false,
  webxrSupported = false,
  webxrActive = false,
  webxrStarting = false,
  onStartWebXrPreCal = null,
  onSkipWebXrPreCal = null,
  onExploreLands = null,
  onOpenNearbyObjects = null,
  dismissedReason = '',
  stuckHint = false,
  pendingChatLabel = '',
  onCancelPendingChat = null
}) {
  const { unitSystem } = useMeasurementUnits();
  const activeLoss = mappingRestartPrompt || calibrationLoss || null;
  const needsRestart = Boolean(activeLoss || calibrationState === 'lost');
  const resolvedState = needsRestart
    ? 'lost'
    : calibrationState || (sceneScan?.optimal ? 'calibrated' : 'calibrating');
  const isCalibrated = resolvedState === 'calibrated';
  if (dismissedReason && !isCalibrated) {
    return null;
  }
  const isRelocalizing = resolvedState === 'relocalizing';
  const isWebXrFullscreenUpgrade = Boolean(
    showWebXrPreCalPrompt && !needsRestart && isCalibrated && !webxrActive
  );
  const isCenteredOverlay =
    isWebXrFullscreenUpgrade || resolvedState === 'calibrating' || resolvedState === 'lost';
  const effectiveCameraReady = Boolean(cameraReady || webxrActive);

  const progressPct = isCalibrated
    ? 100
    : Number.isFinite(calibrationReadiness?.progressPct)
      ? calibrationReadiness.progressPct
      : Number(sceneScan?.coveragePct || 0);
  const sweepTarget = calibrationReadiness?.sweepTarget || sceneScan?.targetCount || 7;
  const orbTarget = calibrationReadiness?.orbTarget || 2;
  const orbKeyframes = Number(orbStatus?.keyframes || 0);
  const checks = calibrationReadiness?.checks || null;
  const gpsAccuracyM = checks?.gpsAccuracyM ?? sensorStatus?.gpsAccuracyM ?? null;
  const hasGps = Boolean(checks?.gps || gpsAccuracyM !== null);

  const rawSectors =
    Array.isArray(sceneScan?.sectors) && sceneScan.sectors.length === 12
      ? sceneScan.sectors
      : Array.from({ length: 12 }, (_, idx) => idx < Number(sceneScan?.scannedCount || 0));
  const logoComplete = Boolean(isCalibrated || progressPct >= 100);
  const revealedTileCount = logoComplete ? rawSectors.length : rawSectors.filter(Boolean).length;
  const nextTargetIndex = (() => {
    if (logoComplete || !effectiveCameraReady) return -1;
    const explicit = Number(sceneScan?.nextTargetIndex);
    if (Number.isInteger(explicit) && explicit >= 0 && explicit < rawSectors.length && !rawSectors[explicit]) {
      return explicit;
    }
    return rawSectors.findIndex((lit) => !lit);
  })();
  const nextTargetArrow = (() => {
    const dir = String(sceneScan?.nextTargetDirection || '');
    if (dir === 'left') return '←';
    if (dir === 'right') return '→';
    if (dir === 'up') return '↑';
    if (dir === 'down') return '↓';
    return '◎';
  })();

  const handleManualRestart = (e) => {
    e?.stopPropagation?.();
    onRestartMapping?.('manual');
  };
  const handlePromptRestart = () => {
    onRestartMapping?.(activeLoss?.code || activeLoss?.reason || 'device_moved');
  };
  const handleStartFreshClick = () => {
    onStartFresh?.();
  };

  const renderTechnicalInfoTip = ({ preCal = false } = {}) => (
    <span className="calibration-info-tip" data-testid="calibration-tech-info-tip">
      <InfoTip
        title={preCal ? 'Fullscreen AR Details' : 'How AR Calibration Works'}
        mode="popover"
        align="right"
      >
        <div className="calibration-tech-info-body" data-testid="calibration-tech-info-body">
          {preCal ? (
            <>
              <p className="calibration-tech-info-copy">
                Your space is calibrated. <strong>Fullscreen Enhanced AR</strong> uses{' '}
                <strong>6-DoF ARCore (WebXR)</strong> hardware visual-inertial odometry with
                compass &amp; ORB landmark anchors for steadier, centimeter-level world lock.
              </p>
              <p className="calibration-tech-info-copy">
                Staying in <strong>Standard View</strong> keeps cross-browser Gyro + ORB visual
                matching. Change this anytime in Profile ⚙️ Settings.
              </p>
            </>
          ) : (
            <>
              <p className="calibration-tech-info-copy">
                Moving your phone captures multi-angle <strong>ORB visual landmarks</strong> and
                fuses camera frames with <strong>gyroscope/compass</strong> and <strong>GPS</strong>{' '}
                so your 3D art stays anchored in real space.
              </p>
              <p className="calibration-tech-info-copy">
                Holding steady on a well-lit, detailed view with strong ORB landmarks and GPS
                triggers <strong>Quick-Lock</strong> automatically.
              </p>
            </>
          )}
          <div className="calibration-signal-chips">
            {webxrActive && (
              <span className="cal-chip ok" data-testid="cal-chip-webxr">
                ✓ 6-DoF
              </span>
            )}
            {checks?.quickLock && (
              <span className="cal-chip ok" data-testid="cal-chip-quicklock">
                ✓ Quick-Lock
              </span>
            )}
            <span
              className={`cal-chip ${effectiveCameraReady && !calibrationReadiness?.lensOccluded ? 'ok' : 'warn'}`}
            >
              {effectiveCameraReady ? '✓' : '·'} Cam
            </span>
            <span className={`cal-chip ${checks?.motion !== false && !needsGyroTap ? 'ok' : 'warn'}`}>
              {checks?.motion !== false && !needsGyroTap ? '✓' : '·'} Motion
            </span>
            <span className={`cal-chip ${checks?.orb || orbKeyframes >= orbTarget ? 'ok' : ''}`}>
              {checks?.orb || orbKeyframes >= orbTarget ? '✓' : '·'} ORB {Math.min(orbKeyframes, 3)}/
              {orbTarget}
            </span>
            <span className={`cal-chip ${hasGps ? 'ok' : 'muted'}`}>
              {hasGps && gpsAccuracyM !== null
                ? `GPS ±${formatShortLength(gpsAccuracyM, unitSystem, { decimals: 0, compact: true })}`
                : hasGps
                ? '✓ GPS'
                : 'GPS…'}
            </span>
          </div>
          <div className="scene-scan-precision mono">
            ±
            {formatShortLength(sceneScan?.precisionMeters ?? 2.4, unitSystem, {
              decimals: 2,
              compact: true
            })}{' '}
            · {orbStatus?.engine || 'Gyro+ORB'} ({orbKeyframes}/3)
            {orbStatus?.relocalizedInliers > 0 ? ` · ${orbStatus.relocalizedInliers} pts` : ''}
            {orbStatus?.packStatus === 'no_pack'
              ? ' · Scan space on mobile to calibrate Visual Match'
              : ''}
          </div>
        </div>
      </InfoTip>
    </span>
  );

  // Minimized icon docked right above the side-scroll tool selector caption when calibrated
  if (!isCenteredOverlay && scanBoxCollapsed) {
    return (
      <div
        className={`scene-scan-box hud-interactive collapsed minimized-fab ${
          isRelocalizing ? 'relocalizing' : 'optimal'
        } ${calibrationJustLocked ? 'just-locked' : ''} ${
          dockOpen || mode === 'transform' ? 'hide-on-dock-mobile' : ''
        } ${hasArSelectCard ? 'hide-on-ar-card' : ''}`.trim()}
        data-testid="scene-coverage-widget"
        data-placement="above-carousel"
        data-calibration-state={resolvedState}
        data-needs-restart="false"
        role="region"
        aria-label="AR calibration status icon"
      >
        {calibrationJustLocked && (
          <span className="calibration-just-locked-pill" role="status">
            {calibrationReadiness?.quickLocked ? 'Quick-Locked!' : 'Calibrated!'}
          </span>
        )}
        <button
          type="button"
          className="calibration-minimized-icon-btn"
          data-testid="calibration-minimized-fab"
          onClick={onToggleCollapse}
          aria-label={
            isRelocalizing
              ? 'Checking AR alignment'
              : 'Space lined up — tap for setup details'
          }
          title={
            isRelocalizing
              ? 'Checking AR alignment…'
              : 'Ready to draw (100%) — tap for details'
          }
        >
          <span className={`calibration-dot ${isRelocalizing ? 'pulsing' : 'locked'}`} />
          <XeroIcon emoji={isRelocalizing ? '📡' : '🎯'} size={15} />
        </button>
        {onRestartMapping && (
          <button
            type="button"
            className="scene-scan-refresh calibration-mini-refresh"
            data-testid="scene-scan-refresh-btn"
            onClick={handleManualRestart}
            aria-label="Restart setup scan"
            title="Scan your space again"
          >
            <XeroIcon emoji="🔄" size={11} />
          </button>
        )}
      </div>
    );
  }

  // Post-calibration Fullscreen AR prompt shown AFTER standard calibration locks
  // on ARCore-capable devices (configurable on/off in Profile ⚙️ Settings).
  if (isWebXrFullscreenUpgrade) {
    return (
      <div
        className={`scene-scan-box hud-interactive is-centered is-webxr-precal optimal ${
          dockOpen || mode === 'transform' ? 'hide-on-dock-mobile' : ''
        }`}
        data-testid="scene-coverage-widget"
        data-placement="center"
        data-calibration-state="calibrated"
        data-calibration-phase="webxr-fullscreen-upgrade"
        data-needs-restart="false"
        role="dialog"
        aria-label="Fullscreen AR"
      >
        <div className="scene-scan-header" data-testid="webxr-precalibration-prompt">
          <div className="scene-scan-title">
            <XeroIcon emoji="✨" size={15} />
            <span className="calibration-card-heading">Fullscreen AR</span>
          </div>
          <div className="scene-scan-header-actions">{renderTechnicalInfoTip({ preCal: true })}</div>
        </div>
        <div className="webxr-precal-body">
          <p className="webxr-precal-copy">Go fullscreen for a steadier view?</p>
          <div className="webxr-precal-actions">
            <button
              type="button"
              className={`btn btn-primary calibration-inline-cta${webxrStarting ? ' is-spray-pending' : ''}`}
              data-testid="webxr-precalibration-start-btn"
              disabled={webxrStarting}
              onClick={() => onStartWebXrPreCal?.()}
            >
              {webxrStarting ? (
                <SprayCanPendingLoader size={15} label="Opening…" />
              ) : (
                <>
                  <XeroIcon emoji="✨" size={14} /> Go Fullscreen
                </>
              )}
            </button>
            <button
              type="button"
              className="btn btn-xs webxr-precal-skip-btn"
              data-testid="webxr-precalibration-skip-btn"
              disabled={webxrStarting}
              onClick={() => onSkipWebXrPreCal?.()}
            >
              Stay Here
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Front-and-center calibration card (initial calibration or lost calibration)
  // OR expanded diagnostics popover when user taps the minimized icon
  const statusTag = needsRestart
    ? activeLoss?.movedSubstantially
      ? 'MOVED'
      : 'RESET'
    : isRelocalizing
      ? 'SYNCING'
      : isCalibrated
        ? 'READY'
        : `${Math.min(sceneScan?.scannedCount ?? 0, sweepTarget)}/${sweepTarget}`;

  const centerHeadline = needsRestart
    ? activeLoss?.title || 'Line Up Your Space'
    : calibrationReadiness?.headline || 'Gentle Tilt to Set Up';

  const rawHint = needsRestart
    ? activeLoss?.summary || 'Tilt your phone gently in a small circle to line things back up.'
    : calibrationReadiness?.subHint ||
      sceneScan?.hint ||
      'Gently tilt your phone in a small circle to fill the logo';
  const activeHint =
    !needsRestart && effectiveCameraReady && /allow camera access/i.test(String(rawHint || ''))
      ? 'Gently tilt your phone in a small circle to fill the logo'
      : rawHint;

  return (
    <div
      className={`scene-scan-box hud-interactive ${
        isCenteredOverlay ? 'is-centered' : 'is-popover'
      } ${
        needsRestart
          ? 'needs-restart'
          : isRelocalizing
            ? 'relocalizing'
            : isCalibrated
              ? 'optimal'
              : 'scanning'
      } ${dockOpen || mode === 'transform' ? 'hide-on-dock-mobile' : ''}`}
      data-testid="scene-coverage-widget"
      data-placement={isCenteredOverlay ? 'center' : 'above-carousel'}
      data-calibration-state={resolvedState}
      data-needs-restart={needsRestart ? 'true' : 'false'}
      role={isCenteredOverlay ? 'dialog' : 'region'}
      aria-label={isCenteredOverlay ? 'Space setup required' : 'AR setup details'}
    >
      <div
        className="scene-scan-header"
        data-testid={isCenteredOverlay ? 'calibration-center-card' : 'calibration-status-popover'}
      >
        <div className="scene-scan-title">
          <XeroIcon
            emoji={needsRestart ? '⚠️' : isCalibrated ? '✅' : '✨'}
            size={isCenteredOverlay ? 15 : 12}
          />
          {isCenteredOverlay ? (
            <span className="calibration-card-heading">{centerHeadline}</span>
          ) : (
            <span className="mono">{progressPct}%</span>
          )}
          <span className="scene-scan-tag">{statusTag}</span>
        </div>
        <div className="scene-scan-header-actions">
          {isCenteredOverlay && !needsRestart && (
            <span className="mono calibration-pct-badge">{progressPct}%</span>
          )}
          {renderTechnicalInfoTip({ preCal: false })}
          {onRestartMapping && (
            <button
              type="button"
              className={`scene-scan-refresh ${needsRestart ? 'is-attention' : ''}`}
              data-testid="scene-scan-refresh-btn"
              onClick={handleManualRestart}
              aria-label="Restart scene mapping"
              title="Scan your space again"
            >
              <XeroIcon emoji="🔄" size={11} />
            </button>
          )}
          {!isCenteredOverlay && (
            <button
              type="button"
              className="scene-scan-collapse"
              onClick={onToggleCollapse}
              aria-label="Collapse scene coverage window"
              title="Minimize above tool selector"
            >
              <XeroIcon emoji="➖" size={11} />
            </button>
          )}
        </div>
      </div>

      {needsRestart ? (
        <div
          className="scene-scan-restart-banner"
          data-testid="scene-scan-restart-banner"
          role="alert"
        >
          <div className="scene-scan-restart-msg">{activeHint}</div>
          {voxelCount > 0 && (
            <div className="calibration-preserved-note" data-testid="calibration-preserved-note">
              Your {voxelCount} placed block{voxelCount === 1 ? '' : 's'} are safely preserved.
            </div>
          )}
          <div className="calibration-action-row">
            {(voxelCount > 0 || hasUnsavedArt) && typeof onFinishAndPublish === 'function' && (
              <button
                type="button"
                className="btn btn-primary calibration-inline-cta"
                data-testid="calibration-finish-publish-btn"
                onClick={() => onFinishAndPublish()}
              >
                <XeroIcon emoji="✅" size={13} /> Finish &amp; Publish Art
              </button>
            )}
            {!effectiveCameraReady && onRetryCameraAccess && (
              <button
                type="button"
                className="btn btn-primary calibration-inline-cta"
                data-testid="calibration-retry-camera-btn"
                onClick={() => onRetryCameraAccess()}
              >
                <XeroIcon emoji="📷" size={13} /> Resume Camera
              </button>
            )}
            {!effectiveCameraReady && onExploreLands && (
              <button
                type="button"
                className="btn calibration-inline-cta"
                data-testid="calibration-explore-lands-btn"
                onClick={() => onExploreLands()}
              >
                <XeroIcon emoji="🗺️" size={13} /> Explore 3D Lands
              </button>
            )}
            {onRestartMapping && (
              <button
                type="button"
                className="scene-scan-restart-btn"
                data-testid="scene-scan-restart-btn"
                onClick={handlePromptRestart}
              >
                <XeroIcon emoji="🔄" size={12} /> Scan Again
              </button>
            )}
            {Boolean(activeLoss?.canStartFresh || activeLoss?.movedSubstantially) &&
              voxelCount > 0 &&
              onStartFresh && (
                <button
                  type="button"
                  className="btn calibration-start-fresh-btn"
                  data-testid="calibration-start-fresh-btn"
                  onClick={handleStartFreshClick}
                >
                  Start Fresh
                </button>
              )}
          </div>
        </div>
      ) : (
        <>
          {isCenteredOverlay &&
            (!effectiveCameraReady || needsGyroTap || motionPermission === 'denied') && (
              <div
                className="calibration-signal-chips"
                data-testid="calibration-sensor-status-row"
                style={{ justifyContent: 'center' }}
              >
                <span className={`cal-chip ${effectiveCameraReady ? 'ok' : 'warn'}`}>
                  {effectiveCameraReady ? '✓' : '·'} Cam
                </span>
                <span
                  className={`cal-chip ${
                    checks?.motion && !needsGyroTap && motionPermission !== 'denied' ? 'ok' : 'warn'
                  }`}
                >
                  {checks?.motion && !needsGyroTap && motionPermission !== 'denied' ? '✓' : '·'}{' '}
                  Motion
                </span>
                <span
                  className={`cal-chip ${
                    hasGps && locationPermission !== 'denied'
                      ? 'ok'
                      : locationPermission === 'denied'
                      ? 'warn'
                      : 'muted'
                  }`}
                >
                  {hasGps ? '✓ GPS' : locationPermission === 'denied' ? '· GPS Off' : '· GPS'}
                </span>
              </div>
            )}
          {isCenteredOverlay && !effectiveCameraReady && (onActivateSensors || onRetryCameraAccess || onExploreLands) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
              {(onActivateSensors || onRetryCameraAccess) && (
                <button
                  type="button"
                  className="btn btn-primary calibration-inline-cta"
                  data-testid="calibration-retry-camera-btn"
                  onClick={() => (onActivateSensors ? onActivateSensors() : onRetryCameraAccess?.())}
                >
                  <XeroIcon emoji={onActivateSensors ? '✨' : '📷'} size={14} />{' '}
                  {onActivateSensors ? 'Activate AR Sensors' : 'Enable / Retry Camera'}
                </button>
              )}
              {onExploreLands && (
                <button
                  type="button"
                  className="btn calibration-inline-cta"
                  data-testid="calibration-explore-lands-btn"
                  onClick={() => onExploreLands()}
                >
                  <XeroIcon emoji="🗺️" size={14} /> Explore 3D Lands / Map
                </button>
              )}
            </div>
          )}
          {isCenteredOverlay &&
            effectiveCameraReady &&
            (needsGyroTap || motionPermission === 'denied') &&
            (onEnableIosGyro || onActivateSensors) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                <button
                  type="button"
                  className="btn btn-primary calibration-inline-cta"
                  data-testid="calibration-enable-motion-btn"
                  onClick={() => (onEnableIosGyro ? onEnableIosGyro() : onActivateSensors?.())}
                >
                  <XeroIcon emoji="🧭" size={14} />{' '}
                  {motionPermission === 'denied' ? 'Retry Motion Access' : 'Allow Motion Access'}
                </button>
              </div>
            )}

          {/* Interactive 4x3 tile grid that reveals the SPRAY.LAND site logo as you scan around */}
          <div
            className={`scene-scan-window is-logo-reveal ${isCenteredOverlay ? 'is-large' : ''} ${
              logoComplete ? 'is-logo-complete' : ''
            }`}
            data-testid="calibration-logo-reveal"
            data-revealed-tiles={revealedTileCount}
            data-total-tiles={rawSectors.length}
            data-logo-complete={logoComplete ? 'true' : 'false'}
            aria-hidden="true"
          >
            <div className="scene-scan-logo-layer is-ghost">
              <BrandLogo
                variant="lockup"
                tone="dark"
                decorative
                height={isCenteredOverlay ? 44 : 26}
                className="scene-scan-logo-img"
              />
            </div>
            <div className="scene-scan-logo-layer is-vibrant">
              <BrandLogo
                variant="lockup"
                tone="dark"
                decorative
                height={isCenteredOverlay ? 44 : 26}
                className="scene-scan-logo-img"
              />
            </div>
            <div className="scene-scan-grid">
              {rawSectors.map((lit, i) => {
                const revealed = Boolean(lit || logoComplete);
                const isNextTarget = !revealed && isCenteredOverlay && i === nextTargetIndex;
                return (
                  <span
                    key={i}
                    className={`scene-scan-cell ${revealed ? 'scanned' : ''} ${
                      isNextTarget ? 'is-next-target' : ''
                    }`.trim()}
                    data-revealed={revealed ? 'true' : 'false'}
                    data-next-target={isNextTarget ? 'true' : undefined}
                  >
                    {isNextTarget && (
                      <span className="scene-scan-target-arrow" aria-hidden="true">
                        {nextTargetArrow}
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
            {!logoComplete && (
              <span
                className="scene-scan-dot"
                style={{
                  left: `${(sceneScan?.cursorX ?? 0.5) * 100}%`,
                  top: `${(sceneScan?.cursorY ?? 0.5) * 100}%`
                }}
              />
            )}
          </div>

          <div className="scene-scan-bar">
            <div className="scene-scan-bar-fill" style={{ width: `${progressPct}%` }} />
          </div>

          <div className="scene-scan-hint">{activeHint}</div>

          {isCenteredOverlay && !needsRestart && calibrationReadiness?.quickLockBuilding && (
            <div
              className="calibration-quick-lock-cue"
              data-testid="calibration-quick-lock-cue"
              role="status"
            >
              <XeroIcon emoji="✨" size={12} /> Strong view — hold steady to quick-lock
            </div>
          )}

          {isCenteredOverlay &&
            (pendingChatLabel ? (
              <div
                className="calibration-pending-chat-note"
                data-testid="calibration-pending-chat-note"
                role="status"
              >
                <span>
                  <XeroIcon emoji="💬" size={12} /> Opening <strong>{pendingChatLabel}</strong>{' '}
                  Chat automatically once calibrated
                </span>
                {onCancelPendingChat && (
                  <button
                    type="button"
                    className="calibration-pending-chat-cancel"
                    data-testid="calibration-cancel-pending-chat-btn"
                    onClick={() => onCancelPendingChat()}
                  >
                    Cancel
                  </button>
                )}
              </div>
            ) : (
              <div className="calibration-gate-note">
                Drawing unlocks automatically once calibrated
              </div>
            ))}

          {isCenteredOverlay && stuckHint && onOpenNearbyObjects && (
            <button
              type="button"
              className="btn btn-xs calibration-stuck-objects-btn"
              data-testid="calibration-stuck-nearby-objects-btn"
              onClick={() => onOpenNearbyObjects()}
            >
              <XeroIcon emoji="🧊" size={12} /> Having trouble? Browse Nearby Objects
            </button>
          )}

          {isCenteredOverlay && effectiveCameraReady && onExploreLands && (
            <button
              type="button"
              className="btn btn-xs calibration-skip-map-btn"
              data-testid="calibration-skip-to-map-btn"
              onClick={() => onExploreLands()}
            >
              <XeroIcon emoji="🗺️" size={12} /> Skip to 3D Map
            </button>
          )}

          {!isCenteredOverlay && isCalibrated && webxrSupported && !webxrActive && onStartWebXrPreCal && (
            <button
              type="button"
              className={`btn btn-xs btn-primary${webxrStarting ? ' is-spray-pending' : ''}`}
              data-testid="calibration-popover-fullscreen-ar-btn"
              disabled={webxrStarting}
              style={{ width: '100%', padding: '5px 8px', fontSize: 11, marginTop: 6 }}
              onClick={() => onStartWebXrPreCal()}
            >
              {webxrStarting ? (
                <SprayCanPendingLoader size={14} label="Opening…" />
              ) : (
                <>
                  <XeroIcon emoji="✨" size={11} /> Go Fullscreen AR
                </>
              )}
            </button>
          )}

          {!isCenteredOverlay && !hasGps && onRetryLocation && (
            <button
              type="button"
              className="btn btn-xs"
              data-testid="calibration-enable-gps-btn"
              style={{ width: '100%', padding: '4px 6px', fontSize: 10.5, marginTop: 4 }}
              onClick={() => onRetryLocation()}
            >
              <XeroIcon emoji="📍" size={11} /> Enable GPS to Add 3D Models
            </button>
          )}

          {!isCenteredOverlay && mode === 'preview' && onRefreshOrbRescan && (
            <button
              type="button"
              className="btn"
              style={{ width: '100%', padding: '3px 6px', fontSize: 10, marginTop: 4 }}
              onClick={onRefreshOrbRescan}
            >
              <XeroIcon emoji="🔄" size={10} /> Re-scan View
            </button>
          )}
        </>
      )}
    </div>
  );
}
