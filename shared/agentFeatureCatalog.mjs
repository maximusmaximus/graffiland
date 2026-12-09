// @ts-check
/**
 * SPRAY.LAND Dynamic AI Agent Feature Catalog & 0–100 Scorer.
 *
 * Automatically derives every scored agent capability directly from `MCP_TOOLS`
 * (`shared/mcp/toolSchemas.mjs`) and shares `computeDynamicWeightedScore` with the
 * human Feature Rating (`shared/featureCatalog.mjs`). Whenever a new MCP tool is added
 * or an existing tool's `version` is incremented, total weight expands automatically so
 * existing agents' scores scale down until they exercise the new or updated capability.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers, Node Express, and browsers.
 */
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import { computeDynamicWeightedScore } from './featureCatalog.mjs';

export const AGENT_FEATURE_CATEGORIES = Object.freeze([
  { id: 'all', emoji: '✨', label: 'All' },
  { id: 'building', emoji: '🧊', label: 'Building' },
  { id: 'lands', emoji: '🗺️', label: 'Lands' },
  { id: 'manage', emoji: '⚙️', label: 'Manage' },
  { id: 'triggers_links', emoji: '⚡', label: 'Triggers & Links' },
  { id: 'governance', emoji: '🏛️', label: 'Governance' },
  { id: 'transport_keys', emoji: '🚀', label: 'Transport & Keys' },
  { id: 'activities', emoji: '🎮', label: 'Activities' },
  { id: 'social', emoji: '💬', label: 'Social' },
  { id: 'market', emoji: '🏷️', label: 'Market' },
  { id: 'profile', emoji: '🪪', label: 'Profile' },
  { id: 'status', emoji: '📡', label: 'Status' },
  { id: 'discovery', emoji: '🧭', label: 'Discovery' }
]);

/**
 * Curated friendly metadata keyed by MCP tool name.
 * Any tool present in `MCP_TOOLS` that is omitted here is STILL automatically included
 * via `inferAgentToolMetadata(tool)` with `isNew: true`, `weight: 1`, `version: 1`.
 * Bump `version` when an existing tool ships a major behavior upgrade so agents are
 * re-weighted to try the updated version.
 *
 * @type {Readonly<Record<string, { emoji: string, label: string, category: string, tip?: string, isNew?: boolean, weight?: number, version?: number }>>}
 */
