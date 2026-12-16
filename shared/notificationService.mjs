import { LAND_VOLUME_LIMITS, STEWARD_DEFAULTS } from './constants.mjs';
import { resolveLandDisplayName } from './landVolume.mjs';
import { normalizeParcelId } from './mcp/helpers.mjs';
import { formatPrivateAgentLabel, sanitizeAgentDisplayName } from './userDisplay.mjs';
import { dispatchWebPushForNotification } from './webPushService.mjs';

async function loadOwnerAttributionPref(db, userSub) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub || !db?.get) {
    return { username: '', userNumber: 0, email: '', showAgentNames: false };
  }
  try {
    const row = await db.get(
      `SELECT username, user_number, email, COALESCE(show_agent_names, 0) AS show_agent_names
       FROM users WHERE id = ? LIMIT 1`,
      [cleanSub]
    );
    return {
      username: String(row?.username || '').trim(),
      userNumber: Number(row?.user_number || 0),
      email: String(row?.email || '').trim(),
      showAgentNames: Number(row?.show_agent_names || 0) === 1
    };
  } catch {
    const row = await db
      .get('SELECT username, user_number, email FROM users WHERE id = ? LIMIT 1', [cleanSub])
      .catch(() => null);
    return {
      username: String(row?.username || '').trim(),
      userNumber: Number(row?.user_number || 0),
      email: String(row?.email || '').trim(),
      showAgentNames: false
    };
  }
}

export const BROWSER_PUSH_PROMPT_MIN_RESPONSES = 3;
const MAX_TRACKED_RESPONDED_IDS = 60;
const ALLOWED_PROMPT_STATUSES = new Set(['', 'dismissed', 'accepted']);

export const NOTIFICATION_CATEGORIES = [
  {
    key: 'sculpture_on_land',
    label: 'New art on your lands & contributions',
    description:
      'Alerts with direct links whenever new art is minted on any Land you own or have contributed to.'
  },
  {
    key: 'mint_slots_unlocked',
    label: 'Minting eligibility & unlocked slots',
    description: 'Know immediately when you unlock another Desktop mint slot or earn new land capacity.'
  },
  {
    key: 'mint_limit_reached',
    label: 'Free mint limit guidance',
    description: `Actionable steps when your ${LAND_VOLUME_LIMITS.starterFreeHumanClaims} starter Desktop land slots are full, plus Mobile IRL options.`
  },
  {
    key: 'land_expiring',
    label: 'Land expiry & archive alerts',
    description:
      'Urgent alerts 3 hours before a land expires (72h agent limit or 28-day human inactivity) and when archived.'
  },
  {
    key: 'land_activity',
    label: 'Marketplace & land activity',
    description: 'Sales, royalties, quests, and collaborator milestones on your Lands.'
  },
  {
    key: 'governance_proposals',
    label: 'Proposals & Land DAO governance',
    description:
      'Incoming edit/Trigger/Link/Transport proposals, DAO votes, quorum results, and treasury spend requests.'
  }
];

export const DEFAULT_NOTIFICATION_PREFS = Object.freeze({
  sculpture_on_land: true,
  mint_slots_unlocked: true,
  mint_limit_reached: true,
  land_expiring: true,
  land_activity: true,
  governance_proposals: true,
  browser_push_enabled: false
});

const ALLOWED_PREF_KEYS = new Set(Object.keys(DEFAULT_NOTIFICATION_PREFS));

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonArraySafe(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed)
      ? parsed.map((v) => String(v || '').trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

async function ensureNotificationPrefsColumns(db) {
  for (const ddl of [
    'ALTER TABLE user_notification_prefs ADD COLUMN governance_proposals INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE user_notification_prefs ADD COLUMN responded_count INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE user_notification_prefs ADD COLUMN responded_ids_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE user_notification_prefs ADD COLUMN browser_push_prompt_status TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE user_notification_prefs ADD COLUMN browser_push_prompted_at TEXT NOT NULL DEFAULT ''"
  ]) {
    await db.run(ddl).catch(() => {});
  }
}

function normalizePromptStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return ALLOWED_PROMPT_STATUSES.has(s) ? s : '';
}

export function buildPushPromptSummary({
  respondedCount = 0,
  promptStatus = '',
  browserPushEnabled = false,
  subscriptionCount = 0
} = {}) {
  const count = Math.max(0, Number(respondedCount) || 0);
  const status = normalizePromptStatus(promptStatus);
  const enabled = Boolean(browserPushEnabled);
  const subs = Math.max(0, Number(subscriptionCount) || 0);
  return {
    respondedCount: count,
    threshold: BROWSER_PUSH_PROMPT_MIN_RESPONSES,
    promptStatus: status,
    browserPushEnabled: enabled,
    subscriptionCount: subs,
    promptEligible:
      count >= BROWSER_PUSH_PROMPT_MIN_RESPONSES &&
      !enabled &&
      status !== 'dismissed' &&
      status !== 'accepted'
  };
}

export function serializeNotificationRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    userSub: row.user_sub,
    category: row.category || 'land_activity',
    severity: row.severity || 'info',
    title: row.title || '',
    message: row.message || '',
    parcelId: row.parcel_id || '',
    sculptureId: row.sculpture_id || '',
    actionType: row.action_type || '',
    actionLabel: row.action_label || '',
    meta: parseJsonSafe(row.meta_json, {}),
    readAt: row.read_at || '',
    read: Boolean(row.read_at),
    createdAt: row.created_at || ''
  };
}

export async function getNotificationPreferences(db, userSub) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) {
    return {
      ...DEFAULT_NOTIFICATION_PREFS,
      responded_count: 0,
      browser_push_prompt_status: '',
      browser_push_prompted_at: ''
    };
  }
  const row = await db
    .get('SELECT * FROM user_notification_prefs WHERE user_sub = ?', [cleanSub])
    .catch(() => null);
  if (!row) {
    return {
      ...DEFAULT_NOTIFICATION_PREFS,
      responded_count: 0,
      browser_push_prompt_status: '',
      browser_push_prompted_at: ''
    };
  }
  const respondedIds = parseJsonArraySafe(row.responded_ids_json);
  const respondedCount = Math.max(Number(row.responded_count || 0), respondedIds.length);
  return {
    sculpture_on_land: Number(row.sculpture_on_land ?? 1) !== 0,
    mint_slots_unlocked: Number(row.mint_slots_unlocked ?? 1) !== 0,
    mint_limit_reached: Number(row.mint_limit_reached ?? 1) !== 0,
    land_expiring: Number(row.land_expiring ?? 1) !== 0,
    land_activity: Number(row.land_activity ?? 1) !== 0,
    governance_proposals: Number(row.governance_proposals ?? 1) !== 0,
    browser_push_enabled: Number(row.browser_push_enabled ?? 0) !== 0,
    responded_count: respondedCount,
    browser_push_prompt_status: normalizePromptStatus(row.browser_push_prompt_status),
    browser_push_prompted_at: String(row.browser_push_prompted_at || '')
  };
}

export async function updateNotificationPreferences(db, userSub, patch = {}) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) throw new Error('Authenticated user required');
  const current = await getNotificationPreferences(db, cleanSub);
  const next = { ...current };
  for (const [key, value] of Object.entries(patch || {})) {
    if (ALLOWED_PREF_KEYS.has(key) && typeof value === 'boolean') {
      next[key] = value;
    }
  }
  const now = new Date().toISOString();
  let nextPromptStatus = current.browser_push_prompt_status || '';
  let nextPromptedAt = current.browser_push_prompted_at || '';

  if (typeof patch?.browser_push_prompt_status === 'string') {
    nextPromptStatus = normalizePromptStatus(patch.browser_push_prompt_status);
    if (nextPromptStatus) nextPromptedAt = now;
  } else if (patch?.browser_push_enabled === true && nextPromptStatus !== 'accepted') {
    nextPromptStatus = 'accepted';
    nextPromptedAt = now;
  }
  next.browser_push_prompt_status = nextPromptStatus;
  next.browser_push_prompted_at = nextPromptedAt;

  const runUpsert = async () =>
    db.run(
      `INSERT INTO user_notification_prefs (
        user_sub, sculpture_on_land, mint_slots_unlocked, mint_limit_reached,
        land_expiring, land_activity, governance_proposals, browser_push_enabled,
        browser_push_prompt_status, browser_push_prompted_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_sub) DO UPDATE SET
        sculpture_on_land = excluded.sculpture_on_land,
        mint_slots_unlocked = excluded.mint_slots_unlocked,
        mint_limit_reached = excluded.mint_limit_reached,
        land_expiring = excluded.land_expiring,
        land_activity = excluded.land_activity,
        governance_proposals = excluded.governance_proposals,
        browser_push_enabled = excluded.browser_push_enabled,
        browser_push_prompt_status = excluded.browser_push_prompt_status,
        browser_push_prompted_at = excluded.browser_push_prompted_at,
        updated_at = excluded.updated_at`,
      [
        cleanSub,
        next.sculpture_on_land ? 1 : 0,
        next.mint_slots_unlocked ? 1 : 0,
        next.mint_limit_reached ? 1 : 0,
        next.land_expiring ? 1 : 0,
        next.land_activity ? 1 : 0,
        next.governance_proposals ? 1 : 0,
        next.browser_push_enabled ? 1 : 0,
        nextPromptStatus,
        nextPromptedAt,
        now
      ]
    );

  try {
    await runUpsert();
  } catch (err) {
    if (
      /governance_proposals|browser_push_prompt_status|browser_push_prompted_at|no such column/i.test(
        String(err?.message || '')
      )
    ) {
      await ensureNotificationPrefsColumns(db);
      await runUpsert();
    } else {
      throw err;
    }
  }
  return next;
}

/**
 * Records explicit user responses to one or more distinct bell notifications.
 * Once a user has responded to `BROWSER_PUSH_PROMPT_MIN_RESPONSES` (3) distinct notifications,
 * `pushPrompt.promptEligible` becomes true so the client offers to route bell alerts to browser notifications.
 */
