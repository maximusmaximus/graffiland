import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatCooldownDuration } from '../../../shared/abuseGuard.mjs';
import { hasAdminPermission } from '../../../shared/adminSecurity.mjs';
import AdminGuideTab from './AdminGuideTab.jsx';
import AdminInfoBox from './AdminInfoBox.jsx';
import {
  adminApi,
  clearAdminStepUpToken,
  getAdminSessionToken,
  performPasskeyStepUp,
  setAdminSessionToken
} from './adminApi.js';

const INFO_BOX_PREF_KEY = 'sprayland_admin_info_boxes';

function readInfoBoxPref() {
  try {
    const raw = window.localStorage.getItem(INFO_BOX_PREF_KEY);
    return raw === '0' ? false : true;
  } catch {
    return true;
  }
}

const NAV_ITEMS = [
  { id: 'overview', icon: '⚡', label: 'Overview & Pulse' },
  { id: 'users', icon: '👤', label: 'Users 360°' },
  { id: 'lands', icon: '🗺️', label: 'Lands & Moderation' },
  { id: 'agents', icon: '🤖', label: 'AI Agents & MCP' },
  { id: 'actions', icon: '📡', label: 'Action Stream' },
  { id: 'schema', icon: '🗄️', label: 'Schema Vault' },
  { id: 'access', icon: '🔐', label: 'RBAC & Audit Log' },
  { id: 'guide', icon: '📖', label: 'Operator Guide' }
];

function fmtTime(iso) {
  if (!iso) return '—';
  try {
    return String(iso).replace('T', ' ').slice(0, 19);
  } catch {
    return String(iso);
  }
}

function fmtNum(n) {
  const v = Number(n || 0);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : '0';
}

