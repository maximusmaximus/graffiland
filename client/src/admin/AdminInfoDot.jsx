import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ADMIN_SECTION_INFO } from './adminGuideContent.js';
import { copyTextToClipboard } from './adminPromptCompiler.js';

const openDotClosers = new Map();

export function closeAllAdminInfoDots(exceptId = '') {
  for (const [id, closeFn] of openDotClosers.entries()) {
    if (id !== exceptId) closeFn();
  }
}

/**
 * Compact clickable `"i"` info icon button for `admin.spray.land`.
 * Renders a viewport-clamped, portal-mounted popover that stays open while reading
 * and closes cleanly on outside click, `Escape`, `✕`, or opening another `"i"`.
 */
export default function AdminInfoDot({
  sectionKey = '',
  id = '',
  icon = '',
  title = '',
  summary = '',
  bullets = null,
  chips = null,
  permission = '',
  endpoint = '',
  codeSnippet = '',
  copyLabel = 'Copy snippet',
  tone = '',
  guideSection = '',
  onOpenGuide = null,
  size = 'sm',
  testId = ''
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, maxWidth: 380, ready: false });
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const dotId = useId();

  const preset = sectionKey ? ADMIN_SECTION_INFO[sectionKey] : null;
  const resolvedTitle = title || preset?.title || 'Details';
  const resolvedIcon = icon || preset?.icon || 'ℹ️';
  const resolvedSummary = summary || preset?.summary || '';
  const resolvedBullets = Array.isArray(bullets)
    ? bullets
    : Array.isArray(preset?.details)
      ? preset.details
      : [];
  const resolvedChips = Array.isArray(chips)
    ? chips
    : Array.isArray(preset?.chips)
      ? preset.chips
      : [];
  const resolvedPerm = permission || preset?.permission || '';
  const resolvedEndpoint = endpoint || preset?.endpoint || '';
  const resolvedTone = tone || preset?.tone || 'teal';
  const resolvedGuide = guideSection || preset?.guideSection || '';
  const resolvedTestId = testId || `admin-idot-${id || sectionKey || 'info'}`;

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined' || !btnRef.current) return undefined;
    const place = () => {
      const btnRect = btnRef.current?.getBoundingClientRect();
      if (!btnRect) return;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const margin = 10;
      const maxWidth = Math.min(410, Math.max(240, vw - margin * 2));
      const panelEl = panelRef.current;
      const panelW = panelEl ? Math.min(panelEl.offsetWidth || maxWidth, maxWidth) : maxWidth;
      const panelH = panelEl ? panelEl.offsetHeight || 220 : 220;

      let left = btnRect.left;
      if (left + panelW > vw - margin) {
        left = vw - margin - panelW;
      }
      if (left < margin) left = margin;

      const spaceBelow = vh - btnRect.bottom - margin;
      const spaceAbove = btnRect.top - margin;
      let top = btnRect.bottom + 7;
      if (spaceBelow < panelH && spaceAbove > spaceBelow) {
        top = Math.max(margin, btnRect.top - panelH - 7);
      } else if (top + panelH > vh - margin) {
        top = Math.max(margin, vh - margin - panelH);
      }
      setPos({ top: Math.round(top), left: Math.round(left), maxWidth, ready: true });
    };
    place();
    const raf = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(place) : 0;
    window.addEventListener('resize', place, { passive: true });
    return () => {
      if (raf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
    };
  }, [open, resolvedSummary, resolvedBullets.length, codeSnippet]);

  useEffect(() => {
    if (!open) return undefined;
    openDotClosers.set(dotId, () => setOpen(false));

    const onClickOutside = (ev) => {
      const target = ev.target;
      if (btnRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('click', onClickOutside);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      openDotClosers.delete(dotId);
      document.removeEventListener('click', onClickOutside);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, dotId]);

  const toggle = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const next = !open;
    if (next) closeAllAdminInfoDots(dotId);
    setOpen(next);
  };

  async function handleCopy(ev) {
    ev.stopPropagation();
    if (!codeSnippet) return;
    const ok = await copyTextToClipboard(codeSnippet);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  const popoverNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={panelRef}
            id={dotId}
            role="dialog"
            aria-label={`Info: ${resolvedTitle}`}
            data-testid={`${resolvedTestId}-popover`}
            className={`adm-idot-pop tone-${resolvedTone}`}
            style={{
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              width: `${pos.maxWidth}px`,
              opacity: pos.ready ? 1 : 0.98
            }}
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="adm-idot-head">
              <div className="adm-idot-title-row">
                <span aria-hidden="true">{resolvedIcon}</span>
                <strong>{resolvedTitle}</strong>
              </div>
              <button
                type="button"
                className="adm-idot-close"
                aria-label={`Close ${resolvedTitle} info`}
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>

            {resolvedPerm && (
              <div className="adm-info-perm mono" style={{ alignSelf: 'flex-start' }}>
                🔐 {resolvedPerm}
              </div>
            )}

            {resolvedSummary && <p className="adm-idot-summary">{resolvedSummary}</p>}

            {resolvedChips.length > 0 && (
              <div className="adm-info-chips">
                {resolvedChips.map((chip) => (
                  <span key={chip} className="adm-info-chip">
                    {chip}
                  </span>
                ))}
              </div>
            )}

            {resolvedBullets.length > 0 && (
              <ul className="adm-idot-list">
                {resolvedBullets.map((b, idx) => (
                  <li key={idx}>{b}</li>
                ))}
              </ul>
            )}

            {resolvedEndpoint && (
              <div className="adm-info-endpoint mono">
                <span>🌐</span> <code>{resolvedEndpoint}</code>
              </div>
            )}

            {codeSnippet && (
              <div className="adm-idot-code-wrap">
                <div className="adm-idot-code-bar">
                  <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                    Example
                  </span>
                  <button type="button" className="adm-info-link" onClick={handleCopy}>
                    {copied ? '✓ Copied' : `📋 ${copyLabel}`}
                  </button>
                </div>
                <pre className="adm-code" style={{ maxHeight: 170, fontSize: 10.5 }}>
                  {codeSnippet}
                </pre>
              </div>
            )}

            {onOpenGuide && resolvedGuide && (
              <div className="adm-idot-foot">
                <button
                  type="button"
                  className="adm-info-link is-guide"
                  onClick={() => {
                    setOpen(false);
                    onOpenGuide(resolvedGuide);
                  }}
                >
                  📖 Open Full Guide Chapter →
                </button>
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <span className="adm-idot-wrap" onClick={(ev) => ev.stopPropagation()}>
      <button
        ref={btnRef}
        type="button"
        className={`adm-idot-btn is-${size} ${open ? 'is-open' : ''}`}
        data-testid={resolvedTestId}
        aria-label={`Info: ${resolvedTitle}`}
        aria-expanded={open}
        aria-controls={open ? dotId : undefined}
        title={`Info: ${resolvedTitle}`}
        onClick={toggle}
      >
        i
      </button>
      {popoverNode}
    </span>
  );
}
