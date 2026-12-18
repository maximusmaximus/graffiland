import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import xeroemoji from 'xeroemoji';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import {
  buildDefaultVolumeFromBounds,
  buildParcelShareUrl,
  computeEdgeLinePreview,
  computeEdgeSweptDraftBox,
  computeMaxHeightForFootprint,
  computeOrientedFootprintLngLat,
  normalizeRotationDeg,
  resizeDraftFromEdge,
  resolveLandDisplayName,
  scaleDraftFromCorner
} from '../../../shared/landVolume.mjs';
import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import { api, resolveApiUrl } from '../utils/api.js';
import { isRealGeoCoord } from '../utils/approvalNavigation.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { openShareHub, recordSharedItem } from '../utils/shareHistory.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  registerDesktopZoomableMap,
  zoomMapLibreByDelta
} from '../utils/desktopMapPinchZoom.js';
import {
  isSpacePanHeld,
  registerSpacebarMapPan
} from '../utils/spacebarMapPan.js';
import {
  createMapObjectWheelHandler,
  hitTestSculptureWorldAnchorAtScreenPt,
  interpolateTargetAltitude,
  resolveSculptureWorldSpan,
  resolveVolumeWorldAnchor
} from '../utils/mapObjectWheelZoom.js';
import { getSculptureChainLinks } from '../utils/chainLinks.js';
import {
  buildGoogleMapsLandUrl,
  computeClosestLandsPerimeterFit,
  formatSimpleLandLabel,
  isLandPubliclyAddable,
  isSculptureOwnedByUser,
  resolveEffectiveSelectedParcelId,
  resolveLandColorTheme,
  resolveLandCoords,
  resolveMintViewLandHighlight,
  resolveVisibleParcelFadeOverride
} from '../utils/landMapHelpers.js';
import { evaluateMobileLandDirectionsAccess } from '../utils/landDirectionsQr.js';
import {
  computeDraft3DAutoFit,
  computeIsometricCameraFit,
  resolveParcelVolume
} from '../utils/landPreviewHelpers.js';
import {
  computePrismScreenGeometry,
  hitTestMintedParcelPrism,
  pointInPolygon2D,
  projectClippedPrismEdges,
  projectLngLatAltToScreen
} from '../utils/map3dProjection.js';
export { hitTestMintedParcelPrism };
import {
  ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE,
  buildProjectedLandBox,
  drawArtworkCalloutLeader,
  drawFloatingCenterArrow,
  drawFloatingLandLabelArrow,
  drawFloatingLandLabelPill,
  getPrismLabelAnchor,
  planAngledLandLabelPlacement,
  planFloatingLandLabel,
  planOutsideBoxArtworkTag
} from '../utils/map3dLabelOverlay.js';
import { buildDefaultHudReservedRects } from '../utils/canvasLabelLayout.js';
import { computeScreenEdgeBallRadius } from '../utils/gizmoHandleSizing.js';
import {
  collectVisibleAndPrefetchParcelIds,
  createSculptureThreeLayer,
  DESKTOP_MAP_MAX_ACTIVE_LANDS,
  DESKTOP_MAP_PREFETCH_PADDING_PX,
  MAP_MIN_CLOSEST_RENDERED_MODELS,
  selectClosestRenderedSculptures,
  selectDesktopActive3DLands
} from '../utils/map3dSculptureLayer.js';
import { collectProjectedBuildingOccluders } from '../utils/buildingWireframeFade.js';
import {
  applyGraffilandMapLibreTheme,
  DEFAULT_BUILDING_3D_OPACITY,
  getFallbackMapLibreStyleForTheme,
  getMapLibreStyleForTheme,
  useMapTheme
} from '../utils/mapTheme.js';
import {
  formatArea,
  formatDimensionTriple,
  formatDistance,
  formatShortLength,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import {
  buildNeighborArrowsSignature,
  computeNeighborEdgeArrows
} from '../utils/neighborEdgeArrows.js';
import { SnapshotCameraIcon } from './SnapshotActionIcons.jsx';
import {
  colorWithAlpha,
  compute3DLandDistanceFade,
  computeGizmoDepthProfile,
  computeOverviewVisualScale,
  DEFAULT_3D_DISTANCE_FADE,
  drawDepthFadedPrismEdges,
  OVERVIEW_VISUAL_BOOST_MAX_ZOOM,
  resolveMapFadeFocusOrigin,
  resolveZoomAware3DFadeBounds,
  scaleVolumeForOverview
} from '../utils/prismDepthFade.js';
import {
  buildFallbackParcelFromSearchItem,
  buildFallbackSculptureFromSearchItem,
  buildLocalRegionSearchCandidates,
  buildRegionDisplayTitle,
  buildRegionShareHubPayload,
  computeDesktopMapFocusPadding,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  formatRegionCountsLabel,
  formatSearchItemMetaSubtitle,
  isAreaSearchCategory,
  isExactSearchItemMatch,
  isShareableLocationResult,
  matchSculpturesLocally,
  matchVirtualLandsLocally,
  mergeLandAndLocationResults,
  normalizeRegionSpec,
  readInitialRegionDeepLink,
  resolveLandCreatorInfo,
  resolveSculptureCreatorInfo,
  resolveZoomForSearchCategory,
  syncRegionUrlParams
} from '../utils/landSearchHelpers.js';
import { buildSculptures3DGeoJson } from '../utils/sculpture3dGeoJson.js';
import {
  drawTargetHoverPrismOverlay,
  getMouseDrawHoverLabel,
  hasSeenFirstLandDrawTip,
  markFirstLandDrawTipSeen,
  shouldShowFirstLandDrawPrompt
} from '../utils/mintLandDrawGuidance.js';
import { buildBarcodeIconSvgHtml } from './BarcodeIcon.jsx';
import ShareIcon, { buildShareIconSvgHtml } from './ShareIcon.jsx';
import InfoTip from './InfoTip.jsx';
import LandQrCodePopover from './LandQrCodePopover.jsx';
import NeighborEdgeArrowsOverlay from './NeighborEdgeArrowsOverlay.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import XeroIcon from './XeroIcon.jsx';

const HOLD_TO_DRAW_MS = 380;
const HEIGHT_HANDLE_LIFT_PX = 26;

if (typeof maplibregl.setWorkerUrl === 'function' && maplibreWorkerUrl) {
  maplibregl.setWorkerUrl(maplibreWorkerUrl);
}

const TERRARIUM_DEM_TILES = ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'];

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

function formatSearchDistance(meters, unitSystem = 'metric') {
  if (!Number.isFinite(meters) || meters >= 50000) return '';
  return formatDistance(meters, unitSystem, { compact: true });
}

function distPointToSegment(px, py, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(px - a.x, py - a.y), t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq));
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  return { dist: Math.hypot(px - projX, py - projY), t };
}

