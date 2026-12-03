import { useEffect, useRef } from 'react';

const MAX_TRAIL_LENGTH = 30;

/**
 * Pure controller that synchronizes browser History API (`pushState` / `replaceState` / `popstate`)
 * with an in-app view stack AND live selection URLs/titles so:
 * - pressing the phone's Back button or desktop browser Back arrow ALWAYS returns the user to
 *   their previous in-app view rather than leaving SPRAY.LAND;
 * - the browser address bar & tab title always match the user's current selection so reloading
 *   restores what they actually selected rather than the first item opened.
 *
 * @param {{
 *   win?: Window | null,
 *   initialViewKey?: string,
 *   initialUrl?: string | null,
 *   initialTitle?: string,
 *   onBackStep: (context: { previousKey: string | null, currentKey: string, stack: string[] }) => boolean | void
 * }} options
 */
export function createInAppHistoryController({
  win = typeof window !== 'undefined' ? window : null,
  initialViewKey = 'root',
  initialUrl = null,
  initialTitle = '',
  onBackStep
} = {}) {
  const historyObj = win?.history;
  let destroyed = false;
  let handlingPop = false;
  let seq = 1;
  let stack = [String(initialViewKey || 'root')];

  const getSafeUrl = () => {
    try {
      return win?.location?.href || '/';
    } catch {
      return '/';
    }
  };

  const getCurrentRelativeUrl = () => {
    try {
      const p = String(win?.location?.pathname || '/');
      const s = String(win?.location?.search || '');
      return `${p}${s}`;
    } catch {
      return '/';
    }
  };

  const resolveUrl = (candidateUrl) => {
    if (typeof candidateUrl === 'string' && candidateUrl.trim()) {
      return candidateUrl.trim();
    }
    return getSafeUrl();
  };

  const applyTitle = (nextTitle) => {
    if (typeof nextTitle !== 'string' || !nextTitle.trim()) return;
    try {
      if (win?.document && win.document.title !== nextTitle.trim()) {
        win.document.title = nextTitle.trim();
      }
    } catch {
      // ignore restricted document environments
    }
  };

  let lastAppliedUrl = getCurrentRelativeUrl();

  const replaceCurrentEntry = (key, depth, candidateUrl, nextTitle, extraState = {}) => {
    applyTitle(nextTitle);
    if (!historyObj || typeof historyObj.replaceState !== 'function') return;
    try {
      const targetUrl = resolveUrl(candidateUrl);
      const existing =
        historyObj.state && typeof historyObj.state === 'object' ? historyObj.state : {};
      historyObj.replaceState(
        {
          ...existing,
          __spraylandInApp: true,
          __spraylandSeq: seq,
          __spraylandDepth: depth,
          __spraylandKey: key,
          ...extraState
        },
        '',
        targetUrl
      );
      lastAppliedUrl =
        typeof candidateUrl === 'string' && candidateUrl.trim()
          ? candidateUrl.trim()
          : getCurrentRelativeUrl();
    } catch {
      // ignore restricted history environments (e.g. opaque sandbox origins)
    }
  };

  const pushGuardEntry = (key, depth, candidateUrl = null, nextTitle = '') => {
    applyTitle(nextTitle);
    if (!historyObj || typeof historyObj.pushState !== 'function') return;
    try {
      seq += 1;
      const targetUrl = resolveUrl(candidateUrl);
      historyObj.pushState(
        {
          __spraylandInApp: true,
          __spraylandSeq: seq,
          __spraylandDepth: depth,
          __spraylandKey: key
        },
        '',
        targetUrl
      );
      lastAppliedUrl =
        typeof candidateUrl === 'string' && candidateUrl.trim()
          ? candidateUrl.trim()
          : getCurrentRelativeUrl();
    } catch {
      // ignore restricted history environments (e.g. opaque sandbox origins)
    }
  };

  // Anchor a root sentinel and immediately push one in-app frame above it so even pressing Back
  // on the initial screen stays safely inside SPRAY.LAND instead of leaving the site.
  if (historyObj && typeof historyObj.replaceState === 'function') {
    const bootUrl =
      typeof initialUrl === 'string' && initialUrl.trim() ? initialUrl.trim() : null;
    try {
      const existing =
        historyObj.state && typeof historyObj.state === 'object' ? historyObj.state : {};
      historyObj.replaceState(
        {
          ...existing,
          __spraylandRoot: true,
          __spraylandKey: stack[0]
        },
        '',
        resolveUrl(bootUrl)
      );
    } catch {
      // ignore
    }
    pushGuardEntry(stack[0], 1, bootUrl, initialTitle);
  }

  const syncViewKey = (nextRawKey, { url = null, title = '' } = {}) => {
    if (destroyed) return;
    const nextKey = String(nextRawKey || 'root');
    const currentKey = stack[stack.length - 1];
    const cleanUrl = typeof url === 'string' && url.trim() ? url.trim() : null;

    if (nextKey === currentKey) {
      if (cleanUrl && cleanUrl !== lastAppliedUrl) {
        replaceCurrentEntry(currentKey, stack.length, cleanUrl, title);
      } else if (title) {
        applyTitle(title);
      }
      return;
    }

    if (handlingPop) {
      // Update top to match the restored view without pushing a duplicate forward entry,
      // and rewrite the visible URL/title to match the restored selection.
      if (stack.length > 1 && stack[stack.length - 2] === nextKey) {
        stack.pop();
      } else {
        stack[stack.length - 1] = nextKey;
      }
      if (cleanUrl || title) {
        replaceCurrentEntry(nextKey, stack.length, cleanUrl, title);
      }
      return;
    }

    // If user closed a modal via its UI X / Back button returning to the exact previous view,
    // pop the dismissed layer from the logical stack AND update the address bar to the restored view.
    if (stack.length >= 2 && stack[stack.length - 2] === nextKey) {
      stack.pop();
      if (cleanUrl || title) {
        replaceCurrentEntry(nextKey, stack.length, cleanUrl, title);
      }
      return;
    }

    // Genuine forward in-app navigation -> push onto logical stack AND browser history with its URL
    stack.push(nextKey);
    if (stack.length > MAX_TRAIL_LENGTH) {
      stack = stack.slice(stack.length - MAX_TRAIL_LENGTH);
    }
    pushGuardEntry(nextKey, stack.length, cleanUrl, title);
  };

  const handlePopState = (ev) => {
    if (destroyed) return;
    const currentKey = stack[stack.length - 1] || 'root';
    const previousKey = stack.length >= 2 ? stack[stack.length - 2] : null;
    const hitRootSentinel = Boolean(ev?.state?.__spraylandRoot) || !ev?.state?.__spraylandInApp;

    handlingPop = true;
    let handled = false;
    try {
      handled = Boolean(
        onBackStep?.({
          previousKey,
          currentKey,
          stack: [...stack]
        })
      );
      if (handled && stack.length > 1) {
        stack.pop();
      }
    } finally {
      // Release pop guard after React commits state updates triggered by onBackStep
      Promise.resolve().then(() => {
        handlingPop = false;
      });
    }

    // Always re-anchor an in-app history entry if Back reached the root sentinel so the user
    // NEVER gets ejected to the previous website in their browser.
    if (hitRootSentinel) {
      const topKey = stack[stack.length - 1] || 'root';
      pushGuardEntry(topKey, Math.max(1, stack.length));
    }
  };

  win?.addEventListener?.('popstate', handlePopState);

  return {
    syncViewKey,
    getStack: () => [...stack],
    destroy: () => {
      destroyed = true;
      win?.removeEventListener?.('popstate', handlePopState);
    }
  };
}

