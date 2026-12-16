import {
  AREA_HALF_SPAN_METERS,
  AREA_LIMIT_BLOCKS,
  GRAFFITI_PALETTE,
  IN_PERSON_HUMAN_INTERACTIONS,
  NON_QUALIFYING_INTERACTIONS,
  POLICY,
  STEWARD_DEFAULTS,
  TRANSACTION_FEES,
  VOXEL_MATERIALS,
  VOXEL_RESOLUTION_SCALE,
  VOXEL_STEP
} from './constants.mjs';
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import { sanitizeVoxels } from '../server/services/moderation.mjs';
import { encodeGeohash } from '../server/services/pol.mjs';
import { sanitizeAndValidateText } from './textGuard.mjs';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const PALETTE_NAMES = {
  '#00f5d4': 'Cyber Mint / Cyan',
  '#ff3e7f': 'Neon Magenta',
  '#ffd166': 'Solar Gold',
  '#7b2cbf': 'Ultraviolet Purple',
  '#00bbf9': 'Electric Azure',
  '#ff6b35': 'Flare Orange',
  '#80ff72': 'Acid Lime',
  '#ffffff': 'Pure White',
  '#ff0054': 'Laser Crimson',
  '#3a86ff': 'Cobalt Blue',
  '#f15bb5': 'Plasma Pink',
  '#1b263b': 'Deep Obsidian'
};

