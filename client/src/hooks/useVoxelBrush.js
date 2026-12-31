import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  AREA_HALF_SPAN_METERS,
  AREA_LIMIT_BLOCKS,
  HUMAN_MAX_DRAW_SPAN_METERS,
  STALE_DRAW_ERASE_DISTANCE_METERS,
  STALE_DRAW_ERASE_IDLE_MINUTES,
  STALE_DRAW_ERASE_IDLE_MS
} from '../../../shared/constants.mjs';
import {
  formatDistance,
  formatShortLength,
  resolveUnitSystem
} from '../utils/measurementUnits.js';
import { restoreArtTransformFromDraft } from '../utils/mobileDraftRecovery.js';
import {
  buildLockedPlaneFrame,
  buildPencilPlaneAnchorFromFace,
  computeLockedPlaneNeighborSlots,
  describePencilFacePlane,
  findVoxelAtLockedPlaneCell,
  isVoxelOnLockedPlane,
  projectRayOntoLockedPlane
} from '../../../shared/pencilPlane.mjs';
import {
  buildCalligraphySpraycanStamp,
  computeAdjacentCandidateSlots,
  computeMaxHumanDrawScale,
  DEFAULT_SPRAYCAN_END_PX,
  DEFAULT_SPRAYCAN_START_PX,
  findBestAdjacentVoxelSlot,
  getVoxelCellStep,
  measureVoxelHorizontalFootprint,
  normalizeBlockScale,
  normalizeBlockScaleForTool,
  normalizeSpraycanSizes,
  roundCoord3,
  snapToVoxelLattice,
  SPRAYCAN_VOXEL_SCALE
} from '../../../shared/voxelStroke.mjs';
import {
  createVoxelMaterial,
  GRAFFITI_PALETTE,
  snapCoord,
  VOXEL_STEP,
  voxelKey
} from '../components/VoxelEngine3D.js';
import { ForegroundOcclusionCompositor } from '../components/ForegroundOcclusion.js';
import {
  collectPlacedItemColliders,
  computeCandidateDraftWorldBox,
  testBoundingBoxAgainstPlacedItems,
  testTransformedVoxelsAgainstPlacedItems,
  testVoxelAgainstPlacedItems
} from '../utils/arItemCollision.js';
import {
  captureTwoFingerFrame,
  computeOneFingerDragStep,
  computeTwoFingerTransformStep
} from '../utils/arTransformGestures.js';
import { computeGizmoHandleDragStep } from '../utils/arTransformGizmo3D.js';
import {
  evaluateStaleDrawErase,
  normalizeDrawLocation,
  resolveInitialDrawActivity
} from '../utils/staleDrawGuard.js';
import {
  describeCameraNeededAction,
  describeLocationNeededAction
} from '../utils/permissionMessages.js';
import { evaluateMobileModelPlacementGate } from '../utils/modelPlacementGate.js';
import { markModalOpenedFromPointerUp } from '../utils/modalBackdropGuard.js';
import { computeSidePeekYawRad } from '../utils/drawSideViewPeek.js';
import {
  clampStableSurfaceDepth,
  MAX_LOCKED_BRUSH_PLANE_DIST_M,
  resolveLockedBrushPlanePoint,
  shouldPreserveLockedSurfaceOnTap
} from '../utils/arPaintAnchorLock.js';
import { triggerHaptic } from '../utils/haptics.js';
import { recordToolUsage } from '../utils/toolUsageOrder.js';

export const KEY_TOOLS = [
  { id: 'brush', emoji: '🖌️', label: 'Brush', hint: 'Hold & sweep phone like a spray can' },
  { id: 'pencil', emoji: '✏️', label: 'Pencil', hint: 'Draw & stack up to 10× blocks on any face plane' },
  {
    id: 'spraycan',
    emoji: '💨',
    label: 'Spraycan',
    badge: 'Experimental',
    experimental: true,
    hint: 'Experimental · Calligraphy 3D tapered ribbon (hold center circle)'
  },
  { id: 'erase', emoji: '🧽', label: 'Erase', hint: 'Tap or hold blocks to erase' },
  { id: 'transform', emoji: '✅', label: 'Lock & Scale', hint: '2-finger rotate, scale & position in 3D' },
  { id: 'stack', emoji: '🧱', label: 'Stack', hint: 'Hold to stack onto block faces' },
  { id: 'search', emoji: '🔍', label: 'Search 3D', hint: 'Search & place 3D models & emojis' },
  { id: 'undo', emoji: '↩️', label: 'Undo', hint: 'Tap to undo last block or restore clear' },
  { id: 'clear', emoji: '🗑️', label: 'Clear', hint: 'Tap to erase current canvas' },
  { id: 'recenter', emoji: '🧭', label: 'Recenter', hint: 'Tap to recenter 3D gyroscope aim' },
  { id: 'preview', emoji: '👁️', label: 'Preview', hint: 'AR preview & E2EE chat' },
  { id: 'drafts', emoji: '💾', label: 'Drafts', hint: 'Save & load sculpture drafts' },
  { id: 'publish', emoji: '🚀', label: 'Publish', hint: 'Review & mint on your phone' }
];

export const KEY_CAROUSEL_SLOT_PX = 68;

function computeVoxelCentroid(list) {
  if (!Array.isArray(list) || list.length === 0) {
    return { x: 0, y: 0, z: 0 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const v of list) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }
  return {
    x: (minX + maxX) * 0.5,
    y: (minY + maxY) * 0.5,
    z: (minZ + maxZ) * 0.5
  };
}

function hasNonIdentityTransform(tr) {
  if (!tr) return false;
  return (
    Math.abs(tr.scale - 1) > 0.005 ||
    Math.abs(tr.rotXDeg || 0) > 0.25 ||
    Math.abs(tr.rotYDeg || 0) > 0.25 ||
    Math.abs(tr.rotZDeg || 0) > 0.25 ||
    Math.abs(tr.offsetX) > 0.002 ||
    Math.abs(tr.offsetY) > 0.002 ||
    Math.abs(tr.offsetZ) > 0.002
  );
}

/**
 * Manages the 3D voxel canvas state: brush/stack/erase tools, incremental Three.js
 * draft mesh syncing, surface anchor locking, transform scaling/baking, bottom
 * swipe tool carousel, and canvas pointer gestures.
 */
