import React from 'react';
import XeroIcon from './XeroIcon.jsx';

/**
 * Stylized, crisp mini-screenshot UI previews for https://new.spray.land feature cards.
 * Uses pure CSS/SVG + XeroEmojis so cards load instantaneously, stay razor-sharp at 4K,
 * match SPRAY.LAND's exact dark neon aesthetic, and communicate each feature visually
 * without a single word of technical jargon.
 */
export default function WhatsNewVisual({ kind = 'recent' }) {
  switch (kind) {
    case 'dao':
    case 'vote':
      return (
        <div className="wn-scene wn-scene-dao" aria-hidden="true">
          <div className="wn-mock-card">
            <div className="wn-mock-row">
              <span className="wn-mock-pill is-gold">
                <XeroIcon emoji="🏛️" size={11} /> Twin Palms DAO
              </span>
              <span className="wn-mock-muted">3 / 5 seats</span>
            </div>
            <div className="wn-mock-title">Add Neon Archway Sculpture?</div>
            <div className="wn-mock-bar">
              <span className="wn-mock-bar-fill is-teal" style={{ width: '78%' }} />
            </div>
            <div className="wn-mock-row">
              <span className="wn-mock-btn is-primary">
                <XeroIcon emoji="✅" size={10} /> Yes · 78%
              </span>
              <span className="wn-mock-btn is-danger">
                <XeroIcon emoji="❌" size={9} /> No
              </span>
              <span className="wn-mock-muted" style={{ marginLeft: 'auto' }}>
                <XeroIcon emoji="🗳️" size={11} /> Open
              </span>
            </div>
          </div>
        </div>
      );

    case 'activities':
      return (
        <div className="wn-scene wn-scene-activities" aria-hidden="true">
          <div className="wn-mini-grid">
            <div className="wn-mini-tile is-teal">
              <XeroIcon emoji="🔎" size={18} />
              <span>Signal Hunt</span>
            </div>
            <div className="wn-mini-tile is-pink">
              <XeroIcon emoji="🪐" size={18} />
              <span>Gravity Pad</span>
            </div>
            <div className="wn-mini-tile is-gold">
              <XeroIcon emoji="🏁" size={18} />
              <span>Speed Ring</span>
            </div>
          </div>
          <div className="wn-mock-toast">
            <span>
              <XeroIcon emoji="🎉" size={11} /> Activity Live!
            </span>
            <span className="wn-mock-pill is-soft">↩ Undo</span>
          </div>
        </div>
      );

    case 'triggers':
      return (
        <div className="wn-scene wn-scene-triggers" aria-hidden="true">
          <div className="wn-radar">
            <span className="wn-radar-ring r1" />
            <span className="wn-radar-ring r2" />
            <span className="wn-radar-core">
              <XeroIcon emoji="⚡" size={20} />
            </span>
          </div>
          <div className="wn-floating-chips">
            <span className="wn-mock-pill is-teal">🚶 Walk Near</span>
            <span className="wn-mock-pill is-pink">🎵 Play Audio</span>
            <span className="wn-mock-pill is-gold">🖼️ Open Media</span>
          </div>
        </div>
      );

    case 'keys':
      return (
        <div className="wn-scene wn-scene-keys" aria-hidden="true">
          <div className="wn-key-trio">
            <span className="wn-cam-badge">
              <XeroIcon emoji="📱" size={14} /> ✓
            </span>
            <span className="wn-key-orb">
              <XeroIcon emoji="🔑" size={22} />
            </span>
            <span className="wn-cam-badge">
              <XeroIcon emoji="📱" size={14} /> ✓
            </span>
          </div>
          <div className="wn-mock-pill is-teal">
            <XeroIcon emoji="✨" size={11} /> Unlocked together · 3 / 3
          </div>
        </div>
      );

    case 'transport':
      return (
        <div className="wn-scene wn-scene-transport" aria-hidden="true">
          <div className="wn-transport-track">
            <div className="wn-plot-box is-pink">
              <span>Plaza A</span>
            </div>
            <div className="wn-transport-arc">
              <span className="wn-transport-rocket">
                <XeroIcon emoji="🚀" size={17} />
              </span>
              <span className="wn-transport-dash" />
            </div>
            <div className="wn-plot-box is-teal">
              <span>Park B</span>
            </div>
          </div>
          <div className="wn-mock-pill is-soft">
            <XeroIcon emoji="🤝" size={11} /> Approved by both owners
          </div>
        </div>
      );

    case 'share_links':
      return (
        <div className="wn-scene wn-scene-links" aria-hidden="true">
          <div className="wn-mock-card">
            <div className="wn-mock-row">
              <span className="wn-mock-title">
                <XeroIcon emoji="🏗️" size={12} /> Land minted: &ldquo;PREMIUM&rdquo;
              </span>
              <span className="wn-mock-red-x">
                <XeroIcon emoji="❌" size={10} />
              </span>
            </div>
            <div className="wn-mock-muted" style={{ marginTop: 2 }}>
              Ready on the map — rename or share anytime.
            </div>
            <div className="wn-mock-row" style={{ marginTop: 7 }}>
              <span className="wn-mock-btn is-primary">
                <XeroIcon emoji="✏️" size={10} /> Rename
              </span>
              <span className="wn-mock-btn is-outline">
                <XeroIcon emoji="📍" size={10} /> Land
              </span>
              <span className="wn-mock-link-dot">
                <XeroIcon emoji="🔗" size={11} />
              </span>
            </div>
          </div>
        </div>
      );

    case 'units':
      return (
        <div className="wn-scene wn-scene-units" aria-hidden="true">
          <div className="wn-units-pair">
            <div className="wn-unit-chip">
              <span className="wn-mock-muted">Metric</span>
              <strong>77×38×159m</strong>
            </div>
            <span className="wn-unit-arrow">⇄</span>
            <div className="wn-unit-chip is-active">
              <span className="wn-mock-muted">Imperial</span>
              <strong>253×125×522ft</strong>
            </div>
          </div>
          <div className="wn-mock-pill is-teal">
            <XeroIcon emoji="🌍" size={11} /> Auto-matched to your region
          </div>
        </div>
      );

    case 'ai_badge':
      return (
        <div className="wn-scene wn-scene-ai" aria-hidden="true">
          <div className="wn-mock-card">
            <div className="wn-mock-row">
              <XeroIcon emoji="🧊" size={14} />
              <strong className="wn-mock-title">Golden Obelisk</strong>
              <span className="wn-ai-pill">AI</span>
              <span className="wn-handle-text">@yourname</span>
              <span className="wn-info-dot">i</span>
            </div>
            <div className="wn-mock-row" style={{ marginTop: 8 }}>
              <span className="wn-mock-pill is-teal">
                <XeroIcon emoji="🛡️" size={10} /> Private email hidden
              </span>
              <span className="wn-mock-pill is-soft">Toggle in Settings</span>
            </div>
          </div>
        </div>
      );

    case 'gizmo':
      return (
        <div className="wn-scene wn-scene-gizmo" aria-hidden="true">
          <div className="wn-gizmo-stage">
            <svg viewBox="0 0 180 94" className="wn-gizmo-svg">
              <line x1="90" y1="80" x2="90" y2="12" stroke="#00f5d4" strokeWidth="2.5" strokeDasharray="4 3" />
              <line x1="34" y1="54" x2="146" y2="54" stroke="#ff2a85" strokeWidth="2" strokeDasharray="4 3" />
              <polygon points="90,22 106,34 102,72 78,72 74,34" fill="rgba(255,209,102,0.22)" stroke="#ffd166" strokeWidth="2" />
              <circle cx="90" cy="14" r="5" fill="#00f5d4" />
              <circle cx="144" cy="54" r="5" fill="#ff2a85" />
              <circle cx="36" cy="54" r="5" fill="#ffd166" />
            </svg>
          </div>
          <div className="wn-mock-row" style={{ justifyContent: 'center' }}>
            <span className="wn-mock-pill is-gold">⭐ Most Used</span>
            <span className="wn-mock-pill is-pink">⚠️ Delete Confirm</span>
          </div>
        </div>
      );

    case 'alerts':
      return (
        <div className="wn-scene wn-scene-alerts" aria-hidden="true">
          <div className="wn-bell-hero">
            <div className="wn-bell-box">
              <XeroIcon emoji="🔔" size={26} />
              <span className="wn-bell-count">2</span>
            </div>
            <div className="wn-bell-lines">
              <span className="wn-mock-pill is-teal">✨ New art on Twin Palms</span>
              <span className="wn-mock-pill is-gold">🗳️ Vote open · 2h left</span>
            </div>
          </div>
        </div>
      );

    case 'snapshot':
      return (
        <div className="wn-scene wn-scene-snapshot" aria-hidden="true">
          <div className="wn-viewfinder">
            <span className="wn-vf-corner tl" />
            <span className="wn-vf-corner tr" />
            <span className="wn-vf-corner bl" />
            <span className="wn-vf-corner br" />
            <XeroIcon emoji="📸" size={24} />
            <span className="wn-vf-label">Hold steady · 2s snap</span>
          </div>
        </div>
      );

    case 'chat':
      return (
        <div className="wn-scene wn-scene-chat" aria-hidden="true">
          <div className="wn-chat-stack">
            <div className="wn-chat-bubble is-left">
              <XeroIcon emoji="👋" size={11} /> Love this new sculpture!
            </div>
            <div className="wn-chat-bubble is-right">
              Thanks! Just placed it live <XeroIcon emoji="🎨" size={11} />
            </div>
            <div className="wn-mock-muted" style={{ textAlign: 'center', fontSize: 10 }}>
              <XeroIcon emoji="🔒" size={10} /> Private on-site lounge
            </div>
          </div>
        </div>
      );

    case 'profile':
      return (
        <div className="wn-scene wn-scene-profile" aria-hidden="true">
          <div className="wn-mock-card">
            <div className="wn-mock-row">
              <XeroIcon emoji="⭐" size={13} />
              <strong className="wn-mock-title">Feature Rating</strong>
              <span className="wn-score-gold">74/100</span>
              <span className="wn-info-dot">i</span>
            </div>
            <div className="wn-mock-bar" style={{ marginTop: 8 }}>
              <span className="wn-mock-bar-fill is-rainbow" style={{ width: '74%' }} />
            </div>
          </div>
        </div>
      );

    case 'recent':
    default:
      return (
        <div className="wn-scene wn-scene-recent" aria-hidden="true">
          <div className="wn-mock-tabs">
            <span>Nearest</span>
            <span>All</span>
            <span className="is-active">
              <XeroIcon emoji="✨" size={10} /> Recent
            </span>
          </div>
          <div className="wn-label-pill">
            <span className="wn-label-dot" />
            <strong>Twin Palms</strong>
            <span className="wn-mock-pill is-teal">Details</span>
            <XeroIcon emoji="👀" size={12} />
            <XeroIcon emoji="🔗" size={11} />
          </div>
        </div>
      );
  }
}
