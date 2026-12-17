// @ts-check
/**
 * Single source of truth for SPRAY.LAND public Status Portal network components,
 * 3D model catalog libraries (all 8 active sources = 13,732 assets), and
 * platform feature status matrix.
 *
 * Zero Node-only imports so both Workers, Node build scripts, MCP tools, and
 * the static GitHub Pages Status Portal share exact identifiers and copy.
 */

import { CATALOG_MANIFEST } from './catalogManifest.mjs';
import { CATALOG_SOURCES } from './catalogSearchService.mjs';

export const STATUS_SCHEMA_VERSION = 'sprayland.public-status.v1';

export const NETWORK_COMPONENTS = Object.freeze([
  {
    id: 'web_spa',
    name: 'Web & AR App',
    host: 'spray.land',
    group: 'Core',
    description: 'Primary React/Three.js SPA served via Cloudflare Workers Static Assets with GitHub Pages origin fallback.'
  },
  {
    id: 'api_worker',
    name: 'Edge API Worker',
    host: 'api.spray.land',
    group: 'Core',
    description: 'Serverless API gateway handling spatial discovery, publishing, auth, share OG routes, and MCP RPC.'
  },
  {
    id: 'd1_database',
    name: 'D1 Spatial Database',
    host: 'graffiland-db',
    group: 'Storage',
    description: 'Cloudflare D1 SQLite primary database (30-day Time Travel PITR enabled) storing lands, artworks, and telemetry.'
  },
  {
    id: 'r2_media',
    name: 'R2 3D Media Store',
    host: 'graffiland-media',
    group: 'Storage',
    description: 'Cloudflare R2 bucket delivering uploaded GLB models, previews, camera snapshots, and OG banners.'
  },
  {
    id: 'ipfs_pinata',
    name: 'IPFS & Pinata Pinning',
    host: 'gateway.pinata.cloud',
    group: 'Storage',
    description: 'Content-addressed pinning for ERC-721 NFT metadata JSON, 3D model archives, and artwork previews.'
  },
  {
    id: 'websocket_do',
    name: 'Realtime WebSocket & Pairing DO',
    host: 'PairCoordinator',
    group: 'Core',
    description: 'Cloudflare Durable Object coordinating live mobile-agent pairing updates and instant notification fan-out.'
  },
  {
    id: 'chain_rpc',
    name: 'Robinhood Chain RPC',
    host: 'testnet',
    group: 'Web3',
    description: 'EVM JSON-RPC layer powering GraffilandNFT, GraffilandLandDeed, and 5%/3%/2% royalty routing.'
  },
  {
    id: 'gas_relayer',
    name: 'Sponsored Gas Relayer',
    host: 'relayer',
    group: 'Web3',
    description: 'Gasless minting relayer allowing humans to publish verified in-person AR artworks without wallet gas friction.'
  },
  {
    id: 'mcp_server',
    name: 'MCP Agent Server',
    host: 'api.spray.land/api/mcp',
    group: 'Agentic',
    description: 'JSON-RPC 2.0 Model Context Protocol endpoint serving 60 spatial, catalog, governance, and status tools.'
  },
  {
    id: 'web_push',
    name: 'Browser Web Push',
    host: 'VAPID',
    group: 'Notifications',
    description: 'RFC 8291 encrypted browser push delivery for land approvals, mint alerts, and governance proposals.'
  },
  {
    id: 'gh_pages_fallback',
    name: 'GitHub Pages Fallback',
    host: 'maximusmaximus/graffiland',
    group: 'Resilience',
    description: 'Automated static origin mirror synced after every green canary promotion for outage resilience.'
  }
]);

