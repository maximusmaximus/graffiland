// @ts-check
/**
 * Zero-dependency 1200x630 PNG Open Graph banner generator & social share crawler HTML
 * for the SPRAY.LAND Status Portal (/status/* and /share/status/:section).
 *
 * Uses the official pre-rasterized SPRAY.LAND transparent lockup and smooth antialiased
 * Audiowide (OFL-1.1) font atlases from `shared/ogBrandAssets.mjs` plus Web-standard
 * `CompressionStream('deflate')` / `DecompressionStream('deflate')`, running identically
 * in Cloudflare Workers and Node 24 build scripts with zero native addons.
 */

import {
  OG_BRAND_LOCKUP_DATA,
  OG_FONT_META_DATA,
  OG_FONT_TITLE_DATA
} from './ogBrandAssets.mjs';

export const STATUS_OG_WIDTH = 1200;
export const STATUS_OG_HEIGHT = 630;
export const STATUS_OG_RENDER_VERSION = 'v2';
export const STATUS_OG_BOTTOM_SAFE_TOP_Y = 532;

export const VALID_STATUS_SECTIONS = Object.freeze([
  'overview',
  'network',
  'models',
  'features',
  'stats',
  'lands',
  'backups'
]);

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// Precomputed IEEE 802.3 CRC-32 table
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {string} typeStr
 * @param {Uint8Array} data
 */
function pngChunk(typeStr, data) {
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = typeStr.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + len, crc32(out.subarray(4, 8 + len)), false);
  return out;
}

/**
 * @param {CompressionStream | DecompressionStream} stream
 * @param {Uint8Array} inputBytes
 * @returns {Promise<Uint8Array>}
 */
async function runStreamTransform(stream, inputBytes) {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(inputBytes).then(() => writer.close());
  const reader = stream.readable.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  const merged = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    merged.set(ch, off);
    off += ch.byteLength;
  }
  return merged;
}

/** @param {string} b64 */
function decodeBase64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(clean, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * @typedef {{ width: number, height: number, rgba: Uint8Array }} RgbaSprite
 * @typedef {{ size: number, ascent: number, descent: number, lineHeight: number, width: number, height: number, glyphs: Record<string, number[]>, alpha: Uint8Array }} AlphaFontAtlas
 * @typedef {{ lockup: RgbaSprite, titleFont: AlphaFontAtlas, metaFont: AlphaFontAtlas }} DecodedStatusBrandAssets
 */

/** @type {Promise<DecodedStatusBrandAssets> | null} */
let decodedBrandAssetsPromise = null;

/** @returns {Promise<DecodedStatusBrandAssets>} */
export async function getDecodedBrandAssets() {
  if (!decodedBrandAssetsPromise) {
    decodedBrandAssetsPromise = (async () => {
      const [lockupFiltered, titleAlpha, metaAlpha] = await Promise.all([
        runStreamTransform(
          new DecompressionStream('deflate'),
          decodeBase64ToBytes(OG_BRAND_LOCKUP_DATA.deflateB64)
        ),
        runStreamTransform(
          new DecompressionStream('deflate'),
          decodeBase64ToBytes(OG_FONT_TITLE_DATA.deflateB64)
        ),
        runStreamTransform(
          new DecompressionStream('deflate'),
          decodeBase64ToBytes(OG_FONT_META_DATA.deflateB64)
        )
      ]);
      const lw = OG_BRAND_LOCKUP_DATA.width;
      const lh = OG_BRAND_LOCKUP_DATA.height;
      const stride = lw * 4;
      const lockupRgba = new Uint8Array(lw * lh * 4);
      for (let y = 0; y < lh; y += 1) {
        const rowOff = y * stride;
        lockupRgba[rowOff] = lockupFiltered[rowOff];
        lockupRgba[rowOff + 1] = lockupFiltered[rowOff + 1];
        lockupRgba[rowOff + 2] = lockupFiltered[rowOff + 2];
        lockupRgba[rowOff + 3] = lockupFiltered[rowOff + 3];
        for (let x = 4; x < stride; x += 1) {
          lockupRgba[rowOff + x] = (lockupFiltered[rowOff + x] + lockupRgba[rowOff + x - 4]) & 0xff;
        }
      }
      return {
        lockup: { width: lw, height: lh, rgba: lockupRgba },
        titleFont: {
          ...OG_FONT_TITLE_DATA,
          glyphs: /** @type {Record<string, number[]>} */ (OG_FONT_TITLE_DATA.glyphs),
          alpha: titleAlpha
        },
        metaFont: {
          ...OG_FONT_META_DATA,
          glyphs: /** @type {Record<string, number[]>} */ (OG_FONT_META_DATA.glyphs),
          alpha: metaAlpha
        }
      };
    })().catch((err) => {
      decodedBrandAssetsPromise = null;
      throw err;
    });
  }
  return decodedBrandAssetsPromise;
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgb
 */
export async function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    // PNG Sub filter (type 1) significantly compresses smooth gradients & solid glass cards
    raw[rowStart] = 1;
    const srcOff = y * stride;
    raw[rowStart + 1] = rgb[srcOff];
    raw[rowStart + 2] = rgb[srcOff + 1];
    raw[rowStart + 3] = rgb[srcOff + 2];
    for (let x = 3; x < stride; x += 1) {
      raw[rowStart + 1 + x] = (rgb[srcOff + x] - rgb[srcOff + x - 3]) & 0xff;
    }
  }

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB (opaque — smaller & faster than RGBA for OG banners)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idatData = await runStreamTransform(new CompressionStream('deflate'), raw);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idatData);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(PNG_SIG.length + c1.length + c2.length + c3.length);
  let p = 0;
  out.set(PNG_SIG, p); p += PNG_SIG.length;
  out.set(c1, p); p += c1.length;
  out.set(c2, p); p += c2.length;
  out.set(c3, p);
  return out;
}

/**
 * @param {string} raw
 * @param {Record<string, number[]>} glyphs
 */
