import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildParcelShareUrl } from '../../../../shared/landVolume.mjs';
import { api } from '../../utils/api.js';
import { getSculptureChainLinks } from '../../utils/chainLinks.js';
import {
  computeCenteredCardScrollTop,
  computeScrollEdgeFadeState,
  resolveObjectCardTapAction,
  resolveScrollSpotlightState,
  shouldShowReturnToAllObjectsPill
} from '../../utils/nearbyScrollSpotlight.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../../utils/clipboard.js';
import { evaluateArFloatingLandChatAccess } from '../../utils/arFloatingLandLabels.js';
import {
  formatCompactRelativeTime,
  formatSculptureAssetMeta,
  formatShortDate,
  groupNearestLandsWithSculptures,
  isLandExpiringOrNeedsHumanArt,
  isLandOwnedByUser,
  isLandPubliclyAddable,
  resolveLandColorTheme,
  resolveLandCoords,
  resolveSculptureActivityMs,
  shouldAutoSwitchNearbyToAll
} from '../../utils/landMapHelpers.js';
import {
  buildLocalRegionSearchCandidates,
  buildRegionDisplayTitle,
  buildRegionShareHubPayload,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  formatRegionCountsLabel,
  formatSearchItemMetaSubtitle,
  isAreaSearchCategory,
  isShareableLocationResult,
  matchesLandFilterQuery,
  matchSculpturesLocally,
  matchVirtualLandsLocally,
  mergeLandAndLocationResults,
  normalizeRegionSpec,
  readInitialRegionDeepLink,
  resolveLandCreatorInfo,
  resolveSculptureCreatorInfo,
  syncRegionUrlParams
} from '../../utils/landSearchHelpers.js';
import {
  formatDistance,
  formatRadiusLabel,
  useMeasurementUnits
} from '../../utils/measurementUnits.js';
import { isWithinDirectionsRange } from '../../utils/landDirectionsQr.js';
import { buildPendingPreviewSculptures } from '../../utils/pendingApprovalPreview.js';
import { openShareHub, recordSharedItem } from '../../utils/shareHistory.js';
import { EmojiInput } from '../EmojiField.jsx';
import ShareIcon from '../ShareIcon.jsx';
import LandCardBackground from '../LandCardBackground.jsx';
import LandViewLoadingStage from '../LandViewLoadingStage.jsx';
import MapView from '../MapView.jsx';
import { GlobalNotificationBell } from '../NotificationCenter.jsx';
import SculptureThumbnail from '../SculptureThumbnail.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import UserHandleBadge from '../UserHandleBadge.jsx';
import XeroIcon from '../XeroIcon.jsx';
import MobileIsometricMap from './MobileIsometricMap.jsx';