export const MODEL_SOURCE_PROBE_SAMPLES = Object.freeze({
  kenney: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: 'blaster/blaster-a.glb',
    defaultCount: 4812
  },
  quaternius: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: null,
    defaultCount: 1545
  },
  nasa: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: null,
    defaultCount: 233
  },
  kaykit: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: null,
    defaultCount: 203
  },
  babylon: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: null,
    defaultCount: 159
  },
  khronos: {
    cdnHost: 'cdn.jsdelivr.net',
    kind: 'pinned-manifest',
    samplePath: null,
    defaultCount: 86
  },
  pixels: {
    cdnHost: 'huggingface.co',
    kind: 'dynamic-index',
    sampleUrl: 'https://huggingface.co/datasets/codepawl/pixel-atlas-glb/resolve/main/objects/rocket.glb',
    defaultCount: 6194
  },
  xeroemoji: {
    cdnHost: 'raw.githubusercontent.com',
    kind: 'dynamic-index',
    sampleUrl: 'https://raw.githubusercontent.com/maximusmaximus/xeroemoji/v1.0.2/package.json',
    defaultCount: 500
  }
});

/**
 * Returns authoritative descriptors for all 8 active 3D model catalog libraries.
 */
export function listCatalogSourceDescriptors() {
  const manifestSources = CATALOG_MANIFEST?.sources || {};
  return Object.values(CATALOG_SOURCES).map((/** @type {any} */ src) => {
    const id = src.id;
    /** @type {any} */
    const probeMeta = MODEL_SOURCE_PROBE_SAMPLES[id] || {
      cdnHost: 'cdn.jsdelivr.net',
      kind: 'pinned-manifest',
      samplePath: null,
      defaultCount: 0
    };
    const mSrc = manifestSources[id];
    const count = Number(mSrc?.count || probeMeta.defaultCount || 0);
    const categories = Array.isArray(mSrc?.categories) ? mSrc.categories.length : 0;
    let sampleProbeUrl = probeMeta.sampleUrl || '';
    if (!sampleProbeUrl && src.glbBaseUrl) {
      if (probeMeta.samplePath) {
        sampleProbeUrl = `${src.glbBaseUrl}${probeMeta.samplePath}`;
      } else if (Array.isArray(mSrc?.items) && mSrc.items.length > 0) {
        const first = mSrc.items[0];
        const rel = Array.isArray(first) ? String(first[1] || '') : String(first || '');
        if (rel) {
          const encoded = rel.split('/').map(encodeURIComponent).join('/');
          sampleProbeUrl = `${src.glbBaseUrl}${encoded}.glb`;
        }
      }
    }
    return {
      id,
      name: src.name,
      shortName: src.shortName || src.name,
      repo: src.repo,
      repoUrl: src.repoUrl,
      license: src.license,
      commit: src.commit || 'main',
      commitShort: src.commit ? String(src.commit).slice(0, 7) : 'main',
      count,
      categoryCount: categories,
      kind: probeMeta.kind,
      cdnHost: probeMeta.cdnHost,
      description: src.description,
      sampleProbeUrl
    };
  });
}

export const FEATURE_CATEGORIES = Object.freeze([
  { id: 'spatial_ar', label: 'Spatial & AR Studio', icon: '🎨' },
  { id: 'lands_social', label: 'Virtual Lands & Social', icon: '🌍' },
  { id: 'web3_governance', label: 'Web3, Deeds & DAOs', icon: '⛓️' },
  { id: 'agentic_mcp', label: 'Agentic & MCP Protocol', icon: '🤖' }
]);