function lerpPt(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function collectVisibleParcelIdsFromBounds(map, parcels) {
  if (!map || !Array.isArray(parcels) || parcels.length === 0) {
    return { visibleParcelIds: [], prefetchParcelIds: [] };
  }
  let bounds = null;
  if (typeof map.getBounds === 'function') {
    try {
      bounds = map.getBounds();
    } catch {
      bounds = null;
    }
  }
  const canvas = typeof map.getCanvas === 'function' ? map.getCanvas() : null;
  const viewportWidth = Number(canvas?.clientWidth || canvas?.width || 0);
  const viewportHeight = Number(canvas?.clientHeight || canvas?.height || 0);
  const projectLngLat =
    typeof map.project === 'function' && viewportWidth > 0 && viewportHeight > 0
      ? (lng, lat) => {
          try {
            return map.project([lng, lat]);
          } catch {
            return null;
          }
        }
      : null;
  return collectVisibleAndPrefetchParcelIds({
    parcels,
    projectLngLat,
    bounds,
    viewportWidth,
    viewportHeight
  });
}

function parcelToFeature(p, fallbackHeight = LAND_VOLUME_LIMITS.defaultHeightMeters) {
  const vol =
    p?.volume ||
    (p?.bounds ? buildDefaultVolumeFromBounds(p.bounds, p.parcelId, p.geohash) : null);
  if (!vol || !Array.isArray(vol.ring) || vol.ring.length < 4) return null;
  const theme = resolveLandColorTheme(p);
  return {
    type: 'Feature',
    properties: {
      parcelId: p.parcelId,
      heightMeters: Number(vol.heightMeters || fallbackHeight),
      baseAltitudeM: Number(vol.baseAltitudeM || 0),
      color: theme.outerColor,
      innerColor: theme.innerColor,
      borderColor: theme.borderColor,
      landLifecycle: theme.status
    },
    geometry: {
      type: 'Polygon',
      coordinates: [vol.ring]
    }
  };
}

function draftToFeature(d, isSelected) {
  const ring =
    Array.isArray(d?.ring) && d.ring.length >= 4
      ? d.ring
      : computeOrientedFootprintLngLat({
          lat: d.centerLat,
          lng: d.centerLng,
          widthMeters: d.widthMeters,
          depthMeters: d.depthMeters,
          rotationDeg: d.rotationDeg || 0
        }).ring;
  const hasError = Boolean(d?.hasOverlap || !d?.valid);
  const color = hasError ? '#ff4d6d' : isSelected ? '#00f5d4' : '#00bbf9';
  const innerColor = hasError ? '#ffd6de' : isSelected ? '#eafffc' : '#cbeeff';
  return {
    type: 'Feature',
    properties: {
      id: d.id,
      parcelId: d.parcelId,
      heightMeters: Number(d.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters),
      baseAltitudeM: Number(d.baseAltitudeM || 0),
      color,
      innerColor,
      isSelected: isSelected ? 1 : 0
    },
    geometry: {
      type: 'Polygon',
      coordinates: [ring]
    }
  };
}

/**
 * Strokes near-plane clipped 3D wireframe edges for an unminted draft when one or more
 * corners pass behind the camera (where full 8-corner `computePrismScreenGeometry` returns null),
 * ensuring draft boundary lines NEVER vanish while the user inspects or mints an adjacent land.
 */
function drawClippedDraftWireframe(
  ctx,
  clipped,
  { outerColor, innerColor, lineWidth = 2.2, glowBlur = 14 } = {}
) {
  if (!ctx || !clipped?.edges?.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Dark contrast halo
  ctx.strokeStyle = 'rgba(4, 10, 20, 0.78)';
  ctx.shadowBlur = 0;
  ctx.lineWidth = lineWidth + 2.4;
  ctx.beginPath();
  for (const edge of clipped.edges) {
    ctx.moveTo(edge.a.x, edge.a.y);
    ctx.lineTo(edge.b.x, edge.b.y);
  }
  ctx.stroke();

  // Glowing outer neon line
  ctx.strokeStyle = outerColor;
  ctx.shadowColor = outerColor;
  ctx.shadowBlur = glowBlur;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  for (const edge of clipped.edges) {
    ctx.moveTo(edge.a.x, edge.a.y);
    ctx.lineTo(edge.b.x, edge.b.y);
  }
  ctx.stroke();

  // Crisp bright core
  ctx.strokeStyle = innerColor;
  ctx.shadowBlur = 0;
  ctx.lineWidth = Math.max(1.0, lineWidth * 0.45);
  ctx.beginPath();
  for (const edge of clipped.edges) {
    ctx.moveTo(edge.a.x, edge.a.y);
    ctx.lineTo(edge.b.x, edge.b.y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawGlowingPrism(
  ctx,
  geom,
  {
    outerColor,
    innerColor,
    lineWidth = 2,
    glowBlur = 14,
    showGizmo = false,
    activeHandle = '',
    includeBottomEdges = true,
    litHighlight = false,
    farAlphaOverride = null,
    fadeClosestVerticalEdge = true,
    viewportWidth = 0,
    viewportHeight = 0,
    fadeNearWhenUncontained = false,
    buildingOccluders = null
  }
) {
  if (!geom) return;
  const { bottom, top, topCenter } = geom;

  // When a minted land is selected or viewed solo, give its 3D volume a crisp luminous glow
  // so it clearly stands out above dark city buildings and roads.
  if (litHighlight && bottom?.length === 4 && top?.length === 4) {
    ctx.save();
    // Subtle luminous floor fill
    ctx.fillStyle = colorWithAlpha(outerColor, 0.14);
    ctx.beginPath();
    ctx.moveTo(bottom[0].x, bottom[0].y);
    for (let i = 1; i < 4; i += 1) ctx.lineTo(bottom[i].x, bottom[i].y);
    ctx.closePath();
    ctx.fill();

    // Soft rising light veil on the prism walls (brighter at base, airy toward top)
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 4; i += 1) {
      if (top[i].y < minY) minY = top[i].y;
      if (bottom[i].y > maxY) maxY = bottom[i].y;
    }
    if (Number.isFinite(minY) && Number.isFinite(maxY) && maxY > minY + 4) {
      const wallGrad = ctx.createLinearGradient(0, maxY, 0, minY);
      wallGrad.addColorStop(0, colorWithAlpha(outerColor, 0.15));
      wallGrad.addColorStop(0.55, colorWithAlpha(outerColor, 0.06));
      wallGrad.addColorStop(1, colorWithAlpha(innerColor, 0.03));
      ctx.fillStyle = wallGrad;
      for (let i = 0; i < 4; i += 1) {
        const next = (i + 1) % 4;
        ctx.beginPath();
        ctx.moveTo(bottom[i].x, bottom[i].y);
        ctx.lineTo(bottom[next].x, bottom[next].y);
        ctx.lineTo(top[next].x, top[next].y);
        ctx.lineTo(top[i].x, top[i].y);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // Depth-faded 3D boundary wireframe: lines closest to user stay crisp when contained,
  // fade smoothly out of the way when zoomed close, and drop to 20% fade inside/behind buildings.
  drawDepthFadedPrismEdges(ctx, geom, {
    outerColor,
    innerColor,
    lineWidth,
    glowBlur,
    darkHalo: true,
    nearAlpha: 1.0,
    farAlpha:
      Number.isFinite(Number(farAlphaOverride)) && farAlphaOverride !== null
        ? Number(farAlphaOverride)
        : litHighlight
          ? 0.62
          : 0.32,
    includeBottomEdges,
    fadeClosestVerticalEdge,
    closestVerticalAlpha: 0.18,
    viewportWidth,
    viewportHeight,
    fadeNearWhenUncontained,
    buildingOccluders
  });

  if (showGizmo) {
    const gizmoProfile = computeGizmoDepthProfile(bottom, top, { activeHandle });
    const { isHeightGroupActive } = gizmoProfile;
    let minProjectedEdgePx = Infinity;
    for (let i = 0; i < 4; i += 1) {
      const next = (i + 1) % 4;
      const bLen = Math.hypot(bottom[next].x - bottom[i].x, bottom[next].y - bottom[i].y);
      const tLen = Math.hypot(top[next].x - top[i].x, top[next].y - top[i].y);
      if (bLen > 1) minProjectedEdgePx = Math.min(minProjectedEdgePx, bLen);
      if (tLen > 1) minProjectedEdgePx = Math.min(minProjectedEdgePx, tLen);
    }
    const screenEdgePx = Number.isFinite(minProjectedEdgePx) ? minProjectedEdgePx : 60;

    const drawEdgeBar = (pA, pB, style, barColor) => {
      const s1 = lerpPt(pA, pB, 0.3);
      const s2 = lerpPt(pA, pB, 0.7);
      ctx.save();
      ctx.lineCap = 'round';
      if (style.haloAlpha > 0.04) {
        ctx.strokeStyle = `rgba(4, 10, 20, ${style.haloAlpha.toFixed(3)})`;
        ctx.lineWidth = style.width + (style.isOccluded && !style.isActive ? 1.4 : 2.8);
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
      }

      ctx.strokeStyle = colorWithAlpha(barColor, style.alpha);
      ctx.shadowColor = style.glowBlur > 0 ? colorWithAlpha(barColor, style.alpha) : 'transparent';
      ctx.shadowBlur = style.glowBlur;
      ctx.lineWidth = style.width;
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();

      if (style.coreAlpha > 0.04) {
        ctx.strokeStyle = colorWithAlpha('#ffffff', style.coreAlpha);
        ctx.shadowBlur = 0;
        ctx.lineWidth = style.coreWidth;
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    const drawVerticalBar = (pBot, pTop, style) => {
      const v1 = lerpPt(pBot, pTop, 0.22);
      const v2 = lerpPt(pBot, pTop, 0.78);
      const vColor = style.isActive ? '#ffd166' : '#ffb703';
      ctx.save();
      ctx.lineCap = 'round';
      if (style.haloAlpha > 0.04) {
        ctx.strokeStyle = `rgba(4, 10, 20, ${style.haloAlpha.toFixed(3)})`;
        ctx.lineWidth = style.width + (style.isOccluded && !style.isActive ? 1.6 : 2.8);
        ctx.beginPath();
        ctx.moveTo(v1.x, v1.y);
        ctx.lineTo(v2.x, v2.y);
        ctx.stroke();
      }

      ctx.strokeStyle = colorWithAlpha(vColor, style.alpha);
      ctx.shadowColor = style.glowBlur > 0 ? colorWithAlpha(vColor, style.alpha) : 'transparent';
      ctx.shadowBlur = style.glowBlur;
      ctx.lineWidth = style.width;
      ctx.beginPath();
      ctx.moveTo(v1.x, v1.y);
      ctx.lineTo(v2.x, v2.y);
      ctx.stroke();

      if (style.coreAlpha > 0.04) {
        ctx.strokeStyle = colorWithAlpha('#fff8dc', style.coreAlpha);
        ctx.shadowBlur = 0;
        ctx.lineWidth = style.isOccluded && !style.isActive ? 1.0 : 1.4;
        ctx.beginPath();
        ctx.moveTo(v1.x, v1.y);
        ctx.lineTo(v2.x, v2.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    const drawCornerBall = (pt, style) => {
      const r = computeScreenEdgeBallRadius(screenEdgePx, {
        minRadiusPx: 3,
        maxRadiusPx: 11,
        isActive: Boolean(style.isActive)
      });
      const rimColor = style.isActive ? '#ffd166' : outerColor;
      ctx.save();
      if (style.haloAlpha > 0.04) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + (style.isOccluded && !style.isActive ? 0.9 : 1.6), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(4, 10, 20, ${style.haloAlpha.toFixed(3)})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = colorWithAlpha(rimColor, style.alpha);
      ctx.shadowColor = style.glowBlur > 0 ? colorWithAlpha(rimColor, style.alpha) : 'transparent';
      ctx.shadowBlur = style.glowBlur;
      ctx.fill();

      if (style.glintAlpha > 0.04) {
        ctx.beginPath();
        ctx.arc(pt.x - r * 0.2, pt.y - r * 0.2, Math.max(1.4, r * 0.45), 0, Math.PI * 2);
        ctx.fillStyle = colorWithAlpha('#ffffff', style.glintAlpha);
        ctx.shadowBlur = 0;
        ctx.fill();
      }
      ctx.restore();
    };

    // Pass 1: Occluded bottom bars & bottom corners (behind/underneath the 3D volume) drawn FIRST & faded
    for (const bar of gizmoProfile.bottomBars) {
      if (bar.isActive || !bar.isOccluded) continue;
      drawEdgeBar(bottom[bar.index], bottom[bar.next], bar, '#00f5d4');
    }
    for (const corner of gizmoProfile.bottomCorners) {
      if (corner.isActive || !corner.isOccluded) continue;
      drawCornerBall(bottom[corner.index], corner);
    }

    // Pass 2: Occluded back vertical rotation bars softly behind the top face
    for (const vbar of gizmoProfile.verticalBars) {
      if (vbar.isActive || !vbar.isOccluded) continue;
      drawVerticalBar(bottom[vbar.index], top[vbar.index], vbar);
    }

    // Pass 3: Interior dashed vertical center guide inside the prism
    if (topCenter?.visible) {
      const baseCenter = {
        x: (bottom[0].x + bottom[1].x + bottom[2].x + bottom[3].x) / 4,
        y: (bottom[0].y + bottom[1].y + bottom[2].y + bottom[3].y) / 4
      };
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = isHeightGroupActive
        ? 'rgba(255, 209, 102, 0.72)'
        : 'rgba(0, 245, 212, 0.42)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(baseCenter.x, baseCenter.y);
      ctx.lineTo(topCenter.x, topCenter.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Pass 4: Visible exterior front-bottom bars & corners (softly grounded beneath the top rim)
    for (const bar of gizmoProfile.bottomBars) {
      if (bar.isActive || bar.isOccluded) continue;
      drawEdgeBar(bottom[bar.index], bottom[bar.next], bar, '#00f5d4');
    }
    for (const corner of gizmoProfile.bottomCorners) {
      if (corner.isActive || corner.isOccluded) continue;
      drawCornerBall(bottom[corner.index], corner);
    }

    // Pass 5: Visible exterior vertical rotation bars
    for (const vbar of gizmoProfile.verticalBars) {
      if (vbar.isActive || vbar.isOccluded) continue;
      drawVerticalBar(bottom[vbar.index], top[vbar.index], vbar);
    }

    // Pass 6: Top rim bars (boldest & brightest cyan bars, strictly ON TOP of floor/wall bars)
    for (const bar of gizmoProfile.topBars) {
      drawEdgeBar(
        top[bar.index],
        top[bar.next],
        bar,
        bar.isActive ? '#ffd166' : '#38f8dc'
      );
    }

    // Pass 7: Top corner balls (strictly ON TOP of top rim bars)
    for (const corner of gizmoProfile.topCorners) {
      drawCornerBall(top[corner.index], corner);
    }

    // Pass 8: Actively hovered/dragged bottom or vertical handle promoted to crisp gold highlight
    for (const bar of gizmoProfile.bottomBars) {
      if (!bar.isActive) continue;
      drawEdgeBar(bottom[bar.index], bottom[bar.next], bar, '#ffd166');
    }
    for (const vbar of gizmoProfile.verticalBars) {
      if (!vbar.isActive) continue;
      drawVerticalBar(bottom[vbar.index], top[vbar.index], vbar);
    }
    for (const corner of gizmoProfile.bottomCorners) {
      if (!corner.isActive) continue;
      drawCornerBall(bottom[corner.index], corner);
    }

    // Pass 9: Pronounced Center Z-Axis Up/Down Elevator Handle (strictly LAST on top of everything)
    if (topCenter?.visible) {
      const isHActive = isHeightGroupActive;
      const liftY = topCenter.y - HEIGHT_HANDLE_LIFT_PX;
      const hColor = isHActive ? '#ffd166' : '#00f5d4';

      ctx.save();
      // Base anchor dot on top face center
      ctx.beginPath();
      ctx.arc(topCenter.x, topCenter.y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = hColor;
      ctx.shadowColor = hColor;
      ctx.shadowBlur = 10;
      ctx.fill();

      // Solid glowing elevator stem from topCenter up to lift handle
      ctx.strokeStyle = 'rgba(4, 10, 20, 0.9)';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(topCenter.x, topCenter.y);
      ctx.lineTo(topCenter.x, liftY);
      ctx.stroke();

      ctx.strokeStyle = hColor;
      ctx.shadowColor = hColor;
      ctx.shadowBlur = isHActive ? 18 : 11;
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      ctx.moveTo(topCenter.x, topCenter.y);
      ctx.lineTo(topCenter.x, liftY);
      ctx.stroke();

      // Pronounced circular up/down pull orb with bright ▲ / ▼ arrows
      const orbR = isHActive ? 15 : 13;
      ctx.beginPath();
      ctx.arc(topCenter.x, liftY, orbR + 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(4, 10, 20, 0.94)';
      ctx.shadowBlur = 0;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(topCenter.x, liftY, orbR, 0, Math.PI * 2);
      ctx.fillStyle = isHActive ? 'rgba(255, 209, 102, 0.28)' : 'rgba(0, 245, 212, 0.24)';
      ctx.strokeStyle = hColor;
      ctx.lineWidth = isHActive ? 2.8 : 2.2;
      ctx.shadowColor = hColor;
      ctx.shadowBlur = isHActive ? 20 : 12;
      ctx.fill();
      ctx.stroke();

      // Up & down vertical arrow chevrons inside the orb
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Center vertical bar
      ctx.beginPath();
      ctx.moveTo(topCenter.x, liftY - 6.5);
      ctx.lineTo(topCenter.x, liftY + 6.5);
      ctx.stroke();

      // Up triangle ▲
      ctx.beginPath();
      ctx.moveTo(topCenter.x, liftY - 9.5);
      ctx.lineTo(topCenter.x - 4.2, liftY - 4.2);
      ctx.lineTo(topCenter.x + 4.2, liftY - 4.2);
      ctx.closePath();
      ctx.fill();

      // Down triangle ▼
      ctx.beginPath();
      ctx.moveTo(topCenter.x, liftY + 9.5);
      ctx.lineTo(topCenter.x - 4.2, liftY + 4.2);
      ctx.lineTo(topCenter.x + 4.2, liftY + 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  } else {
    // Non-selected prism subtle vertex dots
    ctx.save();
    ctx.fillStyle = innerColor;
    ctx.shadowColor = outerColor;
    ctx.shadowBlur = 8;
    for (const pt of top) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

const OTHER_LANDS_MINT_OPACITY = 0.25;
// Keep occupied land boundaries crisp & unmistakable while minting so users clearly see
// every existing land footprint they cannot overlap, even while interior fills stay dimmed.
const MINT_OCCUPIED_BOUNDARY_OPACITY = 0.72;

export default function MapView3D({
  sculptures = [],
  parcels = [],
  draftParcels = [],
  user = null,
  ownedParcelIds = [],
  selectedDraftId = '',
  drawMode = false,
  mintLandMode = false,
  viewMode = 'isometric',
  autoSwitchedHint = false,
  userLocation = null,
  focusArea: _focusArea = false,
  selectedSculptureId = '',
  selectedParcelId = '',
  shareHighlightParcelId = '',
  initialView = null,
  config = null,
  onViewportChange = null,
  onSelectSculpture = null,
  onEditSculpture = null,
  onDeleteSculpture = null,
  onCopySculptureLink = null,
  onApprovePendingPreview = null,
  onRejectPendingPreview = null,
  pendingActionBusyId = '',
  pendingActionBusyType = '',
  pendingActionSlowId = '',
  onSelectParcel = null,
  onOpenLandPreview = null,
  onToggleDrawMode = null,
  onAddDraftRectangle = null,
  onSelectDraft = null,
  onUpdateDraft = null,
  onDraftGestureStart = null,
  onDraftGestureEnd = null,
  onAdd3DItemForParcel = null,
  onTitleParcel = null,
  onCopyParcelShareLink = null,
  onNavigateParcel = null,
  onNavigateSculpture = null,
  focusTarget = null,
  onViewModeChange = null,
  onDismissAuto3dHint = null,
  showCameraSnapshotBtn = false,
  cameraSnapshotCount = 0,
  onOpenCameraSnapshots = null,
  renderPaused = false,
  onActive3DLandsChange = null,
  homeResetTrigger = 0
}) {
  const stageRef = useRef(null);
  const mapContainerRef = useRef(null);
  const mapHostRef = useRef(null);
  const wireCanvasRef = useRef(null);
  const floatingPinsLayerRef = useRef(null);
  const floatingPinMapRef = useRef(new Map());
  const floatingArtworkLayerRef = useRef(null);
  const floatingArtworkMapRef = useRef(new Map());
  const searchBoxRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const ownedMarkersRef = useRef([]);
  const searchPinMarkerRef = useRef(null);
  const styleReadyRef = useRef(false);
  const fallbackAppliedRef = useRef(false);
  const initialViewModeRef = useRef(viewMode);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const firstViewModeSyncRef = useRef(true);

  const initPitchVal = viewMode === 'isometric' ? 52 : viewMode === '3d' ? 56 : 0;
  const initBearingVal = viewMode === 'isometric' ? -45 : viewMode === '3d' ? -35 : 0;
  const [pitchDeg, setPitchDeg] = useState(initPitchVal);
  const [bearingDeg, setBearingDeg] = useState(initBearingVal);
  // 3D buildings & terrain are enabled automatically in 3D/isometric; 3D buildings turn off in 2D
  const showBuildings = viewMode !== '2d';
  const showTerrain = true;
  const { mapTheme, isDarkMap, toggleMapTheme } = useMapTheme();
  const mapThemeRef = useRef(mapTheme);
  const appliedMapThemeRef = useRef(mapTheme);
  useEffect(() => {
    mapThemeRef.current = mapTheme;
  }, [mapTheme]);

  // Interactive hover, hold-to-draw, & gizmo cursor state
  const [hoveredDraftId, setHoveredDraftId] = useState('');
  const [firstLandTipSeen, setFirstLandTipSeen] = useState(() => hasSeenFirstLandDrawTip());
  const firstLandTipSeenRef = useRef(firstLandTipSeen);
  firstLandTipSeenRef.current = firstLandTipSeen;
  const [mouseDrawHoverSeen, setMouseDrawHoverSeen] = useState(false);
  const mouseDrawHoverSeenRef = useRef(mouseDrawHoverSeen);
  mouseDrawHoverSeenRef.current = mouseDrawHoverSeen;
  const dismissFirstLandDrawTip = useCallback(() => {
    markFirstLandDrawTipSeen();
    firstLandTipSeenRef.current = true;
    setFirstLandTipSeen(true);
  }, []);
  const [activeHandle, setActiveHandle] = useState('');
  const [hoveredModelTooltip, setHoveredModelTooltip] = useState(null);
  const hoveredModelIdRef = useRef('');
  const renderedModelHitBoxesRef = useRef([]);
  const visibleArtworkLabelIdsRef = useRef(new Set());
  const [gizmoCursor, setGizmoCursor] = useState('');
  const [gizmoHint, setGizmoHint] = useState('');
  const [holdDrawActive, setHoldDrawActive] = useState(false);
  const draftCanvasDragMode = 'orbit';
  const [rendered3dSculptureCount, setRendered3dSculptureCount] = useState(0);
  const [loadedThree3dCount, setLoadedThree3dCount] = useState(0);
  const [threeLoadingCount, setThreeLoadingCount] = useState(0);
  const [active3dLandIds, setActive3dLandIds] = useState([]);
  const [active3dLandsZoomedOut, setActive3dLandsZoomedOut] = useState(false);
  const active3dLandIdsRef = useRef(new Set());
  const active3dLandsZoomedOutRef = useRef(false);
  const hasActive3dLandGateRef = useRef(false);
  const renderPausedRef = useRef(Boolean(renderPaused));
  const onActive3DLandsChangeRef = useRef(onActive3DLandsChange);
  const [edgeTags, setEdgeTags] = useState([]);
  const [edgeStageDims, setEdgeStageDims] = useState({ width: 0, height: 0 });
  const [qrPopupParcel, setQrPopupParcel] = useState(null);
  const edgeTagsSigRef = useRef('');
  const mapHudRectsCacheRef = useRef({ w: 0, h: 0, ts: 0, rects: [] });
  const threeLayerRef = useRef(null);
  const lastVisibleParcelIdsSigRef = useRef('');
  const { unitSystem } = useMeasurementUnits(userLocation);
  const unitSystemRef = useRef(unitSystem);
  useEffect(() => {
    unitSystemRef.current = unitSystem;
  }, [unitSystem]);

  // Dynamic Location Search state (cities, states, counties, intersections, businesses, landmarks, addresses, coords, parcels)
  const [activeRegion, setActiveRegion] = useState(() => readInitialRegionDeepLink());
  const [regionLinkCopied, setRegionLinkCopied] = useState(false);
  const [regionListExpanded, setRegionListExpanded] = useState(true);
  const [mapInstanceSeq, setMapInstanceSeq] = useState(0);
  const initialRegionAutoFittedRef = useRef(false);
  const initialRegionParcelRefitDoneRef = useRef(false);
  const [searchQuery, setSearchQuery] = useState(() => readInitialRegionDeepLink()?.name || '');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeSearchIdx, setActiveSearchIdx] = useState(-1);
  const [liveCamera, setLiveCamera] = useState({ lat: null, lng: null, zoom: null });
  const [isGizmoDragging, setIsGizmoDragging] = useState(false);
  const [drawStage, setDrawStage] = useState('idle'); // 'idle' | 'edge' | 'sweep'
  const [spacePanActive, setSpacePanActive] = useState(false);
  const isGizmoDraggingRef = useRef(false);
  isGizmoDraggingRef.current = isGizmoDragging;
  const searchSeqRef = useRef(0);
  const skipNextAutoSearchRef = useRef(Boolean(readInitialRegionDeepLink()));
  const pendingFocusTargetRef = useRef(null);
  const parcelFloorFadeRef = useRef(new Map());
  const parcelFloorMintLitRef = useRef(new Map());
  const lastDraftAutoFitRef = useRef({ id: '', width: 0, depth: 0, height: 0, baseAlt: 0 });
  const appliedDraftPaddingRef = useRef(false);

  // Latest props kept in refs for synchronous MapLibre event handlers & 60fps Canvas2D rendering
  const sculpturesRef = useRef(sculptures);
  sculpturesRef.current = sculptures;
  const selectedSculptureIdRef = useRef(selectedSculptureId);
  selectedSculptureIdRef.current = selectedSculptureId;
  const selectedParcelIdRef = useRef(selectedParcelId);
  selectedParcelIdRef.current = selectedParcelId;
  const parcelsRef = useRef(parcels);
  parcelsRef.current = parcels;
  const draftsRef = useRef(draftParcels);
  draftsRef.current = draftParcels;
  const selectedDraftIdRef = useRef(selectedDraftId);
  selectedDraftIdRef.current = selectedDraftId;
  const hoveredDraftIdRef = useRef(hoveredDraftId);
  hoveredDraftIdRef.current = hoveredDraftId;
  const activeHandleRef = useRef(activeHandle);
  activeHandleRef.current = activeHandle;
  const drawModeRef = useRef(drawMode);
  drawModeRef.current = drawMode;
  const isMintLandView = Boolean(mintLandMode || drawMode);
  const isMintLandViewRef = useRef(isMintLandView);
  isMintLandViewRef.current = isMintLandView;
  const effectiveSelectedParcelId = resolveEffectiveSelectedParcelId({
    selectedParcelId,
    selectedDraftId
  });
  const hasSelectedMintLitLand = Boolean(
    isMintLandView && !drawMode && !isGizmoDragging && effectiveSelectedParcelId
  );
  const showBuildingsRef = useRef(showBuildings);
  const showTerrainRef = useRef(showTerrain);
  const onSelectSculptureRef = useRef(onSelectSculpture);
  const onEditSculptureRef = useRef(onEditSculpture);
  const onDeleteSculptureRef = useRef(onDeleteSculpture);
  const onCopySculptureLinkRef = useRef(onCopySculptureLink);
  const onApprovePendingPreviewRef = useRef(onApprovePendingPreview);
  const onRejectPendingPreviewRef = useRef(onRejectPendingPreview);
  const pendingActionStateRef = useRef({
    busyId: pendingActionBusyId,
    busyType: pendingActionBusyType,
    slowId: pendingActionSlowId
  });
  const onSelectParcelRef = useRef(onSelectParcel);
  const onOpenLandPreviewRef = useRef(onOpenLandPreview);
  const onNavigateParcelRef = useRef(onNavigateParcel);
  const onNavigateSculptureRef = useRef(onNavigateSculpture);
  const onSelectDraftRef = useRef(onSelectDraft);
  const onAddDraftRef = useRef(onAddDraftRectangle);
  const onUpdateDraftRef = useRef(onUpdateDraft);
  const onDraftGestureStartRef = useRef(onDraftGestureStart);
  const onDraftGestureEndRef = useRef(onDraftGestureEnd);
  const onAdd3DItemForParcelRef = useRef(onAdd3DItemForParcel);
  const onTitleParcelRef = useRef(onTitleParcel);
  const onCopyParcelShareLinkRef = useRef(onCopyParcelShareLink);
  const onViewportChangeRef = useRef(onViewportChange);
  const onViewModeChangeRef = useRef(onViewModeChange);
  const initialViewRef = useRef(initialView);
  const userLocationRef = useRef(userLocation);
  const userAdjustedRef = useRef(
    Boolean(
      initialView &&
        Number.isFinite(Number(initialView.lat)) &&
        Number.isFinite(Number(initialView.lng)) &&
        Number.isFinite(Number(initialView.zoom))
    )
  );
  const userMovePendingRef = useRef(false);
  const dragStartRef = useRef(null);
  const edgePreviewRef = useRef(null);
  const sweepDrawRef = useRef(null);
  const suppressNextPointerUpRef = useRef(false);
  const dragPreviewRef = useRef(null);
  const hoverDrawPreviewRef = useRef(null);
  const lastPointerPosRef = useRef(null);
  const resolveWheelTargetRef = useRef(null);
  const holdDrawRef = useRef(null);
  const pendingSculptureClickRef = useRef(null);
  const pendingParcelClickRef = useRef(null);
  const gizmoDragRef = useRef(null);
  const orbitDragRef = useRef(null);
  const finishGizmoDragRef = useRef(null);
  const finishOrbitDragRef = useRef(null);
  const shiftPanActiveRef = useRef(false);
  const draftCanvasDragModeRef = useRef('orbit');
  const jumpToSearchResultRef = useRef(null);

  useEffect(() => {
    sculpturesRef.current = sculptures;
  }, [sculptures]);
  useEffect(() => {
    selectedSculptureIdRef.current = selectedSculptureId;
  }, [selectedSculptureId]);
  useEffect(() => {
    selectedParcelIdRef.current = selectedParcelId;
  }, [selectedParcelId]);
  useEffect(() => {
    parcelsRef.current = parcels;
  }, [parcels]);
  useEffect(() => {
    draftsRef.current = draftParcels;
  }, [draftParcels]);
  useEffect(() => {
    selectedDraftIdRef.current = selectedDraftId;
  }, [selectedDraftId]);
  useEffect(() => {
    hoveredDraftIdRef.current = hoveredDraftId;
  }, [hoveredDraftId]);
  useEffect(() => {
    activeHandleRef.current = activeHandle;
  }, [activeHandle]);
  useEffect(() => {
    drawModeRef.current = drawMode;
  }, [drawMode]);
  useEffect(() => {
    showBuildingsRef.current = showBuildings;
  }, [showBuildings]);
  useEffect(() => {
    showTerrainRef.current = showTerrain;
  }, [showTerrain]);
  useEffect(() => {
    onSelectSculptureRef.current = onSelectSculpture;
  }, [onSelectSculpture]);
  useEffect(() => {
    onEditSculptureRef.current = onEditSculpture;
  }, [onEditSculpture]);
  useEffect(() => {
    onDeleteSculptureRef.current = onDeleteSculpture;
  }, [onDeleteSculpture]);
  useEffect(() => {
    onCopySculptureLinkRef.current = onCopySculptureLink;
  }, [onCopySculptureLink]);
  useEffect(() => {
    onApprovePendingPreviewRef.current = onApprovePendingPreview;
  }, [onApprovePendingPreview]);
  useEffect(() => {
    onRejectPendingPreviewRef.current = onRejectPendingPreview;
  }, [onRejectPendingPreview]);
  const hasPendingQuickActions = Boolean(
    typeof onApprovePendingPreview === 'function' || typeof onRejectPendingPreview === 'function'
  );
  useEffect(() => {
    pendingActionStateRef.current = {
      busyId: pendingActionBusyId,
      busyType: pendingActionBusyType,
      slowId: pendingActionSlowId
    };
  }, [pendingActionBusyId, pendingActionBusyType, pendingActionSlowId]);
  useEffect(() => {
    onSelectParcelRef.current = onSelectParcel;
  }, [onSelectParcel]);
  useEffect(() => {
    onOpenLandPreviewRef.current = onOpenLandPreview;
  }, [onOpenLandPreview]);
  useEffect(() => {
    onNavigateParcelRef.current = onNavigateParcel;
  }, [onNavigateParcel]);
  useEffect(() => {
    onNavigateSculptureRef.current = onNavigateSculpture;
  }, [onNavigateSculpture]);
  useEffect(() => {
    onSelectDraftRef.current = onSelectDraft;
  }, [onSelectDraft]);
  useEffect(() => {
    onAddDraftRef.current = onAddDraftRectangle;
  }, [onAddDraftRectangle]);
  useEffect(() => {
    onUpdateDraftRef.current = onUpdateDraft;
  }, [onUpdateDraft]);
  useEffect(() => {
    onDraftGestureStartRef.current = onDraftGestureStart;
  }, [onDraftGestureStart]);
  useEffect(() => {
    onDraftGestureEndRef.current = onDraftGestureEnd;
  }, [onDraftGestureEnd]);
  useEffect(() => {
    onAdd3DItemForParcelRef.current = onAdd3DItemForParcel;
  }, [onAdd3DItemForParcel]);
  useEffect(() => {
    onTitleParcelRef.current = onTitleParcel;
  }, [onTitleParcel]);
  useEffect(() => {
    onCopyParcelShareLinkRef.current = onCopyParcelShareLink;
  }, [onCopyParcelShareLink]);
  useEffect(() => {
    if (!focusTarget || !isRealGeoCoord(focusTarget.lat, focusTarget.lng)) {
      return;
    }
    if (focusTarget.parcelId || focusTarget.sculptureId) {
      setActiveRegion(null);
      setRegionLinkCopied(false);
      syncRegionUrlParams(null);
      searchPinMarkerRef.current?.remove();
      searchPinMarkerRef.current = null;
    }
    const map = mapRef.current;
    const hostCanvas = map?.getCanvas?.();
    const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
    const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
    const focusPadding = computeDesktopMapFocusPadding({
      viewportWidth: vw,
      viewportHeight: vh,
      activeRegionCardOpen: false
    });
    let targetLat = Number(focusTarget.lat);
    let targetLng = Number(focusTarget.lng);
    let targetZoom = Number(focusTarget.zoom || 17.8);
    let targetPitch = Number.isFinite(Number(focusTarget.pitch))
      ? Number(focusTarget.pitch)
      : undefined;
    let targetBearing = Number.isFinite(Number(focusTarget.bearing))
      ? Number(focusTarget.bearing)
      : undefined;

    if (!focusTarget.sculptureId && (focusTarget.volume || focusTarget.parcelId)) {
      const pidUpper = String(focusTarget.parcelId || '').trim().toUpperCase();
      const matchedParcel = pidUpper
        ? (parcelsRef.current || []).find(
            (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
          ) || null
        : null;
      const vol = focusTarget.volume || (matchedParcel ? resolveParcelVolume(matchedParcel) : null);
      if (vol) {
        const liveFit = computeIsometricCameraFit(vol, {
          viewportWidth: vw,
          viewportHeight: vh,
          viewMode: viewModeRef.current === '2d' ? 'topdown' : 'isometric',
          topInsetPx: focusPadding.top + 12,
          bottomInsetPx: focusPadding.bottom + 8
        });
        if (liveFit && Number.isFinite(liveFit.zoom)) {
          targetLat = liveFit.center?.[1] ?? targetLat;
          targetLng = liveFit.center?.[0] ?? targetLng;
          targetZoom = Math.min(targetZoom, liveFit.zoom);
          if (viewModeRef.current === '2d') {
            targetPitch = 0;
            targetBearing = 0;
          } else {
            if (targetPitch === undefined) targetPitch = liveFit.pitch;
            if (targetBearing === undefined) targetBearing = liveFit.bearing;
          }
        }
      }
    }

    userAdjustedRef.current = true;
    appliedDraftPaddingRef.current = false;
    const camOpts = {
      center: [targetLng, targetLat],
      zoom: targetZoom,
      padding: focusPadding,
      ...(targetPitch !== undefined ? { pitch: targetPitch } : {}),
      ...(targetBearing !== undefined ? { bearing: targetBearing } : {})
    };
    if (!map) {
      pendingFocusTargetRef.current = camOpts;
      return;
    }
    pendingFocusTargetRef.current = null;
    if (focusTarget.instant) {
      map.jumpTo(camOpts);
    } else {
      map.flyTo({
        ...camOpts,
        duration: 550
      });
    }
  }, [focusTarget]);
  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);
  useEffect(() => {
    onViewModeChangeRef.current = onViewModeChange;
  }, [onViewModeChange]);
  useEffect(() => {
    onActive3DLandsChangeRef.current = onActive3DLandsChange;
  }, [onActive3DLandsChange]);

  const drawWireframes = useCallback(() => {
    if (renderPausedRef.current) return;
    const map = mapRef.current;
    const canvas = wireCanvasRef.current;
    if (!map || !canvas) return;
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

    // PASS 1: Draw all 3D wireframes & gizmos first so floating labels ALWAYS sit strictly on top
    const parcelGeomMap = new Map();
    const pendingFloatingLabels = [];

    // 1) Existing owned parcels -> depth-sorted back-to-front so nearer lands draw cleanly ahead of farther ones
    const mapPitch = Number(map.getPitch?.() || 0);
    const mapZoom = Number(map.getZoom?.() ?? 16);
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
    const selectedPidUpper = resolveEffectiveSelectedParcelId({
      selectedParcelId: selectedParcelIdRef.current,
      selectedDraftId: selectedDraftIdRef.current
    });
    let selectedParcelCoords = null;
    let selectedParcelScreenPt = null;
    if (selectedPidUpper) {
      const selParcel = (parcelsRef.current || []).find(
        (item) => String(item?.parcelId || '').toUpperCase() === selectedPidUpper
      );
      const selVol =
        selParcel?.volume ||
        (selParcel?.bounds
          ? buildDefaultVolumeFromBounds(selParcel.bounds, selParcel.parcelId, selParcel.geohash)
          : null);
      const selLat = Number(selVol?.centerLat ?? selParcel?.centerLat);
      const selLng = Number(selVol?.centerLng ?? selParcel?.centerLng);
      if (Number.isFinite(selLat) && Number.isFinite(selLng)) {
        selectedParcelCoords = { lat: selLat, lng: selLng };
        if (mapPitch >= 2) {
          selectedParcelScreenPt = projectLngLatAltToScreen(map, maplibregl, selLng, selLat, 0);
        }
      }
    }
    const fadeFocusOrigin =
      mapPitch >= 2
        ? resolveMapFadeFocusOrigin({
            userLocation: userCoords,
            userScreenPt,
            selectedParcelCoords,
            selectedParcelScreenPt,
            mapCenter: mapCenterCoords,
            foregroundGroundPoint,
            viewportWidth: w,
            viewportHeight: h
          })
        : null;
    const focusAnchorPt =
      mapPitch >= 2 && fadeFocusOrigin
        ? projectLngLatAltToScreen(map, maplibregl, fadeFocusOrigin.lng, fadeFocusOrigin.lat, 0)
        : mapPitch >= 2 && mapCenterCoords
        ? projectLngLatAltToScreen(map, maplibregl, mapCenterCoords.lng, mapCenterCoords.lat, 0)
        : null;
    const focusDepth =
      focusAnchorPt && focusAnchorPt.visible && Number(focusAnchorPt.depth) > 0
        ? Number(focusAnchorPt.depth)
        : 0;

    // Resolve the closest-N rendered 3D models BEFORE Pass 1 so any visible land hosting an
    // actively rendered 3D model NEVER fades its boundary or land label to zero.
    const layerClosestIds = threeLayerRef.current?.getClosestSculptureIds?.() || [];
    let closest5IdSet = new Set(layerClosestIds.map((id) => String(id)));
    if (closest5IdSet.size === 0 && mapCenterCoords) {
      closest5IdSet = selectClosestRenderedSculptures({
        sculptures: sculpturesRef.current || [],
        parcels: parcelsRef.current || [],
        viewCenterLat: mapCenterCoords.lat,
        viewCenterLng: mapCenterCoords.lng,
        selectedParcelId: selectedParcelIdRef.current || '',
        selectedSculptureId: selectedSculptureIdRef.current || '',
        minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
      }).closestSculptureIds;
    }
    const closest5ParcelIds = new Set();
    if (closest5IdSet.size > 0) {
      for (const sc of sculpturesRef.current || []) {
        if (!sc?.id || sc.hidden) continue;
        if (!closest5IdSet.has(String(sc.id))) continue;
        const spid = String(sc.parcelId || '').trim().toUpperCase();
        if (spid) closest5ParcelIds.add(spid);
      }
    }

    const projectedParcels = [];
    const clippedExistingParcels = [];
    const parcelFadeMap = new Map();
    const culledParcelsForFade = [];
    const visibleOnScreenParcelIds = [];
    const prefetchOnScreenParcelIds = [];
    const shownOnScreenParcelIds = new Set();
    for (const p of parcelsRef.current || []) {
      const vol =
        p?.volume ||
        (p?.bounds ? buildDefaultVolumeFromBounds(p.bounds, p.parcelId, p.geohash) : null);
      if (!vol) continue;
      const pidRaw = String(p?.parcelId || '');
      const pidUpper = pidRaw.toUpperCase();
      const isSelectedParcel = Boolean(selectedPidUpper && pidUpper === selectedPidUpper);
      const hasRenderedModel = Boolean(pidUpper && closest5ParcelIds.has(pidUpper));
      let distanceMeters = null;
      if (
        fadeFocusOrigin &&
        Number.isFinite(Number(vol.centerLat)) &&
        Number.isFinite(Number(vol.centerLng))
      ) {
        const rawDist = haversineMeters(
          fadeFocusOrigin.lat,
          fadeFocusOrigin.lng,
          Number(vol.centerLat),
          Number(vol.centerLng)
        );
        const halfFootprint =
          Math.min(Number(vol.widthMeters || 0), Number(vol.depthMeters || 0)) * 0.5;
        distanceMeters = Math.max(0, rawDist - (Number.isFinite(halfFootprint) ? halfFootprint : 0));
      }
      const overviewScale = computeOverviewVisualScale({
        zoom: mapZoom,
        latitude: vol.centerLat,
        footprintMeters: Math.max(Number(vol.widthMeters || 14), Number(vol.depthMeters || 14))
      });
      const renderVol = scaleVolumeForOverview(vol, overviewScale);
      const geom = computePrismScreenGeometry(map, maplibregl, renderVol);
      if (!geom) {
        const shouldTryClipped = Boolean(
          isMintLandViewRef.current || isSelectedParcel || hasRenderedModel
        );
        const clipped = shouldTryClipped
          ? projectClippedPrismEdges(map, maplibregl, renderVol)
          : null;
        if (clipped && clipped.edges?.length > 0) {
          const theme = resolveLandColorTheme(p, { isSelected: isSelectedParcel });
          if (pidUpper) visibleOnScreenParcelIds.push(pidUpper);
          clippedExistingParcels.push({
            pid: pidUpper,
            pidRaw,
            vol,
            renderVol,
            overviewScale,
            clipped,
            outerColor: theme.outerColor,
            innerColor: theme.innerColor,
            isSelectedParcel,
            hasRenderedModel
          });
          continue;
        }
        if (mapPitch >= 2 && pidRaw) {
          const culledFade = compute3DLandDistanceFade({
            avgDepth: 0,
            focusDepth,
            pitchDeg: mapPitch,
            distanceMeters,
            blockFullMeters: zoomFadeBounds.blockFullMeters,
            blockFadeEndMeters: zoomFadeBounds.blockFadeEndMeters,
            isSelected: isSelectedParcel
          });
          const culledAlpha = isMintLandViewRef.current
            ? 1
            : hasRenderedModel
              ? Math.max(culledFade.landAlpha, 0.92)
              : distanceMeters !== null
                ? culledFade.landAlpha
                : isSelectedParcel
                  ? 1
                  : 0;
          if (pidUpper) parcelFadeMap.set(pidUpper, culledAlpha);
          culledParcelsForFade.push({ pidRaw, pidUpper, alpha: culledAlpha });
        }
        continue;
      }
      const theme = resolveLandColorTheme(p, { isSelected: isSelectedParcel });
      const outerColor = theme.outerColor;
      const innerColor = theme.innerColor;
      const sb = geom.screenBounds;
      const screenCenterX = sb ? (sb.minX + sb.maxX) * 0.5 : geom.topCenter?.x;
      const screenCenterY = sb ? (sb.minY + sb.maxY) * 0.5 : geom.topCenter?.y;
      const isInViewport = Boolean(
        sb && sb.maxX >= 0 && sb.minX <= w && sb.maxY >= 0 && sb.minY <= h
      );
      if (isInViewport && pidUpper) {
        visibleOnScreenParcelIds.push(pidUpper);
      } else if (
        pidUpper &&
        sb &&
        sb.maxX >= -DESKTOP_MAP_PREFETCH_PADDING_PX &&
        sb.minX <= w + DESKTOP_MAP_PREFETCH_PADDING_PX &&
        sb.maxY >= -DESKTOP_MAP_PREFETCH_PADDING_PX &&
        sb.minY <= h + DESKTOP_MAP_PREFETCH_PADDING_PX
      ) {
        prefetchOnScreenParcelIds.push(pidUpper);
      }
      const rawDistFade = compute3DLandDistanceFade({
        avgDepth: geom.avgDepth,
        focusDepth,
        pitchDeg: mapPitch,
        distanceMeters,
        screenCenterX,
        screenCenterY,
        viewportWidth: w,
        viewportHeight: h,
        blockFullMeters: zoomFadeBounds.blockFullMeters,
        blockFadeEndMeters: zoomFadeBounds.blockFadeEndMeters,
        isSelected: isSelectedParcel
      });
      const distFade = resolveVisibleParcelFadeOverride({
        rawDistFade,
        isInViewport,
        isMintLandView: isMintLandViewRef.current,
        hasRenderedModel,
        mapZoom
      });
      projectedParcels.push({
        pid: pidUpper,
        pidRaw,
        vol,
        renderVol,
        overviewScale,
        geom,
        outerColor,
        innerColor,
        isSelectedParcel,
        hasRenderedModel,
        isInViewport,
        distFade
      });
    }
    if (threeLayerRef.current && mapCenterCoords) {
      const visibleSig = `${visibleOnScreenParcelIds.slice().sort().join(',')}|${prefetchOnScreenParcelIds.slice().sort().join(',')}`;
      if (visibleSig !== lastVisibleParcelIdsSigRef.current) {
        lastVisibleParcelIdsSigRef.current = visibleSig;
        threeLayerRef.current.setViewport?.({
          lat: mapCenterCoords.lat,
          lng: mapCenterCoords.lng,
          zoom: mapZoom,
          visibleParcelIds: visibleOnScreenParcelIds,
          prefetchParcelIds: prefetchOnScreenParcelIds
        });
      }
    }
    const otherLandAlpha = isMintLandViewRef.current ? OTHER_LANDS_MINT_OPACITY : 1;
    const isSoloInView = visibleOnScreenParcelIds.length === 1;
    const hasActiveDrafts = (draftsRef.current || []).length > 0;
    const litMintParcelIds = new Set();
    projectedParcels.sort((a, b) => (b.geom.avgDepth || 0) - (a.geom.avgDepth || 0));
    const canSetFeatureState =
      Boolean(styleReadyRef.current) &&
      typeof map.setFeatureState === 'function' &&
      Boolean(map.getSource?.('owned-lands'));
    const projectedPidSet = new Set();
    const buildingOccluders =
      showBuildingsRef.current && mapPitch >= 2
        ? collectProjectedBuildingOccluders(map, maplibregl, {
            showBuildings: true,
            viewportWidth: w,
            viewportHeight: h
          })
        : [];
    ctx.save();
    ctx.globalAlpha = otherLandAlpha;
    for (const item of projectedParcels) {
      const isSoloLitParcel = Boolean(
        isSoloInView &&
          item.isInViewport &&
          !drawModeRef.current &&
          !isGizmoDraggingRef.current &&
          !hasActiveDrafts
      );
      const isLitHeroParcel = Boolean(item.isSelectedParcel || isSoloLitParcel);
      const mintHighlight = resolveMintViewLandHighlight({
        isMintLandView: isMintLandViewRef.current,
        drawMode: drawModeRef.current,
        isDraftInteracting: isGizmoDraggingRef.current,
        hasActiveDrafts,
        isSelectedParcel: item.isSelectedParcel,
        isSoloInView: isSoloInView && item.isInViewport,
        dimOpacity: OTHER_LANDS_MINT_OPACITY
      });
      if (isMintLandViewRef.current && mintHighlight.isLit && item.pid) {
        litMintParcelIds.add(item.pid);
      }
      const landFadeAlpha = isLitHeroParcel ? 1 : item.distFade?.landAlpha ?? 1;
      const isMintLitFlag = isLitHeroParcel || (isMintLandViewRef.current && mintHighlight.isLit) ? 1 : 0;
      if (item.pid) parcelFadeMap.set(item.pid, landFadeAlpha);
      if (item.pidRaw) projectedPidSet.add(item.pidRaw);
      if (canSetFeatureState && item.pidRaw) {
        const prevFade = parcelFloorFadeRef.current.get(item.pidRaw);
        const prevMintLit = parcelFloorMintLitRef.current.get(item.pidRaw);
        if (
          prevFade === undefined ||
          Math.abs(prevFade - landFadeAlpha) >= 0.015 ||
          prevMintLit !== isMintLitFlag
        ) {
          parcelFloorFadeRef.current.set(item.pidRaw, landFadeAlpha);
          parcelFloorMintLitRef.current.set(item.pidRaw, isMintLitFlag);
          try {
            map.setFeatureState({ source: 'owned-lands', id: item.pidRaw }, { fadeAlpha: landFadeAlpha, isMintLit: isMintLitFlag });
          } catch {
            // ignore while style/source reloads
          }
        }
      }
      const isElevated = Number(item.vol?.baseAltitudeM || 0) > 0.25;
      const isOverviewBoosted = (item.overviewScale || 1) > 1.05;
      const isMintOccupiedOutline = Boolean(isMintLandViewRef.current && !isLitHeroParcel);
      if (
        (mapPitch >= 2 || isElevated || isOverviewBoosted || isMintOccupiedOutline) &&
        landFadeAlpha > DEFAULT_3D_DISTANCE_FADE.minVisibleLandAlpha
      ) {
        if (item.isInViewport && item.pid) {
          shownOnScreenParcelIds.add(item.pid);
        }
        ctx.globalAlpha = isMintOccupiedOutline
          ? Math.max(mintHighlight.opacity, MINT_OCCUPIED_BOUNDARY_OPACITY) * landFadeAlpha
          : mintHighlight.opacity * landFadeAlpha;
        drawGlowingPrism(ctx, item.geom, {
          outerColor: isLitHeroParcel ? '#ffd166' : item.outerColor,
          innerColor: isLitHeroParcel ? '#fff7d6' : item.innerColor,
          lineWidth: isLitHeroParcel ? 2.8 : isMintOccupiedOutline ? 2.0 : 1.8,
          glowBlur: (isLitHeroParcel ? 22 : isMintOccupiedOutline ? 11 : 10) * landFadeAlpha,
          includeBottomEdges:
            isLitHeroParcel || isElevated || isOverviewBoosted || isMintOccupiedOutline,
          litHighlight: isLitHeroParcel,
          farAlphaOverride: isMintOccupiedOutline ? 0.56 : null,
          fadeClosestVerticalEdge: !isMintOccupiedOutline,
          viewportWidth: w,
          viewportHeight: h,
          ...(isMintOccupiedOutline
            ? { fadeNearWhenUncontained: false }
            : { fadeNearWhenUncontained: true }),
          buildingOccluders: isMintOccupiedOutline ? null : buildingOccluders
        });
      }
      if (item.pid) {
        parcelGeomMap.set(item.pid, {
          vol: item.vol,
          renderVol: item.renderVol,
          overviewScale: item.overviewScale,
          geom: item.geom,
          outerColor: isLitHeroParcel ? '#ffd166' : item.outerColor,
          innerColor: isLitHeroParcel ? '#fff7d6' : item.innerColor,
          distFade: isLitHeroParcel
            ? { ...(item.distFade || {}), landAlpha: 1, labelAlpha: 1, labelScale: 1, isFocused: true }
            : item.distFade,
          isLitHeroParcel,
          hasRenderedModel: item.hasRenderedModel,
          isMintLit: Boolean(isMintLandViewRef.current && mintHighlight.isLit)
        });
      }
    }
    // Render near-plane clipped existing land boundaries when corners pass behind the camera
    // (critical in Mint Land mode and for parcels with visible rendered models so boundaries never vanish).
    for (const item of clippedExistingParcels) {
      const mintHighlight = resolveMintViewLandHighlight({
        isMintLandView: isMintLandViewRef.current,
        drawMode: drawModeRef.current,
        isDraftInteracting: isGizmoDraggingRef.current,
        hasActiveDrafts,
        isSelectedParcel: item.isSelectedParcel,
        isSoloInView: isSoloInView,
        dimOpacity: OTHER_LANDS_MINT_OPACITY
      });
      const isLitHeroParcel = Boolean(item.isSelectedParcel);
      if (isMintLandViewRef.current && mintHighlight.isLit && item.pid) {
        litMintParcelIds.add(item.pid);
      }
      const isMintLitFlag = isLitHeroParcel || (isMintLandViewRef.current && mintHighlight.isLit) ? 1 : 0;
      if (item.pid) {
        parcelFadeMap.set(item.pid, 1);
        shownOnScreenParcelIds.add(item.pid);
      }
      if (item.pidRaw) {
        projectedPidSet.add(item.pidRaw);
        if (canSetFeatureState) {
          const prevFade = parcelFloorFadeRef.current.get(item.pidRaw);
          const prevMintLit = parcelFloorMintLitRef.current.get(item.pidRaw);
          if (prevFade === undefined || Math.abs(prevFade - 1) >= 0.015 || prevMintLit !== isMintLitFlag) {
            parcelFloorFadeRef.current.set(item.pidRaw, 1);
            parcelFloorMintLitRef.current.set(item.pidRaw, isMintLitFlag);
            try {
              map.setFeatureState(
                { source: 'owned-lands', id: item.pidRaw },
                { fadeAlpha: 1, isMintLit: isMintLitFlag }
              );
            } catch {
              // ignore while style/source reloads
            }
          }
        }
      }
      const isMintOccupiedOutline = Boolean(isMintLandViewRef.current && !isLitHeroParcel);
      ctx.globalAlpha = isLitHeroParcel
        ? 1
        : isMintOccupiedOutline
          ? Math.max(mintHighlight.opacity, MINT_OCCUPIED_BOUNDARY_OPACITY)
          : 0.92;
      drawClippedDraftWireframe(ctx, item.clipped, {
        outerColor: isLitHeroParcel ? '#ffd166' : item.outerColor,
        innerColor: isLitHeroParcel ? '#fff7d6' : item.innerColor,
        lineWidth: isLitHeroParcel ? 2.6 : 2.0,
        glowBlur: isLitHeroParcel ? 18 : 11
      });
      if (item.pid && item.clipped?.labelAnchor) {
        parcelGeomMap.set(item.pid, {
          vol: item.vol,
          renderVol: item.renderVol,
          overviewScale: item.overviewScale,
          geom: null,
          clippedAnchor: item.clipped.labelAnchor,
          outerColor: isLitHeroParcel ? '#ffd166' : item.outerColor,
          innerColor: isLitHeroParcel ? '#fff7d6' : item.innerColor,
          distFade: { landAlpha: 1, labelAlpha: 0.95, labelScale: 0.96, labelBlurPx: 0, isFocused: true },
          isLitHeroParcel,
          hasRenderedModel: item.hasRenderedModel,
          isMintLit: Boolean(isMintLandViewRef.current && mintHighlight.isLit)
        });
      }
    }
    if (canSetFeatureState && mapPitch >= 2) {
      for (const culled of culledParcelsForFade) {
        if (culled.pidUpper) parcelFadeMap.set(culled.pidUpper, culled.alpha);
        const prevFade = parcelFloorFadeRef.current.get(culled.pidRaw);
        const prevMintLit = parcelFloorMintLitRef.current.get(culled.pidRaw);
        if (prevFade === undefined || Math.abs(prevFade - culled.alpha) >= 0.015 || prevMintLit !== 0) {
          parcelFloorFadeRef.current.set(culled.pidRaw, culled.alpha);
          parcelFloorMintLitRef.current.set(culled.pidRaw, 0);
          try {
            map.setFeatureState(
              { source: 'owned-lands', id: culled.pidRaw },
              { fadeAlpha: culled.alpha, isMintLit: 0 }
            );
          } catch {
            // ignore while style/source reloads
          }
        }
      }
    }
    if (canSetFeatureState && mapPitch < 2) {
      for (const [fid, prevFade] of parcelFloorFadeRef.current.entries()) {
        const isLit2d = selectedPidUpper && String(fid).toUpperCase() === selectedPidUpper ? 1 : 0;
        const prevMintLit = parcelFloorMintLitRef.current.get(fid);
        if (!projectedPidSet.has(fid) && (prevFade !== 1 || prevMintLit !== isLit2d)) {
          parcelFloorFadeRef.current.set(fid, 1);
          parcelFloorMintLitRef.current.set(fid, isLit2d);
          try {
            map.setFeatureState(
              { source: 'owned-lands', id: fid },
              { fadeAlpha: 1, isMintLit: isLit2d }
            );
          } catch {
            // ignore while style/source reloads
          }
        }
      }
    }
    if (isMintLandViewRef.current && selectedPidUpper && !drawModeRef.current && !isGizmoDraggingRef.current) {
      litMintParcelIds.add(selectedPidUpper);
    }
    const hasAnyMintLitLand = Boolean(isMintLandViewRef.current && litMintParcelIds.size > 0);
    if (mapContainerRef.current) {
      mapContainerRef.current.classList.toggle('has-mint-lit-land', hasAnyMintLitLand);
    }
    threeLayerRef.current?.setGlobalOpacity?.(otherLandAlpha, { litParcelIds: litMintParcelIds });
    ctx.restore();

    // 2) Considered draft parcels -> electric Cyber Cyan with interactive corner balls, edge bars & vertical rotate bars.
    // Unminted draft lines MUST stay bold, unoccluded, and visible until minted — even when an adjacent land
    // is minted/selected or when large draft corners pass behind the camera near-plane.
    let activeGizmoCoords = null;
    for (const d of draftsRef.current || []) {
      const isSelected = d.id === selectedDraftIdRef.current;
      const isHovered = d.id === hoveredDraftIdRef.current;
      const showGizmo = isSelected || isHovered;
      const hasError = Boolean(d?.hasOverlap || !d?.valid);
      const outerColor = hasError ? '#ff4d6d' : showGizmo ? '#00f5d4' : '#00bbf9';
      const innerColor = hasError ? '#ffd6de' : showGizmo ? '#eafffc' : '#cbeeff';
      const handleForThis = showGizmo ? activeHandleRef.current : '';
      const dimLabel = `${d.customName ? `${d.customName} · ` : ''}${formatDimensionTriple(
        d.widthMeters,
        d.depthMeters,
        d.heightMeters,
        unitSystemRef.current,
        { compact: true }
      )} · ${Math.round(d.rotationDeg || 0)}°`;

      const geom = computePrismScreenGeometry(map, maplibregl, d);
      if (!geom) {
        const clipped = projectClippedPrismEdges(map, maplibregl, d);
        if (!clipped) continue;
        drawClippedDraftWireframe(ctx, clipped, {
          outerColor,
          innerColor,
          lineWidth: showGizmo ? 2.6 : 2.2,
          glowBlur: showGizmo ? 18 : 13
        });
        if (clipped.labelAnchor) {
          pendingFloatingLabels.push({
            geom: {
              topCenter: clipped.labelAnchor,
              top: [clipped.labelAnchor],
              bottom: [clipped.labelAnchor]
            },
            label: dimLabel,
            outerColor,
            innerColor,
            liftPx: 18,
            minY: 16
          });
        }
        continue;
      }

      drawGlowingPrism(ctx, geom, {
        outerColor,
        innerColor,
        lineWidth: showGizmo ? 2.6 : 2.2,
        glowBlur: showGizmo ? 18 : 13,
        farAlphaOverride: showGizmo ? 0.68 : 0.62,
        fadeClosestVerticalEdge: false,
        fadeNearWhenUncontained: false,
        showGizmo,
        activeHandle: handleForThis,
        buildingOccluders: null
      });

      pendingFloatingLabels.push({
        geom,
        label: dimLabel,
        outerColor,
        innerColor,
        liftPx: showGizmo ? HEIGHT_HANDLE_LIFT_PX + 24 : 22,
        minY: 16
      });

      if (isSelected || (!activeGizmoCoords && isHovered)) {
        const edge0Mid = lerpPt(geom.bottom[0], geom.bottom[1], 0.5);
        const edge1Mid = lerpPt(geom.bottom[1], geom.bottom[2], 0.5);
        const topBar0Mid = lerpPt(geom.top[0], geom.top[1], 0.5);
        const topBar1Mid = lerpPt(geom.top[1], geom.top[2], 0.5);
        const vbar0Mid = lerpPt(geom.bottom[0], geom.top[0], 0.5);
        const vbar1Mid = lerpPt(geom.bottom[1], geom.top[1], 0.5);
        const baseCenter = {
          x: (geom.bottom[0].x + geom.bottom[1].x + geom.bottom[2].x + geom.bottom[3].x) / 4,
          y: (geom.bottom[0].y + geom.bottom[1].y + geom.bottom[2].y + geom.bottom[3].y) / 4
        };
        activeGizmoCoords = {
          id: d.id,
          corner0: [Math.round(geom.bottom[0].x), Math.round(geom.bottom[0].y)],
          corner1: [Math.round(geom.bottom[1].x), Math.round(geom.bottom[1].y)],
          edge0: [Math.round(edge0Mid.x), Math.round(edge0Mid.y)],
          edge1: [Math.round(edge1Mid.x), Math.round(edge1Mid.y)],
          topBar0: [Math.round(topBar0Mid.x), Math.round(topBar0Mid.y)],
          topBar1: [Math.round(topBar1Mid.x), Math.round(topBar1Mid.y)],
          vbar0: [Math.round(vbar0Mid.x), Math.round(vbar0Mid.y)],
          vbar1: [Math.round(vbar1Mid.x), Math.round(vbar1Mid.y)],
          topCenter: [Math.round(geom.topCenter.x), Math.round(geom.topCenter.y)],
          heightHandle: [
            Math.round(geom.topCenter.x),
            Math.round(geom.topCenter.y - HEIGHT_HANDLE_LIFT_PX)
          ],
          center: [Math.round(baseCenter.x), Math.round(baseCenter.y)]
        };
      }
    }

    if (stageRef.current) {
      if (activeGizmoCoords) {
        stageRef.current.setAttribute('data-active-gizmo', JSON.stringify(activeGizmoCoords));
      } else {
        stageRef.current.removeAttribute('data-active-gizmo');
      }
    }

    // 3) Live 2-step oriented draw preview (Stage 1: bottom-left edge baseline; Stage 2: swept 3D prism) or hover footprint
    const edgePreview = edgePreviewRef.current;
    const preview = dragPreviewRef.current;
    if (edgePreview) {
      const startPt = projectLngLatAltToScreen(
        map,
        maplibregl,
        edgePreview.startLng,
        edgePreview.startLat,
        0
      );
      const endPt = projectLngLatAltToScreen(
        map,
        maplibregl,
        edgePreview.endLng,
        edgePreview.endLat,
        0
      );
      if (startPt?.visible && endPt?.visible) {
        const edgeColor = edgePreview.hitLimit ? '#ffd166' : '#00f5d4';
        const dxScreen = endPt.x - startPt.x;
        const dyScreen = endPt.y - startPt.y;
        const segLenPx = Math.hypot(dxScreen, dyScreen);

        ctx.save();
        // Subtle perpendicular wing guides at both ends so orientation is unmistakable
        if (segLenPx >= 8) {
          const perpX = (-dyScreen / segLenPx) * 26;
          const perpY = (dxScreen / segLenPx) * 26;
          ctx.strokeStyle = 'rgba(0, 245, 212, 0.42)';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(startPt.x - perpX, startPt.y - perpY);
          ctx.lineTo(startPt.x + perpX, startPt.y + perpY);
          ctx.moveTo(endPt.x - perpX, endPt.y - perpY);
          ctx.lineTo(endPt.x + perpX, endPt.y + perpY);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Glowing baseline edge from bottom-left anchor A -> B
        ctx.shadowColor = edgeColor;
        ctx.shadowBlur = 16;
        ctx.strokeStyle = edgeColor;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(startPt.x, startPt.y);
        ctx.lineTo(endPt.x, endPt.y);
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(startPt.x, startPt.y);
        ctx.lineTo(endPt.x, endPt.y);
        ctx.stroke();

        // Bottom-left anchor corner ring (gold)
        ctx.fillStyle = '#040a14';
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(startPt.x, startPt.y, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Edge end dot (cyan/white)
        ctx.fillStyle = edgeColor;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(endPt.x, endPt.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Compact floating edge dimension + angle pill
        const edgeLenTxt = formatShortLength(edgePreview.lengthMeters, unitSystemRef.current, {
          decimals: 0
        });
        const pillText = `${edgeLenTxt} · ${Math.round(edgePreview.bearingDeg || 0)}° · Release to sweep width`;
        const midX = (startPt.x + endPt.x) / 2;
        const midY = Math.max(22, Math.min(startPt.y, endPt.y) - 24);
        ctx.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const pillW = Math.ceil(ctx.measureText(pillText).width) + 18;
        const pillH = 24;
        const pillX = Math.max(8, Math.min(w - pillW - 8, midX - pillW / 2));
        const pillY = Math.max(8, midY - pillH / 2);
        ctx.fillStyle = 'rgba(4, 10, 20, 0.92)';
        ctx.strokeStyle = edgeColor;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, 999);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#eafffc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, pillX + pillW / 2, pillY + pillH / 2);
        ctx.restore();
      }
    } else if (preview) {
      const geom = computePrismScreenGeometry(map, maplibregl, preview);
      if (geom) {
        const previewDims = formatDimensionTriple(
          preview.widthMeters,
          preview.depthMeters,
          null,
          unitSystemRef.current,
          { compact: true }
        );
        const previewSuffix = sweepDrawRef.current ? ' · Click to place' : '';
        const previewLabel = preview.hitLimit
          ? `${previewDims} · MAX ${formatArea(LAND_VOLUME_LIMITS.maxFootprintAreaSqM, unitSystemRef.current)}${previewSuffix}`
          : `${previewDims} · ${Math.round(preview.rotationDeg || 0)}°${previewSuffix}`;
        const outerColor = preview.hitLimit ? '#ffd166' : '#00f5d4';
        drawGlowingPrism(ctx, geom, {
          outerColor,
          innerColor: '#ffffff',
          lineWidth: 2.3,
          glowBlur: 18
        });
        // Highlight the locked bottom-left anchor edge while sweeping width
        if (preview.anchorEdge) {
          const aPt = projectLngLatAltToScreen(
            map,
            maplibregl,
            preview.anchorEdge.startLng,
            preview.anchorEdge.startLat,
            0
          );
          const bPt = projectLngLatAltToScreen(
            map,
            maplibregl,
            preview.anchorEdge.endLng,
            preview.anchorEdge.endLat,
            0
          );
          if (aPt?.visible && bPt?.visible) {
            ctx.save();
            ctx.shadowColor = '#ffd166';
            ctx.shadowBlur = 12;
            ctx.strokeStyle = '#ffd166';
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(aPt.x, aPt.y);
            ctx.lineTo(bPt.x, bPt.y);
            ctx.stroke();
            ctx.shadowBlur = 0;
            ctx.fillStyle = '#040a14';
            ctx.strokeStyle = '#ffd166';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(aPt.x, aPt.y, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
        }
        pendingFloatingLabels.push({
          geom,
          label: previewLabel,
          outerColor,
          innerColor: '#ffffff',
          liftPx: 22,
          minY: 16
        });
      }
    } else if (drawModeRef.current && hoverDrawPreviewRef.current && !hoveredDraftIdRef.current) {
      const hoverGeom = computePrismScreenGeometry(map, maplibregl, hoverDrawPreviewRef.current);
      if (hoverGeom) {
        const showFirstPrompt = shouldShowFirstLandDrawPrompt({
          hasSeenTip: firstLandTipSeenRef.current,
          isDrawModeActive: true,
          hasMouseHoverPreview: true,
          existingDraftCount: (draftsRef.current || []).length
        });
        drawGlowingPrism(ctx, hoverGeom, {
          outerColor: '#00f5d4',
          innerColor: '#ffffff',
          lineWidth: 3.0,
          glowBlur: 20,
          litHighlight: true
        });
        drawTargetHoverPrismOverlay(ctx, hoverGeom, {
          outerColor: '#00f5d4',
          accentColor: '#ffd166',
          showTargetReticle: true
        });
        pendingFloatingLabels.push({
          geom: hoverGeom,
          label: getMouseDrawHoverLabel({ showFirstLandPrompt: showFirstPrompt }),
          outerColor: showFirstPrompt ? '#ffd166' : '#00f5d4',
          innerColor: '#ffffff',
          liftPx: 22,
          minY: 16
        });
      }
    }

    // PASS 2: Floating land labels & top-center leader arrows strictly ON TOP of every wireframe
    const placedOverlayRects = [];
    const landPinEntries = [];
    for (const [pid, pinInfo] of floatingPinMapRef.current.entries()) {
      const entry = parcelGeomMap.get(pid);
      const el = pinInfo?.el;
      if (!el) continue;
      if (!entry) {
        el.style.display = 'none';
        continue;
      }
      let anchor = entry.geom
        ? getPrismLabelAnchor(entry.geom)
        : entry.clippedAnchor
          ? {
              visible: true,
              baseCenter: entry.clippedAnchor,
              roofCenter: entry.clippedAnchor,
              highestTopY: entry.clippedAnchor.y
            }
          : null;
      const allPts = entry.geom ? [...(entry.geom?.bottom || []), ...(entry.geom?.top || [])] : [];
      const prismOverlapsViewport = entry.geom
        ? allPts.length >= 4 &&
          Math.max(...allPts.map((p) => p.x)) > 6 &&
          Math.min(...allPts.map((p) => p.x)) < w - 6 &&
          Math.max(...allPts.map((p) => p.y)) > 6 &&
          Math.min(...allPts.map((p) => p.y)) < h - 6
        : Boolean(
            entry.clippedAnchor &&
              entry.clippedAnchor.x >= 6 &&
              entry.clippedAnchor.x <= w - 6 &&
              entry.clippedAnchor.y >= 6 &&
              entry.clippedAnchor.y <= h - 6
          );
      const isFocusedCandidate = Boolean(selectedPidUpper && selectedPidUpper === pid);
      const hasRenderedModel = Boolean(entry.hasRenderedModel || closest5ParcelIds.has(pid));
      const isCloseUpInView =
        prismOverlapsViewport &&
        (isFocusedCandidate ||
          ((entry.distFade?.landAlpha ?? 1) >= 0.35 &&
            allPts.length >= 4 &&
            (Math.max(...allPts.map((p) => p.x)) - Math.min(...allPts.map((p) => p.x)) > w * 0.48 ||
              Math.max(...allPts.map((p) => p.y)) - Math.min(...allPts.map((p) => p.y)) > h * 0.48)));
      const keepVisibleEdgeOrTallLabel = Boolean(
        prismOverlapsViewport && (isCloseUpInView || hasRenderedModel || isMintLandViewRef.current)
      );

      if (!anchor || !anchor.visible) {
        el.style.display = 'none';
        continue;
      }
      const roofInViewport =
        anchor.roofCenter.x >= 14 &&
        anchor.roofCenter.x <= w - 14 &&
        anchor.roofCenter.y >= 14 &&
        anchor.roofCenter.y <= h - 14;
      if (!roofInViewport) {
        if (!keepVisibleEdgeOrTallLabel) {
          el.style.display = 'none';
          continue;
        }
        // For tall lands whose roof projects above the viewport or edge-corner lands whose
        // base/model is visibly on screen, anchor the leader cleanly to the visible parcel area.
        const baseVisible =
          anchor.baseCenter &&
          anchor.baseCenter.x >= 10 &&
          anchor.baseCenter.x <= w - 10 &&
          anchor.baseCenter.y >= 10 &&
          anchor.baseCenter.y <= h - 10;
        const targetX = baseVisible ? anchor.baseCenter.x : anchor.roofCenter.x;
        const targetY = baseVisible ? anchor.baseCenter.y : anchor.roofCenter.y;
        const clampedX = Math.max(14, Math.min(w - 14, targetX));
        const clampedY = Math.max(14, Math.min(h - 14, targetY));
        anchor = {
          ...anchor,
          roofCenter: { x: clampedX, y: clampedY },
          highestTopY: Math.max(14, Math.min(clampedY, Number(anchor.highestTopY) || clampedY))
        };
      }
      landPinEntries.push({ pid, el, entry, anchor, isCloseUpInView, hasRenderedModel });
    }
    // Place foreground / selected / rendered-model / artwork parcels first so closest/targeted lands claim the cleanest spots
    const parcelIdsWithArt = new Set();
    for (const sc of sculpturesRef.current || []) {
      if (!sc || sc.hidden) continue;
      const spid = String(sc.parcelId || '').trim().toUpperCase();
      if (spid) parcelIdsWithArt.add(spid);
    }
    const screenMidX = w * 0.5;
    const screenMidY = h * 0.5;
    landPinEntries.sort((a, b) => {
      const aSel = a.pid === selectedPidUpper ? 1 : 0;
      const bSel = b.pid === selectedPidUpper ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      const aRendered = a.hasRenderedModel ? 1 : 0;
      const bRendered = b.hasRenderedModel ? 1 : 0;
      if (aRendered !== bRendered) return bRendered - aRendered;
      const aArt = parcelIdsWithArt.has(a.pid) ? 1 : 0;
      const bArt = parcelIdsWithArt.has(b.pid) ? 1 : 0;
      if (aArt !== bArt) return bArt - aArt;
      if (mapZoom < OVERVIEW_VISUAL_BOOST_MAX_ZOOM) {
        const aDist = Math.hypot(
          a.anchor.roofCenter.x - screenMidX,
          a.anchor.roofCenter.y - screenMidY
        );
        const bDist = Math.hypot(
          b.anchor.roofCenter.x - screenMidX,
          b.anchor.roofCenter.y - screenMidY
        );
        if (Math.abs(aDist - bDist) > 1) return aDist - bDist;
      }
      return (a.entry.geom?.avgDepth || 0) - (b.entry.geom?.avgDepth || 0);
    });

    // Compute live HUD reserved boxes (toolbar, search, zoom, legend) so land pills never collide with controls
    const hudReservedRects = buildDefaultHudReservedRects({
      stageWidth: w,
      stageHeight: h,
      topLeftWidth: 340,
      topRightWidth: 96,
      topHeight: 58,
      bottomLeftWidth: 260,
      bottomRightWidth: 120,
      bottomHeight: 48
    });
    const stageEl = mapHostRef.current?.closest?.('.map3d-stage') || null;
    if (stageEl && typeof stageEl.getBoundingClientRect === 'function') {
      const stageRect = stageEl.getBoundingClientRect();
      for (const sel of [
        '.map3d-overlay-toolbar',
        '.map3d-floating-toolbar',
        '.map3d-search-box',
        '.map3d-bottom-left-dock',
        '.map3d-legend',
        '.maplibregl-ctrl-top-right'
      ]) {
        const node = stageEl.querySelector(sel);
        if (!node || typeof node.getBoundingClientRect !== 'function') continue;
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          hudReservedRects.push({
            x: r.left - stageRect.left,
            y: r.top - stageRect.top,
            w: r.width,
            h: r.height
          });
        }
      }
    }

    // Compute visible land cluster center so nearby & farther lands fan their angled labels cleanly outward
    let clusterCenter = null;
    if (landPinEntries.length >= 2) {
      let sumX = 0;
      let sumY = 0;
      for (const item of landPinEntries) {
        sumX += item.anchor.roofCenter.x;
        sumY += item.anchor.roofCenter.y;
      }
      clusterCenter = {
        x: sumX / landPinEntries.length,
        y: sumY / landPinEntries.length
      };
    }

    let focusedLandInView = false;
    let placedLandLabelCount = 0;

    for (const { pid, el, entry, anchor, isCloseUpInView, hasRenderedModel } of landPinEntries) {
      const isSoloLandPin = Boolean(
        (isSoloInView || landPinEntries.length === 1) &&
          !drawModeRef.current &&
          !isGizmoDraggingRef.current &&
          !hasActiveDrafts
      );
      const isFocusedPin = Boolean(
        (selectedPidUpper && selectedPidUpper === pid) || entry.isLitHeroParcel || isSoloLandPin
      );
      const isMintLitPin = Boolean(
        isMintLandViewRef.current &&
          (litMintParcelIds.has(pid) || (isFocusedPin && !drawModeRef.current && !isGizmoDraggingRef.current))
      );
      if (isFocusedPin) focusedLandInView = true;
      const distFade = entry.distFade || {
        landAlpha: 1,
        labelAlpha: 1,
        labelScale: 1,
        labelBlurPx: 0,
        isFocused: true
      };
      const rawFadeAlpha = isFocusedPin || isCloseUpInView ? 1 : distFade.labelAlpha;
      if (rawFadeAlpha <= DEFAULT_3D_DISTANCE_FADE.minVisibleLabelAlpha) {
        el.style.display = 'none';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        el.dataset.distanceFocus = 'hidden';
        continue;
      }

      // Unselected desktop lands show ONLY a sleek clickable land-name pill + angled leader line;
      // the targeted/selected or solo land expands its full clear label & action buttons in view.
      const isCompactNameOnly = !isFocusedPin;
      // Keep distant visible land names crisp & legible so angled labels stay easy to read & click
      const labelFadeAlpha = isFocusedPin ? 1 : Math.max(0.84, rawFadeAlpha);
      const labelScale = isFocusedPin ? 1 : Math.max(0.9, distFade.labelScale || 1);
      const labelBlurPx = 0;

      el.style.display = 'flex';
      el.classList.toggle('is-focused', isFocusedPin);
      el.classList.toggle('is-mint-lit', isMintLitPin);
      el.classList.toggle('is-compact-name-only', isCompactNameOnly);
      el.classList.toggle('is-distance-faded', !(isFocusedPin || isCloseUpInView || distFade.isFocused));
      el.dataset.focused = isFocusedPin ? 'true' : 'false';
      el.dataset.mintLit = isMintLitPin ? 'true' : 'false';
      el.dataset.compactNameOnly = isCompactNameOnly ? 'true' : 'false';
      el.style.opacity = String(Number(labelFadeAlpha.toFixed(3)));
      el.style.filter = labelBlurPx > 0.05 ? `blur(${labelBlurPx}px)` : '';
      el.style.pointerEvents = '';
      el.dataset.focusAlpha = String(Number(labelFadeAlpha.toFixed(3)));
      el.dataset.distanceFocus =
        isFocusedPin || isCloseUpInView || distFade.isFocused ? 'focused' : 'faded';
      el.style.zIndex = isMintLitPin ? '32' : isFocusedPin ? '26' : labelFadeAlpha >= 0.85 ? '18' : '14';
      const pillEl = el.querySelector('.map3d-land-label-pill');
      if (pillEl) {
        pillEl.classList.toggle('is-focused', isFocusedPin);
        pillEl.classList.toggle('is-compact-name-only', isCompactNameOnly);
        pillEl.dataset.focused = isFocusedPin ? 'true' : 'false';
      }
      const badgeEl = el.querySelector('[data-testid="map3d-land-label"]');
      if (badgeEl) {
        const labelLandName = badgeEl.dataset.landName || 'Land';
        const labelTheme = badgeEl.dataset.landThemeLabel || '';
        const themeSuffix = labelTheme ? ` (${labelTheme})` : '';
        badgeEl.dataset.focused = isFocusedPin ? 'true' : 'false';
        badgeEl.setAttribute(
          'aria-label',
          isFocusedPin
            ? `Open detailed view for ${labelLandName}`
            : `Zoom and select ${labelLandName}`
        );
        badgeEl.title = isFocusedPin
          ? `${labelLandName}${themeSuffix} — click again to open detailed view`
          : `${labelLandName}${themeSuffix} — click to zoom & focus on map`;
      }
      if (el.dataset.landAccent !== entry.outerColor) {
        el.dataset.landAccent = entry.outerColor;
        el.style.setProperty('--land-tag-accent', entry.outerColor);
        el.style.setProperty('--land-tag-text', entry.innerColor);
      }
      // Measure AFTER toggling compact/focused class so placement uses exact rendered pill size
      const pinW = el.offsetWidth || (isFocusedPin ? 220 : 124);
      const pinH = el.offsetHeight || (isFocusedPin ? 52 : 28);

      const placement = planAngledLandLabelPlacement({
        anchor,
        labelWidth: pinW,
        labelHeight: pinH,
        viewportWidth: w,
        viewportHeight: h,
        placedRects: placedOverlayRects,
        reservedRects: hudReservedRects,
        isFocused: isFocusedPin,
        clusterCenter,
        minTopY: isCloseUpInView ? 58 : 48,
        marginPx: 12
      });

      if (!isFocusedPin && !hasRenderedModel && placement?.hasOverlap && placedLandLabelCount >= 6) {
        el.style.display = 'none';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        continue;
      }

      placedLandLabelCount += 1;
      shownOnScreenParcelIds.add(pid);

      const cx = placement ? placement.cx : anchor.roofCenter.x;
      const cy = placement ? placement.cy : Math.max(pinH / 2 + 14, anchor.highestTopY - pinH / 2 - 22);
      const angleDeg = placement ? placement.angleDeg : 0;
      el.dataset.leaderAngleDeg = String(Math.round(angleDeg));

      el.style.transform =
        labelScale < 0.995
          ? `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0) translate(-50%, -50%) scale(${labelScale})`
          : `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0) translate(-50%, -50%)`;

      placedOverlayRects.push(
        placement?.rect || {
          x: cx - pinW / 2,
          y: cy - pinH / 2,
          w: pinW,
          h: pinH
        }
      );

      // Draw crisp angled leader line from the nearest pill border directly to the land's top center
      if (
        anchor.roofCenter.y >= -40 &&
        anchor.roofCenter.y <= h + 40 &&
        anchor.roofCenter.x >= -40 &&
        anchor.roofCenter.x <= w + 40
      ) {
        const pinMintAlpha = isMintLandViewRef.current
          ? isMintLitPin
            ? 1
            : Math.max(OTHER_LANDS_MINT_OPACITY, 0.52)
          : 1;
        ctx.save();
        ctx.globalAlpha = pinMintAlpha * labelFadeAlpha;
        drawFloatingCenterArrow(ctx, {
          fromX: placement ? placement.fromX : cx,
          fromY: placement ? placement.fromY : cy + pinH / 2,
          toX: anchor.roofCenter.x,
          toY: anchor.roofCenter.y,
          color: entry.outerColor,
          dotColor: entry.innerColor,
          excludeRects: placedOverlayRects.length > 1 ? placedOverlayRects.slice(0, -1) : null,
          viewportWidth: w,
          viewportHeight: h
        });
        ctx.restore();
      }
    }

    // PASS 2b: Floating artwork labels — ONLY shown when the targeted land is selected & in view
    // (or for an actively selected sculpture / pending approval preview)
    const artworkEntries = [];
    for (const [scId, info] of floatingArtworkMapRef.current.entries()) {
      const el = info?.el;
      const sc = info?.sculpture;
      if (!el || !sc) continue;
      const liveTransform = threeLayerRef.current?.getTransform?.(scId) || null;
      const scPid = String(sc.parcelId || '').toUpperCase();
      const isSelectedArt = scId === selectedSculptureIdRef.current;
      const isPendingArt = Boolean(sc.isPendingPreview);
      const belongsToFocusedLandInView = Boolean(
        selectedPidUpper && focusedLandInView && scPid === selectedPidUpper
      );
      if (!belongsToFocusedLandInView && !isSelectedArt && !isPendingArt) {
        el.style.display = 'none';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        continue;
      }
      const parentGeomEntry = scPid ? parcelGeomMap.get(scPid) || null : null;
      const parentVol = parentGeomEntry?.vol || null;
      const parentOverviewScale = Number(parentGeomEntry?.overviewScale || 1);
      const parcelRotDeg = Number(parentVol?.rotationDeg || 0);

      let artLat;
      let artLng;
      let artTopAlt;
      if (
        liveTransform &&
        Number.isFinite(Number(liveTransform.lat)) &&
        Number.isFinite(Number(liveTransform.lng))
      ) {
        if (
          parentOverviewScale <= 1.01 &&
          Number.isFinite(Number(liveTransform.worldLat)) &&
          Number.isFinite(Number(liveTransform.worldLng))
        ) {
          artLat = Number(liveTransform.worldLat);
          artLng = Number(liveTransform.worldLng);
        } else {
          const wPos = parcelLocalOffsetToWorldLatLng(
            Number(liveTransform.lat),
            Number(liveTransform.lng),
            Number(liveTransform.anchorDx || 0) * parentOverviewScale,
            Number(liveTransform.anchorDz || 0) * parentOverviewScale,
            Number(liveTransform.parcelRotationDeg ?? parcelRotDeg)
          );
          artLat = wPos.lat;
          artLng = wPos.lng;
        }
        const renderedH = Math.max(0.2, Number(liveTransform.renderedSize?.y || 1));
        artTopAlt = (Number(liveTransform.altitudeMeters || 0) + renderedH) * parentOverviewScale;
      } else {
        const rawLat = Number(sc.lat);
        const rawLng = Number(sc.lng);
        if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) {
          el.style.display = 'none';
          continue;
        }
        const dxM = Number(sc.anchorOffset?.dx || 0) * parentOverviewScale;
        const dyM = Math.max(0, Number(sc.anchorOffset?.dy || 0));
        const dzM = Number(sc.anchorOffset?.dz || 0) * parentOverviewScale;
        const wPos = parcelLocalOffsetToWorldLatLng(rawLat, rawLng, dxM, dzM, parcelRotDeg);
        artLat = wPos.lat;
        artLng = wPos.lng;
        const baseDims = extractSculptureBaseDimensions(sc);
        const userScale = extractSculptureScale(sc);
        const baseAlt = Number(parentVol?.baseAltitudeM || 0);
        artTopAlt =
          (baseAlt + dyM + Math.max(0.2, baseDims.height * userScale)) * parentOverviewScale;
      }

      const pt = projectLngLatAltToScreen(map, maplibregl, artLng, artLat, artTopAlt);
      if (
        !pt ||
        !pt.visible ||
        !Number.isFinite(pt.x) ||
        !Number.isFinite(pt.y) ||
        pt.x < 14 ||
        pt.x > w - 14 ||
        pt.y < 14 ||
        pt.y > h - 14
      ) {
        el.style.display = 'none';
        continue;
      }
      artworkEntries.push({
        scId,
        scPid,
        el,
        artLat,
        artLng,
        isSelected: scId === selectedSculptureIdRef.current,
        isPendingPreview: Boolean(sc.isPendingPreview),
        pt
      });
    }
    artworkEntries.sort((a, b) => (b.pt.depth || 0) - (a.pt.depth || 0));

    const landBoxByParcel = new Map();
    const allLandBoxEntries = [];
    for (const [pid, entry] of parcelGeomMap.entries()) {
      const lBox = buildProjectedLandBox(entry?.geom);
      if (lBox) {
        landBoxByParcel.set(pid, lBox);
        allLandBoxEntries.push({
          pid,
          rect: { x: lBox.minX, y: lBox.minY, w: lBox.width, h: lBox.height }
        });
      }
    }

    const sculptureFadeMap = new Map();
    const visibleArtLabelIds = new Set();
    for (const item of artworkEntries) {
      const { scId, el, pt, scPid, artLat, artLng, isSelected, isPendingPreview } = item;
      const parentFade = scPid ? parcelGeomMap.get(scPid)?.distFade : null;
      const artDistanceMeters =
        fadeFocusOrigin && Number.isFinite(artLat) && Number.isFinite(artLng)
          ? haversineMeters(fadeFocusOrigin.lat, fadeFocusOrigin.lng, artLat, artLng)
          : null;
      const artFade = isSelected
        ? { landAlpha: 1, labelAlpha: 1, labelScale: 1, labelBlurPx: 0 }
        : parentFade ||
          compute3DLandDistanceFade({
            avgDepth: pt.depth,
            focusDepth,
            pitchDeg: mapPitch,
            distanceMeters: artDistanceMeters,
            screenCenterX: pt.x,
            screenCenterY: pt.y,
            viewportWidth: w,
            viewportHeight: h,
            blockFullMeters: zoomFadeBounds.blockFullMeters,
            blockFadeEndMeters: zoomFadeBounds.blockFadeEndMeters,
            isSelected: false
          });
      const artLabelAlpha = artFade.labelAlpha ?? 1;
      sculptureFadeMap.set(scId, artFade.landAlpha ?? artLabelAlpha);
      if (artLabelAlpha <= DEFAULT_3D_DISTANCE_FADE.minVisibleLabelAlpha) {
        el.style.display = 'none';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        continue;
      }
      visibleArtLabelIds.add(scId);

      const isArtMintLit = Boolean(
        isMintLandViewRef.current && (isSelected || (scPid && litMintParcelIds.has(scPid)))
      );
      el.classList.toggle('is-mint-lit', isArtMintLit);
      el.dataset.mintLit = isArtMintLit ? 'true' : 'false';
      el.style.display = 'inline-flex';
      el.style.opacity = String(Number(artLabelAlpha.toFixed(3)));
      el.style.filter = (artFade.labelBlurPx || 0) > 0.05 ? `blur(${artFade.labelBlurPx}px)` : '';
      el.style.pointerEvents =
        artLabelAlpha < DEFAULT_3D_DISTANCE_FADE.minInteractiveLabelAlpha ? 'none' : '';
      const elW = el.offsetWidth || 124;
      const elH = el.offsetHeight || 28;
      const parentBox = scPid ? landBoxByParcel.get(scPid) || null : null;
      const siblingBoxRects = allLandBoxEntries
        .filter((entry) => entry.pid !== scPid)
        .map((entry) => entry.rect);

      const plan = planOutsideBoxArtworkTag({
        targetPt: pt,
        elWidth: elW,
        elHeight: elH,
        viewportWidth: w,
        viewportHeight: h,
        parentBox,
        placedOverlayRects,
        avoidBoxRects: siblingBoxRects,
        boxGapPx: 18,
        marginPx: 10
      });

      placedOverlayRects.push(plan.rect);
      el.dataset.calloutSide = plan.side;
      const artScale = artFade.labelScale ?? 1;
      el.style.transform =
        artScale < 0.995
          ? `translate3d(${Math.round(plan.cx)}px, ${Math.round(
              plan.by
            )}px, 0) translate(-50%, -100%) scale(${artScale})`
          : `translate3d(${Math.round(plan.cx)}px, ${Math.round(
              plan.by
            )}px, 0) translate(-50%, -100%)`;

      const artMintAlpha = isMintLandViewRef.current ? (isArtMintLit ? 1 : OTHER_LANDS_MINT_OPACITY) : 1;
      const artExcludeRects = placedOverlayRects.filter((r) => r && r !== plan.rect);
      ctx.save();
      ctx.globalAlpha = artMintAlpha * artLabelAlpha;
      if (parentBox) {
        drawArtworkCalloutLeader(ctx, {
          fromX: plan.fromX,
          fromY: plan.fromY,
          elbowX: plan.elbowX,
          elbowY: plan.elbowY,
          targetX: plan.targetX,
          targetY: plan.targetY,
          boxEntry: plan.boxEntry,
          fadeInsideBox: true,
          isSelected,
          isPendingPreview,
          excludeRects: artExcludeRects,
          viewportWidth: w,
          viewportHeight: h
        });
      } else {
        const artLineColor = isSelected || isPendingPreview ? '#ffd166' : '#00f5d4';
        const artDotColor = isSelected || isPendingPreview ? '#fff8dc' : '#eafffc';
        drawFloatingCenterArrow(ctx, {
          fromX: plan.fromX,
          fromY: plan.fromY,
          toX: plan.targetX,
          toY: plan.targetY,
          color: artLineColor,
          dotColor: artDotColor,
          excludeRects: artExcludeRects,
          viewportWidth: w,
          viewportHeight: h
        });
      }
      ctx.restore();
    }
    visibleArtworkLabelIdsRef.current = visibleArtLabelIds;

    // Build screen-space hit-boxes for the closest 5 rendered 3D models so hovering or clicking
    // any of them (even through translucent building walls) reveals a subtle name tooltip cleanly.
    const nextModelHitBoxes = [];
    if (closest5IdSet.size > 0) {
      const parcelByUpper = new Map();
      for (const p of parcelsRef.current || []) {
        const up = String(p?.parcelId || '').trim().toUpperCase();
        if (up) parcelByUpper.set(up, p);
      }
      for (const sc of sculpturesRef.current || []) {
        if (!sc?.id || sc.hidden) continue;
        const scId = String(sc.id);
        if (!closest5IdSet.has(scId)) continue;
        const scPid = String(sc.parcelId || '').trim().toUpperCase();
        const parentGeomEntry = scPid ? parcelGeomMap.get(scPid) || null : null;
        const parentVol = parentGeomEntry?.vol || null;
        const parentOverviewScale = Number(parentGeomEntry?.overviewScale || 1);
        const parcelRotDeg = Number(parentVol?.rotationDeg || 0);
        const liveTransform = threeLayerRef.current?.getTransform?.(scId) || null;

        let artLat;
        let artLng;
        let baseAlt = 0;
        let topAlt = 2;
        if (
          liveTransform &&
          Number.isFinite(Number(liveTransform.lat)) &&
          Number.isFinite(Number(liveTransform.lng))
        ) {
          if (
            parentOverviewScale <= 1.01 &&
            Number.isFinite(Number(liveTransform.worldLat)) &&
            Number.isFinite(Number(liveTransform.worldLng))
          ) {
            artLat = Number(liveTransform.worldLat);
            artLng = Number(liveTransform.worldLng);
          } else {
            const wPos = parcelLocalOffsetToWorldLatLng(
              Number(liveTransform.lat),
              Number(liveTransform.lng),
              Number(liveTransform.anchorDx || 0) * parentOverviewScale,
              Number(liveTransform.anchorDz || 0) * parentOverviewScale,
              Number(liveTransform.parcelRotationDeg ?? parcelRotDeg)
            );
            artLat = wPos.lat;
            artLng = wPos.lng;
          }
          baseAlt = Number(liveTransform.altitudeMeters || 0) * parentOverviewScale;
          const renderedH = Math.max(0.4, Number(liveTransform.renderedSize?.y || 1.5));
          topAlt = (Number(liveTransform.altitudeMeters || 0) + renderedH) * parentOverviewScale;
        } else {
          const rawLat = Number(sc.lat);
          const rawLng = Number(sc.lng);
          if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) continue;
          const dxM = Number(sc.anchorOffset?.dx || 0) * parentOverviewScale;
          const dyM = Math.max(0, Number(sc.anchorOffset?.dy || 0));
          const dzM = Number(sc.anchorOffset?.dz || 0) * parentOverviewScale;
          const wPos = parcelLocalOffsetToWorldLatLng(rawLat, rawLng, dxM, dzM, parcelRotDeg);
          artLat = wPos.lat;
          artLng = wPos.lng;
          const baseDims = extractSculptureBaseDimensions(sc);
          const userScale = extractSculptureScale(sc);
          const pBaseAlt = Number(parentVol?.baseAltitudeM || 0);
          baseAlt = (pBaseAlt + dyM) * parentOverviewScale;
          topAlt =
            (pBaseAlt + dyM + Math.max(0.4, baseDims.height * userScale)) * parentOverviewScale;
        }

        const pBot = projectLngLatAltToScreen(map, maplibregl, artLng, artLat, baseAlt);
        const pTop = projectLngLatAltToScreen(map, maplibregl, artLng, artLat, topAlt);
        if (!pTop?.visible || !Number.isFinite(pTop.x) || !Number.isFinite(pTop.y)) continue;
        if (pTop.x < -30 || pTop.x > w + 30 || pTop.y < -30 || pTop.y > h + 30) continue;

        const botX = pBot?.visible ? pBot.x : pTop.x;
        const botY = pBot?.visible ? pBot.y : pTop.y + 24;
        const spanY = Math.abs(botY - pTop.y);
        const halfW = Math.max(20, Math.min(68, spanY * 0.45 + 14));
        const padTop = 14;
        const padBot = 12;
        const parentParcel = scPid ? parcelByUpper.get(scPid) || null : null;
        const landName = parentParcel
          ? resolveLandDisplayName(
              {
                customName: parentParcel.customName || sc.parcelName || '',
                displayName: parentParcel.displayName || sc.landDisplayName || '',
                firstSculptureTitle: sc.title || '',
                placeName: sc.placeName || ''
              },
              { defaultName: '' }
            )
          : String(sc.parcelName || sc.landDisplayName || '').trim();

        nextModelHitBoxes.push({
          sculpture: sc,
          scId,
          title: String(sc.title || '3D Artwork').trim() || '3D Artwork',
          landName,
          lng: artLng,
          lat: artLat,
          baseAlt,
          topAlt,
          topY: pTop.y,
          botY,
          x: Math.max(88, Math.min(w - 88, pTop.x)),
          y: Math.max(54, Math.min(h - 32, Math.min(pTop.y, botY))),
          minX: Math.min(pTop.x, botX) - halfW,
          maxX: Math.max(pTop.x, botX) + halfW,
          minY: Math.min(pTop.y, botY) - padTop,
          maxY: Math.max(pTop.y, botY) + padBot,
          depth: Number(pTop.depth || 0)
        });
      }
      nextModelHitBoxes.sort((a, b) => a.depth - b.depth);
    }
    renderedModelHitBoxesRef.current = nextModelHitBoxes;

    // Clear active hover tooltip if its model is no longer eligible or now shows a full artwork label
    if (hoveredModelIdRef.current) {
      const activeId = hoveredModelIdRef.current;
      const stillEligible =
        !visibleArtLabelIds.has(activeId) &&
        nextModelHitBoxes.some((box) => box.scId === activeId);
      if (!stillEligible) {
        hoveredModelIdRef.current = '';
        setHoveredModelTooltip(null);
      }
    }

    threeLayerRef.current?.setDistanceFadeMaps?.({
      byParcel: parcelFadeMap,
      bySculpture: sculptureFadeMap,
      active: mapPitch >= 2
    });

    // PASS 2c: Off-screen clickable edge tags so lands & sculptures outside the viewport stay reachable on the edges
    if (isMintLandViewRef.current || drawModeRef.current || (draftsRef.current || []).length > 0) {
      if (edgeTagsSigRef.current !== '') {
        edgeTagsSigRef.current = '';
        setEdgeTags([]);
      }
    } else {
      const onScreenParcelIds = new Set(shownOnScreenParcelIds);
      for (const lp of landPinEntries) {
        if (
          lp.anchor.roofCenter.x >= 14 &&
          lp.anchor.roofCenter.x <= w - 14 &&
          lp.anchor.roofCenter.y >= 14 &&
          lp.anchor.roofCenter.y <= h - 14 &&
          (lp.entry?.distFade?.landAlpha ?? 1) > DEFAULT_3D_DISTANCE_FADE.minVisibleLandAlpha
        ) {
          onScreenParcelIds.add(lp.pid);
        }
      }
      const onScreenSculptureIds = new Set(
        artworkEntries
          .filter(
            (a) =>
              a.pt.x >= 14 &&
              a.pt.x <= w - 14 &&
              a.pt.y >= 14 &&
              a.pt.y <= h - 14
          )
          .map((a) => a.scId)
      );

      const selPidUpper = String(selectedParcelIdRef.current || '').toUpperCase();
      const selScId = String(selectedSculptureIdRef.current || '');
      let focusedOnScreenEntry = null;
      const offScreenLandEntries = [];

      for (const p of parcelsRef.current || []) {
        const pidUpper = String(p?.parcelId || '').toUpperCase();
        if (!pidUpper) continue;
        const vol =
          parcelGeomMap.get(pidUpper)?.vol ||
          p?.volume ||
          (p?.bounds ? buildDefaultVolumeFromBounds(p.bounds, p.parcelId, p.geohash) : null);
        if (!vol) continue;
        const isSel = Boolean(selPidUpper && pidUpper === selPidUpper);
        if (onScreenParcelIds.has(pidUpper)) {
          if (isSel) {
            focusedOnScreenEntry = { parcel: p, volume: vol };
          }
          continue;
        }
        offScreenLandEntries.push({
          parcel: p,
          volume: vol,
          isSelected: isSel
        });
      }

      const offScreenSculptureCandidates = [];
      for (const sc of sculpturesRef.current || []) {
        if (!sc?.id || sc.hidden) continue;
        if (onScreenSculptureIds.has(sc.id)) continue;
        const scLat = Number(sc.lat);
        const scLng = Number(sc.lng);
        if (!Number.isFinite(scLat) || !Number.isFinite(scLng)) continue;
        const scPidUpper = String(sc.parcelId || '').toUpperCase();
        const isSel = Boolean(selScId && sc.id === selScId);
        const isPending = Boolean(sc.isPendingPreview);
        const belongsToOnScreenLand = Boolean(scPidUpper && onScreenParcelIds.has(scPidUpper));
        const isStandalone = !scPidUpper;
        if (
          isSel ||
          isPending ||
          belongsToOnScreenLand ||
          isStandalone ||
          offScreenLandEntries.length < 4
        ) {
          offScreenSculptureCandidates.push({
            id: sc.id,
            sculpture: sc,
            title: sc.title || '3D Artwork',
            lat: scLat,
            lng: scLng,
            alt: 0,
            isSelected: isSel,
            isPendingPreview: isPending
          });
        }
      }

      const mapCenter = typeof map.getCenter === 'function' ? map.getCenter() : null;
      const originCoords =
        mapCenter && Number.isFinite(mapCenter.lat) && Number.isFinite(mapCenter.lng)
          ? { lat: mapCenter.lat, lng: mapCenter.lng }
          : null;

      const nowMs = performance.now();
      const hudCache = mapHudRectsCacheRef.current;
      let measuredMapHudRects = hudCache.rects;
      if (hudCache.w !== w || hudCache.h !== h || nowMs - hudCache.ts > 500) {
        measuredMapHudRects = [];
        const containerEl = mapHostRef.current?.parentElement;
        if (containerEl && typeof containerEl.getBoundingClientRect === 'function') {
          const containerRect = containerEl.getBoundingClientRect();
          containerEl
            .querySelectorAll(
              '.map3d-search-box, .map3d-floating-toolbar, .map3d-legend, .map3d-gizmo-pill, .map3d-auto3d-pill, .maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right'
            )
            .forEach((node) => {
              const r = node.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                measuredMapHudRects.push({
                  x: r.left - containerRect.left,
                  y: r.top - containerRect.top,
                  w: r.width,
                  h: r.height
                });
              }
            });
        }
        mapHudRectsCacheRef.current = { w, h, ts: nowMs, rects: measuredMapHudRects };
      }
      const mapEdgeReservedRects = buildDefaultHudReservedRects({
        stageWidth: w,
        stageHeight: h,
        topLeftWidth: 260,
        topRightWidth: 96,
        topHeight: 54,
        bottomLeftWidth: 200,
        bottomRightWidth: 120,
        bottomHeight: 48,
        measuredRects: measuredMapHudRects
      });

      const nextEdgeTags =
        (focusedOnScreenEntry || originCoords) &&
        (offScreenLandEntries.length > 0 || offScreenSculptureCandidates.length > 0)
          ? computeNeighborEdgeArrows({
              focusedEntry: focusedOnScreenEntry,
              originCoords,
              otherEntries: offScreenLandEntries,
              otherSculptures: offScreenSculptureCandidates,
              projectLngLat: (lng, lat, alt = 0) =>
                projectLngLatAltToScreen(map, maplibregl, lng, lat, alt),
              viewportWidth: w,
              viewportHeight: h,
              bearingDeg: typeof map.getBearing === 'function' ? map.getBearing() : 0,
              reservedRects: [...mapEdgeReservedRects, ...placedOverlayRects],
              avoidRects: allLandBoxEntries.map((entry) => entry.rect),
              maxArrows: 6,
              edgeInsetX: 10,
              topInsetY: 12,
              bottomInsetY: 12,
              edgeOnly: true,
              defaultLandColor: '#ff1f8f',
              unitSystem: unitSystemRef.current
            })
          : [];

      const nextEdgeSig = buildNeighborArrowsSignature(nextEdgeTags);
      if (nextEdgeSig !== edgeTagsSigRef.current) {
        edgeTagsSigRef.current = nextEdgeSig;
        setEdgeTags(nextEdgeTags);
        setEdgeStageDims((prev) =>
          prev.width === Math.round(w) && prev.height === Math.round(h)
            ? prev
            : { width: Math.round(w), height: Math.round(h) }
        );
      }
    }

    const desktopReservedRects = buildDefaultHudReservedRects({
      stageWidth: w,
      stageHeight: h,
      topLeftWidth: 260,
      topRightWidth: 220,
      topHeight: 54,
      bottomLeftWidth: 160,
      bottomRightWidth: 140,
      bottomHeight: 46
    });
    const desktopPlacedLabels = [];
    const plannedDesktopLabels = [];
    for (const item of pendingFloatingLabels) {
      const planned = planFloatingLandLabel(ctx, item.geom, {
        ...item,
        minY: Math.max(52, Number(item.minY || 52)),
        stageWidth: w,
        stageHeight: h,
        reservedRects: desktopReservedRects,
        placedRects: desktopPlacedLabels
      });
      if (planned) plannedDesktopLabels.push(planned);
    }
    // Paint all floating land leader stems first (routed & clipped outside sibling pills), then all pills on top
    for (let i = 0; i < plannedDesktopLabels.length; i += 1) {
      const planned = plannedDesktopLabels[i];
      const excludeRects = [...desktopReservedRects, ...placedOverlayRects];
      for (let j = 0; j < plannedDesktopLabels.length; j += 1) {
        if (j !== i) excludeRects.push(plannedDesktopLabels[j].rect);
      }
      drawFloatingLandLabelArrow(ctx, planned, { excludeRects });
    }
    for (const planned of plannedDesktopLabels) {
      drawFloatingLandLabelPill(ctx, planned);
    }
    // 4) Hold-to-draw charge progress ring (when user holds down on 1 map location)
    const hold = holdDrawRef.current;
    if (hold && !hold.activated) {
      const elapsed = performance.now() - hold.startedAt;
      if (elapsed >= 80) {
        const progress = Math.max(0, Math.min(1, (elapsed - 80) / (HOLD_TO_DRAW_MS - 80)));
        ctx.save();
        ctx.beginPath();
        ctx.arc(hold.startPx, hold.startPy, 18, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 245, 212, 0.25)';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(
          hold.startPx,
          hold.startPy,
          18,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * progress
        );
        ctx.strokeStyle = '#00f5d4';
        ctx.shadowColor = '#00f5d4';
        ctx.shadowBlur = 14;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }
    }
  }, []);

  const syncGeoJsonSources = useCallback(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const allSculptures = sculpturesRef.current || [];
    const allParcels = parcelsRef.current || [];

    const { visibleParcelIds, prefetchParcelIds } = collectVisibleParcelIdsFromBounds(
      map,
      allParcels
    );

    if (threeLayerRef.current && typeof threeLayerRef.current.setData === 'function') {
      const c = typeof map.getCenter === 'function' ? map.getCenter() : null;
      const z = typeof map.getZoom === 'function' ? Number(map.getZoom()) : NaN;
      if (c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))) {
        threeLayerRef.current.setViewport?.({
          lat: Number(c.lat),
          lng: Number(c.lng),
          zoom: z,
          visibleParcelIds,
          prefetchParcelIds
        });
      }
      threeLayerRef.current.setData({
        sculptures: allSculptures,
        parcels: allParcels,
        selectedSculptureId: selectedSculptureIdRef.current || '',
        selectedParcelId: selectedParcelIdRef.current || ''
      });
    } else if (typeof map.getCenter === 'function') {
      const c = map.getCenter();
      const z = typeof map.getZoom === 'function' ? Number(map.getZoom()) : NaN;
      if (c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))) {
        const sel = selectDesktopActive3DLands({
          parcels: allParcels,
          sculptures: allSculptures,
          viewCenterLat: Number(c.lat),
          viewCenterLng: Number(c.lng),
          viewZoom: z,
          selectedParcelId: selectedParcelIdRef.current || '',
          selectedSculptureId: selectedSculptureIdRef.current || '',
          currentActiveParcelIds: active3dLandIdsRef.current,
          visibleParcelIds,
          prefetchParcelIds,
          maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS
        });
        const closest5 = selectClosestRenderedSculptures({
          sculptures: allSculptures,
          parcels: allParcels,
          viewCenterLat: Number(c.lat),
          viewCenterLng: Number(c.lng),
          selectedParcelId: selectedParcelIdRef.current || '',
          selectedSculptureId: selectedSculptureIdRef.current || '',
          visibleParcelIds,
          minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
        });
        const mergedActive = new Set(sel.activeParcelIds);
        for (const cPid of closest5.closestParcelIds) mergedActive.add(cPid);
        hasActive3dLandGateRef.current = true;
        active3dLandIdsRef.current = mergedActive;
        active3dLandsZoomedOutRef.current = Boolean(sel.zoomedOut);
      }
    }

    const closest5Geo =
      typeof map.getCenter === 'function'
        ? (() => {
            const c = map.getCenter();
            return c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))
              ? selectClosestRenderedSculptures({
                  sculptures: allSculptures,
                  parcels: allParcels,
                  viewCenterLat: Number(c.lat),
                  viewCenterLng: Number(c.lng),
                  selectedParcelId: selectedParcelIdRef.current || '',
                  selectedSculptureId: selectedSculptureIdRef.current || '',
                  visibleParcelIds,
                  minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
                }).closestSculptureIds
              : null;
          })()
        : null;

    const sculpturesForGeoJson = hasActive3dLandGateRef.current
      ? allSculptures.filter((sc) => {
          if (!sc || sc.hidden) return false;
          if (sc.isPendingPreview) return true;
          if (closest5Geo && closest5Geo.has(String(sc.id))) return true;
          const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
          if (pidUpper && active3dLandIdsRef.current.has(pidUpper)) return true;
          if (active3dLandsZoomedOutRef.current) return false;
          return !pidUpper;
        })
      : allSculptures;

    const ownedFeatures = allParcels
      .map((p) => parcelToFeature(p))
      .filter(Boolean);
    const draftFeatures = (draftsRef.current || []).map((d) =>
      draftToFeature(d, d.id === selectedDraftIdRef.current)
    );
    const sc3d = buildSculptures3DGeoJson(
      sculpturesForGeoJson,
      selectedSculptureIdRef.current || '',
      allParcels
    );
    setRendered3dSculptureCount(sc3d.renderedCount);

    const ownedSrc = map.getSource('owned-lands');
    if (ownedSrc && typeof ownedSrc.setData === 'function') {
      ownedSrc.setData({ type: 'FeatureCollection', features: ownedFeatures });
      parcelFloorFadeRef.current.clear();
      parcelFloorMintLitRef.current.clear();
    }
    const draftSrc = map.getSource('draft-lands');
    if (draftSrc && typeof draftSrc.setData === 'function') {
      draftSrc.setData({ type: 'FeatureCollection', features: draftFeatures });
    }
    const sculpturesSrc = map.getSource('sculptures-3d');
    if (sculpturesSrc && typeof sculpturesSrc.setData === 'function') {
      sculpturesSrc.setData(sc3d.geojson);
    }
    drawWireframes();
  }, [drawWireframes]);

  const ensureCustomLayers = useCallback((map) => {
    if (!map) return;
    styleReadyRef.current = true;

    try {
      if (!map.getSource('terrarium-dem')) {
        map.addSource('terrarium-dem', {
          type: 'raster-dem',
          tiles: TERRARIUM_DEM_TILES,
          tileSize: 256,
          encoding: 'terrarium',
          maxzoom: 14
        });
      }
    } catch {
      // ignore if style doesn't allow DEM source
    }

    applyGraffilandMapLibreTheme(map, {
      theme: mapThemeRef.current,
      showBuildings: showBuildingsRef.current,
      buildingOpacity: DEFAULT_BUILDING_3D_OPACITY
    });

    try {
      if (showTerrainRef.current && map.getSource('terrarium-dem')) {
        map.setTerrain({ source: 'terrarium-dem', exaggeration: 1.25 });
      } else {
        map.setTerrain(null);
      }
    } catch {
      // ignore if DEM blocked
    }

    try {
      parcelFloorFadeRef.current.clear();
      parcelFloorMintLitRef.current.clear();
      const otherAlphaScale = isMintLandViewRef.current ? OTHER_LANDS_MINT_OPACITY : 1;
      if (!map.getSource('owned-lands')) {
        map.addSource('owned-lands', { type: 'geojson', data: EMPTY_FC, promoteId: 'parcelId' });
      }
      // Render owned land bottom floor + glowing ground perimeter strictly BEFORE 3D sculptures
      // so the pink land base ALWAYS sits on the bottom behind the models, never in the foreground.
      if (!map.getLayer('owned-lands-floor-fill')) {
        map.addLayer({
          id: 'owned-lands-floor-fill',
          type: 'fill',
          source: 'owned-lands',
          paint: {
            'fill-color': ['get', 'color'],
            'fill-opacity': [
              '*',
              [
                'case',
                ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                0.34,
                Number((0.2 * otherAlphaScale).toFixed(4))
              ],
              ['coalesce', ['feature-state', 'fadeAlpha'], 1]
            ]
          }
        });
      }
      if (!map.getLayer('owned-lands-floor-glow')) {
        map.addLayer({
          id: 'owned-lands-floor-glow',
          type: 'line',
          source: 'owned-lands',
          paint: {
            'line-color': ['get', 'color'],
            'line-width': [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              10,
              7
            ],
            'line-blur': 5,
            'line-opacity': [
              '*',
              [
                'case',
                ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                0.56,
                Number((0.34 * otherAlphaScale).toFixed(4))
              ],
              ['coalesce', ['feature-state', 'fadeAlpha'], 1]
            ]
          }
        });
      }
      if (!map.getLayer('owned-lands-floor-outline')) {
        map.addLayer({
          id: 'owned-lands-floor-outline',
          type: 'line',
          source: 'owned-lands',
          paint: {
            'line-color': ['get', 'color'],
            'line-width': [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              3.2,
              2.4
            ],
            'line-opacity': [
              '*',
              [
                'case',
                ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                1,
                Number((0.92 * otherAlphaScale).toFixed(4))
              ],
              ['coalesce', ['feature-state', 'fadeAlpha'], 1]
            ]
          }
        });
      }
      if (!map.getLayer('owned-lands-floor-core')) {
        map.addLayer({
          id: 'owned-lands-floor-core',
          type: 'line',
          source: 'owned-lands',
          paint: {
            'line-color': ['get', 'innerColor'],
            'line-width': 1.2,
            'line-opacity': [
              '*',
              [
                'case',
                ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                0.92,
                Number((0.68 * otherAlphaScale).toFixed(4))
              ],
              ['coalesce', ['feature-state', 'fadeAlpha'], 1]
            ]
          }
        });
      }
      // Dedicated GPU-clipped occupied-land perimeter while Mint Land mode is active so users
      // always see crisp no-overlap boundaries for every claimed land across the entire viewport.
      if (!map.getLayer('owned-lands-mint-boundary')) {
        map.addLayer({
          id: 'owned-lands-mint-boundary',
          type: 'line',
          source: 'owned-lands',
          paint: {
            'line-color': ['get', 'color'],
            'line-width': 2.4,
            'line-dasharray': [3, 1.5],
            'line-opacity': isMintLandViewRef.current
              ? [
                  '*',
                  [
                    'case',
                    ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                    0,
                    MINT_OCCUPIED_BOUNDARY_OPACITY
                  ],
                  ['coalesce', ['feature-state', 'fadeAlpha'], 1]
                ]
              : 0
          }
        });
      }

      if (!map.getSource('draft-lands')) {
        map.addSource('draft-lands', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('draft-lands-floor-fill')) {
        map.addLayer({
          id: 'draft-lands-floor-fill',
          type: 'fill',
          source: 'draft-lands',
          paint: {
            'fill-color': ['get', 'color'],
            'fill-opacity': 0.2
          }
        });
      }
      if (!map.getLayer('draft-lands-floor-glow')) {
        map.addLayer({
          id: 'draft-lands-floor-glow',
          type: 'line',
          source: 'draft-lands',
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['case', ['==', ['coalesce', ['get', 'isSelected'], 0], 1], 8, 6.5],
            'line-blur': 5,
            'line-opacity': 0.56
          }
        });
      }
      if (!map.getLayer('draft-lands-floor-outline')) {
        map.addLayer({
          id: 'draft-lands-floor-outline',
          type: 'line',
          source: 'draft-lands',
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['case', ['==', ['coalesce', ['get', 'isSelected'], 0], 1], 3.2, 2.6],
            'line-opacity': 0.96
          }
        });
      }
      if (!map.getLayer('draft-lands-floor-core')) {
        map.addLayer({
          id: 'draft-lands-floor-core',
          type: 'line',
          source: 'draft-lands',
          paint: {
            'line-color': ['coalesce', ['get', 'innerColor'], '#eafffc'],
            'line-width': 1.25,
            'line-opacity': 0.88
          }
        });
      }
      if (!map.getLayer('draft-lands-extrusion')) {
        map.addLayer({
          id: 'draft-lands-extrusion',
          type: 'fill-extrusion',
          source: 'draft-lands',
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-height': ['get', 'heightMeters'],
            'fill-extrusion-base': ['get', 'baseAltitudeM'],
            'fill-extrusion-opacity': 0.16
          }
        });
      }

      // Mount real un-pixelated Three.js 3D models STRICTLY AFTER all ground land floor layers
      let threeMounted = Boolean(map.getLayer('sculptures-three-3d'));
      if (!threeMounted) {
        try {
          const threeLayer = createSculptureThreeLayer({
            id: 'sculptures-three-3d',
            maplibregl,
            resolveUrlFn: resolveApiUrl,
            proximityGating: true,
            minClosestModels: MAP_MIN_CLOSEST_RENDERED_MODELS,
            clearDepthBeforeRender: true,
            overviewVisualBoost: true,
            maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS,
            maxConcurrentLoads: 6,
            onActiveLandsChange: ({ parcelIds = [], zoomedOut = false } = {}) => {
              hasActive3dLandGateRef.current = true;
              active3dLandIdsRef.current = new Set(parcelIds);
              active3dLandsZoomedOutRef.current = Boolean(zoomedOut);
              setActive3dLandIds(parcelIds);
              setActive3dLandsZoomedOut(Boolean(zoomedOut));
              onActive3DLandsChangeRef.current?.({
                parcelIds,
                zoomedOut: Boolean(zoomedOut)
              });
            },
            onStatsChange: (stats) => {
              setLoadedThree3dCount(stats?.loadedCount || 0);
              setThreeLoadingCount(stats?.loadingCount || 0);
              drawWireframes();
            }
          });
          threeLayerRef.current = threeLayer;
          lastVisibleParcelIdsSigRef.current = '';
          threeLayer.setPaused?.(Boolean(renderPausedRef.current));
          threeLayer.setGlobalOpacity?.(otherAlphaScale);
          map.addLayer(threeLayer);
          threeMounted = Boolean(map.getLayer('sculptures-three-3d'));
        } catch {
          threeLayerRef.current = null;
          threeMounted = false;
        }
      }

      if (!map.getSource('sculptures-3d')) {
        map.addSource('sculptures-3d', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('sculptures-3d-extrusion')) {
        map.addLayer({
          id: 'sculptures-3d-extrusion',
          type: 'fill-extrusion',
          source: 'sculptures-3d',
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-height': ['get', 'heightMeters'],
            'fill-extrusion-base': ['get', 'baseMeters'],
            // Keep subtle invisible hit-proxy for click picking when real Three.js layer is active
            'fill-extrusion-opacity': threeMounted ? 0.001 : Number((0.94 * otherAlphaScale).toFixed(4)),
            'fill-extrusion-vertical-gradient': true
          }
        });
      }
    } catch {
      // never fail basemap rendering on custom overlay setup
    }

    syncGeoJsonSources();
  }, [drawWireframes, syncGeoJsonSources]);

  useEffect(() => {
    if (!mapHostRef.current || mapRef.current) return undefined;

    const saved = initialViewRef.current;
    const initLoc = userLocationRef.current;
    const hasSaved =
      saved &&
      Number.isFinite(Number(saved.lat)) &&
      Number.isFinite(Number(saved.lng)) &&
      Number.isFinite(Number(saved.zoom));

    const centerLngLat = hasSaved
      ? [Number(saved.lng), Number(saved.lat)]
      : initLoc && Number.isFinite(initLoc.lat) && Number.isFinite(initLoc.lng)
      ? [initLoc.lng, initLoc.lat]
      : [-122.4194, 37.7749];

    const initMode = initialViewModeRef.current;
    const initPitch = initMode === 'isometric' ? 52 : initMode === '3d' ? 56 : 0;
    const initBearing = initMode === 'isometric' ? -45 : initMode === '3d' ? -35 : 0;
    const startZoom = hasSaved
      ? Number(saved.zoom)
      : initMode === 'isometric'
      ? 17
      : initLoc
      ? 16.5
      : 16;

    let map;
    try {
      appliedMapThemeRef.current = mapThemeRef.current;
      map = new maplibregl.Map({
        container: mapHostRef.current,
        style: getMapLibreStyleForTheme(mapThemeRef.current),
        center: centerLngLat,
        zoom: startZoom,
        minZoom: 1,
        maxZoom: 22,
        pitch: initPitch,
        bearing: initBearing,
        maxPitch: 68,
        antialias: true,
        attributionControl: true
      });
      // Keep wheel & pinch zoom responsive and unrestricted while drafting/sizing tall 3D lands
      map.scrollZoom?.enable?.();
      map.scrollZoom?.setWheelZoomRate?.(1 / 180);
      map.scrollZoom?.setZoomRate?.(1 / 65);
      map.touchZoomRotate?.enable?.();
    } catch {
      return undefined;
    }

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }),
      'top-right'
    );

    mapRef.current = map;
    setMapInstanceSeq((n) => n + 1);
    const unregisterPinchZoom = registerDesktopZoomableMap({
      id: 'map-view-3d',
      getContainer: () => stageRef.current || mapHostRef.current,
      getNativeTarget: () => mapHostRef.current,
      zoomByDelta: (delta, cx, cy) =>
        zoomMapLibreByDelta(map, delta, cx, cy, () => {
          userAdjustedRef.current = true;
        })
    });
    const unregisterSpacePan = registerSpacebarMapPan({
      id: 'map-view-3d',
      getContainer: () => mapContainerRef.current || stageRef.current || mapHostRef.current,
      getMap: () => mapRef.current,
      kind: 'maplibre',
      shouldRestoreDisabled: () =>
        Boolean(
          drawModeRef.current ||
            sweepDrawRef.current ||
            dragStartRef.current ||
            (draftsRef.current.length > 0 && draftCanvasDragModeRef.current === 'orbit') ||
            gizmoDragRef.current ||
            orbitDragRef.current
        ),
      onSpacePanChange: (active) => {
        setSpacePanActive(active);
        if (active) {
          setGizmoHint('✋ Hand Pan — drag to pan map');
        } else {
          setGizmoHint((prev) => (prev.startsWith('✋') ? '' : prev));
        }
      },
      onPanStart: () => {
        userAdjustedRef.current = true;
        cancelPendingHoldDraw();
        pendingSculptureClickRef.current = null;
        pendingParcelClickRef.current = null;
        if (gizmoDragRef.current) finishGizmoDragRef.current?.();
        if (orbitDragRef.current) finishOrbitDragRef.current?.();
      }
    });
    const wheelStageEl = mapContainerRef.current || stageRef.current;
    const onMapObjectWheel = createMapObjectWheelHandler({
      getMap: () => mapRef.current,
      getMapLibre: () => maplibregl,
      getStageEl: () => wheelStageEl,
      getMapHostEl: () => mapHostRef.current,
      ignoreSelector:
        '.map3d-top-overlay, .map3d-bottom-left-dock, .map3d-gizmo-pill, .map3d-auto3d-pill, .maplibregl-ctrl-group, .maplibregl-ctrl-attrib',
      resolveTarget: (ctx) => resolveWheelTargetRef.current?.(ctx) || null,
      onUserZoom: () => {
        userAdjustedRef.current = true;
      },
      onAfterZoom: () => {
        drawWireframes();
      }
    });
    wheelStageEl?.addEventListener?.('wheel', onMapObjectWheel, { passive: false, capture: true });

    if (pendingFocusTargetRef.current) {
      const pending = pendingFocusTargetRef.current;
      pendingFocusTargetRef.current = null;
      userAdjustedRef.current = true;
      map.jumpTo(
        pending.center
          ? pending
          : { center: [pending.lng, pending.lat], zoom: pending.zoom }
      );
    }

    const onStyleLoad = () => {
      ensureCustomLayers(map);
      const c = map.getCenter();
      const z = Number(map.getZoom().toFixed(2));
      const lat = Number(c.lat.toFixed(6));
      const lng = Number(c.lng.toFixed(6));
      setLiveCamera({ lat, lng, zoom: z });
      onViewportChangeRef.current?.({
        lat,
        lng,
        zoom: z,
        bearing: normalizeRotationDeg(map.getBearing())
      });
    };

    let tileErrCount = 0;
    const onMapError = (ev) => {
      const msg = String(ev?.error?.message || '');
      const isTileSourceError =
        ev?.sourceId === 'openmaptiles' &&
        (/failed to fetch|network|cors|timeout|404|429|500|502|503/i.test(msg) ||
          ev?.error?.status === 0 ||
          Number(ev?.error?.status) >= 400);
      if (isTileSourceError) {
        tileErrCount += 1;
      }
      const isFatalStyleFetchError =
        !ev?.sourceId &&
        (/failed to fetch|network|cors|load style|timeout|404|429|500|502|503/i.test(msg) ||
          ev?.error?.status === 0);
      if (
        !fallbackAppliedRef.current &&
        ((isFatalStyleFetchError && !styleReadyRef.current) || tileErrCount >= 3)
      ) {
        fallbackAppliedRef.current = true;
        styleReadyRef.current = false;
        try {
          map.setStyle(getFallbackMapLibreStyleForTheme(mapThemeRef.current));
        } catch {
          // ignore
        }
      }
    };

    const glCanvas = map.getCanvas?.();
    const onContextLost = (ev) => {
      ev.preventDefault();
    };
    const onContextRestored = () => {
      try {
        map.triggerRepaint?.();
        drawWireframes();
      } catch {
        // ignore
      }
    };
    glCanvas?.addEventListener?.('webglcontextlost', onContextLost, false);
    glCanvas?.addEventListener?.('webglcontextrestored', onContextRestored, false);

    const syncCameraUi = () => {
      const nextPitch = Math.round(map.getPitch() * 10) / 10;
      const nextBearing = Math.round(map.getBearing() * 10) / 10;
      setPitchDeg(nextPitch);
      setBearingDeg(nextBearing);
    };

    const onMoveEnd = () => {
      const wasUserInitiated = userMovePendingRef.current;
      userMovePendingRef.current = false;
      syncCameraUi();
      const c = map.getCenter();
      const z = Number(map.getZoom().toFixed(2));
      const lat = Number(c.lat.toFixed(6));
      const lng = Number(c.lng.toFixed(6));
      setLiveCamera({ lat, lng, zoom: z });
      const { visibleParcelIds, prefetchParcelIds } = collectVisibleParcelIdsFromBounds(
        map,
        parcelsRef.current
      );
      threeLayerRef.current?.setViewport?.({
        lat,
        lng,
        zoom: z,
        visibleParcelIds,
        prefetchParcelIds
      });
      onViewportChangeRef.current?.({
        lat,
        lng,
        zoom: z,
        bearing: normalizeRotationDeg(map.getBearing()),
        userInitiated: wasUserInitiated
      });
    };

    const onDragStart = () => {
      userAdjustedRef.current = true;
      userMovePendingRef.current = true;
      if (hoveredModelIdRef.current) {
        hoveredModelIdRef.current = '';
        setHoveredModelTooltip(null);
      }
    };

    const onZoomStart = (ev) => {
      if (ev?.originalEvent) {
        userAdjustedRef.current = true;
        userMovePendingRef.current = true;
      }
      if (hoveredModelIdRef.current) {
        hoveredModelIdRef.current = '';
        setHoveredModelTooltip(null);
      }
    };

    map.on('style.load', onStyleLoad);
    map.on('error', onMapError);
    map.on('render', drawWireframes);
    map.on('move', syncCameraUi);
    map.on('moveend', onMoveEnd);
    map.on('dragstart', onDragStart);
    map.on('rotatestart', onDragStart);
    map.on('pitchstart', onDragStart);
    map.on('zoomstart', onZoomStart);

    const styleTimeout = setTimeout(() => {
      if (!styleReadyRef.current && !fallbackAppliedRef.current) {
        fallbackAppliedRef.current = true;
        try {
          map.setStyle(getFallbackMapLibreStyleForTheme(mapThemeRef.current));
        } catch {
          // ignore
        }
      }
    }, 12000);

    let observer = null;
    if (typeof ResizeObserver === 'function' && mapHostRef.current) {
      observer = new ResizeObserver(() => {
        map.resize();
        drawWireframes();
      });
      observer.observe(mapHostRef.current);
    }

    return () => {
      clearTimeout(styleTimeout);
      observer?.disconnect();
      glCanvas?.removeEventListener?.('webglcontextlost', onContextLost);
      glCanvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
      map.off('style.load', onStyleLoad);
      map.off('error', onMapError);
      map.off('render', drawWireframes);
      map.off('move', syncCameraUi);
      map.off('moveend', onMoveEnd);
      map.off('dragstart', onDragStart);
      map.off('rotatestart', onDragStart);
      map.off('pitchstart', onDragStart);
      map.off('zoomstart', onZoomStart);
      for (const mk of markersRef.current) mk.remove();
      markersRef.current = [];
      for (const mk of ownedMarkersRef.current) mk.remove();
      ownedMarkersRef.current = [];
      if (holdDrawRef.current) {
        clearTimeout(holdDrawRef.current.timerId);
        cancelAnimationFrame(holdDrawRef.current.rafId);
        holdDrawRef.current = null;
      }
      searchPinMarkerRef.current?.remove();
      searchPinMarkerRef.current = null;
      wheelStageEl?.removeEventListener?.('wheel', onMapObjectWheel, { capture: true });
      unregisterSpacePan();
      unregisterPinchZoom();
      map.remove();
      mapRef.current = null;
      threeLayerRef.current = null;
      hasActive3dLandGateRef.current = false;
      styleReadyRef.current = false;
    };
  }, [drawWireframes, ensureCustomLayers]);

  // Pause map Three.js WebGL & Canvas2D wireframe rendering while full-screen modals cover the map
  useEffect(() => {
    renderPausedRef.current = Boolean(renderPaused);
    threeLayerRef.current?.setPaused?.(Boolean(renderPaused));
    if (!renderPaused) {
      mapRef.current?.triggerRepaint?.();
      drawWireframes();
    }
  }, [renderPaused, drawWireframes]);

  // Sync GeoJSON 3D prisms, 3D sculptures & wireframes whenever data/selection/hover/active lands change
  useEffect(() => {
    syncGeoJsonSources();
  }, [
    sculptures,
    selectedSculptureId,
    selectedParcelId,
    active3dLandIds,
    active3dLandsZoomedOut,
    parcels,
    draftParcels,
    selectedDraftId,
    hoveredDraftId,
    activeHandle,
    syncGeoJsonSources
  ]);

  // Dim existing ("other") lands, sculptures, and labels to 75% transparent (0.25 opacity) in Mint Land view,
  // while keeping the selected / just-minted / solo land (isMintLit == 1) 100% lit up and crystal clear.
  useEffect(() => {
    const otherAlphaScale = isMintLandView ? OTHER_LANDS_MINT_OPACITY : 1;
    const litIds = hasSelectedMintLitLand ? [effectiveSelectedParcelId] : [];
    threeLayerRef.current?.setGlobalOpacity?.(otherAlphaScale, { litParcelIds: litIds });
    const map = mapRef.current;
    if (map && styleReadyRef.current) {
      try {
        if (map.getLayer('owned-lands-floor-fill')) {
          map.setPaintProperty('owned-lands-floor-fill', 'fill-opacity', [
            '*',
            [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              0.34,
              Number((0.2 * otherAlphaScale).toFixed(4))
            ],
            ['coalesce', ['feature-state', 'fadeAlpha'], 1]
          ]);
        }
        if (map.getLayer('owned-lands-floor-glow')) {
          map.setPaintProperty('owned-lands-floor-glow', 'line-opacity', [
            '*',
            [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              0.56,
              Number((0.34 * otherAlphaScale).toFixed(4))
            ],
            ['coalesce', ['feature-state', 'fadeAlpha'], 1]
          ]);
        }
        if (map.getLayer('owned-lands-floor-outline')) {
          map.setPaintProperty('owned-lands-floor-outline', 'line-opacity', [
            '*',
            [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              1,
              Number((0.92 * otherAlphaScale).toFixed(4))
            ],
            ['coalesce', ['feature-state', 'fadeAlpha'], 1]
          ]);
        }
        if (map.getLayer('owned-lands-floor-core')) {
          map.setPaintProperty('owned-lands-floor-core', 'line-opacity', [
            '*',
            [
              'case',
              ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
              0.92,
              Number((0.68 * otherAlphaScale).toFixed(4))
            ],
            ['coalesce', ['feature-state', 'fadeAlpha'], 1]
          ]);
        }
        if (map.getLayer('owned-lands-mint-boundary')) {
          map.setPaintProperty(
            'owned-lands-mint-boundary',
            'line-opacity',
            isMintLandView
              ? [
                  '*',
                  [
                    'case',
                    ['==', ['coalesce', ['feature-state', 'isMintLit'], 0], 1],
                    0,
                    MINT_OCCUPIED_BOUNDARY_OPACITY
                  ],
                  ['coalesce', ['feature-state', 'fadeAlpha'], 1]
                ]
              : 0
          );
        }
        if (map.getLayer('sculptures-3d-extrusion') && !threeLayerRef.current) {
          map.setPaintProperty('sculptures-3d-extrusion', 'fill-extrusion-opacity', Number((0.94 * otherAlphaScale).toFixed(4)));
        }
      } catch {
        // ignore if style is reloading
      }
    }
    // Keep floating pin DOM classes in immediate sync so selected / just-minted lands light up
    // on the very first render without waiting for the next WebGL frame.
    const pinMap = floatingPinMapRef.current;
    if (pinMap && pinMap.size > 0) {
      for (const [pid, info] of pinMap.entries()) {
        const el = info?.el;
        if (!el) continue;
        const isLit = Boolean(hasSelectedMintLitLand && pid === effectiveSelectedParcelId);
        el.classList.toggle('is-mint-lit', isLit);
        el.dataset.mintLit = isLit ? 'true' : 'false';
        if (isLit) {
          el.classList.add('is-focused');
          el.classList.remove('is-compact-name-only');
          el.dataset.focused = 'true';
          el.dataset.compactNameOnly = 'false';
          el.style.opacity = '1';
          el.style.zIndex = '32';
          const pillEl = el.querySelector('.map3d-land-label-pill');
          if (pillEl) {
            pillEl.classList.add('is-focused');
            pillEl.classList.remove('is-compact-name-only');
            pillEl.dataset.focused = 'true';
          }
        }
      }
    }
    drawWireframes();
  }, [isMintLandView, hasSelectedMintLitLand, effectiveSelectedParcelId, drawWireframes]);

  // Apply building extrusion toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    try {
      if (map.getLayer('building-3d')) {
        map.setPaintProperty(
          'building-3d',
          'fill-extrusion-opacity',
          showBuildings ? DEFAULT_BUILDING_3D_OPACITY : 0
        );
      }
    } catch {
      // ignore on fallback style
    }
  }, [showBuildings]);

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

  // Apply Terrarium 3D terrain toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    try {
      if (showTerrain && map.getSource('terrarium-dem')) {
        map.setTerrain({ source: 'terrarium-dem', exaggeration: 1.25 });
      } else {
        map.setTerrain(null);
      }
    } catch {
      // ignore if DEM blocked
    }
  }, [showTerrain]);

  // Disable left-click pan while Draw Land tool is active or while orbiting around a drawn land
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (isSpacePanHeld()) {
      map.dragPan.enable();
      return;
    }
    const shouldOrbitDrafts = draftParcels.length > 0 && draftCanvasDragMode === 'orbit';
    if (drawMode || shouldOrbitDrafts || sweepDrawRef.current) {
      map.dragPan.disable();
      if (!drawMode && !sweepDrawRef.current?.fromHold) {
        dragStartRef.current = null;
        edgePreviewRef.current = null;
        sweepDrawRef.current = null;
        dragPreviewRef.current = null;
        hoverDrawPreviewRef.current = null;
        setDrawStage('idle');
        drawWireframes();
      }
    } else if (!gizmoDragRef.current && !orbitDragRef.current) {
      map.dragPan.enable();
      dragStartRef.current = null;
      edgePreviewRef.current = null;
      sweepDrawRef.current = null;
      dragPreviewRef.current = null;
      hoverDrawPreviewRef.current = null;
      setDrawStage('idle');
      drawWireframes();
    }
  }, [drawMode, draftParcels.length, draftCanvasDragMode, drawWireframes]);

  // Clear stale hovered/dragged draft state when a draft is deleted, and immediately restore
  // the hover draw preview under the pointer when Draw Land mode auto-resumes.
  useEffect(() => {
    const validIds = new Set((draftParcels || []).map((d) => d?.id).filter(Boolean));
    let clearedHover = false;
    if (hoveredDraftIdRef.current && !validIds.has(hoveredDraftIdRef.current)) {
      hoveredDraftIdRef.current = '';
      setHoveredDraftId('');
      setActiveHandle('');
      setGizmoCursor('');
      setGizmoHint('');
      clearedHover = true;
    }
    if (gizmoDragRef.current?.draft?.id && !validIds.has(gizmoDragRef.current.draft.id)) {
      gizmoDragRef.current = null;
      setIsGizmoDragging(false);
    }
    if (drawMode && !hoveredDraftIdRef.current && lastPointerPosRef.current && mapRef.current) {
      try {
        const llHover = mapRef.current.unproject([
          lastPointerPosRef.current.px,
          lastPointerPosRef.current.py
        ]);
        if (llHover) {
          hoverDrawPreviewRef.current = {
            centerLat: Number(llHover.lat.toFixed(7)),
            centerLng: Number(llHover.lng.toFixed(7)),
            widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
            depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
            heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
            rotationDeg: normalizeRotationDeg(mapRef.current.getBearing())
          };
          if (!mouseDrawHoverSeenRef.current) {
            mouseDrawHoverSeenRef.current = true;
            setMouseDrawHoverSeen(true);
          }
          drawWireframes();
          return;
        }
      } catch {
        // ignore unproject errors during map teardown
      }
    }
    if (clearedHover) {
      drawWireframes();
    }
  }, [draftParcels, drawMode, drawWireframes]);

  useEffect(() => {
    const selectedUpper = String(selectedParcelId || '').toUpperCase();
    for (const [pid, pin] of floatingPinMapRef.current.entries()) {
      const el = pin?.el;
      if (!el) continue;
      const isFocusedPin = Boolean(selectedUpper && selectedUpper === pid);
      el.classList.toggle('is-focused', isFocusedPin);
      el.classList.toggle('is-compact-name-only', !isFocusedPin);
      el.dataset.focused = isFocusedPin ? 'true' : 'false';
      el.dataset.compactNameOnly = isFocusedPin ? 'false' : 'true';
      el.style.zIndex = isFocusedPin ? '26' : '';
      const pillEl = el.querySelector('.map3d-land-label-pill');
      if (pillEl) {
        pillEl.classList.toggle('is-focused', isFocusedPin);
        pillEl.classList.toggle('is-compact-name-only', !isFocusedPin);
        pillEl.dataset.focused = isFocusedPin ? 'true' : 'false';
      }
      const badgeEl = el.querySelector('[data-testid="map3d-land-label"]');
      if (badgeEl) {
        const labelLandName = badgeEl.dataset.landName || 'Land';
        const labelTheme = badgeEl.dataset.landThemeLabel || '';
        const themeSuffix = labelTheme ? ` (${labelTheme})` : '';
        badgeEl.dataset.focused = isFocusedPin ? 'true' : 'false';
        badgeEl.setAttribute(
          'aria-label',
          isFocusedPin
            ? `Open detailed view for ${labelLandName}`
            : `Zoom and select ${labelLandName}`
        );
        badgeEl.title = isFocusedPin
          ? `${labelLandName}${themeSuffix} — click again to open detailed view`
          : `${labelLandName}${themeSuffix} — click to zoom & select, click again for details`;
      }
    }
    drawWireframes();
  }, [selectedParcelId, drawWireframes]);

  // Respond cleanly to parent viewMode switches ('2d' | '3d' | 'isometric')
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (firstViewModeSyncRef.current) {
      firstViewModeSyncRef.current = false;
      return;
    }
    const hostCanvas = map.getCanvas?.();
    const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
    const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
    const activeDraft =
      (draftsRef.current || []).find((d) => d.id === selectedDraftIdRef.current) ||
      (draftsRef.current || [])[0] ||
      null;

    if (viewMode === '2d') {
      map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 550 });
    } else if (viewMode === '3d') {
      const targetPitch = map.getPitch() >= 25 ? map.getPitch() : 56;
      const targetBearing = Math.abs(map.getBearing()) >= 10 ? map.getBearing() : -35;
      const curZoom = map.getZoom();
      const draftFit = activeDraft
        ? computeDraft3DAutoFit(activeDraft, {
            viewportWidth: vw,
            viewportHeight: vh,
            pitchDeg: targetPitch,
            bearingDeg: targetBearing
          })
        : null;
      const nextZoom = draftFit
        ? Math.min(Math.max(curZoom, Math.min(16.5, draftFit.zoom)), draftFit.zoom)
        : Math.max(curZoom, 16.5);
      map.easeTo({
        pitch: targetPitch,
        bearing: targetBearing,
        zoom: nextZoom,
        ...(draftFit ? { padding: draftFit.padding } : {}),
        duration: 600
      });
    } else if (viewMode === 'isometric') {
      const curZoom = map.getZoom();
      const draftFit = activeDraft
        ? computeDraft3DAutoFit(activeDraft, {
            viewportWidth: vw,
            viewportHeight: vh,
            pitchDeg: 52,
            bearingDeg: -45
          })
        : null;
      const nextZoom = draftFit
        ? Math.min(Math.max(curZoom, Math.min(17, draftFit.zoom)), draftFit.zoom)
        : Math.max(curZoom, 17);
      map.easeTo({
        pitch: 52,
        bearing: -45,
        zoom: nextZoom,
        ...(draftFit ? { padding: draftFit.padding } : {}),
        duration: 600
      });
    }
  }, [viewMode]);

  // Auto-zoom out when drafting/growing a tall or wide land (sliders, Max Height, Max Limit Size, or new plot)
  // so the top rectangle & ↕ height handle never clip off the top of the map viewport.
  useEffect(() => {
    const map = mapRef.current;
    const activeDraft =
      (draftParcels || []).find((d) => d.id === selectedDraftId) ||
      (draftParcels || [])[0] ||
      null;
    if (!map || !activeDraft) {
      if (!activeDraft) {
        lastDraftAutoFitRef.current = { id: '', width: 0, depth: 0, height: 0, baseAlt: 0 };
        if (appliedDraftPaddingRef.current && map) {
          appliedDraftPaddingRef.current = false;
          map.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 240 });
        }
      }
      return;
    }

    const wM = Number(activeDraft.widthMeters || 0);
    const dM = Number(activeDraft.depthMeters || 0);
    const hM = Number(activeDraft.heightMeters || 0);
    const bM = Number(activeDraft.baseAltitudeM || 0);
    const prev = lastDraftAutoFitRef.current;
    const switchedDraft = prev.id !== activeDraft.id;
    const grew =
      !switchedDraft &&
      (hM > prev.height + 0.5 ||
        wM > prev.width + 1 ||
        dM > prev.depth + 1 ||
        bM > prev.baseAlt + 0.5);

    lastDraftAutoFitRef.current = { id: activeDraft.id, width: wM, depth: dM, height: hM, baseAlt: bM };

    if ((!switchedDraft && !grew) || gizmoDragRef.current || orbitDragRef.current) {
      return;
    }

    const hostCanvas = map.getCanvas?.();
    const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 0;
    const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 0;
    if (vw <= 0 || vh <= 0) return;

    const geom = computePrismScreenGeometry(map, maplibregl, activeDraft);
    const topMinY = geom
      ? Math.min(...geom.top.map((p) => p.y), geom.topCenter.y - HEIGHT_HANDLE_LIFT_PX)
      : -999;
    const isClipped =
      !geom ||
      topMinY < 42 ||
      geom.screenBounds.minX < 8 ||
      geom.screenBounds.maxX > vw - 8;
    if (!isClipped) return;

    const fit = computeDraft3DAutoFit(activeDraft, {
      viewportWidth: vw,
      viewportHeight: vh,
      pitchDeg: map.getPitch(),
      bearingDeg: map.getBearing()
    });
    if (!fit) return;

    const curZoom = map.getZoom();
    const targetZoom = Math.min(curZoom, fit.zoom);
    userAdjustedRef.current = true;
    if (hM >= 36) {
      appliedDraftPaddingRef.current = true;
    }
    map.easeTo({
      center: fit.center,
      zoom: targetZoom,
      ...(hM >= 36 ? { padding: fit.padding } : {}),
      duration: !geom ? 280 : 380,
      essential: true
    });
  }, [draftParcels, selectedDraftId]);

  // Fit initial view tightly to the perimeter of the closest available lands across the full width
  useEffect(() => {
    const map = mapRef.current;
    if (!map || userAdjustedRef.current) return;
    const closestFit = computeClosestLandsPerimeterFit({
      parcels,
      sculptures,
      location: userLocation
    });
    if (closestFit.boundsLngLat) {
      map.fitBounds(closestFit.boundsLngLat, {
        padding: { left: 18, right: 18, top: 68, bottom: 48 },
        maxZoom: 19.2,
        duration: 0,
        bearing: map.getBearing(),
        pitch: map.getPitch()
      });
      drawWireframes();
      return;
    }
    const valid = (sculptures || []).filter(
      (sc) => Number.isFinite(Number(sc.lat)) && Number.isFinite(Number(sc.lng))
    );
    if (valid.length === 1) {
      map.jumpTo({ center: [Number(valid[0].lng), Number(valid[0].lat)], zoom: 17.5 });
    } else if (valid.length > 1) {
      const bounds = new maplibregl.LngLatBounds();
      for (const sc of valid) bounds.extend([Number(sc.lng), Number(sc.lat)]);
      map.fitBounds(bounds, {
        padding: { left: 18, right: 18, top: 68, bottom: 48 },
        maxZoom: 19,
        duration: 0,
        bearing: map.getBearing(),
        pitch: map.getPitch()
      });
    }
  }, [parcels, sculptures, userLocation, drawWireframes]);

  // Render floating sculpture label pills strictly ABOVE wireframe & leader lines (z-index 10)
  // and keep the GPS user-location dot on the ground layer.
  useEffect(() => {
    const map = mapRef.current;
    const artLayer = floatingArtworkLayerRef.current;
    const artMap = floatingArtworkMapRef.current;

    for (const mk of markersRef.current) mk.remove();
    markersRef.current = [];
    for (const { el } of artMap.values()) {
      el.remove();
    }
    artMap.clear();

    if (artLayer) {
      const parcelArtworkCounts = new Map();
      const pendingPreviewParcelIds = new Set();
      for (const sc of sculptures || []) {
        if (!sc?.id || sc.hidden) continue;
        const pidKey = String(sc.parcelId || '').trim().toUpperCase();
        if (pidKey) {
          parcelArtworkCounts.set(pidKey, (parcelArtworkCounts.get(pidKey) || 0) + 1);
          if (sc.isPendingPreview) {
            pendingPreviewParcelIds.add(pidKey);
          }
        }
      }
      for (const sc of sculptures || []) {
        if (!sc?.id || sc.hidden) continue;
        const lat = Number(sc.lat);
        const lng = Number(sc.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const isSelected = sc.id === selectedSculptureId;
        const isPendingPreview = Boolean(sc.isPendingPreview);
        const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
        if (hasActive3dLandGateRef.current && !isPendingPreview) {
          if (active3dLandsZoomedOut) continue;
          if (pidUpper && !active3dLandIdsRef.current.has(pidUpper)) continue;
        }
        const parcelObjCount = pidUpper ? parcelArtworkCounts.get(pidUpper) || 1 : 1;
        const isLargeCallout = parcelObjCount < ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE;
        const isOwnedArtwork =
          !isPendingPreview && isSculptureOwnedByUser(sc, { user, ownedParcelIds });
        const canQuickApprovePending = Boolean(
          isPendingPreview && sc.pendingRequestId && hasPendingQuickActions
        );
        const hasActionBtns = !isPendingPreview || canQuickApprovePending;
        const iconEmoji = isPendingPreview ? '⏳' : isSelected ? '📍' : '🧊';
        const iconSize = isLargeCallout ? (isSelected ? 22 : 19) : isSelected ? 19 : 16;
        const emojiEntry = xeroemoji.get(iconEmoji);
        const el = document.createElement(hasActionBtns ? 'div' : 'button');
        if (!hasActionBtns) {
          el.type = 'button';
        } else {
          el.setAttribute('role', 'group');
          if (isOwnedArtwork) el.dataset.owner = 'true';
        }
        el.className = `map3d-sculpture-marker map3d-ui-stop ${
          isLargeCallout ? 'is-callout-lg' : 'is-callout-sm'
        } ${hasActionBtns ? 'is-has-actions' : ''} ${isSelected ? 'is-selected' : ''} ${
          isPendingPreview ? 'is-pending-preview' : ''
        } ${isOwnedArtwork ? 'is-owned' : ''}`.trim();
        el.dataset.sculptureId = sc.id;
        el.dataset.calloutSize = isLargeCallout ? 'large' : 'compact';
        el.dataset.testid = isPendingPreview ? 'map3d-preview-label' : 'map3d-artwork-label';
        if (isPendingPreview) {
          el.dataset.pendingPreview = 'true';
          if (sc.pendingRequestId) el.dataset.requestId = sc.pendingRequestId;
        }
        el.setAttribute(
          'aria-label',
          isPendingPreview
            ? `Preview pending sculpture: ${sc.title || sc.id} (needs approval)`
            : `View 3D artwork: ${sc.title || sc.id}`
        );

        const chainLinks = isPendingPreview ? null : getSculptureChainLinks(sc, config);
        if (chainLinks?.txUrl) {
          el.dataset.txUrl = chainLinks.txUrl;
        }
        const liveParcel = (parcelsRef.current || []).find(
          (p) => String(p?.parcelId || '').toUpperCase() === String(sc.parcelId || '').toUpperCase()
        );
        const landLabel = resolveLandDisplayName(
          {
            customName: liveParcel?.customName || sc.parcelName || '',
            displayName: liveParcel?.displayName || sc.landDisplayName || '',
            firstSculptureTitle: sc.title || '',
            placeName: sc.placeName || ''
          },
          { defaultName: 'Land' }
        );
        const assetMeta =
          sc.modelType === 'custom-3d'
            ? `${String(sc.customModel?.format || '3D').toUpperCase()} 3D Model`
            : `${sc.voxelCount || sc.voxels?.length || 0} blocks`;
        el.title = isPendingPreview
          ? `Preview (Pending Approval) — "${sc.title || '3D Artwork'}" on ${landLabel} (${assetMeta}). Click to inspect & approve.`
          : `View "${sc.title || '3D Artwork'}" in 3D (${landLabel} · ${assetMeta})`;

        const iconWrap = document.createElement('span');
        iconWrap.className = 'map3d-sculpture-icon';
        if (emojiEntry?.svgUrl) {
          const img = document.createElement('img');
          img.src = emojiEntry.svgUrl;
          img.alt = '';
          img.width = iconSize;
          img.height = iconSize;
          img.style.display = 'block';
          img.onerror = () => {
            iconWrap.textContent = iconEmoji;
          };
          iconWrap.appendChild(img);
        } else {
          iconWrap.textContent = iconEmoji;
        }
        el.appendChild(iconWrap);
        if (isPendingPreview) {
          const previewPill = document.createElement('span');
          previewPill.className = 'map-preview-pill';
          previewPill.dataset.testid = 'map-preview-badge';
          previewPill.textContent = 'Preview';
          el.appendChild(previewPill);
        }
        if (sc.title) {
          const labelSpan = document.createElement('span');
          labelSpan.className = 'map3d-sculpture-label';
          const rawTitle = String(sc.title).trim();
          labelSpan.textContent =
            rawTitle.length > 30 ? `${rawTitle.slice(0, 29).trimEnd()}…` : rawTitle;
          el.appendChild(labelSpan);
        }

        if (canQuickApprovePending) {
          const actionsWrap = document.createElement('span');
          actionsWrap.className = 'map3d-artwork-owner-actions map3d-preview-actions';
          const reqId = String(sc.pendingRequestId || sc.pendingRequest?.id || '').trim();
          const btnIconSize = isLargeCallout ? 14 : 12;
          const setEmojiIcon = (btnEl, emojiChar) => {
            btnEl.textContent = '';
            const svgUrl = xeroemoji.get(emojiChar)?.svgUrl || '';
            if (svgUrl) {
              const img = document.createElement('img');
              img.src = svgUrl;
              img.alt = '';
              img.width = btnIconSize;
              img.height = btnIconSize;
              img.style.width = `${btnIconSize}px`;
              img.style.height = `${btnIconSize}px`;
              img.style.objectFit = 'contain';
              img.style.display = 'block';
              img.setAttribute('aria-hidden', 'true');
              img.onerror = () => {
                btnEl.textContent = emojiChar;
              };
              btnEl.appendChild(img);
            } else {
              btnEl.textContent = emojiChar;
            }
          };

          if (typeof onApprovePendingPreviewRef.current === 'function') {
            const approveBtn = document.createElement('button');
            approveBtn.type = 'button';
            approveBtn.className = 'map3d-artwork-action-btn map3d-preview-approve-btn';
            approveBtn.dataset.testid = 'map3d-preview-approve-btn';
            approveBtn.dataset.sculptureId = sc.id;
            approveBtn.dataset.requestId = reqId;
            approveBtn.dataset.emoji = '✅';
            approveBtn.dataset.iconSize = String(btnIconSize);
            approveBtn.setAttribute('aria-label', `Approve ${sc.title || 'artwork'}`);
            approveBtn.title = `Approve "${sc.title || '3D Artwork'}"`;
            setEmojiIcon(approveBtn, '✅');
            approveBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            approveBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (pendingActionStateRef.current.busyId) return;
              onApprovePendingPreviewRef.current?.(sc);
            });
            actionsWrap.appendChild(approveBtn);
          }

          if (typeof onRejectPendingPreviewRef.current === 'function') {
            const rejectBtn = document.createElement('button');
            rejectBtn.type = 'button';
            rejectBtn.className = 'map3d-artwork-action-btn map3d-preview-reject-btn';
            rejectBtn.dataset.testid = 'map3d-preview-reject-btn';
            rejectBtn.dataset.sculptureId = sc.id;
            rejectBtn.dataset.requestId = reqId;
            rejectBtn.dataset.emoji = '❌';
            rejectBtn.dataset.iconSize = String(btnIconSize);
            rejectBtn.setAttribute('aria-label', `Reject ${sc.title || 'artwork'}`);
            rejectBtn.title = `Reject "${sc.title || '3D Artwork'}"`;
            setEmojiIcon(rejectBtn, '❌');
            rejectBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            rejectBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (pendingActionStateRef.current.busyId) return;
              onRejectPendingPreviewRef.current?.(sc);
            });
            actionsWrap.appendChild(rejectBtn);
          }

          el.appendChild(actionsWrap);
        } else if (hasActionBtns) {
          const actionsWrap = document.createElement('span');
          actionsWrap.className = 'map3d-artwork-owner-actions';
          if (isOwnedArtwork) {
            actionsWrap.dataset.testid = 'map3d-artwork-owner-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'map3d-artwork-action-btn';
            editBtn.dataset.testid = 'map3d-artwork-edit-btn';
            editBtn.dataset.sculptureId = sc.id;
            editBtn.setAttribute('aria-label', `Edit ${sc.title || 'artwork'}`);
            editBtn.title = `Edit "${sc.title || '3D Artwork'}"`;
            editBtn.textContent = '✏️';
            editBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            editBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              (onEditSculptureRef.current || onSelectSculptureRef.current)?.(sc);
            });
            actionsWrap.appendChild(editBtn);

            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'map3d-artwork-action-btn is-danger';
            deleteBtn.dataset.testid = 'map3d-artwork-delete-btn';
            deleteBtn.dataset.sculptureId = sc.id;
            deleteBtn.setAttribute('aria-label', `Delete ${sc.title || 'artwork'}`);
            deleteBtn.title = `Delete "${sc.title || '3D Artwork'}"`;
            deleteBtn.textContent = '🗑️';
            deleteBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            deleteBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              onDeleteSculptureRef.current?.(sc);
            });
            actionsWrap.appendChild(deleteBtn);
          }

          const detailsBtn = document.createElement('button');
          detailsBtn.type = 'button';
          detailsBtn.className = 'map3d-artwork-action-btn map3d-artwork-details-btn';
          detailsBtn.dataset.testid = 'map3d-artwork-details-btn';
          detailsBtn.dataset.sculptureId = sc.id;
          detailsBtn.setAttribute('aria-label', `Details for ${sc.title || 'artwork'}`);
          detailsBtn.title = `View details for "${sc.title || '3D Artwork'}"`;
          const eyesIconUrl = xeroemoji.get('👀')?.svgUrl || '';
          const eyesIconSize = isLargeCallout ? 15 : 13;
          if (eyesIconUrl) {
            const img = document.createElement('img');
            img.src = eyesIconUrl;
            img.alt = '';
            img.width = eyesIconSize;
            img.height = eyesIconSize;
            img.style.width = `${eyesIconSize}px`;
            img.style.height = `${eyesIconSize}px`;
            img.style.objectFit = 'contain';
            img.setAttribute('aria-hidden', 'true');
            detailsBtn.appendChild(img);
          } else {
            detailsBtn.textContent = '👀';
          }
          detailsBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
          detailsBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onSelectSculptureRef.current?.(sc);
          });
          actionsWrap.appendChild(detailsBtn);

          if (!pidUpper || !pendingPreviewParcelIds.has(pidUpper)) {
            const shareUrl =
              buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
            const shareArtBtn = document.createElement('button');
            shareArtBtn.type = 'button';
            shareArtBtn.className = 'map3d-artwork-action-btn map3d-artwork-share-btn';
            shareArtBtn.dataset.testid = 'map3d-artwork-share-btn';
            shareArtBtn.dataset.sculptureId = sc.id;
            if (shareUrl) shareArtBtn.dataset.shareUrl = shareUrl;
            shareArtBtn.setAttribute('aria-label', `Share ${sc.title || 'artwork'}`);
            shareArtBtn.title = `Share "${sc.title || '3D Artwork'}"`;
            const shareIconSize = isLargeCallout ? 15 : 13;
            shareArtBtn.innerHTML = buildShareIconSvgHtml(shareIconSize);
            shareArtBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            shareArtBtn.addEventListener('click', async (ev) => {
              ev.stopPropagation();
              const opened = openShareHub({
                kind: 'sculpture',
                sculptureId: sc.id,
                parcelId: sc.parcelId || '',
                title: sc.title || '3D Artwork',
                landName: sc.parcelName || '',
                shareUrl
              });
              if (!opened) {
                if (typeof onCopySculptureLinkRef.current === 'function') {
                  onCopySculptureLinkRef.current(sc);
                } else if (shareUrl) {
                  await copyToClipboard(shareUrl);
                  notifySettingsSaved(`Copied share link for "${sc.title || '3D Artwork'}"`);
                }
              }
            });
            actionsWrap.appendChild(shareArtBtn);
          }

          el.appendChild(actionsWrap);
        }

        el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onSelectSculptureRef.current?.(sc);
        });

        el.style.display = 'none';
        artLayer.appendChild(el);
        artMap.set(sc.id, { el, sculpture: sc });
      }
    }

    if (
      map &&
      userLocation &&
      Number.isFinite(Number(userLocation.lat)) &&
      Number.isFinite(Number(userLocation.lng))
    ) {
      const dot = document.createElement('div');
      dot.className = 'map3d-user-dot';
      dot.title = 'Your Location';
      const userMarker = new maplibregl.Marker({ element: dot, anchor: 'center' })
        .setLngLat([Number(userLocation.lng), Number(userLocation.lat)])
        .addTo(map);
      markersRef.current.push(userMarker);
    }

    drawWireframes();

    return () => {
      for (const mk of markersRef.current) mk.remove();
      markersRef.current = [];
      for (const { el } of artMap.values()) {
        el.remove();
      }
      artMap.clear();
    };
  }, [
    sculptures,
    parcels,
    user,
    ownedParcelIds,
    userLocation,
    selectedSculptureId,
    active3dLandIds,
    active3dLandsZoomedOut,
    config,
    hasPendingQuickActions,
    drawWireframes
  ]);

  // Synchronize busy / slow pending icon state onto floating 3D PREVIEW labels without remounting markers
  useEffect(() => {
    const artMap = floatingArtworkMapRef.current;
    if (!artMap || artMap.size === 0) return;
    const anyBusy = Boolean(pendingActionBusyId);
    const applyButtonIcon = (btn, showSpinner, emojiChar) => {
      if (!btn) return;
      const isShowingSpinner = btn.dataset.showingSpinner === '1';
      if (showSpinner && !isShowingSpinner) {
        btn.textContent = '';
        const spin = document.createElement('span');
        spin.className = 'map3d-preview-spinner';
        spin.dataset.testid = 'preview-label-pending-loader';
        spin.setAttribute('aria-hidden', 'true');
        btn.appendChild(spin);
        btn.dataset.showingSpinner = '1';
      } else if (!showSpinner && isShowingSpinner) {
        btn.textContent = '';
        const iconPx = Number(btn.dataset.iconSize) || 12;
        const svgUrl = xeroemoji.get(emojiChar)?.svgUrl || '';
        if (svgUrl) {
          const img = document.createElement('img');
          img.src = svgUrl;
          img.alt = '';
          img.width = iconPx;
          img.height = iconPx;
          img.style.width = `${iconPx}px`;
          img.style.height = `${iconPx}px`;
          img.style.objectFit = 'contain';
          img.style.display = 'block';
          img.setAttribute('aria-hidden', 'true');
          btn.appendChild(img);
        } else {
          btn.textContent = emojiChar;
        }
        delete btn.dataset.showingSpinner;
      }
    };
    for (const { el, sculpture: sc } of artMap.values()) {
      if (!sc?.isPendingPreview || !el) continue;
      const reqId = String(sc.pendingRequestId || sc.pendingRequest?.id || '').trim();
      const isThisBusy = Boolean(reqId && pendingActionBusyId === reqId);
      const isApproving = isThisBusy && pendingActionBusyType === 'approve';
      const isRejecting = isThisBusy && pendingActionBusyType === 'reject';
      const isSlowReject = Boolean(isRejecting && pendingActionSlowId === reqId);
      el.classList.toggle('is-pending-approving', isApproving);
      el.classList.toggle('is-pending-rejecting', isRejecting);
      el.classList.toggle('is-pending-slow', isSlowReject);
      if (isRejecting) el.dataset.pendingBusy = 'reject';
      else if (isApproving) el.dataset.pendingBusy = 'approve';
      else delete el.dataset.pendingBusy;
      if (isSlowReject) el.dataset.pendingSlow = '1';
      else delete el.dataset.pendingSlow;

      const approveBtn = el.querySelector('[data-testid="map3d-preview-approve-btn"]');
      const rejectBtn = el.querySelector('[data-testid="map3d-preview-reject-btn"]');
      if (approveBtn) {
        approveBtn.disabled = anyBusy;
        applyButtonIcon(approveBtn, isApproving, '✅');
      }
      if (rejectBtn) {
        rejectBtn.disabled = anyBusy;
        if (isSlowReject) rejectBtn.dataset.pendingSlow = '1';
        else delete rejectBtn.dataset.pendingSlow;
        applyButtonIcon(rejectBtn, isSlowReject, '❌');
      }
    }
  }, [pendingActionBusyId, pendingActionBusyType, pendingActionSlowId, sculptures, hasPendingQuickActions]);

  // Render floating action & label pins strictly above wireframes (+, Title, Copy Share Link for owned; Copy Link for public)
  useEffect(() => {
    const pinLayer = floatingPinsLayerRef.current;
    const pinMap = floatingPinMapRef.current;
    if (!pinLayer) return undefined;

    for (const mk of ownedMarkersRef.current) mk.remove();
    ownedMarkersRef.current = [];
    for (const { el } of pinMap.values()) {
      el.remove();
    }
    pinMap.clear();

    const ownedSet = new Set((ownedParcelIds || []).map((id) => String(id).toUpperCase()));
    const sculptureCountByParcel = new Map();
    const pendingPreviewParcelIds = new Set();
    for (const sc of sculptures || []) {
      if (!sc || sc.hidden) continue;
      const scPid = String(sc.parcelId || '').toUpperCase();
      if (!scPid) continue;
      if (sc.isPendingPreview) {
        pendingPreviewParcelIds.add(scPid);
        continue;
      }
      sculptureCountByParcel.set(scPid, (sculptureCountByParcel.get(scPid) || 0) + 1);
    }

    for (const p of parcels || []) {
      const pid = String(p?.parcelId || '').toUpperCase();
      if (!pid) continue;
      const isOwned = ownedSet.has(pid);
      const lat = Number(p?.volume?.centerLat ?? p?.centerLat ?? p?.bounds?.center?.[0]);
      const lng = Number(p?.volume?.centerLng ?? p?.centerLng ?? p?.bounds?.center?.[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const itemCount = Math.max(
        Number(p?.sculptureCount ?? 0) || 0,
        sculptureCountByParcel.get(pid) || 0
      );
      const isEmptyLand = itemCount === 0;
      const landName = resolveLandDisplayName(p, { defaultName: 'Land' });
      const effSelPinId = resolveEffectiveSelectedParcelId({
        selectedParcelId: selectedParcelIdRef.current,
        selectedDraftId: selectedDraftIdRef.current
      });
      const isFocusedLand = Boolean(effSelPinId && effSelPinId === pid);
      const isInitMintLit = Boolean(
        isMintLandViewRef.current && isFocusedLand && !drawModeRef.current && !isGizmoDraggingRef.current
      );
      const wrap = document.createElement('div');
      wrap.className = `map3d-owned-action-pin map3d-ui-stop ${
        isFocusedLand ? 'is-focused' : 'is-compact-name-only'
      } ${isInitMintLit ? 'is-mint-lit' : ''}`.trim();
      wrap.dataset.parcelId = pid;
      wrap.dataset.focused = isFocusedLand ? 'true' : 'false';
      wrap.dataset.mintLit = isInitMintLit ? 'true' : 'false';
      wrap.dataset.compactNameOnly = isFocusedLand ? 'false' : 'true';
      if (isInitMintLit) {
        wrap.style.zIndex = '32';
      } else if (isFocusedLand) {
        wrap.style.zIndex = '26';
      }

      const landTheme = resolveLandColorTheme(p);
      const isPublicAdd = isLandPubliclyAddable(p);
      const canAddModel = Boolean(
        onAdd3DItemForParcelRef.current && (isOwned || isPublicAdd)
      );

      let plusBtn = null;
      if (canAddModel) {
        plusBtn = document.createElement('button');
        plusBtn.type = 'button';
        plusBtn.className = `map3d-owned-plus-btn map3d-land-label-corner-plus map3d-ui-stop ${
          p?.frozen ? 'is-frozen' : ''
        } ${isOwned ? '' : 'is-public'}`.trim();
        plusBtn.dataset.testid = 'map3d-land-add-btn';
        plusBtn.dataset.parcelId = pid;
        plusBtn.setAttribute('aria-label', `Add 3D model to ${landName}`);
        plusBtn.title = p?.frozen
          ? `${landName} is Frozen — click + to unfreeze or add via prompt`
          : `Add a 3D model to ${landName}`;
        plusBtn.textContent = p?.frozen ? '+❄️' : '+';
        plusBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        plusBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onAdd3DItemForParcelRef.current?.(p);
        });
      }

      let titleBtn = null;
      if (isOwned) {
        titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'map3d-land-label-edit-btn map3d-ui-stop';
        titleBtn.dataset.testid = 'map3d-land-edit-btn';
        titleBtn.dataset.parcelId = pid;
        titleBtn.setAttribute('aria-label', `Edit title or info for ${landName}`);
        titleBtn.title = `Rename or describe ${landName}`;
        titleBtn.textContent = '✎';
        titleBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        titleBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onTitleParcelRef.current?.(p);
        });
      }

      const pillAnchor = document.createElement('div');
      pillAnchor.className = 'map3d-land-label-pill-anchor';

      const labelPill = document.createElement('div');
      labelPill.className = `map3d-land-label-pill map3d-ui-stop ${
        landTheme.needsHumanArt ? 'is-needs-human-art' : 'is-permanent-land'
      } ${isEmptyLand ? 'is-empty-land' : ''} ${
        isFocusedLand ? 'is-focused' : 'is-compact-name-only'
      }`.trim();
      labelPill.dataset.focused = isFocusedLand ? 'true' : 'false';
      labelPill.dataset.emptyLand = isEmptyLand ? 'true' : 'false';
      labelPill.dataset.landLifecycle = landTheme.status;
      labelPill.dataset.publicAdd = isPublicAdd ? 'true' : 'false';
      labelPill.style.setProperty('--land-tag-accent', landTheme.outerColor);
      labelPill.style.setProperty('--land-tag-text', landTheme.textColor);

      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'map3d-owned-plus-tag map3d-ui-stop';
      badge.dataset.testid = 'map3d-land-label';
      badge.dataset.parcelId = pid;
      badge.dataset.focused = isFocusedLand ? 'true' : 'false';
      badge.dataset.landName = landName;
      badge.dataset.landThemeLabel = landTheme.label;
      badge.textContent = formatSimpleLandLabel(p, null, { maxLength: 30 });
      badge.setAttribute(
        'aria-label',
        isFocusedLand ? `Open detailed view for ${landName}` : `Zoom and select ${landName}`
      );
      badge.title = isFocusedLand
        ? `${landName} (${landTheme.label}) — click again to open detailed view`
        : `${landName} (${landTheme.label}) — click to zoom & select, click again for details`;
      badge.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      badge.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onSelectParcelRef.current?.(p);
      });

      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = `map3d-parcel-share-btn map3d-land-label-share-btn map3d-ui-stop ${
        isOwned ? '' : 'is-public'
      } ${isEmptyLand ? 'is-empty-land' : ''}`.trim();
      shareBtn.dataset.testid = 'map3d-land-share-btn';
      shareBtn.dataset.parcelId = pid;
      shareBtn.setAttribute('aria-label', `Share ${landName}`);
      shareBtn.title = `Share ${landName} (link, X, Instagram, QR & more)`;
      shareBtn.innerHTML = buildShareIconSvgHtml(17);
      shareBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      shareBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const ogUrl =
          buildLandOgShareUrl({
            parcelId: pid,
            customName: p.customName || '',
            landName
          }) ||
          buildParcelShareUrl({
            origin: window.location.origin,
            pathname: window.location.pathname,
            parcelId: pid,
            customName: p.customName || '',
            compact: true
          });
        const opened = openShareHub({
          kind: 'land',
          parcelId: pid,
          parcel: p,
          title: landName,
          landName,
          subtitle: pid,
          shareUrl: ogUrl,
          isOwnLand: isOwned,
          onOpenQrModal: () => setQrPopupParcel(p)
        });
        if (!opened) {
          if (onCopyParcelShareLinkRef.current) {
            await onCopyParcelShareLinkRef.current(p);
          } else {
            await copyToClipboard(ogUrl);
          }
        }
      });

      const navAccess = evaluateMobileLandDirectionsAccess({
        parcel: p,
        userLocation: userLocationRef.current
      });
      const navCoords = resolveLandCoords(p);
      const navUrl =
        navAccess.withinDirectionsRange && navCoords
          ? navAccess.googleMapsUrl || buildGoogleMapsLandUrl(navCoords.lat, navCoords.lng)
          : '';
      let navLink = null;
      if (navUrl) {
        navLink = document.createElement('a');
        navLink.href = navUrl;
        navLink.target = '_blank';
        navLink.rel = 'noopener noreferrer';
        navLink.className = 'map3d-land-label-nav-btn map3d-ui-stop';
        navLink.dataset.testid = 'map3d-land-nav-btn';
        navLink.dataset.parcelId = pid;
        navLink.setAttribute('aria-label', `Navigate to ${landName}`);
        navLink.title = `Navigate to ${landName}`;
        const navIconUrl = xeroemoji.get('🧭')?.svgUrl || '';
        if (navIconUrl) {
          const img = document.createElement('img');
          img.src = navIconUrl;
          img.alt = '';
          img.setAttribute('aria-hidden', 'true');
          img.width = 18;
          img.height = 18;
          img.className = 'xero-icon';
          img.style.width = '18px';
          img.style.height = '18px';
          img.style.objectFit = 'contain';
          navLink.appendChild(img);
        } else {
          navLink.appendChild(document.createTextNode('🧭'));
        }
        navLink.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        navLink.addEventListener('click', (ev) => ev.stopPropagation());
      }

      const qrBtn = document.createElement('button');
      qrBtn.type = 'button';
      qrBtn.className = 'map3d-land-label-qr-btn map3d-ui-stop';
      qrBtn.dataset.testid = 'map3d-land-qr-btn';
      qrBtn.dataset.parcelId = pid;
      qrBtn.setAttribute('aria-label', `Scan QR code for mobile directions to ${landName}`);
      qrBtn.title = `Scan QR code on mobile camera for directions to ${landName}`;
      qrBtn.innerHTML = buildBarcodeIconSvgHtml(18);
      qrBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      qrBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setQrPopupParcel(p);
      });

      let detailsBtn = null;
      if (onOpenLandPreviewRef.current) {
        detailsBtn = document.createElement('button');
        detailsBtn.type = 'button';
        detailsBtn.className = 'map3d-land-label-details-btn map3d-ui-stop';
        detailsBtn.dataset.testid = 'map3d-land-details-btn';
        detailsBtn.dataset.parcelId = pid;
        detailsBtn.textContent = 'Details';
        detailsBtn.setAttribute('aria-label', `Details — open full preview for ${landName}`);
        detailsBtn.title = `Open full 3D preview & details for ${landName}`;
        detailsBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        detailsBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onOpenLandPreviewRef.current?.(p);
        });
      }

      const parcelInPreviewMode = pendingPreviewParcelIds.has(pid);
      const shareHighlightPidUpper = String(shareHighlightParcelId || '').trim().toUpperCase();
      const shouldHighlightShare = Boolean(
        !parcelInPreviewMode && shareHighlightPidUpper && pid === shareHighlightPidUpper
      );
      if (parcelInPreviewMode) {
        labelPill.classList.add('is-preview-mode');
        labelPill.dataset.previewMode = 'true';
      }
      if (shouldHighlightShare) {
        labelPill.classList.add('has-share-highlight');
        labelPill.dataset.shareHighlighted = 'true';
        shareBtn.classList.add('is-share-highlighted');
        shareBtn.dataset.shareHighlighted = 'true';
        shareBtn.title = `Model is live! Share ${landName}`;
      }
      const pillChildren = [badge];
      if (detailsBtn) pillChildren.push(detailsBtn);
      if (navLink) pillChildren.push(navLink);
      // Pencil sits inside the label directly before QR code; Plus circle floats on the top-right corner
      if (titleBtn) pillChildren.push(titleBtn);
      pillChildren.push(qrBtn);
      if (!parcelInPreviewMode) {
        pillChildren.push(shareBtn);
      }
      labelPill.append(...pillChildren);
      pillAnchor.appendChild(labelPill);
      if (plusBtn) pillAnchor.appendChild(plusBtn);
      wrap.appendChild(pillAnchor);
      wrap.style.display = 'none';
      pinLayer.appendChild(wrap);
      pinMap.set(pid, { el: wrap, parcel: p });
    }

    drawWireframes();

    return () => {
      for (const mk of ownedMarkersRef.current) mk.remove();
      ownedMarkersRef.current = [];
      for (const { el } of pinMap.values()) {
        el.remove();
      }
      pinMap.clear();
    };
  }, [parcels, sculptures, ownedParcelIds, shareHighlightParcelId, drawWireframes]);

  // Close search dropdown on outside click
  useEffect(() => {
    const onDocPointerDown = (e) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        searchSeqRef.current += 1;
        setSearchBusy(false);
        setSearchOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, []);

  const activeRegionMatch = useMemo(() => {
    if (!activeRegion) return null;
    return filterParcelsAndObjectsInRegion({
      parcels,
      sculptures,
      region: activeRegion,
      maxFeaturedLands: 12,
      maxObjectsPerLand: 3
    });
  }, [activeRegion, parcels, sculptures]);

  const frameRegionIsometrically = useCallback((regionSpec, { duration = 850, preferLandsBounds = true } = {}) => {
    const map = mapRef.current;
    const norm = normalizeRegionSpec(regionSpec);
    if (!map || !norm) return;
    const match = filterParcelsAndObjectsInRegion({
      parcels: parcelsRef.current || [],
      sculptures: sculpturesRef.current || [],
      region: norm,
      maxFeaturedLands: 12,
      maxObjectsPerLand: 3
    });
    const isArea = isAreaSearchCategory(norm.kind) || norm.kind === 'landmark';
    const targetVp =
      preferLandsBounds && isArea && match.totalLands > 0 && match.fittedViewport
        ? match.fittedViewport
        : norm.viewport;
    const hostCanvas = map.getCanvas?.();
    const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
    const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
    const regionPadding = computeDesktopMapFocusPadding({
      viewportWidth: vw,
      viewportHeight: vh,
      activeRegionCardOpen: true
    });
    userAdjustedRef.current = true;
    appliedDraftPaddingRef.current = false;

    if (
      targetVp &&
      Number.isFinite(targetVp.swLng) &&
      Number.isFinite(targetVp.swLat) &&
      Number.isFinite(targetVp.neLng) &&
      Number.isFinite(targetVp.neLat) &&
      isArea &&
      typeof map.fitBounds === 'function'
    ) {
      map.fitBounds(
        [
          [targetVp.swLng, targetVp.swLat],
          [targetVp.neLng, targetVp.neLat]
        ],
        {
          padding: regionPadding,
          maxZoom: match.totalLands === 1 ? 17.6 : 17.2,
          pitch: 54,
          bearing: -28,
          duration
        }
      );
    } else if (typeof map.flyTo === 'function') {
      map.flyTo({
        center: [Number(norm.lng), Number(norm.lat)],
        zoom: resolveZoomForSearchCategory(norm.kind),
        padding: regionPadding,
        pitch: 54,
        bearing: -28,
        duration
      });
    }

    searchPinMarkerRef.current?.remove();
    const pinEl = document.createElement('div');
    pinEl.className = 'map3d-search-pin';
    pinEl.title = norm.name || 'Searched location';
    const dot = document.createElement('span');
    dot.className = 'map3d-search-pin-dot';
    const tag = document.createElement('span');
    tag.className = 'map3d-search-pin-label';
    tag.textContent = norm.name || 'Found';
    pinEl.append(dot, tag);
    searchPinMarkerRef.current = new maplibregl.Marker({ element: pinEl, anchor: 'bottom' })
      .setLngLat([Number(norm.lng), Number(norm.lat)])
      .addTo(map);
  }, []);

  // Automatically frame shared `?region=...` deep links in isometric 3D once the map (and initial lands) load
  useEffect(() => {
    if (!activeRegion || !mapRef.current || initialRegionAutoFittedRef.current) return;
    if (!readInitialRegionDeepLink()) {
      initialRegionAutoFittedRef.current = true;
      return;
    }
    initialRegionAutoFittedRef.current = true;
    frameRegionIsometrically(activeRegion, { duration: 450, preferLandsBounds: true });
    if ((parcelsRef.current || []).length > 0) {
      initialRegionParcelRefitDoneRef.current = true;
    }
  }, [activeRegion, mapInstanceSeq, frameRegionIsometrically]);

  useEffect(() => {
    if (
      !activeRegion ||
      !mapRef.current ||
      !initialRegionAutoFittedRef.current ||
      initialRegionParcelRefitDoneRef.current ||
      !Array.isArray(parcels) ||
      parcels.length === 0
    ) {
      return;
    }
    initialRegionParcelRefitDoneRef.current = true;
    const match = filterParcelsAndObjectsInRegion({
      parcels,
      sculptures,
      region: activeRegion,
      maxFeaturedLands: 12,
      maxObjectsPerLand: 3
    });
    if (match.totalLands > 0) {
      frameRegionIsometrically(activeRegion, { duration: 650, preferLandsBounds: true });
    }
  }, [activeRegion, parcels, sculptures, frameRegionIsometrically]);

  const resolveSearchItemIfNeeded = useCallback(async (rawItem) => {
    if (!rawItem) return null;
    if (
      (rawItem.requiresResolve || !Number.isFinite(Number(rawItem.lat)) || !Number.isFinite(Number(rawItem.lng))) &&
      rawItem.placeId
    ) {
      const c = mapRef.current?.getCenter?.();
      const resolved = await api.resolvePlace(
        rawItem.placeId,
        c ? { lat: c.lat, lng: c.lng } : userLocationRef.current
      );
      if (resolved?.result) {
        return { ...rawItem, ...resolved.result };
      }
    }
    return rawItem;
  }, []);

  const handleOpenRegionShare = useCallback(
    async (rawItemOrSpec) => {
      try {
        setSearchBusy(true);
        const resolved = await resolveSearchItemIfNeeded(rawItemOrSpec);
        const built = buildRegionShareHubPayload(
          resolved,
          parcelsRef.current || [],
          sculpturesRef.current || []
        );
        if (!built?.payload) return;
        setActiveRegion(built.spec);
        setRegionListExpanded(true);
        setRegionLinkCopied(false);
        syncRegionUrlParams(built.spec);
        skipNextAutoSearchRef.current = true;
        setSearchQuery(built.spec.name);
        setSearchOpen(false);
        frameRegionIsometrically(built.spec, { duration: 650, preferLandsBounds: true });
        openShareHub(built.payload);
      } catch (err) {
        setSearchError(err?.message || 'Could not prepare area share link.');
      } finally {
        setSearchBusy(false);
      }
    },
    [resolveSearchItemIfNeeded, frameRegionIsometrically]
  );

  const handleCopyActiveRegionLink = useCallback(async () => {
    if (!activeRegion) return;
    const built = buildRegionShareHubPayload(
      activeRegion,
      parcelsRef.current || [],
      sculpturesRef.current || []
    );
    if (!built?.payload?.shareUrl) return;
    const ok = await copyToClipboard(built.payload.shareUrl);
    if (ok) {
      recordSharedItem(built.payload, 'copy');
      setRegionLinkCopied(true);
      notifySettingsSaved(`Copied share link for ${built.spec.name}`);
      setTimeout(() => setRegionLinkCopied(false), 1800);
    }
  }, [activeRegion]);

  const handleClearActiveRegion = useCallback(() => {
    setActiveRegion(null);
    setRegionLinkCopied(false);
    syncRegionUrlParams(null);
    searchPinMarkerRef.current?.remove();
    searchPinMarkerRef.current = null;
  }, []);

  // Live debounced dynamic autocomplete search (instant Lands, Regions, 3D Art + Google Maps / fallback geocoders)
  const executeSearch = useCallback(
    async (rawQuery, { autoJumpIfSubmit = false } = {}) => {
      const q = String(rawQuery || '').trim();
      if (q.length < 2) {
        setSearchResults([]);
        setSearchError('');
        setSearchOpen(false);
        setActiveSearchIdx(-1);
        return;
      }
      const seq = ++searchSeqRef.current;
      const c = mapRef.current?.getCenter?.();
      const bias = c ? { lat: c.lat, lng: c.lng } : userLocationRef.current;
      const curParcels = parcelsRef.current || [];
      const curSculptures = sculpturesRef.current || [];

      // Instant zero-latency client Region, Land & 3D Artwork matching while remote geocoding runs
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
      const instantLocal = mergeLandAndLocationResults(localLands, [], 8, localArts, mergeOpts);
      if (instantLocal.length > 0) {
        setSearchResults(instantLocal);
        setActiveSearchIdx(0);
        setSearchOpen(true);
        setSearchError('');
      }

      setSearchBusy(true);
      setSearchError('');
      try {
        const res = await api.searchLocations(q, bias, 8);
        if (seq !== searchSeqRef.current) return;
        const merged = mergeLandAndLocationResults(localLands, res?.results || [], 8, localArts, mergeOpts);
        setSearchResults(merged);
        setActiveSearchIdx(merged.length > 0 ? 0 : -1);
        setSearchOpen(true);
        if (merged.length === 0) {
          setSearchError('No matching land, city, county, state, business, or address found.');
        } else if (
          autoJumpIfSubmit &&
          (merged.length === 1 || isExactSearchItemMatch(merged[0], q))
        ) {
          jumpToSearchResultRef.current?.(merged[0]);
        }
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        if (instantLocal.length > 0) {
          setSearchResults(instantLocal);
          setActiveSearchIdx(0);
          setSearchOpen(true);
          if (
            autoJumpIfSubmit &&
            (instantLocal.length === 1 || isExactSearchItemMatch(instantLocal[0], q))
          ) {
            jumpToSearchResultRef.current?.(instantLocal[0]);
          }
        } else {
          setSearchError(err?.message || 'Location search unavailable.');
        }
      } finally {
        if (seq === searchSeqRef.current) setSearchBusy(false);
      }
    },
    []
  );

  useEffect(() => {
    if (skipNextAutoSearchRef.current) {
      skipNextAutoSearchRef.current = false;
      return undefined;
    }
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults((prev) => (prev.length ? [] : prev));
      setSearchError((prev) => (prev ? '' : prev));
      setSearchOpen((prev) => (prev ? false : prev));
      return undefined;
    }
    const timer = setTimeout(() => {
      executeSearch(q, { autoJumpIfSubmit: false });
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery, executeSearch]);

  const jumpToSearchResult = useCallback(async (rawItem) => {
    if (!rawItem) return;
    let item = rawItem;

    // Resolve Google Places Autocomplete predictions on selection
    if (
      (item.requiresResolve || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lng))) &&
      item.placeId
    ) {
      setSearchBusy(true);
      try {
        const c = mapRef.current?.getCenter?.();
        const resolved = await api.resolvePlace(
          item.placeId,
          c ? { lat: c.lat, lng: c.lng } : userLocationRef.current
        );
        if (resolved?.result) {
          item = { ...item, ...resolved.result };
        }
      } catch (err) {
        setSearchError(err?.message || 'Could not load place coordinates.');
        setSearchBusy(false);
        return;
      } finally {
        setSearchBusy(false);
      }
    }

    if (!Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lng))) return;
    skipNextAutoSearchRef.current = true;
    searchSeqRef.current += 1;
    setSearchBusy(false);
    setSearchQuery(item.label || '');
    setSearchResults([]);
    setSearchOpen(false);
    setSearchError('');
    setActiveSearchIdx(-1);
    userAdjustedRef.current = true;

    // Selecting an individual 3D artwork focuses its land & highlights it on the map.
    // Never fall through to a generic Location region card if the sculpture or parcel
    // isn't in the local client cache yet — fetch and hydrate it on demand.
    if (item.isSculpture || item.category === 'art') {
      handleClearActiveRegion();
      const sid = String(item.sculptureId || item.sculpture?.id || '').trim();
      const pidUpper = String(item.parcelId || item.sculpture?.parcelId || '').trim().toUpperCase();
      let matchedSc =
        item.sculpture ||
        (sculpturesRef.current || []).find((s) => String(s?.id || '') === sid) ||
        null;
      let hydratedParcel =
        (pidUpper
          ? (parcelsRef.current || []).find(
              (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
            )
          : null) || null;
      let hydratedSculptures = null;
      searchPinMarkerRef.current?.remove();
      searchPinMarkerRef.current = null;
      if ((!matchedSc && sid) || (!hydratedParcel && pidUpper)) {
        setSearchBusy(true);
        try {
          const [scRes, landRes] = await Promise.all([
            !matchedSc && sid && typeof api.getSculpture === 'function'
              ? api.getSculpture(sid).catch(() => null)
              : Promise.resolve(null),
            !hydratedParcel && pidUpper && typeof api.getLandDetail === 'function'
              ? api.getLandDetail(pidUpper).catch(() => null)
              : Promise.resolve(null)
          ]);
          if (scRes?.sculpture) matchedSc = scRes.sculpture;
          if (landRes?.parcel) hydratedParcel = landRes.parcel;
          if (Array.isArray(landRes?.sculptures)) {
            hydratedSculptures = landRes.sculptures;
            if (!matchedSc && sid) {
              matchedSc = landRes.sculptures.find((s) => String(s?.id || '') === sid) || null;
            }
          }
        } finally {
          setSearchBusy(false);
        }
      }
      const resolvedSc = matchedSc || buildFallbackSculptureFromSearchItem(item);
      if (resolvedSc) {
        if (typeof onNavigateSculptureRef.current === 'function') {
          onNavigateSculptureRef.current(resolvedSc, {
            hydratedParcel,
            hydratedSculptures
          });
          return;
        }
        if (typeof onSelectSculptureRef.current === 'function') {
          onSelectSculptureRef.current(resolvedSc);
          return;
        }
      }
      const artMap = mapRef.current;
      if (artMap && typeof artMap.flyTo === 'function') {
        const hostCanvas = artMap.getCanvas?.();
        const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
        const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
        artMap.flyTo({
          center: [Number(item.lng), Number(item.lat)],
          zoom: 18.2,
          padding: computeDesktopMapFocusPadding({
            viewportWidth: vw,
            viewportHeight: vh,
            activeRegionCardOpen: false
          }),
          pitch: viewModeRef.current === '2d' ? 0 : 54,
          bearing: viewModeRef.current === '2d' ? 0 : -45,
          duration: 550
        });
      }
      return;
    }

    // Selecting a Land directly focuses & selects that land on the 3D/2D map.
    // Never fall through to a generic Location region card when the land is missing from
    // the local cache (e.g. newly minted or stale tab) — fetch and hydrate it on demand.
    if (item.isVirtualLand || item.category === 'land') {
      handleClearActiveRegion();
      const pidUpper = String(item.parcelId || '').trim().toUpperCase();
      let matchedParcel =
        item.parcel ||
        (parcelsRef.current || []).find(
          (p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper
        ) ||
        null;
      let hydratedSculptures = null;
      searchPinMarkerRef.current?.remove();
      searchPinMarkerRef.current = null;
      if (!matchedParcel && pidUpper && typeof api.getLandDetail === 'function') {
        setSearchBusy(true);
        try {
          const detail = await api.getLandDetail(pidUpper).catch(() => null);
          if (detail?.parcel) matchedParcel = detail.parcel;
          if (Array.isArray(detail?.sculptures)) {
            hydratedSculptures = detail.sculptures;
          }
        } finally {
          setSearchBusy(false);
        }
      }
      const resolvedParcel = matchedParcel || buildFallbackParcelFromSearchItem(item);
      if (resolvedParcel) {
        if (typeof onNavigateParcelRef.current === 'function') {
          onNavigateParcelRef.current(resolvedParcel, { hydratedSculptures });
          return;
        }
        if (typeof onSelectParcelRef.current === 'function') {
          onSelectParcelRef.current(resolvedParcel);
          return;
        }
      }
      const landMap = mapRef.current;
      if (landMap && typeof landMap.flyTo === 'function') {
        const hostCanvas = landMap.getCanvas?.();
        const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
        const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
        landMap.flyTo({
          center: [Number(item.lng), Number(item.lat)],
          zoom: 18,
          padding: computeDesktopMapFocusPadding({
            viewportWidth: vw,
            viewportHeight: vh,
            activeRegionCardOpen: false
          }),
          pitch: viewModeRef.current === '2d' ? 0 : 54,
          bearing: viewModeRef.current === '2d' ? 0 : -45,
          duration: 550
        });
      }
      return;
    }

    const regionSpec = normalizeRegionSpec({
      ...item,
      name: item.displayTitle || buildRegionDisplayTitle(item) || item.label || 'Selected Area'
    });
    if (regionSpec) {
      initialRegionAutoFittedRef.current = true;
      initialRegionParcelRefitDoneRef.current = true;
      setActiveRegion(regionSpec);
      setRegionListExpanded(true);
      setRegionLinkCopied(false);
      setSearchQuery(regionSpec.name);
      syncRegionUrlParams(regionSpec);
      frameRegionIsometrically(regionSpec, { duration: 850, preferLandsBounds: true });
      return;
    }

    const map = mapRef.current;
    if (!map) return;

    map.flyTo({
      center: [Number(item.lng), Number(item.lat)],
      zoom: resolveZoomForSearchCategory(item.category),
      pitch: 54,
      bearing: -28,
      duration: 850
    });
  }, [frameRegionIsometrically, handleClearActiveRegion]);

  useEffect(() => {
    jumpToSearchResultRef.current = jumpToSearchResult;
  }, [jumpToSearchResult]);

  // Interactive 3D Gizmo Hit Testing (corner balls -> vertical rotation bars -> edge segment bars -> top Z bar -> body)
  function hitTestGizmoAtScreenPt(px, py) {
    const map = mapRef.current;
    if (!map) return null;

    const ordered = [...(draftsRef.current || [])].sort((a, b) =>
      a.id === selectedDraftIdRef.current ? -1 : b.id === selectedDraftIdRef.current ? 1 : 0
    );

    for (const d of ordered) {
      const geom = computePrismScreenGeometry(map, maplibregl, d);
      if (!geom) continue;

      // 1) Top Corner Balls -> scale width & depth (always checked ahead of floor handles)
      for (let i = 0; i < 4; i++) {
        const dTop = Math.hypot(px - geom.top[i].x, py - geom.top[i].y);
        if (dTop <= 12) {
          return {
            type: 'corner',
            index: i,
            draft: d,
            handleKey: `corner-${i}`,
            cursor: i % 2 === 0 ? 'nwse-resize' : 'nesw-resize',
            hint: 'Drag corner ball to scale'
          };
        }
      }

      // 2) Pronounced Center Z-Axis Up/Down Elevator Handle (orb + vertical stem above topCenter)
      if (geom.topCenter?.visible) {
        const liftPt = { x: geom.topCenter.x, y: geom.topCenter.y - HEIGHT_HANDLE_LIFT_PX };
        const dOrb = Math.hypot(px - liftPt.x, py - liftPt.y);
        const stemSeg = distPointToSegment(px, py, geom.topCenter, liftPt);
        if (dOrb <= 20 || stemSeg.dist <= 11) {
          return {
            type: 'height',
            index: 0,
            draft: d,
            handleKey: 'height',
            cursor: 'ns-resize',
            hint: `Pull up / down to adjust height (${formatShortLength(d.heightMeters, unitSystemRef.current, { decimals: 0 })})`
          };
        }
      }

      // 2b) Top Rim Bars -> pull up / down to raise or lower the cube's height (in 3D/Isometric views)
      for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        const topMid = lerpPt(geom.top[i], geom.top[next], 0.5);
        const botMid = lerpPt(geom.bottom[i], geom.bottom[next], 0.5);
        const topBottomSep = Math.hypot(topMid.x - botMid.x, topMid.y - botMid.y);
        if (topBottomSep < 6) continue;
        const segTop = distPointToSegment(px, py, geom.top[i], geom.top[next]);
        if (segTop.dist <= 11 && segTop.t >= 0.14 && segTop.t <= 0.86) {
          return {
            type: 'height',
            index: i,
            draft: d,
            handleKey: `top-bar-${i}`,
            cursor: 'ns-resize',
            hint: `Pull top bar up / down to raise or lower height (${formatShortLength(d.heightMeters, unitSystemRef.current, { decimals: 0 })})`
          };
        }
      }

      // 2c) Bottom Corner Balls -> scale width & depth (after top rim & elevator handle)
      for (let i = 0; i < 4; i++) {
        const dBot = Math.hypot(px - geom.bottom[i].x, py - geom.bottom[i].y);
        if (dBot <= 13) {
          return {
            type: 'corner',
            index: i,
            draft: d,
            handleKey: `corner-${i}`,
            cursor: i % 2 === 0 ? 'nwse-resize' : 'nesw-resize',
            hint: 'Drag corner ball to scale'
          };
        }
      }

      // 3) Vertical Corner Bars -> hold & move to rotate the box
      for (let i = 0; i < 4; i++) {
        const seg = distPointToSegment(px, py, geom.bottom[i], geom.top[i]);
        if (seg.dist <= 11 && seg.t >= 0.14 && seg.t <= 0.86) {
          return {
            type: 'vbar',
            index: i,
            draft: d,
            handleKey: `vbar-${i}`,
            cursor: 'grab',
            hint: `Hold & drag vertical bar to rotate (${Math.round(d.rotationDeg || 0)}°)`
          };
        }
      }

      // 4) Bottom Side Segment Bars -> stretch single footprint edge in/out
      for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        const segBot = distPointToSegment(px, py, geom.bottom[i], geom.bottom[next]);
        if (segBot.dist <= 10 && segBot.t >= 0.14 && segBot.t <= 0.86) {
          return {
            type: 'edge',
            index: i,
            draft: d,
            handleKey: `edge-${i}`,
            cursor: i % 2 === 0 ? 'ns-resize' : 'ew-resize',
            hint: 'Drag bottom side bar to stretch edge'
          };
        }
      }

      // 5) Interior Body -> select & move entire property
      let inside =
        pointInPolygon2D(px, py, geom.top) || pointInPolygon2D(px, py, geom.bottom);
      if (!inside) {
        for (let i = 0; i < 4; i++) {
          const next = (i + 1) % 4;
          const sideQuad = [geom.bottom[i], geom.bottom[next], geom.top[next], geom.top[i]];
          if (pointInPolygon2D(px, py, sideQuad)) {
            inside = true;
            break;
          }
        }
      }
      if (inside) {
        return {
          type: 'body',
          index: 0,
          draft: d,
          handleKey: 'body',
          cursor: 'move',
          hint: 'Drag to move property'
        };
      }
    }
    return null;
  }

  function hitTestClosestModelHitBox(px, py) {
    const boxes = renderedModelHitBoxesRef.current || [];
    for (const box of boxes) {
      if (px >= box.minX && px <= box.maxX && py >= box.minY && py <= box.maxY) {
        return box;
      }
    }
    return null;
  }

  function clearHoveredModelTooltip() {
    if (hoveredModelIdRef.current) {
      hoveredModelIdRef.current = '';
      setHoveredModelTooltip(null);
    }
  }

  function querySculpture3DAtScreenPt(px, py) {
    const boxHit = hitTestClosestModelHitBox(px, py);
    if (boxHit?.sculpture) return boxHit.sculpture;
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || !map.getLayer('sculptures-3d-extrusion')) return null;
    try {
      const hits = map.queryRenderedFeatures([px, py], { layers: ['sculptures-3d-extrusion'] });
      const scId = hits?.[0]?.properties?.sculptureId;
      if (!scId) return null;
      return (sculpturesRef.current || []).find((s) => s.id === scId) || null;
    } catch {
      return null;
    }
  }

  function hitTestMintedParcelAtScreenPt(px, py) {
    const map = mapRef.current;
    if (!map) return null;
    const mapZoom = Number(map.getZoom?.() ?? 16);
    let bestParcel = null;
    let bestScore = Infinity;

    for (const p of parcelsRef.current || []) {
      const vol =
        p?.volume ||
        (p?.bounds ? buildDefaultVolumeFromBounds(p.bounds, p.parcelId, p.geohash) : null);
      if (!vol) continue;
      const overviewScale = computeOverviewVisualScale({
        zoom: mapZoom,
        latitude: vol.centerLat,
        footprintMeters: Math.max(Number(vol.widthMeters || 14), Number(vol.depthMeters || 14))
      });
      const renderVol = scaleVolumeForOverview(vol, overviewScale);
      const geom = computePrismScreenGeometry(map, maplibregl, renderVol);
      const res = hitTestMintedParcelPrism(px, py, geom, 10);
      if (res?.hit) {
        const score = (res.onBoundary ? 0 : 100) + res.centerDist;
        if (score < bestScore) {
          bestScore = score;
          bestParcel = p;
        }
      }
    }
    if (bestParcel) return bestParcel;

    // Fallback to MapLibre 2D/extruded parcel layers when zoomed far out
    if (styleReadyRef.current) {
      const queryLayers = ['parcels-fill', 'parcels-outline'].filter((lid) => {
        try {
          return Boolean(map.getLayer(lid));
        } catch {
          return false;
        }
      });
      if (queryLayers.length > 0) {
        try {
          const hits = map.queryRenderedFeatures([px, py], { layers: queryLayers });
          const pid = String(hits?.[0]?.properties?.parcelId || '').toUpperCase();
          if (pid) {
            return (
              (parcelsRef.current || []).find(
                (p) => String(p?.parcelId || '').toUpperCase() === pid
              ) || null
            );
          }
        } catch {
          // ignore query errors while style loads
        }
      }
    }
    return null;
  }

  function resolveParcelWheelContext(parcel, mapZoom) {
    if (!parcel) return null;
    const vol =
      parcel?.volume ||
      (parcel?.bounds
        ? buildDefaultVolumeFromBounds(parcel.bounds, parcel.parcelId, parcel.geohash)
        : null);
    if (!vol) return null;
    const overviewScale = computeOverviewVisualScale({
      zoom: mapZoom,
      latitude: vol.centerLat,
      footprintMeters: Math.max(Number(vol.widthMeters || 14), Number(vol.depthMeters || 14))
    });
    return {
      vol,
      renderVol: scaleVolumeForOverview(vol, overviewScale),
      overviewScale
    };
  }

  resolveWheelTargetRef.current = ({ targetEl, px, py, map }) => {
    if (!map) return null;
    const mapZoom = Number(map.getZoom?.() ?? 16);
    const parcelByUpper = new Map();
    for (const p of parcelsRef.current || []) {
      const up = String(p?.parcelId || '').trim().toUpperCase();
      if (up) parcelByUpper.set(up, p);
    }
    const getParentContextForSculpture = (sc) => {
      const pid = String(sc?.parcelId || '').trim().toUpperCase();
      if (!pid) return null;
      return resolveParcelWheelContext(parcelByUpper.get(pid) || null, mapZoom);
    };

    // 1) Floating artwork/object label pill (sibling overlay above mapHostRef)
    const artEl =
      targetEl && typeof targetEl.closest === 'function'
        ? targetEl.closest('.map3d-sculpture-marker, [data-sculpture-id]')
        : null;
    if (
      artEl &&
      floatingArtworkLayerRef.current &&
      floatingArtworkLayerRef.current.contains(artEl)
    ) {
      const scId = String(artEl.dataset?.sculptureId || '').trim();
      const sc =
        floatingArtworkMapRef.current.get(scId)?.sculpture ||
        (sculpturesRef.current || []).find((s) => String(s?.id || '') === scId) ||
        null;
      if (sc) {
        const ctx = getParentContextForSculpture(sc);
        const span = resolveSculptureWorldSpan(sc, {
          liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
          parentVol: ctx?.vol || null,
          overviewScale: ctx?.overviewScale ?? 1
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

    // 2) Floating land label pill (sibling overlay above mapHostRef)
    const pinEl =
      targetEl && typeof targetEl.closest === 'function'
        ? targetEl.closest('.map3d-owned-action-pin, [data-parcel-id]')
        : null;
    if (pinEl && floatingPinsLayerRef.current && floatingPinsLayerRef.current.contains(pinEl)) {
      const pid = String(pinEl.dataset?.parcelId || '').trim().toUpperCase();
      const pCtx = pid ? resolveParcelWheelContext(parcelByUpper.get(pid) || null, mapZoom) : null;
      if (pCtx?.renderVol) {
        return resolveVolumeWorldAnchor(map, maplibregl, pCtx.renderVol, {
          kind: 'parcel-label',
          id: pid
        });
      }
    }

    // 3) Unminted 3D draft land box / gizmo handle under cursor
    const gizmoHit = hitTestGizmoAtScreenPt(px, py);
    if (gizmoHit?.draft) {
      return resolveVolumeWorldAnchor(map, maplibregl, gizmoHit.draft, {
        cursorY: py,
        kind: 'draft',
        id: gizmoHit.draft.id
      });
    }

    // 4) Closest rendered 3D model hit-box under cursor (fast path with cached coordinates)
    const closestBox = hitTestClosestModelHitBox(px, py);
    if (
      closestBox &&
      Number.isFinite(Number(closestBox.lng)) &&
      Number.isFinite(Number(closestBox.lat))
    ) {
      return {
        kind: 'sculpture',
        id: closestBox.scId,
        lng: Number(closestBox.lng),
        lat: Number(closestBox.lat),
        altitudeMeters: interpolateTargetAltitude({
          cursorY: py,
          topY: closestBox.topY,
          botY: closestBox.botY,
          baseAlt: closestBox.baseAlt,
          topAlt: closestBox.topAlt
        })
      };
    }

    // 5) Any other visible 3D sculpture / object (beyond closest 5) or extrusion under cursor
    const scAnchor = hitTestSculptureWorldAnchorAtScreenPt(
      map,
      maplibregl,
      sculpturesRef.current || [],
      px,
      py,
      {
        getTransform: (id) => threeLayerRef.current?.getTransform?.(id) || null,
        getParentContext: getParentContextForSculpture
      }
    );
    if (scAnchor) return scAnchor;

    const extrusionSc = querySculpture3DAtScreenPt(px, py);
    if (extrusionSc) {
      const scId = String(extrusionSc.id || '');
      const ctx = getParentContextForSculpture(extrusionSc);
      const span = resolveSculptureWorldSpan(extrusionSc, {
        liveTransform: threeLayerRef.current?.getTransform?.(scId) || null,
        parentVol: ctx?.vol || null,
        overviewScale: ctx?.overviewScale ?? 1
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

    // 6) Minted 3D land prism under cursor
    const parcelHit = hitTestMintedParcelAtScreenPt(px, py);
    if (parcelHit) {
      const pCtx = resolveParcelWheelContext(parcelHit, mapZoom);
      if (pCtx?.renderVol) {
        return resolveVolumeWorldAnchor(map, maplibregl, pCtx.renderVol, {
          cursorY: py,
          kind: 'parcel',
          id: parcelHit.parcelId
        });
      }
    }

    return null;
  };

  function cancelPendingHoldDraw() {
    const h = holdDrawRef.current;
    if (!h) return;
    if (h.timerId) clearTimeout(h.timerId);
    if (h.rafId) cancelAnimationFrame(h.rafId);
    holdDrawRef.current = null;
    setHoldDrawActive(false);
  }

  function resolveOrbitPivotDraft() {
    const list = draftsRef.current || [];
    if (list.length === 0) return null;
    const selectedId = selectedDraftIdRef.current;
    return list.find((d) => d.id === selectedId) || list[0] || null;
  }

  function finishOrbitDrag(targetEl = null) {
    const orb = orbitDragRef.current;
    if (!orb) return;
    orbitDragRef.current = null;
    const captureHost = targetEl || mapContainerRef.current;
    if (orb.active && captureHost && typeof captureHost.releasePointerCapture === 'function') {
      try {
        captureHost.releasePointerCapture(orb.pointerId);
      } catch {
        // ignore release errors
      }
    }
    const map = mapRef.current;
    if (map && orb.active) {
      const c = map.getCenter();
      onViewportChangeRef.current?.({
        lat: Number(c.lat.toFixed(6)),
        lng: Number(c.lng.toFixed(6)),
        zoom: Number(map.getZoom().toFixed(2)),
        bearing: normalizeRotationDeg(map.getBearing())
      });
    }
    setGizmoCursor('');
    setGizmoHint(isSpacePanHeld() ? '✋ Hand Pan — drag to pan map' : '');
    drawWireframes();
  }
  finishOrbitDragRef.current = finishOrbitDrag;

  function finishGizmoDrag(targetEl = null) {
    const g = gizmoDragRef.current;
    if (!g) return;
    gizmoDragRef.current = null;
    const captureHost = targetEl || mapContainerRef.current;
    if (
      g.pointerId !== undefined &&
      g.pointerId !== null &&
      captureHost &&
      typeof captureHost.releasePointerCapture === 'function'
    ) {
      try {
        captureHost.releasePointerCapture(g.pointerId);
      } catch {
        // ignore release errors
      }
    }
    setIsGizmoDragging(false);
    setActiveHandle('');
    onDraftGestureEndRef.current?.();
    const finishedDraftId = g.draft?.id || '';
    const finishedDraft = (draftsRef.current || []).find((d) => d.id === finishedDraftId);
    const committedHeight =
      g.type === 'height' && Number.isFinite(Number(g.currentHeightMeters))
        ? Number(g.currentHeightMeters)
        : Number(finishedDraft?.heightMeters || g.origHeightMeters || 0);
    if (finishedDraft || finishedDraftId) {
      lastDraftAutoFitRef.current = {
        id: finishedDraft?.id || finishedDraftId,
        width: Number(finishedDraft?.widthMeters || g.startDraft?.widthMeters || 0),
        depth: Number(finishedDraft?.depthMeters || g.startDraft?.depthMeters || 0),
        height: committedHeight,
        baseAlt: Number(finishedDraft?.baseAltitudeM || g.startDraft?.baseAltitudeM || 0)
      };
    }
    if (mapRef.current) {
      if (isSpacePanHeld()) {
        mapRef.current.dragPan.enable();
      } else if (
        !drawModeRef.current &&
        !(draftsRef.current.length > 0 && draftCanvasDragModeRef.current === 'orbit')
      ) {
        mapRef.current.dragPan.enable();
      }
    }
    setGizmoCursor('');
    setGizmoHint(isSpacePanHeld() ? '✋ Hand Pan — drag to pan map' : '');
    drawWireframes();
  }
  finishGizmoDragRef.current = finishGizmoDrag;

  function handleOverlayPointerDown(e) {
    if (!mapRef.current || !mapHostRef.current) return;
    // If a previous gizmo drag was somehow still open, clicking anywhere commits and locks
    // the desired height/transform immediately instead of mutating it further.
    if (gizmoDragRef.current) {
      finishGizmoDrag(e.currentTarget);
      if (e.button !== 0) return;
      return;
    }
    if (e.button !== 0) {
      if (sweepDrawRef.current || dragStartRef.current || edgePreviewRef.current) {
        dragStartRef.current = null;
        edgePreviewRef.current = null;
        sweepDrawRef.current = null;
        dragPreviewRef.current = null;
        setDrawStage('idle');
        setHoldDrawActive(false);
        setGizmoCursor('');
        setGizmoHint('');
        if (mapRef.current && !drawModeRef.current && !isSpacePanHeld()) {
          mapRef.current.dragPan.enable();
        }
        drawWireframes();
      }
      return;
    }
    if (e.target.closest('.map3d-ui-stop, .maplibregl-ctrl')) return;
    clearHoveredModelTooltip();

    // Priority 0: Universal Spacebar Hand-Pan — bypasses Draw Land, gizmo handles,
    // orbit-around-draft, and click targets so dragging anywhere pans the map smoothly
    // (without canceling or prematurely placing an active Stage 2 width sweep!).
    if (isSpacePanHeld()) {
      cancelPendingHoldDraw();
      pendingSculptureClickRef.current = null;
      pendingParcelClickRef.current = null;
      if (orbitDragRef.current) finishOrbitDrag(e.currentTarget);
      mapRef.current.dragPan?.enable?.();
      return;
    }

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (
      activeEl &&
      typeof activeEl.blur === 'function' &&
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(activeEl.tagName || '').toUpperCase())
    ) {
      activeEl.blur();
    }

    const rect = mapHostRef.current.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    lastPointerPosRef.current = { px, py };

    // Priority 0.5: Active Stage 2 Width Sweep -> click locks width & places the oriented land!
    if (sweepDrawRef.current) {
      const sw = sweepDrawRef.current;
      const llSweep = mapRef.current.unproject([px, py]);
      if (!llSweep) return;
      const box = computeEdgeSweptDraftBox({
        startLat: sw.startLat,
        startLng: sw.startLng,
        edgeEndLat: sw.edgeEndLat,
        edgeEndLng: sw.edgeEndLng,
        sweepLat: llSweep.lat,
        sweepLng: llSweep.lng,
        defaultSweepSide: dragPreviewRef.current?.anchorEdge?.sweepSide ?? 1,
        limits: LAND_VOLUME_LIMITS
      });
      sweepDrawRef.current = null;
      edgePreviewRef.current = null;
      dragPreviewRef.current = null;
      suppressNextPointerUpRef.current = true;
      setDrawStage('idle');
      setHoldDrawActive(false);
      setGizmoCursor('');
      setGizmoHint('');
      if (sw.fromHold && !drawModeRef.current && !isSpacePanHeld()) {
        mapRef.current.dragPan.enable();
      }
      dismissFirstLandDrawTip();
      onAddDraftRef.current?.({
        lat: box.centerLat,
        lng: box.centerLng,
        widthMeters: box.widthMeters,
        depthMeters: box.depthMeters,
        heightMeters: box.heightMeters,
        rotationDeg: box.rotationDeg
      });
      drawWireframes();
      return;
    }

    // Priority 1: Grab any existing unminted land or its gizmo handles (prevents drawing duplicate boxes on top!)
    const hit = hitTestGizmoAtScreenPt(px, py);
    if (hit) {
      cancelPendingHoldDraw();
      pendingSculptureClickRef.current = null;
      pendingParcelClickRef.current = null;
      const ll = mapRef.current.unproject([px, py]);
      if (!ll) return;
      if (selectedDraftIdRef.current !== hit.draft.id) {
        onSelectDraftRef.current?.(hit.draft.id);
      }
      setHoveredDraftId(hit.draft.id);
      setActiveHandle(hit.handleKey);
      setIsGizmoDragging(true);
      setGizmoCursor(hit.type === 'vbar' ? 'grabbing' : hit.cursor);
      setGizmoHint(hit.hint);
      mapRef.current.dragPan.disable();

      try {
        e.currentTarget?.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore synthetic pointer capture errors
      }

      const centerScreen = mapRef.current.project([hit.draft.centerLng, hit.draft.centerLat]);
      const startAngleRad = Math.atan2(py - centerScreen.y, px - centerScreen.x);
      const origHeightMeters = Number(hit.draft.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters);
      const hitGeom = computePrismScreenGeometry(mapRef.current, maplibregl, hit.draft);
      let heightMetersPerPx = 0.35;
      if (hitGeom && origHeightMeters > 0) {
        const verticalScreenPx =
          hitGeom.bottom.reduce(
            (sum, pt, idx) =>
              sum + Math.hypot(pt.x - hitGeom.top[idx].x, pt.y - hitGeom.top[idx].y),
            0
          ) / 4;
        if (verticalScreenPx >= 6) {
          heightMetersPerPx = Math.max(0.08, Math.min(2.5, origHeightMeters / verticalScreenPx));
        }
      }

      gizmoDragRef.current = {
        ...hit,
        pointerId: e.pointerId,
        pointerType: e.pointerType || 'mouse',
        startPx: px,
        startPy: py,
        lastPy: py,
        startLat: ll.lat,
        startLng: ll.lng,
        origLat: hit.draft.centerLat,
        origLng: hit.draft.centerLng,
        origRotationDeg: normalizeRotationDeg(hit.draft.rotationDeg || 0),
        origHeightMeters,
        currentHeightMeters: origHeightMeters,
        heightMetersPerPx,
        centerScreenX: centerScreen.x,
        centerScreenY: centerScreen.y,
        startAngleRad,
        startDraft: { ...hit.draft }
      };
      onDraftGestureStartRef.current?.(hit.draft.id, hit.type);
      drawWireframes();
      return;
    }

    // Clicking off a draft keeps its current height & transform cleanly without active handle highlights
    if (activeHandleRef.current) {
      setActiveHandle('');
    }
    if (hoveredDraftIdRef.current) {
      setHoveredDraftId('');
    }

    // Priority 2: Draw new oriented land — Stage 1: click & hold bottom-left corner, drag edge
    const ll = mapRef.current.unproject([px, py]);
    if (!ll) return;
    if (drawModeRef.current) {
      cancelPendingHoldDraw();
      pendingSculptureClickRef.current = null;
      pendingParcelClickRef.current = null;
      try {
        e.currentTarget?.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore synthetic pointer capture errors
      }
      dragStartRef.current = {
        x: px,
        y: py,
        lng: ll.lng,
        lat: ll.lat,
        fromHold: false,
        pointerId: e.pointerId,
        pointerType: e.pointerType || 'mouse'
      };
      edgePreviewRef.current = null;
      dragPreviewRef.current = null;
      setDrawStage('edge');
      return;
    }

    // Priority 3: Check if user clicked a rendered 3D sculpture on the map
    const scHit = querySculpture3DAtScreenPt(px, py);
    if (scHit) {
      cancelPendingHoldDraw();
      pendingSculptureClickRef.current = { sculpture: scHit, x: px, y: py };
      pendingParcelClickRef.current = null;
      return;
    }

    // Check if user clicked a minted land's 3D boundary or interior (opens detailed view on clean click)
    const parcelHit = hitTestMintedParcelAtScreenPt(px, py);
    pendingParcelClickRef.current = parcelHit ? { parcel: parcelHit, x: px, y: py } : null;

    // Priority 3.5: When user has drawn a land, click-and-drag on canvas rotates & tilts map around that drawn land
    if (draftsRef.current.length > 0 && !drawModeRef.current && draftCanvasDragModeRef.current === 'orbit') {
      if (e.shiftKey) {
        // Shift+drag temporarily pans while staying in Orbit Land mode
        shiftPanActiveRef.current = true;
        mapRef.current.dragPan.enable();
        return;
      }
      const pivotDraft = resolveOrbitPivotDraft();
      if (
        pivotDraft &&
        Number.isFinite(Number(pivotDraft.centerLat)) &&
        Number.isFinite(Number(pivotDraft.centerLng))
      ) {
        cancelPendingHoldDraw();
        pendingSculptureClickRef.current = null;
        const c = mapRef.current.getCenter();
        orbitDragRef.current = {
          active: false,
          pointerId: e.pointerId,
          startPx: px,
          startPy: py,
          startBearing: mapRef.current.getBearing(),
          startPitch: mapRef.current.getPitch(),
          startCenterLng: Number(c.lng),
          startCenterLat: Number(c.lat),
          pivotLng: Number(pivotDraft.centerLng),
          pivotLat: Number(pivotDraft.centerLat),
          pivotName: pivotDraft.customName?.trim() || 'drawn land'
        };
        return;
      }
    }

    // Clicking a minted land boundary/prism should open its detailed view cleanly without triggering hold-to-draw
    if (parcelHit) {
      cancelPendingHoldDraw();
      pendingSculptureClickRef.current = null;
      return;
    }

    // Priority 4: Hold down in 1 spot on the map (~380ms without dragging) -> start drawing a 3D cube!
    cancelPendingHoldDraw();
    pendingSculptureClickRef.current = null;
    const holdState = {
      startPx: px,
      startPy: py,
      lat: ll.lat,
      lng: ll.lng,
      startedAt: performance.now(),
      activated: false,
      timerId: null,
      rafId: 0
    };
    const tickCharge = () => {
      if (holdDrawRef.current !== holdState || holdState.activated) return;
      drawWireframes();
      holdState.rafId = requestAnimationFrame(tickCharge);
    };
    holdState.rafId = requestAnimationFrame(tickCharge);
    holdState.timerId = setTimeout(() => {
      if (holdDrawRef.current !== holdState || holdState.activated) return;
      holdState.activated = true;
      cancelAnimationFrame(holdState.rafId);
      const map = mapRef.current;
      if (!map) return;
      map.dragPan.disable();
      const camBearing = normalizeRotationDeg(map.getBearing());
      dragStartRef.current = {
        x: holdState.startPx,
        y: holdState.startPy,
        lng: holdState.lng,
        lat: holdState.lat,
        fromHold: true
      };
      dragPreviewRef.current = {
        centerLat: Number(holdState.lat.toFixed(7)),
        centerLng: Number(holdState.lng.toFixed(7)),
        widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
        depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
        heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
        rotationDeg: camBearing,
        hitLimit: false
      };
      setHoldDrawActive(true);
      setDrawStage('edge');
      setGizmoCursor('crosshair');
      setGizmoHint('Drag along bottom-left edge to set angle & length, release to sweep width');
      drawWireframes();
    }, HOLD_TO_DRAW_MS);
    holdDrawRef.current = holdState;
  }

  function handleOverlayPointerMove(e) {
    if (!mapRef.current || !mapHostRef.current) return;
    if (isSpacePanHeld() && !gizmoDragRef.current) {
      return;
    }
    if (
      !gizmoDragRef.current &&
      !orbitDragRef.current &&
      !dragStartRef.current &&
      !sweepDrawRef.current &&
      !holdDrawRef.current &&
      e.target.closest('.map3d-ui-stop, .maplibregl-ctrl')
    ) {
      clearHoveredModelTooltip();
      return;
    }

    const rect = mapHostRef.current.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    lastPointerPosRef.current = { px, py };

    // Active click-and-drag canvas orbit around the drawn land
    if (orbitDragRef.current) {
      if (e.buttons === 0) {
        finishOrbitDrag(e.currentTarget);
        return;
      }
      const orb = orbitDragRef.current;
      const dx = px - orb.startPx;
      const dy = py - orb.startPy;
      if (!orb.active && Math.hypot(dx, dy) < 4) return;
      if (!orb.active) {
        orb.active = true;
        pendingParcelClickRef.current = null;
        userAdjustedRef.current = true;
        try {
          e.currentTarget.setPointerCapture?.(orb.pointerId);
        } catch {
          // ignore synthetic pointer capture errors
        }
        setGizmoCursor('grabbing');
      }
      const deltaBearing = dx * 0.45;
      const nextBearing = orb.startBearing + deltaBearing;
      const nextPitch = Math.max(0, Math.min(65, orb.startPitch - dy * 0.25));
      const cosLat = Math.max(0.1, Math.cos((orb.pivotLat * Math.PI) / 180));
      const dx0 = (orb.startCenterLng - orb.pivotLng) * cosLat;
      const dy0 = orb.startCenterLat - orb.pivotLat;
      const theta = -(deltaBearing * Math.PI) / 180;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const dx1 = dx0 * cosT - dy0 * sinT;
      const dy1 = dx0 * sinT + dy0 * cosT;
      const nextCenterLng = orb.pivotLng + dx1 / cosLat;
      const nextCenterLat = orb.pivotLat + dy1;

      mapRef.current.jumpTo({
        center: [nextCenterLng, nextCenterLat],
        bearing: nextBearing,
        pitch: nextPitch
      });
      setBearingDeg(Math.round(nextBearing * 10) / 10);
      setPitchDeg(Math.round(nextPitch * 10) / 10);
      setGizmoHint(
        `🔄 Orbiting around ${orb.pivotName} · ${Math.round(normalizeRotationDeg(nextBearing))}° · Tilt ${Math.round(nextPitch)}°`
      );
      drawWireframes();
      return;
    }

    // Cancel pending 3D sculpture or minted land click if pointer dragged away
    if (pendingSculptureClickRef.current) {
      if (
        Math.hypot(
          px - pendingSculptureClickRef.current.x,
          py - pendingSculptureClickRef.current.y
        ) >= 6
      ) {
        pendingSculptureClickRef.current = null;
      }
    }
    if (pendingParcelClickRef.current) {
      if (
        Math.hypot(
          px - pendingParcelClickRef.current.x,
          py - pendingParcelClickRef.current.y
        ) >= 7
      ) {
        pendingParcelClickRef.current = null;
      }
    }

    // Cancel unactivated hold-to-draw if user starts dragging/panning map normally
    if (holdDrawRef.current && !holdDrawRef.current.activated) {
      if (
        Math.hypot(px - holdDrawRef.current.startPx, py - holdDrawRef.current.startPy) >= 6
      ) {
        cancelPendingHoldDraw();
        drawWireframes();
      } else {
        return;
      }
    }

    // Active gizmo handle manipulation
    if (gizmoDragRef.current) {
      const g = gizmoDragRef.current;
      // Never mutate height, rotation, or size when the primary mouse button is no longer held down
      // (prevents sticky drag dropping land height back down after releasing outside the map).
      const isMouseLike = (e.pointerType || g.pointerType || 'mouse') !== 'touch';
      if (isMouseLike && typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
        finishGizmoDrag(e.currentTarget);
        return;
      }

      if (g.type === 'vbar') {
        const curAngle = Math.atan2(py - g.centerScreenY, px - g.centerScreenX);
        const deltaDeg = ((curAngle - g.startAngleRad) * 180) / Math.PI;
        const nextRot = Math.round(normalizeRotationDeg(g.origRotationDeg + deltaDeg));
        onUpdateDraftRef.current?.(g.draft.id, { rotationDeg: nextRot });
        setGizmoHint(`Rotating ${nextRot}°`);
        drawWireframes();
        return;
      }
      if (g.type === 'height') {
        const maxHInfo = computeMaxHeightForFootprint({
          widthMeters: g.startDraft.widthMeters,
          depthMeters: g.startDraft.depthMeters,
          limits: LAND_VOLUME_LIMITS
        });
        const stepPy = (g.lastPy ?? g.startPy) - py;
        g.lastPy = py;
        const curMap = mapRef.current;
        let liveMPerPx = g.heightMetersPerPx || 0.35;
        if (curMap) {
          const probeCur = { ...g.startDraft, heightMeters: g.currentHeightMeters };
          const liveGeom = computePrismScreenGeometry(curMap, maplibregl, probeCur);
          if (liveGeom && g.currentHeightMeters > 0) {
            const vPx =
              liveGeom.bottom.reduce(
                (sum, pt, idx) =>
                  sum + Math.hypot(pt.x - liveGeom.top[idx].x, pt.y - liveGeom.top[idx].y),
                0
              ) / 4;
            if (vPx >= 6) {
              liveMPerPx = Math.max(0.08, Math.min(4.5, g.currentHeightMeters / vPx));
            }
          } else {
            const z = Number(curMap.getZoom?.() || 17);
            const pRad = (Math.max(12, Number(curMap.getPitch?.() || 52)) * Math.PI) / 180;
            const cosLat = Math.max(
              0.1,
              Math.cos((Number(g.startDraft.centerLat || 0) * Math.PI) / 180)
            );
            const mPerPxGround = (40075016.686 * cosLat) / (512 * Math.pow(2, z));
            liveMPerPx = Math.max(
              0.08,
              Math.min(4.5, mPerPxGround / Math.max(0.2, Math.sin(pRad)))
            );
          }
        }
        const nextHeight = Number(
          Math.max(
            LAND_VOLUME_LIMITS.minHeightMeters,
            Math.min(maxHInfo.heightMeters, (g.currentHeightMeters ?? g.origHeightMeters) + stepPy * liveMPerPx)
          ).toFixed(1)
        );
        g.currentHeightMeters = nextHeight;
        const nextZScale = Number((nextHeight / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3));
        onUpdateDraftRef.current?.(g.draft.id, { heightMeters: nextHeight, zScale: nextZScale });
        setGizmoHint(`Z Height: ${nextHeight}m (max ${Math.round(maxHInfo.heightMeters)}m)`);

        // Smoothly zoom out as the user drags the top rectangle upward so the roof & ↕ handle stay in view
        if (stepPy > 0 && curMap) {
          const hostCanvas = curMap.getCanvas?.();
          const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 0;
          const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 0;
          if (vw > 0 && vh > 0) {
            const probeNext = { ...g.startDraft, heightMeters: nextHeight };
            const nextGeom = computePrismScreenGeometry(curMap, maplibregl, probeNext);
            const topMinY = nextGeom
              ? Math.min(
                  ...nextGeom.top.map((p) => p.y),
                  nextGeom.topCenter.y - HEIGHT_HANDLE_LIFT_PX
                )
              : -999;
            if (topMinY < 82) {
              const fit = computeDraft3DAutoFit(probeNext, {
                viewportWidth: vw,
                viewportHeight: vh,
                pitchDeg: curMap.getPitch(),
                bearingDeg: curMap.getBearing()
              });
              if (fit) {
                const curZoom = curMap.getZoom();
                const targetZoom = Math.min(curZoom, fit.zoom);
                if (targetZoom < curZoom - 0.01 || !nextGeom) {
                  const blendZoom = !nextGeom
                    ? targetZoom
                    : Math.max(targetZoom, curZoom - Math.max(0.14, (curZoom - targetZoom) * 0.45));
                  userAdjustedRef.current = true;
                  appliedDraftPaddingRef.current = true;
                  curMap.jumpTo({
                    center: curMap.getCenter(),
                    zoom: blendZoom,
                    bearing: curMap.getBearing(),
                    pitch: curMap.getPitch(),
                    padding: fit.padding
                  });
                }
              }
            }
          }
        }
        drawWireframes();
        return;
      }

      const ll = mapRef.current.unproject([px, py]);
      if (!ll) return;

      if (g.type === 'body') {
        const nextLat = Number((g.origLat + (ll.lat - g.startLat)).toFixed(7));
        const nextLng = Number((g.origLng + (ll.lng - g.startLng)).toFixed(7));
        onUpdateDraftRef.current?.(g.draft.id, { centerLat: nextLat, centerLng: nextLng });
        setGizmoHint('Moving property');
      } else if (g.type === 'corner') {
        const patch = scaleDraftFromCorner({
          draft: g.startDraft,
          cornerIndex: g.index,
          pointerLat: ll.lat,
          pointerLng: ll.lng,
          limits: LAND_VOLUME_LIMITS
        });
        if (patch) {
          onUpdateDraftRef.current?.(g.draft.id, patch);
          setGizmoHint(`Scaling ${patch.widthMeters}×${patch.depthMeters}m`);
        }
      } else if (g.type === 'edge') {
        const patch = resizeDraftFromEdge({
          draft: g.startDraft,
          edgeIndex: g.index,
          pointerLat: ll.lat,
          pointerLng: ll.lng,
          limits: LAND_VOLUME_LIMITS
        });
        if (patch) {
          onUpdateDraftRef.current?.(g.draft.id, patch);
          setGizmoHint(`Resizing side ${patch.widthMeters}×${patch.depthMeters}m`);
        }
      }
      drawWireframes();
      return;
    }

    // Active Stage 2 Width Sweep — cursor moves freely to sweep perpendicular width on either side
    if (sweepDrawRef.current) {
      const sw = sweepDrawRef.current;
      const llSweep = mapRef.current.unproject([px, py]);
      if (!llSweep) return;
      const box = computeEdgeSweptDraftBox({
        startLat: sw.startLat,
        startLng: sw.startLng,
        edgeEndLat: sw.edgeEndLat,
        edgeEndLng: sw.edgeEndLng,
        sweepLat: llSweep.lat,
        sweepLng: llSweep.lng,
        defaultSweepSide: dragPreviewRef.current?.anchorEdge?.sweepSide ?? 1,
        limits: LAND_VOLUME_LIMITS
      });
      dragPreviewRef.current = box;
      edgePreviewRef.current = null;
      const dimsLabel = formatDimensionTriple(
        box.widthMeters,
        box.depthMeters,
        null,
        unitSystemRef.current,
        { compact: true }
      );
      setGizmoCursor('crosshair');
      setGizmoHint(
        `${dimsLabel} · ${Math.round(box.rotationDeg || 0)}° — Click to place (Esc to cancel)`
      );
      drawWireframes();
      return;
    }

    // Active Stage 1 Edge Drag — dragging from bottom-left corner A to B sets exact orientation & first side
    if ((drawModeRef.current || dragStartRef.current?.fromHold) && dragStartRef.current) {
      const dx = px - dragStartRef.current.x;
      const dy = py - dragStartRef.current.y;
      if (Math.hypot(dx, dy) < 6) {
        edgePreviewRef.current = null;
        if (!dragStartRef.current.fromHold) {
          dragPreviewRef.current = null;
        }
        drawWireframes();
        return;
      }
      const llEnd = mapRef.current.unproject([px, py]);
      if (!llEnd) return;
      const edge = computeEdgeLinePreview({
        startLat: dragStartRef.current.lat,
        startLng: dragStartRef.current.lng,
        endLat: llEnd.lat,
        endLng: llEnd.lng,
        limits: LAND_VOLUME_LIMITS
      });
      edgePreviewRef.current = edge;
      dragPreviewRef.current = null;
      const lenTxt = formatShortLength(edge.lengthMeters, unitSystemRef.current, { decimals: 0 });
      setGizmoCursor('crosshair');
      setGizmoHint(`Bottom-left edge ${lenTxt} · ${Math.round(edge.bearingDeg)}° — release to sweep width`);
      drawWireframes();
      return;
    }

    // Hover detection: hovering over any unminted land selects it & lights up its 3D controls
    const hit = hitTestGizmoAtScreenPt(px, py);
    if (hit) {
      clearHoveredModelTooltip();
      hoverDrawPreviewRef.current = null;
      if (hoveredDraftIdRef.current !== hit.draft.id) {
        setHoveredDraftId(hit.draft.id);
      }
      if (selectedDraftIdRef.current !== hit.draft.id) {
        onSelectDraftRef.current?.(hit.draft.id);
      }
      if (activeHandleRef.current !== hit.handleKey) {
        setActiveHandle(hit.handleKey);
      }
      setGizmoCursor(hit.cursor);
      setGizmoHint(hit.hint);
    } else {
      if (hoveredDraftIdRef.current || activeHandleRef.current) {
        setHoveredDraftId('');
        setActiveHandle('');
        setGizmoCursor('');
        setGizmoHint('');
      }
      if (drawModeRef.current) {
        clearHoveredModelTooltip();
        const llHover = mapRef.current.unproject([px, py]);
        if (llHover) {
          hoverDrawPreviewRef.current = {
            centerLat: Number(llHover.lat.toFixed(7)),
            centerLng: Number(llHover.lng.toFixed(7)),
            widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
            depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
            heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
            rotationDeg: normalizeRotationDeg(mapRef.current.getBearing())
          };
          if (!mouseDrawHoverSeenRef.current) {
            mouseDrawHoverSeenRef.current = true;
            setMouseDrawHoverSeen(true);
          }
          drawWireframes();
        }
      } else {
        if (hoverDrawPreviewRef.current) {
          hoverDrawPreviewRef.current = null;
          drawWireframes();
        }
        const closestHitBox = hitTestClosestModelHitBox(px, py);
        const hoveredSc = closestHitBox?.sculpture || querySculpture3DAtScreenPt(px, py);
        if (hoveredSc) {
          setGizmoCursor('pointer');
          const scId = String(hoveredSc.id || '');
          const matchedBox =
            closestHitBox ||
            (renderedModelHitBoxesRef.current || []).find((b) => b.scId === scId) ||
            null;
          const alreadyHasVisibleLabel = visibleArtworkLabelIdsRef.current.has(scId);
          if (matchedBox && !alreadyHasVisibleLabel) {
            if (gizmoHint) setGizmoHint('');
            if (hoveredModelIdRef.current !== scId) {
              hoveredModelIdRef.current = scId;
              setHoveredModelTooltip({
                sculptureId: scId,
                title: matchedBox.title,
                landName: matchedBox.landName,
                x: matchedBox.x,
                y: matchedBox.y
              });
            }
          } else {
            clearHoveredModelTooltip();
            setGizmoHint(`🧊 ${hoveredSc.title} · Click for 3D & metadata`);
          }
        } else {
          clearHoveredModelTooltip();
          const hoveredParcel = hitTestMintedParcelAtScreenPt(px, py);
          if (hoveredParcel) {
            const pName = resolveLandDisplayName(hoveredParcel, { defaultName: 'Land' });
            setGizmoCursor('pointer');
            setGizmoHint(`🗺️ ${pName} · Click for detailed view`);
          } else if (
            draftsRef.current.length > 0 &&
            draftCanvasDragModeRef.current === 'orbit'
          ) {
            if (gizmoCursor !== 'grab') setGizmoCursor('grab');
            if (gizmoHint && !gizmoHint.startsWith('🔄')) setGizmoHint('');
          } else if (gizmoCursor === 'pointer' || gizmoCursor === 'grab') {
            setGizmoCursor('');
            setGizmoHint('');
          }
        }
      }
    }
  }

  function handleOverlayPointerUp(e) {
    if (suppressNextPointerUpRef.current) {
      suppressNextPointerUpRef.current = false;
      return;
    }
    if (shiftPanActiveRef.current) {
      shiftPanActiveRef.current = false;
      if (
        mapRef.current &&
        (drawModeRef.current ||
          (draftsRef.current.length > 0 && draftCanvasDragModeRef.current === 'orbit'))
      ) {
        mapRef.current.dragPan.disable();
      }
      return;
    }

    if (orbitDragRef.current) {
      const wasActiveOrbit = Boolean(orbitDragRef.current.active);
      finishOrbitDrag(e.currentTarget);
      if (!wasActiveOrbit && pendingParcelClickRef.current) {
        const targetParcel = pendingParcelClickRef.current.parcel;
        pendingParcelClickRef.current = null;
        if (targetParcel) {
          onSelectParcelRef.current?.(targetParcel);
        }
      } else {
        pendingParcelClickRef.current = null;
      }
      return;
    }

    if (gizmoDragRef.current) {
      finishGizmoDrag(e.currentTarget);
      return;
    }

    // Complete direct click on a 3D sculpture mesh -> open full metadata modal
    if (pendingSculptureClickRef.current) {
      const targetSc = pendingSculptureClickRef.current.sculpture;
      pendingSculptureClickRef.current = null;
      pendingParcelClickRef.current = null;
      if (targetSc) {
        onSelectSculptureRef.current?.(targetSc);
      }
      return;
    }

    // Complete direct click on a minted land's 3D boundary or prism -> always open its detailed view
    if (pendingParcelClickRef.current) {
      const targetParcel = pendingParcelClickRef.current.parcel;
      pendingParcelClickRef.current = null;
      cancelPendingHoldDraw();
      if (targetParcel) {
        onSelectParcelRef.current?.(targetParcel);
      }
      return;
    }

    const wasHoldActivated = Boolean(holdDrawRef.current?.activated);
    cancelPendingHoldDraw();

    if (
      (!drawModeRef.current && !wasHoldActivated && !dragStartRef.current?.fromHold) ||
      !dragStartRef.current ||
      !mapRef.current ||
      !mapHostRef.current
    ) {
      drawWireframes();
      return;
    }

    const start = dragStartRef.current;
    dragStartRef.current = null;
    edgePreviewRef.current = null;
    dragPreviewRef.current = null;
    if (
      start.pointerId !== undefined &&
      start.pointerId !== null &&
      typeof e.currentTarget?.releasePointerCapture === 'function'
    ) {
      try {
        e.currentTarget.releasePointerCapture(start.pointerId);
      } catch {
        // ignore release errors
      }
    }

    const rect = mapHostRef.current.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    lastPointerPosRef.current = { px, py };
    const dist = Math.hypot(px - start.x, py - start.y);
    const camBearing = normalizeRotationDeg(mapRef.current.getBearing());

    if (dist < 6) {
      if (start.fromHold && !drawModeRef.current && !isSpacePanHeld()) {
        mapRef.current.dragPan.enable();
      }
      setDrawStage('idle');
      setGizmoCursor('');
      setGizmoHint('');
      const hit = hitTestGizmoAtScreenPt(px, py);
      if (hit) {
        onSelectDraftRef.current?.(hit.draft.id);
        drawWireframes();
        return;
      }
      dismissFirstLandDrawTip();
      onAddDraftRef.current?.({
        lat: start.lat,
        lng: start.lng,
        widthMeters: LAND_VOLUME_LIMITS.defaultWidthMeters,
        depthMeters: LAND_VOLUME_LIMITS.defaultDepthMeters,
        heightMeters: LAND_VOLUME_LIMITS.defaultHeightMeters,
        rotationDeg: camBearing
      });
    } else {
      const llEnd = mapRef.current.unproject([px, py]);
      if (llEnd) {
        const edge = computeEdgeLinePreview({
          startLat: start.lat,
          startLng: start.lng,
          endLat: llEnd.lat,
          endLng: llEnd.lng,
          limits: LAND_VOLUME_LIMITS
        });
        sweepDrawRef.current = {
          startLat: edge.startLat,
          startLng: edge.startLng,
          edgeEndLat: edge.endLat,
          edgeEndLng: edge.endLng,
          fromHold: Boolean(start.fromHold)
        };
        dragPreviewRef.current = computeEdgeSweptDraftBox({
          startLat: edge.startLat,
          startLng: edge.startLng,
          edgeEndLat: edge.endLat,
          edgeEndLng: edge.endLng,
          sweepLat: edge.endLat,
          sweepLng: edge.endLng,
          defaultSweepSide: 1,
          limits: LAND_VOLUME_LIMITS
        });
        if (!isSpacePanHeld()) {
          mapRef.current.dragPan.disable();
        }
        setDrawStage('sweep');
        setGizmoCursor('crosshair');
        setGizmoHint(
          `Angle locked (${Math.round(edge.bearingDeg)}°) — move sideways to set width, click to place`
        );
      } else {
        if (start.fromHold && !drawModeRef.current && !isSpacePanHeld()) {
          mapRef.current.dragPan.enable();
        }
        setDrawStage('idle');
        setGizmoCursor('');
        setGizmoHint('');
      }
    }
    drawWireframes();
  }

  async function handleSearchSubmit(ev) {
    ev?.preventDefault?.();
    if (searchOpen && searchResults.length > 0) {
      const target = searchResults[activeSearchIdx >= 0 ? activeSearchIdx : 0];
      if (target) {
        jumpToSearchResult(target);
        return;
      }
    }
    await executeSearch(searchQuery, { autoJumpIfSubmit: true });
  }

  function handleSearchKeyDown(e) {
    if (e.key === 'Escape') {
      searchSeqRef.current += 1;
      setSearchBusy(false);
      setSearchOpen(false);
      return;
    }
    if (!searchOpen || searchResults.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSearchIdx((prev) => (prev + 1) % searchResults.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSearchIdx((prev) => (prev <= 0 ? searchResults.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeSearchIdx >= 0 && searchResults[activeSearchIdx]) {
      e.preventDefault();
      jumpToSearchResult(searchResults[activeSearchIdx]);
    }
  }

  function handleFitActiveDraft() {
    const map = mapRef.current;
    const activeDraft =
      (draftsRef.current || []).find((d) => d.id === selectedDraftIdRef.current) ||
      (draftsRef.current || [])[0] ||
      null;
    if (!map || !activeDraft) return;
    const hostCanvas = map.getCanvas?.();
    const vw = hostCanvas?.clientWidth || mapHostRef.current?.clientWidth || 840;
    const vh = hostCanvas?.clientHeight || mapHostRef.current?.clientHeight || 540;
    const fit = computeDraft3DAutoFit(activeDraft, {
      viewportWidth: vw,
      viewportHeight: vh,
      pitchDeg: map.getPitch(),
      bearingDeg: map.getBearing()
    });
    if (!fit) return;
    userAdjustedRef.current = true;
    appliedDraftPaddingRef.current = true;
    map.easeTo({
      center: fit.center,
      zoom: fit.zoom,
      padding: fit.padding,
      duration: 460,
      essential: true
    });
  }

  function handleFitClosestLands() {
    const map = mapRef.current;
    if (!map) return;
    const closestFit = computeClosestLandsPerimeterFit({
      parcels,
      sculptures,
      location: userLocation
    });
    if (!closestFit.boundsLngLat) return;
    userAdjustedRef.current = false;
    map.fitBounds(closestFit.boundsLngLat, {
      padding: { left: 18, right: 18, top: 68, bottom: 48 },
      maxZoom: 19.2,
      duration: 500,
      bearing: map.getBearing(),
      pitch: map.getPitch()
    });
  }

  const handleFitClosestLandsRef = useRef(handleFitClosestLands);
  handleFitClosestLandsRef.current = handleFitClosestLands;
  const lastHomeResetTriggerRef = useRef(Number(homeResetTrigger || 0));
  useEffect(() => {
    const nextTrigger = Number(homeResetTrigger || 0);
    if (!nextTrigger || nextTrigger === lastHomeResetTriggerRef.current) return;
    lastHomeResetTriggerRef.current = nextTrigger;
    handleClearActiveRegion();
    setSearchQuery('');
    setSearchResults([]);
    setSearchError('');
    setSearchOpen(false);
    setActiveSearchIdx(-1);
    setQrPopupParcel(null);
    handleFitClosestLandsRef.current?.();
  }, [homeResetTrigger, handleClearActiveRegion]);

  // Cancel an active in-progress draw drag immediately on Escape
  useEffect(() => {
    const onGlobalPointerEnd = () => {
      if (gizmoDragRef.current) {
        finishGizmoDragRef.current?.(mapContainerRef.current);
      }
      if (orbitDragRef.current) {
        finishOrbitDragRef.current?.(mapContainerRef.current);
      }
    };
    window.addEventListener('pointerup', onGlobalPointerEnd, true);
    window.addEventListener('pointercancel', onGlobalPointerEnd, true);
    window.addEventListener('mouseup', onGlobalPointerEnd, true);
    window.addEventListener('blur', onGlobalPointerEnd);
    return () => {
      window.removeEventListener('pointerup', onGlobalPointerEnd, true);
      window.removeEventListener('pointercancel', onGlobalPointerEnd, true);
      window.removeEventListener('mouseup', onGlobalPointerEnd, true);
      window.removeEventListener('blur', onGlobalPointerEnd);
    };
  }, []);

  useEffect(() => {
    const onEscCancelDraw = (e) => {
      if (e.key !== 'Escape') return;
      if (gizmoDragRef.current) {
        finishGizmoDragRef.current?.(mapContainerRef.current);
      }
      if (orbitDragRef.current) {
        finishOrbitDragRef.current?.(mapContainerRef.current);
      }
      const hadActiveDrag = Boolean(
        dragStartRef.current ||
          edgePreviewRef.current ||
          sweepDrawRef.current ||
          dragPreviewRef.current ||
          holdDrawRef.current
      );
      if (!hadActiveDrag) return;
      e.preventDefault();
      if (holdDrawRef.current) {
        clearTimeout(holdDrawRef.current.timerId);
        if (holdDrawRef.current.rafId) cancelAnimationFrame(holdDrawRef.current.rafId);
        holdDrawRef.current = null;
      }
      dragStartRef.current = null;
      edgePreviewRef.current = null;
      sweepDrawRef.current = null;
      dragPreviewRef.current = null;
      setDrawStage('idle');
      setHoldDrawActive(false);
      setGizmoCursor('');
      setGizmoHint('');
      if (mapRef.current && !drawModeRef.current && !isSpacePanHeld()) {
        try {
          mapRef.current.dragPan.enable();
        } catch {
          // ignore
        }
      }
      drawWireframes();
    };
    window.addEventListener('keydown', onEscCancelDraw);
    return () => window.removeEventListener('keydown', onEscCancelDraw);
  }, [drawWireframes]);

  const landLifecycleCounts = useMemo(() => {
    let permanent = 0;
    let needsHumanArt = 0;
    for (const p of parcels || []) {
      const theme = resolveLandColorTheme(p);
      if (theme.needsHumanArt) needsHumanArt += 1;
      else permanent += 1;
    }
    return { permanent, needsHumanArt };
  }, [parcels]);

  function handleCenterOnUser() {
    const map = mapRef.current;
    if (!map || !userLocation) return;
    userAdjustedRef.current = true;
    map.flyTo({ center: [Number(userLocation.lng), Number(userLocation.lat)], zoom: 17, duration: 750 });
  }

  const isSearchPopupVisible = Boolean(
    searchOpen && (searchResults.length > 0 || Boolean(searchError))
  );

  return (
    <div
      ref={stageRef}
      className="map3d-stage"
      data-search-open={isSearchPopupVisible ? 'true' : 'false'}
      data-view-mode={viewMode}
      data-show-buildings={showBuildings ? 'on' : 'off'}
      data-show-terrain={showTerrain ? 'on' : 'off'}
      data-pitch={Math.round(pitchDeg)}
      data-bearing={Math.round(bearingDeg)}
      data-draw-mode={drawMode ? 'on' : 'off'}
      data-draw-stage={drawStage}
      data-mint-land-mode={isMintLandView ? 'on' : 'off'}
      data-other-lands-opacity={isMintLandView ? String(OTHER_LANDS_MINT_OPACITY) : '1'}
      data-mint-lit-parcel-id={hasSelectedMintLitLand ? effectiveSelectedParcelId : ''}
      data-canvas-drag={drawMode ? 'draw' : draftParcels.length > 0 ? draftCanvasDragMode : 'pan'}
      data-hold-draw={holdDrawActive ? 'active' : 'idle'}
      data-draft-count={draftParcels.length}
      data-owned-count={parcels.length}
      data-rendered-3d-sculptures={rendered3dSculptureCount}
      data-three-3d-models={loadedThree3dCount}
      data-active-3d-lands={active3dLandIds.join(',')}
      data-active-3d-land-count={String(active3dLandIds.length)}
      data-3d-zoomed-out={active3dLandsZoomedOut ? 'true' : 'false'}
      data-render-paused={renderPaused ? 'true' : 'false'}
      data-selected-draft-id={selectedDraftId || ''}
      data-selected-parcel-id={selectedParcelId || ''}
      data-focus-parcel-id={focusTarget?.parcelId || ''}
      data-focus-lat={Number.isFinite(Number(focusTarget?.lat)) ? String(focusTarget.lat) : ''}
      data-focus-lng={Number.isFinite(Number(focusTarget?.lng)) ? String(focusTarget.lng) : ''}
      data-focus-zoom={Number.isFinite(Number(focusTarget?.zoom)) ? String(focusTarget.zoom) : ''}
      data-map-zoom={liveCamera.zoom !== null ? String(liveCamera.zoom) : ''}
      data-map-center={
        liveCamera.lat !== null && liveCamera.lng !== null
          ? `${liveCamera.lat},${liveCamera.lng}`
          : ''
      }
      data-hovered-draft-id={hoveredDraftId || ''}
      data-active-handle={activeHandle || ''}
      style={{ display: 'flex', flexDirection: 'column', gap: 0, height: '100%', flex: 1, minHeight: 0 }}
    >
      {/* Main 3D WebGL Map + Synchronized Wireframe & Gizmo Overlay */}
      <div
        ref={mapContainerRef}
        className={`map-container ${drawMode && !hoveredDraftId ? 'is-draw-mode' : ''} ${
          isGizmoDragging || drawMode ? 'is-draft-interacting' : ''
        } ${isMintLandView ? 'is-mint-land-view' : ''} ${
          hasSelectedMintLitLand ? 'has-mint-lit-land' : ''
        }`.trim()}
        style={!spacePanActive && gizmoCursor ? { cursor: gizmoCursor } : undefined}
        onPointerDown={handleOverlayPointerDown}
        onPointerMove={handleOverlayPointerMove}
        onPointerUp={handleOverlayPointerUp}
        onPointerCancel={handleOverlayPointerUp}
        onLostPointerCapture={() => {
          if (gizmoDragRef.current) {
            finishGizmoDrag(mapContainerRef.current);
          }
          if (orbitDragRef.current) {
            finishOrbitDrag(mapContainerRef.current);
          }
        }}
        onPointerLeave={(e) => {
          lastPointerPosRef.current = null;
          clearHoveredModelTooltip();
          if (
            gizmoDragRef.current &&
            (e.pointerType || gizmoDragRef.current.pointerType || 'mouse') !== 'touch' &&
            typeof e.buttons === 'number' &&
            (e.buttons & 1) === 0
          ) {
            finishGizmoDrag(e.currentTarget);
          }
          if (hoverDrawPreviewRef.current) {
            hoverDrawPreviewRef.current = null;
            drawWireframes();
          }
        }}
      >
        <div ref={mapHostRef} style={{ width: '100%', height: '100%' }} />
        <canvas ref={wireCanvasRef} className="map3d-wireframe-canvas" aria-hidden="true" />
        <div
          ref={floatingPinsLayerRef}
          className="map3d-floating-pins-layer"
          data-testid="map3d-floating-pins-layer"
          data-mint-dimmed={isMintLandView ? (hasSelectedMintLitLand ? 'partial' : 'true') : 'false'}
        />
        <div
          ref={floatingArtworkLayerRef}
          className="map3d-floating-artwork-layer"
          data-testid="map3d-floating-artwork-layer"
          data-mint-dimmed={isMintLandView ? (hasSelectedMintLitLand ? 'partial' : 'true') : 'false'}
        />
        {!isSearchPopupVisible && !drawMode && hoveredModelTooltip && (
          <div
            className="map3d-model-hover-tooltip"
            data-testid="map3d-model-hover-tooltip"
            data-sculpture-id={hoveredModelTooltip.sculptureId}
            role="tooltip"
            style={{
              left: `${Math.round(hoveredModelTooltip.x)}px`,
              top: `${Math.round(hoveredModelTooltip.y)}px`
            }}
          >
            <span className="map3d-model-hover-tooltip-icon" aria-hidden="true">
              <XeroIcon emoji="🧊" size={12} />
            </span>
            <span className="map3d-model-hover-tooltip-text">
              <strong className="map3d-model-hover-tooltip-title">
                {hoveredModelTooltip.title}
              </strong>
              {hoveredModelTooltip.landName && (
                <span className="map3d-model-hover-tooltip-land">
                  {hoveredModelTooltip.landName}
                </span>
              )}
            </span>
          </div>
        )}
        {!isSearchPopupVisible && (
          <NeighborEdgeArrowsOverlay
            arrows={edgeTags}
            viewportWidth={edgeStageDims.width}
            viewportHeight={edgeStageDims.height}
            className="is-map3d-layer"
            onSelectParcel={(parcel) => {
              if (onNavigateParcelRef.current) onNavigateParcelRef.current(parcel);
              else onSelectParcelRef.current?.(parcel);
            }}
            onSelectSculpture={(sc) => {
              if (onNavigateSculptureRef.current) onNavigateSculptureRef.current(sc);
              else onSelectSculptureRef.current?.(sc);
            }}
          />
        )}

        {/* Compact Floating Search & Map Controls Directly On Map */}
        <div className="map3d-top-overlay map3d-ui-stop">
          <div ref={searchBoxRef} className="map3d-search-box">
            <form className="map3d-search-form" onSubmit={handleSearchSubmit}>
              <input
                type="text"
                className="input map3d-search-input"
                placeholder="Search lands, places, addresses, cities, counties, states…"
                aria-label="Search locations, intersections, or businesses"
                autoComplete="off"
                value={searchQuery}
                onFocus={() => {
                  if (searchResults.length > 0) setSearchOpen(true);
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  aria-label="Clear search"
                  onClick={() => {
                    searchSeqRef.current += 1;
                    setSearchBusy(false);
                    setSearchQuery('');
                    setSearchResults([]);
                    setSearchOpen(false);
                    setSearchError('');
                    handleClearActiveRegion();
                  }}
                >
                  ✕
                </button>
              )}
              <button
                type="submit"
                className={`btn btn-primary${searchBusy ? ' is-spray-pending' : ''}`}
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={searchBusy}
              >
                {searchBusy ? <SprayCanPendingLoader size={14} /> : 'Find'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="map3d-theme-toggle-btn"
                style={{ padding: '4px 7px', fontSize: 11.5, flexShrink: 0 }}
                title={isDarkMap ? 'Dark Map (click for Light)' : 'Light Map (click for Dark)'}
                aria-label={isDarkMap ? 'Switch map to Light Mode' : 'Switch map to Dark Mode'}
                onClick={toggleMapTheme}
              >
                <XeroIcon emoji={isDarkMap ? '🌙' : '☀️'} size={13} />
              </button>
            </form>
            {searchError && <div className="map3d-search-error">{searchError}</div>}
            {searchOpen && searchResults.length > 0 && (
              <div className="map3d-search-results" role="listbox" aria-label="Location search results">
                {searchResults.map((item, idx) => {
                  const distLabel = formatSearchDistance(item.distanceMeters, unitSystem);
                  const isLand = Boolean(item.isVirtualLand || item.category === 'land');
                  const isArt = Boolean(!isLand && (item.isSculpture || item.category === 'art'));
                  const isArea = Boolean(!isLand && !isArt && (item.isRegion || isAreaSearchCategory(item.category)));
                  const canShareArea = isShareableLocationResult(item);
                  const creator = isLand
                    ? resolveLandCreatorInfo(item)
                    : isArt
                    ? resolveSculptureCreatorInfo(item)
                    : null;
                  const metaSubtitle =
                    creator?.displayHandle
                      ? formatSearchItemMetaSubtitle(item.subtitle, creator.displayHandle)
                      : item.subtitle;
                  const areaCountLabel = isArea && Number.isFinite(Number(item.landCount))
                    ? formatRegionCountsLabel(item.landCount, item.sculptureCount)
                    : '';
                  const badgeText = isLand
                    ? 'Land'
                    : isArt
                    ? 'Art'
                    : item.areaLabel || formatLocationCategoryBadge(item.category);
                  const areaEmoji =
                    item.category === 'state' || item.category === 'country' || item.category === 'region'
                      ? '🧭'
                      : item.category === 'county'
                      ? '🗺️'
                      : '📍';
                  return (
                    <div
                      key={item.id}
                      className={`map3d-search-item-row ${idx === activeSearchIdx ? 'is-active' : ''} ${
                        isLand ? 'is-land-result' : isArt ? 'is-art-result' : isArea ? 'is-area-result' : ''
                      }`.trim()}
                      onMouseEnter={() => setActiveSearchIdx(idx)}
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={idx === activeSearchIdx}
                        data-search-kind={isLand ? 'land' : isArt ? 'art' : item.category || 'place'}
                        className={`map3d-search-item ${idx === activeSearchIdx ? 'is-active' : ''} ${
                          isLand ? 'is-land-result' : isArt ? 'is-art-result' : isArea ? 'is-area-result' : ''
                        }`.trim()}
                        onClick={() => jumpToSearchResult(item)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5, textAlign: 'left' }}>
                            <XeroIcon emoji={isLand ? '🗺️' : isArt ? '🧊' : areaEmoji} size={12} />
                            <span>{item.label}</span>
                          </strong>
                          <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexShrink: 0 }}>
                            {distLabel && <span className="mono" style={{ fontSize: 10, color: 'var(--accent)' }}>{distLabel}</span>}
                            <span
                              className={`badge ${isLand ? 'gold' : isArt ? 'art-badge' : isArea ? 'region-badge' : 'teal'}`}
                              style={{ fontSize: 10 }}
                            >
                              {badgeText}
                            </span>
                          </div>
                        </div>
                        <span className="map3d-search-subrow">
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
                      </button>
                      {canShareArea && (
                        <button
                          type="button"
                          className="map3d-search-share-btn"
                          data-testid="map3d-search-share-region-btn"
                          aria-label={`Share isometric view of ${item.label}`}
                          title={`Share isometric region view & X preview for ${item.label}`}
                          onMouseDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            handleOpenRegionShare(item);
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
            {!searchOpen && activeRegion && activeRegionMatch && (
              <div
                className="map3d-active-region-card"
                data-testid="map3d-active-region-card"
                role="region"
                aria-label={`Selected area: ${activeRegion.name}`}
              >
                <div className="map3d-active-region-head">
                  <div className="map3d-active-region-titles">
                    <div className="map3d-active-region-title-row">
                      <strong className="map3d-active-region-name">{activeRegion.name}</strong>
                      <span className="badge region-badge" style={{ fontSize: 9.5 }}>
                        {activeRegion.areaLabel || formatLocationCategoryBadge(activeRegion.kind)}
                      </span>
                    </div>
                    <span className="mono map3d-active-region-meta">
                      {[
                        activeRegion.subtitle,
                        formatRegionCountsLabel(activeRegionMatch.totalLands, activeRegionMatch.totalArtworks)
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs map3d-active-region-close"
                    data-testid="map3d-active-region-close-btn"
                    aria-label={`Clear selected area ${activeRegion.name}`}
                    title="Dismiss area view"
                    onClick={handleClearActiveRegion}
                  >
                    ✕
                  </button>
                </div>
                <div className="map3d-active-region-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    data-testid="map3d-active-region-share-btn"
                    onClick={() => handleOpenRegionShare(activeRegion)}
                    title="Open Share Hub with isometric area preview for X, Instagram & link sharing"
                  >
                    <ShareIcon size={12} /> Share Area
                  </button>
                  <button
                    type="button"
                    className={`btn btn-xs ${regionLinkCopied ? 'btn-primary is-copy-confirmed' : ''}`}
                    data-testid="map3d-active-region-copy-btn"
                    onClick={handleCopyActiveRegionLink}
                    title="Copy shareable link with full OG / X isometric preview"
                  >
                    {regionLinkCopied ? '✓ Copied' : 'Copy Link'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    data-testid="map3d-active-region-fit-btn"
                    onClick={() =>
                      frameRegionIsometrically(activeRegion, { duration: 700, preferLandsBounds: true })
                    }
                    title="Re-center isometric 3D view on lands in this area"
                  >
                    Iso View
                  </button>
                  {activeRegionMatch.totalLands > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => setRegionListExpanded((prev) => !prev)}
                      aria-expanded={regionListExpanded}
                    >
                      {regionListExpanded ? 'Hide' : `Lands (${activeRegionMatch.totalLands})`}
                    </button>
                  )}
                </div>
                {regionListExpanded && activeRegionMatch.lands.length > 0 && (
                  <div className="map3d-active-region-lands" data-testid="map3d-active-region-lands">
                    {activeRegionMatch.lands.slice(0, 8).map((entry) => {
                      const objPreview = entry.keyObjectTitles.slice(0, 2).join(', ');
                      const extraObjs = Math.max(0, entry.sculptureCount - Math.min(2, entry.keyObjectTitles.length));
                      return (
                        <button
                          key={entry.parcelId}
                          type="button"
                          className="map3d-active-region-land-chip"
                          onClick={() => {
                            handleClearActiveRegion();
                            skipNextAutoSearchRef.current = true;
                            setSearchQuery(entry.displayName || '');
                            if (onNavigateParcelRef.current) onNavigateParcelRef.current(entry.parcel);
                            else onSelectParcelRef.current?.(entry.parcel);
                          }}
                          title={`Jump to ${entry.displayName}${objPreview ? ` (${objPreview})` : ''}`}
                        >
                          <span className="map3d-active-region-land-name">{entry.displayName}</span>
                          <span className="mono map3d-active-region-land-objs">
                            {objPreview
                              ? `${objPreview}${extraObjs > 0 ? ` +${extraObjs}` : ''}`
                              : entry.sculptureCount > 0
                              ? `${entry.sculptureCount} art`
                              : 'Open land'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div
            className="map3d-floating-toolbar"
            data-testid="map3d-overlay-toolbar"
            role="toolbar"
            aria-label="Map controls"
          >
            <button
              type="button"
              className={`btn ${viewMode === '2d' ? 'btn-primary' : ''}`}
              onClick={() => onViewModeChange?.('2d')}
            >
              2D
            </button>
            <button
              type="button"
              className={`btn ${viewMode !== '2d' ? 'btn-primary' : ''}`}
              onClick={() => onViewModeChange?.('3d')}
            >
              3D
            </button>
            {mintLandMode && typeof onToggleDrawMode === 'function' && (
              <button
                type="button"
                className={`btn map3d-draw-target-btn ${drawMode ? 'btn-primary is-active' : 'is-ready'}`}
                data-testid="map3d-draw-tool-btn"
                aria-pressed={Boolean(drawMode)}
                aria-label={drawMode ? 'Land drawing target active — click to pause' : 'Select land drawing target tool'}
                title={drawMode ? 'Target draw cursor active — click or drag on the map to outline a land' : 'Re-select the target land drawing tool'}
                onClick={() => onToggleDrawMode()}
              >
                <XeroIcon emoji="🎯" size={14} alt="" />
                <span>{drawMode ? 'Drawing' : 'Draw Tool'}</span>
              </button>
            )}
            {draftParcels.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="map3d-fit-draft-btn"
                onClick={handleFitActiveDraft}
                title="Zoom out to frame the entire drafted land boundary including its top rectangle"
              >
                📐 Fit Draft
              </button>
            )}
            {parcels.length > 0 && (
              <button
                type="button"
                className="btn"
                onClick={handleFitClosestLands}
                title="Zoom in full-width on the perimeter of the closest lands"
              >
                <XeroIcon emoji="🗺️" size={12} /> Fit Lands
              </button>
            )}
            {userLocation && (
              <button
                type="button"
                className="btn is-square-icon"
                data-testid="map3d-me-btn"
                aria-label="Center map on my location"
                title="Center map on my location"
                onClick={handleCenterOnUser}
              >
                <XeroIcon emoji="📍" size={15} />
              </button>
            )}
            <InfoTip title="3D Map & Land Handles" mode="popover">
              <strong>Hold down</strong> in one spot on the map (or open <strong>Mint Land</strong>)
              and drag to draw a 3D cube — press <strong>Esc</strong> anytime to remove a drawn
              draft. Once drawn, <strong>click &amp; drag anywhere around the land</strong> to
              rotate &amp; tilt the 3D map around it (hold <strong>Shift+drag</strong> to pan). Drag{' '}
              <strong>corner balls</strong> to scale, <strong>side bars</strong> to stretch an edge,{' '}
              <strong>vertical gold bars</strong> to rotate, or the <strong>center ↕ orb</strong> to
              pull height up/down. <strong>Neon Pink</strong> lands are permanent;{' '}
              <strong>Amber</strong> lands need a human to place IRL AR artwork before their timer
              expires.
            </InfoTip>
          </div>
        </div>

        {/* First-time Mouse Target Guidance Pill — appears the first time user sees the mouse draw item */}
        {shouldShowFirstLandDrawPrompt({
          hasSeenTip: firstLandTipSeen,
          isDrawModeActive: Boolean(drawMode),
          hasMouseHoverPreview: mouseDrawHoverSeen,
          existingDraftCount: draftParcels.length
        }) && (
          <div
            className="map3d-first-land-draw-hint-wrap"
            data-testid="map3d-first-land-draw-hint"
            role="status"
            aria-live="polite"
          >
            <div className="map3d-first-land-draw-hint map3d-ui-stop">
              <span className="map3d-first-land-draw-hint-icon" aria-hidden="true">
                <XeroIcon emoji="🎯" size={18} alt="" />
              </span>
              <div className="map3d-first-land-draw-hint-copy">
                <strong>Draw your first land</strong>
                <span>Click or drag anywhere on the map with the target cursor to outline your first 3D land.</span>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                data-testid="map3d-first-land-draw-hint-dismiss"
                onClick={dismissFirstLandDrawTip}
              >
                Got it
              </button>
            </div>
          </div>
        )}

        {/* Live Gizmo Handle Feedback Pill */}
        {gizmoHint && (
          <div className="map3d-gizmo-pill map3d-ui-stop" role="status">
            {gizmoHint}
          </div>
        )}

        {/* Auto-Switched 3D Prompt Pill */}
        {autoSwitchedHint && (
          <div className="map3d-auto3d-pill map3d-ui-stop" role="status">
            <span>Switched to 3D mode</span>
            <button
              type="button"
              className="btn"
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => {
                onViewModeChange?.('2d');
                onDismissAuto3dHint?.();
              }}
            >
              Back to 2D
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => {
                onViewModeChange?.('isometric');
                onDismissAuto3dHint?.();
              }}
            >
              Angled
            </button>
            <button
              type="button"
              className="btn is-red-close-btn"
              style={{ padding: '2px 6px', fontSize: 11 }}
              aria-label="Dismiss 3D switch notice"
              onClick={() => onDismissAuto3dHint?.()}
            >
              <XeroIcon emoji="❌" size={11} />
            </button>
          </div>
        )}

        {/* Centered Brand Spray-Can Animation While 3D Models on Land Load */}
        {threeLoadingCount > 0 && (
          <div
            className="land-models-loading-center"
            data-testid="land-models-loading-indicator"
            data-loading-count={threeLoadingCount}
            role="status"
            aria-live="polite"
            aria-label={
              threeLoadingCount > 1
                ? `Loading ${threeLoadingCount} 3D models on land`
                : 'Loading 3D model on land'
            }
          >
            <div className="land-models-loading-orbit" aria-hidden="true">
              <span className="land-models-loading-pulse" />
              <SprayCanPendingLoader size={52} testId="land-models-spray-loader" />
            </div>
            <div className="land-models-loading-meta" data-testid="land-models-loading-meta">
              <span className="land-models-loading-text">
                {threeLoadingCount > 1
                  ? `Loading ${threeLoadingCount} 3D models`
                  : 'Loading 3D art'}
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

        {/* Bottom-Left Stack: Camera Snapshot Shortcut (shown only when > 1 snapshot exists) + Wireframe Legend */}
        <div className="map3d-bottom-left-dock">
          {showCameraSnapshotBtn && cameraSnapshotCount > 1 && typeof onOpenCameraSnapshots === 'function' && (
            <button
              type="button"
              className="desktop-camera-snapshot-fab map3d-ui-stop"
              data-testid="desktop-camera-snapshot-btn"
              aria-label="Open Camera Snapshot Mode"
              title="Camera Snapshot Mode — view, manage & launch AR snapshots"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCameraSnapshots();
              }}
            >
              <SnapshotCameraIcon size={22} />
              {cameraSnapshotCount > 0 && (
                <span
                  className="desktop-camera-snapshot-badge mono"
                  data-testid="desktop-camera-snapshot-badge"
                  aria-label={`${cameraSnapshotCount} saved snapshots`}
                >
                  {cameraSnapshotCount > 99 ? '99+' : cameraSnapshotCount}
                </span>
              )}
            </button>
          )}

          {/* Glowing Wireframe Color Legend */}
          <div className="map3d-legend map3d-ui-stop" data-testid="map3d-legend">
            <span className="map3d-legend-item">
              <span className="map3d-swatch is-considering" /> Draft ({draftParcels.length})
            </span>
            <span
              className="map3d-legend-item"
              data-testid="map3d-legend-permanent"
              title="Permanent lands minted with in-person human AR artwork (no expiry)"
            >
              <span className="map3d-swatch is-permanent" /> Permanent ({landLifecycleCounts.permanent})
            </span>
            <span
              className="map3d-legend-item"
              data-testid="map3d-legend-needs-human-art"
              title="Temporary lands waiting for a human to visit in person on Mobile AR and place artwork"
            >
              <span className="map3d-swatch is-needs-human-art" /> Needs Human Art (
              {landLifecycleCounts.needsHumanArt})
            </span>
            <span className="map3d-legend-item">
              <span className="map3d-swatch is-sculptures" /> Art ({sculptures.length})
            </span>
          </div>
        </div>
      </div>

      {qrPopupParcel && (
        <LandQrCodePopover parcel={qrPopupParcel} onClose={() => setQrPopupParcel(null)} />
      )}
    </div>
  );
}
