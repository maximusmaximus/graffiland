import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AGENT_FEATURE_CATEGORIES,
  buildAgentRatingOgImageUrl,
  formatUnusedAgentFeaturesPrompt
} from '../../../shared/agentFeatureCatalog.mjs';
import { buildPublicAgentRatingUrl } from '../../../shared/profileRules.mjs';
import { API_BASE } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { openShareHub } from '../utils/shareHistory.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import ShareIcon from './ShareIcon.jsx';
import XeroIcon from './XeroIcon.jsx';

const AGENT_STATUS_META = {
  connected: { label: 'Live', cls: 'is-live' },
  autonomous: { label: 'Auto', cls: 'is-live' },
  pending: { label: 'Pending', cls: 'is-pending' },
  revoked: { label: 'Revoked', cls: 'is-past' },
  disconnected: { label: 'Revoked', cls: 'is-past' },
  expired: { label: 'Expired', cls: 'is-past' }
};

/**
 * Shared expandable 0–100 Feature Rating checklist used for both the human profile rating
 * and each selected paired/autonomous AI agent. Shows icon-only Copy & Share actions in the
 * top bar strictly when the user's profile is public.
 */
export function FeatureRatingDetailPanel({
  testId = 'feature-rating-detail',
  title = 'Feature Rating',
  subtitle = '',
  rating = null,
  categories = [],
  isPublic = false,
  shareUrl = '',
  shareTitle = '',
  shareSubtitle = '',
  shareUsername = '',
  sharePreviewImageUrl = '',
  copyTestId = 'feature-rating-copy-btn',
  shareTestId = 'feature-rating-share-btn',
  showToolNames = false,
  buildUnusedCopyText = null,
  unusedCopyTestId = '',
  footerNote = '',
  onClose
}) {
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'todo' | 'done'
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [copied, setCopied] = useState(false);
  const [copiedUnused, setCopiedUnused] = useState(false);
  const [copiedToolName, setCopiedToolName] = useState('');
  const copyTimerRef = useRef(null);
  const unusedTimerRef = useRef(null);
  const toolTimerRef = useRef(null);

  useEffect(
    () => () => {
      clearTimeout(copyTimerRef.current);
      clearTimeout(unusedTimerRef.current);
      clearTimeout(toolTimerRef.current);
    },
    []
  );

  const completed = useMemo(
    () => (Array.isArray(rating?.completed) ? rating.completed : []),
    [rating?.completed]
  );
  const nextToTry = useMemo(
    () => (Array.isArray(rating?.nextToTry) ? rating.nextToTry : []),
    [rating?.nextToTry]
  );

  const availableCategories = useMemo(() => {
    const counts = new Map();
    const bump = (cat, isDone) => {
      const key = String(cat || 'other');
      const cur = counts.get(key) || { done: 0, total: 0 };
      cur.total += 1;
      if (isDone) cur.done += 1;
      counts.set(key, cur);
    };
    for (const item of completed) bump(item.category, true);
    for (const item of nextToTry) bump(item.category, false);

    const metaList = Array.isArray(categories) ? categories : [];
    const out = [];
    const seen = new Set();
    for (const c of metaList) {
      if (!c?.id || c.id === 'all' || seen.has(c.id)) continue;
      const stat = counts.get(c.id);
      if (!stat || stat.total === 0) continue;
      seen.add(c.id);
      out.push({ id: c.id, emoji: c.emoji || '✨', label: c.label || c.id, ...stat });
    }
    for (const [key, stat] of counts.entries()) {
      if (seen.has(key)) continue;
      out.push({ id: key, emoji: '✨', label: key.replace(/_/g, ' '), ...stat });
    }
    return out;
  }, [categories, completed, nextToTry]);

  const scopedTodo = useMemo(() => {
    return categoryFilter === 'all'
      ? nextToTry
      : nextToTry.filter((item) => item.category === categoryFilter);
  }, [categoryFilter, nextToTry]);
  const visibleTodo = statusFilter === 'done' ? [] : scopedTodo;
  const activeCategoryLabel = useMemo(() => {
    if (categoryFilter === 'all') return '';
    return availableCategories.find((c) => c.id === categoryFilter)?.label || categoryFilter;
  }, [availableCategories, categoryFilter]);
  const handleCopyUnused = async () => {
    if (typeof buildUnusedCopyText !== 'function' || scopedTodo.length === 0) return;
    const text = buildUnusedCopyText(scopedTodo, activeCategoryLabel);
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedUnused(true);
      notifySettingsSaved(
        `Copied ${scopedTodo.length} unused feature${scopedTodo.length === 1 ? '' : 's'} for your agent.`
      );
      clearTimeout(unusedTimerRef.current);
      unusedTimerRef.current = setTimeout(() => setCopiedUnused(false), 1800);
    }
  };
  const handleCopyToolChip = async (toolName) => {
    if (!toolName) return;
    const ok = await copyToClipboard(toolName);
    if (ok) {
      setCopiedToolName(toolName);
      clearTimeout(toolTimerRef.current);
      toolTimerRef.current = setTimeout(() => setCopiedToolName(''), 1400);
    }
  };
  const visibleDone = useMemo(() => {
    if (statusFilter === 'todo') return [];
    return categoryFilter === 'all'
      ? completed
      : completed.filter((item) => item.category === categoryFilter);
  }, [statusFilter, categoryFilter, completed]);

  const selectCategoryFilter = (nextCat) => {
    setCategoryFilter(nextCat);
    clearTimeout(unusedTimerRef.current);
    setCopiedUnused(false);
  };

  if (!rating) return null;
  const canShare = Boolean(isPublic && shareUrl);
  const score = Number(rating.score || 0);
  const totalFeatures = Number(rating.totalFeatures || completed.length + nextToTry.length);
  const completedCount = Number(rating.completedCount ?? completed.length);

  const handleCopy = async () => {
    if (!canShare) return;
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      notifySettingsSaved('Copied rating link to clipboard.');
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleShare = async () => {
    if (!canShare) return;
    const opened = openShareHub({
      kind: 'profile',
      title: shareTitle || `${title} · ${score}/100`,
      username: shareUsername || '',
      subtitle:
        shareSubtitle || `SPRAY.LAND Feature Rating (${completedCount}/${totalFeatures} features)`,
      shareUrl,
      previewImageUrl: sharePreviewImageUrl || ''
    });
    if (!opened) {
      await handleCopy();
    }
  };

  const renderItem = (item, isDone) => (
    <li
      key={item.id}
      className={`frd-item ${isDone ? 'is-done' : item.needsRevisit ? 'is-updated' : 'is-todo'}`}
      data-testid={`${testId}-item-${item.id}`}
    >
      <span className={`frd-item-check ${isDone ? 'is-done' : ''}`} aria-hidden="true">
        {isDone ? '✓' : '○'}
      </span>
      <div className="frd-item-body">
        <div className="frd-item-top">
          <span className="frd-item-label">
            <span aria-hidden="true">{item.emoji || '✨'}</span> {item.label}
          </span>
          {showToolNames && item.toolName && (
            <button
              type="button"
              className="frd-tool-code frd-tool-code-btn mono"
              aria-label={`Copy MCP tool name ${item.toolName}`}
              title={`Click to copy ${item.toolName}`}
              onClick={() => handleCopyToolChip(item.toolName)}
            >
              {copiedToolName === item.toolName ? `✓ ${item.toolName}` : item.toolName}
            </button>
          )}
          {item.needsRevisit && !isDone && (
            <span className="frd-tag is-updated">Updated v{item.version}</span>
          )}
          {item.isNew && !isDone && !item.needsRevisit && (
            <span className="frd-tag is-new">New</span>
          )}
          {showToolNames && Number(item.count || 0) > 0 && (
            <span className="frd-count-pill mono">{item.count}×</span>
          )}
          {Number(item.points || 0) > 0 && (
            <span className="frd-pts-pill mono">+{item.points}</span>
          )}
        </div>
        {item.tip && <div className="frd-item-tip">{item.tip}</div>}
      </div>
    </li>
  );

  return (
    <div
      className="frd-panel"
      data-testid={testId}
      data-score={score}
      data-completed={completedCount}
      data-total={totalFeatures}
    >
      <div className="frd-head">
        <div className="frd-head-info">
          <div className="frd-head-title-row">
            <strong className="frd-title">{title}</strong>
            <span className="frd-score-pill mono">{score}/100</span>
          </div>
          {subtitle && <div className="frd-subtitle">{subtitle}</div>}
        </div>
        <div className="frd-head-actions">
          {canShare ? (
            <>
              <button
                type="button"
                className={`btn btn-xs btn-outline frd-icon-btn ${copied ? 'is-copy-confirmed' : ''}`.trim()}
                data-testid={copyTestId}
                aria-label={`Copy link for ${title}`}
                title="Copy link"
                onClick={handleCopy}
              >
                {copied ? (
                  '✓'
                ) : (
                  <XeroIcon emoji="🔗" size={12} alt="Copy link" />
                )}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline frd-icon-btn"
                data-testid={shareTestId}
                aria-label={`Share ${title}`}
                title="Share"
                onClick={handleShare}
              >
                <ShareIcon size={12} />
              </button>
            </>
          ) : (
            <span className="frd-private-pill" data-testid={`${testId}-private-pill`}>
              🔒 Private
            </span>
          )}
          {typeof onClose === 'function' && (
            <button
              type="button"
              className="btn btn-xs btn-outline frd-icon-btn"
              aria-label={`Collapse ${title}`}
              title="Collapse"
              onClick={onClose}
            >
              ▴
            </button>
          )}
        </div>
      </div>

      <div className="profile-feature-rating-track" aria-hidden="true">
        <div className="profile-feature-rating-fill" style={{ width: `${score}%` }} />
      </div>

      <div className="frd-filter-row">
        <div className="frd-seg" role="tablist" aria-label="Filter completion state">
          {[
            { id: 'all', label: `All (${totalFeatures})` },
            { id: 'todo', label: `Unused (${nextToTry.length})` },
            { id: 'done', label: `Used (${completedCount})` }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.id}
              className={`frd-seg-btn ${statusFilter === tab.id ? 'is-active' : ''}`.trim()}
              onClick={() => setStatusFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {typeof buildUnusedCopyText === 'function' && scopedTodo.length > 0 && (
          <button
            type="button"
            className={`frd-copy-unused-btn ${copiedUnused ? 'is-copy-confirmed' : ''}`.trim()}
            data-testid={unusedCopyTestId || `${testId}-copy-unused-btn`}
            aria-label={`Copy ${scopedTodo.length} unused features for ${title}`}
            title="Copy unused MCP features as a ready-to-paste prompt for your agent"
            onClick={handleCopyUnused}
          >
            {copiedUnused ? '✓ Copied' : `📋 Copy Unused (${scopedTodo.length})`}
          </button>
        )}
      </div>

      {availableCategories.length > 1 && (
        <div className="frd-cats" role="tablist" aria-label="Filter by feature category">
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === 'all'}
            className={`frd-cat-pill ${categoryFilter === 'all' ? 'is-active' : ''}`.trim()}
            onClick={() => selectCategoryFilter('all')}
          >
            All
          </button>
          {availableCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={categoryFilter === cat.id}
              className={`frd-cat-pill ${categoryFilter === cat.id ? 'is-active' : ''}`.trim()}
              onClick={() => selectCategoryFilter(cat.id)}
            >
              <span aria-hidden="true">{cat.emoji}</span> {cat.label}{' '}
              <span className="mono">{cat.done}/{cat.total}</span>
            </button>
          ))}
        </div>
      )}

      <div className="frd-scroll">
        {visibleDone.length === 0 && visibleTodo.length === 0 ? (
          <div className="frd-empty">No features match this filter.</div>
        ) : (
          <ul className="frd-list">
            {visibleTodo.map((item) => renderItem(item, false))}
            {visibleDone.map((item) => renderItem(item, true))}
          </ul>
        )}
      </div>

      {footerNote && <div className="frd-footnote">{footerNote}</div>}
    </div>
  );
}

