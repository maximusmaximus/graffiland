import React, { useEffect, useRef, useState } from 'react';
import { subscribeSettingsSaved } from '../utils/toastNotice.js';
import XeroIcon from './XeroIcon.jsx';

export default function SettingsSavedToast() {
  const [toast, setToast] = useState(null);
  const [copiedActionKey, setCopiedActionKey] = useState('');
  const timerRef = useRef(null);

  useEffect(() => {
    const unsub = subscribeSettingsSaved((detail) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setCopiedActionKey('');
      setToast(detail);
      timerRef.current = setTimeout(() => {
        setToast((cur) => (cur && cur.id === detail.id ? null : cur));
        timerRef.current = null;
      }, detail.durationMs || 3400);
    });
    return () => {
      unsub();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  if (!toast) return null;

  const isError = toast.tone === 'error';
  const isWarning = toast.tone === 'warning';
  const hasPrimaryAction = Boolean(
    toast.actionLabel && (typeof toast.onAction === 'function' || toast.actionHref)
  );
  const extraActions = Array.isArray(toast.extraActions) ? toast.extraActions : [];
  const hasAction = hasPrimaryAction || extraActions.length > 0;
  const icon = isError ? '⚠️' : isWarning ? '🔒' : toast.tone === 'info' ? 'ℹ️' : '✅';
  const isIconOnlyLandToast = /^(?:📍|🗺️)?\s*(?:go\s+to\s+land|open\s+land|land)\s*(?:→)?$/i.test(
    String(toast.actionLabel || '').trim()
  );
  const resolvedActionEmoji =
    String(toast.actionEmoji || '').trim() || (isIconOnlyLandToast ? '🗺️' : '');
  const isIconOnlyPrimaryAction = Boolean(
    (toast.actionIconOnly || isIconOnlyLandToast) && resolvedActionEmoji
  );
  const primaryActionAccessibleLabel =
    String(toast.actionAriaLabel || '').trim() ||
    (isIconOnlyLandToast ? 'Go to Land' : String(toast.actionLabel || '').trim());
  const primaryActionClass = `btn btn-xs btn-primary settings-saved-toast-action${
    isIconOnlyPrimaryAction ? ' notif-icon-only-btn' : ''
  }`;
  const primaryActionContent = isIconOnlyPrimaryAction ? (
    <XeroIcon emoji={resolvedActionEmoji} size={16} alt={primaryActionAccessibleLabel} />
  ) : (
    toast.actionLabel
  );

  return (
    <div
      className={`settings-saved-toast is-tone-${toast.tone || 'success'}${
        hasAction ? ' has-action' : ''
      }`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      data-testid="settings-saved-toast"
      data-tone={toast.tone || 'success'}
      data-has-action={hasAction ? 'true' : 'false'}
    >
      <div className="settings-saved-toast-row">
        <span className="settings-saved-toast-icon" aria-hidden="true">
          {icon}
        </span>
        <div className="settings-saved-toast-body">
          {toast.title && (
            <div className="settings-saved-toast-title" data-testid="settings-toast-title">
              {toast.title}
            </div>
          )}
          <div className="settings-saved-toast-text" data-testid="settings-toast-message">
            {toast.message}
          </div>
          {hasAction && (
            <div className="settings-saved-toast-actions">
              {hasPrimaryAction &&
                (toast.actionHref && typeof toast.onAction !== 'function' ? (
                  <a
                    href={toast.actionHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={primaryActionClass}
                    data-testid="settings-toast-action-btn"
                    data-resolve-action={toast.actionType || ''}
                    aria-label={isIconOnlyPrimaryAction ? primaryActionAccessibleLabel : undefined}
                    title={isIconOnlyPrimaryAction ? primaryActionAccessibleLabel : undefined}
                    onClick={() => setToast(null)}
                  >
                    {primaryActionContent}
                  </a>
                ) : (
                  <button
                    type="button"
                    className={primaryActionClass}
                    data-testid="settings-toast-action-btn"
                    data-resolve-action={toast.actionType || ''}
                    aria-label={isIconOnlyPrimaryAction ? primaryActionAccessibleLabel : undefined}
                    title={isIconOnlyPrimaryAction ? primaryActionAccessibleLabel : undefined}
                    onClick={() => {
                      const fn = toast.onAction;
                      setToast(null);
                      fn?.();
                    }}
                  >
                    {primaryActionContent}
                  </button>
                ))}
              {extraActions.map((act, idx) => {
                const key = act.actionType || `${act.label}-${idx}`;
                const isCopied = copiedActionKey === key;
                const displayLabel = isCopied && act.copiedLabel ? act.copiedLabel : act.label;
                const isIconOnlyExtra = Boolean(act.iconOnly && act.emoji);
                const btnClass = `btn btn-xs ${
                  act.variant === 'primary' ? 'btn-primary' : ''
                } settings-saved-toast-action ${
                  isIconOnlyExtra ? 'notif-copy-link-btn notif-icon-only-btn' : ''
                } ${isCopied ? 'is-copy-confirmed' : ''}`.trim();
                if (act.href && typeof act.onAction !== 'function') {
                  return (
                    <a
                      key={key}
                      href={act.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={btnClass}
                      data-testid={act.testId || `settings-toast-extra-action-${idx}`}
                      data-resolve-action={act.actionType || ''}
                      aria-label={isIconOnlyExtra ? act.label : undefined}
                      title={isIconOnlyExtra ? (isCopied ? 'Copied!' : act.label) : undefined}
                      onClick={() => {
                        if (!act.keepOpen) setToast(null);
                      }}
                    >
                      {isIconOnlyExtra ? (
                        <XeroIcon emoji={act.emoji} size={13} alt={act.label} />
                      ) : (
                        <>
                          {act.emoji && <XeroIcon emoji={act.emoji} size={13} />}{' '}
                          <span>{displayLabel}</span>
                        </>
                      )}
                    </a>
                  );
                }
                return (
                  <button
                    key={key}
                    type="button"
                    className={btnClass}
                    data-testid={act.testId || `settings-toast-extra-action-${idx}`}
                    data-resolve-action={act.actionType || ''}
                    aria-label={isIconOnlyExtra ? act.label : undefined}
                    title={isIconOnlyExtra ? (isCopied ? 'Copied!' : act.label) : undefined}
                    onClick={async () => {
                      const fn = act.onAction;
                      if (!act.keepOpen) {
                        setToast(null);
                      }
                      await fn?.();
                      if (act.keepOpen && (act.copiedLabel || isIconOnlyExtra)) {
                        setCopiedActionKey(key);
                        setTimeout(() => {
                          setCopiedActionKey((cur) => (cur === key ? '' : cur));
                        }, 2200);
                      }
                    }}
                  >
                    {isIconOnlyExtra ? (
                      isCopied ? (
                        '✓'
                      ) : (
                        <XeroIcon emoji={act.emoji} size={13} alt={act.label} />
                      )
                    ) : (
                      <>
                        {act.emoji && (
                          <XeroIcon emoji={isCopied ? '✅' : act.emoji} size={13} />
                        )}{' '}
                        <span>{displayLabel}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <button
          type="button"
          className="settings-saved-toast-close is-red-close-btn"
          aria-label="Dismiss notification"
          title="Dismiss"
          onClick={() => setToast(null)}
        >
          <XeroIcon emoji="❌" size={11} />
        </button>
      </div>
    </div>
  );
}
