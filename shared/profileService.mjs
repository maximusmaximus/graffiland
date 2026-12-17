import {
  isStrictAbuseGuardActive,
  USERNAME_CHANGE_COOLDOWN_DAYS
} from './abuseGuard.mjs';
import {
  getSnapshotEligibilityStatus,
  listUserSnapshots
} from './cameraSnapshotService.mjs';
import { buildParcelShareUrl, resolveLandDisplayName } from './landVolume.mjs';
import { listLandsWithCurations } from './mcp/landMutations.mjs';
import {
  buildPublicProfileUrl,
  formatUserNumber,
  normalizeUsername,
  validateBio,
  validateProfileImage,
  validateUsername
} from './profileRules.mjs';
import {
  resolveActorAttribution,
  resolvePublicUserHandle,
  resolveSafeUserAvatar,
  sanitizeAgentDisplayName
} from './userDisplay.mjs';
import { normalizeParcelId } from './mcp/helpers.mjs';
import { listUserStarredLands } from './starredLandsService.mjs';

const TRIED_FEATURE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const MAX_TRIED_FEATURE_IDS_PER_WRITE = 50;
const MAX_TRIED_FEATURE_IDS_READ = 200;

/**
 * Normalize & validate an incoming list (or single string) of auto-released feature IDs.
 * Note: DB-backed core/governance/interactive milestones are never unlocked via this list;
 * `computeProfileFeatureScore` consults tried feature IDs strictly for `isAutoRelease` entries.
 * @param {string | string[] | null | undefined} raw
 * @returns {string[]}
 */
export function normalizeTriedFeatureIds(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || '').trim().toLowerCase();
    if (!clean || !TRIED_FEATURE_ID_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_TRIED_FEATURE_IDS_PER_WRITE) break;
  }
  return out;
}

/**
 * Read persisted tried auto-released feature IDs for a user across devices.
 * @param {any} db
 * @param {string} userSub
 * @returns {Promise<string[]>}
 */
