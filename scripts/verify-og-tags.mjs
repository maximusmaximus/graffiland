#!/usr/bin/env node
/**
 * CI Open Graph & Social Banner verifier for `dist/status/`.
 * Validates:
 *   1) Every static route HTML contains required og:*, twitter:*, canonical, alt text & HTTPS URLs.
 *   2) Every generated PNG in `dist/status/og/*.png` has valid PNG magic bytes, exact 1200x630
 *      IHDR dimensions, and file size <= 500 KB (best practice for X, Discord, iMessage & Slack).
 *
 * Usage:
 *   node scripts/verify-og-tags.mjs --dist dist
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STATUS_OG_HEIGHT, STATUS_OG_WIDTH } from '../shared/statusOgRenderer.mjs';

const REQUIRED_ROUTES = [
  'status/index.html',
  'status/network/index.html',
  'status/models/index.html',
  'status/features/index.html',
  'status/stats/index.html',
  'status/lands/index.html',
  'status/backups/index.html'
];

const REQUIRED_META_PATTERNS = [
  /property="og:type"\s+content="website"/,
  /property="og:site_name"\s+content="SPRAY\.LAND"/,
  /property="og:title"\s+content="[^"]{4,}"/,
  /property="og:description"\s+content="[^"]{10,}"/,
  /property="og:url"\s+content="https:\/\/[^"]+"/,
  /property="og:image"\s+content="https:\/\/[^"]+\/status\/og\/[a-z0-9-]+\.png\?v=[^"]+"/,
  /property="og:image:secure_url"\s+content="https:\/\/[^"]+"/,
  /property="og:image:type"\s+content="image\/png"/,
  /property="og:image:width"\s+content="1200"/,
  /property="og:image:height"\s+content="630"/,
  /property="og:image:alt"\s+content="[^"]{6,}"/,
  /name="twitter:card"\s+content="summary_large_image"/,
  /name="twitter:image"\s+content="https:\/\/[^"]+\.png\?v=[^"]+"/,
  /rel="canonical"\s+href="https:\/\/[^"]+"/
];

export function readPngDimensions(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!buf || buf.length < 24) return null;
  for (let i = 0; i < 8; i += 1) {
    if (buf[i] !== sig[i]) return null;
  }
  const type = String.fromCharCode(buf[12], buf[13], buf[14], buf[15]);
  if (type !== 'IHDR') return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

export function verifyBuiltStatusOg(distDir = path.resolve('dist'), { maxBytes = 500 * 1024 } = {}) {
  /** @type {string[]} */
  const errors = [];
  let checkedHtml = 0;
  let checkedPng = 0;

  for (const rel of REQUIRED_ROUTES) {
    const abs = path.join(distDir, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`Missing HTML route: ${rel}`);
      continue;
    }
    const html = fs.readFileSync(abs, 'utf8');
    checkedHtml += 1;
    for (const re of REQUIRED_META_PATTERNS) {
      if (!re.test(html)) {
        errors.push(`${rel} failed meta assertion: ${re.source}`);
      }
    }
  }

  const ogDir = path.join(distDir, 'status/og');
  if (!fs.existsSync(ogDir)) {
    errors.push('Missing status/og/ directory');
  } else {
    const pngs = fs.readdirSync(ogDir).filter((f) => f.endsWith('.png'));
    if (pngs.length < 7) {
      errors.push(`Expected at least 7 section OG PNGs in status/og/, found ${pngs.length}`);
    }
    for (const f of pngs) {
      const abs = path.join(ogDir, f);
      const buf = fs.readFileSync(abs);
      checkedPng += 1;
      const dims = readPngDimensions(buf);
      if (!dims) {
        errors.push(`status/og/${f}: invalid PNG header`);
      } else if (dims.width !== STATUS_OG_WIDTH || dims.height !== STATUS_OG_HEIGHT) {
        errors.push(`status/og/${f}: expected ${STATUS_OG_WIDTH}x${STATUS_OG_HEIGHT}, got ${dims.width}x${dims.height}`);
      }
      if (buf.length > maxBytes) {
        errors.push(`status/og/${f}: ${buf.length} bytes exceeds ${maxBytes} byte budget`);
      }
    }
  }

  return { ok: errors.length === 0, checkedHtml, checkedPng, errors };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  let distDir = path.resolve('dist');
  const idx = process.argv.indexOf('--dist');
  if (idx >= 0 && process.argv[idx + 1]) distDir = path.resolve(process.argv[idx + 1]);
  const res = verifyBuiltStatusOg(distDir);
  if (!res.ok) {
    console.error(`❌ OG verification failed (${res.errors.length} issues):\n  - ${res.errors.join('\n  - ')}`);
    process.exit(1);
  }
  console.log(`✅ OG verification passed: ${res.checkedHtml} HTML routes, ${res.checkedPng} 1200×630 PNG banners.`);
}
