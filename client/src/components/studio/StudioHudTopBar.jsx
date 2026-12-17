import React, { useEffect, useRef, useState } from 'react';
import { buildWhatsNewUrl } from '../../../../shared/featureCatalog.mjs';
import { formatVerticalOffsetLabel } from '../../../../shared/altitudeDatum.mjs';
import { resolveLandDisplayName } from '../../../../shared/landVolume.mjs';
import { shouldShowFloorElevationButton } from '../../utils/arLandHelpers.js';
import { dispatchErrorResolveAction } from '../../utils/errorResolution.js';
import {
  buildLandChatLockNoticeOptions,
  evaluateLandChatAvailability,
  resolveLandChatTarget
} from '../../utils/landChatHelpers.js';
import {
  formatDistance,
  formatShortLength,
  useMeasurementUnits
} from '../../utils/measurementUnits.js';
import { describeCameraNeededAction } from '../../utils/permissionMessages.js';
import { notifySettingsSaved } from '../../utils/toastNotice.js';
import {
  hasUnseenWhatsNewRelease,
  markWhatsNewReleaseSeen,
  subscribeWhatsNewSeen
} from '../../utils/whatsNewSeen.js';
import NotificationCenter from '../NotificationCenter.jsx';
import InfoTip from '../InfoTip.jsx';
import UserHandleBadge from '../UserHandleBadge.jsx';
import XeroIcon from '../XeroIcon.jsx';
import MobilePairApprovalDropdown from './MobilePairApprovalDropdown.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';

