// @ts-check
/**
 * SPRAY.LAND Per-Agent Feature Usage Persistence & Profile Rating Loader.
 *
 * - Records every successful authenticated MCP `tools/call` against `(owner_sub, agent_key, tool_name)`,
 *   where `agent_key` is a non-reversible SHA-256 fingerprint of `(pairingCode, normalizedAgentName)`
 *   (or `wallet:<agentAddress>` for autonomous direct-wallet JWT sessions).
 * - Merges persisted tool usage with historical `land_signature_requests` and `proposal_queues`
 *   keyed by `pairing_code` so already-connected agents receive accurate retroactive credit.
 * - Never exposes raw `GLP-...` pairing codes publicly; non-owner visitors receive anonymized
 *   labels (`AI Agent #1`, `AI Agent #2`) whenever the user's `showAgentNames` setting is OFF.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import {
  HISTORICAL_ACTION_TO_MCP_TOOL,
  computeAgentFeatureScore,
  computePublicAgentKey,
  getAgentToolVersion,
  getAllAgentFeatureMilestones,
  maskPairingCode,
  normalizeAgentPairingIdentity
} from './agentFeatureCatalog.mjs';
import { buildPublicAgentRatingUrl } from './profileRules.mjs';
import { sanitizeAgentDisplayName } from './userDisplay.mjs';

/**
 * Records a successful MCP tool call for a paired or autonomous AI agent.
 * Fails open strictly when `agent_feature_usage` has not yet been migrated during a rolling deploy.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   ownerSub?: string,
 *   pairingCode?: string,
 *   agentName?: string,
 *   agentAddress?: string,
 *   toolName?: string,
 *   toolVersion?: number | null,
 *   nowIso?: string
 * }} [params]
 */
export async function recordAgentFeatureUsage(
  db,
  {
    ownerSub = '',
    pairingCode = '',
    agentName = '',
    agentAddress = '',
    toolName = '',
    toolVersion = null,
    nowIso = ''
  } = {}
) {
  const cleanOwner = String(ownerSub || '').trim();
  const cleanTool = String(toolName || '').trim();
  const cleanCode = String(pairingCode || '').trim().toUpperCase();
  if (!db || !cleanOwner || !cleanTool || cleanCode === 'PUBLIC-STATUS-READ') {
    return null;
  }

  const identity = normalizeAgentPairingIdentity({
    pairingCode: cleanCode,
    agentName,
    agentAddress
  });
  const agentKey = await computePublicAgentKey(identity);
  const effectiveVersion =
    Number.isFinite(Number(toolVersion)) && Number(toolVersion) >= 1
      ? Math.floor(Number(toolVersion))
      : getAgentToolVersion(cleanTool);
  const ts = nowIso || new Date().toISOString();

  try {
    await db.run(
      `INSERT INTO agent_feature_usage (
         owner_sub, agent_key, pairing_code, agent_name, agent_address,
         tool_name, tool_version, call_count, first_used_at, last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(owner_sub, agent_key, tool_name) DO UPDATE SET
         call_count = agent_feature_usage.call_count + 1,
         tool_version = MAX(agent_feature_usage.tool_version, excluded.tool_version),
         agent_name = CASE WHEN excluded.agent_name != '' THEN excluded.agent_name ELSE agent_feature_usage.agent_name END,
         agent_address = CASE WHEN excluded.agent_address != '' THEN excluded.agent_address ELSE agent_feature_usage.agent_address END,
         last_used_at = CASE WHEN excluded.last_used_at > agent_feature_usage.last_used_at THEN excluded.last_used_at ELSE agent_feature_usage.last_used_at END`,
      [
        cleanOwner,
        agentKey,
        identity.pairingCode,
        identity.agentName,
        identity.agentAddress,
        cleanTool,
        effectiveVersion,
        ts,
        ts
      ]
    );
    return { agentKey, toolName: cleanTool, toolVersion: effectiveVersion };
  } catch (err) {
    if (/no such table.*agent_feature_usage/i.test(String(err?.message || ''))) {
      return null;
    }
    throw err;
  }
}

