import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { haversineMeters } from '../../../../shared/chatPolicy.mjs';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../../shared/landVolume.mjs';
import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../../shared/sculpturePlacement.mjs';
import { api, resolveApiUrl } from '../../utils/api.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../../utils/clipboard.js';
import { openShareHub } from '../../utils/shareHistory.js';
import { notifySettingsSaved } from '../../utils/toastNotice.js';
import {
  registerDesktopZoomableMap,
  zoomMapLibreByDelta
} from '../../utils/desktopMapPinchZoom.js';
import { registerSpacebarMapPan } from '../../utils/spacebarMapPan.js';
import {
  createMapObjectWheelHandler,
  hitTestSculptureWorldAnchorAtScreenPt,
  interpolateTargetAltitude,
  resolveSculptureWorldSpan,
  resolveVolumeWorldAnchor
} from '../../utils/mapObjectWheelZoom.js';
import {
  buildGoogleMapsLandUrl,
  computeClosestLandsPerimeterFit,
  formatSimpleLandLabel,
  isLandPubliclyAddable,
  resolveLandColorTheme,
  resolveVisibleParcelFadeOverride
} from '../../utils/landMapHelpers.js';
import { evaluateMobileLandDirectionsAccess } from '../../utils/landDirectionsQr.js';
import {
  computeExpandedMobileMapFit,
  computeIsometricCameraFit,
  computeScaleBarForZoom,
  computeSculptureIsometricCameraFit,
  computeShowcaseLandCameraFit,
  formatBearingCardinal,
  resolveParcelVolume,
  shouldAutoRefitAfterModelBoundsLoad
} from '../../utils/landPreviewHelpers.js';
import { hasWebGLSupport, loadMapLibre } from '../../utils/loadMapLibre.js';
import {
  computePrismScreenGeometry,
  hitTestMintedParcelPrism,
  projectLngLatAltToScreen
} from '../../utils/map3dProjection.js';
import {
  ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE,
  buildProjectedLandBox,
  computeFloatingLandLabelBox,
  computeSideArtworkCallouts,
  drawArtworkCalloutLeader,
  drawFloatingCenterArrow,
  drawFloatingLandLabel,
  formatLeaderPolylinePoints,
  selectVisibleCanvasCalloutSculptures,
  shouldDeclutterArtworkCallouts
} from '../../utils/map3dLabelOverlay.js';
import { buildDefaultHudReservedRects } from '../../utils/canvasLabelLayout.js';
import { createSculptureThreeLayer } from '../../utils/map3dSculptureLayer.js';
import {
  DESKTOP_3D_MAP_MAX_ANISOTROPY,
  DESKTOP_3D_MAP_MAX_CONCURRENT_LOADS,
  MOBILE_3D_MAP_MAX_ANISOTROPY,
  MOBILE_3D_MAP_MAX_CONCURRENT_LOADS,
  SHOWCASE_3D_MAP_MAX_ANISOTROPY,
  resolveMapLibrePixelRatio,
  selectPrioritizedThreeLayerSculptures
} from '../../utils/mobileMapPerformance.js';
import {
  applyGraffilandMapLibreTheme,
  DEFAULT_BUILDING_3D_OPACITY,
  getFallbackMapLibreStyleForTheme,
  getMapLibreStyleForTheme,
  useMapTheme
} from '../../utils/mapTheme.js';
import {
  buildNeighborArrowsSignature,
  computeNeighborEdgeArrows,
  shouldHideCrowdedDesktopEdgeArrows
} from '../../utils/neighborEdgeArrows.js';
import {
  compute3DLandDistanceFade,
  computeOverviewVisualScale,
  DEFAULT_3D_DISTANCE_FADE,
  drawDepthFadedPrismEdges,
  OVERVIEW_VISUAL_BOOST_MAX_ZOOM,
  resolveMapFadeFocusOrigin,
  resolveZoomAware3DFadeBounds,
  scaleVolumeForOverview
} from '../../utils/prismDepthFade.js';
import { collectProjectedBuildingOccluders } from '../../utils/buildingWireframeFade.js';
import { resolveZoomForSearchCategory } from '../../utils/landSearchHelpers.js';
import { filterIsolatedFocusedSculptures } from '../../utils/nearbyScrollSpotlight.js';
import { buildSculptures3DGeoJson } from '../../utils/sculpture3dGeoJson.js';
import {
  formatDimensionTriple,
  useMeasurementUnits
} from '../../utils/measurementUnits.js';
import BarcodeIcon from '../BarcodeIcon.jsx';
import InfoTip from '../InfoTip.jsx';
import LandQrCodePopover from '../LandQrCodePopover.jsx';
import NeighborEdgeArrowsOverlay from '../NeighborEdgeArrowsOverlay.jsx';
import ScrollingCalloutTitle from '../ScrollingCalloutTitle.jsx';
import MapLabelsToggleSwitch from '../MapLabelsToggleSwitch.jsx';
import PreviewCalloutActions from '../PreviewCalloutActions.jsx';
import ShareIcon from '../ShareIcon.jsx';
import LandViewLoadingStage from '../LandViewLoadingStage.jsx';
import XeroIcon from '../XeroIcon.jsx';

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

// Bounded LRU session cache for hydrated sculpture voxel arrays so switching nearby lands
// is instant while panning far across cities releases older voxel buffers from RAM.
const MAX_VOXEL_HYDRATION_CACHE_ENTRIES = 48;
const voxelHydrationCache = new Map();
const voxelHydrationInFlight = new Set();

function writeBoundedVoxelCache(id, voxels) {
  if (!id) return;
  if (voxelHydrationCache.has(id)) voxelHydrationCache.delete(id);
  while (voxelHydrationCache.size >= MAX_VOXEL_HYDRATION_CACHE_ENTRIES) {
    const oldest = voxelHydrationCache.keys().next().value;
    if (oldest === undefined) break;
    voxelHydrationCache.delete(oldest);
  }
  voxelHydrationCache.set(id, voxels);
}

function parcelVolumeToFeature(parcel, vol, { isSelected = false } = {}) {
  if (!vol || !Array.isArray(vol.ring) || vol.ring.length < 4) return null;
  const theme = resolveLandColorTheme(parcel);
  const color = theme.outerColor;
  const innerColor = isSelected && theme.isPermanent ? '#ffe0f2' : theme.innerColor;
  return {
    type: 'Feature',
    properties: {
      parcelId: parcel?.parcelId || vol.parcelId,
      heightMeters: Number(vol.heightMeters || 18),
      baseAltitudeM: Number(vol.baseAltitudeM || 0),
      color,
      innerColor,
      landLifecycle: theme.status,
      isSelected: isSelected ? 1 : 0
    },
    geometry: {
      type: 'Polygon',
      coordinates: [vol.ring]
    }
  };
}

function drawMobilePrismWireframe(
  ctx,
  geom,
  {
    outerColor,
    innerColor,
    lineWidth = 2,
    glowBlur = 10,
    dashed = false,
    includeBottomEdges = true,
    viewportWidth = 0,
    viewportHeight = 0,
    fadeNearWhenUncontained = true,
    buildingOccluders = null,
    modelScreenRects = null,
    frontTopCornerAlpha = 0.36
  }
) {
  if (!geom) return;

  // Never paint a translucent floor polygon on the foreground 2D canvas — the pink land base
  // renders on MapLibre's ground layers strictly BEHIND the 3D sculptures.
  // Depth-faded 3D boundary wireframe: lines closest to user fade out when zoomed close so
  // the land isn't contained in viewport, and drop to 20% fade inside/behind 3D building walls.
  drawDepthFadedPrismEdges(ctx, geom, {
    outerColor,
    innerColor,
    lineWidth,
    glowBlur,
    dashed,
    darkHalo: !dashed,
    nearAlpha: 1.0,
    farAlpha: 0.32,
    includeBottomEdges,
    fadeClosestVerticalEdge: true,
    closestVerticalAlpha: 0.18,
    modelScreenRects,
    frontTopCornerAlpha,
    viewportWidth,
    viewportHeight,
    fadeNearWhenUncontained,
    buildingOccluders
  });
}

/**
 * Crisp proportional SVG isometric fallback when WebGL is unavailable (e.g. jsdom / restricted GPUs).
 */
function MobileIsoSvgFallback({
  primaryEntry,
  bearingDeg,
  sculptureCount,
  showcaseMode = false,
  isDesktop = false,
  sculptures = [],
  selectedSculptureId = '',
  highlightedSculptureId = '',
  hideLabelShareButtons = false,
  highlightLandShareButtons = false,
  landSelected = false,
  landLabelCopied: _landLabelCopied = false,
  onSelectLand = null,
  onSelectParcel = null,
  onOpenLandPreview = null,
  onCopyLandShareLink = null,
  onOpenAddLandItem = null,
  onOpenLandQr = null,
  canAddToPrimaryLand = null,
  isPrimaryLandOwner = false,
  onRenamePrimaryLand = null,
  canChatOnPrimaryLand = false,
  onOpenLandChat = null,
  onSelectSculpture = null,
  onShowSculptureDetails = null,
  onOpenSculptureView = null,
  onApprovePendingPreview = null,
  onRejectPendingPreview = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  canOwnerManageSculpture = null,
  onEditSculpture = null,
  onDeleteSculpture = null,
  onCopySculptureLink = null,
  copiedSculptureId = '',
  userLocation = null,
  unitSystem = 'metric',
  hideCallouts = false,
  isolateFocusedSculpture = false,
  declutterBusyLabels = false
}) {
  const vol = primaryEntry?.volume;
  const maxDim = vol
    ? Math.max(1.5, vol.widthMeters, vol.depthMeters, vol.heightMeters)
    : 10;
  const wScale = vol ? Math.max(26, (vol.widthMeters / maxDim) * 78) : 64;
  const dScale = vol ? Math.max(26, (vol.depthMeters / maxDim) * 78) : 64;
  const hScale = vol ? Math.max(22, (vol.heightMeters / maxDim) * 72) : 52;
  const cx = 180;
  const cy = 140;

  const iso = (x, y, z) => [cx + (x - y) * 0.866, cy + (x + y) * 0.5 - z];
  const hw = wScale / 2;
  const hd = dScale / 2;
  const b = [
    iso(-hw, -hd, 0),
    iso(hw, -hd, 0),
    iso(hw, hd, 0),
    iso(-hw, hd, 0)
  ];
  const t = [
    iso(-hw, -hd, hScale),
    iso(hw, -hd, hScale),
    iso(hw, hd, hScale),
    iso(-hw, hd, hScale)
  ];

  // Inner 10%-padded object silhouette centered inside the prism
  const objHw = hw / 1.2;
  const objHd = hd / 1.2;
  const objBase = (hScale - hScale / 1.2) / 2;
  const objTop = objBase + hScale / 1.2;
  const ob = [
    iso(-objHw, -objHd, objBase),
    iso(objHw, -objHd, objBase),
    iso(objHw, objHd, objBase),
    iso(-objHw, objHd, objBase)
  ];
  const ot = [
    iso(-objHw, -objHd, objTop),
    iso(objHw, -objHd, objTop),
    iso(objHw, objHd, objTop),
    iso(-objHw, objHd, objTop)
  ];

  const pts = (arr) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const primaryTheme = resolveLandColorTheme(primaryEntry?.parcel);
  const stroke = primaryTheme.outerColor;
  const fill = primaryTheme.fillRgba;
  const landName = primaryEntry
    ? showcaseMode
      ? resolveLandDisplayName(primaryEntry.parcel, { defaultName: 'Land' })
      : formatSimpleLandLabel(primaryEntry.parcel, primaryEntry.rankIndex, { maxLength: 24 })
    : '3D Land';
  const landDims = vol
    ? formatDimensionTriple(
        vol.widthMeters,
        vol.depthMeters,
        vol.heightMeters,
        unitSystem,
        { compact: true }
      )
    : '';
  const canShowAddBtn = Boolean(
    primaryEntry?.parcel &&
      onOpenAddLandItem &&
      (typeof canAddToPrimaryLand === 'boolean'
        ? canAddToPrimaryLand
        : showcaseMode || isLandPubliclyAddable(primaryEntry.parcel))
  );
  const label = landDims ? `${landName} · ${landDims}` : '3D Land View';

  const topCenterX = (t[0][0] + t[1][0] + t[2][0] + t[3][0]) / 4;
  const topCenterY = (t[0][1] + t[1][1] + t[2][1] + t[3][1]) / 4;
  const fallbackHostRef = useRef(null);
  const [fallbackBoxSize, setFallbackBoxSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = fallbackHostRef.current;
    if (!el) return undefined;
    const sync = () => {
      const r = el.getBoundingClientRect();
      const nw = Math.round(r.width);
      const nh = Math.round(r.height);
      setFallbackBoxSize((prev) => (prev.w === nw && prev.h === nh ? prev : { w: nw, h: nh }));
    };
    sync();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(sync);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);
  const showFallbackCornerPlus = Boolean(
    typeof onOpenAddLandItem === 'function' &&
      ((showcaseMode && isPrimaryLandOwner) || canShowAddBtn)
  );
  const isFallbackSoloPlus = Boolean(showcaseMode && showFallbackCornerPlus);
  const fallbackPinH = isFallbackSoloPlus ? 32 : 36;
  const fallbackInsetPx = isFallbackSoloPlus ? 4 : 2;
  const hasFallbackSize = fallbackBoxSize.w > 0 && fallbackBoxSize.h > 0;
  const fallbackScale = hasFallbackSize
    ? Math.min(fallbackBoxSize.w / 360, fallbackBoxSize.h / 220)
    : 1;
  const fallbackOffX = hasFallbackSize ? (fallbackBoxSize.w - 360 * fallbackScale) / 2 : 0;
  const fallbackOffY = hasFallbackSize ? (fallbackBoxSize.h - 220 * fallbackScale) / 2 : 0;
  const fallbackPinLeftStyle = hasFallbackSize
    ? `${Math.round(fallbackOffX + topCenterX * fallbackScale)}px`
    : '50%';
  const fallbackPinTopPx = hasFallbackSize
    ? Math.max(14, Math.round(fallbackOffY + 46 * fallbackScale - fallbackPinH))
    : 14;
  const fallbackLineTopY = hasFallbackSize
    ? Math.min(
        topCenterY - 2,
        (fallbackPinTopPx + fallbackPinH - fallbackInsetPx - fallbackOffY) / fallbackScale
      )
    : 46;

  const [localCopiedSculptureId, setLocalCopiedSculptureId] = useState('');
  const activeCopiedSculptureId = copiedSculptureId || localCopiedSculptureId;
  const handleShareSculpture = useCallback(
    async (sc) => {
      if (!sc?.id) return;
      if (typeof onCopySculptureLink === 'function') {
        await onCopySculptureLink(sc);
        return;
      }
      const shareUrl =
        buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
      if (!shareUrl) return;
      await copyToClipboard(shareUrl);
      setLocalCopiedSculptureId(sc.id);
      notifySettingsSaved(`Copied share link for "${sc.title || '3D Artwork'}"`);
      setTimeout(() => {
        setLocalCopiedSculptureId((cur) => (cur === sc.id ? '' : cur));
      }, 1800);
    },
    [onCopySculptureLink]
  );

  const isIsolating = Boolean(isolateFocusedSculpture && selectedSculptureId);
  const shouldDeclutter = Boolean(showcaseMode || declutterBusyLabels);
  const fallbackCalloutSculptures = isIsolating
    ? filterIsolatedFocusedSculptures(sculptures, {
        isolateFocusedSculpture: true,
        focusedSculptureId: selectedSculptureId
      })
    : shouldDeclutter
      ? selectVisibleCanvasCalloutSculptures(sculptures, {
          selectedSculptureId: selectedSculptureId || highlightedSculptureId || ''
        })
      : sculptures;
  const fallbackHasPendingPreview = (fallbackCalloutSculptures || []).some(
    (sc) => sc && !sc.hidden && sc.isPendingPreview
  );
  const suppressShareButtons = Boolean(hideLabelShareButtons || fallbackHasPendingPreview);
  const shouldHighlightLandShare = Boolean(highlightLandShareButtons && !suppressShareButtons);
  const fallbackLandBox = buildProjectedLandBox([...b, ...t]);
  const fallbackAvoidRects = !isIsolating && primaryEntry ? [{ x: 64, y: 8, w: 232, h: 36 }] : [];
  const fallbackOwnerBtnCount =
    (onEditSculpture ? 1 : 0) + (onDeleteSculpture ? 1 : 0);
  const fallbackCallouts =
    !hideCallouts && (showcaseMode || fallbackCalloutSculptures.length > 0)
      ? computeSideArtworkCallouts({
          sculptures: fallbackCalloutSculptures,
          volume: vol,
          viewportWidth: 360,
          viewportHeight: 220,
          selectedSculptureId,
          topInsetPx: 48,
          bottomInsetPx: 34,
          marginPx: 8,
          gapPx: 6,
          landBox: fallbackLandBox,
          dockOutsideBox: Boolean(isDesktop),
          boxGapPx: 14,
          avoidRects: fallbackAvoidRects,
          hasPendingQuickActions: Boolean(onApprovePendingPreview || onRejectPendingPreview),
          hideShareButtons: suppressShareButtons,
          getExtraChromePx: (sc) =>
            isDesktop && fallbackOwnerBtnCount > 0 && canOwnerManageSculpture?.(sc)
              ? fallbackOwnerBtnCount * 24 + 4
              : 0,
          projectScreenPt: (_lng, _lat, _alt, _sc, idx, total) => {
            const frac = total <= 1 ? 0 : idx / (total - 1) - 0.5;
            return {
              x: cx + frac * objHw * 0.9,
              y: cy - hScale * 0.45 + (idx % 2 === 0 ? -6 : 6)
            };
          }
        })
      : [];

  return (
    <div ref={fallbackHostRef} className="mobile-iso-fallback" data-testid="mobile-iso-svg-fallback">
      <svg viewBox="0 0 360 220" width="100%" height="100%" aria-hidden="true">
        <defs>
          <pattern id="mobileIsoGrid" width="22" height="22" patternUnits="userSpaceOnUse">
            <path
              d="M 22 0 L 0 0 0 22"
              fill="none"
              stroke="rgba(148,163,184,0.12)"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect width="360" height="220" fill="url(#mobileIsoGrid)" />
        {/* Base polygon fill + far-side back edges faded >= 25% */}
        <polygon points={pts(b)} fill={fill} stroke="none" />
        <line x1={b[0][0]} y1={b[0][1]} x2={b[1][0]} y2={b[1][1]} stroke={stroke} strokeWidth="1.2" opacity="0.42" />
        <line x1={b[0][0]} y1={b[0][1]} x2={b[3][0]} y2={b[3][1]} stroke={stroke} strokeWidth="1.2" opacity="0.42" />
        <line x1={b[0][0]} y1={b[0][1]} x2={t[0][0]} y2={t[0][1]} stroke={stroke} strokeWidth="1.1" opacity="0.4" />
        <line x1={t[0][0]} y1={t[0][1]} x2={t[1][0]} y2={t[1][1]} stroke={stroke} strokeWidth="1.2" opacity="0.46" />
        <line x1={t[0][0]} y1={t[0][1]} x2={t[3][0]} y2={t[3][1]} stroke={stroke} strokeWidth="1.2" opacity="0.46" />
        {sculptureCount > 0 && (
          <>
            <polygon
              points={pts(ob)}
              fill="rgba(255, 62, 127, 0.35)"
              stroke="#ff3e7f"
              strokeWidth="1.1"
            />
            <polygon
              points={pts([ob[1], ob[2], ot[2], ot[1]])}
              fill="rgba(255, 209, 102, 0.48)"
              stroke="#ffd166"
              strokeWidth="1"
            />
            <polygon
              points={pts([ob[2], ob[3], ot[3], ot[2]])}
              fill="rgba(255, 62, 127, 0.45)"
              stroke="#ff7eb3"
              strokeWidth="1"
            />
            <polygon
              points={pts(ot)}
              fill="rgba(255, 209, 102, 0.65)"
              stroke="#fff3c4"
              strokeWidth="1.1"
            />
          </>
        )}
        {/* Bottom floor stays strictly behind the 3D sculpture — never paint pink fills in the foreground */}
        {/* Front-side boundary edges closest to viewer (crisp 100%) */}
        <line x1={b[1][0]} y1={b[1][1]} x2={b[2][0]} y2={b[2][1]} stroke={stroke} strokeWidth="2.0" opacity="1" />
        <line x1={b[2][0]} y1={b[2][1]} x2={b[3][0]} y2={b[3][1]} stroke={stroke} strokeWidth="2.0" opacity="1" />
        <line x1={b[1][0]} y1={b[1][1]} x2={t[1][0]} y2={t[1][1]} stroke={stroke} strokeWidth="1.6" opacity="0.84" />
        <line x1={b[3][0]} y1={b[3][1]} x2={t[3][0]} y2={t[3][1]} stroke={stroke} strokeWidth="1.6" opacity="0.84" />
        {/* Closest front vertical corner bar faded so interior models remain clearly visible */}
        <line x1={b[2][0]} y1={b[2][1]} x2={t[2][0]} y2={t[2][1]} stroke={stroke} strokeWidth="1.35" opacity="0.2" data-front-vertical-bar="true" />
        <line x1={t[1][0]} y1={t[1][1]} x2={t[2][0]} y2={t[2][1]} stroke="#eafffc" strokeWidth="1.9" opacity="1" />
        <line x1={t[2][0]} y1={t[2][1]} x2={t[3][0]} y2={t[3][1]} stroke="#eafffc" strokeWidth="1.9" opacity="1" />
        {!hideCallouts && !isIsolating && primaryEntry ? (
          <>
            <line
              data-testid="plot-land-leader-line"
              data-target="top-center"
              x1={topCenterX}
              y1={fallbackLineTopY}
              x2={topCenterX}
              y2={topCenterY}
              stroke={landSelected ? '#ffd166' : stroke}
              strokeWidth="1.4"
            />
            <circle cx={topCenterX} cy={topCenterY} r="2.6" fill="#ffffff" />
          </>
        ) : !hideCallouts && !isIsolating ? (
          <text
            x={topCenterX}
            y={Math.max(22, t[0][1] - 10)}
            textAnchor="middle"
            fill="#eafffc"
            fontSize="11"
            fontFamily="monospace"
            fontWeight="700"
          >
            {`${label} · ${Math.round(bearingDeg)}°`}
          </text>
        ) : null}
        {fallbackCallouts.map((c, idx) => {
          const isJustApproved = Boolean(
            highlightedSculptureId && c.sculptureId === highlightedSculptureId
          );
          const lineColor = c.isPendingPreview
            ? '#ffd166'
            : isJustApproved
              ? '#34f5a8'
              : c.isSelected
                ? '#ffd166'
                : '#00f5d4';
          const gradId = `isoFallbackLeaderGrad-${idx}`;
          const hasBoxEntry =
            c.boxEntry && !c.boxEntry.fromInside && Number.isFinite(c.boxEntry.x) && Number.isFinite(c.boxEntry.y);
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
                      <stop offset="0%" stopColor={lineColor} stopOpacity={c.isSelected ? '0.68' : '0.56'} />
                      <stop offset="55%" stopColor={lineColor} stopOpacity={c.isSelected ? '0.38' : '0.28'} />
                      <stop offset="100%" stopColor={lineColor} stopOpacity={c.isSelected ? '0.28' : '0.2'} />
                    </linearGradient>
                  </defs>
                  <polyline
                    points={
                      Array.isArray(c.boxEntry.outsidePoints) && c.boxEntry.outsidePoints.length >= 2
                        ? formatLeaderPolylinePoints(c.boxEntry.outsidePoints)
                        : c.boxEntry.segment === 'stub'
                          ? `${c.fromX},${c.fromY} ${c.boxEntry.x},${c.boxEntry.y}`
                          : `${c.fromX},${c.fromY} ${c.elbowX},${c.elbowY} ${c.boxEntry.x},${c.boxEntry.y}`
                    }
                    fill="none"
                    stroke={lineColor}
                    strokeOpacity="0.92"
                    strokeWidth={c.isPendingPreview || c.isSelected ? '1.7' : '1.2'}
                    strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                  />
                  <polyline
                    points={
                      Array.isArray(c.boxEntry.insidePoints) && c.boxEntry.insidePoints.length >= 2
                        ? formatLeaderPolylinePoints(c.boxEntry.insidePoints)
                        : c.boxEntry.segment === 'stub'
                          ? `${c.boxEntry.x},${c.boxEntry.y} ${c.elbowX},${c.elbowY} ${c.targetX},${c.targetY}`
                          : `${c.boxEntry.x},${c.boxEntry.y} ${c.targetX},${c.targetY}`
                    }
                    fill="none"
                    stroke={`url(#${gradId})`}
                    strokeWidth={c.isPendingPreview || c.isSelected ? '1.45' : '1.05'}
                    strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                  />
                </>
              ) : (
                <polyline
                  points={
                    Array.isArray(c.leaderPoints) && c.leaderPoints.length >= 2
                      ? formatLeaderPolylinePoints(c.leaderPoints)
                      : `${c.fromX},${c.fromY} ${c.elbowX},${c.elbowY} ${c.targetX},${c.targetY}`
                  }
                  fill="none"
                  stroke={lineColor}
                  strokeOpacity={c.fadeInsideBox ? '0.5' : '0.92'}
                  strokeWidth={c.isPendingPreview || c.isSelected ? '1.6' : '1.15'}
                  strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
                />
              )}
              <circle
                cx={c.targetX}
                cy={c.targetY}
                r={c.isPendingPreview || c.isSelected ? '3.1' : '2.2'}
                fill={c.isPendingPreview || c.isSelected ? '#ffd166' : '#eafffc'}
                fillOpacity="0.82"
              />
            </g>
          );
        })}
      </svg>

      {!hideCallouts && ((!isIsolating && primaryEntry) || fallbackCallouts.length > 0) && (
        <div className="plot-iso-callout-layer" data-testid="plot-iso-callout-layer">
          {!isIsolating && primaryEntry && (() => {
            const isEmptyLand = Number(sculptureCount || 0) === 0;
            const navAccess = showcaseMode
              ? evaluateMobileLandDirectionsAccess({
                  parcel: primaryEntry.parcel,
                  userLocation
                })
              : null;
            const navUrl =
              showcaseMode && navAccess?.withinDirectionsRange
                ? navAccess.googleMapsUrl ||
                  buildGoogleMapsLandUrl(
                    primaryEntry.volume?.centerLat ?? primaryEntry.parcel?.centerLat,
                    primaryEntry.volume?.centerLng ?? primaryEntry.parcel?.centerLng
                  )
                : '';
            const showCornerPlus = showFallbackCornerPlus;
            const showInlineEdit = Boolean(
              showcaseMode && isPrimaryLandOwner && typeof onRenamePrimaryLand === 'function'
            );
            return (
              <div
                className={`plot-iso-land-label-stack ${isFallbackSoloPlus ? 'is-solo-plus-pin' : ''}`.trim()}
                data-solo-plus-pin={isFallbackSoloPlus ? 'true' : 'false'}
                data-land-label-pinned={!isDesktop ? 'top' : undefined}
                style={{ left: fallbackPinLeftStyle, top: fallbackPinTopPx, transform: 'translateX(-50%)' }}
              >
                <div className="map3d-land-label-pill-anchor">
                  <div
                    className={`plot-iso-land-label-pill is-focused ${landSelected ? 'is-selected' : ''} ${
                      primaryTheme.needsHumanArt ? 'is-needs-human-art' : 'is-permanent-land'
                    } ${isEmptyLand ? 'is-empty-land' : ''} ${
                      showcaseMode ? 'is-showcase-pill' : 'is-map-sheet-pill'
                    } ${suppressShareButtons ? 'is-preview-mode' : ''} ${
                      shouldHighlightLandShare ? 'has-share-highlight' : ''
                    }`.trim()}
                    data-focused="true"
                    data-empty-land={isEmptyLand ? 'true' : 'false'}
                    data-land-lifecycle={primaryTheme.status}
                    data-preview-mode={suppressShareButtons ? 'true' : undefined}
                    data-share-highlighted={shouldHighlightLandShare ? 'true' : undefined}
                  >
                  <button
                    type="button"
                    className={`plot-iso-land-label-btn ${landSelected ? 'is-selected' : ''}`}
                    data-testid="plot-land-label"
                    onClick={() => (onSelectLand || onSelectParcel)?.(primaryEntry.parcel)}
                    title={`Center ${landName}`}
                  >
                    <span className="plot-iso-land-dot" aria-hidden="true" />
                    <span className="plot-iso-land-label-text">
                      <span className="plot-iso-land-name">{landName}</span>
                    </span>
                  </button>
                  {!showcaseMode && typeof onOpenLandPreview === 'function' && (
                    <button
                      type="button"
                      className="plot-iso-land-details-btn"
                      data-testid="plot-land-label-details-btn"
                      aria-label={`Details — open full preview for ${landName}`}
                      title={`Open full preview & details for ${landName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenLandPreview(primaryEntry.parcel);
                      }}
                    >
                      Details
                    </button>
                  )}
                  {canChatOnPrimaryLand && typeof onOpenLandChat === 'function' && (
                    <button
                      type="button"
                      className="plot-iso-land-chat-btn"
                      data-testid="plot-land-label-chat-btn"
                      aria-label={`Enter Chat for ${landName}`}
                      title={`Enter Chat for ${landName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenLandChat(primaryEntry.parcel);
                      }}
                    >
                      <XeroIcon emoji="💬" size={16} />
                    </button>
                  )}
                  {navUrl && (
                    <a
                      href={navUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="plot-iso-land-nav-btn"
                      data-testid="plot-land-label-nav-btn"
                      aria-label={`Navigate to ${landName}`}
                      title={`Navigate to ${landName}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <XeroIcon emoji="🧭" size={15} />
                    </a>
                  )}
                  {showInlineEdit && (
                    <button
                      type="button"
                      className="plot-iso-land-edit-btn"
                      data-testid="plot-land-label-owner-rename-btn"
                      aria-label={`Rename or edit ${landName}`}
                      title={`Rename or edit ${landName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRenamePrimaryLand(primaryEntry.parcel);
                      }}
                    >
                      ✎
                    </button>
                  )}
                  <button
                    type="button"
                    className="plot-iso-land-qr-btn"
                    data-testid="plot-land-label-qr-btn"
                    aria-label={`Scan QR code for mobile directions to ${landName}`}
                    title={`Scan QR code on mobile camera for directions to ${landName}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenLandQr?.(primaryEntry.parcel);
                    }}
                  >
                    <BarcodeIcon size={15} />
                  </button>
                  {!suppressShareButtons && (
                    <button
                      type="button"
                      className={`plot-iso-land-share-btn ${
                        shouldHighlightLandShare ? 'is-share-highlighted' : ''
                      }`.trim()}
                      data-testid="plot-land-label-share-btn"
                      data-share-highlighted={shouldHighlightLandShare ? 'true' : undefined}
                      aria-label={`Share ${landName}`}
                      title={
                        shouldHighlightLandShare
                          ? `Model is live! Share ${landName}`
                          : `Share ${landName} (link, X, Instagram, QR & more)`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        const ogUrl = buildLandOgShareUrl({
                          parcelId: primaryEntry.parcel.parcelId,
                          customName: primaryEntry.parcel.customName || '',
                          landName
                        });
                        const opened = openShareHub({
                          kind: 'land',
                          parcelId: primaryEntry.parcel.parcelId,
                          parcel: primaryEntry.parcel,
                          title: landName,
                          landName,
                          subtitle: primaryEntry.parcel.parcelId,
                          shareUrl: ogUrl,
                          isOwnLand: isPrimaryLandOwner,
                          onOpenQrModal: () => onOpenLandQr?.(primaryEntry.parcel)
                        });
                        if (!opened) onCopyLandShareLink?.(primaryEntry.parcel);
                      }}
                    >
                      <ShareIcon size={15} />
                    </button>
                  )}
                  </div>
                  {showCornerPlus && (
                    <button
                      type="button"
                      className={`map3d-owned-plus-btn map3d-land-label-corner-plus ${
                        primaryEntry.parcel?.frozen ? 'is-frozen' : ''
                      } ${isPrimaryLandOwner ? '' : 'is-public'}`.trim()}
                      data-testid="plot-land-label-owner-add-btn"
                      aria-label={`Add 3D model to ${landName}`}
                      title={`Add 3D model to ${landName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAddLandItem(primaryEntry.parcel.parcelId);
                      }}
                    >
                      {primaryEntry.parcel?.frozen ? '+❄️' : '+'}
                    </button>
                  )}
                </div>
              </div>
            );
          })()}
          {fallbackCallouts.map((c) => {
            const isJustApproved = Boolean(
              highlightedSculptureId && c.sculptureId === highlightedSculptureId
            );
            const sizeClass =
              c.sizeTier === 'preview-lg'
                ? 'is-callout-lg is-callout-preview-lg'
                : c.sizeTier === 'large'
                  ? 'is-callout-lg'
                  : 'is-callout-sm';
            const isCopied = activeCopiedSculptureId === c.sculptureId;
            const pendingReqId = c.isPendingPreview
              ? String(
                  c.pendingRequestId ||
                    c.sculpture?.pendingRequestId ||
                    c.sculpture?.pendingRequest?.id ||
                    ''
                ).trim()
              : '';
            const isPendingBusy = Boolean(pendingReqId && pendingActionBusyId === pendingReqId);
            const isPendingRejecting = isPendingBusy && pendingActionBusyType === 'reject';
            const isPendingApproving = isPendingBusy && pendingActionBusyType === 'approve';
            const isPendingSlow = Boolean(
              isPendingRejecting && pendingActionSlowId === pendingReqId
            );
            return (
            <div
              key={c.sculptureId}
              className={`plot-iso-artwork-callout is-${c.side} ${
                c.side === 'center' ? 'is-svg-fallback' : ''
              } ${sizeClass} ${c.isSelected ? 'is-selected' : ''} ${
                c.isPendingPreview ? 'is-pending-preview' : ''
              } ${isJustApproved ? 'is-just-approved' : ''} ${
                isPendingRejecting ? 'is-pending-rejecting' : ''
              } ${isPendingApproving ? 'is-pending-approving' : ''} ${
                isPendingSlow ? 'is-pending-slow' : ''
              }`.trim()}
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
                left: c.side === 'center' ? '50%' : c.side === 'left' ? 8 : undefined,
                right: c.side === 'right' ? 8 : undefined,
                width: c.width ? `${c.width}px` : undefined,
                top: `${Math.round((c.y / 220) * 100)}%`
              }}
            >
              <button
                type="button"
                className="plot-iso-callout-main"
                data-testid={c.isPendingPreview ? 'plot-preview-label' : 'plot-artwork-label'}
                data-sculpture-id={c.sculptureId}
                data-callout-side={c.side}
                data-just-approved={isJustApproved ? 'true' : undefined}
                onClick={() => onSelectSculpture?.(c.sculpture)}
                title={
                  c.isPendingPreview
                    ? `Preview (Pending Approval) — "${c.title}". Click to inspect & approve.`
                    : c.isSelected && onOpenSculptureView
                      ? `Open 3D view of "${c.title}"`
                      : `Inspect "${c.title}"`
                }
              >
                <span className="plot-iso-callout-title-row">
                  {c.isPendingPreview && (
                    <span className="map-preview-pill" data-testid="map-preview-badge">
                      Preview
                    </span>
                  )}
                  {!c.isPendingPreview && isJustApproved && (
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
                  onOpenPreview={(scObj) => (onOpenSculptureView || onSelectSculpture)?.(scObj)}
                  onApprove={onApprovePendingPreview}
                  onReject={onRejectPendingPreview}
                  busyRequestId={pendingActionBusyId}
                  busyAction={pendingActionBusyType}
                  slowRequestId={pendingActionSlowId}
                />
              ) : (
                <>
                  {isDesktop &&
                    (onEditSculpture || onDeleteSculpture) &&
                    canOwnerManageSculpture?.(c.sculpture) && (
                    <span
                      className="plot-iso-owner-actions"
                      data-testid="plot-artwork-owner-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onEditSculpture && (
                        <button
                          type="button"
                          className="plot-iso-owner-action-btn"
                          data-testid="plot-artwork-label-edit-btn"
                          data-sculpture-id={c.sculptureId}
                          aria-label={`Edit ${c.title}`}
                          title={`Edit "${c.title}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditSculpture(c.sculpture);
                          }}
                        >
                          ✏️
                        </button>
                      )}
                      {onDeleteSculpture && (
                        <button
                          type="button"
                          className="plot-iso-owner-action-btn is-danger"
                          data-testid="plot-artwork-label-delete-btn"
                          data-sculpture-id={c.sculptureId}
                          aria-label={`Delete ${c.title}`}
                          title={`Delete "${c.title}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteSculpture(c.sculpture);
                          }}
                        >
                          🗑️
                        </button>
                      )}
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
                      (onShowSculptureDetails || onOpenSculptureView || onSelectSculpture)?.(
                        c.sculpture
                      );
                    }}
                  >
                    <XeroIcon emoji="👀" size={c.sizeTier === 'large' ? 13 : 11} />
                  </button>
                  {!suppressShareButtons && (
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
                          parcelId: c.sculpture?.parcelId || primaryEntry?.parcel?.parcelId || '',
                          title: c.title || '3D Artwork',
                          landName: c.sculpture?.parcelName || '',
                          shareUrl: c.shareUrl || c.sculptureUrl,
                          isOwnLand: isPrimaryLandOwner
                        });
                        if (!opened) handleShareSculpture(c.sculpture);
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
                      const openHandler = onOpenSculptureView || onSelectSculpture;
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
    </div>
  );
}

