export const TRIGGER_TYPE_OPTIONS = [
  { value: 'press_tap', label: '👆 Press / Tap', shortLabel: '👆 Press / Tap' },
  { value: 'move_drag', label: '✋ Move / Drag', shortLabel: '✋ Move / Drag' },
  { value: 'proximity_enter', label: '📍 Proximity / Enter', shortLabel: '📍 Proximity' },
  { value: 'chat_command', label: '💬 Chat Command', shortLabel: '💬 Chat Command' }
];

export const TRIGGER_LABELS = {
  press_tap: '👆 Press / Tap',
  move_drag: '✋ Move / Drag',
  proximity_enter: '📍 Proximity',
  chat_command: '💬 Chat Command'
};

export const ACTION_TYPE_OPTIONS = [
  { value: 'notify', label: 'Show Notice', hint: 'Displays a toast/banner message when triggered.' },
  { value: 'open_link', label: 'Open Link', hint: 'Opens an https:// URL or bound Surface Link.' },
  {
    value: 'reveal_hidden',
    label: 'Reveal Hidden Links',
    hint: 'Unlocks hidden Surface Links bound to this trigger.'
  },
  { value: 'reward', label: 'Reward / Faucet', hint: 'Signals a Land reward or activity milestone.' },
  { value: 'transport', label: 'Transport / Teleport', hint: 'Triggers a Land teleport flow.' },
  { value: 'webhook_event', label: 'Webhook Event', hint: 'Emits a signed event for paired agents.' },
  { value: 'custom', label: 'Custom Action', hint: 'Custom JSON payload consumed by activities.' }
];

export const PRIMARY_ACTION_VALUES = new Set(['notify', 'open_link', 'reveal_hidden', 'reward']);

export const ACTION_LABELS = Object.fromEntries(
  ACTION_TYPE_OPTIONS.map((opt) => [opt.value, opt.label])
);

export const LINK_TYPE_OPTIONS = [
  { value: 'web', label: '🌐 Web Link', shortLabel: 'Web' },
  { value: 'media', label: '🖼️ Media (Low-Res Preview)', shortLabel: 'Media' },
  { value: 'old_medium', label: '🎞️ Old Medium / Archive', shortLabel: 'Archive' },
  { value: 'land', label: '🗺️ Another Land', shortLabel: 'Land' },
  { value: 'app', label: '📱 Linked App', shortLabel: 'App' },
  { value: 'transport', label: '🌀 Transport Link', shortLabel: 'Transport' }
];

export const LINK_TYPE_LABELS = Object.fromEntries(
  LINK_TYPE_OPTIONS.map((opt) => [opt.value, opt.shortLabel])
);

export const LINK_DIR_LABELS = {
  bidirectional: '⇄ Pull & Send',
  pull: '↙ Pull',
  send: '↗ Send'
};

export const FACE_OPTIONS = ['front', 'back', 'north', 'south', 'east', 'west', 'top', 'surface'];

export function getSafeHttpsUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function formatUrlHostPreview(rawUrl) {
  const safe = getSafeHttpsUrl(rawUrl);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.replace(/^www\./i, '');
    const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    const combined = `${host}${pathPart}`;
    return combined.length > 34 ? `${combined.slice(0, 33)}…` : combined;
  } catch {
    return '';
  }
}

export function formatActionLabel(actionType) {
  const key = String(actionType || 'notify').trim().toLowerCase();
  return ACTION_LABELS[key] || key.replace(/_/g, ' ');
}

export function buildEmptyTriggerDraft() {
  return {
    triggerType: 'press_tap',
    actionType: 'notify',
    name: '',
    description: '',
    isHidden: false,
    chatCommand: '',
    unlockSecret: '',
    unlockHint: '',
    proximityRadiusM: 4,
    cooldownSec: 0,
    actionUrl: '',
    actionLinkId: '',
    actionMessage: '',
    hasExistingSecret: false,
    existingActionPayload: {}
  };
}

