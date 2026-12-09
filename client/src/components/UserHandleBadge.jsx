import React from 'react';
import {
  resolveActorAttribution,
  resolveSafeUserAvatar
} from '../../../shared/userDisplay.mjs';
import InfoTip from './InfoTip.jsx';

/**
 * Displays a user's chosen `@username` paired with their profile icon
 * (or a crisp SPRAY.LAND monogram emblem when no custom icon is uploaded).
 *
 * Privacy & AI attribution rules:
 *  - NEVER displays raw Google first/last names, emails, email local-parts,
 *    or raw Gmail profile photos.
 *  - For AI-placed items, ALWAYS renders a crisp `AI` label alongside the paired
 *    human primary account holder's `@username` (or the registered agent name ONLY
 *    when the human owner explicitly enabled `showAgentNames`), plus an `i` InfoTip
 *    explaining the human collaborator relationship.
 */
export default function UserHandleBadge({
  user = null,
  username = '',
  avatarImage = '',
  isAgent = false,
  isAiPlaced = false,
  collaboratorUsername = '',
  collaboratorHandle = '',
  collaboratorNote = '',
  agentName = '',
  showAgentName = false,
  showCollaboratorInfo = true,
  fallback = 'Creator',
  size = 'sm', // 'xs' | 'sm' | 'md'
  className = '',
  interactive = false,
  onClick = null,
  onAvatarClick = null,
  avatarAriaLabel = '',
  avatarTitle = '',
  avatarTestId = '',
  title = ''
}) {
  const merged = user && typeof user === 'object' ? { ...user } : {};
  if (username) merged.username = username;
  if (avatarImage) merged.avatarImage = avatarImage;
  if (isAgent) merged.isAgent = true;
  if (isAiPlaced) merged.isAiPlaced = true;
  if (collaboratorUsername) merged.collaboratorUsername = collaboratorUsername;
  if (agentName) merged.agentName = agentName;
  if (showAgentName) merged.showAgentName = true;

  const attr = resolveActorAttribution(merged, {
    fallback: isAgent || isAiPlaced ? 'AI Agent' : fallback,
    includeAt: true
  });
  const agent = attr.isAiPlaced || isAgent || isAiPlaced;
  const resolvedHandle = attr.displayHandle;
  const bareUsername = attr.primaryUsername;
  const avatarSrc = resolveSafeUserAvatar(avatarImage || attr.avatar || merged);
  const initial =
    String(bareUsername || resolvedHandle || (agent ? 'A' : 'G'))
      .replace(/^@+/, '')
      .slice(0, 1)
      .toUpperCase() || 'G';

  const primaryLabel =
    String(collaboratorHandle || '').trim() ||
    (bareUsername ? `@${bareUsername}` : attr.primaryHandle || '');
  const resolvedNote =
    String(collaboratorNote || merged.collaboratorNote || '').trim() ||
    attr.collaboratorNote ||
    (primaryLabel
      ? `Placed by an AI agent collaborating with primary human account ${primaryLabel}.`
      : 'Placed by an autonomous AI agent.');

  const shouldRenderInfo = Boolean(agent && showCollaboratorInfo && resolvedNote);

  const sizeClass = size === 'xs' ? 'is-xs' : size === 'md' ? 'is-md' : 'is-sm';
  const combinedClass = [
    'user-handle-badge',
    sizeClass,
    agent ? 'is-agent' : '',
    onClick || interactive ? 'is-interactive' : '',
    className
  ]
    .filter(Boolean)
    .join(' ');

  const avatarNode = avatarSrc ? (
    <img
      src={avatarSrc}
      alt=""
      className="user-handle-avatar"
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span
      className="user-handle-avatar-fallback"
      aria-hidden="true"
      data-testid={agent ? 'user-handle-ai-pill' : undefined}
    >
      {agent ? 'AI' : initial}
    </span>
  );

  const content = (
    <>
      {onAvatarClick && !onClick ? (
        <button
          type="button"
          className="user-handle-avatar-btn"
          data-testid={avatarTestId || undefined}
          aria-label={avatarAriaLabel || `View ${primaryLabel || resolvedHandle}'s profile image`}
          title={avatarTitle || 'View profile image larger'}
          onClick={(e) => {
            e.stopPropagation();
            onAvatarClick(e);
          }}
        >
          {avatarNode}
        </button>
      ) : (
        avatarNode
      )}
      {agent && avatarSrc && (
        <span
          className="user-handle-ai-pill"
          data-testid="user-handle-ai-pill"
          aria-label="Placed by AI agent"
        >
          AI
        </span>
      )}
      <span className="user-handle-text">{resolvedHandle}</span>
    </>
  );

  const badgeEl = onClick ? (
    <button
      type="button"
      className={combinedClass}
      onClick={onClick}
      title={title || `View ${primaryLabel || resolvedHandle}'s profile`}
      data-testid="user-handle-badge"
      data-ai-placed={agent ? 'true' : 'false'}
    >
      {content}
    </button>
  ) : (
    <span
      className={combinedClass}
      title={title || resolvedHandle}
      data-testid="user-handle-badge"
      data-ai-placed={agent ? 'true' : 'false'}
    >
      {content}
    </span>
  );

  if (!shouldRenderInfo) {
    return badgeEl;
  }

  return (
    <span className={`user-handle-badge-wrap ${sizeClass}`}>
      {badgeEl}
      <span
        className="user-handle-collab-info"
        data-testid="user-handle-collab-info"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <InfoTip
          title="AI Agent & Human Collaborator"
          mode="popover"
          className="user-handle-collab-tip"
        >
          {attr.showAgentName && attr.agentName && primaryLabel ? (
            <>
              AI agent <strong>{attr.agentName}</strong> is paired with human collaborator{' '}
              <strong>{primaryLabel}</strong> (primary account holder).
            </>
          ) : primaryLabel ? (
            <>
              This AI agent has a human collaborator with primary account name{' '}
              <strong>{primaryLabel}</strong>.
            </>
          ) : (
            resolvedNote
          )}
        </InfoTip>
      </span>
    </span>
  );
}
