import { GENERATED_CHANGELOG } from './generatedChangelog.mjs';

export const WHATS_NEW_PROD_URL = 'https://new.spray.land';
export const APP_PROD_URL = 'https://spray.land';

export const WHATS_NEW_CATEGORIES = Object.freeze([
  { id: 'all', emoji: '✨', label: 'All' },
  { id: 'new', emoji: '🆕', label: 'New' },
  { id: 'governance', emoji: '🏛️', label: 'Governance' },
  { id: 'interactive', emoji: '🎮', label: 'Interactive' },
  { id: 'creating', emoji: '🎨', label: 'Creating' },
  { id: 'exploring', emoji: '🗺️', label: 'Exploring' },
  { id: 'ai', emoji: '🤖', label: 'AI' },
  { id: 'social', emoji: '💬', label: 'Social' }
]);

/**
 * Core + Governance + Interactive SPRAY.LAND feature milestones.
 * Every user's Feature Rating automatically scales out of 100 across ALL active milestones
 * (including any newly merged features added to GENERATED_CHANGELOG.autoMilestones on push),
 * so launching a new feature lowers prior 100/100 scores until users explore what's new.
 */
export const CORE_FEATURE_MILESTONES = Object.freeze([
  {
    id: 'profile_setup',
    emoji: '🪪',
    label: 'Customize Profile',
    category: 'social',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-01',
    tip: 'Add a bio, custom avatar, or banner to make your page yours.',
    ctaLabel: 'Profile',
    ctaPath: '/?open=profile',
    visual: 'profile'
  },
  {
    id: 'own_land',
    emoji: '🗺️',
    label: 'Claim a Land',
    category: 'exploring',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-01',
    tip: 'Draw and claim your own 3D Land plot on the map or in person.',
    ctaLabel: 'Claim',
    ctaPath: '/?open=mint',
    visual: 'land_map'
  },
  {
    id: 'publish_art',
    emoji: '🖌️',
    label: 'Sculpt & Publish 3D Art',
    category: 'creating',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-01',
    tip: 'Paint or sculpt a 3D piece in Mobile AR and publish it live.',
    ctaLabel: 'Create',
    ctaPath: '/?open=studio',
    visual: 'sculpt'
  },
  {
    id: 'place_3d_model',
    emoji: '🧊',
    label: 'Place a 3D Model',
    category: 'creating',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-15',
    tip: 'Browse the 3D catalog (with Most Used sorting) or drop in your own 3D model.',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map',
    visual: 'gizmo'
  },
  {
    id: 'irl_permanent',
    emoji: '📍',
    label: 'Visit & Lock Land IRL',
    category: 'exploring',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-20',
    tip: 'Visit a Land in person on your phone to awaken and keep it permanently.',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map',
    visual: 'land_map'
  },
  {
    id: 'explore_lands',
    emoji: '🔭',
    label: 'Explore Lands & Art',
    category: 'exploring',
    weight: 1,
    isNew: false,
    addedDate: '2026-09-20',
    tip: 'Tour the 3D world map, check out Recent Lands, and inspect community art.',
    ctaLabel: 'Recent',
    ctaPath: '/?open=recent',
    visual: 'recent'
  },
  {
    id: 'agent_collab',
    emoji: '🤖',
    label: 'Pair an AI Helper',
    category: 'ai',
    weight: 1,
    isNew: false,
    addedDate: '2026-10-05',
    tip: 'Connect your AI helper to co-build 3D scenes under your account name.',
    ctaLabel: 'Pair',
    ctaPath: '/?open=pair',
    visual: 'ai_badge'
  },
  {
    id: 'manage_land',
    emoji: '⚙️',
    label: 'Customize a Land',
    category: 'creating',
    weight: 1,
    isNew: false,
    addedDate: '2026-10-10',
    tip: 'Name your Land, write its story, and set who can place items on it.',
    ctaLabel: 'Manage',
    ctaPath: '/?open=lands',
    visual: 'land_manage'
  },
  {
    id: 'quests_or_builder',
    emoji: '🏆',
    label: 'Builder Streak or Quest',
    category: 'interactive',
    weight: 1,
    isNew: false,
    addedDate: '2026-10-18',
    tip: 'Publish 3+ artworks (or 50+ blocks) or launch a community Land Quest.',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map',
    visual: 'sculpt'
  },
  {
    id: 'market_or_share',
    emoji: '🔗',
    label: 'Share or Trade',
    category: 'social',
    weight: 1,
    isNew: false,
    addedDate: '2026-10-20',
    tip: 'Tap any 🔗 button to share a live 3D preview link or list a piece to trade.',
    ctaLabel: 'Share',
    ctaPath: '/?open=profile',
    visual: 'share_links'
  },
  // --- NEW Governance, Interactive & Experience Features ---
  {
    id: 'gov_dao',
    emoji: '🏛️',
    label: 'Join or Start a Land DAO',
    category: 'governance',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-28',
    tip: 'Turn a Land into a shared community group where members co-curate together.',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance',
    visual: 'dao'
  },
  {
    id: 'gov_proposal_vote',
    emoji: '🗳️',
    label: 'Propose or Vote on Changes',
    category: 'governance',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-29',
    tip: 'Suggest an idea for a community Land or cast your Yes/No vote on open ballots.',
    ctaLabel: 'Vote',
    ctaPath: '/?open=governance&tab=proposals',
    visual: 'vote'
  },
  {
    id: 'interactive_activity',
    emoji: '🎮',
    label: 'Launch an Interactive Activity',
    category: 'interactive',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-26',
    tip: 'Drop a ready-made scavenger hunt, mini-game, or playful experience onto a Land.',
    ctaLabel: 'Activities',
    ctaPath: '/?open=activities',
    visual: 'activities'
  },
  {
    id: 'interactive_triggers',
    emoji: '⚡',
    label: 'Add Triggers or Object Links',
    category: 'interactive',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-26',
    tip: 'Make 3D objects react when visitors walk near, tap them, or unlock secret links.',
    ctaLabel: 'Build',
    ctaPath: '/?open=activities',
    visual: 'triggers'
  },
  {
    id: 'physical_keys',
    emoji: '🔑',
    label: 'Try a Physical Key',
    category: 'governance',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-27',
    tip: 'Use a real-world object as a shared visual key that friends unlock together.',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance',
    visual: 'keys'
  },
  {
    id: 'land_transport',
    emoji: '🚀',
    label: 'Transport an Object',
    category: 'interactive',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-27',
    tip: 'Send a 3D piece from one Land to another with mutual owner approval.',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map',
    visual: 'transport'
  },
  {
    id: 'live_land_chat',
    emoji: '💬',
    label: 'Join Live On-Land Chat',
    category: 'social',
    weight: 1,
    isNew: true,
    addedDate: '2026-11-30',
    tip: 'Message people visiting the exact same Land in private on-site chat.',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map',
    visual: 'chat'
  },
  {
    id: 'camera_snapshot',
    emoji: '📸',
    label: 'Take a Camera Snapshot',
    category: 'creating',
    weight: 1,
    isNew: true,
    addedDate: '2026-12-01',
    tip: 'Hold steady in AR to snap crisp photos of 3D art in the real world and save them.',
    ctaLabel: 'Snapshot',
    ctaPath: '/?open=snapshot',
    visual: 'snapshot'
  },
  {
    id: 'push_alerts',
    emoji: '🔔',
    label: 'Turn On Live Bell Alerts',
    category: 'social',
    weight: 1,
    isNew: true,
    addedDate: '2026-12-03',
    tip: 'Get instant alerts on your phone or browser when someone votes, posts, or builds.',
    ctaLabel: 'Alerts',
    ctaPath: '/?open=notifications',
    visual: 'alerts'
  }
]);

