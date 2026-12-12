import { isBlockchainOrBusyTechnicalError, sanitizeApiErrorMessage } from './api.js';
import { dispatchErrorResolveAction, resolveErrorNextAction } from './errorResolution.js';

const SETTINGS_SAVED_EVENT = 'graffiland:settings-saved';

/** @type {Set<(detail: any) => void>} */
const fallbackListeners = new Set();

function nextToastId() {
  if (typeof globalThis !== 'undefined') {
    const cur = Number(globalThis.__graffilandToastSeq || 0) + 1;
    globalThis.__graffilandToastSeq = cur;
    return cur;
  }
  return Date.now();
}

/**
 * Emits a global floating notification / error toast.
 * Every `error` or `warning` toast automatically guarantees a clear next-action resolution
 * button (using the caller's explicit handler/link or resolving one via `resolveErrorNextAction`).
 *
 * @param {string} message
 * @param {{
 *   tone?: 'success' | 'info' | 'warning' | 'error',
 *   title?: string,
 *   code?: string,
 *   durationMs?: number,
 *   actionLabel?: string,
 *   actionEmoji?: string,
 *   actionIconOnly?: boolean,
 *   actionAriaLabel?: string,
 *   actionHref?: string,
 *   actionType?: string,
 *   onAction?: (() => void) | null,
 *   extraActions?: Array<{
 *     label: string,
 *     copiedLabel?: string,
 *     emoji?: string,
 *     iconOnly?: boolean,
 *     actionType?: string,
 *     testId?: string,
 *     variant?: 'primary' | 'secondary',
 *     keepOpen?: boolean,
 *     href?: string,
 *     onAction?: (() => void | Promise<void>) | null
 *   }>,
 *   directionsUrl?: string,
 *   parcelId?: string,
 *   land?: any
 * }} [opts]
 */
