import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from './adminApi.js';

const EXPLORER_ADDRESS_BASE = 'https://explorer.testnet.chain.robinhood.com/address/';

function fmtNum(n) {
  const v = Number(n || 0);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : '0';
}

function fmtTime(iso) {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').slice(0, 19);
}

function abbreviateAddress(addr) {
  const clean = String(addr || '').trim();
  if (clean.length < 10) return clean;
  return `${clean.slice(0, 3)}...${clean.slice(-4)}`;
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const FEATURE_OPTIONS = [
  { id: 'all', label: 'All Features' },
  { id: 'activities', label: 'Activities (All)' },
  { id: 'custom', label: 'Custom Levels' },
  { id: 'checkpoints', label: 'Spatial Checkpoints' },
  { id: 'triggers', label: 'Triggers' },
  { id: 'links', label: 'Links (Surface / Hidden / Portal)' },
  { id: 'transports', label: 'Cross-Land Transports' },
  { id: 'consensus_keys', label: 'Physical Consensus Keys' },
  { id: 'badges', label: 'IRL Badges' },
  { id: 'leaderboard', label: 'IRL Leaderboard' },
  { id: 'agent_built', label: 'AI Agent-Created' },
  { id: 'dao', label: 'DAO-Governed Lands' }
];

export default function AdminActivitiesTab({ flash }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [subtab, setSubtab] = useState('lands'); // 'lands' | 'breakdown' | 'funnel' | 'events'
  const [query, setQuery] = useState('');
  const [feature, setFeature] = useState('all');
  const [templateId, setTemplateId] = useState('all');
  const [creatorRole, setCreatorRole] = useState('all');
  const [sinceHours, setSinceHours] = useState('168');

  const [detailParcelId, setDetailParcelId] = useState('');
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState('');

  // Stale awaiting_human_preapproval queue view
  const [preapprovalData, setPreapprovalData] = useState(null);
  const [preapprovalLoading, setPreapprovalLoading] = useState(false);
  const [preapprovalQuery, setPreapprovalQuery] = useState('');
  const [preapprovalAge, setPreapprovalAge] = useState('all'); // 'all' | 'stale24' | 'stale72' | 'expired'
  const [preapprovalReason, setPreapprovalReason] = useState('');
  const [preapprovalBusy, setPreapprovalBusy] = useState('');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.getActivityAnalytics({
        query,
        feature,
        templateId,
        creatorRole,
        sinceHours: Number(sinceHours || 168),
        limit: 100
      });
      setData(res);
    } catch (err) {
      flash?.(err?.message || 'Failed to load activity analytics', 'err');
    } finally {
      setLoading(false);
    }
  }, [query, feature, templateId, creatorRole, sinceHours, flash]);

  const loadPreapprovals = useCallback(async () => {
    setPreapprovalLoading(true);
    try {
      const res = await adminApi.listPreapprovalDrafts({
        query: preapprovalQuery,
        staleHours: preapprovalAge === 'stale72' ? 72 : preapprovalAge === 'stale24' ? 24 : 0,
        expiredOnly: preapprovalAge === 'expired',
        limit: 100
      });
      setPreapprovalData(res);
    } catch (err) {
      flash?.(err?.message || 'Failed to load pre-approval drafts', 'err');
    } finally {
      setPreapprovalLoading(false);
    }
  }, [preapprovalQuery, preapprovalAge, flash]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      loadAnalytics();
    }, 120);
    return () => window.clearTimeout(t);
  }, [loadAnalytics]);

  useEffect(() => {
    if (subtab !== 'preapprovals') return undefined;
    const t = window.setTimeout(() => {
      loadPreapprovals();
    }, 100);
    return () => window.clearTimeout(t);
  }, [subtab, loadPreapprovals]);

  const handleCancelPreapprovals = async (opts, busyTag) => {
    if (preapprovalBusy) return;
    setPreapprovalBusy(busyTag);
    try {
      const res = await adminApi.cancelPreapprovalDrafts({
        ...opts,
        reason: preapprovalReason.trim()
      });
      const n = Number(res?.cancelledCount || 0);
      flash?.(
        n > 0
          ? `Cancelled ${n} awaiting_human_preapproval draft${n === 1 ? '' : 's'}.`
          : 'No matching pre-approval drafts to cancel.',
        n > 0 ? 'ok' : 'warn'
      );
      await Promise.all([loadPreapprovals(), loadAnalytics()]);
    } catch (err) {
      flash?.(err?.message || 'Failed to cancel pre-approval drafts', 'err');
    } finally {
      setPreapprovalBusy('');
    }
  };

  const inspectLand = async (parcelId) => {
    if (detailParcelId === parcelId && detailData) {
      setDetailParcelId('');
      setDetailData(null);
      return;
    }
    setDetailParcelId(parcelId);
    setDetailLoading(true);
    try {
      const res = await adminApi.getLandActivityDetail(parcelId);
      setDetailData(res);
    } catch (err) {
      flash?.(err?.message || `Failed to inspect ${parcelId}`, 'err');
    } finally {
      setDetailLoading(false);
    }
  };

  const jumpToFeatureLands = (featId) => {
    setFeature(featId);
    setTemplateId('all');
    setSubtab('lands');
  };

  const jumpToTemplateLands = (tplId) => {
    setTemplateId(tplId);
    setFeature('all');
    setSubtab('lands');
  };

  const handleExportLandsCsv = () => {
    const rows = data?.lands?.items || [];
    if (rows.length === 0) return;
    const header = [
      'parcel_id',
      'display_name',
      'public_edit_mode',
      'dao_preset',
      'frozen',
      'footprint_m',
      'sculptures',
      'activities',
      'custom_levels',
      'checkpoint_groups',
      'checkpoints_total',
      'checkpoint_clears_irl',
      'checkpoint_clears_sim',
      'triggers',
      'trigger_fires',
      'links',
      'hidden_links',
      'transport_links',
      'transports',
      'physical_keys',
      'consensus_quorums',
      'badges_awarded',
      'leaderboard_entries',
      'pending_proposals',
      'human_items',
      'agent_items',
      'templates',
      'last_activity_at'
    ];
    const lines = [
      header.join(','),
      ...rows.map((l) =>
        [
          l.parcelId,
          l.displayName,
          l.publicEditMode,
          l.daoPreset,
          l.frozen ? '1' : '0',
          `${l.widthMeters}x${l.depthMeters}x${l.heightMeters}`,
          l.sculpturesCount,
          l.activitiesCount,
          l.customActivitiesCount,
          l.checkpointGroupsCount,
          l.totalCheckpoints,
          l.checkpointCompletionsIrl,
          l.checkpointCompletionsSim,
          l.triggersCount,
          l.triggerFires,
          l.linksCount,
          l.hiddenLinksCount,
          l.transportLinksCount,
          l.transportsCount,
          l.physicalKeysCount,
          l.consensusQuorums,
          l.badgesAwarded,
          l.leaderboardEntries,
          l.pendingProposals,
          l.humanItems,
          l.agentItems,
          (l.templateIds || []).join('|'),
          l.lastActivityAt
        ]
          .map(csvCell)
          .join(',')
      )
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sprayland-activity-lands-${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const copyAddress = async (addr) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedAddr(addr);
      window.setTimeout(() => setCopiedAddr(''), 1600);
    } catch {
      flash?.('Could not copy address to clipboard.', 'warn');
    }
  };

  const k = data?.kpis || {};
  const landItems = data?.lands?.items || [];
  const templates = data?.byTemplate || [];

  return (
    <div data-testid="admin-activities-tab" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {[
            { id: 'lands', label: `🗺️ Lands (${fmtNum(data?.lands?.total)})` },
            { id: 'breakdown', label: '📊 Features, Templates & Queues' },
            { id: 'preapprovals', label: `🤖 Pre-Approval Queue (${fmtNum(k.awaitingPreapprovalTotal)})` },
            { id: 'funnel', label: `🎮 /play Demo Funnel (${fmtNum(k.playDemoEventsWindow)})` },
            { id: 'events', label: `📡 Feature Events (${fmtNum(k.actionEventsWindow)})` }
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              className={`adm-btn ${subtab === s.id ? 'primary' : ''}`}
              onClick={() => setSubtab(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <select
            className="adm-input"
            style={{ width: 'auto' }}
            value={sinceHours}
            onChange={(e) => setSinceHours(e.target.value)}
            aria-label="Event lookback window"
          >
            <option value="24">Events: 24h</option>
            <option value="168">Events: 7d</option>
            <option value="720">Events: 30d</option>
            <option value="2160">Events: 90d</option>
          </select>
          <button type="button" className="adm-btn" onClick={loadAnalytics} disabled={loading}>
            {loading ? 'Refreshing…' : '↻ Refresh'}
          </button>
          <a href="https://spray.land/play/guide" target="_blank" rel="noreferrer" className="adm-btn">
            📖 Open Guide
          </a>
        </div>
      </div>

      {/* Top KPI strip */}
      <div className="adm-kpi-grid" data-testid="admin-activities-kpis">
        <div className="adm-kpi" style={{ '--kpi-color': 'var(--accent)' }}>
          <span className="adm-kpi-label">Active Activities</span>
          <span className="adm-kpi-val">{fmtNum(k.activeActivities)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.templateActivities)} template · {fmtNum(k.customActivities)} custom
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
          <span className="adm-kpi-label">Lands With Features</span>
          <span className="adm-kpi-val">{fmtNum(k.landsWithAnyFeature)}</span>
          <span className="adm-kpi-sub">{fmtNum(k.distinctActivityPlayers)} unique players</span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#22d3ee' }}>
          <span className="adm-kpi-label">Checkpoint Zones</span>
          <span className="adm-kpi-val">{fmtNum(k.totalCheckpointsCount)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.checkpointGroupsCount)} groups · {fmtNum(k.checkpointPassesTotal)} passes
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#34d399' }}>
          <span className="adm-kpi-label">IRL Checkpoint Clears</span>
          <span className="adm-kpi-val">{fmtNum(k.checkpointCompletionsIrl)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.checkpointCompletionsSim)} preview sim · {fmtNum(k.leaderboardEntriesTotal)} PBs
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#fbbf24' }}>
          <span className="adm-kpi-label">Triggers &amp; Fires</span>
          <span className="adm-kpi-val">{fmtNum(k.triggersCount)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.totalTriggerFires)} fires · {fmtNum(k.hiddenTriggersCount)} hidden
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#a78bfa' }}>
          <span className="adm-kpi-label">Links &amp; Portals</span>
          <span className="adm-kpi-val">{fmtNum(k.linksCount)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.hiddenLinksCount)} hidden · {fmtNum(k.transportLinksCount)} portal links
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#f472b6' }}>
          <span className="adm-kpi-label">Keys &amp; Transports</span>
          <span className="adm-kpi-val">
            {fmtNum(k.physicalKeysCount)} / {fmtNum(k.transportsTotal)}
          </span>
          <span className="adm-kpi-sub">
            {fmtNum(k.consensusQuorumsReached)} quorums · {fmtNum(k.transportsExecuted)} moved
          </span>
        </div>
        <div className="adm-kpi" style={{ '--kpi-color': '#fb923c' }}>
          <span className="adm-kpi-label">Badges &amp; Pending</span>
          <span className="adm-kpi-val">{fmtNum(k.badgesEarnedTotal)}</span>
          <span className="adm-kpi-sub">
            {fmtNum(k.badgesDistinctUsers)} earners · {fmtNum(k.pendingProposalsTotal)} queued
          </span>
        </div>
      </div>

      {/* SUBTAB 1: PER-LAND WHERE-USED TABLE */}
      {subtab === 'lands' && (
        <section className="adm-card">
          <div className="adm-card-head" style={{ flexWrap: 'wrap', gap: 10 }}>
            <h2 className="adm-card-title">
              🗺️ Lands Using Activities &amp; Interactive Primitives{' '}
              <span className="adm-pill mono">{fmtNum(data?.lands?.total)}</span>
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                type="search"
                className="adm-input"
                style={{ minWidth: 180 }}
                placeholder="Search Land ID or name…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select
                className="adm-input"
                style={{ width: 'auto' }}
                value={feature}
                onChange={(e) => setFeature(e.target.value)}
                aria-label="Filter by feature"
              >
                {FEATURE_OPTIONS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select
                className="adm-input"
                style={{ width: 'auto' }}
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                aria-label="Filter by template"
              >
                <option value="all">All Templates</option>
                {templates.map((t) => (
                  <option key={t.templateId} value={t.templateId}>
                    {t.title} ({t.activeCount})
                  </option>
                ))}
              </select>
              <select
                className="adm-input"
                style={{ width: 'auto' }}
                value={creatorRole}
                onChange={(e) => setCreatorRole(e.target.value)}
                aria-label="Filter by creator role"
              >
                <option value="all">Humans + Agents</option>
                <option value="human">Has Human Items</option>
                <option value="agent">Has AI Agent Items</option>
              </select>
              <button type="button" className="adm-btn" onClick={handleExportLandsCsv} disabled={landItems.length === 0}>
                ⬇ CSV
              </button>
            </div>
          </div>

          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Land</th>
                  <th>Governance</th>
                  <th>Activities</th>
                  <th>Checkpoints</th>
                  <th>Primitives</th>
                  <th>IRL / Badges</th>
                  <th>Creators</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {landItems.map((l) => (
                  <tr key={l.parcelId}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{l.displayName}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {l.parcelId} · {l.widthMeters}×{l.depthMeters}m · {fmtNum(l.sculpturesCount)} pc
                      </div>
                    </td>
                    <td>
                      <span className={`adm-pill ${l.publicEditMode === 'open_direct' ? 'teal' : l.publicEditMode === 'restricted' ? 'red' : 'gold'}`}>
                        {l.publicEditMode}
                      </span>
                      {l.isDaoActive && (
                        <span className="adm-pill" style={{ marginLeft: 4 }}>
                          DAO {l.daoPreset}
                        </span>
                      )}
                      {l.frozen && (
                        <span className="adm-pill red" style={{ marginLeft: 4 }}>
                          frozen
                        </span>
                      )}
                    </td>
                    <td className="mono">
                      {fmtNum(l.activitiesCount)}
                      {l.customActivitiesCount > 0 && (
                        <div style={{ fontSize: 11, color: '#22d3ee' }}>{l.customActivitiesCount} custom</div>
                      )}
                    </td>
                    <td className="mono">
                      {fmtNum(l.checkpointGroupsCount)}g / {fmtNum(l.totalCheckpoints)}z
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      ⚡{fmtNum(l.triggersCount)} · 🔗{fmtNum(l.linksCount)} · 🌀{fmtNum(l.transportsCount)} · 🔑{fmtNum(l.physicalKeysCount)}
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {fmtNum(l.triggerFires)} fires{l.hiddenLinksCount > 0 ? ` · ${l.hiddenLinksCount} hidden` : ''}{l.consensusQuorums > 0 ? ` · ${l.consensusQuorums} quorum` : ''}
                      </div>
                    </td>
                    <td className="mono">
                      {fmtNum(l.checkpointCompletionsIrl)} / {fmtNum(l.badgesAwarded)}
                      {l.pendingProposals > 0 && (
                        <div style={{ fontSize: 11, color: '#fbbf24' }}>{l.pendingProposals} pending</div>
                      )}
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      👤 {l.humanItems} · 🤖 {l.agentItems}
                      <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>{fmtTime(l.lastActivityAt).slice(0, 10)}</div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className={`adm-btn ${detailParcelId === l.parcelId ? 'primary' : ''}`}
                          onClick={() => inspectLand(l.parcelId)}
                        >
                          {detailParcelId === l.parcelId ? 'Close' : 'Inspect'}
                        </button>
                        <a
                          href={`https://spray.land/?land=${encodeURIComponent(l.parcelId)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="adm-btn"
                        >
                          ↗
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
                {landItems.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ color: 'var(--muted)' }}>
                      {loading ? 'Loading Land adoption data…' : 'No Lands matched the selected feature filters yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {detailParcelId && (
            <div
              data-testid="admin-land-activity-detail"
              style={{
                marginTop: 14,
                padding: 14,
                borderRadius: 12,
                border: '1px solid rgba(56, 189, 248, 0.35)',
                background: 'rgba(8, 15, 28, 0.85)'
              }}
            >
              <div className="adm-card-head">
                <h3 className="adm-card-title">
                  🔎 Land Feature Inventory: {detailData?.parcel?.displayName || detailParcelId}{' '}
                  <span className="adm-pill mono">{detailParcelId}</span>
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {detailData?.parcel?.ownerAddress && (
                    <span className="mono" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      Owner:{' '}
                      <a
                        href={`${EXPLORER_ADDRESS_BASE}${encodeURIComponent(detailData.parcel.ownerAddress)}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#38bdf8', textDecoration: 'underline', textUnderlineOffset: 2 }}
                      >
                        {abbreviateAddress(detailData.parcel.ownerAddress)}
                      </a>
                      <button
                        type="button"
                        className="adm-btn"
                        style={{ padding: '2px 6px', fontSize: 11 }}
                        title="Copy raw owner public key"
                        onClick={() => copyAddress(detailData.parcel.ownerAddress)}
                      >
                        {copiedAddr === detailData.parcel.ownerAddress ? '✓' : '📋'}
                      </button>
                    </span>
                  )}
                  <button
                    type="button"
                    className="adm-btn"
                    onClick={() => {
                      setDetailParcelId('');
                      setDetailData(null);
                    }}
                  >
                    ✕ Close
                  </button>
                </div>
              </div>

              {detailLoading || !detailData ? (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>Loading Land primitives…</p>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, fontSize: 12.5 }}>
                  <div>
                    <strong>Activities ({detailData.activities.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.activities.map((a) => (
                        <li key={a.id}>
                          {a.title} <span className="mono" style={{ color: 'var(--muted)' }}>({a.template_id || 'custom'} · {a.created_by_role} · {a.play_count}p/{a.completion_count}c)</span>
                        </li>
                      ))}
                      {detailData.activities.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                  <div>
                    <strong>Checkpoint Groups ({detailData.checkpointGroups.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.checkpointGroups.map((g) => (
                        <li key={g.id}>
                          {g.name} <span className="mono" style={{ color: 'var(--muted)' }}>({g.checkpoint_count} zones · {g.completion_count} clears · {g.lb_count} PBs · {g.on_complete_action_type})</span>
                        </li>
                      ))}
                      {detailData.checkpointGroups.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                  <div>
                    <strong>Triggers ({detailData.triggers.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.triggers.map((t) => (
                        <li key={t.id}>
                          {t.name} <span className="mono" style={{ color: 'var(--muted)' }}>({t.trigger_type} → {t.action_type}{t.sculpture_id ? ' · on piece' : ''}{t.is_hidden ? ' · hidden' : ''} · {t.fire_count} fires)</span>
                        </li>
                      ))}
                      {detailData.triggers.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                  <div>
                    <strong>Links ({detailData.links.length}) &amp; Transports ({detailData.transports.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.links.map((l) => (
                        <li key={l.id}>
                          {l.title} <span className="mono" style={{ color: 'var(--muted)' }}>({l.link_type}{l.is_hidden ? ' · hidden' : ''}{l.target_parcel_id ? ` → ${l.target_parcel_id}` : ''})</span>
                        </li>
                      ))}
                      {detailData.transports.map((tr) => (
                        <li key={tr.id}>
                          Transport {tr.source_parcel_id} → {tr.target_parcel_id} <span className="mono" style={{ color: 'var(--muted)' }}>({tr.status})</span>
                        </li>
                      ))}
                      {detailData.links.length === 0 && detailData.transports.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                  <div>
                    <strong>Physical Keys ({detailData.physicalKeys.length}) &amp; Badges ({detailData.badgesSummary.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.physicalKeys.map((pk) => (
                        <li key={pk.id}>
                          🔑 {pk.name} <span className="mono" style={{ color: 'var(--muted)' }}>({pk.required_cameras}+ cams · {pk.consensus_count} quorums)</span>
                        </li>
                      ))}
                      {detailData.badgesSummary.map((b) => (
                        <li key={`${b.badge_label}-${b.template_id}`}>
                          🏅 {b.badge_label} <span className="mono" style={{ color: 'var(--muted)' }}>({b.earners} earners · {b.total_awards} awards)</span>
                        </li>
                      ))}
                      {detailData.physicalKeys.length === 0 && detailData.badgesSummary.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                  <div>
                    <strong>Recent Proposals ({detailData.recentProposals.length})</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                      {detailData.recentProposals.slice(0, 8).map((p) => (
                        <li key={p.id}>
                          [{p.queue_type}] {p.title} <span className="mono" style={{ color: 'var(--muted)' }}>({p.status} · {p.proposer_role} · ✓{p.accept_count}/✕{p.reject_count})</span>
                        </li>
                      ))}
                      {detailData.recentProposals.length === 0 && <li style={{ color: 'var(--muted)' }}>None</li>}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* SUBTAB 2: FEATURE / TEMPLATE / PROPOSAL QUEUE BREAKDOWN */}
      {subtab === 'breakdown' && (
        <>
          <section className="adm-card">
            <div className="adm-card-head">
              <h2 className="adm-card-title">📊 Adoption by Interactive Feature / Primitive</h2>
            </div>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Feature</th>
                    <th>Items</th>
                    <th>Distinct Lands</th>
                    <th>Usage</th>
                    <th>Human vs. AI Agent</th>
                    <th>Drilldown</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.byFeature || []).map((f) => (
                    <tr key={f.id}>
                      <td>
                        <strong>{f.label}</strong>
                        {f.secondaryMeta && (
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>{f.secondaryMeta}</div>
                        )}
                      </td>
                      <td className="mono">{fmtNum(f.itemCount)}</td>
                      <td className="mono">{fmtNum(f.distinctLands)}</td>
                      <td className="mono">
                        {fmtNum(f.usageCount)}{' '}
                        <span style={{ color: 'var(--muted)', fontSize: 11 }}>{f.usageMetricLabel}</span>
                      </td>
                      <td className="mono">
                        👤 {fmtNum(f.humanCreated)} · 🤖 {fmtNum(f.agentCreated)}
                      </td>
                      <td>
                        <button type="button" className="adm-btn" onClick={() => jumpToFeatureLands(f.id)}>
                          View Lands →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="adm-card">
            <div className="adm-card-head">
              <h2 className="adm-card-title">🧩 Starter Templates vs. Custom Levels</h2>
            </div>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Template / Level Type</th>
                    <th>Difficulty</th>
                    <th>Active</th>
                    <th>Lands</th>
                    <th>Plays / Clears</th>
                    <th>Human / Agent</th>
                    <th>Drilldown</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map((t) => (
                    <tr key={t.templateId}>
                      <td>
                        <strong>{t.title}</strong>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {t.templateId}
                        </div>
                      </td>
                      <td>
                        <span className="adm-pill">{t.difficulty}</span>
                      </td>
                      <td className="mono">{fmtNum(t.activeCount)}</td>
                      <td className="mono">{fmtNum(t.distinctLands)}</td>
                      <td className="mono">
                        {fmtNum(t.totalPlays)} / {fmtNum(t.totalCompletions)}
                      </td>
                      <td className="mono">
                        👤 {fmtNum(t.humanCreated)} · 🤖 {fmtNum(t.agentCreated)}
                      </td>
                      <td>
                        <button type="button" className="adm-btn" onClick={() => jumpToTemplateLands(t.templateId)}>
                          Filter →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="adm-card">
            <div className="adm-card-head">
              <h2 className="adm-card-title">🗳️ Governance Proposals by Queue Type</h2>
            </div>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Queue</th>
                    <th>Pending</th>
                    <th>Human Pre-Approval</th>
                    <th>Accepted</th>
                    <th>Rejected</th>
                    <th>Human vs. AI Agent</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.proposalsByQueue || []).map((q) => (
                    <tr key={q.queueType}>
                      <td className="mono">{q.queueType}</td>
                      <td className="mono" style={{ color: q.pending > 0 ? '#fbbf24' : undefined }}>
                        {fmtNum(q.pending)}
                      </td>
                      <td className="mono" style={{ color: q.awaitingPreapproval > 0 ? '#38bdf8' : undefined }}>
                        {fmtNum(q.awaitingPreapproval)}
                      </td>
                      <td className="mono" style={{ color: '#34d399' }}>
                        {fmtNum(q.accepted)}
                      </td>
                      <td className="mono" style={{ color: '#f87171' }}>
                        {fmtNum(q.rejected)}
                      </td>
                      <td className="mono">
                        👤 {fmtNum(q.humanSubmitted)} · 🤖 {fmtNum(q.agentSubmitted)}
                      </td>
                    </tr>
                  ))}
                  {(data?.proposalsByQueue || []).length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ color: 'var(--muted)' }}>
                        No framework proposals recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* SUBTAB 3: STALE AWAITING_HUMAN_PREAPPROVAL DRAFTS */}
      {subtab === 'preapprovals' && (
        <section className="adm-card" data-testid="admin-preapproval-queue-section">
          <div className="adm-card-head">
            <h2 className="adm-card-title">
              🤖 Third-Party Agent Pre-Approval Drafts{' '}
              <span className="adm-pill">{fmtNum(preapprovalData?.counts?.total ?? k.awaitingPreapprovalTotal)}</span>
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <span className="adm-pill gold">Stale &gt;24h: {fmtNum(preapprovalData?.counts?.stale24h)}</span>
              <span className="adm-pill gold">Stale &gt;72h: {fmtNum(preapprovalData?.counts?.stale72h)}</span>
              <span className="adm-pill red">Expired: {fmtNum(preapprovalData?.counts?.expired)}</span>
            </div>
          </div>

          <p style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--muted)' }}>
            Paired AI agents targeting third-party Lands pause privately here until their paired human approves. Cancelling stale or expired drafts never affects live stakeholder <code>pending</code> proposals and is recorded in the admin audit chain.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <input
              className="adm-input"
              style={{ flex: '1 1 200px' }}
              placeholder="Search Land, draft title, paired human, agent or code…"
              value={preapprovalQuery}
              onChange={(e) => setPreapprovalQuery(e.target.value)}
            />
            <select
              className="adm-input"
              style={{ width: 'auto' }}
              value={preapprovalAge}
              onChange={(e) => setPreapprovalAge(e.target.value)}
              aria-label="Filter pre-approval draft age"
            >
              <option value="all">All Drafts</option>
              <option value="stale24">Stale (&gt; 24h)</option>
              <option value="stale72">Stale (&gt; 72h)</option>
              <option value="expired">Expired Only</option>
            </select>
            <input
              className="adm-input"
              style={{ flex: '1 1 200px' }}
              placeholder="Optional audit reason for cancel…"
              value={preapprovalReason}
              onChange={(e) => setPreapprovalReason(e.target.value)}
            />
            <button
              type="button"
              className="adm-btn"
              data-testid="admin-clear-expired-preapprovals-btn"
              disabled={Boolean(preapprovalBusy) || Number(preapprovalData?.counts?.expired || 0) === 0}
              onClick={() => handleCancelPreapprovals({ includeExpiredOnly: true }, 'bulk-expired')}
            >
              {preapprovalBusy === 'bulk-expired' ? 'Clearing…' : '🧹 Clear Expired'}
            </button>
            <button
              type="button"
              className="adm-btn"
              data-testid="admin-clear-stale72-preapprovals-btn"
              disabled={Boolean(preapprovalBusy) || Number(preapprovalData?.counts?.stale72h || 0) === 0}
              onClick={() => handleCancelPreapprovals({ staleOlderThanHours: 72 }, 'bulk-72h')}
            >
              {preapprovalBusy === 'bulk-72h' ? 'Clearing…' : '🧹 Clear Stale >72h'}
            </button>
          </div>

          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Draft</th>
                  <th>Target Land</th>
                  <th>Paired Human</th>
                  <th>Agent / Code</th>
                  <th>Queue</th>
                  <th>Age</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {(preapprovalData?.items || []).map((item) => (
                  <tr key={item.id} data-testid={`admin-preapproval-row-${item.id}`}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{item.title}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {item.id} · {item.action}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{item.landDisplayName}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {item.parcelId} · {item.targetEditMode}
                      </div>
                    </td>
                    <td>
                      <div>{item.proposerName}</div>
                      {item.proposerAddress && (
                        <div className="mono" style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <a
                            href={`${EXPLORER_ADDRESS_BASE}${encodeURIComponent(item.proposerAddress)}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: '#38bdf8', textDecoration: 'underline', textUnderlineOffset: 2 }}
                          >
                            {abbreviateAddress(item.proposerAddress)}
                          </a>
                          <button
                            type="button"
                            className="adm-btn"
                            style={{ padding: '1px 5px', fontSize: 10 }}
                            title="Copy raw paired human public key"
                            onClick={() => copyAddress(item.proposerAddress)}
                          >
                            {copiedAddr === item.proposerAddress ? '✓' : '📋'}
                          </button>
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{item.agentName}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {item.pairingCode || '—'}
                      </div>
                    </td>
                    <td className="mono">{item.queueType}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      <span
                        className={`adm-pill ${item.isExpired ? 'red' : item.isStale24h ? 'gold' : 'teal'}`}
                      >
                        {item.isExpired ? 'expired' : `${item.ageHours}h`}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="adm-btn"
                        data-testid={`admin-cancel-preapproval-btn-${item.id}`}
                        disabled={Boolean(preapprovalBusy)}
                        onClick={() => handleCancelPreapprovals({ proposalIds: [item.id] }, `one:${item.id}`)}
                      >
                        {preapprovalBusy === `one:${item.id}` ? '…' : '✕ Cancel'}
                      </button>
                    </td>
                  </tr>
                ))}
                {(preapprovalData?.items || []).length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ color: 'var(--muted)' }}>
                      {preapprovalLoading
                        ? 'Loading awaiting_human_preapproval drafts…'
                        : 'No awaiting_human_preapproval drafts match this filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* SUBTAB 4: /PLAY DEMO FUNNEL */}
      {subtab === 'funnel' && (
        <section className="adm-card">
          <div className="adm-card-head">
            <h2 className="adm-card-title">
              🎮 Public <code>/play</code> Demo &amp; Guide Funnel (Last {sinceHours}h · Zero-PII)
            </h2>
          </div>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Route / Demo</th>
                  <th>Views</th>
                  <th>Agent Prompt Copies</th>
                  <th>Deploy Drawer Opens</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {(data?.playDemoFunnel || []).map((r) => (
                  <tr key={r.slug}>
                    <td>
                      <strong>{r.title}</strong>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {r.slug === 'hub' ? '/play' : `/play/${r.slug}`}
                      </div>
                    </td>
                    <td className="mono">{fmtNum(r.views)}</td>
                    <td className="mono">{fmtNum(r.promptCopies)}</td>
                    <td className="mono">{fmtNum(r.deployOpens)}</td>
                    <td className="mono">{fmtNum(r.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* SUBTAB 4: RECENT ACTIVITY ACTION EVENTS */}
      {subtab === 'events' && (
        <section className="adm-card">
          <div className="adm-card-head">
            <h2 className="adm-card-title">
              📡 Recent Activity &amp; Primitive Events (Last {sinceHours}h)
            </h2>
          </div>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Land</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {(data?.recentEvents || []).map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono" style={{ fontSize: 11 }}>
                      {fmtTime(ev.createdAt)}
                    </td>
                    <td className="mono">{ev.action}</td>
                    <td>
                      <span className={`adm-pill ${ev.actorType === 'agent' ? 'gold' : 'teal'}`}>
                        {ev.actorType === 'agent' ? '🤖 agent' : '👤 human'}
                      </span>{' '}
                      <span style={{ fontSize: 12 }}>{ev.actorLabel || '—'}</span>
                    </td>
                    <td className="mono">{ev.parcelId || '—'}</td>
                    <td className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {JSON.stringify(ev.meta || {}).slice(0, 140)}
                    </td>
                  </tr>
                ))}
                {(data?.recentEvents || []).length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ color: 'var(--muted)' }}>
                      No activity action events logged inside this lookback window yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