export async function recordNotificationResponse(
  db,
  userSub,
  { notificationId = '', ids = [] } = {}
) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) throw new Error('Authenticated user required');

  const incoming = [];
  if (notificationId) incoming.push(String(notificationId).trim().slice(0, 128));
  if (Array.isArray(ids)) {
    for (const item of ids) {
      const clean = String(item || '').trim().slice(0, 128);
      if (clean) incoming.push(clean);
    }
  }
  const uniqueIncoming = Array.from(new Set(incoming.filter(Boolean))).slice(0, 30);

  const row = await db
    .get('SELECT * FROM user_notification_prefs WHERE user_sub = ?', [cleanSub])
    .catch(() => null);
  const existingIds = parseJsonArraySafe(row?.responded_ids_json);
  const idSet = new Set(existingIds);
  let nextCount = Math.max(Number(row?.responded_count || 0), existingIds.length);
  let changed = false;

  for (const id of uniqueIncoming) {
    if (!idSet.has(id)) {
      idSet.add(id);
      existingIds.push(id);
      nextCount += 1;
      changed = true;
    }
  }

  const trimmedIds = existingIds.slice(-MAX_TRACKED_RESPONDED_IDS);
  const now = new Date().toISOString();

  if (changed || !row) {
    const runUpsert = async () =>
      db.run(
        `INSERT INTO user_notification_prefs (
          user_sub, responded_count, responded_ids_json, updated_at
        ) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_sub) DO UPDATE SET
          responded_count = MAX(COALESCE(user_notification_prefs.responded_count, 0), excluded.responded_count),
          responded_ids_json = excluded.responded_ids_json,
          updated_at = excluded.updated_at`,
        [cleanSub, nextCount, JSON.stringify(trimmedIds), now]
      );
    try {
      await runUpsert();
    } catch (err) {
      if (/responded_count|responded_ids_json|no such column/i.test(String(err?.message || ''))) {
        await ensureNotificationPrefsColumns(db);
        await runUpsert();
      } else {
        throw err;
      }
    }
  }

  const preferences = await getNotificationPreferences(db, cleanSub);
  const subCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM user_push_subscriptions WHERE user_sub = ?', [cleanSub])
    .catch(() => ({ cnt: 0 }));

  const pushPrompt = buildPushPromptSummary({
    respondedCount: Math.max(nextCount, preferences.responded_count || 0),
    promptStatus: preferences.browser_push_prompt_status,
    browserPushEnabled: preferences.browser_push_enabled,
    subscriptionCount: Number(subCountRow?.cnt || 0)
  });

  return {
    ...pushPrompt,
    preferences,
    pushPrompt
  };
}

/**
 * Computes real-time Desktop starter mint capacity & unbuilt lands for a human user.
 */
export async function getUserMintCapacityStatus(db, userSub) {
  const cleanSub = String(userSub || '').trim();
  const maxSlots = LAND_VOLUME_LIMITS.starterFreeHumanClaims;
  if (!cleanSub) {
    return {
      usedSlots: 0,
      maxSlots,
      remainingSlots: maxSlots,
      canMintDesktop: true,
      canClaimInPersonMobile: true,
      unbuiltParcels: [],
      totalOwnedParcels: 0
    };
  }

  const unbuiltRows = await db
    .all(
      `SELECT st.parcel_id, st.claimed_at,
              COALESCE(pc.custom_name, '') AS custom_name,
              COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
              COALESCE(lv.center_lng, lp.center_lng) AS center_lng
       FROM land_steward_state st
       LEFT JOIN parcel_curations pc ON pc.parcel_id = st.parcel_id
       LEFT JOIN land_parcels lp ON lp.parcel_id = st.parcel_id
       LEFT JOIN land_volumes lv ON lv.parcel_id = st.parcel_id
       WHERE st.steward_sub = ?
         AND st.steward_type = 'human'
         AND st.status IN ('dormant', 'awakened')
         AND NOT EXISTS (
           SELECT 1 FROM sculptures s WHERE s.parcel_id = st.parcel_id AND s.hidden = 0
         )
       ORDER BY st.claimed_at ASC`,
      [cleanSub]
    )
    .catch(() => []);

  // Consumed free starter slots that expired/archived with zero in-person human users never reopen
  const forfeitedRow = await db
    .get(
      `SELECT COUNT(*) AS cnt
       FROM land_archives
       WHERE steward_sub = ? AND steward_type = 'human' AND had_human_interaction = 0`,
      [cleanSub]
    )
    .catch(() => ({ cnt: 0 }));

  const totalRow = await db
    .get(
      `SELECT COUNT(DISTINCT parcel_id) AS cnt FROM (
         SELECT parcel_id FROM land_steward_state WHERE steward_sub = ? AND status IN ('dormant', 'awakened')
         UNION
         SELECT parcel_id FROM land_parcels WHERE first_claimant_sub = ?
         UNION
         SELECT parcel_id FROM parcel_curations WHERE owner_sub = ?
       )`,
      [cleanSub, cleanSub, cleanSub]
    )
    .catch(() => ({ cnt: 0 }));

  const unbuiltParcels = (unbuiltRows || []).map((r) => ({
    parcelId: r.parcel_id,
    customName: r.custom_name || '',
    displayName: resolveLandDisplayName({ customName: r.custom_name || '' }),
    claimedAt: r.claimed_at || '',
    centerLat: Number.isFinite(Number(r.center_lat)) ? Number(r.center_lat) : null,
    centerLng: Number.isFinite(Number(r.center_lng)) ? Number(r.center_lng) : null
  }));
  const forfeitedSlots = Number(forfeitedRow?.cnt || 0);
  const usedSlots = unbuiltParcels.length + forfeitedSlots;
  const remainingSlots = Math.max(0, maxSlots - usedSlots);

  return {
    usedSlots,
    forfeitedSlots,
    maxSlots,
    remainingSlots,
    canMintDesktop: remainingSlots > 0,
    canClaimInPersonMobile: true,
    unbuiltParcels,
    totalOwnedParcels: Number(totalRow?.cnt || 0)
  };
}

export async function createNotification(
  db,
  {
    userSub,
    category = 'land_activity',
    severity = 'info',
    title = '',
    message = '',
    parcelId = '',
    sculptureId = '',
    actionType = '',
    actionLabel = '',
    meta = {},
    dedupeKey = '',
    ignorePrefs = false
  }
) {
  const cleanSub = String(userSub || '').trim();
  const cleanTitle = String(title || '').trim().slice(0, 140);
  const cleanMessage = String(message || '').trim().slice(0, 500);
  if (!cleanSub || !cleanTitle || !cleanMessage) return null;

  let cachedPrefs = null;
  if (!ignorePrefs && ALLOWED_PREF_KEYS.has(category)) {
    cachedPrefs = await getNotificationPreferences(db, cleanSub);
    if (!cachedPrefs[category]) return null;
  }

  const cleanDedupe = String(dedupeKey || '').trim().slice(0, 120);
  if (cleanDedupe) {
    const existing = await db
      .get('SELECT * FROM user_notifications WHERE user_sub = ? AND dedupe_key = ? LIMIT 1', [
        cleanSub,
        cleanDedupe
      ])
      .catch(() => null);
    if (existing) {
      return serializeNotificationRow(existing);
    }
  }

  const id = globalThis.crypto.randomUUID();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO user_notifications (
      id, user_sub, category, severity, title, message,
      parcel_id, sculpture_id, action_type, action_label,
      meta_json, read_at, dedupe_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
    [
      id,
      cleanSub,
      category,
      severity,
      cleanTitle,
      cleanMessage,
      parcelId ? normalizeParcelId(parcelId) : '',
      String(sculptureId || '').trim(),
      String(actionType || '').trim(),
      String(actionLabel || '').trim(),
      JSON.stringify(meta && typeof meta === 'object' ? meta : {}),
      cleanDedupe,
      now
    ]
  );

  // Keep per-user notification history tidy (latest 80 items)
  await db
    .run(
      `DELETE FROM user_notifications
       WHERE user_sub = ?
         AND id NOT IN (
           SELECT id FROM user_notifications
           WHERE user_sub = ?
           ORDER BY created_at DESC
           LIMIT 80
         )`,
      [cleanSub, cleanSub]
    )
    .catch(() => {});

  const saved = await db.get('SELECT * FROM user_notifications WHERE id = ?', [id]).catch(() => null);
  const serialized = serializeNotificationRow(saved);
  if (serialized) {
    const pushPrefs = cachedPrefs || (await getNotificationPreferences(db, cleanSub));
    if (pushPrefs?.browser_push_enabled) {
      const pushCtx = db?._pushCtx && typeof db._pushCtx === 'object' ? db._pushCtx : {};
      const pushPromise = dispatchWebPushForNotification(db, serialized, {
        env: pushCtx.env || null,
        fetchImpl: pushCtx.fetchImpl || null,
        publicOrigin: pushCtx.publicOrigin || '',
        allowInsecureForTests: Boolean(pushCtx.allowInsecureForTests)
      }).catch(() => null);
      if (pushCtx.awaitPush) {
        await pushPromise;
      } else if (typeof pushCtx.waitUntil === 'function') {
        pushCtx.waitUntil(pushPromise);
      }
    }
  }
  return serialized;
}

/**
 * Notifies a user immediately when a Land Holder (or Admin) adds them as a Contributor
 * on a Land, with a direct `open_land` action so they can jump straight to the Land.
 */
export async function notifyLandContributorAdded(
  db,
  {
    contributorSub = '',
    parcelId = '',
    landName = '',
    addedBySub = '',
    addedByHandle = '',
    addedByRole = 'owner',
    canEditSculptures = true
  } = {}
) {
  const cleanSub = String(contributorSub || '').trim();
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanSub || !cleanParcelId) return null;
  if (addedBySub && cleanSub === String(addedBySub).trim()) return null;

  const safeLand = resolveLandDisplayName({ customName: landName || '' });
  const safeActor = String(addedByHandle || '').trim() || 'Land Holder';
  const isAdmin = String(addedByRole || '').toLowerCase() === 'admin';
  const title = `Added as Contributor on "${safeLand}"`;
  const message = isAdmin
    ? `An admin added you as a Contributor on "${safeLand}". Open the land to collaborate on artworks and join Land Chat.`
    : `${safeActor} added you as a Contributor on "${safeLand}". Open the land to collaborate on artworks and join Land Chat.`;

  return createNotification(db, {
    userSub: cleanSub,
    category: 'land_activity',
    severity: 'success',
    title,
    message,
    parcelId: cleanParcelId,
    actionType: 'open_land',
    actionLabel: 'Open Land',
    meta: {
      eventType: 'contributor_added',
      parcelId: cleanParcelId,
      landTitle: safeLand,
      addedBySub: String(addedBySub || '').trim(),
      addedByHandle: safeActor,
      addedByRole: isAdmin ? 'admin' : 'owner',
      canEditSculptures: Boolean(canEditSculptures)
    }
  });
}

