import React, { useCallback, useEffect, useState } from 'react';
import { formatCooldownDuration } from '../../../shared/abuseGuard.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import { decodeCoarseGeohash6 } from '../utils/clientTelemetry.js';
import UserHandleBadge from './UserHandleBadge.jsx';
import XeroIcon from './XeroIcon.jsx';

export default function AdminPanel({
  user,
  config,
  onModerationChange,
  onSelectSculpture,
  onJumpToLocation = null
}) {
  const [items, setItems] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [abuseReport, setAbuseReport] = useState(null);
  const [abuseBusyKey, setAbuseBusyKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reasonDrafts, setReasonDrafts] = useState({});

  const loadAll = useCallback(async () => {
    if (!user?.isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const [res, metricsRes, abuseRes] = await Promise.all([
        api.adminListSculptures(),
        api.getAdminMetrics().catch(() => null),
        typeof api.getAdminAbuse === 'function' ? api.getAdminAbuse().catch(() => null) : Promise.resolve(null)
      ]);
      setItems(res.sculptures || []);
      if (metricsRes) setMetrics(metricsRes);
      if (abuseRes) setAbuseReport(abuseRes);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [user?.isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleClearAbuseActor(actorKey) {
    setAbuseBusyKey(actorKey);
    setError('');
    try {
      await api.adminClearAbuseActor(actorKey, 'Cleared from Admin Panel');
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setAbuseBusyKey('');
    }
  }

  async function handleMuteAbuseActor(actorKey) {
    setAbuseBusyKey(actorKey);
    setError('');
    try {
      await api.adminMuteAbuseActor(actorKey, {
        durationHours: 24,
        suppressTicker: true,
        addStrikes: 5,
        note: 'Muted 24h from Admin Panel'
      });
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setAbuseBusyKey('');
    }
  }

  async function toggleHidden(item) {
    try {
      const nextHidden = !item.hidden;
      const reason = reasonDrafts[item.id] || 'Hidden by administrator';
      await api.adminSetVisibility(item.id, nextHidden, reason);
      await loadAll();
      onModerationChange?.();
    } catch (err) {
      setError(err.message);
    }
  }

  if (!user?.isAdmin) {
    return (
      <div className="card" style={{ maxWidth: 520, margin: '40px auto', textAlign: 'center' }}>
        <XeroIcon emoji="🛡️" size={34} />
        <h3>Administrator Access Required</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>
          Sign in with an authorized Google Admin email (configured in{' '}
          <span className="mono">ADMIN_EMAILS</span>) to hide/unhide sculptures and audit Proof of Location.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <XeroIcon emoji="🛡️" size={22} />
          <strong>Moderation &amp; Chain Operations</strong>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <a
            href="https://admin.spray.land"
            target="_blank"
            rel="noreferrer"
            className="btn btn-xs btn-primary"
            data-testid="open-god-mode-portal-link"
          >
            🛡️ Open God-Mode Portal ↗
          </a>
          <span className="badge teal">
            Chain: {config?.chain?.network?.name} ({config?.chain?.network?.chainId})
          </span>
          <span className="badge pink">
            Resale Royalty: {config?.chain?.resaleFeePercent || 5}% ({config?.chain?.resaleFeeBps || 500} bps)
          </span>
          <span className="badge">IPFS: {config?.ipfsProvider}</span>
        </div>
      </div>

      {error && (
        <div className="card" style={{ borderColor: 'rgba(255,77,109,0.5)', color: '#ffb3c1' }}>
          <XeroIcon emoji="⚠️" size={15} /> {error}
        </div>
      )}

      {metrics && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              <XeroIcon emoji="📡" size={14} /> Operational Telemetry &amp; Quota Health
            </strong>
            <span className={`badge ${metrics.status === 'degraded' || metrics.recentAlerts?.length ? 'gold' : 'teal'}`}>
              {metrics.status === 'degraded'
                ? 'Degraded'
                : metrics.recentAlerts?.length
                ? `${metrics.recentAlerts.length} Alert(s)`
                : 'Healthy'}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8, fontSize: 12 }}>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Relayer Ops Today</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                {metrics.relayerTodayOps || 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Pinata Errors (24h)</div>
              <div
                className="mono"
                style={{
                  fontWeight: 700,
                  color: (metrics.counts?.pinFailures24h || 0) > 0 ? '#ffb3c1' : 'var(--accent)'
                }}
              >
                {metrics.counts?.pinFailures24h || 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Rate Limit Trips (24h)</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.counts?.rateLimitTrips24h || 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Sculptures / Revs / ORB</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.counts?.sculptures || 0} / {metrics.counts?.revisions || 0} / {metrics.counts?.landmarks || 0}
              </div>
            </div>
          </div>
          {metrics.recentAlerts?.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--accent-gold)' }}>
              {metrics.recentAlerts.slice(0, 5).map((a) => (
                <div key={a.id}>
                  <XeroIcon emoji="⚠️" size={12} /> [{a.category}] {a.detail || a.status}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {metrics?.clientTelemetry && (
        <div
          className="card"
          data-testid="admin-client-telemetry-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              <XeroIcon emoji="📊" size={14} /> Client Sensor &amp; Activation Funnel ({metrics.clientTelemetry.windowDays || 14}d)
            </strong>
            <span className="badge teal">
              {metrics.clientTelemetry.totalSessions || 0} sessions · {metrics.clientTelemetry.totalEvents || 0} events
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 12 }}>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Calibration Lock %</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                {metrics.clientTelemetry.funnel?.calibrationLockPct ?? 0}% ({metrics.clientTelemetry.funnel?.calibrationLocked ?? 0}/
                {metrics.clientTelemetry.funnel?.calibrationStarted ?? 0})
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Median Lock Time</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.clientTelemetry.funnel?.medianLockMs != null
                  ? `${(metrics.clientTelemetry.funnel.medianLockMs / 1000).toFixed(1)}s`
                  : '—'}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>First Stroke / Mint</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.clientTelemetry.funnel?.firstStrokeSessions ?? 0} / {metrics.clientTelemetry.funnel?.mintConfirmedSessions ?? 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Reloc / Desktop Fallback</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.clientTelemetry.relocalization?.successPct ?? 0}% · {metrics.clientTelemetry.desktopFallbackSessions ?? 0} fb
              </div>
            </div>
          </div>

          {metrics.clientTelemetry.byBlockingSensor?.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
              <strong style={{ color: 'var(--muted)' }}>Calibration Drop-Off by Blocking Sensor:</strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {metrics.clientTelemetry.byBlockingSensor.slice(0, 6).map((row) => (
                  <span key={row.blockingSensor} className="badge gold">
                    {row.blockingSensor}: {row.abandonedSessions} ({row.avgWaitSec}s avg)
                  </span>
                ))}
              </div>
            </div>
          )}

          {metrics.clientTelemetry.topHelpFriction?.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
              <strong style={{ color: 'var(--muted)' }}>Top &ldquo;i&rdquo; Help Friction Taps:</strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {metrics.clientTelemetry.topHelpFriction.slice(0, 6).map((row) => (
                  <span key={row.tipTitle} className="badge">
                    {row.tipTitle}: {row.taps}
                  </span>
                ))}
              </div>
            </div>
          )}

          {metrics.clientTelemetry.stability && (
            <div
              data-testid="admin-stability-telemetry-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: 10,
                borderRadius: 10,
                background: 'rgba(16, 185, 129, 0.07)',
                border: '1px solid rgba(52, 211, 153, 0.24)',
                fontSize: 11.5
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <strong style={{ color: '#a7f3d0' }}>
                  <XeroIcon emoji="🛡️" size={13} /> Mobile WebGL &amp; Reload Stability
                </strong>
                <span className="badge teal mono">
                  {metrics.clientTelemetry.stability.webglLostEvents || 0} WebGL lost ·{' '}
                  {metrics.clientTelemetry.stability.reloadRecoveries || 0} reloads recovered
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <span className="badge">
                  Restored: {metrics.clientTelemetry.stability.webglRestoredEvents ?? 0}
                </span>
                <span className="badge">
                  Sessions: {metrics.clientTelemetry.stability.webglAffectedSessions ?? 0}
                </span>
                <span className="badge">
                  Voxels Saved: {metrics.clientTelemetry.stability.reloadRecoveredVoxels ?? 0}
                </span>
                <span className="badge teal">
                  3D Models Saved: {metrics.clientTelemetry.stability.reloadRecoveredCatalogModels ?? 0}
                </span>
                <span className="badge">
                  During Publish: {metrics.clientTelemetry.stability.reloadDuringPublish ?? 0}
                </span>
              </div>
              {metrics.clientTelemetry.stability.byOsFamily?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {metrics.clientTelemetry.stability.byOsFamily.slice(0, 4).map((row) => (
                    <span key={`os-${row.osFamily}`} className="badge mono">
                      {row.osFamily}: {row.webglLost} lost / {row.reloadRecoveries} rec
                    </span>
                  ))}
                </div>
              )}
              {metrics.clientTelemetry.stability.hotspots?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                  <span style={{ color: 'var(--muted)' }}>Hotspots (~100m):</span>
                  {metrics.clientTelemetry.stability.hotspots.slice(0, 5).map((spot) => {
                    const decoded = decodeCoarseGeohash6(spot.geohash6);
                    if (decoded && typeof onJumpToLocation === 'function') {
                      return (
                        <button
                          key={spot.geohash6}
                          type="button"
                          className="badge mono admin-drift-hotspot-btn"
                          data-testid={`admin-stability-hotspot-${spot.geohash6}`}
                          onClick={() =>
                            onJumpToLocation(
                              decoded.lat,
                              decoded.lng,
                              `Stability Hotspot #${spot.geohash6}`,
                              {
                                geohash6: spot.geohash6,
                                zoom: 16.5,
                                bounds: decoded.bounds
                              }
                            )
                          }
                        >
                          <XeroIcon emoji="📍" size={11} /> #{spot.geohash6} ({spot.events})
                        </button>
                      );
                    }
                    return (
                      <span key={spot.geohash6} className="badge mono">
                        #{spot.geohash6} ({spot.events})
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {metrics.clientTelemetry.drift && (
            <div
              data-testid="admin-drift-telemetry-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: 10,
                borderRadius: 10,
                background: 'rgba(245, 158, 11, 0.07)',
                border: '1px solid rgba(251, 191, 36, 0.24)',
                fontSize: 11.5
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <strong style={{ color: '#fde68a' }}>
                  <XeroIcon emoji="🧭" size={13} /> AR Tracking Interference &amp; Drift
                </strong>
                <span className="badge gold mono">
                  {metrics.clientTelemetry.drift.events || 0} events ·{' '}
                  {metrics.clientTelemetry.drift.affectedSessions || 0} sessions
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <span className="badge">
                  Compass: {metrics.clientTelemetry.drift.byKind?.compass ?? 0}
                </span>
                <span className="badge">
                  GPS: {metrics.clientTelemetry.drift.byKind?.gps ?? 0}
                </span>
                <span className="badge">
                  Combined: {metrics.clientTelemetry.drift.byKind?.combined ?? 0}
                </span>
                <span className="badge teal">
                  Recoil Blocked: {metrics.clientTelemetry.drift.recoilRejectedTotal ?? 0}
                </span>
                {metrics.clientTelemetry.drift.avgRawGpsAccuracyM != null && (
                  <span className="badge mono">
                    Avg Raw GPS: ±{metrics.clientTelemetry.drift.avgRawGpsAccuracyM}m
                  </span>
                )}
              </div>
              {metrics.clientTelemetry.drift.byReason?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {metrics.clientTelemetry.drift.byReason.slice(0, 6).map((row) => (
                    <span key={row.reason} className="badge mono">
                      {row.reason}: {row.count}
                    </span>
                  ))}
                </div>
              )}
              {metrics.clientTelemetry.drift.hotspots?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                  <span style={{ color: 'var(--muted)' }}>Hotspots (~100m):</span>
                  {metrics.clientTelemetry.drift.hotspots.slice(0, 5).map((spot) => {
                    const decoded = decodeCoarseGeohash6(spot.geohash6);
                    const mapHref = decoded
                      ? `/?lat=${encodeURIComponent(decoded.lat)}&lng=${encodeURIComponent(decoded.lng)}&zoom=16.5&hotspot=${encodeURIComponent(spot.geohash6)}`
                      : '';
                    const tip = decoded
                      ? `Jump to drift hotspot #${spot.geohash6} on 2D/3D Map (${decoded.lat.toFixed(4)}, ${decoded.lng.toFixed(4)})`
                      : `Drift hotspot #${spot.geohash6}`;
                    if (decoded && typeof onJumpToLocation === 'function') {
                      return (
                        <button
                          key={spot.geohash6}
                          type="button"
                          className="badge mono admin-drift-hotspot-btn"
                          data-testid={`admin-drift-hotspot-${spot.geohash6}`}
                          title={tip}
                          onClick={() =>
                            onJumpToLocation(
                              decoded.lat,
                              decoded.lng,
                              `Drift Hotspot #${spot.geohash6}`,
                              {
                                geohash6: spot.geohash6,
                                zoom: 16.5,
                                bounds: decoded.bounds
                              }
                            )
                          }
                        >
                          📍 #{spot.geohash6} ({spot.events}) ↗
                        </button>
                      );
                    }
                    if (decoded && mapHref) {
                      return (
                        <a
                          key={spot.geohash6}
                          href={mapHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="badge mono admin-drift-hotspot-btn"
                          data-testid={`admin-drift-hotspot-${spot.geohash6}`}
                          title={tip}
                        >
                          📍 #{spot.geohash6} ({spot.events}) ↗
                        </a>
                      );
                    }
                    return (
                      <span key={spot.geohash6} className="badge mono">
                        #{spot.geohash6} ({spot.events})
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {metrics?.calibrationOverview && (
        <div
          className="card"
          data-testid="admin-calibration-overview-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              <XeroIcon emoji="🎯" size={14} /> Collaborative AR Calibration by Location
            </strong>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="badge teal mono">
                {metrics.calibrationOverview.summary?.calibratedLocations ?? 0} spaces ·{' '}
                {metrics.calibrationOverview.summary?.uniqueContributors ?? 0} contributors
              </span>
              <a
                href="https://admin.spray.land/?tab=calibration"
                target="_blank"
                rel="noreferrer"
                className="btn btn-xs"
                data-testid="open-calibration-portal-link"
              >
                Inspect Samples &amp; Overlays ↗
              </a>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8, fontSize: 12 }}>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Recursive Updates</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                {metrics.calibrationOverview.summary?.recursiveUpdates ?? 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Avg Quality / Gain</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {Math.round(Number(metrics.calibrationOverview.summary?.avgQualityScore || 0) * 100)}%
                {' '}
                <span style={{ color: '#34d399', fontSize: 11 }}>
                  (+{Math.round(Number(metrics.calibrationOverview.summary?.avgQualityDelta || 0) * 100)}%)
                </span>
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Avg Corners / 6-DoF</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.calibrationOverview.summary?.avgCornersPerLocation ?? 0}c ·{' '}
                {metrics.calibrationOverview.summary?.webxrPct ?? 0}%
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Diagnostic Samples</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {metrics.calibrationOverview.summary?.sampleImages ?? 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Drift / Pre-Mint</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {Number(metrics.calibrationOverview.summary?.totalDriftReports || 0) > 0
                  ? `${metrics.calibrationOverview.summary?.avgYawDriftDegPerMin ?? 0}°/m`
                  : '—'}{' '}
                <span style={{ color: 'var(--muted)', fontSize: 10.5 }}>
                  · {metrics.calibrationOverview.summary?.preMintLocations ?? 0} pre-mint
                </span>
              </div>
            </div>
          </div>

          {metrics.calibrationOverview.topLocations?.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
              <strong style={{ color: 'var(--muted)' }}>
                Locations Improving via Shared Room Corners &amp; Floor Angles:
              </strong>
              {metrics.calibrationOverview.topLocations.slice(0, 6).map((loc) => {
                const startPct = Math.round(Number(loc.initialQualityScore || 0) * 100);
                const curPct = Math.round(Number(loc.currentQualityScore || 0) * 100);
                const gainPct = Math.round(Number(loc.qualityDelta || 0) * 100);
                const isPreMint =
                  loc.locationScope === 'pre_mint_geohash' ||
                  (!loc.parcelId && String(loc.locationKey || '').startsWith('GEO:'));
                return (
                  <div
                    key={loc.locationKey}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid rgba(255,255,255,0.07)'
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: 12 }}>{loc.displayName}</strong>{' '}
                      <span className="badge mono" style={{ fontSize: 10 }}>
                        {String(loc.sceneKind || 'unknown').replace(/_/g, ' ')}
                      </span>
                      {isPreMint && (
                        <span className="badge mono" style={{ fontSize: 10, marginLeft: 4 }}>
                          Pre-Mint
                        </span>
                      )}
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        {loc.uniqueContributorsCount} users · {loc.recursiveUpdatesCount} updates ·{' '}
                        {loc.cornerCount} corners
                        {loc.floorAngleDeg !== null ? ` · floor ${loc.floorAngleDeg}°` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className="badge teal mono">
                        {startPct}% → {curPct}%{gainPct > 0 ? ` (+${gainPct}%)` : ''}
                      </span>
                      {loc.avgReprojErrPx > 0 && (
                        <span className="badge mono">{loc.avgReprojErrPx}px</span>
                      )}
                      {loc.driftReportsCount > 0 && (
                        <span className="badge mono">{loc.avgYawDriftDegPerMin}°/m</span>
                      )}
                      <span className="badge mono">{loc.sampleImageCount} img</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Collaborative location calibration stats will populate automatically as mobile users
              calibrate shared spaces.
            </div>
          )}
        </div>
      )}

      {abuseReport && (
        <div
          className="card"
          data-testid="admin-abuse-guard-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              <XeroIcon emoji="🛡️" size={14} /> Abuse Guard &amp; Progressive Slowdown
            </strong>
            <span
              className={`badge ${
                (abuseReport.summary?.level3Count || 0) > 0
                  ? 'pink'
                  : (abuseReport.summary?.activeThrottledCount || 0) > 0
                  ? 'gold'
                  : 'teal'
              }`}
            >
              {abuseReport.summary?.activeThrottledCount || 0} active throttled ·{' '}
              {abuseReport.summary?.tickerSuppressedCount || 0} ticker muted
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8, fontSize: 12 }}>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>L1 Cooldown</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent-gold)' }}>
                {abuseReport.summary?.level1Count || 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>L2 Micro-PoW</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                {abuseReport.summary?.level2Count || 0} ({abuseReport.summary?.powSolved24h || 0} solved/24h)
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>L3 Cooling Box</div>
              <div className="mono" style={{ fontWeight: 700, color: '#ffb3c1' }}>
                {abuseReport.summary?.level3Count || 0}
              </div>
            </div>
            <div style={{ padding: 8, borderRadius: 8, background: 'rgba(255,255,255,0.04)' }}>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>Strikes (24h)</div>
              <div className="mono" style={{ fontWeight: 700 }}>
                {abuseReport.summary?.totalStrikes24h || 0}
              </div>
            </div>
          </div>

          {abuseReport.actors?.length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table className="kv-table" style={{ fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>Actor</th>
                    <th>Level / Strikes</th>
                    <th>Cooldown</th>
                    <th>Last Trigger</th>
                    <th>Ticker</th>
                    <th>Controls</th>
                  </tr>
                </thead>
                <tbody>
                  {abuseReport.actors.slice(0, 25).map((actor) => (
                    <tr key={actor.actorKey} data-testid={`admin-abuse-row-${actor.actorKey}`}>
                      <td>
                        <div style={{ fontWeight: 700 }}>
                          {actor.username ? `@${actor.username}` : actor.actorKey}
                        </div>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          {actor.email || actor.actorKey}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            actor.level >= 3 ? 'pink' : actor.level === 2 ? 'gold' : actor.level === 1 ? 'teal' : ''
                          }`}
                        >
                          L{actor.level} · {actor.effectiveStrikes} strike{actor.effectiveStrikes === 1 ? '' : 's'}
                        </span>
                      </td>
                      <td className="mono" style={{ fontSize: 11 }}>
                        {actor.cooldownRemainingSec > 0
                          ? formatCooldownDuration(actor.cooldownRemainingSec)
                          : '—'}
                      </td>
                      <td style={{ maxWidth: 220, fontSize: 11, color: 'var(--muted)' }}>
                        <strong>{actor.lastScope || 'api'}</strong>: {actor.lastReason || '—'}
                      </td>
                      <td>
                        {actor.tickerSuppressed ? (
                          <span className="badge pink">Suppressed</span>
                        ) : (
                          <span className="badge teal">Visible</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn"
                            data-testid={`admin-abuse-clear-${actor.actorKey}`}
                            disabled={abuseBusyKey === actor.actorKey}
                            style={{ padding: '4px 8px', fontSize: 11 }}
                            onClick={() => handleClearAbuseActor(actor.actorKey)}
                          >
                            Clear Strikes
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger"
                            data-testid={`admin-abuse-mute-${actor.actorKey}`}
                            disabled={abuseBusyKey === actor.actorKey}
                            style={{ padding: '4px 8px', fontSize: 11 }}
                            onClick={() => handleMuteAbuseActor(actor.actorKey)}
                          >
                            Mute 24h
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              No throttled or flagged actors right now.
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ fontSize: 12, color: 'var(--muted)' }}>
        <strong style={{ color: 'var(--text)' }}>
          <XeroIcon emoji="📜" size={13} /> Takedown &amp; Land Dispute Policy:
        </strong>{' '}
        Physical-property safety complaints, DMCA/IP takedown notices, or severe policy violations can be hidden immediately with an explicit audit reason below. All on-chain ERC-721 provenance and IPFS revisions remain transparent while public map/AR feeds suppress hidden items.
      </div>

      <div className="card" style={{ overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: 20, color: 'var(--muted)' }}>Loading moderation queue...</div>
        ) : items.length === 0 ? (
          <div style={{ padding: 20, color: 'var(--muted)' }}>No sculptures submitted yet.</div>
        ) : (
          <table className="kv-table">
            <thead>
              <tr>
                <th>Title &amp; Parcel</th>
                <th>Creator</th>
                <th>PoL Score</th>
                <th>Token / IPFS</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <button
                      onClick={() => onSelectSculpture(item)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: 'var(--accent)',
                        fontWeight: 700,
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      {item.title}
                    </button>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {resolveLandDisplayName(
                        {
                          customName: item.parcelName || item.landDisplayName || '',
                          firstSculptureTitle: item.title || '',
                          placeName: item.placeName || ''
                        },
                        { defaultName: 'Land' }
                      )}{' '}
                      · {item.lat}, {item.lng}
                    </div>
                  </td>
                  <td>
                    <div>
                      <UserHandleBadge
                        user={{
                          id: item.creatorSub,
                          username: item.creatorUsername,
                          creatorName: item.creatorName,
                          avatarImage: item.creatorAvatar
                        }}
                        fallback="Creator"
                        size="xs"
                      />
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {item.creatorEmail}
                    </div>
                  </td>
                  <td className="mono">{item.polScore}/100</td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    #{item.chain?.tokenId} · {item.ipfs?.metadataCid?.slice(0, 14)}...
                  </td>
                  <td>
                    {item.hidden ? (
                      <span className="badge pink">
                        <XeroIcon emoji="🔒" size={12} /> Hidden
                      </span>
                    ) : (
                      <span className="badge teal">
                        <XeroIcon emoji="🔓" size={12} /> Public
                      </span>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {!item.hidden && (
                        <input
                          className="input"
                          style={{ width: 140, padding: '6px 8px', fontSize: 11 }}
                          placeholder="Hide reason..."
                          value={reasonDrafts[item.id] || ''}
                          onChange={(e) =>
                            setReasonDrafts((p) => ({ ...p, [item.id]: e.target.value }))
                          }
                        />
                      )}
                      <button
                        className={`btn ${item.hidden ? 'btn-primary' : 'btn-danger'}`}
                        onClick={() => toggleHidden(item)}
                      >
                        <XeroIcon emoji={item.hidden ? '👁️' : '❌'} size={14} />
                        {item.hidden ? 'Unhide' : 'Hide'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
