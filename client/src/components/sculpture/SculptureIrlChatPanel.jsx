import React from 'react';
import { formatIrlChatMessageCount } from '../../utils/sculpturePanelHelpers.js';
import XeroIcon from '../XeroIcon.jsx';

/**
 * "IRL Chat" panel (formerly "Land Chat Board (E2EE · One Shared Chat Per Land)").
 * Makes the physical in-person requirement unmistakable while always surfacing
 * how many messages live on this land.
 */
export default function SculptureIrlChatPanel({
  messageCount = 0,
  pinCount = 0,
  landName = 'this land',
  distanceLabel = ''
}) {
  const msgLabel = formatIrlChatMessageCount(messageCount);
  const safePins = Math.max(0, Math.floor(Number(pinCount) || 0));

  return (
    <section
      className="card sculpture-panel sculpture-irl-chat-panel"
      data-testid="sculpture-irl-chat-panel"
      aria-label="IRL Chat"
    >
      <div className="sculpture-panel-header">
        <div className="sculpture-panel-heading">
          <XeroIcon emoji="💬" size={17} />
          <span>IRL Chat</span>
          <span className="badge teal" data-testid="irl-chat-message-count" style={{ fontSize: 11 }}>
            <XeroIcon emoji="🔒" size={11} /> {msgLabel}
          </span>
        </div>
        {safePins > 0 && (
          <span className="badge gold" style={{ fontSize: 10 }}>
            <XeroIcon emoji="📌" size={11} /> {safePins} pinned note{safePins === 1 ? '' : 's'}
          </span>
        )}
      </div>

      <div className="sculpture-irl-chat-notice" data-testid="irl-chat-inperson-notice">
        <strong>
          <XeroIcon emoji="📍" size={13} /> In-person only
          {distanceLabel ? ` (${distanceLabel})` : ''}
        </strong>
        <span>
          You must physically be at <strong>{landName}</strong> in person on Mobile AR to unlock,
          read, and post in this land&apos;s end-to-end encrypted chat. Desktop browsers and servers
          cannot decrypt past messages.
        </span>
      </div>
    </section>
  );
}
