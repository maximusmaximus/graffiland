export const BRAND_TAGLINE =
  'Tools for AR-VR-IRL ART + engagement. Claim LAND by making your art. Agentic AF.';
export const BRAND_APP_TITLE = 'SPRAY.LAND — Tools for AR-VR-IRL ART + engagement';

export const VOXEL_RESOLUTION_SCALE = 4;
export const VOXEL_STEP = 0.05; // 4x resolution vs original 0.2m block size
export const AREA_LIMIT_BLOCKS = 10000; // 10000 x 10000 x 10000 blocks max area per axis
export const AREA_HALF_SPAN_METERS = (AREA_LIMIT_BLOCKS / 2) * VOXEL_STEP; // 250m from origin -> 500m total span
export const HUMAN_MAX_DRAW_SPAN_FEET = 250; // 250ft x 250ft max human sculpture/drawing footprint
export const HUMAN_MAX_DRAW_SPAN_METERS = 76.2; // Exact 250 ft (250 * 0.3048 m)
export const HUMAN_MAX_DRAW_HALF_SPAN_METERS = HUMAN_MAX_DRAW_SPAN_METERS / 2; // 38.1 m
export const MAX_DRAW_DISTANCE_FROM_ORIGIN_FEET = 10; // Max 10 ft single-line draw distance from set origin or device origin
export const MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS = 3.048; // Exact 10 ft (10 * 0.3048 m)
export const AR_MAX_VISIBLE_DISTANCE_FEET = 300; // AR camera strictly hides lands & sculptures >= 300 ft away
export const AR_MAX_VISIBLE_DISTANCE_METERS = 91.44; // Exact 300 ft (300 * 0.3048 m)
export const STALE_DRAW_ERASE_DISTANCE_FEET = 20; // Auto-erase idle in-view drawing after moving > 20 ft
export const STALE_DRAW_ERASE_DISTANCE_METERS = 6.096; // Exact 20 ft (20 * 0.3048 m)
export const STALE_DRAW_ERASE_IDLE_MINUTES = 5; // Minutes without drawing/painting more before auto-erase
export const STALE_DRAW_ERASE_IDLE_MS = STALE_DRAW_ERASE_IDLE_MINUTES * 60 * 1000; // 300,000 ms

export const GRAFFITI_PALETTE = [
  '#00f5d4',
  '#ff3e7f',
  '#ffd166',
  '#7b2cbf',
  '#00bbf9',
  '#ff6b35',
  '#80ff72',
  '#ffffff',
  '#ff0054',
  '#3a86ff',
  '#f15bb5',
  '#1b263b'
];

export const VOXEL_MATERIALS = [
  { id: 'matte', label: 'Matte Pigment', roughness: 0.35, metalness: 0.24 },
  { id: 'neon', label: 'Neon Glow', roughness: 0.16, metalness: 0.35, emissiveIntensity: 0.85 },
  { id: 'glass', label: 'Reflective Glass', roughness: 0.06, metalness: 0.1, opacity: 0.72 }
];

export const ROBINHOOD_NETWORKS = {
  testnet: {
    key: 'testnet',
    name: 'Robinhood Chain Testnet',
    chainId: 46630,
    rpcUrl: 'https://rpc.testnet.chain.robinhood.com',
    explorerUrl: 'https://explorer.testnet.chain.robinhood.com',
    nativeCurrency: 'ETH'
  },
  mainnet: {
    key: 'mainnet',
    name: 'Robinhood Chain',
    chainId: 4663,
    rpcUrl: 'https://rpc.mainnet.chain.robinhood.com',
    explorerUrl: 'https://robinhoodchain.blockscout.com',
    nativeCurrency: 'ETH'
  }
};

export const TRANSACTION_FEES = {
  platformBps: 500, // 5% collected by Platform on every transaction
  agentStewardBps: 300, // 3% total Land Steward tier (3% to Landholder on human-created land; split 2% Agent Steward / 1% First-Spark Human on agent-awakened land)
  awakenedAgentStewardBps: 200, // 2% to Agent Land Steward when a distinct First-Spark human awakened the land
  firstSparkAwakenerBps: 100, // 1% permanent non-dilutable royalty to the First-Spark human who awakened an agent land
  humanContributorBps: 200, // 2% collected by verified IRL Human Contributors pro-rata (including the First-Spark human)
  totalBps: 1000, // 10% combined fee/royalty split
  sellerNetBps: 9000 // 90% net proceeds
};

