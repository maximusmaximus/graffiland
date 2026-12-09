import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { formatPrivateAgentLabel } from '../../../shared/userDisplay.mjs';
import { api, resolveApiUrl } from '../utils/api.js';
import {
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  registerDesktopZoomableMap,
  zoomMapLibreByDelta
} from '../utils/desktopMapPinchZoom.js';
import {
  buildParcelGeoSummary,
  computeIsometricCameraFit,
  computeScaleBarForZoom,
  formatBearingCardinal,
  resolveParcelVolume
} from '../utils/landPreviewHelpers.js';
import {
  resolveLandColorTheme,
  resolveNeighborLand2dStyle
} from '../utils/landMapHelpers.js';
import { isWithinDirectionsRange } from '../utils/landDirectionsQr.js';
import { hasWebGLSupport, loadMapLibre } from '../utils/loadMapLibre.js';
import {
  computePrismScreenGeometry,
  hitTestMintedParcelPrism,
  projectLngLatAltToScreen
} from '../utils/map3dProjection.js';
import {
  createMapObjectWheelHandler,
  hitTestSculptureWorldAnchorAtScreenPt,
  interpolateTargetAltitude,
  resolveSculptureWorldSpan,
  resolveVolumeWorldAnchor
} from '../utils/mapObjectWheelZoom.js';
import {
  ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE,
  buildProjectedLandBox,
  computeSideArtworkCallouts,
  drawArtworkCalloutLeader,
  drawFloatingLandLabelArrow,
  drawFloatingLandLabelPill,
  findPolylineBoxEntry,
  formatLeaderPolylinePoints,
  planFloatingLandLabel,
  routeLeaderPolyline
} from '../utils/map3dLabelOverlay.js';
import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import { buildDefaultHudReservedRects } from '../utils/canvasLabelLayout.js';
import { createSculptureThreeLayer } from '../utils/map3dSculptureLayer.js';
import {
  buildNeighborArrowsSignature,
  computeNeighborEdgeArrows
} from '../utils/neighborEdgeArrows.js';
import { drawDepthFadedPrismEdges } from '../utils/prismDepthFade.js';
import { collectProjectedBuildingOccluders } from '../utils/buildingWireframeFade.js';
import { buildSculptures3DGeoJson } from '../utils/sculpture3dGeoJson.js';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { formatDimensionTriple, useMeasurementUnits } from '../utils/measurementUnits.js';
import {
  applyGraffilandMapLibreTheme,
  DEFAULT_BUILDING_3D_OPACITY,
  getFallbackMapLibreStyleForTheme,
  getMapLibreStyleForTheme,
  useMapTheme
} from '../utils/mapTheme.js';
import ShareIcon from './ShareIcon.jsx';
import { openShareHub } from '../utils/shareHistory.js';
import InfoTip from './InfoTip.jsx';
import NeighborEdgeArrowsOverlay from './NeighborEdgeArrowsOverlay.jsx';
import PreviewCalloutActions from './PreviewCalloutActions.jsx';
import ScrollingCalloutTitle from './ScrollingCalloutTitle.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const EMPTY_FC = { type: 'FeatureCollection', features: [] };
const EMPTY_ARRAY = [];

// Bounded LRU session caches for reverse-geocoded place summaries & hydrated sculpture voxels
const MAX_PREVIEW_SCULPTURE_CACHE_ENTRIES = 48;
const reverseGeoCache = new Map();
const previewSculptureCache = new Map();
const previewSculptureInFlight = new Set();

function setBoundedMapEntry(cache, key, value, maxEntries) {
  if (!key) return;
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, value);
}

function volumeToFeature(parcel, vol, { isSelected = false } = {}) {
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

function drawPreviewPrism(
  ctx,
  geom,
  {
    outerColor,
    innerColor,
    lineWidth = 2.1,
    glowBlur = 12,
    dashed = false,
    includeBottomEdges = true,
    viewportWidth = 0,
    viewportHeight = 0,
    fadeNearWhenUncontained = true,
    buildingOccluders = null
  }
) {
  if (!geom) return;

  // Never paint a translucent floor polygon on the foreground 2D canvas — the pink land base
  // renders on MapLibre's ground layers strictly BEHIND the 3D sculptures.
  // Depth-faded 3D boundary wireframe: lines closest to user fade out when zoomed close
  // and drop to 20% fade inside/behind 3D building walls.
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
    viewportWidth,
    viewportHeight,
    fadeNearWhenUncontained,
    buildingOccluders
  });
}

/**
 * Fallback proportional 3D isometric SVG blueprint rendered cleanly when WebGL is unavailable.
 */