function formatRemainingShort(diffMs) {
  const totalMins = Math.max(1, Math.round(diffMs / 60000));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs >= 1 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs >= 1) return `${hrs}h`;
  return `${mins}m`;
}

/**
 * Generates deduped 3-hour pre-expiry warning notifications for any active lands
 * (72-hour agent dormant leases OR 28-day human-inactivity windows) approaching expiry.
 * When `userSub` is omitted, sweeps ALL landholders globally (used by cron & reaper).
 */
export async function syncExpiringLandNotifications(
  db,
  userSub = '',
  nowIso = new Date().toISOString()
) {
  const cleanSub = String(userSub || '').trim();
  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const warningWindowHours = Number(STEWARD_DEFAULTS.expiryWarningHours || 3);
  const thresholdIso = new Date(nowMs + warningWindowHours * 60 * 60 * 1000).toISOString();
  const effectiveNowIso = new Date(nowMs).toISOString();

  const userClause = cleanSub ? 'AND st.steward_sub = ?' : '';
  const baseParams = cleanSub
    ? [effectiveNowIso, thresholdIso, cleanSub]
    : [effectiveNowIso, thresholdIso];

  // 1) 72-hour agent dormant leases expiring within 3 hours
  const dormantRows = await db
    .all(
      `SELECT st.parcel_id, st.steward_sub, st.lease_expires_at,
              COALESCE(pc.custom_name, '') AS custom_name
       FROM land_steward_state st
       LEFT JOIN parcel_curations pc ON pc.parcel_id = st.parcel_id
       WHERE st.status = 'dormant'
         AND st.steward_sub != ''
         AND st.lease_expires_at != ''
         AND st.lease_expires_at > ?
         AND st.lease_expires_at <= ?
         ${userClause}`,
      baseParams
    )
    .catch(() => []);

  let sentCount = 0;
  for (const row of dormantRows || []) {
    const expMs = Date.parse(row.lease_expires_at);
    const diffMs = Math.max(60000, expMs - nowMs);
    const remainingLabel = formatRemainingShort(diffMs);
    const label = resolveLandDisplayName({ customName: row.custom_name || '' });
    const utcStr = row.lease_expires_at.slice(0, 16).replace('T', ' ');
    const created = await createNotification(db, {
      userSub: row.steward_sub,
      category: 'land_expiring',
      severity: 'warning',
      title: `⏳ "${label}" expires in ${remainingLabel} (72h limit)`,
      message: `Agent land "${label}" has no verified in-person human interaction yet and will be archived & destroyed at ${utcStr} UTC (free slot will not reopen). Visit in person on Mobile AR (sculpt ${STEWARD_DEFAULTS.minHumanPoolVoxels}+ blocks, Check In, join AR chat, or unlock pinned notes) to keep it live.`,
      parcelId: row.parcel_id,
      actionType: 'open_land',
      actionLabel: 'Inspect',
      meta: {
        expiryKind: 'agent_72h',
        leaseExpiresAt: row.lease_expires_at,
        expiresAt: row.lease_expires_at,
        remainingMinutes: Math.max(1, Math.round(diffMs / 60000))
      },
      dedupeKey: `expiring:3h:dormant:${row.parcel_id}:${row.lease_expires_at.slice(0, 16)}`
    }).catch(() => null);
    if (created) sentCount += 1;
  }

  // 2) 28-day human inactivity windows expiring within 3 hours
  const inactiveRows = await db
    .all(
      `SELECT st.parcel_id, st.steward_sub, st.inactivity_expires_at,
              COALESCE(pc.custom_name, '') AS custom_name
       FROM land_steward_state st
       LEFT JOIN parcel_curations pc ON pc.parcel_id = st.parcel_id
       WHERE st.status = 'awakened'
         AND st.steward_sub != ''
         AND st.inactivity_expires_at != ''
         AND st.inactivity_expires_at > ?
         AND st.inactivity_expires_at <= ?
         ${userClause}`,
      baseParams
    )
    .catch(() => []);

  for (const row of inactiveRows || []) {
    const expMs = Date.parse(row.inactivity_expires_at);
    const diffMs = Math.max(60000, expMs - nowMs);
    const remainingLabel = formatRemainingShort(diffMs);
    const label = resolveLandDisplayName({ customName: row.custom_name || '' });
    const utcStr = row.inactivity_expires_at.slice(0, 16).replace('T', ' ');
    const created = await createNotification(db, {
      userSub: row.steward_sub,
      category: 'land_expiring',
      severity: 'warning',
      title: `⏳ "${label}" expires in ${remainingLabel} (28-day inactivity)`,
      message: `"${label}" was pre-claimed without permanent manual human AR art and will be archived & recycled at ${utcStr} UTC. Visit in person on Mobile AR and draw art to make it permanently owned (no timer), or Check In on-site to extend.`,
      parcelId: row.parcel_id,
      actionType: 'open_land',
      actionLabel: 'Inspect',
      meta: {
        expiryKind: 'inactivity_28d',
        inactivityExpiresAt: row.inactivity_expires_at,
        expiresAt: row.inactivity_expires_at,
        remainingMinutes: Math.max(1, Math.round(diffMs / 60000))
      },
      dedupeKey: `expiring:3h:inactivity:${row.parcel_id}:${row.inactivity_expires_at.slice(0, 16)}`
    }).catch(() => null);
    if (created) sentCount += 1;
  }

  return { sentCount };
}

export async function syncAllExpiringLandNotifications(db, nowIso = new Date().toISOString()) {
  return syncExpiringLandNotifications(db, '', nowIso);
}

/**
 * Emits a deduped notification when a user's MCP agent pairing has expired,
 * was disconnected while an agent tried to use it, or is about to expire so they know to re-pair.
 */