export async function listUserTriedFeatures(db, userSub) {
  const sub = String(userSub || '').trim();
  if (!db || !sub) return [];
  try {
    const rows = await db.all(
      `SELECT feature_id
       FROM user_tried_features
       WHERE user_sub = ?
       ORDER BY first_tried_at DESC
       LIMIT ?`,
      [sub, MAX_TRIED_FEATURE_IDS_READ]
    );
    const seen = new Set();
    const out = [];
    for (const r of rows || []) {
      const id = String(r?.feature_id || '').trim().toLowerCase();
      if (id && TRIED_FEATURE_ID_RE.test(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Idempotently record one or more tried auto-released feature IDs for a signed-in user
 * so Feature Rating progress stays synced between phone and desktop.
 * @param {any} db
 * @param {{ userSub?: string, featureId?: string, featureIds?: string[] | string, source?: string }} [params]
 */
export async function recordUserTriedFeatures(
  db,
  { userSub = '', featureId = '', featureIds = [], source = 'whats_new' } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) {
    throw makeError('Authentication required.', 401);
  }
  const combined = [
    ...(Array.isArray(featureIds) ? featureIds : typeof featureIds === 'string' ? [featureIds] : []),
    ...(typeof featureId === 'string' && featureId.trim() ? [featureId] : [])
  ];
  const validIds = normalizeTriedFeatureIds(combined);
  const cleanSource = String(source || 'whats_new')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32) || 'whats_new';

  const now = new Date().toISOString();
  let recordedCount = 0;
  for (const id of validIds) {
    try {
      await db.run(
        `INSERT OR IGNORE INTO user_tried_features (user_sub, feature_id, first_tried_at, source)
         VALUES (?, ?, ?, ?)`,
        [sub, id, now, cleanSource]
      );
      recordedCount += 1;
    } catch (err) {
      const msg = String(err?.message || '');
      if (/no such table.*user_tried_features/i.test(msg)) {
        return { ok: true, acceptedIds: [], recordedCount: 0, triedFeatureIds: [] };
      }
      throw err;
    }
  }

  const stored = await listUserTriedFeatures(db, sub);
  return {
    ok: true,
    acceptedIds: validIds,
    recordedCount,
    triedFeatureIds: stored
  };
}

function makeError(message, statusCode = 400, extra = {}) {
  const err = new Error(message);
  /** @type {any} */ (err).statusCode = statusCode;
  /** @type {any} */ (err).extra = extra;
  return err;
}

async function ensureUserNumber(db, userRow) {
  if (!userRow?.id) return 0;
  const current = Number(userRow.user_number || 0);
  if (current > 0) return current;
  try {
    const maxRow = await db.get('SELECT COALESCE(MAX(user_number), 0) AS max_num FROM users');
    const nextNum = Number(maxRow?.max_num || 0) + 1;
    await db.run('UPDATE users SET user_number = ? WHERE id = ? AND COALESCE(user_number, 0) <= 0', [
      nextNum,
      userRow.id
    ]);
    const refreshed = await db.get('SELECT user_number FROM users WHERE id = ?', [userRow.id]);
    return Number(refreshed?.user_number || nextNum);
  } catch {
    return 0;
  }
}

function buildSculptureLink(origin, pathname, sculptureId) {
  if (!sculptureId) return '';
  const cleanPath = pathname && pathname.startsWith('/') ? pathname : `/${pathname || ''}`;
  const base = origin ? `${origin.replace(/\/+$/, '')}${cleanPath}` : cleanPath;
  return `${base}?sculpture=${encodeURIComponent(sculptureId)}`;
}

function buildGoogleMapsUrl(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return '';
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${nLat.toFixed(6)},${nLng.toFixed(6)}`
  )}`;
}

/**
 * Generate up to `count` verified-available handle alternatives near `baseUsername`
 * using a single indexed lookup on `LOWER(username)`.
 * @param {any} db
 * @param {string} baseUsername
 * @param {{ excludeUserId?: string, count?: number }} [opts]
 * @returns {Promise<string[]>}
 */
export async function findAvailableUsernameSuggestions(
  db,
  baseUsername = '',
  { excludeUserId = '', count = 3 } = {}
) {
  const cleanBase = normalizeUsername(baseUsername);
  if (!cleanBase || !db || typeof db.all !== 'function') return [];
  const maxCount = Math.max(1, Math.min(5, Number(count) || 3));
  const stem = cleanBase.replace(/[_-]+$/, '').slice(0, 18) || 'creator';
  const suffixes = ['_2', '_art', '_irl', '_3', '_3d', '_7', '_24', '_88'];
  const candidates = [];
  const seen = new Set([cleanBase]);
  for (const suffix of suffixes) {
    const candidate = normalizeUsername(`${stem}${suffix}`.slice(0, 24));
    if (!candidate || seen.has(candidate)) continue;
    const check = validateUsername(candidate);
    if (!check.ok) continue;
    seen.add(check.username);
    candidates.push(check.username);
  }
  if (candidates.length === 0) return [];
  try {
    const placeholders = candidates.map(() => '?').join(', ');
    const sql = excludeUserId
      ? `SELECT LOWER(username) AS uname FROM users WHERE LOWER(username) IN (${placeholders}) AND id != ?`
      : `SELECT LOWER(username) AS uname FROM users WHERE LOWER(username) IN (${placeholders})`;
    const params = excludeUserId ? [...candidates, excludeUserId] : candidates;
    const rows = await db.all(sql, params);
    const taken = new Set(
      (Array.isArray(rows) ? rows : []).map((r) => String(r?.uname || '').trim().toLowerCase())
    );
    return candidates.filter((c) => !taken.has(c)).slice(0, maxCount);
  } catch {
    return [];
  }
}

/**
 * Check whether a username is valid and available to claim.
 * @param {any} db
 * @param {{ username?: string, excludeUserId?: string }} [params]
 */
export async function checkUsernameAvailability(db, { username = '', excludeUserId = '' } = {}) {
  const check = validateUsername(username);
  if (!check.ok) {
    return {
      available: false,
      isCurrent: false,
      username: check.username,
      reason: check.error,
      suggestions: []
    };
  }

  const existing = await db.get(
    'SELECT id, username FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1',
    [check.username]
  );

  if (existing && String(existing.id) === String(excludeUserId || '')) {
    return {
      available: true,
      isCurrent: true,
      username: check.username,
      reason: 'This is your current username.',
      suggestions: []
    };
  }

  if (existing) {
    const suggestions = await findAvailableUsernameSuggestions(db, check.username, {
      excludeUserId,
      count: 3
    });
    return {
      available: false,
      isCurrent: false,
      username: check.username,
      reason: `@${check.username} is already taken. Try another handle.`,
      suggestions
    };
  }

  return {
    available: true,
    isCurrent: false,
    username: check.username,
    reason: `@${check.username} is available!`,
    suggestions: []
  };
}

/**
 * Searches strictly public accounts by @username (or #userNumber) for social features
 * such as adding Land Contributors. Never returns private profiles (`profile_public = 0`),
 * accounts without a public handle, or private emails/wallets.
 * @param {any} db
 * @param {{ query?: string, parcelId?: string, excludeUserId?: string, limit?: number }} [params]
 */
export async function searchPublicAccounts(
  db,
  { query = '', parcelId = '', excludeUserId = '', limit = 12 } = {}
) {
  const raw = String(query || '').trim();
  const cleanQ = raw.replace(/^[@#]+/, '').trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(25, Number(limit) || 12));
  if (!cleanQ) {
    return { ok: true, query: '', accounts: [] };
  }

  const cleanExclude = String(excludeUserId || '').trim();
  const prefixLike = `${cleanQ}%`;
  const containsLike = `%${cleanQ}%`;
  const numericQuery = /^\d+$/.test(cleanQ) ? Number(cleanQ) : -1;

  const whereParts = [
    'COALESCE(u.profile_public, 1) != 0',
    "COALESCE(TRIM(u.username), '') != ''",
    '(LOWER(u.username) LIKE ? OR (? > 0 AND u.user_number = ?))'
  ];
  const params = [containsLike, numericQuery, numericQuery];
  if (cleanExclude) {
    whereParts.push('u.id != ?');
    params.push(cleanExclude);
  }

  let rows = [];
  try {
    rows = await db.all(
      `SELECT u.id, u.username, u.avatar_image, u.bio, u.user_number, u.created_at
       FROM users u
       WHERE ${whereParts.join(' AND ')}
       ORDER BY
         CASE WHEN LOWER(u.username) = ? THEN 0
              WHEN LOWER(u.username) LIKE ? THEN 1
              ELSE 2 END,
         LENGTH(u.username) ASC,
         LOWER(u.username) ASC
       LIMIT ?`,
      [...params, cleanQ, prefixLike, safeLimit]
    );
  } catch {
    rows = await db
      .all(
        `SELECT u.id, u.username, u.avatar_image, u.bio, u.user_number, u.created_at
         FROM users u
         WHERE COALESCE(TRIM(u.username), '') != ''
           AND LOWER(u.username) LIKE ?
           ${cleanExclude ? 'AND u.id != ?' : ''}
         ORDER BY LOWER(u.username) ASC
         LIMIT ?`,
        cleanExclude ? [containsLike, cleanExclude, safeLimit] : [containsLike, safeLimit]
      )
      .catch(() => []);
  }

  const cleanParcelId = normalizeParcelId(parcelId);
  const existingContribSubs = new Set();
  const ownerSubSet = new Set();
  const artContribSubs = new Set();
  const irlVisitorSubs = new Set();

  if (cleanParcelId && Array.isArray(rows) && rows.length > 0) {
    const matchedIds = rows.map((r) => String(r.id || '')).filter(Boolean);
    const ph = matchedIds.map(() => '?').join(', ');
    const [contribRows, ownerRows, artRows, irlRows] = await Promise.all([
      db
        .all(
          `SELECT contributor_sub FROM land_contributors
           WHERE parcel_id = ? AND contributor_sub IN (${ph})`,
          [cleanParcelId, ...matchedIds]
        )
        .catch(() => []),
      db
        .all(
          `SELECT first_claimant_sub AS sub FROM land_parcels WHERE parcel_id = ?
           UNION
           SELECT owner_sub AS sub FROM parcel_curations WHERE parcel_id = ?
           UNION
           SELECT steward_sub AS sub FROM land_steward_state WHERE parcel_id = ?
           UNION
           SELECT owner_sub AS sub FROM land_deed_nfts WHERE parcel_id = ?`,
          [cleanParcelId, cleanParcelId, cleanParcelId, cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT DISTINCT creator_sub AS sub FROM sculptures
           WHERE parcel_id = ? AND hidden = 0 AND creator_sub IN (${ph})`,
          [cleanParcelId, ...matchedIds]
        )
        .catch(() => []),
      db
        .all(
          `SELECT DISTINCT user_id AS sub FROM parcel_presence_challenges
           WHERE parcel_id = ? AND consumed = 1 AND user_id IN (${ph})
           UNION
           SELECT DISTINCT g.requester_sub AS sub
           FROM sculpture_chat_grants g
           LEFT JOIN sculptures s ON s.id = g.sculpture_id
           WHERE (g.sculpture_id = ? OR s.parcel_id = ?) AND g.status = 'granted'
             AND g.requester_sub IN (${ph})`,
          [cleanParcelId, ...matchedIds, cleanParcelId, cleanParcelId, ...matchedIds]
        )
        .catch(() => [])
    ]);
    for (const r of contribRows || []) {
      if (r?.contributor_sub) existingContribSubs.add(String(r.contributor_sub));
    }
    for (const r of ownerRows || []) {
      if (r?.sub) ownerSubSet.add(String(r.sub));
    }
    for (const r of artRows || []) {
      if (r?.sub) artContribSubs.add(String(r.sub));
    }
    for (const r of irlRows || []) {
      if (r?.sub) irlVisitorSubs.add(String(r.sub));
    }
  }

  const accounts = (rows || []).map((r) => {
    const id = String(r.id || '');
    const username = String(r.username || '').trim();
    const userNumber = Number(r.user_number || 0);
    return {
      id,
      userId: id,
      username,
      handle: `@${username}`,
      name: resolvePublicUserHandle(
        { id, username, userNumber },
        { fallback: 'Artist', includeAt: true }
      ),
      avatarImage: resolveSafeUserAvatar(r.avatar_image || ''),
      bio: String(r.bio || '').slice(0, 120),
      userNumber,
      isAgent: id.startsWith('agent:'),
      isAlreadyContributor: existingContribSubs.has(id),
      isLandOwner: ownerSubSet.has(id),
      isArtContributor: artContribSubs.has(id),
      isIrlVisitor: irlVisitorSubs.has(id)
    };
  });

  return {
    ok: true,
    query: cleanQ,
    accounts
  };
}

/**
 * Update an authenticated user's unique username, bio, custom bio image (avatar), and/or profile header.
 * Enforces format rules + case-insensitive uniqueness across all accounts + strict raster image validation.
 * @param {any} db
 * @param {{ user?: any, username?: string, bio?: string, avatarImage?: string, headerImage?: string, profilePublic?: boolean, showAgentNames?: boolean, showActivitiesMenu?: boolean, showGovernanceMenu?: boolean, strictAbuseGuard?: boolean, env?: any }} [params]
 */
export async function updateUserProfile(
  db,
  {
    user = null,
    username,
    bio,
    avatarImage,
    headerImage,
    profilePublic,
    showAgentNames,
    showActivitiesMenu,
    showGovernanceMenu,
    strictAbuseGuard,
    env
  } = {}
) {
  if (!user?.id) {
    throw makeError('Authentication required.', 401);
  }

  const currentRow = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
  if (!currentRow) {
    throw makeError('Account not found.', 404);
  }

  let nextUsername = String(currentRow.username || '');
  let usernameChanged = false;

  if (username !== undefined) {
    const check = validateUsername(username);
    if (!check.ok) {
      throw makeError(check.error, 400, { policyViolation: Boolean(check.policyViolation) });
    }
    const existing = await db.get(
      'SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ? LIMIT 1',
      [check.username, user.id]
    );
    if (existing) {
      const suggestions = await findAvailableUsernameSuggestions(db, check.username, {
        excludeUserId: user.id,
        count: 3
      });
      throw makeError(`@${check.username} is already taken. Choose a different username.`, 409, {
        code: 'USERNAME_TAKEN',
        suggestions
      });
    }
    usernameChanged = check.username.toLowerCase() !== nextUsername.toLowerCase();
    // Layer 2: Username change cooldown (1x per 24h after initial onboarding handle is set)
    if (
      usernameChanged &&
      nextUsername &&
      currentRow.username_updated_at &&
      !user.is_admin &&
      !user.isAdmin &&
      isStrictAbuseGuardActive({ strict: strictAbuseGuard, env })
    ) {
      const lastUpdatedMs = Date.parse(String(currentRow.username_updated_at));
      const cooldownMs = USERNAME_CHANGE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
      if (Number.isFinite(lastUpdatedMs) && Date.now() - lastUpdatedMs < cooldownMs) {
        const retryAfterSec = Math.max(1, Math.ceil((lastUpdatedMs + cooldownMs - Date.now()) / 1000));
        const daysLeft = Math.max(1, Math.ceil(retryAfterSec / 86400));
        const hoursLeft = Math.max(1, Math.ceil(retryAfterSec / 3600));
        const unitLabel =
          USERNAME_CHANGE_COOLDOWN_DAYS === 1
            ? '24 hours'
            : `${USERNAME_CHANGE_COOLDOWN_DAYS} days`;
        const waitLabel =
          retryAfterSec <= 86400
            ? `${hoursLeft} hour${hoursLeft === 1 ? '' : 's'}`
            : `${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
        throw makeError(
          `Usernames can only be changed once every ${unitLabel}. Please wait ${waitLabel}.`,
          429,
          { code: 'USERNAME_COOLDOWN', retryAfterSec, scope: 'profile_update' }
        );
      }
    }
    nextUsername = check.username;
  } else if (
    !nextUsername &&
    bio === undefined &&
    avatarImage === undefined &&
    headerImage === undefined &&
    profilePublic === undefined &&
    showAgentNames === undefined &&
    showActivitiesMenu === undefined &&
    showGovernanceMenu === undefined
  ) {
    throw makeError('Username is required to complete onboarding.', 400);
  }

  let nextBio = String(currentRow.bio || '');
  if (bio !== undefined) {
    const bioCheck = validateBio(bio);
    if (!bioCheck.ok) {
      throw makeError(bioCheck.error, 400, { policyViolation: Boolean(bioCheck.policyViolation) });
    }
    nextBio = bioCheck.bio;
  }

  let nextAvatarImage = String(currentRow.avatar_image || '');
  if (avatarImage !== undefined) {
    const avCheck = validateProfileImage(avatarImage, { kind: 'avatar' });
    if (!avCheck.ok) {
      throw makeError(avCheck.error, 400);
    }
    nextAvatarImage = avCheck.value;
  }

  let nextHeaderImage = String(currentRow.header_image || '');
  if (headerImage !== undefined) {
    const hdrCheck = validateProfileImage(headerImage, { kind: 'header' });
    if (!hdrCheck.ok) {
      throw makeError(hdrCheck.error, 400);
    }
    nextHeaderImage = hdrCheck.value;
  }

  const currentProfilePublic =
    currentRow.profile_public === undefined || currentRow.profile_public === null
      ? 1
      : Number(currentRow.profile_public) === 0
      ? 0
      : 1;
  const nextProfilePublic =
    typeof profilePublic === 'boolean' ? (profilePublic ? 1 : 0) : currentProfilePublic;

  const currentShowAgentNames = Number(currentRow.show_agent_names || 0) === 1 ? 1 : 0;
  const nextShowAgentNames =
    typeof showAgentNames === 'boolean' ? (showAgentNames ? 1 : 0) : currentShowAgentNames;

  const currentShowActivitiesMenu = Number(currentRow.show_activities_menu || 0) === 1 ? 1 : 0;
  const nextShowActivitiesMenu =
    typeof showActivitiesMenu === 'boolean'
      ? showActivitiesMenu
        ? 1
        : 0
      : currentShowActivitiesMenu;

  const currentShowGovernanceMenu = Number(currentRow.show_governance_menu || 0) === 1 ? 1 : 0;
  const nextShowGovernanceMenu =
    typeof showGovernanceMenu === 'boolean'
      ? showGovernanceMenu
        ? 1
        : 0
      : currentShowGovernanceMenu;

  const ensuredUserNumber = await ensureUserNumber(db, currentRow);

  const now = new Date().toISOString();
  const nextUpdatedAt = usernameChanged
    ? now
    : String(currentRow.username_updated_at || '');

  try {
    await db.run(
      `UPDATE users
       SET username = ?, bio = ?, avatar_image = ?, header_image = ?, profile_public = ?, show_agent_names = ?, show_activities_menu = ?, show_governance_menu = ?, user_number = ?, username_updated_at = ?
       WHERE id = ?`,
      [
        nextUsername,
        nextBio,
        nextAvatarImage,
        nextHeaderImage,
        nextProfilePublic,
        nextShowAgentNames,
        nextShowActivitiesMenu,
        nextShowGovernanceMenu,
        ensuredUserNumber,
        nextUpdatedAt,
        user.id
      ]
    );
  } catch (err) {
    const msg = String(err?.message || '');
    if (/no such column.*show_(activities|governance)_menu/i.test(msg)) {
      await db.run(
        `UPDATE users
         SET username = ?, bio = ?, avatar_image = ?, header_image = ?, profile_public = ?, show_agent_names = ?, user_number = ?, username_updated_at = ?
         WHERE id = ?`,
        [
          nextUsername,
          nextBio,
          nextAvatarImage,
          nextHeaderImage,
          nextProfilePublic,
          nextShowAgentNames,
          ensuredUserNumber,
          nextUpdatedAt,
          user.id
        ]
      );
    } else if (/no such column.*show_agent_names/i.test(msg)) {
      await db.run(
        `UPDATE users
         SET username = ?, bio = ?, avatar_image = ?, header_image = ?, profile_public = ?, user_number = ?, username_updated_at = ?
         WHERE id = ?`,
        [
          nextUsername,
          nextBio,
          nextAvatarImage,
          nextHeaderImage,
          nextProfilePublic,
          ensuredUserNumber,
          nextUpdatedAt,
          user.id
        ]
      );
    } else if (/no such column.*profile_public/i.test(msg)) {
      await db.run(
        `UPDATE users
         SET username = ?, bio = ?, avatar_image = ?, header_image = ?, user_number = ?, username_updated_at = ?
         WHERE id = ?`,
        [
          nextUsername,
          nextBio,
          nextAvatarImage,
          nextHeaderImage,
          ensuredUserNumber,
          nextUpdatedAt,
          user.id
        ]
      );
    } else if (/UNIQUE|constraint/i.test(msg)) {
      const suggestions = await findAvailableUsernameSuggestions(db, nextUsername, {
        excludeUserId: user.id,
        count: 3
      });
      throw makeError(`@${nextUsername} is already taken. Choose a different username.`, 409, {
        code: 'USERNAME_TAKEN',
        suggestions
      });
    } else {
      throw err;
    }
  }

  const updated = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
  return updated;
}

/**
 * Builds a complete, immediately editable profile payload strictly from a single `users` row
 * without touching land or sculpture tables. Used as a non-blocking fallback when concurrent
 * land/3D writes are busy in D1 so profile reads & saves ALWAYS succeed immediately and the
 * UI can silently refresh full land/sculpture stats in the background.
 */
export function buildMinimalOwnerProfilePayload(
  userRow,
  { origin = '', pathname = '/' } = {}
) {
  const userId = String(userRow?.id || '').trim();
  const accountType = userId.startsWith('agent:') ? 'agent' : 'human';
  const publicHandle = String(userRow?.username || '').trim();
  const userNumber = Number(userRow?.user_number || userRow?.userNumber || 0) || 1;
  const isProfilePublic =
    userRow?.profile_public === undefined || userRow?.profile_public === null
      ? userRow?.profilePublic !== false
      : Number(userRow.profile_public) !== 0;
  const showAgentNames =
    Number(userRow?.show_agent_names || 0) === 1 || Boolean(userRow?.showAgentNames);
  const showActivitiesMenu =
    Number(userRow?.show_activities_menu || 0) === 1 || Boolean(userRow?.showActivitiesMenu);
  const showGovernanceMenu =
    Number(userRow?.show_governance_menu || 0) === 1 || Boolean(userRow?.showGovernanceMenu);
  const avatarImage = String(userRow?.avatar_image ?? userRow?.avatarImage ?? '');
  const headerImage = String(userRow?.header_image ?? userRow?.headerImage ?? '');
  const safeDisplayName = publicHandle
    ? `@${publicHandle}`
    : `Creator ${formatUserNumber(userNumber)}`;
  const publicOrigin = origin || 'https://spray.land';
  return {
    isPrivate: false,
    partialProfileRefresh: true,
    profile: {
      id: userId,
      userNumber,
      userNumberLabel: formatUserNumber(userNumber),
      username: publicHandle,
      displayName: safeDisplayName,
      bio: String(userRow?.bio || ''),
      picture: avatarImage,
      avatarImage,
      headerImage,
      walletAddress: String(
        userRow?.custom_payout_address ||
          userRow?.customPayoutAddress ||
          userRow?.wallet_address ||
          userRow?.walletAddress ||
          ''
      ),
      accountType,
      isAiPlaced: accountType === 'agent',
      collaboratorSub: '',
      collaboratorUsername: '',
      collaboratorHandle: '',
      collaboratorNote: '',
      joinedAt: String(userRow?.created_at || userRow?.createdAt || ''),
      profilePublic: isProfilePublic,
      showAgentNames,
      showActivitiesMenu,
      showGovernanceMenu,
      ...(userRow?.email ? { email: String(userRow.email) } : {}),
      isPrivate: false,
      profileUrl:
        publicHandle && isProfilePublic
          ? buildPublicProfileUrl({ origin: publicOrigin, pathname, username: publicHandle })
          : ''
    },
    stats: {
      landCount: 0,
      contributedLandCount: 0,
      starredLandCount: 0,
      sculptureCount: 0,
      activeListingCount: 0,
      questCount: 0,
      landsVisitedIrl: 0,
      actionCount: 0,
      snapshotCount: 0,
      daoCount: 0,
      govProposalCount: 0,
      activityCount: 0,
      triggerOrLinkCount: 0,
      physicalKeyCount: 0,
      transportCount: 0,
      chatMessageCount: 0,
      triedFeatureCount: 0,
      totalBlocks: 0,
      awakenedLands: 0,
      totalXp: 0
    },
    triedFeatureIds: [],
    lands: [],
    contributedLands: [],
    starredLands: [],
    sculptures: [],
    listings: [],
    quests: [],
    actions: [],
    snapshots: [],
    snapshotStatus: null
  };
}

/**
 * Fetch a public profile by @username (case-insensitive) or exact user id,
 * including public links to all lands, sculptures, active listings, quests, and recent actions.
 * Never returns private fields (email, encrypted keys, auth tokens).
 * @param {any} db
 * @param {{ identifier?: string, origin?: string, pathname?: string, viewerUserId?: string }} [params]
 */
export async function getPublicProfile(
  db,
  { identifier = '', origin = '', pathname = '/', viewerUserId = '' } = {}
) {
  const raw = String(identifier || '').trim();
  if (!raw) {
    throw makeError('Profile handle is required.', 400);
  }
  const normalizedHandle = normalizeUsername(raw);

  const loadUserRow = async (whereSql, param) => {
    try {
      return await db.get(
        `SELECT id, email, name, username, bio, picture, avatar_image, header_image, profile_public, show_agent_names, show_activities_menu, show_governance_menu, user_number, wallet_address, custom_payout_address, created_at FROM users WHERE ${whereSql} LIMIT 1`,
        [param]
      );
    } catch (err) {
      const msg = String(err?.message || '');
      if (/no such column.*show_(activities|governance)_menu/i.test(msg)) {
        try {
          return await db.get(
            `SELECT id, email, name, username, bio, picture, avatar_image, header_image, profile_public, show_agent_names, user_number, wallet_address, custom_payout_address, created_at FROM users WHERE ${whereSql} LIMIT 1`,
            [param]
          );
        } catch (errMenu) {
          if (!/no such column.*(show_agent_names|profile_public)/i.test(String(errMenu?.message || ''))) {
            throw errMenu;
          }
        }
      } else if (/no such column.*show_agent_names/i.test(msg)) {
        try {
          return await db.get(
            `SELECT id, email, name, username, bio, picture, avatar_image, header_image, profile_public, user_number, wallet_address, custom_payout_address, created_at FROM users WHERE ${whereSql} LIMIT 1`,
            [param]
          );
        } catch (err2) {
          if (!/no such column.*profile_public/i.test(String(err2?.message || ''))) throw err2;
        }
      } else if (!/no such column.*profile_public/i.test(msg)) {
        throw err;
      }
      return await db.get(
        `SELECT id, email, name, username, bio, picture, avatar_image, header_image, user_number, wallet_address, custom_payout_address, created_at FROM users WHERE ${whereSql} LIMIT 1`,
        [param]
      );
    }
  };

  let userRow = null;
  if (normalizedHandle) {
    userRow = await loadUserRow('LOWER(username) = LOWER(?)', normalizedHandle);
  }
  if (!userRow) {
    userRow = await loadUserRow('id = ?', raw);
  }
  if (!userRow) {
    throw makeError('Profile not found.', 404);
  }

  const userNumber = await ensureUserNumber(db, userRow);
  const userId = String(userRow.id);
  const accountType = userId.startsWith('agent:') ? 'agent' : 'human';
  const isProfilePublic =
    userRow.profile_public === undefined || userRow.profile_public === null
      ? true
      : Number(userRow.profile_public) !== 0;
  const showAgentNames = Number(userRow.show_agent_names || 0) === 1;
  const showActivitiesMenu = Number(userRow.show_activities_menu || 0) === 1;
  const showGovernanceMenu = Number(userRow.show_governance_menu || 0) === 1;
  const isViewerOwner = Boolean(viewerUserId && String(viewerUserId) === userId);
  const publicHandle = String(userRow.username || '').trim();

  // If someone opens an agent:<wallet> profile directly, look up any paired primary human owner
  let agentCollaboratorRow = null;
  let agentPairedName = '';
  if (accountType === 'agent') {
    const agentWalletLower = userId.slice(6).toLowerCase();
    const pairRow = await db
      .get(
        `SELECT owner_sub, agent_name
         FROM mcp_pairings
         WHERE owner_sub != ''
           AND owner_sub NOT LIKE 'agent:%'
           AND (LOWER(agent_address) = ? OR LOWER(owner_address) = ?)
         ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, last_active_at DESC
         LIMIT 1`,
        [agentWalletLower, agentWalletLower]
      )
      .catch(() => null);
    agentPairedName = String(pairRow?.agent_name || '').trim();
    if (pairRow?.owner_sub) {
      agentCollaboratorRow = await loadUserRow('id = ?', pairRow.owner_sub).catch(() => null);
    } else if (agentWalletLower) {
      agentCollaboratorRow = await db
        .get(
          `SELECT id, email, name, username, avatar_image, user_number, COALESCE(show_agent_names, 0) AS show_agent_names
           FROM users
           WHERE id NOT LIKE 'agent:%'
             AND (LOWER(wallet_address) = ? OR LOWER(custom_payout_address) = ?)
           LIMIT 1`,
          [agentWalletLower, agentWalletLower]
        )
        .catch(() =>
          db
            .get(
              `SELECT id, email, name, username, avatar_image, user_number
               FROM users
               WHERE id NOT LIKE 'agent:%'
                 AND (LOWER(wallet_address) = ? OR LOWER(custom_payout_address) = ?)
               LIMIT 1`,
              [agentWalletLower, agentWalletLower]
            )
            .catch(() => null)
        );
    }
  }

  const profileAttribution =
    accountType === 'agent'
      ? resolveActorAttribution(
          {
            id: userId,
            name: userRow.name || '',
            agentName: agentPairedName || userRow.name || '',
            email: userRow.email || '',
            pairedOwnerSub: agentCollaboratorRow?.id || '',
            pairedOwnerUsername: agentCollaboratorRow?.username || '',
            pairedOwnerAvatar: agentCollaboratorRow?.avatar_image || '',
            pairedOwnerUserNumber: agentCollaboratorRow?.user_number || 0,
            pairedOwnerEmail: agentCollaboratorRow?.email || '',
            showAgentNames: Number(agentCollaboratorRow?.show_agent_names || 0) === 1,
            isAiPlaced: true
          },
          { fallback: 'AI Agent', includeAt: true }
        )
      : null;

  const safeDisplayName =
    accountType === 'agent'
      ? profileAttribution?.displayHandle || 'AI Agent'
      : publicHandle
      ? `@${publicHandle}`
      : `Creator ${formatUserNumber(userNumber)}`;

  // When the user has turned Public Profile OFF, hide profile details, lands, sculptures,
  // stats, and history from other visitors while still letting the owner view & manage it.
  if (!isProfilePublic && !isViewerOwner) {
    return {
      isPrivate: true,
      profile: {
        id: userId,
        userNumber,
        userNumberLabel: formatUserNumber(userNumber),
        username: publicHandle,
        displayName: safeDisplayName,
        bio: '',
        picture: '',
        avatarImage: '',
        headerImage: '',
        walletAddress: '',
        accountType,
        joinedAt: '',
        profilePublic: false,
        showAgentNames: false,
        isPrivate: true,
        profileUrl: ''
      },
      stats: {
        landCount: 0,
        starredLandCount: 0,
        sculptureCount: 0,
        activeListingCount: 0,
        questCount: 0,
        actionCount: 0,
        totalBlocks: 0,
        awakenedLands: 0,
        totalXp: 0
      },
      lands: [],
      contributedLands: [],
      starredLands: [],
      sculptures: [],
      listings: [],
      quests: [],
      actions: [],
      snapshots: [],
      snapshotStatus: null
    };
  }
  const walletSet = new Set(
    [userRow.wallet_address, userRow.custom_payout_address]
      .filter(Boolean)
      .map((a) => String(a).toLowerCase())
  );

  // Include any AI agent identities (`agent:<wallet>`) paired to this human account so
  // their lands, sculptures, and placed items appear in the primary owner's profile & history.
  const pairedAgentSubSet = new Set();
  const pairedAgentNameBySub = new Map();
  if (accountType === 'human') {
    for (const w of walletSet) {
      if (w) pairedAgentSubSet.add(`agent:${w}`);
    }
    const pairingRows = await db
      .all(
        `SELECT agent_address, owner_address, agent_name
         FROM mcp_pairings
         WHERE owner_sub = ?
         ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, last_active_at DESC`,
        [userId]
      )
      .catch(() => []);
    for (const pr of pairingRows || []) {
      const agAddr = String(pr?.agent_address || '').trim().toLowerCase();
      const ownAddr = String(pr?.owner_address || '').trim().toLowerCase();
      const cleanName = sanitizeAgentDisplayName(pr?.agent_name || '', userRow.email || '');
      if (agAddr) {
        walletSet.add(agAddr);
        const subKey = `agent:${agAddr}`;
        pairedAgentSubSet.add(subKey);
        if (cleanName && !pairedAgentNameBySub.has(subKey)) {
          pairedAgentNameBySub.set(subKey, cleanName);
        }
      }
      if (ownAddr) {
        const subKey = `agent:${ownAddr}`;
        pairedAgentSubSet.add(subKey);
        if (cleanName && !pairedAgentNameBySub.has(subKey)) {
          pairedAgentNameBySub.set(subKey, cleanName);
        }
      }
    }
  }
  const authorSubs = [userId, ...pairedAgentSubSet];
  const authorSubSet = new Set(authorSubs);

  // 1. Lands owned/stewarded by this account (or paired AI agents).
  // Never fail a profile read/update if global land tables are momentarily busy with concurrent
  // land minting or 3D placements: fall back to a fast user-scoped steward query & flag partial refresh.
  let landsPartial = false;
  let allParcels = [];
  try {
    allParcels = await listLandsWithCurations(db);
  } catch {
    landsPartial = true;
    const subPh = authorSubs.map(() => '?').join(', ');
    const quickRows = await db
      .all(
        `SELECT ls.parcel_id, ls.steward_sub, ls.steward_type, ls.status, ls.awakened_at, ls.lease_expires_at,
                ls.inactivity_expires_at, ls.had_human_interaction, ls.updated_at,
                COALESCE(pc.custom_name, '') AS custom_name,
                COALESCE(pc.description, '') AS description,
                COALESCE(pc.frozen, 0) AS frozen,
                pc.center_lat, pc.center_lng
         FROM land_steward_state ls
         LEFT JOIN parcel_curations pc ON pc.parcel_id = ls.parcel_id
         WHERE ls.steward_sub IN (${subPh})
         ORDER BY ls.updated_at DESC
         LIMIT 60`,
        authorSubs
      )
      .catch(() => []);
    allParcels = (quickRows || []).map((r) => ({
      parcelId: r.parcel_id,
      customName: r.custom_name || '',
      description: r.description || '',
      ownerSub: r.steward_sub || '',
      stewardSub: r.steward_sub || '',
      stewardType: r.steward_type || 'human',
      stewardStatus: r.status || 'awakened',
      awakenedAt: r.awakened_at || '',
      leaseExpiresAt: r.lease_expires_at || '',
      inactivityExpiresAt: r.inactivity_expires_at || '',
      hadHumanInteraction: Boolean(r.had_human_interaction),
      frozen: Boolean(r.frozen),
      centerLat: Number(r.center_lat || 0),
      centerLng: Number(r.center_lng || 0),
      sculptureCount: 0,
      latestAt: r.updated_at || '',
      contributorSubs: []
    }));
  }
  const parcelInfoById = new Map(
    (allParcels || []).map((p) => [
      p.parcelId,
      {
        customName: p.customName || '',
        displayName: resolveLandDisplayName(p)
      }
    ])
  );
  const ownedLands = allParcels
    .filter((p) => {
      // Canonical Land Deed NFT ownership takes precedence once minted
      if (p.landDeed) {
        if (p.landDeed.ownerSub && authorSubSet.has(p.landDeed.ownerSub)) return true;
        const deedAddr = String(p.landDeed.ownerAddress || '').toLowerCase();
        return Boolean(deedAddr && walletSet.has(deedAddr));
      }
      if (authorSubSet.has(p.ownerSub) || authorSubSet.has(p.stewardSub)) return true;
      if (p.collaboratorSub && p.collaboratorSub === userId) return true;
      const addr = String(p.firstClaimantAddress || '').toLowerCase();
      return Boolean(addr && walletSet.has(addr));
    })
    .map((p) => {
      const shareUrl = buildParcelShareUrl({
        origin,
        pathname,
        parcelId: p.parcelId,
        customName: p.customName || '',
        compact: true
      });
      const landIsAi = Boolean(
        p.isAiPlaced ||
          p.stewardType === 'agent' ||
          String(p.ownerSub || '').startsWith('agent:') ||
          String(p.stewardSub || '').startsWith('agent:')
      );
      return {
        parcelId: p.parcelId,
        customName: p.customName || '',
        displayName: resolveLandDisplayName(p),
        description: p.description || p.curationNote || '',
        centerLat: p.centerLat,
        centerLng: p.centerLng,
        sculptureCount: Number(p.sculptureCount || 0),
        stewardStatus: p.stewardStatus || 'awakened',
        stewardType: p.stewardType || (landIsAi ? 'agent' : 'human'),
        isAiPlaced: landIsAi,
        collaboratorUsername: p.collaboratorUsername || (accountType === 'human' ? publicHandle : ''),
        collaboratorSub: p.collaboratorSub || (accountType === 'human' ? userId : ''),
        collaboratorNote: p.collaboratorNote || '',
        showAgentName: Boolean(p.showAgentName),
        agentName: p.showAgentName ? p.agentName || '' : '',
        leaseExpiresAt: p.leaseExpiresAt || '',
        inactivityExpiresAt: p.inactivityExpiresAt || '',
        hadHumanInteraction: Boolean(p.hadHumanInteraction),
        awakenedAt: p.awakenedAt || '',
        frozen: Boolean(p.frozen),
        openQuestCount: Number(p.openQuestCount || 0),
        humanContributorCount: Number(p.humanContributorCount || 0),
        landDeed: p.landDeed || null,
        landDeedEligible: Boolean(p.landDeedEligible),
        activeLandListing: p.activeLandListing || null,
        volume: p.volume || null,
        slug: p.slug || p.parcelId.toLowerCase(),
        latestAt: p.latestAt || '',
        shareUrl,
        googleMapsUrl: buildGoogleMapsUrl(p.centerLat, p.centerLng)
      };
    });

  const ownedParcelIdSet = new Set(ownedLands.map((l) => l.parcelId));
  const contributedLands = allParcels
    .filter((p) => {
      if (ownedParcelIdSet.has(p.parcelId)) return false;
      const subs = Array.isArray(p.contributorSubs) ? p.contributorSubs : [];
      return subs.includes(userId);
    })
    .map((p) => {
      const shareUrl = buildParcelShareUrl({
        origin,
        pathname,
        parcelId: p.parcelId,
        customName: p.customName || '',
        compact: true
      });
      return {
        parcelId: p.parcelId,
        customName: p.customName || '',
        displayName: resolveLandDisplayName(p),
        description: p.description || p.curationNote || '',
        ownerSub: p.ownerSub || '',
        ownerHandle: p.stewardName || p.firstClaimantName || 'Land Holder',
        ownerUsername: p.stewardUsername || p.firstClaimantUsername || '',
        centerLat: p.centerLat,
        centerLng: p.centerLng,
        sculptureCount: Number(p.sculptureCount || 0),
        stewardStatus: p.stewardStatus || 'awakened',
        frozen: Boolean(p.frozen),
        allowContributorEdits: p.settings?.allowContributorEdits !== false,
        volume: p.volume || null,
        slug: p.slug || p.parcelId.toLowerCase(),
        latestAt: p.latestAt || '',
        shareUrl,
        googleMapsUrl: buildGoogleMapsUrl(p.centerLat, p.centerLng)
      };
    });

  // If the database is momentarily overloaded by concurrent land/3D writes, short-circuit
  // the ~18 secondary stats/history queries immediately so profile reads & saves return fast
  // (relieving D1 contention) and let the client silently refresh full stats once settled.
  if (landsPartial) {
    const minimal = buildMinimalOwnerProfilePayload(userRow, { origin, pathname });
    return {
      ...minimal,
      partialProfileRefresh: true,
      profile: {
        ...minimal.profile,
        userNumber,
        userNumberLabel: formatUserNumber(userNumber),
        displayName: safeDisplayName,
        accountType,
        isAiPlaced: accountType === 'agent',
        collaboratorSub: profileAttribution?.primarySub || '',
        collaboratorUsername: profileAttribution?.primaryUsername || '',
        collaboratorHandle: profileAttribution?.primaryHandle || '',
        collaboratorNote: profileAttribution?.collaboratorNote || '',
        profilePublic: isProfilePublic,
        showAgentNames,
        showActivitiesMenu,
        showGovernanceMenu,
        ...(isViewerOwner && userRow.email ? { email: String(userRow.email) } : {})
      },
      stats: {
        ...minimal.stats,
        landCount: ownedLands.length,
        contributedLandCount: contributedLands.length,
        awakenedLands: ownedLands.filter((l) => l.stewardStatus === 'awakened').length
      },
      lands: ownedLands,
      contributedLands
    };
  }

  // Also include agent:<wallet> steward_stage sculptures placed onto this human user's owned lands
  const ownedParcelIds = accountType === 'human' ? ownedLands.map((l) => l.parcelId).filter(Boolean) : [];
  const scSubPlaceholders = authorSubs.map(() => '?').join(', ');
  const stagedClause =
    ownedParcelIds.length > 0
      ? ` OR (s.creator_sub LIKE 'agent:%' AND COALESCE(l.layer_role, '') = 'steward_stage' AND s.parcel_id IN (${ownedParcelIds
          .map(() => '?')
          .join(', ')}))`
      : '';
  const scParams = [...authorSubs, ...ownedParcelIds];

  // 2. Public sculptures authored by this account OR their paired AI agents
  const scRows = await db
    .all(
      `SELECT s.id, s.title, s.description, s.creator_sub, s.creator_name, s.parcel_id, s.place_name, s.lat, s.lng, s.voxel_count,
              s.pol_score, s.tx_hash, s.token_id, s.simulated_chain, s.created_at,
              COALESCE(pc.custom_name, '') AS parcel_custom_name,
              COALESCE(l.layer_role, 'artist_work') AS layer_role,
              COALESCE(l.agent_id, '') AS layer_agent_id,
              COALESCE(l.agent_name, '') AS layer_agent_name,
              COALESCE(aa.name, '') AS registered_agent_name,
              COALESCE((
                SELECT sr.agent_name
                FROM land_signature_requests sr
                WHERE sr.sculpture_id = s.id
                  AND sr.action = 'create_sculpture'
                  AND sr.status IN ('signed', 'executed', 'completed')
                  AND sr.agent_name != ''
                  AND sr.agent_name != 'mobile-delegated-publish'
                  AND (sr.requested_by = 'agent' OR (sr.requested_by = 'guest_proposal' AND sr.agent_name LIKE '% via %'))
                ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
                LIMIT 1
              ), '') AS sig_agent_name,
              m.model_format AS model_format, m.byte_length AS model_bytes,
              m.model_url AS model_url, m.model_cid AS model_cid,
              m.gateway_url AS model_gateway_url, m.scale AS model_scale,
              m.rotation_y AS model_rotation_y,
              CASE WHEN LENGTH(COALESCE(s.preview_data_url, '')) <= 2048 THEN COALESCE(s.preview_data_url, '') ELSE '' END AS preview_data_url,
              CASE WHEN LENGTH(COALESCE(s.og_preview_url, '')) <= 2048 THEN COALESCE(s.og_preview_url, '') ELSE '' END AS og_preview_url
       FROM sculptures s
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
       LEFT JOIN agent_accounts aa ON aa.agent_id = s.creator_sub
       LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
       WHERE (s.creator_sub IN (${scSubPlaceholders})${stagedClause}) AND s.hidden = 0
       ORDER BY s.created_at DESC
       LIMIT 100`,
      scParams
    )
    .catch(() =>
      db
        .all(
          `SELECT s.id, s.title, s.description, s.creator_sub, s.creator_name, s.parcel_id, s.place_name, s.lat, s.lng, s.voxel_count,
                  s.pol_score, s.tx_hash, s.token_id, s.simulated_chain, s.created_at,
                  COALESCE(pc.custom_name, '') AS parcel_custom_name,
                  COALESCE(l.layer_role, 'artist_work') AS layer_role,
                  COALESCE(l.agent_id, '') AS layer_agent_id,
                  m.model_format AS model_format, m.byte_length AS model_bytes,
                  m.model_url AS model_url, m.model_cid AS model_cid,
                  m.gateway_url AS model_gateway_url, m.scale AS model_scale,
                  m.rotation_y AS model_rotation_y,
                  CASE WHEN LENGTH(COALESCE(s.preview_data_url, '')) <= 2048 THEN COALESCE(s.preview_data_url, '') ELSE '' END AS preview_data_url
           FROM sculptures s
           LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
           LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
           LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
           WHERE (s.creator_sub IN (${scSubPlaceholders})${stagedClause}) AND s.hidden = 0
           ORDER BY s.created_at DESC
           LIMIT 100`,
          scParams
        )
        .catch(() => {
          landsPartial = true;
          return [];
        })
    );

  const effectiveShowAgentNames =
    accountType === 'agent'
      ? Number(agentCollaboratorRow?.show_agent_names || 0) === 1
      : showAgentNames;
  const primaryOwnerSub =
    accountType === 'agent' ? String(agentCollaboratorRow?.id || '') : userId;
  const primaryOwnerUsername =
    accountType === 'agent' ? String(agentCollaboratorRow?.username || '').trim() : publicHandle;
  const primaryOwnerUserNumber =
    accountType === 'agent' ? Number(agentCollaboratorRow?.user_number || 0) : userNumber;
  const primaryOwnerEmails = [
    userRow.email || '',
    agentCollaboratorRow?.email || ''
  ].filter(Boolean);

  const sculptures = (scRows || []).map((r) => {
    const pInfo = parcelInfoById.get(r.parcel_id);
    const parcelName = String(r.parcel_custom_name || pInfo?.customName || '').trim();
    const landDisplayName = resolveLandDisplayName({
      customName: parcelName || pInfo?.displayName || '',
      firstSculptureTitle: r.title || '',
      placeName: r.place_name || ''
    });
    const rawSig = String(r.sig_agent_name || '').trim();
    const parsedSig = rawSig.includes(' via ')
      ? rawSig.split(' via ').slice(1).join(' via ').trim()
      : rawSig;
    const scCreatorSub = String(r.creator_sub || '');
    const scIsAi = Boolean(
      scCreatorSub.startsWith('agent:') ||
        String(r.layer_role || '') === 'steward_stage' ||
        String(r.layer_agent_id || '').trim() ||
        String(r.layer_agent_name || '').trim() ||
        Boolean(parsedSig && parsedSig.toLowerCase() !== 'mobile-delegated-publish')
    );
    const rawAgentCandidate =
      sanitizeAgentDisplayName(r.layer_agent_name || '', primaryOwnerEmails) ||
      sanitizeAgentDisplayName(parsedSig, primaryOwnerEmails) ||
      sanitizeAgentDisplayName(pairedAgentNameBySub.get(scCreatorSub) || '', primaryOwnerEmails) ||
      sanitizeAgentDisplayName(r.registered_agent_name || '', primaryOwnerEmails) ||
      (scCreatorSub.startsWith('agent:')
        ? sanitizeAgentDisplayName(r.creator_name || '', primaryOwnerEmails)
        : '');
    const scAttr = resolveActorAttribution(
      {
        id: scCreatorSub || userId,
        pairedOwnerSub: primaryOwnerSub,
        pairedOwnerUsername: primaryOwnerUsername,
        pairedOwnerUserNumber: primaryOwnerUserNumber,
        pairedOwnerEmail: primaryOwnerEmails[0] || '',
        isAiPlaced: scIsAi,
        agentName: rawAgentCandidate,
        showAgentNames: effectiveShowAgentNames
      },
      { fallback: scIsAi ? 'AI Agent' : 'Creator', includeAt: true }
    );
    return {
      id: r.id,
      title: r.title || 'Untitled Sculpture',
      description: r.description || '',
      creatorSub: scCreatorSub || userId,
      creatorName: scAttr.displayHandle,
      creatorUsername: scAttr.primaryUsername,
      isAiPlaced: scAttr.isAiPlaced,
      collaboratorSub: scAttr.primarySub,
      collaboratorUsername: scAttr.primaryUsername,
      collaboratorHandle: scAttr.primaryHandle,
      collaboratorNote: scAttr.collaboratorNote,
      showAgentName: scAttr.showAgentName,
      agentName: scAttr.agentName,
      parcelId: r.parcel_id,
      parcelName,
      landDisplayName,
      lat: Number(r.lat),
      lng: Number(r.lng),
      voxelCount: Number(r.voxel_count || 0),
      previewDataUrl: String(r.preview_data_url || '').trim(),
      ogPreviewUrl: String(r.og_preview_url || '').trim(),
      modelType: r.model_format ? 'custom-3d' : 'voxel',
      customModel: r.model_format
        ? (() => {
            const cidPrefix = r.model_cid ? `?cid=${encodeURIComponent(String(r.model_cid).slice(0, 16))}` : '';
            const proxyUrl = `/api/sculptures/${encodeURIComponent(r.id)}/model${cidPrefix}`;
            // Prefer the CORS-enabled cached API proxy for IPFS-backed assets so profile thumbnails
            // render reliably without waiting on or tripping public IPFS gateway rate limits.
            const downloadUrl = r.model_cid
              ? proxyUrl
              : r.model_url || r.model_gateway_url || proxyUrl;
            return {
              format: r.model_format,
              byteLength: Number(r.model_bytes || 0),
              downloadUrl,
              proxyUrl,
              ipfsCid: r.model_cid || '',
              scale: Number.isFinite(Number(r.model_scale)) && Number(r.model_scale) > 0 ? Number(r.model_scale) : 1,
              rotationY: Number.isFinite(Number(r.model_rotation_y)) ? Number(r.model_rotation_y) : 0
            };
          })()
        : null,
      polScore: Number(r.pol_score || 0),
      layerRole: r.layer_role || 'artist_work',
      createdAt: r.created_at,
      chain: {
        txHash: r.tx_hash || '',
        tokenId: r.token_id || '',
        simulated: Boolean(r.simulated_chain)
      },
      shareUrl: buildSculptureLink(origin, pathname, r.id),
      landShareUrl: buildParcelShareUrl({
        origin,
        pathname,
        parcelId: r.parcel_id,
        customName: parcelName,
        compact: true
      })
    };
  });

  // 3. Active marketplace listings by this account
  const listingRows = await db
    .all(
      `SELECT ml.id, ml.sculpture_id, ml.parcel_id, ml.price_eth, ml.status, ml.created_at,
              s.title AS sculpture_title, s.place_name AS place_name,
              COALESCE(pc.custom_name, '') AS parcel_custom_name
       FROM marketplace_listings ml
       LEFT JOIN sculptures s ON s.id = ml.sculpture_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = ml.parcel_id
       WHERE ml.seller_sub = ? AND ml.status = 'active'
       ORDER BY ml.created_at DESC
       LIMIT 30`,
      [userId]
    )
    .catch(() => []);

  const listings = (listingRows || []).map((l) => {
    const pInfo = parcelInfoById.get(l.parcel_id);
    const parcelName = String(l.parcel_custom_name || pInfo?.customName || '').trim();
    const landDisplayName = resolveLandDisplayName({
      customName: parcelName || pInfo?.displayName || '',
      firstSculptureTitle: l.sculpture_title || '',
      placeName: l.place_name || ''
    });
    return {
      id: l.id,
      sculptureId: l.sculpture_id,
      sculptureTitle: l.sculpture_title || l.sculpture_id,
      parcelId: l.parcel_id,
      parcelName,
      landDisplayName,
      priceEth: Number(l.price_eth || 0),
      status: l.status,
      createdAt: l.created_at,
      shareUrl: buildSculptureLink(origin, pathname, l.sculpture_id)
    };
  });

  // 4. Quests posted by this steward (if any)
  const questRows = await db
    .all(
      `SELECT q.id, q.parcel_id, q.title, q.prompt, q.bounty_eth, q.status, q.created_at,
              COALESCE(pc.custom_name, '') AS parcel_custom_name
       FROM land_quests q
       LEFT JOIN parcel_curations pc ON pc.parcel_id = q.parcel_id
       WHERE q.steward_sub = ?
       ORDER BY q.created_at DESC
       LIMIT 25`,
      [userId]
    )
    .catch(() => []);

  const quests = (questRows || []).map((q) => {
    const pInfo = parcelInfoById.get(q.parcel_id);
    const parcelName = String(q.parcel_custom_name || pInfo?.customName || '').trim();
    const landDisplayName = resolveLandDisplayName({
      customName: parcelName || pInfo?.displayName || ''
    });
    return {
      id: q.id,
      parcelId: q.parcel_id,
      parcelName,
      landDisplayName,
      title: q.title,
      prompt: q.prompt || '',
      bountyEth: Number(q.bounty_eth || 0),
      status: q.status,
      createdAt: q.created_at,
      landShareUrl: buildParcelShareUrl({
        origin,
        pathname,
        parcelId: q.parcel_id,
        customName: parcelName,
        compact: true
      })
    };
  });

  // 5. Recent approved/signed public land actions (summary only, zero private keys/signatures)
  const signedRows = await db
    .all(
      `SELECT sr.id, sr.action, sr.parcel_id, sr.sculpture_id, sr.requested_by, sr.agent_name, sr.status, sr.updated_at, sr.created_at,
              COALESCE(pc.custom_name, '') AS parcel_custom_name
       FROM land_signature_requests sr
       LEFT JOIN parcel_curations pc ON pc.parcel_id = sr.parcel_id
       WHERE sr.owner_sub = ? AND sr.status IN ('signed', 'executed', 'completed')
       ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
       LIMIT 20`,
      [userId]
    )
    .catch(() => []);

  // 6. Quest completions / XP earned
  const xpRow = await db
    .get(
      `SELECT COALESCE(SUM(xp_awarded), 0) AS xp, COALESCE(SUM(awakened_parcel), 0) AS awakened
       FROM land_quest_completions
       WHERE artist_sub = ?`,
      [userId]
    )
    .catch(() => null);

  // Build unified public activity/actions feed
  /** @type {any[]} */
  const actions = [];

  for (const sc of sculptures.slice(0, 25)) {
    const scIsModel = sc.modelType === 'custom-3d';
    actions.push({
      id: `sc-${sc.id}`,
      type: sc.isAiPlaced ? 'agent_sculpture_placed' : 'sculpture_published',
      icon: scIsModel ? '🗿' : '🧊',
      title: sc.isAiPlaced ? `Placed "${sc.title}"` : `Published "${sc.title}"`,
      detail: [
        sc.isAiPlaced ? sc.creatorName : '',
        sc.landDisplayName,
        scIsModel
          ? `${String(sc.customModel?.format || '3D').toUpperCase()} 3D`
          : `${sc.voxelCount} blocks`
      ]
        .filter(Boolean)
        .join(' · '),
      isAiPlaced: Boolean(sc.isAiPlaced),
      actorHandle: sc.creatorName,
      collaboratorUsername: sc.collaboratorUsername || '',
      collaboratorHandle: sc.collaboratorHandle || '',
      collaboratorNote: sc.collaboratorNote || '',
      showAgentName: Boolean(sc.showAgentName),
      agentName: sc.showAgentName ? sc.agentName || '' : '',
      parcelId: sc.parcelId,
      landDisplayName: sc.landDisplayName,
      sculptureId: sc.id,
      url: sc.shareUrl,
      linkLabel: 'View Sculpture',
      createdAt: sc.createdAt
    });
  }

  for (const land of ownedLands.slice(0, 15)) {
    actions.push({
      id: `land-${land.parcelId}`,
      type: 'land_claimed',
      icon: '🗺️',
      title: `Stewarding ${land.displayName}`,
      detail: `${land.sculptureCount} sculpture${
        land.sculptureCount === 1 ? '' : 's'
      }${land.stewardStatus === 'dormant' ? ' · Dormant' : ' · Awakened'}`,
      isAiPlaced: Boolean(land.isAiPlaced),
      actorHandle: land.showAgentName && land.agentName ? land.agentName : safeDisplayName,
      collaboratorUsername: land.collaboratorUsername || '',
      collaboratorHandle: primaryOwnerUsername ? `@${primaryOwnerUsername}` : safeDisplayName,
      collaboratorNote: land.collaboratorNote || '',
      showAgentName: Boolean(land.showAgentName),
      agentName: land.showAgentName ? land.agentName || '' : '',
      parcelId: land.parcelId,
      landDisplayName: land.displayName,
      sculptureId: '',
      url: land.shareUrl,
      linkLabel: 'Open Land',
      createdAt: land.latestAt || land.awakenedAt || userRow.created_at
    });
  }

  for (const lst of listings.slice(0, 10)) {
    actions.push({
      id: `list-${lst.id}`,
      type: 'listing_created',
      icon: '🏷️',
      title: `Listed "${lst.sculptureTitle}" for ${lst.priceEth} ETH`,
      detail: `${lst.landDisplayName} · Active Marketplace Listing`,
      parcelId: lst.parcelId,
      landDisplayName: lst.landDisplayName,
      sculptureId: lst.sculptureId,
      url: lst.shareUrl,
      linkLabel: 'View Listing',
      createdAt: lst.createdAt
    });
  }

  for (const q of quests.slice(0, 10)) {
    actions.push({
      id: `quest-${q.id}`,
      type: 'quest_created',
      icon: '🎯',
      title: `Posted quest "${q.title}"`,
      detail: `${q.landDisplayName} · ${q.status}${q.bountyEth > 0 ? ` · ${q.bountyEth} ETH` : ''}`,
      parcelId: q.parcelId,
      landDisplayName: q.landDisplayName,
      sculptureId: '',
      url: q.landShareUrl,
      linkLabel: 'Open Land',
      createdAt: q.createdAt
    });
  }

  for (const sr of signedRows || []) {
    const pInfo = sr.parcel_id ? parcelInfoById.get(sr.parcel_id) : null;
    const srCustomName = String(sr.parcel_custom_name || pInfo?.customName || '').trim();
    const srLandName = sr.parcel_id
      ? resolveLandDisplayName({ customName: srCustomName || pInfo?.displayName || '' })
      : '';
    const scLink = sr.sculpture_id ? buildSculptureLink(origin, pathname, sr.sculpture_id) : '';
    const landLink = sr.parcel_id
      ? buildParcelShareUrl({
          origin,
          pathname,
          parcelId: sr.parcel_id,
          customName: srCustomName,
          compact: true
        })
      : '';
    const actionLabel = String(sr.action || 'land_action')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const rawSrAgent = String(sr.agent_name || '').trim();
    const isMobileDelegated = rawSrAgent.toLowerCase() === 'mobile-delegated-publish';
    const srReqBy = String(sr.requested_by || '').toLowerCase();
    const srIsAi = Boolean(
      !isMobileDelegated &&
        (srReqBy === 'agent' ||
          (srReqBy === 'guest_proposal' && rawSrAgent.includes(' via ')) ||
          (srReqBy !== 'guest_proposal' && Boolean(rawSrAgent)))
    );
    const parsedSrAgent = rawSrAgent.includes(' via ')
      ? rawSrAgent.split(' via ').slice(1).join(' via ').trim()
      : rawSrAgent;
    const srAttr = srIsAi
      ? resolveActorAttribution(
          {
            id: userId,
            pairedOwnerSub: primaryOwnerSub,
            pairedOwnerUsername: primaryOwnerUsername,
            pairedOwnerUserNumber: primaryOwnerUserNumber,
            pairedOwnerEmail: primaryOwnerEmails[0] || '',
            isAiPlaced: true,
            agentName: sanitizeAgentDisplayName(parsedSrAgent, primaryOwnerEmails),
            showAgentNames: effectiveShowAgentNames
          },
          { fallback: safeDisplayName, includeAt: true }
        )
      : null;
    actions.push({
      id: `sig-${sr.id}`,
      type: 'signed_action',
      icon: '✅',
      title: `Approved ${actionLabel}`,
      detail: [
        srLandName ? `Land: ${srLandName}` : '',
        srIsAi
          ? srAttr?.showAgentName && srAttr.agentName
            ? `AI: ${srAttr.agentName}`
            : `AI · ${srAttr?.primaryHandle || safeDisplayName}`
          : 'Signed on-account action'
      ]
        .filter(Boolean)
        .join(' · '),
      isAiPlaced: srIsAi,
      actorHandle: srAttr ? srAttr.displayHandle : safeDisplayName,
      collaboratorUsername: srAttr?.primaryUsername || '',
      collaboratorHandle: srAttr?.primaryHandle || '',
      collaboratorNote: srAttr?.collaboratorNote || '',
      showAgentName: Boolean(srAttr?.showAgentName),
      agentName: srAttr?.showAgentName ? srAttr.agentName : '',
      parcelId: sr.parcel_id || '',
      landDisplayName: srLandName,
      sculptureId: sr.sculpture_id || '',
      url: scLink || landLink,
      linkLabel: scLink ? 'View Sculpture' : landLink ? 'Open Land' : '',
      createdAt: sr.updated_at || sr.created_at
    });
  }

  actions.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const totalBlocks = sculptures.reduce((sum, sc) => sum + Number(sc.voxelCount || 0), 0);
  const baseXp = Number(xpRow?.xp || 0);
  const totalXp = baseXp > 0 ? baseXp : sculptures.length * 100;
  const avatarImage = String(userRow.avatar_image || '');
  const headerImage = String(userRow.header_image || '');
  const effectivePicture = avatarImage || '';

  const publicOrigin = origin || 'https://spray.land';
  const [
    snapshotStatus,
    snapshots,
    irlViewRows,
    irlQuestRows,
    irlSnapPrefRow,
    daoRow,
    govVotePropRow,
    activityRow,
    triggerLinkRow,
    physicalKeyRow,
    transportRow,
    chatMsgRow,
    pushPrefRow,
    triedFeatureIds
  ] = await Promise.all([
    isViewerOwner
      ? getSnapshotEligibilityStatus(db, {
          id: userId,
          username: publicHandle,
          walletAddress: userRow.wallet_address || '',
          payoutAddress: userRow.custom_payout_address || ''
        }).catch(() => null)
      : Promise.resolve(null),
    listUserSnapshots(db, { userSub: userId, publicUrl: publicOrigin }).catch(() => []),
    db
      .all(
        `SELECT DISTINCT UPPER(parcel_id) AS parcel_id
         FROM land_view_events
         WHERE viewer_key = ? AND view_type = 'in_person' AND parcel_id != ''`,
        [`u:${userId}`]
      )
      .catch(() => []),
    db
      .all(
        `SELECT DISTINCT UPPER(parcel_id) AS parcel_id
         FROM land_quest_completions
         WHERE artist_sub = ? AND parcel_id != ''`,
        [userId]
      )
      .catch(() => []),
    db
      .get(
        `SELECT visited_parcel_id FROM user_snapshot_prefs WHERE user_sub = ?`,
        [userId]
      )
      .catch(() => null),
    db
      .get(
        `SELECT (
           (SELECT COUNT(*) FROM land_daos WHERE activated_by_sub = ? OR original_landholder_sub = ?) +
           (SELECT COUNT(*) FROM land_dao_members WHERE user_sub = ? AND status = 'active')
         ) AS cnt`,
        [userId, userId, userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT (
           (SELECT COUNT(*) FROM proposal_queues WHERE proposer_sub = ? OR decision_by_sub = ?) +
           (SELECT COUNT(*) FROM land_dao_votes WHERE voter_sub = ?)
         ) AS cnt`,
        [userId, userId, userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT COUNT(*) AS cnt FROM land_activities WHERE created_by_sub = ?`,
        [userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT (
           (SELECT COUNT(*) FROM land_triggers WHERE created_by_sub = ?) +
           (SELECT COUNT(*) FROM entity_links WHERE created_by_sub = ?)
         ) AS cnt`,
        [userId, userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT (
           (SELECT COUNT(*) FROM physical_key_objects WHERE created_by_sub = ?) +
           (SELECT COUNT(*) FROM consensus_attestations WHERE observer_sub = ?)
         ) AS cnt`,
        [userId, userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT COUNT(*) AS cnt FROM transport_requests WHERE requested_by_sub = ?`,
        [userId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        `SELECT COUNT(*) AS cnt FROM sculpture_chat_messages WHERE sender_sub = ?`,
        [userId]
      )
      .catch(() => ({ cnt: 0 })),
    isViewerOwner
      ? db
          .get(
            `SELECT (
               COALESCE((SELECT browser_push_enabled FROM user_notification_prefs WHERE user_sub = ?), 0) +
               (SELECT COUNT(*) FROM user_push_subscriptions WHERE user_sub = ?)
             ) AS cnt`,
            [userId, userId]
          )
          .catch(() => ({ cnt: 0 }))
      : Promise.resolve({ cnt: 0 }),
    listUserTriedFeatures(db, userId)
  ]);

  const irlVisitedParcelSet = new Set();
  for (const r of irlViewRows || []) {
    const pid = String(r?.parcel_id || '').trim().toUpperCase();
    if (pid) irlVisitedParcelSet.add(pid);
  }
  for (const r of irlQuestRows || []) {
    const pid = String(r?.parcel_id || '').trim().toUpperCase();
    if (pid) irlVisitedParcelSet.add(pid);
  }
  const snapVisitedPid = String(irlSnapPrefRow?.visited_parcel_id || '').trim().toUpperCase();
  if (snapVisitedPid) irlVisitedParcelSet.add(snapVisitedPid);
  for (const snap of snapshots || []) {
    const pid = String(snap?.parcelId || '').trim().toUpperCase();
    if (pid) irlVisitedParcelSet.add(pid);
  }
  for (const sc of sculptures || []) {
    const pid = String(sc?.parcelId || '').trim().toUpperCase();
    if (pid && Number(sc?.polScore || 0) > 0) {
      irlVisitedParcelSet.add(pid);
    }
  }
  const landsVisitedIrl = irlVisitedParcelSet.size;
  const starredLands = await listUserStarredLands(db, userId, {
    origin: origin || 'https://spray.land'
  }).catch(() => []);

  return {
    isPrivate: false,
    ...(landsPartial ? { partialProfileRefresh: true } : {}),
    profile: {
      id: userId,
      userNumber,
      userNumberLabel: formatUserNumber(userNumber),
      username: publicHandle,
      displayName: safeDisplayName,
      bio: userRow.bio || '',
      picture: effectivePicture,
      avatarImage,
      headerImage,
      walletAddress: userRow.custom_payout_address || userRow.wallet_address || '',
      accountType,
      isAiPlaced: accountType === 'agent',
      collaboratorSub: profileAttribution?.primarySub || '',
      collaboratorUsername: profileAttribution?.primaryUsername || '',
      collaboratorHandle: profileAttribution?.primaryHandle || '',
      collaboratorNote: profileAttribution?.collaboratorNote || '',
      joinedAt: userRow.created_at,
      profilePublic: isProfilePublic,
      showAgentNames,
      showActivitiesMenu,
      showGovernanceMenu,
      ...(isViewerOwner && userRow.email ? { email: String(userRow.email) } : {}),
      isPrivate: false,
      profileUrl:
        publicHandle && isProfilePublic
          ? buildPublicProfileUrl({ origin, pathname, username: publicHandle })
          : ''
    },
    stats: {
      landCount: ownedLands.length,
      contributedLandCount: contributedLands.length,
      starredLandCount: starredLands.length,
      sculptureCount: sculptures.length,
      activeListingCount: listings.length,
      questCount: quests.length,
      landsVisitedIrl,
      actionCount: actions.length,
      snapshotCount: snapshots.length,
      daoCount: Number(daoRow?.cnt || 0),
      govProposalCount: Number(govVotePropRow?.cnt || 0),
      activityCount: Number(activityRow?.cnt || 0),
      triggerOrLinkCount: Number(triggerLinkRow?.cnt || 0),
      physicalKeyCount: Number(physicalKeyRow?.cnt || 0),
      transportCount: Number(transportRow?.cnt || 0),
      chatMessageCount: Number(chatMsgRow?.cnt || 0),
      ...(isViewerOwner ? { browserPushEnabled: Number(pushPrefRow?.cnt || 0) > 0 } : {}),
      triedFeatureCount: Array.isArray(triedFeatureIds) ? triedFeatureIds.length : 0,
      totalBlocks,
      awakenedLands: ownedLands.filter((l) => l.stewardStatus === 'awakened').length,
      totalXp
    },
    triedFeatureIds: Array.isArray(triedFeatureIds) ? triedFeatureIds : [],
    lands: ownedLands,
    contributedLands,
    starredLands,
    sculptures,
    listings,
    quests,
    actions: actions.slice(0, 30),
    snapshots,
    snapshotStatus
  };
}
