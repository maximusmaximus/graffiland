import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAppFeatureClickthroughUrl,
  getAllProfileFeatureMilestones,
  getCatalogMetadata,
  getWhatsNewChangelogEntries,
  WHATS_NEW_CATEGORIES
} from '../../../shared/featureCatalog.mjs';
import { copyToClipboard } from '../utils/clipboard.js';
import { markWhatsNewReleaseSeen } from '../utils/whatsNewSeen.js';
import BrandLogo from './BrandLogo.jsx';
import WhatsNewVisual from './WhatsNewVisuals.jsx';
import XeroIcon from './XeroIcon.jsx';

function parseProgressFromHash() {
  if (typeof window === 'undefined') return { doneSet: new Set(), hasPersonal: false, passedScore: null };
  try {
    const rawHash = String(window.location.hash || '').replace(/^#/, '');
    if (!rawHash || (!rawHash.includes('done=') && !rawHash.includes('score='))) {
      return { doneSet: new Set(), hasPersonal: false, passedScore: null };
    }
    const params = new URLSearchParams(rawHash);
    const doneRaw = String(params.get('done') || '').trim();
    const doneIds = doneRaw
      ? doneRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const rawScore = params.get('score');
    const parsedScore = rawScore !== null && rawScore !== '' && Number.isFinite(Number(rawScore))
      ? Math.max(0, Math.min(100, Math.round(Number(rawScore))))
      : null;
    return {
      doneSet: new Set(doneIds),
      hasPersonal: doneIds.length > 0 || parsedScore !== null,
      passedScore: parsedScore
    };
  } catch {
    return { doneSet: new Set(), hasPersonal: false, passedScore: null };
  }
}

function formatFriendlyDate(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return 'Recently';
  try {
    const [y, m, d] = clean.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    });
  } catch {
    return clean;
  }
}

/**
 * Dedicated, ultra-clear, zero-jargon "What's New" hub served at https://new.spray.land
 * (and /new locally). Automatically displays newly merged features, visual mini-screenshots,
 * personalized Feature Rating progress (from privacy-safe URL hash), and direct click-through
 * buttons to try every interactive feature on SPRAY.LAND.
 */
