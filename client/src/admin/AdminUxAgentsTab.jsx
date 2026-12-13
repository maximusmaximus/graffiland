import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from './adminApi.js';
import {
  ALLOWED_SPRAYLAND_VIEWS,
  ALLOWED_UX_AGENT_SCOPES,
  HARD_BLOCKED_ACTIONS,
  SPRAYLAND_DEFAULT_PATH_ALLOWLIST,
  UX_AGENT_ROLE_PRESETS
} from '../../../shared/uxAgentPolicy.mjs';

function fmtDeltaChip(delta) {
  if (!delta || !delta.status) return 'pending';
  if (delta.status === 'insufficient_sample') return `low n (<${delta.min_required || 10})`;
  const parts = [];
  if (delta.calibration_lock_rate_pp !== null && delta.calibration_lock_rate_pp !== undefined) {
    parts.push(`lock ${delta.calibration_lock_rate_pp >= 0 ? '+' : ''}${delta.calibration_lock_rate_pp}pp`);
  }
  if (delta.abandon_rate_pp !== null && delta.abandon_rate_pp !== undefined) {
    parts.push(`aband ${delta.abandon_rate_pp >= 0 ? '+' : ''}${delta.abandon_rate_pp}pp`);
  }
  if (delta.avg_fps_p95_delta !== null && delta.avg_fps_p95_delta !== undefined) {
    parts.push(`fps ${delta.avg_fps_p95_delta >= 0 ? '+' : ''}${delta.avg_fps_p95_delta}`);
  }
  return parts.length > 0 ? parts.join(' · ') : `n=${delta.post_sessions || 0}`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').slice(0, 19);
}

function statusPillClass(status, globalPaused) {
  if (status === 'active' && globalPaused) return 'danger';
  if (status === 'active') return 'teal';
  if (status === 'paused_owner_departed') return 'danger';
  if (status === 'paused' || status === 'pending') return 'gold';
  return '';
}

function statusLabel(status, globalPaused) {
  if (status === 'active' && globalPaused) return 'Frozen (Global)';
  if (status === 'paused_owner_departed') return 'Owner Left';
  return status || 'unknown';
}

/**
 * Full control plane for SPRAY.LAND UX Evolution Agents inside `admin.spray.land` -> `AI Agents & MCP`.
 * Strictly distinct from self-registered EIP-191 land stewards (`agent_accounts`).
 */