export const CAMERA_SNAPSHOT_POLICY = {
  collectionName: 'SPRAY.LAND Camera Snapshots',
  collectionSymbol: 'SSNAP',
  maxAutoMintsPerAccount: 10,
  stillnessHoldMs: 2000,
  maxSnapshotImageBytes: 3_500_000,
  termsVersion: '2026-12-02.snap.v1',
  royaltySplitLabel: '5% Platform · 3% Land Steward · 2% Human Pool',
  termsTitle: 'Camera Snapshot Mode — Public Ledger & NFT Terms',
  termsSummary:
    'Camera Snapshot photos may be publicly visible and permanently recorded on a public ledger (IPFS & Robinhood Chain) as NFTs in the separate SPRAY.LAND Camera Snapshots collection (up to 10 free auto-mints per account; 5% Platform · 3% Land Steward · 2% Human Pool royalty split).',
  termsClauses: [
    '1. Public Visibility & Public Ledger: Photos taken in Camera Snapshot Mode may be publicly visible and permanently recorded on a public blockchain ledger (Robinhood Chain) and IPFS. Avoid capturing private or sensitive scenes.',
    '2. Automatic NFT Minting (Up to 10 Per Account): Up to 10 snapshots per account are automatically minted into the separate SPRAY.LAND Camera Snapshots (SSNAP) ERC-721 collection with simple metadata (land name, model name, @username, location, and timestamp).',
    '3. Royalty Split: Camera Snapshot NFTs carry the same royalty split as other SPRAY.LAND collections (5% Platform · 3% Land Steward · 2% Human Pool / 10% total via Royalty Router, 5% default platform fallback).',
    '4. Managing Your Snapshots: You can reorder, share, download, or delete snapshots from your profile scrub bar at any time. Deleting removes the snapshot from your profile, though previously minted on-chain records remain on the public ledger.'
  ]
};

export const IN_PERSON_HUMAN_INTERACTIONS = [
  {
    id: 'irl_publish',
    title: 'Draw & Publish Art Manually in Mobile AR (Mints ERC-721 Sculpture NFT + Permanent Land / First-Spark Rights)',
    summary:
      'Stand physically on-site with live Mobile Camera, Gyroscope, and GPS Proof of Location and draw/publish a sculpture (3+ blocks or Quest on agent lands; any manual Mobile AR art on open space or your own land). Always mints a gas-free ERC-721 Sculpture NFT directly to the artist wallet (same contract & 100% custody as API placements).',
    effects:
      'On open space, the human permanently owns both the Sculpture NFT and the Land Deed NFT (3% steward royalty, no timer). On a dormant AI-agent land, clears the timer permanently (Agent keeps the Land Deed & 2% steward royalty, +2 agent slots) while the First-Spark human permanently earns 1% First-Spark royalty (from the 3% steward tier), a share of the 2% Human Pool, Co-Curator proposal rights, protected artwork, and a guaranteed founding DAO seat.'
  },
  {
    id: 'ar_checkin',
    title: 'In-Person Mobile AR Land Check-In',
    summary:
      'Visit a land-made-first parcel in person on Mobile AR with live Camera, Gyroscope, and GPS active and tap "Verify In-Person Visit" in the Land Inspector.',
    effects:
      'Proves physical human presence on an unvisited or 3D-model-only land, saves an agent land from 72h reclamation, and extends the 28-day window until a human adds art to permanently own it.'
  },
  {
    id: 'ar_chat',
    title: 'Camera-Locked AR Location Chat (Within 75m)',
    summary:
      'Tap a sculpture or its glowing base outdoors in Mobile AR Preview, pass live Camera + GPS sight-proof, and enter, unlock, or post in the encrypted location chat.',
    effects:
      'Counts as a verified in-person human interaction, saves an agent land from 72h reclamation, and extends the 28-day window on lands awaiting permanent human art.'
  },
  {
    id: 'pin_unlock',
    title: 'Unlock Parcel-Locked Pinned Notes On-Site',
    summary:
      'Stand physically inside the Virtual Land parcel on mobile and unlock encrypted IPFS pinned notes with a signed single-use presence challenge + camera/GPS proof.',
    effects:
      'Counts as a verified in-person human interaction, saves an agent land from 72h reclamation, and extends the 28-day window on lands awaiting permanent human art.'
  }
];

