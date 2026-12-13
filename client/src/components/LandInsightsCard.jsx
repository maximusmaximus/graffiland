import React, { useEffect, useState } from 'react';
import { api } from '../utils/api.js';
import InfoTip from './InfoTip.jsx';
import XeroIcon from './XeroIcon.jsx';

const WINDOWS = [
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' }
];

/**
 * Formats seconds into a short, readable duration string (e.g. "0s", "42s", "2m 15s", "1h 12m").
 */
export function formatInsightsDuration(seconds = 0) {
  const s = Math.max(0, Math.round(Number(seconds || 0)));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function formatCompactCount(val = 0) {
  const n = Math.max(0, Math.round(Number(val || 0)));
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

const OCCUPANCY_META = {
  quiet: { label: 'Quiet now', cls: 'is-quiet' },
  active: { label: 'Active now', cls: 'is-active' },
  crowded: { label: 'Crowded now', cls: 'is-crowded' }
};

const DRIFT_META = {
  low: { label: 'AR Signal Good', cls: 'is-good', dot: '🟢' },
  moderate: { label: 'Moderate Drift', cls: 'is-moderate', dot: '🟡' },
  high: { label: 'High AR Drift', cls: 'is-high', dot: '🔴' }
};

/**
 * Compact privacy-safe Land Insights card displaying popularity score, IRL vs Web visitors,
 * average & total dwell time, social engagement, live occupancy band, and AR signal health.
 */
export default function LandInsightsCard({
  parcelId = '',
  compact = false,
  fallbackViews = null,
  className = ''
}) {
  const [windowKey, setWindowKey] = useState('30d');
  const [loading, setLoading] = useState(false);
  const [landStats, setLandStats] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cleanId = String(parcelId || '').trim();
    if (!cleanId) {
      setLandStats(null);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    api
      .getSingleLandAnalytics(cleanId, { window: windowKey })
      .then((res) => {
        if (cancelled) return;
        setLandStats(res?.land || null);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [parcelId, windowKey]);

  if (!parcelId) return null;
  if (failed && !landStats && !fallbackViews) return null;

  const popScore = Math.max(0, Math.min(100, Number(landStats?.popularityScore ?? 0)));
  const irlVisitors = Math.max(
    0,
    Number(landStats?.visitors?.irlVisitors ?? fallbackViews?.inPersonViews ?? 0)
  );
  const webVisitors = Math.max(
    0,
    Number(landStats?.visitors?.webVisitors ?? fallbackViews?.pageViews ?? 0)
  );
  const uniqueVisitors = Math.max(
    0,
    Number(landStats?.visitors?.uniqueVisitors ?? irlVisitors + webVisitors)
  );
  const avgDwellSec = Math.max(0, Number(landStats?.dwell?.avgDwellSec ?? 0));
  const totalDwellSec = Math.max(0, Number(landStats?.dwell?.totalDwellSec ?? 0));
  const engagedPct = Math.round(Math.max(0, Math.min(1, Number(landStats?.dwell?.engagedVisitRate ?? 0))) * 100);
  const starCount = Math.max(0, Number(landStats?.social?.starCount ?? 0));
  const shareCount = Math.max(0, Number(landStats?.social?.shareCount ?? 0));
  const snapCount = Math.max(0, Number(landStats?.social?.snapshotCount ?? 0));
  const chat7d = Math.max(0, Number(landStats?.social?.chat7d ?? 0));
  const activityPlays = Math.max(0, Number(landStats?.interactive?.activityPlays ?? 0));
  const triggerFires = Math.max(0, Number(landStats?.interactive?.triggerFires ?? 0));

  const occupancyBand = landStats?.visitors?.liveOccupancyBand || 'none';
  const occMeta = OCCUPANCY_META[occupancyBand] || null;
  const driftLevel = landStats?.arHealth?.driftRiskLevel || 'low';
  const driftMeta = DRIFT_META[driftLevel] || DRIFT_META.low;

  const secondaryPills = [];
  if (engagedPct > 0) secondaryPills.push(`${engagedPct}% engaged`);
  if (snapCount > 0) secondaryPills.push(`📸 ${formatCompactCount(snapCount)} snaps`);
  if (chat7d > 0) secondaryPills.push(`💬 ${formatCompactCount(chat7d)} chat (7d)`);
  if (activityPlays > 0) secondaryPills.push(`🎮 ${formatCompactCount(activityPlays)} plays`);
  if (triggerFires > 0) secondaryPills.push(`⚡ ${formatCompactCount(triggerFires)} triggers`);

  return (
    <section
      className={`card land-insights-card ${compact ? 'is-compact' : ''} ${className}`.trim()}
      data-testid="land-insights-card"
      aria-label="Land Insights"
    >
      <div className="land-insights-head">
        <div className="land-insights-title-group">
          <span className="land-insights-title">
            <XeroIcon emoji="📊" size={15} />
            <span>Land Insights</span>
          </span>
          <InfoTip
            label="How Land Insights work"
            text="Privacy-safe aggregate stats for this Land: composite popularity (0–100), Proof-of-Location IRL vs web visitors, visibility-gated active dwell time, stars, shares, and coarse AR tracking health. No personal visitor details are ever stored."
          />
          {occMeta && (
            <span
              className={`land-insights-live-pill ${occMeta.cls}`}
              data-testid="land-insights-occupancy"
            >
              <span className="land-insights-live-dot" aria-hidden="true" />
              {occMeta.label}
            </span>
          )}
        </div>

        <div className="land-insights-window-tabs" role="tablist" aria-label="Insights timeframe">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              role="tab"
              aria-selected={windowKey === w.id}
              className={`land-insights-win-btn ${windowKey === w.id ? 'is-active' : ''}`}
              data-testid={`land-insights-win-${w.id}`}
              onClick={() => setWindowKey(w.id)}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {loading && !landStats ? (
        <div className="land-insights-loading" data-testid="land-insights-loading">
          Loading insights…
        </div>
      ) : (
        <>
          <div className="land-insights-grid">
            <div className="land-insights-tile" data-testid="land-insights-popularity">
              <span className="land-insights-label">Popularity</span>
              <div className="land-insights-value-row">
                <strong className="land-insights-value">{popScore.toFixed(1)}</strong>
                <span className="land-insights-unit">/100</span>
              </div>
              <div className="land-insights-meter" aria-hidden="true">
                <span
                  className="land-insights-meter-fill"
                  style={{ width: `${Math.max(popScore > 0 ? 6 : 0, Math.min(100, popScore))}%` }}
                />
              </div>
            </div>

            <div className="land-insights-tile" data-testid="land-insights-visitors">
              <span className="land-insights-label">Visitors</span>
              <strong className="land-insights-value">{formatCompactCount(uniqueVisitors)}</strong>
              <span className="land-insights-sub">
                🚶 {formatCompactCount(irlVisitors)} IRL · 🌐 {formatCompactCount(webVisitors)} Web
              </span>
            </div>

            <div className="land-insights-tile" data-testid="land-insights-dwell">
              <span className="land-insights-label">Avg Dwell</span>
              <strong className="land-insights-value">{formatInsightsDuration(avgDwellSec)}</strong>
              <span className="land-insights-sub">
                Total {formatInsightsDuration(totalDwellSec)}
              </span>
            </div>

            <div className="land-insights-tile" data-testid="land-insights-social">
              <span className="land-insights-label">Social &amp; AR</span>
              <strong className="land-insights-value">
                ⭐ {formatCompactCount(starCount)} · ↗ {formatCompactCount(shareCount)}
              </strong>
              <span className={`land-insights-sub land-insights-drift ${driftMeta.cls}`}>
                {driftMeta.dot} {driftMeta.label}
              </span>
            </div>
          </div>

          {secondaryPills.length > 0 && (
            <div className="land-insights-foot" data-testid="land-insights-secondary">
              {secondaryPills.map((pill) => (
                <span key={pill} className="land-insights-chip">
                  {pill}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
