import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decodeCoarseGeohash6 } from '../utils/clientTelemetry.js';
import CalibrationSampleCard from './CalibrationSampleCard.jsx';
import {
  adminApi,
  clearAdminStepUpToken,
  getAdminSessionToken,
  performPasskeyStepUp,
  setAdminSessionToken
} from './adminApi.js';

const NAV_ITEMS = [
  { id: 'overview', icon: '⚡', label: 'Overview & Pulse' },
  { id: 'users', icon: '👤', label: 'Users 360°' },
  { id: 'lands', icon: '🗺️', label: 'Lands & Moderation' },
  { id: 'calibration', icon: '🎯', label: 'AR Calibration' },
  { id: 'agents', icon: '🤖', label: 'AI Agents & MCP' },
  { id: 'actions', icon: '📡', label: 'Action Stream' },
  { id: 'schema', icon: '🗄️', label: 'Schema Vault' },
  { id: 'access', icon: '🔐', label: 'RBAC & Audit Log' }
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

  const [tab, setTab] = useState(() => {
    try {
      const qs = new URLSearchParams(window.location.search).get('tab');
      if (qs && NAV_ITEMS.some((i) => i.id === qs)) return qs;
    } catch {
      // ignore
    }
    return 'overview';
  });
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
  const [selectedLandContribs, setSelectedLandContribs] = useState(null);
  const [landContribLoading, setLandContribLoading] = useState(false);
  const [adminContribQuery, setAdminContribQuery] = useState('');
  const [adminContribMatches, setAdminContribMatches] = useState([]);
  const [adminContribSearchBusy, setAdminContribSearchBusy] = useState(false);
  const [adminContribFeedback, setAdminContribFeedback] = useState(null);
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
  const [auditData, setAuditData] = useState({ total: 0, entries: [] });
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditActorFilter, setAuditActorFilter] = useState('');
  const [chainResult, setChainResult] = useState(null);

  const [calData, setCalData] = useState({ total: 0, summary: null, locations: [] });
  const [calQuery, setCalQuery] = useState('');
  const [calFilter, setCalFilter] = useState('all');
  const [calSort, setCalSort] = useState('recent');
  const [selectedCalLoc, setSelectedCalLoc] = useState(null);
  const [calLocLoading, setCalLocLoading] = useState(false);
  const [confirmResetCalKey, setConfirmResetCalKey] = useState('');
  const [resettingCalBaseline, setResettingCalBaseline] = useState(false);

  const [busyKey, setBusyKey] = useState('');
  const googleBtnRef = useRef(null);

  const flash = useCallback((text, tone = 'ok') => {
    setNotice({ text, tone });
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
        setSelectedLandContribs(null);
        setSelectedCalLoc(null);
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
      } else if (tab === 'calibration') {
        setCalData(
          await adminApi.listCalibrationLocations({
            q: calQuery,
            filter: calFilter,
            sort: calSort,
            limit: 80
          })
        );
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
    calQuery,
    calFilter,
    calSort,
    flash
  ]);

  const openCalibrationLocation = useCallback(
    async (locationKey) => {
      if (!locationKey) return;
      setCalLocLoading(true);
      setSelectedCalLoc(null);
      try {
        const detail = await adminApi.getCalibrationLocationDetail(locationKey);
        setSelectedCalLoc(detail);
      } catch (err) {
        flash(err?.message || 'Could not load location calibration details', 'err');
      } finally {
        setCalLocLoading(false);
      }
    },
    [flash]
  );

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
  const can = useCallback((p) => perms.has('*') || perms.has(p), [perms]);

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

  async function openLandContributorsDrawer(land) {
    if (!land?.parcelId) return;
    setLandContribLoading(true);
    setAdminContribQuery('');
    setAdminContribMatches([]);
    setAdminContribFeedback(null);
    try {
      const res = await adminApi.listLandContributors(land.parcelId);
      setSelectedLandContribs({
        parcelId: res.parcelId || land.parcelId,
        landName: res.landName || land.displayName || land.parcelId,
        ownerSub: land.ownerSub || '',
        ownerHandle: land.ownerHandle || '',
        contributors: Array.isArray(res.contributors) ? res.contributors : [],
        eligibleVisitors: Array.isArray(res.eligibleVisitors) ? res.eligibleVisitors : []
      });
    } catch (err) {
      flash(err?.message || 'Could not load land contributors', 'err');
    } finally {
      setLandContribLoading(false);
    }
  }

  // Debounced account search inside the Admin Land Contributors drawer
  useEffect(() => {
    if (!selectedLandContribs?.parcelId) return undefined;
    const q = adminContribQuery.trim().replace(/^@+/, '');
    if (q.length < 1) {
      setAdminContribMatches([]);
      setAdminContribSearchBusy(false);
      return undefined;
    }
    let cancelled = false;
    setAdminContribSearchBusy(true);
    const timer = setTimeout(async () => {
      try {
        const res = await adminApi.searchUsers({ q, limit: 8, redact: true });
        if (cancelled) return;
        setAdminContribMatches(Array.isArray(res?.users) ? res.users : []);
      } catch {
        if (!cancelled) setAdminContribMatches([]);
      } finally {
        if (!cancelled) setAdminContribSearchBusy(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedLandContribs?.parcelId, adminContribQuery]);

  async function handleAdminAddContributor(payload) {
    if (!selectedLandContribs?.parcelId) return;
    setBusyKey(`adm-contrib-add:${selectedLandContribs.parcelId}`);
    setAdminContribFeedback(null);
    try {
      const res = await adminApi.addLandContributor(selectedLandContribs.parcelId, {
        ...payload,
        reason: reasonDraft || 'Added contributor via Admin Console'
      });
      setSelectedLandContribs((prev) =>
        prev
          ? {
              ...prev,
              landName: res.landName || prev.landName,
              contributors: Array.isArray(res.contributors) ? res.contributors : prev.contributors,
              eligibleVisitors: Array.isArray(res.eligibleVisitors)
                ? res.eligibleVisitors
                : prev.eligibleVisitors
            }
          : prev
      );
      setAdminContribQuery('');
      setAdminContribMatches([]);
      const msg =
        res?.message ||
        `Added ${res?.contributor?.name || 'account'} as Contributor on "${selectedLandContribs.landName}".`;
      setAdminContribFeedback({
        tone: res?.alreadyContributor ? 'warn' : 'ok',
        text: msg
      });
      flash(msg, res?.alreadyContributor ? 'warn' : 'ok');
      await loadActiveTab();
    } catch (err) {
      const msg = err?.message || 'Could not add contributor';
      setAdminContribFeedback({ tone: 'err', text: msg });
      flash(msg, 'err');
    } finally {
      setBusyKey('');
    }
  }

  async function handleAdminRemoveContributor(contributorSub) {
    if (!selectedLandContribs?.parcelId) return;
    setBusyKey(`adm-contrib-rm:${contributorSub}`);
    setAdminContribFeedback(null);
    try {
      const res = await adminApi.removeLandContributor(
        selectedLandContribs.parcelId,
        contributorSub,
        reasonDraft || 'Removed contributor via Admin Console'
      );
      setSelectedLandContribs((prev) =>
        prev
          ? {
              ...prev,
              contributors: Array.isArray(res.contributors) ? res.contributors : prev.contributors,
              eligibleVisitors: Array.isArray(res.eligibleVisitors)
                ? res.eligibleVisitors
                : prev.eligibleVisitors
            }
          : prev
      );
      const msg = res?.message || 'Removed contributor.';
      setAdminContribFeedback({ tone: 'ok', text: msg });
      flash(msg, 'ok');
      await loadActiveTab();
    } catch (err) {
      const msg = err?.message || 'Could not remove contributor';
      setAdminContribFeedback({ tone: 'err', text: msg });
      flash(msg, 'err');
    } finally {
      setBusyKey('');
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
                  {overview.clientTelemetry.drift && (
                    <div
                      data-testid="admin-portal-drift-telemetry-section"
                      style={{
                        marginTop: 12,
                        padding: 10,
                        borderRadius: 10,
                        background: 'rgba(245, 158, 11, 0.08)',
                        border: '1px solid rgba(251, 191, 36, 0.28)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        fontSize: 12
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <strong style={{ color: '#fde68a' }}>🧭 AR Tracking Interference &amp; Drift</strong>
                        <span className="adm-pill mono" style={{ background: 'rgba(251, 191, 36, 0.16)', color: '#fde68a' }}>
                          {fmtNum(overview.clientTelemetry.drift.events)} events ·{' '}
                          {fmtNum(overview.clientTelemetry.drift.affectedSessions)} sessions
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <span className="adm-pill mono">Compass: {fmtNum(overview.clientTelemetry.drift.byKind?.compass)}</span>
                        <span className="adm-pill mono">GPS: {fmtNum(overview.clientTelemetry.drift.byKind?.gps)}</span>
                        <span className="adm-pill mono">Combined: {fmtNum(overview.clientTelemetry.drift.byKind?.combined)}</span>
                        <span className="adm-pill teal mono">
                          Recoil Blocked: {fmtNum(overview.clientTelemetry.drift.recoilRejectedTotal)}
                        </span>
                      </div>
                      {overview.clientTelemetry.drift.hotspots?.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <span style={{ color: 'var(--muted)' }}>Hotspots (~100m, click to open map):</span>
                          {overview.clientTelemetry.drift.hotspots.slice(0, 6).map((spot) => {
                            const decoded = decodeCoarseGeohash6(spot.geohash6);
                            if (!decoded) {
                              return (
                                <span key={spot.geohash6} className="adm-pill mono">
                                  #{spot.geohash6} ({spot.events})
                                </span>
                              );
                            }
                            const mapUrl = `https://spray.land/?lat=${encodeURIComponent(decoded.lat)}&lng=${encodeURIComponent(decoded.lng)}&zoom=16.5&hotspot=${encodeURIComponent(spot.geohash6)}`;
                            return (
                              <a
                                key={spot.geohash6}
                                href={mapUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="adm-pill teal mono"
                                data-testid={`admin-portal-drift-hotspot-${spot.geohash6}`}
                                title={`Open drift hotspot #${spot.geohash6} on 2D/3D Map (${decoded.lat.toFixed(4)}, ${decoded.lng.toFixed(4)})`}
                                style={{ textDecoration: 'none', cursor: 'pointer' }}
                              >
                                📍 #{spot.geohash6} ({spot.events}) ↗
                              </a>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  {overview.clientTelemetry.stability && (
                    <div
                      data-testid="admin-portal-stability-telemetry-section"
                      style={{
                        marginTop: 10,
                        padding: 10,
                        borderRadius: 10,
                        background: 'rgba(16, 185, 129, 0.08)',
                        border: '1px solid rgba(52, 211, 153, 0.28)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        fontSize: 12
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <strong style={{ color: '#a7f3d0' }}>🛡️ Mobile WebGL &amp; Reload Stability</strong>
                        <span className="adm-pill mono" style={{ background: 'rgba(52, 211, 153, 0.16)', color: '#a7f3d0' }}>
                          {fmtNum(overview.clientTelemetry.stability.webglLostEvents)} WebGL lost ·{' '}
                          {fmtNum(overview.clientTelemetry.stability.reloadRecoveries)} reloads recovered
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <span className="adm-pill mono">
                          Restored: {fmtNum(overview.clientTelemetry.stability.webglRestoredEvents)}
                        </span>
                        <span className="adm-pill mono">
                          Affected Sessions: {fmtNum(overview.clientTelemetry.stability.webglAffectedSessions)}
                        </span>
                        <span className="adm-pill mono">
                          Voxels Saved: {fmtNum(overview.clientTelemetry.stability.reloadRecoveredVoxels)}
                        </span>
                        <span className="adm-pill teal mono">
                          3D Models Saved: {fmtNum(overview.clientTelemetry.stability.reloadRecoveredCatalogModels)}
                        </span>
                        <span className="adm-pill mono">
                          During Publish: {fmtNum(overview.clientTelemetry.stability.reloadDuringPublish)}
                        </span>
                        {overview.clientTelemetry.stability.byOsFamily?.slice(0, 4).map((row) => (
                          <span key={`os-${row.osFamily}`} className="adm-pill mono">
                            {row.osFamily}: {fmtNum(row.webglLost)} lost / {fmtNum(row.reloadRecoveries)} rec
                          </span>
                        ))}
                      </div>
                      {overview.clientTelemetry.stability.hotspots?.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <span style={{ color: 'var(--muted)' }}>Stability Hotspots (~100m):</span>
                          {overview.clientTelemetry.stability.hotspots.slice(0, 6).map((spot) => {
                            const decoded = decodeCoarseGeohash6(spot.geohash6);
                            if (!decoded) {
                              return (
                                <span key={spot.geohash6} className="adm-pill mono">
                                  #{spot.geohash6} ({spot.events})
                                </span>
                              );
                            }
                            const mapUrl = `https://spray.land/?lat=${encodeURIComponent(decoded.lat)}&lng=${encodeURIComponent(decoded.lng)}&zoom=16.5&hotspot=${encodeURIComponent(spot.geohash6)}`;
                            return (
                              <a
                                key={spot.geohash6}
                                href={mapUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="adm-pill teal mono"
                                data-testid={`admin-portal-stability-hotspot-${spot.geohash6}`}
                                title={`Open stability hotspot #${spot.geohash6} on 2D/3D Map (${decoded.lat.toFixed(4)}, ${decoded.lng.toFixed(4)})`}
                                style={{ textDecoration: 'none', cursor: 'pointer' }}
                              >
                                📍 #{spot.geohash6} ({spot.events}) ↗
                              </a>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {overview?.calibrationOverview && (
                <section className="adm-card" data-testid="admin-portal-calibration-overview-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">
                      🎯 Collaborative AR Spatial Calibration &amp; Room Geometry
                    </h2>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() => setTab('calibration')}
                    >
                      Inspect Locations →
                    </button>
                  </div>
                  <div className="adm-kpi-grid" style={{ marginBottom: 12 }}>
                    <div className="adm-kpi" style={{ '--kpi-color': '#22d3ee' }}>
                      <div className="adm-kpi-label">Calibrated Locations</div>
                      <div className="adm-kpi-val">
                        {fmtNum(overview.calibrationOverview.summary?.calibratedLocations)}
                      </div>
                      <div className="adm-kpi-sub">
                        {fmtNum(overview.calibrationOverview.summary?.indoorLocations)} indoor ·{' '}
                        {fmtNum(overview.calibrationOverview.summary?.improvedLocations)} improved
                      </div>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': '#34d399' }}>
                      <div className="adm-kpi-label">Crowd Contributors</div>
                      <div className="adm-kpi-val">
                        {fmtNum(overview.calibrationOverview.summary?.uniqueContributors)}
                      </div>
                      <div className="adm-kpi-sub">
                        {fmtNum(overview.calibrationOverview.summary?.recursiveUpdates)} recursive
                        updates
                      </div>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': '#fbbf24' }}>
                      <div className="adm-kpi-label">Avg Quality / Gain</div>
                      <div className="adm-kpi-val">
                        {Math.round(
                          Number(overview.calibrationOverview.summary?.avgQualityScore || 0) * 100
                        )}
                        %
                      </div>
                      <div className="adm-kpi-sub">
                        +
                        {Math.round(
                          Number(overview.calibrationOverview.summary?.avgQualityDelta || 0) * 100
                        )}
                        % avg recursive gain ·{' '}
                        {overview.calibrationOverview.summary?.avgCornersPerLocation ?? 0} corners
                      </div>
                    </div>
                    <div className="adm-kpi" style={{ '--kpi-color': '#a78bfa' }}>
                      <div className="adm-kpi-label">Samples &amp; 6-DoF</div>
                      <div className="adm-kpi-val">
                        {fmtNum(overview.calibrationOverview.summary?.sampleImages)}
                      </div>
                      <div className="adm-kpi-sub">
                        {overview.calibrationOverview.summary?.webxrPct ?? 0}% WebXR 6-DoF ·{' '}
                        {overview.calibrationOverview.summary?.avgReprojErrPx
                          ? `${overview.calibrationOverview.summary.avgReprojErrPx}px err`
                          : '—'}
                      </div>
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

              <input
                className="adm-input"
                placeholder="Optional audit reason for next freeze / hide / cancel / mute action…"
                value={reasonDraft}
                onChange={(e) => setReasonDraft(e.target.value)}
              />

              {opsSubtab === 'lands' && (
                <>
                  <div className="adm-toolbar">
                    <input
                      className="adm-input"
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder="Search GLAND-*, custom name, @owner, @contributor, or geohash…"
                      value={landQuery}
                      onChange={(e) => setLandQuery(e.target.value)}
                    />
                    {['all', 'has_contributors', 'pending_queue', 'frozen', 'has_hidden'].map((f) => (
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
                          <th>Contributors</th>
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
                            <td>
                              <button
                                type="button"
                                className="adm-btn sm"
                                data-testid={`admin-land-contributors-btn-${l.parcelId}`}
                                onClick={() => openLandContributorsDrawer(l)}
                              >
                                🤝 {fmtNum(l.contributorCount || l.contributors?.length || 0)}
                              </button>
                              {Array.isArray(l.contributors) && l.contributors.length > 0 && (
                                <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                                  {l.contributors
                                    .slice(0, 2)
                                    .map((c) => c.displayName || (c.username ? `@${c.username}` : 'Artist'))
                                    .join(', ')}
                                  {l.contributors.length > 2 ? ` +${l.contributors.length - 2}` : ''}
                                </div>
                              )}
                            </td>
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
                                <button
                                  type="button"
                                  className="adm-btn sm"
                                  onClick={() => openLandContributorsDrawer(l)}
                                >
                                  Contributors
                                </button>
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
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>Actor</th>
                        <th>Strikes</th>
                        <th>Last Reason</th>
                        <th>Mute / Cooldown</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(abuseReport?.actors || []).map((a) => (
                        <tr key={a.actorKey}>
                          <td className="mono">
                            <strong>{a.username ? `@${a.username}` : a.actorKey}</strong>
                            <div style={{ fontSize: 10, color: 'var(--muted)' }}>{a.actorKey}</div>
                          </td>
                          <td className="mono">
                            <span className="adm-pill danger">{a.strikes}</span>
                          </td>
                          <td>
                            <span className="mono">{a.lastScope}:</span> {a.lastReason || '—'}
                          </td>
                          <td className="mono">{fmtTime(a.manualMuteUntil || a.cooldownUntil)}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 5 }}>
                              {can('admin:moderate:clear') && (
                                <button
                                  type="button"
                                  className="adm-btn sm primary"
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
                      ))}
                      {(abuseReport?.actors || []).length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--muted)' }}>
                            No active abuse strikes right now.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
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
                <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                  Endpoint: <code>POST https://api.spray.land/api/admin/mcp</code> (JSON-RPC 2.0).
                  Fail-closed behind a Cloudflare Access <strong>Service Auth</strong> token (
                  <code>CF-Access-Client-Id</code> / <code>CF-Access-Client-Secret</code>). All PII
                  is redacted and every call is hash-chain logged to <code>admin_audit_log</code>.
                </p>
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
                  <h2 className="adm-card-title">🤖 Paired Agents &amp; Autonomous Stewards</h2>
                  <input
                    className="adm-input"
                    placeholder="Filter agents, framework, @owner…"
                    value={agentQuery}
                    onChange={(e) => setAgentQuery(e.target.value)}
                  />
                </div>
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
                      {agentsData.pairings.map((p) => (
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
                      {agentsData.pairings.length === 0 && (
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
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                Columns marked <strong>VAULT BLOCKED</strong> (e.g.{' '}
                <code>encrypted_wallet_json</code>, WebAuthn challenges, private keys) are
                physically stripped by <code>shared/adminSecurity.mjs</code> across all APIs, audits,
                and Phase 3 SQL exports — even for <code>super_admin</code>.
              </p>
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
                                  onClick={() =>
                                    runAction(
                                      `rev:${a.id}`,
                                      () =>
                                        adminApi.revokeRole({
                                          assignmentId: a.id,
                                          reason: reasonDraft || 'Revoked in Admin Console'
                                        }),
                                      `Revoked ${a.roleSlug}`
                                    )
                                  }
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

          {tab === 'calibration' && (
            <>
              <div className="adm-kpi-grid" data-testid="admin-calibration-kpis">
                <div className="adm-kpi" style={{ '--kpi-color': '#22d3ee' }}>
                  <div className="adm-kpi-label">Calibrated Locations</div>
                  <div className="adm-kpi-val">{fmtNum(calData.summary?.calibratedLocations)}</div>
                  <div className="adm-kpi-sub">
                    {fmtNum(calData.summary?.indoorLocations)} indoor ·{' '}
                    {fmtNum(calData.summary?.preMintLocations)} pre-mint ·{' '}
                    {fmtNum(calData.summary?.improvedLocations)} improved
                  </div>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#34d399' }}>
                  <div className="adm-kpi-label">Crowd Contributors</div>
                  <div className="adm-kpi-val">{fmtNum(calData.summary?.uniqueContributors)}</div>
                  <div className="adm-kpi-sub">
                    {fmtNum(calData.summary?.acceptedContributions)} accepted /{' '}
                    {fmtNum(calData.summary?.totalContributions)} total runs
                  </div>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#fbbf24' }}>
                  <div className="adm-kpi-label">Avg Calibration Quality</div>
                  <div className="adm-kpi-val">
                    {Math.round(Number(calData.summary?.avgQualityScore || 0) * 100)}%
                  </div>
                  <div className="adm-kpi-sub">
                    +{Math.round(Number(calData.summary?.avgQualityDelta || 0) * 100)}% recursive
                    gain · {calData.summary?.avgCornersPerLocation ?? 0} avg corners
                  </div>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#a78bfa' }}>
                  <div className="adm-kpi-label">Diagnostic Samples</div>
                  <div className="adm-kpi-val">{fmtNum(calData.summary?.sampleImages)}</div>
                  <div className="adm-kpi-sub">
                    {calData.summary?.webxrPct ?? 0}% WebXR 6-DoF ·{' '}
                    {calData.summary?.avgReprojErrPx
                      ? `${calData.summary.avgReprojErrPx}px reproj err`
                      : 'No reproj data yet'}
                  </div>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': '#fb7185' }}>
                  <div className="adm-kpi-label">Post-Lock Drift</div>
                  <div className="adm-kpi-val">
                    {Number(calData.summary?.totalDriftReports || 0) > 0
                      ? `${calData.summary?.avgYawDriftDegPerMin ?? 0}°/m`
                      : '—'}
                  </div>
                  <div className="adm-kpi-sub">
                    {fmtNum(calData.summary?.totalRelocalizations)} relocs ·{' '}
                    {fmtNum(calData.summary?.totalTrackingLosses)} drops ·{' '}
                    {fmtNum(calData.summary?.highDriftLocations)} unstable
                  </div>
                </div>
              </div>

              <section className="adm-card" data-testid="admin-calibration-locations-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    🎯 Recursive Calibration Intelligence by Location ({fmtNum(calData.total)})
                  </h2>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() =>
                        adminApi
                          .exportCalibrationLocationsCsv({
                            q: calQuery,
                            filter: calFilter,
                            sort: calSort
                          })
                          .catch((e) => flash(e.message, 'err'))
                      }
                    >
                      ⬇ Export CSV
                    </button>
                  </div>
                </div>

                <div className="adm-toolbar">
                  <input
                    className="adm-input"
                    placeholder="Search land name, parcel ID, city, or geohash…"
                    value={calQuery}
                    onChange={(e) => setCalQuery(e.target.value)}
                  />
                  <select
                    className="adm-select"
                    value={calFilter}
                    onChange={(e) => setCalFilter(e.target.value)}
                  >
                    <option value="all">All Locations</option>
                    <option value="improved">Recursively Improved</option>
                    <option value="indoor">Indoor / Semi-Indoor Rooms</option>
                    <option value="pre_mint">Pre-Mint Geohash Spaces</option>
                    <option value="high_drift">High Drift / Unstable Rooms</option>
                    <option value="has_samples">Has Diagnostic Samples</option>
                    <option value="needs_attention">Needs Attention / Interference</option>
                  </select>
                  <select
                    className="adm-select"
                    value={calSort}
                    onChange={(e) => setCalSort(e.target.value)}
                  >
                    <option value="recent">Most Recently Updated</option>
                    <option value="highest_drift">Highest Yaw Drift</option>
                    <option value="contributors">Most Contributors</option>
                    <option value="quality_gain">Highest Quality Gain</option>
                    <option value="needs_help">Lowest Quality First</option>
                  </select>
                </div>

                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>Location / Space</th>
                        <th>Environment</th>
                        <th>Users / Cycles</th>
                        <th>Quality Progress</th>
                        <th>Room Corners &amp; Floor</th>
                        <th>Tracking Health</th>
                        <th>Samples</th>
                        <th>Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(calData.locations || []).map((loc) => {
                        const initPct = Math.round(Number(loc.initialQualityScore || 0) * 100);
                        const curPct = Math.round(Number(loc.currentQualityScore || 0) * 100);
                        const gainPct = Math.round(Number(loc.qualityDelta || 0) * 100);
                        const isPreMint =
                          loc.locationScope === 'pre_mint_geohash' ||
                          (!loc.parcelId && String(loc.locationKey || '').startsWith('GEO:'));
                        const isHighDrift =
                          Number(loc.avgYawDriftDegPerMin || 0) >= 4 ||
                          Number(loc.trackingLossesTotal || 0) >= 2;
                        return (
                          <tr key={loc.locationKey}>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700 }}>{loc.displayName}</span>
                                {isPreMint && (
                                  <span className="adm-pill pink" style={{ fontSize: 9.5 }}>
                                    Pre-Mint
                                  </span>
                                )}
                              </div>
                              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {loc.parcelId || loc.locationKey}
                                {loc.areaLabel ? ` · ${loc.areaLabel}` : ''}
                              </div>
                            </td>
                            <td>
                              <span
                                className={`adm-pill ${
                                  loc.sceneKind === 'indoor_room' || loc.sceneKind === 'semi_indoor'
                                    ? 'gold'
                                    : 'teal'
                                }`}
                              >
                                {String(loc.sceneKind || 'unknown').replace(/_/g, ' ')}
                              </span>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 3 }}>
                                {loc.lightingSlots.join(' + ') || 'daylight'} · TN {loc.trueNorthKeyframesCount}
                              </div>
                            </td>
                            <td className="mono">
                              <div>{fmtNum(loc.uniqueContributorsCount)} users</div>
                              <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {fmtNum(loc.recursiveUpdatesCount)} updates ({loc.acceptedContributionsCount}/
                                {loc.totalContributionsCount})
                              </div>
                            </td>
                            <td className="mono">
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span>
                                  {initPct}% → <strong>{curPct}%</strong>
                                </span>
                                {gainPct > 0 && (
                                  <span className="adm-pill teal">+{gainPct}%</span>
                                )}
                              </div>
                              <div
                                style={{
                                  height: 5,
                                  width: 110,
                                  borderRadius: 4,
                                  background: 'rgba(255,255,255,0.1)',
                                  overflow: 'hidden',
                                  marginTop: 4
                                }}
                              >
                                <div
                                  style={{
                                    height: '100%',
                                    width: `${Math.min(100, Math.max(4, curPct))}%`,
                                    background:
                                      curPct >= 75
                                        ? '#34d399'
                                        : curPct >= 50
                                          ? '#fbbf24'
                                          : '#fb7185'
                                  }}
                                />
                              </div>
                            </td>
                            <td className="mono">
                              <div>{loc.cornerCount} corners</div>
                              <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {loc.floorAngleDeg !== null
                                  ? `Floor ${loc.floorAngleDeg}° (${Math.round(loc.floorPlaneConfidence * 100)}%)`
                                  : 'Floor pending'}
                              </div>
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              <div>
                                {loc.avgReprojErrPx > 0 ? `${loc.avgReprojErrPx}px err` : '—'} ·{' '}
                                {loc.avgInliers > 0 ? `${loc.avgInliers} pts` : '—'}
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                                6-DoF {loc.webxrPct}% · GPS ±
                                {loc.avgGpsAccuracyM > 0 ? `${Math.round(loc.avgGpsAccuracyM)}m` : '—'}
                                {loc.interferenceEventsCount > 0
                                  ? ` · ⚠ ${loc.interferenceEventsCount}`
                                  : ''}
                              </div>
                              {(loc.driftReportsCount > 0 ||
                                loc.relocalizationsTotal > 0 ||
                                loc.trackingLossesTotal > 0) && (
                                <div
                                  style={{
                                    fontSize: 10,
                                    color: isHighDrift ? '#fb7185' : '#34d399',
                                    marginTop: 2
                                  }}
                                >
                                  Drift {loc.avgYawDriftDegPerMin}°/m · {loc.relocalizationsTotal} reloc ·{' '}
                                  {loc.trackingLossesTotal} drop
                                </div>
                              )}
                            </td>
                            <td className="mono">{fmtNum(loc.sampleImageCount)}</td>
                            <td>
                              <button
                                type="button"
                                className="adm-btn sm"
                                data-testid={`inspect-cal-loc-${loc.locationKey}`}
                                onClick={() => openCalibrationLocation(loc.locationKey)}
                              >
                                Inspect →
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                      {(calData.locations || []).length === 0 && (
                        <tr>
                          <td colSpan={8} style={{ color: 'var(--muted)' }}>
                            No collaborative calibration locations recorded yet. As mobile users calibrate
                            and revisit shared spaces, their room corners, floor angles, recursive quality
                            gains, and sampled diagnostic frames will appear here per location.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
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
      {(selectedCalLoc || calLocLoading) && (
        <div
          className="adm-drawer-backdrop"
          onClick={() => setSelectedCalLoc(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Calibration location inspector drawer"
          data-testid="admin-calibration-detail-drawer"
        >
          <div className="adm-drawer" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <div className="adm-card-head">
              <div>
                <h2 className="adm-card-title" style={{ fontSize: 16 }}>
                  {calLocLoading
                    ? 'Loading calibration intelligence…'
                    : `🎯 ${selectedCalLoc?.location?.displayName}`}
                </h2>
                {selectedCalLoc?.location && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {selectedCalLoc.location.parcelId || selectedCalLoc.location.locationKey} ·{' '}
                    {String(selectedCalLoc.location.sceneKind || 'unknown').replace(/_/g, ' ')} ·{' '}
                    {selectedCalLoc.location.uniqueContributorsCount} contributors ·{' '}
                    {selectedCalLoc.location.recursiveUpdatesCount} recursive updates
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {selectedCalLoc?.location && can('admin:moderate') && (
                  confirmResetCalKey === selectedCalLoc.location.locationKey ? (
                    <>
                      <button
                        type="button"
                        className="adm-btn sm danger"
                        data-testid="admin-confirm-reset-cal-baseline-btn"
                        disabled={resettingCalBaseline}
                        onClick={async () => {
                          setResettingCalBaseline(true);
                          try {
                            const locKey = selectedCalLoc.location.locationKey;
                            await adminApi.resetCalibrationLocation(locKey, {
                              clearParcelAnchorPack: true,
                              reason: 'Admin Portal baseline reset'
                            });
                            setConfirmResetCalKey('');
                            setSelectedCalLoc(null);
                            flash(
                              'Room baseline cleared — next mobile visits will build fresh geometry.',
                              'ok'
                            );
                            await loadActiveTab();
                          } catch (err) {
                            flash(err?.message || 'Could not reset room baseline.', 'err');
                          } finally {
                            setResettingCalBaseline(false);
                          }
                        }}
                      >
                        {resettingCalBaseline ? 'Resetting…' : 'Confirm Reset'}
                      </button>
                      <button
                        type="button"
                        className="adm-btn sm"
                        disabled={resettingCalBaseline}
                        onClick={() => setConfirmResetCalKey('')}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="adm-btn sm danger"
                      data-testid="admin-reset-cal-baseline-btn"
                      title="Clear stale room corners, floor planes, drift history, samples & ORB pack so the next crowd visits rebuild fresh geometry"
                      onClick={() => setConfirmResetCalKey(selectedCalLoc.location.locationKey)}
                    >
                      🔄 Reset Room Baseline
                    </button>
                  )
                )}
                <button
                  type="button"
                  className="adm-btn sm"
                  onClick={() => {
                    setConfirmResetCalKey('');
                    setSelectedCalLoc(null);
                  }}
                >
                  ✕ Close
                </button>
              </div>
            </div>

            {selectedCalLoc?.location && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 12 }}>
                <div className="adm-kpi-grid">
                  <div className="adm-kpi" style={{ '--kpi-color': '#34d399' }}>
                    <div className="adm-kpi-label">Quality Progression</div>
                    <div className="adm-kpi-val">
                      {Math.round(selectedCalLoc.location.initialQualityScore * 100)}% →{' '}
                      {Math.round(selectedCalLoc.location.currentQualityScore * 100)}%
                    </div>
                    <div className="adm-kpi-sub">
                      {selectedCalLoc.location.qualityDelta >= 0 ? '+' : ''}
                      {Math.round(selectedCalLoc.location.qualityDelta * 100)}% recursive gain
                    </div>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': '#22d3ee' }}>
                    <div className="adm-kpi-label">Room Geometry</div>
                    <div className="adm-kpi-val">
                      {selectedCalLoc.location.cornerCount} corners
                    </div>
                    <div className="adm-kpi-sub">
                      {selectedCalLoc.location.floorAngleDeg !== null
                        ? `Floor ${selectedCalLoc.location.floorAngleDeg}° (${Math.round(selectedCalLoc.location.floorPlaneConfidence * 100)}% conf)`
                        : 'Floor angle pending'}
                    </div>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': '#fbbf24' }}>
                    <div className="adm-kpi-label">Tracking Precision</div>
                    <div className="adm-kpi-val">
                      {selectedCalLoc.location.avgReprojErrPx > 0
                        ? `${selectedCalLoc.location.avgReprojErrPx}px`
                        : '—'}
                    </div>
                    <div className="adm-kpi-sub">
                      {selectedCalLoc.location.avgInliers} avg inliers ·{' '}
                      {selectedCalLoc.location.webxrPct}% WebXR 6-DoF
                    </div>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': '#fb7185' }}>
                    <div className="adm-kpi-label">Post-Lock Drift</div>
                    <div className="adm-kpi-val">
                      {Number(selectedCalLoc.location.driftReportsCount || 0) > 0
                        ? `${selectedCalLoc.location.avgYawDriftDegPerMin}°/m`
                        : '—'}
                    </div>
                    <div className="adm-kpi-sub">
                      Max {selectedCalLoc.location.maxYawDriftDegPerMin ?? 0}°/m ·{' '}
                      {selectedCalLoc.location.relocalizationsTotal ?? 0} relocs ·{' '}
                      {selectedCalLoc.location.trackingLossesTotal ?? 0} drops
                    </div>
                  </div>
                </div>

                {selectedCalLoc.location.deviceProfiles &&
                  Object.keys(selectedCalLoc.location.deviceProfiles).length > 0 && (
                    <div className="adm-card" style={{ padding: 12 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        📱 Device, OS &amp; Sensor Profile Breakdown
                      </strong>
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          marginTop: 8
                        }}
                      >
                        {Object.entries(selectedCalLoc.location.deviceProfiles).map(([bucket, info]) => (
                          <div
                            key={bucket}
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              padding: '6px 9px',
                              borderRadius: 8,
                              background: 'rgba(255,255,255,0.04)',
                              border: '1px solid rgba(255,255,255,0.08)'
                            }}
                          >
                            <div style={{ fontWeight: 700 }}>
                              {bucket} ({info?.count ?? 1}×)
                            </div>
                            <div style={{ color: 'var(--muted)', marginTop: 2 }}>
                              {info?.modelHint ? `${info.modelHint} · ` : ''}
                              {info?.avgFovDeg != null ? `FOV ${info.avgFovDeg}° · ` : ''}
                              {info?.avgYawDriftDegPerMin != null
                                ? `Drift ${info.avgYawDriftDegPerMin}°/m`
                                : 'No drift samples'}
                              {Number(info?.trackingLosses || 0) > 0
                                ? ` · ${info.trackingLosses} drops`
                                : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {selectedCalLoc.location.qualityHistory?.length > 0 && (
                  <div className="adm-card" style={{ padding: 12 }}>
                    <strong style={{ fontSize: 12.5 }}>📈 Recursive Improvement Timeline</strong>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-end',
                        gap: 6,
                        height: 68,
                        marginTop: 10,
                        paddingBottom: 4
                      }}
                    >
                      {selectedCalLoc.location.qualityHistory.slice(-20).map((pt, idx) => {
                        const pct = Math.round(Number(pt.qualityScore || 0) * 100);
                        return (
                          <div
                            key={`${pt.at}-${idx}`}
                            title={`v${idx + 1}: ${pct}% · ${pt.contributors || 1} users · ${pt.corners || 0} corners (${fmtTime(pt.at)})`}
                            style={{
                              flex: 1,
                              minWidth: 10,
                              height: `${Math.max(12, pct)}%`,
                              borderRadius: 4,
                              background:
                                pt.accepted === false
                                  ? 'rgba(251, 113, 133, 0.5)'
                                  : 'linear-gradient(180deg, #22d3ee, #34d399)'
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                      Hover bars for per-cycle quality %, contributor count, and learned room corners.
                    </div>
                  </div>
                )}

                <div className="adm-card" style={{ padding: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 8
                    }}
                  >
                    <strong style={{ fontSize: 12.5 }}>
                      🖼️ Calibration Diagnostic Samples ({selectedCalLoc.samples?.length || 0})
                    </strong>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                      Private admin-only R2 · Cyan=Wall · Purple=Ceiling · Amber=Floor/Line · Green=ORB
                    </span>
                  </div>
                  {(selectedCalLoc.samples || []).length > 0 ? (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                        gap: 10
                      }}
                    >
                      {selectedCalLoc.samples.map((s) => (
                        <CalibrationSampleCard
                          key={s.id}
                          sample={s}
                          canDelete={can('admin:moderate')}
                          onDelete={async (sid) => {
                            await adminApi.deleteCalibrationSample(sid);
                            flash('Diagnostic calibration sample removed.', 'ok');
                            await openCalibrationLocation(selectedCalLoc.location.locationKey);
                            await loadActiveTab();
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      No diagnostic images captured for this location yet.
                    </div>
                  )}
                </div>

                <div className="adm-card" style={{ padding: 12 }}>
                  <strong style={{ fontSize: 12.5 }}>
                    🤝 Contributor Recursive Updates ({selectedCalLoc.contributions?.length || 0})
                  </strong>
                  <div className="adm-table-wrap" style={{ marginTop: 8 }}>
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>UTC</th>
                          <th>User</th>
                          <th>Result</th>
                          <th>Quality</th>
                          <th>Corners / Floor</th>
                          <th>Sensor / Pose / Device</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedCalLoc.contributions || []).slice(0, 20).map((c) => (
                          <tr key={c.id}>
                            <td className="mono" style={{ fontSize: 10.5 }}>
                              {fmtTime(c.createdAt)}
                            </td>
                            <td className="mono">{c.actorLabel}</td>
                            <td>
                              <span className={`adm-pill ${c.accepted ? 'teal' : 'gold'}`}>
                                {c.accepted
                                  ? c.promotedKeyframes > 0
                                    ? `+${c.promotedKeyframes} KF`
                                    : 'Geometry'
                                  : c.rejectReason || 'Rejected'}
                              </span>
                            </td>
                            <td className="mono">
                              {Math.round(c.qualityBefore * 100)}% →{' '}
                              {Math.round(c.qualityAfter * 100)}%
                            </td>
                            <td className="mono">
                              {c.cornerCount}c
                              {c.floorAngleDeg !== null ? ` · ${c.floorAngleDeg}°` : ''}
                            </td>
                            <td className="mono" style={{ fontSize: 10.5 }}>
                              <div>
                                {c.webxrActive ? '6-DoF' : c.trackingSource || 'sensor'}
                                {c.gpsAccuracyM != null ? ` · ±${Math.round(c.gpsAccuracyM)}m` : ''}
                                {c.reprojErrPx != null ? ` · ${c.reprojErrPx}px` : ''}
                              </div>
                              {(c.cameraPitchDeg != null ||
                                c.cameraRollDeg != null ||
                                c.cameraFovDeg != null ||
                                c.deviceOs) && (
                                <div style={{ fontSize: 9.5, color: 'var(--muted)' }}>
                                  {c.cameraPitchDeg != null ? `P ${c.cameraPitchDeg}°` : ''}
                                  {c.cameraRollDeg != null ? ` R ${c.cameraRollDeg}°` : ''}
                                  {c.cameraFovDeg != null ? ` · FOV ${Math.round(c.cameraFovDeg)}°` : ''}
                                  {c.deviceOs ? ` · ${c.deviceOs}` : ''}
                                  {c.deviceBrowser ? `/${c.deviceBrowser}` : ''}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {(selectedCalLoc.driftReports || []).length > 0 && (
                  <div className="adm-card" style={{ padding: 12 }}>
                    <strong style={{ fontSize: 12.5 }}>
                      🧭 Post-Lock Drift &amp; Relocalization Reports (
                      {selectedCalLoc.driftReports.length})
                    </strong>
                    <div className="adm-table-wrap" style={{ marginTop: 8 }}>
                      <table className="adm-table">
                        <thead>
                          <tr>
                            <th>UTC</th>
                            <th>User</th>
                            <th>Window</th>
                            <th>Yaw Drift</th>
                            <th>Relocs / Drops</th>
                            <th>Pose / Device</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedCalLoc.driftReports.slice(0, 15).map((d) => (
                            <tr key={d.id}>
                              <td className="mono" style={{ fontSize: 10.5 }}>
                                {fmtTime(d.createdAt)}
                              </td>
                              <td className="mono">{d.actorLabel}</td>
                              <td className="mono">{Math.round(d.sessionElapsedSec)}s</td>
                              <td className="mono">
                                <span
                                  className={`adm-pill ${
                                    d.yawDriftDegPerMin >= 4 ? 'pink' : 'teal'
                                  }`}
                                >
                                  {d.yawDriftDegPerMin}°/m
                                </span>
                                <span style={{ fontSize: 10, color: 'var(--muted)', marginLeft: 4 }}>
                                  max {d.maxYawStepDeg}°
                                </span>
                              </td>
                              <td className="mono">
                                {d.relocalizationCount}r / {d.trackingLossCount}d
                                {d.interferenceEventsCount > 0
                                  ? ` · ⚠${d.interferenceEventsCount}`
                                  : ''}
                              </td>
                              <td className="mono" style={{ fontSize: 10 }}>
                                {d.trackingSource || 'sensor'}
                                {d.cameraPitchDeg != null ? ` · P ${d.cameraPitchDeg}°` : ''}
                                {d.cameraRollDeg != null ? ` R ${d.cameraRollDeg}°` : ''}
                                {d.deviceOs ? ` · ${d.deviceOs}` : ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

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

                <div className="adm-card" data-testid="admin-user360-contributed-lands">
                  <h3 className="adm-card-title">
                    🤝 Contributor On ({(selectedUser360.contributedLands || []).length})
                  </h3>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {(selectedUser360.contributedLands || []).map((cl) => (
                      <a
                        key={cl.parcelId}
                        className="adm-btn sm"
                        href={`https://spray.land/?parcel=${encodeURIComponent(cl.parcelId)}`}
                        target="_blank"
                        rel="noreferrer"
                        title={`Owner: ${cl.ownerHandle} · Added ${fmtTime(cl.addedAt)}`}
                      >
                        🤝 {cl.name} ({cl.ownerHandle}) ↗
                      </a>
                    ))}
                    {(selectedUser360.contributedLands || []).length === 0 && (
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

      {/* Land Contributors Slide-Over Drawer */}
      {(selectedLandContribs || landContribLoading) && (
        <div
          className="adm-drawer-backdrop"
          onClick={() => setSelectedLandContribs(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Land contributors drawer"
          data-testid="admin-land-contributors-drawer"
        >
          <div className="adm-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="adm-card-head">
              <div>
                <h2 className="adm-card-title" style={{ fontSize: 16 }}>
                  🤝 {landContribLoading ? 'Loading contributors…' : selectedLandContribs?.landName}
                </h2>
                {selectedLandContribs && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {selectedLandContribs.parcelId}
                    {selectedLandContribs.ownerHandle
                      ? ` · Owner: ${selectedLandContribs.ownerHandle}`
                      : ''}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="adm-btn sm"
                onClick={() => setSelectedLandContribs(null)}
              >
                ✕ Close
              </button>
            </div>

            {selectedLandContribs && (
              <>
                {can('admin:lands:write') && (
                  <div className="adm-card">
                    <h3 className="adm-card-title">🔍 Search &amp; Add Contributor (Notifies User)</h3>
                    <div className="adm-toolbar">
                      <input
                        className="adm-input"
                        data-testid="admin-contrib-search-input"
                        style={{ flex: 1 }}
                        placeholder="Search public @username, user ID, or email…"
                        value={adminContribQuery}
                        onChange={(e) => setAdminContribQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && adminContribQuery.trim()) {
                            e.preventDefault();
                            handleAdminAddContributor({ identifier: adminContribQuery.trim() });
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="adm-btn sm primary"
                        data-testid="admin-contrib-add-btn"
                        disabled={Boolean(busyKey) || !adminContribQuery.trim()}
                        onClick={() =>
                          handleAdminAddContributor({ identifier: adminContribQuery.trim() })
                        }
                      >
                        + Add &amp; Notify
                      </button>
                    </div>
                    {adminContribSearchBusy && (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        Searching accounts…
                      </div>
                    )}
                    {!adminContribSearchBusy && adminContribMatches.length > 0 && (
                      <div
                        data-testid="admin-contrib-search-results"
                        style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
                      >
                        {adminContribMatches.map((u) => {
                          const alreadyAdded = (selectedLandContribs.contributors || []).some(
                            (c) => c.contributorSub === u.id
                          );
                          const isOwner = Boolean(
                            selectedLandContribs.ownerSub &&
                              u.id === selectedLandContribs.ownerSub
                          );
                          return (
                            <div
                              key={u.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '6px 8px',
                                borderRadius: 8,
                                background: 'rgba(255,255,255,0.04)'
                              }}
                            >
                              <div style={{ fontSize: 12 }}>
                                <strong>{u.displayName}</strong>{' '}
                                {!u.profilePublic && (
                                  <span className="adm-pill gold">private</span>
                                )}{' '}
                                {u.isAgent && <span className="adm-pill blue">agent</span>}
                                <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                                  {u.id}
                                </div>
                              </div>
                              {isOwner ? (
                                <span className="adm-pill">Owner</span>
                              ) : alreadyAdded ? (
                                <span className="adm-pill teal">✓ Added</span>
                              ) : (
                                <button
                                  type="button"
                                  className="adm-btn sm primary"
                                  data-testid={`admin-contrib-pick-${u.username || u.id}`}
                                  disabled={Boolean(busyKey)}
                                  onClick={() =>
                                    handleAdminAddContributor({
                                      contributorUserId: u.id,
                                      username: u.username
                                    })
                                  }
                                >
                                  + Add &amp; Notify
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {adminContribFeedback?.text && (
                  <div
                    className={`adm-banner ${adminContribFeedback.tone || 'ok'}`}
                    data-testid="admin-contrib-feedback"
                    role="status"
                  >
                    <span>{adminContribFeedback.text}</span>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() => setAdminContribFeedback(null)}
                    >
                      ✕
                    </button>
                  </div>
                )}

                <div className="adm-card" data-testid="admin-land-contributors-list">
                  <h3 className="adm-card-title">
                    Added Contributors ({(selectedLandContribs.contributors || []).length})
                  </h3>
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Contributor</th>
                          <th>Added (UTC)</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedLandContribs.contributors || []).map((c) => (
                          <tr key={c.contributorSub} data-testid="admin-land-contributor-row">
                            <td>
                              <strong>{c.name}</strong>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                                {c.contributorSub}
                              </div>
                            </td>
                            <td className="mono">{fmtTime(c.createdAt)}</td>
                            <td>
                              <div style={{ display: 'flex', gap: 5 }}>
                                <button
                                  type="button"
                                  className="adm-btn sm"
                                  onClick={() => {
                                    setSelectedLandContribs(null);
                                    openUser360(c.contributorSub);
                                  }}
                                >
                                  360°
                                </button>
                                {can('admin:lands:write') && (
                                  <button
                                    type="button"
                                    className="adm-btn sm danger"
                                    data-testid={`admin-contrib-remove-${c.contributorSub}`}
                                    disabled={busyKey === `adm-contrib-rm:${c.contributorSub}`}
                                    onClick={() => handleAdminRemoveContributor(c.contributorSub)}
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {(selectedLandContribs.contributors || []).length === 0 && (
                          <tr>
                            <td colSpan={3} style={{ color: 'var(--muted)' }}>
                              No contributors added to this land yet.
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
