import {
  computeDynamicWeightedScore,
  getAllProfileFeatureMilestones,
  getCatalogMetadata
} from './featureCatalog.mjs';
import { detectProhibitedContent, sanitizeAndValidateText } from './textGuard.mjs';

export const USERNAME_MIN_LEN = 3;
export const USERNAME_MAX_LEN = 24;
export const BIO_MAX_LEN = 280;
export const MAX_AVATAR_DATA_URL_LEN = 450_000;
export const MAX_HEADER_DATA_URL_LEN = 850_000;
export const MAX_PROFILE_IMAGE_URL_LEN = 512;

export const PROFILE_HEADER_PRESETS = [
  {
    id: 'cyber-grid',
    token: 'preset:cyber-grid',
    label: 'Cyber Grid',
    background:
      'radial-gradient(circle at 20% 25%, rgba(0, 245, 212, 0.38), transparent 52%), radial-gradient(circle at 82% 20%, rgba(0, 187, 249, 0.34), transparent 50%), linear-gradient(135deg, #071224 0%, #0d1f3a 52%, #091426 100%)'
  },
  {
    id: 'neon-skyline',
    token: 'preset:neon-skyline',
    label: 'Neon Skyline',
    background:
      'radial-gradient(circle at 18% 28%, rgba(255, 62, 127, 0.44), transparent 52%), radial-gradient(circle at 84% 24%, rgba(0, 245, 212, 0.36), transparent 52%), linear-gradient(135deg, #160926 0%, #1d1140 50%, #091d30 100%)'
  },
  {
    id: 'sunset-voxel',
    token: 'preset:sunset-voxel',
    label: 'Sunset Voxel',
    background:
      'radial-gradient(circle at 22% 22%, rgba(255, 183, 3, 0.44), transparent 52%), radial-gradient(circle at 80% 35%, rgba(255, 77, 109, 0.42), transparent 54%), linear-gradient(135deg, #211026 0%, #341638 52%, #131126 100%)'
  },
  {
    id: 'emerald-mesh',
    token: 'preset:emerald-mesh',
    label: 'Emerald Mesh',
    background:
      'radial-gradient(circle at 24% 24%, rgba(16, 185, 129, 0.45), transparent 52%), radial-gradient(circle at 78% 70%, rgba(0, 245, 212, 0.3), transparent 55%), linear-gradient(135deg, #061b17 0%, #0a2b25 52%, #071521 100%)'
  },
  {
    id: 'gold-monolith',
    token: 'preset:gold-monolith',
    label: 'Gold Monolith',
    background:
      'radial-gradient(circle at 76% 24%, rgba(255, 209, 102, 0.42), transparent 50%), radial-gradient(circle at 18% 72%, rgba(245, 158, 11, 0.28), transparent 52%), linear-gradient(135deg, #141219 0%, #241c13 52%, #0d111d 100%)'
  },
  {
    id: 'midnight-wave',
    token: 'preset:midnight-wave',
    label: 'Midnight Wave',
    background:
      'radial-gradient(circle at 22% 28%, rgba(99, 102, 241, 0.45), transparent 52%), radial-gradient(circle at 80% 30%, rgba(56, 189, 248, 0.34), transparent 52%), linear-gradient(135deg, #090d1f 0%, #141e42 52%, #0a1428 100%)'
  }
];

const HEADER_PRESET_MAP = new Map(PROFILE_HEADER_PRESETS.map((p) => [p.token, p]));
const RASTER_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+=*$/;
const BLOCKED_IMAGE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|172\.(1[6-9]|2\d|3[01])\.)/i;

export const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'agent',
  'agents',
  'api',
  'app',
  'auth',
  'graffiland',
  'help',
  'home',
  'info',
  'land',
  'lands',
  'leaderboard',
  'leaders',
  'login',
  'logout',
  'map',
  'market',
  'marketplace',
  'mcp',
  'me',
  'mod',
  'moderator',
  'official',
  'owner',
  'parcel',
  'parcels',
  'profile',
  'profiles',
  'quest',
  'quests',
  'root',
  'sculpture',
  'sculptures',
  'settings',
  'signin',
  'signup',
  'staff',
  'support',
  'system',
  'terms',
  'user',
  'users',
  'wallet'
]);

