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
        description: 'Fires automatically when a visitor steps within 4m of the Land center.',
        triggerType: 'proximity_enter',
        targetType: 'land',
        proximityRadiusM: 4,
        isHidden: false,
        actionType: 'reveal_hidden',
        actionPayload: { message: 'You uncovered the Hidden Signal Link!' }
      }
    ],
    links: [
      {
        title: 'Secret Explorer Log',
        description: 'Hidden digital zine revealed when the proximity beacon fires.',
        linkType: 'web',
        direction: 'pull',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        isHidden: true,
        surfaceAttachment: { face: 'north', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    rewards: [
      {
        rewardType: 'unlock_hidden',
        label: 'Hidden Signal Link',
        description: 'Unlocks the concealed surface Link on this Land.'
      }
    ],
    steps: [
      { order: 1, title: 'Tap the Starter Beacon', instruction: 'Tap the Press/Tap trigger on the Land card or AR overlay.' },
      { order: 2, title: 'Step within 4 meters', instruction: 'Trigger the proximity beacon to reveal the Hidden Link.' },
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
        description: 'Tap the north wall stamp.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: '1/3 collected: North Wall Stamp!' }
      },
      {
        name: 'Stamp #2 — East Corner',
        description: 'Tap the east corner stamp.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: '2/3 collected: East Corner Stamp!' }
      },
      {
        name: 'Stamp #3 — Crown Beacon',
        description: 'Tap the upper crown stamp to complete the set.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: '3/3 complete! Block Collector badge earned.' }
      }
    ],
    links: [
      {
        title: 'Collector Map Card',
        description: 'Low-res visual stamp sheet attached to the front surface.',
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
    rewards: [
      {
        rewardType: 'badge',
        label: 'Block Collector',
        description: 'Awarded upon tapping all 3 surface stamps on the Land.'
      }
    ],
    steps: [
      { order: 1, title: 'Collect Stamp #1 (North)', instruction: 'Fire the North Wall trigger.' },
      { order: 2, title: 'Collect Stamp #2 (East)', instruction: 'Fire the East Corner trigger.' },
      { order: 3, title: 'Collect Stamp #3 (Crown)', instruction: 'Fire the Crown Beacon trigger to complete the run.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'tap_impulse', twoHanded: false, hapticPulseMs: 20, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'collector_bar', hudTheme: 'neon', swappableInterfaceContract: 'spray-primitives-v1' }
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
        title: 'Neighboring Plaza Portal',
        description: 'Bidirectional Transport Link connecting two neighborhood Lands.',
        linkType: 'transport',
        direction: 'bidirectional',
        entityType: 'land',
        targetParcelId: 'GLAND-9Q9P1',
        surfaceAttachment: { face: 'front', shapeAnchor: 'land' }
      }
    ],
    transports: [
      {
        label: 'Viewport Hop to Linked Land',
        transportKind: 'viewport',
        targetParcelId: 'GLAND-9Q9P1',
        featurePersistencePolicy: 'keep_all'
      }
    ],
    consensusKeys: [],
    rewards: [
      {
        rewardType: 'badge',
        label: 'Portal Hopper',
        description: 'Completed a cross-land viewport teleport via a bidirectional Link.'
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
      'Solve a clue posted on the Land, speak the secret `/aurora` slash command in Land Chat, and unlock a Hidden Old-Medium Archive Link.',
    category: 'chat_unlock',
    difficulty: 'medium',
    estimatedMinutes: 6,
    primitivesUsed: ['Hidden Chat Command Trigger (/aurora)', 'Hidden Media/Old-Medium Link (on_land_unlock)'],
    triggers: [
      {
        name: 'Vault Clue Plaque',
        description: 'Tap to read the riddle hinting at the secret chat phrase.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Clue: Speak the northern sky lights in Land Chat (/aurora).' }
      },
      {
        name: 'Aurora Phrase Lock',
        description: 'Hidden Chat Command trigger unlocked by typing /aurora in Land Chat.',
        triggerType: 'chat_command',
        targetType: 'land',
        isHidden: true,
        unlockMode: 'chat_command',
        chatCommand: '/aurora',
        unlockHint: 'Speak the glowing northern sky lights starting with /a...',
        actionType: 'reveal_hidden',
        actionPayload: { message: 'Vault unsealed! Hidden Old-Medium Zine revealed.' }
      }
    ],
    links: [
      {
        title: '1991 Polaroid Street Zine',
        description: 'Low-res preview cached on-land; full-resolution archive unlocks when physically on-land.',
        linkType: 'old_medium',
        direction: 'pull',
        entityType: 'land',
        targetUrl: 'https://spray.land',
        isHidden: true,
        fullResPolicy: 'on_land_unlock',
        surfaceAttachment: { face: 'west', shapeAnchor: 'land' }
      }
    ],
    transports: [],
    consensusKeys: [],
    rewards: [
      {
        rewardType: 'unlock_hidden',
        label: 'Vault Keyholder',
        description: 'Unlocks the hidden Old-Medium Link via Land Chat command.'
      }
    ],
    steps: [
      { order: 1, title: 'Read the Clue Plaque', instruction: 'Tap the Vault Clue trigger on the Land.' },
      { order: 2, title: 'Speak /aurora in Land Chat', instruction: 'Open Land Chat and enter /aurora to unlock the hidden trigger.' },
      { order: 3, title: 'Preview the Archive', instruction: 'Open the revealed Old-Medium Link modal to view preview & full-res policy.' }
    ],
    physicsMeta: { gravityEnabled: false, massKg: 0, restitution: 0.2, collisionMode: 'none' },
    handInteraction: { interactionMode: 'none', twoHanded: false, hapticPulseMs: 22, webxrTarget: 'post-v1' },
    interfaceHints: { arOverlayMode: 'chat_cipher', hudTheme: 'neon', swappableInterfaceContract: 'spray-primitives-v1' }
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
    rewards: [
      {
        rewardType: 'treasury_grant',
        label: 'DAO Featured Builder Grant',
        amountEth: 0.01,
        description: 'Eligible for a Land DAO treasury spend proposal vote upon acceptance.'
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
      'Bring a real-world artifact onto the Land and gather 2+ on-land human cameras within 120 seconds to reach multi-view consensus and unlock a Faucet drop.',
    category: 'consensus_key',
    difficulty: 'advanced',
    estimatedMinutes: 8,
    primitivesUsed: ['Physical Object Consensus Key (2+ cameras / 120s)', 'GPS + Visual dHash Correlation', 'Per-User Faucet Reward'],
    triggers: [
      {
        name: 'Relay Rally Ping',
        description: 'Invites nearby explorers to point their cameras at the physical artifact.',
        triggerType: 'press_tap',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Hold up the physical artifact — 2 live cameras on-land unlock the Faucet!' }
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
    rewards: [
      {
        rewardType: 'faucet_token',
        label: 'Relay Consensus Faucet Drop',
        amountEth: 0.002,
        description: 'Issued per participating on-land camera observer once 2+ cameras agree.'
      }
    ],
    steps: [
      { order: 1, title: 'Bring the Physical Object On-Land', instruction: 'Stand inside the Land bounds with at least one other human visitor.' },
      { order: 2, title: 'Open Physical Keys & Scan', instruction: 'Both visitors tap Verify Object with Live Camera within 120 seconds from distinct angles.' },
      { order: 3, title: 'Unlock Consensus Outcome', instruction: 'Quorum executes automatically with zero raw photo or home-coordinate PII stored.' }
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
      'Annotated blueprint showing typed `physicsMeta` and `handInteraction` schema hooks (`grab`, `gravityEnabled`, `restitution`) ready for post-v1 WebXR hand tracking while remaining playable today via Move/Drag triggers.',
    category: 'physics_blueprint',
    difficulty: 'advanced',
    estimatedMinutes: 4,
    primitivesUsed: ['Trigger (move_drag)', 'Typed physicsMeta Hook', 'Typed handInteraction Hook (post-v1 WebXR)'],
    triggers: [
      {
        name: 'Tactile Toss / Drag Trigger',
        description: 'Playable today via drag/tap; carries full rigid-body & hand-grab metadata for WebXR clients.',
        triggerType: 'move_drag',
        targetType: 'land',
        actionType: 'notify',
        actionPayload: { message: 'Impulse applied! Physics blueprint parameters synced to client.' },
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
      }
    ],
    transports: [],
    consensusKeys: [],
    rewards: [
      {
        rewardType: 'badge',
        label: 'Spatial Physics Pioneer',
        description: 'Deployed an Activity carrying post-v1 hand & physics schema hooks.'
      }
    ],
    steps: [
      { order: 1, title: 'Inspect Physics & Hand Hooks', instruction: 'Review gravity, mass, restitution, and grab mode in the Visual Activity Builder.' },
      { order: 2, title: 'Test Move/Drag Trigger Today', instruction: 'Fire the move_drag fallback trigger with haptic pulse feedback.' },
      { order: 3, title: 'Swap Interfaces Freely', instruction: 'Future WebXR / Ray-Ban / headset Interfaces execute the exact same JSON hooks.' }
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