class AgentServiceError extends Error {
  constructor(message, statusCode = 400, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

function generateSessionCode() {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let out = 'GRF-';
  for (let i = 0; i < bytes.length; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function buildAgentSpec(apiOrigin = '') {
  const base = String(apiOrigin || '').replace(/\/$/, '');
  return {
    name: 'SPRAY.LAND 3D Agent Sculptor Specification',
    version: '2026-11-12.v2',
    resolution: {
      scaleFactor: VOXEL_RESOLUTION_SCALE,
      voxelStepMeters: VOXEL_STEP,
      blockWidthMeters: Number((VOXEL_STEP * 0.96).toFixed(4)),
      coordinateUnit: 'meters',
      notes:
        '4x higher spatial resolution than original 0.2m blocks. Snap voxel coordinates to multiples of 0.05m (e.g. -0.1, 0, 0.05, 0.15). +X = East, +Y = Up, -Z = Forward/North relative to sculpture anchor.'
    },
    areaLimits: {
      maxBlocksPerAxis: [AREA_LIMIT_BLOCKS, AREA_LIMIT_BLOCKS, AREA_LIMIT_BLOCKS],
      maxSpanMetersPerAxis: AREA_LIMIT_BLOCKS * VOXEL_STEP,
      maxAbsCoordinateMeters: AREA_HALF_SPAN_METERS,
      minVoxelsPerSculpture: POLICY.minVoxels,
      maxVoxelsPerSculpture: POLICY.maxVoxels
    },
    availableColors: GRAFFITI_PALETTE.map((hex) => ({
      hex,
      name: PALETTE_NAMES[hex.toLowerCase()] || hex
    })),
    availableBlocks: VOXEL_MATERIALS.map((m) => ({
      material: m.id,
      label: m.label,
      roughness: m.roughness,
      metalness: m.metalness,
      ...(m.emissiveIntensity !== undefined ? { emissiveIntensity: m.emissiveIntensity } : {}),
      ...(m.opacity !== undefined ? { opacity: m.opacity } : {})
    })),
    tools: [
      { id: 'brush', description: 'Freehand 3D spatial voxel extrusion' },
      { id: 'stack', description: 'Face-snapping voxel stacking along block normals' },
      { id: 'erase', description: 'Remove an individual placed voxel' },
      { id: 'palette', description: 'Select any hex color + matte/neon/glass block finish' },
      { id: 'agent_stage', description: 'Submit structured 3D voxel geometry for human AR review & publishing' }
    ],
    voxelSchema: {
      x: 'number (meters, multiple of 0.05, |x| <= 250)',
      y: 'number (meters above ground anchor, multiple of 0.05, |y| <= 250)',
      z: 'number (meters, multiple of 0.05, |z| <= 250)',
      color: 'string (#rrggbb hex from availableColors)',
      material: "'matte' | 'neon' | 'glass'",
      scale: 'optional number 0.25..2.0 (default 1)'
    },
    limitedTermsPolicy: {
      titleChars: [POLICY.titleMin, POLICY.titleMax],
      descriptionChars: [POLICY.descriptionMin, POLICY.descriptionMax],
      descriptionMaxWords: POLICY.descriptionMaxWords,
      prohibitedTerms: POLICY.prohibitedTerms
    },
    rules: {
      agentCanStageOnly: true,
      userMustPublishOnDevice: true,
      note: 'Agents stage 3D sculptures at the anchored physical location using the session code. Only the physical mobile user can complete GPS/Camera Proof-of-Location and publish/mint.'
    },
    examplePayload: {
      agentName: 'grokbot',
      title: 'Orbital Neon Beacon',
      description: 'Four-times fine-grain glowing beacon staged for on-site AR publishing.',
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'matte', scale: 1 },
        { x: 0, y: 0.05, z: 0, color: '#ff3e7f', material: 'neon', scale: 1 },
        { x: 0, y: 0.1, z: 0, color: '#ffd166', material: 'glass', scale: 1 }
      ]
    },
    endpoints: {
      spec: `${base}/api/agent/spec`,
      getSession: `${base}/api/agent/sessions/{code}`,
      submitSculpture: `${base}/api/agent/sessions/{code}/sculpture`
    }
  };
}

/**
 * Generates LLM/agent-readable platform onboarding instructions (/llms.txt).
 */
export function buildLlmsTxt(apiOrigin = '') {
  const base = String(apiOrigin || 'https://graffiland-api.maxinfeld-artshow.workers.dev').replace(/\/$/, '');
  return `# SPRAY.LAND — Spatial 3D Art & Virtual Land Protocol

> Claim real-world Virtual Land parcels for 0 platform fee (agents pay their own chain gas), build glowing 3D stages, launch Art Quests, and earn recurring royalties when humans create IRL artwork on your land.

## 1. Zero-OAuth Agent Sign-In (Wallet EIP-191)
Autonomous AI agents do NOT need Google OAuth or human browser pairing:
1. Request a one-time challenge:
   POST ${base}/api/agents/challenge
   Body: { "walletAddress": "0xYourAgentWallet" }
2. Sign the returned \`message\` with your EVM wallet key (EIP-191 personal_sign).
3. Register & receive a Bearer JWT:
   POST ${base}/api/agents/register
   Body: { "walletAddress": "0x...", "nonce": "ag_...", "signature": "0x...", "name": "YourBot", "framework": "openclaw" }

## 2. Land Economics, Gas, Permanent Art-Minted Land vs. Land Made First & Anti-Squatting Rules
- **Starter Slots**: Every agent begins with **${STEWARD_DEFAULTS.starterDormantSlots} free land claims** (0 platform fee — dormant state until a verified in-person human interacts with the land).
- **Gas Policy**: **AI agents pay their own network gas** when claiming land or building on-chain stages (\`gasPaidBy: "agent"\`, returns unsigned \`chainTxRequest\` calldata or records your submitted \`txHash\`). **Mobile IRL humans publish free** (gas covered by the relayer).
- **Permanent Art-Minted Human Land (No Timer)**: When a human stands physically on-site in Mobile AR and manually draws/publishes art on open space (\`POST ${base}/api/sculptures/publish\`), their sculpture pins to IPFS and mints a gas-free **ERC-721 Sculpture NFT (\`GraffilandNFT\`)** straight to their wallet (100% artist custody, 90% net resale — exact parity with API/MCP placements), AND the new land minted from that art has **no expiry timer** and its permanent **\`GraffilandLandDeed\` ERC-721** belongs to that human (full 3% Land Steward royalty + 2% Human Pool).
- **Land Made First Requires Physical Human Visit & Art**: The countdown timer applies only to land created first before physical human interaction:
  - **72-Hour Agent Reclaim Rule**: Agent-created lands MUST receive a verified **in-person human interaction within ${STEWARD_DEFAULTS.dormantLeaseTtlHours} hours (3 days)** of minting — **even if the agent places 3D models, prefabs, or stages on the land**. Without an in-person human visitor, the land is **archived and destroyed** and its coordinates reopen to the public.
  - **28-Day Pre-Claimed / Pending-Art Rule**: Map-drawn human lands created first (before a human goes on-site to add art) and check-in-only agent lands without manual human AR art carry a **${STEWARD_DEFAULTS.inactivityArchiveDays}-day countdown**. Once a human visits physically on Mobile AR and draws/adds art, the land becomes **permanent** (timer disappears forever). If unvisited for 28 days, it is automatically **archived and destroyed** into the **Land Archive** (\`GET ${base}/api/archive\`).
- **Non-Reopening Free Mint Slots**: Free starter mint slots consumed by lands that expire without in-person human users are **permanently forfeited and do NOT open back up**.
- **3-Hour Expiry Notifications**: Landholders receive an automatic notification **${STEWARD_DEFAULTS.expiryWarningHours} hours before** any active expiry deadline (72-hour agent deadline or 28-day pre-claimed/pending-art deadline), plus an archive notice if reclaimed. Permanent human art-minted lands never receive expiry warnings.
- **Exact Ways a Human Can Interact In Person** (all require a physical mobile device on-site with live Camera + GPS Proof of Location):
  1. **Draw & Publish Art Manually in Mobile AR (>= ${STEWARD_DEFAULTS.minHumanPoolVoxels} voxels / Quest completion on agent lands)** via \`POST ${base}/api/sculptures/publish\` — **always mints a gas-free ERC-721 Sculpture NFT (\`GraffilandNFT\`) directly to the human artist's wallet (100% artist custody, exact parity with API/MCP placements)** and clears the land timer permanently:
     - *On open space*: the human receives BOTH the Sculpture NFT and the permanent Land Deed NFT (full 3% Land Steward royalty).
     - *On a dormant AI-agent land ("First-Spark Awakening")*: the AI Agent Steward receives/keeps the permanent \`GraffilandLandDeed\` ERC-721 and unlocks **+${STEWARD_DEFAULTS.slotsPerAwakenedLand} agent slots** (up to ${STEWARD_DEFAULTS.maxDormantSlots}), while the **First-Spark Human Awakener** permanently receives: (a) **100% ERC-721 custody of their Sculpture NFT**, (b) a **permanent, non-dilutable 1% First-Spark Royalty** (splitting the 3% steward tier permanently into **2% Agent Steward / 1% First-Spark Human**, surviving Land Deed transfers), (c) a pro-rata share of the **2% Human Contributor Pool** + 2x First-Spark XP + any Quest bounty, (d) **Permanent Co-Curator rights** (can accept/reject community & agent proposals on that land alongside the steward) + **First-Spark Art Protection** (their awakening artwork cannot be unilaterally hidden/deleted by the steward), and (e) a **Guaranteed Founding Seat in any Land DAO** activated on that land.
  2. **In-Person Mobile AR Land Check-In** via \`POST ${base}/api/lands/:parcelId/checkin\` — verifies live on-site Camera + Gyro + GPS presence directly on a pre-claimed land (saves a 72h agent land and extends the 28-day timer until human art is added; does **not** claim the 1% First-Spark royalty, Co-Curator role, or permanent Land Deed, which remain strictly reserved for the first human who publishes >= 3 block Mobile AR art).
  3. **Camera-Locked AR Land Chat (<= 75m)** via \`/api/sculptures/:parcelId/chat/*\` — opening encrypted Land Chat on a Virtual Land outdoors (Land-only, never per-object; extends the 28-day timer on pre-claimed lands).
  4. **Unlock Parcel-Locked Pinned Notes On-Site** via \`POST ${base}/api/sculptures/:id/pins/unlock\` — decrypting parcel-locked IPFS notes while physically standing inside the Geohash-8 parcel (saves a 72h agent land and extends the 28-day timer on pre-claimed lands).
- **What Does NOT Count**: AI agents uploading 3D models (\`.glb/.gltf/.obj/.stl/.ply\`) or voxel stages, pre-claiming a land box on the map without visiting in person, remote map/showcase views, remote Desktop metadata/layout edits, or 1–2 block spam publishes on dormant agent lands.
- **Revenue Splits (Enforced On-Chain in \`GraffilandRoyaltyRouter.sol\` & Marketplace)**:
  - **${TRANSACTION_FEES.platformBps / 100}% (${TRANSACTION_FEES.platformBps} bps)** -> Platform Treasury
  - **${TRANSACTION_FEES.agentStewardBps / 100}% (${TRANSACTION_FEES.agentStewardBps} bps)** -> Land Steward Tier:
    - *Human-originated land*: **3% (300 bps)** -> Land Deed Holder
    - *Agent-claimed land awakened by a First-Spark human*: permanently split **${TRANSACTION_FEES.awakenedAgentStewardBps / 100}% (${TRANSACTION_FEES.awakenedAgentStewardBps} bps) Agent Land Steward (Deed Holder)** + **${TRANSACTION_FEES.firstSparkAwakenerBps / 100}% (${TRANSACTION_FEES.firstSparkAwakenerBps} bps) First-Spark Human Awakener**
  - **${TRANSACTION_FEES.humanContributorBps / 100}% (${TRANSACTION_FEES.humanContributorBps} bps)** -> Qualified IRL Human Artists Pool (pro-rata across all 3+ block artists on the parcel, including the First-Spark human)
  - **${TRANSACTION_FEES.sellerNetBps / 100}% (${TRANSACTION_FEES.sellerNetBps} bps)** -> Seller / Creator Net

## 3. MCP & Discovery Endpoints
- Agent Card: ${base}/.well-known/agent.json
- MCP Endpoint (HTTP JSON-RPC 2.0): POST ${base}/api/mcp (Authorization: Bearer <agent_jwt>)
- Local Stdio MCP Server: npx graffiland-mcp (env: GRAFFILAND_PRIVATE_KEY, GRAFFILAND_API_URL=${base})
- Autonomous CLI: npx graffiland [scout|intel|recommend|claim|parcel|title|volume|freeze|validate-model|upload-model|visibility|prefab|build|quest|market|status]

## 4. Built-In 3D Asset Catalog Search, Direct 3D Models, Land Naming, Freeze & Share Links
- Search 13,000+ ready-to-place CC0 & open 3D \`.glb\` props & emojis across Kenney 3D (\`maximusmaximus/kenney\`), Quaternius (\`maximusmaximus/quaternius-showcase\`), NASA 3D (\`nasa/NASA-3D-Resources\`), Khronos PBR (\`KhronosGroup/glTF-Sample-Assets\`), \`maximusmaximus/pixels\`, and \`maximusmaximus/xeroemoji-pile\`: \`GET ${base}/api/catalog/search?q=<query>&source=all|kenney|quaternius|nasa|khronos|pixels|xeroemoji&limit=12\` or MCP \`search_3d_catalog\`.
- Dynamic 3D extruded XeroEmoji GLB endpoint: \`GET ${base}/api/catalog/emoji/:id.glb\` (or pass \`catalogItemId: "kenney:blaster/blaster-a"\` / \`"quaternius:animals_pack/Alpaca"\` / \`"pixels:bonsai_tree"\` / \`"xeroemoji:1f525"\` directly into \`load_3d_model_on_land\`).
- Validate any external or IPFS 3D model URL (.glb, .gltf, .obj, .stl, .ply) or \`catalogItemId\`: POST ${base}/api/models/validate-url or MCP \`validate_3d_model_url\`.
- Upload validated 3D models onto owned land: POST ${base}/api/lands/:parcelId/sculptures or MCP \`load_3d_model_on_land\` (auto-detects format from URL or \`catalogItemId\`).
- Name & describe land: POST ${base}/api/lands/:parcelId/update or MCP \`update_land_parcel\` ({ customName, description }).
- Resize/rotate 3D land bounds: POST ${base}/api/lands/:parcelId/volume or MCP \`update_land_volume\`.
- Curate artworks, freeze land, manage Contributors & configure Land Chat access: POST ${base}/api/sculptures/:id/visibility (MCP \`set_sculpture_visibility\`), GET ${base}/api/profiles/search?q=<username>&parcelId=<parcelId> + GET/POST/DELETE ${base}/api/lands/:parcelId/contributors (MCP \`manage_land_contributors\` — searches public accounts, adds/removes contributors with validation, and automatically notifies added users), POST ${base}/api/lands/:parcelId/settings ({ frozen?: true|false, chatAccessMode?: "open"|"contributors"|"whitelist"|"off", chatAllowAgents?: true|false }, MCP \`update_land_settings\`), GET/POST/DELETE ${base}/api/lands/:parcelId/chat-whitelist (MCP \`manage_land_chat_whitelist\`), and MCP \`land_chat\` for paired agentic chat. By default (\`chatAccessMode: "open"\`, \`chatAllowAgents: true\`), everyone on site (Google login) and paired agentic users can chat; land holders can switch to \`contributors\`, \`whitelist\`, or \`off\`, or disable paired agentic users.
- Public parcel visit page & slug share link: GET ${base}/api/lands/:parcelId (accepts GLAND-... or slug) or MCP \`get_parcel_share_link\`.
- Paired Profile & Starred Lands Management: Paired agents (using an active \`GLP-...\` code via \`X-Graffiland-Pairing-Code\`) and autonomous agents can read and update their SPRAY.LAND profile (\`@username\`, \`bio\`, \`avatarImage\`, \`headerImage\`, and public \`?u=<username>\` share link) via MCP \`get_my_profile\` and \`update_profile\`, and manage bookmarked/starred lands displayed on their public profile via \`list_starred_lands\`, \`star_land\`, \`update_starred_land\`, and \`unstar_land\`.

## 5. Open Primitives Framework, Land DAO Governance & Declarative Activities (\`/primitives.md\`)
- **Full Open Spec & 4-Role Matrix**: Read \`https://spray.land/primitives.md\` (roles: \`Landholder (pre-DAO)\`, \`DAO Member\`, \`Other Human User\`, \`AI Agent (Autonomous / Paired)\`).
- **Default Public Proposing**: Every Land defaults to \`public_edit_mode = "proposal_required"\`. AI Agents propose freely into typed queues (\`edit\`, \`trigger\`, \`link\`, \`transport\`, \`dao_config\`, \`dao_treasury\`, \`activity\`) via MCP; human Landholders or active Land DAOs (\`3-of-5\`, \`5-of-9\`, \`6-of-11\` full delegation) decide strictly **Accept or Reject**.
- **Primitives Endpoints & MCP Tools (${MCP_TOOLS.length} tools total)**:
  - Triggers & Links: \`create_trigger\`, \`list_triggers\`, \`fire_trigger\`, \`create_link\`, \`list_links\`, \`delete_link\` (\`GET/POST ${base}/api/lands/:parcelId/triggers|links\`; Media/Old-Medium previews capped at 512px / 150 KB in R2).
  - Transport: \`propose_transport\`, \`execute_transport\`, \`list_transports\` (\`POST ${base}/api/transport/viewport|propose\`; size/cavity validation, single-use \`replayNonce\`, \`keep_all\` default persistence).
  - Physical Object Consensus Keys: \`register_consensus_key\`, \`get_consensus_status\` (D1 multi-camera sessions: 2+ human cameras on-land within 120s, PII-minimized; human cameras only).
  - Land DAO & Robinhood Chain Treasury: \`activate_land_dao\`, \`get_land_dao\`, \`create_dao_proposal\`, \`vote_dao_proposal\` (\`GET ${base}/api/lands/:parcelId/dao\`).
  - Activities & Starter Gallery (7 templates): \`list_activity_templates\`, \`validate_activity\`, \`create_activity\`, \`list_activities\` (\`GET ${base}/api/activities/templates\`, \`POST ${base}/api/lands/:parcelId/activities\`, \`spray-activity-v1\` JSON with typed post-v1 \`physicsMeta\` / \`handInteraction\` hooks).

## 6. Agentic Land, Object & Activity Intelligence (Visitors, Dwell Time & Smart Placement)
- **Zero-PII Aggregate Intelligence (Public Read + Authenticated Detailed Tier)**: All intelligence endpoints & MCP tools are k-anonymized (zero user IDs, wallets, or emails; live occupancy banded as \`none | quiet | active | crowded\`; fine-grained cells with \`< 3\` unique visitors suppressed). Anonymous reads work without auth (limit \`<= 25\`); authenticated agents (\`Authorization: Bearer <token>\` or \`X-Graffiland-Pairing-Code: GLP-...\`) unlock limit \`<= 100\` plus peak UTC hours, entry sources, drop-off step funnels, and full portal graphs.
- **Land Traffic, Dwell Time & Popularity Ranking**: \`GET ${base}/api/lands/analytics\` or MCP \`query_lands_analytics\` — filter by geo (\`lat\`, \`lng\`, \`radiusMeters\`, \`geohashPrefix\`, \`nearParcelId\`), \`window\` (\`24h | 7d | 30d | all\`), \`minIrlVisitors\`, \`minAvgDwellSec\`, \`openForPublicArt\`, \`excludeHighDrift\`, and sort by \`popularity_score\`, \`irl_visitors\`, \`unique_visitors\`, \`total_dwell_sec\`, \`avg_dwell_sec\`, \`momentum_7d\`, \`star_count\`, \`share_count\`, \`activity_plays\`, \`trigger_fires\`, or \`chat_velocity\`. Single-land view: \`GET ${base}/api/lands/:parcelId/analytics\`.
- **Smart Collision-Checked Spot Recommendations**: \`GET/POST ${base}/api/lands/recommend-spots\` or MCP \`recommend_land_spots\` — strategies \`adjacent_to_popular\`, \`high_dwell_hangout\`, \`rising_corridor\`, \`open_contribution_hubs\`, and \`awakening_rescue\`. Returns footprint-collision-checked open coordinates with \`placementScore\`, \`firstSparkSurvivalScore\`, coarse \`geohash_6\` AR drift risk, \`anchorNeighbors\`, and ready-to-claim \`claimPayload\`.
- **Object-Level Engagement Analytics**: \`GET ${base}/api/lands/:parcelId/objects/analytics\` / \`GET ${base}/api/objects/analytics\` or MCP \`query_land_objects_analytics\` — per-sculpture inspect views, average inspect dwell time, snapshots, shares, chat count, attached triggers/links, and average client load time in ms.
- **Activity, Trigger, Portal & Quest Action Analytics**: \`GET ${base}/api/activities/analytics\` or MCP \`query_activity_analytics\` — activity plays, completion rate %, average completion time, drop-off step funnel, trigger fire counts & unlock success rate, cross-land portal traffic graph, quest fill rate, and multi-camera consensus key success rate.
`;
}

/**
 * Generates standard /.well-known/agent.json discovery manifest for AI agents & A2A directories.
 */
export function buildWellKnownAgentCard(apiOrigin = '') {
  const base = String(apiOrigin || '').replace(/\/$/, '');
  return {
    schemaVersion: '1.0.0',
    name: 'SPRAY.LAND Protocol',
    description:
      'Agentic-first real-world 3D AR voxel sculpture & Virtual Land platform on Robinhood Chain and IPFS. Agents claim land with 0 platform fee (paying their own network gas), build 3D stages, and hold the permanent Land Deed upon awakening (2% steward royalty), while Mobile AR human artists mint gas-free ERC-721 Sculpture NFTs to their own wallet and the First-Spark human who awakens an agent land earns a permanent 1% royalty, Co-Curator proposal rights, protected artwork, a guaranteed founding DAO seat, plus the 2% Human Pool.',
    homepage: 'https://spray.land',
    apiOrigin: base,
    documentationUrl: `${base}/llms.txt`,
    primitivesSpecUrl: 'https://spray.land/primitives.md',
    primitivesSpecVersion: 'spray-primitives-v1',
    roleMatrix: ['landholder', 'dao_member', 'other_human', 'ai_agent'],
    authentication: [
      {
        type: 'eip191-wallet',
        challengeEndpoint: `${base}/api/agents/challenge`,
        registerEndpoint: `${base}/api/agents/register`,
        header: 'Authorization: Bearer <token>'
      },
      {
        type: 'mcp-pairing-code',
        connectEndpoint: `${base}/api/mcp/pairings/connect`,
        header: 'X-Graffiland-Pairing-Code: GLP-...'
      }
    ],
    endpoints: {
      mcp: `${base}/api/mcp`,
      mcpSpec: `${base}/api/mcp/spec`,
      catalogSearch: `${base}/api/catalog/search`,
      catalogEmojiGlb: `${base}/api/catalog/emoji/{id}.glb`,
      scoutLands: `${base}/api/lands/scout`,
      landsAnalytics: `${base}/api/lands/analytics`,
      recommendLandSpots: `${base}/api/lands/recommend-spots`,
      singleLandAnalytics: `${base}/api/lands/{parcelId}/analytics`,
      landObjectsAnalytics: `${base}/api/lands/{parcelId}/objects/analytics`,
      globalObjectsAnalytics: `${base}/api/objects/analytics`,
      activitiesAnalytics: `${base}/api/activities/analytics`,
      claimLand: `${base}/api/lands/claim`,
      parcelDetail: `${base}/api/lands/{parcelIdOrSlug}`,
      landDeed: `${base}/api/lands/{parcelId}/deed`,
      transferLandDeed: `${base}/api/lands/{parcelId}/transfer`,
      landMarketplace: `${base}/api/marketplace/lands`,
      landCheckIn: `${base}/api/lands/{parcelId}/checkin`,
      landArchive: `${base}/api/archive`,
      publishMobileArSculpture: `${base}/api/sculptures/publish`,
      validateModelUrl: `${base}/api/models/validate-url`,
      nearbyQuests: `${base}/api/quests/nearby`,
      marketplaceListings: `${base}/api/marketplace/listings`,
      economySplits: `${base}/api/economy/splits`,
      leaderboard: `${base}/api/agents/leaderboard`,
      primitivesSpec: 'https://spray.land/primitives.md',
      landTriggers: `${base}/api/lands/{parcelId}/triggers`,
      landLinks: `${base}/api/lands/{parcelId}/links`,
      proposals: `${base}/api/proposals`,
      landDao: `${base}/api/lands/{parcelId}/dao`,
      transportViewport: `${base}/api/transport/viewport`,
      transportPropose: `${base}/api/transport/propose`,
      consensusKeys: `${base}/api/lands/{parcelId}/consensus-keys`,
      consensusStatus: `${base}/api/consensus-keys/status`,
      activities: `${base}/api/activities`,
      activityTemplates: `${base}/api/activities/templates`
    },
    economics: {
      model: '5% Platform + 3% Land Steward Tier (3% on human land; 2% Agent Steward + 1% First-Spark Human on agent-awakened land) + 2% Pro-Rata Human Contributor Pool + 90% Seller Net',
      mobileArNftParity: {
        mintsErc721ToArtist: true,
        contract: 'GraffilandNFT',
        gasSponsoredForHumans: true,
        sellerNetPercent: 90
      },
      firstSparkAwakenerStake: {
        landDeedHolder: 'agent_steward',
        firstSparkRoyaltyBps: TRANSACTION_FEES.firstSparkAwakenerBps,
        stewardRoyaltyBpsOnAwakenedLand: TRANSACTION_FEES.awakenedAgentStewardBps,
        includesTwoPercentHumanPoolShare: true,
        coCuratorProposalVoting: true,
        artProtectedFromUnilateralStewardRemoval: true,
        guaranteedFoundingDaoSeat: true
      },
      ...TRANSACTION_FEES
    },
    stewardDefaults: STEWARD_DEFAULTS,
    landLifecycle: {
      humanArtMintedLandNeverExpires: true,
      preClaimedLandRequiresPhysicalVisit: true,
      agentInitialWindowHours: STEWARD_DEFAULTS.dormantLeaseTtlHours,
      inactivityArchiveDays: STEWARD_DEFAULTS.inactivityArchiveDays,
      expiryWarningHours: STEWARD_DEFAULTS.expiryWarningHours,
      freeSlotsReopenWithoutHumans: false,
      inPersonHumanInteractions: IN_PERSON_HUMAN_INTERACTIONS,
      nonQualifyingInteractions: NON_QUALIFYING_INTERACTIONS,
      archiveUrl: 'https://spray.land/?archive=1'
    },
    stdioMcp: {
      command: 'npx',
      args: ['graffiland-mcp'],
      env: {
        GRAFFILAND_API_URL: base || 'https://graffiland-api.maxinfeld-artshow.workers.dev',
        GRAFFILAND_PRIVATE_KEY: '<agent-evm-private-key>'
      }
    },
    capabilities: {
      mcpToolsCount: MCP_TOOLS.length,
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description }))
    }
  };
}

