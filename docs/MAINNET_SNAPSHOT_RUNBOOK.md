# SPRAY.LAND — Robinhood Chain Mainnet Snapshot & Cutover Runbook

This runbook documents the exact end-to-end procedure to snapshot **Robinhood Chain Testnet (`46630`)**, deploy and verify all **6 SPRAY.LAND contracts** on **Robinhood Chain Mainnet (`4663`)**, replay eligible assets idempotently, remap D1 while preserving original testnet receipts, switch `snapshot.spray.land` to live Mainnet mode, and notify users.

## Canonical Networks & Explorers

| Environment | Chain ID | Gas | RPC | Primary Explorer |
| :--- | :--- | :--- | :--- | :--- |
| Testnet | `46630` | ETH | `https://rpc.testnet.chain.robinhood.com` | https://explorer.testnet.chain.robinhood.com |
| Mainnet | `4663` (`0x1237`) | ETH | `https://rpc.mainnet.chain.robinhood.com` | https://robinhoodchain.blockscout.com |

- **Live Snapshot Hub:** https://snapshot.spray.land (local alias `/snapshot`, live JSON `GET /api/public/snapshot`)
- **Public Verification Repo:** https://github.com/maximusmaximus/sprayland-snapshot

## Snapshot Inclusion Policy

- **Default land tier:** `built` — includes **Permanent IRL (`permanent_irl`)** + **Built Active (`built_active`, ≥ 1 visible artwork)**. Empty unbuilt lands (`empty_unbuilt`) can still qualify by placing at least 1 piece of 3D art before cutoff.
- **Pre-chain / simulated sculptures:** Included at genesis whenever they sit on an eligible land and have a valid pinned `ipfs_metadata_cid` (`--include-simulated`, default). Pass `--only-onchain` to restrict strictly to prior on-chain testnet mints.
- **Zero-PII export:** Never query or publish `email`, `encrypted_wallet_json`, raw `GLP-` pairing codes, or `inline_b64` blobs. `export-testnet-snapshot.mjs` enforces `auditSnapshotZeroPii()` fail-closed.

## Step-by-Step Cutover

### 0. Pre-Snapshot Prep (`T-7d` to `T-1d`)
1. Send advance notifications:
   ```bash
   node scripts/notify-mainnet-migration.mjs --phase pre_7d --cutoff "<ISO-UTC>" --dry-run
   node scripts/notify-mainnet-migration.mjs --phase pre_7d --cutoff "<ISO-UTC>" --execute
   ```
2. Compile contracts & confirm clean IPFS reachability (pass `PINATA_JWT` locally for instant `pinList` auditing without public gateway `429` limits, or call the authenticated Worker endpoint `GET https://api.spray.land/api/admin/v2/mainnet-migration/ipfs-audit`):
   ```bash
   npm run contract:compile
   node scripts/export-testnet-snapshot.mjs --tier built --check-ipfs
   ```
3. Prepare **external keys** (never commit to git): `ROBINHOOD_RELAYER_PRIVATE_KEY`, `ROBINHOOD_MULTISIG_OWNER` (hardware wallet or Safe on chain `4663`), `ROBINHOOD_ROYALTY_RECEIVER`, and optional `ROBINHOOD_MAINNET_RPC`.
4. Rehearse once against a fresh testnet deployment (`ROBINHOOD_NETWORK=testnet node contracts/deploy-all.mjs --execute`).

### 1. Soft Freeze & D1 Backup (`T-30m`)
1. Set `MAINNET_CUTOVER_FREEZE = "true"` (and `MAINNET_CUTOVER_MESSAGE`) on Worker `graffiland-api`. Read-only map/AR viewing stays live; chain-mutating routes return HTTP `503`.
2. Take a full DR backup (`npm run dr:backup`) and record the Cloudflare D1 Time Travel bookmark (`npx wrangler d1 time-travel info graffiland-db --config worker/wrangler.toml`).
3. Broadcast `freeze` notice if desired (`--phase freeze`).

### 2. Frozen Snapshot Export & Publication (`T-15m`)
```bash
node scripts/export-testnet-snapshot.mjs \
  --tier built \
  --enforce-verified-payouts \
  --check-ipfs \
  --upload-r2 \
  --out-public ../sprayland-snapshot/snapshots/mainnet-genesis
```
1. Expire open testnet marketplace orders using the emitted `snapshots/mainnet-freeze-listings.sql`.
2. Confirm `0 blockers`, run `node ../sprayland-snapshot/scripts/verify-snapshot.mjs ../sprayland-snapshot/snapshots/mainnet-genesis`, push to `maximusmaximus/sprayland-snapshot`, and tag `v1.0.0-genesis`.

### 3. Deploy & Verify All 6 Contracts on Mainnet (`4663`)
Deployment order enforced by `contracts/deploy-all.mjs`:
1. `GraffilandRoyaltyRouter(initialOwner, initialRelayer, initialTreasury)`
2. `GraffilandNFT(initialOwner, initialRelayer, royaltyReceiver)` (`GLAND`)
3. `GraffilandLandDeed(initialOwner, initialRelayer, royaltyReceiver)` (`SLAND`)
4. `GraffilandSnapshotNFT(initialOwner, initialRelayer, royaltyReceiver)` (`SSNAP`)
5. `GraffilandMarketplace(initialOwner, initialRelayer, nftAddress, routerAddress)`
6. `GraffilandLandTreasury(initialOwner, initialRelayer)`