function fmtCountdown(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export default function AdminPortalApp() {
  const [me, setMe] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [pubConfig, setPubConfig] = useState(null);
  const [devEmail, setDevEmail] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');

  const [tab, setTab] = useState('overview');
  const [showInfoBoxes, setShowInfoBoxes] = useState(readInfoBoxPref);
  const [guideFocusSection, setGuideFocusSection] = useState('');
  const [notice, setNotice] = useState(null); // { tone: 'ok'|'warn'|'err', text: string }
  const [autoRefreshSec, setAutoRefreshSec] = useState(30);
  const [stepUpRem, setStepUpRem] = useState(0);
  const [stepUpBusy, setStepUpBusy] = useState(false);

  // Command palette (Ctrl+K / Cmd+K)
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdResults, setCmdResults] = useState({ users: [], lands: [] });

  // Section states
  const [overview, setOverview] = useState(null);
  const [usersData, setUsersData] = useState({ total: 0, users: [], redacted: false });
  const [userQuery, setUserQuery] = useState('');
  const [userFilter, setUserFilter] = useState('all');
  const [userRedact, setUserRedact] = useState(false);
  const [selectedUser360, setSelectedUser360] = useState(null);
  const [user360Loading, setUser360Loading] = useState(false);

  const [opsSubtab, setOpsSubtab] = useState('lands'); // lands | queue | sculptures | abuse
  const [landsData, setLandsData] = useState({ total: 0, lands: [] });
  const [landQuery, setLandQuery] = useState('');
  const [landFilter, setLandFilter] = useState('all');
  const [queueData, setQueueData] = useState({ requests: [] });
  const [queueStatus, setQueueStatus] = useState('pending');
  const [sculptures, setSculptures] = useState([]);
  const [scFilter, setScFilter] = useState('');
  const [abuseReport, setAbuseReport] = useState(null);
  const [reasonDraft, setReasonDraft] = useState('');

  const [agentsData, setAgentsData] = useState({ accounts: [], pairings: [] });
  const [agentQuery, setAgentQuery] = useState('');

  const [actionsData, setActionsData] = useState({ total: 0, events: [] });
  const [actCategory, setActCategory] = useState('');
  const [actSearch, setActSearch] = useState('');
  const [actStatus, setActStatus] = useState('');
  const [actParcel, setActParcel] = useState('');
  const [actHours, setActHours] = useState('24');
  const [expandedActionId, setExpandedActionId] = useState('');

  const [schemaData, setSchemaData] = useState(null);
  const [schemaQuery, setSchemaQuery] = useState('');
  const [selectedTable, setSelectedTable] = useState(null);

  const [rbacData, setRbacData] = useState({ roles: [], assignments: [] });
  const [grantIdent, setGrantIdent] = useState('');
  const [grantRoleSlug, setGrantRoleSlug] = useState('analyst_readonly');
  const [grantReason, setGrantReason] = useState('');
  const [grantHours, setGrantHours] = useState('0');
  const [rbacRevokeReason, setRbacRevokeReason] = useState('');
  const [auditData, setAuditData] = useState({ total: 0, entries: [] });
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditActorFilter, setAuditActorFilter] = useState('');
  const [chainResult, setChainResult] = useState(null);

  const [busyKey, setBusyKey] = useState('');
  const googleBtnRef = useRef(null);

  const flash = useCallback((text, tone = 'ok') => {
    setNotice({ text, tone });
  }, []);

  const toggleInfoBoxes = useCallback(() => {
    setShowInfoBoxes((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(INFO_BOX_PREF_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const openGuideSection = useCallback((sectionId = '') => {
    setGuideFocusSection(sectionId);
    setTab('guide');
  }, []);

  const loadSession = useCallback(async () => {
    setAuthLoading(true);
    setAuthError('');
    try {
      const [cfgRes, meRes] = await Promise.all([
        adminApi.getPublicConfig().catch(() => null),
        adminApi.getMe()
      ]);
      if (cfgRes) setPubConfig(cfgRes);
      setMe(meRes);
      setStepUpRem(Number(meRes?.security?.stepUpRemainingSec || 0));
    } catch (err) {
      const cfgRes = await adminApi.getPublicConfig().catch(() => null);
      if (cfgRes) setPubConfig(cfgRes);
      setMe(null);
      if (err?.status === 403 || err?.code === 'CF_ACCESS_REQUIRED' || err?.code === 'IDENTITY_MISMATCH') {
        setAuthError(err.message);
      } else if (getAdminSessionToken()) {
        setAuthError(err.message || 'Session expired — sign in again.');
      }
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Google Identity Services button when operator needs Google SSO sign-in
  useEffect(() => {
    if (me || authLoading || !pubConfig?.googleClientId || !googleBtnRef.current) return undefined;
    let cancelled = false;
    function renderGsi() {
      if (cancelled || !window.google?.accounts?.id || !googleBtnRef.current) return;
      googleBtnRef.current.innerHTML = '';
      window.google.accounts.id.initialize({
        client_id: pubConfig.googleClientId,
        callback: async (response) => {
          if (!response?.credential) return;
          try {
            setAuthError('');
            const out = await adminApi.googleLogin({ credential: response.credential });
            if (out?.token) {
              setAdminSessionToken(out.token);
              await loadSession();
            }
          } catch (err) {
            setAuthError(err?.message || 'Google sign-in failed');
          }
        }
      });
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        theme: 'filled_black',
        size: 'large',
        width: 300,
        text: 'signin_with'
      });
    }
    if (window.google?.accounts?.id) {
      renderGsi();
    } else {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = renderGsi;
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
    };
  }, [me, authLoading, pubConfig?.googleClientId, loadSession]);

  // Countdown tick for Passkey step-up elevation
  useEffect(() => {
    if (stepUpRem <= 0) return undefined;
    const t = window.setInterval(() => {
      setStepUpRem((prev) => {
        if (prev <= 1) {
          clearAdminStepUpToken();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [stepUpRem]);

  // Ctrl+K / Cmd+K global command palette shortcut
  useEffect(() => {
    const onKey = (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'k') {
        ev.preventDefault();
        setCmdOpen((v) => !v);
      } else if (ev.key === 'Escape') {
        setCmdOpen(false);
        setSelectedUser360(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Debounced command palette lookup
  useEffect(() => {
    if (!cmdOpen || !me) return undefined;
    const q = cmdQuery.trim();
    if (q.length < 2) {
      setCmdResults({ users: [], lands: [] });
      return undefined;
    }
    const timer = setTimeout(async () => {
      const [uRes, lRes] = await Promise.all([
        adminApi.searchUsers({ q, limit: 6 }).catch(() => ({ users: [] })),
        adminApi.searchLands({ q, limit: 6 }).catch(() => ({ lands: [] }))
      ]);
      setCmdResults({ users: uRes.users || [], lands: lRes.lands || [] });
    }, 180);
    return () => clearTimeout(timer);
  }, [cmdOpen, cmdQuery, me]);

  const loadActiveTab = useCallback(async () => {
    if (!me) return;
    try {
      if (tab === 'overview') {
        setOverview(await adminApi.getOverview());
      } else if (tab === 'users') {
        setUsersData(
          await adminApi.searchUsers({
            q: userQuery,
            filter: userFilter,
            limit: 60,
            redact: userRedact
          })
        );
      } else if (tab === 'lands') {
        if (opsSubtab === 'lands') {
          setLandsData(await adminApi.searchLands({ q: landQuery, filter: landFilter, limit: 60 }));
        } else if (opsSubtab === 'queue') {
          setQueueData(await adminApi.listSignatureQueue({ status: queueStatus, limit: 100 }));
        } else if (opsSubtab === 'sculptures') {
          const r = await adminApi.listSculptures();
          setSculptures(r.sculptures || []);
        } else if (opsSubtab === 'abuse') {
          setAbuseReport(await adminApi.getAbuseReport());
        }
      } else if (tab === 'agents') {
        setAgentsData(await adminApi.searchAgents({ q: agentQuery, limit: 60 }));
      } else if (tab === 'actions') {
        setActionsData(
          await adminApi.listActions({
            category: actCategory,
            action: actSearch,
            status: actStatus,
            parcelId: actParcel,
            sinceHours: Number(actHours || 0),
            limit: 100
          })
        );
      } else if (tab === 'schema') {
        if (!schemaData) {
          setSchemaData(await adminApi.getSchemaInventory());
        }
      } else if (tab === 'access') {
        const [rb, au] = await Promise.all([
          adminApi.getRbac().catch(() => ({ roles: [], assignments: [] })),
          adminApi.listAudit({ action: auditActionFilter, actor: auditActorFilter, limit: 80 })
        ]);
        setRbacData(rb);
        setAuditData(au);
      }
    } catch (err) {
      flash(err?.message || 'Failed to load data', 'err');
    }
  }, [
    me,
    tab,
    userQuery,
    userFilter,
    userRedact,
    opsSubtab,
    landQuery,
    landFilter,
    queueStatus,
    agentQuery,
    actCategory,
    actSearch,
    actStatus,
    actParcel,
    actHours,
    schemaData,
    auditActionFilter,
    auditActorFilter,
    flash
  ]);

  useEffect(() => {
    loadActiveTab();
  }, [loadActiveTab]);

  // Background polling for real-time tabs
  useEffect(() => {
    if (!me || autoRefreshSec <= 0) return undefined;
    if (tab !== 'overview' && tab !== 'actions') return undefined;
    const t = window.setInterval(() => {
      loadActiveTab();
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(t);
  }, [me, autoRefreshSec, tab, loadActiveTab]);

  const perms = useMemo(() => new Set(me?.rbac?.permissions || []), [me]);
  const isSuperAdmin = perms.has('*');
  const can = useCallback((p) => hasAdminPermission(perms, p), [perms]);

  async function openUser360(userId) {
    setUser360Loading(true);
    try {
      const dossier = await adminApi.getUser360(userId, { redact: userRedact });
      setSelectedUser360(dossier);
    } catch (err) {
      flash(err?.message || 'Could not load user dossier', 'err');
    } finally {
      setUser360Loading(false);
    }
  }

  async function handleElevatePasskey() {
    setStepUpBusy(true);
    try {
      const s = await performPasskeyStepUp();
      setStepUpRem(Number(s?.ttlSec || 600));
      flash('Hardware Passkey step-up elevated for 10 minutes.', 'ok');
      const freshMe = await adminApi.getMe().catch(() => null);
      if (freshMe) setMe(freshMe);
      return true;
    } catch (err) {
      flash(err?.message || 'Passkey step-up cancelled or failed.', 'err');
      return false;
    } finally {
      setStepUpBusy(false);
    }
  }

  async function handleLockStepUp() {
    await adminApi.revokeStepUp();
    setStepUpRem(0);
    flash('Step-up elevation locked.', 'warn');
  }

  async function runAction(key, fn, okMsg) {
    setBusyKey(key);
    try {
      const res = await fn();
      if (okMsg) flash(typeof okMsg === 'function' ? okMsg(res) : okMsg, 'ok');
      await loadActiveTab();
      return res;
    } catch (err) {
      if (err?.status === 428 && err?.code === 'STEP_UP_REQUIRED') {
        flash(
          err?.payload?.hasPasskey
            ? 'Step-up required: tap "Elevate Passkey" in the top bar, then retry.'
            : 'Register a hardware Passkey on your account at spray.land first to run elevated RBAC actions.',
          'warn'
        );
      } else {
        flash(err?.message || 'Action failed', 'err');
      }
      return null;
    } finally {
      setBusyKey('');
    }
  }

  async function handleDevSignIn(e) {
    e.preventDefault();
    if (!devEmail.trim()) return;
    try {
      setAuthError('');
      const out = await adminApi.googleLogin({
        devProfile: { email: devEmail.trim(), name: 'Admin Operator' }
      });
      if (out?.token) {
        setAdminSessionToken(out.token);
        await loadSession();
      }
    } catch (err) {
      setAuthError(err?.message || 'Dev login failed');
    }
  }

  function handlePasteToken(e) {
    e.preventDefault();
    if (!tokenDraft.trim()) return;
    setAdminSessionToken(tokenDraft.trim());
    setTokenDraft('');
    loadSession();
  }

  function handleSignOut() {
    clearAdminStepUpToken();
    setAdminSessionToken('');
    setMe(null);
    setStepUpRem(0);
  }

  const filteredTables = useMemo(() => {
    const list = schemaData?.tables || [];
    const q = schemaQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.domain.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q))
    );
  }, [schemaData, schemaQuery]);

  const filteredSculptures = useMemo(() => {
    const q = scFilter.trim().toLowerCase();
    if (!q) return sculptures;
    return sculptures.filter(
      (s) =>
        String(s.title || '').toLowerCase().includes(q) ||
        String(s.parcelId || '').toLowerCase().includes(q) ||
        String(s.id || '').toLowerCase().includes(q) ||
        String(s.creatorName || '').toLowerCase().includes(q)
    );
  }, [sculptures, scFilter]);

  if (authLoading) {
    return (
      <div className="adm-auth-gate" data-testid="admin-loading">
        <div className="display" style={{ fontSize: 18 }}>
          SPRAY.LAND <span style={{ color: 'var(--accent)' }}>ADMIN</span>
        </div>
        <div style={{ color: 'var(--muted)' }}>Verifying Zero-Trust Access &amp; RBAC session…</div>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="adm-auth-gate" data-testid="admin-auth-gate">
        <div style={{ fontSize: 32 }}>🛡️</div>
        <div className="display" style={{ fontSize: 19 }}>
          SPRAY.LAND <span style={{ color: 'var(--accent)' }}>GOD MODE</span>
        </div>
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
          Isolated operator console (<code>admin.spray.land</code>). Protected by Cloudflare Access,
          fail-closed RBAC, and Passkey step-up authentication.
        </p>
        <div style={{ textAlign: 'left' }}>
          <AdminInfoBox sectionKey="authGate" compact />
        </div>
        {authError && (
          <div className="adm-banner err" role="alert" style={{ textAlign: 'left' }}>
            ⚠️ {authError}
          </div>
        )}
        {pubConfig?.googleClientId && (
          <div style={{ display: 'flex', justifyContent: 'center', margin: '6px 0' }}>
            <div ref={googleBtnRef} />
          </div>
        )}
        {pubConfig?.allowDevGoogleAuth && (
          <form onSubmit={handleDevSignIn} style={{ display: 'flex', gap: 8 }}>
            <input
              className="adm-input"
              style={{ flex: 1 }}
              type="email"
              placeholder="Dev admin email (in ADMIN_EMAILS)"
              value={devEmail}
              onChange={(e) => setDevEmail(e.target.value)}
            />
            <button type="submit" className="adm-btn primary">
              Dev Sign In
            </button>
          </form>
        )}
        <details style={{ textAlign: 'left', fontSize: 11.5, color: 'var(--muted)' }}>
          <summary style={{ cursor: 'pointer' }}>Have an existing session bearer token?</summary>
          <form onSubmit={handlePasteToken} style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input
              className="adm-input mono"
              style={{ flex: 1 }}
              type="password"
              name="admin-session-token"
              autoComplete="new-password"
              spellCheck={false}
              placeholder="Paste session JWT…"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
            />
            <button type="submit" className="adm-btn sm primary">
              Unlock
            </button>
          </form>
        </details>
        <a href="https://spray.land" className="adm-btn sm" style={{ alignSelf: 'center' }}>
          ← Return to spray.land
        </a>
      </div>
    );
  }

  return (
    <div className="adm-shell" data-testid="admin-portal-shell">
      <aside className="adm-sidebar">
        <div className="adm-brand">
          <span style={{ fontSize: 22 }}>🛡️</span>
          <div>
            <div className="adm-brand-title">SPRAY.LAND</div>
            <div className="adm-brand-sub">God Mode · Phase 1</div>
          </div>
        </div>
        <nav className="adm-nav" aria-label="Admin sections">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`admin-nav-${item.id}`}
              className={`adm-nav-btn ${tab === item.id ? 'is-active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
              {item.id === 'lands' && overview?.kpis?.pendingSignatures > 0 && (
                <span className="adm-nav-badge">{overview.kpis.pendingSignatures}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="adm-sidebar-foot">
          <div style={{ color: 'var(--text)', fontWeight: 600 }}>
            {me.user?.username ? `@${me.user.username}` : me.user?.email}
          </div>
          <div className="mono" style={{ fontSize: 10.5 }}>
            {me.rbac?.primaryRole || 'admin'} · {me.security?.accessMode}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <a className="adm-btn sm" href="https://spray.land" target="_blank" rel="noreferrer">
              App ↗
            </a>
            <a className="adm-btn sm" href="https://spray.land/status/" target="_blank" rel="noreferrer">
              Status ↗
            </a>
            <button type="button" className="adm-btn sm" onClick={handleSignOut}>
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <div className="adm-main">
        <header className="adm-topbar">
          <div className="adm-topbar-left">
            <button
              type="button"
              className="adm-cmd-trigger"
              data-testid="admin-cmd-trigger"
              onClick={() => setCmdOpen(true)}
            >
              <span>🔍 Jump to @user, GLAND-*, tab…</span>
              <span className="adm-kbd">Ctrl+K</span>
            </button>
            <span className={`adm-pill ${me.security?.cfAccessVerified ? 'teal' : 'gold'}`}>
              {me.security?.cfAccessVerified ? '● CF Access Verified' : '○ CF Access Pending Setup'}
            </span>
            <span className="adm-pill pink mono">{me.rbac?.primaryRole}</span>
          </div>
          <div className="adm-topbar-right">
            {stepUpRem > 0 ? (
              <button
                type="button"
                className="adm-btn sm primary mono"
                data-testid="admin-stepup-active-btn"
                onClick={handleLockStepUp}
                title="Click to lock elevated Passkey session early"
              >
                🔓 Elevated {fmtCountdown(stepUpRem)}
              </button>
            ) : (
              <button
                type="button"
                className="adm-btn sm gold"
                data-testid="admin-stepup-btn"
                disabled={stepUpBusy}
                onClick={handleElevatePasskey}
                title="Verify hardware Passkey for sensitive RBAC & export actions (10 min)"
              >
                {stepUpBusy ? 'Waiting for Passkey…' : '🔑 Elevate Passkey'}
              </button>
            )}
            <button
              type="button"
              className={`adm-btn sm ${showInfoBoxes ? 'primary' : ''}`}
              data-testid="admin-info-toggle-btn"
              aria-pressed={showInfoBoxes}
              onClick={toggleInfoBoxes}
              title="Show or hide section explanation info boxes across all admin tabs"
            >
              ℹ️ Info: {showInfoBoxes ? 'ON' : 'OFF'}
            </button>
            <select
              className="adm-select"
              aria-label="Auto-refresh interval"
              value={String(autoRefreshSec)}
              onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
            >
              <option value="10">Live 10s</option>
              <option value="30">Live 30s</option>
              <option value="0">Paused</option>
            </select>
            <button type="button" className="adm-btn sm" onClick={loadActiveTab}>
              ↻ Refresh
            </button>
          </div>
        </header>

        <main className="adm-content">
          {notice && (
            <div className={`adm-banner ${notice.tone}`} role="status" data-testid="admin-notice">
              <span>{notice.text}</span>
              <button
                type="button"
                className="adm-btn sm"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
              >
                ✕
              </button>
            </div>
          )}

          {/* 1. OVERVIEW & PULSE */}
          {tab === 'overview' && (
            <>
              {!me.security?.cfAccessVerified && (
                <div className="adm-banner warn">
                  <span>
                    <strong>Zero-Trust Perimeter Ready:</strong> Set{' '}
                    <code>CF_ACCESS_TEAM_DOMAIN</code> &amp; <code>CF_ACCESS_AUD</code> in Worker
                    secrets to enforce Cloudflare Access SSO at the edge and activate read-only{' '}
                    <code>POST /api/admin/mcp</code>. See <code>docs/ADMIN_PORTAL_SETUP.md</code>.
                  </span>
                </div>
              )}

              <AdminInfoBox
                sectionKey="overviewKpis"
                visible={showInfoBoxes}
                onOpenGuide={openGuideSection}
              />

              <div className="adm-kpi-grid" data-testid="admin-overview-kpis">
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--accent)' }}>
                  <span className="adm-kpi-label">Total Users</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.humanUsers)}</span>
                  <span className="adm-kpi-sub">
                    +{fmtNum(overview?.kpis?.newUsers24h)} (24h) · {fmtNum(overview?.kpis?.activeLogins24h)} active
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                  <span className="adm-kpi-label">3D Virtual Lands</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.totalLands)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.frozenLands)} frozen · {fmtNum(overview?.kpis?.totalPageViews)} views
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                  <span className="adm-kpi-label">Live 3D Artworks</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.totalSculptures)}</span>
                  <span className="adm-kpi-sub">
                    +{fmtNum(overview?.kpis?.newSculptures24h)} (24h) · {fmtNum(overview?.kpis?.hiddenSculptures)} hidden
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                  <span className="adm-kpi-label">Pending Queue</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.pendingSignatures)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.stalePendingSignatures)} expired · {fmtNum(overview?.kpis?.connectedPairings)} agents
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--danger)' }}>
                  <span className="adm-kpi-label">Abuse &amp; Mutes</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.activeMutes)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.activeAbuseStrikes)} actors w/ strikes
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--ok)' }}>
                  <span className="adm-kpi-label">Actions (24h)</span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.actions24h)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.d1TableCount)} D1 tables · {fmtNum(overview?.kpis?.auditEntries)} audit rows
                  </span>
                </div>
              </div>

              <div className="adm-grid-2">
                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">🔐 Security &amp; Infra Posture</h2>
                    <span className={`adm-pill ${overview?.posture?.auditChainOk ? 'teal' : 'danger'}`}>
                      {overview?.posture?.auditChainOk
                        ? `Audit Chain OK (${overview?.posture?.auditChainChecked})`
                        : 'Audit Check Pending'}
                    </span>
                  </div>
                  <AdminInfoBox
                    sectionKey="securityPosture"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: 12.5 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Hardcoded ADMIN_EMAILS fallback</span>
                      <span className="adm-pill teal">Removed (Fail Closed)</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Zero-Exposure Wallet/Key Denylist</span>
                      <span className="adm-pill teal">Active</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Cloudflare Access JWT Gate</span>
                      <span className={`adm-pill ${overview?.posture?.cfAccessConfigured ? 'teal' : 'gold'}`}>
                        {overview?.posture?.cfAccessConfigured ? 'Enforced' : 'Awaiting Secrets'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Read-Only Ops MCP (<code>/api/admin/mcp</code>)</span>
                      <span className={`adm-pill ${overview?.posture?.opsMcpConfigured ? 'teal' : 'gold'}`}>
                        {overview?.posture?.opsMcpConfigured ? '7 Tools Active' : 'Locked until Access set'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Cloudflare Basin (R2 Iceberg Lakehouse)</span>
                      <span className={`adm-pill ${overview?.posture?.basinConfigured ? 'teal' : 'blue'}`}>
                        {overview?.posture?.basinConfigured
                          ? `Streaming (${fmtNum(overview?.kpis?.unexportedBasinActions)} queued)`
                          : 'Hook Ready (Phase 4)'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Passkey-Enrolled Users</span>
                      <span className="mono">{fmtNum(overview?.kpis?.passkeyUsers)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Chain / Storage</span>
                      <span className="mono">
                        {overview?.posture?.chainNetwork} · {overview?.posture?.r2Enabled ? 'R2' : 'KV'}
                      </span>
                    </div>
                  </div>
                </section>

                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">📊 Top Actions (Last 24h)</h2>
                    <button type="button" className="adm-btn sm" onClick={() => setTab('actions')}>
                      Open Stream →
                    </button>
                  </div>
                  <AdminInfoBox
                    sectionKey="topActions"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  {(overview?.topActions24h || []).length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                      No new events logged yet since migration 0027. Logins, MCP calls, approvals,
                      and moderation actions will stream in here automatically.
                    </div>
                  ) : (
                    <div className="adm-table-wrap">
                      <table className="adm-table">
                        <thead>
                          <tr>
                            <th>Category</th>
                            <th>Action</th>
                            <th>24h Count</th>
                          </tr>
                        </thead>
                        <tbody>
                          {overview.topActions24h.map((a) => (
                            <tr key={`${a.category}:${a.action}`}>
                              <td><span className="adm-pill blue">{a.category}</span></td>
                              <td className="mono">{a.action}</td>
                              <td className="mono" style={{ fontWeight: 700 }}>{fmtNum(a.count)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>

              {overview?.clientTelemetry && (
                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">📱 AR Sensor &amp; Micro-Funnel Health (14d)</h2>
                    <span className="adm-pill teal mono">
                      {fmtNum(overview.clientTelemetry.totals?.totalSessions)} sessions
                    </span>
                  </div>
                  <AdminInfoBox
                    sectionKey="clientTelemetry"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <div className="adm-kpi-grid">
                    <div className="adm-kpi" style={{ '--kpi-color': 'var(--accent)' }}>
                      <span className="adm-kpi-label">Calib Started / Locked</span>
                      <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                        {fmtNum(overview.clientTelemetry.totals?.calibrationStarted)} /{' '}
                        {fmtNum(overview.clientTelemetry.totals?.calibrationLocked)}
                      </span>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                      <span className="adm-kpi-label">First Stroke / Minted</span>
                      <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                        {fmtNum(overview.clientTelemetry.totals?.firstStrokeSessions)} /{' '}
                        {fmtNum(overview.clientTelemetry.totals?.mintConfirmedSessions)}
                      </span>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                      <span className="adm-kpi-label">Help Friction Taps</span>
                      <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                        {fmtNum(overview.clientTelemetry.totals?.helpFrictionTaps)}
                      </span>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                      <span className="adm-kpi-label">Relayer Ops Today</span>
                      <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                        {fmtNum(overview.health?.relayerTodayOps)}
                      </span>
                    </div>
                  </div>
                </section>
              )}

              <section className="adm-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">🧾 Recent Admin Audit Log</h2>
                  <button type="button" className="adm-btn sm" onClick={() => setTab('access')}>
                    View Full Chain →
                  </button>
                </div>
                <AdminInfoBox
                  sectionKey="recentAudit"
                  visible={showInfoBoxes}
                  compact
                  onOpenGuide={openGuideSection}
                />
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Time (UTC)</th>
                        <th>Actor</th>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(overview?.recentAudit || []).map((e) => (
                        <tr key={e.id}>
                          <td className="mono">{e.seq}</td>
                          <td className="mono">{fmtTime(e.createdAt)}</td>
                          <td className="mono">{e.actorEmail || e.actorUserId}</td>
                          <td className="mono">{e.action}</td>
                          <td className="mono">{e.targetId || e.targetType || '—'}</td>
                          <td>{e.reason || '—'}</td>
                        </tr>
                      ))}
                      {(overview?.recentAudit || []).length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ color: 'var(--muted)' }}>
                            Audit chain is ready — actions will append here with SHA-256 linkage.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <AdminInfoBox
                sectionKey="roadmap"
                visible={showInfoBoxes}
                compact
                onOpenGuide={openGuideSection}
              />

              <div className="adm-kpi-grid">
                <div className="adm-kpi" style={{ '--kpi-color': '#9b5de5' }}>
                  <span className="adm-kpi-label">Next · Phase 2</span>
                  <strong style={{ fontSize: 13 }}>Feature Groups &amp; Flagship</strong>
                  <span className="adm-kpi-sub">D1 cohorts + edge A/B rollouts &amp; kill switches</span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#38bdf8' }}>
                  <span className="adm-kpi-label">Next · Phase 3</span>
                  <strong style={{ fontSize: 13 }}>Visual Query &amp; SQL Workbench</strong>
                  <span className="adm-kpi-sub">Guarded read-only SQL + async R2 Parquet exports</span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#00f5d4' }}>
                  <span className="adm-kpi-label">Next · Phase 4</span>
                  <strong style={{ fontSize: 13 }}>Live Watch &amp; Basin SQL</strong>
                  <span className="adm-kpi-sub">WebSocket presence + 3D ghost mirror + Iceberg</span>
                </div>
              </div>
            </>
          )}

          {/* 2. USERS 360° */}
          {tab === 'users' && (
            <section className="adm-card">
              <div className="adm-card-head">
                <h2 className="adm-card-title">
                  👤 Users 360° <span className="adm-pill mono">{fmtNum(usersData.total)}</span>
                </h2>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={userRedact || usersData.redacted}
                    disabled={!can('admin:users:read')}
                    onChange={(e) => setUserRedact(e.target.checked)}
                  />
                  Mask PII (screen-share safe)
                </label>
              </div>
              <AdminInfoBox
                sectionKey="usersDirectory"
                visible={showInfoBoxes}
                onOpenGuide={openGuideSection}
              />
              <div className="adm-toolbar">
                <input
                  className="adm-input"
                  style={{ minWidth: 260, flex: 1 }}
                  placeholder="Search @username, email, 0x wallet, or user id…"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                />
                {['all', 'humans', 'admins', 'agents', 'passkeys', 'muted'].map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`adm-btn sm ${userFilter === f ? 'primary' : ''}`}
                    onClick={() => setUserFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>User</th>
                      <th>Email</th>
                      <th>Roles</th>
                      <th>Lands / Art</th>
                      <th>Agents / Queue</th>
                      <th>Passkeys</th>
                      <th>Strikes</th>
                      <th>Last Login</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usersData.users.map((u) => (
                      <tr
                        key={u.id}
                        className="is-clickable"
                        data-testid={`admin-user-row-${u.id}`}
                        onClick={() => openUser360(u.id)}
                      >
                        <td className="mono">{u.userNumber || '—'}</td>
                        <td>
                          <strong>{u.displayName}</strong>
                          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                            {u.walletAddress}
                          </div>
                        </td>
                        <td className="mono">{u.email || '—'}</td>
                        <td>
                          {u.roles.length > 0 ? (
                            u.roles.map((r) => (
                              <span key={r} className="adm-pill pink mono" style={{ marginRight: 4 }}>
                                {r}
                              </span>
                            ))
                          ) : u.isAdmin ? (
                            <span className="adm-pill gold mono">legacy_admin</span>
                          ) : u.isAgent ? (
                            <span className="adm-pill blue">agent</span>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>user</span>
                          )}
                        </td>
                        <td className="mono">
                          {u.landsCount} / {u.sculpturesCount}
                        </td>
                        <td className="mono">
                          {u.activeAgentsCount} / {u.pendingSigCount}
                        </td>
                        <td className="mono">{u.passkeyCount > 0 ? `🔑 ${u.passkeyCount}` : '0'}</td>
                        <td>
                          {u.isMuted ? (
                            <span className="adm-pill danger">MUTED ({u.strikes})</span>
                          ) : u.strikes > 0 ? (
                            <span className="adm-pill gold">{u.strikes}</span>
                          ) : (
                            '0'
                          )}
                        </td>
                        <td className="mono">{fmtTime(u.lastLoginAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 3. LANDS, ART & QUEUE RESCUE */}
          {tab === 'lands' && (
            <section className="adm-card">
              <div className="adm-card-head">
                <div className="adm-subtabs">
                  {[
                    ['lands', '🗺️ Lands'],
                    ['queue', '🧯 Pending Queue Rescue'],
                    ['sculptures', '🗿 3D Art Moderation'],
                    ['abuse', '🚫 Abuse & Mutes']
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`adm-btn sm ${opsSubtab === id ? 'primary' : ''}`}
                      onClick={() => setOpsSubtab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {can('admin:media:offload') && (
                  <button
                    type="button"
                    className="adm-btn sm gold"
                    disabled={busyKey === 'offload'}
                    onClick={() =>
                      runAction(
                        'offload',
                        () => adminApi.offloadMediaBatch(25),
                        'R2 media offload & staged blob prune batch finished.'
                      )
                    }
                  >
                    {busyKey === 'offload' ? 'Offloading…' : '☁️ Run R2 Offload Batch'}
                  </button>
                )}
              </div>

              <AdminInfoBox
                sectionKey="landsOpsHeader"
                visible={showInfoBoxes}
                compact
                onOpenGuide={openGuideSection}
              />

              <input
                className="adm-input"
                placeholder="Optional audit reason for next freeze / hide / cancel / mute action…"
                value={reasonDraft}
                onChange={(e) => setReasonDraft(e.target.value)}
              />

              {opsSubtab === 'lands' && (
                <>
                  <AdminInfoBox
                    sectionKey="landsSubtab"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <div className="adm-toolbar">
                    <input
                      className="adm-input"
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder="Search GLAND-*, custom name, @owner, or geohash…"
                      value={landQuery}
                      onChange={(e) => setLandQuery(e.target.value)}
                    />
                    {['all', 'pending_queue', 'frozen', 'has_hidden'].map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`adm-btn sm ${landFilter === f ? 'primary' : ''}`}
                        onClick={() => setLandFilter(f)}
                      >
                        {f.replace('_', ' ')}
                      </button>
                    ))}
                  </div>
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Land</th>
                          <th>Owner</th>
                          <th>Art (Live/Hidden)</th>
                          <th>Pending</th>
                          <th>Views / IRL</th>
                          <th>State</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {landsData.lands.map((l) => (
                          <tr key={l.parcelId}>
                            <td>
                              <strong>{l.displayName}</strong>
                              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {l.parcelId} · {l.geohash}
                              </div>
                            </td>
                            <td className="mono">{l.ownerHandle}</td>
                            <td className="mono">
                              {l.liveSculptures} / {l.hiddenSculptures}
                            </td>
                            <td className="mono">
                              {l.pendingRequests > 0 ? (
                                <span className="adm-pill gold">{l.pendingRequests}</span>
                              ) : (
                                '0'
                              )}
                            </td>
                            <td className="mono">
                              {fmtNum(l.pageViews)} / {fmtNum(l.inPersonViews)}
                            </td>
                            <td>
                              {l.frozen ? (
                                <span className="adm-pill blue">FROZEN</span>
                              ) : (
                                <span className="adm-pill teal">OPEN</span>
                              )}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                {can('admin:lands:write') && (
                                  <>
                                    <button
                                      type="button"
                                      className="adm-btn sm"
                                      disabled={busyKey === `frz:${l.parcelId}`}
                                      onClick={() =>
                                        runAction(
                                          `frz:${l.parcelId}`,
                                          () =>
                                            adminApi.setLandFreeze(
                                              l.parcelId,
                                              !l.frozen,
                                              reasonDraft || (l.frozen ? 'Unfrozen in Admin Console' : 'Frozen in Admin Console')
                                            ),
                                          `${l.frozen ? 'Unfroze' : 'Froze'} ${l.parcelId}`
                                        )
                                      }
                                    >
                                      {l.frozen ? 'Unfreeze' : 'Freeze'}
                                    </button>
                                    <button
                                      type="button"
                                      className="adm-btn sm"
                                      disabled={busyKey === `og:${l.parcelId}`}
                                      onClick={() =>
                                        runAction(
                                          `og:${l.parcelId}`,
                                          () => adminApi.purgeLandOg(l.parcelId),
                                          `Purged OG cache for ${l.parcelId}`
                                        )
                                      }
                                    >
                                      Purge OG
                                    </button>
                                  </>
                                )}
                                <a
                                  className="adm-btn sm"
                                  href={`https://spray.land/?parcel=${encodeURIComponent(l.parcelId)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  Open ↗
                                </a>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {opsSubtab === 'queue' && (
                <>
                  <AdminInfoBox
                    sectionKey="queueSubtab"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <div className="adm-toolbar">
                    {['pending', 'cancelled', 'executed', 'rejected', 'all'].map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={`adm-btn sm ${queueStatus === st ? 'primary' : ''}`}
                        onClick={() => setQueueStatus(st)}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Action</th>
                          <th>Land / Owner</th>
                          <th>Agent</th>
                          <th>Flags</th>
                          <th>Created</th>
                          <th>Rescue</th>
                        </tr>
                      </thead>
                      <tbody>
                        {queueData.requests.map((r) => (
                          <tr key={r.id}>
                            <td>
                              <span className="mono">{r.action}</span>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                                {r.id.slice(0, 18)}…
                              </div>
                            </td>
                            <td>
                              <strong>{r.landName}</strong>
                              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {r.ownerHandle}
                              </div>
                            </td>
                            <td className="mono">{r.agentName || r.requestedBy}</td>
                            <td>
                              <span className={`adm-pill ${r.status === 'pending' ? 'gold' : 'teal'}`}>
                                {r.status}
                              </span>{' '}
                              {r.isExpired && <span className="adm-pill danger">EXPIRED</span>}{' '}
                              {r.missingTargetSculpture && (
                                <span className="adm-pill danger">TARGET MISSING</span>
                              )}
                            </td>
                            <td className="mono">{fmtTime(r.createdAt)}</td>
                            <td>
                              {r.status === 'pending' && can('admin:queue:rescue') ? (
                                <button
                                  type="button"
                                  className="adm-btn sm danger"
                                  disabled={busyKey === `q:${r.id}`}
                                  onClick={() =>
                                    runAction(
                                      `q:${r.id}`,
                                      () =>
                                        adminApi.cancelSignatureRequest(
                                          r.id,
                                          reasonDraft || 'Stuck pending request rescued via Admin Console'
                                        ),
                                      `Cancelled stuck request ${r.id.slice(0, 12)}… & cleared owner bell.`
                                    )
                                  }
                                >
                                  Cancel &amp; Clear Bell
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                        {queueData.requests.length === 0 && (
                          <tr>
                            <td colSpan={6} style={{ color: 'var(--muted)' }}>
                              No signature requests matching status &ldquo;{queueStatus}&rdquo;.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {opsSubtab === 'sculptures' && (
                <>
                  <AdminInfoBox
                    sectionKey="sculpturesSubtab"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <input
                    className="adm-input"
                    placeholder="Filter artworks by title, GLAND-*, UUID, or creator…"
                    value={scFilter}
                    onChange={(e) => setScFilter(e.target.value)}
                  />
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Title</th>
                          <th>Land</th>
                          <th>Creator</th>
                          <th>PoL</th>
                          <th>Status</th>
                          <th>Moderation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredSculptures.slice(0, 120).map((sc) => (
                          <tr key={sc.id}>
                            <td>
                              <strong>{sc.title}</strong>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                                {sc.id}
                              </div>
                            </td>
                            <td className="mono">{sc.parcelId}</td>
                            <td className="mono">{sc.creatorName}</td>
                            <td className="mono">{sc.polScore ?? '—'}</td>
                            <td>
                              {sc.hidden ? (
                                <span className="adm-pill danger">HIDDEN</span>
                              ) : (
                                <span className="adm-pill teal">LIVE</span>
                              )}
                            </td>
                            <td>
                              {can('admin:moderate') && (
                                <button
                                  type="button"
                                  className={`adm-btn sm ${sc.hidden ? 'primary' : 'danger'}`}
                                  disabled={busyKey === `sc:${sc.id}`}
                                  onClick={() =>
                                    runAction(
                                      `sc:${sc.id}`,
                                      () =>
                                        adminApi.setSculptureVisibility(
                                          sc.id,
                                          !sc.hidden,
                                          reasonDraft || 'Moderated via Admin Console'
                                        ),
                                      `${sc.hidden ? 'Unhid' : 'Hid'} "${sc.title}" & purged OG cache.`
                                    )
                                  }
                                >
                                  {sc.hidden ? 'Unhide' : 'Hide'}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {opsSubtab === 'abuse' && (
                <>
                  <AdminInfoBox
                    sectionKey="abuseSubtab"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  {abuseReport?.summary && (
                    <div className="adm-kpi-grid" data-testid="admin-abuse-summary-kpis">
                      <div className="adm-kpi" style={{ '--kpi-color': 'var(--accent)' }}>
                        <span className="adm-kpi-label">L1 Cooldown (3+)</span>
                        <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                          {fmtNum(abuseReport.summary.level1Count)}
                        </span>
                      </div>
                      <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                        <span className="adm-kpi-label">L2 Micro-PoW (15+)</span>
                        <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                          {fmtNum(abuseReport.summary.level2Count)}
                        </span>
                        <span className="adm-kpi-sub">
                          {fmtNum(abuseReport.summary.powSolved24h)} solved (24h)
                        </span>
                      </div>
                      <div className="adm-kpi" style={{ '--kpi-color': 'var(--danger)' }}>
                        <span className="adm-kpi-label">L3 Cooling Box (30+)</span>
                        <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                          {fmtNum(abuseReport.summary.level3Count)}
                        </span>
                      </div>
                      <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                        <span className="adm-kpi-label">Throttled / Ticker Muted</span>
                        <span className="adm-kpi-val" style={{ fontSize: 17 }}>
                          {fmtNum(abuseReport.summary.activeThrottledCount)} /{' '}
                          {fmtNum(abuseReport.summary.tickerSuppressedCount)}
                        </span>
                        <span className="adm-kpi-sub">
                          {fmtNum(abuseReport.summary.totalStrikes24h)} strike events (24h)
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Actor</th>
                          <th>Level / Strikes</th>
                          <th>Last Reason</th>
                          <th>Cooldown / Mute</th>
                          <th>Ticker</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(abuseReport?.actors || []).map((a) => {
                          const effStrikes = Number(
                            a.effectiveStrikes ?? a.storedStrikes ?? a.strikes ?? 0
                          );
                          const storedStrikes = Number(a.storedStrikes ?? effStrikes);
                          const level = Number(a.level ?? 0);
                          const levelTone =
                            level >= 3 ? 'danger' : level === 2 ? 'gold' : level === 1 ? 'teal' : '';
                          return (
                            <tr key={a.actorKey} data-testid={`admin-v2-abuse-row-${a.actorKey}`}>
                              <td className="mono">
                                <strong>{a.username ? `@${a.username}` : a.actorKey}</strong>
                                <div style={{ fontSize: 10, color: 'var(--muted)' }}>{a.actorKey}</div>
                              </td>
                              <td className="mono">
                                <span
                                  className={`adm-pill ${levelTone}`}
                                  data-testid={`admin-v2-abuse-level-${a.actorKey}`}
                                >
                                  L{level} · {effStrikes} strike{effStrikes === 1 ? '' : 's'}
                                </span>
                                {storedStrikes > effStrikes && (
                                  <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                                    decayed from {storedStrikes}
                                  </div>
                                )}
                              </td>
                              <td>
                                <span className="mono">{a.lastScope || 'api'}:</span>{' '}
                                {a.lastReason || '—'}
                              </td>
                              <td className="mono">
                                {Number(a.cooldownRemainingSec || 0) > 0 ? (
                                  <>
                                    <strong>{formatCooldownDuration(a.cooldownRemainingSec)}</strong>
                                    <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                                      {fmtTime(a.manualMuteUntil || a.cooldownUntil)}
                                    </div>
                                  </>
                                ) : (
                                  fmtTime(a.manualMuteUntil || a.cooldownUntil)
                                )}
                              </td>
                              <td>
                                {a.tickerSuppressed ? (
                                  <span className="adm-pill pink">Suppressed</span>
                                ) : (
                                  <span className="adm-pill teal">Visible</span>
                                )}
                              </td>
                              <td>
                                <div style={{ display: 'flex', gap: 5 }}>
                                  {can('admin:moderate:clear') && (
                                    <button
                                      type="button"
                                      className="adm-btn sm primary"
                                      data-testid={`admin-v2-abuse-clear-${a.actorKey}`}
                                      disabled={busyKey === `clr:${a.actorKey}`}
                                      onClick={() =>
                                        runAction(
                                          `clr:${a.actorKey}`,
                                          () =>
                                            adminApi.clearAbuseActor(
                                              a.actorKey,
                                              reasonDraft || 'Cleared via Admin Console'
                                            ),
                                          `Cleared strikes for ${a.actorKey}`
                                        )
                                      }
                                    >
                                      Clear
                                    </button>
                                  )}
                                  {can('admin:moderate') && (
                                    <button
                                      type="button"
                                      className="adm-btn sm danger"
                                      data-testid={`admin-v2-abuse-mute-${a.actorKey}`}
                                      disabled={busyKey === `mut:${a.actorKey}`}
                                      onClick={() =>
                                        runAction(
                                          `mut:${a.actorKey}`,
                                          () =>
                                            adminApi.muteAbuseActor(a.actorKey, {
                                              durationHours: 24,
                                              suppressTicker: true,
                                              addStrikes: 5,
                                              note: reasonDraft || 'Muted 24h via Admin Console'
                                            }),
                                          `Muted ${a.actorKey} for 24h`
                                        )
                                      }
                                    >
                                      Mute 24h
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {(abuseReport?.actors || []).length === 0 && (
                          <tr>
                            <td colSpan={6} style={{ color: 'var(--muted)' }}>
                              No active abuse strikes right now.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}

          {/* 4. AI AGENTS & OPS MCP */}
          {tab === 'agents' && (
            <>
              <section className="adm-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">🔌 Read-Only Ops MCP Server</h2>
                  <span className={`adm-pill ${me.runtime?.opsMcpConfigured ? 'teal' : 'gold'}`}>
                    {me.runtime?.opsMcpConfigured ? 'Active · Service Auth' : 'Disabled until CF Access set'}
                  </span>
                </div>
                <AdminInfoBox
                  sectionKey="opsMcp"
                  visible={showInfoBoxes}
                  onOpenGuide={openGuideSection}
                />
                <div className="adm-kpi-grid">
                  {(me.opsMcpTools || []).map((t) => (
                    <div key={t.name} className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                      <span className="mono" style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                        {t.name}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>{t.description}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="adm-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    🤖 Paired AI Agents (GLP-*){' '}
                    <span className="adm-pill mono">{fmtNum((agentsData.pairings || []).length)}</span>
                  </h2>
                  <input
                    className="adm-input"
                    placeholder="Filter agents, framework, @owner, or GLP-*…"
                    value={agentQuery}
                    onChange={(e) => setAgentQuery(e.target.value)}
                  />
                </div>
                <AdminInfoBox
                  sectionKey="pairedAgents"
                  visible={showInfoBoxes}
                  compact
                  onOpenGuide={openGuideSection}
                />
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Agent Name</th>
                        <th>Owner</th>
                        <th>Status</th>
                        <th>Last Active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(agentsData.pairings || []).map((p) => (
                        <tr key={p.code}>
                          <td className="mono">{p.code}</td>
                          <td>{p.agentName || '—'}</td>
                          <td className="mono">{p.ownerHandle}</td>
                          <td>
                            <span className={`adm-pill ${p.status === 'connected' ? 'teal' : 'gold'}`}>
                              {p.status}
                            </span>
                          </td>
                          <td className="mono">{fmtTime(p.lastActiveAt)}</td>
                        </tr>
                      ))}
                      {(agentsData.pairings || []).length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--muted)' }}>
                            No MCP pairings matched.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="adm-card" data-testid="admin-autonomous-stewards-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    🏛️ Autonomous EIP-191 Land Stewards{' '}
                    <span className="adm-pill mono">{fmtNum((agentsData.accounts || []).length)}</span>
                  </h2>
                  <span className="adm-pill blue">
                    Shares filter above
                  </span>
                </div>
                <AdminInfoBox
                  sectionKey="autonomousStewards"
                  visible={showInfoBoxes}
                  compact
                  onOpenGuide={openGuideSection}
                />
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>Steward</th>
                        <th>Framework</th>
                        <th>Wallet</th>
                        <th>Slots</th>
                        <th>Awakened</th>
                        <th>XP / Rep</th>
                        <th>Status</th>
                        <th>Last Seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(agentsData.accounts || []).map((acc) => (
                        <tr key={acc.agentId} data-testid={`admin-steward-row-${acc.agentId}`}>
                          <td>
                            <strong>{acc.name || 'Autonomous Steward'}</strong>
                            <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                              {acc.agentId}
                            </div>
                          </td>
                          <td>
                            <span className="adm-pill blue mono">{acc.framework || 'custom'}</span>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {acc.walletAddress || '—'}
                          </td>
                          <td className="mono">
                            {fmtNum(acc.usedSlots)} / {fmtNum(acc.maxSlots)}
                          </td>
                          <td className="mono">{fmtNum(acc.activatedLandsCount)}</td>
                          <td className="mono">
                            {fmtNum(acc.totalXp)} · {fmtNum(acc.reputationScore)}
                          </td>
                          <td>
                            <span
                              className={`adm-pill ${acc.status === 'active' ? 'teal' : 'gold'}`}
                            >
                              {acc.status || 'active'}
                            </span>
                          </td>
                          <td className="mono">{fmtTime(acc.lastSeenAt)}</td>
                        </tr>
                      ))}
                      {(agentsData.accounts || []).length === 0 && (
                        <tr>
                          <td colSpan={8} style={{ color: 'var(--muted)' }}>
                            No autonomous steward accounts matched.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {/* 5. ACTION STREAM */}
          {tab === 'actions' && (
            <section className="adm-card">
              <div className="adm-card-head">
                <h2 className="adm-card-title">
                  📡 Unified User &amp; Agent Action Stream{' '}
                  <span className="adm-pill mono">{fmtNum(actionsData.total)}</span>
                </h2>
                <div className="adm-toolbar">
                  {can('admin:media:offload') && me.runtime?.basinConfigured && (
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      disabled={busyKey === 'basin'}
                      onClick={() =>
                        runAction(
                          'basin',
                          () => adminApi.flushBasin(),
                          (r) => `Flushed ${r?.exported || 0} events to Cloudflare Basin pipeline.`
                        )
                      }
                    >
                      🌊 Flush to Basin
                    </button>
                  )}
                  <button
                    type="button"
                    className="adm-btn sm"
                    onClick={() =>
                      adminApi
                        .exportActionsCsv({
                          category: actCategory,
                          action: actSearch,
                          status: actStatus,
                          parcelId: actParcel,
                          sinceHours: actHours
                        })
                        .then(() => flash('Exported formula-safe CSV (logged in audit trail).'))
                        .catch((e) => flash(e.message, 'err'))
                    }
                  >
                    ⬇ Export CSV
                  </button>
                </div>
              </div>
              <AdminInfoBox
                sectionKey="actionStream"
                visible={showInfoBoxes}
                onOpenGuide={openGuideSection}
              />
              <div className="adm-toolbar">
                <select
                  className="adm-select"
                  value={actCategory}
                  onChange={(e) => setActCategory(e.target.value)}
                >
                  <option value="">All categories</option>
                  <option value="auth">auth</option>
                  <option value="mcp">mcp</option>
                  <option value="approval">approval</option>
                  <option value="land">land</option>
                  <option value="sculpture">sculpture</option>
                  <option value="moderation">moderation</option>
                </select>
                <input
                  className="adm-input"
                  placeholder="Action substring…"
                  value={actSearch}
                  onChange={(e) => setActSearch(e.target.value)}
                />
                <input
                  className="adm-input mono"
                  placeholder="GLAND-*"
                  value={actParcel}
                  onChange={(e) => setActParcel(e.target.value)}
                />
                <select
                  className="adm-select"
                  value={actStatus}
                  onChange={(e) => setActStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  <option value="ok">ok</option>
                  <option value="error">error</option>
                  <option value="blocked">blocked</option>
                </select>
                <select
                  className="adm-select"
                  value={actHours}
                  onChange={(e) => setActHours(e.target.value)}
                >
                  <option value="1">Last 1h</option>
                  <option value="24">Last 24h</option>
                  <option value="168">Last 7d</option>
                  <option value="720">Last 30d</option>
                  <option value="0">All retained</option>
                </select>
              </div>
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Time (UTC)</th>
                      <th>Category</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Land</th>
                      <th>Edge</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {actionsData.events.map((ev) => (
                      <React.Fragment key={ev.id}>
                        <tr
                          className="is-clickable"
                          onClick={() =>
                            setExpandedActionId((cur) => (cur === ev.id ? '' : ev.id))
                          }
                        >
                          <td className="mono">{fmtTime(ev.createdAt)}</td>
                          <td><span className="adm-pill blue">{ev.category}</span></td>
                          <td className="mono">{ev.action}</td>
                          <td className="mono">{ev.actorLabel || ev.userId || ev.agentId || '—'}</td>
                          <td className="mono">{ev.parcelId || '—'}</td>
                          <td className="mono">{[ev.country, ev.cfColo].filter(Boolean).join('/') || '—'}</td>
                          <td>
                            <span className={`adm-pill ${ev.status === 'ok' ? 'teal' : 'danger'}`}>
                              {ev.status}
                            </span>
                          </td>
                        </tr>
                        {expandedActionId === ev.id && (
                          <tr>
                            <td colSpan={7}>
                              <pre className="adm-code">{JSON.stringify(ev, null, 2)}</pre>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                    {actionsData.events.length === 0 && (
                      <tr>
                        <td colSpan={7} style={{ color: 'var(--muted)' }}>
                          No user/agent action events match the current filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 6. SCHEMA INVENTORY & VAULT */}
          {tab === 'schema' && (
            <section className="adm-card">
              <div className="adm-card-head">
                <h2 className="adm-card-title">
                  🗄️ D1 Schema Vault{' '}
                  {schemaData && (
                    <>
                      <span className="adm-pill teal mono">{schemaData.totalTables} tables</span>
                      <span className="adm-pill danger mono">
                        🔒 {schemaData.totalProtectedColumns} secret columns blocked
                      </span>
                    </>
                  )}
                </h2>
                <input
                  className="adm-input"
                  placeholder="Search table, domain, or column…"
                  value={schemaQuery}
                  onChange={(e) => setSchemaQuery(e.target.value)}
                />
              </div>
              <AdminInfoBox
                sectionKey="schemaVault"
                visible={showInfoBoxes}
                onOpenGuide={openGuideSection}
              />
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Table</th>
                      <th>Domain</th>
                      <th>Rows</th>
                      <th>Cols</th>
                      <th>Protected Columns</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTables.map((t) => (
                      <React.Fragment key={t.name}>
                        <tr
                          className="is-clickable"
                          onClick={() =>
                            setSelectedTable((cur) => (cur === t.name ? null : t.name))
                          }
                        >
                          <td className="mono" style={{ fontWeight: 600 }}>{t.name}</td>
                          <td><span className="adm-pill blue">{t.domain}</span></td>
                          <td className="mono">{fmtNum(t.rowCount)}</td>
                          <td className="mono">{t.columnCount}</td>
                          <td>
                            {t.protectedColumns.length > 0 ? (
                              t.protectedColumns.map((pc) => (
                                <span
                                  key={pc}
                                  className="adm-pill danger mono"
                                  style={{ marginRight: 4 }}
                                >
                                  🔒 {pc}
                                </span>
                              ))
                            ) : (
                              <span style={{ color: 'var(--muted)' }}>—</span>
                            )}
                          </td>
                        </tr>
                        {selectedTable === t.name && (
                          <tr>
                            <td colSpan={5}>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {t.columns.map((c) => (
                                  <span
                                    key={c.name}
                                    className={`adm-pill mono ${c.protected ? 'danger' : c.pk ? 'teal' : ''}`}
                                  >
                                    {c.protected ? '🔒 ' : c.pk ? '🔑 ' : ''}
                                    {c.name}: {c.type}
                                  </span>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 7. ACCESS, RBAC & AUDIT LOG */}
          {tab === 'access' && (
            <>
              <div className="adm-grid-2">
                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">👥 RBAC Role Assignments</h2>
                    <span className="adm-pill gold">Requires Passkey Step-Up</span>
                  </div>
                  <AdminInfoBox
                    sectionKey="rbacAssignments"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  {isSuperAdmin && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const ok = await runAction(
                          'grant-role',
                          () =>
                            adminApi.grantRole({
                              targetIdentifier: grantIdent,
                              roleSlug: grantRoleSlug,
                              reason: grantReason,
                              expiresInHours: Number(grantHours || 0)
                            }),
                          `Granted ${grantRoleSlug} to ${grantIdent}`
                        );
                        if (ok) {
                          setGrantIdent('');
                          setGrantReason('');
                        }
                      }}
                      style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}
                    >
                      <input
                        className="adm-input"
                        required
                        placeholder="@username, email, or userId"
                        value={grantIdent}
                        onChange={(e) => setGrantIdent(e.target.value)}
                      />
                      <select
                        className="adm-select"
                        value={grantRoleSlug}
                        onChange={(e) => setGrantRoleSlug(e.target.value)}
                      >
                        {(rbacData.roles || []).map((r) => (
                          <option key={r.slug} value={r.slug}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                      <input
                        className="adm-input"
                        required
                        placeholder="Mandatory reason (e.g. Q4 QA cohort)"
                        value={grantReason}
                        onChange={(e) => setGrantReason(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: 6 }}>
                        <select
                          className="adm-select"
                          style={{ flex: 1 }}
                          value={grantHours}
                          onChange={(e) => setGrantHours(e.target.value)}
                        >
                          <option value="0">Permanent</option>
                          <option value="4">JIT 4 hours</option>
                          <option value="24">JIT 24 hours</option>
                          <option value="168">JIT 7 days</option>
                          <option value="720">JIT 30 days</option>
                        </select>
                        <button
                          type="submit"
                          className="adm-btn primary"
                          disabled={busyKey === 'grant-role'}
                        >
                          Grant
                        </button>
                      </div>
                    </form>
                  )}
                  {isSuperAdmin && (
                    <input
                      className="adm-input"
                      data-testid="admin-rbac-revoke-reason"
                      placeholder="Optional audit reason for next role revoke (e.g. rotated off on-call)…"
                      value={rbacRevokeReason}
                      onChange={(e) => setRbacRevokeReason(e.target.value)}
                    />
                  )}
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>User</th>
                          <th>Role</th>
                          <th>Status / Expiry</th>
                          <th>Granted By</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {rbacData.assignments.map((a) => (
                          <tr key={a.id}>
                            <td className="mono">
                              {a.username ? `@${a.username}` : a.email || a.userId}
                            </td>
                            <td><span className="adm-pill pink mono">{a.roleSlug}</span></td>
                            <td className="mono">
                              <span
                                className={`adm-pill ${
                                  a.status === 'active'
                                    ? 'teal'
                                    : a.status === 'expired'
                                      ? 'gold'
                                      : 'danger'
                                }`}
                              >
                                {a.status}
                              </span>
                              {a.expiresAt ? ` · ${fmtTime(a.expiresAt)}` : ''}
                            </td>
                            <td className="mono">{a.grantedBy}</td>
                            <td>
                              {isSuperAdmin && a.status === 'active' && (
                                <button
                                  type="button"
                                  className="adm-btn sm danger"
                                  onClick={async () => {
                                    const ok = await runAction(
                                      `rev:${a.id}`,
                                      () =>
                                        adminApi.revokeRole({
                                          assignmentId: a.id,
                                          reason:
                                            rbacRevokeReason.trim() || 'Revoked in Admin Console'
                                        }),
                                      `Revoked ${a.roleSlug}`
                                    );
                                    if (ok) setRbacRevokeReason('');
                                  }}
                                >
                                  Revoke
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">📋 Least-Privilege Role Matrix</h2>
                  </div>
                  <AdminInfoBox
                    sectionKey="roleMatrix"
                    visible={showInfoBoxes}
                    compact
                    onOpenGuide={openGuideSection}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {(rbacData.roles || []).map((r) => (
                      <div
                        key={r.slug}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          background: 'rgba(5,10,20,0.6)'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <strong>{r.label}</strong>
                          <span className="mono" style={{ fontSize: 10.5, color: 'var(--accent)' }}>
                            {r.slug}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                          {r.description}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              <section className="adm-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    ⛓️ Tamper-Evident Audit Log{' '}
                    <span className="adm-pill mono">{fmtNum(auditData.total)}</span>
                  </h2>
                  <div className="adm-toolbar">
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      data-testid="admin-verify-chain-btn"
                      onClick={async () => {
                        const res = await adminApi.verifyAuditChain(500).catch((e) => {
                          flash(e.message, 'err');
                          return null;
                        });
                        if (res?.integrity) {
                          setChainResult(res.integrity);
                          flash(
                            res.integrity.ok
                              ? `SHA-256 chain verified intact across ${res.integrity.checked} entries.`
                              : `Chain integrity failure at seq #${res.integrity.brokenAtSeq}: ${res.integrity.brokenReason}`,
                            res.integrity.ok ? 'ok' : 'err'
                          );
                        }
                      }}
                    >
                      ✓ Verify Hash Chain
                    </button>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() =>
                        adminApi
                          .exportAuditCsv({ action: auditActionFilter, actor: auditActorFilter })
                          .catch((e) => flash(e.message, 'err'))
                      }
                    >
                      ⬇ Export CSV
                    </button>
                  </div>
                </div>
                <AdminInfoBox
                  sectionKey="auditLog"
                  visible={showInfoBoxes}
                  onOpenGuide={openGuideSection}
                />
                {chainResult && (
                  <div className={`adm-banner ${chainResult.ok ? 'ok' : 'err'}`}>
                    <span className="mono">
                      {chainResult.ok
                        ? `INTACT · seq #${chainResult.firstSeq}–#${chainResult.lastSeq} (${chainResult.checked} checked) · tip=${String(chainResult.latestHash).slice(0, 16)}…`
                        : `BROKEN @ seq #${chainResult.brokenAtSeq} (${chainResult.brokenReason})`}
                    </span>
                  </div>
                )}
                <div className="adm-toolbar">
                  <input
                    className="adm-input"
                    placeholder="Filter action (e.g. rbac:, ops_mcp:, moderation:)…"
                    value={auditActionFilter}
                    onChange={(e) => setAuditActionFilter(e.target.value)}
                  />
                  <input
                    className="adm-input"
                    placeholder="Filter actor email or id…"
                    value={auditActorFilter}
                    onChange={(e) => setAuditActorFilter(e.target.value)}
                  />
                </div>
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>UTC</th>
                        <th>Actor / Mode</th>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Reason</th>
                        <th>Hash Tip</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditData.entries.map((e) => (
                        <tr key={e.id}>
                          <td className="mono">{e.seq}</td>
                          <td className="mono">{fmtTime(e.createdAt)}</td>
                          <td className="mono">
                            {e.actorEmail || e.actorUserId}
                            <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                              {e.actorRole} · {e.accessMode}
                              {e.stepUpId ? ' · 🔑 step-up' : ''}
                            </div>
                          </td>
                          <td className="mono">{e.action}</td>
                          <td className="mono">{e.targetId || e.targetType || '—'}</td>
                          <td>{e.reason || '—'}</td>
                          <td className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                            {String(e.entryHash).slice(0, 12)}…
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {/* 8. INTERACTIVE OPERATOR GUIDE */}
          {tab === 'guide' && (
            <AdminGuideTab
              me={me}
              stepUpRem={stepUpRem}
              showInfoBoxes={showInfoBoxes}
              onToggleInfoBoxes={toggleInfoBoxes}
              focusSection={guideFocusSection}
              onJumpToTab={(nextTab) => {
                setGuideFocusSection('');
                setTab(nextTab);
              }}
            />
          )}
        </main>
      </div>

      {/* Responsive Mobile Emergency Bottom Nav */}
      <nav className="adm-mobile-nav" aria-label="Mobile admin navigation">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={tab === item.id ? 'is-active' : ''}
            onClick={() => setTab(item.id)}
          >
            {item.icon} {item.label.split(' ')[0]}
          </button>
        ))}
      </nav>

      {/* User 360° Slide-Over Drawer */}
      {(selectedUser360 || user360Loading) && (
        <div
          className="adm-drawer-backdrop"
          onClick={() => setSelectedUser360(null)}
          role="dialog"
          aria-modal="true"
          aria-label="User 360 detail drawer"
        >
          <div className="adm-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="adm-card-head">
              <div>
                <h2 className="adm-card-title" style={{ fontSize: 16 }}>
                  {user360Loading ? 'Loading dossier…' : selectedUser360?.user?.displayName}
                </h2>
                {selectedUser360 && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {selectedUser360.user.email} · #{selectedUser360.user.userNumber} ·{' '}
                    {selectedUser360.user.id}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="adm-btn sm"
                onClick={() => setSelectedUser360(null)}
              >
                ✕ Close
              </button>
            </div>
            {selectedUser360 && (
              <>
                <AdminInfoBox
                  sectionKey="user360Drawer"
                  visible={showInfoBoxes}
                  compact
                  onOpenGuide={(sec) => {
                    setSelectedUser360(null);
                    openGuideSection(sec);
                  }}
                />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="adm-pill mono">Wallet: {selectedUser360.user.walletAddress}</span>
                  <span className="adm-pill teal mono">
                    🔑 {selectedUser360.passkeys.length} Passkey(s)
                  </span>
                  {selectedUser360.rbac.roles.map((r) => (
                    <span key={r} className="adm-pill pink mono">{r}</span>
                  ))}
                  {can('admin:moderate') && (
                    <button
                      type="button"
                      className="adm-btn sm danger"
                      onClick={() =>
                        runAction(
                          `dmute:${selectedUser360.user.id}`,
                          () =>
                            adminApi.muteAbuseActor(`user:${selectedUser360.user.id}`, {
                              durationHours: 24,
                              suppressTicker: true,
                              addStrikes: 5,
                              note: 'Muted from User 360 drawer'
                            }),
                          `Muted ${selectedUser360.user.displayName} for 24h`
                        ).then(() => openUser360(selectedUser360.user.id))
                      }
                    >
                      Mute 24h
                    </button>
                  )}
                  {can('admin:moderate:clear') && selectedUser360.abuseStrikes.length > 0 && (
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      onClick={() =>
                        runAction(
                          `dclr:${selectedUser360.user.id}`,
                          () =>
                            adminApi.clearAbuseActor(
                              selectedUser360.abuseStrikes[0].actor_key,
                              'Cleared from User 360 drawer'
                            ),
                          `Cleared strikes for ${selectedUser360.user.displayName}`
                        ).then(() => openUser360(selectedUser360.user.id))
                      }
                    >
                      Clear Strikes
                    </button>
                  )}
                </div>

                <div className="adm-kpi-grid">
                  <div className="adm-kpi">
                    <span className="adm-kpi-label">Lands</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {selectedUser360.lands.length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                    <span className="adm-kpi-label">Artworks</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {selectedUser360.sculptures.length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                    <span className="adm-kpi-label">AI Pairings</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {selectedUser360.pairings.length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                    <span className="adm-kpi-label">Tried Features</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {selectedUser360.triedFeatures.length}
                    </span>
                  </div>
                </div>

                <div className="adm-card">
                  <h3 className="adm-card-title">🗺️ Owned Lands ({selectedUser360.lands.length})</h3>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {selectedUser360.lands.map((l) => (
                      <a
                        key={l.parcelId}
                        className="adm-btn sm"
                        href={`https://spray.land/?parcel=${encodeURIComponent(l.parcelId)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {l.name} ({l.sculptureCount}) ↗
                      </a>
                    ))}
                    {selectedUser360.lands.length === 0 && (
                      <span style={{ color: 'var(--muted)', fontSize: 12 }}>None</span>
                    )}
                  </div>
                </div>

                <div className="adm-card">
                  <h3 className="adm-card-title">
                    📡 Recent Actions ({selectedUser360.recentActions.length})
                  </h3>
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>UTC</th>
                          <th>Action</th>
                          <th>Land</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedUser360.recentActions.slice(0, 25).map((a) => (
                          <tr key={a.id}>
                            <td className="mono">{fmtTime(a.createdAt)}</td>
                            <td className="mono">{a.action}</td>
                            <td className="mono">{a.parcelId || '—'}</td>
                            <td>
                              <span className={`adm-pill ${a.status === 'ok' ? 'teal' : 'danger'}`}>
                                {a.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {selectedUser360.recentActions.length === 0 && (
                          <tr>
                            <td colSpan={4} style={{ color: 'var(--muted)' }}>
                              No recorded action events yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Ctrl+K Global Command Palette */}
      {cmdOpen && (
        <div
          className="adm-modal-backdrop"
          onClick={() => setCmdOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Admin command palette"
        >
          <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              className="adm-input"
              placeholder="Jump to tab, @username, email, or GLAND-*…"
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {NAV_ITEMS.filter(
                (n) => !cmdQuery.trim() || n.label.toLowerCase().includes(cmdQuery.toLowerCase())
              ).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="adm-nav-btn"
                  onClick={() => {
                    setTab(n.id);
                    setCmdOpen(false);
                    setCmdQuery('');
                  }}
                >
                  <span>{n.icon}</span>
                  <span>{n.label}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--muted)' }}>
                    Tab
                  </span>
                </button>
              ))}
              {cmdResults.users.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className="adm-nav-btn"
                  onClick={() => {
                    setCmdOpen(false);
                    setCmdQuery('');
                    setTab('users');
                    openUser360(u.id);
                  }}
                >
                  <span>👤</span>
                  <span>{u.displayName}</span>
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
                    {u.email}
                  </span>
                </button>
              ))}
              {cmdResults.lands.map((l) => (
                <button
                  key={l.parcelId}
                  type="button"
                  className="adm-nav-btn"
                  onClick={() => {
                    setCmdOpen(false);
                    setCmdQuery('');
                    setTab('lands');
                    setOpsSubtab('lands');
                    setLandQuery(l.parcelId);
                  }}
                >
                  <span>🗺️</span>
                  <span>{l.displayName}</span>
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
                    {l.parcelId}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
