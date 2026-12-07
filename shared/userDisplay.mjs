/**
 * Shared public identity and AI-agent attribution helpers.
 *
 * Enforces the platform privacy rules:
 *  1. Human users are ALWAYS displayed by their chosen `@username` (never by raw
 *     Google first/last name, email address, or email local-part prefix) and custom
 *     profile icon (never raw Gmail / Google avatar URLs).
 *  2. Paired AI agents ALWAYS display the primary human account holder's `@username`
 *     alongside an `AI` label by default — NEVER the raw agent name — unless the
 *     human owner explicitly enables `showAgentNames` in profile settings.
 *  3. Unpaired AI agents display `AI Agent` by default unless `showAgentNames` is enabled.
 */

const EMAIL_LIKE_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const INTERNAL_AGENT_LABELS = new Set(['mobile-delegated-publish']);
const GENERIC_AGENT_FALLBACKS = new Set(['ai agent', 'paired agent', 'agent', 'paired-agent']);

export function isRawGoogleAvatarUrl(url) {
  const s = String(url || '').trim().toLowerCase();
  if (!s) return false;
  return (
    s.includes('googleusercontent.com') ||
    s.includes('lh3.google.com') ||
    s.includes('lh4.google.com') ||
    s.includes('lh5.google.com') ||
    s.includes('lh6.google.com')
  );
}

/**
 * Extracts the lowercased local-part prefix before `@` from an email address.
 * @param {any} email
 * @returns {string}
 */
export function extractEmailLocalPart(email) {
  const s = String(email || '').trim().toLowerCase();
  if (!s || !s.includes('@')) return '';
  const atIdx = s.indexOf('@');
  if (atIdx <= 0) return '';
  return s.slice(0, atIdx).trim();
}

/**
 * Returns true if `value` is an email address, contains an internal `@`,
 * or exactly matches any provided account email's local-part prefix.
 * @param {any} value
 * @param {string | string[]} [emails]
 * @returns {boolean}
 */
export function isEmailLikeOrPrefix(value, emails = []) {
  const s = String(value || '').trim();
  if (!s) return false;
  if (EMAIL_LIKE_RE.test(s)) return true;
  // Allow a single leading `@` (public handle), reject any `@` inside the string
  const stripped = s.replace(/^@+/, '');
  if (!stripped || stripped.includes('@')) return true;
  const lower = stripped.toLowerCase();
  const list = Array.isArray(emails) ? emails : [emails];
  for (const em of list) {
    const local = extractEmailLocalPart(em);
    if (local && lower === local) return true;
  }
  return false;
}

/**
 * Cleans an AI agent's display name for opt-in visibility (`showAgentNames: true`).
 * Rejects email addresses, email prefixes, raw `agent:0x...` IDs, `@handles`, and internal tags.
 * @param {any} rawName
 * @param {string | string[]} [emails]
 * @returns {string}
 */
export function sanitizeAgentDisplayName(rawName, emails = []) {
  const raw = String(rawName || '')
    .replace(/^🤖\s*/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  if (raw.startsWith('@')) return '';
  if (/^agent:/i.test(raw)) return '';
  if (isEmailLikeOrPrefix(raw, emails)) return '';
  const lower = raw.toLowerCase();
  if (INTERNAL_AGENT_LABELS.has(lower)) return '';
  if (GENERIC_AGENT_FALLBACKS.has(lower)) return '';
  return raw.slice(0, 48);
}

/**
 * Returns only safe, user-chosen avatar URLs/data-URIs (never raw Gmail photos).
 * @param {any} input
 * @returns {string}
 */
export function resolveSafeUserAvatar(input) {
  if (!input) return '';
  if (typeof input === 'string') {
    const clean = input.trim();
    if (!clean || isRawGoogleAvatarUrl(clean)) return '';
    return clean;
  }
  const candidates = [
    input.pairedOwnerAvatar,
    input.paired_owner_avatar,
    input.collaboratorAvatar,
    input.collaborator_avatar,
    input.avatarImage,
    input.avatar_image,
    input.creatorAvatar,
    input.creator_avatar,
    input.stewardAvatar,
    input.steward_avatar,
    input.editorAvatar,
    input.editor_avatar,
    input.sellerAvatar,
    input.seller_avatar,
    input.senderAvatar,
    input.sender_avatar,
    input.picture
  ];
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && !isRawGoogleAvatarUrl(clean)) {
      return clean;
    }
  }
  return '';
}