/**
 * Clean, friendly, zero-jargon changelog stories shown on https://new.spray.land.
 * Auto-merged entries from GENERATED_CHANGELOG.autoEntries appear automatically at the top.
 */
export const CURATED_CHANGELOG_ENTRIES = Object.freeze([
  {
    id: 'drop-gov-dao-redesign',
    date: '2026-12-06',
    emoji: '🏛️',
    badge: 'Governance',
    category: 'governance',
    isNew: true,
    milestoneId: 'gov_dao',
    title: 'Community Land DAOs & Co-Curator Voting',
    summary:
      'Turn any Land into a shared creative space! Friends and neighbors can hold seats, suggest updates, and vote Yes or No right inside the redesigned Governance screen.',
    highlights: ['Clean ballot cards', 'Instant bell alerts for votes', 'Co-curator rewards'],
    visual: 'dao',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance'
  },
  {
    id: 'drop-interactive-activities',
    date: '2026-12-06',
    emoji: '🎮',
    badge: 'Interactive',
    category: 'interactive',
    isNew: true,
    milestoneId: 'interactive_activity',
    title: 'Interactive Games, Hunts & Ready-Made Templates',
    summary:
      'Bring your Land to life with 7 plug-and-play interactive experiences — from hidden signal hunts to floating gravity pedestals — plus a one-tap Undo button right after you launch.',
    highlights: ['7 starter games', 'Visual drag & pick builder', 'One-tap Undo'],
    visual: 'activities',
    ctaLabel: 'Activities',
    ctaPath: '/?open=activities'
  },
  {
    id: 'drop-triggers-and-links',
    date: '2026-12-06',
    emoji: '⚡',
    badge: 'Interactive',
    category: 'interactive',
    isNew: true,
    milestoneId: 'interactive_triggers',
    title: 'Proximity Triggers & Attachable Media Links',
    summary:
      'Make 3D art react when visitors walk close, tap it, or enter a secret phrase. Pin photos, audio, videos, or web links directly onto objects and Land surfaces.',
    highlights: ['Walk-up surprises', 'Secret unlock hints', 'Rich media previews'],
    visual: 'triggers',
    ctaLabel: 'Build',
    ctaPath: '/?open=activities'
  },
  {
    id: 'drop-physical-keys',
    date: '2026-12-05',
    emoji: '🔑',
    badge: 'Governance',
    category: 'governance',
    isNew: true,
    milestoneId: 'physical_keys',
    title: 'Physical Keys & Group Unlocks',
    summary:
      'Use a real-world mural, statue, or sign as a living key! When multiple people scan it together in person, they unlock special Land actions and rewards.',
    highlights: ['Real-world scanning', 'Multi-person unlock', 'Tamper-proof group check'],
    visual: 'keys',
    ctaLabel: 'Governance',
    ctaPath: '/?open=governance'
  },
  {
    id: 'drop-land-transport',
    date: '2026-12-05',
    emoji: '🚀',
    badge: 'Interactive',
    category: 'interactive',
    isNew: true,
    milestoneId: 'land_transport',
    title: 'Move 3D Objects Between Lands',
    summary:
      'Want to tour a sculpture to a friend’s plaza? Send a friendly move request so both Land owners can approve transporting the piece safely.',
    highlights: ['Two-sided approval', 'Automatic size check', 'Keeps interactive links'],
    visual: 'transport',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map'
  },
  {
    id: 'drop-clean-links-red-x',
    date: '2026-12-06',
    emoji: '🔗',
    badge: 'Polish',
    category: 'social',
    isNew: true,
    milestoneId: 'market_or_share',
    title: 'One-Tap Link Icons, Short Buttons & Red Close ❌',
    summary:
      'Every shareable Land, artwork, profile, and notification now has a clean 🔗 icon with instant check confirmation. Close buttons are a bold red ❌ so you never mix them up with the X share button.',
    highlights: ['Instant 🔗 copy buttons', 'Crisp one-word buttons', 'Unmistakable red ❌ close'],
    visual: 'share_links',
    ctaLabel: 'Alerts',
    ctaPath: '/?open=notifications'
  },
  {
    id: 'drop-local-units-notifs',
    date: '2026-12-06',
    emoji: '📏',
    badge: 'New',
    category: 'exploring',
    isNew: true,
    milestoneId: 'explore_lands',
    title: 'Automatic Local Units Everywhere (ft or m)',
    summary:
      'Distances, footprints, scale bars, and even saved mint notifications automatically switch between feet/miles and meters/kilometers based on where you live — or swap anytime in Settings.',
    highlights: ['Auto-detects your region', 'Updates old alerts live', '10-mile directions check'],
    visual: 'units',
    ctaLabel: 'Settings',
    ctaPath: '/?open=profile'
  },
  {
    id: 'drop-ai-human-credit',
    date: '2026-12-05',
    emoji: '🤖',
    badge: 'AI',
    category: 'ai',
    isNew: true,
    milestoneId: 'agent_collab',
    title: 'Clear Human Credit on AI Creations',
    summary:
      'Anything your paired AI helper builds now shows your primary @username alongside an AI badge and helpful info tip. Prefer showing your AI’s nickname? Flip the toggle anytime in Profile Settings.',
    highlights: ['Your @username first', 'Private email stays hidden', 'Optional agent-name toggle'],
    visual: 'ai_badge',
    ctaLabel: 'Pair',
    ctaPath: '/?open=pair'
  },
  {
    id: 'drop-safe-delete',
    date: '2026-12-05',
    emoji: '🛡️',
    badge: 'Creating',
    category: 'creating',
    isNew: true,
    milestoneId: 'place_3d_model',
    title: 'Safer Delete Key & Smoother Map Zoom',
    summary:
      'Pressing Delete on one of your 3D models now asks “Are you sure?” before removing anything. Scrolling your mouse wheel zooms right toward the object under your pointer, and deleting a draft plot keeps the draw tool ready.',
    highlights: ['Are-you-sure warning', 'Zoom right onto models', 'Faster Land drawing'],
    visual: 'gizmo',
    ctaLabel: 'Claim',
    ctaPath: '/?open=mint'
  },
  {
    id: 'drop-recent-lands',
    date: '2026-12-04',
    emoji: '✨',
    badge: 'Exploring',
    category: 'exploring',
    isNew: true,
    milestoneId: 'explore_lands',
    title: 'Recent Lands View & Full-Screen Map Toggle',
    summary:
      'Catch the newest community spots right away with the new Recent tab alongside Nearest and All, plus a sleek expand icon right on the map toolbar.',
    highlights: ['Brand-new Recent tab', 'Cleaner map labels', 'One-tap full-screen map'],
    visual: 'recent',
    ctaLabel: 'Recent',
    ctaPath: '/?open=recent'
  },
  {
    id: 'drop-fresh-bell-alerts',
    date: '2026-12-04',
    emoji: '🔔',
    badge: 'Social',
    category: 'social',
    isNew: true,
    milestoneId: 'push_alerts',
    title: 'Fresh-Only Notification Bell & Phone Push Alerts',
    summary:
      'Your bell now focuses strictly on brand-new alerts with an accurate unread count. Turn on browser or iPhone Home Screen notifications to hear about approvals, new art, and votes in real time.',
    highlights: ['Only new unread alerts', 'Live phone & desktop push', 'Tap pending badges to review'],
    visual: 'alerts',
    ctaLabel: 'Alerts',
    ctaPath: '/?open=notifications'
  },
  {
    id: 'drop-camera-snapshots',
    date: '2026-12-02',
    emoji: '📸',
    badge: 'Creating',
    category: 'creating',
    isNew: true,
    milestoneId: 'camera_snapshot',
    title: 'Camera Snapshot Mode & Saved Photo Gallery',
    summary:
      'Frame your favorite AR sculpture, hold steady for two seconds, and snap a crisp keepsake photo — ready to set as your profile banner, download, or share straight with friends.',
    highlights: ['Hands-free 2s snap', 'Use photos in your profile', 'Easy share & download'],
    visual: 'snapshot',
    ctaLabel: 'Snapshot',
    ctaPath: '/?open=snapshot'
  },
  {
    id: 'drop-live-land-chat',
    date: '2026-12-01',
    emoji: '💬',
    badge: 'Social',
    category: 'social',
    isNew: true,
    milestoneId: 'live_land_chat',
    title: 'Private Live On-Land Chat',
    summary:
      'Name your Land’s lounge and chat privately with explorers standing on the exact same Land. Clear lock hints explain when you need to step inside to join.',
    highlights: ['Custom lounge names', 'End-to-end private messages', 'Live bell alert on site'],
    visual: 'chat',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map'
  },
  {
    id: 'drop-3d-gizmo-catalog',
    date: '2026-11-30',
    emoji: '🧊',
    badge: 'Creating',
    category: 'creating',
    isNew: false,
    milestoneId: 'place_3d_model',
    title: 'Upgraded 3D Catalog & Glowing Placement Guides',
    summary:
      'Sort free 3D models by Most Used, browse your own saved models, and move pieces smoothly with glowing 3D guide rails and push/pull center handles.',
    highlights: ['Most Used sorting', 'My Models shelf', 'Glowing 3D guide rails'],
    visual: 'gizmo',
    ctaLabel: 'Explore',
    ctaPath: '/?open=map'
  }
]);