export async function notifyMcpRepairNeeded(
  db,
  {
    userSub,
    code = '',
    reason = 'expired', // 'expired' | 'disconnected' | 'expiring_soon'
    agentName = '',
    expiresAt = '',
    remainingMs = 0
  }
) {
  const cleanSub = String(userSub || '').trim();
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanSub) return null;
  const ownerPref = await loadOwnerAttributionPref(db, cleanSub);
  const rawAgent = String(agentName || '').trim();
  const safeRawAgent = sanitizeAgentDisplayName(rawAgent, ownerPref.email);
  const label = formatPrivateAgentLabel({
    agentName: safeRawAgent,
    username: ownerPref.username,
    userNumber: ownerPref.userNumber,
    email: ownerPref.email,
    showAgentNames: ownerPref.showAgentNames,
    fallback: cleanCode || 'your paired AI agent'
  });

  let title = `🔗 Re-pair needed: ${label} pairing expired`;
  let message = `Your pairing (${cleanCode || label}) has expired. Open Pair to generate a fresh code and reconnect your agent.`;
  let dedupeSuffix = `expired:${cleanCode || 'latest'}`;

  if (reason === 'disconnected') {
    title = `🔗 Re-pair needed: ${label} was disconnected`;
    message = `${label} tried to act on your land using a disconnected pairing (${cleanCode || 'old code'}). Open Pair to generate a fresh pairing code.`;
    dedupeSuffix = `disconnected:${cleanCode || 'latest'}`;
  } else if (reason === 'expiring_soon') {
    const remLabel = formatRemainingShort(Math.max(60000, Number(remainingMs || 0)));
    title = `🔗 Pairing expires in ${remLabel} — re-pair soon`;
    message = `Your active pairing with ${label} (${cleanCode}) expires in ${remLabel}. Open Pair to refresh your pairing code without interrupting your agent.`;
    dedupeSuffix = `expiring:${cleanCode || 'latest'}`;
  }

  return createNotification(db, {
    userSub: cleanSub,
    category: 'land_activity',
    severity: 'warning',
    title,
    message,
    actionType: 'open_pair_mobile',
    actionLabel: 'Re-pair',
    meta: {
      needsRepair: true,
      repairReason: reason,
      pairingCode: cleanCode,
      isAiPlaced: true,
      agentName: safeRawAgent,
      expiresAt: String(expiresAt || '')
    },
    dedupeKey: `repair:${dedupeSuffix}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Emits an actionable notification when a paired agent queues a land transaction
 * awaiting the land holder's approval.
 */
export async function notifyPendingLandApproval(db, { userSub, request }) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub || !request?.id) return null;
  const landTitle = resolveLandDisplayName(
    { customName: request.parcelName || request.landDisplayName || '' },
    { defaultName: 'your land' }
  );
  const ownerPref = await loadOwnerAttributionPref(db, cleanSub);
  const rawReqAgent = String(request.agentName || '').trim();
  const isMobileDelegated = rawReqAgent.toLowerCase() === 'mobile-delegated-publish';
  const isAiReq = Boolean(
    !isMobileDelegated &&
      (String(request.requestedBy || '').toLowerCase() === 'agent' ||
        rawReqAgent.includes(' via ') ||
        Boolean(request.pairingCode) ||
        Boolean(rawReqAgent))
  );
  const agentLabel = isAiReq
    ? formatPrivateAgentLabel({
        agentName: rawReqAgent,
        username: ownerPref.username,
        userNumber: ownerPref.userNumber,
        email: ownerPref.email,
        showAgentNames: ownerPref.showAgentNames,
        fallback: 'Your paired AI agent'
      })
    : rawReqAgent || 'Your paired AI agent';
  const storedRawAgent = rawReqAgent.includes(' via ')
    ? rawReqAgent
    : sanitizeAgentDisplayName(rawReqAgent, ownerPref.email);
  const parcelUrl = request.parcelId ? `?parcel=${encodeURIComponent(request.parcelId)}` : '';
  const hasSculpturePreview =
    request.action === 'create_sculpture' ||
    request.action === 'publish_sculpture' ||
    request.action === 'update_sculpture';
  return createNotification(db, {
    userSub: cleanSub,
    category: 'land_activity',
    severity: 'action',
    title: `✍️ Approval needed: ${request.summaryTitle || 'Land Transaction'}`,
    message: hasSculpturePreview
      ? `${agentLabel} requested "${request.summaryTitle || request.action}" on "${landTitle}". Preview on the map or approve right here.`
      : `${agentLabel} requested "${request.summaryTitle || request.action}" on "${landTitle}". Approve right here or review on the land page.`,
    parcelId: request.parcelId || '',
    sculptureId: request.sculptureId || '',
    actionType: 'open_land_approval',
    actionLabel: hasSculpturePreview ? 'Preview' : 'Review',
    meta: {
      requestId: request.id,
      pairingCode: request.pairingCode || '',
      action: request.action || '',
      isAiPlaced: isAiReq,
      agentName: storedRawAgent,
      landTitle,
      parcelUrl,
      hasSculpturePreview,
      expiresAt: request.expiresAt || ''
    },
    dedupeKey: `sigreq:${request.id}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Emits a persisted confirmation notification after a pending land/sculpture
 * request is approved & executed, with a direct "Go to Land" navigation action.
 * Also marks the superseded pending-approval notification as read.
 */
export async function notifyLandApprovalExecuted(db, { userSub, request, result = null }) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub || !request?.id) return null;

  const now = new Date().toISOString();
  await db
    .run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE user_sub = ? AND dedupe_key = ? AND (read_at IS NULL OR read_at = '')`,
      [now, cleanSub, `sigreq:${request.id}`]
    )
    .catch(() => {});

  const action = String(request?.action || '').trim();
  const actionLower = action.toLowerCase();
  const isDeletedArtworkAction =
    actionLower === 'delete_sculpture' ||
    actionLower === 'remove_sculpture' ||
    actionLower === 'erase_land';

  const rawParcelId =
    result?.sculpture?.parcelId || result?.parcel?.parcelId || request?.parcelId || '';
  const resolvedParcelId = rawParcelId ? normalizeParcelId(rawParcelId) : '';
  const resolvedSculptureId = isDeletedArtworkAction
    ? ''
    : String(result?.sculpture?.id || request?.sculptureId || '').trim();

  let landTitle = resolveLandDisplayName(
    { customName: request.parcelName || request.landDisplayName || '' },
    { defaultName: '' }
  );
  if (!landTitle && resolvedParcelId) {
    const info = await resolveParcelOwnerInfo(db, resolvedParcelId).catch(() => null);
    landTitle = info?.landTitle || '';
  }
  if (!landTitle) landTitle = 'Land';

  const isMint = action === 'create_sculpture' || action === 'publish_sculpture';
  const summaryTitle = String(
    request?.summaryTitle ||
      result?.sculpture?.title ||
      (action ? action.replace(/_/g, ' ') : 'Land Transaction')
  ).trim();
  const displaySummary = summaryTitle.includes('"') ? summaryTitle : `"${summaryTitle}"`;

  const parcelUrl = resolvedParcelId ? `?parcel=${encodeURIComponent(resolvedParcelId)}` : '';
  const sculptureUrl = resolvedSculptureId
    ? `?sculpture=${encodeURIComponent(resolvedSculptureId)}`
    : '';

  return createNotification(db, {
    userSub: cleanSub,
    category: 'land_activity',
    severity: 'success',
    title: isMint ? `✅ Approved & minted: ${summaryTitle}` : `✅ Approved: ${summaryTitle}`,
    message: isMint
      ? `${displaySummary} was approved and minted on "${landTitle}".`
      : `${displaySummary} was approved on "${landTitle}".`,
    parcelId: resolvedParcelId,
    sculptureId: resolvedSculptureId,
    actionType: resolvedParcelId ? 'open_land' : resolvedSculptureId ? 'open_sculpture' : '',
    actionLabel: resolvedParcelId ? 'Land' : resolvedSculptureId ? 'Art' : '',
    meta: {
      requestId: request.id,
      action,
      approvedAndMinted: true,
      isMint,
      landTitle,
      parcelId: resolvedParcelId,
      parcelUrl,
      sculptureId: resolvedSculptureId,
      sculptureUrl,
      txHash: String(request?.txHash || result?.mint?.txHash || '').trim()
    },
    dedupeKey: `sigreq_exec:${request.id}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Emits a confirmation notification when a Land parcel is freshly minted
 * (either from newly placed art/3D model turning into Land or direct Land minting),
 * letting the holder know they can update their Land's name anytime in Land Settings.
 */
export async function notifyLandMinted(
  db,
  { userSub, parcelId, landTitle = '', txHash = '', volume = null, source = '' }
) {
  const cleanSub = String(userSub || '').trim();
  const cleanParcel = parcelId ? normalizeParcelId(parcelId) : '';
  if (!cleanSub || !cleanParcel) return null;

  const safeTitle = resolveLandDisplayName(
    { customName: landTitle || '' },
    { defaultName: 'Land' }
  );
  const dims =
    volume &&
    Number.isFinite(Number(volume.widthMeters)) &&
    Number.isFinite(Number(volume.depthMeters)) &&
    Number.isFinite(Number(volume.heightMeters))
      ? ` (${Math.round(volume.widthMeters)}×${Math.round(volume.depthMeters)}×${Math.round(volume.heightMeters)}m)`
      : '';
  const parcelUrl = `?parcel=${encodeURIComponent(cleanParcel)}`;
  const isFromArt = source === 'mobile_ar' || source === 'art_publish' || source === 'sculpture';
  const message = isFromArt
    ? `Your artwork created new Land "${safeTitle}"${dims}! You can update your Land's name anytime in Land Settings.`
    : `"${safeTitle}"${dims} is now minted and live on the map. You can update your Land's name anytime in Land Settings.`;

  return createNotification(db, {
    userSub: cleanSub,
    category: 'land_activity',
    severity: 'success',
    title: `🏗️ Land minted: "${safeTitle}"`,
    message,
    parcelId: cleanParcel,
    actionType: 'open_land_manage',
    actionLabel: 'Rename',
    meta: {
      landMinted: true,
      canRenameLand: true,
      source: String(source || '').trim(),
      landTitle: safeTitle,
      parcelId: cleanParcel,
      parcelUrl,
      ...(volume &&
      Number.isFinite(Number(volume.widthMeters)) &&
      Number.isFinite(Number(volume.depthMeters)) &&
      Number.isFinite(Number(volume.heightMeters))
        ? {
            volume: {
              widthMeters: Number(volume.widthMeters),
              depthMeters: Number(volume.depthMeters),
              heightMeters: Number(volume.heightMeters)
            }
          }
        : {}),
      txHash: String(txHash || '').trim()
    },
    dedupeKey: `land_minted:${cleanParcel}:${cleanSub}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Emits Notification #1 the first time a user captures a photo in Camera Snapshot Mode
 * before opting in: clearly explains that snapshot photos may be publicly visible and
 * stored on a public ledger (IPFS & Robinhood Chain) and lets them sign terms inline.
 */
export async function notifySnapshotOptInRequired(
  db,
  {
    userSub,
    snapshot = null,
    termsVersion = '',
    termsTitle = 'Camera Snapshot Mode Terms',
    termsSummary = '',
    termsClauses = [],
    canonicalMessage = ''
  }
) {
  const cleanSub = String(userSub || '').trim();
  const snapshotId = String(snapshot?.id || '').trim();
  if (!cleanSub || !snapshotId) return null;

  const subjectLabel = snapshot?.modelName
    ? `"${snapshot.modelName}" at ${snapshot.landName || 'Land'}`
    : `"${snapshot?.landName || 'Land'}"`;

  return createNotification(db, {
    userSub: cleanSub,
    category: 'camera_snapshot',
    severity: 'action',
    title: '📸 Opt in to Camera Snapshot Mode',
    message: `Your snapshot of ${subjectLabel} is waiting! Camera Snapshot photos may be publicly visible and recorded on a public ledger (IPFS & Robinhood Chain NFTs, up to 10 auto-mints per account). Sign the terms below to opt in and unlock your screenshot.`,
    parcelId: snapshot?.parcelId || '',
    sculptureId: snapshot?.sculptureId || '',
    actionType: 'sign_snapshot_terms',
    actionLabel: 'Sign',
    meta: {
      isSnapshotOptIn: true,
      snapshotId,
      landName: snapshot?.landName || '',
      modelName: snapshot?.modelName || '',
      termsVersion: String(termsVersion || ''),
      termsTitle: String(termsTitle || 'Camera Snapshot Mode Terms'),
      termsSummary: String(termsSummary || ''),
      termsClauses: Array.isArray(termsClauses) ? termsClauses : [],
      canonicalMessage: String(canonicalMessage || '')
    },
    dedupeKey: `snap_optin:${snapshotId}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Emits Notification #2 once a Camera Snapshot has been finalized (either immediately
 * after signing opt-in terms or after subsequent 2-second stillness captures), opening
 * directly into the full-bleed snapshot viewer for Share, Download, or Delete.
 */
export async function notifySnapshotReady(db, { userSub, snapshot = null }) {
  const cleanSub = String(userSub || '').trim();
  const snapshotId = String(snapshot?.id || '').trim();
  if (!cleanSub || !snapshotId) return null;

  const subjectLabel = snapshot?.modelName
    ? `"${snapshot.modelName}"`
    : `"${snapshot?.landName || 'Land'}"`;
  const landSuffix =
    snapshot?.modelName && snapshot?.landName ? ` at ${snapshot.landName}` : '';
  const nftSuffix =
    snapshot?.nft?.autoMinted && snapshot?.nft?.tokenId
      ? ` · Minted as Camera Snapshot NFT #${snapshot.nft.tokenId}`
      : '';

  return createNotification(db, {
    userSub: cleanSub,
    category: 'camera_snapshot',
    severity: 'success',
    title: '📸 Your SPRAY.LAND screenshot is ready!',
    message: `Captured ${subjectLabel}${landSuffix}${nftSuffix}. Open to share, download, or manage it in your profile.`,
    parcelId: snapshot?.parcelId || '',
    sculptureId: snapshot?.sculptureId || '',
    actionType: 'open_snapshot',
    actionLabel: 'View',
    meta: {
      isSnapshotReady: true,
      snapshotId,
      imageUrl: snapshot?.imageUrl || '',
      thumbUrl: snapshot?.thumbUrl || '',
      landName: snapshot?.landName || '',
      modelName: snapshot?.modelName || '',
      tokenId: snapshot?.nft?.tokenId || '',
      autoMinted: Boolean(snapshot?.nft?.autoMinted),
      collectionName: snapshot?.nft?.collectionName || 'SPRAY.LAND Camera Snapshots'
    },
    dedupeKey: `snap_ready:${snapshotId}`,
    ignorePrefs: true
  }).catch(() => null);
}

/**
 * Checks a user's MCP pairing health and notifies them when an active pairing is expiring
 * within 2 hours or when their most recent pairing has expired and needs re-pairing.
 */
export async function syncPairingHealthNotifications(
  db,
  userSub = '',
  nowIso = new Date().toISOString()
) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { sentCount: 0 };
  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();

  const rows = await db
    .all(
      `SELECT code, status, agent_name, connected_at, expires_at
       FROM mcp_pairings
       WHERE owner_sub = ?
       ORDER BY created_at DESC
       LIMIT 6`,
      [cleanSub]
    )
    .catch(() => []);

  if (!rows || rows.length === 0) return { sentCount: 0 };

  let sentCount = 0;
  const activeConnected = rows.find(
    (r) => r.status === 'connected' && Date.parse(String(r.expires_at || '')) > nowMs
  );

  if (activeConnected) {
    const expMs = Date.parse(String(activeConnected.expires_at || ''));
    const diffMs = expMs - nowMs;
    if (Number.isFinite(diffMs) && diffMs > 0 && diffMs <= 2 * 60 * 60 * 1000) {
      const n = await notifyMcpRepairNeeded(db, {
        userSub: cleanSub,
        code: activeConnected.code,
        reason: 'expiring_soon',
        agentName: activeConnected.agent_name,
        expiresAt: activeConnected.expires_at,
        remainingMs: diffMs
      });
      if (n) sentCount += 1;
    }
    return { sentCount };
  }

  // No active connected pairing — if the latest pairing expired (and wasn't manually replaced by a valid pending one), notify user to re-pair
  const latest = rows[0];
  const latestExpMs = Date.parse(String(latest?.expires_at || ''));
  const latestExpired = Number.isFinite(latestExpMs) && latestExpMs <= nowMs;
  if (latest && latest.status !== 'disconnected' && latestExpired) {
    const n = await notifyMcpRepairNeeded(db, {
      userSub: cleanSub,
      code: latest.code,
      reason: 'expired',
      agentName: latest.agent_name,
      expiresAt: latest.expires_at
    });
    if (n) sentCount += 1;
  }

  return { sentCount };
}

/**
 * Marks a pending land-approval notification (`sigreq:<requestId>`) as read when the
 * underlying request is rejected, expired, or otherwise resolved so it never lingers in unread counts.
 */
export async function markPendingApprovalNotificationRead(db, { userSub = '', requestId = '' } = {}) {
  const cleanReqId = String(requestId || '').trim();
  if (!cleanReqId) return;
  const now = new Date().toISOString();
  const dedupeKey = `sigreq:${cleanReqId}`;
  const cleanSub = String(userSub || '').trim();
  if (cleanSub) {
    await db
      .run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE user_sub = ? AND dedupe_key = ? AND (read_at IS NULL OR read_at = '')`,
        [now, cleanSub, dedupeKey]
      )
      .catch(() => {});
  } else {
    await db
      .run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE dedupe_key = ? AND (read_at IS NULL OR read_at = '')`,
        [now, dedupeKey]
      )
      .catch(() => {});
  }
}

/**
 * Auto-marks stale unread actionable notifications whose underlying pending request or
 * governance proposal is already approved, rejected, expired, or removed so `unreadCount`
 * and inbox queries strictly reflect truly live/new alerts.
 */
export async function reconcileStaleUnreadNotifications(db, userSub, nowMs = Date.now()) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return 0;
  const nowIso = new Date(nowMs).toISOString();
  const staleIds = [];

  // 1) Stale pending land signature approval alerts
  const unreadApprovalRows = await db
    .all(
      `SELECT id, dedupe_key, meta_json
       FROM user_notifications
       WHERE user_sub = ?
         AND action_type = 'open_land_approval'
         AND (read_at IS NULL OR read_at = '')`,
      [cleanSub]
    )
    .catch(() => []);
  if (Array.isArray(unreadApprovalRows) && unreadApprovalRows.length > 0) {
    const reqPairs = [];
    const reqIdSet = new Set();
    for (const row of unreadApprovalRows) {
      const meta = parseJsonSafe(row.meta_json, {});
      const dk = String(row.dedupe_key || '').trim();
      const fromDedupe = dk.startsWith('sigreq:') ? dk.slice('sigreq:'.length).trim() : '';
      const reqId = String(meta?.requestId || fromDedupe || '').trim();
      if (reqId) {
        reqPairs.push({ notifId: row.id, reqId });
        reqIdSet.add(reqId);
      }
    }
    if (reqIdSet.size > 0) {
      const idsArr = Array.from(reqIdSet);
      const reqById = new Map();
      let queryFailed = false;
      for (let i = 0; i < idsArr.length; i += 40) {
        const chunk = idsArr.slice(i, i + 40);
        const placeholders = chunk.map(() => '?').join(', ');
        const liveRows = await db
          .all(
            `SELECT sr.id, sr.action, sr.status, sr.expires_at, sr.sculpture_id, sr.parcel_id,
                    s.id AS live_sculpture_id, s.hidden AS sculpture_hidden,
                    lp.parcel_id AS live_parcel_id,
                    CASE
                      WHEN sr.action = 'erase_land' AND lp.parcel_id IS NULL THEN (
                        SELECT COUNT(*) FROM sculptures sx
                        WHERE sx.parcel_id = sr.parcel_id AND sx.hidden = 1
                      )
                      ELSE 0
                    END AS hidden_parcel_sculptures
             FROM land_signature_requests sr
             LEFT JOIN sculptures s ON s.id = sr.sculpture_id
             LEFT JOIN land_parcels lp ON lp.parcel_id = sr.parcel_id
             WHERE sr.id IN (${placeholders})`,
            chunk
          )
          .catch(async () =>
            db
              .all(
                `SELECT id, action, status, expires_at, sculpture_id, parcel_id
                 FROM land_signature_requests WHERE id IN (${placeholders})`,
                chunk
              )
              .catch(() => null)
          );
        if (!Array.isArray(liveRows)) {
          queryFailed = true;
          break;
        }
        for (const r of liveRows) {
          reqById.set(String(r.id), r);
        }
      }
      if (!queryFailed) {
        for (const pair of reqPairs) {
          const req = reqById.get(pair.reqId);
          const expMs = req?.expires_at ? Date.parse(String(req.expires_at)) : NaN;
          const isExpired = Number.isFinite(expMs) && expMs < nowMs;
          const hasJoinCols = req && Object.prototype.hasOwnProperty.call(req, 'sculpture_hidden');
          const isOrphanedDelete = Boolean(
            hasJoinCols &&
              req.action === 'delete_sculpture' &&
              req.sculpture_id &&
              req.live_sculpture_id &&
              Number(req.sculpture_hidden || 0) === 1
          );
          const isOrphanedErase = Boolean(
            hasJoinCols &&
              req.action === 'erase_land' &&
              req.parcel_id &&
              !req.live_parcel_id &&
              Number(req.hidden_parcel_sculptures || 0) > 0
          );
          if (!req || req.status !== 'pending' || isExpired || isOrphanedDelete || isOrphanedErase) {
            staleIds.push(pair.notifId);
          }
        }
      }
    }
  }

  // 2) Stale pending governance proposal alerts (leave non-pending outcome alerts intact)
  const unreadGovRows = await db
    .all(
      `SELECT id, meta_json
       FROM user_notifications
       WHERE user_sub = ?
         AND action_type = 'open_governance_proposal'
         AND (read_at IS NULL OR read_at = '')`,
      [cleanSub]
    )
    .catch(() => []);
  if (Array.isArray(unreadGovRows) && unreadGovRows.length > 0) {
    const propPairs = [];
    const propIdSet = new Set();
    for (const row of unreadGovRows) {
      const meta = parseJsonSafe(row.meta_json, {});
      const status = String(meta?.status || '').trim().toLowerCase();
      if (status && status !== 'pending') continue;
      const propId = String(meta?.proposalId || '').trim();
      if (propId) {
        propPairs.push({ notifId: row.id, propId });
        propIdSet.add(propId);
      }
    }
    if (propIdSet.size > 0) {
      const idsArr = Array.from(propIdSet);
      const propById = new Map();
      let queryFailed = false;
      for (let i = 0; i < idsArr.length; i += 40) {
        const chunk = idsArr.slice(i, i + 40);
        const placeholders = chunk.map(() => '?').join(', ');
        const liveProps = await db
          .all(
            `SELECT id, status, expires_at FROM proposal_queues WHERE id IN (${placeholders})`,
            chunk
          )
          .catch(() => null);
        if (!Array.isArray(liveProps)) {
          queryFailed = true;
          break;
        }
        for (const r of liveProps) {
          propById.set(String(r.id), r);
        }
      }
      if (!queryFailed) {
        for (const pair of propPairs) {
          const prop = propById.get(pair.propId);
          const expMs = prop?.expires_at ? Date.parse(String(prop.expires_at)) : NaN;
          const isExpired = Number.isFinite(expMs) && expMs < nowMs;
          if (!prop || prop.status !== 'pending' || isExpired) {
            staleIds.push(pair.notifId);
          }
        }
      }
    }
  }

  if (staleIds.length > 0) {
    const uniqueStale = Array.from(new Set(staleIds));
    for (let i = 0; i < uniqueStale.length; i += 40) {
      const chunk = uniqueStale.slice(i, i + 40);
      const placeholders = chunk.map(() => '?').join(', ');
      await db
        .run(
          `UPDATE user_notifications
           SET read_at = ?
           WHERE user_sub = ? AND id IN (${placeholders}) AND (read_at IS NULL OR read_at = '')`,
          [nowIso, cleanSub, ...chunk]
        )
        .catch(() => {});
    }
    return uniqueStale.length;
  }
  return 0;
}