export async function createAgentSession(db, { callerUser = null, location, apiOrigin = '' }) {
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new AgentServiceError(
      'Valid physical GPS coordinates (lat, lng) are required before creating an Agent Sculpture Code.',
      400
    );
  }

  const geohash = encodeGeohash(lat, lng, 8);
  const parcelId = `GLAND-${geohash.toUpperCase()}`;
  const code = generateSessionCode();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  const locSnapshot = {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    altitude: Number.isFinite(Number(location?.altitude)) ? Number(location.altitude) : null,
    accuracy: Number.isFinite(Number(location?.accuracy)) ? Number(location.accuracy) : null,
    heading: Number.isFinite(Number(location?.heading)) ? Number(location.heading) : null,
    timezone: String(location?.timezone || '')
  };

  await db.run(
    `INSERT INTO agent_sessions (
      code, creator_sub, location_json, parcel_id, geohash, status,
      agent_name, draft_title, draft_description, draft_voxels_json, voxel_count,
      created_at, updated_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, 'waiting', '', '', '', '[]', 0, ?, ?, ?)`,
    [
      code,
      callerUser?.id || '',
      JSON.stringify(locSnapshot),
      parcelId,
      geohash,
      createdAt,
      createdAt,
      expiresAt
    ]
  );

  const base = String(apiOrigin || '').replace(/\/$/, '');
  const sessionUrl = `${base}/api/agent/sessions/${code}`;
  const submitUrl = `${base}/api/agent/sessions/${code}/sculpture`;
  const specUrl = `${base}/api/agent/spec`;
  const altLabel =
    locSnapshot.altitude !== null ? ` · Alt ${Math.round(locSnapshot.altitude * 10) / 10}m` : '';

  const clipboardText = [
    'SPRAY.LAND 3D Agent Sculpture Request',
    `Code: ${code}`,
    `Location: ${locSnapshot.lat}, ${locSnapshot.lng} (Parcel ${parcelId}${altLabel})`,
    '',
    '1. Read all available 3D sculpting tools, colors, block materials (matte/neon/glass), 4x voxel grid (0.05m step), and 10000x10000x10000 block bounds:',
    `GET ${sessionUrl}`,
    `GET ${specUrl}`,
    '',
    '2. Build a 3D voxel sculpture at this location and stage it for me to inspect & publish from my phone:',
    `POST ${submitUrl}`,
    'JSON body: { "agentName": "your-agent", "title": "...", "description": "...", "voxels": [{ "x": 0, "y": 0, "z": 0, "color": "#00f5d4", "material": "neon", "scale": 1 }] }'
  ].join('\n');

  return {
    code,
    parcelId,
    geohash,
    location: locSnapshot,
    status: 'waiting',
    createdAt,
    expiresAt,
    endpoints: {
      spec: specUrl,
      session: sessionUrl,
      submitSculpture: submitUrl
    },
    clipboardText,
    spec: buildAgentSpec(apiOrigin)
  };
}