/**
 * Expandable list of a user's paired/autonomous AI agents inside ProfileModal.
 * Each unique `(pairingCode, agentName)` agent displays its own 0–100 Feature Rating
 * and expands to inspect every accomplished & unused MCP capability with public Copy/Share icons.
 */
export default function AgentFeatureRatingsSection({
  agents = [],
  summary = null,
  isOwner = false,
  isPublic = false,
  showAgentNames = false,
  username = '',
  previewImageUrl = '',
  origin = '',
  pathname = '/',
  initialSelectedAgentKey = '',
  accountType = 'human',
  onToggleShowAgentNames = null,
  agentNamePrefBusy = false
}) {
  const safeAgents = useMemo(() => (Array.isArray(agents) ? agents.filter((a) => a?.agentKey) : []), [agents]);
  const [listExpanded, setListExpanded] = useState(() =>
    Boolean(
      (initialSelectedAgentKey && safeAgents.some((a) => a.agentKey === initialSelectedAgentKey)) ||
        accountType === 'agent'
    )
  );
  const [selectedKey, setSelectedKey] = useState(() => {
    if (initialSelectedAgentKey && safeAgents.some((a) => a.agentKey === initialSelectedAgentKey)) {
      return initialSelectedAgentKey;
    }
    return accountType === 'agent' && safeAgents[0]?.agentKey ? safeAgents[0].agentKey : '';
  });

  useEffect(() => {
    if (!initialSelectedAgentKey) return;
    if (safeAgents.some((a) => a.agentKey === initialSelectedAgentKey)) {
      setListExpanded(true);
      setSelectedKey(initialSelectedAgentKey);
    }
  }, [initialSelectedAgentKey, safeAgents]);

  if (safeAgents.length === 0) return null;

  const connectedCount =
    summary && Number.isFinite(Number(summary.connectedAgents))
      ? Number(summary.connectedAgents)
      : safeAgents.filter((a) => a.isConnected).length;
  const highestScore =
    summary && Number.isFinite(Number(summary.highestScore))
      ? Number(summary.highestScore)
      : safeAgents.reduce((m, a) => Math.max(m, Number(a.rating?.score || 0)), 0);
  const singleAgent = safeAgents.length === 1 ? safeAgents[0] : null;
  const hasHiddenPublicNames = isOwner && !showAgentNames && safeAgents.some((a) => a.isNameHiddenPublicly);

  return (
    <div className="profile-agents-section" data-testid="profile-agents-section">
      <button
        type="button"
        className={`profile-agents-toggle ${listExpanded ? 'is-open' : ''}`.trim()}
        data-testid="profile-agents-toggle"
        aria-expanded={listExpanded}
        onClick={() => setListExpanded((prev) => !prev)}
      >
        <div className="profile-agents-toggle-left">
          <XeroIcon emoji="🤖" size={14} />
          <span className="profile-feature-rating-label">
            {safeAgents.length === 1 ? 'AI Agent Rating' : `AI Agents (${safeAgents.length})`}
          </span>
          {connectedCount > 0 && (
            <span className="profile-agents-live-pill">
              {connectedCount} live
            </span>
          )}
        </div>
        <div className="profile-agents-toggle-right">
          {singleAgent ? (
            <strong className="profile-feature-rating-score mono">
              {singleAgent.displayName} · {Number(singleAgent.rating?.score || 0)}/100
            </strong>
          ) : (
            <strong className="profile-feature-rating-score mono">
              Best {highestScore}/100
            </strong>
          )}
          <span className="profile-agents-caret" aria-hidden="true">
            {listExpanded ? '▴' : '▾'}
          </span>
        </div>
      </button>

      {listExpanded && (
        <div className="profile-agents-list" data-testid="profile-agents-list">
          {hasHiddenPublicNames && (
            <div className="profile-agents-privacy-hint">
              <span>
                Public visitors see generic labels (e.g. &ldquo;AI Agent #1&rdquo;) until{' '}
                <strong>Show Agent Names</strong> is enabled.
              </span>
              {typeof onToggleShowAgentNames === 'function' && (
                <button
                  type="button"
                  className="btn btn-xs btn-outline profile-agents-show-names-btn"
                  data-testid="profile-agents-show-names-toggle"
                  disabled={agentNamePrefBusy}
                  onClick={onToggleShowAgentNames}
                >
                  {agentNamePrefBusy ? 'Saving…' : 'Show Agent Names'}
                </button>
              )}
            </div>
          )}
          {safeAgents.map((agent) => {
            const rating = agent.rating || {};
            const score = Number(rating.score || 0);
            const completedCount = Number(rating.completedCount || 0);
            const totalFeatures = Number(rating.totalFeatures || 0);
            const totalCalls = Number(rating.totalCalls || 0);
            const isSelected = selectedKey === agent.agentKey;
            const statusMeta = AGENT_STATUS_META[agent.status] || AGENT_STATUS_META.revoked;
            const resolvedShareUrl = isPublic
              ? agent.shareUrl ||
                (username
                  ? buildPublicAgentRatingUrl({
                      origin,
                      pathname,
                      username,
                      agentKey: agent.agentKey
                    })
                  : '')
              : '';
            const subtitleParts = [`${completedCount}/${totalFeatures} features`];
            if (totalCalls > 0) subtitleParts.push(`${totalCalls} tool call${totalCalls === 1 ? '' : 's'}`);
            if (isOwner && agent.codeHint) subtitleParts.push(`Code ${agent.codeHint}`);

            return (
              <div
                key={agent.agentKey}
                className={`profile-agent-card ${isSelected ? 'is-selected' : ''}`.trim()}
              >
                <button
                  type="button"
                  className="profile-agent-row-btn"
                  data-testid={`profile-agent-row-${agent.agentKey}`}
                  data-agent-score={score}
                  aria-expanded={isSelected}
                  onClick={() =>
                    setSelectedKey((prev) => (prev === agent.agentKey ? '' : agent.agentKey))
                  }
                >
                  <div className="profile-agent-row-top">
                    <span className="profile-agent-row-name">{agent.displayName}</span>
                    <span className={`profile-agent-status-chip ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                    {agent.keyConnected && agent.isConnected && (
                      <span className="mcp-code-key-chip" title="Wallet key verified">
                        🔑
                      </span>
                    )}
                    {isOwner && agent.codeHint && (
                      <span className="profile-agent-code-hint mono" title="Pairing code suffix">
                        {agent.codeHint}
                      </span>
                    )}
                    <span className="profile-agent-row-right">
                      <span className="profile-agent-row-ratio mono">
                        {completedCount}/{totalFeatures}
                      </span>
                      <strong className="profile-feature-rating-score mono">{score}/100</strong>
                      <span className="profile-agents-caret" aria-hidden="true">
                        {isSelected ? '▴' : '▾'}
                      </span>
                    </span>
                  </div>
                  <div className="profile-feature-rating-track" aria-hidden="true">
                    <div className="profile-feature-rating-fill is-agent" style={{ width: `${score}%` }} />
                  </div>
                </button>

                {isSelected && (
                  <FeatureRatingDetailPanel
                    testId={`profile-agent-rating-panel-${agent.agentKey}`}
                    title={agent.displayName}
                    subtitle={subtitleParts.join(' · ')}
                    rating={rating}
                    categories={AGENT_FEATURE_CATEGORIES}
                    isPublic={Boolean(isPublic && resolvedShareUrl)}
                    shareUrl={resolvedShareUrl}
                    shareTitle={`${agent.displayName} · ${score}/100`}
                    shareSubtitle={`AI Agent Feature Rating on @${username || 'creator'} (${completedCount}/${totalFeatures} features)`}
                    shareUsername={username}
                    sharePreviewImageUrl={
                      (isPublic &&
                        username &&
                        buildAgentRatingOgImageUrl({
                          apiOrigin: API_BASE || origin,
                          username,
                          agentKey: agent.agentKey
                        })) ||
                      previewImageUrl
                    }
                    copyTestId={`agent-rating-copy-btn-${agent.agentKey}`}
                    shareTestId={`agent-rating-share-btn-${agent.agentKey}`}
                    unusedCopyTestId={`agent-rating-copy-unused-btn-${agent.agentKey}`}
                    buildUnusedCopyText={(items, categoryLabel) =>
                      formatUnusedAgentFeaturesPrompt(agent, {
                        items,
                        categoryLabel,
                        apiOrigin: API_BASE || origin || 'https://api.spray.land'
                      })
                    }
                    showToolNames
                    footerNote={`Weighted dynamically across all ${totalFeatures} live MCP features. Whenever new features are added or updated, scores scale down until this agent uses them.`}
                    onClose={() => setSelectedKey('')}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
