import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../utils/api.js';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import {
  formatActionLabel,
  formatRelativeTimeShort,
  TRIGGER_LABELS
} from './primitivesConstants.js';

const EVENT_BADGE_META = {
  created: { label: '✨ Created', cls: 'is-created' },
  fired: { label: '⚡ Fired', cls: 'is-fired' },
  unlocked: { label: '🔓 Unlocked', cls: 'is-unlocked' },
  updated: { label: '✏️ Updated', cls: 'is-updated' },
  deleted: { label: '🗑️ Deleted', cls: 'is-deleted' },
  denied: { label: '🚫 Denied', cls: 'is-denied' }
};

const ROLE_LABELS = {
  landholder: 'Landholder',
  dao_member: 'DAO Member',
  other_human: 'Visitor',
  ai_agent: 'AI Agent'
};

const CHANGED_FIELD_LABELS = {
  name: 'name',
  description: 'description',
  triggerType: 'type',
  actionType: 'action',
  actionPayload: 'action settings',
  cooldownSec: 'cooldown',
  proximityRadiusM: 'radius',
  isHidden: 'visibility',
  unlockMode: 'unlock mode',
  unlockSecret: 'secret',
  unlockHint: 'hint',
  chatCommand: 'command',
  sculptureId: 'object binding',
  physicsMeta: 'physics'
};

function formatAuditDetail(entry) {
  const detail = entry?.detail && typeof entry.detail === 'object' ? entry.detail : {};
  const ev = String(entry?.eventType || '').toLowerCase();

  if (ev === 'updated') {
    const fields = Array.isArray(detail.changedFields) ? detail.changedFields : [];
    if (fields.length > 0) {
      const readable = fields
        .map((f) => CHANGED_FIELD_LABELS[f] || String(f).replace(/_/g, ' '))
        .slice(0, 6);
      const more = fields.length > 6 ? ` +${fields.length - 6}` : '';
      return `Changed: ${readable.join(', ')}${more}`;
    }
    return 'Saved settings';
  }

  if (ev === 'deleted') {
    const unbound = Number(detail.unboundLinks || 0);
    if (unbound > 0) {
      return `Unbound ${unbound} hidden link${unbound === 1 ? '' : 's'}`;
    }
    return detail.actionType ? formatActionLabel(detail.actionType) : 'Removed';
  }

  if (ev === 'created') {
    const parts = [];
    if (detail.triggerType) parts.push(TRIGGER_LABELS[detail.triggerType] || detail.triggerType);
    if (detail.actionType) parts.push(formatActionLabel(detail.actionType));
    return parts.join(' · ');
  }

  if (ev === 'fired' || ev === 'unlocked') {
    const parts = [];
    const revealed = Number(detail.revealedLinkCount || 0);
    if (revealed > 0) {
      parts.push(`Revealed ${revealed} hidden link${revealed === 1 ? '' : 's'}`);
    }
    if (detail.distanceMeters != null && Number.isFinite(Number(detail.distanceMeters))) {
      parts.push(`${Number(detail.distanceMeters).toFixed(1)}m away`);
    }
    if (parts.length === 0 && detail.actionType) {
      parts.push(formatActionLabel(detail.actionType));
    }
    return parts.join(' · ');
  }

  if (ev === 'denied') {
    if (detail.reason === 'cooldown') {
      const wait = Number(detail.retryAfterSec || 0);
      return wait > 0 ? `Cooling down (${wait}s left)` : 'Cooling down';
    }
    if (detail.reason === 'hidden_locked') {
      return `Locked (${String(detail.unlockMode || 'key').replace(/_/g, ' ')} required)`;
    }
    if (detail.reason) {
      return String(detail.reason).replace(/_/g, ' ');
    }
  }

  return '';
}

