#!/usr/bin/env node
/**
 * Archives content-hashed static build artifacts (`dist/assets/*` and `dist/draco/*`) to the
 * dedicated Cloudflare R2 bucket (`graffiland-site-assets`, 14-day lifecycle expiration) right
 * before atomic Worker promotion so users with long-lived open tabs never hit missing lazy chunks.
 *
 * Refreshing every active file on deploy resets its R2 object age, guaranteeing unchanged vendor
 * bundles stay warm while retired hashes expire automatically after 14 days.
 *
 * Usage:
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/archive-site-assets-r2.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  guessStaticBundleContentType,
  IMMUTABLE_ASSET_CACHE_CONTROL,
  isArchivedBundlePath
} from '../worker/src/staticAssets.js';

export function collectArchivableAssetFiles(distDir) {
  const results = [];
  for (const subDir of ['assets', 'draco']) {
    const absSub = path.join(distDir, subDir);
    if (!fs.existsSync(absSub)) continue;
    for (const entry of fs.readdirSync(absSub, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const relKey = `${subDir}/${entry.name}`;
      if (!isArchivedBundlePath(`/${relKey}`)) continue;
      const absPath = path.join(absSub, entry.name);
      const stat = fs.statSync(absPath);
      results.push({
        relKey,
        absPath,
        bytes: stat.size,
        contentType: guessStaticBundleContentType(`/${relKey}`)
      });
    }
  }
  results.sort((a, b) => a.relKey.localeCompare(b.relKey));
  return results;
}

export async function uploadAssetObjectToR2({
  accountId,
  bucket,
  apiToken,
  file,
  fetchImpl = globalThis.fetch,
  maxAttempts = 3
}) {
  const encodedKey = file.relKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodedKey}`;
  const body = fs.readFileSync(file.absPath);

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': file.contentType,
          'Content-Length': String(body.byteLength),
          'Cache-Control': IMMUTABLE_ASSET_CACHE_CONTROL
        },
        body
      });
      if (res.ok) return { key: file.relKey, bytes: body.byteLength };
      const errText = await res.text().catch(() => '');
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new Error(`PUT ${file.relKey} failed (${res.status}): ${errText.slice(0, 180)}`);
      if (!retryable || attempt === maxAttempts) throw lastErr;
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) throw lastErr;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 600));
  }
  throw lastErr;
}

export async function archiveDistAssetsToR2({
  distDir = path.join(process.cwd(), 'dist'),
  accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '',
  apiToken = process.env.CLOUDFLARE_API_TOKEN || '',
  bucket = process.env.SITE_ASSETS_R2_BUCKET || 'graffiland-site-assets',
  concurrency = 6,
  dryRun = false,
  fetchImpl = globalThis.fetch
} = {}) {
  const files = collectArchivableAssetFiles(distDir);
  if (files.length === 0) {
    throw new Error(`No archivable hashed bundles found inside ${distDir}.`);
  }
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  if (dryRun) {
    return { uploaded: files.length, totalBytes, dryRun: true, bucket };
  }
  if (!accountId || !apiToken) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required to archive assets to R2.');
  }

  let cursor = 0;
  let uploaded = 0;
  const workerCount = Math.max(1, Math.min(concurrency, files.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < files.length) {
        const next = files[cursor];
        cursor += 1;
        await uploadAssetObjectToR2({ accountId, bucket, apiToken, file: next, fetchImpl });
        uploaded += 1;
      }
    })
  );
  return { uploaded, totalBytes, dryRun: false, bucket };
}

const isMainModule =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  const dryRun = process.argv.includes('--dry-run');
  const started = Date.now();
  archiveDistAssetsToR2({ dryRun })
    .then(({ uploaded, totalBytes, bucket }) => {
      const mb = (totalBytes / (1024 * 1024)).toFixed(2);
      console.log(
        `${dryRun ? '[dry-run] Would archive' : 'Archived'} ${uploaded} hashed bundles (${mb} MB) to R2 bucket ${bucket} in ${Date.now() - started}ms.`
      );
    })
    .catch((err) => {
      console.error('Failed to archive site assets to R2:', err?.message || err);
      process.exit(1);
    });
}
