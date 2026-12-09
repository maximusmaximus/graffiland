import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../utils/api.js';
import {
  getCachedSculptureThumbnail,
  getSculptureThumbnailSignature,
  hasLive3dThumbnailGeometry,
  projectVoxelsToIsoCubes,
  renderSculptureThumbnail,
  resolveDirectPreviewUrl
} from '../utils/sculptureThumbnailRenderer.js';

const MAX_HYDRATED_CACHE = 120;
const MAX_CONCURRENT_HYDRATIONS = 3;
const hydratedDetailCache = new Map();
const inflightHydrations = new Map();
const hydrationQueue = [];
let activeHydrations = 0;

function pumpHydrationQueue() {
  while (activeHydrations < MAX_CONCURRENT_HYDRATIONS && hydrationQueue.length > 0) {
    const task = hydrationQueue.shift();
    if (!task) break;
    activeHydrations += 1;
    Promise.resolve()
      .then(() => api.getSculpture(task.id))
      .then((res) => {
        const full = res?.sculpture || res || null;
        const normalized = full && full.id ? full : null;
        if (hydratedDetailCache.size >= MAX_HYDRATED_CACHE) {
          const oldest = hydratedDetailCache.keys().next().value;
          if (oldest) hydratedDetailCache.delete(oldest);
        }
        hydratedDetailCache.set(task.id, normalized);
        task.resolve(normalized);
      })
      .catch(() => {
        task.resolve(null);
      })
      .finally(() => {
        activeHydrations = Math.max(0, activeHydrations - 1);
        inflightHydrations.delete(task.id);
        pumpHydrationQueue();
      });
  }
}

export function fetchSculpturePreviewDetail(sculptureId) {
  const id = String(sculptureId || '').trim();
  if (!id || typeof api?.getSculpture !== 'function') return Promise.resolve(null);
  if (hydratedDetailCache.has(id)) return Promise.resolve(hydratedDetailCache.get(id));
  if (inflightHydrations.has(id)) return inflightHydrations.get(id);
  const promise = new Promise((resolve) => {
    hydrationQueue.push({ id, resolve });
    pumpHydrationQueue();
  });
  inflightHydrations.set(id, promise);
  return promise;
}

export function clearSculpturePreviewDetailCache() {
  hydratedDetailCache.clear();
  inflightHydrations.clear();
  hydrationQueue.length = 0;
}

