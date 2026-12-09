import React, { useMemo } from 'react';
import { resolveApiUrl } from '../utils/api.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import { formatShortDate } from '../utils/landMapHelpers.js';
import { openShareHub } from '../utils/shareHistory.js';
import { buildParcelShareUrl, resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import SculptureThumbnail from './SculptureThumbnail.jsx';
import ShareIcon from './ShareIcon.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import XeroIcon from './XeroIcon.jsx';

const SAFE_IMAGE_SRC_RE = /^(https?:\/\/|\/api\/|data:image\/(png|jpeg|jpg|webp);base64,)/i;

/**
 * Resolves a snapshot / preview image URL safely for cross-origin Pages -> Worker deployments.
 */
export function resolveGalleryImageSrc(raw) {
  const clean = String(raw || '').trim();
  if (!clean || !SAFE_IMAGE_SRC_RE.test(clean)) return '';
  if (clean.startsWith('/api/')) {
    return resolveApiUrl(clean) || clean;
  }
  return clean;
}

/**
 * Responsive masonry column count:
 *  - Docked sidebar (~340px): crisp 2-column masonry wall
 *  - Expanded full-width gallery: 2 to 5 columns scaling cleanly with viewport width
 */
export function computeMasonryColumnCount({ expanded = false, viewportWidth = 1280 } = {}) {
  const vw = Number.isFinite(Number(viewportWidth)) ? Number(viewportWidth) : 1280;
  if (!expanded) {
    return vw < 340 ? 1 : 2;
  }
  if (vw >= 1360) return 5;
  if (vw >= 1040) return 4;
  if (vw >= 720) return 3;
  if (vw >= 440) return 2;
  return 1;
}

/**
 * Distributes items left-to-right across N masonry columns so newest items always sit at
 * the top and appending more pages on scroll never reshuffles existing cards.
 */
export function distributeMasonryColumns(items = [], columnCount = 2) {
  const count = Math.max(1, Math.min(6, Math.floor(Number(columnCount) || 2)));
  const cols = Array.from({ length: count }, () => []);
  for (let i = 0; i < items.length; i += 1) {
    cols[i % count].push({ item: items[i], index: i });
  }
  return cols;
}

/**
 * Matches a search query against a screenshot's live land name, model name, creator handle, or parcel ID.
 */
export function matchesSnapshotFilterQuery(snap, rawQuery, liveLandName = '') {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const cleanHandle = q.replace(/^@+/, '');
  const haystack = [
    liveLandName,
    snap?.landName,
    snap?.modelName,
    snap?.parcelId,
    snap?.username ? `@${String(snap.username).replace(/^@+/, '')}` : '',
    snap?.username
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q) || (cleanHandle && haystack.includes(cleanHandle));
}

/**
 * Extracts real public 3D/custom Land preview screenshots (excluding default logo-only lands)
 * into snapshot-compatible objects so the masonry screenshot wall includes captured land views.
 */
export function extractPublicLandScreenshots(
  parcels = [],
  { getLiveLandName = null, publicOrigin = 'https://spray.land' } = {}
) {
  const out = [];
  const seen = new Set();
  for (const p of parcels || []) {
    const pid = String(p?.parcelId || '').trim().toUpperCase();
    if (!pid || seen.has(pid)) continue;
    const mode = String(p?.ogImageMode || p?.settings?.ogImageMode || 'auto').toLowerCase();
    if (mode === 'logo') continue;
    const rawCustom = String(p?.ogCustomImageUrl || p?.settings?.ogCustomImageUrl || '').trim();
    const rawAuto = String(p?.ogPreviewImageUrl || p?.settings?.ogPreviewImageUrl || '').trim();
    const rawImg = mode === 'custom' ? rawCustom || rawAuto : rawAuto || rawCustom;
    if (!rawImg || !SAFE_IMAGE_SRC_RE.test(rawImg)) continue;
    // Skip inline SVG placeholders; only surface raster screenshots
    if (/\.svg(\?|$)/i.test(rawImg) || rawImg.startsWith('data:image/svg')) continue;
    seen.add(pid);

    const landName =
      (typeof getLiveLandName === 'function' ? getLiveLandName(p, '') : '') ||
      resolveLandDisplayName(p, { defaultName: 'Land' });
    const lat = Number(p?.centerLat ?? p?.volume?.centerLat);
    const lng = Number(p?.centerLng ?? p?.volume?.centerLng);
    const landUrl = buildParcelShareUrl({
      origin: publicOrigin,
      parcelId: pid,
      customName: landName,
      compact: true
    });
    const ownerUsername = String(p?.ownerUsername || '').replace(/^@+/, '').trim();

    out.push({
      id: `land-shot:${pid}`,
      kind: 'land-preview',
      userSub: String(p?.ownerSub || ''),
      username: ownerUsername,
      avatarImage: String(p?.ownerAvatar || ''),
      parcelId: pid,
      landName,
      landUrl,
      shareUrl: landUrl,
      sculptureId: '',
      modelName: '',
      targetType: 'land',
      status: 'ready',
      imageUrl: rawImg,
      thumbUrl: rawImg,
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      createdAt: String(p?.ogPreviewUpdatedAt || p?.settings?.ogPreviewUpdatedAt || p?.updatedAt || p?.createdAt || ''),
      isLandPreviewShot: true,
      sculptureCount: Number(p?.sculptureCount ?? p?.sculptures?.length ?? 0),
      nft: null
    });
  }
  return out;
}

export default function DesktopGalleryMasonry({
  scrollRef = null,
  loadMoreRef = null,
  pageSize = 10,
  galleryFilter = 'all', // 'all' | 'snapshots' | 'art'
  onChangeFilter = null,
  areaFilter = 'nearby',
  onSwitchToGlobal = null,
  searchQuery = '',
  sidebarExpanded = false,
  onToggleExpand = null,
  columnCount = 2,
  publicSnapshotsLoading = false,
  publicSnapshotsError = '',
  onRetrySnapshots = null,
  totalSnapshotCount = 0,
  globalSnapshotCount = 0,
  totalArtCount = 0,
  visibleEntries = [],
  totalEntryCount = 0,
  hasMoreItems = false,
  hasMoreServerSnapshots = false,
  loadingMoreServerSnapshots = false,
  onLoadMore = null,
  activeSculptureId = '',
  ownedParcelIds = [],
  copiedId = '',
  onCopiedId = null,
  getLiveLandName,
  onOpenSculpture,
  onOpenSnapshot,
  onVisitLand,
  onOpenProfile = null,
  onMarkSculptureInteracted = null
}) {
  const columns = useMemo(
    () => distributeMasonryColumns(visibleEntries, columnCount),
    [visibleEntries, columnCount]
  );

  const remainingLocal = Math.max(0, totalEntryCount - visibleEntries.length);
  const showLoadMore = hasMoreItems || (galleryFilter !== 'art' && hasMoreServerSnapshots);
  const cleanQuery = String(searchQuery || '').trim();

  const handleShareSnapshot = async (e, snap, liveLandName) => {
    e.stopPropagation();
    const shareUrl =
      (snap.parcelId ? buildLandOgShareUrl({ parcelId: snap.parcelId }) : '') ||
      snap.landUrl ||
      snap.shareUrl ||
      '';
    const previewImg = resolveGalleryImageSrc(snap.imageUrl || snap.thumbUrl);
    const opened = openShareHub({
      kind: 'land',
      parcelId: snap.parcelId || '',
      title: snap.modelName ? `${snap.modelName} @ ${liveLandName}` : liveLandName,
      landName: liveLandName,
      subtitle: snap.username ? `Shot by @${String(snap.username).replace(/^@+/, '')}` : 'SPRAY.LAND Screenshot',
      shareUrl,
      previewImageUrl: previewImg,
      isOwnLand: Boolean(snap.parcelId && ownedParcelIds.includes(snap.parcelId))
    });
    if (!opened && shareUrl) {
      await copyToClipboard(shareUrl);
      onCopiedId?.(snap.id);
    }
  };

  const handleShareSculpture = async (e, sc, liveLandName) => {
    e.stopPropagation();
    const shareUrl =
      buildSculptureOgShareUrl({ sculptureId: sc.id }) || buildSculptureShareUrl(sc.id);
    const opened = openShareHub({
      kind: 'sculpture',
      sculptureId: sc.id,
      parcelId: sc.parcelId || '',
      title: sc.title || '3D Sculpture',
      landName: liveLandName,
      subtitle: liveLandName,
      shareUrl,
      isOwnLand: Boolean(sc.parcelId && ownedParcelIds.includes(sc.parcelId))
    });
    if (!opened) {
      await copyToClipboard(shareUrl);
      onCopiedId?.(sc.id);
    }
  };

  const renderSnapshotCard = (snap) => {
    const liveLandName = snap.parcelId
      ? getLiveLandName({ parcelId: snap.parcelId, customName: snap.landName }, snap.landName || 'Land')
      : snap.landName || 'Land';
    const imgSrc = resolveGalleryImageSrc(snap.thumbUrl || snap.imageUrl);
    const isNft = Boolean(snap.nft?.autoMinted && snap.nft?.tokenId);
    const isLandShot = Boolean(snap.isLandPreviewShot);
    const title = snap.modelName || liveLandName;
    const handle = String(snap.username || '').replace(/^@+/, '').trim();
    const dateLabel = snap.createdAt ? formatShortDate(snap.createdAt) : '';

    return (
      <article
        key={`snap-${snap.id}`}
        className={`desktop-gallery-card is-snapshot${isLandShot ? ' is-land-shot' : ''}`}
        data-testid="desktop-gallery-snapshot-card"
        data-gallery-item="true"
        data-snapshot-id={snap.id}
        data-parcel-id={snap.parcelId || ''}
      >
        <button
          type="button"
          className="gallery-shot-media-btn"
          data-testid="desktop-gallery-snapshot-open-btn"
          aria-label={`View screenshot of ${title}${handle ? ` by @${handle}` : ''}`}
          onClick={() => onOpenSnapshot?.(snap)}
        >
          {imgSrc ? (
            <img
              src={imgSrc}
              alt={snap.modelName ? `${snap.modelName} on ${liveLandName}` : `${liveLandName} screenshot`}
              className="gallery-shot-img"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="gallery-shot-fallback mono">📸</div>
          )}
          <span className={`gallery-shot-badge mono${isNft ? ' is-nft' : isLandShot ? ' is-land' : ''}`}>
            {isNft ? `SSNAP #${snap.nft.tokenId}` : isLandShot ? '🗺️ 3D View' : '📸 Shot'}
          </span>
        </button>

        <div className="gallery-card-body gallery-shot-body">
          <div className="gallery-shot-head">
            <strong className="gallery-card-title" title={title}>
              {title}
            </strong>
            {dateLabel && <span className="gallery-shot-date mono">{dateLabel}</span>}
          </div>

          {snap.modelName && liveLandName && liveLandName !== snap.modelName && (
            <div className="gallery-shot-sub-land" title={liveLandName}>
              {liveLandName}
            </div>
          )}

          <div className="gallery-shot-actions-row">
            {snap.parcelId ? (
              <button
                type="button"
                className="btn gallery-visit-land-btn"
                data-testid="desktop-gallery-visit-land-btn"
                title={`Visit ${liveLandName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onVisitLand?.({
                    parcelId: snap.parcelId,
                    customName: liveLandName,
                    displayName: liveLandName,
                    centerLat: snap.lat,
                    centerLng: snap.lng
                  });
                }}
              >
                <span aria-hidden="true">📍</span>
                <span className="gallery-visit-land-lbl">Visit Land</span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="button"
              className="btn gallery-card-action-btn"
              data-testid="desktop-gallery-snapshot-share-btn"
              aria-label={`Share screenshot of ${liveLandName}`}
              title="Share (link, X, Instagram, QR & more)"
              onClick={(e) => handleShareSnapshot(e, snap, liveLandName)}
            >
              {copiedId === snap.id ? '✓' : <ShareIcon size={13} />}
            </button>
          </div>

          {handle && (
            <div className="gallery-shot-creator-row">
              <UserHandleBadge
                user={{
                  id: snap.userSub,
                  username: handle,
                  avatarImage: snap.avatarImage || ''
                }}
                fallback="Creator"
                size="xs"
                onClick={
                  onOpenProfile
                    ? (e) => {
                        e?.stopPropagation?.();
                        onOpenProfile(handle);
                      }
                    : undefined
                }
              />
            </div>
          )}
        </div>
      </article>
    );
  };

  const renderSculptureCard = (sc) => {
    const isActive = activeSculptureId === sc.id;
    const liveLandName = getLiveLandName(sc);

    return (
      <div
        key={`sc-${sc.id}`}
        className={`desktop-gallery-card is-artwork ${isActive ? 'is-selected' : ''}`.trim()}
        data-testid="desktop-gallery-card"
        data-gallery-item="true"
        data-sculpture-id={sc.id}
        onPointerEnter={() => onMarkSculptureInteracted?.(sc.id)}
        onFocus={() => onMarkSculptureInteracted?.(sc.id)}
        onClick={() => onOpenSculpture?.(sc)}
        role="button"
        tabIndex={0}
        aria-label={`Open ${sc.title || 'Sculpture'} in 3D`}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenSculpture?.(sc);
          }
        }}
      >
        <SculptureThumbnail sculpture={sc} variant="square" allowWebgl={true} />
        <div className="gallery-card-body">
          <strong className="gallery-card-title" title={sc.title}>
            {sc.title}
          </strong>
          {sc.parcelId ? (
            <button
              type="button"
              className="badge gold gallery-card-land is-clickable-land"
              data-testid="desktop-gallery-visit-land-btn"
              title={`Visit ${liveLandName}`}
              onClick={(e) => {
                e.stopPropagation();
                onVisitLand?.({
                  parcelId: sc.parcelId,
                  customName: liveLandName,
                  displayName: liveLandName,
                  centerLat: sc.lat,
                  centerLng: sc.lng
                });
              }}
            >
              📍 {liveLandName}
            </button>
          ) : (
            <span className="badge gold gallery-card-land" title={liveLandName}>
              {liveLandName}
            </span>
          )}
          <div className="gallery-card-footer">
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
            />
            <div className="gallery-card-actions">
              <button
                type="button"
                className="btn gallery-card-action-btn"
                data-testid="desktop-gallery-share-btn"
                aria-label={`Share ${sc.title || '3D artwork'}`}
                title="Share (link, X, Instagram, QR & more)"
                onClick={(e) => handleShareSculpture(e, sc, liveLandName)}
              >
                {copiedId === sc.id ? '✓' : <ShareIcon size={14} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="desktop-gallery-shell" data-testid="desktop-gallery-shell">
      {/* Compact filter pill strip + full-screen masonry toggle */}
      <div className="desktop-gallery-toolbar" role="tablist" aria-label="Gallery view filter">
        <button
          type="button"
          role="tab"
          aria-selected={galleryFilter === 'all'}
          className={`btn btn-xs gallery-filter-pill ${galleryFilter === 'all' ? 'btn-primary' : ''}`.trim()}
          data-testid="gallery-filter-all"
          onClick={() => onChangeFilter?.('all')}
        >
          All
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={galleryFilter === 'snapshots'}
          className={`btn btn-xs gallery-filter-pill ${galleryFilter === 'snapshots' ? 'btn-primary' : ''}`.trim()}
          data-testid="gallery-filter-snapshots"
          onClick={() => onChangeFilter?.('snapshots')}
        >
          <XeroIcon emoji="📸" size={11} />
          <span>Shots{totalSnapshotCount > 0 ? ` (${totalSnapshotCount})` : ''}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={galleryFilter === 'art'}
          className={`btn btn-xs gallery-filter-pill ${galleryFilter === 'art' ? 'btn-primary' : ''}`.trim()}
          data-testid="gallery-filter-art"
          onClick={() => onChangeFilter?.('art')}
        >
          <XeroIcon emoji="🗿" size={11} />
          <span>Art{totalArtCount > 0 ? ` (${totalArtCount})` : ''}</span>
        </button>
        {typeof onToggleExpand === 'function' && (
          <button
            type="button"
            className={`btn btn-xs gallery-expand-pill ${sidebarExpanded ? 'is-active' : ''}`.trim()}
            data-testid="gallery-expand-btn"
            aria-label={sidebarExpanded ? 'Restore sidebar gallery' : 'Expand full-screen masonry gallery'}
            title={sidebarExpanded ? 'Restore sidebar' : 'Expand full-screen masonry wall'}
            onClick={onToggleExpand}
          >
            {sidebarExpanded ? '↙' : '⤢'}
          </button>
        )}
      </div>

      {/* Scrollable masonry viewport (display: block prevents CSS Grid 0px card collapse!) */}
      <div
        ref={scrollRef}
        className={`desktop-nearby-list desktop-gallery-grid${sidebarExpanded ? ' is-expanded' : ''}`}
        aria-label="Sculpture and Public Screenshot Gallery"
        data-testid="desktop-gallery-grid"
        data-gallery-layout="masonry"
        data-gallery-columns={String(columns.length)}
        data-gallery-page-size={String(pageSize)}
        onScroll={(e) => {
          if (!showLoadMore) return;
          const el = e.currentTarget;
          if (el.scrollHeight > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 96) {
            onLoadMore?.();
          }
        }}
      >
        {publicSnapshotsError && galleryFilter === 'snapshots' && visibleEntries.length === 0 ? (
          <div className="gallery-empty-state" role="status">
            <p>{publicSnapshotsError}</p>
            {onRetrySnapshots && (
              <button type="button" className="btn btn-xs btn-primary" onClick={onRetrySnapshots}>
                Retry loading screenshots
              </button>
            )}
          </div>
        ) : publicSnapshotsLoading && visibleEntries.length === 0 ? (
          <div className="gallery-masonry-skeleton" aria-label="Loading public screenshots">
            <div className="gallery-skeleton-tile is-tall" />
            <div className="gallery-skeleton-tile is-med" />
            <div className="gallery-skeleton-tile is-med" />
            <div className="gallery-skeleton-tile is-tall" />
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="gallery-empty-state" data-testid="desktop-gallery-empty">
            {cleanQuery ? (
              <p>
                No {galleryFilter === 'snapshots' ? 'screenshots' : galleryFilter === 'art' ? 'sculptures' : 'items'}{' '}
                match &ldquo;{cleanQuery}&rdquo;.
              </p>
            ) : galleryFilter === 'snapshots' && areaFilter === 'nearby' && globalSnapshotCount > 0 ? (
              <>
                <p>No public screenshots captured near here yet.</p>
                {onSwitchToGlobal && (
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    data-testid="gallery-show-global-shots-btn"
                    onClick={onSwitchToGlobal}
                  >
                    Show all {globalSnapshotCount} Global screenshots
                  </button>
                )}
              </>
            ) : galleryFilter === 'snapshots' ? (
              <p>
                No public screenshots yet. Visit a land in AR or open Camera Snapshot mode to share the first shot!
              </p>
            ) : (
              <p>No published sculptures or screenshots in the gallery yet.</p>
            )}
          </div>
        ) : (
          <>
            <div
              className="desktop-gallery-masonry-cols"
              data-testid="desktop-gallery-masonry-cols"
              style={{ '--gallery-cols': String(columns.length) }}
            >
              {columns.map((col, colIdx) => (
                <div
                  key={`col-${colIdx}`}
                  className="desktop-gallery-masonry-col"
                  data-testid="desktop-gallery-masonry-col"
                >
                  {col.map(({ item }) =>
                    item.type === 'snapshot'
                      ? renderSnapshotCard(item.data)
                      : renderSculptureCard(item.data)
                  )}
                </div>
              ))}
            </div>

            {showLoadMore && (
              <div
                ref={loadMoreRef}
                className="desktop-gallery-load-more-wrap"
                data-testid="desktop-gallery-load-more-sentinel"
              >
                <button
                  type="button"
                  className="btn"
                  data-testid="desktop-gallery-load-more-btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  disabled={loadingMoreServerSnapshots && remainingLocal === 0}
                  onClick={onLoadMore}
                >
                  {loadingMoreServerSnapshots && remainingLocal === 0
                    ? 'Loading more screenshots…'
                    : remainingLocal > 0
                    ? `Load more (${remainingLocal} remaining)`
                    : 'Load more public screenshots'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
