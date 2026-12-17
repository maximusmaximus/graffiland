import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  buildShortOgShareVersion,
  computeLandOgContentSig,
  mapViewportToOgCameraAngle
} from '../../../shared/landOgImage.mjs';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import { useLandEngagementHeartbeat } from '../hooks/useLandEngagementHeartbeat.js';
import { buildSelectionUrlAndTitle } from '../utils/appUrlSync.js';
import { getSculptureChainLinks } from '../utils/chainLinks.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildApprovalToastCopyActions,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { openShareHub } from '../utils/shareHistory.js';
import { registerSpacebarMapPan } from '../utils/spacebarMapPan.js';
import { dispatchErrorResolveAction } from '../utils/errorResolution.js';
import {
  buildLandChatLockNoticeOptions,
  evaluateLandChatAvailability,
  getLandChatLiveSummary,
  resolveLandChatTarget
} from '../utils/landChatHelpers.js';
import {
  formatDistanceMeters,
  formatLandDimensions,
  formatLandExpiration,
  formatSculptureAssetMeta,
  formatShortDate,
  isLandOwnedByUser,
  isSculptureOwnedByUser,
  resolveLandColorTheme,
  resolveNeighborLand2dStyle
} from '../utils/landMapHelpers.js';
import { buildDefaultHudReservedRects } from '../utils/canvasLabelLayout.js';
import {
  isDeleteKeyEvent,
  isTextEditingKeyboardTarget
} from '../utils/draftLandHistory.js';
import {
  resolveParcelVolume,
  resolveSculptureWorldTarget
} from '../utils/landPreviewHelpers.js';
import {
  buildProjectedLandBox,
  computeCenteredHorizontalScrollLeft,
  computeSideArtworkCallouts,
  formatLeaderPolylinePoints,
  resolveAdjacentArtworkSelection,
  selectVisibleCanvasCalloutSculptures,
  shouldDeclutterArtworkCallouts
} from '../utils/map3dLabelOverlay.js';
import { useMeasurementUnits } from '../utils/measurementUnits.js';
import {
  LAND_OG_SYNCED_EVENT,
  syncLandOgPreviewIfStale
} from '../utils/ogShareComposer.js';
import { getLeafletTileConfig, useMapTheme } from '../utils/mapTheme.js';
import {
  computeNeighborEdgeArrows,
  shouldHideCrowdedDesktopEdgeArrows
} from '../utils/neighborEdgeArrows.js';
import { GlobalNotificationBell } from './NotificationCenter.jsx';
import { formatPrivateAgentLabel } from '../../../shared/userDisplay.mjs';
import { buildPendingPreviewSculptures } from '../utils/pendingApprovalPreview.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved,
  startSlowPendingTimer,
  subscribePendingRequestResolved
} from '../utils/pendingRequestSync.js';
import { evaluateMobileLandDirectionsAccess } from '../utils/landDirectionsQr.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { recordUserAction } from '../utils/userHistory.js';
import BarcodeIcon from './BarcodeIcon.jsx';
import { EmojiInput, EmojiTextarea } from './EmojiField.jsx';
import DeleteArtworkConfirmModal from './DeleteArtworkConfirmModal.jsx';
import InfoTip from './InfoTip.jsx';
import LandInsightsCard from './LandInsightsCard.jsx';
import LandOgPreviewCard from './LandOgPreviewCard.jsx';
import LandQrCodePopover from './LandQrCodePopover.jsx';
import MapLabelsToggleSwitch from './MapLabelsToggleSwitch.jsx';
import NeighborEdgeArrowsOverlay from './NeighborEdgeArrowsOverlay.jsx';
import { enqueueSculptureThumbnailBackfill } from '../utils/thumbnailBackfillQueue.js';
import PreviewCalloutActions from './PreviewCalloutActions.jsx';
import ScrollEdgeFade, { useScrollEdgeFade } from './ScrollEdgeFade.jsx';
import ScrollingCalloutTitle from './ScrollingCalloutTitle.jsx';
import SculptureThumbnail from './SculptureThumbnail.jsx';
import ShareIcon from './ShareIcon.jsx';
import LandViewLoadingStage from './LandViewLoadingStage.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import { DesktopWindowControls } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';
import MobileIsometricMap from './studio/MobileIsometricMap.jsx';

function formatDistance(meters, unitSystem = 'metric') {
  return formatDistanceMeters(meters, unitSystem);
}