export default function MobileMapSheet({
  user = null,
  ownedParcelIds = [],
  config,
  location,
  areaFilterMode = 'nearby',
  setAreaFilterMode,
  mapLoading = false,
  displayedMapSculptures = [],
  areaSculpturesSorted = [],
  mapParcels = [],
  pendingSignatures = [],
  onApprovePending = null,
  onRejectPending = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  mapSelectedSculpture = null,
  selectedParcelId = '',
  shareHighlightParcelId = '',
  focusParcelTick = 0,
  initialDimensionMode = '3d',
  initialListTab = 'lands',
  fallbackReason = '',
  onDismissFallbackBanner = null,
  onRetryCalibration = null,
  vehicleArMode = false,
  onEnterVehicleAr = null,
  onExitVehicleAr = null,
  onSelectParcel,
  onOpenLandPreview = null,
  onSelectSculpture,
  onFocusedLandChange = null,
  onFindLandInAR = null,
  onMarkLandSeen = null,
  onOpenProfile = null,
  onManageLand = null,
  onOpenSearchAdd = null,
  onRenameLand = null,
  cameraReady = false,
  onOpenLandChat = null,
  onShowHint,
  onClose,
  nowMsOverride = null
}) {
  const [localFilterMode, setLocalFilterMode] = useState(areaFilterMode || 'nearby');
  const [mapHeightMode, setMapHeightMode] = useState('compact'); // 'compact' | 'fullscreen'
  const [showMapLabels, setShowMapLabels] = useState(true);
  const [mapDimensionMode, setMapDimensionMode] = useState(() =>
    initialDimensionMode === '2d' ? '2d' : '3d'
  ); // '3d' | '2d'
  const [listTab, setListTab] = useState(() =>
    initialListTab === 'objects' ? 'objects' : 'lands'
  ); // 'lands' | 'objects'
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [localSelectedParcelId, setLocalSelectedParcelId] = useState(selectedParcelId || '');
  const [localFocusTick, setLocalFocusTick] = useState(0);
  const [mapResetViewTick, setMapResetViewTick] = useState(0);
  const [expandedLandIds, setExpandedLandIds] = useState({});
  const [collapsedLandIds, setCollapsedLandIds] = useState({});
  const [nowMs, setNowMs] = useState(() => (nowMsOverride ?? Date.now()));
  const [editingParcelId, setEditingParcelId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [renamedNames, setRenamedNames] = useState({});
  const cardRefs = useRef(new Map());
  const mapCanvasRef = useRef(null);
  const mapListScrollRef = useRef(null);
  const landBeforeScrollFocusRef = useRef('');
  const scrollFocusedSculptureIdRef = useRef('');
  const programmaticScrollLockRef = useRef(null);
  const [scrollFocusedSculptureId, setScrollFocusedSculptureId] = useState('');
  const [scrollFocusTick, setScrollFocusTick] = useState(0);
  const [showReturnAllPill, setShowReturnAllPill] = useState(false);
  const [listScrollFade, setListScrollFade] = useState({
    canScrollUp: false,
    canScrollDown: false
  });
  scrollFocusedSculptureIdRef.current = scrollFocusedSculptureId;
  const sharedFullViewportRef = useRef(null);
  const userDraggedMapRef = useRef(false);
  const mobileSearchBoxRef = useRef(null);
  const mobileSearchTriggerRef = useRef(null);
  const mobileSearchInputRef = useRef(null);
  const mobileSearchSeqRef = useRef(0);
  const skipNextMobileAutoSearchRef = useRef(false);
  const [activeRegion, setActiveRegion] = useState(() => readInitialRegionDeepLink());
  const [regionLinkCopied, setRegionLinkCopied] = useState(false);
  const initialRegionAppliedRef = useRef(false);
  const [searchPopupOpen, setSearchPopupOpen] = useState(false);
  const [mobileSearchQuery, setMobileSearchQuery] = useState(() => readInitialRegionDeepLink()?.name || '');
  const [mobileSearchBusy, setMobileSearchBusy] = useState(false);
  const [mobileSearchResults, setMobileSearchResults] = useState([]);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileSearchError, setMobileSearchError] = useState('');
  const [activeSearchIdx, setActiveSearchIdx] = useState(-1);
  const [searchFocusLocation, setSearchFocusLocation] = useState(null);

  useEffect(() => {
    setLocalSelectedParcelId(selectedParcelId || '');
  }, [selectedParcelId]);

  useEffect(() => {
    setListTab(initialListTab === 'objects' ? 'objects' : 'lands');
  }, [initialListTab]);

  useEffect(() => {
    setMapDimensionMode(initialDimensionMode === '2d' ? '2d' : '3d');
  }, [initialDimensionMode]);

  useEffect(() => {
    setBannerDismissed(false);
  }, [fallbackReason]);

  useEffect(() => {
    setLocalFilterMode(areaFilterMode || 'nearby');
  }, [areaFilterMode]);

  const effectiveFilterMode =
    typeof setAreaFilterMode === 'function' ? areaFilterMode || 'nearby' : localFilterMode;
  const isRecentMode = effectiveFilterMode === 'recent';

  const handleChangeFilterMode = (nextMode) => {
    const normalized =
      nextMode === 'all' || nextMode === 'recent' ? nextMode : 'nearby';
    if (normalized !== effectiveFilterMode) {
      userDraggedMapRef.current = false;
      sharedFullViewportRef.current = null;
      setLocalSelectedParcelId('');
      setLocalFocusTick((t) => t + 1);
      setMapResetViewTick((t) => t + 1);
    }
    setLocalFilterMode(normalized);
    setAreaFilterMode?.(normalized);
  };

  const handleMapViewportChange = (vp) => {
    if (!vp || !Number.isFinite(Number(vp.lat)) || !Number.isFinite(Number(vp.lng))) return;
    const saved = {
      ...(sharedFullViewportRef.current || {}),
      lat: Number(vp.lat),
      lng: Number(vp.lng),
      ...(Number.isFinite(Number(vp.zoom)) ? { zoom: Number(vp.zoom) } : {}),
      ...(Number.isFinite(Number(vp.pitch)) ? { pitch: Number(vp.pitch) } : {}),
      ...(Number.isFinite(Number(vp.bearing)) ? { bearing: Number(vp.bearing) } : {})
    };
    sharedFullViewportRef.current = saved;
    if (vp.userInitiated) {
      userDraggedMapRef.current = true;
      if (
        shouldAutoSwitchNearbyToAll({
          filterMode: effectiveFilterMode,
          viewport: vp,
          userLocation: location,
          anchorLocation: fallbackParcelCoords,
          radiusMeters: 5000
        })
      ) {
        // Switch silently to "All" without bumping focus/reset ticks so the camera stays where the user dragged.
        setLocalSelectedParcelId('');
        setLocalFilterMode('all');
        setAreaFilterMode?.('all');
      }
    }
  };

  const effectiveSelectedParcelId = localSelectedParcelId;

  const fallbackParcelCoords = useMemo(() => {
    for (const p of mapParcels || []) {
      const c = resolveLandCoords(p);
      if (c) return c;
    }
    return null;
  }, [mapParcels]);
  const { unitSystem } = useMeasurementUnits(location, fallbackParcelCoords);
  const nearbyRadiusLabel = formatRadiusLabel(5000, unitSystem);

  useEffect(() => {
    if (nowMsOverride !== null) {
      setNowMs(nowMsOverride);
      return undefined;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [nowMsOverride]);

  const effectiveParcels = useMemo(() => {
    const keys = Object.keys(renamedNames);
    if (keys.length === 0) return mapParcels;
    return (mapParcels || []).map((p) =>
      p?.parcelId && Object.prototype.hasOwnProperty.call(renamedNames, p.parcelId)
        ? { ...p, customName: renamedNames[p.parcelId] }
        : p
    );
  }, [mapParcels, renamedNames]);

  const effectiveSculptures = useMemo(
    () => (areaSculpturesSorted.length > 0 ? areaSculpturesSorted : displayedMapSculptures),
    [areaSculpturesSorted, displayedMapSculptures]
  );

  const grouped = useMemo(
    () =>
      groupNearestLandsWithSculptures({
        parcels: effectiveParcels,
        sculptures: effectiveSculptures,
        location,
        filterMode: effectiveFilterMode,
        radiusMeters: 5000,
        nowMs,
        unitSystem
      }),
    [effectiveParcels, effectiveSculptures, location, effectiveFilterMode, nowMs, unitSystem]
  );

  const filteredMapLands = useMemo(() => {
    if (!expiringOnly) return grouped.displayedLands;
    return grouped.displayedLands.filter((land) => isLandExpiringOrNeedsHumanArt(land, nowMs));
  }, [expiringOnly, grouped.displayedLands, nowMs]);

  const displayedLands = useMemo(() => {
    const q = mobileSearchQuery.trim();
    const searchPool = isRecentMode ? grouped.recentLands || grouped.allLands : grouped.allLands;
    const base = !q
      ? grouped.displayedLands
      : searchPool.filter((land) =>
          matchesLandFilterQuery(land, q, land.displayName || '')
        );
    if (!expiringOnly) return base;
    return base.filter((land) => isLandExpiringOrNeedsHumanArt(land, nowMs));
  }, [
    mobileSearchQuery,
    expiringOnly,
    isRecentMode,
    grouped.displayedLands,
    grouped.recentLands,
    grouped.allLands,
    nowMs
  ]);

  useEffect(() => {
    if (expiringOnly && grouped.expiringCount === 0 && !mobileSearchQuery.trim()) {
      setExpiringOnly(false);
    }
  }, [expiringOnly, grouped.expiringCount, mobileSearchQuery]);

  useEffect(() => {
    if (
      expiringOnly &&
      localSelectedParcelId &&
      !filteredMapLands.some((l) => l.parcelId === localSelectedParcelId)
    ) {
      setLocalSelectedParcelId('');
    }
  }, [expiringOnly, localSelectedParcelId, filteredMapLands]);

  const filteredMapSculptures = useMemo(() => {
    if (!expiringOnly) return grouped.displayedSculptures;
    const allowedIds = new Set(filteredMapLands.map((l) => l.parcelId));
    return grouped.displayedSculptures.filter((sc) => sc?.parcelId && allowedIds.has(sc.parcelId));
  }, [expiringOnly, filteredMapLands, grouped.displayedSculptures]);

  const nearbyObjectsList = useMemo(() => {
    const items = [];
    const seenIds = new Set();
    const landById = new Map();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const buildActivityFields = (sc, parentLand) => {
      const scMs = Number.isFinite(Number(sc?.recentActivityMs))
        ? Number(sc.recentActivityMs)
        : resolveSculptureActivityMs(sc);
      const effectiveMs = scMs ?? parentLand?.recentActivityMs ?? null;
      const label =
        (scMs !== null ? sc?.recentActivityLabel || formatCompactRelativeTime(scMs, nowMs) : '') ||
        parentLand?.recentActivityLabel ||
        '';
      const isFreshToday =
        effectiveMs !== null && Math.max(0, Number(nowMs || Date.now()) - effectiveMs) <= DAY_MS;
      return { recentActivityMs: effectiveMs, recentActivityLabel: label, isFreshToday };
    };
    for (const land of displayedLands) {
      if (land?.parcelId) landById.set(land.parcelId, land);
      for (const sc of land?.sculptures || []) {
        if (!sc?.id || seenIds.has(sc.id)) continue;
        seenIds.add(sc.id);
        const distM = Number.isFinite(Number(sc.distanceMeters))
          ? Number(sc.distanceMeters)
          : Number.isFinite(Number(land.distanceMeters))
          ? Number(land.distanceMeters)
          : null;
        items.push({
          sculpture: sc,
          land,
          distanceMeters: distM,
          distanceLabel:
            distM !== null ? formatDistance(distM, unitSystem) : land.distanceLabel || '',
          ...buildActivityFields(sc, land)
        });
      }
    }
    const fallbackPool = expiringOnly
      ? filteredMapSculptures
      : grouped.displayedSculptures.length > 0
      ? grouped.displayedSculptures
      : effectiveSculptures;
    for (const sc of fallbackPool || []) {
      if (!sc?.id || seenIds.has(sc.id)) continue;
      seenIds.add(sc.id);
      const parentLand = sc.parcelId ? landById.get(sc.parcelId) || null : null;
      const distM = Number.isFinite(Number(sc.distanceMeters))
        ? Number(sc.distanceMeters)
        : Number.isFinite(Number(parentLand?.distanceMeters))
        ? Number(parentLand.distanceMeters)
        : null;
      items.push({
        sculpture: sc,
        land: parentLand,
        distanceMeters: distM,
        distanceLabel:
          distM !== null ? formatDistance(distM, unitSystem) : parentLand?.distanceLabel || '',
        ...buildActivityFields(sc, parentLand)
      });
    }
    if (isRecentMode) {
      items.sort((a, b) => {
        const ta = a.recentActivityMs ?? -Infinity;
        const tb = b.recentActivityMs ?? -Infinity;
        if (tb !== ta) return tb - ta;
        return (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity);
      });
    } else {
      items.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
    }
    return items;
  }, [
    displayedLands,
    expiringOnly,
    isRecentMode,
    filteredMapSculptures,
    effectiveSculptures,
    grouped.displayedSculptures,
    nowMs,
    unitSystem
  ]);
  const showFallbackBanner = Boolean(
    vehicleArMode ||
      (!bannerDismissed &&
        (fallbackReason === 'too_dark' ||
          fallbackReason === 'calibration_stuck' ||
          fallbackReason === 'moving_too_fast'))
  );
  const pendingPreviewSculptures = useMemo(
    () =>
      buildPendingPreviewSculptures(pendingSignatures, {
        parcels: displayedLands,
        existingSculptures: filteredMapSculptures
      }),
    [pendingSignatures, displayedLands, filteredMapSculptures]
  );
  const mapDisplaySculptures = useMemo(
    () => [...filteredMapSculptures, ...pendingPreviewSculptures],
    [filteredMapSculptures, pendingPreviewSculptures]
  );
  const isFullMap = mapHeightMode === 'fullscreen';
  const focusedLand = useMemo(
    () =>
      displayedLands.find((l) => l.parcelId === effectiveSelectedParcelId) ||
      displayedLands[0] ||
      null,
    [displayedLands, effectiveSelectedParcelId]
  );
  const onFocusedLandChangeRef = useRef(onFocusedLandChange);
  onFocusedLandChangeRef.current = onFocusedLandChange;
  useEffect(() => {
    if (typeof onFocusedLandChangeRef.current === 'function') {
      onFocusedLandChangeRef.current(focusedLand || null);
    }
  }, [focusedLand]);
  const focusedLandChatAccess = useMemo(
    () =>
      focusedLand && typeof onOpenLandChat === 'function'
        ? evaluateArFloatingLandChatAccess({
            land: focusedLand,
            user,
            cameraReady: Boolean(cameraReady),
            hasLocation: Boolean(location),
            isDesktop: false,
            unitSystem
          })
        : { showChatIcon: false, chatTarget: null },
    [focusedLand, onOpenLandChat, user, cameraReady, location, unitSystem]
  );

  const displayedLandsRef = useRef(displayedLands);
  displayedLandsRef.current = displayedLands;
  const effectiveSelectedParcelIdRef = useRef(effectiveSelectedParcelId);
  effectiveSelectedParcelIdRef.current = effectiveSelectedParcelId;
  const focusedLandIdRef = useRef(focusedLand?.parcelId || '');
  focusedLandIdRef.current = focusedLand?.parcelId || '';

  const clearScrollObjectFocus = useCallback(
    ({ scrollToTop = false, restoreLand = false } = {}) => {
      programmaticScrollLockRef.current = null;
      const hadFocus = Boolean(scrollFocusedSculptureIdRef.current);
      if (hadFocus) {
        scrollFocusedSculptureIdRef.current = '';
        setScrollFocusedSculptureId('');
      }
      setShowReturnAllPill(false);
      if (restoreLand) {
        const prevPid = landBeforeScrollFocusRef.current;
        landBeforeScrollFocusRef.current = '';
        if (
          prevPid &&
          (displayedLandsRef.current || []).some((l) => l?.parcelId === prevPid) &&
          prevPid !== effectiveSelectedParcelIdRef.current
        ) {
          setLocalSelectedParcelId(prevPid);
        }
        if (hadFocus) {
          userDraggedMapRef.current = false;
          setLocalFocusTick((t) => t + 1);
        }
      } else {
        landBeforeScrollFocusRef.current = '';
      }
      if (scrollToTop && mapListScrollRef.current) {
        if (typeof mapListScrollRef.current.scrollTo === 'function') {
          mapListScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          mapListScrollRef.current.scrollTop = 0;
        }
      }
    },
    []
  );

  const evaluateListScrollSpotlight = useCallback(() => {
    const el = mapListScrollRef.current;
    if (!el || isFullMap) return;

    const nextFade = computeScrollEdgeFadeState({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    });
    setListScrollFade((prev) =>
      prev.canScrollUp === nextFade.canScrollUp && prev.canScrollDown === nextFade.canScrollDown
        ? prev
        : nextFade
    );

    if (mapDimensionMode !== '3d') return;

    const cRect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const containerTop = Number.isFinite(Number(cRect?.top)) ? Number(cRect.top) : 0;
    const containerHeight = Number(el.clientHeight || cRect?.height || 0);
    if (containerHeight <= 0) return;

    const selector =
      listTab === 'objects'
        ? '[data-testid="nearby-object-item"]'
        : '[data-testid="land-sculpture-item"]';
    const nodes = el.querySelectorAll(selector);
    const items = [];
    for (const node of nodes) {
      const id = node.getAttribute('data-sculpture-id') || '';
      if (!id) continue;
      const r = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
      if (!r || r.height <= 0) continue;
      items.push({
        id,
        parcelId: node.getAttribute('data-parcel-id') || '',
        top: r.top,
        bottom: r.bottom
      });
    }

    const landHeaderRects = [];
    if (listTab === 'lands') {
      const headers = el.querySelectorAll('.mobile-land-card-head');
      for (const hdr of headers) {
        const r = typeof hdr.getBoundingClientRect === 'function' ? hdr.getBoundingClientRect() : null;
        if (!r || r.height <= 0) continue;
        landHeaderRects.push({ top: r.top, bottom: r.bottom });
      }
    }

    const spotlight = resolveScrollSpotlightState({
      scrollTop: el.scrollTop,
      containerTop,
      containerHeight,
      listTab,
      items,
      landHeaderRects
    });

    // Guard smooth programmatic scroll-to-center so intermediate cards gliding past the center
    // never steal focus before the tapped target settles (manual touch/wheel immediately clears lock).
    const lock = programmaticScrollLockRef.current;
    if (lock) {
      if (Date.now() >= lock.untilMs || spotlight.focusedSculptureId === lock.sculptureId) {
        programmaticScrollLockRef.current = null;
      } else {
        const nextReturnPill = shouldShowReturnToAllObjectsPill({
          scrollTop: el.scrollTop,
          focusedSculptureId: scrollFocusedSculptureIdRef.current
        });
        setShowReturnAllPill((prev) => (prev === nextReturnPill ? prev : nextReturnPill));
        return;
      }
    }

    const prevId = scrollFocusedSculptureIdRef.current;
    const nextId = spotlight.focusedSculptureId;
    if (nextId !== prevId) {
      if (nextId) {
        if (!prevId) {
          landBeforeScrollFocusRef.current =
            effectiveSelectedParcelIdRef.current || focusedLandIdRef.current || '';
        }
        scrollFocusedSculptureIdRef.current = nextId;
        setScrollFocusedSculptureId(nextId);
        setScrollFocusTick((t) => t + 1);
        userDraggedMapRef.current = false;
        if (
          spotlight.focusedParcelId &&
          spotlight.focusedParcelId !== effectiveSelectedParcelIdRef.current
        ) {
          setLocalSelectedParcelId(spotlight.focusedParcelId);
        }
      } else if (prevId) {
        scrollFocusedSculptureIdRef.current = '';
        setScrollFocusedSculptureId('');
        const prevPid = landBeforeScrollFocusRef.current;
        landBeforeScrollFocusRef.current = '';
        if (
          prevPid &&
          (displayedLandsRef.current || []).some((l) => l?.parcelId === prevPid) &&
          prevPid !== effectiveSelectedParcelIdRef.current
        ) {
          setLocalSelectedParcelId(prevPid);
        }
        userDraggedMapRef.current = false;
        setLocalFocusTick((t) => t + 1);
      }
    }

    const nextReturnPill = shouldShowReturnToAllObjectsPill({
      scrollTop: el.scrollTop,
      focusedSculptureId: scrollFocusedSculptureIdRef.current
    });
    setShowReturnAllPill((prev) => (prev === nextReturnPill ? prev : nextReturnPill));
  }, [isFullMap, listTab, mapDimensionMode]);

  const handleReleaseProgrammaticScrollLock = useCallback(() => {
    programmaticScrollLockRef.current = null;
  }, []);

  const handleObjectCardActivate = useCallback(
    (sc, land, cardEl = null) => {
      if (!sc?.id) return;
      const action = resolveObjectCardTapAction({
        sculptureId: sc.id,
        scrollFocusedSculptureId: scrollFocusedSculptureIdRef.current
      });
      if (action === 'focus-preview' && mapDimensionMode === '3d') {
        const scId = String(sc.id);
        const targetParcelId = String(land?.parcelId || sc.parcelId || '');
        if (!scrollFocusedSculptureIdRef.current) {
          landBeforeScrollFocusRef.current =
            effectiveSelectedParcelIdRef.current || focusedLandIdRef.current || '';
        }
        scrollFocusedSculptureIdRef.current = scId;
        setScrollFocusedSculptureId(scId);
        setScrollFocusTick((t) => t + 1);
        userDraggedMapRef.current = false;
        if (targetParcelId && targetParcelId !== effectiveSelectedParcelIdRef.current) {
          setLocalSelectedParcelId(targetParcelId);
        }
        programmaticScrollLockRef.current = { sculptureId: scId, untilMs: Date.now() + 450 };

        const el = mapListScrollRef.current;
        if (el && cardEl && typeof cardEl.getBoundingClientRect === 'function') {
          const cRect =
            typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
          const iRect = cardEl.getBoundingClientRect();
          const cHeight = Number(el.clientHeight || cRect?.height || 0);
          const maxScrollTop = Math.max(0, Number(el.scrollHeight || 0) - cHeight);
          if (cHeight > 0 && iRect.height > 0) {
            const targetTop = computeCenteredCardScrollTop({
              containerScrollTop: el.scrollTop,
              containerTop: Number(cRect?.top || 0),
              containerHeight: cHeight,
              itemTop: iRect.top,
              itemHeight: iRect.height,
              maxScrollTop
            });
            if (typeof el.scrollTo === 'function') {
              el.scrollTo({ top: targetTop, behavior: 'smooth' });
            } else {
              el.scrollTop = targetTop;
            }
            const nextReturnPill = shouldShowReturnToAllObjectsPill({
              scrollTop: targetTop,
              focusedSculptureId: scId
            });
            setShowReturnAllPill(nextReturnPill);
          }
        }
        return;
      }
      if (land?.parcelId) markLandSeenById(land.parcelId);
      onSelectSculpture?.(sc);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapDimensionMode, onSelectSculpture]
  );

  const returnAllLandName = useMemo(() => {
    const savedId = scrollFocusedSculptureId ? landBeforeScrollFocusRef.current : '';
    if (savedId) {
      const savedLand = (displayedLands || []).find((l) => l?.parcelId === savedId);
      if (savedLand?.displayName) return savedLand.displayName;
    }
    return focusedLand?.displayName || '';
  }, [displayedLands, focusedLand, scrollFocusedSculptureId]);

  const handleMapListScroll = useCallback(() => {
    evaluateListScrollSpotlight();
  }, [evaluateListScrollSpotlight]);

  useEffect(() => {
    clearScrollObjectFocus({ scrollToTop: false, restoreLand: false });
    if (mapListScrollRef.current) {
      mapListScrollRef.current.scrollTop = 0;
    }
  }, [listTab, effectiveFilterMode, expiringOnly, isFullMap, mapDimensionMode, clearScrollObjectFocus]);

  useEffect(() => {
    const el = mapListScrollRef.current;
    if (!el || isFullMap) return;
    const nextFade = computeScrollEdgeFadeState({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    });
    setListScrollFade((prev) =>
      prev.canScrollUp === nextFade.canScrollUp && prev.canScrollDown === nextFade.canScrollDown
        ? prev
        : nextFade
    );
  }, [isFullMap, listTab, nearbyObjectsList.length, displayedLands.length, expandedLandIds]);

  function markLandSeenById(parcelId) {
    if (!parcelId || typeof onMarkLandSeen !== 'function') return;
    const match = displayedLands.find((l) => l.parcelId === parcelId);
    onMarkLandSeen(parcelId, Array.isArray(match?.sculptures) ? match.sculptures.length : null);
  }

  function toggleCardExpanded(parcelId) {
    if (!parcelId) return;
    setExpandedLandIds((prev) => {
      const opening = !prev[parcelId];
      if (opening) markLandSeenById(parcelId);
      return {
        ...prev,
        [parcelId]: opening
      };
    });
  }

  function handleClickLandRank(parcelId) {
    if (!parcelId) return;
    userDraggedMapRef.current = false;
    landBeforeScrollFocusRef.current = '';
    scrollFocusedSculptureIdRef.current = '';
    setScrollFocusedSculptureId('');
    markLandSeenById(parcelId);
    setLocalSelectedParcelId(parcelId);
    onSelectParcel?.(parcelId);
    setLocalFocusTick((t) => t + 1);
    setExpandedLandIds((prev) => ({ ...prev, [parcelId]: true }));
    setCollapsedLandIds((prev) => ({ ...prev, [parcelId]: false }));
  }

  function toggleLandSculptures(parcelId) {
    setCollapsedLandIds((prev) => ({
      ...prev,
      [parcelId]: !prev[parcelId]
    }));
  }

  function handleSelectParcelOnMap(parcel) {
    const pid = parcel?.parcelId || '';
    if (!pid) return;
    landBeforeScrollFocusRef.current = '';
    scrollFocusedSculptureIdRef.current = '';
    setScrollFocusedSculptureId('');
    markLandSeenById(pid);
    setLocalSelectedParcelId(pid);
    onSelectParcel?.(pid);
    setExpandedLandIds((prev) => ({ ...prev, [pid]: true }));
    setCollapsedLandIds((prev) => ({ ...prev, [pid]: false }));
    const node = cardRefs.current.get(pid);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function handleFocusLandOnMap(parcelId) {
    if (!parcelId) return;
    userDraggedMapRef.current = false;
    landBeforeScrollFocusRef.current = '';
    scrollFocusedSculptureIdRef.current = '';
    setScrollFocusedSculptureId('');
    if (mapListScrollRef.current && mapListScrollRef.current.scrollTop > 0) {
      if (typeof mapListScrollRef.current.scrollTo === 'function') {
        mapListScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        mapListScrollRef.current.scrollTop = 0;
      }
    }
    if (editingParcelId && editingParcelId !== parcelId && !renameSaving) {
      cancelInlineRename();
    }
    markLandSeenById(parcelId);
    setLocalSelectedParcelId(parcelId);
    onSelectParcel?.(parcelId);
    setLocalFocusTick((t) => t + 1);
  }

  const closeSearchPopup = () => {
    setSearchPopupOpen(false);
    setMobileSearchOpen(false);
    setActiveSearchIdx(-1);
  };

  useEffect(() => {
    if (!searchPopupOpen) return undefined;
    const focusTimer = setTimeout(() => {
      const el = mobileSearchInputRef.current;
      if (el && typeof el.focus === 'function') {
        el.focus();
        try {
          const len = el.value.length;
          el.setSelectionRange?.(len, len);
        } catch {
          // ignore on unsupported input types
        }
      }
    }, 10);
    const onDocPointerDown = (e) => {
      if (
        mobileSearchBoxRef.current?.contains(e.target) ||
        mobileSearchTriggerRef.current?.contains(e.target)
      ) {
        return;
      }
      setSearchPopupOpen(false);
      setMobileSearchOpen(false);
      setActiveSearchIdx(-1);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSearchPopupOpen(false);
        setMobileSearchOpen(false);
        setActiveSearchIdx(-1);
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [searchPopupOpen]);

  const mobileSearchContextRef = useRef({
    parcels: effectiveParcels,
    sculptures: effectiveSculptures,
    location,
    fallbackParcelCoords
  });
  mobileSearchContextRef.current = {
    parcels: effectiveParcels,
    sculptures: effectiveSculptures,
    location,
    fallbackParcelCoords
  };

  const quickSuggestLands = useMemo(() => {
    return (grouped.displayedLands || []).slice(0, 5).map((land) => {
      const creator = resolveLandCreatorInfo(land);
      const artCount = (land.sculptures || []).length;
      return {
        id: `quick-land-${land.parcelId}`,
        parcelId: land.parcelId,
        parcel: land,
        isVirtualLand: true,
        category: 'land',
        label: land.displayName || 'Land',
        ownerUsername: creator.ownerUsername,
        creatorHandle: creator.displayHandle,
        creatorAvatar: creator.avatarImage,
        isAiPlaced: creator.isAiPlaced,
        showAgentName: creator.showAgentName,
        agentName: creator.agentName,
        subtitle: [
          creator.displayHandle,
          isRecentMode && land.recentActivityLabel ? land.recentActivityLabel : '',
          land.distanceLabel ? `${land.distanceLabel} away` : '',
          `${artCount} ${artCount === 1 ? 'art' : 'arts'}`
        ]
          .filter(Boolean)
          .join(' · ')
      };
    });
  }, [grouped.displayedLands, isRecentMode]);

  const activeRegionMatch = useMemo(() => {
    if (!activeRegion) return null;
    const ctx = mobileSearchContextRef.current;
    return filterParcelsAndObjectsInRegion({
      parcels: mapParcels?.length ? mapParcels : ctx?.parcels || [],
      sculptures: displayedMapSculptures?.length ? displayedMapSculptures : ctx?.sculptures || [],
      region: activeRegion,
      maxFeaturedLands: 12,
      maxObjectsPerLand: 3
    });
  }, [activeRegion, mapParcels, displayedMapSculptures]);

  useEffect(() => {
    if (!activeRegion || initialRegionAppliedRef.current) return;
    if (!readInitialRegionDeepLink()) {
      initialRegionAppliedRef.current = true;
      return;
    }
    initialRegionAppliedRef.current = true;
    skipNextMobileAutoSearchRef.current = true;
    setLocalFilterMode('all');
    setAreaFilterMode?.('all');
    setMapDimensionMode('3d');
    const targetVp =
      activeRegionMatch && activeRegionMatch.totalLands > 0 && activeRegionMatch.fittedViewport
        ? activeRegionMatch.fittedViewport
        : activeRegion.viewport;
    setSearchFocusLocation({
      lat: activeRegion.lat,
      lng: activeRegion.lng,
      label: activeRegion.name,
      category: activeRegion.kind || 'city',
      viewport: targetVp || null,
      ts: Date.now()
    });
  }, [activeRegion, activeRegionMatch, setAreaFilterMode]);

  async function handleShareMobileLocation(rawItem) {
    if (!rawItem) return;
    let item = rawItem;
    if (
      (item.requiresResolve || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lng))) &&
      item.placeId
    ) {
      setMobileSearchBusy(true);
      try {
        const bias = sharedFullViewportRef.current || location || fallbackParcelCoords || null;
        const resolved = await api.resolvePlace(item.placeId, bias);
        if (resolved?.result) item = { ...item, ...resolved.result };
      } catch (err) {
        setMobileSearchError(err?.message || 'Could not load place coordinates.');
        return;
      } finally {
        setMobileSearchBusy(false);
      }
    }
    const ctx = mobileSearchContextRef.current;
    const built = buildRegionShareHubPayload(item, ctx.parcels || [], ctx.sculptures || []);
    if (!built?.payload) return;
    setActiveRegion(built.spec);
    syncRegionUrlParams(built.spec);
    setSearchPopupOpen(false);
    setMobileSearchOpen(false);
    setMapDimensionMode('3d');
    setLocalFilterMode('all');
    setAreaFilterMode?.('all');
    const targetVp = built.match.totalLands > 0 ? built.match.fittedViewport : built.spec.viewport;
    setSearchFocusLocation({
      lat: built.spec.lat,
      lng: built.spec.lng,
      label: built.spec.name,
      category: built.spec.kind,
      viewport: targetVp || null,
      ts: Date.now()
    });
    openShareHub(built.payload);
  }

  useEffect(() => {
    if (skipNextMobileAutoSearchRef.current) {
      skipNextMobileAutoSearchRef.current = false;
      return undefined;
    }
    const q = mobileSearchQuery.trim();
    setActiveSearchIdx(-1);
    if (q.length === 0) {
      setMobileSearchResults((prev) => (prev.length ? [] : prev));
      setMobileSearchError((prev) => (prev ? '' : prev));
      setMobileSearchBusy(false);
      setMobileSearchOpen(searchPopupOpen);
      return undefined;
    }
    const ctx = mobileSearchContextRef.current;
    const bias = sharedFullViewportRef.current || ctx.location || ctx.fallbackParcelCoords || null;
    const curParcels = ctx.parcels || [];
    const curSculptures = ctx.sculptures || [];
    const localLands = matchVirtualLandsLocally(curParcels, {
      query: q,
      sculptures: curSculptures,
      bias,
      limit: 4
    });
    const localArts = matchSculpturesLocally(curSculptures, {
      query: q,
      parcels: curParcels,
      bias,
      limit: 3
    });
    const localRegions = buildLocalRegionSearchCandidates(curParcels, curSculptures, {
      query: q,
      bias,
      limit: 3
    });
    const mergeOpts = { query: q, localRegions, parcels: curParcels, sculptures: curSculptures };
    const instantLocal = mergeLandAndLocationResults(localLands, [], 7, localArts, mergeOpts);
    if (instantLocal.length > 0) {
      setMobileSearchResults(instantLocal);
      setMobileSearchOpen(true);
      setMobileSearchError('');
    } else if (q.length < 2) {
      setMobileSearchResults([]);
      setMobileSearchError('');
      setMobileSearchOpen(true);
    }
    if (q.length < 2) {
      setMobileSearchBusy(false);
      return undefined;
    }
    const timer = setTimeout(async () => {
      const seq = ++mobileSearchSeqRef.current;
      setMobileSearchBusy(true);
      setMobileSearchError('');
      try {
        const res = await api.searchLocations(q, bias, 7);
        if (seq !== mobileSearchSeqRef.current) return;
        const merged = mergeLandAndLocationResults(localLands, res?.results || [], 7, localArts, mergeOpts);
        setMobileSearchResults(merged);
        setMobileSearchOpen(true);
        if (merged.length === 0) {
          setMobileSearchError('No matching land, city, county, state, art, or place found.');
        }
      } catch (err) {
        if (seq !== mobileSearchSeqRef.current) return;
        if (instantLocal.length === 0) {
          setMobileSearchError(err?.message || 'Search unavailable.');
        }
      } finally {
        if (seq === mobileSearchSeqRef.current) setMobileSearchBusy(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [mobileSearchQuery, searchPopupOpen]);

  const displayedSearchSuggestions = useMemo(() => {
    const q = mobileSearchQuery.trim();
    if (!q) return quickSuggestLands;
    return mobileSearchResults;
  }, [mobileSearchQuery, quickSuggestLands, mobileSearchResults]);

  async function handleSelectMobileSearchResult(rawItem) {
    if (!rawItem) return;
    let item = rawItem;
    if (
      (item.requiresResolve || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lng))) &&
      item.placeId
    ) {
      setMobileSearchBusy(true);
      try {
        const bias = sharedFullViewportRef.current || location || fallbackParcelCoords || null;
        const resolved = await api.resolvePlace(item.placeId, bias);
        if (resolved?.result) item = { ...item, ...resolved.result };
      } catch (err) {
        setMobileSearchError(err?.message || 'Could not load place coordinates.');
        setMobileSearchBusy(false);
        return;
      } finally {
        setMobileSearchBusy(false);
      }
    }

    skipNextMobileAutoSearchRef.current = true;
    setSearchPopupOpen(false);
    setMobileSearchOpen(false);
    setActiveSearchIdx(-1);
    setMobileSearchError('');

    if (item.isSculpture || item.category === 'art') {
      const pid = String(item.parcelId || '').toUpperCase();
      const sid = String(item.sculptureId || item.sculpture?.id || '').trim();
      const matchedSc =
        item.sculpture ||
        (effectiveSculptures || []).find((s) => String(s?.id || '') === sid) ||
        null;
      setMobileSearchQuery('');
      setMobileSearchResults([]);
      if (pid) {
        if (
          effectiveFilterMode === 'nearby' &&
          !(grouped.nearbyLands || []).some(
            (l) => String(l?.parcelId || '').toUpperCase() === pid
          )
        ) {
          setLocalFilterMode('all');
          setAreaFilterMode?.('all');
        }
        handleFocusLandOnMap(pid);
      }
      if (matchedSc && typeof onSelectSculpture === 'function') {
        onSelectSculpture(matchedSc);
      }
      return;
    }

    if (item.isVirtualLand || item.category === 'land') {
      const pid = String(item.parcelId || '').toUpperCase();
      setMobileSearchQuery('');
      setMobileSearchResults([]);
      if (pid) {
        if (
          effectiveFilterMode === 'nearby' &&
          !(grouped.nearbyLands || []).some(
            (l) => String(l?.parcelId || '').toUpperCase() === pid
          )
        ) {
          setLocalFilterMode('all');
          setAreaFilterMode?.('all');
        }
        handleFocusLandOnMap(pid);
        return;
      }
    }

    if (Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng))) {
      const targetLat = Number(item.lat);
      const targetLng = Number(item.lng);
      userDraggedMapRef.current = true;
      if (
        shouldAutoSwitchNearbyToAll({
          filterMode: effectiveFilterMode,
          viewport: { lat: targetLat, lng: targetLng, userInitiated: true },
          userLocation: location,
          anchorLocation: fallbackParcelCoords,
          radiusMeters: 5000
        })
      ) {
        setLocalSelectedParcelId('');
        setLocalFilterMode('all');
        setAreaFilterMode?.('all');
      }
      const ctx = mobileSearchContextRef.current;
      const spec = normalizeRegionSpec({
        ...item,
        name: item.displayTitle || buildRegionDisplayTitle(item) || item.label || ''
      });
      const regionMatch = spec
        ? filterParcelsAndObjectsInRegion({
            parcels: ctx.parcels || [],
            sculptures: ctx.sculptures || [],
            region: spec,
            maxFeaturedLands: 12,
            maxObjectsPerLand: 3
          })
        : null;
      if (spec) {
        setActiveRegion(spec);
        setRegionLinkCopied(false);
        syncRegionUrlParams(spec);
        setMapDimensionMode('3d');
      }
      setMobileSearchQuery(spec?.name || item.label || '');
      setMobileSearchResults([]);
      setSearchFocusLocation({
        lat: targetLat,
        lng: targetLng,
        label: spec?.name || item.label || '',
        category: spec?.kind || item.category || 'address',
        viewport:
          (regionMatch && regionMatch.totalLands > 0 ? regionMatch.fittedViewport : spec?.viewport) ||
          item.viewport ||
          null,
        ts: Date.now()
      });
    }
  }

  function handleMobileSearchKeyDown(e) {
    if (e.key === 'ArrowDown') {
      if (displayedSearchSuggestions.length === 0) return;
      e.preventDefault();
      setActiveSearchIdx((prev) => (prev + 1) % displayedSearchSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      if (displayedSearchSuggestions.length === 0) return;
      e.preventDefault();
      setActiveSearchIdx((prev) =>
        prev <= 0 ? displayedSearchSuggestions.length - 1 : prev - 1
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target =
        activeSearchIdx >= 0 && activeSearchIdx < displayedSearchSuggestions.length
          ? displayedSearchSuggestions[activeSearchIdx]
          : displayedSearchSuggestions[0] || null;
      if (target) {
        handleSelectMobileSearchResult(target);
      } else {
        closeSearchPopup();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearchPopup();
    }
  }

  function handleActivateLandName(parcelId) {
    if (!parcelId) return;
    const wasSelected =
      Boolean(effectiveSelectedParcelId) &&
      String(effectiveSelectedParcelId).toUpperCase() === String(parcelId).toUpperCase();
    handleFocusLandOnMap(parcelId);
    if (wasSelected) {
      setExpandedLandIds((prev) => ({ ...prev, [parcelId]: true }));
      setCollapsedLandIds((prev) => ({ ...prev, [parcelId]: false }));
    }
  }

  function handleCardBlankAreaClick(e, parcelId) {
    if (!parcelId) return;
    // Preserve clicks on buttons, links, rename inputs/forms, and nested sculpture items
    const interactive = e.target?.closest?.(
      'button, a, input, textarea, select, form, [role="button"]'
    );
    if (interactive) return;
    const selection = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (selection && String(selection).trim().length > 0) return;
    handleFocusLandOnMap(parcelId);
  }

  async function handleCopyLandShare(land) {
    const shareUrl =
      buildLandOgShareUrl({
        parcelId: land.parcelId,
        customName: land.customName || '',
        landName: land.displayName || ''
      }) ||
      buildParcelShareUrl({
        origin: typeof window !== 'undefined' ? window.location.origin : '',
        pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
        parcelId: land.parcelId,
        customName: land.customName || '',
        compact: true
      });
    const opened = openShareHub({
      kind: 'land',
      parcelId: land.parcelId,
      title: land.displayName || land.customName || land.parcelId,
      landName: land.displayName || land.customName || '',
      shareUrl
    });
    if (opened) return true;
    const ok = await copyToClipboard(shareUrl);
    onShowHint?.(ok ? `Copied share link for ${land.displayName}!` : 'Copy unavailable');
    return ok;
  }

  function startInlineRename(land) {
    if (!land?.parcelId || renameSaving) return;
    setEditingParcelId(land.parcelId);
    setRenameDraft(String(land.customName || ''));
    setRenameError('');
  }

  function cancelInlineRename() {
    if (renameSaving) return;
    setEditingParcelId('');
    setRenameDraft('');
    setRenameError('');
  }

  async function submitInlineRename(e, land) {
    e.preventDefault();
    if (!land?.parcelId || renameSaving) return;
    const nextName = String(renameDraft || '').trim().replace(/[\r\n]+/g, ' ').slice(0, 48);
    if (nextName === String(land.customName || '').trim()) {
      setEditingParcelId('');
      setRenameError('');
      return;
    }
    setRenameSaving(true);
    setRenameError('');
    try {
      if (typeof onRenameLand === 'function') {
        await onRenameLand(land, nextName);
      } else {
        await api.updateLandParcel(land.parcelId, { customName: nextName });
      }
      setRenamedNames((prev) => ({ ...prev, [land.parcelId]: nextName }));
      setEditingParcelId('');
      setRenameDraft('');
      onShowHint?.(
        nextName ? `Renamed land to "${nextName}"!` : 'Updated land name'
      );
    } catch (err) {
      setRenameError(err?.message || 'Could not rename land');
    } finally {
      setRenameSaving(false);
    }
  }

  function toggleFullMap() {
    setMapHeightMode((prev) => (prev === 'fullscreen' ? 'compact' : 'fullscreen'));
  }

  // Pressing Esc while in full-screen map cleanly exits back to split list + map
  useEffect(() => {
    if (!isFullMap || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.defaultPrevented || e.key !== 'Escape') return;
      if (typeof document !== 'undefined' && document.querySelector('[data-info-tip-mode]')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setMapHeightMode('compact');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullMap]);

  const focusedLandOwned = focusedLand
    ? isLandOwnedByUser(focusedLand, { user, ownedParcelIds })
    : false;
  const focusedLandTheme = focusedLand ? resolveLandColorTheme(focusedLand) : null;
  const focusedLandCanSearchAdd = Boolean(
    focusedLand &&
      onOpenSearchAdd &&
      (focusedLandOwned || isLandPubliclyAddable(focusedLand))
  );

  const handleOpenSearchAddForParcel = (parcelOrId) => {
    if (typeof onOpenSearchAdd !== 'function') return;
    const target =
      typeof parcelOrId === 'string'
        ? displayedLands.find((l) => l.parcelId === parcelOrId) || { parcelId: parcelOrId }
        : parcelOrId;
    if (!target?.parcelId) return;
    markLandSeenById(target.parcelId);
    onOpenSearchAdd(target);
  };

  const handleBrowseBusyLandObjects = useCallback(
    (parcel) => {
      const pid = String(
        parcel?.parcelId || effectiveSelectedParcelId || focusedLand?.parcelId || ''
      ).trim();
      const wasFullMap = isFullMap;
      if (wasFullMap) {
        setMapHeightMode('compact');
      }
      const scheduleAfterRender = (fn) => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (wasFullMap) {
              requestAnimationFrame(() => fn());
            } else {
              fn();
            }
          });
        } else {
          fn();
        }
      };

      if (listTab === 'objects') {
        scheduleAfterRender(() => {
          const el = mapListScrollRef.current;
          if (!el) return;
          const allCards = Array.from(el.querySelectorAll('[data-testid="nearby-object-item"]'));
          const targetCard =
            (pid && allCards.find((node) => node.getAttribute('data-parcel-id') === pid)) ||
            allCards[0] ||
            null;
          if (targetCard && typeof targetCard.getBoundingClientRect === 'function') {
            const cRect =
              typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
            const iRect = targetCard.getBoundingClientRect();
            const cHeight = Number(el.clientHeight || cRect?.height || 0);
            const maxScrollTop = Math.max(0, Number(el.scrollHeight || 0) - cHeight);
            if (cHeight > 0 && iRect.height > 0) {
              const targetTop = Math.max(
                48,
                computeCenteredCardScrollTop({
                  containerScrollTop: el.scrollTop,
                  containerTop: Number(cRect?.top || 0),
                  containerHeight: cHeight,
                  itemTop: iRect.top,
                  itemHeight: iRect.height,
                  maxScrollTop
                })
              );
              if (typeof el.scrollTo === 'function') {
                el.scrollTo({ top: targetTop, behavior: 'smooth' });
              } else {
                el.scrollTop = targetTop;
              }
              return;
            }
          }
          if (typeof el.scrollTo === 'function') {
            el.scrollTo({ top: 64, behavior: 'smooth' });
          } else {
            el.scrollTop = 64;
          }
        });
        return;
      }

      if (pid && displayedLands.some((l) => l.parcelId === pid)) {
        setExpandedLandIds((prev) => ({ ...prev, [pid]: true }));
        setCollapsedLandIds((prev) => ({ ...prev, [pid]: false }));
        scheduleAfterRender(() => {
          const landNode = cardRefs.current.get(pid);
          const firstArt =
            landNode?.querySelector?.('[data-testid="land-sculpture-item"]') || landNode || null;
          if (firstArt && typeof firstArt.scrollIntoView === 'function') {
            firstArt.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
      } else {
        setListTab('objects');
      }
    },
    [displayedLands, effectiveSelectedParcelId, focusedLand?.parcelId, isFullMap, listTab]
  );

  const recentSubtitleNote = useMemo(() => {
    if (!isRecentMode) return '';
    if (grouped.recentTodayCount > 0) {
      return `Newest first · ${grouped.recentTodayCount} today`;
    }
    if (grouped.recentWeekCount > 0) {
      return `Newest first · ${grouped.recentWeekCount} this week`;
    }
    return 'Newest first';
  }, [isRecentMode, grouped.recentTodayCount, grouped.recentWeekCount]);

  return (
    <div
      className={`mobile-map-overlay ${isFullMap ? 'is-fullscreen-mode' : ''}`.trim()}
      data-testid="mobile-map-overlay"
      data-map-fullscreen={isFullMap ? 'true' : 'false'}
      data-filter-mode={effectiveFilterMode}
      data-expiring-filter={expiringOnly ? 'true' : 'false'}
      role="dialog"
      aria-label="Nearest Lands and Sculptures Map"
    >
      {isFullMap ? (
        <div className="mobile-map-fullscreen-topbar" data-testid="mobile-map-fullscreen-topbar">
          <div className="mobile-map-segmented" role="group" aria-label="Land filter">
            <button
              type="button"
              className={`btn btn-xs ${effectiveFilterMode === 'nearby' ? 'btn-primary' : ''}`}
              data-testid="mobile-map-filter-nearby-btn"
              aria-pressed={effectiveFilterMode === 'nearby'}
              onClick={() => handleChangeFilterMode('nearby')}
            >
              Nearest
            </button>
            <button
              type="button"
              className={`btn btn-xs ${effectiveFilterMode === 'all' ? 'btn-primary' : ''}`}
              data-testid="mobile-map-filter-all-btn"
              aria-pressed={effectiveFilterMode === 'all'}
              onClick={() => handleChangeFilterMode('all')}
            >
              All
            </button>
            <button
              type="button"
              className={`btn btn-xs ${effectiveFilterMode === 'recent' ? 'btn-primary' : ''}`}
              data-testid="mobile-map-filter-recent-btn"
              aria-pressed={effectiveFilterMode === 'recent'}
              onClick={() => handleChangeFilterMode('recent')}
            >
              Recent
            </button>
          </div>
          <div className="mobile-map-header-actions">
            {(grouped.expiringCount > 0 || expiringOnly) && (
              <button
                type="button"
                className={`badge gold mobile-expiring-filter-btn ${expiringOnly ? 'is-active' : ''}`.trim()}
                data-testid="mobile-map-fullscreen-expiring-filter-btn"
                aria-pressed={expiringOnly}
                title={
                  expiringOnly
                    ? 'Showing only lands needing human art — tap to show all lands'
                    : 'Filter map to only lands needing human art'
                }
                onClick={() => setExpiringOnly((prev) => !prev)}
              >
                <XeroIcon emoji="⏳" size={11} /> {grouped.expiringCount}
                {expiringOnly && <span className="mobile-expiring-filter-clear" aria-hidden="true">✕</span>}
              </button>
            )}
            <button
              ref={mobileSearchTriggerRef}
              type="button"
              className={`btn btn-sm mobile-map-search-trigger-btn ${
                searchPopupOpen || mobileSearchQuery.trim() ? 'is-active' : ''
              }`.trim()}
              data-testid="mobile-map-search-trigger-btn"
              aria-label="Search lands, owners, or places"
              aria-expanded={searchPopupOpen}
              aria-haspopup="dialog"
              title={
                mobileSearchQuery.trim()
                  ? `Searching "${mobileSearchQuery.trim()}" — tap to edit`
                  : 'Search lands, @owners, or places'
              }
              onClick={() => setSearchPopupOpen((prev) => !prev)}
            >
              <XeroIcon emoji="🔍" size={14} />
              {mobileSearchQuery.trim() && (
                <span className="mobile-map-search-active-dot" aria-hidden="true" />
              )}
            </button>
            <GlobalNotificationBell compact testId="mobile-map-notif-bell-btn" />
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClose}
              aria-label="Close map"
              title="Close"
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mobile-map-header">
            <div className="mobile-map-title-group">
              <XeroIcon
                emoji={listTab === 'objects' ? '🧊' : isRecentMode ? '🕒' : '🗺️'}
                size={20}
              />
              <div className="mobile-map-title">
                {isRecentMode
                  ? listTab === 'objects'
                    ? 'Recent Objects'
                    : 'Recent Lands'
                  : listTab === 'objects'
                  ? 'Nearby Objects'
                  : 'Nearest Lands'}
              </div>
            </div>
            <div className="mobile-map-header-actions">
              {(typeof onEnterVehicleAr === 'function' || vehicleArMode) && (
                <button
                  type="button"
                  className={`btn btn-sm mobile-map-vehicle-ar-btn ${
                    vehicleArMode ? 'is-active' : ''
                  }`.trim()}
                  data-testid="mobile-map-header-vehicle-ar-btn"
                  aria-label={
                    vehicleArMode
                      ? 'Return to Live Vehicle AR HD viewer'
                      : 'Enter Live Vehicle AR HD viewer'
                  }
                  title={
                    vehicleArMode
                      ? 'Live Vehicle AR active — tap to return to HD viewer'
                      : 'Switch to Live Vehicle AR HD passenger viewer'
                  }
                  onClick={() => {
                    if (vehicleArMode) {
                      onClose?.();
                    } else {
                      onEnterVehicleAr?.();
                    }
                  }}
                >
                  <XeroIcon emoji="🚗" size={14} />
                  <span className="mobile-map-vehicle-ar-label">
                    {vehicleArMode ? 'HD AR' : 'Vehicle'}
                  </span>
                </button>
              )}
              <button
                ref={mobileSearchTriggerRef}
                type="button"
                className={`btn btn-sm mobile-map-search-trigger-btn ${
                  searchPopupOpen || mobileSearchQuery.trim() ? 'is-active' : ''
                }`.trim()}
                data-testid="mobile-map-search-trigger-btn"
                aria-label="Search lands, owners, or places"
                aria-expanded={searchPopupOpen}
                aria-haspopup="dialog"
                title={
                  mobileSearchQuery.trim()
                    ? `Searching "${mobileSearchQuery.trim()}" — tap to edit`
                    : 'Search lands, @owners, or places'
                }
                onClick={() => setSearchPopupOpen((prev) => !prev)}
              >
                <XeroIcon emoji="🔍" size={14} />
                {mobileSearchQuery.trim() && (
                  <span className="mobile-map-search-active-dot" aria-hidden="true" />
                )}
              </button>
              <GlobalNotificationBell compact testId="mobile-map-notif-bell-btn" />
              <button
                type="button"
                className="btn btn-sm"
                onClick={onClose}
                aria-label="Close map"
                title="Close"
              >
                <XeroIcon emoji="❌" size={14} />
              </button>
            </div>
          </div>

          {showFallbackBanner && (
            <div
              className="mobile-map-calibration-banner"
              data-testid="mobile-map-calibration-banner"
              data-reason={vehicleArMode ? 'vehicle_ar_mode' : fallbackReason}
              role="status"
            >
              <div className="mobile-map-calibration-banner-copy">
                <XeroIcon
                  emoji={
                    vehicleArMode
                      ? '🚗'
                      : fallbackReason === 'moving_too_fast'
                      ? '🚗'
                      : fallbackReason === 'too_dark'
                      ? '🌙'
                      : '📡'
                  }
                  size={14}
                />
                <span>
                  {vehicleArMode
                    ? 'Live Vehicle AR · Browse the latest nearby lands & items around you, or tap any land to visit in HD AR.'
                    : fallbackReason === 'moving_too_fast'
                    ? 'Moving in a vehicle — art placement is paused. Switch to Live Vehicle AR to spot lands in HD, or browse nearby below.'
                    : fallbackReason === 'too_dark'
                    ? 'Night view detected (too dark) — tap any available existing land to place 3D objects now. Making art as a new land waits until daytime when well lit.'
                    : 'Calibration paused here — browse nearby objects below, or retry calibration anytime.'}
                </span>
              </div>
              <div className="mobile-map-calibration-banner-actions">
                {vehicleArMode ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="mobile-map-return-vehicle-ar-btn"
                      onClick={() => onClose?.()}
                    >
                      Back to Vehicle AR
                    </button>
                    {typeof onExitVehicleAr === 'function' && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        data-testid="mobile-map-exit-vehicle-ar-btn"
                        onClick={() => onExitVehicleAr()}
                      >
                        Exit Vehicle Mode
                      </button>
                    )}
                  </>
                ) : fallbackReason === 'moving_too_fast' ? (
                  <>
                    {typeof onEnterVehicleAr === 'function' && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="mobile-map-enter-vehicle-ar-btn"
                        onClick={() => onEnterVehicleAr()}
                      >
                        <XeroIcon emoji="🚗" size={12} /> Live Vehicle AR
                      </button>
                    )}
                    <button
                      type="button"
                      className={typeof onEnterVehicleAr === 'function' ? 'btn btn-xs' : 'btn btn-xs btn-primary'}
                      data-testid="mobile-map-speed-back-btn"
                      onClick={() => {
                        setBannerDismissed(true);
                        onDismissFallbackBanner?.();
                        onClose?.();
                      }}
                    >
                      Back to AR
                    </button>
                  </>
                ) : (
                  onRetryCalibration && (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="mobile-map-retry-calibration-btn"
                      onClick={() => onRetryCalibration()}
                    >
                      <XeroIcon emoji="🔄" size={11} />{' '}
                      {fallbackReason === 'too_dark' ? 'Try in Daytime' : 'Retry Calibration'}
                    </button>
                  )
                )}
                {!vehicleArMode && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    aria-label="Dismiss calibration notice"
                    onClick={() => {
                      setBannerDismissed(true);
                      onDismissFallbackBanner?.();
                    }}
                  >
                    <XeroIcon emoji="❌" size={11} />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="mobile-map-controls">
            <div className="mobile-map-segmented" role="group" aria-label="Land filter">
              <button
                type="button"
                className={`btn btn-xs ${effectiveFilterMode === 'nearby' ? 'btn-primary' : ''}`}
                data-testid="mobile-map-filter-nearby-btn"
                aria-pressed={effectiveFilterMode === 'nearby'}
                onClick={() => handleChangeFilterMode('nearby')}
              >
                Nearest
              </button>
              <button
                type="button"
                className={`btn btn-xs ${effectiveFilterMode === 'all' ? 'btn-primary' : ''}`}
                data-testid="mobile-map-filter-all-btn"
                aria-pressed={effectiveFilterMode === 'all'}
                onClick={() => handleChangeFilterMode('all')}
              >
                All
              </button>
              <button
                type="button"
                className={`btn btn-xs ${effectiveFilterMode === 'recent' ? 'btn-primary' : ''}`}
                data-testid="mobile-map-filter-recent-btn"
                aria-pressed={effectiveFilterMode === 'recent'}
                onClick={() => handleChangeFilterMode('recent')}
              >
                Recent
              </button>
            </div>
          </div>
        </>
      )}

      {searchPopupOpen && (
        <>
          <div
            className="mobile-map-search-backdrop"
            data-testid="mobile-map-search-backdrop"
            aria-hidden="true"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              closeSearchPopup();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              closeSearchPopup();
            }}
          />
          <div
            ref={mobileSearchBoxRef}
            className="mobile-map-search-popover"
            data-testid="mobile-map-search-popover"
            role="dialog"
            aria-label="Search lands, owners, or places"
          >
            <div className="mobile-map-search-row">
              <span className="mobile-map-search-leading-icon" aria-hidden="true">
                <XeroIcon emoji="🔍" size={14} />
              </span>
              <input
                ref={mobileSearchInputRef}
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="input mobile-map-search-input"
                data-testid="mobile-map-search-input"
                placeholder="Search lands, @owners, or places…"
                aria-label="Search lands or map locations"
                aria-autocomplete="list"
                aria-expanded={mobileSearchOpen && displayedSearchSuggestions.length > 0}
                value={mobileSearchQuery}
                onFocus={() => setMobileSearchOpen(true)}
                onKeyDown={handleMobileSearchKeyDown}
                onChange={(e) => setMobileSearchQuery(e.target.value)}
              />
              {mobileSearchBusy && (
                <span className="mono mobile-map-search-busy" aria-live="polite">
                  …
                </span>
              )}
              {mobileSearchQuery && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs mobile-map-search-clear-btn"
                  data-testid="mobile-map-search-clear-btn"
                  aria-label="Clear mobile map search"
                  onClick={() => {
                    setMobileSearchQuery('');
                    setMobileSearchResults([]);
                    setMobileSearchError('');
                    setActiveSearchIdx(-1);
                    mobileSearchInputRef.current?.focus?.();
                  }}
                >
                  ✕
                </button>
              )}
            </div>
            {mobileSearchError && <div className="map3d-search-error">{mobileSearchError}</div>}
            {mobileSearchOpen && displayedSearchSuggestions.length > 0 && (
              <div
                className="map3d-search-results mobile-map-search-results is-popover"
                role="listbox"
                aria-label="Mobile land and place search results"
              >
                {!mobileSearchQuery.trim() && (
                  <div className="mobile-map-search-section-label">
                    {isRecentMode ? 'Recent Lands' : 'Closest Lands'}
                  </div>
                )}
                {displayedSearchSuggestions.map((item, idx) => {
                  const isLand = Boolean(item.isVirtualLand || item.category === 'land');
                  const isArt = Boolean(!isLand && (item.isSculpture || item.category === 'art'));
                  const isArea = Boolean(!isLand && !isArt && (item.isRegion || isAreaSearchCategory(item.category)));
                  const canShareArea = isShareableLocationResult(item);
                  const isHighlighted = idx === activeSearchIdx;
                  const creator = isLand
                    ? resolveLandCreatorInfo(item)
                    : isArt
                    ? resolveSculptureCreatorInfo(item)
                    : null;
                  const metaSubtitle =
                    creator?.displayHandle
                      ? formatSearchItemMetaSubtitle(item.subtitle, creator.displayHandle)
                      : item.subtitle;
                  const areaCountLabel =
                    isArea && Number.isFinite(Number(item.landCount))
                      ? formatRegionCountsLabel(item.landCount, item.sculptureCount)
                      : '';
                  const badgeText = isLand
                    ? 'Land'
                    : isArt
                    ? 'Art'
                    : item.areaLabel || formatLocationCategoryBadge(item.category);
                  return (
                    <div
                      key={item.id}
                      className={`map3d-search-item-row ${
                        isLand ? 'is-land-result' : isArt ? 'is-art-result' : isArea ? 'is-area-result' : ''
                      } ${isHighlighted ? 'is-active' : ''}`.trim()}
                      onMouseEnter={() => setActiveSearchIdx(idx)}
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={isHighlighted}
                        data-search-kind={isLand ? 'land' : isArt ? 'art' : item.category || 'place'}
                        className={`map3d-search-item ${
                          isLand ? 'is-land-result' : isArt ? 'is-art-result' : isArea ? 'is-area-result' : ''
                        } ${isHighlighted ? 'is-active' : ''}`.trim()}
                        onClick={() => handleSelectMobileSearchResult(item)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5, textAlign: 'left' }}>
                            <XeroIcon emoji={isLand ? '🗺️' : isArt ? '🧊' : '📍'} size={12} />
                            <span>{item.label}</span>
                          </strong>
                          <span
                            className={`badge ${isLand ? 'gold' : isArt ? 'art-badge' : isArea ? 'region-badge' : 'teal'}`}
                            style={{ fontSize: 9.5, flexShrink: 0 }}
                          >
                            {badgeText}
                          </span>
                        </div>
                        {(creator?.displayHandle || metaSubtitle || areaCountLabel) && (
                          <span className="map3d-search-subrow is-compact">
                            {creator?.displayHandle && (
                              <UserHandleBadge
                                username={creator.ownerUsername}
                                avatarImage={creator.avatarImage}
                                isAiPlaced={creator.isAiPlaced}
                                showAgentName={creator.showAgentName}
                                agentName={creator.agentName}
                                showCollaboratorInfo={false}
                                size="xs"
                                className="map3d-search-creator-badge"
                              />
                            )}
                            {creator?.displayHandle && metaSubtitle && (
                              <span className="map3d-search-subsep" aria-hidden="true">·</span>
                            )}
                            {metaSubtitle && (
                              <span className="mono map3d-search-subtext">{metaSubtitle}</span>
                            )}
                            {areaCountLabel && (
                              <>
                                {metaSubtitle && (
                                  <span className="map3d-search-subsep" aria-hidden="true">·</span>
                                )}
                                <span
                                  className={`mono map3d-search-area-count ${
                                    Number(item.landCount) > 0 ? 'has-lands' : ''
                                  }`.trim()}
                                >
                                  {areaCountLabel}
                                </span>
                              </>
                            )}
                          </span>
                        )}
                      </button>
                      {canShareArea && (
                        <button
                          type="button"
                          className="map3d-search-share-btn"
                          aria-label={`Share isometric view of ${item.label}`}
                          title={`Share isometric region view for ${item.label}`}
                          onClick={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            handleShareMobileLocation(item);
                          }}
                        >
                          <ShareIcon size={13} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {activeRegion && activeRegionMatch && !searchPopupOpen && (
        <div
          className="mobile-active-region-banner"
          data-testid="mobile-active-region-banner"
          role="region"
          aria-label={`Selected area: ${activeRegion.name}`}
        >
          <div className="mobile-active-region-copy">
            <strong>{activeRegion.name}</strong>
            <span className="mono">
              {formatLocationCategoryBadge(activeRegion.kind)} ·{' '}
              {formatRegionCountsLabel(activeRegionMatch.totalLands, activeRegionMatch.totalArtworks)}
            </span>
          </div>
          <div className="mobile-active-region-actions">
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={() => handleShareMobileLocation(activeRegion)}
              aria-label={`Share ${activeRegion.name}`}
            >
              <ShareIcon size={12} /> Share
            </button>
            <button
              type="button"
              className={`btn btn-xs ${regionLinkCopied ? 'btn-primary is-copy-confirmed' : ''}`}
              onClick={async () => {
                const ctx = mobileSearchContextRef.current;
                const built = buildRegionShareHubPayload(activeRegion, ctx.parcels || [], ctx.sculptures || []);
                if (!built?.payload?.shareUrl) return;
                const ok = await copyToClipboard(built.payload.shareUrl);
                if (ok) {
                  recordSharedItem(built.payload, 'copy');
                  setRegionLinkCopied(true);
                  setTimeout(() => setRegionLinkCopied(false), 1600);
                }
              }}
            >
              {regionLinkCopied ? '✓' : 'Copy'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-label={`Clear selected area ${activeRegion.name}`}
              onClick={() => {
                setActiveRegion(null);
                syncRegionUrlParams(null);
                setMobileSearchQuery('');
              }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <div
        ref={mapCanvasRef}
        className={`mobile-map-canvas ${
          isFullMap ? 'is-fullscreen' : 'is-compact'
        }`}
        data-testid="mobile-map-canvas"
        data-map-expanded={isFullMap ? 'fullscreen' : 'compact'}
        data-focused-parcel-id={effectiveSelectedParcelId || ''}
        data-search-open={searchPopupOpen ? 'true' : 'false'}
      >
        {mapDimensionMode === '3d' ? (
          <MobileIsometricMap
            parcels={filteredMapLands}
            sculptures={mapDisplaySculptures}
            userLocation={location}
            selectedParcelId={effectiveSelectedParcelId}
            selectedSculptureId={scrollFocusedSculptureId || mapSelectedSculpture?.id || ''}
            isolateFocusedSculpture={Boolean(scrollFocusedSculptureId)}
            highlightLandShareButtons={Boolean(
              shareHighlightParcelId &&
                effectiveSelectedParcelId &&
                String(effectiveSelectedParcelId).trim().toUpperCase() ===
                  String(shareHighlightParcelId).trim().toUpperCase()
            )}
            focusParcelTick={focusParcelTick + localFocusTick}
            focusSculptureTick={scrollFocusTick}
            onResetObjectFocus={() =>
              clearScrollObjectFocus({ scrollToTop: true, restoreLand: true })
            }
            isFullExpanded={isFullMap}
            hideFloatingButtons={searchPopupOpen}
            initialView={
              isFullMap || userDraggedMapRef.current ? sharedFullViewportRef.current : null
            }
            searchFocusLocation={searchFocusLocation}
            onViewportChange={handleMapViewportChange}
            onToggle2D={() => setMapDimensionMode('2d')}
            onToggleFullMap={toggleFullMap}
            onSelectParcel={handleSelectParcelOnMap}
            onSelectLand={handleSelectParcelOnMap}
            onOpenLandPreview={onOpenLandPreview}
            onCopyLandShareLink={handleCopyLandShare}
            onOpenAddLandItem={onOpenSearchAdd ? handleOpenSearchAddForParcel : null}
            canAddToPrimaryLand={focusedLandCanSearchAdd}
            canChatOnPrimaryLand={focusedLandChatAccess.showChatIcon}
            onOpenLandChat={
              focusedLandChatAccess.showChatIcon && typeof onOpenLandChat === 'function'
                ? () => onOpenLandChat(focusedLand, focusedLandChatAccess.chatTarget)
                : null
            }
            onSelectSculpture={onSelectSculpture}
            onOpenSculptureView={onSelectSculpture}
            onApprovePendingPreview={
              typeof onApprovePending === 'function'
                ? (sc) => {
                    const reqObj =
                      sc?.pendingRequest ||
                      (pendingSignatures || []).find((r) => r?.id === sc?.pendingRequestId);
                    if (reqObj?.id) onApprovePending(reqObj);
                  }
                : null
            }
            onRejectPendingPreview={
              typeof onRejectPending === 'function'
                ? (sc) => {
                    const reqId = sc?.pendingRequest?.id || sc?.pendingRequestId || '';
                    if (reqId) onRejectPending(reqId);
                  }
                : null
            }
            pendingActionBusyId={pendingActionBusyId}
            pendingActionBusyType={pendingActionBusyType}
            pendingActionSlowId={pendingActionSlowId}
            showLabels={showMapLabels}
            onToggleLabels={setShowMapLabels}
            declutterBusyLabels
            onBrowseBusyLandObjects={handleBrowseBusyLandObjects}
          />
        ) : (
          <MapView
            sculptures={mapDisplaySculptures}
            parcels={filteredMapLands}
            userLocation={location}
            focusArea={effectiveFilterMode === 'nearby' && !grouped.autoFallbackToAll}
            areaRadiusMeters={5000}
            selectedSculptureId={mapSelectedSculpture?.id || ''}
            selectedParcelId={effectiveSelectedParcelId}
            focusParcelTick={focusParcelTick + localFocusTick}
            resetViewTick={mapResetViewTick}
            initialView={
              isFullMap || userDraggedMapRef.current ? sharedFullViewportRef.current : null
            }
            searchFocusLocation={searchFocusLocation}
            onViewportChange={handleMapViewportChange}
            config={config}
            compact
            showLabels={showMapLabels}
            onToggleLabels={setShowMapLabels}
            isFullExpanded={isFullMap}
            hideFloatingButtons={searchPopupOpen}
            onToggle3D={() => setMapDimensionMode('3d')}
            onToggleFullMap={toggleFullMap}
            onSelectSculpture={onSelectSculpture}
            onSelectParcel={handleSelectParcelOnMap}
            onOpenLandPreview={onOpenLandPreview}
            onAdd3DItemForParcel={onOpenSearchAdd ? handleOpenSearchAddForParcel : null}
          />
        )}
      </div>

      {isFullMap && focusedLand && (
        <div className="mobile-map-fullscreen-dock" data-testid="mobile-map-fullscreen-dock">
          <div className="mobile-map-fullscreen-dock-info">
            <div className="mobile-map-fullscreen-dock-title-row">
              {focusedLandTheme && (
                <span
                  className="mobile-map-dock-lifecycle-dot"
                  style={{ background: focusedLandTheme.outerColor }}
                  title={focusedLandTheme.label}
                  aria-hidden="true"
                />
              )}
              <strong className="mobile-map-fullscreen-dock-title">{focusedLand.displayName}</strong>
            </div>
            <span className="mobile-map-fullscreen-dock-meta mono">
              {isRecentMode && focusedLand.recentActivityLabel
                ? `🕒 ${focusedLand.recentActivityLabel} · `
                : ''}
              {focusedLand.distanceLabel ? `${focusedLand.distanceLabel} · ` : ''}
              {focusedLand.compactDimensionsLabel
                ? `${focusedLand.compactDimensionsLabel} · `
                : focusedLand.dimensionsLabel
                ? `${focusedLand.dimensionsLabel} · `
                : ''}
              {`${focusedLand.sculptures.length} art`}
              {focusedLand.expiration?.state && focusedLand.expiration.state !== 'permanent'
                ? ` · ⏳ ${focusedLand.expiration.badgeText}`
                : ''}
            </span>
          </div>
          <div className="mobile-map-fullscreen-dock-actions">
            {typeof onOpenLandPreview === 'function' && (
              <button
                type="button"
                className="btn btn-xs"
                data-testid="mobile-map-dock-show-details-btn"
                onClick={() => {
                  markLandSeenById(focusedLand.parcelId);
                  onOpenLandPreview(focusedLand);
                }}
                aria-label={`Details — open full preview for ${focusedLand.displayName}`}
                title={`Open full preview & details for ${focusedLand.displayName}`}
              >
                Details
              </button>
            )}
            {focusedLandCanSearchAdd && (
              <button
                type="button"
                className="btn btn-xs"
                data-testid="mobile-map-dock-search-add-btn"
                onClick={() => handleOpenSearchAddForParcel(focusedLand)}
                aria-label={`Search and add 3D item to ${focusedLand.displayName}`}
                title="Search & place a 3D model on this land"
              >
                <XeroIcon emoji="🔍" size={12} /> Add 3D
              </button>
            )}
            {onFindLandInAR && location && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                data-testid="mobile-map-dock-find-ar-btn"
                onClick={() => {
                  markLandSeenById(focusedLand.parcelId);
                  onFindLandInAR(focusedLand);
                }}
                aria-label={`Find ${focusedLand.displayName} in AR camera`}
              >
                <XeroIcon emoji="👁️" size={12} /> Find in AR
              </button>
            )}
            {focusedLand.googleMapsUrl &&
              isWithinDirectionsRange(focusedLand.distanceMeters) && (
              <a
                className="btn btn-xs mobile-land-gmaps-btn"
                href={focusedLand.googleMapsUrl}
                target="_blank"
                rel="noreferrer"
                onClick={() => markLandSeenById(focusedLand.parcelId)}
                aria-label={`Navigate to ${focusedLand.displayName}`}
              >
                <XeroIcon emoji="🧭" size={12} /> Navigate
              </a>
            )}
            <button
              type="button"
              className="btn btn-xs"
              data-testid="mobile-map-dock-copy-btn"
              onClick={() => handleCopyLandShare(focusedLand)}
              aria-label={`Share ${focusedLand.displayName}`}
              title="Share land (link, X, Instagram, QR & more)"
            >
              <ShareIcon size={16} />
            </button>
            {focusedLandOwned && onManageLand && (
              <button
                type="button"
                className="btn btn-xs"
                data-testid="mobile-map-dock-manage-btn"
                onClick={() => onManageLand(focusedLand.parcelId)}
                aria-label={`Manage ${focusedLand.displayName}`}
                title="Manage this land"
              >
                <XeroIcon emoji="⚙️" size={13} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setMapHeightMode('compact')}
            >
              ▴ List
            </button>
          </div>
        </div>
      )}

      {!isFullMap && (
      <div
        className={`mobile-map-list-shell ${listScrollFade.canScrollUp ? 'has-fade-top' : ''} ${
          listScrollFade.canScrollDown ? 'has-fade-bottom' : ''
        } ${scrollFocusedSculptureId ? 'has-scroll-spotlight' : ''} ${
          showReturnAllPill ? 'has-return-all-pill' : ''
        }`.trim()}
        data-testid="mobile-map-list-shell"
        data-fade-top={listScrollFade.canScrollUp ? 'true' : 'false'}
        data-fade-bottom={listScrollFade.canScrollDown ? 'true' : 'false'}
        data-scroll-spotlight-active={scrollFocusedSculptureId ? 'true' : 'false'}
      >
      {showReturnAllPill && (
        <button
          type="button"
          className="mobile-map-return-all-pill"
          data-testid="mobile-objects-return-all-pill"
          onClick={() => clearScrollObjectFocus({ scrollToTop: true, restoreLand: true })}
          aria-label={
            returnAllLandName
              ? `Return to top and show all objects on ${returnAllLandName}`
              : 'Return to top and show all objects'
          }
        >
          <span className="mobile-map-return-all-arrow" aria-hidden="true">↑</span>
          <span>All objects</span>
          {returnAllLandName && (
            <span className="mobile-map-return-all-land">· {returnAllLandName}</span>
          )}
        </button>
      )}
      <div
        ref={mapListScrollRef}
        className={`mobile-map-list ${
          listTab === 'objects' && nearbyObjectsList.length > 0 ? 'has-object-spotlight-list' : ''
        } ${scrollFocusedSculptureId ? 'is-scroll-spotlight-active' : ''}`.trim()}
        data-testid="mobile-nearest-lands-list"
        data-list-tab={listTab}
        data-filter-mode={effectiveFilterMode}
        data-expiring-filter={expiringOnly ? 'true' : 'false'}
        data-scroll-focused-sculpture-id={scrollFocusedSculptureId || ''}
        data-scroll-spotlight-active={scrollFocusedSculptureId ? 'true' : 'false'}
        onPointerDown={handleReleaseProgrammaticScrollLock}
        onTouchStart={handleReleaseProgrammaticScrollLock}
        onWheel={handleReleaseProgrammaticScrollLock}
        onScroll={handleMapListScroll}
      >
        <div
          className={`mobile-map-summary ${scrollFocusedSculptureId ? 'is-scroll-faded' : ''}`.trim()}
        >
          <div className="mobile-map-summary-head">
            <div className="mobile-map-summary-left">
              <strong>
                {listTab === 'objects'
                  ? isRecentMode
                    ? expiringOnly
                      ? 'Expiring Recent Objects'
                      : 'Recent Objects'
                    : expiringOnly
                    ? 'Expiring Objects'
                    : effectiveFilterMode === 'all'
                    ? 'All Objects'
                    : 'Nearby Objects'
                  : isRecentMode
                  ? expiringOnly
                    ? 'Expiring Recent Lands'
                    : 'Recent Lands'
                  : expiringOnly
                  ? 'Expiring Lands'
                  : grouped.autoFallbackToAll
                  ? 'Closest Lands'
                  : effectiveFilterMode === 'nearby' && location
                  ? 'Nearest Lands'
                  : 'All Lands'}
              </strong>
              {expiringOnly && (
                <span className="mobile-map-fallback-note" data-testid="mobile-map-expiring-active-note">
                  Needs human art
                </span>
              )}
              {!expiringOnly && isRecentMode && (
                <span className="mobile-map-fallback-note" data-testid="mobile-map-recent-note">
                  {recentSubtitleNote}
                </span>
              )}
              {!expiringOnly && !isRecentMode && grouped.autoFallbackToAll && (
                <span className="mobile-map-fallback-note">
                  None within {nearbyRadiusLabel} · sorted closest
                </span>
              )}
            </div>
            <div className="mobile-map-summary-badges">
              {(grouped.expiringCount > 0 || expiringOnly) && (
                <button
                  type="button"
                  className={`badge gold mobile-expiring-filter-btn ${expiringOnly ? 'is-active' : ''}`.trim()}
                  data-testid="mobile-map-expiring-filter-btn"
                  aria-pressed={expiringOnly}
                  aria-label={
                    expiringOnly
                      ? `Clear expiring filter (${grouped.expiringCount} lands needing human art)`
                      : `Filter to ${grouped.expiringCount} expiring lands needing human art`
                  }
                  title={
                    expiringOnly
                      ? 'Showing only lands needing human art — tap to show all lands'
                      : `${grouped.expiringCount} lands awaiting in-person art — tap to filter map & list`
                  }
                  onClick={() => setExpiringOnly((prev) => !prev)}
                >
                  <XeroIcon emoji="⏳" size={11} /> {grouped.expiringCount} expiring
                  {expiringOnly && (
                    <span className="mobile-expiring-filter-clear" aria-hidden="true">
                      ✕
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>
          <div className="mobile-map-summary-stats">
            <div className="mobile-map-view-tabs" role="tablist" aria-label="Browse nearby view">
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'lands'}
                className={`btn btn-xs ${listTab === 'lands' ? 'btn-primary' : ''}`}
                data-testid="mobile-map-tab-lands"
                onClick={() => setListTab('lands')}
              >
                <XeroIcon emoji="🗺️" size={11} /> Lands
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'objects'}
                className={`btn btn-xs ${listTab === 'objects' ? 'btn-primary' : ''}`}
                data-testid="mobile-map-tab-objects"
                onClick={() => setListTab('objects')}
              >
                <XeroIcon emoji="🧊" size={11} /> Objects
              </button>
            </div>
          </div>
          {listTab === 'objects' && focusedLand && nearbyObjectsList.length > 0 && (
            <button
              type="button"
              className={`mobile-map-land-overview-pill ${
                !scrollFocusedSculptureId ? 'is-active' : ''
              }`.trim()}
              data-testid="mobile-objects-land-overview-pill"
              data-overview-active={!scrollFocusedSculptureId ? 'true' : 'false'}
              onClick={() => clearScrollObjectFocus({ scrollToTop: true, restoreLand: true })}
              title={`Show all objects on ${focusedLand.displayName}`}
            >
              <span className="mobile-map-land-overview-left">
                <XeroIcon emoji="🗺️" size={11} />
                <strong className="mobile-map-land-overview-name">{focusedLand.displayName}</strong>
                <span className="mobile-map-land-overview-count">
                  · All {focusedLand.sculptures?.length || nearbyObjectsList.length} objects
                </span>
              </span>
              <span className="mobile-map-land-overview-cue">
                {scrollFocusedSculptureId ? '↑ All' : 'Scroll ↓'}
              </span>
            </button>
          )}
        </div>

        {listTab === 'objects' ? (
          mapLoading && nearbyObjectsList.length === 0 ? (
            <div className="card mobile-land-empty-state">Loading nearby 3D objects...</div>
          ) : nearbyObjectsList.length === 0 ? (
            <div className="card mobile-land-empty-state">
              No 3D objects placed nearby yet. Switch to Lands to explore parcels or try AR again when ready!
            </div>
          ) : (
            <div
              className="mobile-land-sculpture-list is-nearby-objects-spotlight"
              data-testid="mobile-nearby-objects-list"
            >
              {nearbyObjectsList.map(({ sculpture: sc, land, distanceLabel, recentActivityLabel, isFreshToday }) => {
                const assetMeta = formatSculptureAssetMeta(sc);
                const isFeatured =
                  Boolean(land?.featuredSculptureId) && sc.id === land.featuredSculptureId;
                const roleLabel = isFeatured
                  ? '⭐ Featured'
                  : sc.layerRole === 'steward_stage'
                  ? '🏛️ Stage'
                  : '🎨 Artwork';
                const isScrollFocused = Boolean(
                  scrollFocusedSculptureId && scrollFocusedSculptureId === sc.id
                );
                const isScrollFaded = Boolean(
                  scrollFocusedSculptureId && scrollFocusedSculptureId !== sc.id
                );
                return (
                  <div
                    key={sc.id}
                    className={`mobile-land-sculpture-item mobile-nearby-object-card ${
                      isScrollFocused ? 'is-scroll-focused' : isScrollFaded ? 'is-scroll-faded' : ''
                    }`.trim()}
                    data-testid="nearby-object-item"
                    data-sculpture-id={sc.id}
                    data-parcel-id={land?.parcelId || sc.parcelId || ''}
                    data-scroll-focused={isScrollFocused ? 'true' : 'false'}
                    data-scroll-faded={isScrollFaded ? 'true' : 'false'}
                    role="button"
                    tabIndex={0}
                    aria-label={
                      isScrollFaded
                        ? `Center and preview ${sc.title || 'object'} in 3D`
                        : isScrollFocused
                        ? `Open full details for ${sc.title || 'object'}`
                        : undefined
                    }
                    onClick={(e) => handleObjectCardActivate(sc, land, e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleObjectCardActivate(sc, land, e.currentTarget);
                      }
                    }}
                  >
                    <SculptureThumbnail
                      sculpture={sc}
                      variant="square"
                      size={48}
                      hideBadge
                      className="mobile-land-sculpture-thumb"
                      testId="mobile-nearby-object-thumb"
                    />
                    <div className="mobile-land-sculpture-info">
                      <div className="mobile-land-sculpture-title-row">
                        <span className="mobile-land-sculpture-title">
                          {sc.title || 'Untitled Sculpture'}
                        </span>
                        <span className="mobile-land-sculpture-role">{roleLabel}</span>
                        {isScrollFocused && (
                          <span
                            className="mobile-scroll-focus-cue"
                            data-testid="nearby-object-tap-details-cue"
                          >
                            Tap for details
                          </span>
                        )}
                      </div>
                      {sc.description && (
                        <div className="mobile-land-sculpture-desc">{sc.description}</div>
                      )}
                      <div className="mobile-land-sculpture-meta">
                        {isRecentMode && recentActivityLabel && (
                          <span
                            className={`mobile-sc-chip is-recent ${isFreshToday ? 'is-fresh' : ''}`.trim()}
                            data-testid="object-recent-time-badge"
                          >
                            <XeroIcon emoji="🕒" size={10} /> {recentActivityLabel}
                          </span>
                        )}
                        {distanceLabel && (
                          <span className="mobile-sc-chip is-accent">
                            <XeroIcon emoji="📍" size={10} /> {distanceLabel}
                          </span>
                        )}
                        {land?.displayName && (
                          <button
                            type="button"
                            className="mobile-sc-chip is-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFocusLandOnMap(land.parcelId);
                            }}
                            title={`Focus ${land.displayName} on map`}
                          >
                            <XeroIcon emoji="🗺️" size={10} /> {land.displayName}
                          </button>
                        )}
                        {assetMeta && (
                          <span className="mobile-sc-chip">
                            <XeroIcon
                              emoji={sc.modelType === 'custom-3d' ? '📦' : '🧱'}
                              size={10}
                            />{' '}
                            {assetMeta}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="mobile-land-sculpture-actions">
                      <button
                        type="button"
                        className="btn btn-xs mobile-land-share-btn"
                        title="Share artwork (link, X, Instagram, QR & more)"
                        aria-label={`Share ${sc.title}`}
                        onClick={async (e) => {
                          e.stopPropagation();
                          const scUrl =
                            buildSculptureOgShareUrl({ sculptureId: sc.id }) ||
                            buildSculptureShareUrl(sc.id);
                          const opened = openShareHub({
                            kind: 'sculpture',
                            sculptureId: sc.id,
                            parcelId: sc.parcelId || '',
                            title: sc.title || '3D Artwork',
                            landName: sc.parcelName || sc.landDisplayName || '',
                            shareUrl: scUrl
                          });
                          if (!opened) {
                            const ok = await copyToClipboard(scUrl);
                            onShowHint?.(ok ? 'Copied social share link with OG preview!' : 'Copy unavailable');
                          }
                        }}
                      >
                        <ShareIcon size={18} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : mapLoading && displayedLands.length === 0 ? (
          <LandViewLoadingStage
            variant="compact"
            context="nearby-lands"
            title="Scanning nearby lands"
            spraySize={52}
            testId="mobile-map-lands-loading-stage"
            loaderTestId="mobile-map-lands-spray-loader"
            ariaLabel="Scanning nearby lands"
          />
        ) : displayedLands.length === 0 ? (
          <div className="card mobile-land-empty-state">
            {expiringOnly ? (
              <>
                <div>No expiring lands match this filter.</div>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  style={{ marginTop: 8 }}
                  data-testid="mobile-map-clear-expiring-btn"
                  onClick={() => setExpiringOnly(false)}
                >
                  Show All Lands
                </button>
              </>
            ) : (
              'No lands here yet. Paint & mint to create the first Land nearby!'
            )}
          </div>
        ) : (
          <div className="mobile-land-stack">
            {displayedLands.map((land, index) => {
              const isSelected =
                Boolean(effectiveSelectedParcelId) && effectiveSelectedParcelId === land.parcelId;
              const isOwned = isLandOwnedByUser(land, { user, ownedParcelIds });
              const isRenaming = isOwned && editingParcelId === land.parcelId;
              const isExpanded = Boolean(expandedLandIds[land.parcelId]);
              const isCollapsed = Boolean(collapsedLandIds[land.parcelId]);
              const exp = land.expiration;
              const expBadgeClass =
                exp.state === 'expired' || exp.state === 'expiring-soon'
                  ? 'badge danger'
                  : exp.state === 'expiring' || exp.state === 'dormant'
                  ? 'badge gold'
                  : 'badge teal';
              const stewardHandle = land.stewardUsername || land.ownerSub || '';
              const stewardLabel = land.stewardUsername
                ? `${land.stewardType === 'agent' ? 'AI' : '@'}${land.stewardType === 'agent' ? `: @${land.stewardUsername}` : land.stewardUsername}`
                : land.stewardName
                ? `${land.stewardType === 'agent' ? 'AI' : 'Steward'}: ${land.stewardName}`
                : land.stewardType === 'agent'
                ? 'AI Steward'
                : 'Human Steward';

              return (
                <article
                  key={land.parcelId}
                  ref={(el) => {
                    if (el) cardRefs.current.set(land.parcelId, el);
                    else cardRefs.current.delete(land.parcelId);
                  }}
                  className={`card mobile-land-card has-preview-bg ${isExpanded ? 'is-open' : 'is-closed'} ${
                    isSelected ? 'is-selected' : ''
                  } ${isOwned ? 'is-owned' : ''} ${exp.urgent ? 'is-urgent-expiry' : ''}`}
                  data-testid="mobile-land-card"
                  data-parcel-id={land.parcelId}
                  data-owned={isOwned ? 'true' : 'false'}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-expanded={isExpanded ? 'true' : 'false'}
                  onClick={(e) => handleCardBlankAreaClick(e, land.parcelId)}
                >
                  <LandCardBackground land={land} sculptures={land.sculptures} />
                  {/* Compact Header Row: Triangle + Clickable #Rank (Focus Map & Open) + Name + Top-Right Share */}
                  <div className="mobile-land-card-head">
                    <div className="mobile-land-title-col">
                      <div className="mobile-land-name-row">
                        <button
                          type="button"
                          className={`mobile-land-triangle-btn ${isExpanded ? 'is-open' : ''}`}
                          data-testid="land-card-expand-toggle"
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `Collapse details for ${land.displayName}`
                              : `Expand details for ${land.displayName}`
                          }
                          title={isExpanded ? 'Hide details' : 'Show details'}
                          onClick={() => toggleCardExpanded(land.parcelId)}
                        >
                          <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
                        </button>
                        <button
                          type="button"
                          className="mobile-land-rank mobile-land-rank-btn"
                          data-testid="land-card-rank-btn"
                          aria-label={`Focus ${land.displayName} on map and open details`}
                          title="Jump map to this land & open details"
                          onClick={() => handleClickLandRank(land.parcelId)}
                        >
                          #{index + 1}
                        </button>
                        {isRenaming ? (
                          <form
                            className="mobile-land-rename-form"
                            data-testid="land-inline-rename-form"
                            onSubmit={(e) => submitInlineRename(e, land)}
                          >
                            <EmojiInput
                              autoFocus
                              wrapperClassName="mobile-land-rename-wrap"
                              className="input mobile-land-rename-input"
                              aria-label="Rename land"
                              maxLength={48}
                              value={renameDraft}
                              disabled={renameSaving}
                              placeholder="Name your land… (type : for emojis)"
                              onChange={(e) => {
                                setRenameDraft(e.target.value);
                                if (renameError) setRenameError('');
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.preventDefault();
                                  cancelInlineRename();
                                }
                              }}
                            />
                            <div className="mobile-land-rename-actions">
                              <button
                                type="submit"
                                className={`btn btn-xs btn-primary${renameSaving ? ' is-spray-pending' : ''}`}
                                disabled={renameSaving}
                                data-testid="land-inline-rename-save"
                                aria-label="Save land name"
                              >
                                {renameSaving ? <SprayCanPendingLoader size={13} /> : '✓'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-xs"
                                disabled={renameSaving}
                                data-testid="land-inline-rename-cancel"
                                aria-label="Cancel rename"
                                onClick={cancelInlineRename}
                              >
                                ✕
                              </button>
                            </div>
                          </form>
                        ) : isOwned ? (
                          <button
                            type="button"
                            className="mobile-land-name-btn"
                            data-testid="land-title-edit-trigger"
                            aria-label={`Rename ${land.displayName}`}
                            title="Tap to rename this land"
                            onClick={() => startInlineRename(land)}
                          >
                            <span className="mobile-land-name">{land.displayName}</span>
                            <span className="mobile-land-name-edit-cue" aria-hidden="true">
                              ✏️
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="mobile-land-name-btn mobile-land-name-target-btn"
                            data-testid="land-title-target-trigger"
                            aria-label={
                              isSelected
                                ? `Open details for ${land.displayName}`
                                : `Target ${land.displayName} on map`
                            }
                            title={
                              isSelected
                                ? `Tap again to open details for ${land.displayName}`
                                : `Target ${land.displayName} on map`
                            }
                            onClick={() => handleActivateLandName(land.parcelId)}
                          >
                            <span className="mobile-land-name">{land.displayName}</span>
                          </button>
                        )}
                      </div>
                      {isRenaming && renameError && (
                        <div className="mobile-land-rename-error" role="alert">
                          {renameError}
                        </div>
                      )}
                    </div>

                    {/* Top-Right Actions (Always visible on closed & open card, with Share at top-right) */}
                    <div className="mobile-land-head-actions">
                      {isOwned && onManageLand && (
                        <button
                          type="button"
                          className="btn btn-xs mobile-land-gear-btn"
                          data-testid="land-manage-gear-btn"
                          aria-label={`Manage ${land.displayName}`}
                          title="Manage this land"
                          onClick={() => onManageLand(land.parcelId)}
                        >
                          <XeroIcon emoji="⚙️" size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs mobile-land-share-btn"
                        data-testid="land-card-share-btn"
                        onClick={() => handleCopyLandShare(land)}
                        aria-label={`Share ${land.displayName}`}
                        title="Share land (link, X, Instagram, QR & more)"
                      >
                        <ShareIcon size={18} />
                      </button>
                    </div>
                  </div>

                  {/* Compact single-line summary strip + one-tap Show Details button */}
                  <div className="mobile-land-compact-row">
                    <div className="mobile-land-compact-meta" data-testid="land-compact-meta">
                      {isRecentMode && land.recentActivityLabel && (
                        <>
                          <span
                            className={`mobile-land-compact-stat is-recent ${
                              land.isActiveToday ? 'is-fresh' : ''
                            }`.trim()}
                            data-testid="land-recent-time-badge"
                            title={
                              land.recentActivitySummary
                                ? `${land.recentActivitySummary} ${land.recentActivityLabel}`
                                : land.recentActivityLabel
                            }
                          >
                            <XeroIcon emoji="🕒" size={10} /> {land.recentActivityLabel}
                            {land.recentActivitySummary ? ` · ${land.recentActivitySummary}` : ''}
                          </span>
                          <span className="mobile-land-meta-sep" aria-hidden="true">·</span>
                        </>
                      )}
                      {land.distanceLabel && (
                        <>
                          <span className="mobile-land-compact-stat is-accent" data-testid="land-distance-badge">
                            <XeroIcon emoji="📍" size={10} /> {land.distanceLabel}
                          </span>
                          <span className="mobile-land-meta-sep" aria-hidden="true">·</span>
                        </>
                      )}
                      <span className="mobile-land-compact-stat">
                        <XeroIcon emoji="🎨" size={10} /> {land.sculptures.length} art
                      </span>
                      {land.compactDimensionsLabel && (
                        <>
                          <span className="mobile-land-meta-sep" aria-hidden="true">·</span>
                          <span className="mobile-land-compact-stat mono">
                            {land.compactDimensionsLabel}
                          </span>
                        </>
                      )}
                      {exp.state !== 'permanent' && (
                        <span
                          className={`mobile-land-compact-exp ${expBadgeClass}`}
                          data-testid="land-expiration-badge"
                          title={exp.detailText}
                        >
                          <XeroIcon
                            emoji={exp.state === 'expired' ? '⏱️' : '⏳'}
                            size={10}
                          />{' '}
                          {exp.badgeText}
                        </span>
                      )}
                    </div>
                    {typeof onOpenLandPreview === 'function' && (
                      <button
                        type="button"
                        className="btn btn-xs mobile-land-show-details-btn"
                        data-testid="land-card-show-details-btn"
                        aria-label={`Details — open full preview for ${land.displayName}`}
                        title={`Open full preview for ${land.displayName}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          markLandSeenById(land.parcelId);
                          onOpenLandPreview(land);
                        }}
                      >
                        Details
                      </button>
                    )}
                  </div>
                  {isRecentMode &&
                    land.recentActivityKind === 'new-art' &&
                    land.latestSculptureTitle && (
                      <div
                        className="mobile-land-latest-art-note"
                        data-testid="land-latest-art-note"
                        title={`Latest art: ${land.latestSculptureTitle}`}
                      >
                        ✨ Latest: {land.latestSculptureTitle}
                      </div>
                    )}

                  {/* Expanded Land Details & Sculptures Drawer */}
                  {isExpanded && (
                    <div className="mobile-land-details-body" data-testid="mobile-land-card-details">
                      {land.description && (
                        <p className="mobile-land-description">{land.description}</p>
                      )}

                      {exp.state !== 'permanent' && (
                        <div
                          className={`mobile-land-expiry-banner ${exp.urgent ? 'is-urgent' : ''}`}
                          data-testid="land-expiration-detail"
                        >
                          <XeroIcon emoji={exp.state === 'expired' ? '⚠️' : '⏳'} size={12} />
                          <span>
                            {exp.detailText}
                            {land.firstSparkBoost && exp.state !== 'expired' ? ' · 🔥 2x First-Spark XP' : ''}
                          </span>
                        </div>
                      )}

                      <div className="mobile-land-meta-chips" data-testid="land-metadata">
                        {land.dimensionsLabel && !land.compactDimensionsLabel && (
                          <span className="mobile-meta-chip" title="3D land volume dimensions">
                            <XeroIcon emoji="📐" size={11} /> {land.dimensionsLabel}
                          </span>
                        )}
                        {onOpenProfile && stewardHandle ? (
                          <button
                            type="button"
                            className="mobile-meta-chip is-clickable"
                            onClick={() => onOpenProfile(stewardHandle)}
                            title={`View public profile for ${stewardLabel}`}
                          >
                            <UserHandleBadge
                              user={{
                                id: land.ownerSub || land.stewardSub,
                                username: land.stewardUsername,
                                stewardName: land.stewardName,
                                stewardType: land.stewardType,
                                avatarImage: land.stewardAvatar,
                                isAiPlaced: Boolean(land.isAiPlaced),
                                collaboratorUsername: land.collaboratorUsername,
                                collaboratorHandle: land.collaboratorHandle,
                                collaboratorNote: land.collaboratorNote,
                                showAgentName: Boolean(land.showAgentName),
                                agentName: land.agentName || ''
                              }}
                              fallback={land.stewardType === 'agent' ? 'AI Steward' : 'Land Holder'}
                              size="xs"
                            />
                          </button>
                        ) : (
                          <span className="mobile-meta-chip">
                            <UserHandleBadge
                              user={{
                                id: land.ownerSub || land.stewardSub,
                                username: land.stewardUsername,
                                stewardName: land.stewardName,
                                stewardType: land.stewardType,
                                avatarImage: land.stewardAvatar,
                                isAiPlaced: Boolean(land.isAiPlaced),
                                collaboratorUsername: land.collaboratorUsername,
                                collaboratorHandle: land.collaboratorHandle,
                                collaboratorNote: land.collaboratorNote,
                                showAgentName: Boolean(land.showAgentName),
                                agentName: land.agentName || ''
                              }}
                              fallback={land.stewardType === 'agent' ? 'AI Steward' : 'Land Holder'}
                              size="xs"
                            />
                          </span>
                        )}
                        {land.centerLat !== null && land.centerLng !== null && (
                          <span className="mobile-meta-chip mono mobile-land-coords">
                            {land.centerLat.toFixed(4)}, {land.centerLng.toFixed(4)}
                          </span>
                        )}
                        {Number(land.humanContributorCount || 0) > 0 && (
                          <span className="mobile-meta-chip">
                            <XeroIcon emoji="👥" size={11} /> {land.humanContributorCount} contributor
                            {land.humanContributorCount === 1 ? '' : 's'}
                          </span>
                        )}
                        {Number(land.openQuestCount || 0) > 0 && (
                          <span className="mobile-meta-chip is-quest">
                            <XeroIcon emoji="🎯" size={11} /> {land.openQuestCount} open quest
                            {land.openQuestCount === 1 ? '' : 's'}
                          </span>
                        )}
                        {land.isFrozen && (
                          <span className="mobile-meta-chip is-frozen">
                            <XeroIcon emoji="❄️" size={11} /> Frozen
                          </span>
                        )}
                      </div>

                      {/* Land Action Row (Find in AR + Navigate within 10 mi) */}
                      {((onFindLandInAR && location) ||
                        (land.googleMapsUrl && isWithinDirectionsRange(land.distanceMeters))) && (
                        <div className="mobile-land-actions">
                          {onFindLandInAR && location && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              data-testid="land-card-find-ar-btn"
                              onClick={() => {
                                markLandSeenById(land.parcelId);
                                onFindLandInAR(land);
                              }}
                              aria-label={`Guide camera to ${land.displayName} in AR`}
                            >
                              <XeroIcon emoji="👁️" size={12} /> Find in AR
                            </button>
                          )}
                          {land.googleMapsUrl && isWithinDirectionsRange(land.distanceMeters) && (
                            <a
                              className="btn btn-xs mobile-land-gmaps-btn"
                              href={land.googleMapsUrl}
                              target="_blank"
                              rel="noreferrer"
                              data-testid="land-google-maps-link"
                              onClick={() => markLandSeenById(land.parcelId)}
                              aria-label={`Navigate to ${land.displayName}`}
                            >
                              <XeroIcon emoji="🧭" size={12} /> Navigate
                            </a>
                          )}
                        </div>
                      )}

                      {/* Nested Sculptures under this Land */}
                      <div className="mobile-land-sculptures" data-testid="land-sculptures-section">
                    {land.sculptures.length > 0 ? (
                      <>
                        <button
                          type="button"
                          className="mobile-land-sculptures-toggle"
                          aria-expanded={!isCollapsed}
                          onClick={() => toggleLandSculptures(land.parcelId)}
                        >
                          <span className="mobile-land-sculptures-heading">
                            <XeroIcon emoji="🧊" size={12} />
                            <span>
                              Sculptures on this land ({land.sculptures.length})
                            </span>
                          </span>
                          <span className="mobile-land-chevron" aria-hidden="true">
                            {isCollapsed ? '▸' : '▾'}
                          </span>
                        </button>

                        {!isCollapsed && (
                          <div className="mobile-land-sculpture-list">
                            {land.sculptures.map((sc) => {
                              const chainLinks = getSculptureChainLinks(sc, config);
                              const txShort = sc.chain?.txHash
                                ? `${sc.chain.txHash.slice(0, 8)}...`
                                : '';
                              const assetMeta = formatSculptureAssetMeta(sc);
                              const polScore =
                                sc.proofOfLocation?.score ?? sc.polScore ?? null;
                              const createdLabel = formatShortDate(sc.createdAt);
                              const isFeatured =
                                Boolean(land.featuredSculptureId) &&
                                sc.id === land.featuredSculptureId;
                              const roleLabel = isFeatured
                                ? '⭐ Featured'
                                : sc.layerRole === 'steward_stage'
                                ? '🏛️ Stage'
                                : '🎨 Artwork';
                              const isScrollFocused = Boolean(
                                scrollFocusedSculptureId && scrollFocusedSculptureId === sc.id
                              );
                              const isScrollFaded = Boolean(
                                scrollFocusedSculptureId && scrollFocusedSculptureId !== sc.id
                              );

                              return (
                                <div
                                  key={sc.id}
                                  className={`mobile-land-sculpture-item ${
                                    isScrollFocused
                                      ? 'is-scroll-focused'
                                      : isScrollFaded
                                      ? 'is-scroll-faded'
                                      : ''
                                  }`.trim()}
                                  data-testid="land-sculpture-item"
                                  data-sculpture-id={sc.id}
                                  data-parcel-id={land.parcelId || sc.parcelId || ''}
                                  data-scroll-focused={isScrollFocused ? 'true' : 'false'}
                                  data-scroll-faded={isScrollFaded ? 'true' : 'false'}
                                  onClick={(e) => handleObjectCardActivate(sc, land, e.currentTarget)}
                                  role="button"
                                  tabIndex={0}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      handleObjectCardActivate(sc, land, e.currentTarget);
                                    }
                                  }}
                                >
                                  <SculptureThumbnail
                                    sculpture={sc}
                                    variant="square"
                                    size={44}
                                    hideBadge
                                    className="mobile-land-sculpture-thumb"
                                    testId="mobile-sculpture-square-thumb"
                                  />
                                  <div className="mobile-land-sculpture-info">
                                    <div className="mobile-land-sculpture-title-row">
                                      <span className="mobile-land-sculpture-title">
                                        {sc.title || 'Untitled Sculpture'}
                                      </span>
                                      <span className="mobile-land-sculpture-role">
                                        {roleLabel}
                                      </span>
                                    </div>

                                    {sc.description && (
                                      <div className="mobile-land-sculpture-desc">
                                        {sc.description}
                                      </div>
                                    )}

                                    <div className="mobile-land-sculpture-meta">
                                      {assetMeta && (
                                        <span className="mobile-sc-chip">
                                          <XeroIcon
                                            emoji={sc.modelType === 'custom-3d' ? '📦' : '🧱'}
                                            size={10}
                                          />{' '}
                                          {assetMeta}
                                        </span>
                                      )}
                                      {(sc.creatorUsername || sc.creatorName) && (
                                        <span className="mobile-sc-chip">
                                          <UserHandleBadge
                                            user={{
                                              id: sc.creatorSub,
                                              username: sc.creatorUsername,
                                              creatorName: sc.creatorName,
                                              avatarImage: sc.creatorAvatar,
                                              isAiPlaced: Boolean(sc.isAiPlaced),
                                              collaboratorUsername: sc.collaboratorUsername,
                                              collaboratorHandle: sc.collaboratorHandle,
                                              collaboratorNote: sc.collaboratorNote,
                                              showAgentName: Boolean(sc.showAgentName),
                                              agentName: sc.agentName || '',
                                              layerRole: sc.layerRole
                                            }}
                                            fallback="Creator"
                                            size="xs"
                                            onClick={
                                              onOpenProfile && (sc.creatorUsername || sc.creatorSub)
                                                ? () =>
                                                    onOpenProfile(
                                                      sc.creatorUsername || sc.creatorSub
                                                    )
                                                : null
                                            }
                                          />
                                        </span>
                                      )}
                                      {polScore !== null && Number.isFinite(Number(polScore)) && (
                                        <span className="mobile-sc-chip">
                                          <XeroIcon emoji="🛡️" size={10} /> PoL{' '}
                                          {Math.round(Number(polScore))}
                                        </span>
                                      )}
                                      {createdLabel && (
                                        <span className="mobile-sc-chip">
                                          <XeroIcon emoji="📅" size={10} /> {createdLabel}
                                        </span>
                                      )}
                                      {chainLinks.txUrl ? (
                                        <a
                                          className="mobile-sc-chip is-link"
                                          href={chainLinks.txUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          title="View mint transaction on chain"
                                        >
                                          <XeroIcon emoji="⛓️" size={10} /> Tx {txShort}
                                        </a>
                                      ) : txShort ? (
                                        <span className="mobile-sc-chip">
                                          <XeroIcon emoji="⛓️" size={10} />{' '}
                                          {chainLinks.isSimulated ? 'Pre-chain' : 'Tx'} {txShort}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>

                                  <div className="mobile-land-sculpture-actions">
                                    <button
                                      type="button"
                                      className="btn btn-xs mobile-land-share-btn"
                                      title="Share sculpture (link, X, Instagram, QR & more)"
                                      aria-label={`Share ${sc.title}`}
                                      onClick={async (e) => {
                                        e.stopPropagation();
                                        const scUrl =
                                          buildSculptureOgShareUrl({ sculptureId: sc.id }) ||
                                          buildSculptureShareUrl(sc.id);
                                        const opened = openShareHub({
                                          kind: 'sculpture',
                                          sculptureId: sc.id,
                                          parcelId: land.parcelId || sc.parcelId || '',
                                          title: sc.title || '3D Artwork',
                                          landName: land.displayName || land.customName || '',
                                          shareUrl: scUrl
                                        });
                                        if (!opened) {
                                          const ok = await copyToClipboard(scUrl);
                                          onShowHint?.(
                                            ok
                                              ? 'Copied social share link with OG preview!'
                                              : 'Copy unavailable'
                                          );
                                        }
                                      }}
                                    >
                                      <ShareIcon size={18} />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="mobile-land-no-sculptures">
                        {land.isFrozen
                          ? '❄️ No sculptures yet · Land is frozen'
                          : exp.state === 'expiring' ||
                            exp.state === 'expiring-soon' ||
                            exp.state === 'dormant'
                          ? '🔥 No sculptures yet — place the first artwork for 2x XP & awaken this land!'
                          : 'No sculptures placed on this land yet.'}
                      </div>
                    )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}

            {areaFilterMode === 'nearby' &&
              !grouped.autoFallbackToAll &&
              grouped.allLands.length > displayedLands.length && (
                <button
                  type="button"
                  className="btn btn-sm mobile-land-show-all-btn"
                  onClick={() => setAreaFilterMode?.('all')}
                >
                  Show All {grouped.allLands.length} Lands Worldwide
                </button>
              )}
          </div>
        )}
      </div>
      </div>
      )}
    </div>
  );
}