/**
 * Normalize a raw username input (strip leading @, trim, lowercase).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeUsername(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

/**
 * Validate username format & reserved-word policy.
 * Allowed: 3-24 chars, lowercase letters/digits, optional _ or - inside,
 * must start and end with a letter or digit, no consecutive __ or --.
 * @param {string} raw
 * @returns {{ ok: boolean, username: string, error: string, policyViolation?: boolean }}
 */
export function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!username) {
    return { ok: false, username: '', error: 'Username is required.' };
  }
  if (username.length < USERNAME_MIN_LEN) {
    return {
      ok: false,
      username,
      error: `Username must be at least ${USERNAME_MIN_LEN} characters.`
    };
  }
  if (username.length > USERNAME_MAX_LEN) {
    return {
      ok: false,
      username,
      error: `Username must be ${USERNAME_MAX_LEN} characters or fewer.`
    };
  }
  if (!/^[a-z0-9][a-z0-9_-]*[a-z0-9]$/.test(username)) {
    return {
      ok: false,
      username,
      error:
        'Use letters, numbers, underscores (_) or hyphens (-), starting and ending with a letter or number.'
    };
  }
  if (/[_-]{2,}/.test(username)) {
    return {
      ok: false,
      username,
      error: 'Avoid consecutive underscores or hyphens.'
    };
  }
  if (RESERVED_USERNAMES.has(username)) {
    return {
      ok: false,
      username,
      error: 'That username is reserved. Please choose another.'
    };
  }
  const policyCheck = detectProhibitedContent(username, { allowUrls: false });
  if (!policyCheck.ok) {
    return {
      ok: false,
      username,
      policyViolation: true,
      error: policyCheck.reason
    };
  }
  return { ok: true, username, error: '' };
}

/**
 * Validate & sanitize user bio text.
 * @param {string} raw
 * @returns {{ ok: boolean, bio: string, error: string, policyViolation?: boolean }}
 */
