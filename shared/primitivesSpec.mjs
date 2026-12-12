// @ts-check
/**
 * SPRAY.LAND Open Primitives Specification (`spray-primitives-v1`) served at `/primitives.md`.
 * Enables third-party / alternate AR, WebXR, Ray-Ban Display, desktop, mobile, and CLI Interfaces
 * to swap cleanly on top of the exact same Land, Object, Trigger, Link, Transport, Physical Key,
 * Land DAO, and Declarative Activity primitives.
 */
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import { ACTIVITY_TEMPLATES } from './activityTemplates.mjs';

export const PRIMITIVES_SPEC_VERSION = 'spray-primitives-v1';

export const ROLE_MATRIX = Object.freeze([
  {
    role: 'Landholder (pre-DAO)',
    capabilities:
      'Full direct control of owned Land (Land Deed NFT holder), configure public_edit_mode (default proposal_required), activate Land DAO (3-of-5 / 5-of-9 / 6-of-11 full delegation), approve/reject proposals, register Physical Consensus Keys, set presence rules. On agent-awakened lands, shares proposal review with the First-Spark Human Co-Curator and cannot unilaterally hide/delete the First-Spark artwork.',
    expectedOutcomes:
      'Feels in control via typed notification queues across Chat, in-app UI, and paired agents; can delegate risk cleanly to a Land DAO as value grows.'
  },
  {
    role: 'DAO Member',
    capabilities:
      'Seated from the activating Landholder, the guaranteed First-Spark Human Awakener seat (if distinct), and chronological first N Land Chat members upon DAO activation (original Landholder becomes ordinary member). Create/manage proposals, vote strictly Accept/Reject on all settings & treasury spends, access Robinhood Chain treasury vault, receive extra alerts.',
    expectedOutcomes:
      'Participates remotely or on-land per separate Chat / Proposal / Major Decision / Camera PoL presence toggles; co-governs valuable Lands safely.'
  },
  {
    role: 'Other Human User',
    capabilities:
      'Publish gas-free Mobile AR sculptures (minted as ERC-721 GraffilandNFT directly to their wallet, exact parity with API placements), propose edits, Triggers, Links, Transports & Activities (approval required by default), trigger Hidden unlocks, play Gallery Activities, bring physical objects on-land for multi-camera consensus. The First-Spark human who awakens an agent land gains permanent Co-Curator proposal approval/rejection, 1% First-Spark royalty (from the 3% steward tier), protected artwork, and a guaranteed founding DAO seat.',
    expectedOutcomes:
      'Low-complexity fun with clear permissions, instant feedback, real on-chain ownership, and per-user Faucet / badge rewards.'
  },
  {
    role: 'AI Agent (Autonomous / Paired)',
    capabilities:
      'Propose freely via 74 MCP tools & REST (Activities, Spatial Checkpoints, Land space preflight, Triggers, Links, Transports, Physical Key registrations, DAO proposals), query proposal, checkpoint, leaderboard & consensus status via MCP, generate custom multi-stage spray-activity-v1 levels. Autonomous agents holding an awakened Land Deed keep the Deed + 2% steward royalty while the First-Spark human keeps 1% + Co-Curator rights. Cannot self-approve/execute proposals or submit human physical-camera attestations.',
    expectedOutcomes:
      'Drives engaging content loops reliably with machine-readable status tools while human Landholders, First-Spark Co-Curators & DAOs retain human-in-the-loop approval.'
  }
]);

/**
 * Generates the complete `/primitives.md` Open Primitives Specification in Markdown.
 * @param {{ publicOrigin?: string, apiOrigin?: string }} [opts]
 */