const VALID_HISTORY_CATEGORIES = new Set([
  'sculpture_on_land',
  'mint_slots_unlocked',
  'mint_limit_reached',
  'land_expiring',
  'land_activity',
  'governance_proposals'
]);

function escapeSqlLikePattern(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export async function listUserNotifications(
  db,
  userSub,
  {
    limit = 40,
    offset = 0,
    includeMintStatus = true,
    unreadOnly = false,
    status = '',
    category = '',
    search = '',
    history = false
  } = {}
) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) {
    const defaultPrefs = {
      ...DEFAULT_NOTIFICATION_PREFS,
      responded_count: 0,
      browser_push_prompt_status: '',
      browser_push_prompted_at: ''
    };
    return {
      notifications: [],
      unreadCount: 0,
      readCount: 0,
      totalCount: 0,
      hasMore: false,
      nextOffset: 0,
      preferences: defaultPrefs,
      pushPrompt: buildPushPromptSummary(),
      mintStatus: includeMintStatus && !history ? await getUserMintCapacityStatus(db, '') : null
    };
  }

  if (!history) {
    await syncExpiringLandNotifications(db, cleanSub);
    await syncPairingHealthNotifications(db, cleanSub);
    await reconcileStaleUnreadNotifications(db, cleanSub);
  }

  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 40));
  const safeOffset = Math.max(0, Math.min(5000, Math.floor(Number(offset) || 0)));
  const cleanStatus = unreadOnly
    ? 'unread'
    : String(status || '').trim().toLowerCase();
  const cleanCategory = String(category || '').trim().toLowerCase();
  const cleanSearch = String(search || '').trim().slice(0, 120);

  const whereParts = ['user_sub = ?'];
  const params = [cleanSub];

  if (cleanStatus === 'unread') {
    whereParts.push("(read_at IS NULL OR read_at = '')");
  } else if (cleanStatus === 'read') {
    whereParts.push("(read_at IS NOT NULL AND read_at != '')");
  }

  if (cleanCategory && cleanCategory !== 'all') {
    if (cleanCategory === 'slots') {
      whereParts.push("category IN ('mint_slots_unlocked', 'mint_limit_reached')");
    } else if (cleanCategory === 'approvals') {
      whereParts.push(
        "(action_type IN ('open_land_approval', 'open_governance_proposal') OR dedupe_key LIKE 'sigreq%')"
      );
    } else if (cleanCategory === 'dao') {
      whereParts.push(
        "(category = 'governance_proposals' OR action_type LIKE 'dao%' OR dedupe_key LIKE 'dao%')"
      );
    } else if (VALID_HISTORY_CATEGORIES.has(cleanCategory)) {
      whereParts.push('category = ?');
      params.push(cleanCategory);
    }
  }

  if (cleanSearch) {
    const likeParam = `%${escapeSqlLikePattern(cleanSearch.toLowerCase())}%`;
    whereParts.push(
      `(LOWER(COALESCE(title, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(message, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(parcel_id, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sculpture_id, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(meta_json, '')) LIKE ? ESCAPE '\\')`
    );
    params.push(likeParam, likeParam, likeParam, likeParam, likeParam);
  }

  const whereSql = whereParts.join(' AND ');
  const rows = await db
    .all(
      `SELECT * FROM user_notifications
       WHERE ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...params, safeLimit + 1, safeOffset]
    )
    .catch(() => []);

  const safeRows = Array.isArray(rows) ? rows : [];
  const hasMore = safeRows.length > safeLimit;
  const pageRows = hasMore ? safeRows.slice(0, safeLimit) : safeRows;

  const countRow = await db
    .get(
      `SELECT
         COALESCE(SUM(CASE WHEN read_at IS NULL OR read_at = '' THEN 1 ELSE 0 END), 0) AS unread_cnt,
         COALESCE(SUM(CASE WHEN read_at IS NOT NULL AND read_at != '' THEN 1 ELSE 0 END), 0) AS read_cnt,
         COUNT(*) AS total_cnt
       FROM user_notifications
       WHERE user_sub = ?`,
      [cleanSub]
    )
    .catch(() => ({ unread_cnt: 0, read_cnt: 0, total_cnt: 0 }));

  const unreadCount = Number(countRow?.unread_cnt || 0);
  const readCount = Number(countRow?.read_cnt || 0);
  const totalCount = Number(countRow?.total_cnt || 0);

  if (history) {
    return {
      notifications: pageRows.map(serializeNotificationRow),
      unreadCount,
      readCount,
      totalCount,
      hasMore,
      nextOffset: safeOffset + pageRows.length
    };
  }

  const preferences = await getNotificationPreferences(db, cleanSub);
  const subCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM user_push_subscriptions WHERE user_sub = ?', [cleanSub])
    .catch(() => ({ cnt: 0 }));
  const pushPrompt = buildPushPromptSummary({
    respondedCount: preferences.responded_count,
    promptStatus: preferences.browser_push_prompt_status,
    browserPushEnabled: preferences.browser_push_enabled,
    subscriptionCount: Number(subCountRow?.cnt || 0)
  });
  const mintStatus = includeMintStatus ? await getUserMintCapacityStatus(db, cleanSub) : null;

  return {
    notifications: pageRows.map(serializeNotificationRow),
    unreadCount,
    readCount,
    totalCount,
    hasMore,
    nextOffset: safeOffset + pageRows.length,
    preferences,
    pushPrompt,
    mintStatus
  };
}

export async function markNotificationsRead(db, userSub, { ids = null, markAll = false } = {}) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { updated: 0, unreadCount: 0 };
  const now = new Date().toISOString();
  if (markAll || !Array.isArray(ids) || ids.length === 0) {
    await db.run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE user_sub = ? AND (read_at IS NULL OR read_at = '')`,
      [now, cleanSub]
    );
  } else {
    const cleanIds = ids.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 50);
    for (const id of cleanIds) {
      await db.run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE id = ? AND user_sub = ? AND (read_at IS NULL OR read_at = '')`,
        [now, id, cleanSub]
      );
    }
  }
  const unreadRow = await db
    .get(
      `SELECT COUNT(*) AS cnt FROM user_notifications
       WHERE user_sub = ? AND (read_at IS NULL OR read_at = '')`,
      [cleanSub]
    )
    .catch(() => ({ cnt: 0 }));
  return { unreadCount: Number(unreadRow?.cnt || 0) };
}

export async function deleteNotification(db, userSub, notificationId) {
  const cleanSub = String(userSub || '').trim();
  const cleanId = String(notificationId || '').trim();
  if (!cleanSub || !cleanId) return { deleted: false };
  await db.run('DELETE FROM user_notifications WHERE id = ? AND user_sub = ?', [cleanId, cleanSub]);
  return { deleted: true };
}

export async function clearUserNotifications(db, userSub, { scope = 'all' } = {}) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { cleared: false, unreadCount: 0 };
  if (scope === 'read') {
    await db.run(
      `DELETE FROM user_notifications
       WHERE user_sub = ? AND read_at IS NOT NULL AND read_at != ''`,
      [cleanSub]
    );
  } else {
    await db.run('DELETE FROM user_notifications WHERE user_sub = ?', [cleanSub]);
  }
  const unreadRow = await db
    .get(
      `SELECT COUNT(*) AS cnt FROM user_notifications
       WHERE user_sub = ? AND (read_at IS NULL OR read_at = '')`,
      [cleanSub]
    )
    .catch(() => ({ cnt: 0 }));
  return { cleared: true, unreadCount: Number(unreadRow?.cnt || 0) };
}

/**
 * Resolves the primary human/agent owner of a parcel and its friendly title.
 */
async function resolveParcelOwnerInfo(db, parcelId) {
  const cleanParcel = normalizeParcelId(parcelId);
  const [deed, steward, parcel, curation] = await Promise.all([
    db
      .get('SELECT owner_sub FROM land_deed_nfts WHERE parcel_id = ?', [cleanParcel])
      .catch(() => null),
    db
      .get('SELECT steward_sub, steward_type, steward_name, status FROM land_steward_state WHERE parcel_id = ?', [
        cleanParcel
      ])
      .catch(() => null),
    db
      .get('SELECT first_claimant_sub, sculpture_count FROM land_parcels WHERE parcel_id = ?', [cleanParcel])
      .catch(() => null),
    db
      .get('SELECT owner_sub, custom_name FROM parcel_curations WHERE parcel_id = ?', [cleanParcel])
      .catch(() => null)
  ]);

  const ownerSub =
    deed?.owner_sub || steward?.steward_sub || curation?.owner_sub || parcel?.first_claimant_sub || '';
  const firstSc = !curation?.custom_name
    ? await db
        .get(
          'SELECT title, place_name FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
          [cleanParcel]
        )
        .catch(() => null)
    : null;
  const landTitle = resolveLandDisplayName({
    customName: curation?.custom_name || '',
    firstSculptureTitle: firstSc?.title || '',
    placeName: firstSc?.place_name || ''
  });
  return {
    parcelId: cleanParcel,
    ownerSub,
    stewardType: steward?.steward_type || (ownerSub.startsWith('agent:') ? 'agent' : 'human'),
    landTitle
  };
}

/**
 * Resolves all unique owners & contributors for a parcel (deduped) so every stakeholder
 * who owns or has contributed to the land is notified when new art is minted there.
 */
async function resolveParcelStakeholders(db, parcelId, primaryOwnerSub = '') {
  const cleanParcel = normalizeParcelId(parcelId);
  const rolesBySub = new Map();

  const register = (sub, role) => {
    const clean = String(sub || '').trim();
    if (!clean) return;
    if (!rolesBySub.has(clean) || role === 'owner') {
      rolesBySub.set(clean, role);
    }
  };

  register(primaryOwnerSub, 'owner');

  const [deedRow, parcelRow, curationRow, stewardRow, explicitContribs, sculptureAuthors, questArtists] =
    await Promise.all([
      db
        .get('SELECT owner_sub FROM land_deed_nfts WHERE parcel_id = ?', [cleanParcel])
        .catch(() => null),
      db
        .get('SELECT first_claimant_sub FROM land_parcels WHERE parcel_id = ?', [cleanParcel])
        .catch(() => null),
      db
        .get('SELECT owner_sub FROM parcel_curations WHERE parcel_id = ?', [cleanParcel])
        .catch(() => null),
      db
        .get('SELECT steward_sub, first_human_sub FROM land_steward_state WHERE parcel_id = ?', [
          cleanParcel
        ])
        .catch(() => null),
      db
        .all(
          'SELECT DISTINCT contributor_sub AS sub FROM land_contributors WHERE parcel_id = ?',
          [cleanParcel]
        )
        .catch(() => []),
      db
        .all(
          'SELECT DISTINCT creator_sub AS sub FROM sculptures WHERE parcel_id = ? AND hidden = 0',
          [cleanParcel]
        )
        .catch(() => []),
      db
        .all(
          'SELECT DISTINCT artist_sub AS sub FROM land_quest_completions WHERE parcel_id = ?',
          [cleanParcel]
        )
        .catch(() => [])
    ]);

  register(deedRow?.owner_sub, 'owner');
  register(stewardRow?.steward_sub, 'owner');
  register(curationRow?.owner_sub, 'owner');
  register(parcelRow?.first_claimant_sub, 'owner');
  register(stewardRow?.first_human_sub, 'contributor');

  for (const row of explicitContribs || []) register(row?.sub, 'contributor');
  for (const row of sculptureAuthors || []) register(row?.sub, 'contributor');
  for (const row of questArtists || []) register(row?.sub, 'contributor');

  return Array.from(rolesBySub.entries()).map(([userSub, role]) => ({ userSub, role }));
}

/**
 * Emits notifications after a sculpture is published on a parcel:
 *  1) Alerts the land owner AND every user who has contributed to that land (`sculpture_on_land`)
 *     with direct links to the newly minted artwork.
 *  2) Alerts the land owner if a dormant land was awakened permanently (`mint_slots_unlocked`).
 *  3) Alerts a human land owner when placing the first sculpture on an unbuilt land frees up
 *     a Desktop starter mint slot (`mint_slots_unlocked`)!
 */
export async function notifyAfterSculpturePublished(
  db,
  {
    parcelId,
    sculptureId,
    sculptureTitle = 'Untitled Sculpture',
    creatorSub = '',
    creatorName = 'A creator',
    awakenedParcel = false,
    wasPreviouslyEmpty = false
  }
) {
  const info = await resolveParcelOwnerInfo(db, parcelId);
  const created = [];

  const cleanCreatorSub = String(creatorSub || '').trim();
  const cleanSculptureId = String(sculptureId || '').trim();
  const safeCreatorName = String(creatorName || 'A creator').trim();
  const safeScTitle = String(sculptureTitle || 'Untitled Sculpture').trim();
  const sculptureUrl = cleanSculptureId
    ? `?sculpture=${encodeURIComponent(cleanSculptureId)}`
    : '';
  const parcelUrl = info.parcelId ? `?parcel=${encodeURIComponent(info.parcelId)}` : '';

  // 1) Notify land owner(s) + every contributor on this parcel with direct links to the new art
  const stakeholders = await resolveParcelStakeholders(db, info.parcelId, info.ownerSub);
  for (const recipient of stakeholders) {
    if (!recipient.userSub) continue;
    if (cleanCreatorSub && recipient.userSub === cleanCreatorSub) continue;
    const isOwner = recipient.role === 'owner';
    const n = await createNotification(db, {
      userSub: recipient.userSub,
      category: 'sculpture_on_land',
      severity: 'info',
      title: `🎨 New art "${safeScTitle}" on "${info.landTitle}"`,
      message: isOwner
        ? `${safeCreatorName} minted "${safeScTitle}" on your Land "${info.landTitle}".`
        : `${safeCreatorName} minted "${safeScTitle}" on "${info.landTitle}", a Land you contributed to.`,
      parcelId: info.parcelId,
      sculptureId: cleanSculptureId,
      actionType: cleanSculptureId ? 'open_sculpture' : 'open_land',
      actionLabel: cleanSculptureId ? 'Art' : 'Inspect',
      meta: {
        creatorName: safeCreatorName,
        sculptureTitle: safeScTitle,
        landTitle: info.landTitle,
        sculptureId: cleanSculptureId,
        parcelId: info.parcelId,
        sculptureUrl,
        parcelUrl,
        recipientRole: recipient.role
      },
      dedupeKey: cleanSculptureId ? `art:${cleanSculptureId}:${recipient.userSub}` : ''
    }).catch(() => null);
    if (n) created.push(n);
  }

  if (!info.ownerSub) return created;

  // 2) Dormant land awakened by an in-person human
  if (awakenedParcel && info.ownerSub) {
    const n = await createNotification(db, {
      userSub: info.ownerSub,
      category: 'mint_slots_unlocked',
      severity: 'success',
      title: `✨ "${info.landTitle}" awakened & permanently owned!`,
      message: `"${safeScTitle}" awakened "${info.landTitle}", cleared its expiry timer (now permanently owned), and unlocked +${STEWARD_DEFAULTS.slotsPerAwakenedLand} steward slots.`,
      parcelId: info.parcelId,
      sculptureId: cleanSculptureId,
      actionType: cleanSculptureId ? 'open_sculpture' : 'open_land',
      actionLabel: cleanSculptureId ? 'Art' : 'Land',
      meta: {
        awakenedParcel: true,
        landTitle: info.landTitle,
        sculptureId: cleanSculptureId,
        sculptureUrl,
        parcelUrl
      }
    }).catch(() => null);
    if (n) created.push(n);
  }

  // 3) Human owner just populated a previously unbuilt starter Desktop land -> freed a mint slot!
  if (wasPreviouslyEmpty && info.stewardType === 'human' && !info.ownerSub.startsWith('agent:')) {
    const capacity = await getUserMintCapacityStatus(db, info.ownerSub);
    if (capacity.canMintDesktop) {
      const n = await createNotification(db, {
        userSub: info.ownerSub,
        category: 'mint_slots_unlocked',
        severity: 'success',
        title: `🎉 You can mint more land! (${capacity.remainingSlots}/${capacity.maxSlots} slots open)`,
        message: `"${safeScTitle}" activated "${info.landTitle}". You now have ${capacity.remainingSlots} open Desktop starter land slot${capacity.remainingSlots === 1 ? '' : 's'} ready to mint.`,
        parcelId: info.parcelId,
        sculptureId: cleanSculptureId,
        actionType: 'open_mint',
        actionLabel: 'Mint',
        meta: {
          remainingSlots: capacity.remainingSlots,
          usedSlots: capacity.usedSlots,
          maxSlots: capacity.maxSlots,
          landTitle: info.landTitle,
          sculptureUrl,
          parcelUrl
        }
      }).catch(() => null);
      if (n) created.push(n);
    }
  }

  // 4) Non-blocking DAO eligibility threshold check when a human publishes art onto a Land
  if (info.parcelId && info.ownerSub && !info.ownerSub.startsWith('agent:')) {
    await import('./daoService.mjs')
      .then((mod) => mod.syncLandDaoEligibilityNotification?.(db, { parcelId: info.parcelId }))
      .catch(() => null);
  }

  return created;
}

async function resolveNotificationActorHandle(db, { actorSub = '', actorName = '' } = {}) {
  const cleanSub = String(actorSub || '').trim();
  const rawName = String(actorName || '').trim();
  const safeFallbackName = rawName && !/@.+\./.test(rawName) ? rawName : '';
  if (cleanSub && db?.get) {
    const row = await db
      .get('SELECT username, user_number FROM users WHERE id = ? LIMIT 1', [cleanSub])
      .catch(() => null);
    const uname = String(row?.username || '').trim().replace(/^@+/, '');
    if (uname) return `@${uname}`;
    const num = Number(row?.user_number || 0);
    if (Number.isFinite(num) && num > 0) return `#${String(Math.floor(num)).padStart(4, '0')}`;
  }
  return safeFallbackName || 'Someone';
}