function normalizeHandleToken(raw) {
  const clean = String(raw || '').trim().replace(/^@+/, '');
  if (!clean) return '';
  if (EMAIL_LIKE_RE.test(clean) || clean.includes('@')) return '';
  // Reject values with spaces or quotes — valid SPRAY.LAND usernames are 3-24 chars [a-z0-9_]
  if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(clean)) return '';
  return clean;
}

function readActorSub(input) {
  if (!input || typeof input !== 'object') return '';
  return String(
    input.id ||
      input.userId ||
      input.creatorSub ||
      input.creator_sub ||
      input.stewardSub ||
      input.steward_sub ||
      input.ownerSub ||
      input.owner_sub ||
      input.editorSub ||
      input.editor_sub ||
      input.sellerSub ||
      input.seller_sub ||
      input.senderSub ||
      input.sender_sub ||
      ''
  ).trim();
}

/**
 * Detects whether a user record, sculpture, parcel, or action represents an AI agent
 * or was placed by a paired AI agent.
 * @param {any} input
 * @returns {boolean}
 */
export function isAgentAccount(input) {
  if (!input || typeof input !== 'object') return false;
  if (
    input.isAgent === true ||
    input.isAiPlaced === true ||
    input.is_ai_placed === true ||
    Number(input.is_ai_placed || 0) === 1
  ) {
    return true;
  }
  const roleToken = String(
    input.accountType || input.stewardType || input.steward_type || input.actorType || ''
  )
    .trim()
    .toLowerCase();
  if (roleToken === 'agent') return true;
  const editorToken = String(input.editorRole || input.editor_role || '')
    .trim()
    .toLowerCase();
  if (editorToken === 'agent') return true;
  const layerRole = String(input.layerRole || input.layer_role || '')
    .trim()
    .toLowerCase();
  if (layerRole === 'steward_stage') return true;
  if (String(input.layerAgentId || input.layer_agent_id || '').trim()) return true;
  if (sanitizeAgentDisplayName(input.layerAgentName || input.layer_agent_name || '')) return true;
  const sub = readActorSub(input);
  return sub.startsWith('agent:');
}

/**
 * Resolves full privacy-safe public attribution for any human or AI-placed item.
 *
 * - Default (`showAgentNames` = false): paired agents display the human collaborator's
 *   `@username` (or `Creator #N` / `Creator`) with `isAiPlaced: true` and a collaborator
 *   tooltip note; `agentName` is returned as `''` so raw agent names cannot leak.
 * - Opt-in (`showAgentNames` = true): displays the sanitized registered agent name with
 *   `isAiPlaced: true` while still identifying the human collaborator in `primaryHandle`
 *   and `collaboratorNote`.
 * - Never returns raw emails, email local-part prefixes, or Google first/last names.
 *
 * @param {any} input
 * @param {{ fallback?: string, includeAt?: boolean }} [options]
 */
