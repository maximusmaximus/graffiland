# SPRAY.LAND Framework PRD — Implementation Record

> **Source**: `SPRAY_LAND_Framework_PRD.pdf` (Version 1.0 | December 2026)
> **Status**: Implemented across PR1 (#222/#224) → PR2 (#235) → PR3 (#236) → PR4 (#237) → PR5+

## Executive Summary
SPRAY.LAND implements a coherent, open primitives framework (`spray-primitives-v1`) on top of the React 19 + Three.js + Cloudflare Workers + D1 + MCP stack so Landholders, DAO Members, other humans, and AI Agents can collaboratively create engaging spatial experiences, portals, physical-world consensus unlocks, and community governance—with fully swappable Interfaces.

## Locked Product Decisions
1. **Public Editing Default (PR1–PR5+)**: `'proposal_required'` on all Lands by default until restricted by the Landholder or Land DAO.
2. **Media / Old-Medium Link Previews (PR1–PR3)**: Platform-generated low-res raster previews (`<= 512px`, `<= 150 KB`, zero SVG, SSRF-protected HTTPS allowlist) cached in Cloudflare R2 `MEDIA_BUCKET` (`link-previews/`), rendered in an inline preview modal (`MediaLinkPreviewModal.jsx`) with creator-defined `fullResPolicy` (`creator_url`, `linked_app`, `on_land_unlock`).
3. **Land DAO Treasury Vault (PR1 & PR4)**: Full on-chain Solidity vault (`contracts/GraffilandLandTreasury.sol`) compiled & tested in CI with `3-of-5` / `5-of-9` / `6-of-11` full delegation and EIP-712 ascending-signer quorum spends, paired with an auditable D1 treasury ledger mirror (`DaoStatsPanel.jsx` gracefully displays `Awaiting Vault Deploy` until `ROBINHOOD_TREASURY_CONTRACT_ADDRESS` is configured).
4. **DAO Presence Verification (PR1–PR4)**: Independent toggles for Chat, Proposals, Major Decisions (GPS-within-land-bounds), and optional Camera PoL for Major Decisions.
5. **Transport Feature Persistence Default (PR3)**: `keep_all` by default (attached Triggers & Links move with the 3D Object unless the receiving Landholder/DAO explicitly overrides to `keep_links_only` or `strip_all`).
6. **Physical Object Consensus Key Backend (PR3)**: D1-backed multi-camera consensus sessions (default **2+ distinct human cameras on-land within 120s**), zero new Cloudflare Durable Object config required, PII-minimized status responses.
7. **Hand & Physics Model Interactions (PR3–PR4)**: Typed `physicsMeta` and `handInteraction` schema hooks (`webxrTarget: 'post-v1'`) stored in Triggers & `spray-activity-v1` definitions + interactive Gallery blueprint template (*Tactile Gravity Pedestal*).
8. **Open Primitives Spec (PR5+)**: Published standalone at `/primitives.md` (Worker, Express, static `dist/primitives.md`, RFC 8288 `Link` header) AND embedded into `/llms.txt`, `/llms-full.txt`, and `/.well-known/agent.json`.

## Phased Delivery Map
- **PR1 (#222, #224)**: D1 migration `0017_framework_primitives_and_dao.sql`, `contracts/GraffilandLandTreasury.sol`, `frameworkPermissions`, `triggerService`, `linkService`, `proposalQueueService`, `daoService`, 13 MCP tools, 19 HTTP routes.
- **PR2 (#235)**: Mobile Governance emoji (`🏛️` left of bell), `GovernancePanel.jsx`, `PrimitivesPanel.jsx`, `LandDaoSettingsCard.jsx`, AR proximity & Land Chat `/command` trigger hooks, mobile UX fixes.
- **PR3 (#236)**: D1 migration `0018_transport_consensus_activities.sql`, `transportService`, `consensusKeyService`, `activityBuilderService`, +8 MCP tools (55), +13 HTTP routes, `TransportModal.jsx`, `ConsensusKeyModal.jsx`, `MediaLinkPreviewModal.jsx`.
- **PR4 (#237)**: `activityTemplates.mjs` (7 playable seed templates), `ActivityGalleryModal.jsx`, `ActivityBuilderModal.jsx`, `DaoStatsPanel.jsx` (member participation + Robinhood Chain Treasury tables), `README.md` + `(i)` help updates (+1 MCP tool -> 56).
- **PR5+**: `primitivesSpec.mjs` (`/primitives.md`), regenerated discovery surfaces (`/llms.txt`, `/llms-full.txt`, `/.well-known/agent.json`, `/.well-known/api-catalog`), CLI (`bin/graffiland.mjs`) & WebMCP (`webMcpBridge.js`) parity, `docs/TOOLING_AND_EXAMPLES.md`, and adversarial security test suite (`tests/framework_pr5_security_hardening.test.mjs`).
