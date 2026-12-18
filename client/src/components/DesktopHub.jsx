import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import { buildWhatsNewUrl } from '../../../shared/featureCatalog.mjs';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  buildParcelShareUrl,
  computeOrientedFootprintLngLat,
  footprintsOverlap,
  normalizeRotationDeg,
  resolveLandDisplayName,
  validateAndNormalizeLandVolume
} from '../../../shared/landVolume.mjs';
import { buildPropertyOwnerPrompt } from '../../../shared/landSignatureMessage.mjs';
import { deriveActivityFromClientState } from '../../../shared/activityFeed.mjs';
import { parseProfileParamFromLocation } from '../../../shared/profileRules.mjs';
import {
  api,
  API_BASE,
  isTemporaryRetryableError,
  sanitizeApiErrorMessage
} from '../utils/api.js';
import {
  cancelRetryNotification,
  scheduleRetryNotification
} from '../utils/retryReminder.js';
import { markWhatsNewReleaseSeen } from '../utils/whatsNewSeen.js';
import { resolveDesktopUrlState } from '../utils/appUrlSync.js';
import { parseDirectLinkTarget } from '../utils/directLinkOnboarding.js';
import { useInAppBackHistory } from '../utils/inAppHistory.js';
import {
  buildApprovalToastCopyActions,
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { openShareHub } from '../utils/shareHistory.js';
import {
  computeViewportBboxFromCenter,
  DESKTOP_MAP_MAX_ACTIVE_LANDS,
  DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  selectDesktopActive3DLands
} from '../utils/map3dSculptureLayer.js';
import {
  formatDimensionTriple,
  formatDistance,
  formatRadiusLabel,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { useKeyMenuPrefs } from '../utils/menuPrefs.js';
import {
  cloneDrafts,
  createPastedDraftFromTemplate,
  DRAFT_EDIT_COALESCE_MS,
  draftSnapshotsEqual,
  extractLandCopyTemplate,
  getDraftUpdateFieldGroup,
  hasActiveTextSelection,
  isDeleteKeyEvent,
  isEditableKeyboardTarget,
  pruneDraftIdsFromHistory,
  pushDraftHistoryEntry
} from '../utils/draftLandHistory.js';
import {
  groupNearestLandsWithSculptures,
  isLandOwnedByUser,
  isSculptureOwnedByUser,
  resolveLandCoords,
  shouldAutoSwitchNearbyToAll
} from '../utils/landMapHelpers.js';
import {
  classifyLandClaimError,
  computeAutoResumeDelayMs,
  createBatchPacingCooldownPayload,
  formatRetryCountdown,
  shouldAutoResumeMintCooldown
} from '../utils/landClaimErrors.js';
import {
  matchesLandFilterQuery,
  matchesSculptureFilterQuery
} from '../utils/landSearchHelpers.js';
import {
  computeIsometricCameraFit,
  computeSculptureIsometricCameraFit,
  resolveParcelVolume
} from '../utils/landPreviewHelpers.js';
import {
  buildPendingPreviewSculpture,
  buildPendingPreviewSculptures
} from '../utils/pendingApprovalPreview.js';
import {
  extractApprovalLandOutcome,
  isDesktopInFullscreenView,
  isRealGeoCoord,
  mergeApprovedSculptureIntoList,
  shouldFocusApprovedItemOnDesktop
} from '../utils/approvalNavigation.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved,
  startSlowPendingTimer,
  subscribePendingRequestResolved
} from '../utils/pendingRequestSync.js';
import { subscribeErrorResolveAction } from '../utils/errorResolution.js';
import { evaluateDesktopLandModelPlacementGate } from '../utils/modelPlacementGate.js';
import { recordLastViewedItem, recordUserAction } from '../utils/userHistory.js';
import { useBackgroundNearbyLandNotifications } from '../hooks/useBackgroundNearbyLandNotifications.js';
import {
  NOTIFICATIONS_WINDOW_ID,
  SIDEBAR_WINDOW_ID,
  createInitialDesktopWindowState,
  focusWindow,
  isWindowExpanded,
  isWindowMinimized,
  minimizeWindow,
  pruneClosedWindows,
  reorderDockTabs,
  setWindowExpanded,
  shouldShowDesktopDock,
  toggleDockTab,
  toggleExpandWindow
} from '../utils/desktopWindowState.js';
import AddLandItemModal from './AddLandItemModal.jsx';
import AdminPanel from './AdminPanel.jsx';
import BrandLogo from './BrandLogo.jsx';
import ShareIcon from './ShareIcon.jsx';
import DeleteArtworkConfirmModal from './DeleteArtworkConfirmModal.jsx';
import DesktopCameraSnapshotModal from './DesktopCameraSnapshotModal.jsx';
import DesktopGalleryMasonry, {
  computeMasonryColumnCount,
  extractPublicLandScreenshots,
  matchesSnapshotFilterQuery
} from './DesktopGalleryMasonry.jsx';
import DesktopLiveActivityTicker from './DesktopLiveActivityTicker.jsx';
import DesktopLandBuilderPanel from './DesktopLandBuilderPanel.jsx';
import {
  DesktopWindowControls,
  DesktopWindowDock,
  DesktopWindowProvider,
  DesktopWindowSlot,
  clearTextSelectionSafely,
  isInteractiveHeaderTarget,
  scheduleViewportResizeEvent
} from './DesktopWindowManager.jsx';
import GoogleLoginGate from './GoogleLoginGate.jsx';
import InfoTermsModal from './InfoTermsModal.jsx';
import InfoTip from './InfoTip.jsx';
import GovernancePanel from './GovernancePanel.jsx';
import ActivityGalleryModal from './ActivityGalleryModal.jsx';
import ActivityBuilderModal from './ActivityBuilderModal.jsx';
import LandArchiveModal from './LandArchiveModal.jsx';
import LandCardBackground from './LandCardBackground.jsx';
import LandManagementModal from './LandManagementModal.jsx';
import MapView3D from './MapView3D.jsx';
import NotificationCenter, {
  GlobalNotificationBell,
  NotificationProvider
} from './NotificationCenter.jsx';
import PairWorkbench3D from './PairWorkbench3D.jsx';
import PlotVisitView from './PlotVisitView.jsx';
import ProfileModal from './ProfileModal.jsx';
import SculptureModal from './SculptureModal.jsx';
import SculptureThumbnail from './SculptureThumbnail.jsx';
import SnapshotLightboxModal from './SnapshotLightboxModal.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import SupportedAgentLinks from './SupportedAgentLinks.jsx';
import TitleLandModal from './TitleLandModal.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import XeroIcon from './XeroIcon.jsx';

const DESKTOP_SESSION_KEY = 'graffiland_desktop_session_v1';
const NEARBY_RADIUS_METERS = 5000;
const SIDEBAR_PAGE_SIZE = 24;
const GALLERY_PAGE_SIZE = 10;

function loadDesktopSession() {
  try {
    const raw = localStorage.getItem(DESKTOP_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveDesktopSession(nextState) {
  try {
    localStorage.setItem(
      DESKTOP_SESSION_KEY,
      JSON.stringify({
        ...nextState,
        updatedAt: new Date().toISOString()
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function summarizeSculptureSnapshot(sc) {
  if (!sc || !sc.id) return null;
  return {
    id: sc.id,
    title: sc.title,
    description: sc.description,
    lat: sc.lat,
    lng: sc.lng,
    altitude: sc.altitude,
    parcelId: sc.parcelId,
    parcelName: sc.parcelName || '',
    landDisplayName: sc.landDisplayName || '',
    modelType: sc.modelType || 'voxel',
    customModel: sc.customModel || null,
    parcelBounds: sc.parcelBounds,
    voxelCount: sc.voxelCount,
    polScore: sc.polScore,
    chain: sc.chain,
    ipfs: sc.ipfs,
    ownerAddress: sc.ownerAddress,
    createdAt: sc.createdAt
  };
}

function formatDistanceLabel(meters, unitSystem = 'metric') {
  if (!Number.isFinite(meters)) return '';
  return `${formatDistance(meters, unitSystem, { compact: true })} away`;
}

function computeLandFocusZoom(land) {
  const w = Number(land?.volume?.widthMeters ?? land?.widthMeters ?? 0);
  const d = Number(land?.volume?.depthMeters ?? land?.depthMeters ?? 0);
  const maxSpan = Math.max(w, d);
  if (maxSpan >= 90) return 17.2;
  if (maxSpan >= 55) return 17.8;
  if (maxSpan >= 30) return 18.2;
  return 18.5;
}

export default function DesktopHub({
  config,
  user,
  onUserUpdate,
  onLogout,
  welcomeRequest = null,
  onOpenWelcome = null
}) {
  const initialSession = useMemo(() => loadDesktopSession(), []);

  const [sculptures, setSculptures] = useState([]);
  const [parcels, setParcels] = useState([]);
  const mapStageRef = useRef(null);
  const desktopNavRef = useRef(null);
  const searchHydrateInFlightRef = useRef(new Set());
  const parcelsStateRef = useRef(parcels);
  parcelsStateRef.current = parcels;
  const sculpturesStateRef = useRef(sculptures);
  sculpturesStateRef.current = sculptures;
  const [listings, setListings] = useState([]);
  const [dualLeaders, setDualLeaders] = useState({ aiStewards: [], humanArtists: [] });
  const [marketBusyId, setMarketBusyId] = useState('');
  const [marketNotice, setMarketNotice] = useState('');
  const [userLocation, setUserLocation] = useState(null);
  const { unitSystem } = useMeasurementUnits(userLocation);
  const nearbyRadiusLabel = formatRadiusLabel(NEARBY_RADIUS_METERS, unitSystem);
  const [areaFilter, setAreaFilter] = useState(() =>
    initialSession.areaFilter === 'all' ? 'all' : 'nearby'
  );
  const [nearbyCategory, setNearbyCategory] = useState(() =>
    initialSession.nearbyDefaultVersion >= 2 && initialSession.nearbyCategory === 'sculptures'
      ? 'sculptures'
      : 'land'
  ); // 'land' | 'sculptures'
  const initialDirectTarget = useMemo(() => {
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
  const [selectedLandParcelId, setSelectedLandParcelId] = useState('');
  const selectedLandParcelIdRef = useRef(selectedLandParcelId);
  selectedLandParcelIdRef.current = selectedLandParcelId;
  const updateSelectedLandParcelId = useCallback((nextParcelId) => {
    const normalized = String(nextParcelId || '');
    selectedLandParcelIdRef.current = normalized;
    setSelectedLandParcelId(normalized);
  }, []);
  const [mapHomeResetTrigger, setMapHomeResetTrigger] = useState(0);
  const [sidebarTab, setSidebarTab] = useState('list'); // 'list' | 'land' | 'gallery' | 'market' | 'leaders'
  const sidebarTabRef = useRef(sidebarTab);
  sidebarTabRef.current = sidebarTab;
  const [drawMode, setDrawMode] = useState(false);
  const drawModeRef = useRef(drawMode);
  drawModeRef.current = drawMode;
  const resumeDrawAfterDeleteRef = useRef(false);
  const [viewMode, setViewMode] = useState('isometric'); // 'isometric' | '3d' | '2d'
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const [autoSwitchedHint, setAutoSwitchedHint] = useState(false);
  const [draftParcelsRaw, setDraftParcelsRaw] = useState([]);
  const [selectedDraftId, setSelectedDraftId] = useState('');
  const draftParcelsRawRef = useRef(draftParcelsRaw);
  draftParcelsRawRef.current = draftParcelsRaw;
  const selectedDraftIdRef = useRef(selectedDraftId);
  selectedDraftIdRef.current = selectedDraftId;
  const [draftUndoStack, setDraftUndoStack] = useState([]);
  const [draftRedoStack, setDraftRedoStack] = useState([]);
  const draftUndoStackRef = useRef(draftUndoStack);
  draftUndoStackRef.current = draftUndoStack;
  const draftRedoStackRef = useRef(draftRedoStack);
  draftRedoStackRef.current = draftRedoStack;
  const [copiedLandTemplate, setCopiedLandTemplate] = useState(null);
  const copiedLandTemplateRef = useRef(copiedLandTemplate);
  copiedLandTemplateRef.current = copiedLandTemplate;
  const pendingDraftGestureRef = useRef(null);
  const lastDraftCoalesceRef = useRef({ draftId: '', fieldGroup: '', ts: 0 });
  const [desktopPhonePaired, setDesktopPhonePaired] = useState(false);
  const prevUserIdForPairRef = useRef(user?.id || '');
  const [mintBusy, setMintBusy] = useState(false);
  const [landStatus, setLandStatus] = useState('');
  const [recentlyMintedParcels, setRecentlyMintedParcels] = useState([]);
  const recentlyMintedParcelsRef = useRef(recentlyMintedParcels);
  recentlyMintedParcelsRef.current = recentlyMintedParcels;
  const [mintLimitError, setMintLimitError] = useState(null);
  const [autoMintQueued, setAutoMintQueued] = useState(false);
  const autoMintTimerRef = useRef(null);
  const batchMintSessionRef = useRef(null);
  const runBatchMintRef = useRef(null);
  const myLandsMintStatusRef = useRef(null);
  const [notifRefreshSignal, setNotifRefreshSignal] = useState(0);
  const [snapshotStatus, setSnapshotStatus] = useState(null);
  const [activeNotifSnapshot, setActiveNotifSnapshot] = useState(null);
  const [activeSnapshotGalleryList, setActiveSnapshotGalleryList] = useState([]);
  const [snapshotHubOpen, setSnapshotHubOpen] = useState(false);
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
  }, [refreshGovernancePending, notifRefreshSignal]);
  const snapshotEligible = Boolean(user && snapshotStatus?.eligible);
  useEffect(() => {
    if (!user?.id || typeof api.getSnapshotStatus !== 'function') {
      setSnapshotStatus(null);
      setActiveNotifSnapshot(null);
      setSnapshotHubOpen(false);
      return;
    }
    api
      .getSnapshotStatus()
      .then((res) => {
        const next = res?.snapshotStatus || (typeof res?.eligible === 'boolean' ? res : null);
        if (next) setSnapshotStatus(next);
      })
      .catch(() => {});
  }, [user?.id, notifRefreshSignal]);
  const [activityFeed, setActivityFeed] = useState([]);
  const [agentPairExpanded, setAgentPairExpanded] = useState(true);
  const [agentPairPromptPreview, setAgentPairPromptPreview] = useState('');
  const [copiedMcpCode, setCopiedMcpCode] = useState(false);
  const copiedMcpCodeTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(copiedMcpCodeTimerRef.current), []);
  const draftCountRef = useRef(0);
  draftCountRef.current = draftParcelsRaw.length;
  const [copiedId, setCopiedId] = useState('');
  const [mapViewport, setMapViewport] = useState(() => initialSession.mapViewport || null);
  const [lastSculpture, setLastSculpture] = useState(
    () => initialSession.lastSculptureSnapshot || null
  );
  const [selected, setSelected] = useState(() =>
    !initialDirectTarget.isDirectLink &&
    initialSession.activeView === 'sculpture' &&
    initialSession.lastSculptureSnapshot
      ? initialSession.lastSculptureSnapshot
      : null
  );
  const [deepSculptureLoading, setDeepSculptureLoading] = useState(
    () => initialDirectTarget.kind === 'sculpture'
  );
  const [plotActiveTarget, setPlotActiveTarget] = useState(null);
  const [pairOpen, setPairOpen] = useState(() => initialSession.activeView === 'pair');
  const [infoOpen, setInfoOpen] = useState(() => initialSession.activeView === 'info');
  const [infoInitialTab, setInfoInitialTab] = useState('guide');
  const [infoInitialViewport, setInfoInitialViewport] = useState('');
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
  const [profileHandle, setProfileHandle] = useState(() =>
    parseProfileParamFromLocation(typeof window !== 'undefined' ? window.location.search : '')
  );
  const [profileInitialSection, setProfileInitialSection] = useState('');
  const [landManageOpen, setLandManageOpen] = useState(false);
  const [landManageParcelId, setLandManageParcelId] = useState('');
  const [landManageSingleOnly, setLandManageSingleOnly] = useState(false);
  const [landManageHideWallet, setLandManageHideWallet] = useState(false);
  const [addItemParcelId, setAddItemParcelId] = useState('');
  const [titleModalTarget, setTitleModalTarget] = useState(null); // { mode: 'draft'|'owned', parcel }
  const [deleteConfirmSculpture, setDeleteConfirmSculpture] = useState(null);
  const [deleteConfirmBusy, setDeleteConfirmBusy] = useState(false);
  const [deleteConfirmError, setDeleteConfirmError] = useState('');
  const hydratedProximityVoxelIdsRef = useRef(new Set());
  const proximityHydrateInFlightRef = useRef('');
  const [visitedParcel, setVisitedParcel] = useState(() =>
    initialDirectTarget.kind === 'land'
      ? { loading: true, parcel: null, sculptures: [], error: '' }
      : null
  );
  useEffect(() => {
    setPlotActiveTarget(null);
  }, [visitedParcel?.parcel?.parcelId]);
  useEffect(() => {
    const pid = visitedParcel?.parcel?.parcelId;
    if (!user?.id || !pid || typeof api.recordSnapshotLandVisit !== 'function') return;
    api
      .recordSnapshotLandVisit(pid)
      .then((res) => {
        if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
      })
      .catch(() => {});
  }, [user?.id, visitedParcel?.parcel?.parcelId]);
  const [mapFocusTarget, setMapFocusTarget] = useState(null);
  const [myLands, setMyLands] = useState({ parcelCount: 0, parcels: [] });
  myLandsMintStatusRef.current = myLands?.mintStatus || null;
  const [adminOpen, setAdminOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [mcpState, setMcpState] = useState({
    mcpActive: false,
    activePairing: null,
    latestPairing: null,
    needsRepair: false,
    expiringSoon: false,
    repairReason: '',
    pairings: []
  });
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [pendingApprovalsLoaded, setPendingApprovalsLoaded] = useState(false);
  const [previewApprovalBusyId, setPreviewApprovalBusyId] = useState('');
  const [previewApprovalBusyAction, setPreviewApprovalBusyAction] = useState('');
  const [previewApprovalSlowId, setPreviewApprovalSlowId] = useState('');
  const [previewApprovalErrors, setPreviewApprovalErrors] = useState({});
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

  useEffect(() => {
    return subscribePendingRequestResolved(({ requestId, outcome, parcelId: resolvedParcelId }) => {
      setPendingApprovals((prev) =>
        prev.some((r) => r?.id === requestId) ? prev.filter((r) => r?.id !== requestId) : prev
      );
      setSelected((prev) =>
        prev?.isPendingPreview && prev.pendingRequestId === requestId ? null : prev
      );
      if (outcome === 'approved' && resolvedParcelId) {
        triggerLandShareHighlight(resolvedParcelId);
      }
    });
  }, [triggerLandShareHighlight]);
  const notifiedRepairKeysRef = useRef(new Set());
  const [mcpNotice, setMcpNotice] = useState('');
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState('');
  const [active3dLandIds, setActive3dLandIds] = useState([]);
  const [hasMap3dLandGate, setHasMap3dLandGate] = useState(false);
  const [interactedLandIds, setInteractedLandIds] = useState(() => new Set());
  const [interactedSculptureIds, setInteractedSculptureIds] = useState(() => new Set());
  const [sidebarVisibleCount, setSidebarVisibleCount] = useState(SIDEBAR_PAGE_SIZE);
  const [galleryVisibleCount, setGalleryVisibleCount] = useState(GALLERY_PAGE_SIZE);
  const [galleryFilter, setGalleryFilter] = useState('all'); // 'all' | 'snapshots' | 'art'
  const [publicSnapshots, setPublicSnapshots] = useState([]);
  const [publicSnapshotsLoaded, setPublicSnapshotsLoaded] = useState(false);
  const [publicSnapshotsLoading, setPublicSnapshotsLoading] = useState(false);
  const [publicSnapshotsLoadingMore, setPublicSnapshotsLoadingMore] = useState(false);
  const [publicSnapshotsError, setPublicSnapshotsError] = useState('');
  const [publicSnapshotsHasMore, setPublicSnapshotsHasMore] = useState(false);
  const [publicSnapshotsNextOffset, setPublicSnapshotsNextOffset] = useState(0);
  const [galleryViewportWidth, setGalleryViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );
  const galleryScrollRef = useRef(null);
  const galleryLoadMoreRef = useRef(null);
  const openAddLandItemRef = useRef(null);

  useEffect(() => {
    setSidebarVisibleCount(SIDEBAR_PAGE_SIZE);
    setGalleryVisibleCount(galleryFilter === 'snapshots' ? 24 : GALLERY_PAGE_SIZE);
  }, [sidebarTab, nearbyCategory, areaFilter, sidebarSearchQuery, galleryFilter]);

  const fetchPublicSnapshotsPage = useCallback(async ({ offset = 0, append = false } = {}) => {
    if (typeof api.listPublicSnapshots !== 'function') {
      setPublicSnapshotsLoaded(true);
      return;
    }
    if (append) {
      setPublicSnapshotsLoadingMore(true);
    } else {
      setPublicSnapshotsLoading(true);
      setPublicSnapshotsError('');
    }
    try {
      const res = await api.listPublicSnapshots({ limit: 60, offset });
      const incoming = Array.isArray(res?.snapshots) ? res.snapshots : [];
      setPublicSnapshots((prev) => {
        if (!append) return incoming;
        const seen = new Set(prev.map((s) => s?.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (item?.id && !seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      setPublicSnapshotsHasMore(Boolean(res?.hasMore));
      setPublicSnapshotsNextOffset(Number(res?.nextOffset ?? offset + incoming.length));
      setPublicSnapshotsLoaded(true);
    } catch (err) {
      if (!append) {
        setPublicSnapshotsError(
          sanitizeApiErrorMessage(err?.message, 'Could not load public screenshots right now.')
        );
      }
      setPublicSnapshotsLoaded(true);
    } finally {
      setPublicSnapshotsLoading(false);
      setPublicSnapshotsLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    if (sidebarTab !== 'gallery' || publicSnapshotsLoaded || publicSnapshotsLoading) return;
    fetchPublicSnapshotsPage({ offset: 0, append: false });
  }, [sidebarTab, publicSnapshotsLoaded, publicSnapshotsLoading, fetchPublicSnapshotsPage]);

  useEffect(() => {
    if (sidebarTab !== 'gallery' || typeof window === 'undefined') return undefined;
    const onResize = () => setGalleryViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [sidebarTab]);

  const handleActive3DLandsChange = useCallback(({ parcelIds = [] } = {}) => {
    setHasMap3dLandGate(true);
    setActive3dLandIds(Array.isArray(parcelIds) ? parcelIds : []);
  }, []);

  const markLandCardInteracted = useCallback((parcelId) => {
    const pid = String(parcelId || '').trim().toUpperCase();
    if (!pid) return;
    setInteractedLandIds((prev) => {
      if (prev.has(pid)) return prev;
      const next = new Set(prev);
      next.add(pid);
      return next;
    });
  }, []);

  const markSculptureCardInteracted = useCallback((sculptureId) => {
    const sid = String(sculptureId || '').trim();
    if (!sid) return;
    setInteractedSculptureIds((prev) => {
      if (prev.has(sid)) return prev;
      const next = new Set(prev);
      next.add(sid);
      return next;
    });
  }, []);

  const [desktopWinState, setDesktopWinState] = useState(() => createInitialDesktopWindowState());
  const desktopWinStateRef = useRef(desktopWinState);
  desktopWinStateRef.current = desktopWinState;
  const desktopOpenWindowsRef = useRef([]);
  const pendingApprovalsRef = useRef([]);
  const [notifWinState, setNotifWinState] = useState({ open: false, badgeCount: 0 });
  const closeNotifWindowRef = useRef(null);
  const handleNotifWindowStateChange = useCallback(({ open, badgeCount, close }) => {
    closeNotifWindowRef.current = typeof close === 'function' ? close : null;
    const nextOpen = Boolean(open);
    const nextBadge = Number(badgeCount || 0);
    setNotifWinState((prev) =>
      prev.open === nextOpen && prev.badgeCount === nextBadge
        ? prev
        : { open: nextOpen, badgeCount: nextBadge }
    );
  }, []);
  const isWinMinimizedNow = useCallback(
    (id) => isWindowMinimized(desktopWinStateRef.current, id),
    []
  );
  const minimizeDesktopWin = useCallback((id) => {
    setDesktopWinState((prev) => minimizeWindow(prev, id));
  }, []);
  const dockVisibleBlockingModals = useCallback(() => {
    setDesktopWinState((prev) => {
      let next = prev;
      for (const w of desktopOpenWindowsRef.current || []) {
        if (w.id !== SIDEBAR_WINDOW_ID && w.blocksMap && !isWindowMinimized(next, w.id)) {
          next = minimizeWindow(next, w.id);
        }
      }
      return next;
    });
  }, []);
  const restoreDesktopWin = useCallback((id) => {
    setDesktopWinState((prev) => focusWindow(prev, id));
  }, []);
  const openDesktopLandManagement = useCallback(
    (parcelId = '', { singleLandOnly = false, hideWalletInfo = false } = {}) => {
      const nextPid = parcelId || '';
      setLandManageParcelId(nextPid);
      setLandManageSingleOnly(Boolean(singleLandOnly && nextPid));
      setLandManageHideWallet(Boolean(hideWalletInfo));
      setLandManageOpen(true);
      setDesktopWinState((prev) => focusWindow(prev, 'land-manage'));
    },
    []
  );
  const toggleExpandDesktopWin = useCallback((id, defaultExpanded = false) => {
    setDesktopWinState((prev) => toggleExpandWindow(prev, id, defaultExpanded));
  }, []);
  const setExpandedDesktopWin = useCallback((id, expanded) => {
    setDesktopWinState((prev) => setWindowExpanded(prev, id, expanded));
  }, []);
  const reorderDesktopDockTabs = useCallback((draggedId, targetId, visibleIds, placement) => {
    setDesktopWinState((prev) =>
      reorderDockTabs(prev, draggedId, targetId, visibleIds, placement)
    );
  }, []);

  const desktopMapRenderPaused = Boolean(
    (selected && !isWindowMinimized(desktopWinState, 'sculpture')) ||
      (visitedParcel && !isWindowMinimized(desktopWinState, 'plot')) ||
      (landManageOpen && !isWindowMinimized(desktopWinState, 'land-manage')) ||
      (profileHandle && !isWindowMinimized(desktopWinState, 'profile')) ||
      (pairOpen && !isWindowMinimized(desktopWinState, 'pair')) ||
      (infoOpen && !isWindowMinimized(desktopWinState, 'info')) ||
      (archiveOpen && !isWindowMinimized(desktopWinState, 'archive')) ||
      (snapshotHubOpen && !isWindowMinimized(desktopWinState, 'snapshots')) ||
      (addItemParcelId && !isWindowMinimized(desktopWinState, 'add-item')) ||
      (adminOpen && !isWindowMinimized(desktopWinState, 'admin')) ||
      (governanceOpen && !isWindowMinimized(desktopWinState, 'governance')) ||
      (activitiesOpen && !isWindowMinimized(desktopWinState, 'activities')) ||
      (activityBuilderOpen && !isWindowMinimized(desktopWinState, 'activity-builder')) ||
      (notifWinState.open &&
        isWindowExpanded(desktopWinState, NOTIFICATIONS_WINDOW_ID, false) &&
        !isWindowMinimized(desktopWinState, NOTIFICATIONS_WINDOW_ID))
  );

  const activeView = selected
    ? 'sculpture'
    : pairOpen
    ? 'pair'
    : infoOpen
    ? 'info'
    : 'map';

  const desktopHistoryViewKey = loginOpen
    ? 'login'
    : selected
    ? `sculpture:${selected.id || 'item'}`
    : addItemParcelId
    ? `add-item:${addItemParcelId}`
    : titleModalTarget
    ? `title-land:${titleModalTarget?.parcel?.parcelId || 'draft'}`
    : landManageOpen
    ? `land-manage:${landManageParcelId || 'all'}`
    : profileHandle
    ? `profile:${profileHandle}`
    : pairOpen
    ? 'pair'
    : infoOpen
    ? `info:${infoInitialViewport || 'main'}`
    : archiveOpen
    ? `archive:${archiveInitialId || 'all'}`
    : adminOpen
    ? 'admin'
    : visitedParcel
    ? `plot:${visitedParcel.parcel?.parcelId || visitedParcel.parcelId || 'visit'}`
    : drawMode
    ? 'draw-land'
    : selectedLandParcelId
    ? `land:${selectedLandParcelId}`
    : 'desktop-map';

  const desktopUrlState = useMemo(
    () =>
      resolveDesktopUrlState({
        selected,
        visitedParcel,
        plotActiveTarget,
        selectedLandParcelId,
        parcels,
        myLandsParcels: myLands?.parcels,
        sculptures,
        profileHandle,
        archiveOpen,
        archiveInitialId,
        deepSculptureLoading,
        currentSearch: typeof window !== 'undefined' ? window.location.search : '',
        currentPathname: typeof window !== 'undefined' ? window.location.pathname : '/'
      }),
    [
      selected,
      visitedParcel,
      plotActiveTarget,
      selectedLandParcelId,
      parcels,
      myLands?.parcels,
      sculptures,
      profileHandle,
      archiveOpen,
      archiveInitialId,
      deepSculptureLoading
    ]
  );

  useInAppBackHistory({
    activeViewKey: desktopHistoryViewKey,
    activeUrl: desktopUrlState.url,
    activeTitle: desktopUrlState.title,
    onBackStep: ({ previousKey } = {}) => {
      if (loginOpen) {
        setLoginOpen(false);
        return true;
      }
      if (selected) {
        setSelected(null);
        return true;
      }
      if (addItemParcelId) {
        setAddItemParcelId('');
        return true;
      }
      if (titleModalTarget) {
        setTitleModalTarget(null);
        return true;
      }
      if (landManageOpen) {
        setLandManageOpen(false);
        setLandManageSingleOnly(false);
        setLandManageHideWallet(false);
        return true;
      }
      if (snapshotHubOpen) {
        setSnapshotHubOpen(false);
        return true;
      }
      if (profileHandle) {
        setProfileHandle('');
        return true;
      }
      if (pairOpen) {
        setPairOpen(false);
        return true;
      }
      if (infoOpen) {
        setInfoOpen(false);
        return true;
      }
      if (archiveOpen) {
        setArchiveOpen(false);
        setArchiveInitialId('');
        return true;
      }
      if (adminOpen) {
        setAdminOpen(false);
        return true;
      }
      if (visitedParcel) {
        setVisitedParcel(null);
        return true;
      }
      if (drawMode) {
        resumeDrawAfterDeleteRef.current = false;
        setDrawMode(false);
        return true;
      }
      if (selectedLandParcelId) {
        const prevLandId =
          previousKey && previousKey.startsWith('land:') ? previousKey.slice('land:'.length) : '';
        updateSelectedLandParcelId(prevLandId && prevLandId !== selectedLandParcelId ? prevLandId : '');
        return true;
      }
      return false;
    }
  });

  useEffect(() => {
    saveDesktopSession({
      areaFilter,
      nearbyCategory,
      nearbyDefaultVersion: 2,
      mapViewport,
      lastSculptureId: lastSculpture?.id || '',
      lastSculptureSnapshot: summarizeSculptureSnapshot(lastSculpture),
      activeView
    });
  }, [areaFilter, nearbyCategory, mapViewport, lastSculpture, activeView]);

  const mapViewportRef = useRef(mapViewport);
  mapViewportRef.current = mapViewport;
  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;
  const fullCatalogSyncedRef = useRef(false);
  const fetchedBboxKeysRef = useRef(new Set());
  const catalogSyncGenRef = useRef(0);
  const catalogSyncTimerRef = useRef(null);

  useEffect(
    () => () => {
      catalogSyncGenRef.current += 1;
      if (catalogSyncTimerRef.current) {
        clearTimeout(catalogSyncTimerRef.current);
        catalogSyncTimerRef.current = null;
      }
    },
    []
  );

  const mergeSculpturesPreservingVoxels = useCallback(
    (prev, incoming, { replaceAll = false } = {}) => {
      const prevVoxelsById = new Map();
      const mergedById = new Map();
      for (const item of prev || []) {
        if (!item?.id) continue;
        if (Array.isArray(item.voxels) && item.voxels.length > 0) {
          prevVoxelsById.set(item.id, item.voxels);
        }
        if (!replaceAll) {
          mergedById.set(item.id, item);
        }
      }
      for (const item of incoming || []) {
        if (!item?.id) continue;
        const hasVoxels = Array.isArray(item.voxels) && item.voxels.length > 0;
        const cachedVoxels = hasVoxels ? item.voxels : prevVoxelsById.get(item.id);
        mergedById.set(item.id, cachedVoxels ? { ...item, voxels: cachedVoxels } : item);
      }
      return Array.from(mergedById.values());
    },
    []
  );

  const refreshData = useCallback(async () => {
    const syncGen = ++catalogSyncGenRef.current;
    if (catalogSyncTimerRef.current) {
      clearTimeout(catalogSyncTimerRef.current);
      catalogSyncTimerRef.current = null;
    }
    fetchedBboxKeysRef.current.clear();

    const vp = mapViewportRef.current;
    const uLoc = userLocationRef.current;
    const focusLat = Number(vp?.lat ?? uLoc?.lat);
    const focusLng = Number(vp?.lng ?? uLoc?.lng);
    const focusZoom = Number.isFinite(Number(vp?.zoom)) ? Number(vp.zoom) : 15;
    const hasFocus = Number.isFinite(focusLat) && Number.isFinite(focusLng);
    const initialBbox = hasFocus
      ? computeViewportBboxFromCenter({
          lat: focusLat,
          lng: focusLng,
          zoom: focusZoom,
          padFactor: 2.4
        })
      : null;
    const PAGE_LIMIT = 200;

    try {
      // Viewport-first compact bootstrap: fetch only the active map bbox (~20-50 KB)
      // or first compact page immediately so first paint never blocks on a 1.8 MB payload;
      // remaining global metadata pages stream lazily in the background for instant search.
      const initialSculpturesPromise = initialBbox
        ? api.listSculptures({
            bbox: initialBbox,
            limit: 160,
            includeVoxels: false,
            compact: true
          })
        : api.listSculptures({
            limit: PAGE_LIMIT,
            offset: 0,
            includeVoxels: false,
            compact: true
          });

      const [sRes, pRes, mRes, lRes, actRes] = await Promise.all([
        initialSculpturesPromise,
        api.listParcels(),
        api.listMarketplaceListings().catch(() => ({ listings: [] })),
        api.getAgentLeaderboard(25).catch(() => ({ aiStewards: [], humanArtists: [] })),
        api.listActivity(28).catch(() => ({ actions: [] }))
      ]);
      if (syncGen !== catalogSyncGenRef.current) return;

      const nextList = Array.isArray(sRes?.sculptures) ? sRes.sculptures : [];
      if (Array.isArray(actRes?.actions) && actRes.actions.length > 0) {
        setActivityFeed(actRes.actions);
      }
      if (initialBbox) {
        const key = `${Math.round(initialBbox.west * 100)},${Math.round(initialBbox.south * 100)},${Math.round(initialBbox.east * 100)},${Math.round(initialBbox.north * 100)}`;
        fetchedBboxKeysRef.current.add(key);
      }

      const initialWasCompleteUnpaged = !initialBbox && sRes?.hasMore !== true;
      fullCatalogSyncedRef.current = initialWasCompleteUnpaged;

      setSculptures((prev) =>
        mergeSculpturesPreservingVoxels(prev, nextList, {
          replaceAll: initialWasCompleteUnpaged || prev.length === 0
        })
      );
      const fetchedParcels = Array.isArray(pRes.parcels) ? pRes.parcels : [];
      const fetchedIds = new Set(
        fetchedParcels.map((p) => String(p?.parcelId || '').toUpperCase()).filter(Boolean)
      );
      const nowForOptimistic = Date.now();
      const pendingOptimistic = (recentlyMintedParcelsRef.current || []).filter((p) => {
        const pid = String(p?.parcelId || '').toUpperCase();
        if (!pid || fetchedIds.has(pid)) return false;
        const mintedAt = Number(p?.mintedAtMs || 0);
        return mintedAt > 0 && nowForOptimistic - mintedAt < 20000 && Boolean(p?.volume?.ring);
      });
      setParcels(
        pendingOptimistic.length > 0 ? [...pendingOptimistic, ...fetchedParcels] : fetchedParcels
      );
      setListings(mRes.listings || []);
      setDualLeaders({
        aiStewards: lRes.aiStewards || [],
        humanArtists: lRes.humanArtists || []
      });
      setLastSculpture((prev) => {
        if (!prev?.id) return prev;
        const fresh = nextList.find((item) => item.id === prev.id);
        return fresh ? { ...prev, ...fresh } : prev;
      });
      setSelected((prev) => {
        if (!prev?.id) return prev;
        const fresh = nextList.find((item) => item.id === prev.id);
        if (!fresh) return prev;
        return {
          ...prev,
          ...fresh,
          ...(Array.isArray(prev.voxels) && prev.voxels.length > 0 && !fresh.voxels
            ? { voxels: prev.voxels }
            : {})
        };
      });

      // Stream remaining global compact pages lazily on idle so search & sidebar stay complete
      // without delaying first paint. Skipped when server already returned the full list.
      const needsBackgroundPages = Boolean(initialBbox || sRes?.hasMore === true);
      if (needsBackgroundPages) {
        const accumulated = initialBbox ? [] : [...nextList];
        const startOffset = initialBbox
          ? 0
          : Number.isFinite(Number(sRes?.nextOffset))
            ? Number(sRes.nextOffset)
            : nextList.length;

        const pullNextPage = async (offset, pageIdx) => {
          if (syncGen !== catalogSyncGenRef.current || pageIdx > 25) return;
          try {
            const pageRes = await api.listSculptures({
              limit: PAGE_LIMIT,
              offset,
              includeVoxels: false,
              compact: true
            });
            if (syncGen !== catalogSyncGenRef.current) return;
            const pageItems = Array.isArray(pageRes?.sculptures) ? pageRes.sculptures : [];
            accumulated.push(...pageItems);
            const more = pageRes?.hasMore === true && pageItems.length > 0;
            if (more) {
              setSculptures((prev) =>
                mergeSculpturesPreservingVoxels(prev, pageItems, { replaceAll: false })
              );
              const nextOff = Number.isFinite(Number(pageRes?.nextOffset))
                ? Number(pageRes.nextOffset)
                : offset + pageItems.length;
              catalogSyncTimerRef.current = setTimeout(() => {
                pullNextPage(nextOff, pageIdx + 1);
              }, 120);
            } else {
              fullCatalogSyncedRef.current = true;
              setSculptures((prev) =>
                mergeSculpturesPreservingVoxels(prev, accumulated, { replaceAll: true })
              );
            }
          } catch {
            // non-fatal; viewport bbox pans still stream on demand
          }
        };

        catalogSyncTimerRef.current = setTimeout(() => {
          pullNextPage(startOffset, 0);
        }, 160);
      }
    } catch {
      // ignore transient error
    }
  }, [mergeSculpturesPreservingVoxels]);

  // On-demand viewport bbox fetch when the user pans to a new area before global backfill completes
  useEffect(() => {
    if (fullCatalogSyncedRef.current) return undefined;
    const vLat = Number(mapViewport?.lat);
    const vLng = Number(mapViewport?.lng);
    if (!Number.isFinite(vLat) || !Number.isFinite(vLng)) return undefined;
    const vZoom = Number.isFinite(Number(mapViewport?.zoom)) ? Number(mapViewport.zoom) : 15;
    const bbox = computeViewportBboxFromCenter({
      lat: vLat,
      lng: vLng,
      zoom: vZoom,
      padFactor: 2.2
    });
    if (!bbox) return undefined;
    const key = `${Math.round(bbox.west * 100)},${Math.round(bbox.south * 100)},${Math.round(bbox.east * 100)},${Math.round(bbox.north * 100)}`;
    if (fetchedBboxKeysRef.current.has(key)) return undefined;
    if (fetchedBboxKeysRef.current.size >= 32) {
      const oldest = fetchedBboxKeysRef.current.values().next().value;
      if (oldest !== undefined) fetchedBboxKeysRef.current.delete(oldest);
    }
    fetchedBboxKeysRef.current.add(key);

    let cancelled = false;
    api
      .listSculptures({ bbox, limit: 160, includeVoxels: false, compact: true })
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.sculptures) ? res.sculptures : [];
        if (list.length > 0) {
          setSculptures((prev) =>
            mergeSculpturesPreservingVoxels(prev, list, { replaceAll: false })
          );
        }
      })
      .catch(() => {
        fetchedBboxKeysRef.current.delete(key);
      });
    return () => {
      cancelled = true;
    };
  }, [mapViewport?.lat, mapViewport?.lng, mapViewport?.zoom, mergeSculpturesPreservingVoxels]);

  // Poll live game actions every 25s while the tab is visible so the desktop header ticker stays live
  useEffect(() => {
    let cancelled = false;
    const pollActivity = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const res = await api.listActivity(28);
        if (!cancelled && Array.isArray(res?.actions) && res.actions.length > 0) {
          setActivityFeed(res.actions);
        }
      } catch {
        // non-fatal; keep existing ticker feed
      }
    };
    const onProfileSettingsUpdated = (ev) => {
      if (ev?.detail?.user && typeof onUserUpdate === 'function') {
        onUserUpdate(ev.detail.user);
      }
      refreshData();
    };
    const timer = setInterval(pollActivity, 250000);
    if (typeof window !== 'undefined') {
      window.addEventListener('graffiland:profile-settings-updated', onProfileSettingsUpdated);
    }
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('graffiland:profile-settings-updated', onProfileSettingsUpdated);
      }
    };
  }, [onUserUpdate, refreshData]);

  const liveActivityActions = useMemo(() => {
    if (Array.isArray(activityFeed) && activityFeed.length > 0) return activityFeed;
    return deriveActivityFromClientState({ sculptures, parcels, listings, limit: 25 });
  }, [activityFeed, sculptures, parcels, listings]);

  // Closest-3-lands 3D voxel hydration: at neighborhood zoom (>= 14.5), fetch full voxel
  // geometry for sculptures inside the 3 closest active lands; ALWAYS hydrate the single
  // closest land with artwork to the viewer so desktop always shows a real artwork preview.
  useEffect(() => {
    const vLat = Number(mapViewport?.lat ?? userLocation?.lat);
    const vLng = Number(mapViewport?.lng ?? userLocation?.lng);
    const vZoom = Number(mapViewport?.zoom);
    const hasCoords = Number.isFinite(vLat) && Number.isFinite(vLng);

    const active3dSet = new Set();
    for (const activeId of active3dLandIds || []) {
      const up = String(activeId || '').trim().toUpperCase();
      if (up) active3dSet.add(up);
    }

    const activeSelection = hasCoords
      ? selectDesktopActive3DLands({
          parcels,
          sculptures,
          viewCenterLat: vLat,
          viewCenterLng: vLng,
          viewZoom: Number.isFinite(vZoom) ? vZoom : 16.5,
          selectedParcelId: selectedLandParcelId,
          selectedSculptureId: selected?.id || '',
          ...(active3dSet.size > 0 ? { visibleParcelIds: active3dSet } : {}),
          maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS,
          loadRadiusMeters: DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
          alwaysIncludeClosestArtworkLand: false
        })
      : { activeParcelIds: new Set(), closestArtworkParcelId: '', zoomedOut: true };

    const targetParcelIds = new Set(activeSelection.activeParcelIds);
    for (const activeId of active3dLandIds || []) {
      const up = String(activeId || '').trim().toUpperCase();
      if (up) targetParcelIds.add(up);
    }
    if (selectedLandParcelId) {
      targetParcelIds.add(String(selectedLandParcelId).trim().toUpperCase());
    }
    if (selected?.parcelId) {
      targetParcelIds.add(String(selected.parcelId).trim().toUpperCase());
    }

    // Reclaim RAM from far-away hydrated voxel arrays when the user browses across many regions
    if (hasCoords) {
      let hydratedVoxelCount = 0;
      const evictIds = new Set();
      for (const sc of sculptures || []) {
        if (!sc?.id || !Array.isArray(sc.voxels) || sc.voxels.length === 0) continue;
        hydratedVoxelCount += 1;
        if (sc.isPendingPreview || sc.id === selected?.id) continue;
        const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
        if (pidUpper && targetParcelIds.has(pidUpper)) continue;
        const sLat = Number(sc.lat);
        const sLng = Number(sc.lng);
        if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;
        if (haversineMeters(vLat, vLng, sLat, sLng) > 1500) {
          evictIds.add(sc.id);
        }
      }
      if (hydratedVoxelCount > 36 && evictIds.size > 0) {
        for (const id of evictIds) {
          hydratedProximityVoxelIdsRef.current.delete(id);
        }
        setSculptures((prev) =>
          prev.map((sc) => {
            if (!evictIds.has(sc.id)) return sc;
            const trimmed = { ...sc };
            delete trimmed.voxels;
            return trimmed;
          })
        );
      }
    }

    if (targetParcelIds.size === 0 && !hasCoords) return undefined;

    const neededParcelIds = new Set();
    const neededUnparceledIds = [];
    const neededIds = [];

    const loadedCountByPid = new Map();
    for (const sc of sculptures || []) {
      if (!sc?.id || sc.hidden || sc.isPendingPreview) continue;
      const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
      if (pidUpper) {
        loadedCountByPid.set(pidUpper, (loadedCountByPid.get(pidUpper) || 0) + 1);
      }
      if (sc.modelType === 'custom-3d' || sc.customModel?.format) continue;
      if (Array.isArray(sc.voxels) && sc.voxels.length > 0) continue;
      if (hydratedProximityVoxelIdsRef.current.has(sc.id)) continue;

      if (pidUpper) {
        if (!targetParcelIds.has(pidUpper)) continue;
        neededParcelIds.add(pidUpper);
        neededIds.push(sc.id);
      } else if (hasCoords && !activeSelection.zoomedOut) {
        const lat = Number(sc.lat);
        const lng = Number(sc.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (haversineMeters(vLat, vLng, lat, lng) <= DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS) {
          neededUnparceledIds.push(sc.id);
          neededIds.push(sc.id);
        }
      }
    }
    const selPidUpper = String(selectedLandParcelId || '').trim().toUpperCase();
    if (selPidUpper && targetParcelIds.has(selPidUpper) && !neededParcelIds.has(selPidUpper)) {
      const selParcel = (parcels || []).find(
        (p) => String(p?.parcelId || '').trim().toUpperCase() === selPidUpper
      );
      const declaredCount = Number(selParcel?.sculptureCount || 0);
      const loadedCount = loadedCountByPid.get(selPidUpper) || 0;
      if (
        declaredCount > loadedCount &&
        !hydratedProximityVoxelIdsRef.current.has(`parcel:${selPidUpper}`)
      ) {
        neededParcelIds.add(selPidUpper);
      }
    }
    if (neededIds.length === 0 && neededParcelIds.size === 0) return undefined;

    const parcelList = Array.from(neededParcelIds).sort();
    const batchKey = `${parcelList.join(',')}|${neededUnparceledIds.slice().sort().join(',')}`;
    if (proximityHydrateInFlightRef.current === batchKey) return undefined;
    proximityHydrateInFlightRef.current = batchKey;

    let cancelled = false;
    const fetches = parcelList.map((pid) =>
      api.listSculptures({
        parcel: pid,
        includeVoxels: true
      })
    );
    if (neededUnparceledIds.length > 0) {
      fetches.push(
        api.listSculptures({
          lat: vLat,
          lng: vLng,
          radiusMeters: DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
          includeVoxels: true
        })
      );
    }

    Promise.all(fetches)
      .then((responses) => {
        if (cancelled) return;
        const hydratedList = [];
        for (const res of responses) {
          const hydrated = Array.isArray(res?.sculptures) ? res.sculptures : [];
          for (const item of hydrated) {
            if (item?.id) {
              hydratedList.push(item);
              if (Array.isArray(item.voxels) && item.voxels.length > 0) {
                hydratedProximityVoxelIdsRef.current.add(item.id);
              }
            }
          }
        }
        for (const id of neededIds) {
          hydratedProximityVoxelIdsRef.current.add(id);
        }
        for (const pid of parcelList) {
          hydratedProximityVoxelIdsRef.current.add(`parcel:${pid}`);
        }
        if (hydratedList.length > 0) {
          setSculptures((prev) =>
            mergeSculpturesPreservingVoxels(prev, hydratedList, { replaceAll: false })
          );
        }
      })
      .catch(() => {
        // non-fatal; retry on next pan/refresh
      })
      .finally(() => {
        if (proximityHydrateInFlightRef.current === batchKey) {
          proximityHydrateInFlightRef.current = '';
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    mapViewport,
    userLocation?.lat,
    userLocation?.lng,
    parcels,
    sculptures,
    selectedLandParcelId,
    selected?.id,
    selected?.parcelId,
    active3dLandIds,
    mergeSculpturesPreservingVoxels
  ]);

  const refreshMyLands = useCallback(() => {
    if (!user?.id) {
      setMyLands({ parcelCount: 0, parcels: [], mintStatus: null });
      return Promise.resolve(null);
    }
    return api
      .getMyLands()
      .then((res) => {
        const next = res || { parcelCount: 0, parcels: [], mintStatus: null };
        setMyLands(next);
        return next;
      })
      .catch(() => null);
  }, [user?.id]);

  useEffect(() => {
    refreshData();
    refreshMyLands();
    const urlParams = new URLSearchParams(window.location.search);
    const directTarget = parseDirectLinkTarget(window.location.search, window.location.pathname);
    const deepId = directTarget.sculptureId || urlParams.get('sculpture');
    const deepParcel = directTarget.parcelId;
    const deepSlug = directTarget.slug;
    const rawDeepLat = urlParams.get('lat');
    const rawDeepLng = urlParams.get('lng');
    const deepLat = rawDeepLat !== null && rawDeepLat !== '' ? Number(rawDeepLat) : NaN;
    const deepLng = rawDeepLng !== null && rawDeepLng !== '' ? Number(rawDeepLng) : NaN;
    if ((deepParcel || deepSlug) && !deepId) {
      const lookupToken = deepParcel || deepSlug;
      setVisitedParcel({ loading: true, parcel: null, sculptures: [], error: '' });
      api
        .getLandDetail(lookupToken)
        .then((res) => {
          if (res?.parcel) {
            setVisitedParcel({
              loading: false,
              parcel: res.parcel,
              sculptures: res.sculptures || [],
              error: ''
            });
            const cLat = Number(res.parcel.centerLat ?? res.parcel.volume?.centerLat);
            const cLng = Number(res.parcel.centerLng ?? res.parcel.volume?.centerLng);
            if (isRealGeoCoord(cLat, cLng)) {
              setMapFocusTarget({ lat: cLat, lng: cLng, zoom: 17.8, ts: Date.now() });
              setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 17.8 }));
            }
            setViewMode('isometric');
            return;
          }
          throw new Error('not-minted');
        })
        .catch(() => {
          if (deepParcel && Number.isFinite(deepLat) && Number.isFinite(deepLng)) {
            setVisitedParcel(null);
            const deepW = Number(urlParams.get('w')) || LAND_VOLUME_LIMITS.defaultWidthMeters;
            const deepD = Number(urlParams.get('d')) || LAND_VOLUME_LIMITS.defaultDepthMeters;
            const deepH = Number(urlParams.get('h')) || LAND_VOLUME_LIMITS.defaultHeightMeters;
            const deepRot = Number(urlParams.get('rot')) || 0;
            const deepName = urlParams.get('name') || '';
            const id = `draft-url-${deepParcel}`;
            setDraftParcelsRaw((prev) => {
              if (prev.some((d) => d.parcelId === deepParcel || d.id === id)) return prev;
              return [
                ...prev,
                {
                  id,
                  parcelId: deepParcel.toUpperCase(),
                  centerLat: deepLat,
                  centerLng: deepLng,
                  widthMeters: deepW,
                  depthMeters: deepD,
                  heightMeters: deepH,
                  zScale: Number((deepH / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
                  rotationDeg: deepRot,
                  customName: deepName
                }
              ];
            });
            setSelectedDraftId(id);
            setSidebarTab('land');
            setViewMode('3d');
            setMapViewport((prev) => ({ ...(prev || {}), lat: deepLat, lng: deepLng, zoom: 17.5 }));
          } else {
            setVisitedParcel({
              loading: false,
              parcel: null,
              sculptures: [],
              error: 'Land plot not found.'
            });
          }
        });
    }
    if (deepId) {
      setDeepSculptureLoading(true);
      api
        .getSculpture(deepId)
        .then((res) => {
          if (res?.sculpture) {
            const sc = res.sculpture;
            setSelected(sc);
            setLastSculpture(sc);
            if (sc.parcelId) {
              updateSelectedLandParcelId(sc.parcelId);
            }
            const b = sc.parcelBounds;
            const cLat =
              b && Number.isFinite(Number(b.minLat)) && Number.isFinite(Number(b.maxLat))
                ? (Number(b.minLat) + Number(b.maxLat)) / 2
                : Number(sc.lat);
            const cLng =
              b && Number.isFinite(Number(b.minLng)) && Number.isFinite(Number(b.maxLng))
                ? (Number(b.minLng) + Number(b.maxLng)) / 2
                : Number(sc.lng);
            if (isRealGeoCoord(cLat, cLng)) {
              setMapFocusTarget({
                lat: cLat,
                lng: cLng,
                zoom: 18.2,
                parcelId: sc.parcelId || '',
                instant: true,
                ts: Date.now()
              });
              setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 18.2 }));
            }
          }
        })
        .catch(() => {})
        .finally(() => setDeepSculptureLoading(false));
    }
    if (!deepParcel && !deepSlug && !deepId && isRealGeoCoord(deepLat, deepLng)) {
      const rawDeepZoom = urlParams.get('zoom');
      const parsedZoom = rawDeepZoom !== null && rawDeepZoom !== '' ? Number(rawDeepZoom) : 16.5;
      const focusZoom = Number.isFinite(parsedZoom) ? Math.min(20, Math.max(3, parsedZoom)) : 16.5;
      const deepHotspot = String(urlParams.get('hotspot') || '')
        .trim()
        .toLowerCase()
        .slice(0, 12);
      setMapFocusTarget({
        lat: deepLat,
        lng: deepLng,
        zoom: focusZoom,
        label: deepHotspot ? `Drift Hotspot #${deepHotspot}` : 'Map Focus',
        nonce: Date.now()
      });
      setMapViewport((prev) => ({ ...(prev || {}), lat: deepLat, lng: deepLng, zoom: focusZoom }));
    }
  }, [refreshData, refreshMyLands, updateSelectedLandParcelId]);

  const activeVisitedParcelId = visitedParcel?.parcel?.parcelId || '';
  const refreshVisitedParcelDetail = useCallback(
    async (parcelId = activeVisitedParcelId) => {
      if (!parcelId) return;
      try {
        const res = await api.getLandDetail(parcelId);
        if (!res?.parcel) return;
        setVisitedParcel((prev) =>
          prev?.parcel?.parcelId === parcelId
            ? {
                ...prev,
                loading: false,
                parcel: res.parcel,
                sculptures: res.sculptures || [],
                error: ''
              }
            : prev
        );
      } catch {
        // ignore transient refresh failure
      }
    },
    [activeVisitedParcelId]
  );

  // When auth changes while inspecting a plot link, refresh detail so owner/contributor permissions appear immediately
  useEffect(() => {
    if (!activeVisitedParcelId) return;
    refreshVisitedParcelDetail(activeVisitedParcelId);
  }, [activeVisitedParcelId, user?.id, refreshVisitedParcelDetail]);

  const refreshPairingAndApprovals = useCallback(async () => {
    if (!user?.id) {
      setMcpState({
        mcpActive: false,
        activePairing: null,
        latestPairing: null,
        needsRepair: false,
        expiringSoon: false,
        repairReason: '',
        pairings: []
      });
      setPendingApprovals([]);
      setPendingApprovalsLoaded(true);
      return;
    }
    try {
      const [pairRes, sigRes] = await Promise.all([
        api.listMcpPairings().catch(() => null),
        api.listPendingSignatures().catch(() => null)
      ]);
      if (pairRes) {
        setMcpState(pairRes);
        if (pairRes.needsRepair || pairRes.expiringSoon) {
          const code = pairRes.latestPairing?.code || pairRes.activePairing?.code || '';
          const reason = pairRes.needsRepair ? pairRes.repairReason || 'expired' : 'expiring_soon';
          const dedupeKey = `desk:${reason}:${code}`;
          if (!notifiedRepairKeysRef.current.has(dedupeKey)) {
            notifiedRepairKeysRef.current.add(dedupeKey);
            const msg =
              reason === 'expiring_soon'
                ? `🔗 Your AI agent pairing (${code || 'MCP'}) expires soon — open Pairing to re-pair.`
                : `🔗 Re-pair needed: your AI agent pairing (${code || 'MCP'}) ${
                    reason === 'disconnected' ? 'was disconnected' : 'expired'
                  }. Open Pairing to reconnect.`;
            notifySettingsSaved(msg, { tone: 'warning', durationMs: 6500 });
          }
        }
      }
      if (sigRes && Array.isArray(sigRes.requests)) {
        setPendingApprovals(sigRes.requests.filter((r) => r && r.status === 'pending'));
        setPendingApprovalsLoaded(true);
      }
    } catch {
      // ignore transient error
    }
  }, [user?.id]);

  useEffect(() => {
    setPendingApprovalsLoaded(false);
  }, [user?.id]);

  useEffect(() => {
    refreshPairingAndApprovals();
    if (!user?.id) return undefined;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshPairingAndApprovals();
    };
    const timer = setInterval(tick, 150000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshPairingAndApprovals();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [user?.id, pairOpen, refreshPairingAndApprovals]);

  useEffect(() => {
    const nextUid = user?.id || '';
    if (prevUserIdForPairRef.current && prevUserIdForPairRef.current !== nextUid) {
      setDesktopPhonePaired(false);
    }
    prevUserIdForPairRef.current = nextUid;
  }, [user?.id]);

  useEffect(() => {
    if (!navigator.geolocation) return undefined;
    let active = true;
    const onPos = (pos) => {
      if (!active) return;
      setUserLocation({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude
      });
    };
    navigator.geolocation.getCurrentPosition(onPos, () => {}, {
      enableHighAccuracy: false,
      maximumAge: 60000,
      timeout: 7000
    });
    const watchId = navigator.geolocation.watchPosition(onPos, () => {}, {
      enableHighAccuracy: false,
      maximumAge: 60000,
      timeout: 12000
    });
    return () => {
      active = false;
      navigator.geolocation.clearWatch?.(watchId);
    };
  }, []);

  const sculpturesSorted = useMemo(() => {
    const withDist = (sculptures || []).map((sc) => {
      const distanceMeters =
        userLocation &&
        Number.isFinite(Number(sc.lat)) &&
        Number.isFinite(Number(sc.lng))
          ? Math.round(haversineMeters(userLocation.lat, userLocation.lng, sc.lat, sc.lng))
          : null;
      return { ...sc, distanceMeters };
    });
    if (userLocation) {
      withDist.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
    }
    return withDist;
  }, [sculptures, userLocation]);

  const nearbyMatches = useMemo(() => {
    if (!userLocation) return [];
    return sculpturesSorted.filter(
      (sc) => sc.distanceMeters !== null && sc.distanceMeters <= NEARBY_RADIUS_METERS
    );
  }, [sculpturesSorted, userLocation]);

  const displayedSculptures = useMemo(() => {
    if (areaFilter === 'nearby' && userLocation && nearbyMatches.length > 0) {
      return nearbyMatches;
    }
    return sculpturesSorted;
  }, [areaFilter, userLocation, nearbyMatches, sculpturesSorted]);

  const groupedLands = useMemo(
    () =>
      groupNearestLandsWithSculptures({
        parcels,
        sculptures,
        location: userLocation,
        filterMode: areaFilter === 'all' ? 'all' : 'nearby',
        radiusMeters: NEARBY_RADIUS_METERS,
        unitSystem
      }),
    [parcels, sculptures, userLocation, areaFilter, unitSystem]
  );

  // Always identify the closest land to the viewer that contains visible artwork so Desktop
  // reliably displays a live artwork preview for the closest land across all viewports/platforms.
  const closestViewerArtworkPreview = useMemo(() => {
    const landsWithArt = (groupedLands?.allLands || []).filter(
      (l) => l?.parcelId && Array.isArray(l.sculptures) && l.sculptures.some((s) => s && !s.hidden)
    );
    if (landsWithArt.length === 0) return null;
    const vLat = Number(mapViewport?.lat ?? userLocation?.lat);
    const vLng = Number(mapViewport?.lng ?? userLocation?.lng);
    let bestLand = landsWithArt[0];
    let bestDist = Infinity;
    if (Number.isFinite(vLat) && Number.isFinite(vLng)) {
      for (const land of landsWithArt) {
        const lLat = Number(land.centerLat ?? land.lat ?? land.volume?.centerLat);
        const lLng = Number(land.centerLng ?? land.lng ?? land.volume?.centerLng);
        if (!Number.isFinite(lLat) || !Number.isFinite(lLng)) continue;
        const d = haversineMeters(vLat, vLng, lLat, lLng);
        if (d < bestDist) {
          bestDist = d;
          bestLand = land;
        }
      }
    }
    const visibleArt = (bestLand.sculptures || []).filter((s) => s && !s.hidden);
    const featuredArtwork =
      visibleArt.find((s) => s.modelType === 'custom-3d' || s.customModel?.format) ||
      visibleArt.find((s) => Array.isArray(s.voxels) && s.voxels.length > 0) ||
      visibleArt[0] ||
      null;
    if (!featuredArtwork) return null;
    return {
      land: bestLand,
      parcelIdUpper: String(bestLand.parcelId || '').toUpperCase(),
      featuredArtwork,
      artworkCount: visibleArt.length,
      distanceLabel:
        Number.isFinite(bestDist) && bestDist < Infinity
          ? formatDistance(bestDist, unitSystem, { compact: true })
          : bestLand.distanceLabel || ''
    };
  }, [groupedLands?.allLands, mapViewport?.lat, mapViewport?.lng, userLocation?.lat, userLocation?.lng, unitSystem]);

  // Active 3 closest lands eligible for upfront 3D rendering on the map and sidebar previews.
  const active3dLandSet = useMemo(() => {
    const out = new Set();
    if (hasMap3dLandGate) {
      for (const id of active3dLandIds) {
        const up = String(id || '').toUpperCase();
        if (up) out.add(up);
      }
    } else {
      const vLat = Number(mapViewport?.lat ?? userLocation?.lat);
      const vLng = Number(mapViewport?.lng ?? userLocation?.lng);
      const vZoom = Number(mapViewport?.zoom);
      if (Number.isFinite(vLat) && Number.isFinite(vLng)) {
        const sel = selectDesktopActive3DLands({
          parcels,
          sculptures,
          viewCenterLat: vLat,
          viewCenterLng: vLng,
          viewZoom: Number.isFinite(vZoom) ? vZoom : 16.5,
          selectedParcelId: selectedLandParcelId,
          selectedSculptureId: selected?.id || lastSculpture?.id || '',
          maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS,
          loadRadiusMeters: DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
          alwaysIncludeClosestArtworkLand: true
        });
        for (const id of sel.activeParcelIds) out.add(id);
      } else {
        for (const l of (groupedLands?.displayedLands || []).slice(0, DESKTOP_MAP_MAX_ACTIVE_LANDS)) {
          const up = String(l?.parcelId || '').toUpperCase();
          if (up) out.add(up);
        }
      }
    }
    if (closestViewerArtworkPreview?.parcelIdUpper) {
      out.add(closestViewerArtworkPreview.parcelIdUpper);
    }
    return out;
  }, [
    hasMap3dLandGate,
    active3dLandIds,
    mapViewport,
    userLocation,
    parcels,
    sculptures,
    selectedLandParcelId,
    selected?.id,
    lastSculpture?.id,
    groupedLands?.displayedLands,
    closestViewerArtworkPreview?.parcelIdUpper
  ]);

  const creatorLeaderboard = useMemo(() => {
    const byCreator = new Map();
    for (const sc of sculptures || []) {
      const key = sc.creatorSub || sc.creatorUsername || sc.recipientAddress || 'anonymous';
      if (!byCreator.has(key)) {
        byCreator.set(key, {
          key,
          profileId: sc.creatorUsername || sc.creatorSub || '',
          username: sc.creatorUsername || '',
          avatarImage: sc.creatorAvatar || '',
          creatorSub: sc.creatorSub || '',
          sculptures: 0,
          voxels: 0,
          parcels: new Set()
        });
      }
      const entry = byCreator.get(key);
      entry.sculptures += 1;
      entry.voxels += Number(sc.voxelCount || sc.voxels?.length || 0);
      if (sc.parcelId) entry.parcels.add(sc.parcelId);
    }
    return Array.from(byCreator.values())
      .map((item) => ({ ...item, parcelCount: item.parcels.size }))
      .sort((a, b) => b.sculptures - a.sculptures || b.voxels - a.voxels)
      .slice(0, 15);
  }, [sculptures]);

  const areaFilterRef = useRef(areaFilter);
  areaFilterRef.current = areaFilter;
  const userLocationForFilterRef = useRef(userLocation);
  userLocationForFilterRef.current = userLocation;

  const handleViewportChange = useCallback((vp) => {
    setMapViewport(vp);
    if (
      shouldAutoSwitchNearbyToAll({
        filterMode: areaFilterRef.current,
        viewport: vp,
        userLocation: userLocationForFilterRef.current,
        radiusMeters: NEARBY_RADIUS_METERS
      })
    ) {
      setAreaFilter('all');
    }
  }, []);

  function getMapStageViewportSize() {
    const el = mapStageRef.current;
    const measuredW = Number(el?.clientWidth || 0);
    const measuredH = Number(el?.clientHeight || 0);
    if (measuredW >= 240 && measuredH >= 200) {
      return { width: measuredW, height: measuredH };
    }
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 760;
    const isSidebarMin = isWindowMinimized(desktopWinStateRef.current, SIDEBAR_WINDOW_ID);
    return {
      width: Math.max(420, winW - (isSidebarMin ? 32 : 430)),
      height: Math.max(360, winH - 96)
    };
  }

  const upsertParcelInState = useCallback((incomingParcel) => {
    const pidUpper = String(incomingParcel?.parcelId || '').trim().toUpperCase();
    if (!pidUpper) return;
    setParcels((prev) => {
      const idx = (prev || []).findIndex(
        (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
      );
      if (idx >= 0) {
        const existing = prev[idx];
        const merged = incomingParcel.isStubFromSearch
          ? { ...incomingParcel, ...existing }
          : { ...existing, ...incomingParcel };
        const next = prev.slice();
        next[idx] = merged;
        return next;
      }
      return [incomingParcel, ...(prev || [])];
    });
  }, []);

  const hydrateLandForMapPreview = useCallback(
    (parcelId, { initialParcel = null, initialSculptures = null, focusSculpture = null } = {}) => {
      const pidUpper = String(parcelId || initialParcel?.parcelId || '').trim().toUpperCase();
      if (!pidUpper) return;

      if (initialParcel) {
        upsertParcelInState(initialParcel);
      }
      if (Array.isArray(initialSculptures) && initialSculptures.length > 0) {
        for (const item of initialSculptures) {
          if (item?.id && Array.isArray(item.voxels) && item.voxels.length > 0) {
            hydratedProximityVoxelIdsRef.current.add(item.id);
          }
        }
        setSculptures((prev) =>
          mergeSculpturesPreservingVoxels(prev, initialSculptures, { replaceAll: false })
        );
      }

      const existingParcel =
        (parcelsStateRef.current || []).find(
          (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
        ) || initialParcel;
      const hasFullVolume = Boolean(
        existingParcel && !existingParcel.isStubFromSearch && resolveParcelVolume(existingParcel)
      );
      const currentForParcel = (sculpturesStateRef.current || []).filter(
        (s) => s && !s.hidden && !s.isPendingPreview && String(s.parcelId || '').trim().toUpperCase() === pidUpper
      );
      const declaredCount = Number(existingParcel?.sculptureCount || 0);
      const missingSculptures =
        (declaredCount > 0 && currentForParcel.length < declaredCount) ||
        currentForParcel.some(
          (s) =>
            !(s.modelType === 'custom-3d' || s.customModel?.format) &&
            !(Array.isArray(s.voxels) && s.voxels.length > 0) &&
            !hydratedProximityVoxelIdsRef.current.has(s.id)
        ) ||
        (Boolean(focusSculpture?.id) &&
          !(focusSculpture.modelType === 'custom-3d' || focusSculpture.customModel?.format) &&
          !(Array.isArray(focusSculpture.voxels) && focusSculpture.voxels.length > 0));

      if ((hasFullVolume && !missingSculptures) || searchHydrateInFlightRef.current.has(pidUpper)) {
        return;
      }

      searchHydrateInFlightRef.current.add(pidUpper);
      Promise.all([
        !hasFullVolume && typeof api.getLandDetail === 'function'
          ? api.getLandDetail(pidUpper).catch(() => null)
          : Promise.resolve(null),
        typeof api.listSculptures === 'function'
          ? api.listSculptures({ parcel: pidUpper, includeVoxels: true }).catch(() => null)
          : Promise.resolve(null)
      ])
        .then(([detailRes, scRes]) => {
          const freshParcel = detailRes?.parcel || null;
          if (freshParcel?.parcelId) {
            upsertParcelInState(freshParcel);
          }
          const combinedSc = [
            ...(Array.isArray(detailRes?.sculptures) ? detailRes.sculptures : []),
            ...(Array.isArray(scRes?.sculptures) ? scRes.sculptures : [])
          ];
          if (combinedSc.length > 0) {
            for (const item of combinedSc) {
              if (item?.id && Array.isArray(item.voxels) && item.voxels.length > 0) {
                hydratedProximityVoxelIdsRef.current.add(item.id);
              }
            }
            hydratedProximityVoxelIdsRef.current.add(`parcel:${pidUpper}`);
            setSculptures((prev) =>
              mergeSculpturesPreservingVoxels(prev, combinedSc, { replaceAll: false })
            );
          }
          // If the initial navigation used a coordinate-only stub, re-fit cleanly once real volume arrives
          if (
            !hasFullVolume &&
            freshParcel &&
            String(selectedLandParcelIdRef.current || '').trim().toUpperCase() === pidUpper
          ) {
            const freshVol = resolveParcelVolume(freshParcel);
            const stageSize = getMapStageViewportSize();
            const matchedFocusSc = focusSculpture?.id
              ? combinedSc.find((s) => String(s?.id || '') === String(focusSculpture.id)) ||
                focusSculpture
              : null;
            const fit = matchedFocusSc
              ? computeSculptureIsometricCameraFit(matchedFocusSc, freshVol, {
                  viewportWidth: stageSize.width,
                  viewportHeight: stageSize.height,
                  topInsetPx: 88,
                  bottomInsetPx: 52
                })
              : freshVol
                ? computeIsometricCameraFit(freshVol, {
                    viewportWidth: stageSize.width,
                    viewportHeight: stageSize.height,
                    viewMode: viewMode === '2d' ? 'topdown' : 'isometric',
                    topInsetPx: 88,
                    bottomInsetPx: 52
                  })
                : null;
            const coords = resolveLandCoords(freshParcel);
            const lat = fit?.center?.[1] ?? coords?.lat;
            const lng = fit?.center?.[0] ?? coords?.lng;
            if (isRealGeoCoord(lat, lng)) {
              const zoom = fit?.zoom ?? computeLandFocusZoom(freshParcel);
              const pitch = viewMode === '2d' ? 0 : (fit?.pitch ?? 55);
              const bearing = viewMode === '2d' ? 0 : (fit?.bearing ?? -45);
              setMapFocusTarget({
                lat,
                lng,
                zoom,
                pitch,
                bearing,
                parcelId: freshParcel.parcelId,
                ...(matchedFocusSc?.id ? { sculptureId: matchedFocusSc.id } : {}),
                volume: freshVol || null,
                ts: Date.now()
              });
            }
          }
        })
        .finally(() => {
          searchHydrateInFlightRef.current.delete(pidUpper);
        });
    },
    [mergeSculpturesPreservingVoxels, upsertParcelInState, viewMode]
  );

  function focusLandForSculpture(sc, options = {}) {
    if (!sc) return;
    const { hydratedParcel = null, hydratedSculptures = null } = options || {};
    if (sc.id) {
      setSculptures((prev) =>
        mergeSculpturesPreservingVoxels(prev, [sc], { replaceAll: false })
      );
    }
    const targetPid = String(sc.parcelId || hydratedParcel?.parcelId || '').toUpperCase();
    const matchedParcel =
      hydratedParcel ||
      (targetPid
        ? (groupedLands.allLands || []).find(
            (l) => String(l.parcelId || '').toUpperCase() === targetPid
          ) ||
          (parcels || []).find((p) => String(p.parcelId || '').toUpperCase() === targetPid) ||
          (myLands?.parcels || []).find(
            (p) => String(p.parcelId || '').toUpperCase() === targetPid
          ) ||
          null
        : null);

    const resolvedParcelId = matchedParcel?.parcelId || sc.parcelId || '';
    if (resolvedParcelId) {
      updateSelectedLandParcelId(resolvedParcelId);
      hydrateLandForMapPreview(resolvedParcelId, {
        initialParcel: matchedParcel,
        initialSculptures: hydratedSculptures,
        focusSculpture: sc
      });
    }

    const stageSize = getMapStageViewportSize();
    const vol = matchedParcel ? resolveParcelVolume(matchedParcel) : null;
    const objFit = computeSculptureIsometricCameraFit(sc, vol, {
      viewportWidth: stageSize.width,
      viewportHeight: stageSize.height,
      topInsetPx: 88,
      bottomInsetPx: 52
    });
    const parcelCoords = matchedParcel ? resolveLandCoords(matchedParcel) : null;
    let focusLat = objFit?.center?.[1] ?? parcelCoords?.lat;
    let focusLng = objFit?.center?.[0] ?? parcelCoords?.lng;

    if (!isRealGeoCoord(focusLat, focusLng)) {
      const b = sc.parcelBounds;
      if (
        b &&
        Number.isFinite(Number(b.minLat)) &&
        Number.isFinite(Number(b.maxLat)) &&
        Number.isFinite(Number(b.minLng)) &&
        Number.isFinite(Number(b.maxLng))
      ) {
        const bLat = (Number(b.minLat) + Number(b.maxLat)) / 2;
        const bLng = (Number(b.minLng) + Number(b.maxLng)) / 2;
        if (isRealGeoCoord(bLat, bLng)) {
          focusLat = bLat;
          focusLng = bLng;
        }
      }
    }
    if (!isRealGeoCoord(focusLat, focusLng) && !sc.coordsFallback && isRealGeoCoord(sc.lat, sc.lng)) {
      focusLat = Number(sc.lat);
      focusLng = Number(sc.lng);
    }

    if (isRealGeoCoord(focusLat, focusLng)) {
      const zoom = objFit?.zoom ?? computeLandFocusZoom(matchedParcel);
      const pitch = viewMode === '2d' ? 0 : (objFit?.pitch ?? 55);
      const bearing = viewMode === '2d' ? 0 : (objFit?.bearing ?? -45);
      setMapFocusTarget({
        lat: focusLat,
        lng: focusLng,
        zoom,
        pitch,
        bearing,
        parcelId: resolvedParcelId,
        sculptureId: sc.id || '',
        volume: vol || null,
        ts: Date.now()
      });
      setMapViewport((prev) => ({
        ...(prev || {}),
        lat: focusLat,
        lng: focusLng,
        zoom,
        bearing
      }));
    }
  }

  function openSculpture(sc) {
    if (!sc) return;
    if (!isWinMinimizedNow('pair')) setPairOpen(false);
    if (!isWinMinimizedNow('info')) setInfoOpen(false);
    focusLandForSculpture(sc);
    setSelected(sc);
    restoreDesktopWin('sculpture');
    if (sc.isPendingPreview) return;
    setLastSculpture(sc);
    const landName = getLiveLandName(sc);
    recordLastViewedItem(user?.id, {
      kind: 'sculpture',
      id: sc.id,
      sculptureId: sc.id,
      parcelId: sc.parcelId || '',
      title: sc.title || 'Sculpture',
      subtitle: landName,
      snapshot: summarizeSculptureSnapshot(sc)
    });
    recordUserAction(user?.id, {
      type: 'view_sculpture',
      icon: '🧊',
      title: `Viewed "${sc.title || 'Sculpture'}"`,
      detail: landName,
      sculptureId: sc.id,
      parcelId: sc.parcelId || '',
      linkLabel: 'View'
    });
  }

  const allKnownParcels = useMemo(() => {
    const combined = [];
    const seen = new Set();
    for (const p of [...(parcels || []), ...(myLands?.parcels || [])]) {
      const pid = String(p?.parcelId || '').toUpperCase();
      if (!pid || seen.has(pid)) continue;
      seen.add(pid);
      combined.push(p);
    }
    return combined;
  }, [parcels, myLands?.parcels]);

  const pendingPreviewSculptures = useMemo(
    () =>
      buildPendingPreviewSculptures(pendingApprovals, {
        parcels: allKnownParcels,
        existingSculptures: sculptures
      }),
    [pendingApprovals, allKnownParcels, sculptures]
  );

  // Always pass ALL global sculptures to MapView3D (matching global `parcels`) so panning
  // or opening a land link in another city still renders the closest 5 models even while the
  // sidebar is filtered to "Near Me".
  const mapViewSculptures = useMemo(
    () => [...sculpturesSorted, ...pendingPreviewSculptures],
    [sculpturesSorted, pendingPreviewSculptures]
  );

  function isDesktopCurrentlyFullscreen() {
    const winState = desktopWinStateRef.current;
    return isDesktopInFullscreenView({
      desktopWinState: winState,
      openWindows: desktopOpenWindowsRef.current,
      isWindowMinimizedFn: isWindowMinimized,
      isWindowExpandedFn: isWindowExpanded,
      sidebarMinimized: isWindowMinimized(winState, SIDEBAR_WINDOW_ID)
    });
  }

  function dismissBlockingOverlaysForApprovedLandFocus() {
    setLandManageOpen(false);
    setLandManageSingleOnly(false);
    setLandManageHideWallet(false);
    setAddItemParcelId('');
    setGovernanceOpen(false);
    setProfileHandle('');
    setArchiveOpen(false);
    setSnapshotHubOpen(false);
    setActivitiesOpen(false);
    setActivityBuilderOpen(false);
    setAdminOpen(false);
    setInfoOpen(false);
    setPairOpen(false);
    setSelected(null);
  }

  function handleDesktopApprovalResolved({
    type = '',
    requestId = '',
    supersededRequestIds = [],
    parcelId = '',
    result = null,
    isBatch = false,
    batchComplete = false,
    batchCount = 0,
    title = '',
    landTitle = '',
    sculptureId = '',
    remainingPendingCount = null,
    skipLandNavigate = false
  } = {}) {
    const clearedIds = new Set(
      [requestId, ...(Array.isArray(supersededRequestIds) ? supersededRequestIds : [])]
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    );
    const computedRemaining = (pendingApprovalsRef.current || []).filter(
      (r) => r?.id && !clearedIds.has(String(r.id))
    ).length;
    const effectiveRemaining =
      remainingPendingCount !== null &&
      remainingPendingCount !== undefined &&
      Number.isFinite(Number(remainingPendingCount))
        ? Math.max(0, Number(remainingPendingCount))
        : computedRemaining;

    if (clearedIds.size > 0) {
      setPendingApprovals((prev) => prev.filter((r) => !clearedIds.has(String(r?.id || ''))));
      setSelected((prev) =>
        prev?.isPendingPreview && clearedIds.has(String(prev.pendingRequestId || '')) ? null : prev
      );
    }

    const inFullscreenView = isDesktopCurrentlyFullscreen();
    const decision = shouldFocusApprovedItemOnDesktop({
      type,
      isBatch,
      batchCount,
      remainingPendingCount: effectiveRemaining,
      inFullscreenView,
      skipLandNavigate
    });

    const outcome =
      type === 'approved'
        ? extractApprovalLandOutcome({
            signRes: result,
            parcelId,
            title,
            landTitle,
            sculptureId,
            parcels,
            myParcels: myLands?.parcels,
            getLiveLandName
          })
        : null;

    if (decision.shouldMoveToLandAndItem && outcome?.parcel) {
      const approvalNotice =
        batchComplete && batchCount > 1
          ? {
              ...(outcome.notice || {}),
              id: `batch-approved:${outcome.parcelId}:${Date.now()}`,
              message: `Approved & placed ${batchCount} items — now live on "${outcome.landTitle}".`,
              ts: Date.now()
            }
          : outcome.notice;
      const focusKey = outcome.sculptureId
        ? `approved:${requestId || outcome.sculptureId}:${Date.now()}`
        : '';
      dismissBlockingOverlaysForApprovedLandFocus();
      setExpandedDesktopWin('plot', true);
      triggerLandShareHighlight(outcome.parcelId || outcome.parcel?.parcelId || '');
      openLandShowcase(outcome.parcel, {
        approvalNotice: approvalNotice,
        initialSculpture: outcome.sculpture,
        focusSculptureId: outcome.sculptureId || '',
        focusSculptureKey: focusKey
      });
    } else if (!skipLandNavigate && type === 'approved' && outcome?.parcel) {
      triggerLandShareHighlight(outcome.parcelId || outcome.parcel?.parcelId || '');
      if (effectiveRemaining === 0 && !inFullscreenView) {
        focusLandOnMap(outcome.parcel);
      }
      const targetPidUpper = String(outcome.parcelId || outcome.parcel?.parcelId || '').toUpperCase();
      if (
        targetPidUpper &&
        visitedParcel?.parcel?.parcelId &&
        String(visitedParcel.parcel.parcelId).toUpperCase() === targetPidUpper
      ) {
        setVisitedParcel((prev) =>
          prev
            ? {
                ...prev,
                sculptures: mergeApprovedSculptureIntoList(prev.sculptures || [], outcome.sculpture),
                approvalNotice: outcome.notice
                  ? { ...outcome.notice, remainingPendingCount: effectiveRemaining }
                  : prev.approvalNotice
              }
            : prev
        );
      }
    }

    if (decision.shouldCloseNotifications && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new window.CustomEvent('sprayland:close-notifications'));
      } catch {
        // ignore
      }
    }
    refreshData();
    refreshMyLands();
    refreshPairingAndApprovals();
    if (!decision.shouldMoveToLandAndItem) {
      refreshVisitedParcelDetail();
    }
    setNotifRefreshSignal((n) => n + 1);
  }

  function applyPreviewApprovalNavigation(outcome, requestId = '') {
    if (!outcome?.parcel) return;
    triggerLandShareHighlight(outcome.parcelId || outcome.parcel?.parcelId || '');
    const remainingAfterPreview = (pendingApprovalsRef.current || []).filter(
      (r) => r?.id && String(r.id) !== String(requestId)
    ).length;
    const moveToItem = shouldFocusApprovedItemOnDesktop({
      type: 'approved',
      remainingPendingCount: remainingAfterPreview,
      inFullscreenView: isDesktopCurrentlyFullscreen()
    }).shouldMoveToLandAndItem;
    if (moveToItem) {
      dismissBlockingOverlaysForApprovedLandFocus();
      setExpandedDesktopWin('plot', true);
      openLandShowcase(outcome.parcel, {
        approvalNotice: outcome.notice,
        initialSculpture: outcome.sculpture,
        focusSculptureId: outcome.sculptureId || '',
        focusSculptureKey: outcome.sculptureId
          ? `approved-preview:${requestId || outcome.sculptureId}:${Date.now()}`
          : ''
      });
    } else {
      focusLandOnMap(outcome.parcel);
    }
  }

  async function handleApprovePendingFromPreview(reqItem, options = {}) {
    if (!reqItem?.id || !user?.id || previewApprovalBusyId) return;
    const autoFitScale = Boolean(options?.autoFitScale);
    setPreviewApprovalBusyId(reqItem.id);
    setPreviewApprovalBusyAction('approve');
    setPreviewApprovalSlowId('');
    setPreviewApprovalErrors((prev) => {
      if (!prev[reqItem.id]) return prev;
      const next = { ...prev };
      delete next[reqItem.id];
      return next;
    });
    try {
      let extSig = '';
      if (
        !autoFitScale &&
        reqItem.canonicalMessage &&
        reqItem.ownerAddress &&
        user?.walletAddress &&
        user.walletAddress.toLowerCase() !== reqItem.ownerAddress.toLowerCase() &&
        typeof window !== 'undefined' &&
        window.ethereum
      ) {
        extSig = await window.ethereum.request({
          method: 'personal_sign',
          params: [reqItem.canonicalMessage, reqItem.ownerAddress]
        });
      }
      const signPayload = {
        ...(extSig ? { signature: extSig } : {}),
        ...(autoFitScale ? { autoFitScale: true } : {})
      };
      const signRes = await api.mobileSignRequest(reqItem.id, signPayload);
      if (signRes?.notification?.id && typeof api.markNotificationsRead === 'function') {
        api.markNotificationsRead({ ids: [signRes.notification.id] }).catch(() => {});
      }
      const outcome = extractApprovalLandOutcome({
        signRes,
        reqItem,
        parcels,
        myParcels: myLands?.parcels,
        getLiveLandName
      });
      const approvedIsAi =
        String(reqItem?.agentName || '').trim().toLowerCase() !== 'mobile-delegated-publish' &&
        (String(reqItem?.requestedBy || '').toLowerCase() === 'agent' ||
          Boolean(reqItem?.pairingCode) ||
          Boolean(reqItem?.agentName));
      recordUserAction(user?.id, {
        type: 'approve_land_tx',
        icon: '✅',
        title: `Approved "${outcome.modelTitle}"${outcome.fitSuffix}`,
        detail: outcome.landTitle,
        isAiPlaced: approvedIsAi,
        collaboratorUsername: user?.username || '',
        collaboratorHandle: user?.username ? `@${user.username}` : '',
        showAgentName: Boolean(user?.showAgentNames && reqItem?.agentName),
        agentName: user?.showAgentNames ? String(reqItem?.agentName || '').trim() : '',
        parcelId: outcome.parcelId || reqItem.parcelId || '',
        sculptureId: outcome.sculptureId,
        linkLabel: 'Land'
      });
      if (outcome.parcel) {
        applyPreviewApprovalNavigation(outcome, reqItem.id);
      }
      const previewCopyActions = buildApprovalToastCopyActions([
        {
          action: reqItem?.action || signRes?.request?.action || '',
          parcelId: outcome.parcelId || reqItem.parcelId || '',
          landTitle: outcome.landTitle || '',
          sculptureId: outcome.sculptureId || '',
          title: outcome.modelTitle || reqItem.summaryTitle || 'Artwork'
        }
      ]);
      notifySettingsSaved(outcome.toastMessage, {
        title: outcome.toastTitle,
        durationMs: 7000,
        ...(outcome.parcel
          ? {
              actionLabel: 'Go to Land',
              actionEmoji: '🗺️',
              actionIconOnly: true,
              actionAriaLabel: outcome.landTitle
                ? `Go to Land: ${outcome.landTitle}`
                : 'Go to Land',
              onAction: () => {
                openLandShowcase(outcome.parcel, {
                  approvalNotice: outcome.notice,
                  initialSculpture: outcome.sculpture,
                  focusSculptureId: outcome.sculptureId || ''
                });
              }
            }
          : {}),
        ...(previewCopyActions.length > 0 ? { extraActions: previewCopyActions } : {})
      });
      notifyPendingRequestResolved({
        requestId: reqItem.id,
        outcome: 'approved',
        parcelId: outcome.parcelId || reqItem.parcelId || '',
        sculptureId: outcome.sculptureId || '',
        notificationId: String(signRes?.notification?.id || '').trim(),
        result: signRes
      });
      handleDesktopApprovalResolved({
        type: 'approved',
        requestId: reqItem.id,
        parcelId: outcome.parcelId,
        result: signRes,
        skipLandNavigate: Boolean(outcome.parcel)
      });
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqItem.id));
        setSelected((prev) =>
          prev?.isPendingPreview && prev.pendingRequestId === reqItem.id ? null : prev
        );
        notifyPendingRequestResolved({
          requestId: reqItem.id,
          outcome: 'rejected',
          parcelId: String(reqItem.parcelId || reqItem.payload?.parcelId || '').trim()
        });
        notifySettingsSaved(clearedMsg);
        handleDesktopApprovalResolved({ requestId: reqItem.id });
        return;
      }
      const errMsg = err?.message || 'Could not approve transaction.';
      const maxSafe = Number(err?.data?.maxSafeScale ?? err?.data?.suggestedScale ?? 0);
      setPreviewApprovalErrors((prev) => ({
        ...prev,
        [reqItem.id]: {
          message: errMsg,
          code: String(err?.data?.code || ''),
          maxSafeScale: Number.isFinite(maxSafe) && maxSafe > 0 ? maxSafe : null
        }
      }));
      notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 6500 });
    } finally {
      setPreviewApprovalBusyId('');
      setPreviewApprovalBusyAction('');
      setPreviewApprovalSlowId('');
    }
  }

  async function handleRejectPendingFromPreview(reqItem) {
    if (!reqItem?.id || !user?.id || previewApprovalBusyId) return;
    setPreviewApprovalBusyId(reqItem.id);
    setPreviewApprovalBusyAction('reject');
    setPreviewApprovalSlowId('');
    const cancelSlowTimer = startSlowPendingTimer(() => {
      setPreviewApprovalSlowId(reqItem.id);
    });
    try {
      await api.rejectSignatureRequest(reqItem.id);
      const title = reqItem.summaryTitle || reqItem.payload?.title || 'Transaction';
      setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqItem.id));
      setSelected((prev) =>
        prev?.isPendingPreview && prev.pendingRequestId === reqItem.id ? null : prev
      );
      notifyPendingRequestResolved({
        requestId: reqItem.id,
        outcome: 'rejected',
        parcelId: String(reqItem.parcelId || reqItem.payload?.parcelId || '').trim()
      });
      notifySettingsSaved(`Rejected "${title}".`);
      handleDesktopApprovalResolved({ requestId: reqItem.id });
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqItem.id));
        setSelected((prev) =>
          prev?.isPendingPreview && prev.pendingRequestId === reqItem.id ? null : prev
        );
        notifyPendingRequestResolved({
          requestId: reqItem.id,
          outcome: 'rejected',
          parcelId: String(reqItem.parcelId || reqItem.payload?.parcelId || '').trim()
        });
        notifySettingsSaved(clearedMsg);
        handleDesktopApprovalResolved({ requestId: reqItem.id });
        return;
      }
      notifySettingsSaved(`⚠️ ${err?.message || 'Could not reject transaction.'}`, {
        tone: 'error',
        durationMs: 5000
      });
    } finally {
      cancelSlowTimer();
      setPreviewApprovalBusyId('');
      setPreviewApprovalBusyAction('');
      setPreviewApprovalSlowId('');
    }
  }

  async function handleBuyListing(listing) {
    if (!user?.id) {
      setLoginOpen(true);
      return;
    }
    setMarketBusyId(listing.id);
    setMarketNotice('');
    try {
      const out = await api.buyMarketplaceListing(listing.id, {});
      setMarketNotice(
        `Purchased ${listing.sculptureTitle || 'NFT'}! Splits settled: 5% Platform (${out.splits.platform.amountEth} ETH) · 3% Agent (${out.splits.agentSteward.amountEth} ETH) · 2% Human Pool (${out.splits.humanContributors.poolEth} ETH)`
      );
      recordUserAction(user?.id, {
        type: 'buy_listing',
        icon: '🛒',
        title: `Purchased "${listing.sculptureTitle || 'NFT'}"`,
        detail: `${listing.priceEth} ETH`,
        sculptureId: listing.sculptureId || '',
        parcelId: listing.parcelId || '',
        linkLabel: 'Artwork'
      });
      await refreshData();
    } catch (err) {
      setMarketNotice(err.message || 'Purchase failed');
    } finally {
      setMarketBusyId('');
    }
  }

  function openPairModal() {
    if (!isWinMinimizedNow('sculpture')) setSelected(null);
    if (!isWinMinimizedNow('info')) setInfoOpen(false);
    setAgentPairExpanded(true);
    setPairOpen(true);
    restoreDesktopWin('pair');
  }

  function openInfoModal() {
    if (!isWinMinimizedNow('sculpture')) setSelected(null);
    if (!isWinMinimizedNow('pair')) setPairOpen(false);
    setInfoInitialTab('guide');
    setInfoInitialViewport('');
    setInfoOpen(true);
    restoreDesktopWin('info');
  }

  function openMintLandMode() {
    dockVisibleBlockingModals();
    setSidebarTab('land');
    resumeDrawAfterDeleteRef.current = true;
    setDrawMode(true);
    restoreDesktopWin(SIDEBAR_WINDOW_ID);
  }

  function switchSidebarTab(nextTab) {
    dockVisibleBlockingModals();
    setSidebarTab(nextTab);
    restoreDesktopWin(SIDEBAR_WINDOW_ID);
    if (nextTab === 'land') {
      resumeDrawAfterDeleteRef.current = true;
      setDrawMode(true);
    } else {
      resumeDrawAfterDeleteRef.current = false;
      setDrawMode(false);
    }
  }

  function selectNearbyCategory(nextCategory) {
    setNearbyCategory(nextCategory === 'land' ? 'land' : 'sculptures');
    setSidebarTab('list');
    restoreDesktopWin(SIDEBAR_WINDOW_ID);
    resumeDrawAfterDeleteRef.current = false;
    setDrawMode(false);
  }

  function focusLandOnMap(land, options = {}) {
    if (!land?.parcelId) return;
    const { hydratedSculptures = null } = options || {};
    updateSelectedLandParcelId(land.parcelId);
    hydrateLandForMapPreview(land.parcelId, {
      initialParcel: land,
      initialSculptures: hydratedSculptures
    });
    const stageSize = getMapStageViewportSize();
    const vol = resolveParcelVolume(land);
    const isoFit = vol
      ? computeIsometricCameraFit(vol, {
          viewportWidth: stageSize.width,
          viewportHeight: stageSize.height,
          viewMode: viewMode === '2d' ? 'topdown' : 'isometric',
          topInsetPx: 88,
          bottomInsetPx: 52
        })
      : null;
    const coords = resolveLandCoords(land);
    const targetLat = isoFit?.center?.[1] ?? coords?.lat;
    const targetLng = isoFit?.center?.[0] ?? coords?.lng;
    if (isRealGeoCoord(targetLat, targetLng)) {
      const zoom = isoFit?.zoom ?? computeLandFocusZoom(land);
      const pitch = viewMode === '2d' ? 0 : (isoFit?.pitch ?? 55);
      const bearing = viewMode === '2d' ? 0 : (isoFit?.bearing ?? -45);
      setMapFocusTarget({
        lat: targetLat,
        lng: targetLng,
        zoom,
        pitch,
        bearing,
        parcelId: land.parcelId,
        volume: vol || null,
        ts: Date.now()
      });
      setMapViewport((prev) => ({
        ...(prev || {}),
        lat: targetLat,
        lng: targetLng,
        zoom,
        bearing
      }));
    }
    const title = getLiveLandName(land, land.displayName || 'Land');
    recordLastViewedItem(user?.id, {
      kind: 'land',
      id: land.parcelId,
      parcelId: land.parcelId,
      title,
      subtitle: land.compactDimensionsLabel || '',
      snapshot: {
        parcelId: land.parcelId,
        customName: land.customName || title,
        centerLat: coords?.lat ?? land.centerLat ?? null,
        centerLng: coords?.lng ?? land.centerLng ?? null,
        volume: land.volume || null
      }
    });
  }

  function handleLandNameActivate(land) {
    if (!land?.parcelId) return;
    const targetId = String(land.parcelId).toUpperCase();
    const currentId = String(selectedLandParcelIdRef.current || '').toUpperCase();
    if (currentId && currentId === targetId) {
      openLandShowcase(land);
      return;
    }
    focusLandOnMap(land);
  }

  function openLandShowcase(land, options = {}) {
    if (!land?.parcelId) return;
    const {
      approvalNotice = null,
      initialSculpture = null,
      focusSculptureId = '',
      focusSculptureKey = ''
    } = options || {};
    const resolvedFocusId = String(focusSculptureId || '').trim();
    const resolvedFocusKey =
      resolvedFocusId && focusSculptureKey
        ? String(focusSculptureKey)
        : resolvedFocusId
        ? `${land.parcelId}:${resolvedFocusId}:${Date.now()}`
        : '';
    const targetPidUpper = String(land.parcelId).toUpperCase();
    const matchedKnown = allKnownParcels.find(
      (p) => String(p?.parcelId || '').toUpperCase() === targetPidUpper
    );
    const resolvedLand = matchedKnown ? { ...matchedKnown, ...land } : land;
    const localCoords = resolveLandCoords(resolvedLand);
    const hadCoords = Boolean(localCoords && isRealGeoCoord(localCoords.lat, localCoords.lng));
    focusLandOnMap(resolvedLand);
    const title = getLiveLandName(resolvedLand, resolvedLand.displayName || 'Land');
    recordUserAction(user?.id, {
      type: 'view_land',
      icon: '🗺️',
      title: `Inspected land "${title}"`,
      detail: resolvedLand.compactDimensionsLabel || '3D Land Showcase',
      parcelId: resolvedLand.parcelId,
      linkLabel: 'Land'
    });
    if (!isWinMinimizedNow('pair')) setPairOpen(false);
    if (!isWinMinimizedNow('info')) setInfoOpen(false);
    if (!isWinMinimizedNow('sculpture')) setSelected(null);
    restoreDesktopWin('plot');
    const initialSculptures = mergeApprovedSculptureIntoList(
      Array.isArray(resolvedLand.sculptures) ? resolvedLand.sculptures : [],
      initialSculpture
    );
    setVisitedParcel({
      loading: !hadCoords,
      parcel: resolvedLand,
      sculptures: initialSculptures,
      approvalNotice: approvalNotice || null,
      focusSculptureId: resolvedFocusId,
      focusSculptureKey: resolvedFocusKey,
      error: ''
    });
    api
      .getLandDetail(resolvedLand.parcelId)
      .then((res) => {
        if (res?.parcel) {
          if (!hadCoords) {
            focusLandOnMap(res.parcel);
          }
          const mergedSculptures = mergeApprovedSculptureIntoList(
            res.sculptures || [],
            initialSculpture
          );
          setVisitedParcel((prev) => ({
            loading: false,
            parcel: res.parcel,
            sculptures: mergedSculptures,
            approvalNotice:
              approvalNotice ||
              (prev?.parcel?.parcelId &&
              String(prev.parcel.parcelId).toUpperCase() === targetPidUpper
                ? prev.approvalNotice || null
                : null),
            focusSculptureId:
              resolvedFocusId ||
              (prev?.parcel?.parcelId &&
              String(prev.parcel.parcelId).toUpperCase() === targetPidUpper
                ? prev.focusSculptureId || ''
                : ''),
            focusSculptureKey:
              resolvedFocusKey ||
              (prev?.parcel?.parcelId &&
              String(prev.parcel.parcelId).toUpperCase() === targetPidUpper
                ? prev.focusSculptureKey || ''
                : ''),
            error: ''
          }));
        }
      })
      .catch(() => {
        setVisitedParcel((prev) =>
          prev?.parcel?.parcelId &&
          String(prev.parcel.parcelId).toUpperCase() === targetPidUpper
            ? { ...prev, loading: false }
            : prev
        );
      });
  }

  function dismissOverlaysForNotification({ keepPlot = false, keepSculpture = false } = {}) {
    setProfileHandle('');
    setLandManageOpen(false);
    setLandManageSingleOnly(false);
    setLandManageHideWallet(false);
    setInfoOpen(false);
    setArchiveOpen(false);
    setAddItemParcelId('');
    setPairOpen(false);
    setAdminOpen(false);
    setTitleModalTarget(null);
    setActiveNotifSnapshot(null);
    setSnapshotHubOpen(false);
    if (!keepSculpture) setSelected(null);
    if (!keepPlot) setVisitedParcel(null);
  }

  function openDesktopGovernance(parcelId = '', tab = 'lands', proposalId = '') {
    setGovernanceParcelId(parcelId || '');
    setGovernanceTab(tab);
    setGovernanceProposalId(proposalId || '');
    setGovernanceOpen(true);
    restoreDesktopWin('governance');
  }

  async function handleNotificationAction(item) {
    if (!item) return;
    if (item.actionType === 'open_ar_land' && item.parcelId) {
      dismissOverlaysForNotification();
      const targetUpper = String(item.parcelId || '').toUpperCase();
      const match =
        (parcels || []).find((p) => String(p.parcelId || '').toUpperCase() === targetUpper) || {
          parcelId: item.parcelId,
          customName: item.displayName || item.meta?.displayName || ''
        };
      focusLandOnMap(match);
      return;
    }
    if (
      item.actionType === 'open_governance_proposal' ||
      item.actionType === 'open_governance_land'
    ) {
      dismissOverlaysForNotification();
      if (item.actionType === 'open_governance_proposal') {
        openDesktopGovernance('', 'manage', String(item.meta?.proposalId || ''));
      } else {
        openDesktopGovernance(String(item.parcelId || item.meta?.parcelId || ''), 'lands', '');
      }
      return;
    }
    if (item.actionType === 'open_snapshot') {
      dismissOverlaysForNotification();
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
          // Fall back to notification metadata preview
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
    if (item.actionType === 'open_pair_mobile') {
      dismissOverlaysForNotification();
      if (item.meta?.needsRepair) {
        setAgentPairExpanded(true);
      }
      openPairModal();
    } else if (item.actionType === 'preview_pending_sculpture') {
      dismissOverlaysForNotification({ keepPlot: true });
      const reqId = item.pendingRequest?.id || item.meta?.requestId || '';
      let matchedPreview =
        (reqId && pendingPreviewSculptures.find((p) => p.pendingRequestId === reqId)) ||
        (item.pendingRequest
          ? buildPendingPreviewSculpture(item.pendingRequest, {
              parcels: allKnownParcels,
              existingSculptures: sculptures,
              allowFallbackCoords: true
            })
          : null);
      if (!matchedPreview && reqId && typeof api.getSignatureRequest === 'function') {
        try {
          const sigRes = await api.getSignatureRequest(reqId);
          const fullReq = sigRes?.request || sigRes;
          if (fullReq?.id) {
            matchedPreview = buildPendingPreviewSculpture(fullReq, {
              parcels: allKnownParcels,
              existingSculptures: sculptures,
              allowFallbackCoords: true
            });
          }
        } catch {
          // Fall back to opening the land showcase below if hydration fails
        }
      }
      if (matchedPreview) {
        openSculpture({
          ...matchedPreview,
          returnToNotificationsOnClose: item.returnToNotificationsOnClose !== false
        });
        return;
      }
      if (item.parcelId) {
        const localParcel =
          (parcels || []).find(
            (p) => String(p.parcelId || '').toUpperCase() === String(item.parcelId).toUpperCase()
          ) || { parcelId: item.parcelId };
        openLandShowcase(localParcel);
      }
    } else if (item.actionType === 'open_land_manage' || item.actionType === 'manage_land') {
      dismissOverlaysForNotification();
      openDesktopLandManagement(item.parcelId || '', {
        singleLandOnly: Boolean(item.parcelId),
        hideWalletInfo: Boolean(item.parcelId)
      });
    } else if (item.actionType === 'open_land_approval' && item.parcelId) {
      dismissOverlaysForNotification();
      const localParcel =
        (parcels || []).find(
          (p) => String(p.parcelId || '').toUpperCase() === String(item.parcelId).toUpperCase()
        ) || { parcelId: item.parcelId };
      openLandShowcase(localParcel);
    } else if (item.actionType === 'open_mint') {
      dismissOverlaysForNotification();
      setInfoInitialTab('mint');
      setInfoOpen(true);
    } else if (item.actionType === 'open_archive') {
      dismissOverlaysForNotification();
      setArchiveInitialId(String(item.meta?.archiveId || ''));
      setArchiveOpen(true);
    } else if (
      (item.actionType === 'open_sculpture' ||
        (item.sculptureId && item.actionType !== 'open_land')) &&
      item.sculptureId
    ) {
      dismissOverlaysForNotification({ keepPlot: true });
      const localMatch = (sculptures || []).find((s) => s.id === item.sculptureId);
      if (localMatch) {
        openSculpture(localMatch);
        return;
      }
      try {
        const res = await api.getSculpture(item.sculptureId);
        if (res?.sculpture) {
          openSculpture(res.sculpture);
          return;
        }
      } catch {
        // Fallback to opening land if sculpture fetch fails
      }
      if (item.parcelId) {
        openDesktopLandManagement(item.parcelId);
      }
    } else if (item.actionType === 'open_land' && item.parcelId) {
      const targetSculptureId = String(item.sculptureId || item.meta?.sculptureId || '').trim();
      const wantsItemFocus = Boolean(
        targetSculptureId && (item.focusApprovedItem || item.meta?.focusApprovedItem)
      );
      const localParcel =
        (parcels || []).find(
          (p) => String(p.parcelId || '').toUpperCase() === String(item.parcelId).toUpperCase()
        ) || {
          parcelId: item.parcelId,
          customName: item.meta?.landTitle || ''
        };
      if (wantsItemFocus) {
        dismissBlockingOverlaysForApprovedLandFocus();
        setExpandedDesktopWin('plot', true);
        openLandShowcase(localParcel, {
          focusSculptureId: targetSculptureId,
          focusSculptureKey: `jump-approved:${targetSculptureId}:${Date.now()}`
        });
      } else {
        dismissOverlaysForNotification();
        openLandShowcase(localParcel);
      }
    }
  }

  const draftParcels = useMemo(() => {
    const existingVols = (parcels || []).map((p) => p?.volume || null).filter(Boolean);
    const validated = (draftParcelsRaw || []).map((raw) => {
      const centerLat = Number(raw.centerLat ?? raw.lat);
      const centerLng = Number(raw.centerLng ?? raw.lng);
      const res = validateAndNormalizeLandVolume({
        parcelId: raw.parcelId,
        lat: centerLat,
        lng: centerLng,
        widthMeters: raw.widthMeters,
        depthMeters: raw.depthMeters,
        heightMeters: raw.heightMeters,
        zScale: raw.zScale,
        rotationDeg: raw.rotationDeg
      });
      if (res.ok && res.volume) {
        return {
          ...raw,
          ...res.volume,
          id: raw.id,
          customName: raw.customName || '',
          valid: true,
          errors: []
        };
      }
      const w = Number(raw.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters);
      const d = Number(raw.depthMeters || LAND_VOLUME_LIMITS.defaultDepthMeters);
      const h = Number(raw.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters);
      const rot = Number(raw.rotationDeg || 0);
      const { corners, ring } = computeOrientedFootprintLngLat({
        lat: centerLat,
        lng: centerLng,
        widthMeters: w,
        depthMeters: d,
        rotationDeg: rot
      });
      return {
        ...raw,
        centerLat,
        centerLng,
        widthMeters: w,
        depthMeters: d,
        heightMeters: h,
        zScale: Number((h / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
        rotationDeg: rot,
        footprintAreaSqM: Math.round(w * d),
        volumeCubicM: Math.round(w * d * h),
        corners,
        ring,
        valid: false,
        errors: res.errors || ['Invalid land volume dimensions.']
      };
    });

    return validated.map((item, idx) => {
      let hasOverlap = existingVols.some((ev) => footprintsOverlap(item, ev));
      if (!hasOverlap) {
        hasOverlap = validated.some((other, oIdx) => oIdx !== idx && footprintsOverlap(item, other));
      }
      return { ...item, hasOverlap };
    });
  }, [draftParcelsRaw, parcels]);
  const draftParcelsRef = useRef(draftParcels);
  draftParcelsRef.current = draftParcels;

  const ownedUserParcels = useMemo(() => {
    if (!user?.id) return [];
    const byPid = new Map();
    for (const p of parcels || []) {
      if (p.ownerSub === user.id || p.claimedBy === user.id) {
        byPid.set(p.parcelId, p);
      }
    }
    for (const mp of myLands?.parcels || []) {
      if (mp?.parcelId) {
        const prev = byPid.get(mp.parcelId) || {};
        byPid.set(mp.parcelId, {
          ...prev,
          ...mp,
          volume: mp.volume || prev.volume,
          frozen: Boolean(mp.frozen ?? mp.settings?.frozen ?? prev.frozen)
        });
      }
    }
    return Array.from(byPid.values());
  }, [parcels, myLands, user?.id]);

  const ownedParcelIds = useMemo(
    () => ownedUserParcels.map((p) => p.parcelId).filter(Boolean),
    [ownedUserParcels]
  );

  // Live latest owner-set land name lookup so renaming a land updates every badge, list & toast immediately
  const landNameByParcelId = useMemo(() => {
    const map = new Map();
    for (const list of [parcels, ownedUserParcels, recentlyMintedParcels]) {
      for (const p of list || []) {
        const pid = String(p?.parcelId || '').toUpperCase();
        if (!pid) continue;
        const resolved = resolveLandDisplayName(p, { defaultName: '' });
        if (resolved) map.set(pid, resolved);
      }
    }
    return map;
  }, [parcels, ownedUserParcels, recentlyMintedParcels]);

  const getLiveLandName = useCallback(
    (parcelOrItem, fallback = 'Land') => {
      if (!parcelOrItem) return fallback;
      const pid =
        typeof parcelOrItem === 'string'
          ? parcelOrItem.toUpperCase()
          : String(parcelOrItem.parcelId || '').toUpperCase();
      if (pid && landNameByParcelId.has(pid)) {
        return landNameByParcelId.get(pid);
      }
      if (typeof parcelOrItem === 'object') {
        return resolveLandDisplayName(parcelOrItem, { defaultName: fallback });
      }
      return fallback;
    },
    [landNameByParcelId]
  );

  const filteredSidebarLands = useMemo(() => {
    const q = sidebarSearchQuery.trim();
    const base = q ? groupedLands.allLands : groupedLands.displayedLands;
    if (!q) return base;
    return base.filter((land) =>
      matchesLandFilterQuery(land, q, getLiveLandName(land, land.displayName || ''))
    );
  }, [sidebarSearchQuery, groupedLands.allLands, groupedLands.displayedLands, getLiveLandName]);

  const filteredSidebarSculptures = useMemo(() => {
    const q = sidebarSearchQuery.trim();
    const base = q ? sculpturesSorted : displayedSculptures;
    if (!q) return base;
    return base.filter((sc) => matchesSculptureFilterQuery(sc, q, getLiveLandName(sc, '')));
  }, [sidebarSearchQuery, sculpturesSorted, displayedSculptures, getLiveLandName]);

  const visibleSidebarLands = useMemo(
    () => filteredSidebarLands.slice(0, sidebarVisibleCount),
    [filteredSidebarLands, sidebarVisibleCount]
  );

  const visibleSidebarSculptures = useMemo(
    () => filteredSidebarSculptures.slice(0, sidebarVisibleCount),
    [filteredSidebarSculptures, sidebarVisibleCount]
  );

  const allPublicGallerySnapshots = useMemo(() => {
    const publicOrigin =
      config?.publicUrl || (typeof window !== 'undefined' ? window.location.origin : 'https://spray.land');
    const landShots = extractPublicLandScreenshots(allKnownParcels, {
      getLiveLandName,
      publicOrigin
    });
    const merged = [];
    const seenUrls = new Set();
    for (const snap of publicSnapshots) {
      if (!snap || (!snap.thumbUrl && !snap.imageUrl)) continue;
      const key = String(snap.imageUrl || snap.thumbUrl).trim();
      if (key) seenUrls.add(key);
      merged.push(snap);
    }
    for (const shot of landShots) {
      const key = String(shot.imageUrl || shot.thumbUrl).trim();
      if (key && seenUrls.has(key)) continue;
      if (key) seenUrls.add(key);
      merged.push(shot);
    }
    return merged;
  }, [publicSnapshots, allKnownParcels, getLiveLandName, config?.publicUrl]);

  const displayedParcelIdSet = useMemo(() => {
    const set = new Set();
    for (const p of groupedLands.displayedLands || []) {
      const pid = String(p?.parcelId || '').trim().toUpperCase();
      if (pid) set.add(pid);
    }
    return set;
  }, [groupedLands.displayedLands]);

  const filteredGallerySnapshots = useMemo(() => {
    const q = sidebarSearchQuery.trim();
    const base =
      q || areaFilter === 'all' || !userLocation
        ? allPublicGallerySnapshots
        : allPublicGallerySnapshots.filter((snap) => {
            const pid = String(snap?.parcelId || '').trim().toUpperCase();
            if (pid && displayedParcelIdSet.has(pid)) return true;
            if (
              Number.isFinite(Number(snap?.lat)) &&
              Number.isFinite(Number(snap?.lng)) &&
              isRealGeoCoord(snap.lat, snap.lng)
            ) {
              return (
                haversineMeters(userLocation.lat, userLocation.lng, Number(snap.lat), Number(snap.lng)) <=
                NEARBY_RADIUS_METERS
              );
            }
            return false;
          });
    if (!q) return base;
    return base.filter((snap) =>
      matchesSnapshotFilterQuery(
        snap,
        q,
        snap?.parcelId
          ? getLiveLandName({ parcelId: snap.parcelId, customName: snap.landName }, snap.landName || '')
          : snap?.landName || ''
      )
    );
  }, [
    sidebarSearchQuery,
    areaFilter,
    userLocation,
    allPublicGallerySnapshots,
    displayedParcelIdSet,
    getLiveLandName
  ]);

  const galleryEntries = useMemo(() => {
    const shotEntries = filteredGallerySnapshots.map((data) => ({ type: 'snapshot', data }));
    const artEntries = filteredSidebarSculptures.map((data) => ({ type: 'sculpture', data }));
    if (galleryFilter === 'snapshots') return shotEntries;
    if (galleryFilter === 'art') return artEntries;
    // 'all': show public screenshots first in masonry flow, followed by 3D artworks
    return [...shotEntries, ...artEntries];
  }, [galleryFilter, filteredGallerySnapshots, filteredSidebarSculptures]);

  const visibleGalleryEntries = useMemo(
    () => galleryEntries.slice(0, galleryVisibleCount),
    [galleryEntries, galleryVisibleCount]
  );

  const hasMoreGalleryItems = galleryEntries.length > visibleGalleryEntries.length;

  const loadMoreGalleryItems = useCallback(() => {
    const step = galleryFilter === 'snapshots' ? 24 : GALLERY_PAGE_SIZE;
    setGalleryVisibleCount((c) => Math.min(galleryEntries.length, c + step));
    if (
      galleryFilter !== 'art' &&
      publicSnapshotsHasMore &&
      !publicSnapshotsLoadingMore &&
      galleryVisibleCount + step >= filteredGallerySnapshots.length
    ) {
      fetchPublicSnapshotsPage({ offset: publicSnapshotsNextOffset, append: true });
    }
  }, [
    galleryFilter,
    galleryEntries.length,
    publicSnapshotsHasMore,
    publicSnapshotsLoadingMore,
    galleryVisibleCount,
    filteredGallerySnapshots.length,
    publicSnapshotsNextOffset,
    fetchPublicSnapshotsPage
  ]);

  useEffect(() => {
    if (sidebarTab !== 'gallery' || (!hasMoreGalleryItems && !(galleryFilter !== 'art' && publicSnapshotsHasMore))) {
      return undefined;
    }
    const sentinel = galleryLoadMoreRef.current;
    const scrollRoot = galleryScrollRef.current;
    if (!sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        // Guard against runaway pagination if layout isn't measured yet
        if (scrollRoot && scrollRoot.clientHeight > 0 && scrollRoot.scrollHeight <= 0) return;
        loadMoreGalleryItems();
      },
      { root: scrollRoot || null, rootMargin: '120px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    sidebarTab,
    galleryFilter,
    hasMoreGalleryItems,
    publicSnapshotsHasMore,
    loadMoreGalleryItems,
    visibleGalleryEntries.length
  ]);

  const activeAddItemParcel = useMemo(() => {
    if (!addItemParcelId) return null;
    const pid = String(addItemParcelId).toUpperCase();
    return (
      ownedUserParcels.find((p) => p.parcelId === pid) ||
      parcels.find((p) => p.parcelId === pid) ||
      (visitedParcel?.parcel?.parcelId?.toUpperCase() === pid ? visitedParcel.parcel : null) ||
      null
    );
  }, [addItemParcelId, ownedUserParcels, parcels, visitedParcel]);

  const activeAddItemSculptures = useMemo(() => {
    if (!activeAddItemParcel) return [];
    const fromMine = activeAddItemParcel.sculptures || [];
    if (fromMine.length > 0) return fromMine;
    return (sculptures || []).filter((s) => s.parcelId === activeAddItemParcel.parcelId);
  }, [activeAddItemParcel, sculptures]);

  const applyDraftState = useCallback((nextDrafts, nextSelectedId) => {
    draftParcelsRawRef.current = nextDrafts;
    draftCountRef.current = nextDrafts.length;
    setDraftParcelsRaw(nextDrafts);
    if (nextSelectedId !== undefined) {
      selectedDraftIdRef.current = nextSelectedId;
      setSelectedDraftId(nextSelectedId);
    }
  }, []);

  const recordDraftUndoSnapshot = useCallback((label, explicitDrafts, explicitSelectedId) => {
    const snapshotDrafts =
      explicitDrafts !== undefined ? explicitDrafts : draftParcelsRawRef.current;
    const snapshotSelected =
      explicitSelectedId !== undefined ? explicitSelectedId : selectedDraftIdRef.current;
    const nextPast = pushDraftHistoryEntry(draftUndoStackRef.current, {
      drafts: snapshotDrafts,
      selectedDraftId: snapshotSelected,
      label
    });
    draftUndoStackRef.current = nextPast;
    setDraftUndoStack(nextPast);
    draftRedoStackRef.current = [];
    setDraftRedoStack([]);
  }, []);

  const pruneMintedDraftsFromHistory = useCallback((mintedDraftIds) => {
    const nextPast = pruneDraftIdsFromHistory(draftUndoStackRef.current, mintedDraftIds);
    const nextFuture = pruneDraftIdsFromHistory(draftRedoStackRef.current, mintedDraftIds);
    draftUndoStackRef.current = nextPast;
    draftRedoStackRef.current = nextFuture;
    setDraftUndoStack(nextPast);
    setDraftRedoStack(nextFuture);
  }, []);

  const handleDraftGestureStart = useCallback((draftId, kind = 'edit') => {
    const labelMap = {
      body: 'Move land',
      corner: 'Resize land',
      edge: 'Resize land',
      vbar: 'Rotate land',
      height: 'Adjust land height',
      scale: 'Scale land',
      width: 'Resize land width',
      depth: 'Resize land depth',
      rotate: 'Rotate land'
    };
    pendingDraftGestureRef.current = {
      draftId,
      kind,
      committed: false,
      snapshot: {
        drafts: cloneDrafts(draftParcelsRawRef.current),
        selectedDraftId: selectedDraftIdRef.current,
        label: labelMap[kind] || 'Edit land'
      }
    };
    lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
  }, []);

  const handleDraftGestureEnd = useCallback(() => {
    pendingDraftGestureRef.current = null;
  }, []);

  const handleAddDraftRectangle = useCallback(
    (rect) => {
      const currentDrafts = draftParcelsRawRef.current;
      const currentCount = currentDrafts.length;
      if (currentCount >= LAND_VOLUME_LIMITS.maxSelectionBatch) {
        setLandStatus({
          text: `Selection batch limit reached (max ${LAND_VOLUME_LIMITS.maxSelectionBatch} squares).`,
          isError: true
        });
        return;
      }
      recordDraftUndoSnapshot('Add land');
      pendingDraftGestureRef.current = null;
      lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
      const nextId = `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const heightMeters = Number(rect.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters);
      const newDraft = {
        id: nextId,
        centerLat: Number(rect.lat),
        centerLng: Number(rect.lng),
        widthMeters: Number(rect.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters),
        depthMeters: Number(rect.depthMeters || LAND_VOLUME_LIMITS.defaultDepthMeters),
        heightMeters,
        zScale: Number((heightMeters / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
        rotationDeg: Number(rect.rotationDeg || 0),
        customName: ''
      };
      applyDraftState([...currentDrafts, newDraft], nextId);
      setSidebarTab('land');
      resumeDrawAfterDeleteRef.current = true;
      setDrawMode(false);
      setLandStatus('');
      if (currentCount === 0 && viewModeRef.current === '2d') {
        setViewMode('3d');
        setAutoSwitchedHint(true);
      }
    },
    [applyDraftState, recordDraftUndoSnapshot]
  );

  const handleAddDraftAtCenter = useCallback(() => {
    const existingVols = (parcels || []).map((p) => p?.volume || null).filter(Boolean);
    const activeVols = draftParcels.map((d) => d).filter(Boolean);
    const takenVols = [...existingVols, ...activeVols];

    let anchorLat =
      Number(mapViewport?.lat) ||
      Number(userLocation?.lat) ||
      Number(sculptures?.[0]?.lat) ||
      37.7749;
    let anchorLng =
      Number(mapViewport?.lng) ||
      Number(userLocation?.lng) ||
      Number(sculptures?.[0]?.lng) ||
      -122.4194;

    const defaultCamRotation = Number.isFinite(Number(mapViewport?.bearing))
      ? normalizeRotationDeg(mapViewport.bearing)
      : viewModeRef.current === 'isometric'
      ? 315
      : viewModeRef.current === '3d'
      ? 325
      : 0;

    let targetRotation = defaultCamRotation;
    if (draftParcelsRaw.length > 0) {
      const selectedDraft =
        draftParcelsRaw.find((d) => d.id === selectedDraftId) ||
        draftParcelsRaw[draftParcelsRaw.length - 1];
      targetRotation = normalizeRotationDeg(selectedDraft.rotationDeg ?? defaultCamRotation);
      const rotRad = (targetRotation * Math.PI) / 180;
      const stepMeters = Math.max(
        30,
        Number(selectedDraft.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters) / 2 +
          LAND_VOLUME_LIMITS.defaultWidthMeters / 2 +
          14
      );
      const mPerDegLng = 111320 * Math.max(0.08, Math.cos((Number(selectedDraft.centerLat ?? anchorLat) * Math.PI) / 180));
      anchorLat =
        Number(selectedDraft.centerLat ?? selectedDraft.lat ?? anchorLat) +
        (-stepMeters * Math.sin(rotRad)) / 111320;
      anchorLng =
        Number(selectedDraft.centerLng ?? selectedDraft.lng ?? anchorLng) +
        (stepMeters * Math.cos(rotRad)) / mPerDegLng;
    }

    const candidateOffsets = [
      [0, 0],
      [0, 0.00035],
      [0.00035, 0],
      [0, -0.00035],
      [-0.00035, 0],
      [0.00035, 0.00035],
      [-0.00035, 0.00035],
      [0, 0.0007],
      [0.0007, 0]
    ];

    let chosenLat = anchorLat;
    let chosenLng = anchorLng;
    for (const [dLat, dLng] of candidateOffsets) {
      const probe = validateAndNormalizeLandVolume({
        lat: anchorLat + dLat,
        lng: anchorLng + dLng,
        widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
        depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
        heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
        rotationDeg: targetRotation
      }).volume;
      if (probe && !takenVols.some((tv) => footprintsOverlap(probe, tv))) {
        chosenLat = anchorLat + dLat;
        chosenLng = anchorLng + dLng;
        break;
      }
    }

    handleAddDraftRectangle({
      lat: chosenLat,
      lng: chosenLng,
      widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
      depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
      heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
      rotationDeg: targetRotation
    });
  }, [
    parcels,
    draftParcels,
    draftParcelsRaw,
    selectedDraftId,
    mapViewport?.lat,
    mapViewport?.lng,
    mapViewport?.bearing,
    userLocation?.lat,
    userLocation?.lng,
    sculptures,
    handleAddDraftRectangle
  ]);

  const handleUpdateDraft = useCallback(
    (id, patch, options = {}) => {
      const currentDrafts = draftParcelsRawRef.current;
      const nextDrafts = currentDrafts.map((item) =>
        item.id === id ? { ...item, ...patch } : item
      );
      if (draftSnapshotsEqual(currentDrafts, nextDrafts)) return;

      const gesture = pendingDraftGestureRef.current;
      if (gesture && gesture.draftId === id) {
        if (!gesture.committed) {
          recordDraftUndoSnapshot(
            gesture.snapshot.label,
            gesture.snapshot.drafts,
            gesture.snapshot.selectedDraftId
          );
          gesture.committed = true;
        }
      } else if (options?.discrete) {
        recordDraftUndoSnapshot(options.label || 'Edit land');
        lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
      } else {
        const fieldGroup = getDraftUpdateFieldGroup(patch);
        const now = Date.now();
        const prevCoalesce = lastDraftCoalesceRef.current;
        const canCoalesce =
          prevCoalesce.draftId === id &&
          prevCoalesce.fieldGroup === fieldGroup &&
          now - prevCoalesce.ts <= DRAFT_EDIT_COALESCE_MS;
        if (!canCoalesce) {
          const autoLabel =
            options?.label ||
            (fieldGroup === 'title'
              ? 'Rename land'
              : fieldGroup === 'description'
              ? 'Edit land description'
              : 'Edit land');
          recordDraftUndoSnapshot(autoLabel);
        }
        lastDraftCoalesceRef.current = { draftId: id, fieldGroup, ts: now };
      }

      applyDraftState(nextDrafts);
    },
    [applyDraftState, recordDraftUndoSnapshot]
  );

  const handleRemoveDraft = useCallback(
    (id) => {
      const currentDrafts = draftParcelsRawRef.current;
      if (!currentDrafts.some((item) => item.id === id)) return false;
      recordDraftUndoSnapshot('Delete land');
      pendingDraftGestureRef.current = null;
      lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
      const nextDrafts = currentDrafts.filter((item) => item.id !== id);
      const nextSelected = selectedDraftIdRef.current === id ? '' : selectedDraftIdRef.current;
      applyDraftState(nextDrafts, nextSelected);
      const shouldResumeDraw = Boolean(
        sidebarTabRef.current === 'land' ||
          drawModeRef.current ||
          resumeDrawAfterDeleteRef.current
      );
      if (shouldResumeDraw) {
        resumeDrawAfterDeleteRef.current = true;
        setDrawMode(true);
      }
      setLandStatus({
        text: shouldResumeDraw
          ? '🗑️ Deleted unminted land — Draw Land tool ready (Ctrl+Z / Cmd+Z to undo).'
          : '🗑️ Deleted unminted land — press Ctrl+Z / Cmd+Z to undo.'
      });
      return true;
    },
    [applyDraftState, recordDraftUndoSnapshot]
  );

  const handleClearDrafts = useCallback(() => {
    const currentDrafts = draftParcelsRawRef.current;
    if (currentDrafts.length > 0) {
      recordDraftUndoSnapshot('Clear draft lands');
    }
    pendingDraftGestureRef.current = null;
    lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
    applyDraftState([], '');
    const shouldResumeDraw = Boolean(
      currentDrafts.length > 0 &&
        (sidebarTabRef.current === 'land' ||
          drawModeRef.current ||
          resumeDrawAfterDeleteRef.current)
    );
    if (shouldResumeDraw) {
      resumeDrawAfterDeleteRef.current = true;
      setDrawMode(true);
    }
    setLandStatus(
      currentDrafts.length > 0
        ? {
            text: shouldResumeDraw
              ? 'Cleared draft lands — Draw Land tool ready (Ctrl+Z / Cmd+Z to undo).'
              : 'Cleared draft lands — press Ctrl+Z / Cmd+Z to undo.'
          }
        : ''
    );
  }, [applyDraftState, recordDraftUndoSnapshot]);

  const handleUndoDraftAction = useCallback(() => {
    const past = draftUndoStackRef.current;
    if (!past.length) return false;
    const entry = past[past.length - 1];
    const nextPast = past.slice(0, -1);
    const nextFuture = pushDraftHistoryEntry(draftRedoStackRef.current, {
      drafts: draftParcelsRawRef.current,
      selectedDraftId: selectedDraftIdRef.current,
      label: entry.label
    });
    draftUndoStackRef.current = nextPast;
    draftRedoStackRef.current = nextFuture;
    setDraftUndoStack(nextPast);
    setDraftRedoStack(nextFuture);
    pendingDraftGestureRef.current = null;
    lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
    const restoredDrafts = cloneDrafts(entry.drafts);
    applyDraftState(restoredDrafts, entry.selectedDraftId || '');
    if (restoredDrafts.length > 0) {
      setSidebarTab('land');
      setDrawMode(false);
    } else if (sidebarTabRef.current === 'land' && resumeDrawAfterDeleteRef.current) {
      setDrawMode(true);
    }
    setLandStatus({ text: `↩ Undid: ${entry.label}` });
    return true;
  }, [applyDraftState]);

  const handleRedoDraftAction = useCallback(() => {
    const future = draftRedoStackRef.current;
    if (!future.length) return false;
    const entry = future[future.length - 1];
    const nextFuture = future.slice(0, -1);
    const nextPast = pushDraftHistoryEntry(draftUndoStackRef.current, {
      drafts: draftParcelsRawRef.current,
      selectedDraftId: selectedDraftIdRef.current,
      label: entry.label
    });
    draftUndoStackRef.current = nextPast;
    draftRedoStackRef.current = nextFuture;
    setDraftUndoStack(nextPast);
    setDraftRedoStack(nextFuture);
    pendingDraftGestureRef.current = null;
    lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
    const restoredDrafts = cloneDrafts(entry.drafts);
    applyDraftState(restoredDrafts, entry.selectedDraftId || '');
    if (restoredDrafts.length > 0) {
      setSidebarTab('land');
      setDrawMode(false);
    } else if (sidebarTabRef.current === 'land' && resumeDrawAfterDeleteRef.current) {
      setDrawMode(true);
    }
    setLandStatus({ text: `↪ Redid: ${entry.label}` });
    return true;
  }, [applyDraftState]);

  const resolveSelectedLandForCopy = useCallback(() => {
    const curSelected = selectedDraftIdRef.current;
    const currentDrafts = draftParcelsRawRef.current;
    if (curSelected) {
      const matchedDraft = currentDrafts.find((d) => d.id === curSelected);
      if (matchedDraft) return matchedDraft;
      if (curSelected.startsWith('owned:')) {
        const pid = curSelected.slice(6);
        const owned =
          ownedUserParcels.find((p) => p.parcelId === pid) ||
          (parcels || []).find((p) => p.parcelId === pid);
        if (owned) return owned;
      }
    }
    if (sidebarTab === 'land' && currentDrafts.length > 0) {
      return currentDrafts[0];
    }
    if (selectedLandParcelId) {
      return (parcels || []).find((p) => p.parcelId === selectedLandParcelId) || null;
    }
    return null;
  }, [ownedUserParcels, parcels, selectedLandParcelId, sidebarTab]);

  const handleCopySelectedLand = useCallback(() => {
    const target = resolveSelectedLandForCopy();
    const template = extractLandCopyTemplate(target, LAND_VOLUME_LIMITS);
    if (!template) return false;
    copiedLandTemplateRef.current = template;
    setCopiedLandTemplate(template);
    const label = template.customName ? `"${template.customName}"` : 'selected land';
    setLandStatus({
      text: `📋 Copied ${label} (${Math.round(template.widthMeters)}×${Math.round(template.depthMeters)}×${Math.round(template.heightMeters)}m) — press Ctrl+V / Cmd+V to duplicate.`
    });
    return true;
  }, [resolveSelectedLandForCopy]);

  const handlePasteCopiedLand = useCallback(() => {
    const template = copiedLandTemplateRef.current;
    if (!template) return false;
    const currentDrafts = draftParcelsRawRef.current;
    if (currentDrafts.length >= LAND_VOLUME_LIMITS.maxSelectionBatch) {
      setLandStatus({
        text: `Selection batch limit reached (max ${LAND_VOLUME_LIMITS.maxSelectionBatch} squares).`,
        isError: true
      });
      return false;
    }
    const pasted = createPastedDraftFromTemplate(template, {
      existingParcels: parcels,
      existingDrafts: draftParcelsRawRef.current,
      limits: LAND_VOLUME_LIMITS
    });
    if (!pasted) return false;
    recordDraftUndoSnapshot('Paste land');
    pendingDraftGestureRef.current = null;
    lastDraftCoalesceRef.current = { draftId: '', fieldGroup: '', ts: 0 };
    applyDraftState([...currentDrafts, pasted], pasted.id);
    setSidebarTab('land');
    resumeDrawAfterDeleteRef.current = true;
    setDrawMode(false);
    setLandStatus({
      text: `📌 Pasted duplicate land (${formatDimensionTriple(
        pasted.widthMeters,
        pasted.depthMeters,
        pasted.heightMeters,
        unitSystem,
        { compact: true }
      )}) — press Ctrl+Z / Cmd+Z to undo.`
    });
    return true;
  }, [applyDraftState, parcels, recordDraftUndoSnapshot, unitSystem]);

  const hasBlockingDesktopModal = Boolean(
    selected ||
      deleteConfirmSculpture ||
      pairOpen ||
      infoOpen ||
      landManageOpen ||
      titleModalTarget ||
      loginOpen ||
      visitedParcel ||
      activeAddItemParcel ||
      profileHandle ||
      archiveOpen ||
      adminOpen
  );

  const selectedMapSculptureForDeleteRef = useRef(null);
  selectedMapSculptureForDeleteRef.current = (() => {
    if (!lastSculpture?.id || !user?.id) return null;
    const live = (sculptures || []).find((s) => s && s.id === lastSculpture.id);
    if (!live?.id || live.hidden || live.isPendingPreview) return null;
    return isSculptureOwnedByUser(live, { user, ownedParcelIds }) ? live : null;
  })();

  useEffect(() => {
    const onKeyDown = (e) => {
      if (hasBlockingDesktopModal) return;
      if (isEditableKeyboardTarget(e.target)) return;

      const key = String(e.key || '').toLowerCase();
      const mod = Boolean(e.metaKey || e.ctrlKey);

      // Ctrl+Z / Cmd+Z -> Undo last land action
      if (mod && !e.altKey && !e.shiftKey && key === 'z') {
        if (draftUndoStackRef.current.length > 0) {
          e.preventDefault();
          handleUndoDraftAction();
        }
        return;
      }

      // Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y / Cmd+Y -> Redo land action
      if (mod && !e.altKey && ((e.shiftKey && key === 'z') || (!e.shiftKey && key === 'y'))) {
        if (draftRedoStackRef.current.length > 0) {
          e.preventDefault();
          handleRedoDraftAction();
        }
        return;
      }

      // Escape -> Remove drawn/selected unminted draft land (resuming Draw Land) or exit Draw Land mode
      if (!mod && !e.altKey && e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (typeof document !== 'undefined' && document.querySelector('[data-info-tip-mode]')) {
          return;
        }
        const draftsNow = draftParcelsRawRef.current || [];
        if (draftsNow.length > 0) {
          const selId = selectedDraftIdRef.current;
          const targetId = draftsNow.some((d) => d.id === selId)
            ? selId
            : draftsNow[draftsNow.length - 1]?.id;
          if (targetId) {
            e.preventDefault();
            const resumedDraw = Boolean(
              sidebarTabRef.current === 'land' ||
                drawModeRef.current ||
                resumeDrawAfterDeleteRef.current
            );
            handleRemoveDraft(targetId);
            setLandStatus({
              text: resumedDraw
                ? '🗑️ Removed drawn land (Esc) — Draw Land tool ready (Esc again to exit, Ctrl+Z / Cmd+Z to undo).'
                : '🗑️ Removed drawn land (Esc) — press Ctrl+Z / Cmd+Z to undo.'
            });
            return;
          }
        }
        if (drawMode) {
          e.preventDefault();
          resumeDrawAfterDeleteRef.current = false;
          setDrawMode(false);
        }
        return;
      }

      // Delete / Backspace -> Delete selected unminted land (never deletes minted land),
      // or open "Are you sure?" confirmation modal for a selected owned object on the map
      if (!mod && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
        const selId = selectedDraftIdRef.current;
        if (selId && draftParcelsRawRef.current.some((d) => d.id === selId)) {
          e.preventDefault();
          handleRemoveDraft(selId);
          return;
        }
        if (!drawMode && isDeleteKeyEvent(e) && selectedMapSculptureForDeleteRef.current) {
          e.preventDefault();
          setDeleteConfirmError('');
          setDeleteConfirmSculpture(selectedMapSculptureForDeleteRef.current);
        }
        return;
      }

      // Ctrl+C / Cmd+C -> Copy selected land (when user has no text selection highlighted)
      if (mod && !e.altKey && !e.shiftKey && key === 'c') {
        if (hasActiveTextSelection()) return;
        const target = resolveSelectedLandForCopy();
        if (target) {
          e.preventDefault();
          handleCopySelectedLand();
        }
        return;
      }

      // Ctrl+V / Cmd+V -> Paste duplicated land
      if (mod && !e.altKey && !e.shiftKey && key === 'v') {
        if (copiedLandTemplateRef.current) {
          e.preventDefault();
          handlePasteCopiedLand();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasBlockingDesktopModal,
    drawMode,
    handleUndoDraftAction,
    handleRedoDraftAction,
    handleRemoveDraft,
    resolveSelectedLandForCopy,
    handleCopySelectedLand,
    handlePasteCopiedLand
  ]);

  const copyMintedLandAgentPrompt = useCallback(
    async (mintedRecord) => {
      if (!mintedRecord?.parcelId) return;
      const origin = API_BASE || (typeof window !== 'undefined' ? window.location.origin : 'https://spray.land');
      let pairingCode =
        mcpState?.activePairing?.code ||
        mcpState?.pairings?.find((p) => p?.status === 'pending')?.code ||
        '';
      if (!pairingCode && user?.id) {
        try {
          const listed = await api.listMcpPairings();
          pairingCode =
            listed?.activePairing?.code ||
            listed?.pairings?.find((p) => p?.status === 'pending')?.code ||
            '';
          if (!pairingCode) {
            const created = await api.createMcpPairing({ apiOrigin: origin });
            pairingCode = created?.pairing?.code || '';
          }
        } catch {
          // Proceed with land-aware prompt even if pairing endpoint is unavailable
        }
      }
      const vol = mintedRecord.volume || {};
      const landTitle = mintedRecord.customName || 'New Land';
      const dimsLabel =
        vol.widthMeters && vol.depthMeters && vol.heightMeters
          ? `${Math.round(vol.widthMeters)}×${Math.round(vol.depthMeters)}×${Math.round(vol.heightMeters)}m`
          : '';
      const coordsLabel =
        Number.isFinite(Number(vol.centerLat)) && Number.isFinite(Number(vol.centerLng))
          ? `(${Number(vol.centerLat).toFixed(6)}, ${Number(vol.centerLng).toFixed(6)})`
          : '';
      const shareUrl = buildParcelShareUrl({
        origin: typeof window !== 'undefined' ? window.location.origin : origin,
        pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
        parcelId: mintedRecord.parcelId,
        customName: landTitle,
        compact: true
      });
      const basePrompt = buildPropertyOwnerPrompt({
        apiOrigin: origin,
        pairingCode: pairingCode || undefined,
        ownerAddress: user?.activeMintRecipient || user?.walletAddress || '',
        parcelId: mintedRecord.parcelId
      });
      const header = [
        `Newly Minted SPRAY.LAND Parcel: "${landTitle}" (${mintedRecord.parcelId})`,
        dimsLabel ? `Dimensions: ${dimsLabel}` : '',
        coordsLabel ? `Coordinates: ${coordsLabel}` : '',
        `Share URL: ${shareUrl}`,
        ''
      ]
        .filter((line, idx, arr) => line !== '' || idx === arr.length - 1)
        .join('\n');
      await copyToClipboard(`${header}\n${basePrompt}`);
    },
    [mcpState?.activePairing?.code, mcpState?.pairings, user?.activeMintRecipient, user?.id, user?.walletAddress]
  );

  const cancelAutoMintQueue = useCallback(({ markPaused = false, clearError = false } = {}) => {
    if (autoMintTimerRef.current) {
      window.clearTimeout(autoMintTimerRef.current);
      autoMintTimerRef.current = null;
    }
    batchMintSessionRef.current = null;
    setAutoMintQueued(false);
    if (clearError) {
      setMintLimitError(null);
    } else if (markPaused) {
      setMintLimitError((prev) =>
        prev && prev.kind === 'rate_limit' ? { ...prev, autoResume: false } : prev
      );
      setLandStatus({
        text: 'Auto-mint paused — remaining drafts stay queued. Click Mint All whenever you are ready.'
      });
    }
  }, []);

  useEffect(() => {
    return () => {
      if (autoMintTimerRef.current) {
        window.clearTimeout(autoMintTimerRef.current);
        autoMintTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!user?.id && autoMintTimerRef.current) {
      cancelAutoMintQueue({ clearError: true });
    }
  }, [user?.id, cancelAutoMintQueue]);

  useEffect(() => {
    if (autoMintQueued && draftParcels.length === 0) {
      cancelAutoMintQueue({ clearError: true });
    }
  }, [autoMintQueued, draftParcels.length, cancelAutoMintQueue]);

  const emitMintedLandsToast = useCallback(
    (mintedList) => {
      const firstMinted = mintedList?.[0];
      if (!firstMinted?.parcelId) return;
      notifySettingsSaved(
        mintedList.length === 1
          ? `Land "${firstMinted.customName}" minted! You can update your Land's name anytime in Land Settings.`
          : `Minted ${mintedList.length} Lands! You can update your Land names anytime in Land Settings.`,
        {
          tone: 'success',
          title: mintedList.length === 1 ? 'New Land Minted' : 'New Lands Minted',
          durationMs: 11000,
          parcelId: firstMinted.parcelId,
          actionLabel: 'Rename Land',
          actionType: 'open_land_manage',
          onAction: () => {
            openDesktopLandManagement(firstMinted.parcelId, {
              singleLandOnly: Boolean(firstMinted.parcelId),
              hideWalletInfo: true
            });
          },
          extraActions: [
            {
              label: 'Add 3D Item',
              emoji: '🧊',
              actionType: 'add_3d_item',
              testId: 'settings-toast-add-3d-item-btn',
              onAction: () => {
                openAddLandItemRef.current?.(firstMinted);
              }
            },
            {
              label: 'Copy Agent Prompt',
              copiedLabel: 'Copied Prompt!',
              emoji: '📋',
              actionType: 'copy_agent_prompt',
              testId: 'settings-toast-copy-agent-prompt-btn',
              keepOpen: true,
              onAction: () => copyMintedLandAgentPrompt(firstMinted)
            }
          ]
        }
      );
    },
    [openDesktopLandManagement, copyMintedLandAgentPrompt]
  );

  const buildOptimisticMintedParcel = useCallback(
    (rec) => {
      if (!rec?.parcelId) return null;
      const vol = rec.volume || {};
      const centerLat = Number(vol.centerLat ?? rec.centerLat);
      const centerLng = Number(vol.centerLng ?? rec.centerLng);
      const widthMeters = Number(vol.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters);
      const depthMeters = Number(vol.depthMeters || LAND_VOLUME_LIMITS.defaultDepthMeters);
      const heightMeters = Number(vol.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters);
      const rotationDeg = Number(vol.rotationDeg || 0);
      const hasGeom =
        Array.isArray(vol.corners) &&
        vol.corners.length >= 4 &&
        Array.isArray(vol.ring) &&
        vol.ring.length >= 4;
      const footprint =
        !hasGeom && Number.isFinite(centerLat) && Number.isFinite(centerLng)
          ? computeOrientedFootprintLngLat({
              lat: centerLat,
              lng: centerLng,
              widthMeters,
              depthMeters,
              rotationDeg
            })
          : null;
      const normalizedVol = {
        ...vol,
        centerLat,
        centerLng,
        widthMeters,
        depthMeters,
        heightMeters,
        zScale: Number(vol.zScale || (heightMeters / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
        rotationDeg,
        corners: hasGeom ? vol.corners : footprint?.corners || [],
        ring: hasGeom ? vol.ring : footprint?.ring || []
      };
      return {
        ...rec,
        parcelId: rec.parcelId,
        customName: rec.customName || 'Land',
        description: rec.description || '',
        centerLat,
        centerLng,
        ownerSub: user?.id || '',
        claimedBy: user?.id || '',
        stewardStatus: 'dormant',
        mintedAtMs: Date.now(),
        volume: normalizedVol
      };
    },
    [user?.id]
  );

  const upsertOptimisticMintedParcels = useCallback(
    (records) => {
      const enriched = (records || []).map(buildOptimisticMintedParcel).filter(Boolean);
      if (!enriched.length) return [];
      const addedUpper = new Set(enriched.map((p) => String(p.parcelId).toUpperCase()));
      setRecentlyMintedParcels((prev) => [
        ...enriched,
        ...prev.filter((p) => !addedUpper.has(String(p?.parcelId || '').toUpperCase()))
      ]);
      setParcels((prev) => [
        ...enriched,
        ...(prev || []).filter((p) => !addedUpper.has(String(p?.parcelId || '').toUpperCase()))
      ]);
      return enriched;
    },
    [buildOptimisticMintedParcel]
  );

  const handleMintDraft = useCallback(async (draft) => {
    if (!draft) return;
    if (!user?.id) {
      setLoginOpen(true);
      setLandStatus({ text: 'Sign in with Google to mint free starter land.', isError: true });
      return;
    }
    cancelAutoMintQueue();
    setMintBusy(true);
    setLandStatus('');
    setMintLimitError(null);
    try {
      const res = await api.claimLand({
        parcelId: draft.parcelId,
        lat: draft.centerLat,
        lng: draft.centerLng,
        customName: draft.customName?.trim() || '',
        description: draft.description?.trim() || undefined,
        curationNote: draft.description?.trim() || undefined,
        volume: {
          centerLat: draft.centerLat,
          centerLng: draft.centerLng,
          widthMeters: draft.widthMeters,
          depthMeters: draft.depthMeters,
          heightMeters: draft.heightMeters,
          zScale: draft.zScale,
          rotationDeg: draft.rotationDeg
        }
      });
      const mintedParcelRecord = {
        parcelId: res.parcelId,
        customName: res.customName || draft.customName?.trim() || 'Land',
        description: draft.description?.trim() || '',
        volume: res.volume || {
          centerLat: draft.centerLat,
          centerLng: draft.centerLng,
          widthMeters: draft.widthMeters,
          depthMeters: draft.depthMeters,
          heightMeters: draft.heightMeters,
          zScale: draft.zScale,
          rotationDeg: draft.rotationDeg
        }
      };
      upsertOptimisticMintedParcels([mintedParcelRecord]);
      const remainingDrafts = draftParcelsRawRef.current.filter((item) => item.id !== draft.id);
      if (remainingDrafts.length === 0) {
        resumeDrawAfterDeleteRef.current = false;
        setDrawMode(false);
      }
      applyDraftState(remainingDrafts, `owned:${res.parcelId}`);
      updateSelectedLandParcelId(res.parcelId);
      pruneMintedDraftsFromHistory([draft.id]);
      setLandStatus({
        text: `Minted "${mintedParcelRecord.customName}" (${Math.round(draft.widthMeters)}×${Math.round(draft.depthMeters)}×${Math.round(draft.heightMeters)}m) — ${res.gasPaidBy === 'platform-relayer' ? 'Gas Sponsored' : 'Minted'}! Visit in person on Mobile AR and add art within 28 days to clear the timer and permanently own it.`
      });
      recordUserAction(user?.id, {
        type: 'mint_land',
        icon: '🏗️',
        title: `Minted land "${mintedParcelRecord.customName}"`,
        detail: `${Math.round(draft.widthMeters)}×${Math.round(draft.depthMeters)}×${Math.round(draft.heightMeters)}m`,
        parcelId: res.parcelId,
        linkLabel: 'Land'
      });
      setNotifRefreshSignal((n) => n + 1);
      emitMintedLandsToast([mintedParcelRecord]);
      cancelRetryNotification(`claim-land:${draft.parcelId || draft.id || 'draft'}`);
      await Promise.all([refreshData(), refreshMyLands()]);
    } catch (err) {
      const classified = classifyLandClaimError(err, {
        mintedCount: 0,
        totalCount: 1,
        mintStatus: myLandsMintStatusRef.current
      });
      const safeMsg = sanitizeApiErrorMessage(
        classified.message || err?.message,
        err?.status || 0,
        err?.data?.code || ''
      );
      if (isTemporaryRetryableError(err)) {
        scheduleRetryNotification({
          key: `claim-land:${draft.parcelId || draft.id || 'draft'}`,
          actionTitle: `Claim "${draft.customName || 'Land'}"`,
          actionLabel: 'Retry Claim',
          parcelId: draft.parcelId || '',
          onRetry: () => handleMintDraft(draft)
        });
      }
      if (classified.kind === 'starter_limit') {
        setMintLimitError({ ...classified, message: safeMsg, autoResume: false });
        setNotifRefreshSignal((n) => n + 1);
      } else if (classified.kind === 'rate_limit') {
        if (shouldAutoResumeMintCooldown(classified, { remainingDrafts: 1 })) {
          batchMintSessionRef.current = {
            mode: 'single',
            targetDraftId: draft.id,
            totalCount: 1,
            mintedRecords: [],
            mintedDraftIds: new Set(),
            lastAttemptedDraftId: draft.id,
            consecutiveRetries: 1
          };
          setMintLimitError({ ...classified, message: safeMsg, autoResume: true });
          setAutoMintQueued(true);
          setLandStatus({
            text: `Anti-spam cooldown active — auto-minting "${draft.customName?.trim() || 'Land'}" in ${formatRetryCountdown(classified.retryAfterSec)}.`
          });
          autoMintTimerRef.current = window.setTimeout(() => {
            autoMintTimerRef.current = null;
            runBatchMintRef.current?.({ isAutoResume: true, singleDraftId: draft.id });
          }, computeAutoResumeDelayMs(classified.retryAfterSec, 0));
        } else {
          setMintLimitError({ ...classified, message: safeMsg, autoResume: false });
        }
      } else {
        setLandStatus({ text: safeMsg, isError: true });
      }
    } finally {
      setMintBusy(false);
    }
  }, [
    user?.id,
    cancelAutoMintQueue,
    emitMintedLandsToast,
    upsertOptimisticMintedParcels,
    refreshData,
    refreshMyLands,
    applyDraftState,
    pruneMintedDraftsFromHistory,
    updateSelectedLandParcelId
  ]);

  const runBatchMint = useCallback(
    async ({ isAutoResume = false, singleDraftId = '' } = {}) => {
      if (autoMintTimerRef.current) {
        window.clearTimeout(autoMintTimerRef.current);
        autoMintTimerRef.current = null;
      }
      const existingSession = isAutoResume ? batchMintSessionRef.current : null;
      const effectiveSingleId = singleDraftId || existingSession?.targetDraftId || '';
      const alreadyMintedIds = existingSession?.mintedDraftIds || new Set();
      const liveDrafts = draftParcelsRef.current || [];
      const ready = liveDrafts.filter(
        (d) =>
          (!effectiveSingleId || d.id === effectiveSingleId) &&
          !alreadyMintedIds.has(d.id) &&
          d.valid !== false &&
          !d.hasOverlap &&
          String(d.customName || '').trim().length >= 2
      );
      if (!ready.length) {
        if (existingSession?.mintedRecords?.length) {
          emitMintedLandsToast(existingSession.mintedRecords);
          setLandStatus({
            text: `Minted ${existingSession.mintedRecords.length} land(s): ${existingSession.mintedRecords.map((r) => `"${r.customName}"`).join(', ')}`
          });
        }
        batchMintSessionRef.current = null;
        setAutoMintQueued(false);
        setMintLimitError(null);
        return;
      }
      if (!user?.id) {
        cancelAutoMintQueue({ clearError: true });
        setLoginOpen(true);
        setLandStatus({ text: 'Sign in with Google to mint starter parcels.', isError: true });
        return;
      }

      const session = existingSession || {
        mode: effectiveSingleId ? 'single' : 'batch',
        targetDraftId: effectiveSingleId,
        totalCount: ready.length,
        mintedRecords: [],
        mintedDraftIds: new Set(),
        lastAttemptedDraftId: '',
        consecutiveRetries: 0
      };
      session.totalCount = Math.max(
        session.totalCount,
        session.mintedRecords.length + ready.length
      );
      batchMintSessionRef.current = session;

      setMintBusy(true);
      setAutoMintQueued(false);
      if (!isAutoResume) {
        setLandStatus('');
      }
      setMintLimitError(null);

      const stepMintedIds = [];
      const stepMintedRecords = [];
      const stepMintedSet = new Set();
      let lastError = '';
      let hitClaimErr = null;
      let pacingWaitSec = 0;

      for (let idx = 0; idx < ready.length; idx += 1) {
        const draft = ready[idx];
        try {
          const res = await api.claimLand({
            parcelId: draft.parcelId,
            lat: draft.centerLat,
            lng: draft.centerLng,
            customName: draft.customName?.trim() || '',
            description: draft.description?.trim() || undefined,
            curationNote: draft.description?.trim() || undefined,
            volume: {
              centerLat: draft.centerLat,
              centerLng: draft.centerLng,
              widthMeters: draft.widthMeters,
              depthMeters: draft.depthMeters,
              heightMeters: draft.heightMeters,
              zScale: draft.zScale,
              rotationDeg: draft.rotationDeg
            }
          });
          const rec = {
            parcelId: res.parcelId,
            customName: res.customName || draft.customName?.trim() || 'Land',
            description: draft.description?.trim() || '',
            volume: res.volume || {
              centerLat: draft.centerLat,
              centerLng: draft.centerLng,
              widthMeters: draft.widthMeters,
              depthMeters: draft.depthMeters,
              heightMeters: draft.heightMeters,
              zScale: draft.zScale,
              rotationDeg: draft.rotationDeg
            }
          };
          session.lastAttemptedDraftId = '';
          session.consecutiveRetries = 0;
          session.mintedRecords.push(rec);
          session.mintedDraftIds.add(draft.id);
          stepMintedIds.push(res.parcelId);
          stepMintedRecords.push(rec);
          stepMintedSet.add(draft.id);

          const nextSpacing = Math.max(0, Math.ceil(Number(res?.nextMintSpacingSec || 0)));
          if (nextSpacing > 0 && idx < ready.length - 1) {
            pacingWaitSec = nextSpacing;
            break;
          }
        } catch (err) {
          const preview = classifyLandClaimError(err, {
            mintedCount: session.mintedRecords.length,
            totalCount: session.totalCount,
            mintStatus: myLandsMintStatusRef.current
          });
          if (preview.kind === 'starter_limit' || preview.kind === 'rate_limit') {
            if (session.lastAttemptedDraftId === draft.id) {
              session.consecutiveRetries += 1;
            } else {
              session.lastAttemptedDraftId = draft.id;
              session.consecutiveRetries = 1;
            }
            hitClaimErr = {
              err,
              mintedCount: session.mintedRecords.length,
              totalCount: session.totalCount
            };
          } else {
            lastError = preview.message;
          }
          break;
        }
      }

      let latestMintStatus = myLandsMintStatusRef.current;
      if (stepMintedSet.size > 0) {
        upsertOptimisticMintedParcels(stepMintedRecords);
        const remainingDrafts = draftParcelsRawRef.current.filter((item) => !stepMintedSet.has(item.id));
        if (remainingDrafts.length === 0) {
          resumeDrawAfterDeleteRef.current = false;
          setDrawMode(false);
        }
        applyDraftState(remainingDrafts, `owned:${stepMintedIds[stepMintedIds.length - 1]}`);
        pruneMintedDraftsFromHistory(stepMintedSet);
        for (const rec of stepMintedRecords) {
          recordUserAction(user?.id, {
            type: 'mint_land',
            icon: '🏗️',
            title: `Minted land "${rec.customName}"`,
            detail: rec.volume
              ? `${Math.round(rec.volume.widthMeters)}×${Math.round(rec.volume.depthMeters)}×${Math.round(rec.volume.heightMeters)}m`
              : 'Land',
            parcelId: rec.parcelId,
            linkLabel: 'Land'
          });
        }
        setNotifRefreshSignal((n) => n + 1);
        const lastStepMinted = stepMintedRecords[stepMintedRecords.length - 1];
        if (lastStepMinted?.parcelId) {
          updateSelectedLandParcelId(lastStepMinted.parcelId);
        }
        const [, refreshedLands] = await Promise.all([refreshData(), refreshMyLands()]);
        if (refreshedLands?.mintStatus) {
          latestMintStatus = refreshedLands.mintStatus;
        }
      }

      const remainingReadyAfterStep = Math.max(0, ready.length - stepMintedSet.size);

      // 1) Proactive zero-strike pacing between batch lands when server advertises spacing
      if (pacingWaitSec > 0 && remainingReadyAfterStep > 0 && !hitClaimErr && !lastError) {
        const pacingPayload = createBatchPacingCooldownPayload({
          spacingSec: pacingWaitSec,
          mintedCount: session.mintedRecords.length,
          totalCount: session.totalCount,
          mintStatus: latestMintStatus
        });
        setMintLimitError(pacingPayload);
        setAutoMintQueued(true);
        setLandStatus({
          text: `Minted ${stepMintedRecords.map((r) => `"${r.customName}"`).join(', ')} (${session.mintedRecords.length} of ${session.totalCount}). Waiting ${formatRetryCountdown(pacingWaitSec)} — auto-minting remaining ${remainingReadyAfterStep} ${remainingReadyAfterStep === 1 ? 'draft' : 'drafts'} automatically.`
        });
        autoMintTimerRef.current = window.setTimeout(() => {
          autoMintTimerRef.current = null;
          runBatchMintRef.current?.({
            isAutoResume: true,
            singleDraftId: session.targetDraftId
          });
        }, computeAutoResumeDelayMs(pacingWaitSec, 0));
        setMintBusy(false);
        return;
      }

      // 2) Reactive 429 cooldown / starter-limit handling
      const hitLimitPayload = hitClaimErr
        ? classifyLandClaimError(hitClaimErr.err, {
            mintedCount: hitClaimErr.mintedCount,
            totalCount: hitClaimErr.totalCount,
            mintStatus: latestMintStatus
          })
        : null;
      if (hitLimitPayload) {
        const retryAttemptIdx = Math.max(0, session.consecutiveRetries - 1);
        const canAutoResume = shouldAutoResumeMintCooldown(hitLimitPayload, {
          remainingDrafts: remainingReadyAfterStep,
          consecutiveRetries: retryAttemptIdx
        });
        if (canAutoResume) {
          const autoPayload = { ...hitLimitPayload, autoResume: true };
          setMintLimitError(autoPayload);
          setAutoMintQueued(true);
          setLandStatus({
            text:
              session.mintedRecords.length > 0
                ? `Minted ${session.mintedRecords.map((r) => `"${r.customName}"`).join(', ')}. Counting down ${formatRetryCountdown(autoPayload.retryAfterSec)} — auto-minting remaining ${remainingReadyAfterStep} ${remainingReadyAfterStep === 1 ? 'draft' : 'drafts'} automatically.`
                : `Anti-spam cooldown active — auto-minting ${remainingReadyAfterStep} ${remainingReadyAfterStep === 1 ? 'draft' : 'drafts'} in ${formatRetryCountdown(autoPayload.retryAfterSec)}.`
          });
          autoMintTimerRef.current = window.setTimeout(() => {
            autoMintTimerRef.current = null;
            runBatchMintRef.current?.({
              isAutoResume: true,
              singleDraftId: session.targetDraftId
            });
          }, computeAutoResumeDelayMs(autoPayload.retryAfterSec, retryAttemptIdx));
          setMintBusy(false);
          return;
        }

        batchMintSessionRef.current = null;
        setAutoMintQueued(false);
        setMintLimitError({ ...hitLimitPayload, autoResume: false });
        if (hitLimitPayload.kind === 'starter_limit') {
          setNotifRefreshSignal((n) => n + 1);
        }
        if (session.mintedRecords.length > 0) {
          emitMintedLandsToast(session.mintedRecords);
          setLandStatus({
            text:
              hitLimitPayload.kind === 'rate_limit'
                ? `Minted ${session.mintedRecords.map((r) => `"${r.customName}"`).join(', ')}. Paused by anti-spam cooldown — remaining ${hitLimitPayload.remainingDrafts} draft(s) stay queued.`
                : `Minted ${session.mintedRecords.map((r) => `"${r.customName}"`).join(', ')}. Free starter limit reached for remaining plots.`
          });
        }
        setMintBusy(false);
        return;
      }

      // 3) Batch finished (or stopped on non-cooldown error)
      const allMinted = session.mintedRecords.slice();
      batchMintSessionRef.current = null;
      setAutoMintQueued(false);
      setMintLimitError(null);
      if (allMinted.length > 0) {
        emitMintedLandsToast(allMinted);
      }
      if (lastError) {
        setLandStatus({
          text: allMinted.length
            ? `Minted ${allMinted.map((r) => `"${r.customName}"`).join(', ')}. Stopped: ${lastError}`
            : lastError,
          isError: true
        });
      } else {
        setLandStatus({
          text: `Minted ${allMinted.length} land(s): ${allMinted.map((r) => `"${r.customName}"`).join(', ')}`
        });
      }
      setMintBusy(false);
    },
    [
      user?.id,
      cancelAutoMintQueue,
      emitMintedLandsToast,
      upsertOptimisticMintedParcels,
      refreshData,
      refreshMyLands,
      applyDraftState,
      pruneMintedDraftsFromHistory,
      updateSelectedLandParcelId
    ]
  );
  runBatchMintRef.current = runBatchMint;

  const handleMintAll = useCallback(() => runBatchMint({ isAutoResume: false }), [runBatchMint]);

  const handleUpdateOwnedVolume = useCallback(async (parcelId, nextVolume) => {
    if (!parcelId || !user?.id) return;
    setMintBusy(true);
    setLandStatus('');
    try {
      await api.updateLandVolume(parcelId, nextVolume);
      const updatedLandName = getLiveLandName(parcelId);
      setLandStatus({ text: `Saved updated 3D bounds for "${updatedLandName}".` });
      recordUserAction(user?.id, {
        type: 'update_land_volume',
        icon: '📐',
        title: `Updated 3D bounds for "${updatedLandName}"`,
        detail: 'Saved land dimensions',
        parcelId,
        linkLabel: 'Land'
      });
      await Promise.all([refreshData(), refreshMyLands()]);
    } catch (err) {
      setLandStatus({ text: err?.message || 'Could not update 3D volume.', isError: true });
    } finally {
      setMintBusy(false);
    }
  }, [user?.id, refreshData, refreshMyLands, getLiveLandName]);

  const handleToggleFreezeParcel = useCallback(async (parcelId, nextFrozen) => {
    if (!parcelId || !user?.id) return;
    setMintBusy(true);
    try {
      await api.updateLandSettings(parcelId, { frozen: Boolean(nextFrozen) });
      const landName = getLiveLandName(parcelId);
      const freezeMsg = nextFrozen
        ? `Frozen "${landName}" — no new sculptures can be placed here.`
        : `Unfrozen "${landName}" — new sculptures are allowed again.`;
      setLandStatus({ text: freezeMsg });
      notifySettingsSaved(freezeMsg);
      recordUserAction(user?.id, {
        type: nextFrozen ? 'freeze_land' : 'unfreeze_land',
        icon: nextFrozen ? '❄️' : '☀️',
        title: `${nextFrozen ? 'Froze' : 'Unfroze'} "${landName}"`,
        detail: nextFrozen ? 'Locked new placements' : 'Allowed new placements',
        parcelId,
        linkLabel: 'Land'
      });
      await Promise.all([refreshData(), refreshMyLands()]);
    } catch (err) {
      setLandStatus({ text: err?.message || 'Could not update freeze setting.', isError: true });
      throw err;
    } finally {
      setMintBusy(false);
    }
  }, [user?.id, refreshData, refreshMyLands, getLiveLandName]);

  const handleToggleSculptureVisibility = useCallback(async (sculptureId, nextHidden) => {
    if (!sculptureId || !user?.id) return;
    await api.setSculptureVisibility(sculptureId, {
      hidden: Boolean(nextHidden),
      reason: nextHidden ? 'Hidden by Land owner' : ''
    });
    await Promise.all([refreshData(), refreshMyLands()]);
  }, [user?.id, refreshData, refreshMyLands]);

  const handleCopyParcelShareLink = useCallback(async (parcel) => {
    if (!parcel?.parcelId) return;
    const landLabel = getLiveLandName(parcel);
    const shareUrl =
      buildLandOgShareUrl({
        parcelId: parcel.parcelId,
        customName: parcel.customName || '',
        landName: parcel.displayName || landLabel || ''
      }) ||
      buildParcelShareUrl({
        origin: window.location.origin,
        pathname: window.location.pathname,
        parcelId: parcel.parcelId,
        customName: parcel.customName || '',
        compact: true
      });
    const opened = openShareHub({
      kind: 'land',
      parcelId: parcel.parcelId,
      title: landLabel || parcel.parcelId,
      landName: landLabel || parcel.parcelId,
      shareUrl
    });
    if (!opened) {
      const ok = await copyToClipboard(shareUrl);
      setLandStatus({
        text: ok
          ? `Copied share link for "${landLabel}": ${shareUrl}`
          : shareUrl
      });
    }
  }, [getLiveLandName]);

  const handleCopySculptureShareLink = useCallback(async (sc) => {
    if (!sc?.id) return;
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
    const ok = await copyToClipboard(shareUrl);
    const label = String(sc.title || 'Artwork').trim() || 'Artwork';
    const msg = ok ? `Copied direct link for "${label}"!` : shareUrl;
    setLandStatus({ text: msg });
    if (ok) notifySettingsSaved(msg);
  }, []);

  const handleConfirmDeleteSculpture = useCallback(async () => {
    if (!deleteConfirmSculpture?.id || deleteConfirmBusy) return;
    const target = deleteConfirmSculpture;
    setDeleteConfirmBusy(true);
    setDeleteConfirmError('');
    try {
      await api.deleteSculpture(target.id);
      setSculptures((prev) => prev.filter((s) => s.id !== target.id));
      setVisitedParcel((prev) =>
        prev
          ? {
              ...prev,
              sculptures: (prev.sculptures || []).filter((s) => s.id !== target.id)
            }
          : prev
      );
      setSelected((prev) => (prev?.id === target.id ? null : prev));
      setLastSculpture((prev) => (prev?.id === target.id ? null : prev));
      setDeleteConfirmSculpture(null);
      notifySettingsSaved(`Deleted "${target.title || 'Artwork'}" permanently.`);
      refreshData();
      refreshMyLands();
    } catch (err) {
      setDeleteConfirmError(err?.message || 'Could not delete artwork.');
    } finally {
      setDeleteConfirmBusy(false);
    }
  }, [deleteConfirmSculpture, deleteConfirmBusy, refreshData, refreshMyLands]);

  const handleSaveOwnedTitle = useCallback(
    async (parcelId, { customName, description }) => {
      const res = await api.updateLandParcel(parcelId, {
        customName,
        description,
        curationNote: description
      });
      const savedName = res?.parcel?.customName ?? customName;
      const savedDisplayName = res?.parcel?.displayName || savedName || getLiveLandName(parcelId);
      const savedSlug = res?.parcel?.slug || '';
      setVisitedParcel((prev) =>
        prev?.parcel?.parcelId &&
        String(prev.parcel.parcelId).toUpperCase() === String(parcelId).toUpperCase()
          ? {
              ...prev,
              parcel: {
                ...prev.parcel,
                customName: savedName,
                displayName: savedDisplayName,
                description: res?.parcel?.description ?? description,
                curationNote: res?.parcel?.curationNote ?? description,
                slug: savedSlug || prev.parcel.slug
              }
            }
          : prev
      );
      setLandStatus({
        text: savedName
          ? `Renamed land to "${savedName}".`
          : `Saved details for "${savedDisplayName}".`
      });
      recordUserAction(user?.id, {
        type: 'rename_land',
        icon: '✏️',
        title: savedName
          ? `Renamed land to "${savedName}"`
          : `Updated details for "${savedDisplayName}"`,
        detail: 'Saved land metadata',
        parcelId,
        linkLabel: 'Land'
      });
      await Promise.all([refreshData(), refreshMyLands()]);
    },
    [refreshData, refreshMyLands, getLiveLandName, user?.id]
  );

  const handleOpenAddLandItem = useCallback(
    (parcelOrId) => {
      const rawPid =
        typeof parcelOrId === 'string'
          ? parcelOrId
          : parcelOrId?.parcelId || '';
      if (!rawPid) return;
      const pid = String(rawPid).toUpperCase();
      const targetParcel =
        ownedUserParcels.find((p) => String(p?.parcelId || '').toUpperCase() === pid) ||
        parcels.find((p) => String(p?.parcelId || '').toUpperCase() === pid) ||
        (visitedParcel?.parcel?.parcelId?.toUpperCase() === pid ? visitedParcel.parcel : null) ||
        (typeof parcelOrId === 'object' ? parcelOrId : null);

      if (targetParcel) {
        const isOwned = isLandOwnedByUser(targetParcel, { user, ownedParcelIds });
        const gate = evaluateDesktopLandModelPlacementGate({
          parcel: targetParcel,
          user,
          isLandOwner: isOwned
        });
        if (!gate.canPlace) {
          if (gate.code === 'login_required') {
            notifySettingsSaved(gate.message, { tone: 'warning', durationMs: 5500 });
            setLoginOpen(true);
            return;
          }
          if (gate.code === 'land_unavailable' || (gate.code === 'land_frozen' && !isOwned)) {
            notifySettingsSaved(gate.message, { tone: 'warning', durationMs: 5500 });
            return;
          }
        }
      }
      setAddItemParcelId(pid);
    },
    [ownedParcelIds, ownedUserParcels, parcels, user, visitedParcel]
  );
  openAddLandItemRef.current = handleOpenAddLandItem;

  useEffect(() => {
    if (!welcomeRequest?.type) return;
    if (welcomeRequest.type === 'agent') {
      setPairOpen(false);
      setInfoInitialTab('guide');
      setInfoInitialViewport('agents');
      setInfoOpen(true);
    } else if (welcomeRequest.type === 'info') {
      setPairOpen(false);
      setInfoInitialTab('guide');
      setInfoInitialViewport('');
      setInfoOpen(true);
    }
  }, [welcomeRequest]);

  // Handle interactive feature click-through links from https://new.spray.land/?open=...
  const handledOpenParamRef = useRef(false);
  useEffect(() => {
    if (handledOpenParamRef.current || typeof window === 'undefined') return;
    try {
      const sp = new URLSearchParams(window.location.search);
      const target = String(sp.get('open') || '').trim().toLowerCase();
      const tab = String(sp.get('tab') || '').trim().toLowerCase();
      const hasTried = sp.has('tried');
      if (!target && !hasTried) return;
      handledOpenParamRef.current = true;
      if (target === 'governance' || target === 'dao' || target === 'vote') {
        if (tab === 'proposals' || target === 'vote') setGovernanceTab('proposals');
        else if (tab === 'activity') setGovernanceTab('activity');
        else if (tab === 'settings') setGovernanceTab('settings');
        else setGovernanceTab('lands');
        setGovernanceOpen(true);
      } else if (target === 'activities' || target === 'triggers') {
        setActivitiesOpen(true);
      } else if (target === 'pair' || target === 'agent') {
        setPairOpen(true);
      } else if (target === 'mint' || target === 'draw') {
        setSidebarTab('land');
        resumeDrawAfterDeleteRef.current = true;
        setDrawMode(true);
      } else if (target === 'lands' || target === 'manage') {
        setSidebarTab('land');
      } else if (target === 'recent' || target === 'map' || target === 'explore') {
        setSidebarTab('list');
        setDrawMode(false);
        resumeDrawAfterDeleteRef.current = false;
        restoreDesktopWin(SIDEBAR_WINDOW_ID);
        setExpandedDesktopWin(SIDEBAR_WINDOW_ID, false);
      } else if (target === 'snapshot') {
        setSnapshotHubOpen(true);
      } else if (target === 'profile') {
        if (user?.username || user?.id) setProfileHandle(user.username || user.id);
        else setLoginOpen(true);
      } else if (target === 'notifications' || target === 'alerts') {
        const bell = document.querySelector('[data-testid="desktop-notif-bell-btn"], .notif-bell-btn');
        if (bell instanceof HTMLElement) bell.click();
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
  }, [user?.id, user?.username, restoreDesktopWin, setExpandedDesktopWin]);

  const resolveDesktopErrorActionRef = useRef(null);
  resolveDesktopErrorActionRef.current = (action = {}) => {
    const actionType = String(action?.actionType || '').trim();
    const parcelId = String(action?.parcelId || action?.land?.parcelId || '').trim();
    if (!actionType) return;
    if (actionType === 'sign_in') {
      setLoginOpen(true);
      return;
    }
    if (actionType === 'open_pair') {
      setPairOpen(true);
      return;
    }
    if (actionType === 'get_directions' && action?.href && typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(action.href, '_blank', 'noopener,noreferrer');
      return;
    }
    if (actionType === 'manage_land' || actionType === 'open_land_manage') {
      openDesktopLandManagement(parcelId);
      return;
    }
    if (actionType === 'view_land' && parcelId) {
      const match = (parcels || []).find(
        (p) => String(p?.parcelId || '').toUpperCase() === parcelId.toUpperCase()
      );
      if (match) {
        focusLandOnMap(match);
        openLandShowcase(match);
        return;
      }
    }
    if (actionType === 'open_mobile_qr' || actionType === 'open_help' || actionType === 'retry_or_help') {
      setInfoInitialTab('guide');
      setInfoInitialViewport(actionType === 'open_mobile_qr' ? 'mobile' : '');
      setInfoOpen(true);
    }
  };

  useEffect(
    () =>
      subscribeErrorResolveAction((action) => {
        resolveDesktopErrorActionRef.current?.(action);
      }),
    []
  );

  const sidebarWindowMeta =
    sidebarTab === 'land'
      ? { emoji: '🏗️', title: 'Mint Land' }
      : sidebarTab === 'market'
      ? { emoji: '🛒', title: 'Market' }
      : sidebarTab === 'gallery'
      ? { emoji: '🎨', title: 'Gallery' }
      : sidebarTab === 'leaders'
      ? { emoji: '🏆', title: 'Leaderboard' }
      : nearbyCategory === 'sculptures'
      ? { emoji: '🗿', title: 'Sculptures' }
      : { emoji: '🗺️', title: 'Land' };

  const visitedLandWindowTitle = visitedParcel?.parcel
    ? resolveLandDisplayName(visitedParcel.parcel, { defaultName: 'Land' })
    : 'Land Visit';
  const addItemLandWindowTitle = activeAddItemParcel
    ? resolveLandDisplayName(activeAddItemParcel, { defaultName: 'Land' })
    : 'Land';
  const titleModalWindowLabel = titleModalTarget?.parcel
    ? titleModalTarget.mode === 'draft'
      ? 'Title Land'
      : `Rename ${resolveLandDisplayName(titleModalTarget.parcel, { defaultName: 'Land' })}`
    : 'Title Land';

  const closeSelectedSculptureModal = () => {
    const shouldReturnToNotifs = Boolean(selected?.returnToNotificationsOnClose);
    setSelected(null);
    refreshData();
    refreshMyLands();
    refreshVisitedParcelDetail();
    if (shouldReturnToNotifs && typeof window !== 'undefined') {
      window.dispatchEvent(
        new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
      );
    }
  };

  const desktopOpenWindows = [
    {
      id: SIDEBAR_WINDOW_ID,
      title: sidebarWindowMeta.title,
      emoji: sidebarWindowMeta.emoji,
      badgeCount: draftParcels.length > 0 ? draftParcels.length : 0,
      badgeTone: 'teal',
      badgeLabel:
        draftParcels.length === 1 ? '1 draft land' : `${draftParcels.length} draft lands`,
      isSidebar: true,
      canClose: false,
      blocksMap: false
    },
    ...(notifWinState.open
      ? [
          {
            id: NOTIFICATIONS_WINDOW_ID,
            title: 'Notifications',
            emoji: '🔔',
            badgeCount: notifWinState.badgeCount,
            badgeTone: 'pink',
            badgeLabel:
              notifWinState.badgeCount === 1
                ? '1 unread notification'
                : `${notifWinState.badgeCount} unread notifications`,
            canClose: true,
            blocksMap: isWindowExpanded(desktopWinState, NOTIFICATIONS_WINDOW_ID, false),
            onClose: () => closeNotifWindowRef.current?.()
          }
        ]
      : []),
    ...(pairOpen
      ? [
          {
            id: 'pair',
            title: 'Pairing',
            emoji: '🔗',
            badgeText: mcpState.needsRepair || mcpState.expiringSoon ? '!' : '',
            badgeCount:
              mcpState.needsRepair || mcpState.expiringSoon ? 0 : pendingApprovals.length,
            badgeTone: mcpState.needsRepair || mcpState.expiringSoon ? 'gold' : 'pink',
            badgeLabel:
              mcpState.needsRepair || mcpState.expiringSoon
                ? 'Re-pair needed'
                : `${pendingApprovals.length} pending approvals`,
            canClose: true,
            blocksMap: true,
            onClose: () => setPairOpen(false)
          }
        ]
      : []),
    ...(adminOpen && user?.isAdmin
      ? [
          {
            id: 'admin',
            title: 'Admin Moderation',
            emoji: '🛡️',
            canClose: true,
            blocksMap: true,
            onClose: () => setAdminOpen(false)
          }
        ]
      : []),
    ...(visitedParcel
      ? [
          {
            id: 'plot',
            title: visitedLandWindowTitle,
            emoji: '🗺️',
            defaultExpanded: true,
            canClose: true,
            blocksMap: true,
            onClose: () => {
              setPlotActiveTarget(null);
              setVisitedParcel(null);
            }
          }
        ]
      : []),
    ...(selected
      ? [
          {
            id: 'sculpture',
            title: selected.title || 'Sculpture',
            emoji: '🧊',
            badgeText: selected.isPendingPreview ? '!' : '',
            badgeTone: 'gold',
            badgeLabel: selected.isPendingPreview ? 'Pending approval preview' : undefined,
            canClose: true,
            blocksMap: true,
            onClose: closeSelectedSculptureModal
          }
        ]
      : []),
    ...(activeAddItemParcel
      ? [
          {
            id: 'add-item',
            title: `Add to ${addItemLandWindowTitle}`,
            emoji: '➕',
            canClose: true,
            blocksMap: true,
            onClose: () => setAddItemParcelId('')
          }
        ]
      : []),
    ...(titleModalTarget?.parcel
      ? [
          {
            id: 'title-land',
            title: titleModalWindowLabel,
            emoji: '🏷️',
            canClose: true,
            blocksMap: false,
            onClose: () => setTitleModalTarget(null)
          }
        ]
      : []),
    ...(landManageOpen && user
      ? [
          {
            id: 'land-manage',
            title: landManageSingleOnly ? 'Manage Land' : 'Land Management',
            emoji: landManageSingleOnly ? '⚙️' : '🗺️',
            defaultExpanded: true,
            badgeCount: pendingApprovals.filter((r) => r?.parcelId || r?.payload?.parcelId).length,
            badgeTone: 'gold',
            canClose: true,
            blocksMap: true,
            onClose: () => {
              setLandManageOpen(false);
              setLandManageSingleOnly(false);
              setLandManageHideWallet(false);
            }
          }
        ]
      : []),
    ...(governanceOpen
      ? [
          {
            id: 'governance',
            title: 'Governance',
            emoji: '🏛️',
            badgeCount: governancePendingCount,
            badgeTone: 'pink',
            badgeLabel:
              governancePendingCount === 1
                ? '1 pending proposal'
                : `${governancePendingCount} pending proposals`,
            canClose: true,
            blocksMap: true,
            onClose: () => setGovernanceOpen(false)
          }
        ]
      : []),
    ...(activitiesOpen
      ? [
          {
            id: 'activities',
            title: 'Activities',
            emoji: '🎮',
            canClose: true,
            blocksMap: true,
            onClose: () => setActivitiesOpen(false)
          }
        ]
      : []),
    ...(activityBuilderOpen
      ? [
          {
            id: 'activity-builder',
            title: 'Activity Builder',
            emoji: '🛠️',
            canClose: true,
            blocksMap: true,
            onClose: () => setActivityBuilderOpen(false)
          }
        ]
      : []),
    ...(profileHandle
      ? [
          {
            id: 'profile',
            title:
              user?.id && profileHandle === user.id && !user?.username
                ? 'Your Profile'
                : `@${profileHandle}`,
            emoji: '👤',
            canClose: true,
            blocksMap: true,
            onClose: () => setProfileHandle('')
          }
        ]
      : []),
    ...(snapshotHubOpen && snapshotEligible
      ? [
          {
            id: 'snapshots',
            title: 'Camera Snapshots',
            emoji: '📸',
            badgeCount: Number(snapshotStatus?.pendingCount || 0),
            badgeTone: 'gold',
            badgeLabel: `${Number(snapshotStatus?.pendingCount || 0)} pending snapshots`,
            canClose: true,
            blocksMap: true,
            onClose: () => setSnapshotHubOpen(false)
          }
        ]
      : []),
    ...(infoOpen
      ? [
          {
            id: 'info',
            title: 'Guide & Terms',
            emoji: '📘',
            canClose: true,
            blocksMap: true,
            onClose: () => {
              setInfoOpen(false);
              setInfoInitialTab('guide');
              setInfoInitialViewport('');
            }
          }
        ]
      : []),
    ...(archiveOpen
      ? [
          {
            id: 'archive',
            title: 'Land Archive',
            emoji: '📦',
            canClose: true,
            blocksMap: true,
            onClose: () => {
              setArchiveOpen(false);
              setArchiveInitialId('');
            }
          }
        ]
      : [])
  ];
  desktopOpenWindowsRef.current = desktopOpenWindows;
  pendingApprovalsRef.current = pendingApprovals;

  const desktopOpenWindowKey = desktopOpenWindows.map((w) => w.id).join(',');
  const prevOpenWindowIdsRef = useRef([]);
  useEffect(() => {
    const openIds = desktopOpenWindowKey ? desktopOpenWindowKey.split(',') : [];
    const prevSet = new Set(prevOpenWindowIdsRef.current);
    const newlyOpened = openIds.filter((id) => id !== SIDEBAR_WINDOW_ID && !prevSet.has(id));
    prevOpenWindowIdsRef.current = openIds;

    setDesktopWinState((prev) => {
      let next = pruneClosedWindows(prev, openIds);
      for (const id of newlyOpened) {
        next = focusWindow(next, id);
      }
      return next;
    });
  }, [desktopOpenWindowKey]);

  const sidebarMinimized = isWindowMinimized(desktopWinState, SIDEBAR_WINDOW_ID);
  const sidebarExpanded = isWindowExpanded(desktopWinState, SIDEBAR_WINDOW_ID, false);
  const desktopVisibleSubViewCount = desktopOpenWindows.filter(
    (w) => !isWindowMinimized(desktopWinState, w.id)
  ).length;
  const desktopHudVisibleParcelIds = useMemo(
    () => (selectedLandParcelId ? [selectedLandParcelId] : []),
    [selectedLandParcelId]
  );
  const desktopNearbyNotifs = useBackgroundNearbyLandNotifications({
    user,
    viewKind: 'desktop',
    hudVisibleParcelIds: desktopHudVisibleParcelIds,
    openViewCount: 1 + desktopVisibleSubViewCount,
    enableBackgroundAlerts: false,
    onViewArLand: (parcelId, notif) => {
      const targetUpper = String(parcelId || '').toUpperCase();
      const match =
        (parcels || []).find((p) => String(p.parcelId || '').toUpperCase() === targetUpper) || {
          parcelId,
          customName: notif?.displayName || notif?.meta?.displayName || ''
        };
      focusLandOnMap(match);
    },
    onRequireSignIn: () => setLoginOpen(true),
    onToast: (msg) => notifySettingsSaved(msg)
  });

  const desktopDockVisible = shouldShowDesktopDock(desktopWinState, desktopOpenWindows);
  const hasActiveDesktopOverlay =
    !loginOpen &&
    desktopOpenWindows.some(
      (w) =>
        w.id !== SIDEBAR_WINDOW_ID &&
        !isWindowMinimized(desktopWinState, w.id) &&
        (w.blocksMap ||
          w.id === 'title-land' ||
          (w.id === NOTIFICATIONS_WINDOW_ID &&
            isWindowExpanded(desktopWinState, NOTIFICATIONS_WINDOW_ID, false)))
    );

  // Keep desktop top navigation bar height synced to --desktop-nav-h so full-screen
  // desktop overlays (Land Management, Profile, Plot Visit, Governance, Snapshots, etc.)
  // frame cleanly below the bar and the top-left SPRAY.LAND logo stays clickable at all times.
  useEffect(() => {
    if (typeof document === 'undefined' || !document.documentElement) return undefined;
    const rootEl = document.documentElement;
    rootEl.setAttribute('data-desktop-nav-open', 'true');
    const syncNavHeight = () => {
      const el = desktopNavRef.current;
      const rect = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
      const measured = rect ? Math.ceil(Math.max(rect.height || 0, rect.bottom || 0)) : 0;
      const heightPx = measured >= 44 && measured <= 420 ? measured : 61;
      rootEl.style.setProperty('--desktop-nav-h', `${heightPx}px`);
    };
    syncNavHeight();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncNavHeight)
        : 0;
    let ro = null;
    if (
      typeof window !== 'undefined' &&
      typeof window.ResizeObserver === 'function' &&
      desktopNavRef.current
    ) {
      ro = new window.ResizeObserver(syncNavHeight);
      ro.observe(desktopNavRef.current);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncNavHeight);
    }
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      ro?.disconnect?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', syncNavHeight);
      }
      rootEl.removeAttribute('data-desktop-nav-open');
      rootEl.style.removeProperty('--desktop-nav-h');
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.documentElement) return undefined;
    const rootEl = document.documentElement;
    if (hasActiveDesktopOverlay) {
      rootEl.setAttribute('data-desktop-overlay-open', 'true');
      const el = desktopNavRef.current;
      if (el && typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        const measured = Math.ceil(Math.max(rect.height || 0, rect.bottom || 0));
        if (measured >= 44 && measured <= 420) {
          rootEl.style.setProperty('--desktop-nav-h', `${measured}px`);
        }
      }
    } else {
      rootEl.removeAttribute('data-desktop-overlay-open');
    }
    return () => {
      rootEl.removeAttribute('data-desktop-overlay-open');
    };
  }, [hasActiveDesktopOverlay]);

  useEffect(() => {
    scheduleViewportResizeEvent();
  }, [sidebarMinimized, sidebarExpanded, desktopDockVisible]);

  const handleToggleDockTab = (id) => {
    setDesktopWinState((prev) => toggleDockTab(prev, id, desktopOpenWindows));
  };

  const handleCloseAllDockedModals = () => {
    const snapshot = desktopWinStateRef.current;
    for (const w of desktopOpenWindows) {
      if (w.canClose && isWindowMinimized(snapshot, w.id)) {
        w.onClose?.();
      }
    }
  };

  /**
   * Clicking the SPRAY.LAND brand logo returns the user straight to the main view:
   * recent items list + live 3D map, closing any active drawers/modals/sub-tabs and clearing search/deep-link state.
   * If unsaved Mint Land drafts were hidden in the process, gently reassure the user with a 1-click resume toast.
   */
  const handleReturnToMainMapView = () => {
    const unsavedDraftCount = Array.isArray(draftParcelsRawRef.current)
      ? draftParcelsRawRef.current.length
      : 0;
    const wasHidingMintDrafts =
      unsavedDraftCount > 0 && (Boolean(drawModeRef.current) || sidebarTab === 'land');

    setLoginOpen(false);
    setSelected(null);
    setPlotActiveTarget(null);
    setVisitedParcel(null);
    setAddItemParcelId('');
    setTitleModalTarget(null);
    setDeleteConfirmSculpture(null);
    setDeleteConfirmError('');
    setLandManageOpen(false);
    setLandManageSingleOnly(false);
    setLandManageHideWallet(false);
    setGovernanceOpen(false);
    setActivitiesOpen(false);
    setActivityBuilderOpen(false);
    setProfileHandle('');
    setPairOpen(false);
    setAdminOpen(false);
    setInfoOpen(false);
    setInfoInitialTab('guide');
    setInfoInitialViewport('');
    setArchiveOpen(false);
    setArchiveInitialId('');
    setSnapshotHubOpen(false);
    setActiveNotifSnapshot(null);
    setActiveSnapshotGalleryList([]);
    closeNotifWindowRef.current?.();

    resumeDrawAfterDeleteRef.current = false;
    setDrawMode(false);
    setSidebarTab('list');
    setSidebarSearchQuery('');
    updateSelectedLandParcelId('');
    setShareHighlightParcelId('');
    setMapFocusTarget(null);
    restoreDesktopWin(SIDEBAR_WINDOW_ID);
    setExpandedDesktopWin(SIDEBAR_WINDOW_ID, false);
    setMapHomeResetTrigger((n) => n + 1);
    refreshData();

    if (wasHidingMintDrafts) {
      const draftWord = unsavedDraftCount === 1 ? 'draft' : 'drafts';
      const verb = unsavedDraftCount === 1 ? 'is' : 'are';
      notifySettingsSaved(
        `Your ${unsavedDraftCount} unsaved Mint Land ${draftWord} ${verb} still saved in Mint Land.`,
        {
          tone: 'info',
          title: 'Mint Land Drafts Saved',
          durationMs: 6500,
          actionLabel: 'Resume Drafts',
          actionType: 'resume_mint_drafts',
          onAction: () => {
            openMintLandMode();
          }
        }
      );
    }

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      try {
        window.history.replaceState({}, '', '/');
      } catch {
        // ignore history restrictions
      }
    }
  };

  return (
    <DesktopWindowProvider
      state={desktopWinState}
      openWindows={desktopOpenWindows}
      onMinimize={minimizeDesktopWin}
      onRestore={restoreDesktopWin}
      onToggleExpand={toggleExpandDesktopWin}
      onSetExpanded={setExpandedDesktopWin}
      onToggleDockTab={handleToggleDockTab}
      onReorderDockTabs={reorderDesktopDockTabs}
      onCloseAllDockedModals={handleCloseAllDockedModals}
    >
    <NotificationProvider
      user={user}
      variant="desktop"
      refreshSignal={notifRefreshSignal}
      hudVisibleParcelIds={desktopHudVisibleParcelIds}
      onStarNearbyLand={desktopNearbyNotifs.starLandFromNotification}
      pendingApprovals={pendingApprovals}
      pendingApprovalsLoaded={pendingApprovalsLoaded}
      onRequestPendingRefresh={refreshPairingAndApprovals}
      onApprovalResolved={handleDesktopApprovalResolved}
      onSnapshotOptInResolved={(res) => {
        if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
        setNotifRefreshSignal((n) => n + 1);
      }}
      onAction={handleNotificationAction}
      onWindowStateChange={handleNotifWindowStateChange}
    >
    <div
      className={`desktop-shell ${desktopDockVisible ? 'has-window-dock' : ''} ${
        hasActiveDesktopOverlay ? 'has-workspace-overlay' : ''
      }`.trim()}
      data-desktop-dock-visible={desktopDockVisible ? 'true' : 'false'}
      data-desktop-overlay-open={hasActiveDesktopOverlay ? 'true' : 'false'}
    >
      <header ref={desktopNavRef} className="desktop-nav">
        <button
          type="button"
          className="brand desktop-brand-home-btn"
          data-testid="desktop-brand-home-btn"
          onClick={handleReturnToMainMapView}
          title="Return to main recent items map"
          aria-label="SPRAY.LAND Home"
        >
          <BrandLogo variant="mark" height={40} className="desktop-nav-brand-mark" />
        </button>

        <DesktopLiveActivityTicker
          actions={liveActivityActions}
          onOpenProfile={(handle) => {
            if (handle) setProfileHandle(handle);
          }}
          onOpenLand={(item) => {
            if (!item?.parcelId) return;
            const match =
              (parcels || []).find(
                (p) => String(p.parcelId || '').toUpperCase() === String(item.parcelId).toUpperCase()
              ) || { parcelId: item.parcelId, customName: item.parcelName || '' };
            focusLandOnMap(match);
            openLandShowcase(match);
          }}
          onOpenSculpture={async (item) => {
            if (!item?.sculptureId) return;
            const existing = (sculptures || []).find((s) => s.id === item.sculptureId);
            if (existing) {
              openSculpture(existing);
              return;
            }
            try {
              const res = await api.getSculpture(item.sculptureId);
              if (res?.sculpture) {
                openSculpture(res.sculpture);
                return;
              }
            } catch {
              // fall back to opening the parent land
            }
            if (item.parcelId) {
              const match =
                (parcels || []).find(
                  (p) => String(p.parcelId || '').toUpperCase() === String(item.parcelId).toUpperCase()
                ) || { parcelId: item.parcelId, customName: item.parcelName || '' };
              focusLandOnMap(match);
              openLandShowcase(match);
            }
          }}
        />

        <div className="desktop-nav-actions">
          {pendingApprovals.length > 0 && (
            <button
              type="button"
              className="btn desktop-pending-approvals-btn"
              data-testid="desktop-pending-approvals-btn"
              onClick={() => {
                const first = pendingApprovals[0];
                if (!first) return;
                const previewMatch =
                  pendingPreviewSculptures.find((p) => p.pendingRequestId === first.id) ||
                  buildPendingPreviewSculpture(first, {
                    parcels: allKnownParcels,
                    existingSculptures: sculptures,
                    allowFallbackCoords: true
                  });
                if (previewMatch) {
                  openSculpture(previewMatch);
                  return;
                }
                if (!first.parcelId) return;
                const match =
                  (parcels || []).find(
                    (p) => String(p.parcelId || '').toUpperCase() === String(first.parcelId).toUpperCase()
                  ) || { parcelId: first.parcelId };
                openLandShowcase(match);
              }}
              title="Preview & approve pending transactions"
            >
              <XeroIcon emoji="✍️" size={14} /> Approve ({pendingApprovals.length})
            </button>
          )}
          <button
            type="button"
            className={`btn btn-primary btn-pair-glow ${
              mcpState.needsRepair || mcpState.expiringSoon ? 'has-repair-alert' : ''
            }`}
            data-testid="nav-pair-phone-btn"
            data-needs-repair={mcpState.needsRepair || mcpState.expiringSoon ? 'true' : 'false'}
            onClick={() => {
              if (mcpState.needsRepair || mcpState.expiringSoon) {
                setAgentPairExpanded(true);
              }
              openPairModal();
            }}
            title={
              mcpState.needsRepair
                ? 'Re-pair needed: your agent pairing expired or disconnected'
                : mcpState.expiringSoon
                ? 'Agent pairing expires soon — click to re-pair'
                : 'Pair your mobile phone via QR for live 3D drawing & in-person AR sculpting'
            }
          >
            <XeroIcon emoji="🔗" size={16} /> Pairing
            {(mcpState.needsRepair || mcpState.expiringSoon) && (
              <span className="pair-repair-dot" aria-label="Re-pair needed" />
            )}
          </button>
          <button
            type="button"
            className="btn"
            style={{ borderColor: 'rgba(0, 245, 212, 0.5)', color: 'var(--accent)' }}
            onClick={openMintLandMode}
            title="Select, size, rotate & scale 3D lands on desktop"
          >
            <XeroIcon emoji="🏗️" size={16} /> Mint Land
          </button>
          {(mcpState.mcpActive || desktopPhonePaired) &&
            (myLands.parcelCount > 0 || (myLands.parcels && myLands.parcels.length > 0)) && (
            <button
              type="button"
              className="btn"
              data-testid="nav-land-management-btn"
              style={{ borderColor: 'rgba(255, 209, 102, 0.6)', color: 'var(--accent-gold)' }}
              onClick={() => openDesktopLandManagement()}
              title="Manage owned lands, IRL contributors, 3D models & agent permissions"
            >
              <XeroIcon emoji="🗺️" size={16} /> Land Management ({myLands.parcelCount || myLands.parcels.length})
            </button>
          )}
          <button
            type="button"
            className={`btn ${sidebarTab === 'leaders' ? 'btn-primary' : ''}`}
            data-testid="nav-leaderboard-btn"
            onClick={() => switchSidebarTab(sidebarTab === 'leaders' ? 'list' : 'leaders')}
            aria-label="Leaderboard"
            title="Leaderboard"
          >
            <XeroIcon emoji="🏆" size={16} />
          </button>
          <button type="button" className="btn" onClick={openInfoModal} title="Info & Guide">
            <XeroIcon emoji="ℹ️" size={16} /> Info
          </button>
          <a
            href={buildWhatsNewUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="btn desktop-whats-new-btn"
            data-testid="desktop-whats-new-btn"
            onClick={() => markWhatsNewReleaseSeen()}
            onAuxClick={(e) => {
              if (e.button === 1) markWhatsNewReleaseSeen();
            }}
            aria-label="What's New — view latest features and changelog (opens in a new tab)"
            title="What's New on SPRAY.LAND"
          >
            <XeroIcon emoji="✨" size={14} alt="What's New" />
            <span>New</span>
          </a>
          {user?.isAdmin && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAdminOpen(true);
                restoreDesktopWin('admin');
              }}
              title="Admin Moderation"
            >
              <XeroIcon emoji="🛡️" size={15} /> Admin
            </button>
          )}
          {showActivitiesMenu && (
            <button
              type="button"
              className="btn desktop-gov-btn"
              data-testid="desktop-activities-btn"
              onClick={() => {
                setActivityTargetParcelId(governanceParcelId || landManageParcelId || '');
                setActivitiesOpen(true);
                restoreDesktopWin('activities');
              }}
              aria-label="Activities and Games Gallery"
              title="Playable Activities, Starter Gallery & Visual Activity Builder"
            >
              <XeroIcon emoji="🎮" size={15} />
              <span className="desktop-gov-label">Activities</span>
            </button>
          )}
          {showGovernanceMenu && (
            <button
              type="button"
              className="btn desktop-gov-btn desktop-gov-icon-btn"
              data-testid="desktop-governance-btn"
              onClick={() =>
                openDesktopGovernance('', governancePendingCount > 0 ? 'manage' : 'lands')
              }
              aria-label="Land Governance & Proposals"
              title="Land DAO Governance, Governed Lands & Proposals"
            >
              <XeroIcon emoji="🏛️" size={17} />
            </button>
          )}
          <NotificationCenter
            user={user}
            variant="desktop"
            refreshSignal={notifRefreshSignal}
            pendingApprovals={pendingApprovals}
            onApprovalResolved={handleDesktopApprovalResolved}
            onAction={handleNotificationAction}
          />
          {user ? (
            <button
              type="button"
              className="btn"
              data-testid="desktop-profile-btn"
              onClick={() => {
                setProfileInitialSection('');
                setProfileHandle(user.username || user.id);
                restoreDesktopWin('profile');
              }}
              title="Open your public profile, edit @username, bio, icon & header banner"
            >
              <UserHandleBadge user={user} fallback="Creator" size="sm" />
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => setLoginOpen(true)}>
              <XeroIcon emoji="🔐" size={16} /> Sign In
            </button>
          )}
        </div>
      </header>

      <main className="desktop-main">
        <div
          className={`desktop-map-layout ${
            sidebarMinimized ? 'is-sidebar-minimized' : ''
          } ${sidebarExpanded && !sidebarMinimized ? 'is-sidebar-expanded' : ''}`.trim()}
          data-testid="desktop-map-layout"
          data-sidebar-minimized={sidebarMinimized ? 'true' : 'false'}
          data-sidebar-expanded={sidebarExpanded ? 'true' : 'false'}
        >
          <div className="desktop-map-stage" ref={mapStageRef}>
            <MapView3D
              sculptures={mapViewSculptures}
              parcels={parcels}
              draftParcels={draftParcels}
              user={user}
              ownedParcelIds={ownedParcelIds}
              selectedDraftId={selectedDraftId}
              drawMode={drawMode}
              mintLandMode={sidebarTab === 'land' || drawMode}
              viewMode={viewMode}
              autoSwitchedHint={autoSwitchedHint}
              userLocation={userLocation}
              focusArea={
                areaFilter === 'nearby' &&
                Boolean(userLocation) &&
                (nearbyCategory === 'land'
                  ? groupedLands.nearbyLands.length > 0
                  : nearbyMatches.length > 0)
              }
              selectedSculptureId={selected?.id || lastSculpture?.id || ''}
              selectedParcelId={selectedLandParcelId}
              shareHighlightParcelId={shareHighlightParcelId}
              initialView={mapViewport}
              focusTarget={mapFocusTarget}
              onViewportChange={handleViewportChange}
              config={config}
              onSelectSculpture={openSculpture}
              onEditSculpture={openSculpture}
              onDeleteSculpture={(sc) => {
                setDeleteConfirmError('');
                setDeleteConfirmSculpture(sc);
              }}
              onCopySculptureLink={handleCopySculptureShareLink}
              onApprovePendingPreview={
                user?.id
                  ? (sc) => {
                      const reqItem =
                        sc?.pendingRequest ||
                        (pendingApprovals || []).find((r) => r?.id === sc?.pendingRequestId) ||
                        (sc?.pendingRequestId
                          ? {
                              id: sc.pendingRequestId,
                              parcelId: sc.parcelId || '',
                              summaryTitle: sc.title || 'Transaction'
                            }
                          : null);
                      if (reqItem?.id) handleApprovePendingFromPreview(reqItem);
                    }
                  : null
              }
              onRejectPendingPreview={
                user?.id
                  ? (sc) => {
                      const reqItem =
                        sc?.pendingRequest ||
                        (pendingApprovals || []).find((r) => r?.id === sc?.pendingRequestId) ||
                        (sc?.pendingRequestId
                          ? {
                              id: sc.pendingRequestId,
                              parcelId: sc.parcelId || '',
                              summaryTitle: sc.title || 'Transaction'
                            }
                          : null);
                      if (reqItem?.id) handleRejectPendingFromPreview(reqItem);
                    }
                  : null
              }
              pendingActionBusyId={previewApprovalBusyId}
              pendingActionBusyType={previewApprovalBusyAction}
              pendingActionSlowId={previewApprovalSlowId}
              onSelectParcel={handleLandNameActivate}
              onOpenLandPreview={openLandShowcase}
              onNavigateParcel={(land, opts) => focusLandOnMap(land, opts)}
              onNavigateSculpture={(sc, opts) => {
                if (!sc) return;
                setLastSculpture(sc);
                focusLandForSculpture(sc, opts);
              }}
              onAddDraftRectangle={handleAddDraftRectangle}
              onToggleDrawMode={() => {
                setSidebarTab('land');
                setDrawMode((cur) => {
                  const next = !cur;
                  resumeDrawAfterDeleteRef.current = next;
                  return next;
                });
              }}
              onSelectDraft={(id) => {
                selectedDraftIdRef.current = id;
                setSelectedDraftId(id);
                setSidebarTab('land');
              }}
              onUpdateDraft={handleUpdateDraft}
              onDraftGestureStart={handleDraftGestureStart}
              onDraftGestureEnd={handleDraftGestureEnd}
              onAdd3DItemForParcel={handleOpenAddLandItem}
              onTitleParcel={(p) => setTitleModalTarget({ mode: 'owned', parcel: p })}
              onCopyParcelShareLink={handleCopyParcelShareLink}
              onViewModeChange={(nextMode) => setViewMode(nextMode)}
              onDismissAuto3dHint={() => setAutoSwitchedHint(false)}
              showCameraSnapshotBtn={
                snapshotEligible && Number(snapshotStatus?.readySnapshotCount || 0) > 1
              }
              cameraSnapshotCount={Number(snapshotStatus?.readySnapshotCount || 0)}
              onOpenCameraSnapshots={() => {
                setSnapshotHubOpen(true);
                restoreDesktopWin('snapshots');
              }}
              renderPaused={desktopMapRenderPaused}
              onActive3DLandsChange={handleActive3DLandsChange}
              homeResetTrigger={mapHomeResetTrigger}
            />
          </div>

          <aside
            className={`card desktop-nearby-panel ${
              sidebarMinimized ? 'is-minimized' : ''
            } ${sidebarExpanded && !sidebarMinimized ? 'is-expanded' : ''}`.trim()}
            aria-label={nearbyCategory === 'land' ? 'Land' : 'Sculptures'}
            data-testid="desktop-nearby-panel"
            data-nearby-category={nearbyCategory}
            data-window-minimized={sidebarMinimized ? 'true' : 'false'}
            data-window-expanded={sidebarExpanded ? 'true' : 'false'}
          >
            <div
              className="desktop-nearby-header"
              onDoubleClick={(e) => {
                if (isInteractiveHeaderTarget(e.target)) return;
                e.stopPropagation();
                clearTextSelectionSafely();
                toggleExpandDesktopWin(SIDEBAR_WINDOW_ID, false);
              }}
            >
              <DesktopWindowControls
                compact
                className="is-sidebar-controls"
                viewLabel={sidebarWindowMeta.title}
                minimizeTestId="desktop-win-minimize-sidebar"
                expandTestId="desktop-win-expand-sidebar"
                isExpandedOverride={sidebarExpanded}
                onMinimizeOverride={() => minimizeDesktopWin(SIDEBAR_WINDOW_ID)}
                onToggleExpandOverride={() => toggleExpandDesktopWin(SIDEBAR_WINDOW_ID, false)}
              />
              <div
                className="desktop-nearby-category-tabs"
                role="tablist"
                aria-label="Browse Land or Sculptures"
                data-testid="desktop-nearby-category-tabs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={nearbyCategory === 'land'}
                  className={`desktop-nearby-category-tab ${
                    nearbyCategory === 'land' ? 'is-active' : ''
                  }`}
                  data-testid="desktop-nearby-tab-land"
                  onClick={() => selectNearbyCategory('land')}
                >
                  <XeroIcon emoji="🗺️" size={19} />
                  <span>Land</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={nearbyCategory === 'sculptures'}
                  className={`desktop-nearby-category-tab ${
                    nearbyCategory === 'sculptures' ? 'is-active' : ''
                  }`}
                  data-testid="desktop-nearby-tab-sculptures"
                  onClick={() => selectNearbyCategory('sculptures')}
                >
                  <XeroIcon emoji="🗿" size={19} />
                  <span>Sculptures</span>
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn ${sidebarTab === 'list' ? 'btn-primary' : ''}`}
                style={{ padding: '4px 7px', fontSize: 11, flex: '1 1 auto' }}
                onClick={() => switchSidebarTab('list')}
              >
                <XeroIcon emoji="📍" size={11} /> List
              </button>
              {sidebarTab !== 'leaders' && (
                <button
                  type="button"
                  className={`btn ${sidebarTab === 'market' ? 'btn-primary' : ''}`}
                  data-testid="desktop-sidebar-market-btn"
                  style={{ padding: '4px 7px', fontSize: 11, flex: '1 1 auto' }}
                  onClick={() => switchSidebarTab('market')}
                >
                  <XeroIcon emoji="🛒" size={11} /> Market ({listings.length})
                </button>
              )}
              <button
                type="button"
                className={`btn ${sidebarTab === 'gallery' ? 'btn-primary' : ''}`}
                style={{ padding: '4px 7px', fontSize: 11, flex: '1 1 auto' }}
                onClick={() => switchSidebarTab('gallery')}
              >
                <XeroIcon emoji="🎨" size={11} /> Gallery
              </button>
            </div>

            {sidebarTab !== 'leaders' && sidebarTab !== 'market' && sidebarTab !== 'land' && (
              <>
                <div className="desktop-sidebar-search-row">
                  <input
                    type="search"
                    className="input desktop-sidebar-search-input"
                    data-testid="desktop-sidebar-search-input"
                    placeholder={
                      sidebarTab === 'gallery'
                        ? 'Search screenshots, lands, art, or @creators…'
                        : nearbyCategory === 'land' && sidebarTab === 'list'
                        ? 'Search lands, @owners, GLAND-…, or art…'
                        : 'Search sculptures, lands, or @creators…'
                    }
                    aria-label="Search lands and sculptures"
                    autoComplete="off"
                    value={sidebarSearchQuery}
                    onChange={(e) => setSidebarSearchQuery(e.target.value)}
                  />
                  {sidebarSearchQuery && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs desktop-sidebar-search-clear"
                      aria-label="Clear land search"
                      onClick={() => setSidebarSearchQuery('')}
                    >
                      ✕
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn ${areaFilter === 'nearby' ? 'btn-primary' : ''}`}
                    style={{ padding: '5px 10px', fontSize: 12, flex: 1 }}
                    onClick={() => setAreaFilter('nearby')}
                  >
                    Near Me
                  </button>
                  <button
                    type="button"
                    className={`btn ${areaFilter === 'all' ? 'btn-primary' : ''}`}
                    style={{ padding: '5px 10px', fontSize: 12, flex: 1 }}
                    onClick={() => setAreaFilter('all')}
                  >
                    Global
                  </button>
                </div>
              </>
            )}

            {sidebarTab === 'list' &&
              nearbyCategory === 'sculptures' &&
              areaFilter === 'nearby' &&
              userLocation &&
              nearbyMatches.length === 0 &&
              sculptures.length > 0 && (
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  No sculptures within {nearbyRadiusLabel} yet — showing all global sculptures sorted closest first.
                </div>
              )}

            {sidebarTab === 'list' &&
              nearbyCategory === 'land' &&
              areaFilter === 'nearby' &&
              userLocation &&
              groupedLands.autoFallbackToAll &&
              groupedLands.allLands.length > 0 && (
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  No lands within {nearbyRadiusLabel} yet — showing all global lands sorted closest first.
                </div>
              )}

            {sidebarTab === 'list' && closestViewerArtworkPreview && (
              <div
                className="desktop-closest-land-preview-card"
                data-testid="desktop-closest-land-preview"
                data-parcel-id={closestViewerArtworkPreview.land.parcelId}
                data-featured-sculpture-id={closestViewerArtworkPreview.featuredArtwork.id}
                role="button"
                tabIndex={0}
                title={`Preview artwork on closest land: ${getLiveLandName(
                  closestViewerArtworkPreview.land,
                  closestViewerArtworkPreview.land.displayName || 'Land'
                )}`}
                onClick={() => openSculpture(closestViewerArtworkPreview.featuredArtwork)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openSculpture(closestViewerArtworkPreview.featuredArtwork);
                  }
                }}
              >
                <LandCardBackground
                  land={closestViewerArtworkPreview.land}
                  sculptures={closestViewerArtworkPreview.land.sculptures}
                  allowWebgl={true}
                />
                <div className="desktop-closest-land-preview-inner">
                  <div className="desktop-closest-land-preview-thumb">
                    <SculptureThumbnail
                      sculpture={closestViewerArtworkPreview.featuredArtwork}
                      variant="square"
                      hideBadge={true}
                      allowWebgl={true}
                    />
                  </div>
                  <div className="desktop-closest-land-preview-info">
                    <div className="desktop-closest-land-preview-kicker">
                      <span className="badge teal" style={{ fontSize: 10 }}>
                        <XeroIcon emoji="📍" size={13} /> Closest Land Art
                      </span>
                      {closestViewerArtworkPreview.distanceLabel && (
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--accent)' }}>
                          {closestViewerArtworkPreview.distanceLabel}
                        </span>
                      )}
                    </div>
                    <strong className="desktop-closest-land-preview-art-title">
                      {closestViewerArtworkPreview.featuredArtwork.title || '3D Artwork'}
                    </strong>
                    <div className="desktop-closest-land-preview-sub">
                      <span>
                        on{' '}
                        {getLiveLandName(
                          closestViewerArtworkPreview.land,
                          closestViewerArtworkPreview.land.displayName || 'Land'
                        )}
                      </span>
                      {closestViewerArtworkPreview.artworkCount > 1 && (
                        <span> · +{closestViewerArtworkPreview.artworkCount - 1} more</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {sidebarTab === 'land' ? (
              <DesktopLandBuilderPanel
                draftParcels={draftParcels}
                ownedParcels={ownedUserParcels}
                recentlyMintedParcels={recentlyMintedParcels}
                selectedDraftId={selectedDraftId}
                drawMode={drawMode}
                onToggleDrawMode={() =>
                  setDrawMode((cur) => {
                    const next = !cur;
                    resumeDrawAfterDeleteRef.current = next;
                    return next;
                  })
                }
                onSelectDrawTool={() => {
                  resumeDrawAfterDeleteRef.current = true;
                  setDrawMode(true);
                }}
                onAddDraftAtCenter={handleAddDraftAtCenter}
                onSelectDraft={(id) => {
                  selectedDraftIdRef.current = id;
                  setSelectedDraftId(id);
                  const idStr = String(id || '').trim();
                  if (idStr.startsWith('owned:')) {
                    const pid = idStr.slice(6).trim();
                    resumeDrawAfterDeleteRef.current = false;
                    setDrawMode(false);
                    if (pid) {
                      updateSelectedLandParcelId(pid);
                      const pidUpper = pid.toUpperCase();
                      const ownedTarget =
                        (ownedUserParcels || []).find(
                          (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
                        ) ||
                        (parcels || []).find(
                          (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
                        ) ||
                        null;
                      if (ownedTarget) {
                        focusLandOnMap(ownedTarget);
                      }
                    }
                  }
                }}
                onUpdateDraft={handleUpdateDraft}
                onRemoveDraft={handleRemoveDraft}
                onClearDrafts={handleClearDrafts}
                onUndoDraft={handleUndoDraftAction}
                onRedoDraft={handleRedoDraftAction}
                canUndo={draftUndoStack.length > 0}
                canRedo={draftRedoStack.length > 0}
                undoLabel={
                  draftUndoStack.length > 0
                    ? draftUndoStack[draftUndoStack.length - 1].label
                    : ''
                }
                hasCopiedDraft={Boolean(copiedLandTemplate)}
                onCopySelectedLand={handleCopySelectedLand}
                onPasteCopiedLand={handlePasteCopiedLand}
                onDraftGestureStart={handleDraftGestureStart}
                onDraftGestureEnd={handleDraftGestureEnd}
                onMintDraft={handleMintDraft}
                onMintAll={handleMintAll}
                onUpdateOwnedVolume={handleUpdateOwnedVolume}
                onOpenAddLandItem={handleOpenAddLandItem}
                onOpenTitleOwned={(parcel) => setTitleModalTarget({ mode: 'owned', parcel })}
                onCopyOwnedShareLink={handleCopyParcelShareLink}
                onToggleFreezeParcel={handleToggleFreezeParcel}
                onOpenLandManagement={(pid) => openDesktopLandManagement(pid || '')}
                onOpenProfileLimits={
                  user
                    ? () => {
                        setProfileInitialSection('limits');
                        setProfileHandle(user.username || user.id);
                        restoreDesktopWin('profile');
                      }
                    : null
                }
                mintLimitError={mintLimitError}
                mintStatus={myLands?.mintStatus || null}
                autoMintQueued={autoMintQueued}
                onCancelAutoMint={() => cancelAutoMintQueue({ markPaused: true })}
                onDismissMintLimitError={() => cancelAutoMintQueue({ clearError: true })}
                mintBusy={mintBusy}
                landStatus={landStatus}
                cameraBearingDeg={
                  Number.isFinite(Number(mapViewport?.bearing))
                    ? Number(mapViewport.bearing)
                    : viewMode === 'isometric'
                    ? 315
                    : viewMode === '3d'
                    ? 325
                    : 0
                }
                user={user}
                pairingCode={mcpState?.activePairing?.code || mcpState?.pairings?.[0]?.code || ''}
                publicUrl={config?.publicUrl || ''}
                apiOrigin={API_BASE || window.location.origin}
                config={config}
                onSignIn={() => setLoginOpen(true)}
              />
            ) : sidebarTab === 'market' ? (
              <div className="desktop-nearby-list" aria-label="SPRAY.LAND Marketplace">
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--accent)', padding: '2px 2px 6px' }}>
                  Every trade pays: 5% Platform · 3% Agent Steward · 2% Human Contributors Pool · 90% Seller
                </div>
                {marketNotice && (
                  <div className="card" style={{ padding: 8, fontSize: 11, color: 'var(--accent)', marginBottom: 6 }}>
                    {marketNotice}
                  </div>
                )}
                {listings.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: '12px 4px' }}>
                    No active NFT listings yet. Open any owned sculpture to list it for sale.
                  </div>
                ) : (
                  listings.map((lst) => (
                    <div key={lst.id} className="desktop-nearby-item" style={{ cursor: 'default' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                        <strong style={{ fontSize: 12.5 }}>{lst.sculptureTitle || lst.sculptureId}</strong>
                        <span className="badge teal" style={{ fontSize: 11 }}>{lst.priceEth} ETH</span>
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>{getLiveLandName(lst)} · Seller:</span>
                        <UserHandleBadge
                          user={{
                            id: lst.sellerSub,
                            username: lst.sellerUsername,
                            sellerName: lst.sellerName,
                            avatarImage: lst.sellerAvatar
                          }}
                          fallback="Seller"
                          size="xs"
                          onClick={
                            lst.sellerUsername || lst.sellerSub
                              ? () => setProfileHandle(lst.sellerUsername || lst.sellerSub)
                              : null
                          }
                        />
                      </div>
                      {lst.splits && (
                        <div className="mono" style={{ fontSize: 10, color: 'var(--accent-gold)', marginTop: 4 }}>
                          5% Plat ({lst.splits.platform?.amountEth} ETH) · 3% Agent ({lst.splits.agentSteward?.amountEth} ETH) · 2% Humans ({lst.splits.humanContributors?.poolEth} ETH)
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button
                          type="button"
                          className={`btn btn-primary${marketBusyId === lst.id ? ' is-spray-pending' : ''}`}
                          style={{ padding: '4px 10px', fontSize: 11 }}
                          disabled={marketBusyId === lst.id}
                          onClick={() => handleBuyListing(lst)}
                        >
                          {marketBusyId === lst.id ? (
                            <SprayCanPendingLoader size={14} label="Settling…" />
                          ) : (
                            `Buy (${lst.priceEth} ETH)`
                          )}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : sidebarTab === 'leaders' ? (
              <div className="desktop-nearby-list" aria-label="Creator Leaderboard">
                {creatorLeaderboard.length === 0 && dualLeaders.humanArtists.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 4px' }}>
                    No builders ranked yet.
                  </div>
                ) : (
                  (dualLeaders.humanArtists.length > 0
                    ? dualLeaders.humanArtists.map((h) => ({
                        key: h.userId,
                        profileId: h.username || h.userId,
                        userId: h.userId,
                        username: h.username || '',
                        avatarImage: h.avatarImage || '',
                        sculptures: h.sculptureCount,
                        parcelCount: h.parcelsVisited,
                        metaText: `${h.totalXp} XP · ${h.landsAwakened} awakened`
                      }))
                    : creatorLeaderboard.map((c) => ({
                        key: c.key,
                        profileId: c.profileId || '',
                        userId: c.creatorSub || '',
                        username: c.username || '',
                        avatarImage: c.avatarImage || '',
                        sculptures: c.sculptures,
                        parcelCount: c.parcelCount,
                        metaText: `${c.voxels.toLocaleString()} total 3D blocks`
                      }))
                  ).map((entry, idx) => (
                    <div
                      key={entry.key}
                      className="desktop-nearby-item"
                      style={{ cursor: entry.profileId ? 'pointer' : 'default' }}
                      onClick={() => entry.profileId && setProfileHandle(entry.profileId)}
                      role={entry.profileId ? 'button' : undefined}
                      tabIndex={entry.profileId ? 0 : undefined}
                      onKeyDown={(e) => {
                        if (entry.profileId && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          setProfileHandle(entry.profileId);
                        }
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, width: '100%' }}>
                        <strong style={{ fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span>#{idx + 1}</span>
                          <UserHandleBadge
                            user={{
                              id: entry.userId,
                              username: entry.username,
                              avatarImage: entry.avatarImage
                            }}
                            fallback="Creator"
                            size="xs"
                          />
                        </strong>
                        <span className="badge teal" style={{ fontSize: 10 }}>
                          {entry.sculptures} art · {entry.parcelCount} land
                        </span>
                      </div>
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        {entry.metaText}
                      </span>
                    </div>
                  ))
                )}
              </div>
            ) : sidebarTab === 'gallery' ? (
              <DesktopGalleryMasonry
                scrollRef={galleryScrollRef}
                loadMoreRef={galleryLoadMoreRef}
                pageSize={GALLERY_PAGE_SIZE}
                galleryFilter={galleryFilter}
                onChangeFilter={setGalleryFilter}
                areaFilter={areaFilter}
                onSwitchToGlobal={() => setAreaFilter('all')}
                searchQuery={sidebarSearchQuery}
                sidebarExpanded={sidebarExpanded}
                onToggleExpand={() => toggleExpandDesktopWin(SIDEBAR_WINDOW_ID, false)}
                columnCount={computeMasonryColumnCount({
                  expanded: sidebarExpanded,
                  viewportWidth: galleryViewportWidth
                })}
                publicSnapshotsLoading={publicSnapshotsLoading}
                publicSnapshotsError={publicSnapshotsError}
                onRetrySnapshots={() => fetchPublicSnapshotsPage({ offset: 0, append: false })}
                totalSnapshotCount={filteredGallerySnapshots.length}
                globalSnapshotCount={allPublicGallerySnapshots.length}
                totalArtCount={filteredSidebarSculptures.length}
                visibleEntries={visibleGalleryEntries}
                totalEntryCount={galleryEntries.length}
                hasMoreItems={hasMoreGalleryItems}
                hasMoreServerSnapshots={publicSnapshotsHasMore}
                loadingMoreServerSnapshots={publicSnapshotsLoadingMore}
                onLoadMore={loadMoreGalleryItems}
                activeSculptureId={selected?.id || lastSculpture?.id || ''}
                ownedParcelIds={ownedParcelIds}
                copiedId={copiedId}
                onCopiedId={(id) => {
                  setCopiedId(id);
                  setTimeout(() => setCopiedId(''), 1800);
                }}
                getLiveLandName={getLiveLandName}
                onOpenSculpture={openSculpture}
                onOpenSnapshot={(snap) => {
                  setActiveSnapshotGalleryList(filteredGallerySnapshots);
                  setActiveNotifSnapshot(snap);
                }}
                onVisitLand={(landTarget) => {
                  if (!landTarget?.parcelId) return;
                  setActiveNotifSnapshot(null);
                  setActiveSnapshotGalleryList([]);
                  if (sidebarExpanded) {
                    toggleExpandDesktopWin(SIDEBAR_WINDOW_ID, false);
                  }
                  openLandShowcase(landTarget);
                }}
                onOpenProfile={(handle) => {
                  if (!handle) return;
                  setProfileInitialSection('');
                  setProfileHandle(handle);
                  restoreDesktopWin('profile');
                }}
                onMarkSculptureInteracted={markSculptureCardInteracted}
              />
            ) : nearbyCategory === 'land' ? (
              <div
                className="desktop-nearby-list"
                data-testid="desktop-nearby-lands-list"
                aria-label="Lands"
              >
                {filteredSidebarLands.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: '12px 4px' }}>
                    {sidebarSearchQuery.trim()
                      ? `No lands match "${sidebarSearchQuery.trim()}".`
                      : 'No lands here yet. Click Mint Land above to draw a 3D parcel on the map!'}
                  </div>
                ) : (
                  <>
                    {visibleSidebarLands.map((land) => {
                      const pidUpper = String(land.parcelId || '').toUpperCase();
                      const isSelectedLand =
                        Boolean(selectedLandParcelId) && selectedLandParcelId === land.parcelId;
                      const isActive3dLand = active3dLandSet.has(pidUpper);
                      const allowCardWebgl = Boolean(
                        isActive3dLand || isSelectedLand || interactedLandIds.has(pidUpper)
                      );
                      const isOwned = isLandOwnedByUser(land, { user, ownedParcelIds });
                      const exp = land.expiration;
                      const expBadgeClass =
                        exp.state === 'expired' || exp.state === 'expiring-soon'
                          ? 'badge danger'
                          : exp.state === 'expiring' || exp.state === 'dormant'
                          ? 'badge gold'
                          : 'badge teal';
                      const liveTitle = getLiveLandName(land, land.displayName || 'Land');

                      return (
                        <div
                          key={land.parcelId}
                          role="button"
                          tabIndex={0}
                          className={`desktop-nearby-item desktop-land-item has-preview-bg ${
                            isSelectedLand ? 'is-selected' : ''
                          } ${isOwned ? 'is-owned' : ''}`}
                          data-testid="desktop-land-item"
                          data-parcel-id={land.parcelId}
                          data-selected={isSelectedLand ? 'true' : 'false'}
                          data-active-3d-land={isActive3dLand ? 'true' : 'false'}
                          data-owned={isOwned ? 'true' : 'false'}
                          title={
                            isSelectedLand
                              ? `Click again to open details for ${liveTitle}`
                              : `Click to zoom to & select ${liveTitle}`
                          }
                          onPointerEnter={() => markLandCardInteracted(pidUpper)}
                          onFocus={() => markLandCardInteracted(pidUpper)}
                          onClick={() => {
                            markLandCardInteracted(pidUpper);
                            handleLandNameActivate(land);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              markLandCardInteracted(pidUpper);
                              handleLandNameActivate(land);
                            }
                          }}
                        >
                          <LandCardBackground
                            land={land}
                            sculptures={land.sculptures}
                            allowWebgl={allowCardWebgl}
                          />
                        <div className="desktop-land-item-content">
                        <div className="desktop-land-item-top">
                          <div className="desktop-land-item-title-wrap">
                            <strong className="desktop-land-item-title">{liveTitle}</strong>
                            {isOwned && (
                              <span className="badge gold" style={{ fontSize: 9.5 }}>
                                Owned
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            {land.distanceLabel && (
                              <span className="badge teal" style={{ fontSize: 10, flexShrink: 0 }}>
                                {land.distanceLabel} away
                              </span>
                            )}
                            <button
                              type="button"
                              className={`btn btn-xs ${copiedId === land.parcelId ? 'is-copy-confirmed' : ''}`}
                              data-testid="desktop-land-share-btn"
                              style={{ padding: '4px 8px', minWidth: 30, minHeight: 28 }}
                              onClick={async (e) => {
                                e.stopPropagation();
                                const shareUrl = buildLandOgShareUrl({
                                  parcelId: land.parcelId,
                                  customName: land.customName || liveTitle,
                                  landName: liveTitle
                                });
                                const opened = openShareHub({
                                  kind: 'land',
                                  parcelId: land.parcelId,
                                  parcel: land,
                                  title: liveTitle,
                                  landName: liveTitle,
                                  subtitle: land.parcelId,
                                  shareUrl,
                                  isOwnLand: Boolean(ownedParcelIds.includes(land.parcelId))
                                });
                                if (!opened) {
                                  await handleCopyParcelShareLink(land);
                                  setCopiedId(land.parcelId);
                                  setTimeout(() => setCopiedId(''), 1800);
                                }
                              }}
                              aria-label={`Share ${liveTitle}`}
                              title={`Share ${liveTitle} (link, X, Instagram, QR & more)`}
                            >
                              {copiedId === land.parcelId ? '✓' : <ShareIcon size={15} />}
                            </button>
                          </div>
                        </div>

                        <div className="desktop-land-item-meta">
                          <span className="badge" style={{ fontSize: 10 }}>
                            <XeroIcon emoji="🎨" size={10} /> {land.sculptures.length}{' '}
                            {land.sculptures.length === 1 ? 'sculpture' : 'sculptures'}
                          </span>
                          {exp.state !== 'permanent' && (
                            <span
                              className="land-preview-timer-group"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <span
                                className={expBadgeClass}
                                style={{ fontSize: 9.5 }}
                                title={exp.detailText}
                              >
                                <XeroIcon emoji={exp.state === 'expired' ? '⏱️' : '⏳'} size={10} />{' '}
                                {exp.badgeText}
                              </span>
                              <InfoTip title="What This Countdown Means" mode="popover">
                                {exp.detailText}. Visit this land in person on{' '}
                                <strong>Mobile AR</strong> and place 3D artwork to make ownership
                                permanent (turns from <strong>Amber</strong> to{' '}
                                <strong>Neon Pink</strong>).
                              </InfoTip>
                            </span>
                          )}
                          {land.isFrozen && (
                            <span className="badge" style={{ fontSize: 9.5 }}>
                              ❄️ Frozen
                            </span>
                          )}
                        </div>

                        {land.description && (
                          <div className="desktop-land-item-desc">{land.description}</div>
                        )}

                        <div className="desktop-land-item-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ padding: '5px 11px', fontSize: 11.5 }}
                            data-testid="desktop-land-inspect-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              openLandShowcase(land);
                            }}
                          >
                            <XeroIcon emoji="🧊" size={13} /> Inspect Land
                          </button>
                          {isOwned && (
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '5px 10px', fontSize: 11.5 }}
                              data-testid="desktop-land-manage-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                openDesktopLandManagement(land.parcelId);
                              }}
                              title={`Manage ${liveTitle}`}
                            >
                              <XeroIcon emoji="⚙️" size={15} /> Manage
                            </button>
                          )}
                        </div>
                        </div>
                        </div>
                      );
                    })}
                    {filteredSidebarLands.length > visibleSidebarLands.length && (
                      <button
                        type="button"
                        className="btn"
                        data-testid="desktop-sidebar-show-more-btn"
                        style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                        onClick={() => setSidebarVisibleCount((c) => c + SIDEBAR_PAGE_SIZE)}
                      >
                        Show more ({filteredSidebarLands.length - visibleSidebarLands.length} remaining)
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="desktop-nearby-list" data-testid="desktop-nearby-sculptures-list">
              {filteredSidebarSculptures.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)', padding: '12px 4px' }}>
                  {sidebarSearchQuery.trim()
                    ? `No sculptures match "${sidebarSearchQuery.trim()}".`
                    : 'No published sculptures on the map yet. Pair or open SPRAY.LAND on your mobile phone to create the first piece nearby!'}
                </div>
              ) : (
                <>
                  {visibleSidebarSculptures.map((sc) => {
                    const isActive = (selected?.id || lastSculpture?.id) === sc.id;
                    const scPidUpper = String(sc.parcelId || '').trim().toUpperCase();
                    const allowThumbWebgl = Boolean(
                      isActive ||
                        (scPidUpper && active3dLandSet.has(scPidUpper)) ||
                        interactedSculptureIds.has(sc.id)
                    );
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        className={`desktop-nearby-item desktop-sculpture-item-row ${isActive ? 'is-selected' : ''}`}
                        data-testid="desktop-sculpture-item"
                        onPointerEnter={() => markSculptureCardInteracted(sc.id)}
                        onFocus={() => markSculptureCardInteracted(sc.id)}
                        onClick={() => openSculpture(sc)}
                      >
                        <SculptureThumbnail
                          sculpture={sc}
                          variant="square"
                          size={52}
                          hideBadge
                          testId="desktop-sculpture-square-thumb"
                          allowWebgl={allowThumbWebgl}
                        />
                        <div className="desktop-sculpture-item-info">
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                            <strong style={{ fontSize: 13, textAlign: 'left' }}>{sc.title}</strong>
                            {sc.distanceMeters !== null && (
                              <span className="badge teal" style={{ fontSize: 10 }}>
                                {formatDistanceLabel(sc.distanceMeters, unitSystem)}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <span className="badge" style={{ fontSize: 10 }}>
                              {getLiveLandName(sc)}
                            </span>
                            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                              {sc.modelType === 'custom-3d'
                                ? `${String(sc.customModel?.format || '3D').toUpperCase()} Model`
                                : `${sc.voxelCount || sc.voxels?.length || 0} blocks`}{' '}
                              · PoL {sc.polScore}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredSidebarSculptures.length > visibleSidebarSculptures.length && (
                    <button
                      type="button"
                      className="btn"
                      data-testid="desktop-sidebar-show-more-btn"
                      style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                      onClick={() => setSidebarVisibleCount((c) => c + SIDEBAR_PAGE_SIZE)}
                    >
                      Show more ({filteredSidebarSculptures.length - visibleSidebarSculptures.length}{' '}
                      remaining)
                    </button>
                  )}
                </>
              )}
            </div>
            )}
          </aside>
        </div>
      </main>

      {pairOpen && (
        <DesktopWindowSlot id="pair" title="Pairing">
        <div className="modal-backdrop" onClick={() => setPairOpen(false)}>
          <div
            className="modal-card wide pair-hub-modal"
            data-testid="pair-phone-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <DesktopWindowControls viewLabel="Pairing" />
              <div className="pair-modal-title-wrap">
                <h2 className="modal-title">
                  <XeroIcon emoji="🔗" size={22} /> Pairing
                </h2>
                <p className="pair-modal-subtitle">
                  Connect your phone or your AI agent using the codes below.
                </p>
              </div>
              <div className="modal-header-actions">
                <GlobalNotificationBell compact testId="pair-modal-notif-bell-btn" />
                <button
                  type="button"
                  className="btn"
                  onClick={() => setPairOpen(false)}
                  aria-label="Close pairing modal"
                >
                  <XeroIcon emoji="❌" size={15} />
                </button>
              </div>
            </div>

            <div className="pair-two-col-grid" data-testid="pair-two-col-grid">
              <PairWorkbench3D
                inModal
                mode="phone-only"
                onPhonePairedChange={(paired) => setDesktopPhonePaired(Boolean(paired))}
              />

              {/* Right Column: AI Agent Pairing (MCP) */}
              <div
                className="card pair-col-card pair-agent-accordion"
                data-testid="pair-agent-accordion"
              >
                <button
                  type="button"
                  className="pair-agent-accordion-trigger pair-agent-col-header"
                  data-testid="pair-agent-reveal-toggle"
                  aria-expanded={agentPairExpanded}
                  onClick={() => setAgentPairExpanded((prev) => !prev)}
                >
                  <div className="pair-card-title">
                    <XeroIcon emoji="🤖" size={18} />
                    <span>Agent Pairing (MCP)</span>
                  </div>
                  <div className="pair-agent-trigger-right">
                    {(mcpState.needsRepair || mcpState.expiringSoon || mcpState.mcpActive) && (
                      <span
                        className={`badge ${
                          mcpState.needsRepair
                            ? 'danger'
                            : mcpState.expiringSoon
                            ? 'gold'
                            : 'teal'
                        }`}
                      >
                        {mcpState.needsRepair
                          ? '⚠️ Re-pair'
                          : mcpState.expiringSoon
                          ? '⏳ Expiring Soon'
                          : mcpState.activePairing?.keyConnected
                          ? '🟢 Connected'
                          : '🟢 Active'}
                      </span>
                    )}
                    <span className="pair-agent-caret">
                      {agentPairExpanded ? '▴' : '▾'}
                    </span>
                  </div>
                </button>

                <p className="pair-col-desc" data-testid="pair-agent-col-desc">
                  Connect an AI agent (like <SupportedAgentLinks />) so it can help build and place 3D art on your lands.
                </p>

                {agentPairExpanded && (
                  <div className="pair-agent-body" data-testid="pair-agent-structured-steps">
                    {user && (mcpState.needsRepair || mcpState.expiringSoon) && (
                      <div
                        className="desktop-repair-banner"
                        data-testid="desktop-repair-banner"
                        role="alert"
                        style={{ marginBottom: 10 }}
                      >
                        <span>
                          🔗{' '}
                          {mcpState.expiringSoon
                            ? `Your agent code (${mcpState.activePairing?.code || 'MCP'}) expires soon. Create a new code below.`
                            : `Your last agent code (${mcpState.latestPairing?.code || 'MCP'}) ${
                                mcpState.repairReason === 'disconnected' ? 'was disconnected' : 'expired'
                              }. Create a new code below.`}
                        </span>
                      </div>
                    )}
                    {!user ? (
                      <div className="pair-agent-signin-box">
                        <p className="pair-agent-signin-text">
                          Sign in to get your personal agent pairing code.
                        </p>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => {
                            setPairOpen(false);
                            setLoginOpen(true);
                          }}
                        >
                          <XeroIcon emoji="🔐" size={13} /> Sign In to Pair Agent
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="pair-agent-code-stage">
                          <span className="pair-code-label">AGENT PAIRING CODE</span>
                          {(() => {
                            const displayMcpCode =
                              mcpState.activePairing?.code || mcpState.pairings?.[0]?.code || '';
                            const handleCopyMcpCode = async () => {
                              if (!displayMcpCode) return;
                              await copyToClipboard(displayMcpCode);
                              setCopiedMcpCode(true);
                              setMcpNotice(`Copied agent code ${displayMcpCode}.`);
                              clearTimeout(copiedMcpCodeTimerRef.current);
                              copiedMcpCodeTimerRef.current = window.setTimeout(
                                () => setCopiedMcpCode(false),
                                1800
                              );
                            };
                            return (
                              <div className="pair-agent-code-row">
                                <button
                                  type="button"
                                  className={`pair-agent-code-box mono ${
                                    displayMcpCode ? 'is-clickable' : ''
                                  }`}
                                  data-testid="pair-agent-code-value"
                                  disabled={!displayMcpCode}
                                  onClick={handleCopyMcpCode}
                                  title={
                                    displayMcpCode
                                      ? 'Click to copy agent code'
                                      : 'Click New Code below to create one'
                                  }
                                  aria-label={
                                    displayMcpCode
                                      ? `Copy agent pairing code ${displayMcpCode}`
                                      : 'No agent pairing code yet'
                                  }
                                >
                                  <span>{displayMcpCode || 'No code yet'}</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-xs btn-outline pair-agent-code-copy-btn"
                                  data-testid="pair-agent-code-copy-btn"
                                  disabled={!displayMcpCode}
                                  onClick={handleCopyMcpCode}
                                  title="Copy agent pairing code"
                                  aria-label="Copy agent pairing code"
                                >
                                  <XeroIcon emoji={copiedMcpCode ? '✅' : '📋'} size={13} />
                                  <span>{copiedMcpCode ? 'Copied' : 'Copy'}</span>
                                </button>
                              </div>
                            );
                          })()}

                          <button
                            type="button"
                            className="btn btn-sm btn-primary pair-agent-primary-btn"
                            data-testid="pair-agent-generate-copy-btn"
                            onClick={async () => {
                              const created = await api.createMcpPairing({
                                apiOrigin: API_BASE || window.location.origin
                              });
                              const updated = await api.listMcpPairings();
                              setMcpState(updated);
                              const prompt =
                                created.ownerPrompt ||
                                buildPropertyOwnerPrompt({
                                  apiOrigin: API_BASE || window.location.origin,
                                  pairingCode: created.pairing?.code,
                                  ownerAddress: user.activeMintRecipient || user.walletAddress
                                });
                              setAgentPairPromptPreview(prompt);
                              await copyToClipboard(prompt);
                              setMcpNotice(
                                `Created code ${created.pairing?.code} and copied setup instructions.`
                              );
                            }}
                          >
                            <XeroIcon emoji="🔑" size={13} /> New Code &amp; Copy Instructions
                          </button>

                          <div className="pair-agent-status-row">
                            <span className={`badge ${mcpState.mcpActive ? 'teal' : ''}`}>
                              {mcpState.mcpActive
                                ? mcpState.activePairing?.keyConnected
                                  ? '🟢 Agent Connected'
                                  : 'Waiting for Agent'
                                : 'Not Connected'}
                            </span>
                            {mcpState.activePairing && (
                              <button
                                type="button"
                                className="btn btn-xs btn-danger"
                                onClick={async () => {
                                  await api.disconnectMcpPairing(mcpState.activePairing.code);
                                  const updated = await api.listMcpPairings();
                                  setMcpState(updated);
                                  setAgentPairPromptPreview('');
                                  setMcpNotice('Disconnected agent.');
                                }}
                              >
                                Disconnect
                              </button>
                            )}
                          </div>
                        </div>

                        <ol className="pair-quick-steps">
                          <li><strong>Click New Code &amp; Copy Instructions</strong> above.</li>
                          <li><strong>Paste into your AI agent</strong> (<SupportedAgentLinks />) to connect.</li>
                        </ol>

                        {mcpNotice && (
                          <div className="status-banner" role="status" style={{ marginTop: 10 }}>
                            {mcpNotice}
                          </div>
                        )}

                        {agentPairPromptPreview && (
                          <textarea
                            readOnly
                            className="land-agent-preview"
                            aria-label="MCP agent pairing instructions"
                            value={agentPairPromptPreview}
                            rows={4}
                            style={{ marginTop: 8 }}
                          />
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        </DesktopWindowSlot>
      )}

      {adminOpen && user?.isAdmin && (
        <DesktopWindowSlot id="admin" title="Admin Moderation">
        <div className="modal-backdrop" onClick={() => setAdminOpen(false)}>
          <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <DesktopWindowControls viewLabel="Admin Moderation" />
              <h2 className="modal-title">
                <XeroIcon emoji="🛡️" size={20} /> Admin Moderation
              </h2>
              <div className="modal-header-actions">
                <GlobalNotificationBell compact testId="admin-modal-notif-bell-btn" />
                <button type="button" className="btn" onClick={() => setAdminOpen(false)}>
                  <XeroIcon emoji="❌" size={15} />
                </button>
              </div>
            </div>
            <AdminPanel
              user={user}
              config={config}
              onModerationChange={refreshData}
              onSelectSculpture={(sc) => {
                setAdminOpen(false);
                openSculpture(sc);
              }}
              onJumpToLocation={(lat, lng, label, meta = {}) => {
                const cLat = Number(lat);
                const cLng = Number(lng);
                if (!isRealGeoCoord(cLat, cLng)) return;
                const parsedZoom = Number(meta?.zoom);
                const focusZoom = Number.isFinite(parsedZoom)
                  ? Math.min(20, Math.max(3, parsedZoom))
                  : 16.5;
                setAdminOpen(false);
                setVisitedParcel(null);
                setMapFocusTarget({
                  lat: cLat,
                  lng: cLng,
                  zoom: focusZoom,
                  label: label || 'Drift Hotspot',
                  nonce: Date.now()
                });
                setMapViewport((prev) => ({
                  ...(prev || {}),
                  lat: cLat,
                  lng: cLng,
                  zoom: focusZoom
                }));
              }}
            />
          </div>
        </div>
        </DesktopWindowSlot>
      )}

      {visitedParcel && (
        <DesktopWindowSlot
          id="plot"
          title={visitedLandWindowTitle}
          defaultExpanded
          isPlotOverlay
          baseZIndex={2050}
        >
        <PlotVisitView
          variant="desktop"
          parcel={visitedParcel.parcel}
          sculptures={visitedParcel.sculptures || []}
          allParcels={parcels}
          user={user}
          ownedParcelIds={ownedParcelIds}
          config={config}
          userLocation={userLocation}
          loading={Boolean(visitedParcel.loading)}
          error={visitedParcel.error || ''}
          approvalNotice={visitedParcel.approvalNotice || null}
          focusSculptureId={visitedParcel.focusSculptureId || ''}
          focusSculptureKey={visitedParcel.focusSculptureKey || ''}
          globalPendingApprovalCount={pendingApprovals.length}
          isWindowFullscreen={
            isWindowExpanded(desktopWinState, 'plot', true) &&
            !isWindowMinimized(desktopWinState, 'plot')
          }
          highlightedShareParcelId={shareHighlightParcelId}
          onSelectNeighborParcel={async (neighborParcel) => {
            if (!neighborParcel?.parcelId) return;
            const hasLocalCoords = Boolean(resolveLandCoords(neighborParcel));
            setVisitedParcel({
              loading: !hasLocalCoords,
              parcel: neighborParcel,
              sculptures: Array.isArray(neighborParcel.sculptures) ? neighborParcel.sculptures : [],
              error: ''
            });
            try {
              const res = await api.getLandDetail(neighborParcel.parcelId);
              if (res?.parcel) {
                setVisitedParcel({
                  loading: false,
                  parcel: res.parcel,
                  sculptures: res.sculptures || [],
                  error: ''
                });
              }
            } catch {
              setVisitedParcel((prev) =>
                prev ? { ...prev, loading: false, error: 'Could not load neighboring land.' } : null
              );
            }
          }}
          onSelectSculpture={(sc) => openSculpture(sc)}
          onOpenManageLand={(pid) => openDesktopLandManagement(pid || '')}
          onOpenPair={() => {
            setVisitedParcel(null);
            setAgentPairExpanded(true);
            openPairModal();
          }}
          onOpenAddLandItem={(pid) => {
            const targetPid = String(pid || visitedParcel?.parcel?.parcelId || '').trim().toUpperCase();
            if (targetPid) setAddItemParcelId(targetPid);
          }}
          onOpenProfile={(handle) => {
            if (handle) setProfileHandle(handle);
          }}
          onRequestLogin={() => setLoginOpen(true)}
          onPlotUpdated={({ parcel: nextParcel, sculptures: nextSculptures } = {}) => {
            setVisitedParcel((prev) =>
              prev
                ? {
                    ...prev,
                    parcel: nextParcel || prev.parcel,
                    sculptures: Array.isArray(nextSculptures) ? nextSculptures : prev.sculptures
                  }
                : prev
            );
            refreshData();
            refreshMyLands();
            refreshPairingAndApprovals();
            setNotifRefreshSignal((n) => n + 1);
          }}
          onJumpToApprovedItem={({ parcelId: jumpPid = '', sculptureId: jumpScId = '', landTitle = '' } = {}) => {
            if (!jumpPid) return;
            const localParcel =
              (parcels || []).find(
                (p) => String(p.parcelId || '').toUpperCase() === String(jumpPid).toUpperCase()
              ) || { parcelId: jumpPid, customName: landTitle };
            dismissBlockingOverlaysForApprovedLandFocus();
            setExpandedDesktopWin('plot', true);
            openLandShowcase(localParcel, {
              focusSculptureId: jumpScId,
              focusSculptureKey: jumpScId ? `jump-approved:${jumpScId}:${Date.now()}` : ''
            });
          }}
          onActiveTargetChange={setPlotActiveTarget}
          onClose={() => {
            setPlotActiveTarget(null);
            setVisitedParcel(null);
          }}
        />
        </DesktopWindowSlot>
      )}

      {selected && (
        <DesktopWindowSlot id="sculpture" title={selected.title || 'Sculpture'}>
        <SculptureModal
          sculpture={selected}
          user={user}
          config={config}
          userLocation={userLocation}
          isDesktop
          allParcels={parcels}
          allSculptures={sculptures}
          onSelectParcel={openLandShowcase}
          onSelectSculpture={openSculpture}
          onRequestLogin={() => setLoginOpen(true)}
          onSculptureUpdated={(updated, extra = {}) => {
            if (!extra?.keepActiveSelection) {
              setSelected(updated);
            }
            setLastSculpture(updated);
            const pushedMap = new Map(
              (Array.isArray(extra?.pushedSiblings) ? extra.pushedSiblings : []).map((p) => [
                p.id,
                p
              ])
            );
            const applyRowUpdate = (s) => {
              if (s.id === updated.id) return { ...s, ...updated };
              const pushed = pushedMap.get(s.id);
              if (!pushed) return s;
              return {
                ...s,
                anchorOffset: {
                  ...(s.anchorOffset || {}),
                  dx: pushed.dx,
                  dy: pushed.dy,
                  dz: pushed.dz
                }
              };
            };
            setSculptures((prev) => {
              let found = false;
              const next = prev.map((s) => {
                if (s.id === updated.id) found = true;
                return applyRowUpdate(s);
              });
              return found ? next : [updated, ...next];
            });
            setVisitedParcel((prev) =>
              prev
                ? {
                    ...prev,
                    sculptures: (prev.sculptures || []).map(applyRowUpdate)
                  }
                : prev
            );
            refreshData();
            refreshMyLands();
          }}
          onSculptureDeleted={(deletedId) => {
            setSculptures((prev) => prev.filter((s) => s.id !== deletedId));
            setLastSculpture((prev) => (prev?.id === deletedId ? null : prev));
            setVisitedParcel((prev) =>
              prev
                ? {
                    ...prev,
                    sculptures: (prev.sculptures || []).filter((s) => s.id !== deletedId)
                  }
                : prev
            );
            refreshData();
            refreshMyLands();
          }}
          onOpenLandManagement={(pid, opts = {}) =>
            openDesktopLandManagement(pid || '', {
              singleLandOnly: Boolean(opts?.singleLandOnly && pid),
              hideWalletInfo: Boolean(opts?.hideWalletInfo)
            })
          }
          onOpenAddLandItem={(pid) => handleOpenAddLandItem(pid)}
          onApprovePending={handleApprovePendingFromPreview}
          onRejectPending={handleRejectPendingFromPreview}
          pendingApprovalBusy={Boolean(
            selected?.pendingRequestId && previewApprovalBusyId === selected.pendingRequestId
          )}
          pendingApprovalError={
            selected?.pendingRequestId
              ? previewApprovalErrors?.[selected.pendingRequestId] || null
              : null
          }
          onClose={closeSelectedSculptureModal}
        />
        </DesktopWindowSlot>
      )}

      {activeAddItemParcel && (
        <DesktopWindowSlot id="add-item" title={`Add to ${addItemLandWindowTitle}`}>
        <AddLandItemModal
          parcel={activeAddItemParcel}
          existingSculptures={activeAddItemSculptures}
          user={user}
          mcpState={mcpState}
          onMcpStateChange={setMcpState}
          onToggleFreeze={handleToggleFreezeParcel}
          onToggleSculptureVisibility={handleToggleSculptureVisibility}
          onSculptureUploaded={async (createdSculpture) => {
            if (createdSculpture?.id) {
              setSculptures((prev) => [
                createdSculpture,
                ...prev.filter((s) => s?.id !== createdSculpture.id)
              ]);
              if (!createdSculpture.isPendingPreview) {
                const mintedPid = String(
                  createdSculpture.parcelId || activeAddItemParcel?.parcelId || ''
                )
                  .trim()
                  .toUpperCase();
                if (mintedPid) {
                  triggerLandShareHighlight(mintedPid);
                  setVisitedParcel((prev) => {
                    const curPid = String(prev?.parcel?.parcelId || '').trim().toUpperCase();
                    if (!prev || curPid !== mintedPid) return prev;
                    const landTitle =
                      prev.parcel?.customName || prev.parcel?.parcelId || 'Land';
                    return {
                      ...prev,
                      approvalNotice: {
                        id: `plot-minted:${createdSculpture.id}:${Date.now()}`,
                        parcelId: prev.parcel.parcelId,
                        sculptureId: createdSculpture.id,
                        title: createdSculpture.title || '3D Model',
                        landTitle,
                        message: `Minted "${createdSculpture.title || '3D Model'}" — now live on "${landTitle}".`,
                        ts: Date.now()
                      }
                    };
                  });
                }
              }
              setAddItemParcelId('');
              openSculpture(createdSculpture);
            }
            await Promise.all([refreshData(), refreshMyLands(), refreshVisitedParcelDetail()]);
          }}
          onSelectSculpture={(sc) => openSculpture(sc)}
          onOpenLandManagement={(pid, opts = {}) =>
            openDesktopLandManagement(pid || '', {
              singleLandOnly: Boolean(opts?.singleLandOnly && pid),
              hideWalletInfo: Boolean(opts?.hideWalletInfo)
            })
          }
          onRequestLogin={() => setLoginOpen(true)}
          onClose={() => setAddItemParcelId('')}
        />
        </DesktopWindowSlot>
      )}

      {titleModalTarget?.parcel && (
        <DesktopWindowSlot id="title-land" title={titleModalWindowLabel}>
        <TitleLandModal
          mode={titleModalTarget.mode}
          parcel={titleModalTarget.parcel}
          busy={mintBusy}
          onSave={async ({ customName, description }) => {
            if (titleModalTarget.mode === 'draft') {
              handleUpdateDraft(
                titleModalTarget.parcel.id,
                { customName, description },
                { discrete: true, label: 'Edit land title' }
              );
            } else {
              await handleSaveOwnedTitle(titleModalTarget.parcel.parcelId, {
                customName,
                description
              });
            }
          }}
          onSaveAndMint={
            titleModalTarget.mode === 'draft'
              ? async ({ customName, description }) => {
                  const updatedDraft = {
                    ...titleModalTarget.parcel,
                    customName,
                    description
                  };
                  handleUpdateDraft(titleModalTarget.parcel.id, { customName, description });
                  await handleMintDraft(updatedDraft);
                }
              : null
          }
          onClose={() => setTitleModalTarget(null)}
        />
        </DesktopWindowSlot>
      )}

      {landManageOpen && user && (
        <DesktopWindowSlot
          id="land-manage"
          title={landManageSingleOnly ? 'Manage Land' : 'Land Management'}
          defaultExpanded
        >
        <LandManagementModal
          key={`${landManageParcelId || 'all'}:${landManageSingleOnly ? 'single' : 'all'}`}
          user={user}
          initialParcelId={landManageParcelId}
          singleLandOnly={landManageSingleOnly}
          hideWalletInfo={landManageHideWallet}
          userLocation={userLocation}
          onSelectSculpture={(sc) => openSculpture(sc)}
          onOpenAddLandItem={(p) => handleOpenAddLandItem(p)}
          onFocusParcel={(p, vol) => {
            const cLat = Number(vol?.centerLat ?? p?.volume?.centerLat ?? p?.centerLat ?? p?.bounds?.center?.[0]);
            const cLng = Number(vol?.centerLng ?? p?.volume?.centerLng ?? p?.centerLng ?? p?.bounds?.center?.[1]);
            if (isRealGeoCoord(cLat, cLng)) {
              setMapFocusTarget({ lat: cLat, lng: cLng, zoom: 17.8, ts: Date.now() });
              setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 17.8 }));
            }
            setViewMode('isometric');
            setLandManageOpen(false);
            setLandManageSingleOnly(false);
            setLandManageHideWallet(false);
          }}
          onOpenGovernance={(pid, tab) => openDesktopGovernance(pid, tab || 'manage')}
          onApprovalResolved={handleDesktopApprovalResolved}
          onWorkspaceChanged={() => {
            refreshData();
            refreshMyLands();
            refreshVisitedParcelDetail();
          }}
          onClose={() => {
            setLandManageOpen(false);
            setLandManageSingleOnly(false);
            setLandManageHideWallet(false);
          }}
        />
        </DesktopWindowSlot>
      )}

      {governanceOpen && (
        <DesktopWindowSlot id="governance" title="Governance" baseZIndex={10420}>
        <GovernancePanel
          open={governanceOpen}
          user={user}
          initialTab={governanceTab}
          initialParcelId={governanceParcelId}
          initialProposalId={governanceProposalId}
          userLocation={userLocation}
          isMobile={false}
          onOpenLogin={() => setLoginOpen(true)}
          onOpenLandManage={(pid) => {
            setGovernanceOpen(false);
            openDesktopLandManagement(pid || '', { singleLandOnly: Boolean(pid) });
          }}
          onOpenActivities={(pid) => {
            setGovernanceOpen(false);
            setActivityTargetParcelId(pid || '');
            setActivitiesOpen(true);
          }}
          onFocusParcel={(pid) => {
            const match = (parcels || []).find(
              (p) => String(p.parcelId).toUpperCase() === String(pid || '').toUpperCase()
            );
            if (match) {
              const cLat = Number(match.volume?.centerLat ?? match.centerLat ?? match.bounds?.center?.[0]);
              const cLng = Number(match.volume?.centerLng ?? match.centerLng ?? match.bounds?.center?.[1]);
              if (isRealGeoCoord(cLat, cLng)) {
                setMapFocusTarget({ lat: cLat, lng: cLng, zoom: 17.8, ts: Date.now() });
                setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 17.8 }));
              }
            }
            setGovernanceOpen(false);
          }}
          onGovernanceChanged={() => {
            refreshGovernancePending();
            setNotifRefreshSignal((v) => v + 1);
            refreshMyLands();
          }}
          onClose={() => setGovernanceOpen(false)}
        />
        </DesktopWindowSlot>
      )}

      {activitiesOpen && (
        <DesktopWindowSlot id="activities" title="Activities" baseZIndex={10420}>
        <ActivityGalleryModal
          open={activitiesOpen}
          parcelId={activityTargetParcelId}
          user={user}
          isMobile={false}
          onOpenBuilder={(tpl) => {
            setActivitiesOpen(false);
            setActivityBuilderTemplate(tpl || null);
            setActivityBuilderOpen(true);
          }}
          onFocusParcel={(pid) => {
            const match = (parcels || []).find(
              (p) => String(p.parcelId).toUpperCase() === String(pid || '').toUpperCase()
            );
            if (match) {
              const cLat = Number(match.volume?.centerLat ?? match.centerLat ?? match.bounds?.center?.[0]);
              const cLng = Number(match.volume?.centerLng ?? match.centerLng ?? match.bounds?.center?.[1]);
              if (isRealGeoCoord(cLat, cLng)) {
                setMapFocusTarget({ lat: cLat, lng: cLng, zoom: 17.8, ts: Date.now() });
                setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 17.8 }));
              }
            }
          }}
          onClose={() => setActivitiesOpen(false)}
        />
        </DesktopWindowSlot>
      )}

      {activityBuilderOpen && (
        <DesktopWindowSlot id="activity-builder" title="Activity Builder" baseZIndex={10420}>
        <ActivityBuilderModal
          open={activityBuilderOpen}
          initialParcelId={activityTargetParcelId}
          initialTemplate={activityBuilderTemplate}
          user={user}
          userLocation={userLocation}
          isMobile={false}
          onPublished={() => {
            refreshGovernancePending();
            setNotifRefreshSignal((v) => v + 1);
          }}
          onClose={() => setActivityBuilderOpen(false)}
        />
        </DesktopWindowSlot>
      )}

      {profileHandle && (
        <DesktopWindowSlot
          id="profile"
          title={
            user?.id && profileHandle === user.id && !user?.username
              ? 'Your Profile'
              : `@${profileHandle}`
          }
          baseZIndex={2600}
        >
        <ProfileModal
          handle={profileHandle}
          user={user}
          config={config}
          initialSection={profileInitialSection}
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
          onSelectSculpture={(sc) => openSculpture(sc)}
          onOpenMintGuide={openMintLandMode}
          onOpenPairing={() => setPairOpen(true)}
          onOpenLand={(land) => {
            const cLat = Number(land?.centerLat ?? land?.volume?.centerLat);
            const cLng = Number(land?.centerLng ?? land?.volume?.centerLng);
            if (isRealGeoCoord(cLat, cLng)) {
              setMapFocusTarget({ lat: cLat, lng: cLng, zoom: 17.8, ts: Date.now() });
              setMapViewport((prev) => ({ ...(prev || {}), lat: cLat, lng: cLng, zoom: 17.8 }));
            }
            setProfileHandle('');
            setVisitedParcel({ loading: true, parcel: null, sculptures: [], error: '' });
            api
              .getLandDetail(land.parcelId)
              .then((res) => {
                if (res?.parcel) {
                  setVisitedParcel({
                    loading: false,
                    parcel: res.parcel,
                    sculptures: res.sculptures || [],
                    error: ''
                  });
                } else {
                  setVisitedParcel({
                    loading: false,
                    parcel: null,
                    sculptures: [],
                    error: 'Land plot not found.'
                  });
                }
              })
              .catch(() => {
                setVisitedParcel({
                  loading: false,
                  parcel: null,
                  sculptures: [],
                  error: 'Could not load Land plot.'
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
          viewerSnapshotEligible={snapshotEligible}
          onClose={() => {
            setProfileHandle('');
            setProfileInitialSection('');
          }}
        />
        </DesktopWindowSlot>
      )}

      <DesktopWindowSlot id="snapshots" title="Camera Snapshots" portaled>
      <DesktopCameraSnapshotModal
        open={Boolean(snapshotHubOpen && snapshotEligible)}
        user={user}
        snapshotStatus={snapshotStatus}
        selectedParcelId={selectedLandParcelId}
        publicUrl={config?.publicUrl || ''}
        onStatusUpdate={(next) => {
          if (next) setSnapshotStatus(next);
        }}
        onOpenProfile={() => {
          if (user) {
            setProfileHandle(user.username || user.id);
            restoreDesktopWin('profile');
          }
        }}
        onClose={() => setSnapshotHubOpen(false)}
      />
      </DesktopWindowSlot>

      <SnapshotLightboxModal
        open={Boolean(activeNotifSnapshot)}
        snapshot={activeNotifSnapshot}
        snapshots={activeSnapshotGalleryList}
        snapshotStatus={snapshotStatus}
        canDelete={Boolean(
          user?.id &&
            activeNotifSnapshot?.userSub === user.id &&
            !activeNotifSnapshot?.isLandPreviewShot
        )}
        onSelectSnapshot={(nextSnap) => {
          if (nextSnap?.id) setActiveNotifSnapshot(nextSnap);
        }}
        onVisitLand={(snap) => {
          if (!snap?.parcelId) return;
          setActiveNotifSnapshot(null);
          setActiveSnapshotGalleryList([]);
          if (sidebarExpanded) {
            toggleExpandDesktopWin(SIDEBAR_WINDOW_ID, false);
          }
          openLandShowcase({
            parcelId: snap.parcelId,
            customName: snap.landName || '',
            displayName: snap.landName || 'Land',
            centerLat: snap.lat,
            centerLng: snap.lng
          });
        }}
        onDeleteSnapshot={async (snapOrId) => {
          const snapId = typeof snapOrId === 'string' ? snapOrId : snapOrId?.id || '';
          if (!snapId || typeof api.deleteSnapshot !== 'function') return;
          const res = await api.deleteSnapshot(snapId);
          if (res?.snapshotStatus) setSnapshotStatus(res.snapshotStatus);
          setPublicSnapshots((prev) => prev.filter((item) => item?.id !== snapId));
          setActiveSnapshotGalleryList((prev) => prev.filter((item) => item?.id !== snapId));
          setActiveNotifSnapshot(null);
          notifySettingsSaved('Snapshot deleted.');
        }}
        onShowHint={(msg) => notifySettingsSaved(msg)}
        onGoHome={handleReturnToMainMapView}
        onClose={() => {
          setActiveNotifSnapshot(null);
          setActiveSnapshotGalleryList([]);
        }}
      />

      {infoOpen && (
        <DesktopWindowSlot id="info" title="Guide & Terms">
        <InfoTermsModal
          config={config}
          user={user}
          mcpState={mcpState}
          onMcpStateChange={setMcpState}
          initialTab={infoInitialTab}
          initialViewportGuide={infoInitialViewport}
          onUserUpdate={onUserUpdate}
          onOpenProfile={() => user && setProfileHandle(user.username || user.id)}
          onOpenArchive={(archId = '') => {
            setArchiveInitialId(archId || '');
            setArchiveOpen(true);
          }}
          onOpenPair={openPairModal}
          onOpenWelcome={onOpenWelcome}
          onStartMapMint={() => {
            setInfoOpen(false);
            setInfoInitialTab('guide');
            setInfoInitialViewport('');
            openMintLandMode();
          }}
          onLogout={() => {
            onLogout();
            setInfoOpen(false);
          }}
          onRequestLogin={() => {
            setInfoOpen(false);
            setLoginOpen(true);
          }}
          onClose={() => {
            setInfoOpen(false);
            setInfoInitialTab('guide');
            setInfoInitialViewport('');
          }}
          onGoHome={handleReturnToMainMapView}
        />
        </DesktopWindowSlot>
      )}

      {archiveOpen && (
        <DesktopWindowSlot id="archive" title="Land Archive">
        <LandArchiveModal
          initialArchiveId={archiveInitialId}
          onGoHome={handleReturnToMainMapView}
          onJumpToLocation={(lat, lng, label) => {
            if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
              setMapFocusTarget({
                lat: Number(lat),
                lng: Number(lng),
                zoom: 18.2,
                label: label || 'Archived Land Spot',
                nonce: Date.now()
              });
            }
          }}
          onClose={() => {
            setArchiveOpen(false);
            setArchiveInitialId('');
          }}
        />
        </DesktopWindowSlot>
      )}

      {deleteConfirmSculpture && (
        <DeleteArtworkConfirmModal
          sculpture={deleteConfirmSculpture}
          landName={getLiveLandName(deleteConfirmSculpture)}
          busy={deleteConfirmBusy}
          error={deleteConfirmError}
          onConfirm={handleConfirmDeleteSculpture}
          onCancel={() => {
            if (!deleteConfirmBusy) {
              setDeleteConfirmSculpture(null);
              setDeleteConfirmError('');
            }
          }}
        />
      )}

      {loginOpen && (
        <GoogleLoginGate
          config={config}
          onSuccess={(u) => {
            onUserUpdate(u);
            setLoginOpen(false);
          }}
          onClose={() => setLoginOpen(false)}
        />
      )}
      <DesktopWindowDock />
    </div>
    </NotificationProvider>
    </DesktopWindowProvider>
  );
}
