import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatCooldownDuration } from '../../../shared/abuseGuard.mjs';
import { hasAdminPermission } from '../../../shared/adminSecurity.mjs';
import SprayCanPendingLoader from '../components/SprayCanPendingLoader.jsx';
import AdminCartDrawer from './AdminCartDrawer.jsx';
import EntityLink from './AdminEntityLink.jsx';
import AdminGuideTab from './AdminGuideTab.jsx';
import AdminInfoBox from './AdminInfoBox.jsx';
import AdminInfoDot from './AdminInfoDot.jsx';
import {
  ELEMENT_INFO_TIPS,
  OPS_MCP_INFO_ITEMS,
  OPS_MCP_TOOL_DOCS
} from './adminOpsMcpInfo.js';
import {
  LandProfileDrawer,
  PROFILE_FLAG_META,
  UserProfileDrawer
} from './AdminProfileDrawers.jsx';
import {
  loadAdminCart,
  normalizeCartItem,
  saveAdminCart
} from './adminPromptCompiler.js';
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
    return window.localStorage.getItem(INFO_BOX_PREF_KEY) === '1';
  } catch {
    return false;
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
  const [user360TabState, setUser360TabState] = useState({ tab: 'overview', seq: 0 });
  const [selectedLand360, setSelectedLand360] = useState(null);
  const [land360Loading, setLand360Loading] = useState(false);
  const [land360TabState, setLand360TabState] = useState({ tab: 'overview', seq: 0 });

  // Operator Agent Cart & Prompt Compiler
  const [cartItems, setCartItems] = useState(loadAdminCart);
  const [cartOpen, setCartOpen] = useState(false);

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

  const cartKeys = useMemo(() => new Set(cartItems.map((it) => it.key)), [cartItems]);

  const toggleCartItem = useCallback(
    (raw) => {
      const normalized = normalizeCartItem(raw);
      if (!normalized) return;
      let added = true;
      setCartItems((prev) => {
        const exists = prev.some((it) => it.key === normalized.key);
        added = !exists;
        const next = exists
          ? prev.filter((it) => it.key !== normalized.key)
          : [normalized, ...prev];
        saveAdminCart(next);
        return next;
      });
      flash(
        added
          ? `🛒 Added "${normalized.label}" to Agent Cart.`
          : `Removed "${normalized.label}" from Agent Cart.`,
        added ? 'ok' : 'warn'
      );
    },
    [flash]
  );

  const removeCartItem = useCallback((key) => {
    setCartItems((prev) => {
      const next = prev.filter((it) => it.key !== key);
      saveAdminCart(next);
      return next;
    });
  }, []);

  const updateCartItemNote = useCallback((key, note) => {
    setCartItems((prev) => {
      const next = prev.map((it) => (it.key === key ? { ...it, note } : it));
      saveAdminCart(next);
      return next;
    });
  }, []);

  const clearCart = useCallback(() => {
    setCartItems([]);
    saveAdminCart([]);
    flash('Cleared Agent Cart.', 'warn');
  }, [flash]);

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
        setCartOpen(false);
        setSelectedUser360(null);
        setSelectedLand360(null);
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

  async function openUser360(userId, { tab = 'overview' } = {}) {
    setSelectedLand360(null);
    setUser360TabState((prev) => ({ tab, seq: prev.seq + 1 }));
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

  async function openLand360(parcelId, { tab = 'overview' } = {}) {
    const pid = String(parcelId || '').trim().toUpperCase();
    if (!pid) return;
    setSelectedUser360(null);
    setLand360TabState((prev) => ({ tab, seq: prev.seq + 1 }));
    setLand360Loading(true);
    try {
      const dossier = await adminApi.getLand360(pid, { redact: userRedact });
      setSelectedLand360(dossier);
    } catch (err) {
      flash(err?.message || 'Could not load land dossier', 'err');
    } finally {
      setLand360Loading(false);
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
        <SprayCanPendingLoader size={42} testId="admin-auth-spray-loader" />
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
        <div className="display" style={{ fontSize: 19, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <span>
            SPRAY.LAND <span style={{ color: 'var(--accent)' }}>GOD MODE</span>
          </span>
          <AdminInfoDot sectionKey="authGate" />
        </div>
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: 12.5 }}>
          Isolated operator console (<code>admin.spray.land</code>). Protected by Cloudflare Access,
          fail-closed RBAC, and Passkey step-up authentication.
        </p>
        <div style={{ textAlign: 'left' }}>
          <AdminInfoBox sectionKey="authGate" visible={showInfoBoxes} compact />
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
              <AdminInfoDot
                {...ELEMENT_INFO_TIPS.topbarAccess}
                size="xs"
                onOpenGuide={openGuideSection}
              />
            </span>
            <span className="adm-pill pink mono">{me.rbac?.primaryRole}</span>
          </div>
          <div className="adm-topbar-right">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className={`adm-btn sm ${cartItems.length > 0 ? 'primary' : ''}`}
                data-testid="admin-cart-btn"
                onClick={() => setCartOpen(true)}
                title="Open Operator Agent Cart & Prompt Compiler"
              >
                🛒 Cart
                <span className="adm-cart-count mono" data-testid="admin-cart-count">
                  {cartItems.length}
                </span>
              </button>
              <AdminInfoDot {...ELEMENT_INFO_TIPS.topbarCart} size="xs" />
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
                  className={`adm-btn sm gold${stepUpBusy ? ' is-spray-pending' : ''}`}
                  data-testid="admin-stepup-btn"
                  disabled={stepUpBusy}
                  onClick={handleElevatePasskey}
                  title="Verify hardware Passkey for sensitive RBAC & export actions (10 min)"
                >
                  {stepUpBusy ? (
                    <SprayCanPendingLoader size={13} label="Waiting for Passkey…" testId="admin-stepup-spray-loader" />
                  ) : (
                    '🔑 Elevate Passkey'
                  )}
                </button>
              )}
              <AdminInfoDot
                {...ELEMENT_INFO_TIPS.topbarStepUp}
                size="xs"
                onOpenGuide={openGuideSection}
              />
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className={`adm-btn sm ${showInfoBoxes ? 'primary' : ''}`}
                data-testid="admin-info-toggle-btn"
                aria-pressed={showInfoBoxes}
                onClick={toggleInfoBoxes}
                title="Expand or collapse inline section info banners (compact 'i' dots always stay available)"
              >
                ℹ️ Boxes: {showInfoBoxes ? 'ON' : 'OFF'}
              </button>
              <AdminInfoDot {...ELEMENT_INFO_TIPS.topbarInfoExpand} size="xs" />
            </span>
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
                  <span className="adm-kpi-label">
                    Total Users <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiUsers} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.humanUsers)}</span>
                  <span className="adm-kpi-sub">
                    +{fmtNum(overview?.kpis?.newUsers24h)} (24h) · {fmtNum(overview?.kpis?.activeLogins24h)} active
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                  <span className="adm-kpi-label">
                    3D Virtual Lands <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiLands} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.totalLands)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.frozenLands)} frozen · {fmtNum(overview?.kpis?.totalPageViews)} views
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                  <span className="adm-kpi-label">
                    Live 3D Artworks <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiArt} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.totalSculptures)}</span>
                  <span className="adm-kpi-sub">
                    +{fmtNum(overview?.kpis?.newSculptures24h)} (24h) · {fmtNum(overview?.kpis?.hiddenSculptures)} hidden
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                  <span className="adm-kpi-label">
                    Pending Queue <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiQueue} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.pendingSignatures)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.stalePendingSignatures)} expired · {fmtNum(overview?.kpis?.connectedPairings)} agents
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--danger)' }}>
                  <span className="adm-kpi-label">
                    Abuse &amp; Mutes <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiAbuse} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.activeMutes)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.activeAbuseStrikes)} actors w/ strikes
                  </span>
                </div>
                <div className="adm-kpi" style={{ '--kpi-color': 'var(--ok)' }}>
                  <span className="adm-kpi-label">
                    Actions (24h) <AdminInfoDot {...ELEMENT_INFO_TIPS.kpiActions} size="xs" />
                  </span>
                  <span className="adm-kpi-val">{fmtNum(overview?.kpis?.actions24h)}</span>
                  <span className="adm-kpi-sub">
                    {fmtNum(overview?.kpis?.d1TableCount)} D1 tables · {fmtNum(overview?.kpis?.auditEntries)} audit rows
                  </span>
                </div>
              </div>

              <div className="adm-grid-2">
                <section className="adm-card">
                  <div className="adm-card-head">
                    <h2 className="adm-card-title">
                      🔐 Security &amp; Infra Posture
                      <AdminInfoDot
                        sectionKey="securityPosture"
                        size="xs"
                        onOpenGuide={openGuideSection}
                      />
                    </h2>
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
                    <h2 className="adm-card-title">
                      📊 Top Actions (Last 24h)
                      <AdminInfoDot sectionKey="topActions" size="xs" onOpenGuide={openGuideSection} />
                    </h2>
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
                              <td>
                                <EntityLink
                                  type="code"
                                  id={a.action}
                                  label={a.action}
                                  sublabel={`category: ${a.category} (${fmtNum(a.count)} in 24h)`}
                                  sourceTab="overview"
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                />
                              </td>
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
                    <h2 className="adm-card-title">
                      📱 AR Sensor &amp; Micro-Funnel Health (14d)
                      <AdminInfoDot
                        sectionKey="clientTelemetry"
                        size="xs"
                        onOpenGuide={openGuideSection}
                      />
                    </h2>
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
                  <h2 className="adm-card-title">
                    🧾 Recent Admin Audit Log
                    <AdminInfoDot sectionKey="recentAudit" size="xs" onOpenGuide={openGuideSection} />
                  </h2>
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
                      {(overview?.recentAudit || []).map((e) => {
                        const targetIsLand = /^GLAND-/i.test(String(e.targetId || ''));
                        const targetType = targetIsLand
                          ? 'land'
                          : e.targetType === 'user'
                            ? 'user'
                            : e.targetType === 'mcp_tool'
                              ? 'tool'
                              : e.targetType === 'sculpture'
                                ? 'sculpture'
                                : 'code';
                        return (
                          <tr key={e.id}>
                            <td>
                              <EntityLink
                                type="code"
                                id={`audit#${e.seq}`}
                                label={`#${e.seq}`}
                                sublabel={e.action}
                                sourceTab="overview"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
                            <td className="mono">{fmtTime(e.createdAt)}</td>
                            <td>
                              <EntityLink
                                type="user"
                                id={e.actorUserId || e.actorEmail}
                                label={e.actorEmail || e.actorUserId}
                                sublabel={`audit actor · ${e.action}`}
                                sourceTab="overview"
                                meta={{ userId: e.actorUserId }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={e.actorUserId ? () => openUser360(e.actorUserId) : null}
                              />
                            </td>
                            <td>
                              <EntityLink
                                type="code"
                                id={e.action}
                                label={e.action}
                                sourceTab="overview"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
                            <td>
                              {e.targetId ? (
                                <EntityLink
                                  type={targetType}
                                  id={e.targetId}
                                  label={e.targetId}
                                  sublabel={e.targetType || ''}
                                  sourceTab="overview"
                                  meta={targetIsLand ? { parcelId: e.targetId } : undefined}
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                  onInspect={
                                    targetIsLand
                                      ? () => openLand360(e.targetId)
                                      : e.targetType === 'user'
                                        ? () => openUser360(e.targetId)
                                        : null
                                  }
                                />
                              ) : (
                                e.targetType || '—'
                              )}
                            </td>
                            <td>{e.reason || '—'}</td>
                          </tr>
                        );
                      })}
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
                  <AdminInfoDot sectionKey="usersDirectory" size="xs" onOpenGuide={openGuideSection} />
                </h2>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={userRedact || usersData.redacted}
                    disabled={!can('admin:users:read')}
                    onChange={(e) => setUserRedact(e.target.checked)}
                  />
                  Mask PII (screen-share safe)
                  <AdminInfoDot {...ELEMENT_INFO_TIPS.maskPii} size="xs" />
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
                      <th>User &amp; Wallet</th>
                      <th>Email</th>
                      <th>Roles</th>
                      <th>Lands / Art</th>
                      <th>Agents / Queue</th>
                      <th>Passkeys</th>
                      <th>Strikes</th>
                      <th>Notes / Flag</th>
                      <th>Last Login</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usersData.users.map((u) => {
                      const flag = PROFILE_FLAG_META[u.flagStatus] || PROFILE_FLAG_META.normal;
                      return (
                        <tr
                          key={u.id}
                          className="is-clickable"
                          data-testid={`admin-user-row-${u.id}`}
                          onClick={() => openUser360(u.id)}
                        >
                          <td className="mono">{u.userNumber || '—'}</td>
                          <td>
                            <div>
                              <EntityLink
                                type={u.isAgent ? 'agent' : 'user'}
                                id={u.id}
                                label={u.displayName}
                                sublabel={u.email || u.walletAddress || ''}
                                sourceTab="users"
                                meta={{ userId: u.id, walletAddress: u.walletAddress }}
                                bold
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={() => openUser360(u.id)}
                                inspectTitle={`Open User 360° profile & notes for ${u.displayName}`}
                              />
                            </div>
                            {u.walletAddress && (
                              <div style={{ fontSize: 10.5, marginTop: 2 }}>
                                <EntityLink
                                  type="wallet"
                                  id={u.walletAddress}
                                  label={u.walletAddress}
                                  sublabel={`wallet of ${u.displayName}`}
                                  sourceTab="users"
                                  meta={{ userId: u.id }}
                                  mono
                                  truncate={18}
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                />
                              </div>
                            )}
                          </td>
                          <td>
                            {u.email ? (
                              <EntityLink
                                type="user"
                                id={u.email}
                                label={u.email}
                                sublabel={u.displayName}
                                sourceTab="users"
                                meta={{ userId: u.id }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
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
                          <td>
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                              {u.flagStatus && u.flagStatus !== 'normal' && (
                                <span className={`adm-pill ${flag.tone}`} style={{ fontSize: 10 }}>
                                  {flag.emoji} {flag.label}
                                </span>
                              )}
                              <button
                                type="button"
                                className={`adm-btn sm ${(u.notesCount || 0) > 0 ? 'primary' : ''}`}
                                data-testid={`admin-user-notes-btn-${u.id}`}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  openUser360(u.id, { tab: 'notes' });
                                }}
                                title="Jump straight to private admin comments on this user"
                              >
                                💬 {u.notesCount || 0}
                              </button>
                            </div>
                          </td>
                          <td className="mono">{fmtTime(u.lastLoginAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 3. LANDS, ART & QUEUE RESCUE */}
          {tab === 'lands' && (
            <section className="adm-card">
              <div className="adm-card-head">
                <div className="adm-subtabs" style={{ alignItems: 'center' }}>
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
                  <AdminInfoDot
                    sectionKey={
                      opsSubtab === 'queue'
                        ? 'queueSubtab'
                        : opsSubtab === 'sculptures'
                          ? 'sculpturesSubtab'
                          : opsSubtab === 'abuse'
                            ? 'abuseSubtab'
                            : 'landsSubtab'
                    }
                    size="xs"
                    onOpenGuide={openGuideSection}
                  />
                </div>
                {can('admin:media:offload') && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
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
                      {busyKey === 'offload' ? (
                        <SprayCanPendingLoader size={13} label="Offloading…" testId="admin-offload-spray-loader" />
                      ) : (
                        '☁️ Run R2 Offload Batch'
                      )}
                    </button>
                    <AdminInfoDot {...ELEMENT_INFO_TIPS.r2Offload} size="xs" />
                  </span>
                )}
              </div>

              <AdminInfoBox
                sectionKey="landsOpsHeader"
                visible={showInfoBoxes}
                compact
                onOpenGuide={openGuideSection}
              />

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  className="adm-input"
                  style={{ flex: 1 }}
                  placeholder="Optional audit reason for next freeze / hide / cancel / mute action…"
                  value={reasonDraft}
                  onChange={(e) => setReasonDraft(e.target.value)}
                />
                <AdminInfoDot {...ELEMENT_INFO_TIPS.sharedReason} size="xs" />
              </div>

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
                          <th>Notes / Flag</th>
                          <th>State</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {landsData.lands.map((l) => {
                          const lFlag = PROFILE_FLAG_META[l.flagStatus] || PROFILE_FLAG_META.normal;
                          return (
                            <tr
                              key={l.parcelId}
                              className="is-clickable"
                              data-testid={`admin-land-row-${l.parcelId}`}
                              onClick={() => openLand360(l.parcelId)}
                            >
                              <td>
                                <div>
                                  <EntityLink
                                    type="land"
                                    id={l.parcelId}
                                    label={l.displayName}
                                    sublabel={`${l.parcelId} · owner ${l.ownerHandle}`}
                                    sourceTab="lands"
                                    meta={{ parcelId: l.parcelId, ownerSub: l.ownerSub }}
                                    bold
                                    cartKeys={cartKeys}
                                    onToggleCart={toggleCartItem}
                                    onInspect={() => openLand360(l.parcelId)}
                                    inspectTitle={`Open Land 360° & admin notes for ${l.displayName}`}
                                  />
                                </div>
                                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', fontSize: 10.5, marginTop: 2 }}>
                                  <EntityLink
                                    type="land"
                                    id={l.parcelId}
                                    label={l.parcelId}
                                    sublabel={l.displayName}
                                    sourceTab="lands"
                                    mono
                                    cartKeys={cartKeys}
                                    onToggleCart={toggleCartItem}
                                  />
                                  {l.geohash && (
                                    <EntityLink
                                      type="code"
                                      id={l.geohash}
                                      label={l.geohash}
                                      sublabel={`geohash of ${l.parcelId}`}
                                      sourceTab="lands"
                                      mono
                                      cartKeys={cartKeys}
                                      onToggleCart={toggleCartItem}
                                    />
                                  )}
                                </div>
                              </td>
                              <td>
                                <EntityLink
                                  type="user"
                                  id={l.ownerSub || l.ownerHandle}
                                  label={l.ownerHandle}
                                  sublabel={`owner of ${l.displayName} (${l.parcelId})`}
                                  sourceTab="lands"
                                  meta={{ userId: l.ownerSub, parcelId: l.parcelId }}
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                  onInspect={l.ownerSub ? () => openUser360(l.ownerSub) : null}
                                  inspectTitle={`Open User 360° profile for ${l.ownerHandle}`}
                                />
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
                                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                                  {l.flagStatus && l.flagStatus !== 'normal' && (
                                    <span className={`adm-pill ${lFlag.tone}`} style={{ fontSize: 10 }}>
                                      {lFlag.emoji} {lFlag.label}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    className={`adm-btn sm ${(l.notesCount || 0) > 0 ? 'primary' : ''}`}
                                    data-testid={`admin-land-notes-btn-${l.parcelId}`}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      openLand360(l.parcelId, { tab: 'notes' });
                                    }}
                                    title="Jump straight to private admin comments on this land"
                                  >
                                    💬 {l.notesCount || 0}
                                  </button>
                                </div>
                              </td>
                              <td>
                                {l.frozen ? (
                                  <span className="adm-pill blue">FROZEN</span>
                                ) : (
                                  <span className="adm-pill teal">OPEN</span>
                                )}
                              </td>
                              <td onClick={(ev) => ev.stopPropagation()}>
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
                          );
                        })}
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
                              <EntityLink
                                type="code"
                                id={r.action}
                                label={r.action}
                                sublabel={`sig request ${r.id}`}
                                sourceTab="queue"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                              <div style={{ fontSize: 10, marginTop: 2 }}>
                                <EntityLink
                                  type="code"
                                  id={r.id}
                                  label={r.id}
                                  sublabel={`signature request (${r.status})`}
                                  sourceTab="queue"
                                  meta={{ parcelId: r.parcelId }}
                                  mono
                                  truncate={18}
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                />
                              </div>
                            </td>
                            <td>
                              <EntityLink
                                type="land"
                                id={r.parcelId || r.landName}
                                label={r.landName || r.parcelId}
                                sublabel={r.parcelId}
                                sourceTab="queue"
                                meta={{ parcelId: r.parcelId }}
                                bold
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={r.parcelId ? () => openLand360(r.parcelId) : null}
                              />
                              <div style={{ fontSize: 10.5, marginTop: 2 }}>
                                <EntityLink
                                  type="user"
                                  id={r.ownerSub || r.ownerHandle}
                                  label={r.ownerHandle}
                                  sublabel={`owner of ${r.landName || r.parcelId}`}
                                  sourceTab="queue"
                                  meta={{ userId: r.ownerSub }}
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                  onInspect={r.ownerSub ? () => openUser360(r.ownerSub) : null}
                                />
                              </div>
                            </td>
                            <td>
                              <EntityLink
                                type="agent"
                                id={r.agentName || r.requestedBy}
                                label={r.agentName || r.requestedBy}
                                sublabel={`requested ${r.action}`}
                                sourceTab="queue"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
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
                              <EntityLink
                                type="sculpture"
                                id={sc.id}
                                label={sc.title}
                                sublabel={`${sc.parcelId} · by ${sc.creatorName || 'creator'}`}
                                sourceTab="sculptures"
                                meta={{ parcelId: sc.parcelId }}
                                bold
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                              <div style={{ fontSize: 10, marginTop: 2 }}>
                                <EntityLink
                                  type="code"
                                  id={sc.id}
                                  label={sc.id}
                                  sublabel={sc.title}
                                  sourceTab="sculptures"
                                  mono
                                  truncate={22}
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                />
                              </div>
                            </td>
                            <td>
                              <EntityLink
                                type="land"
                                id={sc.parcelId}
                                label={sc.parcelId}
                                sourceTab="sculptures"
                                meta={{ parcelId: sc.parcelId }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={sc.parcelId ? () => openLand360(sc.parcelId) : null}
                              />
                            </td>
                            <td>
                              <EntityLink
                                type="user"
                                id={sc.creatorSub || sc.creatorName}
                                label={sc.creatorName || sc.creatorSub || '—'}
                                sublabel={sc.creatorEmail || ''}
                                sourceTab="sculptures"
                                meta={{ userId: sc.creatorSub }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={sc.creatorSub ? () => openUser360(sc.creatorSub) : null}
                              />
                            </td>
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
                              <td>
                                <EntityLink
                                  type={a.actorType === 'agent' ? 'agent' : 'user'}
                                  id={a.userId || a.actorKey}
                                  label={a.username ? `@${a.username}` : a.actorKey}
                                  sublabel={`L${level} · ${effStrikes} strikes (${a.lastScope || 'api'})`}
                                  sourceTab="abuse"
                                  meta={{ userId: a.userId, actorKey: a.actorKey }}
                                  bold
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                  onInspect={a.userId ? () => openUser360(a.userId) : null}
                                />
                                <div style={{ fontSize: 10, marginTop: 2 }}>
                                  <EntityLink
                                    type="code"
                                    id={a.actorKey}
                                    label={a.actorKey}
                                    sublabel="abuse actorKey"
                                    sourceTab="abuse"
                                    mono
                                    cartKeys={cartKeys}
                                    onToggleCart={toggleCartItem}
                                  />
                                </div>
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
              <section className="adm-card" data-testid="admin-ops-mcp-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    🔌 Read-Only Ops MCP Server
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.serverHeader}
                      onOpenGuide={openGuideSection}
                    />
                  </h2>
                  <span className={`adm-pill ${me.runtime?.opsMcpConfigured ? 'teal' : 'gold'}`}>
                    {me.runtime?.opsMcpConfigured ? 'Active · Service Auth' : 'Disabled until CF Access set'}
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.statusBadge}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                </div>
                <AdminInfoBox
                  sectionKey="opsMcp"
                  visible={showInfoBoxes}
                  onOpenGuide={openGuideSection}
                />

                {/* Compact spec pill bar where every concept carries its own rich "i" popover */}
                <div className="adm-mcp-spec-bar" data-testid="admin-ops-mcp-spec-bar">
                  <span className="adm-pill teal mono">
                    🌐{' '}
                    <EntityLink
                      type="code"
                      id="https://api.spray.land/api/admin/mcp"
                      label="POST /api/admin/mcp"
                      sublabel="Read-Only Ops MCP JSON-RPC 2.0 endpoint"
                      sourceTab="agents"
                      mono
                      cartKeys={cartKeys}
                      onToggleCart={toggleCartItem}
                    />
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.endpointChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill gold">
                    🪪 Service Auth Headers
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.serviceAuthChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill">
                    📌 Token Pinning
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.tokenPinningChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill pink">
                    🙈 PII &amp; Vault Redaction
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.redactionChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill teal">
                    ⛓️ SHA-256 Audited
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.auditChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill danger">
                    🧯 Error Codes
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.errorCodesChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                  <span className="adm-pill blue">
                    🔀 Ops vs Public MCP
                    <AdminInfoDot
                      {...OPS_MCP_INFO_ITEMS.publicVsOpsChip}
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </span>
                </div>

                <div className="adm-mcp-tools-grid">
                  {(me.opsMcpTools || []).map((t) => {
                    const doc = OPS_MCP_TOOL_DOCS[t.name] || {};
                    return (
                      <div
                        key={t.name}
                        className="adm-kpi adm-mcp-tool-card"
                        style={{ '--kpi-color': 'var(--blue)' }}
                      >
                        <div className="adm-card-head" style={{ gap: 4, flexWrap: 'nowrap' }}>
                          <EntityLink
                            type="tool"
                            id={t.name}
                            label={t.name}
                            sublabel={t.description}
                            sourceTab="agents"
                            mono
                            bold
                            cartKeys={cartKeys}
                            onToggleCart={toggleCartItem}
                          />
                          <AdminInfoDot
                            id={`mcp-tool-${t.name}`}
                            testId={`admin-idot-mcp-tool-${t.name}`}
                            icon={doc.icon || '🔌'}
                            tone={doc.tone || 'blue'}
                            size="xs"
                            title={t.name}
                            permission="CF Access Service Auth · readOnlyHint: true"
                            endpoint={`POST https://api.spray.land/api/admin/mcp → ${t.name}`}
                            summary={t.description}
                            chips={['👀 Read-only', '🙈 PII redacted', '⛓️ ops_mcp:* audited']}
                            bullets={[
                              ...(doc.whenToUse ? [`🎯 When to use: ${doc.whenToUse}`] : []),
                              ...(doc.returns ? [`📦 Returns: ${doc.returns}`] : []),
                              ...(Array.isArray(doc.params)
                                ? doc.params.map((p) => `⚙️ Param — ${p}`)
                                : []),
                              '🔒 Notes exclusion: Private admin-only comments are never returned.'
                            ]}
                            codeSnippet={
                              doc.example ? JSON.stringify(doc.example, null, 2) : ''
                            }
                            copyLabel="Copy JSON-RPC"
                            guideSection="agents"
                            onOpenGuide={openGuideSection}
                          />
                        </div>
                        <span className="adm-kpi-sub" style={{ fontSize: 10.5 }}>
                          {doc.icon || '👀'} Read-only · click name to add to Cart · tap <code>i</code> for schema
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="adm-card">
                <div className="adm-card-head">
                  <h2 className="adm-card-title">
                    🤖 Paired AI Agents (GLP-*){' '}
                    <span className="adm-pill mono">{fmtNum((agentsData.pairings || []).length)}</span>
                    <AdminInfoDot sectionKey="pairedAgents" size="xs" onOpenGuide={openGuideSection} />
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
                        <th>
                          Code{' '}
                          <AdminInfoDot
                            id="pairing-code-col"
                            icon="🔗"
                            tone="teal"
                            size="xs"
                            title="GLP-* Pairing Code"
                            summary="Robust code generated by a human property owner to connect a personal AI assistant via POST /api/mcp/pairings/connect and header X-Graffiland-Pairing-Code. Click any code to add it to your Agent Cart."
                          />
                        </th>
                        <th>Agent Name</th>
                        <th>Owner</th>
                        <th>Status</th>
                        <th>Last Active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(agentsData.pairings || []).map((p) => (
                        <tr key={p.code}>
                          <td>
                            <EntityLink
                              type="code"
                              id={p.code}
                              label={p.code}
                              sublabel={`pairing (${p.status}) · owner ${p.ownerHandle}`}
                              sourceTab="agents"
                              meta={{ code: p.code, ownerSub: p.ownerSub }}
                              mono
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                            />
                          </td>
                          <td>
                            {p.agentName ? (
                              <EntityLink
                                type="agent"
                                id={p.agentName}
                                label={p.agentName}
                                sublabel={`${p.code} · owner ${p.ownerHandle}`}
                                sourceTab="agents"
                                meta={{ code: p.code, ownerSub: p.ownerSub }}
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            <EntityLink
                              type="user"
                              id={p.ownerSub || p.ownerHandle}
                              label={p.ownerHandle}
                              sublabel={`owner of pairing ${p.code}`}
                              sourceTab="agents"
                              meta={{ userId: p.ownerSub }}
                              mono
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                              onInspect={p.ownerSub ? () => openUser360(p.ownerSub) : null}
                            />
                          </td>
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
                    <AdminInfoDot
                      sectionKey="autonomousStewards"
                      size="xs"
                      onOpenGuide={openGuideSection}
                    />
                  </h2>
                  <span className="adm-pill blue">Shares filter above</span>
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
                        <th>
                          Slots <AdminInfoDot {...ELEMENT_INFO_TIPS.stewardSlots} size="xs" />
                        </th>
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
                            <EntityLink
                              type="agent"
                              id={acc.agentId}
                              label={acc.name || 'Autonomous Steward'}
                              sublabel={`${acc.framework || 'custom'} · ${acc.usedSlots}/${acc.maxSlots} slots`}
                              sourceTab="agents"
                              meta={{ agentId: acc.agentId, walletAddress: acc.walletAddress }}
                              bold
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                            />
                            <div style={{ fontSize: 10, marginTop: 2 }}>
                              <EntityLink
                                type="code"
                                id={acc.agentId}
                                label={acc.agentId}
                                sublabel={acc.name || 'Autonomous Steward'}
                                sourceTab="agents"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </div>
                          </td>
                          <td>
                            <span className="adm-pill blue mono">{acc.framework || 'custom'}</span>
                          </td>
                          <td style={{ fontSize: 11 }}>
                            {acc.walletAddress ? (
                              <EntityLink
                                type="wallet"
                                id={acc.walletAddress}
                                label={acc.walletAddress}
                                sublabel={`wallet of ${acc.name || acc.agentId}`}
                                sourceTab="agents"
                                mono
                                truncate={16}
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            ) : (
                              '—'
                            )}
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
                  <AdminInfoDot sectionKey="actionStream" size="xs" onOpenGuide={openGuideSection} />
                </h2>
                <div className="adm-toolbar">
                  {can('admin:media:offload') && me.runtime?.basinConfigured && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className={`adm-btn sm primary${busyKey === 'basin' ? ' is-spray-pending' : ''}`}
                        disabled={busyKey === 'basin'}
                        onClick={() =>
                          runAction(
                            'basin',
                            () => adminApi.flushBasin(),
                            (r) => `Flushed ${r?.exported || 0} events to Cloudflare Basin pipeline.`
                          )
                        }
                      >
                        {busyKey === 'basin' ? (
                          <SprayCanPendingLoader size={13} label="Flushing…" testId="admin-basin-spray-loader" />
                        ) : (
                          '🌊 Flush to Basin'
                        )}
                      </button>
                      <AdminInfoDot {...ELEMENT_INFO_TIPS.basinFlush} size="xs" />
                    </span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
                    <AdminInfoDot {...ELEMENT_INFO_TIPS.csvExport} size="xs" />
                  </span>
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
                          <td>
                            <EntityLink
                              type="code"
                              id={ev.action}
                              label={ev.action}
                              sublabel={`${ev.category} · ${ev.status}`}
                              sourceTab="actions"
                              meta={{ parcelId: ev.parcelId }}
                              mono
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                            />
                          </td>
                          <td>
                            <EntityLink
                              type={ev.actorType === 'agent' ? 'agent' : 'user'}
                              id={ev.userId || ev.agentId || ev.actorLabel}
                              label={ev.actorLabel || ev.userId || ev.agentId || '—'}
                              sublabel={`${ev.actorType || 'user'} · ${ev.action}`}
                              sourceTab="actions"
                              meta={{ userId: ev.userId, agentId: ev.agentId }}
                              mono
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                              onInspect={ev.userId ? () => openUser360(ev.userId) : null}
                            />
                          </td>
                          <td>
                            {ev.parcelId ? (
                              <EntityLink
                                type="land"
                                id={ev.parcelId}
                                label={ev.parcelId}
                                sourceTab="actions"
                                meta={{ parcelId: ev.parcelId }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={() => openLand360(ev.parcelId)}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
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
                  <AdminInfoDot sectionKey="schemaVault" size="xs" onOpenGuide={openGuideSection} />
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
                          <td>
                            <EntityLink
                              type="code"
                              id={t.name}
                              label={t.name}
                              sublabel={`D1 table (${t.domain} · ${fmtNum(t.rowCount)} rows)`}
                              sourceTab="schema"
                              mono
                              bold
                              cartKeys={cartKeys}
                              onToggleCart={toggleCartItem}
                            />
                          </td>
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
                    <h2 className="adm-card-title">
                      👥 RBAC Role Assignments
                      <AdminInfoDot
                        sectionKey="rbacAssignments"
                        size="xs"
                        onOpenGuide={openGuideSection}
                      />
                    </h2>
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
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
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
                        <AdminInfoDot {...ELEMENT_INFO_TIPS.jitExpiry} size="xs" />
                        <button
                          type="submit"
                          className={`adm-btn primary${busyKey === 'grant-role' ? ' is-spray-pending' : ''}`}
                          disabled={busyKey === 'grant-role'}
                        >
                          {busyKey === 'grant-role' ? (
                            <SprayCanPendingLoader size={13} label="Granting…" testId="admin-grant-spray-loader" />
                          ) : (
                            'Grant'
                          )}
                        </button>
                      </div>
                    </form>
                  )}
                  {isSuperAdmin && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        className="adm-input"
                        style={{ flex: 1 }}
                        data-testid="admin-rbac-revoke-reason"
                        placeholder="Optional audit reason for next role revoke (e.g. rotated off on-call)…"
                        value={rbacRevokeReason}
                        onChange={(e) => setRbacRevokeReason(e.target.value)}
                      />
                      <AdminInfoDot {...ELEMENT_INFO_TIPS.revokeReason} size="xs" />
                    </div>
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
                            <td>
                              <EntityLink
                                type="user"
                                id={a.userId || a.email}
                                label={a.username ? `@${a.username}` : a.email || a.userId}
                                sublabel={`role: ${a.roleSlug} (${a.status})`}
                                sourceTab="access"
                                meta={{ userId: a.userId }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={a.userId ? () => openUser360(a.userId) : null}
                              />
                            </td>
                            <td>
                              <EntityLink
                                type="code"
                                id={a.roleSlug}
                                label={a.roleSlug}
                                sublabel={`RBAC assignment ${a.id}`}
                                sourceTab="access"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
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
                            <td>
                              <EntityLink
                                type="user"
                                id={a.grantedBy}
                                label={a.grantedBy}
                                sublabel="RBAC grantor"
                                sourceTab="access"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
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
                    <h2 className="adm-card-title">
                      📋 Least-Privilege Role Matrix
                      <AdminInfoDot sectionKey="roleMatrix" size="xs" onOpenGuide={openGuideSection} />
                    </h2>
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
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            {r.label}
                            <AdminInfoDot
                              id={`role-${r.slug}`}
                              icon="🎭"
                              tone="pink"
                              size="xs"
                              title={`${r.label} (${r.slug})`}
                              summary={r.description}
                              bullets={
                                Array.isArray(r.permissions) && r.permissions.length > 0
                                  ? [`Permissions (${r.permissions.length}): ${r.permissions.join(', ')}`]
                                  : []
                              }
                              guideSection="access"
                              onOpenGuide={openGuideSection}
                            />
                          </strong>
                          <EntityLink
                            type="code"
                            id={r.slug}
                            label={r.slug}
                            sublabel={r.label}
                            sourceTab="access"
                            mono
                            cartKeys={cartKeys}
                            onToggleCart={toggleCartItem}
                          />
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
                    <AdminInfoDot sectionKey="auditLog" size="xs" onOpenGuide={openGuideSection} />
                  </h2>
                  <div className="adm-toolbar">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
                      <AdminInfoDot {...ELEMENT_INFO_TIPS.verifyChain} size="xs" />
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
                      <AdminInfoDot {...ELEMENT_INFO_TIPS.csvExport} size="xs" />
                    </span>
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
                      {auditData.entries.map((e) => {
                        const targetIsLand = /^GLAND-/i.test(String(e.targetId || ''));
                        const targetType = targetIsLand
                          ? 'land'
                          : e.targetType === 'user'
                            ? 'user'
                            : e.targetType === 'mcp_tool'
                              ? 'tool'
                              : e.targetType === 'sculpture'
                                ? 'sculpture'
                                : 'code';
                        return (
                          <tr key={e.id}>
                            <td>
                              <EntityLink
                                type="code"
                                id={`audit#${e.seq}`}
                                label={`#${e.seq}`}
                                sublabel={e.action}
                                sourceTab="access"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
                            <td className="mono">{fmtTime(e.createdAt)}</td>
                            <td>
                              <EntityLink
                                type={e.actorType === 'service_token' ? 'agent' : 'user'}
                                id={e.actorUserId || e.actorEmail}
                                label={e.actorEmail || e.actorUserId}
                                sublabel={`${e.actorRole} · ${e.accessMode}`}
                                sourceTab="access"
                                meta={{ userId: e.actorUserId }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                                onInspect={
                                  e.actorType !== 'service_token' && e.actorUserId
                                    ? () => openUser360(e.actorUserId)
                                    : null
                                }
                              />
                              <div style={{ fontSize: 10, color: 'var(--muted)' }} className="mono">
                                {e.actorRole} · {e.accessMode}
                                {e.stepUpId ? ' · 🔑 step-up' : ''}
                              </div>
                            </td>
                            <td>
                              <EntityLink
                                type="code"
                                id={e.action}
                                label={e.action}
                                sourceTab="access"
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
                            <td>
                              {e.targetId ? (
                                <EntityLink
                                  type={targetType}
                                  id={e.targetId}
                                  label={e.targetId}
                                  sublabel={e.targetType || ''}
                                  sourceTab="access"
                                  meta={targetIsLand ? { parcelId: e.targetId } : undefined}
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={toggleCartItem}
                                  onInspect={
                                    targetIsLand
                                      ? () => openLand360(e.targetId)
                                      : e.targetType === 'user'
                                        ? () => openUser360(e.targetId)
                                        : null
                                  }
                                />
                              ) : (
                                e.targetType || '—'
                              )}
                            </td>
                            <td>{e.reason || '—'}</td>
                            <td>
                              <EntityLink
                                type="code"
                                id={String(e.entryHash || '')}
                                label={String(e.entryHash || '')}
                                sublabel={`audit #${e.seq} SHA-256 hash`}
                                sourceTab="access"
                                mono
                                truncate={12}
                                cartKeys={cartKeys}
                                onToggleCart={toggleCartItem}
                              />
                            </td>
                          </tr>
                        );
                      })}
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

      {/* User 360° Profile & Private Admin Notes Drawer */}
      <UserProfileDrawer
        dossier={selectedUser360}
        loading={user360Loading}
        initialSubtab={user360TabState.tab}
        openSeq={user360TabState.seq}
        currentUserId={me.user?.id || ''}
        can={can}
        showInfoBoxes={showInfoBoxes}
        cartKeys={cartKeys}
        onToggleCart={toggleCartItem}
        onClose={() => setSelectedUser360(null)}
        onOpenGuide={openGuideSection}
        onOpenLand={openLand360}
        onMuteUser={(u) =>
          runAction(
            `dmute:${u.id}`,
            () =>
              adminApi.muteAbuseActor(`user:${u.id}`, {
                durationHours: 24,
                suppressTicker: true,
                addStrikes: 5,
                note: 'Muted from User 360 drawer'
              }),
            `Muted ${u.displayName} for 24h`
          ).then(() => openUser360(u.id))
        }
        onClearStrikes={(u, actorKey) =>
          runAction(
            `dclr:${u.id}`,
            () => adminApi.clearAbuseActor(actorKey, 'Cleared from User 360 drawer'),
            `Cleared strikes for ${u.displayName}`
          ).then(() => openUser360(u.id))
        }
        onUpdateDossier={(updater) => {
          setSelectedUser360(updater);
          loadActiveTab();
        }}
        onFlash={flash}
      />

      {/* Land 360° Profile & Private Admin Notes Drawer */}
      <LandProfileDrawer
        dossier={selectedLand360}
        loading={land360Loading}
        initialSubtab={land360TabState.tab}
        openSeq={land360TabState.seq}
        currentUserId={me.user?.id || ''}
        can={can}
        cartKeys={cartKeys}
        onToggleCart={toggleCartItem}
        onClose={() => setSelectedLand360(null)}
        onOpenUser={openUser360}
        onOpenLand={openLand360}
        onToggleFreeze={(l) =>
          runAction(
            `dfrz:${l.parcelId}`,
            () =>
              adminApi.setLandFreeze(
                l.parcelId,
                !l.frozen,
                reasonDraft || (l.frozen ? 'Unfrozen in Land 360 drawer' : 'Frozen in Land 360 drawer')
              ),
            `${l.frozen ? 'Unfroze' : 'Froze'} ${l.parcelId}`
          ).then(() => openLand360(l.parcelId))
        }
        onPurgeOg={(parcelId) =>
          runAction(
            `dog:${parcelId}`,
            () => adminApi.purgeLandOg(parcelId),
            `Purged OG cache for ${parcelId}`
          )
        }
        onUpdateDossier={(updater) => {
          setSelectedLand360(updater);
          loadActiveTab();
        }}
        onFlash={flash}
      />

      {/* Operator Agent Cart & AI Prompt Compiler Drawer */}
      <AdminCartDrawer
        open={cartOpen}
        items={cartItems}
        canSeeFullPii={can('admin:users:read')}
        defaultRedactPii={userRedact}
        operatorLabel={me.user?.username ? `@${me.user.username}` : me.user?.email || ''}
        onClose={() => setCartOpen(false)}
        onRemoveItem={removeCartItem}
        onUpdateItemNote={updateCartItemNote}
        onClearCart={clearCart}
        onInspectUser={openUser360}
        onInspectLand={openLand360}
        onFlash={flash}
      />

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