/**
 * Notifies the land owner (and sculpture creator if different) when another user updates
 * or moves an artwork on their Land. Cooldown-deduped so rapid edits don't spam.
 */
export async function notifyLandArtworkUpdated(
  db,
  {
    parcelId = '',
    sculptureId = '',
    sculptureTitle = 'Artwork',
    editorSub = '',
    editorName = '',
    sculptureCreatorSub = '',
    movedFromParcelId = '',
    nowMs = Date.now()
  } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanSculptureId = String(sculptureId || '').trim();
  const cleanEditorSub = String(editorSub || '').trim();
  if (!cleanParcel || !cleanEditorSub) return [];

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  const actor = await resolveNotificationActorHandle(db, {
    actorSub: cleanEditorSub,
    actorName: editorName
  });
  const safeTitle = String(sculptureTitle || 'Artwork').trim() || 'Artwork';
  const movedIn = Boolean(
    movedFromParcelId && normalizeParcelId(movedFromParcelId) !== cleanParcel
  );
  const bucket = Math.floor(Number(nowMs || Date.now()) / (3 * 60 * 1000));

  const recipients = new Map();
  if (info.ownerSub && info.ownerSub !== cleanEditorSub) {
    recipients.set(info.ownerSub, 'owner');
  }
  const cleanCreator = String(sculptureCreatorSub || '').trim();
  if (cleanCreator && cleanCreator !== cleanEditorSub && !recipients.has(cleanCreator)) {
    recipients.set(cleanCreator, 'creator');
  }

  const created = [];
  for (const [targetSub, role] of recipients.entries()) {
    const title = movedIn
      ? `🎨 "${safeTitle}" moved onto "${info.landTitle}"`
      : `✏️ "${safeTitle}" updated on "${info.landTitle}"`;
    const message = movedIn
      ? `${actor} moved "${safeTitle}" onto your Land "${info.landTitle}".`
      : role === 'owner'
      ? `${actor} updated "${safeTitle}" on your Land "${info.landTitle}".`
      : `${actor} updated your artwork "${safeTitle}" on "${info.landTitle}".`;
    const n = await createNotification(db, {
      userSub: targetSub,
      category: movedIn ? 'sculpture_on_land' : 'land_activity',
      severity: 'info',
      title,
      message,
      parcelId: info.parcelId,
      sculptureId: cleanSculptureId,
      actionType: cleanSculptureId ? 'open_sculpture' : 'open_land',
      actionLabel: cleanSculptureId ? 'Art' : 'Open Land',
      meta: {
        eventType: movedIn ? 'artwork_moved_onto_land' : 'artwork_updated',
        parcelId: info.parcelId,
        sculptureId: cleanSculptureId,
        sculptureTitle: safeTitle,
        landTitle: info.landTitle,
        actorSub: cleanEditorSub,
        actorHandle: actor
      },
      dedupeKey: movedIn
        ? `art-move:${cleanSculptureId}:${info.parcelId}:${targetSub}`
        : `art-upd:${cleanSculptureId}:${cleanEditorSub}:${targetSub}:${bucket}`
    }).catch(() => null);
    if (n) created.push(n);
  }
  return created;
}