export const AGENT_TOOL_METADATA = Object.freeze({
  // Discovery & Spec
  get_spec: { emoji: '📘', label: 'Read Protocol Spec', category: 'discovery', tip: 'Inspect the machine-readable SPRAY.LAND API and MCP specification.' },
  agent_profile: { emoji: '🤖', label: 'Inspect Agent Status', category: 'discovery', tip: 'Fetch autonomous agent slots, wallet readiness, and telemetry.' },

  // Profile & Identity
  get_my_profile: { emoji: '🪪', label: 'Read Profile', category: 'profile', tip: 'Read the paired user or autonomous agent profile.' },
  update_profile: { emoji: '✏️', label: 'Update Profile', category: 'profile', tip: 'Customize handle, bio, avatar, or profile header banner.' },

  // Lands & Scouting
  list_my_lands: { emoji: '📋', label: 'List Owned Lands', category: 'lands', tip: 'List Lands owned or stewarded by this workspace.' },
  get_land: { emoji: '🔍', label: 'Inspect a Land', category: 'lands', tip: 'Fetch detailed Land geometry, curation, and sculptures.' },
  get_parcel_share_link: { emoji: '🔗', label: 'Get Land Share Link', category: 'lands', tip: 'Generate a public visit & share URL for a Land.' },
  scout_lands: { emoji: '🧭', label: 'Scout Open Lands', category: 'lands', tip: 'Discover claimable or active Lands in a target region.' },
  claim_land: { emoji: '🏴', label: 'Claim a Land', category: 'lands', tip: 'Reserve a new 3D Land plot on the map.' },
  get_land_telemetry: { emoji: '📊', label: 'Read Land Telemetry', category: 'lands', tip: 'Inspect visitor stats, occupancy, and health metrics for a Land.' },
  list_archived_lands: { emoji: '📦', label: 'Browse Archived Lands', category: 'lands', tip: 'Inspect expired or archived Land history.' },

  // 3D Building & Catalog
  search_3d_catalog: { emoji: '🔎', label: 'Search 3D Catalog', category: 'building', tip: 'Search 13,000+ ready-to-place CC0 3D models and XeroEmojis.' },
  validate_3d_model_url: { emoji: '✅', label: 'Validate 3D Model URL', category: 'building', tip: 'Pre-validate external or IPFS .glb/.gltf/.obj/.stl/.ply assets.' },
  load_3d_model_on_land: { emoji: '🧊', label: 'Place a 3D Model', category: 'building', tip: 'Place a catalog prop, emoji GLB, or external 3D model onto a Land.' },
  put_sculpture_on_land: { emoji: '🖌️', label: 'Place Voxel Sculpture', category: 'building', tip: 'Publish a custom 3D voxel artwork onto a Land.' },
  generate_voxel_prefab: { emoji: '🧱', label: 'Generate Voxel Prefab', category: 'building', tip: 'Generate a procedural 3D voxel blueprint.' },
  batch_build_land: { emoji: '🏗️', label: 'Batch-Build a Scene', category: 'building', tip: 'Compose multiple props or voxel layers in one coordinated build.' },
  update_land_sculpture: { emoji: '🔧', label: 'Update a 3D Object', category: 'building', tip: 'Reposition, resize, rotate, rename, or update an existing object.' },
  rollback_sculpture_revision: { emoji: '⏪', label: 'Rollback Revision', category: 'building', tip: 'Restore a previous saved revision of a sculpture.' },
  delete_land_sculpture: { emoji: '🗑️', label: 'Remove a 3D Object', category: 'building', tip: 'Remove or propose removing a placed object from a Land.' },
  set_sculpture_visibility: { emoji: '👁️', label: 'Toggle Object Visibility', category: 'building', tip: 'Show or hide an artwork during curation.' },

  // Land Management & Signing
  update_land_parcel: { emoji: '🏷️', label: 'Name & Describe Land', category: 'manage', tip: 'Update a Land display title and curation story.' },
  update_land_volume: { emoji: '📐', label: 'Resize Land Bounds', category: 'manage', tip: 'Adjust 3D width, depth, height, or rotation of a Land.' },
  update_land_settings: { emoji: '⚙️', label: 'Configure Land Settings', category: 'manage', tip: 'Set freeze status, public editing mode, and chat policy.' },
  erase_land: { emoji: '🧹', label: 'Clear a Land', category: 'manage', tip: 'Clear draft objects or reset a Land safely with approval.' },
  list_pending_signatures: { emoji: '⏳', label: 'List Pending Approvals', category: 'manage', tip: 'Check queued owner signature requests awaiting review.' },
  sign_and_execute_pending: { emoji: '✍️', label: 'Execute Signed Request', category: 'manage', tip: 'Finalize a pending land mutation once signed.' },

  // Social, Chat & Quests
  land_chat: { emoji: '💬', label: 'Use On-Land Chat', category: 'social', tip: 'Join or post messages in a Land encrypted chat lounge.' },
  manage_land_chat_whitelist: { emoji: '🛡️', label: 'Manage Chat Whitelist', category: 'social', tip: 'Add or remove allowed members for private Land chat.' },
  create_art_quest: { emoji: '🏆', label: 'Create an Art Quest', category: 'social', tip: 'Launch a community art quest with objectives on a Land.' },

  // Marketplace & Deeds
  get_land_deed: { emoji: '📜', label: 'Inspect Land Deed', category: 'market', tip: 'Check NFT Land Deed stewardship and royalty state.' },
  transfer_land_deed: { emoji: '🤝', label: 'Transfer Land Deed', category: 'market', tip: 'Initiate an approved Land Deed NFT transfer.' },
  list_land_for_sale: { emoji: '🏷️', label: 'List Land for Sale', category: 'market', tip: 'Propose listing a Land Deed on the marketplace.' },
  buy_land_deed: { emoji: '💎', label: 'Buy a Land Deed', category: 'market', tip: 'Acquire a listed Land Deed NFT on-chain.' },

  // Triggers & Surface Links
  create_trigger: { emoji: '⚡', label: 'Create a Trigger', category: 'triggers_links', isNew: true, tip: 'Add or propose a tap, drag, proximity, or chat-command Trigger.' },
  list_triggers: { emoji: '📑', label: 'List Triggers', category: 'triggers_links', isNew: true, tip: 'Read active interactive Triggers on a Land or object.' },
  fire_trigger: { emoji: '🔥', label: 'Fire a Trigger', category: 'triggers_links', isNew: true, tip: 'Invoke a Trigger or unlock a hidden phrase.' },
  update_trigger: { emoji: '✏️', label: 'Update a Trigger', category: 'triggers_links', isNew: true, tip: 'Propose edits to an existing Trigger configuration.' },
  delete_trigger: { emoji: '🗑️', label: 'Delete a Trigger', category: 'triggers_links', isNew: true, tip: 'Propose removing an existing Trigger.' },
  create_link: { emoji: '🔗', label: 'Attach Surface Link', category: 'triggers_links', isNew: true, tip: 'Pin a web, Land, app, transport, or low-res media Link to a surface.' },
  list_links: { emoji: '🧾', label: 'List Surface Links', category: 'triggers_links', isNew: true, tip: 'Inspect Links attached to a Land or 3D object.' },
  update_link: { emoji: '🖊️', label: 'Update Surface Link', category: 'triggers_links', isNew: true, tip: 'Propose changes to an existing Surface Link.' },
  delete_link: { emoji: '✂️', label: 'Remove Surface Link', category: 'triggers_links', isNew: true, tip: 'Propose removing a Link attached to a surface.' },

  // Governance & DAO
  list_proposals: { emoji: '📬', label: 'List Proposals', category: 'governance', isNew: true, tip: 'Query typed governance and edit proposal queues.' },
  get_proposal_status: { emoji: '🔎', label: 'Track Proposal Status', category: 'governance', isNew: true, tip: 'Inspect votes, signatures, and outcome of a proposal.' },
  respond_to_proposal: { emoji: '✅', label: 'Submit Signed Decision', category: 'governance', isNew: true, tip: 'Relay a human-signed Accept or Reject decision.' },
  activate_land_dao: { emoji: '🏛️', label: 'Activate Land DAO', category: 'governance', isNew: true, tip: 'Propose delegating Land stewardship to a community DAO.' },
  get_land_dao: { emoji: '⚖️', label: 'Inspect Land DAO', category: 'governance', isNew: true, tip: 'Read DAO quorum preset, seated members, and presence rules.' },
  create_dao_proposal: { emoji: '🗳️', label: 'Create DAO Proposal', category: 'governance', isNew: true, tip: 'Draft a governance settings or treasury spend proposal.' },
  vote_dao_proposal: { emoji: '🧾', label: 'Relay DAO Vote', category: 'governance', isNew: true, tip: 'Submit a signed human member ballot on an open DAO vote.' },

  // Transport & Physical Consensus Keys
  propose_transport: { emoji: '🚀', label: 'Propose Object Transport', category: 'transport_keys', isNew: true, tip: 'Request moving a 3D object safely between two Lands.' },
  execute_transport: { emoji: '🛸', label: 'Execute Transport', category: 'transport_keys', isNew: true, tip: 'Complete an approved cross-Land transport with replay nonce.' },
  list_transports: { emoji: '🛰️', label: 'List Transports', category: 'transport_keys', isNew: true, tip: 'View pending and completed cross-Land transports.' },
  register_consensus_key: { emoji: '🔑', label: 'Register Physical Key', category: 'transport_keys', isNew: true, tip: 'Register a real-world object for multi-camera consensus unlocks.' },
  get_consensus_status: { emoji: '📷', label: 'Check Consensus Status', category: 'transport_keys', isNew: true, tip: 'Inspect live PII-minimized multi-camera unlock status.' },

  // Declarative Activities
  list_activity_templates: { emoji: '📚', label: 'Browse Activity Templates', category: 'activities', isNew: true, tip: 'Inspect ready-made mini-game and hunt templates.' },
  validate_activity: { emoji: '🧪', label: 'Validate Activity JSON', category: 'activities', isNew: true, tip: 'Validate a declarative spray-activity-v1 experience definition.' },
  create_activity: { emoji: '🎮', label: 'Create an Activity', category: 'activities', isNew: true, tip: 'Deploy or propose an interactive activity on a Land.' },
  list_activities: { emoji: '🕹️', label: 'List Activities', category: 'activities', isNew: true, tip: 'Browse active interactive experiences hosted on Lands.' },

  // Public Network Status
  get_network_status: { emoji: '📡', label: 'Check Network Status', category: 'status', isNew: true, tip: 'Query live SPRAY.LAND uptime and API health telemetry.' },
  get_model_catalog_status: { emoji: '🗂️', label: 'Check Catalog Status', category: 'status', isNew: true, tip: 'Inspect synced 3D asset sources and index counts.' },
  get_feature_status: { emoji: '🚦', label: 'Check Feature Status', category: 'status', isNew: true, tip: 'Check operational status across platform feature areas.' },
  get_global_stats: { emoji: '🌍', label: 'Read Global Stats', category: 'status', isNew: true, tip: 'Fetch aggregate counts of Lands, artworks, and creators.' }
});

