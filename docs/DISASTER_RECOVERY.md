# SPRAY.LAND Disaster Recovery (DR) Runbook (`3-2-1-1-0`)

This runbook documents how SPRAY.LAND backs up the full production site with **zero plaintext PII exposure** and how to restore cleanly from an independent repository (`maximusmaximus/graffiland-mirror`) with minimal downtime.

---

## 1. Recovery Objectives & `3-2-1-1-0` Architecture

- **RPO (Within Cloudflare)**: **`~1 second`** via Cloudflare D1 Time Travel (30-day rolling point-in-time recovery).
- **RPO (Off-Cloudflare total loss)**: **`≤ 6 hours`** for D1 (`graffiland-db`) + KV (`IPFS_KV`) + IPFS CID ledger; **`≤ 6 hours`** incremental for R2 (`graffiland-media`); **`< 1 minute`** for Git code & tags.
- **RTO (Full Failover Recovery)**: **`≤ 15 minutes`** using `scripts/dr-bootstrap.mjs`.

| Rule | Implementation |
| :--- | :--- |
| **3 copies** | Live production (Cloudflare D1/R2/KV) + Private GitHub Releases Vault + Off-Cloudflare Object Store (Backblaze B2 / AWS S3) |
| **2 media/providers** | Cloudflare (D1/R2) + GitHub Releases + Secondary R2 (`graffiland-media-dr`) + B2/S3 |
| **1 off-provider** | Off-Cloudflare Backblaze B2 / AWS S3 bucket + optional secondary Git mirror (Codeberg/GitLab) |
| **1 immutable / air-gapped** | B2/S3 Object Lock (WORM) + asymmetric public-key encryption (`age` X25519 — CI holds **ONLY** the public key and cannot decrypt past backups) + 30-day R2 soft-delete `--backup-dir` |
| **0 untested backups** | Weekly automated restore drill (`.github/workflows/dr-restore-drill.yml`) verifying freshness SLA, SHA-256 integrity, `PRAGMA integrity_check`, and exact table row-count parity |

### Retention Schedule (Grandfather-Father-Son)
- **6-hourly**: kept **7 days** (28 snapshots)
- **Daily**: kept **30 days** (latest per UTC day)
- **Weekly**: kept **12 weeks** (latest per ISO UTC week)
- **Monthly**: kept **12 months** (latest per UTC month)
- **Safety floor**: Always retains at least **1** newest snapshot regardless of age.

---

## 2. One-Time Key & Secrets Setup