function formatCompactViewCount(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function formatApprovalExpiresIn(iso) {
  if (!iso) return '';
  const ts = Date.parse(String(iso));
  if (!Number.isFinite(ts)) return '';
  const remainMin = Math.max(0, Math.ceil((ts - Date.now()) / 60000));
  if (remainMin === 0) return 'expiring soon';
  return `${remainMin}m left`;
}

function getApprovalActionEmoji(action = '') {
  if (action === 'create_sculpture' || action === 'publish_sculpture') return '🎨';
  if (action === 'update_sculpture' || action === 'rollback_sculpture_revision') return '🛠️';
  if (action === 'set_sculpture_visibility') return '👁️';
  if (action === 'delete_sculpture' || action === 'erase_land') return '🗑️';
  if (action === 'update_land_settings') return '❄️';
  if (action === 'update_land_volume') return '📐';
  if (action === 'update_parcel') return '🏷️';
  if (action === 'transfer_land_deed') return '🏷️';
  if (action === 'list_land_for_sale') return '💎';
  return '✍️';
}

/**
 * Unified Isometric Plot Link Showcase used on BOTH Desktop and Mobile whenever
 * a user visits a direct link to a Land plot (?parcel=..., /land/<slug>).
 *
 * - Automatically opens in 3D Isometric mode with glowing land wireframe + floating Land Label
 *   and left/right side callout labels with glowing elbow pointers aimed at every 3D artwork.
 * - Clicking the Land Label, any Side Artwork Label, or any 3D artwork cleanly selects it
 *   and expands its detailed drawer below.
 * - When logged in, surfaces contextual owner/contributor management controls for the
 *   selected land or artwork right inside the expanded drawer.
 */
const EMPTY_ARRAY = [];

export default function PlotVisitView({
  variant = 'mobile', // 'mobile' | 'desktop'
  parcel,
  sculptures = EMPTY_ARRAY,
  allParcels = EMPTY_ARRAY,
  user = null,
  ownedParcelIds = EMPTY_ARRAY,
  config = null,
  userLocation = null,
  cameraReady = false,
  directionsMode = false,
  loading = false,
  error = '',
  approvalNotice = null,
  focusSculptureId = '',
  focusSculptureKey = '',
  globalPendingApprovalCount = null,
  isWindowFullscreen = true,
  highlightedShareParcelId = '',
  onViewInAR = null,
  onMakeArt = null,
  onOpenLandChat = null,
  onSelectSculpture = null,
  onSelectNeighborParcel = null,
  onOpenManageLand = null,
  onOpenAddLandItem = null,
  onOpenPair = null,
  onOpenProfile = null,
  onModifyInCanvas = null,
  onRequestLogin = null,
  onPlotUpdated = null,
  onJumpToApprovedItem = null,
  onActiveTargetChange = null,
  onClose
}) {
  const isDesktop = variant === 'desktop';
  const mapHostRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const tileLayerRef = useRef(null);
  const map2dParcelLayerRef = useRef(null);
  const { mapTheme, isDarkMap } = useMapTheme();
  const mapThemeRef = useRef(mapTheme);
  useEffect(() => {
    mapThemeRef.current = mapTheme;
  }, [mapTheme]);
  const map2dUserMovedRef = useRef(false);
  const map2dInitialFittedRef = useRef(false);
  const sharedViewportRef = useRef(null);

  // Automatically enter Isometric 3D mode whenever a user visits a plot link
  const [mapDimensionMode, setMapDimensionMode] = useState('3d'); // '3d' | '2d'
  const [isMapFull, setIsMapFull] = useState(false);
  const isMapFullRef = useRef(false);
  const [map2dOverlay, setMap2dOverlay] = useState({
    width: 0,
    height: 0,
    landTag: null,
    callouts: [],
    neighborArrows: []
  });

  useEffect(() => {
    isMapFullRef.current = isMapFull;
    if (isMapFull) {
      map2dUserMovedRef.current = true;
    }
  }, [isMapFull]);

  // Interactive selection & expandable details panel below the isometric viewport (hidden by default)
  const [showMapLabels, setShowMapLabels] = useState(true);
  const [selectedTarget, setSelectedTarget] = useState('land'); // 'land' | 'artwork'
  const [selectedSculptureId, setSelectedSculptureId] = useState('');
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [detailsScrolled, setDetailsScrolled] = useState(false);
  const [desktopStagePct, setDesktopStagePct] = useState(52);
  const [desktopSplitDragging, setDesktopSplitDragging] = useState(false);
  const desktopShellRef = useRef(null);
  const stageWrapRef = useRef(null);
  const headerTitleRef = useRef(null);
  const [titleOverflowing, setTitleOverflowing] = useState(false);
  const desktopDragCleanupRef = useRef(null);
  const [cleanChromeInsets, setCleanChromeInsets] = useState({ topPx: null, bottomPx: null });
  const [focusParcelTick, setFocusParcelTick] = useState(0);
  const [focusSculptureTick, setFocusSculptureTick] = useState(0);
  const lastActiveParcelIdRef = useRef(parcel?.parcelId || '');

  // Local optimistic copies so inline management edits update labels & details instantaneously
  const [localParcel, setLocalParcel] = useState(parcel);
  const [localSculptures, setLocalSculptures] = useState(sculptures);
  const [fetchedNeighbors, setFetchedNeighbors] = useState([]);
  const [liveViewCounts, setLiveViewCounts] = useState(null);
  const recordedPageViewsRef = useRef(new Set());
  const recordedInPersonViewsRef = useRef(new Set());

  // Inline land management states
  const [editingLand, setEditingLand] = useState(false);
  const [landNameDraft, setLandNameDraft] = useState('');
  const [, setLabelLinkCopied] = useState(false);
  const [qrPopupParcel, setQrPopupParcel] = useState(null);
  const labelLinkCopyTimerRef = useRef(null);
  const autoDirectedParcelRef = useRef('');

  useEffect(() => {
    return () => {
      if (labelLinkCopyTimerRef.current) clearTimeout(labelLinkCopyTimerRef.current);
    };
  }, []);
  const [landDescDraft, setLandDescDraft] = useState('');
  const [landBusy, setLandBusy] = useState('');
  const [buyLandBusy, setBuyLandBusy] = useState(false);

  // Inline artwork management states
  const [editingArtworkId, setEditingArtworkId] = useState('');
  const [artTitleDraft, setArtTitleDraft] = useState('');
  const [artDescDraft, setArtDescDraft] = useState('');
  const [artBusy, setArtBusy] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState('');

  // Status feedback
  const [statusBanner, setStatusBanner] = useState({ text: '', isError: false });
  const [approvalBanner, setApprovalBanner] = useState(() =>
    approvalNotice && approvalNotice.message ? approvalNotice : null
  );
  const approvalBannerTimerRef = useRef(null);
  const [shareHighlightParcelId, setShareHighlightParcelId] = useState(() =>
    approvalNotice && approvalNotice.message
      ? String(approvalNotice.parcelId || parcel?.parcelId || '').trim().toUpperCase()
      : ''
  );
  const shareHighlightTimerRef = useRef(null);
  const [loginBannerDismissed, setLoginBannerDismissed] = useState(false);

  const triggerLandShareHighlight = useCallback((targetParcelId) => {
    if (shareHighlightTimerRef.current) {
      clearTimeout(shareHighlightTimerRef.current);
      shareHighlightTimerRef.current = null;
    }
    const cleanPid = String(targetParcelId || '').trim().toUpperCase();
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

  const showApprovalBanner = useCallback((notice) => {
    if (approvalBannerTimerRef.current) {
      clearTimeout(approvalBannerTimerRef.current);
      approvalBannerTimerRef.current = null;
    }
    if (!notice || !notice.message) {
      setApprovalBanner(null);
      return;
    }
    setApprovalBanner(notice);
    approvalBannerTimerRef.current = setTimeout(() => {
      setApprovalBanner((cur) => (cur && cur.id === notice.id ? null : cur));
      approvalBannerTimerRef.current = null;
    }, 20000);
  }, []);

  useEffect(() => {
    return () => {
      if (approvalBannerTimerRef.current) {
        clearTimeout(approvalBannerTimerRef.current);
        approvalBannerTimerRef.current = null;
      }
      if (shareHighlightTimerRef.current) {
        clearTimeout(shareHighlightTimerRef.current);
        shareHighlightTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!approvalNotice?.message) return;
    showApprovalBanner(approvalNotice);
    const noticePid = String(approvalNotice.parcelId || parcel?.parcelId || '').trim();
    if (noticePid) {
      triggerLandShareHighlight(noticePid);
    }
  }, [
    approvalNotice?.id,
    approvalNotice?.ts,
    approvalNotice?.message,
    approvalNotice?.parcelId,
    approvalNotice,
    parcel?.parcelId,
    showApprovalBanner,
    triggerLandShareHighlight
  ]);

  const highlightedSculptureId = String(approvalBanner?.sculptureId || '').trim();

  useEffect(() => {
    if (!user?.id) {
      setLoginBannerDismissed(false);
    }
  }, [user?.id, parcel?.parcelId]);

  // Owner pending transaction approvals & pairing health on this land
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [approvalBusyId, setApprovalBusyId] = useState('');
  const [approvalBusyAction, setApprovalBusyAction] = useState('');
  const [approvalSlowId, setApprovalSlowId] = useState('');
  const [approvalErrors, setApprovalErrors] = useState({});
  const [expandedApprovalId, setExpandedApprovalId] = useState('');
  const [mcpRepairAlert, setMcpRepairAlert] = useState(null);
  const canQuickApproveCalloutRef = useRef(false);

  useEffect(() => {
    return subscribePendingRequestResolved(({ requestId, outcome, parcelId: resolvedParcelId }) => {
      setPendingApprovals((prev) =>
        prev.some((r) => r?.id === requestId) ? prev.filter((r) => r?.id !== requestId) : prev
      );
      setSelectedSculptureId((prev) =>
        prev && (prev === `pending-preview:${requestId}` || prev === requestId) ? '' : prev
      );
      if (outcome === 'approved') {
        const curPid = String(localParcel?.parcelId || parcel?.parcelId || '').trim().toUpperCase();
        const resPid = String(resolvedParcelId || '').trim().toUpperCase();
        if (curPid && (!resPid || resPid === curPid)) {
          triggerLandShareHighlight(curPid);
        }
      }
    });
  }, [localParcel?.parcelId, parcel?.parcelId, triggerLandShareHighlight]);

  useEffect(() => {
    setLocalParcel(parcel);
  }, [parcel]);

  useEffect(() => {
    setLocalSculptures(Array.isArray(sculptures) ? sculptures : []);
  }, [sculptures]);

  const activeParcel = localParcel || parcel;

  // Switching to a different land parcel resets selection, hides details by default, and centers isometrically
  useEffect(() => {
    const nextPid = activeParcel?.parcelId || '';
    if (!nextPid || nextPid === lastActiveParcelIdRef.current) return;
    lastActiveParcelIdRef.current = nextPid;
    const hasPendingItemFocus = Boolean(String(focusSculptureId || '').trim());
    if (!hasPendingItemFocus) {
      setSelectedTarget('land');
      setSelectedSculptureId('');
    }
    setEditingLand(false);
    setEditingArtworkId('');
    setConfirmRemoveId('');
    setDetailsExpanded(false);
    setDesktopStagePct(52);
    setIsMapFull(false);
    setApprovalBanner((cur) => {
      if (!cur) return null;
      if (cur.parcelId && String(cur.parcelId).toUpperCase() !== nextPid.toUpperCase()) {
        return null;
      }
      return cur;
    });
    setShareHighlightParcelId((cur) => {
      if (!cur) return '';
      return cur !== nextPid.toUpperCase() ? '' : cur;
    });
    if (!hasPendingItemFocus) {
      setFocusParcelTick((t) => t + 1);
    }
  }, [activeParcel?.parcelId, focusSculptureId]);

  useEffect(() => {
    return () => {
      desktopDragCleanupRef.current?.();
      desktopDragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isDesktop || mapDimensionMode !== '2d') return undefined;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => {
            try {
              mapRef.current?.invalidateSize?.({ animate: false });
            } catch {
              // ignore during unmount
            }
          })
        : 0;
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
    };
  }, [isDesktop, mapDimensionMode, desktopStagePct, detailsExpanded]);

  const handleDesktopSplitPointerDown = useCallback(
    (e) => {
      if (!isDesktop || isMapFull) return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      const shellEl = desktopShellRef.current;
      const stageEl = stageWrapRef.current;
      if (!shellEl || !stageEl) return;

      e.preventDefault();
      e.stopPropagation();

      const shellRect = shellEl.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      const splitTop = stageRect.top;
      const splitHeight = Math.max(240, shellRect.bottom - splitTop);
      const startY = Number(e.clientY || 0);
      const startedExpanded = detailsExpanded;
      const startedStagePct = desktopStagePct;
      let hasMoved = false;
      let expandedDuringDrag = startedExpanded;
      let latestRawPct = startedExpanded ? startedStagePct : 100;

      desktopDragCleanupRef.current?.();
      setDesktopSplitDragging(true);

      const onMove = (ev) => {
        const clientY = Number(ev?.clientY ?? startY);
        if (Math.abs(clientY - startY) >= 5) {
          hasMoved = true;
        }
        if (!hasMoved) return;

        const relY = clientY - splitTop;
        const rawPct = (relY / splitHeight) * 100;
        latestRawPct = rawPct;

        if (!expandedDuringDrag) {
          if (startY - clientY > 12) {
            expandedDuringDrag = true;
            setDetailsExpanded(true);
          } else {
            return;
          }
        }

        if (relY < 72 || rawPct < 10) {
          setDesktopStagePct(0);
        } else {
          setDesktopStagePct(Math.round(Math.max(12, Math.min(86, rawPct))));
        }
      };

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        desktopDragCleanupRef.current = null;
        setDesktopSplitDragging(false);
      };

      const onEnd = () => {
        cleanupListeners();
        if (!hasMoved) {
          if (!startedExpanded) {
            setDetailsExpanded(true);
            setDesktopStagePct(52);
          } else if (startedStagePct <= 0) {
            setDesktopStagePct(52);
          }
          return;
        }
        if (expandedDuringDrag && latestRawPct > 86) {
          setDetailsExpanded(false);
          setDetailsScrolled(false);
          setDesktopStagePct(52);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      desktopDragCleanupRef.current = cleanupListeners;
    },
    [isDesktop, isMapFull, detailsExpanded, desktopStagePct]
  );

  const handleDesktopSplitDoubleClick = useCallback(() => {
    if (!isDesktop || isMapFull) return;
    if (!detailsExpanded) {
      setDetailsExpanded(true);
      setDesktopStagePct(52);
      return;
    }
    setDesktopStagePct((prev) => (Math.abs(prev - 52) <= 8 ? 20 : 52));
  }, [isDesktop, isMapFull, detailsExpanded]);

  const handleDesktopSplitKeyDown = useCallback(
    (e) => {
      if (!isDesktop || isMapFull) return;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!detailsExpanded) {
          setDetailsExpanded(true);
          setDesktopStagePct(52);
        } else {
          setDesktopStagePct((prev) => (prev <= 14 ? 0 : Math.max(0, prev - 10)));
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!detailsExpanded) return;
        if (desktopStagePct >= 82) {
          setDetailsExpanded(false);
          setDetailsScrolled(false);
          setDesktopStagePct(52);
        } else {
          setDesktopStagePct((prev) => (prev === 0 ? 22 : Math.min(86, prev + 10)));
        }
      } else if (e.key === 'Home') {
        e.preventDefault();
        setDetailsExpanded(true);
        setDesktopStagePct(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setDetailsExpanded(false);
        setDetailsScrolled(false);
        setDesktopStagePct(52);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!detailsExpanded) {
          setDetailsExpanded(true);
          setDesktopStagePct(52);
        } else {
          setDesktopStagePct(52);
        }
      }
    },
    [isDesktop, isMapFull, detailsExpanded, desktopStagePct]
  );

  // Ensure neighboring lands are available for clickable directional edge arrows on direct plot visits
  useEffect(() => {
    if (Array.isArray(allParcels) && allParcels.length > 1) return undefined;
    let cancelled = false;
    api
      .listParcels()
      .then((res) => {
        if (!cancelled && Array.isArray(res?.parcels)) {
          setFetchedNeighbors(res.parcels);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [allParcels]);

  const stageParcels = useMemo(() => {
    if (!activeParcel?.parcelId) return [];
    const out = [activeParcel];
    const seen = new Set([activeParcel.parcelId]);
    const pool = Array.isArray(allParcels) && allParcels.length > 0 ? allParcels : fetchedNeighbors;
    for (const p of pool || []) {
      if (p?.parcelId && !seen.has(p.parcelId)) {
        seen.add(p.parcelId);
        out.push(p);
      }
    }
    return out;
  }, [activeParcel, allParcels, fetchedNeighbors]);

  const handleSelectNeighborOnMap = useCallback(
    async (targetParcel) => {
      if (!targetParcel?.parcelId) return;
      if (targetParcel.parcelId === activeParcel?.parcelId) {
        setSelectedTarget('land');
        setSelectedSculptureId('');
        setEditingArtworkId('');
        setConfirmRemoveId('');
        setIsMapFull(false);
        setFocusParcelTick((t) => t + 1);
        return;
      }
      if (typeof onSelectNeighborParcel === 'function') {
        onSelectNeighborParcel(targetParcel);
        return;
      }
      try {
        const res = await api.getLandDetail(targetParcel.parcelId);
        if (res?.parcel) {
          setLocalParcel(res.parcel);
          setLocalSculptures(res.sculptures || []);
          setSelectedTarget('land');
          setSelectedSculptureId('');
          setEditingLand(false);
          setEditingArtworkId('');
          setConfirmRemoveId('');
          setDetailsExpanded(false);
          setIsMapFull(false);
          setFocusParcelTick((t) => t + 1);
        }
      } catch {
        // ignore transient error
      }
    },
    [activeParcel?.parcelId, onSelectNeighborParcel]
  );
  const activeSculptures = useMemo(
    () => (localSculptures || []).filter((s) => s && s.id),
    [localSculptures]
  );
  const visibleSculptures = useMemo(
    () => activeSculptures.filter((s) => !s.hidden),
    [activeSculptures]
  );

  const pendingPreviewSculptures = useMemo(
    () =>
      buildPendingPreviewSculptures(pendingApprovals, {
        parcels: stageParcels,
        existingSculptures: activeSculptures,
        currentUser: user
      }),
    [pendingApprovals, stageParcels, activeSculptures, user]
  );

  const detailsBodyScroll = useScrollEdgeFade(
    [
      detailsExpanded,
      selectedTarget,
      selectedSculptureId,
      activeParcel?.parcelId,
      activeSculptures.length,
      pendingPreviewSculptures.length,
      editingLand,
      editingArtworkId,
      expandedApprovalId
    ],
    { enabled: Boolean(detailsExpanded && !isMapFull) }
  );

  const mapDisplaySculptures = useMemo(
    () => [...visibleSculptures, ...pendingPreviewSculptures],
    [visibleSculptures, pendingPreviewSculptures]
  );

  const isPreviewMode = useMemo(
    () =>
      pendingPreviewSculptures.length > 0 ||
      visibleSculptures.some((sc) => Boolean(sc?.isPendingPreview)),
    [pendingPreviewSculptures.length, visibleSculptures]
  );

  const effectiveShareHighlightParcelId =
    shareHighlightParcelId || String(highlightedShareParcelId || '').trim().toUpperCase();
  const highlightLandShareButtons = Boolean(
    !isPreviewMode &&
      activeParcel?.parcelId &&
      effectiveShareHighlightParcelId &&
      String(activeParcel.parcelId).trim().toUpperCase() === effectiveShareHighlightParcelId
  );

  const selectedArtwork = useMemo(() => {
    if (selectedTarget !== 'artwork' || !selectedSculptureId) return null;
    return (
      activeSculptures.find((s) => s.id === selectedSculptureId) ||
      pendingPreviewSculptures.find((s) => s.id === selectedSculptureId) ||
      null
    );
  }, [activeSculptures, pendingPreviewSculptures, selectedSculptureId, selectedTarget]);

  // If the selected artwork was deleted/removed, fall back cleanly to Land details
  useEffect(() => {
    if (selectedTarget === 'artwork' && selectedSculptureId && !selectedArtwork) {
      setSelectedTarget('land');
      setSelectedSculptureId('');
    }
  }, [selectedArtwork, selectedSculptureId, selectedTarget]);

  const focusApprovedSculptureInView = useCallback((targetSculpture, parcelOverride = null) => {
    if (!targetSculpture?.id) return;
    setSelectedTarget('artwork');
    setSelectedSculptureId(targetSculpture.id);
    setEditingLand(false);
    setEditingArtworkId('');
    setConfirmRemoveId('');
    setIsMapFull(false);
    setFocusSculptureTick((t) => t + 1);
    const map = mapRef.current;
    if (map) {
      const volSource = parcelOverride || activeParcelRef.current;
      const vol = volSource ? resolveParcelVolume(volSource) : null;
      const target = resolveSculptureWorldTarget(targetSculpture, vol);
      if (target && Number.isFinite(target.lat) && Number.isFinite(target.lng)) {
        map.setView([target.lat, target.lng], Math.max(20, map.getZoom?.() || 20), {
          animate: true
        });
        map2dUserMovedRef.current = false;
      }
    }
  }, []);

  // Focus directly on a newly approved artwork when Desktop full-screen view moves here after a single approval
  const lastAppliedFocusKeyRef = useRef('');
  useEffect(() => {
    const targetId = String(focusSculptureId || '').trim();
    if (!targetId) return;
    const resolvedFocusKey = String(
      focusSculptureKey || `${activeParcel?.parcelId || ''}:${targetId}`
    ).trim();
    if (!resolvedFocusKey || lastAppliedFocusKeyRef.current === resolvedFocusKey) return;
    const matched = (activeSculptures || []).find((sc) => sc && String(sc.id) === targetId);
    if (!matched) return;
    lastAppliedFocusKeyRef.current = resolvedFocusKey;
    focusApprovedSculptureInView(matched);
  }, [
    activeParcel?.parcelId,
    activeSculptures,
    focusApprovedSculptureInView,
    focusSculptureId,
    focusSculptureKey
  ]);

  const centerLat = Number(
    activeParcel?.volume?.centerLat ?? activeParcel?.centerLat ?? activeParcel?.bounds?.center?.[0]
  );
  const centerLng = Number(
    activeParcel?.volume?.centerLng ?? activeParcel?.centerLng ?? activeParcel?.bounds?.center?.[1]
  );
  const hasCenter = Number.isFinite(centerLat) && Number.isFinite(centerLng);
  const isFrozen = Boolean(activeParcel?.frozen || activeParcel?.settings?.frozen);
  const requiresApproval = Boolean(
    activeParcel?.requireApproval || activeParcel?.settings?.requireApproval
  );
  const { unitSystem } = useMeasurementUnits(
    userLocation,
    hasCenter ? { lat: centerLat, lng: centerLng } : null
  );

  const landDisplayName = resolveLandDisplayName(
    {
      ...activeParcel,
      firstSculptureTitle: visibleSculptures[0]?.title || activeSculptures[0]?.title || ''
    },
    { defaultName: 'Land' }
  );
  const landDimensions = formatLandDimensions(activeParcel, unitSystem);
  const landExpiration = formatLandExpiration(activeParcel);

  const userWallets = useMemo(() => {
    const out = new Set();
    for (const raw of [user?.walletAddress, user?.customPayoutAddress, user?.activeMintRecipient]) {
      if (raw) out.add(String(raw).toLowerCase());
    }
    return out;
  }, [user]);

  const isLandOwner = useMemo(
    () => Boolean(user && activeParcel && isLandOwnedByUser(activeParcel, { user, ownedParcelIds })),
    [activeParcel, ownedParcelIds, user]
  );

  const landContributors = useMemo(() => {
    if (!activeParcel) return [];
    const list = Array.isArray(activeParcel.contributors) ? activeParcel.contributors : [];
    return list.filter((c) => c && (c.contributorSub || c.id));
  }, [activeParcel]);

  const isLandContributor = useMemo(() => {
    if (!user?.id || !activeParcel) return false;
    const uid = String(user.id);
    if (Array.isArray(activeParcel.contributorSubs) && activeParcel.contributorSubs.includes(uid)) {
      return true;
    }
    return landContributors.some((c) => String(c.contributorSub || c.id || '') === uid);
  }, [activeParcel, landContributors, user?.id]);

  const liveOgContentSig = useMemo(
    () =>
      activeParcel?.parcelId
        ? computeLandOgContentSig({ parcel: activeParcel, sculptures: visibleSculptures })
        : '',
    [activeParcel, visibleSculptures]
  );

  const liveOgShareVersion = useMemo(
    () =>
      buildShortOgShareVersion(
        liveOgContentSig,
        activeParcel?.ogPreviewUpdatedAt || activeParcel?.settings?.ogPreviewUpdatedAt || ''
      ),
    [activeParcel?.ogPreviewUpdatedAt, activeParcel?.settings?.ogPreviewUpdatedAt, liveOgContentSig]
  );

  // Eagerly keep the land's 1200x630 best-angle 3D OG snapshot fresh whenever the owner — or
  // any signed-in visitor (atomic backfillOnly when stale/missing and 100% of models loaded) —
  // visits a land, so X/Signal cards always match the real 3D artwork.
  const canBackfillViewerOg = Boolean(!isLandOwner && user?.id);
  useEffect(() => {
    if ((!isLandOwner && !canBackfillViewerOg) || !activeParcel?.parcelId || isPreviewMode || !liveOgContentSig) {
      return undefined;
    }
    const storedSig = String(
      activeParcel?.ogPreviewSig ?? activeParcel?.settings?.ogPreviewSig ?? ''
    ).trim();
    const storedUrl = String(
      activeParcel?.ogPreviewImageUrl ?? activeParcel?.settings?.ogPreviewImageUrl ?? ''
    ).trim();
    if (storedUrl && storedSig === liveOgContentSig) return undefined;

    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      syncLandOgPreviewIfStale({
        parcel: activeParcel,
        sculptures: visibleSculptures,
        isLandOwner: Boolean(isLandOwner),
        allowBackfill: canBackfillViewerOg,
        unitSystem,
        onOgSettingsUpdated: (updated) => {
          if (cancelled || !updated) return;
          setLocalParcel((prev) => {
            const base = prev || activeParcel;
            if (!base || base.parcelId !== activeParcel.parcelId) return prev;
            const merged = {
              ...base,
              ogImageMode: updated.ogImageMode,
              ogCustomImageUrl: updated.ogCustomImageUrl,
              ogPreviewImageUrl: updated.ogPreviewImageUrl,
              ogPreviewSig: updated.ogPreviewSig,
              ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt,
              settings: {
                ...(base.settings || {}),
                ogImageMode: updated.ogImageMode,
                ogCustomImageUrl: updated.ogCustomImageUrl,
                ogPreviewImageUrl: updated.ogPreviewImageUrl,
                ogPreviewSig: updated.ogPreviewSig,
                ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt
              }
            };
            onPlotUpdated?.({ parcel: merged, sculptures: activeSculptures });
            return merged;
          });
        }
      });
    }, 900);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeParcel,
    activeSculptures,
    canBackfillViewerOg,
    isLandOwner,
    isPreviewMode,
    liveOgContentSig,
    onPlotUpdated,
    unitSystem,
    visibleSculptures
  ]);

  useEffect(() => {
    const pid = String(activeParcel?.parcelId || '').trim().toUpperCase();
    if (!pid || typeof window === 'undefined') return undefined;
    const onSynced = (ev) => {
      const updated = ev?.detail?.settings;
      if (!updated || String(ev?.detail?.parcelId || '').toUpperCase() !== pid) return;
      setLocalParcel((prev) => {
        const base = prev || activeParcel;
        if (!base || String(base.parcelId || '').toUpperCase() !== pid) return prev;
        if (
          base.ogPreviewSig === updated.ogPreviewSig &&
          base.ogPreviewImageUrl === updated.ogPreviewImageUrl
        ) {
          return prev;
        }
        return {
          ...base,
          ogImageMode: updated.ogImageMode ?? base.ogImageMode,
          ogCustomImageUrl: updated.ogCustomImageUrl ?? base.ogCustomImageUrl,
          ogPreviewImageUrl: updated.ogPreviewImageUrl ?? base.ogPreviewImageUrl,
          ogPreviewSig: updated.ogPreviewSig ?? base.ogPreviewSig,
          ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt ?? base.ogPreviewUpdatedAt,
          settings: {
            ...(base.settings || {}),
            ogImageMode: updated.ogImageMode ?? base.settings?.ogImageMode,
            ogCustomImageUrl: updated.ogCustomImageUrl ?? base.settings?.ogCustomImageUrl,
            ogPreviewImageUrl: updated.ogPreviewImageUrl ?? base.settings?.ogPreviewImageUrl,
            ogPreviewSig: updated.ogPreviewSig ?? base.settings?.ogPreviewSig,
            ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt ?? base.settings?.ogPreviewUpdatedAt
          }
        };
      });
    };
    window.addEventListener(LAND_OG_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(LAND_OG_SYNCED_EVENT, onSynced);
  }, [activeParcel]);

  // Load & poll pending agent/land transactions for this land whenever signed in as the land holder
  const loadOwnerPendingAndPairing = useCallback(async () => {
    if (!user?.id || !isLandOwner || !activeParcel?.parcelId) {
      setPendingApprovals([]);
      setMcpRepairAlert(null);
      return;
    }
    const targetPid = String(activeParcel.parcelId).toUpperCase();
    try {
      const [sigRes, pairRes] = await Promise.all([
        api.listPendingSignatures().catch(() => null),
        api.listMcpPairings().catch(() => null)
      ]);
      if (sigRes && Array.isArray(sigRes.requests)) {
        const forThisLand = sigRes.requests.filter(
          (r) =>
            r &&
            r.status === 'pending' &&
            (!r.parcelId || String(r.parcelId).toUpperCase() === targetPid)
        );
        setPendingApprovals(forThisLand);
      }
      if (pairRes) {
        if (pairRes.needsRepair) {
          setMcpRepairAlert({
            reason: pairRes.repairReason || 'expired',
            code: pairRes.latestPairing?.code || '',
            agentName: pairRes.latestPairing?.agentName || ''
          });
        } else if (pairRes.expiringSoon) {
          setMcpRepairAlert({
            reason: 'expiring_soon',
            code: pairRes.activePairing?.code || '',
            agentName: pairRes.activePairing?.agentName || ''
          });
        } else {
          setMcpRepairAlert(null);
        }
      }
    } catch {
      // ignore transient polling failure
    }
  }, [user?.id, isLandOwner, activeParcel?.parcelId]);

  useEffect(() => {
    if (!user?.id || !isLandOwner || !activeParcel?.parcelId) {
      setPendingApprovals([]);
      setMcpRepairAlert(null);
      return undefined;
    }
    loadOwnerPendingAndPairing();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadOwnerPendingAndPairing();
    }, 12000);
    return () => clearInterval(timer);
  }, [user?.id, isLandOwner, activeParcel?.parcelId, loadOwnerPendingAndPairing]);

  useEffect(() => {
    canQuickApproveCalloutRef.current = Boolean(isLandOwner && user?.id);
  }, [isLandOwner, user?.id]);

  function resolvePendingRequestForPreview(previewSc) {
    if (!previewSc) return null;
    if (previewSc.pendingRequest?.id) return previewSc.pendingRequest;
    const reqId = String(previewSc.pendingRequestId || '').trim();
    if (!reqId) return null;
    return (
      (pendingApprovals || []).find((r) => r?.id === reqId) || {
        id: reqId,
        parcelId: activeParcel?.parcelId || previewSc.parcelId || '',
        summaryTitle: previewSc.title || 'Pending Artwork',
        action: 'place_sculpture'
      }
    );
  }

  async function handleApprovePendingTx(item, options = {}) {
    if (!item?.id || !user?.id || approvalBusyId) return;
    const autoFitScale = Boolean(options?.autoFitScale);
    setApprovalBusyId(item.id);
    setApprovalBusyAction('approve');
    setApprovalSlowId('');
    setApprovalErrors((prev) => {
      if (!prev[item.id]) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      let extSig = '';
      if (
        !autoFitScale &&
        user?.walletAddress &&
        item.ownerAddress &&
        user.walletAddress.toLowerCase() !== item.ownerAddress.toLowerCase() &&
        typeof window !== 'undefined' &&
        window.ethereum
      ) {
        extSig = await window.ethereum.request({
          method: 'personal_sign',
          params: [item.canonicalMessage, item.ownerAddress]
        });
      }
      const signPayload = {
        ...(extSig ? { signature: extSig } : {}),
        ...(autoFitScale ? { autoFitScale: true } : {})
      };
      const signRes = await api.mobileSignRequest(item.id, signPayload);
      if (signRes?.notification?.id && typeof api.markNotificationsRead === 'function') {
        api.markNotificationsRead({ ids: [signRes.notification.id] }).catch(() => {});
      }
      setPendingApprovals((prev) => prev.filter((r) => r.id !== item.id));
      const title =
        item.summaryTitle ||
        String(item.action || 'Land Transaction')
          .replace(/_/g, ' ')
          .replace(/^\w/, (c) => c.toUpperCase());
      const fitSuffix = signRes?.autoFittedScale ? ` (auto-fitted to ${signRes.autoFittedScale}×)` : '';
      recordUserAction(user?.id, {
        type: 'approve_land_tx',
        icon: '✅',
        title: `Approved "${title}"${fitSuffix}`,
        detail: landDisplayName,
        parcelId: activeParcel?.parcelId || item.parcelId || '',
        sculptureId: signRes?.result?.sculpture?.id || item.sculptureId || '',
        linkLabel: 'Land'
      });
      const msg = `Approved "${title}"${fitSuffix} — now live on "${landDisplayName}".`;
      const approvedSculpture = signRes?.result?.sculpture || null;
      const approvedSculptureId = String(approvedSculpture?.id || item.sculptureId || '').trim();
      notifyPendingRequestResolved({
        requestId: item.id,
        outcome: 'approved',
        parcelId: activeParcel?.parcelId || item.parcelId || '',
        sculptureId: approvedSculptureId,
        notificationId: String(signRes?.notification?.id || '').trim(),
        result: signRes
      });
      const remainingLocalPending = (pendingApprovals || []).filter(
        (r) => r?.id && r.id !== item.id
      ).length;
      const remainingTotalPending =
        globalPendingApprovalCount !== null &&
        globalPendingApprovalCount !== undefined &&
        Number.isFinite(Number(globalPendingApprovalCount))
          ? Math.max(remainingLocalPending, Math.max(0, Number(globalPendingApprovalCount) - 1))
          : remainingLocalPending;
      flashStatus(msg);
      showApprovalBanner({
        id: `plot-approved:${item.id}:${Date.now()}`,
        parcelId: activeParcel?.parcelId || item.parcelId || '',
        title,
        landTitle: landDisplayName,
        sculptureId: approvedSculptureId,
        remainingPendingCount: remainingTotalPending,
        fitSuffix,
        message: msg,
        ts: Date.now()
      });
      triggerLandShareHighlight(activeParcel?.parcelId || item.parcelId || '');
      const plotCopyActions = buildApprovalToastCopyActions([
        {
          action: item?.action || signRes?.request?.action || '',
          parcelId: activeParcel?.parcelId || item.parcelId || '',
          landTitle: landDisplayName,
          sculptureId: approvedSculptureId,
          title
        }
      ]);
      notifySettingsSaved(msg, {
        title: 'Model Approved & Live',
        durationMs: 7000,
        ...(plotCopyActions.length > 0 ? { extraActions: plotCopyActions } : {})
      });
      const shouldFocusApprovedItem = Boolean(
        isDesktop && isWindowFullscreen && remainingTotalPending === 0 && approvedSculptureId
      );
      let nextParcel = signRes?.result?.parcel
        ? { ...(activeParcel || {}), ...signRes.result.parcel }
        : activeParcel;
      let nextSculptures = approvedSculpture?.id
        ? [
            approvedSculpture,
            ...(activeSculptures || []).filter((s) => s?.id !== approvedSculpture.id)
          ]
        : activeSculptures;
      if (approvedSculpture?.id) {
        setLocalSculptures(nextSculptures);
        if (shouldFocusApprovedItem) {
          focusApprovedSculptureInView(approvedSculpture, nextParcel);
        } else {
          setFocusParcelTick((t) => t + 1);
        }
      }
      if (activeParcel?.parcelId) {
        const refreshed = await api.getLandDetail(activeParcel.parcelId).catch(() => null);
        if (refreshed?.parcel) {
          nextParcel = refreshed.parcel;
          const serverList = Array.isArray(refreshed.sculptures) ? refreshed.sculptures : [];
          nextSculptures =
            approvedSculpture?.id && !serverList.some((s) => s?.id === approvedSculpture.id)
              ? [approvedSculpture, ...serverList]
              : serverList;
          setLocalParcel(nextParcel);
          setLocalSculptures(nextSculptures);
          if (shouldFocusApprovedItem) {
            setSelectedTarget('artwork');
            setSelectedSculptureId(approvedSculptureId);
            setFocusSculptureTick((t) => t + 1);
          } else {
            setFocusParcelTick((t) => t + 1);
          }
        }
      }
      onPlotUpdated?.({ parcel: nextParcel, sculptures: nextSculptures });
      loadOwnerPendingAndPairing();
    } catch (err) {
      const errMsg = err?.message || 'Could not approve transaction.';
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        setPendingApprovals((prev) => prev.filter((r) => r.id !== item.id));
        setSelectedSculptureId((prev) =>
          prev && (prev === `pending-preview:${item.id}` || prev === item.id) ? '' : prev
        );
        notifyPendingRequestResolved({
          requestId: item.id,
          outcome: 'rejected',
          parcelId: activeParcel?.parcelId || item.parcelId || ''
        });
        flashStatus(clearedMsg);
        notifySettingsSaved(clearedMsg);
        Promise.resolve(loadOwnerPendingAndPairing()).catch(() => {});
        return;
      }
      const maxSafe = Number(err?.data?.maxSafeScale ?? err?.data?.suggestedScale ?? 0);
      setApprovalErrors((prev) => ({
        ...prev,
        [item.id]: {
          message: errMsg,
          code: String(err?.data?.code || ''),
          maxSafeScale: Number.isFinite(maxSafe) && maxSafe > 0 ? maxSafe : null
        }
      }));
      flashStatus(errMsg, true);
      notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 6500 });
    } finally {
      setApprovalBusyId('');
      setApprovalBusyAction('');
      setApprovalSlowId('');
    }
  }

  async function handleRejectPendingTx(item) {
    if (!item?.id || !user?.id || approvalBusyId) return;
    setApprovalBusyId(item.id);
    setApprovalBusyAction('reject');
    setApprovalSlowId('');
    const cancelSlowTimer = startSlowPendingTimer(() => {
      setApprovalSlowId(item.id);
    });
    setApprovalErrors((prev) => {
      if (!prev[item.id]) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      await api.rejectSignatureRequest(item.id);
      setPendingApprovals((prev) => prev.filter((r) => r.id !== item.id));
      setSelectedSculptureId((prev) =>
        prev && (prev === `pending-preview:${item.id}` || prev === item.id) ? '' : prev
      );
      notifyPendingRequestResolved({
        requestId: item.id,
        outcome: 'rejected',
        parcelId: activeParcel?.parcelId || item.parcelId || ''
      });
      const title = item.summaryTitle || String(item.action || 'Land Transaction').replace(/_/g, ' ');
      recordUserAction(user?.id, {
        type: 'reject_land_tx',
        icon: '❌',
        title: `Rejected "${title}"`,
        detail: landDisplayName,
        parcelId: activeParcel?.parcelId || item.parcelId || ''
      });
      flashStatus(`Rejected "${title}".`);
      notifySettingsSaved(`Rejected "${title}".`);
      Promise.resolve(loadOwnerPendingAndPairing()).catch(() => {});
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        setPendingApprovals((prev) => prev.filter((r) => r.id !== item.id));
        setSelectedSculptureId((prev) =>
          prev && (prev === `pending-preview:${item.id}` || prev === item.id) ? '' : prev
        );
        notifyPendingRequestResolved({
          requestId: item.id,
          outcome: 'rejected',
          parcelId: activeParcel?.parcelId || item.parcelId || ''
        });
        flashStatus(clearedMsg);
        notifySettingsSaved(clearedMsg);
        Promise.resolve(loadOwnerPendingAndPairing()).catch(() => {});
        return;
      }
      const errMsg = err?.message || 'Could not reject transaction.';
      flashStatus(errMsg, true);
      notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 5500 });
    } finally {
      cancelSlowTimer();
      setApprovalBusyId('');
      setApprovalBusyAction('');
      setApprovalSlowId('');
    }
  }

  async function handleBuyLandDeed() {
    const listing = activeParcel?.activeLandListing;
    if (!listing?.id || buyLandBusy) return;
    if (!user?.id) {
      if (typeof onRequestLogin === 'function') {
        onRequestLogin();
      } else {
        flashStatus('Sign in to buy this Land Deed NFT.', true);
      }
      return;
    }
    setBuyLandBusy(true);
    try {
      const res = await api.buyLandListing(listing.id);
      const bundledCount = Number(res?.bundledArtworks?.length || 0);
      const msg =
        bundledCount > 0
          ? `Purchased Land Deed #${res?.deed?.tokenId || listing.tokenId} (+${bundledCount} bundled artwork${bundledCount === 1 ? '' : 's'}) for ${listing.priceEth} ETH!`
          : `Purchased Land Deed #${res?.deed?.tokenId || listing.tokenId} for ${listing.priceEth} ETH!`;
      flashStatus(msg);
      notifySettingsSaved(msg);
      recordUserAction(user.id, {
        type: 'buy_land_deed',
        icon: '💎',
        title: `Bought ${landDisplayName} (${listing.priceEth} ETH)`,
        detail: `Deed #${res?.deed?.tokenId || listing.tokenId}`,
        parcelId: activeParcel?.parcelId || ''
      });
      let nextParcel = {
        ...activeParcel,
        landDeed: res?.deed || activeParcel?.landDeed || null,
        activeLandListing: null,
        ownerSub: res?.deed?.ownerSub || user.id,
        ownerAddress: res?.deed?.ownerAddress || user.walletAddress || activeParcel?.ownerAddress
      };
      let nextSculptures = activeSculptures;
      if (activeParcel?.parcelId) {
        const refreshed = await api.getLandDetail(activeParcel.parcelId).catch(() => null);
        if (refreshed?.parcel) {
          nextParcel = refreshed.parcel;
          nextSculptures = refreshed.sculptures || activeSculptures;
        }
      }
      setLocalParcel(nextParcel);
      setLocalSculptures(nextSculptures);
      onPlotUpdated?.({ parcel: nextParcel, sculptures: nextSculptures });
    } catch (err) {
      const errMsg = err?.message || 'Could not complete Land Deed purchase.';
      flashStatus(errMsg, true);
      notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 6500 });
    } finally {
      setBuyLandBusy(false);
    }
  }

  const isSelectedArtworkOwner = useMemo(() => {
    if (!user || !selectedArtwork) return false;
    if (user.id && selectedArtwork.creatorSub && selectedArtwork.creatorSub === user.id) return true;
    const ownerAddr = String(
      selectedArtwork.recipientAddress || selectedArtwork.ownerAddress || ''
    ).toLowerCase();
    return Boolean(ownerAddr && userWallets.has(ownerAddr));
  }, [selectedArtwork, user, userWallets]);

  const canManageSelectedArtwork = Boolean(
    user &&
      selectedArtwork &&
      (isLandOwner || isSelectedArtworkOwner || selectedArtwork.viewerCanEdit)
  );

  const [labelDeleteTarget, setLabelDeleteTarget] = useState(null);
  const [labelDeleteBusy, setLabelDeleteBusy] = useState(false);
  const [labelDeleteError, setLabelDeleteError] = useState('');
  const [copiedLabelArtworkId, setCopiedLabelArtworkId] = useState('');

  const canOwnerManageLabelArtwork = useCallback(
    (sc) =>
      Boolean(
        isDesktop &&
          isSculptureOwnedByUser(sc, {
            user,
            ownedParcelIds: isLandOwner && activeParcel?.parcelId ? [activeParcel.parcelId] : []
          })
      ),
    [isDesktop, user, isLandOwner, activeParcel?.parcelId]
  );
  const canOwnerManageLabelArtworkRef = useRef(canOwnerManageLabelArtwork);
  canOwnerManageLabelArtworkRef.current = canOwnerManageLabelArtwork;

  // Delete / Backspace -> Open "Are you sure?" confirmation dialog when an owned artwork is selected
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (
      selectedTarget !== 'artwork' ||
      !selectedArtwork?.id ||
      selectedArtwork.isPendingPreview ||
      labelDeleteTarget ||
      labelDeleteBusy ||
      editingArtworkId ||
      artBusy
    ) {
      return undefined;
    }
    const canDeleteSelected = isSculptureOwnedByUser(selectedArtwork, {
      user,
      ownedParcelIds: isLandOwner && activeParcel?.parcelId ? [activeParcel.parcelId] : []
    });
    if (!canDeleteSelected) return undefined;
    const onKeyDown = (e) => {
      if (!isDeleteKeyEvent(e)) return;
      if (isTextEditingKeyboardTarget(e.target)) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector(
          '[data-testid="sculpture-modal-header"], [data-testid="delete-sculpture-confirm-modal"], [role="alertdialog"]'
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setLabelDeleteError('');
      setLabelDeleteTarget(selectedArtwork);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedTarget,
    selectedArtwork,
    labelDeleteTarget,
    labelDeleteBusy,
    editingArtworkId,
    artBusy,
    user,
    isLandOwner,
    activeParcel?.parcelId
  ]);

  const handleCopyLabelArtworkLink = useCallback(async (sc) => {
    if (!sc?.id) return;
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopiedLabelArtworkId(sc.id);
      setTimeout(() => setCopiedLabelArtworkId((cur) => (cur === sc.id ? '' : cur)), 1800);
      notifySettingsSaved(`Copied direct link for "${sc.title || 'Artwork'}"!`);
    }
  }, []);

  const handleEditLabelArtwork = useCallback(
    (sc) => {
      if (!sc) return;
      if (typeof onSelectSculpture === 'function') {
        onSelectSculpture(sc);
        return;
      }
      setSelectedTarget('artwork');
      setSelectedSculptureId(sc.id);
      setEditingArtworkId(sc.id);
      setDetailsExpanded(true);
    },
    [onSelectSculpture]
  );

  const handleConfirmLabelDeleteArtwork = useCallback(async () => {
    if (!labelDeleteTarget?.id || labelDeleteBusy) return;
    const target = labelDeleteTarget;
    setLabelDeleteBusy(true);
    setLabelDeleteError('');
    try {
      await api.deleteSculpture(target.id);
      const nextList = (localSculptures || []).filter((s) => s.id !== target.id);
      setLocalSculptures(nextList);
      if (selectedSculptureId === target.id) {
        setSelectedSculptureId('');
        setSelectedTarget('land');
      }
      setLabelDeleteTarget(null);
      notifySettingsSaved(`Deleted "${target.title || 'Artwork'}" permanently.`);
      onPlotUpdated?.({ parcel: activeParcel, sculptures: nextList });
    } catch (err) {
      setLabelDeleteError(err?.message || 'Could not delete artwork.');
    } finally {
      setLabelDeleteBusy(false);
    }
  }, [labelDeleteTarget, labelDeleteBusy, localSculptures, selectedSculptureId, onPlotUpdated, activeParcel]);

  const distanceMeters = useMemo(() => {
    if (
      !hasCenter ||
      !userLocation ||
      !Number.isFinite(Number(userLocation.lat)) ||
      !Number.isFinite(Number(userLocation.lng))
    ) {
      return null;
    }
    return haversineMeters(
      Number(userLocation.lat),
      Number(userLocation.lng),
      centerLat,
      centerLng
    );
  }, [hasCenter, userLocation, centerLat, centerLng]);

  const nearThresholdMeters = useMemo(() => {
    const w = Number(activeParcel?.volume?.widthMeters || 14);
    const d = Number(activeParcel?.volume?.depthMeters || 14);
    return Math.max(75, Math.hypot(w / 2, d / 2) + 35);
  }, [activeParcel]);

  const isNearProperty = distanceMeters !== null && distanceMeters <= nearThresholdMeters;

  const plotChatLand = useMemo(
    () =>
      activeParcel
        ? {
            ...activeParcel,
            displayName: landDisplayName,
            sculptures: visibleSculptures,
            edgeDistanceMeters: distanceMeters,
            distanceMeters,
            isInside:
              isNearProperty &&
              distanceMeters !== null &&
              distanceMeters <= Math.max(15, nearThresholdMeters - 35),
            outOfArRange: distanceMeters !== null && !isNearProperty
          }
        : null,
    [
      activeParcel,
      landDisplayName,
      visibleSculptures,
      distanceMeters,
      isNearProperty,
      nearThresholdMeters
    ]
  );
  const plotChatSummary = useMemo(() => getLandChatLiveSummary(plotChatLand), [plotChatLand]);
  const plotChatTarget = useMemo(
    () => resolveLandChatTarget(plotChatLand, landDisplayName),
    [plotChatLand, landDisplayName]
  );
  const plotChatAvailability = useMemo(
    () =>
      evaluateLandChatAvailability({
        land: plotChatLand,
        displayName: landDisplayName,
        isDesktop,
        isSignedIn: Boolean(user),
        userId: user?.id || '',
        cameraReady: isDesktop ? false : Boolean(cameraReady),
        hasLocation: Boolean(userLocation),
        unitSystem
      }),
    [plotChatLand, landDisplayName, isDesktop, user, cameraReady, userLocation, unitSystem]
  );
  const canOpenPlotChat = Boolean(
    plotChatAvailability.canChat && plotChatTarget && typeof onOpenLandChat === 'function'
  );

  const directionsUrl = hasCenter
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
        `${centerLat.toFixed(6)},${centerLng.toFixed(6)}`
      )}`
    : '';

  const resolvePlotChatLock = () => {
    const res = plotChatAvailability.resolution || null;
    const actionType = res?.actionType || '';
    if (actionType === 'open_mobile_qr' && activeParcel) {
      setQrPopupParcel(activeParcel);
      return;
    }
    if (actionType === 'get_directions' && (res?.href || directionsUrl)) {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(res?.href || directionsUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (actionType === 'sign_in' && typeof onRequestLogin === 'function') {
      onRequestLogin();
      return;
    }
    if (actionType === 'enable_camera' || actionType === 'open_calibration') {
      dispatchErrorResolveAction({
        actionType,
        parcelId: activeParcel?.parcelId || '',
        land: plotChatLand || activeParcel,
        chatTarget: plotChatTarget || null,
        returnToChat: true,
        source: 'chat',
        href: res?.href || directionsUrl,
        code: plotChatAvailability.code || ''
      });
      return;
    }
    if (actionType === 'add_art' && typeof onMakeArt === 'function' && activeParcel) {
      onMakeArt(activeParcel);
      return;
    }
    if (actionType === 'manage_land' && typeof onOpenManageLand === 'function') {
      onOpenManageLand(activeParcel?.parcelId || '');
      return;
    }
    dispatchErrorResolveAction({
      actionType: actionType || 'enable_camera',
      parcelId: activeParcel?.parcelId || '',
      land: plotChatLand || activeParcel,
      chatTarget: plotChatTarget || null,
      returnToChat: true,
      source: 'chat',
      href: res?.href || directionsUrl,
      code: plotChatAvailability.code || ''
    });
  };

  const notifyPlotChatLocked = () => {
    notifySettingsSaved(
      plotChatAvailability.reason,
      buildLandChatLockNoticeOptions(plotChatAvailability, {
        land: activeParcel,
        directionsUrl,
        onResolve: resolvePlotChatLock
      })
    );
  };

  const directionsAccess = useMemo(
    () =>
      evaluateMobileLandDirectionsAccess({
        parcel: activeParcel,
        userLocation
      }),
    [activeParcel, userLocation]
  );

  // When opened via a scanned directions QR code on mobile and the user is within viewing
  // distance (< 300 ft / 91.44 m), launch live AR on-screen directional arrows immediately.
  useEffect(() => {
    if (
      isDesktop ||
      !directionsMode ||
      !activeParcel?.parcelId ||
      !directionsAccess.withinViewingDistance ||
      typeof onViewInAR !== 'function'
    ) {
      return;
    }
    if (autoDirectedParcelRef.current === activeParcel.parcelId) return;
    autoDirectedParcelRef.current = activeParcel.parcelId;
    onViewInAR(activeParcel, visibleSculptures);
  }, [
    activeParcel,
    directionsAccess.withinViewingDistance,
    directionsMode,
    isDesktop,
    onViewInAR,
    visibleSculptures
  ]);

  const canShowDirections = Boolean(directionsUrl && directionsAccess.withinDirectionsRange);
  const showCentralArArrowsBtn = Boolean(
    !isDesktop &&
      directionsAccess.withinViewingDistance &&
      typeof onViewInAR === 'function'
  );

  // When arriving from a QR directions scan while still away from the property,
  // open the bottom details drawer automatically so the fitted Distance + Navigate bar is immediately ready.
  const autoExpandedDirectionsRef = useRef('');
  useEffect(() => {
    const pid = activeParcel?.parcelId || '';
    if (!pid || !directionsMode || isDesktop || directionsAccess.withinViewingDistance) return;
    if (!canShowDirections || !directionsAccess.isFar) return;
    if (autoExpandedDirectionsRef.current === pid) return;
    autoExpandedDirectionsRef.current = pid;
    setDetailsExpanded(true);
  }, [
    activeParcel?.parcelId,
    canShowDirections,
    directionsAccess.isFar,
    directionsAccess.withinViewingDistance,
    directionsMode,
    isDesktop
  ]);

  function flashStatus(text, isError = false) {
    setStatusBanner({ text, isError });
    if (!isError) {
      setTimeout(() => {
        setStatusBanner((cur) => (cur.text === text ? { text: '', isError: false } : cur));
      }, 3200);
    }
  }

  const handleSelectLandTarget = useCallback(() => {
    setSelectedTarget('land');
    setSelectedSculptureId('');
    setEditingArtworkId('');
    setConfirmRemoveId('');
    setIsMapFull(false);
    setFocusParcelTick((t) => t + 1);
    const map = mapRef.current;
    if (map && hasCenter) {
      const parcelLayer = map2dParcelLayerRef.current;
      if (parcelLayer && typeof parcelLayer.getBounds === 'function') {
        const hostW = mapHostRef.current?.clientWidth || 0;
        const isNarrow2d = hostW > 0 && hostW < 520;
        map.fitBounds(parcelLayer.getBounds(), {
          paddingTopLeft: isNarrow2d ? [44, 114] : [56, 84],
          paddingBottomRight: isNarrow2d ? [44, 86] : [56, 56],
          maxZoom: 21,
          animate: true
        });
      } else {
        map.setView([centerLat, centerLng], 19, { animate: true });
      }
      map2dUserMovedRef.current = false;
    }
  }, [centerLat, centerLng, hasCenter]);

  const handleSelectArtworkTarget = useCallback(
    (sc, opts = {}) => {
      if (!sc?.id) return;
      // Pending approval previews open straight into the zoomed-in isometric 3D approval modal
      if (sc.isPendingPreview && typeof onSelectSculpture === 'function') {
        onSelectSculpture(sc);
        return;
      }
      // If an on-screen artwork label is already selected, clicking it again opens the full 3D art view.
      // Clicking an off-screen edge tag or bottom stepper arrow ALWAYS centers that object in the stage.
      if (
        !opts?.fromEdgeTag &&
        !opts?.fromStepper &&
        selectedTarget === 'artwork' &&
        selectedSculptureId === sc.id &&
        typeof onSelectSculpture === 'function'
      ) {
        onSelectSculpture(sc);
        return;
      }
      setSelectedTarget('artwork');
      setSelectedSculptureId(sc.id);
      setEditingLand(false);
      setEditingArtworkId('');
      setConfirmRemoveId('');
      setIsMapFull(false);
      setFocusSculptureTick((t) => t + 1);
      const map = mapRef.current;
      if (map) {
        const vol = activeParcelRef.current ? resolveParcelVolume(activeParcelRef.current) : null;
        const target = resolveSculptureWorldTarget(sc, vol);
        if (target && Number.isFinite(target.lat) && Number.isFinite(target.lng)) {
          map.setView([target.lat, target.lng], Math.max(20, map.getZoom?.() || 20), {
            animate: true
          });
          map2dUserMovedRef.current = false;
        }
      }
    },
    [onSelectSculpture, selectedSculptureId, selectedTarget]
  );

  const handleOpenArtworkDetails = useCallback(
    (sc) => {
      if (!sc?.id) return;
      if (sc.isPendingPreview && typeof onSelectSculpture === 'function') {
        onSelectSculpture(sc);
        return;
      }
      setSelectedTarget('artwork');
      setSelectedSculptureId(sc.id);
      setEditingLand(false);
      setEditingArtworkId('');
      setConfirmRemoveId('');
      setIsMapFull(false);
      setDetailsExpanded(true);
      setDetailsScrolled(false);
      if (isDesktop && desktopStagePct <= 0) {
        setDesktopStagePct(52);
      }
      setFocusSculptureTick((t) => t + 1);
      const map = mapRef.current;
      if (map) {
        const vol = activeParcelRef.current ? resolveParcelVolume(activeParcelRef.current) : null;
        const target = resolveSculptureWorldTarget(sc, vol);
        if (target && Number.isFinite(target.lat) && Number.isFinite(target.lng)) {
          map.setView([target.lat, target.lng], Math.max(20, map.getZoom?.() || 20), {
            animate: true
          });
          map2dUserMovedRef.current = false;
        }
      }
    },
    [desktopStagePct, isDesktop, onSelectSculpture]
  );

  const selectorPillsRef = useRef(null);
  const [selectorScrollEdge, setSelectorScrollEdge] = useState({ left: false, right: false });
  const stepperSculptures = useMemo(
    () => activeSculptures.filter((sc) => sc && !sc.hidden && !sc.isPendingPreview && sc.id),
    [activeSculptures]
  );
  const isManyObjectsBar = useMemo(
    () => shouldDeclutterArtworkCallouts(stepperSculptures),
    [stepperSculptures]
  );
  const activeStepperIndex = useMemo(() => {
    if (selectedTarget !== 'artwork' || !selectedSculptureId) return -1;
    return stepperSculptures.findIndex((sc) => String(sc.id) === String(selectedSculptureId));
  }, [selectedTarget, selectedSculptureId, stepperSculptures]);

  const handleStepArtwork = useCallback(
    (direction) => {
      const currentId = selectedTarget === 'artwork' ? selectedSculptureId : '';
      const next = resolveAdjacentArtworkSelection(stepperSculptures, currentId, direction);
      if (next?.sculpture) {
        handleSelectArtworkTarget(next.sculpture, { fromStepper: true });
      }
    },
    [handleSelectArtworkTarget, selectedSculptureId, selectedTarget, stepperSculptures]
  );
  const syncSelectorScrollEdge = useCallback(() => {
    const el = selectorPillsRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const left = el.scrollLeft > 2;
    const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
    setSelectorScrollEdge((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  useEffect(() => {
    if (isMapFull) return undefined;
    syncSelectorScrollEdge();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncSelectorScrollEdge)
        : 0;
    const el = selectorPillsRef.current;
    let ro = null;
    if (el && typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(syncSelectorScrollEdge);
      ro.observe(el);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncSelectorScrollEdge);
    }
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (ro) ro.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', syncSelectorScrollEdge);
      }
    };
  }, [
    isMapFull,
    detailsExpanded,
    landDisplayName,
    activeSculptures.length,
    pendingPreviewSculptures.length,
    selectedTarget,
    selectedSculptureId,
    syncSelectorScrollEdge
  ]);

  // Whenever the user selects a model (on canvas, label, or object menu), smoothly scroll the
  // bottom side-scrolling object menu so the selected item centers cleanly in view.
  useEffect(() => {
    if (isMapFull) return undefined;
    const container = selectorPillsRef.current;
    if (!container) return undefined;
    const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
    if (maxScroll <= 0) {
      syncSelectorScrollEdge();
      return undefined;
    }
    const targetPill =
      selectedTarget === 'artwork' && selectedSculptureId
        ? Array.from(container.children).find(
            (node) => node?.getAttribute?.('data-sculpture-id') === String(selectedSculptureId)
          )
        : container.querySelector?.('[data-testid="plot-tab-land"]');
    if (!targetPill) return undefined;

    const itemOffsetLeft =
      Number.isFinite(targetPill.offsetLeft) &&
      (targetPill.offsetLeft > 0 || targetPill === container.firstElementChild)
        ? targetPill.offsetLeft
        : typeof targetPill.getBoundingClientRect === 'function' &&
            typeof container.getBoundingClientRect === 'function'
          ? targetPill.getBoundingClientRect().left -
            container.getBoundingClientRect().left +
            container.scrollLeft
          : 0;
    const itemWidth =
      targetPill.offsetWidth ||
      (typeof targetPill.getBoundingClientRect === 'function'
        ? targetPill.getBoundingClientRect().width
        : 0);
    const targetLeft = computeCenteredHorizontalScrollLeft({
      containerWidth: container.clientWidth,
      scrollWidth: container.scrollWidth,
      itemOffsetLeft,
      itemWidth
    });

    if (Math.abs((container.scrollLeft || 0) - targetLeft) > 1) {
      if (typeof container.scrollTo === 'function') {
        try {
          container.scrollTo({ left: targetLeft, behavior: 'smooth' });
        } catch {
          container.scrollLeft = targetLeft;
        }
      } else {
        container.scrollLeft = targetLeft;
      }
    }
    syncSelectorScrollEdge();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncSelectorScrollEdge)
        : 0;
    const settleTimer =
      typeof setTimeout === 'function' ? setTimeout(syncSelectorScrollEdge, 320) : 0;
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, [
    selectedTarget,
    selectedSculptureId,
    isMapFull,
    activeSculptures.length,
    pendingPreviewSculptures.length,
    syncSelectorScrollEdge
  ]);

  const activeParcelRef = useRef(activeParcel);
  const stageParcelsRef = useRef(stageParcels);
  const visibleSculpturesRef = useRef(mapDisplaySculptures);
  const selectedSculptureIdRef = useRef(selectedSculptureId);
  selectedSculptureIdRef.current = selectedSculptureId;
  const highlightedSculptureIdRef = useRef(highlightedSculptureId);
  const isPreviewModeRef = useRef(isPreviewMode);
  const landDisplayNameRef = useRef(landDisplayName);
  const unitSystemRef = useRef(unitSystem);
  const isDesktopVariantRef = useRef(variant === 'desktop');
  const hasAddLandItemRef = useRef(Boolean(onOpenAddLandItem));

  useEffect(() => {
    activeParcelRef.current = activeParcel;
    stageParcelsRef.current = stageParcels;
    visibleSculpturesRef.current = mapDisplaySculptures;
    selectedSculptureIdRef.current = selectedSculptureId;
    highlightedSculptureIdRef.current = highlightedSculptureId;
    isPreviewModeRef.current = isPreviewMode;
    landDisplayNameRef.current = landDisplayName;
    unitSystemRef.current = unitSystem;
    isDesktopVariantRef.current = variant === 'desktop';
    hasAddLandItemRef.current = Boolean(onOpenAddLandItem);
  }, [activeParcel, highlightedSculptureId, isPreviewMode, landDisplayName, mapDisplaySculptures, onOpenAddLandItem, selectedSculptureId, stageParcels, unitSystem, variant]);

  const recompute2dOverlay = useCallback(() => {
    const map = mapRef.current;
    const host = mapHostRef.current;
    const curParcel = activeParcelRef.current;
    if (!map || !host || !curParcel) return;

    const w = host.clientWidth || 0;
    const h = host.clientHeight || 0;
    if (w <= 0 || h <= 0) return;

    const corners = Array.isArray(curParcel?.volume?.corners) ? curParcel.volume.corners : [];
    let pts = [];
    if (corners.length >= 4) {
      pts = corners.slice(0, 4).map(([lng, lat]) => {
        const pt = map.latLngToContainerPoint([Number(lat), Number(lng)]);
        return { x: pt.x, y: pt.y };
      });
    } else if (curParcel?.bounds?.sw && curParcel?.bounds?.ne) {
      const [sLat, wLng] = curParcel.bounds.sw;
      const [nLat, eLng] = curParcel.bounds.ne;
      pts = [
        [nLat, wLng],
        [nLat, eLng],
        [sLat, eLng],
        [sLat, wLng]
      ].map(([lat, lng]) => {
        const pt = map.latLngToContainerPoint([Number(lat), Number(lng)]);
        return { x: pt.x, y: pt.y };
      });
    }

    let landTag = null;
    if (pts.length >= 4) {
      const topCenterX = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
      const topCenterY = Math.min(...pts.map((p) => p.y));
      const bottomCenterY = Math.max(...pts.map((p) => p.y));
      const isSoloPlus2d = Boolean(hasAddLandItemRef.current);
      const pillHeight = isSoloPlus2d ? 32 : w < 520 ? 34 : 36;
      const minTopY = w < 520 ? 50 : 46;
      const pinTopMobile = w < 520;
      const idealAboveY = topCenterY - pillHeight - 20;
      const placeBelow =
        !pinTopMobile && idealAboveY < minTopY && bottomCenterY + 18 + pillHeight <= h - 20;
      const labelY = pinTopMobile
        ? minTopY
        : placeBelow
        ? Math.min(h - pillHeight - 16, bottomCenterY + 18)
        : Math.max(minTopY, idealAboveY);
      const halfPad = isSoloPlus2d ? 24 : Math.min(140, Math.max(80, Math.round(w * 0.32)));
      const clampedX = pinTopMobile
        ? Math.round(w / 2)
        : Math.max(halfPad, Math.min(w - halfPad, topCenterX));
      const insetPx = isSoloPlus2d ? 4 : 2;
      if (topCenterX >= -80 && topCenterX <= w + 80 && topCenterY >= -60 && topCenterY <= h + 80) {
        landTag = {
          centerX: Math.round(clampedX),
          y: Math.round(labelY),
          w: Math.round(halfPad * 2),
          h: pillHeight,
          fromX: Math.round(clampedX),
          fromY: Math.round(placeBelow ? labelY + insetPx : labelY + pillHeight - insetPx),
          toX: Math.round(topCenterX),
          toY: Math.round(placeBelow ? bottomCenterY : topCenterY),
          placement: placeBelow ? 'south' : 'north',
          pinnedTop: pinTopMobile
        };
      }
    }

    const landBox2d = pts.length >= 3 ? buildProjectedLandBox(pts) : null;
    const land2dAvoidRects = landTag
      ? [{ x: landTag.centerX - landTag.w / 2, y: landTag.y, w: landTag.w, h: landTag.h }]
      : [];
    const calloutSculptures2d = selectVisibleCanvasCalloutSculptures(
      visibleSculpturesRef.current || [],
      { selectedSculptureId: selectedSculptureIdRef.current || '' }
    );
    const allCallouts = computeSideArtworkCallouts({
      sculptures: calloutSculptures2d,
      volume: curParcel?.volume || null,
      viewportWidth: w,
      viewportHeight: h,
      selectedSculptureId: selectedSculptureIdRef.current || '',
      topInsetPx:
        w < 520 && landTag
          ? Math.max(52, Math.ceil(landTag.y + landTag.h + 8))
          : w < 520
          ? 52
          : 48,
      bottomInsetPx: w < 520 ? 48 : 44,
      marginPx: w < 520 ? 8 : 14,
      gapPx: 6,
      landBox: landBox2d,
      dockOutsideBox: true,
      boxGapPx: w < 520 ? 14 : 18,
      avoidRects: land2dAvoidRects,
      hasPendingQuickActions: canQuickApproveCalloutRef.current,
      hideShareButtons: isPreviewModeRef.current,
      getExtraChromePx: (sc) => {
        const ownerChrome = canOwnerManageLabelArtworkRef.current?.(sc)
          ? 2 * (w < 520 ? 24 : 34) + 4
          : 0;
        const liveBadgeChrome =
          highlightedSculptureIdRef.current &&
          sc?.id === highlightedSculptureIdRef.current &&
          !sc?.isPendingPreview
            ? 46
            : 0;
        return ownerChrome + liveBadgeChrome;
      },
      projectScreenPt: (lng, lat) => {
        const pt = map.latLngToContainerPoint([Number(lat), Number(lng)]);
        return { x: pt.x, y: pt.y };
      }
    });

    const desktopPointers = Boolean(isDesktopVariantRef.current);
    const callouts = desktopPointers
      ? allCallouts.filter((c) => !c.isOffScreen)
      : allCallouts;
    const offScreenSculptures = desktopPointers
      ? allCallouts.filter((c) => c.isOffScreen)
      : [];

    let neighborArrows = [];
    const hideShortDesktopArrows = shouldHideCrowdedDesktopEdgeArrows({
      isDesktop: desktopPointers,
      showcaseMode: true,
      viewportHeight: h
    });
    if (desktopPointers && !hideShortDesktopArrows) {
      const focusedVol = resolveParcelVolume(curParcel);
      const curPid = String(curParcel.parcelId || '');
      const otherEntries = (stageParcelsRef.current || [])
        .filter((p) => p?.parcelId && String(p.parcelId) !== curPid)
        .map((p) => ({ parcel: p, volume: resolveParcelVolume(p) }))
        .filter((e) => Boolean(e.volume));

      if (focusedVol && (otherEntries.length > 0 || offScreenSculptures.length > 0)) {
        const measured2dHud = [];
        const stageEl = host.parentElement;
        if (stageEl && typeof stageEl.getBoundingClientRect === 'function') {
          const stageRect = stageEl.getBoundingClientRect();
          stageEl
            .querySelectorAll('.mobile-iso-fab-row, .mobile-parcel-map-pill, .leaflet-control-attribution')
            .forEach((node) => {
              const r = node.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                measured2dHud.push({
                  x: r.left - stageRect.left,
                  y: r.top - stageRect.top,
                  w: r.width,
                  h: r.height
                });
              }
            });
        }
        const reservedRects = buildDefaultHudReservedRects({
          stageWidth: w,
          stageHeight: h,
          topLeftWidth: 0,
          measuredRects: measured2dHud
        });
        if (landTag) {
          reservedRects.push({
            x: landTag.centerX - 96,
            y: landTag.y - 2,
            w: 192,
            h: 34
          });
        }
        for (const c of callouts) {
          reservedRects.push({ x: c.x, y: c.y, w: c.width, h: c.height || 40 });
        }
        const avoidRects = [];
        if (pts.length >= 4) {
          const minX = Math.min(...pts.map((p) => p.x));
          const maxX = Math.max(...pts.map((p) => p.x));
          const minY = Math.min(...pts.map((p) => p.y));
          const maxY = Math.max(...pts.map((p) => p.y));
          if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
            avoidRects.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
          }
        }
        neighborArrows = computeNeighborEdgeArrows({
          focusedEntry: { parcel: curParcel, volume: focusedVol },
          otherEntries,
          otherSculptures: offScreenSculptures,
          projectLngLat: (lng, lat) => map.latLngToContainerPoint([Number(lat), Number(lng)]),
          viewportWidth: w,
          viewportHeight: h,
          bearingDeg: 0,
          reservedRects,
          avoidRects,
          maxArrows: 6,
          topInsetY: 10,
          bottomInsetY: 10,
          onScreenPointers: true,
          defaultLandColor: isMapFullRef.current ? '#ff4da6' : '',
          unitSystem: unitSystemRef.current
        });
      }
    }

    setMap2dOverlay({ width: w, height: h, landTag, callouts, neighborArrows });
  }, []);

  const handleRecenter2D = useCallback(() => {
    const map = mapRef.current;
    if (!map || !hasCenter) return;
    const parcelLayer = map2dParcelLayerRef.current;
    if (parcelLayer && typeof parcelLayer.getBounds === 'function') {
      const hostW = mapHostRef.current?.clientWidth || 0;
      const isNarrow2d = hostW > 0 && hostW < 520;
      map.fitBounds(parcelLayer.getBounds(), {
        paddingTopLeft: isNarrow2d ? [44, 114] : [56, 84],
        paddingBottomRight: isNarrow2d ? [44, 86] : [56, 56],
        maxZoom: 21,
        animate: true
      });
    } else {
      map.setView([centerLat, centerLng], 19, { animate: true });
    }
    map2dUserMovedRef.current = Boolean(isMapFullRef.current);
  }, [centerLat, centerLng, hasCenter]);

  // Reset initial 2D fit flag when navigating to a different parcel
  useEffect(() => {
    map2dInitialFittedRef.current = false;
    map2dUserMovedRef.current = false;
  }, [activeParcel?.parcelId]);

  // Optional 2D Leaflet view when user explicitly toggles 3D -> 2D
  useEffect(() => {
    if (mapDimensionMode !== '2d' || !mapHostRef.current || !hasCenter || mapRef.current) {
      return undefined;
    }

    const saved = isMapFullRef.current ? sharedViewportRef.current : null;
    const hasSaved = Boolean(
      saved &&
        Number.isFinite(Number(saved.lat)) &&
        Number.isFinite(Number(saved.lng)) &&
        Number.isFinite(Number(saved.zoom))
    );
    const startCenter = hasSaved ? [Number(saved.lat), Number(saved.lng)] : [centerLat, centerLng];
    const startZoom = hasSaved ? Math.max(3, Math.min(21.5, Number(saved.zoom))) : 19;
    if (hasSaved || isMapFullRef.current) {
      map2dUserMovedRef.current = true;
      map2dInitialFittedRef.current = true;
    } else {
      map2dUserMovedRef.current = false;
      map2dInitialFittedRef.current = false;
    }

    const map = L.map(mapHostRef.current, {
      center: startCenter,
      zoom: startZoom,
      maxZoom: 21.5,
      zoomControl: false,
      attributionControl: true
    });

    if (mapHostRef.current) {
      mapHostRef.current.classList.toggle('is-map-light', mapThemeRef.current === 'light');
    }
    const tileCfg = getLeafletTileConfig(mapThemeRef.current);
    tileLayerRef.current = L.tileLayer(tileCfg.url, tileCfg.options).addTo(map);

    const markMoved = () => {
      map2dUserMovedRef.current = true;
    };
    const syncViewAndOverlay = () => {
      const c = map.getCenter();
      if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
        sharedViewportRef.current = {
          ...(sharedViewportRef.current || {}),
          lat: Number(c.lat.toFixed(6)),
          lng: Number(c.lng.toFixed(6)),
          zoom: Number(map.getZoom().toFixed(2))
        };
      }
      recompute2dOverlay();
    };

    map.on('dragstart', markMoved);
    map.on('zoomstart', markMoved);
    map.on('move', recompute2dOverlay);
    map.on('zoom', recompute2dOverlay);
    map.on('moveend', syncViewAndOverlay);

    const layer = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layer;
    const unregisterSpacePan = registerSpacebarMapPan({
      id: 'plot-visit-2d',
      getContainer: () => mapHostRef.current,
      getMap: () => mapRef.current,
      kind: 'leaflet',
      onPanStart: markMoved
    });

    let observer = null;
    if (typeof ResizeObserver === 'function' && mapHostRef.current) {
      observer = new ResizeObserver(() => {
        map.invalidateSize({ animate: false, pan: false });
        recompute2dOverlay();
      });
      observer.observe(mapHostRef.current);
    }

    const t = setTimeout(() => {
      map.invalidateSize({ animate: false, pan: false });
      recompute2dOverlay();
    }, 100);
    return () => {
      clearTimeout(t);
      observer?.disconnect();
      unregisterSpacePan();
      map.off('dragstart', markMoved);
      map.off('zoomstart', markMoved);
      map.off('move', recompute2dOverlay);
      map.off('zoom', recompute2dOverlay);
      map.off('moveend', syncViewAndOverlay);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      tileLayerRef.current = null;
      map2dParcelLayerRef.current = null;
    };
  }, [hasCenter, centerLat, centerLng, mapDimensionMode, recompute2dOverlay]);

  useEffect(() => {
    if (mapDimensionMode !== '2d') return;
    const map = mapRef.current;
    if (!map) return;
    if (mapHostRef.current) {
      mapHostRef.current.classList.toggle('is-map-light', !isDarkMap);
    }
    try {
      if (tileLayerRef.current) {
        map.removeLayer(tileLayerRef.current);
      }
      const nextCfg = getLeafletTileConfig(mapTheme);
      tileLayerRef.current = L.tileLayer(nextCfg.url, nextCfg.options).addTo(map);
      if (typeof tileLayerRef.current.bringToBack === 'function') {
        tileLayerRef.current.bringToBack();
      }
    } catch {
      // ignore during map teardown
    }
  }, [isDarkMap, mapDimensionMode, mapTheme]);

  useEffect(() => {
    if (mapDimensionMode !== '2d') return undefined;
    const map = mapRef.current;
    if (!map) return undefined;
    const t = setTimeout(() => {
      map.invalidateSize({ animate: false, pan: false });
      recompute2dOverlay();
    }, 80);
    return () => clearTimeout(t);
  }, [isMapFull, mapDimensionMode, recompute2dOverlay]);

  useEffect(() => {
    if (mapDimensionMode !== '2d') return;
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer || !hasCenter) return;

    layer.clearLayers();
    map.invalidateSize({ animate: false, pan: false });

    // Always render neighboring lands in 2D view with a much lighter outline color
    // so users can clearly see where nearby lands sit relative to the focused land.
    const isLight2dMap = mapTheme === 'light';
    for (const other of stageParcels) {
      if (!other?.parcelId || other.parcelId === activeParcel?.parcelId) continue;
      const neighborStyle = resolveNeighborLand2dStyle(other, {
        isLightMap: isLight2dMap,
        isExpanded: Boolean(isMapFull)
      });
      const resolvedOtherVol =
        Array.isArray(other?.volume?.corners) && other.volume.corners.length >= 4
          ? other.volume
          : resolveParcelVolume(other);
      const otherCorners = Array.isArray(resolvedOtherVol?.corners)
        ? resolvedOtherVol.corners
        : Array.isArray(resolvedOtherVol?.ring) && resolvedOtherVol.ring.length >= 4
        ? resolvedOtherVol.ring.slice(0, 4)
        : [];
      let otherLayer = null;
      if (otherCorners.length >= 4) {
        otherLayer = L.polygon(
          otherCorners.slice(0, 4).map(([lng, lat]) => [Number(lat), Number(lng)]),
          {
            ...neighborStyle,
            className: 'plot-2d-neighbor-land-outline'
          }
        );
      } else if (other?.bounds?.sw && other?.bounds?.ne) {
        otherLayer = L.rectangle([other.bounds.sw, other.bounds.ne], {
          ...neighborStyle,
          className: 'plot-2d-neighbor-land-outline'
        });
      }
      if (otherLayer) {
        otherLayer
          .bindTooltip(resolveLandDisplayName(other, { defaultName: 'Land' }))
          .on('click', () => handleSelectNeighborOnMap(other))
          .addTo(layer);
      }
    }

    const activeLandTheme = resolveLandColorTheme({ ...activeParcel, frozen: isFrozen });
    const stroke = activeLandTheme.outerColor;
    const corners = Array.isArray(activeParcel?.volume?.corners) ? activeParcel.volume.corners : [];

    let parcelLayer = null;
    if (corners.length >= 4) {
      const latLngs = corners.slice(0, 4).map(([lng, lat]) => [Number(lat), Number(lng)]);
      parcelLayer = L.polygon(latLngs, {
        color: stroke,
        weight: 3,
        dashArray: activeLandTheme.dashed ? '6 4' : undefined,
        fillColor: stroke,
        fillOpacity: 0.22
      })
        .on('click', () => handleSelectLandTarget())
        .addTo(layer);
    } else if (activeParcel?.bounds?.sw && activeParcel?.bounds?.ne) {
      parcelLayer = L.rectangle([activeParcel.bounds.sw, activeParcel.bounds.ne], {
        color: stroke,
        weight: 3,
        dashArray: activeLandTheme.dashed ? '6 4' : undefined,
        fillColor: stroke,
        fillOpacity: 0.22
      })
        .on('click', () => handleSelectLandTarget())
        .addTo(layer);
    }
    map2dParcelLayerRef.current = parcelLayer;

    L.circleMarker([centerLat, centerLng], {
      radius: 6,
      color: '#ffffff',
      weight: 2,
      fillColor: isFrozen ? '#38bdf8' : stroke,
      fillOpacity: 1
    })
      .bindTooltip(landDisplayName)
      .on('click', () => handleSelectLandTarget())
      .addTo(layer);

    for (const sc of visibleSculptures) {
      const sLat = Number(sc.lat);
      const sLng = Number(sc.lng);
      if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;
      L.circleMarker([sLat, sLng], {
        radius: sc.id === selectedSculptureId ? 7 : 5,
        color: '#04101a',
        weight: 1.5,
        fillColor: sc.id === selectedSculptureId ? '#ffd166' : '#ff3e7f',
        fillOpacity: 0.95
      })
        .bindTooltip(sc.title || '3D Artwork')
        .on('click', () => handleSelectArtworkTarget(sc))
        .addTo(layer);
    }

    if (
      userLocation &&
      Number.isFinite(Number(userLocation.lat)) &&
      Number.isFinite(Number(userLocation.lng))
    ) {
      L.circleMarker([Number(userLocation.lat), Number(userLocation.lng)], {
        radius: 7,
        color: '#ffffff',
        weight: 2.5,
        fillColor: '#00bbf9',
        fillOpacity: 1
      })
        .bindTooltip('You are here')
        .addTo(layer);
    }

    // Fit bounds ONLY once on initial compact 2D entry — NEVER snap back in Full View or after user panned/zoomed!
    if (!isMapFullRef.current && !map2dUserMovedRef.current && !map2dInitialFittedRef.current) {
      map2dInitialFittedRef.current = true;
      if (parcelLayer && typeof parcelLayer.getBounds === 'function') {
        const hostW = mapHostRef.current?.clientWidth || 0;
        const isNarrow2d = hostW > 0 && hostW < 520;
        map.fitBounds(parcelLayer.getBounds(), {
          paddingTopLeft: isNarrow2d ? [44, 114] : [56, 84],
          paddingBottomRight: isNarrow2d ? [44, 86] : [56, 56],
          maxZoom: 21,
          animate: false
        });
      } else {
        map.setView([centerLat, centerLng], 19, { animate: false });
      }
    }
    recompute2dOverlay();
  }, [
    activeParcel,
    stageParcels,
    visibleSculptures,
    selectedSculptureId,
    userLocation,
    hasCenter,
    centerLat,
    centerLng,
    isFrozen,
    isMapFull,
    mapTheme,
    landDisplayName,
    mapDimensionMode,
    handleSelectLandTarget,
    handleSelectArtworkTarget,
    handleSelectNeighborOnMap,
    recompute2dOverlay
  ]);

  async function handleCopyShareLink() {
    if (!activeParcel?.parcelId) return false;
    const shareUrl =
      buildLandOgShareUrl({
        parcelId: activeParcel.parcelId,
        customName: activeParcel.customName || '',
        landName: landDisplayName,
        version: liveOgShareVersion
      }) ||
      buildParcelShareUrl({
        origin: window.location.origin,
        pathname: window.location.pathname,
        parcelId: activeParcel.parcelId,
        customName: activeParcel.customName || '',
        compact: true
      });
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setLabelLinkCopied(true);
      if (labelLinkCopyTimerRef.current) clearTimeout(labelLinkCopyTimerRef.current);
      labelLinkCopyTimerRef.current = setTimeout(() => setLabelLinkCopied(false), 1800);
    }
    flashStatus(ok ? `Copied share link for "${landDisplayName}"!` : shareUrl);
    return ok;
  }

  function startEditLand() {
    setLandNameDraft(String(activeParcel?.customName || ''));
    setLandDescDraft(String(activeParcel?.description || activeParcel?.curationNote || ''));
    setEditingLand(true);
    setStatusBanner({ text: '', isError: false });
  }

  const handleOwnerRenameShortcut = useCallback(() => {
    setSelectedTarget('land');
    setSelectedSculptureId('');
    setIsMapFull(false);
    setDetailsExpanded(true);
    setLandNameDraft(String(activeParcel?.customName || ''));
    setLandDescDraft(String(activeParcel?.description || activeParcel?.curationNote || ''));
    setEditingLand(true);
    setStatusBanner({ text: '', isError: false });
  }, [activeParcel]);

  // Report the active target (Land vs specific 3D Object) upward so parent history & URL stay
  // synced live; when rendered standalone without a parent handler, sync the URL directly.
  const onActiveTargetChangeRef = useRef(onActiveTargetChange);
  onActiveTargetChangeRef.current = onActiveTargetChange;
  useEffect(() => {
    if (!activeParcel?.parcelId) return;
    const targetingRealArtwork = Boolean(
      selectedTarget === 'artwork' && selectedArtwork?.id && !selectedArtwork.isPendingPreview
    );
    if (typeof onActiveTargetChangeRef.current === 'function') {
      onActiveTargetChangeRef.current({
        kind: targetingRealArtwork ? 'artwork' : 'land',
        parcel: activeParcel,
        sculpture: targetingRealArtwork ? selectedArtwork : null
      });
      return;
    }
    if (typeof window === 'undefined') return;
    try {
      const next = buildSelectionUrlAndTitle(
        targetingRealArtwork
          ? {
              kind: 'sculpture',
              sculpture: selectedArtwork,
              parcel: activeParcel,
              parcelId: activeParcel.parcelId,
              landName: activeParcel.customName || landDisplayName || '',
              currentSearch: window.location.search,
              currentPathname: window.location.pathname
            }
          : {
              kind: 'land',
              parcel: activeParcel,
              parcelId: activeParcel.parcelId,
              landName: activeParcel.customName || '',
              directions: Boolean(directionsMode),
              currentSearch: window.location.search,
              currentPathname: window.location.pathname
            }
      );
      if (next.url) {
        const curRel = `${window.location.pathname || '/'}${window.location.search || ''}`;
        if (next.url !== curRel) {
          window.history.replaceState(window.history.state || {}, '', next.url);
        }
      }
      if (next.title && typeof document !== 'undefined') {
        document.title = next.title;
      }
    } catch {
      // ignore history errors in restricted frames
    }
  }, [activeParcel, directionsMode, landDisplayName, selectedArtwork, selectedTarget]);

  async function handleSaveLandDetails(e) {
    e.preventDefault();
    if (!activeParcel?.parcelId || landBusy) return;
    const nextName = String(landNameDraft || '').trim().replace(/[\r\n]+/g, ' ').slice(0, 48);
    const nextDesc = String(landDescDraft || '').trim().slice(0, 240);
    setLandBusy('save');
    setStatusBanner({ text: '', isError: false });
    try {
      const res = await api.updateLandParcel(activeParcel.parcelId, {
        customName: nextName,
        description: nextDesc,
        curationNote: nextDesc
      });
      const updatedParcel = {
        ...activeParcel,
        customName: res?.parcel?.customName ?? nextName,
        displayName: res?.parcel?.displayName || nextName || landDisplayName,
        description: res?.parcel?.description ?? nextDesc,
        curationNote: res?.parcel?.curationNote ?? nextDesc,
        slug: res?.parcel?.slug || activeParcel.slug
      };
      setLocalParcel(updatedParcel);
      setEditingLand(false);
      const detailSavedMsg = `Saved settings for "${updatedParcel.displayName || updatedParcel.customName}"!`;
      flashStatus(detailSavedMsg);
      notifySettingsSaved(detailSavedMsg);
      onPlotUpdated?.({ parcel: updatedParcel, sculptures: activeSculptures });
    } catch (err) {
      flashStatus(err?.message || 'Could not save land details.', true);
    } finally {
      setLandBusy('');
    }
  }

  async function handleToggleFreezeLand() {
    if (!activeParcel?.parcelId || landBusy) return;
    const nextFrozen = !isFrozen;
    setLandBusy('freeze');
    setStatusBanner({ text: '', isError: false });
    try {
      const res = await api.updateLandSettings(activeParcel.parcelId, { frozen: nextFrozen });
      const actualFrozen = Boolean(res?.settings?.frozen ?? nextFrozen);
      const updatedParcel = {
        ...activeParcel,
        frozen: actualFrozen,
        settings: { ...(activeParcel.settings || {}), frozen: actualFrozen }
      };
      setLocalParcel(updatedParcel);
      const freezeSavedMsg = actualFrozen
        ? `Frozen "${landDisplayName}" — placements paused.`
        : `Unfrozen "${landDisplayName}" — placements open.`;
      flashStatus(freezeSavedMsg);
      notifySettingsSaved(freezeSavedMsg);
      onPlotUpdated?.({ parcel: updatedParcel, sculptures: activeSculptures });
    } catch (err) {
      flashStatus(err?.message || 'Could not update freeze status.', true);
    } finally {
      setLandBusy('');
    }
  }

  function startEditArtwork(sc) {
    if (!sc) return;
    setEditingArtworkId(sc.id);
    setArtTitleDraft(String(sc.title || ''));
    setArtDescDraft(String(sc.description || ''));
    setStatusBanner({ text: '', isError: false });
  }

  async function handleSaveArtworkEdit(e, sc) {
    e.preventDefault();
    if (!sc?.id || artBusy) return;
    const nextTitle = String(artTitleDraft || '').trim().slice(0, 48);
    const nextDesc = String(artDescDraft || '').trim().slice(0, 240);
    setArtBusy('save');
    setStatusBanner({ text: '', isError: false });
    try {
      const res = await api.updateSculpture(sc.id, {
        title: nextTitle,
        description: nextDesc
      });
      const updatedSc = res?.sculpture ? { ...sc, ...res.sculpture } : { ...sc, title: nextTitle, description: nextDesc };
      const nextList = activeSculptures.map((item) => (item.id === sc.id ? updatedSc : item));
      setLocalSculptures(nextList);
      setEditingArtworkId('');
      flashStatus(`Updated "${updatedSc.title}"!`);
      onPlotUpdated?.({ parcel: activeParcel, sculptures: nextList });
    } catch (err) {
      flashStatus(err?.message || 'Could not update artwork.', true);
    } finally {
      setArtBusy('');
    }
  }

  async function handleToggleArtworkVisibility(sc) {
    if (!sc?.id || artBusy) return;
    const nextHidden = !sc.hidden;
    setArtBusy('visibility');
    setStatusBanner({ text: '', isError: false });
    try {
      const res = await api.setSculptureVisibility(sc.id, {
        hidden: nextHidden,
        reason: nextHidden ? 'Hidden by Land owner' : ''
      });
      const updatedSc = res?.sculpture ? { ...sc, ...res.sculpture } : { ...sc, hidden: nextHidden };
      const nextList = activeSculptures.map((item) => (item.id === sc.id ? updatedSc : item));
      setLocalSculptures(nextList);
      flashStatus(
        nextHidden
          ? `Hidden "${sc.title}" from public feeds.`
          : `Restored "${sc.title}" to public feeds.`
      );
      onPlotUpdated?.({ parcel: activeParcel, sculptures: nextList });
    } catch (err) {
      flashStatus(err?.message || 'Could not update artwork visibility.', true);
    } finally {
      setArtBusy('');
    }
  }

  async function handleRemoveArtwork(sc) {
    if (!sc?.id || artBusy) return;
    setArtBusy('delete');
    setStatusBanner({ text: '', isError: false });
    try {
      await api.deleteSculpture(sc.id);
      const nextList = activeSculptures.filter((item) => item.id !== sc.id);
      setLocalSculptures(nextList);
      setConfirmRemoveId('');
      setSelectedTarget('land');
      setSelectedSculptureId('');
      flashStatus(`Removed "${sc.title}" from "${landDisplayName}".`);
      onPlotUpdated?.({ parcel: activeParcel, sculptures: nextList });
    } catch (err) {
      flashStatus(err?.message || 'Could not remove artwork.', true);
    } finally {
      setArtBusy('');
    }
  }

  const stewardHandle = activeParcel?.stewardUsername || activeParcel?.ownerSub || '';

  // Record a deduplicated Land Page view on mount / parcel switch
  useEffect(() => {
    const pid = activeParcel?.parcelId;
    if (!pid || loading) return undefined;
    if (recordedPageViewsRef.current.has(pid)) return undefined;
    recordedPageViewsRef.current.add(pid);
    let cancelled = false;
    api
      .recordLandView(pid, { viewType: 'page' })
      .then((res) => {
        if (cancelled || !res?.ok) return;
        setLiveViewCounts({
          parcelId: pid,
          pageViews: Math.max(0, Number(res.pageViews || 0)),
          inPersonViews: Math.max(0, Number(res.inPersonViews || 0))
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel?.parcelId, loading]);

  // Also record an In-Person view when a mobile user opens this land page while physically standing at the property
  useEffect(() => {
    const pid = activeParcel?.parcelId;
    if (isDesktop || !isNearProperty || !pid || loading) return undefined;
    const uLat = Number(userLocation?.lat);
    const uLng = Number(userLocation?.lng);
    if (!Number.isFinite(uLat) || !Number.isFinite(uLng)) return undefined;
    if (recordedInPersonViewsRef.current.has(pid)) return undefined;
    recordedInPersonViewsRef.current.add(pid);
    let cancelled = false;
    api
      .recordLandView(pid, { viewType: 'in_person', lat: uLat, lng: uLng })
      .then((res) => {
        if (cancelled || !res?.ok) return;
        setLiveViewCounts({
          parcelId: pid,
          pageViews: Math.max(0, Number(res.pageViews || 0)),
          inPersonViews: Math.max(0, Number(res.inPersonViews || 0))
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeParcel?.parcelId, isDesktop, isNearProperty, loading, userLocation?.lat, userLocation?.lng]);

  // Privacy-safe visibility-gated dwell-time heartbeat for agentic land intelligence
  const inferredEntrySource = useMemo(() => {
    try {
      if (typeof window === 'undefined') return 'direct';
      const qs = new URLSearchParams(window.location.search || '');
      if (qs.get('from') === 'portal') return 'portal';
      if (qs.get('from') === 'gallery') return 'gallery';
      if (qs.get('from') === 'nearby') return 'nearby_alert';
      if (qs.get('from') === 'search') return 'search';
      if (qs.get('v') || qs.get('utm_source')) return 'share_link';
      return 'direct';
    } catch {
      return 'direct';
    }
  }, []);

  useLandEngagementHeartbeat({
    parcelId: activeParcel?.parcelId || '',
    enabled: Boolean(activeParcel?.parcelId && !loading),
    visitMode: !isDesktop && isNearProperty ? 'irl_ar' : mapDimensionMode === '2d' ? 'web_2d' : 'web_3d',
    entrySource: inferredEntrySource,
    lat: userLocation?.lat ?? null,
    lng: userLocation?.lng ?? null
  });

  const hasMatchingLiveViews = Boolean(
    liveViewCounts && activeParcel?.parcelId && liveViewCounts.parcelId === activeParcel.parcelId
  );
  const pageViewsCount = hasMatchingLiveViews
    ? liveViewCounts.pageViews
    : Math.max(0, Number(activeParcel?.pageViews || 0));
  const inPersonViewsCount = hasMatchingLiveViews
    ? liveViewCounts.inPersonViews
    : Math.max(0, Number(activeParcel?.inPersonViews || 0));
  const landCreatedDate = formatShortDate(
    activeParcel?.createdAt ||
      visibleSculptures[0]?.createdAt ||
      activeSculptures[0]?.createdAt ||
      activeParcel?.latestAt ||
      ''
  );

  const renderLandInfoTip = () => (
    <span className="mobile-parcel-directions-info" data-testid="parcel-directions-info">
      <InfoTip title="Land Details" mode="popover" align="left">
        <div className="plot-info-popover-content" data-testid="plot-info-popover-content">
          <div className="plot-info-row mono" data-testid="plot-info-in-person-views">
            <span>🚶 In-Person Views</span>
            <strong>{inPersonViewsCount}</strong>
          </div>
          <div className="plot-info-row mono" data-testid="plot-info-page-views">
            <span>👁️ Page Views</span>
            <strong>{pageViewsCount}</strong>
          </div>
          {hasCenter && (
            <div className="plot-info-row mono" data-testid="plot-info-coords">
              <span>📍 Location</span>
              <strong>
                {centerLat.toFixed(4)}, {centerLng.toFixed(4)}
              </strong>
            </div>
          )}
          {landDimensions && (
            <div className="plot-info-row mono" data-testid="plot-info-dimensions">
              <span>📐 Dimensions</span>
              <strong>{landDimensions}</strong>
            </div>
          )}
          <div className="plot-info-row mono" data-testid="plot-info-artworks">
            <span>🧊 Artworks</span>
            <strong>
              {visibleSculptures.length} artwork{visibleSculptures.length === 1 ? '' : 's'}
            </strong>
          </div>
          {Number(activeParcel?.humanContributorCount || 0) > 0 && (
            <div className="plot-info-row mono">
              <span>👥 Artists</span>
              <strong>{Number(activeParcel.humanContributorCount)}</strong>
            </div>
          )}
          {landExpiration.state !== 'permanent' && (
            <>
              <div className="plot-info-row mono" data-testid="plot-info-expiration">
                <span>{landExpiration.state === 'expired' ? '⏱️ Status' : '⏳ Timer'}</span>
                <strong>{landExpiration.badgeText}</strong>
              </div>
              <div className="plot-info-note" data-testid="plot-info-expiration-meaning">
                {landExpiration.detailText}. Place 3D art in person on Mobile AR to remove this
                countdown and make the land permanent (Neon Pink).
              </div>
            </>
          )}
          {activeParcel?.parcelId && (
            <div className="plot-info-row mono">
              <span>🏷️ Parcel</span>
              <strong>{activeParcel.parcelId}</strong>
            </div>
          )}
          <div className="plot-info-note">
            {isDesktop
              ? isFrozen
                ? 'Walk near this property on mobile to unlock View in AR (placements are frozen).'
                : 'Walk near this property on mobile to unlock View in AR and Make Art on This Property.'
              : isNearProperty
              ? isFrozen
                ? 'You are at this property — View in AR is unlocked (placements are frozen).'
                : 'You are at this property — View in AR and Make Art on This Property are unlocked.'
              : isFrozen
              ? 'Walk near this property to unlock View in AR (placements are frozen).'
              : 'Walk near this property to unlock View in AR and Make Art on This Property.'}
          </div>
        </div>
      </InfoTip>
    </span>
  );

  const isCleanFullscreenMobile = Boolean(
    !isDesktop && !detailsExpanded && !error && !loading && activeParcel
  );
  const showLoginEditBanner = Boolean(
    !user && activeParcel && !loading && !error && !loginBannerDismissed
  );

  // Detect when the single-line Land title exceeds the space beside the top-right
  // action buttons so CSS mask-image fades only overflowing titles into the button area.
  const syncTitleOverflow = useCallback(() => {
    const el = headerTitleRef.current;
    if (!el) return;
    const isOverflowing = el.scrollWidth > el.clientWidth + 1;
    setTitleOverflowing((prev) => (prev === isOverflowing ? prev : isOverflowing));
  }, []);

  const hasHeaderUser = Boolean(user);
  useEffect(() => {
    let active = true;
    const run = () => {
      if (active) syncTitleOverflow();
    };
    run();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(run)
        : 0;
    const titleEl = headerTitleRef.current;
    const rowEl = titleEl?.closest?.('.plot-visit-header-top') || null;
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(run);
      if (titleEl) ro.observe(titleEl);
      if (rowEl && rowEl !== titleEl) ro.observe(rowEl);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', run);
    }
    const fontsReady =
      typeof document !== 'undefined' && document.fonts && typeof document.fonts.ready?.then === 'function'
        ? document.fonts.ready
        : null;
    if (fontsReady) {
      fontsReady.then(run).catch(() => {});
    }
    return () => {
      active = false;
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      ro?.disconnect?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', run);
      }
    };
  }, [
    syncTitleOverflow,
    landDisplayName,
    loading,
    isDesktop,
    activeParcel?.parcelId,
    hasHeaderUser,
    isPreviewMode
  ]);

  // Measure the live rendered bottom edge of the floating top Land header + any visible banner
  // and the floating bottom selector drawer so the map toolbar buttons always sit cleanly below
  // the header card (even when the title/badges wrap onto 2-4 rows) and the 3D Land camera +
  // bottom nearby arrows fit inside the exact unobstructed vertical band.
  useEffect(() => {
    const shell = desktopShellRef.current;
    if (!shell || !isCleanFullscreenMobile) {
      setCleanChromeInsets((prev) =>
        prev.topPx === null && prev.bottomPx === null ? prev : { topPx: null, bottomPx: null }
      );
      if (shell) {
        shell.style.removeProperty('--plot-visit-controls-top');
        shell.style.removeProperty('--plot-visit-bottom-bar-height');
      }
      return undefined;
    }

    const measure = () => {
      if (typeof shell.getBoundingClientRect !== 'function') return;
      const sr = shell.getBoundingClientRect();
      let maxTopBottom = 0;
      shell
        .querySelectorAll(
          '.plot-visit-header, .plot-approval-confirmed-banner, .plot-login-edit-banner, .status-banner'
        )
        .forEach((node) => {
          const r = node.getBoundingClientRect();
          if (r.height > 0) {
            maxTopBottom = Math.max(maxTopBottom, r.bottom - sr.top);
          }
        });
      let bottomBarH = 0;
      const drawer = shell.querySelector('.plot-visit-drawer-wrap');
      if (drawer) {
        const dr = drawer.getBoundingClientRect();
        if (dr.height > 0 && sr.height > 0) {
          bottomBarH = Math.max(0, Math.ceil(sr.bottom - dr.top));
        }
      }
      const nextTop = maxTopBottom > 0 ? Math.max(56, Math.ceil(maxTopBottom + 8)) : null;
      const nextBottom = bottomBarH > 0 ? bottomBarH : null;
      if (nextTop !== null) {
        shell.style.setProperty('--plot-visit-controls-top', `${nextTop}px`);
      } else {
        shell.style.removeProperty('--plot-visit-controls-top');
      }
      if (nextBottom !== null) {
        shell.style.setProperty('--plot-visit-bottom-bar-height', `${nextBottom}px`);
      } else {
        shell.style.removeProperty('--plot-visit-bottom-bar-height');
      }
      setCleanChromeInsets((prev) =>
        prev.topPx === nextTop && prev.bottomPx === nextBottom
          ? prev
          : { topPx: nextTop, bottomPx: nextBottom }
      );
    };

    measure();
    const rafId =
      typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0;
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(measure);
      ro.observe(shell);
      shell
        .querySelectorAll(
          '.plot-visit-header, .plot-approval-confirmed-banner, .plot-login-edit-banner, .status-banner, .plot-visit-drawer-wrap'
        )
        .forEach((node) => ro.observe(node));
    }
    window.addEventListener?.('resize', measure);
    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      ro?.disconnect?.();
      window.removeEventListener?.('resize', measure);
    };
  }, [
    isCleanFullscreenMobile,
    showLoginEditBanner,
    approvalBanner?.message,
    statusBanner.text,
    landDisplayName,
    activeParcel?.parcelId
  ]);

  const isDesktopSplitActive = Boolean(isDesktop && detailsExpanded && !isMapFull);
  const desktopStageStyle = isDesktopSplitActive
    ? desktopStagePct <= 0
      ? {
          flex: '0 0 0px',
          height: '0px',
          minHeight: '0px',
          maxHeight: '0px',
          borderBottomWidth: 0,
          overflow: 'hidden'
        }
      : {
          flex: `${desktopStagePct} 1 0%`,
          height: 'auto',
          minHeight: '0px',
          maxHeight: 'none'
        }
    : undefined;
  const desktopDrawerStyle = isDesktopSplitActive
    ? desktopStagePct <= 0
      ? { flex: '1 1 0%', minHeight: '0px' }
      : { flex: `${100 - desktopStagePct} 1 0%`, minHeight: '0px' }
    : undefined;

  return (
    <div
      ref={desktopShellRef}
      className={`mobile-parcel-visit-overlay plot-visit-shell ${
        isDesktop ? 'is-desktop' : 'is-mobile'
      } ${isCleanFullscreenMobile ? 'is-clean-fullscreen' : ''} ${
        showLoginEditBanner ? 'has-login-banner' : ''
      } ${approvalBanner?.message ? 'has-approval-banner' : ''} ${
        desktopSplitDragging ? 'is-resizing-split' : ''
      }`.trim()}
      role="dialog"
      aria-modal={!isDesktop}
      aria-label={`Inspect ${landDisplayName}`}
      data-testid={isDesktop ? 'desktop-plot-visit-view' : 'mobile-parcel-visit-view'}
      data-plot-parcel-id={activeParcel?.parcelId || ''}
      data-selected-target={selectedTarget}
      data-fullscreen-map={isCleanFullscreenMobile || isMapFull ? 'true' : 'false'}
    >
      {/* Top Bar: Single-line Land Name (fades into top-right actions if long), flush top-right buttons, and full-width metadata tags row */}
      <header className="mobile-parcel-header plot-visit-header" data-testid="plot-visit-header">
        <div className="plot-visit-header-top" data-testid="plot-visit-header-top">
          {isDesktop && <DesktopWindowControls compact viewLabel={landDisplayName} />}
          <div className="plot-visit-header-main">
            <h1
              ref={headerTitleRef}
              className={`mobile-parcel-title ${titleOverflowing ? 'is-title-faded' : ''}`.trim()}
              data-testid="plot-visit-title"
              data-title-overflow={titleOverflowing ? 'true' : 'false'}
              title={loading ? undefined : landDisplayName}
            >
              {loading ? 'Loading Land…' : landDisplayName}
            </h1>
          </div>

          <div className="plot-visit-header-actions" data-testid="plot-visit-header-actions">
            <GlobalNotificationBell compact testId="plot-visit-notif-bell-btn" />
            {activeParcel && !isPreviewMode && (
              <button
                type="button"
                className={`btn btn-sm plot-share-hub-btn ${
                  highlightLandShareButtons ? 'is-share-highlighted' : ''
                }`.trim()}
                data-share-highlighted={highlightLandShareButtons ? 'true' : undefined}
                aria-label={`Share ${landDisplayName}`}
                title={
                  highlightLandShareButtons
                    ? `Model is live! Share ${landDisplayName}`
                    : `Share ${landDisplayName} (link, X, Instagram, QR & more)`
                }
                onClick={() => {
                  const ogUrl = buildLandOgShareUrl({
                    parcelId: activeParcel.parcelId,
                    customName: activeParcel.customName || '',
                    landName: landDisplayName,
                    version: liveOgShareVersion
                  });
                  const isFreshOg = Boolean(
                    activeParcel.ogPreviewImageUrl &&
                      activeParcel.ogPreviewSig &&
                      activeParcel.ogPreviewSig === liveOgContentSig
                  );
                  const opened = openShareHub({
                    kind: 'land',
                    parcelId: activeParcel.parcelId,
                    parcel: activeParcel,
                    sculptures: activeSculptures,
                    title: landDisplayName,
                    landName: landDisplayName,
                    subtitle: activeParcel.parcelId,
                    shareUrl: ogUrl,
                    previewImageUrl:
                      activeParcel.ogImageMode === 'custom'
                        ? activeParcel.ogCustomImageUrl || ''
                        : isFreshOg
                          ? activeParcel.ogPreviewImageUrl
                          : '',
                    isOwnLand: isLandOwner,
                    version: liveOgShareVersion,
                    onOpenQrModal: () => setQrPopupParcel(activeParcel)
                  });
                  if (!opened) handleCopyShareLink();
                }}
                data-testid="plot-share-btn"
              >
                <ShareIcon size={16} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm is-red-close-btn"
              data-testid="plot-close-btn"
              aria-label={isDesktop ? 'Close land view' : 'Close parcel visit view'}
              title="Close"
              onClick={onClose}
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>

        {activeParcel && (
          <div className="plot-visit-title-tags" data-testid="plot-visit-title-tags">
            <span
              className={`badge ${isFrozen ? 'badge-error' : 'teal'}`}
              data-testid="plot-status-badge"
              style={{ fontSize: 10, flexShrink: 0 }}
            >
              {isFrozen ? '❄️ Frozen' : '✅ Open'}
            </span>
            {!isFrozen && requiresApproval && (
              <span
                className="badge gold"
                data-testid="plot-approval-required-badge"
                style={{ fontSize: 10, flexShrink: 0 }}
                title="The land holder enabled Require Approval — guest submissions wait for owner approval"
              >
                🛡️ Approval Required
              </span>
            )}
            {activeParcel.landDeed?.tokenId ? (
              <span
                className="badge teal mono"
                data-testid="plot-land-deed-badge"
                style={{ fontSize: 10, flexShrink: 0 }}
                title={`Permanent ERC-721 Land Deed NFT #${activeParcel.landDeed.tokenId}`}
              >
                🏷️ Deed #{activeParcel.landDeed.tokenId}
              </span>
            ) : null}
            {activeParcel.activeLandListing ? (
              <button
                type="button"
                className="badge gold mono"
                data-testid="plot-land-forsale-badge"
                style={{ fontSize: 10, flexShrink: 0, cursor: 'pointer', border: 'none' }}
                title={`Land Deed listed for ${activeParcel.activeLandListing.priceEth} ETH — tap to inspect`}
                onClick={() => {
                  setSelectedTarget('land');
                  setSelectedSculptureId('');
                  setDetailsExpanded(true);
                }}
              >
                💎 {activeParcel.activeLandListing.priceEth} ETH
              </button>
            ) : null}
            <span
              className="plot-views-counter mono"
              data-testid="plot-views-counter"
              aria-label={`${inPersonViewsCount} in-person views, ${pageViewsCount} page views`}
              title={`${inPersonViewsCount} in-person views · ${pageViewsCount} page views`}
            >
              <span className="plot-views-item is-irl" data-testid="plot-in-person-views">
                <XeroIcon emoji="🚶" size={11} />
                <strong>{formatCompactViewCount(inPersonViewsCount)}</strong>
                <span>IRL</span>
              </span>
              <span className="plot-views-dot" aria-hidden="true">·</span>
              <span className="plot-views-item is-page" data-testid="plot-page-views">
                <XeroIcon emoji="👁️" size={11} />
                <strong>{formatCompactViewCount(pageViewsCount)}</strong>
                <span>views</span>
              </span>
            </span>
          </div>
        )}
      </header>

      {approvalBanner?.message && (
        <div
          className="plot-approval-confirmed-banner"
          data-testid="plot-approval-confirmed-banner"
          role="status"
          aria-live="polite"
        >
          <div className="plot-approval-confirmed-main">
            <span className="plot-approval-confirmed-icon" aria-hidden="true">
              <XeroIcon emoji="✅" size={16} />
            </span>
            <div className="plot-approval-confirmed-copy">
              <strong className="plot-approval-confirmed-title">Model Approved &amp; Live</strong>
              <span className="plot-approval-confirmed-text">{approvalBanner.message}</span>
            </div>
          </div>
          <div className="plot-approval-confirmed-actions">
            {approvalBanner.sculptureId &&
              (() => {
                const matchedApproved = (activeSculptures || []).find(
                  (sc) => sc?.id === approvalBanner.sculptureId
                );
                const hasMorePending = Number(approvalBanner.remainingPendingCount || 0) > 0;
                const alreadyFocusedOnItem =
                  selectedTarget === 'artwork' &&
                  String(selectedSculptureId || '') === String(approvalBanner.sculptureId);
                const canJumpToOtherLand = Boolean(
                  !matchedApproved &&
                    approvalBanner.parcelId &&
                    typeof onJumpToApprovedItem === 'function'
                );
                const showJumpBtn = Boolean(
                  hasMorePending &&
                    ((matchedApproved && !alreadyFocusedOnItem) || canJumpToOtherLand)
                );
                const showInspectBtn = Boolean(
                  matchedApproved && typeof onSelectSculpture === 'function'
                );
                if (!showJumpBtn && !showInspectBtn) return null;
                return (
                  <>
                    {showJumpBtn && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary plot-approval-jump-item-btn"
                        data-testid="plot-approval-jump-item-btn"
                        onClick={() => {
                          if (matchedApproved) {
                            focusApprovedSculptureInView(matchedApproved, activeParcel);
                          } else if (canJumpToOtherLand) {
                            onJumpToApprovedItem({
                              parcelId: approvalBanner.parcelId,
                              sculptureId: approvalBanner.sculptureId,
                              landTitle: approvalBanner.landTitle || ''
                            });
                          }
                        }}
                      >
                        <XeroIcon emoji="🎯" size={14} alt="" /> Jump to item
                      </button>
                    )}
                    {showInspectBtn && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="plot-approval-inspect-model-btn"
                        onClick={() => onSelectSculpture(matchedApproved)}
                      >
                        <XeroIcon emoji="👀" size={14} /> Inspect Model
                      </button>
                    )}
                  </>
                );
              })()}
            <button
              type="button"
              className="plot-login-edit-dismiss-btn is-red-close-btn"
              data-testid="plot-approval-confirmed-dismiss-btn"
              aria-label="Dismiss approval notice"
              onClick={() => showApprovalBanner(null)}
            >
              <XeroIcon emoji="❌" size={12} />
            </button>
          </div>
        </div>
      )}

      {showLoginEditBanner && (
        <div
          className="plot-login-edit-banner"
          data-testid="plot-login-edit-banner"
          role="status"
          aria-live="polite"
        >
          <span className="plot-login-edit-banner-text">
            <XeroIcon emoji="🔐" size={14} />
            <span>Sign in to edit this land or add 3D art.</span>
          </span>
          <div className="plot-login-edit-banner-actions">
            {onRequestLogin && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                data-testid="plot-login-edit-btn"
                onClick={() => onRequestLogin()}
              >
                Sign In
              </button>
            )}
            <button
              type="button"
              className="plot-login-edit-dismiss-btn is-red-close-btn"
              data-testid="plot-login-edit-dismiss-btn"
              aria-label="Dismiss login notice"
              onClick={() => setLoginBannerDismissed(true)}
            >
              <XeroIcon emoji="❌" size={12} />
            </button>
          </div>
        </div>
      )}

      {statusBanner.text && (
        <div
          className={`status-banner ${statusBanner.isError ? 'status-banner-error' : ''}`}
          role={statusBanner.isError ? 'alert' : 'status'}
          style={{ margin: '0 14px 8px' }}
        >
          {statusBanner.text}
        </div>
      )}

      {error ? (
        <div className="mobile-parcel-body">
          <div className="card" style={{ padding: 16, textAlign: 'center' }}>
            <p style={{ margin: '0 0 10px', fontSize: 14 }}>{error}</p>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              {isDesktop ? 'Return to World Map' : 'Open SPRAY.LAND Studio'}
            </button>
          </div>
        </div>
      ) : loading || !activeParcel ? (
        <div
          className="mobile-parcel-body plot-loading-stage"
          style={{ alignItems: 'center', justifyContent: 'center', gap: 12 }}
          data-testid="plot-loading-center"
        >
          <LandViewLoadingStage
            variant="hero"
            context="land-view"
            title="Loading land view"
            spraySize={56}
            testId="plot-loading-card"
            loaderTestId="land-models-spray-loader"
            ariaLabel="Loading land view"
          />
        </div>
      ) : (
        <>
          {/* Centerpiece Isometric Stage with Floating Land Label + Side Artwork Labels & Pointers */}
          <div
            ref={stageWrapRef}
            className={`mobile-parcel-map-frame plot-visit-stage ${
              isMapFull ? 'is-fullscreen' : ''
            } ${!detailsExpanded ? 'is-expanded-view' : ''} ${
              !isDesktop && detailsExpanded && detailsScrolled ? 'is-details-scrolled' : ''
            } ${isDesktopSplitActive && desktopStagePct <= 0 ? 'is-desktop-collapsed' : ''}`.trim()}
            style={desktopStageStyle}
            data-map-mode={mapDimensionMode}
            data-stage-shrunk={!isDesktop && detailsExpanded && detailsScrolled ? 'true' : 'false'}
            data-desktop-stage-pct={isDesktopSplitActive ? String(desktopStagePct) : undefined}
          >
            {mapDimensionMode === '3d' ? (
              <MobileIsometricMap
                parcels={stageParcels}
                sculptures={mapDisplaySculptures}
                userLocation={userLocation}
                selectedParcelId={activeParcel.parcelId}
                selectedSculptureId={selectedTarget === 'artwork' ? selectedSculptureId : ''}
                highlightedSculptureId={highlightedSculptureId}
                hideLabelShareButtons={isPreviewMode}
                highlightLandShareButtons={highlightLandShareButtons}
                focusParcelTick={focusParcelTick}
                focusSculptureTick={focusSculptureTick}
                isFullExpanded={isMapFull}
                isDesktop={isDesktop}
                showcaseMode
                topSafeInsetPx={
                  isCleanFullscreenMobile && cleanChromeInsets.topPx !== null
                    ? cleanChromeInsets.topPx + 42
                    : null
                }
                bottomSafeInsetPx={
                  isCleanFullscreenMobile && cleanChromeInsets.bottomPx !== null
                    ? cleanChromeInsets.bottomPx
                    : null
                }
                landSelected={selectedTarget === 'land'}
                initialView={isMapFull ? sharedViewportRef.current : null}
                onViewportChange={(vp) => {
                  sharedViewportRef.current = vp;
                }}
                onToggle2D={() => setMapDimensionMode('2d')}
                onToggleFullMap={() => setIsMapFull((v) => !v)}
                onSelectLand={handleSelectLandTarget}
                onCopyLandShareLink={handleCopyShareLink}
                onOpenAddLandItem={onOpenAddLandItem}
                canAddToPrimaryLand={Boolean(onOpenAddLandItem)}
                isPrimaryLandOwner={isLandOwner}
                onRenamePrimaryLand={isLandOwner ? handleOwnerRenameShortcut : null}
                canChatOnPrimaryLand={canOpenPlotChat}
                onOpenLandChat={
                  canOpenPlotChat ? () => onOpenLandChat(plotChatLand, plotChatTarget) : null
                }
                onSelectParcel={handleSelectNeighborOnMap}
                onSelectSculpture={handleSelectArtworkTarget}
                onShowSculptureDetails={handleOpenArtworkDetails}
                onOpenSculptureView={onSelectSculpture}
                onApprovePendingPreview={
                  isLandOwner && user?.id
                    ? (sc) => {
                        const reqItem = resolvePendingRequestForPreview(sc);
                        if (reqItem) handleApprovePendingTx(reqItem);
                      }
                    : null
                }
                onRejectPendingPreview={
                  isLandOwner && user?.id
                    ? (sc) => {
                        const reqItem = resolvePendingRequestForPreview(sc);
                        if (reqItem) handleRejectPendingTx(reqItem);
                      }
                    : null
                }
                pendingActionBusyId={approvalBusyId}
                pendingActionBusyType={approvalBusyAction}
                pendingActionSlowId={approvalSlowId}
                canOwnerManageSculpture={canOwnerManageLabelArtwork}
                onEditSculpture={handleEditLabelArtwork}
                onDeleteSculpture={(sc) => {
                  setLabelDeleteError('');
                  setLabelDeleteTarget(sc);
                }}
                onCopySculptureLink={handleCopyLabelArtworkLink}
                copiedSculptureId={copiedLabelArtworkId}
                showLabels={showMapLabels}
                onToggleLabels={setShowMapLabels}
              />
            ) : (
              <>
                <div ref={mapHostRef} className="mobile-parcel-map-canvas" />
                {showMapLabels && map2dOverlay.width > 0 && map2dOverlay.height > 0 && (
                  <svg
                    className="mobile-iso-wire-canvas"
                    viewBox={`0 0 ${map2dOverlay.width} ${map2dOverlay.height}`}
                    width="100%"
                    height="100%"
                    aria-hidden="true"
                  >
                    {map2dOverlay.landTag && (
                      <g>
                        <line
                          data-testid="plot-land-leader-line"
                          data-target="top-center"
                          x1={map2dOverlay.landTag.fromX}
                          y1={map2dOverlay.landTag.fromY}
                          x2={map2dOverlay.landTag.toX}
                          y2={map2dOverlay.landTag.toY}
                          stroke={resolveLandColorTheme({ ...activeParcel, frozen: isFrozen }).outerColor}
                          strokeWidth="1.5"
                        />
                        <circle
                          cx={map2dOverlay.landTag.toX}
                          cy={map2dOverlay.landTag.toY}
                          r="2.8"
                          fill="#ffffff"
                        />
                      </g>
                    )}
                    {map2dOverlay.callouts.map((c, idx) => {
                      const isJustApproved = Boolean(
                        !c.isPendingPreview &&
                          highlightedSculptureId &&
                          c.sculptureId === highlightedSculptureId
                      );
                      const lineColor = c.isPendingPreview
                        ? '#ffd166'
                        : isJustApproved
                          ? '#34f5a8'
                          : c.isSelected
                            ? '#ffd166'
                            : '#00f5d4';
                      const gradId = `plot2dLeaderFade-${idx}`;
                      const hasBoxEntry =
                        c.boxEntry &&
                        !c.boxEntry.fromInside &&
                        Number.isFinite(c.boxEntry.x) &&
                        Number.isFinite(c.boxEntry.y);
                      const outsidePts = hasBoxEntry
                        ? Array.isArray(c.boxEntry.outsidePoints) && c.boxEntry.outsidePoints.length >= 2
                          ? formatLeaderPolylinePoints(c.boxEntry.outsidePoints)
                          : c.boxEntry.segment === 'stub'
                            ? `${c.fromX},${c.fromY} ${c.boxEntry.x},${c.boxEntry.y}`
                            : `${c.fromX},${c.fromY} ${c.elbowX},${c.elbowY} ${c.boxEntry.x},${c.boxEntry.y}`
                        : null;
                      const insidePts = hasBoxEntry
                        ? Array.isArray(c.boxEntry.insidePoints) && c.boxEntry.insidePoints.length >= 2
                          ? formatLeaderPolylinePoints(c.boxEntry.insidePoints)
                          : c.boxEntry.segment === 'stub'
                            ? `${c.boxEntry.x},${c.boxEntry.y} ${c.elbowX},${c.elbowY} ${c.targetX},${c.targetY}`
                            : `${c.boxEntry.x},${c.boxEntry.y} ${c.targetX},${c.targetY}`
                        : null;
                      const fullRoutedPts =
                        Array.isArray(c.leaderPoints) && c.leaderPoints.length >= 2
                          ? formatLeaderPolylinePoints(c.leaderPoints)
                          : `${c.fromX},${c.fromY} ${c.elbowX},${c.elbowY} ${c.targetX},${c.targetY}`;
                      return (
                        <g
                          key={c.sculptureId}
                          data-testid="plot-artwork-leader-line"
                          data-sculpture-id={c.sculptureId}
                          data-just-approved={isJustApproved ? 'true' : undefined}
                        >
                          {hasBoxEntry ? (
                            <>
                              <defs>
                                <linearGradient
                                  id={gradId}
                                  gradientUnits="userSpaceOnUse"
                                  x1={c.boxEntry.x}
                                  y1={c.boxEntry.y}
                                  x2={c.targetX}
                                  y2={c.targetY}
                                >
                                  <stop
                                    offset="0%"
                                    stopColor={lineColor}
                                    stopOpacity={c.isSelected || c.isPendingPreview ? '0.68' : '0.56'}
                                  />
                                  <stop
                                    offset="55%"
                                    stopColor={lineColor}
                                    stopOpacity={c.isSelected || c.isPendingPreview ? '0.38' : '0.28'}
                                  />
                                  <stop
                                    offset="100%"
                                    stopColor={lineColor}
                                    stopOpacity={c.isSelected || c.isPendingPreview ? '0.28' : '0.2'}
                                  />
                                </linearGradient>
                              </defs>
                              <polyline
                                points={outsidePts}
                                fill="none"
                                stroke="rgba(4, 10, 20, 0.68)"
                                strokeWidth={c.isSelected ? '3.0' : '2.3'}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                              />
                              <polyline
                                points={outsidePts}
                                fill="none"
                                stroke={lineColor}
                                strokeOpacity="0.94"
                                strokeWidth={c.isPendingPreview || c.isSelected ? '1.7' : '1.2'}
                                strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                              />
                              <polyline
                                points={insidePts}
                                fill="none"
                                stroke={`url(#${gradId})`}
                                strokeWidth={c.isPendingPreview || c.isSelected ? '1.45' : '1.05'}
                                strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                              />
                            </>
                          ) : (
                            <polyline
                              points={fullRoutedPts}
                              fill="none"
                              stroke={lineColor}
                              strokeOpacity={c.fadeInsideBox ? '0.45' : '0.92'}
                              strokeWidth={c.isPendingPreview || c.isSelected ? '1.6' : '1.15'}
                              strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                          )}
                          <circle
                            cx={c.targetX}
                            cy={c.targetY}
                            r={c.isPendingPreview || c.isSelected ? '3.0' : '2.2'}
                            fill={c.isPendingPreview || c.isSelected ? '#ffd166' : '#eafffc'}
                            fillOpacity="0.82"
                          />
                        </g>
                      );
                    })}
                  </svg>
                )}
                {showMapLabels && (
                <div
                  className="plot-iso-callout-layer"
                  data-testid="plot-iso-callout-layer"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  {map2dOverlay.landTag && (() => {
                    const isEmptyLand = visibleSculptures.length === 0;
                    const activeTheme = resolveLandColorTheme({ ...activeParcel, frozen: isFrozen });
                    const isSoloPlus2d = Boolean(onOpenAddLandItem);
                    return (
                      <div
                        className={`plot-iso-land-label-stack ${isSoloPlus2d ? 'is-solo-plus-pin' : ''}`.trim()}
                        data-solo-plus-pin={isSoloPlus2d ? 'true' : 'false'}
                        style={{
                          left: `${map2dOverlay.landTag.centerX}px`,
                          top: `${map2dOverlay.landTag.y}px`,
                          transform: 'translateX(-50%)'
                        }}
                      >
                        <div className="map3d-land-label-pill-anchor">
                          <div
                            className={`plot-iso-land-label-pill is-focused ${
                              selectedTarget === 'land' ? 'is-selected' : ''
                            } ${
                              activeTheme.needsHumanArt ? 'is-needs-human-art' : 'is-permanent-land'
                            } ${isEmptyLand ? 'is-empty-land' : ''} ${
                              isPreviewMode ? 'is-preview-mode' : ''
                            } ${highlightLandShareButtons ? 'has-share-highlight' : ''}`.trim()}
                            data-focused="true"
                            data-empty-land={isEmptyLand ? 'true' : 'false'}
                            data-land-lifecycle={activeTheme.status}
                            data-preview-mode={isPreviewMode ? 'true' : undefined}
                            data-share-highlighted={highlightLandShareButtons ? 'true' : undefined}
                          >
                            <button
                              type="button"
                              className={`plot-iso-land-label-btn ${
                                selectedTarget === 'land' ? 'is-selected' : ''
                              }`}
                              data-testid="plot-land-label"
                              onClick={handleSelectLandTarget}
                              title={`Center ${landDisplayName}`}
                            >
                              <span className="plot-iso-land-dot" aria-hidden="true" />
                              <span className="plot-iso-land-label-text">
                                <span className="plot-iso-land-name">{landDisplayName}</span>
                              </span>
                            </button>
                            {canOpenPlotChat && (
                              <button
                                type="button"
                                className="plot-iso-land-chat-btn"
                                data-testid="plot-land-label-chat-btn"
                                aria-label={
                                  isDesktop
                                    ? `Enter Land Chat for ${landDisplayName}`
                                    : `Enter Chat for ${landDisplayName}`
                                }
                                title={
                                  isDesktop
                                    ? `Enter Land Chat for ${landDisplayName}`
                                    : `Enter Chat for ${landDisplayName}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenLandChat(plotChatLand, plotChatTarget);
                                }}
                              >
                                <XeroIcon emoji="💬" size={19} />
                              </button>
                            )}
                            {canShowDirections && (
                              <a
                                href={directionsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="plot-iso-land-nav-btn"
                                data-testid="plot-land-label-nav-btn"
                                aria-label={`Navigate to ${landDisplayName}`}
                                title={`Navigate to ${landDisplayName}`}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <XeroIcon emoji="🧭" size={18} />
                              </a>
                            )}
                            {isLandOwner && (
                              <button
                                type="button"
                                className="plot-iso-land-edit-btn"
                                data-testid="plot-land-label-owner-rename-btn"
                                aria-label={`Rename or edit ${landDisplayName}`}
                                title={`Rename or edit ${landDisplayName}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOwnerRenameShortcut();
                                }}
                              >
                                ✎
                              </button>
                            )}
                            <button
                              type="button"
                              className="plot-iso-land-qr-btn"
                              data-testid="plot-land-label-qr-btn"
                              aria-label={`Scan QR code for mobile directions to ${landDisplayName}`}
                              title={`Scan QR code on mobile camera for directions to ${landDisplayName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setQrPopupParcel(activeParcel);
                              }}
                            >
                              <BarcodeIcon size={19} />
                            </button>
                            {!isPreviewMode && (
                              <button
                                type="button"
                                className={`plot-iso-land-share-btn ${
                                  highlightLandShareButtons ? 'is-share-highlighted' : ''
                                }`.trim()}
                                data-testid="plot-land-label-share-btn"
                                data-share-highlighted={highlightLandShareButtons ? 'true' : undefined}
                                aria-label={`Share ${landDisplayName}`}
                                title={
                                  highlightLandShareButtons
                                    ? `Model is live! Share ${landDisplayName}`
                                    : `Share ${landDisplayName} (link, X, Instagram, QR & more)`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const ogUrl = buildLandOgShareUrl({
                                    parcelId: activeParcel.parcelId,
                                    customName: activeParcel.customName || '',
                                    landName: landDisplayName,
                                    version: liveOgShareVersion
                                  });
                                  const isFreshOg = Boolean(
                                    activeParcel.ogPreviewImageUrl &&
                                      activeParcel.ogPreviewSig &&
                                      activeParcel.ogPreviewSig === liveOgContentSig
                                  );
                                  const opened = openShareHub({
                                    kind: 'land',
                                    parcelId: activeParcel.parcelId,
                                    parcel: activeParcel,
                                    sculptures: activeSculptures,
                                    title: landDisplayName,
                                    landName: landDisplayName,
                                    subtitle: activeParcel.parcelId,
                                    shareUrl: ogUrl,
                                    previewImageUrl:
                                      activeParcel.ogImageMode === 'custom'
                                        ? activeParcel.ogCustomImageUrl || ''
                                        : isFreshOg
                                          ? activeParcel.ogPreviewImageUrl
                                          : '',
                                    isOwnLand: isLandOwner,
                                    version: liveOgShareVersion,
                                    onOpenQrModal: () => setQrPopupParcel(activeParcel)
                                  });
                                  if (!opened) handleCopyShareLink();
                                }}
                              >
                                <ShareIcon size={17} />
                              </button>
                            )}
                          </div>
                          {onOpenAddLandItem && (
                            <button
                              type="button"
                              className={`map3d-owned-plus-btn map3d-land-label-corner-plus ${
                                isFrozen ? 'is-frozen' : ''
                              } ${isLandOwner ? '' : 'is-public'}`.trim()}
                              data-testid="plot-land-label-owner-add-btn"
                              aria-label={`Add 3D model to ${landDisplayName}`}
                              title={`Add 3D model to ${landDisplayName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAddLandItem(activeParcel.parcelId);
                              }}
                            >
                              {isFrozen ? '+❄️' : '+'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  {map2dOverlay.callouts.map((c) => {
                    const isJustApproved = Boolean(
                      !c.isPendingPreview &&
                        highlightedSculptureId &&
                        c.sculptureId === highlightedSculptureId
                    );
                    const sizeClass =
                      c.sizeTier === 'preview-lg'
                        ? 'is-callout-lg is-callout-preview-lg'
                        : c.sizeTier === 'large'
                          ? 'is-callout-lg'
                          : 'is-callout-sm';
                    const isCopied = copiedLabelArtworkId === c.sculptureId;
                    const pendingReqId = c.isPendingPreview
                      ? String(
                          c.pendingRequestId ||
                            c.sculpture?.pendingRequestId ||
                            c.sculpture?.pendingRequest?.id ||
                            ''
                        ).trim()
                      : '';
                    const isPendingBusy = Boolean(
                      pendingReqId && approvalBusyId === pendingReqId
                    );
                    const isPendingRejecting = isPendingBusy && approvalBusyAction === 'reject';
                    const isPendingApproving = isPendingBusy && approvalBusyAction === 'approve';
                    const isPendingSlow = Boolean(
                      isPendingRejecting && approvalSlowId === pendingReqId
                    );
                    return (
                    <div
                      key={c.sculptureId}
                      className={`plot-iso-artwork-callout is-${c.side} ${sizeClass} ${
                        c.isSelected ? 'is-selected' : ''
                      } ${c.isPendingPreview ? 'is-pending-preview' : ''} ${
                        isJustApproved ? 'is-just-approved' : ''
                      } ${isPendingRejecting ? 'is-pending-rejecting' : ''} ${
                        isPendingApproving ? 'is-pending-approving' : ''
                      } ${isPendingSlow ? 'is-pending-slow' : ''}`.trim()}
                      data-callout-side={c.side}
                      data-callout-size={c.sizeTier || 'compact'}
                      data-pending-preview={c.isPendingPreview ? 'true' : undefined}
                      data-just-approved={isJustApproved ? 'true' : undefined}
                      data-request-id={pendingReqId || undefined}
                      data-pending-busy={
                        isPendingRejecting ? 'reject' : isPendingApproving ? 'approve' : undefined
                      }
                      data-pending-slow={isPendingSlow ? '1' : undefined}
                      style={{
                        left: `${c.x}px`,
                        top: `${c.y}px`,
                        width: `${c.width}px`
                      }}
                    >
                      <button
                        type="button"
                        className="plot-iso-callout-main"
                        data-testid={c.isPendingPreview ? 'plot-preview-label' : 'plot-artwork-label'}
                        data-sculpture-id={c.sculptureId}
                        data-callout-side={c.side}
                        data-just-approved={isJustApproved ? 'true' : undefined}
                        onClick={() => {
                          if (c.isPendingPreview && typeof onSelectSculpture === 'function') {
                            onSelectSculpture(c.sculpture);
                            return;
                          }
                          handleSelectArtworkTarget(c.sculpture);
                        }}
                        title={
                          c.isPendingPreview
                            ? `Preview (Pending Approval) — "${c.title}". Click to inspect & approve.`
                            : `Inspect "${c.title}"`
                        }
                      >
                        <span className="plot-iso-callout-title-row">
                          {c.isPendingPreview && (
                            <span className="map-preview-pill" data-testid="map-preview-badge">
                              Preview
                            </span>
                          )}
                          {isJustApproved && (
                            <span className="plot-callout-live-badge" data-testid="plot-callout-live-badge">
                              ✓ Live
                            </span>
                          )}
                          <ScrollingCalloutTitle
                            text={c.title}
                            estimatedOverflowPx={c.titleOverflowPx}
                            className="plot-iso-callout-title"
                          />
                        </span>
                      </button>
                      {c.isPendingPreview ? (
                        <PreviewCalloutActions
                          sculpture={c.sculpture}
                          title={c.title}
                          requestId={pendingReqId}
                          sizeTier={c.sizeTier || 'compact'}
                          onOpenPreview={(scObj) =>
                            (onSelectSculpture || handleSelectArtworkTarget)(scObj)
                          }
                          onApprove={
                            isLandOwner && user?.id
                              ? (scObj) => {
                                  const reqItem = resolvePendingRequestForPreview(scObj);
                                  if (reqItem) handleApprovePendingTx(reqItem);
                                }
                              : null
                          }
                          onReject={
                            isLandOwner && user?.id
                              ? (scObj) => {
                                  const reqItem = resolvePendingRequestForPreview(scObj);
                                  if (reqItem) handleRejectPendingTx(reqItem);
                                }
                              : null
                          }
                          busyRequestId={approvalBusyId}
                          busyAction={approvalBusyAction}
                          slowRequestId={approvalSlowId}
                        />
                      ) : (
                        <>
                          {canOwnerManageLabelArtwork(c.sculpture) && (
                            <span
                              className="plot-iso-owner-actions"
                              data-testid="plot-artwork-owner-actions"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="plot-iso-owner-action-btn"
                                data-testid="plot-artwork-label-edit-btn"
                                data-sculpture-id={c.sculptureId}
                                aria-label={`Edit ${c.title}`}
                                title={`Edit "${c.title}"`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleEditLabelArtwork(c.sculpture);
                                }}
                              >
                                ✏️
                              </button>
                              <button
                                type="button"
                                className="plot-iso-owner-action-btn is-danger"
                                data-testid="plot-artwork-label-delete-btn"
                                data-sculpture-id={c.sculptureId}
                                aria-label={`Delete ${c.title}`}
                                title={`Delete "${c.title}"`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLabelDeleteError('');
                                  setLabelDeleteTarget(c.sculpture);
                                }}
                              >
                                🗑️
                              </button>
                            </span>
                          )}
                          <button
                            type="button"
                            className="plot-iso-callout-details-btn"
                            data-testid="plot-artwork-details-btn"
                            data-sculpture-id={c.sculptureId}
                            aria-label={`Details for ${c.title}`}
                            title={`View details for "${c.title}"`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenArtworkDetails(c.sculpture);
                            }}
                          >
                            <XeroIcon emoji="👀" size={c.sizeTier === 'large' ? 13 : 11} />
                          </button>
                          {!isPreviewMode && (
                            <button
                              type="button"
                              className={`plot-iso-callout-share-btn ${isCopied ? 'is-copied' : ''}`.trim()}
                              data-testid="plot-artwork-label-share-btn"
                              data-sculpture-id={c.sculptureId}
                              data-share-url={c.shareUrl || c.sculptureUrl}
                              aria-label={`Share ${c.title}`}
                              title={`Share "${c.title}"`}
                              onClick={(e) => {
                                e.stopPropagation();
                                const opened = openShareHub({
                                  kind: 'sculpture',
                                  sculptureId: c.sculptureId,
                                  parcelId: activeParcel?.parcelId || '',
                                  title: c.title || '3D Artwork',
                                  landName: landDisplayName,
                                  shareUrl: c.shareUrl || c.sculptureUrl,
                                  isOwnLand: isLandOwner
                                });
                                if (!opened) handleCopyLabelArtworkLink(c.sculpture);
                              }}
                            >
                              <ShareIcon size={c.sizeTier === 'large' ? 14 : 12} />
                            </button>
                          )}
                          <a
                            href={c.sculptureUrl}
                            className="plot-iso-callout-open-btn"
                            data-testid="plot-artwork-view-btn"
                            data-sculpture-id={c.sculptureId}
                            aria-label={`Open 3D art link for ${c.title}`}
                            title={`Open link for "${c.title}" (${c.sculptureUrl})`}
                            onClick={(e) => {
                              const openHandler = onSelectSculpture || handleSelectArtworkTarget;
                              if (
                                openHandler &&
                                !e.metaKey &&
                                !e.ctrlKey &&
                                !e.shiftKey &&
                                !e.altKey &&
                                e.button === 0
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                openHandler(c.sculpture);
                              }
                            }}
                          >
                            ↗
                          </a>
                        </>
                      )}
                    </div>
                    );
                  })}
                </div>
                )}
                {isDesktop && showMapLabels && (
                  <NeighborEdgeArrowsOverlay
                    arrows={map2dOverlay.neighborArrows}
                    viewportWidth={map2dOverlay.width}
                    viewportHeight={map2dOverlay.height}
                    onSelectParcel={handleSelectNeighborOnMap}
                    onSelectSculpture={(sc) => handleSelectArtworkTarget(sc, { fromEdgeTag: true })}
                  />
                )}
                <MapLabelsToggleSwitch
                  checked={showMapLabels}
                  onToggle={setShowMapLabels}
                />
                <div
                  className="map-compact-fab-row"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="btn map-recenter-fab map-mode-toggle-fab"
                    data-testid="mobile-map-3d-toggle-btn"
                    aria-label="Switch to 3D map"
                    title="View this land in 3D mode"
                    onClick={() => setMapDimensionMode('3d')}
                  >
                    <XeroIcon emoji="🧊" size={13} /> 3D
                  </button>
                  <button
                    type="button"
                    className="btn map-recenter-fab"
                    data-testid="mobile-map-fit-btn"
                    aria-label="Recenter 2D map on land"
                    title="Recenter map on this land"
                    onClick={handleRecenter2D}
                  >
                    <XeroIcon emoji="🎯" size={13} /> Fit
                  </button>
                  <button
                    type="button"
                    className="btn map-recenter-fab is-square-icon"
                    data-testid="mobile-map-fullscreen-btn"
                    aria-label={isMapFull ? 'Exit full map' : 'Expand full map'}
                    title={isMapFull ? 'Exit full-screen map' : 'Expand map full-screen'}
                    onClick={() => setIsMapFull((v) => !v)}
                  >
                    {isMapFull ? '⤡' : '⤢'}
                  </button>
                  <span className="land-preview-map-info" data-testid="plot-2d-map-info">
                    <InfoTip title="How to Navigate This Map" mode="popover" align="right">
                      Drag to pan, scroll or pinch to zoom, tap <strong>🧊 3D</strong> to view
                      extruded buildings &amp; 3D models, or tap <strong>🎯 Fit</strong> to
                      re-center. <strong>Neon Pink</strong> lands are permanent;{' '}
                      <strong>Amber</strong> dashed lands need a human to place IRL AR artwork
                      before their timer expires.
                    </InfoTip>
                  </span>
                </div>
                <div className="mobile-parcel-map-pill mono">
                  {hasCenter
                    ? `${centerLat.toFixed(5)}, ${centerLng.toFixed(5)}`
                    : landDisplayName}
                </div>
              </>
            )}

            {showCentralArArrowsBtn && (
              <div
                className="plot-directions-bottom-bar"
                data-testid="plot-directions-bottom-bar"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="btn btn-primary plot-get-directions-btn is-ar-arrows"
                  data-testid="plot-ar-arrows-btn"
                  aria-label={`Follow on-screen AR arrows to ${landDisplayName}`}
                  onClick={() => onViewInAR?.(activeParcel, visibleSculptures)}
                >
                  <XeroIcon emoji="🧭" size={16} />
                  <span>Follow AR Arrows</span>
                </button>
              </div>
            )}
          </div>

          {/* Desktop Draggable Middle Split Slider to resize between 3D Land View & Details */}
          {isDesktop && !isMapFull && (
            <div
              className={`plot-visit-split-handle ${desktopSplitDragging ? 'is-dragging' : ''} ${
                !detailsExpanded ? 'is-collapsed' : desktopStagePct <= 0 ? 'is-stage-collapsed' : ''
              }`.trim()}
              data-testid="plot-desktop-split-handle"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Slide to resize 3D land view and details panel"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={detailsExpanded ? desktopStagePct : 100}
              tabIndex={0}
              title={
                !detailsExpanded
                  ? 'Slide up to expand Details'
                  : desktopStagePct <= 0
                  ? 'Slide down or click to restore 3D land view'
                  : 'Drag up or down to resize views · Double-click to toggle split'
              }
              onPointerDown={handleDesktopSplitPointerDown}
              onDoubleClick={handleDesktopSplitDoubleClick}
              onKeyDown={handleDesktopSplitKeyDown}
            >
              <span className="plot-visit-split-grip" aria-hidden="true" />
              {detailsExpanded && desktopStagePct <= 0 && (
                <span className="plot-visit-split-hint">▾ Slide down for 3D view</span>
              )}
            </div>
          )}

          {/* Interactive Expandable Details & Management Drawer Below the Isometric Stage */}
          {!isMapFull && (
            <div
              className="plot-visit-drawer-wrap"
              data-testid="plot-details-drawer"
              style={desktopDrawerStyle}
            >
              {/* Selector Pill Bar (Land Label + Side-Scrolling Object List + Expand/Collapse) */}
              <div
                className={`plot-visit-selector-bar ${isManyObjectsBar ? 'is-many-objects' : ''}`.trim()}
                data-many-objects={isManyObjectsBar ? 'true' : 'false'}
                data-object-count={String(activeSculptures.length)}
              >
                <div
                  className={`plot-visit-selector-pills-wrap ${
                    isManyObjectsBar ? 'is-many-objects' : ''
                  } ${selectorScrollEdge.left ? 'has-scroll-left' : ''} ${
                    selectorScrollEdge.right ? 'has-scroll-right' : ''
                  }`.trim()}
                  data-testid="plot-selector-scroll-wrap"
                  data-many-objects={isManyObjectsBar ? 'true' : 'false'}
                  data-can-scroll-left={selectorScrollEdge.left ? 'true' : 'false'}
                  data-can-scroll-right={selectorScrollEdge.right ? 'true' : 'false'}
                >
                  <div
                    ref={selectorPillsRef}
                    className="plot-visit-selector-pills"
                    role="tablist"
                    aria-label={isManyObjectsBar ? 'Scrollable objects on this land' : 'Plot items'}
                    onScroll={syncSelectorScrollEdge}
                  >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedTarget === 'land'}
                    className={`plot-selector-pill ${selectedTarget === 'land' ? 'is-active' : ''}`}
                    data-testid="plot-tab-land"
                    onClick={handleSelectLandTarget}
                  >
                    <span>📍 {landDisplayName}</span>
                    {isLandOwner && pendingApprovals.length > 0 && (
                      <span
                        className="plot-pending-count-pill"
                        data-testid="plot-pending-pill"
                        title={`${pendingApprovals.length} pending transaction approval${
                          pendingApprovals.length === 1 ? '' : 's'
                        }`}
                      >
                        ✍️ {pendingApprovals.length}
                      </span>
                    )}
                  </button>
                  {activeSculptures.map((sc) => {
                    const active = selectedTarget === 'artwork' && selectedSculptureId === sc.id;
                    const isJustApproved = Boolean(
                      highlightedSculptureId && sc.id === highlightedSculptureId
                    );
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`plot-selector-pill ${active ? 'is-active' : ''} ${
                          sc.hidden ? 'is-hidden-art' : ''
                        } ${isJustApproved ? 'is-just-approved' : ''}`.trim()}
                        data-testid="plot-tab-artwork"
                        data-sculpture-id={sc.id}
                        data-just-approved={isJustApproved ? 'true' : undefined}
                        onClick={() => handleSelectArtworkTarget(sc)}
                      >
                        <SculptureThumbnail
                          sculpture={sc}
                          variant="square"
                          size={26}
                          hideBadge
                          allowWebgl
                          preferDirectPreview
                          hydrateOnVisible
                          onLiveRendered={
                            isLandOwner && !sc.previewDataUrl
                              ? (url) => enqueueSculptureThumbnailBackfill(sc.id, url)
                              : null
                          }
                          className="plot-tab-square-thumb is-zoomed-preview"
                          testId="plot-tab-sculpture-thumb"
                        />
                        <span>
                          {sc.hidden ? '🙈 ' : ''}
                          {sc.title || '3D Artwork'}
                        </span>
                        {isJustApproved && (
                          <span className="plot-callout-live-badge" data-testid="plot-tab-live-badge">
                            Live
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {pendingPreviewSculptures.map((sc) => {
                    const active = selectedTarget === 'artwork' && selectedSculptureId === sc.id;
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`plot-selector-pill is-pending-preview ${active ? 'is-active' : ''}`}
                        data-testid="plot-tab-preview"
                        data-sculpture-id={sc.id}
                        data-request-id={sc.pendingRequestId}
                        onClick={() => {
                          if (typeof onSelectSculpture === 'function') {
                            onSelectSculpture(sc);
                            return;
                          }
                          handleSelectArtworkTarget(sc);
                        }}
                      >
                        <SculptureThumbnail
                          sculpture={sc}
                          variant="square"
                          size={26}
                          hideBadge
                          allowWebgl
                          preferDirectPreview
                          hydrateOnVisible
                          className="plot-tab-square-thumb is-zoomed-preview"
                          testId="plot-tab-preview-thumb"
                        />
                        <span className="map-preview-pill">Preview</span>
                        <span>{sc.title || 'Pending Artwork'}</span>
                      </button>
                    );
                  })}
                  </div>
                </div>
                {isManyObjectsBar && (
                  <div
                    className={`plot-object-stepper ${activeStepperIndex >= 0 ? 'has-selection' : ''}`.trim()}
                    data-testid="plot-object-stepper"
                    data-current-index={String(activeStepperIndex >= 0 ? activeStepperIndex + 1 : 0)}
                    data-total-count={String(stepperSculptures.length)}
                    role="group"
                    aria-label={`Browse ${stepperSculptures.length} models on this land`}
                  >
                    <button
                      type="button"
                      className="plot-object-stepper-btn"
                      data-testid="plot-object-prev-btn"
                      aria-label="Previous model"
                      title="Previous model"
                      onClick={() => handleStepArtwork(-1)}
                    >
                      ‹
                    </button>
                    <span
                      className="plot-object-stepper-count"
                      data-testid="plot-object-counter"
                      aria-live="polite"
                    >
                      {activeStepperIndex >= 0 ? activeStepperIndex + 1 : '–'} / {stepperSculptures.length}
                    </span>
                    <button
                      type="button"
                      className="plot-object-stepper-btn"
                      data-testid="plot-object-next-btn"
                      aria-label="Next model"
                      title="Next model"
                      onClick={() => handleStepArtwork(1)}
                    >
                      ›
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-xs plot-details-toggle-btn"
                  data-testid="plot-details-toggle"
                  aria-expanded={detailsExpanded}
                  aria-label={detailsExpanded ? 'Hide Details' : 'Show Details'}
                  onClick={() => {
                    setDetailsExpanded((v) => {
                      const next = !v;
                      if (!next) {
                        setDetailsScrolled(false);
                      } else if (isDesktop && desktopStagePct <= 0) {
                        setDesktopStagePct(52);
                      }
                      return next;
                    });
                  }}
                >
                  {detailsExpanded ? (
                    <span className="plot-details-toggle-label">
                      <span aria-hidden="true">▾</span>
                      <span>Hide Details</span>
                    </span>
                  ) : (
                    <span className="plot-details-toggle-label">
                      <XeroIcon emoji="👀" size={14} />
                      <span>Details</span>
                    </span>
                  )}
                </button>
              </div>

              {detailsExpanded && (
                <div
                  ref={detailsBodyScroll.ref}
                  className="mobile-parcel-body plot-visit-body has-scroll-edge-fade"
                  data-has-scroll-top={detailsBodyScroll.edges.top ? 'true' : 'false'}
                  data-has-scroll-bottom={detailsBodyScroll.edges.bottom ? 'true' : 'false'}
                  onScroll={(e) => {
                    detailsBodyScroll.onScroll(e);
                    if (isDesktop) return;
                    setDetailsScrolled((e.currentTarget.scrollTop || 0) > 18);
                  }}
                >
                  <ScrollEdgeFade position="top" visible={detailsBodyScroll.edges.top} />
                  {selectedTarget === 'artwork' && selectedArtwork?.isPendingPreview ? (
                    /* ================= PENDING PREVIEW SCULPTURE APPROVAL ================= */
                    (() => {
                      const reqItem = selectedArtwork.pendingRequest;
                      const busy = approvalBusyId === reqItem?.id;
                      const itemError = approvalErrors?.[reqItem?.id] || null;
                      const canAutoFit =
                        itemError?.code === 'exceeds_land_bounds' &&
                        Number(itemError?.maxSafeScale) >= 0.001;
                      return (
                        <div className="plot-detail-card" data-testid="plot-preview-artwork-details">
                          <div className="plot-detail-head">
                            <div className="plot-artwork-head-left">
                              <SculptureThumbnail
                                sculpture={selectedArtwork}
                                variant="square"
                                size={84}
                                hideBadge
                                allowWebgl
                                preferDirectPreview
                                hydrateOnVisible
                                className="plot-artwork-detail-thumb is-zoomed-preview"
                                testId="plot-preview-square-thumb"
                              />
                              <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span className="map-preview-pill">Preview</span>
                                <h2 className="plot-detail-title">{selectedArtwork.title}</h2>
                                <span className="badge gold" style={{ fontSize: 10 }}>
                                  ⏳ Needs Approval
                                </span>
                              </div>
                              <div className="plot-detail-meta-chips">
                                <span className="mobile-sc-chip">
                                  <UserHandleBadge
                                    user={{
                                      id: user?.id || activeParcel?.ownerSub,
                                      username: user?.username || activeParcel?.collaboratorUsername || activeParcel?.stewardUsername,
                                      isAiPlaced: true,
                                      agentName: selectedArtwork.pendingAgentName || '',
                                      showAgentNames: Boolean(user?.showAgentNames)
                                    }}
                                    isAiPlaced
                                    fallback="AI Agent"
                                    size="xs"
                                  />
                                </span>
                                <span className="mobile-sc-chip">
                                  {selectedArtwork.modelType === 'custom-3d'
                                    ? `📦 ${String(selectedArtwork.customModel?.format || '3D').toUpperCase()} · ${Number(
                                        selectedArtwork.customModel?.scale || 1
                                      )}×`
                                    : `🧱 ${selectedArtwork.voxelCount || selectedArtwork.voxels?.length || 0} blocks`}
                                </span>
                                {reqItem?.expiresAt && (
                                  <span className="mobile-sc-chip mono">
                                    {formatApprovalExpiresIn(reqItem.expiresAt)}
                                  </span>
                                )}
                              </div>
                            </div>
                            </div>
                          </div>

                          <p className="mobile-parcel-desc" style={{ marginTop: 6 }}>
                            {selectedArtwork.description ||
                              `Temporary preview on "${landDisplayName}". Approve below to mint and place it permanently on your land.`}
                          </p>

                          {itemError?.message && (
                            <div
                              className="approval-inline-error"
                              data-testid="plot-approval-error"
                              role="alert"
                            >
                              <div className="approval-inline-error-msg">⚠️ {itemError.message}</div>
                              {canAutoFit && reqItem && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary"
                                  data-testid="plot-autofit-approve-btn"
                                  disabled={Boolean(approvalBusyId)}
                                  onClick={() =>
                                    handleApprovePendingTx(reqItem, { autoFitScale: true })
                                  }
                                >
                                  {busy ? (
                                    <SprayCanPendingLoader size={14} label="Fitting & Placing…" testId="plot-autofit-spray-loader" />
                                  ) : (
                                    `📐 Auto-Fit (${itemError.maxSafeScale}×) & Approve`
                                  )}
                                </button>
                              )}
                            </div>
                          )}

                          <div className="plot-pending-item-actions" style={{ marginTop: 10 }}>
                            {reqItem && (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                data-testid="plot-preview-approve-btn"
                                disabled={Boolean(approvalBusyId)}
                                onClick={() => handleApprovePendingTx(reqItem)}
                              >
                                {busy ? (
                                  <SprayCanPendingLoader size={15} label="Approving…" testId="plot-preview-approve-spray-loader" />
                                ) : (
                                  '✅ Approve & Mint'
                                )}
                              </button>
                            )}
                            {reqItem && (
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                data-testid="plot-preview-reject-btn"
                                disabled={Boolean(approvalBusyId)}
                                onClick={() => handleRejectPendingTx(reqItem)}
                              >
                                {busy ? (
                                  <SprayCanPendingLoader size={14} label="Working…" testId="plot-preview-reject-spray-loader" />
                                ) : (
                                  '✕ Reject'
                                )}
                              </button>
                            )}
                            {onSelectSculpture && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                data-testid="plot-preview-3d-modal-btn"
                                onClick={() => onSelectSculpture(selectedArtwork)}
                              >
                                👁️ Full 3D Preview
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()
                  ) : selectedTarget === 'artwork' && selectedArtwork ? (
                    /* ================= ARTWORK DETAILS + MANAGEMENT ================= */
                    <div className="plot-detail-card" data-testid="plot-artwork-details">
                      <div className="plot-detail-head">
                        <div className="plot-artwork-head-left">
                          <SculptureThumbnail
                            sculpture={selectedArtwork}
                            variant="square"
                            size={84}
                            hideBadge
                            allowWebgl
                            preferDirectPreview
                            hydrateOnVisible
                            onLiveRendered={
                              isLandOwner && !selectedArtwork.previewDataUrl
                                ? (url) => enqueueSculptureThumbnailBackfill(selectedArtwork.id, url)
                                : null
                            }
                            className="plot-artwork-detail-thumb is-zoomed-preview"
                            testId="plot-artwork-square-thumb"
                          />
                          <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {onSelectSculpture ? (
                              <button
                                type="button"
                                className="artwork-title-link-btn is-heading"
                                data-testid="plot-artwork-title-btn"
                                title={`Open 3D view of "${selectedArtwork.title}"`}
                                onClick={() => onSelectSculpture(selectedArtwork)}
                              >
                                <h2 className="plot-detail-title">{selectedArtwork.title}</h2>
                                <span className="artwork-title-link-arrow" aria-hidden="true">↗</span>
                              </button>
                            ) : (
                              <h2 className="plot-detail-title">{selectedArtwork.title}</h2>
                            )}
                            <span className="badge teal" style={{ fontSize: 10 }}>
                              {selectedArtwork.layerRole === 'steward_stage'
                                ? '🏛️ Stage'
                                : '🎨 Artwork'}
                            </span>
                            {selectedArtwork.hidden && (
                              <span className="badge badge-error" style={{ fontSize: 10 }}>
                                🙈 Hidden
                              </span>
                            )}
                          </div>
                          <div className="plot-author-meta-row" data-testid="plot-artwork-meta-row">
                            {(selectedArtwork.creatorUsername || selectedArtwork.creatorName) && (
                              <span className="plot-author-static">
                                <UserHandleBadge
                                  user={{
                                    id: selectedArtwork.creatorSub,
                                    username: selectedArtwork.creatorUsername,
                                    creatorName: selectedArtwork.creatorName,
                                    avatarImage: selectedArtwork.creatorAvatar,
                                    isAiPlaced: Boolean(selectedArtwork.isAiPlaced),
                                    collaboratorUsername: selectedArtwork.collaboratorUsername,
                                    collaboratorHandle: selectedArtwork.collaboratorHandle,
                                    collaboratorNote: selectedArtwork.collaboratorNote,
                                    showAgentName: Boolean(selectedArtwork.showAgentName),
                                    agentName: selectedArtwork.agentName || '',
                                    layerRole: selectedArtwork.layerRole
                                  }}
                                  fallback="Creator"
                                  size="xs"
                                  onClick={
                                    onOpenProfile &&
                                    (selectedArtwork.creatorUsername || selectedArtwork.creatorSub)
                                      ? () =>
                                          onOpenProfile(
                                            selectedArtwork.creatorUsername ||
                                              selectedArtwork.creatorSub
                                          )
                                      : null
                                  }
                                />
                              </span>
                            )}
                            {formatShortDate(selectedArtwork.createdAt) && (
                              <>
                                {(selectedArtwork.creatorUsername || selectedArtwork.creatorName) && (
                                  <span className="plot-author-sep" aria-hidden="true">·</span>
                                )}
                                <span className="plot-author-date mono">
                                  {formatShortDate(selectedArtwork.createdAt)}
                                </span>
                              </>
                            )}
                            <span data-testid="plot-artwork-info-tip">
                              <InfoTip title="Artwork Details" mode="popover" align="left">
                                <div className="plot-info-popover-content">
                                  <div className="plot-info-row mono">
                                    <span>
                                      {selectedArtwork.modelType === 'custom-3d' ? '📦 Model' : '🧱 Geometry'}
                                    </span>
                                    <strong>{formatSculptureAssetMeta(selectedArtwork)}</strong>
                                  </div>
                                  {Number.isFinite(Number(selectedArtwork.polScore)) &&
                                    Number(selectedArtwork.polScore) > 0 && (
                                      <div className="plot-info-row mono">
                                        <span>🛡️ Proof of Location</span>
                                        <strong>{Math.round(Number(selectedArtwork.polScore))}</strong>
                                      </div>
                                    )}
                                  {selectedArtwork.currentRev && (
                                    <div className="plot-info-row mono">
                                      <span>🔖 Revision</span>
                                      <strong>v{selectedArtwork.currentRev}</strong>
                                    </div>
                                  )}
                                  {formatShortDate(selectedArtwork.createdAt) && (
                                    <div className="plot-info-row mono">
                                      <span>📅 Created</span>
                                      <strong>{formatShortDate(selectedArtwork.createdAt)}</strong>
                                    </div>
                                  )}
                                </div>
                              </InfoTip>
                            </span>
                          </div>
                        </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={handleSelectLandTarget}
                        >
                          ← Land
                        </button>
                      </div>

                      {selectedArtwork.description && (
                        <p className="mobile-parcel-desc">{selectedArtwork.description}</p>
                      )}

                      <div className="plot-detail-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid="plot-artwork-share-btn"
                          title={`Share "${selectedArtwork.title}"`}
                          aria-label={`Share "${selectedArtwork.title}"`}
                          onClick={async () => {
                            const url =
                              buildSculptureOgShareUrl({ sculptureId: selectedArtwork.id }) ||
                              buildSculptureShareUrl(selectedArtwork.id);
                            const opened = openShareHub({
                              kind: 'sculpture',
                              sculptureId: selectedArtwork.id,
                              parcelId: activeParcel?.parcelId || '',
                              title: selectedArtwork.title || '3D Artwork',
                              landName: landDisplayName,
                              subtitle: landDisplayName,
                              shareUrl: url,
                              isOwnLand: isLandOwner
                            });
                            if (!opened) {
                              const ok = await copyToClipboard(url);
                              flashStatus(ok ? `Copied social share link for "${selectedArtwork.title}"!` : url);
                            }
                          }}
                        >
                          <ShareIcon size={14} /> Share
                        </button>
                        {(() => {
                          const links = getSculptureChainLinks(selectedArtwork, config);
                          return links.txUrl ? (
                            <a
                              className="btn btn-sm"
                              href={links.txUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="View on-chain transaction"
                            >
                              ⛓️ On-Chain
                            </a>
                          ) : null;
                        })()}
                      </div>

                      {/* Logged-In Artwork Management Panel */}
                      {canManageSelectedArtwork && (
                        <div
                          className="card plot-mgmt-section"
                          data-testid="plot-artwork-management"
                        >
                          <div className="plot-mgmt-header">
                            <span className="plot-mgmt-title">
                              <XeroIcon emoji="⚙️" size={17} />{' '}
                              {isLandOwner || isSelectedArtworkOwner
                                ? 'Artwork Management'
                                : 'Contributor Edit Access'}
                            </span>
                            <span className="badge gold" style={{ fontSize: 10 }}>
                              {isLandOwner && !isSelectedArtworkOwner
                                ? 'Land Owner'
                                : isSelectedArtworkOwner
                                ? 'Owner'
                                : 'Contributor'}
                            </span>
                          </div>

                          {editingArtworkId === selectedArtwork.id ? (
                            <form
                              className="plot-inline-form"
                              data-testid="plot-artwork-edit-form"
                              onSubmit={(e) => handleSaveArtworkEdit(e, selectedArtwork)}
                            >
                              <label className="land-name-field">
                                <span>Artwork Title</span>
                                <EmojiInput
                                  className="input"
                                  aria-label="Edit artwork title"
                                  maxLength={48}
                                  value={artTitleDraft}
                                  disabled={artBusy !== ''}
                                  onChange={(e) => setArtTitleDraft(e.target.value)}
                                />
                              </label>
                              <label className="land-name-field">
                                <span>Description</span>
                                <EmojiTextarea
                                  className="textarea"
                                  aria-label="Edit artwork description"
                                  rows={2}
                                  maxLength={240}
                                  value={artDescDraft}
                                  disabled={artBusy !== ''}
                                  onChange={(e) => setArtDescDraft(e.target.value)}
                                />
                              </label>
                              <div className="plot-inline-form-actions">
                                <button
                                  type="submit"
                                  className="btn btn-xs btn-primary"
                                  disabled={artBusy !== ''}
                                  data-testid="plot-artwork-save-btn"
                                >
                                  {artBusy === 'save' ? (
                                    <SprayCanPendingLoader size={14} label="Saving…" testId="plot-artwork-save-spray-loader" />
                                  ) : (
                                    '✓ Save Changes'
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  disabled={artBusy !== ''}
                                  onClick={() => setEditingArtworkId('')}
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          ) : (
                            <div className="plot-mgmt-btn-row">
                              <button
                                type="button"
                                className="btn btn-xs"
                                data-testid="plot-artwork-edit-btn"
                                disabled={artBusy !== ''}
                                onClick={() => startEditArtwork(selectedArtwork)}
                              >
                                ✏️ Edit Title &amp; Info
                              </button>

                              {(isLandOwner || isSelectedArtworkOwner) && (
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  data-testid="plot-artwork-visibility-btn"
                                  disabled={artBusy !== ''}
                                  onClick={() => handleToggleArtworkVisibility(selectedArtwork)}
                                >
                                  {artBusy === 'visibility' ? (
                                    <SprayCanPendingLoader size={14} label="Updating…" testId="plot-artwork-vis-spray-loader" />
                                  ) : selectedArtwork.hidden ? (
                                    '👁️ Unhide Artwork'
                                  ) : (
                                    '🙈 Hide Artwork'
                                  )}
                                </button>
                              )}

                              {onModifyInCanvas && selectedArtwork.modelType !== 'custom-3d' && (
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  onClick={() => {
                                    onClose?.();
                                    onModifyInCanvas(selectedArtwork);
                                  }}
                                >
                                  🖌️ Edit in AR Canvas
                                </button>
                              )}

                              {onSelectSculpture && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-outline"
                                  onClick={() => onSelectSculpture(selectedArtwork)}
                                >
                                  <XeroIcon emoji="⚙️" size={16} /> Offset, Revisions &amp; Transfer
                                </button>
                              )}

                              {(isLandOwner || isSelectedArtworkOwner) &&
                                (confirmRemoveId === selectedArtwork.id ? (
                                  <span style={{ display: 'inline-flex', gap: 4 }}>
                                    <button
                                      type="button"
                                      className="btn btn-xs btn-danger"
                                      data-testid="plot-artwork-confirm-remove-btn"
                                      disabled={artBusy !== ''}
                                      onClick={() => handleRemoveArtwork(selectedArtwork)}
                                    >
                                      {artBusy === 'delete' ? (
                                        <SprayCanPendingLoader size={14} label="Removing…" testId="plot-artwork-remove-spray-loader" />
                                      ) : (
                                        'Confirm Remove'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-xs"
                                      disabled={artBusy !== ''}
                                      onClick={() => setConfirmRemoveId('')}
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn-xs btn-danger"
                                    data-testid="plot-artwork-remove-btn"
                                    disabled={artBusy !== ''}
                                    onClick={() => setConfirmRemoveId(selectedArtwork.id)}
                                  >
                                    🗑️ Remove
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* ================= LAND DETAILS + MANAGEMENT ================= */
                    <div className="plot-detail-card" data-testid="plot-land-details">
                      {/* Land Holder Pending Transaction Approvals */}
                      {isLandOwner && pendingApprovals.length > 0 && (
                        <div
                          className="card plot-pending-approvals-card"
                          data-testid="plot-pending-approvals"
                          role="region"
                          aria-label="Pending land transaction approvals"
                        >
                          <div className="plot-mgmt-header">
                            <span className="plot-mgmt-title">
                              <XeroIcon emoji="✍️" size={14} /> Pending Transaction
                              {pendingApprovals.length === 1 ? '' : 's'} ({pendingApprovals.length})
                            </span>
                            <span className="badge gold" style={{ fontSize: 10 }}>
                              Action Required
                            </span>
                          </div>

                          <div className="plot-pending-list">
                            {pendingApprovals.map((item) => {
                              const busy = approvalBusyId === item.id;
                              const isExpanded = expandedApprovalId === item.id;
                              const itemError = approvalErrors?.[item.id] || null;
                              const canAutoFit =
                                itemError?.code === 'exceeds_land_bounds' &&
                                Number(itemError?.maxSafeScale) >= 0.001;
                              const title =
                                item.summaryTitle ||
                                String(item.action || 'Land Transaction')
                                  .replace(/_/g, ' ')
                                  .replace(/^\w/, (c) => c.toUpperCase());
                              const desc =
                                item.summaryDescription ||
                                item.payload?.description ||
                                `Execute ${String(item.action || 'transaction').replace(/_/g, ' ')} on ${landDisplayName}.`;
                              return (
                                <div
                                  key={item.id}
                                  className="plot-pending-item"
                                  data-testid="plot-pending-approval-item"
                                  data-request-id={item.id}
                                >
                                  <div className="plot-pending-item-head">
                                    <strong className="plot-pending-item-title">
                                      <XeroIcon emoji={getApprovalActionEmoji(item.action)} size={13} />{' '}
                                      {title}
                                    </strong>
                                    <span className="mono plot-pending-item-expiry">
                                      {formatApprovalExpiresIn(item.expiresAt)}
                                    </span>
                                  </div>
                                  <div className="plot-pending-item-meta">
                                    <UserHandleBadge
                                      user={{
                                        id: user?.id || activeParcel?.ownerSub,
                                        username: user?.username || activeParcel?.collaboratorUsername || activeParcel?.stewardUsername,
                                        isAiPlaced: true,
                                        agentName: item.agentName || '',
                                        showAgentNames: Boolean(user?.showAgentNames)
                                      }}
                                      isAiPlaced
                                      fallback="AI Agent"
                                      size="xs"
                                    />{' '}
                                    · {String(item.action || '').replace(/_/g, ' ')}
                                  </div>
                                  <p className="plot-pending-item-desc">{desc}</p>
                                  {itemError?.message && (
                                    <div
                                      className="approval-inline-error"
                                      data-testid="plot-approval-error"
                                      role="alert"
                                    >
                                      <div className="approval-inline-error-msg">
                                        ⚠️ {itemError.message}
                                      </div>
                                      {canAutoFit && (
                                        <button
                                          type="button"
                                          className="btn btn-xs btn-primary"
                                          data-testid="plot-autofit-approve-btn"
                                          disabled={Boolean(approvalBusyId)}
                                          onClick={() =>
                                            handleApprovePendingTx(item, { autoFitScale: true })
                                          }
                                        >
                                          {busy ? (
                                            <SprayCanPendingLoader size={14} label="Fitting & Placing…" testId="plot-tx-autofit-spray-loader" />
                                          ) : (
                                            `📐 Auto-Fit (${itemError.maxSafeScale}×) & Approve`
                                          )}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                  {isExpanded && (
                                    <div className="mobile-approval-details mono">
                                      <div>Action: {item.action}</div>
                                      <div>Request: {item.id}</div>
                                      {item.sculptureId && <div>Sculpture: {item.sculptureId}</div>}
                                      {item.pairingCode && <div>Pair: {item.pairingCode}</div>}
                                    </div>
                                  )}
                                  <div className="plot-pending-item-actions">
                                    <button
                                      type="button"
                                      className="btn btn-xs btn-primary"
                                      data-testid="plot-approve-tx-btn"
                                      disabled={Boolean(approvalBusyId)}
                                      onClick={() => handleApprovePendingTx(item)}
                                    >
                                      {busy ? (
                                        <SprayCanPendingLoader size={14} label="Approving…" testId="plot-approve-tx-spray-loader" />
                                      ) : (
                                        '✅ Approve & Execute'
                                      )}
                                    </button>
                                    {(() => {
                                      const previewSc = pendingPreviewSculptures.find(
                                        (p) => p.pendingRequestId === item.id
                                      );
                                      if (!previewSc) return null;
                                      return (
                                        <button
                                          type="button"
                                          className="btn btn-xs"
                                          data-testid="plot-preview-tx-btn"
                                          onClick={() => {
                                            if (onSelectSculpture) {
                                              onSelectSculpture(previewSc);
                                            } else {
                                              handleSelectArtworkTarget(previewSc);
                                            }
                                          }}
                                        >
                                          👁️ Preview 3D
                                        </button>
                                      );
                                    })()}
                                    <button
                                      type="button"
                                      className="btn btn-xs btn-danger"
                                      data-testid="plot-reject-tx-btn"
                                      disabled={Boolean(approvalBusyId)}
                                      onClick={() => handleRejectPendingTx(item)}
                                    >
                                      {busy ? (
                                        <SprayCanPendingLoader size={14} label="Working…" testId="plot-reject-tx-spray-loader" />
                                      ) : (
                                        '✕ Reject'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-xs btn-ghost"
                                      style={{ marginLeft: 'auto' }}
                                      onClick={() =>
                                        setExpandedApprovalId(isExpanded ? '' : item.id)
                                      }
                                    >
                                      {isExpanded ? 'Hide' : 'Details'}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {activeParcel.description && (
                        <p className="mobile-parcel-desc">{activeParcel.description}</p>
                      )}

                      {(activeSculptures.length > 0 || pendingPreviewSculptures.length > 0) && (
                        <div
                          className="plot-details-art-section"
                          data-testid="plot-details-artworks-grid"
                          aria-label="Models on this land"
                        >
                          <div className="plot-details-art-grid">
                            {activeSculptures.map((sc) => (
                              <button
                                key={sc.id}
                                type="button"
                                className={`plot-details-art-card${sc.hidden ? ' is-hidden-art' : ''}`}
                                data-testid="plot-details-art-card"
                                data-sculpture-id={sc.id}
                                onClick={() => handleSelectArtworkTarget(sc)}
                              >
                                <div className="plot-details-art-thumb-wrap">
                                  <SculptureThumbnail
                                    sculpture={sc}
                                    variant="square"
                                    allowWebgl
                                    preferDirectPreview
                                    hydrateOnVisible
                                    onLiveRendered={
                                      isLandOwner && !sc.previewDataUrl
                                        ? (url) => enqueueSculptureThumbnailBackfill(sc.id, url)
                                        : null
                                    }
                                    className="plot-details-art-card-thumb is-zoomed-preview"
                                    testId="plot-details-art-card-thumb"
                                  />
                                </div>
                                <div className="plot-details-art-card-body">
                                  <span className="plot-details-art-card-title">
                                    {sc.hidden ? '🙈 ' : ''}
                                    {sc.title || '3D Artwork'}
                                  </span>
                                  <span className="plot-details-art-card-meta mono">
                                    {formatSculptureAssetMeta(sc)}
                                  </span>
                                </div>
                              </button>
                            ))}
                            {pendingPreviewSculptures.map((sc) => (
                              <button
                                key={sc.id}
                                type="button"
                                className="plot-details-art-card is-pending-preview"
                                data-testid="plot-details-art-card-preview"
                                data-sculpture-id={sc.id}
                                onClick={() => {
                                  if (typeof onSelectSculpture === 'function') {
                                    onSelectSculpture(sc);
                                    return;
                                  }
                                  handleSelectArtworkTarget(sc);
                                }}
                              >
                                <div className="plot-details-art-thumb-wrap">
                                  <SculptureThumbnail
                                    sculpture={sc}
                                    variant="square"
                                    badgeLabel="PREVIEW"
                                    allowWebgl
                                    preferDirectPreview
                                    hydrateOnVisible
                                    className="plot-details-art-card-thumb is-zoomed-preview"
                                    testId="plot-details-art-card-thumb"
                                  />
                                </div>
                                <div className="plot-details-art-card-body">
                                  <span className="plot-details-art-card-title">
                                    {sc.title || 'Pending Artwork'}
                                  </span>
                                  <span className="plot-details-art-card-meta mono">
                                    Pending approval
                                  </span>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="plot-author-meta-row" data-testid="plot-author-meta-row">
                        {onOpenProfile && stewardHandle ? (
                          <button
                            type="button"
                            className="plot-author-link-btn"
                            onClick={() => onOpenProfile(stewardHandle)}
                          >
                            <UserHandleBadge
                              user={{
                                id: activeParcel.ownerSub || activeParcel.stewardSub,
                                username: activeParcel.stewardUsername,
                                stewardName: activeParcel.stewardName,
                                stewardType: activeParcel.stewardType,
                                avatarImage: activeParcel.stewardAvatar,
                                isAiPlaced: Boolean(activeParcel.isAiPlaced),
                                collaboratorUsername: activeParcel.collaboratorUsername,
                                collaboratorHandle: activeParcel.collaboratorHandle,
                                collaboratorNote: activeParcel.collaboratorNote,
                                showAgentName: Boolean(activeParcel.showAgentName),
                                agentName: activeParcel.agentName || ''
                              }}
                              fallback={
                                activeParcel.stewardType === 'agent' ? 'AI Steward' : 'Land Holder'
                              }
                              size="xs"
                            />
                          </button>
                        ) : (
                          <span className="plot-author-static">
                            <UserHandleBadge
                              user={{
                                id: activeParcel.ownerSub || activeParcel.stewardSub,
                                username: activeParcel.stewardUsername,
                                stewardName: activeParcel.stewardName,
                                stewardType: activeParcel.stewardType,
                                avatarImage: activeParcel.stewardAvatar,
                                isAiPlaced: Boolean(activeParcel.isAiPlaced),
                                collaboratorUsername: activeParcel.collaboratorUsername,
                                collaboratorHandle: activeParcel.collaboratorHandle,
                                collaboratorNote: activeParcel.collaboratorNote,
                                showAgentName: Boolean(activeParcel.showAgentName),
                                agentName: activeParcel.agentName || ''
                              }}
                              fallback={
                                activeParcel.stewardType === 'agent' ? 'AI Steward' : 'Land Holder'
                              }
                              size="xs"
                            />
                          </span>
                        )}
                        {landCreatedDate && (
                          <>
                            <span className="plot-author-sep" aria-hidden="true">·</span>
                            <span className="plot-author-date mono" data-testid="plot-land-date">
                              {landCreatedDate}
                            </span>
                          </>
                        )}
                        {isLandContributor && !isLandOwner && (
                          <span
                            className="badge teal"
                            data-testid="plot-viewer-contributor-badge"
                            style={{ fontSize: 10 }}
                            title="You have been added as a Contributor on this Land"
                          >
                            🤝 Contributor
                          </span>
                        )}
                        {renderLandInfoTip()}
                        {!user && onRequestLogin && (
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            style={{ marginLeft: 'auto' }}
                            data-testid="plot-signin-btn"
                            onClick={onRequestLogin}
                            title="Sign in to manage your land or artworks"
                          >
                            <XeroIcon emoji="🔐" size={11} /> Sign In
                          </button>
                        )}
                      </div>

                      {landContributors.length > 0 && (
                        <div
                          className="plot-land-contributors-row"
                          data-testid="plot-land-contributors"
                          aria-label="Contributors on this land"
                        >
                          <span className="plot-land-contributors-label">
                            <XeroIcon emoji="🤝" size={12} /> Contributors ({landContributors.length})
                          </span>
                          <div className="plot-land-contributors-chips">
                            {landContributors.map((c) => {
                              const cid = String(c.contributorSub || c.id || '');
                              const handleTarget = c.username || cid;
                              const badgeEl = (
                                <UserHandleBadge
                                  user={{
                                    id: cid,
                                    username: c.username,
                                    avatarImage: c.avatarImage,
                                    name: c.name,
                                    isAiPlaced: Boolean(c.isAgent)
                                  }}
                                  isAiPlaced={Boolean(c.isAgent)}
                                  fallback="Artist"
                                  size="xs"
                                />
                              );
                              return onOpenProfile && handleTarget ? (
                                <button
                                  key={cid}
                                  type="button"
                                  className="plot-contributor-chip-btn"
                                  data-testid="plot-land-contributor-chip"
                                  onClick={() => onOpenProfile(handleTarget)}
                                >
                                  {badgeEl}
                                </button>
                              ) : (
                                <span
                                  key={cid}
                                  className="plot-contributor-chip-btn"
                                  data-testid="plot-land-contributor-chip"
                                >
                                  {badgeEl}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Transferable Land Deed Marketplace Purchase Card */}
                      {activeParcel.activeLandListing && !isLandOwner && (
                        <div className="plot-buy-land-card" data-testid="plot-buy-land-card">
                          <div className="plot-buy-land-info">
                            <div className="plot-buy-land-title">
                              <XeroIcon emoji="💎" size={14} />
                              <strong>
                                Land Deed #{activeParcel.activeLandListing.tokenId || activeParcel.landDeed?.tokenId} For Sale
                              </strong>
                              <span className="badge gold mono" style={{ fontSize: 11 }}>
                                {activeParcel.activeLandListing.priceEth} ETH
                              </span>
                            </div>
                            <div className="plot-buy-land-meta">
                              Includes full curation control &amp; future 3% Land Steward royalties
                              {(activeParcel.activeLandListing.includeSellerArtworks ||
                                activeParcel.activeLandListing.includeOwnedArtworks) &&
                              Array.isArray(activeParcel.activeLandListing.bundledSculptureIds) &&
                              activeParcel.activeLandListing.bundledSculptureIds.length > 0
                                ? ` · +${activeParcel.activeLandListing.bundledSculptureIds.length} bundled owner artwork${
                                    activeParcel.activeLandListing.bundledSculptureIds.length === 1 ? '' : 's'
                                  }`
                                : ''}
                              . 10% protocol split (5% Treasury / 3% Steward / 2% IRL Artists).
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid="plot-buy-land-btn"
                            disabled={buyLandBusy}
                            onClick={handleBuyLandDeed}
                          >
                            {buyLandBusy ? (
                              <SprayCanPendingLoader size={15} label="Purchasing…" testId="plot-buy-land-spray-loader" />
                            ) : user ? (
                              `Buy Land (${activeParcel.activeLandListing.priceEth} ETH)`
                            ) : (
                              `Sign In to Buy (${activeParcel.activeLandListing.priceEth} ETH)`
                            )}
                          </button>
                        </div>
                      )}

                      {/* Mobile Proximity & AR Actions */}
                      {!isDesktop && (
                        <>
                          {isNearProperty && (
                            <div className="mobile-parcel-distance-row">
                              <span className="badge teal" data-testid="parcel-proximity-near">
                                📍 You are at this property ({formatDistance(distanceMeters, unitSystem)} away)
                              </span>
                            </div>
                          )}

                          <div className="mobile-parcel-actions" data-testid="mobile-parcel-actions">
                            {isNearProperty ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary mobile-parcel-cta"
                                  onClick={() => onViewInAR?.(activeParcel, visibleSculptures)}
                                >
                                  <XeroIcon emoji="👁️" size={18} /> View in AR
                                </button>

                                {!isFrozen ? (
                                  <button
                                    type="button"
                                    className="btn mobile-parcel-cta is-make-art"
                                    onClick={() => onMakeArt?.(activeParcel)}
                                  >
                                    <XeroIcon emoji="🎨" size={18} /> Make Art on This Property
                                  </button>
                                ) : (
                                  <div className="mobile-parcel-frozen-note" role="status">
                                    ❄️ This property is frozen by the owner — viewing in AR only.
                                  </div>
                                )}
                              </>
                            ) : (
                              <div
                                className={`mobile-parcel-directions-row ${
                                  canShowDirections ? 'has-navigate' : 'is-distance-only'
                                }`.trim()}
                                data-testid="parcel-directions-row"
                                data-has-navigate={canShowDirections ? 'true' : 'false'}
                              >
                                {distanceMeters !== null ? (
                                  <span
                                    className="mobile-parcel-distance-badge mono"
                                    data-testid="parcel-proximity-far"
                                  >
                                    <XeroIcon emoji="📍" size={14} />
                                    <span className="mobile-parcel-distance-text">
                                      {formatDistance(distanceMeters, unitSystem)} away
                                    </span>
                                  </span>
                                ) : (
                                  <span
                                    className="mobile-parcel-distance-badge is-locating"
                                    data-testid="parcel-proximity-unknown"
                                  >
                                    <XeroIcon emoji="📡" size={13} />
                                    <span className="mobile-parcel-distance-text">Locating…</span>
                                  </span>
                                )}
                                {canShowDirections && (
                                  <a
                                    href={directionsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn btn-primary mobile-parcel-directions-btn"
                                    data-testid="plot-navigate-btn"
                                    aria-label={`Navigate to ${landDisplayName}`}
                                  >
                                    <XeroIcon emoji="🧭" size={15} />
                                    <span>Navigate</span>
                                    <span className="mobile-parcel-directions-arrow" aria-hidden="true">
                                      ↗
                                    </span>
                                  </a>
                                )}
                              </div>
                            )}
                            {plotChatTarget &&
                              (canOpenPlotChat ? (
                                <button
                                  type="button"
                                  className="btn mobile-parcel-cta plot-land-chat-btn"
                                  data-testid="plot-land-chat-btn"
                                  data-locked="false"
                                  onClick={() => onOpenLandChat(plotChatLand, plotChatTarget)}
                                >
                                  <XeroIcon emoji="💬" size={16} /> Chat
                                  {plotChatSummary.messageCount > 0
                                    ? ` (${plotChatSummary.messageCount})`
                                    : ''}
                                </button>
                              ) : (
                                <div
                                  className="plot-land-chat-lock-row"
                                  data-testid="plot-land-chat-lock-row"
                                >
                                  <button
                                    type="button"
                                    className="btn mobile-parcel-cta plot-land-chat-btn is-action-locked"
                                    data-testid="plot-land-chat-btn"
                                    data-locked="true"
                                    aria-disabled="true"
                                    title={plotChatAvailability.reason}
                                    onClick={notifyPlotChatLocked}
                                  >
                                    <XeroIcon emoji="🔒" size={15} /> Chat
                                    {plotChatSummary.messageCount > 0
                                      ? ` (${plotChatSummary.messageCount})`
                                      : ''}
                                  </button>
                                  <span data-testid="plot-land-chat-lock-info">
                                    <InfoTip
                                      title={
                                        plotChatAvailability.title || 'Why Chat is locked'
                                      }
                                      mode="popover"
                                      align="right"
                                    >
                                      <div className="chat-lock-infotip-body">
                                        <span>{plotChatAvailability.reason}</span>
                                        {plotChatAvailability.resolution?.label && (
                                          <button
                                            type="button"
                                            className="btn btn-xs btn-primary chat-lock-resolve-btn"
                                            data-testid="plot-land-chat-resolve-btn"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              resolvePlotChatLock();
                                            }}
                                          >
                                            {plotChatAvailability.resolution.label}
                                          </button>
                                        )}
                                      </div>
                                    </InfoTip>
                                  </span>
                                </div>
                              ))}
                          </div>
                        </>
                      )}

                      {/* Desktop Quick Links */}
                      {isDesktop && (
                        <div className="plot-detail-actions">
                          {(distanceMeters !== null || canShowDirections) && (
                            <div
                              className={`mobile-parcel-directions-row is-compact ${
                                canShowDirections ? 'has-navigate' : 'is-distance-only'
                              }`.trim()}
                              data-testid="parcel-directions-row"
                              data-has-navigate={canShowDirections ? 'true' : 'false'}
                            >
                              {distanceMeters !== null && (
                                <span
                                  className="mobile-parcel-distance-badge mono"
                                  data-testid="parcel-proximity-far"
                                >
                                  <XeroIcon emoji="📍" size={13} />
                                  <span className="mobile-parcel-distance-text">
                                    {formatDistance(distanceMeters, unitSystem)} away
                                  </span>
                                </span>
                              )}
                              {canShowDirections && (
                                <a
                                  href={directionsUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn btn-primary mobile-parcel-directions-btn"
                                  data-testid="plot-navigate-btn"
                                  aria-label={`Navigate to ${landDisplayName}`}
                                >
                                  <XeroIcon emoji="🧭" size={13} />
                                  <span>Navigate</span>
                                  <span className="mobile-parcel-directions-arrow" aria-hidden="true">
                                    ↗
                                  </span>
                                </a>
                              )}
                            </div>
                          )}
                          {plotChatTarget && (
                            <span
                              className="chat-locked-inline-group"
                              data-testid="plot-land-chat-lock-row"
                            >
                              <button
                                type="button"
                                className="btn btn-sm plot-land-chat-btn is-action-locked"
                                data-testid="plot-land-chat-btn"
                                data-locked="true"
                                aria-disabled="true"
                                title={plotChatAvailability.reason}
                                onClick={notifyPlotChatLocked}
                              >
                                <XeroIcon emoji="🔒" size={13} /> Land Chat
                                {plotChatSummary.messageCount > 0
                                  ? ` (${plotChatSummary.messageCount})`
                                  : ''}
                              </button>
                              <span data-testid="plot-land-chat-lock-info">
                                <InfoTip
                                  title={plotChatAvailability.title || 'Why Land Chat is locked'}
                                  mode="popover"
                                  align="right"
                                >
                                  <div className="chat-lock-infotip-body">
                                    <span>{plotChatAvailability.reason}</span>
                                    {plotChatAvailability.resolution?.label && (
                                      <button
                                        type="button"
                                        className="btn btn-xs btn-primary chat-lock-resolve-btn"
                                        data-testid="plot-land-chat-resolve-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          resolvePlotChatLock();
                                        }}
                                      >
                                        {plotChatAvailability.resolution.label}
                                      </button>
                                    )}
                                  </div>
                                </InfoTip>
                              </span>
                            </span>
                          )}
                          {!isPreviewMode && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid="plot-details-share-btn"
                              aria-label={`Share ${landDisplayName}`}
                              title={`Share ${landDisplayName} (link, X, Instagram, QR & more)`}
                              onClick={() => {
                                const ogUrl = buildLandOgShareUrl({
                                  parcelId: activeParcel.parcelId,
                                  customName: activeParcel.customName || '',
                                  landName: landDisplayName,
                                  version: liveOgShareVersion
                                });
                                const isFreshOg = Boolean(
                                  activeParcel.ogPreviewImageUrl &&
                                    activeParcel.ogPreviewSig &&
                                    activeParcel.ogPreviewSig === liveOgContentSig
                                );
                                const opened = openShareHub({
                                  kind: 'land',
                                  parcelId: activeParcel.parcelId,
                                  parcel: activeParcel,
                                  sculptures: activeSculptures,
                                  title: landDisplayName,
                                  landName: landDisplayName,
                                  subtitle: activeParcel.parcelId,
                                  shareUrl: ogUrl,
                                  previewImageUrl:
                                    activeParcel.ogImageMode === 'custom'
                                      ? activeParcel.ogCustomImageUrl || ''
                                      : isFreshOg
                                        ? activeParcel.ogPreviewImageUrl
                                        : '',
                                  isOwnLand: isLandOwner,
                                  version: liveOgShareVersion,
                                  onOpenQrModal: () => setQrPopupParcel(activeParcel)
                                });
                                if (!opened) handleCopyShareLink();
                              }}
                            >
                              <ShareIcon size={14} /> Share
                            </button>
                          )}
                          {!isLandOwner && !isFrozen && user && onOpenAddLandItem && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              data-testid="plot-guest-add-item-btn"
                              onClick={() => onOpenAddLandItem(activeParcel.parcelId)}
                            >
                              {requiresApproval ? '🎨 Propose 3D Art' : '+ Add 3D Art'}
                            </button>
                          )}
                        </div>
                      )}

                      {/* Compact Privacy-Safe Land Insights Card (popularity, visitors, dwell time & AR health) */}
                      <LandInsightsCard
                        parcelId={activeParcel.parcelId}
                        compact
                        fallbackViews={{
                          pageViews: pageViewsCount,
                          inPersonViews: inPersonViewsCount
                        }}
                      />

                      {/* Logged-In Land Management Controls (promoted above collapsible Share Preview for cleaner hierarchy) */}
                      {isLandOwner && (
                        <div className="card plot-mgmt-section" data-testid="plot-land-management">
                          <div className="plot-mgmt-header">
                            <span className="plot-mgmt-title">
                              <XeroIcon emoji="⚙️" size={17} /> Land Management
                            </span>
                            <span
                              className="badge gold"
                              style={{ fontSize: 10 }}
                              data-testid="plot-owner-badge"
                            >
                              👑 Your Land
                            </span>
                          </div>

                          {mcpRepairAlert && (
                            <div
                              className="plot-repair-banner"
                              data-testid="plot-repair-notice"
                              role="alert"
                            >
                              <span>
                                🔗{' '}
                                {mcpRepairAlert.reason === 'expiring_soon'
                                  ? `Your agent pairing (${formatPrivateAgentLabel({
                                      agentName: mcpRepairAlert.agentName || '',
                                      username: user?.username || '',
                                      userNumber: user?.userNumber || 0,
                                      email: user?.email || '',
                                      showAgentNames: Boolean(user?.showAgentNames),
                                      fallback: mcpRepairAlert.code || 'AI'
                                    })}) expires soon — re-pair to stay connected.`
                                  : `Your agent pairing (${formatPrivateAgentLabel({
                                      agentName: mcpRepairAlert.agentName || '',
                                      username: user?.username || '',
                                      userNumber: user?.userNumber || 0,
                                      email: user?.email || '',
                                      showAgentNames: Boolean(user?.showAgentNames),
                                      fallback: mcpRepairAlert.code || 'AI'
                                    })}) ${
                                      mcpRepairAlert.reason === 'disconnected' ? 'was disconnected' : 'expired'
                                    } — re-pair to let your agent submit actions.`}
                              </span>
                              {onOpenPair && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary"
                                  data-testid="plot-repair-btn"
                                  onClick={() => onOpenPair({ reason: mcpRepairAlert.reason })}
                                >
                                  Re-pair Now
                                </button>
                              )}
                            </div>
                          )}

                          {editingLand ? (
                            <form
                              className="plot-inline-form"
                              data-testid="plot-land-edit-form"
                              onSubmit={handleSaveLandDetails}
                            >
                              <label className="land-name-field">
                                <span>Land Name</span>
                                <EmojiInput
                                  className="input"
                                  aria-label="Edit land name"
                                  maxLength={48}
                                  value={landNameDraft}
                                  disabled={landBusy !== ''}
                                  onChange={(e) => setLandNameDraft(e.target.value)}
                                  placeholder="Name your land… (type : for emojis)"
                                />
                              </label>
                              <label className="land-name-field">
                                <span>Description</span>
                                <EmojiTextarea
                                  className="textarea"
                                  aria-label="Edit land description"
                                  rows={2}
                                  maxLength={240}
                                  value={landDescDraft}
                                  disabled={landBusy !== ''}
                                  onChange={(e) => setLandDescDraft(e.target.value)}
                                  placeholder="Describe this plot for visitors & agents…"
                                />
                              </label>
                              <div className="plot-inline-form-actions">
                                <button
                                  type="submit"
                                  className="btn btn-xs btn-primary"
                                  disabled={landBusy !== ''}
                                  data-testid="plot-land-save-btn"
                                >
                                  {landBusy === 'save' ? (
                                    <SprayCanPendingLoader size={14} label="Saving…" testId="plot-land-save-spray-loader" />
                                  ) : (
                                    '✓ Save Land Info'
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  disabled={landBusy !== ''}
                                  onClick={() => setEditingLand(false)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          ) : (
                            <div className="plot-mgmt-btn-row">
                              <button
                                type="button"
                                className="btn btn-xs"
                                data-testid="plot-land-edit-btn"
                                disabled={landBusy !== ''}
                                onClick={startEditLand}
                              >
                                ✏️ Rename &amp; Edit Info
                              </button>
                              <button
                                type="button"
                                className={`btn btn-xs ${isFrozen ? 'btn-primary' : ''}`}
                                data-testid="plot-land-freeze-btn"
                                disabled={landBusy !== ''}
                                onClick={handleToggleFreezeLand}
                              >
                                {landBusy === 'freeze' ? (
                                  <SprayCanPendingLoader size={14} label="Saving…" testId="plot-land-freeze-spray-loader" />
                                ) : isFrozen ? (
                                  '🔓 Unfreeze Land'
                                ) : (
                                  '❄️ Freeze Land'
                                )}
                              </button>
                              {onOpenAddLandItem && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary"
                                  data-testid="plot-land-add-item-btn"
                                  onClick={() => onOpenAddLandItem(activeParcel.parcelId)}
                                >
                                  + Add 3D Item
                                </button>
                              )}
                              {onOpenManageLand && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-outline"
                                  data-testid="plot-land-full-manage-btn"
                                  onClick={() => onOpenManageLand(activeParcel.parcelId)}
                                >
                                  <XeroIcon emoji="⚙️" size={16} /> Full Land Settings
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Collapsible Open Graph Social Share Preview + Owner Image Controls */}
                      <details
                        className="plot-og-collapsible"
                        data-testid="plot-og-collapsible"
                      >
                        <summary className="plot-og-collapsible-summary">
                          <span className="plot-og-collapsible-title">
                            <XeroIcon emoji="🖼️" size={14} />
                            <strong>Social Share Preview</strong>
                            <span className="badge teal" style={{ fontSize: 9.5 }}>
                              {isLandOwner ? 'Customize & Share' : '1200×630 Card'}
                            </span>
                          </span>
                          <span className="plot-og-collapsible-caret mono" aria-hidden="true">
                            ▾
                          </span>
                        </summary>
                        <div className="plot-og-collapsible-body">
                          <LandOgPreviewCard
                            parcel={activeParcel}
                            sculptures={activeSculptures}
                            isLandOwner={isLandOwner}
                            getCurrentCameraAngle={
                              mapDimensionMode === '3d'
                                ? () => {
                                    const vp = sharedViewportRef.current;
                                    const has3dPose =
                                      vp &&
                                      ((vp.bearing !== null &&
                                        vp.bearing !== undefined &&
                                        Number.isFinite(Number(vp.bearing))) ||
                                        (vp.pitch !== null &&
                                          vp.pitch !== undefined &&
                                          Number.isFinite(Number(vp.pitch))));
                                    return mapViewportToOgCameraAngle(
                                      has3dPose ? vp : { bearing: -34, pitch: 60 },
                                      activeParcel
                                    );
                                  }
                                : null
                            }
                            onOgSettingsUpdated={(updated) => {
                              if (!updated) return;
                              const mergedParcel = {
                                ...activeParcel,
                                ogImageMode: updated.ogImageMode,
                                ogCustomImageUrl: updated.ogCustomImageUrl,
                                ogPreviewImageUrl: updated.ogPreviewImageUrl,
                                ogPreviewSig: updated.ogPreviewSig,
                                ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt,
                                settings: {
                                  ...(activeParcel.settings || {}),
                                  ogImageMode: updated.ogImageMode,
                                  ogCustomImageUrl: updated.ogCustomImageUrl,
                                  ogPreviewImageUrl: updated.ogPreviewImageUrl,
                                  ogPreviewSig: updated.ogPreviewSig,
                                  ogPreviewUpdatedAt: updated.ogPreviewUpdatedAt
                                }
                              };
                              setLocalParcel(mergedParcel);
                              onPlotUpdated?.({ parcel: mergedParcel, sculptures: activeSculptures });
                            }}
                            onStatusMessage={(msg) => flashStatus(msg)}
                          />
                        </div>
                      </details>

                      {/* Signed-out prompt explaining what signing in unlocks on this shared land view */}
                      {!user && onRequestLogin && (
                        <div
                          className="card sculpture-guest-signin-bar plot-guest-signin-bar"
                          data-testid="plot-guest-signin-bar"
                        >
                          <div className="sculpture-guest-signin-copy">
                            <strong>
                              <XeroIcon emoji="🔐" size={14} /> Sign in to contribute &amp; interact
                            </strong>
                            <span>
                              Sign in to add 3D models, join Land Chat, or customize and manage lands you own.
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            onClick={onRequestLogin}
                          >
                            Sign In
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  <ScrollEdgeFade position="bottom" visible={detailsBodyScroll.edges.bottom} />
                </div>
              )}
            </div>
          )}
        </>
      )}

      {labelDeleteTarget && (
        <DeleteArtworkConfirmModal
          sculpture={labelDeleteTarget}
          landName={landDisplayName}
          busy={labelDeleteBusy}
          error={labelDeleteError}
          onConfirm={handleConfirmLabelDeleteArtwork}
          onCancel={() => {
            if (!labelDeleteBusy) {
              setLabelDeleteTarget(null);
              setLabelDeleteError('');
            }
          }}
        />
      )}
      {qrPopupParcel && (
        <LandQrCodePopover parcel={qrPopupParcel} onClose={() => setQrPopupParcel(null)} />
      )}
    </div>
  );
}
