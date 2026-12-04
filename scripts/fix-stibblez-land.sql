-- One-time idempotent D1 repair for GLAND-9R1652QM ("Stibblez Land"):
-- 1. Shrinks footprint from 54.31m x 35.65m (62.31m x 64.47m inflated) -> 14m x 14m x 16m (rot 0 deg),
--    centered at (39.729010, -121.840670) with 7.4m+ clearance from all neighboring Lands.
-- 2. Scales founding sculpture "Stibblez" (#49) to 0.20x (9.05m x 5.94m x 1.85m) at center,
--    pulls "Turkey Day 2026 Coffee" (#50) and "SEBUH — Colossal Monument | INFSOL" (#203) cleanly inside.
--    ("Scribble" #72 and "Big cheese" #61 already sit cleanly inside the 14m x 14m footprint.)
-- 3. Forgets previous simulated Land Deed #4 (0x...51A9DEED) so the next deed lookup or
--    POST /api/admin/lands/GLAND-9R1652QM/deed/reissue mints a brand-new live on-chain
--    GraffilandLandDeed ERC-721 NFT on Robinhood Chain Testnet.
--
-- Run via Grok Bot AFTER deploying GraffilandLandDeed.sol + setting ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS
-- + deploying the updated Cloudflare Worker:
--   npx wrangler d1 execute graffiland-db --remote --config worker/wrangler.toml --file=scripts/fix-stibblez-land.sql --yes

INSERT INTO land_volumes (
  parcel_id, center_lat, center_lng,
  width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m,
  footprint_area_sqm, volume_cubic_m, corners_json, updated_at
) VALUES (
  'GLAND-9R1652QM', 39.72901, -121.84067,
  14, 14, 16, 0.889, 0, 0,
  196, 3136,
  '[[-121.8407518,39.7290729],[-121.8405882,39.7290729],[-121.8405882,39.7289471],[-121.8407518,39.7289471]]',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
)
ON CONFLICT(parcel_id) DO UPDATE SET
  center_lat = excluded.center_lat,
  center_lng = excluded.center_lng,
  width_meters = excluded.width_meters,
  depth_meters = excluded.depth_meters,
  height_meters = excluded.height_meters,
  z_scale = excluded.z_scale,
  rotation_deg = excluded.rotation_deg,
  base_altitude_m = excluded.base_altitude_m,
  footprint_area_sqm = excluded.footprint_area_sqm,
  volume_cubic_m = excluded.volume_cubic_m,
  corners_json = excluded.corners_json,
  updated_at = excluded.updated_at;

UPDATE land_parcels
SET center_lat = 39.72901,
    center_lng = -121.84067,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE parcel_id = 'GLAND-9R1652QM';

-- 1) Scale down Stibblez (#49) to 0.20x and center it inside the 14m x 14m plot (9.05m x 5.94m x 1.85m)
UPDATE sculptures
SET lat = 39.72901,
    lng = -121.84067
WHERE id = 'a1610478-3388-4319-bf23-4f0c37c8f680'
  AND parcel_id = 'GLAND-9R1652QM';

INSERT INTO sculpture_anchors (
  sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, last_erc4906_tx_hash, mesh_stats_json, updated_at
) VALUES (
  'a1610478-3388-4319-bf23-4f0c37c8f680', 'GLAND-9R1652QM',
  0, 0, 0, 0, 1, '',
  '{"transformScale":0.2,"transformPitch":0,"transformRoll":0}',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
)
ON CONFLICT(sculpture_id) DO UPDATE SET
  dx = excluded.dx,
  dy = excluded.dy,
  dz = excluded.dz,
  yaw = excluded.yaw,
  mesh_stats_json = excluded.mesh_stats_json,
  updated_at = excluded.updated_at;

-- 2) Pull Turkey Day 2026 Coffee (#50) inside the NE quadrant (+3.5m E, +3.5m N) while preserving mesh_stats_json
UPDATE sculptures
SET lat = 39.72901,
    lng = -121.84067
WHERE id = '404b5d4a-fc33-4102-8a5c-1a8c9b2e6128'
  AND parcel_id = 'GLAND-9R1652QM';

UPDATE sculpture_anchors
SET dx = 3.5,
    dy = 0,
    dz = -3.5,
    yaw = 0,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE sculpture_id = '404b5d4a-fc33-4102-8a5c-1a8c9b2e6128'
  AND parcel_id = 'GLAND-9R1652QM';

-- 3) Gently nudge SEBUH — Colossal Monument | INFSOL (#203) inside the SE quadrant (+3.0m E, -4.0m N, dy=9.271m)
UPDATE sculptures
SET lat = 39.72901,
    lng = -121.84067
WHERE id = '549dec6c-71ac-4e51-946d-ed3d1e08e6cf'
  AND parcel_id = 'GLAND-9R1652QM';

UPDATE sculpture_anchors
SET dx = 3.0,
    dy = 9.271,
    dz = 4.0,
    yaw = 400.3,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE sculpture_id = '549dec6c-71ac-4e51-946d-ed3d1e08e6cf'
  AND parcel_id = 'GLAND-9R1652QM';

-- 4) Clear cached OG preview so share cards regenerate for the new compact 14m x 14m footprint
UPDATE land_settings
SET og_preview_image_url = '',
    og_preview_sig = '',
    og_preview_updated_at = '',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE parcel_id = 'GLAND-9R1652QM';

-- 5) Forget previous simulated Land Deed #4 (0x0000000000000000000000000000000051A9DEED)
DELETE FROM land_deed_transfers
WHERE parcel_id = 'GLAND-9R1652QM' AND simulated = 1;

DELETE FROM land_marketplace_listings
WHERE parcel_id = 'GLAND-9R1652QM' AND status != 'sold';

DELETE FROM land_deed_nfts
WHERE parcel_id = 'GLAND-9R1652QM' AND simulated = 1;
