import React from 'react';
import { isWithinDirectionsRange } from '../../utils/landDirectionsQr.js';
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
  distanceLabel = '',
  distanceMeters = null,
  googleMapsUrl = '',
  onOpenArCamera = null
}) {
  const msgLabel = formatIrlChatMessageCount(messageCount);
  const safePins = Math.max(0, Math.floor(Number(pinCount) || 0));
  const showDirectionsLink = Boolean(
    googleMapsUrl &&
      (distanceMeters === null ||
        distanceMeters === undefined ||
        isWithinDirectionsRange(distanceMeters))
  );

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
          Visit <strong>{landName}</strong> in person on Mobile AR with your live camera to unlock,
          read, and post in this land&apos;s encrypted chat.
        </span>
        {(typeof onOpenArCamera === 'function' || showDirectionsLink) && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            {typeof onOpenArCamera === 'function' && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                data-testid="irl-chat-open-ar-btn"
                onClick={onOpenArCamera}
              >
                <XeroIcon emoji="📷" size={12} /> Enable AR Camera
              </button>
            )}
            {showDirectionsLink && (
              <a
                href={googleMapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-xs"
                data-testid="irl-chat-directions-link"
              >
                <XeroIcon emoji="🧭" size={12} /> Get Directions
              </a>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