/**
 * Notifies the land owner when another user posts an encrypted message in Land Chat.
 * Strictly zero-plaintext — never reads or embeds message content.
 */
export async function notifyLandChatMessage(
  db,
  { parcelId = '', sculptureId = '', senderSub = '', senderName = '', nowMs = Date.now() } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanSender = String(senderSub || '').trim();
  if (!cleanParcel || !cleanSender) return null;

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  if (!info.ownerSub || info.ownerSub === cleanSender) return null;

  const actor = await resolveNotificationActorHandle(db, {
    actorSub: cleanSender,
    actorName: senderName
  });
  const bucket = Math.floor(Number(nowMs || Date.now()) / (5 * 60 * 1000));
  return createNotification(db, {
    userSub: info.ownerSub,
    category: 'land_activity',
    severity: 'info',
    title: `💬 New Land Chat message on "${info.landTitle}"`,
    message: `${actor} posted in Land Chat on your Land "${info.landTitle}".`,
    parcelId: info.parcelId,
    sculptureId: String(sculptureId || '').trim(),
    actionType: 'open_land',
    actionLabel: 'Open Land',
    meta: {
      eventType: 'land_chat_message',
      parcelId: info.parcelId,
      landTitle: info.landTitle,
      actorSub: cleanSender,
      actorHandle: actor
    },
    dedupeKey: `land-chat:${info.parcelId}:${cleanSender}:${bucket}`
  }).catch(() => null);
}