export function resolveActorAttribution(
  input,
  { fallback = 'Creator', includeAt = true } = {}
) {
  const cleanFallback = String(fallback || 'Creator').trim() || 'Creator';
  const empty = {
    displayHandle: cleanFallback,
    isAiPlaced: false,
    isAgent: false,
    primarySub: '',
    primaryUsername: '',
    primaryHandle: '',
    agentName: '',
    showAgentName: false,
    collaboratorNote: '',
    avatar: ''
  };

  if (!input) return empty;

  if (typeof input === 'string') {
    const raw = input.trim();
    if (!raw || EMAIL_LIKE_RE.test(raw)) return empty;
    if (raw.startsWith('@')) {
      const token = normalizeHandleToken(raw);
      if (token) {
        const handle = includeAt ? `@${token}` : token;
        return {
          ...empty,
          displayHandle: handle,
          primaryUsername: token,
          primaryHandle: handle
        };
      }
    }
    return empty;
  }

  const emails = [
    input.email,
    input.ownerEmail,
    input.owner_email,
    input.creatorEmail,
    input.creator_email,
    input.pairedOwnerEmail,
    input.paired_owner_email,
    input.collaboratorEmail,
    input.collaborator_email
  ].filter(Boolean);

  const sub = readActorSub(input);
  const subIsAgent = sub.startsWith('agent:');
  const ai = isAgentAccount(input);

  const showAgentNamesPref = Boolean(
    input.showAgentNames === true ||
      input.showAgentName === true ||
      Number(input.show_agent_names || 0) === 1 ||
      Number(input.show_agent_name || 0) === 1 ||
      Number(input.pairedOwnerShowAgentNames || 0) === 1 ||
      Number(input.paired_owner_show_agent_names || 0) === 1 ||
      Number(input.ownerShowAgentNames || 0) === 1 ||
      Number(input.owner_show_agent_names || 0) === 1
  );

  const pairedSubCandidate = String(
    input.pairedOwnerSub ||
      input.paired_owner_sub ||
      input.collaboratorSub ||
      input.collaborator_sub ||
      input.primarySub ||
      input.primary_sub ||
      ''
  ).trim();
  const primarySub =
    pairedSubCandidate && !pairedSubCandidate.startsWith('agent:')
      ? pairedSubCandidate
      : !subIsAgent && sub
      ? sub
      : '';

  const directUsername = normalizeHandleToken(
    input.username ||
      input.creatorUsername ||
      input.creator_username ||
      input.stewardUsername ||
      input.steward_username ||
      input.ownerUsername ||
      input.owner_username ||
      input.editorUsername ||
      input.editor_username ||
      input.sellerUsername ||
      input.seller_username ||
      input.senderUsername ||
      input.sender_username ||
      ''
  );
  const pairedUsername = normalizeHandleToken(
    input.pairedOwnerUsername ||
      input.paired_owner_username ||
      input.collaboratorUsername ||
      input.collaborator_username ||
      input.primaryUsername ||
      input.primary_username ||
      ''
  );

  const storedNameCandidates = [
    input.creatorName,
    input.creator_name,
    input.stewardName,
    input.steward_name,
    input.editorName,
    input.editor_name,
    input.sellerName,
    input.seller_name,
    input.authorName,
    input.displayName,
    input.name
  ];
  let legacyAtToken = '';
  for (const cand of storedNameCandidates) {
    const str = String(cand || '').trim();
    if (str.startsWith('@') && !str.slice(1).includes('@')) {
      const token = normalizeHandleToken(str);
      if (token) {
        legacyAtToken = token;
        break;
      }
    }
  }

  const primaryUsername = pairedUsername || directUsername || legacyAtToken;

  const primaryUserNumber = Number(
    input.pairedOwnerUserNumber ||
      input.paired_owner_user_number ||
      input.collaboratorUserNumber ||
      input.collaborator_user_number ||
      (!subIsAgent
        ? input.userNumber || input.user_number || input.creatorUserNumber || input.creator_user_number
        : 0) ||
      0
  );

  let primaryHandle = '';
  if (primaryUsername) {
    primaryHandle = includeAt ? `@${primaryUsername}` : primaryUsername;
  } else if (Number.isFinite(primaryUserNumber) && primaryUserNumber > 0) {
    primaryHandle = `Creator #${Math.floor(primaryUserNumber)}`;
  } else if (primarySub) {
    primaryHandle = cleanFallback;
  }

  let cleanAgentName = '';
  if (ai) {
    const agentCandidates = [
      input.agentName,
      input.agent_name,
      input.layerAgentName,
      input.layer_agent_name,
      input.pairedAgentName,
      input.paired_agent_name,
      input.registeredAgentName,
      input.registered_agent_name,
      ...(subIsAgent ||
      String(input.stewardType || input.steward_type || '').toLowerCase() === 'agent' ||
      String(input.accountType || '').toLowerCase() === 'agent' ||
      input.isAgent === true
        ? storedNameCandidates
        : [])
    ];
    for (const cand of agentCandidates) {
      const cleaned = sanitizeAgentDisplayName(cand, emails);
      if (cleaned) {
        cleanAgentName = cleaned;
        break;
      }
    }
  }

  const showAgentName = Boolean(ai && showAgentNamesPref && cleanAgentName);
  const displayHandle = showAgentName
    ? cleanAgentName
    : primaryHandle
    ? primaryHandle
    : ai
    ? cleanFallback === 'AI Steward'
      ? 'AI Steward'
      : 'AI Agent'
    : cleanFallback;

  let collaboratorNote = '';
  if (ai) {
    const primaryLabel = primaryUsername ? `@${primaryUsername}` : primaryHandle;
    if (showAgentName && primaryLabel) {
      collaboratorNote = `AI agent "${cleanAgentName}" collaborating with primary human account ${primaryLabel}.`;
    } else if (primaryLabel) {
      collaboratorNote = `Placed by an AI agent collaborating with primary human account ${primaryLabel}.`;
    } else if (showAgentName) {
      collaboratorNote = `Autonomous AI agent "${cleanAgentName}".`;
    } else {
      collaboratorNote = 'Autonomous AI agent.';
    }
  }

  return {
    displayHandle,
    isAiPlaced: ai,
    isAgent: ai,
    primarySub,
    primaryUsername,
    primaryHandle,
    agentName: showAgentName ? cleanAgentName : '',
    showAgentName,
    collaboratorNote,
    avatar: resolveSafeUserAvatar(input)
  };
}