export function triggerToFormDraft(trigger) {
  if (!trigger) return buildEmptyTriggerDraft();
  const payload =
    trigger.actionPayload && typeof trigger.actionPayload === 'object' ? trigger.actionPayload : {};
  return {
    triggerType: trigger.triggerType || 'press_tap',
    actionType: trigger.actionType || 'notify',
    name: trigger.name || '',
    description: trigger.description || '',
    isHidden: Boolean(trigger.isHidden),
    chatCommand: trigger.chatCommand || '',
    unlockSecret: '',
    unlockHint: trigger.unlockHint || '',
    proximityRadiusM: Number(trigger.proximityRadiusM || 4),
    cooldownSec: Number(trigger.cooldownSec || 0),
    actionUrl: String(payload.url || payload.targetUrl || ''),
    actionLinkId: String(payload.linkId || ''),
    actionMessage: String(payload.message || ''),
    hasExistingSecret: Boolean(trigger.hasUnlockSecret || (trigger.isHidden && trigger.unlockMode === 'key')),
    existingActionPayload: payload
  };
}

export function triggerDraftToPayload(draft, { sculptureId = '', userLocation = null } = {}) {
  const baseActionPayload =
    draft.existingActionPayload && typeof draft.existingActionPayload === 'object'
      ? { ...draft.existingActionPayload }
      : {};

  if (draft.actionType === 'open_link') {
    const trimmedUrl = String(draft.actionUrl || '').trim();
    const trimmedLinkId = String(draft.actionLinkId || '').trim();
    if (trimmedUrl) baseActionPayload.url = trimmedUrl;
    else delete baseActionPayload.url;
    delete baseActionPayload.targetUrl;
    if (trimmedLinkId) baseActionPayload.linkId = trimmedLinkId;
    else delete baseActionPayload.linkId;
  } else {
    delete baseActionPayload.url;
    delete baseActionPayload.targetUrl;
    delete baseActionPayload.linkId;
  }

  if (draft.actionType === 'notify') {
    const trimmedMsg = String(draft.actionMessage || '').trim();
    if (trimmedMsg) baseActionPayload.message = trimmedMsg;
    else delete baseActionPayload.message;
  } else {
    delete baseActionPayload.message;
  }

  const isHidden = Boolean(draft.isHidden);
  const triggerType = draft.triggerType || 'press_tap';
  const trimmedCmd = triggerType === 'chat_command' ? String(draft.chatCommand || '').trim() : '';
  const trimmedSecret = isHidden ? String(draft.unlockSecret || '').trim() : '';
  const unlockMode = !isHidden
    ? 'none'
    : triggerType === 'chat_command'
      ? 'chat_command'
      : 'key';

  return {
    ...(sculptureId ? { sculptureId } : {}),
    triggerType,
    name: String(draft.name || '').trim(),
    description: String(draft.description || '').trim(),
    isHidden,
    unlockMode,
    chatCommand: trimmedCmd,
    ...(trimmedSecret
      ? { unlockSecret: trimmedSecret }
      : isHidden && triggerType === 'chat_command' && trimmedCmd
        ? { unlockSecret: trimmedCmd }
        : {}),
    unlockHint: isHidden ? String(draft.unlockHint || '').trim() : '',
    proximityRadiusM: Number(draft.proximityRadiusM || 4),
    cooldownSec: Math.max(0, Math.floor(Number(draft.cooldownSec || 0))),
    actionType: draft.actionType || 'notify',
    actionPayload: baseActionPayload,
    ...(userLocation?.lat != null && userLocation?.lng != null
      ? { lat: userLocation.lat, lng: userLocation.lng }
      : {})
  };
}

export function resolveTriggerActionUrl(trigger, links = []) {
  const payload =
    trigger?.actionPayload && typeof trigger.actionPayload === 'object' ? trigger.actionPayload : {};
  const direct = getSafeHttpsUrl(payload.url || payload.targetUrl || '');
  if (direct) return direct;
  if (payload.linkId && Array.isArray(links)) {
    const match = links.find((l) => l && l.id === payload.linkId);
    if (match?.targetUrl) return getSafeHttpsUrl(match.targetUrl);
  }
  return '';
}

