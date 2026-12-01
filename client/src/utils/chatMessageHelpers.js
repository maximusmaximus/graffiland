import { extractPublicUsername } from '../../../shared/userDisplay.mjs';

const GENERIC_NON_HANDLES = new Set([
  'artist',
  'creator',
  'land holder',
  'ai agent',
  'visitor',
  'member',
  'profile',
  'unverified / previous epoch'
]);

const VALID_HANDLE_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/i;
const CHAT_GROUP_WINDOW_MS = 5 * 60 * 1000;

/**
 * Returns a local calendar day key (`YYYY-MM-DD`) for stable day-divider grouping.
 */
export function getLocalDayKey(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Formats a human-friendly day divider pill label for chat timelines:
 *  - Same day: "Today · Dec 1"
 *  - Yesterday: "Yesterday · Nov 30"
 *  - Same year: "Mon, Nov 24"
 *  - Earlier year: "Nov 24, 2025"
 */
export function formatChatDayLabel(iso, nowInput = new Date()) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const startOfDt = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((startOfNow.getTime() - startOfDt.getTime()) / 86_400_000);
  const shortMonthDay = dt.toLocaleDateString([], { month: 'short', day: 'numeric' });

  if (diffDays === 0) {
    return `Today · ${shortMonthDay}`;
  }
  if (diffDays === 1) {
    return `Yesterday · ${shortMonthDay}`;
  }
  if (dt.getFullYear() === now.getFullYear()) {
    return dt.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }
  return dt.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Formats short message time (`1:52 AM`).
 */
export function formatChatTime(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Formats full date + time (`Dec 1, 2026 · 1:52 AM`) for tooltips and pinned notes.
 */
export function formatChatFullDateTime(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const datePart = dt.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const timePart = dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${datePart} · ${timePart}`;
}

/**
 * Extracts a clean, linkable SPRAY.LAND profile handle (without leading `@`)
 * from a user, message, pin, or sculpture creator payload.
 */
export function resolveChatProfileHandle(entity) {
  if (!entity) return '';
  if (typeof entity === 'string') {
    const cleaned = entity.trim().replace(/^@+/, '');
    if (!cleaned || GENERIC_NON_HANDLES.has(cleaned.toLowerCase())) return '';
    return VALID_HANDLE_RE.test(cleaned) ? cleaned : '';
  }

  const direct = extractPublicUsername(entity);
  if (direct && !GENERIC_NON_HANDLES.has(direct.toLowerCase())) {
    return direct;
  }

  const candidates = [
    entity.senderUsername,
    entity.authorUsername,
    entity.creatorUsername,
    entity.username,
    entity.authorName,
    entity.creatorName
  ];
  for (const raw of candidates) {
    const str = String(raw || '').trim();
    if (!str) continue;
    const stripped = str.replace(/^@+/, '').trim();
    if (!stripped || GENERIC_NON_HANDLES.has(stripped.toLowerCase())) continue;
    // Only trust bare strings without spaces as a handle (or strings explicitly prefixed with @)
    if ((str.startsWith('@') || !/\s/.test(stripped)) && VALID_HANDLE_RE.test(stripped)) {
      return stripped;
    }
  }
  return '';
}

/**
 * Builds a canonical profile link URL (`?profile=<handle>`) for in-app navigation and browser links.
 */
export function buildChatProfileHref(handle) {
  const clean = resolveChatProfileHandle(handle);
  if (!clean) return '';
  return `?profile=${encodeURIComponent(clean)}`;
}

/**
 * Transforms a chronological list of decrypted chat messages into a modern timeline with
 * automatic calendar day-divider pills and consecutive same-sender message grouping.
 */
export function buildChatTimelineItems(
  messages = [],
  { currentUserId = '', currentUsername = '', now = new Date(), groupWindowMs = CHAT_GROUP_WINDOW_MS } = {}
) {
  const list = Array.isArray(messages) ? messages : [];
  const items = [];
  let prevDayKey = '';

  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i];
    if (!msg) continue;
    const prevMsg = i > 0 ? list[i - 1] : null;
    const nextMsg = i < list.length - 1 ? list[i + 1] : null;

    const tsIso = msg.createdAt || msg.sentAt || '';
    const dayKey = getLocalDayKey(tsIso);
    const prevKey = prevMsg ? getLocalDayKey(prevMsg.createdAt || prevMsg.sentAt || '') : '';
    const nextKey = nextMsg ? getLocalDayKey(nextMsg.createdAt || nextMsg.sentAt || '') : '';

    if (dayKey && dayKey !== prevDayKey) {
      prevDayKey = dayKey;
      items.push({
        kind: 'day-divider',
        id: `day:${dayKey}`,
        dayKey,
        label: formatChatDayLabel(tsIso, now)
      });
    }

    const curMs = tsIso ? Date.parse(tsIso) : NaN;
    const prevMs = prevMsg?.createdAt || prevMsg?.sentAt ? Date.parse(prevMsg.createdAt || prevMsg.sentAt) : NaN;
    const nextMs = nextMsg?.createdAt || nextMsg?.sentAt ? Date.parse(nextMsg.createdAt || nextMsg.sentAt) : NaN;

    const sameSenderAsPrev = Boolean(
      prevMsg &&
        dayKey === prevKey &&
        ((msg.senderSub && prevMsg.senderSub && msg.senderSub === prevMsg.senderSub) ||
          (!msg.senderSub && !prevMsg.senderSub && msg.authorName && msg.authorName === prevMsg.authorName)) &&
        Number.isFinite(curMs) &&
        Number.isFinite(prevMs) &&
        Math.abs(curMs - prevMs) <= groupWindowMs
    );

    const sameSenderAsNext = Boolean(
      nextMsg &&
        dayKey === nextKey &&
        ((msg.senderSub && nextMsg.senderSub && msg.senderSub === nextMsg.senderSub) ||
          (!msg.senderSub && !nextMsg.senderSub && msg.authorName && msg.authorName === nextMsg.authorName)) &&
        Number.isFinite(curMs) &&
        Number.isFinite(nextMs) &&
        Math.abs(nextMs - curMs) <= groupWindowMs
    );

    const isMine = Boolean(currentUserId && msg.senderSub && msg.senderSub === currentUserId);
    const profileHandle = resolveChatProfileHandle({
      senderUsername: msg.senderUsername || (isMine ? currentUsername : ''),
      authorName: msg.authorName
    });

    items.push({
      kind: 'message',
      id: msg.id || `msg:${i}`,
      message: msg,
      isMine,
      isGroupStart: !sameSenderAsPrev,
      isGroupEnd: !sameSenderAsNext,
      dayKey,
      timeLabel: formatChatTime(tsIso),
      fullDateTimeLabel: formatChatFullDateTime(tsIso),
      profileHandle
    });
  }

  return items;
}

const TOKEN_RE = /(https?:\/\/[^\s<>()]+)|(^|[\s(])@([a-z0-9][a-z0-9_.-]{1,31})\b/gi;

/**
 * Safely splits chat message text into plain text, clickable `@username` profile mentions,
 * and clickable `http(s)://` links.
 */
export function tokenizeChatMessageText(text) {
  const str = String(text || '');
  if (!str) return [];
  const tokens = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match;
  while ((match = TOKEN_RE.exec(str)) !== null) {
    const matchStart = match.index;
    const fullMatch = match[0];
    const urlMatch = match[1];
    const mentionPrefix = match[2] || '';
    const mentionHandle = match[3] || '';

    if (matchStart > lastIndex) {
      tokens.push({ type: 'text', value: str.slice(lastIndex, matchStart) });
    }

    if (urlMatch) {
      let cleanUrl = urlMatch;
      let trailing = '';
      while (cleanUrl.length > 8 && /[.,!?;:]$/.test(cleanUrl)) {
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      tokens.push({ type: 'link', href: cleanUrl, value: cleanUrl });
      if (trailing) {
        tokens.push({ type: 'text', value: trailing });
      }
    } else if (mentionHandle) {
      if (mentionPrefix) {
        tokens.push({ type: 'text', value: mentionPrefix });
      }
      tokens.push({
        type: 'mention',
        handle: mentionHandle,
        href: buildChatProfileHref(mentionHandle),
        value: `@${mentionHandle}`
      });
    } else {
      tokens.push({ type: 'text', value: fullMatch });
    }

    lastIndex = matchStart + fullMatch.length;
  }

  if (lastIndex < str.length) {
    tokens.push({ type: 'text', value: str.slice(lastIndex) });
  }
  return tokens;
}
