import React from 'react';
import { ENTITY_TYPE_META, makeCartKey } from './adminPromptCompiler.js';

/**
 * Hyperlinked admin token for every @username, email, 0x wallet, GLAND-* land,
 * land name, agent name, owner, GLP-* pairing code, artwork, ID, hash, or MCP tool.
 *
 * Clicking adds/toggles the item directly into the Operator Agent Cart so admins
 * can quickly stage entities across tabs and compile an AI management prompt.
 */
export default function EntityLink({
  type = 'code',
  id = '',
  label = '',
  sublabel = '',
  sourceTab = '',
  meta = null,
  mono = false,
  bold = false,
  truncate = 0,
  cartKeys = null,
  onToggleCart = null,
  onInspect = null,
  inspectTitle = 'Open profile / details',
  className = ''
}) {
  const cleanId = String(id || label || '').trim();
  const rawLabel = String(label || id || '').trim();
  if (!cleanId || !rawLabel || rawLabel === '—') {
    return <span style={{ color: 'var(--muted)' }}>—</span>;
  }

  const key = makeCartKey(type, cleanId);
  const inCart = Boolean(cartKeys && cartKeys.has(key));
  const typeMeta = ENTITY_TYPE_META[type] || ENTITY_TYPE_META.code;
  const shownText =
    truncate > 0 && rawLabel.length > truncate
      ? `${rawLabel.slice(0, truncate)}…`
      : rawLabel;

  const handleClick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onToggleCart?.({
      type,
      id: cleanId,
      label: rawLabel,
      sublabel,
      sourceTab,
      meta: meta || {}
    });
  };

  return (
    <span className={`adm-elink-group ${className}`.trim()}>
      <button
        type="button"
        className={`adm-elink tone-${typeMeta.tone} ${mono ? 'mono' : ''} ${bold ? 'is-bold' : ''} ${
          inCart ? 'is-in-cart' : ''
        }`}
        data-testid={`adm-elink-${type}-${cleanId.slice(0, 48)}`}
        aria-pressed={inCart}
        title={
          inCart
            ? `In Agent Cart — click to remove (${typeMeta.icon} ${rawLabel})`
            : `Click to add ${typeMeta.icon} ${rawLabel} to Agent Cart`
        }
        onClick={handleClick}
      >
        <span className="adm-elink-text">{shownText}</span>
        <span className="adm-elink-badge" aria-hidden="true">
          {inCart ? '✓' : '+'}
        </span>
      </button>
      {typeof onInspect === 'function' && (
        <button
          type="button"
          className="adm-elink-peek"
          title={inspectTitle}
          aria-label={inspectTitle}
          onClick={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            onInspect();
          }}
        >
          🔎
        </button>
      )}
    </span>
  );
}
