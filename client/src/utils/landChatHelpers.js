import {
  CHAT_SIGHT_MAX_DISTANCE_M,
  DEFAULT_LAND_CHAT_ACCESS_MODE,
  DEFAULT_LAND_CHAT_ALLOW_AGENTS,
  PIN_PARCEL_MAX_DISTANCE_M,
  formatLandChatAccessModeLabel,
  normalizeLandChatAccessMode,
  normalizeLandChatAllowAgents
} from '../../../shared/chatPolicy.mjs';
import { AR_MAX_VISIBLE_DISTANCE_METERS } from '../../../shared/constants.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { buildGoogleMapsLandUrl, formatDistanceMeters, resolveLandCoords } from './landMapHelpers.js';
import { isWithinDirectionsRange } from './landDirectionsQr.js';

export {
  DEFAULT_LAND_CHAT_ACCESS_MODE,
  DEFAULT_LAND_CHAT_ALLOW_AGENTS,
  formatLandChatAccessModeLabel,
  normalizeLandChatAccessMode,
  normalizeLandChatAllowAgents
};

function parseFiniteMetric(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Computes physical on-site proximity gates for AR Land Inspector actions so users
 * cannot trigger in-person-only actions (drawing, check-in, Land Chat, AR alignment)
 * while viewing a land remotely.
 */
export function evaluateArLandActionProximity(land) {
  if (!land) {
    return {
      edgeDistM: null,
      isInside: false,
      outOfArRange: true,
      canDrawAtLand: false,
      canCheckInAtLand: false,
      canChatAtLand: false,
      canAlignAtLand: false
    };
  }
  const edgeDistM =
    parseFiniteMetric(land.edgeDistanceMetersExact) ??
    parseFiniteMetric(land.edgeDistanceMeters) ??
    parseFiniteMetric(land.distanceMeters);
  const isInside = Boolean(land.isInside);
  const outOfArRange =
    Boolean(land.outOfArRange) ||
    (!isInside && edgeDistM !== null && edgeDistM >= AR_MAX_VISIBLE_DISTANCE_METERS);

  const canAlignAtLand =
    !outOfArRange &&
    (isInside || (edgeDistM !== null && edgeDistM < AR_MAX_VISIBLE_DISTANCE_METERS));
  const canChatAtLand =
    !outOfArRange && (isInside || (edgeDistM !== null && edgeDistM <= CHAT_SIGHT_MAX_DISTANCE_M));
  const canCheckInAtLand =
    !outOfArRange && (isInside || (edgeDistM !== null && edgeDistM <= PIN_PARCEL_MAX_DISTANCE_M));
  const canDrawAtLand = !land.isFrozen && canCheckInAtLand;

  return {
    edgeDistM,
    isInside,
    outOfArRange,
    canDrawAtLand,
    canCheckInAtLand,
    canChatAtLand,
    canAlignAtLand
  };
}

/**
 * Resolves the single canonical chat target for a Land so all visitors and
 * artworks on that land share one chat room (preferring an initialized board, else
 * the earliest sculpture on the land, else the parcel itself for an empty land).
 */
export function resolveLandChatTarget(land, displayName = '') {
  if (!land) return null;
  const rawSculptures = Array.isArray(land.sculptures) ? land.sculptures : [];
  const sculptures = rawSculptures.filter((s) => s && !s.hidden && !s.isPendingApproval);
  const label =
    displayName ||
    resolveLandDisplayName({
      customName: String(land.customName || '').trim(),
      displayName: land.displayName || '',
      firstSculptureTitle: sculptures[0]?.title || rawSculptures[0]?.title || ''
    });
  const landChatName = String(land.chatName || land.settings?.chatName || '').trim();
  const landDescription = String(land.curationNote || land.description || '').trim();
  const landLat = land.centerLat ?? land.volume?.centerLat ?? null;
  const landLng = land.centerLng ?? land.volume?.centerLng ?? null;

  if (sculptures.length > 0) {
    const initialized = sculptures.find((s) => s?.chatSummary?.initialized);
    const chosen = initialized || sculptures[0];
    const resolvedLat = chosen.lat ?? landLat;
    const resolvedLng = chosen.lng ?? landLng;
    return {
      ...chosen,
      parcelId: chosen.parcelId || land.parcelId,
      parcelName: chosen.parcelName || land.customName || label,
      parcelChatName: chosen.parcelChatName || landChatName,
      landDescription,
      customName: chosen.customName || land.customName || '',
      landDisplayName: label,
      lat: Number.isFinite(Number(resolvedLat)) ? Number(resolvedLat) : chosen.lat,
      lng: Number.isFinite(Number(resolvedLng)) ? Number(resolvedLng) : chosen.lng,
      landOwnerSub: land.ownerSub || land.stewardSub || chosen.creatorSub || '',
      landStewardUsername: land.stewardUsername || chosen.creatorUsername || '',
      landStewardName: land.stewardName || chosen.creatorName || '',
      landStewardAvatar: land.stewardAvatar || chosen.creatorAvatar || '',
      isLandChatTarget: true
    };
  }

  if (!land.parcelId) return null;
  return {
    id: land.parcelId,
    parcelId: land.parcelId,
    parcelName: label,
    parcelChatName: landChatName,
    landDescription,
    customName: land.customName || '',
    landDisplayName: label,
    title: label,
    lat: Number.isFinite(Number(landLat)) ? Number(landLat) : null,
    lng: Number.isFinite(Number(landLng)) ? Number(landLng) : null,
    creatorSub: land.ownerSub || land.stewardSub || '',
    creatorUsername: land.stewardUsername || '',
    creatorName: land.stewardName || '',
    creatorAvatar: land.stewardAvatar || '',
    landOwnerSub: land.ownerSub || land.stewardSub || '',
    landStewardUsername: land.stewardUsername || '',
    landStewardName: land.stewardName || '',
    landStewardAvatar: land.stewardAvatar || '',
    isParcelChat: true,
    isLandChatTarget: true
  };
}

/**
 * Builds an immediately openable Land object for Land Chat right after a user
 * creates or publishes onto a Land — even before `listSculptures` / `nearbyParcels`
 * has finished re-hydrating the newly minted parcel from the server.
 */
export function buildMintedLandChatTarget({
  parcelId = '',
  mintReceipt = null,
  landDisplayName = '',
  sculpture = null,
  location = null,
  user = null,
  existingParcels = []
} = {}) {
  const sc = sculpture || mintReceipt?.sculpture || null;
  const pid = String(parcelId || sc?.parcelId || mintReceipt?.parcelId || '').trim();
  if (!pid) return null;

  const pidUpper = pid.toUpperCase();
  const matched =
    (Array.isArray(existingParcels) ? existingParcels : []).find(
      (p) => p?.parcelId && String(p.parcelId).trim().toUpperCase() === pidUpper
    ) || null;

  const customName = String(
    landDisplayName ||
      mintReceipt?.landDisplayName ||
      sc?.parcelName ||
      matched?.customName ||
      ''
  ).trim();
  const displayName = resolveLandDisplayName(
    {
      customName,
      displayName: matched?.displayName || '',
      firstSculptureTitle: sc?.title || matched?.sculptures?.[0]?.title || ''
    },
    { defaultName: 'Your Land' }
  );

  const rawLat = matched?.centerLat ?? matched?.volume?.centerLat ?? sc?.lat ?? location?.lat;
  const rawLng = matched?.centerLng ?? matched?.volume?.centerLng ?? sc?.lng ?? location?.lng;
  const centerLat = Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
  const centerLng = Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;

  const existingSculptures = Array.isArray(matched?.sculptures) ? matched.sculptures : [];
  const mergedSculptures =
    sc?.id && !existingSculptures.some((item) => item?.id === sc.id)
      ? [
          {
            ...sc,
            parcelId: sc.parcelId || pid,
            parcelName: sc.parcelName || customName || displayName,
            lat: Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : centerLat,
            lng: Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : centerLng
          },
          ...existingSculptures
        ]
      : existingSculptures;

  const uid = String(user?.id || '').trim();
  return {
    ...(matched || {}),
    parcelId: matched?.parcelId || pid,
    customName: customName || matched?.customName || '',
    displayName,
    centerLat,
    centerLng,
    lat: centerLat,
    lng: centerLng,
    isInside: true,
    distanceMeters: 0,
    edgeDistanceMeters: 0,
    edgeDistanceMetersExact: 0,
    isOwned: Boolean(matched?.isOwned || !mintReceipt?.addedToExistingLand || mintReceipt?.mintedNewLand),
    ownerSub: matched?.ownerSub || uid || sc?.creatorSub || '',
    stewardSub: matched?.stewardSub || uid || sc?.creatorSub || '',
    stewardUsername: matched?.stewardUsername || user?.username || sc?.creatorUsername || '',
    stewardName: matched?.stewardName || user?.name || sc?.creatorName || '',
    stewardAvatar: matched?.stewardAvatar || user?.avatarImage || sc?.creatorAvatar || '',
    sculptures: mergedSculptures
  };
}

/**
 * Aggregates whether a Land currently has a live/initialized Land Chat board,
 * encrypted messages, or pinned IPFS notes.
 */
export function getLandChatLiveSummary(land) {
  if (!land) {
    return {
      hasLiveChat: false,
      initialized: false,
      messageCount: 0,
      pinCount: 0
    };
  }
  const sculptures = Array.isArray(land.sculptures) ? land.sculptures : [];
  const initialized = Boolean(
    land.chatInitialized ||
      land.chatSummary?.initialized ||
      sculptures.some((sc) => Boolean(sc?.chatSummary?.initialized))
  );
  let messageCount = Math.max(
    0,
    Number(land.chatMessageCount || 0),
    Number(land.chatSummary?.messageCount || 0)
  );
  let pinCount = Math.max(0, Number(land.chatPinCount || 0), Number(land.pinSummary?.pinCount || 0));
  for (const sc of sculptures) {
    messageCount = Math.max(messageCount, Number(sc?.chatSummary?.messageCount || 0));
    pinCount = Math.max(pinCount, Number(sc?.pinSummary?.pinCount || 0));
  }
  const hasLiveChat = Boolean(initialized || messageCount > 0 || pinCount > 0);
  return {
    hasLiveChat,
    initialized,
    messageCount,
    pinCount
  };
}

/**
 * Evaluates whether the user can currently enter encrypted Land Chat on a given land,
 * returning a clear human-readable reason for the info ("i") tooltip whenever locked.
 */
export function evaluateLandChatAvailability({
  land = null,
  displayName = '',
  proximity = null,
  isDesktop = false,
  isSignedIn = true,
  userId = '',
  user = null,
  cameraReady = true,
  hasLocation = true,
  unitSystem = 'metric'
} = {}) {
  const sculptures = Array.isArray(land?.sculptures) ? land.sculptures : [];
  const label =
    displayName ||
    resolveLandDisplayName({
      customName: String(land?.customName || '').trim(),
      displayName: land?.displayName || '',
      firstSculptureTitle: sculptures[0]?.title || ''
    }) ||
    'this land';
  const gate = proximity || evaluateArLandActionProximity(land);
  const withinLabel = formatDistanceMeters(CHAT_SIGHT_MAX_DISTANCE_M, unitSystem) || '75m';
  const chatAccessMode = normalizeLandChatAccessMode(
    land?.chatAccessMode ?? land?.settings?.chatAccessMode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
  );
  const chatAllowAgents = normalizeLandChatAllowAgents(
    land?.chatAllowAgents ?? land?.settings?.chatAllowAgents
  );
  const uid = String(userId || user?.id || '').trim();
  const coords = land ? resolveLandCoords(land) : null;
  const directionsUrl =
    String(land?.googleMapsUrl || '').trim() ||
    (coords ? buildGoogleMapsLandUrl(coords.lat, coords.lng) : '');
  const isLandHolder = Boolean(
    uid && (land?.isOwned || land?.ownerSub === uid || land?.stewardSub === uid)
  );

  const chatLabel = isDesktop ? 'Land Chat' : 'Chat';

  if (chatAccessMode === 'off') {
    return {
      canChat: false,
      code: 'chat_disabled',
      chatAccessMode: 'off',
      chatAllowAgents,
      title: `${chatLabel} Is Turned Off`,
      reason: `The land holder has turned off ${chatLabel} on ${label}.`,
      resolution: isLandHolder
        ? { actionType: 'manage_land', label: '⚙️ Manage Chat Settings', href: '' }
        : { actionType: 'view_land', label: '🗺️ View Land', href: '' }
    };
  }

  if (isDesktop) {
    return {
      canChat: false,
      code: 'desktop_only',
      chatAccessMode,
      chatAllowAgents,
      title: 'Open on Phone to Chat',
      reason: `Land Chat is mobile in-person only — visit ${label} on your phone within ${withinLabel} with live AR camera to join.`,
      resolution: {
        actionType: 'open_mobile_qr',
        label: '📱 Scan on Phone',
        href: directionsUrl
      }
    };
  }

  if (!hasLocation) {
    return {
      canChat: false,
      code: 'no_gps',
      chatAccessMode,
      chatAllowAgents,
      title: 'Enable Location to Chat',
      reason: `Enable GPS location and stand within ${withinLabel} of ${label} to unlock Chat.`,
      resolution: {
        actionType: 'enable_gps',
        label: '📍 Enable Location',
        href: ''
      }
    };
  }

  if (!gate.canChatAtLand) {
    if (gate.edgeDistM !== null) {
      const distLabel = formatDistanceMeters(gate.edgeDistM, unitSystem);
      return {
        canChat: false,
        code: 'out_of_range',
        chatAccessMode,
        chatAllowAgents,
        title: 'Move Closer to Chat',
        reason: `You're ${distLabel} away — walk within ${withinLabel} of ${label} in person with your AR camera to unlock Chat.`,
        resolution:
          directionsUrl && isWithinDirectionsRange(gate.edgeDistM)
            ? { actionType: 'get_directions', label: '🧭 Get Directions', href: directionsUrl }
            : { actionType: 'open_map', label: '🗺️ View on Map', href: '' }
      };
    }
    return {
      canChat: false,
      code: 'no_gps',
      chatAccessMode,
      chatAllowAgents,
      title: 'Enable Location to Chat',
      reason: `Enable GPS location and visit ${label} in person (within ${withinLabel}) to unlock Chat.`,
      resolution: {
        actionType: 'enable_gps',
        label: '📍 Enable Location',
        href: ''
      }
    };
  }

  if (!cameraReady) {
    return {
      canChat: false,
      code: 'no_camera',
      chatAccessMode,
      chatAllowAgents,
      title: 'Turn On AR Camera to Chat',
      reason: `Turn on your live mobile AR camera at ${label} to confirm you're here and unlock Chat.`,
      resolution: {
        actionType: 'enable_camera',
        label: '📷 Enable AR Camera',
        href: ''
      }
    };
  }

  if (!isSignedIn) {
    return {
      canChat: false,
      code: 'signed_out',
      chatAccessMode,
      chatAllowAgents,
      title: 'Sign In to Chat',
      reason: `Sign in with Google while on site at ${label} to unlock your encrypted chat key and join Chat.`,
      resolution: {
        actionType: 'sign_in',
        label: '🔑 Sign In with Google',
        href: ''
      }
    };
  }

  // Enforce per-land access mode when viewer identity is known
  if (uid) {
    const isWhitelisted = Boolean(
      Array.isArray(land?.chatWhitelistSubs) && land.chatWhitelistSubs.includes(uid)
    );
    const isArtContributor = sculptures.some((s) => !s?.hidden && s?.creatorSub === uid);
    const isAddedContributor = Boolean(
      Array.isArray(land?.contributorSubs) && land.contributorSubs.includes(uid)
    );

    if (chatAccessMode === 'whitelist' && !isLandHolder && !isWhitelisted) {
      return {
        canChat: false,
        code: 'chat_whitelist_only',
        chatAccessMode: 'whitelist',
        chatAllowAgents,
        title: `Whitelist-Only ${chatLabel}`,
        reason: `${chatLabel} on ${label} is whitelist-only — ask the land holder to add you to the chat whitelist.`,
        resolution: {
          actionType: 'view_land',
          label: '🗺️ View Land Details',
          href: ''
        }
      };
    }

    if (
      chatAccessMode === 'contributors' &&
      !isLandHolder &&
      !isArtContributor &&
      !isAddedContributor &&
      !isWhitelisted
    ) {
      return {
        canChat: false,
        code: 'chat_contributors_only',
        chatAccessMode: 'contributors',
        chatAllowAgents,
        title: `Contributors-Only ${chatLabel}`,
        reason: `${chatLabel} on ${label} is restricted to the land holder and contributors — add artwork here (or ask the holder to whitelist you) to unlock chat.`,
        resolution: {
          actionType: 'add_art',
          label: '🎨 Add Art to Unlock',
          href: ''
        }
      };
    }
  }

  return {
    canChat: true,
    code: 'ready',
    chatAccessMode,
    chatAllowAgents,
    title: '',
    reason: '',
    resolution: null
  };
}

/**
 * Builds consistent toast/banner options (clear title, concise message, and one-tap
 * next-action button/link) for any locked Land Chat availability result.
 */
export function buildLandChatLockNoticeOptions(
  avail,
  { land = null, onResolve = null, directionsUrl = '', isDesktop = true } = {}
) {
  const res = avail?.resolution || null;
  const resolvedHref = String(res?.href || directionsUrl || land?.googleMapsUrl || '').trim();
  const actionLabel = String(res?.label || '').trim();
  const actionType = String(res?.actionType || '').trim();

  const useDirectHref = actionType === 'get_directions' && Boolean(resolvedHref) && !onResolve;
  return {
    tone: 'warning',
    title: avail?.title || (isDesktop ? 'Why Land Chat is locked' : 'Why Chat is locked'),
    code: avail?.code || '',
    actionType,
    durationMs: 7000,
    parcelId: land?.parcelId || '',
    directionsUrl: resolvedHref,
    ...(actionLabel && typeof onResolve === 'function'
      ? {
          actionLabel,
          onAction: () => onResolve(avail, { land, resolution: res })
        }
      : actionLabel && useDirectHref
      ? {
          actionLabel,
          actionHref: resolvedHref
        }
      : {})
  };
}

/**
 * Builds an on-land live chat alert object for NotificationCenter whenever the user
 * is physically standing on a land that has an active/live Land Chat.
 */
export function buildLiveLandChatNotification(
  land,
  {
    isDesktop = false,
    isSignedIn = true,
    userId = '',
    user = null,
    cameraReady = true,
    hasLocation = true,
    unitSystem = 'metric'
  } = {}
) {
  if (!land?.parcelId || !land.isInside) return null;
  const chatAccessMode = normalizeLandChatAccessMode(
    land?.chatAccessMode ?? land?.settings?.chatAccessMode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
  );
  if (chatAccessMode === 'off') return null;

  const summary = getLandChatLiveSummary(land);
  if (!summary.hasLiveChat) return null;

  const sculptures = Array.isArray(land.sculptures) ? land.sculptures : [];
  const displayName =
    land.displayName ||
    resolveLandDisplayName({
      customName: String(land.customName || '').trim(),
      displayName: land.displayName || '',
      firstSculptureTitle: sculptures[0]?.title || ''
    });
  const chatTarget = resolveLandChatTarget(land, displayName);
  if (!chatTarget) return null;

  const chatAvailability = evaluateLandChatAvailability({
    land,
    displayName,
    isDesktop,
    isSignedIn,
    userId,
    user,
    cameraReady,
    hasLocation,
    unitSystem
  });

  const liveChatLabel = isDesktop ? 'Land Chat' : 'Chat';
  let message = `You're on ${displayName} — encrypted ${liveChatLabel} is live here. Tap below to join.`;
  if (summary.messageCount > 0 && summary.pinCount > 0) {
    message = `You're on ${displayName} — ${summary.messageCount} encrypted ${
      summary.messageCount === 1 ? 'message' : 'messages'
    } & ${summary.pinCount} pinned ${summary.pinCount === 1 ? 'message' : 'messages'} live here.`;
  } else if (summary.messageCount > 0) {
    message = `You're on ${displayName} — ${summary.messageCount} encrypted ${
      summary.messageCount === 1 ? 'message' : 'messages'
    } live here. Tap below to open chat.`;
  } else if (summary.pinCount > 0) {
    message = `You're on ${displayName} — ${summary.pinCount} pinned ${
      summary.pinCount === 1 ? 'message' : 'messages'
    } & live encrypted ${liveChatLabel} available here.`;
  }

  return {
    id: `live-land-chat:${land.parcelId}`,
    parcelId: land.parcelId,
    displayName,
    land,
    chatTarget,
    messageCount: summary.messageCount,
    pinCount: summary.pinCount,
    initialized: summary.initialized,
    chatAvailability,
    title: `Live ${liveChatLabel} at ${displayName}`,
    message
  };
}