function resolvePairingStatus(row) {
  if (!row) return 'disconnected';
  const expired = Date.parse(String(row.expires_at || '')) < Date.now();
  if (row.status === 'disconnected') return 'revoked';
  if (expired) return 'expired';
  return String(row.status || 'pending');
}

function pickNewerIso(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa) return sb;
  if (!sb) return sa;
  return sb > sa ? sb : sa;
}

function pickOlderIso(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa) return sb;
  if (!sb) return sa;
  return sb < sa ? sb : sa;
}

/**
 * Loads and scores every distinct AI agent associated with a user account.
 * Agents are partitioned by `(pairing_code, agent_name)` (or direct wallet for autonomous accounts).
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   ownerSub: string,
 *   ownerEmail?: string,
 *   accountType?: string,
 *   isViewerOwner?: boolean,
 *   showAgentNames?: boolean,
 *   origin?: string,
 *   pathname?: string,
 *   publicHandle?: string,
 *   isProfilePublic?: boolean
 * }} params
 */
export async function listAgentFeatureRatingsForUser(
  db,
  {
    ownerSub,
    ownerEmail = '',
    accountType = 'human',
    isViewerOwner = false,
    showAgentNames = false,
    origin = '',
    pathname = '/',
    publicHandle = '',
    isProfilePublic = true
  }
) {
  const cleanOwner = String(ownerSub || '').trim();
  const totalCatalogFeatures = getAllAgentFeatureMilestones().length;
  const emptyResult = {
    agents: [],
    summary: {
      totalAgents: 0,
      connectedAgents: 0,
      highestScore: 0,
      totalCatalogFeatures
    }
  };
  if (!db || !cleanOwner) return emptyResult;

  const [pairingRows, usageRows, sigRows, propRows] = await Promise.all([
    db
      .all(
        `SELECT code, status, agent_name, agent_address, key_connected, connected_at, last_active_at, created_at, expires_at
         FROM mcp_pairings
         WHERE owner_sub = ?
         ORDER BY CASE WHEN status = 'connected' THEN 0 WHEN status = 'pending' THEN 1 ELSE 2 END, last_active_at DESC
         LIMIT 50`,
        [cleanOwner]
      )
      .catch(() => []),
    db
      .all(
        `SELECT agent_key, pairing_code, agent_name, agent_address, tool_name, tool_version, call_count, first_used_at, last_used_at
         FROM agent_feature_usage
         WHERE owner_sub = ?`,
        [cleanOwner]
      )
      .catch(() => []),
    db
      .all(
        `SELECT pairing_code, agent_name, action, COUNT(*) AS cnt, MIN(created_at) AS first_at, MAX(created_at) AS last_at
         FROM land_signature_requests
         WHERE owner_sub = ? AND pairing_code != ''
         GROUP BY pairing_code, agent_name, action`,
        [cleanOwner]
      )
      .catch(() => []),
    db
      .all(
        `SELECT pairing_code, proposer_name AS agent_name, action, COUNT(*) AS cnt, MIN(created_at) AS first_at, MAX(created_at) AS last_at
         FROM proposal_queues
         WHERE proposer_sub = ? AND pairing_code != ''
         GROUP BY pairing_code, proposer_name, action`,
        [cleanOwner]
      )
      .catch(() => [])
  ]);

  /** @type {Map<string, any>} */
  const pairingByCode = new Map();
  for (const pr of pairingRows || []) {
    const code = String(pr?.code || '').trim().toUpperCase();
    if (code) pairingByCode.set(code, pr);
  }

  /** @type {Map<string, any>} */
  const buckets = new Map();
  const ensureBucket = async ({ pairingCode, agentName, agentAddress = '', pairingRow = null }) => {
    const normCode = String(pairingCode || '').trim().toUpperCase();
    const matchedPairing = pairingRow || (normCode ? pairingByCode.get(normCode) || null : null);
    const resolvedName =
      String(agentName || '').trim() ||
      String(matchedPairing?.agent_name || '').trim() ||
      (normCode === 'DIRECT-AGENT-WALLET' ? 'Autonomous Steward' : 'Paired Agent');
    const resolvedAddress =
      String(agentAddress || '').trim().toLowerCase() ||
      String(matchedPairing?.agent_address || '').trim().toLowerCase();
    const identity = normalizeAgentPairingIdentity({
      pairingCode: normCode,
      agentName: resolvedName,
      agentAddress: resolvedAddress
    });
    const agentKey = await computePublicAgentKey(identity);
    let bucket = buckets.get(agentKey);
    if (!bucket) {
      bucket = {
        agentKey,
        pairingCode: identity.pairingCode,
        isDirectWallet: identity.isDirectWallet,
        rawAgentName: identity.agentName,
        agentAddress: identity.agentAddress,
        status: identity.isDirectWallet ? 'autonomous' : resolvePairingStatus(matchedPairing),
        keyConnected: identity.isDirectWallet ? true : Boolean(matchedPairing?.key_connected),
        connectedAt: String(matchedPairing?.connected_at || ''),
        lastActiveAt: String(matchedPairing?.last_active_at || ''),
        createdAt: String(matchedPairing?.created_at || ''),
        expiresAt: String(matchedPairing?.expires_at || ''),
        directTools: new Map(),
        historicalTools: new Map()
      };
      buckets.set(agentKey, bucket);
    } else {
      if (!bucket.agentAddress && identity.agentAddress) bucket.agentAddress = identity.agentAddress;
      if (matchedPairing && !bucket.connectedAt && matchedPairing.connected_at) {
        bucket.connectedAt = String(matchedPairing.connected_at);
      }
      if (matchedPairing && matchedPairing.key_connected) bucket.keyConnected = true;
    }
    return bucket;
  };

  // Seed connected agents and any pairing code that has already had an agent identify itself
  for (const pr of pairingRows || []) {
    const code = String(pr?.code || '').trim().toUpperCase();
    if (!code) continue;
    const status = resolvePairingStatus(pr);
    const hasName = Boolean(String(pr?.agent_name || '').trim());
    const wasConnected = Boolean(String(pr?.connected_at || '').trim());
    if (status === 'connected' || hasName || wasConnected) {
      await ensureBucket({
        pairingCode: code,
        agentName: pr.agent_name || '',
        agentAddress: pr.agent_address || '',
        pairingRow: pr
      });
    }
  }

  // Merge exact persisted MCP tool telemetry
  for (const ur of usageRows || []) {
    const tool = String(ur?.tool_name || '').trim();
    if (!tool) continue;
    const bucket = await ensureBucket({
      pairingCode: ur.pairing_code || '',
      agentName: ur.agent_name || '',
      agentAddress: ur.agent_address || ''
    });
    const prev = bucket.directTools.get(tool) || {
      version: 0,
      count: 0,
      firstUsedAt: '',
      lastUsedAt: ''
    };
    bucket.directTools.set(tool, {
      version: Math.max(prev.version, Math.max(1, Number(ur.tool_version || 1))),
      count: prev.count + Math.max(1, Number(ur.call_count || 1)),
      firstUsedAt: pickOlderIso(prev.firstUsedAt, ur.first_used_at),
      lastUsedAt: pickNewerIso(prev.lastUsedAt, ur.last_used_at)
    });
    bucket.lastActiveAt = pickNewerIso(bucket.lastActiveAt, ur.last_used_at);
  }

  // Merge legacy historical signature requests & proposals without double-counting direct telemetry
  for (const hr of [...(sigRows || []), ...(propRows || [])]) {
    const rawAction = String(hr?.action || '').trim().toLowerCase();
    const mappedTool = HISTORICAL_ACTION_TO_MCP_TOOL[rawAction];
    if (!mappedTool) continue;
    const bucket = await ensureBucket({
      pairingCode: hr.pairing_code || '',
      agentName: hr.agent_name || ''
    });
    const prev = bucket.historicalTools.get(mappedTool) || {
      version: 1,
      count: 0,
      firstUsedAt: '',
      lastUsedAt: ''
    };
    bucket.historicalTools.set(mappedTool, {
      version: 1,
      count: prev.count + Math.max(1, Number(hr.cnt || 1)),
      firstUsedAt: pickOlderIso(prev.firstUsedAt, hr.first_at),
      lastUsedAt: pickNewerIso(prev.lastUsedAt, hr.last_at)
    });
    bucket.lastActiveAt = pickNewerIso(bucket.lastActiveAt, hr.last_at);
  }

  // Ensure an autonomous `agent:<wallet>` profile still surfaces its score card (0/100 if brand new)
  if (accountType === 'agent' && buckets.size === 0 && cleanOwner.startsWith('agent:')) {
    await ensureBucket({
      pairingCode: 'DIRECT-AGENT-WALLET',
      agentName: 'Autonomous Steward',
      agentAddress: cleanOwner.slice(6)
    });
  }

  const emailsToScrub = ownerEmail ? [ownerEmail] : [];
  const rawList = Array.from(buckets.values()).map((bucket) => {
    const mergedTools = new Map();
    for (const [tool, rec] of bucket.directTools.entries()) {
      mergedTools.set(tool, { ...rec });
    }
    for (const [tool, hist] of bucket.historicalTools.entries()) {
      const existing = mergedTools.get(tool);
      if (!existing) {
        mergedTools.set(tool, { ...hist });
      } else {
        mergedTools.set(tool, {
          ...existing,
          count: Math.max(existing.count, hist.count),
          firstUsedAt: pickOlderIso(existing.firstUsedAt, hist.firstUsedAt),
          lastUsedAt: pickNewerIso(existing.lastUsedAt, hist.lastUsedAt)
        });
      }
    }

    const rating = computeAgentFeatureScore({ usedTools: mergedTools });
    const sanitizedName = sanitizeAgentDisplayName(bucket.rawAgentName, emailsToScrub);
    return { bucket, rating, sanitizedName };
  });

  const statusRank = (s) => (s === 'connected' ? 0 : s === 'autonomous' ? 1 : s === 'pending' ? 2 : 3);
  rawList.sort(
    (a, b) =>
      statusRank(a.bucket.status) - statusRank(b.bucket.status) ||
      b.rating.score - a.rating.score ||
      b.rating.completedCount - a.rating.completedCount ||
      String(b.bucket.lastActiveAt || '').localeCompare(String(a.bucket.lastActiveAt || '')) ||
      a.sanitizedName.localeCompare(b.sanitizedName)
  );

  const canShowNickname = Boolean(isViewerOwner || showAgentNames);
  const agents = rawList.map(({ bucket, rating, sanitizedName }, idx) => {
    const anonymousLabel = bucket.isDirectWallet ? 'AI Steward' : `AI Agent #${idx + 1}`;
    const displayName = canShowNickname && sanitizedName ? sanitizedName : anonymousLabel;
    const shareUrl =
      publicHandle && isProfilePublic
        ? buildPublicAgentRatingUrl({
            origin,
            pathname,
            username: publicHandle,
            agentKey: bucket.agentKey
          })
        : '';

    return {
      agentKey: bucket.agentKey,
      displayName,
      isNameHiddenPublicly: Boolean(isViewerOwner && !showAgentNames && sanitizedName),
      mode: bucket.isDirectWallet ? 'autonomous' : 'paired',
      status: bucket.status,
      isConnected: bucket.status === 'connected' || bucket.status === 'autonomous',
      keyConnected: bucket.keyConnected,
      ...(isViewerOwner ? { codeHint: maskPairingCode(bucket.pairingCode) } : {}),
      ...(isViewerOwner && bucket.agentAddress ? { agentAddress: bucket.agentAddress } : {}),
      connectedAt: bucket.connectedAt,
      lastActiveAt: bucket.lastActiveAt,
      createdAt: bucket.createdAt,
      shareUrl,
      rating
    };
  });

  const connectedAgents = agents.filter((a) => a.isConnected).length;
  const highestScore = agents.reduce((max, a) => Math.max(max, Number(a.rating?.score || 0)), 0);

  return {
    agents,
    summary: {
      totalAgents: agents.length,
      connectedAgents,
      highestScore,
      totalCatalogFeatures
    }
  };
}
