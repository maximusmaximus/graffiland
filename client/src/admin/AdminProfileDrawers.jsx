import React, { useState } from 'react';
import SprayCanPendingLoader from '../components/SprayCanPendingLoader.jsx';
import { adminApi } from './adminApi.js';
import EntityLink from './AdminEntityLink.jsx';
import AdminInfoBox from './AdminInfoBox.jsx';
import AdminInfoDot from './AdminInfoDot.jsx';
import { ELEMENT_INFO_TIPS } from './adminOpsMcpInfo.js';

const NOTE_ENTITY_RE =
  /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|GLAND-[A-Za-z0-9_-]{3,24}|GLP-[A-Za-z0-9-]{3,16}|0x[a-fA-F0-9]{40}|0x[a-fA-F0-9]{4,10}…[a-fA-F0-9]{4}|@[A-Za-z0-9_][A-Za-z0-9_.-]{1,31})/g;

/**
 * Splits private admin note text so inline GLAND-*, GLP-*, 0x wallets, emails,
 * and @handles render as clickable EntityLinks that load into the Agent Cart
 * (with optional 🔎 peek for lands).
 */
export function renderLinkedNoteBody(
  text,
  { cartKeys, onToggleCart, onOpenLand } = {}
) {
  const src = String(text || '');
  if (!src) return null;
  const out = [];
  let lastIdx = 0;
  NOTE_ENTITY_RE.lastIndex = 0;
  let m;
  let keyIdx = 0;
  while ((m = NOTE_ENTITY_RE.exec(src)) !== null) {
    let raw = m[0];
    const start = m.index;
    let trailing = '';
    // Keep sentence-ending punctuation outside @handles or emails
    while (raw.length > 2 && /[.,;:!?)]$/.test(raw)) {
      trailing = raw.slice(-1) + trailing;
      raw = raw.slice(0, -1);
    }
    if (start > lastIdx) {
      out.push(src.slice(lastIdx, start));
    }
    const upper = raw.toUpperCase();
    if (upper.startsWith('GLAND-')) {
      out.push(
        <EntityLink
          key={`ne-${keyIdx++}`}
          type="land"
          id={upper}
          label={upper}
          sublabel="mentioned in admin note"
          sourceTab="admin-note"
          mono
          cartKeys={cartKeys}
          onToggleCart={onToggleCart}
          onInspect={onOpenLand ? () => onOpenLand(upper) : null}
          inspectTitle={`Open Land 360° & notes for ${upper}`}
        />
      );
    } else if (upper.startsWith('GLP-')) {
      out.push(
        <EntityLink
          key={`ne-${keyIdx++}`}
          type="agent"
          id={upper}
          label={upper}
          sublabel="pairing code in admin note"
          sourceTab="admin-note"
          mono
          cartKeys={cartKeys}
          onToggleCart={onToggleCart}
        />
      );
    } else if (raw.startsWith('0x') || raw.startsWith('0X')) {
      const shortLbl = raw.length > 16 ? `${raw.slice(0, 6)}…${raw.slice(-4)}` : raw;
      out.push(
        <EntityLink
          key={`ne-${keyIdx++}`}
          type="wallet"
          id={raw}
          label={shortLbl}
          sublabel={raw}
          sourceTab="admin-note"
          mono
          cartKeys={cartKeys}
          onToggleCart={onToggleCart}
        />
      );
    } else if (raw.startsWith('@')) {
      out.push(
        <EntityLink
          key={`ne-${keyIdx++}`}
          type="user"
          id={raw}
          label={raw}
          sublabel="mentioned in admin note"
          sourceTab="admin-note"
          mono
          cartKeys={cartKeys}
          onToggleCart={onToggleCart}
        />
      );
    } else if (raw.includes('@')) {
      out.push(
        <EntityLink
          key={`ne-${keyIdx++}`}
          type="email"
          id={raw}
          label={raw}
          sublabel="mentioned in admin note"
          sourceTab="admin-note"
          mono
          cartKeys={cartKeys}
          onToggleCart={onToggleCart}
        />
      );
    } else {
      out.push(raw);
    }
    if (trailing) out.push(trailing);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < src.length) {
    out.push(src.slice(lastIdx));
  }
  return out;
}

export const PROFILE_FLAG_META = Object.freeze({
  normal: { label: 'Normal', emoji: '⚪', tone: '' },
  vip: { label: 'VIP', emoji: '⭐', tone: 'gold' },
  verified_creator: { label: 'Verified', emoji: '✅', tone: 'teal' },
  watch: { label: 'Watch', emoji: '👁️', tone: 'blue' },
  restricted: { label: 'Restricted', emoji: '⛔', tone: 'danger' },
  escalated: { label: 'Escalated', emoji: '🚨', tone: 'pink' }
});

const NOTE_CATEGORIES = [
  ['general', '💬 General'],
  ['trust_safety', '🛡️ Trust & Safety'],
  ['support', '🎧 Support'],
  ['vip', '⭐ VIP / Partner'],
  ['dispute', '⚖️ Dispute / DMCA'],
  ['watch', '👁️ Watchlist'],
  ['handoff', '🤝 Shift Handoff'],
  ['billing', '💎 Economy / Royalties']
];

