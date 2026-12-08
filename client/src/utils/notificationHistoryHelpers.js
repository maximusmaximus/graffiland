/**
 * Pure helpers for the Notification History drawer:
 * - Filter chips & status/category/search matching (mirrors shared/notificationService.mjs)
 * - Clean date bucketing (Today, Yesterday, This Week, Earlier)
 * - Readable relative + short-date timestamp formatting
 * - Touch swipe-up (open history from bottom) & swipe-down (return to inbox from top) detection
 */

export const HISTORY_FILTER_CHIPS = Object.freeze([
  { key: 'all', icon: '✨', label: 'All' },
  { key: 'unread', icon: '🔵', label: 'Unread' },
  { key: 'read', icon: '✅', label: 'Read' },
  { key: 'sculpture_on_land', icon: '🎨', label: 'Art' },
  { key: 'approvals', icon: '✍️', label: 'Approvals' },
  { key: 'dao', icon: '🏛️', label: 'DAO' },
  { key: 'land_activity', icon: '🗺️', label: 'Lands' },
  { key: 'land_expiring', icon: '⏳', label: 'Expiring' },
  { key: 'slots', icon: '🎉', label: 'Slots' }
]);

const CATEGORY_BADGE_MAP = Object.freeze({
  sculpture_on_land: { icon: '🎨', label: 'Art' },
  land_activity: { icon: '🗺️', label: 'Land' },
  governance_proposals: { icon: '🏛️', label: 'DAO' },
  land_expiring: { icon: '⏳', label: 'Expiry' },
  mint_slots_unlocked: { icon: '🎉', label: 'Slots' },
  mint_limit_reached: { icon: '📱', label: 'Slots' }
});

export function resolveHistoryQueryParams(filterKey = 'all') {
  const key = String(filterKey || 'all').trim().toLowerCase();
  if (key === 'unread' || key === 'read') {
    return { status: key, category: '' };
  }
  if (!key || key === 'all') {
    return { status: '', category: '' };
  }
  return { status: '', category: key };
}

export function isApprovalHistoryItem(item) {
  if (!item || typeof item !== 'object') return false;
  const action = String(item.actionType || '').trim();
  const dedupe = String(item.dedupeKey || '').trim();
  const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
  return (
    action === 'open_land_approval' ||
    action === 'open_governance_proposal' ||
    dedupe.startsWith('sigreq') ||
    Boolean(meta.requestId) ||
    Boolean(meta.approvedAndMinted)
  );
}

export function isDaoHistoryItem(item) {
  if (!item || typeof item !== 'object') return false;
  const cat = String(item.category || '').trim();
  const action = String(item.actionType || '').trim();
  const dedupe = String(item.dedupeKey || '').trim();
  return (
    cat === 'governance_proposals' ||
    action.startsWith('dao') ||
    dedupe.startsWith('dao')
  );
}

export function getHistoryCategoryBadge(item) {
  if (!item || typeof item !== 'object') return { icon: '🔔', label: 'Alert' };
  if (isDaoHistoryItem(item)) return { icon: '🏛️', label: 'DAO' };
  const action = String(item.actionType || '').trim();
  if (action === 'open_land_approval' || item.meta?.approvedAndMinted) {
    return { icon: '✍️', label: 'Approval' };
  }
  const cat = String(item.category || '').trim();
  return CATEGORY_BADGE_MAP[cat] || { icon: '🔔', label: 'Alert' };
}

