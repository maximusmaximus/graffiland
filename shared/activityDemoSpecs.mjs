// @ts-check
/**
 * Canonical catalog & routing helpers for SPRAY.LAND's public `/play` showcase hub
 * and the 8 direct-slug interactive live demos (`spray.land/play/<slug>`).
 *
 * Zero Node-only imports — shared cleanly across Worker OG meta injection,
 * React SPA routing/UI, MCP tools, and unit tests.
 */

export const PLAY_DEMO_SPECS = Object.freeze([
  {
    num: '01',
    slug: 'hidden-signal-hunt',
    templateId: 'hidden-signal-hunt',
    title: 'Hidden Signal Hunt',
    emoji: '🔍',
    difficulty: 'simple',
    category: 'discovery',
    theme: 'neon',
    estimatedMinutes: 3,
    sandboxReady: true,
    requiresCheckpointsEngine: false,
    accentHex: '#00f5d4',
    tagline: 'Tap a starter beacon and walk toward a custom-pinned proximity ring to unseal a concealed Link.',
    ogDescription:
      'Try Hidden Signal Hunt live with zero sign-in — test SPRAY.LAND proximity radar triggers (6m default radius + custom N/E offset pin) and concealed surface Links, then deploy to any Land.',
    primitives: ['Trigger (press_tap)', 'Trigger (proximity_enter · offset pin)', 'Hidden Link (scrubbed)'],
    badgeLabel: 'Signal Seeker',
    mcpTools: ['list_activity_templates', 'create_activity', 'fire_trigger', 'list_links'],
    requiredDeployFields: ['offsetNorthM', 'offsetEastM', 'proximityRadiusM', 'hiddenUrl']
  },
  {
    num: '02',
    slug: 'block-collector',
    templateId: 'block-collector',
    title: 'Block Collector',
    emoji: '🧩',
    difficulty: 'simple',
    category: 'collection',
    theme: 'amber',
    estimatedMinutes: 5,
    sandboxReady: true,
    requiresCheckpointsEngine: false,
    accentHex: '#ffd166',
    tagline: 'Circle a Land cube tapping face-anchored beacons (North, East, Crown — expandable to N) to earn a shareable stamp card.',
    ogDescription:
      'Play Block Collector live in 3D with zero sign-in — orbit a Land cube, collect deduplicated face stamps (with tall-Land Crown clamp), export a shareable PNG stamp card, and deploy to any Land.',
    primitives: ['Triggers (press_tap ×N + face anchor)', 'Surface Media Link (≤512px)', 'Badge + PNG Card'],
    badgeLabel: 'Block Collector',
    mcpTools: ['list_activity_templates', 'create_activity', 'create_trigger', 'create_link'],
    requiredDeployFields: ['requireSequentialStamps', 'stamps']
  },
  {
    num: '03',
    slug: 'cross-land-portal-hop',
    templateId: 'cross-land-portal-hop',
    title: 'Cross-Land Portal Hop',
    emoji: '🌀',
    difficulty: 'medium',
    category: 'transport',
    theme: 'cyber',
    estimatedMinutes: 5,
    sandboxReady: true,
    requiresCheckpointsEngine: false,
    accentHex: '#38bdf8',
    tagline: 'Jump your viewport between linked Lands in 1 tap or test consensual 3D Object transport with fit checks and snapshot backup.',
    ogDescription:
      'Try Cross-Land Portal Hop live with zero sign-in — teleport between twin Lands with a return breadcrumb and test multi-party 3D Object transport policies (keep_all / keep_links_only / strip_all).',
    primitives: ['Transport Link (consensual return)', 'Viewport Teleport', 'Entity Transport + Snapshot'],
    badgeLabel: 'Portal Hopper',
    mcpTools: ['create_activity', 'transport_viewport', 'propose_object_transport', 'list_transport_requests'],
    requiredDeployFields: ['targetParcelId']
  },
  {
    num: '04',
    slug: 'secret-phrase-vault',
    templateId: 'secret-phrase-vault',
    title: 'Secret Phrase Vault',
    emoji: '💬',
    difficulty: 'medium',
    category: 'chat_unlock',
    theme: 'magenta',
    estimatedMinutes: 6,
    sandboxReady: true,
    requiresCheckpointsEngine: false,
    accentHex: '#ff5ca8',
    tagline: 'Solve a riddle plaque, whisper a secret /command in Land Chat, and unlock an Old-Medium archive gated on-land.',
    ogDescription:
      'Try Secret Phrase Vault live with zero sign-in — test spoiler-free ephemeral slash commands (/aurora in demo), hashed phrase matching, low-res previews, and GPS-gated full-res archival unlocks.',
    primitives: ['Hidden Chat Command (ephemeral)', 'Old-Medium Link (on_land_unlock)', 'Vault Keyholder Badge'],
    badgeLabel: 'Vault Keyholder',
    mcpTools: ['create_activity', 'create_trigger', 'create_link', 'submit_land_chat_command'],
    requiredDeployFields: ['secretCommand', 'unlockHint']
  },
  {
    num: '05',
    slug: 'neighborhood-build-jam',
    templateId: 'neighborhood-build-jam',
    title: 'Neighborhood Build Jam',
    emoji: '🤝',
    difficulty: 'medium',
    category: 'collaborative_build',
    theme: 'solar',
    estimatedMinutes: 10,
    sandboxReady: true,
    requiresCheckpointsEngine: false,
    accentHex: '#fb923c',
    tagline: 'Open a themed build jam where humans and AI agents submit remixes to a jam-scoped Accept/Reject review queue.',
    ogDescription:
      'Try Neighborhood Build Jam live with zero sign-in — switch between Human/AI Agent submitter (3-pending spam cap) and DAO Reviewer casting binary Accept/Reject votes with honest non-DAO badge fallback.',
    primitives: ['Proposal Queue (activityId-scoped)', 'Land DAO Voting', 'AI Agent Attribution'],
    badgeLabel: 'Featured Builder',
    mcpTools: ['create_activity', 'list_proposals', 'get_proposal_status', 'get_land_dao'],
    requiredDeployFields: ['jamTheme', 'endsAt']
  },
  {
    num: '06',
    slug: 'physical-key-relay',
    templateId: 'physical-key-relay',
    title: 'Physical Key Relay',
    emoji: '🔑',
    difficulty: 'advanced',
    category: 'consensus_key',
    theme: 'emerald',
    estimatedMinutes: 8,
    sandboxReady: true,
    requiresCheckpointsEngine: true,
    accentHex: '#34d399',
    tagline: 'Sweep 3→∞ perimeter checkpoints (15-min arming TTL) to arm the live camera scanner for 2+ human visual consensus.',
    ogDescription:
      'Try Physical Key Relay live with zero sign-in — sweep 3-ring triangle or 4-corner square perimeter Spatial Checkpoints (15-min arming TTL, solo or shared team relay) to arm multi-camera consensus with honest Relay Verified badge fallback.',
    primitives: ['Spatial Checkpoints Gate (3→∞)', 'Physical Object Consensus (120s)', 'Faucet / Badge Fallback'],
    badgeLabel: 'Relay Verified',
    mcpTools: ['create_checkpoint_group', 'add_checkpoints_batch', 'register_consensus_key', 'get_consensus_status'],
    requiredDeployFields: []
  },
  {
    num: '07',
    slug: 'tactile-gravity-pedestal',
    templateId: 'tactile-gravity-pedestal',
    title: 'Tactile Gravity Pedestal',
    emoji: '🧪',
    difficulty: 'advanced',
    category: 'physics_blueprint',
    theme: 'violet',
    estimatedMinutes: 6,
    sandboxReady: true,
    requiresCheckpointsEngine: true,
    accentHex: '#a78bfa',
    tagline: 'Ordered 4-gate 3D trajectory course (with GPS-only 2D ground shadow fallback) powering typed post-v1 WebXR physics hooks.',
    ogDescription:
      'Try Tactile Gravity Pedestal live with zero sign-in — walk an ordered 4-gate 3D trajectory course with footprint-scaled timer, 1.8m comfort Apex Orb, GPS-only 2D ground shadow fallback, dashed parabolic guide arc, and live physicsMeta JSON hooks.',
    primitives: ['Ordered 4-Gate Checkpoints (next_only)', 'Trigger (move_drag)', 'Typed physicsMeta + WebXR Hooks'],
    badgeLabel: 'Spatial Physics Pioneer',
    mcpTools: ['create_activity', 'create_checkpoint_group', 'add_checkpoints_batch', 'get_checkpoint_progress'],
    requiredDeployFields: []
  },
  {
    num: '08',
    slug: 'land-circuit-run',
    templateId: 'land-circuit-run',
    title: 'Land Circuit Run',
    emoji: '🏁',
    difficulty: 'advanced',
    category: 'checkpoint_course',
    theme: 'cyber',
    estimatedMinutes: 5,
    sandboxReady: true,
    requiresCheckpointsEngine: true,
    accentHex: '#38bdf8',
    tagline: 'Chained Stage 1 one-way arches → Stage 2 Boost Arch + 800ms Finish Pad dwell with Spatial LOD and Top-10 IRL leaderboard.',
    ogDescription:
      'Try Land Circuit Run live with zero sign-in — race chained one-way Spatial Checkpoint arches, trigger 800ms Finish Pad dwell, preview Ring/Spiral/Grid generators with Spatial LOD ≤19, offline passNonce retry queue, and Top-10 IRL leaderboard.',
    primitives: ['Chained 1-Way Gate Arches (∞)', '800ms Finish Dwell + LOD ≤19', 'Top-10 IRL Leaderboard'],
    badgeLabel: 'Circuit Record Holder',
    mcpTools: ['create_checkpoint_group', 'add_checkpoints_batch', 'list_checkpoints', 'get_checkpoint_progress', 'get_checkpoint_leaderboard'],
    requiredDeployFields: []
  }
]);

