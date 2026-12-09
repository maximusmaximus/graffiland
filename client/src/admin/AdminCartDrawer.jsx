import React, { useEffect, useMemo, useState } from 'react';
import SprayCanPendingLoader from '../components/SprayCanPendingLoader.jsx';
import { adminApi } from './adminApi.js';
import AdminInfoDot from './AdminInfoDot.jsx';
import { ELEMENT_INFO_TIPS } from './adminOpsMcpInfo.js';
import {
  buildCartJsonBundle,
  compileAgentPrompt,
  copyTextToClipboard,
  ENTITY_TYPE_META,
  estimateTokens,
  PROMPT_MODES,
  PROMPT_PRESETS
} from './adminPromptCompiler.js';

/**
 * Slide-over Operator Agent Cart & AI Prompt Compiler drawer.
 * Staged entities come from clicking any hyperlinked code, wallet, @username,
 * land name, GLAND-*, agent name, GLP-*, artwork, or Ops MCP tool in the portal.
 */
export default function AdminCartDrawer({
  open,
  items = [],
  canSeeFullPii = true,
  defaultRedactPii = false,
  operatorLabel = '',
  onClose,
  onRemoveItem,
  onUpdateItemNote,
  onClearCart,
  onInspectUser,
  onInspectLand,
  onFlash
}) {
  const [presetId, setPresetId] = useState('investigate');
  const [mode, setMode] = useState('ops_mcp');
  const [customInstruction, setCustomInstruction] = useState('');
  const [redactPii, setRedactPii] = useState(!canSeeFullPii || defaultRedactPii);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [notesByKey, setNotesByKey] = useState({});
  const [notesLoading, setNotesLoading] = useState(false);
  const [manualPrompt, setManualPrompt] = useState('');
  const [isEdited, setIsEdited] = useState(false);
  const [copyState, setCopyState] = useState(''); // '' | 'prompt' | 'json'

  useEffect(() => {
    if (!canSeeFullPii) setRedactPii(true);
  }, [canSeeFullPii]);

  const effectiveRedact = !canSeeFullPii || redactPii;

  // Fetch private admin notes for queued users & lands when operator opts in
  useEffect(() => {
    if (!open || !includeNotes) return undefined;
    const targets = items.filter((it) => it.type === 'user' || it.type === 'land');
    if (targets.length === 0) {
      setNotesByKey({});
      return undefined;
    }
    let cancelled = false;
    setNotesLoading(true);
    Promise.all(
      targets.slice(0, 15).map(async (it) => {
        const targetId = it.type === 'user' ? it.meta?.userId || it.id : it.id;
        try {
          const res = await adminApi.listNotes({
            targetType: it.type,
            targetId,
            limit: 15,
            redact: effectiveRedact
          });
          return [it.key, res?.notes || []];
        } catch {
          return [it.key, []];
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      setNotesByKey(Object.fromEntries(pairs));
      setNotesLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, includeNotes, items, effectiveRedact]);

  const grouped = useMemo(() => {
    const order = ['user', 'land', 'agent', 'wallet', 'sculpture', 'tool', 'code'];
    const map = {};
    for (const it of items) {
      const t = it.type || 'code';
      if (!map[t]) map[t] = [];
      map[t].push(it);
    }
    return order.filter((t) => map[t]?.length > 0).map((t) => ({ type: t, list: map[t] }));
  }, [items]);

  const compiledPrompt = useMemo(
    () =>
      compileAgentPrompt({
        items,
        presetId,
        mode,
        customInstruction,
        redactPii: effectiveRedact,
        includeNotes,
        notesByKey,
        operatorLabel
      }),
    [items, presetId, mode, customInstruction, effectiveRedact, includeNotes, notesByKey, operatorLabel]
  );

  const displayedPrompt = isEdited ? manualPrompt : compiledPrompt;
  const approxTokens = estimateTokens(displayedPrompt);

  if (!open) return null;

  async function handleCopyPrompt() {
    const ok = await copyTextToClipboard(displayedPrompt);
    if (ok) {
      setCopyState('prompt');
      onFlash?.(`Copied compiled AI prompt (${items.length} item${items.length === 1 ? '' : 's'})!`, 'ok');
      window.setTimeout(() => setCopyState(''), 2000);
    } else {
      onFlash?.('Could not access clipboard — select text and press Ctrl+C.', 'warn');
    }
  }

  async function handleCopyJson() {
    const json = buildCartJsonBundle(items, { redactPii: effectiveRedact });
    const ok = await copyTextToClipboard(json);
    if (ok) {
      setCopyState('json');
      onFlash?.(`Copied JSON bundle (${items.length} item${items.length === 1 ? '' : 's'})!`, 'ok');
      window.setTimeout(() => setCopyState(''), 2000);
    }
  }

  return (
    <div
      className="adm-drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Operator Agent Cart and Prompt Compiler"
      data-testid="admin-cart-drawer"
    >
      <div className="adm-drawer adm-drawer-wide" onClick={(ev) => ev.stopPropagation()}>
        <div className="adm-card-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="adm-card-title" style={{ fontSize: 16 }}>
              🛒 Agent Cart &amp; Prompt Compiler{' '}
              <span className="adm-pill teal mono">{items.length}</span>
            </h2>
            <AdminInfoDot {...ELEMENT_INFO_TIPS.topbarCart} />
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {items.length > 0 && (
              <button
                type="button"
                className="adm-btn sm danger"
                data-testid="admin-cart-clear-btn"
                onClick={() => {
                  onClearCart?.();
                  setIsEdited(false);
                }}
              >
                🗑️ Clear All
              </button>
            )}
            <button type="button" className="adm-btn sm" onClick={onClose}>
              ✕ Close
            </button>
          </div>
        </div>

        {/* Staged items */}
        <section className="adm-card" style={{ gap: 10 }}>
          <div className="adm-card-head">
            <h3 className="adm-card-title">📦 Staged Entities ({items.length})</h3>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>
              Click any underlined link in any table to add/remove items
            </span>
          </div>

          {items.length === 0 ? (
            <div className="adm-empty-box">
              <div style={{ fontSize: 22 }}>🛒</div>
              <div>
                <strong>Your Agent Cart is empty.</strong>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Click any <code>@username</code>, email, <code>0x</code> wallet,{' '}
                <code>GLAND-*</code> parcel, land name, agent name, <code>GLP-*</code> code,
                artwork, ID, or Ops MCP tool anywhere in the portal to collect it here.
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {grouped.map(({ type, list }) => {
                const meta = ENTITY_TYPE_META[type] || ENTITY_TYPE_META.code;
                return (
                  <div key={type} className="adm-cart-group">
                    <div className="adm-cart-group-head">
                      <span>
                        {meta.icon} {meta.label}
                      </span>
                      <span className="adm-pill mono">{list.length}</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {list.map((it) => {
                        const userId = it.type === 'user' ? it.meta?.userId || (!it.id.includes('@') ? it.id : '') : '';
                        const parcelId =
                          it.type === 'land' && /^GLAND-/i.test(it.id)
                            ? it.id.toUpperCase()
                            : it.meta?.parcelId || '';
                        return (
                          <div
                            key={it.key}
                            className="adm-cart-item"
                            data-testid={`admin-cart-item-${it.key}`}
                          >
                            <div className="adm-cart-item-top">
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <strong style={{ fontSize: 12.5 }}>{it.label}</strong>
                                {it.id !== it.label && (
                                  <span
                                    className="mono"
                                    style={{
                                      marginLeft: 6,
                                      fontSize: 10.5,
                                      color: 'var(--accent)',
                                      wordBreak: 'break-all'
                                    }}
                                  >
                                    {it.id}
                                  </span>
                                )}
                                {it.sublabel && (
                                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                    {it.sublabel}
                                  </div>
                                )}
                              </div>
                              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                                {it.type === 'user' && userId && onInspectUser && (
                                  <button
                                    type="button"
                                    className="adm-btn sm"
                                    title="Open User 360° Profile & Admin Notes"
                                    onClick={() => {
                                      onClose?.();
                                      onInspectUser(userId);
                                    }}
                                  >
                                    👤 Profile
                                  </button>
                                )}
                                {parcelId && onInspectLand && (
                                  <button
                                    type="button"
                                    className="adm-btn sm"
                                    title="Open Land 360° Profile & Admin Notes"
                                    onClick={() => {
                                      onClose?.();
                                      onInspectLand(parcelId);
                                    }}
                                  >
                                    🗺️ Inspect
                                  </button>
                                )}
                                {parcelId && (
                                  <a
                                    className="adm-btn sm"
                                    href={`https://spray.land/?parcel=${encodeURIComponent(parcelId)}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    title="Open parcel live on spray.land"
                                  >
                                    ↗
                                  </a>
                                )}
                                <button
                                  type="button"
                                  className="adm-btn sm danger"
                                  aria-label={`Remove ${it.label} from cart`}
                                  onClick={() => {
                                    onRemoveItem?.(it.key);
                                    setIsEdited(false);
                                  }}
                                >
                                  ✕
                                </button>
                              </div>
                            </div>
                            <input
                              className="adm-input"
                              style={{ padding: '4.5px 8px', fontSize: 11.5 }}
                              placeholder="📝 Optional context note for the AI agent on this item…"
                              value={it.note || ''}
                              onChange={(ev) => {
                                onUpdateItemNote?.(it.key, ev.target.value);
                                setIsEdited(false);
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Prompt Compiler */}
        <section className="adm-card" style={{ gap: 10 }}>
          <div className="adm-card-head">
            <h3 className="adm-card-title">
              🤖 Compile AI Agent Prompt
              <AdminInfoDot
                id="cart-compiler"
                icon="🤖"
                tone="blue"
                title="How the Prompt Compiler Works"
                summary="Combines all staged items, per-item context notes, your chosen task goal, and ready-to-run JSON-RPC tool calls into one clean Markdown prompt you can paste into Claude, Antigravity, Cursor, GrokBot, Hermes, or any MCP-connected agent."
                bullets={[
                  'Read-Only Ops MCP mode emits pre-filled calls for POST https://api.spray.land/api/admin/mcp (PII-redacted & audited).',
                  'Worldbuilding MCP mode emits parcel inspection calls for POST https://api.spray.land/api/mcp.',
                  'Turn ON "Mask PII" before pasting into any external chat tool.'
                ]}
              />
            </h3>
            <span className="adm-pill mono">
              ~{approxTokens.toLocaleString('en-US')} tokens · {displayedPrompt.length} chars
            </span>
          </div>

          <div>
            <div className="adm-field-label">🎯 Task Goal Preset</div>
            <div className="adm-toolbar">
              {PROMPT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`adm-btn sm ${presetId === p.id ? 'primary' : ''}`}
                  onClick={() => {
                    setPresetId(p.id);
                    setIsEdited(false);
                  }}
                >
                  {p.icon} {p.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="adm-field-label">🔌 Target Agent Format</div>
            <div className="adm-toolbar">
              {PROMPT_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`adm-btn sm ${mode === m.id ? 'primary' : ''}`}
                  title={m.desc}
                  onClick={() => {
                    setMode(m.id);
                    setIsEdited(false);
                  }}
                >
                  {m.icon} {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="adm-toolbar" style={{ gap: 14 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                data-testid="admin-cart-redact-toggle"
                checked={effectiveRedact}
                disabled={!canSeeFullPii}
                onChange={(ev) => {
                  setRedactPii(ev.target.checked);
                  setIsEdited(false);
                }}
              />
              🙈 Mask PII in prompt
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                data-testid="admin-cart-include-notes-toggle"
                checked={includeNotes}
                onChange={(ev) => {
                  setIncludeNotes(ev.target.checked);
                  setIsEdited(false);
                }}
              />
              🔒 Include Admin-Only Notes{' '}
              {notesLoading && (
                <SprayCanPendingLoader
                  size={13}
                  label="Loading…"
                  testId="admin-cart-notes-spray-loader"
                />
              )}
            </label>
          </div>

          {includeNotes && (
            <div className="adm-banner warn" style={{ fontSize: 11.5 }}>
              ⚠️ Internal admin notes are staff-only. Only paste this prompt into a trusted, private
              operator agent.
            </div>
          )}

          <div>
            <div className="adm-field-label">✍️ Extra Operator Instructions (optional)</div>
            <textarea
              className="adm-input adm-textarea"
              rows={2}
              data-testid="admin-cart-custom-instruction"
              placeholder="e.g. Compare these 2 users’ recent MCP calls on Neon Plaza and draft a response for ticket #412…"
              value={customInstruction}
              onChange={(ev) => {
                setCustomInstruction(ev.target.value);
                setIsEdited(false);
              }}
            />
          </div>

          <div>
            <div className="adm-card-head" style={{ marginBottom: 4 }}>
              <span className="adm-field-label" style={{ margin: 0 }}>
                📄 Compiled Prompt Preview {isEdited ? '(manually edited)' : '(live)'}
              </span>
              {isEdited && (
                <button
                  type="button"
                  className="adm-info-link"
                  onClick={() => setIsEdited(false)}
                >
                  ↺ Re-sync from cart
                </button>
              )}
            </div>
            <textarea
              className="adm-input adm-textarea mono"
              rows={13}
              data-testid="admin-cart-prompt-output"
              style={{ fontSize: 11, lineHeight: 1.48 }}
              value={displayedPrompt}
              onChange={(ev) => {
                setManualPrompt(ev.target.value);
                setIsEdited(true);
              }}
            />
          </div>

          <div className="adm-toolbar">
            <button
              type="button"
              className="adm-btn primary"
              data-testid="admin-cart-copy-prompt"
              disabled={items.length === 0}
              onClick={handleCopyPrompt}
            >
              {copyState === 'prompt' ? '✓ Prompt Copied!' : '📋 Copy AI Prompt'}
            </button>
            <button
              type="button"
              className="adm-btn"
              data-testid="admin-cart-copy-json"
              disabled={items.length === 0}
              onClick={handleCopyJson}
            >
              {copyState === 'json' ? '✓ JSON Copied!' : '📦 Copy JSON Bundle'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
