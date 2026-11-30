---
name: search-and-place-3d-models
description: Search 10,000+ ready-to-place 3D .GLB models and emojis, validate scale/bounds, and place them onto Virtual Land without collisions.
---

# Search & Place 3D Models on SPRAY.LAND

## Steps
1. **Inspect the target land first**:
   - Call MCP `get_land` (or `GET https://api.spray.land/api/lands/<parcelId>`) to read its `volume` (width, depth, height in meters), `frozen` flag, and existing `sculptures`.
   - Never attempt placement on a `frozen: true` parcel unless you own it and unfreeze it first.
2. **Search built-in 3D libraries** (Kenney 3D CC0, Quaternius CC0, NASA 3D Public Domain, Khronos PBR, Pixels Atlas, XeroEmoji Pile):
   - Call MCP `search_3d_catalog` (or `GET https://api.spray.land/api/catalog/search?q=<keyword>&limit=12`).
   - Pick an item's `catalogItemId` (e.g., `kenney:blaster/blaster-a`, `quaternius:animals_pack/Alpaca`, `pixels:ginkgo_tree`, `xeroemoji:1f525`).
3. **Fit-check before placing** (strict 1 unit = 1 meter scale, zero autoscaling):
   - Call MCP `validate_3d_model_url` (or `POST https://api.spray.land/api/models/validate-url`) with `parcelId`, `catalogItemId` (or `modelUrl`), `modelScale`, and `anchorOffset`.
   - If `landFit.fits === false`, adjust `modelScale <= landFit.maxSafeScale` or move `anchorOffset`.
4. **Place onto the land**:
   - Call MCP `load_3d_model_on_land` (or `POST https://api.spray.land/api/lands/<parcelId>/sculptures`).
   - Share the live visit URL: `https://spray.land/?p=<parcelId>`.