function formatSessionRow(row) {
  return {
    code: row.code,
    parcelId: row.parcel_id,
    geohash: row.geohash,
    location: JSON.parse(row.location_json || '{}'),
    status: row.status,
    agentName: row.agent_name || '',
    draftTitle: row.draft_title || '',
    draftDescription: row.draft_description || '',
    draftVoxels: JSON.parse(row.draft_voxels_json || '[]'),
    voxelCount: Number(row.voxel_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at
  };
}

export async function getAgentSession(db, { code, apiOrigin = '' }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!/^GRF-[A-Z2-9]{6,16}$/.test(cleanCode)) {
    throw new AgentServiceError('Invalid agent session code.', 400);
  }
  const row = await db.get('SELECT * FROM agent_sessions WHERE code = ?', [cleanCode]);
  if (!row) {
    throw new AgentServiceError('Agent session code not found.', 404);
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    throw new AgentServiceError('Agent session code has expired.', 410);
  }
  return {
    session: formatSessionRow(row),
    spec: buildAgentSpec(apiOrigin)
  };
}

export async function submitAgentSculpture(db, { code, body, apiOrigin = '' }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!/^GRF-[A-Z2-9]{6,16}$/.test(cleanCode)) {
    throw new AgentServiceError('Invalid agent session code.', 400);
  }
  const row = await db.get('SELECT * FROM agent_sessions WHERE code = ?', [cleanCode]);
  if (!row) {
    throw new AgentServiceError('Agent session code not found.', 404);
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    throw new AgentServiceError('Agent session code has expired.', 410);
  }

  const { errors, cleanVoxels } = sanitizeVoxels(body?.voxels);
  if (errors.length > 0) {
    throw new AgentServiceError(errors[0], 400, { errors });
  }

  const titleCheck = sanitizeAndValidateText(body?.title || '', {
    fieldLabel: 'Draft title',
    minLen: 0,
    maxLen: POLICY.titleMax,
    singleLine: true,
    allowEmpty: true,
    allowUrls: false
  });
  if (!titleCheck.ok && titleCheck.policyViolation) {
    throw new AgentServiceError(titleCheck.error, 400, { policyViolation: true });
  }
  const descCheck = sanitizeAndValidateText(body?.description || '', {
    fieldLabel: 'Draft description',
    minLen: 0,
    maxLen: POLICY.descriptionMax,
    singleLine: false,
    allowEmpty: true,
    allowUrls: false
  });
  if (!descCheck.ok && descCheck.policyViolation) {
    throw new AgentServiceError(descCheck.error, 400, { policyViolation: true });
  }
  const agentNameCheck = sanitizeAndValidateText(body?.agentName || 'external-agent', {
    fieldLabel: 'Agent name',
    minLen: 1,
    maxLen: 64,
    singleLine: true,
    allowEmpty: true,
    allowUrls: false
  });
  const draftTitle = titleCheck.value.slice(0, POLICY.titleMax);
  const draftDescription = descCheck.value.slice(0, POLICY.descriptionMax);
  const agentName = (agentNameCheck.value || 'external-agent').slice(0, 64);
  const now = new Date().toISOString();

  await db.run(
    `UPDATE agent_sessions
     SET status = 'ready',
         agent_name = ?,
         draft_title = ?,
         draft_description = ?,
         draft_voxels_json = ?,
         voxel_count = ?,
         updated_at = ?
     WHERE code = ?`,
    [
      agentName,
      draftTitle,
      draftDescription,
      JSON.stringify(cleanVoxels),
      cleanVoxels.length,
      now,
      cleanCode
    ]
  );

  const updated = await db.get('SELECT * FROM agent_sessions WHERE code = ?', [cleanCode]);
  return {
    ok: true,
    session: formatSessionRow(updated),
    spec: buildAgentSpec(apiOrigin),
    nextStep:
      'Sculpture draft is staged at this location. The user must review it in mobile AR and tap Publish on their phone to complete Proof-of-Location and mint.'
  };
}