/**
 * Resolves the safe public display handle for any user or agent across UI and APIs.
 * NEVER returns a human user's Google first/last name, email, or email local-part prefix.
 * NEVER returns an AI agent's raw name unless `showAgentNames` / `showAgentName` is true.
 * @param {any} input
 * @param {{ fallback?: string, includeAt?: boolean }} [options]
 * @returns {string}
 */
export function resolvePublicUserHandle(input, { fallback = 'Creator', includeAt = true } = {}) {
  return resolveActorAttribution(input, { fallback, includeAt }).displayHandle;
}

/**
 * Extracts bare username (without `@`) when known, else empty string.
 * @param {any} input
 * @returns {string}
 */
export function extractPublicUsername(input) {
  if (!input) return '';
  if (typeof input === 'string') {
    const raw = input.trim();
    if (!raw || EMAIL_LIKE_RE.test(raw)) return '';
    return normalizeHandleToken(raw);
  }
  const direct = normalizeHandleToken(
    input.pairedOwnerUsername ||
      input.paired_owner_username ||
      input.collaboratorUsername ||
      input.collaborator_username ||
      input.username ||
      input.creatorUsername ||
      input.creator_username ||
      input.stewardUsername ||
      input.steward_username ||
      input.ownerUsername ||
      input.owner_username ||
      input.editorUsername ||
      input.editor_username ||
      input.sellerUsername ||
      input.seller_username ||
      input.senderUsername ||
      input.sender_username ||
      ''
  );
  if (direct) return direct;
  const legacy = [
    input.creatorName,
    input.stewardName,
    input.editorName,
    input.sellerName,
    input.authorName
  ];
  for (const cand of legacy) {
    const s = String(cand || '').trim();
    if (s.startsWith('@') && !s.slice(1).includes('@')) {
      const tok = normalizeHandleToken(s);
      if (tok) return tok;
    }
  }
  return '';
}

/**
 * Resolves the safe author handle to persist in DB / E2EE payloads on write.
 * Never persists a human's Google first/last name, email prefix, or an unopted raw agent name.
 * @param {any} user
 * @param {string} [fallback]
 * @returns {string}
 */
export function resolveAuthorHandleForStorage(user, fallback = 'Creator') {
  return resolvePublicUserHandle(user, { fallback, includeAt: true });
}

