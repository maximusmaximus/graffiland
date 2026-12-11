// @ts-check
/**
 * SPRAY.LAND Framework Layer 4 — Seed Gallery of 7 Playable Activities (Simple -> Advanced).
 *
 * Demonstrates every core primitive (Triggers, Hidden Triggers/Links, Surface Media Links,
 * Viewport & Entity Transport, Physical Object Consensus Keys, Land DAO/Public Proposals,
 * and typed Hand/Physics post-v1 hooks) on the open `spray-activity-v1` declarative contract.
 *
 * Zero Node-only built-ins — runs identically on Workers, Express, CLI, and React clients.
 */
import { ACTIVITY_SCHEMA_VERSION } from './activityBuilderService.mjs';

export const ACTIVITY_TEMPLATES = Object.freeze([
  {
    templateId: 'hidden-signal-hunt',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Hidden Signal Hunt',
    description:
      'Step onto a Land, tap the glowing starter beacon, and uncover a hidden surface Link left for explorers.',
    category: 'discovery',
    difficulty: 'simple',
    estimatedMinutes: 3,
    primitivesUsed: ['Trigger (press_tap)', 'Trigger (proximity_enter)', 'Hidden Link'],
    triggers: [
      {
        name: 'Starter Beacon Tap',
        description: 'Tap the entry marker to reveal the first clue.',
        triggerType: 'press_tap',
        targetType: 'land',
        isHidden: false,
        actionType: 'notify',
        actionPayload: { message: 'Signal locked! Walk 3m north to trigger the hidden cache.' }
      },
      {
        name: 'North Cache Proximity',
        description: 'Fires automatically when a visitor steps within 6m (editable 2–15m) of the pinned North cache offset.',
        triggerType: 'proximity_enter',
        targetType: 'land',
        proximityRadiusM: 6,
        offsetNorthM: 3,
        offsetEastM: 0,
        isHidden: false,
        actionType: 'reveal_hidden',
        actionPayload: { message: 'You uncovered the Hidden Signal Link!' }
      }
    ],
    links: [
      {
        title: 'Secret Explorer Log',
        description: 'Hidden digital zine revealed when the proximity beacon fires (scrubbed server-side until earned).',
        linkType: 'web',
        direction: 'pull',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        isHidden: true,
        unlockTriggerIndex: 1,
        surfaceAttachment: { face: 'north', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    options: {
      replayablePerVisit: false
    },
    rewards: [
      {
        rewardType: 'unlock_hidden',
        label: 'Hidden Signal Link',
        description: 'Unlocks the concealed surface Link on this Land.'
      }
    ],
    steps: [
      { order: 1, title: 'Tap the Starter Beacon', instruction: 'Tap the Press/Tap trigger on the Land card or AR overlay.' },
      { order: 2, title: 'Step within 6 meters of the pin', instruction: 'Walk toward the pinned North cache offset (drift cushion applies when GPS accuracy > 12m).' },
      { order: 3, title: 'Open the revealed Link', instruction: 'Inspect the newly visible surface Link.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'none', twoHanded: false, hapticPulseMs: 18, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'beacon_hud', hudTheme: 'neon', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'block-collector',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Block Collector',
    description:
      'Tap 3 distinct face-mounted beacons around a Land (north, east, top) to complete a neighborhood collector run.',
    category: 'collection',
    difficulty: 'simple',
    estimatedMinutes: 5,
    primitivesUsed: ['Triggers (press_tap ×3)', 'Surface Links (multi-face)', 'Badge Reward'],
    triggers: [
      {
        name: 'Stamp #1 — North Wall',
        description: 'Tap the north wall stamp on-land.',
        triggerType: 'press_tap',
        targetType: 'land',
        surfaceAttachment: { face: 'north', shapeAnchor: 'land' },
        actionType: 'notify',
        actionPayload: { message: 'North Wall Stamp collected!' }
      },
      {
        name: 'Stamp #2 — East Corner',
        description: 'Tap the east corner stamp on-land.',
        triggerType: 'press_tap',
        targetType: 'land',
        surfaceAttachment: { face: 'east', shapeAnchor: 'land' },
        actionType: 'notify',
        actionPayload: { message: 'East Corner Stamp collected!' }
      },
      {
        name: 'Stamp #3 — Crown Beacon',
        description: 'Tap the upper crown stamp (auto-clamps to eye-level + 4m on Lands taller than 10m).',
        triggerType: 'press_tap',
        targetType: 'land',
        surfaceAttachment: { face: 'top', shapeAnchor: 'land' },
        actionType: 'notify',
        actionPayload: { message: 'Crown Beacon Stamp collected!' }
      }
    ],
    links: [
      {
        title: 'Collector Map Card',
        description: 'Low-res visual stamp sheet (<= 512px / <= 150KB) attached to the front surface.',
        linkType: 'media',
        direction: 'bidirectional',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        fullResPolicy: 'creator_url',
        surfaceAttachment: { face: 'front', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    options: {
      requireSequentialStamps: false,
      clampCrownAboveMeters: 10,
      replayablePerVisit: false
    },
    rewards: [
      {
        rewardType: 'badge',
        label: 'Block Collector',
        description: 'Awarded IRL upon collecting all face-mounted stamps on this Land.'
      }
    ],
    steps: [
      { order: 1, title: 'Collect North Wall Stamp', instruction: 'Tap the North face beacon on-land.' },
      { order: 2, title: 'Collect East Corner Stamp', instruction: 'Tap the East face beacon on-land.' },
      { order: 3, title: 'Collect Crown Beacon Stamp', instruction: 'Look up and tap the Top/Crown beacon (any order unless sequential is enabled) to earn your badge & PNG card.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'tap_impulse', twoHanded: false, hapticPulseMs: 20, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'collector_bar', hudTheme: 'amber', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'cross-land-portal-hop',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Cross-Land Portal Hop',
    description:
      'Chain simple bidirectional Transport Links between neighboring Lands so visitors can teleport their viewport or propose moving a 3D artifact.',
    category: 'transport',
    difficulty: 'medium',
    estimatedMinutes: 5,
    primitivesUsed: ['Transport Link (bidirectional)', 'Viewport Teleport', 'Entity Transport (keep_all)'],
    triggers: [
      {
        name: 'Activate Portal Pad',
        description: 'Lights up the bidirectional Transport pad on the Land.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'transport',
        actionPayload: { transportKind: 'viewport', message: 'Portal engaged — pick any linked destination Land!' }
      }
    ],
    links: [
      {
        title: 'Linked Neighbor Portal',
        description: 'Consensual Transport Link: outgoing A -> B activates immediately; return leg opens once the destination Land approves.',
        linkType: 'transport',
        direction: 'bidirectional',
        entityType: 'land',
        targetParcelId: '',
        surfaceAttachment: { face: 'front', shapeAnchor: 'land' }
      }
    ],
    transports: [
      {
        label: 'Viewport Hop to Linked Land',
        transportKind: 'viewport',
        targetParcelId: '',
        featurePersistencePolicy: 'keep_all'
      }
    ],
    consensusKeys: [],
    options: {
      requiresTargetParcel: true,
      replayablePerVisit: false
    },
    rewards: [
      {
        rewardType: 'badge',
        label: 'Portal Hopper',
        description: 'Earned when initiating a cross-land viewport teleport on-land IRL (browsing remains open remotely).'
      }
    ],
    steps: [
      { order: 1, title: 'Tap the Portal Pad', instruction: 'Activate the portal trigger or open Surface Links.' },
      { order: 2, title: 'Teleport Viewport', instruction: 'Tap Go on the Transport Link to jump to the linked Land.' },
      { order: 3, title: 'Optional: Move an Object', instruction: 'Use Transport on a 3D object; triggers & links stay attached by default.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.3, collisionMode: 'none' },
    handInteraction: { interactionMode: 'gesture_wave', twoHanded: false, hapticPulseMs: 30, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'portal_ring', hudTheme: 'cyber', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'secret-phrase-vault',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Secret Phrase Vault',
    description:
      'Solve a clue posted on the Land, whisper the secret slash command privately in Land Chat, and unlock a Hidden Old-Medium Archive Link.',
    category: 'chat_unlock',
    difficulty: 'medium',
    estimatedMinutes: 6,
    primitivesUsed: ['Hidden Chat Command Trigger (ephemeral)', 'Hidden Media/Old-Medium Link (on_land_unlock)'],
    triggers: [
      {
        name: 'Vault Clue Plaque',
        description: 'Tap to read the spoiler-free riddle hinting at the secret chat phrase.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Clue: Read the hint and whisper the secret /command privately in Land Chat.' }
      },
      {
        name: 'Secret Phrase Lock',
        description: 'Hidden Chat Command trigger unlocked privately via Land Chat slash command.',
        triggerType: 'chat_command',
        targetType: 'land',
        isHidden: true,
        unlockMode: 'chat_command',
        chatCommand: '',
        unlockHint: 'Set a custom spoiler-free riddle hint for your Land.',
        actionType: 'reveal_hidden',
        actionPayload: {
          message: 'Vault unsealed! Hidden Old-Medium archive revealed.',
          announceUnlockToast: true
        }
      }
    ],
    links: [
      {
        title: 'Archival Street Zine',
        description: 'Low-res preview (<= 512px) visible remotely once unlocked; full-resolution archive unlocks on-land.',
        linkType: 'old_medium',
        direction: 'pull',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        isHidden: true,
        unlockTriggerIndex: 1,
        fullResPolicy: 'on_land_unlock',
        surfaceAttachment: { face: 'west', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    options: {
      requiresCustomSecretCommand: true,
      announceUnlockToast: true,
      replayablePerVisit: false
    },
    rewards: [
      {
        rewardType: 'unlock_hidden',
        label: 'Vault Keyholder',
        description: 'Unlocks the hidden Old-Medium Link via ephemeral Land Chat command (awards Profile badge IRL).'
      }
    ],
    steps: [
      { order: 1, title: 'Read the Clue Plaque', instruction: 'Tap the Vault Clue trigger on the Land.' },
      { order: 2, title: 'Whisper the secret /command', instruction: 'Submit your slash command privately in Land Chat (never spoils other players).' },
      { order: 3, title: 'Preview or Unlock Full-Res', instruction: 'Inspect the low-res preview anywhere or stand on-land to open the full-resolution archive.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'none', twoHanded: false, hapticPulseMs: 22, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'chat_cipher', hudTheme: 'magenta', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'neighborhood-build-jam',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Neighborhood Build Jam',
    description:
      'Open a Land for collaborative community & AI Agent proposals—everyone proposes Triggers, Links, and 3D remixes while the Landholder or DAO Accepts/Rejects.',
    category: 'collaborative_build',
    difficulty: 'medium',
    estimatedMinutes: 10,
    primitivesUsed: ['Public Proposal Queue (proposal_required)', 'Land DAO Voting', 'MCP Agent Proposals'],
    triggers: [
      {
        name: 'Jam Prompt Board',
        description: 'Shows this week’s collaborative theme for humans and paired AI agents.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Build Jam theme: Solar Street Furniture — propose your remix!' }
      }
    ],
    links: [
      {
        title: 'Build Jam Moodboard',
        description: 'Bidirectional Link for pulling references and sending finished entries.',
        linkType: 'web',
        direction: 'bidirectional',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        surfaceAttachment: { face: 'east', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    options: {
      jamTheme: '',
      endsAt: '',
      maxPendingPerActor: 3,
      fallbackBadgeLabel: 'Featured Builder'
    },
    rewards: [
      {
        rewardType: 'treasury_grant',
        label: 'DAO Featured Builder Grant',
        amountEth: 0.01,
        description: 'Eligible for a Land DAO treasury vote when an active funded Treasury exists; otherwise auto-switches to the Featured Builder Profile badge.'
      }
    ],
    steps: [
      { order: 1, title: 'Check the Jam Prompt', instruction: 'Tap the Jam Prompt Board trigger on the Land.' },
      { order: 2, title: 'Propose a Trigger, Link, or Remix', instruction: 'Submit directly from the UI or let your paired AI agent propose via MCP.' },
      { order: 3, title: 'Landholder / DAO Review', instruction: 'Stewards review typed queues and tap Accept or Reject.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.25, collisionMode: 'box' },
    handInteraction: { interactionMode: 'pinch_scale', twoHanded: true, hapticPulseMs: 18, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'studio_jam', hudTheme: 'solar', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'physical-key-relay',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Physical Key Relay',
    description:
      'Walk your device through a 3-checkpoint perimeter gate on the Land to arm the scanner, then gather 2+ on-land human cameras within 120 seconds on a real-world artifact to unlock a Faucet drop. Expandable to unlimited perimeter checkpoints.',
    category: 'consensus_key',
    difficulty: 'advanced',
    estimatedMinutes: 10,
    primitivesUsed: [
      'Spatial Checkpoints (3-Zone Perimeter Gate, Any Order)',
      'Physical Object Consensus Key (2+ cameras / 120s)',
      'GPS + Visual dHash Correlation',
      'Per-User Faucet Reward'
    ],
    triggers: [
      {
        name: 'Relay Rally Ping',
        description: 'Invites nearby explorers to sweep the 3 perimeter zones and scan the physical artifact.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: {
          message: 'Sweep all 3 perimeter checkpoints to arm the scanner — 2 live cameras unlock the Faucet!'
        }
      }
    ],
    links: [],
    transports: [],
    consensusKeys: [
      {
        name: 'Street Artifact Token',
        description: 'Any real-world physical badge, collectible, or sculpture agreed upon by the Landholder/DAO.',
        objectCategory: 'collectible',
        requiredCameras: 2,
        sessionWindowSec: 120,
        outcomeType: 'faucet_reward',
        outcomePayload: { rewardLabel: 'Relay Consensus Faucet Drop', rewardAmountEth: 0.002 }
      }
    ],
    checkpointGroups: [
      {
        name: 'Perimeter Verification Gate',
        description:
          'Pass through all 3 perimeter zones around the artifact in any order to prove authentic multi-angle presence and arm the live camera scanner. Add unlimited extra stations via batch API.',
        completionMode: 'all_any_order',
        visibility: 'visible',
        presenceMode: 'gps_or_ar',
        resetWindowSec: 0,
        repeatable: true,
        cooldownSec: 0,
        armingTtlSec: 900,
        sharedTeamRelay: false,
        maxSpeedMps: 15,
        onCompleteActionType: 'unlock_consensus_key',
        targetConsensusKeyIndex: 0,
        gateConsensusKey: true,
        onCompletePayload: {
          message: '3/3 perimeter angles verified — Physical Object Consensus Key scanner is ARMED!'
        },
        checkpoints: [
          {
            sortOrder: 0,
            label: 'North Approach',
            hint: 'Walk to the north side of the Land perimeter.',
            color: '#10b981',
            shape: 'cylinder',
            dx: 0,
            dy: 0,
            dz: -4.2,
            radiusM: 1.8,
            heightM: 3.0,
            onPassMessage: 'North Approach cleared!',
            onPassHapticMs: 22
          },
          {
            sortOrder: 1,
            label: 'East Flank',
            hint: 'Sweep across the east flank ring.',
            color: '#06b6d4',
            shape: 'cylinder',
            dx: 4.0,
            dy: 0,
            dz: 2.4,
            radiusM: 1.8,
            heightM: 3.0,
            onPassMessage: 'East Flank cleared!',
            onPassHapticMs: 22
          },
          {
            sortOrder: 2,
            label: 'West Flank',
            hint: 'Sweep across the west flank ring to complete the triangle.',
            color: '#34d399',
            shape: 'cylinder',
            dx: -4.0,
            dy: 0,
            dz: 2.4,
            radiusM: 1.8,
            heightM: 3.0,
            onPassMessage: 'West Flank cleared!',
            onPassHapticMs: 28
          }
        ]
      }
    ],
    rewards: [
      {
        rewardType: 'faucet_token',
        label: 'Relay Consensus Faucet Drop',
        amountEth: 0.002,
        description: 'Issued per participating on-land camera observer once perimeter gates clear (15-min arming TTL) and 2+ cameras agree. Auto-falls back to the persistent Relay Verified Profile badge when no Land Faucet is funded.'
      }
    ],
    steps: [
      { order: 1, title: 'Bring the Physical Object On-Land', instruction: 'Stand inside the Land bounds with at least one other human visitor.' },
      { order: 2, title: 'Clear 3 Perimeter Checkpoints', instruction: 'Walk your device through North Approach, East Flank, and West Flank in any order to arm the scanner.' },
      { order: 3, title: 'Open Physical Keys & Scan', instruction: 'Both armed visitors tap Verify Object with Live Camera within 120 seconds from distinct angles.' },
      { order: 4, title: 'Unlock Consensus Outcome', instruction: 'Quorum executes automatically with zero raw photo or home-coordinate PII stored.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0.5, restitution: 0.3, collisionMode: 'sphere' },
    handInteraction: { interactionMode: 'grab', twoHanded: false, hapticPulseMs: 35, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'consensus_scanner', hudTheme: 'emerald', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'tactile-gravity-pedestal',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Tactile Gravity Pedestal (Hand & Physics Blueprint)',
    description:
      'Annotated physics blueprint gated by an ordered 4-checkpoint 3D trajectory course (90s timer, breadcrumb reveal across cylinder, arch gate, elevated sphere & box). Clearing all 4 fires the move_drag impulse trigger and reveals the hidden spec link.',
    category: 'physics_blueprint',
    difficulty: 'advanced',
    estimatedMinutes: 6,
    primitivesUsed: [
      'Spatial Checkpoints (Ordered 4-Gate 3D Trajectory, 90s)',
      'Trigger (move_drag)',
      'Hidden Link Reveal on Clear',
      'Typed physicsMeta & handInteraction Hooks (post-v1 WebXR)'
    ],
    triggers: [
      {
        name: 'Tactile Toss / Drag Trigger',
        description: 'Playable today via drag/tap and auto-fired when the 4-gate 3D trajectory clears; carries full rigid-body & hand-grab metadata for WebXR clients.',
        triggerType: 'move_drag',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Impulse applied! Trajectory gates cleared & physics parameters synced.' },
        physicsMeta: {
          gravityEnabled: true,
          massKg: 1.8,
          restitution: 0.55,
          snapSurface: 'pedestal',
          collisionMode: 'sphere',
          notes: 'WebXR hand-grab + bounce physics executed by post-v1 spatial Interfaces; touch/drag fallback active now.'
        }
      }
    ],
    links: [
      {
        title: 'Open Primitives & Physics Spec',
        description: 'Documents how swappable WebXR/AR Interfaces read physicsMeta & handInteraction.',
        linkType: 'web',
        direction: 'pull',
        entityType: 'land',
        targetUrl: 'https://spray.land/primitives.md',
        surfaceAttachment: { face: 'top', shapeAnchor: 'land' }
      },
      {
        title: 'Unlocked Trajectory Blueprint JSON',
        description: 'Hidden spec link revealed per user once all 4 ordered 3D trajectory checkpoints are cleared within 90s.',
        linkType: 'web',
        direction: 'pull',
        entityType: 'land',
        isHidden: true,
        targetUrl: 'https://spray.land/primitives.md#27-spatial-checkpoints',
        surfaceAttachment: { face: 'front', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    checkpointGroups: [
      {
        name: '3D Trajectory Gate Sequence',
        description:
          'Pass your device through 4 ordered 3D gates within 90 seconds (breadcrumb next-only reveal) to fire the move_drag impulse trigger and reveal the hidden spec link.',
        completionMode: 'all_ordered',
        visibility: 'next_only',
        presenceMode: 'gps_or_ar',
        resetWindowSec: 90,
        repeatable: true,
        cooldownSec: 10,
        allowGps2dShadowFallback: true,
        maxSpeedMps: 15,
        onCompleteActionType: 'fire_trigger',
        targetTriggerIndex: 0,
        revealLinkIndex: 1,
        onCompletePayload: {
          message: '4/4 trajectory gates cleared! Move/Drag impulse fired & hidden spec link unlocked.',
          badgeLabel: 'Spatial Physics Pioneer'
        },
        checkpoints: [
          {
            sortOrder: 0,
            label: 'Gate 1: Pedestal Dock',
            hint: 'Step into the starting launch cylinder.',
            color: '#a78bfa',
            shape: 'cylinder',
            dx: -3.6,
            dy: 0,
            dz: 3.0,
            radiusM: 1.5,
            heightM: 2.8,
            onPassMessage: 'Gate 1 locked — arc toward Mid-Arc Ring!',
            onPassHapticMs: 18
          },
          {
            sortOrder: 1,
            label: 'Gate 2: Mid-Arc Ring',
            hint: 'Pass through the tilted walk-through arch.',
            color: '#38bdf8',
            shape: 'gate_plane',
            dx: -1.1,
            dy: 0.3,
            dz: 0.9,
            widthM: 2.6,
            depthM: 0.5,
            heightM: 2.8,
            yawDeg: 38,
            oneWay: false,
            onPassMessage: 'Gate 2 crossed — raise device to Elevated Apex!',
            onPassHapticMs: 22
          },
          {
            sortOrder: 2,
            label: 'Gate 3: Elevated Apex',
            hint: 'Raise your calibrated AR device through the floating orb at 1.8m (GPS-only phones use the 2D ground shadow ring).',
            color: '#f472b6',
            shape: 'sphere',
            dx: 1.3,
            dy: 1.8,
            dz: -1.1,
            radiusM: 0.6,
            requireAltitudeMatch: true,
            onPassMessage: 'Apex orb cleared — land on Catch Pad!',
            onPassHapticMs: 28
          },
          {
            sortOrder: 3,
            label: 'Gate 4: Catch Pad',
            hint: 'Finish inside the oriented drop-zone box.',
            color: '#22d3ee',
            shape: 'box',
            dx: 3.6,
            dy: 0,
            dz: -3.0,
            widthM: 2.4,
            depthM: 2.4,
            heightM: 2.8,
            yawDeg: 38,
            onPassMessage: 'Catch Pad hit — Impulse Fired!',
            onPassHapticMs: 36
          }
        ]
      }
    ],
    rewards: [
      {
        rewardType: 'badge',
        label: 'Spatial Physics Pioneer',
        description: 'Earned IRL upon clearing the 4/4 Tactile Gravity Pedestal trajectory run and firing the WebXR physics blueprint.'
      }
    ],
    steps: [
      { order: 1, title: 'Inspect Physics & Hand Hooks', instruction: 'Review gravity, mass, restitution, and grab mode in the Visual Activity Builder.' },
      { order: 2, title: 'Run the 4-Gate 3D Trajectory (90s)', instruction: 'Follow next-only breadcrumbs from Pedestal Dock → Mid-Arc Ring → Elevated Apex (1.8m) → Catch Pad (scales with Land width).' },
      { order: 3, title: 'Auto-Fire Move/Drag & Reveal Link', instruction: 'Clearing Gate 4 fires the move_drag impulse trigger and unlocks the hidden trajectory spec link.' },
      { order: 4, title: 'Swap Interfaces Freely', instruction: 'Future WebXR / Ray-Ban / headset Interfaces execute the exact same JSON hooks.' }
    ],
    physicsMeta: {
      gravityEnabled: true,
      massKg: 1.8,
      restitution: 0.55,
      snapSurface: 'pedestal',
      collisionMode: 'sphere',
      notes: 'Canonical blueprint for future WebXR hand/physics model actions (PRD Sec 3.1 & 4).'
    },
    handInteraction: {
      interactionMode: 'grab',
      twoHanded: false,
      hapticPulseMs: 24,
      webxrTarget: 'post-v1',
      fallbackInput: 'tap_or_drag'
    },
    interfaceHints: { arOverlayMode: 'physics_blueprint', hudTheme: 'violet', swappableInterfaceContract: 'spray-primitives-v1' }
  },
  {
    templateId: 'land-circuit-run',
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    title: 'Land Circuit Run',
    description:
      'Pure spatial checkpoint speedrun & tour course featuring chained Stage 1 → Stage 2 one-way gate arches, live lap timer, repeatable runs, finish-pad dwell hold, and unlimited expansion via batch checkpoints.',
    category: 'checkpoint_course',
    difficulty: 'advanced',
    estimatedMinutes: 5,
    primitivesUsed: [
      'Spatial Checkpoints (One-Way Gate Planes, Chained Stages)',
      'Timed Reset Window (120s) + Repeatable Lap Cooldown',
      'Finish Pad Dwell Hold (800ms)',
      'Unlimited Batch Checkpoint Scaling (200/call)'
    ],
    triggers: [],
    links: [],
    transports: [],
    consensusKeys: [],
    checkpointGroups: [
      {
        name: 'Stage 1: Qualifying Loop',
        description:
          'Pass through 4 ordered one-way walk-through arches within 120 seconds to unlock Stage 2: Final Sprint Chute. Append unlimited extra arches via batch API.',
        completionMode: 'all_ordered',
        visibility: 'visible',
        presenceMode: 'gps_or_ar',
        resetWindowSec: 120,
        repeatable: true,
        cooldownSec: 15,
        maxSpeedMps: 18,
        onCompleteActionType: 'unlock_checkpoint_group',
        targetCheckpointGroupIndex: 1,
        onCompletePayload: {
          message: 'Stage 1 cleared! Stage 2: Final Sprint Chute is now unlocked.'
        },
        checkpoints: [
          {
            sortOrder: 0,
            label: 'Arch 1: Start Gate',
            hint: 'Walk south through the glowing cyan start ribbon.',
            color: '#00f0ff',
            shape: 'gate_plane',
            dx: -3.5,
            dy: 0,
            dz: -3.0,
            widthM: 2.8,
            depthM: 0.5,
            heightM: 3.0,
            yawDeg: 0,
            oneWay: true,
            onPassMessage: 'Lap timer started! Head to Arch 2.',
            onPassHapticMs: 20
          },
          {
            sortOrder: 1,
            label: 'Arch 2: South Apex',
            hint: 'Turn east through the south corner arch.',
            color: '#38bdf8',
            shape: 'gate_plane',
            dx: -1.5,
            dy: 0,
            dz: 3.5,
            widthM: 2.8,
            depthM: 0.5,
            heightM: 3.0,
            yawDeg: 90,
            oneWay: true,
            onPassMessage: 'Split 2 recorded!',
            onPassHapticMs: 20
          },
          {
            sortOrder: 2,
            label: 'Arch 3: East Straight',
            hint: 'Sprint north through the east arch.',
            color: '#818cf8',
            shape: 'gate_plane',
            dx: 3.5,
            dy: 0,
            dz: 1.5,
            widthM: 2.8,
            depthM: 0.5,
            heightM: 3.0,
            yawDeg: 180,
            oneWay: true,
            onPassMessage: 'Split 3 recorded!',
            onPassHapticMs: 20
          },
          {
            sortOrder: 3,
            label: 'Arch 4: North Chicane',
            hint: 'Cut west through the chicane gate to unlock Stage 2.',
            color: '#f472b6',
            shape: 'gate_plane',
            dx: 1.5,
            dy: 0,
            dz: -3.5,
            widthM: 2.8,
            depthM: 0.5,
            heightM: 3.0,
            yawDeg: -90,
            oneWay: true,
            onPassMessage: 'Qualifying loop complete — Stage 2 unlocked!',
            onPassHapticMs: 32
          }
        ]
      },
      {
        name: 'Stage 2: Final Sprint Chute',
        description:
          'Unlocked once Stage 1 completes. Cross the boost gate and hold 0.8s inside the checkered finish box to claim the Circuit Record Holder badge.',
        completionMode: 'all_ordered',
        visibility: 'next_only',
        presenceMode: 'gps_or_ar',
        resetWindowSec: 60,
        repeatable: true,
        cooldownSec: 15,
        leaderboardEnabled: true,
        maxSpeedMps: 18,
        prerequisiteGroupIndex: 0,
        onCompleteActionType: 'reward',
        onCompletePayload: {
          message: 'FINISH! You cleared both chained stages of Land Circuit Run.',
          badgeLabel: 'Circuit Record Holder'
        },
        checkpoints: [
          {
            sortOrder: 0,
            label: 'Boost Arch',
            hint: 'Cross the center sprint ribbon.',
            color: '#f59e0b',
            shape: 'gate_plane',
            dx: 0,
            dy: 0,
            dz: -0.8,
            widthM: 3.0,
            depthM: 0.5,
            heightM: 3.2,
            yawDeg: 0,
            oneWay: true,
            onPassMessage: 'Boost arch cleared — hold inside Finish Box!',
            onPassHapticMs: 25
          },
          {
            sortOrder: 1,
            label: 'Finish Pad (0.8s Hold)',
            hint: 'Stop inside the glowing box for 0.8s to stop the clock.',
            color: '#22c55e',
            shape: 'box',
            dx: 0,
            dy: 0,
            dz: 2.2,
            widthM: 2.6,
            depthM: 2.6,
            heightM: 3.0,
            yawDeg: 0,
            dwellMs: 800,
            onPassMessage: 'Checkered flag! Circuit run verified.',
            onPassHapticMs: 45
          }
        ]
      }
    ],
    rewards: [
      {
        rewardType: 'badge',
        label: 'Circuit Record Holder',
        description: 'Awarded upon completing chained Stage 1 & Stage 2 gates within the lap timer.'
      }
    ],
    steps: [
      { order: 1, title: 'Enter Arch 1 (Start Gate)', instruction: 'Walk forward through the one-way cyan ribbon to start the 120s lap timer.' },
      { order: 2, title: 'Clear Stage 1 Qualifying Loop', instruction: 'Follow Arches 1 → 2 → 3 → 4 in order without triggering a wrong-direction flag.' },
      { order: 3, title: 'Sprint Through Chained Stage 2', instruction: 'Stage 2 unlocks automatically — pass the Boost Arch and hold 0.8s on the Finish Pad.' },
      { order: 4, title: 'Scale to Unlimited Gates', instruction: 'Add 10, 100, or 1,000+ extra checkpoints via the 2D Floor-Plan Editor or batch API.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'none', twoHanded: false, hapticPulseMs: 24, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'circuit_hud', hudTheme: 'cyan', swappableInterfaceContract: 'spray-primitives-v1' }
  }
]);

/**
 * Returns seed Activity templates filtered optionally by category and difficulty.
 * @param {{ category?: string, difficulty?: string }} [filters]
 */
export function listActivityTemplates({ category = '', difficulty = '' } = {}) {
  const cleanCat = String(category || '').trim().toLowerCase();
  const cleanDiff = String(difficulty || '').trim().toLowerCase();
  const templates = ACTIVITY_TEMPLATES.filter((t) => {
    if (cleanCat && cleanCat !== 'all' && t.category !== cleanCat) return false;
    if (cleanDiff && cleanDiff !== 'all' && t.difficulty !== cleanDiff) return false;
    return true;
  });
  return {
    templates,
    total: templates.length
  };
}

/**
 * Looks up a single Activity template by `templateId`.
 * @param {string} templateId
 */
export function getActivityTemplate(templateId) {
  const clean = String(templateId || '').trim().toLowerCase();
  return ACTIVITY_TEMPLATES.find((t) => t.templateId === clean) || null;
}