/**
 * Distributes exactly 100 integer points proportionally across any number of milestones
 * using largest-remainder apportionment so sum(points) === 100 regardless of catalog size.
 * @param {readonly any[]} items
 */
export function allocateMilestonePoints(items) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const weights = list.map((m) => {
    const w = Number(m?.weight);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const raw = weights.map((w, idx) => {
    const exact = (w / totalWeight) * 100;
    const base = Math.floor(exact);
    return { idx, base, rem: exact - base };
  });
  let remaining = 100 - raw.reduce((acc, r) => acc + r.base, 0);
  const sorted = [...raw].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
  for (let i = 0; i < sorted.length && remaining > 0; i += 1) {
    sorted[i].base += 1;
    remaining -= 1;
  }
  const byIdx = new Map(sorted.map((r) => [r.idx, r.base]));
  return list.map((item, idx) => ({
    ...item,
    points: byIdx.get(idx) ?? 0
  }));
}

/**
 * Shared dynamic 0–100 Feature Rating scorer used by both human profiles and AI agents.
 * - Normalizes every active item's weight across the full catalog (so adding a new feature
 *   automatically pulls prior scores down until the user or agent uses it).
 * - Supports per-feature `version` (default `1`): bumping an item's `version` moves older
 *   completions back into `nextToTry` with `needsRevisit: true` until completed on the new version.
 * - Strictly reaches `100` ONLY when every active feature is completed at its latest version.
 *
 * @param {readonly any[]} items
 * @param {(item: any) => boolean | { done?: boolean, completedVersion?: number, count?: number, firstUsedAt?: string, lastUsedAt?: string }} evaluateFn
 */
export function computeDynamicWeightedScore(items, evaluateFn) {
  const allocated = allocateMilestonePoints(items);
  let earnedWeight = 0;
  let totalWeight = 0;
  const completed = [];
  const nextToTry = [];

  for (const item of allocated) {
    const wRaw = Number(item?.weight);
    const w = Number.isFinite(wRaw) && wRaw > 0 ? wRaw : 1;
    const requiredVersion = Math.max(1, Math.floor(Number(item?.version || 1)));
    totalWeight += w;

    const rawEval = typeof evaluateFn === 'function' ? evaluateFn(item) : false;
    const evalObj =
      rawEval && typeof rawEval === 'object'
        ? rawEval
        : { done: Boolean(rawEval), completedVersion: rawEval ? requiredVersion : 0 };
    const hadPriorCompletion = Boolean(evalObj.done);
    const completedVersion = Number.isFinite(Number(evalObj.completedVersion))
      ? Number(evalObj.completedVersion)
      : hadPriorCompletion
      ? 1
      : 0;
    const isUpToDate = hadPriorCompletion && completedVersion >= requiredVersion;
    const needsRevisit = hadPriorCompletion && completedVersion < requiredVersion;
    const enriched = {
      ...item,
      version: requiredVersion,
      completedVersion,
      needsRevisit,
      count: Math.max(0, Math.floor(Number(evalObj.count || (hadPriorCompletion ? 1 : 0)))),
      ...(evalObj.firstUsedAt ? { firstUsedAt: String(evalObj.firstUsedAt) } : {}),
      ...(evalObj.lastUsedAt ? { lastUsedAt: String(evalObj.lastUsedAt) } : {})
    };

    if (isUpToDate) {
      earnedWeight += w;
      completed.push(enriched);
    } else {
      nextToTry.push(enriched);
    }
  }

  let score = 0;
  let exactPercent = 0;
  if (allocated.length > 0 && totalWeight > 0) {
    exactPercent = Number(((earnedWeight / totalWeight) * 100).toFixed(1));
    if (completed.length === allocated.length) {
      score = 100;
      exactPercent = 100;
    } else {
      score = Math.min(99, Math.max(0, Math.round((earnedWeight / totalWeight) * 100)));
    }
  }

  const orderedNext = [...nextToTry].sort(
    (a, b) =>
      Number(Boolean(b.needsRevisit)) - Number(Boolean(a.needsRevisit)) ||
      Number(Boolean(b.isNew)) - Number(Boolean(a.isNew))
  );
  const newUncompletedCount = orderedNext.filter((item) => Boolean(item.isNew) && !item.needsRevisit).length;
  const updatedUncompletedCount = orderedNext.filter((item) => Boolean(item.needsRevisit)).length;

  return {
    score,
    exactPercent,
    maxScore: 100,
    completedCount: completed.length,
    totalFeatures: allocated.length,
    earnedWeight,
    totalWeight,
    newUncompletedCount,
    updatedUncompletedCount,
    completed,
    nextToTry: orderedNext
  };
}

/**
 * Returns every active Feature Rating milestone (core + governance + interactive +
 * any newly merged auto-discovered milestones from GENERATED_CHANGELOG), summing to 100 points.
 * @param {readonly any[]} [extraAutoMilestones]
 */
export function getAllProfileFeatureMilestones(extraAutoMilestones = null) {
  const seen = new Set();
  const merged = [];
  for (const m of CORE_FEATURE_MILESTONES) {
    if (!m?.id || seen.has(m.id)) continue;
    seen.add(m.id);
    merged.push(m);
  }
  const autoList = Array.isArray(extraAutoMilestones)
    ? extraAutoMilestones
    : Array.isArray(GENERATED_CHANGELOG?.autoMilestones)
    ? GENERATED_CHANGELOG.autoMilestones
    : [];
  for (const am of autoList) {
    if (!am?.id || seen.has(am.id)) continue;
    seen.add(am.id);
    merged.push({
      emoji: '✨',
      category: 'interactive',
      weight: 1,
      isNew: true,
      isAutoRelease: true,
      ctaLabel: 'Try',
      ctaPath: `/?open=map&tried=${encodeURIComponent(am.id)}`,
      visual: 'recent',
      ...am
    });
  }
  return allocateMilestonePoints(merged);
}

/**
 * Returns the complete plain-English What's New changelog feed (auto-discovered merges first,
 * followed by curated flagship drops), newest-first and deduplicated.
 */
export function getWhatsNewChangelogEntries() {
  const seen = new Set();
  const out = [];
  const autoEntries = Array.isArray(GENERATED_CHANGELOG?.autoEntries)
    ? GENERATED_CHANGELOG.autoEntries
    : [];
  for (const e of [...autoEntries, ...CURATED_CHANGELOG_ENTRIES]) {
    if (!e?.id || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

/**
 * Returns the ID of the newest What's New changelog entry (e.g. `drop_pr_310`),
 * used to show and clear the unseen indicator dot whenever a newer release ships.
 * @param {Array<{ id?: string, date?: string }> | null} [entries]
 * @returns {string}
 */
export function getLatestWhatsNewReleaseId(entries = null) {
  const list = Array.isArray(entries) ? entries : getWhatsNewChangelogEntries();
  return String(list[0]?.id || '').trim();
}

/**
 * Builds the URL to open the visual What's New changelog in a new tab.
 * Uses `https://new.spray.land` in production and `/new` on local/dev hosts so local testing works.
 * Passes ONLY non-PII milestone completion IDs in the URL hash (never sent to servers or logs).
 *
 * @param {{
 *   origin?: string,
 *   hostname?: string,
 *   completedIds?: string[],
 *   score?: number | null,
 *   prodUrl?: string
 * }} [options]
 */
export function buildWhatsNewUrl({
  origin = '',
  hostname = '',
  completedIds = [],
  score = null,
  prodUrl = WHATS_NEW_PROD_URL
} = {}) {
  const loc = globalThis.window?.location || globalThis.location || null;
  const host = String(hostname || loc?.hostname || '')
    .trim()
    .toLowerCase();
  const effOrigin = String(origin || loc?.origin || '').replace(/\/+$/, '');

  const isLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.local') ||
    host.endsWith('.workers.dev');

  const base = isLocal && effOrigin ? `${effOrigin}/new` : String(prodUrl || WHATS_NEW_PROD_URL).replace(/\/+$/, '');
  const cleanDone = Array.from(
    new Set(
      (Array.isArray(completedIds) ? completedIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => /^[a-z0-9_-]{2,48}(?:@v[1-9]\d{0,2})?$/i.test(id))
    )
  );
  const hashParams = new URLSearchParams();
  if (Number.isFinite(Number(score)) && score !== null) {
    hashParams.set('score', String(Math.max(0, Math.min(100, Math.round(Number(score))))));
  }
  if (cleanDone.length > 0) {
    hashParams.set('done', cleanDone.join(','));
  }
  const hashStr = hashParams.toString();
  return hashStr ? `${base}/#${hashStr}` : base;
}

/**
 * Builds an interactive destination URL on the main SPRAY.LAND app from a feature's ctaPath.
 * Preserves local host during development and targets `https://spray.land` from `new.spray.land`.
 *
 * @param {string} ctaPath
 * @param {{ origin?: string, hostname?: string, appProdUrl?: string, markTriedId?: string }} [options]
 */
export function buildAppFeatureClickthroughUrl(
  ctaPath = '/',
  { origin = '', hostname = '', appProdUrl = APP_PROD_URL, markTriedId = '' } = {}
) {
  const loc = globalThis.window?.location || globalThis.location || null;
  const host = String(hostname || loc?.hostname || '')
    .trim()
    .toLowerCase();
  const effOrigin = String(origin || loc?.origin || '').replace(/\/+$/, '');

  const isLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.local');

  const base = isLocal && effOrigin ? effOrigin : String(appProdUrl || APP_PROD_URL).replace(/\/+$/, '');
  const safePath = String(ctaPath || '/').startsWith('/') ? String(ctaPath || '/') : `/${ctaPath}`;
  try {
    const u = new URL(safePath, base);
    if (
      markTriedId &&
      /^[a-z0-9_-]{2,48}(?:@v[1-9]\d{0,2})?$/i.test(markTriedId) &&
      !u.searchParams.has('tried')
    ) {
      u.searchParams.set('tried', markTriedId);
    }
    return u.toString();
  } catch {
    return base;
  }
}

export function getCatalogMetadata() {
  return {
    generatedAt: GENERATED_CHANGELOG?.generatedAt || '',
    baselinePr: Number(GENERATED_CHANGELOG?.baselinePr || 0),
    latestCommitDate: GENERATED_CHANGELOG?.latestCommitDate || ''
  };
}