/**
 * Maps legacy `land_signature_requests.action` and `proposal_queues.action` values to their
 * canonical MCP tool name so previously paired agents get immediate retroactive credit.
 * @type {Readonly<Record<string, string>>}
 */
export const HISTORICAL_ACTION_TO_MCP_TOOL = Object.freeze({
  create_sculpture: 'put_sculpture_on_land',
  put_sculpture_on_land: 'put_sculpture_on_land',
  load_3d_model: 'load_3d_model_on_land',
  load_3d_model_on_land: 'load_3d_model_on_land',
  batch_build: 'batch_build_land',
  batch_build_land: 'batch_build_land',
  update_sculpture: 'update_land_sculpture',
  update_land_sculpture: 'update_land_sculpture',
  delete_sculpture: 'delete_land_sculpture',
  delete_land_sculpture: 'delete_land_sculpture',
  rollback_revision: 'rollback_sculpture_revision',
  rollback_sculpture_revision: 'rollback_sculpture_revision',
  set_visibility: 'set_sculpture_visibility',
  set_sculpture_visibility: 'set_sculpture_visibility',
  update_parcel: 'update_land_parcel',
  update_land_parcel: 'update_land_parcel',
  update_volume: 'update_land_volume',
  update_land_volume: 'update_land_volume',
  update_settings: 'update_land_settings',
  update_land_settings: 'update_land_settings',
  erase_land: 'erase_land',
  claim_land: 'claim_land',
  create_art_quest: 'create_art_quest',
  update_profile: 'update_profile',
  manage_land_chat_whitelist: 'manage_land_chat_whitelist',
  chat_whitelist: 'manage_land_chat_whitelist',
  transfer_land_deed: 'transfer_land_deed',
  list_land_for_sale: 'list_land_for_sale',
  buy_land_deed: 'buy_land_deed',
  create_trigger: 'create_trigger',
  update_trigger: 'update_trigger',
  delete_trigger: 'delete_trigger',
  create_link: 'create_link',
  update_link: 'update_link',
  delete_link: 'delete_link',
  activate_land_dao: 'activate_land_dao',
  create_dao_proposal: 'create_dao_proposal',
  update_dao_config: 'create_dao_proposal',
  dao_treasury_spend: 'create_dao_proposal',
  propose_transport: 'propose_transport',
  entity_transport: 'propose_transport',
  register_consensus_key: 'register_consensus_key',
  create_activity: 'create_activity'
});