export default function SculptureThumbnail({
  sculpture,
  badgeLabel = '',
  variant = 'card',
  size = null,
  hideBadge = false,
  className = '',
  testId = 'gallery-sculpture-thumb',
  allowWebgl = true,
  preferDirectPreview = false,
  hydrateOnVisible = false,
  onHydrated = null,
  onLiveRendered = null
}) {
  const onLiveRenderedRef = useRef(onLiveRendered);
  onLiveRenderedRef.current = onLiveRendered;
  const isSquare = variant === 'square';
  const [hydratedDetail, setHydratedDetail] = useState(() => {
    const id = String(sculpture?.id || '').trim();
    return id && hydratedDetailCache.has(id) ? hydratedDetailCache.get(id) : null;
  });
  const [hydrating, setHydrating] = useState(false);

  useEffect(() => {
    const id = String(sculpture?.id || '').trim();
    setHydratedDetail(id && hydratedDetailCache.has(id) ? hydratedDetailCache.get(id) : null);
    setHydrating(false);
  }, [sculpture?.id]);

  const effectiveSculpture = useMemo(() => {
    if (!sculpture) return null;
    if (!hydratedDetail || String(hydratedDetail.id) !== String(sculpture.id)) return sculpture;
    return {
      ...sculpture,
      previewDataUrl: sculpture.previewDataUrl || hydratedDetail.previewDataUrl || '',
      ogPreviewUrl: sculpture.ogPreviewUrl || hydratedDetail.ogPreviewUrl || '',
      voxels:
        Array.isArray(sculpture.voxels) && sculpture.voxels.length > 0
          ? sculpture.voxels
          : hydratedDetail.voxels,
      customModel: sculpture.customModel || hydratedDetail.customModel || null
    };
  }, [sculpture, hydratedDetail]);

  const directUrl = resolveDirectPreviewUrl(effectiveSculpture);
  const hasLive3d = hasLive3dThumbnailGeometry(effectiveSculpture);
  const sig = getSculptureThumbnailSignature(effectiveSculpture);
  const [directFailed, setDirectFailed] = useState(false);
  const activeDirectUrl = directFailed ? '' : directUrl;
  const preferLive3d = Boolean(hasLive3d && !(preferDirectPreview && activeDirectUrl));

  const [thumbUrl, setThumbUrl] = useState(() =>
    getCachedSculptureThumbnail(effectiveSculpture, { preferLive3d })
  );
  const [renderedLive3d, setRenderedLive3d] = useState(
    () => Boolean(hasLive3d && thumbUrl && thumbUrl !== activeDirectUrl)
  );
  const [renderingLive3d, setRenderingLive3d] = useState(false);
  const [isVisible, setIsVisible] = useState(
    () => typeof IntersectionObserver !== 'function'
  );
  const hostRef = useRef(null);

  useEffect(() => {
    setDirectFailed(false);
  }, [sig, directUrl]);

  useEffect(() => {
    const cached = getCachedSculptureThumbnail(effectiveSculpture, { preferLive3d });
    const nextUrl = directFailed && cached === directUrl ? '' : cached;
    setThumbUrl(nextUrl);
    setRenderedLive3d(Boolean(hasLive3d && nextUrl && nextUrl !== directUrl));
  }, [sig, directUrl, directFailed, hasLive3d, preferLive3d, effectiveSculpture]);

  const needsHydration = Boolean(
    hydrateOnVisible &&
      effectiveSculpture?.id &&
      !activeDirectUrl &&
      !hasLive3d &&
      !hydratedDetailCache.has(String(effectiveSculpture.id).trim())
  );

  const needsLiveRender = Boolean(
    allowWebgl &&
      hasLive3d &&
      !renderedLive3d &&
      !(preferDirectPreview && activeDirectUrl) &&
      effectiveSculpture
  );

  useEffect(() => {
    if ((!needsLiveRender && !needsHydration) || isVisible) return undefined;
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver !== 'function') {
      setIsVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '140px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [needsLiveRender, needsHydration, isVisible]);

  useEffect(() => {
    if (!needsHydration || !isVisible || !effectiveSculpture?.id) return undefined;
    let cancelled = false;
    setHydrating(true);
    fetchSculpturePreviewDetail(effectiveSculpture.id).then((full) => {
      if (cancelled) return;
      setHydrating(false);
      if (full?.id) {
        setHydratedDetail(full);
        onHydrated?.(full);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsHydration, isVisible, effectiveSculpture?.id, onHydrated]);

  useEffect(() => {
    if (!needsLiveRender || !isVisible || !effectiveSculpture) {
      setRenderingLive3d(false);
      return undefined;
    }
    let cancelled = false;
    setRenderingLive3d(true);
    renderSculptureThumbnail(effectiveSculpture, { preferLive3d: true }).then((url) => {
      if (cancelled) return;
      setRenderingLive3d(false);
      if (url) {
        setThumbUrl(url);
        setRenderedLive3d(true);
        if (
          url.startsWith('data:image/') &&
          !String(effectiveSculpture?.previewDataUrl || '').trim()
        ) {
          onLiveRenderedRef.current?.(effectiveSculpture, url);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsLiveRender, isVisible, sig, effectiveSculpture]);

  const svgW = isSquare ? 120 : 160;
  const svgH = 120;

  const isoCubes = useMemo(() => {
    if (thumbUrl || effectiveSculpture?.modelType === 'custom-3d') return [];
    if (!Array.isArray(effectiveSculpture?.voxels) || effectiveSculpture.voxels.length === 0) return [];
    return projectVoxelsToIsoCubes(effectiveSculpture.voxels, {
      width: svgW,
      height: svgH,
      maxCubes: 160,
      marginFraction: isSquare ? 0.07 : 0.12
    });
  }, [thumbUrl, effectiveSculpture, svgW, svgH, isSquare]);

  const formatTag =
    badgeLabel ||
    (effectiveSculpture?.modelType === 'custom-3d'
      ? String(effectiveSculpture?.customModel?.format || '3D').toUpperCase()
      : '');

  const title = effectiveSculpture?.title || 'Sculpture';
  const descSnippet = String(effectiveSculpture?.description || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const previewAlt = descSnippet ? `Preview of ${title} — ${descSnippet}` : `Preview of ${title}`;
  const showBadge = Boolean(
    !hideBadge &&
      formatTag &&
      !(isSquare && Number(size || 0) > 0 && Number(size) <= 68)
  );
  const isLoadingPreview = Boolean(!thumbUrl && isoCubes.length === 0 && (hydrating || renderingLive3d));
  const frameStyle =
    isSquare && Number(size) > 0
      ? {
          width: Number(size),
          height: Number(size),
          minWidth: Number(size),
          minHeight: Number(size),
          flexShrink: 0
        }
      : undefined;

  return (
    <div
      ref={hostRef}
      className={[
        'gallery-thumb-frame',
        isSquare ? 'is-square' : '',
        isLoadingPreview ? 'is-thumb-loading' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
      style={frameStyle}
      data-testid={testId}
      data-thumb-variant={variant}
      data-thumb-loading={isLoadingPreview ? 'true' : 'false'}
      data-webgl-deferred={!allowWebgl && !activeDirectUrl && !thumbUrl ? 'true' : 'false'}
      data-thumb-kind={
        thumbUrl ? 'image' : isoCubes.length > 0 ? 'voxel-iso' : 'model-placeholder'
      }
    >
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt={previewAlt}
          className="gallery-thumb-img"
          loading="lazy"
          decoding="async"
          onError={() => {
            if (thumbUrl === directUrl) {
              setDirectFailed(true);
            }
            setThumbUrl('');
            setRenderedLive3d(false);
          }}
        />
      ) : isoCubes.length > 0 ? (
        <svg
          className="gallery-thumb-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          role="img"
          aria-label={previewAlt}
        >
          <defs>
            <radialGradient id={`gThumbBg-${effectiveSculpture?.id || 'v'}-${variant}`} cx="50%" cy="48%" r="62%">
              <stop offset="0%" stopColor="rgba(0, 245, 212, 0.14)" />
              <stop offset="100%" stopColor="rgba(8, 13, 24, 0)" />
            </radialGradient>
          </defs>
          <rect width={svgW} height={svgH} fill={`url(#gThumbBg-${effectiveSculpture?.id || 'v'}-${variant})`} />
          {isoCubes.map((cube, idx) => (
            <g key={idx}>
              <polygon points={cube.left} fill={cube.leftFill} />
              <polygon points={cube.right} fill={cube.rightFill} />
              <polygon points={cube.top} fill={cube.topFill} />
            </g>
          ))}
        </svg>
      ) : (
        <svg
          className="gallery-thumb-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          role="img"
          aria-label={`Preview of ${title}`}
        >
          {isSquare ? (
            <>
              <polygon
                points="60,20 94,38 60,56 26,38"
                fill="rgba(0, 245, 212, 0.18)"
                stroke="#00f5d4"
                strokeWidth="1.7"
              />
              <polygon
                points="26,38 60,56 60,94 26,76"
                fill="rgba(0, 187, 249, 0.14)"
                stroke="#00bbf9"
                strokeWidth="1.5"
              />
              <polygon
                points="94,38 60,56 60,94 94,76"
                fill="rgba(255, 62, 127, 0.16)"
                stroke="#ff3e7f"
                strokeWidth="1.5"
              />
            </>
          ) : (
            <>
              <polygon
                points="80,22 114,40 80,58 46,40"
                fill="rgba(0, 245, 212, 0.16)"
                stroke="#00f5d4"
                strokeWidth="1.6"
              />
              <polygon
                points="46,40 80,58 80,94 46,76"
                fill="rgba(0, 187, 249, 0.12)"
                stroke="#00bbf9"
                strokeWidth="1.4"
              />
              <polygon
                points="114,40 80,58 80,94 114,76"
                fill="rgba(255, 62, 127, 0.14)"
                stroke="#ff3e7f"
                strokeWidth="1.4"
              />
            </>
          )}
        </svg>
      )}
      {showBadge && <span className="gallery-thumb-badge mono">{formatTag}</span>}
    </div>
  );
}