export function useVoxelBrush({
  config,
  initialDraft,
  user,
  location,
  locationRef,
  cameraReady,
  sceneScan,
  calibrationReady,
  calibrationBlockReason = '',
  calibrationLoss = null,
  calibrationReadiness = null,
  targetLand = null,
  unitSystem = 'imperial',
  movingTooFast = false,
  movingTooFastReason = '',
  movingSpeedMps = null,
  onMovingTooFastBlocked = null,
  onRequireCalibration = null,
  polRef,
  rawOrientationRef,
  webxrActiveRef = null,
  fallbackEulerRef,
  enterFullscreen,
  setSensorBanner,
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
  setArTargetedSculpture,
  onInspectSculpture = null,
  onTapArLand = null,
  isInteractingWithLandRef = null,
  recenterAimRef = null,
  openDraftsSheetRef = null,
  openCatalogSearchRef = null,
  openPairModalRef = null,
  openAgentHandoffRef,
  openPublishSheetRef,
  onFirstBrushUse = null,
  editingSculptureIdRef = null,
  refreshLocationNow = null,
  isPublishingRef = null,
  onAutoEraseStaleDrawing = null,
  onResetSpatialOrigin = null,
  hasPlacedCatalogItem = false,
  placedCatalogItemRef = null,
  placedCatalogPivotRef = null,
  onCommitCatalogTransform = null,
  onClearCatalogItem = null
}) {
  const occlusionRef = useRef(new ForegroundOcclusionCompositor());

  const [mode, setMode] = useState('draw');
  const [tool, setTool] = useState('brush');
  const [blockSize, setBlockSizeState] = useState(() =>
    normalizeBlockScale(initialDraft.blockSize ?? 1)
  );
  const setBlockSize = useCallback((nextVal) => {
    setBlockSizeState((prev) =>
      normalizeBlockScale(typeof nextVal === 'function' ? nextVal(prev) : nextVal)
    );
  }, []);
  const initialSpraySizes = normalizeSpraycanSizes(
    initialDraft.spraycanStartPx ?? DEFAULT_SPRAYCAN_START_PX,
    initialDraft.spraycanEndPx ?? DEFAULT_SPRAYCAN_END_PX
  );
  const [spraycanStartPx, setSpraycanStartPxState] = useState(initialSpraySizes.startPx);
  const [spraycanEndPx, setSpraycanEndPxState] = useState(initialSpraySizes.endPx);
  const [spraycanProgress, setSpraycanProgress] = useState(0);
  const spraycanStartPxRef = useRef(initialSpraySizes.startPx);
  const spraycanEndPxRef = useRef(initialSpraySizes.endPx);
  const spraycanStrokeDistRef = useRef(0);
  const selectSurfaceAtScreenPointRef = useRef(null);
  const setSpraycanStartPx = useCallback((nextVal) => {
    setSpraycanStartPxState((prev) => {
      const raw = typeof nextVal === 'function' ? nextVal(prev) : nextVal;
      const norm = normalizeSpraycanSizes(raw, spraycanEndPxRef.current).startPx;
      spraycanStartPxRef.current = norm;
      return norm;
    });
  }, []);
  const setSpraycanEndPx = useCallback((nextVal) => {
    setSpraycanEndPxState((prev) => {
      const raw = typeof nextVal === 'function' ? nextVal(prev) : nextVal;
      const norm = normalizeSpraycanSizes(spraycanStartPxRef.current, raw).endPx;
      spraycanEndPxRef.current = norm;
      return norm;
    });
  }, []);
  const [material, setMaterial] = useState(
    initialDraft.material === 'neon' || initialDraft.material === 'glass'
      ? initialDraft.material
      : 'matte'
  );
  const [color, setColor] = useState(
    typeof initialDraft.color === 'string' && initialDraft.color
      ? initialDraft.color
      : GRAFFITI_PALETTE[0]
  );
  const clampReach = useCallback((rawVal) => {
    const n = Number(rawVal);
    if (!Number.isFinite(n)) return 1.8;
    return Math.max(0.5, Math.min(12, Math.round(n * 100) / 100));
  }, []);
  const [reachMeters, setReachMetersState] = useState(() => clampReach(initialDraft.reachMeters));
  const setReachMeters = useCallback(
    (nextVal) => {
      setReachMetersState((prev) =>
        clampReach(typeof nextVal === 'function' ? nextVal(prev) : nextVal)
      );
    },
    [clampReach]
  );
  const [voxels, setVoxels] = useState(() =>
    Array.isArray(initialDraft.voxels) ? initialDraft.voxels : []
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [occlusionEnabled, setOcclusionEnabled] = useState(false);
  const [painting, setPainting] = useState(false);
  const [toolHolding, setToolHolding] = useState(false);
  const [surfaceAnchor, setSurfaceAnchor] = useState(() => initialDraft.surfaceAnchor || null);
  const [awaitingPlaneSwitch, setAwaitingPlaneSwitch] = useState(false);
  const [artTransform, setArtTransformState] = useState(() => {
    const restored = restoreArtTransformFromDraft(initialDraft);
    return (
      restored || {
        scale: 1,
        rotXDeg: 0,
        rotYDeg: 0,
        rotZDeg: 0,
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0
      }
    );
  });
  const [transformPivot, setTransformPivot] = useState({ x: 0, y: 0, z: 0 });
  const [transformCollision, setTransformCollision] = useState(null);
  const [activeGizmoHandle, setActiveGizmoHandle] = useState('');
  const [activeKeyTool, setActiveKeyTool] = useState('brush');
  const [swipeDragPx, setSwipeDragPx] = useState(0);
  const [isDraggingKey, setIsDraggingKey] = useState(false);
  const [hasClearedBackup, setHasClearedBackup] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [sidePeekActive, setSidePeekActive] = useState(false);
  const [sidePeekDeg, setSidePeekDeg] = useState(0);
  const [originStatus, setOriginStatus] = useState({
    originBlocked: false,
    originVisible: true,
    reason: ''
  });
  const [drawActivity, setDrawActivity] = useState(() => resolveInitialDrawActivity(initialDraft));

  const draftMeshMapRef = useRef(new Map());
  const draftUnitGeoRef = useRef(null);
  const draftMatCacheRef = useRef(new Map());
  const surfaceAnchorRef = useRef(initialDraft.surfaceAnchor || null);
  const awaitingPlaneSwitchRef = useRef(false);
  const artTransformRef = useRef(artTransform);
  const transformPivotRef = useRef(transformPivot);
  const activeKeyToolRef = useRef('brush');
  const originStatusRef = useRef(originStatus);
  const voxelsRef = useRef(voxels);
  const userRef = useRef(user);
  userRef.current = user;
  const lastDrawAtRef = useRef(drawActivity.lastDrawAt);
  const drawLocationRef = useRef(drawActivity.drawLocation);
  const refreshLocationNowRef = useRef(refreshLocationNow);
  refreshLocationNowRef.current = refreshLocationNow;
  const onAutoEraseStaleDrawingRef = useRef(onAutoEraseStaleDrawing);
  onAutoEraseStaleDrawingRef.current = onAutoEraseStaleDrawing;
  const onResetSpatialOriginRef = useRef(onResetSpatialOrigin);
  onResetSpatialOriginRef.current = onResetSpatialOrigin;
  const modeRef = useRef(mode);
  const toolRef = useRef(tool);
  const blockSizeRef = useRef(blockSize);
  const colorRef = useRef(color);
  const materialRef = useRef(material);
  const reachRef = useRef(reachMeters);
  const occlusionEnabledRef = useRef(occlusionEnabled);
  const paintingRef = useRef(false);
  const holdPointerIdRef = useRef(null);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const activeStrokeSnapshotRef = useRef(null);
  const sidePeekRef = useRef({
    active: false,
    pointerId: null,
    startX: 0,
    targetYawRad: 0,
    currentYawRad: 0,
    pivot: { x: 0, y: 0, z: 0 },
    snappingBack: false
  });
  const strokeDeviceOriginRef = useRef(null);
  const lastPaintPosRef = useRef(null);
  const lastStackAtRef = useRef(0);
  const lastErasedKeyRef = useRef({ key: '', ts: 0 });
  const clearedBackupRef = useRef(null);
  const lastPrereqNotifyRef = useRef({ toolId: '', msg: '', ts: 0 });
  const lastItemBlockNotifyRef = useRef({ msg: '', ts: 0 });
  const toolAvailabilityRef = useRef({});
  const keyGestureRef = useRef({
    active: false,
    pointerId: null,
    targetRel: 0,
    startX: 0,
    anchorX: 0,
    lastX: 0,
    lastT: 0,
    velocityX: 0,
    movedPx: 0,
    swiped: false,
    holdStarted: false
  });
  const paintHoldTimerRef = useRef(null);
  const canvasSprayTimerRef = useRef(null);
  const canvasSprayingRef = useRef(false);
  const onFirstBrushUseRef = useRef(onFirstBrushUse);
  onFirstBrushUseRef.current = onFirstBrushUse;
  const dragStartRef = useRef(null);
  const tapStartRef = useRef(null);
  const activeCanvasPointersRef = useRef(new Map());
  const transformPinchRef = useRef(null);
  const activeGizmoHandleRef = useRef(null);

  useEffect(() => {
    surfaceAnchorRef.current = surfaceAnchor;
  }, [surfaceAnchor]);

  useEffect(() => {
    artTransformRef.current = artTransform;
  }, [artTransform]);

  useEffect(() => {
    transformPivotRef.current = transformPivot;
  }, [transformPivot]);

  useEffect(() => {
    voxelsRef.current = voxels;
  }, [voxels]);

  useEffect(() => {
    modeRef.current = mode;
    toolRef.current = tool;
    blockSizeRef.current = blockSize;
    colorRef.current = color;
    materialRef.current = material;
    reachRef.current = reachMeters;
  }, [mode, tool, blockSize, color, material, reachMeters]);

  useEffect(() => {
    occlusionEnabledRef.current = occlusionEnabled;
  }, [occlusionEnabled]);

  const markDrawActivity = useCallback(
    ({ locationOverride = null, nowMs = Date.now(), preserveTimestamp = false, forceState = false } = {}) => {
      const nextTs =
        preserveTimestamp && lastDrawAtRef.current
          ? lastDrawAtRef.current
          : Number.isFinite(Number(nowMs))
            ? Number(nowMs)
            : Date.now();
      const nextLoc =
        normalizeDrawLocation(locationOverride || locationRef?.current) ||
        drawLocationRef.current ||
        null;
      lastDrawAtRef.current = nextTs;
      drawLocationRef.current = nextLoc;
      setDrawActivity((prev) => {
        const locChanged =
          Boolean(prev.drawLocation) !== Boolean(nextLoc) ||
          (prev.drawLocation &&
            nextLoc &&
            (Math.abs(prev.drawLocation.lat - nextLoc.lat) > 1e-6 ||
              Math.abs(prev.drawLocation.lng - nextLoc.lng) > 1e-6));
        const tsDelta = prev.lastDrawAt ? Math.abs(nextTs - prev.lastDrawAt) : Infinity;
        if (!forceState && !locChanged && tsDelta < 1000) {
          return prev;
        }
        return { lastDrawAt: nextTs, drawLocation: nextLoc };
      });
    },
    [locationRef]
  );

  const clearDrawActivity = useCallback(() => {
    lastDrawAtRef.current = null;
    drawLocationRef.current = null;
    setDrawActivity((prev) =>
      prev.lastDrawAt === null && prev.drawLocation === null
        ? prev
        : { lastDrawAt: null, drawLocation: null }
    );
  }, []);

  const effectiveCalibrationReady =
    typeof calibrationReady === 'boolean'
      ? calibrationReady
      : Boolean(sceneScan?.optimal ?? true);
  const calibrationReadyRef = useRef(effectiveCalibrationReady);
  calibrationReadyRef.current = effectiveCalibrationReady;
  const calibrationBlockReasonRef = useRef(calibrationBlockReason);
  calibrationBlockReasonRef.current =
    calibrationBlockReason || 'Finish calibrating AR space before adding art.';
  const onRequireCalibrationRef = useRef(onRequireCalibration);
  onRequireCalibrationRef.current = onRequireCalibration;
  const movingTooFastRef = useRef(Boolean(movingTooFast));
  movingTooFastRef.current = Boolean(movingTooFast);
  const onMovingTooFastBlockedRef = useRef(onMovingTooFastBlocked);
  onMovingTooFastBlockedRef.current = onMovingTooFastBlocked;

  const hasVoxels = voxels.length > 0;
  const hasDraftArt = hasVoxels || Boolean(hasPlacedCatalogItem);
  const hasPlacedCatalogRef = useRef(Boolean(hasPlacedCatalogItem));
  hasPlacedCatalogRef.current = Boolean(hasPlacedCatalogItem);
  const onCommitCatalogTransformRef = useRef(onCommitCatalogTransform);
  onCommitCatalogTransformRef.current = onCommitCatalogTransform;
  const onClearCatalogItemRef = useRef(onClearCatalogItem);
  onClearCatalogItemRef.current = onClearCatalogItem;

  const toolAvailability = useMemo(() => {
    const speedBlocked = Boolean(movingTooFast);
    const speedMsg =
      movingTooFastReason ||
      'Moving faster than walking speed — slow down to a walk to place art.';
    const originBlocked = Boolean(originStatus.originBlocked);
    const originMsg =
      originStatus.reason ||
      'View blocked. Move object away from camera.';
    const calBlocked = !effectiveCalibrationReady;
    const calMsg =
      calibrationBlockReason || 'Finish calibrating AR space before adding art.';
    const hasLoc = Boolean(location);
    const needBlocksMsg = 'Draw at least 1 block or place a 3D item first.';
    const locationNeededMsg = describeLocationNeededAction();
    const cameraNeededMsg = describeCameraNeededAction();

    let publishReason = '';
    const publishNeedsAuth = hasDraftArt && !user;
    if (speedBlocked) {
      publishReason = speedMsg;
    } else if (!hasDraftArt) {
      publishReason = needBlocksMsg;
    } else if (!user) {
      // Allow tapping/selecting Publish when drawn & logged out so Google Sign-In pops up immediately
      publishReason = '';
    } else if (!hasLoc) {
      publishReason = locationNeededMsg;
    } else if (!cameraReady) {
      publishReason = cameraNeededMsg;
    } else if (calBlocked || !sceneScan?.optimal) {
      publishReason = calBlocked
        ? calMsg
        : `Scan space to 100% (${sceneScan.scannedCount}/${sceneScan.targetCount}). Pan phone around.`;
    }

    const searchGate = evaluateMobileModelPlacementGate({
      cameraReady,
      webxrActive: Boolean(webxrActiveRef?.current),
      location,
      calibrationReady: effectiveCalibrationReady,
      calibrationLoss,
      calibrationReadiness,
      sceneScan,
      originBlocked,
      originReason: originStatus.reason,
      targetLand,
      hasDrawnVoxels: hasVoxels,
      movingTooFast: speedBlocked,
      movingSpeedMps,
      unitSystem
    });

    const modelBlocked = Boolean(hasPlacedCatalogItem);
    const modelBlockedMsg =
      '3D models and drawn art must be separate works — publish or remove your staged 3D model before drawing blocks.';

    const drawBlockedReason = speedBlocked
      ? speedMsg
      : modelBlocked
      ? modelBlockedMsg
      : calBlocked
      ? calMsg
      : originBlocked
      ? originMsg
      : '';
    const drawUsable = !speedBlocked && !calBlocked && !originBlocked && !modelBlocked;

    return {
      brush: {
        usable: drawUsable,
        reason: drawBlockedReason,
        movingTooFast: speedBlocked,
        needsCalibration: !speedBlocked && !modelBlocked && calBlocked
      },
      pencil: {
        usable: drawUsable,
        reason: drawBlockedReason,
        movingTooFast: speedBlocked,
        needsCalibration: !speedBlocked && !modelBlocked && calBlocked
      },
      spraycan: {
        usable: drawUsable,
        reason: drawBlockedReason,
        movingTooFast: speedBlocked,
        needsCalibration: !speedBlocked && !modelBlocked && calBlocked
      },
      stack: {
        usable: drawUsable && hasVoxels,
        reason: drawBlockedReason || (!hasVoxels ? 'Draw at least 1 block first.' : ''),
        movingTooFast: speedBlocked,
        needsCalibration: !speedBlocked && !modelBlocked && calBlocked
      },
      erase: {
        usable: true,
        reason: ''
      },
      clear: {
        usable: hasDraftArt,
        reason: !hasDraftArt ? 'Nothing to clear yet.' : ''
      },
      transform: {
        usable: hasDraftArt || mode === 'transform',
        reason: !hasDraftArt && mode !== 'transform' ? needBlocksMsg : ''
      },
      undo: {
        usable: hasVoxels || hasClearedBackup,
        reason: !hasVoxels && !hasClearedBackup ? 'Nothing to undo yet.' : ''
      },
      palette: {
        usable: mode === 'draw',
        reason: mode !== 'draw' ? 'Switch to Draw mode for colors.' : ''
      },
      occlusion: {
        usable: cameraReady,
        reason: !cameraReady ? cameraNeededMsg : ''
      },
      preview: {
        usable: hasLoc,
        reason: !hasLoc ? locationNeededMsg : ''
      },
      agent: {
        usable: hasLoc,
        reason: !hasLoc ? locationNeededMsg : ''
      },
      publish: {
        usable: !publishReason,
        reason: publishReason,
        movingTooFast: speedBlocked,
        needsAuth: !speedBlocked && publishNeedsAuth,
        needsCalibration: Boolean(!speedBlocked && hasDraftArt && user && hasLoc && cameraReady && calBlocked)
      },
      recenter: { usable: true, reason: '' },
      drafts: { usable: true, reason: '' },
      search: {
        usable: searchGate.canPlace,
        reason: searchGate.canPlace ? '' : searchGate.message,
        movingTooFast: searchGate.code === 'moving_too_fast',
        needsCalibration: searchGate.code === 'calibration_required',
        blockCode: searchGate.code
      },
      pair: { usable: true, reason: '' }
    };
  }, [
    effectiveCalibrationReady,
    calibrationBlockReason,
    calibrationLoss,
    calibrationReadiness,
    originStatus.originBlocked,
    originStatus.reason,
    hasVoxels,
    hasDraftArt,
    hasPlacedCatalogItem,
    hasClearedBackup,
    location,
    cameraReady,
    webxrActiveRef,
    sceneScan,
    targetLand,
    unitSystem,
    movingTooFast,
    movingTooFastReason,
    movingSpeedMps,
    user,
    mode
  ]);
  toolAvailabilityRef.current = toolAvailability;

  const rebuildDraftMesh = useCallback(
    (nextVoxels) => {
      const group = draftGroupRef.current;
      if (!group) return;
      if (!draftUnitGeoRef.current) {
        draftUnitGeoRef.current = new THREE.BoxGeometry(
          VOXEL_STEP * 0.96,
          VOXEL_STEP * 0.96,
          VOXEL_STEP * 0.96
        );
      }
      const unitGeo = draftUnitGeoRef.current;
      const matCache = draftMatCacheRef.current;
      const meshMap = draftMeshMapRef.current;

      const wanted = new Map();
      for (const v of nextVoxels) {
        wanted.set(voxelKey(v.x, v.y, v.z), v);
      }

      for (const [k, mesh] of meshMap.entries()) {
        if (!wanted.has(k)) {
          group.remove(mesh);
          meshMap.delete(k);
        }
      }

      for (const [k, v] of wanted.entries()) {
        const matKey = `${v.color}|${v.material || 'matte'}|1`;
        let mat = matCache.get(matKey);
        if (!mat) {
          mat = createVoxelMaterial(v.color, v.material || 'matte', 1);
          matCache.set(matKey, mat);
        }
        if (meshMap.has(k)) {
          const existing = meshMap.get(k);
          existing.position.set(v.x, v.y, v.z);
          existing.scale.setScalar(v.scale ?? 1);
          if (existing.material !== mat) {
            existing.material = mat;
          }
          existing.userData.voxel = v;
          continue;
        }
        const mesh = new THREE.Mesh(unitGeo, mat);
        mesh.position.set(v.x, v.y, v.z);
        mesh.scale.setScalar(v.scale ?? 1);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.voxel = v;
        group.add(mesh);
        meshMap.set(k, mesh);
      }
    },
    [draftGroupRef]
  );

  useEffect(() => {
    rebuildDraftMesh(voxels);
  }, [voxels, rebuildDraftMesh]);

  const getActivePlacedItemColliders = useCallback(() => {
    return collectPlacedItemColliders(nearbyGroupRef?.current, {
      excludeSculptureId: editingSculptureIdRef?.current || '',
      voxelStep: VOXEL_STEP
    });
  }, [editingSculptureIdRef, nearbyGroupRef]);

  const notifyBlockedByPlacedItem = useCallback(
    (hit) => {
      if (!hit) return;
      const itemLabel = String(hit.title || 'existing art').trim() || 'existing art';
      const msg =
        hit.reason === 'occluded' || hit.reason === 'pierce'
          ? `Can't draw through "${itemLabel}" — paint around existing art on this land.`
          : `Space occupied by "${itemLabel}" — paint beside existing art on this land.`;
      const now = Date.now();
      if (
        lastItemBlockNotifyRef.current.msg === msg &&
        now - lastItemBlockNotifyRef.current.ts < 1400
      ) {
        return;
      }
      lastItemBlockNotifyRef.current = { msg, ts: now };
      showTemporaryHint(msg);
    },
    [showTemporaryHint]
  );

  const reconcileAutoSurfaceAnchor = useCallback(
    (anchorPoint) => {
      if (surfaceAnchorRef.current || !anchorPoint) return;
      const ax = Number(anchorPoint.x);
      const ay = Number(anchorPoint.y);
      const az = Number(anchorPoint.z);
      if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return;
      const camPos = cameraRef?.current?.position;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      let depthM = Number(reachRef.current) || 1.8;
      if (camPos && Number.isFinite(Number(camPos.x))) {
        const dx = camPos.x - ax;
        const dy = camPos.y - ay;
        const dz = camPos.z - az;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0.05) {
          depthM = clampStableSurfaceDepth(dist, reachRef.current);
          const horiz = Math.hypot(dx, dz);
          if (horiz > 0.1) {
            nx = dx / horiz;
            ny = 0;
            nz = dz / horiz;
          }
        }
      }
      const nextAnchor = {
        x: ax,
        y: ay,
        z: az,
        nx,
        ny,
        nz,
        depthM,
        label: 'Auto Surface',
        source: 'auto',
        sharpnessScore: 0.5,
        locked: false
      };
      surfaceAnchorRef.current = nextAnchor;
      setSurfaceAnchor(nextAnchor);
    },
    [cameraRef]
  );

  const computeTargetVoxel = useCallback(
    (forContinuousHold = false, screenPoint = null) => {
      const cam = cameraRef.current;
      const draftGroup = draftGroupRef.current;
      if (!cam) return null;

      const isPencilLike = toolRef.current === 'pencil' || toolRef.current === 'pen';
      const isSpraycan = toolRef.current === 'spraycan';
      const activeScale = isSpraycan
        ? SPRAYCAN_VOXEL_SCALE
        : normalizeBlockScaleForTool(blockSizeRef.current, toolRef.current);
      const cellStep = getVoxelCellStep(VOXEL_STEP, activeScale);

      let origin = cam.position.clone();
      let dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
      let baseNdcX = 0;
      let baseNdcY = 0;
      if (
        screenPoint &&
        Number.isFinite(Number(screenPoint.clientX)) &&
        Number.isFinite(Number(screenPoint.clientY)) &&
        canvasHostRef.current
      ) {
        const rect = canvasHostRef.current.getBoundingClientRect();
        baseNdcX = ((Number(screenPoint.clientX) - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        baseNdcY = -((Number(screenPoint.clientY) - rect.top) / Math.max(1, rect.height)) * 2 + 1;
        const ndc = new THREE.Vector2(baseNdcX, baseNdcY);
        const tapRay = new THREE.Raycaster();
        tapRay.setFromCamera(ndc, cam);
        origin = tapRay.ray.origin.clone();
        dir = tapRay.ray.direction.clone().normalize();
      }

      const guardAgainstPlacedItems = (candidate) => {
        if (!candidate || (candidate.action !== 'add' && candidate.action !== 'replace')) {
          return candidate;
        }
        const colliders = getActivePlacedItemColliders();
        if (colliders.length === 0) return candidate;
        const hit = testVoxelAgainstPlacedItems({
          point: candidate,
          voxelScale: candidate.scale ?? activeScale,
          voxelStep: VOXEL_STEP,
          rayOrigin: origin,
          colliders
        });
        if (hit.blocked) {
          return {
            ...candidate,
            action: 'blocked',
            blockedReason: hit.reason,
            blockedByTitle: hit.title
          };
        }
        return candidate;
      };

      // Single-plane Pencil mode: whenever a plane is locked (`surfaceAnchor.locked`),
      // ALL Pencil pixels (additions and replacements) remain strictly on that selected plane.
      const lockedPlaneAnchor = surfaceAnchorRef.current?.locked ? surfaceAnchorRef.current : null;
      if (isPencilLike && lockedPlaneAnchor) {
        const planeFrame = buildLockedPlaneFrame(lockedPlaneAnchor, {
          step: VOXEL_STEP,
          blockScale: activeScale
        });
        if (planeFrame) {
          const raycaster = new THREE.Raycaster(origin, dir, 0.1, 14);
          const targets = draftGroup ? draftGroup.children : [];
          const hits = targets.length ? raycaster.intersectObjects(targets, false) : [];
          const onPlaneHit = hits.find((h) =>
            isVoxelOnLockedPlane(h.object?.userData?.voxel, planeFrame)
          );
          if (onPlaneHit) {
            const hitVoxel = onPlaneHit.object.userData.voxel;
            const nearbySlots = computeLockedPlaneNeighborSlots(
              hitVoxel,
              voxelsRef.current || [],
              planeFrame
            );
            return guardAgainstPlacedItems({
              action: 'replace',
              replaceExisting: true,
              replacedVoxel: hitVoxel,
              x: hitVoxel.x,
              y: hitVoxel.y,
              z: hitVoxel.z,
              scale: activeScale,
              planeLocked: true,
              planeLabel: planeFrame.label,
              nearbySlots
            });
          }

          const lockedPencilMaxDist = Math.min(
            6.0,
            Math.max(
              MAX_LOCKED_BRUSH_PLANE_DIST_M,
              Number(surfaceAnchorRef.current?.depthM || reachRef.current || 1.8) + 2.4
            )
          );
          const projected = projectRayOntoLockedPlane({
            rayOrigin: origin,
            rayDir: dir,
            planeFrame,
            maxDistance: lockedPencilMaxDist
          });
          if (!projected) {
            return {
              action: 'off_plane',
              planeLocked: true,
              planeLabel: planeFrame.label
            };
          }

          const existingOnPlane = findVoxelAtLockedPlaneCell(
            voxelsRef.current || [],
            projected,
            planeFrame
          );
          if (existingOnPlane) {
            const nearbySlots = computeLockedPlaneNeighborSlots(
              existingOnPlane,
              voxelsRef.current || [],
              planeFrame
            );
            return guardAgainstPlacedItems({
              action: 'replace',
              replaceExisting: true,
              replacedVoxel: existingOnPlane,
              x: existingOnPlane.x,
              y: existingOnPlane.y,
              z: existingOnPlane.z,
              scale: activeScale,
              planeLocked: true,
              planeLabel: planeFrame.label,
              nearbySlots
            });
          }

          const nearbySlots = computeLockedPlaneNeighborSlots(
            projected,
            voxelsRef.current || [],
            planeFrame
          );
          return guardAgainstPlacedItems({
            action: 'add',
            x: projected.x,
            y: projected.y,
            z: projected.z,
            scale: activeScale,
            rawPoint: projected.rawPoint,
            planeLocked: true,
            planeLabel: planeFrame.label,
            nearbySlots
          });
        }
      }

      if (
        toolRef.current === 'stack' ||
        toolRef.current === 'erase' ||
        isPencilLike
      ) {
        const raycaster = new THREE.Raycaster(origin, dir, 0.1, 14);
        const targets = draftGroup ? draftGroup.children : [];
        let hits = targets.length ? raycaster.intersectObjects(targets, false) : [];
        if (
          hits.length === 0 &&
          toolRef.current === 'erase' &&
          (forContinuousHold || screenPoint) &&
          targets.length
        ) {
          const offsets = [
            [0.025, 0],
            [-0.025, 0],
            [0, 0.025],
            [0, -0.025]
          ];
          const sweepNdc = new THREE.Vector2();
          for (const [ox, oy] of offsets) {
            sweepNdc.set(baseNdcX + ox, baseNdcY + oy);
            raycaster.setFromCamera(sweepNdc, cam);
            hits = raycaster.intersectObjects(targets, false);
            if (hits.length > 0) break;
          }
        }
        if (hits.length > 0) {
          const hit = hits[0];
          const hitVoxel = hit.object.userData.voxel;
          if (toolRef.current === 'erase') {
            return { action: 'erase', voxel: hitVoxel };
          }
          if (isPencilLike && hitVoxel && hit.face?.normal) {
            const worldNormal = hit.face.normal
              .clone()
              .transformDirection(hit.object.matrixWorld)
              .normalize();
            const stepOut = VOXEL_STEP * (((hitVoxel?.scale ?? 1) + activeScale) * 0.5);
            const attachPos = {
              x: roundCoord3(Number(hitVoxel.x) + worldNormal.x * stepOut),
              y: roundCoord3(Number(hitVoxel.y) + worldNormal.y * stepOut),
              z: roundCoord3(Number(hitVoxel.z) + worldNormal.z * stepOut)
            };
            const attachAnchor = buildPencilPlaneAnchorFromFace({
              parentVoxel: hitVoxel,
              normal: worldNormal,
              step: VOXEL_STEP,
              depthM: hit.distance
            });
            const nearbySlots = computeAdjacentCandidateSlots(voxelsRef.current || [], {
              step: VOXEL_STEP,
              blockScale: activeScale,
              aroundVoxel: hitVoxel
            }).filter(
              (s) =>
                Math.hypot(s.x - attachPos.x, s.y - attachPos.y, s.z - attachPos.z) >
                cellStep * 0.25
            );
            return guardAgainstPlacedItems({
              action: 'add',
              x: attachPos.x,
              y: attachPos.y,
              z: attachPos.z,
              scale: activeScale,
              stackedFrom: { x: hitVoxel.x, y: hitVoxel.y, z: hitVoxel.z },
              attachFace: attachAnchor?.face || '',
              attachNormal: {
                x: roundCoord3(worldNormal.x),
                y: roundCoord3(worldNormal.y),
                z: roundCoord3(worldNormal.z)
              },
              attachAnchor,
              planeLabel: attachAnchor?.label || 'Sculpture Face',
              nearbySlots
            });
          }
          const normal = hit.face.normal
            .clone()
            .transformDirection(hit.object.matrixWorld)
            .normalize();
          const stepOut = VOXEL_STEP * (((hitVoxel?.scale ?? 1) + activeScale) * 0.5);
          const center = hit.object.position.clone().addScaledVector(normal, stepOut);
          const nearbySlots = hitVoxel
            ? computeAdjacentCandidateSlots(voxelsRef.current || [], {
                step: VOXEL_STEP,
                blockScale: activeScale,
                aroundVoxel: hitVoxel
              })
            : [];
          return guardAgainstPlacedItems({
            action: 'add',
            x: snapToVoxelLattice(center.x, VOXEL_STEP, activeScale),
            y: snapToVoxelLattice(center.y, VOXEL_STEP, activeScale),
            z: snapToVoxelLattice(center.z, VOXEL_STEP, activeScale),
            scale: activeScale,
            stackedFrom: {
              x: snapCoord(hit.object.position.x),
              y: snapCoord(hit.object.position.y),
              z: snapCoord(hit.object.position.z)
            },
            nearbySlots
          });
        }
        if (toolRef.current === 'erase') return null;

        // When moving phone up or sideways around existing blocks, magnetically select
        // the closest open face-adjacent space so drawing & stacking around blocks is effortless.
        if (
          (isPencilLike || toolRef.current === 'stack') &&
          (voxelsRef.current?.length || 0) > 0
        ) {
          const adjSlot = findBestAdjacentVoxelSlot({
            rayOrigin: origin,
            rayDir: dir,
            voxels: voxelsRef.current,
            step: VOXEL_STEP,
            blockScale: activeScale,
            maxDistance: 12
          });
          if (adjSlot) {
            const attachNormal = {
              x: Number(adjSlot.nx || 0),
              y: Number(adjSlot.ny || 0),
              z: Number(adjSlot.nz || 0)
            };
            const attachAnchor = isPencilLike
              ? buildPencilPlaneAnchorFromFace({
                  parentVoxel: adjSlot.parentVoxel,
                  normal: attachNormal,
                  face: adjSlot.face,
                  step: VOXEL_STEP,
                  depthM: adjSlot.rayDistance
                })
              : null;
            return guardAgainstPlacedItems({
              action: 'add',
              x: adjSlot.x,
              y: adjSlot.y,
              z: adjSlot.z,
              scale: activeScale,
              adjacentTo: adjSlot.parentVoxel,
              adjacentFace: adjSlot.face,
              attachFace: adjSlot.face,
              attachNormal,
              attachAnchor,
              planeLabel: attachAnchor?.label || '',
              nearbySlots: adjSlot.nearbySlots || []
            });
          }
        }
      }

      const anchor = surfaceAnchorRef.current;
      if (anchor && anchor.locked) {
        const resolved = resolveLockedBrushPlanePoint({
          origin,
          dir,
          anchor,
          reachMeters: reachRef.current,
          cellStep
        });
        return guardAgainstPlacedItems({
          action: 'add',
          x: snapToVoxelLattice(resolved.x, VOXEL_STEP, activeScale),
          y: snapToVoxelLattice(resolved.y, VOXEL_STEP, activeScale),
          z: snapToVoxelLattice(resolved.z, VOXEL_STEP, activeScale),
          scale: activeScale,
          rawPoint: { x: resolved.x, y: resolved.y, z: resolved.z }
        });
      }

      const clampedReach = Math.min(12, Math.max(0.5, Number(reachRef.current) || 1.8));
      const pt = origin.clone().addScaledVector(dir, clampedReach);
      return guardAgainstPlacedItems({
        action: 'add',
        x: snapToVoxelLattice(pt.x, VOXEL_STEP, activeScale),
        y: snapToVoxelLattice(pt.y, VOXEL_STEP, activeScale),
        z: snapToVoxelLattice(pt.z, VOXEL_STEP, activeScale),
        scale: activeScale,
        rawPoint: { x: pt.x, y: pt.y, z: pt.z }
      });
    },
    [
      cameraRef,
      canvasHostRef,
      draftGroupRef,
      getActivePlacedItemColliders
    ]
  );

  const setArtTransform = useCallback(
    (updater) => {
      const maxHumanSpan =
        config?.policy?.humanMaxDrawSpanMeters || HUMAN_MAX_DRAW_SPAN_METERS;
      const prev = artTransformRef.current || {
        scale: 1,
        rotXDeg: 0,
        rotYDeg: 0,
        rotZDeg: 0,
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0
      };
      const rawNext = typeof updater === 'function' ? updater(prev) : updater;
      if (!rawNext) return;

      const evalTransformCollision = (candTr) => {
        const colliders = getActivePlacedItemColliders();
        if (!colliders || colliders.length === 0) {
          return { blocked: false, blockedBy: null, penetrationDepth: 0 };
        }
        const candBox = computeCandidateDraftWorldBox({
          draftGroup: draftGroupRef?.current || null,
          placedCatalogItem: placedCatalogItemRef?.current || null,
          voxels: voxelsRef.current || [],
          pivot: transformPivotRef.current,
          artTransform: candTr,
          voxelStep: VOXEL_STEP
        });
        return testBoundingBoxAgainstPlacedItems({
          box: candBox,
          colliders,
          marginMeters: 0.04
        });
      };

      const maxScaleBound = hasPlacedCatalogRef.current ? 2.5 : 2;
      let candidate = {
        scale: Math.max(0.25, Math.min(maxScaleBound, Number(rawNext.scale ?? 1))),
        rotXDeg: Number(rawNext.rotXDeg ?? prev.rotXDeg ?? 0),
        rotYDeg: Number(rawNext.rotYDeg ?? prev.rotYDeg ?? 0),
        rotZDeg: Number(rawNext.rotZDeg ?? prev.rotZDeg ?? 0),
        offsetX: Number(rawNext.offsetX ?? prev.offsetX ?? 0),
        offsetY: Number(rawNext.offsetY ?? prev.offsetY ?? 0),
        offsetZ: Number(rawNext.offsetZ ?? prev.offsetZ ?? 0)
      };

      let clampedForFootprint = false;
      const list = voxelsRef.current || [];
      if (list.length > 0) {
        const reqScale = Math.max(0.25, Math.min(2, candidate.scale));
        const maxAllowedScale = computeMaxHumanDrawScale(list, {
          step: VOXEL_STEP,
          rotYDeg: candidate.rotYDeg,
          rotZDeg: candidate.rotZDeg,
          pivot: transformPivotRef.current,
          maxSpanMeters: maxHumanSpan,
          minScale: 0.25,
          maxScale: 2
        });
        if (reqScale > maxAllowedScale + 1e-4) {
          clampedForFootprint = true;
          candidate = { ...candidate, scale: maxAllowedScale };
        } else {
          candidate = { ...candidate, scale: reqScale };
        }
      }

      let finalNext = candidate;
      let collisionHit = null;
      let collisionCleared = false;

      // Prevent placing, moving, rotating, or scaling sculptures inside other sculptures
      if (modeRef.current === 'transform' && (list.length > 0 || hasPlacedCatalogRef.current)) {
        const nextCol = evalTransformCollision(candidate);
        if (nextCol.blocked) {
          const prevCol = evalTransformCollision(prev);
          if (prevCol.blocked && nextCol.penetrationDepth < prevCol.penetrationDepth - 0.002) {
            // Already overlapping (e.g., async neighbor load): allow moving OUT of overlap
            collisionHit = nextCol.blockedBy;
            finalNext = candidate;
          } else {
            // Try smooth per-axis sliding so the sculpture glides alongside obstacles cleanly
            let slid = null;
            const axisCandidates = [
              { ...prev, offsetX: candidate.offsetX },
              { ...prev, offsetZ: candidate.offsetZ },
              { ...prev, offsetY: candidate.offsetY },
              { ...prev, offsetX: candidate.offsetX, offsetY: candidate.offsetY },
              { ...prev, offsetZ: candidate.offsetZ, offsetY: candidate.offsetY }
            ];
            for (const slide of axisCandidates) {
              const moved =
                Math.abs(slide.offsetX - prev.offsetX) > 1e-4 ||
                Math.abs(slide.offsetY - prev.offsetY) > 1e-4 ||
                Math.abs(slide.offsetZ - prev.offsetZ) > 1e-4;
              if (!moved) continue;
              if (!evalTransformCollision(slide).blocked) {
                slid = slide;
                break;
              }
            }
            collisionHit = nextCol.blockedBy;
            finalNext = slid || prev;
          }
        } else {
          collisionCleared = true;
        }
      }

      artTransformRef.current = finalNext;
      setArtTransformState(finalNext);

      if (collisionHit) {
        setTransformCollision({
          blocked: true,
          sculptureId: collisionHit.sculptureId || '',
          title: collisionHit.title || 'existing art'
        });
        const label = String(collisionHit.title || 'existing art').trim() || 'existing art';
        const msg = `Can't place inside "${label}" — move to an open spot.`;
        const now = Date.now();
        if (
          lastItemBlockNotifyRef.current.msg !== msg ||
          now - lastItemBlockNotifyRef.current.ts >= 1200
        ) {
          lastItemBlockNotifyRef.current = { msg, ts: now };
          showTemporaryHint(msg);
        }
      } else if (collisionCleared) {
        setTransformCollision(null);
      }

      if (clampedForFootprint) {
        showTemporaryHint(
          `Max drawing size is ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })}`
        );
      }
    },
    [
      config?.policy?.humanMaxDrawSpanMeters,
      draftGroupRef,
      getActivePlacedItemColliders,
      placedCatalogItemRef,
      showTemporaryHint
    ]
  );

  const applyVoxelBatch = useCallback(
    (targets) => {
      if (!Array.isArray(targets) || targets.length === 0) return;
      if (movingTooFastRef.current) {
        paintingRef.current = false;
        canvasSprayingRef.current = false;
        onMovingTooFastBlockedRef.current?.();
        return;
      }
      if (hasPlacedCatalogRef.current) {
        showTemporaryHint(
          '3D models and drawn art must be separate works — publish or remove your staged 3D model before drawing.'
        );
        return;
      }
      if (!calibrationReadyRef.current) {
        onRequireCalibrationRef.current?.();
        showTemporaryHint(calibrationBlockReasonRef.current);
        return;
      }
      const halfSpan = config?.policy?.areaHalfSpanMeters || AREA_HALF_SPAN_METERS;
      const maxHumanSpan =
        config?.policy?.humanMaxDrawSpanMeters || HUMAN_MAX_DRAW_SPAN_METERS;
      const maxVoxels = config?.policy?.maxVoxels || 4096;

      const uniqueAdds = [];
      const seenBatch = new Set();
      let hadOutOfBounds = false;
      let blockedHit = null;
      const placedColliders = getActivePlacedItemColliders();
      const rayOrigin = cameraRef?.current?.position || null;

      for (const t of targets) {
        if (!t) continue;
        if (t.action === 'blocked') {
          if (!blockedHit) {
            blockedHit = {
              reason: t.blockedReason || 'overlap',
              title: t.blockedByTitle || 'existing art'
            };
          }
          continue;
        }
        if (t.action !== 'add' && t.action !== 'replace') continue;
        if (
          Math.abs(t.x) > halfSpan ||
          Math.abs(t.y) > halfSpan ||
          Math.abs(t.z) > halfSpan
        ) {
          hadOutOfBounds = true;
          continue;
        }
        const candScale = normalizeBlockScale(t.scale ?? blockSizeRef.current);
        if (placedColliders.length > 0) {
          const hit = testVoxelAgainstPlacedItems({
            point: t,
            voxelScale: candScale,
            voxelStep: VOXEL_STEP,
            rayOrigin,
            colliders: placedColliders
          });
          if (hit.blocked) {
            if (!blockedHit) blockedHit = hit;
            continue;
          }
        }
        const k = voxelKey(t.x, t.y, t.z);
        if (!seenBatch.has(k)) {
          seenBatch.add(k);
          uniqueAdds.push({
            x: t.x,
            y: t.y,
            z: t.z,
            scale: candScale,
            replaceExisting: Boolean(t.replaceExisting || t.action === 'replace'),
            key: k
          });
        }
      }

      if (blockedHit) {
        notifyBlockedByPlacedItem(blockedHit);
      }

      if (hadOutOfBounds && uniqueAdds.length === 0) {
        setSensorBanner(
          `Drawing size limit reached (${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} max)`
        );
        return;
      }
      if (uniqueAdds.length === 0) return;
      if (!surfaceAnchorRef.current) {
        reconcileAutoSurfaceAnchor(uniqueAdds[0]);
      }
      clearedBackupRef.current = null;
      setHasClearedBackup(false);

      let limitNotice = '';
      setVoxels((prev) => {
        if (prev.length >= maxVoxels) {
          limitNotice = `Sculpture voxel limit (${maxVoxels}) reached`;
          return prev;
        }

        const existingIndexByKey = new Map();
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        let outerMinX = Infinity;
        let outerMaxX = -Infinity;
        let outerMinZ = Infinity;
        let outerMaxZ = -Infinity;

        for (let i = 0; i < prev.length; i += 1) {
          const v = prev[i];
          const vHalf = (VOXEL_STEP * normalizeBlockScale(v.scale ?? 1)) * 0.5;
          existingIndexByKey.set(voxelKey(v.x, v.y, v.z), i);
          if (v.x < minX) minX = v.x;
          if (v.x > maxX) maxX = v.x;
          if (v.y < minY) minY = v.y;
          if (v.y > maxY) maxY = v.y;
          if (v.z < minZ) minZ = v.z;
          if (v.z > maxZ) maxZ = v.z;
          if (v.x - vHalf < outerMinX) outerMinX = v.x - vHalf;
          if (v.x + vHalf > outerMaxX) outerMaxX = v.x + vHalf;
          if (v.z - vHalf < outerMinZ) outerMinZ = v.z - vHalf;
          if (v.z + vHalf > outerMaxZ) outerMaxZ = v.z + vHalf;
        }

        let nextList = null;
        const additions = [];
        for (const cand of uniqueAdds) {
          const candScale = normalizeBlockScale(cand.scale ?? blockSizeRef.current);
          const candHalf = (VOXEL_STEP * candScale) * 0.5;
          if (existingIndexByKey.has(cand.key)) {
            if (!cand.replaceExisting) continue;
            const idx = existingIndexByKey.get(cand.key);
            const cur = (nextList || prev)[idx];
            if (
              cur &&
              cur.color === colorRef.current &&
              (cur.material || 'matte') === materialRef.current &&
              normalizeBlockScale(cur.scale ?? 1) === candScale
            ) {
              continue;
            }
            const repMinX = Math.min(outerMinX, cand.x - candHalf);
            const repMaxX = Math.max(outerMaxX, cand.x + candHalf);
            const repMinZ = Math.min(outerMinZ, cand.z - candHalf);
            const repMaxZ = Math.max(outerMaxZ, cand.z + candHalf);
            if (
              repMaxX - repMinX > maxHumanSpan + 1e-4 ||
              repMaxZ - repMinZ > maxHumanSpan + 1e-4
            ) {
              limitNotice = `Drawing size limit reached (${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} max)`;
              continue;
            }
            outerMinX = repMinX;
            outerMaxX = repMaxX;
            outerMinZ = repMinZ;
            outerMaxZ = repMaxZ;
            if (!nextList) nextList = [...prev];
            nextList[idx] = {
              x: cand.x,
              y: cand.y,
              z: cand.z,
              color: colorRef.current,
              material: materialRef.current,
              scale: candScale
            };
            continue;
          }
          if (prev.length + additions.length >= maxVoxels) {
            limitNotice = `Sculpture voxel limit (${maxVoxels}) reached`;
            break;
          }

          const nMinX = Math.min(minX, cand.x);
          const nMaxX = Math.max(maxX, cand.x);
          const nMinY = Math.min(minY, cand.y);
          const nMaxY = Math.max(maxY, cand.y);
          const nMinZ = Math.min(minZ, cand.z);
          const nMaxZ = Math.max(maxZ, cand.z);

          const nOuterMinX = Math.min(outerMinX, cand.x - candHalf);
          const nOuterMaxX = Math.max(outerMaxX, cand.x + candHalf);
          const nOuterMinZ = Math.min(outerMinZ, cand.z - candHalf);
          const nOuterMaxZ = Math.max(outerMaxZ, cand.z + candHalf);

          if (
            nOuterMaxX - nOuterMinX > maxHumanSpan + 1e-4 ||
            nOuterMaxZ - nOuterMinZ > maxHumanSpan + 1e-4
          ) {
            limitNotice = `Drawing size limit reached (${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} max)`;
            continue;
          }

          const spanX = Math.round((nMaxX - nMinX) / VOXEL_STEP) + 1;
          const spanY = Math.round((nMaxY - nMinY) / VOXEL_STEP) + 1;
          const spanZ = Math.round((nMaxZ - nMinZ) / VOXEL_STEP) + 1;
          if (spanX > AREA_LIMIT_BLOCKS || spanY > AREA_LIMIT_BLOCKS || spanZ > AREA_LIMIT_BLOCKS) {
            limitNotice = `Area span exceeds ${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS} blocks`;
            continue;
          }

          minX = nMinX;
          maxX = nMaxX;
          minY = nMinY;
          maxY = nMaxY;
          minZ = nMinZ;
          maxZ = nMaxZ;
          outerMinX = nOuterMinX;
          outerMaxX = nOuterMaxX;
          outerMinZ = nOuterMinZ;
          outerMaxZ = nOuterMaxZ;
          existingIndexByKey.set(cand.key, prev.length + additions.length);
          additions.push({
            x: cand.x,
            y: cand.y,
            z: cand.z,
            color: colorRef.current,
            material: materialRef.current,
            scale: candScale
          });
        }

        if (nextList || additions.length > 0) {
          if (paintingRef.current) {
            if (activeStrokeSnapshotRef.current !== null) {
              const snap = activeStrokeSnapshotRef.current;
              activeStrokeSnapshotRef.current = null;
              undoStackRef.current = [...undoStackRef.current.slice(-49), snap];
              redoStackRef.current = [];
              queueMicrotask(() => {
                setUndoDepth(undoStackRef.current.length);
                setRedoDepth(0);
              });
            }
          } else {
            undoStackRef.current = [...undoStackRef.current.slice(-49), prev];
            redoStackRef.current = [];
            queueMicrotask(() => {
              setUndoDepth(undoStackRef.current.length);
              setRedoDepth(0);
            });
          }
          const drawnAt = Date.now();
          const drawnLoc = normalizeDrawLocation(locationRef?.current);
          lastDrawAtRef.current = drawnAt;
          if (drawnLoc) {
            drawLocationRef.current = drawnLoc;
          }
          queueMicrotask(() => {
            markDrawActivity({ nowMs: drawnAt, locationOverride: drawnLoc });
          });
        }
        if (nextList) {
          return additions.length > 0 ? [...nextList, ...additions] : nextList;
        }
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });

      if (limitNotice || hadOutOfBounds) {
        queueMicrotask(() => {
          setSensorBanner(
            limitNotice ||
              `Drawing size limit reached (${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} max)`
          );
        });
      }
    },
    [
      cameraRef,
      config?.policy?.areaHalfSpanMeters,
      config?.policy?.humanMaxDrawSpanMeters,
      config?.policy?.maxVoxels,
      getActivePlacedItemColliders,
      locationRef,
      markDrawActivity,
      notifyBlockedByPlacedItem,
      reconcileAutoSurfaceAnchor,
      setSensorBanner,
      showTemporaryHint
    ]
  );

  const eraseTargetVoxel = useCallback(
    (target) => {
      if (!target || target.action !== 'erase' || !target.voxel) return false;
      const killKey = voxelKey(target.voxel.x, target.voxel.y, target.voxel.z);
      const now = performance.now();
      if (lastErasedKeyRef.current.key === killKey && now - lastErasedKeyRef.current.ts < 85) {
        return false;
      }
      lastErasedKeyRef.current = { key: killKey, ts: now };
      setVoxels((prev) => {
        const next = prev.filter((v) => voxelKey(v.x, v.y, v.z) !== killKey);
        if (next.length !== prev.length) {
          if (paintingRef.current) {
            if (activeStrokeSnapshotRef.current !== null) {
              const snap = activeStrokeSnapshotRef.current;
              activeStrokeSnapshotRef.current = null;
              undoStackRef.current = [...undoStackRef.current.slice(-49), snap];
              redoStackRef.current = [];
              queueMicrotask(() => {
                setUndoDepth(undoStackRef.current.length);
                setRedoDepth(0);
              });
            }
          } else {
            undoStackRef.current = [...undoStackRef.current.slice(-49), prev];
            redoStackRef.current = [];
            queueMicrotask(() => {
              setUndoDepth(undoStackRef.current.length);
              setRedoDepth(0);
            });
          }
        }
        if (next.length !== prev.length && next.length > 0) {
          const editedAt = Date.now();
          const editedLoc = normalizeDrawLocation(locationRef?.current);
          lastDrawAtRef.current = editedAt;
          if (editedLoc) {
            drawLocationRef.current = editedLoc;
          }
          queueMicrotask(() => {
            markDrawActivity({ nowMs: editedAt, locationOverride: editedLoc });
          });
        }
        return next;
      });
      return true;
    },
    [locationRef, markDrawActivity]
  );

  const applyVoxelAction = useCallback(
    (target) => {
      if (!target) return;
      if (target.action === 'erase') {
        eraseTargetVoxel(target);
        return;
      }
      if (target.action === 'blocked') {
        notifyBlockedByPlacedItem({
          reason: target.blockedReason || 'overlap',
          title: target.blockedByTitle || 'existing art'
        });
        return;
      }
      if (target.action === 'off_plane') {
        showTemporaryHint(
          `Aim at your locked ${target.planeLabel || 'plane'} or tap the center lock icon to unlock and pick another plane.`
        );
        return;
      }
      if (target.action === 'add' || target.action === 'replace') {
        if (movingTooFastRef.current) {
          paintingRef.current = false;
          canvasSprayingRef.current = false;
          onMovingTooFastBlockedRef.current?.();
          return;
        }
        if (!calibrationReadyRef.current) {
          onRequireCalibrationRef.current?.();
          showTemporaryHint(calibrationBlockReasonRef.current);
          return;
        }
        applyVoxelBatch([target]);
      }
    },
    [
      applyVoxelBatch,
      eraseTargetVoxel,
      notifyBlockedByPlacedItem,
      showTemporaryHint
    ]
  );

  // Keep transform mesh + bounding box + surface anchor synchronized
  useEffect(() => {
    const group = draftGroupRef.current;
    const cage = transformBoxRef.current;
    if (!group) return;

    if (mode !== 'transform') {
      group.position.set(0, 0, 0);
      group.rotation.set(0, 0, 0);
      group.scale.set(1, 1, 1);
      if (cage) cage.visible = false;
      return;
    }

    const s = artTransform.scale;
    const radX = THREE.MathUtils.degToRad(artTransform.rotXDeg || 0);
    const radY = THREE.MathUtils.degToRad(artTransform.rotYDeg || 0);
    const radZ = THREE.MathUtils.degToRad(artTransform.rotZDeg || 0);
    const pivotVec = new THREE.Vector3(transformPivot.x, transformPivot.y, transformPivot.z);
    const offsetVec = new THREE.Vector3(
      artTransform.offsetX,
      artTransform.offsetY,
      artTransform.offsetZ
    );
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(radX, radY, radZ, 'YXZ'));
    const transformedPivot = pivotVec.clone().multiplyScalar(s).applyQuaternion(quat);

    group.scale.setScalar(s);
    group.quaternion.copy(quat);
    group.position.copy(pivotVec).add(offsetVec).sub(transformedPivot);
    group.updateMatrixWorld(true);

    if (cage) {
      if (voxels.length > 0 || hasPlacedCatalogItem) {
        const nextBox = new THREE.Box3().setFromObject(group);
        if (cage.isObjectTransformGizmo && typeof cage.updateFromBox === 'function') {
          cage.updateFromBox(nextBox, {
            activeHandle: activeGizmoHandle,
            colliding: Boolean(transformCollision?.blocked)
          });
        } else {
          cage.box?.copy?.(nextBox);
          cage.visible = !nextBox.isEmpty();
          if (cage.material?.color?.setHex) {
            cage.material.color.setHex(transformCollision?.blocked ? 0xff3e7f : 0x00f5d4);
          }
        }
      } else {
        cage.visible = false;
      }
    }
  }, [
    mode,
    artTransform,
    transformPivot,
    transformCollision,
    activeGizmoHandle,
    voxels,
    hasPlacedCatalogItem,
    draftGroupRef,
    transformBoxRef
  ]);

  useEffect(() => {
    const marker = surfaceMarkerRef.current;
    const shadowPlane = shadowPlaneRef.current;
    const grid = gridHelperRef.current;
    if (!marker || !shadowPlane || !grid) return;

    if (!surfaceAnchor) {
      shadowPlane.position.set(0, -0.8, 0);
      shadowPlane.rotation.set(-Math.PI / 2, 0, 0);
      grid.position.set(0, -0.805, 0);
      grid.rotation.set(0, 0, 0);
      return;
    }

    const pos = new THREE.Vector3(surfaceAnchor.x, surfaceAnchor.y, surfaceAnchor.z);
    const normal = new THREE.Vector3(surfaceAnchor.nx, surfaceAnchor.ny, surfaceAnchor.nz).normalize();

    marker.visible = mode === 'draw';
    marker.position.copy(pos);
    marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);

    shadowPlane.position.copy(pos).addScaledVector(normal, -0.002);
    shadowPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);

    grid.position.copy(pos).addScaledVector(normal, -0.004);
    grid.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
  }, [surfaceAnchor, mode, surfaceMarkerRef, shadowPlaneRef, gridHelperRef]);

  const prevSyncStateRef = useRef({ mode: 'draw', tool: 'brush' });
  useEffect(() => {
    const prev = prevSyncStateRef.current;
    let syncedTool = null;
    if (mode !== prev.mode) {
      if (mode === 'transform' || mode === 'preview' || mode === 'publish') {
        syncedTool = mode;
      } else if (mode === 'draw') {
        syncedTool = tool;
      }
    } else if (tool !== prev.tool && mode === 'draw') {
      syncedTool = tool;
    }
    if (syncedTool) {
      activeKeyToolRef.current = syncedTool;
      setActiveKeyTool(syncedTool);
    }
    prevSyncStateRef.current = { mode, tool };
  }, [mode, tool]);

  const stopBrushPainting = useCallback(() => {
    if (paintHoldTimerRef.current) {
      clearTimeout(paintHoldTimerRef.current);
      paintHoldTimerRef.current = null;
    }
    if (canvasSprayTimerRef.current) {
      clearTimeout(canvasSprayTimerRef.current);
      canvasSprayTimerRef.current = null;
    }
    canvasSprayingRef.current = false;
    paintingRef.current = false;
    holdPointerIdRef.current = null;
    activeStrokeSnapshotRef.current = null;
    strokeDeviceOriginRef.current = null;
    spraycanStrokeDistRef.current = 0;
    setSpraycanProgress(0);
    if (sidePeekRef.current.active || Math.abs(sidePeekRef.current.currentYawRad) > 0.004) {
      sidePeekRef.current.active = false;
      sidePeekRef.current.pointerId = null;
      sidePeekRef.current.targetYawRad = 0;
      sidePeekRef.current.snappingBack = true;
      setSidePeekActive(false);
      setSidePeekDeg(0);
    }
    setPainting(false);
    setToolHolding(false);
    lastPaintPosRef.current = null;
  }, []);

  const resetArtTransformState = useCallback(() => {
    const identity = {
      scale: 1,
      rotXDeg: 0,
      rotYDeg: 0,
      rotZDeg: 0,
      offsetX: 0,
      offsetY: 0,
      offsetZ: 0
    };
    artTransformRef.current = identity;
    setArtTransformState(identity);
    setTransformCollision(null);
    activeCanvasPointersRef.current.clear();
    transformPinchRef.current = null;
    activeGizmoHandleRef.current = null;
    setActiveGizmoHandle('');
    if (draftGroupRef.current) {
      draftGroupRef.current.position.set(0, 0, 0);
      draftGroupRef.current.rotation.set(0, 0, 0);
      draftGroupRef.current.scale.set(1, 1, 1);
    }
    if (transformBoxRef.current) {
      transformBoxRef.current.visible = false;
      if (transformBoxRef.current.material?.color?.setHex) {
        transformBoxRef.current.material.color.setHex(0x00f5d4);
      }
    }
  }, [draftGroupRef, transformBoxRef]);

  // Immediately pause active spraying if calibration drops or movement exceeds walking speed mid-stroke (preserving placed blocks!)
  useEffect(() => {
    if ((!effectiveCalibrationReady || movingTooFast) && (paintingRef.current || canvasSprayingRef.current)) {
      stopBrushPainting();
    }
  }, [effectiveCalibrationReady, movingTooFast, stopBrushPainting]);

  const notifyToolUnavailable = useCallback(
    (toolId, reasonOverride = '') => {
      const info = toolAvailabilityRef.current?.[toolId];
      if (info?.movingTooFast) {
        const nowFast = Date.now();
        const lastFast = lastPrereqNotifyRef.current;
        if (lastFast.toolId === toolId && lastFast.msg === '__moving_too_fast__' && nowFast - lastFast.ts < 350) {
          return;
        }
        lastPrereqNotifyRef.current = { toolId, msg: '__moving_too_fast__', ts: nowFast };
        onMovingTooFastBlockedRef.current?.();
        return;
      }
      if (info?.needsCalibration) {
        onRequireCalibrationRef.current?.();
      }
      const msg =
        reasonOverride ||
        info?.reason ||
        'Complete the required step first before using this tool.';
      const now = Date.now();
      const last = lastPrereqNotifyRef.current;
      if (last.toolId === toolId && last.msg === msg && now - last.ts < 220) {
        return;
      }
      lastPrereqNotifyRef.current = { toolId, msg, ts: now };
      showTemporaryHint(msg);
    },
    [showTemporaryHint]
  );

  const ensureToolUsable = useCallback(
    (toolId) => {
      const info = toolAvailabilityRef.current?.[toolId];
      if (info && !info.usable) {
        notifyToolUnavailable(toolId, info.reason);
        return false;
      }
      return true;
    },
    [notifyToolUnavailable]
  );

  const enterTransformMode = useCallback(
    ({ pivotOverride = null, hintOverride = '' } = {}) => {
      stopBrushPainting();
      setPaletteOpen(false);
      occlusionRef.current?.reset?.();
      if (originStatusRef.current?.originBlocked) {
        const clearStatus = { originBlocked: false, originVisible: true, reason: '' };
        originStatusRef.current = clearStatus;
        setOriginStatus(clearStatus);
      }
      const pivot =
        pivotOverride ||
        (voxelsRef.current.length > 0
          ? computeVoxelCentroid(voxelsRef.current)
          : placedCatalogPivotRef?.current || { x: 0, y: 0, z: 0 });
      setTransformPivot(pivot);
      transformPivotRef.current = pivot;
      resetArtTransformState();
      setMode('transform');
      modeRef.current = 'transform';
      showTemporaryHint(
        hintOverride ||
          (voxelsRef.current.length || hasPlacedCatalogRef.current
            ? 'Art locked — drag 3D bars, 2-finger ↕ Z-pivot / ↔ rotate / pinch scale, or use sliders · tap ✅ to draw'
            : 'Transform locked — tap ✅ again to return to drawing mode')
      );
    },
    [placedCatalogPivotRef, resetArtTransformState, showTemporaryHint, stopBrushPainting]
  );

  const commitTransformAndExit = useCallback(
    (nextMode = 'draw', nextTool = null) => {
      const tr = artTransformRef.current;
      const pivot = transformPivotRef.current;
      const hadTransform = modeRef.current === 'transform' && hasNonIdentityTransform(tr);
      const placedColliders = getActivePlacedItemColliders();
      let blockedCommitTitle = '';

      if (hadTransform && hasPlacedCatalogRef.current) {
        const candBox = computeCandidateDraftWorldBox({
          draftGroup: draftGroupRef?.current || null,
          placedCatalogItem: placedCatalogItemRef?.current || null,
          voxels: voxelsRef.current || [],
          pivot,
          artTransform: tr,
          voxelStep: VOXEL_STEP
        });
        const catalogCol = testBoundingBoxAgainstPlacedItems({
          box: candBox,
          colliders: placedColliders,
          marginMeters: 0.04
        });
        if (catalogCol.blocked) {
          blockedCommitTitle = catalogCol.blockedBy?.title || 'existing art';
        } else {
          onCommitCatalogTransformRef.current?.(tr, pivot);
          markDrawActivity({ forceState: true });
        }
      }
      if (hadTransform && voxelsRef.current.length > 0) {
        const maxHumanSpan =
          config?.policy?.humanMaxDrawSpanMeters || HUMAN_MAX_DRAW_SPAN_METERS;
        const maxAllowedScale = computeMaxHumanDrawScale(voxelsRef.current, {
          step: VOXEL_STEP,
          rotYDeg: tr.rotYDeg,
          rotZDeg: tr.rotZDeg || 0,
          pivot,
          maxSpanMeters: maxHumanSpan,
          minScale: 0.25,
          maxScale: 2
        });
        const s = Math.min(tr.scale, maxAllowedScale);
        const quat = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            THREE.MathUtils.degToRad(tr.rotXDeg || 0),
            THREE.MathUtils.degToRad(tr.rotYDeg || 0),
            THREE.MathUtils.degToRad(tr.rotZDeg || 0),
            'YXZ'
          )
        );
        const safeLimit = (config?.policy?.areaHalfSpanMeters || AREA_HALF_SPAN_METERS) - VOXEL_STEP;
        const vec = new THREE.Vector3();
        const baked = voxelsRef.current.map((v) => {
          vec
            .set(v.x - pivot.x, v.y - pivot.y, v.z - pivot.z)
            .multiplyScalar(s)
            .applyQuaternion(quat);
          return {
            ...v,
            x: Math.max(-safeLimit, Math.min(safeLimit, Math.round((pivot.x + tr.offsetX + vec.x) * 1000) / 1000)),
            y: Math.max(-safeLimit, Math.min(safeLimit, Math.round((pivot.y + tr.offsetY + vec.y) * 1000) / 1000)),
            z: Math.max(-safeLimit, Math.min(safeLimit, Math.round((pivot.z + tr.offsetZ + vec.z) * 1000) / 1000)),
            scale: Math.min(2, Math.max(0.25, Math.round(((v.scale ?? 1) * s) * 100) / 100))
          };
        });
        const footprint = measureVoxelHorizontalFootprint(baked, {
          step: VOXEL_STEP,
          maxSpanMeters: maxHumanSpan
        });
        const collisionCheck = testTransformedVoxelsAgainstPlacedItems({
          voxels: baked,
          voxelStep: VOXEL_STEP,
          colliders: placedColliders
        });
        resetArtTransformState();
        if (collisionCheck.blocked || blockedCommitTitle) {
          showTemporaryHint(
            `Can't move or scale into "${
              collisionCheck.blockedBy?.title || blockedCommitTitle || 'existing art'
            }" on this land`
          );
        } else if (!footprint.exceedsLimit) {
          setVoxels(baked);
          markDrawActivity({ forceState: true });
        } else {
          showTemporaryHint(
            `Max drawing size is ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })} × ${formatDistance(HUMAN_MAX_DRAW_SPAN_METERS, resolveUnitSystem().unitSystem, { compact: true })}`
          );
        }
      } else {
        resetArtTransformState();
        if (blockedCommitTitle) {
          showTemporaryHint(
            `Can't place inside "${blockedCommitTitle}" — reverted to previous open spot.`
          );
        }
      }
      setMode(nextMode);
      modeRef.current = nextMode;
      if (nextTool) {
        setTool(nextTool);
        toolRef.current = nextTool;
      }
      if (nextMode === 'draw' && !blockedCommitTitle) {
        showTemporaryHint('Returned to drawing mode');
      }
    },
    [
      config?.policy?.areaHalfSpanMeters,
      config?.policy?.humanMaxDrawSpanMeters,
      draftGroupRef,
      getActivePlacedItemColliders,
      markDrawActivity,
      placedCatalogItemRef,
      resetArtTransformState,
      showTemporaryHint
    ]
  );

  const toggleTransformLock = useCallback(() => {
    if (modeRef.current === 'transform') {
      commitTransformAndExit('draw');
    } else {
      if (!ensureToolUsable('transform')) return;
      enterTransformMode();
    }
  }, [commitTransformAndExit, ensureToolUsable, enterTransformMode]);

  const clearCanvas = useCallback(() => {
    if (!ensureToolUsable('clear')) return;
    stopBrushPainting();
    if (voxelsRef.current.length > 0) {
      clearedBackupRef.current = voxelsRef.current;
      setHasClearedBackup(true);
      undoStackRef.current = [...undoStackRef.current.slice(-49), voxelsRef.current];
      redoStackRef.current = [];
      setUndoDepth(undoStackRef.current.length);
      setRedoDepth(0);
    }
    lastErasedKeyRef.current = { key: '', ts: 0 };
    resetArtTransformState();
    onResetSpatialOriginRef.current?.();
    onClearCatalogItemRef.current?.();
    surfaceAnchorRef.current = null;
    setSurfaceAnchor(null);
    setVoxels([]);
    if (toolRef.current === 'erase' || toolRef.current === 'stack') {
      setTool('brush');
      toolRef.current = 'brush';
    }
    if (modeRef.current === 'transform') {
      setMode('draw');
      modeRef.current = 'draw';
    }
    showTemporaryHint('Canvas cleared (tap Undo ↩️ to restore)');
  }, [ensureToolUsable, resetArtTransformState, showTemporaryHint, stopBrushPainting]);

  const handleUndo = useCallback(() => {
    if (!ensureToolUsable('undo')) return false;
    if (undoStackRef.current.length > 0) {
      const nextUndo = undoStackRef.current.slice(0, -1);
      const restored = undoStackRef.current[undoStackRef.current.length - 1];
      const currentSnap = voxelsRef.current || [];
      undoStackRef.current = nextUndo;
      redoStackRef.current = [...redoStackRef.current.slice(-49), currentSnap];
      setUndoDepth(nextUndo.length);
      setRedoDepth(redoStackRef.current.length);
      if (currentSnap.length === 0 && clearedBackupRef.current?.length) {
        clearedBackupRef.current = null;
        setHasClearedBackup(false);
      }
      setVoxels(restored);
      if (restored.length > 0) {
        markDrawActivity({ forceState: true });
      }
      triggerHaptic('undo');
      return true;
    }
    if (voxelsRef.current.length === 0 && clearedBackupRef.current?.length) {
      const restored = clearedBackupRef.current;
      clearedBackupRef.current = null;
      setHasClearedBackup(false);
      redoStackRef.current = [...redoStackRef.current.slice(-49), []];
      setRedoDepth(redoStackRef.current.length);
      setVoxels(restored);
      markDrawActivity({ forceState: true });
      showTemporaryHint('Cleared canvas restored');
      triggerHaptic('undo');
      return true;
    }
    if (voxelsRef.current.length > 0) {
      const currentSnap = voxelsRef.current;
      const sliced = currentSnap.slice(0, -1);
      redoStackRef.current = [...redoStackRef.current.slice(-49), currentSnap];
      setRedoDepth(redoStackRef.current.length);
      setVoxels(sliced);
      triggerHaptic('undo');
      return true;
    }
    return false;
  }, [ensureToolUsable, markDrawActivity, showTemporaryHint]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return false;
    const nextRedo = redoStackRef.current.slice(0, -1);
    const restored = redoStackRef.current[redoStackRef.current.length - 1];
    const currentSnap = voxelsRef.current || [];
    redoStackRef.current = nextRedo;
    undoStackRef.current = [...undoStackRef.current.slice(-49), currentSnap];
    setUndoDepth(undoStackRef.current.length);
    setRedoDepth(nextRedo.length);
    setVoxels(restored);
    if (restored.length > 0) {
      markDrawActivity({ forceState: true });
    }
    triggerHaptic('redo');
    return true;
  }, [markDrawActivity]);

  // Two-finger side-view orbit peek while holding Draw/Brush/Stack button:
  // A second finger touching anywhere on screen dims the camera & slides left/right to spin
  // the drawn model into a side view; releasing the second finger snaps the model right back!
  useEffect(() => {
    if ((!painting && !sidePeekActive) || typeof window === 'undefined') return undefined;
    const handleGlobalPointerDown = (e) => {
      if (!paintingRef.current) return;
      if (modeRef.current !== 'draw') return;
      if (toolRef.current !== 'brush' && toolRef.current !== 'stack' && toolRef.current !== 'pencil') {
        return;
      }
      if (holdPointerIdRef.current !== null && e.pointerId === holdPointerIdRef.current) return;
      if (sidePeekRef.current.active) return;
      if (e.target?.closest?.('[data-testid="ar-edge-undo-btn"], [data-testid="ar-edge-redo-btn"]')) {
        return;
      }
      sidePeekRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: Number(e.clientX) || 0,
        targetYawRad: 0,
        currentYawRad: sidePeekRef.current.currentYawRad || 0,
        pivot: computeVoxelCentroid(voxelsRef.current || []),
        snappingBack: false
      };
      lastPaintPosRef.current = null;
      setSidePeekActive(true);
      setSidePeekDeg(0);
      triggerHaptic('sidePeek');
    };

    const handleGlobalPointerMove = (e) => {
      const peek = sidePeekRef.current;
      if (!peek.active || e.pointerId !== peek.pointerId) return;
      const nextYaw = computeSidePeekYawRad(
        (Number(e.clientX) || 0) - peek.startX,
        window.innerWidth || 390
      );
      peek.targetYawRad = nextYaw;
      setSidePeekDeg(Math.round((nextYaw * 180) / Math.PI));
    };

    const handleGlobalPointerRelease = (e) => {
      const peek = sidePeekRef.current;
      if (!peek.active || e.pointerId !== peek.pointerId) return;
      peek.active = false;
      peek.pointerId = null;
      peek.targetYawRad = 0;
      peek.snappingBack = true;
      lastPaintPosRef.current = null;
      setSidePeekActive(false);
      setSidePeekDeg(0);
    };

    window.addEventListener('pointerdown', handleGlobalPointerDown, { capture: true });
    window.addEventListener('pointermove', handleGlobalPointerMove, { capture: true });
    window.addEventListener('pointerup', handleGlobalPointerRelease, { capture: true });
    window.addEventListener('pointercancel', handleGlobalPointerRelease, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', handleGlobalPointerDown, true);
      window.removeEventListener('pointermove', handleGlobalPointerMove, true);
      window.removeEventListener('pointerup', handleGlobalPointerRelease, true);
      window.removeEventListener('pointercancel', handleGlobalPointerRelease, true);
    };
  }, [painting, sidePeekActive]);

  const eraseStaleDrawingView = useCallback(
    (check) => {
      const hadVisibleContent =
        (voxelsRef.current?.length || 0) > 0 || Boolean(surfaceAnchorRef.current);
      stopBrushPainting();
      clearedBackupRef.current = null;
      setHasClearedBackup(false);
      undoStackRef.current = [];
      redoStackRef.current = [];
      setUndoDepth(0);
      setRedoDepth(0);
      lastErasedKeyRef.current = { key: '', ts: 0 };
      resetArtTransformState();
      voxelsRef.current = [];
      rebuildDraftMesh([]);
      setVoxels([]);
      surfaceAnchorRef.current = null;
      setSurfaceAnchor(null);
      onResetSpatialOriginRef.current?.();
      clearDrawActivity();
      if (toolRef.current === 'erase' || toolRef.current === 'stack') {
        setTool('brush');
        toolRef.current = 'brush';
      }
      if (modeRef.current === 'transform' || modeRef.current === 'publish') {
        setMode('draw');
        modeRef.current = 'draw';
      }
      onAutoEraseStaleDrawingRef.current?.(check);
      if (hadVisibleContent) {
        showTemporaryHint(
          `Moved over ${formatDistance(STALE_DRAW_ERASE_DISTANCE_METERS, resolveUnitSystem().unitSystem, { compact: true })} with no drawing for ${STALE_DRAW_ERASE_IDLE_MINUTES} min — view cleared.`
        );
      }
    },
    [clearDrawActivity, rebuildDraftMesh, resetArtTransformState, showTemporaryHint, stopBrushPainting]
  );

  const checkStaleDrawErase = useCallback(
    ({ nowMs = Date.now(), locationOverride = null, nudgeGpsIfIdle = false } = {}) => {
      const hasDrawnContent = Boolean(
        (voxelsRef.current?.length || 0) > 0 ||
          surfaceAnchorRef.current ||
          clearedBackupRef.current?.length
      );
      const currentLoc = locationOverride || locationRef?.current || location;
      const check = evaluateStaleDrawErase({
        hasDrawnContent,
        isActivelyDrawing: Boolean(paintingRef.current),
        isPublishing: Boolean(isPublishingRef?.current || modeRef.current === 'publish'),
        lastDrawAt: lastDrawAtRef.current,
        drawLocation: drawLocationRef.current,
        currentLocation: currentLoc,
        nowMs
      });
      if (check.shouldErase) {
        eraseStaleDrawingView(check);
        return check;
      }
      if (
        nudgeGpsIfIdle &&
        hasDrawnContent &&
        !paintingRef.current &&
        !isPublishingRef?.current &&
        lastDrawAtRef.current &&
        nowMs - lastDrawAtRef.current >= STALE_DRAW_ERASE_IDLE_MS
      ) {
        refreshLocationNowRef.current?.({ notifyNearby: false });
      }
      return check;
    },
    [eraseStaleDrawingView, isPublishingRef, location, locationRef]
  );

  const hasAnyDrawnContent =
    voxels.length > 0 || Boolean(hasPlacedCatalogItem) || Boolean(surfaceAnchor) || hasClearedBackup;

  // Keep draw activity anchored to the first valid GPS fix and cleared when canvas is emptied
  useEffect(() => {
    if (!hasAnyDrawnContent) {
      clearDrawActivity();
      return;
    }
    const normLoc = normalizeDrawLocation(location);
    if (!lastDrawAtRef.current) {
      markDrawActivity({ locationOverride: normLoc, forceState: true });
      return;
    }
    if (!drawLocationRef.current && normLoc) {
      markDrawActivity({ locationOverride: normLoc, preserveTimestamp: true, forceState: true });
    }
  }, [clearDrawActivity, hasAnyDrawnContent, location, markDrawActivity]);

  // Evaluate immediately on GPS movement or draw-state changes
  useEffect(() => {
    if (!hasAnyDrawnContent) return;
    checkStaleDrawErase();
  }, [
    checkStaleDrawErase,
    drawActivity.drawLocation,
    drawActivity.lastDrawAt,
    hasAnyDrawnContent,
    location
  ]);

  // Schedule exact 5-minute idle check, periodic fallback, and foreground/resume re-checks
  useEffect(() => {
    if (!hasAnyDrawnContent) return undefined;
    let exactTimer = null;
    const scheduleExact = () => {
      const latestTs = lastDrawAtRef.current || drawActivity.lastDrawAt || Date.now();
      const remainingMs = Math.max(250, STALE_DRAW_ERASE_IDLE_MS - (Date.now() - latestTs) + 50);
      exactTimer = setTimeout(() => {
        const res = checkStaleDrawErase({ nudgeGpsIfIdle: true });
        if (!res?.shouldErase && lastDrawAtRef.current) {
          const left = STALE_DRAW_ERASE_IDLE_MS - (Date.now() - lastDrawAtRef.current);
          if (left > 0 && left <= 2000) {
            exactTimer = setTimeout(() => {
              checkStaleDrawErase({ nudgeGpsIfIdle: true });
            }, left + 50);
          }
        }
      }, remainingMs);
    };
    scheduleExact();

    const pollTimer = setInterval(() => {
      checkStaleDrawErase({ nudgeGpsIfIdle: true });
    }, 15000);

    const onResumeCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      checkStaleDrawErase({ nudgeGpsIfIdle: true });
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onResumeCheck);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', onResumeCheck);
      window.addEventListener('focus', onResumeCheck);
    }

    return () => {
      clearTimeout(exactTimer);
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onResumeCheck);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', onResumeCheck);
        window.removeEventListener('focus', onResumeCheck);
      }
    };
  }, [checkStaleDrawErase, drawActivity.lastDrawAt, hasAnyDrawnContent]);

  const assertOriginUnblockedForPaint = useCallback(() => {
    if (!occlusionEnabledRef.current) {
      return true;
    }
    const cam = cameraRef.current;
    if (cam && occlusionRef.current) {
      const anchor = surfaceAnchorRef.current;
      const vList = voxelsRef.current || [];
      let ox = 0;
      let oy = 0;
      let oz = 0;
      let hasOrigin = false;
      let requiredVisible = false;
      if (anchor) {
        ox = anchor.x;
        oy = anchor.y;
        oz = anchor.z;
        hasOrigin = true;
        requiredVisible = Boolean(anchor.locked);
      } else if (vList.length > 0) {
        ox = vList[0].x;
        oy = vList[0].y;
        oz = vList[0].z;
        hasOrigin = true;
        requiredVisible = false;
      } else {
        const t = computeTargetVoxel();
        if (t && t.action === 'add') {
          ox = t.x;
          oy = t.y;
          oz = t.z;
          hasOrigin = true;
          requiredVisible = true;
        }
      }
      if (hasOrigin) {
        const proj = new THREE.Vector3(ox, oy, oz).project(cam);
        const sx = (proj.x + 1) * 0.5;
        const sy = (1 - proj.y) * 0.5;
        const onScreen =
          proj.z >= -1 && proj.z <= 1 && sx >= 0.04 && sx <= 0.96 && sy >= 0.04 && sy <= 0.96;
        const status = occlusionRef.current.evaluateOriginVisibility({
          x: sx,
          y: sy,
          onScreen,
          requiredVisible
        });
        originStatusRef.current = status;
        setOriginStatus(status);
      }
    }

    if (originStatusRef.current?.originBlocked) {
      const msg =
        originStatusRef.current.reason ||
        'View blocked. Move object away from camera.';
      showTemporaryHint(msg);
      setSensorBanner(msg);
      return false;
    }
    return true;
  }, [cameraRef, computeTargetVoxel, setSensorBanner, showTemporaryHint]);

  const startContinuousHoldTool = useCallback(
    (holdTool, opts = null) => {
      enterFullscreen();
      if (
        movingTooFastRef.current &&
        (holdTool === 'brush' ||
          holdTool === 'pencil' ||
          holdTool === 'pen' ||
          holdTool === 'spraycan' ||
          holdTool === 'stack')
      ) {
        onMovingTooFastBlockedRef.current?.();
        return;
      }
      if (!ensureToolUsable(holdTool)) return;
      if (holdTool === 'brush' && onFirstBrushUseRef.current?.()) {
        return;
      }
      if (
        (holdTool === 'brush' ||
          holdTool === 'pencil' ||
          holdTool === 'pen' ||
          holdTool === 'spraycan' ||
          holdTool === 'stack') &&
        !assertOriginUnblockedForPaint()
      ) {
        return;
      }
      if ((holdTool === 'pencil' || holdTool === 'pen') && !surfaceAnchorRef.current?.locked) {
        const lockedPlane = selectSurfaceAtScreenPointRef.current?.(undefined, undefined, {
          silent: true
        });
        if (!lockedPlane) return;
      }
      if (modeRef.current === 'transform') {
        commitTransformAndExit('draw', holdTool);
      } else {
        setMode('draw');
        modeRef.current = 'draw';
        setTool(holdTool);
        toolRef.current = holdTool;
      }
      paintingRef.current = true;
      holdPointerIdRef.current =
        opts && opts.pointerId !== undefined && opts.pointerId !== null ? opts.pointerId : null;
      activeStrokeSnapshotRef.current = voxelsRef.current || [];
      spraycanStrokeDistRef.current = 0;
      setSpraycanProgress(0);
      const camPos = cameraRef?.current?.position;
      strokeDeviceOriginRef.current =
        camPos && Number.isFinite(Number(camPos.x))
          ? { x: Number(camPos.x), y: Number(camPos.y), z: Number(camPos.z) }
          : null;
      setPainting(true);
      setToolHolding(true);
      if (holdTool === 'brush' || holdTool === 'spraycan') {
        triggerHaptic('brushStart');
      }
      const t = computeTargetVoxel(true);
      if (holdTool === 'erase') {
        eraseTargetVoxel(t);
      } else if (t && t.action === 'blocked') {
        lastPaintPosRef.current = null;
        notifyBlockedByPlacedItem({
          reason: t.blockedReason || 'overlap',
          title: t.blockedByTitle || 'existing art'
        });
      } else if (holdTool === 'spraycan' && t && (t.action === 'add' || t.action === 'replace')) {
        const cam = cameraRef?.current;
        const rightV = new THREE.Vector3(1, 0, 0);
        const upV = new THREE.Vector3(0, 1, 0);
        const fwdV = new THREE.Vector3(0, 0, -1);
        if (cam?.quaternion) {
          rightV.applyQuaternion(cam.quaternion).normalize();
          upV.applyQuaternion(cam.quaternion).normalize();
          fwdV.applyQuaternion(cam.quaternion).normalize();
        }
        const nibAxis = rightV.clone().multiplyScalar(0.788).addScaledVector(upV, 0.616).normalize();
        const depthAxis = surfaceAnchorRef.current?.locked
          ? {
              x: Number(surfaceAnchorRef.current.nx || -fwdV.x),
              y: Number(surfaceAnchorRef.current.ny || -fwdV.y),
              z: Number(surfaceAnchorRef.current.nz || -fwdV.z)
            }
          : { x: -fwdV.x, y: -fwdV.y, z: -fwdV.z };
        const centerPt = t.rawPoint || t;
        const stamp = buildCalligraphySpraycanStamp({
          center: centerPt,
          prevCenter: null,
          startDistanceM: 0,
          startPx: spraycanStartPxRef.current,
          endPx: spraycanEndPxRef.current,
          nibAxis: { x: nibAxis.x, y: nibAxis.y, z: nibAxis.z },
          depthAxis,
          thicknessLayers: 2,
          step: VOXEL_STEP,
          voxelScale: SPRAYCAN_VOXEL_SCALE
        });
        lastPaintPosRef.current = stamp.lastPoint || { x: centerPt.x, y: centerPt.y, z: centerPt.z };
        lastStackAtRef.current = performance.now();
        if (stamp.path.length > 0) {
          applyVoxelBatch(stamp.path);
        }
      } else if (t && (t.action === 'add' || t.action === 'replace')) {
        lastPaintPosRef.current = { x: t.x, y: t.y, z: t.z };
        lastStackAtRef.current = performance.now();
        applyVoxelBatch([t]);
      }
    },
    [
      applyVoxelBatch,
      assertOriginUnblockedForPaint,
      cameraRef,
      commitTransformAndExit,
      computeTargetVoxel,
      ensureToolUsable,
      enterFullscreen,
      eraseTargetVoxel,
      notifyBlockedByPlacedItem
    ]
  );

  const getDockHoldHandlers = useCallback(
    (holdTool) => ({
      onPointerDown: (e) => {
        if (e.button && e.button !== 0) return;
        e.preventDefault();
        if (!ensureToolUsable(holdTool)) return;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        startContinuousHoldTool(holdTool, { pointerId: e.pointerId });
      },
      onPointerUp: (e) => {
        stopBrushPainting();
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      },
      onPointerCancel: () => stopBrushPainting(),
      onContextMenu: (e) => e.preventDefault()
    }),
    [ensureToolUsable, startContinuousHoldTool, stopBrushPainting]
  );

  const selectKeyTool = useCallback(
    (toolId, { silent = false } = {}) => {
      activeKeyToolRef.current = toolId;
      setActiveKeyTool(toolId);
      const avail = toolAvailabilityRef.current?.[toolId];
      if (avail && !avail.usable) {
        if (!silent) {
          notifyToolUnavailable(toolId, avail.reason);
        }
        return;
      }
      if (toolId === 'transform') {
        enterTransformMode();
        return;
      }
      if (
        toolId === 'brush' ||
        toolId === 'pencil' ||
        toolId === 'pen' ||
        toolId === 'spraycan' ||
        toolId === 'stack' ||
        toolId === 'erase'
      ) {
        const prevTool = toolRef.current;
        if (modeRef.current === 'transform') {
          commitTransformAndExit('draw', toolId);
        } else {
          setMode('draw');
          setTool(toolId);
          toolRef.current = toolId;
        }
        if (!silent && toolId === 'brush' && prevTool !== 'brush') {
          onFirstBrushUseRef.current?.();
        }
      } else if (toolId === 'preview') {
        if (modeRef.current === 'transform') {
          commitTransformAndExit('preview');
        } else {
          setPaletteOpen(false);
          setMode('preview');
        }
      } else if (
        toolId === 'undo' ||
        toolId === 'clear' ||
        toolId === 'recenter' ||
        toolId === 'drafts' ||
        toolId === 'search' ||
        toolId === 'occlusion' ||
        toolId === 'pair' ||
        toolId === 'agent' ||
        toolId === 'publish'
      ) {
        if (modeRef.current === 'transform') {
          commitTransformAndExit('draw');
        } else if (!(toolId === 'publish' && modeRef.current === 'publish')) {
          setMode('draw');
        }
        if (
          toolId === 'publish' &&
          !silent &&
          (voxelsRef.current.length > 0 || hasPlacedCatalogRef.current) &&
          !userRef.current
        ) {
          markModalOpenedFromPointerUp();
          openPublishSheetRef?.current?.();
        }
      }
    },
    [commitTransformAndExit, enterTransformMode, notifyToolUnavailable, openPublishSheetRef]
  );

  const stepKeyTool = useCallback(
    (delta, opts = {}) => {
      const list = opts.visibleTools || KEY_TOOLS;
      const idx = list.findIndex((t) => t.id === activeKeyToolRef.current);
      const current = idx >= 0 ? idx : 0;
      const nextIdx = (((current + delta) % list.length) + list.length) % list.length;
      selectKeyTool(list[nextIdx].id, opts);
    },
    [selectKeyTool]
  );

  const triggerActiveKeyTool = useCallback(() => {
    const curTool = activeKeyToolRef.current;
    const isModalTool =
      curTool === 'publish' ||
      curTool === 'drafts' ||
      curTool === 'search' ||
      curTool === 'pair' ||
      curTool === 'agent';
    // Never request fullscreen right as a form modal opens (Android Chrome immediately exits
    // fullscreen on keyboard focus and causes viewport/backdrop glitches).
    if (!isModalTool) {
      enterFullscreen();
    }
    if (!ensureToolUsable(curTool)) {
      return;
    }
    recordToolUsage(curTool);
    if (curTool === 'transform') {
      toggleTransformLock();
    } else if (
      curTool === 'brush' ||
      curTool === 'pencil' ||
      curTool === 'pen' ||
      curTool === 'spraycan' ||
      curTool === 'stack' ||
      curTool === 'erase'
    ) {
      if (curTool === 'brush' && onFirstBrushUseRef.current?.()) {
        return;
      }
      if (
        (curTool === 'brush' ||
          curTool === 'pencil' ||
          curTool === 'pen' ||
          curTool === 'spraycan' ||
          curTool === 'stack') &&
        !assertOriginUnblockedForPaint()
      ) {
        return;
      }
      if (modeRef.current === 'transform') {
        commitTransformAndExit('draw', curTool);
      } else {
        setMode('draw');
        setTool(curTool);
        toolRef.current = curTool;
      }
      applyVoxelAction(computeTargetVoxel());
    } else if (curTool === 'undo') {
      handleUndo();
    } else if (curTool === 'clear') {
      clearCanvas();
    } else if (curTool === 'recenter') {
      recenterAimRef?.current?.();
      showTemporaryHint('3D aim recentered');
    } else if (curTool === 'search') {
      openCatalogSearchRef?.current?.();
    } else if (curTool === 'drafts') {
      openDraftsSheetRef?.current?.();
    } else if (curTool === 'occlusion') {
      setOcclusionEnabled((prev) => {
        const next = !prev;
        occlusionEnabledRef.current = next;
        if (!next) {
          occlusionRef.current?.reset?.();
          const clearStatus = { originBlocked: false, originVisible: true, reason: '' };
          originStatusRef.current = clearStatus;
          setOriginStatus(clearStatus);
        }
        showTemporaryHint(next ? 'Foreground Occlusion ON' : 'Foreground Occlusion OFF');
        return next;
      });
    } else if (curTool === 'pair') {
      openPairModalRef?.current?.();
    } else if (curTool === 'preview') {
      const next = modeRef.current === 'preview' ? 'draw' : 'preview';
      if (modeRef.current === 'transform') {
        commitTransformAndExit(next);
      } else {
        setPaletteOpen(false);
        setMode(next);
      }
    } else if (curTool === 'agent') {
      openAgentHandoffRef.current?.();
    } else if (curTool === 'publish') {
      openPublishSheetRef.current?.();
    }
  }, [
    applyVoxelAction,
    assertOriginUnblockedForPaint,
    clearCanvas,
    commitTransformAndExit,
    computeTargetVoxel,
    ensureToolUsable,
    enterFullscreen,
    handleUndo,
    openAgentHandoffRef,
    openCatalogSearchRef,
    openDraftsSheetRef,
    openPairModalRef,
    openPublishSheetRef,
    recenterAimRef,
    showTemporaryHint,
    toggleTransformLock
  ]);

  const handleKeyPointerDown = useCallback(
    (e) => {
      if (e.button && e.button !== 0) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if synthetic pointer
      }
      stopBrushPainting();
      const relAttr = e.target?.closest?.('[data-tool-rel]')?.getAttribute?.('data-tool-rel');
      const targetRel = relAttr != null ? Number(relAttr) : 0;
      const now = performance.now();
      keyGestureRef.current = {
        active: true,
        pointerId: e.pointerId,
        targetRel: Number.isFinite(targetRel) ? targetRel : 0,
        startX: e.clientX,
        anchorX: e.clientX,
        lastX: e.clientX,
        lastT: now,
        velocityX: 0,
        movedPx: 0,
        swiped: false,
        holdStarted: false
      };
      setSwipeDragPx(0);
      setIsDraggingKey(true);

      const curTool = activeKeyToolRef.current;
      if (
        targetRel === 0 &&
        (curTool === 'brush' ||
          curTool === 'spraycan' ||
          curTool === 'stack' ||
          curTool === 'pencil' ||
          curTool === 'pen' ||
          curTool === 'erase')
      ) {
        setToolHolding(true);
        const holdDelayMs = curTool === 'brush' || curTool === 'spraycan' ? 75 : 145;
        paintHoldTimerRef.current = setTimeout(() => {
          if (!keyGestureRef.current.active || keyGestureRef.current.swiped) return;
          keyGestureRef.current.holdStarted = true;
          recordToolUsage(curTool);
          startContinuousHoldTool(curTool, { pointerId: keyGestureRef.current.pointerId });
        }, holdDelayMs);
      }
    },
    [startContinuousHoldTool, stopBrushPainting]
  );

  const handleKeyPointerMove = useCallback(
    (e, visibleTools) => {
      const g = keyGestureRef.current;
      if (!g.active || g.pointerId !== e.pointerId) return;
      const now = performance.now();
      const dt = Math.max(4, now - g.lastT);
      const stepVx = (e.clientX - g.lastX) / dt;
      g.velocityX = g.velocityX * 0.45 + stepVx * 0.55;
      g.movedPx += Math.abs(e.clientX - g.lastX);
      g.lastX = e.clientX;
      g.lastT = now;

      if (!g.swiped && Math.abs(e.clientX - g.startX) >= 12) {
        g.swiped = true;
        stopBrushPainting();
      }

      let dx = e.clientX - g.anchorX;
      while (dx >= KEY_CAROUSEL_SLOT_PX * 0.58) {
        stepKeyTool(-1, { silent: true, visibleTools });
        g.anchorX += KEY_CAROUSEL_SLOT_PX;
        dx -= KEY_CAROUSEL_SLOT_PX;
        navigator.vibrate?.(8);
      }
      while (dx <= -KEY_CAROUSEL_SLOT_PX * 0.58) {
        stepKeyTool(1, { silent: true, visibleTools });
        g.anchorX -= KEY_CAROUSEL_SLOT_PX;
        dx += KEY_CAROUSEL_SLOT_PX;
        navigator.vibrate?.(8);
      }
      setSwipeDragPx(Math.max(-KEY_CAROUSEL_SLOT_PX, Math.min(KEY_CAROUSEL_SLOT_PX, dx)));
    },
    [stepKeyTool, stopBrushPainting]
  );

  const handleKeyPointerUp = useCallback(
    (e, visibleTools) => {
      const g = keyGestureRef.current;
      if (!g.active) return;
      const wasSwiped = g.swiped;
      const wasHold = g.holdStarted;
      const movedPx = g.movedPx;
      const targetRel = g.targetRel;
      const flickVx = g.velocityX;
      const residualDx = e.clientX - g.anchorX;

      keyGestureRef.current.active = false;
      keyGestureRef.current.swiped = false;
      keyGestureRef.current.holdStarted = false;
      setIsDraggingKey(false);
      setSwipeDragPx(0);
      stopBrushPainting();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      if (!wasHold) {
        if (wasSwiped) {
          if (Math.abs(residualDx) >= 10 && Math.abs(flickVx) > 0.35) {
            stepKeyTool(flickVx < 0 ? 1 : -1, { visibleTools });
            navigator.vibrate?.(8);
          } else if (Math.abs(residualDx) >= KEY_CAROUSEL_SLOT_PX * 0.38) {
            stepKeyTool(residualDx < 0 ? 1 : -1, { visibleTools });
            navigator.vibrate?.(8);
          } else {
            const landedTool = activeKeyToolRef.current;
            const landedAvail = toolAvailabilityRef.current?.[landedTool];
            if (landedAvail && !landedAvail.usable) {
              notifyToolUnavailable(landedTool, landedAvail.reason);
            } else if (
              landedTool === 'publish' &&
              voxelsRef.current.length > 0 &&
              !userRef.current
            ) {
              e.preventDefault?.();
              markModalOpenedFromPointerUp();
              openPublishSheetRef?.current?.();
            }
          }
        } else if (movedPx < 16) {
          if (targetRel !== 0) {
            stepKeyTool(targetRel, { visibleTools });
          } else {
            const curTool = activeKeyToolRef.current;
            if (
              curTool === 'publish' ||
              curTool === 'drafts' ||
              curTool === 'search' ||
              curTool === 'pair' ||
              curTool === 'agent'
            ) {
              e.preventDefault?.();
              markModalOpenedFromPointerUp();
            }
            triggerActiveKeyTool();
          }
        }
      }
    },
    [notifyToolUnavailable, openPublishSheetRef, stepKeyTool, stopBrushPainting, triggerActiveKeyTool]
  );

  const handleKeyPointerCancel = useCallback(() => {
    keyGestureRef.current.active = false;
    keyGestureRef.current.swiped = false;
    keyGestureRef.current.holdStarted = false;
    setIsDraggingKey(false);
    setSwipeDragPx(0);
    stopBrushPainting();
  }, [stopBrushPainting]);

  const unlockSurfaceAnchor = useCallback(
    ({ silent = false, forPlaneSwitch = false } = {}) => {
      const hadLock = Boolean(surfaceAnchorRef.current?.locked);
      const isPencilMode = toolRef.current === 'pencil';
      surfaceAnchorRef.current = null;
      setSurfaceAnchor(null);
      const nextAwaiting = Boolean(forPlaneSwitch || (hadLock && isPencilMode));
      awaitingPlaneSwitchRef.current = nextAwaiting;
      setAwaitingPlaneSwitch(nextAwaiting);
      if (hadLock && !silent) {
        showTemporaryHint(
          isPencilMode
            ? 'Plane unlocked — tap a new surface or hold circle to switch Pencil plane'
            : 'Draw location unlocked — aim & hold circle to lock a new spot'
        );
      }
      return hadLock;
    },
    [showTemporaryHint]
  );

  const selectSurfaceAtScreenPoint = useCallback(
    (clientX, clientY, { silent = false } = {}) => {
      if (!calibrationReadyRef.current) {
        onRequireCalibrationRef.current?.();
        showTemporaryHint(calibrationBlockReasonRef.current);
        return null;
      }
      const host = canvasHostRef.current;
      const cam = cameraRef.current;
      if (!host || !cam) return null;

      cam.updateMatrixWorld?.(true);
      const rect = host.getBoundingClientRect();
      const px = clientX ?? rect.left + rect.width * 0.5;
      const py = clientY ?? rect.top + rect.height * 0.5;
      const normX = Math.max(0.05, Math.min(0.95, (px - rect.left) / Math.max(1, rect.width)));
      const normY = Math.max(0.05, Math.min(0.95, (py - rect.top) / Math.max(1, rect.height)));
      const ndc = new THREE.Vector2(normX * 2 - 1, -(normY * 2 - 1));

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, cam);
      const dir = raycaster.ray.direction.clone().normalize();
      const origin = raycaster.ray.origin.clone();

      const draftTargets = draftGroupRef.current ? draftGroupRef.current.children : [];
      const voxelHits = draftTargets.length ? raycaster.intersectObjects(draftTargets, false) : [];
      if (voxelHits.length > 0) {
        const hit = voxelHits[0];
        const worldNormal = hit.face.normal
          .clone()
          .transformDirection(hit.object.matrixWorld)
          .normalize();
        const depthM = Math.max(0.45, Math.min(MAX_LOCKED_BRUSH_PLANE_DIST_M, hit.distance));
        const anchorPt =
          hit.distance > MAX_LOCKED_BRUSH_PLANE_DIST_M
            ? origin.clone().addScaledVector(dir, depthM)
            : hit.point;
        const roundedDepth = Number(depthM.toFixed(2));
        const facePlaneLabel = describePencilFacePlane(worldNormal);
        const nextAnchor = {
          x: anchorPt.x,
          y: anchorPt.y,
          z: anchorPt.z,
          nx: worldNormal.x,
          ny: worldNormal.y,
          nz: worldNormal.z,
          depthM: roundedDepth,
          label: facePlaneLabel,
          source: 'voxel',
          sharpnessScore: 1,
          locked: true
        };
        if (!(voxelsRef.current?.length > 0 && surfaceAnchorRef.current?.locked)) {
          const safeReach = clampStableSurfaceDepth(roundedDepth, reachRef.current);
          reachRef.current = safeReach;
          setReachMeters(safeReach);
        }
        surfaceAnchorRef.current = nextAnchor;
        setSurfaceAnchor(nextAnchor);
        awaitingPlaneSwitchRef.current = false;
        setAwaitingPlaneSwitch(false);
        if (!lastDrawAtRef.current) {
          markDrawActivity({ preserveTimestamp: true, forceState: true });
        }
        if (!silent) {
          const depthLabel = formatShortLength(depthM, resolveUnitSystem().unitSystem, {
            decimals: 1,
            compact: true
          });
          showTemporaryHint(
            toolRef.current === 'pencil' || toolRef.current === 'pen'
              ? `Pencil locked to ${facePlaneLabel} (${depthLabel}) — hold to draw on this plane`
              : `Locked to ${facePlaneLabel} (${depthLabel})`
          );
        }
        return nextAnchor;
      }

      if (
        (toolRef.current === 'pencil' || toolRef.current === 'pen') &&
        (voxelsRef.current?.length || 0) > 0
      ) {
        const activePencilScale = normalizeBlockScale(blockSizeRef.current);
        const adjSlot = findBestAdjacentVoxelSlot({
          rayOrigin: origin,
          rayDir: dir,
          voxels: voxelsRef.current,
          step: VOXEL_STEP,
          blockScale: activePencilScale,
          maxDistance: 12
        });
        if (adjSlot) {
          const nextAnchor = buildPencilPlaneAnchorFromFace({
            parentVoxel: adjSlot.parentVoxel,
            normal: { x: adjSlot.nx, y: adjSlot.ny, z: adjSlot.nz },
            face: adjSlot.face,
            step: VOXEL_STEP,
            depthM: adjSlot.rayDistance
          });
          if (nextAnchor) {
            if (!(voxelsRef.current?.length > 0 && surfaceAnchorRef.current?.locked)) {
              const safeReach = clampStableSurfaceDepth(nextAnchor.depthM, reachRef.current);
              reachRef.current = safeReach;
              setReachMeters(safeReach);
            }
            surfaceAnchorRef.current = nextAnchor;
            setSurfaceAnchor(nextAnchor);
            awaitingPlaneSwitchRef.current = false;
            setAwaitingPlaneSwitch(false);
            if (!lastDrawAtRef.current) {
              markDrawActivity({ preserveTimestamp: true, forceState: true });
            }
            if (!silent) {
              showTemporaryHint(
                `Pencil locked to ${nextAnchor.label} — hold to draw on this plane`
              );
            }
            return nextAnchor;
          }
        }
      }

      const patch = polRef.current?.analyzeSurfacePatch?.(normX, normY);
      const sharpness = patch ? patch.sharpnessScore : 0.35;
      let label = 'Mid-Air Spot';
      let depthM = reachRef.current;
      let nx = -dir.x;
      let ny = -dir.y;
      let nz = -dir.z;

      if (dir.y < -0.36) {
        label = 'Floor';
        nx = 0;
        ny = 1;
        nz = 0;
        depthM = clampStableSurfaceDepth(Math.max(0.75, 1.25 / -dir.y), reachRef.current);
      } else if (dir.y < -0.12) {
        label = 'Table / Ledge';
        nx = 0;
        ny = 1;
        nz = 0;
        depthM = clampStableSurfaceDepth(Math.max(0.7, 0.65 / -dir.y), reachRef.current);
      } else if (sharpness >= 0.22) {
        label = 'Wall / Surface';
        const horizLen = Math.hypot(dir.x, dir.z);
        if (horizLen > 0.15) {
          nx = -dir.x / horizLen;
          ny = 0;
          nz = -dir.z / horizLen;
        }
        depthM = clampStableSurfaceDepth(Math.max(0.85, 2.2 - sharpness * 0.7), reachRef.current);
      } else {
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        depthM = clampStableSurfaceDepth(depthM, reachRef.current);
      }

      const pt = origin.addScaledVector(dir, depthM);
      const roundedDepth = Number(depthM.toFixed(2));
      const nextAnchor = {
        x: pt.x,
        y: pt.y,
        z: pt.z,
        nx,
        ny,
        nz,
        depthM: roundedDepth,
        label,
        source: 'surface',
        sharpnessScore: Number(sharpness.toFixed(2)),
        locked: true
      };
      if (!(voxelsRef.current?.length > 0 && surfaceAnchorRef.current?.locked)) {
        reachRef.current = roundedDepth;
        setReachMeters(roundedDepth);
      }
      surfaceAnchorRef.current = nextAnchor;
      setSurfaceAnchor(nextAnchor);
      awaitingPlaneSwitchRef.current = false;
      setAwaitingPlaneSwitch(false);
      if (!lastDrawAtRef.current) {
        markDrawActivity({ preserveTimestamp: true, forceState: true });
      }
      if (!silent) {
        const depthLabel = formatShortLength(depthM, resolveUnitSystem().unitSystem, {
          decimals: 1,
          compact: true
        });
        showTemporaryHint(
          toolRef.current === 'pencil'
            ? `Pencil locked to ${label} plane (${depthLabel}) — pixels stay on this plane`
            : `Locked at ${label} (${depthLabel})`
        );
      }
      return nextAnchor;
    },
    [
      cameraRef,
      canvasHostRef,
      draftGroupRef,
      markDrawActivity,
      polRef,
      setReachMeters,
      showTemporaryHint
    ]
  );
  selectSurfaceAtScreenPointRef.current = selectSurfaceAtScreenPoint;

  const seedVoxelAtAnchor = useCallback(() => {
    if (!surfaceAnchor) return;
    if (!ensureToolUsable('brush')) return;
    if (!assertOriginUnblockedForPaint()) return;
    const normal = new THREE.Vector3(surfaceAnchor.nx, surfaceAnchor.ny, surfaceAnchor.nz).normalize();
    const p = new THREE.Vector3(surfaceAnchor.x, surfaceAnchor.y, surfaceAnchor.z).addScaledVector(
      normal,
      VOXEL_STEP * 0.5
    );
    applyVoxelBatch([
      {
        action: 'add',
        x: snapCoord(p.x),
        y: snapCoord(p.y),
        z: snapCoord(p.z)
      }
    ]);
  }, [applyVoxelBatch, assertOriginUnblockedForPaint, ensureToolUsable, surfaceAnchor]);

  const drawAtCenter = useCallback(() => {
    const rawTool = toolRef.current;
    const curTool =
      rawTool === 'pencil' ||
      rawTool === 'pen' ||
      rawTool === 'spraycan' ||
      rawTool === 'erase' ||
      rawTool === 'stack'
        ? rawTool
        : 'brush';
    if (curTool !== 'erase' && movingTooFastRef.current) {
      onMovingTooFastBlockedRef.current?.();
      return false;
    }
    if (!ensureToolUsable(curTool)) return false;
    if (curTool !== 'erase' && !assertOriginUnblockedForPaint()) return false;
    if (modeRef.current === 'transform') {
      commitTransformAndExit('draw', curTool);
    } else if (modeRef.current !== 'draw') {
      setMode('draw');
      modeRef.current = 'draw';
    }
    if ((curTool === 'pencil' || curTool === 'pen') && !surfaceAnchorRef.current?.locked) {
      const lockedPlane = selectSurfaceAtScreenPoint(undefined, undefined, { silent: false });
      if (!lockedPlane) return false;
    }
    const target = computeTargetVoxel(curTool === 'erase', null);
    if (!target) return false;
    applyVoxelAction(target);
    return true;
  }, [
    applyVoxelAction,
    assertOriginUnblockedForPaint,
    commitTransformAndExit,
    computeTargetVoxel,
    ensureToolUsable,
    selectSurfaceAtScreenPoint
  ]);

  const handleCanvasPointerDown = useCallback(
    (e) => {
      activeCanvasPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (modeRef.current === 'transform') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (activeCanvasPointersRef.current.size >= 2) {
          activeGizmoHandleRef.current = null;
          setActiveGizmoHandle('');
          const pts = Array.from(activeCanvasPointersRef.current.values());
          transformPinchRef.current = captureTwoFingerFrame(pts);
        } else {
          transformPinchRef.current = null;
          // Raycast against interactive Land-style 3D gizmo bars & corner orbs
          const gizmo = transformBoxRef.current;
          const host = canvasHostRef.current;
          const cam = cameraRef.current;
          const interactive = gizmo?.getInteractiveMeshes?.();
          if (gizmo?.visible && host && cam && Array.isArray(interactive) && interactive.length > 0) {
            const rect = host.getBoundingClientRect();
            const ndc = new THREE.Vector2(
              ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
              -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
            );
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(ndc, cam);
            const hits = raycaster.intersectObjects(interactive, false);
            const hit = hits.find((h) => h.object?.userData?.gizmoHandle && h.object?.userData?.gizmoAction);
            if (hit) {
              const handleKey = hit.object.userData.gizmoHandle;
              const handleAction = hit.object.userData.gizmoAction;
              activeGizmoHandleRef.current = { key: handleKey, action: handleAction };
              setActiveGizmoHandle(handleKey);
            } else {
              activeGizmoHandleRef.current = null;
              setActiveGizmoHandle('');
            }
          } else {
            activeGizmoHandleRef.current = null;
            setActiveGizmoHandle('');
          }
        }
        return;
      }
      dragStartRef.current = { x: e.clientX, y: e.clientY };
      tapStartRef.current = { x: e.clientX, y: e.clientY, t: performance.now() };

      // Spray-can & Pencil continuous hold inside the centered 65% viewport-width target band
      const hostRect = canvasHostRef.current?.getBoundingClientRect?.();
      const insideCenterBand =
        !hostRect ||
        hostRect.width <= 0 ||
        Math.abs((e.clientX - hostRect.left) / hostRect.width - 0.5) <= 0.325;
      if (
        calibrationReadyRef.current &&
        modeRef.current === 'draw' &&
        (toolRef.current === 'brush' ||
          toolRef.current === 'spraycan' ||
          toolRef.current === 'pencil' ||
          toolRef.current === 'pen') &&
        insideCenterBand &&
        !isInteractingWithLandRef?.current &&
        (rawOrientationRef.current || webxrActiveRef?.current) &&
        activeCanvasPointersRef.current.size === 1
      ) {
        const activeHoldTool = toolRef.current;
        if (canvasSprayTimerRef.current) clearTimeout(canvasSprayTimerRef.current);
        canvasSprayTimerRef.current = setTimeout(() => {
          canvasSprayTimerRef.current = null;
          if (!tapStartRef.current || activeCanvasPointersRef.current.size !== 1) return;
          canvasSprayingRef.current = true;
          startContinuousHoldTool(activeHoldTool, { pointerId: e.pointerId });
        }, 115);
      }
    },
    [
      cameraRef,
      canvasHostRef,
      isInteractingWithLandRef,
      rawOrientationRef,
      webxrActiveRef,
      startContinuousHoldTool,
      transformBoxRef
    ]
  );

  const handleCanvasPointerMove = useCallback(
    (e) => {
      const pointers = activeCanvasPointersRef.current;
      const prevPt = pointers.get(e.pointerId);
      if (pointers.has(e.pointerId)) {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (modeRef.current === 'transform') {
        if (!prevPt || !pointers.size) return;
        const cam = cameraRef.current;
        const camQuat = cam?.quaternion || new THREE.Quaternion();
        const camPos = cam?.position || new THREE.Vector3();
        if (pointers.size >= 2) {
          const pts = Array.from(pointers.values());
          if (!transformPinchRef.current) {
            transformPinchRef.current = captureTwoFingerFrame(pts);
            return;
          }
          const step = computeTwoFingerTransformStep({
            prevFrame: transformPinchRef.current,
            nextPointers: pts,
            cameraQuaternion: camQuat,
            cameraPosition: camPos,
            pivot: transformPivotRef.current,
            currentTransform: artTransformRef.current,
            minScale: 0.25,
            maxScale: hasPlacedCatalogRef.current ? 2.5 : 2
          });
          transformPinchRef.current = step.nextFrame;
          setArtTransform(step.nextTransform);
        } else if (pointers.size === 1) {
          if (!cam) return;
          const dx = e.clientX - prevPt.x;
          const dy = e.clientY - prevPt.y;
          const grabbedHandle = activeGizmoHandleRef.current;
          const next = grabbedHandle?.action
            ? computeGizmoHandleDragStep({
                handleAction: grabbedHandle.action,
                dx,
                dy,
                cameraQuaternion: camQuat,
                cameraPosition: camPos,
                pivot: transformPivotRef.current,
                currentTransform: artTransformRef.current,
                minScale: 0.25,
                maxScale: hasPlacedCatalogRef.current ? 2.5 : 2
              })
            : computeOneFingerDragStep({
                dx,
                dy,
                cameraQuaternion: camQuat,
                cameraPosition: camPos,
                pivot: transformPivotRef.current,
                currentTransform: artTransformRef.current
              });
          setArtTransform(next);
        }
        return;
      }

      if (!dragStartRef.current || rawOrientationRef.current || paintingRef.current) return;
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      dragStartRef.current = { x: e.clientX, y: e.clientY };
      fallbackEulerRef.current.yaw -= dx * 0.004;
      fallbackEulerRef.current.pitch = Math.max(
        -1.2,
        Math.min(1.2, fallbackEulerRef.current.pitch - dy * 0.004)
      );
    },
    [cameraRef, fallbackEulerRef, rawOrientationRef, setArtTransform]
  );

  const handleCanvasPointerCancel = useCallback(
    (e) => {
      activeCanvasPointersRef.current.delete(e.pointerId);
      if (activeCanvasPointersRef.current.size < 2) {
        transformPinchRef.current = null;
      }
      if (activeCanvasPointersRef.current.size === 0 && activeGizmoHandleRef.current) {
        activeGizmoHandleRef.current = null;
        setActiveGizmoHandle('');
      }
      if (canvasSprayTimerRef.current) {
        clearTimeout(canvasSprayTimerRef.current);
        canvasSprayTimerRef.current = null;
      }
      if (canvasSprayingRef.current) {
        stopBrushPainting();
      }
      dragStartRef.current = null;
      tapStartRef.current = null;
    },
    [stopBrushPainting]
  );

  const handleCanvasPointerUp = useCallback(
    (e) => {
      activeCanvasPointersRef.current.delete(e.pointerId);
      if (activeCanvasPointersRef.current.size < 2) {
        transformPinchRef.current = null;
      }
      if (activeCanvasPointersRef.current.size === 0 && activeGizmoHandleRef.current) {
        activeGizmoHandleRef.current = null;
        setActiveGizmoHandle('');
      }
      if (canvasSprayTimerRef.current) {
        clearTimeout(canvasSprayTimerRef.current);
        canvasSprayTimerRef.current = null;
      }
      const wasCanvasSpray = canvasSprayingRef.current;
      if (wasCanvasSpray) {
        stopBrushPainting();
      }
      dragStartRef.current = null;
      const start = tapStartRef.current;
      tapStartRef.current = null;
      if (wasCanvasSpray || !start || modeRef.current === 'transform') return;

      const moveDist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (moveDist > 14) return;

      if (modeRef.current === 'draw') {
        if (!paintingRef.current && !keyGestureRef.current.active) {
          // Check if the user tapped a visible nearby 3D land volume or its sculpture first
          const host = canvasHostRef.current;
          const cam = cameraRef.current;
          const nearbyGroup = nearbyGroupRef.current;
          if (
            host &&
            cam &&
            nearbyGroup &&
            nearbyGroup.visible !== false &&
            nearbyGroup.children.length > 0 &&
            onTapArLand
          ) {
            const rect = host.getBoundingClientRect();
            const ndc = new THREE.Vector2(
              ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
              -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
            );
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(ndc, cam);
            const hits = raycaster.intersectObjects(nearbyGroup.children, true);
            const hitLandObj = hits.find(
              (h) => h.object?.userData?.parcel || h.object?.userData?.isArLandHit
            );
            if (hitLandObj?.object?.userData?.parcel) {
              onTapArLand(
                hitLandObj.object.userData.parcel,
                hitLandObj.object.userData.sculpture || null
              );
              return;
            }
          }
          // If already interacting with a land and user taps empty sky, exit interaction smoothly
          if (isInteractingWithLandRef?.current && onTapArLand) {
            onTapArLand(null, null);
            return;
          }
          // Pencil mode: lock onto one selected plane so all pixels stay on that plane;
          // after unlocking/switching, the next tap locks the newly selected plane.
          if (toolRef.current === 'pencil') {
            if (!ensureToolUsable('pencil') || !assertOriginUnblockedForPaint()) return;
            if (!surfaceAnchorRef.current?.locked) {
              const wasSwitching = awaitingPlaneSwitchRef.current;
              const lockedPlane = selectSurfaceAtScreenPoint(e.clientX, e.clientY);
              if (!lockedPlane) return;
              if (wasSwitching) return;
            }
            const tapTarget = computeTargetVoxel(false, { clientX: e.clientX, clientY: e.clientY });
            if (tapTarget?.action === 'off_plane') {
              showTemporaryHint(
                `Aim at your locked ${tapTarget.planeLabel || 'plane'} or tap the center lock icon to unlock and pick another plane.`
              );
            } else if (tapTarget?.action === 'blocked') {
              notifyBlockedByPlacedItem({
                reason: tapTarget.blockedReason || 'overlap',
                title: tapTarget.blockedByTitle || 'existing art'
              });
            } else if (tapTarget && (tapTarget.action === 'add' || tapTarget.action === 'replace')) {
              applyVoxelBatch([tapTarget]);
            }
            return;
          }
          // Eraser mode: tapping a placed block directly erases it cleanly
          if (toolRef.current === 'erase') {
            const tapTarget = computeTargetVoxel(true, { clientX: e.clientX, clientY: e.clientY });
            if (tapTarget && tapTarget.action === 'erase') {
              eraseTargetVoxel(tapTarget);
            }
            return;
          }
          if (
            shouldPreserveLockedSurfaceOnTap({
              tool: toolRef.current,
              hasLockedAnchor: Boolean(surfaceAnchorRef.current?.locked),
              hasPlacedVoxels: (voxelsRef.current?.length || 0) > 0
            })
          ) {
            return;
          }
          selectSurfaceAtScreenPoint(e.clientX, e.clientY);
        }
        return;
      }

      if (modeRef.current !== 'preview') return;

      const host = canvasHostRef.current;
      const cam = cameraRef.current;
      const nearbyGroup = nearbyGroupRef.current;
      if (!host || !cam || !nearbyGroup || nearbyGroup.visible === false) return;

      const rect = host.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, cam);
      const hits = raycaster.intersectObjects(nearbyGroup.children, true);
      const hitWithSculpture = hits.find((h) => h.object?.userData?.sculpture);
      if (hitWithSculpture) {
        const hitSc = hitWithSculpture.object.userData.sculpture;
        arTargetedIdRef.current = hitSc.id;
        const loc = locationRef.current;
        const d = loc ? haversineMeters(loc.lat, loc.lng, hitSc.lat, hitSc.lng) : hitWithSculpture.distance;
        setArTargetedSculpture({ sculpture: hitSc, distanceM: d });
        // Chat is strictly Land-only — tapping a 3D object inspects the object (or its Land), never opens chat.
        if (typeof onInspectSculpture === 'function') {
          onInspectSculpture(hitSc);
        } else if (hitWithSculpture.object?.userData?.parcel && onTapArLand) {
          onTapArLand(hitWithSculpture.object.userData.parcel, hitSc);
        }
        return;
      }
      const hitLandOnly = hits.find(
        (h) => h.object?.userData?.parcel || h.object?.userData?.isArLandHit
      );
      if (hitLandOnly?.object?.userData?.parcel && onTapArLand) {
        onTapArLand(hitLandOnly.object.userData.parcel, null);
      } else if (isInteractingWithLandRef?.current && onTapArLand) {
        onTapArLand(null, null);
      }
    },
    [
      applyVoxelBatch,
      arTargetedIdRef,
      assertOriginUnblockedForPaint,
      cameraRef,
      canvasHostRef,
      computeTargetVoxel,
      ensureToolUsable,
      eraseTargetVoxel,
      isInteractingWithLandRef,
      locationRef,
      nearbyGroupRef,
      notifyBlockedByPlacedItem,
      onInspectSculpture,
      onTapArLand,
      selectSurfaceAtScreenPoint,
      setArTargetedSculpture,
      showTemporaryHint,
      stopBrushPainting
    ]
  );

  return {
    occlusionRef,
    draftMeshMapRef,
    draftUnitGeoRef,
    draftMatCacheRef,
    originStatus,
    setOriginStatus,
    originStatusRef,
    mode,
    setMode,
    modeRef,
    tool,
    setTool,
    toolRef,
    blockSize,
    setBlockSize,
    blockSizeRef,
    color,
    setColor,
    colorRef,
    material,
    setMaterial,
    materialRef,
    reachMeters,
    setReachMeters,
    reachRef,
    voxels,
    setVoxels,
    voxelsRef,
    paletteOpen,
    setPaletteOpen,
    occlusionEnabled,
    setOcclusionEnabled,
    occlusionEnabledRef,
    painting,
    toolHolding,
    paintingRef,
    strokeDeviceOriginRef,
    lastPaintPosRef,
    lastStackAtRef,
    surfaceAnchor,
    setSurfaceAnchor,
    surfaceAnchorRef,
    awaitingPlaneSwitch,
    artTransform,
    setArtTransform,
    artTransformRef,
    transformPivot,
    transformCollision,
    activeGizmoHandle,
    activeKeyTool,
    swipeDragPx,
    isDraggingKey,
    hasClearedBackup,
    toolAvailability,
    rebuildDraftMesh,
    getActivePlacedItemColliders,
    notifyBlockedByPlacedItem,
    computeTargetVoxel,
    applyVoxelBatch,
    eraseTargetVoxel,
    applyVoxelAction,
    startContinuousHoldTool,
    stopBrushPainting,
    resetArtTransformState,
    notifyToolUnavailable,
    ensureToolUsable,
    enterTransformMode,
    commitTransformAndExit,
    toggleTransformLock,
    clearCanvas,
    handleUndo,
    handleRedo,
    canUndo: undoDepth > 0 || (voxels.length === 0 && hasClearedBackup),
    canRedo: redoDepth > 0,
    undoDepth,
    redoDepth,
    sidePeekRef,
    sidePeekActive,
    sidePeekDeg,
    drawActivity,
    markDrawActivity,
    checkStaleDrawErase,
    assertOriginUnblockedForPaint,
    getDockHoldHandlers,
    selectKeyTool,
    stepKeyTool,
    triggerActiveKeyTool,
    handleKeyPointerDown,
    handleKeyPointerMove,
    handleKeyPointerUp,
    handleKeyPointerCancel,
    selectSurfaceAtScreenPoint,
    unlockSurfaceAnchor,
    spraycanStartPx,
    setSpraycanStartPx,
    spraycanEndPx,
    setSpraycanEndPx,
    spraycanStartPxRef,
    spraycanEndPxRef,
    spraycanStrokeDistRef,
    spraycanProgress,
    setSpraycanProgress,
    seedVoxelAtAnchor,
    drawAtCenter,
    handleCanvasPointerDown,
    handleCanvasPointerMove,
    handleCanvasPointerCancel,
    handleCanvasPointerUp
  };
}
