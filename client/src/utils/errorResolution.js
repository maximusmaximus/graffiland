const ERROR_RESOLVE_EVENT = 'graffiland:error-resolve-action';

/** @type {Set<(action: { actionType: string, parcelId?: string, land?: any, href?: string, message?: string, code?: string }) => void>} */
const fallbackResolveListeners = new Set();

/**
 * Dispatches an app-wide error-resolution action so the active shell (MobileStudio or DesktopHub)
 * can immediately perform the next step (enable AR camera, refresh GPS, sign in, open pairing,
 * expand calibration, open map/directions, or open the help guide).
 */
export function dispatchErrorResolveAction(action) {
  if (!action || typeof action !== 'object') return;
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof window.CustomEvent === 'function'
  ) {
    try {
      window.dispatchEvent(new window.CustomEvent(ERROR_RESOLVE_EVENT, { detail: action }));
      return;
    } catch {
      // fall through
    }
  }
  for (const fn of fallbackResolveListeners) {
    try {
      fn(action);
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Subscribes the active app shell to global error-resolution button clicks.
 * @param {(action: any) => void} handler
 * @returns {() => void}
 */
export function subscribeErrorResolveAction(handler) {
  if (typeof handler !== 'function') return () => {};
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  ) {
    const onEvt = (evt) => {
      if (evt?.detail) handler(evt.detail);
    };
    window.addEventListener(ERROR_RESOLVE_EVENT, onEvt);
    return () => window.removeEventListener(ERROR_RESOLVE_EVENT, onEvt);
  }
  fallbackResolveListeners.add(handler);
  return () => fallbackResolveListeners.delete(handler);
}

/**
 * Resolves a clear headline + concrete next-action button (label, actionType, and optional href)
 * for EVERY error or warning state across SPRAY.LAND so no error is ever a dead end.
 *
 * @param {string} message
 * @param {{
 *   tone?: string,
 *   title?: string,
 *   code?: string,
 *   actionLabel?: string,
 *   actionHref?: string,
 *   actionType?: string,
 *   onAction?: (() => void) | null,
 *   directionsUrl?: string,
 *   parcelId?: string,
 *   land?: any
 * }} [opts]
 */
export function resolveErrorNextAction(message, opts = {}) {
  const cleanMsg = String(message || '').trim();
  const explicitLabel = String(opts.actionLabel || '').trim();
  const explicitHref = String(opts.actionHref || '').trim();
  const explicitFn = typeof opts.onAction === 'function' ? opts.onAction : null;
  const directionsUrl = String(opts.directionsUrl || opts.land?.googleMapsUrl || '').trim();
  const parcelId = String(opts.parcelId || opts.land?.parcelId || '').trim();
  const explicitTitle = String(opts.title || '').trim();

  if (explicitLabel && (explicitFn || explicitHref)) {
    return {
      title: explicitTitle,
      actionType: String(opts.actionType || 'custom'),
      actionLabel: explicitLabel,
      actionHref: explicitHref,
      onAction: explicitFn
    };
  }

  const code = String(opts.code || '').trim().toLowerCase();
  const lower = cleanMsg.toLowerCase();

  // 1) Camera / AR stream required
  if (
    code === 'no_camera' ||
    code === 'retry_camera' ||
    /\b(ar camera|camera stream|enable camera|allow camera|camera blocked|camera failed|camera in use|retry camera|proof of sight)\b/i.test(
      lower
    )
  ) {
    return {
      title: explicitTitle || 'Turn On AR Camera',
      actionType: 'enable_camera',
      actionLabel: '📷 Enable AR Camera',
      actionHref: '',
      onAction: null
    };
  }

  // 2) GPS / location required
  if (
    code === 'no_gps' ||
    code === 'retry_location' ||
    /\b(gps|location services|allow location|location blocked|location unavailable|enable location|waiting for gps)\b/i.test(
      lower
    )
  ) {
    return {
      title: explicitTitle || 'Location Needed',
      actionType: 'enable_gps',
      actionLabel: '📍 Enable Location',
      actionHref: '',
      onAction: null
    };
  }

  // 3) Out of range / walk closer / directions needed
  if (
    code === 'out_of_range' ||
    code === 'land_out_of_range' ||
    /\b(walk within|move closer|too far|out of range|in person to|m away|ft away|mi away|km away)\b/i.test(
      lower
    )
  ) {
    const isModelPlacementOutOfRange =
      code === 'land_out_of_range' ||
      /\b(?:placing|place)\s+a\s+3d\s+model\b/i.test(lower);
    const placeModelExtraActions = isModelPlacementOutOfRange
      ? [
          {
            label: 'Place Model',
            emoji: '🧊',
            actionType: 'place_model',
            testId: 'settings-toast-place-model-btn'
          }
        ]
      : [];
    if (directionsUrl) {
      return {
        title: explicitTitle || 'Move Closer',
        actionType: 'get_directions',
        actionLabel: '🧭 Get Directions',
        actionHref: directionsUrl,
        onAction: null,
        ...(placeModelExtraActions.length > 0 ? { extraActions: placeModelExtraActions } : {})
      };
    }
    return {
      title: explicitTitle || 'Move Closer',
      actionType: 'open_map',
      actionLabel: '🗺️ Open Map & Directions',
      actionHref: '',
      onAction: null,
      ...(placeModelExtraActions.length > 0 ? { extraActions: placeModelExtraActions } : {})
    };
  }

  // 4) Desktop trying mobile-only in-person chat/feature
  if (
    code === 'desktop_only' ||
    /\b(mobile in-person only|open on your phone|phone camera)\b/i.test(lower)
  ) {
    if (directionsUrl) {
      return {
        title: explicitTitle || 'Open on Phone',
        actionType: 'open_mobile_qr',
        actionLabel: '🧭 View Directions',
        actionHref: directionsUrl,
        onAction: null
      };
    }
    return {
      title: explicitTitle || 'Open on Phone',
      actionType: 'open_mobile_qr',
      actionLabel: '📱 Open Mobile Guide',
      actionHref: '',
      onAction: null
    };
  }

  // 5) Sign-in / authentication required
  if (
    code === 'signed_out' ||
    code === 'login_required' ||
    /\b(sign[\s-]?in|log[\s-]?in|login|unauthorized|authentication|session expired|google account)\b/i.test(
      lower
    )
  ) {
    return {
      title: explicitTitle || 'Sign In Required',
      actionType: 'sign_in',
      actionLabel: '🔑 Sign In',
      actionHref: '',
      onAction: null
    };
  }

  // 6) Agent pairing / re-pair needed
  if (
    code === 'needs_repair' ||
    /\b(re-pair|pairing|paired agent|qr pair|pair code)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Pairing Needed',
      actionType: 'open_pair',
      actionLabel: '🔗 Open Pairing',
      actionHref: '',
      onAction: null
    };
  }

  // 7) AR calibration / surface scan / motion sensors
  if (
    code === 'expand_calibration' ||
    /\b(calibrat|scan|surface|compass|motion|gyro|origin)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'AR Setup Needed',
      actionType: 'open_calibration',
      actionLabel: '🎯 Open AR Setup',
      actionHref: '',
      onAction: null
    };
  }

  // 8) Contributors-only chat -> add art to unlock
  if (
    code === 'chat_contributors_only' ||
    /\b(contributors-only|add artwork|contributors can chat)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Contributors-Only Chat',
      actionType: 'add_art',
      actionLabel: '🎨 Add Art to Unlock',
      actionHref: '',
      onAction: null
    };
  }

  // 9) Separate drawing vs 3D model conflict
  if (
    code === 'clear_drawing' ||
    /\b(publish or clear your drawing|drawn voxels|separate artwork|clear your drawing)\b/i.test(
      lower
    )
  ) {
    return {
      title: explicitTitle || 'Finish Current Art First',
      actionType: 'open_publish',
      actionLabel: '🚀 Open Publish',
      actionHref: '',
      onAction: null
    };
  }

  // 10) Land frozen / whitelist / chat disabled / land bounds
  if (
    code === 'chat_whitelist_only' ||
    code === 'chat_disabled' ||
    code === 'land_frozen' ||
    code === 'exceeds_land_bounds' ||
    /\b(whitelist|turned off (?:land )?chat|frozen by its owner|land bounds|exceeds)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Land Access Settings',
      actionType: parcelId ? 'view_land' : 'open_land_manage',
      actionLabel: parcelId ? '🗺️ View Land' : '⚙️ Manage Land',
      actionHref: '',
      onAction: null
    };
  }

  // 10b) Duplicate submission guard -> let user tweak title/content and retry immediately
  if (
    code === 'duplicate_content' ||
    /\bduplicate\b[\s\S]*\b(detected|change your content)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Edit Content or Retry',
      actionType: 'edit_publish_content',
      actionLabel: '✏️ Edit Title & Retry',
      actionHref: '',
      onAction: null
    };
  }

  // 10c) Temporary busy / retry shortly (never exposes blockchain/RPC jargon)
  if (
    code === 'rpc_rate_limited' ||
    code === 'rpc_unavailable' ||
    /\b(try again shortly|about 30 seconds|temporarily busy|briefly busy)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Try Again Shortly',
      actionType: 'open_notifications',
      actionLabel: '🔔 View Retry Alert',
      actionHref: '',
      onAction: null
    };
  }

  // 11) Network / offline / connection / generic error -> always provide concrete Help / Retry next action
  if (
    /\b(no connection|offline|network|failed to fetch|timed out|timeout|server)\b/i.test(lower)
  ) {
    return {
      title: explicitTitle || 'Connection Issue',
      actionType: 'reload_page',
      actionLabel: '🔄 Reload & Retry',
      actionHref: '',
      onAction: null
    };
  }

  return {
    title: explicitTitle,
    actionType: 'open_help',
    actionLabel: 'ℹ️ How to Resolve',
    actionHref: '',
    onAction: null
  };
}