### Generate Offline Asymmetric Encryption Keypair
Install [`age`](https://github.com/FiloSottile/age) on a trusted local machine (never on CI):

```bash
age-keygen -o sprayland-dr-secret.key
```

*(Alternatively, without `age`, run `npm run dr:keygen` for a Node 24 native X25519 keypair.)*

- Store **ONLY** the public line (`age1...` or `spraydr1:...`) as a GitHub Actions repository **variable** named `AGE_PUBLIC_KEY`.
- Store the **secret key** offline in your password manager + encrypted USB hardware backup. **NEVER commit it to Git.**

### GitHub Actions Secrets & Variables Reference

| Name | Type | Workflow(s) | Purpose |
| :--- | :--- | :--- | :--- |
| `AGE_PUBLIC_KEY` | Variable | `dr-backup.yml` | Asymmetric public key used to encrypt D1/KV bundles (`age1...` or `spraydr1:...`) |
| `MIRROR_REPO_TOKEN` | Secret | `mirror-repo.yml` | Scoped token with Contents + Workflows write on `maximusmaximus/graffiland-mirror` |
| `DR_VAULT_TOKEN` | Secret | `dr-backup.yml`, `dr-restore-drill.yml` | Scoped token with Contents write (releases) on private `maximusmaximus/graffiland-dr-vault` |
| `R2_S3_ACCESS_KEY_ID` / `R2_S3_SECRET_ACCESS_KEY` | Secrets | `dr-media-sync.yml` | Scoped Cloudflare R2 S3 API token (read primary, write `graffiland-media-dr`) |
| `B2_S3_BUCKET` / `B2_S3_ENDPOINT` / `B2_S3_REGION` | Variables | `dr-backup.yml`, `dr-media-sync.yml` | Off-Cloudflare Backblaze B2 or AWS S3 bucket with Object Lock enabled |
| `B2_S3_ACCESS_KEY_ID` / `B2_S3_SECRET_ACCESS_KEY` | Secrets | `dr-backup.yml`, `dr-media-sync.yml` | Write-only/append credentials for B2/S3 bucket |
| `DR_DRILL_AGE_KEY` | Secret *(optional)* | `dr-restore-drill.yml` | Bind **only** inside a locked GitHub Environment if you want automated live decryption drills in `/dev/shm` |
| `DR_ALERT_TELEGRAM_BOT_TOKEN` / `DR_ALERT_TELEGRAM_CHAT_ID` | Secret / Var *(optional)* | `dr-backup.yml` | Instant Telegram alert on backup failure (GitHub Issue alerts are always active) |

### Offline Break-Glass Secrets Escrow Checklist
Keep encrypted copies of these runtime values in your offline vault (zero raw values belong in Git):
1. `WALLET_ENCRYPTION_KEY` — **CRITICAL** (required to decrypt `users.encrypted_wallet_json`)
2. `AGE_SECRET_KEY` — **CRITICAL** (required to decrypt DR snapshots)
3. `SESSION_SECRET` — **CRITICAL**
4. `ROBINHOOD_RELAYER_PRIVATE_KEY` — **CRITICAL**
5. `GOOGLE_CLIENT_ID` — **CRITICAL**
6. `PINATA_JWT`, `GOOGLE_MAPS_API_KEY`, `ADMIN_EMAILS`
7. Exported DNS zone file for `spray.land` (BIND format)

---

## 3. Recovery Scenarios

### Scenario A — Accidental Bad Query / Migration (Cloudflare D1 Still Up · ~1 min)
Use native Cloudflare D1 Time Travel:
```bash
# Inspect latest safe timestamp or pre-migration bookmark
npx wrangler d1 time-travel info graffiland-db --remote --config worker/wrangler.toml
# Restore to a specific RFC3339 timestamp
npx wrangler d1 time-travel restore graffiland-db --timestamp="2026-12-08T05:00:00Z" --remote --config worker/wrangler.toml
```

### Scenario B — Primary Repo Compromised or Unavailable (~5 min)
1. Clone `https://github.com/maximusmaximus/graffiland-mirror.git` (already synced on every push to `main`).
2. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the mirror repo.
3. Run `npm ci && npm run deploy:worker` (or trigger the Canary workflow).

### Scenario C — Full Cloudflare Account Failover (~15 min)
1. Clone `graffiland-mirror` and download the latest `sprayland-dr-*.age` + `.sha256` from private `graffiland-dr-vault` (or B2/S3).
2. Authenticate Wrangler to your standby Cloudflare account and create target D1, KV, and R2 resources:
   ```bash
   npx wrangler d1 create graffiland-db-failover
   npx wrangler kv namespace create IPFS_KV
   npx wrangler r2 bucket create graffiland-media-failover
   ```
3. Replicate media from B2/S3 (or `graffiland-media-dr`) using `rclone copy`.
4. Verify your snapshot locally first:
   ```bash
   node scripts/dr-bootstrap.mjs --verify-only \
     --snapshot ./sprayland-dr-YYYYMMDDTHHMMSSZ.bundle.zst.age \
     --identity-file ./sprayland-dr-secret.key
   ```
5. Export the escrowed runtime secrets into your shell environment, run a `--dry-run`, then execute:
   ```bash
   node scripts/dr-bootstrap.mjs --target cf --execute \
     --snapshot ./sprayland-dr-YYYYMMDDTHHMMSSZ.bundle.zst.age \
     --identity-file ./sprayland-dr-secret.key \
     --d1-id <NEW_D1_UUID> \
     --kv-id <NEW_KV_UUID> \
     --r2-bucket graffiland-media-failover \
     --public-url https://spray.land \
     --api-origin https://api.spray.land \
     --api-custom-domain api.spray.land \
     --zone-name spray.land
   ```
6. Cut DNS over to the new Worker/zone and run:
   ```bash
   node scripts/smoke-check-prod.mjs --url https://spray.land --api https://api.spray.land
   ```

### Scenario D — Prolonged Global Cloudflare Outage (Standalone Node/VPS Fallback)
SPRAY.LAND ships a full Node/Express + SQLite backend (`server/index.mjs`):
```bash
node scripts/dr-bootstrap.mjs --target node \
  --snapshot ./sprayland-dr-YYYYMMDDTHHMMSSZ.bundle.zst.age \
  --identity-file ./sprayland-dr-secret.key \
  --out-sqlite ./server/data/graffiland.sqlite
npm run build:pages
npm start
```