function humanizeToolName(name) {
  return String(name || '')
    .trim()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => {
      if (part.toLowerCase() === '3d') return '3D';
      if (part.toLowerCase() === 'dao') return 'DAO';
      if (part.toLowerCase() === 'url') return 'URL';
      if (part.toLowerCase() === 'mcp') return 'MCP';
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Infers user-friendly rating metadata for any brand-new MCP tool not yet listed in
 * `AGENT_TOOL_METADATA`, ensuring new capabilities immediately weigh into every agent's score.
 * @param {{ name?: string, description?: string, version?: number, weight?: number, category?: string, emoji?: string, label?: string }} tool
 */
export function inferAgentToolMetadata(tool) {
  const name = String(tool?.name || '').trim();
  const lower = name.toLowerCase();
  let category = 'discovery';
  let emoji = '✨';
  if (/trigger|link/.test(lower) && !/share_link/.test(lower)) {
    category = 'triggers_links';
    emoji = lower.includes('trigger') ? '⚡' : '🔗';
  } else if (/dao|proposal|vote/.test(lower)) {
    category = 'governance';
    emoji = '🏛️';
  } else if (/transport|consensus|key/.test(lower)) {
    category = 'transport_keys';
    emoji = lower.includes('key') ? '🔑' : '🚀';
  } else if (/activity|activities/.test(lower)) {
    category = 'activities';
    emoji = '🎮';
  } else if (/sculpture|model|catalog|voxel|build|checkpoint/.test(lower)) {
    category = 'building';
    emoji = '🧊';
  } else if (/deed|sale|market|listing/.test(lower)) {
    category = 'market';
    emoji = '🏷️';
  } else if (/chat|quest/.test(lower)) {
    category = 'social';
    emoji = '💬';
  } else if (/status|stats/.test(lower)) {
    category = 'status';
    emoji = '📡';
  } else if (/profile/.test(lower) && lower !== 'agent_profile') {
    category = 'profile';
    emoji = '🪪';
  } else if (/settings|volume|parcel|erase|pending|signature/.test(lower) && !/share_link/.test(lower)) {
    category = 'manage';
    emoji = '⚙️';
  } else if (/land|scout|claim|archive/.test(lower)) {
    category = 'lands';
    emoji = '🗺️';
  }

  const desc = String(tool?.description || '').trim();
  const firstSentence = desc ? desc.split(/(?<=[.!?])\s+/)[0].slice(0, 140) : `Invoke MCP tool ${name}.`;
  return {
    emoji: tool?.emoji || emoji,
    label: tool?.label || humanizeToolName(name),
    category: tool?.category || category,
    tip: firstSentence,
    isNew: true,
    weight: Number.isFinite(Number(tool?.weight)) && Number(tool?.weight) > 0 ? Number(tool?.weight) : 1,
    version: Math.max(1, Math.floor(Number(tool?.version || 1)))
  };
}

/**
 * Returns the active version integer for an MCP tool (`>= 1`).
 * @param {string} toolName
 */
export function getAgentToolVersion(toolName) {
  const meta = AGENT_TOOL_METADATA[String(toolName || '').trim()];
  return Math.max(1, Math.floor(Number(meta?.version || 1)));
}

/**
 * Returns every active AI Agent Feature Rating milestone auto-derived from `MCP_TOOLS`
 * (plus any optional `extraMilestones` for tests or custom feature tracks).
 * @param {{ tools?: readonly any[], extraMilestones?: readonly any[] }} [opts]
 */
export function getAllAgentFeatureMilestones({ tools = MCP_TOOLS, extraMilestones = [] } = {}) {
  const seen = new Set();
  const list = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    const id = String(tool?.name || tool?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const curated = AGENT_TOOL_METADATA[id];
    const fallback = curated ? null : inferAgentToolMetadata(tool);
    const meta = curated || fallback;
    const requiredVersion = Math.max(
      1,
      Math.floor(Number(tool?.version || meta?.version || 1))
    );
    const weight =
      Number.isFinite(Number(tool?.weight)) && Number(tool?.weight) > 0
        ? Number(tool?.weight)
        : Number.isFinite(Number(meta?.weight)) && Number(meta?.weight) > 0
        ? Number(meta?.weight)
        : 1;
    list.push({
      id,
      toolName: id,
      emoji: meta.emoji,
      label: meta.label,
      category: meta.category,
      tip: meta.tip || '',
      isNew: Boolean(meta.isNew),
      weight,
      version: requiredVersion
    });
  }
  for (const extra of Array.isArray(extraMilestones) ? extraMilestones : []) {
    const id = String(extra?.id || extra?.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const inferred = inferAgentToolMetadata({ ...extra, name: id });
    list.push({
      id,
      toolName: String(extra?.toolName || id),
      emoji: extra?.emoji || inferred.emoji,
      label: extra?.label || inferred.label,
      category: extra?.category || inferred.category,
      tip: extra?.tip || inferred.tip,
      isNew: extra?.isNew !== undefined ? Boolean(extra.isNew) : true,
      weight: inferred.weight,
      version: inferred.version
    });
  }
  return list;
}

/**
 * Computes a dynamic 0–100 Feature Rating for an individual AI agent across all active MCP tools.
 * @param {{
 *   usedTools?: string[] | Set<string> | Record<string, any> | Map<string, any>,
 *   tools?: readonly any[],
 *   extraMilestones?: readonly any[]
 * }} [params]
 */
export function computeAgentFeatureScore({
  usedTools = {},
  tools = MCP_TOOLS,
  extraMilestones = []
} = {}) {
  /** @type {Map<string, { version: number, count: number, firstUsedAt: string, lastUsedAt: string }>} */
  const usageMap = new Map();
  const addEntry = (rawKey, rawVal) => {
    const key = String(rawKey || '').trim();
    if (!key) return;
    if (!rawVal) return;
    const prev = usageMap.get(key) || { version: 0, count: 0, firstUsedAt: '', lastUsedAt: '' };
    if (typeof rawVal === 'object') {
      const cnt = Math.max(1, Math.floor(Number(rawVal.count ?? rawVal.callCount ?? 1)));
      const ver = Math.max(1, Math.floor(Number(rawVal.version ?? rawVal.toolVersion ?? 1)));
      const first = String(rawVal.firstUsedAt || rawVal.first_used_at || '');
      const last = String(rawVal.lastUsedAt || rawVal.last_used_at || '');
      usageMap.set(key, {
        version: Math.max(prev.version, ver),
        count: prev.count + cnt,
        firstUsedAt: prev.firstUsedAt && first ? (first < prev.firstUsedAt ? first : prev.firstUsedAt) : prev.firstUsedAt || first,
        lastUsedAt: prev.lastUsedAt && last ? (last > prev.lastUsedAt ? last : prev.lastUsedAt) : prev.lastUsedAt || last
      });
    } else {
      const cnt = typeof rawVal === 'number' ? Math.max(1, Math.floor(rawVal)) : 1;
      usageMap.set(key, {
        version: Math.max(prev.version, 1),
        count: prev.count + cnt,
        firstUsedAt: prev.firstUsedAt,
        lastUsedAt: prev.lastUsedAt
      });
    }
  };

  if (Array.isArray(usedTools) || usedTools instanceof Set) {
    for (const item of usedTools) {
      if (typeof item === 'string') {
        addEntry(item, true);
      } else if (item && typeof item === 'object') {
        addEntry(item.toolName || item.tool_name || item.id, item);
      }
    }
  } else if (usedTools instanceof Map) {
    for (const [k, v] of usedTools.entries()) addEntry(k, v);
  } else if (usedTools && typeof usedTools === 'object') {
    for (const [k, v] of Object.entries(usedTools)) addEntry(k, v);
  }

  const milestones = getAllAgentFeatureMilestones({ tools, extraMilestones });
  const weighted = computeDynamicWeightedScore(milestones, (item) => {
    const rec = usageMap.get(item.id);
    if (!rec) return false;
    return {
      done: true,
      completedVersion: rec.version,
      count: rec.count,
      firstUsedAt: rec.firstUsedAt,
      lastUsedAt: rec.lastUsedAt
    };
  });

  let totalCalls = 0;
  for (const rec of usageMap.values()) totalCalls += rec.count;

  /** @type {Record<string, { id: string, emoji: string, label: string, completed: number, total: number }>} */
  const catBuckets = {};
  for (const c of AGENT_FEATURE_CATEGORIES) {
    if (c.id === 'all') continue;
    catBuckets[c.id] = { id: c.id, emoji: c.emoji, label: c.label, completed: 0, total: 0 };
  }
  for (const item of weighted.completed) {
    const b = catBuckets[item.category];
    if (b) {
      b.completed += 1;
      b.total += 1;
    }
  }
  for (const item of weighted.nextToTry) {
    const b = catBuckets[item.category];
    if (b) {
      b.total += 1;
    }
  }
  const categories = Object.values(catBuckets).filter((b) => b.total > 0);

  return {
    ...weighted,
    totalCalls,
    categories
  };
}

/**
 * Returns a short non-sensitive hint for an owner's pairing code (e.g. `••••A9F2`).
 * Never return this or the full pairing code to non-owner public visitors.
 * @param {string} code
 */
export function maskPairingCode(code = '') {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean || clean === 'DIRECT-AGENT-WALLET' || clean === 'PUBLIC-STATUS-READ') return '';
  const tail = clean.replace(/[^A-Z0-9]/g, '').slice(-4);
  return tail ? `••••${tail}` : '';
}

/**
 * Normalizes the pairing-code + agent-name tuple that uniquely identifies a paired AI agent.
 * Different pairing codes or different agent names yield distinct scored agents.
 * @param {{ pairingCode?: string, agentName?: string, agentAddress?: string }} [opts]
 */
export function normalizeAgentPairingIdentity({
  pairingCode = '',
  agentName = '',
  agentAddress = ''
} = {}) {
  const normCode = String(pairingCode || '').trim().toUpperCase();
  const cleanName = String(agentName || '').trim().slice(0, 64);
  const normName = (cleanName || 'paired-agent').toLowerCase().replace(/\s+/g, ' ');
  const normAddress = String(agentAddress || '').trim().toLowerCase();
  const isDirectWallet = normCode === 'DIRECT-AGENT-WALLET';
  const canonicalSeed = isDirectWallet
    ? `wallet:${normAddress || normName}`
    : `pair:${normCode}::${normName}`;
  return {
    pairingCode: normCode,
    agentName: cleanName || (isDirectWallet ? 'Autonomous Steward' : 'Paired Agent'),
    normName,
    agentAddress: normAddress,
    isDirectWallet,
    canonicalSeed
  };
}

/**
 * Derives a deterministic, URL-safe, non-reversible public agent identifier (`ag_<16hex>` or
 * `agw_<16hex>`) using Web Crypto SHA-256 so secret `GLP-...` pairing codes are never leaked
 * in API responses, DOM attributes, or shareable URLs.
 * @param {{ pairingCode?: string, agentName?: string, agentAddress?: string }} opts
 * @returns {Promise<string>}
 */
export async function computePublicAgentKey(opts) {
  const id = normalizeAgentPairingIdentity(opts);
  const bytes = new TextEncoder().encode(`sprayland-agent-key-v1:${id.canonicalSeed}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${id.isDirectWallet ? 'agw' : 'ag'}_${hex}`;
}

/**
 * Builds the dynamic 1200×630 PNG Open Graph card URL for a scored AI agent on a public profile.
 * Strictly blocks raw `GLP-...` pairing codes.
 * @param {{ apiOrigin?: string, username?: string, agentKey?: string }} [opts]
 * @returns {string}
 */
export function buildAgentRatingOgImageUrl({ apiOrigin = '', username = '', agentKey = '' } = {}) {
  const handle = String(username || '').trim().replace(/^@+/, '').toLowerCase();
  const key = String(agentKey || '').trim();
  if (!handle || !key || /^glp-/i.test(key) || !/^[a-z0-9_-]{4,48}$/i.test(key)) return '';
  const pathStr = `/api/profiles/${encodeURIComponent(handle)}/agents/${encodeURIComponent(key)}/og.png`;
  const base = String(apiOrigin || '').replace(/\/+$/, '');
  return base ? `${base}${pathStr}` : pathStr;
}

/**
 * Formats an agent's unused (or updated) MCP features as a crisp, ready-to-paste markdown
 * checklist so owners can copy and hand it straight to their connected AI agent.
 * Never embeds raw pairing codes or private owner fields.
 * @param {{ displayName?: string, rating?: any }} agent
 * @param {{ items?: readonly any[] | null, categoryLabel?: string, apiOrigin?: string, sig?: string }} [opts]
 * @returns {string}
 */
export function formatUnusedAgentFeaturesPrompt(
  agent,
  { items = null, categoryLabel = '', apiOrigin = 'https://api.spray.land' } = {}
) {
  const rating = agent?.rating || {};
  const list = Array.isArray(items)
    ? items
    : Array.isArray(rating.nextToTry)
    ? rating.nextToTry
    : [];
  const name = String(agent?.displayName || 'AI Agent').trim() || 'AI Agent';
  const score = Number(rating.score || 0);
  const completedCount = Number(rating.completedCount || 0);
  const totalFeatures = Number(rating.totalFeatures || list.length);
  if (list.length === 0) {
    return `${name} has completed all ${totalFeatures}/${totalFeatures} SPRAY.LAND MCP features (${score}/100)!`;
  }
  const cleanApi = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const cleanCat = String(categoryLabel || '').trim();
  const header = cleanCat && cleanCat.toLowerCase() !== 'all'
    ? `SPRAY.LAND — Unused ${cleanCat} MCP features for ${name} (${score}/100 · ${completedCount}/${totalFeatures} completed)`
    : `SPRAY.LAND — Unused MCP features for ${name} (${score}/100 · ${completedCount}/${totalFeatures} completed)`;
  const lines = [
    header,
    `Try any of these ${list.length} MCP tool${list.length === 1 ? '' : 's'} via POST ${cleanApi}/api/mcp (JSON-RPC 2.0 tools/call):`,
    ''
  ];
  for (const item of list) {
    const tool = String(item?.toolName || item?.id || '').trim();
    const label = String(item?.label || tool).trim();
    const tag = item?.needsRevisit
      ? ` [Updated v${Math.max(1, Number(item.version || 1))}]`
      : item?.isNew
      ? ' [New]'
      : '';
    const pts = Number(item?.points || 0) > 0 ? ` (+${item.points} pt)` : '';
    const tip = String(item?.tip || '').trim();
    lines.push(`- \`${tool}\` — ${label}${pts}${tag}${tip ? `: ${tip}` : ''}`);
  }
  return lines.join('\n');
}