export function sanitizeAtlasText(raw, glyphs) {
  const normalized = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  let out = '';
  for (const ch of normalized) {
    if (glyphs[ch]) {
      out += ch;
    } else if (ch === ' ') {
      out += ' ';
    } else if (/[À-ÖØ-öø-ÿ]/.test(ch)) {
      const ascii = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      for (const a of ascii) {
        if (glyphs[a]) out += a;
      }
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** @param {string} str */
function fnv1aHex(str) {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * @param {string} str
 * @param {number} max
 */
function clampStr(str, max) {
  const s = String(str || '').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** @param {any} n */
function fmtCompact(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  return v.toLocaleString('en-US');
}

/** @param {any} raw */
export function normalizeStatusSection(raw) {
  const clean = String(raw || 'overview').trim().toLowerCase().replace(/\.png$/, '');
  return VALID_STATUS_SECTIONS.includes(/** @type {any} */ (clean)) ? clean : 'overview';
}

/**
 * Deterministic freshness signature for Status Portal OG banners.
 * Includes `STATUS_OG_RENDER_VERSION` inside the hash basis so visual upgrades bust
 * social crawler caches while keeping the `og-<8hex>` token format intact.
 * @param {any} snapshot
 * @param {string} [section]
 * @param {string} [itemId]
 */
export function computeStatusOgContentSig(snapshot, section = 'overview', itemId = '') {
  const ov = snapshot?.overview || {};
  const st = snapshot?.stats || {};
  const basis = [
    STATUS_OG_RENDER_VERSION,
    normalizeStatusSection(section),
    String(itemId || ''),
    ov.overallStatus || 'operational',
    ov.uptime90dPct ?? 100,
    st.lands ?? 0,
    st.activeSculptures ?? 0,
    snapshot?.models?.totalAssetsIndexed ?? 0,
    snapshot?.backups?.health || '',
    String(snapshot?.generatedAt || '').slice(0, 13)
  ].join('#');
  return `og-${fnv1aHex(basis)}`;
}

/**
 * Computes strictly-sized Open Graph & Twitter Card metadata + 4 tailored banner KPIs
 * for any Status Portal section, individual 3D model library (`sourceId`), or feature (`featureId`).
 * @param {any} snapshot
 * @param {{ section?: string, sourceId?: string, featureId?: string, publicOrigin?: string, apiOrigin?: string }} [opts]
 */
export function buildStatusOgMetadata(
  snapshot,
  {
    section = 'overview',
    sourceId = '',
    featureId = '',
    publicOrigin = 'https://spray.land',
    apiOrigin = 'https://api.spray.land'
  } = {}
) {
  const sec = normalizeStatusSection(section);
  const pub = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const api = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const ov = snapshot?.overview || {};
  const st = snapshot?.stats || {};
  const models = snapshot?.models || {};
  const bk = snapshot?.backups || {};
  const la = snapshot?.landsArchive || {};
  const overall = String(ov.overallStatus || 'operational').toLowerCase();

  let headline = ov.label || 'All Systems Operational';
  let subtitle = 'SPATIAL AR NETWORK · 3D MODELS · OPEN LANDS · BACKUPS';
  let title = 'SPRAY.LAND Status — Live Network & Stats';
  let description = `${ov.label || 'All Systems Operational'} (${ov.uptime90dPct ?? 100}% 90d uptime). ${fmtCompact(st.lands)} Virtual Lands, ${fmtCompact(st.activeSculptures)} 3D artworks, ${fmtCompact(models.totalAssetsIndexed)} catalog models.`;
  let statusTone = overall;
  let statusLabel = overall.toUpperCase();
  let kpis = [
    { label: '90D UPTIME', value: `${ov.uptime90dPct ?? 100}%`, color: 'accent' },
    { label: '3D LANDS', value: fmtCompact(st.lands), color: 'text' },
    { label: '3D ARTWORKS', value: fmtCompact(st.activeSculptures), color: 'pink' },
    { label: '3D MODELS', value: fmtCompact(models.totalAssetsIndexed), color: 'gold' }
  ];
  let itemKey = '';
  let redirectUrl = sec === 'overview' ? `${pub}/status/` : `${pub}/status/${sec}/`;

  if (sec === 'network') {
    headline = 'Network & Uptime';
    subtitle = 'EDGE API · D1 · R2 · IPFS · DURABLE OBJECTS · CHAIN RPC';
    title = 'Network & Uptime Status — SPRAY.LAND';
    description = `${ov.componentsOperational ?? 11}/${ov.componentsTotal ?? 11} services operational with ${ov.uptime90dPct ?? 100}% 90-day uptime and ${ov.d1LatencyMs ?? 0}ms D1 read latency.`;
    kpis = [
      { label: '90D UPTIME', value: `${ov.uptime90dPct ?? 100}%`, color: 'accent' },
      { label: 'SERVICES OK', value: `${ov.componentsOperational ?? 11}/${ov.componentsTotal ?? 11}`, color: 'text' },
      { label: 'AVG LATENCY', value: `${ov.avgLatencyMs ?? 0}ms`, color: 'gold' },
      { label: 'INCIDENTS', value: String(ov.activeIncidents ?? 0), color: ov.activeIncidents ? 'danger' : 'accent' }
    ];
  } else if (sec === 'models') {
    const cleanSrc = String(sourceId || '').trim().toLowerCase();
    const matched = cleanSrc ? (models.sources || []).find((/** @type {any} */ s) => s.id === cleanSrc) : null;
    if (matched) {
      itemKey = matched.id;
      headline = matched.name;
      subtitle = `${matched.license} · ${matched.cdnHost} · @${matched.commitShort}`;
      title = `${matched.name} Status — SPRAY.LAND`;
      description = `${matched.name} (${matched.license}): ${matched.status}, ${fmtCompact(matched.count)} ready-to-place 3D models, ${fmtCompact(matched.placedOnLands)} placed on SPRAY.LAND.`;
      statusTone = matched.status;
      statusLabel = String(matched.status || 'operational').toUpperCase();
      kpis = [
        { label: 'CATALOG ASSETS', value: fmtCompact(matched.count), color: 'accent' },
        { label: 'PLACED LIVE', value: fmtCompact(matched.placedOnLands), color: 'pink' },
        { label: 'LATENCY', value: matched.latencyMs ? `${matched.latencyMs}ms` : 'EDGE', color: 'gold' },
        { label: 'COMMIT', value: `@${matched.commitShort}`, color: 'text' }
      ];
      redirectUrl = `${pub}/status/models/#source-${encodeURIComponent(matched.id)}`;
    } else {
      headline = '3D Model Catalog';
      subtitle = 'KENNEY · QUATERNIUS · NASA · KAYKIT · BABYLON · KHRONOS · PIXELS';
      title = '3D Model Catalog Status — SPRAY.LAND';
      description = `${ov.modelSourcesOperational ?? 8}/${ov.modelSourcesTotal ?? 8} open 3D libraries live (${fmtCompact(models.totalAssetsIndexed)} models) plus Draco WASM & IPFS pinning.`;
      kpis = [
        { label: 'TOTAL MODELS', value: fmtCompact(models.totalAssetsIndexed), color: 'accent' },
        { label: 'LIBRARIES OK', value: `${ov.modelSourcesOperational ?? 8}/${ov.modelSourcesTotal ?? 8}`, color: 'text' },
        { label: 'CUSTOM GLBS', value: fmtCompact(models.customPipeline?.customModelsPlaced), color: 'pink' },
        { label: 'PIN ERRORS 24H', value: String(models.customPipeline?.pinErrors24h ?? 0), color: 'gold' }
      ];
    }
  } else if (sec === 'features') {
    const cleanFeat = String(featureId || '').trim().toLowerCase();
    const matched = cleanFeat ? (snapshot?.features?.items || []).find((/** @type {any} */ f) => f.id === cleanFeat) : null;
    if (matched) {
      itemKey = matched.id;
      headline = matched.name;
      subtitle = (matched.platforms || []).join(' · ') || 'SPRAY.LAND FEATURE';
      title = `${matched.name} — SPRAY.LAND`;
      description = `${matched.name} is ${matched.status} on SPRAY.LAND. ${matched.summary}`;
      statusTone = matched.status;
      statusLabel = String(matched.status || 'operational').toUpperCase();
      kpis = [
        { label: 'STATUS', value: String(matched.status || 'live').toUpperCase(), color: matched.status === 'beta' ? 'gold' : 'accent' },
        { label: 'PLATFORMS', value: String((matched.platforms || []).length), color: 'text' },
        { label: 'CATEGORY', value: String(matched.category || '').replace('_', ' ').toUpperCase(), color: 'pink' },
        { label: 'UPTIME 90D', value: `${ov.uptime90dPct ?? 100}%`, color: 'accent' }
      ];
      redirectUrl = `${pub}/status/features/#feature-${encodeURIComponent(matched.id)}`;
    } else {
      const fc = snapshot?.features?.counts || {};
      headline = 'Feature Matrix';
      subtitle = 'SPATIAL AR · 3D LANDS · WEB3 DAOS · AGENTIC MCP';
      title = 'Feature Status Matrix — SPRAY.LAND';
      description = `Live status across all ${fc.total ?? 26} SPRAY.LAND features: ${fc.operational ?? 22} operational, ${fc.beta ?? 4} beta, ${fc.degraded ?? 0} degraded.`;
      kpis = [
        { label: 'TOTAL FEATURES', value: String(fc.total ?? 26), color: 'text' },
        { label: 'OPERATIONAL', value: String(fc.operational ?? 22), color: 'accent' },
        { label: 'PUBLIC BETA', value: String(fc.beta ?? 4), color: 'gold' },
        { label: 'MCP TOOLS', value: String(st.mcpToolsCount ?? 60), color: 'pink' }
      ];
    }
  } else if (sec === 'stats') {
    headline = 'Global World Stats';
    subtitle = 'PRIVACY-SAFE ZERO-PII AGGREGATE METRICS';
    title = 'Global User & World Stats — SPRAY.LAND';
    description = `${fmtCompact(st.lands)} Virtual Lands, ${fmtCompact(st.activeSculptures)} active 3D artworks, ${fmtCompact(st.users)} creators, ${fmtCompact(st.verifiedAgents)} AI agents, ${fmtCompact(st.totalPageViews)} views.`;
    kpis = [
      { label: '3D LANDS', value: fmtCompact(st.lands), color: 'accent' },
      { label: '3D ARTWORKS', value: fmtCompact(st.activeSculptures), color: 'pink' },
      { label: 'CREATORS + AI', value: `${fmtCompact(st.users)}+${fmtCompact(st.verifiedAgents)}`, color: 'text' },
      { label: 'LAND VIEWS', value: fmtCompact(st.totalPageViews), color: 'gold' }
    ];
  } else if (sec === 'lands') {
    headline = 'Open Lands Archive';
    subtitle = 'ZERO-PII JSON · GEOJSON · NDJSON · VOXELS · OFFLINE GLBS';
    title = 'Open-Data Lands Archive — SPRAY.LAND';
    description = `Download ${fmtCompact(la.counts?.lands ?? st.lands)} zero-PII 3D Virtual Lands and ${fmtCompact(la.counts?.sculptures ?? st.activeSculptures)} artworks in GeoJSON, JSON, NDJSON & GLB formats.`;
    kpis = [
      { label: 'PUBLIC LANDS', value: fmtCompact(la.counts?.lands ?? st.lands), color: 'accent' },
      { label: 'ARTWORKS', value: fmtCompact(la.counts?.sculptures ?? st.activeSculptures), color: 'pink' },
      { label: 'COUNTRIES', value: fmtCompact(la.counts?.countries ?? st.countries), color: 'gold' },
      { label: 'PRIVACY GATE', value: 'ZERO PII', color: 'accent' }
    ];
  } else if (sec === 'backups') {
    headline = '3-2-1-1-0 DR Backups';
    subtitle = 'AGE X25519 ENCRYPTED · R2 + B2/S3 OBJECT LOCK · WEEKLY DRILL';
    title = '3-2-1-1-0 Disaster Recovery — SPRAY.LAND';
    description = `Backup health: ${bk.health || 'ready'}. RPO 1s (D1 Time Travel) / 6h off-Cloudflare, RTO 15m, asymmetric age encryption & weekly restore drills.`;
    statusTone = bk.health === 'healthy' ? 'operational' : 'degraded';
    statusLabel = bk.health === 'healthy' ? 'VERIFIED' : 'SETUP READY';
    kpis = [
      { label: 'RPO (PITR)', value: `${bk.targets?.rpoCloudflareSeconds ?? 1} SEC`, color: 'accent' },
      { label: 'RPO (OFF-CLOUD)', value: `${bk.targets?.rpoOffCloudflareHours ?? 6} HRS`, color: 'text' },
      { label: 'TARGET RTO', value: `${bk.targets?.rtoMinutes ?? 15} MIN`, color: 'gold' },
      { label: 'RESTORE DRILL', value: bk.lastRestoreDrill?.passed ? 'PASS' : 'WEEKLY', color: 'accent' }
    ];
  }

  const sig = computeStatusOgContentSig(snapshot, sec, itemKey);
  const query = new URLSearchParams();
  if (sec === 'models' && itemKey) query.set('source', itemKey);
  if (sec === 'features' && itemKey) query.set('feature', itemKey);
  query.set('v', sig);
  const qs = query.toString();

  const imageUrl =
    itemKey
      ? `${api}/share/status/${sec}.png?${qs}`
      : `${pub}/status/og/${sec}.png?v=${sig}`;
  const shareUrl = `${api}/share/status/${sec}?${qs}`;

  return {
    section: sec,
    itemKey,
    sig,
    title: clampStr(title, 60),
    description: clampStr(description, 155),
    headline: clampStr(headline, 34),
    subtitle: clampStr(subtitle, 66),
    statusTone,
    statusLabel,
    kpis,
    uptime90dPct: ov.uptime90dPct ?? 100,
    canonicalUrl: redirectUrl,
    shareUrl,
    imageUrl,
    imageAlt: clampStr(`${title} — ${statusLabel}. ${description}`, 200),
    footerLeft: `SPRAY.LAND/STATUS${sec === 'overview' ? '' : `/${sec.toUpperCase()}`}`,
    footerRight: snapshot?.generatedAt
      ? `${String(snapshot.generatedAt).replace('T', ' ').slice(0, 16)} UTC`
      : 'LIVE SNAPSHOT'
  };
}

/**
 * Renders a crisp, branded 1200x630 RGB PNG Open Graph banner using the official
 * pre-rasterized SPRAY.LAND lockup, smooth antialiased Audiowide typography, SDF-smoothed
 * glass cards, and a clear 98px bottom safe-zone for X.com's overlay pill.
 * @param {any} snapshot
 * @param {{ section?: string, sourceId?: string, featureId?: string, publicOrigin?: string, apiOrigin?: string }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function renderStatusOgPng(snapshot, opts = {}) {
  const W = STATUS_OG_WIDTH;
  const H = STATUS_OG_HEIGHT;
  const meta = buildStatusOgMetadata(snapshot, opts);
  const assets = await getDecodedBrandAssets();
  const rgb = new Uint8Array(W * H * 3);

  /**
   * @param {number} ix
   * @param {number} iy
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} [a]
   */
  const blend = (ix, iy, r, g, b, a = 1) => {
    if (ix < 0 || iy < 0 || ix >= W || iy >= H || a <= 0.002) return;
    const i = (iy * W + ix) * 3;
    if (a >= 0.998) {
      rgb[i] = r; rgb[i + 1] = g; rgb[i + 2] = b;
      return;
    }
    const inv = 1 - a;
    rgb[i] = Math.round(rgb[i] * inv + r * a);
    rgb[i + 1] = Math.round(rgb[i + 1] * inv + g * a);
    rgb[i + 2] = Math.round(rgb[i + 2] * inv + b * a);
  };

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} w
   * @param {number} h
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} [a]
   */
  const fillRect = (x, y, w, h, r, g, b, a = 1) => {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) blend(px, py, r, g, b, a);
    }
  };

  /**
   * Smooth SDF antialiased rounded rectangle fill.
   * @param {number} x
   * @param {number} y
   * @param {number} w
   * @param {number} h
   * @param {number} radius
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} [a]
   */
  const fillRoundedRect = (x, y, w, h, radius, r, g, b, a = 1) => {
    if (w <= 0 || h <= 0 || a <= 0) return;
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const bx = hw - rad;
    const by = hh - rad;
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(W - 1, Math.ceil(x + w + 1));
    const y1 = Math.min(H - 1, Math.ceil(y + h + 1));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = qy > 0 ? qy : 0;
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const mx = qx > 0 ? qx : 0;
        const dist = Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - rad;
        if (dist < 0.75) {
          const cov = dist <= -0.75 ? 1 : (0.75 - dist) / 1.5;
          blend(px, py, r, g, b, a * cov);
        }
      }
    }
  };

  /**
   * Smooth SDF antialiased rounded rectangle stroke.
   * @param {number} x
   * @param {number} y
   * @param {number} w
   * @param {number} h
   * @param {number} radius
   * @param {number} thickness
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} [a]
   */
  const strokeRoundedRect = (x, y, w, h, radius, thickness, r, g, b, a = 1) => {
    if (w <= 0 || h <= 0 || thickness <= 0 || a <= 0) return;
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const bx = hw - rad;
    const by = hh - rad;
    const halfT = thickness / 2;
    const pad = Math.ceil(halfT + 2);
    const x0 = Math.max(0, Math.floor(x - pad));
    const y0 = Math.max(0, Math.floor(y - pad));
    const x1 = Math.min(W - 1, Math.ceil(x + w + pad));
    const y1 = Math.min(H - 1, Math.ceil(y + h + pad));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = qy > 0 ? qy : 0;
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const mx = qx > 0 ? qx : 0;
        const sdf = Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - rad;
        const edgeDist = Math.abs(sdf) - halfT;
        if (edgeDist < 0.8) {
          const cov = edgeDist <= -0.8 ? 1 : (0.8 - edgeDist) / 1.6;
          blend(px, py, r, g, b, a * cov);
        }
      }
    }
  };

  /**
   * @param {number} cx
   * @param {number} cy
   * @param {number} rad
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} [a]
   */
  const fillCircle = (cx, cy, rad, r, g, b, a = 1) => {
    const x0 = Math.max(0, Math.floor(cx - rad - 1));
    const y0 = Math.max(0, Math.floor(cy - rad - 1));
    const x1 = Math.min(W - 1, Math.ceil(cx + rad + 1));
    const y1 = Math.min(H - 1, Math.ceil(cy + rad + 1));
    for (let py = y0; py <= y1; py += 1) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px += 1) {
        const d = Math.hypot(px + 0.5 - cx, dy) - rad;
        if (d < 0.75) {
          const cov = d <= -0.75 ? 1 : (0.75 - d) / 1.5;
          blend(px, py, r, g, b, a * cov);
        }
      }
    }
  };

  /**
   * Supersampled bilinear RGBA sprite blitter for the official SPRAY.LAND lockup.
   * @param {RgbaSprite} sprite
   * @param {number} dx
   * @param {number} dy
   * @param {number} dw
   * @param {number} dh
   * @param {number} [shadowAlpha]
   */
  const drawSprite = (sprite, dx, dy, dw, dh, shadowAlpha = 0.35) => {
    const sw = sprite.width;
    const sh = sprite.height;
    const src = sprite.rgba;
    const superX = sw / dw > 1.8 ? 2 : 1;
    const superY = sh / dh > 1.8 ? 2 : 1;
    const samples = superX * superY;

    /** @param {number} u @param {number} v */
    const sample = (u, v) => {
      const fx = Math.max(0, Math.min(sw - 1, u));
      const fy = Math.max(0, Math.min(sh - 1, v));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const a00 = src[i00 + 3] * (1 - tx) * (1 - ty);
      const a10 = src[i10 + 3] * tx * (1 - ty);
      const a01 = src[i01 + 3] * (1 - tx) * ty;
      const a11 = src[i11 + 3] * tx * ty;
      const aSum = a00 + a10 + a01 + a11;
      if (aSum <= 0.5) return [0, 0, 0, 0];
      return [
        (src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) / aSum,
        (src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) / aSum,
        (src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) / aSum,
        aSum / 255
      ];
    };

    const x0 = Math.max(0, Math.floor(dx));
    const y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(W - 1, Math.ceil(dx + dw));
    const y1 = Math.min(H - 1, Math.ceil(dy + dh));
    for (let py = y0; py <= y1; py += 1) {
      if (py + 0.5 < dy || py + 0.5 > dy + dh) continue;
      for (let px = x0; px <= x1; px += 1) {
        if (px + 0.5 < dx || px + 0.5 > dx + dw) continue;
        let rr = 0; let gg = 0; let bb = 0; let aa = 0;
        for (let sy = 0; sy < superY; sy += 1) {
          const v = ((py + (sy + 0.5) / superY - dy) / dh) * (sh - 1);
          for (let sx = 0; sx < superX; sx += 1) {
            const u = ((px + (sx + 0.5) / superX - dx) / dw) * (sw - 1);
            const [sr, sg, sb, sa] = sample(u, v);
            rr += sr * sa; gg += sg * sa; bb += sb * sa; aa += sa;
          }
        }
        if (aa <= 0.002) continue;
        const avgA = aa / samples;
        if (shadowAlpha > 0) blend(px + 2, py + 3, 2, 5, 14, avgA * shadowAlpha);
        blend(px, py, rr / aa, gg / aa, bb / aa, avgA);
      }
    }
  };

  /** @param {number} fontSize */
  const pickFont = (fontSize) => (fontSize >= 25 ? assets.titleFont : assets.metaFont);

  /**
   * @param {string} rawText
   * @param {number} fontSize
   * @param {number} [letterSpacing]
   */
  const measureAtlas = (rawText, fontSize, letterSpacing = 0) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return 0;
    const scale = fontSize / font.size;
    let w = 0;
    for (let i = 0; i < clean.length; i += 1) {
      const g = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!g) continue;
      w += g[6] * scale + (i < clean.length - 1 ? letterSpacing : 0);
    }
    return w;
  };

  /**
   * @param {string} rawText
   * @param {number} fontSize
   * @param {number} maxWidth
   * @param {number} [letterSpacing]
   */
  const fitAtlas = (rawText, fontSize, maxWidth, letterSpacing = 0) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return '';
    if (measureAtlas(clean, fontSize, letterSpacing) <= maxWidth) return clean;
    const ell = font.glyphs['…'] ? '…' : '...';
    let lo = 1;
    let hi = clean.length;
    let best = ell;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cand = `${clean.slice(0, mid).trimEnd()}${ell}`;
      if (measureAtlas(cand, fontSize, letterSpacing) <= maxWidth) {
        best = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  };

  /**
   * @param {string} rawText
   * @param {number} x
   * @param {number} yTop
   * @param {number} fontSize
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {{ alpha?: number, letterSpacing?: number, shadowAlpha?: number, shadowOffsetY?: number }} [textOpts]
   */
  const drawAtlasText = (
    rawText,
    x,
    yTop,
    fontSize,
    r,
    g,
    b,
    { alpha = 1, letterSpacing = 0, shadowAlpha = 0, shadowOffsetY = 2 } = {}
  ) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return 0;
    const scale = fontSize / font.size;
    const baselineY = yTop + font.ascent * scale;
    const aw = font.width;
    const alphaBuf = font.alpha;
    let cursorX = x;

    /**
     * @param {number} gx @param {number} gy @param {number} gw @param {number} gh
     * @param {number} dstX @param {number} dstY @param {number} dstW @param {number} dstH
     * @param {number} cr @param {number} cg @param {number} cb @param {number} ca
     */
    const blitGlyph = (gx, gy, gw, gh, dstX, dstY, dstW, dstH, cr, cg, cb, ca) => {
      const px0 = Math.max(0, Math.floor(dstX));
      const py0 = Math.max(0, Math.floor(dstY));
      const px1 = Math.min(W - 1, Math.ceil(dstX + dstW));
      const py1 = Math.min(H - 1, Math.ceil(dstY + dstH));
      for (let py = py0; py <= py1; py += 1) {
        const sv = ((py + 0.5 - dstY) / dstH) * gh - 0.5;
        if (sv < -0.5 || sv > gh - 0.5) continue;
        const fy = Math.max(0, Math.min(gh - 1, sv));
        const sy0 = Math.floor(fy);
        const sy1 = Math.min(gh - 1, sy0 + 1);
        const ty = fy - sy0;
        const row0 = (gy + sy0) * aw + gx;
        const row1 = (gy + sy1) * aw + gx;
        for (let px = px0; px <= px1; px += 1) {
          const su = ((px + 0.5 - dstX) / dstW) * gw - 0.5;
          if (su < -0.5 || su > gw - 0.5) continue;
          const fx = Math.max(0, Math.min(gw - 1, su));
          const sx0 = Math.floor(fx);
          const sx1 = Math.min(gw - 1, sx0 + 1);
          const tx = fx - sx0;
          const a0 = alphaBuf[row0 + sx0] * (1 - tx) + alphaBuf[row0 + sx1] * tx;
          const a1 = alphaBuf[row1 + sx0] * (1 - tx) + alphaBuf[row1 + sx1] * tx;
          const ga = ((a0 * (1 - ty) + a1 * ty) / 255) * ca;
          if (ga > 0.008) blend(px, py, cr, cg, cb, ga);
        }
      }
    };

    for (let i = 0; i < clean.length; i += 1) {
      const glyph = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!glyph) continue;
      const [gx, gy, gw, gh, ox, oy, adv] = glyph;
      if (gw > 0 && gh > 0) {
        const dstX = cursorX + ox * scale;
        const dstY = baselineY + oy * scale;
        const dstW = gw * scale;
        const dstH = gh * scale;
        if (shadowAlpha > 0) {
          blitGlyph(gx, gy, gw, gh, dstX, dstY + shadowOffsetY, dstW, dstH, 2, 5, 14, alpha * shadowAlpha);
        }
        blitGlyph(gx, gy, gw, gh, dstX, dstY, dstW, dstH, r, g, b, alpha);
      }
      cursorX += adv * scale + (i < clean.length - 1 ? letterSpacing : 0);
    }
    return cursorX - x;
  };

  // 1. Deep-space smooth midnight aurora backdrop (low-noise for crisp sub-filtered PNG size < 200 KB)
  const isOutage = meta.statusTone === 'outage';
  const isWarn = meta.statusTone === 'degraded' || meta.statusTone === 'beta';
  const statusRgb = isOutage ? [255, 77, 109] : isWarn ? [255, 209, 102] : [0, 245, 212];

  for (let y = 0; y < H; y += 1) {
    const ty = y / H;
    const rowOff = y * W * 3;
    for (let x = 0; x < W; x += 1) {
      const tx = x / W;
      let r = 5 + tx * 4 + (1 - Math.abs(ty - 0.45)) * 6;
      let g = 9 + tx * 7 + (1 - Math.abs(ty - 0.45)) * 11;
      let b = 20 + tx * 11 + (1 - Math.abs(ty - 0.45)) * 20;

      const d1 = ((x - 160) * (x - 160) + (y - 70) * (y - 70)) / (540 * 540);
      const d2 = ((x - 1060) * (x - 1060) + (y - 110) * (y - 110)) / (490 * 490);
      const d3 = ((x - 600) * (x - 600) + (y - 440) * (y - 440)) / (520 * 520);
      if (d1 < 1) {
        const g1 = (1 - d1) * (1 - d1) * 0.16;
        r += 255 * g1; g += 48 * g1; b += 136 * g1;
      }
      if (d2 < 1) {
        const g2 = (1 - d2) * (1 - d2) * 0.18;
        r += statusRgb[0] * g2; g += statusRgb[1] * g2; b += statusRgb[2] * g2;
      }
      if (d3 < 1) {
        const g3 = (1 - d3) * (1 - d3) * 0.11;
        r += 0 * g3; g += 180 * g3; b += 245 * g3;
      }

      const idx = rowOff + x * 3;
      rgb[idx] = Math.min(255, Math.round(r));
      rgb[idx + 1] = Math.min(255, Math.round(g));
      rgb[idx + 2] = Math.min(255, Math.round(b));
    }
  }

  // Subtle blueprint grid lines
  for (let gx = 60; gx < W; gx += 80) {
    fillRect(gx, 0, 1, H, 148, 163, 184, 0.032);
  }
  for (let gy = 60; gy < H; gy += 80) {
    fillRect(0, gy, W, 1, 148, 163, 184, 0.032);
  }

  // 2. Main frosted glass dashboard panel — terminates at y = 524, keeping X.com's 98px bottom safe-zone clear!
  const px = 42;
  const py = 30;
  const pw = W - 84; // 1116px
  const ph = 492;    // bottom at y = 522 (< 532 safe-zone boundary)
  fillRoundedRect(px, py + 6, pw, ph, 24, 2, 4, 12, 0.52);
  fillRoundedRect(px, py, pw, ph, 24, 9, 15, 30, 0.88);
  strokeRoundedRect(px, py, pw, ph, 24, 1.4, statusRgb[0], statusRgb[1], statusRgb[2], 0.26);

  // Top gradient accent ribbon inset cleanly along panel ceiling
  const barLeft = px + 26;
  const barSpan = pw - 52;
  for (let x = 0; x < barSpan; x += 1) {
    const t = x / barSpan;
    let r; let g; let b;
    if (isOutage) {
      r = 255; g = Math.round(77 + t * 50); b = Math.round(109 + t * 30);
    } else if (isWarn) {
      r = 255; g = Math.round(209 - t * 110); b = Math.round(102 + t * 28);
    } else if (t < 0.5) {
      const k = t * 2;
      r = Math.round(k * 255); g = Math.round(245 - k * 183); b = Math.round(212 - k * 85);
    } else {
      const k = (t - 0.5) * 2;
      r = 255; g = Math.round(62 + k * 147); b = Math.round(127 - k * 25);
    }
    fillRect(barLeft + x, py, 1, 4, r, g, b, 0.96);
  }

  const contentX = 82;
  const contentW = W - 164; // 1036px

  // 3. Brand Header Row: REAL official SPRAY.LAND lockup + STATUS chip on left, live Status Pill on right
  const lockup = assets.lockup;
  const logoW = 264;
  const logoH = Math.round((logoW * lockup.height) / lockup.width); // ~31px
  const headerMidY = 86;
  drawSprite(lockup, contentX, Math.round(headerMidY - logoH / 2), logoW, logoH, 0.36);

  // Hairline vertical divider + sleek STATUS pill beside the real lockup
  const divX = contentX + logoW + 20;
  fillRect(divX, headerMidY - 12, 1.5, 24, 148, 163, 184, 0.3);
  const tagText = 'STATUS';
  const tagSize = 13.5;
  const tagW = Math.ceil(measureAtlas(tagText, tagSize, 1.2) + 24);
  const tagX = divX + 18;
  const tagY = headerMidY - 14;
  fillRoundedRect(tagX, tagY, tagW, 28, 14, 0, 245, 212, 0.14);
  strokeRoundedRect(tagX, tagY, tagW, 28, 14, 1.15, 0, 245, 212, 0.45);
  drawAtlasText(tagText, tagX + 12, tagY + 7, tagSize, 126, 252, 232, { letterSpacing: 1.2 });

  // Live Status Badge Pill (top-right)
  const pillFontSize = 14.5;
  const pillLabel = fitAtlas(meta.statusLabel, pillFontSize, 260, 0.9);
  const pillTextW = measureAtlas(pillLabel, pillFontSize, 0.9);
  const pillW = Math.max(156, Math.ceil(pillTextW + 56));
  const pillH = 38;
  const pillX = contentX + contentW - pillW;
  const pillY = Math.round(headerMidY - pillH / 2);
  fillRoundedRect(pillX, pillY, pillW, pillH, 19, statusRgb[0], statusRgb[1], statusRgb[2], 0.15);
  strokeRoundedRect(pillX, pillY, pillW, pillH, 19, 1.35, statusRgb[0], statusRgb[1], statusRgb[2], 0.56);
  fillCircle(pillX + 22, headerMidY, 7.5, statusRgb[0], statusRgb[1], statusRgb[2], 0.28);
  fillCircle(pillX + 22, headerMidY, 4.6, statusRgb[0], statusRgb[1], statusRgb[2], 1);
  drawAtlasText(pillLabel, pillX + 38, pillY + Math.round((pillH - pillFontSize * 1.05) / 2), pillFontSize, statusRgb[0], statusRgb[1], statusRgb[2], {
    letterSpacing: 0.9
  });

  // Subtle horizontal separator under header
  fillRect(contentX, 124, contentW, 1, 255, 255, 255, 0.08);

  // 4. Hero Headline & Clean Subtitle with left glowing accent bar
  const titleBlockY = 146;
  fillRoundedRect(contentX - 2, titleBlockY - 1, 9, 84, 5, statusRgb[0], statusRgb[1], statusRgb[2], 0.2);
  fillRoundedRect(contentX, titleBlockY, 5, 82, 3, statusRgb[0], statusRgb[1], statusRgb[2], 0.95);

  const headX = contentX + 20;
  const maxHeadW = contentW - 20;
  let headSize = 46;
  for (const cand of [46, 42, 38, 34, 30, 27]) {
    if (measureAtlas(meta.headline, cand, 0.4) <= maxHeadW) {
      headSize = cand;
      break;
    }
    headSize = cand;
  }
  const fittedHead = fitAtlas(meta.headline, headSize, maxHeadW, 0.4);
  drawAtlasText(fittedHead, headX, titleBlockY - 2 + Math.round((46 - headSize) * 0.35), headSize, 248, 251, 255, {
    letterSpacing: 0.4,
    shadowAlpha: 0.65,
    shadowOffsetY: 3
  });

  let subSize = 15;
  for (const cand of [15, 13.5, 12.2]) {
    if (measureAtlas(meta.subtitle, cand, 0.5) <= maxHeadW) {
      subSize = cand;
      break;
    }
    subSize = cand;
  }
  const fittedSub = fitAtlas(meta.subtitle, subSize, maxHeadW, 0.5);
  drawAtlasText(fittedSub, headX, titleBlockY + 56, subSize, 152, 170, 206, {
    alpha: 0.94,
    letterSpacing: 0.5
  });

  // 5. Four Smooth SDF Frosted-Glass KPI Cards
  const cardGap = 18;
  const cardW = (contentW - cardGap * 3) / 4;
  const cardY = 258;
  const cardH = 122;
  /** @type {Record<string, [number, number, number]>} */
  const colorMap = {
    accent: [0, 245, 212],
    pink: [255, 68, 140],
    gold: [255, 209, 102],
    danger: [255, 77, 109],
    text: [243, 246, 255]
  };
  for (let i = 0; i < Math.min(4, meta.kpis.length); i += 1) {
    const kpi = meta.kpis[i];
    const cx = contentX + i * (cardW + cardGap);
    const vc = colorMap[kpi.color] || colorMap.text;
    fillRoundedRect(cx, cardY + 3, cardW, cardH, 16, 2, 5, 14, 0.45);
    fillRoundedRect(cx, cardY, cardW, cardH, 16, 14, 22, 42, 0.92);
    strokeRoundedRect(cx, cardY, cardW, cardH, 16, 1.2, vc[0], vc[1], vc[2], kpi.color === 'text' ? 0.18 : 0.34);
    // Crisp top accent pill bar on each KPI card
    fillRoundedRect(cx + 20, cardY + 14, 34, 3.5, 2, vc[0], vc[1], vc[2], 0.92);

    const lbl = fitAtlas(kpi.label, 12.2, cardW - 40, 0.6);
    drawAtlasText(lbl, cx + 20, cardY + 29, 12.2, 150, 168, 204, { letterSpacing: 0.6 });

    const maxValW = cardW - 40;
    let valSize = 36;
    for (const cand of [36, 32, 28, 24, 21, 18]) {
      if (measureAtlas(kpi.value, cand, 0.2) <= maxValW) {
        valSize = cand;
        break;
      }
      valSize = cand;
    }
    const fittedVal = fitAtlas(kpi.value, valSize, maxValW, 0.2);
    drawAtlasText(
      fittedVal,
      cx + 20,
      cardY + 60 + Math.round((36 - valSize) * 0.4),
      valSize,
      vc[0],
      vc[1],
      vc[2],
      { letterSpacing: 0.2, shadowAlpha: 0.42 }
    );
  }

  // 6. Mini 45-Day Uptime Pulse Ribbon
  const pulseLabelY = 403;
  drawAtlasText('UPTIME PULSE · LAST 45 DAYS', contentX, pulseLabelY, 11.2, 140, 158, 194, {
    alpha: 0.88,
    letterSpacing: 0.7
  });
  const pulseRight = `${meta.uptime90dPct}% · 90D AVG`;
  const pulseRightW = measureAtlas(pulseRight, 11.2, 0.6);
  drawAtlasText(pulseRight, contentX + contentW - pulseRightW, pulseLabelY, 11.2, statusRgb[0], statusRgb[1], statusRgb[2], {
    alpha: 0.92,
    letterSpacing: 0.6
  });

  const barY = 423;
  const barH = 24;
  const rawDays = Array.isArray(snapshot?.network?.uptimeDays90) ? snapshot.network.uptimeDays90.slice(-45) : [];
  const barCount = 45;
  const barGap = 4.5;
  const segW = (contentW - barGap * (barCount - 1)) / barCount;
  for (let i = 0; i < barCount; i += 1) {
    const d = rawDays[i];
    const st = d?.status || (i >= 30 ? 'operational' : 'no_data');
    const col =
      st === 'outage'
        ? [255, 77, 109]
        : st === 'degraded'
        ? [255, 209, 102]
        : st === 'operational'
        ? [0, 245, 212]
        : [46, 58, 86];
    fillRoundedRect(
      contentX + i * (segW + barGap),
      barY,
      segW,
      barH,
      3.5,
      col[0],
      col[1],
      col[2],
      st === 'no_data' ? 0.52 : 0.94
    );
  }

  // 7. Footer bar (y = 481, cleanly inside panel & well ABOVE X.com's y = 532..630 safe-zone!)
  fillRect(contentX, 468, contentW, 1, 255, 255, 255, 0.09);
  drawAtlasText(meta.footerLeft, contentX, 483, 13.5, 0, 245, 212, { alpha: 0.94, letterSpacing: 0.5 });
  const rightW = measureAtlas(meta.footerRight, 13.5, 0.4);
  drawAtlasText(meta.footerRight, contentX + contentW - rightW, 483, 13.5, 148, 166, 202, {
    alpha: 0.92,
    letterSpacing: 0.4
  });

  // Subtle bottom X.com safe-zone fade (y = 530..630 stays 100% clear of text & badges)
  for (let y = 530; y < H; y += 1) {
    const t = (y - 530) / (H - 530);
    const a = t * t * 0.46;
    const inv = 1 - a;
    const rowOff = y * W * 3;
    for (let x = 0; x < W; x += 1) {
      const i = rowOff + x * 3;
      rgb[i] = Math.round(rgb[i] * inv + 3 * a);
      rgb[i + 1] = Math.round(rgb[i + 1] * inv + 6 * a);
      rgb[i + 2] = Math.round(rgb[i + 2] * inv + 14 * a);
    }
  }

  // Outer hairline brand border
  strokeRoundedRect(14, 14, W - 28, H - 28, 20, 1.2, statusRgb[0], statusRgb[1], statusRgb[2], 0.18);

  return encodeRgbPng(W, H, rgb);
}