export default function MobileIsometricMap({
  parcels = [],
  sculptures = [],
  userLocation = null,
  selectedParcelId = '',
  selectedSculptureId = '',
  isolateFocusedSculpture = false,
  declutterBusyLabels = false,
  onBrowseBusyLandObjects = null,
  highlightedSculptureId = '',
  hideLabelShareButtons = false,
  highlightLandShareButtons = false,
  focusParcelTick = 0,
  focusSculptureTick = 0,
  onResetObjectFocus = null,
  isFullExpanded = false,
  isDesktop = false,
  showcaseMode = false,
  landSelected = false,
  initialView = null,
  onViewportChange = null,
  onToggle2D,
  onToggleFullMap = null,
  onSelectParcel = null,
  onSelectLand = null,
  onOpenLandPreview = null,
  onCopyLandShareLink = null,
  onOpenAddLandItem = null,
  canAddToPrimaryLand = null,
  isPrimaryLandOwner = false,
  onRenamePrimaryLand = null,
  canChatOnPrimaryLand = false,
  onOpenLandChat = null,
  onSelectSculpture = null,
  onShowSculptureDetails = null,
  onOpenSculptureView = null,
  onApprovePendingPreview = null,
  onRejectPendingPreview = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  canOwnerManageSculpture = null,
  onEditSculpture = null,
  onDeleteSculpture = null,
  onCopySculptureLink = null,
  copiedSculptureId = '',
  hideControls = false,
  hideFloatingButtons = false,
  viewLabel = '',
  showResetOriginButton = false,
  searchFocusLocation = null,
  showLabels = null,
  onToggleLabels = null,
  topSafeInsetPx = null,
  bottomSafeInsetPx = null
}) {
  const topSafeInsetRef = useRef(topSafeInsetPx);
  const bottomSafeInsetRef = useRef(bottomSafeInsetPx);
  useEffect(() => {
    topSafeInsetRef.current = topSafeInsetPx;
    bottomSafeInsetRef.current = bottomSafeInsetPx;
  }, [topSafeInsetPx, bottomSafeInsetPx]);
  const [internalShowLabels, setInternalShowLabels] = useState(true);
  const effectiveShowLabels = typeof showLabels === 'boolean' ? showLabels : internalShowLabels;
  const effectiveShowLabelsRef = useRef(effectiveShowLabels);
  useEffect(() => {
    effectiveShowLabelsRef.current = effectiveShowLabels;
  }, [effectiveShowLabels]);
  const handleToggleLabels = useCallback(
    (nextVal) => {
      const next = typeof nextVal === 'boolean' ? nextVal : !effectiveShowLabelsRef.current;
      if (typeof onToggleLabels === 'function') {
        onToggleLabels(next);
      } else {
        setInternalShowLabels(next);
      }
    },
    [onToggleLabels]
  );
  const hasPendingQuickActions = Boolean(
    typeof onApprovePendingPreview === 'function' || typeof onRejectPendingPreview === 'function'
  );
  const hasPendingQuickActionsRef = useRef(hasPendingQuickActions);
  useEffect(() => {
    hasPendingQuickActionsRef.current = hasPendingQuickActions;
  }, [hasPendingQuickActions]);
  const rootRef = useRef(null);
  const mapHostRef = useRef(null);
  const wireCanvasRef = useRef(null);
  const mapRef = useRef(null);
  const maplibreRef = useRef(null);
  const styleReadyRef = useRef(false);
  const fallbackAppliedRef = useRef(false);
  const parcelFloorFadeRef = useRef(new Map());
  const lastSearchFocusTsRef = useRef(0);
  const isFullExpandedRef = useRef(Boolean(isFullExpanded));
  const isDesktopRef = useRef(Boolean(isDesktop));
  const initialViewRef = useRef(initialView);
  const onViewportChangeRef = useRef(onViewportChange);
  const lastHandledFocusTickRef = useRef(focusParcelTick);
  const lastHandledSculptureFocusTickRef = useRef(0);
  const hasInitialSavedView = Boolean(
    initialView &&
      Number.isFinite(Number(initialView.lat)) &&
      Number.isFinite(Number(initialView.lng))
  );
  const lastFittedParcelIdRef = useRef(
    hasInitialSavedView ? selectedParcelId || '__saved__' : ''
  );
  const lastExplicitSelectedIdRef = useRef(String(selectedParcelId || '').trim());
  const userMovedRef = useRef(hasInitialSavedView);
  const userDraggedRef = useRef(hasInitialSavedView);
  const userMovePendingRef = useRef(false);
  const suppressMoveFlagRef = useRef(false);
  const suppressMoveTimerRef = useRef(null);
  const clearSuppressMove = useCallback(() => {
    if (suppressMoveTimerRef.current) {
      clearTimeout(suppressMoveTimerRef.current);
      suppressMoveTimerRef.current = null;
    }
    suppressMoveFlagRef.current = false;
  }, []);
  const beginSuppressMove = useCallback((durationMs = 80) => {
    if (suppressMoveTimerRef.current) {
      clearTimeout(suppressMoveTimerRef.current);
    }
    suppressMoveFlagRef.current = true;
    suppressMoveTimerRef.current = setTimeout(() => {
      suppressMoveTimerRef.current = null;
      suppressMoveFlagRef.current = false;
    }, durationMs);
  }, []);

  useEffect(() => {
    isFullExpandedRef.current = Boolean(isFullExpanded);
  }, [isFullExpanded]);
  useEffect(() => {
    isDesktopRef.current = Boolean(isDesktop);
  }, [isDesktop]);
  useEffect(() => {
    initialViewRef.current = initialView;
  }, [initialView]);
  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  const [webglAvailable, setWebglAvailable] = useState(() => hasWebGLSupport());
  const [webglLost, setWebglLost] = useState(false);
  const [mapRemountNonce, setMapRemountNonce] = useState(0);
  const [mapReady, setMapReady] = useState(false);
  const lowPowerModeRef = useRef(false);
  const contextLossCountRef = useRef(0);
  const lastCameraViewRef = useRef(null);
  const prevFullExpandedRef = useRef(Boolean(isFullExpanded));
  const { mapTheme, isDarkMap, toggleMapTheme } = useMapTheme();
  const mapThemeRef = useRef(mapTheme);
  const appliedMapThemeRef = useRef(mapTheme);
  useEffect(() => {
    mapThemeRef.current = mapTheme;
  }, [mapTheme]);
  const [liveBearing, setLiveBearing] = useState(-45);
  const [liveZoom, setLiveZoom] = useState(19);
  const [fittedToModels, setFittedToModels] = useState(false);
  const [hydrationVersion, setHydrationVersion] = useState(0);
  const [hydratingModelsCount, setHydratingModelsCount] = useState(0);
  const [visibleParcelIdsForHydration, setVisibleParcelIdsForHydration] = useState([]);
  const [loadedThree3dCount, setLoadedThree3dCount] = useState(0);
  const [threeLoadingCount, setThreeLoadingCount] = useState(0);
  const [neighborArrows, setNeighborArrows] = useState([]);
  const [stageDims, setStageDims] = useState({ width: 360, height: 240 });
  const neighborArrowsSigRef = useRef('');
  const threeLayerRef = useRef(null);
  const asyncModelRefitParcelRef = useRef('');
  const visibleParcelIdsRef = useRef(null);
  const visibleParcelSigRef = useRef('');
  const overviewZoomActiveRef = useRef(false);
  const syncMapSourcesRef = useRef(null);
  const visibleSyncRafRef = useRef(0);
  const landLabelBtnRef = useRef(null);
  const calloutBtnMapRef = useRef(new Map());
  const latestCalloutsRef = useRef([]);
  const showcaseModeRef = useRef(showcaseMode);
  const hideControlsRef = useRef(hideControls);
  const landSelectedRef = useRef(landSelected);
  const onSelectLandRef = useRef(onSelectLand);
  const [localCopiedSculptureId, setLocalCopiedSculptureId] = useState('');
  const activeCopiedSculptureId = copiedSculptureId || localCopiedSculptureId;
  const handleShareSculpture = useCallback(
    async (sc) => {
      if (!sc?.id) return;
      if (typeof onCopySculptureLink === 'function') {
        await onCopySculptureLink(sc);
        return;
      }
      const shareUrl =
        buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
      if (!shareUrl) return;
      await copyToClipboard(shareUrl);
      setLocalCopiedSculptureId(sc.id);
      notifySettingsSaved(`Copied share link for "${sc.title || '3D Artwork'}"`);
      setTimeout(() => {
        setLocalCopiedSculptureId((cur) => (cur === sc.id ? '' : cur));
      }, 1800);
    },
    [onCopySculptureLink]
  );

  const ownerActionMetaRef = useRef({
    canManage: canOwnerManageSculpture,
    btnCount: (onEditSculpture ? 1 : 0) + (onDeleteSculpture ? 1 : 0)
  });

  useEffect(() => {
    showcaseModeRef.current = showcaseMode;
    hideControlsRef.current = Boolean(hideControls);
    landSelectedRef.current = landSelected;
    onSelectLandRef.current = onSelectLand;
    ownerActionMetaRef.current = {
      canManage: canOwnerManageSculpture,
      btnCount: (onEditSculpture ? 1 : 0) + (onDeleteSculpture ? 1 : 0)
    };
  }, [
    canOwnerManageSculpture,
    hideControls,
    landSelected,
    onDeleteSculpture,
    onEditSculpture,
    onSelectLand,
    showcaseMode
  ]);

  // Resolve 3D volumes for all parcels
  const resolvedEntries = useMemo(() => {
    const out = [];
    for (let i = 0; i < (parcels || []).length; i++) {
      const p = parcels[i];
      if (!p?.parcelId) continue;
      const vol = resolveParcelVolume(p);
      if (vol) out.push({ parcel: p, volume: vol, rankIndex: i });
    }
    return out;
  }, [parcels]);

  const effectiveSelectedId = useMemo(() => {
    if (selectedParcelId && resolvedEntries.some((e) => e.parcel.parcelId === selectedParcelId)) {
      return selectedParcelId;
    }
    const scParcelId = sculptures.find((s) => s.id === selectedSculptureId)?.parcelId || '';
    if (scParcelId && resolvedEntries.some((e) => e.parcel.parcelId === scParcelId)) {
      return scParcelId;
    }
    return resolvedEntries[0]?.parcel?.parcelId || '';
  }, [resolvedEntries, sculptures, selectedParcelId, selectedSculptureId]);

  const primaryEntry = useMemo(
    () =>
      resolvedEntries.find((e) => e.parcel.parcelId === effectiveSelectedId) ||
      resolvedEntries[0] ||
      null,
    [effectiveSelectedId, resolvedEntries]
  );

  const primaryCoords = primaryEntry?.volume
    ? { lat: primaryEntry.volume.centerLat, lng: primaryEntry.volume.centerLng }
    : null;
  const { unitSystem } = useMeasurementUnits(userLocation, primaryCoords);
  const unitSystemRef = useRef(unitSystem);
  useEffect(() => {
    unitSystemRef.current = unitSystem;
  }, [unitSystem]);

  const otherEntries = useMemo(
    () =>
      resolvedEntries.filter(
        (e) => e.parcel.parcelId && e.parcel.parcelId !== primaryEntry?.parcel?.parcelId
      ),
    [primaryEntry?.parcel?.parcelId, resolvedEntries]
  );

  // Merge cached full voxel arrays into sculptures so drawn objects render in full 3D inside their land
  const hydratedSculptures = useMemo(() => {
    void hydrationVersion;
    return (sculptures || []).map((sc) => {
      if (!sc || !sc.id) return sc;
      if (Array.isArray(sc.voxels) && sc.voxels.length > 0) return sc;
      const cached = voxelHydrationCache.get(sc.id);
      if (Array.isArray(cached) && cached.length > 0) {
        return { ...sc, voxels: cached };
      }
      return sc;
    });
  }, [sculptures, hydrationVersion]);

  // Lazily hydrate voxels STRICTLY for the focused land and currently visible in-view lands
  // (never downloading off-screen voxel payloads that the user cannot see).
  useEffect(() => {
    const primaryPid = String(primaryEntry?.parcel?.parcelId || '').toUpperCase();
    const visibleHydrateSet = new Set(
      (visibleParcelIdsForHydration || []).map((id) => String(id || '').toUpperCase()).filter(Boolean)
    );
    const hasScope = Boolean(primaryPid || visibleHydrateSet.size > 0);
    if (!hasScope) return undefined;

    const scoped = (sculptures || []).filter((sc) => {
      if (!sc || !sc.id || sc.isPendingPreview || sc.hidden) return false;
      const pid = String(sc.parcelId || '').toUpperCase();
      if (!pid) return true;
      if (visibleHydrateSet.size > 0 && visibleHydrateSet.has(pid)) return true;
      if (primaryPid && pid === primaryPid) return true;
      return false;
    });

    const prioritized = scoped.sort((a, b) => {
      const aPid = String(a?.parcelId || '').toUpperCase();
      const bPid = String(b?.parcelId || '').toUpperCase();
      const aPrimary = primaryPid && aPid === primaryPid ? 2 : visibleHydrateSet.has(aPid) ? 1 : 0;
      const bPrimary = primaryPid && bPid === primaryPid ? 2 : visibleHydrateSet.has(bPid) ? 1 : 0;
      return bPrimary - aPrimary;
    });

    const maxHydrateTargets = visibleHydrateSet.size > 1 ? 10 : 16;
    const targets = prioritized
      .filter(
        (sc) =>
          sc.modelType !== 'custom-3d' &&
          (!Array.isArray(sc.voxels) || sc.voxels.length === 0) &&
          !voxelHydrationCache.has(sc.id) &&
          !voxelHydrationInFlight.has(sc.id)
      )
      .slice(0, maxHydrateTargets);

    if (targets.length === 0) return undefined;
    let cancelled = false;
    setHydratingModelsCount((c) => c + targets.length);

    for (const sc of targets) {
      voxelHydrationInFlight.add(sc.id);
      api
        .getSculpture(sc.id)
        .then((res) => {
          const voxels = res?.sculpture?.voxels;
          if (Array.isArray(voxels) && voxels.length > 0) {
            writeBoundedVoxelCache(sc.id, voxels);
            if (!cancelled) setHydrationVersion((v) => v + 1);
          }
        })
        .catch(() => {})
        .finally(() => {
          voxelHydrationInFlight.delete(sc.id);
          if (!cancelled) {
            setHydratingModelsCount((c) => Math.max(0, c - 1));
          }
        });
    }

    return () => {
      cancelled = true;
      setHydratingModelsCount(0);
    };
  }, [primaryEntry?.parcel?.parcelId, visibleParcelIdsForHydration, sculptures, hydrationVersion]);

  // Synchronous refs for MapLibre render callbacks
  const entriesRef = useRef(resolvedEntries);
  const effectiveSelectedIdRef = useRef(effectiveSelectedId);
  const primaryEntryRef = useRef(primaryEntry);
  const otherEntriesRef = useRef(otherEntries);
  const hydratedSculpturesRef = useRef(hydratedSculptures);
  const selectedSculptureIdRef = useRef(selectedSculptureId);
  const isolateFocusedSculptureRef = useRef(Boolean(isolateFocusedSculpture && selectedSculptureId));
  const declutterBusyLabelsRef = useRef(Boolean(declutterBusyLabels));
  const highlightedSculptureIdRef = useRef(highlightedSculptureId);
  const hideLabelShareButtonsRef = useRef(Boolean(hideLabelShareButtons));
  const userLocationRef = useRef(userLocation);
  const bearingOffsetRef = useRef(0);
  const onSelectParcelRef = useRef(onSelectParcel);
  const onSelectSculptureRef = useRef(onSelectSculpture);
  const onToggle2DRef = useRef(onToggle2D);
  const latestLandHitTargetsRef = useRef([]);
  const latestSculptureHitTargetsRef = useRef([]);
  selectedSculptureIdRef.current = selectedSculptureId;
  isolateFocusedSculptureRef.current = Boolean(isolateFocusedSculpture && selectedSculptureId);
  declutterBusyLabelsRef.current = Boolean(declutterBusyLabels);

  useEffect(() => {
    entriesRef.current = resolvedEntries;
    effectiveSelectedIdRef.current = effectiveSelectedId;
    primaryEntryRef.current = primaryEntry;
    otherEntriesRef.current = otherEntries;
  }, [effectiveSelectedId, otherEntries, primaryEntry, resolvedEntries]);
  useEffect(() => {
    hydratedSculpturesRef.current = hydratedSculptures;
    selectedSculptureIdRef.current = selectedSculptureId;
    isolateFocusedSculptureRef.current = Boolean(isolateFocusedSculpture && selectedSculptureId);
    declutterBusyLabelsRef.current = Boolean(declutterBusyLabels);
    highlightedSculptureIdRef.current = highlightedSculptureId;
    hideLabelShareButtonsRef.current = Boolean(hideLabelShareButtons);
  }, [hydratedSculptures, selectedSculptureId, isolateFocusedSculpture, declutterBusyLabels, highlightedSculptureId, hideLabelShareButtons]);
  useEffect(() => {
    userLocationRef.current = userLocation;
  }, [userLocation]);
  useEffect(() => {
    onSelectParcelRef.current = onSelectParcel;
    onSelectSculptureRef.current = onSelectSculpture;
    onToggle2DRef.current = onToggle2D;
  }, [onSelectParcel, onSelectSculpture, onToggle2D]);

  const drawWireframes = useCallback(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    const canvas = wireCanvasRef.current;
    if (!map || !maplibregl || !canvas) return;

    const hostCanvas = map.getCanvas?.();
    const w = hostCanvas?.clientWidth || canvas.clientWidth || 0;
    const h = hostCanvas?.clientHeight || canvas.clientHeight || 0;
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const primary = primaryEntryRef.current;

    // Pass 1: In compact street-level focus, draw ONLY the focused land wireframe;
    // in Full View free-navigation mode OR when zoomed out to district/city overview,
    // draw all neighboring lands in view too so users can see every land, model & label.
    const mapPitch = Number(map.getPitch?.() || 0);
    const mapZoom = Number(map.getZoom?.() ?? 17);
    const mapCenter = typeof map.getCenter === 'function' ? map.getCenter() : null;
    const mapCenterCoords =
      mapCenter && Number.isFinite(Number(mapCenter.lat)) && Number.isFinite(Number(mapCenter.lng))
        ? { lat: Number(mapCenter.lat), lng: Number(mapCenter.lng) }
        : null;
    const zoomFadeBounds = resolveZoomAware3DFadeBounds({
      zoom: mapZoom,
      viewportWidth: w,
      viewportHeight: h,
      centerLat: mapCenterCoords?.lat
    });
    const isOverviewZoom = !showcaseModeRef.current && mapZoom < OVERVIEW_VISUAL_BOOST_MAX_ZOOM;
    const showOtherLands = Boolean(isFullExpandedRef.current || isOverviewZoom);
    let foregroundGroundPoint = null;
    if (mapPitch >= 2 && typeof map.unproject === 'function' && w > 0 && h > 0) {
      try {
        const fg = map.unproject([w * 0.5, h * 0.72]);
        if (fg && Number.isFinite(Number(fg.lat)) && Number.isFinite(Number(fg.lng))) {
          foregroundGroundPoint = { lat: Number(fg.lat), lng: Number(fg.lng) };
        }
      } catch {
        foregroundGroundPoint = null;
      }
    }
    const uLoc = userLocationRef.current;
    const userCoords =
      uLoc && Number.isFinite(Number(uLoc.lat)) && Number.isFinite(Number(uLoc.lng))
        ? { lat: Number(uLoc.lat), lng: Number(uLoc.lng) }
        : null;
    const userScreenPt =
      mapPitch >= 2 && userCoords
        ? projectLngLatAltToScreen(map, maplibregl, userCoords.lng, userCoords.lat, 0)
        : null;
    const primaryCoords =
      primary?.volume &&
      Number.isFinite(Number(primary.volume.centerLat)) &&
      Number.isFinite(Number(primary.volume.centerLng))
        ? { lat: Number(primary.volume.centerLat), lng: Number(primary.volume.centerLng) }
        : null;
    const primaryScreenPt =
      mapPitch >= 2 && primaryCoords
        ? projectLngLatAltToScreen(map, maplibregl, primaryCoords.lng, primaryCoords.lat, 0)
        : null;
    const fadeFocusOrigin =
      mapPitch >= 2
        ? resolveMapFadeFocusOrigin({
            userLocation: userCoords,
            userScreenPt,
            selectedParcelCoords: primaryCoords,
            selectedParcelScreenPt: primaryScreenPt,
            mapCenter: mapCenterCoords,
            foregroundGroundPoint,
            viewportWidth: w,
            viewportHeight: h
          })
        : null;
    const focusCenterPt =
      mapPitch >= 2 && fadeFocusOrigin
        ? projectLngLatAltToScreen(map, maplibregl, fadeFocusOrigin.lng, fadeFocusOrigin.lat, 0)
        : mapPitch >= 2 && mapCenterCoords
        ? projectLngLatAltToScreen(map, maplibregl, mapCenterCoords.lng, mapCenterCoords.lat, 0)
        : null;
    const focusDepth =
      focusCenterPt && focusCenterPt.visible && Number(focusCenterPt.depth) > 0
        ? Number(focusCenterPt.depth)
        : 0;
    const canSetFeatureState =
      Boolean(styleReadyRef.current) &&
      typeof map.setFeatureState === 'function' &&
      Boolean(map.getSource?.('mobile-iso-lands'));

    const pendingLabels = [];
    const parcelFadeMap = new Map();
    const visibleOnScreenParcelIds = [];
    const shownOnScreenParcelIds = new Set();
    const allVisiblePrismAvoidRects = [];
    const parcelIdsWithArt = new Set();
    const closest5IdSet = new Set(
      (threeLayerRef.current?.getClosestSculptureIds?.() || []).map((id) => String(id))
    );
    const closest5ParcelIds = new Set();
    for (const sc of hydratedSculpturesRef.current || []) {
      if (!sc || sc.hidden) continue;
      const spid = String(sc.parcelId || '').trim().toUpperCase();
      if (spid) {
        parcelIdsWithArt.add(spid);
        if (sc.id && closest5IdSet.has(String(sc.id))) {
          closest5ParcelIds.add(spid);
        }
      }
    }
    const screenMidX = w * 0.5;
    const screenMidY = h * 0.5;
    let primaryGeom = null;
    let primaryInViewport = false;
    let primaryOverviewScale = 1;
    let primaryOuterColor = '#ff1f8f';
    let primaryInnerColor = '#ffd6ec';

    const buildingOccluders =
      mapPitch >= 2
        ? collectProjectedBuildingOccluders(map, maplibregl, {
            showBuildings: true,
            viewportWidth: w,
            viewportHeight: h
          })
        : [];
    if (showOtherLands) {
      const projectedOthers = [];
      for (const other of otherEntriesRef.current || []) {
        if (!other?.volume) continue;
        const otherPid = other.parcel?.parcelId || other.volume?.parcelId || '';
        const otherPidUpper = String(otherPid || '').toUpperCase();
        let distanceMeters = null;
        if (
          fadeFocusOrigin &&
          Number.isFinite(Number(other.volume.centerLat)) &&
          Number.isFinite(Number(other.volume.centerLng))
        ) {
          const rawDist = haversineMeters(
            fadeFocusOrigin.lat,
            fadeFocusOrigin.lng,
            Number(other.volume.centerLat),
            Number(other.volume.centerLng)
          );
          const halfFootprint =
            Math.min(Number(other.volume.widthMeters || 0), Number(other.volume.depthMeters || 0)) * 0.5;
          distanceMeters = Math.max(0, rawDist - (Number.isFinite(halfFootprint) ? halfFootprint : 0));
        }
        const otherOverviewScale = !showcaseModeRef.current
          ? computeOverviewVisualScale({
              zoom: mapZoom,
              latitude: other.volume.centerLat,
              footprintMeters: Math.max(
                Number(other.volume.widthMeters || 14),
                Number(other.volume.depthMeters || 14)
              )
            })
          : 1;
        const renderOtherVol = scaleVolumeForOverview(other.volume, otherOverviewScale);
        const otherGeom = computePrismScreenGeometry(map, maplibregl, renderOtherVol);
        if (!otherGeom) {
          if (mapPitch >= 2 && otherPid) {
            const culledFade = compute3DLandDistanceFade({
              avgDepth: 0,
              focusDepth,
              pitchDeg: mapPitch,
              distanceMeters,
              blockFullMeters: zoomFadeBounds.blockFullMeters,
              blockFadeEndMeters: zoomFadeBounds.blockFadeEndMeters,
              isSelected: false
            });
            const culledAlpha = distanceMeters !== null ? culledFade.landAlpha : 0;
            if (otherPidUpper) parcelFadeMap.set(otherPidUpper, culledAlpha);
            if (canSetFeatureState) {
              const prevFade = parcelFloorFadeRef.current.get(otherPid);
              if (prevFade === undefined || Math.abs(prevFade - culledAlpha) >= 0.015) {
                parcelFloorFadeRef.current.set(otherPid, culledAlpha);
                try {
                  map.setFeatureState({ source: 'mobile-iso-lands', id: otherPid }, { fadeAlpha: culledAlpha });
                } catch {
                  // ignore while style reloads
                }
              }
            }
          }
          continue;
        }
        const otherTheme = resolveLandColorTheme(other.parcel);
        const otherOuter = otherTheme.outerColor;
        const otherInner = otherTheme.innerColor;
        const sb = otherGeom.screenBounds;
        const isInViewport = Boolean(
          sb && sb.maxX >= 0 && sb.minX <= w && sb.maxY >= 0 && sb.minY <= h
        );
        if (isInViewport && otherPidUpper) {
          visibleOnScreenParcelIds.push(otherPidUpper);
        }
        const rawDistFade = compute3DLandDistanceFade({
          avgDepth: otherGeom.avgDepth,
          focusDepth,
          pitchDeg: mapPitch,
          distanceMeters,
          screenCenterX: sb ? (sb.minX + sb.maxX) * 0.5 : otherGeom.topCenter?.x,
          screenCenterY: sb ? (sb.minY + sb.maxY) * 0.5 : otherGeom.topCenter?.y,
          viewportWidth: w,
          viewportHeight: h,
          blockFullMeters: zoomFadeBounds.blockFullMeters,
          blockFadeEndMeters: zoomFadeBounds.blockFadeEndMeters,
          isSelected: false
        });
        const distFade = !showcaseModeRef.current
          ? resolveVisibleParcelFadeOverride({
              rawDistFade,
              isInViewport,
              isMintLandView: false,
              hasRenderedModel: Boolean(otherPidUpper && closest5ParcelIds.has(otherPidUpper)),
              mapZoom
            })
          : rawDistFade;
        projectedOthers.push({
          other,
          otherPid,
          otherPidUpper,
          otherGeom,
          otherOverviewScale,
          otherOuter,
          otherInner,
          isInViewport,
          distFade
        });
      }
      // Draw farther lands first so closer boundaries stay crisp in front
      projectedOthers.sort((a, b) => (b.otherGeom.avgDepth || 0) - (a.otherGeom.avgDepth || 0));
      for (const {
        other,
        otherPid,
        otherPidUpper,
        otherGeom,
        otherOverviewScale,
        otherOuter,
        otherInner,
        isInViewport,
        distFade
      } of projectedOthers) {
        const landAlpha = distFade?.landAlpha ?? 1;
        if (otherPidUpper) parcelFadeMap.set(otherPidUpper, landAlpha);
        if (canSetFeatureState && otherPid) {
          const prevFade = parcelFloorFadeRef.current.get(otherPid);
          if (prevFade === undefined || Math.abs(prevFade - landAlpha) >= 0.015) {
            parcelFloorFadeRef.current.set(otherPid, landAlpha);
            try {
              map.setFeatureState({ source: 'mobile-iso-lands', id: otherPid }, { fadeAlpha: landAlpha });
            } catch {
              // ignore while style reloads
            }
          }
        }
        const isElevated = Number(other.volume?.baseAltitudeM || 0) > 0.25;
        const isOverviewBoosted = (otherOverviewScale || 1) > 1.05;
        if (
          (mapPitch >= 2 || isElevated || isOverviewBoosted) &&
          landAlpha > DEFAULT_3D_DISTANCE_FADE.minVisibleLandAlpha
        ) {
          if (isInViewport && otherPidUpper) {
            shownOnScreenParcelIds.add(otherPidUpper);
            const sb = otherGeom.screenBounds;
            if (sb && sb.maxX > sb.minX && sb.maxY > sb.minY) {
              allVisiblePrismAvoidRects.push({
                x: sb.minX,
                y: sb.minY,
                w: sb.maxX - sb.minX,
                h: sb.maxY - sb.minY
              });
            }
          }
          ctx.save();
          ctx.globalAlpha = landAlpha;
          drawMobilePrismWireframe(ctx, otherGeom, {
            outerColor: otherOuter,
            innerColor: otherInner,
            lineWidth: isOverviewBoosted ? 1.75 : 1.5,
            glowBlur: (isOverviewBoosted ? 10 : 8) * landAlpha,
            dashed: false,
            includeBottomEdges: isElevated || isOverviewBoosted,
            viewportWidth: w,
            viewportHeight: h,
            fadeNearWhenUncontained: true,
            buildingOccluders
          });
          ctx.restore();
        }
        const labelAlpha = distFade?.labelAlpha ?? 1;
        if (!isDesktopRef.current && labelAlpha > DEFAULT_3D_DISTANCE_FADE.minVisibleLabelAlpha) {
          const tc = otherGeom.topCenter;
          const screenDist =
            tc && Number.isFinite(tc.x) && Number.isFinite(tc.y)
              ? Math.hypot(tc.x - screenMidX, tc.y - screenMidY)
              : 1e6;
          pendingLabels.push({
            parcel: other.parcel,
            geom: otherGeom,
            outerColor: otherOuter,
            innerColor: otherInner,
            label: formatSimpleLandLabel(other.parcel, null),
            liftPx: 16,
            minY: 52,
            isPrimary: false,
            opacity: labelAlpha,
            hasArtwork: Boolean(
              (otherPidUpper && parcelIdsWithArt.has(otherPidUpper)) ||
                (Array.isArray(other.parcel?.sculptures) && other.parcel.sculptures.length > 0)
            ),
            screenDist
          });
        }
      }
    }

    if (primary?.volume) {
      const primaryPid = primary.parcel?.parcelId || primary.volume?.parcelId || '';
      const primaryPidUpper = String(primaryPid || '').toUpperCase();
      if (primaryPidUpper) parcelFadeMap.set(primaryPidUpper, 1);
      if (canSetFeatureState && primaryPid && parcelFloorFadeRef.current.get(primaryPid) !== 1) {
        parcelFloorFadeRef.current.set(primaryPid, 1);
        try {
          map.setFeatureState({ source: 'mobile-iso-lands', id: primaryPid }, { fadeAlpha: 1 });
        } catch {
          // ignore while style reloads
        }
      }
      primaryOverviewScale = !showcaseModeRef.current
        ? computeOverviewVisualScale({
            zoom: mapZoom,
            latitude: primary.volume.centerLat,
            footprintMeters: Math.max(
              Number(primary.volume.widthMeters || 14),
              Number(primary.volume.depthMeters || 14)
            )
          })
        : 1;
      const primaryRenderVol = scaleVolumeForOverview(primary.volume, primaryOverviewScale);
      const geom = computePrismScreenGeometry(map, maplibregl, primaryRenderVol);
      if (geom) {
        const sb = geom.screenBounds;
        primaryInViewport = Boolean(
          sb && sb.maxX >= 0 && sb.minX <= w && sb.maxY >= 0 && sb.minY <= h
        );
        if (primaryInViewport && primaryPidUpper) {
          visibleOnScreenParcelIds.push(primaryPidUpper);
          shownOnScreenParcelIds.add(primaryPidUpper);
          if (sb && sb.maxX > sb.minX && sb.maxY > sb.minY) {
            allVisiblePrismAvoidRects.push({
              x: sb.minX,
              y: sb.minY,
              w: sb.maxX - sb.minX,
              h: sb.maxY - sb.minY
            });
          }
        }
        const primaryTheme = resolveLandColorTheme(primary.parcel);
        const outerColor = primaryTheme.outerColor;
        const innerColor =
          landSelectedRef.current && showcaseModeRef.current && primaryTheme.isPermanent
            ? '#ffe0f2'
            : primaryTheme.innerColor;

        const isPrimaryElevated = Number(primary.volume?.baseAltitudeM || 0) > 0.25;
        const isPrimaryOverviewBoosted = primaryOverviewScale > 1.05;
        const primaryModelRectsForCornerFade = [];
        if (mapPitch >= 2 && primaryInViewport) {
          const pVol = primary.volume;
          const pRotDeg = Number(pVol?.rotationDeg || 0);
          const pBaseAlt = Number(pVol?.baseAltitudeM || 0);
          for (const sc of hydratedSculpturesRef.current || []) {
            if (!sc || sc.hidden || !sc.id) continue;
            if (primaryPid && sc.parcelId && sc.parcelId !== primaryPid) continue;
            const lt = threeLayerRef.current?.getTransform?.(sc.id) || null;
            const bDims = extractSculptureBaseDimensions(sc);
            const uScale = extractSculptureScale(sc);
            const rw = Math.max(0.4, Number(lt?.renderedSize?.x || 0) || bDims.width * uScale);
            const rd = Math.max(0.4, Number(lt?.renderedSize?.z || 0) || bDims.depth * uScale);
            const rh = Math.max(0.4, Number(lt?.renderedSize?.y || 0) || bDims.height * uScale);
            let sLat;
            let sLng;
            let sBaseAlt;
            if (lt && Number.isFinite(Number(lt.worldLat)) && Number.isFinite(Number(lt.worldLng))) {
              sLat = Number(lt.worldLat);
              sLng = Number(lt.worldLng);
              sBaseAlt = Math.max(0, Number(lt.altitudeMeters ?? pBaseAlt));
            } else {
              const wp = parcelLocalOffsetToWorldLatLng(
                Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : Number(pVol?.centerLat),
                Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : Number(pVol?.centerLng),
                Number(sc.anchorOffset?.dx || 0),
                Number(sc.anchorOffset?.dz || 0),
                pRotDeg
              );
              sLat = wp.lat;
              sLng = wp.lng;
              sBaseAlt = Math.max(0, pBaseAlt + Math.max(0, Number(sc.anchorOffset?.dy || 0)));
            }
            if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;
            const sTopAlt = sBaseAlt + rh;
            const hw = rw * 0.5;
            const hd = rd * 0.5;
            let rMinX = Infinity;
            let rMaxX = -Infinity;
            let rMinY = Infinity;
            let rMaxY = -Infinity;
            for (const [cdx, cdz] of [
              [-hw, -hd],
              [hw, -hd],
              [hw, hd],
              [-hw, hd]
            ]) {
              const cp = parcelLocalOffsetToWorldLatLng(sLat, sLng, cdx, cdz, pRotDeg);
              for (const altM of [sBaseAlt, sTopAlt]) {
                const sp = projectLngLatAltToScreen(map, maplibregl, cp.lng, cp.lat, altM);
                if (!sp || sp.visible === false || !Number.isFinite(sp.x) || !Number.isFinite(sp.y)) {
                  continue;
                }
                if (sp.x < rMinX) rMinX = sp.x;
                if (sp.x > rMaxX) rMaxX = sp.x;
                if (sp.y < rMinY) rMinY = sp.y;
                if (sp.y > rMaxY) rMaxY = sp.y;
              }
            }
            if (Number.isFinite(rMinX) && rMaxX > rMinX && rMaxY > rMinY) {
              primaryModelRectsForCornerFade.push({
                x: rMinX,
                y: rMinY,
                w: rMaxX - rMinX,
                h: rMaxY - rMinY
              });
            }
          }
        }
        if (!isolateFocusedSculptureRef.current && (mapPitch >= 2 || isPrimaryElevated || isPrimaryOverviewBoosted)) {
          drawMobilePrismWireframe(ctx, geom, {
            outerColor,
            innerColor,
            lineWidth: 2.2,
            glowBlur: 13,
            dashed: false,
            includeBottomEdges: isPrimaryElevated || isPrimaryOverviewBoosted,
            viewportWidth: w,
            viewportHeight: h,
            fadeNearWhenUncontained: true,
            buildingOccluders,
            modelScreenRects: primaryModelRectsForCornerFade,
            frontTopCornerAlpha: 0.36
          });
        }

        primaryGeom = geom;
        primaryOuterColor = outerColor;
        primaryInnerColor = innerColor;
      }
    }

    const nextVisibleKey = `${isOverviewZoom ? 'ov' : 'st'}:${visibleOnScreenParcelIds
      .slice()
      .sort()
      .join(',')}`;
    if (nextVisibleKey !== visibleParcelSigRef.current) {
      visibleParcelSigRef.current = nextVisibleKey;
      visibleParcelIdsRef.current = visibleOnScreenParcelIds;
      overviewZoomActiveRef.current = isOverviewZoom;
      setVisibleParcelIdsForHydration(visibleOnScreenParcelIds);
      if (!visibleSyncRafRef.current) {
        const schedule =
          typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame
            : (fn) => setTimeout(fn, 0);
        visibleSyncRafRef.current = schedule(() => {
          visibleSyncRafRef.current = 0;
          syncMapSourcesRef.current?.();
        });
      }
    }

    threeLayerRef.current?.setDistanceFadeMaps?.({
      byParcel: parcelFadeMap,
      active: Boolean(showOtherLands && mapPitch >= 2)
    });

    // Measure HUD controls inside the mobile map viewport (plus floating clean-fullscreen header/drawer
    // cards from an enclosing PlotVisitView shell) so floating labels & neighbor arrows never collide.
    const measuredHudRects = [];
    let measuredBottomDrawerClearance = 0;
    const stageEl = rootRef.current;
    if (stageEl && typeof stageEl.getBoundingClientRect === 'function') {
      const stageRect = stageEl.getBoundingClientRect();
      const pushNodeRect = (node) => {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          measuredHudRects.push({
            x: r.left - stageRect.left,
            y: r.top - stageRect.top,
            w: r.width,
            h: r.height
          });
        }
      };
      stageEl
        .querySelectorAll(
          '.mobile-iso-fab-row, .mobile-iso-hud-left, .mobile-iso-hud-right, .mobile-iso-hud-bottom, .mobile-iso-decluttered-objects-chip, .map-labels-switch, .mobile-map-top-controls, .mobile-iso-artwork-dock'
        )
        .forEach(pushNodeRect);
      const cleanShell = stageEl.closest?.('.plot-visit-shell.is-mobile.is-clean-fullscreen');
      if (cleanShell) {
        cleanShell
          .querySelectorAll(
            '.plot-visit-header, .plot-approval-confirmed-banner, .plot-login-edit-banner, .status-banner'
          )
          .forEach(pushNodeRect);
        const drawerNode = cleanShell.querySelector('.plot-visit-drawer-wrap');
        if (drawerNode) {
          const dr = drawerNode.getBoundingClientRect();
          if (dr.width > 0 && dr.height > 0) {
            pushNodeRect(drawerNode);
            measuredBottomDrawerClearance = Math.max(
              0,
              Math.ceil(stageRect.bottom - dr.top)
            );
          }
        }
      }
    }
    const reservedRects = buildDefaultHudReservedRects({
      stageWidth: w,
      stageHeight: h,
      measuredRects: measuredHudRects
    });
    const placedRects = [];

    // When controls/labels are hidden (e.g. embedded Land 3D map inside Model view),
    // omit ALL land label arrows, artwork leader lines, canvas labels, and edge arrows so
    // no orphaned yellow/pink label lines appear over the land map.
    if (hideControlsRef.current) {
      if (landLabelBtnRef.current) landLabelBtnRef.current.style.display = 'none';
      for (const btn of calloutBtnMapRef.current.values()) {
        if (btn) btn.style.display = 'none';
      }
      latestCalloutsRef.current = [];
      latestLandHitTargetsRef.current = [];
      latestSculptureHitTargetsRef.current = [];
      if (neighborArrowsSigRef.current !== '') {
        neighborArrowsSigRef.current = '';
        setNeighborArrows([]);
      }
      return;
    }

    const activeVol = primaryEntryRef.current?.volume || null;
    const focusedPid = primaryEntryRef.current?.parcel?.parcelId || '';
    const isIsolating = Boolean(
      isolateFocusedSculptureRef.current && selectedSculptureIdRef.current
    );
    const suppressOverviewSideCallouts = Boolean(
      isOverviewZoom &&
        !showcaseModeRef.current &&
        !isDesktopRef.current &&
        !selectedSculptureIdRef.current
    );
    const rawFocusedCalloutSculptures = suppressOverviewSideCallouts
      ? []
      : isIsolating
        ? (hydratedSculpturesRef.current || []).filter((sc) => sc && !sc.hidden && sc.id)
        : focusedPid
          ? (hydratedSculpturesRef.current || []).filter(
              (sc) => sc && !sc.hidden && sc.id && (!sc.parcelId || sc.parcelId === focusedPid)
            )
          : (hydratedSculpturesRef.current || []).filter((sc) => sc && !sc.hidden && sc.id);
    const focusedCalloutSculptures = isIsolating
      ? filterIsolatedFocusedSculptures(rawFocusedCalloutSculptures, {
          isolateFocusedSculpture: true,
          focusedSculptureId: selectedSculptureIdRef.current || ''
        })
      : rawFocusedCalloutSculptures;

    const projectSculptureScreenBounds = (sc, info) => {
      if (!sc || !info || !Number.isFinite(info.lat) || !Number.isFinite(info.lng)) return null;
      const liveTransform = threeLayerRef.current?.getTransform?.(sc.id) || null;
      const baseDims = extractSculptureBaseDimensions(sc);
      const userScale = extractSculptureScale(sc);
      const renderedW = Math.max(
        0.4,
        Number(liveTransform?.renderedSize?.x || 0) || baseDims.width * userScale
      );
      const renderedD = Math.max(
        0.4,
        Number(liveTransform?.renderedSize?.z || 0) || baseDims.depth * userScale
      );
      const renderedH = Math.max(
        0.4,
        Number(liveTransform?.renderedSize?.y || 0) || baseDims.height * userScale
      );
      const baseAltM = Math.max(0, Number(info.alt || 0) - renderedH * 0.5);
      const topAltM = baseAltM + renderedH;
      const hw = renderedW * 0.5;
      const hd = renderedD * 0.5;
      const rotDeg = Number(activeVol?.rotationDeg || 0);
      const localCorners = [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd]
      ];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [dx, dz] of localCorners) {
        const wPos = parcelLocalOffsetToWorldLatLng(info.lat, info.lng, dx, dz, rotDeg);
        for (const altM of [baseAltM, topAltM]) {
          const sp = projectLngLatAltToScreen(map, maplibregl, wPos.lng, wPos.lat, altM);
          if (!sp || sp.visible === false || !Number.isFinite(sp.x) || !Number.isFinite(sp.y)) {
            continue;
          }
          if (sp.x < minX) minX = sp.x;
          if (sp.x > maxX) maxX = sp.x;
          if (sp.y < minY) minY = sp.y;
          if (sp.y > maxY) maxY = sp.y;
        }
      }
      if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    };

    const primaryObjectScreenRects = [];
    const sculptureHitTargets = [];
    for (const sc of focusedCalloutSculptures) {
      const liveTransform = threeLayerRef.current?.getTransform?.(sc.id) || null;
      const baseDims = extractSculptureBaseDimensions(sc);
      const userScale = extractSculptureScale(sc);
      const renderedH = Math.max(
        0.2,
        Number(liveTransform?.renderedSize?.y || 0) || baseDims.height * userScale
      );
      let scLat;
      let scLng;
      let scAlt;
      if (
        liveTransform &&
        Number.isFinite(Number(liveTransform.worldLat)) &&
        Number.isFinite(Number(liveTransform.worldLng))
      ) {
        scLat = Number(liveTransform.worldLat);
        scLng = Number(liveTransform.worldLng);
        scAlt = Number(liveTransform.altitudeMeters || 0) + renderedH * 0.5;
      } else {
        const wPos = parcelLocalOffsetToWorldLatLng(
          Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : Number(activeVol?.centerLat),
          Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : Number(activeVol?.centerLng),
          Number(sc.anchorOffset?.dx || 0),
          Number(sc.anchorOffset?.dz || 0),
          Number(activeVol?.rotationDeg || 0)
        );
        scLat = wPos.lat;
        scLng = wPos.lng;
        scAlt =
          Math.max(0, Number(activeVol?.baseAltitudeM || 0) + Math.max(0, Number(sc.anchorOffset?.dy || 0))) +
          renderedH * 0.5;
      }
      const b = projectSculptureScreenBounds(sc, { lat: scLat, lng: scLng, alt: scAlt });
      if (b) primaryObjectScreenRects.push(b);
      const centerSp = projectLngLatAltToScreen(map, maplibregl, scLng, scLat, scAlt);
      if (centerSp && centerSp.visible !== false && Number.isFinite(centerSp.x) && Number.isFinite(centerSp.y)) {
        sculptureHitTargets.push({
          sculpture: sc,
          x: centerSp.x,
          y: centerSp.y,
          rect: b || null
        });
      }
    }
    latestSculptureHitTargetsRef.current = sculptureHitTargets;

    const landBottomInset = w < 520 && isFullExpandedRef.current ? 50 : 44;

    // Pass 2: Position clickable floating Land Label (linked strictly to top center of land boundary)
    // and Left/Right Side Artwork Callout Labels + elbow pointers with direct sculpture links FIRST
    // so secondary distant land labels never block primary land or artwork labels.
    const topHudBottom = reservedRects.reduce(
      (maxB, r) => (r.y < h * 0.45 ? Math.max(maxB, r.y + r.h) : maxB),
      w < 520 ? 44 : 40
    );
    const landMinY = Math.max(w < 520 ? 48 : 44, Math.ceil(topHudBottom + 6));
    const labelsVisible = Boolean(effectiveShowLabelsRef.current);
    const pinLandLabelTop = !isDesktopRef.current;
    let primaryLandBottomY = 0;
    {
      const landBtn = landLabelBtnRef.current;
      if (!isIsolating && labelsVisible && primaryGeom) {
        if (landBtn && landBtn.style.display === 'none') {
          landBtn.style.display = 'inline-flex';
        }
        const isSoloPlus = landBtn?.dataset?.soloPlusPin === 'true';
        const defaultW = isSoloPlus ? 32 : w < 520 ? 192 : 220;
        const defaultH = isSoloPlus ? 32 : w < 520 ? 34 : 36;
        const measuredLand = landBtn?.getBoundingClientRect?.();
        const approxW =
          (measuredLand && measuredLand.width > 20 ? Math.ceil(measuredLand.width) : 0) ||
          landBtn?.offsetWidth ||
          defaultW;
        const pillH =
          (measuredLand && measuredLand.height > 14 ? Math.ceil(measuredLand.height) : 0) ||
          landBtn?.offsetHeight ||
          defaultH;
        const landBox = computeFloatingLandLabelBox(primaryGeom, {
          viewportWidth: w,
          viewportHeight: h,
          liftPx: 18,
          minY: landMinY,
          bottomInsetPx: landBottomInset,
          pillHeight: pillH,
          approxWidth: approxW,
          objectRects: w < 520 ? primaryObjectScreenRects : []
        });
        if (landBox) {
          const placedY = pinLandLabelTop ? landMinY : landBox.y;
          const clampedCenterX = pinLandLabelTop
            ? approxW + 16 >= w
              ? w / 2
              : Math.max(approxW / 2 + 8, Math.min(w - approxW / 2 - 8, w / 2))
            : landBox.centerX;
          const placedCenterX = Math.round(clampedCenterX);
          const placedTop = Math.round(placedY);
          const arrowFromX = placedCenterX;
          const isSouthPlacement = !pinLandLabelTop && landBox.placement === 'south';
          const rawArrowFromY = isSouthPlacement ? placedTop : placedTop + pillH;
          const insetPx = isSoloPlus ? 4 : 2;
          const arrowFromY = isSouthPlacement
            ? rawArrowFromY + insetPx
            : rawArrowFromY - insetPx;
          const drewArrow = Boolean(!pinLandLabelTop || landBox.toY >= rawArrowFromY - 4);
          if (drewArrow) {
            drawFloatingCenterArrow(ctx, {
              fromX: arrowFromX,
              fromY: arrowFromY,
              toX: landBox.toX,
              toY: landBox.toY,
              color: primaryOuterColor,
              dotColor: primaryInnerColor,
              excludeRects: [...reservedRects, ...placedRects],
              viewportWidth: w,
              viewportHeight: h
            });
          }
          if (landBtn) {
            landBtn.style.left = `${placedCenterX}px`;
            landBtn.style.top = `${placedTop}px`;
            landBtn.style.display = 'inline-flex';
            if (drewArrow) {
              landBtn.dataset.leaderFromX = String(arrowFromX);
              landBtn.dataset.leaderFromY = String(arrowFromY);
              landBtn.dataset.leaderEdgeY = String(rawArrowFromY);
              landBtn.dataset.leaderPlacement = isSouthPlacement ? 'south' : 'north';
            } else {
              delete landBtn.dataset.leaderFromX;
              delete landBtn.dataset.leaderFromY;
              delete landBtn.dataset.leaderEdgeY;
              delete landBtn.dataset.leaderPlacement;
            }
            if (pinLandLabelTop) landBtn.dataset.landLabelPinned = 'top';
            else delete landBtn.dataset.landLabelPinned;
          }
          primaryLandBottomY = placedY + pillH + 6;
          placedRects.push({
            x: clampedCenterX - approxW / 2,
            y: placedY,
            w: approxW,
            h: pillH + 2
          });
        } else if (landBtn) {
          landBtn.style.display = 'none';
        }
      } else if (landBtn) {
        landBtn.style.display = 'none';
      }
    }

    const primaryLandBox = primaryGeom ? buildProjectedLandBox(primaryGeom) : null;
    const ownerMeta = ownerActionMetaRef.current;
    const ownerBtnWidthPx = w < 520 ? 24 : 34;
    const measureCalloutText = (txt, fontStr) => {
      ctx.save();
      ctx.font = fontStr;
      const measured = ctx.measureText(txt).width;
      ctx.restore();
      return measured;
    };
    const calloutTopInset =
      pinLandLabelTop && primaryLandBottomY > 0
        ? Math.max(landMinY, Math.ceil(primaryLandBottomY))
        : landMinY;
    const shouldDeclutterBusy = Boolean(
      showcaseModeRef.current || declutterBusyLabelsRef.current
    );
    const calloutCandidateSculptures = shouldDeclutterBusy
      ? selectVisibleCanvasCalloutSculptures(focusedCalloutSculptures, {
          selectedSculptureId:
            selectedSculptureIdRef.current || highlightedSculptureIdRef.current || ''
        })
      : focusedCalloutSculptures;
    const focusedHasPendingPreview = calloutCandidateSculptures.some(
      (sc) => sc && !sc.hidden && sc.isPendingPreview
    );
    const hideCalloutShareBtns = Boolean(
      hideLabelShareButtonsRef.current || focusedHasPendingPreview
    );
    const allCallouts = labelsVisible
      ? computeSideArtworkCallouts({
          sculptures: calloutCandidateSculptures,
          volume: activeVol,
          viewportWidth: w,
          viewportHeight: h,
          selectedSculptureId: selectedSculptureIdRef.current || '',
          topInsetPx: calloutTopInset,
          bottomInsetPx: landBottomInset,
          marginPx: w < 520 ? 8 : 14,
          gapPx: 6,
          landBox: primaryLandBox,
          dockOutsideBox: Boolean(isDesktopRef.current || w >= 520),
          boxGapPx: 18,
          avoidRects: [...reservedRects, ...placedRects],
          avoidObjects: true,
          hasPendingQuickActions: hasPendingQuickActionsRef.current,
          hideShareButtons: hideCalloutShareBtns,
          measureText: measureCalloutText,
          getExtraChromePx: (sc) => {
            const ownerChrome =
              isDesktopRef.current && ownerMeta.btnCount > 0 && ownerMeta.canManage?.(sc)
                ? ownerMeta.btnCount * ownerBtnWidthPx + 4
                : 0;
            const liveBadgeChrome =
              highlightedSculptureIdRef.current &&
              sc?.id === highlightedSculptureIdRef.current &&
              !sc?.isPendingPreview
                ? 46
                : 0;
            return ownerChrome + liveBadgeChrome;
          },
          getSculptureTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
          projectScreenPt: (lng, lat, alt) =>
            projectLngLatAltToScreen(map, maplibregl, lng, lat, alt),
          projectObjectBounds: projectSculptureScreenBounds
        })
      : [];
    const callouts = isDesktopRef.current
      ? allCallouts.filter((c) => !c.isOffScreen)
      : allCallouts;
    const offScreenSculptures = isDesktopRef.current
      ? allCallouts.filter((c) => c.isOffScreen)
      : [];
    latestCalloutsRef.current = callouts;

    const positionedIds = new Set();
    const activeHighlightId = String(highlightedSculptureIdRef.current || '').trim();
    const calloutPillRects = callouts.map((item) => ({
      x: item.x,
      y: item.y,
      w: item.width,
      h: item.height || 28
    }));
    const sharedLeaderExcludes = [...reservedRects, ...placedRects];
    for (let i = 0; i < callouts.length; i += 1) {
      const c = callouts[i];
      c.isJustApproved = Boolean(activeHighlightId && c.sculptureId === activeHighlightId);
      const excludeRects = [...sharedLeaderExcludes];
      for (let j = 0; j < calloutPillRects.length; j += 1) {
        if (j !== i) excludeRects.push(calloutPillRects[j]);
      }
      c.excludeRects = excludeRects;
      c.viewportWidth = w;
      c.viewportHeight = h;
      drawArtworkCalloutLeader(ctx, c);
      positionedIds.add(c.sculptureId);
      const btn = calloutBtnMapRef.current.get(c.sculptureId);
      if (btn) {
        btn.style.left = `${c.x}px`;
        btn.style.top = `${c.y}px`;
        btn.style.width = `${c.width}px`;
        btn.style.display = 'flex';
        btn.dataset.calloutSide = c.side;
        btn.dataset.calloutSize = c.sizeTier || 'compact';
        btn.dataset.titleOverflow = c.titleOverflowPx > 0 ? 'true' : 'false';
        btn.classList.toggle('is-left', c.side === 'left');
        btn.classList.toggle('is-right', c.side === 'right');
        btn.classList.toggle('is-center', c.side === 'center');
        btn.classList.toggle(
          'is-callout-lg',
          c.sizeTier === 'large' || c.sizeTier === 'preview-lg'
        );
        btn.classList.toggle('is-callout-preview-lg', c.sizeTier === 'preview-lg');
        btn.classList.toggle(
          'is-callout-sm',
          c.sizeTier !== 'large' && c.sizeTier !== 'preview-lg'
        );
      }
      const renderedH = btn?.offsetHeight || c.height || 28;
      placedRects.push({
        x: c.x,
        y: c.y,
        w: c.width,
        h: Math.max(c.height || 28, renderedH)
      });
    }
    for (const [id, btn] of calloutBtnMapRef.current.entries()) {
      if (!positionedIds.has(id) && btn) {
        btn.style.display = 'none';
      }
    }

    // Pass 3: Draw canvas land labels strictly ON TOP of wireframes without overlapping HUD, artwork callouts, or objects
    const secondaryReservedRects =
      w < 520 && primaryObjectScreenRects.length > 0
        ? [...reservedRects, ...primaryObjectScreenRects]
        : reservedRects;
    pendingLabels.sort((a, b) => {
      const aArt = a.hasArtwork ? 1 : 0;
      const bArt = b.hasArtwork ? 1 : 0;
      if (aArt !== bArt) return bArt - aArt;
      return (a.screenDist || 0) - (b.screenDist || 0);
    });
    const landHitTargets = [];
    let drawnCanvasLabelCount = 0;
    const secondaryLabelsToDraw = isIsolating ? [] : pendingLabels;
    for (const item of secondaryLabelsToDraw) {
      const beforeCount = placedRects.length;
      const drawn = labelsVisible
        ? drawFloatingLandLabel(ctx, item.geom, {
            ...item,
            stageWidth: w,
            stageHeight: h,
            reservedRects: secondaryReservedRects,
            placedRects
          })
        : null;
      if (drawn) drawnCanvasLabelCount += 1;
      const labelRect = placedRects.length > beforeCount ? placedRects[placedRects.length - 1] : null;
      if (item.parcel) {
        landHitTargets.push({ parcel: item.parcel, geom: item.geom, labelRect });
      }
    }
    if (!hideControlsRef.current && primary?.parcel && primaryGeom) {
      landHitTargets.push({ parcel: primary.parcel, geom: primaryGeom, labelRect: null });
    }
    latestLandHitTargetsRef.current = landHitTargets;
    if (rootRef.current) {
      const primaryLabelShown = Boolean(
        primaryInViewport &&
          landLabelBtnRef.current &&
          landLabelBtnRef.current.style.display !== 'none'
      );
      rootRef.current.setAttribute(
        'data-visible-land-labels',
        String(drawnCanvasLabelCount + (primaryLabelShown ? 1 : 0))
      );
      rootRef.current.setAttribute('data-visible-lands', String(visibleOnScreenParcelIds.length));
    }

    // Pass 4: Compute directional edge-arrow labels pointing to selectable neighboring lands
    const prismAvoidRects = allVisiblePrismAvoidRects.slice();
    if (primaryGeom && prismAvoidRects.length === 0) {
      const pts = [...primaryGeom.bottom, ...primaryGeom.top];
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
        prismAvoidRects.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
      }
    }
    const desktopPointers = Boolean(isDesktopRef.current);
    const hideShortDesktopArrows = shouldHideCrowdedDesktopEdgeArrows({
      isDesktop: desktopPointers,
      showcaseMode: showcaseModeRef.current,
      viewportHeight: h
    });
    const otherEntriesForArrows = showOtherLands
      ? (otherEntriesRef.current || []).filter((entry) => {
          const pidUpper = String(entry?.parcel?.parcelId || entry?.volume?.parcelId || '').toUpperCase();
          return !pidUpper || !shownOnScreenParcelIds.has(pidUpper);
        })
      : otherEntriesRef.current || [];
    const arrowOriginCoords = mapCenterCoords || primaryCoords;
    const propBottomClearance = Number.isFinite(Number(bottomSafeInsetRef.current))
      ? Math.max(0, Number(bottomSafeInsetRef.current))
      : 0;
    const arrowBottomInsetY = desktopPointers
      ? 10
      : Math.max(
          38,
          measuredBottomDrawerClearance > 0 ? measuredBottomDrawerClearance + 10 : 0,
          propBottomClearance > 0 ? propBottomClearance + 4 : 0
        );
    const pinArrowsBottom = Boolean(showcaseModeRef.current && !desktopPointers);
    const nextArrows =
      !isIsolating && (primary?.volume || arrowOriginCoords) && !hideShortDesktopArrows
        ? computeNeighborEdgeArrows({
          focusedEntry: primaryInViewport ? primary : null,
          originCoords: arrowOriginCoords,
          otherEntries: otherEntriesForArrows,
          otherSculptures: offScreenSculptures,
          projectLngLat: desktopPointers
            ? (lng, lat, alt = 0) =>
                projectLngLatAltToScreen(
                  map,
                  maplibregl,
                  lng,
                  lat,
                  showOtherLands ? alt : 0
                )
            : (lng, lat) => map.project([lng, lat]),
          viewportWidth: w,
          viewportHeight: h,
          bearingDeg: typeof map.getBearing === 'function' ? map.getBearing() : 0,
          reservedRects: [...reservedRects, ...placedRects],
          avoidRects: prismAvoidRects,
          maxArrows: desktopPointers ? 6 : showcaseModeRef.current ? 2 : null,
          topInsetY: desktopPointers ? 10 : Math.max(42, Math.ceil(topHudBottom + 6)),
          bottomInsetY: arrowBottomInsetY,
          onScreenPointers: desktopPointers,
          edgeOnly: Boolean(showOtherLands && !desktopPointers),
          pinEdgeArrowsToBottom: pinArrowsBottom,
          defaultLandColor: desktopPointers && isFullExpandedRef.current ? '#ff4da6' : '',
          unitSystem: unitSystemRef.current
        })
      : [];
    const nextSig = buildNeighborArrowsSignature(labelsVisible ? nextArrows : []);
    if (nextSig !== neighborArrowsSigRef.current) {
      neighborArrowsSigRef.current = nextSig;
      setNeighborArrows(labelsVisible ? nextArrows : []);
      setStageDims((prev) =>
        prev.width === Math.round(w) && prev.height === Math.round(h)
          ? prev
          : { width: Math.round(w), height: Math.round(h) }
      );
    }
  }, []);

  useEffect(() => {
    drawWireframes();
  }, [effectiveShowLabels, hideLabelShareButtons, highlightLandShareButtons, declutterBusyLabels, drawWireframes]);

  const syncMapSources = useCallback(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const primary = primaryEntryRef.current;
    const isIsolating = Boolean(
      isolateFocusedSculptureRef.current && selectedSculptureIdRef.current
    );
    const liveMapZoom = typeof map.getZoom === 'function' ? Number(map.getZoom()) : NaN;
    const isOverviewNow =
      !showcaseModeRef.current &&
      !isIsolating &&
      (overviewZoomActiveRef.current ||
        (Number.isFinite(liveMapZoom) && liveMapZoom < OVERVIEW_VISUAL_BOOST_MAX_ZOOM));
    const showAllEntries = Boolean(!isIsolating && (isFullExpandedRef.current || isOverviewNow));
    // In compact street-level focused mode (or single-object scroll isolation), render ONLY the primary land prism;
    // in Full View free-navigation mode or city/district overview zoom, render all visible lands & models.
    const focusedEntries = showAllEntries
      ? entriesRef.current || (primary ? [primary] : [])
      : primary
        ? [primary]
        : [];
    const primaryPid = primary?.parcel?.parcelId || '';
    const landFeatures = focusedEntries
      .map((entry) =>
        parcelVolumeToFeature(entry.parcel, entry.volume, {
          isSelected: Boolean(primaryPid && entry.parcel?.parcelId === primaryPid)
        })
      )
      .filter(Boolean);

    const parcelsWithVolumes = focusedEntries.map((e) => ({ ...e.parcel, volume: e.volume }));
    const rawFocusedSculptures = showAllEntries || isIsolating
      ? hydratedSculpturesRef.current || []
      : primaryPid
        ? (hydratedSculpturesRef.current || []).filter(
            (s) => !s?.parcelId || s.parcelId === primaryPid
          )
        : hydratedSculpturesRef.current || [];
    const focusedSculptures = isIsolating
      ? filterIsolatedFocusedSculptures(rawFocusedSculptures, {
          isolateFocusedSculpture: true,
          focusedSculptureId: selectedSculptureIdRef.current || ''
        })
      : rawFocusedSculptures;
    const liveCenter = typeof map.getCenter === 'function' ? map.getCenter() : null;
    const liveFocusCoords =
      showAllEntries &&
      liveCenter &&
      Number.isFinite(Number(liveCenter.lat)) &&
      Number.isFinite(Number(liveCenter.lng))
        ? { lat: Number(liveCenter.lat), lng: Number(liveCenter.lng) }
        : primary?.volume
          ? { lat: primary.volume.centerLat, lng: primary.volume.centerLng }
          : userLocationRef.current || null;
    const threeSculptures = selectPrioritizedThreeLayerSculptures(focusedSculptures, {
      isDesktop: isDesktopRef.current,
      isFullExpanded: isFullExpandedRef.current,
      showcaseMode: showcaseModeRef.current,
      overviewZoom: isOverviewNow,
      visibleParcelIds: visibleParcelIdsRef.current,
      focusedParcelId: primaryPid,
      selectedSculptureId: selectedSculptureIdRef.current || '',
      focusCoords: liveFocusCoords,
      includeAllFocusedParcelModels: !isOverviewNow,
      parcels: parcelsWithVolumes
    });
    const threeIdSet = new Set(threeSculptures.map((s) => s.id));
    const sc3d = buildSculptures3DGeoJson(
      focusedSculptures,
      selectedSculptureIdRef.current || '',
      parcelsWithVolumes
    );
    const annotatedScGeoJson = {
      type: 'FeatureCollection',
      features: (sc3d.geojson?.features || []).map((feat) => ({
        ...feat,
        properties: {
          ...(feat.properties || {}),
          inThreeLayer: threeIdSet.has(feat.properties?.sculptureId) ? 1 : 0
        }
      }))
    };

    const landSrc = map.getSource('mobile-iso-lands');
    if (landSrc && typeof landSrc.setData === 'function') {
      landSrc.setData({ type: 'FeatureCollection', features: landFeatures });
      parcelFloorFadeRef.current.clear();
    }

    const scSrc = map.getSource('mobile-iso-sculptures');
    if (scSrc && typeof scSrc.setData === 'function') {
      scSrc.setData(annotatedScGeoJson);
    }
    if (threeLayerRef.current && typeof threeLayerRef.current.setData === 'function') {
      threeLayerRef.current.setData({
        sculptures: threeSculptures,
        parcels: parcelsWithVolumes,
        selectedSculptureId: selectedSculptureIdRef.current || ''
      });
    }

    const uLoc = userLocationRef.current;
    const userFeatures =
      uLoc && Number.isFinite(Number(uLoc.lat)) && Number.isFinite(Number(uLoc.lng))
        ? [
            {
              type: 'Feature',
              properties: { label: 'You' },
              geometry: {
                type: 'Point',
                coordinates: [Number(uLoc.lng), Number(uLoc.lat)]
              }
            }
          ]
        : [];
    const userSrc = map.getSource('mobile-iso-user');
    if (userSrc && typeof userSrc.setData === 'function') {
      userSrc.setData({ type: 'FeatureCollection', features: userFeatures });
    }

    drawWireframes();
  }, [drawWireframes]);
  syncMapSourcesRef.current = syncMapSources;

  const resolveShowcaseStageInsets = useCallback((vh) => {
    const isMob = !isDesktopRef.current;
    const stageEl = rootRef.current;
    let controlsBottom = Number.isFinite(Number(topSafeInsetRef.current))
      ? Number(topSafeInsetRef.current)
      : 0;
    let bottomBarH = Number.isFinite(Number(bottomSafeInsetRef.current))
      ? Number(bottomSafeInsetRef.current)
      : 0;
    if (stageEl && typeof stageEl.getBoundingClientRect === 'function') {
      const sr = stageEl.getBoundingClientRect();
      const fab = stageEl.querySelector('.mobile-iso-fab-row');
      if (fab) {
        const fr = fab.getBoundingClientRect();
        if (fr.height > 0) {
          controlsBottom = Math.max(controlsBottom, Math.ceil(fr.bottom - sr.top));
        }
      }
      const cleanShell = stageEl.closest?.('.plot-visit-shell.is-mobile.is-clean-fullscreen');
      if (cleanShell) {
        cleanShell
          .querySelectorAll(
            '.plot-visit-header, .plot-approval-confirmed-banner, .plot-login-edit-banner, .status-banner'
          )
          .forEach((node) => {
            const nr = node.getBoundingClientRect();
            if (nr.height > 0) {
              controlsBottom = Math.max(controlsBottom, Math.ceil(nr.bottom - sr.top + 48));
            }
          });
        const drawer = cleanShell.querySelector('.plot-visit-drawer-wrap');
        if (drawer) {
          const dr = drawer.getBoundingClientRect();
          if (dr.height > 0) {
            bottomBarH = Math.max(bottomBarH, Math.ceil(sr.bottom - dr.top));
          }
        }
      }
    }
    const labelNode = landLabelBtnRef.current;
    const measuredLabelH =
      labelNode && labelNode.style.display !== 'none'
        ? Math.ceil(labelNode.getBoundingClientRect?.().height || labelNode.offsetHeight || 0)
        : 0;
    const fallbackLabelH = isMob ? (ownerActionMetaRef.current?.isOwner ? 74 : 42) : 44;
    const labelHeadroom = effectiveShowLabelsRef.current
      ? Math.max(fallbackLabelH, measuredLabelH) + 14
      : 10;
    const topInsetPx =
      controlsBottom > 0
        ? controlsBottom + labelHeadroom
        : isMob && vh >= 520
          ? 162 + labelHeadroom
          : isMob
            ? 56 + labelHeadroom
            : 54 + labelHeadroom;
    const hasNearby = (otherEntriesRef.current || []).length > 0;
    const arrowBandH = isMob && hasNearby && effectiveShowLabelsRef.current ? 40 : 12;
    const bottomInsetPx =
      bottomBarH > 0 ? bottomBarH + arrowBandH : isMob && vh >= 520 ? 74 + arrowBandH : 36 + arrowBandH;
    return { topInsetPx, bottomInsetPx };
  }, []);

  const fitCameraToTarget = useCallback(
    ({ targetEntry = null, offsetDeg = null, animate = true, fitCluster = false } = {}) => {
      const map = mapRef.current;
      const entry = targetEntry || primaryEntryRef.current;
      const effOffset = offsetDeg !== null ? offsetDeg : bearingOffsetRef.current;

      if (!entry?.volume) return;

      const hostCanvas = map?.getCanvas?.();
      const vw = hostCanvas?.clientWidth || rootRef.current?.clientWidth || 360;
      const vh = hostCanvas?.clientHeight || rootRef.current?.clientHeight || 240;

      // Single-Land showcase visit view -> frame the on-parcel model(s) tightly to fill the open
      // viewport stage (falling back to the Land boundary when the land has 0 models) without
      // zooming out for distant neighboring lands (nearby arrows stay pinned along the bottom).
      if (showcaseModeRef.current && !fitCluster) {
        const { topInsetPx, bottomInsetPx } = resolveShowcaseStageInsets(vh);
        const showcaseFit = computeShowcaseLandCameraFit(entry.volume, {
          viewportWidth: vw,
          viewportHeight: vh,
          bearingOffsetDeg: effOffset,
          topInsetPx,
          bottomInsetPx,
          isMobile: !isDesktopRef.current,
          maxZoom: 23.4,
          sculptures: hydratedSculpturesRef.current || [],
          getLiveTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
          fitToModels: true
        });
        if (!showcaseFit) return;
        setLiveBearing(showcaseFit.bearing);
        setLiveZoom(showcaseFit.zoom);
        setFittedToModels(Boolean(showcaseFit.fittedToModels));
        if (!map) return;

        try {
          map.stop?.();
        } catch {
          // ignore
        }

        beginSuppressMove(animate ? 560 : 80);
        const opts = {
          center: showcaseFit.center,
          zoom: showcaseFit.zoom,
          pitch: showcaseFit.pitch,
          bearing: showcaseFit.bearing,
          padding: showcaseFit.padding
        };
        if (animate) {
          map.easeTo({ ...opts, duration: 520, essential: true });
        } else {
          map.jumpTo(opts);
        }
        return;
      }

      // Expanded mobile map view -> fit targeted land (or tight immediately adjacent group) to 80-90% of viewport
      if (isFullExpandedRef.current && !isDesktopRef.current) {
        const expandedFit = computeExpandedMobileMapFit({
          targetEntry: entry,
          entries: entriesRef.current || [entry],
          viewportWidth: vw,
          viewportHeight: vh,
          bearingOffsetDeg: effOffset,
          targetFillRatio: 0.85,
          maxZoom: 22.4,
          includeNearbyGroup: Boolean(fitCluster)
        });
        if (!expandedFit) return;
        setLiveBearing(expandedFit.bearing);
        setLiveZoom(expandedFit.zoom);
        if (!map) return;

        beginSuppressMove(animate ? 560 : 80);
        const opts = {
          center: expandedFit.center,
          zoom: expandedFit.zoom,
          pitch: expandedFit.pitch,
          bearing: expandedFit.bearing,
          padding: expandedFit.padding
        };
        if (animate) {
          map.easeTo({ ...opts, duration: 520, essential: true });
        } else {
          map.jumpTo(opts);
        }
        return;
      }

      // Single land or explicit parcel focus -> exact isometric camera fit accounting for 3D Z-height
      if (!fitCluster || (entriesRef.current || []).length <= 1) {
        const fit = computeIsometricCameraFit(entry.volume, {
          viewportWidth: vw,
          viewportHeight: vh,
          viewMode: 'isometric',
          bearingOffsetDeg: effOffset
        });
        if (!fit) return;
        setLiveBearing(fit.bearing);
        setLiveZoom(fit.zoom);
        if (!map) return;

        try {
          map.stop?.();
        } catch {
          // ignore
        }

        beginSuppressMove(animate ? 560 : 80);
        const opts = {
          center: fit.center,
          zoom: fit.zoom,
          pitch: fit.pitch,
          bearing: fit.bearing,
          padding: {
            top: Math.max(fit.padding.top, showcaseModeRef.current && vw < 520 ? 92 : 66),
            bottom: Math.max(fit.padding.bottom, 30),
            left: 16,
            right: 16
          }
        };
        if (animate) {
          map.easeTo({ ...opts, duration: 520, essential: true });
        } else {
          map.jumpTo(opts);
        }
        return;
      }

      // Multi-land cluster fit at isometric tilt
      const closest = computeClosestLandsPerimeterFit({
        parcels: (entriesRef.current || []).map((e) => ({ ...e.parcel, volume: e.volume })),
        sculptures: hydratedSculpturesRef.current || [],
        location: userLocationRef.current
      });
      if (closest?.boundsLngLat && map) {
        const fitBearing = -45 + effOffset;
        beginSuppressMove(animate ? 560 : 80);
        map.fitBounds(closest.boundsLngLat, {
          padding: { top: 52, bottom: 32, left: 24, right: 24 },
          pitch: 55,
          bearing: fitBearing,
          maxZoom: 21.2,
          duration: animate ? 520 : 0
        });
      }
    },
    [beginSuppressMove, resolveShowcaseStageInsets]
  );

  const fitCameraToSculpture = useCallback(
    (sculpture, { offsetDeg = null, animate = true } = {}) => {
      if (!sculpture) return;
      const map = mapRef.current;
      const effOffset = offsetDeg !== null ? offsetDeg : bearingOffsetRef.current;
      const hostCanvas = map?.getCanvas?.();
      const vw = hostCanvas?.clientWidth || rootRef.current?.clientWidth || 360;
      const vh = hostCanvas?.clientHeight || rootRef.current?.clientHeight || 240;
      const scPid = String(sculpture.parcelId || '').trim();
      const exactEntry = scPid
        ? (entriesRef.current || []).find((e) => e?.parcel?.parcelId === scPid) || null
        : primaryEntryRef.current;
      const matchedEntry = exactEntry || (!scPid ? primaryEntryRef.current : null);
      const liveTransform = sculpture.id ? threeLayerRef.current?.getTransform?.(sculpture.id) || null : null;
      const tightObjectFocus = Boolean(
        showcaseModeRef.current || isolateFocusedSculptureRef.current
      );
      const showcaseInsets = showcaseModeRef.current ? resolveShowcaseStageInsets(vh) : null;
      const fitTopInset = showcaseModeRef.current
        ? showcaseInsets?.topInsetPx ?? null
        : isolateFocusedSculptureRef.current
          ? 50
          : null;
      const fitBottomInset = showcaseModeRef.current
        ? showcaseInsets?.bottomInsetPx ?? null
        : isolateFocusedSculptureRef.current
          ? 36
          : null;
      const fit = computeSculptureIsometricCameraFit(sculpture, matchedEntry?.volume || null, {
        viewportWidth: vw,
        viewportHeight: vh,
        bearingOffsetDeg: effOffset,
        liveTransform,
        showcaseMode: tightObjectFocus,
        topInsetPx: fitTopInset,
        bottomInsetPx: fitBottomInset,
        isMobile: !isDesktopRef.current,
        maxZoom: tightObjectFocus ? 23.4 : null
      });
      if (!fit) {
        if (matchedEntry?.volume) {
          fitCameraToTarget({ targetEntry: matchedEntry, offsetDeg: effOffset, animate });
        }
        return;
      }
      setLiveBearing(fit.bearing);
      setLiveZoom(fit.zoom);
      if (tightObjectFocus) {
        setFittedToModels(Boolean(fit.fittedToModels ?? true));
      }
      if (!map) return;

      try {
        map.stop?.();
      } catch {
        // ignore
      }

      beginSuppressMove(animate ? 560 : 80);
      const opts = {
        center: fit.center,
        zoom: fit.zoom,
        pitch: fit.pitch,
        bearing: fit.bearing,
        padding: tightObjectFocus
          ? fit.padding
          : {
              top: Math.max(fit.padding.top, vw < 520 ? 78 : 54),
              bottom: Math.max(fit.padding.bottom, 28),
              left: 16,
              right: 16
            }
      };
      if (animate) {
        map.easeTo({ ...opts, duration: 480, essential: true });
      } else {
        map.jumpTo(opts);
      }
    },
    [fitCameraToTarget, beginSuppressMove, resolveShowcaseStageInsets]
  );

  const reframeActiveShowcaseTarget = useCallback(
    ({ animate = false } = {}) => {
      if ((showcaseModeRef.current || isolateFocusedSculptureRef.current) && selectedSculptureIdRef.current) {
        const selId = String(selectedSculptureIdRef.current || '').trim();
        const selSc =
          (hydratedSculpturesRef.current || []).find((s) => s && s.id === selId) || null;
        if (selSc) {
          fitCameraToSculpture(selSc, { animate });
          return;
        }
      }
      if (primaryEntryRef.current) {
        fitCameraToTarget({ targetEntry: primaryEntryRef.current, animate });
      }
    },
    [fitCameraToSculpture, fitCameraToTarget]
  );

  // Mount MapLibre GL 3D isometric map
  useEffect(() => {
    if (!webglAvailable || !mapHostRef.current) return undefined;
    let cancelled = false;

    const ensureLayers = (map) => {
      if (!map) return;
      styleReadyRef.current = true;

      applyGraffilandMapLibreTheme(map, {
        theme: mapThemeRef.current,
        showBuildings: true,
        buildingOpacity: DEFAULT_BUILDING_3D_OPACITY
      });

      try {
        parcelFloorFadeRef.current.clear();
        if (!map.getSource('mobile-iso-lands')) {
          map.addSource('mobile-iso-lands', {
            type: 'geojson',
            data: EMPTY_FC,
            promoteId: 'parcelId'
          });
        }
        // Render the land bottom floor + glowing ground perimeter strictly BEFORE 3D sculptures
        // so the pink land base ALWAYS sits underneath/behind the models, never in the foreground.
        if (!map.getLayer('mobile-iso-lands-floor-fill')) {
          map.addLayer({
            id: 'mobile-iso-lands-floor-fill',
            type: 'fill',
            source: 'mobile-iso-lands',
            paint: {
              'fill-color': ['get', 'color'],
              'fill-opacity': [
                '*',
                ['case', ['==', ['get', 'isSelected'], 1], 0.22, 0.13],
                ['coalesce', ['feature-state', 'fadeAlpha'], 1]
              ]
            }
          });
        }
        if (!map.getLayer('mobile-iso-lands-floor-glow')) {
          map.addLayer({
            id: 'mobile-iso-lands-floor-glow',
            type: 'line',
            source: 'mobile-iso-lands',
            paint: {
              'line-color': ['get', 'color'],
              'line-width': ['case', ['==', ['get', 'isSelected'], 1], 8, 5],
              'line-blur': 5,
              'line-opacity': ['*', 0.36, ['coalesce', ['feature-state', 'fadeAlpha'], 1]]
            }
          });
        }
        if (!map.getLayer('mobile-iso-lands-floor-outline')) {
          map.addLayer({
            id: 'mobile-iso-lands-floor-outline',
            type: 'line',
            source: 'mobile-iso-lands',
            paint: {
              'line-color': ['get', 'color'],
              'line-width': ['case', ['==', ['get', 'isSelected'], 1], 2.6, 1.8],
              'line-opacity': ['*', 0.94, ['coalesce', ['feature-state', 'fadeAlpha'], 1]]
            }
          });
        }
        if (!map.getLayer('mobile-iso-lands-floor-core')) {
          map.addLayer({
            id: 'mobile-iso-lands-floor-core',
            type: 'line',
            source: 'mobile-iso-lands',
            paint: {
              'line-color': ['get', 'innerColor'],
              'line-width': 1,
              'line-opacity': ['*', 0.72, ['coalesce', ['feature-state', 'fadeAlpha'], 1]]
            }
          });
        }

        // Mount real un-pixelated Three.js 3D models STRICTLY AFTER the ground land floor layers
        let threeMounted = Boolean(map.getLayer('mobile-iso-sculptures-three-3d'));
        if (!threeMounted && maplibreRef.current) {
          try {
            const threeLayer = createSculptureThreeLayer({
              id: 'mobile-iso-sculptures-three-3d',
              maplibregl: maplibreRef.current,
              resolveUrlFn: resolveApiUrl,
              maxConcurrentLoads:
                showcaseModeRef.current || isDesktopRef.current
                  ? DESKTOP_3D_MAP_MAX_CONCURRENT_LOADS
                  : MOBILE_3D_MAP_MAX_CONCURRENT_LOADS,
              maxAnisotropyCap: showcaseModeRef.current
                ? SHOWCASE_3D_MAP_MAX_ANISOTROPY
                : isDesktopRef.current
                  ? DESKTOP_3D_MAP_MAX_ANISOTROPY
                  : MOBILE_3D_MAP_MAX_ANISOTROPY,
              clearDepthBeforeRender: true,
              overviewVisualBoost: !showcaseModeRef.current,
              onStatsChange: (stats) => {
                setLoadedThree3dCount(stats?.loadedCount || 0);
                setThreeLoadingCount(stats?.loadingCount || 0);
                drawWireframes();
              }
            });
            threeLayerRef.current = threeLayer;
            map.addLayer(threeLayer);
            threeMounted = Boolean(map.getLayer('mobile-iso-sculptures-three-3d'));
          } catch {
            threeLayerRef.current = null;
            threeMounted = false;
          }
        }

        if (!map.getSource('mobile-iso-sculptures')) {
          map.addSource('mobile-iso-sculptures', { type: 'geojson', data: EMPTY_FC });
        }
        if (!map.getLayer('mobile-iso-sculptures-extrusion')) {
          map.addLayer({
            id: 'mobile-iso-sculptures-extrusion',
            type: 'fill-extrusion',
            source: 'mobile-iso-sculptures',
            paint: {
              'fill-extrusion-color': ['get', 'color'],
              'fill-extrusion-height': ['get', 'heightMeters'],
              'fill-extrusion-base': ['get', 'baseMeters'],
              // Keep subtle invisible hit-proxy for click picking when real Three.js layer is active
              // (never draw stacked GeoJSON block monoliths in place of real 3D models).
              'fill-extrusion-opacity': threeMounted ? 0.001 : 0.96,
              'fill-extrusion-vertical-gradient': true
            }
          });
        }

        if (!map.getSource('mobile-iso-user')) {
          map.addSource('mobile-iso-user', { type: 'geojson', data: EMPTY_FC });
        }
        if (!map.getLayer('mobile-iso-user-halo')) {
          map.addLayer({
            id: 'mobile-iso-user-halo',
            type: 'circle',
            source: 'mobile-iso-user',
            paint: {
              'circle-radius': 11,
              'circle-color': 'rgba(0, 245, 212, 0.28)',
              'circle-stroke-width': 0
            }
          });
        }
        if (!map.getLayer('mobile-iso-user-dot')) {
          map.addLayer({
            id: 'mobile-iso-user-dot',
            type: 'circle',
            source: 'mobile-iso-user',
            paint: {
              'circle-radius': 5.5,
              'circle-color': '#00f5d4',
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 2
            }
          });
        }
      } catch {
        // style mid-transition; style.load will re-run
      }

      syncMapSources();
    };

    loadMapLibre()
      .then((maplibregl) => {
        if (cancelled || !mapHostRef.current) return;
        maplibreRef.current = maplibregl;

        const initVol = primaryEntryRef.current?.volume;
        const initLoc = userLocationRef.current;
        const vw = rootRef.current?.clientWidth || 360;
        const vh = rootRef.current?.clientHeight || 220;
        const savedView =
          lastCameraViewRef.current || (isFullExpandedRef.current ? initialViewRef.current : null);
        const hasSavedView = Boolean(
          savedView &&
            Number.isFinite(Number(savedView.lat)) &&
            Number.isFinite(Number(savedView.lng)) &&
            Number.isFinite(Number(savedView.zoom))
        );
        const initShowcaseInsets =
          !hasSavedView && initVol && showcaseModeRef.current
            ? resolveShowcaseStageInsets(vh)
            : null;
        const initSelectedSculpture =
          !hasSavedView && showcaseModeRef.current && selectedSculptureIdRef.current
            ? (hydratedSculpturesRef.current || []).find(
                (s) => s && s.id === selectedSculptureIdRef.current
              ) || null
            : null;
        const initFit =
          !hasSavedView && initVol
            ? showcaseModeRef.current
              ? (initSelectedSculpture &&
                  computeSculptureIsometricCameraFit(initSelectedSculpture, initVol, {
                    viewportWidth: vw,
                    viewportHeight: vh,
                    bearingOffsetDeg: bearingOffsetRef.current,
                    showcaseMode: true,
                    topInsetPx: initShowcaseInsets?.topInsetPx ?? null,
                    bottomInsetPx: initShowcaseInsets?.bottomInsetPx ?? null,
                    isMobile: !isDesktopRef.current,
                    maxZoom: 23.4
                  })) ||
                computeShowcaseLandCameraFit(initVol, {
                  viewportWidth: vw,
                  viewportHeight: vh,
                  bearingOffsetDeg: bearingOffsetRef.current,
                  topInsetPx: initShowcaseInsets?.topInsetPx,
                  bottomInsetPx: initShowcaseInsets?.bottomInsetPx,
                  isMobile: !isDesktopRef.current,
                  maxZoom: 23.4,
                  sculptures: hydratedSculpturesRef.current || [],
                  fitToModels: true
                })
              : isFullExpandedRef.current && !isDesktopRef.current
                ? computeExpandedMobileMapFit({
                    targetEntry: primaryEntryRef.current,
                    entries: entriesRef.current || [],
                    viewportWidth: vw,
                    viewportHeight: vh,
                    bearingOffsetDeg: bearingOffsetRef.current,
                    targetFillRatio: 0.85,
                    maxZoom: 22.4,
                    includeNearbyGroup: true
                  })
                : computeIsometricCameraFit(initVol, {
                    viewportWidth: vw,
                    viewportHeight: vh,
                    viewMode: 'isometric',
                    bearingOffsetDeg: bearingOffsetRef.current
                  })
            : null;

        const fallbackCenter =
          initLoc && Number.isFinite(Number(initLoc.lat)) && Number.isFinite(Number(initLoc.lng))
            ? [Number(initLoc.lng), Number(initLoc.lat)]
            : [-122.4194, 37.7749];

        const startCenter = hasSavedView
          ? [Number(savedView.lng), Number(savedView.lat)]
          : initFit?.center || fallbackCenter;
        const startZoom = hasSavedView ? Number(savedView.zoom) : initFit?.zoom ?? 16.5;
        const startPitch = hasSavedView
          ? Number.isFinite(Number(savedView.pitch))
            ? Number(savedView.pitch)
            : 48
          : initFit?.pitch ?? 55;
        const startBearing = hasSavedView
          ? Number.isFinite(Number(savedView.bearing))
            ? Number(savedView.bearing)
            : 0
          : initFit?.bearing ?? -45;

        if (hasSavedView || isFullExpandedRef.current) {
          userMovedRef.current = true;
        }

        const safePixelRatio = resolveMapLibrePixelRatio({
          isDesktop: isDesktopRef.current,
          devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
          lowPowerFallback: lowPowerModeRef.current,
          highQuality: showcaseModeRef.current
        });

        let map;
        try {
          appliedMapThemeRef.current = mapThemeRef.current;
          map = new maplibregl.Map({
            container: mapHostRef.current,
            style: getMapLibreStyleForTheme(mapThemeRef.current),
            center: startCenter,
            zoom: startZoom,
            pitch: startPitch,
            bearing: startBearing,
            minZoom: 1,
            maxZoom: 24,
            maxPitch: 72,
            pixelRatio: safePixelRatio,
            antialias: showcaseModeRef.current || isDesktopRef.current || !lowPowerModeRef.current,
            attributionControl: false,
            dragRotate: true,
            pitchWithRotate: true,
            touchPitch: true,
            touchZoomRotate: true
          });
        } catch {
          if (typeof onToggle2DRef.current === 'function') {
            onToggle2DRef.current();
          } else {
            setWebglAvailable(false);
          }
          return;
        }

        map.scrollZoom?.enable?.();
        map.scrollZoom?.setWheelZoomRate?.(1 / 180);
        map.scrollZoom?.setZoomRate?.(1 / 65);
        mapRef.current = map;
        const unregisterPinchZoom = registerDesktopZoomableMap({
          id: 'mobile-isometric-map',
          getContainer: () => rootRef.current || mapHostRef.current,
          getNativeTarget: () => mapHostRef.current,
          zoomByDelta: (delta, cx, cy) =>
            zoomMapLibreByDelta(map, delta, cx, cy, () => {
              clearSuppressMove();
              userMovedRef.current = true;
              userDraggedRef.current = true;
              userMovePendingRef.current = true;
            })
        });
        const unregisterSpacePan = registerSpacebarMapPan({
          id: 'mobile-isometric-map',
          getContainer: () => rootRef.current || mapHostRef.current,
          getMap: () => mapRef.current,
          kind: 'maplibre',
          onPanStart: () => {
            clearSuppressMove();
            userMovedRef.current = true;
            userDraggedRef.current = true;
            userMovePendingRef.current = true;
          }
        });
        const wheelStageEl = rootRef.current || mapHostRef.current;
        const onMobileIsoObjectWheel = createMapObjectWheelHandler({
          getMap: () => mapRef.current,
          getMapLibre: () => maplibregl,
          getStageEl: () => wheelStageEl,
          getMapHostEl: () => mapHostRef.current,
          ignoreSelector:
            '.mobile-iso-controls, .mobile-iso-top-bar, .mobile-iso-bottom-bar, .mobile-iso-hud, .mobile-iso-scale-bar, .mobile-iso-search-box, .map3d-search-results',
          resolveTarget: ({ targetEl, px, py }) => {
            const entries = entriesRef.current || [];
            const entryByUpper = new Map();
            for (const entry of entries) {
              const up = String(entry?.parcel?.parcelId || '').trim().toUpperCase();
              if (up) entryByUpper.set(up, entry);
            }
            const scList = hydratedSculpturesRef.current || [];
            const primary = primaryEntryRef.current || null;
            const getParentCtx = (sc) => {
              const up = String(sc?.parcelId || '').trim().toUpperCase();
              const matched = (up ? entryByUpper.get(up) : null) || primary;
              return { vol: matched?.volume || null, overviewScale: 1 };
            };

            // 1) Floating artwork / pending preview label pill
            const artEl =
              targetEl && typeof targetEl.closest === 'function'
                ? targetEl.closest('[data-sculpture-id]')
                : null;
            if (artEl) {
              const scId = String(artEl.dataset?.sculptureId || '').trim();
              const sc = scList.find((item) => String(item?.id || '') === scId) || null;
              if (sc) {
                const ctx = getParentCtx(sc);
                const span = resolveSculptureWorldSpan(sc, {
                  liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
                  parentVol: ctx.vol,
                  overviewScale: 1
                });
                if (span) {
                  return {
                    kind: 'sculpture-label',
                    id: scId,
                    lng: span.lng,
                    lat: span.lat,
                    altitudeMeters: interpolateTargetAltitude({
                      baseAlt: span.baseAlt,
                      topAlt: span.topAlt
                    })
                  };
                }
              }
            }

            // 2) Floating land label pill
            const landEl =
              targetEl && typeof targetEl.closest === 'function'
                ? targetEl.closest('[data-parcel-id], [data-testid="plot-land-label"]')
                : null;
            if (landEl) {
              const pid = String(landEl.dataset?.parcelId || '').trim().toUpperCase();
              const matched = (pid ? entryByUpper.get(pid) : null) || primary;
              if (matched?.volume) {
                return resolveVolumeWorldAnchor(map, maplibregl, matched.volume, {
                  kind: 'parcel-label',
                  id: matched.parcel?.parcelId || pid
                });
              }
            }

            // 3) Direct canvas hit on a 3D sculpture
            const scHit = hitTestSculptureWorldAnchorAtScreenPt(map, maplibregl, scList, px, py, {
              getTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
              getParentContext: getParentCtx
            });
            if (scHit) return scHit;

            if (styleReadyRef.current && map.getLayer?.('mobile-iso-sculptures-extrusion')) {
              try {
                const hits = map.queryRenderedFeatures([px, py], {
                  layers: ['mobile-iso-sculptures-extrusion']
                });
                const scId = String(hits?.[0]?.properties?.sculptureId || '').trim();
                const sc = scId ? scList.find((item) => String(item?.id || '') === scId) : null;
                if (sc) {
                  const ctx = getParentCtx(sc);
                  const span = resolveSculptureWorldSpan(sc, {
                    liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
                    parentVol: ctx.vol,
                    overviewScale: 1
                  });
                  if (span) {
                    return {
                      kind: 'sculpture',
                      id: scId,
                      lng: span.lng,
                      lat: span.lat,
                      altitudeMeters: interpolateTargetAltitude({
                        baseAlt: span.baseAlt,
                        topAlt: span.topAlt
                      })
                    };
                  }
                }
              } catch {
                // ignore query race
              }
            }

            // 4) Primary or visible 3D land prism under cursor
            const candidates = primary ? [primary, ...(otherEntriesRef.current || [])] : entries;
            for (const entry of candidates) {
              const vol = entry?.volume || null;
              if (!vol) continue;
              const geom = computePrismScreenGeometry(map, maplibregl, vol);
              if (hitTestMintedParcelPrism(px, py, geom, 10)?.hit) {
                return resolveVolumeWorldAnchor(map, maplibregl, vol, {
                  cursorY: py,
                  kind: 'parcel',
                  id: entry?.parcel?.parcelId || ''
                });
              }
            }
            return null;
          },
          onUserZoom: () => {
            clearSuppressMove();
            userMovedRef.current = true;
            userDraggedRef.current = true;
            userMovePendingRef.current = true;
          },
          onAfterZoom: () => {
            drawWireframes();
          }
        });
        wheelStageEl?.addEventListener?.('wheel', onMobileIsoObjectWheel, {
          passive: false,
          capture: true
        });
        setLiveBearing(Number(startBearing.toFixed(1)));
        setLiveZoom(Number(startZoom.toFixed(2)));
        setFittedToModels(Boolean(initFit?.fittedToModels));

        let tileErrCount = 0;
        let contextLostTimer = null;

        const applyOsmFallback = () => {
          if (fallbackAppliedRef.current) return;
          fallbackAppliedRef.current = true;
          styleReadyRef.current = false;
          try {
            map.setStyle(getFallbackMapLibreStyleForTheme(mapThemeRef.current));
          } catch {
            if (typeof onToggle2DRef.current === 'function') {
              onToggle2DRef.current();
            } else {
              setWebglAvailable(false);
            }
          }
        };

        const styleTimeout = setTimeout(() => {
          if (!cancelled && !styleReadyRef.current && !fallbackAppliedRef.current) {
            applyOsmFallback();
          }
        }, 8000);

        const glCanvas = map.getCanvas?.();
        const onContextLost = (ev) => {
          ev.preventDefault();
          if (cancelled) return;
          setWebglLost(true);
          try {
            const c = map.getCenter?.();
            if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
              lastCameraViewRef.current = {
                lat: Number(c.lat.toFixed(6)),
                lng: Number(c.lng.toFixed(6)),
                zoom: Number((map.getZoom?.() ?? startZoom).toFixed(2)),
                pitch: Number((map.getPitch?.() ?? startPitch).toFixed(1)),
                bearing: Number((map.getBearing?.() ?? startBearing).toFixed(1))
              };
            }
          } catch {
            // ignore
          }
          clearTimeout(contextLostTimer);
          contextLostTimer = setTimeout(() => {
            if (cancelled) return;
            if (contextLossCountRef.current < 1) {
              contextLossCountRef.current += 1;
              lowPowerModeRef.current = true;
              setMapRemountNonce((n) => n + 1);
            } else if (typeof onToggle2DRef.current === 'function') {
              onToggle2DRef.current();
            } else {
              setWebglAvailable(false);
            }
          }, 450);
        };
        const onContextRestored = () => {
          clearTimeout(contextLostTimer);
          contextLostTimer = null;
          setWebglLost(false);
          try {
            map.triggerRepaint?.();
            drawWireframes();
          } catch {
            // ignore
          }
        };
        glCanvas?.addEventListener?.('webglcontextlost', onContextLost, false);
        glCanvas?.addEventListener?.('webglcontextrestored', onContextRestored, false);
        map.__graffilandCleanup = () => {
          wheelStageEl?.removeEventListener?.('wheel', onMobileIsoObjectWheel, { capture: true });
          unregisterSpacePan();
          unregisterPinchZoom();
          clearTimeout(styleTimeout);
          clearTimeout(contextLostTimer);
          glCanvas?.removeEventListener?.('webglcontextlost', onContextLost);
          glCanvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
        };

        map.on('style.load', () => {
          clearTimeout(styleTimeout);
          setWebglLost(false);
          ensureLayers(map);
          setMapReady(true);
        });

        map.on('load', () => {
          clearTimeout(styleTimeout);
          setWebglLost(false);
          ensureLayers(map);
          setMapReady(true);
          if (
            !userMovedRef.current &&
            !userDraggedRef.current &&
            !isFullExpandedRef.current &&
            primaryEntryRef.current
          ) {
            reframeActiveShowcaseTarget({ animate: false });
          } else if (
            !hasSavedView &&
            !userDraggedRef.current &&
            isFullExpandedRef.current &&
            !isDesktopRef.current &&
            primaryEntryRef.current
          ) {
            fitCameraToTarget({
              targetEntry: primaryEntryRef.current,
              fitCluster: !showcaseModeRef.current,
              animate: false
            });
          }
        });

        map.on('error', (ev) => {
          if (ev?.sourceId === 'openmaptiles') {
            tileErrCount += 1;
          }
          if (!fallbackAppliedRef.current && (!styleReadyRef.current || tileErrCount >= 3)) {
            applyOsmFallback();
          }
        });

        const markUserDragGesture = () => {
          clearSuppressMove();
          userMovedRef.current = true;
          userDraggedRef.current = true;
          userMovePendingRef.current = true;
        };
        const markUserZoomGesture = (ev) => {
          if (ev?.originalEvent || !suppressMoveFlagRef.current) {
            markUserDragGesture();
          }
        };
        map.on('dragstart', markUserDragGesture);
        map.on('drag', markUserDragGesture);
        map.on('dragend', markUserDragGesture);
        map.on('rotatestart', markUserDragGesture);
        map.on('pitchstart', markUserDragGesture);
        map.on('zoomstart', markUserZoomGesture);

        map.on('move', (ev) => {
          drawWireframes();
          if (ev?.originalEvent) {
            markUserDragGesture();
          } else if (!suppressMoveFlagRef.current) {
            userMovedRef.current = true;
          }
        });

        map.on('moveend', () => {
          const wasUserInitiated = userMovePendingRef.current;
          userMovePendingRef.current = false;
          const c = map.getCenter();
          const b = Number(map.getBearing().toFixed(1));
          const z = Number(map.getZoom().toFixed(2));
          const p = Number(map.getPitch().toFixed(1));
          setLiveBearing(b);
          setLiveZoom(z);
          if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
            const vp = {
              lat: Number(c.lat.toFixed(6)),
              lng: Number(c.lng.toFixed(6)),
              zoom: z,
              pitch: p,
              bearing: b,
              userInitiated: wasUserInitiated
            };
            lastCameraViewRef.current = vp;
            onViewportChangeRef.current?.(vp);
          }
          drawWireframes();
          if (isFullExpandedRef.current || overviewZoomActiveRef.current) {
            syncMapSourcesRef.current?.();
          }
        });

        map.on('render', drawWireframes);

        // Tap a 3D sculpture or land prism to select it
        map.on('click', (e) => {
          try {
            if (map.getLayer('mobile-iso-sculptures-extrusion')) {
              const scHits = map.queryRenderedFeatures(e.point, {
                layers: ['mobile-iso-sculptures-extrusion']
              });
              const scId = scHits?.[0]?.properties?.sculptureId;
              if (scId && onSelectSculptureRef.current) {
                const matchSc = (hydratedSculpturesRef.current || []).find((s) => s.id === scId);
                if (matchSc) {
                  onSelectSculptureRef.current(matchSc);
                  return;
                }
              }
            }
            // In showcase mode, pick any 3D artwork whose projected anchor or screen bounds are
            // under the click — including models whose floating labels are decluttered (>3 models).
            if (showcaseModeRef.current && onSelectSculptureRef.current) {
              let best = null;
              let bestDist = 32;
              for (const c of latestCalloutsRef.current) {
                const d = Math.hypot(e.point.x - c.targetX, e.point.y - c.targetY);
                if (d < bestDist) {
                  bestDist = d;
                  best = c.sculpture || null;
                }
              }
              if (!best && latestSculptureHitTargetsRef.current.length > 0) {
                let bestHit = null;
                let bestHitDist = 36;
                for (const t of latestSculptureHitTargetsRef.current) {
                  const r = t.rect;
                  const insideRect =
                    r &&
                    e.point.x >= r.x - 8 &&
                    e.point.x <= r.x + r.w + 8 &&
                    e.point.y >= r.y - 8 &&
                    e.point.y <= r.y + r.h + 8;
                  const d = Math.hypot(e.point.x - t.x, e.point.y - t.y);
                  if (insideRect) {
                    if (!bestHit || d < bestHitDist) {
                      bestHitDist = d;
                      bestHit = t.sculpture;
                    }
                  } else if (d < bestHitDist) {
                    bestHitDist = d;
                    bestHit = t.sculpture;
                  }
                }
                if (bestHit) best = bestHit;
              }
              if (best) {
                onSelectSculptureRef.current(best);
                return;
              }
            }
            // Check rendered canvas land labels first, then 3D parcel boundary/prism walls, then 2D floor layer
            const selectMatchedParcel = (parcelObj) => {
              if (!parcelObj) return false;
              if (showcaseModeRef.current && onSelectLandRef.current) {
                onSelectLandRef.current(parcelObj);
                return true;
              }
              if (onSelectParcelRef.current) {
                onSelectParcelRef.current(parcelObj);
                return true;
              }
              return false;
            };

            const targets = latestLandHitTargetsRef.current || [];
            for (let ti = targets.length - 1; ti >= 0; ti -= 1) {
              const t = targets[ti];
              const r = t.labelRect;
              if (
                r &&
                e.point.x >= r.x - 4 &&
                e.point.x <= r.x + r.w + 4 &&
                e.point.y >= r.y - 4 &&
                e.point.y <= r.y + r.h + 4
              ) {
                if (selectMatchedParcel(t.parcel)) return;
              }
            }
            for (let ti = targets.length - 1; ti >= 0; ti -= 1) {
              const t = targets[ti];
              if (hitTestMintedParcelPrism(e.point.x, e.point.y, t.geom, 10)?.hit) {
                if (selectMatchedParcel(t.parcel)) return;
              }
            }

            if (map.getLayer('mobile-iso-lands-floor-fill')) {
              const landHits = map.queryRenderedFeatures(e.point, {
                layers: ['mobile-iso-lands-floor-fill']
              });
              const pid = landHits?.[0]?.properties?.parcelId;
              if (pid) {
                const matchEntry = (entriesRef.current || []).find(
                  (entry) => entry.parcel.parcelId === pid
                );
                if (matchEntry) {
                  selectMatchedParcel(matchEntry.parcel);
                }
              }
            }
          } catch {
            // ignore query errors while layers initialize
          }
        });
      })
      .catch(() => {
        if (!cancelled) setWebglAvailable(false);
      });

    return () => {
      cancelled = true;
      clearSuppressMove();
      styleReadyRef.current = false;
      fallbackAppliedRef.current = false;
      if (visibleSyncRafRef.current) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(visibleSyncRafRef.current);
        } else {
          clearTimeout(visibleSyncRafRef.current);
        }
        visibleSyncRafRef.current = 0;
      }
      if (mapRef.current) {
        try {
          mapRef.current.__graffilandCleanup?.();
          mapRef.current.remove();
        } catch {
          // ignore cleanup errors
        }
        mapRef.current = null;
      }
      setMapReady(false);
      setThreeLoadingCount(0);
    };
  }, [clearSuppressMove, drawWireframes, fitCameraToTarget, mapRemountNonce, reframeActiveShowcaseTarget, resolveShowcaseStageInsets, syncMapSources, webglAvailable]);

  // Live Dark / Light basemap theme switching
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedMapThemeRef.current === mapTheme) return;
    appliedMapThemeRef.current = mapTheme;
    styleReadyRef.current = false;
    fallbackAppliedRef.current = false;
    try {
      map.setStyle(getMapLibreStyleForTheme(mapTheme));
    } catch {
      // ignore if map is unmounting
    }
  }, [mapTheme]);

  // Keep GeoJSON sources & showcase callouts synced when parcels, sculptures, hydration, full-view, or selection change
  useEffect(() => {
    syncMapSources();
  }, [resolvedEntries, effectiveSelectedId, hydratedSculptures, selectedSculptureId, isolateFocusedSculpture, highlightedSculptureId, landSelected, showcaseMode, declutterBusyLabels, isFullExpanded, isDesktop, userLocation, unitSystem, syncMapSources]);

  // Smoothly re-frame on initial mount, explicit land selection change, or explicit land-focus click —
  // never snap back to the origin after the user has dragged/panned the map.
  useEffect(() => {
    if (!primaryEntry?.volume) return;
    const tickAdvanced = focusParcelTick > lastHandledFocusTickRef.current;
    lastHandledFocusTickRef.current = focusParcelTick;
    const explicitSelectedId = String(selectedParcelId || '').trim();
    const explicitSelectionChanged = Boolean(
      explicitSelectedId && explicitSelectedId !== lastExplicitSelectedIdRef.current
    );
    lastExplicitSelectedIdRef.current = explicitSelectedId;
    const parcelId = primaryEntry.parcel?.parcelId || '';
    const parcelChanged = Boolean(parcelId && parcelId !== lastFittedParcelIdRef.current);

    // While single-object scroll spotlight or an explicit sculpture focus request is active,
    // don't override the tight sculpture camera with a zoomed-out Land frame unless focusParcelTick explicitly advanced.
    if (
      selectedSculptureIdRef.current &&
      !tickAdvanced &&
      (isolateFocusedSculptureRef.current ||
        focusSculptureTick > lastHandledSculptureFocusTickRef.current)
    ) {
      lastFittedParcelIdRef.current = parcelId;
      return;
    }

    if (
      tickAdvanced ||
      explicitSelectionChanged ||
      (!userMovedRef.current &&
        !userDraggedRef.current &&
        (parcelChanged || !lastFittedParcelIdRef.current))
    ) {
      userMovedRef.current = false;
      userDraggedRef.current = false;
      userMovePendingRef.current = false;
      lastFittedParcelIdRef.current = parcelId;
      fitCameraToTarget({
        targetEntry: primaryEntry,
        animate: tickAdvanced || explicitSelectionChanged || parcelChanged
      });
    }
  }, [focusParcelTick, focusSculptureTick, selectedParcelId, primaryEntry, fitCameraToTarget]);

  // Smoothly center a selected 3D artwork/object isometrically whenever an object tag is clicked
  // or a single approved item is focused automatically on desktop full-screen views.
  useEffect(() => {
    const tickAdvanced = focusSculptureTick > lastHandledSculptureFocusTickRef.current;
    if (!tickAdvanced) return;
    if (!selectedSculptureId) {
      lastHandledSculptureFocusTickRef.current = focusSculptureTick;
      return;
    }
    if (webglAvailable && !mapReady) return;
    const targetSc =
      (hydratedSculptures || []).find((s) => s?.id === selectedSculptureId) ||
      (sculptures || []).find((s) => s?.id === selectedSculptureId) ||
      null;
    if (!targetSc) return;
    lastHandledSculptureFocusTickRef.current = focusSculptureTick;
    userMovedRef.current = false;
    userDraggedRef.current = false;
    userMovePendingRef.current = false;
    fitCameraToSculpture(targetSc, { animate: true });
  }, [focusSculptureTick, selectedSculptureId, webglAvailable, mapReady, hydratedSculptures, sculptures, fitCameraToSculpture]);

  // Fly directly to a Google Maps / location search target selected from MobileMapSheet
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !searchFocusLocation) return;
    const ts = Number(searchFocusLocation.ts || 0);
    if (ts && ts <= lastSearchFocusTsRef.current) return;
    const lat = Number(searchFocusLocation.lat);
    const lng = Number(searchFocusLocation.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    lastSearchFocusTsRef.current = ts || Date.now();
    userMovedRef.current = true;
    userDraggedRef.current = true;
    userMovePendingRef.current = false;
    beginSuppressMove(800);
    const vp = searchFocusLocation.viewport;
    if (
      vp &&
      Number.isFinite(vp.swLng) &&
      Number.isFinite(vp.swLat) &&
      Number.isFinite(vp.neLng) &&
      Number.isFinite(vp.neLat) &&
      [
        'city',
        'town',
        'county',
        'state',
        'region',
        'country',
        'postal',
        'neighborhood',
        'landmark'
      ].includes(String(searchFocusLocation.category || '').toLowerCase()) &&
      typeof map.fitBounds === 'function'
    ) {
      map.fitBounds(
        [
          [vp.swLng, vp.swLat],
          [vp.neLng, vp.neLat]
        ],
        { padding: 40, maxZoom: 17.5, pitch: 52, bearing: -26, duration: 750 }
      );
    } else if (typeof map.flyTo === 'function') {
      map.flyTo({
        center: [lng, lat],
        zoom: resolveZoomForSearchCategory(searchFocusLocation.category),
        pitch: 52,
        duration: 750
      });
    }
  }, [searchFocusLocation, mapReady, beginSuppressMove]);

  // Resize MapLibre cleanly whenever container height switches between compact & full-screen
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageDims({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
      const map = mapRef.current;
      if (!map) return;
      map.resize();
      drawWireframes();
      if (!userMovedRef.current && !userDraggedRef.current && !isFullExpandedRef.current && primaryEntryRef.current) {
        reframeActiveShowcaseTarget({ animate: false });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawWireframes, reframeActiveShowcaseTarget]);

  // Re-frame cleanly once measured floating header/drawer insets settle (never overriding user drags)
  useEffect(() => {
    if (!mapReady || !showcaseModeRef.current) return;
    drawWireframes();
    if (!userMovedRef.current && !userDraggedRef.current && primaryEntryRef.current) {
      reframeActiveShowcaseTarget({ animate: false });
    }
  }, [topSafeInsetPx, bottomSafeInsetPx, mapReady, drawWireframes, reframeActiveShowcaseTarget]);

  // One-shot auto-refit after async 3D sculpture models finish loading on first visit (or scroll-focused
  // object spotlight) so real GLB/voxel rendered bounds fill the viewport cleanly without overriding drags.
  useEffect(() => {
    const isIsolatingNow = Boolean(isolateFocusedSculpture && selectedSculptureId);
    if ((!showcaseMode && !isIsolatingNow) || !mapReady || !primaryEntry?.volume) return;
    const pid = String(primaryEntry.parcel?.parcelId || primaryEntry.volume?.parcelId || '').trim();
    if (!pid) return;
    const map = mapRef.current;
    if (!map) return;
    const visibleModels = (hydratedSculptures || []).filter(
      (sc) => sc && !sc.hidden && sc.id && (!sc.parcelId || sc.parcelId === pid)
    );
    const activeSelId = String(selectedSculptureIdRef.current || '').trim();
    const activeSelSc = activeSelId
      ? visibleModels.find((sc) => sc.id === activeSelId) ||
        (hydratedSculptures || []).find((sc) => sc && !sc.hidden && sc.id === activeSelId) ||
        null
      : null;
    if (isIsolatingNow && !activeSelSc) return;
    const hostCanvas = map.getCanvas?.();
    const vw = hostCanvas?.clientWidth || rootRef.current?.clientWidth || 360;
    const vh = hostCanvas?.clientHeight || rootRef.current?.clientHeight || 240;
    const stageInsets = showcaseMode
      ? resolveShowcaseStageInsets(vh)
      : { topInsetPx: 50, bottomInsetPx: 36 };
    const { topInsetPx, bottomInsetPx } = stageInsets;
    const nextFit = activeSelSc
      ? computeSculptureIsometricCameraFit(activeSelSc, primaryEntry.volume, {
          viewportWidth: vw,
          viewportHeight: vh,
          bearingOffsetDeg: bearingOffsetRef.current,
          liveTransform: threeLayerRef.current?.getTransform?.(activeSelSc.id) || null,
          showcaseMode: true,
          topInsetPx,
          bottomInsetPx,
          isMobile: !isDesktopRef.current,
          maxZoom: 23.4
        })
      : computeShowcaseLandCameraFit(primaryEntry.volume, {
          viewportWidth: vw,
          viewportHeight: vh,
          bearingOffsetDeg: bearingOffsetRef.current,
          topInsetPx,
          bottomInsetPx,
          isMobile: !isDesktopRef.current,
          maxZoom: 23.4,
          sculptures: visibleModels,
          getLiveTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
          fitToModels: true
        });
    const refitKey = isIsolatingNow ? `${pid}:${activeSelId}` : pid;
    const curCenterObj = map.getCenter?.();
    const decision = shouldAutoRefitAfterModelBoundsLoad({
      showcaseMode: Boolean(showcaseMode || isIsolatingNow),
      mapReady,
      parcelId: refitKey,
      alreadyRefittedParcelId: asyncModelRefitParcelRef.current,
      userMoved: userMovedRef.current,
      userDragged: userDraggedRef.current,
      threeLoadingCount,
      hydratingModelsCount,
      loadedThree3dCount,
      hasVisibleModels: isIsolatingNow ? Boolean(activeSelSc) : visibleModels.length > 0,
      currentZoom: map.getZoom?.(),
      nextZoom: nextFit?.zoom ?? null,
      currentCenter:
        curCenterObj && Number.isFinite(curCenterObj.lng) && Number.isFinite(curCenterObj.lat)
          ? [curCenterObj.lng, curCenterObj.lat]
          : null,
      nextCenter: nextFit?.center ?? null
    });
    if (decision.markDone) {
      asyncModelRefitParcelRef.current = refitKey;
    }
    if (decision.shouldRefit) {
      if (activeSelSc) {
        fitCameraToSculpture(activeSelSc, { animate: true });
      } else {
        fitCameraToTarget({ targetEntry: primaryEntry, animate: true });
      }
    }
  }, [
    showcaseMode,
    isolateFocusedSculpture,
    selectedSculptureId,
    mapReady,
    primaryEntry,
    hydratedSculptures,
    threeLoadingCount,
    hydratingModelsCount,
    loadedThree3dCount,
    resolveShowcaseStageInsets,
    fitCameraToTarget,
    fitCameraToSculpture
  ]);

  // Compute neighbor edge arrows for SVG fallback mode (and before initial WebGL paint)
  useEffect(() => {
    if (webglAvailable && mapReady) return;
    if (!primaryEntry?.volume) {
      if (neighborArrowsSigRef.current !== '') {
        neighborArrowsSigRef.current = '';
        setNeighborArrows([]);
      }
      return;
    }
    const vw = stageDims.width || 360;
    const vh = stageDims.height || 240;
    const hideShortDesktopArrows = shouldHideCrowdedDesktopEdgeArrows({
      isDesktop,
      showcaseMode,
      viewportHeight: vh
    });
    const reservedRects = buildDefaultHudReservedRects({ stageWidth: vw, stageHeight: vh });
    const fallbackBottomInset =
      !isDesktop && Number.isFinite(Number(bottomSafeInsetPx)) && Number(bottomSafeInsetPx) > 0
        ? Math.max(38, Number(bottomSafeInsetPx) + 4)
        : 38;
    const nextArrows = hideShortDesktopArrows
      ? []
      : computeNeighborEdgeArrows({
          focusedEntry: primaryEntry,
          otherEntries,
          viewportWidth: vw,
          viewportHeight: vh,
          bearingDeg: liveBearing,
          reservedRects,
          maxArrows: showcaseMode ? 2 : null,
          bottomInsetY: fallbackBottomInset,
          pinEdgeArrowsToBottom: Boolean(showcaseMode && !isDesktop),
          unitSystem
        });
    const nextSig = buildNeighborArrowsSignature(nextArrows);
    if (nextSig !== neighborArrowsSigRef.current) {
      neighborArrowsSigRef.current = nextSig;
      setNeighborArrows(nextArrows);
    }
  }, [webglAvailable, mapReady, primaryEntry, otherEntries, stageDims.width, stageDims.height, liveBearing, showcaseMode, isDesktop, bottomSafeInsetPx, unitSystem]);

  // Entering Full View unlocks free 3D/2D camera navigation & crisply resizes canvas/wireframes
  useEffect(() => {
    const enteringFull = isFullExpanded && !prevFullExpandedRef.current;
    prevFullExpandedRef.current = Boolean(isFullExpanded);
    if (isFullExpanded) {
      userMovedRef.current = true;
    }

    const syncAfterResize = ({ allowReframe = false } = {}) => {
      const map = mapRef.current;
      if (!map) return;
      try {
        map.resize();
        drawWireframes();
        map.triggerRepaint?.();
      } catch {
        // ignore if mid-teardown
      }
      if (!allowReframe) return;
      if (enteringFull && !userDraggedRef.current && primaryEntryRef.current) {
        if (!showcaseModeRef.current) {
          fitCameraToTarget({ targetEntry: primaryEntryRef.current, fitCluster: true, animate: true });
        } else if (!isDesktopRef.current) {
          reframeActiveShowcaseTarget({ animate: true });
        }
      } else if (
        !isFullExpanded &&
        !userMovedRef.current &&
        !userDraggedRef.current &&
        primaryEntryRef.current
      ) {
        reframeActiveShowcaseTarget({ animate: true });
      }
    };

    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => syncAfterResize({ allowReframe: false }))
        : 0;
    const t1 = setTimeout(() => syncAfterResize({ allowReframe: true }), 90);
    const t2 = setTimeout(() => syncAfterResize({ allowReframe: false }), 260);
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [isFullExpanded, drawWireframes, fitCameraToTarget, reframeActiveShowcaseTarget]);

  function handleFitLand() {
    // Explicit user recenter: stop any drag inertia, reset angle, and fit the active target cleanly
    try {
      mapRef.current?.stop?.();
    } catch {
      // ignore
    }
    bearingOffsetRef.current = 0;
    userMovedRef.current = Boolean(isFullExpandedRef.current);
    userDraggedRef.current = false;
    userMovePendingRef.current = false;
    if (isolateFocusedSculptureRef.current && typeof onResetObjectFocus === 'function') {
      onResetObjectFocus();
    }
    if (showcaseModeRef.current && selectedSculptureIdRef.current) {
      const selId = String(selectedSculptureIdRef.current || '').trim();
      const selSc =
        (hydratedSculpturesRef.current || []).find((s) => s && s.id === selId) || null;
      if (selSc) {
        fitCameraToSculpture(selSc, { offsetDeg: 0, animate: true });
        return;
      }
    }
    fitCameraToTarget({
      targetEntry: primaryEntry,
      offsetDeg: 0,
      fitCluster: Boolean(isFullExpandedRef.current && !isDesktopRef.current && !showcaseModeRef.current),
      animate: true
    });
  }

  function handleCenterMe() {
    const map = mapRef.current;
    if (
      !userLocation ||
      !Number.isFinite(Number(userLocation.lat)) ||
      !Number.isFinite(Number(userLocation.lng))
    ) {
      return;
    }
    userMovedRef.current = true;
    userDraggedRef.current = false;
    userMovePendingRef.current = false;
    beginSuppressMove(560);
    if (map) {
      map.easeTo({
        center: [Number(userLocation.lng), Number(userLocation.lat)],
        zoom: 18,
        pitch: 55,
        duration: 520,
        essential: true
      });
    }
  }

  const stopMapGestureLeak = (e) => {
    e.stopPropagation();
  };

  const compass = formatBearingCardinal(liveBearing);
  const scaleBar = computeScaleBarForZoom(
    primaryEntry?.volume?.centerLat ?? userLocation?.lat ?? 37.7749,
    liveZoom,
    80,
    unitSystem
  );

  const primarySculptureCount = useMemo(() => {
    if (!primaryEntry?.parcel?.parcelId) return sculptures.length;
    const realSculptures = sculptures.filter(
      (s) => s && !s.isPendingPreview && !s.hidden && s.parcelId === primaryEntry.parcel.parcelId
    ).length;
    const declaredCount = Number(primaryEntry.parcel?.sculptureCount ?? 0);
    return Math.max(realSculptures, Number.isFinite(declaredCount) ? declaredCount : 0);
  }, [primaryEntry?.parcel?.parcelId, primaryEntry?.parcel?.sculptureCount, sculptures]);

  const isEmptyPrimaryLand = primarySculptureCount === 0;
  const [landLabelCopied, setLandLabelCopied] = useState(false);
  const [qrPopupParcel, setQrPopupParcel] = useState(null);
  const landLabelCopyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (landLabelCopyTimerRef.current) clearTimeout(landLabelCopyTimerRef.current);
    };
  }, []);

  const handleCopyPrimaryLandLink = useCallback(
    async (parcelArg) => {
      const targetParcel = parcelArg || primaryEntry?.parcel;
      if (!targetParcel?.parcelId) return;
      let ok = false;
      if (typeof onCopyLandShareLink === 'function') {
        const res = await onCopyLandShareLink(targetParcel);
        ok = res !== false;
      } else {
        const shareUrl =
          buildLandOgShareUrl({
            parcelId: targetParcel.parcelId,
            customName: targetParcel.customName || ''
          }) ||
          buildParcelShareUrl({
            origin: typeof window !== 'undefined' ? window.location.origin : 'https://spray.land',
            pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
            parcelId: targetParcel.parcelId,
            customName: targetParcel.customName || '',
            compact: true
          });
        ok = await copyToClipboard(shareUrl);
      }
      if (ok) {
        setLandLabelCopied(true);
        if (landLabelCopyTimerRef.current) clearTimeout(landLabelCopyTimerRef.current);
        landLabelCopyTimerRef.current = setTimeout(() => setLandLabelCopied(false), 1800);
      }
    },
    [primaryEntry?.parcel, onCopyLandShareLink]
  );

  const isIsolatingFocusedSculpture = Boolean(isolateFocusedSculpture && selectedSculptureId);

  const visibleShowcaseSculptures = useMemo(() => {
    const focusedPid = primaryEntry?.parcel?.parcelId || '';
    return (hydratedSculptures || []).filter(
      (s) =>
        s &&
        !s.hidden &&
        s.id &&
        ((isIsolatingFocusedSculpture && s.id === selectedSculptureId) ||
          !focusedPid ||
          !s.parcelId ||
          s.parcelId === focusedPid)
    );
  }, [hydratedSculptures, primaryEntry?.parcel?.parcelId, isIsolatingFocusedSculpture, selectedSculptureId]);

  const shouldDeclutterBusy = Boolean(showcaseMode || declutterBusyLabels);

  const isDeclutteredShowcaseLabels = useMemo(
    () => Boolean(shouldDeclutterBusy && shouldDeclutterArtworkCallouts(visibleShowcaseSculptures)),
    [shouldDeclutterBusy, visibleShowcaseSculptures]
  );

  const regularBusySculptureCount = useMemo(
    () =>
      visibleShowcaseSculptures.filter(
        (s) => s && !s.hidden && !s.isPendingPreview
      ).length,
    [visibleShowcaseSculptures]
  );

  const visibleShowcaseCalloutSculptures = useMemo(
    () =>
      isIsolatingFocusedSculpture
        ? filterIsolatedFocusedSculptures(visibleShowcaseSculptures, {
            isolateFocusedSculpture: true,
            focusedSculptureId: selectedSculptureId
          })
        : shouldDeclutterBusy
          ? selectVisibleCanvasCalloutSculptures(visibleShowcaseSculptures, {
              selectedSculptureId: selectedSculptureId || highlightedSculptureId || ''
            })
          : visibleShowcaseSculptures,
    [
      isIsolatingFocusedSculpture,
      shouldDeclutterBusy,
      visibleShowcaseSculptures,
      selectedSculptureId,
      highlightedSculptureId
    ]
  );

  const primaryHasPendingPreview = useMemo(
    () => visibleShowcaseCalloutSculptures.some((s) => Boolean(s?.isPendingPreview)),
    [visibleShowcaseCalloutSculptures]
  );
  const suppressLabelShareButtons = Boolean(hideLabelShareButtons || primaryHasPendingPreview);
  const shouldHighlightPrimaryLandShare = Boolean(
    highlightLandShareButtons && !suppressLabelShareButtons
  );

  const primaryLandLabel = primaryEntry
    ? showcaseMode
      ? resolveLandDisplayName(primaryEntry.parcel, { defaultName: 'Land' })
      : formatSimpleLandLabel(primaryEntry.parcel, primaryEntry.rankIndex, { maxLength: 24 })
    : 'Land';

  const canShowPrimaryAddBtn = Boolean(
    primaryEntry?.parcel &&
      onOpenAddLandItem &&
      (typeof canAddToPrimaryLand === 'boolean'
        ? canAddToPrimaryLand
        : showcaseMode || isLandPubliclyAddable(primaryEntry.parcel))
  );

  const primaryLandDirectionsAccess = useMemo(
    () =>
      primaryEntry
        ? evaluateMobileLandDirectionsAccess({
            parcel: primaryEntry.parcel,
            userLocation
          })
        : null,
    [primaryEntry, userLocation]
  );

  const primaryLandNavUrl =
    primaryEntry && primaryLandDirectionsAccess?.withinDirectionsRange
      ? primaryLandDirectionsAccess.googleMapsUrl ||
        buildGoogleMapsLandUrl(
          primaryEntry.volume?.centerLat ?? primaryEntry.parcel?.centerLat,
          primaryEntry.volume?.centerLng ?? primaryEntry.parcel?.centerLng
        )
      : '';

  return (
    <div
      ref={rootRef}
      className={`mobile-iso-map-root ${isFullExpanded ? 'is-fullscreen' : ''} ${
        showcaseMode ? 'is-showcase' : ''
      } ${hideControls ? 'is-controls-hidden' : ''}`.trim()}
      data-testid="mobile-iso-3d-map"
      data-map-mode="3d"
      data-hide-controls={hideControls ? 'true' : 'false'}
      data-labels-visible={effectiveShowLabels ? 'true' : 'false'}
      data-free-nav={isFullExpanded ? 'true' : 'false'}
      data-focused-parcel-id={primaryEntry?.parcel?.parcelId || ''}
      data-focus-tick={String(focusParcelTick || 0)}
      data-focused-sculpture-id={selectedSculptureId || ''}
      data-isolate-focused-sculpture={isIsolatingFocusedSculpture ? 'true' : 'false'}
      data-focus-sculpture-tick={String(focusSculptureTick || 0)}
      data-decluttered-labels={isDeclutteredShowcaseLabels ? 'true' : 'false'}
      data-live-zoom={String(liveZoom)}
      data-fitted-to-models={fittedToModels ? 'true' : 'false'}
      data-three-3d-models={loadedThree3dCount}
    >
      {webglAvailable ? (
        <>
          <div
            ref={mapHostRef}
            className="mobile-iso-map-canvas"
            style={webglLost ? { visibility: 'hidden' } : undefined}
          />
          <canvas
            ref={wireCanvasRef}
            className="mobile-iso-wire-canvas"
            style={webglLost ? { visibility: 'hidden' } : undefined}
            aria-hidden="true"
          />
          {!hideControls && (primaryEntry || visibleShowcaseSculptures.length > 0) && (
            <div
              className="plot-iso-callout-layer"
              data-testid="plot-iso-callout-layer"
              style={effectiveShowLabels ? undefined : { display: 'none' }}
              onPointerDown={stopMapGestureLeak}
              onTouchStart={stopMapGestureLeak}
              onMouseDown={stopMapGestureLeak}
            >
              {primaryEntry && (() => {
                const primaryTheme = resolveLandColorTheme(primaryEntry.parcel);
                const showCornerPlus = Boolean(
                  typeof onOpenAddLandItem === 'function' &&
                    ((showcaseMode && isPrimaryLandOwner) || canShowPrimaryAddBtn)
                );
                const showInlineEdit = Boolean(
                  showcaseMode && isPrimaryLandOwner && typeof onRenamePrimaryLand === 'function'
                );
                const isSoloPlusPin = Boolean(showcaseMode && showCornerPlus);
                return (
                <div
                  ref={landLabelBtnRef}
                  className={`plot-iso-land-label-stack ${isSoloPlusPin ? 'is-solo-plus-pin' : ''}`.trim()}
                  data-solo-plus-pin={isSoloPlusPin ? 'true' : 'false'}
                  data-parcel-id={primaryEntry.parcel?.parcelId || undefined}
                  style={{ display: 'none', transform: 'translateX(-50%)' }}
                >
                  <div className="map3d-land-label-pill-anchor">
                    <div
                      className={`plot-iso-land-label-pill is-focused ${landSelected ? 'is-selected' : ''} ${
                        primaryTheme.needsHumanArt ? 'is-needs-human-art' : 'is-permanent-land'
                      } ${isEmptyPrimaryLand ? 'is-empty-land' : ''} ${
                        showcaseMode ? 'is-showcase-pill' : 'is-map-sheet-pill'
                      } ${suppressLabelShareButtons ? 'is-preview-mode' : ''} ${
                        shouldHighlightPrimaryLandShare ? 'has-share-highlight' : ''
                      }`.trim()}
                      data-focused="true"
                      data-empty-land={isEmptyPrimaryLand ? 'true' : 'false'}
                      data-land-lifecycle={primaryTheme.status}
                      data-preview-mode={suppressLabelShareButtons ? 'true' : undefined}
                      data-share-highlighted={shouldHighlightPrimaryLandShare ? 'true' : undefined}
                    >
                    <button
                      type="button"
                      className={`plot-iso-land-label-btn ${landSelected ? 'is-selected' : ''}`}
                      data-testid="plot-land-label"
                      onClick={() => (onSelectLand || onSelectParcel)?.(primaryEntry.parcel)}
                      title={`Center ${primaryLandLabel}`}
                    >
                      <span className="plot-iso-land-dot" aria-hidden="true" />
                      <span className="plot-iso-land-label-text">
                        <span className="plot-iso-land-name">{primaryLandLabel}</span>
                      </span>
                    </button>
                    {!showcaseMode && typeof onOpenLandPreview === 'function' && (
                      <button
                        type="button"
                        className="plot-iso-land-details-btn"
                        data-testid="plot-land-label-details-btn"
                        aria-label={`Details — open full preview for ${primaryLandLabel}`}
                        title={`Open full preview & details for ${primaryLandLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenLandPreview(primaryEntry.parcel);
                        }}
                      >
                        Details
                      </button>
                    )}
                    {canChatOnPrimaryLand && typeof onOpenLandChat === 'function' && (
                      <button
                        type="button"
                        className="plot-iso-land-chat-btn"
                        data-testid="plot-land-label-chat-btn"
                        aria-label={`Enter Chat for ${primaryLandLabel}`}
                        title={`Enter Chat for ${primaryLandLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenLandChat(primaryEntry.parcel);
                        }}
                      >
                        <XeroIcon emoji="💬" size={15} />
                      </button>
                    )}
                    {showcaseMode && primaryLandNavUrl && (
                      <a
                        href={primaryLandNavUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="plot-iso-land-nav-btn"
                        data-testid="plot-land-label-nav-btn"
                        aria-label={`Navigate to ${primaryLandLabel}`}
                        title={`Navigate to ${primaryLandLabel}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <XeroIcon emoji="🧭" size={15} />
                      </a>
                    )}
                    {showInlineEdit && (
                      <button
                        type="button"
                        className="plot-iso-land-edit-btn"
                        data-testid="plot-land-label-owner-rename-btn"
                        aria-label={`Rename or edit ${primaryLandLabel}`}
                        title={`Rename or edit ${primaryLandLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRenamePrimaryLand(primaryEntry.parcel);
                        }}
                      >
                        ✎
                      </button>
                    )}
                    <button
                      type="button"
                      className="plot-iso-land-qr-btn"
                      data-testid="plot-land-label-qr-btn"
                      aria-label={`Scan QR code for mobile directions to ${primaryLandLabel}`}
                      title={`Scan QR code on mobile camera for directions to ${primaryLandLabel}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setQrPopupParcel(primaryEntry.parcel);
                      }}
                    >
                      <BarcodeIcon size={15} />
                    </button>
                    {!suppressLabelShareButtons && (
                      <button
                        type="button"
                        className={`plot-iso-land-share-btn ${
                          shouldHighlightPrimaryLandShare ? 'is-share-highlighted' : ''
                        }`.trim()}
                        data-testid="plot-land-label-share-btn"
                        data-share-highlighted={shouldHighlightPrimaryLandShare ? 'true' : undefined}
                        aria-label={`Share ${primaryLandLabel}`}
                        title={
                          shouldHighlightPrimaryLandShare
                            ? `Model is live! Share ${primaryLandLabel}`
                            : `Share ${primaryLandLabel} (link, X, Instagram, QR & more)`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          const ogUrl = buildLandOgShareUrl({
                            parcelId: primaryEntry.parcel.parcelId,
                            customName: primaryEntry.parcel.customName || '',
                            landName: primaryLandLabel
                          });
                          const opened = openShareHub({
                            kind: 'land',
                            parcelId: primaryEntry.parcel.parcelId,
                            parcel: primaryEntry.parcel,
                            title: primaryLandLabel,
                            landName: primaryLandLabel,
                            subtitle: primaryEntry.parcel.parcelId,
                            shareUrl: ogUrl,
                            isOwnLand: isPrimaryLandOwner,
                            onOpenQrModal: () => setQrPopupParcel(primaryEntry.parcel)
                          });
                          if (!opened) handleCopyPrimaryLandLink(primaryEntry.parcel);
                        }}
                      >
                        <ShareIcon size={15} />
                      </button>
                    )}
                    </div>
                    {showCornerPlus && (
                      <button
                        type="button"
                        className={`map3d-owned-plus-btn map3d-land-label-corner-plus ${
                          primaryEntry.parcel?.frozen ? 'is-frozen' : ''
                        } ${isPrimaryLandOwner ? '' : 'is-public'}`.trim()}
                        data-testid="plot-land-label-owner-add-btn"
                        aria-label={`Add 3D model to ${primaryLandLabel}`}
                        title={`Add 3D model to ${primaryLandLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenAddLandItem(primaryEntry.parcel.parcelId);
                        }}
                      >
                        {primaryEntry.parcel?.frozen ? '+❄️' : '+'}
                      </button>
                    )}
                  </div>
                </div>
                );
              })()}
              {visibleShowcaseCalloutSculptures.map((sc) => {
                const isSel = Boolean(selectedSculptureId && selectedSculptureId === sc.id);
                const isPendingPreview = Boolean(sc.isPendingPreview);
                const isJustApproved = Boolean(
                  !isPendingPreview && highlightedSculptureId && highlightedSculptureId === sc.id
                );
                const sculptureUrl = isPendingPreview
                  ? ''
                  : buildSculptureShareUrl(sc.id) || `?sculpture=${encodeURIComponent(String(sc.id))}`;
                const shareUrl = isPendingPreview
                  ? ''
                  : buildSculptureOgShareUrl({ sculptureId: sc.id }) || sculptureUrl;
                const calloutSizeTier = isPendingPreview
                  ? 'preview-lg'
                  : visibleShowcaseCalloutSculptures.length < ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE
                    ? 'large'
                    : 'compact';
                const isCopied = activeCopiedSculptureId === sc.id;
                const pendingReqId = isPendingPreview
                  ? String(sc.pendingRequestId || sc.pendingRequest?.id || '').trim()
                  : '';
                const isPendingBusy = Boolean(
                  pendingReqId && pendingActionBusyId === pendingReqId
                );
                const isPendingRejecting = isPendingBusy && pendingActionBusyType === 'reject';
                const isPendingApproving = isPendingBusy && pendingActionBusyType === 'approve';
                const isPendingSlow = Boolean(
                  isPendingRejecting && pendingActionSlowId === pendingReqId
                );
                return (
                  <div
                    key={sc.id}
                    ref={(el) => {
                      if (el) calloutBtnMapRef.current.set(sc.id, el);
                      else calloutBtnMapRef.current.delete(sc.id);
                    }}
                    className={`plot-iso-artwork-callout ${
                      calloutSizeTier === 'preview-lg'
                        ? 'is-callout-lg is-callout-preview-lg is-center'
                        : calloutSizeTier === 'large'
                          ? 'is-callout-lg'
                          : 'is-callout-sm'
                    } ${isSel ? 'is-selected' : ''} ${
                      isPendingPreview ? 'is-pending-preview' : ''
                    } ${isJustApproved ? 'is-just-approved' : ''} ${
                      isPendingRejecting ? 'is-pending-rejecting' : ''
                    } ${isPendingApproving ? 'is-pending-approving' : ''} ${
                      isPendingSlow ? 'is-pending-slow' : ''
                    }`.trim()}
                    data-callout-size={calloutSizeTier}
                    data-sculpture-id={sc.id}
                    data-pending-preview={isPendingPreview ? 'true' : undefined}
                    data-just-approved={isJustApproved ? 'true' : undefined}
                    data-request-id={pendingReqId || undefined}
                    data-pending-busy={
                      isPendingRejecting ? 'reject' : isPendingApproving ? 'approve' : undefined
                    }
                    data-pending-slow={isPendingSlow ? '1' : undefined}
                    style={{ display: 'none' }}
                  >
                    <button
                      type="button"
                      className="plot-iso-callout-main"
                      data-testid={isPendingPreview ? 'plot-preview-label' : 'plot-artwork-label'}
                      data-sculpture-id={sc.id}
                      data-just-approved={isJustApproved ? 'true' : undefined}
                      onClick={() => onSelectSculpture?.(sc)}
                      title={
                        isPendingPreview
                          ? `Preview (Pending Approval) — "${sc.title || '3D Artwork'}". Click to inspect & approve.`
                          : isSel && onOpenSculptureView
                            ? `Open 3D view of "${sc.title || '3D Artwork'}"`
                            : `Inspect "${sc.title || '3D Artwork'}"`
                      }
                    >
                      <span className="plot-iso-callout-title-row">
                        {isPendingPreview && (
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
                          text={sc.title || '3D Artwork'}
                          className="plot-iso-callout-title"
                        />
                      </span>
                    </button>
                    {isPendingPreview ? (
                      <PreviewCalloutActions
                        sculpture={sc}
                        title={sc.title || '3D Artwork'}
                        requestId={pendingReqId}
                        sizeTier={calloutSizeTier}
                        onOpenPreview={(scObj) =>
                          (onOpenSculptureView || onSelectSculpture)?.(scObj)
                        }
                        onApprove={onApprovePendingPreview}
                        onReject={onRejectPendingPreview}
                        busyRequestId={pendingActionBusyId}
                        busyAction={pendingActionBusyType}
                        slowRequestId={pendingActionSlowId}
                      />
                    ) : (
                      <>
                        {isDesktop &&
                          (onEditSculpture || onDeleteSculpture) &&
                          canOwnerManageSculpture?.(sc) && (
                          <span
                            className="plot-iso-owner-actions"
                            data-testid="plot-artwork-owner-actions"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {onEditSculpture && (
                              <button
                                type="button"
                                className="plot-iso-owner-action-btn"
                                data-testid="plot-artwork-label-edit-btn"
                                data-sculpture-id={sc.id}
                                aria-label={`Edit ${sc.title || '3D Artwork'}`}
                                title={`Edit "${sc.title || '3D Artwork'}"`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditSculpture(sc);
                                }}
                              >
                                ✏️
                              </button>
                            )}
                            {onDeleteSculpture && (
                              <button
                                type="button"
                                className="plot-iso-owner-action-btn is-danger"
                                data-testid="plot-artwork-label-delete-btn"
                                data-sculpture-id={sc.id}
                                aria-label={`Delete ${sc.title || '3D Artwork'}`}
                                title={`Delete "${sc.title || '3D Artwork'}"`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteSculpture(sc);
                                }}
                              >
                                🗑️
                              </button>
                            )}
                          </span>
                        )}
                        <button
                          type="button"
                          className="plot-iso-callout-details-btn"
                          data-testid="plot-artwork-details-btn"
                          data-sculpture-id={sc.id}
                          aria-label={`Details for ${sc.title || '3D Artwork'}`}
                          title={`View details for "${sc.title || '3D Artwork'}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            (onShowSculptureDetails || onOpenSculptureView || onSelectSculpture)?.(sc);
                          }}
                        >
                          <XeroIcon emoji="👀" size={calloutSizeTier === 'large' ? 13 : 11} />
                        </button>
                        {!suppressLabelShareButtons && (
                          <button
                            type="button"
                            className={`plot-iso-callout-share-btn ${isCopied ? 'is-copied' : ''}`.trim()}
                            data-testid="plot-artwork-label-share-btn"
                            data-sculpture-id={sc.id}
                            data-share-url={shareUrl}
                            aria-label={`Share ${sc.title || '3D Artwork'}`}
                            title={`Share "${sc.title || '3D Artwork'}"`}
                            onClick={(e) => {
                              e.stopPropagation();
                              const opened = openShareHub({
                                kind: 'sculpture',
                                sculptureId: sc.id,
                                parcelId: sc.parcelId || primaryEntry?.parcel?.parcelId || '',
                                title: sc.title || '3D Artwork',
                                landName: primaryLandLabel || sc.parcelName || '',
                                shareUrl,
                                isOwnLand: isPrimaryLandOwner
                              });
                              if (!opened) handleShareSculpture(sc);
                            }}
                          >
                            <ShareIcon size={calloutSizeTier === 'large' ? 14 : 12} />
                          </button>
                        )}
                        <a
                          href={sculptureUrl}
                          className="plot-iso-callout-open-btn"
                          data-testid="plot-artwork-view-btn"
                          data-sculpture-id={sc.id}
                          aria-label={`Open 3D art link for ${sc.title || '3D Artwork'}`}
                          title={`Open link for "${sc.title || '3D Artwork'}" (${sculptureUrl})`}
                          onClick={(e) => {
                            const openHandler = onOpenSculptureView || onSelectSculpture;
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
                              openHandler(sc);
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
          {webglLost ? (
            <LandViewLoadingStage
              variant="overlay"
              context="map-init"
              title="Refreshing 3D land map"
              spraySize={isDesktop ? 56 : 48}
              testId="mobile-iso-recovering-pill"
              loaderTestId="mobile-iso-init-spray-loader"
              ariaLabel="Refreshing 3D land map"
            />
          ) : (
            !mapReady && (
              <LandViewLoadingStage
                variant="overlay"
                context="map-init"
                title="Loading 3D map"
                spraySize={isDesktop ? 56 : 48}
                testId="mobile-iso-init-loading"
                loaderTestId="mobile-iso-init-spray-loader"
                ariaLabel="Loading 3D map…"
              />
            )
          )}
        </>
      ) : (
        <MobileIsoSvgFallback
          primaryEntry={primaryEntry}
          bearingDeg={liveBearing}
          sculptureCount={primarySculptureCount}
          showcaseMode={showcaseMode}
          isDesktop={isDesktop}
          sculptures={visibleShowcaseCalloutSculptures}
          selectedSculptureId={selectedSculptureId}
          highlightedSculptureId={highlightedSculptureId}
          hideLabelShareButtons={suppressLabelShareButtons}
          highlightLandShareButtons={shouldHighlightPrimaryLandShare}
          landSelected={landSelected}
          landLabelCopied={landLabelCopied}
          onSelectLand={onSelectLand}
          onSelectParcel={onSelectParcel}
          onOpenLandPreview={onOpenLandPreview}
          onCopyLandShareLink={handleCopyPrimaryLandLink}
          onOpenAddLandItem={onOpenAddLandItem}
          onOpenLandQr={(parcel) => setQrPopupParcel(parcel)}
          canAddToPrimaryLand={canAddToPrimaryLand}
          isPrimaryLandOwner={isPrimaryLandOwner}
          onRenamePrimaryLand={onRenamePrimaryLand}
          canChatOnPrimaryLand={canChatOnPrimaryLand}
          onOpenLandChat={onOpenLandChat}
          onSelectSculpture={onSelectSculpture}
          onShowSculptureDetails={onShowSculptureDetails}
          onOpenSculptureView={onOpenSculptureView}
          onApprovePendingPreview={onApprovePendingPreview}
          onRejectPendingPreview={onRejectPendingPreview}
          pendingActionBusyId={pendingActionBusyId}
          pendingActionBusyType={pendingActionBusyType}
          pendingActionSlowId={pendingActionSlowId}
          canOwnerManageSculpture={canOwnerManageSculpture}
          onEditSculpture={onEditSculpture}
          onDeleteSculpture={onDeleteSculpture}
          onCopySculptureLink={onCopySculptureLink}
          copiedSculptureId={copiedSculptureId}
          userLocation={userLocation}
          unitSystem={unitSystem}
          hideCallouts={hideControls || !effectiveShowLabels}
          isolateFocusedSculpture={isIsolatingFocusedSculpture}
          declutterBusyLabels={declutterBusyLabels}
        />
      )}

      {/* Centered Big & Fun Brand Spray-Can Waiting Stage While Models on Land Are Loading */}
      {(!webglAvailable || (mapReady && !webglLost)) &&
        (threeLoadingCount > 0 || hydratingModelsCount > 0) && (
          <LandViewLoadingStage
            variant="overlay"
            context="land-models"
            title={
              threeLoadingCount + hydratingModelsCount > 1
                ? `Loading ${threeLoadingCount + hydratingModelsCount} 3D models`
                : 'Loading 3D art'
            }
            spraySize={isDesktop ? 56 : 48}
            testId="land-models-loading-indicator"
            loaderTestId="land-models-spray-loader"
            loadingCount={threeLoadingCount + hydratingModelsCount}
            ariaLabel="Loading 3D models on land"
          />
        )}

      {/* Optional top-left viewport label (e.g. "Land" on stacked Model/Land mobile views) */}
      {viewLabel && (
        <span
          className="viewport-corner-view-label"
          data-testid="land-map-view-label"
          aria-label={`${viewLabel} view`}
        >
          <XeroIcon emoji="🗺️" size={12} />
          <span>{viewLabel}</span>
        </span>
      )}

      {/* Optional top-right Reset Origin View emoji button when embedded with hideControls=true on mobile */}
      {hideControls && showResetOriginButton && (
        <button
          type="button"
          className="btn viewport-reset-origin-btn"
          data-testid="mobile-land-reset-origin-btn"
          aria-label="Reset land origin view"
          title="Reset to origin view"
          onPointerDown={stopMapGestureLeak}
          onTouchStart={stopMapGestureLeak}
          onMouseDown={stopMapGestureLeak}
          onClick={handleFitLand}
        >
          <XeroIcon emoji="🎯" size={16} />
        </button>
      )}

      {/* Top-Right Touch-Safe Floating Map Action Bar (omitted when hideControls or hideFloatingButtons is true) */}
      {!hideControls && !hideFloatingButtons && (
      <div
        className="map-compact-fab-row mobile-iso-fab-row"
        onPointerDown={stopMapGestureLeak}
        onTouchStart={stopMapGestureLeak}
        onMouseDown={stopMapGestureLeak}
      >
        {onToggle2D && (
          <button
            type="button"
            className="btn map-recenter-fab map-mode-toggle-fab is-3d-active"
            data-testid="mobile-map-2d-toggle-btn"
            aria-label="Switch to 2D map"
            title="Switch back to 2D map"
            onClick={onToggle2D}
          >
            <XeroIcon emoji="🗺️" size={16} /> 2D
          </button>
        )}
        {resolvedEntries.length > 0 && (
          <button
            type="button"
            className="btn map-recenter-fab"
            data-testid="mobile-map-fit-btn"
            aria-label="Recenter and fit land in 3D view"
            title="Recenter and fit 3D land"
            onClick={handleFitLand}
          >
            <XeroIcon emoji="🎯" size={16} /> Fit
          </button>
        )}
        {userLocation && (
          <button
            type="button"
            className="btn map-recenter-fab is-square-icon"
            data-testid="mobile-map-me-btn"
            aria-label="Center 3D map on my location"
            title="Center on my GPS location"
            onClick={handleCenterMe}
          >
            <XeroIcon emoji="📍" size={18} />
          </button>
        )}
        <button
          type="button"
          className="btn map-recenter-fab is-square-icon"
          data-testid="mobile-map-theme-toggle-btn"
          aria-label={isDarkMap ? 'Switch map to Light Mode' : 'Switch map to Dark Mode'}
          title={isDarkMap ? 'Switch map to Light Mode' : 'Switch map to Dark Mode'}
          onClick={toggleMapTheme}
        >
          <XeroIcon emoji={isDarkMap ? '🌙' : '☀️'} size={17} />
        </button>
        {onToggleFullMap && (
          <button
            type="button"
            className={`btn map-recenter-fab is-square-icon ${isFullExpanded ? 'is-expanded' : ''}`.trim()}
            data-testid="mobile-map-fullscreen-btn"
            aria-label={isFullExpanded ? 'Exit full map' : 'Expand map'}
            aria-pressed={isFullExpanded}
            title={isFullExpanded ? 'Exit full-screen map' : 'Expand map full-screen'}
            onClick={onToggleFullMap}
          >
            <XeroIcon emoji={isFullExpanded ? '↙️' : '↕️'} size={17} />
          </button>
        )}
        <span className="land-preview-map-info" data-testid="mobile-iso-map-info">
          <InfoTip title="How to Navigate This Map" mode="popover" align="right">
            Drag to rotate or pan, scroll/pinch to zoom, tap <strong>🎯 Fit</strong> to re-center,{' '}
            <strong>📍</strong> to jump to your location, <strong>↕️</strong> to expand the map, or{' '}
            <strong>🗺️ 2D</strong> to switch to top-down view. <strong>Neon Pink</strong> lands are
            permanent; <strong>Amber</strong> lands need a human to place IRL AR artwork before
            their timer expires.
          </InfoTip>
        </span>
      </div>
      )}

      {/* Bottom-Left Compact 3D HUD (Mode; Compass & Scale Bar desktop-only) */}
      {!hideControls && (
      <div className="mobile-iso-hud-bottom" aria-hidden="true">
        <span className="mobile-iso-hud-chip is-accent" data-testid="mobile-iso-mode-chip">
          {isFullExpanded ? '3D FREE' : '3D'}
        </span>
        {isDesktop && (
          <>
            <span className="mobile-iso-hud-chip mono" data-testid="mobile-iso-compass-chip">
              <XeroIcon emoji="🧭" size={12} />
              <span>
                {compass.label} {compass.degrees}°
              </span>
            </span>
            <span className="mobile-iso-scale-chip mono" data-testid="mobile-iso-scale-chip">
              <span
                className="mobile-iso-scale-bar"
                style={{ width: `${Math.max(24, scaleBar.widthPx)}px` }}
              />
              <span>{scaleBar.label}</span>
            </span>
          </>
        )}
      </div>
      )}

      {/* Bottom-Center Compact Objects Count Pill when >3 floating labels on a busy Land auto-declutter */}
      {!showcaseMode &&
        !hideControls &&
        !hideFloatingButtons &&
        effectiveShowLabels &&
        !isIsolatingFocusedSculpture &&
        isDeclutteredShowcaseLabels &&
        regularBusySculptureCount > 0 && (
          <button
            type="button"
            className="mobile-iso-decluttered-objects-chip"
            data-testid="mobile-iso-decluttered-objects-chip"
            onPointerDown={stopMapGestureLeak}
            onTouchStart={stopMapGestureLeak}
            onMouseDown={stopMapGestureLeak}
            onClick={() =>
              onBrowseBusyLandObjects?.(primaryEntry?.parcel || null, regularBusySculptureCount)
            }
            aria-label={`Browse ${regularBusySculptureCount} objects on ${primaryLandLabel}`}
            title={`${regularBusySculptureCount} objects auto-decluttered so 3D models stay unobstructed — tap to browse`}
          >
            <XeroIcon emoji="🧊" size={12} />
            <span>{regularBusySculptureCount} objects</span>
            <span className="mobile-iso-decluttered-objects-chevron" aria-hidden="true">▾</span>
          </button>
        )}

      {/* Bottom-Right Compact Labels Switch (ON by default) */}
      {!hideControls && !hideFloatingButtons && (
        <MapLabelsToggleSwitch
          checked={effectiveShowLabels}
          onToggle={handleToggleLabels}
        />
      )}

      {/* On-Screen Pointer Tags & Off-Screen Viewport-Edge Directional Labels */}
      {!hideControls && !hideFloatingButtons && effectiveShowLabels && (
      <NeighborEdgeArrowsOverlay
        arrows={isIsolatingFocusedSculpture ? [] : neighborArrows}
        viewportWidth={stageDims.width}
        viewportHeight={stageDims.height}
        onSelectParcel={(targetParcel) => onSelectParcel?.(targetParcel, { fromEdgeTag: true })}
        onSelectSculpture={(sc) => onSelectSculpture?.(sc, { fromEdgeTag: true })}
      />
      )}

      {!hideControls && qrPopupParcel && (
        <LandQrCodePopover parcel={qrPopupParcel} onClose={() => setQrPopupParcel(null)} />
      )}
    </div>
  );
}
