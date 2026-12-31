import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  MAX_MANUAL_FLOOR_OFFSET_METERS,
  MIN_MANUAL_FLOOR_OFFSET_METERS,
  STANDARD_FLOOR_HEIGHT_METERS
} from '../../../shared/altitudeDatum.mjs';
import { api, resolveApiUrl } from '../utils/api.js';
import {
  AR_MAX_VISIBLE_DISTANCE_METERS,
  computeArLandPrismLocalGeometry,
  computeArSculptureVerticalY,
  computeParcelEdgeDistanceMeters,
  findNearbyCameraLands,
  isWithinArCameraVisibilityRange,
  resolveArLandVerticalFrame
} from '../utils/arLandHelpers.js';
import {
  applyProximitySharpnessToObject3D,
  blendHexWithAtmosphericHaze,
  computeProximitySharpness,
  DEFAULT_ATMOSPHERIC_HAZE_HEX
} from '../utils/arLandGuidance.js';
import {
  computeRotatedBoxDimensions,
  extractSculptureRotation,
  extractSculptureScale,
  parcelLocalMetersToWorldMeters,
  parcelLocalYawToWorldYawRad,
  tiltToRadians
} from '../../../shared/sculpturePlacement.mjs';
import {
  createPriorityModelLoadQueue,
  evictFarCustomModelBuffers,
  evictIdleSharedModelAssets,
  loadCustomModelObject
} from '../utils/customModelLoader.js';
import {
  resolveMobileArCustomModelBudget,
  resolveSelectedLandLoadStatus,
  selectActiveCustomModelIds,
  SELECTED_LAND_LOAD_MAX_MS
} from '../utils/mobileGpuBudget.js';

export const AR_MAX_CONCURRENT_MODEL_LOADS = 3;
import { createDepthFadedThreePrismWireframe } from '../utils/prismDepthFade.js';
import {
  groupNearestLandsWithSculptures,
  isLandOwnedByUser,
  resolveLandColorTheme
} from '../utils/landMapHelpers.js';
import { resolveParcelVolume } from '../utils/landPreviewHelpers.js';
import {
  buildVoxelGroup,
  disposeObject3D,
  latLngOffsetMeters
} from '../components/VoxelEngine3D.js';
import {
  ORB_DEFAULT_MAX_REPROJ_ERR_PX,
  computeTrueNorthOrbYawErrorRad,
  matchStructuralGeometry,
  meetsClientInitialCalibrationGate,
  unwrapOrbPackCacheEntry
} from '../utils/orbMatcher.js';
import { resolveStableArWorldAnchor } from '../utils/arWalkingApproach.js';
import { VEHICLE_AR_LOOKAHEAD_METERS } from '../utils/vehicleArMode.js';
import {
  createOrbApproachScaleTracker,
  stepOrbApproachScaleLock
} from '../utils/orbApproachScaleLock.js';
import {
  collectCalibrationDeviceProfile,
  createCalibrationDriftTracker,
  encodeGeohashClient,
  evaluateDriftRelockPrompt,
  getOrCreateGuestCalibrationSessionId
} from '../utils/calibrationDeviceProfile.js';

const AR_FLOOR_OFFSETS_STORAGE_KEY = 'sprayland_ar_floor_offsets_v1';
const SUB_FLOOR_XRAY_TINT_HEX = 0x66a3e0;
const SUB_FLOOR_OPACITY_SCALE = 0.68;
const SUB_FLOOR_MIN_HAZE = 0.28;
const SUB_FLOOR_MAX_SAT = 0.78;
const SUB_FLOOR_PRISM_WIRE_SCALE = 0.68;
const SUB_FLOOR_PRISM_WALL_SCALE = 0.65;

function clampManualFloorOffsetM(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(
    MIN_MANUAL_FLOOR_OFFSET_METERS,
    Math.min(MAX_MANUAL_FLOOR_OFFSET_METERS, n)
  );
  return Math.abs(clamped) < 0.05 ? 0 : Number(clamped.toFixed(2));
}

function readStoredFloorOffsets() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage?.getItem(AR_FLOOR_OFFSETS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      const pid = String(k || '').trim();
      const offset = clampManualFloorOffsetM(v);
      if (pid && offset !== 0) out[pid] = offset;
    }
    return out;
  } catch {
    return {};
  }
}