export function validateBio(raw) {
  const checked = sanitizeAndValidateText(raw, {
    fieldLabel: 'Bio',
    minLen: 0,
    maxLen: BIO_MAX_LEN,
    singleLine: false,
    allowEmpty: true,
    allowUrls: false
  });
  if (!checked.ok) {
    const rawTrimmed = String(raw ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .trim();
    const error =
      checked.category === 'length'
        ? `Bio must be ${BIO_MAX_LEN} characters or fewer (${rawTrimmed.length}/${BIO_MAX_LEN}).`
        : checked.error;
    return {
      ok: false,
      bio: checked.value,
      error,
      policyViolation: Boolean(checked.policyViolation)
    };
  }
  return { ok: true, bio: checked.value, error: '', policyViolation: false };
}

/**
 * Generate a clean, valid initial username suggestion from a display name.
 * NEVER derives or exposes the user's email address or email local-part prefix.
 * @param {string} [name]
 * @param {string} [email]
 * @returns {string}
 */
export function suggestUsernameFromName(name = '', email = '') {
  const rawName = String(name || '').trim();
  const emailStr = String(email || '').trim().toLowerCase();
  const emailPrefix = emailStr.includes('@') ? emailStr.slice(0, emailStr.indexOf('@')).trim() : '';
  const nameLower = rawName.toLowerCase();
  const isUnsafeName =
    !rawName ||
    rawName.includes('@') ||
    (emailPrefix && nameLower === emailPrefix) ||
    nameLower === 'creator' ||
    nameLower === 'artist';
  const source = isUnsafeName ? 'creator' : rawName;
  let slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .replace(/[_-]{2,}/g, '_')
    .slice(0, 20);
  if (slug.length < USERNAME_MIN_LEN) {
    slug = `${slug || 'creator'}_art`.slice(0, 20);
  }
  if (RESERVED_USERNAMES.has(slug)) {
    slug = `${slug}_irl`.slice(0, USERNAME_MAX_LEN);
  }
  return slug;
}

/**
 * Build a shareable public profile URL (`?u=<username>`).
 * @param {{ origin?: string, pathname?: string, username?: string }} [options]
 * @returns {string}
 */
export function buildPublicProfileUrl({ origin = '', pathname = '/', username = '' } = {}) {
  const handle = normalizeUsername(username);
  if (!handle) return '';
  const cleanPath = pathname && pathname.startsWith('/') ? pathname : `/${pathname || ''}`;
  const query = `?u=${encodeURIComponent(handle)}`;
  if (!origin) return `${cleanPath}${query}`;
  return `${origin.replace(/\/+$/, '')}${cleanPath}${query}`;
}

/**
 * Build a shareable public URL targeting a specific scored AI agent on a user's public profile
 * (`?u=<username>&agent=<agentKey>`). Never accepts or embeds raw `GLP-...` pairing codes.
 * @param {{ origin?: string, pathname?: string, username?: string, agentKey?: string }} [options]
 * @returns {string}
 */
export function buildPublicAgentRatingUrl({
  origin = '',
  pathname = '/',
  username = '',
  agentKey = ''
} = {}) {
  const baseUrl = buildPublicProfileUrl({ origin, pathname, username });
  if (!baseUrl) return '';
  const cleanKey = String(agentKey || '').trim();
  if (!cleanKey || /^glp-/i.test(cleanKey) || !/^[a-z0-9_-]{4,48}$/i.test(cleanKey)) {
    return baseUrl;
  }
  return `${baseUrl}&agent=${encodeURIComponent(cleanKey)}`;
}

/**
 * Extract an optional selected agent public key from URL query params (`?agent=`).
 * @param {string} search
 * @returns {string}
 */
export function parseAgentParamFromLocation(search = '') {
  try {
    const sp = new URLSearchParams(String(search || ''));
    const raw = String(sp.get('agent') || '').trim();
    if (!raw || /^glp-/i.test(raw) || !/^[a-z0-9_-]{4,48}$/i.test(raw)) return '';
    return raw;
  } catch {
    return '';
  }
}

/**
 * Extract a requested public profile handle from URL query params (`?u=` or `?profile=`).
 * @param {string} search
 * @returns {string}
 */
export function parseProfileParamFromLocation(search = '') {
  try {
    const sp = new URLSearchParams(String(search || ''));
    const raw = sp.get('u') || sp.get('profile') || '';
    return String(raw).trim().replace(/^@+/, '');
  } catch {
    return '';
  }
}

/**
 * Format a positive sequential member number cleanly (e.g. 1 -> "#0001", 42 -> "#0042", 12345 -> "#12345").
 * @param {number | string | null | undefined} num
 * @returns {string}
 */
export function formatUserNumber(num) {
  const n = Math.floor(Number(num));
  if (!Number.isFinite(n) || n <= 0) return '';
  return `#${String(n).padStart(4, '0')}`;
}

/**
 * Resolve a `preset:...` header token to its preset definition, or null if not a preset.
 * @param {string} raw
 */
export function findHeaderPreset(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return PROFILE_HEADER_PRESETS[0];
  return HEADER_PRESET_MAP.get(clean) || null;
}

/**
 * Validate and sanitize a user bio image (avatar) or profile header background.
 * Allows empty string (reset to default), curated `preset:<id>` tokens (header only),
 * strict base64 raster data URLs (PNG/JPEG/WebP — SVG explicitly blocked), or public HTTPS image URLs.
 * @param {string} raw
 * @param {{ kind?: 'avatar' | 'header' }} [options]
 * @returns {{ ok: boolean, value: string, format: 'none' | 'preset' | 'data-url' | 'https', error: string }}
 */
export function validateProfileImage(raw, { kind = 'avatar' } = {}) {
  const val = String(raw ?? '').trim();
  const label = kind === 'header' ? 'Profile header' : 'Bio image';

  if (!val) {
    return { ok: true, value: '', format: 'none', error: '' };
  }

  if (val.toLowerCase().startsWith('preset:')) {
    if (kind !== 'header') {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: 'Presets are only available for the profile header.'
      };
    }
    const preset = HEADER_PRESET_MAP.get(val.toLowerCase());
    if (!preset) {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: 'Unknown profile header background preset.'
      };
    }
    return { ok: true, value: preset.token, format: 'preset', error: '' };
  }

  if (/^data:/i.test(val)) {
    if (/^data:image\/svg/i.test(val)) {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} must be PNG, JPEG, or WebP (SVG uploads are not allowed).`
      };
    }
    const maxLen = kind === 'header' ? MAX_HEADER_DATA_URL_LEN : MAX_AVATAR_DATA_URL_LEN;
    if (val.length > maxLen) {
      const kb = Math.round(maxLen / 1024);
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} is too large (max ~${kb} KB encoded). Try a smaller or cropped image.`
      };
    }
    if (!RASTER_DATA_URL_RE.test(val)) {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} must be a valid PNG, JPEG, or WebP image.`
      };
    }
    return { ok: true, value: val, format: 'data-url', error: '' };
  }

  if (/^\/api\/(media|snapshots)\//i.test(val)) {
    if (
      val.length > MAX_PROFILE_IMAGE_URL_LEN ||
      /\s/.test(val) ||
      val.includes('..') ||
      val.includes('\\') ||
      /\.svg($|[?#])/i.test(val)
    ) {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} path is invalid.`
      };
    }
    return { ok: true, value: val, format: 'https', error: '' };
  }

  if (/^https:\/\//i.test(val)) {
    if (val.length > MAX_PROFILE_IMAGE_URL_LEN || /\s/.test(val)) {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} URL must be a valid public HTTPS URL under ${MAX_PROFILE_IMAGE_URL_LEN} characters.`
      };
    }
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== 'https:' || !parsed.hostname || BLOCKED_IMAGE_HOST_RE.test(parsed.hostname)) {
        return {
          ok: false,
          value: '',
          format: 'none',
          error: `${label} URL must point to a public HTTPS image host.`
        };
      }
      return { ok: true, value: parsed.toString(), format: 'https', error: '' };
    } catch {
      return {
        ok: false,
        value: '',
        format: 'none',
        error: `${label} URL is invalid.`
      };
    }
  }

  return {
    ok: false,
    value: '',
    format: 'none',
    error: `${label} must be an uploaded PNG/JPEG/WebP image${kind === 'header' ? ', a background preset,' : ''} or an HTTPS image URL.`
  };
}

/**
 * Dynamic SPRAY.LAND feature milestones (core + governance + interactive + auto-discovered
 * merged releases), always normalized to sum to exactly 100 points.
 */
export const PROFILE_FEATURE_MILESTONES = Object.freeze(getAllProfileFeatureMilestones());

/**
 * Computes a transparent 0–100 Feature Rating across EVERY active SPRAY.LAND feature
 * (core + governance + interactive + newly merged releases from generatedChangelog.mjs).
 * Whenever a new feature ships and is added to the catalog, total features grow and prior
 * 100/100 scores automatically scale down until the user tries the new feature.
 *
 * @param {{
 *   profile?: any,
 *   stats?: any,
 *   lands?: any[],
 *   sculptures?: any[],
 *   listings?: any[],
 *   quests?: any[],
 *   snapshots?: any[],
 *   actions?: any[],
 *   localActions?: any[],
 *   triedFeatureIds?: string[],
 *   lastViewed?: any[],
 *   extraMilestones?: any[] | null
 * }} [params]
 */
export function computeProfileFeatureScore({
  profile = null,
  stats = null,
  lands = [],
  sculptures = [],
  listings = [],
  quests = [],
  snapshots = [],
  actions = [],
  localActions = [],
  triedFeatureIds: syncedTriedFeatureIds = [],
  lastViewed = [],
  extraMilestones = null
} = {}) {
  const milestones = Array.isArray(extraMilestones)
    ? getAllProfileFeatureMilestones(extraMilestones)
    : getAllProfileFeatureMilestones();
  const safeLands = Array.isArray(lands) ? lands : [];
  const safeSculptures = Array.isArray(sculptures) ? sculptures : [];
  const safeListings = Array.isArray(listings) ? listings : [];
  const safeQuests = Array.isArray(quests) ? quests : [];
  const safeSnapshots = Array.isArray(snapshots) ? snapshots : [];
  const allActions = [
    ...(Array.isArray(actions) ? actions : []),
    ...(Array.isArray(localActions) ? localActions : [])
  ];
  const safeViewed = Array.isArray(lastViewed) ? lastViewed : [];

  const actionText = (act) =>
    `${act?.type || ''} ${act?.title || ''} ${act?.detail || ''} ${act?.featureId || ''}`.toLowerCase();
  const hasActionMatching = (re) => allActions.some((a) => re.test(actionText(a)));
  const triedFeatureIds = new Set([
    ...allActions
      .map((a) => String(a?.featureId || (a?.type === 'tried_feature' ? a?.detail || '' : '')).trim().toLowerCase())
      .filter(Boolean),
    ...(Array.isArray(syncedTriedFeatureIds) ? syncedTriedFeatureIds : [])
      .map((id) => String(id || '').trim().toLowerCase())
      .filter(Boolean),
    ...(Array.isArray(stats?.triedFeatureIds) ? stats.triedFeatureIds : [])
      .map((id) => String(id || '').trim().toLowerCase())
      .filter(Boolean)
  ]);

  const landCount = Math.max(Number(stats?.landCount || 0), safeLands.length);
  const sculptureCount = Math.max(Number(stats?.sculptureCount || 0), safeSculptures.length);
  const totalBlocks = Number(stats?.totalBlocks || 0);
  const awakenedLands = Number(stats?.awakenedLands || 0);
  const activeListingCount = Math.max(Number(stats?.activeListingCount || 0), safeListings.length);
  const questCount = Math.max(Number(stats?.questCount || 0), safeQuests.length);
  const snapshotCount = Math.max(Number(stats?.snapshotCount || 0), safeSnapshots.length);
  const daoCount = Number(stats?.daoCount || 0);
  const govProposalCount = Number(stats?.govProposalCount || 0);
  const activityCount = Number(stats?.activityCount || 0);
  const triggerOrLinkCount = Number(stats?.triggerOrLinkCount || 0);
  const physicalKeyCount = Number(stats?.physicalKeyCount || 0);
  const transportCount = Number(stats?.transportCount || 0);
  const chatMessageCount = Number(stats?.chatMessageCount || 0);
  const browserPushEnabled = Boolean(stats?.browserPushEnabled);

  const checks = {
    profile_setup: Boolean(
      profile?.username &&
        (String(profile?.bio || '').trim() ||
          String(profile?.avatarImage || '').trim() ||
          (String(profile?.headerImage || '').trim() &&
            String(profile?.headerImage || '').trim() !== 'preset:cyber-grid') ||
          hasActionMatching(/update_profile/))
    ),
    own_land: Boolean(
      landCount >= 1 || hasActionMatching(/\b(mint_land|claim_land|create_land|claim parcel)\b/)
    ),
    publish_art: Boolean(
      sculptureCount >= 1 ||
        totalBlocks >= 1 ||
        hasActionMatching(/\b(publish|create_sculpture|sculpt|paint)\b/)
    ),
    place_3d_model: Boolean(
      safeSculptures.some(
        (sc) => sc?.modelType === 'custom-3d' || Boolean(sc?.customModel?.format)
      ) || hasActionMatching(/\b(model|catalog|glb|gltf|obj|stl|ply|3d item|3d model)\b/)
    ),
    irl_permanent: Boolean(
      awakenedLands >= 1 ||
        safeLands.some(
          (l) =>
            l?.stewardStatus === 'awakened' ||
            l?.expiration?.state === 'permanent' ||
            Boolean(l?.hadHumanInteraction)
        ) ||
        hasActionMatching(/\b(check[_ -]?in|awaken|irl visit|in-person)\b/)
    ),
    explore_lands: Boolean(
      safeViewed.length >= 1 ||
        landCount >= 2 ||
        hasActionMatching(/\b(view|visit|inspect|explore|map|navigate|recent)\b/)
    ),
    agent_collab: Boolean(
      profile?.accountType === 'agent' ||
        allActions.some((a) => a?.type === 'signed_action') ||
        hasActionMatching(/\b(agent|mcp|pair|signed_action|approved)\b/)
    ),
    manage_land: Boolean(
      safeLands.some(
        (l) =>
          Boolean(String(l?.customName || '').trim()) ||
          Boolean(String(l?.curationNote || l?.description || '').trim())
      ) || hasActionMatching(/\b(manage|rename|update_land|land settings|curation)\b/)
    ),
    quests_or_builder: Boolean(
      questCount >= 1 ||
        sculptureCount >= 3 ||
        totalBlocks >= 50 ||
        hasActionMatching(/\b(quest)\b/)
    ),
    market_or_share: Boolean(
      activeListingCount >= 1 ||
        hasActionMatching(/\b(list|listing|buy|sale|market|share|copied|copy)\b/)
    ),
    gov_dao: Boolean(
      daoCount >= 1 || hasActionMatching(/\b(dao|activate_dao|join_dao|governance_dao|co-curator)\b/)
    ),
    gov_proposal_vote: Boolean(
      govProposalCount >= 1 ||
        hasActionMatching(/\b(proposal|vote|ballot|gov_vote|cast_vote|governance_vote)\b/)
    ),
    interactive_activity: Boolean(
      activityCount >= 1 ||
        hasActionMatching(/\b(activity|land_activity|deploy_activity|starter_game|scavenger)\b/)
    ),
    interactive_triggers: Boolean(
      triggerOrLinkCount >= 1 ||
        hasActionMatching(/\b(trigger|entity_link|attach_link|proximity_trigger|media_link)\b/)
    ),
    physical_keys: Boolean(
      physicalKeyCount >= 1 ||
        hasActionMatching(/\b(physical_key|consensus_attest|consensus_session|visual_key)\b/)
    ),
    land_transport: Boolean(
      transportCount >= 1 ||
        hasActionMatching(/\b(transport|transport_request|move_between_lands)\b/)
    ),
    live_land_chat: Boolean(
      chatMessageCount >= 1 ||
        hasActionMatching(/\b(land_chat|chat_message|on-land chat|chat_lounge)\b/)
    ),
    camera_snapshot: Boolean(
      snapshotCount >= 1 ||
        hasActionMatching(/\b(snapshot|camera_snapshot|screenshot_ready)\b/)
    ),
    push_alerts: Boolean(
      browserPushEnabled ||
        hasActionMatching(/\b(browser_push|web_push|push_enabled|push_alerts)\b/)
    )
  };

  const weighted = computeDynamicWeightedScore(milestones, (item) => {
    const idLower = String(item.id || '').toLowerCase();
    const requiredVersion = Math.max(1, Math.floor(Number(item.version || 1)));
    const versionTag = `${idLower}@v${requiredVersion}`;
    const hasCurrentVersionTag = triedFeatureIds.has(versionTag);
    const hasBaseDone = Boolean(
      item.isAutoRelease
        ? triedFeatureIds.has(idLower) ||
            hasActionMatching(
              new RegExp(`\\b${idLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
            )
        : checks[item.id]
    );
    if (requiredVersion > 1) {
      const canSatisfyVersion = item.isAutoRelease
        ? hasCurrentVersionTag
        : hasBaseDone && hasCurrentVersionTag;
      if (canSatisfyVersion) return { done: true, completedVersion: requiredVersion };
      if (hasBaseDone) return { done: true, completedVersion: 1 };
      return false;
    }
    return hasBaseDone || hasCurrentVersionTag;
  });
  const meta = getCatalogMetadata();

  return {
    ...weighted,
    lastUpdated: meta.latestCommitDate || ''
  };
}