/**
 * React hook that binds browser/device Back navigation (`popstate`) to in-app views
 * and keeps the browser address bar & tab title synced with the active selection.
 *
 * @param {{
 *   activeViewKey: string,
 *   activeUrl?: string | null,
 *   activeTitle?: string,
 *   onBackStep: (context: { previousKey: string | null, currentKey: string, stack: string[] }) => boolean | void,
 *   enabled?: boolean
 * }} options
 */
export function useInAppBackHistory({
  activeViewKey,
  activeUrl = null,
  activeTitle = '',
  onBackStep,
  enabled = true
}) {
  const onBackStepRef = useRef(onBackStep);
  onBackStepRef.current = onBackStep;
  const controllerRef = useRef(null);
  const initialViewKeyRef = useRef(activeViewKey);
  const initialUrlRef = useRef(activeUrl);
  const initialTitleRef = useRef(activeTitle);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const ctrl = createInAppHistoryController({
      win: window,
      initialViewKey: initialViewKeyRef.current,
      initialUrl: initialUrlRef.current,
      initialTitle: initialTitleRef.current,
      onBackStep: (ctx) => onBackStepRef.current?.(ctx)
    });
    controllerRef.current = ctrl;
    return () => {
      ctrl.destroy();
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    controllerRef.current?.syncViewKey(activeViewKey, {
      url: activeUrl,
      title: activeTitle
    });
  }, [activeViewKey, activeUrl, activeTitle, enabled]);
}