const DEMO_BY_SLUG = new Map(PLAY_DEMO_SPECS.map((s) => [s.slug, s]));

/**
 * Looks up a canonical `/play/<slug>` demo spec (case-insensitive).
 * @param {string} slug
 */
export function getPlayDemoSpec(slug) {
  const clean = String(slug || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  return DEMO_BY_SLUG.get(clean) || null;
}

/**
 * Parses `window.location` or a URL-like `{ pathname }` for `/play` and `/play/<slug>`.
 * @param {{ pathname?: string } | null | undefined} loc
 */
export function parsePlayLocation(loc) {
  if (!loc || typeof loc.pathname !== 'string') {
    return { isPlay: false, isHub: false, isGuide: false, slug: '', spec: null };
  }
  const clean = loc.pathname.trim().replace(/\/+$/, '').toLowerCase();
  if (clean === '/play') {
    return { isPlay: true, isHub: true, isGuide: false, slug: '', spec: null };
  }
  if (clean === '/play/guide') {
    return { isPlay: true, isHub: false, isGuide: true, slug: 'guide', spec: null };
  }
  const match = clean.match(/^\/play\/([a-z0-9-]+)$/);
  if (!match) {
    return { isPlay: false, isHub: false, isGuide: false, slug: '', spec: null };
  }
  const slug = match[1];
  return {
    isPlay: true,
    isHub: false,
    isGuide: false,
    slug,
    spec: getPlayDemoSpec(slug)
  };
}

/**
 * Scales a default timed-course countdown window proportionally to a Land's footprint width
 * relative to a 14m reference block (creator-editable after deployment).
 * @param {number} footprintMeters
 * @param {number} [baselineSec]
 * @param {{ minSec?: number, maxSec?: number }} [bounds]
 */
export function computeScaledTimerSec(
  footprintMeters,
  baselineSec = 90,
  { minSec = 45, maxSec = 300 } = {}
) {
  const span = Number(footprintMeters);
  if (!Number.isFinite(span) || span <= 0) return baselineSec;
  const scaled = Math.round((span / 14) * baselineSec);
  return Math.max(minSec, Math.min(maxSec, scaled));
}

/**
 * Builds a copy-ready natural-language + structured MCP prompt any paired or autonomous AI agent
 * can execute to deploy or propose the selected activity onto a Land (respecting `public_edit_mode`).
 * @param {{ spec: any, parcelId?: string, definition?: Record<string, any> | null, origin?: string }} params
 */
export function buildAgentDeployPrompt({
  spec,
  parcelId = 'GLAND-YOUR_PARCEL',
  definition = null,
  origin = 'https://spray.land'
}) {
  const safeOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const target = String(parcelId || 'GLAND-YOUR_PARCEL').trim().toUpperCase() || 'GLAND-YOUR_PARCEL';
  const payload = definition
    ? JSON.stringify(definition, null, 2)
    : JSON.stringify(
        {
          templateId: spec.templateId,
          title: spec.title,
          category: spec.category,
          difficulty: spec.difficulty
        },
        null,
        2
      );
  return [
    `Deploy (or submit a proposal for) the SPRAY.LAND "${spec.title}" activity on Land ${target}.`,
    `Reference demo: ${safeOrigin}/play/${spec.slug}`,
    `1. Connect to SPRAY.LAND MCP (${safeOrigin}/.well-known/mcp/server-card.json).`,
    `2. Inspect permissions for ${target} and follow its public_edit_mode (proposal_required queues for Landholder/DAO approval; open_direct publishes directly; restricted rejects external additions). Never attempt to self-approve proposals.`,
    spec.templateId === 'cross-land-portal-hop'
      ? `3. Verify targetParcelId exists and is not ${target}. One-way A -> B activates immediately; return leg B -> A waits for Land B consent.`
      : spec.templateId === 'secret-phrase-vault'
        ? `3. Use a unique custom slash command (not /aurora) and a spoiler-free unlockHint.`
        : `3. Validate the spray-activity-v1 payload below using validate_activity if needed, then call create_activity.`,
    `MCP call arguments for create_activity:`,
    '```json',
    JSON.stringify({ parcelId: target, materializePrimitives: true, definition: JSON.parse(payload) }, null, 2),
    '```',
    `4. If mode is "proposed", return the proposalId so the Landholder or DAO can review and Accept/Reject via Governance.`
  ].join('\n');
}

/**
 * Builds a ready-to-run CLI snippet matching `bin/graffiland.mjs`.
 * @param {{ spec: any, parcelId?: string }} params
 */
export function buildCliDeployCommand({ spec, parcelId = 'GLAND-YOUR_PARCEL' }) {
  const target = String(parcelId || 'GLAND-YOUR_PARCEL').trim().toUpperCase() || 'GLAND-YOUR_PARCEL';
  return `npx graffiland activities create --parcel ${target} --template ${spec.templateId}`;
}
