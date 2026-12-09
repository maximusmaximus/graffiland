import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../utils/clipboard.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

function formatStatusChip(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'connected') return { label: 'Connected', cls: 'is-connected' };
  if (s === 'pending') return { label: 'Pending', cls: 'is-pending' };
  if (s === 'expired') return { label: 'Expired', cls: 'is-inactive' };
  return { label: 'Revoked', cls: 'is-inactive' };
}

function formatCodePreview(code, compact) {
  const clean = String(code || '').trim();
  if (!clean) return '';
  if (!compact || clean.length <= 18) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

/**
 * Collapsible list of a user's MCP agent pairing codes allowing individual copy and
 * two-step revocation of any single connected or pending code without affecting others.
 */
export default function McpPairingCodesList({
  pairings = [],
  busy = false,
  compact = false,
  onRevokeCode,
  onCopyCode
}) {
  const safeList = useMemo(() => (Array.isArray(pairings) ? pairings.filter((p) => p?.code) : []), [pairings]);
  const revocable = useMemo(
    () => safeList.filter((p) => p.status === 'connected' || p.status === 'pending'),
    [safeList]
  );
  const inactive = useMemo(
    () => safeList.filter((p) => p.status !== 'connected' && p.status !== 'pending'),
    [safeList]
  );

  const [expanded, setExpanded] = useState(() => revocable.length > 0);
  const [showInactive, setShowInactive] = useState(false);
  const [confirmCode, setConfirmCode] = useState('');
  const [revokingCode, setRevokingCode] = useState('');
  const [copiedCode, setCopiedCode] = useState('');
  const copyTimerRef = useRef(null);

  useEffect(() => {
    if (revocable.length >= 2) {
      setExpanded(true);
    }
  }, [revocable.length]);

  useEffect(
    () => () => {
      clearTimeout(copyTimerRef.current);
    },
    []
  );

  if (safeList.length === 0) return null;

  const handleCopy = async (code) => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopiedCode(code);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCode(''), 1600);
    }
    onCopyCode?.(code, ok);
  };

  const handleConfirmRevoke = async (code) => {
    if (!code || revokingCode || busy || typeof onRevokeCode !== 'function') return;
    setRevokingCode(code);
    try {
      await onRevokeCode(code);
      setConfirmCode('');
    } finally {
      setRevokingCode('');
    }
  };

  const renderRow = (p) => {
    const chip = formatStatusChip(p.status);
    const canRevoke = p.status === 'connected' || p.status === 'pending';
    const isConfirming = confirmCode === p.code;
    const isRevoking = revokingCode === p.code;
    const isCopied = copiedCode === p.code;
    const label = String(p.agentName || '').trim() || (p.status === 'pending' ? 'Pending agent' : 'Paired agent');

    return (
      <div
        key={p.code}
        className={`mcp-code-item ${chip.cls} ${isConfirming ? 'is-confirming' : ''}`.trim()}
        data-testid={`mcp-pairing-row-${p.code}`}
      >
        <div className="mcp-code-item-main">
          <div className="mcp-code-item-head">
            <span className="mcp-code-agent-name" title={label}>
              {label}
            </span>
            <span className={`mcp-code-status-chip ${chip.cls}`}>{chip.label}</span>
            {p.keyConnected && canRevoke && (
              <span className="mcp-code-key-chip" title="Wallet handshake verified">
                🔑
              </span>
            )}
          </div>
          <div className="mcp-code-value-line">
            <button
              type="button"
              className="mcp-code-copy-inline mono"
              data-testid={`mcp-copy-code-row-${p.code}`}
              title={`Copy pairing code ${p.code}`}
              aria-label={`Copy pairing code ${p.code}`}
              onClick={() => handleCopy(p.code)}
            >
              <span>{formatCodePreview(p.code, compact)}</span>
              <span className="mcp-code-copy-glyph" aria-hidden="true">
                {isCopied ? '✓' : '📋'}
              </span>
            </button>
          </div>
        </div>

        {canRevoke && typeof onRevokeCode === 'function' && (
          <div className="mcp-code-item-actions">
            {isConfirming ? (
              <>
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid={`mcp-cancel-revoke-code-${p.code}`}
                  disabled={isRevoking}
                  onClick={() => setConfirmCode('')}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`btn btn-xs btn-danger${isRevoking ? ' is-spray-pending' : ''}`}
                  data-testid={`mcp-confirm-revoke-code-${p.code}`}
                  disabled={isRevoking || busy}
                  onClick={() => handleConfirmRevoke(p.code)}
                >
                  {isRevoking ? <SprayCanPendingLoader size={11} label="Revoking…" /> : 'Revoke'}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-xs mcp-revoke-btn"
                data-testid={`mcp-revoke-code-${p.code}`}
                disabled={Boolean(revokingCode) || busy}
                aria-label={`Revoke pairing code ${p.code} (${label})`}
                title="Revoke this pairing code"
                onClick={() => setConfirmCode(p.code)}
              >
                Revoke
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={`mcp-codes-box ${compact ? 'is-compact' : ''}`.trim()}
      data-testid="mcp-pairing-codes-list"
    >
      <button
        type="button"
        className="mcp-codes-toggle"
        data-testid="mcp-pairing-codes-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className="mcp-codes-toggle-left">
          <XeroIcon emoji="🔑" size={12} />
          <span>Pairing Codes</span>
          <span className="mcp-codes-count mono">
            {revocable.length} active{inactive.length > 0 ? ` · ${inactive.length} past` : ''}
          </span>
        </span>
        <span className="mcp-codes-caret" aria-hidden="true">
          {expanded ? '▴' : '▾'}
        </span>
      </button>

      {expanded && (
        <div className="mcp-codes-body">
          {revocable.length === 0 ? (
            <div className="mcp-codes-empty">No active or pending pairing codes.</div>
          ) : (
            <div className="mcp-codes-stack">{revocable.map(renderRow)}</div>
          )}

          {inactive.length > 0 && (
            <div className="mcp-codes-past-wrap">
              <button
                type="button"
                className="mcp-codes-past-toggle"
                data-testid="mcp-pairing-toggle-past"
                aria-expanded={showInactive}
                onClick={() => setShowInactive((prev) => !prev)}
              >
                {showInactive ? 'Hide' : 'Show'} revoked &amp; expired ({inactive.length})
              </button>
              {showInactive && <div className="mcp-codes-stack is-past">{inactive.map(renderRow)}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