function IsometricFallbackBlueprint({
  volume,
  parcel,
  displayName = '',
  sculptures = [],
  onSelectSculpture = null,
  onReviewPendingPreview = null,
  onApprovePendingPreview = null,
  onRejectPendingPreview = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  onCopySculptureLink = null,
  copiedSculptureId = '',
  unitSystem = 'metric',
  viewMode,
  bearingDeg
}) {
  const maxDim = Math.max(10, volume.widthMeters, volume.depthMeters, volume.heightMeters);
  const wScale = (volume.widthMeters / maxDim) * 74;
  const dScale = (volume.depthMeters / maxDim) * 74;
  const hScale = viewMode === 'topdown' ? 0 : Math.max(18, (volume.heightMeters / maxDim) * 70);
  const cx = 180;
  const cy = viewMode === 'topdown' ? 112 : 142;

  const iso = (x, y, z) => {
    if (viewMode === 'topdown') {
      return [cx + x, cy - y];
    }
    const cos30 = 0.866;
    const sin30 = 0.5;
    return [cx + (x - y) * cos30, cy + (x + y) * sin30 - z];
  };

  const hw = wScale * 0.5;
  const hd = dScale * 0.5;
  const b0 = iso(-hw, -hd, 0);
  const b1 = iso(hw, -hd, 0);
  const b2 = iso(hw, hd, 0);
  const b3 = iso(-hw, hd, 0);
  const t0 = iso(-hw, -hd, hScale);
  const t1 = iso(hw, -hd, hScale);
  const t2 = iso(hw, hd, hScale);
  const t3 = iso(-hw, hd, hScale);
  const topCenterX = (t0[0] + t1[0] + t2[0] + t3[0]) / 4;
  const topCenterY = (t0[1] + t1[1] + t2[1] + t3[1]) / 4;
  const labelY = Math.max(20, Math.min(t0[1], t1[1], t2[1], t3[1]) - 14);
  const landTheme = resolveLandColorTheme(parcel);
  const stroke = landTheme.outerColor;
  const fill = landTheme.fillRgba;
  const pts = (list) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  const fallbackLandBox = buildProjectedLandBox([
    { x: b0[0], y: b0[1] },
    { x: b1[0], y: b1[1] },
    { x: b2[0], y: b2[1] },
    { x: b3[0], y: b3[1] },
    { x: t0[0], y: t0[1] },
    { x: t1[0], y: t1[1] },
    { x: t2[0], y: t2[1] },
    { x: t3[0], y: t3[1] }
  ]);
  const fallbackLabelText =
    displayName ||
    `${formatDimensionTriple(volume.widthMeters, volume.depthMeters, volume.heightMeters, unitSystem, { compact: true })} · ${Math.round(bearingDeg)}°`;
  const fallbackLabelW = Math.min(240, Math.max(76, Math.ceil(fallbackLabelText.length * 7.2) + 20));
  const fallbackLabelRect = {
    x: Math.max(4, topCenterX - fallbackLabelW / 2),
    y: Math.max(2, labelY - 13),
    w: fallbackLabelW,
    h: 20
  };
  const fallbackHasPendingPreview = (sculptures || []).some(
    (sc) => sc && !sc.hidden && sc.isPendingPreview
  );
  const fallbackCallouts = computeSideArtworkCallouts({
    sculptures,
    volume,
    landBox: fallbackLandBox,
    dockOutsideBox: true,
    viewportWidth: 360,
    viewportHeight: 220,
    topInsetPx: 44,
    bottomInsetPx: 34,
    marginPx: 8,
    gapPx: 6,
    avoidRects: [fallbackLabelRect],
    hasPendingQuickActions: Boolean(onApprovePendingPreview || onRejectPendingPreview),
    hideShareButtons: fallbackHasPendingPreview,
    projectScreenPt: (_lng, _lat, _alt, _sc, idx, total) => {
      const frac = total <= 1 ? 0 : idx / (total - 1) - 0.5;
      return {
        x: cx + frac * hw * 0.7,
        y: cy - hScale * 0.45 + (idx % 2 === 0 ? -5 : 5)
      };
    }
  });
  const fallbackMaskId = `landIsoLeaderMask-${String(parcel?.parcelId || 'fallback').replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <div className="land-preview-fallback" data-testid="land-preview-svg-fallback">
      <svg viewBox="0 0 360 220" width="100%" height="100%" aria-hidden="true">
        <defs>
          <pattern id="landIsoGrid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(148,163,184,0.12)" strokeWidth="1" />
          </pattern>
          <mask id={fallbackMaskId}>
            <rect x="-100" y="-100" width="560" height="420" fill="#ffffff" />
            <rect
              x={fallbackLabelRect.x - 2}
              y={fallbackLabelRect.y - 2}
              width={fallbackLabelRect.w + 4}
              height={fallbackLabelRect.h + 4}
              rx="6"
              ry="6"
              fill="#000000"
            />
            {fallbackCallouts.map((c) => (
              <rect
                key={`mask-${c.sculptureId}`}
                x={c.x - 2}
                y={c.y - 2}
                width={c.width + 4}
                height={(c.height || 26) + 4}
                rx="8"
                ry="8"
                fill="#000000"
              />
            ))}
          </mask>
        </defs>
        <rect width="360" height="220" fill="url(#landIsoGrid)" />
        {/* Surrounding context block lines */}
        <circle cx={cx} cy={cy} r={viewMode === 'context' ? 42 : 76} fill="none" stroke="rgba(255,255,255,0.08)" strokeDasharray="4 4" />
        {/* Base polygon fill */}
        <polygon points={pts([b0, b1, b2, b3])} fill={fill} stroke="none" />
        {/* Far-side boundary edges away from viewer (faded >= 25%) */}
        <line x1={b0[0]} y1={b0[1]} x2={b1[0]} y2={b1[1]} stroke={stroke} strokeWidth="1.2" opacity="0.42" />
        <line x1={b0[0]} y1={b0[1]} x2={b3[0]} y2={b3[1]} stroke={stroke} strokeWidth="1.2" opacity="0.42" />
        {hScale > 0 && (
          <>
            <line x1={b0[0]} y1={b0[1]} x2={t0[0]} y2={t0[1]} stroke={stroke} strokeWidth="1.15" opacity="0.4" />
            <line x1={t0[0]} y1={t0[1]} x2={t1[0]} y2={t1[1]} stroke={stroke} strokeWidth="1.2" opacity="0.46" />
            <line x1={t0[0]} y1={t0[1]} x2={t3[0]} y2={t3[1]} stroke={stroke} strokeWidth="1.2" opacity="0.46" />
            {/* Bottom floor stays on the ground behind the interior — never veil the foreground */}
            {/* Front-side boundary edges closest to viewer (crisp 100%) */}
            <line x1={b1[0]} y1={b1[1]} x2={t1[0]} y2={t1[1]} stroke={stroke} strokeWidth="1.6" opacity="0.82" />
            <line x1={b3[0]} y1={b3[1]} x2={t3[0]} y2={t3[1]} stroke={stroke} strokeWidth="1.6" opacity="0.82" />
            {/* Closest front vertical corner bar faded so interior models remain unobstructed */}
            <line x1={b2[0]} y1={b2[1]} x2={t2[0]} y2={t2[1]} stroke={stroke} strokeWidth="1.35" opacity="0.2" data-front-vertical-bar="true" />
            <line x1={t1[0]} y1={t1[1]} x2={t2[0]} y2={t2[1]} stroke="#eafffc" strokeWidth="1.9" opacity="1" />
            <line x1={t2[0]} y1={t2[1]} x2={t3[0]} y2={t3[1]} stroke="#eafffc" strokeWidth="1.9" opacity="1" />
          </>
        )}
        <line x1={b1[0]} y1={b1[1]} x2={b2[0]} y2={b2[1]} stroke={stroke} strokeWidth="2.0" opacity="1" />
        <line x1={b2[0]} y1={b2[1]} x2={b3[0]} y2={b3[1]} stroke={stroke} strokeWidth="2.0" opacity="1" />
        {/* Artwork leader lines drawn underneath land label and masked clear of every label rect */}
        {fallbackCallouts.map((c) => (
          <g
            key={c.sculptureId}
            data-testid="plot-artwork-leader-line"
            data-sculpture-id={c.sculptureId}
            mask={`url(#${fallbackMaskId})`}
          >
            <polyline
              points={
                Array.isArray(c.leaderPoints) && c.leaderPoints.length >= 2
                  ? formatLeaderPolylinePoints(c.leaderPoints)
                  : `${c.fromX},${c.fromY} ${c.elbowX},${c.elbowY} ${c.targetX},${c.targetY}`
              }
              fill="none"
              stroke={c.isPendingPreview ? '#ffd166' : '#00f5d4'}
              strokeWidth="1.25"
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray={c.isPendingPreview ? '5 3' : undefined}
            />
            <circle cx={c.targetX} cy={c.targetY} r="2.4" fill="#eafffc" />
          </g>
        ))}
        {/* Land tag leader line strictly to top center of land boundary */}
        <line
          data-testid="plot-land-leader-line"
          data-target="top-center"
          x1={topCenterX}
          y1={labelY + 4}
          x2={topCenterX}
          y2={topCenterY}
          stroke={stroke}
          strokeWidth="1.3"
          mask={`url(#${fallbackMaskId})`}
        />
        <circle cx={topCenterX} cy={topCenterY} r="2.4" fill="#ffffff" />
        <rect
          x={fallbackLabelRect.x}
          y={fallbackLabelRect.y}
          width={fallbackLabelRect.w}
          height={fallbackLabelRect.h}
          rx="6"
          ry="6"
          fill="rgba(6, 10, 22, 0.92)"
          stroke={stroke}
          strokeWidth="1.15"
        />
        <text
          x={topCenterX}
          y={labelY}
          textAnchor="middle"
          fill="#eafffc"
          fontSize="11"
          fontFamily="monospace"
          fontWeight="600"
        >
          {fallbackLabelText}
        </text>
      </svg>

      {fallbackCallouts.length > 0 && (
        <div
          className="plot-iso-callout-layer"
          data-testid="plot-iso-callout-layer"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {fallbackCallouts.map((c) => {
            const sizeClass =
              c.sizeTier === 'preview-lg'
                ? 'is-callout-lg is-callout-preview-lg'
                : c.sizeTier === 'large'
                  ? 'is-callout-lg'
                  : 'is-callout-sm';
            const isCopied = copiedSculptureId === c.sculptureId;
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
            const isPendingSlow = Boolean(isPendingRejecting && pendingActionSlowId === pendingReqId);
            return (
            <div
              key={c.sculptureId}
              className={`plot-iso-artwork-callout is-${c.side} ${
                c.side === 'center' ? 'is-svg-fallback' : ''
              } ${sizeClass} ${
                c.isPendingPreview ? 'is-pending-preview' : ''
              } ${isPendingRejecting ? 'is-pending-rejecting' : ''} ${
                isPendingApproving ? 'is-pending-approving' : ''
              } ${isPendingSlow ? 'is-pending-slow' : ''}`.trim()}
              data-callout-side={c.side}
              data-callout-size={c.sizeTier || 'compact'}
              data-pending-preview={c.isPendingPreview ? 'true' : undefined}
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
                data-testid={c.isPendingPreview ? 'plot-preview-label' : 'preview-artwork-label'}
                data-sculpture-id={c.sculptureId}
                data-callout-side={c.side}
                title={
                  c.isPendingPreview
                    ? `Preview (Pending Approval) — "${c.title}"`
                    : `Open 3D view of "${c.title}"`
                }
                onClick={() =>
                  c.isPendingPreview && typeof onReviewPendingPreview === 'function'
                    ? onReviewPendingPreview(c.sculpture)
                    : onSelectSculpture?.(c.sculpture)
                }
              >
                <span className="plot-iso-callout-title-row">
                  {c.isPendingPreview && (
                    <span className="map-preview-pill" data-testid="map-preview-badge">
                      Preview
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
                  onOpenPreview={(scObj) => {
                    if (typeof onReviewPendingPreview === 'function') {
                      onReviewPendingPreview(scObj);
                    } else {
                      onSelectSculpture?.(scObj);
                    }
                  }}
                  onApprove={onApprovePendingPreview}
                  onReject={onRejectPendingPreview}
                  busyRequestId={pendingActionBusyId}
                  busyAction={pendingActionBusyType}
                  slowRequestId={pendingActionSlowId}
                />
              ) : (
                <>
                  <button
                    type="button"
                    className="plot-iso-callout-details-btn"
                    data-testid="plot-artwork-details-btn"
                    data-sculpture-id={c.sculptureId}
                    aria-label={`Details for ${c.title}`}
                    title={`View details for "${c.title}"`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectSculpture?.(c.sculpture);
                    }}
                  >
                    <XeroIcon emoji="👀" size={c.sizeTier === 'large' ? 13 : 11} />
                  </button>
                  {!fallbackHasPendingPreview && (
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
                          parcelId: c.sculpture?.parcelId || '',
                          title: c.title || '3D Artwork',
                          landName: c.sculpture?.parcelName || '',
                          shareUrl: c.shareUrl || c.sculptureUrl
                        });
                        if (!opened) onCopySculptureLink?.(c.sculpture);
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
                      if (
                        onSelectSculpture &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey &&
                        e.button === 0
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectSculpture(c.sculpture);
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

export default function LandIsometricPreview({
  parcel,
  sculptures = null,
  pendingSculptures = EMPTY_ARRAY,
  displayNameOverride = '',
  frozenOverride = null,
  allParcels = EMPTY_ARRAY,
  userLocation = null,
  onSelectParcel = null,
  onSelectSculpture = null,
  onReviewPendingPreview = null,
  onApprovePendingPreview = null,
  onRejectPendingPreview = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  onOpenPendingInbox = null,
  onFocusParcel = null,
  showAgentNames = false,
  ownerUsername = ''
}) {
  const hasPendingQuickActions = Boolean(
    typeof onApprovePendingPreview === 'function' || typeof onRejectPendingPreview === 'function'
  );
  const hasPendingQuickActionsRef = useRef(hasPendingQuickActions);
  useEffect(() => {
    hasPendingQuickActionsRef.current = hasPendingQuickActions;
  }, [hasPendingQuickActions]);
  const [liveShowAgentNames, setLiveShowAgentNames] = useState(() => Boolean(showAgentNames));
  useEffect(() => {
    setLiveShowAgentNames(Boolean(showAgentNames));
  }, [showAgentNames]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const sync = (ev) => {
      if (typeof ev?.detail?.showAgentNames === 'boolean') {
        setLiveShowAgentNames(ev.detail.showAgentNames);
      }
    };
    window.addEventListener('graffiland:profile-settings-updated', sync);
    return () => window.removeEventListener('graffiland:profile-settings-updated', sync);
  }, []);
  const stageRef = useRef(null);
  const mapHostRef = useRef(null);
  const wireCanvasRef = useRef(null);
  const mapRef = useRef(null);
  const maplibreRef = useRef(null);
  const styleReadyRef = useRef(false);
  const fallbackAppliedRef = useRef(false);
  const lastCenteredParcelRef = useRef({ parcelId: '', lat: null, lng: null });

  const [pendingPickerState, setPendingPickerState] = useState({ parcelId: '', open: false });
  const [copiedSculptureId, setCopiedSculptureId] = useState('');
  const handleCopyPreviewSculptureLink = useCallback(async (sc) => {
    if (!sc?.id) return;
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
    if (!shareUrl) return;
    await copyToClipboard(shareUrl);
    setCopiedSculptureId(sc.id);
    notifySettingsSaved(`Copied share link for "${sc.title || '3D Artwork'}"`);
    setTimeout(() => {
      setCopiedSculptureId((cur) => (cur === sc.id ? '' : cur));
    }, 1800);
  }, []);

  const [cameraUi, setCameraUi] = useState({
    parcelId: parcel?.parcelId || '',
    mode: 'isometric',
    bearingOffset: 0,
    userMoved: false
  });
  const isSameUiParcel = cameraUi.parcelId === (parcel?.parcelId || '');
  const viewMode = isSameUiParcel ? cameraUi.mode : 'isometric';
  const bearingOffset = isSameUiParcel ? cameraUi.bearingOffset : 0;
  const userMovedCamera = isSameUiParcel ? cameraUi.userMoved : false;

  const setViewMode = useCallback(
    (nextMode) => {
      setCameraUi((prev) => {
        const curPid = parcelRef.current?.parcelId || '';
        const base =
          prev.parcelId === curPid
            ? prev
            : { parcelId: curPid, mode: 'isometric', bearingOffset: 0, userMoved: false };
        const resolved = typeof nextMode === 'function' ? nextMode(base.mode) : nextMode;
        return { ...base, parcelId: curPid, mode: resolved };
      });
    },
    []
  );
  const setBearingOffset = useCallback(
    (nextOffset) => {
      setCameraUi((prev) => {
        const curPid = parcelRef.current?.parcelId || '';
        const base =
          prev.parcelId === curPid
            ? prev
            : { parcelId: curPid, mode: 'isometric', bearingOffset: 0, userMoved: false };
        const resolved =
          typeof nextOffset === 'function' ? nextOffset(base.bearingOffset) : nextOffset;
        return { ...base, parcelId: curPid, bearingOffset: resolved };
      });
    },
    []
  );
  const setUserMovedCamera = useCallback((moved) => {
    const nextMoved = Boolean(moved);
    userMovedCameraRef.current = nextMoved;
    setCameraUi((prev) => {
      const curPid = parcelRef.current?.parcelId || '';
      const base =
        prev.parcelId === curPid
          ? prev
          : { parcelId: curPid, mode: 'isometric', bearingOffset: 0, userMoved: false };
      return { ...base, parcelId: curPid, userMoved: nextMoved };
    });
  }, []);

  const [liveBearing, setLiveBearing] = useState(-45);
  const [liveZoom, setLiveZoom] = useState(17.5);
  const [mapReady, setMapReady] = useState(false);
  const [webglAvailable, setWebglAvailable] = useState(() => hasWebGLSupport());
  const { mapTheme } = useMapTheme();
  const mapThemeRef = useRef(mapTheme);
  const appliedMapThemeRef = useRef(mapTheme);
  useEffect(() => {
    mapThemeRef.current = mapTheme;
  }, [mapTheme]);
  const [placeContext, setPlaceContext] = useState(null);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [coordsCopied, setCoordsCopied] = useState(false);
  const [justFitted, setJustFitted] = useState(false);
  const justFittedTimerRef = useRef(null);
  const [fetchedParcelSculptures, setFetchedParcelSculptures] = useState({
    parcelId: '',
    items: []
  });
  const [hydrationVersion, setHydrationVersion] = useState(0);
  const [loadedThree3dCount, setLoadedThree3dCount] = useState(0);
  const [threeLoadingCount, setThreeLoadingCount] = useState(0);
  const [hydratingModelsCount, setHydratingModelsCount] = useState(0);
  const threeLayerRef = useRef(null);
  const calloutBtnMapRef = useRef(new Map());
  const userMovedCameraRef = useRef(false);
  const lastCameraKeyRef = useRef('');
  const [stageSize, setStageSize] = useState({ width: 600, height: 260 });
  const [neighborArrows, setNeighborArrows] = useState([]);
  const neighborArrowsSigRef = useRef('');

  useEffect(() => {
    userMovedCameraRef.current = userMovedCamera;
  }, [userMovedCamera]);

  const volume = useMemo(() => resolveParcelVolume(parcel), [parcel]);

  const parcelCoords = volume
    ? { lat: volume.centerLat, lng: volume.centerLng }
    : null;
  const { unitSystem } = useMeasurementUnits(userLocation, parcelCoords);
  const unitSystemRef = useRef(unitSystem);
  useEffect(() => {
    unitSystemRef.current = unitSystem;
  }, [unitSystem]);

  const otherParcelEntries = useMemo(() => {
    const out = [];
    for (const p of allParcels || []) {
      if (!p || p.parcelId === parcel?.parcelId) continue;
      const vol = resolveParcelVolume(p);
      if (vol) out.push({ parcel: p, volume: vol });
    }
    return out;
  }, [allParcels, parcel?.parcelId]);

  const geoSummary = useMemo(
    () =>
      buildParcelGeoSummary(parcel, {
        allParcels,
        userLocation,
        placeContext,
        unitSystem
      }),
    [allParcels, parcel, placeContext, userLocation, unitSystem]
  );

  // Refs for synchronous MapLibre event handlers
  const parcelRef = useRef(parcel);
  const volumeRef = useRef(volume);
  const displayNameRef = useRef('');
  const isFrozenRef = useRef(false);
  const otherEntriesRef = useRef(otherParcelEntries);
  const onSelectParcelRef = useRef(onSelectParcel);
  const onSelectSculptureRef = useRef(onSelectSculpture);
  const viewModeRef = useRef(viewMode);
  const bearingOffsetRef = useRef(bearingOffset);

  const effectiveDisplayName = resolveLandDisplayName({
    customName: displayNameOverride || parcel?.customName || '',
    displayName: parcel?.displayName || '',
    firstSculptureTitle: parcel?.sculptures?.[0]?.title || '',
    placeName: parcel?.sculptures?.[0]?.placeName || ''
  });
  const effectiveFrozen =
    frozenOverride !== null ? Boolean(frozenOverride) : Boolean(parcel?.frozen || parcel?.settings?.frozen);

  // If the passed parcel summary omits sculptures while reporting sculptureCount > 0 (or omits
  // the sculptures array altogether), fetch live land detail so objects ALWAYS render on the land.
  useEffect(() => {
    const pid = String(parcel?.parcelId || '').trim();
    if (!pid) return undefined;
    const hasExplicitProp = Array.isArray(sculptures);
    const parcelArr = Array.isArray(parcel?.sculptures) ? parcel.sculptures : null;
    const reportedCount = Number(parcel?.sculptureCount || 0);
    const needsDetailFetch =
      !hasExplicitProp && (!parcelArr || (reportedCount > 0 && parcelArr.length === 0));
    if (!needsDetailFetch || typeof api?.getLandDetail !== 'function') {
      return undefined;
    }
    let cancelled = false;
    api
      .getLandDetail(pid)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.sculptures)
          ? res.sculptures
          : Array.isArray(res?.parcel?.sculptures)
            ? res.parcel.sculptures
            : [];
        setFetchedParcelSculptures({ parcelId: pid, items: list });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [parcel?.parcelId, parcel?.sculptureCount, parcel?.sculptures, sculptures]);

  const hydratedPreviewSculptures = useMemo(() => {
    const raw = [];
    const seen = new Set();
    const baseList = Array.isArray(sculptures)
      ? sculptures
      : Array.isArray(parcel?.sculptures) && parcel.sculptures.length > 0
        ? parcel.sculptures
        : fetchedParcelSculptures.parcelId === String(parcel?.parcelId || '').trim()
          ? fetchedParcelSculptures.items
          : parcel?.sculptures || [];
    for (const sc of baseList) {
      if (sc?.id && !seen.has(sc.id)) {
        seen.add(sc.id);
        raw.push(sc);
      }
    }
    for (const sc of Array.isArray(pendingSculptures) ? pendingSculptures : []) {
      if (sc?.id && !seen.has(sc.id)) {
        seen.add(sc.id);
        raw.push(sc);
      }
    }
    return raw.map((sc) => {
      const hasCustom3dSource = Boolean(
        sc.customModel &&
          (sc.customModel.downloadUrl ||
            sc.customModel.proxyUrl ||
            sc.customModel.modelUrl ||
            sc.customModel.inlineBase64 ||
            sc.customModel.inlineText)
      );
      if (
        sc.isPendingPreview ||
        (sc.modelType === 'custom-3d' && hasCustom3dSource) ||
        (Array.isArray(sc.voxels) && sc.voxels.length > 0)
      ) {
        return sc;
      }
      const cached = previewSculptureCache.get(sc.id);
      return cached ? { ...sc, ...cached } : sc;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    parcel?.parcelId,
    parcel?.sculptures,
    sculptures,
    pendingSculptures,
    fetchedParcelSculptures,
    hydrationVersion
  ]);

  const hydratedPreviewSculpturesRef = useRef(hydratedPreviewSculptures);
  useEffect(() => {
    hydratedPreviewSculpturesRef.current = hydratedPreviewSculptures;
  }, [hydratedPreviewSculptures]);

  // Hydrate full voxel / custom-3D payloads for any sculptures lacking full geometry or model URLs
  useEffect(() => {
    const targets = hydratedPreviewSculptures
      .filter((sc) => {
        if (!sc || !sc.id || sc.hidden || sc.isPendingPreview) return false;
        if (previewSculptureCache.has(sc.id) || previewSculptureInFlight.has(sc.id)) return false;
        if (sc.modelType === 'custom-3d') {
          const cm = sc.customModel || {};
          return !(cm.downloadUrl || cm.proxyUrl || cm.modelUrl || cm.inlineBase64 || cm.inlineText);
        }
        return !Array.isArray(sc.voxels) || sc.voxels.length === 0;
      })
      .slice(0, 8);
    if (targets.length === 0) return undefined;
    let cancelled = false;
    setHydratingModelsCount((c) => c + targets.length);
    for (const sc of targets) {
      previewSculptureInFlight.add(sc.id);
      api
        .getSculpture(sc.id)
        .then((res) => {
          if (res?.sculpture) {
            setBoundedMapEntry(
              previewSculptureCache,
              sc.id,
              res.sculpture,
              MAX_PREVIEW_SCULPTURE_CACHE_ENTRIES
            );
            if (!cancelled) setHydrationVersion((v) => v + 1);
          }
        })
        .catch(() => {})
        .finally(() => {
          previewSculptureInFlight.delete(sc.id);
          if (!cancelled) {
            setHydratingModelsCount((c) => Math.max(0, c - 1));
          }
        });
    }
    return () => {
      cancelled = true;
      setHydratingModelsCount(0);
    };
  }, [hydratedPreviewSculptures, hydrationVersion]);

  useEffect(() => {
    parcelRef.current = parcel;
    volumeRef.current = volume;
    displayNameRef.current = effectiveDisplayName;
    isFrozenRef.current = effectiveFrozen;
  }, [effectiveDisplayName, effectiveFrozen, parcel, volume]);
  useEffect(() => {
    otherEntriesRef.current = otherParcelEntries;
  }, [otherParcelEntries]);
  useEffect(() => {
    onSelectParcelRef.current = onSelectParcel;
    onSelectSculptureRef.current = onSelectSculpture;
  }, [onSelectParcel, onSelectSculpture]);
  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);
  useEffect(() => {
    bearingOffsetRef.current = bearingOffset;
  }, [bearingOffset]);

  // Clear copied feedback when switching lands
  useEffect(() => {
    setCoordsCopied(false);
  }, [parcel?.parcelId]);

  // Fetch human-readable geographic location (street / neighborhood / city / region) with cache
  useEffect(() => {
    if (!volume) {
      setPlaceContext(null);
      setPlaceLoading(false);
      return undefined;
    }
    const key = `${volume.centerLat.toFixed(4)},${volume.centerLng.toFixed(4)}`;
    if (reverseGeoCache.has(key)) {
      setPlaceContext(reverseGeoCache.get(key));
      setPlaceLoading(false);
      return undefined;
    }
    let cancelled = false;
    setPlaceLoading(true);
    setPlaceContext(null);
    api
      .reverseGeocode(volume.centerLat, volume.centerLng)
      .then((res) => {
        if (cancelled) return;
        const normalized = res && res.shortLabel ? res : null;
        if (normalized) reverseGeoCache.set(key, normalized);
        setPlaceContext(normalized);
      })
      .catch(() => {
        if (!cancelled) setPlaceContext(null);
      })
      .finally(() => {
        if (!cancelled) setPlaceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [volume]);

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

    // Pass 1: Draw ONLY the focused land wireframe (never show other lands' lines when focused)
    let primaryLabel = null;
    const curVol = volumeRef.current;
    if (curVol) {
      const geom = computePrismScreenGeometry(map, maplibregl, curVol);
      if (geom) {
        const isFrozenNow = isFrozenRef.current;
        const theme = resolveLandColorTheme({ ...parcelRef.current, frozen: isFrozenNow });
        const shortName = displayNameRef.current || 'Land';
        const trimmed = shortName.length > 30 ? `${shortName.slice(0, 29).trimEnd()}…` : shortName;
        const outerColor = theme.outerColor;
        const innerColor = theme.innerColor;
        const mapPitch = Number(map.getPitch?.() || 0);
        const isElevated = Number(curVol.baseAltitudeM || 0) > 0.25;
        if (mapPitch >= 2 || isElevated) {
          const buildingOccluders =
            mapPitch >= 2
              ? collectProjectedBuildingOccluders(map, maplibregl, {
                  showBuildings: true,
                  viewportWidth: w,
                  viewportHeight: h
                })
              : [];
          drawPreviewPrism(ctx, geom, {
            outerColor,
            innerColor,
            lineWidth: 2.3,
            glowBlur: 14,
            dashed: theme.dashed,
            includeBottomEdges: isElevated,
            viewportWidth: w,
            viewportHeight: h,
            fadeNearWhenUncontained: true,
            buildingOccluders
          });
        }
        primaryLabel = {
          geom,
          outerColor,
          innerColor,
          label: `${isFrozenNow ? '❄️ ' : ''}${trimmed}`,
          liftPx: 22,
          minY: 48,
          isPrimary: true
        };
      }
    }

    // Measure actual HUD control boxes inside the map stage so floating labels & neighbor arrows NEVER overlap
    const measuredHudRects = [];
    const stageEl = stageRef.current;
    if (stageEl && typeof stageEl.getBoundingClientRect === 'function') {
      const stageRect = stageEl.getBoundingClientRect();
      const hudNodes = stageEl.querySelectorAll(
        '.land-preview-mode-group, .land-preview-compass-group, .land-preview-map-info, .land-preview-scale, .land-preview-refit, .land-preview-artwork-dock'
      );
      hudNodes.forEach((node) => {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          measuredHudRects.push({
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
      measuredRects: measuredHudRects
    });
    const placedRects = [];

    // Pass 2: Focused land floating label — strictly clear of top HUD, its own land prism, and visible 3D objects
    const previewSculptures = (hydratedPreviewSculpturesRef.current || []).filter(
      (sc) => sc && !sc.hidden && sc.id
    );
    const projectPreviewObjectBounds = (sc) => {
      if (!sc || !curVol) return null;
      const liveTransform = threeLayerRef.current?.getTransform?.(sc.id) || null;
      let worldLat = Number(liveTransform?.worldLat);
      let worldLng = Number(liveTransform?.worldLng);
      const baseDims = extractSculptureBaseDimensions(sc);
      const userScale = extractSculptureScale(sc);
      const renderedH = Math.max(
        0.5,
        Number(liveTransform?.renderedSize?.y || 0) || baseDims.height * userScale
      );
      const renderedW = Math.max(
        0.5,
        Number(liveTransform?.renderedSize?.x || 0) || baseDims.width * userScale
      );
      let baseAltM = Number(liveTransform?.altitudeMeters ?? curVol.baseAltitudeM ?? 0);
      if (!Number.isFinite(worldLat) || !Number.isFinite(worldLng)) {
        const wPos = parcelLocalOffsetToWorldLatLng(
          Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : curVol.centerLat,
          Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : curVol.centerLng,
          Number(sc.anchorOffset?.dx || 0),
          Number(sc.anchorOffset?.dz || 0),
          Number(curVol.rotationDeg || 0)
        );
        worldLat = wPos.lat;
        worldLng = wPos.lng;
        const dyM = Math.max(0, Number(sc.anchorOffset?.dy || 0));
        const volH = Number(curVol.heightMeters || 0);
        const isObjectFitted =
          volH > renderedH &&
          volH <= renderedH * 1.45 &&
          Math.abs(userScale - 1) <= 1e-4 &&
          dyM === 0;
        baseAltM = isObjectFitted
          ? Number(curVol.baseAltitudeM || 0) + (volH - renderedH) / 2
          : Number(curVol.baseAltitudeM || 0) + dyM;
      }
      if (!Number.isFinite(worldLat) || !Number.isFinite(worldLng)) return null;
      const basePt = projectLngLatAltToScreen(map, maplibregl, worldLng, worldLat, baseAltM);
      const topPt = projectLngLatAltToScreen(map, maplibregl, worldLng, worldLat, baseAltM + renderedH);
      if (!basePt || !topPt) return null;
      const minYObj = Math.min(basePt.y, topPt.y);
      const maxYObj = Math.max(basePt.y, topPt.y);
      const hObj = Math.max(24, maxYObj - minYObj);
      const wObj = Math.max(24, Math.min(w * 0.48, hObj * Math.max(0.65, renderedW / Math.max(0.5, renderedH))));
      const cxObj = (basePt.x + topPt.x) * 0.5;
      return { x: cxObj - wObj * 0.5, y: minYObj, w: wObj, h: hObj };
    };
    const previewObjectRects = previewSculptures
      .map((sc) => projectPreviewObjectBounds(sc))
      .filter(Boolean);
    const primaryLandBox = primaryLabel?.geom
      ? buildProjectedLandBox([...primaryLabel.geom.bottom, ...primaryLabel.geom.top])
      : null;

    // Plan the floating land label first (reserving its rect in `placedRects`) but defer painting
    // its pill until AFTER all leader lines are drawn so no line can ever paint over the label.
    const plannedPrimaryLabel = primaryLabel
      ? planFloatingLandLabel(ctx, primaryLabel.geom, {
          ...primaryLabel,
          stageWidth: w,
          stageHeight: h,
          reservedRects,
          placedRects,
          objectRects: previewObjectRects
        })
      : null;

    // Pass 2b: Left/Right side sculpture callouts docked outside the land wireframe with obstacle-free leaders
    const desktopPointers = w >= 460;
    const measureCalloutText = (txt, fontStr) => {
      ctx.save();
      ctx.font = fontStr;
      const measured = ctx.measureText(txt).width;
      ctx.restore();
      return measured;
    };
    const previewHasPending = (previewSculptures || []).some(
      (sc) => sc && !sc.hidden && sc.isPendingPreview
    );
    const allSideCallouts = computeSideArtworkCallouts({
      sculptures: previewSculptures,
      volume: curVol,
      landBox: primaryLandBox,
      dockOutsideBox: Boolean(primaryLandBox),
      avoidObjects: true,
      viewportWidth: w,
      viewportHeight: h,
      topInsetPx: 46,
      bottomInsetPx: 40,
      marginPx: w < 520 ? 8 : 12,
      gapPx: 6,
      avoidRects: [...reservedRects, ...placedRects],
      hasPendingQuickActions: hasPendingQuickActionsRef.current,
      hideShareButtons: previewHasPending,
      measureText: measureCalloutText,
      projectObjectBounds: (sc) => projectPreviewObjectBounds(sc),
      getSculptureTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
      projectScreenPt: (lng, lat, alt) =>
        projectLngLatAltToScreen(map, maplibregl, lng, lat, alt)
    });
    const sideCallouts = desktopPointers
      ? allSideCallouts.filter((c) => !c.isOffScreen)
      : allSideCallouts;
    const offScreenSculptures = desktopPointers
      ? allSideCallouts.filter((c) => c.isOffScreen)
      : [];
    const positionedCalloutIds = new Set();
    const calloutPillRects = [];
    for (const c of sideCallouts) {
      positionedCalloutIds.add(c.sculptureId);
      const pillRect = { x: c.x, y: c.y, w: c.width, h: c.height || 28 };
      calloutPillRects.push(pillRect);
      placedRects.push(pillRect);
      const el = calloutBtnMapRef.current.get(c.sculptureId);
      if (el) {
        el.style.left = `${c.x}px`;
        el.style.top = `${c.y}px`;
        el.style.width = `${c.width}px`;
        el.style.display = 'flex';
        el.dataset.calloutSide = c.side;
        el.dataset.calloutSize = c.sizeTier || 'compact';
        el.classList.toggle('is-left', c.side === 'left');
        el.classList.toggle('is-right', c.side === 'right');
        el.classList.toggle('is-center', c.side === 'center');
        el.classList.toggle(
          'is-callout-lg',
          c.sizeTier === 'large' || c.sizeTier === 'preview-lg'
        );
        el.classList.toggle('is-callout-preview-lg', c.sizeTier === 'preview-lg');
        el.classList.toggle(
          'is-callout-sm',
          c.sizeTier !== 'large' && c.sizeTier !== 'preview-lg'
        );
      }
    }
    for (const [id, el] of calloutBtnMapRef.current.entries()) {
      if (!positionedCalloutIds.has(id) && el) {
        el.style.display = 'none';
      }
    }

    // Pass 3: On-screen pointer tags (desktop) & viewport-edge directional arrows for off-screen lands/sculptures
    const prismAvoidRects = [];
    if (primaryLabel?.geom) {
      const pts = [...primaryLabel.geom.bottom, ...primaryLabel.geom.top];
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
        prismAvoidRects.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
      }
    }
    const nextArrows = curVol
      ? computeNeighborEdgeArrows({
          focusedEntry: { parcel: parcelRef.current, volume: curVol },
          otherEntries: otherEntriesRef.current || [],
          otherSculptures: offScreenSculptures,
          projectLngLat: desktopPointers
            ? (lng, lat) => projectLngLatAltToScreen(map, maplibregl, lng, lat, 0)
            : (lng, lat) => map.project([lng, lat]),
          viewportWidth: w,
          viewportHeight: h,
          bearingDeg: typeof map.getBearing === 'function' ? map.getBearing() : 0,
          reservedRects: [...reservedRects, ...placedRects],
          avoidRects: prismAvoidRects,
          maxArrows: desktopPointers ? (w >= 520 ? 6 : 4) : null,
          onScreenPointers: desktopPointers,
          defaultLandColor: '#ff1f8f',
          unitSystem: unitSystemRef.current
        })
      : [];

    const neighborArrowRects = [];
    for (const a of nextArrows) {
      const aw = Number(a?.width || 0);
      const ah = Number(a?.height || 0);
      const ay = Number(a?.y);
      if (aw <= 0 || ah <= 0 || !Number.isFinite(ay)) continue;
      const inset = Number.isFinite(Number(a?.edgeInsetX)) ? Number(a.edgeInsetX) : 6;
      if (a?.placement === 'on-screen') {
        if (Number.isFinite(Number(a?.x))) {
          neighborArrowRects.push({ x: a.x - aw / 2, y: ay - ah / 2, w: aw, h: ah });
        }
      } else if (a?.side === 'left') {
        neighborArrowRects.push({ x: inset, y: ay - ah / 2, w: aw, h: ah });
      } else if (a?.side === 'right') {
        neighborArrowRects.push({ x: w - inset - aw, y: ay - ah / 2, w: aw, h: ah });
      } else if (Number.isFinite(Number(a?.x))) {
        neighborArrowRects.push({ x: a.x - aw / 2, y: ay - ah / 2, w: aw, h: ah });
      }
    }

    // Pass 4: Paint ALL leader lines strictly underneath labels, routed & clipped outside every label rect
    if (plannedPrimaryLabel) {
      drawFloatingLandLabelArrow(ctx, plannedPrimaryLabel, {
        excludeRects: [...reservedRects, ...calloutPillRects, ...neighborArrowRects]
      });
    }
    for (let i = 0; i < sideCallouts.length; i += 1) {
      const c = sideCallouts[i];
      const excludeRects = [...reservedRects, ...neighborArrowRects];
      if (plannedPrimaryLabel?.rect) excludeRects.push(plannedPrimaryLabel.rect);
      for (let j = 0; j < calloutPillRects.length; j += 1) {
        if (j !== i) excludeRects.push(calloutPillRects[j]);
      }
      const routedPts = routeLeaderPolyline(
        c.leaderPoints || [
          { x: c.fromX, y: c.fromY },
          { x: c.elbowX, y: c.elbowY },
          { x: c.targetX, y: c.targetY }
        ],
        excludeRects,
        { pad: 3, clearance: 6, viewportWidth: w, viewportHeight: h }
      );
      const routedBoxEntry = primaryLandBox
        ? findPolylineBoxEntry(primaryLandBox, routedPts)
        : c.boxEntry;
      drawArtworkCalloutLeader(ctx, {
        ...c,
        leaderPoints: routedPts,
        boxEntry: routedBoxEntry,
        excludeRects,
        viewportWidth: w,
        viewportHeight: h
      });
    }
    if (plannedPrimaryLabel) {
      drawFloatingLandLabelPill(ctx, plannedPrimaryLabel);
    }
    const nextSig = buildNeighborArrowsSignature(nextArrows);
    if (nextSig !== neighborArrowsSigRef.current) {
      neighborArrowsSigRef.current = nextSig;
      setNeighborArrows(nextArrows);
      setStageSize((prev) =>
        prev.width === Math.round(w) && prev.height === Math.round(h)
          ? prev
          : { width: Math.round(w), height: Math.round(h) }
      );
    }
  }, []);

  const syncMapData = useCallback(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const curParcel = parcelRef.current;
    const curVol = volumeRef.current;

    const selectedFeat = curVol
      ? volumeToFeature(
          { ...curParcel, frozen: isFrozenRef.current },
          curVol,
          { isSelected: true }
        )
      : null;
    const previewParcelsWithVolumes = curVol ? [{ ...curParcel, volume: curVol }] : [];
    const previewSculptures = hydratedPreviewSculpturesRef.current || curParcel?.sculptures || [];
    const sc3d = buildSculptures3DGeoJson(
      previewSculptures,
      '',
      previewParcelsWithVolumes
    );

    const selSrc = map.getSource('preview-selected-land');
    if (selSrc && typeof selSrc.setData === 'function') {
      selSrc.setData({ type: 'FeatureCollection', features: selectedFeat ? [selectedFeat] : [] });
    }
    // In 2D top-down mode, show neighboring lands with a much lighter outline so users can
    // spot nearby footprints; in 3D isometric mode keep other lands' wireframes hidden.
    const othSrc = map.getSource('preview-other-lands');
    if (othSrc && typeof othSrc.setData === 'function') {
      if (viewModeRef.current === '2d' || viewModeRef.current === 'topdown') {
        const isLight2dMap = mapThemeRef.current === 'light';
        const otherFeatures = (otherEntriesRef.current || [])
          .map(({ parcel: otherP, volume: otherVol }) => {
            const feat = volumeToFeature(otherP, otherVol, { isSelected: false });
            if (!feat) return null;
            const neighborStyle = resolveNeighborLand2dStyle(otherP, {
              isLightMap: isLight2dMap
            });
            return {
              ...feat,
              properties: {
                ...feat.properties,
                color: neighborStyle.color
              }
            };
          })
          .filter(Boolean);
        othSrc.setData({ type: 'FeatureCollection', features: otherFeatures });
      } else {
        othSrc.setData(EMPTY_FC);
      }
    }
    const scSrc = map.getSource('preview-sculptures-3d');
    if (scSrc && typeof scSrc.setData === 'function') {
      scSrc.setData(sc3d.geojson);
    }
    if (threeLayerRef.current && typeof threeLayerRef.current.setData === 'function') {
      threeLayerRef.current.setData({
        sculptures: previewSculptures,
        parcels: previewParcelsWithVolumes,
        selectedSculptureId: ''
      });
    }

    drawWireframes();
  }, [drawWireframes]);

  const applyCameraFit = useCallback(
    (vol, { mode = 'isometric', offsetDeg = 0, animate = true, tight = false } = {}) => {
      const map = mapRef.current;
      if (!vol) return;

      const canvas = map?.getCanvas?.();
      const vw = canvas?.clientWidth || stageRef.current?.clientWidth || stageSize.width || 600;
      const vh = canvas?.clientHeight || stageRef.current?.clientHeight || stageSize.height || 260;
      // Reserve clear top headroom for the top HUD bar + floating land label pill so the label
      // sits cleanly ABOVE its land prism with zero overlap, and scale compact plots crisply.
      const topInsetPx = mode === 'topdown' ? 68 : 76;
      const bottomInsetPx = 40;
      const maxZoom = mode === 'context' ? null : tight ? 20.8 : 20.5;
      const fit = computeIsometricCameraFit(vol, {
        viewportWidth: vw,
        viewportHeight: vh,
        viewMode: mode,
        bearingOffsetDeg: offsetDeg,
        topInsetPx,
        bottomInsetPx,
        maxZoom
      });
      if (!fit) return;

      setLiveBearing(fit.bearing);
      setLiveZoom(fit.zoom);

      if (!map) return;

      // Cancel any ongoing drag/pinch momentum before snapping back so Fit never gets swallowed
      try {
        map.stop?.();
      } catch {
        // ignore
      }

      const cameraOpts = {
        center: fit.center,
        zoom: fit.zoom,
        pitch: fit.pitch,
        bearing: fit.bearing,
        padding: fit.padding
      };

      if (!animate) {
        map.jumpTo(cameraOpts);
        return;
      }

      const prev = lastCenteredParcelRef.current;
      const switchedParcel = prev.parcelId && prev.parcelId !== vol.parcelId;
      const distM =
        switchedParcel && Number.isFinite(prev.lat) && Number.isFinite(prev.lng)
          ? haversineMeters(prev.lat, prev.lng, vol.centerLat, vol.centerLng)
          : 0;

      if (switchedParcel && distM > 4000) {
        // Long cross-city/world jump: jump straight to the new land cleanly instead of slow blur
        map.jumpTo(cameraOpts);
      } else {
        map.easeTo({
          ...cameraOpts,
          duration: switchedParcel ? 720 : 460,
          essential: true
        });
      }
    },
    [stageSize.height, stageSize.width]
  );

  // Track container resizes so the isometric camera fits cleanly across desktop & mobile
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      setStageSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      if (mapRef.current) {
        mapRef.current.resize();
        drawWireframes();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawWireframes]);

  // Mount persistent MapLibre GL 3D isometric preview once while Land Management is open
  useEffect(() => {
    if (!webglAvailable || !mapHostRef.current || !volumeRef.current) return undefined;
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
        if (!map.getSource('preview-other-lands')) {
          map.addSource('preview-other-lands', { type: 'geojson', data: EMPTY_FC });
        }
        if (!map.getLayer('preview-other-lands-floor-fill')) {
          map.addLayer({
            id: 'preview-other-lands-floor-fill',
            type: 'fill',
            source: 'preview-other-lands',
            paint: {
              'fill-color': ['get', 'color'],
              'fill-opacity': 0.05
            }
          });
        }
        if (!map.getLayer('preview-other-lands-floor-outline')) {
          map.addLayer({
            id: 'preview-other-lands-floor-outline',
            type: 'line',
            source: 'preview-other-lands',
            paint: {
              'line-color': ['get', 'color'],
              'line-width': 1.5,
              'line-opacity': 0.45
            }
          });
        }

        if (!map.getSource('preview-selected-land')) {
          map.addSource('preview-selected-land', { type: 'geojson', data: EMPTY_FC });
        }
        // Render the land bottom floor + glowing ground perimeter strictly BEFORE 3D sculptures
        // so the pink land base ALWAYS sits underneath/behind the models, never in the foreground.
        if (!map.getLayer('preview-selected-land-floor-fill')) {
          map.addLayer({
            id: 'preview-selected-land-floor-fill',
            type: 'fill',
            source: 'preview-selected-land',
            paint: {
              'fill-color': ['get', 'color'],
              'fill-opacity': 0.22
            }
          });
        }
        if (!map.getLayer('preview-selected-land-floor-glow')) {
          map.addLayer({
            id: 'preview-selected-land-floor-glow',
            type: 'line',
            source: 'preview-selected-land',
            paint: {
              'line-color': ['get', 'color'],
              'line-width': 8,
              'line-blur': 5,
              'line-opacity': 0.36
            }
          });
        }
        if (!map.getLayer('preview-selected-land-floor-outline')) {
          map.addLayer({
            id: 'preview-selected-land-floor-outline',
            type: 'line',
            source: 'preview-selected-land',
            paint: {
              'line-color': ['get', 'color'],
              'line-width': 2.6,
              'line-opacity': 0.94
            }
          });
        }
        if (!map.getLayer('preview-selected-land-floor-core')) {
          map.addLayer({
            id: 'preview-selected-land-floor-core',
            type: 'line',
            source: 'preview-selected-land',
            paint: {
              'line-color': ['get', 'innerColor'],
              'line-width': 1,
              'line-opacity': 0.72
            }
          });
        }

        // Mount real un-pixelated Three.js 3D models STRICTLY AFTER the ground land floor layers
        let threeMounted = Boolean(map.getLayer('preview-sculptures-three-3d'));
        if (!threeMounted && maplibreRef.current) {
          try {
            const threeLayer = createSculptureThreeLayer({
              id: 'preview-sculptures-three-3d',
              maplibregl: maplibreRef.current,
              resolveUrlFn: resolveApiUrl,
              maxConcurrentLoads: 6,
              maxAnisotropyCap: 32,
              clearDepthBeforeRender: true,
              onStatsChange: (stats) => {
                setLoadedThree3dCount(stats?.loadedCount || 0);
                setThreeLoadingCount(stats?.loadingCount || 0);
                drawWireframes();
              }
            });
            threeLayerRef.current = threeLayer;
            map.addLayer(threeLayer);
            threeMounted = Boolean(map.getLayer('preview-sculptures-three-3d'));
          } catch {
            threeLayerRef.current = null;
            threeMounted = false;
          }
        }

        if (!map.getSource('preview-sculptures-3d')) {
          map.addSource('preview-sculptures-3d', { type: 'geojson', data: EMPTY_FC });
        }
        if (!map.getLayer('preview-sculptures-3d-extrusion')) {
          map.addLayer({
            id: 'preview-sculptures-3d-extrusion',
            type: 'fill-extrusion',
            source: 'preview-sculptures-3d',
            paint: {
              'fill-extrusion-color': ['get', 'color'],
              'fill-extrusion-height': ['get', 'heightMeters'],
              'fill-extrusion-base': ['get', 'baseMeters'],
              'fill-extrusion-opacity': threeMounted ? 0.001 : 0.94,
              'fill-extrusion-vertical-gradient': true
            }
          });
        }
      } catch {
        // never crash preview on style reload
      }

      syncMapData();
    };

    loadMapLibre()
      .then((maplibregl) => {
        if (cancelled || !mapHostRef.current) return;
        maplibreRef.current = maplibregl;
        const initVol = volumeRef.current;
        if (!initVol) return;

        const vw = stageRef.current?.clientWidth || 600;
        const vh = stageRef.current?.clientHeight || 260;
        const initMode = viewModeRef.current;
        const initFit = computeIsometricCameraFit(initVol, {
          viewportWidth: vw,
          viewportHeight: vh,
          viewMode: initMode,
          bearingOffsetDeg: bearingOffsetRef.current,
          topInsetPx: initMode === 'topdown' ? 68 : 76,
          bottomInsetPx: 40,
          maxZoom: initMode === 'context' ? null : 20.5
        });

        appliedMapThemeRef.current = mapThemeRef.current;
        const previewDpr =
          typeof window !== 'undefined' && Number.isFinite(Number(window.devicePixelRatio))
            ? Math.max(1, Math.min(4, Number(window.devicePixelRatio)))
            : 1;
        const map = new maplibregl.Map({
          container: mapHostRef.current,
          style: getMapLibreStyleForTheme(mapThemeRef.current),
          center: initFit ? initFit.center : [initVol.centerLng, initVol.centerLat],
          zoom: initFit ? initFit.zoom : 17.5,
          minZoom: 1,
          maxZoom: 22,
          pitch: initFit ? initFit.pitch : 55,
          bearing: initFit ? initFit.bearing : -45,
          maxPitch: 70,
          pixelRatio: previewDpr,
          antialias: true,
          attributionControl: false,
          cooperativeGestures: false
        });
        map.scrollZoom?.enable?.();
        map.scrollZoom?.setWheelZoomRate?.(1 / 180);
        map.scrollZoom?.setZoomRate?.(1 / 65);

        mapRef.current = map;
        const unregisterPinchZoom = registerDesktopZoomableMap({
          id: 'land-isometric-preview',
          getContainer: () => stageRef.current || mapHostRef.current,
          getNativeTarget: () => mapHostRef.current,
          zoomByDelta: (delta, cx, cy) =>
            zoomMapLibreByDelta(map, delta, cx, cy, () => {
              setUserMovedCamera(true);
            })
        });
        const wheelStageEl = stageRef.current || mapHostRef.current;
        const onPreviewObjectWheel = createMapObjectWheelHandler({
          getMap: () => mapRef.current,
          getMapLibre: () => maplibreRef.current || maplibregl,
          getStageEl: () => wheelStageEl,
          getMapHostEl: () => mapHostRef.current,
          ignoreSelector:
            '.land-preview-mode-group, .land-preview-compass-group, .land-preview-map-info, .land-preview-scale, .land-preview-refit, .land-preview-artwork-dock',
          resolveTarget: ({ targetEl, px, py }) => {
            const ml = maplibreRef.current || maplibregl;
            const curVol = volumeRef.current || null;
            const scList = hydratedPreviewSculpturesRef.current || [];

            // 1) Floating artwork / pending preview label pill
            const artEl =
              targetEl && typeof targetEl.closest === 'function'
                ? targetEl.closest('[data-sculpture-id]')
                : null;
            if (artEl) {
              const scId = String(artEl.dataset?.sculptureId || '').trim();
              const sc = scList.find((item) => String(item?.id || '') === scId) || null;
              if (sc) {
                const span = resolveSculptureWorldSpan(sc, {
                  liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
                  parentVol: curVol,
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

            // 2) Direct canvas hit on a 3D sculpture / pending preview inside this land
            const scHit = hitTestSculptureWorldAnchorAtScreenPt(map, ml, scList, px, py, {
              getTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
              getParentContext: () => ({ vol: curVol, overviewScale: 1 })
            });
            if (scHit) return scHit;

            if (styleReadyRef.current && map.getLayer?.('preview-sculptures-3d-extrusion')) {
              try {
                const hits = map.queryRenderedFeatures([px, py], {
                  layers: ['preview-sculptures-3d-extrusion']
                });
                const scId = String(hits?.[0]?.properties?.sculptureId || '').trim();
                const sc = scId ? scList.find((item) => String(item?.id || '') === scId) : null;
                if (sc) {
                  const span = resolveSculptureWorldSpan(sc, {
                    liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
                    parentVol: curVol,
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
                // ignore style query race
              }
            }

            // 3) Primary 3D land prism or neighboring owned land prisms under cursor
            if (curVol) {
              const primaryGeom = computePrismScreenGeometry(map, ml, curVol);
              if (hitTestMintedParcelPrism(px, py, primaryGeom, 10)?.hit) {
                return resolveVolumeWorldAnchor(map, ml, curVol, {
                  cursorY: py,
                  kind: 'parcel',
                  id: curVol.parcelId || parcelRef.current?.parcelId || ''
                });
              }
            }
            for (const entry of otherEntriesRef.current || []) {
              const oVol = entry?.volume || null;
              if (!oVol) continue;
              const oGeom = computePrismScreenGeometry(map, ml, oVol);
              if (hitTestMintedParcelPrism(px, py, oGeom, 10)?.hit) {
                return resolveVolumeWorldAnchor(map, ml, oVol, {
                  cursorY: py,
                  kind: 'parcel',
                  id: entry?.parcel?.parcelId || oVol.parcelId || ''
                });
              }
            }
            return null;
          },
          onUserZoom: () => {
            setUserMovedCamera(true);
          },
          onAfterZoom: () => {
            drawWireframes();
          }
        });
        wheelStageEl?.addEventListener?.('wheel', onPreviewObjectWheel, {
          passive: false,
          capture: true
        });
        lastCenteredParcelRef.current = {
          parcelId: initVol.parcelId,
          lat: initVol.centerLat,
          lng: initVol.centerLng
        };

        if (initFit) {
          map.jumpTo({
            center: initFit.center,
            zoom: initFit.zoom,
            pitch: initFit.pitch,
            bearing: initFit.bearing,
            padding: initFit.padding
          });
          setLiveBearing(initFit.bearing);
          setLiveZoom(initFit.zoom);
        }

        let tileErrCount = 0;
        let contextLostTimer = null;

        const applyOsmFallback = () => {
          if (fallbackAppliedRef.current) return;
          fallbackAppliedRef.current = true;
          styleReadyRef.current = false;
          try {
            map.setStyle(getFallbackMapLibreStyleForTheme(mapThemeRef.current));
          } catch {
            setWebglAvailable(false);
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
          clearTimeout(contextLostTimer);
          contextLostTimer = setTimeout(() => {
            if (!cancelled) setWebglAvailable(false);
          }, 2600);
        };
        const onContextRestored = () => {
          clearTimeout(contextLostTimer);
          contextLostTimer = null;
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
          wheelStageEl?.removeEventListener?.('wheel', onPreviewObjectWheel, { capture: true });
          unregisterPinchZoom();
          clearTimeout(styleTimeout);
          clearTimeout(contextLostTimer);
          glCanvas?.removeEventListener?.('webglcontextlost', onContextLost);
          glCanvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
        };

        map.on('style.load', () => {
          clearTimeout(styleTimeout);
          ensureLayers(map);
          setMapReady(true);
        });

        map.on('error', (ev) => {
          if (ev?.sourceId === 'openmaptiles') {
            tileErrCount += 1;
          }
          if (!fallbackAppliedRef.current && (!styleReadyRef.current || tileErrCount >= 3)) {
            applyOsmFallback();
          }
        });

        map.on('move', () => {
          drawWireframes();
          setLiveBearing(Number(map.getBearing().toFixed(1)));
          setLiveZoom(Number(map.getZoom().toFixed(2)));
        });

        map.on('moveend', drawWireframes);
        map.on('render', drawWireframes);

        map.on('dragstart', () => setUserMovedCamera(true));
        map.on('wheel', () => setUserMovedCamera(true));
        map.on('rotatestart', () => setUserMovedCamera(true));

        // Clicking another owned land right inside the preview switches Land Management to it
        map.on('click', 'preview-other-lands-floor-fill', (e) => {
          const clickedPid = e?.features?.[0]?.properties?.parcelId;
          if (!clickedPid || !onSelectParcelRef.current) return;
          const match = (otherEntriesRef.current || []).find(
            (entry) => entry.parcel?.parcelId === clickedPid
          );
          if (match?.parcel) {
            onSelectParcelRef.current(match.parcel);
          }
        });

        map.on('mouseenter', 'preview-other-lands-floor-fill', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'preview-other-lands-floor-fill', () => {
          map.getCanvas().style.cursor = '';
        });

        // Clicking a 3D sculpture inside the isometric land preview opens that artwork's 3D view
        map.on('click', 'preview-sculptures-3d-extrusion', (e) => {
          const clickedScId = e?.features?.[0]?.properties?.sculptureId;
          if (!clickedScId || !onSelectSculptureRef.current) return;
          const match = (hydratedPreviewSculpturesRef.current || []).find(
            (sc) => sc?.id === clickedScId
          );
          if (match) {
            onSelectSculptureRef.current(match);
          }
        });
        map.on('mouseenter', 'preview-sculptures-3d-extrusion', () => {
          if (onSelectSculptureRef.current) map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'preview-sculptures-3d-extrusion', () => {
          map.getCanvas().style.cursor = '';
        });
      })
      .catch(() => {
        if (!cancelled) setWebglAvailable(false);
      });

    return () => {
      cancelled = true;
      styleReadyRef.current = false;
      setMapReady(false);
      setThreeLoadingCount(0);
      if (justFittedTimerRef.current) {
        clearTimeout(justFittedTimerRef.current);
        justFittedTimerRef.current = null;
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
    };
  }, [drawWireframes, setUserMovedCamera, syncMapData, webglAvailable]);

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

  // Whenever the selected parcel, display overrides, hydrated sculptures, view mode, theme, or other lands update, sync layers
  useEffect(() => {
    syncMapData();
  }, [
    parcel,
    effectiveDisplayName,
    effectiveFrozen,
    otherParcelEntries,
    hydratedPreviewSculptures,
    viewMode,
    mapTheme,
    syncMapData
  ]);

  // Compute neighbor edge arrows immediately for SVG fallback mode (or before WebGL finishes initial paint)
  useEffect(() => {
    if (webglAvailable && mapReady) return;
    if (!volume || !parcel) {
      if (neighborArrowsSigRef.current !== '') {
        neighborArrowsSigRef.current = '';
        setNeighborArrows([]);
      }
      return;
    }
    const vw = stageSize.width || 360;
    const vh = stageSize.height || 240;
    const reservedRects = buildDefaultHudReservedRects({ stageWidth: vw, stageHeight: vh });
    const nextArrows = computeNeighborEdgeArrows({
      focusedEntry: { parcel, volume },
      otherEntries: otherParcelEntries,
      viewportWidth: vw,
      viewportHeight: vh,
      bearingDeg: liveBearing,
      reservedRects
    });
    const nextSig = buildNeighborArrowsSignature(nextArrows);
    if (nextSig !== neighborArrowsSigRef.current) {
      neighborArrowsSigRef.current = nextSig;
      setNeighborArrows(nextArrows);
    }
  }, [webglAvailable, mapReady, parcel, volume, otherParcelEntries, stageSize.width, stageSize.height, liveBearing]);

  useEffect(() => {
    if (!volume) return;
    const camKey = `${volume.parcelId}|${viewMode}|${bearingOffset}`;
    const isSameParcel = lastCenteredParcelRef.current.parcelId === volume.parcelId;
    if (camKey === lastCameraKeyRef.current && userMovedCameraRef.current) {
      return;
    }
    lastCameraKeyRef.current = camKey;
    applyCameraFit(volume, {
      mode: viewMode,
      offsetDeg: bearingOffset,
      animate: Boolean(lastCenteredParcelRef.current.parcelId)
    });
    if (!isSameParcel) {
      lastCenteredParcelRef.current = {
        parcelId: volume.parcelId,
        lat: volume.centerLat,
        lng: volume.centerLng
      };
    }
  }, [volume, viewMode, bearingOffset, applyCameraFit]);

  if (!parcel || !volume || !geoSummary) {
    return null;
  }

  const compass = formatBearingCardinal(liveBearing);
  const scaleBar = computeScaleBarForZoom(volume.centerLat, liveZoom, 92, unitSystem);
  const displayName = effectiveDisplayName;
  const isFrozen = effectiveFrozen;
  const visibleApprovedCount = hydratedPreviewSculptures.filter(
    (sc) => sc && !sc.hidden && !sc.isPendingPreview
  ).length;
  const visiblePendingPreviews = hydratedPreviewSculptures.filter(
    (sc) => sc && !sc.hidden && sc.isPendingPreview
  );
  const pendingPreviewCount = visiblePendingPreviews.length;
  const pendingReviewHandler =
    typeof onReviewPendingPreview === 'function'
      ? onReviewPendingPreview
      : typeof onSelectSculpture === 'function'
        ? onSelectSculpture
        : null;
  const canReviewPending = Boolean(pendingReviewHandler || typeof onOpenPendingInbox === 'function');
  const showPendingPicker =
    pendingPickerState.open &&
    pendingPickerState.parcelId === parcel.parcelId &&
    pendingPreviewCount > 1;
  const pendingCountLabel =
    pendingPreviewCount === 1 ? '1 preview' : `${pendingPreviewCount} previews`;

  const handlePendingBadgeClick = (e) => {
    e?.stopPropagation?.();
    if (pendingPreviewCount <= 0) return;
    if (pendingPreviewCount === 1) {
      setPendingPickerState({ parcelId: parcel.parcelId, open: false });
      if (pendingReviewHandler) {
        pendingReviewHandler(visiblePendingPreviews[0]);
      } else {
        onOpenPendingInbox?.(e?.currentTarget || null);
      }
      return;
    }
    if (!pendingReviewHandler && typeof onOpenPendingInbox === 'function') {
      onOpenPendingInbox(e?.currentTarget || null);
      return;
    }
    setPendingPickerState((prev) => ({
      parcelId: parcel.parcelId,
      open: !(prev.open && prev.parcelId === parcel.parcelId)
    }));
  };
  const sculptureCount = Math.max(
    visibleApprovedCount,
    Number(parcel.sculptures?.filter((sc) => sc && !sc.hidden)?.length ?? parcel.sculptureCount ?? 0)
  );

  const stopStageGestureLeak = (e) => {
    e.stopPropagation();
  };

  const handleModeChange = (nextMode) => {
    setViewMode(nextMode);
    setUserMovedCamera(false);
  };

  const handleRefit = () => {
    const targetMode = viewMode === 'context' ? 'isometric' : viewMode;
    if (targetMode !== viewMode) {
      setViewMode(targetMode);
    }
    bearingOffsetRef.current = 0;
    setBearingOffset(0);
    setUserMovedCamera(false);
    applyCameraFit(volume, {
      mode: targetMode,
      offsetDeg: 0,
      animate: true,
      tight: true
    });
    setJustFitted(true);
    if (justFittedTimerRef.current) clearTimeout(justFittedTimerRef.current);
    justFittedTimerRef.current = setTimeout(() => setJustFitted(false), 650);
  };

  const handleResetCompass = () => {
    setViewMode('isometric');
    setBearingOffset(0);
    setUserMovedCamera(false);
    applyCameraFit(volume, {
      mode: 'isometric',
      offsetDeg: 0,
      animate: true
    });
  };

  const handleCopyCoords = async () => {
    await copyToClipboard(geoSummary.rawCoords);
    setCoordsCopied(true);
    setTimeout(() => setCoordsCopied(false), 1800);
  };

  return (
    <section
      className="card land-preview-card"
      data-testid="land-mgmt-iso-preview"
      data-parcel-id={parcel.parcelId}
      data-three-3d-models={loadedThree3dCount}
      data-view-mode={viewMode}
      aria-label={`3D map preview for ${displayName}`}
    >
      {/* 1) Geographic Place Header */}
      <div className="land-preview-header">
        <div className="land-preview-title-group">
          <div className="land-preview-title-row">
            <strong className="land-preview-title">{displayName}</strong>
            <span className="badge teal" style={{ fontSize: 10 }}>
              🗿 {sculptureCount}
            </span>
            {pendingPreviewCount > 0 &&
              (canReviewPending ? (
                <button
                  type="button"
                  className={`badge is-needs-human-art land-preview-pending-btn ${
                    showPendingPicker ? 'is-open' : ''
                  }`.trim()}
                  data-testid="land-preview-pending-count"
                  aria-expanded={pendingPreviewCount > 1 ? showPendingPicker : undefined}
                  aria-haspopup={pendingPreviewCount > 1 ? 'true' : 'dialog'}
                  aria-label={
                    pendingPreviewCount === 1
                      ? `Review pending preview "${visiblePendingPreviews[0]?.title || 'Pending Artwork'}" to approve or reject`
                      : `Review ${pendingPreviewCount} pending previews to approve or reject`
                  }
                  title={
                    pendingPreviewCount === 1
                      ? `Tap to review, approve, or reject "${visiblePendingPreviews[0]?.title || 'Pending Artwork'}"`
                      : `Tap to pick one of ${pendingPreviewCount} pending previews to approve or reject`
                  }
                  onClick={handlePendingBadgeClick}
                >
                  <span>⏳ {pendingCountLabel}</span>
                  <span className="land-preview-pending-cta" aria-hidden="true">
                    {pendingPreviewCount > 1 ? (showPendingPicker ? '▴' : '· Review ▾') : '· Review ›'}
                  </span>
                </button>
              ) : (
                <span
                  className="badge is-needs-human-art"
                  data-testid="land-preview-pending-count"
                  style={{ fontSize: 10 }}
                >
                  ⏳ {pendingCountLabel}
                </span>
              ))}
            {isFrozen && (
              <span className="badge" style={{ fontSize: 10 }}>
                ❄️ Frozen
              </span>
            )}
            {geoSummary.expiration.state !== 'permanent' && (
              <span className="land-preview-timer-group" data-testid="land-preview-timer-group">
                <span
                  className={`badge ${
                    geoSummary.expiration.urgent ? 'badge-error' : 'is-needs-human-art'
                  }`}
                  style={{ fontSize: 10 }}
                >
                  ⏱️ {geoSummary.expiration.badgeText}
                </span>
                <span data-testid="land-preview-timer-info">
                  <InfoTip title="What This Countdown Means">
                    <p style={{ margin: '0 0 6px' }}>{geoSummary.expiration.detailText}.</p>
                    <p style={{ margin: 0 }}>
                      <strong>How to make it permanent:</strong> Visit this spot in person on{' '}
                      <strong>Mobile AR</strong> and place 3D artwork — the countdown disappears
                      forever and the land boundary turns from <strong>Amber</strong> (needs human
                      art) to <strong>Neon Pink</strong> (permanent).
                    </p>
                  </InfoTip>
                </span>
              </span>
            )}
          </div>
          {showPendingPicker && (
            <div
              className="land-preview-pending-picker"
              data-testid="land-preview-pending-picker"
              role="region"
              aria-label={`Pending approval previews for ${displayName}`}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setPendingPickerState({ parcelId: parcel.parcelId, open: false });
                }
              }}
            >
              <div className="land-preview-pending-picker-head">
                <span>⏳ Pending Approval ({pendingPreviewCount})</span>
                <div className="land-preview-pending-picker-head-actions">
                  {typeof onOpenPendingInbox === 'function' && (
                    <button
                      type="button"
                      className="land-preview-pending-inbox-btn"
                      data-testid="land-preview-pending-inbox-btn"
                      onClick={(e) => {
                        setPendingPickerState({ parcelId: parcel.parcelId, open: false });
                        onOpenPendingInbox(e.currentTarget);
                      }}
                    >
                      All in Inbox
                    </button>
                  )}
                  <button
                    type="button"
                    className="land-preview-pending-close-btn"
                    aria-label="Close pending previews list"
                    onClick={() =>
                      setPendingPickerState({ parcelId: parcel.parcelId, open: false })
                    }
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div className="land-preview-pending-picker-list">
                {visiblePendingPreviews.map((sc) => {
                  const modelFormatLabel =
                    sc.modelType === 'custom-3d'
                      ? String(sc.customModel?.format || '3D').toUpperCase()
                      : `${sc.voxelCount || sc.voxels?.length || 0} blocks`;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      className="land-preview-pending-picker-item"
                      data-testid="land-preview-pending-item"
                      data-sculpture-id={sc.id}
                      onClick={() => {
                        setPendingPickerState({ parcelId: parcel.parcelId, open: false });
                        pendingReviewHandler?.(sc);
                      }}
                    >
                      <span className="land-preview-pending-item-info">
                        <span className="land-preview-pending-item-title">
                          {sc.title || 'Pending Artwork'}
                        </span>
                        <span className="land-preview-pending-item-meta mono">
                          {sc.pendingAgentName
                            ? `${formatPrivateAgentLabel({
                                agentName: sc.pendingAgentName,
                                username:
                                  ownerUsername ||
                                  parcel?.collaboratorUsername ||
                                  parcel?.stewardUsername ||
                                  '',
                                showAgentNames: liveShowAgentNames,
                                fallback: 'AI Agent'
                              })} · `
                            : ''}
                          {modelFormatLabel}
                        </span>
                      </span>
                      <span className="land-preview-pending-item-cta">Approve / Reject ›</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="land-preview-place" data-testid="land-preview-place">
            <XeroIcon emoji="📍" size={12} />
            <span>
              {geoSummary.placePrimary ||
                (placeLoading ? 'Locating neighborhood & street…' : '')}
            </span>
            {geoSummary.cardinalCoords && (
              <span
                className="land-preview-header-coords mono"
                data-testid="land-preview-coords"
              >
                {geoSummary.placePrimary ? '· ' : ''}
                {geoSummary.cardinalCoords}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2) Interactive Isometric 3D Map Viewport */}
      <div ref={stageRef} className="land-preview-stage">
        {webglAvailable ? (
          <>
            <div ref={mapHostRef} className="land-preview-map-host" />
            <canvas ref={wireCanvasRef} className="land-preview-wire-canvas" aria-hidden="true" />
            {hydratedPreviewSculptures.filter((sc) => sc && !sc.hidden && sc.id).length > 0 && (
              <div
                className="plot-iso-callout-layer"
                data-testid="plot-iso-callout-layer"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                {(() => {
                  const visiblePreviewScs = hydratedPreviewSculptures.filter(
                    (sc) => sc && !sc.hidden && sc.id
                  );
                  const basePreviewSizeTier =
                    visiblePreviewScs.length < ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE
                      ? 'large'
                      : 'compact';
                  const hasAnyPendingPreview = visiblePreviewScs.some((s) =>
                    Boolean(s?.isPendingPreview)
                  );
                  return visiblePreviewScs.map((sc) => {
                    const isPendingPreview = Boolean(sc.isPendingPreview);
                    const previewSizeTier = isPendingPreview ? 'preview-lg' : basePreviewSizeTier;
                    const sculptureUrl = isPendingPreview
                      ? ''
                      : buildSculptureShareUrl(sc.id) || `?sculpture=${encodeURIComponent(String(sc.id))}`;
                    const shareUrl = isPendingPreview
                      ? ''
                      : buildSculptureOgShareUrl({ sculptureId: sc.id }) || sculptureUrl;
                    const isCopied = copiedSculptureId === sc.id;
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
                          previewSizeTier === 'preview-lg'
                            ? 'is-callout-lg is-callout-preview-lg is-center'
                            : previewSizeTier === 'large'
                              ? 'is-callout-lg'
                              : 'is-callout-sm'
                        } ${isPendingPreview ? 'is-pending-preview' : ''} ${
                          isPendingRejecting ? 'is-pending-rejecting' : ''
                        } ${isPendingApproving ? 'is-pending-approving' : ''} ${
                          isPendingSlow ? 'is-pending-slow' : ''
                        }`.trim()}
                        data-callout-size={previewSizeTier}
                        data-sculpture-id={sc.id}
                        data-pending-preview={isPendingPreview ? 'true' : undefined}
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
                          data-testid={isPendingPreview ? 'plot-preview-label' : 'preview-artwork-label'}
                          data-sculpture-id={sc.id}
                          title={
                            isPendingPreview
                              ? `Preview (Pending Approval) — "${sc.title || 'Pending Artwork'}"`
                              : `Open 3D view of "${sc.title || 'Artwork'}"`
                          }
                          onClick={() =>
                            isPendingPreview && pendingReviewHandler
                              ? pendingReviewHandler(sc)
                              : onSelectSculpture?.(sc)
                          }
                        >
                          <span className="plot-iso-callout-title-row">
                            {isPendingPreview && (
                              <span className="map-preview-pill" data-testid="map-preview-badge">
                                Preview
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
                            sizeTier={previewSizeTier}
                            onOpenPreview={(scObj) => {
                              if (pendingReviewHandler) {
                                pendingReviewHandler(scObj);
                              } else {
                                onSelectSculpture?.(scObj);
                              }
                            }}
                            onApprove={onApprovePendingPreview}
                            onReject={onRejectPendingPreview}
                            busyRequestId={pendingActionBusyId}
                            busyAction={pendingActionBusyType}
                            slowRequestId={pendingActionSlowId}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              className="plot-iso-callout-details-btn"
                              data-testid="plot-artwork-details-btn"
                              data-sculpture-id={sc.id}
                              aria-label={`Details for ${sc.title || '3D Artwork'}`}
                              title={`View details for "${sc.title || '3D Artwork'}"`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectSculpture?.(sc);
                              }}
                            >
                              <XeroIcon emoji="👀" size={previewSizeTier === 'large' ? 13 : 11} />
                            </button>
                            {!hasAnyPendingPreview && (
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
                                    parcelId: sc.parcelId || '',
                                    title: sc.title || '3D Artwork',
                                    landName: sc.parcelName || '',
                                    shareUrl
                                  });
                                  if (!opened) handleCopyPreviewSculptureLink(sc);
                                }}
                              >
                                <ShareIcon size={previewSizeTier === 'large' ? 14 : 12} />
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
                                if (
                                  onSelectSculpture &&
                                  !e.metaKey &&
                                  !e.ctrlKey &&
                                  !e.shiftKey &&
                                  !e.altKey &&
                                  e.button === 0
                                ) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  onSelectSculpture(sc);
                                }
                              }}
                            >
                              ↗
                            </a>
                          </>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            )}
            {!mapReady && (
              <div className="land-preview-loading-pill" role="status">
                <SprayCanPendingLoader size={20} testId="land-preview-init-spray-loader" /> Loading 3D map…
              </div>
            )}
          </>
        ) : (
          <IsometricFallbackBlueprint
            volume={volume}
            parcel={parcel}
            displayName={displayName}
            sculptures={hydratedPreviewSculptures.filter((sc) => sc && !sc.hidden && sc.id)}
            onSelectSculpture={onSelectSculpture}
            onReviewPendingPreview={pendingReviewHandler}
            onApprovePendingPreview={onApprovePendingPreview}
            onRejectPendingPreview={onRejectPendingPreview}
            pendingActionBusyId={pendingActionBusyId}
            pendingActionBusyType={pendingActionBusyType}
            pendingActionSlowId={pendingActionSlowId}
            onCopySculptureLink={handleCopyPreviewSculptureLink}
            copiedSculptureId={copiedSculptureId}
            unitSystem={unitSystem}
            viewMode={viewMode}
            bearingDeg={liveBearing}
          />
        )}

        {(!webglAvailable || mapReady) && (threeLoadingCount > 0 || hydratingModelsCount > 0) && (
          <div
            className="land-models-loading-center"
            data-testid="land-models-loading-indicator"
            data-loading-count={threeLoadingCount + hydratingModelsCount}
            role="status"
            aria-live="polite"
            aria-label="Loading 3D models on land"
          >
            <div className="land-models-loading-orbit" aria-hidden="true">
              <span className="land-models-loading-pulse" />
              <SprayCanPendingLoader size={44} testId="land-models-spray-loader" />
            </div>
            <div className="land-models-loading-meta" data-testid="land-models-loading-meta">
              <span className="land-models-loading-text">
                {threeLoadingCount + hydratingModelsCount > 1
                  ? `Loading ${threeLoadingCount + hydratingModelsCount} models`
                  : 'Loading 3D preview'}
                <span className="land-models-loading-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </span>
              <span className="land-models-loading-bar" aria-hidden="true" />
            </div>
          </div>
        )}

        {/* Non-overlapping Top HUD Bar: View Mode Switcher + Rotating Compass & 90° Orbit */}
        <div
          className="land-preview-top-hud"
          data-testid="land-preview-top-hud"
          onPointerDown={stopStageGestureLeak}
          onTouchStart={stopStageGestureLeak}
          onMouseDown={stopStageGestureLeak}
        >
          <div className="land-preview-mode-group" role="group" aria-label="Preview map angle">
            <button
              type="button"
              className={`land-preview-chip ${viewMode === 'isometric' ? 'is-active' : ''}`}
              aria-pressed={viewMode === 'isometric'}
              onClick={() => handleModeChange('isometric')}
            >
              🧊 3D
            </button>
            <button
              type="button"
              className={`land-preview-chip ${viewMode === 'context' ? 'is-active' : ''}`}
              aria-pressed={viewMode === 'context'}
              title="Zoom out to see surrounding neighborhood, streets & nearby lands"
              onClick={() => handleModeChange('context')}
            >
              🏙️ Area
            </button>
            <button
              type="button"
              className={`land-preview-chip ${viewMode === 'topdown' ? 'is-active' : ''}`}
              aria-pressed={viewMode === 'topdown'}
              title="North-up top-down footprint plan"
              onClick={() => handleModeChange('topdown')}
            >
              🗺️ 2D
            </button>
          </div>

          <div className="land-preview-compass-group">
            <button
              type="button"
              className="land-preview-chip land-preview-compass"
              data-testid="land-preview-compass-btn"
              aria-label={`Compass heading ${compass.label}. Click to reset 3D view`}
              title={`Facing ${compass.label} (${compass.degrees}°) — click to reset 3D angle`}
              onClick={handleResetCompass}
            >
              <svg
                className="land-preview-compass-icon"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                style={{ transform: `rotate(${-liveBearing}deg)`, transition: 'transform 220ms ease' }}
                aria-hidden="true"
              >
                <polygon points="12,2 15.2,12 12,10.2 8.8,12" fill="#ff1f8f" />
                <polygon points="12,22 15.2,12 12,13.8 8.8,12" fill="rgba(255,255,255,0.45)" />
              </svg>
              <span className="land-preview-compass-label">{compass.label}</span>
            </button>
            <span className="land-preview-map-info" data-testid="land-preview-map-info">
              <InfoTip title="How to Navigate This Map" mode="popover" align="right">
                Switch between <strong>3D</strong> (fitted 3D isometric plot), <strong>Area</strong>{' '}
                (neighborhood context), and <strong>2D</strong> (North-up site plan), drag to
                pan/rotate, scroll or pinch to zoom, or tap <strong>🎯 Fit</strong> to re-center.{' '}
                <strong>Neon Pink</strong> lands are permanent; <strong>Amber</strong> lands need a
                human to place IRL AR artwork before their timer expires.
                {otherParcelEntries.length > 0
                  ? ' Click any edge arrow label to jump to a neighboring land.'
                  : ''}
              </InfoTip>
            </span>
          </div>
        </div>

        {/* Bottom-Left: Dynamic Geographic Metric Scale Bar */}
        <div
          className="land-preview-scale"
          data-testid="land-preview-scale"
          aria-label={`Map scale: ${scaleBar.label}`}
        >
          <span className="land-preview-scale-text">{scaleBar.label}</span>
          <span className="land-preview-scale-bar" style={{ width: scaleBar.widthPx }} />
        </div>

        {/* Bottom-Right: Refit Button */}
        <button
          type="button"
          className={`land-preview-chip land-preview-refit ${userMovedCamera ? 'is-highlight' : ''} ${
            justFitted ? 'is-just-fitted' : ''
          }`.trim()}
          data-testid="land-preview-fit-btn"
          aria-label="Refit 3D land view"
          title="Reset to fitted 3D view"
          onPointerDown={stopStageGestureLeak}
          onTouchStart={stopStageGestureLeak}
          onMouseDown={stopStageGestureLeak}
          onClick={(e) => {
            e.stopPropagation();
            handleRefit();
          }}
        >
          <XeroIcon emoji="🎯" size={14} />
          <span>Fit</span>
        </button>

        {/* On-Screen Pointer Tags & Viewport-Edge Directional Arrows */}
        <NeighborEdgeArrowsOverlay
          arrows={neighborArrows}
          viewportWidth={stageSize.width}
          viewportHeight={stageSize.height}
          onSelectParcel={onSelectParcel}
          onSelectSculpture={onSelectSculpture}
        />
      </div>

      {/* 3) Structured Geographic Quick-Facts Strip (Coordinates moved to header) */}
      <div className="land-preview-facts is-two-col">
        <div className="land-preview-fact">
          <span className="land-preview-fact-label">3D Footprint</span>
          <span className="land-preview-fact-value mono">{geoSummary.dimensionsLabel}</span>
          <span className="land-preview-fact-sub mono">{geoSummary.volumeLabel}</span>
        </div>
        <div className="land-preview-fact">
          <span className="land-preview-fact-label">Spatial Context</span>
          <span className="land-preview-fact-value mono">
            {geoSummary.distanceFromUserLabel ||
              (geoSummary.nearestOwnedLand
                ? `${geoSummary.nearestOwnedLand.distanceLabel} ${geoSummary.nearestOwnedLand.cardinal} of ${geoSummary.nearestOwnedLand.name}`
                : geoSummary.geohash
                ? `Grid ${geoSummary.geohash}`
                : 'Global Coordinate Lock')}
          </span>
          <span className="land-preview-fact-sub mono">
            {geoSummary.geohash ? `Geohash ${geoSummary.geohash}` : 'Anchored 3D Plot'}
          </span>
        </div>
      </div>

      {/* 4) Geographic Quick Actions */}
      <div className="land-preview-actions">
        {geoSummary.googleMapsUrl && isWithinDirectionsRange(geoSummary.distanceMeters) && (
          <a
            href={geoSummary.googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-xs"
          >
            <XeroIcon emoji="🧭" size={12} /> Navigate
          </a>
        )}
        {onFocusParcel && (
          <button
            type="button"
            className="btn btn-xs btn-primary"
            title="Open on Map"
            onClick={() => onFocusParcel(parcel, volume)}
          >
            🗺️ Map
          </button>
        )}
        <button
          type="button"
          className="btn btn-xs btn-outline"
          title={coordsCopied ? 'Coordinates copied!' : 'Copy coordinates'}
          onClick={handleCopyCoords}
        >
          {coordsCopied ? '✓ Copied' : '📋 Coords'}
        </button>
      </div>
    </section>
  );
}
