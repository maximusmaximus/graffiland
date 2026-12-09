import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, API_BASE } from '../utils/api.js';
import { requestGlbThumbnail } from '../utils/catalogThumbnailRenderer.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const SOURCE_TABS = [
  { id: 'all', label: 'All (13.7k+)' },
  { id: 'my_models', label: '★ My Models' },
  { id: 'kenney', label: 'Kenney' },
  { id: 'quaternius', label: 'Quaternius' },
  { id: 'kaykit', label: 'KayKit' },
  { id: 'babylon', label: 'Babylon' },
  { id: 'nasa', label: 'NASA' },
  { id: 'khronos', label: 'Khronos' },
  { id: 'pixels', label: 'Pixels' },
  { id: 'xeroemoji', label: 'XeroEmoji' }
];

const SOURCE_META = {
  my_models: { badge: 'My Model', emoji: '⭐', accent: '#facc15' },
  kenney: { badge: 'Kenney', emoji: '🧱', accent: '#00f5d4' },
  quaternius: { badge: 'Quaternius', emoji: '🦊', accent: '#38bdf8' },
  kaykit: { badge: 'KayKit', emoji: '🏰', accent: '#f97316' },
  babylon: { badge: 'Babylon', emoji: '🐉', accent: '#ec4899' },
  nasa: { badge: 'NASA', emoji: '🚀', accent: '#fb7185' },
  khronos: { badge: 'Khronos', emoji: '💎', accent: '#34d399' },
  pixels: { badge: 'Pixels', emoji: '🕹️', accent: '#a855f7' },
  xeroemoji: { badge: 'XeroEmoji', emoji: '✨', accent: '#ffd166' }
};