function persistFloorOffsets(mapObj) {
  if (typeof window === 'undefined') return;
  try {
    const clean = {};
    for (const [k, v] of Object.entries(mapObj || {})) {
      const pid = String(k || '').trim();
      const offset = clampManualFloorOffsetM(v);
      if (pid && offset !== 0) clean[pid] = offset;
    }
    if (Object.keys(clean).length === 0) {
      window.sessionStorage?.removeItem(AR_FLOOR_OFFSETS_STORAGE_KEY);
    } else {
      window.sessionStorage?.setItem(AR_FLOOR_OFFSETS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // sessionStorage unavailable (private mode / quota)
  }
}

/**
 * Manages nearby AR sculptures & 3D holographic land volumes rendering (in BOTH draw and
 * preview camera modes), tap-to-inspect AR land interaction state, live ORB relocalization
 * with smooth heading yaw correction, and the mobile Public Area Map drawer.
 */
export function useARPreview({
  user = null,
  ownedParcelIds = [],
  mode,
  location,
  locationRef,
  cameraReady,
  videoRef,
  orbTrackerRef,
  orbKeyframesRef,
  orbPackCacheRef,
  latestOrbProofRef,
  setOrbStatus,
  nearbyGroupRef,
  modeRef,
  commitTransformAndExit,
  stopBrushPainting,
  showTemporaryHint,
  focusedLandId = '',
  isArViewOnly = false,
  editingSculptureId = '',
  fadeOtherItems = false,
  isolatePublishArt = false,
  atmosphericTintRef = null,
  orientationFusionRef = null,
  walkingApproachRef = null,
  webxrActiveRef = null,
  vehicleArMode = false,
  lastLocationTsRef = null,
  shareCalibrationDiagnostics = true,
  calibrationStartedAt = 0,
  calibrationReady = false,
  calibrationState = 'idle',
  webxrSupported = false,
  webxrPromptDismissed = false
}) {
  const effectiveMaxVisibleMeters = vehicleArMode
    ? VEHICLE_AR_LOOKAHEAD_METERS
    : AR_MAX_VISIBLE_DISTANCE_METERS;
  const effectiveMaxVisibleMetersRef = useRef(effectiveMaxVisibleMeters);
  effectiveMaxVisibleMetersRef.current = effectiveMaxVisibleMeters;
  const hydratedSculptureMapRef = useRef(new Map());
  const orbScaleTrackerRef = useRef(createOrbApproachScaleTracker());
  const orbScaleLockRef = useRef({
    locked: false,
    parcelId: '',
    scaleRatio: 1,
    visualForwardPullMeters: 0
  });
  const arSculptureEntriesRef = useRef(new Map());
  const arModelLoadQueueRef = useRef(null);
  if (!arModelLoadQueueRef.current) {
    arModelLoadQueueRef.current = createPriorityModelLoadQueue({
      concurrency: AR_MAX_CONCURRENT_MODEL_LOADS
    });
  }
  const arPrismNodesRef = useRef([]);
  const worldAnchorRef = useRef(null);
  const arSelectedLandIdRef = useRef('');
  const arTargetedIdRef = useRef('');
  const orbHeadingCorrectionRadRef = useRef(0);
  const autoCalAttemptedRef = useRef(new Set());
  const autoCalBuffersRef = useRef(new Map());
  const recursiveContribSentRef = useRef(new Set());
  const driftTrackerRef = useRef(createCalibrationDriftTracker());
  const driftLastSentAtRef = useRef(new Map());
  const preMintStructExtractAtRef = useRef(0);
  const driftRelockDismissedAtRef = useRef(0);
  const [driftRelockAlert, setDriftRelockAlert] = useState({
    shouldPrompt: false,
    reason: '',
    label: ''
  });
  const [sharedFloorOffsetsByParcel, setSharedFloorOffsetsByParcel] = useState({});
  const shareCalibrationDiagnosticsRef = useRef(Boolean(shareCalibrationDiagnostics));
  shareCalibrationDiagnosticsRef.current = Boolean(shareCalibrationDiagnostics);
  const calibrationStartedAtRef = useRef(Number(calibrationStartedAt || 0));
  calibrationStartedAtRef.current = Number(calibrationStartedAt || 0);
  const calibrationReadyRef = useRef(Boolean(calibrationReady));
  calibrationReadyRef.current = Boolean(calibrationReady);
  const webxrSupportedRef = useRef(Boolean(webxrSupported));
  webxrSupportedRef.current = Boolean(webxrSupported);
  const webxrDeclinedRef = useRef(Boolean(webxrPromptDismissed));
  webxrDeclinedRef.current = Boolean(webxrPromptDismissed);

  useEffect(() => {
    const nowMs = Date.now();
    driftTrackerRef.current?.recordStateTransition?.(calibrationState, nowMs);
    if (!calibrationReady) {
      setDriftRelockAlert((prev) =>
        prev.shouldPrompt ? { shouldPrompt: false, reason: '', label: '' } : prev
      );
      return;
    }
    const snap = driftTrackerRef.current?.getLiveSnapshot?.(nowMs);
    const evalPrompt = evaluateDriftRelockPrompt(snap, {
      calibrationReady: Boolean(calibrationReady),
      webxrActive: Boolean(webxrActiveRef?.current),
      dismissedAtMs: driftRelockDismissedAtRef.current,
      nowMs
    });
    setDriftRelockAlert((prev) =>
      prev.shouldPrompt === evalPrompt.shouldPrompt &&
      prev.reason === evalPrompt.reason &&
      prev.label === evalPrompt.label
        ? prev
        : evalPrompt
    );
  }, [calibrationState, calibrationReady, webxrActiveRef]);

  const dismissDriftRelockAlert = useCallback(() => {
    driftRelockDismissedAtRef.current = Date.now();
    setDriftRelockAlert({ shouldPrompt: false, reason: '', label: '' });
  }, []);
  const [arModelLoadedTick, setArModelLoadedTick] = useState(0);
  const [visibleOtherItemsCount, setVisibleOtherItemsCount] = useState(0);
  const [manualFloorOffsetsByParcel, setManualFloorOffsetsByParcel] = useState(() =>
    readStoredFloorOffsets()
  );
  const manualFloorOffsetsRef = useRef(manualFloorOffsetsByParcel);
  manualFloorOffsetsRef.current = manualFloorOffsetsByParcel;

  const setLandFloorOffsetMeters = useCallback((parcelId, nextMeters) => {
    const pid = String(parcelId || '').trim();
    if (!pid) return;
    const clamped = clampManualFloorOffsetM(nextMeters);
    setManualFloorOffsetsByParcel((prev) => {
      const curr = prev[pid] ?? 0;
      if (curr === clamped) return prev;
      const next = { ...prev };
      if (clamped === 0) delete next[pid];
      else next[pid] = clamped;
      persistFloorOffsets(next);
      return next;
    });
  }, []);

  const stepLandFloorOffset = useCallback(
    (parcelId, deltaFloors, floorHeightMeters = STANDARD_FLOOR_HEIGHT_METERS) => {
      const pid = String(parcelId || '').trim();
      const step = Number(deltaFloors) * (Number(floorHeightMeters) || STANDARD_FLOOR_HEIGHT_METERS);
      if (!pid || !Number.isFinite(step) || step === 0) return;
      setManualFloorOffsetsByParcel((prev) => {
        const curr = Number(prev[pid] || 0);
        const clamped = clampManualFloorOffsetM(curr + step);
        if (clamped === curr) return prev;
        const next = { ...prev };
        if (clamped === 0) delete next[pid];
        else next[pid] = clamped;
        persistFloorOffsets(next);
        return next;
      });
    },
    []
  );

  const nudgeLandFloorOffset = useCallback((parcelId, deltaMeters) => {
    const pid = String(parcelId || '').trim();
    const delta = Number(deltaMeters);
    if (!pid || !Number.isFinite(delta) || delta === 0) return;
    setManualFloorOffsetsByParcel((prev) => {
      const curr = Number(prev[pid] || 0);
      const clamped = clampManualFloorOffsetM(curr + delta);
      if (clamped === curr) return prev;
      const next = { ...prev };
      if (clamped === 0) delete next[pid];
      else next[pid] = clamped;
      persistFloorOffsets(next);
      return next;
    });
  }, []);

  const resetLandFloorOffset = useCallback((parcelId, activeAutoDeltaY = 0) => {
    const pid = String(parcelId || '').trim();
    if (!pid) return;
    setManualFloorOffsetsByParcel((prev) => {
      const curr = Number(prev[pid] || 0);
      const autoDy = Number.isFinite(Number(activeAutoDeltaY)) ? Number(activeAutoDeltaY) : 0;
      const next = { ...prev };
      if (Math.abs(curr) >= 0.05) {
        delete next[pid];
      } else if (Math.abs(autoDy) >= 0.05) {
        // One-tap "Same floor" override when GPS auto-offset is active
        next[pid] = clampManualFloorOffsetM(-autoDy);
      } else {
        return prev;
      }
      persistFloorOffsets(next);
      return next;
    });
  }, []);

  const [nearbySculptures, setNearbySculptures] = useState([]);
  const [nearbyParcels, setNearbyParcels] = useState([]);
  const [arTargetedSculpture, setArTargetedSculpture] = useState(null);
  const [arSelectedLandId, setArSelectedLandIdState] = useState('');
  const [selectedLandSnapshot, setSelectedLandSnapshot] = useState(null);
  const [arLandGuidance, setArLandGuidance] = useState(null);
  const [selectedLandLoadState, setSelectedLandLoadState] = useState({
    parcelId: '',
    status: 'idle',
    loadedCount: 0,
    totalCount: 0
  });
  const selectedLandApiDoneRef = useRef({ parcelId: '', done: true });
  const [selectedLandApiDoneTick, setSelectedLandApiDoneTick] = useState(0);

  const [mapOpen, setMapOpen] = useState(false);
  const [mapInitialDimensionMode, setMapInitialDimensionMode] = useState('3d');
  const [mapInitialListTab, setMapInitialListTab] = useState('lands');
  const [mapFallbackReason, setMapFallbackReason] = useState('');
  const [areaFilterMode, setAreaFilterMode] = useState('nearby');
  const [mapSculptures, setMapSculptures] = useState([]);
  const [mapParcels, setMapParcels] = useState([]);
  const [mapLoading, setMapLoading] = useState(false);
  const [mapSelectedSculpture, setMapSelectedSculpture] = useState(null);
  const [mapSelectedParcelId, setMapSelectedParcelId] = useState('');
  const [mapFocusParcelTick, setMapFocusParcelTick] = useState(0);

  const setArSelectedLandId = useCallback((nextId) => {
    const clean = String(nextId || '').trim();
    arSelectedLandIdRef.current = clean;
    setArSelectedLandIdState(clean);
    if (!clean) {
      setSelectedLandSnapshot(null);
      setArLandGuidance(null);
      setSelectedLandLoadState({ parcelId: '', status: 'idle', loadedCount: 0, totalCount: 0 });
    }
  }, []);

  const selectArLand = useCallback((parcel, sculptures = []) => {
    const clean = String(parcel?.parcelId || '').trim();
    arSelectedLandIdRef.current = clean;
    setArSelectedLandIdState(clean);
    if (!clean) {
      setSelectedLandSnapshot(null);
      setArLandGuidance(null);
      setSelectedLandLoadState({ parcelId: '', status: 'idle', loadedCount: 0, totalCount: 0 });
      return;
    }
    setSelectedLandSnapshot({
      parcel,
      sculptures: Array.isArray(sculptures) ? sculptures : []
    });
  }, []);

  const hydrateNearbyList = useCallback(async (lightList, curLoc) => {
    const mergedInitial = (lightList || []).map((sc) => {
      const cached = hydratedSculptureMapRef.current.get(sc.id);
      if (cached && Number(cached.currentRev || 1) === Number(sc.currentRev || 1)) {
        return { ...sc, ...cached };
      }
      return sc;
    });
    setNearbySculptures(mergedInitial);

    if (!curLoc) return;
    const toFetch = mergedInitial
      .filter((sc) => {
        const d =
          sc.distanceMeters ?? haversineMeters(curLoc.lat, curLoc.lng, sc.lat, sc.lng);
        const cached = hydratedSculptureMapRef.current.get(sc.id);
        const alreadyHydrated =
          cached &&
          Number(cached.currentRev || 1) === Number(sc.currentRev || 1) &&
          (cached.modelType === 'custom-3d' || (cached.voxels && cached.voxels.length > 0));
        return isWithinArCameraVisibilityRange(d, effectiveMaxVisibleMetersRef.current) && !alreadyHydrated;
      })
      .slice(0, 16);

    if (toFetch.length === 0) return;

    const fetched = await Promise.all(
      toFetch.map((sc) =>
        api
          .getSculpture(sc.id)
          .then((r) => r?.sculpture || null)
          .catch(() => null)
      )
    );
    let updated = false;
    for (const full of fetched) {
      if (full?.id) {
        hydratedSculptureMapRef.current.set(full.id, full);
        updated = true;
      }
    }
    if (updated) {
      setNearbySculptures((prev) =>
        prev.map((sc) => {
          const cached = hydratedSculptureMapRef.current.get(sc.id);
          return cached ? { ...sc, ...cached } : sc;
        })
      );
    }
  }, []);

  // Merge nearbyParcels with mapParcels (+ selected snapshot) so live camera AR always sees fresh parcel metadata & volumes
  const mergedCameraParcels = useMemo(() => {
    const byId = new Map();
    for (const p of mapParcels || []) {
      if (p?.parcelId) byId.set(p.parcelId, p);
    }
    for (const p of nearbyParcels || []) {
      if (p?.parcelId) byId.set(p.parcelId, { ...(byId.get(p.parcelId) || {}), ...p });
    }
    if (selectedLandSnapshot?.parcel?.parcelId) {
      const pid = selectedLandSnapshot.parcel.parcelId;
      byId.set(pid, { ...(byId.get(pid) || {}), ...selectedLandSnapshot.parcel });
    }
    return Array.from(byId.values());
  }, [mapParcels, nearbyParcels, selectedLandSnapshot]);

  const cameraLands = useMemo(
    () =>
      findNearbyCameraLands(
        vehicleArMode
          ? {
              parcels: mergedCameraParcels,
              sculptures: nearbySculptures,
              location,
              user,
              ownedParcelIds,
              maxDistanceMeters: VEHICLE_AR_LOOKAHEAD_METERS,
              nearThresholdMeters: 120
            }
          : {
              parcels: mergedCameraParcels,
              sculptures: nearbySculptures,
              location,
              user,
              ownedParcelIds,
              maxDistanceMeters: AR_MAX_VISIBLE_DISTANCE_METERS,
              nearThresholdMeters: 45
            }
      ),
    [location, mergedCameraParcels, nearbySculptures, ownedParcelIds, user, vehicleArMode]
  );

  // Strict < 300 ft (91.44 m) visibility cutoff: never render lands >= 300 ft away in AR camera view
  const renderedCameraLands = cameraLands.visibleLands;
  const renderedCameraLandsRef = useRef(renderedCameraLands);
  renderedCameraLandsRef.current = renderedCameraLands;
  const hasVisibleNearbyLand = renderedCameraLands.length > 0;

  const activeArLand = useMemo(() => {
    if (!arSelectedLandId) return null;
    const matched = renderedCameraLands.find((l) => l.parcelId === arSelectedLandId);
    if (matched) return { ...matched, outOfArRange: false };
    const rawFallback =
      mergedCameraParcels.find((p) => p?.parcelId === arSelectedLandId) ||
      (selectedLandSnapshot?.parcel?.parcelId === arSelectedLandId
        ? selectedLandSnapshot.parcel
        : null);
    if (!rawFallback) return null;
    const fallbackSculptures =
      selectedLandSnapshot?.parcel?.parcelId === arSelectedLandId &&
      Array.isArray(selectedLandSnapshot.sculptures) &&
      selectedLandSnapshot.sculptures.length > 0
        ? selectedLandSnapshot.sculptures
        : (nearbySculptures || []).filter((sc) => sc?.parcelId === arSelectedLandId);
    const grouped = groupNearestLandsWithSculptures({
      parcels: [rawFallback],
      sculptures: fallbackSculptures,
      location: location || null,
      filterMode: 'all'
    }).allLands[0];
    if (!grouped) return null;
    const resolvedVol = resolveParcelVolume(grouped) || grouped.volume || null;
    const exactEdgeDist =
      location && resolvedVol
        ? computeParcelEdgeDistanceMeters(location.lat, location.lng, resolvedVol)
        : Number.isFinite(Number(grouped.distanceMeters))
        ? Number(grouped.distanceMeters)
        : Number.POSITIVE_INFINITY;
    const outOfArRange =
      Boolean(location) && !isWithinArCameraVisibilityRange(exactEdgeDist, effectiveMaxVisibleMeters);
    return {
      ...grouped,
      volume: resolvedVol,
      edgeDistanceMeters: Number.isFinite(exactEdgeDist) ? Math.round(exactEdgeDist) : grouped.distanceMeters,
      edgeDistanceMetersExact: Number.isFinite(exactEdgeDist) ? exactEdgeDist : null,
      outOfArRange,
      isOwned: isLandOwnedByUser(grouped, { user, ownedParcelIds })
    };
  }, [
    arSelectedLandId,
    location,
    mergedCameraParcels,
    nearbySculptures,
    ownedParcelIds,
    renderedCameraLands,
    selectedLandSnapshot,
    effectiveMaxVisibleMeters,
    user
  ]);

  // Eagerly fetch full land metadata + every sculpture's full voxel/3D payload whenever
  // the user selects a nearby land so when they turn their camera to see it, it renders
  // immediately and crisply (never blank or missing artworks beyond 65m).
  useEffect(() => {
    if (!arSelectedLandId) {
      selectedLandApiDoneRef.current = { parcelId: '', done: true };
      return undefined;
    }
    let cancelled = false;
    selectedLandApiDoneRef.current = { parcelId: arSelectedLandId, done: false };
    setSelectedLandLoadState({
      parcelId: arSelectedLandId,
      status: 'loading',
      loadedCount: 0,
      totalCount: 0
    });

    (async () => {
      try {
        const detail = await api.getLandDetail(arSelectedLandId).catch(() => null);
        if (cancelled) return;
        const freshParcel = detail?.parcel || null;
        if (freshParcel?.parcelId) {
          setNearbyParcels((prev) => {
            const list = Array.isArray(prev) ? prev : [];
            const idx = list.findIndex((p) => p?.parcelId === freshParcel.parcelId);
            if (idx >= 0) {
              const next = [...list];
              next[idx] = { ...next[idx], ...freshParcel };
              return next;
            }
            return [...list, freshParcel];
          });
        }

        const parcelSculptures = Array.isArray(detail?.sculptures) ? detail.sculptures : [];
        const total = parcelSculptures.length;
        let readyCount = 0;

        const hydratedResults = await Promise.all(
          parcelSculptures.map(async (sc) => {
            if (!sc?.id) return null;
            const cached = hydratedSculptureMapRef.current.get(sc.id);
            const isAlreadyFull =
              cached &&
              Number(cached.currentRev || 1) === Number(sc.currentRev || 1) &&
              (cached.modelType === 'custom-3d' || (Array.isArray(cached.voxels) && cached.voxels.length > 0));
            if (isAlreadyFull) {
              readyCount += 1;
              return { ...sc, ...cached };
            }
            const hasFullInline =
              sc.modelType === 'custom-3d' ||
              (Array.isArray(sc.voxels) && sc.voxels.length > 0);
            if (hasFullInline) {
              hydratedSculptureMapRef.current.set(sc.id, sc);
              readyCount += 1;
              return sc;
            }
            const fetched = await api
              .getSculpture(sc.id)
              .then((r) => r?.sculpture || null)
              .catch(() => null);
            const resolved = fetched ? { ...sc, ...fetched } : sc;
            if (resolved?.id) {
              hydratedSculptureMapRef.current.set(resolved.id, resolved);
            }
            readyCount += 1;
            return resolved;
          })
        );

        if (cancelled) return;
        const validFull = hydratedResults.filter((item) => item?.id);
        if (validFull.length > 0) {
          setNearbySculptures((prev) => {
            const byId = new Map();
            for (const item of prev || []) {
              if (item?.id) byId.set(item.id, item);
            }
            for (const full of validFull) {
              byId.set(full.id, { ...(byId.get(full.id) || {}), ...full });
            }
            return Array.from(byId.values());
          });
        }

        selectedLandApiDoneRef.current = { parcelId: arSelectedLandId, done: true };
        const nextStatus = resolveSelectedLandLoadStatus({
          arSelectedLandId,
          apiDone: true,
          sculptures: validFull,
          loadedEntriesMap: arSculptureEntriesRef.current
        });
        setSelectedLandLoadState((prev) => {
          if (prev.parcelId !== arSelectedLandId) return prev;
          return {
            parcelId: arSelectedLandId,
            status: nextStatus === 'loading' && prev.status === 'loading' ? 'loading' : 'ready',
            loadedCount: readyCount,
            totalCount: total
          };
        });
        setSelectedLandApiDoneTick((n) => n + 1);
      } catch {
        if (!cancelled) {
          selectedLandApiDoneRef.current = { parcelId: arSelectedLandId, done: true };
          setSelectedLandLoadState((prev) =>
            prev.parcelId === arSelectedLandId ? { ...prev, status: 'ready' } : prev
          );
          setSelectedLandApiDoneTick((n) => n + 1);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [arSelectedLandId]);

  // Safety cap so a slow 5G GLB download or stalled request can NEVER trap the centered
  // "Loading land art..." overlay on screen indefinitely; slow models keep streaming in the background.
  useEffect(() => {
    if (selectedLandLoadState?.status !== 'loading' || !selectedLandLoadState?.parcelId) {
      return undefined;
    }
    const targetParcelId = selectedLandLoadState.parcelId;
    const timer = setTimeout(() => {
      setSelectedLandLoadState((prev) =>
        prev.parcelId === targetParcelId && prev.status === 'loading'
          ? { ...prev, status: 'ready' }
          : prev
      );
    }, SELECTED_LAND_LOAD_MAX_MS);
    return () => clearTimeout(timer);
  }, [selectedLandLoadState?.parcelId, selectedLandLoadState?.status]);

  // Clean up cached AR sculpture meshes & land prisms strictly on hook unmount
  useEffect(() => {
    const entries = arSculptureEntriesRef.current;
    const prisms = arPrismNodesRef;
    const loadQueue = arModelLoadQueueRef.current;
    return () => {
      loadQueue?.dispose?.();
      for (const entry of entries.values()) {
        entry.cancelled = true;
        try {
          entry.abortController?.abort();
        } catch {
          // ignore abort error
        }
        entry.abortController = null;
        if (entry.sub) {
          entry.sub.parent?.remove?.(entry.sub);
          disposeObject3D(entry.sub);
        }
      }
      entries.clear();
      for (const node of prisms.current) {
        node.parent?.remove?.(node);
        disposeObject3D(node);
      }
      prisms.current = [];
    };
  }, []);

  // Build nearby sculptures + glowing interactive 3D land volume prisms in BOTH draw and preview modes.
  // Sculptures are cached & repositioned in place across GPS ticks so custom 3D GLB downloads are
  // NEVER cancelled or re-fetched every time watchPosition fires!
  useEffect(() => {
    const group = nearbyGroupRef.current;
    if (!group) return undefined;
    const entries = arSculptureEntriesRef.current;

    const clearAllPrisms = () => {
      for (const node of arPrismNodesRef.current) {
        if (node.parent) node.parent.remove(node);
        disposeObject3D(node);
      }
      arPrismNodesRef.current = [];
    };

    const clearAllEntries = () => {
      arModelLoadQueueRef.current?.clear?.();
      for (const entry of entries.values()) {
        entry.cancelled = true;
        try {
          entry.abortController?.abort();
        } catch {
          // ignore abort error
        }
        entry.abortController = null;
        if (entry.sub?.parent) entry.sub.parent.remove(entry.sub);
        if (entry.sub) disposeObject3D(entry.sub);
      }
      entries.clear();
    };

    if (!location) {
      clearAllPrisms();
      clearAllEntries();
      group.visible = false;
      setVisibleOtherItemsCount((prev) => (prev === 0 ? prev : 0));
      while (group.children.length > 0) {
        const stray = group.children[0];
        group.remove(stray);
        disposeObject3D(stray);
      }
      return undefined;
    }

    // When entering or inside Publish, strictly hide all other art, models, and land items
    // so the user ONLY sees the art they just made or the 3D model they just placed.
    // On constrained mobile GPUs / iOS Safari, proactively release heavy nearby custom-3D
    // GLB GPU meshes during Publish to stay well below WebKit's Jetsam memory ceiling
    // (JS state for publish-time overlap checks stays intact, and cached ArrayBuffers reload fast).
    const mobileModelBudget = resolveMobileArCustomModelBudget({ vehicleArMode });
    if (mode === 'publish' || isolatePublishArt) {
      group.visible = false;
      if (mobileModelBudget.disposeCustomModelsOnPublish) {
        for (const [cachedId, cachedEntry] of entries.entries()) {
          if (!cachedEntry?.isCustom3d) continue;
          cachedEntry.cancelled = true;
          arModelLoadQueueRef.current?.cancel?.(cachedId);
          try {
            cachedEntry.abortController?.abort();
          } catch {
            // ignore abort error
          }
          cachedEntry.abortController = null;
          if (cachedEntry.sub?.parent) cachedEntry.sub.parent.remove(cachedEntry.sub);
          if (cachedEntry.sub) disposeObject3D(cachedEntry.sub);
          entries.delete(cachedId);
        }
        evictIdleSharedModelAssets();
      }
      setVisibleOtherItemsCount((prev) => (prev === 0 ? prev : 0));
      if (arTargetedIdRef.current) {
        arTargetedIdRef.current = '';
        setArTargetedSculpture(null);
      }
      return undefined;
    }

    if (mode !== 'draw' && mode !== 'transform' && mode !== 'preview') {
      clearAllPrisms();
      clearAllEntries();
      group.visible = false;
      setVisibleOtherItemsCount((prev) => (prev === 0 ? prev : 0));
      while (group.children.length > 0) {
        const stray = group.children[0];
        group.remove(stray);
        disposeObject3D(stray);
      }
      return undefined;
    }

    group.visible = true;

    // Anchor all AR sculptures & land prisms to a stabilized GPS world origin so
    // stationary GPS multipath jitter NEVER causes items inside a land to slip around!
    const stableAnchor = resolveStableArWorldAnchor(worldAnchorRef.current, location, {
      webxrActive: Boolean(webxrActiveRef?.current),
      isWalking: Boolean(walkingApproachRef?.current?.isWalking),
      interferenceActive: Boolean(location?.gpsInterference)
    });
    worldAnchorRef.current = stableAnchor || location;
    const anchorLoc = worldAnchorRef.current || location;

    // Always refresh lightweight land prism wireframes cheaply for the stable world anchor
    clearAllPrisms();

    const viewerElev =
      anchorLoc.altitude !== null &&
      anchorLoc.altitude !== undefined &&
      Number.isFinite(anchorLoc.altitude)
        ? anchorLoc.altitude
        : null;

    const cleanFocusedLandId = String(focusedLandId || '').trim();
    const landsToRender = cleanFocusedLandId
      ? renderedCameraLands.filter((land) => land?.parcelId === cleanFocusedLandId)
      : renderedCameraLands;
    const landByParcelId = new Map();
    for (const land of landsToRender) {
      if (land?.parcelId) landByParcelId.set(land.parcelId, land);
    }

    const focusedSnapshotIds = new Set(
      cleanFocusedLandId && selectedLandSnapshot?.parcel?.parcelId === cleanFocusedLandId
        ? (selectedLandSnapshot.sculptures || []).map((s) => s?.id).filter(Boolean)
        : []
    );
    const sculpturesPool = (() => {
      if (!cleanFocusedLandId) return nearbySculptures;
      const byId = new Map();
      if (selectedLandSnapshot?.parcel?.parcelId === cleanFocusedLandId) {
        for (const sc of selectedLandSnapshot.sculptures || []) {
          if (sc?.id) byId.set(sc.id, sc);
        }
      }
      for (const sc of nearbySculptures || []) {
        if (!sc?.id) continue;
        if (sc.parcelId === cleanFocusedLandId || focusedSnapshotIds.has(sc.id)) {
          byId.set(sc.id, { ...(byId.get(sc.id) || {}), ...sc });
        }
      }
      return Array.from(byId.values());
    })();

    const sculpturesByParcel = new Map();
    for (const sc of sculpturesPool) {
      if (!sc?.parcelId) continue;
      let bucket = sculpturesByParcel.get(sc.parcelId);
      if (!bucket) {
        bucket = [];
        sculpturesByParcel.set(sc.parcelId, bucket);
      }
      bucket.push(sc);
    }

    const landFrameByParcelId = new Map();
    for (const land of landsToRender) {
      if (!land?.parcelId) continue;
      landFrameByParcelId.set(
        land.parcelId,
        resolveArLandVerticalFrame({
          viewerLocation: anchorLoc,
          parentLand: land,
          landSculptures: sculpturesByParcel.get(land.parcelId) || land.sculptures || [],
          groundY: -1.15,
          manualFloorOffsetMeters: manualFloorOffsetsByParcel[land.parcelId] ?? 0
        })
      );
    }

    const parcelRenderedBoxes = new Map();
    const nextSculptureIds = new Set();
    const deferredCustomLoadTasks = [];
    let selectedCustomPending = 0;
    const cleanEditingId = String(editingSculptureId || '').trim();
    const activeFadeMultiplier =
      (mode === 'draw' || mode === 'transform') &&
      !arSelectedLandId &&
      !cleanFocusedLandId &&
      fadeOtherItems
        ? 0.22
        : 1;
    const hazeTintHex = Number.isFinite(Number(atmosphericTintRef?.current))
      ? Number(atmosphericTintRef.current)
      : DEFAULT_ATMOSPHERIC_HAZE_HEX;

    // Pre-rank in-range custom-3D GLB sculptures so constrained mobile GPUs (e.g. iOS Safari in
    // dense plazas with multiple 80k-tri monuments) mount only the highest-priority models at once
    // (always including every model on the selected land, then inside-land, then nearest by distance).
    const custom3dCandidates = [];
    for (const sc of sculpturesPool) {
      if (!sc?.id) continue;
      const scId = String(sc.id);
      if (cleanEditingId && scId === cleanEditingId) continue;
      if (!(sc.modelType === 'custom-3d' && sc.customModel?.format)) continue;
      const parentLand = sc?.parcelId ? landByParcelId.get(sc.parcelId) || null : null;
      const offset = latLngOffsetMeters(anchorLoc.lat, anchorLoc.lng, sc.lat, sc.lng);
      const ax = Number(sc.anchorOffset?.dx || 0);
      const az = Number(sc.anchorOffset?.dz || 0);
      const parentRotDeg = Number(parentLand?.volume?.rotationDeg || 0);
      const worldOff = parcelLocalMetersToWorldMeters(ax, az, parentRotDeg);
      const dist = Math.hypot(offset.east + worldOff.east, -offset.north + worldOff.south);
      const inRange = !vehicleArMode
        ? isWithinArCameraVisibilityRange(dist)
        : isWithinArCameraVisibilityRange(dist, VEHICLE_AR_LOOKAHEAD_METERS);
      if (!inRange) continue;
      custom3dCandidates.push({
        id: scId,
        isOnSelectedLand: Boolean(arSelectedLandId && sc?.parcelId === arSelectedLandId),
        isOnInsideLand: Boolean(parentLand?.isInside),
        distanceMeters: dist
      });
    }
    const allowedCustomModelIds = selectActiveCustomModelIds(
      custom3dCandidates,
      mobileModelBudget.maxActiveCustomModels
    );

    for (const sc of sculpturesPool) {
      if (!sc?.id) continue;
      const scId = String(sc.id);
      if (cleanEditingId && scId === cleanEditingId) continue;

      const parentLand = sc?.parcelId ? landByParcelId.get(sc.parcelId) || null : null;
      const isOnSelectedLand = Boolean(arSelectedLandId && sc?.parcelId === arSelectedLandId);
      const offset = latLngOffsetMeters(anchorLoc.lat, anchorLoc.lng, sc.lat, sc.lng);
      const ax = Number(sc.anchorOffset?.dx || 0);
      const az = Number(sc.anchorOffset?.dz || 0);
      const parentRotDeg = Number(parentLand?.volume?.rotationDeg || 0);
      const worldOff = parcelLocalMetersToWorldMeters(ax, az, parentRotDeg);
      const worldX = offset.east + worldOff.east;
      const worldZ = -offset.north + worldOff.south;
      const dist = Math.hypot(worldX, worldZ);

      // Strict < 300 ft (91.44 m) walking AR cutoff; expands to 400 m only in Live Vehicle AR HD mode
      if (!vehicleArMode) {
        if (!isWithinArCameraVisibilityRange(dist)) {
          continue;
        }
      } else if (!isWithinArCameraVisibilityRange(dist, VEHICLE_AR_LOOKAHEAD_METERS)) {
        continue;
      }

      const isCustom3dCheck = Boolean(sc.modelType === 'custom-3d' && sc.customModel?.format);
      if (isCustom3dCheck && !allowedCustomModelIds.has(scId)) {
        continue;
      }

      nextSculptureIds.add(scId);
      const sharpness = computeProximitySharpness(dist, {
        hazeTintHex,
        maxVisibleMeters: effectiveMaxVisibleMeters,
        farSoftMeters: effectiveMaxVisibleMeters
      });
      const isCustom3d = Boolean(sc.modelType === 'custom-3d' && sc.customModel?.format);
      const useCoarseLod =
        !vehicleArMode &&
        !isCustom3d &&
        !isOnSelectedLand &&
        Array.isArray(sc.voxels) &&
        sc.voxels.length > 350 &&
        sharpness.simplifyVoxelLod;

      const scRot = extractSculptureRotation(sc);
      const scScale = extractSculptureScale(sc);
      const cm = sc.customModel || {};
      const voxels = Array.isArray(sc.voxels) ? sc.voxels : [];
      const sig = [
        scId,
        sc.currentRev || 1,
        isCustom3d ? 'custom-3d' : 'voxel',
        cm.format || '',
        cm.downloadUrl || cm.proxyUrl || sc.modelGlbUrl || '',
        cm.ipfsCid || '',
        scScale,
        cm.rotationY ?? 0,
        scRot.pitch,
        scRot.roll,
        voxels.length,
        voxels[0]?.color || '',
        useCoarseLod ? 'coarse' : 'full',
        mode === 'draw' ? 'draw' : 'preview'
      ].join('|');

      let entry = entries.get(scId);
      if (entry && entry.sig !== sig) {
        entry.cancelled = true;
        arModelLoadQueueRef.current?.cancel?.(scId);
        try {
          entry.abortController?.abort();
        } catch {
          // ignore abort error
        }
        entry.abortController = null;
        if (entry.sub?.parent) entry.sub.parent.remove(entry.sub);
        if (entry.sub) disposeObject3D(entry.sub);
        entries.delete(scId);
        entry = null;
      }

      if (!entry) {
        const sub = new THREE.Group();
        const pitchRad = tiltToRadians(scRot.pitch);
        const rollRad = tiltToRadians(scRot.roll);

        if (!isCustom3d) {
          const voxelMeshGroup = buildVoxelGroup(voxels, { simplifyLod: useCoarseLod });
          // Horizontally center voxel clouds on their own anchor (matching 3D Map, GeoJSON, and 3D Viewer)
          // so legacy off-origin AR sculptures ALWAYS render dead-center inside their land volume!
          const rawVoxelBounds = new THREE.Box3().setFromObject(voxelMeshGroup);
          if (!rawVoxelBounds.isEmpty()) {
            const rawCenter = new THREE.Vector3();
            const rawSize = new THREE.Vector3();
            rawVoxelBounds.getCenter(rawCenter);
            rawVoxelBounds.getSize(rawSize);
            if (pitchRad !== 0 || rollRad !== 0) {
              const tiltWrap = new THREE.Group();
              tiltWrap.rotation.order = 'YXZ';
              voxelMeshGroup.position.set(-rawCenter.x, -rawCenter.y, -rawCenter.z);
              tiltWrap.add(voxelMeshGroup);
              tiltWrap.rotation.set(pitchRad, 0, rollRad);
              const rotDims = computeRotatedBoxDimensions({
                width: rawSize.x,
                height: rawSize.y,
                depth: rawSize.z,
                yaw: 0,
                pitch: scRot.pitch,
                roll: scRot.roll,
                scale: 1
              });
              tiltWrap.position.y = rawVoxelBounds.min.y + rotDims.effH / 2;
              sub.add(tiltWrap);
            } else {
              voxelMeshGroup.position.set(-rawCenter.x, 0, -rawCenter.z);
              sub.add(voxelMeshGroup);
            }
          } else {
            sub.add(voxelMeshGroup);
          }
        }

        const bounds = new THREE.Box3().setFromObject(sub);
        const boxCenter = new THREE.Vector3();
        const boxSize = new THREE.Vector3();
        if (!bounds.isEmpty()) {
          bounds.getCenter(boxCenter);
          bounds.getSize(boxSize);
        } else {
          boxCenter.set(0, 0.75, 0);
          boxSize.set(1.4, 1.5, 1.4);
        }
        const hitProxy = new THREE.Mesh(
          new THREE.BoxGeometry(
            Math.max(1.0, boxSize.x + 0.55),
            Math.max(1.0, boxSize.y + 0.55),
            Math.max(1.0, boxSize.z + 0.55)
          ),
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hitProxy.position.copy(boxCenter);
        hitProxy.userData.sculpture = sc;
        hitProxy.userData.isHitProxy = true;
        if (parentLand) hitProxy.userData.parcel = parentLand;
        sub.add(hitProxy);

        const baseY = isCustom3d ? -0.02 : (sc.elevation?.sculptureVerticalMinM ?? 0) - 0.12;
        const catcher = new THREE.Mesh(
          new THREE.CircleGeometry(1.6, 24),
          new THREE.ShadowMaterial({ opacity: 0.36 })
        );
        catcher.rotation.x = -Math.PI / 2;
        catcher.position.y = baseY;
        catcher.receiveShadow = sharpness.enableShadows;
        sub.add(catcher);

        const baseGlowRingMat = new THREE.MeshBasicMaterial({
          color: 0x00f5d4,
          transparent: true,
          opacity: mode === 'draw' ? 0.42 : 0.65,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const baseGlowRing = new THREE.Mesh(
          new THREE.RingGeometry(0.95, 1.32, 48),
          baseGlowRingMat
        );
        baseGlowRing.rotation.x = -Math.PI / 2;
        baseGlowRing.position.y = baseY + 0.018;
        baseGlowRing.userData = { sculpture: sc, parcel: parentLand, clickableBase: true };
        sub.add(baseGlowRing);

        const baseHaloMat = new THREE.MeshBasicMaterial({
          color: 0x00f5d4,
          transparent: true,
          opacity: mode === 'draw' ? 0.12 : 0.18,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const baseGlowHalo = new THREE.Mesh(
          new THREE.CircleGeometry(1.12, 36),
          baseHaloMat
        );
        baseGlowHalo.rotation.x = -Math.PI / 2;
        baseGlowHalo.position.y = baseY + 0.01;
        baseGlowHalo.userData = { sculpture: sc, parcel: parentLand, clickableBase: true };
        sub.add(baseGlowHalo);

        if (!isCustom3d && scScale !== 1) {
          sub.scale.setScalar(scScale);
        }

        sub.userData = {
          sculptureId: scId,
          parcelId: sc.parcelId || '',
          sculpture: sc,
          parcel: parentLand,
          distanceMeters: dist,
          _lastSharpness: -1,
          _lastFadeMul: -1,
          _lastHazeHex: -1,
          baseRingMat: baseGlowRingMat,
          baseHaloMat,
          baseGlowRing
        };

        entry = {
          id: scId,
          sig,
          isCustom3d,
          sub,
          hitProxy,
          loaded: !isCustom3d,
          cancelled: false,
          abortController: null
        };
        entries.set(scId, entry);

        if (isCustom3d) {
          const capturedEntry = entry;
          const capturedDist = dist;
          const capturedPriority = isOnSelectedLand ? 0 : 1;
          const abortCtrl = new AbortController();
          capturedEntry.abortController = abortCtrl;
          deferredCustomLoadTasks.push({
            key: scId,
            priorityTier: capturedPriority,
            distanceMeters: capturedDist,
            run: () => {
              if (capturedEntry.cancelled || abortCtrl.signal.aborted) {
                return Promise.resolve();
              }
              return loadCustomModelObject(sc, resolveApiUrl, { signal: abortCtrl.signal })
                .then((loaded) => {
                  if (capturedEntry.cancelled || abortCtrl.signal.aborted) {
                    if (loaded?.object3d) disposeObject3D(loaded.object3d);
                    return;
                  }
                  if (!loaded) {
                    capturedEntry.loaded = true;
                    setArModelLoadedTick((n) => n + 1);
                    return;
                  }
              const latestParcel = capturedEntry.sub.userData?.parcel || parentLand;
              const latestSc = capturedEntry.sub.userData?.sculpture || sc;
              loaded.object3d.traverse((obj) => {
                if (obj.isMesh || obj.isPoints || obj.isLine) {
                  obj.userData.sculpture = latestSc;
                  if (latestParcel) obj.userData.parcel = latestParcel;
                }
              });
              const loadedCenter = new THREE.Vector3();
              const loadedSize = new THREE.Vector3();
              loaded.bounds.getCenter(loadedCenter);
              loaded.bounds.getSize(loadedSize);
              if (pitchRad !== 0 || rollRad !== 0) {
                const tiltWrap = new THREE.Group();
                tiltWrap.rotation.order = 'YXZ';
                loaded.object3d.position.set(-loadedCenter.x, -loadedCenter.y, -loadedCenter.z);
                tiltWrap.add(loaded.object3d);
                tiltWrap.rotation.set(pitchRad, 0, rollRad);
                const rotDims = computeRotatedBoxDimensions({
                  width: loadedSize.x,
                  height: loadedSize.y,
                  depth: loadedSize.z,
                  yaw: 0,
                  pitch: scRot.pitch,
                  roll: scRot.roll,
                  scale: 1
                });
                tiltWrap.position.y = loaded.bounds.min.y + rotDims.effH / 2;
                capturedEntry.sub.add(tiltWrap);
                capturedEntry.hitProxy.geometry.dispose();
                capturedEntry.hitProxy.geometry = new THREE.BoxGeometry(
                  Math.max(1.0, rotDims.effW + 0.55),
                  Math.max(1.0, rotDims.effH + 0.55),
                  Math.max(1.0, rotDims.effD + 0.55)
                );
                capturedEntry.hitProxy.position.set(0, loaded.bounds.min.y + rotDims.effH / 2, 0);
              } else {
                capturedEntry.sub.add(loaded.object3d);
                capturedEntry.hitProxy.geometry.dispose();
                capturedEntry.hitProxy.geometry = new THREE.BoxGeometry(
                  Math.max(1.0, loadedSize.x + 0.55),
                  Math.max(1.0, loadedSize.y + 0.55),
                  Math.max(1.0, loadedSize.z + 0.55)
                );
                capturedEntry.hitProxy.position.copy(loadedCenter);
              }
              capturedEntry.loaded = true;
              const latestDist = capturedEntry.sub.userData?.distanceMeters ?? dist;
              const latestFade = Number.isFinite(Number(capturedEntry.sub.userData?._lastFadeMul))
                ? Number(capturedEntry.sub.userData._lastFadeMul)
                : activeFadeMultiplier;
              const latestBelow = Boolean(capturedEntry.sub.userData?.isBelowFloor);
              const latestHaze = latestBelow
                ? SUB_FLOOR_XRAY_TINT_HEX
                : Number.isFinite(Number(atmosphericTintRef?.current))
                ? Number(atmosphericTintRef.current)
                : DEFAULT_ATMOSPHERIC_HAZE_HEX;
              const rawLoadedSharp = computeProximitySharpness(latestDist, {
                hazeTintHex: latestHaze
              });
              const loadedSharp = latestBelow
                ? {
                    ...rawLoadedSharp,
                    atmosphericHaze: Math.max(rawLoadedSharp.atmosphericHaze, SUB_FLOOR_MIN_HAZE),
                    saturationScale: Math.min(rawLoadedSharp.saturationScale, SUB_FLOOR_MAX_SAT)
                  }
                : rawLoadedSharp;
              applyProximitySharpnessToObject3D(
                capturedEntry.sub,
                loadedSharp,
                8,
                { fadeMultiplier: latestFade, hazeTintHex: latestHaze }
              );
              setArModelLoadedTick((n) => n + 1);
            })
            .catch(() => {
              if (!capturedEntry.cancelled) {
                capturedEntry.loaded = true;
                setArModelLoadedTick((n) => n + 1);
              }
            });
            }
          });
        }
      }

      const sub = entry.sub;
      if (isCustom3d && !entry.loaded && isOnSelectedLand) {
        selectedCustomPending += 1;
      }

      // Keep metadata, orientation, and GPS-relative world position synced in place (zero mesh teardown!)
      sub.userData.sculpture = sc;
      sub.userData.parcel = parentLand;
      sub.userData.parcelId = sc.parcelId || '';
      sub.userData.distanceMeters = dist;
      sub.traverse((obj) => {
        if (obj.isMesh || obj.isPoints || obj.isLine) {
          obj.userData.sculpture = sc;
          if (parentLand) obj.userData.parcel = parentLand;
        }
      });

      const worldYawRad = parcelLocalYawToWorldYawRad(sc.anchorOffset?.yaw || 0, parentRotDeg);
      sub.rotation.y = Number.isFinite(worldYawRad) ? worldYawRad : 0;

      const landFrame = sc?.parcelId ? landFrameByParcelId.get(sc.parcelId) || null : null;
      const verticalY = computeArSculptureVerticalY({
        sculpture: sc,
        viewerAltitude: viewerElev,
        parentLand,
        groundY: -1.15,
        landFloorY: landFrame ? landFrame.floorY : null,
        landVerticalDeltaY: landFrame ? landFrame.totalDeltaY : null
      });

      // Exact true 1:1 world-meter perspective (no artificial clamping within the < 300 ft cutoff)
      sub.position.set(worldX, verticalY, worldZ);

      const isBelowFloor = Boolean(landFrame?.isBelowViewer && verticalY < -1.65);
      sub.userData.isBelowFloor = isBelowFloor;
      sub.userData.verticalDeltaY = landFrame?.totalDeltaY ?? 0;

      const effFadeMul = isBelowFloor
        ? activeFadeMultiplier * SUB_FLOOR_OPACITY_SCALE
        : activeFadeMultiplier;
      const effHazeHex = isBelowFloor ? SUB_FLOOR_XRAY_TINT_HEX : hazeTintHex;
      const effSharpness = isBelowFloor
        ? {
            ...sharpness,
            atmosphericHaze: Math.max(sharpness.atmosphericHaze, SUB_FLOOR_MIN_HAZE),
            saturationScale: Math.min(sharpness.saturationScale, SUB_FLOOR_MAX_SAT)
          }
        : sharpness;

      if (
        Math.abs(effSharpness.sharpness - (sub.userData._lastSharpness ?? -1)) >= 0.02 ||
        Math.abs(effFadeMul - (sub.userData._lastFadeMul ?? -1)) >= 0.02 ||
        sub.userData._lastHazeHex !== effHazeHex ||
        Boolean(sub.userData._lastBelowFloor) !== isBelowFloor
      ) {
        sub.userData._lastSharpness = effSharpness.sharpness;
        sub.userData._lastFadeMul = effFadeMul;
        sub.userData._lastHazeHex = effHazeHex;
        sub.userData._lastBelowFloor = isBelowFloor;
        applyProximitySharpnessToObject3D(sub, effSharpness, 8, {
          fadeMultiplier: effFadeMul,
          hazeTintHex: effHazeHex
        });
      }

      if (sub.parent !== group) {
        group.add(sub);
      }

      // Record rendered local 3D bounds per parcel (artwork meshes only, excluding shadow/halo rings)
      // so AR land prisms always wrap symmetrically around the actual rendered sculpture in X, Y, and Z.
      if (sc.parcelId) {
        sub.updateMatrixWorld(true);
        const scBox = new THREE.Box3();
        sub.traverse((obj) => {
          if (
            obj.isMesh &&
            !obj.userData?.clickableBase &&
            !obj.userData?.isHitProxy &&
            !(obj.material && obj.material.isShadowMaterial)
          ) {
            scBox.expandByObject(obj);
          }
        });
        if (!scBox.isEmpty()) {
          const prevBox = parcelRenderedBoxes.get(sc.parcelId);
          if (prevBox) {
            prevBox.minX = Math.min(prevBox.minX, scBox.min.x);
            prevBox.maxX = Math.max(prevBox.maxX, scBox.max.x);
            prevBox.minY = Math.min(prevBox.minY, scBox.min.y);
            prevBox.maxY = Math.max(prevBox.maxY, scBox.max.y);
            prevBox.minZ = Math.min(prevBox.minZ, scBox.min.z);
            prevBox.maxZ = Math.max(prevBox.maxZ, scBox.max.z);
          } else {
            parcelRenderedBoxes.set(sc.parcelId, {
              minX: scBox.min.x,
              maxX: scBox.max.x,
              minY: scBox.min.y,
              maxY: scBox.max.y,
              minZ: scBox.min.z,
              maxZ: scBox.max.z
            });
          }
        }
      }
    }

    // Dispose any cached sculptures that left the active nearby/focused pool & abort in-flight loads
    for (const [cachedId, cachedEntry] of entries.entries()) {
      if (!nextSculptureIds.has(cachedId)) {
        cachedEntry.cancelled = true;
        arModelLoadQueueRef.current?.cancel?.(cachedId);
        try {
          cachedEntry.abortController?.abort();
        } catch {
          // ignore abort error
        }
        cachedEntry.abortController = null;
        if (cachedEntry.sub?.parent) cachedEntry.sub.parent.remove(cachedEntry.sub);
        if (cachedEntry.sub) disposeObject3D(cachedEntry.sub);
        entries.delete(cachedId);
      }
    }

    // Enqueue newly visible custom-3D models AFTER evictions & sorted by priority/distance
    // so selected-land & closest artworks always claim the 3 concurrent AR download slots first!
    if (deferredCustomLoadTasks.length > 0) {
      deferredCustomLoadTasks.sort((a, b) => {
        if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
        return a.distanceMeters - b.distanceMeters;
      });
      for (const task of deferredCustomLoadTasks) {
        arModelLoadQueueRef.current.enqueue(task);
      }
    }

    // Reclaim stale cached sculpture hydration records & far-away raw GLB buffers (> 450m in AR)
    if (hydratedSculptureMapRef.current.size > 60) {
      for (const key of Array.from(hydratedSculptureMapRef.current.keys())) {
        if (hydratedSculptureMapRef.current.size <= 48) break;
        if (!nextSculptureIds.has(String(key))) {
          hydratedSculptureMapRef.current.delete(key);
        }
      }
    }
    evictFarCustomModelBuffers({
      centerLat: anchorLoc.lat,
      centerLng: anchorLoc.lng,
      maxDistanceMeters: 450,
      keepParcelIds: arSelectedLandId ? [arSelectedLandId] : null
    });

    const nextVisibleItemCount = nextSculptureIds.size;
    setVisibleOtherItemsCount((prev) => (prev === nextVisibleItemCount ? prev : nextVisibleItemCount));

    if (
      arSelectedLandId &&
      selectedCustomPending === 0 &&
      selectedLandApiDoneRef.current.parcelId === arSelectedLandId &&
      selectedLandApiDoneRef.current.done
    ) {
      setSelectedLandLoadState((prev) =>
        prev.parcelId === arSelectedLandId && prev.status !== 'ready'
          ? { ...prev, status: 'ready' }
          : prev
      );
    }

    // Render interactive 3D Holographic Land Volume Prisms strictly < 300 ft in exact 1:1 perspective
    const nextPrisms = [];
    for (const land of landsToRender) {
      const landDistMeters = land.edgeDistanceMetersExact ?? land.edgeDistanceMeters ?? land.distanceMeters ?? 0;
      if (!isWithinArCameraVisibilityRange(landDistMeters, effectiveMaxVisibleMeters)) {
        continue;
      }
      const landFrame = landFrameByParcelId.get(land.parcelId) || null;
      const isBelowViewer = Boolean(landFrame?.isBelowViewer);
      const isAboveViewer = Boolean(landFrame?.isAboveViewer);
      const prismBaseY = landFrame ? landFrame.floorY : -1.15 + Math.max(0, Number(land.volume?.baseAltitudeM || 0));
      const prism = computeArLandPrismLocalGeometry({
        location: anchorLoc,
        volume: land.volume,
        baseY: prismBaseY,
        enclosingLocalBox: parcelRenderedBoxes.get(land.parcelId) || null,
        paddingFraction: 0.1
      });
      if (!prism) continue;

      const isSelected = Boolean(arSelectedLandId && arSelectedLandId === land.parcelId);
      const landTheme = resolveLandColorTheme({ ...land, frozen: land.isFrozen ?? land.frozen });
      const rawBaseHex = isSelected || land.isInside
        ? landTheme.needsHumanArt
          ? 0xffb703
          : 0xff00aa
        : landTheme.hex;
      const baseHex = isBelowViewer
        ? blendHexWithAtmosphericHaze(rawBaseHex, 0.34, SUB_FLOOR_XRAY_TINT_HEX)
        : rawBaseHex;

      const landSharpness = computeProximitySharpness(landDistMeters, {
        hazeTintHex: isBelowViewer ? SUB_FLOOR_XRAY_TINT_HEX : hazeTintHex
      });
      const atmosphericHex = blendHexWithAtmosphericHaze(
        baseHex,
        landSharpness.atmosphericHaze * 0.72,
        isBelowViewer ? SUB_FLOOR_XRAY_TINT_HEX : hazeTintHex
      );
      const prismWireScale = isBelowViewer ? SUB_FLOOR_PRISM_WIRE_SCALE : 1;
      const prismWallScale = isBelowViewer ? SUB_FLOOR_PRISM_WALL_SCALE : 1;

      const landGroup = new THREE.Group();
      const bPts = prism.bottomCorners.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const tPts = prism.topCorners.map((p) => new THREE.Vector3(p.x, p.y, p.z));

      // 1) Depth-faded + atmospherically tinted 3D boundary wireframe (sharpens as user approaches)
      const wireSegments = createDepthFadedThreePrismWireframe(bPts, tPts, atmosphericHex, {
        nearOpacity: 0.98,
        farOpacity: 0.38,
        opacityScale:
          (isSelected ? 0.98 : land.isInside ? 0.88 : 0.68) *
          landSharpness.prismOpacityScale *
          prismWireScale
      });
      wireSegments.userData = {
        ...wireSegments.userData,
        parcel: land,
        isArLandHit: true
      };
      landGroup.add(wireSegments);

      // 2) Sub-floor depth guide: dashed footprint ring at the viewer's current floor (y = -1.15)
      //    plus 4 vertical dashed drop lines anchoring down to the lower-floor land prism.
      if (isBelowViewer && bPts.length >= 4 && prism.baseY < -1.45) {
        const viewerFloorY = -1.15;
        const ringPts = [
          new THREE.Vector3(bPts[0].x, viewerFloorY, bPts[0].z),
          new THREE.Vector3(bPts[1].x, viewerFloorY, bPts[1].z),
          new THREE.Vector3(bPts[2].x, viewerFloorY, bPts[2].z),
          new THREE.Vector3(bPts[3].x, viewerFloorY, bPts[3].z),
          new THREE.Vector3(bPts[0].x, viewerFloorY, bPts[0].z)
        ];
        const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
        const ringMat = new THREE.LineDashedMaterial({
          color: SUB_FLOOR_XRAY_TINT_HEX,
          dashSize: 0.36,
          gapSize: 0.24,
          transparent: true,
          opacity: 0.62 * landSharpness.prismOpacityScale,
          depthWrite: false
        });
        const floorSliceRing = new THREE.Line(ringGeo, ringMat);
        floorSliceRing.computeLineDistances();
        floorSliceRing.userData = { isFloorSliceGuide: true };
        landGroup.add(floorSliceRing);

        const dropTargetY = prism.topY < viewerFloorY - 0.2 ? prism.topY : prism.baseY;
        const dropPts = [];
        for (let i = 0; i < 4; i++) {
          dropPts.push(
            new THREE.Vector3(bPts[i].x, viewerFloorY, bPts[i].z),
            new THREE.Vector3(bPts[i].x, dropTargetY, bPts[i].z)
          );
        }
        const dropGeo = new THREE.BufferGeometry().setFromPoints(dropPts);
        const dropMat = new THREE.LineDashedMaterial({
          color: SUB_FLOOR_XRAY_TINT_HEX,
          dashSize: 0.22,
          gapSize: 0.22,
          transparent: true,
          opacity: 0.42 * landSharpness.prismOpacityScale,
          depthWrite: false
        });
        const dropLines = new THREE.LineSegments(dropGeo, dropMat);
        dropLines.computeLineDistances();
        dropLines.userData = { isFloorSliceGuide: true };
        landGroup.add(dropLines);
      }

      // 3) Subtle translucent holographic ground pad + 4 interactive glass boundary walls
      const wallPositions = [];
      // Floor quad (2 triangles)
      wallPositions.push(
        bPts[0].x, bPts[0].y + 0.01, bPts[0].z,
        bPts[1].x, bPts[1].y + 0.01, bPts[1].z,
        bPts[2].x, bPts[2].y + 0.01, bPts[2].z,
        bPts[0].x, bPts[0].y + 0.01, bPts[0].z,
        bPts[2].x, bPts[2].y + 0.01, bPts[2].z,
        bPts[3].x, bPts[3].y + 0.01, bPts[3].z
      );
      // 4 side walls
      for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        const a = bPts[i];
        const b = bPts[next];
        const c = tPts[next];
        const d = tPts[i];
        wallPositions.push(
          a.x, a.y, a.z,
          b.x, b.y, b.z,
          c.x, c.y, c.z,
          a.x, a.y, a.z,
          c.x, c.y, c.z,
          d.x, d.y, d.z
        );
      }
      const wallGeo = new THREE.BufferGeometry();
      wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
      wallGeo.computeVertexNormals();
      const wallMat = new THREE.MeshBasicMaterial({
        color: atmosphericHex,
        transparent: true,
        opacity:
          (isSelected ? 0.16 : land.isInside ? 0.08 : 0.055) *
          landSharpness.prismOpacityScale *
          prismWallScale,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const wallMesh = new THREE.Mesh(wallGeo, wallMat);
      wallMesh.userData = { parcel: land, isArLandHit: true };
      landGroup.add(wallMesh);

      const scBoxForAim = parcelRenderedBoxes.get(land.parcelId) || null;
      const aimX = scBoxForAim
        ? (scBoxForAim.minX + scBoxForAim.maxX) * 0.5
        : prism.centerLocal.x;
      const aimY = scBoxForAim
        ? (scBoxForAim.minY + scBoxForAim.maxY) * 0.5
        : Math.min(prism.topY - 0.3, Math.max(prism.baseY + 0.85, 0.55));
      const aimZ = scBoxForAim
        ? (scBoxForAim.minZ + scBoxForAim.maxZ) * 0.5
        : prism.centerLocal.z;

      landGroup.userData = {
        isParcelPerimeter: true,
        insideParcel: land.isInside,
        parcelId: land.parcelId,
        displayName: land.displayName || 'Nearby Land',
        distanceMeters: landDistMeters,
        baseHex,
        centerLocal: new THREE.Vector3(aimX, aimY, aimZ),
        landCenterLocal: new THREE.Vector3(
          prism.centerLocal.x,
          Math.max(prism.baseY + 0.75, (prism.baseY + prism.topY) * 0.45),
          prism.centerLocal.z
        ),
        topCenterLocal: new THREE.Vector3(prism.centerLocal.x, prism.topY, prism.centerLocal.z),
        cornersLocal: [...bPts, ...tPts],
        parcel: land,
        isBelowViewer,
        isAboveViewer,
        verticalDeltaY: landFrame?.totalDeltaY ?? 0,
        prismWireScale,
        prismWallScale,
        wireMat: wireSegments.material,
        wallMat
      };
      group.add(landGroup);
      nextPrisms.push(landGroup);
    }
    arPrismNodesRef.current = nextPrisms;

    return undefined;
  }, [
    mode,
    location,
    nearbySculptures,
    renderedCameraLands,
    arSelectedLandId,
    focusedLandId,
    selectedLandSnapshot,
    nearbyGroupRef,
    arModelLoadedTick,
    selectedLandApiDoneTick,
    editingSculptureId,
    fadeOtherItems,
    isolatePublishArt,
    atmosphericTintRef,
    walkingApproachRef,
    webxrActiveRef,
    manualFloorOffsetsByParcel,
    effectiveMaxVisibleMeters,
    vehicleArMode
  ]);

  // Live off-thread ORB visual landmark relocalization, recursive calibration & post-lock drift loop
  // (runs inside orbWorker.js across ALL camera-open modes — draw, transform, preview,
  // and land visits — whenever near any land OR when a signed-in or rate-limited guest mobile
  // user calibrates a pre-mint room).
  useEffect(() => {
    const isCameraOpenMode =
      mode === 'draw' || mode === 'transform' || mode === 'preview' || isArViewOnly;
    const canPreMintCalibrate = Boolean(
      isCameraOpenMode && (calibrationReady || orbKeyframesRef?.current?.size > 0)
    );
    const shouldRelocalize = Boolean(
      (mode === 'preview' ||
        isArViewOnly ||
        arSelectedLandId ||
        focusedLandId ||
        (isCameraOpenMode && hasVisibleNearbyLand) ||
        canPreMintCalibrate) &&
        location &&
        cameraReady
    );
    if (!shouldRelocalize) {
      return undefined;
    }
    let cancelled = false;
    let busy = false;
    const driftTracker = driftTrackerRef.current;
    let lastTickContext = null;

    const buildLiveDeviceProfile = (sensorQual, pitchDeg, rollDeg) =>
      collectCalibrationDeviceProfile({
        videoEl: videoRef.current,
        sensorQuality: sensorQual,
        webxrSupported: webxrSupportedRef.current,
        webxrActive: Boolean(webxrActiveRef?.current),
        webxrDeclined: webxrDeclinedRef.current,
        cameraPitchDeg: pitchDeg,
        cameraRollDeg: rollDeg
      });

    const flushDriftReportIfReady = ({
      parcelIdForApi,
      cacheKey,
      geohash7,
      loc,
      sensorQual,
      pitchDeg,
      rollDeg,
      minElapsedSec = 30
    }) => {
      const isPreMintDrift = !parcelIdForApi || parcelIdForApi === 'nearby';
      if ((!user?.id && !isPreMintDrift) || typeof api.reportCalibrationDrift !== 'function') return;
      const nowMs = Date.now();
      const lastSentAt = Number(driftLastSentAtRef.current.get(cacheKey) || 0);
      if (minElapsedSec >= 30 && lastSentAt > 0 && nowMs - lastSentAt < 90_000) return;
      const report = driftTrackerRef.current?.buildReport?.({ nowMs, minElapsedSec });
      if (!report || report.locationKey !== cacheKey) return;
      driftLastSentAtRef.current.set(cacheKey, nowMs);
      const deviceProfile = buildLiveDeviceProfile(sensorQual, pitchDeg, rollDeg);
      const guestSessionId = !user?.id ? getOrCreateGuestCalibrationSessionId() : '';
      driftTrackerRef.current?.reset?.(cacheKey, nowMs);
      api
        .reportCalibrationDrift(parcelIdForApi || 'nearby', {
          ...report,
          lat: loc.lat,
          lng: loc.lng,
          geohash: geohash7,
          ...(guestSessionId ? { guestSessionId } : {}),
          cameraFovDeg: deviceProfile.cameraFovDeg,
          deviceProfile
        })
        .catch(() => {
          // Non-blocking drift telemetry report
        });
    };

    async function tickOrbMatch() {
      if (cancelled || busy || !videoRef.current || videoRef.current.readyState < 2) return;
      const loc = locationRef.current;
      if (!loc) return;
      const approachedPid = String(
        walkingApproachRef?.current?.primaryApproachingParcelId || ''
      ).trim();
      const nearestCameraLandPid = renderedCameraLandsRef.current?.[0]?.parcelId || '';
      const activeParcelId =
        approachedPid ||
        arSelectedLandId ||
        focusedLandId ||
        arTargetedSculpture?.sculpture?.parcelId ||
        nearestCameraLandPid ||
        nearbySculptures.find((sc) => haversineMeters(loc.lat, loc.lng, sc.lat, sc.lng) <= 65)?.parcelId ||
        '';

      const isPreMintMode = !activeParcelId;
      if (
        isPreMintMode &&
        !calibrationReadyRef.current &&
        !(orbKeyframesRef.current?.size > 0)
      ) {
        return;
      }

      const geo7 = encodeGeohashClient(loc.lat, loc.lng, 7);
      const targetCacheKey = isPreMintMode ? (geo7 ? `GEO:${geo7.toUpperCase()}` : '') : activeParcelId;
      if (!targetCacheKey) return;

      const fusionForPose = orientationFusionRef?.current;
      const liveYawForStruct = fusionForPose?.initialized
        ? Number(fusionForPose?.getTrueHeadingDeg?.() ?? 0)
        : 0;
      const livePose = fusionForPose?.getCameraPitchRollDeg?.() || { pitchDeg: 0, rollDeg: 0 };
      const livePitchDeg = Number.isFinite(Number(livePose.pitchDeg)) ? Number(livePose.pitchDeg) : 0;
      const liveRollDeg = Number.isFinite(Number(livePose.rollDeg)) ? Number(livePose.rollDeg) : 0;
      const sensorQual = fusionForPose?.getSensorQuality?.({
        gpsAccuracyM: Number.isFinite(Number(loc.accuracy)) ? Number(loc.accuracy) : null,
        webxrActive: Boolean(webxrActiveRef?.current)
      }) || {};
      const liveDeviceProfile = buildLiveDeviceProfile(sensorQual, livePitchDeg, liveRollDeg);
      const trackingSource = webxrActiveRef?.current
        ? 'webxr'
        : sensorQual.relSource || sensorQual.source || 'compass';

      busy = true;
      try {
        let rawEntry = orbPackCacheRef.current.get(targetCacheKey);
        if (rawEntry === undefined) {
          const fetched = await api
            .fetchParcelLandmarkPack(isPreMintMode ? 'nearby' : activeParcelId, {
              lat: loc.lat,
              lng: loc.lng,
              ...(geo7 ? { geohash: geo7 } : {}),
              deviceProfile: liveDeviceProfile
            })
            .catch(() => null);
          rawEntry = fetched
            ? {
                available: Boolean(fetched.available && fetched.anchorPack),
                anchorPack: fetched.available ? fetched.anchorPack : null,
                effectivePolicy: fetched.effectivePolicy || null,
                orbStatus:
                  fetched.orbStatus ||
                  (isPreMintMode ? 'pre_mint_geohash' : fetched.available ? 'optional' : 'no_pack'),
                upgradePath:
                  fetched.upgradePath ||
                  (isPreMintMode ? 'pre_mint_room_calibration' : fetched.available ? '' : 'first_mobile_scan'),
                lightingSlots: Array.isArray(fetched.lightingSlots) ? fetched.lightingSlots : [],
                desiredLightingSlot: fetched.desiredLightingSlot || '',
                missingLightingSlots: Array.isArray(fetched.missingLightingSlots)
                  ? fetched.missingLightingSlots
                  : [],
                structuralProfile: fetched.structuralProfile || null,
                calibrationStats: fetched.calibrationStats || null,
                needsDiagnosticSample: Boolean(fetched.needsDiagnosticSample)
              }
            : null;
          orbPackCacheRef.current.set(targetCacheKey, rawEntry);
        }
        if (cancelled) return;

        const entry = unwrapOrbPackCacheEntry(rawEntry);
        const hasSharedPrior = Boolean(
          entry.available ||
            (entry.structuralProfile &&
              (Number(entry.structuralProfile.cornerCount || 0) >= 3 ||
                Number(entry.structuralProfile.floorPlaneConfidence || 0) >= 0.2))
        );
        // Apply crowd-calibrated consensus floor height alignment if user hasn't manually overridden it
        const sharedFloorOff = Number(entry.structuralProfile?.consensusFloorOffsetM || 0);
        if (
          !isPreMintMode &&
          Number.isFinite(sharedFloorOff) &&
          Math.abs(sharedFloorOff) >= 0.05 &&
          Number(entry.structuralProfile?.floorPlaneConfidence || 0) >= 0.25
        ) {
          setSharedFloorOffsetsByParcel((prev) =>
            prev[activeParcelId] === sharedFloorOff ? prev : { ...prev, [activeParcelId]: sharedFloorOff }
          );
        }
        setOrbStatus((prev) => {
          const nextPackStatus =
            entry.orbStatus ||
            (isPreMintMode ? 'pre_mint_geohash' : entry.available ? 'optional' : 'no_pack');
          const nextEnvTier = entry.effectivePolicy?.envTier || prev.envTier || '';
          const nextMaxErr = entry.effectivePolicy?.maxReprojErrPx ?? prev.effectiveMaxReprojErrPx ?? null;
          const nextMinInliers = entry.effectivePolicy?.minOrbInliers ?? prev.effectiveMinInliers ?? null;
          if (
            prev.packStatus === nextPackStatus &&
            prev.envTier === nextEnvTier &&
            prev.effectiveMaxReprojErrPx === nextMaxErr &&
            prev.effectiveMinInliers === nextMinInliers &&
            Boolean(prev.sharedPriorAvailable) === hasSharedPrior
          ) {
            return prev;
          }
          return {
            ...prev,
            packStatus: nextPackStatus,
            envTier: nextEnvTier,
            isAuto: entry.effectivePolicy?.isAuto ?? prev.isAuto ?? true,
            lightingSlots: entry.lightingSlots,
            effectiveMinInliers: nextMinInliers,
            effectiveMaxReprojErrPx: nextMaxErr,
            sharedPriorAvailable: hasSharedPrior
          };
        });

        // Automatic background calibration for packless Browser/Agent lands OR missing complementary lighting slot
        const targetCalSlot = !isPreMintMode
          ? !entry.available
            ? entry.desiredLightingSlot || 'daylight'
            : entry.missingLightingSlots[0] || ''
          : '';
        const attemptKey = targetCalSlot ? `${activeParcelId}:${targetCalSlot}` : '';
        if (
          !isPreMintMode &&
          user?.id &&
          targetCalSlot &&
          attemptKey &&
          !autoCalAttemptedRef.current.has(attemptKey)
        ) {
          let buf = autoCalBuffersRef.current.get(attemptKey);
          if (!buf) {
            buf = new Map();
            autoCalBuffersRef.current.set(attemptKey, buf);
          }
          // Seed from live scene-scan keyframes if already captured in matching slot
          if (orbKeyframesRef.current?.size > 0 && buf.size < 3) {
            for (const [k, kf] of orbKeyframesRef.current.entries()) {
              if (!buf.has(k) && (!entry.available || kf?.lightingTag === targetCalSlot)) {
                buf.set(k, kf);
              }
            }
          }
          if (buf.size < 3) {
            const isTrueNorth = Boolean(fusionForPose?.trueNorthLocked);
            const yawNorm = (((liveYawForStruct + 180) % 360) + 360) % 360 - 180;
            const slotBucket =
              !buf.has('center') && Math.abs(yawNorm) <= 18
                ? 'center'
                : !buf.has('left') && yawNorm < -18
                  ? 'left'
                  : !buf.has('right') && yawNorm > 18
                    ? 'right'
                    : `view-${buf.size}`;
            const kf = await orbTrackerRef.current
              ?.extractKeyframeFeatures(videoRef.current, {
                yawDeg: liveYawForStruct,
                pitchDeg: livePitchDeg,
                headingFrame: isTrueNorth ? 'true-north' : 'relative',
                solarRegime: entry.effectivePolicy?.solarRegime || ''
              })
              .catch(() => null);
            if (!cancelled && kf?.features?.length >= 6) {
              if (!entry.available || kf.lightingTag === targetCalSlot) {
                buf.set(slotBucket, kf);
              }
            }
          }

          const candidateKfs = Array.from(buf.values()).slice(0, 3);
          const gate = meetsClientInitialCalibrationGate(candidateKfs);
          if (gate.ok && !cancelled) {
            autoCalAttemptedRef.current.add(attemptKey);
            api
              .saveParcelLandmarkPack(activeParcelId, {
                lat: loc.lat,
                lng: loc.lng,
                keyframes: candidateKfs,
                allowInitialClaim: true,
                deviceProfile: liveDeviceProfile
              })
              .then((saved) => {
                if (saved?.ok && !cancelled) {
                  autoCalBuffersRef.current.delete(attemptKey);
                  orbPackCacheRef.current.delete(activeParcelId);
                  setOrbStatus((prev) => ({
                    ...prev,
                    packStatus: 'optional',
                    lightingSlots: saved.lightingSlots || prev.lightingSlots || []
                  }));
                }
              })
              .catch(() => {
                // Non-blocking: server may reject if another visitor already calibrated this slot
              });
          }
        }

        let match = null;
        if (!isPreMintMode && entry.anchorPack && !cancelled) {
          const effectiveMaxErr = Number(
            entry.effectivePolicy?.maxReprojErrPx || ORB_DEFAULT_MAX_REPROJ_ERR_PX
          );
          match = await orbTrackerRef.current?.matchLiveFrame(
            videoRef.current,
            entry.anchorPack,
            {
              maxReprojErr: effectiveMaxErr,
              yawDeg: liveYawForStruct,
              pitchDeg: livePitchDeg
            }
          );
        }
        if (cancelled) return;

        // Evaluate structural room corner + floor angle reuse against crowd-fused profile.
        // In pre-mint geohash spaces (no anchorPack yet), harvest one fresh keyframe if needed.
        let liveStruct =
          match?.liveStructural ||
          Array.from(orbKeyframesRef.current?.values?.() || []).find((k) => k?.structural)?.structural ||
          null;
        if (
          !liveStruct &&
          isPreMintMode &&
          !recursiveContribSentRef.current.has(targetCacheKey) &&
          Date.now() - preMintStructExtractAtRef.current >= 2500
        ) {
          preMintStructExtractAtRef.current = Date.now();
          const kf = await orbTrackerRef.current
            ?.extractKeyframeFeatures(videoRef.current, {
              yawDeg: liveYawForStruct,
              pitchDeg: livePitchDeg,
              headingFrame: fusionForPose?.trueNorthLocked ? 'true-north' : 'relative'
            })
            .catch(() => null);
          if (!cancelled && kf) {
            if (kf.features?.length >= 4 && !orbKeyframesRef.current.has('center')) {
              orbKeyframesRef.current.set('center', kf);
            }
            if (kf.structural) liveStruct = kf.structural;
          }
        }

        const structMatch =
          liveStruct && entry.structuralProfile
            ? matchStructuralGeometry(liveStruct, entry.structuralProfile, {
                liveYawDeg: liveYawForStruct
              })
            : null;

        // Recursive collaborative calibration contribution (runs once per parcel for signed-in
        // users OR once per pre-mint GEO:<geohash7> room for signed-in & rate-limited guest
        // mobile sessions; guests never upload diagnostic camera images).
        const canContributeHere = Boolean(user?.id || isPreMintMode);
        if (
          canContributeHere &&
          !recursiveContribSentRef.current.has(targetCacheKey) &&
          typeof api.contributeParcelCalibration === 'function'
        ) {
          const sessionKfs = Array.from(orbKeyframesRef.current?.values?.() || []).slice(0, 3);
          const hasRichSessionKfs = sessionKfs.length >= 2 && meetsClientInitialCalibrationGate(sessionKfs).ok;
          const hasStrongMatch = Boolean(match && match.inlierCount >= 5 && match.reprojectionErrorPx <= 12);
          const hasRoomStruct = Boolean(
            liveStruct && (liveStruct.cornerCount >= 3 || liveStruct.floorPlaneConfidence >= 0.2)
          );
          if (hasRichSessionKfs || hasStrongMatch || hasRoomStruct) {
            recursiveContribSentRef.current.add(targetCacheKey);
            const wantsSample = Boolean(
              user?.id &&
                shareCalibrationDiagnosticsRef.current &&
                (entry.needsDiagnosticSample ||
                  sensorQual.magneticInterference ||
                  (match && match.reprojectionErrorPx > 7.5))
            );
            const capturedSample =
              wantsSample && videoRef.current
                ? orbTrackerRef.current?.captureCalibrationSampleJpeg?.(videoRef.current, {
                    maxWidth: 320,
                    quality: 0.56
                  })
                : null;
            const lockDurationMs =
              calibrationStartedAtRef.current > 0
                ? Math.min(90000, Math.max(0, Date.now() - calibrationStartedAtRef.current))
                : null;
            const guestSessionId = !user?.id ? getOrCreateGuestCalibrationSessionId() : '';

            api
              .contributeParcelCalibration(isPreMintMode ? 'nearby' : activeParcelId, {
                lat: loc.lat,
                lng: loc.lng,
                ...(geo7 ? { geohash: geo7 } : {}),
                ...(guestSessionId ? { guestSessionId } : {}),
                keyframes: user?.id ? sessionKfs : [],
                structural: liveStruct,
                sessionMetrics: {
                  trackingSource,
                  gpsAccuracyM: Number.isFinite(Number(loc.accuracy)) ? Number(loc.accuracy) : null,
                  inlierCount: match?.inlierCount || 0,
                  reprojErrPx:
                    match && match.inlierCount > 0 && Number.isFinite(Number(match.reprojectionErrorPx))
                      ? match.reprojectionErrorPx
                      : null,
                  lockDurationMs,
                  magneticInterference: Boolean(sensorQual.magneticInterference),
                  webxrActive: Boolean(webxrActiveRef?.current),
                  cameraPitchDeg: livePitchDeg,
                  cameraRollDeg: liveRollDeg,
                  cameraFovDeg: liveDeviceProfile.cameraFovDeg,
                  sensorQuality: liveDeviceProfile.sensorQuality,
                  floorOffsetMeters:
                    !isPreMintMode
                      ? Number(manualFloorOffsetsRef.current?.[activeParcelId] || 0) || null
                      : null
                },
                ...(capturedSample?.imageDataUrl
                  ? {
                      diagnosticSample: {
                        imageDataUrl: capturedSample.imageDataUrl,
                        width: capturedSample.width,
                        height: capturedSample.height,
                        sampleKind: sensorQual.magneticInterference
                          ? 'interference_diagnostic'
                          : hasRichSessionKfs
                            ? 'multi_angle_refinement'
                            : 'calibration_lock',
                        yawDeg: liveYawForStruct,
                        pitchDeg: livePitchDeg,
                        rollDeg: liveRollDeg,
                        cameraFovDeg: liveDeviceProfile.cameraFovDeg,
                        deviceSummary: liveDeviceProfile.deviceSummary,
                        structural: liveStruct
                      }
                    }
                  : {}),
                deviceProfile: liveDeviceProfile
              })
              .then((res) => {
                if (!cancelled && res?.ok && res?.accepted) {
                  if (!isPreMintMode && res.promotedKeyframes > 0) {
                    orbPackCacheRef.current.delete(targetCacheKey);
                  } else if (res.structuralProfile && rawEntry && typeof rawEntry === 'object') {
                    orbPackCacheRef.current.set(targetCacheKey, {
                      ...rawEntry,
                      structuralProfile: res.structuralProfile,
                      needsDiagnosticSample: false
                    });
                  }
                }
              })
              .catch(() => {
                // Non-blocking recursive contribution
              });
          }
        }

        let residualYawDegForDrift = null;
        if (match && !cancelled && match.inlierCount >= 4) {
          latestOrbProofRef.current = {
            descriptorDigest: match.descriptorDigest,
            inlierCount: match.inlierCount,
            reprojectionErrorPx: match.reprojectionErrorPx,
            poseCorrectionYawRad: match.poseCorrectionYawRad || 0,
            matchedDescriptors: Array.isArray(match.matchedDescriptors)
              ? match.matchedDescriptors
              : []
          };
          const liveHeadingDeg = fusionForPose?.initialized ? fusionForPose.getTrueHeadingDeg() : null;
          const residualYawRad = computeTrueNorthOrbYawErrorRad({
            match,
            liveTrueHeadingDeg: liveHeadingDeg,
            maxCorrectionRad: 0.45
          });
          if (residualYawRad !== null) {
            residualYawDegForDrift = (residualYawRad * 180) / Math.PI;
            orbHeadingCorrectionRadRef.current = Math.max(
              -0.45,
              Math.min(0.45, orbHeadingCorrectionRadRef.current + residualYawRad * 0.25)
            );
            if (fusionForPose) {
              fusionForPose.setOrbYawCorrectionRad(orbHeadingCorrectionRadRef.current);
            } else if (nearbyGroupRef.current) {
              nearbyGroupRef.current.rotation.y = orbHeadingCorrectionRadRef.current;
            }
          }
        }

        // Post-lock tracking drift & relocalization telemetry (active once calibrated or matched;
        // always monitors live drift for the 1-tap Re-lock Room pill, and sends reports to backend
        // for signed-in sessions or rate-limited pre-mint guest rooms).
        if (calibrationReadyRef.current || (match && match.inlierCount >= 4)) {
          const tickNowMs = Date.now();
          lastTickContext = {
            parcelIdForApi: isPreMintMode ? 'nearby' : activeParcelId,
            cacheKey: targetCacheKey,
            geohash7: geo7,
            loc: { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy },
            sensorQual,
            pitchDeg: livePitchDeg,
            rollDeg: liveRollDeg
          };
          driftTracker?.recordSample?.({
            locationKey: targetCacheKey,
            nowMs: tickNowMs,
            orbYawCorrectionRad: orbHeadingCorrectionRadRef.current,
            rawOrbResidualDeg: residualYawDegForDrift,
            reprojErrPx:
              match && match.inlierCount > 0 && Number.isFinite(Number(match.reprojectionErrorPx))
                ? match.reprojectionErrorPx
                : null,
            magneticInterference: Boolean(sensorQual.magneticInterference),
            cameraPitchDeg: livePitchDeg,
            cameraRollDeg: liveRollDeg,
            trackingSource
          });
          const liveDriftSnap = driftTracker?.getLiveSnapshot?.(tickNowMs);
          const nextPrompt = evaluateDriftRelockPrompt(liveDriftSnap, {
            calibrationReady: Boolean(calibrationReadyRef.current),
            webxrActive: Boolean(webxrActiveRef?.current),
            dismissedAtMs: driftRelockDismissedAtRef.current,
            nowMs: tickNowMs
          });
          setDriftRelockAlert((prev) =>
            prev.shouldPrompt === nextPrompt.shouldPrompt &&
            prev.reason === nextPrompt.reason &&
            prev.label === nextPrompt.label
              ? prev
              : nextPrompt
          );
          if (user?.id || isPreMintMode) {
            flushDriftReportIfReady({
              ...lastTickContext,
              minElapsedSec: 30
            });
          }
        }

        if (!match || cancelled) {
          if (liveStruct || structMatch) {
            setOrbStatus((prev) => ({
              ...prev,
              sharedStructuralScore: structMatch?.score ?? prev.sharedStructuralScore ?? 0,
              sharedMatchedCorners: structMatch?.matchedCorners ?? prev.sharedMatchedCorners ?? 0,
              liveIndoorLikelihood: liveStruct?.indoorLikelihood ?? prev.liveIndoorLikelihood ?? 0,
              liveSceneKind: liveStruct?.sceneKind || prev.liveSceneKind || ''
            }));
          }
          return;
        }
        // Phase 2 Visual ORB Scale-Lock on approach: locks smooth land growth to live
        // camera landmarks when GPS stalls (>= 3s) or experiences multipath interference.
        const matchedLandObj = renderedCameraLandsRef.current?.find(
          (l) => l?.parcelId === activeParcelId
        );
        const nowTickMs = Date.now();
        const gpsStaleMs =
          lastLocationTsRef?.current > 0 ? Math.max(0, nowTickMs - lastLocationTsRef.current) : 0;
        orbScaleLockRef.current = stepOrbApproachScaleLock(orbScaleTrackerRef.current, {
          parcelId: activeParcelId,
          estimatedScale: match.estimatedScale,
          inlierCount: match.inlierCount,
          reprojectionErrorPx: match.reprojectionErrorPx,
          anchorDistanceMeters:
            matchedLandObj?.edgeDistanceMetersExact ?? matchedLandObj?.distanceMeters ?? 16,
          gpsStaleMs,
          gpsInterference: Boolean(loc?.gpsInterference),
          isWalking: Boolean(walkingApproachRef?.current?.isWalking),
          nowMs: nowTickMs
        });
        setOrbStatus((prev) => ({
          ...prev,
          relocalizedInliers: match.inlierCount || 0,
          reprojErrPx: match.inlierCount > 0 ? match.reprojectionErrorPx : null,
          matchedLightingSlot: match.matchedLightingSlot || prev.matchedLightingSlot || '',
          sharedStructuralScore: structMatch?.score ?? prev.sharedStructuralScore ?? 0,
          sharedMatchedCorners: structMatch?.matchedCorners ?? prev.sharedMatchedCorners ?? 0,
          liveIndoorLikelihood: liveStruct?.indoorLikelihood ?? prev.liveIndoorLikelihood ?? 0,
          liveSceneKind: liveStruct?.sceneKind || prev.liveSceneKind || ''
        }));
      } catch {
        // non-blocking relocalization tick
      } finally {
        busy = false;
      }
    }

    const timer = setInterval(tickOrbMatch, isArViewOnly || arSelectedLandId ? 750 : 480);
    return () => {
      cancelled = true;
      clearInterval(timer);
      // Flush any unsent post-lock drift window (>= 15s) when leaving the session
      if (
        lastTickContext &&
        (user?.id || lastTickContext.parcelIdForApi === 'nearby') &&
        driftTracker?.getLocationKey?.() === lastTickContext.cacheKey
      ) {
        flushDriftReportIfReady({
          ...lastTickContext,
          minElapsedSec: 15
        });
      }
    };
  }, [
    arSelectedLandId,
    arTargetedSculpture?.sculpture,
    calibrationReady,
    cameraReady,
    focusedLandId,
    hasVisibleNearbyLand,
    isArViewOnly,
    lastLocationTsRef,
    latestOrbProofRef,
    location,
    locationRef,
    mode,
    nearbyGroupRef,
    nearbySculptures,
    orbKeyframesRef,
    orbPackCacheRef,
    orbTrackerRef,
    orientationFusionRef,
    setOrbStatus,
    user?.id,
    videoRef,
    walkingApproachRef,
    webxrActiveRef
  ]);

  const handleRefreshOrbRescan = useCallback(async () => {
    const targetParcelId =
      arSelectedLandId || arTargetedSculpture?.sculpture?.parcelId || nearbySculptures[0]?.parcelId;
    if (targetParcelId) {
      orbPackCacheRef.current.delete(targetParcelId);
      recursiveContribSentRef.current.delete(targetParcelId);
      for (const k of Array.from(autoCalAttemptedRef.current)) {
        if (k.startsWith(`${targetParcelId}:`)) autoCalAttemptedRef.current.delete(k);
      }
      for (const k of Array.from(autoCalBuffersRef.current.keys())) {
        if (k.startsWith(`${targetParcelId}:`)) autoCalBuffersRef.current.delete(k);
      }
    }
    orbKeyframesRef.current.clear();
    orbHeadingCorrectionRadRef.current = 0;
    driftTrackerRef.current?.reset?.(driftTrackerRef.current?.getLocationKey?.() || '', Date.now());
    setDriftRelockAlert({ shouldPrompt: false, reason: '', label: '' });
    if (orientationFusionRef?.current) {
      orientationFusionRef.current.setOrbYawCorrectionRad(0);
    }
    if (nearbyGroupRef.current) nearbyGroupRef.current.rotation.y = 0;
    if (videoRef.current?.readyState >= 2) {
      const fusion = orientationFusionRef?.current;
      const liveHeading = fusion?.initialized ? fusion.getTrueHeadingDeg() : 0;
      const livePose = fusion?.getCameraPitchRollDeg?.() || { pitchDeg: 0 };
      const kf = await orbTrackerRef.current?.extractKeyframeFeatures(videoRef.current, {
        yawDeg: liveHeading,
        pitchDeg: Number.isFinite(Number(livePose.pitchDeg)) ? Number(livePose.pitchDeg) : 0,
        headingFrame: fusion?.trueNorthLocked ? 'true-north' : 'relative'
      });
      if (kf?.features?.length) {
        orbKeyframesRef.current.set('center', kf);
        setOrbStatus((prev) => ({
          ...prev,
          keyframes: 1,
          features: kf.features.length
        }));
      }
    }
    showTemporaryHint('ORB landmark scan refreshed — pan slowly across nearby buildings.');
  }, [
    arSelectedLandId,
    arTargetedSculpture?.sculpture,
    nearbyGroupRef,
    nearbySculptures,
    orbKeyframesRef,
    orbPackCacheRef,
    orbTrackerRef,
    orientationFusionRef,
    setOrbStatus,
    showTemporaryHint,
    videoRef
  ]);

  const loadPublicMapData = useCallback(async () => {
    setMapLoading(true);
    try {
      const [sRes, pRes] = await Promise.all([
        api.listSculptures({ includeVoxels: false }),
        api.listParcels()
      ]);
      setMapSculptures(sRes.sculptures || []);
      setMapParcels(pRes.parcels || []);
      setNearbyParcels(pRes.parcels || []);
    } catch {
      // keep existing items
    } finally {
      setMapLoading(false);
    }
  }, []);

  const openAreaMap = useCallback(
    (opts = {}) => {
      const initialMode = opts?.initialDimensionMode === '2d' ? '2d' : '3d';
      const initialListTab = opts?.initialListTab === 'objects' ? 'objects' : 'lands';
      const fallbackReason =
        opts?.fallbackReason === 'too_dark' ||
        opts?.fallbackReason === 'calibration_stuck' ||
        opts?.fallbackReason === 'moving_too_fast'
          ? opts.fallbackReason
          : '';
      const targetParcelId = String(opts?.focusParcelId || '').trim();
      stopBrushPainting();
      if (modeRef.current === 'transform') {
        commitTransformAndExit('draw');
      }
      setMapInitialDimensionMode(initialMode);
      setMapInitialListTab(initialListTab);
      setMapFallbackReason(fallbackReason);
      if (targetParcelId) {
        setMapSelectedParcelId(targetParcelId);
        setMapFocusParcelTick((n) => n + 1);
      }
      setAreaFilterMode('nearby');
      setMapOpen(true);
      loadPublicMapData();
    },
    [commitTransformAndExit, loadPublicMapData, modeRef, stopBrushPainting]
  );

  const focusMapParcel = useCallback((parcelId) => {
    const pid = String(parcelId || '');
    setMapSelectedParcelId(pid);
    if (pid) {
      setMapFocusParcelTick((n) => n + 1);
    }
  }, []);

  const areaSculpturesSorted = useMemo(() => {
    const withDist = (mapSculptures || []).map((sc) => {
      const distanceMeters =
        location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))
          ? Math.round(haversineMeters(location.lat, location.lng, sc.lat, sc.lng))
          : null;
      return { ...sc, distanceMeters };
    });
    if (location) {
      withDist.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
    }
    return withDist;
  }, [mapSculptures, location]);

  const landGroups = useMemo(
    () =>
      groupNearestLandsWithSculptures({
        parcels: mapParcels,
        sculptures: mapSculptures,
        location,
        filterMode: areaFilterMode,
        radiusMeters: 5000
      }),
    [mapParcels, mapSculptures, location, areaFilterMode]
  );

  const displayedMapSculptures = useMemo(() => {
    if (areaFilterMode !== 'nearby' || !location) return areaSculpturesSorted;
    const within = areaSculpturesSorted.filter(
      (s) => s.distanceMeters === null || s.distanceMeters <= 5000
    );
    return within.length > 0 ? within : landGroups.displayedSculptures;
  }, [areaFilterMode, areaSculpturesSorted, location, landGroups.displayedSculptures]);

  const landVerticalFramesByParcel = useMemo(() => {
    const out = {};
    const anchorLoc = worldAnchorRef.current || location;
    const byParcel = new Map();
    for (const sc of nearbySculptures || []) {
      if (!sc?.parcelId) continue;
      let bucket = byParcel.get(sc.parcelId);
      if (!bucket) {
        bucket = [];
        byParcel.set(sc.parcelId, bucket);
      }
      bucket.push(sc);
    }
    if (selectedLandSnapshot?.parcel?.parcelId && Array.isArray(selectedLandSnapshot.sculptures)) {
      const pid = selectedLandSnapshot.parcel.parcelId;
      if (!byParcel.has(pid)) byParcel.set(pid, selectedLandSnapshot.sculptures);
    }
    for (const land of renderedCameraLands || []) {
      if (!land?.parcelId) continue;
      out[land.parcelId] = resolveArLandVerticalFrame({
        viewerLocation: anchorLoc,
        parentLand: land,
        landSculptures: byParcel.get(land.parcelId) || land.sculptures || [],
        groundY: -1.15,
        manualFloorOffsetMeters:
          manualFloorOffsetsByParcel[land.parcelId] ?? sharedFloorOffsetsByParcel[land.parcelId] ?? 0
      });
    }
    return out;
  }, [
    location,
    renderedCameraLands,
    nearbySculptures,
    selectedLandSnapshot,
    manualFloorOffsetsByParcel,
    sharedFloorOffsetsByParcel
  ]);

  return {
    nearbySculptures,
    setNearbySculptures,
    nearbyParcels,
    setNearbyParcels,
    worldAnchorRef,
    orbScaleLockRef,
    hydratedSculptureMapRef,
    hydrateNearbyList,
    visibleCameraLands: renderedCameraLands,
    visibleOtherItemsCount,
    immediateCameraLands: cameraLands.immediateLands,
    primaryCameraLand: cameraLands.primaryLand,
    manualFloorOffsetsByParcel,
    landVerticalFramesByParcel,
    setLandFloorOffsetMeters,
    stepLandFloorOffset,
    nudgeLandFloorOffset,
    resetLandFloorOffset,
    arSelectedLandId,
    arSelectedLandIdRef,
    setArSelectedLandId,
    selectArLand,
    activeArLand,
    arLandGuidance,
    setArLandGuidance,
    selectedLandLoadState,
    arTargetedSculpture,
    setArTargetedSculpture,
    arTargetedIdRef,
    mapOpen,
    setMapOpen,
    mapInitialDimensionMode,
    mapInitialListTab,
    mapFallbackReason,
    setMapFallbackReason,
    areaFilterMode,
    setAreaFilterMode,
    mapSculptures,
    setMapSculptures,
    mapParcels,
    setMapParcels,
    mapLoading,
    mapSelectedSculpture,
    setMapSelectedSculpture,
    mapSelectedParcelId,
    setMapSelectedParcelId,
    mapFocusParcelTick,
    focusMapParcel,
    loadPublicMapData,
    openAreaMap,
    areaSculpturesSorted,
    displayedMapSculptures,
    allLandsSorted: landGroups.allLands,
    nearbyLandsSorted: landGroups.nearbyLands,
    displayedMapLands: landGroups.displayedLands,
    landsAutoFallback: landGroups.autoFallbackToAll,
    driftRelockAlert,
    dismissDriftRelockAlert,
    handleRefreshOrbRescan
  };
}
