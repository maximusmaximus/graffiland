import React, { useState } from 'react';
import { ADMIN_SECTION_INFO } from './adminGuideContent.js';

/**
 * Clear, scannable, toggleable section info box for the SPRAY.LAND Admin Portal.
 * Explains what each section shows, available actions, required RBAC permissions,
 * and links directly into the corresponding interactive Operator Guide chapter.
 */
export default function AdminInfoBox({
  sectionKey,
  info: customInfo = null,
  visible = true,
  compact = false,
  onOpenGuide = null,
  className = ''
}) {
  const [expanded, setExpanded] = useState(false);
  if (!visible) return null;

  const info = customInfo || ADMIN_SECTION_INFO[sectionKey];
  if (!info) return null;

  const hasDetails = Boolean(
    (Array.isArray(info.details) && info.details.length > 0) || info.endpoint
  );
  const tone = info.tone || 'teal';

  return (
    <aside
      className={`adm-info-box tone-${tone} ${compact ? 'is-compact' : ''} ${className}`.trim()}
      role="note"
      aria-label={`About ${info.title}`}
      data-testid={`admin-info-${info.id || sectionKey || 'box'}`}
    >
      <div className="adm-info-top">
        <div className="adm-info-heading">
          <span className="adm-info-icon" aria-hidden="true">
            {info.icon || 'ℹ️'}
          </span>
          <strong className="adm-info-title">{info.title}</strong>
          {info.permission && (
            <span className="adm-info-perm mono" title="Required RBAC permission">
              🔐 {info.permission}
            </span>
          )}
        </div>
        <div className="adm-info-actions">
          {hasDetails && (
            <button
              type="button"
              className="adm-info-link"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '▴ Less' : '▾ Specs'}
            </button>
          )}
          {onOpenGuide && info.guideSection && (
            <button
              type="button"
              className="adm-info-link is-guide"
              onClick={() => onOpenGuide(info.guideSection)}
              title={`Open "${info.title}" in the Operator Guide`}
            >
              📖 Guide
            </button>
          )}
        </div>
      </div>

      <p className="adm-info-summary">{info.summary}</p>

      {Array.isArray(info.chips) && info.chips.length > 0 && (
        <div className="adm-info-chips">
          {info.chips.map((chip) => (
            <span key={chip} className="adm-info-chip">
              {chip}
            </span>
          ))}
        </div>
      )}

      {expanded && hasDetails && (
        <div className="adm-info-details">
          {Array.isArray(info.details) && info.details.length > 0 && (
            <ul className="adm-info-list">
              {info.details.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          )}
          {info.endpoint && (
            <div className="adm-info-endpoint mono">
              <span>🌐 Endpoint:</span> <code>{info.endpoint}</code>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