export function buildPrimitivesSpecMarkdown({
  publicOrigin = 'https://spray.land',
  apiOrigin = 'https://api.spray.land'
} = {}) {
  const pub = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const api = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');

  const roleRows = ROLE_MATRIX.map(
    (r) => `| **${r.role}** | ${r.capabilities} | ${r.expectedOutcomes} |`
  ).join('\n');

  const frameworkToolNames = [
    'create_trigger',
    'list_triggers',
    'fire_trigger',
    'create_link',
    'list_links',
    'delete_link',
    'list_proposals',
    'get_proposal_status',
    'respond_to_proposal',
    'activate_land_dao',
    'get_land_dao',
    'create_dao_proposal',
    'vote_dao_proposal',
    'propose_transport',
    'execute_transport',
    'list_transports',
    'register_consensus_key',
    'get_consensus_status',
    'inspect_land_activity_space',
    'validate_activity',
    'create_activity',
    'list_activities',
    'list_activity_templates',
    'list_play_demos',
    'submit_land_chat_command',
    'list_user_activity_badges',
    'create_checkpoint_group',
    'add_checkpoints_batch',
    'list_checkpoint_groups',
    'list_checkpoints',
    'get_checkpoint_progress',
    'get_checkpoint_leaderboard'
  ];

  const toolMap = new Map(MCP_TOOLS.map((t) => [t.name, t]));
  const toolLines = frameworkToolNames
    .map((name) => {
      const t = toolMap.get(name);
      if (!t) return null;
      const req =
        Array.isArray(t.inputSchema?.required) && t.inputSchema.required.length
          ? ` *(required: \`${t.inputSchema.required.join('`, `')}\`)*`
          : '';
      return `- \`${t.name}\`${req} — ${t.description}`;
    })
    .filter(Boolean)
    .join('\n');

  const templateLines = ACTIVITY_TEMPLATES.map(
    (tpl) => `- **${tpl.title}** (\`${tpl.templateId}\`, \`${tpl.category}\`, \`${tpl.difficulty}\`): ${tpl.description}`
  ).join('\n');

  return `# SPRAY.LAND Open Primitives Specification (\`${PRIMITIVES_SPEC_VERSION}\`)

> Open, interface-agnostic spatial primitives for collaborative games, autonomous AI Agents, multi-camera Physical Object Consensus Keys, and Land DAO Governance on SPRAY.LAND.
>
> - **Public Origin**: ${pub}
> - **API & MCP Origin**: ${api}
> - **MCP JSON-RPC Endpoint**: \`POST ${api}/api/mcp\` (**${MCP_TOOLS.length} tools total**)
> - **Related Discovery**: [\`/activities-guide.md\`](${pub}/activities-guide.md) · [\`/play\`](${pub}/play) · [\`/llms.txt\`](${pub}/llms.txt) · [\`/llms-full.txt\`](${pub}/llms-full.txt) · [\`/auth.md\`](${pub}/auth.md) · [\`/.well-known/agent.json\`](${pub}/.well-known/agent.json)

---

## 1. Explicit User Role Matrix

Every Interface (Web AR, Desktop 3D, WebXR, Ray-Ban Display, Mobile Native, CLI, or third-party app) MUST honor this role matrix:

| Role | Key Capabilities | Expected Outcomes |
| :--- | :--- | :--- |
${roleRows}

### 1.1 Asset Ownership, Mobile AR NFT Parity & First-Spark Co-Curator Rights

| Creation Path | Sculpture NFT (\`GraffilandNFT\`) | Land Deed NFT (\`GraffilandLandDeed\`) | Ongoing Royalty Split (\`10%\` total / \`90%\` seller net) | Curation & Governance Rights |
| :--- | :--- | :--- | :--- | :--- |
| **Human Mobile AR Art on Open Space** (\`POST /api/sculptures/publish\`) | **Minted gas-free ERC-721 to human artist** (100% custody, exact parity with API placements) | **Minted permanently to human artist** (no expiry timer) | \`5%\` Platform · **\`3%\` Land Steward (human)** · \`2%\` Human Pool | Full Landholder control (can activate Land DAO anytime) |
| **Human Mobile AR Art Awakening a Dormant Agent Land** (\`>= 3\` voxels) | **Minted gas-free ERC-721 to human artist** (100% custody, exact parity with API placements) | **Minted permanently to AI Agent Steward** (\`+2\` agent slots) | \`5%\` Platform · **\`2%\` Agent Steward** · **\`1%\` First-Spark Human** (permanent, non-dilutable) · \`2%\` Human Pool (includes First-Spark human) | **First-Spark Human is Permanent Co-Curator** (Accept/Reject proposals alongside steward, awakening art protected from unilateral removal, **Guaranteed Founding Land DAO Seat**) |
| **Later Human Mobile AR Art on Permanent Land** (\`>= 3\` voxels) | **Minted gas-free ERC-721 to human artist** (100% custody) | Unchanged (stays with current Deed holder) | Joins pro-rata **\`2%\` Human Contributor Pool** | Standard \`Other Human User\` (can propose edits/primitives; eligible for DAO seats via Land Chat) |
| **API / MCP 3D Placement** (\`put_sculpture_on_land\` / \`load_3d_model_on_land\`) | **Minted ERC-721 to proposing artist** (upon owner/co-curator approval if \`requireApproval\` is ON) | Unchanged (stays with current Deed holder) | Follows parcel's active split (\`3%\` or \`2%/1%\` + \`2%\` Human Pool) | Proposes freely via MCP; human Landholder, First-Spark Co-Curator, or DAO approves |

---

## 2. Core Primitives

### 2.1 Trigger
- **Types**: \`press_tap\`, \`move_drag\`, \`proximity_enter\`, \`chat_command\`.
- **Hidden Triggers**: Supported via \`isHidden: true\` with \`unlockMode\` (\`chat_command\`, \`key\`, \`physical_key\`, \`checkpoint_group\`); secret values are stored strictly as SHA-256 hashes.
- **Actions**: \`notify\`, \`reveal_hidden\`, \`open_link\`, \`transport\`, \`reward\`, \`webhook_event\`, \`custom\`.
- **Hand & Physics Hooks**: Optional typed \`physicsMeta\` JSON stored on triggers & activities for post-v1 spatial/WebXR model actions.
- **HTTP Routes**:
  - \`GET ${api}/api/lands/:parcelId/triggers\`
  - \`POST ${api}/api/lands/:parcelId/triggers\`
  - \`POST ${api}/api/triggers/:triggerId/fire\`
  - \`GET ${api}/api/lands/:parcelId/triggers/audit\`

### 2.2 Surface Link (Including Media / Old-Medium Previews)
- **Attachment**: Lives on surfaces or shapes (\`surfaceAttachment: { face, u, v, shapeAnchor }\`) of a Land or 3D Object.
- **Directions**: \`pull\`, \`send\`, \`bidirectional\`.
- **Types**: \`web\`, \`land\`, \`sculpture\`, \`media\`, \`old_medium\`, \`app\`, \`transport\`.
- **Media / Old-Medium Policy**: Platform caches low-res raster previews (\`<= 512px\`, \`<= 150 KB\`, strict PNG/JPEG/WebP/GIF — zero SVG) in R2 \`MEDIA_BUCKET\` (\`link-previews/\`). Tapping opens an inline preview modal exposing the creator's \`fullResPolicy\`:
  - \`creator_url\` — opens creator's external HTTPS URL.
  - \`linked_app\` — opens linked application URL.
  - \`on_land_unlock\` — requires verified on-land GPS presence to reveal full-res URL.
- **Security**: HTTPS allowlist + private/link-local IP SSRF blocking + strict raster MIME/size validation.
- **HTTP Routes**:
  - \`GET ${api}/api/lands/:parcelId/links\`
  - \`POST ${api}/api/lands/:parcelId/links\`
  - \`DELETE ${api}/api/links/:linkId\`

### 2.3 Transport (Viewport & Cross-Land Entity Movement)
- **Viewport Movement**: Teleport viewer camera to a destination Land via simple Link or Land ID (\`POST ${api}/api/transport/viewport\`; pull-only links blocked outbound). No mandatory Game sequence required.
- **Cross-Land Entity Movement**: Relocate a 3D Object (\`sculptureId\`) across Lands (\`POST ${api}/api/transport/propose\`, \`POST ${api}/api/transport/:id/execute\`, \`GET ${api}/api/transport\`).
- **Invariants**:
  1. Live destination size & open cavity validation via \`shared/sculpturePlacement.mjs\`.
  2. Multi-party consent verification across source and destination Landholders/DAOs (AI Agents always require human consent).
  3. **Feature Persistence Default**: \`keep_all\` (attached Triggers & Links move with the Object by default unless the receiving Landholder/DAO explicitly overrides to \`keep_links_only\` or \`strip_all\` in the approval notification).
  4. Single-use cryptographic \`replayNonce\` consumed atomically on execution (prevents replay attacks).

### 2.4 Physical Object Consensus Key
- **Model**: Landholder/DAO registers real-world physical items on a Land (\`POST ${api}/api/lands/:parcelId/consensus-keys\`).
- **Multi-Camera Consensus**: D1-backed sessions requiring **2+ distinct human cameras on-land within 120s** (configurable 2–10 cameras, 30–600s window) via \`POST ${api}/api/consensus-keys/:keyObjectId/attest\`.
- **Outcomes**: \`trigger\`, \`transport_user\`, \`transport_digital_twin\`, \`transport_both\`, \`faucet_reward\`.
- **Anti-Spoofing & Privacy Minimization**:
  - Enforces on-land GPS correlation, distinct observer hashes, distinct camera fingerprint hashes, \`>= 65%\` multi-view visual dHash Hamming similarity, replay nonce uniqueness, and rejects identical single-angle sensor clones.
  - Stores zero raw photos and never exposes raw user IDs or raw GPS coordinates in \`GET ${api}/api/consensus-keys/status\`.
  - AI Agent physical-object requirements are deferred to post-v1 (agents receive \`403 AGENT_PHYSICAL_CONSENSUS_DEFERRED\` on attestation endpoints, while \`register_consensus_key\` and \`get_consensus_status\` work via MCP).

### 2.5 Land DAO Governance & Robinhood Chain Treasury
- **Activation**: \`POST ${api}/api/lands/:parcelId/dao/activate\` delegates full control to the first \`N\` Land Chat members using quorum presets \`3-of-5\`, \`5-of-9\`, or \`6-of-11\`. Original Landholder becomes an ordinary member (direct unilateral mutations blocked).
- **Separate Physical Presence Toggles**: Independent switches for \`requirePresenceChat\`, \`requirePresenceProposals\`, \`requirePresenceMajorDecisions\`, and \`requirePolMajorDecisions\`.
- **Treasury Vault**: \`contracts/GraffilandLandTreasury.sol\` (per-Land native + ERC-20 vaults, ascending-signer EIP-712 \`SpendProposal\` quorum execution, pull-payment fallback) mirrored in D1 \`land_dao_treasury_ledger\`.
- **HTTP Routes**:
  - \`GET ${api}/api/governance/lands\`
  - \`GET ${api}/api/lands/:parcelId/dao\`
  - \`POST ${api}/api/lands/:parcelId/dao/activate\`
  - \`POST ${api}/api/lands/:parcelId/dao/proposals\`
  - \`POST ${api}/api/lands/:parcelId/dao/proposals/:id/vote\`
  - \`POST ${api}/api/lands/:parcelId/dao/treasury/deposits\`
  - \`GET ${api}/api/lands/:parcelId/dao/treasury/proposals/:id/bundle\`

### 2.6 Notifications & Typed Proposal Queues
- **Default Access**: Every Land defaults to \`public_edit_mode = "proposal_required"\` (open proposing; Landholder/DAO must explicitly restrict).
- **Separate Queues**: \`edit\`, \`trigger\`, \`link\`, \`transport\`, \`dao_config\`, \`dao_treasury\`, \`activity\`, \`checkpoint\`.
- **Strict Decisions**: Responses accept **strictly \`accept\` or \`reject\` only** (\`POST ${api}/api/proposals/:id/respond\`). Multi-surface alerts route to Chat, context-aware in-app Notifications, and paired agents.

### 2.7 Spatial Checkpoints & Gate Courses (Unlimited Scale)
- **Unlimited Zones**: Zero artificial DB cap per Land, group, or user. Add up to **\`200\` checkpoints per batch** (\`POST ${api}/api/checkpoint-groups/:groupId/checkpoints/batch\`) repeatedly for 1,000+ checkpoint courses, with paginated reads (\`offset\`/\`limit\` + optional \`nearLat/nearLng/radiusM\`) and normalized \`checkpoint_passes\` rows.
- **Land-Local Oriented Geometry**: Anchored at \`(dx, dy, dz)\` inside \`parcel.volume\` (rotates with the Land via \`shared/sculpturePlacement.mjs\`). Supports \`cylinder\`, \`gate_plane\` (with optional \`oneWay\` directional crossing), \`box\`, and \`sphere\` (3D elevated AR/WebXR orbs).
- **Pass-Through Detection**: Exact line-segment intersection (\`prev -> curr\`) prevents fast walkers from tunneling through small rings or thin gates, with optional dwell hold (\`dwellMs\`) and altitude matching (\`requireAltitudeMatch\`).
- **Completion Modes**: \`all_any_order\`, \`all_ordered\` (strict sequential \`1 -> 2 -> ... -> N\`), and \`k_of_n\` (\`requiredCount\`), plus optional \`resetWindowSec\`, \`repeatable\` + \`cooldownSec\`, \`visibility\` (\`visible\`, \`next_only\`, \`hidden\`), and stage chaining (\`requiredPrerequisiteGroupId\`).
- **Atomic Feature Activation**: Once \`passed_count >= required_count\`, atomically (\`activation_executed: 0 -> 1\`) triggers \`fire_trigger\`, \`reveal_hidden_link\`, \`reveal_hidden_trigger\`, \`open_link\`, \`unlock_consensus_key\`, \`transport_viewport\`, \`unlock_checkpoint_group\`, \`reward\`, \`notify\`, \`webhook_event\`, or \`custom\`.
- **Anti-Spoofing & Role Parity**: Bounded GPS jitter tolerance (\`min(accuracy * 0.5, 4m)\`), rejects coarse GPS (\`> 25m\`) on tight zones without calibrated AR pose, enforces \`maxSpeedMps\` (\`15 m/s\` default), single-use \`passNonce\` replay protection, blocks remote preview & AI agents from Faucet rewards.
- **HTTP Routes**:
  - \`GET ${api}/api/lands/:parcelId/checkpoint-groups\`
  - \`POST ${api}/api/lands/:parcelId/checkpoint-groups\`
  - \`PATCH ${api}/api/checkpoint-groups/:groupId\`
  - \`DELETE ${api}/api/checkpoint-groups/:groupId\`
  - \`GET ${api}/api/checkpoint-groups/:groupId/checkpoints\`
  - \`POST ${api}/api/checkpoint-groups/:groupId/checkpoints/batch\`
  - \`DELETE ${api}/api/checkpoints/:checkpointId\`
  - \`POST ${api}/api/checkpoint-groups/:groupId/cross\`
  - \`POST ${api}/api/checkpoint-groups/:groupId/reset\`
  - \`GET ${api}/api/checkpoint-groups/:groupId/progress\`

---

## 3. Declarative Activity Layer (\`spray-activity-v1\`)

Activities compose primitives into portable JSON validated by \`POST ${api}/api/activities/validate\` and published/proposed via \`POST ${api}/api/lands/:parcelId/activities\`.

### Typed Hand & Physics Hooks (\`webxrTarget: "post-v1"\`)
\`\`\`json
{
  "physicsMeta": {
    "gravityEnabled": true,
    "massKg": 1.8,
    "restitution": 0.55,
    "snapSurface": "pedestal",
    "collisionMode": "sphere"
  },
  "handInteraction": {
    "interactionMode": "grab",
    "twoHanded": false,
    "hapticPulseMs": 24,
    "webxrTarget": "post-v1",
    "fallbackInput": "tap_or_drag"
  }
}
\`\`\`

### Starter Gallery (${ACTIVITY_TEMPLATES.length} Seed Activities — \`GET ${api}/api/activities/templates\`)
${templateLines}

---

## 4. Framework MCP Tools (${frameworkToolNames.length} Activity & Framework / ${MCP_TOOLS.length} Total)

${toolLines}

---

## 5. Swappable Interface Contract

Any third-party client (WebXR headset, Meta Ray-Ban Display web companion, native iOS/Android AR app, desktop 3D viewer, or terminal agent) can swap out the reference UI by implementing against these invariants:
1. Authenticate via Google JWT (humans), EIP-191 Agent JWT (autonomous agents), or \`X-Graffiland-Pairing-Code: GLP-...\` (paired agents).
2. Read Land state via \`GET /api/lands/:parcelId/triggers\`, \`/links\`, \`/dao\`, \`/consensus-keys\`, \`/api/activities\`, and \`/api/transport\`.
3. Render proposal review screens using **Accept / Reject only** plus the inbound Transport feature persistence override (\`keep_all\` default).
4. Respect \`interfaceHints.swappableInterfaceContract = "spray-primitives-v1"\` and gracefully fall back from \`handInteraction\` to \`tap_or_drag\` when WebXR hand tracking is unavailable.
5. Never persist raw camera images or expose raw observer GPS in Physical Object Consensus flows.
`;
}
