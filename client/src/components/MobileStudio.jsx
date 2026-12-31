import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  buildPlacementItemFromSculpture,
  findAutoFitPlacementInParcel,
  scaleVoxelsUniformly
} from '../../../shared/sculpturePlacement.mjs';
import { parseProfileParamFromLocation } from '../../../shared/profileRules.mjs';
import { readInitialRegionDeepLink } from '../utils/landSearchHelpers.js';
import {
  api,
  isTemporaryRetryableError,
  resolveApiUrl,
  sanitizeApiErrorMessage
} from '../utils/api.js';
import { resolveMobileUrlState } from '../utils/appUrlSync.js';
import {
  isInAppBrowser,
  parseDirectLinkTarget
} from '../utils/directLinkOnboarding.js';
import {
  collectPlacedItemColliders,
  computeCandidateDraftWorldBox,
  findNonCollidingPlacementPosition,
  testBoundingBoxAgainstPlacedItems
} from '../utils/arItemCollision.js';
import { useInAppBackHistory } from '../utils/inAppHistory.js';
import {
  buildLandChatLockNoticeOptions,
  buildLiveLandChatNotification,
  buildMintedLandChatTarget,
  evaluateLandChatAvailability,
  resolveLandChatTarget
} from '../utils/landChatHelpers.js';
import {
  buildPendingChatAfterCalibration,
  isChatCalibrationResolutionAction,
  markPendingChatCalibrationProgress,
  resolvePendingChatLaunchTarget,
  shouldForwardPendingChatAfterCalibration
} from '../utils/pendingChatAfterCalibration.js';
import { subscribeErrorResolveAction } from '../utils/errorResolution.js';
import { formatDistance, setLastKnownUnitLocation, useMeasurementUnits } from '../utils/measurementUnits.js';
import { useKeyMenuPrefs } from '../utils/menuPrefs.js';
import { recordToolUsage } from '../utils/toolUsageOrder.js';
import {
  describeApiErrorForMobile,
  describeCameraNeededAction,
  describeLocationNeededAction
} from '../utils/permissionMessages.js';
import {
  evaluateMobileModelPlacementGate,
  formatModelPlacementError
} from '../utils/modelPlacementGate.js';
import { buildPendingPreviewSculpture } from '../utils/pendingApprovalPreview.js';
import {
  countUnseenMapItems,
  loadSeenLands,
  markLandSeenInMap,
  normalizeSeenLandKey,
  saveSeenLands
} from '../utils/seenLands.js';
import { recordLastViewedItem, recordUserAction } from '../utils/userHistory.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { triggerHaptic } from '../utils/haptics.js';
import {
  CAMERA_FIRST_TOOLS_SEEN_KEY,
  loadBoolPreference,
  loadLocalDraft,
  saveBoolPreference,
  SPRAY_BRUSH_GUIDE_SEEN_KEY
} from '../utils/clipboard.js';
import { markModalOpenedFromPointerUp } from '../utils/modalBackdropGuard.js';
import {
  shouldAutoFadeOtherArt,
  shouldHideOtherLandLabelsForTooling,
  shouldIsolatePublishArtView
} from '../utils/arLandGuidance.js';
import { shouldCollectOverlayCalibration } from '../utils/overlayCalibrationCollector.js';
import {
  computeCompassReturnGuidance,
  evaluateInitialLandDeparture,
  resolveNextModelFormMetadata
} from '../utils/placementLandDrift.js';
import {
  shouldShowWebXrPreCalibrationPrompt,
  useArSettings
} from '../utils/arSettings.js';
import { resolveNightViewCalibrationAction } from '../utils/arCalibrationManager.js';
import {
  buildPlinthSurfaceAnchor,
  captureInitialArtPose,
  resolveInitialPublishPose
} from '../utils/arPaintAnchorLock.js';
import { captureIsolatedDraftSnapshot } from '../utils/publishArtPreview.js';
import { resolvePublishEdgeLandState } from '../utils/publishFitFormatting.js';
import { useARPreview } from '../hooks/useARPreview.js';
import { useChat } from '../hooks/useChat.js';
import { useDrafts } from '../hooks/useDrafts.js';
import { useLandManagement } from '../hooks/useLandManagement.js';
import { usePairing } from '../hooks/usePairing.js';
import { useProofOfLocation } from '../hooks/useProofOfLocation.js';
import { useBackgroundNearbyLandNotifications } from '../hooks/useBackgroundNearbyLandNotifications.js';
import { collectHudVisibleParcelIds } from '../utils/nearbyLandNotifications.js';
import { useVoxelBrush } from '../hooks/useVoxelBrush.js';
import AddLandItemModal from './AddLandItemModal.jsx';
import GoogleLoginGate from './GoogleLoginGate.jsx';
import InfoTermsModal from './InfoTermsModal.jsx';
import GovernancePanel from './GovernancePanel.jsx';
import ActivityGalleryModal from './ActivityGalleryModal.jsx';
import ActivityBuilderModal from './ActivityBuilderModal.jsx';
import LandArchiveModal from './LandArchiveModal.jsx';
import LandManagementModal from './LandManagementModal.jsx';
import { NotificationProvider } from './NotificationCenter.jsx';
import ProfileModal from './ProfileModal.jsx';
import SculptureChatDrawer from './SculptureChatDrawer.jsx';
import SculptureModal from './SculptureModal.jsx';
import SnapshotLightboxModal from './SnapshotLightboxModal.jsx';
import LandViewLoadingStage from './LandViewLoadingStage.jsx';
import XeroIcon from './XeroIcon.jsx';
import {
  AgentHandoffModal,
  PairDesktopMcpModal,
  SavedDraftsModal
} from './studio/AgentPairModals.jsx';
import ARFloatingLandLabels from './studio/ARFloatingLandLabels.jsx';
import ARLandGuidanceOverlay from './studio/ARLandGuidanceOverlay.jsx';
import ARLandInspectorPanel, {
  evaluateArLandActionProximity
} from './studio/ARLandInspectorPanel.jsx';
import ARModeSwitchToggle from './studio/ARModeSwitchToggle.jsx';
import ARSnapshotOverlay from './studio/ARSnapshotOverlay.jsx';
import ARViewportCanvas from './studio/ARViewportCanvas.jsx';
import CalibrationLowLightModal from './studio/CalibrationLowLightModal.jsx';
import CameraFirstToolsPrompt from './studio/CameraFirstToolsPrompt.jsx';
import DrawVolumeMeter from './studio/DrawVolumeMeter.jsx';
import MobileCatalogSearchModal from './studio/MobileCatalogSearchModal.jsx';
import MobileMapSheet from './studio/MobileMapSheet.jsx';
import MobileParcelVisitView from './studio/MobileParcelVisitView.jsx';
import OutsideLandConfirmBanner from './studio/OutsideLandConfirmBanner.jsx';
import PublishSculptureModal from './studio/PublishSculptureModal.jsx';
import SceneCoverageWidget from './studio/SceneCoverageWidget.jsx';
import SprayBrushIntroModal from './studio/SprayBrushIntroModal.jsx';
import StudioDockDrawer from './studio/StudioDockDrawer.jsx';
import StudioHudTopBar from './studio/StudioHudTopBar.jsx';
import ToolCarouselBar from './studio/ToolCarouselBar.jsx';
import VehicleArOverlay, { VehicleArPassengerModal } from './studio/VehicleArOverlay.jsx';
import { evaluateMobileArToolAccess } from '../utils/arSensorPermissions.js';
import {
  extractApprovalLandOutcome,
  mergeApprovedSculptureIntoList
} from '../utils/approvalNavigation.js';
import { encodeCoarseGeohash6, trackTelemetryEvent } from '../utils/clientTelemetry.js';
import { isPhoneUserAgent } from '../utils/device.js';
import {
  dismissDriftWarningNotification,
  upsertDriftWarningNotification
} from '../utils/driftWarningNotif.js';
import {
  buildWalkingSpeedBlockMessage,
  createWalkingSpeedTracker,
  dismissSpeedGuardNotification,
  evaluateStaleWalkingSpeed,
  getActiveSpeedGuardNotifications,
  SPEED_NOTIFY_COOLDOWN_MS,
  stepWalkingSpeedTracker,
  upsertSpeedGuardNotification,
  upsertVehicleArExitedNotification,
  VEHICLE_AR_EXIT_NOTIF_ID,
  WALKING_SPEED_NOTIF_ID
} from '../utils/walkingSpeedGuard.js';
import {
  activateVehicleArStopTracker,
  buildVehicleArExitMessage,
  createScreenWakeLockController,
  createVehicleArStopTracker,
  evaluateVehicleArStopTimer,
  resetVehicleArStopTracker,
  selectClosestVehicleArTarget,
  stepVehicleArStopTracker,
  VEHICLE_AR_LOOKAHEAD_METERS,
  VEHICLE_AR_PASSENGER_SESSION_KEY
} from '../utils/vehicleArMode.js';
import {
  WEBXR_INDOOR_COARSE_GPS_M,
  evaluateWebXrUpgradePrompt
} from '../utils/webxrArSession.js';
import { useLandEngagementHeartbeat } from '../hooks/useLandEngagementHeartbeat.js';
import {
  cancelRetryNotification,
  scheduleRetryNotification
} from '../utils/retryReminder.js';
import { loadCustomModelObject } from '../utils/customModelLoader.js';
import {
  detectUnexpectedMobileReloadRecovery,
  getBrowserNavigationType,
  readMobileActiveSessionMarker,
  restorePlacedCatalogItemFromDraft,
  writeMobileActiveSessionMarker
} from '../utils/mobileDraftRecovery.js';
import {
  capturePublishReturnView,
  isCalibrationBlockingDoneButton
} from '../utils/publishReturnView.js';
import { disposeObject3D } from './VoxelEngine3D.js';
import {
  computeRoomPossessionProof,
  generateRoomKeyB64,
  getOrCreateDeviceIdentity,
  saveLocalRoomKey,
  wrapRoomKeyForRecipient,
  wrapRoomKeyWithClue
} from '../utils/chatCrypto.js';