export default function StudioHudTopBar({
  user,
  mode,
  dockOpen,
  location,
  pairedCode,
  videoRef = null,
  pairCodeInput = '',
  setPairCodeInput,
  pairError = '',
  onConnectPairCode,
  onDisconnectDesktopPair,
  mcpPairingsState = { mcpActive: false, activePairing: null, pairings: [] },
  mcpPairBusy = false,
  mcpPairNotice = '',
  setMcpPairNotice,
  repairNotice = null,
  onDismissRepairNotice = null,
  openPairHubSignal = null,
  onCreateMcpPairing,
  onDisconnectMcpPairing,
  onOpenAgentHandoff,
  onOpenLogin,
  voxels,
  onOpenInfo,
  onOpenCatalogSearch = null,
  hideCatalogSearch = false,
  hideAgentPrompt = false,
  catalogSearchGate = null,
  hasPlacedCatalogItem = false,
  onOpenProfile = null,
  editingSculpture,
  savingCanvasEdit,
  onSaveCanvasModification,
  onCancelCanvasModification,
  needsGyroTap,
  calibrationOverlayVisible = false,
  gyroFallbackActive,
  cameraReady,
  cameraRecovering = false,
  onEnableIosGyro,
  onRetryCameraAccess,
  onRetryLocation = null,
  onCameraRefreshNeeded = null,
  onFallbackToDesktopExplorer = null,
  sensorBanner,
  onDismissSensorBanner = null,
  arTargetedSculpture,
  arPinPreview,
  passkeyBusy,
  onEnrollPasskeyAndRetryPin,
  onInspectSculpture = null,
  arSelectHint,
  onDismissHint = null,
  originStatus,
  sceneScan,
  onOpenLoginFromHint,
  pendingSignatures = [],
  signatureHistory = [],
  pendingSigBusyId = '',
  pendingSigErrors = {},
  onMobileSignPending,
  onMobileRejectPending,
  onRefreshSignatures,
  mapOpen,
  nearbyCount,
  onOpenAreaMap,
  activeQuest = null,
  selectedPlinthSlot = null,
  onSnapToPlinthSlot = null,
  isInteractingWithLand = false,
  nearbyCameraLand = null,
  nearbyCameraLandCount = 0,
  activeLandVerticalFrame = null,
  onStepLandFloor = null,
  onNudgeLandFloor = null,
  onResetLandFloor = null,
  verticalLookCue = '',
  webxrActive = false,
  onInspectArLand = null,
  onOpenLandChat = null,
  onExitArLand = null,
  arExitLabel = 'Back to Draw',
  notifRefreshSignal = 0,
  onNotificationAction = null,
  onApprovalResolved = null,
  onPreviewPending = null,
  onNavigateToLand = null,
  onOpenActivities = null,
  onOpenGovernance = null,
  arLandTriggers = [],
  arLandLinks = [],
  onFireArTrigger = null,
  arSelectCardDismissed = false,
  onDismissArSelectCard = null
}) {
  const [pairHubOpen, setPairHubOpen] = useState(false);
  const [pairHubTab, setPairHubTab] = useState('pair');
  const [floorStepperOpen, setFloorStepperOpen] = useState(false);
  useEffect(() => {
    if (!nearbyCameraLand?.parcelId) {
      setFloorStepperOpen(false);
    }
  }, [nearbyCameraLand?.parcelId]);
  const [localDismissedCardKey, setLocalDismissedCardKey] = useState('');
  const [hasUnseenWhatsNew, setHasUnseenWhatsNew] = useState(() => hasUnseenWhatsNewRelease());
  const { unitSystem } = useMeasurementUnits(location);

  useEffect(() => {
    setHasUnseenWhatsNew(hasUnseenWhatsNewRelease());
    return subscribeWhatsNewSeen(() => {
      setHasUnseenWhatsNew(hasUnseenWhatsNewRelease());
    });
  }, []);

  useEffect(() => {
    if (!openPairHubSignal?.ts) return;
    setPairHubTab(openPairHubSignal.tab === 'pending' ? 'pending' : 'pair');
    setPairHubOpen(true);
  }, [openPairHubSignal]);

  useEffect(() => {
    const canShowFloor = shouldShowFloorElevationButton({
      activeLandVerticalFrame,
      hasStepHandler: Boolean(onStepLandFloor),
      parcelId: nearbyCameraLand?.parcelId
    });
    if (!canShowFloor) {
      setFloorStepperOpen(false);
    }
  }, [activeLandVerticalFrame, onStepLandFloor, nearbyCameraLand?.parcelId]);

  const needsRepairAlert = Boolean(
    repairNotice || mcpPairingsState?.needsRepair || mcpPairingsState?.expiringSoon
  );

  const pendingCount = pendingSignatures.length;
  const isPaired = Boolean(pairedCode || mcpPairingsState?.mcpActive);

  const togglePairHub = (preferredTab = '') => {
    if (pairHubOpen && (!preferredTab || preferredTab === pairHubTab)) {
      setPairHubOpen(false);
      return;
    }
    const nextTab = preferredTab || (pendingCount > 0 ? 'pending' : 'pair');
    setPairHubTab(nextTab);
    setPairHubOpen(true);
  };

  const showRedSensorError = Boolean(
    !cameraRecovering &&
      sensorBanner &&
      (dockOpen || !cameraReady || !location || gyroFallbackActive)
  );
  const showCameraFallbackBanner =
    !cameraRecovering &&
    !showRedSensorError &&
    !needsGyroTap &&
    (gyroFallbackActive || !cameraReady) &&
    !arSelectHint;
  const sensorNeedsGpsRetry = Boolean(
    !location && typeof onRetryLocation === 'function' && /location|gps/i.test(sensorBanner || '')
  );
  const hintNeedsCameraRetry = Boolean(
    !cameraReady && typeof onRetryCameraAccess === 'function' && /camera/i.test(arSelectHint || '')
  );
  const hintNeedsGpsRetry = Boolean(
    !location && typeof onRetryLocation === 'function' && /location|gps/i.test(arSelectHint || '')
  );
  const openLoginAction = onOpenLogin || onOpenLoginFromHint;
  const isSnapshotMode = mode === 'snapshot';
  const arSelectCardRef = useRef(null);
  const activeArCardKey = nearbyCameraLand?.isInside
    ? `land:${nearbyCameraLand.parcelId || ''}`
    : arTargetedSculpture?.sculpture?.id
    ? `sc:${arTargetedSculpture.sculpture.id}`
    : '';
  useEffect(() => {
    if (
      localDismissedCardKey &&
      (mode !== 'preview' || !activeArCardKey || localDismissedCardKey !== activeArCardKey)
    ) {
      setLocalDismissedCardKey('');
    }
  }, [localDismissedCardKey, mode, activeArCardKey]);
  const isCardDismissed = Boolean(
    arSelectCardDismissed ||
      (localDismissedCardKey && activeArCardKey && localDismissedCardKey === activeArCardKey)
  );
  const showArSelectCard = Boolean(
    !isInteractingWithLand &&
      mode === 'preview' &&
      (arTargetedSculpture || nearbyCameraLand?.isInside) &&
      !isCardDismissed
  );

  // Measure the live AR bottom card height into a CSS custom property on the HUD layer
  // so the centered Done pill always lifts cleanly above the card with zero overlap.
  useEffect(() => {
    const cardEl = arSelectCardRef.current;
    const hostEl =
      cardEl?.closest?.('.hud-layer') ||
      cardEl?.closest?.('.mobile-studio') ||
      cardEl?.parentElement ||
      null;
    if (!showArSelectCard || !cardEl || !hostEl) {
      if (hostEl) hostEl.style.removeProperty('--ar-select-card-height');
      return undefined;
    }
    const syncHeight = () => {
      const h = Math.ceil(cardEl.getBoundingClientRect?.().height || cardEl.offsetHeight || 0);
      if (h > 0) {
        hostEl.style.setProperty('--ar-select-card-height', `${h}px`);
      }
    };
    syncHeight();
    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(syncHeight);
      observer.observe(cardEl);
    }
    return () => {
      observer?.disconnect();
      hostEl.style.removeProperty('--ar-select-card-height');
    };
  }, [showArSelectCard, arTargetedSculpture, nearbyCameraLand, arPinPreview, arLandTriggers, arLandLinks]);

  return (
    <>
      {/* Top-Left Mobile Account / Sign-In & Telemetry Stack (hidden in Snapshot Mode where ARSnapshotOverlay owns top-left) */}
      {!isSnapshotMode && (
      <div className="mobile-top-hud-left hud-interactive">
        {isInteractingWithLand ? (
          <button
            type="button"
            className="top-mini-pill ar-land-exit-pill"
            data-testid="ar-land-exit-top-btn"
            onClick={onExitArLand}
            aria-label={arExitLabel}
          >
            <span aria-hidden="true">←</span>
            <span>{arExitLabel}</span>
          </button>
        ) : user ? (
          <button
            type="button"
            className="top-mini-pill mobile-profile-pill"
            data-testid="mobile-profile-btn"
            onClick={onOpenProfile}
            aria-label={user.username ? `Open profile @${user.username}` : 'Open profile'}
            title="Open Profile, edit @username, bio, icon & header banner"
          >
            <UserHandleBadge user={user} fallback="Creator" size="xs" />
          </button>
        ) : (
          <button
            type="button"
            className="top-mini-pill mobile-signin-pill"
            data-testid="mobile-signin-btn"
            onClick={openLoginAction}
            aria-label="Sign in with Google"
            title="Sign in with Google to save drafts, claim land, and mint AR sculptures"
          >
            <XeroIcon emoji="🔐" size={13} />
            <span>Sign In</span>
          </button>
        )}

        {!isInteractingWithLand && dockOpen && (
          <div className="pol-pill">
            <XeroIcon emoji={location ? '📍' : '⏳'} size={13} />
            <span>
              {location
                ? `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`
                : 'Acquiring GPS'}
            </span>
            {location?.altitude != null && (
              <>
                <span>|</span>
                <XeroIcon emoji="⛰️" size={13} />
                <span>{formatShortLength(location.altitude, unitSystem, { decimals: 0 })}</span>
              </>
            )}
            <span>|</span>
            <XeroIcon emoji="🧱" size={13} />
            <span>{voxels.length}</span>
            {pairedCode && (
              <>
                <span>|</span>
                <XeroIcon emoji="🔗" size={13} />
                <span>{pairedCode}</span>
              </>
            )}
          </div>
        )}
      </div>
      )}

      {/* Top-Right Mobile Controls & Pair/Approvals Hub (keeps Notifications accessible even while interacting with land or in Snapshot Mode) */}
      {isInteractingWithLand || isSnapshotMode ? (
      <div className="mobile-top-hud-right hud-interactive" data-testid="ar-land-top-right-hud">
        <div className="mobile-top-hud-row">
          {!isSnapshotMode && typeof onOpenActivities === 'function' && (
            <button
              type="button"
              className="mobile-gov-btn"
              data-testid="mobile-activities-btn"
              onClick={() => onOpenActivities()}
              aria-label="Activities and Games Gallery"
              title="Playable Activities, Starter Gallery & Visual Activity Builder"
            >
              <XeroIcon emoji="🎮" size={16} />
            </button>
          )}
          {!isSnapshotMode && typeof onOpenGovernance === 'function' && (
            <button
              type="button"
              className="mobile-gov-btn"
              data-testid="mobile-governance-btn"
              onClick={() => onOpenGovernance()}
              aria-label="Land Governance & Proposals"
              title="Governance: Create & Manage Proposals, Governed Lands"
            >
              <XeroIcon emoji="🏛️" size={17} />
            </button>
          )}
          <NotificationCenter
            user={user}
            variant="mobile"
            refreshSignal={notifRefreshSignal}
            pendingApprovals={pendingSignatures}
            onApprovalResolved={onApprovalResolved}
            onAction={onNotificationAction}
          />
        </div>
      </div>
      ) : (
      <div className="mobile-top-hud-right hud-interactive">
        <div className="mobile-top-hud-row">
          {typeof onOpenActivities === 'function' && (
            <button
              type="button"
              className="mobile-gov-btn"
              data-testid="mobile-activities-btn"
              onClick={() => onOpenActivities()}
              aria-label="Activities and Games Gallery"
              title="Playable Activities, Starter Gallery & Visual Activity Builder"
            >
              <XeroIcon emoji="🎮" size={16} />
            </button>
          )}
          {typeof onOpenGovernance === 'function' && (
            <button
              type="button"
              className="mobile-gov-btn"
              data-testid="mobile-governance-btn"
              onClick={() => onOpenGovernance()}
              aria-label="Land Governance & Proposals"
              title="Governance: Create & Manage Proposals, Governed Lands"
            >
              <XeroIcon emoji="🏛️" size={17} />
            </button>
          )}
          <NotificationCenter
            user={user}
            variant="mobile"
            refreshSignal={notifRefreshSignal}
            pendingApprovals={pendingSignatures}
            onApprovalResolved={onApprovalResolved}
            onAction={onNotificationAction}
          />
          <button
            type="button"
            data-pair-hub-trigger="1"
            data-testid="mobile-pair-hub-btn"
            className={`top-mini-pill pair-hub-pill ${pairHubOpen ? 'active' : ''} ${
              isPaired ? 'is-paired' : ''
            } ${pendingCount > 0 ? 'has-pending' : ''}`}
            onClick={() => togglePairHub()}
            aria-label={
              pendingCount > 0
                ? `Pairing and Approvals (${pendingCount} pending)`
                : 'Pairing and Approvals'
            }
            aria-expanded={pairHubOpen}
            aria-haspopup="dialog"
            title="Pair Desktop QR, copy Agent Connector, and approve pending agent requests"
          >
            <XeroIcon emoji="🔗" size={13} />
            <span>{isPaired ? 'Paired' : 'Pair'}</span>
            {isPaired && <span className="pair-live-dot" aria-hidden="true" />}
            {pendingCount > 0 && (
              <span
                className="pair-notify-badge"
                data-testid="mobile-pending-pill"
                aria-label={`${pendingCount} pending approvals`}
              >
                {pendingCount}
              </span>
            )}
          </button>

          <a
            href={buildWhatsNewUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className={`info-fab-inline mobile-whats-new-btn${hasUnseenWhatsNew ? '' : ' is-seen'}`}
            data-testid="mobile-whats-new-btn"
            data-has-unseen={hasUnseenWhatsNew ? '1' : '0'}
            onClick={() => {
              markWhatsNewReleaseSeen();
              setHasUnseenWhatsNew(false);
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                markWhatsNewReleaseSeen();
                setHasUnseenWhatsNew(false);
              }
            }}
            aria-label={
              hasUnseenWhatsNew
                ? "What's New — new updates available (opens in a new tab)"
                : "What's New — view latest features and changelog (opens in a new tab)"
            }
            title={
              hasUnseenWhatsNew
                ? "What's New on SPRAY.LAND — new updates!"
                : "What's New on SPRAY.LAND"
            }
          >
            <XeroIcon emoji="✨" size={16} alt="What's New" />
            {hasUnseenWhatsNew && (
              <span
                className="mobile-whats-new-dot"
                data-testid="mobile-whats-new-dot"
                aria-hidden="true"
              />
            )}
          </a>

          <button
            type="button"
            className="info-fab-inline"
            onClick={onOpenInfo}
            aria-label="Info and Terms"
            title="Info & Terms"
          >
            <XeroIcon emoji="ℹ️" size={19} label="Info" />
          </button>
        </div>

        {((pendingCount > 0 && !pairHubOpen) || (needsRepairAlert && !pairHubOpen)) && (
          <div className="mobile-top-hud-subrow">
            {pendingCount > 0 && !pairHubOpen && (
              <button
                type="button"
                data-pair-hub-trigger="1"
                data-testid="mobile-pending-alert-pill"
                className="pending-alert-pill"
                onClick={() => togglePairHub('pending')}
                aria-label={`Review ${pendingCount} pending approval${pendingCount === 1 ? '' : 's'}`}
              >
                <XeroIcon emoji="🔔" size={12} />
                <span>
                  {pendingCount} pending approval{pendingCount === 1 ? '' : 's'}
                </span>
                <span aria-hidden="true">▾</span>
              </button>
            )}

            {needsRepairAlert && !pairHubOpen && (
              <button
                type="button"
                data-pair-hub-trigger="1"
                data-testid="mobile-repair-pill"
                className="pending-alert-pill is-repair"
                onClick={() => togglePairHub('pair')}
                aria-label="Re-pair needed — open pairing panel"
              >
                <XeroIcon emoji="🔗" size={12} />
                <span>Re-pair needed</span>
                <span aria-hidden="true">▾</span>
              </button>
            )}
          </div>
        )}

        <MobilePairApprovalDropdown
          open={pairHubOpen}
          activeTab={pairHubTab}
          onSelectTab={setPairHubTab}
          onClose={() => setPairHubOpen(false)}
          user={user}
          onOpenLogin={onOpenLogin || onOpenLoginFromHint}
          videoRef={videoRef}
          onCameraRefreshNeeded={onCameraRefreshNeeded}
          pairCodeInput={pairCodeInput}
          setPairCodeInput={setPairCodeInput}
          pairedCode={pairedCode}
          pairError={pairError}
          onConnectPairCode={onConnectPairCode}
          onDisconnectDesktopPair={onDisconnectDesktopPair}
          mcpPairingsState={mcpPairingsState}
          mcpPairBusy={mcpPairBusy}
          mcpPairNotice={mcpPairNotice}
          setMcpPairNotice={setMcpPairNotice}
          repairNotice={repairNotice}
          onDismissRepairNotice={onDismissRepairNotice}
          onCreateMcpPairing={onCreateMcpPairing}
          onDisconnectMcpPairing={onDisconnectMcpPairing}
          onOpenAgentHandoff={onOpenAgentHandoff}
          pendingSignatures={pendingSignatures}
          signatureHistory={signatureHistory}
          pendingSigBusyId={pendingSigBusyId}
          pendingSigErrors={pendingSigErrors}
          onMobileSignPending={onMobileSignPending}
          onMobileRejectPending={onMobileRejectPending}
          onPreviewPending={onPreviewPending}
          onNavigateToLand={onNavigateToLand}
          onRefreshSignatures={onRefreshSignatures}
        />
      </div>
      )}

      {/* Unified Non-Overlapping Vertical HUD Status & Alert Stack (hidden in clean Camera Snapshot Mode) */}
      {!isSnapshotMode && (
      <div
        className={`mobile-hud-stack ${dockOpen ? 'has-pol' : ''} ${
          isInteractingWithLand ? 'is-land-inspect' : ''
        }`}
      >
        {!isInteractingWithLand &&
          nearbyCameraLand &&
          (mode === 'draw' || mode === 'preview') &&
          (onInspectArLand || nearbyCameraLand.isInside) && (() => {
            const isAddingArt = mode === 'draw' && Boolean(nearbyCameraLand.isInside);
            const isFrozenAdding = isAddingArt && Boolean(nearbyCameraLand.isFrozen);
            const pillClass = `ar-nearby-land-pill hud-interactive ${
              nearbyCameraLand.isInside ? 'is-inside' : ''
            } ${isFrozenAdding ? 'is-frozen-land' : isAddingArt ? 'is-adding-art' : ''}`;
            const pillEmoji = isFrozenAdding
              ? '❄️'
              : isAddingArt
              ? '🎨'
              : nearbyCameraLand.isInside
              ? '✨'
              : '📍';
            const pillPrefix = isFrozenAdding
              ? 'Frozen Land: '
              : isAddingArt
              ? 'Adding Art to: '
              : nearbyCameraLand.isInside
              ? 'On Land: '
              : 'Near: ';
            const pillAria = isAddingArt
              ? `Adding art to ${nearbyCameraLand.displayName}`
              : `Inspect nearby land ${nearbyCameraLand.displayName}`;
            const vDeltaY = Number(activeLandVerticalFrame?.totalDeltaY || 0);
            const vSource = activeLandVerticalFrame?.source || 'same-plane';
            const vFmt = formatVerticalOffsetLabel(vDeltaY, unitSystem);
            const hasFloorOffset = vSource !== 'same-plane' && Math.abs(vDeltaY) >= 0.25;
            const showFloorControl = shouldShowFloorElevationButton({
              activeLandVerticalFrame,
              hasStepHandler: Boolean(onStepLandFloor),
              parcelId: nearbyCameraLand?.parcelId
            });
            const fineStepM = unitSystem === 'metric' ? 0.5 : 0.3048;
            const fineDownLabel = unitSystem === 'metric' ? '−0.5m' : '−1ft';
            const fineUpLabel = unitSystem === 'metric' ? '+0.5m' : '+1ft';
            const toggleLabel =
              vFmt.relation === 'below'
                ? `↓ ${vFmt.floors}F`
                : vFmt.relation === 'above'
                ? `↑ ${vFmt.floors}F`
                : hasFloorOffset
                ? vFmt.shortBadge
                : 'Floor';
            const resetTitle =
              Math.abs(Number(activeLandVerticalFrame?.manualDeltaY || 0)) >= 0.05
                ? 'Tap to reset manual floor offset'
                : vSource === 'gps-auto'
                ? 'Tap to override GPS and snap to same floor'
                : 'Same floor as viewer';
            return (
              <div className="ar-nearby-land-banner-stack hud-interactive">
                <div className="ar-nearby-land-pill-row hud-interactive">
                  <button
                    type="button"
                    className={pillClass}
                    data-testid="ar-nearby-land-pill"
                    data-parcel-id={nearbyCameraLand.parcelId}
                    data-adding-to-land={isAddingArt && !isFrozenAdding ? 'true' : 'false'}
                    data-frozen-land={isFrozenAdding ? 'true' : 'false'}
                    data-land-name={nearbyCameraLand.displayName}
                    onClick={() => onInspectArLand?.(nearbyCameraLand)}
                    aria-label={pillAria}
                  >
                    <span className="ar-nearby-land-pill-main">
                      <XeroIcon emoji={pillEmoji} size={13} />
                      <span className="ar-nearby-land-pill-label">
                        {pillPrefix}
                        <strong>{nearbyCameraLand.displayName}</strong>
                        {isFrozenAdding ? ' · View only' : ''}
                      </span>
                      {!nearbyCameraLand.isInside && nearbyCameraLand.edgeDistanceMeters !== undefined && (
                        <span className="ar-nearby-land-pill-dist mono">
                          {formatDistance(nearbyCameraLand.edgeDistanceMeters, unitSystem, { compact: true })}
                        </span>
                      )}
                      {nearbyCameraLand.isOwned && (
                        <span className="ar-nearby-land-pill-own">👑</span>
                      )}
                    </span>
                    {onInspectArLand && (
                      <span className="ar-nearby-land-pill-cta">
                        {nearbyCameraLandCount > 1 ? `+${nearbyCameraLandCount - 1} · ` : ''}
                        Details ▸
                      </span>
                    )}
                  </button>
                  {showFloorControl && (
                    <button
                      type="button"
                      className={`ar-floor-offset-toggle hud-interactive ${
                        vFmt.relation === 'below'
                          ? 'is-below'
                          : vFmt.relation === 'above'
                          ? 'is-above'
                          : hasFloorOffset
                          ? 'is-active'
                          : ''
                      } ${floorStepperOpen ? 'is-open' : ''}`}
                      data-testid="ar-floor-offset-toggle"
                      data-vertical-relation={vFmt.relation}
                      aria-expanded={floorStepperOpen}
                      aria-label={`Adjust land floor height (${vFmt.fullBadge})`}
                      title={`Land floor level: ${vFmt.fullBadge}`}
                      onClick={() => setFloorStepperOpen((open) => !open)}
                    >
                      {vFmt.relation === 'same' && !hasFloorOffset && (
                        <XeroIcon emoji="🏢" size={12} />
                      )}
                      <span>{toggleLabel}</span>
                    </button>
                  )}
                </div>

                {showFloorControl && floorStepperOpen && (
                  <div
                    className="ar-floor-stepper hud-interactive"
                    data-testid="ar-floor-stepper"
                    role="group"
                    aria-label={`Floor offset for ${nearbyCameraLand.displayName}`}
                  >
                    <button
                      type="button"
                      className="ar-floor-stepper-btn is-step"
                      data-testid="ar-floor-step-down"
                      title="Move land 1 floor lower (I'm upstairs)"
                      aria-label="Move land 1 floor lower"
                      onClick={() => onStepLandFloor?.(nearbyCameraLand.parcelId, -1)}
                    >
                      ↓ −1F
                    </button>
                    <button
                      type="button"
                      className="ar-floor-stepper-btn is-nudge"
                      data-testid="ar-floor-nudge-down"
                      title={`Nudge land lower (${fineDownLabel})`}
                      aria-label={`Nudge land lower by ${fineDownLabel}`}
                      onClick={() => onNudgeLandFloor?.(nearbyCameraLand.parcelId, -fineStepM)}
                    >
                      {fineDownLabel}
                    </button>
                    <button
                      type="button"
                      className={`ar-floor-stepper-status ${
                        vFmt.relation === 'below'
                          ? 'is-below'
                          : vFmt.relation === 'above'
                          ? 'is-above'
                          : ''
                      }`}
                      data-testid="ar-floor-reset"
                      title={resetTitle}
                      aria-label={`${vFmt.fullBadge}. ${resetTitle}`}
                      onClick={() =>
                        onResetLandFloor?.(
                          nearbyCameraLand.parcelId,
                          Number(activeLandVerticalFrame?.autoDeltaY || 0)
                        )
                      }
                    >
                      <span className="ar-floor-stepper-status-text">{vFmt.fullBadge}</span>
                      {vSource === 'gps-auto' && (
                        <span className="ar-floor-gps-tag" data-testid="ar-floor-gps-tag">
                          GPS
                        </span>
                      )}
                      {hasFloorOffset && (
                        <span className="ar-floor-reset-hint">↺</span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="ar-floor-stepper-btn is-nudge"
                      data-testid="ar-floor-nudge-up"
                      title={`Nudge land higher (${fineUpLabel})`}
                      aria-label={`Nudge land higher by ${fineUpLabel}`}
                      onClick={() => onNudgeLandFloor?.(nearbyCameraLand.parcelId, fineStepM)}
                    >
                      {fineUpLabel}
                    </button>
                    <button
                      type="button"
                      className="ar-floor-stepper-btn is-step"
                      data-testid="ar-floor-step-up"
                      title="Move land 1 floor higher (I'm downstairs)"
                      aria-label="Move land 1 floor higher"
                      onClick={() => onStepLandFloor?.(nearbyCameraLand.parcelId, 1)}
                    >
                      ↑ +1F
                    </button>
                  </div>
                )}

                {Boolean(verticalLookCue) && (
                  <div
                    className={`ar-vertical-look-cue ${
                      vFmt.relation === 'below'
                        ? 'is-below'
                        : vFmt.relation === 'above'
                        ? 'is-above'
                        : ''
                    }`}
                    data-testid="ar-vertical-look-cue"
                    role="status"
                    aria-live="polite"
                  >
                    {verticalLookCue}
                  </div>
                )}
              </div>
            );
          })()}

        {!isInteractingWithLand && editingSculpture && (
          <div
            className="mobile-hud-banner hud-interactive"
            style={{
              borderColor: 'rgba(0, 245, 212, 0.72)',
              background: 'rgba(10, 26, 30, 0.92)'
            }}
          >
            <span className="mobile-hud-banner-text">
              <XeroIcon emoji="🖌️" size={14} />
              <span>
                Editing {editingSculpture.title} ({voxels.length} blocks)
              </span>
            </span>
            <span className="mobile-hud-banner-actions">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={savingCanvasEdit}
                onClick={onSaveCanvasModification}
              >
                {savingCanvasEdit ? (
                  <SprayCanPendingLoader size={14} label="Saving…" testId="studio-save-edit-spray-loader" />
                ) : (
                  'Save Edit'
                )}
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={onCancelCanvasModification}
              >
                Cancel
              </button>
            </span>
          </div>
        )}

        {!isInteractingWithLand && mode === 'draw' && activeQuest && (
          <div
            className="surface-pill hud-interactive"
            style={{
              borderColor: activeQuest.firstSparkBoost
                ? 'rgba(255, 107, 53, 0.7)'
                : 'rgba(0, 245, 212, 0.5)'
            }}
          >
            <span className="surface-pill-label" style={{ maxWidth: 190 }}>
              {activeQuest.firstSparkBoost ? '🔥 First-Spark (2x XP)' : '🎨 Quest'}:{' '}
              {activeQuest.title}
            </span>
            {(activeQuest.slotOffsets || []).find((s) => !s.claimedBySculptureId) &&
              onSnapToPlinthSlot && (
                <button
                  type="button"
                  className={`surface-pill-btn ${selectedPlinthSlot ? 'active' : ''}`}
                  onClick={() =>
                    onSnapToPlinthSlot(
                      (activeQuest.slotOffsets || []).find((s) => !s.claimedBySculptureId)
                    )
                  }
                >
                  {selectedPlinthSlot ? '✅ Snapped' : '🪑 Snap to Plinth'}
                </button>
              )}
          </div>
        )}

        {cameraRecovering && (
          <div
            className="mobile-hud-banner hud-interactive"
            data-testid="camera-recovering-banner"
            role="status"
            aria-live="polite"
          >
            <span className="mobile-hud-banner-text">
              <XeroIcon emoji="🔄" size={14} />
              <span>Refreshing AR camera…</span>
            </span>
          </div>
        )}

        {!isInteractingWithLand && showRedSensorError && (
          <div
            className="mobile-hud-banner hud-interactive is-error"
            data-testid="mobile-error-banner"
            role="status"
            aria-live="polite"
          >
            <span className="mobile-hud-banner-text">
              <XeroIcon emoji="⚠️" size={14} />
              <span>{sensorBanner}</span>
            </span>
            <span className="mobile-hud-banner-actions">
              {!cameraReady && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={onRetryCameraAccess}
                >
                  Retry Camera
                </button>
              )}
              {!cameraReady &&
                onFallbackToDesktopExplorer &&
                /no (rear )?camera|camera not found|open on a phone/i.test(String(sensorBanner || '')) && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    data-testid="camera-fallback-desktop-btn"
                    onClick={onFallbackToDesktopExplorer}
                  >
                    <XeroIcon emoji="🗺️" size={12} /> 3D Explorer &amp; QR
                  </button>
                )}
              {sensorNeedsGpsRetry && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={onRetryLocation}
                >
                  Retry GPS
                </button>
              )}
              {onDismissSensorBanner && (
                <button
                  type="button"
                  className="btn btn-xs mobile-banner-dismiss is-red-close-btn"
                  onClick={onDismissSensorBanner}
                  aria-label="Dismiss alert"
                  title="Dismiss"
                >
                  <XeroIcon emoji="❌" size={11} />
                </button>
              )}
            </span>
          </div>
        )}

        {!isInteractingWithLand && showCameraFallbackBanner && (
          <div
            className="mobile-hud-banner hud-interactive is-warn"
            role="status"
            aria-live="polite"
          >
            <span className="mobile-hud-banner-text">
              <XeroIcon emoji={!cameraReady ? '📷' : '👆'} size={14} />
              <span>
                {!cameraReady
                  ? describeCameraNeededAction()
                  : 'Motion sensors off — drag screen to aim, or enable Motion in Settings.'}
              </span>
            </span>
            {!cameraReady && (
              <span className="mobile-hud-banner-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={onRetryCameraAccess}
                >
                  Retry Camera
                </button>
              </span>
            )}
          </div>
        )}

        {arSelectHint &&
          !(isInteractingWithLand && arSelectHint.includes('Mapping complete')) &&
          (() => {
            const hintLooksBlocked =
              !isInteractingWithLand &&
              (originStatus.originBlocked ||
                /calibrat|frozen|camera|gps|location|walk inside|walk onto|cannot|could not|blocked|no longer active|sign in/i.test(
                  arSelectHint || ''
                ));
            const hintIsMappingComplete =
              !isInteractingWithLand &&
              sceneScan.optimal &&
              arSelectHint.includes('Mapping complete');
            return (
              <div
                className={`mobile-hud-banner hud-interactive ${
                  !isInteractingWithLand && originStatus.originBlocked
                    ? 'is-error'
                    : hintLooksBlocked
                      ? 'is-warn'
                      : hintIsMappingComplete
                        ? 'is-success'
                        : ''
                }`}
                data-testid="mobile-hud-hint-banner"
                role="status"
                aria-live="polite"
              >
                <span className="mobile-hud-banner-text">
                  <XeroIcon
                    emoji={
                      isInteractingWithLand
                        ? '👁️'
                        : originStatus.originBlocked || hintLooksBlocked
                          ? '⚠️'
                          : sceneScan.optimal
                            ? '✅'
                            : '🔒'
                    }
                    size={14}
                  />
                  <span>{arSelectHint}</span>
                </span>
                <span className="mobile-hud-banner-actions">
                  {!user && arSelectHint.includes('Sign in') && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={onOpenLoginFromHint}
                    >
                      Sign In
                    </button>
                  )}
                  {hintNeedsCameraRetry && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={onRetryCameraAccess}
                    >
                      Retry Camera
                    </button>
                  )}
                  {hintNeedsGpsRetry && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={onRetryLocation}
                    >
                      Retry GPS
                    </button>
                  )}
                  {onDismissHint && (
                    <button
                      type="button"
                      className="btn btn-xs mobile-banner-dismiss is-red-close-btn"
                      onClick={onDismissHint}
                      aria-label="Dismiss notice"
                      title="Dismiss"
                    >
                      <XeroIcon emoji="❌" size={11} />
                    </button>
                  )}
                </span>
              </div>
            );
          })()}

        {!isInteractingWithLand && mode === 'draw' && originStatus.originBlocked && !arSelectHint && (
          <div
            className="mobile-hud-banner origin-blocked-banner hud-interactive is-error"
            role="status"
            aria-live="polite"
          >
            <span className="mobile-hud-banner-text">
              <XeroIcon emoji="⚠️" size={14} />
              <span>{originStatus.reason || 'View blocked. Move object away from camera.'}</span>
            </span>
          </div>
        )}
      </div>
      )}

      {needsGyroTap && !calibrationOverlayVisible && (
        <button
          className="btn btn-primary"
          data-testid="enable-gyro-compass-btn"
          style={{
            position: 'absolute',
            top: isInteractingWithLand ? '36%' : '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 40
          }}
          onClick={onEnableIosGyro}
        >
          <XeroIcon emoji="🧭" size={18} />{' '}
          {isInteractingWithLand ? 'Enable Compass' : 'Enable Gyroscope 3D Brush'}
        </button>
      )}

      {showArSelectCard && (() => {
        // Chat is strictly Land-only: when standing inside a Land, ALWAYS keep the bottom card
        // anchored to the Land (never let aiming at a 3D object turn it into object chat).
        // When NOT inside a Land and aiming at a 3D object, render a read-only object sighting
        // card with zero Chat controls.
        const isOnLandCard = Boolean(nearbyCameraLand?.isInside);
        const targetSc = !isOnLandCard ? arTargetedSculpture?.sculpture || null : null;
        const activePin = (() => {
          if (!arPinPreview) return null;
          if (targetSc) {
            return arPinPreview.sculptureId === targetSc.id ? arPinPreview : null;
          }
          if (isOnLandCard) {
            const landSculptures = Array.isArray(nearbyCameraLand?.sculptures)
              ? nearbyCameraLand.sculptures
              : [];
            const matchesLandSculpture =
              (arTargetedSculpture?.sculpture?.parcelId === nearbyCameraLand.parcelId &&
                arPinPreview.sculptureId === arTargetedSculpture.sculpture.id) ||
              landSculptures.some((s) => s?.id === arPinPreview.sculptureId);
            return matchesLandSculpture ? arPinPreview : null;
          }
          return null;
        })();
        const matchingLand =
          nearbyCameraLand &&
          (!targetSc || nearbyCameraLand.parcelId === targetSc.parcelId)
            ? nearbyCameraLand
            : null;
        const targetLandLabel = isOnLandCard
          ? resolveLandDisplayName(
              {
                customName: nearbyCameraLand.customName || '',
                displayName: nearbyCameraLand.displayName || ''
              },
              { defaultName: 'Land' }
            )
          : resolveLandDisplayName(
              {
                customName: targetSc.parcelName || '',
                displayName: targetSc.landDisplayName || '',
                firstSculptureTitle: targetSc.title || ''
              },
              { defaultName: 'Land' }
            );
        const targetChatAvail = isOnLandCard
          ? evaluateLandChatAvailability({
              land: nearbyCameraLand,
              displayName: targetLandLabel,
              isDesktop: false,
              isSignedIn: Boolean(user),
              userId: user?.id || '',
              user,
              cameraReady: cameraReady !== false || Boolean(webxrActive),
              hasLocation: Boolean(location),
              unitSystem
            })
          : null;
        const resolveTargetChatLock = () => {
          if (!isOnLandCard || !targetChatAvail) return;
          const res = targetChatAvail.resolution || null;
          if (res?.actionType === 'get_directions' && res.href) {
            if (typeof window !== 'undefined' && typeof window.open === 'function') {
              window.open(res.href, '_blank', 'noopener,noreferrer');
            }
            return;
          }
          const pendingTarget = resolveLandChatTarget(nearbyCameraLand, targetLandLabel);
          dispatchErrorResolveAction({
            actionType: res?.actionType || 'enable_camera',
            parcelId: nearbyCameraLand?.parcelId || '',
            land: nearbyCameraLand || null,
            chatTarget: pendingTarget,
            rayHitDistanceM: 0,
            pinPreviewData: activePin || null,
            returnToChat: true,
            source: 'chat',
            href: res?.href || '',
            code: targetChatAvail.code || ''
          });
        };
        const notifyTargetChatLocked = () => {
          if (!isOnLandCard || !targetChatAvail) return;
          notifySettingsSaved(
            targetChatAvail.reason,
            buildLandChatLockNoticeOptions(targetChatAvail, {
              onResolve: resolveTargetChatLock,
              isDesktop: false
            })
          );
        };
        const openBottomCardChat = () => {
          if (!isOnLandCard || !targetChatAvail) return;
          if (!targetChatAvail.canChat) {
            notifyTargetChatLocked();
            return;
          }
          if (typeof onOpenLandChat === 'function') {
            const canonicalTarget = resolveLandChatTarget(nearbyCameraLand, targetLandLabel);
            onOpenLandChat(nearbyCameraLand, canonicalTarget);
          }
        };
        const cardTitle = isOnLandCard ? targetLandLabel : targetSc.title;
        const landSculptureCount = Array.isArray(nearbyCameraLand?.sculptures)
          ? nearbyCameraLand.sculptures.length
          : 0;
        const cardDescription = isOnLandCard
          ? nearbyCameraLand?.curationNote || ''
          : targetSc.description || '';
        const inspectableLand = matchingLand || (isOnLandCard ? nearbyCameraLand : null);
        const handleBottomCardClick = () => {
          if (isOnLandCard) {
            openBottomCardChat();
            return;
          }
          if (targetSc && typeof onInspectSculpture === 'function') {
            onInspectSculpture(targetSc);
          } else if (inspectableLand && typeof onInspectArLand === 'function') {
            onInspectArLand(inspectableLand);
          }
        };
        return (
          <div
            ref={arSelectCardRef}
            className={`ar-select-card hud-interactive${isOnLandCard ? ' is-on-land' : ''}`}
            data-testid="ar-select-card"
            data-on-land={isOnLandCard ? 'true' : 'false'}
            role="region"
            aria-label={
              isOnLandCard
                ? `On land ${targetLandLabel}`
                : `Selected sculpture ${targetSc.title}`
            }
            onClick={handleBottomCardClick}
          >
            {isOnLandCard && targetChatAvail && (
              <div
                className="ar-select-chat-fab-wrap"
                data-testid="ar-select-chat-fab-wrap"
                onClick={(e) => e.stopPropagation()}
              >
                {targetChatAvail.canChat ? (
                  <button
                    type="button"
                    className="ar-select-chat-fab is-strobing"
                    data-testid="ar-select-land-chat-btn"
                    data-locked="false"
                    data-shape="round"
                    data-strobing="true"
                    aria-label={`Chat at ${targetLandLabel}`}
                    title={`Chat at ${targetLandLabel}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openBottomCardChat();
                    }}
                  >
                    <XeroIcon emoji="💬" size={22} />
                    <span className="sr-only">Chat</span>
                  </button>
                ) : (
                  <>
                    <span data-testid="ar-select-land-chat-lock-info">
                      <InfoTip
                        title={targetChatAvail.title || 'Why Chat is locked'}
                        mode="popover"
                        align="right"
                      >
                        <div className="chat-lock-infotip-body">
                          <span>{targetChatAvail.reason}</span>
                          {targetChatAvail.resolution?.label && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary chat-lock-resolve-btn"
                              data-testid="ar-select-land-chat-resolve-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                resolveTargetChatLock();
                              }}
                            >
                              {targetChatAvail.resolution.label}
                            </button>
                          )}
                        </div>
                      </InfoTip>
                    </span>
                    <button
                      type="button"
                      className="ar-select-chat-fab is-action-locked"
                      data-testid="ar-select-land-chat-btn"
                      data-locked="true"
                      data-shape="round"
                      data-strobing="false"
                      aria-disabled="true"
                      aria-label={targetChatAvail.reason || `Chat locked at ${targetLandLabel}`}
                      title={targetChatAvail.reason || `Chat locked at ${targetLandLabel}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        notifyTargetChatLocked();
                      }}
                    >
                      <XeroIcon emoji="🔒" size={19} />
                      <span className="sr-only">Chat</span>
                    </button>
                  </>
                )}
              </div>
            )}

            <div
              className={`ar-select-card-head${
                isOnLandCard && targetChatAvail && !targetChatAvail.canChat ? ' has-lock-info' : ''
              }`}
            >
              <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                <div className="ar-select-title">
                  {cardTitle}
                  {isOnLandCard && nearbyCameraLand?.isOwned ? ' 👑' : ''}
                </div>
                <div className="ar-select-subtitle mono">
                  <span>
                    {isOnLandCard
                      ? `On Land${
                          landSculptureCount > 0
                            ? ` · ${landSculptureCount} artwork${landSculptureCount === 1 ? '' : 's'}`
                            : ''
                        }`
                      : `${Math.round(arTargetedSculpture.distanceM)}m away · ${targetLandLabel}`}
                  </span>
                  {inspectableLand && typeof onInspectArLand === 'function' && (
                    <button
                      type="button"
                      className="ar-select-land-details-btn"
                      data-testid="ar-select-land-details-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectArLand(inspectableLand);
                      }}
                    >
                      Details ▸
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="ar-select-dismiss-btn"
                data-testid="ar-select-card-dismiss-btn"
                aria-label={isOnLandCard ? `Hide ${targetLandLabel} card` : `Dismiss ${cardTitle} card`}
                title="Hide card"
                onClick={(e) => {
                  e.stopPropagation();
                  if (typeof onDismissArSelectCard === 'function') {
                    onDismissArSelectCard();
                  } else if (activeArCardKey) {
                    setLocalDismissedCardKey(activeArCardKey);
                  }
                }}
              >
                ✕
              </button>
            </div>

            {cardDescription && <div className="ar-select-desc">{cardDescription}</div>}

            {(arLandTriggers.length > 0 || arLandLinks.length > 0) && (
              <div
                className="ar-primitives-quick-row"
                data-testid="ar-primitives-quick-row"
                onClick={(e) => e.stopPropagation()}
              >
                {arLandTriggers.slice(0, 2).map((trg) => (
                  <button
                    key={trg.id}
                    type="button"
                    className="btn btn-xs btn-primary ar-prim-pill"
                    data-testid={`ar-quick-trigger-${trg.id}`}
                    onClick={() => onFireArTrigger?.(trg)}
                  >
                    ⚡ {trg.name}
                  </button>
                ))}
                {arLandLinks.slice(0, 2).map((lnk) =>
                  lnk.targetUrl ? (
                    <a
                      key={lnk.id}
                      className="btn btn-xs btn-outline ar-prim-pill"
                      href={lnk.targetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      🔗 {lnk.title}
                    </a>
                  ) : (
                    <span key={lnk.id} className="btn btn-xs btn-outline ar-prim-pill">
                      🔗 {lnk.title}
                    </span>
                  )
                )}
              </div>
            )}

            {activePin?.status === 'loading' && (
              <div className="ar-select-pin locked">
                <XeroIcon emoji="⏳" size={12} /> Unlocking pinned messages...
              </div>
            )}

            {activePin?.status === 'unlocked' && activePin.pins.length > 0 && (
              <div className="ar-select-pin unlocked" data-testid="ar-select-pinned-message">
                <div style={{ fontWeight: 700, fontSize: 11, color: 'var(--accent-gold)', marginBottom: 2 }}>
                  <XeroIcon emoji="📌" size={12} /> Pinned Message ({activePin.pins.length})
                </div>
                {activePin.pins.slice(0, 2).map((p) => (
                  <div key={p.id} style={{ fontSize: 12, lineHeight: 1.35 }}>
                    &ldquo;{p.text}&rdquo;
                  </div>
                ))}
              </div>
            )}

            {activePin?.status === 'locked' && (
              <div className="ar-select-pin locked">
                <div>
                  <XeroIcon emoji="🔒" size={12} /> {activePin.error}
                </div>
                {activePin.needsPasskey && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ marginTop: 6, padding: '4px 9px', fontSize: 11 }}
                    disabled={passkeyBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onEnrollPasskeyAndRetryPin?.();
                    }}
                  >
                    <XeroIcon emoji="🛡️" size={12} />{' '}
                    {passkeyBusy ? (
                      <SprayCanPendingLoader size={14} label="Enrolling…" testId="studio-passkey-enroll-spray-loader" />
                    ) : (
                      'Enroll Passkey & Retry Unlock'
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {!isInteractingWithLand &&
        !isSnapshotMode &&
        !hideCatalogSearch &&
        typeof onOpenCatalogSearch === 'function' &&
        (() => {
          const catalogSearchBlocked = Boolean(catalogSearchGate && !catalogSearchGate.canPlace);
          return (
            <button
              type="button"
              className={`floating-catalog-search-btn hud-interactive ${
                hasPlacedCatalogItem ? 'is-active' : ''
              } ${catalogSearchBlocked ? 'is-blocked' : ''}`}
              data-testid="mobile-catalog-search-btn"
              data-placement-blocked={catalogSearchBlocked ? 'true' : 'false'}
              data-block-code={catalogSearchBlocked ? catalogSearchGate.code : 'ready'}
              onClick={onOpenCatalogSearch}
              aria-label={
                catalogSearchBlocked
                  ? `3D model search unavailable: ${catalogSearchGate.shortHint || catalogSearchGate.title}`
                  : 'Search premade 3D items to place'
              }
              title={
                catalogSearchBlocked
                  ? catalogSearchGate.message || 'Complete setup before placing 3D models'
                  : 'Search & place premade CC0 & open 3D models & emojis (Kenney, Quaternius, NASA, Khronos, Pixels, XeroEmoji)'
              }
            >
              <XeroIcon emoji="🔍" size={20} label="Search 3D" />
              <span
                className="floating-search-mini-badge"
                data-testid="floating-search-blocks-badge"
                aria-hidden="true"
              >
                <svg viewBox="0 0 18 18" width="13" height="13" fill="none">
                  {/* Top centered 3D block */}
                  <polygon points="9,1.2 12.6,3.1 9,5 5.4,3.1" fill="#00f5d4" />
                  <polygon points="5.4,3.1 9,5 9,8.4 5.4,6.5" fill="#00b89e" />
                  <polygon points="12.6,3.1 9,5 9,8.4 12.6,6.5" fill="#008f7a" />
                  {/* Bottom-left 3D block */}
                  <polygon points="5.2,8 8.8,9.9 5.2,11.8 1.6,9.9" fill="#ffd166" />
                  <polygon points="1.6,9.9 5.2,11.8 5.2,15.2 1.6,13.3" fill="#e0a82e" />
                  <polygon points="8.8,9.9 5.2,11.8 5.2,15.2 8.8,13.3" fill="#b88418" />
                  {/* Bottom-right 3D block */}
                  <polygon points="12.8,8 16.4,9.9 12.8,11.8 9.2,9.9" fill="#ff3e7f" />
                  <polygon points="9.2,9.9 12.8,11.8 12.8,15.2 9.2,13.3" fill="#d92662" />
                  <polygon points="16.4,9.9 12.8,11.8 12.8,15.2 16.4,13.3" fill="#a81a4a" />
                </svg>
              </span>
              {catalogSearchBlocked && (
                <span
                  className="floating-search-blocked-badge"
                  data-testid="floating-search-blocked-badge"
                  aria-hidden="true"
                >
                  🔒
                </span>
              )}
            </button>
          );
        })()}

      {!isInteractingWithLand && !isSnapshotMode && (
        <button
          type="button"
          className={`floating-map-btn hud-interactive ${mapOpen ? 'active' : ''}`}
          onClick={onOpenAreaMap}
          aria-label="Open Nearest Lands Map"
          title="Nearest Lands, Sculptures & Google Maps Directions"
        >
          <XeroIcon emoji="🗺️" size={22} />
          {nearbyCount > 0 && (
            <span className="floating-map-badge" data-testid="floating-map-badge">
              {nearbyCount}
            </span>
          )}
        </button>
      )}

      {!isInteractingWithLand &&
        !isSnapshotMode &&
        !hideAgentPrompt &&
        !dockOpen &&
        typeof onOpenAgentHandoff === 'function' && (
        <button
          type="button"
          className="floating-agent-prompt-btn hud-interactive"
          data-testid="floating-agent-prompt-btn"
          onClick={onOpenAgentHandoff}
          aria-label="Copy AI Agent Prompt for this location"
          title="Copy AI Agent Prompt — add to this land, claim new land, or engage like a human"
        >
          <XeroIcon emoji="📋" size={20} />
          <span className="floating-agent-mini-badge" aria-hidden="true">
            🤖
          </span>
        </button>
      )}
    </>
  );
}