const NOTE_SEVERITIES = [
  ['info', 'ℹ️ Info', 'blue'],
  ['warn', '⚠️ Warning', 'gold'],
  ['critical', '🚨 Critical', 'danger']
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

/**
 * Editable admin-only profile flag, tags, and pinned summary bar (Users & Lands).
 */
function AdminProfileMetaCard({
  targetType,
  targetId,
  initialMeta,
  canWrite,
  onSaved,
  onFlash
}) {
  const tagsDep = (initialMeta?.tags || []).join(', ');
  const syncKey = `${targetType}:${targetId}:${initialMeta?.updatedAt || ''}:${initialMeta?.flagStatus || 'normal'}:${tagsDep}:${initialMeta?.internalSummary || ''}`;
  const [trackedSyncKey, setTrackedSyncKey] = useState(syncKey);
  const [flagStatus, setFlagStatus] = useState(initialMeta?.flagStatus || 'normal');
  const [tagsText, setTagsText] = useState(tagsDep);
  const [summary, setSummary] = useState(initialMeta?.internalSummary || '');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  if (syncKey !== trackedSyncKey) {
    setTrackedSyncKey(syncKey);
    setFlagStatus(initialMeta?.flagStatus || 'normal');
    setTagsText(tagsDep);
    setSummary(initialMeta?.internalSummary || '');
    setEditing(false);
  }

  const flagInfo = PROFILE_FLAG_META[flagStatus] || PROFILE_FLAG_META.normal;
  const parsedTags = tagsText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  async function handleSave(ev) {
    ev.preventDefault();
    setSaving(true);
    try {
      const res = await adminApi.updateProfileMeta({
        targetType,
        targetId,
        flagStatus,
        tags: tagsText,
        internalSummary: summary
      });
      onSaved?.(res?.meta);
      setEditing(false);
      onFlash?.('Saved private admin profile status.', 'ok');
    } catch (err) {
      onFlash?.(err?.message || 'Could not save profile status', 'err');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="adm-card adm-internal-card" data-testid={`admin-meta-card-${targetType}`}>
      <div className="adm-card-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12 }}>🔒 Internal Admin Status</strong>
          <span className={`adm-pill ${flagInfo.tone}`}>
            {flagInfo.emoji} {flagInfo.label}
          </span>
          <AdminInfoDot
            id={`meta-${targetType}`}
            icon="🏷️"
            tone="purple"
            size="xs"
            title="Admin-Only Profile Status & Tags"
            summary="Status flags, tags, and internal summaries are visible ONLY to other verified admins in admin.spray.land — never shown to regular users or Ops MCP bots."
          />
        </div>
        {canWrite && (
          <button
            type="button"
            className="adm-btn sm"
            data-testid={`admin-meta-edit-btn-${targetType}`}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? 'Cancel' : '✏️ Edit Status'}
          </button>
        )}
      </div>

      {!editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          {summary ? (
            <div style={{ color: '#dbeafe' }}>{summary}</div>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 11.5 }}>
              No internal summary set yet.
            </div>
          )}
          {parsedTags.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {parsedTags.map((t) => (
                <span key={t} className="adm-pill blue mono" style={{ fontSize: 10 }}>
                  #{t}
                </span>
              ))}
            </div>
          )}
          {initialMeta?.updatedAt && (
            <div style={{ fontSize: 10, color: 'var(--muted)' }} className="mono">
              Updated {fmtTime(initialMeta.updatedAt)} by {initialMeta.updatedBy || 'admin'}
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <select
              className="adm-select"
              data-testid={`admin-meta-flag-select-${targetType}`}
              value={flagStatus}
              onChange={(ev) => setFlagStatus(ev.target.value)}
            >
              {Object.entries(PROFILE_FLAG_META).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.emoji} {v.label}
                </option>
              ))}
            </select>
            <input
              className="adm-input"
              data-testid={`admin-meta-tags-input-${targetType}`}
              placeholder="Tags (comma-separated, e.g. vip, qa)"
              value={tagsText}
              onChange={(ev) => setTagsText(ev.target.value)}
            />
          </div>
          <textarea
            className="adm-input adm-textarea"
            rows={2}
            maxLength={500}
            data-testid={`admin-meta-summary-input-${targetType}`}
            placeholder="Pinned internal summary for other admins (max 500 chars)…"
            value={summary}
            onChange={(ev) => setSummary(ev.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="submit"
              className={`adm-btn sm primary${saving ? ' is-spray-pending' : ''}`}
              disabled={saving}
            >
              {saving ? (
                <SprayCanPendingLoader size={13} label="Saving…" testId={`admin-meta-save-spray-${targetType}`} />
              ) : (
                '💾 Save Status'
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * Reusable Admin-Only Internal Comments timeline & composer for Users and Lands.
 */
export function AdminNotesPanel({
  targetType,
  targetId,
  notes = [],
  currentUserId = '',
  canWrite = false,
  canModerateAll = false,
  cartKeys,
  onToggleCart,
  onOpenLand = null,
  onNotesChange,
  onFlash
}) {
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('general');
  const [severity, setSeverity] = useState('info');
  const [tagsText, setTagsText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [filterCat, setFilterCat] = useState('all');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editCat, setEditCat] = useState('general');
  const [editSev, setEditSev] = useState('info');

  const visibleNotes =
    filterCat === 'all' ? notes : notes.filter((n) => n.category === filterCat);

  async function handleCreate(ev) {
    ev.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      const res = await adminApi.createNote({
        targetType,
        targetId,
        category,
        severity,
        body: body.trim(),
        tags: tagsText,
        pinned
      });
      if (res?.note) {
        const next = [res.note, ...notes].sort(
          (a, b) => Number(b.pinned) - Number(a.pinned) || String(b.createdAt).localeCompare(String(a.createdAt))
        );
        onNotesChange?.(next);
      }
      setBody('');
      setTagsText('');
      setPinned(false);
      setSeverity('info');
      onFlash?.('Added private admin comment (audited).', 'ok');
    } catch (err) {
      onFlash?.(err?.message || 'Could not post comment', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePin(note) {
    setBusy(true);
    try {
      const res = await adminApi.updateNote(note.id, { pinned: !note.pinned });
      if (res?.note) {
        const next = notes
          .map((n) => (n.id === note.id ? res.note : n))
          .sort(
            (a, b) => Number(b.pinned) - Number(a.pinned) || String(b.createdAt).localeCompare(String(a.createdAt))
          );
        onNotesChange?.(next);
      }
    } catch (err) {
      onFlash?.(err?.message || 'Could not toggle pin', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit(noteId) {
    if (!editBody.trim()) return;
    setBusy(true);
    try {
      const res = await adminApi.updateNote(noteId, {
        body: editBody.trim(),
        category: editCat,
        severity: editSev
      });
      if (res?.note) {
        onNotesChange?.(notes.map((n) => (n.id === noteId ? res.note : n)));
      }
      setEditingId('');
      onFlash?.('Updated admin comment.', 'ok');
    } catch (err) {
      onFlash?.(err?.message || 'Could not update comment', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(noteId) {
    setBusy(true);
    try {
      await adminApi.deleteNote(noteId);
      onNotesChange?.(notes.filter((n) => n.id !== noteId));
      onFlash?.('Deleted admin comment (soft-deleted & audited).', 'warn');
    } catch (err) {
      onFlash?.(err?.message || 'Could not delete comment', 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid={`admin-notes-panel-${targetType}`}>
      <div className="adm-banner adm-private-banner">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          🔒 <strong>Admin-Only Comments</strong> — visible strictly to other verified admins (hidden
          from regular users &amp; Ops MCP bots).
          <AdminInfoDot {...ELEMENT_INFO_TIPS.adminNotes} size="xs" />
        </span>
      </div>

      {canWrite ? (
        <form onSubmit={handleCreate} className="adm-card" style={{ gap: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <select
              className="adm-select"
              data-testid={`admin-note-category-${targetType}`}
              value={category}
              onChange={(ev) => setCategory(ev.target.value)}
            >
              {NOTE_CATEGORIES.map(([val, lbl]) => (
                <option key={val} value={val}>
                  {lbl}
                </option>
              ))}
            </select>
            <select
              className="adm-select"
              data-testid={`admin-note-severity-${targetType}`}
              value={severity}
              onChange={(ev) => setSeverity(ev.target.value)}
            >
              {NOTE_SEVERITIES.map(([val, lbl]) => (
                <option key={val} value={val}>
                  {lbl}
                </option>
              ))}
            </select>
          </div>
          <textarea
            className="adm-input adm-textarea"
            rows={3}
            maxLength={2000}
            required
            data-testid={`admin-note-body-${targetType}`}
            placeholder={`Write an internal comment on this ${targetType} for other admins…`}
            value={body}
            onChange={(ev) => setBody(ev.target.value)}
          />
          <div className="adm-toolbar" style={{ justifyContent: 'space-between' }}>
            <input
              className="adm-input"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="Optional tags (comma-separated, e.g. verified, ticket-412)"
              value={tagsText}
              onChange={(ev) => setTagsText(ev.target.value)}
            />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                data-testid={`admin-note-pin-${targetType}`}
                checked={pinned}
                onChange={(ev) => setPinned(ev.target.checked)}
              />
              📌 Pin
            </label>
            <button
              type="submit"
              className={`adm-btn sm primary${busy ? ' is-spray-pending' : ''}`}
              data-testid={`admin-note-submit-${targetType}`}
              disabled={busy || !body.trim()}
            >
              {busy ? (
                <SprayCanPendingLoader size={13} label="Posting…" testId={`admin-note-post-spray-${targetType}`} />
              ) : (
                '💬 Post Note'
              )}
            </button>
          </div>
          <div style={{ fontSize: 10, color: 'var(--muted)', textAlign: 'right' }} className="mono">
            {body.length} / 2,000 chars
          </div>
        </form>
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
          👀 Read-only role: you can view private admin comments, but posting requires{' '}
          <code>admin:notes:write</code>.
        </div>
      )}

      {notes.length > 0 && (
        <div className="adm-toolbar">
          <button
            type="button"
            className={`adm-btn sm ${filterCat === 'all' ? 'primary' : ''}`}
            onClick={() => setFilterCat('all')}
          >
            All ({notes.length})
          </button>
          {NOTE_CATEGORIES.filter(([val]) => notes.some((n) => n.category === val)).map(
            ([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`adm-btn sm ${filterCat === val ? 'primary' : ''}`}
                onClick={() => setFilterCat(val)}
              >
                {lbl} ({notes.filter((n) => n.category === val).length})
              </button>
            )
          )}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {visibleNotes.map((n) => {
          const sevInfo = NOTE_SEVERITIES.find(([k]) => k === n.severity) || NOTE_SEVERITIES[0];
          const catInfo = NOTE_CATEGORIES.find(([k]) => k === n.category) || NOTE_CATEGORIES[0];
          const isAuthor = currentUserId && n.authorUserId === currentUserId;
          const canEditOrDelete = canWrite && (isAuthor || canModerateAll);
          const isEditing = editingId === n.id;

          return (
            <article
              key={n.id}
              data-testid={`admin-note-card-${n.id}`}
              className={`adm-note-item sev-${n.severity || 'info'} ${n.pinned ? 'is-pinned' : ''}`}
            >
              <div className="adm-note-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  {n.pinned && <span className="adm-pill gold">📌 Pinned</span>}
                  <span className={`adm-pill ${sevInfo[2]}`}>{sevInfo[1]}</span>
                  <span className="adm-pill">{catInfo[1]}</span>
                  <EntityLink
                    type="user"
                    id={n.authorUserId || n.authorLabel}
                    label={n.authorLabel || 'admin'}
                    sublabel={`admin · ${n.authorRole}`}
                    meta={{ userId: n.authorUserId }}
                    mono
                    cartKeys={cartKeys}
                    onToggleCart={onToggleCart}
                  />
                  <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                    ({n.authorRole})
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                    {fmtTime(n.createdAt)}
                    {n.editedAt ? ' · edited' : ''}
                  </span>
                  {canWrite && (
                    <button
                      type="button"
                      className="adm-info-link"
                      title={n.pinned ? 'Unpin note' : 'Pin note to top'}
                      onClick={() => handleTogglePin(n)}
                    >
                      {n.pinned ? 'Unpin' : '📌'}
                    </button>
                  )}
                  {canEditOrDelete && !isEditing && (
                    <>
                      <button
                        type="button"
                        className="adm-info-link"
                        title="Edit comment"
                        onClick={() => {
                          setEditingId(n.id);
                          setEditBody(n.body);
                          setEditCat(n.category);
                          setEditSev(n.severity);
                        }}
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        className="adm-info-link"
                        title="Delete comment (soft-delete)"
                        onClick={() => handleDelete(n.id)}
                      >
                        🗑️
                      </button>
                    </>
                  )}
                </div>
              </div>

              {!isEditing ? (
                <p className="adm-note-body">
                  {renderLinkedNoteBody(n.body, { cartKeys, onToggleCart, onOpenLand })}
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      className="adm-select"
                      value={editCat}
                      onChange={(ev) => setEditCat(ev.target.value)}
                    >
                      {NOTE_CATEGORIES.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                    <select
                      className="adm-select"
                      value={editSev}
                      onChange={(ev) => setEditSev(ev.target.value)}
                    >
                      {NOTE_SEVERITIES.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    className="adm-input adm-textarea"
                    rows={3}
                    value={editBody}
                    onChange={(ev) => setEditBody(ev.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="adm-btn sm"
                      onClick={() => setEditingId('')}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      disabled={busy}
                      onClick={() => handleSaveEdit(n.id)}
                    >
                      💾 Save
                    </button>
                  </div>
                </div>
              )}

              {Array.isArray(n.tags) && n.tags.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {n.tags.map((t) => (
                    <span key={t} className="adm-pill blue mono" style={{ fontSize: 10 }}>
                      #{t}
                    </span>
                  ))}
                </div>
              )}
            </article>
          );
        })}

        {visibleNotes.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '12px 4px' }}>
            No admin comments yet on this {targetType}. Add the first handoff, watchlist, or VIP note
            above.
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Full robust User 360° Profile & Admin Notes Drawer.
 */
export function UserProfileDrawer({
  dossier,
  loading,
  initialSubtab = 'overview',
  openSeq = 0,
  currentUserId,
  can,
  showInfoBoxes,
  cartKeys,
  onToggleCart,
  onClose,
  onOpenGuide,
  onOpenLand,
  onMuteUser,
  onClearStrikes,
  onUpdateDossier,
  onFlash
}) {
  const currentUserKey = dossier?.user?.id ? `${dossier.user.id}:${initialSubtab}:${openSeq}` : '';
  const [trackedKey, setTrackedKey] = useState(currentUserKey);
  const [subtab, setSubtab] = useState(initialSubtab || 'overview'); // overview | notes | activity
  if (currentUserKey !== trackedKey) {
    setTrackedKey(currentUserKey);
    if (currentUserKey) setSubtab(initialSubtab || 'overview');
  }

  if (!dossier && !loading) return null;
  const u = dossier?.user;
  const notes = dossier?.internalNotes || [];

  return (
    <div
      className="adm-drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="User 360 detail drawer"
      data-testid="admin-user-360-drawer"
    >
      <div className="adm-drawer adm-drawer-wide" onClick={(ev) => ev.stopPropagation()}>
        <div className="adm-card-head">
          <div style={{ minWidth: 0 }}>
            <h2 className="adm-card-title" style={{ fontSize: 16 }}>
              {loading ? (
                <SprayCanPendingLoader size={18} label="Loading dossier…" testId="admin-user-dossier-spray-loader" />
              ) : (
                <>
                  <span>👤</span>
                  <EntityLink
                    type="user"
                    id={u.id}
                    label={u.displayName}
                    sublabel={u.email || `#${u.userNumber}`}
                    meta={{ userId: u.id, walletAddress: u.walletAddress }}
                    bold
                    cartKeys={cartKeys}
                    onToggleCart={onToggleCart}
                  />
                  <AdminInfoDot sectionKey="user360Drawer" size="xs" onOpenGuide={onOpenGuide} />
                </>
              )}
            </h2>
            {u && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, fontSize: 11 }}>
                {u.email && (
                  <EntityLink
                    type="user"
                    id={u.email}
                    label={u.email}
                    sublabel={`email of ${u.displayName}`}
                    meta={{ userId: u.id }}
                    mono
                    cartKeys={cartKeys}
                    onToggleCart={onToggleCart}
                  />
                )}
                <span className="mono" style={{ color: 'var(--muted)' }}>
                  #{u.userNumber || '—'}
                </span>
                <EntityLink
                  type="code"
                  id={u.id}
                  label={u.id}
                  sublabel={`userId of ${u.displayName}`}
                  meta={{ userId: u.id }}
                  mono
                  cartKeys={cartKeys}
                  onToggleCart={onToggleCart}
                />
              </div>
            )}
          </div>
          <button type="button" className="adm-btn sm" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        {dossier && u && (
          <>
            <AdminInfoBox
              sectionKey="user360Drawer"
              visible={showInfoBoxes}
              compact
              onOpenGuide={(sec) => {
                onClose?.();
                onOpenGuide?.(sec);
              }}
            />

            <div className="adm-subtabs">
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'overview' ? 'primary' : ''}`}
                data-testid="user-drawer-tab-overview"
                onClick={() => setSubtab('overview')}
              >
                📋 Profile &amp; Assets
              </button>
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'notes' ? 'primary' : ''}`}
                data-testid="user-drawer-tab-notes"
                onClick={() => setSubtab('notes')}
              >
                💬 Admin Notes ({notes.length})
              </button>
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'activity' ? 'primary' : ''}`}
                data-testid="user-drawer-tab-activity"
                onClick={() => setSubtab('activity')}
              >
                📡 Activity ({(dossier.recentActions || []).length})
              </button>
            </div>

            {subtab === 'overview' && (
              <>
                <AdminProfileMetaCard
                  targetType="user"
                  targetId={u.id}
                  initialMeta={dossier.adminMeta}
                  canWrite={can('admin:notes:write')}
                  onSaved={(nextMeta) =>
                    onUpdateDossier?.((prev) => (prev ? { ...prev, adminMeta: nextMeta } : prev))
                  }
                  onFlash={onFlash}
                />

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {u.walletAddress && (
                    <span className="adm-pill mono">
                      👛{' '}
                      <EntityLink
                        type="wallet"
                        id={u.walletAddress}
                        label={u.walletAddress}
                        sublabel={`embedded wallet of ${u.displayName}`}
                        meta={{ userId: u.id }}
                        mono
                        cartKeys={cartKeys}
                        onToggleCart={onToggleCart}
                      />
                    </span>
                  )}
                  {u.customPayoutAddress && (
                    <span className="adm-pill blue mono">
                      💸 Payout:{' '}
                      <EntityLink
                        type="wallet"
                        id={u.customPayoutAddress}
                        label={u.customPayoutAddress}
                        sublabel={`custom payout of ${u.displayName}`}
                        meta={{ userId: u.id }}
                        mono
                        cartKeys={cartKeys}
                        onToggleCart={onToggleCart}
                      />
                    </span>
                  )}
                  <span className="adm-pill teal mono">
                    🔑 {(dossier.passkeys || []).length} Passkey(s)
                  </span>
                  <span className="adm-pill">
                    {u.profilePublic !== false ? '🌍 Public Profile' : '🔒 Private Profile'}
                  </span>
                  {(dossier.rbac?.roles || []).map((r) => (
                    <span key={r} className="adm-pill pink mono">
                      {r}
                    </span>
                  ))}
                  <button
                    type="button"
                    className="adm-btn sm"
                    onClick={() =>
                      onToggleCart?.({
                        type: 'user',
                        id: u.id,
                        label: u.displayName,
                        sublabel: u.email || u.walletAddress || '',
                        sourceTab: 'users',
                        meta: { userId: u.id, walletAddress: u.walletAddress }
                      })
                    }
                  >
                    🛒 Stage User
                  </button>
                  {can('admin:moderate') && (
                    <button
                      type="button"
                      className="adm-btn sm danger"
                      onClick={() => onMuteUser?.(u)}
                    >
                      Mute 24h
                    </button>
                  )}
                  {can('admin:moderate:clear') && (dossier.abuseStrikes || []).length > 0 && (
                    <button
                      type="button"
                      className="adm-btn sm primary"
                      onClick={() => onClearStrikes?.(u, dossier.abuseStrikes[0].actor_key)}
                    >
                      Clear Strikes
                    </button>
                  )}
                </div>

                {(u.bio || u.createdAt || u.lastLoginAt) && (
                  <div className="adm-card" style={{ gap: 6, fontSize: 12 }}>
                    {u.bio && <div style={{ color: '#dbeafe' }}>&ldquo;{u.bio}&rdquo;</div>}
                    <div
                      className="mono"
                      style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 11, color: 'var(--muted)' }}
                    >
                      <span>📅 Joined: {fmtTime(u.createdAt)}</span>
                      <span>🕒 Last Login: {fmtTime(u.lastLoginAt)}</span>
                      <span>🤖 Agent Names: {u.showAgentNames ? 'Shown' : 'Hidden'}</span>
                    </div>
                  </div>
                )}

                <div className="adm-kpi-grid">
                  <div className="adm-kpi">
                    <span className="adm-kpi-label">Lands</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {(dossier.lands || []).length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--pink)' }}>
                    <span className="adm-kpi-label">Artworks</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {(dossier.sculptures || []).length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                    <span className="adm-kpi-label">AI Pairings</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {(dossier.pairings || []).length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                    <span className="adm-kpi-label">Tried Features</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {(dossier.triedFeatures || []).length}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': '#a78bfa' }}>
                    <span className="adm-kpi-label">Admin Notes</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {notes.length}
                    </span>
                  </div>
                </div>

                <div className="adm-card">
                  <h3 className="adm-card-title">🗺️ Owned Lands ({(dossier.lands || []).length})</h3>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {(dossier.lands || []).map((l) => (
                      <div key={l.parcelId} className="adm-pill blue" style={{ gap: 6, padding: '4px 9px' }}>
                        <EntityLink
                          type="land"
                          id={l.parcelId}
                          label={`${l.name} (${l.sculptureCount})`}
                          sublabel={`${l.parcelId}${l.frozen ? ' · FROZEN' : ''}`}
                          meta={{ parcelId: l.parcelId, ownerSub: u.id }}
                          cartKeys={cartKeys}
                          onToggleCart={onToggleCart}
                          onInspect={onOpenLand ? () => onOpenLand(l.parcelId) : null}
                          inspectTitle={`Open Land 360° & Notes for ${l.name}`}
                        />
                        <a
                          href={`https://spray.land/?parcel=${encodeURIComponent(l.parcelId)}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--muted)', textDecoration: 'none', fontSize: 11 }}
                          title="Open live on spray.land"
                        >
                          ↗
                        </a>
                      </div>
                    ))}
                    {(dossier.lands || []).length === 0 && (
                      <span style={{ color: 'var(--muted)', fontSize: 12 }}>None</span>
                    )}
                  </div>
                </div>

                {(dossier.sculptures || []).length > 0 && (
                  <div className="adm-card">
                    <h3 className="adm-card-title">🗿 Artworks ({dossier.sculptures.length})</h3>
                    <div className="adm-table-wrap">
                      <table className="adm-table">
                        <thead>
                          <tr>
                            <th>Artwork</th>
                            <th>Land</th>
                            <th>PoL</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dossier.sculptures.slice(0, 15).map((sc) => (
                            <tr key={sc.id}>
                              <td>
                                <EntityLink
                                  type="sculpture"
                                  id={sc.id}
                                  label={sc.title}
                                  sublabel={sc.parcelId}
                                  meta={{ parcelId: sc.parcelId }}
                                  cartKeys={cartKeys}
                                  onToggleCart={onToggleCart}
                                />
                              </td>
                              <td>
                                <EntityLink
                                  type="land"
                                  id={sc.parcelId}
                                  label={sc.parcelId}
                                  mono
                                  cartKeys={cartKeys}
                                  onToggleCart={onToggleCart}
                                  onInspect={onOpenLand ? () => onOpenLand(sc.parcelId) : null}
                                />
                              </td>
                              <td className="mono">{sc.polScore ?? '—'}</td>
                              <td>
                                <span className={`adm-pill ${sc.hidden ? 'danger' : 'teal'}`}>
                                  {sc.hidden ? 'HIDDEN' : 'LIVE'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {(dossier.pairings || []).length > 0 && (
                  <div className="adm-card">
                    <h3 className="adm-card-title">🤖 Paired AI Agents ({dossier.pairings.length})</h3>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {dossier.pairings.map((p) => (
                        <div key={p.code} className="adm-pill" style={{ gap: 6, padding: '4px 9px' }}>
                          <EntityLink
                            type="agent"
                            id={p.code}
                            label={p.agentName || p.code}
                            sublabel={`${p.code} · ${p.status}`}
                            meta={{ code: p.code, ownerSub: u.id }}
                            mono
                            cartKeys={cartKeys}
                            onToggleCart={onToggleCart}
                          />
                          <span className={`adm-pill ${p.status === 'connected' ? 'teal' : 'gold'}`}>
                            {p.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(dossier.passkeys || []).length > 0 && (
                  <div className="adm-card">
                    <h3 className="adm-card-title">🔑 Hardware Passkeys ({dossier.passkeys.length})</h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5 }}>
                      {dossier.passkeys.map((pk) => (
                        <div
                          key={pk.id}
                          style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                        >
                          <span>
                            <strong>{pk.deviceLabel || 'Passkey'}</strong>{' '}
                            <span className="mono" style={{ color: 'var(--muted)' }}>
                              ({pk.rpId || 'spray.land'})
                            </span>
                          </span>
                          <span className="mono" style={{ color: 'var(--muted)' }}>
                            uses: {pk.signCount || 0} · last: {fmtTime(pk.lastUsedAt || pk.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(dossier.triedFeatures || []).length > 0 && (
                  <div className="adm-card">
                    <h3 className="adm-card-title">✨ Tried Features ({dossier.triedFeatures.length})</h3>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {dossier.triedFeatures.map((f) => {
                        const fid = typeof f === 'string' ? f : f.featureId;
                        return (
                          <span key={fid} className="adm-pill mono" style={{ fontSize: 10.5 }}>
                            {fid}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            {subtab === 'notes' && (
              <AdminNotesPanel
                targetType="user"
                targetId={u.id}
                notes={notes}
                currentUserId={currentUserId}
                canWrite={can('admin:notes:write')}
                canModerateAll={can('admin:moderate')}
                cartKeys={cartKeys}
                onToggleCart={onToggleCart}
                onOpenLand={onOpenLand}
                onNotesChange={(nextNotes) =>
                  onUpdateDossier?.((prev) =>
                    prev ? { ...prev, internalNotes: nextNotes, notesCount: nextNotes.length } : prev
                  )
                }
                onFlash={onFlash}
              />
            )}

            {subtab === 'activity' && (
              <div className="adm-card">
                <h3 className="adm-card-title">
                  📡 Recent Actions ({(dossier.recentActions || []).length})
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
                      {(dossier.recentActions || []).slice(0, 35).map((a) => (
                        <tr key={a.id}>
                          <td className="mono">{fmtTime(a.createdAt)}</td>
                          <td className="mono">{a.action}</td>
                          <td>
                            {a.parcelId ? (
                              <EntityLink
                                type="land"
                                id={a.parcelId}
                                label={a.parcelId}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={onToggleCart}
                                onInspect={onOpenLand ? () => onOpenLand(a.parcelId) : null}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            <span className={`adm-pill ${a.status === 'ok' ? 'teal' : 'danger'}`}>
                              {a.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {(dossier.recentActions || []).length === 0 && (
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
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Full robust Land 360° Profile & Admin Notes Drawer.
 */
export function LandProfileDrawer({
  dossier,
  loading,
  initialSubtab = 'overview',
  openSeq = 0,
  currentUserId,
  can,
  cartKeys,
  onToggleCart,
  onClose,
  onOpenUser,
  onOpenLand = null,
  onToggleFreeze,
  onPurgeOg,
  onUpdateDossier,
  onFlash
}) {
  const currentLandKey = dossier?.land?.parcelId ? `${dossier.land.parcelId}:${initialSubtab}:${openSeq}` : '';
  const [trackedKey, setTrackedKey] = useState(currentLandKey);
  const [subtab, setSubtab] = useState(initialSubtab || 'overview'); // overview | notes | activity
  if (currentLandKey !== trackedKey) {
    setTrackedKey(currentLandKey);
    if (currentLandKey) setSubtab(initialSubtab || 'overview');
  }

  if (!dossier && !loading) return null;
  const l = dossier?.land;
  const notes = dossier?.internalNotes || [];
  const sculptures = dossier?.sculptures || [];
  const liveCount = sculptures.filter((s) => !s.hidden).length;
  const hiddenCount = sculptures.filter((s) => s.hidden).length;

  return (
    <div
      className="adm-drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Land 360 detail drawer"
      data-testid="admin-land-360-drawer"
    >
      <div className="adm-drawer adm-drawer-wide" onClick={(ev) => ev.stopPropagation()}>
        <div className="adm-card-head">
          <div style={{ minWidth: 0 }}>
            <h2 className="adm-card-title" style={{ fontSize: 16 }}>
              {loading ? (
                <SprayCanPendingLoader size={18} label="Loading land dossier…" testId="admin-land-dossier-spray-loader" />
              ) : (
                <>
                  <span>🗺️</span>
                  <EntityLink
                    type="land"
                    id={l.parcelId}
                    label={l.displayName}
                    sublabel={`${l.parcelId} · owner ${l.ownerHandle}`}
                    meta={{ parcelId: l.parcelId, ownerSub: l.ownerSub }}
                    bold
                    cartKeys={cartKeys}
                    onToggleCart={onToggleCart}
                  />
                  <span className={`adm-pill ${l.frozen ? 'blue' : 'teal'}`}>
                    {l.frozen ? 'FROZEN' : 'OPEN'}
                  </span>
                </>
              )}
            </h2>
            {l && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, fontSize: 11 }}>
                <EntityLink
                  type="land"
                  id={l.parcelId}
                  label={l.parcelId}
                  sublabel={l.displayName}
                  mono
                  cartKeys={cartKeys}
                  onToggleCart={onToggleCart}
                />
                {l.geohash && (
                  <EntityLink
                    type="code"
                    id={l.geohash}
                    label={`geohash:${l.geohash}`}
                    sublabel={l.parcelId}
                    mono
                    cartKeys={cartKeys}
                    onToggleCart={onToggleCart}
                  />
                )}
                <span className="mono" style={{ color: 'var(--muted)' }}>
                  {Number(l.centerLat || 0).toFixed(5)}, {Number(l.centerLng || 0).toFixed(5)}
                </span>
              </div>
            )}
          </div>
          <button type="button" className="adm-btn sm" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        {dossier && l && (
          <>
            <div className="adm-subtabs">
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'overview' ? 'primary' : ''}`}
                data-testid="land-drawer-tab-overview"
                onClick={() => setSubtab('overview')}
              >
                📋 Parcel &amp; Assets
              </button>
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'notes' ? 'primary' : ''}`}
                data-testid="land-drawer-tab-notes"
                onClick={() => setSubtab('notes')}
              >
                💬 Admin Notes ({notes.length})
              </button>
              <button
                type="button"
                className={`adm-btn sm ${subtab === 'activity' ? 'primary' : ''}`}
                data-testid="land-drawer-tab-activity"
                onClick={() => setSubtab('activity')}
              >
                📡 Activity ({(dossier.recentActions || []).length})
              </button>
            </div>

            {subtab === 'overview' && (
              <>
                <AdminProfileMetaCard
                  targetType="land"
                  targetId={l.parcelId}
                  initialMeta={dossier.adminMeta}
                  canWrite={can('admin:notes:write')}
                  onSaved={(nextMeta) =>
                    onUpdateDossier?.((prev) => (prev ? { ...prev, adminMeta: nextMeta } : prev))
                  }
                  onFlash={onFlash}
                />

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="adm-pill">
                    👤 Owner:{' '}
                    <EntityLink
                      type="user"
                      id={l.ownerSub || l.ownerHandle}
                      label={l.ownerHandle}
                      sublabel={`owner of ${l.displayName}`}
                      meta={{ userId: l.ownerSub, parcelId: l.parcelId }}
                      mono
                      cartKeys={cartKeys}
                      onToggleCart={onToggleCart}
                      onInspect={l.ownerSub && onOpenUser ? () => onOpenUser(l.ownerSub) : null}
                      inspectTitle={`Open User 360° profile for ${l.ownerHandle}`}
                    />
                  </span>
                  {l.ownerWallet && (
                    <span className="adm-pill mono">
                      👛{' '}
                      <EntityLink
                        type="wallet"
                        id={l.ownerWallet}
                        label={l.ownerWallet}
                        sublabel={`owner wallet for ${l.parcelId}`}
                        mono
                        cartKeys={cartKeys}
                        onToggleCart={onToggleCart}
                      />
                    </span>
                  )}
                  <button
                    type="button"
                    className="adm-btn sm"
                    onClick={() =>
                      onToggleCart?.({
                        type: 'land',
                        id: l.parcelId,
                        label: l.displayName,
                        sublabel: `${l.parcelId} · owner ${l.ownerHandle}`,
                        sourceTab: 'lands',
                        meta: { parcelId: l.parcelId, ownerSub: l.ownerSub }
                      })
                    }
                  >
                    🛒 Stage Land
                  </button>
                  {can('admin:lands:write') && (
                    <>
                      <button
                        type="button"
                        className="adm-btn sm"
                        onClick={() => onToggleFreeze?.(l)}
                      >
                        {l.frozen ? '☀️ Unfreeze' : '❄️ Freeze'}
                      </button>
                      <button
                        type="button"
                        className="adm-btn sm"
                        onClick={() => onPurgeOg?.(l.parcelId)}
                      >
                        🧹 Purge OG
                      </button>
                    </>
                  )}
                  <a
                    className="adm-btn sm primary"
                    href={`https://spray.land/?parcel=${encodeURIComponent(l.parcelId)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open Live ↗
                  </a>
                </div>

                <div className="adm-card" style={{ gap: 6, fontSize: 12 }}>
                  {l.description && <div style={{ color: '#dbeafe' }}>{l.description}</div>}
                  <div
                    className="mono"
                    style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--muted)' }}
                  >
                    <span>💬 Chat: {l.chatName || `${l.displayName} Chat`} ({l.chatAccessMode})</span>
                    <span>🏛️ Edit Mode: {l.publicEditMode}</span>
                    <span>🖼️ OG: {l.ogImageMode}</span>
                    {l.volume && (
                      <span>
                        📦 {l.volume.widthM}×{l.volume.depthM}×{l.volume.heightM}m · {l.volume.rotationDeg}°
                      </span>
                    )}
                    {l.stewardStatus && <span>🤖 Steward: {l.stewardStatus}</span>}
                  </div>
                </div>

                <div className="adm-kpi-grid">
                  <div className="adm-kpi">
                    <span className="adm-kpi-label">Live / Hidden Art</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {liveCount} / {hiddenCount}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--blue)' }}>
                    <span className="adm-kpi-label">Page Views</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {fmtNum(l.pageViews)}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': 'var(--gold)' }}>
                    <span className="adm-kpi-label">IRL Views</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {fmtNum(l.inPersonViews)}
                    </span>
                  </div>
                  <div className="adm-kpi" style={{ '--kpi-color': '#a78bfa' }}>
                    <span className="adm-kpi-label">Admin Notes</span>
                    <span className="adm-kpi-val" style={{ fontSize: 18 }}>
                      {notes.length}
                    </span>
                  </div>
                </div>

                <div className="adm-card">
                  <h3 className="adm-card-title">🗿 Parcel Artworks ({sculptures.length})</h3>
                  <div className="adm-table-wrap">
                    <table className="adm-table">
                      <thead>
                        <tr>
                          <th>Artwork</th>
                          <th>Creator</th>
                          <th>PoL</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sculptures.slice(0, 25).map((sc) => (
                          <tr key={sc.id}>
                            <td>
                              <EntityLink
                                type="sculpture"
                                id={sc.id}
                                label={sc.title}
                                sublabel={l.parcelId}
                                meta={{ parcelId: l.parcelId }}
                                cartKeys={cartKeys}
                                onToggleCart={onToggleCart}
                              />
                            </td>
                            <td>
                              <EntityLink
                                type="user"
                                id={sc.creatorSub || sc.creatorName}
                                label={sc.creatorName || sc.creatorSub || '—'}
                                meta={{ userId: sc.creatorSub }}
                                mono
                                cartKeys={cartKeys}
                                onToggleCart={onToggleCart}
                                onInspect={sc.creatorSub && onOpenUser ? () => onOpenUser(sc.creatorSub) : null}
                              />
                            </td>
                            <td className="mono">{sc.polScore ?? '—'}</td>
                            <td>
                              <span className={`adm-pill ${sc.hidden ? 'danger' : 'teal'}`}>
                                {sc.hidden ? 'HIDDEN' : 'LIVE'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {sculptures.length === 0 && (
                          <tr>
                            <td colSpan={4} style={{ color: 'var(--muted)' }}>
                              No artworks placed on this parcel yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {subtab === 'notes' && (
              <AdminNotesPanel
                targetType="land"
                targetId={l.parcelId}
                notes={notes}
                currentUserId={currentUserId}
                canWrite={can('admin:notes:write')}
                canModerateAll={can('admin:moderate')}
                cartKeys={cartKeys}
                onToggleCart={onToggleCart}
                onOpenLand={onOpenLand}
                onNotesChange={(nextNotes) =>
                  onUpdateDossier?.((prev) =>
                    prev ? { ...prev, internalNotes: nextNotes, notesCount: nextNotes.length } : prev
                  )
                }
                onFlash={onFlash}
              />
            )}

            {subtab === 'activity' && (
              <div className="adm-card">
                <h3 className="adm-card-title">
                  📡 Parcel Activity ({(dossier.recentActions || []).length})
                </h3>
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>UTC</th>
                        <th>Action</th>
                        <th>Actor</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(dossier.recentActions || []).slice(0, 35).map((a) => (
                        <tr key={a.id}>
                          <td className="mono">{fmtTime(a.createdAt)}</td>
                          <td className="mono">{a.action}</td>
                          <td>
                            <EntityLink
                              type={a.actorType === 'agent' ? 'agent' : 'user'}
                              id={a.userId || a.agentId || a.actorLabel}
                              label={a.actorLabel || a.userId || a.agentId || '—'}
                              meta={{ userId: a.userId }}
                              mono
                              cartKeys={cartKeys}
                              onToggleCart={onToggleCart}
                              onInspect={a.userId && onOpenUser ? () => onOpenUser(a.userId) : null}
                            />
                          </td>
                          <td>
                            <span className={`adm-pill ${a.status === 'ok' ? 'teal' : 'danger'}`}>
                              {a.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {(dossier.recentActions || []).length === 0 && (
                        <tr>
                          <td colSpan={4} style={{ color: 'var(--muted)' }}>
                            No recorded parcel action events yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