export function formatTriggerFireOutcome(trigger, res, links = []) {
  const outcome = res?.outcome || {};
  const actionType = outcome.actionType || trigger?.actionType || 'notify';
  const actionPayload =
    outcome.actionPayload && typeof outcome.actionPayload === 'object'
      ? outcome.actionPayload
      : trigger?.actionPayload || {};
  const revealedCount = Array.isArray(outcome.revealedLinks) ? outcome.revealedLinks.length : 0;
  const actionUrl =
    actionType === 'open_link'
      ? resolveTriggerActionUrl({ actionPayload }, links)
      : '';

  if (revealedCount > 0) {
    return {
      text: `Triggered "${trigger.name}" — unlocked ${revealedCount} hidden Link${revealedCount === 1 ? '' : 's'}!`,
      actionUrl
    };
  }
  if (actionType === 'notify' && actionPayload.message) {
    return {
      text: `${trigger.name}: ${actionPayload.message}`,
      actionUrl: ''
    };
  }
  if (actionType === 'open_link' && actionUrl) {
    return {
      text: `Triggered "${trigger.name}" — link ready to open.`,
      actionUrl
    };
  }
  return {
    text: `Triggered "${trigger.name}" (${formatActionLabel(actionType)})`,
    actionUrl
  };
}

export function buildEmptyLinkDraft(preset = {}) {
  return {
    linkType: preset.linkType || 'web',
    direction: preset.direction || 'bidirectional',
    title: preset.title || '',
    description: preset.description || '',
    targetUrl: preset.targetUrl || '',
    targetParcelId: preset.targetParcelId || '',
    face: preset.face || 'front',
    isHidden: Boolean(preset.isHidden),
    unlockTriggerId: preset.unlockTriggerId || '',
    fullResPolicy: preset.fullResPolicy || 'creator_url',
    preview: null,
    existingPreviewUrl: '',
    removePreview: false
  };
}

export function linkToFormDraft(link) {
  if (!link) return buildEmptyLinkDraft();
  return {
    linkType: link.linkType || 'web',
    direction: link.direction || 'bidirectional',
    title: link.title || '',
    description: link.description || '',
    targetUrl: link.targetUrl || '',
    targetParcelId: link.targetParcelId || '',
    face: link.surfaceAttachment?.face || 'front',
    isHidden: Boolean(link.isHidden),
    unlockTriggerId: link.unlockTriggerId || '',
    fullResPolicy: link.media?.fullResPolicy || 'creator_url',
    preview: null,
    existingPreviewUrl: link.media?.previewUrl || '',
    removePreview: false
  };
}

export function linkDraftToPayload(draft, { sculptureId = '', userLocation = null } = {}) {
  const cleanTitle = String(draft?.title || '').trim();
  const isHidden = Boolean(draft?.isHidden);
  return {
    ...(sculptureId ? { sculptureId } : {}),
    linkType: draft?.linkType || 'web',
    direction: draft?.direction || 'bidirectional',
    title: cleanTitle,
    description: String(draft?.description || '').trim(),
    targetUrl: String(draft?.targetUrl || '').trim(),
    targetParcelId: String(draft?.targetParcelId || '').trim(),
    surfaceAttachment: {
      face: draft?.face || 'front',
      shapeAnchor: sculptureId ? 'object' : 'land'
    },
    isHidden,
    unlockTriggerId: isHidden ? String(draft?.unlockTriggerId || '').trim() : '',
    fullResPolicy: draft?.fullResPolicy || 'creator_url',
    ...(draft?.preview
      ? {
          previewDataUrl: draft.preview.dataUrl,
          previewWidth: draft.preview.width,
          previewHeight: draft.preview.height
        }
      : draft?.removePreview
        ? { removePreview: true }
        : {}),
    ...(userLocation?.lat != null && userLocation?.lng != null
      ? { lat: userLocation.lat, lng: userLocation.lng }
      : {})
  };
}

export function formatRelativeTimeShort(isoString, nowMs = Date.now()) {
  const parsed = Date.parse(String(isoString || ''));
  if (!Number.isFinite(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 15) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(parsed).toLocaleDateString();
}

/**
 * Downscales an uploaded image File to <= 512px max dimension and <= 150 KB JPEG/WebP
 * matching the platform Media Link low-res preview contract (Decision A2).
 */
export async function downscaleMediaPreviewFile(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.readAsDataURL(file);
  });
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { dataUrl, width: 256, height: 256 };
  }
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unsupported image format'));
    el.src = dataUrl;
  });
  const scale = Math.min(1, 512 / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round((img.width || 256) * scale));
  const height = Math.max(1, Math.round((img.height || 256) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl, width, height };
  ctx.drawImage(img, 0, 0, width, height);
  let out = canvas.toDataURL('image/webp', 0.78);
  if (!out.startsWith('data:image/webp') || out.length > 195_000) {
    out = canvas.toDataURL('image/jpeg', 0.72);
  }
  return { dataUrl: out, width, height };
}