function makeFreshShuffleSeed() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatCompactUsageCount(rawCount) {
  const n = Math.max(0, Math.floor(Number(rawCount) || 0));
  if (n < 1000) return String(n);
  if (n < 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1000000) return `${Math.floor(n / 1000)}k`;
  return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}m`;
}

function resolveFetchableModelUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('/') && API_BASE) {
    return `${API_BASE.replace(/\/$/, '')}${u}`;
  }
  return u;
}

function detectTouchPointer(compactProp) {
  if (compactProp) return true;
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
  } catch {
    // ignore in jsdom
  }
  return Number(window.innerWidth || 1024) <= 640;
}

function CatalogItemThumb({ item, onThumbReady = null }) {
  const needsGlbThumb = Boolean(item && !item.previewImageUrl && item.modelUrl);
  const [thumbState, setThumbState] = useState(() => ({
    url: null,
    pending: needsGlbThumb,
    itemId: item?.id || ''
  }));
  const meta = SOURCE_META[item?.source] || SOURCE_META.kenney;

  useEffect(() => {
    if (!item || item.previewImageUrl || !item.modelUrl) return undefined;
    let active = true;
    const req = requestGlbThumbnail(resolveFetchableModelUrl(item.modelUrl));
    req.promise
      .then((dataUrl) => {
        if (!active) return;
        setThumbState({ url: dataUrl || null, pending: false, itemId: item.id });
        if (dataUrl) onThumbReady?.(item.id, dataUrl);
      })
      .catch(() => {
        if (active) setThumbState({ url: null, pending: false, itemId: item.id });
      });
    return () => {
      active = false;
      req.cancel();
    };
  }, [item, onThumbReady]);

  if (item?.previewImageUrl) {
    return (
      <img
        src={item.previewImageUrl}
        alt={item.title}
        className={`catalog-card-thumb-img ${item.source === 'xeroemoji' ? 'is-emoji' : 'is-glb'}`}
        loading="lazy"
      />
    );
  }
  const isCurrent = thumbState.itemId === (item?.id || '');
  const glbThumb = isCurrent ? thumbState.url : null;
  if (glbThumb) {
    return (
      <img
        src={glbThumb}
        alt={item.title}
        className="catalog-card-thumb-img is-glb"
      />
    );
  }
  const isThumbLoading = needsGlbThumb && (!isCurrent || thumbState.pending);
  if (isThumbLoading) {
    return (
      <div className="catalog-card-thumb-placeholder is-loading" aria-hidden="true">
        <SprayCanPendingLoader size={22} testId="catalog-thumb-spray-loader" />
        <span className="mono">.GLB</span>
      </div>
    );
  }
  return (
    <div className="catalog-card-thumb-placeholder" aria-hidden="true">
      <XeroIcon emoji={meta.emoji} size={28} />
      <span className="mono">.GLB</span>
    </div>
  );
}

/**
 * Reusable "Search to Add" box querying 8 open 3D repositories + the signed-in user's own models:
 * - Kenney 3D (CC0), Quaternius (CC0), KayKit 3D (CC0), BabylonJS 3D, NASA 3D (Public Domain),
 *   Khronos PBR, Pixels Atlas, XeroEmoji Pile, and My Models.
 *
 * Features partial-word & typo-tolerant relevance ranking, inline + one-tap partial completion
 * suggestions, persistent circular usage-count badges on every model card, and mouse-wheel /
 * touch-swipe carousel browsing.
 */
export default function Catalog3DSearchBox({
  title = 'Search to Add',
  subtitle = '6 fresh picks each load — search 8 open 3D repos or your own models by name',
  actionLabel = '+ Place on Land',
  busy = false,
  disabled = false,
  disabledReason = '',
  limit = 6,
  compact = false,
  onPlaceItem,
  onSelectItem = null
}) {
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('all');
  const [sortBy, setSortBy] = useState('relevance'); // 'relevance' | 'most_used'
  const [shuffleSeed, setShuffleSeed] = useState(() => makeFreshShuffleSeed());
  const [items, setItems] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [myModelsCount, setMyModelsCount] = useState(0);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [placingId, setPlacingId] = useState('');
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [scrollState, setScrollState] = useState({ canLeft: false, canRight: true });
  const reqSeqRef = useRef(0);
  const carouselRef = useRef(null);
  const searchInputRef = useRef(null);
  const thumbUrlByIdRef = useRef(new Map());
  const isTouchMode = detectTouchPointer(compact);

  const handleThumbReady = useCallback((id, dataUrl) => {
    if (id && dataUrl) {
      thumbUrlByIdRef.current.set(id, dataUrl);
    }
  }, []);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    const trimmed = query.trim();
    const isBrowseRandom = !trimmed && source !== 'my_models' && sortBy !== 'most_used';
    const timer = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const res = await api.searchCatalog({
          q: trimmed,
          source,
          sort: sortBy,
          limit,
          random: isBrowseRandom,
          seed: isBrowseRandom ? shuffleSeed : ''
        });
        if (reqSeqRef.current !== seq) return;
        const list = Array.isArray(res?.items) ? res.items : [];
        const nextSuggestions = trimmed && Array.isArray(res?.suggestions) ? res.suggestions : [];
        const myMeta = Array.isArray(res?.sources)
          ? res.sources.find((s) => s?.id === 'my_models')
          : null;
        if (myMeta && Number.isFinite(Number(myMeta.count))) {
          setMyModelsCount(Number(myMeta.count));
        }
        setItems(list);
        setSuggestions(nextSuggestions);
        setTotalMatches(Number(res?.totalMatches || list.length));
        setSelectedId((prev) => (list.some((it) => it.id === prev) ? prev : ''));
        setActiveSlideIdx(0);
        if (carouselRef.current) {
          carouselRef.current.scrollLeft = 0;
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (carouselRef.current) {
                carouselRef.current.scrollLeft = 0;
              }
            });
          }
        }
      } catch (err) {
        if (reqSeqRef.current !== seq) return;
        setError(err?.message || 'Could not search 3D item catalog.');
        setItems([]);
        setSuggestions([]);
      } finally {
        if (reqSeqRef.current === seq) setLoading(false);
      }
    }, trimmed ? 160 : 0);

    return () => clearTimeout(timer);
  }, [query, source, sortBy, limit, shuffleSeed]);

  const syncScrollMetrics = useCallback(() => {
    const el = carouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const left = el.scrollLeft || 0;
    setScrollState({
      canLeft: left > 4,
      canRight: maxScroll > 4 && left < maxScroll - 4
    });
    if (items.length > 1 && maxScroll > 0) {
      const ratio = Math.max(0, Math.min(1, left / maxScroll));
      setActiveSlideIdx(Math.round(ratio * (items.length - 1)));
    } else {
      setActiveSlideIdx(0);
    }
  }, [items.length]);

  // Desktop mouse wheel -> smooth horizontal scroll across the catalog cards.
  // Attached via useLayoutEffect so the non-passive listener is active synchronously as soon as
  // the carousel enters the DOM (no post-commit passive-effect gap).
  useLayoutEffect(() => {
    const el = carouselRef.current;
    if (!el) return undefined;

    syncScrollMetrics();

    const onWheel = (e) => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 1) return;

      const scale = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? el.clientWidth * 0.8 : 1;
      const rawY = Number(e.deltaY || 0) * scale;
      const rawX = Number(e.deltaX || 0) * scale;
      const delta = Math.abs(rawY) >= Math.abs(rawX) ? rawY : rawX;
      if (!delta) return;

      const curLeft = el.scrollLeft || 0;
      const atStart = curLeft <= 1 && delta < 0;
      const atEnd = curLeft >= maxScroll - 1 && delta > 0;
      if (atStart || atEnd) return;

      e.preventDefault();
      const nextLeft = Math.max(0, Math.min(maxScroll, curLeft + delta));
      el.scrollLeft = nextLeft;
      syncScrollMetrics();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('scroll', syncScrollMetrics, { passive: true });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('scroll', syncScrollMetrics);
    };
  }, [items.length, syncScrollMetrics]);

  const scrollCarouselBy = (direction) => {
    const el = carouselRef.current;
    if (!el) return;
    const step = Math.max(150, Math.round((el.clientWidth || 320) * 0.72));
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextLeft = Math.max(0, Math.min(maxScroll, (el.scrollLeft || 0) + direction * step));
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left: nextLeft, behavior: 'smooth' });
    } else {
      el.scrollLeft = nextLeft;
    }
    syncScrollMetrics();
  };

  const scrollToSlideIndex = (idx) => {
    const el = carouselRef.current;
    if (!el || items.length === 0) return;
    const child = el.children?.[idx];
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    let targetLeft = 0;
    if (child && Number.isFinite(child.offsetLeft)) {
      targetLeft = Math.max(0, Math.min(maxScroll, child.offsetLeft - 6));
    } else if (items.length > 1) {
      targetLeft = Math.round((idx / (items.length - 1)) * maxScroll);
    }
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left: targetLeft, behavior: 'smooth' });
    } else {
      el.scrollLeft = targetLeft;
    }
    setActiveSlideIdx(idx);
  };

  const handleShuffleFresh = () => {
    if (loading) return;
    setQuery('');
    setSuggestions([]);
    setSelectedId('');
    setSortBy('relevance');
    setShuffleSeed(makeFreshShuffleSeed());
  };

  const handleToggleMostUsed = () => {
    if (loading) return;
    setSortBy((prev) => {
      const next = prev === 'most_used' ? 'relevance' : 'most_used';
      if (next === 'relevance' && !query.trim()) {
        setShuffleSeed(makeFreshShuffleSeed());
      }
      return next;
    });
  };

  const trimmedQuery = query.trim();
  const primaryCompletion =
    trimmedQuery && suggestions.length > 0
      ? suggestions.find(
          (s) =>
            s?.text &&
            s.text.toLowerCase().startsWith(trimmedQuery.toLowerCase()) &&
            s.text.length > trimmedQuery.length
        ) || null
      : null;
  const inlineGhostSuffix =
    primaryCompletion && query.length === trimmedQuery.length
      ? primaryCompletion.text.slice(query.length)
      : '';

  const applySuggestion = (nextText) => {
    const clean = String(nextText || '').trim();
    if (!clean) return;
    setQuery(clean);
    setSuggestions([]);
    searchInputRef.current?.focus();
  };

  const handleSearchKeyDown = (e) => {
    if (!primaryCompletion) return;
    const input = e.currentTarget;
    const atEnd =
      typeof input?.selectionStart !== 'number' ||
      input.selectionStart === input.value.length;
    if (e.key === 'Tab' || (e.key === 'ArrowRight' && atEnd && inlineGhostSuffix)) {
      e.preventDefault();
      applySuggestion(primaryCompletion.text);
    }
  };

  const selectedItem = items.find((it) => it.id === selectedId) || null;
  const isActionBusy = Boolean(busy || placingId);

  const handleSelectCard = (item, idx) => {
    if (isActionBusy) return;
    setActiveSlideIdx(idx);
    setSelectedId((prev) => {
      const next = prev === item.id ? '' : item.id;
      if (next && onSelectItem) onSelectItem(item);
      return next;
    });
  };

  const handlePlaceSelected = async (targetItem) => {
    const item = targetItem || selectedItem;
    if (!item || isActionBusy || disabled) return;
    setPlacingId(item.id);
    try {
      await onPlaceItem?.({
        ...item,
        modelUrl: resolveFetchableModelUrl(item.modelUrl),
        previewThumbDataUrl: item.previewImageUrl || thumbUrlByIdRef.current.get(item.id) || null
      });
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id ? { ...it, usageCount: Math.max(0, Number(it.usageCount || 0)) + 1 } : it
        )
      );
      setSelectedId('');
    } finally {
      setPlacingId('');
    }
  };

  return (
    <section
      className={`catalog-search-box ${compact ? 'is-compact' : ''}`}
      data-testid="catalog-search-box"
      aria-label={title}
    >
      <div className="catalog-search-head">
        <div className="catalog-search-title-group">
          <strong className="catalog-search-title">
            <XeroIcon emoji="🔍" size={15} />
            <span>{title}</span>
            <InfoTip title="3D Item Search Libraries">
              Search 13,700+ ready-to-place CC0 &amp; open 3D models &amp; emojis across eight public
              repositories: <strong>Kenney 3D</strong> (CC0), <strong>Quaternius</strong> (CC0),{' '}
              <strong>KayKit 3D</strong> (CC0), <strong>BabylonJS 3D</strong>,{' '}
              <strong>NASA 3D</strong> (Public Domain), <strong>Khronos PBR</strong>,{' '}
              <strong>Pixels Atlas</strong>, and <strong>XeroEmoji Pile</strong> — plus{' '}
              <strong>★ My Models</strong> to find and reuse 3D models you previously made by
              searching their name. Each model card shows a small circle with how many times it has
              been used.
            </InfoTip>
          </strong>
          {!compact && <span className="catalog-search-sub">{subtitle}</span>}
        </div>
        <div className="catalog-search-head-actions">
          <button
            type="button"
            className={`btn btn-xs catalog-most-used-btn ${sortBy === 'most_used' ? 'is-active' : ''}`}
            data-testid="catalog-sort-most-used-btn"
            aria-pressed={sortBy === 'most_used'}
            disabled={loading}
            title={
              sortBy === 'most_used'
                ? 'Sorting by highest usage count — tap to switch back'
                : 'Sort models by highest usage count'
            }
            onClick={handleToggleMostUsed}
          >
            <XeroIcon emoji="🔥" size={12} /> Most Used
          </button>
          <button
            type="button"
            className={`btn btn-xs catalog-shuffle-btn${loading && items.length > 0 ? ' is-spray-pending' : ''}`}
            data-testid="catalog-shuffle-btn"
            disabled={loading}
            title={`Load ${limit} fresh random 3D items`}
            onClick={handleShuffleFresh}
          >
            {loading && items.length > 0 ? (
              <SprayCanPendingLoader size={13} label="Loading…" testId="catalog-reload-spray-loader" />
            ) : (
              <>
                <XeroIcon emoji="🎲" size={12} /> New {limit}
              </>
            )}
          </button>
          {totalMatches > 0 && (
            <span className="badge mono" style={{ fontSize: 10 }}>
              {trimmedQuery
                ? `${totalMatches.toLocaleString()} match${totalMatches === 1 ? '' : 'es'}`
                : `${totalMatches.toLocaleString()} items`}
            </span>
          )}
        </div>
      </div>

      <div className="catalog-search-controls">
        <div className="catalog-search-input-wrap">
          {inlineGhostSuffix && (
            <div
              className="catalog-search-ghost-overlay"
              data-testid="catalog-inline-ghost"
              aria-hidden="true"
            >
              <span className="catalog-search-ghost-typed">{query}</span>
              <span className="catalog-search-ghost-suffix">{inlineGhostSuffix}</span>
            </div>
          )}
          <input
            ref={searchInputRef}
            type="search"
            className={`input catalog-search-input ${inlineGhostSuffix ? 'has-ghost-completion' : ''}`}
            data-testid="catalog-search-input"
            aria-label="Search 3D items to add"
            placeholder="Search drag, chest, cannon, chair, guitar, or your model name..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {inlineGhostSuffix && (
            <button
              type="button"
              className="catalog-search-complete-btn"
              data-testid="catalog-inline-complete-btn"
              title={`Complete to "${primaryCompletion.text}" (Tab)`}
              onClick={() => applySuggestion(primaryCompletion.text)}
            >
              Tab ↵
            </button>
          )}
          {query && (
            <button
              type="button"
              className="catalog-search-clear-btn"
              aria-label="Clear search query"
              onClick={() => {
                setQuery('');
                setSuggestions([]);
                setShuffleSeed(makeFreshShuffleSeed());
              }}
            >
              ✕
            </button>
          )}
        </div>

        {trimmedQuery && suggestions.length > 0 && (
          <div
            className="catalog-autocomplete-list"
            data-testid="catalog-autocomplete-list"
            role="listbox"
            aria-label="Partial word completions"
          >
            {suggestions.map((sug) => {
              const lowerText = String(sug.text || '').toLowerCase();
              const lowerQ = trimmedQuery.toLowerCase();
              const startsClean = lowerText.startsWith(lowerQ);
              return (
                <button
                  key={`${sug.source || 'all'}:${sug.text}`}
                  type="button"
                  role="option"
                  aria-selected="false"
                  className={`catalog-autocomplete-chip ${sug.isMyModel ? 'is-my-model' : ''}`}
                  data-testid="catalog-autocomplete-chip"
                  onClick={() => applySuggestion(sug.text)}
                >
                  {sug.isMyModel && <span className="catalog-autocomplete-star" aria-hidden="true">★</span>}
                  {startsClean ? (
                    <>
                      <strong className="catalog-autocomplete-matched">
                        {sug.text.slice(0, trimmedQuery.length)}
                      </strong>
                      <span className="catalog-autocomplete-tail">
                        {sug.text.slice(trimmedQuery.length)}
                      </span>
                    </>
                  ) : (
                    <span>{sug.text}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className="catalog-source-pills" role="tablist" aria-label="Filter 3D asset library">
          {SOURCE_TABS.map((tab) => {
            const label =
              tab.id === 'my_models' && myModelsCount > 0
                ? `${tab.label} (${myModelsCount})`
                : tab.label;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={source === tab.id}
                data-testid={`catalog-source-tab-${tab.id}`}
                className={`btn btn-xs catalog-source-pill ${source === tab.id ? 'btn-primary' : ''} ${
                  tab.id === 'my_models' ? 'is-my-models-tab' : ''
                }`.trim()}
                onClick={() => {
                  setSource(tab.id);
                  if (!query.trim()) setShuffleSeed(makeFreshShuffleSeed());
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="status-banner status-banner-error" role="alert" style={{ fontSize: 11.5 }}>
          ⚠️ {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="catalog-search-empty" role="status">
          <SprayCanPendingLoader
            size={22}
            label={`Loading ${limit} fresh 3D items across 8 open 3D repositories & My Models…`}
            testId="catalog-search-spray-loader"
          />
        </div>
      ) : items.length === 0 ? (
        <div className="catalog-search-empty" role="status">
          {source === 'my_models' && !trimmedQuery ? (
            <>
              No saved models under <strong>My Models</strong> yet. Sign in and publish a 3D model
              or voxel sculpture to search and reuse it here by name.
            </>
          ) : (
            <>
              No matching 3D items found for &ldquo;{query}&rdquo;. Try partial words like{' '}
              <code>drag</code>, <code>chest</code>, <code>can</code>, or <code>gui</code>.
            </>
          )}
        </div>
      ) : (
        <div className="catalog-carousel-shell" data-testid="catalog-carousel-shell">
          {!isTouchMode && items.length > 2 && (
            <button
              type="button"
              className={`catalog-carousel-nav is-prev ${scrollState.canLeft ? '' : 'is-dim'}`}
              data-testid="catalog-scroll-prev"
              aria-label="Scroll 3D items left"
              title="Scroll left (or use mouse wheel)"
              onClick={() => scrollCarouselBy(-1)}
            >
              ‹
            </button>
          )}
          <div
            ref={carouselRef}
            className={`catalog-results-grid catalog-results-carousel ${
              isTouchMode ? 'is-touch-swipe' : 'is-wheel-scroll'
            }`}
            data-testid="catalog-results-grid"
            data-carousel-mode={isTouchMode ? 'swipe' : 'wheel'}
            role="listbox"
            aria-label="Matching 3D catalog items"
          >
            {items.map((item, idx) => {
              const isSelected = selectedId === item.id;
              const meta = SOURCE_META[item.source] || SOURCE_META.kenney;
              const usageCount = Math.max(0, Math.floor(Number(item.usageCount) || 0));
              const usageLabel = formatCompactUsageCount(usageCount);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`catalog-item-card-${item.id}`}
                  data-catalog-source={item.source}
                  className={`catalog-item-card ${isSelected ? 'is-selected' : ''}`}
                  disabled={isActionBusy}
                  onClick={() => handleSelectCard(item, idx)}
                  title={`${item.title} · ${item.sourceName} · Used ${usageCount} time${usageCount === 1 ? '' : 's'}`}
                >
                  <div className="catalog-item-thumb-stage">
                    <CatalogItemThumb item={item} onThumbReady={handleThumbReady} />
                    <span
                      className={`catalog-usage-circle ${usageCount > 0 ? 'has-usage' : ''}`}
                      data-testid="catalog-usage-badge"
                      data-usage-count={usageCount}
                      aria-label={`Used ${usageCount} time${usageCount === 1 ? '' : 's'}`}
                      title={`Used ${usageCount} time${usageCount === 1 ? '' : 's'}`}
                    >
                      {usageLabel}
                    </span>
                    <span
                      className={`catalog-source-chip is-${item.source}`}
                      style={{ borderColor: meta.accent }}
                    >
                      {meta.badge}
                    </span>
                    {isSelected && <span className="catalog-selected-check">✓</span>}
                  </div>
                  <div className="catalog-item-card-name">{item.title}</div>
                </button>
              );
            })}
          </div>
          {!isTouchMode && items.length > 2 && (
            <button
              type="button"
              className={`catalog-carousel-nav is-next ${scrollState.canRight ? '' : 'is-dim'}`}
              data-testid="catalog-scroll-next"
              aria-label="Scroll 3D items right"
              title="Scroll right (or use mouse wheel)"
              onClick={() => scrollCarouselBy(1)}
            >
              ›
            </button>
          )}
        </div>
      )}

      {items.length > 1 && (
        <div className="catalog-carousel-footer" data-testid="catalog-carousel-footer">
          <span className="catalog-carousel-hint" data-testid="catalog-carousel-hint">
            {isTouchMode ? (
              <>
                <XeroIcon emoji="👆" size={12} /> Swipe left/right to browse ({items.length})
              </>
            ) : (
              <>
                <XeroIcon emoji="🖱️" size={12} /> Scroll mouse wheel to browse ({items.length})
              </>
            )}
          </span>
          <div className="catalog-carousel-dots" role="group" aria-label="Jump to catalog item">
            {items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`catalog-carousel-dot ${idx === activeSlideIdx ? 'is-active' : ''}`}
                aria-label={`Show item ${idx + 1} of ${items.length}: ${item.title}`}
                aria-current={idx === activeSlideIdx ? 'true' : undefined}
                onClick={() => scrollToSlideIndex(idx)}
              />
            ))}
          </div>
        </div>
      )}

      {disabled && disabledReason && (
        <div
          className="catalog-place-disabled-banner"
          data-testid="catalog-place-disabled-reason"
          role="alert"
        >
          <XeroIcon emoji="⚠️" size={13} />
          <span>{disabledReason}</span>
        </div>
      )}

      {selectedItem && (
        <div className="catalog-selected-footer" data-testid="catalog-selected-bar">
          <div className="catalog-selected-preview-wrap" data-testid="catalog-selected-preview">
            <div className="catalog-selected-preview-thumb">
              <CatalogItemThumb item={selectedItem} onThumbReady={handleThumbReady} />
            </div>
            <div className="catalog-selected-meta">
              <strong>{selectedItem.title}</strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                {selectedItem.sourceName} · Used{' '}
                {Math.max(0, Math.floor(Number(selectedItem.usageCount) || 0))}×
              </span>
            </div>
          </div>
          <button
            type="button"
            className={`btn btn-sm btn-primary${placingId === selectedItem.id || busy ? ' is-spray-pending' : ''}`}
            data-testid="catalog-place-selected-btn"
            disabled={isActionBusy || disabled}
            title={disabled && disabledReason ? disabledReason : `Place ${selectedItem.title}`}
            onClick={() => handlePlaceSelected(selectedItem)}
          >
            {placingId === selectedItem.id || busy ? (
              <SprayCanPendingLoader size={16} label="Loading 3D…" testId="catalog-place-spray-loader" />
            ) : (
              actionLabel
            )}
          </button>
        </div>
      )}
    </section>
  );
}