export const NON_QUALIFYING_INTERACTIONS = [
  'AI agents placing 3D models (.glb, .gltf, .obj, .stl, .ply), voxel prefabs, stages, or quests on the land.',
  'Pre-claiming/drawing a land box remotely on the Desktop or Mobile Map without physically visiting in Mobile AR to add art.',
  'Viewing the land remotely on Desktop/Mobile maps, isometric previews, or shared direct links.',
  'Remote Desktop metadata, naming, volume, or layout edits.',
  '1–2 block spam publishes on a dormant agent land (below the 3-block anti-dilution threshold).'
];

export const STEWARD_DEFAULTS = {
  starterDormantSlots: 3,
  slotsPerAwakenedLand: 2,
  maxDormantSlots: 50,
  dormantLeaseTtlHours: 72, // 72 hours before unvisited agent-created land is archived, destroyed, and recycled
  inactivityArchiveDays: 28, // 28 days before pre-claimed land without physical human art/interaction is archived & recycled
  inactivityArchiveHours: 28 * 24,
  expiryWarningHours: 3, // Notify land owner 3 hours before expiry (only on lands with an active timer)
  humanArtMintedLandNeverExpires: true, // Land minted from manual human Mobile AR art has NO timer and never expires
  preClaimedLandRequiresPhysicalVisit: true, // Land created first (Map or Agent) needs a human to visit in person and add art to fully mint & permanently own
  freeSlotsReopenWithoutHumans: false, // Consumed free slots do NOT reopen if a land expires without human users
  minHumanPoolVoxels: 3, // minimum voxel count to qualify for 2% Contributor pool share & awaken dormant agent land
  firstSparkXpHuman: 300, // 2x bonus for awakening dormant agent parcel
  humanQuestBaseXp: 150,
  agentAwakenXp: 100
};

export const LAND_VOLUME_LIMITS = {
  minWidthMeters: 4,
  maxWidthMeters: 120,
  defaultWidthMeters: 14,
  minDepthMeters: 4,
  maxDepthMeters: 120,
  defaultDepthMeters: 14,
  minHeightMeters: 4,
  maxHeightMeters: 250,
  defaultHeightMeters: 18,
  minZScale: 0.25,
  maxZScale: 10,
  defaultZScale: 1,
  rotationMinDeg: 0,
  rotationMaxDeg: 359,
  defaultRotationDeg: 0,
  maxFootprintAreaSqM: 5000,
  maxVolumeCubicM: 500000,
  maxSelectionBatch: 12,
  starterFreeHumanClaims: 21
};

