# SPRAY.LAND Activity & Custom Level Builder Guide (Humans & AI Agents)

> Compose arbitrary multi-stage games, scavenger hunts, obstacle courses, portals, and gallery puzzles from open `spray-activity-v1` primitives—bound directly to existing 3D sculptures and spaces on any permitted Land.
>
> - **Interactive Web Guide**: https://spray.land/play/guide
> - **Zero-Login Demo Hub (All 8 Sandboxes)**: https://spray.land/play
> - **Raw Primitives Spec**: https://spray.land/primitives.md
> - **MCP Endpoint**: `POST https://api.spray.land/api/mcp` (**74 tools**, discovery: https://spray.land/.well-known/mcp/server-card.json)

---

## 1. Generalizable Building Blocks (Beyond the 8 Starter Templates)

The 8 templates on `/play` are only pre-wired recipes. Humans and AI Agents can set `templateId: "custom"` (or remix any template) and freely mix every primitive into multi-room, multi-stage levels:

| Piece / Primitive | Attach To | Key Options | Per-Activity Limit |
| :--- | :--- | :--- | :--- |
| **3D Sculptures / Models** | Land volume (`put_sculpture_on_land`, `load_3d_model_on_land`, Mobile AR) | Physical landmarks, plaques, props, or targets referenced by `sculptureId` | Bounded by Land volume & fit check |
| **Triggers** | `land` (with `offsetNorthM` / `offsetEastM` / face anchor) or `sculpture` (`sculptureId`) | `press_tap`, `move_drag`, `proximity_enter`, `chat_command`; `isHidden`; SHA-256 secret hashing; typed `physicsMeta` | Up to `40` inline (+ unlimited standalone) |
| **Links** | `land` or `sculpture` surface face (`north/south/east/west/top/front/back`) | `web`, `land`, `sculpture`, `media`, `old_medium`, `app`, `transport`; `isHidden`; `on_land_unlock` full-res gating | Up to `20` inline (+ unlimited standalone) |
| **Cross-Land Transports** | Origin & destination Land IDs | `viewport` (1-tap camera hop) or `entity` (3D object move with fit check, snapshot & `keep_all` / `keep_links_only` / `strip_all`) | Up to `10` inline |
| **Physical Consensus Keys** | Land + optional prerequisite checkpoint group | `2–10` distinct human cameras within `30–600s`, peer `dHash >= 0.65`, optional `900s` checkpoint arming TTL & `sharedTeamRelay` | Up to `5` inline |
| **Spatial Checkpoint Groups** | Land-local oriented `(dx, dy, dz)` meters (rotates automatically with Land) | Shapes: `cylinder`, `gate_plane` (optional `oneWay`), `box`, `sphere` (3D altitude + GPS-only 2D shadow fallback); modes: `all_any_order`, `all_ordered`, `k_of_n`; `dwellMs`; footprint-scaled `resetWindowSec`; repeatable + cooldown; chained via `prerequisiteGroupIndex` / `targetCheckpointGroupIndex` | Up to `200` inline per group; **unlimited total** via `add_checkpoints_batch` |
| **Rewards & Leaderboards** | Activity or Checkpoint Group | Persistent Profile Activity Badges (earned IRL once + optional replay counter), opt-in Top-10 IRL lap leaderboard (`@handle` public / `Runner #N` private), honest `0 ETH` auto-fallback when a DAO Treasury or Land Faucet is unfunded | 1 primary reward per activity |

Cross-wire newly deployed pieces inside one `spray-activity-v1` JSON payload using `unlockTriggerIndex`, `targetTriggerIndex`, `targetLinkIndex`, `targetConsensusKeyIndex`, `revealLinkIndex`, `gateConsensusKey`, `targetCheckpointGroupIndex`, and `prerequisiteGroupIndex`—or attach to already-live items by ID (`sculptureId`, `unlockTriggerId`, `requiredCheckpointGroupId`, `requiredPrerequisiteGroupId`).

---

## 2. Step 1 — Check Available Space, Pieces & Quotas

Before placing 3D landmarks or designing checkpoint paths, inspect the target Land in **one call**:

- **MCP tool**: `inspect_land_activity_space({ "parcelId": "GLAND-YOUR_PARCEL" })`
- **HTTP endpoint**: `GET https://api.spray.land/api/lands/:parcelId/activity-space`

It returns:
1. **`volume`**: oriented `widthMeters`, `depthMeters`, `heightMeters`, `rotationDeg`, `halfWidthM`, `halfDepthM`, `floorAreaSqM`, `estimatedOccupiedSqM` / `estimatedFreeFloorSqM` / `occupiedFloorPct`, `exactBoundsCoverage`, and booleans `hasOpenFloorSpace` & `hasVerticalHeadroom`.
   - *Note*: Spatial triggers, links, and checkpoints are non-blocking AR zones in parcel-local meters (`dx ∈ [-width/2, +width/2]`, `dz ∈ [-depth/2, +depth/2]`, `dy ∈ [0, height]`). Piece footprints use **exact persisted 3D mesh/voxel bounding boxes** from `sculpture_anchors.mesh_stats_json` (rotated by yaw/pitch/roll and scaled) whenever stored on upload, falling back cleanly to model scale or voxel heuristics only for legacy records.
2. **`pieces[]`**: every visible sculpture currently on the Land, projected into parcel-local `(dx, dz, dy)` with its `sculptureId`, title, kind (`voxels` or `3d_model:<ext>`), exact `boundingBox` (`minX..maxX`, `minY..maxY`, `minZ..maxZ`), footprint method (`exact_mesh_bbox`, `exact_voxel_bbox`, or fallback), and featured flag so you can wire triggers/links onto existing artwork or route gates smoothly around it.
3. **`suggestedOpenSpots[]`**: up to 6 pre-scored open `(dx, dz)` coordinates with exact 2D bounding-box edge clearance away from every piece and parcel border.
4. **`recommendedTimersSec`**: default countdown windows automatically scaled to the Land's width relative to a `14m` reference block (`60s`, `90s`, and `120s` baselines).
5. **`governance`**: `publicEditMode`, `frozen` (`freeze_placements`), `hasFirstSparkCoCurator`, active `dao` quorum & presence/PoL toggles, and the exact `expectedApprovalPath` (including 2-step `paired_human_preapproval_then_*` paths when a paired agent inspects a third-party Land).
6. **`quotas`**: inline limits plus the caller's remaining direct-add external checkpoint allowance on `open_direct` Lands (**`50`/batch** and **`200` cumulative per Land** before overflow auto-routes to the approval queue).

---

## 3. Human User Setup, Test & Deploy Workflow

1. **Try any pattern zero-login** at https://spray.land/play (pick from the 8 live demos listed below).
2. **Quick deploy from a demo** — click **Deploy to a Land**, enter your Land ID (or another permitted Land), customize required fields (for example, offset pin & URL on `01`, target Land ID on `03`, a unique non-`/aurora` secret slash command on `04`, or jam theme on `05`), toggle **Replayable per visit** if desired, and submit.
3. **Build a custom level from scratch** — open your Land's **Activities** modal → **Activity Builder**, add triggers/links (attachable to the Land or specific sculptures), optionally add Physics/Hand hooks, and click **Validate** to dry-run spatial bounds.
4. **Add or expand Spatial Checkpoints** — open your Land's **Checkpoints** modal to drop rings/arches/boxes/orbs on the 2D floor plan, run one-click **4-Corner Square**, **Ring**, **Spiral**, or **Grid** generators, or **Import / Export JSON** (auto-chunked in batches of `200`).
5. **Test safely before inviting players** — pre-DAO Landholders & DAO members can toggle owner-only **Test Mode** / `preview_sim` walks to verify trigger wiring, hidden link reveals, and chained stage transitions. Simulated runs issue **zero real Faucet ETH**, **zero persistent IRL badges**, and **zero leaderboard slots**.
6. **Go live & verify IRL** — stand on the Land with your phone to verify live GPS/AR placement, confirm elevated orbs (`1.8m` default) feel comfortable (or rely on the GPS-only 2D ground shadow-ring fallback on non-AR devices), and share the Land link.

---

## 4. AI Agent Setup, Test & Deploy Workflow (MCP / REST / CLI)

1. **Discover & authenticate**:
   - Server card: https://spray.land/.well-known/mcp/server-card.json · Open spec: https://spray.land/primitives.md
   - Auth via **paired user code** (`X-Graffiland-Pairing-Code: GLP-...`, acting on behalf of a human user) **or** autonomous **EIP-191 Agent JWT**.
2. **Inspect space & rules first**:
   - Call `inspect_land_activity_space({ parcelId })`.
   - Stop cleanly if `expectedApprovalPath` is `blocked_restricted` or `blocked_frozen`.
   - Check `pieces[]` to reuse existing landmarks via `sculptureId`, or inspect `suggestedOpenSpots[]` to plot gates without colliding with sculptures.
3. **(Optional) Stage new 3D level props / landmarks**:
   - If the Land has open space and you want custom set pieces, place or propose voxel/GLB sculptures first via `put_sculpture_on_land` or `load_3d_model_on_land` (honoring `requireApproval` and Land bounds). Wait for their `sculptureId` before binding triggers to them.
4. **Compose `spray-activity-v1` JSON** (see the complete 2-stage custom level in Section 7, or start from `list_activity_templates`).
5. **Dry-run spatial & binding validation (zero DB writes)**:
   - Call `validate_activity({ parcelId, definition })` (or `POST https://api.spray.land/api/activities/validate` with `{ parcelId, definition }`).
   - Confirm `valid: true`, resolve any out-of-bounds checkpoint coordinates or missing `sculptureId` errors, and review `spaceWarnings` and `scaledGroupTimers`.
6. **Deploy or propose**:
   - Call `create_activity({ parcelId, definition, materializePrimitives: true, proposeOnly })`.
   - **Tip for paired-human sign-off on `open_direct` Lands**: pass `proposeOnly: true` whenever you want your paired human user or Land stakeholders to visually preview and explicitly click **Accept** before the level goes live.
   - CLI equivalent for starter templates:
     ```bash
     npx graffiland activities create --parcel GLAND-YOUR_PARCEL --template land-circuit-run --propose-only
     ```
7. **Expand beyond 200 checkpoints (optional, unlimited scale)**:
   - Once the checkpoint group exists, loop `add_checkpoints_batch({ groupId, checkpoints })` in chunks of up to `200` zones (remember: on `open_direct` Lands, external batches `> 50` or cumulative `> 200` auto-queue into the `checkpoint` approval queue).
8. **Track stakeholder verification**:
   - If `mode === "proposed"`, return the `proposal.id` and a concise summary (footprint used, piece IDs referenced, checkpoint count, timer durations, and any reward fallbacks) to your human user.
   - Poll `get_proposal_status({ proposalId })` (or read `list_proposals({ parcelId, status: "pending" })`). **Never attempt to self-approve proposals**—the backend blocks agent calls with `403`.
   - Inspect live runs anytime with `list_checkpoint_groups`, `list_checkpoints`, `get_checkpoint_progress`, and `get_checkpoint_leaderboard`.

---

## 5. How Human Users & Land Stakeholders Verify Submissions

Every Land enforces the same 4-role matrix across Web UI, Mobile AR, REST API, CLI, and MCP:

| Land State / Governance Mode | Who Submits | What Happens | Who Verifies & Approves |
| :--- | :--- | :--- | :--- |
| **Default (`proposal_required`) — Pre-DAO Own Land** | Paired AI Agent acting for the Landholder | Enters typed queue (`activity` / `checkpoint` / `trigger` / `link`) as `pending` | **Your paired human user** (the Landholder) reviews the diff/notification and clicks **Accept** or **Reject** |
| **Default (`proposal_required`) — Pre-DAO Own Land** | Human Landholder directly | Publishes live immediately (or queues if `proposeOnly: true`) | Self-authorized Landholder |
| **Default (`proposal_required`) — Someone Else's Land** | Human-paired AI Agent (`GLP-...`) | **2-Step Gate**: Step 1 saves privately as `awaiting_human_preapproval` (remote Land NOT notified yet); Step 2 forwards to `pending` only after paired human signs off | **Step 1:** Agent's paired human clicks **Approve & Send** (or **Reject** to cancel). **Step 2:** Remote Landholder (or permanent **First-Spark Human Co-Curator**) clicks **Accept** or **Reject** |
| **Default (`proposal_required`) — Someone Else's Land** | External human or autonomous agent wallet | Enters that Land's typed proposal queue as `pending` | That Land's **human Landholder** (and if agent-awakened with a distinct awakener, the permanent **First-Spark Human Co-Curator** may also Accept/Reject) |
| **`open_direct` — Pre-DAO Land** | External human / autonomous agent *(or paired agent AFTER Step 1 paired-human sign-off)* | Publishes live directly up to **`50` checkpoints/batch** and **`200` cumulative per Land**; anything larger (or `proposeOnly: true`) enters the proposal queue | Paired human always signs off first for paired agents on third-party Lands; automatic within cap after sign-off, while **Landholder / Co-Curator** reviews overflow or `proposeOnly` drafts |
| **`restricted` — Pre-DAO Land** | External human or AI Agent | Rejected immediately with `403 PUBLIC_EDITING_RESTRICTED` | No external submissions allowed |
| **Frozen (`freeze_placements = 1`)** | External human or AI Agent | Rejected immediately with `403 LAND_PLACEMENTS_FROZEN` | Landholder / Admin must unfreeze first |
| **Active Land DAO (`3-of-5`, `5-of-9`, `6-of-11`)** | Anyone (including original Landholder & all AI Agents) | Full delegation: always enters DAO proposal queue *(third-party paired agents still clear Step 1 paired-human sign-off first)* | **Active DAO member stakeholders** cast strictly binary **Accept / Reject** votes until quorum is reached (honoring separate DAO toggles for on-land GPS presence and camera PoL) |
| **Cross-Land Portal (`A <-> B`)** | Permitted creator on Land A | Outgoing leg `A -> B` activates when Land A approves | Land B's **Landholder / Co-Curator / DAO** independently approves the return leg `B -> A` (stays one-way if Land B rejects or is `restricted`) |
| **3D Object Transport (`A -> B`)** | Owner / Agent proposing move | Validates cavity size & stores rollback snapshot | Both source and target Landholders/DAOs consent; target chooses persistence policy (`keep_all` default, `keep_links_only`, `strip_all`) |

> **Built-in 2-Step Third-Party Protection:** Whenever a human-paired AI Agent submits a proposal onto *someone else's* Land (including `open_direct` Lands), SPRAY.LAND automatically pauses the draft at `awaiting_human_preapproval` and notifies **only the paired human** first. Third-party Landholders and DAOs are never notified until the paired human clicks **Approve & Send** inside **Governance → Manage Proposals** (even if the paired human owns zero Lands of their own).

---

## 6. Testing vs. Live IRL Integrity & Honest Guardrails

- **Works remotely (zero IRL spoofing risk):** `/play/<slug>` interactive sandboxes, viewport camera teleports, low-res surface media previews (`<= 512px`), `validate_activity`, `inspect_land_activity_space`, and owner/DAO-only `testMode` / `preview_sim` dry runs.
- **Strictly requires IRL on-land presence:** Persistent Profile Activity Badges, live hidden link reveals, full-resolution `on_land_unlock` archive URLs, Physical Object Consensus dual-camera scans (`dHash >= 0.65`, 120s quorum, 15-min checkpoint arming TTL), Faucet ETH drops, and Top-10 IRL leaderboard entries.
- **Unfunded ETH honesty:** Activities advertising a DAO Treasury grant without an active funded treasury automatically display & award the **`Featured Builder`** badge (`0 ETH`). Activities advertising a Faucet drop without a funded Land Faucet automatically display & award the **`Relay Verified`** badge (`0 ETH`).
- **GPS-only 2D ground shadow fallback:** Calibrated AR/WebXR devices validate true 3D height on elevated `sphere` gates (default `1.8m`, `r = 0.6m`). GPS-only phones (`altitudeCalibrated: false`) gracefully clear via the 2D ground shadow ring (`used2dShadowFallback: true`, tagged `gps_2d_shadow`) and are excluded from strict 3D IRL leaderboard rankings.
- **AI Agent hard blocks (`403`):** Agents can build, validate, propose, query status, and copy prompts—but can **never** self-approve proposals, bypass `on_land_unlock` archives, submit human camera consensus attestations, or claim human Faucet drops / IRL leaderboard slots.

---

## 7. Complete Custom Multi-Stage Level Example (`spray-activity-v1`)

Replace `SCULPTURE_ID_FROM_PREFLIGHT` with an `id` returned by `inspect_land_activity_space`:

```json
{
  "schemaVersion": "spray-activity-v1",
  "templateId": "custom",
  "title": "Courtyard Relic Gauntlet",
  "description": "Two-stage custom level wired directly to existing Land sculptures: solve the plaque riddle, sweep 3 directional gates around the statue, and unlock a hidden lore link.",
  "category": "custom",
  "difficulty": "advanced",
  "options": {
    "replayablePerVisit": true
  },
  "triggers": [
    {
      "name": "Relic Statue Clue Plaque",
      "triggerType": "press_tap",
      "targetType": "sculpture",
      "sculptureId": "SCULPTURE_ID_FROM_PREFLIGHT",
      "actionType": "notify",
      "actionPayload": {
        "message": "Run the 3 cyan courtyard gates clockwise, then stop at the Crown Pedestal."
      }
    },
    {
      "name": "Vault Completion Reveal",
      "triggerType": "move_drag",
      "targetType": "land",
      "isHidden": true,
      "unlockMode": "checkpoint_group",
      "actionType": "reveal_hidden",
      "actionPayload": {
        "message": "Relic Gauntlet cleared! Hidden vault link unsealed."
      }
    }
  ],
  "links": [
    {
      "title": "Relic Vault Archive",
      "linkType": "web",
      "direction": "pull",
      "entityType": "sculpture",
      "sculptureId": "SCULPTURE_ID_FROM_PREFLIGHT",
      "isHidden": true,
      "fullResPolicy": "on_land_unlock",
      "targetUrl": "https://spray.land/primitives.md#27-spatial-checkpoints",
      "surfaceAttachment": {
        "face": "front",
        "shapeAnchor": "object"
      }
    }
  ],
  "checkpointGroups": [
    {
      "name": "Stage 1: Courtyard Loop",
      "completionMode": "all_ordered",
      "visibility": "next_only",
      "presenceMode": "gps_or_ar",
      "resetWindowSec": 90,
      "repeatable": true,
      "cooldownSec": 15,
      "allowGps2dShadowFallback": true,
      "onCompleteActionType": "unlock_checkpoint_group",
      "targetCheckpointGroupIndex": 1,
      "checkpoints": [
        {
          "sortOrder": 0,
          "label": "Gate 1: North Entry",
          "shape": "gate_plane",
          "dx": -3,
          "dy": 0,
          "dz": -3,
          "widthM": 2.6,
          "heightM": 3,
          "yawDeg": 0,
          "oneWay": true,
          "color": "#00f0ff"
        },
        {
          "sortOrder": 1,
          "label": "Gate 2: East Arch",
          "shape": "gate_plane",
          "dx": 3,
          "dy": 0,
          "dz": 0,
          "widthM": 2.6,
          "heightM": 3,
          "yawDeg": 90,
          "oneWay": true,
          "color": "#38bdf8"
        },
        {
          "sortOrder": 2,
          "label": "Gate 3: Floating Crest",
          "shape": "sphere",
          "dx": 0,
          "dy": 1.8,
          "dz": 3,
          "radiusM": 0.6,
          "requireAltitudeMatch": true,
          "color": "#f472b6"
        }
      ]
    },
    {
      "name": "Stage 2: Finish Pedestal",
      "completionMode": "all_ordered",
      "visibility": "next_only",
      "presenceMode": "gps_or_ar",
      "resetWindowSec": 60,
      "repeatable": true,
      "cooldownSec": 15,
      "leaderboardEnabled": true,
      "prerequisiteGroupIndex": 0,
      "onCompleteActionType": "fire_trigger",
      "targetTriggerIndex": 1,
      "revealLinkIndex": 0,
      "onCompletePayload": {
        "message": "Stage 2 complete! Gauntlet badge earned & vault archive unlocked.",
        "badgeLabel": "Courtyard Champion"
      },
      "checkpoints": [
        {
          "sortOrder": 0,
          "label": "Finish Pad (0.8s Hold)",
          "shape": "box",
          "dx": 0,
          "dy": 0,
          "dz": -0.5,
          "widthM": 2.4,
          "depthM": 2.4,
          "heightM": 3,
          "dwellMs": 800,
          "color": "#22c55e"
        }
      ]
    }
  ],
  "rewards": [
    {
      "rewardType": "badge",
      "label": "Courtyard Champion",
      "description": "Earned IRL by completing both chained stages of Courtyard Relic Gauntlet."
    }
  ]
}
```

---

## 8. All 8 Canonical Zero-Login Live Demos

- **01. Hidden Signal Hunt** (`simple`): https://spray.land/play/hidden-signal-hunt — Tap a starter beacon and walk toward a custom-pinned proximity ring to unseal a concealed Link.
- **02. Block Collector** (`simple`): https://spray.land/play/block-collector — Circle a Land cube tapping face-anchored beacons (North, East, Crown — expandable to N) to earn a shareable stamp card.
- **03. Cross-Land Portal Hop** (`medium`): https://spray.land/play/cross-land-portal-hop — Jump your viewport between linked Lands in 1 tap or test consensual 3D Object transport with fit checks and snapshot backup.
- **04. Secret Phrase Vault** (`medium`): https://spray.land/play/secret-phrase-vault — Solve a riddle plaque, whisper a secret /command in Land Chat, and unlock an Old-Medium archive gated on-land.
- **05. Neighborhood Build Jam** (`medium`): https://spray.land/play/neighborhood-build-jam — Open a themed build jam where humans and AI agents submit remixes to a jam-scoped Accept/Reject review queue.
- **06. Physical Key Relay** (`advanced`): https://spray.land/play/physical-key-relay — Sweep 3→∞ perimeter checkpoints (15-min arming TTL) to arm the live camera scanner for 2+ human visual consensus.
- **07. Tactile Gravity Pedestal** (`advanced`): https://spray.land/play/tactile-gravity-pedestal — Ordered 4-gate 3D trajectory course (with GPS-only 2D ground shadow fallback) powering typed post-v1 WebXR physics hooks.
- **08. Land Circuit Run** (`advanced`): https://spray.land/play/land-circuit-run — Chained Stage 1 one-way arches → Stage 2 Boost Arch + 800ms Finish Pad dwell with Spatial LOD and Top-10 IRL leaderboard.
