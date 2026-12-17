import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { BrowserProvider, Contract } from 'ethers';
import xeroemoji from 'xeroemoji';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { HUMAN_MAX_DRAW_SPAN_METERS } from '../../../shared/constants.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  buildPlacementItemFromSculpture,
  computeAutoResolvePlacement,
  computeItemLocalBox,
  computeMaxFeasibleScale,
  computeMaxScaleForParcel,
  computeRotatedBoxDimensions,
  extractSculptureBaseDimensions,
  extractSculptureRotation,
  extractSculptureScale,
  MIN_ARTWORK_SCALE,
  resolveParcelVolumeForPlacement,
  resolveSculpturePlacement,
  tiltToDegrees
} from '../../../shared/sculpturePlacement.mjs';
import {
  buildTransferAuthMessage,
  ERC721_TRANSFER_ABI
} from '../../../shared/transferMessage.mjs';
import { api, API_BASE, resolveApiUrl } from '../utils/api.js';
import { registerSpacebarMapPan } from '../utils/spacebarMapPan.js';
import {
  isLandOwnedByUser,
  isLandPubliclyAddable,
  resolveLandCoords
} from '../utils/landMapHelpers.js';
import { resolveMiniMapLandBoundary } from '../utils/landPreviewHelpers.js';
import { buildConcisePlacementIssue } from '../utils/modelPlacementGate.js';
import { getLeafletTileConfig, useMapTheme } from '../utils/mapTheme.js';
import {
  decryptPinnedIpfsBatch,
  encryptPinnedIpfsBatch,
  getOrCreateDeviceIdentity
} from '../utils/chatCrypto.js';
import { getSculptureChainLinks } from '../utils/chainLinks.js';
import {
  buildApprovalToastCopyActions,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved
} from '../utils/pendingRequestSync.js';
import {
  computeMobileStageCollapse,
  shouldShowModelView3dMap
} from '../utils/sculpturePanelHelpers.js';
import { composeCenteredLogoOgPng } from '../utils/ogShareComposer.js';
import {
  hasLive3dThumbnailGeometry,
  renderSculptureOgSnapshot,
  renderSculptureThumbnail
} from '../utils/sculptureThumbnailRenderer.js';
import { buildPropertyOwnerPrompt } from '../../../shared/landSignatureMessage.mjs';
import {
  resolveAuthorHandleForStorage,
  resolveSafeUserAvatar
} from '../../../shared/userDisplay.mjs';
import {
  formatDimensionTriple,
  formatDistance,
  formatOffsetTriple,
  formatSculptureDimensionTriple,
  formatShortLength,
  getLengthUnitSuffix,
  metersToUnitLength,
  unitLengthToMeters,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { isWithinDirectionsRange } from '../utils/landDirectionsQr.js';
import { isMobileDevice } from '../utils/device.js';
import {
  isDeleteKeyEvent,
  isTextEditingKeyboardTarget
} from '../utils/draftLandHistory.js';
import { GHOST_SELECT_VIEWPORT_AREA_FRACTION } from '../utils/isometricCameraFraming.js';
import {
  applySculptureRedo,
  applySculptureUndo,
  canUserModifySiblingSculpture,
  createSculptureEditSnapshot,
  createSnapshotFromSculpture,
  hasUnsavedSculptureEdits,
  pushSculptureUndoSnapshot
} from '../utils/sculptureEditHistory.js';
import { resolvePublishedShareTarget } from '../utils/publishedShareHelpers.js';
import { GlobalNotificationBell } from './NotificationCenter.jsx';
import InfoTip from './InfoTip.jsx';
import {
  DEFAULT_MODEL_SPLIT_RATIO,
  MAX_MODEL_SPLIT_RATIO,
  MIN_MODEL_SPLIT_RATIO,
  MODEL_SPLIT_KEYBOARD_STEP,
  clampModelSplitRatio,
  computeModelSplitFromPointerY,
  loadSavedModelSplitRatio,
  saveModelSplitRatio
} from '../utils/stageSplitRatio.js';
import SculptureViewer3D from './SculptureViewer3D.jsx';
import DeleteArtworkConfirmModal from './DeleteArtworkConfirmModal.jsx';
import MobileIsometricMap from './studio/MobileIsometricMap.jsx';
import InstagramStoryShareModal from './studio/InstagramStoryShareModal.jsx';
import PublishQrShareModal from './studio/PublishQrShareModal.jsx';
import InlineIdentityPanel from './sculpture/InlineIdentityPanel.jsx';
import SculptureOverviewPanel from './sculpture/SculptureOverviewPanel.jsx';
import SculptureMetadataPanel from './sculpture/SculptureMetadataPanel.jsx';
import SculptureTransferPanel from './sculpture/SculptureTransferPanel.jsx';
import PrimitivesPanel from './PrimitivesPanel.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import BarcodeIcon from './BarcodeIcon.jsx';
import InstagramIcon from './InstagramIcon.jsx';
import ShareIcon from './ShareIcon.jsx';
import XLogoIcon from './XLogoIcon.jsx';
import { openShareHub } from '../utils/shareHistory.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls, useDesktopWindow } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';

async function switchOrAddRobinhoodNetwork(eth, chainInfo) {
  const chainIdNum = Number(chainInfo?.chainId || 46630);
  const chainHex = `0x${chainIdNum.toString(16)}`;
  try {
    await eth.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainHex }]
    });
  } catch (err) {
    if (err?.code === 4902 && chainInfo?.rpcUrl) {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: chainHex,
            chainName: chainInfo.name || 'Robinhood Chain Testnet',
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [chainInfo.rpcUrl],
            blockExplorerUrls: chainInfo.explorer ? [chainInfo.explorer] : []
          }
        ]
      });
    } else {
      throw err;
    }
  }
}

const EMPTY_PARCELS = [];
const EMPTY_SCULPTURES = [];

function formatPendingExpiry(expiresAt) {
  if (!expiresAt) return '';
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs)) return '';
  if (diffMs <= 0) return 'expired';
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m left`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h left`;
  return `${Math.round(hrs / 24)}d left`;
}

