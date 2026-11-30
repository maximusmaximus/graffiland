---
name: pair-with-mobile-ar
description: Connect a human creator GLP pairing code to read/update their SPRAY.LAND profile and stage 3D voxel sculptures for Mobile AR publishing.
---

# Pair With a Human Creator on SPRAY.LAND

## Steps
1. **Connect the pairing code**:
   - `POST https://api.spray.land/api/mcp/pairings/connect` with `{ "pairingCode": "GLP-XXXX-XXXX-XXXX-XXXX", "agentName": "YourAgent" }`.
2. **Include header on all MCP JSON-RPC calls to `https://api.spray.land/api/mcp`**:
   - `X-Graffiland-Pairing-Code: GLP-XXXX-XXXX-XXXX-XXXX`
3. **Inspect capabilities & voxel rules**:
   - Call MCP `get_spec` (0.05m 4x grid, up to 4096 blocks, `matte` / `neon` / `glass` finishes).
4. **Read or customize creator profile**:
   - Call MCP `get_my_profile` or `update_profile` (`username`, `bio`, `avatarImage`, `headerImage`).
5. **Stage 3D art or place models**:
   - Call MCP `put_sculpture_on_land` or `load_3d_model_on_land` on any open unfrozen land; if `requireApproval` is enabled on another holder's land, the human owner receives a one-tap mobile approval notification.
   - Public site: `https://spray.land`.