export function notifySettingsSaved(
  message,
  {
    tone = 'success',
    title = '',
    code = '',
    durationMs,
    actionLabel = '',
    actionEmoji = '',
    actionIconOnly = false,
    actionAriaLabel = '',
    actionHref = '',
    actionType = '',
    onAction = null,
    extraActions = [],
    directionsUrl = '',
    parcelId = '',
    land = null
  } = {}
) {
  const rawCleanMsg = String(message || '').trim();
  if (!rawCleanMsg) return;
  const isErrorOrWarning = tone === 'error' || tone === 'warning';
  const cleanMsg =
    isErrorOrWarning && isBlockchainOrBusyTechnicalError(rawCleanMsg, 0, code)
      ? sanitizeApiErrorMessage(rawCleanMsg, 0, code)
      : rawCleanMsg;

  let resolvedTitle = String(title || '').trim();
  let resolvedActionLabel = String(actionLabel || '').trim();
  let resolvedActionHref = String(actionHref || '').trim();
  let resolvedActionType = String(actionType || '').trim();
  let resolvedOnAction = typeof onAction === 'function' ? onAction : null;
  let inferredExtraActions = [];
  if (isErrorOrWarning && (!resolvedActionLabel || (!resolvedOnAction && !resolvedActionHref))) {
    const inferred = resolveErrorNextAction(cleanMsg, {
      tone,
      title: resolvedTitle,
      code,
      actionLabel: resolvedActionLabel,
      actionHref: resolvedActionHref,
      actionType: resolvedActionType,
      onAction: resolvedOnAction,
      directionsUrl,
      parcelId,
      land
    });
    if (!resolvedTitle && inferred.title) resolvedTitle = inferred.title;
    if (!resolvedActionLabel && inferred.actionLabel) resolvedActionLabel = inferred.actionLabel;
    if (!resolvedActionType && inferred.actionType) resolvedActionType = inferred.actionType;
    if (!resolvedActionHref && inferred.actionHref) resolvedActionHref = inferred.actionHref;
    if (!resolvedOnAction && inferred.onAction) {
      resolvedOnAction = inferred.onAction;
    } else if (!resolvedOnAction && !resolvedActionHref && resolvedActionLabel && resolvedActionType) {
      const dispatchPayload = {
        actionType: resolvedActionType,
        parcelId: String(parcelId || land?.parcelId || '').trim(),
        land: land || null,
        href: resolvedActionHref,
        message: cleanMsg,
        code: String(code || '').trim()
      };
      resolvedOnAction = () => {
        if (resolvedActionType === 'reload_page' && typeof window !== 'undefined' && window.location?.reload) {
          window.location.reload();
          return;
        }
        if (resolvedActionType === 'open_notifications' && typeof window !== 'undefined') {
          try {
            window.dispatchEvent(
              new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
            );
          } catch {
            // ignore
          }
          return;
        }
        dispatchErrorResolveAction(dispatchPayload);
      };
    }
    if (Array.isArray(inferred.extraActions) && inferred.extraActions.length > 0) {
      inferredExtraActions = inferred.extraActions.map((act) => {
        if (!act || !act.label) return null;
        if (typeof act.onAction === 'function' || act.href) return act;
        if (!act.actionType) return null;
        const extraDispatchPayload = {
          actionType: act.actionType,
          parcelId: String(parcelId || land?.parcelId || '').trim(),
          land: land || null,
          href: String(act.href || '').trim(),
          message: cleanMsg,
          code: String(code || '').trim()
        };
        return {
          ...act,
          onAction: () => {
            dispatchErrorResolveAction(extraDispatchPayload);
          }
        };
      });
    }
  }

  const explicitExtraActions = Array.isArray(extraActions)
    ? extraActions.filter(
        (act) => act && act.label && (typeof act.onAction === 'function' || act.href)
      )
    : [];
  const existingExtraTypes = new Set(
    explicitExtraActions
      .map((act) => String(act?.actionType || '').trim())
      .filter(Boolean)
  );
  const cleanExtraActions = [
    ...explicitExtraActions,
    ...inferredExtraActions.filter(
      (act) =>
        act &&
        act.label &&
        (typeof act.onAction === 'function' || act.href) &&
        (!act.actionType || !existingExtraTypes.has(String(act.actionType).trim()))
    )
  ];
  const hasAction = Boolean(
    (resolvedActionLabel && (resolvedOnAction || resolvedActionHref)) ||
      cleanExtraActions.length > 0
  );
  const defaultDuration = hasAction ? 6800 : isErrorOrWarning ? 5600 : 3400;
  const detail = {
    id: nextToastId(),
    message: cleanMsg,
    tone,
    ...(resolvedTitle ? { title: resolvedTitle } : {}),
    ...(code ? { code: String(code) } : {}),
    durationMs: Math.max(1200, Math.min(18000, Number(durationMs) || defaultDuration)),
    ...(resolvedActionLabel && (resolvedOnAction || resolvedActionHref)
      ? {
          actionLabel: resolvedActionLabel,
          ...(actionEmoji ? { actionEmoji: String(actionEmoji).trim() } : {}),
          ...(actionIconOnly ? { actionIconOnly: true } : {}),
          ...(actionAriaLabel ? { actionAriaLabel: String(actionAriaLabel).trim() } : {}),
          actionType: resolvedActionType || 'custom',
          ...(resolvedActionHref ? { actionHref: resolvedActionHref } : {}),
          ...(resolvedOnAction ? { onAction: resolvedOnAction } : {})
        }
      : {}),
    ...(cleanExtraActions.length > 0 ? { extraActions: cleanExtraActions } : {})
  };

  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof window.CustomEvent === 'function'
  ) {
    try {
      window.dispatchEvent(new window.CustomEvent(SETTINGS_SAVED_EVENT, { detail }));
      return;
    } catch {
      // fall through to direct listeners
    }
  }

  for (const fn of fallbackListeners) {
    try {
      fn(detail);
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Subscribes to global settings-saved / error toast notifications.
 * @param {(detail: any) => void} handler
 * @returns {() => void}
 */
export function subscribeSettingsSaved(handler) {
  if (typeof handler !== 'function') return () => {};

  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  ) {
    const onEvt = (evt) => {
      if (evt?.detail) handler(evt.detail);
    };
    window.addEventListener(SETTINGS_SAVED_EVENT, onEvt);
    return () => {
      window.removeEventListener(SETTINGS_SAVED_EVENT, onEvt);
    };
  }

  fallbackListeners.add(handler);
  return () => {
    fallbackListeners.delete(handler);
  };
}
