// @ts-check
/**
 * Zero-dependency 1200x630 PNG Open Graph banner generator & social share crawler HTML
 * for the SPRAY.LAND Status Portal (/status/* and /share/status/:section).
 *
 * Uses Web-standard CompressionStream('deflate') so it runs identically in both
 * Cloudflare Workers and Node 24 static build scripts with zero native addons.
 */

export const STATUS_OG_WIDTH = 1200;
export const STATUS_OG_HEIGHT = 630;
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

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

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

async function deflateZlib(rawBytes) {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(rawBytes).then(() => writer.close());
  const reader = cs.readable.getReader();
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

async function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    // Sub filter (type 1) significantly compresses smooth gradients & solid glass cards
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

  const idatData = await deflateZlib(raw);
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

// Crisp geometric 5x7 uppercase/numeric/punctuation bitmap font
const FONT = {
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  J: [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
  '0': [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  '1': [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  '2': [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  '3': [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
  '4': [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  '5': [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  '6': [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
  '7': [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  '8': [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  '9': [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
  '.': [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
  ',': [0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b00100, 0b01000],
  ':': [0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000],
  '-': [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
  '+': [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
  '/': [0b00001, 0b00010, 0b00010, 0b00100, 0b01000, 0b01000, 0b10000],
  '%': [0b11001, 0b11010, 0b00010, 0b00100, 0b01000, 0b01011, 0b10011],
  '&': [0b01100, 0b10010, 0b10100, 0b01000, 0b10101, 0b10010, 0b01101],
  '(': [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010],
  ')': [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000],
  '@': [0b01110, 0b10001, 0b10111, 0b10101, 0b10110, 0b10000, 0b01110],
  '#': [0b01010, 0b11111, 0b01010, 0b01010, 0b11111, 0b01010, 0b00000],
  '!': [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100],
  '|': [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  ' ': [0, 0, 0, 0, 0, 0, 0]
};

function normalizeGlyphText(str) {
  return String(str || '')
    .replace(/[—–]/g, '-')
    .replace(/[·•]/g, '|')
    .replace(/×/g, 'X')
    .replace(/[^\x20-\x7e]/g, '')
    .toUpperCase();
}

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function clampStr(str, max) {
  const s = String(str || '').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function fmtCompact(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  return v.toLocaleString('en-US');
}

export function normalizeStatusSection(raw) {
  const clean = String(raw || 'overview').trim().toLowerCase().replace(/\.png$/, '');
  return VALID_STATUS_SECTIONS.includes(clean) ? clean : 'overview';
}

export function computeStatusOgContentSig(snapshot, section = 'overview', itemId = '') {
  const ov = snapshot?.overview || {};
  const st = snapshot?.stats || {};
  const basis = [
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
  let subtitle = 'SPATIAL AR NETWORK | 3D MODELS | OPEN LANDS | BACKUPS';
  let title = 'SPRAY.LAND Status — Live Network & Stats';
  let description = `${ov.label || 'All Systems Operational'} (${ov.uptime90dPct ?? 100}% 90d uptime). ${fmtCompact(st.lands)} Virtual Lands, ${fmtCompact(st.activeSculptures)} 3D artworks, ${fmtCompact(models.totalAssetsIndexed)} catalog models.`;
  let statusTone = overall;
  let statusLabel = overall.toUpperCase();
  let kpis = [
    { label: '90D UPTIME', value: `${ov.uptime90dPct ?? 100}%`, color: 'accent' },
    { label: 'VIRTUAL LANDS', value: fmtCompact(st.lands), color: 'text' },
    { label: '3D ARTWORKS', value: fmtCompact(st.activeSculptures), color: 'pink' },
    { label: '3D MODELS', value: fmtCompact(models.totalAssetsIndexed), color: 'gold' }
  ];
  let itemKey = '';
  let redirectUrl = sec === 'overview' ? `${pub}/status/` : `${pub}/status/${sec}/`;

  if (sec === 'network') {
    headline = 'NETWORK & UPTIME';
    subtitle = 'EDGE API | D1 | R2 | IPFS | DURABLE OBJECTS | CHAIN RPC';
    title = 'Network & Uptime Status — SPRAY.LAND';
    description = `${ov.componentsOperational ?? 11}/${ov.componentsTotal ?? 11} services operational with ${ov.uptime90dPct ?? 100}% 90-day uptime and ${ov.d1LatencyMs ?? 0}ms D1 read latency.`;
    kpis = [
      { label: '90D UPTIME', value: `${ov.uptime90dPct ?? 100}%`, color: 'accent' },
      { label: 'SERVICES OK', value: `${ov.componentsOperational ?? 11}/${ov.componentsTotal ?? 11}`, color: 'text' },
      { label: 'AVG LATENCY', value: `${ov.avgLatencyMs ?? 0}MS`, color: 'gold' },
      { label: 'INCIDENTS', value: String(ov.activeIncidents ?? 0), color: ov.activeIncidents ? 'danger' : 'accent' }
    ];
  } else if (sec === 'models') {
    const cleanSrc = String(sourceId || '').trim().toLowerCase();
    const matched = cleanSrc ? (models.sources || []).find((s) => s.id === cleanSrc) : null;
    if (matched) {
      itemKey = matched.id;
      headline = matched.name;
      subtitle = `${matched.license} | ${matched.cdnHost} | @${matched.commitShort}`;
      title = `${matched.name} Status — SPRAY.LAND`;
      description = `${matched.name} (${matched.license}): ${matched.status}, ${fmtCompact(matched.count)} ready-to-place 3D models, ${fmtCompact(matched.placedOnLands)} placed on SPRAY.LAND.`;
      statusTone = matched.status;
      statusLabel = String(matched.status || 'operational').toUpperCase();
      kpis = [
        { label: 'CATALOG ASSETS', value: fmtCompact(matched.count), color: 'accent' },
        { label: 'PLACED LIVE', value: fmtCompact(matched.placedOnLands), color: 'pink' },
        { label: 'LATENCY', value: matched.latencyMs ? `${matched.latencyMs}MS` : 'EDGE', color: 'gold' },
        { label: 'COMMIT', value: `@${matched.commitShort}`, color: 'text' }
      ];
      redirectUrl = `${pub}/status/models/#source-${encodeURIComponent(matched.id)}`;
    } else {
      headline = '3D MODEL CATALOG';
      subtitle = 'KENNEY | QUATERNIUS | NASA | KAYKIT | BABYLON | KHRONOS | PIXELS';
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
    const matched = cleanFeat ? (snapshot?.features?.items || []).find((f) => f.id === cleanFeat) : null;
    if (matched) {
      itemKey = matched.id;
      headline = matched.name;
      subtitle = (matched.platforms || []).join(' | ') || 'SPRAY.LAND FEATURE';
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
      headline = 'FEATURE MATRIX';
      subtitle = 'SPATIAL AR | VIRTUAL LANDS | WEB3 DAOS | AGENTIC MCP';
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
    headline = 'GLOBAL WORLD STATS';
    subtitle = 'PRIVACY-SAFE ZERO-PII AGGREGATE METRICS';
    title = 'Global User & World Stats — SPRAY.LAND';
    description = `${fmtCompact(st.lands)} Virtual Lands, ${fmtCompact(st.activeSculptures)} active 3D artworks, ${fmtCompact(st.users)} creators, ${fmtCompact(st.verifiedAgents)} AI agents, ${fmtCompact(st.totalPageViews)} views.`;
    kpis = [
      { label: 'VIRTUAL LANDS', value: fmtCompact(st.lands), color: 'accent' },
      { label: '3D ARTWORKS', value: fmtCompact(st.activeSculptures), color: 'pink' },
      { label: 'CREATORS + AI', value: `${fmtCompact(st.users)}+${fmtCompact(st.verifiedAgents)}`, color: 'text' },
      { label: 'LAND VIEWS', value: fmtCompact(st.totalPageViews), color: 'gold' }
    ];
  } else if (sec === 'lands') {
    headline = 'OPEN LANDS ARCHIVE';
    subtitle = 'ZERO-PII JSON | GEOJSON | NDJSON | VOXELS | OFFLINE GLBS';
    title = 'Open-Data Lands Archive — SPRAY.LAND';
    description = `Download ${fmtCompact(la.counts?.lands ?? st.lands)} zero-PII 3D Virtual Lands and ${fmtCompact(la.counts?.sculptures ?? st.activeSculptures)} artworks in GeoJSON, JSON, NDJSON & GLB formats.`;
    kpis = [
      { label: 'PUBLIC LANDS', value: fmtCompact(la.counts?.lands ?? st.lands), color: 'accent' },
      { label: 'ARTWORKS', value: fmtCompact(la.counts?.sculptures ?? st.activeSculptures), color: 'pink' },
      { label: 'COUNTRIES', value: fmtCompact(la.counts?.countries ?? st.countries), color: 'gold' },
      { label: 'PRIVACY GATE', value: 'ZERO PII', color: 'accent' }
    ];
  } else if (sec === 'backups') {
    headline = '3-2-1-1-0 DR BACKUPS';
    subtitle = 'AGE X25519 ENCRYPTED | R2 + B2/S3 OBJECT LOCK | WEEKLY DRILL';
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
    headline: clampStr(headline, 26),
    subtitle: clampStr(subtitle, 62),
    statusTone,
    statusLabel,
    kpis,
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
 * Renders a sharp, branded 1200x630 RGB PNG Open Graph banner with 80px safe margins.
 * @returns {Promise<Uint8Array>}
 */
export async function renderStatusOgPng(snapshot, opts = {}) {
  const W = STATUS_OG_WIDTH;
  const H = STATUS_OG_HEIGHT;
  const meta = buildStatusOgMetadata(snapshot, opts);
  const rgb = new Uint8Array(W * H * 3);

  const blend = (x, y, r, g, b, a = 1) => {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= W || iy >= H || a <= 0) return;
    const i = (iy * W + ix) * 3;
    if (a >= 0.999) {
      rgb[i] = r; rgb[i + 1] = g; rgb[i + 2] = b;
      return;
    }
    const inv = 1 - a;
    rgb[i] = (rgb[i] * inv + r * a) | 0;
    rgb[i + 1] = (rgb[i + 1] * inv + g * a) | 0;
    rgb[i + 2] = (rgb[i + 2] * inv + b * a) | 0;
  };

  // 1. Deep-space background + smooth radial cyan/pink/gold aurora glows + subtle dot grid
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const d1 = ((x - 140) * (x - 140) + (y - 60) * (y - 60)) / (540 * 540);
      const d2 = ((x - 1080) * (x - 1080) + (y - 90) * (y - 90)) / (500 * 500);
      const d3 = ((x - 600) * (x - 600) + (y - 610) * (y - 610)) / (460 * 460);
      const g1 = d1 < 1 ? (1 - d1) * (1 - d1) * 0.2 : 0;
      const g2 = d2 < 1 ? (1 - d2) * (1 - d2) * 0.17 : 0;
      const g3 = d3 < 1 ? (1 - d3) * (1 - d3) * 0.09 : 0;
      const dot = x % 40 === 0 && y % 40 === 0 ? 12 : 0;
      const idx = (y * W + x) * 3;
      rgb[idx] = Math.min(255, (7 + g2 * 255 + g3 * 255 + dot) | 0);
      rgb[idx + 1] = Math.min(255, (9 + g1 * 245 + g2 * 62 + g3 * 209 + dot) | 0);
      rgb[idx + 2] = Math.min(255, (15 + g1 * 212 + g2 * 127 + g3 * 102 + dot * 1.4) | 0);
    }
  }

  const fillRect = (x, y, w, h, r, g, b, a = 1) => {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) blend(px, py, r, g, b, a);
    }
  };

  const fillRoundedRect = (x, y, w, h, rad, r, g, b, a = 1) => {
    const rr = Math.min(rad, w / 2, h / 2);
    const rrSq = rr * rr;
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      const cy = py < y + rr ? y + rr : py > y + h - rr ? y + h - rr : py;
      const dy = py - cy;
      const dySq = dy * dy;
      for (let px = x0; px < x1; px += 1) {
        const cx = px < x + rr ? x + rr : px > x + w - rr ? x + w - rr : px;
        const dx = px - cx;
        if (dx * dx + dySq <= rrSq) blend(px, py, r, g, b, a);
      }
    }
  };

  const strokeRoundedRect = (x, y, w, h, rad, r, g, b, a = 1) => {
    const rr = Math.min(rad, w / 2, h / 2);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      const cy = py < y + rr ? y + rr : py > y + h - rr ? y + h - rr : py;
      for (let px = x0; px < x1; px += 1) {
        const cx = px < x + rr ? x + rr : px > x + w - rr ? x + w - rr : px;
        const d = Math.hypot(px - cx, py - cy);
        const onEdge =
          (px === x0 || px === x1 - 1 || py === y0 || py === y1 - 1) && d <= rr
            ? true
            : d >= rr - 1.4 && d <= rr + 0.3;
        if (onEdge) blend(px, py, r, g, b, a);
      }
    }
  };

  const drawText = (rawText, x, y, scale, r, g, b, { gap = 1, bold = false } = {}) => {
    const txt = normalizeGlyphText(rawText);
    let cx = x;
    const step = (5 + gap) * scale;
    for (let i = 0; i < txt.length; i += 1) {
      const rows = FONT[txt[i]] || FONT[' '];
      for (let ry = 0; ry < 7; ry += 1) {
        const mask = rows[ry];
        if (!mask) continue;
        for (let rx = 0; rx < 5; rx += 1) {
          if ((mask >> (4 - rx)) & 1) {
            fillRect(cx + rx * scale, y + ry * scale, scale + (bold ? 1 : 0), scale, r, g, b, 1);
          }
        }
      }
      cx += step;
    }
    return cx - x;
  };

  const measureText = (rawText, scale, gap = 1) => {
    const txt = normalizeGlyphText(rawText);
    return txt.length ? txt.length * (5 + gap) * scale - gap * scale : 0;
  };

  // 2. Main safe-margin frosted glass panel (56px outer margin -> content strictly inside 80px safe zone)
  const px = 56;
  const py = 52;
  const pw = W - 112;
  const ph = H - 104;
  fillRoundedRect(px, py, pw, ph, 26, 12, 17, 30, 0.88);
  strokeRoundedRect(px, py, pw, ph, 26, 255, 255, 255, 0.14);

  // Top gradient accent bar
  const isOutage = meta.statusTone === 'outage';
  const isWarn = meta.statusTone === 'degraded' || meta.statusTone === 'beta';
  for (let x = px + 24; x < px + pw - 24; x += 1) {
    const t = (x - (px + 24)) / (pw - 48);
    let r; let g; let b;
    if (isOutage) { r = 255; g = (77 + t * 50) | 0; b = (109 + t * 30) | 0; }
    else if (isWarn) { r = 255; g = (209 - t * 120) | 0; b = (102 + t * 25) | 0; }
    else if (t < 0.5) {
      const k = t * 2;
      r = (0 + k * 255) | 0; g = (245 - k * 183) | 0; b = (212 - k * 85) | 0;
    } else {
      const k = (t - 0.5) * 2;
      r = 255; g = (62 + k * 147) | 0; b = (127 - k * 25) | 0;
    }
    fillRect(x, py, 1, 4, r, g, b, 0.95);
  }

  // 3. Brand header lockup (inside 80px safe zone)
  const contentX = 96;
  const contentW = W - 192;
  fillRoundedRect(contentX, 92, 46, 46, 12, 0, 245, 212, 0.16);
  strokeRoundedRect(contentX, 92, 46, 46, 12, 0, 245, 212, 0.55);
  // Inner cube mark
  fillRoundedRect(contentX + 12, 104, 22, 22, 4, 0, 245, 212, 0.9);
  fillRoundedRect(contentX + 18, 110, 10, 10, 2, 255, 62, 127, 0.95);
  drawText('SPRAY.LAND', contentX + 62, 104, 3.2, 243, 246, 255, { gap: 1.2, bold: true });
  drawText('STATUS', contentX + 278, 107, 2.3, 0, 245, 212, { gap: 1.2 });

  // Status badge pill top-right
  const pillColor = isOutage ? [255, 77, 109] : isWarn ? [255, 209, 102] : [0, 245, 212];
  const pillTextW = measureText(meta.statusLabel, 2.4, 1.1);
  const pillW = Math.max(150, pillTextW + 58);
  const pillX = contentX + contentW - pillW;
  fillRoundedRect(pillX, 95, pillW, 40, 20, pillColor[0], pillColor[1], pillColor[2], 0.16);
  strokeRoundedRect(pillX, 95, pillW, 40, 20, pillColor[0], pillColor[1], pillColor[2], 0.55);
  fillRoundedRect(pillX + 18, 109, 12, 12, 6, pillColor[0], pillColor[1], pillColor[2], 1);
  drawText(meta.statusLabel, pillX + 40, 107, 2.4, pillColor[0], pillColor[1], pillColor[2], { gap: 1.1 });

  // 4. Headline & subtitle (auto-fit scale so text never clips!)
  let headScale = 7;
  while (headScale > 3.5 && measureText(meta.headline, headScale, 1.1) > contentW) {
    headScale -= 0.5;
  }
  drawText(meta.headline, contentX, 178, headScale, 243, 246, 255, { gap: 1.1, bold: true });
  let subScale = 2.4;
  while (subScale > 1.6 && measureText(meta.subtitle, subScale, 1.1) > contentW) {
    subScale -= 0.2;
  }
  drawText(meta.subtitle, contentX, 248, subScale, 147, 161, 198, { gap: 1.1 });

  // 5. Four glass KPI cards
  const gap = 18;
  const cardW = (contentW - gap * 3) / 4;
  const cardY = 300;
  const cardH = 128;
  const colorMap = {
    accent: [0, 245, 212],
    pink: [255, 62, 127],
    gold: [255, 209, 102],
    danger: [255, 77, 109],
    text: [243, 246, 255]
  };
  for (let i = 0; i < Math.min(4, meta.kpis.length); i += 1) {
    const kpi = meta.kpis[i];
    const cx = contentX + i * (cardW + gap);
    fillRoundedRect(cx, cardY, cardW, cardH, 16, 17, 24, 42, 0.92);
    strokeRoundedRect(cx, cardY, cardW, cardH, 16, 255, 255, 255, 0.12);
    drawText(kpi.label, cx + 20, cardY + 24, 1.85, 147, 161, 198, { gap: 1.1 });
    const vc = colorMap[kpi.color] || colorMap.text;
    let vs = 5;
    while (vs > 2.4 && measureText(kpi.value, vs, 1.0) > cardW - 40) vs -= 0.4;
    drawText(kpi.value, cx + 20, cardY + 62, vs, vc[0], vc[1], vc[2], { gap: 1.0, bold: true });
  }

  // 6. Mini 45-bar uptime ribbon
  const barY = 458;
  const barH = 26;
  const rawDays = Array.isArray(snapshot?.network?.uptimeDays90) ? snapshot.network.uptimeDays90.slice(-45) : [];
  const barCount = 45;
  const barGap = 4;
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
        : [46, 56, 82];
    fillRoundedRect(contentX + i * (segW + barGap), barY, segW, barH, 3, col[0], col[1], col[2], st === 'no_data' ? 0.55 : 0.95);
  }

  // 7. Footer bar (canonical path left, UTC snapshot timestamp right)
  fillRect(contentX, 506, contentW, 1, 255, 255, 255, 0.1);
  drawText(meta.footerLeft, contentX, 524, 2.0, 0, 245, 212, { gap: 1.1 });
  const rightW = measureText(meta.footerRight, 2.0, 1.1);
  drawText(meta.footerRight, contentX + contentW - rightW, 524, 2.0, 147, 161, 198, { gap: 1.1 });

  return encodeRgbPng(W, H, rgb);
}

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