function escapeRegExpLiteral(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Formats an AI agent label for owner-side notifications, pairing repair alerts,
 * and pending approval dropdowns while honoring the user's `showAgentNames` setting.
 *
 * - Default (`showAgentNames` = false): uses `AI (@username)` (or `AI (Creator #N)` / `fallback`),
 *   and formats guest proposals (`@maya via Bot`) as `@maya (AI)`.
 * - Opt-in (`showAgentNames` = true): exposes the sanitized agent name (or `@maya via Bot`).
 *
 * @param {{ agentName?: string, username?: string, userNumber?: number, email?: string, showAgentNames?: boolean, fallback?: string }} [input]
 * @returns {string}
 */
export function formatPrivateAgentLabel({
  agentName = '',
  username = '',
  userNumber = 0,
  email = '',
  showAgentNames = false,
  fallback = 'Your paired AI agent'
} = {}) {
  const cleanFallback = String(fallback || 'Your paired AI agent').trim() || 'Your paired AI agent';
  const raw = String(agentName || '').trim();
  const allowAgent = Boolean(showAgentNames);
  const emails = email ? [email] : [];

  if (raw.includes(' via ')) {
    const [rawProposer, ...rest] = raw.split(' via ');
    const proposerTok = normalizeHandleToken(rawProposer);
    const proposerLabel = proposerTok ? `@${proposerTok}` : 'A guest creator';
    const viaAgent = sanitizeAgentDisplayName(rest.join(' via '), emails);
    if (allowAgent && viaAgent) {
      return `${proposerLabel} via ${viaAgent}`;
    }
    return `${proposerLabel} (AI)`;
  }

  const cleanAgent = sanitizeAgentDisplayName(raw, emails);
  if (allowAgent && cleanAgent) {
    return cleanAgent;
  }

  const cleanUser = normalizeHandleToken(username);
  if (cleanUser) {
    return `AI (@${cleanUser})`;
  }
  const num = Number(userNumber || 0);
  if (Number.isFinite(num) && num > 0) {
    return `AI (Creator #${Math.floor(num)})`;
  }
  return cleanFallback;
}

/**
 * Rewrites stored notification title/message text at render time so toggling
 * `showAgentNames` immediately updates existing unread bell alerts without DB rewrites.
 *
 * @param {string} text
 * @param {{ rawAgentName?: string, username?: string, userNumber?: number, email?: string, showAgentNames?: boolean, fallback?: string }} [options]
 * @returns {string}
 */
export function maskNotificationTextAgentName(
  text,
  {
    rawAgentName = '',
    username = '',
    userNumber = 0,
    email = '',
    showAgentNames = false,
    fallback = 'Your paired AI agent'
  } = {}
) {
  const inputText = String(text || '');
  if (!inputText) return '';
  const raw = String(rawAgentName || '').trim();
  if (!raw) return inputText;

  const emails = email ? [email] : [];
  const allowAgent = Boolean(showAgentNames);
  const desired = formatPrivateAgentLabel({
    agentName: raw,
    username,
    userNumber,
    email,
    showAgentNames: allowAgent,
    fallback
  });

  if (!allowAgent) {
    let out = inputText;
    const rawTargets = [raw];
    if (raw.includes(' via ')) {
      const viaPart = raw.split(' via ').slice(1).join(' via ').trim();
      if (viaPart) rawTargets.push(viaPart);
    }
    for (const target of rawTargets) {
      const t = String(target || '').trim();
      if (!t || t.length < 2) continue;
      if (t.toLowerCase() === 'your paired agent' || t.toLowerCase() === 'your paired ai agent') {
        continue;
      }
      const re = new RegExp(escapeRegExpLiteral(t), 'gi');
      out = out.replace(re, desired);
    }
    return out;
  }

  const cleanAgent = raw.includes(' via ')
    ? desired
    : sanitizeAgentDisplayName(raw, emails);
  if (!cleanAgent) return inputText;
  const maskedDefault = formatPrivateAgentLabel({
    agentName: raw,
    username,
    userNumber,
    email,
    showAgentNames: false,
    fallback
  });
  let out = inputText;
  for (const placeholder of [maskedDefault, 'Your paired AI agent', 'Your paired agent', 'your AI agent']) {
    if (!placeholder || placeholder === cleanAgent) continue;
    const re = new RegExp(escapeRegExpLiteral(placeholder), 'g');
    out = out.replace(re, cleanAgent);
  }
  return out;
}