```bash
ROBINHOOD_NETWORK=mainnet npm run contract:deploy:all -- --dry-run
ROBINHOOD_NETWORK=mainnet npm run contract:deploy:all -- --execute --confirm-mainnet-chain-4663 --mirror-out ../sprayland-snapshot/deployments/mainnet-4663.json
node contracts/verify-blockscout.mjs --network mainnet
```
`deploy-all.mjs` automatically calls `setRoyaltyRouter` on `GLAND`, `SLAND`, and `SSNAP`, wires `setLandDeedNft` on `GraffilandMarketplace`, sets optional EIP-7572 `contractURI` values, and hands `Ownable` ownership to `ROBINHOOD_MULTISIG_OWNER` when provided.

### 4. Idempotent Genesis Replay
```bash
ROBINHOOD_NETWORK=mainnet npm run mainnet:replay:dry
ROBINHOOD_NETWORK=mainnet node scripts/replay-mainnet-genesis.mjs \
  --manifest deployments/mainnet-4663.json \
  --snapshot snapshots/mainnet-genesis-latest.json \
  --tag v1.0.0-migrated \
  --execute \
  --confirm-mainnet-chain-4663
```
Replays `mintSculpture`, `activateLandByHuman`, `mintAwakenedLandDeed`/`mintLandDeed`, and `mintSnapshot`, scanning prior on-chain events before broadcasting so reruns cannot double-mint. Copy `snapshots/mainnet-genesis-receipts.json` into `sprayland-snapshot/receipts/mainnet-genesis-receipts.json`, commit, and tag `v1.0.0-migrated`.

### 5. D1 Remap & Worker Switchover
1. Apply migration `worker/migrations/0031_mainnet_genesis_receipts.sql` if not already applied.
2. Execute `snapshots/mainnet-db-remap.sql` (retains original `testnet_*` provenance fields on every remapped table and upserts `mainnet_genesis_receipts`).
3. Configure the 6 `ROBINHOOD_*` addresses + `ROBINHOOD_NETWORK = "mainnet"` + `MAINNET_GENESIS_AT` + `MAINNET_GENESIS_BLOCK` on `graffiland-api`, clear `MAINNET_CUTOVER_FREEZE = "false"`, and deploy.
4. `snapshot.spray.land` automatically promotes Mainnet blockchain & usage stats side-by-side against Testnet Genesis.

### 6. Notify Users (In-App + Cloudflare Email Sending) & 48h Follow-Up

One-time Cloudflare Email Sending onboarding (isolated subdomain so root `spray.land` MX/SPF stays untouched):
```bash
npx wrangler email sending enable notifications.spray.land
npx wrangler email sending dns get notifications.spray.land
```
Always send yourself a single preview email first via `--test-to`:
```bash
node scripts/notify-mainnet-migration.mjs --phase migrated --send-email --test-to you@example.com --execute
```
Then dispatch deduplicated in-app alerts + transactional HTML/text emails (via CLI REST API using `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, or from the Worker native `env.EMAIL` binding at `POST /api/admin/v2/mainnet-migration/notify`):
```bash
node scripts/notify-mainnet-migration.mjs --phase migrated --tag v1.0.0-migrated --send-email --dry-run
node scripts/notify-mainnet-migration.mjs --phase migrated --tag v1.0.0-migrated --send-email --execute
# 48 hours later (unread holders only):
node scripts/notify-mainnet-migration.mjs --phase reminder_48h --tag v1.0.0-migrated --send-email --execute
```

### Emergency Rollback
- **Before `mainnet-db-remap.sql`:** Set `MAINNET_CUTOVER_FREEZE = "false"` and stay on Testnet (`46630`).
- **After `mainnet-db-remap.sql`:** Re-enable `MAINNET_CUTOVER_FREEZE`, revert `ROBINHOOD_NETWORK = "testnet"`, and run either Cloudflare D1 Time Travel restore or the generated `snapshots/mainnet-db-rollback.sql`.

---

## Site-Wide Blockchain Address & Transaction Style Contract

All blockchain references across `spray.land`, `snapshot.spray.land`, `admin.spray.land`, and `sprayland-snapshot` **must** go through `shared/ethAddress.mjs` / `client/src/components/EthAddressBadge.jsx`:

- **Abbreviation:** Literal first 3 characters + three ASCII periods (`...`) + last 4 characters (e.g. `0x6...0Fe5`).
- **Account / contract addresses (`kind="address"`):** Link to `<explorer>/address/<full>` (`robinhoodchain.blockscout.com` on `4663`, `explorer.testnet.chain.robinhood.com` on `46630`). The copy button right beside the badge **copies only the raw full public address (`0x...`)**, never the explorer URL.
- **Transactions (`kind="tx"`):** Link to `<explorer>/tx/<full>` when confirmed on-chain (muted unlinked badge when simulated/pre-chain). The copy button right beside a linked transaction **copies the full explorer transaction URL** (`https://.../tx/0x...`), falling back to the raw hash only when simulated/unlinked.
- **Non-EVM identifiers (e.g. IPFS CIDs):** Pass `kind="raw"` so they never link to Blockscout.
