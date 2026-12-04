import { useEffect, useRef } from 'react';

const MAX_TRAIL_LENGTH = 30;

/**
 * Pure controller that synchronizes browser History API (`pushState` / `replaceState` / `popstate`)
 * with an in-app view stack AND live browser URL/title so pressing the phone's Back button or
 * desktop browser Back arrow ALWAYS returns to the previous in-app view while keeping the
 * address bar synced with whatever Land or 3D Object is currently targeted.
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
  let lastAppliedUrl = null;

  const getSafeUrl = () => {
    try {
      const path = win?.location?.pathname || '/';
      const search = win?.location?.search || '';
      const hash = win?.location?.hash || '';
      return `${path}${search}${hash}` || '/';
    } catch {
      return '/';
    }
  };

  const resolveUrl = (nextUrl) => {
    if (typeof nextUrl === 'string' && nextUrl.trim()) {
      return nextUrl.trim();
    }
    return getSafeUrl();
  };

  const applyTitle = (title) => {
    if (typeof title === 'string' && title.trim() && win?.document) {
      try {
        win.document.title = title.trim();
      } catch {
        // ignore read-only document title environments
      }
    }
  };

  const pushGuardEntry = (key, depth, nextUrl = null, title = '') => {
    if (!historyObj || typeof historyObj.pushState !== 'function') {
      applyTitle(title);
      return;
    }
    try {
      seq += 1;
      const targetUrl = resolveUrl(nextUrl);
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
      lastAppliedUrl = targetUrl;
    } catch {
      // ignore restricted history environments (e.g. opaque sandbox origins)
    }
    applyTitle(title);
  };

  const replaceCurrentEntry = (key, depth, nextUrl = null, title = '') => {
    if (!historyObj || typeof historyObj.replaceState !== 'function') {
      applyTitle(title);
      return;
    }
    try {
      const existing =
        historyObj.state && typeof historyObj.state === 'object' ? historyObj.state : {};
      const targetUrl = resolveUrl(nextUrl);
      historyObj.replaceState(
        {
          ...existing,
          __spraylandInApp: existing.__spraylandRoot ? undefined : true,
          __spraylandDepth: depth,
          __spraylandKey: key
        },
        '',
        targetUrl
      );
      lastAppliedUrl = targetUrl;
    } catch {
      // ignore restricted history environments
    }
    applyTitle(title);
  };

  // Anchor a root sentinel and immediately push one in-app frame above it so even pressing Back
  // on the initial screen stays safely inside SPRAY.LAND instead of leaving the site.
  if (historyObj && typeof historyObj.replaceState === 'function') {
    const bootUrl =
      typeof initialUrl === 'string' && initialUrl.trim() ? initialUrl.trim() : null;
    try {
      const existing =
        historyObj.state && typeof historyObj.state === 'object' ? historyObj.state : {};
      const resolvedBoot = resolveUrl(bootUrl);
      historyObj.replaceState(
        {
          ...existing,
          __spraylandRoot: true,
          __spraylandKey: stack[0]
        },
        '',
        resolvedBoot
      );
      lastAppliedUrl = resolvedBoot;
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
      if (cleanUrl && (cleanUrl !== lastAppliedUrl || cleanUrl !== getSafeUrl())) {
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
 * and keeps the browser address bar & tab title synced with the active target.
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
