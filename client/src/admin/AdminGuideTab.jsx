import React, { useEffect, useMemo, useState } from 'react';
import AdminInfoBox from './AdminInfoBox.jsx';
import { ADMIN_GUIDE_ROLES, ADMIN_GUIDE_SECTIONS } from './adminGuideContent.js';

/**
 * Full interactive Operator Guide embedded inside `admin.spray.land`.
 * Broken up into clean, scannable emoji-coded cards with live search,
 * topic quick-jump chips, session readiness summary, and 1-click tab jumps.
 */
export default function AdminGuideTab({
  me,
  stepUpRem = 0,
  showInfoBoxes = true,
  onToggleInfoBoxes,
  focusSection = '',
  onJumpToTab
}) {
  const [query, setQuery] = useState('');
  const [activeTopic, setActiveTopic] = useState('all');

  useEffect(() => {
    if (!focusSection) return;
    setQuery('');
    setActiveTopic('all');
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`adm-guide-${focusSection}`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [focusSection]);

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ADMIN_GUIDE_SECTIONS.filter((sec) => {
      if (activeTopic !== 'all' && sec.id !== activeTopic) return false;
      if (!q) return true;
      if (
        sec.title.toLowerCase().includes(q) ||
        sec.subtitle.toLowerCase().includes(q) ||
        sec.id.toLowerCase().includes(q)
      ) {
        return true;
      }
      if (
        sec.showRoleMatrix &&
        ADMIN_GUIDE_ROLES.some(
          (r) =>
            r.slug.toLowerCase().includes(q) ||
            r.label.toLowerCase().includes(q) ||
            r.summary.toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      return sec.cards.some(
        (c) =>
          c.heading.toLowerCase().includes(q) ||
          c.items.some((item) => item.toLowerCase().includes(q))
      );
    });
  }, [query, activeTopic]);

  const permCount = me?.rbac?.permissions?.includes('*')
    ? 'All (*)'
    : String(me?.rbac?.permissions?.length || 0);

  return (
    <div className="adm-guide" data-testid="admin-guide-tab">
      <section className="adm-card adm-guide-hero">
        <div className="adm-card-head">
          <div>
            <h1 className="adm-card-title" style={{ fontSize: 16.5 }}>
              📖 SPRAY.LAND Admin Portal — Complete Operator Guide
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
              Clear, broken-up walkthrough of every tab, button, RBAC role, security guard, incident
              playbook, and error code inside <code>admin.spray.land</code>.
            </p>
          </div>
          {typeof onToggleInfoBoxes === 'function' && (
            <button
              type="button"
              className={`adm-btn sm ${showInfoBoxes ? 'primary' : ''}`}
              onClick={onToggleInfoBoxes}
            >
              ℹ️ Section Info Boxes: {showInfoBoxes ? 'ON' : 'OFF'}
            </button>
          )}
        </div>

        <AdminInfoBox sectionKey="guideTab" visible={showInfoBoxes} compact />

        {/* Live status strip reflecting THIS operator's current session */}
        <div className="adm-guide-status-grid">
          <div className="adm-guide-stat">
            <span className="adm-kpi-label">👤 Your Role</span>
            <span className="mono" style={{ fontWeight: 700, color: '#ffc2d7' }}>
              {me?.rbac?.primaryRole || 'admin'} ({permCount} perms)
            </span>
          </div>
          <div className="adm-guide-stat">
            <span className="adm-kpi-label">🌐 CF Access Gate</span>
            <span
              className="mono"
              style={{
                fontWeight: 700,
                color: me?.security?.cfAccessVerified ? '#9ffef0' : '#ffe7a3'
              }}
            >
              {me?.security?.cfAccessVerified ? '● Verified' : '○ Pending Secrets'}
            </span>
          </div>
          <div className="adm-guide-stat">
            <span className="adm-kpi-label">🔑 Passkey Step-Up</span>
            <span
              className="mono"
              style={{
                fontWeight: 700,
                color: stepUpRem > 0 ? '#9ffef0' : '#ffe7a3'
              }}
            >
              {stepUpRem > 0
                ? '🔓 Elevated (Active)'
                : me?.security?.passkeyCount > 0
                  ? `🔒 Locked (${me.security.passkeyCount} ${me.security.passkeyCount === 1 ? 'key' : 'keys'})`
                  : '⚠️ No Passkey Enrolled'}
            </span>
          </div>
          <div className="adm-guide-stat">
            <span className="adm-kpi-label">🔌 Ops MCP &amp; 🌊 Basin</span>
            <span className="mono" style={{ fontWeight: 700, color: '#bae6fd' }}>
              {me?.runtime?.opsMcpConfigured ? 'MCP ON' : 'MCP Off'} ·{' '}
              {me?.runtime?.basinConfigured ? 'Basin ON' : 'Basin Ready'}
            </span>
          </div>
        </div>

        {/* Search & quick-jump topic chips */}
        <div className="adm-toolbar">
          <input
            className="adm-input"
            style={{ flex: 1, minWidth: 220 }}
            data-testid="admin-guide-search"
            placeholder="🔍 Search guide topics, buttons, error codes, RBAC roles, playbooks…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="adm-btn sm" onClick={() => setQuery('')}>
              ✕ Clear
            </button>
          )}
        </div>

        <div className="adm-guide-pills" role="navigation" aria-label="Guide topics">
          <button
            type="button"
            className={`adm-btn sm ${activeTopic === 'all' ? 'primary' : ''}`}
            onClick={() => setActiveTopic('all')}
          >
            ✨ All Topics ({ADMIN_GUIDE_SECTIONS.length})
          </button>
          {ADMIN_GUIDE_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className={`adm-btn sm ${activeTopic === sec.id ? 'primary' : ''}`}
              onClick={() => setActiveTopic(sec.id)}
            >
              {sec.icon} {sec.title.split('&')[0].trim()}
            </button>
          ))}
        </div>
      </section>

      {filteredSections.length === 0 ? (
        <section className="adm-card" style={{ textAlign: 'center', color: 'var(--muted)' }}>
          <div>🔍 No guide topics matched &ldquo;{query}&rdquo;. Try another keyword.</div>
        </section>
      ) : (
        filteredSections.map((sec) => (
          <section
            key={sec.id}
            id={`adm-guide-${sec.id}`}
            data-testid={`admin-guide-section-${sec.id}`}
            className={`adm-card adm-guide-section tone-${sec.tone || 'teal'} ${
              focusSection === sec.id ? 'is-focused' : ''
            }`}
          >
            <div className="adm-card-head">
              <div>
                <h2 className="adm-card-title" style={{ fontSize: 15 }}>
                  <span>{sec.icon}</span>
                  <span>{sec.title}</span>
                </h2>
                <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--muted)' }}>
                  {sec.subtitle}
                </p>
              </div>
              {sec.targetTab && typeof onJumpToTab === 'function' && (
                <button
                  type="button"
                  className="adm-btn sm primary"
                  onClick={() => onJumpToTab(sec.targetTab)}
                >
                  Open {sec.icon} Tab →
                </button>
              )}
            </div>

            <div className="adm-guide-cards">
              {sec.cards.map((card) => (
                <div key={card.heading} className="adm-guide-block">
                  <h3 className="adm-guide-block-title">{card.heading}</h3>
                  <ul className="adm-guide-list">
                    {card.items.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            {sec.showRoleMatrix && (
              <div className="adm-guide-roles">
                <h3 className="adm-guide-block-title" style={{ marginBottom: 8 }}>
                  🎭 All 6 System RBAC Roles at a Glance
                </h3>
                <div className="adm-guide-role-grid">
                  {ADMIN_GUIDE_ROLES.map((role) => (
                    <div key={role.slug} className="adm-guide-role-card">
                      <div className="adm-card-head" style={{ gap: 6 }}>
                        <strong>
                          {role.emoji} {role.label}
                        </strong>
                        <span className={`adm-pill ${role.tone} mono`}>
                          {role.slug} · r{role.rank}
                        </span>
                      </div>
                      <p style={{ margin: '6px 0', fontSize: 11.5, color: 'var(--muted)' }}>
                        {role.summary}
                      </p>
                      <div className="adm-guide-role-cols">
                        <div>
                          <div className="adm-guide-mini-head ok">✅ Can Do</div>
                          <ul className="adm-guide-list compact">
                            {role.can.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <div className="adm-guide-mini-head no">⛔ Cannot Do</div>
                          <ul className="adm-guide-list compact">
                            {role.cannot.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}
