import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getCachedSculptureThumbnail,
  getSculptureThumbnailSignature,
  hasLive3dThumbnailGeometry,
  projectVoxelsToIsoCubes,
  renderSculptureThumbnail,
  resolveDirectPreviewUrl
} from '../utils/sculptureThumbnailRenderer.js';

export default function SculptureThumbnail({
  sculpture,
  badgeLabel = '',
  variant = 'card',
  size = null,
  hideBadge = false,
  className = '',
  testId = 'gallery-sculpture-thumb',
  allowWebgl = true
}) {
  const isSquare = variant === 'square';
  const directUrl = resolveDirectPreviewUrl(sculpture);
  const hasLive3d = hasLive3dThumbnailGeometry(sculpture);
  const sig = getSculptureThumbnailSignature(sculpture);
  const [thumbUrl, setThumbUrl] = useState(() =>
    getCachedSculptureThumbnail(sculpture, { preferLive3d: hasLive3d })
  );
  const [renderedLive3d, setRenderedLive3d] = useState(
    () => Boolean(hasLive3d && thumbUrl && thumbUrl !== directUrl)
  );
  const [isVisible, setIsVisible] = useState(
    () => typeof IntersectionObserver !== 'function'
  );
  const hostRef = useRef(null);

  useEffect(() => {
    const cached = getCachedSculptureThumbnail(sculpture, { preferLive3d: hasLive3d });
    setThumbUrl(cached);
    setRenderedLive3d(Boolean(hasLive3d && cached && cached !== directUrl));
  }, [sig, directUrl, hasLive3d, sculpture]);

  const needsLiveRender = Boolean(
    allowWebgl && hasLive3d && !renderedLive3d && sculpture
  );

  useEffect(() => {
    if (!needsLiveRender || isVisible) return undefined;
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
      { rootMargin: '120px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [needsLiveRender, isVisible]);

  useEffect(() => {
    if (!needsLiveRender || !isVisible || !sculpture) return undefined;
    let cancelled = false;
    renderSculptureThumbnail(sculpture, { preferLive3d: true }).then((url) => {
      if (!cancelled && url) {
        setThumbUrl(url);
        setRenderedLive3d(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsLiveRender, isVisible, sig, sculpture]);

  const svgW = isSquare ? 120 : 160;
  const svgH = 120;

  const isoCubes = useMemo(() => {
    if (thumbUrl || sculpture?.modelType === 'custom-3d') return [];
    if (!Array.isArray(sculpture?.voxels) || sculpture.voxels.length === 0) return [];
    return projectVoxelsToIsoCubes(sculpture.voxels, { width: svgW, height: svgH, maxCubes: 160 });
  }, [thumbUrl, sculpture, svgW, svgH]);

  const formatTag =
    badgeLabel ||
    (sculpture?.modelType === 'custom-3d'
      ? String(sculpture?.customModel?.format || '3D').toUpperCase()
      : '');

  const title = sculpture?.title || 'Sculpture';
  const descSnippet = String(sculpture?.description || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const previewAlt = descSnippet ? `Preview of ${title} — ${descSnippet}` : `Preview of ${title}`;
  const showBadge = Boolean(
    !hideBadge &&
      formatTag &&
      !(isSquare && Number(size || 0) > 0 && Number(size) <= 68)
  );
  const frameStyle =
    isSquare && Number(size) > 0
      ? { width: Number(size), height: Number(size), flexShrink: 0 }
      : undefined;

  return (
    <div
      ref={hostRef}
      className={['gallery-thumb-frame', isSquare ? 'is-square' : '', className]
        .filter(Boolean)
        .join(' ')}
      style={frameStyle}
      data-testid={testId}
      data-thumb-variant={variant}
      data-webgl-deferred={!allowWebgl && !directUrl && !thumbUrl ? 'true' : 'false'}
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
            <radialGradient id={`gThumbBg-${sculpture?.id || 'v'}-${variant}`} cx="50%" cy="48%" r="62%">
              <stop offset="0%" stopColor="rgba(0, 245, 212, 0.14)" />
              <stop offset="100%" stopColor="rgba(8, 13, 24, 0)" />
            </radialGradient>
          </defs>
          <rect width={svgW} height={svgH} fill={`url(#gThumbBg-${sculpture?.id || 'v'}-${variant})`} />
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