/**
 * Notifies the land owner when another user fires or unlocks an Interactive Trigger on their Land.
 */
export async function notifyLandTriggerFired(
  db,
  {
    parcelId = '',
    triggerId = '',
    triggerName = '',
    triggerType = '',
    isHidden = false,
    actorSub = '',
    actorName = '',
    nowMs = Date.now()
  } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanActor = String(actorSub || '').trim();
  if (!cleanParcel) return null;

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  if (!info.ownerSub || (cleanActor && info.ownerSub === cleanActor)) return null;

  const actor = cleanActor
    ? await resolveNotificationActorHandle(db, { actorSub: cleanActor, actorName })
    : String(actorName || '').trim() || 'A visitor';
  const safeTrig = String(triggerName || triggerType || 'Trigger').trim() || 'Trigger';
  const verb = isHidden ? 'unlocked' : 'triggered';
  const bucket = Math.floor(Number(nowMs || Date.now()) / (10 * 60 * 1000));
  return createNotification(db, {
    userSub: info.ownerSub,
    category: 'land_activity',
    severity: 'info',
    title: `${isHidden ? '🔓' : '⚡'} "${safeTrig}" ${verb} on "${info.landTitle}"`,
    message: `${actor} ${verb} "${safeTrig}" on your Land "${info.landTitle}".`,
    parcelId: info.parcelId,
    actionType: 'open_land',
    actionLabel: 'Inspect',
    meta: {
      eventType: isHidden ? 'trigger_unlocked' : 'trigger_fired',
      parcelId: info.parcelId,
      triggerId: String(triggerId || '').trim(),
      triggerName: safeTrig,
      triggerType: String(triggerType || '').trim(),
      landTitle: info.landTitle,
      actorSub: cleanActor,
      actorHandle: actor
    },
    dedupeKey: `trig:${String(triggerId || cleanParcel)}:${cleanActor || 'anon'}:${bucket}`
  }).catch(() => null);
}

/**
 * Notifies the land owner when another user stars / bookmarks their Land.
 */
export async function notifyLandStarred(
  db,
  { parcelId = '', actorSub = '', actorName = '' } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanActor = String(actorSub || '').trim();
  if (!cleanParcel || !cleanActor) return null;

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  if (!info.ownerSub || info.ownerSub === cleanActor) return null;

  const actor = await resolveNotificationActorHandle(db, {
    actorSub: cleanActor,
    actorName
  });
  return createNotification(db, {
    userSub: info.ownerSub,
    category: 'land_activity',
    severity: 'info',
    title: `⭐ ${actor} starred "${info.landTitle}"`,
    message: `${actor} bookmarked your Land "${info.landTitle}" to their Starred Lands.`,
    parcelId: info.parcelId,
    actionType: 'open_land',
    actionLabel: 'Open Land',
    meta: {
      eventType: 'land_starred',
      parcelId: info.parcelId,
      landTitle: info.landTitle,
      actorSub: cleanActor,
      actorHandle: actor
    },
    dedupeKey: `land-star:${info.parcelId}:${cleanActor}`
  }).catch(() => null);
}

/**
 * Notifies the land owner when another user captures a Camera Snapshot on their Land.
 */
export async function notifyLandSnapshotCaptured(
  db,
  { parcelId = '', sculptureId = '', snapshotId = '', actorSub = '', actorName = '', nowMs = Date.now() } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanActor = String(actorSub || '').trim();
  if (!cleanParcel || !cleanActor) return null;

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  if (!info.ownerSub || info.ownerSub === cleanActor) return null;

  const actor = await resolveNotificationActorHandle(db, {
    actorSub: cleanActor,
    actorName
  });
  const bucket = Math.floor(Number(nowMs || Date.now()) / (10 * 60 * 1000));
  return createNotification(db, {
    userSub: info.ownerSub,
    category: 'land_activity',
    severity: 'info',
    title: `📸 ${actor} snapped "${info.landTitle}"`,
    message: `${actor} captured a live snapshot at your Land "${info.landTitle}".`,
    parcelId: info.parcelId,
    sculptureId: String(sculptureId || '').trim(),
    actionType: 'open_land',
    actionLabel: 'Open Land',
    meta: {
      eventType: 'land_snapshot',
      parcelId: info.parcelId,
      snapshotId: String(snapshotId || '').trim(),
      landTitle: info.landTitle,
      actorSub: cleanActor,
      actorHandle: actor
    },
    dedupeKey: snapshotId
      ? `land-snap:${String(snapshotId).trim()}`
      : `land-snap:${info.parcelId}:${cleanActor}:${bucket}`
  }).catch(() => null);
}

/**
 * Notifies the land owner when another signed-in user visits / checks in to their Land IRL.
 * Deduped to at most once per visitor per UTC day.
 */
export async function notifyLandInPersonVisit(
  db,
  { parcelId = '', visitorSub = '', visitorName = '', nowMs = Date.now() } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  const cleanVisitor = String(visitorSub || '').trim();
  if (!cleanParcel || !cleanVisitor) return null;

  const info = await resolveParcelOwnerInfo(db, cleanParcel);
  if (!info.ownerSub || info.ownerSub === cleanVisitor) return null;

  const actor = await resolveNotificationActorHandle(db, {
    actorSub: cleanVisitor,
    actorName: visitorName
  });
  const utcDay = new Date(Number(nowMs || Date.now())).toISOString().slice(0, 10);
  return createNotification(db, {
    userSub: info.ownerSub,
    category: 'land_activity',
    severity: 'info',
    title: `📍 ${actor} visited "${info.landTitle}" IRL`,
    message: `${actor} checked in on site at your Land "${info.landTitle}".`,
    parcelId: info.parcelId,
    actionType: 'open_land',
    actionLabel: 'Open Land',
    meta: {
      eventType: 'land_irl_visit',
      parcelId: info.parcelId,
      landTitle: info.landTitle,
      actorSub: cleanVisitor,
      actorHandle: actor
    },
    dedupeKey: `land-irl:${info.parcelId}:${cleanVisitor}:${utcDay}`
  }).catch(() => null);
}

/**
 * Emits an actionable notification when a human hits the free Desktop unbuilt land cap.
 */
export async function notifyFreeLimitReached(
  db,
  { userSub, usedSlots, maxSlots, unbuiltParcels = [] }
) {
  const names = unbuiltParcels
    .map((p) => resolveLandDisplayName(p))
    .filter(Boolean)
    .slice(0, 3);
  const landListText = names.length > 0 ? ` (${names.join(', ')})` : '';
  return createNotification(db, {
    userSub,
    category: 'mint_limit_reached',
    severity: 'action',
    title: `🛑 ${usedSlots}/${maxSlots} free Desktop lands used — here's how to unlock more`,
    message: `Build or publish a sculpture on one of your ${usedSlots} unbuilt lands${landListText} to unlock another Desktop mint slot. Or grab your phone and sculpt in person with Mobile AR right now to claim new land immediately!`,
    actionType: 'open_pair_mobile',
    actionLabel: 'Pair',
    meta: { usedSlots, maxSlots, unbuiltParcels, canClaimInPersonMobile: true },
    dedupeKey: `mint_limit:${usedSlots}:${names.join('|')}`
  }).catch(() => null);
}

/**
 * Emits a notification when a sculpture on a user's land sells on the marketplace.
 */
export async function notifyLandMarketplaceSale(
  db,
  { parcelId, sculptureId, sculptureTitle = 'Sculpture', buyerName = 'A collector', sellerSub = '', stewardSub = '', priceEth = 0 }
) {
  const info = await resolveParcelOwnerInfo(db, parcelId);
  const targetSub = stewardSub || info.ownerSub;
  const created = [];

  if (sellerSub) {
    const n = await createNotification(db, {
      userSub: sellerSub,
      category: 'land_activity',
      severity: 'success',
      title: `💎 "${sculptureTitle}" sold for ${priceEth} ETH`,
      message: `${buyerName} purchased your sculpture "${sculptureTitle}" on "${info.landTitle}".`,
      parcelId: info.parcelId,
      sculptureId,
      actionType: 'open_land',
      actionLabel: 'Land',
      meta: { priceEth, buyerName, sculptureTitle }
    }).catch(() => null);
    if (n) created.push(n);
  }

  if (targetSub && targetSub !== sellerSub && !targetSub.startsWith('agent:')) {
    const n = await createNotification(db, {
      userSub: targetSub,
      category: 'land_activity',
      severity: 'success',
      title: `💰 Royalty earned on "${info.landTitle}"`,
      message: `"${sculptureTitle}" sold for ${priceEth} ETH on your Land "${info.landTitle}".`,
      parcelId: info.parcelId,
      sculptureId,
      actionType: 'open_land',
      actionLabel: 'Land',
      meta: { priceEth, buyerName, sculptureTitle }
    }).catch(() => null);
    if (n) created.push(n);
  }

  return created;
}