export function matchesNotificationHistoryFilter(item, { filter = 'all', query = '' } = {}) {
  if (!item || typeof item !== 'object') return false;
  const cleanFilter = String(filter || 'all').trim().toLowerCase();
  if (cleanFilter === 'unread' && item.read) return false;
  if (cleanFilter === 'read' && !item.read) return false;
  if (cleanFilter === 'slots') {
    if (item.category !== 'mint_slots_unlocked' && item.category !== 'mint_limit_reached') {
      return false;
    }
  } else if (cleanFilter === 'approvals') {
    if (!isApprovalHistoryItem(item)) return false;
  } else if (cleanFilter === 'dao') {
    if (!isDaoHistoryItem(item)) return false;
  } else if (
    cleanFilter &&
    cleanFilter !== 'all' &&
    cleanFilter !== 'unread' &&
    cleanFilter !== 'read' &&
    String(item.category || '').trim().toLowerCase() !== cleanFilter
  ) {
    return false;
  }

  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
  const haystack = [
    item.title,
    item.message,
    item.parcelId,
    item.sculptureId,
    item.actionLabel,
    meta.landTitle,
    meta.parcelName,
    meta.landName,
    meta.sculptureTitle,
    meta.modelName,
    meta.agentName,
    meta.senderName,
    meta.username,
    meta.action
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Multi-word search: every space-separated term must match somewhere in the notification
  const terms = q.split(/\s+/).filter(Boolean);
  return terms.every((term) => haystack.includes(term));
}

function startOfLocalDayMs(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function groupNotificationsByDateBucket(items, nowMs = Date.now()) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const todayStart = startOfLocalDayMs(nowMs);
  const yesterdayStart = todayStart - 86_400_000;
  const weekStart = todayStart - 6 * 86_400_000;

  const buckets = new Map([
    ['today', { key: 'today', label: 'Today', items: [] }],
    ['yesterday', { key: 'yesterday', label: 'Yesterday', items: [] }],
    ['week', { key: 'week', label: 'This Week', items: [] }],
    ['earlier', { key: 'earlier', label: 'Earlier', items: [] }]
  ]);

  for (const item of list) {
    if (!item) continue;
    const ts = Date.parse(item.createdAt || '');
    if (!Number.isFinite(ts)) {
      buckets.get('earlier').items.push(item);
    } else if (ts >= todayStart) {
      buckets.get('today').items.push(item);
    } else if (ts >= yesterdayStart) {
      buckets.get('yesterday').items.push(item);
    } else if (ts >= weekStart) {
      buckets.get('week').items.push(item);
    } else {
      buckets.get('earlier').items.push(item);
    }
  }

  return Array.from(buckets.values()).filter((g) => g.items.length > 0);
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatHistoryTimestamp(iso, nowMs = Date.now()) {
  if (!iso) return { short: '', full: '' };
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return { short: '', full: '' };
  const date = new Date(ts);
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  let short;
  if (diffSec < 45) {
    short = 'just now';
  } else if (diffSec < 3600) {
    short = `${Math.floor(diffSec / 60)}m ago`;
  } else if (diffSec < 86_400) {
    short = `${Math.floor(diffSec / 3600)}h ago`;
  } else if (diffSec < 7 * 86_400) {
    short = `${Math.floor(diffSec / 86_400)}d ago`;
  } else {
    const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
    short = sameYear
      ? `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}`
      : `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
  }
  let full = '';
  try {
    full = date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  } catch {
    full = date.toISOString();
  }
  return { short, full };
}

export const HISTORY_SWIPE_UP_MIN_PX = 42;
export const HISTORY_SWIPE_DOWN_MIN_PX = 56;

export function isSwipeUpToHistoryGesture({
  startX = 0,
  startY = 0,
  endX = 0,
  endY = 0,
  startedAtBottom = true,
  minDistancePx = HISTORY_SWIPE_UP_MIN_PX
} = {}) {
  if (!startedAtBottom) return false;
  const dy = Number(startY) - Number(endY); // positive when dragging upward
  const dx = Math.abs(Number(endX) - Number(startX));
  if (!Number.isFinite(dy) || !Number.isFinite(dx)) return false;
  return dy >= minDistancePx && dy >= dx * 1.25;
}

export function isSwipeDownFromHistoryGesture({
  startX = 0,
  startY = 0,
  endX = 0,
  endY = 0,
  startedAtTop = true,
  minDistancePx = HISTORY_SWIPE_DOWN_MIN_PX
} = {}) {
  if (!startedAtTop) return false;
  const dy = Number(endY) - Number(startY); // positive when dragging downward
  const dx = Math.abs(Number(endX) - Number(startX));
  if (!Number.isFinite(dy) || !Number.isFinite(dx)) return false;
  return dy >= minDistancePx && dy >= dx * 1.25;
}