export default function WhatsNewPage() {
  const [activeCategory, setActiveCategory] = useState('all');
  const [checklistFilter, setChecklistFilter] = useState('todo');
  const [copiedId, setCopiedId] = useState('');
  const copyTimerRef = useRef(null);

  const milestones = useMemo(() => getAllProfileFeatureMilestones(), []);
  const entries = useMemo(() => getWhatsNewChangelogEntries(), []);
  const catalogMeta = useMemo(() => getCatalogMetadata(), []);
  const progress = useMemo(() => parseProgressFromHash(), []);

  useEffect(() => {
    markWhatsNewReleaseSeen(entries[0]?.id || '');
    if (typeof document !== 'undefined') {
      document.title = "What's New on SPRAY.LAND ✨";
      document.body.classList.add('is-whats-new-page');
      return () => document.body.classList.remove('is-whats-new-page');
    }
    return undefined;
  }, [entries]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const doneCount = useMemo(
    () => milestones.filter((m) => progress.doneSet.has(m.id)).length,
    [milestones, progress.doneSet]
  );

  const displayScore = useMemo(() => {
    if (!progress.hasPersonal) return null;
    if (milestones.length > 0 && doneCount === milestones.length) return 100;
    if (progress.passedScore !== null) return progress.passedScore;
    if (milestones.length === 0) return 0;
    return Math.min(99, Math.round((doneCount / milestones.length) * 100));
  }, [progress.hasPersonal, progress.passedScore, milestones.length, doneCount]);

  const newMilestoneCount = useMemo(
    () => milestones.filter((m) => Boolean(m.isNew)).length,
    [milestones]
  );

  const uncompletedMilestones = useMemo(
    () =>
      milestones
        .filter((m) => !progress.doneSet.has(m.id))
        .sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew))),
    [milestones, progress.doneSet]
  );

  const completedMilestones = useMemo(
    () => milestones.filter((m) => progress.doneSet.has(m.id)),
    [milestones, progress.doneSet]
  );

  const visibleChecklist = useMemo(() => {
    if (!progress.hasPersonal) {
      return [...milestones].sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)));
    }
    if (checklistFilter === 'done') return completedMilestones;
    if (checklistFilter === 'all') return [...uncompletedMilestones, ...completedMilestones];
    return uncompletedMilestones;
  }, [progress.hasPersonal, checklistFilter, milestones, uncompletedMilestones, completedMilestones]);

  const filteredEntries = useMemo(() => {
    if (activeCategory === 'all') return entries;
    if (activeCategory === 'new') return entries.filter((e) => Boolean(e.isNew));
    return entries.filter((e) => e.category === activeCategory);
  }, [entries, activeCategory]);

  const handleCopyItemLink = useCallback(async (id, label) => {
    if (typeof window === 'undefined') return;
    const base = `${window.location.origin}${window.location.pathname}`.replace(/\/+$/, '');
    const shareUrl = id === 'root' ? `${base}/` : `${base}/#${encodeURIComponent(id)}`;
    const ok = await copyToClipboard(shareUrl);
    if (!ok) return;
    setCopiedId(id);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((cur) => (cur === id ? '' : cur));
    }, 1800);
    void label;
  }, []);

  const appHomeUrl = useMemo(() => buildAppFeatureClickthroughUrl('/'), []);
  const appRecentMapUrl = useMemo(() => buildAppFeatureClickthroughUrl('/?open=recent'), []);

  return (
    <div className="wn-page" data-testid="whats-new-page">
      <div className="wn-bg-glow wn-bg-glow-1" aria-hidden="true" />
      <div className="wn-bg-glow wn-bg-glow-2" aria-hidden="true" />

      <header className="wn-topbar">
        <a
          href={appRecentMapUrl}
          className="wn-brand-link"
          data-testid="whats-new-brand-home-link"
          title="Back to main map & recent items"
          aria-label="SPRAY.LAND — Back to main map and recent items"
        >
          <BrandLogo variant="mark" size={30} />
          <span className="wn-brand-wordmark">SPRAY.LAND</span>
          <span className="wn-subdomain-pill">new</span>
        </a>
        <div className="wn-topbar-actions">
          <button
            type="button"
            className={`wn-icon-link-btn ${copiedId === 'root' ? 'is-copy-confirmed' : ''}`.trim()}
            data-testid="whats-new-copy-page-btn"
            aria-label="Copy link to What's New page"
            title={copiedId === 'root' ? 'Copied!' : "Copy link to What's New page"}
            onClick={() => handleCopyItemLink('root', "What's New")}
          >
            {copiedId === 'root' ? (
              '✓'
            ) : (
              <XeroIcon emoji="🔗" size={14} alt="Copy link to What's New page" />
            )}
          </button>
          <a
            href={appHomeUrl}
            className="btn btn-sm btn-primary wn-open-app-btn"
            data-testid="whats-new-open-app-btn"
          >
            <XeroIcon emoji="🚀" size={14} /> Open
          </a>
        </div>
      </header>

      <main className="wn-main">
        {/* Hero */}
        <section className="wn-hero">
          <div className="wn-hero-copy">
            <div className="wn-hero-eyebrow">
              <XeroIcon emoji="✨" size={14} />
              <span>Updated automatically · {formatFriendlyDate(catalogMeta.latestCommitDate)}</span>
            </div>
            <h1 className="wn-hero-title">
              What&apos;s New on <span className="wn-gradient-text">SPRAY.LAND</span>
            </h1>
            <p className="wn-hero-subtitle">
              Discover fresh ways to build in 3D, vote with your community, launch playful
              activities, and share with friends. Every time something new launches, it lands right
              here — and adds new points to your Feature Rating!
            </p>
            <div className="wn-hero-stats">
              <div className="wn-hero-stat">
                <XeroIcon emoji="🆕" size={18} />
                <div>
                  <strong>{newMilestoneCount}</strong>
                  <span>New to try</span>
                </div>
              </div>
              <div className="wn-hero-stat">
                <XeroIcon emoji="⭐" size={18} />
                <div>
                  <strong>{milestones.length}</strong>
                  <span>Total features</span>
                </div>
              </div>
              <div className="wn-hero-stat">
                <XeroIcon emoji="🎉" size={18} />
                <div>
                  <strong>{entries.length}</strong>
                  <span>Highlights</span>
                </div>
              </div>
            </div>
          </div>

          <div className="wn-hero-media">
            <div className="wn-hero-frame">
              <img
                src="/og-image.png"
                alt="SPRAY.LAND 3D Augmented Reality World Preview"
                className="wn-hero-screenshot"
                loading="eager"
              />
              <div className="wn-hero-floating-tag is-top">
                <XeroIcon emoji="🏛️" size={14} /> Land DAOs &amp; Voting
              </div>
              <div className="wn-hero-floating-tag is-bottom">
                <XeroIcon emoji="🎮" size={14} /> 7 Interactive Activities
              </div>
            </div>
          </div>
        </section>

        {/* Feature Rating Progress & Checklist */}
        <section
          className="wn-score-section"
          id="feature-rating"
          data-testid="whats-new-checklist"
        >
          <div className="wn-score-header">
            <div className="wn-score-title-block">
              <h2 className="wn-section-title">
                <XeroIcon emoji="⭐" size={20} />{' '}
                {progress.hasPersonal
                  ? `Your Feature Rating: ${displayScore}/100`
                  : 'Try Everything to Reach 100/100'}
              </h2>
              <p className="wn-section-subtitle">
                {progress.hasPersonal
                  ? uncompletedMilestones.length > 0
                    ? `You’ve tried ${doneCount} of ${milestones.length} features! Try the ${uncompletedMilestones.length} remaining below to climb back to 100/100.`
                    : `Amazing! You’ve tried all ${milestones.length} active features. Check back when the next drop lands!`
                  : `New launches automatically grow this checklist so there’s always something fresh to explore. Tap any feature to jump straight in!`}
              </p>
            </div>
            {progress.hasPersonal && (
              <div className="wn-checklist-tabs" role="tablist" aria-label="Filter checklist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={checklistFilter === 'todo'}
                  className={`wn-chip-btn ${checklistFilter === 'todo' ? 'is-active' : ''}`}
                  onClick={() => setChecklistFilter('todo')}
                >
                  🎯 To Try ({uncompletedMilestones.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={checklistFilter === 'done'}
                  className={`wn-chip-btn ${checklistFilter === 'done' ? 'is-active' : ''}`}
                  onClick={() => setChecklistFilter('done')}
                >
                  ✅ Done ({completedMilestones.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={checklistFilter === 'all'}
                  className={`wn-chip-btn ${checklistFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setChecklistFilter('all')}
                >
                  ✨ All ({milestones.length})
                </button>
              </div>
            )}
          </div>

          {progress.hasPersonal && (
            <div className="wn-score-track" role="progressbar" aria-valuenow={displayScore ?? 0} aria-valuemin={0} aria-valuemax={100}>
              <div className="wn-score-fill" style={{ width: `${displayScore ?? 0}%` }} />
            </div>
          )}

          <div className="wn-milestone-grid">
            {visibleChecklist.map((m) => {
              const isDone = progress.doneSet.has(m.id);
              const href = buildAppFeatureClickthroughUrl(m.ctaPath, {
                markTriedId: m.isAutoRelease ? m.id : ''
              });
              return (
                <article
                  key={m.id}
                  id={`milestone-${m.id}`}
                  className={`wn-milestone-card ${isDone ? 'is-done' : ''} ${m.isNew ? 'is-new' : ''}`.trim()}
                  data-testid="whats-new-milestone-card"
                >
                  <div className="wn-milestone-top">
                    <span className="wn-milestone-emoji">
                      <XeroIcon emoji={m.emoji || '✨'} size={20} />
                    </span>
                    <div className="wn-milestone-badges">
                      {m.isNew && !isDone && <span className="wn-badge is-new">NEW</span>}
                      {isDone ? (
                        <span className="wn-badge is-done">✓ Done</span>
                      ) : (
                        <span className="wn-badge is-pts">+{m.points} pts</span>
                      )}
                    </div>
                  </div>
                  <h3 className="wn-milestone-title">{m.label}</h3>
                  <p className="wn-milestone-tip">{m.tip}</p>
                  <div className="wn-milestone-actions">
                    <a
                      href={href}
                      className={`btn btn-xs ${isDone ? 'btn-outline' : 'btn-primary'} wn-try-btn`}
                      data-testid={`whats-new-try-${m.id}`}
                    >
                      {isDone ? 'Open' : m.ctaLabel || 'Try'}
                    </a>
                    <button
                      type="button"
                      className={`wn-icon-link-btn ${copiedId === `milestone-${m.id}` ? 'is-copy-confirmed' : ''}`.trim()}
                      aria-label={`Copy link to ${m.label}`}
                      title={copiedId === `milestone-${m.id}` ? 'Copied!' : `Copy link to ${m.label}`}
                      onClick={() => handleCopyItemLink(`milestone-${m.id}`, m.label)}
                    >
                      {copiedId === `milestone-${m.id}` ? (
                        '✓'
                      ) : (
                        <XeroIcon emoji="🔗" size={12} alt={`Copy link to ${m.label}`} />
                      )}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* Visual Changelog Feed */}
        <section className="wn-feed-section" id="changelog" data-testid="whats-new-feed">
          <div className="wn-feed-head">
            <div>
              <h2 className="wn-section-title">
                <XeroIcon emoji="🎉" size={20} /> Latest Feature Drops
              </h2>
              <p className="wn-section-subtitle">
                Everything recently released in plain English — tap any feature to jump right in.
              </p>
            </div>
            <div className="wn-filter-bar" role="tablist" aria-label="Filter updates by topic">
              {WHATS_NEW_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === cat.id}
                  data-testid={`whats-new-cat-${cat.id}`}
                  className={`wn-chip-btn ${activeCategory === cat.id ? 'is-active' : ''}`}
                  onClick={() => setActiveCategory(cat.id)}
                >
                  <XeroIcon emoji={cat.emoji} size={13} /> {cat.label}
                </button>
              ))}
            </div>
          </div>

          <div className="wn-cards-grid">
            {filteredEntries.map((entry) => {
              const isDone = Boolean(entry.milestoneId && progress.doneSet.has(entry.milestoneId));
              const href = buildAppFeatureClickthroughUrl(entry.ctaPath || '/');
              return (
                <article
                  key={entry.id}
                  id={entry.id}
                  className={`wn-drop-card ${entry.isNew ? 'is-new' : ''}`.trim()}
                  data-testid="whats-new-drop-card"
                >
                  <div className="wn-drop-visual-wrap">
                    <WhatsNewVisual kind={entry.visual} />
                    <div className="wn-drop-visual-badges">
                      <span className="wn-badge is-cat">
                        <XeroIcon emoji={entry.emoji || '✨'} size={12} /> {entry.badge || 'New'}
                      </span>
                      {isDone && <span className="wn-badge is-done">✓ Done</span>}
                    </div>
                  </div>
                  <div className="wn-drop-body">
                    <div className="wn-drop-date">{formatFriendlyDate(entry.date)}</div>
                    <h3 className="wn-drop-title">{entry.title}</h3>
                    <p className="wn-drop-summary">{entry.summary}</p>
                    {Array.isArray(entry.highlights) && entry.highlights.length > 0 && (
                      <ul className="wn-drop-highlights">
                        {entry.highlights.map((hl) => (
                          <li key={hl}>
                            <span className="wn-hl-check" aria-hidden="true">✓</span> {hl}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="wn-drop-actions">
                      <a
                        href={href}
                        className="btn btn-sm btn-primary wn-drop-cta"
                        data-testid={`whats-new-drop-cta-${entry.id}`}
                      >
                        <XeroIcon emoji={entry.emoji || '✨'} size={13} /> {entry.ctaLabel || 'Try'}
                      </a>
                      <button
                        type="button"
                        className={`wn-icon-link-btn ${copiedId === entry.id ? 'is-copy-confirmed' : ''}`.trim()}
                        data-testid="whats-new-drop-copy-btn"
                        aria-label={`Copy link to ${entry.title}`}
                        title={copiedId === entry.id ? 'Copied!' : `Copy link to ${entry.title}`}
                        onClick={() => handleCopyItemLink(entry.id, entry.title)}
                      >
                        {copiedId === entry.id ? (
                          '✓'
                        ) : (
                          <XeroIcon emoji="🔗" size={14} alt={`Copy link to ${entry.title}`} />
                        )}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="wn-footer">
        <div className="wn-footer-inner">
          <span>
            <XeroIcon emoji="🎨" size={14} /> Built for creators &amp; communities on{' '}
            <strong>SPRAY.LAND</strong>
          </span>
          <a href={appHomeUrl} className="btn btn-xs btn-primary">
            Explore
          </a>
        </div>
      </footer>
    </div>
  );
}