/** @param {any} str */
function escAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates minimal crawler-readable Open Graph / Twitter Card HTML for `/share/status/:section`
 * and redirects interactive human visitors cleanly to the canonical Status Portal route.
 * @param {any} meta
 */
export function buildStatusSharePageHtml(meta) {
  const redir = escAttr(meta.canonicalUrl);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#07090f" />
    <title>${escAttr(meta.title)}</title>
    <meta name="description" content="${escAttr(meta.description)}" />
    <link rel="canonical" href="${redir}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:title" content="${escAttr(meta.title)}" />
    <meta property="og:description" content="${escAttr(meta.description)}" />
    <meta property="og:url" content="${escAttr(meta.shareUrl)}" />
    <meta property="og:image" content="${escAttr(meta.imageUrl)}" />
    <meta property="og:image:secure_url" content="${escAttr(meta.imageUrl)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="${STATUS_OG_WIDTH}" />
    <meta property="og:image:height" content="${STATUS_OG_HEIGHT}" />
    <meta property="og:image:alt" content="${escAttr(meta.imageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escAttr(meta.title)}" />
    <meta name="twitter:description" content="${escAttr(meta.description)}" />
    <meta name="twitter:image" content="${escAttr(meta.imageUrl)}" />
    <meta name="twitter:image:alt" content="${escAttr(meta.imageAlt)}" />
    <meta http-equiv="refresh" content="0;url=${redir}" />
  </head>
  <body style="margin:0;background:#07090f;color:#f3f6ff;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh">
    <p>Opening <a href="${redir}" style="color:#00f5d4">${escAttr(meta.title)}</a>…</p>
    <script>location.replace(${JSON.stringify(meta.canonicalUrl)});</script>
  </body>
</html>
`;
}
