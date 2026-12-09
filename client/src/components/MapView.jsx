import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import xeroemoji from 'xeroemoji';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import { copyToClipboard } from '../utils/clipboard.js';
import {
  registerDesktopZoomableMap,
  zoomLeafletByDelta
} from '../utils/desktopMapPinchZoom.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { buildDefaultHudReservedRects } from '../utils/canvasLabelLayout.js';
import {
  plan2dLandLabelLayout,
  shouldShowFullSculpturePin
} from '../utils/map2dLabelLayout.js';
import { getSculptureChainLinks } from '../utils/chainLinks.js';
import {
  computeClosestLandsPerimeterFit,
  extractParcelPerimeterPoints,
  formatSimpleLandLabel,
  isLandPubliclyAddable,
  resolveLandColorTheme,
  resolveNeighborLand2dStyle
} from '../utils/landMapHelpers.js';
import {
  computeExpandedMobileMapFit,
  resolveParcelVolume
} from '../utils/landPreviewHelpers.js';
import {
  buildNeighborArrowsSignature,
  computeNeighborEdgeArrows
} from '../utils/neighborEdgeArrows.js';
import { useMeasurementUnits } from '../utils/measurementUnits.js';
import { getLeafletTileConfig, useMapTheme } from '../utils/mapTheme.js';
import {
  DEFAULT_HOME_2D_ZOOM,
  isSameHomeCameraView,
  normalizePinnedHomeView,
  resolveHomeViewTarget
} from '../utils/pinnedHomeView.js';
import { buildBarcodeIconSvgHtml } from './BarcodeIcon.jsx';
import { buildCopyLinkIconSvgHtml } from './CopyLinkIcon.jsx';
import InfoTip from './InfoTip.jsx';
import LandQrCodePopover from './LandQrCodePopover.jsx';
import MapLabelsToggleSwitch from './MapLabelsToggleSwitch.jsx';
import NeighborEdgeArrowsOverlay from './NeighborEdgeArrowsOverlay.jsx';
import XeroIcon from './XeroIcon.jsx';

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function MapView({
  sculptures = [],
  parcels = [],
  userLocation = null,
  pinnedHomeView = null,
  onGoHome = null,
  onPinHomeView = null,
  onClearSelectionForHome = null,
  focusArea = false,
  areaRadiusMeters = 5000,
  compact = false,
  selectedSculptureId = '',
  selectedParcelId = '',
  focusParcelTick = 0,
  resetViewTick = 0,
  initialView = null,
  onViewportChange = null,
  config = null,
  onSelectSculpture,
  onSelectParcel = null,
  onOpenLandPreview = null,
  onAdd3DItemForParcel = null,
  onToggle3D = null,
  isFullExpanded = false,
  hideFloatingButtons = false,
  onToggleFullMap = null,
  searchFocusLocation = null,
  showLabels = null,
  onToggleLabels = null
}) {
  const [internalShowLabels, setInternalShowLabels] = useState(true);
  const effectiveShowLabels = typeof showLabels === 'boolean' ? showLabels : internalShowLabels;
  const handleToggleLabels = useCallback(
    (nextVal) => {
      const next = typeof nextVal === 'boolean' ? nextVal : !effectiveShowLabels;
      if (typeof onToggleLabels === 'function') {
        onToggleLabels(next);
      } else {
        setInternalShowLabels(next);
      }
    },
    [effectiveShowLabels, onToggleLabels]
  );
  const stageRef = useRef(null);
  const mapHostRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const lastSearchFocusTsRef = useRef(0);
  const initialViewRef = useRef(initialView);
  const initialUserLocationRef = useRef(userLocation);
  const pinnedHomeViewRef = useRef(pinnedHomeView);
  pinnedHomeViewRef.current = pinnedHomeView;
  const initialHomeViewRef = useRef(null);
  const onGoHomeRef = useRef(onGoHome);
  onGoHomeRef.current = onGoHome;
  const onPinHomeViewRef = useRef(onPinHomeView);
  onPinHomeViewRef.current = onPinHomeView;
  const onClearSelectionForHomeRef = useRef(onClearSelectionForHome);
  onClearSelectionForHomeRef.current = onClearSelectionForHome;
  const onToggle3DRef = useRef(onToggle3D);
  onToggle3DRef.current = onToggle3D;
  const [liveCamera, setLiveCamera] = useState({ lat: null, lng: null, zoom: null });
  const onViewportChangeRef = useRef(onViewportChange);
  const onSelectParcelRef = useRef(onSelectParcel);
  const onOpenLandPreviewRef = useRef(onOpenLandPreview);
  onOpenLandPreviewRef.current = onOpenLandPreview;
  const onAdd3DItemForParcelRef = useRef(onAdd3DItemForParcel);
  onAdd3DItemForParcelRef.current = onAdd3DItemForParcel;
  const isFullExpandedRef = useRef(Boolean(isFullExpanded));
  const prevFullExpandedRef = useRef(Boolean(isFullExpanded));
  const parcelsRef = useRef(parcels);
  parcelsRef.current = parcels;
  const selectedParcelIdRef = useRef(selectedParcelId);
  selectedParcelIdRef.current = selectedParcelId;
  const lastHandledFocusTickRef = useRef(focusParcelTick);
  const lastHandledResetTickRef = useRef(resetViewTick);
  const hasInitialSavedView = Boolean(
    initialView &&
      Number.isFinite(Number(initialView.lat)) &&
      Number.isFinite(Number(initialView.lng)) &&
      Number.isFinite(Number(initialView.zoom))
  );
  const userAdjustedViewRef = useRef(Boolean(isFullExpanded || hasInitialSavedView));
  const userDraggedRef = useRef(hasInitialSavedView);
  const userMovePendingRef = useRef(false);
  const suppressViewSaveRef = useRef(false);
  const suppressTimerRef = useRef(null);
  const lastAutoBoundsRef = useRef(null);
  const clearSuppressAutoView = useCallback(() => {
    if (suppressTimerRef.current) {
      clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    suppressViewSaveRef.current = false;
  }, []);
  const beginSuppressAutoView = useCallback((durationMs = 80) => {
    if (suppressTimerRef.current) {
      clearTimeout(suppressTimerRef.current);
    }
    suppressViewSaveRef.current = true;
    suppressTimerRef.current = setTimeout(() => {
      suppressTimerRef.current = null;
      suppressViewSaveRef.current = false;
    }, durationMs);
  }, []);
  const [neighborArrows, setNeighborArrows] = useState([]);
  const [qrPopupParcel, setQrPopupParcel] = useState(null);
  const [labelDensity, setLabelDensity] = useState({
    visibleCount: 0,
    hiddenInViewCount: 0,
    totalInViewCount: 0
  });
  const [zoomDetailTier, setZoomDetailTier] = useState(0);
  const labelDensitySigRef = useRef('');
  const neighborArrowsSigRef = useRef('');
  const focusedArrowsContextRef = useRef({ focusedEntry: null, otherEntries: [] });
  const labelMarkersRef = useRef([]);
  const compactRef = useRef(Boolean(compact));
  compactRef.current = Boolean(compact);
  const { unitSystem } = useMeasurementUnits(userLocation);
  const unitSystemRef = useRef(unitSystem);
  const tileLayerRef = useRef(null);
  const { mapTheme, isDarkMap, toggleMapTheme } = useMapTheme();
  const mapThemeRef = useRef(mapTheme);
  useEffect(() => {
    unitSystemRef.current = unitSystem;
  }, [unitSystem]);
  useEffect(() => {
    mapThemeRef.current = mapTheme;
    const map = mapRef.current;
    if (!map) return;
    const hostEl = mapHostRef.current;
    if (hostEl) {
      hostEl.classList.toggle('is-map-light', mapTheme === 'light');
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
  }, [mapTheme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !searchFocusLocation) return;
    const ts = Number(searchFocusLocation.ts || 0);
    if (ts && ts <= lastSearchFocusTsRef.current) return;
    const lat = Number(searchFocusLocation.lat);
    const lng = Number(searchFocusLocation.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    lastSearchFocusTsRef.current = ts || Date.now();
    userAdjustedViewRef.current = true;
    userDraggedRef.current = true;
    userMovePendingRef.current = false;
    const vp = searchFocusLocation.viewport;
    beginSuppressAutoView(760);
    if (
      vp &&
      Number.isFinite(vp.swLat) &&
      Number.isFinite(vp.swLng) &&
      Number.isFinite(vp.neLat) &&
      Number.isFinite(vp.neLng) &&
      ['city', 'neighborhood', 'landmark'].includes(String(searchFocusLocation.category || '').toLowerCase()) &&
      typeof map.fitBounds === 'function'
    ) {
      map.fitBounds(
        [
          [vp.swLat, vp.swLng],
          [vp.neLat, vp.neLng]
        ],
        { padding: [24, 24], maxZoom: 17, animate: true }
      );
    } else if (typeof map.flyTo === 'function') {
      const z = String(searchFocusLocation.category || '').toLowerCase() === 'city' ? 12 : 17;
      map.flyTo([lat, lng], z, { duration: 0.7 });
    }
  }, [searchFocusLocation, beginSuppressAutoView]);

  const reposition2dLandLabels = useCallback(() => {
    const map = mapRef.current;
    const host = mapHostRef.current;
    const stage = stageRef.current || host;
    const entries = labelMarkersRef.current;
    if (!map || !host || !Array.isArray(entries) || entries.length === 0) {
      if (labelDensitySigRef.current !== '0:0:0') {
        labelDensitySigRef.current = '0:0:0';
        setLabelDensity({ visibleCount: 0, hiddenInViewCount: 0, totalInViewCount: 0 });
      }
      return;
    }

    const w = host.clientWidth || 0;
    const h = host.clientHeight || 0;
    const isNarrow = Boolean(compactRef.current || (w > 0 && w <= 768));

    // Measure live HUD controls inside the map stage so labels never cover toolbar, zoom +/-, or attribution
    const measuredReserved = [];
    if (stage && typeof stage.getBoundingClientRect === 'function' && w > 0 && h > 0) {
      const hostRect = host.getBoundingClientRect();
      const selectors = [
        '.map-compact-fab-row',
        '.leaflet-control-zoom',
        '.leaflet-control-attribution',
        '.map2d-label-density-pill'
      ];
      for (const sel of selectors) {
        const node = stage.querySelector(sel);
        if (!node || typeof node.getBoundingClientRect !== 'function') continue;
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          measuredReserved.push({
            x: r.left - hostRect.left,
            y: r.top - hostRect.top,
            w: r.width,
            h: r.height
          });
        }
      }
    }

    const layoutItems = [];
    const entryById = new Map();
    for (const item of entries) {
      const el = item.marker?.getElement?.();
      const pill = el?.querySelector?.('.map-land-simple-label');
      if (!el || !pill) continue;

      let northPt;
      let southPt;
      try {
        northPt = map.latLngToContainerPoint([item.northLat, item.lng]);
        southPt = map.latLngToContainerPoint([item.southLat, item.lng]);
      } catch {
        continue;
      }

      const defaultW = item.isSelected ? (isNarrow ? 210 : 220) : isNarrow ? 116 : 128;
      const defaultH = item.isSelected ? (isNarrow ? 40 : 38) : 28;
      const measuredW = pill.offsetWidth > 20 ? pill.offsetWidth : item.lastMeasuredW || defaultW;
      const measuredH = pill.offsetHeight > 16 ? pill.offsetHeight : item.lastMeasuredH || defaultH;
      item.lastMeasuredW = measuredW;
      item.lastMeasuredH = measuredH;

      const entryId = item.id || `${item.rankIndex}:${item.northLat}:${item.lng}`;
      entryById.set(entryId, { item, el, pill });
      layoutItems.push({
        id: entryId,
        rankIndex: item.rankIndex,
        isSelected: Boolean(item.isSelected),
        anchorX: northPt.x,
        northY: northPt.y,
        southY: southPt.y,
        width: measuredW,
        height: measuredH
      });
    }

    const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 15;
    const layout = plan2dLandLabelLayout({
      items: layoutItems,
      viewportWidth: w || 360,
      viewportHeight: h || 360,
      reservedRects: measuredReserved.length > 0 ? measuredReserved : null,
      isCompact: Boolean(compactRef.current),
      isFullExpanded: Boolean(isFullExpandedRef.current),
      zoom: currentZoom,
      gapPx: isNarrow ? 7 : 6
    });

    for (const [entryId, { item, el, pill }] of entryById.entries()) {
      const plan = layout.placements.get(entryId);
      const isVisible = Boolean(plan?.visible);

      pill.classList.toggle('is-label-suppressed', !isVisible);
      el.classList.toggle('is-marker-suppressed', !isVisible);
      pill.dataset.labelSuppressed = isVisible ? 'false' : 'true';
      if (!isVisible) {
        pill.dataset.labelSuppressedReason = plan?.suppressedReason || 'overlap';
        continue;
      }
      delete pill.dataset.labelSuppressedReason;

      const useBelow = plan.placement === 'south';
      const anchorLat = useBelow ? item.southLat : item.northLat;
      const curLatLng = item.marker.getLatLng?.();
      if (!curLatLng || Math.abs(curLatLng.lat - anchorLat) > 1e-8) {
        item.marker.setLatLng([anchorLat, item.lng]);
      }

      pill.classList.toggle('is-below-parcel', useBelow);
      pill.dataset.labelPlacement = useBelow ? 'south' : 'north';
      pill.style.setProperty('--label-nudge-x', `${Math.round(plan.nudgeX)}px`);
      pill.style.setProperty('--label-nudge-y', `${Math.round(plan.nudgeY)}px`);
    }

    const nextSig = `${layout.visibleCount}:${layout.hiddenInViewCount}:${layout.totalInViewCount}`;
    if (labelDensitySigRef.current !== nextSig) {
      labelDensitySigRef.current = nextSig;
      setLabelDensity({
        visibleCount: layout.visibleCount,
        hiddenInViewCount: layout.hiddenInViewCount,
        totalInViewCount: layout.totalInViewCount
      });
    }
  }, []);

  const recomputeFocusedNeighborArrows = useCallback(() => {
    const map = mapRef.current;
    const host = mapHostRef.current;
    const { focusedEntry, otherEntries } = focusedArrowsContextRef.current;
    if (!focusedEntry || !otherEntries || otherEntries.length === 0 || !host) {
      if (neighborArrowsSigRef.current !== '') {
        neighborArrowsSigRef.current = '';
        setNeighborArrows([]);
      }
      return;
    }
    const vw = host.clientWidth || 360;
    const vh = host.clientHeight || 220;
    const reservedRects = buildDefaultHudReservedRects({ stageWidth: vw, stageHeight: vh });
    const nextArrows = computeNeighborEdgeArrows({
      focusedEntry,
      otherEntries,
      projectLngLat:
        map && typeof map.latLngToContainerPoint === 'function'
          ? (lng, lat) => {
              const pt = map.latLngToContainerPoint([lat, lng]);
              return { x: pt.x, y: pt.y };
            }
          : null,
      viewportWidth: vw,
      viewportHeight: vh,
      bearingDeg: 0,
      reservedRects,
      unitSystem: unitSystemRef.current
    });
    const nextSig = buildNeighborArrowsSignature(nextArrows);
    if (nextSig !== neighborArrowsSigRef.current) {
      neighborArrowsSigRef.current = nextSig;
      setNeighborArrows(nextArrows);
    }
  }, []);

  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  useEffect(() => {
    onSelectParcelRef.current = onSelectParcel;
  }, [onSelectParcel]);

  useEffect(() => {
    if (!mapHostRef.current || mapRef.current) return;

    const saved = initialViewRef.current;
    const initLoc = initialUserLocationRef.current;
    const hasSaved =
      saved &&
      Number.isFinite(Number(saved.lat)) &&
      Number.isFinite(Number(saved.lng)) &&
      Number.isFinite(Number(saved.zoom));

    const initialCenter = hasSaved
      ? [Number(saved.lat), Number(saved.lng)]
      : initLoc && Number.isFinite(initLoc.lat) && Number.isFinite(initLoc.lng)
      ? [initLoc.lat, initLoc.lng]
      : [37.7749, -122.4194];
    const initialZoom = hasSaved ? Number(saved.zoom) : initLoc ? 14 : 3;

    const map = L.map(mapHostRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      maxZoom: 21.5,
      zoomControl: true,
      zoomSnap: 0.25,
      zoomDelta: 0.5
    });

    const tileCfg = getLeafletTileConfig(mapThemeRef.current);
    tileLayerRef.current = L.tileLayer(tileCfg.url, tileCfg.options).addTo(map);

    const markUserDrag = () => {
      // Leaflet only emits dragstart/drag/dragend on genuine user drags — never suppress them
      // even if an initial fitBounds/recenter timer is still cooling down.
      clearSuppressAutoView();
      userAdjustedViewRef.current = true;
      userDraggedRef.current = true;
      userMovePendingRef.current = true;
    };

    const markUserZoom = () => {
      if (!suppressViewSaveRef.current) {
        userAdjustedViewRef.current = true;
        userDraggedRef.current = true;
        userMovePendingRef.current = true;
      }
    };

    const emitViewport = () => {
      const wasUserInitiated = userMovePendingRef.current;
      userMovePendingRef.current = false;
      const c = map.getCenter();
      const lat = Number(c.lat.toFixed(6));
      const lng = Number(c.lng.toFixed(6));
      const zoom = Number(map.getZoom().toFixed(2));
      setLiveCamera({ lat, lng, zoom });
      if (!initialHomeViewRef.current && !pinnedHomeViewRef.current) {
        initialHomeViewRef.current = normalizePinnedHomeView({
          lat,
          lng,
          zoom,
          pitch: 0,
          bearing: 0,
          viewMode: '2d',
          source: 'initial'
        });
      }
      if (suppressViewSaveRef.current && !wasUserInitiated) return;
      onViewportChangeRef.current?.({
        lat,
        lng,
        zoom: map.getZoom(),
        pitch: 0,
        bearing: 0,
        userInitiated: wasUserInitiated
      });
    };

    map.on('dragstart', markUserDrag);
    map.on('drag', markUserDrag);
    map.on('dragend', markUserDrag);
    map.on('zoomstart', markUserZoom);
    map.on('moveend', emitViewport);

    const layer = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layer;
    try {
      const initC = map.getCenter();
      if (initC && Number.isFinite(initC.lat) && Number.isFinite(initC.lng)) {
        const initLat = Number(initC.lat.toFixed(6));
        const initLng = Number(initC.lng.toFixed(6));
        const initZoom = Number(map.getZoom().toFixed(2));
        setLiveCamera({ lat: initLat, lng: initLng, zoom: initZoom });
        if (!initialHomeViewRef.current && !pinnedHomeViewRef.current) {
          initialHomeViewRef.current = normalizePinnedHomeView({
            lat: initLat,
            lng: initLng,
            zoom: initZoom,
            pitch: 0,
            bearing: 0,
            viewMode: '2d',
            source: 'initial'
          });
        }
      }
    } catch {
      // ignore if map not ready in jsdom
    }
    const unregisterPinchZoom = registerDesktopZoomableMap({
      id: 'map-view-2d',
      getContainer: () => stageRef.current || mapHostRef.current,
      getNativeTarget: () => mapHostRef.current,
      zoomByDelta: (delta, cx, cy) =>
        zoomLeafletByDelta(map, delta, cx, cy, () => {
          markUserDrag();
        })
    });

    const refitAutoBounds = () => {
      if (
        userAdjustedViewRef.current ||
        userDraggedRef.current ||
        isFullExpandedRef.current ||
        !lastAutoBoundsRef.current
      ) {
        return;
      }
      beginSuppressAutoView(80);
      map.stop();
      map.fitBounds(lastAutoBoundsRef.current, {
        paddingTopLeft: compactRef.current ? [24, 96] : [18, 62],
        paddingBottomRight: compactRef.current ? [24, 54] : [18, 36],
        maxZoom: 21,
        animate: false
      });
    };

    const resizeTimer = setTimeout(() => {
      map.invalidateSize({ animate: false, pan: false });
      refitAutoBounds();
    }, 90);

    let observer = null;
    if (typeof ResizeObserver === 'function' && mapHostRef.current) {
      observer = new ResizeObserver(() => {
        map.invalidateSize({ animate: false, pan: false });
        refitAutoBounds();
      });
      observer.observe(mapHostRef.current);
    }

    return () => {
      clearTimeout(resizeTimer);
      clearSuppressAutoView();
      observer?.disconnect();
      unregisterPinchZoom();
      map.off('dragstart', markUserDrag);
      map.off('drag', markUserDrag);
      map.off('dragend', markUserDrag);
      map.off('zoomstart', markUserZoom);
      map.off('moveend', emitViewport);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [beginSuppressAutoView, clearSuppressAutoView]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    map.invalidateSize({ animate: false, pan: false });

    const hasUser =
      userLocation &&
      Number.isFinite(Number(userLocation.lat)) &&
      Number.isFinite(Number(userLocation.lng));

    if (hasUser) {
      const uLat = Number(userLocation.lat);
      const uLng = Number(userLocation.lng);
      if (focusArea && areaRadiusMeters > 0) {
        L.circle([uLat, uLng], {
          radius: areaRadiusMeters,
          color: '#00f5d4',
          weight: 1,
          dashArray: '4 6',
          fillColor: '#00f5d4',
          fillOpacity: 0.05
        }).addTo(layer);
      }
      L.circleMarker([uLat, uLng], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: '#00f5d4',
        fillOpacity: 1
      })
        .bindTooltip('You are here')
        .addTo(layer);
    }

    const parcelMap = new Map();
    for (const p of parcels) {
      if (p?.parcelId && (p?.bounds || p?.volume?.corners?.length >= 4)) {
        parcelMap.set(p.parcelId, p);
      }
    }
    for (const sc of sculptures) {
      if (sc?.parcelId && sc?.parcelBounds && !parcelMap.has(sc.parcelId)) {
        parcelMap.set(sc.parcelId, {
          parcelId: sc.parcelId,
          bounds: sc.parcelBounds,
          sculptureCount: 1
        });
      }
    }

    const effectiveSelectedParcelId =
      selectedParcelId ||
      sculptures.find((s) => s.id === selectedSculptureId)?.parcelId ||
      '';

    const parcelList = Array.from(parcelMap.values());
    const closestFit = computeClosestLandsPerimeterFit({
      parcels: parcelList,
      sculptures,
      location: hasUser ? userLocation : null
    });
    const resetTickAdvanced = resetViewTick > lastHandledResetTickRef.current;
    lastHandledResetTickRef.current = resetViewTick;
    if (resetTickAdvanced && !isFullExpandedRef.current) {
      userAdjustedViewRef.current = false;
      userDraggedRef.current = false;
    }

    const isFocusedSingleLand = Boolean(
      compact && !isFullExpanded && selectedParcelId && parcelMap.has(selectedParcelId)
    );

    // When focused on a specific land in compact 2D view, hide other lands' polygons/lines
    // and show clickable directional edge-arrow labels pointing to selectable neighboring lands.
    if (isFocusedSingleLand) {
      const focusedParcel = parcelMap.get(selectedParcelId);
      const focusedVol = resolveParcelVolume(focusedParcel);
      const otherEntries = parcelList
        .filter((p) => p.parcelId !== selectedParcelId)
        .map((p) => ({ parcel: p, volume: resolveParcelVolume(p) }))
        .filter((e) => e.volume);
      focusedArrowsContextRef.current = focusedVol
        ? { focusedEntry: { parcel: focusedParcel, volume: focusedVol }, otherEntries }
        : { focusedEntry: null, otherEntries: [] };
    } else {
      focusedArrowsContextRef.current = { focusedEntry: null, otherEntries: [] };
    }

    const isLight2dMap = mapTheme === 'light';
    // When focused on a specific land in compact 2D view, draw neighboring lands in a much lighter
    // outline underneath so users can see nearby footprints while keeping labels focused.
    if (isFocusedSingleLand) {
      for (const other of parcelList) {
        if (!other?.parcelId || other.parcelId === selectedParcelId) continue;
        const neighborStyle = resolveNeighborLand2dStyle(other, { isLightMap: isLight2dMap });
        const resolvedVol =
          Array.isArray(other?.volume?.corners) && other.volume.corners.length >= 4
            ? other.volume
            : resolveParcelVolume(other);
        const otherCorners = Array.isArray(resolvedVol?.corners)
          ? resolvedVol.corners
          : Array.isArray(resolvedVol?.ring) && resolvedVol.ring.length >= 4
          ? resolvedVol.ring.slice(0, 4)
          : [];
        const neighborShape =
          otherCorners.length >= 4
            ? L.polygon(
                otherCorners.slice(0, 4).map(([lng, lat]) => [Number(lat), Number(lng)]),
                { ...neighborStyle, className: 'plot-2d-neighbor-land-outline' }
              )
            : other?.bounds?.sw && other?.bounds?.ne
            ? L.rectangle([other.bounds.sw, other.bounds.ne], {
                ...neighborStyle,
                className: 'plot-2d-neighbor-land-outline'
              })
            : null;
        if (!neighborShape) continue;
        neighborShape
          .bindTooltip(resolveLandDisplayName(other, { defaultName: 'Land' }))
          .on('click', () => {
            if (onSelectParcelRef.current) onSelectParcelRef.current(other);
          })
          .addTo(layer);
      }
    }

    const renderedParcels = isFocusedSingleLand
      ? parcelList.filter((p) => p.parcelId === selectedParcelId)
      : parcelList;
    // Draw non-selected neighboring lands before the selected land so the active land border stays crisp on top,
    // while preserving each land's original display index (#1, #2, ...).
    const indexedParcels = renderedParcels.map((p, origIdx) => ({ p, origIdx }));
    const orderedParcels = effectiveSelectedParcelId
      ? [
          ...indexedParcels.filter(({ p }) => p.parcelId !== effectiveSelectedParcelId),
          ...indexedParcels.filter(({ p }) => p.parcelId === effectiveSelectedParcelId)
        ]
      : indexedParcels;
    labelMarkersRef.current = [];

    for (const { p, origIdx: idx } of orderedParcels) {
      const parcelSculptures = sculptures.filter((s) => s.parcelId === p.parcelId);
      const isSelectedParcel =
        Boolean(effectiveSelectedParcelId) && p.parcelId === effectiveSelectedParcelId;
      const isSoftNeighbor = Boolean(effectiveSelectedParcelId) && !isSelectedParcel;
      const isDormant = p.stewardStatus === 'dormant';
      const landTheme = resolveLandColorTheme(p);
      const isFrozen = landTheme.isFrozen;
      const needsHumanArt = landTheme.needsHumanArt;
      const hasQuests = Number(p.openQuestCount || 0) > 0;
      const strokeColor = isSelectedParcel
        ? '#ffd166'
        : isFrozen
        ? landTheme.outerColor
        : needsHumanArt
        ? landTheme.outerColor
        : hasQuests
        ? '#c026d3'
        : landTheme.outerColor;

      const styleOpts = isSoftNeighbor
        ? {
            ...resolveNeighborLand2dStyle(p, {
              isLightMap: isLight2dMap,
              isExpanded: Boolean(isFullExpanded)
            }),
            className: 'plot-2d-neighbor-land-outline'
          }
        : {
            color: strokeColor,
            weight: isSelectedParcel ? 3 : needsHumanArt ? 2.5 : 2,
            dashArray: needsHumanArt ? '6 4' : undefined,
            fillColor: strokeColor,
            fillOpacity: isSelectedParcel ? 0.34 : needsHumanArt ? 0.24 : 0.22
          };

      const corners = Array.isArray(p?.volume?.corners) ? p.volume.corners : [];
      const shape =
        corners.length >= 4
          ? L.polygon(
              corners.slice(0, 4).map(([lng, lat]) => [Number(lat), Number(lng)]),
              styleOpts
            )
          : p?.bounds?.sw && p?.bounds?.ne
          ? L.rectangle([p.bounds.sw, p.bounds.ne], styleOpts)
          : null;

      if (!shape) continue;

      const pLat = Number(p?.volume?.centerLat ?? p?.centerLat ?? p?.bounds?.center?.[0]);
      const pLng = Number(p?.volume?.centerLng ?? p?.centerLng ?? p?.bounds?.center?.[1]);

      const questTag = isDormant
        ? ' · 🔥 Needs First Spark (2x XP)'
        : hasQuests
        ? ` · 🎨 ${p.openQuestCount} Quest(s)`
        : '';
      const stewardTag = p.stewardType === 'agent' ? ' · 🤖 AI Steward' : '';
      const landTitle = resolveLandDisplayName(p, { defaultName: 'Land' });
      const scCount = parcelSculptures.length || p.sculptureCount || 0;
      shape.bindTooltip(
        `${landTitle} (${scCount} sculpture${scCount === 1 ? '' : 's'}${questTag}${stewardTag})`
      );
      const handleParcelClick = () => {
        if (onSelectParcelRef.current) {
          onSelectParcelRef.current(p);
        } else if (parcelSculptures.length > 0 && onSelectSculpture) {
          onSelectSculpture(parcelSculptures[0]);
        }
      };
      shape.on('click', handleParcelClick);
      shape.addTo(layer);

      // Anchor 2D land label cleanly OUTSIDE the parcel (above its northern edge, flipping south if near top HUD)
      // so the parcel polygon and all artwork pins inside remain completely unobstructed — especially on mobile 2D.
      if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
        const cornerLats = corners
          .slice(0, 4)
          .map(([, lat]) => Number(lat))
          .filter(Number.isFinite);
        const northLat =
          cornerLats.length > 0
            ? Math.max(...cornerLats)
            : Number.isFinite(Number(p?.bounds?.ne?.[0]))
            ? Number(p.bounds.ne[0])
            : pLat;
        const southLat =
          cornerLats.length > 0
            ? Math.min(...cornerLats)
            : Number.isFinite(Number(p?.bounds?.sw?.[0]))
            ? Number(p.bounds.sw[0])
            : pLat;
        const isCompactUnselected = !isSelectedParcel && orderedParcels.length > 1;
        const simpleLabel = formatSimpleLandLabel(p, idx, {
          maxLength: isCompactUnselected ? 16 : 22
        });
        const rankPrefixMatch = /^(#\d+)\s+(.*)$/.exec(simpleLabel);
        const labelTextInnerHtml = rankPrefixMatch
          ? `<span class="map-land-label-rank">${escapeHtml(
              rankPrefixMatch[1]
            )}</span> <span class="map-land-label-name">${escapeHtml(rankPrefixMatch[2])}</span>`
          : `<span class="map-land-label-name">${escapeHtml(simpleLabel)}</span>`;
        const statusDotHtml = `<span class="map-land-label-dot" style="background:${escapeHtml(
          landTheme.outerColor
        )}" aria-hidden="true"></span>`;
        const isEmptyLand = scCount === 0;
        const stateCls = isSelectedParcel
          ? 'is-selected is-focused'
          : isFrozen
          ? 'is-frozen'
          : isDormant
          ? 'is-dormant'
          : '';
        const compactCls = isCompactUnselected ? 'is-compact-name-only' : '';
        const copyIconHtml = buildCopyLinkIconSvgHtml(18);
        const idleCopyHtml = `${copyIconHtml}${isEmptyLand ? ' Copy' : ''}`;
        const canPublicAdd = isLandPubliclyAddable(p) && Boolean(onAdd3DItemForParcelRef.current);
        const searchIconUrl = xeroemoji.get('🔍')?.svgUrl || '';
        const searchIconHtml = searchIconUrl
          ? `<img src="${searchIconUrl}" width="18" height="18" class="xero-icon" alt="" aria-hidden="true" style="width:18px;height:18px;object-fit:contain;" />`
          : '🔍';
        const searchBtnHtml = canPublicAdd
          ? `<button type="button" class="map-land-label-search-btn" data-testid="map-land-search-add-btn" data-parcel-id="${escapeHtml(
              p.parcelId
            )}" aria-label="Search and add 3D item to ${escapeHtml(
              landTitle
            )}" title="Open to public — Search &amp; add 3D items">${searchIconHtml}</button>`
          : '';
        const detailsBtnHtml = onOpenLandPreviewRef.current
          ? `<button type="button" class="map-land-label-details-btn" data-testid="map-land-details-btn" data-parcel-id="${escapeHtml(
              p.parcelId
            )}" aria-label="Details — open full preview for ${escapeHtml(
              landTitle
            )}" title="Open full preview &amp; details for ${escapeHtml(
              landTitle
            )}">Details</button>`
          : '';
        const qrBtnHtml = `<button type="button" class="map-land-label-qr-btn" data-testid="map-land-qr-btn" data-parcel-id="${escapeHtml(
          p.parcelId
        )}" aria-label="Scan QR code for mobile directions to ${escapeHtml(
          landTitle
        )}" title="Scan QR code on mobile camera for directions">${buildBarcodeIconSvgHtml(18)}</button>`;
        const landLabelTitle = isSelectedParcel
          ? `${landTitle} — click again to open detailed view`
          : `${landTitle} — click to zoom & select, click again for details`;
        const labelIcon = L.divIcon({
          className: 'map-land-simple-label-marker',
          html: `<span class="map-land-simple-label is-outside-parcel ${stateCls} ${compactCls} ${
            isEmptyLand ? 'is-empty-land' : ''
          }" data-testid="map-land-label" data-label-anchor="north-edge" data-label-placement="north" data-compact-label="${
            isCompactUnselected ? 'true' : 'false'
          }" data-parcel-id="${escapeHtml(
            p.parcelId
          )}" data-focused="${isSelectedParcel ? 'true' : 'false'}" data-public-add="${canPublicAdd ? 'true' : 'false'}" title="${escapeHtml(
            landLabelTitle
          )}"><span class="map-land-simple-label-text">${statusDotHtml}${labelTextInnerHtml}</span>${detailsBtnHtml}${searchBtnHtml}${qrBtnHtml}<button type="button" class="map-land-label-copy-btn" data-testid="map-land-copy-btn" data-parcel-id="${escapeHtml(
            p.parcelId
          )}" aria-label="Copy share link for ${escapeHtml(
            landTitle
          )}" title="Copy share link">${idleCopyHtml}</button></span>`,
          iconSize: null
        });
        const labelMarker = L.marker([northLat, pLng], {
          icon: labelIcon,
          zIndexOffset: isSelectedParcel ? 700 : 450
        });
        labelMarker.on('click', async (ev) => {
          const detailsBtn = ev?.originalEvent?.target?.closest?.('.map-land-label-details-btn');
          if (detailsBtn) {
            ev.originalEvent?.stopPropagation?.();
            onOpenLandPreviewRef.current?.(p);
            return;
          }
          const qrBtn = ev?.originalEvent?.target?.closest?.('.map-land-label-qr-btn');
          if (qrBtn) {
            ev.originalEvent?.stopPropagation?.();
            setQrPopupParcel(p);
            return;
          }
          const searchBtn = ev?.originalEvent?.target?.closest?.('.map-land-label-search-btn');
          if (searchBtn) {
            ev.originalEvent?.stopPropagation?.();
            onAdd3DItemForParcelRef.current?.(p);
            return;
          }
          const copyBtn = ev?.originalEvent?.target?.closest?.('.map-land-label-copy-btn');
          if (copyBtn) {
            ev.originalEvent?.stopPropagation?.();
            const shareUrl = buildParcelShareUrl({
              origin: typeof window !== 'undefined' ? window.location.origin : 'https://spray.land',
              pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
              parcelId: p.parcelId,
              customName: p.customName || '',
              compact: true
            });
            const ok = await copyToClipboard(shareUrl);
            if (ok) {
              copyBtn.textContent = isEmptyLand ? '✓ Copied' : '✓';
              copyBtn.classList.add('is-copied');
              notifySettingsSaved(`Copied share link for "${landTitle}"!`, {
                tone: 'success',
                durationMs: 2600
              });
              setTimeout(() => {
                copyBtn.innerHTML = idleCopyHtml;
                copyBtn.classList.remove('is-copied');
              }, 1800);
            }
            return;
          }
          handleParcelClick();
        });
        labelMarker.addTo(layer);
        labelMarkersRef.current.push({
          id: p.parcelId,
          rankIndex: idx,
          marker: labelMarker,
          northLat,
          southLat,
          lng: pLng,
          isSelected: isSelectedParcel
        });
      }
    }

    const pinUrl = xeroemoji.get('📍')?.svgUrl;
    const customIcon = L.divIcon({
      className: 'graffiland-map-pin',
      html: pinUrl
        ? `<img src="${pinUrl}" width="26" height="26" style="filter: drop-shadow(0 2px 6px rgba(0,245,212,0.65));" />`
        : '📍',
      iconSize: [26, 26],
      iconAnchor: [13, 24]
    });

    const renderedSculptures = isFocusedSingleLand
      ? sculptures.filter((sc) => !sc?.parcelId || sc.parcelId === selectedParcelId)
      : sculptures;

    const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 15;
    const seenOverviewParcelDots = new Set();

    for (const sc of renderedSculptures) {
      if (!Number.isFinite(Number(sc.lat)) || !Number.isFinite(Number(sc.lng))) continue;
      const isPendingPreview = Boolean(sc.isPendingPreview);
      const parentParcel = sc.parcelId ? parcelMap.get(sc.parcelId) : null;
      const isSelectedScParcel =
        Boolean(effectiveSelectedParcelId) && sc.parcelId === effectiveSelectedParcelId;
      const useFullPin = shouldShowFullSculpturePin({
        isFocusedSingleLand,
        isSelectedParcel: isSelectedScParcel,
        isPendingPreview,
        hasParcel: Boolean(parentParcel),
        totalParcels: orderedParcels.length,
        zoom: currentZoom
      });

      const scLandName = resolveLandDisplayName(
        {
          customName: parentParcel?.customName || sc.parcelName || '',
          displayName: parentParcel?.displayName || sc.landDisplayName || '',
          firstSculptureTitle: sc.title || '',
          placeName: sc.placeName || ''
        },
        { defaultName: 'Land' }
      );

      if (!useFullPin) {
        // In crowded multi-land overview, render 1 clean subtle theme dot per parcel instead of
        // dozens of giant overlapping red pins stabbing through land labels.
        if (sc.parcelId && seenOverviewParcelDots.has(sc.parcelId)) continue;
        if (sc.parcelId) seenOverviewParcelDots.add(sc.parcelId);
        const dotTheme = parentParcel ? resolveLandColorTheme(parentParcel) : null;
        const dotColor = dotTheme?.outerColor || '#00f5d4';
        const parcelScCount = parentParcel
          ? sculptures.filter((s) => s.parcelId === parentParcel.parcelId).length ||
            parentParcel.sculptureCount ||
            1
          : 1;
        const dotIcon = L.divIcon({
          className: 'graffiland-map-overview-dot-marker',
          html: `<span class="graffiland-map-overview-dot" style="--dot-color:${escapeHtml(
            dotColor
          )}" data-testid="map2d-overview-dot"></span>`,
          iconSize: [12, 12],
          iconAnchor: [6, 6]
        });
        const dotMarker = L.marker([Number(sc.lat), Number(sc.lng)], {
          icon: dotIcon,
          zIndexOffset: 120
        });
        dotMarker.on('click', () => {
          if (parentParcel && onSelectParcelRef.current) {
            onSelectParcelRef.current(parentParcel);
          } else {
            onSelectSculpture?.(sc);
          }
        });
        dotMarker.bindTooltip(
          `${scLandName} · ${parcelScCount} artwork${parcelScCount === 1 ? '' : 's'} (tap to focus)`
        );
        dotMarker.addTo(layer);
        continue;
      }

      const chainLinks = isPendingPreview ? null : getSculptureChainLinks(sc, config);
      const txShort = sc.chain?.txHash ? `${sc.chain.txHash.slice(0, 10)}...` : 'n/a';
      const iconForMarker = isPendingPreview
        ? L.divIcon({
            className: 'graffiland-map-preview-pin',
            html: `<span class="map2d-preview-marker-pill" data-testid="map2d-preview-label" data-pending-preview="true"><span class="map-preview-pill">Preview</span><span>${escapeHtml(
              String(sc.title || 'Pending Artwork').slice(0, 18)
            )}</span></span>`,
            iconSize: null
          })
        : customIcon;
      const marker = L.marker([Number(sc.lat), Number(sc.lng)], {
        icon: iconForMarker,
        zIndexOffset: isPendingPreview ? 650 : 240
      });
      marker.on('click', () => onSelectSculpture?.(sc));
      marker.bindTooltip(
        isPendingPreview
          ? `Preview (Needs Approval) · ${sc.title} · ${scLandName}`
          : `${sc.title} · ${scLandName} · ${chainLinks.isSimulated ? 'Pre-chain' : `Tx ${txShort}`}`
      );
      marker.addTo(layer);
    }

    lastAutoBoundsRef.current = closestFit.boundsLatLng;
    recomputeFocusedNeighborArrows();

    if (!userAdjustedViewRef.current && !userDraggedRef.current && !isFullExpandedRef.current) {
      beginSuppressAutoView(80);
      map.stop();
      if (closestFit.boundsLatLng) {
        map.fitBounds(closestFit.boundsLatLng, {
          paddingTopLeft: compact ? [24, 96] : [18, 62],
          paddingBottomRight: compact ? [24, 54] : [18, 36],
          maxZoom: 21,
          animate: false
        });
      } else if (hasUser) {
        map.setView([Number(userLocation.lat), Number(userLocation.lng)], 15, {
          animate: false
        });
      }
    }
    reposition2dLandLabels();
    let rafId = 0;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        reposition2dLandLabels();
      });
    }
    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [
    sculptures,
    parcels,
    userLocation,
    focusArea,
    areaRadiusMeters,
    compact,
    isFullExpanded,
    selectedSculptureId,
    selectedParcelId,
    resetViewTick,
    mapTheme,
    zoomDetailTier,
    config,
    onSelectSculpture,
    beginSuppressAutoView,
    recomputeFocusedNeighborArrows,
    reposition2dLandLabels
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const handleMove = () => {
      recomputeFocusedNeighborArrows();
      reposition2dLandLabels();
    };
    const handleZoomEnd = () => {
      handleMove();
      const nextTier = typeof map.getZoom === 'function' && map.getZoom() >= 17.5 ? 1 : 0;
      setZoomDetailTier((prev) => (prev === nextTier ? prev : nextTier));
    };
    map.on('move', handleMove);
    map.on('zoomend', handleZoomEnd);
    return () => {
      map.off('move', handleMove);
      map.off('zoomend', handleZoomEnd);
    };
  }, [recomputeFocusedNeighborArrows, reposition2dLandLabels]);

  useEffect(() => {
    const tickAdvanced = focusParcelTick > lastHandledFocusTickRef.current;
    lastHandledFocusTickRef.current = focusParcelTick;
    if (!tickAdvanced || !selectedParcelId) return;
    const map = mapRef.current;
    if (!map) return;
    const match = parcels.find((p) => p?.parcelId === selectedParcelId);
    if (!match) return;
    const perimeter = extractParcelPerimeterPoints(match);
    if (perimeter.length >= 2) {
      userAdjustedViewRef.current = true;
      userDraggedRef.current = false;
      userMovePendingRef.current = false;
      beginSuppressAutoView(340);
      map.fitBounds(
        perimeter.map((pt) => [pt.lat, pt.lng]),
        {
          paddingTopLeft: compact ? [28, 98] : [22, 68],
          paddingBottomRight: compact ? [28, 56] : [22, 38],
          maxZoom: 21,
          animate: true
        }
      );
      setTimeout(() => reposition2dLandLabels(), 280);
    }
  }, [focusParcelTick, selectedParcelId, parcels, compact, beginSuppressAutoView, reposition2dLandLabels]);

  useEffect(() => {
    const enteringFull = Boolean(isFullExpanded) && !prevFullExpandedRef.current;
    prevFullExpandedRef.current = Boolean(isFullExpanded);
    isFullExpandedRef.current = Boolean(isFullExpanded);
    if (isFullExpanded) {
      userAdjustedViewRef.current = true;
    }
    const map = mapRef.current;
    if (!map) return undefined;
    const syncSize = (allowAutoFit = false) => {
      try {
        map.invalidateSize({ animate: false, pan: false });
        recomputeFocusedNeighborArrows();
        if (allowAutoFit && enteringFull && compactRef.current && !userDraggedRef.current) {
          const allParcels = parcelsRef.current || [];
          const selId = selectedParcelIdRef.current || '';
          const targetParcel =
            (selId && allParcels.find((p) => p?.parcelId === selId)) || allParcels[0] || null;
          const stageW = mapHostRef.current?.clientWidth || 390;
          const stageH = mapHostRef.current?.clientHeight || 600;
          const expandedFit = targetParcel
            ? computeExpandedMobileMapFit({
                targetEntry: targetParcel,
                entries: allParcels,
                viewportWidth: stageW,
                viewportHeight: stageH,
                includeNearbyGroup: true
              })
            : null;
          if (expandedFit?.boundsLatLng) {
            const padX = Math.max(14, Math.round(stageW * 0.075));
            const padTop = Math.max(48, Math.round(stageH * 0.09));
            const padBottom = Math.max(36, Math.round(stageH * 0.075));
            beginSuppressAutoView(300);
            map.fitBounds(expandedFit.boundsLatLng, {
              paddingTopLeft: [padX, padTop],
              paddingBottomRight: [padX, padBottom],
              maxZoom: 22,
              animate: true
            });
            setTimeout(() => reposition2dLandLabels(), 260);
            return;
          }
        }
        if (
          allowAutoFit &&
          !isFullExpanded &&
          !userAdjustedViewRef.current &&
          !userDraggedRef.current &&
          lastAutoBoundsRef.current
        ) {
          beginSuppressAutoView(80);
          map.fitBounds(lastAutoBoundsRef.current, {
            paddingTopLeft: compactRef.current ? [24, 68] : [18, 52],
            paddingBottomRight: compactRef.current ? [24, 42] : [18, 34],
            maxZoom: 21,
            animate: false
          });
        }
        reposition2dLandLabels();
      } catch {
        // ignore during teardown
      }
    };
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => syncSize(false))
        : 0;
    const t1 = setTimeout(() => syncSize(true), 80);
    const t2 = setTimeout(() => syncSize(false), 240);
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [isFullExpanded, beginSuppressAutoView, recomputeFocusedNeighborArrows, reposition2dLandLabels]);

  function fitClosestLands() {
    const map = mapRef.current;
    if (!map) return;
    if (compactRef.current && isFullExpandedRef.current) {
      const allParcels = parcelsRef.current || [];
      const selId = selectedParcelIdRef.current || '';
      const targetParcel =
        (selId && allParcels.find((p) => p?.parcelId === selId)) || allParcels[0] || null;
      const stageW = mapHostRef.current?.clientWidth || 390;
      const stageH = mapHostRef.current?.clientHeight || 600;
      const expandedFit = targetParcel
        ? computeExpandedMobileMapFit({
            targetEntry: targetParcel,
            entries: allParcels,
            viewportWidth: stageW,
            viewportHeight: stageH,
            includeNearbyGroup: true
          })
        : null;
      if (expandedFit?.boundsLatLng) {
        userAdjustedViewRef.current = true;
        userDraggedRef.current = false;
        userMovePendingRef.current = false;
        lastAutoBoundsRef.current = expandedFit.boundsLatLng;
        recomputeFocusedNeighborArrows();
        beginSuppressAutoView(220);
        const padX = Math.max(14, Math.round(stageW * 0.075));
        const padTop = Math.max(48, Math.round(stageH * 0.09));
        const padBottom = Math.max(36, Math.round(stageH * 0.075));
        map.fitBounds(expandedFit.boundsLatLng, {
          paddingTopLeft: [padX, padTop],
          paddingBottomRight: [padX, padBottom],
          maxZoom: 22,
          animate: true
        });
        setTimeout(() => {
          reposition2dLandLabels();
        }, 160);
        return;
      }
    }
    const hasUser =
      userLocation &&
      Number.isFinite(Number(userLocation.lat)) &&
      Number.isFinite(Number(userLocation.lng));
    const closestFit = computeClosestLandsPerimeterFit({
      parcels,
      sculptures,
      location: hasUser ? userLocation : null
    });
    if (closestFit.boundsLatLng) {
      userAdjustedViewRef.current = Boolean(isFullExpandedRef.current);
      userDraggedRef.current = false;
      userMovePendingRef.current = false;
      lastAutoBoundsRef.current = closestFit.boundsLatLng;
      recomputeFocusedNeighborArrows();
      beginSuppressAutoView(220);
      map.fitBounds(closestFit.boundsLatLng, {
        paddingTopLeft: compactRef.current ? [24, 68] : [18, 52],
        paddingBottomRight: compactRef.current ? [24, 42] : [18, 34],
        maxZoom: 21,
        animate: true
      });
      setTimeout(() => {
        reposition2dLandLabels();
      }, 160);
    }
  }

  function centerOnUser() {
    const map = mapRef.current;
    if (
      map &&
      userLocation &&
      Number.isFinite(Number(userLocation.lat)) &&
      Number.isFinite(Number(userLocation.lng))
    ) {
      onClearSelectionForHomeRef.current?.();
      userAdjustedViewRef.current = true;
      userDraggedRef.current = false;
      userMovePendingRef.current = false;
      beginSuppressAutoView(340);
      map.setView([Number(userLocation.lat), Number(userLocation.lng)], DEFAULT_HOME_2D_ZOOM);
    }
  }

  function handleGoHomeClick() {
    onClearSelectionForHomeRef.current?.();
    const target = resolveHomeViewTarget({
      pinnedHomeView: pinnedHomeViewRef.current,
      userLocation,
      initialHomeView: initialHomeViewRef.current || initialViewRef.current,
      viewMode: '2d'
    });
    if (typeof onGoHomeRef.current === 'function') {
      const handled = onGoHomeRef.current(target);
      if (handled === true) return;
    }
    if (!target) {
      fitClosestLands();
      return;
    }
    if (
      (target.viewMode === '3d' || target.viewMode === 'isometric') &&
      typeof onToggle3DRef.current === 'function'
    ) {
      onToggle3DRef.current();
      return;
    }
    const map = mapRef.current;
    userAdjustedViewRef.current = true;
    userDraggedRef.current = false;
    userMovePendingRef.current = false;
    beginSuppressAutoView(380);
    if (map) {
      map.setView([target.lat, target.lng], target.zoom || DEFAULT_HOME_2D_ZOOM, {
        animate: true
      });
    }
  }

  function handlePinHomeClick() {
    const map = mapRef.current;
    let snapshot = null;
    if (map && typeof map.getCenter === 'function') {
      const c = map.getCenter();
      if (c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))) {
        snapshot = {
          lat: Number(c.lat.toFixed(6)),
          lng: Number(c.lng.toFixed(6)),
          zoom: Number(map.getZoom().toFixed(2)),
          pitch: 0,
          bearing: 0,
          viewMode: '2d'
        };
      }
    } else if (Number.isFinite(Number(liveCamera.lat)) && Number.isFinite(Number(liveCamera.lng))) {
      snapshot = {
        lat: liveCamera.lat,
        lng: liveCamera.lng,
        zoom: liveCamera.zoom || DEFAULT_HOME_2D_ZOOM,
        pitch: 0,
        bearing: 0,
        viewMode: '2d'
      };
    }
    onPinHomeViewRef.current?.(snapshot);
  }

  const isAtPinnedHome = useMemo(() => {
    if (!pinnedHomeView || pinnedHomeView.viewMode !== '2d') return false;
    if (!Number.isFinite(Number(liveCamera.lat)) || !Number.isFinite(Number(liveCamera.lng))) {
      return false;
    }
    return isSameHomeCameraView(
      { ...liveCamera, pitch: 0, bearing: 0, viewMode: '2d' },
      pinnedHomeView
    );
  }, [pinnedHomeView, liveCamera]);

  function fitAllSculptures() {
    const map = mapRef.current;
    if (!map) return;
    const pts = sculptures
      .filter((sc) => Number.isFinite(Number(sc.lat)) && Number.isFinite(Number(sc.lng)))
      .map((sc) => [Number(sc.lat), Number(sc.lng)]);
    if (pts.length > 0) {
      userAdjustedViewRef.current = true;
      userDraggedRef.current = false;
      userMovePendingRef.current = false;
      beginSuppressAutoView(340);
      map.fitBounds(pts, { padding: [44, 44], maxZoom: 16 });
    }
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        height: '100%',
        width: '100%',
        flex: 1,
        minHeight: 0
      }}
    >
      {!compact && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <XeroIcon emoji="🗺️" size={22} />
            <strong>Land &amp; 3D Graffiti Map</strong>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {userLocation && (
              <button
                type="button"
                className="btn map-square-btn is-square-icon"
                data-testid="map-me-btn"
                aria-label="Center map on my location"
                title="Center map on my location"
                onClick={centerOnUser}
              >
                <XeroIcon emoji="📍" size={15} />
              </button>
            )}
            {sculptures.length > 0 && (
              <button type="button" className="btn" onClick={fitAllSculptures}>
                <XeroIcon emoji="🌐" size={13} /> Fit Sculptures
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={stageRef}
        className={`map-container ${compact ? 'compact' : ''} ${
          effectiveShowLabels ? '' : 'is-labels-hidden'
        }`.trim()}
        data-map-mode="2d"
        data-has-pinned-home={pinnedHomeView ? 'true' : 'false'}
        data-map-theme={mapTheme}
        data-labels-visible={effectiveShowLabels ? 'true' : 'false'}
      >
        <div ref={mapHostRef} className={isDarkMap ? '' : 'is-map-light'} style={{ width: '100%', height: '100%' }} />
        {!hideFloatingButtons && effectiveShowLabels && (
          <NeighborEdgeArrowsOverlay
            arrows={neighborArrows}
            onSelectParcel={(p) => onSelectParcelRef.current?.(p)}
          />
        )}
        {compact &&
          !hideFloatingButtons &&
          (onToggle3D ||
            onToggleFullMap ||
            parcels.length > 0 ||
            userLocation ||
            typeof onGoHome === 'function' ||
            typeof onPinHomeView === 'function' ||
            Boolean(pinnedHomeView)) && (
          <div
            className="map-compact-fab-row"
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {onToggle3D && (
              <button
                type="button"
                className="btn map-recenter-fab map-mode-toggle-fab"
                data-testid="mobile-map-3d-toggle-btn"
                onClick={onToggle3D}
                aria-label="Switch to 3D map"
                title="View lands in 3D"
              >
                <XeroIcon emoji="🧊" size={13} /> 3D
              </button>
            )}
            {parcels.length > 0 && (
              <button
                type="button"
                className="btn map-recenter-fab"
                data-testid="mobile-map-fit-btn"
                onClick={fitClosestLands}
                title="Zoom to fit closest lands perimeter"
              >
                <XeroIcon emoji="🗺️" size={13} /> Fit<span className="map-fab-label-extra"> Lands</span>
              </button>
            )}
            {(typeof onGoHome === 'function' || pinnedHomeView || userLocation) && (
              <button
                type="button"
                className={`btn map-recenter-fab is-square-icon ${
                  pinnedHomeView ? 'is-home-pinned' : ''
                }`.trim()}
                data-testid="mobile-map-home-btn"
                onClick={handleGoHomeClick}
                aria-label={pinnedHomeView ? 'Go to pinned Home view' : 'Go to Home view'}
                title={
                  pinnedHomeView
                    ? 'Go to your pinned Home view'
                    : 'Go to Home view (your location / default framing)'
                }
              >
                <XeroIcon emoji="🏠" size={15} />
              </button>
            )}
            {typeof onPinHomeView === 'function' && (
              <button
                type="button"
                className={`btn map-recenter-fab is-square-icon ${
                  pinnedHomeView ? 'is-home-pinned' : ''
                } ${isAtPinnedHome ? 'is-at-pinned-home' : ''}`.trim()}
                data-testid="mobile-map-pin-home-btn"
                aria-pressed={Boolean(pinnedHomeView)}
                onClick={handlePinHomeClick}
                aria-label={
                  isAtPinnedHome
                    ? 'Unpin Home view'
                    : pinnedHomeView
                    ? 'Update pinned Home view'
                    : 'Pin current view as Home'
                }
                title={
                  isAtPinnedHome
                    ? 'Pinned as your Home view — tap to unpin'
                    : pinnedHomeView
                    ? 'Update pinned Home view to this 2D view & zoom'
                    : 'Pin this 2D view & zoom as your Home view'
                }
              >
                <XeroIcon emoji="📌" size={14} />
              </button>
            )}
            {userLocation && (
              <button
                type="button"
                className="btn map-recenter-fab is-square-icon"
                data-testid="mobile-map-me-btn"
                onClick={centerOnUser}
                aria-label="Center map on my location"
                title="Center map on my GPS location"
              >
                <XeroIcon emoji="📍" size={15} />
              </button>
            )}
            <button
              type="button"
              className="btn map-recenter-fab is-square-icon"
              data-testid="mobile-map-theme-toggle-btn"
              onClick={toggleMapTheme}
              aria-label={isDarkMap ? 'Switch map to Light Mode' : 'Switch map to Dark Mode'}
              title={isDarkMap ? 'Switch map to Light Mode' : 'Switch map to Dark Mode'}
            >
              <XeroIcon emoji={isDarkMap ? '🌙' : '☀️'} size={14} />
            </button>
            {onToggleFullMap && (
              <button
                type="button"
                className={`btn map-recenter-fab is-square-icon ${isFullExpanded ? 'is-expanded' : ''}`.trim()}
                data-testid="mobile-map-fullscreen-btn"
                onClick={onToggleFullMap}
                aria-label={isFullExpanded ? 'Exit full map' : 'Expand map'}
                aria-pressed={isFullExpanded}
                title={isFullExpanded ? 'Exit full-screen map' : 'Expand map full-screen'}
              >
                <XeroIcon emoji={isFullExpanded ? '↙️' : '↕️'} size={15} />
              </button>
            )}
            <span className="land-preview-map-info" data-testid="mobile-2d-map-info">
              <InfoTip title="How to Navigate This Map" mode="popover" align="right">
                Drag to pan, pinch to zoom, tap any land to focus it, tap <strong>📌</strong> to
                pin your Home view, <strong>🏠</strong> to return Home, <strong>🧊 3D</strong> for
                3D buildings &amp; prisms, or <strong>🔍</strong> on open lands to add 3D items.
              </InfoTip>
            </span>
          </div>
        )}
        {effectiveShowLabels &&
          !(compact && !isFullExpanded && selectedParcelId) &&
          labelDensity.hiddenInViewCount > 0 && (
            <div
              className="map2d-label-density-pill"
              data-testid="map2d-label-density-pill"
              role="status"
              aria-live="polite"
            >
              <span className="map2d-density-dot" aria-hidden="true" />
              <span>Zoom in for more lands</span>
            </div>
          )}
        {!hideFloatingButtons && (
          <MapLabelsToggleSwitch
            checked={effectiveShowLabels}
            onToggle={handleToggleLabels}
          />
        )}
        {sculptures.length === 0 && parcels.length === 0 && (
          <div
            style={{
              position: 'absolute',
              bottom: 16,
              left: 16,
              right: 16,
              zIndex: 500,
              background: 'rgba(10, 14, 24, 0.88)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: '10px 14px',
              fontSize: 13
            }}
          >
            <XeroIcon emoji="📍" size={16} /> No lands or sculptures in this view yet — explore All Lands or create one nearby!
          </div>
        )}
      </div>

      {qrPopupParcel && (
        <LandQrCodePopover parcel={qrPopupParcel} onClose={() => setQrPopupParcel(null)} />
      )}
    </div>
  );
}
