import React, { useEffect, useRef, useState } from 'react';
import { subscribeSettingsSaved } from '../utils/toastNotice.js';

export default function SettingsSavedToast() {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => {
    const unsub = subscribeSettingsSaved((detail) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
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
  const hasAction = Boolean(
    toast.actionLabel && (typeof toast.onAction === 'function' || toast.actionHref)
  );
  const icon = isError ? '⚠️' : isWarning ? '🔒' : toast.tone === 'info' ? 'ℹ️' : '✅';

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
              {toast.actionHref && typeof toast.onAction !== 'function' ? (
                <a
                  href={toast.actionHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-xs btn-primary settings-saved-toast-action"
                  data-testid="settings-toast-action-btn"
                  data-resolve-action={toast.actionType || ''}
                  onClick={() => setToast(null)}
                >
                  {toast.actionLabel}
                </a>
              ) : (
                <button
                  type="button"
                  className="btn btn-xs btn-primary settings-saved-toast-action"
                  data-testid="settings-toast-action-btn"
                  data-resolve-action={toast.actionType || ''}
                  onClick={() => {
                    const fn = toast.onAction;
                    setToast(null);
                    fn?.();
                  }}
                >
                  {toast.actionLabel}
                </button>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="settings-saved-toast-close"
          aria-label="Dismiss notification"
          onClick={() => setToast(null)}
        >
          ×
        </button>
      </div>
    </div>
  );
}
