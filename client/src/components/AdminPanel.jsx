import React, { useCallback, useEffect, useState } from 'react';
import { formatCooldownDuration } from '../../../shared/abuseGuard.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import XeroIcon from './XeroIcon.jsx';

const INLINE_INFO_PREF_KEY = 'sprayland_inline_admin_info_boxes';

const INFO_ACCENT = {
  teal: { border: 'rgba(0,245,212,0.32)', bar: '#00f5d4', bg: 'rgba(0,245,212,0.06)' },
  blue: { border: 'rgba(56,189,248,0.32)', bar: '#38bdf8', bg: 'rgba(56,189,248,0.06)' },
  pink: { border: 'rgba(255,62,127,0.32)', bar: '#ff3e7f', bg: 'rgba(255,62,127,0.06)' },
  gold: { border: 'rgba(255,209,102,0.32)', bar: '#ffd166', bg: 'rgba(255,209,102,0.06)' }
};

function PanelInfoBox({ id, emoji, title, summary, chips = [], tone = 'teal', visible = true }) {
  if (!visible) return null;
  const palette = INFO_ACCENT[tone] || INFO_ACCENT.teal;
  return (
    <aside
      role="note"
      aria-label={`About ${title}`}
      data-testid={`inline-admin-info-${id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        padding: '8px 11px',
        borderRadius: 9,
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        borderLeft: `3px solid ${palette.bar}`,
        fontSize: 11.5,
        lineHeight: 1.45
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text)', fontWeight: 700 }}>
        <span aria-hidden="true">{emoji}</span>
        <span>{title}</span>
      </div>
      <div style={{ color: 'var(--muted)' }}>{summary}</div>
      {chips.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {chips.map((c) => (
            <span
              key={c}
              style={{
                fontSize: 10.5,
                padding: '1.5px 7px',
                borderRadius: 99,
                background: 'rgba(0,0,0,0.28)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: 'var(--muted)'
              }}
            >
              {c}
            </span>
          ))}
        </div>
      )}
    </aside>
  );
}

export default function AdminPanel({ user, config, onModerationChange, onSelectSculpture }) {
  const [items, setItems] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [abuseReport, setAbuseReport] = useState(null);
  const [abuseBusyKey, setAbuseBusyKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reasonDrafts, setReasonDrafts] = useState({});
  const [showInfo, setShowInfo] = useState(() => {
    try {
      return window.localStorage.getItem(INLINE_INFO_PREF_KEY) !== '0';
    } catch {
      return true;
    }
  });

  function toggleShowInfo() {
    setShowInfo((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(INLINE_INFO_PREF_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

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
          <InfoTip title="Inline Moderation Shortcut vs. God-Mode Portal">
            Fast inline triage inside spray.land. Open <code>admin.spray.land</code> for Users 360°,
            Land 360°, private admin-only comments, Operator Agent Cart &amp; Prompt Compiler, Ops
            MCP specs, Schema Vault, RBAC, and the SHA-256 audit chain.
          </InfoTip>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-xs"
            data-testid="inline-admin-info-toggle"
            aria-pressed={showInfo}
            onClick={toggleShowInfo}
            style={{ fontSize: 11 }}
          >
            ℹ️ Info: {showInfo ? 'ON' : 'OFF'}
          </button>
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

      <PanelInfoBox
        id="overview"
        emoji="🧭"
        tone="blue"
        visible={showInfo}
        title="Quick Moderation Shortcut vs. Full God-Mode Portal"
        summary="This inline panel covers fast moderation, telemetry, and abuse controls right inside spray.land. Open admin.spray.land for Users 360°, Land Freeze/OG Purge, Stuck Queue Rescue, Action Stream, Schema Vault, RBAC roles, Passkey step-up, the SHA-256 audit chain, and the full Operator Guide."
        chips={['⚡ Fast inline triage', '⛓️ Same RBAC & audit log', '🛡️ Full console at admin.spray.land']}
      />

      {error && (
        <div className="card" style={{ borderColor: 'rgba(255,77,109,0.5)', color: '#ffb3c1' }}>
          <XeroIcon emoji="⚠️" size={15} /> {error}
        </div>
      )}

      {metrics && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <XeroIcon emoji="📡" size={14} /> Operational Telemetry &amp; Quota Health
              <InfoTip title="Operational Telemetry & Quota Health">
                Tracks today&apos;s gas-free relayer mint count, Pinata IPFS 24h failures, rate-limit
                trips, and total sculptures / revisions / ORB landmark packs.
              </InfoTip>
            </strong>
            <span className={`badge ${metrics.status === 'degraded' || metrics.recentAlerts?.length ? 'gold' : 'teal'}`}>
              {metrics.status === 'degraded'
                ? 'Degraded'
                : metrics.recentAlerts?.length
                ? `${metrics.recentAlerts.length} Alert(s)`
                : 'Healthy'}
            </span>
          </div>
          <PanelInfoBox
            id="telemetry"
            emoji="📡"
            tone="teal"
            visible={showInfo}
            title="What Operational Telemetry Tracks"
            summary="Shows live backend health: today’s gas-free relayer mint count, Pinata IPFS upload failures (24h), rate-limit trips (24h), and total sculptures / revisions / ORB landmark packs."
            chips={['⛓️ Relayer ops today', '📌 Pinata 24h errors', '🚨 Active ops alerts']}
          />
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
            <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <XeroIcon emoji="📊" size={14} /> Client Sensor &amp; Activation Funnel ({metrics.clientTelemetry.windowDays || 14}d)
              <InfoTip title="Client Sensor & Activation Funnel">
                Privacy-safe 14-day mobile AR rollup (zero PII, zero camera frames, 6-char ≈100m
                geohashes) showing calibration lock %, median lock time, first stroke → mint
                conversion, blocking-sensor drop-off, and top &ldquo;i&rdquo; help taps.
              </InfoTip>
            </strong>
            <span className="badge teal">
              {metrics.clientTelemetry.totalSessions || 0} sessions · {metrics.clientTelemetry.totalEvents || 0} events
            </span>
          </div>
          <PanelInfoBox
            id="funnel"
            emoji="📊"
            tone="blue"
            visible={showInfo}
            title="What the Client Sensor & Activation Funnel Shows"
            summary="Privacy-safe 14-day mobile AR rollup (zero PII, zero camera frames, 6-char ≈100m geohashes) tracking calibration lock rate, median lock time, first brushstroke → mint conversion, and top 'i' help taps."
            chips={['🎯 Calib lock %', '🧱 Drop-off sensor', 'ℹ️ Top help friction']}
          />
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
        </div>
      )}

      {abuseReport && (
        <div
          className="card"
          data-testid="admin-abuse-guard-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <XeroIcon emoji="🛡️" size={14} /> Abuse Guard &amp; Progressive Slowdown
              <InfoTip title="Progressive Slowdown & Mutes">
                L1 Cooldown starts at 3 strikes (5s→3m backoff), L2 Micro-PoW at 15, L3 Cooling Box
                at 30; strikes decay −1 every 30 min. Clear Strikes unblocks false positives; Mute
                24h locks for 24h (+5 strikes) and suppresses the live ticker.
              </InfoTip>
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

          <PanelInfoBox
            id="abuse"
            emoji="🚫"
            tone="gold"
            visible={showInfo}
            title="How Progressive Slowdown & Mutes Work"
            summary="Automatic rate limits ramp gently (L1 Cooldown at 3 strikes: 5s→3m, L2 Micro-PoW at 15, L3 Cooling Box at 30; −1 strike every 30 min). Clear Strikes unblocks false positives; Mute 24h adds 5 strikes, locks for 24h, and hides the actor from the live ticker."
            chips={['📉 −1 strike / 30 min', '✅ Clear = unblock user', '🔇 Mute = 24h + ticker off']}
          />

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

      <div className="card" style={{ overflowX: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <XeroIcon emoji="🗿" size={14} /> 3D Artwork Moderation Queue
            <InfoTip title="3D Artwork Moderation Queue">
              Click any title to inspect in 3D, check its Proof-of-Location (PoL) score out of 100,
              enter an audit reason, and Hide or Unhide. Hiding suppresses the item from public
              feeds &amp; purges OG previews without altering the on-chain NFT.
            </InfoTip>
          </strong>
          <span className="badge">{items.length} items</span>
        </div>
        <PanelInfoBox
          id="queue"
          emoji="🗿"
          tone="pink"
          visible={showInfo}
          title="3D Artwork Moderation Queue"
          summary="Click any title to inspect the artwork in 3D, check its Proof-of-Location (PoL) score out of 100, enter an audit reason, and Hide or Unhide it. Hiding removes it from public feeds & purges OG previews without altering the on-chain NFT."
          chips={['📍 PoL 0–100 score', '🔒 Soft-hide (reversible)', '🧹 Auto-purges OG cache']}
        />
        {loading ? (
          <div style={{ padding: 20, color: 'var(--muted)' }}>
            <SprayCanPendingLoader
              size={20}
              label="Loading moderation queue…"
              testId="admin-panel-loading-spray-loader"
            />
          </div>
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