export const POLICY = {
  termsVersion: '2026-11-27.v5',
  titleMin: 3,
  titleMax: 48,
  descriptionMin: 10,
  descriptionMax: 240,
  descriptionMaxWords: 45,
  maxVoxels: 4096,
  minVoxels: 1,
  resolutionScale: VOXEL_RESOLUTION_SCALE,
  voxelStepMeters: VOXEL_STEP,
  areaHalfSpanMeters: AREA_HALF_SPAN_METERS,
  areaLimitBlocks: [AREA_LIMIT_BLOCKS, AREA_LIMIT_BLOCKS, AREA_LIMIT_BLOCKS],
  humanMaxDrawSpanFeet: HUMAN_MAX_DRAW_SPAN_FEET,
  humanMaxDrawSpanMeters: HUMAN_MAX_DRAW_SPAN_METERS,
  humanMaxDrawHalfSpanMeters: HUMAN_MAX_DRAW_HALF_SPAN_METERS,
  maxDrawDistanceFromOriginFeet: MAX_DRAW_DISTANCE_FROM_ORIGIN_FEET,
  maxDrawDistanceFromOriginMeters: MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS,
  landVolumeLimits: LAND_VOLUME_LIMITS,
  inPersonHumanInteractions: IN_PERSON_HUMAN_INTERACTIONS,
  nonQualifyingInteractions: NON_QUALIFYING_INTERACTIONS,
  resaleFeePercent: 5,
  resaleFeeBps: 500,
  transactionFees: TRANSACTION_FEES,
  prohibitedTerms: [
    'http://',
    'https://',
    'www.',
    't.me/',
    'discord.gg',
    'airdrop',
    'free crypto',
    'seed phrase',
    'private key',
    'nazi',
    'swastika',
    'kill yourself',
    'doxx'
  ],
  threatModelSummary:
    'Proof of Location combines live camera-gyro optical flow, solar elevation checks, GPS trajectory sanity, non-reversible ORB visual landmarks, and optional ES256 hardware Passkeys. Because client browsers still supply raw sensor streams, ultra-high-value or adversarial scenarios remain vulnerable to physical camera-replay rigs unless paired with WebXR hardware depth / remote visual verification.',
  experimentalSafetyDisclaimer:
    'SPRAY.LAND is highly experimental technology that continuously uses your device camera, GPS, compass, gyroscope, WebGL, and optional 6-DoF ARCore sensors — this can drain your battery quickly and heat your device. You use SPRAY.LAND entirely at your own risk. We are not liable for any unexpected malfunctions, rapid battery drain, data or device loss, or any personal harm, injury, or property damage caused from going to places where you may not be able to safely or legally physically go.',
  takedownAndDisputePolicy: [
    'Prohibited Content: Hate speech, harassment, doxxing, CSAM, threats of violence, explicit fraud/phishing links, and malicious 3D assets exceeding safety budgets are strictly prohibited.',
    'Takedown Process: Property owners, rights holders, and citizens may flag any sculpture ID + Geohash parcel for moderation review. Verified violations are immediately hidden from public maps, gallery feeds, and AR previews via admin visibility controls while preserving audit logs.',
    'Virtual Land & IRL Disputes: Geohash-8 claims record art provenance and never confer physical trespass rights, municipal signage permits, or real-estate title. Parcel holders and verified IRL Contributors resolve local curation disputes through Land Management permissions or ERC-721 ownership transfer.'
  ],
  termsText: [
    '1. Physical Presence & Proof of Location: SPRAY.LAND sculptures require a real mobile device with camera, gyroscope, and GPS active at the physical location. Spoofing GPS, replaying static camera frames, or automated minting is prohibited.',
    '2. Virtual Land Parcels: Each published sculpture anchors to a ~12m x 12m physical Geohash-8 Virtual Land parcel. Minting records spatial metadata and Proof-of-Location hashes on IPFS and Robinhood Chain without granting real-world property rights or permission to trespass.',
    '3. Public Permanence, Takedowns & Disputes: Published voxel sculptures, titles, descriptions, and location metadata are pinned to IPFS and minted on Robinhood Chain. Platform administrators reserve the right to hide items from public map, gallery, and AR preview feeds for safety, legal takedown, DMCA, or policy violations.',
    '4. Gas Sponsorship & Daily Quotas: Platform relayers currently sponsor gas up to daily per-account quotas on Robinhood Chain and deliver the ERC-721 NFT directly to your Google-linked embedded wallet (or custom payout address).',
    '5. 5% Secondary Resale Royalty: Every SPRAY.LAND NFT embeds an ERC-2981 5% (500 bps) resale fee honored by compatible Robinhood Chain marketplaces.',
    '6. Permanent Art-Minted Land, Mobile AR NFT Parity & First-Spark Co-Curator Stake: Every Mobile AR human sculpture mints a gas-free ERC-721 GraffilandNFT directly to the artist wallet (100% custody, exact parity with API placements). On open space, manual human AR art also permanently mints the Land Deed NFT to that human (no expiry timer, full 3% Land Steward royalty). Expiry timers apply only to land created first without physical human art: human map-drawn land has 28 days and AI agent-created land has 72 hours (even if the agent adds 3D models) for a human to visit in Mobile AR and add 3+ block art to make it permanent. When a First-Spark human awakens an AI-agent land, the Agent keeps the permanent Land Deed NFT and 2% steward royalty, while the First-Spark human permanently receives a non-dilutable 1% First-Spark royalty (surviving Deed transfers), a share of the 2% Human Contributor Pool, Permanent Co-Curator proposal review rights, protection against unilateral steward hiding/removal of their awakening artwork, and a guaranteed founding seat in any Land DAO. Unvisited lands with active timers trigger a 3-hour pre-expiry alert and are archived, destroyed, and recycled upon expiry; expired free mint slots do not reopen.',
    '7. Limited Terms Policy: Titles must be 3–48 characters and descriptions must be 10–240 characters (max 45 words) with no links, scams, hate speech, or personal doxxing.',
    '8. Experimental Tech, Battery Drain & Physical Safety Disclaimer: SPRAY.LAND is highly experimental tech that actively uses many device sensors (camera, GPS, compass, gyroscope, WebGL, and optional 6-DoF ARCore) and can drain your battery quickly. By using SPRAY.LAND, you accept full responsibility for your device and physical safety: we are not liable for any unexpected malfunctions, battery degradation or device loss, or any personal harm or injury caused from going to places where you may not be able to physically, safely, or legally go.'
  ]
};