export default function TriggerAuditDrawer({
  parcelId = '',
  sculptureId = '',
  triggers = [],
  refreshToken = 0,
  isManager = false,
  onClose
}) {
  const [selectedTriggerId, setSelectedTriggerId] = useState('');
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [manualTick, setManualTick] = useState(0);

  // Reset trigger filter if the selected trigger is no longer present on parcel change
  useEffect(() => {
    setSelectedTriggerId('');
  }, [parcelId, sculptureId]);

  const fetchAudit = useCallback(
    async (signal) => {
      if (!parcelId) return;
      setLoading(true);
      setError('');
      try {
        const res = await api.listTriggerAudit(parcelId, {
          sculptureId: sculptureId || undefined,
          triggerId: selectedTriggerId || undefined,
          limit: 30
        });
        if (signal.cancelled) return;
        setEntries(Array.isArray(res) ? res : Array.isArray(res?.entries) ? res.entries : []);
      } catch (err) {
        if (signal.cancelled) return;
        setError(err?.message || 'Could not load trigger activity.');
      } finally {
        if (!signal.cancelled) setLoading(false);
      }
    },
    [parcelId, sculptureId, selectedTriggerId]
  );

  useEffect(() => {
    const signal = { cancelled: false };
    fetchAudit(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [fetchAudit, refreshToken, manualTick]);

  return (
    <div
      className="prim-audit-drawer"
      data-testid="prim-audit-drawer"
      aria-label="Trigger activity log"
    >
      <div className="prim-audit-header">
        <div className="prim-audit-title">
          <strong>📜 Trigger Activity</strong>
          {entries.length > 0 && <span className="prim-group-count">{entries.length}</span>}
          {!isManager && (
            <span className="prim-role-note" title="Hidden trigger activity is visible only to the Landholder and DAO members.">
              Public only
            </span>
          )}
        </div>
        <div className="prim-audit-controls">
          {triggers.length > 0 && (
            <select
              className="input prim-audit-select"
              aria-label="Filter activity by trigger"
              data-testid="prim-audit-trigger-filter"
              value={selectedTriggerId}
              onChange={(e) => setSelectedTriggerId(e.target.value)}
            >
              <option value="">All triggers</option>
              {triggers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn btn-xs btn-outline prim-icon-btn"
            data-testid="prim-audit-refresh-btn"
            aria-label="Refresh trigger activity"
            title="Refresh activity"
            disabled={loading}
            onClick={() => setManualTick((n) => n + 1)}
          >
            ↻
          </button>
          {typeof onClose === 'function' && (
            <button
              type="button"
              className="btn btn-xs btn-outline prim-icon-btn"
              data-testid="prim-audit-close-btn"
              aria-label="Close trigger activity log"
              title="Close activity log"
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="prim-audit-error" role="alert">
          ⚠️ {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="prim-muted prim-loading-row">
          <SprayCanPendingLoader size={13} label="Loading activity…" />
        </div>
      ) : entries.length === 0 ? (
        <div className="prim-muted prim-audit-empty" data-testid="prim-audit-empty">
          {selectedTriggerId
            ? 'No activity recorded for this trigger yet.'
            : 'No trigger activity recorded yet.'}
        </div>
      ) : (
        <ul className="prim-audit-list">
          {entries.map((entry) => {
            const evKey = String(entry.eventType || '').toLowerCase();
            const badge = EVENT_BADGE_META[evKey] || {
              label: evKey || 'event',
              cls: ''
            };
            const detailText = formatAuditDetail(entry);
            const roleText = ROLE_LABELS[entry.actorRole] || entry.actorRole || '';
            const relTime = formatRelativeTimeShort(entry.createdAt);
            const nameText = entry.triggerName || entry.triggerId || 'Trigger';
            return (
              <li
                key={entry.id}
                className="prim-audit-row"
                data-testid={`prim-audit-row-${entry.id}`}
              >
                <div className="prim-audit-row-top">
                  <span className={`prim-audit-badge ${badge.cls}`.trim()}>{badge.label}</span>
                  <span className="prim-audit-trigger-name" title={entry.triggerId}>
                    {nameText}
                  </span>
                  {entry.triggerHidden && <span className="prim-chip is-hidden">🕵️</span>}
                  {relTime && (
                    <time
                      className="prim-audit-time mono"
                      dateTime={entry.createdAt}
                      title={entry.createdAt}
                    >
                      {relTime}
                    </time>
                  )}
                </div>
                {(detailText || roleText) && (
                  <div className="prim-audit-row-meta">
                    {roleText && <span className="prim-audit-role">{roleText}</span>}
                    {roleText && detailText && <span aria-hidden="true">·</span>}
                    {detailText && <span>{detailText}</span>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