/** Declarative catalog of 26 major SPRAY.LAND features mapped to live backing probes. */
export const FEATURE_REGISTRY = Object.freeze([
  // Spatial & AR Studio
  {
    id: 'webxr-ar-studio',
    name: 'WebXR & Camera AR Studio',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['web_spa', 'api_worker'],
    platforms: ['iOS', 'Android', 'WebXR'],
    summary: 'Full-screen live camera & WebXR spatial drawing with reticle lock and compass heading calibration.'
  },
  {
    id: 'voxel-3d-drawing',
    name: '4× Voxel 3D Sculpting',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['web_spa'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Multi-finish voxel brush strokes, pencil plane guide, 10 ft origin tether, undo/redo, and draft autosave.'
  },
  {
    id: 'custom-glb-upload',
    name: 'Custom 3D Model Upload (GLB/GLTF/OBJ/STL/PLY)',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'r2_media'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: '1 unit = 1 meter strict physical scale placement with interactive gizmo dragging and collision detection.'
  },
  {
    id: 'catalog-3d-search',
    name: '13,700+ Built-In 3D Catalog Search',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['api_worker'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'Synonym-aware instant search across Kenney, Quaternius, NASA, KayKit, Babylon, Khronos, Pixels & XeroEmoji.'
  },
  {
    id: 'draco-compression',
    name: 'Draco & Meshopt GLB Decoding',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['web_spa'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Self-hosted WASM Draco decoders for fast low-bandwidth 3D rendering on mobile networks.'
  },
  {
    id: 'edge-of-land-toggle',
    name: 'Edge-of-Land Add vs Mint New Toggle',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['web_spa', 'api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'Choose adding to an adjacent land or minting a distinct non-overlapping parcel with regional ft/m sizing checks.'
  },
  {
    id: 'camera-snapshots',
    name: 'AR & Desktop Camera Snapshots',
    category: 'spatial_ar',
    defaultStatus: 'operational',
    dependsOn: ['web_spa', 'r2_media'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Capture, watermark, scrub timeline, and share still moments from inside any Virtual Land.'
  },

  // Virtual Lands & Social
  {
    id: 'land-3d-viewer',
    name: '3D Virtual Land & Map Viewer',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['web_spa', 'api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Auto-framed boundary view with nearest-edge fade, nearby land arrows, 2D/3D toggle, and AR Follow navigation.'
  },
  {
    id: 'e2ee-location-chat',
    name: 'Encrypted Location Chat (E2EE)',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'End-to-end encrypted land chat unlocked by verified in-person proof-of-sight or Secret Spot question.'
  },
  {
    id: 'secret-spot-clues',
    name: 'Secret Spot Clue Unlocks',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Optional riddle/question set when minting a new land to gate chat rooms and secret triggers.'
  },
  {
    id: 'notifications-and-history',
    name: 'Notification Inbox & Searchable History',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database', 'websocket_do'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Real-time inbox with Approve All, searchable/filterable history drawer, and auto-cleanup of stale requests.'
  },
  {
    id: 'web-push-alerts',
    name: 'Encrypted Browser Web Push Alerts',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['web_push', 'api_worker'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Opt-in VAPID push notifications for pending AI agent approvals, mints, and land activity.'
  },
  {
    id: 'social-og-share-cards',
    name: 'Dynamic 1200×630 OG Share Banners',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'r2_media'],
    platforms: ['X', 'Discord', 'Slack', 'iMessage'],
    summary: 'Cache-busted social preview cards for Virtual Lands, 3D Artworks, profiles, snapshots, and Status Portal tabs.'
  },
  {
    id: 'public-creator-profiles',
    name: 'Public Creator Profiles & Privacy Controls',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'Shareable @handle pages with unit preferences (Auto/ft/m) and optional AI agent name display toggles.'
  },
  {
    id: 'open-lands-archive',
    name: 'Open-Data Zero-PII Lands Archive',
    category: 'lands_social',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['GitHub', 'GeoJSON', 'API', 'Agent'],
    summary: 'Nightly public JSON/GeoJSON/NDJSON/voxel snapshots plus offline custom GLB release bundles and single-land export API.'
  },

  // Web3, Deeds & DAOs
  {
    id: 'passkey-wallets',
    name: 'WebAuthn Passkey Embedded Wallets',
    category: 'web3_governance',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop'],
    summary: 'AES-encrypted user wallets with biometric Passkey signing, custom payout proof, and guarded key export.'
  },
  {
    id: 'robinhood-nft-minting',
    name: 'Robinhood Chain Testnet NFT Minting',
    category: 'web3_governance',
    defaultStatus: 'beta',
    dependsOn: ['chain_rpc', 'gas_relayer', 'ipfs_pinata'],
    platforms: ['Web3', 'Agent'],
    summary: 'ERC-721 GraffilandNFT & ERC-4906 metadata revision updates with sponsored gasless human minting.'
  },
  {
    id: 'land-deeds-and-royalties',
    name: 'Virtual Land Deeds & 5%/3%/2% Royalties',
    category: 'web3_governance',
    defaultStatus: 'beta',
    dependsOn: ['chain_rpc', 'd1_database'],
    platforms: ['Web3'],
    summary: 'On-chain stewardship deeds awakening permanently on first IRL human artwork with deterministic royalty splits.'
  },
  {
    id: 'marketplace-transfers',
    name: 'Marketplace Listings & Direct Transfers',
    category: 'web3_governance',
    defaultStatus: 'beta',
    dependsOn: ['api_worker', 'chain_rpc', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'Secondary listings for Virtual Land deeds and 3D sculptures with signed transfer approvals.'
  },
  {
    id: 'land-daos-governance',
    name: 'Land DAOs & Proposal Queues',
    category: 'web3_governance',
    defaultStatus: 'beta',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['Desktop', 'Mobile', 'Agent'],
    summary: 'Co-curator governance, weighted voting, proposal audit log, and shared treasury ledger per land.'
  },
  {
    id: 'spatial-triggers-links',
    name: 'Spatial Triggers, Entity Links & Quests',
    category: 'web3_governance',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'Proximity triggers, cross-land portals, and bountied IRL Art Quests extending any Virtual Land.'
  },

  // Agentic & MCP Protocol
  {
    id: 'mcp-60-tools',
    name: 'MCP JSON-RPC 2.0 Server (60 Tools)',
    category: 'agentic_mcp',
    defaultStatus: 'operational',
    dependsOn: ['mcp_server', 'api_worker'],
    platforms: ['Agent', 'CLI'],
    summary: 'Full spatial build, search, fit-check, governance, chat, and public status toolset over Streamable HTTP MCP.'
  },
  {
    id: 'signature-approval-queue',
    name: 'Deduplicated Human-in-the-Loop Approvals',
    category: 'agentic_mcp',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'd1_database', 'websocket_do'],
    platforms: ['iOS', 'Android', 'Desktop', 'Agent'],
    summary: 'Paired GLP agent mutations with automatic duplicate suppression, sibling superseding, and idempotent deletes.'
  },
  {
    id: 'agent-discovery-stack',
    name: 'Agent Discovery Stack (llms.txt & .well-known)',
    category: 'agentic_mcp',
    defaultStatus: 'operational',
    dependsOn: ['web_spa', 'api_worker'],
    platforms: ['Agent', 'Crawler'],
    summary: 'OpenAPI 3.1, RFC 8288 Link headers, MCP server card, A2A agent card, Content-Signal, and SHA-256 Agent Skills.'
  },
  {
    id: 'markdown-negotiation',
    name: 'Markdown Content Negotiation',
    category: 'agentic_mcp',
    defaultStatus: 'operational',
    dependsOn: ['api_worker', 'web_spa'],
    platforms: ['Agent', 'LLM'],
    summary: 'Accept: text/markdown (or ?format=md) returns token-counted LLM Markdown with X-Markdown-Tokens headers.'
  },
  {
    id: 'web-bot-auth',
    name: 'RFC 9421 Web Bot Auth (Ed25519)',
    category: 'agentic_mcp',
    defaultStatus: 'operational',
    dependsOn: ['api_worker'],
    platforms: ['Agent'],
    summary: 'Cryptographic HTTP Message Signatures verification against agent JWKS directories for verified bots.'
  }
]);