export default function SculptureModal({
  sculpture: initialSculpture,
  user,
  config,
  userLocation = null,
  allParcels = EMPTY_PARCELS,
  allSculptures = EMPTY_SCULPTURES,
  onSculptureUpdated,
  onSculptureDeleted = null,
  onSelectParcel = null,
  onSelectSculpture = null,
  onModifyInCanvas = null,
  onOpenLandManagement = null,
  onOpenAddLandItem = null,
  onRequestLogin = null,
  onApprovePending = null,
  onRejectPending = null,
  pendingApprovalBusy = false,
  pendingApprovalError = null,
  isMobile = false,
  onClose
}) {
  const desktopWin = useDesktopWindow();
  const desktopWinMinimizedRef = useRef(false);
  desktopWinMinimizedRef.current = Boolean(desktopWin?.isMinimized);
  const [sculpture, setSculpture] = useState(initialSculpture);
  const isPendingPreview = Boolean(sculpture?.isPendingPreview);
  const [localPendingBusy, setLocalPendingBusy] = useState(false);
  const [localPendingAction, setLocalPendingAction] = useState(''); // 'approve' | 'autofit' | 'reject' | ''
  const [localPendingError, setLocalPendingError] = useState(null);
  const [previewViewMode, setPreviewViewMode] = useState('isometric'); // 'isometric' | 'land'
  const [previewSpin, setPreviewSpin] = useState(false);
  const [previewResetTick, setPreviewResetTick] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024
  );
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Privacy-safe object inspection view & dwell-time telemetry for Phase 2 object intelligence
  const inspectedSculptureId = !isPendingPreview ? sculpture?.id || '' : '';
  const inspectedParcelId = sculpture?.parcelId || '';
  useEffect(() => {
    if (!inspectedSculptureId || typeof document === 'undefined') return undefined;
    const openedAtMs = Date.now();
    api
      .recordEntityEngagement({
        entityType: 'sculpture',
        entityId: inspectedSculptureId,
        parcelId: inspectedParcelId,
        eventKind: 'view'
      })
      .catch(() => {});
    let flushed = false;
    const flushDwell = () => {
      if (flushed) return;
      flushed = true;
      const elapsedSec = Math.min(600, (Date.now() - openedAtMs) / 1000);
      if (elapsedSec >= 1) {
        api
          .recordEntityEngagement({
            entityType: 'sculpture',
            entityId: inspectedSculptureId,
            parcelId: inspectedParcelId,
            eventKind: 'interact',
            dwellDeltaSec: Math.round(elapsedSec * 10) / 10,
            useBeacon: true
          })
          .catch(() => {});
      }
    };
    window.addEventListener('pagehide', flushDwell);
    return () => {
      window.removeEventListener('pagehide', flushDwell);
      flushDwell();
    };
  }, [inspectedParcelId, inspectedSculptureId]);
  const scFallbackCoords =
    Number.isFinite(Number(sculpture?.lat)) && Number.isFinite(Number(sculpture?.lng))
      ? { lat: Number(sculpture.lat), lng: Number(sculpture.lng) }
      : null;
  const { unitSystem } = useMeasurementUnits(userLocation, scFallbackCoords);
  const lengthUnit = getLengthUnitSuffix(unitSystem);
  const moveSliderStep = unitSystem === 'imperial' ? 0.25 : 0.1;
  const landMapHostRef = useRef(null);
  const [landMapMountEpoch, setLandMapMountEpoch] = useState(0);
  const setLandMapHostRef = useCallback((node) => {
    if (landMapHostRef.current !== node) {
      landMapHostRef.current = node;
      setLandMapMountEpoch((epoch) => epoch + 1);
    }
  }, []);
  const [busyAction, setBusyAction] = useState('');
  const [nftNotice, setNftNotice] = useState('');
  const [nftError, setNftError] = useState('');
  const [transferError, setTransferError] = useState('');
  const [lastSentTransfer, setLastSentTransfer] = useState(null);
  const [editTitle, setEditTitle] = useState(initialSculpture?.title || '');
  const [editDesc, setEditDesc] = useState(initialSculpture?.description || '');
  const [editOffset, setEditOffset] = useState(() => {
    const rot = extractSculptureRotation(initialSculpture);
    return {
      dx: Number(initialSculpture?.anchorOffset?.dx || 0),
      dy: Number(initialSculpture?.anchorOffset?.dy || 0),
      dz: Number(initialSculpture?.anchorOffset?.dz || 0),
      yaw: rot.yaw,
      pitch: rot.pitch,
      roll: rot.roll
    };
  });
  const [editScale, setEditScale] = useState(() => extractSculptureScale(initialSculpture));
  const [savedBaseline, setSavedBaseline] = useState(() =>
    createSnapshotFromSculpture(initialSculpture)
  );
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [switchingSiblingId, setSwitchingSiblingId] = useState('');
  const historyBySculptureRef = useRef(new Map());
  const activeSculptureIdRef = useRef(initialSculpture?.id || '');
  const activeGestureRef = useRef('');
  const coalesceGroupRef = useRef({ key: '', ts: 0 });
  const undoStackRef = useRef(undoStack);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef(redoStack);
  redoStackRef.current = redoStack;
  const currentEditSnapshot = useMemo(
    () =>
      createSculptureEditSnapshot({
        title: editTitle,
        description: editDesc,
        scale: editScale,
        offset: editOffset
      }),
    [editDesc, editOffset, editScale, editTitle]
  );
  const currentEditSnapshotRef = useRef(currentEditSnapshot);
  currentEditSnapshotRef.current = currentEditSnapshot;
  const hasUnsavedChanges = useMemo(
    () => !isPendingPreview && hasUnsavedSculptureEdits(currentEditSnapshot, savedBaseline),
    [currentEditSnapshot, isPendingPreview, savedBaseline]
  );
  const hasUnsavedChangesRef = useRef(hasUnsavedChanges);
  hasUnsavedChangesRef.current = hasUnsavedChanges;

  const [measuredBaseDims, setMeasuredBaseDims] = useState(null);
  const [parcelDetail, setParcelDetail] = useState(null);
  const [parcelSculptures, setParcelSculptures] = useState([]);
  // Modify panel starts closed up; opens when user clicks the 3D model, drags a gizmo, or expands it
  const [studioOpen, setStudioOpen] = useState(false);
  const [metadataOpenTick, setMetadataOpenTick] = useState(0);
  const [transferOpenTick, setTransferOpenTick] = useState(0);
  const [pendingAutoResolveMove, setPendingAutoResolveMove] = useState(null);
  const [ownerControlsOpen, setOwnerControlsOpen] = useState(false);
  const [showLandBoundsPreview, setShowLandBoundsPreview] = useState(true);
  const [showGizmoHandles, setShowGizmoHandles] = useState(true);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [studioCameraFocus, setStudioCameraFocus] = useState('model'); // 'model' | 'land'
  const [ghostFocusedSculptureId, setGhostFocusedSculptureId] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [deleteConfirmModalOpen, setDeleteConfirmModalOpen] = useState(false);
  const [shareQrOpen, setShareQrOpen] = useState(false);
  const [shareInstaOpen, setShareInstaOpen] = useState(false);
  const modalCardRef = useRef(null);
  const mobileTopbarRef = useRef(null);
  const studioPanelRef = useRef(null);
  const scrollBodyRef = useRef(null);
  const stageShellRef = useRef(null);
  const [modelSplitRatio, setModelSplitRatio] = useState(() => loadSavedModelSplitRatio());
  const [isResizingStageSplit, setIsResizingStageSplit] = useState(false);
  const modelSplitRatioRef = useRef(modelSplitRatio);
  modelSplitRatioRef.current = modelSplitRatio;
  const splitDragCleanupRef = useRef(null);

  useEffect(
    () => () => {
      splitDragCleanupRef.current?.();
      splitDragCleanupRef.current = null;
    },
    []
  );

  const notifyStageSplitResize = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      try {
        window.dispatchEvent(new window.Event('resize'));
      } catch {
        // Ignore in restricted environments
      }
    });
  }, []);

  const handleStageSplitReset = useCallback(() => {
    const next = saveModelSplitRatio(DEFAULT_MODEL_SPLIT_RATIO);
    setModelSplitRatio(next);
    notifyStageSplitResize();
  }, [notifyStageSplitResize]);

  const handleStageSplitKeyDown = useCallback(
    (e) => {
      let next = null;
      if (e.key === 'ArrowUp') {
        next = clampModelSplitRatio(modelSplitRatioRef.current - MODEL_SPLIT_KEYBOARD_STEP);
      } else if (e.key === 'ArrowDown') {
        next = clampModelSplitRatio(modelSplitRatioRef.current + MODEL_SPLIT_KEYBOARD_STEP);
      } else if (e.key === 'Home') {
        next = DEFAULT_MODEL_SPLIT_RATIO;
      }
      if (next == null) return;
      e.preventDefault();
      e.stopPropagation();
      setModelSplitRatio(saveModelSplitRatio(next));
      notifyStageSplitResize();
    },
    [notifyStageSplitResize]
  );

  const handleStageSplitPointerDown = useCallback(
    (e) => {
      if (e.button != null && e.button !== 0) return;
      const shellEl = stageShellRef.current;
      if (!shellEl) return;
      e.preventDefault();
      e.stopPropagation();
      splitDragCleanupRef.current?.();
      const rect = shellEl.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;

      const handleEl = e.currentTarget;
      const pointerId = e.pointerId;
      try {
        if (pointerId != null && typeof handleEl?.setPointerCapture === 'function') {
          handleEl.setPointerCapture(pointerId);
        }
      } catch {
        // Ignore capture errors in synthetic events
      }

      setIsResizingStageSplit(true);
      let latestRatio = modelSplitRatioRef.current;

      const applyClientY = (clientY) => {
        if (!Number.isFinite(Number(clientY))) return;
        const liveRect = stageShellRef.current?.getBoundingClientRect() || rect;
        const next = computeModelSplitFromPointerY({
          clientY,
          containerTop: liveRect.top,
          containerHeight: liveRect.height
        });
        latestRatio = next;
        setModelSplitRatio(next);
      };

      const onMove = (ev) => {
        ev.preventDefault?.();
        applyClientY(ev.clientY);
      };

      const finish = () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', finish);
          window.removeEventListener('pointercancel', finish);
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', finish);
        }
        try {
          if (pointerId != null && typeof handleEl?.releasePointerCapture === 'function') {
            handleEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore release errors
        }
        splitDragCleanupRef.current = null;
        setIsResizingStageSplit(false);
        saveModelSplitRatio(latestRatio);
        notifyStageSplitResize();
      };

      splitDragCleanupRef.current = finish;
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', finish);
      }
    },
    [notifyStageSplitResize]
  );
  const [mobileScrollTop, setMobileScrollTop] = useState(0);
  const [activeMobileSection, setActiveMobileSection] = useState('3d');
  const identityModelNameInputRef = useRef(null);
  const [parcelFrozen, setParcelFrozen] = useState(Boolean(initialSculpture?.parcelFrozen));
  const [landCustomName, setLandCustomName] = useState(initialSculpture?.parcelName || '');
  const [landCurationNote, setLandCurationNote] = useState('');
  const [savedLandBaseline, setSavedLandBaseline] = useState({
    name: initialSculpture?.parcelName || '',
    desc: ''
  });
  const [propBusy, setPropBusy] = useState('');
  const [propNotice, setPropNotice] = useState('');
  const [propError, setPropError] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const [modalPins, setModalPins] = useState([]);
  const [pinDraftText, setPinDraftText] = useState('');
  const [editModalPinId, setEditModalPinId] = useState('');
  const [editModalPinText, setEditModalPinText] = useState('');
  const [pinBatchInfo, setPinBatchInfo] = useState(initialSculpture?.pinSummary || null);

  const loadSculptureIntoEditor = useCallback((nextSc, { preserveHistory = false } = {}) => {
    if (!nextSc) return;
    activeSculptureIdRef.current = nextSc.id || '';
    activeGestureRef.current = '';
    coalesceGroupRef.current = { key: '', ts: 0 };
    const snap = createSnapshotFromSculpture(nextSc);
    currentEditSnapshotRef.current = snap;
    setSculpture(nextSc);
    setEditTitle(snap.title);
    setEditDesc(snap.description);
    setEditOffset(snap.offset);
    setEditScale(snap.scale);
    setSavedBaseline(snap);
    if (preserveHistory && nextSc.id && historyBySculptureRef.current.has(nextSc.id)) {
      const savedHist = historyBySculptureRef.current.get(nextSc.id);
      setUndoStack(savedHist.undoStack || []);
      setRedoStack(savedHist.redoStack || []);
    } else {
      setUndoStack([]);
      setRedoStack([]);
    }
    setMeasuredBaseDims(null);
    setPendingAutoResolveMove(null);
    setConfirmRemove(false);
    setParcelFrozen(Boolean(nextSc.parcelFrozen));
    setLandCustomName((prev) => nextSc.parcelName || prev || '');
    setNftNotice('');
    setNftError('');
    setTransferError('');
    setLastSentTransfer(null);
    setPromptCopied(false);
    setModalPins([]);
    setPinDraftText('');
    setEditModalPinId('');
    setPinBatchInfo(nextSc.pinSummary || null);
    setLocalPendingBusy(false);
    setLocalPendingAction('');
    setLocalPendingError(null);
  }, []);

  const initialScId = initialSculpture?.id || '';
  const initialScPending = Boolean(initialSculpture?.isPendingPreview);
  const lastSyncedInitialRef = useRef({ id: '', pending: false });

  useEffect(() => {
    if (!initialSculpture) return undefined;
    const isSameActiveLiveSwitch =
      Boolean(initialScId) &&
      activeSculptureIdRef.current === initialScId &&
      lastSyncedInitialRef.current.id === initialScId &&
      lastSyncedInitialRef.current.pending === initialScPending;
    if (isSameActiveLiveSwitch) {
      return undefined;
    }
    const isAlreadyLoadedLive =
      Boolean(initialScId) &&
      activeSculptureIdRef.current === initialScId &&
      !initialScPending;
    lastSyncedInitialRef.current = { id: initialScId, pending: initialScPending };

    if (!isAlreadyLoadedLive) {
      loadSculptureIntoEditor(initialSculpture, { preserveHistory: false });
      setPropNotice('');
      setPropError('');
    }
    if (!initialScId || initialScPending) return undefined;
    let cancelled = false;
    api
      .getSculpture(initialScId)
      .then((res) => {
        if (cancelled || !res?.sculpture) return;
        if (activeSculptureIdRef.current !== initialScId) return;
        setSculpture((prev) => (prev?.id === initialScId ? { ...prev, ...res.sculpture } : res.sculpture));
        const fetchedSnap = createSnapshotFromSculpture(res.sculpture);
        setSavedBaseline(fetchedSnap);
        if (!hasUnsavedChangesRef.current) {
          currentEditSnapshotRef.current = fetchedSnap;
          setEditTitle(fetchedSnap.title);
          setEditDesc(fetchedSnap.description);
          setEditOffset(fetchedSnap.offset);
          setEditScale(fetchedSnap.scale);
        }
        setParcelFrozen(Boolean(res.sculpture.parcelFrozen));
        if (res.sculpture.parcelName !== undefined) {
          setLandCustomName(res.sculpture.parcelName || '');
        }
        if (res.sculpture.pinSummary) {
          setPinBatchInfo(res.sculpture.pinSummary);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialScId, initialScPending, initialSculpture, loadSculptureIntoEditor, user?.id]);

  // Load parent Land 3D volume + sibling artworks for live bounds & non-intersecting push preview
  const scParcelId = sculpture?.parcelId || '';
  useEffect(() => {
    if (!scParcelId) {
      setParcelDetail(null);
      setParcelSculptures([]);
      return undefined;
    }
    let cancelled = false;
    api
      .getLandDetail(scParcelId)
      .then((res) => {
        if (cancelled) return;
        if (res?.parcel) {
          setParcelDetail(res.parcel);
          const resolvedName =
            res.parcel.customName ||
            resolveLandDisplayName(res.parcel, { defaultName: '' });
          const resolvedNote = String(res.parcel.description || res.parcel.curationNote || '').trim();
          setSavedLandBaseline({ name: resolvedName || '', desc: resolvedNote });
          setLandCustomName((prev) => prev || resolvedName || '');
          setLandCurationNote((prev) => prev || resolvedNote);
          if (res.parcel.frozen !== undefined) {
            setParcelFrozen(Boolean(res.parcel.frozen));
          }
        }
        if (Array.isArray(res?.sculptures)) {
          setParcelSculptures(res.sculptures);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scParcelId, user?.id]);

  const scMapId = sculpture?.id;
  const scMapLat = sculpture?.lat;
  const scMapLng = sculpture?.lng;
  const miniMapBoundary = useMemo(
    () =>
      resolveMiniMapLandBoundary({
        parcelDetail,
        allParcels,
        sculpture
      }),
    [parcelDetail, allParcels, sculpture]
  );
  const scLandDisplayName = resolveLandDisplayName(
    {
      customName: landCustomName || parcelDetail?.customName || sculpture?.parcelName || '',
      displayName: parcelDetail?.displayName || sculpture?.landDisplayName || '',
      firstSculptureTitle: sculpture?.title || '',
      placeName: sculpture?.placeName || ''
    },
    { defaultName: 'Land' }
  );

  // Live 3D land bounds & non-intersecting collision-push solver state
  const placementVolume = useMemo(
    () => resolveParcelVolumeForPlacement({ parcel: parcelDetail, sculpture }),
    [parcelDetail, sculpture]
  );

  const effectiveBaseDims = useMemo(
    () => extractSculptureBaseDimensions(sculpture, measuredBaseDims),
    [sculpture, measuredBaseDims]
  );

  const mergedParcelSculptures = useMemo(() => {
    const pid = String(scParcelId || '').toUpperCase();
    const byId = new Map();
    if (pid && Array.isArray(allSculptures)) {
      for (const sc of allSculptures) {
        if (!sc?.id || sc.hidden) continue;
        if (String(sc.parcelId || '').toUpperCase() !== pid) continue;
        byId.set(sc.id, sc);
      }
    }
    for (const sc of parcelSculptures || []) {
      if (!sc?.id) continue;
      if (sc.hidden) {
        byId.delete(sc.id);
        continue;
      }
      const prev = byId.get(sc.id);
      byId.set(sc.id, prev ? { ...prev, ...sc } : sc);
    }
    if (sculpture?.id && !sculpture.hidden) {
      const prev = byId.get(sculpture.id);
      byId.set(sculpture.id, prev ? { ...prev, ...sculpture } : sculpture);
    }
    return Array.from(byId.values());
  }, [allSculptures, parcelSculptures, scParcelId, sculpture]);

  const publishedArtReceipt = useMemo(() => {
    if (!sculpture?.id) return null;
    const ordered = [...mergedParcelSculptures].sort((a, b) => {
      const ta = Date.parse(a?.createdAt || '') || 0;
      const tb = Date.parse(b?.createdAt || '') || 0;
      if (ta !== tb) return ta - tb;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    const isFirstOnLand = ordered.length <= 1 || ordered[0]?.id === sculpture.id;
    const effectiveCount = isFirstOnLand ? 1 : Math.max(2, ordered.length);
    return {
      sculpture,
      mint: sculpture.chain || null,
      ipfs: sculpture.ipfs || null,
      addedToExistingLand: !isFirstOnLand,
      mintedNewLand: isFirstOnLand,
      parcelSculptureCount: effectiveCount,
      landDisplayName: scLandDisplayName
    };
  }, [mergedParcelSculptures, scLandDisplayName, sculpture]);

  const publishedArtShareTarget = useMemo(
    () => (publishedArtReceipt ? resolvePublishedShareTarget(publishedArtReceipt) : null),
    [publishedArtReceipt]
  );

  useEffect(() => {
    setShareQrOpen(false);
    setShareInstaOpen(false);
  }, [sculpture?.id]);

  const placementItems = useMemo(() => {
    if (!sculpture?.id) return [];
    const byId = new Map();
    for (const sc of mergedParcelSculptures) {
      if (!sc?.id || sc.hidden) continue;
      byId.set(sc.id, sc);
    }
    byId.set(sculpture.id, sculpture);
    return Array.from(byId.values()).map((sc) =>
      buildPlacementItemFromSculpture(
        sc,
        placementVolume,
        sc.id === sculpture.id ? effectiveBaseDims : null
      )
    );
  }, [effectiveBaseDims, mergedParcelSculptures, placementVolume, sculpture]);

  const targetBaseItem = useMemo(
    () => placementItems.find((it) => it.id === sculpture?.id) || null,
    [placementItems, sculpture?.id]
  );

  const livePlacement = useMemo(() => {
    if (!sculpture?.id || placementItems.length === 0) return null;
    return resolveSculpturePlacement({
      parcelVolume: placementVolume,
      targetId: sculpture.id,
      targetTransform: {
        dx: Number(editOffset.dx || 0),
        dy: Math.max(0, Number(editOffset.dy || 0)),
        dz: Number(editOffset.dz || 0),
        yaw: Number(editOffset.yaw || 0),
        pitch: tiltToDegrees(editOffset.pitch || 0),
        roll: tiltToDegrees(editOffset.roll || 0),
        scale: Number(editScale || 1)
      },
      items: placementItems
    });
  }, [editOffset, editScale, placementItems, placementVolume, sculpture?.id]);

  const maxScaleForLand = useMemo(() => {
    if (!targetBaseItem) return 10;
    const landCap = computeMaxScaleForParcel(
      {
        ...targetBaseItem,
        yaw: Number(editOffset.yaw || 0),
        pitch: tiltToDegrees(editOffset.pitch || 0),
        roll: tiltToDegrees(editOffset.roll || 0)
      },
      placementVolume
    );
    if (sculpture?.modelType === 'custom-3d') return landCap;
    const unitRot = computeRotatedBoxDimensions({
      width: Number(targetBaseItem.baseWidth || 0.05),
      height: Number(targetBaseItem.baseHeight || 0.05),
      depth: Number(targetBaseItem.baseDepth || 0.05),
      yaw: Number(editOffset.yaw || 0),
      pitch: tiltToDegrees(editOffset.pitch || 0),
      roll: tiltToDegrees(editOffset.roll || 0),
      scale: 1
    });
    const effW = Math.max(0.01, unitRot.effW);
    const effD = Math.max(0.01, unitRot.effD);
    const humanCap = Math.min(
      HUMAN_MAX_DRAW_SPAN_METERS / effW,
      HUMAN_MAX_DRAW_SPAN_METERS / effD
    );
    return Math.max(MIN_ARTWORK_SCALE, Math.min(landCap, Math.floor(humanCap * 1000) / 1000));
  }, [editOffset.pitch, editOffset.roll, editOffset.yaw, placementVolume, sculpture?.modelType, targetBaseItem]);

  const maxSafeScale = useMemo(() => {
    if (!sculpture?.id || placementItems.length === 0) return maxScaleForLand;
    const feasible = computeMaxFeasibleScale({
      parcelVolume: placementVolume,
      targetId: sculpture.id,
      targetTransform: {
        dx: Number(editOffset.dx || 0),
        dy: Math.max(0, Number(editOffset.dy || 0)),
        dz: Number(editOffset.dz || 0),
        yaw: Number(editOffset.yaw || 0),
        pitch: tiltToDegrees(editOffset.pitch || 0),
        roll: tiltToDegrees(editOffset.roll || 0)
      },
      items: placementItems
    });
    return Math.min(feasible, maxScaleForLand);
  }, [editOffset, maxScaleForLand, placementItems, placementVolume, sculpture?.id]);

  const candidateOtherLands = useMemo(() => {
    const curPid = String(scParcelId || '').trim().toUpperCase();
    if (!Array.isArray(allParcels) || allParcels.length === 0) return [];
    const curCoords =
      Number.isFinite(Number(sculpture?.lat)) && Number.isFinite(Number(sculpture?.lng))
        ? { lat: Number(sculpture.lat), lng: Number(sculpture.lng) }
        : Number.isFinite(Number(placementVolume?.centerLat)) &&
          Number.isFinite(Number(placementVolume?.centerLng))
        ? { lat: Number(placementVolume.centerLat), lng: Number(placementVolume.centerLng) }
        : null;

    const sculpturesByParcel = new Map();
    if (Array.isArray(allSculptures)) {
      for (const sc of allSculptures) {
        if (!sc?.id || sc.hidden || sc.id === sculpture?.id) continue;
        const pid = String(sc.parcelId || '').trim().toUpperCase();
        if (!pid) continue;
        if (!sculpturesByParcel.has(pid)) sculpturesByParcel.set(pid, []);
        sculpturesByParcel.get(pid).push(sc);
      }
    }

    const candidates = [];
    for (const p of allParcels) {
      const pid = String(p?.parcelId || '').trim().toUpperCase();
      if (!pid || pid === curPid) continue;
      const status = String(p?.stewardStatus || '').toLowerCase();
      if (status === 'expired' || status === 'archived') continue;
      const ownedByUser = isLandOwnedByUser(p, { user });
      const publiclyOpen = isLandPubliclyAddable(p);
      if (!ownedByUser && !publiclyOpen) continue;

      const vol = resolveParcelVolumeForPlacement({ parcel: p });
      const existingRaw = sculpturesByParcel.get(pid) || [];
      const existingItems = existingRaw.map((sc) => buildPlacementItemFromSculpture(sc, vol));
      const coords = resolveLandCoords(p);
      const rawDist =
        curCoords && coords
          ? haversineMeters(curCoords.lat, curCoords.lng, coords.lat, coords.lng)
          : 50000;
      // Prefer the user's own nearby Lands before open public Lands
      const weightedDist = ownedByUser ? rawDist : rawDist + 1000000;
      const landName = resolveLandDisplayName(
        {
          customName: p?.customName || '',
          displayName: p?.displayName || '',
          placeName: p?.placeName || ''
        },
        { defaultName: 'Land' }
      );
      candidates.push({
        parcelId: pid,
        landName,
        volume: vol,
        existingItems,
        distanceMeters: weightedDist
      });
    }
    return candidates;
  }, [allParcels, allSculptures, placementVolume?.centerLat, placementVolume?.centerLng, scParcelId, sculpture?.id, sculpture?.lat, sculpture?.lng, user]);

  const handleMeasuredBounds = useCallback((dims) => {
    if (!dims) return;
    setMeasuredBaseDims((prev) => {
      if (
        prev &&
        Math.abs(prev.width - dims.width) < 0.005 &&
        Math.abs(prev.height - dims.height) < 0.005 &&
        Math.abs(prev.depth - dims.depth) < 0.005
      ) {
        return prev;
      }
      return dims;
    });
  }, []);

  const { mapTheme } = useMapTheme();
  const miniMapRef = useRef(null);
  const miniMapOverlayRef = useRef(null);
  const miniMapFitToLandRef = useRef(null);

  const handleResetOverviewMapOrigin = useCallback(() => {
    miniMapFitToLandRef.current?.();
  }, []);

  const handleResetModelOriginView = useCallback(() => {
    setGhostFocusedSculptureId('');
    setStudioCameraFocus('model');
    setPreviewResetTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const host = landMapHostRef.current;
    const latNum = Number(scMapLat);
    const lngNum = Number(scMapLng);
    if (!host || !scMapId || !Number.isFinite(latNum) || !Number.isFinite(lngNum)) return undefined;

    host.classList.toggle('is-map-light', mapTheme === 'light');
    const map = L.map(host, {
      center: [latNum, lngNum],
      zoom: 19,
      maxZoom: 21,
      zoomControl: false,
      attributionControl: false
    });
    miniMapRef.current = map;

    const tileCfg = getLeafletTileConfig(mapTheme);
    L.tileLayer(tileCfg.url, { ...tileCfg.options, maxNativeZoom: 19, maxZoom: 21 }).addTo(map);

    const overlay = L.layerGroup().addTo(map);
    miniMapOverlayRef.current = overlay;
    const unregisterSpacePan = registerSpacebarMapPan({
      id: 'sculpture-mini-map',
      getContainer: () => host,
      getMap: () => miniMapRef.current,
      kind: 'leaflet'
    });

    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 80);

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        try {
          map.invalidateSize({ animate: false });
        } catch {
          // ignore during teardown
        }
      });
      ro.observe(host);
    }

    return () => {
      clearTimeout(timer);
      ro?.disconnect();
      unregisterSpacePan();
      miniMapOverlayRef.current = null;
      miniMapRef.current = null;
      map.remove();
    };
  }, [scMapId, scMapLat, scMapLng, mapTheme, landMapMountEpoch]);

  // Draw the authoritative oriented land boundary polygon & sculpture pin, fitting cleanly to the land
  useEffect(() => {
    const map = miniMapRef.current;
    const overlay = miniMapOverlayRef.current;
    if (!map || !overlay) return undefined;

    overlay.clearLayers();
    let boundaryLayer = null;
    if (miniMapBoundary.latLngCorners.length >= 4) {
      boundaryLayer = L.polygon(miniMapBoundary.latLngCorners, {
        color: '#ffd166',
        weight: 2.5,
        fillColor: '#00f5d4',
        fillOpacity: 0.24
      })
        .bindTooltip(scLandDisplayName)
        .addTo(overlay);
    }

    if (miniMapBoundary.pinLatLng) {
      const pinUrl = xeroemoji.get('📍')?.svgUrl;
      const pinIcon = L.divIcon({
        className: 'graffiland-map-pin',
        html: pinUrl
          ? `<img src="${pinUrl}" width="26" height="26" style="filter: drop-shadow(0 2px 6px rgba(0,245,212,0.75));" />`
          : '📍',
        iconSize: [26, 26],
        iconAnchor: [13, 24]
      });
      L.marker(miniMapBoundary.pinLatLng, { icon: pinIcon }).addTo(overlay);
    }

    const fitToLand = () => {
      map.invalidateSize();
      if (boundaryLayer && typeof boundaryLayer.getBounds === 'function') {
        const fitBounds = boundaryLayer.getBounds();
        if (miniMapBoundary.pinLatLng && typeof fitBounds.extend === 'function') {
          fitBounds.extend(miniMapBoundary.pinLatLng);
        }
        map.fitBounds(fitBounds, { padding: [26, 26], maxZoom: 20, animate: false });
      } else if (miniMapBoundary.center) {
        map.setView(miniMapBoundary.center, 19, { animate: false });
      }
    };

    miniMapFitToLandRef.current = fitToLand;
    fitToLand();
    const timer = setTimeout(fitToLand, 90);
    return () => {
      clearTimeout(timer);
      if (miniMapFitToLandRef.current === fitToLand) {
        miniMapFitToLandRef.current = null;
      }
    };
  }, [miniMapBoundary, scLandDisplayName, mapTheme, landMapMountEpoch]);

  const pol = sculpture?.proofOfLocation || {};
  const geo = pol.geoInfo || {};
  const sensors = pol.sensors || {};
  const solar = pol.solar || {};
  const elevation = sculpture?.elevation || pol.elevation || {};
  const ownerAddr = sculpture?.recipientAddress || sculpture?.ownerAddress || '';
  const ownerWallets = [
    user?.walletAddress,
    user?.customPayoutAddress,
    user?.activeMintRecipient
  ]
    .filter(Boolean)
    .map((a) => a.toLowerCase());
  const isCreatorOwner = Boolean(
    user?.id && sculpture?.creatorSub && String(sculpture.creatorSub) === String(user.id)
  );
  const isPropertyOwner = Boolean(
    isCreatorOwner || (ownerAddr && ownerWallets.includes(ownerAddr.toLowerCase()))
  );
  const isLandOwner = Boolean(
    sculpture?.viewerIsLandOwner ||
      (user?.id && parcelDetail?.ownerSub && String(parcelDetail.ownerSub) === String(user.id))
  );
  const canModerateLand = Boolean(user && (isPropertyOwner || isLandOwner));
  const isPlatformAdmin = Boolean(user?.isAdmin || user?.is_admin);
  const canRefreshSculptureOg = Boolean(user && (canModerateLand || isPlatformAdmin));
  const isContributor = Boolean(user && !canModerateLand && sculpture?.viewerCanContribute);
  const canModifySculpture = Boolean(user && (canModerateLand || isContributor));
  const sculptureOgUploadedRef = useRef('');
  const viewerSnapshotRef = useRef(null);
  const [refreshingOgPreview, setRefreshingOgPreview] = useState(false);

  const captureAndUploadSculptureOgPreview = useCallback(
    async ({ backfillOnly = false, preferLiveViewport = false, showFeedback = false } = {}) => {
      if (!sculpture?.id || isPendingPreview || !user?.id) return false;
      if (showFeedback) {
        setRefreshingOgPreview(true);
        setPropError('');
      }
      try {
        let rawShot = '';
        if (preferLiveViewport) {
          rawShot = viewerSnapshotRef.current?.() || '';
        }
        if (!rawShot) {
          rawShot = await renderSculptureOgSnapshot(sculpture);
        }
        if (!rawShot) {
          rawShot = await renderSculptureThumbnail(sculpture, { preferLive3d: true });
        }
        if (!rawShot && !preferLiveViewport) {
          rawShot = viewerSnapshotRef.current?.() || '';
        }
        if (!rawShot) {
          if (showFeedback) {
            setPropError('3D preview is still loading — wait a moment and try Refresh 3D Preview again.');
          }
          return false;
        }
        const composed = await composeCenteredLogoOgPng({
          backgroundDataUrl: rawShot,
          mode: 'auto',
          fitMode: 'contain',
          sculpture
        });
        if (!composed) {
          if (showFeedback) {
            setPropError('Could not compose 3D social preview image.');
          }
          return false;
        }
        const uploadPayload = {
          previewDataUrl: composed,
          ...(backfillOnly ? { backfillOnly: true } : {})
        };
        const res = await api.uploadSculptureOgPreview(sculpture.id, uploadPayload);
        const nextOgUrl = String(res?.ogPreviewUrl || '').trim();
        if (nextOgUrl) {
          setSculpture((prev) =>
            prev && prev.id === sculpture.id ? { ...prev, ogPreviewUrl: nextOgUrl } : prev
          );
          onSculptureUpdated?.({ ...sculpture, ogPreviewUrl: nextOgUrl }, { keepActiveSelection: true });
        }
        if (showFeedback) {
          setPropNotice('3D social preview updated! Signal, X & iMessage links will now show this view.');
        }
        return true;
      } catch (err) {
        if (showFeedback) {
          const msg = String(err?.message || '');
          if (err?.status === 409 || /duplicate|already uploaded/i.test(msg)) {
            setPropNotice('3D social preview is already up to date.');
          } else {
            setPropError(msg || 'Could not update 3D social preview.');
          }
        }
        return false;
      } finally {
        if (showFeedback) {
          setRefreshingOgPreview(false);
        }
      }
    },
    [isPendingPreview, onSculptureUpdated, sculpture, user?.id]
  );

  const handleRefreshSculptureOgPreview = useCallback(() => {
    if (refreshingOgPreview || !canRefreshSculptureOg) return;
    captureAndUploadSculptureOgPreview({
      backfillOnly: false,
      preferLiveViewport: true,
      showFeedback: true
    });
  }, [canRefreshSculptureOg, captureAndUploadSculptureOgPreview, refreshingOgPreview]);

  // Automatic 3D OG preview backfill & owner v2 upgrade:
  // - Any signed-in user backfills a missing OG preview once (`backfillOnly: !canRefreshSculptureOg`).
  // - Sculpture/land owners & admins also silently upgrade legacy pre-v2 centered-logo previews
  //   (`sc-og-<id>` without `-v2-`) to the clean best-angled header layout.
  useEffect(() => {
    const existingOgUrl = String(sculpture?.ogPreviewUrl || '').trim();
    const isLegacyV1Preview = Boolean(
      canRefreshSculptureOg &&
        existingOgUrl &&
        /\/sc-og-(?!v2-)/i.test(existingOgUrl)
    );
    if (
      !user?.id ||
      isPendingPreview ||
      !sculpture?.id ||
      sculpture?.hidden ||
      (existingOgUrl && !isLegacyV1Preview) ||
      !hasLive3dThumbnailGeometry(sculpture)
    ) {
      return undefined;
    }
    const syncKey = `${sculpture.id}:${sculpture.currentRev || 1}:${sculpture.customModel?.format || ''}:${
      Array.isArray(sculpture.voxels) ? sculpture.voxels.length : 0
    }:${isLegacyV1Preview ? 'v2up' : 'bf'}`;
    if (sculptureOgUploadedRef.current === syncKey) return undefined;
    sculptureOgUploadedRef.current = syncKey;
    let cancelled = false;
    (async () => {
      try {
        if (cancelled) return;
        await captureAndUploadSculptureOgPreview({
          backfillOnly: !canRefreshSculptureOg,
          preferLiveViewport: false,
          showFeedback: false
        });
      } catch {
        // Non-fatal: server renders dynamic sculpture OG PNG on demand
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canRefreshSculptureOg,
    captureAndUploadSculptureOgPreview,
    isPendingPreview,
    sculpture,
    user?.id
  ]);
  const isEmbeddedOwner = Boolean(
    user?.walletAddress &&
      ownerAddr &&
      user.walletAddress.toLowerCase() === ownerAddr.toLowerCase()
  );

  useEffect(() => {
    if (!isPropertyOwner || !user?.id || !sculpture?.id) return;
    let cancelled = false;
    api
      .getOwnerPinSeal(sculpture.id)
      .then(async (sealRes) => {
        if (cancelled) return;
        if (sealRes.meta) setPinBatchInfo(sealRes.meta);
        if (sealRes.encryptedBatch) {
          const dec = await decryptPinnedIpfsBatch({
            encryptedBatch: sealRes.encryptedBatch,
            parcelSealKeyB64: sealRes.parcelSealKeyB64,
            sculptureId: sculpture.id,
            parcelId: sculpture.parcelId,
            geohash: sculpture.geohash
          });
          if (!cancelled) setModalPins(dec.pins || []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPropertyOwner, sculpture?.geohash, sculpture?.id, sculpture?.parcelId, user?.id]);

  useEffect(() => {
    setPreviewViewMode('isometric');
    setPreviewSpin(false);
    setStudioCameraFocus('model');
    setPreviewResetTick((t) => t + 1);
  }, [initialSculpture?.id]);

  const previewLiveTransform = useMemo(() => {
    if (!isPendingPreview) return null;
    const ao = sculpture?.anchorOffset || {};
    const rot = extractSculptureRotation(sculpture);
    return {
      baseX: Number(targetBaseItem?.baseX || 0),
      baseZ: Number(targetBaseItem?.baseZ || 0),
      dx: Number(ao.dx || 0),
      dy: Math.max(0, Number(ao.dy || 0)),
      dz: Number(ao.dz || 0),
      yaw: Number.isFinite(Number(ao.yaw)) ? Number(ao.yaw) : rot.yaw,
      pitch: Number.isFinite(Number(ao.pitch)) ? tiltToDegrees(ao.pitch) : rot.pitch,
      roll: Number.isFinite(Number(ao.roll)) ? tiltToDegrees(ao.roll) : rot.roll,
      scale: extractSculptureScale(sculpture) || 1
    };
  }, [isPendingPreview, sculpture, targetBaseItem?.baseX, targetBaseItem?.baseZ]);

  const viewerLiveTransform = useMemo(() => {
    const resolved = livePlacement?.ok ? livePlacement.target : null;
    return {
      baseX: Number(targetBaseItem?.baseX || 0),
      baseZ: Number(targetBaseItem?.baseZ || 0),
      dx: resolved ? resolved.dx : Number(editOffset.dx || 0),
      dy: resolved ? resolved.dy : Math.max(0, Number(editOffset.dy || 0)),
      dz: resolved ? resolved.dz : Number(editOffset.dz || 0),
      yaw: resolved ? resolved.yaw : Number(editOffset.yaw || 0),
      pitch: resolved ? resolved.pitch : tiltToDegrees(editOffset.pitch || 0),
      roll: resolved ? resolved.roll : tiltToDegrees(editOffset.roll || 0),
      scale: resolved ? resolved.scale : Number(editScale || 1)
    };
  }, [editOffset, editScale, livePlacement, targetBaseItem?.baseX, targetBaseItem?.baseZ]);

  const viewerSiblingBoxes = useMemo(() => {
    if (!sculpture?.id) return [];
    const byId = new Map();
    for (const sc of mergedParcelSculptures) {
      if (sc?.id) byId.set(sc.id, sc);
    }
    const buildEntry = (it, { box, wasPushed, isColliding }) => {
      const fullSc = byId.get(it.id) || null;
      const canEdit =
        !isPendingPreview &&
        canUserModifySiblingSculpture(fullSc || { id: it.id, parcelId: scParcelId }, {
          user,
          parcelDetail,
          allParcels,
          fallbackContributor: Boolean(isContributor)
        });
      return {
        id: it.id,
        title: it.title || fullSc?.title || 'Artwork',
        sculpture: fullSc,
        box,
        scale: Number(it.scale ?? extractSculptureScale(fullSc) ?? 1),
        yaw: Number(it.yaw ?? 0),
        pitch: Number(it.pitch ?? 0),
        roll: Number(it.roll ?? 0),
        wasPushed,
        isColliding,
        canEdit
      };
    };
    if (livePlacement?.ok && Array.isArray(livePlacement.allItems)) {
      return livePlacement.allItems
        .filter((it) => it.id !== sculpture.id)
        .map((it) =>
          buildEntry(it, {
            box: it.box,
            wasPushed: Boolean(it.wasPushed),
            isColliding: false
          })
        );
    }
    const collidingSet = new Set(livePlacement?.collidingIds || []);
    return placementItems
      .filter((it) => it.id !== sculpture.id)
      .map((it) =>
        buildEntry(it, {
          box: computeItemLocalBox(it),
          wasPushed: false,
          isColliding: collidingSet.has(it.id)
        })
      );
  }, [
    allParcels,
    isContributor,
    isPendingPreview,
    livePlacement,
    mergedParcelSculptures,
    parcelDetail,
    placementItems,
    scParcelId,
    sculpture?.id,
    user
  ]);

  const activeScaleDims = useMemo(() => {
    const s = Math.max(MIN_ARTWORK_SCALE, Number(editScale || 1));
    const rot = computeRotatedBoxDimensions({
      width: effectiveBaseDims.width,
      height: effectiveBaseDims.height,
      depth: effectiveBaseDims.depth,
      yaw: Number(editOffset.yaw || 0),
      pitch: tiltToDegrees(editOffset.pitch || 0),
      roll: tiltToDegrees(editOffset.roll || 0),
      scale: s
    });
    return {
      w: Math.round(rot.effW * 100) / 100,
      h: Math.round(rot.effH * 100) / 100,
      d: Math.round(rot.effD * 100) / 100
    };
  }, [editOffset.pitch, editOffset.roll, editOffset.yaw, editScale, effectiveBaseDims]);

  const modelStatsHeightMetrics = useMemo(() => {
    const savedRot = extractSculptureRotation(sculpture);
    const useLive = Boolean(!isPendingPreview && canModifySculpture);
    const pitchDeg = useLive ? Number(viewerLiveTransform.pitch || 0) : savedRot.pitch;
    const rollDeg = useLive ? Number(viewerLiveTransform.roll || 0) : savedRot.roll;
    const yawDeg = useLive ? Number(editOffset.yaw || 0) : savedRot.yaw;
    const dy = Math.max(
      0,
      Number(useLive ? viewerLiveTransform.dy : sculpture?.anchorOffset?.dy ?? 0) || 0
    );
    const scale = Math.max(
      MIN_ARTWORK_SCALE,
      Number(useLive ? viewerLiveTransform.scale : extractSculptureScale(sculpture) ?? 1) || 1
    );
    const rot = computeRotatedBoxDimensions({
      width: effectiveBaseDims.width,
      height: effectiveBaseDims.height,
      depth: effectiveBaseDims.depth,
      yaw: 0,
      pitch: pitchDeg,
      roll: rollDeg,
      scale
    });
    const isTilted = Math.abs(pitchDeg) > 0.05 || Math.abs(rollDeg) > 0.05;
    return {
      effH: rot.effH,
      dy,
      topH: dy + rot.effH,
      pitchDeg,
      rollDeg,
      yawDeg,
      isTilted
    };
  }, [
    canModifySculpture,
    editOffset.yaw,
    effectiveBaseDims.depth,
    effectiveBaseDims.height,
    effectiveBaseDims.width,
    isPendingPreview,
    sculpture,
    viewerLiveTransform.dy,
    viewerLiveTransform.pitch,
    viewerLiveTransform.roll,
    viewerLiveTransform.scale
  ]);

  const moveRanges = useMemo(() => {
    const halfW = Math.max(0.5, Number(placementVolume.widthMeters || 14) / 2);
    const halfD = Math.max(0.5, Number(placementVolume.depthMeters || 14) / 2);
    const volH = Math.max(1, Number(placementVolume.heightMeters || 18));
    const bx = Number(targetBaseItem?.baseX || 0);
    const bz = Number(targetBaseItem?.baseZ || 0);
    const halfItemW = activeScaleDims.w / 2;
    const halfItemD = activeScaleDims.d / 2;
    const minDx = Math.round((-halfW + halfItemW - bx + 0.02) * 100) / 100;
    const maxDx = Math.round((halfW - halfItemW - bx - 0.02) * 100) / 100;
    const minDz = Math.round((-halfD + halfItemD - bz + 0.02) * 100) / 100;
    const maxDz = Math.round((halfD - halfItemD - bz - 0.02) * 100) / 100;
    const maxDy = Math.max(0, Math.round((volH - activeScaleDims.h - 0.02) * 100) / 100);
    return {
      minDx: Math.min(minDx, maxDx),
      maxDx: Math.max(minDx, maxDx),
      minDz: Math.min(minDz, maxDz),
      maxDz: Math.max(minDz, maxDz),
      maxDy
    };
  }, [activeScaleDims, placementVolume, targetBaseItem?.baseX, targetBaseItem?.baseZ]);

  const recordUndoCheckpoint = useCallback((label = 'Edit', { coalesceKey = '' } = {}) => {
    const now = Date.now();
    if (coalesceKey) {
      if (activeGestureRef.current === coalesceKey) {
        coalesceGroupRef.current = { key: coalesceKey, ts: now };
        return;
      }
      if (
        coalesceGroupRef.current.key === coalesceKey &&
        now - coalesceGroupRef.current.ts < 650
      ) {
        coalesceGroupRef.current = { key: coalesceKey, ts: now };
        return;
      }
      coalesceGroupRef.current = { key: coalesceKey, ts: now };
    } else {
      activeGestureRef.current = '';
      coalesceGroupRef.current = { key: '', ts: 0 };
    }
    const snap = createSculptureEditSnapshot(currentEditSnapshotRef.current);
    setUndoStack((prev) => {
      const next = pushSculptureUndoSnapshot(prev, snap, { label });
      undoStackRef.current = next;
      return next;
    });
    redoStackRef.current = [];
    setRedoStack([]);
  }, []);

  const beginEditGesture = useCallback((gestureKey, label = 'Edit') => {
    const snap = createSculptureEditSnapshot(currentEditSnapshotRef.current);
    activeGestureRef.current = gestureKey;
    coalesceGroupRef.current = { key: gestureKey, ts: Date.now() };
    setUndoStack((prev) => {
      const next = pushSculptureUndoSnapshot(prev, snap, { label });
      undoStackRef.current = next;
      return next;
    });
    redoStackRef.current = [];
    setRedoStack([]);
  }, []);

  const endEditGesture = useCallback(() => {
    activeGestureRef.current = '';
  }, []);

  const handleUndoEdit = useCallback(() => {
    const res = applySculptureUndo(
      undoStackRef.current,
      redoStackRef.current,
      currentEditSnapshotRef.current
    );
    if (!res) return false;
    activeGestureRef.current = '';
    coalesceGroupRef.current = { key: '', ts: 0 };
    currentEditSnapshotRef.current = res.restored;
    undoStackRef.current = res.undoStack;
    redoStackRef.current = res.redoStack;
    setUndoStack(res.undoStack);
    setRedoStack(res.redoStack);
    setEditTitle(res.restored.title);
    setEditDesc(res.restored.description);
    setEditScale(res.restored.scale);
    setEditOffset(res.restored.offset);
    setPendingAutoResolveMove(null);
    setPropError('');
    setPropNotice(`Undid: ${res.label}`);
    return true;
  }, []);

  const handleRedoEdit = useCallback(() => {
    const res = applySculptureRedo(
      undoStackRef.current,
      redoStackRef.current,
      currentEditSnapshotRef.current
    );
    if (!res) return false;
    activeGestureRef.current = '';
    coalesceGroupRef.current = { key: '', ts: 0 };
    currentEditSnapshotRef.current = res.restored;
    undoStackRef.current = res.undoStack;
    redoStackRef.current = res.redoStack;
    setUndoStack(res.undoStack);
    setRedoStack(res.redoStack);
    setEditTitle(res.restored.title);
    setEditDesc(res.restored.description);
    setEditScale(res.restored.scale);
    setEditOffset(res.restored.offset);
    setPendingAutoResolveMove(null);
    setPropError('');
    setPropNotice(`Redid: ${res.label}`);
    return true;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.addEventListener('pointerup', endEditGesture);
    window.addEventListener('blur', endEditGesture);
    return () => {
      window.removeEventListener('pointerup', endEditGesture);
      window.removeEventListener('blur', endEditGesture);
    };
  }, [endEditGesture]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canModifyRef = useRef(canModifySculpture);
  canModifyRef.current = canModifySculpture;
  const canModerateLandRef = useRef(canModerateLand);
  canModerateLandRef.current = canModerateLand;
  const isPendingPreviewRef = useRef(isPendingPreview);
  isPendingPreviewRef.current = isPendingPreview;
  const deleteConfirmModalOpenRef = useRef(deleteConfirmModalOpen);
  deleteConfirmModalOpenRef.current = deleteConfirmModalOpen;
  const hasBlockingSubModalRef = useRef(false);
  hasBlockingSubModalRef.current = Boolean(deleteConfirmModalOpen || shareQrOpen || shareInstaOpen);
  const propBusyRef = useRef(propBusy);
  propBusyRef.current = propBusy;
  const switchingSiblingIdRef = useRef(switchingSiblingId);
  switchingSiblingIdRef.current = switchingSiblingId;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.defaultPrevented || desktopWinMinimizedRef.current) return;
      const key = String(e.key || '').toLowerCase();
      const mod = Boolean(e.metaKey || e.ctrlKey);

      // Escape -> Exit modal immediately WITHOUT saving unsaved edits on the active view
      // (unless DeleteArtworkConfirmModal or an InfoTip is open — let those dismiss first)
      if (!mod && !e.altKey && e.key === 'Escape') {
        if (deleteConfirmModalOpenRef.current) return;
        if (typeof document !== 'undefined' && document.querySelector('[data-info-tip-mode]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }

      if (isPendingPreviewRef.current) return;

      const isTextEntry = isTextEditingKeyboardTarget(e.target);

      // Delete / Backspace -> Open "Are you sure?" confirmation dialog for the selected owned object
      if (isDeleteKeyEvent(e)) {
        if (isTextEntry) return;
        if (!canModerateLandRef.current) return;
        if (hasBlockingSubModalRef.current) return;
        if (propBusyRef.current !== '' || switchingSiblingIdRef.current) return;
        if (
          typeof document !== 'undefined' &&
          document.querySelector('[data-testid="delete-sculpture-confirm-modal"], [role="alertdialog"]')
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setPropError('');
        setDeleteConfirmModalOpen(true);
        return;
      }

      if (!canModifyRef.current) return;

      // Ctrl+Z / Cmd+Z -> Undo sculpture transform/edit
      if (mod && !e.altKey && !e.shiftKey && key === 'z') {
        if (isTextEntry) return;
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          handleUndoEdit();
        }
        return;
      }

      // Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y / Cmd+Y -> Redo sculpture transform/edit
      if (mod && !e.altKey && ((e.shiftKey && key === 'z') || (!e.shiftKey && key === 'y'))) {
        if (isTextEntry) return;
        if (redoStackRef.current.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          handleRedoEdit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedoEdit, handleUndoEdit]);

  if (!sculpture) return null;

  async function saveOwnerPinnedIpfsBatch(nextPins) {
    if (!user?.id || !sculpture?.id) return;
    setPropBusy('pins');
    setPropNotice('');
    setPropError('');
    try {
      const idObj = await getOrCreateDeviceIdentity(user.id);
      const sealRes = await api.getOwnerPinSeal(sculpture.id);
      const encryptedBatch = await encryptPinnedIpfsBatch({
        pins: nextPins,
        sculptureId: sculpture.id,
        parcelId: sculpture.parcelId,
        geohash: sculpture.geohash,
        batchSeq: sealRes.nextBatchSeq,
        parcelSealKeyB64: sealRes.parcelSealKeyB64,
        identity: idObj
      });
      const saved = await api.saveEncryptedPinBatch(sculpture.id, { encryptedBatch });
      if (saved.meta) setPinBatchInfo(saved.meta);
      const dec = await decryptPinnedIpfsBatch({
        encryptedBatch,
        parcelSealKeyB64: sealRes.parcelSealKeyB64,
        sculptureId: sculpture.id,
        parcelId: sculpture.parcelId,
        geohash: sculpture.geohash
      });
      setModalPins(dec.pins || []);
      onSculptureUpdated?.({ ...sculpture, pinSummary: saved.meta });
      setPropNotice(
        `Pinned message v${saved.meta?.batchSeq || sealRes.nextBatchSeq} saved.`
      );
    } catch (err) {
      setPropError(err.message || 'Could not save pinned message');
    } finally {
      setPropBusy('');
    }
  }

  async function persistSculptureChanges({
    silentToast = false,
    keepActiveSelection = false,
    identityOnly = false,
    overrideTransform = null,
    targetParcelId = ''
  } = {}) {
    const effectiveTargetParcelId = String(
      targetParcelId || pendingAutoResolveMove?.parcelId || ''
    )
      .trim()
      .toUpperCase();
    const isMovingLand = Boolean(
      !identityOnly &&
        effectiveTargetParcelId &&
        effectiveTargetParcelId !== String(scParcelId || '').trim().toUpperCase()
    );

    if (!identityOnly && !overrideTransform && !isMovingLand && livePlacement && !livePlacement.ok) {
      setPropError(livePlacement.message || 'Artwork position or scale violates land bounds.');
      return { ok: false, error: livePlacement.message || 'Bounds violation' };
    }
    setPropBusy('save');
    setPropNotice('');
    setPropError('');
    try {
      if (identityOnly) {
        const res = await api.updateSculpture(sculpture.id, {
          title: editTitle,
          description: editDesc
        });
        if (res?.sculpture) {
          const nextTitle = res.sculpture.title ?? editTitle;
          const nextDesc = res.sculpture.description ?? editDesc;
          const merged = { ...sculpture, ...res.sculpture, title: nextTitle, description: nextDesc };
          if (!keepActiveSelection) {
            setSculpture(merged);
            setSavedBaseline((prev) => ({
              ...prev,
              title: String(nextTitle ?? ''),
              description: String(nextDesc ?? '')
            }));
            currentEditSnapshotRef.current = {
              ...currentEditSnapshotRef.current,
              title: String(nextTitle ?? ''),
              description: String(nextDesc ?? '')
            };
            setEditTitle(nextTitle);
            setEditDesc(nextDesc);
          }
          setParcelSculptures((prev) => {
            const baseList = Array.isArray(prev) && prev.length > 0 ? prev : mergedParcelSculptures;
            return baseList.map((item) =>
              item.id === merged.id ? { ...item, title: nextTitle, description: nextDesc } : item
            );
          });
          onSculptureUpdated?.(merged, { keepActiveSelection });
          const savedMsg = 'Model name & description saved.';
          if (!silentToast) {
            setPropNotice(savedMsg);
            notifySettingsSaved(savedMsg);
          }
          return { ok: true, sculpture: merged };
        }
        return { ok: false, error: 'Update failed' };
      }

      const activeTransform =
        overrideTransform ||
        (isMovingLand && pendingAutoResolveMove?.transform) ||
        (livePlacement?.ok ? livePlacement.target : null);
      const targetDx = activeTransform ? Number(activeTransform.dx || 0) : Number(editOffset.dx || 0);
      const targetDy = activeTransform
        ? Math.max(0, Number(activeTransform.dy || 0))
        : Math.max(0, Number(editOffset.dy || 0));
      const targetDz = activeTransform ? Number(activeTransform.dz || 0) : Number(editOffset.dz || 0);
      const targetYaw = activeTransform
        ? Number(activeTransform.yaw || 0)
        : Number(editOffset.yaw || 0);
      const targetPitch = activeTransform
        ? tiltToDegrees(activeTransform.pitch || 0)
        : tiltToDegrees(editOffset.pitch || 0);
      const targetRoll = activeTransform
        ? tiltToDegrees(activeTransform.roll || 0)
        : tiltToDegrees(editOffset.roll || 0);
      const targetScaleVal = activeTransform
        ? Number(activeTransform.scale || 1)
        : Number(editScale || 1);

      const res = await api.updateSculpture(sculpture.id, {
        title: editTitle,
        description: editDesc,
        scale: targetScaleVal,
        baseDimensions: effectiveBaseDims,
        ...(isMovingLand ? { targetParcelId: effectiveTargetParcelId } : {}),
        anchorOffset: {
          dx: targetDx,
          dy: targetDy,
          dz: targetDz,
          yaw: targetYaw,
          pitch: targetPitch,
          roll: targetRoll,
          scale: targetScaleVal
        }
      });
      if (res?.sculpture) {
        const merged = { ...sculpture, ...res.sculpture };
        const savedSnap = createSnapshotFromSculpture(merged);
        if (!keepActiveSelection) {
          setPendingAutoResolveMove(null);
          setSculpture(merged);
          currentEditSnapshotRef.current = savedSnap;
          setSavedBaseline(savedSnap);
          setEditTitle(savedSnap.title);
          setEditDesc(savedSnap.description);
          setEditOffset(savedSnap.offset);
          setEditScale(savedSnap.scale);
          if (res.movedParcel?.toParcelId) {
            const destParcelIdUpper = String(res.movedParcel.toParcelId).trim().toUpperCase();
            const destParcelMatch =
              (allParcels || []).find(
                (p) => String(p?.parcelId || '').trim().toUpperCase() === destParcelIdUpper
              ) || null;
            setParcelDetail(destParcelMatch);
            const destLandName =
              res.movedParcel.toLandName ||
              destParcelMatch?.customName ||
              destParcelMatch?.displayName ||
              '';
            if (destLandName) {
              setLandCustomName(destLandName);
              setSavedLandBaseline((prev) => ({ ...prev, name: destLandName }));
            }
          }
        }

        // Keep local sibling positions in sync with any gently pushed neighbors
        const pushedList = Array.isArray(res.pushedSiblings) ? res.pushedSiblings : [];
        const pushedMap = new Map(pushedList.map((p) => [p.id, p]));
        setParcelSculptures((prev) => {
          if (res.movedParcel?.toParcelId) {
            const destPid = String(res.movedParcel.toParcelId).trim().toUpperCase();
            const destSibs = (allSculptures || []).filter(
              (s) =>
                s?.id &&
                !s.hidden &&
                s.id !== merged.id &&
                String(s.parcelId || '').trim().toUpperCase() === destPid
            );
            return [...destSibs, merged];
          }
          const baseList = Array.isArray(prev) && prev.length > 0 ? prev : mergedParcelSculptures;
          let seenUpdated = false;
          const mapped = baseList.map((item) => {
            if (item.id === res.sculpture.id) {
              seenUpdated = true;
              return { ...item, ...res.sculpture };
            }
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
          });
          return seenUpdated ? mapped : [...mapped, merged];
        });

        onSculptureUpdated?.(merged, {
          pushedSiblings: pushedList,
          movedParcel: res.movedParcel || null,
          keepActiveSelection
        });

        const savedMsg = res.movedParcel?.toParcelId
          ? `Moved artwork to "${res.movedParcel.toLandName || res.movedParcel.toParcelId}" & saved!`
          : pushedList.length > 0
          ? `Saved transform & updated artwork! Safely shifted ${pushedList.length} neighboring artwork${
              pushedList.length === 1 ? '' : 's'
            } (${pushedList.map((p) => `"${p.title}"`).join(', ')}) inside "${scLandDisplayName}".`
          : 'Artwork settings, rotation, scale & position saved.';
        if (!silentToast) {
          setPropNotice(savedMsg);
          notifySettingsSaved(savedMsg);
        }
        return {
          ok: true,
          sculpture: merged,
          pushedSiblings: pushedList,
          movedParcel: res.movedParcel || null
        };
      }
      return { ok: false, error: 'Update failed' };
    } catch (err) {
      const msg = err.message || 'Update failed';
      setPropError(msg);
      return { ok: false, error: msg };
    } finally {
      setPropBusy('');
    }
  }

  async function handleAutoResolvePlacement({ andSave = false } = {}) {
    if (!sculpture?.id || propBusy !== '') return { ok: false };
    setPropError('');
    setPropNotice('');

    let maxHumanScale = null;
    if (sculpture?.modelType !== 'custom-3d' && targetBaseItem) {
      const unitRot = computeRotatedBoxDimensions({
        width: Number(targetBaseItem.baseWidth || 0.05),
        height: Number(targetBaseItem.baseHeight || 0.05),
        depth: Number(targetBaseItem.baseDepth || 0.05),
        yaw: Number(editOffset.yaw || 0),
        pitch: tiltToDegrees(editOffset.pitch || 0),
        roll: tiltToDegrees(editOffset.roll || 0),
        scale: 1
      });
      const effW = Math.max(0.01, unitRot.effW);
      const effD = Math.max(0.01, unitRot.effD);
      maxHumanScale = Math.max(
        MIN_ARTWORK_SCALE,
        Math.floor(Math.min(HUMAN_MAX_DRAW_SPAN_METERS / effW, HUMAN_MAX_DRAW_SPAN_METERS / effD) * 1000) / 1000
      );
    }

    const resolved = computeAutoResolvePlacement({
      currentParcel: {
        parcelId: scParcelId,
        landName: scLandDisplayName,
        volume: placementVolume
      },
      targetId: sculpture.id,
      targetTransform: {
        dx: Number(editOffset.dx || 0),
        dy: Math.max(0, Number(editOffset.dy || 0)),
        dz: Number(editOffset.dz || 0),
        yaw: Number(editOffset.yaw || 0),
        pitch: tiltToDegrees(editOffset.pitch || 0),
        roll: tiltToDegrees(editOffset.roll || 0),
        scale: Number(editScale || 1)
      },
      items: placementItems,
      candidateOtherLands,
      maxHumanScale
    });

    if (!resolved.ok) {
      const errMsg = resolved.message || 'Could not auto-resolve placement.';
      setPropError(errMsg);
      return { ok: false, error: errMsg };
    }

    recordUndoCheckpoint(resolved.movedLand ? `Auto Resolve → ${resolved.targetLandName}` : 'Auto Resolve');
    const nextOff = {
      dx: resolved.transform.dx,
      dy: resolved.transform.dy,
      dz: resolved.transform.dz,
      yaw: resolved.transform.yaw,
      pitch: resolved.transform.pitch,
      roll: resolved.transform.roll
    };
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      scale: resolved.transform.scale,
      offset: nextOff
    };
    setEditOffset(nextOff);
    setEditScale(resolved.transform.scale);
    setShowLandBoundsPreview(true);

    if (resolved.movedLand) {
      if (andSave) {
        return persistSculptureChanges({
          silentToast: false,
          keepActiveSelection: false,
          overrideTransform: resolved.transform,
          targetParcelId: resolved.targetParcelId
        });
      }
      setPendingAutoResolveMove({
        parcelId: resolved.targetParcelId,
        landName: resolved.targetLandName,
        transform: resolved.transform,
        summary: resolved.summary
      });
      setPropNotice(
        `Ready to move to "${resolved.targetLandName}" — tap Save Artwork Changes to apply.`
      );
      return { ok: true, resolved };
    }

    setPendingAutoResolveMove(null);
    if (andSave) {
      return persistSculptureChanges({
        silentToast: false,
        keepActiveSelection: false,
        overrideTransform: resolved.transform
      });
    }
    setPropNotice('Fitted cleanly inside this land — tap Save Artwork Changes to apply.');
    return { ok: true, resolved };
  }

  async function handleSaveSculptureEdit(e) {
    e?.preventDefault?.();
    await persistSculptureChanges({ silentToast: false, keepActiveSelection: false });
  }

  async function handleSwitchToSiblingSculpture(siblingId) {
    if (!siblingId || siblingId === sculpture?.id || switchingSiblingId || propBusy !== '') {
      return;
    }
    const targetRaw = mergedParcelSculptures.find((s) => s?.id === siblingId);
    if (!targetRaw) return;
    const canEditTarget = canUserModifySiblingSculpture(targetRaw, {
      user,
      parcelDetail,
      allParcels,
      fallbackContributor: Boolean(isContributor)
    });
    if (!canEditTarget) return;

    const prevId = sculpture.id;
    const prevTitle = editTitle || sculpture.title || 'Artwork';
    const needsSave = Boolean(canModifySculpture && hasUnsavedChangesRef.current);

    setSwitchingSiblingId(siblingId);
    setPropError('');
    try {
      let pushedSiblings = [];
      if (needsSave) {
        const saved = await persistSculptureChanges({
          silentToast: true,
          keepActiveSelection: true
        });
        if (!saved?.ok) return;
        pushedSiblings = Array.isArray(saved.pushedSiblings) ? saved.pushedSiblings : [];
      }

      // Preserve undo/redo history for the sculpture we're leaving
      historyBySculptureRef.current.set(prevId, {
        undoStack: undoStackRef.current,
        redoStack: redoStackRef.current
      });

      const pushedMatch = pushedSiblings.find((p) => p?.id === targetRaw.id);
      const nextSibling = pushedMatch
        ? {
            ...targetRaw,
            anchorOffset: {
              ...(targetRaw.anchorOffset || {}),
              dx: pushedMatch.dx,
              dy: pushedMatch.dy,
              dz: pushedMatch.dz
            }
          }
        : targetRaw;

      loadSculptureIntoEditor(nextSibling, { preserveHistory: true });
      setStudioOpen(true);
      setShowLandBoundsPreview(true);
      setStudioCameraFocus('model');
      setGhostFocusedSculptureId(nextSibling.id || '');
      setPreviewResetTick((t) => t + 1);

      const switchMsg = needsSave
        ? `Saved "${prevTitle}" and switched live to edit "${nextSibling.title || 'Artwork'}".`
        : `Switched live to edit "${nextSibling.title || 'Artwork'}".`;
      setPropNotice(switchMsg);
      if (needsSave) notifySettingsSaved(switchMsg);

      if (typeof onSelectSculpture === 'function') {
        onSelectSculpture(nextSibling);
      } else if (nextSibling.id && !nextSibling.isPendingPreview) {
        api
          .getSculpture(nextSibling.id)
          .then((res) => {
            if (!res?.sculpture || activeSculptureIdRef.current !== nextSibling.id) return;
            setSculpture((prev) =>
              prev?.id === nextSibling.id ? { ...prev, ...res.sculpture } : res.sculpture
            );
            const fetchedSnap = createSnapshotFromSculpture(res.sculpture);
            setSavedBaseline(fetchedSnap);
            if (!hasUnsavedChangesRef.current) {
              currentEditSnapshotRef.current = fetchedSnap;
              setEditTitle(fetchedSnap.title);
              setEditDesc(fetchedSnap.description);
              setEditOffset(fetchedSnap.offset);
              setEditScale(fetchedSnap.scale);
            }
          })
          .catch(() => {});
      }
    } finally {
      setSwitchingSiblingId('');
    }
  }

  async function handleToggleSculptureVisibility() {
    setPropBusy('visibility');
    setPropNotice('');
    setPropError('');
    try {
      const nextHidden = !sculpture.hidden;
      const res = await api.setSculptureVisibility(sculpture.id, {
        hidden: nextHidden,
        reason: nextHidden ? 'Hidden by Land owner' : ''
      });
      if (res?.sculpture) {
        setSculpture((prev) => ({ ...prev, ...res.sculpture }));
        onSculptureUpdated?.({ ...sculpture, ...res.sculpture });
      }
      const visMsg = nextHidden
        ? 'Artwork hidden from public map, gallery, and AR feeds.'
        : 'Artwork restored to public map, gallery, and AR feeds.';
      setPropNotice(visMsg);
      notifySettingsSaved(visMsg);
    } catch (err) {
      setPropError(err.message || 'Could not update artwork visibility.');
    } finally {
      setPropBusy('');
    }
  }

  async function handleToggleFreezeLand() {
    setPropBusy('freeze');
    setPropNotice('');
    setPropError('');
    try {
      const nextFrozen = !parcelFrozen;
      const res = await api.updateLandSettings(sculpture.parcelId, { frozen: nextFrozen });
      const actualFrozen = Boolean(res?.settings?.frozen ?? nextFrozen);
      setParcelFrozen(actualFrozen);
      setSculpture((prev) => ({ ...prev, parcelFrozen: actualFrozen }));
      onSculptureUpdated?.({ ...sculpture, parcelFrozen: actualFrozen });
      const freezeMsg = actualFrozen
        ? `Frozen "${scLandDisplayName}" — no new sculptures can be placed on this land.`
        : `Unfrozen "${scLandDisplayName}" — new sculptures are allowed again.`;
      setPropNotice(freezeMsg);
      notifySettingsSaved(freezeMsg);
    } catch (err) {
      setPropError(err.message || 'Could not update land freeze setting.');
    } finally {
      setPropBusy('');
    }
  }

  async function handleSaveLandCuration(e) {
    e?.preventDefault?.();
    setPropBusy('land');
    setPropNotice('');
    setPropError('');
    try {
      const res = await api.updateLandParcel(sculpture.parcelId, {
        customName: landCustomName,
        description: landCurationNote,
        curationNote: landCurationNote
      });
      const persistedCustomName = res?.parcel?.customName ?? landCustomName;
      const persistedDesc = res?.parcel?.description ?? res?.parcel?.curationNote ?? landCurationNote;
      const updatedName = resolveLandDisplayName(
        {
          customName: persistedCustomName || '',
          displayName: res?.parcel?.displayName || '',
          firstSculptureTitle: sculpture.title || ''
        },
        { defaultName: 'Land' }
      );
      setLandCustomName(persistedCustomName || '');
      setLandCurationNote(persistedDesc || '');
      setSavedLandBaseline({ name: persistedCustomName || '', desc: persistedDesc || '' });
      setSculpture((prev) => ({
        ...prev,
        parcelName: persistedCustomName,
        landDisplayName: updatedName
      }));
      onSculptureUpdated?.({
        ...sculpture,
        parcelName: persistedCustomName,
        landDisplayName: updatedName
      });
      const curMsg = `Saved land name & description for "${updatedName}".`;
      setPropNotice(curMsg);
      notifySettingsSaved(curMsg);
      return { ok: true };
    } catch (err) {
      setPropError(err.message || 'Land update failed');
      return { ok: false, error: err.message || 'Land update failed' };
    } finally {
      setPropBusy('');
    }
  }

  function handleDiscardModelIdentity() {
    setEditTitle(savedBaseline.title);
    setEditDesc(savedBaseline.description);
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      title: savedBaseline.title,
      description: savedBaseline.description
    };
  }

  function handleDiscardLandIdentity() {
    setLandCustomName(savedLandBaseline.name);
    setLandCurationNote(savedLandBaseline.desc);
  }

  function handleModelStageClick() {
    if (isPendingPreview || !canModifySculpture) return;
    setStudioOpen(true);
    setShowGizmoHandles(true);
    setActiveMobileSection('modify');
    setTimeout(() => {
      try {
        studioPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } catch {
        // ignore jsdom / layout edge cases
      }
    }, 30);
  }

  function handleOpenSculptureShareHub(initialPlatform = 'x') {
    if (!sculpture?.id) return;
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sculpture.id }) ||
      buildSculptureShareUrl(sculpture.id);
    const opened = openShareHub({
      kind: 'sculpture',
      sculptureId: sculpture.id,
      parcelId: sculpture.parcelId || '',
      title: editTitle || sculpture.title || '3D Sculpture',
      landName: scLandDisplayName,
      subtitle: scLandDisplayName,
      shareUrl,
      isOwnLand: !isPendingPreview && canModerateLand,
      initialPlatform,
      onOpenInstaStory: () => setShareInstaOpen(true),
      onOpenQrModal: () => setShareQrOpen(true)
    });
    if (!opened) {
      handleCopySculptureShareLink();
    }
  }

  async function handleCopySculptureShareLink() {
    if (!sculpture?.id) return;
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sculpture.id }) ||
      buildSculptureShareUrl(sculpture.id);
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setShareLinkCopied(true);
      setTimeout(() => setShareLinkCopied(false), 1800);
    }
    const msg = ok ? 'Copied direct share link to artwork!' : 'Copy unavailable';
    setPropNotice(msg);
    if (ok) notifySettingsSaved(msg);
  }

  function handleFocusOwnerEdit() {
    setStudioOpen(true);
    setShowGizmoHandles(true);
    setStudioCameraFocus('model');
    setActiveMobileSection('modify');
    setTimeout(() => {
      try {
        studioPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } catch {
        // ignore jsdom / layout edge cases
      }
    }, 30);
  }

  async function handleDeleteOwnedSculpture() {
    setPropBusy('delete');
    setPropNotice('');
    setPropError('');
    try {
      await api.deleteSculpture(sculpture.id);
      setDeleteConfirmModalOpen(false);
      onSculptureDeleted?.(sculpture.id);
      onClose?.();
    } catch (err) {
      setPropError(err.message || 'Delete failed');
    } finally {
      setPropBusy('');
    }
  }

  async function handleCopyOwnerPrompt() {
    setPropBusy('prompt');
    setPropNotice('');
    setPropError('');
    try {
      const pairingsRes = await api.listMcpPairings();
      let code = pairingsRes.activePairing?.code || pairingsRes.pairings?.find((p) => p.status === 'pending')?.code;
      const origin = API_BASE || window.location.origin;
      if (!code) {
        const created = await api.createMcpPairing({ apiOrigin: origin });
        code = created.pairing?.code;
      }
      const promptText = buildPropertyOwnerPrompt({
        apiOrigin: origin,
        pairingCode: code,
        ownerAddress: ownerAddr,
        parcelId: sculpture.parcelId
      });
      await navigator.clipboard?.writeText(promptText);
      setPromptCopied(true);
      setPropNotice(`Copied Property Owner MCP Prompt (Pairing Code: ${code}).`);
    } catch (err) {
      setPropError(err.message || 'Could not copy prompt');
    } finally {
      setPropBusy('');
    }
  }
  const glbUrl = resolveApiUrl(
    sculpture.modelGlbUrl || `/api/sculptures/${encodeURIComponent(sculpture.id)}/model.glb`
  );
  const tokenMetaUrl = resolveApiUrl(
    sculpture.metadataUrl || `/api/sculptures/${encodeURIComponent(sculpture.id)}/metadata.json`
  );
  const chainLinks = getSculptureChainLinks(sculpture, config);
  const explorerTokenUrl = chainLinks.tokenUrl;
  const explorerTxUrl = chainLinks.txUrl;
  const explorerContractUrl = chainLinks.contractUrl;
  const transfers = Array.isArray(sculpture.transfers) ? sculpture.transfers : [];
  const hasCoords =
    Number.isFinite(Number(sculpture.lat)) && Number.isFinite(Number(sculpture.lng));
  const googleMapsUrl = hasCoords
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
        `${sculpture.lat},${sculpture.lng}`
      )}`
    : '';
  const distanceMeters =
    hasCoords &&
    userLocation &&
    Number.isFinite(Number(userLocation.lat)) &&
    Number.isFinite(Number(userLocation.lng))
      ? Math.round(
          haversineMeters(
            Number(userLocation.lat),
            Number(userLocation.lng),
            Number(sculpture.lat),
            Number(sculpture.lng)
          )
        )
      : null;
  const distanceLabel =
    distanceMeters === null ? '' : `${formatDistance(distanceMeters, unitSystem)} away`;

  const handleAddToWallet = async () => {
    setNftNotice('');
    setNftError('');
    if (!window.ethereum) {
      setNftNotice(
        `No Web3 extension detected. Import Contract ${sculpture.chain?.contractAddress} · Token #${sculpture.chain?.tokenId} manually in MetaMask or Robinhood Wallet.`
      );
      return;
    }
    setBusyAction('wallet');
    try {
      await switchOrAddRobinhoodNetwork(window.ethereum, config?.chain?.network);
      await window.ethereum.request({
        method: 'wallet_watchAsset',
        params: {
          type: 'ERC721',
          options: {
            address: sculpture.chain?.contractAddress,
            tokenId: String(sculpture.chain?.tokenId)
          }
        }
      });
      setNftNotice('Added ERC-721 NFT & Robinhood Chain to your connected wallet.');
    } catch (err) {
      setNftError(
        err?.message ||
          `Could not auto-import in this wallet. Contract: ${sculpture.chain?.contractAddress}, Token ID: ${sculpture.chain?.tokenId}`
      );
    } finally {
      setBusyAction('');
    }
  };

  const handleSyncOwner = async () => {
    setNftNotice('');
    setNftError('');
    setBusyAction('sync');
    try {
      const res = await api.syncSculptureOwnership(sculpture.id);
      if (res?.sculpture) {
        setSculpture(res.sculpture);
        onSculptureUpdated?.(res.sculpture);
      }
      setNftNotice(
        res?.simulated
          ? `Ownership verified (${res.ownerAddress}) — pre-deployment ledger mode.`
          : res?.changed
          ? `Synced new on-chain owner: ${res.ownerAddress}`
          : `On-chain owner matches (${res.ownerAddress}).`
      );
    } catch (err) {
      setNftError(err.message || 'Could not sync ownership.');
    } finally {
      setBusyAction('');
    }
  };

  const handleEmbeddedTransfer = async (destAddress) => {
    setTransferError('');
    setNftNotice('');
    setNftError('');
    const dest = String(destAddress || '').trim();
    setBusyAction('transfer-embedded');
    try {
      const res = await api.transferSculpture(sculpture.id, { toAddress: dest });
      if (res?.sculpture) {
        setSculpture(res.sculpture);
        onSculptureUpdated?.(res.sculpture);
      }
      const sentTo = res.transfer?.toAddress || dest;
      const sentInfo = {
        tokenId: sculpture.chain?.tokenId,
        toAddress: sentTo,
        txHash: res.transfer?.txHash || '',
        method: res.transfer?.method || 'embedded',
        sentAt: new Date().toISOString()
      };
      setLastSentTransfer(sentInfo);
      const sentMsg = `NFT #${sculpture.chain?.tokenId} sent to ${sentTo}`;
      setNftNotice(sentMsg);
      notifySettingsSaved(sentMsg);
      return true;
    } catch (err) {
      setTransferError(err.message || 'Transfer failed.');
      return false;
    } finally {
      setBusyAction('');
    }
  };

  const handleExternalWalletTransfer = async (destAddress) => {
    setTransferError('');
    setNftNotice('');
    setNftError('');
    const dest = String(destAddress || '').trim();
    if (!window.ethereum) {
      setTransferError('MetaMask / Web3 wallet extension is required for external wallet transfers.');
      return false;
    }
    setBusyAction('transfer-external');
    try {
      const provider = new BrowserProvider(window.ethereum);
      await provider.send('eth_requestAccounts', []);
      const signer = await provider.getSigner();
      const connectedAddr = await signer.getAddress();
      if (connectedAddr.toLowerCase() !== ownerAddr.toLowerCase()) {
        throw new Error(`Switch MetaMask to current owner ${ownerAddr} (currently ${connectedAddr}).`);
      }

      let payload;
      if (!sculpture.chain?.simulated && config?.chain?.liveReady) {
        await switchOrAddRobinhoodNetwork(window.ethereum, config?.chain?.network);
        const contract = new Contract(
          sculpture.chain.contractAddress,
          ERC721_TRANSFER_ABI,
          signer
        );
        const tx = await contract['safeTransferFrom(address,address,uint256)'](
          ownerAddr,
          dest,
          sculpture.chain.tokenId
        );
        const receipt = await tx.wait();
        payload = { toAddress: dest, txHash: receipt.hash };
      } else {
        const msg = buildTransferAuthMessage({
          sculptureId: sculpture.id,
          tokenId: sculpture.chain?.tokenId,
          fromAddress: ownerAddr,
          toAddress: dest,
          contractAddress: sculpture.chain?.contractAddress,
          chainId: sculpture.chain?.chainId
        });
        const signature = await signer.signMessage(msg);
        payload = { toAddress: dest, signature };
      }

      const res = await api.transferSculpture(sculpture.id, payload);
      if (res?.sculpture) {
        setSculpture(res.sculpture);
        onSculptureUpdated?.(res.sculpture);
      }
      const sentTo = res.transfer?.toAddress || dest;
      setLastSentTransfer({
        tokenId: sculpture.chain?.tokenId,
        toAddress: sentTo,
        txHash: res.transfer?.txHash || payload?.txHash || '',
        method: res.transfer?.method || 'external',
        sentAt: new Date().toISOString()
      });
      const sentMsg = `External wallet transfer confirmed -> ${sentTo}`;
      setNftNotice(sentMsg);
      notifySettingsSaved(sentMsg);
      return true;
    } catch (err) {
      setTransferError(err.message || 'External wallet transfer failed.');
      return false;
    } finally {
      setBusyAction('');
    }
  };

  const currentSavedScale = extractSculptureScale(sculpture);
  const isCompactViewport = viewportWidth < 960;
  const isMobileViewer = Boolean(isMobile || viewportWidth < 960 || isMobileDevice());

  const updateEditScale = (nextScale, { label = 'Scale', coalesceKey = '' } = {}) => {
    const val = Number(nextScale);
    if (!Number.isFinite(val)) return;
    recordUndoCheckpoint(label, { coalesceKey });
    setPendingAutoResolveMove(null);
    setShowLandBoundsPreview(true);
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      scale: val
    };
    setEditScale(val);
  };

  const updateEditOffset = (patch, { label = 'Move / Rotate', coalesceKey = '' } = {}) => {
    recordUndoCheckpoint(label, { coalesceKey });
    setPendingAutoResolveMove(null);
    setShowLandBoundsPreview(true);
    const curOff = currentEditSnapshotRef.current.offset;
    const nextOff = {
      dx: patch.dx !== undefined ? Number(patch.dx) : curOff.dx,
      dy: patch.dy !== undefined ? Math.max(0, Number(patch.dy)) : curOff.dy,
      dz: patch.dz !== undefined ? Number(patch.dz) : curOff.dz,
      yaw: patch.yaw !== undefined ? Number(patch.yaw) : curOff.yaw,
      pitch: patch.pitch !== undefined ? tiltToDegrees(patch.pitch) : curOff.pitch,
      roll: patch.roll !== undefined ? tiltToDegrees(patch.roll) : curOff.roll
    };
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      offset: nextOff
    };
    setEditOffset(nextOff);
  };

  const updateEditTitle = (nextTitle) => {
    recordUndoCheckpoint('Title', { coalesceKey: 'title' });
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      title: String(nextTitle ?? '')
    };
    setEditTitle(nextTitle);
  };

  const updateEditDesc = (nextDesc) => {
    recordUndoCheckpoint('Description', { coalesceKey: 'desc' });
    currentEditSnapshotRef.current = {
      ...currentEditSnapshotRef.current,
      description: String(nextDesc ?? '')
    };
    setEditDesc(nextDesc);
  };

  const handleGizmoTransformStart = (role) => {
    setStudioOpen(true);
    const label =
      role === 'scale'
        ? 'Scale (3D handle)'
        : role === 'tilt'
        ? 'Tilt Up/Down (3D bar)'
        : role === 'move'
        ? 'Move (3D handle)'
        : role === 'face-axis'
        ? 'Move (3D face ball)'
        : role === 'face'
        ? 'Move (3D face)'
        : role === 'rotate'
        ? 'Rotate (3D handle)'
        : 'Height (3D handle)';
    beginEditGesture(`gizmo:${role || 'drag'}`, label);
  };

  const handleGizmoTransformChange = (patch) => {
    if (!patch || typeof patch !== 'object') return;
    setPendingAutoResolveMove(null);
    setShowLandBoundsPreview(true);
    if (patch.scale !== undefined && Number.isFinite(Number(patch.scale))) {
      const nextVal = Number(patch.scale);
      currentEditSnapshotRef.current = {
        ...currentEditSnapshotRef.current,
        scale: nextVal
      };
      setEditScale(nextVal);
    }
    if (
      patch.dx !== undefined ||
      patch.dy !== undefined ||
      patch.dz !== undefined ||
      patch.yaw !== undefined ||
      patch.pitch !== undefined ||
      patch.roll !== undefined
    ) {
      setEditOffset((prev) => {
        const nextOff = {
          dx: patch.dx !== undefined ? Number(patch.dx) : prev.dx,
          dy: patch.dy !== undefined ? Number(patch.dy) : prev.dy,
          dz: patch.dz !== undefined ? Number(patch.dz) : prev.dz,
          yaw: patch.yaw !== undefined ? Number(patch.yaw) : prev.yaw,
          pitch: patch.pitch !== undefined ? tiltToDegrees(patch.pitch) : prev.pitch,
          roll: patch.roll !== undefined ? tiltToDegrees(patch.roll) : prev.roll
        };
        currentEditSnapshotRef.current = {
          ...currentEditSnapshotRef.current,
          offset: nextOff
        };
        return nextOff;
      });
    }
  };

  const effectivePendingBusy = Boolean(pendingApprovalBusy || localPendingBusy);
  const effectivePendingError = pendingApprovalError || localPendingError;
  const activePendingAction = effectivePendingBusy ? localPendingAction || 'approve' : '';

  async function handlePreviewApprove(options = {}) {
    const reqObj = sculpture?.pendingRequest;
    if (!reqObj?.id || effectivePendingBusy) return;
    const actionKind = options?.autoFitScale ? 'autofit' : 'approve';
    setLocalPendingError(null);
    setLocalPendingAction(actionKind);
    setLocalPendingBusy(true);
    if (typeof onApprovePending === 'function') {
      try {
        await onApprovePending(reqObj, options);
      } finally {
        setLocalPendingBusy(false);
        setLocalPendingAction('');
      }
      return;
    }
    try {
      const autoFitScale = Boolean(options?.autoFitScale);
      const res = await api.mobileSignRequest(reqObj.id, autoFitScale ? { autoFitScale: true } : {});
      if (res?.notification?.id && typeof api.markNotificationsRead === 'function') {
        api.markNotificationsRead({ ids: [res.notification.id] }).catch(() => {});
      }
      const targetParcelId = String(
        res?.result?.sculpture?.parcelId ||
          res?.result?.parcel?.parcelId ||
          res?.request?.parcelId ||
          reqObj.parcelId ||
          sculpture.parcelId ||
          ''
      ).trim();
      const landLabel = String(
        res?.result?.parcel?.customName ||
          res?.request?.landDisplayName ||
          sculpture.landDisplayName ||
          sculpture.parcelName ||
          'your land'
      ).trim();
      const scCopyActions = buildApprovalToastCopyActions([
        {
          action: reqObj?.action || res?.request?.action || '',
          parcelId: targetParcelId,
          landTitle: landLabel === 'your land' ? '' : landLabel,
          sculptureId: String(res?.result?.sculpture?.id || reqObj?.sculptureId || sculpture?.id || '').trim(),
          title: sculpture.title || 'Sculpture'
        }
      ]);
      notifySettingsSaved(
        `Approved "${sculpture.title || 'Sculpture'}" — now live on "${landLabel}".`,
        {
          title: 'Model Approved & Live',
          durationMs: 7000,
          ...(scCopyActions.length > 0 ? { extraActions: scCopyActions } : {})
        }
      );
      notifyPendingRequestResolved({
        requestId: reqObj.id,
        outcome: 'approved',
        parcelId: targetParcelId,
        sculptureId: String(res?.result?.sculpture?.id || reqObj?.sculptureId || sculpture?.id || '').trim(),
        notificationId: String(res?.notification?.id || '').trim(),
        result: res
      });
      if (res?.result?.sculpture) {
        onSculptureUpdated?.(res.result.sculpture);
      }
      onClose?.();
      if (targetParcelId && typeof onSelectParcel === 'function') {
        onSelectParcel(res?.result?.parcel || { parcelId: targetParcelId });
      }
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        notifyPendingRequestResolved({
          requestId: reqObj.id,
          outcome: 'rejected',
          parcelId: String(reqObj.parcelId || sculpture?.parcelId || '').trim()
        });
        notifySettingsSaved(clearedMsg);
        onClose?.();
        return;
      }
      const maxSafe = Number(err?.data?.maxSafeScale ?? err?.data?.suggestedScale ?? 0);
      setLocalPendingError({
        message: err?.message || 'Could not approve transaction.',
        code: String(err?.data?.code || ''),
        maxSafeScale: Number.isFinite(maxSafe) && maxSafe > 0 ? maxSafe : null
      });
    } finally {
      setLocalPendingBusy(false);
      setLocalPendingAction('');
    }
  }

  async function handlePreviewReject() {
    const reqObj = sculpture?.pendingRequest;
    if (!reqObj?.id || effectivePendingBusy) return;
    setLocalPendingError(null);
    setLocalPendingAction('reject');
    setLocalPendingBusy(true);
    if (typeof onRejectPending === 'function') {
      try {
        await onRejectPending(reqObj);
      } finally {
        setLocalPendingBusy(false);
        setLocalPendingAction('');
      }
      return;
    }
    try {
      await api.rejectSignatureRequest(reqObj.id);
      notifyPendingRequestResolved({
        requestId: reqObj.id,
        outcome: 'rejected',
        parcelId: String(reqObj.parcelId || sculpture?.parcelId || '').trim()
      });
      notifySettingsSaved(`Rejected "${sculpture.title || 'Sculpture'}".`);
      onClose?.();
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        notifyPendingRequestResolved({
          requestId: reqObj.id,
          outcome: 'rejected',
          parcelId: String(reqObj.parcelId || sculpture?.parcelId || '').trim()
        });
        notifySettingsSaved(clearedMsg);
        onClose?.();
        return;
      }
      setLocalPendingError({
        message: err?.message || 'Could not reject transaction.',
        code: '',
        maxSafeScale: null
      });
    } finally {
      setLocalPendingBusy(false);
      setLocalPendingAction('');
    }
  }

  const hasLandVolumeForPreview = Boolean(
    placementVolume &&
      Number(placementVolume.widthMeters) > 0 &&
      Number(placementVolume.depthMeters) > 0 &&
      Number(placementVolume.heightMeters) > 0
  );
  const showPendingLandView = isPendingPreview && previewViewMode === 'land' && hasLandVolumeForPreview;
  const pendingExpiryLabel = isPendingPreview
    ? formatPendingExpiry(sculpture.pendingExpiresAt || sculpture.pendingRequest?.expiresAt)
    : '';
  const pendingSizeLabel =
    isPendingPreview && measuredBaseDims
      ? `${formatShortLength(activeScaleDims.w, unitSystem)} × ${formatShortLength(
          activeScaleDims.h,
          unitSystem
        )} × ${formatShortLength(activeScaleDims.d, unitSystem)}`
      : '';

  const minDxDisplay = metersToUnitLength(moveRanges.minDx, unitSystem, { decimals: 2 });
  const maxDxDisplay = metersToUnitLength(moveRanges.maxDx, unitSystem, { decimals: 2 });
  const minDzDisplay = metersToUnitLength(moveRanges.minDz, unitSystem, { decimals: 2 });
  const maxDzDisplay = metersToUnitLength(moveRanges.maxDz, unitSystem, { decimals: 2 });
  const maxDyDisplay = metersToUnitLength(Math.max(0.5, moveRanges.maxDy), unitSystem, { decimals: 2 });
  const dxDisplay = metersToUnitLength(editOffset.dx || 0, unitSystem, { decimals: 2 });
  const dzDisplay = metersToUnitLength(editOffset.dz || 0, unitSystem, { decimals: 2 });
  const dyDisplay = metersToUnitLength(editOffset.dy || 0, unitSystem, { decimals: 2 });
  const isPositioningErrorText = (msg) =>
    /anchoroffset|landmark|intersect|outside|bounds|overlap|too large|exceeds|crowd|cannot fit|no open space|collision|land_full/i.test(
      String(msg || '')
    );
  const activeArtworkDimsLabel = formatSculptureDimensionTriple(
    activeScaleDims.w,
    activeScaleDims.h,
    activeScaleDims.d,
    unitSystem
  );
  const activeLandDimsLabel = formatDimensionTriple(
    placementVolume.widthMeters,
    placementVolume.depthMeters,
    placementVolume.heightMeters,
    unitSystem,
    { compact: true }
  );
  const livePlacementErrorText =
    livePlacement && !livePlacement.ok
      ? livePlacement.reason === 'exceeds_land_bounds'
        ? `Scale ${Number(editScale || 1).toFixed(2)}× (${activeArtworkDimsLabel}) exceeds the ${activeLandDimsLabel} land bounds (max ${Number(
            livePlacement.maxScaleForLand || maxScaleForLand || 1
          ).toFixed(2)}×).`
        : livePlacement.message
      : '';
  const hasPositioningError = Boolean(
    (!pendingAutoResolveMove && livePlacement && !livePlacement.ok) ||
      (propError && isPositioningErrorText(propError))
  );
  const positioningErrorMessage =
    !pendingAutoResolveMove && livePlacement && !livePlacement.ok
      ? livePlacementErrorText
      : propError && isPositioningErrorText(propError)
      ? propError
      : '';
  const placementIssue = hasPositioningError
    ? buildConcisePlacementIssue({
        livePlacement: !pendingAutoResolveMove && livePlacement && !livePlacement.ok ? livePlacement : null,
        propError: propError && isPositioningErrorText(propError) ? propError : '',
        detailedMessage: positioningErrorMessage,
        editScale,
        maxSafeScale: livePlacement?.maxScaleForLand || maxScaleForLand || 0,
        artworkDimsLabel: activeArtworkDimsLabel,
        landDimsLabel: activeLandDimsLabel
      })
    : null;

  const showModelView3dMap =
    !isPendingPreview && shouldShowModelView3dMap({ dims: activeScaleDims, hasCoords });

  const matchedParcelForMap =
    parcelDetail ||
    (allParcels || []).find(
      (p) =>
        scParcelId &&
        String(p?.parcelId || '').toUpperCase() === String(scParcelId).toUpperCase()
    ) ||
    null;

  const largeArtMapParcels = !showModelView3dMap
    ? []
    : matchedParcelForMap
    ? [matchedParcelForMap]
    : hasCoords
    ? [
        {
          parcelId: scParcelId || `LAND-${sculpture.id || 'VIEW'}`,
          customName: scLandDisplayName,
          lat: Number(sculpture.lat),
          lng: Number(sculpture.lng),
          centerLat: Number(sculpture.lat),
          centerLng: Number(sculpture.lng),
          widthMeters: Number(placementVolume?.widthMeters || Math.max(16, activeScaleDims.w + 4)),
          depthMeters: Number(placementVolume?.depthMeters || Math.max(16, activeScaleDims.d + 4)),
          heightMeters: Number(placementVolume?.heightMeters || Math.max(14, activeScaleDims.h + 4))
        }
      ]
    : [];

  const largeArtMapSculptures = !showModelView3dMap
    ? []
    : !canModifySculpture
    ? [sculpture]
    : [
        {
          ...sculpture,
          scale: viewerLiveTransform.scale,
          anchorOffset: {
            ...(sculpture.anchorOffset || {}),
            dx: viewerLiveTransform.dx,
            dy: viewerLiveTransform.dy,
            dz: viewerLiveTransform.dz,
            yaw: viewerLiveTransform.yaw,
            pitch: viewerLiveTransform.pitch,
            roll: viewerLiveTransform.roll,
            scale: viewerLiveTransform.scale
          }
        }
      ];

  const mobileStageCollapse =
    isCompactViewport && !isPendingPreview
      ? computeMobileStageCollapse(mobileScrollTop)
      : { progress: 0, heightPx: 520, isShrunk: false };

  const getModalSectionElement = (sectionKey) => {
    if (sectionKey === 'modify') return studioPanelRef.current;
    const rootEl = modalCardRef.current;
    if (!rootEl) return null;
    if (sectionKey === 'overview') return rootEl.querySelector('[data-testid="sculpture-overview-panel"]');
    if (sectionKey === 'metadata') return rootEl.querySelector('[data-testid="sculpture-metadata-panel"]');
    if (sectionKey === 'transfer') return rootEl.querySelector('[data-testid="sculpture-transfer-panel"]');
    return null;
  };

  const syncMobileScrollTop = () => {
    if (!isCompactViewport || isPendingPreview) return;
    const cardEl = modalCardRef.current;
    const cardTop = cardEl?.scrollTop || 0;
    const bodyTop = scrollBodyRef.current?.scrollTop || 0;
    const nextScrollTop = Math.max(cardTop, bodyTop);
    setMobileScrollTop(nextScrollTop);

    if (nextScrollTop <= 24) {
      setActiveMobileSection('3d');
      return;
    }

    if (cardEl && typeof cardEl.getBoundingClientRect === 'function') {
      const containerRect = cardEl.getBoundingClientRect();
      const topbarHeight = mobileTopbarRef.current?.getBoundingClientRect?.().height || 80;
      const thresholdY = containerRect.top + topbarHeight + 28;
      const orderedKeys = ['transfer', 'metadata', 'modify', 'overview'];
      for (const key of orderedKeys) {
        const el = getModalSectionElement(key);
        if (!el || typeof el.getBoundingClientRect !== 'function') continue;
        const rect = el.getBoundingClientRect();
        if (rect.height > 0 && rect.top <= thresholdY) {
          setActiveMobileSection(key);
          return;
        }
      }
    }
  };

  const scrollToModalSection = (sectionKey) => {
    const normalizedKey = sectionKey === 'top' ? '3d' : sectionKey;
    setActiveMobileSection(normalizedKey);
    const scrollContainer =
      isCompactViewport && !isPendingPreview ? modalCardRef.current : scrollBodyRef.current;

    if (normalizedKey === '3d') {
      setMobileScrollTop(0);
      if (modalCardRef.current) {
        if (typeof modalCardRef.current.scrollTo === 'function') {
          try {
            modalCardRef.current.scrollTo({ top: 0, behavior: 'smooth' });
          } catch {
            modalCardRef.current.scrollTop = 0;
          }
        }
        modalCardRef.current.scrollTop = 0;
      }
      if (scrollBodyRef.current) {
        scrollBodyRef.current.scrollTop = 0;
      }
      return;
    }
    if (normalizedKey === 'modify') {
      setStudioOpen(true);
    } else if (normalizedKey === 'metadata') {
      setMetadataOpenTick((t) => t + 1);
    } else if (normalizedKey === 'transfer') {
      setTransferOpenTick((t) => t + 1);
    }
    const runScroll = () => {
      const el = getModalSectionElement(normalizedKey);
      if (!el) return;
      try {
        if (
          scrollContainer &&
          typeof scrollContainer.getBoundingClientRect === 'function' &&
          typeof el.getBoundingClientRect === 'function'
        ) {
          const containerRect = scrollContainer.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          if (containerRect.height > 0 && elRect.height > 0) {
            const topbarHeight = isCompactViewport
              ? mobileTopbarRef.current?.getBoundingClientRect?.().height || 80
              : 12;
            const targetTop = Math.max(
              0,
              (scrollContainer.scrollTop || 0) + (elRect.top - containerRect.top) - topbarHeight - 8
            );
            if (typeof scrollContainer.scrollTo === 'function') {
              scrollContainer.scrollTo({ top: targetTop, behavior: 'smooth' });
            } else {
              scrollContainer.scrollTop = targetTop;
            }
            return;
          }
        }
        el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } catch {
        // ignore in jsdom
      }
    };
    if (
      (normalizedKey === 'modify' || normalizedKey === 'metadata' || normalizedKey === 'transfer') &&
      typeof window !== 'undefined'
    ) {
      window.setTimeout(runScroll, 40);
    } else {
      runScroll();
    }
  };

  const headerBarNode = (
    <div className="modal-header sculpture-modal-header" data-testid="sculpture-modal-header">
      {!isMobile && (
        <DesktopWindowControls
          compact
          viewLabel={editTitle || sculpture.title || 'Sculpture'}
        />
      )}
      <div className="sculpture-modal-title-group">
        <h2 className="modal-title">
          {isPendingPreview ? (
            <span className="map-preview-pill" data-testid="preview-modal-badge">
              Preview
            </span>
          ) : (
            <XeroIcon emoji="🧊" size={18} />
          )}
          <span className="sculpture-modal-title-text">{editTitle || sculpture.title}</span>
        </h2>
        {isPendingPreview ? (
          <span className="preview-header-sub">
            <UserHandleBadge
              user={{
                id: user?.id || sculpture.creatorSub,
                username: user?.username || sculpture.collaboratorUsername || sculpture.creatorUsername,
                avatarImage: user?.avatarImage || sculpture.creatorAvatar,
                isAiPlaced: true,
                agentName: sculpture.pendingAgentName || '',
                showAgentNames: Boolean(user?.showAgentNames)
              }}
              isAiPlaced
              fallback="AI Agent"
              size="xs"
            />{' '}
            · on <strong>{scLandDisplayName}</strong>
          </span>
        ) : (
          (sculpture.creatorUsername || sculpture.creatorName || sculpture.isAiPlaced) && (
            <UserHandleBadge
              user={{
                id: sculpture.creatorSub,
                username: sculpture.creatorUsername,
                creatorName: sculpture.creatorName,
                avatarImage: sculpture.creatorAvatar,
                isAiPlaced: Boolean(sculpture.isAiPlaced),
                collaboratorSub: sculpture.collaboratorSub,
                collaboratorUsername: sculpture.collaboratorUsername,
                collaboratorHandle: sculpture.collaboratorHandle,
                collaboratorNote: sculpture.collaboratorNote,
                showAgentName: Boolean(sculpture.showAgentName),
                agentName: sculpture.agentName || '',
                layerRole: sculpture.layerRole
              }}
              fallback="Creator"
              size="xs"
            />
          )
        )}
      </div>
      <div className="modal-header-actions sculpture-modal-top-actions" data-testid="sculpture-header-actions">
        <GlobalNotificationBell compact testId="sculpture-modal-notif-bell-btn" />
        {!isPendingPreview && sculpture?.id && !user && (
          <>
            <button
              type="button"
              className="btn sculpture-header-quick-share-btn"
              data-testid="sculpture-header-x-btn"
              onClick={() => handleOpenSculptureShareHub('x')}
              aria-label="Share on X"
              title="Share on X (preview & post)"
            >
              <XLogoIcon size={14} />
            </button>
            <button
              type="button"
              className="btn sculpture-header-quick-share-btn"
              data-testid="sculpture-header-qr-btn"
              onClick={() => handleOpenSculptureShareHub('qr')}
              aria-label="Show QR code to share"
              title="Show QR code to share"
            >
              <BarcodeIcon size={15} />
            </button>
            <button
              type="button"
              className="btn sculpture-header-quick-share-btn is-instagram"
              data-testid="sculpture-header-insta-btn"
              onClick={() => handleOpenSculptureShareHub('instagram')}
              aria-label="Share to Instagram"
              title="Share to Instagram (Story & Post guide)"
            >
              <InstagramIcon size={14} />
            </button>
          </>
        )}
        {!isPendingPreview && sculpture?.id && Boolean(user) && (
          <button
            type="button"
            className="btn sculpture-header-quick-share-btn"
            data-testid="sculpture-header-qr-btn"
            onClick={() => handleOpenSculptureShareHub('qr')}
            aria-label="Show QR code to share"
            title="Show QR code to share"
          >
            <BarcodeIcon size={15} />
          </button>
        )}
        {!isPendingPreview && sculpture?.id && (
          <button
            type="button"
            className="btn sculpture-header-share-btn"
            data-testid="sculpture-header-share-btn"
            onClick={() => handleOpenSculptureShareHub('x')}
            aria-label="Share this sculpture"
            title="Share (link, X, Instagram, QR & more)"
          >
            <ShareIcon size={16} />
          </button>
        )}
        <button
          type="button"
          className="btn is-red-close-btn"
          data-testid="sculpture-modal-close-btn"
          onClick={onClose}
          aria-label="Close sculpture details"
          title={
            hasUnsavedChanges
              ? 'Exit without saving current edits (Esc)'
              : 'Close sculpture view (Esc)'
          }
        >
          <XeroIcon emoji="❌" size={15} />
        </button>
      </div>
    </div>
  );

  const identityPanelNode = !isPendingPreview ? (
    <InlineIdentityPanel
      modelTitle={editTitle}
      modelDesc={editDesc}
      savedModelTitle={savedBaseline.title}
      savedModelDesc={savedBaseline.description}
      canEditModel={canModifySculpture}
      onChangeModelTitle={updateEditTitle}
      onChangeModelDesc={updateEditDesc}
      onSaveModel={() =>
        persistSculptureChanges({
          identityOnly: true,
          silentToast: false,
          keepActiveSelection: false
        })
      }
      onDiscardModel={handleDiscardModelIdentity}
      modelBusy={propBusy === 'save'}
      hasLand={Boolean(sculpture.parcelId)}
      landName={landCustomName}
      landDisplayName={scLandDisplayName}
      landDesc={landCurationNote}
      savedLandName={savedLandBaseline.name}
      savedLandDesc={savedLandBaseline.desc}
      canEditLand={canModerateLand}
      onChangeLandName={setLandCustomName}
      onChangeLandDesc={setLandCurationNote}
      onSaveLand={() => handleSaveLandCuration()}
      onDiscardLand={handleDiscardLandIdentity}
      landBusy={propBusy === 'land'}
      inputRef={identityModelNameInputRef}
    />
  ) : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalCardRef}
        className={`modal-card sculpture-modal-card ${
          isPendingPreview ? 'is-pending-preview' : 'is-studio-split'
        } ${isCompactViewport && !isPendingPreview ? 'is-mobile-unified-scroll' : ''} ${
          mobileStageCollapse.isShrunk ? 'is-mobile-stage-shrunk' : ''
        }`.trim()}
        data-testid="sculpture-modal"
        data-active-sculpture-id={sculpture.id || ''}
        data-has-unsaved={hasUnsavedChanges ? 'true' : 'false'}
        data-mobile-stage-shrunk={mobileStageCollapse.isShrunk ? 'true' : 'false'}
        data-pending-preview={isPendingPreview ? 'true' : undefined}
        onClick={(e) => e.stopPropagation()}
        onScroll={syncMobileScrollTop}
      >
        {/* Mobile Pinned Top Chrome: Single-line Header (buttons top-right on same line) + Quick Section Jump Bar */}
        {isCompactViewport && (
          <div
            ref={mobileTopbarRef}
            className="sculpture-mobile-topbar"
            data-testid="sculpture-mobile-topbar"
          >
            {headerBarNode}
            {!isPendingPreview && (
              <nav
                className="sculpture-section-nav"
                data-testid="sculpture-section-nav"
                aria-label="Jump to section"
              >
                <button
                  type="button"
                  className={`sculpture-section-nav-chip ${activeMobileSection === '3d' ? 'is-active' : ''}`}
                  data-testid={
                    mobileStageCollapse.isShrunk
                      ? 'sculpture-mobile-expand-stage-btn'
                      : 'sculpture-nav-3d-btn'
                  }
                  onClick={() => scrollToModalSection('3d')}
                >
                  {mobileStageCollapse.isShrunk ? '↑ 3D' : '🧊 3D'}
                </button>
                <button
                  type="button"
                  className={`sculpture-section-nav-chip ${activeMobileSection === 'overview' ? 'is-active' : ''}`}
                  data-testid="sculpture-nav-overview-btn"
                  onClick={() => scrollToModalSection('overview')}
                >
                  🗺️ Overview
                </button>
                {canModifySculpture && (
                  <button
                    type="button"
                    className={`sculpture-section-nav-chip ${
                      activeMobileSection === 'modify' || studioOpen ? 'is-active' : ''
                    }`}
                    data-testid="sculpture-nav-modify-btn"
                    onClick={() => scrollToModalSection('modify')}
                  >
                    🎛️ Modify
                  </button>
                )}
                <button
                  type="button"
                  className={`sculpture-section-nav-chip ${activeMobileSection === 'metadata' ? 'is-active' : ''}`}
                  data-testid="sculpture-nav-metadata-btn"
                  onClick={() => scrollToModalSection('metadata')}
                >
                  📦 Metadata
                </button>
                <button
                  type="button"
                  className={`sculpture-section-nav-chip ${activeMobileSection === 'transfer' ? 'is-active' : ''}`}
                  data-testid="sculpture-nav-transfer-btn"
                  onClick={() => scrollToModalSection('transfer')}
                >
                  📤 Transfer
                </button>
              </nav>
            )}
          </div>
        )}

        {/* Left Studio Stage (Desktop) / Smooth-Scrolling 3D Stage (Mobile) */}
        <div
          className={`sculpture-modal-sticky-stage ${
            mobileStageCollapse.isShrunk ? 'is-mobile-shrunk' : ''
          }`.trim()}
          data-testid="sculpture-sticky-stage"
        >
          {!isCompactViewport && headerBarNode}

          {/* On desktop keep InlineIdentityPanel in left column; on mobile it sits cleanly below the 3D stage inside the unified scroll flow */}
          {!isCompactViewport && identityPanelNode}

          <div
            ref={stageShellRef}
            className={`preview-stage-shell ${showModelView3dMap ? 'has-large-art-3d-map' : ''} ${
              isResizingStageSplit ? 'is-resizing-split' : ''
            } ${mobileStageCollapse.isShrunk ? 'is-mobile-shrunk' : ''}`.trim()}
            data-large-art-3d-map={showModelView3dMap ? 'on' : 'off'}
            data-model-split-pct={
              showModelView3dMap ? String(Math.round(modelSplitRatio * 100)) : undefined
            }
            data-mobile-stage-height={
              isCompactViewport && !isPendingPreview ? String(mobileStageCollapse.heightPx) : undefined
            }
            style={
              showModelView3dMap
                ? {
                    '--model-split-top-weight': String(Math.round(modelSplitRatio * 1000) / 10),
                    '--model-split-bottom-weight': String(
                      Math.round((1 - modelSplitRatio) * 1000) / 10
                    )
                  }
                : undefined
            }
          >
            <SculptureViewer3D
              sculpture={sculpture}
              voxels={sculpture.voxels || []}
              height={
                isPendingPreview
                  ? isCompactViewport
                    ? 240
                    : 360
                  : isCompactViewport
                  ? showModelView3dMap
                    ? 196
                    : 204
                  : 520
              }
              fillHeight={!isPendingPreview}
              autoRotate={isPendingPreview ? previewSpin : !canModifySculpture && studioCameraFocus === 'model'}
              isometricFocus={isPendingPreview ? !showPendingLandView : studioCameraFocus === 'model'}
              cameraFocus={
                isPendingPreview ? (showPendingLandView ? 'land' : 'model') : studioCameraFocus
              }
              targetViewportAreaFraction={
                !isPendingPreview &&
                studioCameraFocus === 'model' &&
                ghostFocusedSculptureId &&
                ghostFocusedSculptureId === sculpture?.id
                  ? GHOST_SELECT_VIEWPORT_AREA_FRACTION
                  : null
              }
              resetViewTick={previewResetTick}
              liveTransform={
                isPendingPreview
                  ? previewLiveTransform
                  : canModifySculpture
                  ? viewerLiveTransform
                  : null
              }
              parcelVolume={placementVolume}
              siblingBoxes={viewerSiblingBoxes}
              showLandBounds={
                isPendingPreview
                  ? showPendingLandView
                  : hasLandVolumeForPreview && showLandBoundsPreview
              }
              showEditGizmo={!isPendingPreview && canModifySculpture && showGizmoHandles}
              showVerticalHeightBadge={isPendingPreview}
              maxSafeScale={maxSafeScale}
              moveRanges={moveRanges}
              placementBlocked={Boolean(!isPendingPreview && canModifySculpture && livePlacement && !livePlacement.ok)}
              unitSystem={unitSystem}
              minimalMobileHud={!isPendingPreview && isMobileViewer}
              seamlessBottom={showModelView3dMap}
              viewLabel="Model"
              onMobileResetOrigin={!isPendingPreview && isMobileViewer ? handleResetModelOriginView : null}
              cornerTopLeftExtra={
                !isPendingPreview ? (
                  <div className="viewer-corner-subrow">
                    <span className="viewer-corner-pill is-teal mono" data-testid="sculpture-corner-land-pill">
                      <XeroIcon emoji="📍" size={11} /> {scLandDisplayName}
                    </span>
                  </div>
                ) : null
              }
              cornerTopRight={
                !isPendingPreview ? (
                  <div
                    className="viewer-corner-stats viewer-corner-stats-info-wrap"
                    data-testid="sculpture-corner-stats"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <InfoTip
                      title="Model Stats & Breakdown"
                      mode="popover"
                      align="right"
                      className="viewer-stats-info-tip"
                    >
                      <div className="viewer-stats-popover-body" data-testid="sculpture-stats-popover">
                        <div className="viewer-stats-key-pills" data-testid="sculpture-stats-key-pills">
                          {sculpture.modelType === 'custom-3d' && sculpture.customModel ? (
                            <span className="viewer-corner-pill is-teal mono">
                              <XeroIcon emoji="🗿" size={11} />{' '}
                              {String(sculpture.customModel.format || 'glb').toUpperCase()}
                              {sculpture.meshStats?.triangleCount > 0 &&
                                ` · ${sculpture.meshStats.triangleCount.toLocaleString()} tris`}
                              {sculpture.meshStats?.hasDraco && ' · Draco'}
                              {sculpture.meshStats?.hasMeshopt && ' · Meshopt'}
                            </span>
                          ) : (
                            <span className="viewer-corner-pill mono">
                              <XeroIcon emoji="🧱" size={11} /> {sculpture.voxelCount} voxels
                            </span>
                          )}
                          <span className="viewer-corner-pill is-teal mono">
                            v{sculpture.currentRev || 1}
                          </span>
                          {sculpture.polScore != null && (
                            <span className="viewer-corner-pill is-gold mono">
                              <XeroIcon emoji="✅" size={11} /> PoL {sculpture.polScore}/100
                            </span>
                          )}
                          <span className="viewer-corner-pill is-pink mono">
                            <XeroIcon emoji="🪙" size={11} /> {sculpture.chain?.royaltyPercent || 5}% Fee
                          </span>
                          <span
                            className={`viewer-corner-pill ${
                              sculpture.layerRole === 'steward_stage' ? 'is-gold' : 'is-teal'
                            }`}
                          >
                            {sculpture.layerRole === 'steward_stage'
                              ? '🤖 Steward Stage'
                              : sculpture.qualifiesForContributorPool !== false
                              ? '🎨 2% Pool'
                              : '🌱 Micro (<3)'}
                          </span>
                          {Math.abs(currentSavedScale - 1) > 0.01 && (
                            <span className="viewer-corner-pill is-gold mono" data-testid="sculpture-scale-badge">
                              📐 {currentSavedScale.toFixed(2)}×
                            </span>
                          )}
                          <span
                            className="viewer-corner-pill is-gold mono"
                            data-testid="sculpture-vertical-height-badge"
                            title="Live measured vertical height at current rotation & scale"
                          >
                            ↕ Height: {formatShortLength(modelStatsHeightMetrics.effH, unitSystem)}
                            {modelStatsHeightMetrics.dy > 0.01 &&
                              ` · Top: ${formatShortLength(modelStatsHeightMetrics.topH, unitSystem)}`}
                            {modelStatsHeightMetrics.isTilted &&
                              ` · Tilt X ${Math.round(modelStatsHeightMetrics.pitchDeg)}° / Z ${Math.round(
                                modelStatsHeightMetrics.rollDeg
                              )}°`}
                          </span>
                          <span
                            className="viewer-corner-pill mono"
                            data-testid="sculpture-corner-transform-pill"
                          >
                            {canModifySculpture ? (
                              <>
                                <XeroIcon emoji="📏" size={11} /> {Number(editScale || 1).toFixed(2)}× ·{' '}
                                {formatSculptureDimensionTriple(
                                  activeScaleDims.w,
                                  activeScaleDims.h,
                                  activeScaleDims.d,
                                  unitSystem
                                )}{' '}
                                · Yaw {Math.round(Number(editOffset.yaw || 0))}°
                              </>
                            ) : (
                              <>
                                <XeroIcon emoji="📏" size={11} />{' '}
                                {formatSculptureDimensionTriple(
                                  activeScaleDims.w,
                                  activeScaleDims.h,
                                  activeScaleDims.d,
                                  unitSystem
                                )}
                                {Math.abs(modelStatsHeightMetrics.yawDeg) > 0.05 &&
                                  ` · Yaw ${Math.round(modelStatsHeightMetrics.yawDeg)}°`}
                              </>
                            )}
                          </span>
                          {(sculpture.anchorOffset?.dx ||
                            sculpture.anchorOffset?.dy ||
                            sculpture.anchorOffset?.dz ||
                            sculpture.anchorOffset?.yaw) ? (
                            <span className="viewer-corner-pill mono" data-testid="sculpture-corner-offset-pill">
                              📌{' '}
                              {formatOffsetTriple(
                                sculpture.anchorOffset.dx,
                                sculpture.anchorOffset.dy,
                                sculpture.anchorOffset.dz,
                                unitSystem
                              )}
                            </span>
                          ) : null}
                          {sculpture.hidden && (
                            <span className="viewer-corner-pill is-danger">🙈 Hidden</span>
                          )}
                          {parcelFrozen && (
                            <span className="viewer-corner-pill is-danger">❄️ Frozen</span>
                          )}
                          {isLandOwner && !isPropertyOwner && (
                            <span className="viewer-corner-pill is-gold">🏠 Land Owner</span>
                          )}
                          {isContributor && (
                            <span className="viewer-corner-pill is-gold">🤝 Contributor</span>
                          )}
                        </div>

                        <ul className="viewer-stats-explain-list" data-testid="sculpture-stats-explanations">
                          <li>
                            <strong>
                              {sculpture.modelType === 'custom-3d' ? 'Model Format & Triangles' : 'Voxels'}:
                            </strong>{' '}
                            {sculpture.modelType === 'custom-3d'
                              ? '3D file format and polygon count (Draco/Meshopt means compressed for fast loading).'
                              : 'Total 3D blocks painted into this voxel sculpture.'}
                          </li>
                          <li>
                            <strong>Version (v{sculpture.currentRev || 1}):</strong> Revision counter that
                            increments each time changes are saved.
                          </li>
                          {sculpture.polScore != null && (
                            <li>
                              <strong>PoL ({sculpture.polScore}/100):</strong> Proof of Location score
                              confirming real-world GPS &amp; AR presence when placed.
                            </li>
                          )}
                          <li>
                            <strong>{sculpture.chain?.royaltyPercent || 5}% Fee:</strong> Marketplace fee
                            split across Platform (5%), Land Steward (3%), and Human Contributors (2%).
                          </li>
                          <li>
                            <strong>
                              {sculpture.layerRole === 'steward_stage'
                                ? 'Steward Stage'
                                : sculpture.qualifiesForContributorPool !== false
                                ? '2% Pool'
                                : 'Micro (<3)'}
                              :
                            </strong>{' '}
                            {sculpture.layerRole === 'steward_stage'
                              ? 'Land steward centerpiece model placed on this parcel.'
                              : sculpture.qualifiesForContributorPool !== false
                              ? 'Qualifies for the 2% Human Contributor Pool and awakens/keeps land active.'
                              : 'Small micro piece under 3 blocks — add more blocks to qualify for the 2% pool.'}
                          </li>
                          {Math.abs(currentSavedScale - 1) > 0.01 && (
                            <li>
                              <strong>Scale ({currentSavedScale.toFixed(2)}×):</strong> Saved size multiplier
                              relative to the artwork&apos;s base dimensions.
                            </li>
                          )}
                          <li>
                            <strong>
                              {modelStatsHeightMetrics.isTilted ? 'Height & Tilt' : 'Height'}:
                            </strong>{' '}
                            Live vertical height
                            {modelStatsHeightMetrics.dy > 0.01
                              ? ' and top elevation above the ground'
                              : ''}
                            {modelStatsHeightMetrics.isTilted ? ', plus X / Z tilt angles' : ''} at the
                            current rotation and scale.
                          </li>
                          <li>
                            <strong>
                              {canModifySculpture || Math.abs(modelStatsHeightMetrics.yawDeg) > 0.05
                                ? 'Dimensions & Yaw'
                                : 'Dimensions'}
                              :
                            </strong>{' '}
                            Current width × height × depth footprint
                            {canModifySculpture
                              ? ', live scale multiplier, and horizontal yaw rotation.'
                              : Math.abs(modelStatsHeightMetrics.yawDeg) > 0.05
                              ? ' and horizontal yaw rotation.'
                              : '.'}
                          </li>
                          {(sculpture.anchorOffset?.dx ||
                            sculpture.anchorOffset?.dy ||
                            sculpture.anchorOffset?.dz ||
                            sculpture.anchorOffset?.yaw) ? (
                            <li>
                              <strong>Offset:</strong> Saved (X, Y, Z) distance from the Land center where
                              this model is positioned.
                            </li>
                          ) : null}
                          {sculpture.hidden && (
                            <li>
                              <strong>Hidden:</strong> Temporarily hidden from public AR &amp; map visitors.
                            </li>
                          )}
                          {parcelFrozen && (
                            <li>
                              <strong>Frozen:</strong> This land is frozen by its owner — new public edits
                              are paused.
                            </li>
                          )}
                          {(isLandOwner && !isPropertyOwner) && (
                            <li>
                              <strong>Land Owner:</strong> You own the host land and can reposition, scale,
                              hide, or moderate this artwork.
                            </li>
                          )}
                          {isContributor && (
                            <li>
                              <strong>Contributor:</strong> You placed this artwork on another steward&apos;s
                              land.
                            </li>
                          )}
                        </ul>
                      </div>
                    </InfoTip>
                  </div>
                ) : null
              }
              cornerBottomLeft={
                !isPendingPreview ? (
                  <div className="viewer-corner-controls" data-testid="sculpture-camera-controls">
                    <button
                      type="button"
                      className={`viewer-corner-btn ${studioCameraFocus === 'model' ? 'is-active' : ''}`}
                      data-testid="sculpture-focus-model-btn"
                      onClick={() => {
                        setGhostFocusedSculptureId('');
                        setStudioCameraFocus('model');
                        setPreviewResetTick((t) => t + 1);
                      }}
                      title="Zoom inside the land to fill the view with this model"
                    >
                      🎯 Focus Model
                    </button>
                    {hasLandVolumeForPreview && (
                      <button
                        type="button"
                        className={`viewer-corner-btn ${
                          studioCameraFocus === 'land' && showLandBoundsPreview ? 'is-active' : ''
                        }`}
                        data-testid="sculpture-fit-land-btn"
                        onClick={() => {
                          setGhostFocusedSculptureId('');
                          setShowLandBoundsPreview(true);
                          setStudioCameraFocus('land');
                          setPreviewResetTick((t) => t + 1);
                        }}
                        title="Pull back to see the full Land envelope"
                      >
                        📦 Fit Land
                      </button>
                    )}
                    {hasLandVolumeForPreview && (
                      <button
                        type="button"
                        className={`viewer-corner-btn ${showLandBoundsPreview ? 'is-active' : ''}`}
                        data-testid="sculpture-land-preview-toggle"
                        onClick={() => setShowLandBoundsPreview((v) => !v)}
                        title="Toggle 3D Land Bounds & neighboring items wireframe"
                      >
                        {showLandBoundsPreview ? '🧱 Bounds: ON' : '🧱 Bounds'}
                      </button>
                    )}
                    {canModifySculpture && (
                      <button
                        type="button"
                        className={`viewer-corner-btn ${showGizmoHandles ? 'is-active' : ''}`}
                        data-testid="sculpture-gizmo-toggle"
                        onClick={() => setShowGizmoHandles((v) => !v)}
                        title="Toggle 3D drag bars & corner points on artwork"
                      >
                        {showGizmoHandles ? '🎛️ Gizmo: ON' : '🎛️ Gizmo'}
                      </button>
                    )}
                    {canRefreshSculptureOg && sculpture?.id && (
                      <button
                        type="button"
                        className={`viewer-corner-btn${refreshingOgPreview ? ' is-spray-pending' : ''}`}
                        data-testid="sculpture-refresh-og-preview-btn"
                        disabled={refreshingOgPreview}
                        onClick={handleRefreshSculptureOgPreview}
                        title="Capture this 3D view as the social preview image for Signal, X & iMessage"
                        aria-label="Refresh 3D social preview"
                      >
                        {refreshingOgPreview ? (
                          <SprayCanPendingLoader size={14} label="Updating…" testId="refresh-og-spray-loader" />
                        ) : (
                          '📸 Refresh 3D Preview'
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="viewer-corner-btn"
                      data-testid="sculpture-cam-reset-btn"
                      onClick={() => setPreviewResetTick((t) => t + 1)}
                      title="Re-center current camera focus (or double-click model)"
                    >
                      ↺
                    </button>
                  </div>
                ) : null
              }
              captureSnapshotRef={viewerSnapshotRef}
              onModelBoundsMeasured={handleMeasuredBounds}
              onModelClick={!isPendingPreview && canModifySculpture ? handleModelStageClick : null}
              onTransformStart={!isPendingPreview && canModifySculpture ? handleGizmoTransformStart : null}
              onTransformChange={!isPendingPreview && canModifySculpture ? handleGizmoTransformChange : null}
              onSelectSibling={!isPendingPreview && user?.id ? handleSwitchToSiblingSculpture : null}
              switchingSiblingId={switchingSiblingId}
              isOwner={!isPendingPreview && canModerateLand}
              onEditArtwork={!isPendingPreview && canModerateLand ? handleFocusOwnerEdit : null}
              onRequestDeleteArtwork={
                !isPendingPreview && canModerateLand ? () => setDeleteConfirmModalOpen(true) : null
              }
              onCopyArtworkLink={
                !isPendingPreview && sculpture?.id
                  ? () => handleOpenSculptureShareHub('x')
                  : null
              }
              linkCopied={shareLinkCopied}
              canUndoEdit={undoStack.length > 0 && propBusy === '' && !switchingSiblingId}
              canRedoEdit={redoStack.length > 0 && propBusy === '' && !switchingSiblingId}
              canSaveArtwork={Boolean(
                !isPendingPreview &&
                  canModifySculpture &&
                  propBusy === '' &&
                  !switchingSiblingId &&
                  (pendingAutoResolveMove || !(livePlacement && !livePlacement.ok))
              )}
              savingArtwork={propBusy === 'save'}
              hasUnsavedChanges={hasUnsavedChanges || Boolean(pendingAutoResolveMove)}
              onUndoEdit={!isPendingPreview && canModifySculpture ? handleUndoEdit : null}
              onRedoEdit={!isPendingPreview && canModifySculpture ? handleRedoEdit : null}
              onSaveArtwork={!isPendingPreview && canModifySculpture ? handleSaveSculptureEdit : null}
            />

            {/* Adjustable middle seam divider between MODEL (top, main focus) and LAND (bottom) */}
            {showModelView3dMap && (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize Model and Land views"
                aria-valuemin={Math.round(MIN_MODEL_SPLIT_RATIO * 100)}
                aria-valuemax={Math.round(MAX_MODEL_SPLIT_RATIO * 100)}
                aria-valuenow={Math.round(modelSplitRatio * 100)}
                tabIndex={0}
                className={`sculpture-stage-split-bar ${isResizingStageSplit ? 'is-dragging' : ''}`}
                data-testid="sculpture-stage-split-bar"
                title="Drag up or down to resize Model and Land views (double-click to reset)"
                onPointerDown={handleStageSplitPointerDown}
                onDoubleClick={handleStageSplitReset}
                onKeyDown={handleStageSplitKeyDown}
              >
                <span className="sculpture-stage-split-grip" aria-hidden="true" />
              </div>
            )}

            {/* Combined Land strip: left ~2/3 2D map paired with right ~1/3 3D Land view */}
            {showModelView3dMap && (
              <div
                className={`sculpture-large-art-3d-map-wrap${hasCoords ? ' has-combined-2d-map' : ''}`}
                data-testid="sculpture-large-art-3d-map"
                data-combined-2d-3d={hasCoords ? 'true' : 'false'}
                aria-label="Combined 2D map and 3D land view"
              >
                {hasCoords && (
                  <div
                    className="mini-land-map-wrap is-stage-docked"
                    data-testid="mini-land-map-wrap"
                    data-boundary-source={miniMapBoundary?.hasVolumeBoundary ? 'volume' : 'bounds'}
                  >
                    <div className="mini-land-map-stage">
                      <div ref={setLandMapHostRef} className="mini-land-map" />
                      <span
                        className="viewport-corner-view-label"
                        data-testid="overview-map-view-label"
                        aria-label="2D map view"
                      >
                        <XeroIcon emoji="🗺️" size={12} />
                        <span>2D Map</span>
                      </span>
                      <div
                        className={`mini-land-map-info-corner ${
                          isMobileViewer || isCompactViewport ? 'has-reset-btn' : ''
                        }`.trim()}
                        data-testid="overview-map-info-corner"
                        onPointerDown={(e) => e.stopPropagation()}
                        onTouchStart={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                      >
                        <InfoTip title="Land & GPS" mode="popover" align="right">
                          <div className="mini-land-map-info-body" data-testid="overview-map-info-body">
                            <div className="mini-land-map-info-name">
                              <XeroIcon emoji="🗺️" size={12} /> <strong>{scLandDisplayName}</strong>
                            </div>
                            {sculpture?.lat != null && sculpture?.lng != null && (
                              <div className="mono mini-land-map-info-gps" data-testid="mini-land-map-gps">
                                GPS {Number(sculpture.lat).toFixed(5)}, {Number(sculpture.lng).toFixed(5)}
                              </div>
                            )}
                            {miniMapBoundary?.sw && (
                              <div className="mono mini-land-map-info-gps" data-testid="mini-land-map-sw">
                                SW {miniMapBoundary.sw[0].toFixed(5)},{miniMapBoundary.sw[1].toFixed(5)}
                              </div>
                            )}
                          </div>
                        </InfoTip>
                      </div>
                      {(isMobileViewer || isCompactViewport) && (
                        <button
                          type="button"
                          className="btn viewport-reset-origin-btn"
                          data-testid="mobile-overview-map-reset-origin-btn"
                          aria-label="Reset overview map origin view"
                          title="Reset to origin view"
                          onPointerDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleResetOverviewMapOrigin();
                          }}
                        >
                          <XeroIcon emoji="🎯" size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div className="sculpture-land-3d-pane" data-testid="sculpture-land-3d-pane">
                  <MobileIsometricMap
                    parcels={largeArtMapParcels}
                    sculptures={largeArtMapSculptures}
                    selectedParcelId={scParcelId}
                    selectedSculptureId={sculpture.id}
                    isDesktop={!isMobileViewer}
                    showcaseMode={false}
                    hideControls={true}
                    viewLabel="Land"
                    showResetOriginButton={Boolean(isMobileViewer || isCompactViewport)}
                  />
                </div>
              </div>
            )}

            {isPendingPreview && (
              <div className="preview-stage-toolbar" data-testid="preview-camera-toolbar">
                <div className="preview-stage-mode-group" role="group" aria-label="Preview camera view">
                  <button
                    type="button"
                    className={`preview-stage-chip ${!showPendingLandView ? 'is-active' : ''}`}
                    data-testid="preview-cam-iso-btn"
                    onClick={() => {
                      setPreviewViewMode('isometric');
                      setPreviewResetTick((t) => t + 1);
                    }}
                    title="Zoomed-in 3D view of the model"
                  >
                    🧊 Model
                  </button>
                  {hasLandVolumeForPreview && (
                    <button
                      type="button"
                      className={`preview-stage-chip ${showPendingLandView ? 'is-active' : ''}`}
                      data-testid="preview-cam-land-btn"
                      onClick={() => setPreviewViewMode('land')}
                      title="See where this model sits inside your land boundaries"
                    >
                      📦 On Land
                    </button>
                  )}
                </div>
                <div className="preview-stage-util-group">
                  <button
                    type="button"
                    className={`preview-stage-chip ${previewSpin ? 'is-active' : ''}`}
                    data-testid="preview-cam-spin-btn"
                    onClick={() => setPreviewSpin((s) => !s)}
                    title={previewSpin ? 'Pause turntable spin' : 'Slowly spin model'}
                  >
                    🔄 {previewSpin ? 'Spinning' : 'Spin'}
                  </button>
                  <button
                    type="button"
                    className="preview-stage-chip"
                    data-testid="preview-cam-reset-btn"
                    onClick={() => setPreviewResetTick((t) => t + 1)}
                    title="Reset 3D framing"
                  >
                    ↺ Reset
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Scrollable Modifiers & Details Body — Unified smooth scroll on mobile, right pane on desktop */}
        <div
          ref={scrollBodyRef}
          className={`sculpture-modal-scroll-body ${
            isPendingPreview ? 'is-pending-preview-body' : ''
          }`.trim()}
          data-testid="sculpture-scroll-body"
          onScroll={syncMobileScrollTop}
        >
        {isCompactViewport && identityPanelNode}
        {isPendingPreview ? (
          <div
            className="preview-approval-modal-card"
            data-testid="sculpture-preview-approval-bar"
          >
            <div className="preview-meta-strip">
              <span className="preview-meta-chip is-gold">⏳ Needs Approval</span>
              <span className="preview-meta-chip mono">
                {sculpture.modelType === 'custom-3d'
                  ? `${String(sculpture.customModel?.format || '3D').toUpperCase()} · ${Number(
                      sculpture.customModel?.scale || 1
                    )}×`
                  : `${sculpture.voxelCount || sculpture.voxels?.length || 0} blocks`}
              </span>
              {pendingSizeLabel && (
                <span className="preview-meta-chip mono" title="Estimated 3D dimensions">
                  📐 {pendingSizeLabel}
                </span>
              )}
              {pendingExpiryLabel && (
                <span className="preview-meta-chip mono">{pendingExpiryLabel}</span>
              )}
              <span className="preview-meta-hint">Drag to orbit · Scroll/pinch to zoom</span>
            </div>

            {sculpture.description && (
              <p className="preview-approval-desc">{sculpture.description}</p>
            )}

            {effectivePendingError?.message && (
              <div
                className="approval-inline-error"
                data-testid="preview-modal-approval-error"
                role="alert"
                style={{ marginTop: 8 }}
              >
                <div className="approval-inline-error-msg">⚠️ {effectivePendingError.message}</div>
                {effectivePendingError.code === 'exceeds_land_bounds' &&
                  Number(effectivePendingError.maxSafeScale) >= 0.001 && (
                    <button
                      type="button"
                      className={`btn btn-xs btn-primary ${activePendingAction === 'autofit' ? 'is-spray-pending' : ''}`.trim()}
                      data-testid="preview-modal-autofit-btn"
                      disabled={effectivePendingBusy}
                      onClick={() => handlePreviewApprove({ autoFitScale: true })}
                    >
                      {activePendingAction === 'autofit' ? (
                        <SprayCanPendingLoader
                          size={15}
                          label="Fitting & Minting…"
                          testId="preview-autofit-spray-loader"
                        />
                      ) : (
                        `📐 Auto-Fit (${effectivePendingError.maxSafeScale}×) & Approve`
                      )}
                    </button>
                  )}
              </div>
            )}

            <div className="preview-approval-modal-actions">
              <button
                type="button"
                className={`btn btn-primary preview-approve-primary-btn ${
                  activePendingAction === 'approve' ? 'is-spray-pending' : ''
                }`.trim()}
                data-testid="preview-modal-approve-btn"
                disabled={effectivePendingBusy}
                onClick={() => handlePreviewApprove()}
              >
                {activePendingAction === 'approve' ? (
                  <SprayCanPendingLoader
                    size={17}
                    label="Approving & Minting…"
                    testId="preview-approve-spray-loader"
                  />
                ) : (
                  '✅ Approve & Mint'
                )}
              </button>
              <button
                type="button"
                className={`btn btn-danger ${
                  activePendingAction === 'reject' ? 'is-spray-pending' : ''
                }`.trim()}
                data-testid="preview-modal-reject-btn"
                disabled={effectivePendingBusy}
                onClick={handlePreviewReject}
              >
                {activePendingAction === 'reject' ? (
                  <SprayCanPendingLoader
                    size={16}
                    label="Rejecting…"
                    testId="preview-reject-spray-loader"
                  />
                ) : (
                  '✕ Reject'
                )}
              </button>
              {onSelectParcel && sculpture.parcelId && (
                <button
                  type="button"
                  className="btn btn-ghost preview-open-land-btn"
                  data-testid="preview-modal-open-land-btn"
                  onClick={() => {
                    const pid = sculpture.parcelId;
                    const found =
                      (allParcels || []).find(
                        (p) => String(p?.parcelId || '').toUpperCase() === String(pid).toUpperCase()
                      ) ||
                      parcelDetail || { parcelId: pid };
                    onClose?.();
                    onSelectParcel(found);
                  }}
                >
                  📍 Open Land →
                </button>
              )}
            </div>
          </div>
        ) : (
        <>
        {/* 1. Overview (compact summary when 2D map is docked side-by-side with 3D Land in the stage) */}
        <SculptureOverviewPanel
          sculpture={sculpture}
          scLandDisplayName={scLandDisplayName}
          hasCoords={hasCoords}
          hideMap={showModelView3dMap}
          landMapHostRef={setLandMapHostRef}
          miniMapBoundary={miniMapBoundary}
          geo={geo}
          elevation={elevation}
          solar={solar}
          unitSystem={unitSystem}
          googleMapsUrl={isWithinDirectionsRange(distanceMeters) ? googleMapsUrl : ''}
          distanceLabel={distanceLabel}
          showResetOriginButton={Boolean(isMobileViewer || isCompactViewport)}
          onResetOverviewMap={handleResetOverviewMapOrigin}
        />

        {/* 1b. Save Artwork Changes Panel (separate panel ABOVE Modify, open by default) */}
        {canModifySculpture && (
          <section
            className="card sculpture-panel sculpture-save-panel"
            data-testid="sculpture-save-panel"
            data-save-panel-open="true"
            aria-label="Save Artwork Changes"
          >
            <div className="sculpture-save-panel-row">
              <div className="sculpture-save-panel-heading">
                <strong style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <XeroIcon emoji="💾" size={15} /> Save Artwork Changes
                </strong>
                {(hasUnsavedChanges || pendingAutoResolveMove) && (
                  <span
                    className="sculpture-unsaved-badge"
                    data-testid="sculpture-unsaved-badge"
                    title="Press Save or click an editable scene ghost to save · Press Esc to exit without saving"
                  >
                    {pendingAutoResolveMove
                      ? `Ready to move → ${pendingAutoResolveMove.landName}`
                      : 'Unsaved'}
                  </span>
                )}
              </div>
              <button
                type="button"
                className={`btn btn-primary${propBusy === 'save' ? ' is-spray-pending' : ''}`}
                data-testid="sculpture-save-transform-btn"
                disabled={
                  propBusy !== '' ||
                  Boolean(!pendingAutoResolveMove && livePlacement && !livePlacement.ok)
                }
                onClick={handleSaveSculptureEdit}
              >
                {propBusy === 'save' ? (
                  <SprayCanPendingLoader size={16} label="Saving…" testId="sculpture-save-spray-loader" />
                ) : (
                  <>
                    <XeroIcon emoji="💾" size={14} />{' '}
                    {pendingAutoResolveMove
                      ? `Move to ${pendingAutoResolveMove.landName} & Save`
                      : 'Save Artwork Changes'}
                  </>
                )}
              </button>
            </div>

            {pendingAutoResolveMove && (
              <div
                className="sculpture-placement-status is-pushing"
                data-testid="sculpture-pending-land-move"
                role="status"
              >
                <span>
                  🗺️ {pendingAutoResolveMove.summary || `Ready to move to "${pendingAutoResolveMove.landName}".`}
                </span>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={propBusy !== ''}
                  onClick={() => setPendingAutoResolveMove(null)}
                >
                  Cancel Move
                </button>
              </div>
            )}

            {/* Positioning errors ONLY — concise summary with extra details inside (i) InfoTip */}
            {hasPositioningError && placementIssue && (
              <div
                className="sculpture-placement-status is-blocked"
                data-testid="sculpture-placement-blocked"
                role="alert"
              >
                <div className="sculpture-placement-summary-row">
                  <span data-testid="sculpture-placement-summary">⛔ {placementIssue.summary}</span>
                  <span data-testid="sculpture-placement-info-tip">
                    <InfoTip title={placementIssue.detailTitle} mode="popover" align="right">
                      <div data-testid="sculpture-placement-info-body">
                        <p style={{ margin: '0 0 6px' }}>{placementIssue.detailText}</p>
                        <p style={{ margin: 0 }}>
                          Tap <strong>Auto Resolve</strong> to preview a clean fit, or{' '}
                          <strong>Auto Resolve &amp; Save</strong> to fit and save right away.
                        </p>
                      </div>
                    </InfoTip>
                  </span>
                </div>
                <div className="sculpture-autoresolve-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    data-testid="sculpture-auto-resolve-btn"
                    disabled={propBusy !== ''}
                    onClick={() => handleAutoResolvePlacement({ andSave: false })}
                  >
                    ✨ Auto Resolve
                  </button>
                  <button
                    type="button"
                    className={`btn btn-xs btn-primary${propBusy === 'save' ? ' is-spray-pending' : ''}`}
                    data-testid="sculpture-auto-resolve-save-btn"
                    disabled={propBusy !== ''}
                    onClick={() => handleAutoResolvePlacement({ andSave: true })}
                  >
                    {propBusy === 'save' ? (
                      <SprayCanPendingLoader size={15} label="Resolving & Saving…" testId="sculpture-autoresolve-spray-loader" />
                    ) : (
                      '💾 Auto Resolve & Save'
                    )}
                  </button>
                </div>
              </div>
            )}

            {propNotice && (
              <div
                className="mono settings-inline-saved"
                data-testid="sculpture-save-notice"
                role="status"
              >
                ✅ {propNotice}
              </div>
            )}
            {propError && !hasPositioningError && (
              <div className="mono" role="alert" style={{ fontSize: 12, color: 'var(--danger, #ff5e7e)' }}>
                {propError}
              </div>
            )}
          </section>
        )}

        {/* 2. Modify Panel (starts collapsed; auto-opens on clicking the 3D model, dragging a gizmo, or expanding manually) */}
        {canModifySculpture ? (
          <section
            ref={studioPanelRef}
            className="card sculpture-panel sculpture-transform-studio sculpture-section-anchor"
            data-testid="sculpture-transform-studio"
            data-unit-system={unitSystem}
            data-modify-open={studioOpen ? 'true' : 'false'}
            aria-label="Modify"
          >
            <div
              className="sculpture-studio-header is-clickable"
              onClick={() => setStudioOpen((v) => !v)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <XeroIcon emoji="🎛️" size={15} /> Modify
                </strong>
                <span className="badge gold" style={{ fontSize: 10 }}>
                  {isPropertyOwner ? 'Owner' : isLandOwner ? 'Land Owner' : 'Contributor'}
                </span>
              </div>
              <div
                style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}
                onClick={(e) => e.stopPropagation()}
              >
                {studioOpen && (
                  <>
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="sculpture-undo-btn"
                      disabled={undoStack.length === 0 || propBusy !== '' || Boolean(switchingSiblingId)}
                      onClick={handleUndoEdit}
                      title={
                        undoStack.length > 0
                          ? `Undo ${undoStack[undoStack.length - 1]?.label || 'edit'} (Ctrl+Z)`
                          : 'Nothing to undo (Ctrl+Z)'
                      }
                    >
                      ↩ Undo
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="sculpture-redo-btn"
                      disabled={redoStack.length === 0 || propBusy !== '' || Boolean(switchingSiblingId)}
                      onClick={handleRedoEdit}
                      title={
                        redoStack.length > 0
                          ? `Redo ${redoStack[redoStack.length - 1]?.label || 'edit'} (Ctrl+Shift+Z / Ctrl+Y)`
                          : 'Nothing to redo (Ctrl+Shift+Z / Ctrl+Y)'
                      }
                    >
                      ↪ Redo
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-xs"
                  data-testid="sculpture-studio-toggle"
                  aria-expanded={studioOpen}
                  onClick={() => setStudioOpen((v) => !v)}
                >
                  {studioOpen ? '▾ Close' : '▸ Open'}
                </button>
              </div>
            </div>

            {studioOpen && (
              <form onSubmit={handleSaveSculptureEdit} noValidate className="sculpture-studio-form">
                {/* Live Scale Controls */}
                <div className="sculpture-transform-block">
                  <div className="sculpture-transform-row-head">
                    <label htmlFor="sculpture-scale-slider" style={{ fontWeight: 700, fontSize: 12 }}>
                      📐 Scale ({Number(editScale || 1).toFixed(2)}×)
                    </label>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }} data-testid="sculpture-scale-dims-summary">
                      {formatSculptureDimensionTriple(
                        activeScaleDims.w,
                        activeScaleDims.h,
                        activeScaleDims.d,
                        unitSystem
                      )}{' '}
                      inside{' '}
                      {formatDimensionTriple(
                        placementVolume.widthMeters,
                        placementVolume.depthMeters,
                        placementVolume.heightMeters,
                        unitSystem,
                        { compact: true }
                      )}{' '}
                      land (max safe {maxSafeScale.toFixed(2)}×)
                    </span>
                  </div>
                  <div className="sculpture-slider-line">
                    <input
                      id="sculpture-scale-slider"
                      type="range"
                      data-testid="sculpture-scale-slider"
                      aria-label="Scale artwork"
                      min={MIN_ARTWORK_SCALE}
                      max={Math.max(MIN_ARTWORK_SCALE + 0.1, maxSafeScale)}
                      step="0.05"
                      value={Math.min(Math.max(MIN_ARTWORK_SCALE, Number(editScale || 1)), Math.max(MIN_ARTWORK_SCALE + 0.1, maxSafeScale))}
                      onPointerDown={() => beginEditGesture('scale', 'Scale')}
                      onChange={(e) =>
                        updateEditScale(Number(e.target.value), {
                          label: 'Scale',
                          coalesceKey: 'scale'
                        })
                      }
                    />
                    <input
                      type="number"
                      className="input mono sculpture-num-input"
                      data-testid="sculpture-scale-input"
                      aria-label="Scale multiplier"
                      min={MIN_ARTWORK_SCALE}
                      max={Math.max(60, maxScaleForLand)}
                      step="any"
                      value={editScale}
                      onChange={(e) =>
                        updateEditScale(Number(e.target.value || MIN_ARTWORK_SCALE), {
                          label: 'Scale',
                          coalesceKey: 'scale-input'
                        })
                      }
                    />
                  </div>
                  <div className="sculpture-scale-presets">
                    {[0.5, 1, 1.5, 2].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={`btn btn-xs ${
                          Math.abs(Number(editScale) - preset) < 0.03 ? 'btn-primary' : ''
                        }`}
                        disabled={preset > maxSafeScale + 0.001}
                        onClick={() => updateEditScale(preset, { label: `Scale ${preset}×` })}
                      >
                        {preset}×
                      </button>
                    ))}
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      data-testid="sculpture-fit-max-scale-btn"
                      onClick={() => updateEditScale(maxSafeScale, { label: 'Max Safe Scale' })}
                    >
                      ✨ Max Safe ({maxSafeScale.toFixed(2)}×)
                    </button>
                  </div>
                </div>

                {/* Move Position (X, Z, Y) & Rotate Sliders */}
                <div className="sculpture-move-grid">
                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>↔ Move X (East/West)</span>
                      <span className="mono" data-testid="sculpture-move-dx-readout">
                        {dxDisplay.toFixed(2)} {lengthUnit}
                      </span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-move-dx"
                        aria-label="Move X East West"
                        min={minDxDisplay}
                        max={maxDxDisplay}
                        step={moveSliderStep}
                        value={Math.min(maxDxDisplay, Math.max(minDxDisplay, dxDisplay))}
                        onPointerDown={() => beginEditGesture('dx', 'Move X')}
                        onChange={(e) =>
                          updateEditOffset(
                            { dx: unitLengthToMeters(Number(e.target.value), unitSystem) },
                            { label: 'Move X', coalesceKey: 'dx' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        data-testid="sculpture-move-dx-input"
                        aria-label={`dx (${lengthUnit})`}
                        step="any"
                        value={dxDisplay}
                        onChange={(e) =>
                          updateEditOffset(
                            { dx: unitLengthToMeters(Number(e.target.value || 0), unitSystem) },
                            { label: 'Move X', coalesceKey: 'dx-input' }
                          )
                        }
                      />
                    </div>
                  </label>

                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>↕ Move Z (North/South)</span>
                      <span className="mono" data-testid="sculpture-move-dz-readout">
                        {dzDisplay.toFixed(2)} {lengthUnit}
                      </span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-move-dz"
                        aria-label="Move Z North South"
                        min={minDzDisplay}
                        max={maxDzDisplay}
                        step={moveSliderStep}
                        value={Math.min(maxDzDisplay, Math.max(minDzDisplay, dzDisplay))}
                        onPointerDown={() => beginEditGesture('dz', 'Move Z')}
                        onChange={(e) =>
                          updateEditOffset(
                            { dz: unitLengthToMeters(Number(e.target.value), unitSystem) },
                            { label: 'Move Z', coalesceKey: 'dz' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        data-testid="sculpture-move-dz-input"
                        aria-label={`dz (${lengthUnit})`}
                        step="any"
                        value={dzDisplay}
                        onChange={(e) =>
                          updateEditOffset(
                            { dz: unitLengthToMeters(Number(e.target.value || 0), unitSystem) },
                            { label: 'Move Z', coalesceKey: 'dz-input' }
                          )
                        }
                      />
                    </div>
                  </label>

                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>⬆️ Height Y (Elevation)</span>
                      <span className="mono" data-testid="sculpture-move-dy-readout">
                        {dyDisplay.toFixed(2)} {lengthUnit}
                      </span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-move-dy"
                        aria-label="Move Y Height"
                        min={0}
                        max={maxDyDisplay}
                        step={moveSliderStep}
                        value={Math.min(maxDyDisplay, Math.max(0, dyDisplay))}
                        onPointerDown={() => beginEditGesture('dy', 'Height Y')}
                        onChange={(e) =>
                          updateEditOffset(
                            { dy: unitLengthToMeters(Number(e.target.value), unitSystem) },
                            { label: 'Height Y', coalesceKey: 'dy' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        data-testid="sculpture-move-dy-input"
                        aria-label={`dy (${lengthUnit})`}
                        step="any"
                        value={dyDisplay}
                        onChange={(e) =>
                          updateEditOffset(
                            { dy: unitLengthToMeters(Number(e.target.value || 0), unitSystem) },
                            { label: 'Height Y', coalesceKey: 'dy-input' }
                          )
                        }
                      />
                    </div>
                  </label>

                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>↻ Rotate (Yaw)</span>
                      <span className="mono">{Math.round(Number(editOffset.yaw || 0))}°</span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-rotate-yaw"
                        aria-label="Rotate Yaw Degrees"
                        min={-180}
                        max={180}
                        step="5"
                        value={Math.min(180, Math.max(-180, Number(editOffset.yaw || 0)))}
                        onPointerDown={() => beginEditGesture('yaw', 'Rotate Yaw')}
                        onChange={(e) =>
                          updateEditOffset(
                            { yaw: Number(e.target.value) },
                            { label: 'Rotate Yaw', coalesceKey: 'yaw' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        aria-label="yaw (°)"
                        step="15"
                        value={editOffset.yaw}
                        onChange={(e) =>
                          updateEditOffset(
                            { yaw: Number(e.target.value || 0) },
                            { label: 'Rotate Yaw', coalesceKey: 'yaw-input' }
                          )
                        }
                      />
                    </div>
                  </label>

                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>↕ Tilt Vertical (Pitch X)</span>
                      <span className="mono">{Math.round(Number(editOffset.pitch || 0))}°</span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-rotate-pitch"
                        aria-label="Tilt Vertical Pitch X Degrees"
                        min={-180}
                        max={180}
                        step="5"
                        value={Math.min(180, Math.max(-180, Number(editOffset.pitch || 0)))}
                        onPointerDown={() => beginEditGesture('pitch', 'Tilt Pitch')}
                        onChange={(e) =>
                          updateEditOffset(
                            { pitch: Number(e.target.value) },
                            { label: 'Tilt Pitch', coalesceKey: 'pitch' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        data-testid="sculpture-rotate-pitch-input"
                        aria-label="pitch (°)"
                        min={-180}
                        max={180}
                        step="5"
                        value={editOffset.pitch}
                        onChange={(e) =>
                          updateEditOffset(
                            { pitch: tiltToDegrees(e.target.value || 0) },
                            { label: 'Tilt Pitch', coalesceKey: 'pitch-input' }
                          )
                        }
                      />
                    </div>
                  </label>

                  <label className="sculpture-axis-control">
                    <div className="sculpture-axis-label">
                      <span>🔄 Tilt Sideways (Roll Z)</span>
                      <span className="mono">{Math.round(Number(editOffset.roll || 0))}°</span>
                    </div>
                    <div className="sculpture-slider-line">
                      <input
                        type="range"
                        data-testid="sculpture-rotate-roll"
                        aria-label="Tilt Sideways Roll Z Degrees"
                        min={-180}
                        max={180}
                        step="5"
                        value={Math.min(180, Math.max(-180, Number(editOffset.roll || 0)))}
                        onPointerDown={() => beginEditGesture('roll', 'Tilt Roll')}
                        onChange={(e) =>
                          updateEditOffset(
                            { roll: Number(e.target.value) },
                            { label: 'Tilt Roll', coalesceKey: 'roll' }
                          )
                        }
                      />
                      <input
                        type="number"
                        className="input mono sculpture-num-input"
                        data-testid="sculpture-rotate-roll-input"
                        aria-label="roll (°)"
                        min={-180}
                        max={180}
                        step="5"
                        value={editOffset.roll}
                        onChange={(e) =>
                          updateEditOffset(
                            { roll: tiltToDegrees(e.target.value || 0) },
                            { label: 'Tilt Roll', coalesceKey: 'roll-input' }
                          )
                        }
                      />
                    </div>
                  </label>
                </div>

                {/* Vertical Tilt Presets & Live Vertical Height Measurement Bar */}
                <div
                  className="sculpture-vertical-measure-bar"
                  data-testid="sculpture-vertical-measure-readout"
                >
                  <div className="sculpture-vertical-measure-stats">
                    <strong>
                      📏 Vertical Height:{' '}
                      <span className="mono" data-testid="sculpture-vertical-height-value">
                        {formatShortLength(activeScaleDims.h, unitSystem)}
                      </span>
                    </strong>
                    <span className="mono sculpture-vertical-dims-sub">
                      ({formatShortLength(activeScaleDims.w, unitSystem)} W ×{' '}
                      {formatShortLength(activeScaleDims.h, unitSystem)} H ×{' '}
                      {formatShortLength(activeScaleDims.d, unitSystem)} D · ceiling{' '}
                      {formatShortLength(placementVolume.heightMeters, unitSystem)})
                    </span>
                  </div>
                  <div className="sculpture-vertical-presets">
                    <button
                      type="button"
                      className={`btn btn-xs ${
                        Math.abs(Number(editOffset.pitch || 0) - 90) < 1 &&
                        Math.abs(Number(editOffset.roll || 0)) < 1
                          ? 'btn-primary'
                          : ''
                      }`}
                      data-testid="sculpture-stand-vertical-x-btn"
                      onClick={() =>
                        updateEditOffset({ pitch: 90, roll: 0 }, { label: 'Stand Vertical (+90° X)' })
                      }
                      title="Stand sculpture upright 90° around X axis to measure vertical height"
                    >
                      ↕ Stand Vertical (+90° X)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-xs ${
                        Math.abs(Number(editOffset.roll || 0) - 90) < 1 &&
                        Math.abs(Number(editOffset.pitch || 0)) < 1
                          ? 'btn-primary'
                          : ''
                      }`}
                      data-testid="sculpture-stand-vertical-z-btn"
                      onClick={() =>
                        updateEditOffset({ pitch: 0, roll: 90 }, { label: 'Stand Side (+90° Z)' })
                      }
                      title="Stand sculpture upright 90° around Z axis to measure side length vertically"
                    >
                      ↕ Stand Side (+90° Z)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-xs ${
                        Math.abs(Number(editOffset.pitch || 0)) < 1 &&
                        Math.abs(Number(editOffset.roll || 0)) < 1
                          ? 'btn-primary'
                          : ''
                      }`}
                      data-testid="sculpture-level-flat-btn"
                      onClick={() =>
                        updateEditOffset({ pitch: 0, roll: 0 }, { label: 'Level Flat (0°)' })
                      }
                      title="Reset vertical tilt (Pitch & Roll) back to 0°"
                    >
                      📐 Level Flat (0°)
                    </button>
                  </div>
                </div>

                {/* Secondary Modify Actions (Save Artwork Changes lives in its own panel above Modify) */}
                <div className="sculpture-studio-actions">
                  <button
                    type="button"
                    className="btn"
                    data-testid="sculpture-reset-transform-btn"
                    disabled={propBusy !== ''}
                    onClick={() => {
                      recordUndoCheckpoint('Center & 1×');
                      setPendingAutoResolveMove(null);
                      const resetOff = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 };
                      currentEditSnapshotRef.current = {
                        ...currentEditSnapshotRef.current,
                        scale: 1,
                        offset: resetOff
                      };
                      setEditOffset(resetOff);
                      setEditScale(1);
                    }}
                  >
                    ↺ Center &amp; 1×
                  </button>
                  {onModifyInCanvas && sculpture.modelType !== 'custom-3d' && (
                    <button
                      type="button"
                      className="btn"
                      disabled={propBusy !== ''}
                      onClick={() => {
                        onClose?.();
                        onModifyInCanvas(sculpture);
                      }}
                    >
                      <XeroIcon emoji="🖌️" size={14} /> Modify 3D Blocks on AR Canvas
                    </button>
                  )}
                  {canModerateLand && (
                    <button
                      type="button"
                      className="btn"
                      data-testid="sculpture-visibility-btn"
                      disabled={propBusy !== ''}
                      onClick={handleToggleSculptureVisibility}
                    >
                      {sculpture.hidden ? '👁️ Unhide Artwork' : '🙈 Hide Artwork'}
                    </button>
                  )}
                  {canModerateLand &&
                    (confirmRemove ? (
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <button
                          type="button"
                          className={`btn btn-danger${propBusy === 'delete' ? ' is-spray-pending' : ''}`}
                          data-testid="sculpture-confirm-remove-btn"
                          disabled={propBusy !== ''}
                          onClick={handleDeleteOwnedSculpture}
                        >
                          {propBusy === 'delete' ? (
                            <SprayCanPendingLoader size={15} label="Removing…" testId="sculpture-remove-spray-loader" />
                          ) : (
                            'Confirm Remove'
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={propBusy !== ''}
                          onClick={() => setConfirmRemove(false)}
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-danger"
                        data-testid="sculpture-remove-btn"
                        disabled={propBusy !== ''}
                        onClick={() => setConfirmRemove(true)}
                      >
                        <XeroIcon emoji="🗑️" size={14} /> Remove Artwork
                      </button>
                    ))}
                </div>
              </form>
            )}
          </section>
        ) : null}

        {/* 3. Triggers, Surface Links & Transport — signed-in visitors only (hidden behind Sign In gate on shared views) */}
        {Boolean(user) && sculpture?.parcelId && (
          <PrimitivesPanel
            parcelId={sculpture.parcelId}
            sculptureId={sculpture.id}
            sculpture={sculpture}
            user={user}
            userLocation={userLocation}
            compact={Boolean(isMobileViewer)}
          />
        )}

        {/* 4. Metadata (collapsed by default) with nested "Proof of Location" */}
        <SculptureMetadataPanel
          sculpture={sculpture}
          ownerAddr={ownerAddr}
          elevation={elevation}
          sensors={sensors}
          parcelFrozen={parcelFrozen}
          config={config}
          isPropertyOwner={isPropertyOwner}
          isMobile={Boolean(isMobileViewer)}
          glbUrl={glbUrl}
          tokenMetaUrl={tokenMetaUrl}
          explorerContractUrl={explorerContractUrl}
          explorerTxUrl={explorerTxUrl}
          explorerTokenUrl={explorerTokenUrl}
          busyAction={busyAction}
          onAddToWallet={handleAddToWallet}
          onSyncOwner={handleSyncOwner}
          onRolledBack={(res) => {
            if (res?.sculpture) {
              setSculpture(res.sculpture);
              onSculptureUpdated?.(res.sculpture);
              setPropNotice(
                `Rolled back to v${res.restoredFromRev} (now v${res.revNum}) · ERC-4906 MetadataUpdate emitted.`
              );
            }
          }}
          nftNotice={nftNotice}
          nftError={nftError}
          forceOpenTick={metadataOpenTick}
        />

        {/* Signed-out Shared View Gate: covers triggers, links, transfer & edit actions cleanly below collapsed Metadata */}
        {!user && (
          <section
            className="card sculpture-guest-signin-bar"
            data-testid="sculpture-guest-signin-bar"
            aria-label="Sign in for interactive actions"
          >
            <div className="sculpture-guest-signin-copy">
              <strong>
                <XeroIcon emoji="🔐" size={14} /> Sign in to unlock actions
              </strong>
              <span>
                Sign in to interact with triggers &amp; links, transfer items, add 3D art, or edit
                artworks on lands you own.
              </span>
            </div>
            {onRequestLogin && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="sculpture-signin-btn"
                onClick={onRequestLogin}
              >
                Sign In
              </button>
            )}
          </section>
        )}

        {/* 5. Transfer — signed-in visitors only (hidden behind Sign In gate on shared views) */}
        {Boolean(user) && (
          <SculptureTransferPanel
            sculpture={sculpture}
            user={user}
            ownerAddr={ownerAddr}
            isEmbeddedOwner={isEmbeddedOwner}
            isPropertyOwner={isPropertyOwner}
            transfers={transfers}
            explorerBaseUrl={config?.chain?.network?.explorerUrl || config?.chain?.network?.explorer || ''}
            busyAction={busyAction}
            onExecuteEmbeddedTransfer={handleEmbeddedTransfer}
            onExecuteExternalTransfer={handleExternalWalletTransfer}
            transferError={transferError}
            lastSentTransfer={lastSentTransfer}
            forceOpenTick={transferOpenTick}
          />
        )}

        {/* 6. Land Owner Controls (collapsible to keep workspace tidy) */}
        {canModerateLand && (
          <section
            className="card sculpture-panel sculpture-owner-controls-panel"
            data-testid="sculpture-owner-controls-panel"
            aria-label="Land Owner Controls"
          >
            <div
              className="sculpture-panel-header is-clickable"
              onClick={() => setOwnerControlsOpen((v) => !v)}
            >
              <div className="sculpture-panel-heading">
                <XeroIcon emoji="🏠" size={17} />
                <span>Land Owner Controls</span>
                <span className="badge gold" style={{ fontSize: 10 }}>
                  {scLandDisplayName}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-xs"
                data-testid="owner-controls-toggle"
                aria-expanded={ownerControlsOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setOwnerControlsOpen((v) => !v);
                }}
              >
                {ownerControlsOpen ? '▾ Hide' : '▸ Open'}
              </button>
            </div>

            {ownerControlsOpen && (
              <div className="sculpture-panel-body">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {onOpenAddLandItem && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onClose?.();
                        onOpenAddLandItem(sculpture.parcelId);
                      }}
                    >
                      + Add 3D Item (Agent Prompt)
                    </button>
                  )}
                  {onOpenLandManagement && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        onClose?.();
                        onOpenLandManagement(sculpture.parcelId);
                      }}
                    >
                      <XeroIcon emoji="🗺️" size={14} /> Land Management
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn btn-sm ${parcelFrozen ? 'btn-primary' : ''}`}
                    disabled={propBusy !== ''}
                    onClick={handleToggleFreezeLand}
                  >
                    {parcelFrozen ? '🔓 Unfreeze Land' : '❄️ Freeze Land'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={propBusy !== ''}
                    onClick={handleCopyOwnerPrompt}
                  >
                    <XeroIcon emoji="📋" size={14} />{' '}
                    {promptCopied ? 'Copied MCP Prompt!' : 'Copy Property Owner MCP Prompt'}
                  </button>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: '1px solid rgba(255,255,255,0.08)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--accent-gold)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6
                      }}
                    >
                      <XeroIcon emoji="📌" size={14} /> Pinned Message (In-Person Visitors Only)
                      {!isMobileViewer && pinBatchInfo?.ipfsCid && (
                        <InfoTip title="IPFS Storage" mode="popover">
                          <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                            ipfs://{pinBatchInfo.ipfsCid} · v{pinBatchInfo.batchSeq}
                          </span>
                        </InfoTip>
                      )}
                    </span>
                  </div>

                  {modalPins.map((pin) => (
                    <div
                      key={pin.id}
                      className="card"
                      style={{ padding: '7px 9px', borderColor: 'rgba(255, 209, 102, 0.32)' }}
                    >
                      {editModalPinId === pin.id ? (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            className="input"
                            maxLength={500}
                            value={editModalPinText}
                            onChange={(e) => setEditModalPinText(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ fontSize: 11 }}
                            disabled={propBusy !== ''}
                            onClick={async () => {
                              const txt = editModalPinText.trim();
                              if (!txt) return;
                              await saveOwnerPinnedIpfsBatch(
                                modalPins.map((m) =>
                                  m.id === pin.id ? { ...m, text: txt, updatedAt: new Date().toISOString() } : m
                                )
                              );
                              setEditModalPinId('');
                              setEditModalPinText('');
                            }}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ fontSize: 11 }}
                            onClick={() => setEditModalPinId('')}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <div style={{ fontSize: 12 }}>{pin.text}</div>
                          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '2px 6px', fontSize: 10 }}
                              disabled={propBusy !== ''}
                              onClick={() => {
                                setEditModalPinId(pin.id);
                                setEditModalPinText(pin.text);
                              }}
                            >
                              <XeroIcon emoji="✏️" size={10} /> Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger"
                              style={{ padding: '2px 6px', fontSize: 10 }}
                              disabled={propBusy !== ''}
                              onClick={() =>
                                saveOwnerPinnedIpfsBatch(modalPins.filter((m) => m.id !== pin.id))
                              }
                            >
                              <XeroIcon emoji="🗑️" size={10} /> Remove
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}

                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      maxLength={500}
                      value={pinDraftText}
                      onChange={(e) => setPinDraftText(e.target.value)}
                      placeholder="Write a pinned message for in-person visitors..."
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={propBusy !== '' || !pinDraftText.trim()}
                      onClick={async () => {
                        const txt = pinDraftText.trim();
                        if (!txt) return;
                        const nowIso = new Date().toISOString();
                        await saveOwnerPinnedIpfsBatch([
                          ...modalPins,
                          {
                            id: crypto.randomUUID(),
                            text: txt,
                            authorName: resolveAuthorHandleForStorage(user, 'Land Holder'),
                            authorUsername: user?.username || '',
                            authorAvatar: resolveSafeUserAvatar(user?.avatarImage || ''),
                            authorAddress: ownerAddr,
                            pinnedAt: nowIso,
                            updatedAt: nowIso
                          }
                        ]);
                        setPinDraftText('');
                      }}
                    >
                      <XeroIcon emoji="📌" size={13} /> Pin Message
                    </button>
                  </div>
                </div>

                {propNotice && (
                  <div className="mono" style={{ marginTop: 8, fontSize: 12, color: 'var(--accent)' }}>
                    {propNotice}
                  </div>
                )}
                {propError && (
                  <div className="mono" style={{ marginTop: 8, fontSize: 12, color: 'var(--danger, #ff5e7e)' }}>
                    {propError}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
        </>
        )}
        </div>
      </div>

      {deleteConfirmModalOpen && (
        <DeleteArtworkConfirmModal
          sculpture={sculpture}
          landName={scLandDisplayName}
          busy={propBusy === 'delete'}
          error={propError}
          onConfirm={handleDeleteOwnedSculpture}
          onCancel={() => setDeleteConfirmModalOpen(false)}
        />
      )}

      {!isPendingPreview && publishedArtReceipt && publishedArtShareTarget && (
        <>
          <PublishQrShareModal
            open={shareQrOpen}
            landName={publishedArtShareTarget.landName}
            modelTitle={publishedArtShareTarget.modelTitle}
            shareUrl={publishedArtShareTarget.shareUrl}
            shareTargetType={publishedArtShareTarget.shareTargetType}
            onShowHint={(msg) => notifySettingsSaved(msg)}
            onClose={() => setShareQrOpen(false)}
          />
          <InstagramStoryShareModal
            open={shareInstaOpen}
            mintReceipt={publishedArtReceipt}
            activeTargetLand={parcelDetail || matchedParcelForMap || null}
            previewSourceVoxels={Array.isArray(sculpture?.voxels) ? sculpture.voxels : []}
            landName={publishedArtShareTarget.landName}
            modelTitle={publishedArtShareTarget.modelTitle}
            shareUrl={publishedArtShareTarget.shareUrl}
            shareTargetType={publishedArtShareTarget.shareTargetType}
            onShowHint={(msg) => notifySettingsSaved(msg)}
            onClose={() => setShareInstaOpen(false)}
          />
        </>
      )}
    </div>
  );
}