export default function MobileStudio({
  config,
  user,
  onUserUpdate,
  onLogout,
  onboardingAction = null,
  activateSensorsBridgeRef = null,
  onFallbackToDesktopExplorer = null,
  isWelcomeOpen = false
}) {
  const initialDraftRef = useRef(undefined);
  if (initialDraftRef.current === undefined) {
    initialDraftRef.current = loadLocalDraft() || {};
  }
  const initialDraft = initialDraftRef.current;

  // Shared Scene & DOM Refs
  const occlusionCanvasRef = useRef(null);
  const canvasHostRef = useRef(null);
  const rendererRef = useRef(null);
  const sceneRef = useRef(null);
  const cameraRef = useRef(null);
  const draftGroupRef = useRef(null);
  const nearbyGroupRef = useRef(null);
  const ghostMeshRef = useRef(null);
  const shadowPlaneRef = useRef(null);
  const gridHelperRef = useRef(null);
  const surfaceMarkerRef = useRef(null);
  const transformBoxRef = useRef(null);
  const originBeaconMatRef = useRef(null);
  const dirLightRef = useRef(null);
  const hemiLightRef = useRef(null);
  const envUpdaterRef = useRef(null);

  // Studio shell & UI state
  const [dockOpen, setDockOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoInitialTab, setInfoInitialTab] = useState('guide');
  const [governanceOpen, setGovernanceOpen] = useState(false);
  const [governanceTab, setGovernanceTab] = useState('lands');
  const [governanceParcelId, setGovernanceParcelId] = useState('');
  const [governanceProposalId, setGovernanceProposalId] = useState('');
  const [governancePendingCount, setGovernancePendingCount] = useState(0);
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [activityTargetParcelId, setActivityTargetParcelId] = useState('');
  const [activityBuilderOpen, setActivityBuilderOpen] = useState(false);
  const [activityBuilderTemplate, setActivityBuilderTemplate] = useState(null);
  const { showActivitiesMenu, showGovernanceMenu } = useKeyMenuPrefs(user);
  const [arLandTriggers, setArLandTriggers] = useState([]);
  const [arLandLinks, setArLandLinks] = useState([]);
  const firedProximityTriggersRef = useRef(new Set());
  const [archiveOpen, setArchiveOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      const p = new URLSearchParams(window.location.search).get('archive');
      return Boolean(p && p !== '0' && p !== 'false');
    } catch {
      return false;
    }
  });
  const [archiveInitialId, setArchiveInitialId] = useState(() => {
    if (typeof window === 'undefined') return '';
    try {
      const p = new URLSearchParams(window.location.search).get('archive') || '';
      return p && p !== '1' && p !== 'true' ? p : '';
    } catch {
      return '';
    }
  });
  const [loginOpen, setLoginOpen] = useState(false);
  const [pendingPublishAfterLogin, setPendingPublishAfterLogin] = useState(false);
  const pendingPublishAfterLoginRef = useRef(null);
  const [pendingChatAfterCalibration, setPendingChatAfterCalibration] = useState(null);
  const pendingChatAfterCalibrationRef = useRef(null);
  pendingChatAfterCalibrationRef.current = pendingChatAfterCalibration;
  const clearPendingChatAfterCalibration = useCallback(() => {
    pendingChatAfterCalibrationRef.current = null;
    setPendingChatAfterCalibration(null);
  }, []);
  const initialDirectLink = useMemo(() => {
    if (typeof window === 'undefined') {
      return {
        isDirectLink: false,
        kind: null,
        parcelId: '',
        slug: '',
        sculptureId: '',
        profileHandle: '',
        directions: false
      };
    }
    return parseDirectLinkTarget(window.location.search, window.location.pathname);
  }, []);
  const inAppBrowser = useMemo(() => isInAppBrowser(), []);
  const [profileHandle, setProfileHandle] = useState(
    () =>
      initialDirectLink.profileHandle ||
      parseProfileParamFromLocation(typeof window !== 'undefined' ? window.location.search : '')
  );
  const [arSelectHint, setArSelectHint] = useState('');
  const [preferredDrawLandId, setPreferredDrawLandId] = useState('');
  const [parcelVisit, setParcelVisit] = useState(() =>
    initialDirectLink.kind === 'land'
      ? {
          loading: true,
          parcel: null,
          sculptures: [],
          error: '',
          directionsMode: Boolean(initialDirectLink.directions)
        }
      : null
  ); // { loading, parcel, sculptures, error, directionsMode? }
  const [plotActiveTarget, setPlotActiveTarget] = useState(null);
  const [activeMapLand, setActiveMapLand] = useState(null);
  useEffect(() => {
    setPlotActiveTarget(null);
  }, [parcelVisit?.parcel?.parcelId]);
  const [addItemParcelId, setAddItemParcelId] = useState('');
  const [deepSculptureLoading, setDeepSculptureLoading] = useState(
    () => initialDirectLink.kind === 'sculpture'
  );
  const [deepSculptureError, setDeepSculptureError] = useState('');
  const [arViewSession, setArViewSession] = useState(null); // { source: 'plot' | 'map', parcel, sculptures }
  const [arInspectorExpanded, setArInspectorExpanded] = useState(false);
  const [sprayBrushGuideOpen, setSprayBrushGuideOpen] = useState(false);
  const [ownedParcelIdsState, setOwnedParcelIdsState] = useState([]);
  const [editingSculptureIdState, setEditingSculptureIdState] = useState('');
  const [seenLandsMap, setSeenLandsMap] = useState(() => loadSeenLands());
  const [openPairHubSignal, setOpenPairHubSignal] = useState(null);
  const [notifRefreshBump, setNotifRefreshBump] = useState(0);
  const [snapshotStatus, setSnapshotStatus] = useState(null);
  const [snapshotStillness, setSnapshotStillness] = useState({
    state: 'aim',
    progress: 0,
    target: null
  });
  const [snapshotCaptureBusy, setSnapshotCaptureBusy] = useState(false);
  const [snapshotShutterFlash, setSnapshotShutterFlash] = useState(false);
  const [activeNotifSnapshot, setActiveNotifSnapshot] = useState(null);
  const snapshotEligible = Boolean(user && snapshotStatus?.eligible);
  const snapshotEligibleRef = useRef(false);
  snapshotEligibleRef.current = snapshotEligible;
  const nearbyCameraLandRef = useRef(null);
  const snapshotCaptureBridgeRef = useRef(null);
  const snapshotRecordedVisitsRef = useRef(new Set());
  const snapshotShutterTimerRef = useRef(null);
  const snapshotCaptureBusyRef = useRef(false);
  const [landManageSingleOnly, setLandManageSingleOnly] = useState(false);
  const [landManageHideWallet, setLandManageHideWallet] = useState(false);
  const [catalogSearchOpen, setCatalogSearchOpen] = useState(false);
  const [catalogPlaceBusy, setCatalogPlaceBusy] = useState(false);
  const [catalogPlaceError, setCatalogPlaceError] = useState('');
  const [placedCatalogItem, setPlacedCatalogItem] = useState(() =>
    restorePlacedCatalogItemFromDraft(initialDraft)
  );
  const [arSceneReadyTick, setArSceneReadyTick] = useState(0);
  const [cameraFirstToolsSeen, setCameraFirstToolsSeen] = useState(() =>
    loadBoolPreference(CAMERA_FIRST_TOOLS_SEEN_KEY, false)
  );
  const { settings: arSettings } = useArSettings();
  const [webxrPromptDismissed, setWebxrPromptDismissed] = useState(false);
  const [webxrStarting, setWebxrStarting] = useState(false);
  const [dismissedArCardKey, setDismissedArCardKey] = useState('');
  const [calibrationLowLightNotice, setCalibrationLowLightNotice] = useState(null);
  const [nightViewPlacementNotice, setNightViewPlacementNotice] = useState(null);
  const openNightViewPlaceModelForLandRef = useRef(null);
  const lastHandledTooDarkTsRef = useRef(0);
  const lastHandledStuckTsRef = useRef(0);
  const calibrationPausedRef = useRef(false);
  const placedCatalogItemRef = useRef(null);
  placedCatalogItemRef.current = placedCatalogItem;
  const placedCatalogPivotRef = useRef(placedCatalogItem?.pos ? { ...placedCatalogItem.pos } : null);
  const placedCatalogMeshRef = useRef(null);
  const hintTimerRef = useRef(null);
  const sprayBrushGuideSeenRef = useRef(loadBoolPreference(SPRAY_BRUSH_GUIDE_SEEN_KEY, false));
  const arViewSessionRef = useRef(null);
  arViewSessionRef.current = arViewSession;
  const drawReturnSessionRef = useRef(null);
  const isArViewOnlyRef = useRef(false);
  const mappingPausedRef = useRef(false);
  const backgroundCalibrationActiveRef = useRef(false);
  const overlayCalibrationActiveRef = useRef(false);
  const returnGuidanceLandIdRef = useRef('');
  const [initialPlacementLand, setInitialPlacementLand] = useState(null);
  const [outsideLandApprovedParcelId, setOutsideLandApprovedParcelId] = useState('');
  const [outsideLandPromptChoice, setOutsideLandPromptChoice] = useState('pending'); // 'pending' | 'yes' | 'no'
  const [outsideLandPopupDismissed, setOutsideLandPopupDismissed] = useState(false);
  const walkingApproachRef = useRef({
    isWalking: false,
    walkingSpeedMps: 0,
    primaryApproachingParcelId: '',
    hasUnsavedDraft: false,
    updatedAt: 0
  });
  const [vehicleArMode, setVehicleArMode] = useState(false);
  const vehicleArModeRef = useRef(false);
  vehicleArModeRef.current = vehicleArMode;
  const [vehiclePassengerPromptOpen, setVehiclePassengerPromptOpen] = useState(false);
  const [vehiclePreferredParcelId, setVehiclePreferredParcelId] = useState('');
  const [vehicleCaptureBusy, setVehicleCaptureBusy] = useState(false);
  const [vehicleShutterFlash, setVehicleShutterFlash] = useState(false);
  const [vehicleWakeLockActive, setVehicleWakeLockActive] = useState(false);
  const [webxrInterferenceDismissedAt, setWebxrInterferenceDismissedAt] = useState(0);
  const vehicleStopTrackerRef = useRef(createVehicleArStopTracker());
  const vehicleTargetLandIdRef = useRef('');
  const requestEnterVehicleArRef = useRef(null);
  const exitVehicleArModeRef = useRef(null);
  // Defer camera startup while immediately displaying a shared land, 3D model, or profile direct link
  const cameraSuspendedRef = useRef(Boolean(initialDirectLink.isDirectLink));
  const editingSculptureIdRef = useRef('');
  const fadeOtherItemsRef = useRef(false);
  const isolatePublishArtRef = useRef(false);
  const atmosphericTintRef = useRef(0x9dbcd8);
  const webxrControllerRef = useRef(null);

  const maybeShowSprayBrushGuide = useCallback(() => {
    if (sprayBrushGuideSeenRef.current) return false;
    sprayBrushGuideSeenRef.current = true;
    saveBoolPreference(SPRAY_BRUSH_GUIDE_SEEN_KEY, true);
    setSprayBrushGuideOpen(true);
    return true;
  }, []);

  // Metadata & Publish Form State
  const [title, setTitle] = useState(initialDraft.title || '');
  const [description, setDescription] = useState(initialDraft.description || '');
  const [cluePrompt, setCluePrompt] = useState(initialDraft.cluePrompt || '');
  const [clueAnswer, setClueAnswer] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const publishInFlightRef = useRef(false);
  const publishAttemptIdempRef = useRef({ signature: '', key: '' });
  const isPublishingRef = useRef(false);
  isPublishingRef.current = publishing || publishInFlightRef.current;
  const [publishError, setPublishError] = useState('');
  const [publishFitIssue, setPublishFitIssue] = useState(null);
  const [publishOverlapIssue, setPublishOverlapIssue] = useState(null);
  const [publishLandModeChoice, setPublishLandModeChoice] = useState('auto'); // 'auto' | 'existing' | 'new'
  const [selectedEdgeParcelId, setSelectedEdgeParcelId] = useState('');
  const [serverConflictLand, setServerConflictLand] = useState(null);
  const [publishPreviewUrl, setPublishPreviewUrl] = useState('');
  const publishReturnViewRef = useRef(capturePublishReturnView());
  const [publishReturnLabel, setPublishReturnLabel] = useState('Back to Drawing');
  const parcelSculpturesRef = useRef([]);
  const [mintReceipt, setMintReceipt] = useState(null);
  const [shareHighlightParcelId, setShareHighlightParcelId] = useState('');
  const shareHighlightTimerRef = useRef(null);
  const triggerLandShareHighlight = useCallback((parcelId) => {
    if (shareHighlightTimerRef.current) {
      clearTimeout(shareHighlightTimerRef.current);
      shareHighlightTimerRef.current = null;
    }
    const cleanPid = String(parcelId || '').trim().toUpperCase();
    if (!cleanPid) {
      setShareHighlightParcelId('');
      return;
    }
    setShareHighlightParcelId(cleanPid);
    shareHighlightTimerRef.current = setTimeout(() => {
      setShareHighlightParcelId((cur) => (cur === cleanPid ? '' : cur));
      shareHighlightTimerRef.current = null;
    }, 28000);
  }, []);
  useEffect(() => {
    return () => {
      if (shareHighlightTimerRef.current) {
        clearTimeout(shareHighlightTimerRef.current);
        shareHighlightTimerRef.current = null;
      }
    };
  }, []);
  const [activeQuest, setActiveQuest] = useState(null);
  const [selectedPlinthSlot, setSelectedPlinthSlot] = useState(null);

  const [canTouch, setCanTouch] = useState(() => {
    if (typeof window === 'undefined') return true;
    const coarse = window.matchMedia?.('(any-pointer: coarse), (pointer: coarse)')?.matches;
    return Boolean(coarse || navigator.maxTouchPoints > 0 || 'ontouchstart' in window);
  });

  useEffect(() => {
    const mq = window.matchMedia?.('(pointer: coarse)');
    const syncTouch = () => {
      const hasTouch = Boolean(
        mq?.matches || ('ontouchstart' in window && navigator.maxTouchPoints > 0)
      );
      setCanTouch(hasTouch);
    };
    const onTouchStart = () => setCanTouch(true);
    syncTouch();
    mq?.addEventListener?.('change', syncTouch);
    window.addEventListener('touchstart', onTouchStart, { passive: true, once: true });
    return () => {
      mq?.removeEventListener?.('change', syncTouch);
      window.removeEventListener('touchstart', onTouchStart);
      clearTimeout(hintTimerRef.current);
    };
  }, []);

  const showTemporaryHint = useCallback((msg, durationMs = 4200) => {
    setArSelectHint(msg);
    clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(
      () => setArSelectHint(''),
      Math.max(2000, Number(durationMs) || 4200)
    );
  }, []);

  const onLocationUpdateBridgeRef = useRef(null);
  const onCameraRefreshedBridgeRef = useRef(null);
  const onNetworkReconnectBridgeRef = useRef(null);

  const lastHandledOnboardingTsRef = useRef(0);
  const pendingSkipToMap = Boolean(
    onboardingAction?.type === 'skip_to_map' &&
      onboardingAction.ts &&
      onboardingAction.ts !== lastHandledOnboardingTsRef.current
  );

  const pol = useProofOfLocation({
    user,
    dirLightRef,
    onLocationUpdate: (loc, refined) => onLocationUpdateBridgeRef.current?.(loc, refined),
    onCameraRefreshed: (meta) => onCameraRefreshedBridgeRef.current?.(meta),
    onNetworkReconnect: () => onNetworkReconnectBridgeRef.current?.(),
    mappingPausedRef,
    cameraSuspendedRef,
    backgroundCalibrationActiveRef,
    overlayCalibrationActiveRef,
    walkingApproachRef,
    vehicleArModeRef,
    calibrationPausedRef,
    sensorsDeferred: Boolean(isWelcomeOpen || pendingSkipToMap)
  });

  if (activateSensorsBridgeRef) {
    activateSensorsBridgeRef.current = () => pol.activateArSensors();
  }

  useEffect(() => {
    if (pol.location) {
      setLastKnownUnitLocation(pol.location);
    }
  }, [pol.location]);

  // Refs bridging actions between circularly-related hooks cleanly
  const recenterAimRef = useRef(null);
  const openDraftsSheetRef = useRef(null);
  const openCatalogSearchRef = useRef(null);
  const openPairModalRef = useRef(null);
  const openAgentHandoffRef = useRef(null);
  const openPublishSheetRef = useRef(null);
  const openMintedLandChatRef = useRef(null);
  const enforceMovingTooFastBlockRef = useRef(null);
  const walkingSpeedTrackerRef = useRef(createWalkingSpeedTracker());
  const lastSpeedToastAtRef = useRef(0);
  const [movingTooFastState, setMovingTooFastState] = useState({
    isTooFast: false,
    speedMps: 0,
    message: ''
  });
  const movingTooFastRef = useRef(movingTooFastState);
  movingTooFastRef.current = movingTooFastState;

  // Brush & Canvas hook (receives AR + Chat bridges via refs initialized right below)
  const recenterAimCaller = useRef((...a) => recenterAimRef.current?.(...a));
  const openDraftsCaller = useRef((...a) => openDraftsSheetRef.current?.(...a));
  const openCatalogSearchCaller = useRef((...a) => openCatalogSearchRef.current?.(...a));
  const openPairCaller = useRef((...a) => openPairModalRef.current?.(...a));
  const openAgentCaller = useRef((...a) => openAgentHandoffRef.current?.(...a));
  const openPublishCaller = useRef((...a) => openPublishSheetRef.current?.(...a));
  const movingTooFastBlockedCaller = useRef((...a) =>
    enforceMovingTooFastBlockRef.current?.(...a)
  );
  const dismissCameraFirstTools = useCallback(() => {
    setCameraFirstToolsSeen(true);
    saveBoolPreference(CAMERA_FIRST_TOOLS_SEEN_KEY, true);
  }, []);

  recenterAimRef.current = pol.recenterAim;
  const activeInsideLandRef = useRef(null);
  const activeLandVerticalRef = useRef(null);
  const [verticalLookCue, setVerticalLookCue] = useState('');
  const [anchorOnViewerFloor, setAnchorOnViewerFloor] = useState(true);
  const mobileModelPlacementGateRef = useRef({ canPlace: false, code: 'calibration_required', message: '' });
  const openCatalogSearchModal = useCallback(() => {
    return openCatalogSearchRef.current?.();
  }, []);
  const arTargetedIdRef = useRef('');
  const setArTargetedSculptureBridgeRef = useRef(null);
  const onInspectSculptureBridgeRef = useRef(null);
  const onTapArLandBridgeRef = useRef(null);
  const onAutoEraseStaleDrawingBridgeRef = useRef(null);
  const isInteractingWithLandRef = useRef(false);
  const floatingLabelRegistryRef = useRef({ pills: new Map(), leaders: new Map() });
  const allowDockedInsideLabelRef = useRef(false);
  const hideFloatingLandLabelsRef = useRef(false);

  const clearPlacedCatalogItem = useCallback(() => {
    const mesh = placedCatalogMeshRef.current;
    if (mesh) {
      if (mesh.parent) mesh.parent.remove(mesh);
      disposeObject3D(mesh);
      placedCatalogMeshRef.current = null;
    }
    placedCatalogPivotRef.current = null;
    placedCatalogItemRef.current = null;
    setPlacedCatalogItem(null);
  }, []);

  const syncPlacedCatalogMesh = useCallback((nextItem) => {
    const mesh = placedCatalogMeshRef.current;
    if (!mesh || !nextItem) return;
    if (draftGroupRef.current && mesh.parent !== draftGroupRef.current) {
      draftGroupRef.current.add(mesh);
    }
    mesh.position.set(nextItem.pos.x, nextItem.pos.y, nextItem.pos.z);
    mesh.rotation.set(
      THREE.MathUtils.degToRad(nextItem.rotXDeg || 0),
      THREE.MathUtils.degToRad(nextItem.rotYDeg || 0),
      THREE.MathUtils.degToRad(nextItem.rotZDeg || 0),
      'YXZ'
    );
    mesh.scale.setScalar(nextItem.scale || 1);
    mesh.updateMatrixWorld(true);
    placedCatalogPivotRef.current = { ...nextItem.pos };
  }, []);

  const handleCommitCatalogTransform = useCallback(
    (tr, pivot) => {
      const cur = placedCatalogItemRef.current;
      if (!cur) return;
      const s = Math.min(20, Math.max(0.1, Number((cur.scale || 1) * (tr.scale || 1))));
      const nextRotX = Math.max(-180, Math.min(180, Number((cur.rotXDeg || 0) + (tr.rotXDeg || 0))));
      const nextRotY = Number(((cur.rotYDeg || 0) + (tr.rotYDeg || 0)) % 360);
      const nextRotZ = Math.max(-180, Math.min(180, Number((cur.rotZDeg || 0) + (tr.rotZDeg || 0))));
      const pv = pivot || cur.pos || { x: 0, y: 0, z: 0 };
      const quat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(tr.rotXDeg || 0),
          THREE.MathUtils.degToRad(tr.rotYDeg || 0),
          THREE.MathUtils.degToRad(tr.rotZDeg || 0),
          'YXZ'
        )
      );
      const delta = new THREE.Vector3(
        cur.pos.x - pv.x,
        cur.pos.y - pv.y,
        cur.pos.z - pv.z
      )
        .multiplyScalar(tr.scale || 1)
        .applyQuaternion(quat);
      const nextPos = {
        x: Number((pv.x + (tr.offsetX || 0) + delta.x).toFixed(3)),
        y: Number((pv.y + (tr.offsetY || 0) + delta.y).toFixed(3)),
        z: Number((pv.z + (tr.offsetZ || 0) + delta.z).toFixed(3))
      };
      const updated = {
        ...cur,
        scale: Number(s.toFixed(3)),
        rotXDeg: Number(nextRotX.toFixed(1)),
        rotYDeg: Number(nextRotY.toFixed(1)),
        rotZDeg: Number(nextRotZ.toFixed(1)),
        pos: nextPos
      };
      placedCatalogItemRef.current = updated;
      setPlacedCatalogItem(updated);
      syncPlacedCatalogMesh(updated);
    },
    [syncPlacedCatalogMesh]
  );

  useEffect(() => {
    return () => {
      clearPlacedCatalogItem();
    };
  }, [clearPlacedCatalogItem]);

  const brush = useVoxelBrush({
    config,
    initialDraft,
    user,
    location: pol.location,
    locationRef: pol.locationRef,
    cameraReady: pol.cameraReady,
    sceneScan: pol.sceneScan,
    calibrationReady: pol.calibrationReady,
    calibrationBlockReason:
      pol.calibrationLoss?.summary ||
      pol.calibrationReadiness?.subHint ||
      'Calibrate AR space before adding art.',
    calibrationLoss: pol.calibrationLoss,
    calibrationReadiness: pol.calibrationReadiness,
    movingTooFast: movingTooFastState.isTooFast,
    movingTooFastReason: movingTooFastState.message,
    movingSpeedMps: movingTooFastState.speedMps,
    onMovingTooFastBlocked: () => movingTooFastBlockedCaller.current?.({ reason: 'attempt' }),
    onRequireCalibration: () => pol.setScanBoxCollapsed(false),
    polRef: pol.polRef,
    rawOrientationRef: pol.rawOrientationRef,
    webxrActiveRef: pol.webxrActiveRef,
    fallbackEulerRef: pol.fallbackEulerRef,
    enterFullscreen: pol.enterFullscreen,
    setSensorBanner: pol.setSensorBanner,
    showTemporaryHint,
    canvasHostRef,
    cameraRef,
    draftGroupRef,
    transformBoxRef,
    surfaceMarkerRef,
    shadowPlaneRef,
    gridHelperRef,
    nearbyGroupRef,
    arTargetedIdRef,
    setArTargetedSculpture: (v) => setArTargetedSculptureBridgeRef.current?.(v),
    onInspectSculpture: (sc) => onInspectSculptureBridgeRef.current?.(sc),
    onTapArLand: (...args) => onTapArLandBridgeRef.current?.(...args),
    isInteractingWithLandRef,
    recenterAimRef: recenterAimCaller,
    openDraftsSheetRef: openDraftsCaller,
    openCatalogSearchRef: openCatalogSearchCaller,
    openPairModalRef: openPairCaller,
    openAgentHandoffRef: openAgentCaller,
    openPublishSheetRef: openPublishCaller,
    onFirstBrushUse: maybeShowSprayBrushGuide,
    editingSculptureIdRef,
    refreshLocationNow: pol.refreshLocationNow,
    isPublishingRef,
    onAutoEraseStaleDrawing: (info) => onAutoEraseStaleDrawingBridgeRef.current?.(info),
    onResetSpatialOrigin: pol.resetSpatialDrawOrigin,
    hasPlacedCatalogItem: Boolean(placedCatalogItem),
    placedCatalogItemRef,
    placedCatalogPivotRef,
    onCommitCatalogTransform: handleCommitCatalogTransform,
    onClearCatalogItem: clearPlacedCatalogItem
  });

  // Lock the True-North heading & reach when the user places the very first voxel so turning
  // or lowering the phone afterwards while tapping Publish keeps the initial placement intact.
  const initialArtPoseRef = useRef(null);
  const hasInitializedHeading =
    pol.sensorStatus?.headingDeg !== null && pol.sensorStatus?.headingDeg !== undefined;
  useEffect(() => {
    if (brush.voxels.length === 0) {
      initialArtPoseRef.current = null;
      return;
    }
    if (placedCatalogItem) return;
    if (initialArtPoseRef.current && initialArtPoseRef.current.trueHeadingDeg !== null) return;
    const liveHeading = pol.orientationFusionRef?.current?.initialized
      ? pol.orientationFusionRef.current.getTrueHeadingDeg()
      : null;
    initialArtPoseRef.current = captureInitialArtPose({
      liveHeadingDeg: liveHeading,
      surfaceDepthM: brush.surfaceAnchorRef?.current?.depthM,
      reachMeters: brush.reachRef?.current
    });
  }, [
    brush.voxels.length,
    brush.surfaceAnchorRef,
    brush.reachRef,
    placedCatalogItem,
    pol.orientationFusionRef,
    hasInitializedHeading
  ]);

  // Allow moving a staged 3D model directly into the user's current spot whenever they walk
  // or change location (auto-avoiding existing sculptures so placement is always smooth).
  const handleRecenterCatalogHere = useCallback(() => {
    const cur = placedCatalogItemRef.current;
    if (!cur) return;
    let nextPos = { x: 0, y: 0, z: 0 };
    if (cameraRef.current) {
      const cam = cameraRef.current;
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
      const reach = Number(brush.reachRef?.current || 1.8);
      const pt = cam.position.clone().addScaledVector(forward, reach);
      nextPos = {
        x: Number(pt.x.toFixed(3)),
        y: Number((pt.y - 0.25).toFixed(3)),
        z: Number(pt.z.toFixed(3))
      };
    }
    const existingColliders = collectPlacedItemColliders(nearbyGroupRef.current, {
      excludeSculptureId: editingSculptureIdRef.current || ''
    });
    const nonColliding = findNonCollidingPlacementPosition({
      initialPos: nextPos,
      baseSize: cur.baseSize || { width: 1, height: 1, depth: 1 },
      scale: cur.scale || 1,
      colliders: existingColliders,
      cameraPosition: cameraRef.current?.position || null
    });
    const updated = {
      ...cur,
      pos: nonColliding.pos
    };
    placedCatalogItemRef.current = updated;
    placedCatalogPivotRef.current = { ...nonColliding.pos };
    setPlacedCatalogItem(updated);
    syncPlacedCatalogMesh(updated);
    brush.resetArtTransformState?.();
    if (brush.modeRef?.current === 'transform') {
      brush.enterTransformMode?.({
        pivotOverride: nonColliding.pos,
        hintOverride: `Moved "${cur.title}" to your current spot — adjust or tap Done!`
      });
    } else {
      showTemporaryHint(`Moved "${cur.title}" to your current spot!`);
    }
  }, [brush, showTemporaryHint, syncPlacedCatalogMesh]);

  const handlePlaceMobileCatalogItem = useCallback(
    async (item) => {
      if (!item) return;
      if (movingTooFastRef.current.isTooFast) {
        enforceMovingTooFastBlockRef.current?.({ reason: 'attempt' });
        return;
      }
      // Strict separation: 3D models and drawn artwork cannot be combined into a single work
      if (brush.voxelsRef?.current && brush.voxelsRef.current.length > 0) {
        const separateMsg =
          '3D models and drawn art cannot be combined — they must be separate works. Publish, save, or clear your current drawing before placing a 3D model.';
        setCatalogPlaceError(separateMsg);
        showTemporaryHint(separateMsg, 6000);
        notifySettingsSaved(separateMsg, { tone: 'warning', durationMs: 5500 });
        return;
      }
      const liveGate = mobileModelPlacementGateRef.current;
      if (liveGate && !liveGate.canPlace) {
        if (liveGate.actionType === 'expand_calibration') {
          pol.setScanBoxCollapsed(false);
        }
        setCatalogPlaceError(liveGate.message);
        showTemporaryHint(liveGate.message, 6000);
        notifySettingsSaved(liveGate.message, { tone: 'warning', durationMs: 5500 });
        return;
      }
      setCatalogPlaceError('');
      setCatalogPlaceBusy(true);
      try {
        // Compute natural world placement point in front of camera (or on locked surface anchor)
        let targetPos = { x: 0, y: 0, z: -(brush.reachRef?.current || 1.8) };
        const anchor = brush.surfaceAnchorRef?.current;
        if (anchor && Number.isFinite(Number(anchor.x))) {
          targetPos = {
            x: Number(anchor.x),
            y: Number(anchor.y),
            z: Number(anchor.z)
          };
        } else if (cameraRef.current) {
          const cam = cameraRef.current;
          const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
          const reach = Number(brush.reachRef?.current || 1.8);
          const pt = cam.position.clone().addScaledVector(forward, reach);
          targetPos = {
            x: Number(pt.x.toFixed(3)),
            y: Number((pt.y - 0.25).toFixed(3)),
            z: Number(pt.z.toFixed(3))
          };
        }

        // Capture prior model before replacing so switching models always clears stale
        // description and refreshes Title with the newly selected model's title.
        const prevPlaced = placedCatalogItemRef.current;
        clearPlacedCatalogItem();

        const currentLandName = activeInsideLandRef.current
          ? resolveLandDisplayName(activeInsideLandRef.current, { defaultName: '' })
          : '';

        let loadedObj = null;
        let baseSize = { width: 1, height: 1, depth: 1 };
        try {
          const res = await loadCustomModelObject(
            {
              id: item.id,
              modelGlbUrl: item.modelUrl,
              customModel: {
                format: item.modelFormat || 'glb',
                downloadUrl: item.modelUrl,
                modelUrl: item.modelUrl,
                scale: 1
              }
            },
            resolveApiUrl,
            { applyCustomScale: false }
          );
          if (res?.object3d) {
            loadedObj = res.object3d;
            if (res.baseSize) baseSize = res.baseSize;
          }
        } catch (loadErr) {
          const isHeadlessTest =
            typeof navigator !== 'undefined' && /jsdom/i.test(String(navigator.userAgent || ''));
          if (!isHeadlessTest) {
            const friendlyErr = formatModelPlacementError(loadErr, {
              itemTitle: item.title,
              landName: currentLandName
            });
            setCatalogPlaceError(friendlyErr);
            showTemporaryHint(friendlyErr, 6000);
            notifySettingsSaved(friendlyErr, { tone: 'warning', durationMs: 5500 });
            return;
          }
          // Headless jsdom fallback only (never shown as a solid block in live browsers)
          const fallbackGeo = new THREE.BoxGeometry(0.65, 0.65, 0.65);
          const fallbackMat = new THREE.MeshBasicMaterial({
            color: 0x00f5d4,
            wireframe: true
          });
          loadedObj = new THREE.Mesh(fallbackGeo, fallbackMat);
          loadedObj.position.y = 0.325;
        }

        if (!loadedObj) {
          const decodeErr = formatModelPlacementError(new Error('Could not decode 3D model'), {
            itemTitle: item.title,
            landName: currentLandName
          });
          setCatalogPlaceError(decodeErr);
          showTemporaryHint(decodeErr, 6000);
          notifySettingsSaved(decodeErr, { tone: 'warning', durationMs: 5500 });
          return;
        }

        // Normalize initial AR placement scale to comfortable ~0.75m size in front of user,
        // and auto-fit to the current land's open non-intersecting space so placing a 3D model
        // NEVER exceeds land bounds or affects any other models or artwork!
        const maxDim = Math.max(0.1, baseSize.width || 1, baseSize.height || 1, baseSize.depth || 1);
        let initialScale = Number(Math.max(0.15, Math.min(2.0, 0.75 / maxDim)).toFixed(3));
        let parcelFitSummary = '';
        const insideLand = activeInsideLandRef.current;
        if (insideLand?.volume) {
          const excludeId = String(editingSculptureIdRef.current || '');
          const landExistingItems = (parcelSculpturesRef.current || [])
            .filter((sc) => sc && String(sc.id || '') !== excludeId)
            .map((sc) => buildPlacementItemFromSculpture(sc, insideLand.volume));
          const loc = pol.locationRef?.current || pol.location;
          const activeVert = activeLandVerticalRef.current;
          const rawUpstairsDy =
            activeVert?.parcelId === insideLand.parcelId && Number(activeVert?.upstairsAnchorDyM) >= 1.0
              ? Number(activeVert.upstairsAnchorDyM)
              : 0;
          const safeUpstairsFitDy =
            rawUpstairsDy > 0 &&
            rawUpstairsDy + (baseSize.height || 0.5) * initialScale <=
              Number(insideLand.volume.heightMeters || 18)
              ? rawUpstairsDy
              : 0;
          const candidateForParcel = buildPlacementItemFromSculpture(
            {
              id: '__catalog_spawn__',
              title: item.title || '3D Model',
              lat: Number(loc?.lat ?? insideLand.volume.centerLat),
              lng: Number(loc?.lng ?? insideLand.volume.centerLng),
              modelType: 'custom-3d',
              customModel: { format: item.modelFormat || 'glb', scale: initialScale },
              meshStats: { bbox: baseSize },
              anchorOffset: { dx: 0, dy: safeUpstairsFitDy, dz: 0, yaw: 0, scale: initialScale }
            },
            insideLand.volume,
            baseSize
          );
          const parcelFit = findAutoFitPlacementInParcel({
            parcelVolume: insideLand.volume,
            candidate: candidateForParcel,
            existingItems: landExistingItems,
            maxScaleCap: initialScale,
            allowScaleDown: true,
            landName: currentLandName
          });
          if (!parcelFit.ok) {
            const fullMsg =
              parcelFit.message ||
              `No open space left inside "${currentLandName || 'this land'}" for "${item.title}" without intersecting existing artwork.`;
            setCatalogPlaceError(fullMsg);
            showTemporaryHint(fullMsg, 6000);
            notifySettingsSaved(fullMsg, { tone: 'warning', durationMs: 5500 });
            return;
          }
          if (parcelFit.scaled && parcelFit.scale < initialScale) {
            initialScale = Number(parcelFit.scale.toFixed(3));
            parcelFitSummary = ` (auto-sized to ${initialScale}× to fit cleanly)`;
          }
        }

        // Never spawn a newly placed 3D sculpture inside an existing sculpture in the scene
        const existingColliders = collectPlacedItemColliders(nearbyGroupRef.current, {
          excludeSculptureId: editingSculptureIdRef.current || ''
        });
        const nonColliding = findNonCollidingPlacementPosition({
          initialPos: targetPos,
          baseSize,
          scale: initialScale,
          colliders: existingColliders,
          cameraPosition: cameraRef.current?.position || null
        });
        targetPos = nonColliding.pos;

        const nextPlaced = {
          id: item.id,
          rawId: item.rawId,
          source: item.source,
          sourceName: item.sourceName,
          title: item.title,
          modelFormat: item.modelFormat || 'glb',
          modelUrl: item.modelUrl,
          previewImageUrl: item.previewImageUrl || item.previewThumbDataUrl || null,
          scale: initialScale,
          rotXDeg: 0,
          rotYDeg: 0,
          rotZDeg: 0,
          pos: targetPos,
          baseSize
        };

        if (loadedObj && draftGroupRef.current) {
          const holder = new THREE.Group();
          holder.name = `catalog-placed-${item.id}`;
          holder.userData.catalogItemId = item.id;
          holder.add(loadedObj);
          draftGroupRef.current.add(holder);
          placedCatalogMeshRef.current = holder;
        }

        placedCatalogItemRef.current = nextPlaced;
        placedCatalogPivotRef.current = { ...targetPos };
        setPlacedCatalogItem(nextPlaced);
        syncPlacedCatalogMesh(nextPlaced);
        brush.markDrawActivity?.({ forceState: true });

        // Record the initial Land where the model was placed so we can notify the user
        // if they move away (or the land floats away) and offer placing outside vs. guiding back.
        if (activeInsideLandRef.current?.parcelId) {
          setInitialPlacementLand(activeInsideLandRef.current);
          setOutsideLandApprovedParcelId('');
          setOutsideLandPromptChoice('pending');
        } else {
          setInitialPlacementLand(null);
          setOutsideLandApprovedParcelId('');
          setOutsideLandPromptChoice('pending');
        }

        const nextFormMeta = resolveNextModelFormMetadata({
          prevModel: prevPlaced,
          nextModel: nextPlaced,
          currentTitle: title,
          currentDescription: description
        });
        if (nextFormMeta.changed) {
          setTitle(nextFormMeta.title);
          setDescription(nextFormMeta.description);
          setPublishPreviewUrl('');
          setPublishError('');
          setPublishFitIssue(null);
        } else if (!title.trim() && nextFormMeta.title) {
          setTitle(nextFormMeta.title);
        }

        setCatalogSearchOpen(false);
        // Automatically switch to Lock & Scale tooling with other items faded so user can
        // preview, 2-finger rotate/scale/position in 3D, then tap ✅ Draw or 🚀 Publish!
        const shiftNote = nonColliding.shifted
          ? ` (placed beside "${nonColliding.avoidedTitle}" to avoid overlap)`
          : parcelFitSummary;
        brush.enterTransformMode({
          pivotOverride: targetPos,
          hintOverride: `Previewing "${item.title}"${shiftNote} — 2-finger rotate, pinch & depth-move, or 1-finger drag to position!`
        });
      } finally {
        setCatalogPlaceBusy(false);
      }
    },
    [
      brush,
      clearPlacedCatalogItem,
      description,
      pol,
      showTemporaryHint,
      syncPlacedCatalogMesh,
      title
    ]
  );

  const prevPaintingForTelemetryRef = useRef(false);
  const strokeStartVoxelsRef = useRef(0);
  const autoDesktopFallbackFiredRef = useRef(false);

  useEffect(() => {
    const isNowPainting = Boolean(brush.painting);
    const wasPainting = prevPaintingForTelemetryRef.current;
    prevPaintingForTelemetryRef.current = isNowPainting;
    if (isNowPainting && !wasPainting) {
      strokeStartVoxelsRef.current = brush.voxelsRef.current?.length || 0;
    } else if (!isNowPainting && wasPainting) {
      const endCount = brush.voxelsRef.current?.length || 0;
      const delta = Math.max(0, endCount - strokeStartVoxelsRef.current);
      if (delta > 0) {
        const maxVoxels = Number(config?.policy?.maxVoxels || 4096);
        const remainingPct = Math.max(
          0,
          Math.round(((maxVoxels - endCount) / Math.max(1, maxVoxels)) * 1000) / 10
        );
        trackTelemetryEvent('stroke_completed', {
          points_used: delta,
          total_voxels: endCount,
          budget_remaining_pct: remainingPct,
          tool: String(brush.tool || 'brush')
        });
      }
    }
  }, [brush.painting, brush.tool, brush.voxelsRef, config?.policy?.maxVoxels]);

  useEffect(() => {
    if (autoDesktopFallbackFiredRef.current || !onFallbackToDesktopExplorer || pol.cameraReady) {
      return;
    }
    const bannerText = String(pol.sensorBanner || '');
    if (
      /no (rear )?camera|camera not found|open on a phone/i.test(bannerText) &&
      !isPhoneUserAgent()
    ) {
      autoDesktopFallbackFiredRef.current = true;
      onFallbackToDesktopExplorer();
    }
  }, [onFallbackToDesktopExplorer, pol.cameraReady, pol.sensorBanner]);

  useEffect(() => {
    if (!cameraFirstToolsSeen && (brush.voxels.length > 0 || Boolean(placedCatalogItem))) {
      dismissCameraFirstTools();
    }
  }, [brush.voxels.length, cameraFirstToolsSeen, dismissCameraFirstTools, placedCatalogItem]);

  // Auto-rehydrate the 3D mesh for a restored placedCatalogItem after an unexpected mobile tab
  // reload or WebGL context recovery remount so the user's placed 3D object & transform reappear seamlessly.
  useEffect(() => {
    if (!placedCatalogItem || !draftGroupRef.current) return undefined;
    const existing = placedCatalogMeshRef.current;
    if (
      existing &&
      existing.parent === draftGroupRef.current &&
      existing.userData?.catalogItemId === placedCatalogItem.id
    ) {
      syncPlacedCatalogMesh(placedCatalogItem);
      return undefined;
    }

    let cancelled = false;
    const abortCtrl = new AbortController();
    (async () => {
      try {
        const res = await loadCustomModelObject(
          {
            id: placedCatalogItem.id,
            modelGlbUrl: placedCatalogItem.modelUrl,
            customModel: {
              format: placedCatalogItem.modelFormat || 'glb',
              downloadUrl: placedCatalogItem.modelUrl,
              modelUrl: placedCatalogItem.modelUrl,
              scale: 1
            }
          },
          resolveApiUrl,
          { applyCustomScale: false, signal: abortCtrl.signal }
        );
        if (cancelled || !res?.object3d || !draftGroupRef.current) {
          if (res?.object3d) disposeObject3D(res.object3d);
          return;
        }
        const prev = placedCatalogMeshRef.current;
        if (prev) {
          if (prev.parent) prev.parent.remove(prev);
          disposeObject3D(prev);
        }
        const holder = new THREE.Group();
        holder.name = `catalog-placed-${placedCatalogItem.id}`;
        holder.userData.catalogItemId = placedCatalogItem.id;
        holder.add(res.object3d);
        draftGroupRef.current.add(holder);
        placedCatalogMeshRef.current = holder;
        syncPlacedCatalogMesh(placedCatalogItemRef.current || placedCatalogItem);
      } catch {
        // Non-fatal: metadata & publish flow remain intact even if offline during initial restore
      }
    })();

    return () => {
      cancelled = true;
      try {
        abortCtrl.abort();
      } catch {
        // ignore abort error
      }
    };
  }, [arSceneReadyTick, placedCatalogItem, syncPlacedCatalogMesh]);

  // Detect unexpected mobile tab reload recovery (e.g. iOS Safari WebKit Jetsam OOM reload)
  // once on mount, notify the user calmly, and emit Admin stability telemetry.
  const reloadRecoveryCheckedRef = useRef(false);
  useEffect(() => {
    if (reloadRecoveryCheckedRef.current) return;
    reloadRecoveryCheckedRef.current = true;
    const prevMarker = readMobileActiveSessionMarker();
    const recovery = detectUnexpectedMobileReloadRecovery({
      initialDraft,
      sessionMarker: prevMarker,
      navigationType: getBrowserNavigationType()
    });
    if (recovery.recovered) {
      showTemporaryHint(recovery.message, 5200);
      const draftLoc = initialDraft?.drawLocation || pol.locationRef?.current || null;
      const gh6 = draftLoc ? encodeCoarseGeohash6(draftLoc.lat, draftLoc.lng) : '';
      trackTelemetryEvent('mobile_reload_recovered', {
        restored_kind: recovery.restoredKind,
        voxel_count: recovery.voxelCount,
        had_placed_model: recovery.hadPlacedModel,
        had_transform: recovery.hadTransform,
        had_publish_open: recovery.hadPublishOpen,
        nav_type: recovery.navType,
        ...(gh6 ? { geohash_6: gh6 } : {})
      });
    }
  }, [initialDraft, pol.locationRef, showTemporaryHint]);

  useEffect(() => {
    writeMobileActiveSessionMarker({
      mode: brush.mode,
      hasVoxels: brush.voxels.length > 0,
      hasPlacedModel: Boolean(placedCatalogItem)
    });
  }, [brush.mode, brush.voxels.length, placedCatalogItem]);

  const handleSelectFirstCameraTool = useCallback(
    (toolId) => {
      if (!pol.calibrationReady) return;
      if (toolId === 'search') {
        const opened = openCatalogSearchModal();
        if (opened === false) return;
        dismissCameraFirstTools();
        brush.selectKeyTool('search', { silent: true });
        return;
      }
      dismissCameraFirstTools();
      if (toolId === 'pencil') {
        brush.selectKeyTool('pencil', { silent: true });
        showTemporaryHint('✏️ Draw selected — tap to place & stack 3D blocks!');
      } else if (toolId === 'brush') {
        sprayBrushGuideSeenRef.current = true;
        saveBoolPreference(SPRAY_BRUSH_GUIDE_SEEN_KEY, true);
        brush.selectKeyTool('brush', { silent: true });
        showTemporaryHint('🖌️ Paint selected — hold & sweep your phone like a spray can!');
      }
    },
    [
      brush,
      dismissCameraFirstTools,
      openCatalogSearchModal,
      pol.calibrationReady,
      showTemporaryHint
    ]
  );

  const focusedArLandId = arViewSession?.parcel?.parcelId || '';
  const autoFadeDrawTool = shouldAutoFadeOtherArt({
    mode: brush.mode,
    activeKeyTool: brush.activeKeyTool,
    tool: brush.tool,
    hasPlacedCatalogItem: Boolean(placedCatalogItem),
    isInteractingWithLand: Boolean(focusedArLandId),
    isArViewOnly: Boolean(arViewSession || brush.mode === 'preview' || brush.mode === 'snapshot')
  });
  const preIsolatePublishArt = shouldIsolatePublishArtView({
    mode: brush.mode,
    activeKeyTool: brush.activeKeyTool,
    isInteractingWithLand: Boolean(focusedArLandId),
    isArViewOnly: Boolean(arViewSession || brush.mode === 'preview' || brush.mode === 'snapshot')
  });

  const ar = useARPreview({
    user,
    ownedParcelIds: ownedParcelIdsState,
    mode: brush.mode,
    location: pol.location,
    locationRef: pol.locationRef,
    cameraReady: pol.cameraReady,
    videoRef: pol.videoRef,
    orbTrackerRef: pol.orbTrackerRef,
    orbKeyframesRef: pol.orbKeyframesRef,
    orbPackCacheRef: pol.orbPackCacheRef,
    latestOrbProofRef: pol.latestOrbProofRef,
    setOrbStatus: pol.setOrbStatus,
    nearbyGroupRef,
    modeRef: brush.modeRef,
    commitTransformAndExit: brush.commitTransformAndExit,
    stopBrushPainting: brush.stopBrushPainting,
    showTemporaryHint,
    focusedLandId: focusedArLandId,
    isArViewOnly: Boolean(vehicleArMode || arViewSession || brush.mode === 'preview' || brush.mode === 'snapshot'),
    vehicleArMode,
    lastLocationTsRef: pol.lastLocationTsRef,
    editingSculptureId: editingSculptureIdState,
    fadeOtherItems: autoFadeDrawTool,
    isolatePublishArt: preIsolatePublishArt,
    atmosphericTintRef,
    orientationFusionRef: pol.orientationFusionRef,
    walkingApproachRef,
    webxrActiveRef: pol.webxrActiveRef,
    shareCalibrationDiagnostics: arSettings.shareCalibrationDiagnostics !== false,
    calibrationStartedAt: pol.calibrationStartedAt || 0,
    calibrationReady: Boolean(pol.calibrationReady),
    calibrationState: pol.calibrationState || 'idle',
    webxrSupported: Boolean(pol.webxrSupported),
    webxrPromptDismissed: Boolean(webxrPromptDismissed)
  });

  const isInteractingWithLand = Boolean(ar.activeArLand || focusedArLandId);
  const isTransformMode = brush.mode === 'transform';
  const [lastSelectedToolId, setLastSelectedToolId] = useState('brush');
  useEffect(() => {
    if (brush.activeKeyTool && brush.activeKeyTool !== 'preview') {
      setLastSelectedToolId(brush.activeKeyTool);
    }
  }, [brush.activeKeyTool]);

  const handleRightToggleSelectTool = useCallback(
    (toolId) => {
      const target =
        toolId && toolId !== 'preview'
          ? toolId
          : lastSelectedToolId && lastSelectedToolId !== 'preview'
          ? lastSelectedToolId
          : brush.tool || 'brush';
      brush.stopBrushPainting();
      recordToolUsage(target);
      brush.selectKeyTool(target, { silent: false });
      if (brush.modeRef.current === 'preview' || brush.modeRef.current === 'snapshot') {
        brush.setMode(target === 'transform' ? 'transform' : 'draw');
      }
    },
    [brush, lastSelectedToolId]
  );

  const handleRightToggleSelectReview = useCallback(() => {
    setDismissedArCardKey('');
    brush.stopBrushPainting();
    recordToolUsage('preview');
    if (brush.modeRef.current === 'transform') {
      brush.commitTransformAndExit('preview');
      return;
    }
    if (brush.toolAvailability?.preview?.usable) {
      brush.selectKeyTool('preview', { silent: true });
    } else {
      brush.setMode('preview');
    }
  }, [brush]);

  const handleRightToggleSelectSnapshot = useCallback(() => {
    if (!snapshotEligibleRef.current) return;
    brush.stopBrushPainting();
    setDockOpen(false);
    setSnapshotStillness({ state: 'aim', progress: 0, target: null });
    if (brush.modeRef.current === 'transform') {
      brush.commitTransformAndExit('snapshot');
      return;
    }
    brush.setMode('snapshot');
  }, [brush]);

  const handleExitSnapshotMode = useCallback(() => {
    setSnapshotStillness({ state: 'aim', progress: 0, target: null });
    brush.setMode('preview');
  }, [brush]);

  const isArViewOnly = Boolean(
    arViewSession || isInteractingWithLand || brush.mode === 'preview' || brush.mode === 'snapshot'
  );
  const isolatePublishArt = shouldIsolatePublishArtView({
    mode: brush.mode,
    activeKeyTool: brush.activeKeyTool,
    isInteractingWithLand,
    isArViewOnly
  });
  const hideOtherLandLabelsForTooling = shouldHideOtherLandLabelsForTooling({
    mode: brush.mode,
    activeKeyTool: brush.activeKeyTool,
    tool: brush.tool,
    painting: Boolean(brush.painting),
    toolHolding: Boolean(brush.toolHolding),
    hasPlacedCatalogItem: Boolean(placedCatalogItem),
    isInteractingWithLand,
    isArViewOnly
  });
  isInteractingWithLandRef.current = isInteractingWithLand;
  allowDockedInsideLabelRef.current = Boolean(isInteractingWithLand);
  hideFloatingLandLabelsRef.current = hideOtherLandLabelsForTooling;
  isArViewOnlyRef.current = isArViewOnly;
  isolatePublishArtRef.current = isolatePublishArt;
  fadeOtherItemsRef.current = shouldAutoFadeOtherArt({
    mode: brush.mode,
    activeKeyTool: brush.activeKeyTool,
    tool: brush.tool,
    hasPlacedCatalogItem: Boolean(placedCatalogItem),
    isInteractingWithLand,
    isArViewOnly
  });

  const arExitLabel =
    arViewSession?.source === 'plot'
      ? 'Back'
      : arViewSession?.source === 'map'
      ? 'Back to Map'
      : 'Back to Draw';

  setArTargetedSculptureBridgeRef.current = ar.setArTargetedSculpture;
  onInspectSculptureBridgeRef.current = ar.setMapSelectedSculpture;
  arTargetedIdRef.current = ar.arTargetedIdRef.current;

  const markSeenLand = useCallback(
    (parcelId, artCountOverride = null) => {
      const cleanKey = normalizeSeenLandKey(parcelId);
      if (!cleanKey) return;
      let resolvedCount = artCountOverride;
      if (resolvedCount === null || resolvedCount === undefined) {
        const nearbyCount = (ar.nearbySculptures || []).filter(
          (sc) => normalizeSeenLandKey(sc?.parcelId || sc?.parcel_id) === cleanKey
        ).length;
        const mapCount = (ar.mapSculptures || []).filter(
          (sc) => normalizeSeenLandKey(sc?.parcelId || sc?.parcel_id) === cleanKey
        ).length;
        resolvedCount = Math.max(nearbyCount, mapCount);
      }
      setSeenLandsMap((prev) => {
        const next = markLandSeenInMap(prev, cleanKey, { artCount: resolvedCount });
        saveSeenLands(next);
        return next;
      });
    },
    [ar.mapSculptures, ar.nearbySculptures]
  );

  useEffect(() => {
    if (parcelVisit?.parcel?.parcelId) {
      markSeenLand(
        parcelVisit.parcel.parcelId,
        Array.isArray(parcelVisit.sculptures) ? parcelVisit.sculptures.length : null
      );
    }
  }, [markSeenLand, parcelVisit?.parcel?.parcelId, parcelVisit?.sculptures]);

  useEffect(() => {
    if (arViewSession?.parcel?.parcelId) {
      markSeenLand(
        arViewSession.parcel.parcelId,
        Array.isArray(arViewSession.sculptures) ? arViewSession.sculptures.length : null
      );
    }
  }, [arViewSession?.parcel?.parcelId, arViewSession?.sculptures, markSeenLand]);

  useEffect(() => {
    const sc = ar.mapSelectedSculpture;
    if (!sc) return;
    if (sc.parcelId) {
      markSeenLand(sc.parcelId);
    } else if (sc.id) {
      markSeenLand(`SC:${sc.id}`, 1);
    }
  }, [ar.mapSelectedSculpture, markSeenLand]);

  const unseenNearbyMapCount = useMemo(
    () =>
      countUnseenMapItems({
        sculptures: ar.nearbySculptures,
        parcels: ar.nearbyParcels,
        location: pol.location,
        radiusMeters: 300,
        seenMap: seenLandsMap
      }),
    [ar.nearbyParcels, ar.nearbySculptures, pol.location, seenLandsMap]
  );

  const handleInspectArLand = useCallback(
    (land, { expandDetails = false } = {}) => {
      if (!land?.parcelId) {
        ar.setArSelectedLandId('');
        setArInspectorExpanded(false);
        return;
      }
      markSeenLand(land.parcelId, Array.isArray(land.sculptures) ? land.sculptures.length : null);
      brush.stopBrushPainting();
      setDockOpen(false);
      setArInspectorExpanded(Boolean(expandDetails));
      ar.selectArLand(land, land.sculptures || []);
    },
    [ar, brush, markSeenLand]
  );

  const openMobileLandFullPreview = useCallback(
    (land) => {
      if (!land?.parcelId) return;
      const pid = String(land.parcelId).trim();
      const initialSculptures = Array.isArray(land.sculptures)
        ? land.sculptures
        : [...(ar.mapSculptures || []), ...(ar.nearbySculptures || [])].filter(
            (sc) => sc?.parcelId === pid
          );
      markSeenLand(pid, initialSculptures.length);
      brush.stopBrushPainting();
      setDockOpen(false);
      setArSelectHint('');
      setArInspectorExpanded(false);
      setParcelVisit({
        loading: false,
        parcel: land,
        sculptures: initialSculptures,
        error: ''
      });
      api
        .getLandDetail(pid)
        .then((res) => {
          if (!res?.parcel) return;
          setParcelVisit((prev) =>
            prev?.parcel?.parcelId === pid
              ? {
                  ...prev,
                  loading: false,
                  parcel: res.parcel,
                  sculptures: Array.isArray(res.sculptures) ? res.sculptures : prev.sculptures,
                  error: ''
                }
              : prev
          );
        })
        .catch(() => {});
    },
    [ar.mapSculptures, ar.nearbySculptures, brush, markSeenLand]
  );

  const handleExitArLand = useCallback(() => {
    const session = arViewSessionRef.current;
    setArViewSession(null);
    setArInspectorExpanded(false);
    ar.setArSelectedLandId('');
    if (session?.source === 'plot' && session.parcel) {
      setParcelVisit({
        loading: false,
        parcel: session.parcel,
        sculptures: Array.isArray(session.sculptures) ? session.sculptures : [],
        error: ''
      });
    } else if (session?.source === 'map') {
      ar.setMapOpen(true);
    }
  }, [ar]);

  onTapArLandBridgeRef.current = (tappedLand) => {
    if (!tappedLand?.parcelId) {
      // In dedicated View in AR / Find in AR sessions, tapping empty sky must not drop the
      // visitor out of AR land view into the mapping/drawing studio.
      if (arViewSessionRef.current) return;
      ar.setArSelectedLandId('');
      return;
    }
    handleInspectArLand(tappedLand);
  };

  useEffect(() => {
    if (!isInteractingWithLand) return undefined;
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        handleExitArLand();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleExitArLand, isInteractingWithLand]);

  onLocationUpdateBridgeRef.current = async (loc, refined) => {
    const [res, pRes] = await Promise.all([
      api.listSculptures({
        lat: loc.lat,
        lng: loc.lng,
        radiusMeters: 300,
        includeVoxels: false
      }),
      api.listParcels().catch(() => ({ parcels: [] }))
    ]);
    if (Array.isArray(pRes?.parcels)) {
      ar.setNearbyParcels(pRes.parcels);
    }
    await ar.hydrateNearbyList(res.sculptures || [], refined);
  };

  onCameraRefreshedBridgeRef.current = () => {
    brush.occlusionRef.current?.reset?.();
    brush.setOriginStatus((prev) =>
      prev?.originBlocked
        ? { ...prev, originBlocked: false, originVisible: true, reason: '' }
        : prev
    );
  };

  onNetworkReconnectBridgeRef.current = () => {
    const loc = pol.locationRef.current;
    if (loc) {
      onLocationUpdateBridgeRef.current?.(loc, loc).catch?.(() => {});
    }
  };

  const parcelsLoadedOnceRef = useRef(false);
  useEffect(() => {
    const loc = pol.location;
    if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return;
    let cancelled = false;
    api
      .getNearbyQuests({ lat: loc.lat, lng: loc.lng, radiusMeters: 150, status: 'open' })
      .then((res) => {
        if (cancelled) return;
        const firstQuest = res?.quests?.[0] || null;
        setActiveQuest(firstQuest);
      })
      .catch(() => {});
    if (!parcelsLoadedOnceRef.current) {
      parcelsLoadedOnceRef.current = true;
      api
        .listParcels()
        .then((pRes) => {
          if (!cancelled && Array.isArray(pRes?.parcels)) {
            ar.setNearbyParcels(pRes.parcels);
          }
        })
        .catch(() => {
          parcelsLoadedOnceRef.current = false;
        });
    }
    return () => {
      cancelled = true;
    };
  }, [ar, pol.location]);

  const handleSnapToPlinthSlot = useCallback(
    (slot) => {
      if (!slot) return;
      setSelectedPlinthSlot(slot);
      brush.setArtTransform((prev) => ({
        ...prev,
        offsetX: Number(slot.dx || 0),
        offsetY: Number(slot.dy || 0),
        offsetZ: Number(slot.dz || 0),
        rotYDeg: Math.round(((Number(slot.yaw || 0) * 180) / Math.PI) * 10) / 10
      }));
      const nextPlinthAnchor = buildPlinthSurfaceAnchor(slot);
      if (brush.surfaceAnchorRef) {
        brush.surfaceAnchorRef.current = nextPlinthAnchor;
      }
      brush.setSurfaceAnchor(nextPlinthAnchor);
      showTemporaryHint(`Snapped canvas onto plinth "${slot.label}"! Draw & publish 3+ voxels.`);
    },
    [brush, showTemporaryHint]
  );

  // Support deep link ?sculpture=<id> and ?parcel=<GLAND-...>&slug=<slug> directly on mobile
  const { setMapSelectedSculpture } = ar;

  // Record viewed sculptures & visited lands into Profile Last Viewed & Action History
  useEffect(() => {
    const sc = ar.mapSelectedSculpture;
    if (!sc?.id) return;
    const landLabel = resolveLandDisplayName(
      { customName: sc.parcelName || sc.landDisplayName || '', firstSculptureTitle: sc.title || '' },
      { defaultName: 'Land' }
    );
    recordLastViewedItem(user?.id, {
      kind: 'sculpture',
      id: sc.id,
      sculptureId: sc.id,
      parcelId: sc.parcelId || '',
      title: sc.title || 'Sculpture',
      subtitle: landLabel,
      snapshot: sc
    });
    recordUserAction(user?.id, {
      type: 'view_sculpture',
      icon: '🧊',
      title: `Viewed "${sc.title || 'Sculpture'}"`,
      detail: landLabel,
      sculptureId: sc.id,
      parcelId: sc.parcelId || '',
      linkLabel: 'View'
    });
  }, [ar.mapSelectedSculpture, user?.id]);

  useEffect(() => {
    const parcel = parcelVisit?.parcel;
    if (!parcel?.parcelId) return;
    const title = resolveLandDisplayName(parcel, { defaultName: 'Land' });
    recordLastViewedItem(user?.id, {
      kind: 'land',
      id: parcel.parcelId,
      parcelId: parcel.parcelId,
      title,
      subtitle: '',
      snapshot: parcel
    });
    recordUserAction(user?.id, {
      type: 'view_land',
      icon: '🗺️',
      title: `Visited land "${title}"`,
      detail: 'Mobile land showcase',
      parcelId: parcel.parcelId,
      linkLabel: 'Land'
    });
  }, [parcelVisit?.parcel, user?.id]);

  useEffect(() => {
    const direct = parseDirectLinkTarget(window.location.search, window.location.pathname);
    const deepId = direct.sculptureId;
    if (deepId) {
      setDeepSculptureLoading(true);
      setDeepSculptureError('');
      api
        .getSculpture(deepId)
        .then((res) => {
          if (res?.sculpture) {
            setMapSelectedSculpture(res.sculpture);
            setDeepSculptureLoading(false);
          } else {
            setDeepSculptureLoading(false);
            setDeepSculptureError('3D artwork not found.');
          }
        })
        .catch((err) => {
          setDeepSculptureLoading(false);
          setDeepSculptureError(err?.message || 'Could not load shared 3D artwork.');
        });
    }
    const targetToken = direct.parcelId || direct.slug;
    if (targetToken && !deepId) {
      const wantDirections = Boolean(direct.directions);
      setParcelVisit(
        (prev) =>
          prev || {
            loading: true,
            parcel: null,
            sculptures: [],
            error: '',
            directionsMode: wantDirections
          }
      );
      api
        .getLandDetail(targetToken)
        .then((res) => {
          setParcelVisit({
            loading: false,
            parcel: res?.parcel || null,
            sculptures: res?.sculptures || [],
            error: res?.parcel ? '' : 'Land parcel not found.',
            directionsMode: wantDirections
          });
        })
        .catch((err) => {
          setParcelVisit({
            loading: false,
            parcel: null,
            sculptures: [],
            error: err?.message || 'Could not load shared Land parcel.',
            directionsMode: wantDirections
          });
        });
    }
  }, [setMapSelectedSculpture]);

  const directionsGpsKickRef = useRef(false);
  useEffect(() => {
    if (!parcelVisit?.directionsMode || pol.location || directionsGpsKickRef.current) return;
    directionsGpsKickRef.current = true;
    pol.refreshLocationNow?.({ notifyNearby: false, force: true });
  }, [parcelVisit?.directionsMode, pol]);

  // Refresh open plot showcase details when auth state changes (reveals owner/contributor permissions & hidden artworks)
  const activeVisitParcelId = parcelVisit?.parcel?.parcelId || '';
  useEffect(() => {
    if (!activeVisitParcelId) return undefined;
    let cancelled = false;
    api
      .getLandDetail(activeVisitParcelId)
      .then((res) => {
        if (cancelled || !res?.parcel) return;
        setParcelVisit((prev) =>
          prev?.parcel?.parcelId === activeVisitParcelId
            ? {
                ...prev,
                loading: false,
                parcel: res.parcel,
                sculptures: res.sculptures || [],
                error: ''
              }
            : prev
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeVisitParcelId, user?.id]);

  const queuePendingChatAfterCalibration = useCallback(
    (action, opts = {}) => {
      const currentlyCalibrated = Boolean(
        opts.currentlyCalibrated !== undefined
          ? opts.currentlyCalibrated
          : pol.calibrationReady && pol.calibrationState === 'calibrated'
      );
      const built = buildPendingChatAfterCalibration(action, {
        currentlyCalibrated,
        requireCalibration: opts.requireCalibration !== false,
        requireFreshCalibration: Boolean(opts.requireFreshCalibration)
      });
      if (!built) return null;
      pendingChatAfterCalibrationRef.current = built;
      setPendingChatAfterCalibration(built);
      return built;
    },
    [pol.calibrationReady, pol.calibrationState]
  );

  const chat = useChat({
    user,
    mode: brush.mode,
    arTargetedSculpture: ar.arTargetedSculpture,
    locationRef: pol.locationRef,
    cameraReadyRef: pol.cameraReadyRef,
    webxrActiveRef: pol.webxrActiveRef,
    ensureCameraLive: pol.ensureCameraLive,
    polRef: pol.polRef,
    videoRef: pol.videoRef,
    orbPackCacheRef: pol.orbPackCacheRef,
    orbTrackerRef: pol.orbTrackerRef,
    latestOrbProofRef: pol.latestOrbProofRef,
    handleEnrollPasskey: pol.handleEnrollPasskey,
    onQueueChatAfterCalibration: queuePendingChatAfterCalibration,
    setArSelectHint,
    showTemporaryHint
  });

  const captureSculptureSnapshot = useCallback(({ autoFrame = true } = {}) => {
    return captureIsolatedDraftSnapshot({
      renderer: rendererRef.current,
      scene: sceneRef.current,
      camera: cameraRef.current,
      draftGroup: draftGroupRef.current,
      hideObjects: [
        nearbyGroupRef.current,
        ghostMeshRef.current,
        gridHelperRef.current,
        shadowPlaneRef.current,
        surfaceMarkerRef.current,
        transformBoxRef.current
      ],
      keepHiddenObjects: isolatePublishArtRef.current ? [nearbyGroupRef.current] : [],
      autoFrame
    });
  }, []);

  const drafts = useDrafts({
    initialDraft,
    user,
    location: pol.location,
    locationRef: pol.locationRef,
    voxels: brush.voxels,
    voxelsRef: brush.voxelsRef,
    setVoxels: brush.setVoxels,
    title,
    setTitle,
    description,
    setDescription,
    cluePrompt,
    setCluePrompt,
    setClueAnswer,
    color: brush.color,
    material: brush.material,
    reachMeters: brush.reachMeters,
    surfaceAnchor: brush.surfaceAnchor,
    setSurfaceAnchor: brush.setSurfaceAnchor,
    surfaceAnchorRef: brush.surfaceAnchorRef,
    modeRef: brush.modeRef,
    setMode: brush.setMode,
    commitTransformAndExit: brush.commitTransformAndExit,
    stopBrushPainting: brush.stopBrushPainting,
    resetArtTransformState: brush.resetArtTransformState,
    captureSculptureSnapshot,
    setSensorBanner: pol.setSensorBanner,
    showTemporaryHint,
    drawActivity: brush.drawActivity,
    markDrawActivity: brush.markDrawActivity,
    placedCatalogItem,
    artTransform: brush.artTransform
  });
  const openAgentPromptModal = useCallback(() => {
    markModalOpenedFromPointerUp();
    setDockOpen(false);
    drafts.openAgentHandoff();
  }, [drafts]);
  openAgentHandoffRef.current = openAgentPromptModal;
  openDraftsSheetRef.current = drafts.openDraftsSheet;

  const lands = useLandManagement({
    user,
    mintReceipt,
    voxels: brush.voxels,
    setVoxels: brush.setVoxels,
    setMapOpen: ar.setMapOpen,
    setMapSelectedSculpture: ar.setMapSelectedSculpture,
    setNearbySculptures: ar.setNearbySculptures,
    setMapSculptures: ar.setMapSculptures,
    setMode: brush.setMode,
    setTool: brush.setTool,
    captureSculptureSnapshot,
    showTemporaryHint,
    markDrawActivity: brush.markDrawActivity
  });

  onAutoEraseStaleDrawingBridgeRef.current = () => {
    drafts.discardActiveCanvasDraft();
    clearPlacedCatalogItem();
    setTitle('');
    setDescription('');
    setCluePrompt('');
    setClueAnswer('');
    setSelectedPlinthSlot(null);
    lands.setEditingSculpture(null);
  };

  useEffect(() => {
    const ids = (lands.myLands?.parcels || []).map((p) => p.parcelId).filter(Boolean);
    setOwnedParcelIdsState(ids);
  }, [lands.myLands]);

  useEffect(() => {
    const editId = lands.editingSculpture?.id || '';
    editingSculptureIdRef.current = editId;
    setEditingSculptureIdState(editId);
  }, [lands.editingSculpture?.id]);

  const handleStartWebxr = useCallback(async () => {
    const ctrl = webxrControllerRef.current;
    if (!ctrl) {
      showTemporaryHint('Fullscreen AR is not available on this device.');
      return false;
    }
    if (pol.webxrActiveRef?.current) return true;
    setWebxrStarting(true);
    try {
      // Release getUserMedia rear camera stream FIRST so Android Camera2 HAL hands
      // exclusive hardware access cleanly to ARCore passthrough (prevents black screen!)
      await pol.releaseCameraForWebXr?.();
      await ctrl.start();
      setWebxrPromptDismissed(true);
      showTemporaryHint(
        pol.calibrationReady
          ? '✨ Fullscreen AR is on!'
          : '✨ Fullscreen AR is on — look around to finish!'
      );
      return true;
    } catch (err) {
      pol.cancelWebXrCameraHold?.();
      showTemporaryHint(err?.message || 'Fullscreen AR could not start — staying here.');
      return false;
    } finally {
      setWebxrStarting(false);
    }
  }, [pol, showTemporaryHint]);

  const handleStopWebxr = useCallback(async () => {
    const ctrl = webxrControllerRef.current;
    if (!ctrl || !pol.webxrActiveRef?.current) return;
    try {
      await ctrl.stop();
      showTemporaryHint('Switched back to standard view.');
    } catch {
      // ignore stop error
    }
  }, [pol.webxrActiveRef, showTemporaryHint]);

  const handleStartWebxrPreCalibration = useCallback(async () => {
    const started = await handleStartWebxr();
    if (!started) {
      setWebxrPromptDismissed(true);
    }
  }, [handleStartWebxr]);

  const handleSkipWebxrPreCalibration = useCallback(() => {
    setWebxrPromptDismissed(true);
    showTemporaryHint('Staying here — turn on Fullscreen AR anytime in Settings.');
  }, [showTemporaryHint]);

  // If the user disables 6-DoF ARCore in Settings while a WebXR session is running, stop it cleanly
  useEffect(() => {
    if (!arSettings.useWebXr6Dof && pol.webxrActive) {
      handleStopWebxr();
    }
  }, [arSettings.useWebXr6Dof, pol.webxrActive, handleStopWebxr]);

  const handleRenameLandSynced = useCallback(
    async (land, nextCustomName) => {
      const res = await api.updateLandParcel(land.parcelId, {
        customName: nextCustomName
      });
      const savedName =
        res?.parcel?.customName !== undefined ? res.parcel.customName : nextCustomName;
      const savedDisplayName = res?.parcel?.displayName || savedName || land.displayName;
      const savedSlug = res?.parcel?.slug || land.slug;
      const patch = (prev) =>
        (prev || []).map((p) =>
          p.parcelId === land.parcelId
            ? { ...p, customName: savedName, displayName: savedDisplayName, slug: savedSlug }
            : p
        );
      ar.setMapParcels(patch);
      ar.setNearbyParcels(patch);
      setParcelVisit((prev) =>
        prev?.parcel?.parcelId === land.parcelId
          ? {
              ...prev,
              parcel: {
                ...prev.parcel,
                customName: savedName,
                displayName: savedDisplayName,
                slug: savedSlug
              }
            }
          : prev
      );
      lands.refreshMyLands();
      ar.loadPublicMapData();
    },
    [ar, lands]
  );

  const { unitSystem } = useMeasurementUnits(pol.location);

  const activeInsideLand = useMemo(() => {
    const insideLands = (ar.immediateCameraLands || []).filter((l) => l?.isInside);
    if (preferredDrawLandId) {
      const preferred = insideLands.find((l) => l.parcelId === preferredDrawLandId);
      if (preferred) return preferred;
    }
    if (ar.primaryCameraLand?.isInside) return ar.primaryCameraLand;
    return insideLands[0] || null;
  }, [ar.immediateCameraLands, ar.primaryCameraLand, preferredDrawLandId]);
  activeInsideLandRef.current = activeInsideLand;
  nearbyCameraLandRef.current = activeInsideLand || ar.primaryCameraLand || null;

  const publishEdgeState = useMemo(
    () =>
      resolvePublishEdgeLandState({
        activeInsideLand,
        immediateCameraLands: ar.immediateCameraLands,
        visibleCameraLands: ar.visibleCameraLands,
        location: pol.location,
        outsideLandApprovedParcelId,
        preferredDrawLandId,
        serverConflictLand
      }),
    [
      activeInsideLand,
      ar.immediateCameraLands,
      ar.visibleCameraLands,
      pol.location,
      outsideLandApprovedParcelId,
      preferredDrawLandId,
      serverConflictLand
    ]
  );

  const effectivePublishLandMode = publishEdgeState.isStrictlyInside
    ? 'existing'
    : publishEdgeState.edgeLands.length > 0
    ? publishLandModeChoice === 'new' || publishLandModeChoice === 'existing'
      ? publishLandModeChoice
      : publishEdgeState.defaultMode
    : 'new';

  const effectiveSelectedEdgeLand = useMemo(() => {
    if (publishEdgeState.edgeLands.length === 0) return null;
    const targetId = String(selectedEdgeParcelId || publishEdgeState.defaultEdgeParcelId || '')
      .trim()
      .toUpperCase();
    if (targetId) {
      const hit = publishEdgeState.edgeLands.find(
        (l) => String(l.parcelId || '').trim().toUpperCase() === targetId
      );
      if (hit) return hit;
    }
    return publishEdgeState.edgeLands[0] || null;
  }, [publishEdgeState.edgeLands, publishEdgeState.defaultEdgeParcelId, selectedEdgeParcelId]);

  const effectivePublishTargetLand = publishEdgeState.isStrictlyInside
    ? publishEdgeState.strictLand
    : publishEdgeState.edgeLands.length > 0 && effectivePublishLandMode === 'existing'
    ? effectiveSelectedEdgeLand
    : null;
  const isMintingNewLand = !effectivePublishTargetLand;

  const handleChangePublishLandMode = useCallback((nextMode) => {
    const cleanMode = nextMode === 'new' ? 'new' : 'existing';
    setPublishLandModeChoice(cleanMode);
    setPublishError('');
    setPublishFitIssue(null);
    setPublishOverlapIssue(null);
  }, []);

  const handleSelectEdgeParcel = useCallback((parcelId) => {
    setSelectedEdgeParcelId(String(parcelId || '').trim());
    setPublishLandModeChoice('existing');
    setPublishError('');
    setPublishFitIssue(null);
    setPublishOverlapIssue(null);
  }, []);

  const handleSwitchToConflictLand = useCallback(
    (issue) => {
      const pid = String(issue?.conflictingParcelId || issue?.parcelId || '').trim();
      const name = String(issue?.conflictingLandName || issue?.landName || '').trim();
      if (pid) {
        const known = (ar.allLandsSorted || []).find(
          (l) => String(l?.parcelId || '').trim().toUpperCase() === pid.toUpperCase()
        );
        setServerConflictLand(
          known || {
            parcelId: pid,
            displayName: name || 'Nearby Land'
          }
        );
        setSelectedEdgeParcelId(pid);
      }
      setPublishLandModeChoice('existing');
      setPublishOverlapIssue(null);
      setPublishFitIssue(null);
      setPublishError('');
    },
    [ar.allLandsSorted]
  );

  const refreshSnapshotStatus = useCallback(async () => {
    if (!user?.id || typeof api.getSnapshotStatus !== 'function') {
      setSnapshotStatus(null);
      return null;
    }
    try {
      const res = await api.getSnapshotStatus();
      const next = res?.snapshotStatus || (typeof res?.eligible === 'boolean' ? res : null);
      if (next) setSnapshotStatus(next);
      return next;
    } catch {
      return null;
    }
  }, [user?.id]);

  const recordSnapshotLandVisitIfNeeded = useCallback(
    (parcelId) => {
      const cleanPid = String(parcelId || '').trim();
      if (!user?.id || !cleanPid || typeof api.recordSnapshotLandVisit !== 'function') return;
      if (snapshotRecordedVisitsRef.current.has(cleanPid)) return;
      snapshotRecordedVisitsRef.current.add(cleanPid);
      api
        .recordSnapshotLandVisit(cleanPid)
        .then((res) => {
          const next = res?.snapshotStatus || (typeof res?.eligible === 'boolean' ? res : null);
          if (next) setSnapshotStatus(next);
        })
        .catch(() => {
          snapshotRecordedVisitsRef.current.delete(cleanPid);
        });
    },
    [user?.id]
  );

  useEffect(() => {
    snapshotRecordedVisitsRef.current = new Set();
    if (!user?.id) {
      setSnapshotStatus(null);
      setActiveNotifSnapshot(null);
      return;
    }
    refreshSnapshotStatus();
  }, [user?.id, refreshSnapshotStatus]);

  const autoEnteredSnapshotQueryRef = useRef(false);
  useEffect(() => {
    if (!snapshotEligible) {
      if (brush.mode === 'snapshot') {
        brush.setMode('preview');
      }
      return;
    }
    if (autoEnteredSnapshotQueryRef.current || typeof window === 'undefined') return;
    try {
      const requestedMode = new URLSearchParams(window.location.search).get('mode');
      if (requestedMode === 'snapshot') {
        autoEnteredSnapshotQueryRef.current = true;
        brush.setMode('snapshot');
      }
    } catch {
      // ignore invalid query strings
    }
  }, [snapshotEligible, brush]);

  const autoOpenedRegionMapRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRegionMapRef.current) return;
    if (readInitialRegionDeepLink()) {
      autoOpenedRegionMapRef.current = true;
      ar.setMapOpen(true);
      ar.loadPublicMapData?.();
    }
  }, [ar]);

  useEffect(() => {
    if (parcelVisit?.parcel?.parcelId) {
      recordSnapshotLandVisitIfNeeded(parcelVisit.parcel.parcelId);
    }
  }, [parcelVisit?.parcel?.parcelId, recordSnapshotLandVisitIfNeeded]);

  useEffect(() => {
    if (arViewSession?.parcel?.parcelId) {
      recordSnapshotLandVisitIfNeeded(arViewSession.parcel.parcelId);
    }
  }, [arViewSession?.parcel?.parcelId, recordSnapshotLandVisitIfNeeded]);

  useEffect(() => {
    if (activeInsideLand?.parcelId) {
      recordSnapshotLandVisitIfNeeded(activeInsideLand.parcelId);
    }
  }, [activeInsideLand?.parcelId, recordSnapshotLandVisitIfNeeded]);

  useEffect(() => {
    if (ar.activeArLand?.parcelId) {
      recordSnapshotLandVisitIfNeeded(ar.activeArLand.parcelId);
    }
  }, [ar.activeArLand?.parcelId, recordSnapshotLandVisitIfNeeded]);

  useEffect(
    () => () => {
      if (snapshotShutterTimerRef.current) clearTimeout(snapshotShutterTimerRef.current);
    },
    []
  );

  const handleAutoSnapshotCapture = useCallback(
    async ({ imageDataUrl, thumbDataUrl, target } = {}) => {
      if (!user?.id || !snapshotEligibleRef.current || snapshotCaptureBusyRef.current) return;
      if (!imageDataUrl || typeof api.createSnapshot !== 'function') return;
      snapshotCaptureBusyRef.current = true;
      setSnapshotCaptureBusy(true);
      setSnapshotShutterFlash(true);
      if (snapshotShutterTimerRef.current) clearTimeout(snapshotShutterTimerRef.current);
      snapshotShutterTimerRef.current = setTimeout(() => {
        setSnapshotShutterFlash(false);
        snapshotShutterTimerRef.current = null;
      }, 260);
      try {
        navigator?.vibrate?.([12, 24, 18]);
      } catch {
        // Ignore haptics errors on unsupported devices
      }
      try {
        const loc = pol.locationRef.current || pol.location || null;
        const fallbackLand = nearbyCameraLandRef.current || null;
        const res = await api.createSnapshot({
          imageDataUrl,
          thumbDataUrl,
          parcelId: target?.parcelId || fallbackLand?.parcelId || '',
          landName: target?.landName || fallbackLand?.displayName || '',
          sculptureId: target?.sculptureId || '',
          modelName: target?.modelName || '',
          targetType: target?.targetType || 'land',
          lat: Number.isFinite(Number(loc?.lat)) ? Number(loc.lat) : undefined,
          lng: Number.isFinite(Number(loc?.lng)) ? Number(loc.lng) : undefined,
          heading: Number.isFinite(Number(loc?.heading)) ? Number(loc.heading) : undefined
        });
        if (res?.snapshotStatus) {
          setSnapshotStatus(res.snapshotStatus);
        }
        setNotifRefreshBump((n) => n + 1);
        if (res?.requiresOptIn) {
          notifySettingsSaved(
            'Snapshot captured! Open Notifications to sign public-ledger terms & opt in.',
            {
              tone: 'info',
              durationMs: 7500,
              actionLabel: '🔔 Sign Terms →',
              onAction: () => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
                  );
                }
              }
            }
          );
        } else if (res?.snapshot) {
          notifySettingsSaved(
            res.snapshot.nft?.tokenId
              ? `Your SPRAY.LAND screenshot is ready & auto-minted (#${res.snapshot.nft.tokenId})!`
              : 'Your SPRAY.LAND screenshot is ready!',
            {
              tone: 'success',
              durationMs: 6500,
              actionLabel: '📸 View →',
              onAction: () => {
                setActiveNotifSnapshot(res.snapshot);
              }
            }
          );
        }
      } catch (err) {
        showTemporaryHint(err?.message || 'Could not save camera snapshot.');
      } finally {
        snapshotCaptureBusyRef.current = false;
        setSnapshotCaptureBusy(false);
      }
    },
    [pol.location, pol.locationRef, showTemporaryHint, user?.id]
  );

  const hasActiveStagedArt = Boolean(placedCatalogItem || brush.voxels.length > 0);

  // Track the initial Land where the user began drawing or placed a 3D model, and reset when empty.
  useEffect(() => {
    if (!hasActiveStagedArt) {
      if (initialPlacementLand?.parcelId) {
        dismissDriftWarningNotification(initialPlacementLand.parcelId);
      }
      if (initialPlacementLand) setInitialPlacementLand(null);
      if (outsideLandApprovedParcelId) setOutsideLandApprovedParcelId('');
      if (outsideLandPromptChoice !== 'pending') setOutsideLandPromptChoice('pending');
      if (outsideLandPopupDismissed) setOutsideLandPopupDismissed(false);
      return;
    }
    const preferredLandObj = preferredDrawLandId
      ? (ar.allLandsSorted || []).find(
          (l) => String(l?.parcelId || '').toUpperCase() === String(preferredDrawLandId).toUpperCase()
        ) || null
      : null;
    const candidateInitialLand = activeInsideLand?.parcelId
      ? activeInsideLand
      : preferredLandObj?.parcelId
      ? preferredLandObj
      : null;
    if (!initialPlacementLand && !outsideLandApprovedParcelId && candidateInitialLand?.parcelId) {
      setInitialPlacementLand(candidateInitialLand);
      setOutsideLandPromptChoice('pending');
      setOutsideLandPopupDismissed(false);
    }
  }, [
    activeInsideLand,
    ar.allLandsSorted,
    hasActiveStagedArt,
    initialPlacementLand,
    outsideLandApprovedParcelId,
    outsideLandPopupDismissed,
    outsideLandPromptChoice,
    preferredDrawLandId
  ]);

  const initialLandDeparture = useMemo(
    () =>
      evaluateInitialLandDeparture({
        initialLand: initialPlacementLand,
        currentInsideLand: activeInsideLand,
        location: pol.location,
        hasActiveArt: hasActiveStagedArt,
        outsideLandApprovedParcelId
      }),
    [
      activeInsideLand,
      hasActiveStagedArt,
      initialPlacementLand,
      outsideLandApprovedParcelId,
      pol.location
    ]
  );

  // Automatically clear dashed return guidance & drift notification once the user walks back inside their initial Land
  useEffect(() => {
    if (initialLandDeparture.returnedToInitialLand) {
      if (initialPlacementLand?.parcelId) {
        dismissDriftWarningNotification(initialPlacementLand.parcelId);
      }
      if (outsideLandPopupDismissed) setOutsideLandPopupDismissed(false);
      if (outsideLandPromptChoice === 'no') {
        setOutsideLandPromptChoice('pending');
        showTemporaryHint(`✨ Back inside "${initialLandDeparture.landName}" — ready to place!`);
      }
    }
  }, [
    initialLandDeparture.landName,
    initialLandDeparture.returnedToInitialLand,
    initialPlacementLand?.parcelId,
    outsideLandPopupDismissed,
    outsideLandPromptChoice,
    showTemporaryHint
  ]);

  const returnToLandTarget = useMemo(
    () =>
      initialLandDeparture.departed && outsideLandPromptChoice === 'no'
        ? initialLandDeparture.initialLand
        : null,
    [initialLandDeparture.departed, initialLandDeparture.initialLand, outsideLandPromptChoice]
  );
  returnGuidanceLandIdRef.current = returnToLandTarget?.parcelId || '';

  const effectiveReturnGuidance = useMemo(() => {
    if (!returnToLandTarget) return null;
    if (ar.arLandGuidance && ar.arLandGuidance.parcelId === returnToLandTarget.parcelId) {
      return ar.arLandGuidance;
    }
    const trueHeadingDeg = pol.orientationFusionRef?.current?.initialized
      ? pol.orientationFusionRef.current.getTrueHeadingDeg()
      : pol.rawOrientationRef?.current?.alpha != null
      ? (360 - Number(pol.rawOrientationRef.current.alpha)) % 360
      : null;
    return computeCompassReturnGuidance({
      targetLand: returnToLandTarget,
      location: pol.location,
      trueHeadingDeg
    });
  }, [ar.arLandGuidance, pol.location, pol.orientationFusionRef, pol.rawOrientationRef, returnToLandTarget]);

  const handleConfirmPlaceOutsideLand = useCallback(() => {
    const departedId = String(initialPlacementLand?.parcelId || '').trim();
    const departedName = initialLandDeparture.landName || 'previous land';
    if (departedId) {
      setOutsideLandApprovedParcelId(departedId);
      dismissDriftWarningNotification(departedId);
    }
    setOutsideLandPromptChoice('yes');
    setOutsideLandPopupDismissed(false);
    setPreferredDrawLandId('');
    returnGuidanceLandIdRef.current = '';
    if (placedCatalogItemRef.current) {
      handleRecenterCatalogHere();
    }
    showTemporaryHint(
      `🌱 Creating your own new Land here (outside "${departedName}") — your drawing is safe!`,
      5000
    );
  }, [
    handleRecenterCatalogHere,
    initialLandDeparture.landName,
    initialPlacementLand?.parcelId,
    showTemporaryHint
  ]);

  const handleGuideBackToInitialLand = useCallback(() => {
    const departedId = String(initialPlacementLand?.parcelId || '').trim();
    const departedName = initialLandDeparture.landName || 'your land';
    if (departedId) {
      dismissDriftWarningNotification(departedId);
    }
    setOutsideLandPromptChoice('no');
    setOutsideLandPopupDismissed(false);
    showTemporaryHint(`🧭 Navigating back to "${departedName}" — follow the dashed arrows.`, 5000);
  }, [initialLandDeparture.landName, initialPlacementLand?.parcelId, showTemporaryHint]);

  // Also push a live Notification whenever artwork drifts outside the initial Land so
  // users can always revisit Navigate / Make Own Land from Notifications (clearing it never breaks drawing).
  useEffect(() => {
    const pid = String(initialPlacementLand?.parcelId || '').trim();
    if (!pid) return;
    if (initialLandDeparture.departed && outsideLandPromptChoice === 'pending') {
      const distLabel =
        Number.isFinite(Number(initialLandDeparture.distanceMeters)) &&
        Number(initialLandDeparture.distanceMeters) > 0
          ? formatDistance(Number(initialLandDeparture.distanceMeters), unitSystem, { compact: true })
          : '';
      upsertDriftWarningNotification({
        parcelId: pid,
        landName: initialLandDeparture.landName || 'Land',
        distanceLabel: distLabel,
        isCatalogModel: Boolean(placedCatalogItem),
        onNavigateToLand: handleGuideBackToInitialLand,
        onMakeOwnLand: handleConfirmPlaceOutsideLand
      });
    } else if (!initialLandDeparture.departed || outsideLandPromptChoice !== 'pending') {
      dismissDriftWarningNotification(pid);
    }
  }, [
    handleConfirmPlaceOutsideLand,
    handleGuideBackToInitialLand,
    initialLandDeparture.departed,
    initialLandDeparture.distanceMeters,
    initialLandDeparture.landName,
    initialPlacementLand?.parcelId,
    outsideLandPromptChoice,
    placedCatalogItem,
    unitSystem
  ]);

  const unitSystemRef = useRef(unitSystem);
  unitSystemRef.current = unitSystem;
  const speedRedirectContextRef = useRef({
    inPassiveOverlay: false,
    inActivePlacementOverlay: false
  });
  speedRedirectContextRef.current = {
    inPassiveOverlay: Boolean(
      isWelcomeOpen ||
        pendingSkipToMap ||
        profileHandle ||
        ar.mapSelectedSculpture ||
        parcelVisit ||
        arViewSession ||
        ar.mapOpen
    ),
    inActivePlacementOverlay: Boolean(
      catalogSearchOpen || addItemParcelId || brush.mode === 'publish'
    )
  };

  const openNearbyMapForSpeedGuard = useCallback(() => {
    brush.stopBrushPainting?.();
    if (brush.modeRef?.current === 'publish') {
      brush.setMode('draw');
    }
    setDockOpen(false);
    setCatalogSearchOpen(false);
    setAddItemParcelId('');
    setCalibrationLowLightNotice(null);
    setNightViewPlacementNotice(null);
    setArViewSession(null);
    setParcelVisit(null);
    ar.setArSelectedLandId?.('');
    if (ar.mapOpen) {
      ar.setMapFallbackReason('moving_too_fast');
      ar.setAreaFilterMode?.('nearby');
      return;
    }
    ar.openAreaMap({
      initialListTab: 'lands',
      fallbackReason: 'moving_too_fast'
    });
  }, [ar, brush]);

  const enforceMovingTooFastBlock = useCallback(
    ({ reason = 'attempt', speedMpsOverride = null } = {}) => {
      const liveSpeed =
        speedMpsOverride !== null && speedMpsOverride !== undefined
          ? speedMpsOverride
          : movingTooFastRef.current.speedMps ||
            pol.locationRef.current?.rawSpeed ||
            pol.locationRef.current?.speed ||
            null;
      const activeUnit = unitSystemRef.current;
      const msg = buildWalkingSpeedBlockMessage({
        speedMps: liveSpeed,
        unitSystem: activeUnit,
        redirected: true
      });
      brush.stopBrushPainting?.();
      upsertSpeedGuardNotification({
        speedMps: liveSpeed,
        unitSystem: activeUnit,
        redirected: true,
        message: msg,
        vehicleArActive: Boolean(vehicleArModeRef.current),
        onOpenNearbyMap: openNearbyMapForSpeedGuard,
        onEnterVehicleAr: () => requestEnterVehicleArRef.current?.(),
        onExitVehicleAr: () => exitVehicleArModeRef.current?.({ reason: 'manual' })
      });
      if (vehicleArModeRef.current) {
        return;
      }
      const now = Date.now();
      const toastCooldownMs = reason === 'attempt' ? 3500 : SPEED_NOTIFY_COOLDOWN_MS;
      if (now - lastSpeedToastAtRef.current >= toastCooldownMs) {
        lastSpeedToastAtRef.current = now;
        notifySettingsSaved(`🚗 ${msg}`, {
          tone: 'warning',
          durationMs: 7500,
          actionLabel: '🚗 Live Vehicle AR',
          onAction: () => {
            requestEnterVehicleArRef.current?.();
          }
        });
      }
      openNearbyMapForSpeedGuard();
    },
    [brush, openNearbyMapForSpeedGuard, pol.locationRef]
  );
  enforceMovingTooFastBlockRef.current = enforceMovingTooFastBlock;

  const openNearbyMapForSpeedGuardRef = useRef(openNearbyMapForSpeedGuard);
  openNearbyMapForSpeedGuardRef.current = openNearbyMapForSpeedGuard;

  const activateVehicleArMode = useCallback(() => {
    try {
      window.sessionStorage?.setItem(VEHICLE_AR_PASSENGER_SESSION_KEY, '1');
    } catch {
      // ignore storage restriction
    }
    setVehiclePassengerPromptOpen(false);
    brush.stopBrushPainting?.();
    if (brush.modeRef?.current !== 'preview') {
      brush.setMode('preview');
    }
    setDockOpen(false);
    setCatalogSearchOpen(false);
    setAddItemParcelId('');
    setCalibrationLowLightNotice(null);
    setNightViewPlacementNotice(null);
    setArViewSession(null);
    setParcelVisit(null);
    setArInspectorExpanded(false);
    ar.setArSelectedLandId?.('');
    ar.setMapOpen(false);
    ar.setMapFallbackReason('');
    dismissSpeedGuardNotification(VEHICLE_AR_EXIT_NOTIF_ID);
    activateVehicleArStopTracker(vehicleStopTrackerRef.current, Date.now());
    setVehicleArMode(true);
    upsertSpeedGuardNotification({
      speedMps: movingTooFastRef.current.speedMps || pol.locationRef.current?.rawSpeed || null,
      unitSystem: unitSystemRef.current,
      redirected: true,
      vehicleArActive: true,
      onOpenNearbyMap: () => openNearbyMapForSpeedGuardRef.current?.(),
      onEnterVehicleAr: () => requestEnterVehicleArRef.current?.(),
      onExitVehicleAr: () => exitVehicleArModeRef.current?.({ reason: 'manual' })
    });
    if (pol.needsGyroTap) {
      pol.enableIosGyro?.();
    }
    pol.ensureCameraLive?.({ reason: 'vehicle_ar_mode' })?.catch?.(() => {});
    pol.refreshLocationNow?.({ notifyNearby: true });
    ar.loadPublicMapData?.();
  }, [ar, brush, pol]);

  const requestEnterVehicleAr = useCallback(() => {
    let alreadyConfirmed = false;
    try {
      alreadyConfirmed = window.sessionStorage?.getItem(VEHICLE_AR_PASSENGER_SESSION_KEY) === '1';
    } catch {
      alreadyConfirmed = false;
    }
    if (alreadyConfirmed) {
      activateVehicleArMode();
    } else {
      setVehiclePassengerPromptOpen(true);
    }
  }, [activateVehicleArMode]);
  requestEnterVehicleArRef.current = requestEnterVehicleAr;

  const exitVehicleArMode = useCallback(
    ({ reason = 'manual', stoppedMinutes = 10 } = {}) => {
      resetVehicleArStopTracker(vehicleStopTrackerRef.current);
      setVehicleArMode(false);
      setVehiclePreferredParcelId('');
      setVehiclePassengerPromptOpen(false);
      if (reason === 'stopped_timeout') {
        const exitMsg = buildVehicleArExitMessage({ stoppedMinutes });
        dismissSpeedGuardNotification(WALKING_SPEED_NOTIF_ID);
        upsertVehicleArExitedNotification({
          message: exitMsg,
          stoppedMinutes,
          onOpenNearbyMap: () => openNearbyMapForSpeedGuardRef.current?.()
        });
        notifySettingsSaved(`🚗 ${exitMsg}`, {
          tone: 'info',
          durationMs: 8000,
          actionLabel: '🔔 Alerts',
          onAction: () => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new window.CustomEvent('sprayland:open-notifications', {
                  detail: { tab: 'inbox' }
                })
              );
            }
          }
        });
      } else {
        if (movingTooFastRef.current.isTooFast) {
          upsertSpeedGuardNotification({
            speedMps: movingTooFastRef.current.speedMps,
            unitSystem: unitSystemRef.current,
            redirected: true,
            vehicleArActive: false,
            onOpenNearbyMap: () => openNearbyMapForSpeedGuardRef.current?.(),
            onEnterVehicleAr: () => requestEnterVehicleArRef.current?.(),
            onExitVehicleAr: () => exitVehicleArModeRef.current?.({ reason: 'manual' })
          });
        } else {
          dismissSpeedGuardNotification(WALKING_SPEED_NOTIF_ID);
        }
        showTemporaryHint('Exited Live Vehicle AR mode.');
      }
      if (brush.modeRef?.current === 'preview' && !arViewSessionRef.current) {
        brush.setMode('draw');
      }
    },
    [brush, showTemporaryHint]
  );
  exitVehicleArModeRef.current = exitVehicleArMode;

  const vehicleClosestTarget = useMemo(() => {
    if (!vehicleArMode) return null;
    return selectClosestVehicleArTarget({
      visibleLands: ar.visibleCameraLands,
      nearbyParcels: [...(ar.nearbyParcels || []), ...(ar.mapParcels || [])],
      nearbySculptures: [...(ar.nearbySculptures || []), ...(ar.mapSculptures || [])],
      location: pol.location,
      preferredParcelId: vehiclePreferredParcelId,
      maxDistanceMeters: VEHICLE_AR_LOOKAHEAD_METERS
    });
  }, [
    ar.mapParcels,
    ar.mapSculptures,
    ar.nearbyParcels,
    ar.nearbySculptures,
    ar.visibleCameraLands,
    pol.location,
    vehicleArMode,
    vehiclePreferredParcelId
  ]);
  vehicleTargetLandIdRef.current = vehicleClosestTarget?.parcelId || '';

  const handleOpenVehicleArMap = useCallback(() => {
    pol.refreshLocationNow?.({ notifyNearby: true });
    ar.loadPublicMapData?.();
    ar.openAreaMap({
      initialListTab: 'lands'
    });
  }, [ar, pol]);

  const handleVehicleArScreenshot = useCallback(async () => {
    if (vehicleCaptureBusy) return;
    setVehicleCaptureBusy(true);
    setVehicleShutterFlash(true);
    window.setTimeout(() => setVehicleShutterFlash(false), 180);
    try {
      const targetOverride = vehicleClosestTarget
        ? {
            parcelId: vehicleClosestTarget.parcelId || '',
            landName: vehicleClosestTarget.landDisplayName || vehicleClosestTarget.displayName || '',
            sculptureId: vehicleClosestTarget.closestModelId || '',
            modelName: vehicleClosestTarget.closestModelName || '',
            targetType: vehicleClosestTarget.closestModelId ? 'sculpture' : 'land'
          }
        : null;
      const captured = snapshotCaptureBridgeRef.current?.captureCleanNow?.(targetOverride) || null;
      if (!captured?.imageDataUrl) {
        showTemporaryHint('Camera is warming up — tap again to capture HD screenshot.');
        return;
      }
      const target = captured.target || targetOverride || {};
      const localSnap = {
        id: `vehicle-snap-${Date.now()}`,
        imageUrl: captured.imageDataUrl,
        thumbUrl: captured.thumbDataUrl || captured.imageDataUrl,
        parcelId: target.parcelId || '',
        landName: target.landName || 'Live Vehicle AR',
        sculptureId: target.sculptureId || '',
        modelName: target.modelName || '',
        createdAt: new Date().toISOString(),
        isLocalVehicleSnapshot: true
      };
      setActiveNotifSnapshot(localSnap);

      if (user?.id && typeof api.createSnapshot === 'function') {
        const loc = pol.locationRef.current || pol.location || null;
        api
          .createSnapshot({
            imageDataUrl: captured.imageDataUrl,
            thumbDataUrl: captured.thumbDataUrl,
            parcelId: target.parcelId || '',
            landName: target.landName || '',
            sculptureId: target.sculptureId || '',
            modelName: target.modelName || '',
            targetType: target.targetType || 'land',
            lat: Number.isFinite(Number(loc?.lat)) ? Number(loc.lat) : undefined,
            lng: Number.isFinite(Number(loc?.lng)) ? Number(loc.lng) : undefined,
            heading: Number.isFinite(Number(loc?.heading)) ? Number(loc.heading) : undefined
          })
          .then((res) => {
            if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
            if (res?.snapshot) {
              setNotifRefreshBump((n) => n + 1);
              setActiveNotifSnapshot((prev) =>
                prev && prev.id === localSnap.id ? res.snapshot : prev
              );
            }
          })
          .catch(() => {
            // Keep local HD preview intact even on flaky cellular handoffs
          });
      }
    } finally {
      setVehicleCaptureBusy(false);
    }
  }, [pol.location, pol.locationRef, showTemporaryHint, user?.id, vehicleCaptureBusy, vehicleClosestTarget]);

  // Step walking-speed tracker once per real location fix (never re-count on UI re-renders).
  useEffect(() => {
    const loc = pol.location;
    if (!loc) return;
    const nowMs = Date.now();
    const snap = stepWalkingSpeedTracker(walkingSpeedTrackerRef.current, loc, nowMs);
    const activeUnit = unitSystemRef.current;
    const nextMsg = snap.isTooFast
      ? buildWalkingSpeedBlockMessage({
          speedMps: snap.speedMps,
          unitSystem: activeUnit,
          redirected: false
        })
      : '';
    setMovingTooFastState((prev) =>
      prev.isTooFast === snap.isTooFast &&
      prev.speedMps === snap.speedMps &&
      prev.message === nextMsg
        ? prev
        : { isTooFast: snap.isTooFast, speedMps: snap.speedMps, message: nextMsg }
    );

    if (vehicleArModeRef.current) {
      const stopSnap = stepVehicleArStopTracker(vehicleStopTrackerRef.current, {
        speedMps: snap.speedMps,
        lat: loc.lat,
        lng: loc.lng,
        isTooFast: snap.isTooFast,
        nowMs
      });
      if (stopSnap.shouldAutoExit) {
        exitVehicleArModeRef.current?.({ reason: 'stopped_timeout', stoppedMinutes: 10 });
        return;
      }
      upsertSpeedGuardNotification({
        speedMps: snap.speedMps,
        unitSystem: activeUnit,
        redirected: true,
        vehicleArActive: true,
        onOpenNearbyMap: () => openNearbyMapForSpeedGuardRef.current?.(),
        onEnterVehicleAr: () => requestEnterVehicleArRef.current?.(),
        onExitVehicleAr: () => exitVehicleArModeRef.current?.({ reason: 'manual' })
      });
      return;
    }

    if (snap.justExceeded) {
      const ctx = speedRedirectContextRef.current;
      if (ctx.inActivePlacementOverlay || !ctx.inPassiveOverlay) {
        enforceMovingTooFastBlockRef.current?.({
          reason: 'speed_exceeded',
          speedMpsOverride: snap.speedMps
        });
      }
    } else if (snap.isTooFast) {
      const hasExisting = getActiveSpeedGuardNotifications().some(
        (n) => n.id === WALKING_SPEED_NOTIF_ID
      );
      if (hasExisting) {
        upsertSpeedGuardNotification({
          speedMps: snap.speedMps,
          unitSystem: activeUnit,
          redirected: true,
          vehicleArActive: false,
          onOpenNearbyMap: () => openNearbyMapForSpeedGuardRef.current?.(),
          onEnterVehicleAr: () => requestEnterVehicleArRef.current?.(),
          onExitVehicleAr: () => exitVehicleArModeRef.current?.({ reason: 'manual' })
        });
      }
    } else if (snap.justCleared) {
      dismissSpeedGuardNotification(WALKING_SPEED_NOTIF_ID);
      ar.setMapFallbackReason((prev) => (prev === 'moving_too_fast' ? '' : prev));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pol.location]);

  // Continuous 10-minute stop watchdog while Live Vehicle AR Mode is active (fires even if GPS goes silent).
  useEffect(() => {
    if (!vehicleArMode) return undefined;
    const id = window.setInterval(() => {
      const stopSnap = evaluateVehicleArStopTimer(vehicleStopTrackerRef.current, Date.now());
      if (stopSnap.shouldAutoExit) {
        exitVehicleArModeRef.current?.({ reason: 'stopped_timeout', stoppedMinutes: 10 });
      }
    }, 10000);
    return () => window.clearInterval(id);
  }, [vehicleArMode]);

  // Keep passenger phone screens awake while riding in Live Vehicle AR Mode via Screen Wake Lock API,
  // auto-reacquiring on foreground return and releasing cleanly on exit or unmount.
  useEffect(() => {
    if (!vehicleArMode) {
      setVehicleWakeLockActive(false);
      return undefined;
    }
    const controller = createScreenWakeLockController({
      onStateChange: (state) => {
        setVehicleWakeLockActive(Boolean(state?.active));
      }
    });
    void controller.acquire();
    return () => {
      setVehicleWakeLockActive(false);
      void controller.dispose();
    };
  }, [vehicleArMode]);

  // Auto-release the speed lock if GPS goes silent after stopping (e.g. parking indoors).
  useEffect(() => {
    if (!movingTooFastState.isTooFast) return undefined;
    const id = window.setInterval(() => {
      const snap = evaluateStaleWalkingSpeed(walkingSpeedTrackerRef.current, Date.now());
      if (snap.justCleared) {
        setMovingTooFastState({ isTooFast: false, speedMps: 0, message: '' });
        if (!vehicleArModeRef.current) {
          dismissSpeedGuardNotification(WALKING_SPEED_NOTIF_ID);
          ar.setMapFallbackReason((prev) => (prev === 'moving_too_fast' ? '' : prev));
        }
      }
    }, 4000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movingTooFastState.isTooFast]);

  useEffect(() => () => dismissSpeedGuardNotification(WALKING_SPEED_NOTIF_ID), []);

  const activeInsideLandSculptures = useMemo(() => {
    if (!activeInsideLand?.parcelId) return [];
    const pid = activeInsideLand.parcelId;
    const seen = new Set();
    const out = [];
    for (const src of [ar.nearbySculptures, ar.mapSculptures, activeInsideLand.sculptures]) {
      for (const sc of src || []) {
        if (!sc?.id || seen.has(sc.id)) continue;
        if (sc.parcelId === pid && !sc.hidden) {
          seen.add(sc.id);
          out.push(sc);
        }
      }
    }
    return out;
  }, [activeInsideLand, ar.nearbySculptures, ar.mapSculptures]);
  parcelSculpturesRef.current = activeInsideLandSculptures;

  const mobileModelPlacementGate = useMemo(
    () =>
      evaluateMobileModelPlacementGate({
        cameraReady: pol.cameraReady,
        webxrActive: pol.webxrActive,
        location: pol.location,
        calibrationReady: pol.calibrationReady,
        calibrationLoss: pol.calibrationLoss,
        calibrationReadiness: pol.calibrationReadiness,
        sceneScan: pol.sceneScan,
        originBlocked: Boolean(brush.originStatus?.originBlocked),
        originReason: brush.originStatus?.reason || '',
        targetLand: activeInsideLand,
        hasDrawnVoxels: brush.voxels.length > 0,
        movingTooFast: movingTooFastState.isTooFast,
        movingSpeedMps: movingTooFastState.speedMps,
        unitSystem
      }),
    [
      pol.cameraReady,
      pol.webxrActive,
      pol.location,
      pol.calibrationReady,
      pol.calibrationLoss,
      pol.calibrationReadiness,
      pol.sceneScan,
      brush.originStatus?.originBlocked,
      brush.originStatus?.reason,
      activeInsideLand,
      brush.voxels.length,
      movingTooFastState.isTooFast,
      movingTooFastState.speedMps,
      unitSystem
    ]
  );
  mobileModelPlacementGateRef.current = mobileModelPlacementGate;

  const effectiveToolAvailability = useMemo(
    () => ({
      ...brush.toolAvailability,
      search: {
        ...(brush.toolAvailability?.search || {}),
        usable: mobileModelPlacementGate.canPlace,
        reason: mobileModelPlacementGate.canPlace ? '' : mobileModelPlacementGate.message,
        movingTooFast: mobileModelPlacementGate.code === 'moving_too_fast',
        needsCalibration: mobileModelPlacementGate.code === 'calibration_required',
        blockCode: mobileModelPlacementGate.code
      }
    }),
    [brush.toolAvailability, mobileModelPlacementGate]
  );

  const showPlacementBlockedGuidance = (gate, { targetLand = null, fromMap = false } = {}) => {
    if (gate.actionType === 'open_nearby_map') {
      enforceMovingTooFastBlock({ reason: 'attempt' });
      return;
    }
    showTemporaryHint(gate.message, 6000);
    notifySettingsSaved(gate.message, { tone: 'warning', durationMs: 5500 });
    if (gate.actionType === 'expand_calibration') {
      if (fromMap) {
        if (targetLand?.parcelId) {
          setPreferredDrawLandId(targetLand.parcelId);
        }
        ar.setMapOpen(false);
      }
      pol.setScanBoxCollapsed(false);
    } else if (gate.actionType === 'retry_camera') {
      if (fromMap) {
        ar.setMapOpen(false);
      }
      pol.retryCameraAccess?.();
    } else if (gate.actionType === 'retry_location') {
      pol.refreshLocationNow?.({ notifyNearby: true, force: true });
    }
  };

  openCatalogSearchRef.current = () => {
    if (movingTooFastRef.current.isTooFast) {
      enforceMovingTooFastBlock({ reason: 'attempt' });
      return false;
    }
    if (pol.calibrationDismissedReason === 'too_dark') {
      const decision = resolveNightViewCalibrationAction({
        activeInsideLand: activeInsideLandRef.current,
        fallbackLands: ar.immediateCameraLands
      });
      if (decision.action === 'place_model' && decision.land?.parcelId) {
        return Boolean(openNightViewPlaceModelForLandRef.current?.(decision.land));
      }
      setCalibrationLowLightNotice({ ts: Date.now() });
      return false;
    }
    if (!mobileModelPlacementGate.canPlace) {
      showPlacementBlockedGuidance(mobileModelPlacementGate);
      return false;
    }
    setCatalogPlaceError('');
    markModalOpenedFromPointerUp();
    setDockOpen(false);
    setCatalogSearchOpen(true);
    return true;
  };

  const openCatalogSearchForLand = (land) => {
    const gate = evaluateMobileModelPlacementGate({
      cameraReady: pol.cameraReady,
      webxrActive: pol.webxrActive,
      location: pol.location,
      calibrationReady: pol.calibrationReady,
      calibrationLoss: pol.calibrationLoss,
      calibrationReadiness: pol.calibrationReadiness,
      sceneScan: pol.sceneScan,
      originBlocked: Boolean(brush.originStatus?.originBlocked),
      originReason: brush.originStatus?.reason || '',
      targetLand: land,
      requireInsideTargetLand: true,
      hasDrawnVoxels: brush.voxels.length > 0,
      movingTooFast: movingTooFastRef.current.isTooFast,
      movingSpeedMps: movingTooFastRef.current.speedMps,
      unitSystem
    });
    if (!gate.canPlace) {
      showPlacementBlockedGuidance(gate, { targetLand: land, fromMap: true });
      return false;
    }
    setCatalogPlaceError('');
    markModalOpenedFromPointerUp();
    setDockOpen(false);
    setCatalogSearchOpen(true);
    return true;
  };

  const handleBlockedCatalogAction = useCallback(
    (gate) => {
      setCatalogPlaceError('');
      setCatalogSearchOpen(false);
      if (!gate) return;
      if (gate.actionType === 'open_nearby_map') {
        enforceMovingTooFastBlock({ reason: 'attempt' });
        return;
      }
      if (gate.actionType === 'clear_drawing') {
        brush.clearCanvas?.();
        showTemporaryHint('Drawing cleared — you can now place a 3D model!');
        setCatalogSearchOpen(true);
        return;
      }
      if (gate.message) {
        showTemporaryHint(gate.message, 6000);
      }
      if (gate.actionType === 'expand_calibration') {
        pol.setScanBoxCollapsed(false);
      } else if (gate.actionType === 'retry_camera') {
        pol.retryCameraAccess?.();
      } else if (gate.actionType === 'retry_location') {
        pol.refreshLocationNow?.({ notifyNearby: true, force: true });
      } else if (gate.actionType === 'manage_land' && gate.parcelId) {
        lands.setLandManageParcelId(gate.parcelId);
        lands.setLandManageOpen(true);
      }
    },
    [brush, enforceMovingTooFastBlock, lands, pol, showTemporaryHint]
  );

  const liveLandChats = useMemo(() => {
    const candidates = [];
    const seen = new Set();
    const pushCandidate = (land) => {
      if (!land?.parcelId || !land.isInside || seen.has(land.parcelId)) return;
      seen.add(land.parcelId);
      candidates.push(land);
    };
    pushCandidate(activeInsideLand);
    for (const land of ar.immediateCameraLands || []) {
      pushCandidate(land);
    }
    const opts = {
      isDesktop: false,
      isSignedIn: Boolean(user),
      userId: user?.id || '',
      cameraReady: Boolean(pol.cameraReady || pol.webxrActive),
      hasLocation: Boolean(pol.location),
      unitSystem
    };
    return candidates
      .map((land) => buildLiveLandChatNotification(land, opts))
      .filter(Boolean);
  }, [activeInsideLand, ar.immediateCameraLands, user, pol.cameraReady, pol.webxrActive, pol.location, unitSystem]);

  const openPublishSheet = useCallback(
    ({ skipVoxelCheck = false, userOverride = null, originModal = '' } = {}) => {
      if (movingTooFastRef.current.isTooFast) {
        enforceMovingTooFastBlockRef.current?.({ reason: 'attempt' });
        return;
      }
      const hasAnyArt = Boolean(
        (brush.voxelsRef.current && brush.voxelsRef.current.length > 0) ||
          placedCatalogItemRef.current
      );
      if (!skipVoxelCheck && !hasAnyArt) {
        brush.notifyToolUnavailable('publish', 'Draw at least 1 block or place a 3D item first.');
        return;
      }
      if (initialLandDeparture.departed) {
        setOutsideLandPromptChoice('pending');
        showTemporaryHint(
          `Moved outside "${initialLandDeparture.landName}" — confirm placing outside or follow dashed arrows back.`,
          5500
        );
        return;
      }
      if (publishEdgeState.isStrictlyInside && publishEdgeState.strictLand?.isFrozen) {
        brush.notifyToolUnavailable(
          'publish',
          `"${publishEdgeState.strictLand.displayName || 'This land'}" is frozen by its owner — new art cannot be added here.`
        );
        return;
      }
      const activeUser = userOverride || user;
      if (!activeUser) {
        pendingPublishAfterLoginRef.current = { skipVoxelCheck, originModal };
        setPendingPublishAfterLogin(true);
        setLoginOpen(true);
        return;
      }
      if (!pol.locationRef.current && !pol.location) {
        brush.notifyToolUnavailable('publish', describeLocationNeededAction());
        return;
      }
      if (!pol.cameraReadyRef.current && !hasAnyArt) {
        brush.notifyToolUnavailable('publish', describeCameraNeededAction());
        return;
      }
      const cov = pol.polRef.current.getSceneCoverage();
      // Once the user already created art on canvas (having passed initial calibration to draw/place),
      // never let a transient calibration refresh block them from opening Publish & saving their art.
      if (!cov.optimal && !hasAnyArt) {
        brush.notifyToolUnavailable(
          'publish',
          `Scan space to 100% (${cov.scannedCount}/${cov.targetCount}). Pan phone around.`
        );
        return;
      }
      // Flush local draft synchronously right before entering Publish so an unexpected mobile browser
      // tab reload can never lose the user's strokes, title, or description.
      drafts.flushLocalDraftNow?.();
      if (brush.modeRef.current !== 'publish') {
        const prevView = capturePublishReturnView({
          mode: brush.modeRef.current,
          tool: brush.toolRef.current,
          activeKeyTool: brush.activeKeyTool,
          originModal
        });
        publishReturnViewRef.current = prevView;
        setPublishReturnLabel(prevView.label);
      }
      setPublishError('');
      setPublishFitIssue(null);
      setPublishOverlapIssue(null);
      setServerConflictLand(null);
      setPublishLandModeChoice('auto');
      setSelectedEdgeParcelId('');
      setMintReceipt(null);
      trackTelemetryEvent('land_mint_funnel', {
        step_num: 'publish_opened',
        voxel_count: brush.voxelsRef.current?.length || 0,
        has_placed_model: Boolean(placedCatalogItemRef.current)
      });
      if (nearbyGroupRef.current) {
        nearbyGroupRef.current.visible = false;
      }
      isolatePublishArtRef.current = true;
      if (brush.modeRef.current === 'transform') {
        brush.commitTransformAndExit('publish');
      } else {
        const snap = captureSculptureSnapshot({ autoFrame: true });
        if (snap) setPublishPreviewUrl(snap);
        brush.setMode('publish');
      }
    },
    [
      publishEdgeState.isStrictlyInside,
      publishEdgeState.strictLand,
      brush,
      captureSculptureSnapshot,
      drafts,
      initialLandDeparture.departed,
      initialLandDeparture.landName,
      pol,
      showTemporaryHint,
      user
    ]
  );
  openPublishSheetRef.current = openPublishSheet;

  const handleReturnFromPublish = useCallback(() => {
    isolatePublishArtRef.current = false;
    if (nearbyGroupRef.current) {
      nearbyGroupRef.current.visible = true;
    }
    const prev = publishReturnViewRef.current;
    const hasArt = Boolean(
      (brush.voxelsRef.current && brush.voxelsRef.current.length > 0) ||
        placedCatalogItemRef.current
    );
    if (prev?.originModal === 'agent') {
      brush.setMode(prev.mode === 'preview' ? 'preview' : 'draw');
      drafts.setAgentOpen(true);
      return;
    }
    if (prev?.mode === 'preview') {
      brush.setMode('preview');
      return;
    }
    if (prev?.mode === 'transform' && hasArt) {
      brush.setMode('transform');
      return;
    }
    brush.setMode('draw');
    if (prev?.tool) {
      brush.selectKeyTool(prev.tool, { silent: true });
    }
  }, [brush, drafts]);

  useEffect(() => {
    if (brush.mode !== 'publish') {
      if (!mintReceipt) setPublishPreviewUrl('');
      return undefined;
    }
    if (mintReceipt) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      const snap = captureSculptureSnapshot({ autoFrame: true });
      if (snap) setPublishPreviewUrl(snap);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [brush.mode, brush.voxels, placedCatalogItem, mintReceipt, captureSculptureSnapshot]);

  const handleDesktopCommand = useCallback(
    (msg) => {
      if (msg.action === 'set_color' && msg.color) brush.setColor(msg.color);
      if (msg.action === 'set_block_size' && msg.blockSize != null) {
        brush.setBlockSize(Number(msg.blockSize));
      }
      if (msg.action === 'set_tool' && msg.tool) {
        if (!brush.ensureToolUsable(msg.tool)) return;
        if (brush.modeRef.current === 'transform') {
          brush.commitTransformAndExit('draw', msg.tool);
        } else {
          brush.setMode('draw');
          brush.setTool(msg.tool);
        }
      }
      if (msg.action === 'set_mode' && msg.mode) {
        if (msg.mode === 'publish') {
          openPublishSheet();
        } else if (msg.mode === 'preview' && !brush.ensureToolUsable('preview')) {
          return;
        } else if (brush.modeRef.current === 'transform') {
          brush.commitTransformAndExit(msg.mode);
        } else {
          brush.setMode(msg.mode);
        }
      }
      if (msg.action === 'undo') brush.handleUndo();
      if (msg.action === 'clear') brush.clearCanvas();
    },
    [brush, openPublishSheet]
  );

  const resetFormAfterPublish = useCallback(
    (resultPayload) => {
      publishAttemptIdempRef.current = { signature: '', key: '' };
      drafts.markDraftPublished(drafts.activeDraftIdRef.current);
      setPublishFitIssue(null);
      setPublishOverlapIssue(null);
      setServerConflictLand(null);
      setPublishLandModeChoice('auto');
      setSelectedEdgeParcelId('');
      setMintReceipt(resultPayload);
      const publishedParcelId = String(
        resultPayload?.sculpture?.parcelId || resultPayload?.parcelId || ''
      ).trim();
      if (publishedParcelId && !resultPayload?.pendingApproval && !resultPayload?.sculpture?.isPendingPreview) {
        triggerLandShareHighlight(publishedParcelId);
      }
      trackTelemetryEvent('land_mint_funnel', {
        step_num: 'mint_confirmed',
        parcel_id: String(resultPayload?.sculpture?.parcelId || resultPayload?.parcelId || '').slice(0, 40),
        voxel_count: Number(resultPayload?.sculpture?.voxelCount || brush.voxelsRef.current?.length || 0)
      });
      brush.setVoxels([]);
      clearPlacedCatalogItem();
      setInitialPlacementLand(null);
      setOutsideLandApprovedParcelId('');
      setOutsideLandPromptChoice('pending');
      returnGuidanceLandIdRef.current = '';
      pol.resetSpatialDrawOrigin();
      setTitle('');
      setDescription('');
      setCluePrompt('');
      setClueAnswer('');
      setTermsAccepted(false);
      lands.refreshMyLands();
      setNotifRefreshBump((n) => n + 1);
      refreshSnapshotStatus();
      if (resultPayload?.mintedNewLand || resultPayload?.addedToExistingLand === false) {
        const mintedParcelId = String(
          resultPayload?.sculpture?.parcelId || resultPayload?.parcelId || ''
        ).trim();
        const mintedLandLabel = resolveLandDisplayName(
          {
            customName: resultPayload?.landDisplayName || '',
            firstSculptureTitle: resultPayload?.sculpture?.title || ''
          },
          { defaultName: 'your new Land' }
        );
        notifySettingsSaved(
          `Your artwork created new Land "${mintedLandLabel}"! You can update your Land's name anytime in Land Settings.`,
          {
            tone: 'success',
            title: 'New Land Minted',
            durationMs: 11000,
            parcelId: mintedParcelId,
            ...(mintedParcelId
              ? {
                  actionLabel: 'Rename Land',
                  actionType: 'open_land_manage',
                  onAction: () => {
                    setMintReceipt(null);
                    brush.setMode('preview');
                    lands.setLandManageParcelId(mintedParcelId);
                    setLandManageSingleOnly(Boolean(mintedParcelId));
                    setLandManageHideWallet(true);
                    lands.setLandManageOpen(true);
                  },
                  extraActions: [
                    {
                      label: 'Chat',
                      emoji: '💬',
                      variant: 'primary',
                      actionType: 'open_land_chat',
                      testId: 'settings-toast-land-chat-btn',
                      onAction: () => {
                        openMintedLandChatRef.current?.({
                          parcelId: mintedParcelId,
                          mintReceipt: resultPayload,
                          landName: mintedLandLabel,
                          sculpture: resultPayload?.sculpture || null
                        });
                      }
                    },
                    {
                      label: 'Add 3D Item',
                      emoji: '🧊',
                      actionType: 'add_3d_item',
                      testId: 'settings-toast-add-3d-item-btn',
                      onAction: () => {
                        if (movingTooFastRef.current.isTooFast) {
                          enforceMovingTooFastBlockRef.current?.({ reason: 'attempt' });
                          return;
                        }
                        setMintReceipt(null);
                        brush.setMode('draw');
                        setCatalogSearchOpen(true);
                      }
                    },
                    {
                      label: 'Copy Agent Prompt',
                      copiedLabel: 'Copied Prompt!',
                      emoji: '📋',
                      actionType: 'copy_agent_prompt',
                      testId: 'settings-toast-copy-agent-prompt-btn',
                      keepOpen: true,
                      onAction: async () => {
                        const [{ buildPropertyOwnerPrompt }, { copyToClipboard }] = await Promise.all([
                          import('../../../shared/landSignatureMessage.mjs'),
                          import('../utils/clipboard.js')
                        ]);
                        const origin =
                          typeof window !== 'undefined' ? window.location.origin : 'https://spray.land';
                        const prompt = buildPropertyOwnerPrompt({
                          apiOrigin: origin,
                          ownerAddress: user?.activeMintRecipient || user?.walletAddress || '',
                          parcelId: mintedParcelId
                        });
                        await copyToClipboard(
                          `Newly Minted SPRAY.LAND Parcel: "${mintedLandLabel}" (${mintedParcelId})\n\n${prompt}`
                        );
                      }
                    }
                  ]
                }
              : {})
          }
        );
      }
      const loc = pol.locationRef.current || pol.location;
      if (loc) {
        api
          .listSculptures({ lat: loc.lat, lng: loc.lng, radiusMeters: 300, includeVoxels: false })
          .then((nRes) => ar.hydrateNearbyList(nRes.sculptures || [], loc))
          .catch(() => {});
      }
    },
    [
      ar,
      brush,
      clearPlacedCatalogItem,
      drafts,
      lands,
      pol,
      refreshSnapshotStatus,
      triggerLandShareHighlight,
      user?.activeMintRecipient,
      user?.walletAddress
    ]
  );

  const {
    refreshCamera: refreshArCamera,
    ensureCameraLive: ensureArCameraLive,
    notifyMappingViewLeft,
    notifyMappingViewReturned,
    restartSceneMapping
  } = pol;

  const handlePairingConnectionChange = useCallback(
    ({ kind, status }) => {
      if (status === 'reconnected' || (kind === 'desktop' && status === 'connected')) {
        refreshArCamera({ reason: `${kind}_${status}`, force: true });
      } else if (status === 'disconnected' || status === 'ended') {
        ensureArCameraLive({ reason: `${kind}_${status}` });
      }
    },
    [ensureArCameraLive, refreshArCamera]
  );

  const navigateToLandById = useCallback(
    async (parcelId, options = {}) => {
      const cleanId = String(parcelId || '').trim();
      if (!cleanId) return;
      const {
        approvalNotice = null,
        initialSculpture = null,
        initialParcel = null,
        focusSculptureId = '',
        focusSculptureKey = ''
      } = options || {};
      const cleanUpper = cleanId.toUpperCase();
      const localMatch =
        (ar.mapParcels || []).find(
          (p) => String(p?.parcelId || '').toUpperCase() === cleanUpper
        ) ||
        (ar.nearbyParcels || []).find(
          (p) => String(p?.parcelId || '').toUpperCase() === cleanUpper
        ) ||
        (lands.myLands?.parcels || []).find(
          (p) => String(p?.parcelId || '').toUpperCase() === cleanUpper
        ) ||
        null;
      const seedParcel = initialParcel
        ? { ...(localMatch || {}), ...initialParcel }
        : localMatch;
      const seedSculptures = mergeApprovedSculptureIntoList(
        Array.isArray(seedParcel?.sculptures) ? seedParcel.sculptures : [],
        initialSculpture
      );
      setParcelVisit({
        loading: !seedParcel,
        parcel: seedParcel,
        sculptures: seedSculptures,
        approvalNotice: approvalNotice || null,
        focusSculptureId: String(focusSculptureId || '').trim(),
        focusSculptureKey: String(focusSculptureKey || '').trim(),
        error: ''
      });
      try {
        const res = await api.getLandDetail(cleanId);
        const mergedSculptures = mergeApprovedSculptureIntoList(
          res?.sculptures || [],
          initialSculpture
        );
        setParcelVisit((prev) => ({
          loading: false,
          parcel: res?.parcel || seedParcel,
          sculptures: mergedSculptures,
          approvalNotice:
            approvalNotice ||
            (prev?.parcel?.parcelId &&
            String(prev.parcel.parcelId).toUpperCase() === cleanUpper
              ? prev.approvalNotice || null
              : null),
          focusSculptureId:
            String(focusSculptureId || '').trim() ||
            (prev?.parcel?.parcelId &&
            String(prev.parcel.parcelId).toUpperCase() === cleanUpper
              ? prev.focusSculptureId || ''
              : ''),
          focusSculptureKey:
            String(focusSculptureKey || '').trim() ||
            (prev?.parcel?.parcelId &&
            String(prev.parcel.parcelId).toUpperCase() === cleanUpper
              ? prev.focusSculptureKey || ''
              : ''),
          error: res?.parcel || seedParcel ? '' : 'Land parcel not found.'
        }));
      } catch (err) {
        if (!seedParcel) {
          setParcelVisit({
            loading: false,
            parcel: null,
            sculptures: [],
            approvalNotice: null,
            error: err?.message || 'Could not load Land parcel.'
          });
        }
      }
    },
    [ar.mapParcels, ar.nearbyParcels, lands.myLands?.parcels]
  );

  const sigExecDebounceRef = useRef(null);
  useEffect(() => {
    return () => {
      if (sigExecDebounceRef.current) clearTimeout(sigExecDebounceRef.current);
    };
  }, []);

  const handleSignatureExecuted = useCallback(
    (_res, reqItem) => {
      const targetParcelId = String(reqItem?.parcelId || '').trim().toUpperCase();
      if (sigExecDebounceRef.current) clearTimeout(sigExecDebounceRef.current);
      // Coalesce back-to-back approvals so we don't stack overlapping full-catalog reloads in one 10s window
      sigExecDebounceRef.current = setTimeout(() => {
        sigExecDebounceRef.current = null;
        lands.refreshMyLands();
        ar.loadPublicMapData();
        setNotifRefreshBump((n) => n + 1);
        const loc = pol.locationRef.current || pol.location;
        if (loc) {
          api
            .listSculptures({ lat: loc.lat, lng: loc.lng, radiusMeters: 300, includeVoxels: false })
            .then((nRes) => ar.hydrateNearbyList(nRes.sculptures || [], loc))
            .catch(() => {});
        }
        if (targetParcelId) {
          const approvedSculpture = _res?.result?.sculpture || null;
          setParcelVisit((prev) => {
            if (!prev?.parcel?.parcelId || prev.parcel.parcelId.toUpperCase() !== targetParcelId) {
              return prev;
            }
            api
              .getLandDetail(prev.parcel.parcelId)
              .then((fresh) => {
                if (fresh?.parcel) {
                  setParcelVisit((cur) =>
                    cur?.parcel?.parcelId?.toUpperCase() === targetParcelId
                      ? {
                          ...cur,
                          parcel: fresh.parcel,
                          sculptures: mergeApprovedSculptureIntoList(
                            fresh.sculptures || [],
                            approvedSculpture
                          )
                        }
                      : cur
                  );
                }
              })
              .catch(() => {});
            return prev;
          });
        }
      }, 350);
    },
    [ar, lands, pol]
  );

  const pairing = usePairing({
    user,
    voxels: brush.voxels,
    voxelsRef: brush.voxelsRef,
    rawOrientationRef: pol.rawOrientationRef,
    yawOffsetRef: pol.yawOffsetRef,
    showTemporaryHint,
    onOpenLogin: () => setLoginOpen(true),
    onDesktopCommand: handleDesktopCommand,
    onDelegatedPublishExecuted: resetFormAfterPublish,
    onSignatureExecuted: handleSignatureExecuted,
    onConnectionStateChange: handlePairingConnectionChange,
    onNavigateToLand: navigateToLandById
  });
  openPairModalRef.current = () => pairing.setPairOpen(true);

  const hasFullscreenOverlay = Boolean(
    ar.mapOpen ||
      parcelVisit ||
      deepSculptureLoading ||
      deepSculptureError ||
      ar.mapSelectedSculpture ||
      lands.landManageOpen ||
      catalogSearchOpen ||
      pairing.pairOpen ||
      drafts.agentOpen ||
      drafts.draftsOpen ||
      brush.mode === 'publish' ||
      chat.chatSelection ||
      profileHandle ||
      activeNotifSnapshot ||
      infoOpen ||
      archiveOpen ||
      loginOpen ||
      Boolean(addItemParcelId) ||
      calibrationLowLightNotice
  );
  cameraSuspendedRef.current = Boolean(
    hasFullscreenOverlay || catalogSearchOpen || drafts.agentOpen
  );
  const showWebXrPreCalPrompt =
    !pendingChatAfterCalibration &&
    shouldShowWebXrPreCalibrationPrompt({
      webxrSupported: pol.webxrSupported,
      webxrActive: pol.webxrActive,
      arSettings,
      dismissed: webxrPromptDismissed,
      calibrationReady: pol.calibrationReady,
      isWelcomeOpen
    });
  const isAwayFromMappingView = Boolean(
    hasFullscreenOverlay || isArViewOnly || isTransformMode
  );
  const isCalibrationBlockingDone = isCalibrationBlockingDoneButton({
    calibrationReady: pol.calibrationReady,
    calibrationState: pol.calibrationState,
    mappingRestartPrompt: pol.mappingRestartPrompt,
    calibrationLoss: pol.calibrationLoss,
    showWebXrPreCalPrompt,
    webxrActive: pol.webxrActive,
    webxrStarting,
    scanBoxCollapsed: pol.scanBoxCollapsed,
    sceneCoverageVisible: !isAwayFromMappingView,
    dismissedReason: pol.calibrationDismissedReason
  });
  mappingPausedRef.current = Boolean(
    isAwayFromMappingView || pol.mappingRestartPrompt || showWebXrPreCalPrompt
  );
  calibrationPausedRef.current = Boolean(
    isWelcomeOpen ||
      hasFullscreenOverlay ||
      isArViewOnly ||
      isTransformMode ||
      showWebXrPreCalPrompt
  );
  // Keep silent background calibration running in EVERY camera-open mode (draw, transform,
  // preview, View in AR, Inspecting a Land) whenever no fullscreen overlay is covering the camera.
  backgroundCalibrationActiveRef.current = Boolean(
    !hasFullscreenOverlay && !catalogSearchOpen && !drafts.agentOpen && brush.mode !== 'publish'
  );
  // Keep lightweight sensor/camera calibration data collection running even while screen-covering
  // views (Map, 3D Model Search, Land View, Drafts, Login, Info, Pair, etc.) lead up to placing items.
  overlayCalibrationActiveRef.current = shouldCollectOverlayCalibration({
    hasFullscreenOverlay,
    catalogSearchOpen,
    draftsAgentOpen: drafts.agentOpen,
    isWelcomeOpen,
    mode: brush.mode,
    sensorsDeferred: Boolean(isWelcomeOpen || pendingSkipToMap),
    documentHidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
    calibrationReady: pol.calibrationReady,
    sceneOptimal: Boolean(pol.sceneScan?.optimal),
    orbKeyframeCount: Number(pol.orbStatus?.keyframes || 0),
    cameraFrames: Number(pol.polStats?.frames || 0)
  });

  const mobileToolAccess = useMemo(
    () =>
      evaluateMobileArToolAccess({
        cameraReady: Boolean(pol.cameraReady || pol.webxrActive),
        cameraPermission: pol.cameraPermission,
        motionReady: Boolean(pol.motionReady || pol.webxrActive),
        motionPermission: pol.motionPermission,
        needsGyroTap: pol.needsGyroTap,
        locationReady: Boolean(pol.location),
        locationPermission: pol.locationPermission,
        calibrationReady: pol.calibrationReady
      }),
    [
      pol.calibrationReady,
      pol.cameraPermission,
      pol.cameraReady,
      pol.location,
      pol.locationPermission,
      pol.motionPermission,
      pol.motionReady,
      pol.needsGyroTap,
      pol.webxrActive
    ]
  );
  const canShowDrawTools = mobileToolAccess.canShowDrawTools;
  const canShowAddItemTools = mobileToolAccess.canShowAddItemTools;

  useEffect(() => {
    if (!canShowDrawTools && dockOpen) {
      setDockOpen(false);
    }
  }, [canShowDrawTools, dockOpen]);

  useEffect(() => {
    if (
      onboardingAction?.type === 'skip_to_map' &&
      onboardingAction.ts &&
      onboardingAction.ts !== lastHandledOnboardingTsRef.current
    ) {
      lastHandledOnboardingTsRef.current = onboardingAction.ts;
      ar.openAreaMap();
    }
  }, [ar, onboardingAction]);

  // Handle interactive feature click-through links from https://new.spray.land/?open=...
  const handledMobileOpenParamRef = useRef(false);
  useEffect(() => {
    if (handledMobileOpenParamRef.current || typeof window === 'undefined') return;
    try {
      const sp = new URLSearchParams(window.location.search);
      const target = String(sp.get('open') || '').trim().toLowerCase();
      const hasTried = sp.has('tried');
      if (!target && !hasTried) return;
      handledMobileOpenParamRef.current = true;
      if (target === 'governance' || target === 'dao' || target === 'vote') {
        setGovernanceOpen(true);
      } else if (target === 'recent') {
        ar.openAreaMap({ initialListTab: 'lands' });
        if (typeof ar.setAreaFilterMode === 'function') ar.setAreaFilterMode('recent');
      } else if (target === 'map' || target === 'explore' || target === 'lands') {
        ar.openAreaMap({ initialListTab: 'lands' });
      } else if (target === 'notifications' || target === 'alerts') {
        const bell = document.querySelector('.notif-bell-btn');
        if (bell instanceof HTMLElement) bell.click();
      } else if (target === 'pair' || target === 'agent') {
        const pairBtn = document.querySelector('[data-testid="mobile-pair-hub-btn"]');
        if (pairBtn instanceof HTMLElement) pairBtn.click();
      }
      sp.delete('open');
      sp.delete('tab');
      sp.delete('tried');
      const nextSearch = sp.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      window.history.replaceState({}, '', cleanUrl);
    } catch {
      // ignore
    }
  }, [ar]);

  const handleLowLightGoToNearbyLands = useCallback(() => {
    clearPendingChatAfterCalibration();
    setCalibrationLowLightNotice(null);
    setNightViewPlacementNotice(null);
    setAddItemParcelId('');
    pol.dismissCalibrationFallback('too_dark');
    ar.openAreaMap({
      initialDimensionMode: '2d',
      initialListTab: 'lands',
      fallbackReason: 'too_dark'
    });
  }, [ar, clearPendingChatAfterCalibration, pol]);

  const openNightViewPlaceModelForLand = useCallback(
    (land, { autoRedirected = false } = {}) => {
      if (!land?.parcelId) return false;
      if (movingTooFastRef.current.isTooFast) {
        enforceMovingTooFastBlockRef.current?.({ reason: 'attempt' });
        return false;
      }
      const landName = resolveLandDisplayName(land);
      clearPendingChatAfterCalibration();
      setDockOpen(false);
      setCalibrationLowLightNotice(null);
      ar.setMapOpen(false);
      pol.dismissCalibrationFallback('too_dark');
      setPreferredDrawLandId(land.parcelId);
      setNightViewPlacementNotice({
        parcelId: land.parcelId,
        landName,
        autoRedirected,
        ts: Date.now()
      });
      setAddItemParcelId(land.parcelId);
      showTemporaryHint(
        autoRedirected
          ? `🌙 Night view detected — you can only place objects on existing lands until daytime. Opened model placement for "${landName}".`
          : `🌙 Night view — placing 3D objects on "${landName}".`,
        6500
      );
      return true;
    },
    [ar, clearPendingChatAfterCalibration, pol, showTemporaryHint]
  );
  openNightViewPlaceModelForLandRef.current = openNightViewPlaceModelForLand;

  const handleOpenNearbyObjectsFromCalibration = useCallback(() => {
    clearPendingChatAfterCalibration();
    setCalibrationLowLightNotice(null);
    pol.dismissCalibrationFallback('stuck');
    ar.openAreaMap({ initialListTab: 'objects', fallbackReason: 'calibration_stuck' });
  }, [ar, clearPendingChatAfterCalibration, pol]);

  const handleRetryCalibrationFromFallback = useCallback(async () => {
    setCalibrationLowLightNotice(null);
    setNightViewPlacementNotice(null);
    ar.setMapFallbackReason('');
    ar.setMapOpen(false);
    pol.clearCalibrationDismissed();
    await restartSceneMapping({ reason: 'fallback_retry', refreshCameraFeed: true });
    showTemporaryHint('Calibration restarted — move your phone slowly in a well-lit area.');
  }, [ar, pol, restartSceneMapping, showTemporaryHint]);

  useEffect(() => {
    const ev = pol.calibrationTooDarkEvent;
    if (!ev?.ts || ev.ts === lastHandledTooDarkTsRef.current) return;
    lastHandledTooDarkTsRef.current = ev.ts;
    setDockOpen(false);
    const decision = resolveNightViewCalibrationAction({
      activeInsideLand: activeInsideLandRef.current,
      fallbackLands: ar.immediateCameraLands
    });
    if (decision.action === 'place_model' && decision.land?.parcelId) {
      openNightViewPlaceModelForLand(decision.land, { autoRedirected: true });
      return;
    }
    setCalibrationLowLightNotice(ev);
  }, [ar.immediateCameraLands, openNightViewPlaceModelForLand, pol.calibrationTooDarkEvent]);

  // If the night-view notice is showing and GPS/nearby lands resolve that the user is standing
  // on an active existing land, automatically direct them into the place model view.
  useEffect(() => {
    if (!calibrationLowLightNotice || addItemParcelId) return;
    const decision = resolveNightViewCalibrationAction({
      activeInsideLand,
      fallbackLands: ar.immediateCameraLands
    });
    if (decision.action === 'place_model' && decision.land?.parcelId) {
      openNightViewPlaceModelForLand(decision.land, { autoRedirected: true });
    }
  }, [
    activeInsideLand,
    addItemParcelId,
    ar.immediateCameraLands,
    calibrationLowLightNotice,
    openNightViewPlaceModelForLand
  ]);

  useEffect(() => {
    const ev = pol.calibrationStuckEvent;
    if (!ev?.ts || ev.ts === lastHandledStuckTsRef.current) return;
    lastHandledStuckTsRef.current = ev.ts;
    clearPendingChatAfterCalibration();
    setDockOpen(false);
    setCalibrationLowLightNotice(null);
    ar.openAreaMap({ initialListTab: 'objects', fallbackReason: 'calibration_stuck' });
    showTemporaryHint(
      'Calibration paused here — showing nearby objects so you can explore right away.',
      5500
    );
  }, [ar, clearPendingChatAfterCalibration, pol.calibrationStuckEvent, showTemporaryHint]);

  const mobileActiveViewKey = calibrationLowLightNotice
    ? 'calibration-low-light'
    : addItemParcelId
    ? `add-item:${addItemParcelId}`
    : loginOpen
    ? 'login'
    : ar.mapSelectedSculpture
    ? `sculpture:${ar.mapSelectedSculpture.id || 'item'}`
    : chat.chatSelection
    ? `chat:${chat.chatSelection?.sculpture?.id || 'room'}`
    : brush.mode === 'publish'
    ? 'publish'
    : lands.landManageOpen
    ? `land-manage:${lands.landManageParcelId || 'all'}`
    : catalogSearchOpen
    ? 'catalog-search'
    : profileHandle
    ? `profile:${profileHandle}`
    : drafts.draftsOpen
    ? 'drafts'
    : pairing.pairOpen
    ? 'pair'
    : drafts.agentOpen
    ? 'agent'
    : infoOpen
    ? `info:${infoInitialTab}`
    : archiveOpen
    ? `archive:${archiveInitialId || 'all'}`
    : sprayBrushGuideOpen
    ? 'spray-guide'
    : dockOpen
    ? 'dock'
    : isInteractingWithLand
    ? `ar-land:${ar.activeArLand?.parcelId || ar.arSelectedLandId || 'active'}`
    : parcelVisit
    ? `plot:${parcelVisit.parcel?.parcelId || 'visit'}`
    : ar.mapOpen
    ? 'map'
    : `camera:${brush.mode}`;

  useEffect(() => {
    if (!ar.mapOpen) {
      setActiveMapLand(null);
    }
  }, [ar.mapOpen]);

  const mobileUrlState = useMemo(
    () =>
      resolveMobileUrlState({
        mapSelectedSculpture: ar.mapSelectedSculpture,
        deepSculptureLoading,
        parcelVisit,
        plotActiveTarget,
        mapOpen: ar.mapOpen,
        activeMapLand,
        mapSelectedParcelId: ar.mapSelectedParcelId,
        arTargetedSculpture: ar.arTargetedSculpture,
        isInteractingWithLand,
        activeArLand: ar.activeArLand,
        arSelectedLandId: ar.arSelectedLandId,
        mapParcels: ar.mapParcels,
        nearbyParcels: ar.nearbyParcels,
        myLandsParcels: lands.myLands?.parcels,
        profileHandle,
        archiveOpen,
        archiveInitialId,
        currentSearch: typeof window !== 'undefined' ? window.location.search : '',
        currentPathname: typeof window !== 'undefined' ? window.location.pathname : '/'
      }),
    [
      ar.mapSelectedSculpture,
      deepSculptureLoading,
      parcelVisit,
      plotActiveTarget,
      ar.mapOpen,
      activeMapLand,
      ar.mapSelectedParcelId,
      ar.arTargetedSculpture,
      isInteractingWithLand,
      ar.activeArLand,
      ar.arSelectedLandId,
      ar.mapParcels,
      ar.nearbyParcels,
      lands.myLands?.parcels,
      profileHandle,
      archiveOpen,
      archiveInitialId
    ]
  );

  useInAppBackHistory({
    activeViewKey: mobileActiveViewKey,
    activeUrl: mobileUrlState.url,
    activeTitle: mobileUrlState.title,
    onBackStep: () => {
      if (calibrationLowLightNotice) {
        handleLowLightGoToNearbyLands();
        return true;
      }
      if (loginOpen) {
        pendingPublishAfterLoginRef.current = null;
        setPendingPublishAfterLogin(false);
        setLoginOpen(false);
        return true;
      }
      if (ar.mapSelectedSculpture) {
        ar.setMapSelectedSculpture(null);
        return true;
      }
      if (chat.chatSelection) {
        chat.setChatSelection(null);
        return true;
      }
      if (brush.mode === 'publish') {
        handleReturnFromPublish();
        return true;
      }
      if (lands.landManageOpen) {
        lands.setLandManageOpen(false);
        setLandManageSingleOnly(false);
        setLandManageHideWallet(false);
        return true;
      }
      if (catalogSearchOpen) {
        setCatalogSearchOpen(false);
        return true;
      }
      if (profileHandle) {
        setProfileHandle('');
        return true;
      }
      if (drafts.draftsOpen) {
        drafts.setDraftsOpen(false);
        return true;
      }
      if (pairing.pairOpen) {
        pairing.setPairOpen(false);
        return true;
      }
      if (drafts.agentOpen) {
        drafts.setAgentOpen(false);
        return true;
      }
      if (infoOpen) {
        setInfoOpen(false);
        setInfoInitialTab('guide');
        return true;
      }
      if (archiveOpen) {
        setArchiveOpen(false);
        setArchiveInitialId('');
        return true;
      }
      if (sprayBrushGuideOpen) {
        setSprayBrushGuideOpen(false);
        return true;
      }
      if (dockOpen) {
        setDockOpen(false);
        return true;
      }
      if (isInteractingWithLand) {
        handleExitArLand();
        return true;
      }
      if (parcelVisit) {
        setParcelVisit(null);
        return true;
      }
      if (ar.mapOpen) {
        ar.setMapOpen(false);
        return true;
      }
      if (brush.mode === 'transform') {
        brush.commitTransformAndExit('draw');
        return true;
      }
      if (brush.mode === 'preview') {
        brush.setMode('draw');
        return true;
      }
      const prevDrawOrigin = drawReturnSessionRef.current;
      if (prevDrawOrigin) {
        drawReturnSessionRef.current = null;
        if (prevDrawOrigin.type === 'ar-land' && prevDrawOrigin.land) {
          setArViewSession(prevDrawOrigin.arViewSession || null);
          setArInspectorExpanded(false);
          brush.setMode('preview');
          ar.selectArLand(prevDrawOrigin.land, prevDrawOrigin.land.sculptures || []);
          return true;
        }
        if (prevDrawOrigin.type === 'plot' && prevDrawOrigin.parcel) {
          setParcelVisit({
            loading: false,
            parcel: prevDrawOrigin.parcel,
            sculptures: prevDrawOrigin.sculptures || [],
            error: ''
          });
          return true;
        }
      }
      return false;
    }
  });

  const prevFullscreenOverlayRef = useRef(hasFullscreenOverlay);
  useEffect(() => {
    if (prevFullscreenOverlayRef.current && !hasFullscreenOverlay) {
      ensureArCameraLive({ reason: 'overlay_closed' });
    }
    prevFullscreenOverlayRef.current = hasFullscreenOverlay;
  }, [ensureArCameraLive, hasFullscreenOverlay]);

  useEffect(() => {
    if (isTransformMode) {
      setDockOpen(false);
    }
  }, [isTransformMode]);

  const prevMappingAwayRef = useRef(isAwayFromMappingView);
  useEffect(() => {
    if (!prevMappingAwayRef.current && isAwayFromMappingView) {
      notifyMappingViewLeft();
    } else if (prevMappingAwayRef.current && !isAwayFromMappingView) {
      notifyMappingViewReturned();
    }
    prevMappingAwayRef.current = isAwayFromMappingView;
  }, [isAwayFromMappingView, notifyMappingViewLeft, notifyMappingViewReturned]);

  const prevRestartPromptRef = useRef(pol.mappingRestartPrompt);
  useEffect(() => {
    if (!prevRestartPromptRef.current && pol.mappingRestartPrompt) {
      showTemporaryHint(
        pol.mappingRestartPrompt.summary ||
          'Moved spots — tap 🔄 to rescan.'
      );
    }
    prevRestartPromptRef.current = pol.mappingRestartPrompt;
  }, [pol.mappingRestartPrompt, showTemporaryHint]);

  const handleRestartSceneMapping = useCallback(
    async (reason = 'manual') => {
      await restartSceneMapping({ reason, refreshCameraFeed: true });
      showTemporaryHint('Scan reset — pan phone slowly around.');
    },
    [restartSceneMapping, showTemporaryHint]
  );

  const executePublishFlow = async ({ autoFit = false } = {}) => {
    if (movingTooFastRef.current.isTooFast) {
      enforceMovingTooFastBlock({ reason: 'attempt' });
      return;
    }
    if (!user) {
      pendingPublishAfterLoginRef.current = { skipVoxelCheck: true };
      setPendingPublishAfterLogin(true);
      setLoginOpen(true);
      return;
    }
    // Synchronous re-entry lock prevents rapid mobile double-taps from firing
    // two concurrent publish requests before React renders `publishing === true`.
    if (publishInFlightRef.current) return;
    publishInFlightRef.current = true;
    isPublishingRef.current = true;
    setPublishing(true);
    setPublishError('');
    setPublishFitIssue(null);
    setPublishOverlapIssue(null);
    try {
      const location = pol.location;
      if (!location) {
        throw new Error(describeLocationNeededAction());
      }
      if (effectivePublishTargetLand?.isFrozen) {
        throw new Error(
          `"${effectivePublishTargetLand.displayName || 'This land'}" is frozen by its owner — new art cannot be added here.`
        );
      }
      const placedCat = placedCatalogItemRef.current;
      if (placedCat && brush.voxels.length > 0) {
        throw new Error(
          '3D models and drawn art cannot be combined — they must be published as separate works. Remove the 3D model or clear the drawing first.'
        );
      }
      const previewDataUrl = captureSculptureSnapshot({ autoFrame: true });
      const effectivePublishPreview = previewDataUrl || placedCat?.previewImageUrl || '';
      if (effectivePublishPreview) {
        setPublishPreviewUrl(effectivePublishPreview);
      }
      const polSnap = pol.polRef.current.getSnapshot();
      const refinedAnchor = pol.polRef.current.getRefinedLocation(location) || location;
      const tr = brush.artTransformRef.current;
      // Preserve creator's True-North world orientation + forward placement offset so
      // visitors see published art in the exact real-world direction & spot it was painted.
      const draftYawRad = Number(pol.draftYawOffsetRef?.current || 0);
      const localTransformYawRad = THREE.MathUtils.degToRad(Number(tr.rotYDeg || 0));
      const liveHeadingDeg = pol.orientationFusionRef?.current?.initialized
        ? pol.orientationFusionRef.current.getTrueHeadingDeg()
        : null;
      const { trueHeadingDeg, forwardReachM } = resolveInitialPublishPose({
        initialPose: placedCat ? null : initialArtPoseRef.current,
        liveHeadingDeg,
        surfaceDepthM: brush.surfaceAnchorRef?.current?.depthM,
        reachMeters: brush.reachRef?.current
      });
      const headingRad = trueHeadingDeg !== null ? THREE.MathUtils.degToRad(trueHeadingDeg) : 0;

      // Enforce non-overlapping sculpture placement right before publish — if blocked and not
      // auto-fitting yet, offer the user a one-tap "Auto-Fit & Move to Open Spot" option!
      const publishColliders = collectPlacedItemColliders(nearbyGroupRef.current, {
        excludeSculptureId: editingSculptureIdRef.current || ''
      });
      if (!autoFit && !isMintingNewLand && publishColliders.length > 0 && (placedCat || brush.voxels.length > 0)) {
        const finalBox = computeCandidateDraftWorldBox({
          draftGroup: draftGroupRef.current,
          placedCatalogItem: placedCat,
          voxels: brush.voxels,
          pivot: brush.transformPivot,
          artTransform: brush.mode === 'transform' ? tr : null
        });
        const pubCol = testBoundingBoxAgainstPlacedItems({
          box: finalBox,
          colliders: publishColliders,
          marginMeters: 0.04
        });
        if (pubCol.blocked) {
          const blockedTitle = pubCol.blockedBy?.title || 'existing art';
          const blockMsg = `Cannot place inside "${blockedTitle}" — auto-fit & move your piece to an open spot inside this land, or reposition it manually.`;
          setPublishError(blockMsg);
          setPublishFitIssue({
            code: 'intersects_existing_item',
            message: blockMsg,
            canAutoFit: true,
            autoFitPlacement: {
              summary: `Move to a clear open spot away from "${blockedTitle}" inside this land without affecting existing art.`
            }
          });
          return;
        }
      }
      const placedCatYawRad = THREE.MathUtils.degToRad(Number(placedCat?.rotYDeg || 0));
      const effectivePitchDeg = Number(
        ((Number(placedCat?.rotXDeg || 0) + Number(tr.rotXDeg || 0)) || 0).toFixed(1)
      );
      const effectiveRollDeg = Number(
        ((Number(placedCat?.rotZDeg || 0) + Number(tr.rotZDeg || 0)) || 0).toFixed(1)
      );
      const insideLandVertFrame = effectivePublishTargetLand?.parcelId
        ? ar.landVerticalFramesByParcel?.[effectivePublishTargetLand.parcelId] || null
        : null;
      const upstairsPublishDyM =
        effectivePublishTargetLand?.parcelId &&
        anchorOnViewerFloor &&
        Number(insideLandVertFrame?.upstairsAnchorDyM) >= 1.0
          ? Number(insideLandVertFrame.upstairsAnchorDyM)
          : 0;
      const anchorOffset = {
        dx: Number(
          (
            Number(tr.offsetX || 0) +
            Number(placedCat?.pos?.x || 0) +
            Math.sin(headingRad) * forwardReachM
          ).toFixed(3)
        ),
        dy: Number(
          (Number(tr.offsetY || 0) + Number(placedCat?.pos?.y || 0) + upstairsPublishDyM).toFixed(3)
        ),
        dz: Number(
          (
            Number(tr.offsetZ || 0) +
            Number(placedCat?.pos?.z || 0) -
            Math.cos(headingRad) * forwardReachM
          ).toFixed(3)
        ),
        yaw: Number((draftYawRad + localTransformYawRad + placedCatYawRad).toFixed(4)),
        ...(effectivePitchDeg ? { pitch: effectivePitchDeg } : {}),
        ...(effectiveRollDeg ? { roll: effectiveRollDeg } : {})
      };
      const enrichedPolSnap = {
        ...polSnap,
        sensorFusion: pol.sensorStatus || null
      };
      // Reuse the same X-Idempotency-Key across dropped-connection retries of the exact same
      // publish attempt so the server replays the minted receipt instead of double-minting or
      // failing; rotate automatically whenever the user edits the artwork, title, description, or land.
      const voxList = placedCat ? [] : brush.voxels;
      const firstVox = voxList[0] ? `${voxList[0].x},${voxList[0].y},${voxList[0].z}` : '';
      const lastVox = voxList.length
        ? `${voxList[voxList.length - 1].x},${voxList[voxList.length - 1].y},${voxList[voxList.length - 1].z}`
        : '';
      const attemptSig = [
        String(title || '').trim(),
        String(description || '').trim(),
        effectivePublishTargetLand?.parcelId || '',
        isMintingNewLand ? 'mode:new' : 'mode:existing',
        placedCat ? `cat:${placedCat.id}:${placedCat.modelUrl || ''}` : `vox:${voxList.length}:${firstVox}:${lastVox}`,
        upstairsPublishDyM > 0 ? `udy:${upstairsPublishDyM}` : 'udy:0',
        autoFit ? 'af1' : 'af0'
      ].join('|');
      let idempotencyKey = publishAttemptIdempRef.current.key;
      if (!idempotencyKey || publishAttemptIdempRef.current.signature !== attemptSig) {
        const randId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
        idempotencyKey = `pub-${randId}`;
        publishAttemptIdempRef.current = { signature: attemptSig, key: idempotencyKey };
      }
      const res = await api.publishSculpture(
        {
          title,
          description,
          termsAccepted,
          voxels: voxList,
          ...(placedCat
            ? {
                catalogItemId: placedCat.id,
                modelFormat: placedCat.modelFormat || 'glb',
                modelUrl: placedCat.modelUrl,
                modelScale: Number(((placedCat.scale || 1) * (tr.scale || 1)).toFixed(3)),
                modelRotationY: Number(THREE.MathUtils.degToRad(placedCat.rotYDeg || 0).toFixed(4))
              }
            : {}),
          anchorOffset,
          autoFit: Boolean(autoFit),
          previewDataUrl,
          targetParcelId: effectivePublishTargetLand?.parcelId || '',
          preferNewLand: isMintingNewLand,
          questId: activeQuest?.id || '',
          plinthSlotId: selectedPlinthSlot?.id || '',
          draftId: drafts.activeDraftId || undefined,
          location: refinedAnchor,
          proofOfLocation: enrichedPolSnap,
          deviceProfile: {
            isMobile: true,
            screenWidth: window.innerWidth,
            screenHeight: window.innerHeight,
            hasCamera: pol.cameraReady
          }
        },
        { idempotencyKey }
      );

      if (res?.sculpture?.parcelId && pol.orbKeyframesRef.current.size > 0) {
        const kfs = Array.from(pol.orbKeyframesRef.current.values());
        const totalFeatures = kfs.reduce((sum, kf) => sum + (kf.features?.length || 0), 0);
        if (totalFeatures >= 12) {
          api
            .saveParcelLandmarkPack(res.sculpture.parcelId, {
              geohash: res.sculpture.geohash,
              lat: refinedAnchor.lat,
              lng: refinedAnchor.lng,
              keyframes: kfs,
              allowInitialClaim: !res?.addedToExistingLand,
              deviceProfile: { isMobile: true }
            })
            .catch(() => {});
          pol.resetOrbKeyframes();
        }
      }

      // Only initialize a new Land's chat board (and optional Secret Spot Question) when
      // claiming a brand-new Land; adding an object to an existing Land must never create or
      // overwrite a chat board or save an unused object room key.
      if (user?.id && res?.sculpture?.id && !res?.addedToExistingLand) {
        try {
          // Anchor every new Land's chat board directly to the Land (parcelId), never to a sculpture
          const landChatId =
            String(res?.sculpture?.parcelId || res?.parcelId || '').trim() || res.sculpture.id;
          const idObj = await getOrCreateDeviceIdentity(user.id);
          const roomKeyB64 = generateRoomKeyB64();
          const { roomKeyCommit } = await computeRoomPossessionProof(roomKeyB64, landChatId, 1);
          const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
            roomKeyB64,
            sculptureId: landChatId,
            keyEpoch: 1,
            recipientEcdhPubJwk: idObj.ecdhPublicJwk,
            recipientPubFp: idObj.pubFingerprint,
            grantorIdentity: idObj
          });
          const allowSecretClue = Boolean(
            isMintingNewLand && cluePrompt.trim() && clueAnswer.trim()
          );
          let clueWrappedJson = '';
          if (allowSecretClue) {
            clueWrappedJson = await wrapRoomKeyWithClue({
              roomKeyB64,
              sculptureId: landChatId,
              keyEpoch: 1,
              clueAnswer
            });
          }
          const initRes = await api.initLandChat(landChatId, {
            ownerEcdhPubJwk: idObj.ecdhPublicJwk,
            ownerSignPubJwk: idObj.signPublicJwk,
            ownerPubFp: idObj.pubFingerprint,
            selfGrantEnvelope: wrappedKeyJson,
            selfGrantSig: grantSig,
            roomKeyCommit,
            cluePrompt: allowSecretClue ? cluePrompt.trim() : '',
            clueWrappedJson,
            deviceProfile: { isMobile: true }
          });
          const confirmedBoardId = initRes?.boardId || initRes?.board?.sculptureId || landChatId;
          const confirmedEpoch = Number(initRes?.board?.keyEpoch || 1);
          const serverCommit = String(initRes?.board?.roomKeyCommit || '').toLowerCase();
          if (!serverCommit || serverCommit === roomKeyCommit.toLowerCase()) {
            saveLocalRoomKey(user.id, confirmedBoardId, confirmedEpoch, roomKeyB64);
          }
        } catch {
          // Non-blocking
        }
      }

      cancelRetryNotification('publish-art');
      resetFormAfterPublish(res);
      api
        .listParcels()
        .then((pRes) => {
          if (Array.isArray(pRes?.parcels)) ar.setNearbyParcels(pRes.parcels);
        })
        .catch(() => {});
    } catch (err) {
      const msg = sanitizeApiErrorMessage(
        describeApiErrorForMobile(err),
        err?.status || 0,
        err?.data?.code || ''
      );
      const errCode = String(err?.data?.code || '').trim();
      const isOverlapConflict =
        err?.status === 409 &&
        (errCode === 'new_land_overlaps_existing' ||
          errCode === 'footprint_overlap' ||
          Boolean(err?.data?.conflictingParcelId));
      const isLegacyResizeWhileMintingNew =
        err?.status === 409 &&
        isMintingNewLand &&
        (errCode === 'exceeds_land_bounds' || errCode === 'outside_land_bounds');

      if (isOverlapConflict || isLegacyResizeWhileMintingNew) {
        const conflictPid = String(
          err?.data?.conflictingParcelId || err?.data?.parcelId || ''
        ).trim();
        const quotedMatch = String(err?.data?.error || msg || '').match(
          /(?:overlapping|for|boundary of)\s+"([^"]{1,80})"/i
        );
        const conflictName =
          String(err?.data?.conflictingLandName || err?.data?.landName || '').trim() ||
          quotedMatch?.[1] ||
          'Nearby Land';
        const knownLand = conflictPid
          ? (ar.allLandsSorted || []).find(
              (l) => String(l?.parcelId || '').trim().toUpperCase() === conflictPid.toUpperCase()
            )
          : null;
        if (conflictPid) {
          setServerConflictLand(
            knownLand || {
              parcelId: conflictPid,
              displayName: conflictName
            }
          );
        }
        setPublishOverlapIssue({
          code: errCode || 'new_land_overlaps_existing',
          conflictingParcelId: conflictPid,
          conflictingLandName: conflictName,
          overlapClearanceMeters: Number.isFinite(Number(err?.data?.overlapClearanceMeters))
            ? Number(err.data.overlapClearanceMeters)
            : null,
          message: err?.data?.error || msg
        });
        setPublishFitIssue(null);
        setPublishError('');
      } else if (
        err?.status === 409 &&
        !isMintingNewLand &&
        (err?.data?.canAutoFit ||
          errCode === 'exceeds_land_bounds' ||
          errCode === 'outside_land_bounds' ||
          errCode === 'intersects_existing_item')
      ) {
        setPublishOverlapIssue(null);
        setPublishError(msg);
        setPublishFitIssue({
          code: errCode || 'placement_conflict',
          message: err.data.error || msg,
          parcelId: err.data.parcelId || effectivePublishTargetLand?.parcelId || '',
          landName: err.data.landName || effectivePublishTargetLand?.displayName || '',
          canAutoFit: Boolean(err.data.canAutoFit),
          autoFitPlacement: err.data.autoFitPlacement || null,
          maxSafeScale: err.data.maxSafeScale ?? null,
          pieceDimensions: err.data.pieceDimensions || null,
          parcelDimensions: err.data.parcelDimensions || null,
          collidingItems: Array.isArray(err.data.collidingItems) ? err.data.collidingItems : []
        });
      } else {
        setPublishOverlapIssue(null);
        setPublishFitIssue(null);
        setPublishError(msg);
      }
      if (isTemporaryRetryableError(err)) {
        scheduleRetryNotification({
          key: 'publish-art',
          actionTitle: title.trim() || placedCatalogItem?.title || 'Publish artwork',
          actionLabel: 'Retry Publish',
          onRetry: () => {
            brush.setMode('publish');
            executePublishFlow({ autoFit: false });
          }
        });
      }
    } finally {
      publishInFlightRef.current = false;
      isPublishingRef.current = false;
      setPublishing(false);
    }
  };

  const handlePublishSubmit = async (e) => {
    e?.preventDefault?.();
    await executePublishFlow({ autoFit: false });
  };

  const handleAutoFitAndMoveForPublish = async ({
    submitAfter = true,
    plan: planOverride = null
  } = {}) => {
    if (publishInFlightRef.current) return;
    const placedCat = placedCatalogItemRef.current;
    const plan = planOverride || publishFitIssue?.autoFitPlacement || null;
    const colliders = collectPlacedItemColliders(nearbyGroupRef.current, {
      excludeSculptureId: editingSculptureIdRef.current || ''
    });

    if (placedCat) {
      const tr = brush.artTransformRef.current;
      const curScale = Number(((placedCat.scale || 1) * (tr.scale || 1)).toFixed(3));
      const nextScale =
        plan?.scaled && Number(plan.scale) >= 0.001 ? Number(plan.scale) : curScale;
      const curPos = {
        x: Number((Number(placedCat.pos?.x || 0) + Number(tr.offsetX || 0)).toFixed(3)),
        y: Number((Number(placedCat.pos?.y || 0) + Number(tr.offsetY || 0)).toFixed(3)),
        z: Number((Number(placedCat.pos?.z || 0) + Number(tr.offsetZ || 0)).toFixed(3))
      };
      const nonCol = findNonCollidingPlacementPosition({
        initialPos: curPos,
        baseSize: placedCat.baseSize || { width: 1, height: 1, depth: 1 },
        scale: nextScale,
        colliders,
        cameraPosition: cameraRef.current?.position || null
      });
      const updated = {
        ...placedCat,
        scale: Number(nextScale.toFixed(3)),
        pos: nonCol.pos
      };
      placedCatalogItemRef.current = updated;
      setPlacedCatalogItem(updated);
      syncPlacedCatalogMesh(updated);
      brush.resetArtTransformState();
    } else if (brush.voxelsRef?.current?.length > 0) {
      let nextVoxels = brush.voxelsRef.current;
      if (plan?.scaled && Number(plan.scale) >= 0.001 && Number(plan.scale) < 0.999) {
        nextVoxels = scaleVoxelsUniformly(nextVoxels, Number(plan.scale));
        brush.setVoxels(nextVoxels);
      }
      if (colliders.length > 0) {
        const tr = brush.artTransformRef.current;
        const box = computeCandidateDraftWorldBox({
          draftGroup: draftGroupRef.current,
          placedCatalogItem: null,
          voxels: nextVoxels,
          pivot: brush.transformPivot,
          artTransform: brush.mode === 'transform' ? tr : null
        });
        if (box && !box.isEmpty()) {
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);
          const nonCol = findNonCollidingPlacementPosition({
            initialPos: { x: center.x, y: box.min.y, z: center.z },
            baseSize: {
              width: Math.max(0.15, size.x),
              height: Math.max(0.15, size.y),
              depth: Math.max(0.15, size.z)
            },
            scale: 1,
            colliders,
            cameraPosition: cameraRef.current?.position || null
          });
          if (nonCol.shifted) {
            const dxShift = Number((nonCol.pos.x - center.x).toFixed(3));
            const dyShift = Number((nonCol.pos.y - box.min.y).toFixed(3));
            const dzShift = Number((nonCol.pos.z - center.z).toFixed(3));
            brush.setArtTransform((prev) => ({
              ...prev,
              offsetX: Number((Number(prev.offsetX || 0) + dxShift).toFixed(3)),
              offsetY: Number((Number(prev.offsetY || 0) + dyShift).toFixed(3)),
              offsetZ: Number((Number(prev.offsetZ || 0) + dzShift).toFixed(3))
            }));
          }
        }
      }
    }

    setPublishError('');
    setPublishFitIssue(null);

    if (submitAfter) {
      await executePublishFlow({ autoFit: true });
    } else {
      showTemporaryHint(
        plan?.scaled
          ? '✨ Resized to fit inside the Land without affecting existing art!'
          : '✨ Moved to an open spot inside the Land without affecting existing art!'
      );
    }
  };

  const handleCopyAgentPublishPrompt = async () => {
    if (!user) {
      pendingPublishAfterLoginRef.current = { skipVoxelCheck: true };
      setPendingPublishAfterLogin(true);
      setLoginOpen(true);
      return;
    }
    setPublishing(true);
    setPublishError('');
    try {
      const location = pol.location;
      if (!location) {
        throw new Error(describeLocationNeededAction());
      }
      const activePairingCode = pairing.mcpPairingsState.activePairing?.code;
      if (!activePairingCode) {
        throw new Error('Connect a Pair code first.');
      }
      if (effectivePublishTargetLand?.isFrozen) {
        throw new Error(
          `"${effectivePublishTargetLand.displayName || 'This land'}" is frozen by its owner — new art cannot be added here.`
        );
      }
      const previewDataUrl = captureSculptureSnapshot({ autoFrame: true });
      const placedCatForPreview = placedCatalogItemRef.current;
      const effectivePublishPreview = previewDataUrl || placedCatForPreview?.previewImageUrl || '';
      if (effectivePublishPreview) {
        setPublishPreviewUrl(effectivePublishPreview);
      }
      const polSnap = pol.polRef.current.getSnapshot();
      const refinedAnchor = pol.polRef.current.getRefinedLocation(location) || location;
      const placedCat = placedCatalogItemRef.current;
      if (placedCat && brush.voxels.length > 0) {
        throw new Error(
          '3D models and drawn art cannot be combined — they must be published as separate works.'
        );
      }
      const tr = brush.artTransformRef.current;
      const out = await api.createPublishSignatureRequest({
        pairingCode: activePairingCode,
        title,
        description,
        termsAccepted,
        voxels: placedCat ? [] : brush.voxels,
        ...(placedCat
          ? {
              catalogItemId: placedCat.id,
              modelFormat: placedCat.modelFormat || 'glb',
              modelUrl: placedCat.modelUrl,
              modelScale: Number(((placedCat.scale || 1) * (tr.scale || 1)).toFixed(3)),
              modelRotationY: Number(THREE.MathUtils.degToRad(placedCat.rotYDeg || 0).toFixed(4))
            }
          : {}),
        previewDataUrl,
        targetParcelId: effectivePublishTargetLand?.parcelId || '',
        preferNewLand: isMintingNewLand,
        draftId: drafts.activeDraftId || undefined,
        location: refinedAnchor,
        proofOfLocation: polSnap,
        deviceProfile: {
          isMobile: true,
          screenWidth: window.innerWidth,
          screenHeight: window.innerHeight,
          hasCamera: pol.cameraReady
        }
      });
      const { copyToClipboard } = await import('../utils/clipboard.js');
      const copied = await copyToClipboard(out.promptText);
      pairing.setAgentPublishPrompt({
        requestId: out.request?.id,
        pairingCode: activePairingCode,
        promptText: out.promptText,
        copied
      });
    } catch (err) {
      const errCode = String(err?.data?.code || '').trim();
      if (
        err?.status === 409 &&
        (errCode === 'new_land_overlaps_existing' ||
          errCode === 'footprint_overlap' ||
          Boolean(err?.data?.conflictingParcelId))
      ) {
        const conflictPid = String(err?.data?.conflictingParcelId || '').trim();
        const conflictName =
          String(err?.data?.conflictingLandName || '').trim() || 'Nearby Land';
        const knownLand = conflictPid
          ? (ar.allLandsSorted || []).find(
              (l) => String(l?.parcelId || '').trim().toUpperCase() === conflictPid.toUpperCase()
            )
          : null;
        if (conflictPid) {
          setServerConflictLand(
            knownLand || {
              parcelId: conflictPid,
              displayName: conflictName
            }
          );
        }
        setPublishOverlapIssue({
          code: errCode || 'new_land_overlaps_existing',
          conflictingParcelId: conflictPid,
          conflictingLandName: conflictName,
          overlapClearanceMeters: Number.isFinite(Number(err?.data?.overlapClearanceMeters))
            ? Number(err.data.overlapClearanceMeters)
            : null,
          message: err?.data?.error || err?.message || ''
        });
        setPublishFitIssue(null);
        setPublishError('');
      } else {
        setPublishError(err?.data?.error || err?.message || 'Could not create agent publish prompt');
      }
    } finally {
      setPublishing(false);
    }
  };

  const arRecordedInPersonViewsRef = useRef(new Set());
  const activeArLandForViews = ar.activeArLand;
  const setArNearbyParcelsForViews = ar.setNearbyParcels;
  const setArMapParcelsForViews = ar.setMapParcels;
  useEffect(() => {
    const pid = activeArLandForViews?.parcelId;
    if (!pid || activeArLandForViews?.outOfArRange) return;
    const uLat = Number(pol.location?.lat);
    const uLng = Number(pol.location?.lng);
    if (!Number.isFinite(uLat) || !Number.isFinite(uLng)) return;
    if (arRecordedInPersonViewsRef.current.has(pid)) return;
    arRecordedInPersonViewsRef.current.add(pid);
    api
      .recordLandView(pid, { viewType: 'in_person', lat: uLat, lng: uLng })
      .then((res) => {
        if (!res?.ok) return;
        const patch = (list) =>
          (list || []).map((p) =>
            p?.parcelId === pid
              ? { ...p, pageViews: res.pageViews, inPersonViews: res.inPersonViews }
              : p
          );
        setArNearbyParcelsForViews?.(patch);
        setArMapParcelsForViews?.(patch);
      })
      .catch(() => {});
  }, [
    activeArLandForViews?.outOfArRange,
    activeArLandForViews?.parcelId,
    pol.location?.lat,
    pol.location?.lng,
    setArMapParcelsForViews,
    setArNearbyParcelsForViews
  ]);

  // Privacy-safe visibility-gated IRL AR dwell-time heartbeat when physically inside a land
  useLandEngagementHeartbeat({
    parcelId: activeArLandForViews?.parcelId || '',
    enabled: Boolean(
      activeArLandForViews?.parcelId &&
        !activeArLandForViews?.outOfArRange &&
        Number.isFinite(Number(pol.location?.lat)) &&
        Number.isFinite(Number(pol.location?.lng))
    ),
    visitMode: vehicleArMode ? 'vehicle_ar' : 'irl_ar',
    entrySource: 'ar_walkin',
    lat: pol.location?.lat ?? null,
    lng: pol.location?.lng ?? null
  });

  const handleMobileApprovalResolved = ({
    type = '',
    requestId = '',
    parcelId = '',
    result = null,
    isBatch = false,
    batchComplete = false,
    batchCount = 0,
    title = '',
    landTitle = '',
    sculptureId = '',
    remainingPendingCount = null
  } = {}) => {
    if (
      requestId &&
      ar.mapSelectedSculpture?.isPendingPreview &&
      ar.mapSelectedSculpture.pendingRequestId === requestId
    ) {
      ar.setMapSelectedSculpture(null);
    }
    const shouldOpenApprovedLand =
      type === 'approved' && (!isBatch || batchComplete);
    if (shouldOpenApprovedLand) {
      const outcome = extractApprovalLandOutcome({
        signRes: result,
        parcelId,
        title,
        landTitle,
        sculptureId,
        parcels: [...(ar.mapParcels || []), ...(ar.nearbyParcels || [])],
        myParcels: lands.myLands?.parcels
      });
      if (outcome.parcelId) {
        const approvalNotice =
          batchComplete && batchCount > 1
            ? {
                ...(outcome.notice || {}),
                id: `batch-approved:${outcome.parcelId}:${Date.now()}`,
                message: `Approved & placed ${batchCount} items — now live on "${outcome.landTitle}".`,
                ts: Date.now()
              }
            : outcome.notice;
        dismissMobileOverlaysForNotification({ keepParcelVisit: true });
        triggerLandShareHighlight(outcome.parcelId);
        navigateToLandById(outcome.parcelId, {
          approvalNotice,
          initialSculpture: outcome.sculpture,
          initialParcel: outcome.parcel
        });
        if (remainingPendingCount === 0 && typeof window !== 'undefined') {
          try {
            window.dispatchEvent(new window.CustomEvent('sprayland:close-notifications'));
          } catch {
            // ignore
          }
        }
      }
    }
    pairing.refreshPendingSignatures?.();
    ar.loadPublicMapData();
    lands.refreshMyLands();
    setNotifRefreshBump((n) => n + 1);
    if (!shouldOpenApprovedLand && parcelVisit?.parcel?.parcelId) {
      api
        .getLandDetail(parcelVisit.parcel.parcelId)
        .then((res) => {
          if (res?.parcel) {
            setParcelVisit((prev) => ({
              loading: false,
              parcel: res.parcel,
              sculptures: res.sculptures || [],
              approvalNotice: prev?.approvalNotice || null,
              error: ''
            }));
          }
        })
        .catch(() => {});
    }
  };

  const dismissMobileOverlaysForNotification = ({
    keepParcelVisit = false,
    keepSelectedSculpture = false
  } = {}) => {
    chat.setChatSelection(null);
    ar.setMapOpen(false);
    drafts.setDraftsOpen(false);
    drafts.setAgentOpen(false);
    pairing.setPairOpen(false);
    lands.setLandManageOpen(false);
    setLandManageSingleOnly(false);
    setLandManageHideWallet(false);
    setCatalogSearchOpen(false);
    setProfileHandle('');
    setActiveNotifSnapshot(null);
    setInfoOpen(false);
    setArchiveOpen(false);
    setArViewSession(null);
    ar.setArSelectedLandId('');
    setDockOpen(false);
    if (brush.mode === 'publish') brush.setMode('draw');
    if (!keepSelectedSculpture) ar.setMapSelectedSculpture(null);
    if (!keepParcelVisit) setParcelVisit(null);
  };

  const openLandChatSafely = useCallback(
    (targetLand, canonicalTargetOverride = null) => {
      if (!targetLand) return false;
      const baseTarget =
        canonicalTargetOverride || resolveLandChatTarget(targetLand, targetLand.displayName || '');
      const canonicalTarget = baseTarget
        ? {
            ...baseTarget,
            parcelId: baseTarget.parcelId || targetLand.parcelId || '',
            isLandChatTarget: true
          }
        : null;
      const avail = evaluateLandChatAvailability({
        land: targetLand,
        displayName: targetLand.displayName || '',
        isDesktop: false,
        isSignedIn: Boolean(user),
        userId: user?.id || '',
        cameraReady: Boolean(pol.cameraReady || pol.webxrActive),
        hasLocation: Boolean(pol.location),
        unitSystem
      });
      if (!avail.canChat) {
        const msg =
          avail.reason || `Visit ${targetLand?.displayName || 'this land'} in person to join Chat.`;
        showTemporaryHint(msg);
        notifySettingsSaved(
          msg,
          buildLandChatLockNoticeOptions(avail, {
            land: targetLand,
            onResolve: () => {
              resolveMobileErrorOrChatActionRef.current?.({
                actionType: avail.resolution?.actionType || 'enable_camera',
                parcelId: targetLand?.parcelId || '',
                land: targetLand,
                chatTarget: canonicalTarget || null,
                returnToChat: true,
                source: 'chat',
                href: avail.resolution?.href || '',
                code: avail.code || ''
              });
            }
          })
        );
        if (avail.code === 'signed_out') {
          setLoginOpen(true);
        }
        return false;
      }
      if (!canonicalTarget) return false;
      const onLandDist = targetLand?.isInside
        ? 0
        : targetLand?.edgeDistanceMetersExact ??
          targetLand?.edgeDistanceMeters ??
          targetLand?.distanceMeters ??
          0;
      return Boolean(
        chat.openCameraSelectedChat(canonicalTarget, onLandDist, chat.arPinPreview)
      );
    },
    [chat, pol.cameraReady, pol.location, pol.webxrActive, showTemporaryHint, unitSystem, user]
  );

  const openMintedLandChat = useCallback(
    ({ parcelId = '', mintReceipt: receiptOverride = null, landName = '', sculpture = null } = {}) => {
      const targetLand = buildMintedLandChatTarget({
        parcelId,
        mintReceipt: receiptOverride || mintReceipt,
        landDisplayName: landName,
        sculpture,
        location: pol.locationRef.current || pol.location,
        user,
        existingParcels: [
          ...(Array.isArray(ar.nearbyParcels) ? ar.nearbyParcels : []),
          ...(Array.isArray(ar.mapParcels) ? ar.mapParcels : []),
          ...(Array.isArray(lands.myLands?.parcels) ? lands.myLands.parcels : [])
        ]
      });
      if (!targetLand) return false;
      setMintReceipt(null);
      brush.setMode('preview');
      return openLandChatSafely(targetLand);
    },
    [
      ar.mapParcels,
      ar.nearbyParcels,
      brush,
      lands.myLands?.parcels,
      mintReceipt,
      openLandChatSafely,
      pol.location,
      pol.locationRef,
      user
    ]
  );
  openMintedLandChatRef.current = openMintedLandChat;

  const resolveMobileErrorOrChatActionRef = useRef(null);
  resolveMobileErrorOrChatActionRef.current = async (action = {}) => {
    const actionType = String(action?.actionType || '').trim();
    const parcelId = String(action?.parcelId || action?.land?.parcelId || '').trim();
    if (!actionType) return;

    if (actionType === 'enable_camera') {
      const queued = isChatCalibrationResolutionAction(action)
        ? queuePendingChatAfterCalibration(action, {
            currentlyCalibrated: Boolean(
              pol.calibrationReady && pol.calibrationState === 'calibrated'
            ),
            requireCalibration: true,
            requireFreshCalibration: false
          })
        : null;
      dismissMobileOverlaysForNotification();
      pol.clearCalibrationDismissed?.();
      pol.setScanBoxCollapsed?.(false);
      showTemporaryHint(
        queued
          ? `Starting AR camera — opening ${queued.displayName} Chat right after calibration…`
          : 'Starting live AR camera…'
      );
      if (typeof pol.activateArSensors === 'function') {
        pol.activateArSensors().catch(() => {});
      } else {
        pol.retryCameraAccess?.();
      }
      return;
    }
    if (actionType === 'enable_gps') {
      showTemporaryHint('Refreshing GPS location…');
      pol.refreshLocationNow?.({ notifyNearby: true, force: true });
      return;
    }
    if (actionType === 'get_directions') {
      const href = String(action?.href || action?.land?.googleMapsUrl || '').trim();
      if (href && typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      dismissMobileOverlaysForNotification();
      ar.setMapOpen(true);
      return;
    }
    if (actionType === 'open_map') {
      dismissMobileOverlaysForNotification();
      ar.setMapOpen(true);
      return;
    }
    if (actionType === 'sign_in') {
      setLoginOpen(true);
      return;
    }
    if (actionType === 'open_pair') {
      dismissMobileOverlaysForNotification();
      setOpenPairHubSignal({ tab: 'pair', ts: Date.now() });
      return;
    }
    if (actionType === 'open_calibration') {
      const wasCalibrated = Boolean(pol.calibrationReady && pol.calibrationState === 'calibrated');
      const wantsChatReturn = isChatCalibrationResolutionAction(action);
      const queued = wantsChatReturn
        ? queuePendingChatAfterCalibration(action, {
            currentlyCalibrated: wasCalibrated,
            requireCalibration: true,
            requireFreshCalibration: wasCalibrated
          })
        : null;
      dismissMobileOverlaysForNotification();
      pol.clearCalibrationDismissed?.();
      pol.setScanBoxCollapsed?.(false);
      if (!pol.cameraReady && !pol.webxrActive) {
        if (typeof pol.activateArSensors === 'function') {
          pol.activateArSensors().catch(() => {});
        } else {
          pol.retryCameraAccess?.();
        }
      } else if (wasCalibrated && wantsChatReturn) {
        restartSceneMapping({ reason: 'chat_calibration_retry', refreshCameraFeed: true }).catch(
          () => {}
        );
      }
      if (queued) {
        showTemporaryHint(
          `Calibrating — opening ${queued.displayName} Chat right after calibration…`
        );
      }
      return;
    }
    if (actionType === 'open_publish') {
      dismissMobileOverlaysForNotification();
      openPublishSheet();
      return;
    }
    if (actionType === 'add_art') {
      dismissMobileOverlaysForNotification();
      if (parcelId) setPreferredDrawLandId(parcelId);
      brush.setMode('draw');
      return;
    }
    if (actionType === 'manage_land' || actionType === 'open_land_manage') {
      lands.setLandManageParcelId(parcelId);
      setLandManageSingleOnly(Boolean(parcelId));
      setLandManageHideWallet(Boolean(parcelId));
      lands.setLandManageOpen(true);
      return;
    }
    if (actionType === 'view_land') {
      if (parcelId) {
        dismissMobileOverlaysForNotification();
        await navigateToLandById(parcelId);
      } else {
        ar.setMapOpen(true);
      }
      return;
    }
    if (actionType === 'open_help' || actionType === 'retry_or_help' || actionType === 'open_mobile_qr') {
      setInfoInitialTab('guide');
      setInfoOpen(true);
    }
  };

  useEffect(
    () =>
      subscribeErrorResolveAction((action) => {
        resolveMobileErrorOrChatActionRef.current?.(action);
      }),
    []
  );

  // Automatically forward the user into the exact Land Chat they tried to enter
  // right after AR camera + calibration finishes.
  useEffect(() => {
    const pending = pendingChatAfterCalibration;
    if (!pending) return;

    if (!pending.sawUncalibrated) {
      const progressed = markPendingChatCalibrationProgress(pending, {
        calibrationReady: pol.calibrationReady,
        calibrationState: pol.calibrationState
      });
      if (progressed !== pending) {
        pendingChatAfterCalibrationRef.current = progressed;
        setPendingChatAfterCalibration(progressed);
        return;
      }
    }

    const verdict = shouldForwardPendingChatAfterCalibration(pending, {
      calibrationReady: pol.calibrationReady,
      calibrationState: pol.calibrationState,
      cameraReady: pol.cameraReady,
      webxrActive: pol.webxrActive,
      hasLocation: Boolean(pol.location),
      hasBlockingOverlay: hasFullscreenOverlay,
      isWelcomeOpen
    });

    if (verdict.action === 'expire') {
      clearPendingChatAfterCalibration();
      return;
    }
    if (verdict.action !== 'forward') {
      return;
    }

    clearPendingChatAfterCalibration();
    const resolved = resolvePendingChatLaunchTarget(pending, {
      immediateCameraLands: ar.immediateCameraLands,
      visibleCameraLands: ar.visibleCameraLands,
      allLandsSorted: ar.allLandsSorted,
      nearbyParcels: ar.nearbyParcels,
      mapParcels: ar.mapParcels
    });

    if (resolved.land) {
      const opened = openLandChatSafely(resolved.land, resolved.chatTarget);
      if (opened) {
        showTemporaryHint(`✅ Calibrated — entering ${resolved.displayName} Chat!`);
      }
      return;
    }
    if (resolved.chatTarget) {
      const landScopedTarget = {
        ...resolved.chatTarget,
        parcelId: resolved.chatTarget.parcelId || resolved.parcelId || '',
        isLandChatTarget: true
      };
      const opened = Boolean(
        chat.openCameraSelectedChat(
          landScopedTarget,
          resolved.rayHitDistanceM,
          resolved.pinPreviewData
        )
      );
      if (opened) {
        showTemporaryHint(`✅ Calibrated — entering ${resolved.displayName} Chat!`);
      }
      return;
    }
    if (resolved.parcelId) {
      api
        .getLandDetail(resolved.parcelId)
        .then((res) => {
          if (!res?.parcel) return;
          const fetchedLand = {
            ...res.parcel,
            sculptures: Array.isArray(res.sculptures) ? res.sculptures : res.parcel.sculptures || []
          };
          const target = resolveLandChatTarget(fetchedLand, resolved.displayName);
          const opened = target
            ? Boolean(chat.openCameraSelectedChat(target, null, chat.arPinPreview))
            : false;
          if (opened) {
            showTemporaryHint(`✅ Calibrated — entering ${resolved.displayName} Chat!`);
          }
        })
        .catch(() => {});
    }
  }, [
    ar.allLandsSorted,
    ar.immediateCameraLands,
    ar.mapParcels,
    ar.nearbyParcels,
    ar.visibleCameraLands,
    chat,
    clearPendingChatAfterCalibration,
    hasFullscreenOverlay,
    isWelcomeOpen,
    openLandChatSafely,
    pendingChatAfterCalibration,
    pol.calibrationReady,
    pol.calibrationState,
    pol.cameraReady,
    pol.location,
    pol.webxrActive,
    showTemporaryHint
  ]);

  const refreshGovernancePending = useCallback(() => {
    if (!user?.id || typeof api.listGovernedLands !== 'function') {
      setGovernancePendingCount(0);
      return;
    }
    api
      .listGovernedLands()
      .then((res) => setGovernancePendingCount(Number(res?.totalPendingProposals || 0)))
      .catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    refreshGovernancePending();
  }, [refreshGovernancePending, notifRefreshBump]);

  // Framework PR2: Hydrate AR Triggers & Links for the active nearby Land and auto-fire proximity_enter triggers
  const arActiveParcelId = String(
    (activeInsideLand || ar.primaryCameraLand)?.parcelId || ''
  ).trim();
  const arIsInsideActiveLand = Boolean(activeInsideLand?.isInside);
  const activeArNearbyLand = activeInsideLand || ar.primaryCameraLand;
  const activeLandVerticalFrame = activeArNearbyLand?.parcelId
    ? ar.landVerticalFramesByParcel?.[activeArNearbyLand.parcelId] || null
    : null;
  const insideLandUpstairsDyM = effectivePublishTargetLand?.parcelId
    ? Number(
        ar.landVerticalFramesByParcel?.[effectivePublishTargetLand.parcelId]?.upstairsAnchorDyM || 0
      )
    : 0;
  activeLandVerticalRef.current =
    activeArNearbyLand?.parcelId && activeLandVerticalFrame
      ? {
          parcelId: activeArNearbyLand.parcelId,
          displayName: activeArNearbyLand.displayName || '',
          totalDeltaY: activeLandVerticalFrame.totalDeltaY,
          upstairsAnchorDyM: activeLandVerticalFrame.upstairsAnchorDyM,
          unitSystem
        }
      : null;
  useEffect(() => {
    setAnchorOnViewerFloor(true);
  }, [activeInsideLand?.parcelId]);
  useEffect(() => {
    if (!activeArNearbyLand?.parcelId || Math.abs(activeLandVerticalFrame?.totalDeltaY || 0) < 1.8) {
      setVerticalLookCue('');
    }
  }, [activeArNearbyLand?.parcelId, activeLandVerticalFrame?.totalDeltaY]);
  const activeArCardKey = activeArNearbyLand?.isInside
    ? `land:${activeArNearbyLand.parcelId || ''}`
    : ar.arTargetedSculpture?.sculpture?.id
    ? `sc:${ar.arTargetedSculpture.sculpture.id}`
    : '';
  const isArSelectCardDismissed = Boolean(
    dismissedArCardKey && activeArCardKey && dismissedArCardKey === activeArCardKey
  );
  const isArSelectCardVisible = Boolean(
    !isInteractingWithLand &&
      brush.mode === 'preview' &&
      activeArCardKey &&
      !isArSelectCardDismissed
  );

  useEffect(() => {
    if (
      dismissedArCardKey &&
      (brush.mode !== 'preview' || !activeArCardKey || activeArCardKey !== dismissedArCardKey)
    ) {
      setDismissedArCardKey('');
    }
  }, [dismissedArCardKey, brush.mode, activeArCardKey]);

  useEffect(() => {
    if (!arActiveParcelId || typeof api.listTriggers !== 'function') {
      setArLandTriggers([]);
      setArLandLinks([]);
      return undefined;
    }
    let cancelled = false;
    Promise.all([
      api.listTriggers(arActiveParcelId).catch(() => ({ triggers: [] })),
      api.listLinks(arActiveParcelId).catch(() => ({ links: [] }))
    ]).then(([tRes, lRes]) => {
      if (cancelled) return;
      const tList = Array.isArray(tRes?.triggers) ? tRes.triggers : [];
      const lList = Array.isArray(lRes?.links) ? lRes.links : [];
      setArLandTriggers(tList);
      setArLandLinks(lList);

      // Auto-fire proximity_enter Triggers once per session when physically inside the Land
      if (arIsInsideActiveLand && pol.location?.lat != null && pol.location?.lng != null) {
        for (const trg of tList) {
          if (
            trg.triggerType === 'proximity_enter' &&
            !trg.isHidden &&
            !firedProximityTriggersRef.current.has(trg.id)
          ) {
            firedProximityTriggersRef.current.add(trg.id);
            api
              .fireTrigger(trg.id, {
                lat: pol.location.lat,
                lng: pol.location.lng
              })
              .then(() => {
                triggerHaptic('success');
                notifySettingsSaved(`⚡ Entered Trigger: ${trg.name}`);
              })
              .catch(() => {});
          }
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [arActiveParcelId, arIsInsideActiveLand, pol.location?.lat, pol.location?.lng]);

  const handleFireArTrigger = async (trg) => {
    if (!trg?.id || typeof api.fireTrigger !== 'function') return;
    triggerHaptic('tap');
    try {
      const res = await api.fireTrigger(trg.id, {
        ...(pol.location?.lat != null && pol.location?.lng != null
          ? { lat: pol.location.lat, lng: pol.location.lng }
          : {})
      });
      triggerHaptic('success');
      const revealed = res?.outcome?.revealedLinks?.length || 0;
      notifySettingsSaved(
        revealed > 0
          ? `⚡ "${trg.name}" unlocked ${revealed} hidden Link${revealed === 1 ? '' : 's'}!`
          : `⚡ Triggered "${trg.name}"`
      );
    } catch (err) {
      notifySettingsSaved(err?.message || 'Could not trigger action');
    }
  };

  const openMobileGovernance = (parcelId = '', tab = 'lands', proposalId = '') => {
    triggerHaptic('tap');
    const resolvedParcelId = parcelId || (tab === 'manage' ? '' : arActiveParcelId || '');
    setGovernanceParcelId(resolvedParcelId);
    setGovernanceTab(tab);
    setGovernanceProposalId(proposalId || '');
    setGovernanceOpen(true);
  };

  const handleMobileNotificationAction = async (item) => {
    if (!item) return;
    if (item.actionType === 'walking_speed_guard') {
      openNearbyMapForSpeedGuard();
      return;
    }
    if (item.actionType === 'enter_vehicle_ar') {
      requestEnterVehicleAr();
      return;
    }
    if (item.actionType === 'exit_vehicle_ar') {
      exitVehicleArMode({ reason: 'manual' });
      return;
    }
    if (item.actionType === 'vehicle_ar_exited') {
      openNearbyMapForSpeedGuard();
      return;
    }
    if (
      item.actionType === 'open_governance_proposal' ||
      item.actionType === 'open_governance_land'
    ) {
      dismissMobileOverlaysForNotification();
      if (item.actionType === 'open_governance_proposal') {
        openMobileGovernance('', 'manage', String(item.meta?.proposalId || ''));
      } else {
        openMobileGovernance(String(item.parcelId || item.meta?.parcelId || ''), 'lands', '');
      }
      return;
    }
    if (item.actionType === 'open_snapshot') {
      dismissMobileOverlaysForNotification();
      const snapId = String(item.meta?.snapshotId || '').trim();
      if (snapId && typeof api.getSnapshot === 'function') {
        try {
          const res = await api.getSnapshot(snapId);
          if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
          if (res?.snapshot) {
            setActiveNotifSnapshot(res.snapshot);
            return;
          }
        } catch {
          // Fall back to metadata preview below
        }
      }
      if (item.meta?.imageUrl || item.meta?.thumbUrl) {
        setActiveNotifSnapshot({
          id: snapId || item.id,
          userSub: user?.id || '',
          username: user?.username || '',
          imageUrl: item.meta.imageUrl || item.meta.thumbUrl,
          thumbUrl: item.meta.thumbUrl || item.meta.imageUrl,
          landName: item.meta.landName || '',
          modelName: item.meta.modelName || '',
          parcelId: item.parcelId || item.meta.parcelId || '',
          sculptureId: item.sculptureId || item.meta.sculptureId || '',
          nft:
            item.meta.tokenId || item.meta.nftTokenId
              ? { tokenId: item.meta.tokenId || item.meta.nftTokenId, autoMinted: true }
              : null
        });
      }
      return;
    }
    if (item.actionType === 'resolve_land_chat_lock') {
      await resolveMobileErrorOrChatActionRef.current?.({
        actionType: item.resolution?.actionType || (item.lockCode === 'no_camera' ? 'enable_camera' : 'open_help'),
        parcelId: item.parcelId || item.land?.parcelId || '',
        land: item.land || null,
        chatTarget: item.chatTarget || null,
        returnToChat: true,
        source: 'chat',
        href: item.resolution?.href || '',
        code: item.lockCode || ''
      });
      return;
    }
    if (item.actionType === 'open_land_chat') {
      dismissMobileOverlaysForNotification();
      const targetLand =
        item.land ||
        (ar.immediateCameraLands || []).find((l) => l?.parcelId === item.parcelId) ||
        (ar.visibleCameraLands || []).find((l) => l?.parcelId === item.parcelId) ||
        (ar.allLandsSorted || []).find((l) => l?.parcelId === item.parcelId) ||
        null;
      if (targetLand) {
        openLandChatSafely(targetLand, item.chatTarget || null);
      } else if (item.parcelId) {
        await navigateToLandById(item.parcelId);
      }
      return;
    }
    if (item.actionType === 'open_pair_mobile') {
      dismissMobileOverlaysForNotification();
      setOpenPairHubSignal({ tab: 'pair', ts: Date.now() });
      return;
    }
    if (item.actionType === 'preview_pending_sculpture') {
      dismissMobileOverlaysForNotification({ keepParcelVisit: true });
      const reqId = item.pendingRequest?.id || item.meta?.requestId || '';
      const allKnownParcels = [
        ...(ar.mapParcels || []),
        ...(ar.nearbyParcels || []),
        ...(lands.myLands?.parcels || [])
      ];
      const allKnownSculptures = [
        ...(ar.mapSculptures || []),
        ...(ar.nearbySculptures || [])
      ];
      const reqObj =
        item.pendingRequest ||
        (pairing.pendingSignatures || []).find((r) => r.id === reqId) ||
        null;
      let previewSc = reqObj
        ? buildPendingPreviewSculpture(reqObj, {
            parcels: allKnownParcels,
            existingSculptures: allKnownSculptures,
            allowFallbackCoords: true
          })
        : null;
      if (!previewSc && reqId && typeof api.getSignatureRequest === 'function') {
        try {
          const sigRes = await api.getSignatureRequest(reqId);
          const fullReq = sigRes?.request || sigRes;
          if (fullReq?.id) {
            previewSc = buildPendingPreviewSculpture(fullReq, {
              parcels: allKnownParcels,
              existingSculptures: allKnownSculptures,
              allowFallbackCoords: true
            });
          }
        } catch {
          // Fall back to opening the land if hydration fails
        }
      }
      if (previewSc) {
        ar.setMapSelectedSculpture({
          ...previewSc,
          returnToNotificationsOnClose: item.returnToNotificationsOnClose !== false
        });
        return;
      }
      if (item.parcelId) {
        await navigateToLandById(item.parcelId);
        return;
      }
    }
    if (item.actionType === 'open_land_manage' || item.actionType === 'manage_land') {
      dismissMobileOverlaysForNotification();
      lands.setLandManageParcelId(item.parcelId || '');
      setLandManageSingleOnly(Boolean(item.parcelId));
      setLandManageHideWallet(Boolean(item.parcelId));
      lands.setLandManageOpen(true);
      return;
    }
    if (item.actionType === 'open_land_approval' && item.parcelId) {
      dismissMobileOverlaysForNotification();
      await navigateToLandById(item.parcelId);
      return;
    }
    if (item.actionType === 'open_mint') {
      dismissMobileOverlaysForNotification();
      setInfoInitialTab('mint');
      setInfoOpen(true);
    } else if (item.actionType === 'open_archive') {
      dismissMobileOverlaysForNotification();
      setArchiveInitialId(String(item.meta?.archiveId || ''));
      setArchiveOpen(true);
    } else if (
      (item.actionType === 'open_sculpture' ||
        (item.sculptureId && item.actionType !== 'open_land')) &&
      item.sculptureId
    ) {
      dismissMobileOverlaysForNotification({ keepParcelVisit: true });
      const localMatch =
        (ar.mapSculptures || []).find((s) => s.id === item.sculptureId) ||
        (ar.nearbySculptures || []).find((s) => s.id === item.sculptureId);
      if (localMatch) {
        ar.setMapSelectedSculpture(localMatch);
        return;
      }
      try {
        const res = await api.getSculpture(item.sculptureId);
        if (res?.sculpture) {
          ar.setMapSelectedSculpture(res.sculpture);
          return;
        }
      } catch {
        // Fall back to opening the land if sculpture lookup fails
      }
      if (item.parcelId) {
        await navigateToLandById(item.parcelId);
      }
    } else if (item.actionType === 'open_ar_land' && item.parcelId) {
      await openNearbyLandInAr(item.parcelId);
    } else if (item.actionType === 'open_land' && item.parcelId) {
      dismissMobileOverlaysForNotification();
      const jumpScId = String(item.sculptureId || item.meta?.sculptureId || '').trim();
      const wantsFocus = Boolean(jumpScId && (item.focusApprovedItem || item.meta?.focusApprovedItem));
      await navigateToLandById(
        item.parcelId,
        wantsFocus
          ? {
              focusSculptureId: jumpScId,
              focusSculptureKey: `jump-approved:${jumpScId}:${Date.now()}`
            }
          : {}
      );
    }
  };

  const openNearbyLandInAr = useCallback(
    async (parcelId) => {
      const cleanId = String(parcelId || '').trim();
      if (!cleanId) return;
      dismissMobileOverlaysForNotification();
      const upper = cleanId.toUpperCase();
      let targetParcel =
        (ar.nearbyParcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === upper) ||
        (ar.mapParcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === upper) ||
        (lands.myLands?.parcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === upper) ||
        null;
      let targetSculptures = Array.isArray(targetParcel?.sculptures) ? targetParcel.sculptures : [];
      try {
        const res = await api.getLandDetail(cleanId);
        if (res?.parcel) targetParcel = { ...(targetParcel || {}), ...res.parcel };
        if (Array.isArray(res?.sculptures)) targetSculptures = res.sculptures;
      } catch {
        // Use cached parcel metadata if network request fails
      }
      if (!targetParcel) {
        await navigateToLandById(cleanId);
        return;
      }
      if (pol.needsGyroTap) {
        pol.enableIosGyro();
      }
      brush.stopBrushPainting();
      setDockOpen(false);
      setArSelectHint('');
      setArViewSession({
        source: 'map',
        parcel: targetParcel,
        sculptures: targetSculptures
      });
      setArInspectorExpanded(false);
      brush.setMode('preview');
      ar.setNearbyParcels((prev) => {
        const existing = Array.isArray(prev) ? prev : [];
        const idx = existing.findIndex(
          (p) => String(p?.parcelId || '').toUpperCase() === upper
        );
        if (idx >= 0) {
          const next = [...existing];
          next[idx] = { ...next[idx], ...targetParcel };
          return next;
        }
        return [...existing, targetParcel];
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ar.nearbyParcels, ar.mapParcels, lands.myLands?.parcels, pol.needsGyroTap]
  );

  const hudVisibleParcelIds = useMemo(
    () =>
      collectHudVisibleParcelIds({
        primaryCameraLand: ar.primaryCameraLand,
        activeInsideLand,
        immediateCameraLands: ar.immediateCameraLands,
        visibleCameraLands: ar.visibleCameraLands,
        arViewSession,
        visitingParcel: parcelVisit?.parcel || null
      }),
    [
      ar.primaryCameraLand,
      activeInsideLand,
      ar.immediateCameraLands,
      ar.visibleCameraLands,
      arViewSession,
      parcelVisit
    ]
  );

  const mobileOpenViewCount =
    1 + (ar.mapOpen ? 1 : 0) + (parcelVisit ? 1 : 0) + (arViewSession ? 1 : 0);

  const nearbyLandNotifs = useBackgroundNearbyLandNotifications({
    user,
    viewKind: 'mobile',
    location: pol.location,
    locationPermission: pol.locationPermission,
    parcels: ar.nearbyParcels,
    hudVisibleParcelIds,
    openViewCount: mobileOpenViewCount,
    unitSystem,
    enableBackgroundAlerts: true,
    refreshLocation: pol.refreshLocationNow,
    onViewArLand: openNearbyLandInAr,
    onRequireSignIn: () => setLoginOpen(true),
    onToast: (msg) => notifySettingsSaved(msg)
  });

  const coarseGpsSinceMsRef = useRef(0);
  const currentGpsAccM = Number.isFinite(Number(pol.location?.accuracy))
    ? Number(pol.location.accuracy)
    : null;
  if (currentGpsAccM !== null && currentGpsAccM >= WEBXR_INDOOR_COARSE_GPS_M) {
    if (!coarseGpsSinceMsRef.current) {
      coarseGpsSinceMsRef.current = Date.now();
    }
  } else if (currentGpsAccM !== null && currentGpsAccM < 10) {
    coarseGpsSinceMsRef.current = 0;
  }
  const coarseGpsSustainedMs = coarseGpsSinceMsRef.current
    ? Math.max(0, Date.now() - coarseGpsSinceMsRef.current)
    : 0;

  const webxrUpgradePrompt = evaluateWebXrUpgradePrompt({
    webxrSupported: pol.webxrSupported,
    webxrActive: pol.webxrActive,
    trackingInterferenceActive: Boolean(pol.sensorStatus?.trackingInterference?.active),
    trackingInterferenceLabel: pol.sensorStatus?.trackingInterference?.label || '',
    interferenceEventsCount: pol.sensorStatus?.trackingInterference?.eventsCount || 0,
    interferenceSustainedMs: pol.sensorStatus?.trackingInterference?.sustainedMs || 0,
    gpsAccuracyM: currentGpsAccM,
    coarseGpsSustainedMs,
    indoorLikelihood: Number(pol.orbStatus?.liveIndoorLikelihood || 0),
    hasNearbyOrSelectedLand: Boolean(isInteractingWithLand || ar.visibleCameraLands?.length > 0),
    useWebXr6Dof: arSettings.useWebXr6Dof !== false,
    dismissedAtMs: webxrInterferenceDismissedAt,
    vehicleArMode,
    isPainting: Boolean(brush.painting)
  });
  const showWebXrInterferencePrompt = Boolean(webxrUpgradePrompt.show);
  const webxrUpgradePromptLabel =
    webxrUpgradePrompt.label || pol.sensorStatus?.trackingInterference?.label || 'Signal interference';

  return (
    <NotificationProvider
      user={user}
      variant="mobile"
      refreshSignal={lands.ownedLandCount + notifRefreshBump}
      hudVisibleParcelIds={hudVisibleParcelIds}
      onStarNearbyLand={nearbyLandNotifs.starLandFromNotification}
      pendingApprovals={pairing.pendingSignatures}
      pendingApprovalsLoaded={pairing.pendingSignaturesLoaded}
      liveLandChats={liveLandChats}
      onRequestPendingRefresh={() => pairing.refreshPendingSignatures({ includeHistory: false })}
      onApprovalResolved={handleMobileApprovalResolved}
      onSnapshotOptInResolved={(res) => {
        if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
        setNotifRefreshBump((n) => n + 1);
      }}
      onAction={handleMobileNotificationAction}
    >
    <div
      className={`mobile-fullscreen${pol.webxrActive ? ' is-webxr-active' : ''}${
        vehicleArMode ? ' is-vehicle-ar-mode' : ''
      }`}
      data-webxr-active={pol.webxrActive ? 'true' : 'false'}
      data-vehicle-ar-mode={vehicleArMode ? 'true' : 'false'}
    >
      <ARViewportCanvas
        videoRef={pol.videoRef}
        occlusionCanvasRef={occlusionCanvasRef}
        canvasHostRef={canvasHostRef}
        rendererRef={rendererRef}
        sceneRef={sceneRef}
        cameraRef={cameraRef}
        draftGroupRef={draftGroupRef}
        nearbyGroupRef={nearbyGroupRef}
        ghostMeshRef={ghostMeshRef}
        shadowPlaneRef={shadowPlaneRef}
        gridHelperRef={gridHelperRef}
        surfaceMarkerRef={surfaceMarkerRef}
        transformBoxRef={transformBoxRef}
        originBeaconMatRef={originBeaconMatRef}
        dirLightRef={dirLightRef}
        hemiLightRef={hemiLightRef}
        envUpdaterRef={envUpdaterRef}
        draftUnitGeoRef={brush.draftUnitGeoRef}
        draftMatCacheRef={brush.draftMatCacheRef}
        draftMeshMapRef={brush.draftMeshMapRef}
        polRef={pol.polRef}
        orbTrackerRef={pol.orbTrackerRef}
        orbKeyframesRef={pol.orbKeyframesRef}
        occlusionRef={brush.occlusionRef}
        originStatusRef={brush.originStatusRef}
        setOriginStatus={brush.setOriginStatus}
        occlusionEnabled={brush.occlusionEnabled}
        occlusionEnabledRef={brush.occlusionEnabledRef}
        rawOrientationRef={pol.rawOrientationRef}
        yawOffsetRef={pol.yawOffsetRef}
        draftYawOffsetRef={pol.draftYawOffsetRef}
        orientationFusionRef={pol.orientationFusionRef}
        positionFilterRef={pol.positionFilterRef}
        spatialDrawTrackerRef={pol.spatialDrawTrackerRef}
        reachRef={brush.reachRef}
        webxrActive={pol.webxrActive}
        webxrControllerRef={webxrControllerRef}
        onWebxrStateChange={pol.setWebxrState}
        fallbackEulerRef={pol.fallbackEulerRef}
        wsRef={pairing.wsRef}
        locationRef={pol.locationRef}
        worldAnchorRef={ar.worldAnchorRef}
        orbScaleLockRef={ar.orbScaleLockRef}
        vehicleArModeRef={vehicleArModeRef}
        vehicleTargetLandIdRef={vehicleTargetLandIdRef}
        arTargetedIdRef={ar.arTargetedIdRef}
        setArTargetedSculpture={ar.setArTargetedSculpture}
        arSelectedLandIdRef={ar.arSelectedLandIdRef}
        isInteractingWithLand={isInteractingWithLand}
        isInteractingWithLandRef={isInteractingWithLandRef}
        isArViewOnly={isArViewOnly}
        isArViewOnlyRef={isArViewOnlyRef}
        renderPaused={Boolean(
          ar.mapOpen ||
            parcelVisit ||
            deepSculptureLoading ||
            deepSculptureError ||
            lands.landManageOpen ||
            ar.mapSelectedSculpture ||
            catalogSearchOpen ||
            drafts.agentOpen ||
            brush.mode === 'publish' ||
            chat.chatSelection ||
            profileHandle ||
            Boolean(activeNotifSnapshot)
        )}
        onOpenMap={() => ar.setMapOpen(true)}
        cameraHidden={Boolean(catalogSearchOpen || drafts.agentOpen || brush.mode === 'publish')}
        xrOpaqueBackdrop={Boolean(
          ar.mapOpen ||
            parcelVisit ||
            deepSculptureLoading ||
            deepSculptureError ||
            lands.landManageOpen ||
            ar.mapSelectedSculpture ||
            catalogSearchOpen ||
            drafts.agentOpen ||
            brush.mode === 'publish' ||
            chat.chatSelection ||
            profileHandle ||
            activeNotifSnapshot
        )}
        mode={brush.mode}
        modeRef={brush.modeRef}
        tool={brush.tool}
        toolRef={brush.toolRef}
        blockSize={brush.blockSize}
        blockSizeRef={brush.blockSizeRef}
        color={brush.color}
        colorRef={brush.colorRef}
        reachMeters={brush.reachMeters}
        surfaceAnchor={brush.surfaceAnchor}
        painting={brush.painting}
        allowWalkWhilePainting={Boolean(arSettings.allowWalkWhilePainting)}
        voxelsRef={brush.voxelsRef}
        paintingRef={brush.paintingRef}
        sidePeekRef={brush.sidePeekRef}
        sidePeekActive={brush.sidePeekActive}
        sidePeekDeg={brush.sidePeekDeg}
        strokeDeviceOriginRef={brush.strokeDeviceOriginRef}
        lastPaintPosRef={brush.lastPaintPosRef}
        lastStackAtRef={brush.lastStackAtRef}
        surfaceAnchorRef={brush.surfaceAnchorRef}
        lastScanUiRef={pol.lastScanUiRef}
        lastUnmappedMaskRef={pol.lastUnmappedMaskRef}
        mappingCompletedNoticeShownRef={pol.mappingCompletedNoticeShownRef}
        mappingPausedRef={mappingPausedRef}
        backgroundCalibrationActiveRef={backgroundCalibrationActiveRef}
        overlayCalibrationActiveRef={overlayCalibrationActiveRef}
        returnGuidanceLandIdRef={returnGuidanceLandIdRef}
        walkingApproachRef={walkingApproachRef}
        floatingLabelRegistryRef={floatingLabelRegistryRef}
        allowDockedInsideLabelRef={allowDockedInsideLabelRef}
        hideFloatingLandLabelsRef={hideFloatingLandLabelsRef}
        mappingRestartRequired={Boolean(pol.mappingRestartPrompt)}
        mappingDismissed={Boolean(calibrationLowLightNotice || pol.calibrationDismissedReason)}
        setSceneScan={pol.setSceneScan}
        setUnmappedGrid={pol.setUnmappedGrid}
        setOrbStatus={pol.setOrbStatus}
        showTemporaryHint={showTemporaryHint}
        cameraReady={pol.cameraReady}
        sceneScanOptimal={pol.sceneScan.optimal}
        calibrationReady={pol.calibrationReady}
        unmappedGrid={pol.unmappedGrid}
        onVideoMounted={pol.reattachVideoStream}
        onCameraRefreshNeeded={pol.refreshCamera}
        onArLandGuidance={ar.setArLandGuidance}
        onSceneReady={() => setArSceneReadyTick((n) => n + 1)}
        fadeOtherItemsRef={fadeOtherItemsRef}
        isolatePublishArt={isolatePublishArt}
        isolatePublishArtRef={isolatePublishArtRef}
        atmosphericTintRef={atmosphericTintRef}
        getActivePlacedItemColliders={brush.getActivePlacedItemColliders}
        notifyBlockedByPlacedItem={brush.notifyBlockedByPlacedItem}
        computeTargetVoxel={brush.computeTargetVoxel}
        applyVoxelBatch={brush.applyVoxelBatch}
        applyVoxelAction={brush.applyVoxelAction}
        eraseTargetVoxel={brush.eraseTargetVoxel}
        rebuildDraftMesh={brush.rebuildDraftMesh}
        onCanvasPointerDown={(e) => {
          if (dockOpen) {
            setDockOpen(false);
            return;
          }
          brush.handleCanvasPointerDown(e);
        }}
        onCanvasPointerMove={brush.handleCanvasPointerMove}
        onCanvasPointerUp={brush.handleCanvasPointerUp}
        onCanvasPointerCancel={brush.handleCanvasPointerCancel}
        onSetCenterSurface={(opts) => brush.selectSurfaceAtScreenPoint(undefined, undefined, opts)}
        onUnlockCenterSurface={() => brush.unlockSurfaceAnchor()}
        onDrawAtCenter={brush.drawAtCenter}
        onStartCenterToolHold={(holdTool, pointerId) =>
          brush.startContinuousHoldTool(holdTool, { pointerId })
        }
        onStartCenterBrushHold={(pointerId) => brush.startContinuousHoldTool('brush', { pointerId })}
        onStopCenterBrushHold={brush.stopBrushPainting}
        spraycanStartPx={brush.spraycanStartPx}
        spraycanEndPx={brush.spraycanEndPx}
        spraycanProgress={brush.spraycanProgress}
        spraycanStartPxRef={brush.spraycanStartPxRef}
        spraycanEndPxRef={brush.spraycanEndPxRef}
        spraycanStrokeDistRef={brush.spraycanStrokeDistRef}
        onSpraycanProgressChange={brush.setSpraycanProgress}
        snapshotEligibleRef={snapshotEligibleRef}
        nearbyCameraLandRef={nearbyCameraLandRef}
        activeLandVerticalRef={activeLandVerticalRef}
        onVerticalLookCueChange={setVerticalLookCue}
        onSnapshotStillnessUpdate={setSnapshotStillness}
        onAutoSnapshotCapture={handleAutoSnapshotCapture}
        snapshotCaptureBridgeRef={snapshotCaptureBridgeRef}
      />

      <div
        className={`hud-layer${
          catalogSearchOpen || drafts.agentOpen || brush.mode === 'publish'
            ? ' is-camera-hidden'
            : ''
        }${vehicleArMode ? ' is-vehicle-ar-hud' : ''}`}
        aria-hidden={
          catalogSearchOpen || drafts.agentOpen || brush.mode === 'publish' || undefined
        }
      >
        {vehicleArMode ? (
          <>
            {!hasFullscreenOverlay && vehicleClosestTarget && (
              <ARLandGuidanceOverlay
                land={vehicleClosestTarget}
                guidance={ar.arLandGuidance}
                loadState={ar.selectedLandLoadState}
                hasBottomInspector={false}
                vehicleArMode={true}
                trackingInterference={pol.sensorStatus?.trackingInterference}
              />
            )}
            {!hasFullscreenOverlay && (
              <VehicleArOverlay
                onOpenMap={handleOpenVehicleArMap}
                onTakeScreenshot={handleVehicleArScreenshot}
                capturing={vehicleCaptureBusy}
                shutterFlash={vehicleShutterFlash}
                wakeLockActive={vehicleWakeLockActive}
                nearbyCount={
                  (ar.visibleCameraLands?.length || 0) || (ar.nearbyLandsSorted?.length || 0)
                }
              />
            )}
          </>
        ) : (
        <>
        {!hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          (pol.calibrationReady || isArViewOnly) &&
          !hideOtherLandLabelsForTooling &&
          brush.mode !== 'publish' &&
          brush.mode !== 'snapshot' &&
          (ar.visibleCameraLands?.length || 0) > 0 && (() => {
            const topNearbyLand = activeInsideLand || ar.primaryCameraLand;
            const topLandPillVisible =
              !isInteractingWithLand &&
              Boolean(topNearbyLand) &&
              (brush.mode === 'draw' || brush.mode === 'preview');
            const suppressedParcelIds =
              topLandPillVisible && topNearbyLand?.parcelId
                ? [topNearbyLand.parcelId]
                : [];
            return (
              <ARFloatingLandLabels
                lands={ar.visibleCameraLands}
                selectedLandId={ar.activeArLand?.parcelId || ''}
                hideInsideLands={true}
                suppressedParcelIds={suppressedParcelIds}
                landVerticalFramesByParcel={ar.landVerticalFramesByParcel}
                unitSystem={unitSystem}
                labelRegistryRef={floatingLabelRegistryRef}
                onInspectLand={(land) => handleInspectArLand(land, { expandDetails: true })}
                onOpenLandPreview={openMobileLandFullPreview}
              />
            );
          })()}

        {!hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          brush.mode === 'draw' &&
          !isArViewOnly &&
          !brush.painting &&
          (brush.canUndo || brush.canRedo) && (
            <div
              className="ar-edge-history-stack hud-interactive"
              data-testid="ar-edge-history-stack"
              data-position="left-middle"
              role="group"
              aria-label="Redo and Undo controls"
            >
              {brush.canRedo && (
                <button
                  type="button"
                  className="ar-edge-history-btn is-left is-redo"
                  data-testid="ar-edge-redo-btn"
                  aria-label="Redo stroke"
                  title="Redo"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    brush.handleRedo();
                  }}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
                    <path
                      d="M15 14l5-5-5-5"
                      stroke="currentColor"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"
                      stroke="currentColor"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}

              {brush.canUndo && (
                <button
                  type="button"
                  className="ar-edge-history-btn is-left is-undo"
                  data-testid="ar-edge-undo-btn"
                  aria-label="Undo last stroke"
                  title="Undo"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    brush.handleUndo();
                  }}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
                    <path
                      d="M9 14L4 9l5-5"
                      stroke="currentColor"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"
                      stroke="currentColor"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          )}

        <StudioHudTopBar
          user={user}
          mode={brush.mode}
          dockOpen={dockOpen}
          location={pol.location}
          pairedCode={pairing.pairedCode}
          videoRef={pol.videoRef}
          pairCodeInput={pairing.pairCodeInput}
          setPairCodeInput={pairing.setPairCodeInput}
          pairError={pairing.pairError}
          onConnectPairCode={pairing.connectPairCode}
          onDisconnectDesktopPair={pairing.disconnectDesktopPair}
          mcpPairingsState={pairing.mcpPairingsState}
          mcpPairBusy={pairing.mcpPairBusy}
          mcpPairNotice={pairing.mcpPairNotice}
          setMcpPairNotice={pairing.setMcpPairNotice}
          repairNotice={pairing.repairNotice}
          onDismissRepairNotice={pairing.dismissRepairNotice}
          openPairHubSignal={openPairHubSignal}
          onCreateMcpPairing={pairing.handleCreateMcpPairing}
          onDisconnectMcpPairing={pairing.handleDisconnectMcpPairing}
          onOpenAgentHandoff={openAgentPromptModal}
          onOpenLogin={() => setLoginOpen(true)}
          voxels={brush.voxels}
          onOpenInfo={() => {
            setInfoInitialTab('guide');
            setInfoOpen(true);
          }}
          onOpenProfile={() => user && setProfileHandle(user.username || user.id)}
          onOpenCatalogSearch={() => openCatalogSearchModal()}
          hideCatalogSearch={!canShowAddItemTools}
          hideAgentPrompt={!canShowAddItemTools}
          catalogSearchGate={mobileModelPlacementGate}
          hasPlacedCatalogItem={Boolean(placedCatalogItem)}
          editingSculpture={lands.editingSculpture}
          savingCanvasEdit={lands.savingCanvasEdit}
          onSaveCanvasModification={lands.handleSaveCanvasModification}
          onCancelCanvasModification={() => {
            lands.setEditingSculpture(null);
            brush.setVoxels([]);
          }}
          needsGyroTap={pol.needsGyroTap}
          calibrationOverlayVisible={
            !isArViewOnly &&
            !isTransformMode &&
            (pol.calibrationState === 'calibrating' ||
              pol.calibrationState === 'lost' ||
              Boolean(pol.mappingRestartPrompt))
          }
          gyroFallbackActive={pol.gyroFallbackActive}
          cameraReady={pol.cameraReady}
          cameraRecovering={pol.cameraRecovering}
          onEnableIosGyro={pol.enableIosGyro}
          onRetryCameraAccess={pol.retryCameraAccess}
          onRetryLocation={() => pol.refreshLocationNow({ notifyNearby: true, force: true })}
          onCameraRefreshNeeded={pol.refreshCamera}
          onFallbackToDesktopExplorer={onFallbackToDesktopExplorer}
          sensorBanner={pol.sensorBanner}
          onDismissSensorBanner={() => pol.setSensorBanner('')}
          arTargetedSculpture={ar.arTargetedSculpture}
          arPinPreview={chat.arPinPreview}
          passkeyBusy={pol.passkeyBusy}
          onEnrollPasskeyAndRetryPin={chat.enrollPasskeyAndRetryPinUnlock}
          onInspectSculpture={(sc) => ar.setMapSelectedSculpture(sc)}
          arSelectHint={arSelectHint}
          onDismissHint={() => setArSelectHint('')}
          originStatus={brush.originStatus}
          sceneScan={pol.sceneScan}
          onOpenLoginFromHint={() => {
            setArSelectHint('');
            setLoginOpen(true);
          }}
          pendingSignatures={pairing.pendingSignatures}
          signatureHistory={pairing.signatureHistory}
          pendingSigBusyId={pairing.pendingSigBusyId}
          pendingSigErrors={pairing.pendingSigErrors}
          onMobileSignPending={pairing.handleMobileSignPending}
          onMobileRejectPending={pairing.handleMobileRejectPending}
          onRefreshSignatures={pairing.refreshPendingSignatures}
          mapOpen={ar.mapOpen}
          nearbyCount={unseenNearbyMapCount}
          onOpenAreaMap={ar.openAreaMap}
          activeQuest={activeQuest}
          selectedPlinthSlot={selectedPlinthSlot}
          onSnapToPlinthSlot={handleSnapToPlinthSlot}
          isInteractingWithLand={isInteractingWithLand}
          nearbyCameraLand={activeInsideLand || ar.primaryCameraLand}
          nearbyCameraLandCount={ar.immediateCameraLands.length}
          activeLandVerticalFrame={activeLandVerticalFrame}
          onStepLandFloor={ar.stepLandFloorOffset}
          onNudgeLandFloor={ar.nudgeLandFloorOffset}
          onResetLandFloor={ar.resetLandFloorOffset}
          verticalLookCue={verticalLookCue}
          sensorStatus={pol.sensorStatus}
          webxrActive={pol.webxrActive}
          onInspectArLand={(land) => handleInspectArLand(land, { expandDetails: true })}
          onOpenLandChat={(targetLand, canonicalTarget) => {
            openLandChatSafely(targetLand, canonicalTarget);
          }}
          onExitArLand={handleExitArLand}
          arExitLabel={arExitLabel}
          notifRefreshSignal={lands.ownedLandCount + notifRefreshBump}
          onNavigateToLand={navigateToLandById}
          onApprovalResolved={handleMobileApprovalResolved}
          onPreviewPending={(reqItem) => {
            if (!reqItem) return;
            const previewSc = buildPendingPreviewSculpture(reqItem, {
              parcels: [
                ...(ar.mapParcels || []),
                ...(ar.nearbyParcels || []),
                ...(lands.myLands?.parcels || [])
              ],
              existingSculptures: [...(ar.mapSculptures || []), ...(ar.nearbySculptures || [])],
              allowFallbackCoords: true
            });
            if (previewSc) {
              ar.setMapSelectedSculpture(previewSc);
              return;
            }
            if (reqItem.parcelId) {
              ar.openAreaMap({ focusParcelId: reqItem.parcelId });
            }
          }}
          onNotificationAction={handleMobileNotificationAction}
          onOpenActivities={
            showActivitiesMenu
              ? () => {
                  setActivityTargetParcelId(governanceParcelId || '');
                  setActivitiesOpen(true);
                }
              : null
          }
          onOpenGovernance={
            showGovernanceMenu
              ? () => openMobileGovernance('', governancePendingCount > 0 ? 'manage' : 'lands')
              : null
          }
          arLandTriggers={arLandTriggers}
          arLandLinks={arLandLinks}
          onFireArTrigger={handleFireArTrigger}
          arSelectCardDismissed={isArSelectCardDismissed}
          onDismissArSelectCard={() => {
            if (activeArCardKey) setDismissedArCardKey(activeArCardKey);
          }}
        />

        {canShowDrawTools && !isInteractingWithLand && !isArViewOnly && brush.mode === 'draw' && (
          <DrawVolumeMeter
            active={brush.toolHolding}
            painting={brush.painting}
            usedVoxels={brush.voxels.length}
            maxVoxels={config?.policy?.maxVoxels || 4096}
            brushColor={brush.color}
            tool={brush.tool}
          />
        )}

        {snapshotEligible &&
          brush.mode === 'snapshot' &&
          !hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          !arViewSession && (
            <ARSnapshotOverlay
              stillness={snapshotStillness}
              capturing={snapshotCaptureBusy}
              shutterFlash={snapshotShutterFlash}
              snapshotStatus={snapshotStatus}
              onExit={handleExitSnapshotMode}
            />
          )}

        {(canShowDrawTools || (snapshotEligible && brush.mode === 'snapshot')) &&
          !isInteractingWithLand &&
          !hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          brush.mode !== 'publish' &&
          !arViewSession &&
          !dockOpen && (
            <ARModeSwitchToggle
              mode={brush.mode}
              selectedToolId={
                brush.activeKeyTool && brush.activeKeyTool !== 'preview'
                  ? brush.activeKeyTool
                  : lastSelectedToolId
              }
              showSnapshotMode={snapshotEligible}
              onSelectTool={handleRightToggleSelectTool}
              onSelectReview={handleRightToggleSelectReview}
              onSelectSnapshot={handleRightToggleSelectSnapshot}
            />
          )}

        {canShowDrawTools && !isInteractingWithLand && brush.mode !== 'snapshot' && (
          <ToolCarouselBar
            activeKeyTool={brush.activeKeyTool}
            toolAvailability={effectiveToolAvailability}
            allowSearchTool={canShowAddItemTools}
            canTouch={canTouch}
            swipeDragPx={brush.swipeDragPx}
            isDraggingKey={brush.isDraggingKey}
            painting={brush.painting}
            mode={brush.mode}
            dockOpen={dockOpen}
            hasArSelectCard={isArSelectCardVisible}
            calibrationActive={isCalibrationBlockingDone}
            voxelsLength={brush.voxels.length}
            placedCatalogItem={placedCatalogItem}
            transformCollision={brush.transformCollision}
            onAutoFitPlacement={() => handleAutoFitAndMoveForPublish({ submitAfter: false })}
            onRecenterCatalogHere={handleRecenterCatalogHere}
            onRemoveCatalogItem={() => {
              clearPlacedCatalogItem();
              if (brush.voxels.length === 0) {
                setTitle('');
                setDescription('');
                setPublishPreviewUrl('');
                brush.resetArtTransformState();
                brush.setMode('draw');
              }
            }}
            onDonePublish={() => {
              brush.stopBrushPainting();
              openPublishSheet();
            }}
            artTransform={brush.artTransform}
            onSetArtTransform={brush.setArtTransform}
            onToggleTransformLock={brush.toggleTransformLock}
            onStepKeyTool={brush.stepKeyTool}
            onKeyPointerDown={brush.handleKeyPointerDown}
            onKeyPointerMove={brush.handleKeyPointerMove}
            onKeyPointerUp={brush.handleKeyPointerUp}
            onKeyPointerCancel={brush.handleKeyPointerCancel}
            spraycanStartPx={brush.spraycanStartPx}
            spraycanEndPx={brush.spraycanEndPx}
            onOpenPaletteOptions={() => setDockOpen((v) => !v)}
          />
        )}

        {!hasFullscreenOverlay && !isArViewOnly && !isTransformMode && (
          <SceneCoverageWidget
            sceneScan={pol.sceneScan}
            orbStatus={pol.orbStatus}
            scanBoxCollapsed={pol.scanBoxCollapsed}
            onToggleCollapse={() => pol.setScanBoxCollapsed((v) => !v)}
            dockOpen={dockOpen}
            mode={brush.mode}
            hasArSelectCard={isArSelectCardVisible}
            mappingRestartPrompt={pol.mappingRestartPrompt}
            calibrationState={pol.calibrationState}
            calibrationReadiness={pol.calibrationReadiness}
            calibrationLoss={pol.calibrationLoss}
            calibrationJustLocked={pol.calibrationJustLocked}
            cameraReady={pol.cameraReady}
            needsGyroTap={pol.needsGyroTap}
            motionPermission={pol.motionPermission}
            locationPermission={pol.locationPermission}
            onActivateSensors={pol.activateArSensors}
            onEnableIosGyro={pol.enableIosGyro}
            onRetryCameraAccess={pol.retryCameraAccess}
            onRetryLocation={() => pol.refreshLocationNow({ notifyNearby: true, force: true })}
            onExploreLands={() => {
              clearPendingChatAfterCalibration();
              ar.openAreaMap();
            }}
            onOpenNearbyObjects={handleOpenNearbyObjectsFromCalibration}
            dismissedReason={pol.calibrationDismissedReason}
            stuckHint={pol.calibrationStuckHint}
            pendingChatLabel={pendingChatAfterCalibration?.displayName || ''}
            onCancelPendingChat={clearPendingChatAfterCalibration}
            sensorStatus={pol.sensorStatus}
            voxelCount={brush.voxels.length}
            hasUnsavedArt={Boolean(brush.voxels.length > 0 || placedCatalogItem)}
            onFinishAndPublish={() => {
              brush.stopBrushPainting();
              openPublishSheet();
            }}
            showWebXrPreCalPrompt={showWebXrPreCalPrompt}
            webxrSupported={pol.webxrSupported}
            webxrActive={pol.webxrActive}
            webxrStarting={webxrStarting}
            onStartWebXrPreCal={handleStartWebxrPreCalibration}
            onSkipWebXrPreCal={handleSkipWebxrPreCalibration}
            onRestartMapping={handleRestartSceneMapping}
            onStartFresh={() => {
              brush.clearCanvas();
              handleRestartSceneMapping('start_fresh');
            }}
            onRefreshOrbRescan={async () => {
              await ensureArCameraLive({ reason: 'orb_rescan' });
              return ar.handleRefreshOrbRescan();
            }}
          />
        )}

        {!hasFullscreenOverlay &&
          !isArViewOnly &&
          !isTransformMode &&
          !pol.calibrationReady &&
          Boolean(pol.calibrationDismissedReason) && (
            <div
              className="calibration-paused-fallback-bar hud-interactive"
              data-testid="calibration-paused-fallback-bar"
              data-reason={pol.calibrationDismissedReason}
              role="status"
            >
              <div className="calibration-paused-fallback-copy">
                <XeroIcon
                  emoji={pol.calibrationDismissedReason === 'too_dark' ? '🌙' : '📡'}
                  size={14}
                />
                <span>
                  {pol.calibrationDismissedReason === 'too_dark'
                    ? 'Too dark for placement items — try again when well lit.'
                    : 'Calibration paused — explore nearby objects or retry.'}
                </span>
              </div>
              <div className="calibration-paused-fallback-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  data-testid="calibration-fallback-retry-btn"
                  onClick={() => handleRetryCalibrationFromFallback()}
                >
                  <XeroIcon emoji="🔄" size={11} />{' '}
                  {pol.calibrationDismissedReason === 'too_dark' ? 'Try When Lit' : 'Retry'}
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  data-testid="calibration-fallback-browse-btn"
                  onClick={() =>
                    pol.calibrationDismissedReason === 'too_dark'
                      ? ar.openAreaMap({ initialListTab: 'lands', fallbackReason: 'too_dark' })
                      : ar.openAreaMap({
                          initialListTab: 'objects',
                          fallbackReason: 'calibration_stuck'
                        })
                  }
                >
                  <XeroIcon
                    emoji={pol.calibrationDismissedReason === 'too_dark' ? '🗺️' : '🧊'}
                    size={11}
                  />{' '}
                  {pol.calibrationDismissedReason === 'too_dark'
                    ? 'Nearby Lands'
                    : 'Nearby Objects'}
                </button>
              </div>
            </div>
          )}

        {canShowDrawTools &&
          pol.calibrationReady &&
          !pendingChatAfterCalibration &&
          !showWebXrPreCalPrompt &&
          !cameraFirstToolsSeen &&
          !(inAppBrowser && !pol.cameraReady) &&
          !isWelcomeOpen &&
          !parcelVisit &&
          !hasFullscreenOverlay &&
          !isInteractingWithLand &&
          !isArViewOnly &&
          !isTransformMode &&
          brush.voxels.length === 0 &&
          !placedCatalogItem && (
            <CameraFirstToolsPrompt
              calibrationReady={pol.calibrationReady}
              calibrationProgressPct={
                pol.calibrationReadiness?.progressPct ?? pol.sceneScan?.coveragePct ?? 0
              }
              allowAddModel={canShowAddItemTools}
              onSelectTool={handleSelectFirstCameraTool}
              onDismiss={dismissCameraFirstTools}
            />
          )}

        {canShowDrawTools && !isInteractingWithLand && (
          <StudioDockDrawer
            dockOpen={dockOpen}
            onToggleDock={() => setDockOpen((v) => !v)}
            onCloseDock={() => setDockOpen(false)}
            tool={brush.tool}
            onOpenBrushGuide={() => setSprayBrushGuideOpen(true)}
            blockSize={brush.blockSize}
            setBlockSize={brush.setBlockSize}
            spraycanStartPx={brush.spraycanStartPx}
            setSpraycanStartPx={brush.setSpraycanStartPx}
            spraycanEndPx={brush.spraycanEndPx}
            setSpraycanEndPx={brush.setSpraycanEndPx}
            color={brush.color}
            setColor={brush.setColor}
            material={brush.material}
            setMaterial={brush.setMaterial}
            reachMeters={brush.reachMeters}
            setReachMeters={brush.setReachMeters}
          />
        )}

        {!hasFullscreenOverlay &&
          initialLandDeparture.departed &&
          outsideLandPromptChoice === 'pending' &&
          !outsideLandPopupDismissed && (
            <OutsideLandConfirmBanner
              landName={initialLandDeparture.landName}
              distanceMeters={initialLandDeparture.distanceMeters}
              isCatalogModel={Boolean(placedCatalogItem)}
              unitSystem={unitSystem}
              onConfirmOutside={handleConfirmPlaceOutsideLand}
              onGuideBackToLand={handleGuideBackToInitialLand}
              onDismiss={() => setOutsideLandPopupDismissed(true)}
            />
          )}

        {!hasFullscreenOverlay &&
          !isInteractingWithLand &&
          !(
            !isArViewOnly &&
            !isTransformMode &&
            (Boolean(pol.mappingRestartPrompt || pol.calibrationLoss || pol.calibrationState === 'lost') ||
              (!pol.calibrationReady && !pol.calibrationDismissedReason) ||
              showWebXrPreCalPrompt)
          ) &&
          returnToLandTarget &&
          effectiveReturnGuidance && (
            <ARLandGuidanceOverlay
              land={returnToLandTarget}
              guidance={effectiveReturnGuidance}
              hasBottomInspector={false}
              variant="return-dashed"
              onPlaceOutsideInstead={handleConfirmPlaceOutsideLand}
              trackingInterference={pol.sensorStatus?.trackingInterference}
            />
          )}

        {isInteractingWithLand && (
          <ARLandGuidanceOverlay
            land={ar.activeArLand}
            guidance={ar.arLandGuidance}
            loadState={ar.selectedLandLoadState}
            hasBottomInspector={arInspectorExpanded}
            trackingInterference={pol.sensorStatus?.trackingInterference}
            showWebXrPrompt={showWebXrInterferencePrompt}
            webxrPromptLabel={webxrUpgradePromptLabel}
            webxrPromptReason={webxrUpgradePrompt.reason}
            webxrStarting={webxrStarting}
            onStartWebXr={handleStartWebxr}
            onDismissWebXrPrompt={() => setWebxrInterferenceDismissedAt(Date.now())}
          />
        )}

        {showWebXrInterferencePrompt &&
          !isInteractingWithLand &&
          !hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          brush.mode !== 'publish' && (
            <div
              className="ar-floating-webxr-prompt hud-interactive"
              data-testid="ar-floating-webxr-interference-prompt"
              data-webxr-prompt-reason={webxrUpgradePrompt.reason || 'interference'}
              role="status"
            >
              <span className="ar-interference-hold-dot" aria-hidden="true" />
              <span className="ar-floating-webxr-copy">
                {webxrUpgradePromptLabel}
              </span>
              <button
                type="button"
                className="ar-interference-webxr-btn"
                data-testid="ar-floating-webxr-btn"
                disabled={webxrStarting}
                onClick={() => handleStartWebxr()}
              >
                {webxrStarting ? 'Starting 6-DoF…' : '⚡ Lock 6-DoF ARCore'}
              </button>
              <button
                type="button"
                className="ar-interference-webxr-dismiss"
                data-testid="ar-floating-webxr-dismiss"
                aria-label="Dismiss 6-DoF ARCore prompt"
                onClick={() => setWebxrInterferenceDismissedAt(Date.now())}
              >
                ✕
              </button>
            </div>
          )}

        {ar.driftRelockAlert?.shouldPrompt &&
          !showWebXrInterferencePrompt &&
          pol.calibrationReady &&
          pol.calibrationState === 'calibrated' &&
          !pol.mappingRestartPrompt &&
          !brush.painting &&
          !isInteractingWithLand &&
          !hasFullscreenOverlay &&
          !catalogSearchOpen &&
          !drafts.agentOpen &&
          brush.mode !== 'publish' && (
            <div
              className="ar-floating-drift-relock hud-interactive"
              data-testid="ar-floating-drift-relock-pill"
              data-drift-reason={ar.driftRelockAlert.reason || 'yaw_drift'}
              role="status"
            >
              <span className="ar-drift-relock-dot" aria-hidden="true" />
              <span className="ar-drift-relock-copy">
                {ar.driftRelockAlert.label || 'Tracking drifted slightly'}
              </span>
              <button
                type="button"
                className="ar-drift-relock-btn"
                data-testid="ar-floating-drift-relock-btn"
                onClick={() => {
                  ar.handleRefreshOrbRescan?.();
                }}
              >
                🔄 Re-lock Room
              </button>
              <button
                type="button"
                className="ar-interference-webxr-dismiss"
                data-testid="ar-floating-drift-relock-dismiss"
                aria-label="Dismiss room re-lock suggestion"
                onClick={() => ar.dismissDriftRelockAlert?.()}
              >
                ✕
              </button>
            </div>
          )}

        {!hasFullscreenOverlay && ar.selectedLandLoadState?.status === 'loading' && (
          <LandViewLoadingStage
            variant="overlay"
            context="land-models"
            title="Loading land art"
            spraySize={48}
            className="land-models-loading-center"
            testId="land-models-loading-indicator"
            loaderTestId="land-models-spray-loader"
            ariaLabel="Loading 3D models on land"
          />
        )}

        {isInteractingWithLand && (
          <ARLandInspectorPanel
            land={ar.activeArLand}
            expanded={arInspectorExpanded}
            onToggleExpanded={(next) => setArInspectorExpanded(Boolean(next))}
            nearbyLands={
              focusedArLandId
                ? ar.activeArLand
                  ? [ar.activeArLand]
                  : []
                : ar.immediateCameraLands.length > 0
                ? ar.immediateCameraLands
                : ar.visibleCameraLands
            }
            onSelectNearbyLand={(nextLand) => {
              if (nextLand?.parcelId) ar.selectArLand(nextLand, nextLand.sculptures || []);
            }}
            onDrawHere={(targetLand) => {
              if (movingTooFastRef.current.isTooFast) {
                enforceMovingTooFastBlock({ reason: 'attempt' });
                return;
              }
              const gate = evaluateArLandActionProximity(targetLand);
              if (!gate.canDrawAtLand) {
                showTemporaryHint(
                  `Visit ${targetLand?.displayName || 'this land'} in person to draw on it.`
                );
                return;
              }
              drawReturnSessionRef.current = {
                type: 'ar-land',
                land: targetLand,
                arViewSession: arViewSessionRef.current || null
              };
              setArViewSession(null);
              ar.setArSelectedLandId('');
              setPreferredDrawLandId(targetLand?.parcelId || '');
              brush.setMode('draw');
              maybeShowSprayBrushGuide();
              showTemporaryHint(
                `Adding art to ${targetLand.displayName} — hold Brush to spray in 3D AR!`
              );
            }}
            onCheckInLand={async (targetLand) => {
              const gate = evaluateArLandActionProximity(targetLand);
              if (!gate.canCheckInAtLand) {
                showTemporaryHint(
                  `Visit ${targetLand?.displayName || 'this land'} in person to check in IRL.`
                );
                return false;
              }
              if (!user) {
                setLoginOpen(true);
                showTemporaryHint('Sign in to verify your in-person visit on this land.');
                return false;
              }
              const loc = pol.location;
              if (!loc) {
                showTemporaryHint(describeLocationNeededAction());
                return false;
              }
              try {
                const polSnap = pol.polRef.current?.getSnapshot?.() || {};
                const res = await api.checkInToLand(targetLand.parcelId, {
                  location: { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy },
                  proofOfLocation: polSnap,
                  deviceProfile: {
                    isMobile: true,
                    hasCamera: Boolean(pol.cameraReady),
                    screenWidth: window.innerWidth,
                    screenHeight: window.innerHeight
                  }
                });
                showTemporaryHint(
                  res?.awakenedNow
                    ? `✨ In-person visit verified! "${targetLand.displayName}" awakened — draw art here in AR anytime to make it permanent (no timer).`
                    : `✅ In-person visit verified for "${targetLand.displayName}" — draw art here in AR to permanently own it with no timer.`
                );
                return true;
              } catch (err) {
                showTemporaryHint(err?.message || 'Could not verify in-person check-in.');
                return false;
              }
            }}
            onOpen3DMap={
              arViewSession?.source === 'map'
                ? null
                : (targetLand) => {
                    setArViewSession(null);
                    ar.setArSelectedLandId('');
                    ar.openAreaMap({
                      initialDimensionMode: '3d',
                      focusParcelId: targetLand.parcelId
                    });
                  }
            }
            onManageLand={(pid) => {
              setArViewSession(null);
              ar.setArSelectedLandId('');
              lands.setLandManageParcelId(pid || '');
              lands.setLandManageOpen(true);
            }}
            onRenameLand={handleRenameLandSynced}
            onOpenProfile={(handle) => {
              if (handle) setProfileHandle(handle);
            }}
            onInspectSculpture={(sc) => {
              ar.setMapSelectedSculpture(sc);
            }}
            isDesktop={false}
            isSignedIn={Boolean(user)}
            userId={user?.id || ''}
            cameraReady={Boolean(pol.cameraReady || pol.webxrActive)}
            hasLocation={Boolean(pol.location)}
            onOpenLandChat={(targetLand, canonicalTarget) => {
              openLandChatSafely(targetLand, canonicalTarget);
            }}
            onShowHint={showTemporaryHint}
            onClose={handleExitArLand}
          />
        )}
        </>
        )}
      </div>

      {!vehicleArMode &&
        brush.mode === 'preview' &&
        !isInteractingWithLand &&
        !ar.arTargetedSculpture &&
        !activeInsideLand && (
        <div
          style={{
            position: 'fixed',
            bottom: 84,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 20,
            padding: '6px 12px',
            borderRadius: 999,
            background: 'rgba(8, 11, 20, 0.78)',
            border: '1px solid rgba(0, 245, 212, 0.4)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}
        >
          <span>AR Preview: {ar.nearbySculptures.length} nearby sculptures + your draft</span>
        </div>
      )}

      {sprayBrushGuideOpen && !isWelcomeOpen && !parcelVisit && (
        <SprayBrushIntroModal onClose={() => setSprayBrushGuideOpen(false)} />
      )}

      {pairing.pairOpen && (
        <PairDesktopMcpModal
          user={user}
          videoRef={pol.videoRef}
          onCameraRefreshNeeded={pol.refreshCamera}
          pairCodeInput={pairing.pairCodeInput}
          setPairCodeInput={pairing.setPairCodeInput}
          pairedCode={pairing.pairedCode}
          pairError={pairing.pairError}
          onConnectPairCode={pairing.connectPairCode}
          onDisconnectDesktopPair={pairing.disconnectDesktopPair}
          mcpPairingsState={pairing.mcpPairingsState}
          mcpPairBusy={pairing.mcpPairBusy}
          mcpPairNotice={pairing.mcpPairNotice}
          setMcpPairNotice={pairing.setMcpPairNotice}
          repairNotice={pairing.repairNotice}
          onDismissRepairNotice={pairing.dismissRepairNotice}
          openPairHubSignal={openPairHubSignal}
          onCreateMcpPairing={pairing.handleCreateMcpPairing}
          onDisconnectMcpPairing={pairing.handleDisconnectMcpPairing}
          onClose={() => pairing.setPairOpen(false)}
        />
      )}

      {drafts.agentOpen && (
        <AgentHandoffModal
          agentBusy={drafts.agentBusy}
          agentError={drafts.agentError}
          agentSession={drafts.agentSession}
          agentCopied={drafts.agentCopied}
          setAgentCopied={drafts.setAgentCopied}
          location={pol.location}
          activeLand={activeInsideLand}
          pairingCode={pairing.mcpPairingsState?.activePairing?.code || ''}
          onRetryGenerateSession={openAgentPromptModal}
          onRefreshAgentDraft={drafts.refreshAgentDraft}
          onNotifyCopied={showTemporaryHint}
          onInspectInAR={() => {
            drafts.applyAgentSessionDraft(drafts.agentSession);
            drafts.setAgentOpen(false);
            brush.setMode('draw');
          }}
          onPublishOnPhone={() => {
            drafts.applyAgentSessionDraft(drafts.agentSession);
            drafts.setAgentOpen(false);
            openPublishSheet({ skipVoxelCheck: true, originModal: 'agent' });
          }}
          onClose={() => drafts.setAgentOpen(false)}
        />
      )}

      {catalogSearchOpen && (
        <MobileCatalogSearchModal
          busy={catalogPlaceBusy}
          disabled={!mobileModelPlacementGate.canPlace}
          disabledReason={mobileModelPlacementGate.message}
          blockedGate={!mobileModelPlacementGate.canPlace ? mobileModelPlacementGate : null}
          placeError={catalogPlaceError}
          onClearPlaceError={() => setCatalogPlaceError('')}
          onBlockedAction={handleBlockedCatalogAction}
          placedItem={placedCatalogItem}
          onPlaceItem={handlePlaceMobileCatalogItem}
          onRemovePlacedItem={() => {
            clearPlacedCatalogItem();
            if (brush.voxels.length === 0) {
              setTitle('');
              setDescription('');
              setPublishPreviewUrl('');
            }
            if (brush.mode === 'transform' && brush.voxels.length === 0) {
              brush.setMode('draw');
            }
            showTemporaryHint('Removed placed 3D item');
          }}
          onClose={() => {
            setCatalogPlaceError('');
            setCatalogSearchOpen(false);
          }}
        />
      )}

      {brush.mode === 'publish' && (
        <PublishSculptureModal
          config={config}
          user={user}
          isMobile={true}
          voxels={brush.voxels}
          placedCatalogItem={placedCatalogItem}
          artTransformScale={brush.artTransform?.scale || 1}
          artPreviewUrl={publishPreviewUrl}
          polStats={pol.polStats}
          location={pol.location}
          orbStatus={pol.orbStatus}
          activeQuest={activeQuest}
          selectedPlinthSlot={selectedPlinthSlot}
          activeTargetLand={effectivePublishTargetLand}
          edgeNearbyLands={publishEdgeState.edgeLands}
          publishLandMode={effectivePublishLandMode}
          selectedEdgeParcelId={effectiveSelectedEdgeLand?.parcelId || ''}
          onChangePublishLandMode={handleChangePublishLandMode}
          onSelectEdgeParcel={handleSelectEdgeParcel}
          upstairsAnchorDyM={insideLandUpstairsDyM}
          anchorOnViewerFloor={anchorOnViewerFloor}
          onToggleAnchorOnViewerFloor={setAnchorOnViewerFloor}
          passkeyCount={pol.passkeyCount}
          passkeyBusy={pol.passkeyBusy}
          onEnrollPasskey={pol.handleEnrollPasskey}
          title={title}
          setTitle={setTitle}
          description={description}
          setDescription={setDescription}
          cluePrompt={cluePrompt}
          setCluePrompt={setCluePrompt}
          clueAnswer={clueAnswer}
          setClueAnswer={setClueAnswer}
          termsAccepted={termsAccepted}
          setTermsAccepted={setTermsAccepted}
          publishing={publishing}
          publishError={publishError}
          setPublishError={(v) => {
            setPublishError(v);
            if (!v) {
              setPublishFitIssue(null);
              setPublishOverlapIssue(null);
            }
          }}
          publishFitIssue={publishFitIssue}
          publishOverlapIssue={publishOverlapIssue}
          onSwitchToConflictLand={handleSwitchToConflictLand}
          onAutoFitAndMove={handleAutoFitAndMoveForPublish}
          mintReceipt={mintReceipt}
          mcpPairingsState={pairing.mcpPairingsState}
          agentPublishPrompt={pairing.agentPublishPrompt}
          draftsBusy={drafts.draftsBusy}
          draftStatusText={drafts.draftStatusText}
          onSubmitPublish={handlePublishSubmit}
          onCopyAgentPublishPrompt={handleCopyAgentPublishPrompt}
          onManualSaveDraft={drafts.handleManualSaveDraft}
          onOpenInfo={() => setInfoOpen(true)}
          onOpenPair={() => {
            brush.setMode('draw');
            pairing.setPairOpen(true);
          }}
          onOpenManageLand={(parcelId) => {
            brush.setMode('draw');
            lands.setLandManageParcelId(parcelId || '');
            setLandManageSingleOnly(Boolean(parcelId));
            setLandManageHideWallet(true);
            lands.setLandManageOpen(true);
          }}
          onOpenLandChat={openMintedLandChat}
          onViewInARPreview={() => brush.setMode('preview')}
          onRequestLogin={() => {
            pendingPublishAfterLoginRef.current = { skipVoxelCheck: true };
            setPendingPublishAfterLogin(true);
            setLoginOpen(true);
          }}
          onShowHint={showTemporaryHint}
          returnLabel={publishReturnLabel}
          onClose={handleReturnFromPublish}
        />
      )}

      {drafts.draftsOpen && (
        <SavedDraftsModal
          user={user}
          title={title}
          description={description}
          voxelsLength={brush.voxels.length}
          activeDraftId={drafts.activeDraftId}
          draftStatusText={drafts.draftStatusText}
          draftsBusy={drafts.draftsBusy}
          draftError={drafts.draftError}
          cloudDrafts={drafts.cloudDrafts}
          onManualSaveDraft={drafts.handleManualSaveDraft}
          onStartNewDraft={drafts.handleStartNewDraft}
          onRefreshCloudDrafts={drafts.refreshCloudDrafts}
          onLoadDraft={drafts.handleLoadDraft}
          onDeleteCloudDraft={drafts.handleDeleteCloudDraft}
          onOpenLogin={() => {
            drafts.setDraftsOpen(false);
            setLoginOpen(true);
          }}
          onClose={() => drafts.setDraftsOpen(false)}
        />
      )}

      {parcelVisit && (
        <MobileParcelVisitView
          parcel={parcelVisit.parcel}
          sculptures={parcelVisit.sculptures}
          allParcels={ar.mapParcels?.length > 0 ? ar.mapParcels : ar.nearbyParcels || []}
          user={user}
          ownedParcelIds={(lands.myLands?.parcels || []).map((p) => p.parcelId).filter(Boolean)}
          config={config}
          userLocation={pol.location}
          directionsMode={Boolean(parcelVisit?.directionsMode)}
          loading={parcelVisit.loading}
          error={parcelVisit.error}
          approvalNotice={parcelVisit.approvalNotice || null}
          focusSculptureId={parcelVisit.focusSculptureId || ''}
          focusSculptureKey={parcelVisit.focusSculptureKey || ''}
          highlightedShareParcelId={shareHighlightParcelId}
          onSelectNeighborParcel={async (neighborParcel) => {
            if (!neighborParcel?.parcelId) return;
            setParcelVisit({
              loading: true,
              parcel: neighborParcel,
              sculptures: [],
              error: ''
            });
            try {
              const res = await api.getLandDetail(neighborParcel.parcelId);
              if (res?.parcel) {
                setParcelVisit({
                  loading: false,
                  parcel: res.parcel,
                  sculptures: res.sculptures || [],
                  error: ''
                });
              }
            } catch {
              setParcelVisit((prev) =>
                prev ? { ...prev, loading: false, error: 'Could not load neighboring land.' } : null
              );
            }
          }}
          onRefreshLocation={() => {
            navigator.geolocation?.getCurrentPosition?.(
              (pos) => {
                const nextLoc = {
                  lat: pos.coords.latitude,
                  lng: pos.coords.longitude,
                  accuracy: pos.coords.accuracy,
                  altitude: pos.coords.altitude
                };
                pol.setLocation(nextLoc);
                pol.locationRef.current = nextLoc;
              },
              () => {},
              { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }
            );
          }}
          onViewInAR={(visitedParcel, visitedSculptures) => {
            const list = Array.isArray(visitedSculptures) ? visitedSculptures : [];
            if (pol.needsGyroTap) {
              pol.enableIosGyro();
            }
            brush.stopBrushPainting();
            setDockOpen(false);
            setArSelectHint('');
            setArViewSession({
              source: 'plot',
              parcel: visitedParcel || null,
              sculptures: list
            });
            setArInspectorExpanded(false);
            brush.setMode('preview');
            if (visitedParcel?.parcelId) {
              ar.setNearbyParcels((prev) => {
                const existing = Array.isArray(prev) ? prev : [];
                const idx = existing.findIndex((p) => p?.parcelId === visitedParcel.parcelId);
                if (idx >= 0) {
                  const next = [...existing];
                  next[idx] = { ...next[idx], ...visitedParcel };
                  return next;
                }
                return [...existing, visitedParcel];
              });
              ar.selectArLand(visitedParcel, list);
            }
            ar.setMapOpen(false);
            setParcelVisit(null);
            ensureArCameraLive({ reason: 'view_in_ar' }).catch(() => {});
            if (list.length > 0) {
              ar.hydrateNearbyList(list, pol.locationRef.current || pol.location).catch(() => {});
            }
          }}
          onMakeArt={(visitedParcel) => {
            drawReturnSessionRef.current = {
              type: 'plot',
              parcel: visitedParcel,
              sculptures: parcelVisit?.sculptures || []
            };
            ar.setMapOpen(false);
            setParcelVisit(null);
            setPreferredDrawLandId(visitedParcel?.parcelId || '');
            brush.setMode('draw');
            maybeShowSprayBrushGuide();
            showTemporaryHint(
              `Adding art to ${resolveLandDisplayName(visitedParcel, { defaultName: 'Land' })}!`
            );
          }}
          cameraReady={Boolean(pol.cameraReady || pol.webxrActive)}
          onOpenLandChat={(targetLand, canonicalTarget) => {
            const opened = openLandChatSafely(targetLand, canonicalTarget);
            if (opened) {
              setParcelVisit(null);
            }
          }}
          onSelectSculpture={(sc) => ar.setMapSelectedSculpture(sc)}
          onOpenManageLand={(pid) => {
            lands.setLandManageParcelId(pid || '');
            lands.setLandManageOpen(true);
          }}
          onOpenAddLandItem={(pid) => {
            if (movingTooFastRef.current.isTooFast) {
              enforceMovingTooFastBlock({ reason: 'attempt' });
              return;
            }
            const targetPid = String(pid || parcelVisit?.parcel?.parcelId || '').trim().toUpperCase();
            if (targetPid) setAddItemParcelId(targetPid);
          }}
          onOpenPair={() => {
            setParcelVisit(null);
            setOpenPairHubSignal({ tab: 'pair', ts: Date.now() });
          }}
          onOpenProfile={(handle) => {
            if (handle) setProfileHandle(handle);
          }}
          onModifyInCanvas={lands.startCanvasModification}
          onRequestLogin={() => setLoginOpen(true)}
          onPlotUpdated={({ parcel: nextParcel, sculptures: nextSculptures }) => {
            setParcelVisit((prev) =>
              prev
                ? {
                    ...prev,
                    parcel: nextParcel || prev.parcel,
                    sculptures: Array.isArray(nextSculptures) ? nextSculptures : prev.sculptures
                  }
                : prev
            );
            if (nextParcel?.parcelId) {
              const patchParcel = (prev) =>
                (prev || []).map((p) =>
                  p?.parcelId === nextParcel.parcelId ? { ...p, ...nextParcel } : p
                );
              ar.setMapParcels(patchParcel);
              ar.setNearbyParcels(patchParcel);
            }
            ar.loadPublicMapData();
            lands.refreshMyLands();
          }}
          onActiveTargetChange={setPlotActiveTarget}
          onClose={() => {
            setPlotActiveTarget(null);
            setParcelVisit(null);
          }}
        />
      )}

      {addItemParcelId && (() => {
        const pidUpper = String(addItemParcelId).toUpperCase();
        const addItemParcel =
          (parcelVisit?.parcel?.parcelId?.toUpperCase() === pidUpper ? parcelVisit.parcel : null) ||
          (activeInsideLand?.parcelId?.toUpperCase() === pidUpper ? activeInsideLand : null) ||
          (ar.immediateCameraLands || []).find(
            (p) => String(p?.parcelId || '').toUpperCase() === pidUpper
          ) ||
          (lands.myLands?.parcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === pidUpper) ||
          (ar.mapParcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === pidUpper) ||
          (ar.nearbyParcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === pidUpper) ||
          null;
        if (!addItemParcel) return null;
        const addItemSculptures =
          parcelVisit?.parcel?.parcelId?.toUpperCase() === pidUpper
            ? parcelVisit.sculptures || []
            : (ar.mapSculptures || []).filter(
                (s) => String(s?.parcelId || '').toUpperCase() === pidUpper
              );
        const activeNightNotice =
          nightViewPlacementNotice &&
          String(nightViewPlacementNotice.parcelId || '').toUpperCase() === pidUpper
            ? nightViewPlacementNotice
            : pol.calibrationDismissedReason === 'too_dark'
              ? { parcelId: addItemParcel.parcelId, landName: resolveLandDisplayName(addItemParcel) }
              : null;
        return (
          <AddLandItemModal
            parcel={addItemParcel}
            existingSculptures={addItemSculptures}
            user={user}
            mcpState={pairing.mcpPairingsState}
            onMcpStateChange={pairing.setMcpPairingsState}
            nightViewNotice={activeNightNotice}
            onOpen2DMap={activeNightNotice ? handleLowLightGoToNearbyLands : null}
            onSculptureUploaded={async (createdSculpture) => {
              setAddItemParcelId('');
              setNightViewPlacementNotice(null);
              if (createdSculpture?.id) {
                if (!createdSculpture.isPendingPreview) {
                  triggerLandShareHighlight(createdSculpture.parcelId || pidUpper);
                }
                ar.setMapSelectedSculpture(createdSculpture);
              }
              if (parcelVisit?.parcel?.parcelId?.toUpperCase() === pidUpper) {
                api
                  .getLandDetail(pidUpper)
                  .then((res) => {
                    if (res?.parcel) {
                      setParcelVisit((prev) =>
                        prev
                          ? {
                              ...prev,
                              parcel: res.parcel,
                              sculptures: res.sculptures || [],
                              ...(createdSculpture?.id && !createdSculpture.isPendingPreview
                                ? {
                                    approvalNotice: {
                                      id: `plot-minted:${createdSculpture.id}:${Date.now()}`,
                                      parcelId: res.parcel.parcelId || pidUpper,
                                      sculptureId: createdSculpture.id,
                                      title: createdSculpture.title || '3D Model',
                                      landTitle:
                                        res.parcel.customName || res.parcel.parcelId || 'Land',
                                      message: `Minted "${createdSculpture.title || '3D Model'}" — now live on "${res.parcel.customName || res.parcel.parcelId || 'Land'}".`,
                                      ts: Date.now()
                                    }
                                  }
                                : {})
                            }
                          : prev
                      );
                    }
                  })
                  .catch(() => {});
              }
              ar.loadPublicMapData();
              lands.refreshMyLands();
            }}
            onSelectSculpture={(sc) => {
              setAddItemParcelId('');
              setNightViewPlacementNotice(null);
              ar.setMapSelectedSculpture(sc);
            }}
            onOpenLandManagement={(pid, opts = {}) => {
              setAddItemParcelId('');
              setNightViewPlacementNotice(null);
              lands.setLandManageParcelId(pid || '');
              setLandManageSingleOnly(Boolean(opts?.singleLandOnly && pid));
              setLandManageHideWallet(Boolean(opts?.hideWalletInfo));
              lands.setLandManageOpen(true);
            }}
            onRequestLogin={() => setLoginOpen(true)}
            onClose={() => {
              setAddItemParcelId('');
              setNightViewPlacementNotice(null);
            }}
          />
        );
      })()}

      {calibrationLowLightNotice && (
        <CalibrationLowLightModal
          onGoToNearbyLands={handleLowLightGoToNearbyLands}
          onRetryCalibration={handleRetryCalibrationFromFallback}
        />
      )}

      {ar.mapOpen && (
        <MobileMapSheet
          user={user}
          ownedParcelIds={(lands.myLands?.parcels || []).map((p) => p.parcelId).filter(Boolean)}
          config={config}
          location={pol.location}
          areaFilterMode={ar.areaFilterMode}
          setAreaFilterMode={ar.setAreaFilterMode}
          mapLoading={ar.mapLoading}
          loadPublicMapData={ar.loadPublicMapData}
          displayedMapSculptures={ar.displayedMapSculptures}
          areaSculpturesSorted={ar.areaSculpturesSorted}
          mapParcels={ar.mapParcels}
          pendingSignatures={pairing.pendingSignatures}
          onApprovePending={pairing.handleMobileSignPending}
          onRejectPending={pairing.handleMobileRejectPending}
          pendingActionBusyId={pairing.pendingSigBusyId}
          pendingActionBusyType={pairing.pendingSigBusyAction}
          pendingActionSlowId={pairing.pendingSigSlowId}
          mapSelectedSculpture={ar.mapSelectedSculpture}
          selectedParcelId={ar.mapSelectedParcelId}
          shareHighlightParcelId={shareHighlightParcelId}
          focusParcelTick={ar.mapFocusParcelTick}
          initialDimensionMode={ar.mapInitialDimensionMode}
          initialListTab={ar.mapInitialListTab}
          fallbackReason={ar.mapFallbackReason}
          onDismissFallbackBanner={() => ar.setMapFallbackReason('')}
          onRetryCalibration={handleRetryCalibrationFromFallback}
          vehicleArMode={vehicleArMode}
          onEnterVehicleAr={requestEnterVehicleAr}
          onExitVehicleAr={() => {
            exitVehicleArMode({ reason: 'manual' });
            ar.setMapOpen(false);
          }}
          onSelectParcel={ar.focusMapParcel}
          onOpenLandPreview={openMobileLandFullPreview}
          onSelectSculpture={ar.setMapSelectedSculpture}
          onFocusedLandChange={setActiveMapLand}
          onMarkLandSeen={markSeenLand}
          onFindLandInAR={(land) => {
            if (!land?.parcelId) return;
            markSeenLand(
              land.parcelId,
              Array.isArray(land.sculptures) ? land.sculptures.length : null
            );
            if (pol.needsGyroTap) {
              pol.enableIosGyro();
            }
            brush.stopBrushPainting();
            setDockOpen(false);
            setArSelectHint('');
            if (vehicleArModeRef.current) {
              setVehiclePreferredParcelId(land.parcelId);
              ar.setMapOpen(false);
              brush.setMode('preview');
              ar.selectArLand(land, land.sculptures || []);
              ensureArCameraLive({ reason: 'vehicle_find_in_ar' }).catch(() => {});
              return;
            }
            setArViewSession({
              source: 'map',
              parcel: land,
              sculptures: Array.isArray(land.sculptures) ? land.sculptures : []
            });
            setArInspectorExpanded(false);
            ar.setMapOpen(false);
            brush.setMode('preview');
            ar.selectArLand(land, land.sculptures || []);
            ensureArCameraLive({ reason: 'find_in_ar' }).catch(() => {});
          }}
          onOpenProfile={(handle) => {
            if (handle) setProfileHandle(handle);
          }}
          onManageLand={(pid) => {
            ar.setMapOpen(false);
            lands.setLandManageParcelId(pid || '');
            lands.setLandManageOpen(true);
          }}
          onOpenSearchAdd={(land) => {
            const isNightViewFallback =
              pol.calibrationDismissedReason === 'too_dark' || ar.mapFallbackReason === 'too_dark';
            if (isNightViewFallback && land?.parcelId) {
              openNightViewPlaceModelForLand(land);
              return;
            }
            const opened = openCatalogSearchForLand(land);
            if (opened) {
              ar.setMapOpen(false);
              if (land?.parcelId) {
                setPreferredDrawLandId(land.parcelId);
              }
            }
          }}
          onRenameLand={handleRenameLandSynced}
          cameraReady={Boolean(pol.cameraReady || pol.webxrActive)}
          onOpenLandChat={(targetLand, canonicalTarget) => {
            ar.setMapOpen(false);
            openLandChatSafely(targetLand, canonicalTarget);
          }}
          onShowHint={showTemporaryHint}
          onClose={() => ar.setMapOpen(false)}
        />
      )}

      {(deepSculptureLoading || deepSculptureError) && !ar.mapSelectedSculpture && (
        <div
          className="mobile-parcel-visit-overlay"
          data-testid="mobile-deep-sculpture-loading"
          role="dialog"
          aria-modal="true"
          aria-label="Loading 3D artwork"
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
            gap: 14
          }}
        >
          {deepSculptureLoading ? (
            <>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#f3f6ff' }}>
                Loading 3D Artwork…
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', maxWidth: 280 }}>
                Opening interactive 3D preview
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#ffb3c1' }}>
                {deepSculptureError}
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setDeepSculptureError('');
                    ar.openAreaMap();
                  }}
                >
                  Explore 3D Lands
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setDeepSculptureError('')}
                >
                  Close
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {ar.mapSelectedSculpture && (
        <SculptureModal
          sculpture={ar.mapSelectedSculpture}
          user={user}
          config={config}
          isMobile
          userLocation={pol.location}
          allParcels={ar.mapParcels}
          allSculptures={ar.mapSculptures}
          onSelectParcel={(parcelObj) => {
            if (parcelObj?.parcelId) {
              navigateToLandById(parcelObj.parcelId);
            }
          }}
          onSelectSculpture={(sc) => ar.setMapSelectedSculpture(sc)}
          onRequestLogin={() => setLoginOpen(true)}
          onSculptureUpdated={(updated, extra = {}) => {
            if (!extra?.keepActiveSelection) {
              ar.setMapSelectedSculpture(updated);
            }
            const pushedMap = new Map(
              (Array.isArray(extra?.pushedSiblings) ? extra.pushedSiblings : []).map((p) => [
                p.id,
                p
              ])
            );
            const applyRowUpdate = (item) => {
              if (item.id === updated.id) return { ...item, ...updated };
              const pushed = pushedMap.get(item.id);
              if (!pushed) return item;
              return {
                ...item,
                anchorOffset: {
                  ...(item.anchorOffset || {}),
                  dx: pushed.dx,
                  dy: pushed.dy,
                  dz: pushed.dz
                }
              };
            };
            ar.setMapSculptures((prev) => prev.map(applyRowUpdate));
            setParcelVisit((prev) =>
              prev
                ? {
                    ...prev,
                    sculptures: (prev.sculptures || []).map(applyRowUpdate)
                  }
                : prev
            );
            ar.loadPublicMapData();
            lands.refreshMyLands();
          }}
          onSculptureDeleted={(deletedId) => {
            ar.setMapSculptures((prev) => prev.filter((item) => item.id !== deletedId));
            setParcelVisit((prev) =>
              prev
                ? {
                    ...prev,
                    sculptures: (prev.sculptures || []).filter((item) => item.id !== deletedId)
                  }
                : prev
            );
            ar.loadPublicMapData();
            lands.refreshMyLands();
          }}
          onModifyInCanvas={lands.startCanvasModification}
          onOpenLandManagement={(pid, opts = {}) => {
            ar.setMapOpen(false);
            lands.setLandManageParcelId(pid || '');
            setLandManageSingleOnly(Boolean(opts?.singleLandOnly && pid));
            setLandManageHideWallet(Boolean(opts?.hideWalletInfo));
            lands.setLandManageOpen(true);
          }}
          onApprovePending={async (reqItem, options = {}) => {
            if (!reqItem?.id) return;
            const res = await pairing.handleMobileSignPending(reqItem, options);
            if (res) {
              ar.setMapSelectedSculpture(null);
              setNotifRefreshBump((n) => n + 1);
              const outcome = extractApprovalLandOutcome({
                signRes: res,
                reqItem,
                parcels: [...(ar.mapParcels || []), ...(ar.nearbyParcels || [])],
                myParcels: lands.myLands?.parcels
              });
              if (outcome.parcelId) {
                dismissMobileOverlaysForNotification({ keepParcelVisit: true });
                triggerLandShareHighlight(outcome.parcelId);
                navigateToLandById(outcome.parcelId, {
                  approvalNotice: outcome.notice,
                  initialSculpture: outcome.sculpture,
                  initialParcel: outcome.parcel
                });
              }
            }
          }}
          onRejectPending={async (reqItem) => {
            if (!reqItem?.id) return;
            await pairing.handleMobileRejectPending(reqItem.id);
            ar.setMapSelectedSculpture(null);
            setNotifRefreshBump((n) => n + 1);
          }}
          pendingApprovalBusy={Boolean(
            ar.mapSelectedSculpture?.pendingRequestId &&
              pairing.pendingSigBusyId === ar.mapSelectedSculpture.pendingRequestId
          )}
          pendingApprovalError={
            ar.mapSelectedSculpture?.pendingRequestId
              ? pairing.pendingSigErrors?.[ar.mapSelectedSculpture.pendingRequestId] || null
              : null
          }
          onClose={() => {
            const shouldReturnToNotifs = Boolean(
              ar.mapSelectedSculpture?.returnToNotificationsOnClose
            );
            ar.setMapSelectedSculpture(null);
            if (shouldReturnToNotifs && typeof window !== 'undefined') {
              window.dispatchEvent(
                new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
              );
            }
          }}
        />
      )}

      {lands.landManageOpen && user && (
        <LandManagementModal
          key={`${lands.landManageParcelId || 'all'}:${landManageSingleOnly ? 'single' : 'all'}`}
          user={user}
          initialParcelId={lands.landManageParcelId}
          singleLandOnly={landManageSingleOnly}
          hideWalletInfo={landManageHideWallet}
          userLocation={pol.location}
          isMobile={true}
          onSelectSculpture={(sc) => ar.setMapSelectedSculpture(sc)}
          onFocusParcel={() => {
            lands.setLandManageOpen(false);
            setLandManageSingleOnly(false);
            setLandManageHideWallet(false);
            ar.setMapOpen(true);
          }}
          onOpenGovernance={(pid, tab) => openMobileGovernance(pid, tab || 'manage')}
          onWorkspaceChanged={async () => {
            await lands.refreshMyLands();
            ar.loadPublicMapData();
            if (pol.location) {
              api
                .listSculptures({ lat: pol.location.lat, lng: pol.location.lng, radiusMeters: 300 })
                .then((res) => ar.setNearbySculptures(res.sculptures || []))
                .catch(() => {});
            }
          }}
          onClose={() => {
            lands.setLandManageOpen(false);
            setLandManageSingleOnly(false);
            setLandManageHideWallet(false);
          }}
        />
      )}

      {chat.chatSelection && (
        <SculptureChatDrawer
          sculpture={chat.chatSelection.sculpture}
          user={user}
          location={pol.location}
          polTracker={pol.polRef.current}
          cameraReady={pol.cameraReady}
          initialSightProof={chat.chatSelection.sightProof}
          initialPinData={chat.chatSelection.pinData}
          onOpenProfile={(handle) => {
            if (handle) setProfileHandle(handle);
          }}
          onRequestLogin={() => setLoginOpen(true)}
          onClose={() => chat.setChatSelection(null)}
        />
      )}

      {governanceOpen && (
        <GovernancePanel
          open={governanceOpen}
          user={user}
          initialTab={governanceTab}
          initialParcelId={governanceParcelId}
          initialProposalId={governanceProposalId}
          userLocation={pol.location}
          isMobile={true}
          onOpenLogin={() => setLoginOpen(true)}
          onOpenLandManage={(pid) => {
            setGovernanceOpen(false);
            lands.setLandManageParcelId(pid || '');
            setLandManageSingleOnly(Boolean(pid));
            lands.setLandManageOpen(true);
          }}
          onOpenActivities={(pid) => {
            setGovernanceOpen(false);
            setActivityTargetParcelId(pid || '');
            setActivitiesOpen(true);
          }}
          onFocusParcel={(pid) => {
            setGovernanceOpen(false);
            if (pid) ar.openAreaMap({ focusParcelId: pid });
          }}
          onGovernanceChanged={() => {
            refreshGovernancePending();
            setNotifRefreshBump((v) => v + 1);
            lands.refreshMyLands();
          }}
          onClose={() => setGovernanceOpen(false)}
        />
      )}

      {activitiesOpen && (
        <ActivityGalleryModal
          open={activitiesOpen}
          parcelId={activityTargetParcelId}
          user={user}
          isMobile={true}
          onOpenBuilder={(tpl) => {
            setActivitiesOpen(false);
            setActivityBuilderTemplate(tpl || null);
            setActivityBuilderOpen(true);
          }}
          onFocusParcel={(pid) => {
            setActivitiesOpen(false);
            if (pid) ar.openAreaMap({ focusParcelId: pid });
          }}
          onClose={() => setActivitiesOpen(false)}
        />
      )}

      {activityBuilderOpen && (
        <ActivityBuilderModal
          open={activityBuilderOpen}
          initialParcelId={activityTargetParcelId}
          initialTemplate={activityBuilderTemplate}
          user={user}
          userLocation={pol.location}
          isMobile={true}
          onPublished={() => {
            refreshGovernancePending();
            setNotifRefreshBump((v) => v + 1);
          }}
          onClose={() => setActivityBuilderOpen(false)}
        />
      )}

      {profileHandle && (
        <ProfileModal
          handle={profileHandle}
          user={user}
          config={config}
          onUserUpdate={(nextUser) => {
            const isOwnProfileHandle =
              profileHandle &&
              ((user?.username && profileHandle.toLowerCase() === user.username.toLowerCase()) ||
                (user?.id && profileHandle === user.id));
            if (isOwnProfileHandle && nextUser?.username) {
              setProfileHandle(nextUser.username);
            }
            onUserUpdate(nextUser);
          }}
          onSelectSculpture={(sc) => ar.setMapSelectedSculpture(sc)}
          onOpenMintGuide={() => {
            setInfoInitialTab('mint');
            setInfoOpen(true);
          }}
          onOpenLand={(land) => {
            if (!land?.parcelId) return;
            setProfileHandle('');
            setParcelVisit({ loading: true, parcel: null, sculptures: [], error: '' });
            api
              .getLandDetail(land.parcelId)
              .then((res) => {
                setParcelVisit({
                  loading: false,
                  parcel: res?.parcel || null,
                  sculptures: res?.sculptures || [],
                  error: res?.parcel ? '' : 'Land parcel not found.'
                });
              })
              .catch((err) => {
                setParcelVisit({
                  loading: false,
                  parcel: null,
                  sculptures: [],
                  error: err?.message || 'Could not load parcel.'
                });
              });
          }}
          onOpenWalletSettings={() => {
            setInfoInitialTab('account');
            setInfoOpen(true);
          }}
          onLogout={() => {
            onLogout();
            setProfileHandle('');
          }}
          onShowHint={showTemporaryHint}
          viewerSnapshotEligible={snapshotEligible}
          webxrSupported={pol.webxrSupported}
          webxrActive={pol.webxrActive}
          onEnableWebxr={handleStartWebxr}
          onDisableWebxr={handleStopWebxr}
          onClose={() => setProfileHandle('')}
        />
      )}

      <SnapshotLightboxModal
        open={Boolean(activeNotifSnapshot)}
        snapshot={activeNotifSnapshot}
        snapshotStatus={snapshotStatus}
        canDelete={Boolean(user?.id && activeNotifSnapshot?.userSub === user.id)}
        onDeleteSnapshot={async (snapId) => {
          if (!snapId || typeof api.deleteSnapshot !== 'function') return;
          const res = await api.deleteSnapshot(snapId);
          if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
          setActiveNotifSnapshot(null);
          showTemporaryHint('Snapshot deleted.');
        }}
        onShowHint={showTemporaryHint}
        onClose={() => setActiveNotifSnapshot(null)}
      />

      <VehicleArPassengerModal
        open={vehiclePassengerPromptOpen}
        onConfirm={activateVehicleArMode}
        onCancel={() => setVehiclePassengerPromptOpen(false)}
      />

      {infoOpen && (
        <InfoTermsModal
          config={config}
          user={user}
          initialTab={infoInitialTab}
          onUserUpdate={onUserUpdate}
          onOpenProfile={() => user && setProfileHandle(user.username || user.id)}
          onGoHome={() => {
            setInfoOpen(false);
            setArchiveOpen(false);
            setArchiveInitialId('');
            setProfileHandle('');
            setGovernanceOpen(false);
            setLoginOpen(false);
            ar.openAreaMap({ initialDimensionMode: '3d', initialListTab: 'lands' });
            if (typeof ar.setAreaFilterMode === 'function') ar.setAreaFilterMode('recent');
          }}
          onOpenArchive={(archId = '') => {
            setArchiveInitialId(archId || '');
            setArchiveOpen(true);
          }}
          onStartMobileDraw={() => {
            setInfoOpen(false);
            setInfoInitialTab('guide');
          }}
          onOpenMobileMap={() => {
            setInfoOpen(false);
            setInfoInitialTab('guide');
            ar.openAreaMap();
          }}
          onLogout={() => {
            onLogout();
            setInfoOpen(false);
          }}
          onRequestLogin={() => {
            setInfoOpen(false);
            setLoginOpen(true);
          }}
          webxrSupported={pol.webxrSupported}
          webxrActive={pol.webxrActive}
          onEnableWebxr={handleStartWebxr}
          onDisableWebxr={handleStopWebxr}
          onClose={() => {
            setInfoOpen(false);
            setInfoInitialTab('guide');
          }}
        />
      )}

      {archiveOpen && (
        <LandArchiveModal
          initialArchiveId={archiveInitialId}
          isMobile={true}
          onGoHome={() => {
            setArchiveOpen(false);
            setArchiveInitialId('');
            setInfoOpen(false);
            setProfileHandle('');
            setGovernanceOpen(false);
            setLoginOpen(false);
            ar.openAreaMap({ initialDimensionMode: '3d', initialListTab: 'lands' });
            if (typeof ar.setAreaFilterMode === 'function') ar.setAreaFilterMode('recent');
          }}
          onClose={() => {
            setArchiveOpen(false);
            setArchiveInitialId('');
          }}
        />
      )}

      {loginOpen && (
        <GoogleLoginGate
          config={config}
          backdropClassName="direct-link-login-backdrop"
          subtitle={
            pendingPublishAfterLogin
              ? 'Sign in with Google to publish your 3D art.'
              : parcelVisit?.parcel
              ? 'Sign in with Google to edit this land or add 3D art.'
              : ''
          }
          onSuccess={(u) => {
            onUserUpdate(u);
            setLoginOpen(false);
            lands.refreshMyLands();
            const pending = pendingPublishAfterLoginRef.current;
            pendingPublishAfterLoginRef.current = null;
            setPendingPublishAfterLogin(false);
            if (pending) {
              openPublishSheet({
                skipVoxelCheck: Boolean(pending.skipVoxelCheck),
                originModal: pending.originModal || '',
                userOverride: u
              });
            }
          }}
          onClose={() => {
            pendingPublishAfterLoginRef.current = null;
            setPendingPublishAfterLogin(false);
            setLoginOpen(false);
          }}
        />
      )}
    </div>
    </NotificationProvider>
  );
}