export default function AdminUxAgentsTab({
  canWrite = false,
  canKill = false,
  currentUserEmail = '',
  requestedSection = '',
  requestedSectionTick = 0,
  onStepUpRequired = null,
  flash = null
}) {
  const [section, setSection] = useState('directory'); // directory | updates | requests | reviews | clusters | guardrails
  const [loading, setLoading] = useState(true);
  const [agents, setAgents] = useState([]);
  const [summary, setSummary] = useState(null);
  const [guardrails, setGuardrails] = useState(null);
  const [updatesFeed, setUpdatesFeed] = useState(null);
  const [expandedSweepId, setExpandedSweepId] = useState('');
  const [requests, setRequests] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [clusters, setClusters] = useState([]);
  const [githubSyncConfigured, setGithubSyncConfigured] = useState(false);

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [envFilter, setEnvFilter] = useState('all');

  // Detail inspector
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailTab, setDetailTab] = useState('overview');
  const [ownerDraft, setOwnerDraft] = useState('');
  const [revokeSlugDraft, setRevokeSlugDraft] = useState('');
  const [revokeClosePrs, setRevokeClosePrs] = useState(true);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [permDraft, setPermDraft] = useState(null);
  const [credDraft, setCredDraft] = useState({
    authMethod: 'hashed_secret',
    credentialLabel: '',
    cfAccessClientId: '',
    oidcSubjectPattern: '',
    keyFingerprint: '',
    jwksUri: '',
    ttlDays: 60
  });
  const [credFormOpen, setCredFormOpen] = useState(false);
  const [handoff, setHandoff] = useState(null);

  // Register modal
  const [regOpen, setRegOpen] = useState(false);
  const [regForm, setRegForm] = useState({
    displayName: '',
    slug: '',
    agentType: 'ci',
    vendorOrRuntime: 'GitHub Actions / MCP',
    ownerUserId: currentUserEmail || '',
    purpose: '',
    rolePreset: 'analyst',
    environment: 'staging',
    scopes: [...UX_AGENT_ROLE_PRESETS.analyst.scopes],
    allowedViews: [
      'ar_calibration_funnel',
      'ar_hud_friction',
      'ar_drift_hotspots',
      'land_engagement_analytics',
      'user_action_summary',
      'feature_adoption',
      'status_probe_health',
      'release_deltas'
    ],
    pathAllowlist: SPRAYLAND_DEFAULT_PATH_ALLOWLIST.join('\n'),
    ttlDays: 60,
    maxOpenPrs: 0,
    authMethod: 'hashed_secret',
    cfAccessClientId: '',
    oidcIssuer: 'https://token.actions.githubusercontent.com',
    oidcSubjectPattern: '',
    keyFingerprint: '',
    jwksUri: '',
    publicKeyJwk: ''
  });

  // Global pause modal
  const [pauseModalOpen, setPauseModalOpen] = useState(false);
  const [pauseReason, setPauseReason] = useState('');
  const [pauseConfirm, setPauseConfirm] = useState('');

  // Guardrails editor & path tester
  const [gDraft, setGDraft] = useState(null);
  const [testPath, setTestPath] = useState('client/src/components/DesktopHub.jsx');
  const [testResult, setTestResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const runAction = useCallback(
    async (fn, okMsg) => {
      setBusy(true);
      try {
        const res = await fn();
        if (okMsg) flash?.(okMsg, 'ok');
        return res;
      } catch (err) {
        if (err?.status === 428 && err?.code === 'STEP_UP_REQUIRED' && typeof onStepUpRequired === 'function') {
          const elevated = await onStepUpRequired();
          if (elevated) {
            const retryRes = await fn();
            if (okMsg) flash?.(okMsg, 'ok');
            return retryRes;
          }
          return null;
        }
        flash?.(err?.message || 'UX agent action failed.', 'err');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [flash, onStepUpRequired]
  );

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listUxAgents({ q, status: statusFilter, role: roleFilter, env: envFilter });
      setAgents(res.agents || []);
      setSummary(res.summary || null);
      setGuardrails(res.guardrails || null);
      if (res.guardrails) {
        setGDraft({
          minSkillVersion: res.guardrails.minSkillVersion,
          maxGrantTtlDays: res.guardrails.maxGrantTtlDays,
          kAnonymityFloor: res.guardrails.kAnonymityFloor,
          fleetMaxOpenDraftPrs: res.guardrails.fleetMaxOpenDraftPrs,
          repoVisibility: res.guardrails.repoVisibility,
          globalPathDenylist: (res.guardrails.globalPathDenylist || []).join('\n')
        });
      }
    } catch (err) {
      flash?.(err?.message || 'Could not load UX evolution agents (ensure migration 0033 is applied).', 'err');
    } finally {
      setLoading(false);
    }
  }, [q, statusFilter, roleFilter, envFilter, flash]);

  const loadSectionData = useCallback(async () => {
    try {
      if (section === 'updates') {
        const r = await adminApi.getUxEvolutionUpdates(25);
        setUpdatesFeed(r || null);
      } else if (section === 'requests') {
        const r = await adminApi.listUxAgentRequests('pending');
        setRequests(r.requests || []);
      } else if (section === 'reviews') {
        const r = await adminApi.getUxAgentReviews();
        setReviews(r.items || []);
      } else if (section === 'clusters') {
        const r = await adminApi.listUxFeedbackClusters({ status: 'open' });
        setClusters(r.clusters || []);
        setGithubSyncConfigured(Boolean(r.githubSyncConfigured));
      }
    } catch (err) {
      flash?.(err?.message || `Could not load ${section}.`, 'err');
    }
  }, [section, flash]);

  useEffect(() => {
    if (requestedSectionTick > 0 && requestedSection) {
      setSection(requestedSection);
    }
  }, [requestedSection, requestedSectionTick]);

  const loadDetail = useCallback(
    async (agentId) => {
      if (!agentId) return;
      try {
        const d = await adminApi.getUxAgentDetail(agentId);
        setDetail(d);
        setOwnerDraft(d.agent?.ownerEmail || d.agent?.ownerUserId || '');
        if (d.agent?.grant) {
          setPermDraft({
            rolePreset: d.agent.grant.rolePreset,
            environment: d.agent.grant.environment,
            scopes: [...d.agent.grant.scopes],
            allowedViews: [...d.agent.grant.allowedViews],
            allowedRepos: (d.agent.grant.allowedRepos || []).join(', '),
            pathAllowlist: (d.agent.grant.pathAllowlist || []).join('\n'),
            pathDenylist: (d.agent.grant.pathDenylist || []).join('\n'),
            maxLookbackDays: d.agent.grant.maxLookbackDays,
            kAnonymityMin: d.agent.grant.kAnonymityMin,
            queriesPerDay: d.agent.grant.queriesPerDay,
            maxOpenPrs: d.agent.grant.maxOpenPrs,
            ttlDays: Math.max(1, d.agent.grant.expiresInDays || 30)
          });
        }
      } catch (err) {
        flash?.(err?.message || 'Could not load agent detail.', 'err');
      }
    },
    [flash]
  );

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    loadSectionData();
  }, [loadSectionData]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const handleRegister = async (e) => {
    e.preventDefault();
    const res = await runAction(
      () =>
        adminApi.registerUxAgent({
          ...regForm,
          pathAllowlist: regForm.pathAllowlist
            .split(/[\n,]/g)
            .map((s) => s.trim())
            .filter(Boolean)
        }),
      `Registered UX agent "${regForm.slug}".`
    );
    if (res) {
      setRegOpen(false);
      setHandoff({ slug: res.agent.slug, ...res.credentialHandoff });
      setSelectedId(res.agent.id);
      await loadDirectory();
    }
  };

  const handleSavePermissions = async (e) => {
    e.preventDefault();
    if (!detail?.agent || !permDraft) return;
    const res = await runAction(
      () =>
        adminApi.updateUxAgentGrant(detail.agent.id, {
          ...permDraft,
          allowedRepos: permDraft.allowedRepos
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          pathAllowlist: permDraft.pathAllowlist
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          pathDenylist: permDraft.pathDenylist
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        }),
      `Updated grant for ${detail.agent.slug}.`
    );
    if (res) {
      await Promise.all([loadDirectory(), loadDetail(detail.agent.id)]);
    }
  };

  const handleTestPath = async (agentId = '') => {
    try {
      const res = await adminApi.testUxAgentPath({ agentId, path: testPath, mode: agentId ? 'write' : 'read' });
      setTestResult(res);
    } catch (err) {
      flash?.(err?.message || 'Path check failed.', 'err');
    }
  };

  const handleGlobalPauseConfirm = async () => {
    if (pauseConfirm.trim() !== 'PAUSE ALL') {
      flash?.('Type PAUSE ALL to confirm.', 'warn');
      return;
    }
    const res = await runAction(
      () => adminApi.setGlobalUxAgentPause(true, pauseReason),
      'Global UX agent kill switch activated.'
    );
    if (res) {
      setPauseModalOpen(false);
      setPauseConfirm('');
      setPauseReason('');
      await loadDirectory();
    }
  };

  const globalPaused = Boolean(guardrails?.globalPaused);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {globalPaused && (
        <div
          className="adm-card"
          style={{ borderColor: 'var(--danger)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
        >
          <div>
            <strong style={{ color: 'var(--danger)' }}>Global UX Agent Pause Active</strong>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              All `/api/ux-agent/mcp` queries and token exchanges are blocked ({guardrails.globalPausedReason || 'manual pause'}).
            </div>
          </div>
          {canKill && (
            <button
              type="button"
              className="adm-btn sm primary"
              disabled={busy}
              onClick={async () => {
                const ok = await runAction(() => adminApi.setGlobalUxAgentPause(false, ''), 'Fleet access resumed.');
                if (ok) loadDirectory();
              }}
            >
              Lift Pause
            </button>
          )}
        </div>
      )}

      {handoff && (
        <section className="adm-card" style={{ borderColor: 'var(--accent)' }}>
          <div className="adm-card-head">
            <h3 className="adm-card-title">One-Time Credential Handoff · {handoff.slug}</h3>
            <button type="button" className="adm-btn sm" onClick={() => setHandoff(null)}>
              Dismiss
            </button>
          </div>
          <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--muted)' }}>
            Copy and store securely in your secret manager. Plaintext secrets are never saved and cannot be displayed again.
          </p>
          <pre className="mono" style={{ fontSize: 11.5, overflowX: 'auto', padding: 10, borderRadius: 8, background: 'rgba(0,0,0,0.35)' }}>
{JSON.stringify(
  {
    token_endpoint: 'POST https://api.spray.land/api/ux-agent/auth/token',
    mcp_endpoint: 'POST https://api.spray.land/api/ux-agent/mcp',
    auth_method: handoff.authMethod,
    ...(handoff.clientId ? { client_id: handoff.clientId } : {}),
    ...(handoff.oneTimeSecret ? { client_secret_ONCE: handoff.oneTimeSecret } : {}),
    expires_at: handoff.expiresAt
  },
  null,
  2
)}
          </pre>
        </section>
      )}

      <section className="adm-card">
        <div className="adm-card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2 className="adm-card-title">UX Evolution Agents (`POST /api/ux-agent/mcp`)</h2>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Admin-provisioned identities with <code>&lt;= 15m</code> <code>ux_agent+jwt</code> sessions, D1 instant revocation, k-anonymized telemetry, and Passkey step-up protection.
            </div>
          </div>
          <div className="adm-toolbar">
            {canKill && !globalPaused && (
              <button type="button" className="adm-btn sm danger" onClick={() => setPauseModalOpen(true)}>
                Global Pause
              </button>
            )}
            <button type="button" className="adm-btn sm" onClick={() => adminApi.exportUxAgentsCsv().catch((e) => flash?.(e.message, 'err'))}>
              Export CSV
            </button>
            {canWrite && (
              <button type="button" className="adm-btn sm primary" onClick={() => setRegOpen((v) => !v)}>
                {regOpen ? 'Close Form' : '+ Register Agent'}
              </button>
            )}
          </div>
        </div>

        {summary && (
          <div className="adm-kpi-grid" style={{ marginBottom: 12 }}>
            <div className="adm-kpi" style={{ '--kpi-color': 'var(--ok)' }}>
              <span className="mono" style={{ fontSize: 18 }}>{summary.activeAgents} / {summary.totalAgents}</span>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Active Agents</span>
            </div>
            <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
              <span className="mono" style={{ fontSize: 18 }}>{summary.liveSessions}</span>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Live Sessions</span>
            </div>
            <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
              <span className="mono" style={{ fontSize: 18 }}>{summary.expiringSoon}</span>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Expiring &lt;= 7d</span>
            </div>
            <div className="adm-kpi" style={{ '--kpi-color': 'var(--accent)' }}>
              <span className="mono" style={{ fontSize: 18 }}>{summary.openDraftPrs} / {summary.fleetMaxOpenDraftPrs}</span>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Open Draft PRs</span>
            </div>
            <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
              <span className="mono" style={{ fontSize: 18 }}>{summary.openClusters}</span>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Open Bug/Feature Clusters</span>
            </div>
          </div>
        )}

        <div className="adm-toolbar" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
          {[
            ['directory', `Directory (${summary?.totalAgents ?? agents.length})`],
            [
              'updates',
              `Updates & Proposals (${(summary?.recentSweeps30d ?? updatesFeed?.sweeps?.length ?? 0)} runs · ${summary?.totalProposals ?? updatesFeed?.proposals?.length ?? 0} PRs)`
            ],
            ['requests', `Requests (${summary?.pendingRequests ?? requests.length})`],
            ['reviews', `Access Reviews (${summary?.reviewCount ?? reviews.length})`],
            ['clusters', `Feedback Clusters (${summary?.openClusters ?? clusters.length})`],
            ['guardrails', 'Guardrails & Path Tester']
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-testid={`ux-agents-subtab-${id}`}
              className={`adm-btn sm ${section === id ? 'primary' : ''}`}
              onClick={() => setSection(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {pauseModalOpen && (
          <div className="adm-card" style={{ borderColor: 'var(--danger)', marginBottom: 12 }}>
            <strong style={{ color: 'var(--danger)' }}>Engage Global UX Agent Pause (Requires Passkey Step-Up)</strong>
            <div className="adm-toolbar" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <input className="adm-input" placeholder="Reason for audit log…" value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} />
              <input className="adm-input mono" placeholder="Type PAUSE ALL" value={pauseConfirm} onChange={(e) => setPauseConfirm(e.target.value)} />
              <button type="button" className="adm-btn sm danger" disabled={busy} onClick={handleGlobalPauseConfirm}>
                Confirm Pause All
              </button>
              <button type="button" className="adm-btn sm" onClick={() => setPauseModalOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {regOpen && (
          <form onSubmit={handleRegister} className="adm-card" style={{ borderColor: 'var(--border-strong)', marginBottom: 14, display: 'grid', gap: 10 }}>
            <h3 className="adm-card-title" style={{ margin: 0 }}>Register UX Evolution Agent</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
              <input className="adm-input" required placeholder="Display name (e.g. Weekly UX Bot)" value={regForm.displayName} onChange={(e) => {
                const displayName = e.target.value;
                setRegForm((f) => ({ ...f, displayName, slug: f.slug || displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) }));
              }} />
              <input className="adm-input mono" required placeholder="slug (lowercase-hyphens)" value={regForm.slug} onChange={(e) => setRegForm((f) => ({ ...f, slug: e.target.value.toLowerCase() }))} />
              <select className="adm-input" value={regForm.agentType} onChange={(e) => setRegForm((f) => ({ ...f, agentType: e.target.value }))}>
                <option value="ci">CI / Scheduled Runner</option>
                <option value="ide">IDE / Local Agent</option>
                <option value="mcp_client">MCP Client</option>
                <option value="custom">Custom Worker</option>
              </select>
              <input className="adm-input" required placeholder="Owner user ID or email" value={regForm.ownerUserId} onChange={(e) => setRegForm((f) => ({ ...f, ownerUserId: e.target.value }))} />
              <select
                className="adm-input"
                value={regForm.rolePreset}
                onChange={(e) => {
                  const p = UX_AGENT_ROLE_PRESETS[e.target.value];
                  setRegForm((f) => ({ ...f, rolePreset: e.target.value, scopes: [...p.scopes], ttlDays: p.defaultTtlDays, maxOpenPrs: p.maxOpenPrs }));
                }}
              >
                {Object.entries(UX_AGENT_ROLE_PRESETS).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
              <select className="adm-input" value={regForm.environment} onChange={(e) => setRegForm((f) => ({ ...f, environment: e.target.value }))}>
                <option value="staging">Staging (default)</option>
                <option value="prod_aggregated">Prod-Aggregated</option>
              </select>
              <input className="adm-input" type="number" min={1} max={guardrails?.maxGrantTtlDays || 90} value={regForm.ttlDays} onChange={(e) => setRegForm((f) => ({ ...f, ttlDays: Number(e.target.value) }))} title="Grant TTL (days)" />
              <select className="adm-input" value={regForm.authMethod} onChange={(e) => setRegForm((f) => ({ ...f, authMethod: e.target.value }))}>
                <option value="hashed_secret">Hashed Client Secret (PBKDF2)</option>
                <option value="cf_service_token">Cloudflare Access Service Token</option>
                <option value="oidc_federation">OIDC Workload Identity (RS256/ES256 JWKS)</option>
                <option value="private_key_jwt">OAuth private_key_jwt (RFC 7523)</option>
                <option value="oauth_device">OAuth Device (client registry)</option>
              </select>
            </div>
            {regForm.authMethod === 'cf_service_token' && (
              <input className="adm-input mono" required placeholder="Cloudflare Access Client ID" value={regForm.cfAccessClientId} onChange={(e) => setRegForm((f) => ({ ...f, cfAccessClientId: e.target.value }))} />
            )}
            {regForm.authMethod === 'oidc_federation' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                <input className="adm-input mono" required placeholder="https://token.actions.githubusercontent.com" value={regForm.oidcIssuer} onChange={(e) => setRegForm((f) => ({ ...f, oidcIssuer: e.target.value }))} />
                <input className="adm-input mono" required placeholder="repo:maximusmaximus/graffiland:environment:ux-agent" value={regForm.oidcSubjectPattern} onChange={(e) => setRegForm((f) => ({ ...f, oidcSubjectPattern: e.target.value }))} />
              </div>
            )}
            {regForm.authMethod === 'private_key_jwt' && (
              <div style={{ display: 'grid', gap: 6 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                  <input className="adm-input mono" required placeholder="Key fingerprint (e.g. SHA256:...)" value={regForm.keyFingerprint} onChange={(e) => setRegForm((f) => ({ ...f, keyFingerprint: e.target.value }))} />
                  <input className="adm-input mono" placeholder="Public HTTPS JWKS URI (optional if JWK pasted)" value={regForm.jwksUri} onChange={(e) => setRegForm((f) => ({ ...f, jwksUri: e.target.value }))} />
                </div>
                <textarea className="adm-input mono" rows={2} placeholder='Pinned public JWK JSON (RS256/ES256, no private "d" field)' value={regForm.publicKeyJwk} onChange={(e) => setRegForm((f) => ({ ...f, publicKeyJwk: e.target.value }))} />
              </div>
            )}
            <textarea className="adm-input" rows={2} required minLength={10} placeholder="Purpose (min 10 chars)…" value={regForm.purpose} onChange={(e) => setRegForm((f) => ({ ...f, purpose: e.target.value }))} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12 }}>
              {ALLOWED_UX_AGENT_SCOPES.map((s) => (
                <label key={s} className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={regForm.scopes.includes(s)}
                    onChange={(e) =>
                      setRegForm((f) => ({
                        ...f,
                        scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s)
                      }))
                    }
                  />
                  {s}
                </label>
              ))}
            </div>
            <div className="adm-toolbar">
              <button type="submit" className="adm-btn sm primary" disabled={busy}>
                Create &amp; Issue Access
              </button>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {regForm.scopes.includes('repo:draft_pr') ? 'Hardware Passkey step-up will be requested for repo:draft_pr.' : 'Read-only / RFC grant.'}
              </span>
            </div>
          </form>
        )}

        {section === 'directory' && (
          <>
            <div className="adm-toolbar" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
              <input className="adm-input" placeholder="Search slug, name, owner…" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="adm-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">Status: All</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="paused_owner_departed">Owner Left</option>
                <option value="revoked">Revoked</option>
              </select>
              <select className="adm-input" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
                <option value="all">Role: All</option>
                <option value="analyst">Analyst</option>
                <option value="strategist">Strategist</option>
                <option value="ux_proposer">UX Fix Proposer</option>
                <option value="custom">Custom</option>
              </select>
              <select className="adm-input" value={envFilter} onChange={(e) => setEnvFilter(e.target.value)}>
                <option value="all">Env: All</option>
                <option value="staging">Staging</option>
                <option value="prod_aggregated">Prod-Aggregated</option>
              </select>
            </div>

            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Owner</th>
                    <th>Status / Expiry</th>
                    <th>Role &amp; Scopes</th>
                    <th>Quotas</th>
                    <th>Last Active</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <button type="button" className="adm-btn sm" style={{ border: 'none', padding: 0, fontWeight: 600 }} onClick={() => { setSelectedId(a.id); setDetailTab('overview'); setRevokeOpen(false); }}>
                          {a.displayName}
                        </button>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{a.slug} · {a.vendorOrRuntime}</div>
                      </td>
                      <td className="mono" style={{ fontSize: 11.5, color: a.ownerActive ? 'var(--text)' : 'var(--danger)' }}>
                        {a.ownerEmail || a.ownerUserId}
                      </td>
                      <td>
                        <span className={`adm-pill ${statusPillClass(a.status, globalPaused)}`}>
                          {statusLabel(a.status, globalPaused)}
                        </span>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                          {a.grant?.expiresInDays !== null && a.grant?.expiresInDays !== undefined ? `exp ${a.grant.expiresInDays}d` : '—'}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {a.grant?.rolePreset || 'none'} · <span className="mono">{a.grant?.environment || '—'}</span>
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {(a.grant?.scopes || []).join(', ')}
                        </div>
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>
                        PR {a.openDraftPrCount}/{a.grant?.maxOpenPrs ?? 0}
                        <br />
                        Q {a.queriesToday}/{a.grant?.queriesPerDay ?? 0}
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>
                        {fmtTime(a.lastActiveAt)}
                        <div style={{ color: 'var(--muted)' }}>{a.liveSessionCount} live sess.</div>
                      </td>
                      <td>
                        <div className="adm-toolbar">
                          <button type="button" className="adm-btn sm" onClick={() => { setSelectedId(a.id); setDetailTab('overview'); setRevokeOpen(false); }}>
                            Inspect
                          </button>
                          {canKill && (a.status === 'active' || a.status === 'paused') && (
                            <button
                              type="button"
                              className="adm-btn sm"
                              disabled={busy}
                              onClick={async () => {
                                const next = a.status === 'active' ? 'paused' : 'active';
                                const ok = await runAction(() => adminApi.setUxAgentStatus(a.id, { status: next }), `${next === 'paused' ? 'Paused' : 'Resumed'} ${a.slug}.`);
                                if (ok) { loadDirectory(); if (selectedId === a.id) loadDetail(a.id); }
                              }}
                            >
                              {a.status === 'active' ? 'Pause' : 'Resume'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!loading && agents.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ color: 'var(--muted)' }}>
                        No UX evolution agents registered yet. Click &ldquo;+ Register Agent&rdquo; to authorize one.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {section === 'updates' && (
          <div style={{ display: 'grid', gap: 14 }} data-testid="ux-agents-updates-feed">
            <div className="adm-toolbar" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Live scheduled sweeps (Mondays &amp; Thursdays 14:00 UTC + on-demand runs) and closed-loop T+7d / T+30d outcomes across all registered UX agents.
              </div>
              <div className="adm-toolbar">
                <button
                  type="button"
                  className="adm-btn sm"
                  disabled={busy}
                  onClick={() => loadSectionData()}
                >
                  ↻ Refresh Feed
                </button>
                {canWrite && (
                  <button
                    type="button"
                    className="adm-btn sm primary"
                    disabled={busy}
                    onClick={async () => {
                      const out = await runAction(
                        () => adminApi.recomputeUxProposalDeltas(),
                        'Recomputed T+7d / T+30d telemetry deltas.'
                      );
                      if (out) await loadSectionData();
                    }}
                  >
                    Recompute T+7d / T+30d Deltas
                  </button>
                )}
              </div>
            </div>

            <div className="adm-card" style={{ display: 'grid', gap: 10 }}>
              <div className="adm-card-head">
                <h3 className="adm-card-title" style={{ margin: 0 }}>
                  📡 Recent Scheduled Sweep Digests ({updatesFeed?.sweeps?.length || 0})
                </h3>
                {updatesFeed?.pulse?.lastSweepAt && (
                  <span className="adm-pill teal mono">
                    Last sweep: {fmtTime(updatesFeed.pulse.lastSweepAt)}
                  </span>
                )}
              </div>
              {(updatesFeed?.sweeps || []).length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  No sweep digests recorded yet. Once an authorized agent runs <code>scripts/run-ux-evolution-sweep.mjs</code> (scheduled Mon/Thu 14:00 UTC or via GitHub Actions dispatch), its verified digest highlights, AR drift hotspots, land engagement metrics, and signed receipts appear here automatically.
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {(updatesFeed?.sweeps || []).map((sw) => {
                    const isExpanded = expandedSweepId === sw.id;
                    const outcomePill =
                      sw.outcome === 'completed'
                        ? 'teal'
                        : sw.outcome === 'running'
                          ? 'blue'
                          : sw.outcome === 'partial'
                            ? 'gold'
                            : 'danger';
                    return (
                      <div
                        key={sw.id}
                        className="adm-card"
                        data-testid={`ux-sweep-card-${sw.windowKey}`}
                        style={{ padding: 12, display: 'grid', gap: 8, background: 'rgba(255,255,255,0.02)' }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong>{sw.summary.headline || `UX Sweep · ${sw.cadence} (${sw.windowKey})`}</strong>
                              <span className={`adm-pill ${outcomePill} mono`}>{sw.outcome}</span>
                              <span className="adm-pill mono">{sw.cadence} · {sw.windowKey}</span>
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
                              Agent: {sw.agentName} ({sw.agentSlug}) · {fmtTime(sw.releasedAt || sw.acquiredAt)} UTC
                              {sw.summary.startDate && sw.summary.endDate ? ` · Window ${sw.summary.startDate} → ${sw.summary.endDate}` : ''}
                            </div>
                          </div>
                          <div className="adm-toolbar">
                            {sw.summary.githubRunUrl && (
                              <a className="adm-btn sm" href={sw.summary.githubRunUrl} target="_blank" rel="noreferrer">
                                Actions Run ↗
                              </a>
                            )}
                            {sw.summary.digestIssueUrl && (
                              <a className="adm-btn sm" href={sw.summary.digestIssueUrl} target="_blank" rel="noreferrer">
                                Issue ↗
                              </a>
                            )}
                            {sw.summary.reportExcerpt && (
                              <button
                                type="button"
                                className="adm-btn sm"
                                onClick={() => setExpandedSweepId(isExpanded ? '' : sw.id)}
                              >
                                {isExpanded ? 'Hide Digest' : 'View Digest'}
                              </button>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
                          <span className="adm-pill mono">Views: {sw.summary.viewsQueried.length}</span>
                          <span className="adm-pill teal mono">Receipts: {sw.summary.receiptsUsed.length}</span>
                          <span className="adm-pill mono">Candidates: {sw.summary.candidatesEvaluated}</span>
                          <span className="adm-pill mono">Proposals: {sw.summary.proposalsCreated}</span>
                          {sw.summary.bugClustersCount !== null && (
                            <span className="adm-pill gold mono">Open Bugs: {sw.summary.bugClustersCount}</span>
                          )}
                          {sw.summary.featureClustersCount !== null && (
                            <span className="adm-pill blue mono">Features: {sw.summary.featureClustersCount}</span>
                          )}
                          {sw.summary.driftHotspots.length > 0 && (
                            <span className="adm-pill gold mono">
                              Drift Hotspots: {sw.summary.driftHotspots.map((d) => `#${d.geohash_6}`).join(', ')}
                            </span>
                          )}
                          {sw.summary.landEngagement && (
                            <span className="adm-pill blue mono">
                              Lands: {sw.summary.landEngagement.land_count} ({sw.summary.landEngagement.high_drift_cells_count} high-drift)
                            </span>
                          )}
                        </div>

                        {sw.summary.highlights.length > 0 && (
                          <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 12, display: 'grid', gap: 4 }}>
                            {sw.summary.highlights.map((h, i) => (
                              <li key={i}>{h}</li>
                            ))}
                          </ul>
                        )}

                        {isExpanded && sw.summary.reportExcerpt && (
                          <pre
                            className="mono"
                            style={{
                              margin: 0,
                              padding: 10,
                              borderRadius: 8,
                              fontSize: 11,
                              whiteSpace: 'pre-wrap',
                              maxHeight: 320,
                              overflowY: 'auto',
                              background: 'rgba(0,0,0,0.35)'
                            }}
                          >
                            {sw.summary.reportExcerpt}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="adm-card" style={{ display: 'grid', gap: 10 }}>
              <div className="adm-card-head">
                <h3 className="adm-card-title" style={{ margin: 0 }}>
                  🚀 Fleet UX Proposals &amp; Post-Ship Outcomes ({updatesFeed?.proposals?.length || 0})
                </h3>
                <span className="adm-pill blue mono">
                  Merged: {updatesFeed?.pulse?.mergedProposals || 0} · Scored: {updatesFeed?.pulse?.proposalsWithDelta || 0}
                </span>
              </div>
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Proposal</th>
                      <th>Agent</th>
                      <th>Tier / Status</th>
                      <th>T+7d Delta</th>
                      <th>T+30d Delta</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(updatesFeed?.proposals || []).map((p) => (
                      <tr key={p.id}>
                        <td>
                          {p.externalUrl ? (
                            <a href={p.externalUrl} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>
                              {p.externalRef} · {p.title} ↗
                            </a>
                          ) : (
                            <strong>{p.externalRef} · {p.title}</strong>
                          )}
                          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {fmtTime(p.createdAt)} · score {p.priorityScore} · {p.queryReceiptIds.length} receipts
                          </div>
                        </td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{p.agentSlug}</td>
                        <td>
                          <span className={`adm-pill ${p.status.startsWith('merged') ? 'teal' : p.status === 'rejected' || p.status === 'reverted' ? 'danger' : 'gold'} mono`}>
                            {p.status}
                          </span>
                          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                            {p.tier}{p.rejectionReason ? ` · ${p.rejectionReason}` : ''}
                          </div>
                        </td>
                        <td className="mono" style={{ fontSize: 11 }}>{fmtDeltaChip(p.delta7d)}</td>
                        <td className="mono" style={{ fontSize: 11 }}>{fmtDeltaChip(p.delta30d)}</td>
                        <td>
                          {canWrite ? (
                            <div className="adm-toolbar">
                              {p.status !== 'merged' && (
                                <button
                                  type="button"
                                  className="adm-btn sm"
                                  disabled={busy}
                                  onClick={async () => {
                                    const ok = await runAction(
                                      () => adminApi.updateUxProposalOutcome(p.id, { status: 'merged' }),
                                      `Marked ${p.externalRef} merged.`
                                    );
                                    if (ok) await Promise.all([loadSectionData(), loadDirectory()]);
                                  }}
                                >
                                  Mark Merged
                                </button>
                              )}
                              {p.status !== 'rejected' && (
                                <button
                                  type="button"
                                  className="adm-btn sm danger"
                                  disabled={busy}
                                  onClick={async () => {
                                    const reason = window.prompt(
                                      'Rejection reason (intentional_tradeoff, off_roadmap, insufficient_evidence, design_mismatch, duplicate, too_risky, noisy_nitpick):',
                                      'insufficient_evidence'
                                    );
                                    if (!reason) return;
                                    const ok = await runAction(
                                      () => adminApi.updateUxProposalOutcome(p.id, { status: 'rejected', rejectionReason: reason.trim() }),
                                      `Marked ${p.externalRef} rejected.`
                                    );
                                    if (ok) await Promise.all([loadSectionData(), loadDirectory()]);
                                  }}
                                >
                                  Reject
                                </button>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--muted)', fontSize: 11 }}>Read-only</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {(updatesFeed?.proposals || []).length === 0 && (
                      <tr>
                        <td colSpan={6} style={{ color: 'var(--muted)' }}>
                          No Tier 1/2/3 UX proposals filed yet. Shadow sweeps appear above; draft PRs and RFCs filed via MCP will track here with automated T+7d / T+30d telemetry deltas.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {section === 'requests' && (
          <div style={{ display: 'grid', gap: 10 }}>
            {requests.map((r) => (
              <div key={r.id} className="adm-card" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <strong>{r.proposedDisplayName || r.proposedSlug || r.targetAgentId}</strong>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>By {r.requesterEmail} · {fmtTime(r.createdAt)}</div>
                  <p style={{ margin: '6px 0 0', fontSize: 12 }}>{r.justification}</p>
                </div>
                {canWrite && (
                  <div className="adm-toolbar">
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      disabled={busy}
                      onClick={async () => {
                        const out = await runAction(() => adminApi.reviewUxAgentRequest(r.id, { decision: 'approve' }), 'Request approved.');
                        if (out) { loadDirectory(); loadSectionData(); }
                      }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="adm-btn sm danger"
                      disabled={busy}
                      onClick={async () => {
                        const note = window.prompt('Denial reason (logged to admin_audit_log):');
                        if (!note) return;
                        const out = await runAction(() => adminApi.reviewUxAgentRequest(r.id, { decision: 'deny', note }), 'Request denied.');
                        if (out) { loadDirectory(); loadSectionData(); }
                      }}
                    >
                      Deny
                    </button>
                  </div>
                )}
              </div>
            ))}
            {requests.length === 0 && <div style={{ color: 'var(--muted)', fontSize: 12 }}>No pending access requests.</div>}
          </div>
        )}

        {section === 'reviews' && (
          <div style={{ display: 'grid', gap: 10 }}>
            {reviews.map((a) => (
              <div key={a.id} className="adm-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <strong>{a.displayName}</strong> <span className="mono" style={{ color: 'var(--muted)' }}>({a.slug})</span>
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    {a.triggers.map((t) => <span key={t} className="adm-pill gold mono">{t}</span>)}
                  </div>
                </div>
                <div className="adm-toolbar">
                  {canWrite && a.ownerActive && (
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await runAction(() => adminApi.updateUxAgentGrant(a.id, { ttlDays: 60, reason: 'Periodic recertification' }), `Certified ${a.slug} (+60d).`);
                        if (ok) { loadDirectory(); loadSectionData(); }
                      }}
                    >
                      Certify (+60d)
                    </button>
                  )}
                  <button type="button" className="adm-btn sm" onClick={() => { setSelectedId(a.id); setDetailTab('overview'); }}>
                    Inspect
                  </button>
                </div>
              </div>
            ))}
            {reviews.length === 0 && <div style={{ color: 'var(--ok)', fontSize: 12 }}>No agents currently require recertification.</div>}
          </div>
        )}

        {section === 'clusters' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="adm-toolbar" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                Sanitized bug &amp; feature clusters fed from GitHub Issues and manually promoted `@spray.land` inbox messages (all tagged `untrusted_external`).
              </span>
              {canWrite && (
                <button
                  type="button"
                  className="adm-btn sm primary"
                  disabled={busy || !githubSyncConfigured}
                  title={githubSyncConfigured ? 'Pull latest open GitHub issues now' : 'Set GITHUB_ISSUES_READ_TOKEN Worker secret first'}
                  onClick={async () => {
                    const out = await runAction(() => adminApi.syncUxGitHubIssues());
                    if (out) {
                      flash?.(`Synced ${out.synced} GitHub issue(s) (${out.flaggedCount || 0} injection-flagged).`, 'ok');
                      loadDirectory();
                      loadSectionData();
                    }
                  }}
                >
                  {githubSyncConfigured ? 'Sync GitHub Issues' : 'GitHub Sync (Set Token)'}
                </button>
              )}
            </div>
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Cluster</th>
                    <th>Kind / Severity</th>
                    <th>Sources / Refs</th>
                    <th>Reporters</th>
                    <th>Impact</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {clusters.map((c) => (
                    <tr key={c.clusterId}>
                      <td>
                        <strong>{c.titleRedacted}</strong>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{c.clusterId}</div>
                      </td>
                      <td>
                        <span className={`adm-pill ${c.kind === 'bug' ? 'danger' : 'teal'}`}>{c.kind}</span>{' '}
                        <span className="mono" style={{ fontSize: 11 }}>{c.severity}</span>
                      </td>
                      <td className="mono" style={{ fontSize: 11 }}>{c.sources.join(', ')} · {c.externalRefs.join(', ')}</td>
                      <td className="mono">{c.uniqueReporters}</td>
                      <td className="mono">{c.weightedImpact}</td>
                      <td>
                        {c.injectionFlagDetected && <span className="adm-pill gold">injection flagged</span>}
                        {c.claimed && <span className="adm-pill teal">claimed</span>}
                        {!c.injectionFlagDetected && !c.claimed && '—'}
                      </td>
                    </tr>
                  ))}
                  {clusters.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ color: 'var(--muted)' }}>
                        No open feedback clusters yet. Sync GitHub Issues or promote a redacted message from the Email Inbox tab.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {section === 'guardrails' && gDraft && (
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              <label style={{ fontSize: 12 }}>
                Repo visibility
                <select className="adm-input" value={gDraft.repoVisibility} onChange={(e) => setGDraft({ ...gDraft, repoVisibility: e.target.value })}>
                  <option value="private">Private repository</option>
                  <option value="public">Public (strict coords/URL scan)</option>
                </select>
              </label>
              <label style={{ fontSize: 12 }}>
                Max grant TTL (days)
                <input className="adm-input mono" type="number" min={1} max={180} value={gDraft.maxGrantTtlDays} onChange={(e) => setGDraft({ ...gDraft, maxGrantTtlDays: Number(e.target.value) })} />
              </label>
              <label style={{ fontSize: 12 }}>
                k-Anonymity floor
                <input className="adm-input mono" type="number" min={5} max={100} value={gDraft.kAnonymityFloor} onChange={(e) => setGDraft({ ...gDraft, kAnonymityFloor: Number(e.target.value) })} />
              </label>
              <label style={{ fontSize: 12 }}>
                Fleet max open draft PRs
                <input className="adm-input mono" type="number" min={0} max={25} value={gDraft.fleetMaxOpenDraftPrs} onChange={(e) => setGDraft({ ...gDraft, fleetMaxOpenDraftPrs: Number(e.target.value) })} />
              </label>
              <label style={{ fontSize: 12 }}>
                Min SKILL.md version
                <input className="adm-input mono" value={gDraft.minSkillVersion} onChange={(e) => setGDraft({ ...gDraft, minSkillVersion: e.target.value })} />
              </label>
            </div>
            <label style={{ fontSize: 12 }}>
              Global denied path globs (one per line; overrides all agent grants)
              <textarea className="adm-input mono" rows={6} value={gDraft.globalPathDenylist} onChange={(e) => setGDraft({ ...gDraft, globalPathDenylist: e.target.value })} />
            </label>
            <div className="adm-toolbar" style={{ flexWrap: 'wrap' }}>
              <input className="adm-input mono" style={{ flex: 1, minWidth: 240 }} value={testPath} onChange={(e) => setTestPath(e.target.value)} placeholder="Test a repo file path…" />
              <button type="button" className="adm-btn sm" onClick={() => handleTestPath(selectedId || '')}>
                Test Path {selectedId ? `(vs ${detail?.agent?.slug || 'agent'})` : '(global)'}
              </button>
              {canWrite && (
                <button
                  type="button"
                  className="adm-btn sm primary"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await runAction(
                      () => adminApi.updateUxAgentGuardrails({ ...gDraft, globalPathDenylist: gDraft.globalPathDenylist.split('\n').map((s) => s.trim()).filter(Boolean) }),
                      'Saved global guardrails.'
                    );
                    if (ok) loadDirectory();
                  }}
                >
                  Save Guardrails (Step-Up)
                </button>
              )}
            </div>
            {testResult && (
              <div style={{ fontSize: 12 }}>
                <span className={`adm-pill ${testResult.allowed ? 'teal' : 'danger'}`}>{testResult.allowed ? 'ALLOW' : 'DENY'}</span>{' '}
                <span className="mono">{testResult.reason}</span>
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {[...HARD_BLOCKED_ACTIONS].map((h) => (
                <span key={h} className="adm-pill danger mono" style={{ fontSize: 10.5 }}>locked: {h}</span>
              ))}
            </div>
          </div>
        )}
      </section>

      {detail?.agent && (
        <section className="adm-card" style={{ borderColor: 'var(--border-strong)' }}>
          <div className="adm-card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <h3 className="adm-card-title">
                {detail.agent.displayName} <span className={`adm-pill ${statusPillClass(detail.agent.status, globalPaused)}`}>{statusLabel(detail.agent.status, globalPaused)}</span>
              </h3>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>{detail.agent.slug} · id: {detail.agent.id}</div>
            </div>
            <button type="button" className="adm-btn sm" onClick={() => { setSelectedId(''); setDetail(null); }}>
              Close Inspector ✕
            </button>
          </div>

          <div className="adm-toolbar" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
            {['overview', 'permissions', 'credentials', 'audit', 'proposals'].map((t) => (
              <button key={t} type="button" className={`adm-btn sm ${detailTab === t ? 'primary' : ''}`} onClick={() => setDetailTab(t)}>
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>

          {detailTab === 'overview' && (
            <div style={{ display: 'grid', gap: 10, fontSize: 12 }}>
              <p style={{ margin: 0 }}>{detail.agent.purpose}</p>
              {detail.agent.statusReason && <div className="adm-pill gold">{detail.agent.statusReason}</div>}
              {canWrite && detail.agent.status !== 'revoked' && (
                <div className="adm-toolbar" style={{ flexWrap: 'wrap' }}>
                  <input className="adm-input" value={ownerDraft} onChange={(e) => setOwnerDraft(e.target.value)} placeholder="Owner email or user ID" />
                  <button
                    type="button"
                    className="adm-btn sm"
                    disabled={busy}
                    onClick={async () => {
                      const ok = await runAction(() => adminApi.transferUxAgentOwner(detail.agent.id, ownerDraft), 'Transferred owner.');
                      if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                    }}
                  >
                    Transfer Owner
                  </button>
                  <button
                    type="button"
                    className="adm-btn sm"
                    disabled={busy}
                    onClick={async () => {
                      const nextTtl = Math.min(guardrails?.maxGrantTtlDays || 90, Math.max(0, detail.agent.grant?.expiresInDays || 0) + 30);
                      const ok = await runAction(() => adminApi.updateUxAgentGrant(detail.agent.id, { ttlDays: nextTtl, reason: 'Renew +30d' }), `Extended to ${nextTtl}d.`);
                      if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                    }}
                  >
                    Renew +30d
                  </button>
                </div>
              )}
              {canKill && detail.agent.status !== 'revoked' && (
                <div>
                  <button type="button" className="adm-btn sm danger" onClick={() => setRevokeOpen((v) => !v)}>
                    Revoke All Access…
                  </button>
                  {revokeOpen && (
                    <div className="adm-toolbar" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                      <input className="adm-input mono" placeholder={`Type ${detail.agent.slug}`} value={revokeSlugDraft} onChange={(e) => setRevokeSlugDraft(e.target.value)} />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input type="checkbox" checked={revokeClosePrs} onChange={(e) => setRevokeClosePrs(e.target.checked)} />
                        Mark open proposals rejected
                      </label>
                      <button
                        type="button"
                        className="adm-btn sm danger"
                        disabled={busy}
                        onClick={async () => {
                          if (revokeSlugDraft.trim() !== detail.agent.slug) {
                            flash?.(`Type "${detail.agent.slug}" exactly to confirm.`, 'err');
                            return;
                          }
                          const ok = await runAction(
                            () => adminApi.setUxAgentStatus(detail.agent.id, { status: 'revoked', closeDraftPrs: revokeClosePrs, reason: 'Revoked via admin.spray.land' }),
                            `Revoked ${detail.agent.slug} immediately.`
                          );
                          if (ok) { setRevokeOpen(false); loadDirectory(); loadDetail(detail.agent.id); }
                        }}
                      >
                        Confirm Permanent Revoke (Step-Up)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {detailTab === 'permissions' && permDraft && (
            <form onSubmit={handleSavePermissions} style={{ display: 'grid', gap: 10, fontSize: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {ALLOWED_UX_AGENT_SCOPES.map((s) => (
                  <label key={s} className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={permDraft.scopes.includes(s)}
                      onChange={(e) => setPermDraft((p) => ({ ...p, scopes: e.target.checked ? [...p.scopes, s] : p.scopes.filter((x) => x !== s) }))}
                    />
                    {s}
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {ALLOWED_SPRAYLAND_VIEWS.map((v) => (
                  <label key={v} className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={permDraft.allowedViews.includes(v)}
                      onChange={(e) => setPermDraft((p) => ({ ...p, allowedViews: e.target.checked ? [...p.allowedViews, v] : p.allowedViews.filter((x) => x !== v) }))}
                    />
                    {v}
                  </label>
                ))}
              </div>
              <textarea className="adm-input mono" rows={4} value={permDraft.pathAllowlist} onChange={(e) => setPermDraft({ ...permDraft, pathAllowlist: e.target.value })} placeholder="Path allowlist globs (one per line)" />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                <input className="adm-input mono" type="number" min={1} max={90} value={permDraft.maxLookbackDays} onChange={(e) => setPermDraft({ ...permDraft, maxLookbackDays: Number(e.target.value) })} title="Max lookback days" />
                <input className="adm-input mono" type="number" min={1} max={2000} value={permDraft.queriesPerDay} onChange={(e) => setPermDraft({ ...permDraft, queriesPerDay: Number(e.target.value) })} title="Queries / day" />
                <input className="adm-input mono" type="number" min={0} max={10} value={permDraft.maxOpenPrs} onChange={(e) => setPermDraft({ ...permDraft, maxOpenPrs: Number(e.target.value) })} title="Max open draft PRs" />
                <select className="adm-input" value={permDraft.environment} onChange={(e) => setPermDraft({ ...permDraft, environment: e.target.value })}>
                  <option value="staging">staging</option>
                  <option value="prod_aggregated">prod_aggregated</option>
                </select>
              </div>
              {canWrite && detail.agent.status !== 'revoked' && (
                <button type="submit" className="adm-btn sm primary" disabled={busy}>
                  Save Grant Changes
                </button>
              )}
            </form>
          )}

          {detailTab === 'credentials' && (
            <div style={{ display: 'grid', gap: 10, fontSize: 12 }}>
              <div className="adm-toolbar" style={{ justifyContent: 'space-between' }}>
                <strong>Credentials ({detail.credentials.length})</strong>
                {canWrite && detail.agent.status !== 'revoked' && (
                  <button type="button" className="adm-btn sm" onClick={() => setCredFormOpen((v) => !v)}>
                    + Add Rotation Credential
                  </button>
                )}
              </div>
              {credFormOpen && (
                <div className="adm-toolbar" style={{ flexWrap: 'wrap' }}>
                  <input className="adm-input" placeholder="Label (e.g. rot-2027-01)" value={credDraft.credentialLabel} onChange={(e) => setCredDraft({ ...credDraft, credentialLabel: e.target.value })} />
                  <select className="adm-input" value={credDraft.authMethod} onChange={(e) => setCredDraft({ ...credDraft, authMethod: e.target.value })}>
                    <option value="hashed_secret">Hashed Client Secret (PBKDF2)</option>
                    <option value="cf_service_token">Cloudflare Service Token</option>
                    <option value="private_key_jwt">private_key_jwt</option>
                  </select>
                  {credDraft.authMethod === 'cf_service_token' && (
                    <input className="adm-input mono" placeholder="CF Access Client ID" value={credDraft.cfAccessClientId} onChange={(e) => setCredDraft({ ...credDraft, cfAccessClientId: e.target.value })} />
                  )}
                  <button
                    type="button"
                    className="adm-btn sm primary"
                    disabled={busy}
                    onClick={async () => {
                      const out = await runAction(() => adminApi.addUxAgentCredential(detail.agent.id, credDraft), 'Added rotation credential.');
                      if (out) {
                        setCredFormOpen(false);
                        setHandoff({ slug: detail.agent.slug, ...out.credentialHandoff });
                        loadDetail(detail.agent.id);
                      }
                    }}
                  >
                    Create (Step-Up)
                  </button>
                </div>
              )}
              {detail.credentials.map((c) => (
                <div key={c.id} className="adm-toolbar" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <strong>{c.label}</strong> <span className={`adm-pill ${c.revoked ? '' : 'teal'}`}>{c.revoked ? 'revoked' : c.authMethod}</span>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {c.clientId || c.keyFingerprint || c.oidcSubjectPattern} · exp {fmtTime(c.expiresAt)}
                    </div>
                  </div>
                  {canKill && !c.revoked && (
                    <button
                      type="button"
                      className="adm-btn sm danger"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await runAction(() => adminApi.revokeUxAgentCredential(detail.agent.id, c.id, 'Admin rotation'), 'Revoked credential.');
                        if (ok) loadDetail(detail.agent.id);
                      }}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
              <div className="adm-toolbar" style={{ justifyContent: 'space-between', marginTop: 8 }}>
                <strong>Active Sessions ({detail.sessions.length})</strong>
                {canKill && detail.sessions.length > 0 && (
                  <button
                    type="button"
                    className="adm-btn sm danger"
                    onClick={async () => {
                      const ok = await runAction(() => adminApi.terminateUxAgentSession(detail.agent.id, '*'), 'Terminated all live sessions.');
                      if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                    }}
                  >
                    Terminate All
                  </button>
                )}
              </div>
              {detail.sessions.map((s) => (
                <div key={s.id} className="adm-toolbar" style={{ justifyContent: 'space-between', fontSize: 11.5 }}>
                  <span className="mono">{s.id} · colo {s.cfColo || '—'} · skill {s.skillVersion || '—'} · seen {fmtTime(s.lastSeenAt)}</span>
                  {canKill && (
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={async () => {
                        const ok = await runAction(() => adminApi.terminateUxAgentSession(detail.agent.id, s.id), 'Session terminated.');
                        if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                      }}
                    >
                      Terminate
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {detailTab === 'audit' && (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr><th>Time</th><th>Action</th><th>Status</th><th>Rows</th><th>Detail</th></tr>
                </thead>
                <tbody>
                  {detail.audit.map((a) => (
                    <tr key={a.id}>
                      <td className="mono" style={{ fontSize: 11 }}>{fmtTime(a.createdAt)}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{a.action}</td>
                      <td><span className={`adm-pill ${a.status === 'ok' ? 'teal' : 'danger'}`}>{a.status}</span></td>
                      <td className="mono">{a.rowCount}</td>
                      <td className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{a.reason || JSON.stringify(a.meta)}</td>
                    </tr>
                  ))}
                  {detail.audit.length === 0 && <tr><td colSpan={5} style={{ color: 'var(--muted)' }}>No audit records yet.</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          {detailTab === 'proposals' && (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="adm-toolbar" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  T+7d and T+30d pre/post-merge deltas from <code>telemetry_daily_rollups</code> compute automatically every 30 min once a proposal is marked merged.
                </span>
                {canWrite && (
                  <button
                    type="button"
                    className="adm-btn sm"
                    disabled={busy}
                    onClick={async () => {
                      const out = await runAction(() => adminApi.recomputeUxProposalDeltas());
                      if (out) {
                        flash?.(`Evaluated ${out.evaluated} proposal(s): updated ${out.updated7d} T+7d, ${out.updated30d} T+30d.`, 'ok');
                        loadDetail(detail.agent.id);
                      }
                    }}
                  >
                    Recompute Deltas
                  </button>
                )}
              </div>
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr><th>Ref</th><th>Tier</th><th>Title</th><th>Score</th><th>Status</th><th>T+7d Delta</th><th>T+30d Delta</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {detail.proposals.map((p) => (
                      <tr key={p.id}>
                        <td className="mono">
                          {p.externalUrl ? (
                            <a href={p.externalUrl} target="_blank" rel="noreferrer">{p.externalRef}</a>
                          ) : p.externalRef}
                        </td>
                        <td className="mono" style={{ fontSize: 11 }}>{p.tier}</td>
                        <td>
                          {p.title}
                          {p.rejectionReason && (
                            <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>reason: {p.rejectionReason}</div>
                          )}
                        </td>
                        <td className="mono">{p.priorityScore}</td>
                        <td><span className={`adm-pill ${p.status === 'rejected' || p.status === 'reverted' ? 'danger' : p.status.startsWith('merged') ? 'teal' : 'gold'}`}>{p.status}</span></td>
                        <td className="mono" style={{ fontSize: 11 }}>{fmtDeltaChip(p.delta7d)}</td>
                        <td className="mono" style={{ fontSize: 11 }}>{fmtDeltaChip(p.delta30d)}</td>
                        <td>
                          {canWrite && ['draft', 'ci_failed', 'in_review'].includes(p.status) ? (
                            <div className="adm-toolbar">
                              <button
                                type="button"
                                className="adm-btn sm primary"
                                disabled={busy}
                                onClick={async () => {
                                  const ok = await runAction(() => adminApi.updateUxProposalOutcome(p.id, { status: 'merged' }), `Marked ${p.externalRef} merged.`);
                                  if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                                }}
                              >
                                Merged
                              </button>
                              <button
                                type="button"
                                className="adm-btn sm danger"
                                disabled={busy}
                                onClick={async () => {
                                  const reason = window.prompt('Rejection reason (intentional_tradeoff | off_roadmap | insufficient_evidence | design_mismatch | duplicate | too_risky | noisy_nitpick):', 'off_roadmap');
                                  if (reason === null) return;
                                  const ok = await runAction(() => adminApi.updateUxProposalOutcome(p.id, { status: 'rejected', rejectionReason: reason.trim() }), `Marked ${p.externalRef} rejected.`);
                                  if (ok) { loadDirectory(); loadDetail(detail.agent.id); }
                                }}
                              >
                                Reject
                              </button>
                            </div>
                          ) : '—'}
                        </td>
                      </tr>
                    ))}
                    {detail.proposals.length === 0 && <tr><td colSpan={8} style={{ color: 'var(--muted)' }}>No proposals authored yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
