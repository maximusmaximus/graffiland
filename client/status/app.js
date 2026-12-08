/**
 * SPRAY.LAND Public Status, 3D Models, Features, Global Stats & Archive Portal
 * Zero-dependency ES module. Hydrates from live API with automatic static-snapshot
 * fallback if the edge Worker is unreachable (outage-proof on GitHub Pages).
 */

const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: '⚡', path: '' },
  { id: 'network', label: 'Network', icon: '📡', path: 'network/' },
  { id: 'models', label: '3D Models', icon: '🧊', path: 'models/' },
  { id: 'features', label: 'Features', icon: '✨', path: 'features/' },
  { id: 'stats', label: 'Global Stats', icon: '📊', path: 'stats/' },
  { id: 'lands', label: 'Lands Archive', icon: '🌍', path: 'lands/' },
  { id: 'backups', label: 'Backups & DR', icon: '🛡️', path: 'backups/' }
];

const BOOT = window.__SPRAY_STATUS_BOOTSTRAP__ || {};
const BASE_PATH = String(BOOT.statusBasePath || '/status/').replace(/\/?$/, '/');
const API_ORIGIN = String(BOOT.apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
const PUBLIC_ORIGIN = String(BOOT.publicOrigin || 'https://spray.land').replace(/\/+$/, '');
const FALLBACK_SUPPORTED_AGENTS = [
  { name: 'Claude', url: 'https://claude.ai' },
  { name: 'Cursor', url: 'https://cursor.com' },
  { name: 'OpenClaw', url: 'https://openclaw.ai' },
  { name: 'GrokBot', url: 'https://grok.com/product/bot' },
  { name: 'Hermes Agent', url: 'https://hermes-agent.nousresearch.com' },
  { name: 'Antigravity', url: 'https://antigravity.google' },
  { name: 'ChatGPT', url: 'https://chatgpt.com' },
  { name: 'Windsurf', url: 'https://windsurf.com' },
  { name: 'Gemini CLI', url: 'https://geminicli.com' },
  { name: 'Codex CLI', url: 'https://github.com/openai/codex' },
  { name: 'Cline', url: 'https://cline.bot' },
  { name: 'VS Code Copilot', url: 'https://code.visualstudio.com/docs/agents/overview' }
];
const SUPPORTED_AGENTS =
  Array.isArray(BOOT.supportedAgents) && BOOT.supportedAgents.length > 0
    ? BOOT.supportedAgents
    : FALLBACK_SUPPORTED_AGENTS;
const MCP_CLIENTS_DIRECTORY_URL = String(
  BOOT.mcpClientsDirectoryUrl || 'https://modelcontextprotocol.io/clients'
);

const state = {
  section: detectSectionFromLocation(),
  data: BOOT.snapshot || null,
  sourceMode: 'snapshot', // 'live' | 'snapshot' | 'degraded-fallback'
  liveError: '',
  livePingMs: null,
  hoveredDay: null,
  modelQuery: '',
  modelLicense: 'all',
  featureQuery: '',
  featureCategory: 'all',
  featureStatus: 'all',
  landQuery: '',
  starterTab: 'curl',
  agentDrawerOpen: false,
  shareModal: null, // { title, text, url, section, itemLabel }
  toastTimer: null,
  toastText: ''
};

function detectSectionFromLocation() {
  const rel = window.location.pathname
    .replace(new RegExp(`^${BASE_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'), '')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  const seg = rel.split('/')[0] || '';
  const hit = SECTIONS.find((s) => s.id === seg);
  return hit ? hit.id : 'overview';
}

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '0';
  return v.toLocaleString('en-US');
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return '0 B';
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GiB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MiB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KiB`;
  return `${b} B`;
}

function fmtRelTime(iso) {
  if (!iso) return 'Not yet run';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${(diffSec / 3600).toFixed(1)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function fmtUtc(iso) {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function fnv1aShort(str) {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function showToast(msg) {
  state.toastText = msg;
  clearTimeout(state.toastTimer);
  renderOverlays();
  state.toastTimer = setTimeout(() => {
    state.toastText = '';
    renderOverlays();
  }, 2400);
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`✓ ${label}`);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(`✓ ${label}`);
  }
}

function sectionUrl(secId, queryOrHash = '') {
  const s = SECTIONS.find((x) => x.id === secId) || SECTIONS[0];
  return `${BASE_PATH}${s.path}${queryOrHash}`;
}

function canonicalShareUrl(secId, extraParams = {}) {
  const s = SECTIONS.find((x) => x.id === secId) || SECTIONS[0];
  const sig = fnv1aShort(
    `${secId}:${extraParams.source || extraParams.feature || ''}:${state.data?.generatedAt || ''}:${state.data?.overview?.overallStatus || ''}`
  );
  // Item-specific shares (model library or feature) use the dynamic OG crawler endpoint so
  // X/Discord/Slack render a bespoke 1200x630 PNG card and redirect humans straight to the anchor.
  const hasItem = Boolean(extraParams.source || extraParams.feature);
  const u = hasItem
    ? new URL(`${API_ORIGIN}/share/status/${s.id}`)
    : new URL(`${PUBLIC_ORIGIN}/status/${s.path}`);
  for (const [k, v] of Object.entries(extraParams)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  u.searchParams.set('v', sig);
  return u.toString();
}

function statusPillHtml(status, customLabel = '') {
  const st = String(status || 'operational').toLowerCase();
  const label =
    customLabel ||
    (st === 'operational'
      ? 'Operational'
      : st === 'beta'
      ? 'Beta'
      : st === 'degraded'
      ? 'Degraded'
      : st === 'outage'
      ? 'Outage'
      : st === 'healthy'
      ? 'Healthy'
      : st === 'awaiting_first_run'
      ? 'Setup Ready'
      : st === 'pending_config'
      ? 'Pending Keys'
      : st.replace(/_/g, ' '));
  return `<span class="status-pill ${esc(st)}"><span class="pulse-dot" aria-hidden="true"></span>${esc(label)}</span>`;
}

function shareBtnHtml(actionPayload, label = 'Share', small = true) {
  const dataAttr = esc(JSON.stringify(actionPayload));
  return `<button type="button" class="btn ${small ? 'btn-sm' : ''}" data-share="${dataAttr}" aria-label="${esc(label)}">↗ <span>${esc(label)}</span></button>`;
}

function buildUptimeBarsHtml(days = [], { compact = false } = {}) {
  const list = Array.isArray(days) && days.length ? days : [];
  if (!list.length) return '<p class="comp-desc">Collecting daily uptime history…</p>';
  const cutoffMobile = Math.max(0, list.length - 30);
  const segs = list
    .map((d, idx) => {
      const cls = d.status === 'no_data' ? '' : d.status;
      const hide = idx < cutoffMobile ? 'mobile-hide' : '';
      const tip =
        d.checks > 0
          ? `${d.date}: ${d.uptimePct}% uptime · avg ${d.avgLatencyMs}ms (${d.checks} probes)`
          : `${d.date}: No probe data recorded`;
      return `<button type="button" class="u-seg ${esc(cls)} ${hide}" data-day-idx="${idx}" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
    })
    .join('');
  const active = state.hoveredDay != null ? list[state.hoveredDay] : null;
  const tipRow = active
    ? `<div class="uptime-tooltip"><span><strong>${esc(active.date)}</strong> · ${
        active.checks > 0 ? `${esc(active.uptimePct)}% operational (${esc(active.checks)} probes)` : 'Before probe tracking started'
      }</span><span class="mono">${active.avgLatencyMs != null ? `avg ${esc(active.avgLatencyMs)}ms` : '—'}</span></div>`
    : '';
  return `<div class="uptime-bar-wrap">
    <div class="uptime-bars ${compact ? 'compact' : ''}" role="group" aria-label="90-day uptime history">${segs}</div>
    <div class="uptime-legend"><span><span class="hide-xs">90</span><span class="only-xs">30</span> days ago</span><span class="mono" style="color:var(--accent)">${esc(state.data?.overview?.uptime90dPct ?? 100)}% uptime</span><span>Today</span></div>
    ${tipRow}
  </div>`;
}

function buildLatencySparklineSvg(series = []) {
  const pts = (Array.isArray(series) ? series : []).filter((p) => Number.isFinite(Number(p.avgMs)));
  if (pts.length < 2) {
    return `<div class="comp-desc" style="padding:26px 0;text-align:center">Live latency sparkline populates automatically after 2+ scheduled 30-minute probes.</div>`;
  }
  const w = 640;
  const h = 150;
  const padX = 12;
  const padY = 16;
  const vals = pts.map((p) => Math.max(1, Number(p.avgMs)));
  const maxV = Math.max(50, ...vals) * 1.15;
  const minV = 0;
  const coords = pts.map((p, i) => {
    const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
    const y = h - padY - ((vals[i] - minV) / (maxV - minV)) * (h - padY * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });
  const lineD = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const areaD = `${lineD} L${coords[coords.length - 1][0]},${h - padY} L${coords[0][0]},${h - padY} Z`;
  const sorted = [...vals].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] || 0;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;

  return `
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px;font-size:12px;color:var(--muted)">
      <span>p50: <strong class="mono" style="color:var(--accent)">${p50}ms</strong></span>
      <span>p95: <strong class="mono" style="color:var(--gold)">${p95}ms</strong></span>
      <span>Samples: <strong class="mono">${pts.length}</strong></span>
    </div>
    <svg class="svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Average probe latency sparkline">
      <defs>
        <linearGradient id="latGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#00f5d4" stop-opacity="0.34" />
          <stop offset="100%" stop-color="#00f5d4" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      <line x1="${padX}" y1="${padY}" x2="${w - padX}" y2="${padY}" stroke="rgba(255,255,255,0.06)" />
      <line x1="${padX}" y1="${h / 2}" x2="${w - padX}" y2="${h / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="4 4" />
      <line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="rgba(255,255,255,0.12)" />
      <path d="${areaD}" fill="url(#latGrad)" />
      <path d="${lineD}" fill="none" stroke="#00f5d4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      <text x="${w - padX}" y="${padY + 11}" text-anchor="end" fill="#93a1c6" font-size="10" font-family="monospace">${Math.round(maxV)}ms</text>
    </svg>`;
}

function buildWeeklyGrowthSvg(series = []) {
  const rows = Array.isArray(series) ? series : [];
  if (!rows.length) {
    return `<div class="comp-desc" style="padding:26px 0;text-align:center">No weekly history rows yet.</div>`;
  }
  const w = 540;
  const h = 190;
  const padL = 32;
  const padR = 12;
  const padT = 14;
  const padB = 34;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const maxVal = Math.max(5, ...rows.flatMap((r) => [Number(r.artworks || 0), Number(r.lands || 0)]));
  const groupW = innerW / rows.length;
  const barW = Math.max(5, Math.min(16, (groupW - 8) / 2));

  const bars = rows
    .map((r, i) => {
      const gx = padL + i * groupW + groupW / 2;
      const ah = Math.max(2, (Number(r.artworks || 0) / maxVal) * innerH);
      const lh = Math.max(2, (Number(r.lands || 0) / maxVal) * innerH);
      const lbl = String(r.week || '').replace(/^\d{4}-/, '');
      return `<g>
        <rect x="${(gx - barW - 1.5).toFixed(1)}" y="${(padT + innerH - lh).toFixed(1)}" width="${barW.toFixed(1)}" height="${lh.toFixed(1)}" rx="3" fill="#00f5d4">
          <title>${esc(r.week)}: ${r.lands} lands</title>
        </rect>
        <rect x="${(gx + 1.5).toFixed(1)}" y="${(padT + innerH - ah).toFixed(1)}" width="${barW.toFixed(1)}" height="${ah.toFixed(1)}" rx="3" fill="#ff3e7f">
          <title>${esc(r.week)}: ${r.artworks} artworks</title>
        </rect>
        <text x="${gx.toFixed(1)}" y="${h - 10}" text-anchor="middle" fill="#93a1c6" font-size="9.5" font-family="monospace">${esc(lbl)}</text>
      </g>`;
    })
    .join('');

  return `<svg class="svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Weekly lands and artworks growth chart">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="rgba(255,255,255,0.06)" />
    <line x1="${padL}" y1="${padT + innerH / 2}" x2="${w - padR}" y2="${padT + innerH / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="4 4" />
    <line x1="${padL}" y1="${padT + innerH}" x2="${w - padR}" y2="${padT + innerH}" stroke="rgba(255,255,255,0.14)" />
    <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" fill="#93a1c6" font-size="9.5" font-family="monospace">${maxVal}</text>
    <text x="${padL - 5}" y="${padT + innerH}" text-anchor="end" fill="#93a1c6" font-size="9.5" font-family="monospace">0</text>
    ${bars}
  </svg>
  <div style="display:flex;gap:16px;justify-content:flex-end;font-size:12px;color:var(--muted);margin-top:4px">
    <span><span class="legend-swatch" style="background:#00f5d4"></span>New Lands</span>
    <span><span class="legend-swatch" style="background:#ff3e7f"></span>New Artworks</span>
  </div>`;
}

function buildArtworkDonutSvg(items = []) {
  const palette = ['#00f5d4', '#ff3e7f', '#ffd166'];
  const total = items.reduce((a, b) => a + Number(b.count || 0), 0);
  const r = 56;
  const cx = 74;
  const cy = 74;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const arcs = items
    .map((it, idx) => {
      const val = Number(it.count || 0);
      const frac = total > 0 ? val / total : 0;
      const len = frac * circ;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${palette[idx % palette.length]}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
      offset += len;
      return seg;
    })
    .join('');

  const legend = items
    .map((it, idx) => {
      const val = Number(it.count || 0);
      const pct = total > 0 ? Math.round((val / total) * 100) : 0;
      return `<div class="legend-item">
        <span><span class="legend-swatch" style="background:${palette[idx % palette.length]}"></span>${esc(it.label)}</span>
        <span class="mono"><strong>${fmtNum(val)}</strong> <span style="color:var(--muted)">(${pct}%)</span></span>
      </div>`;
    })
    .join('');

  return `<div class="donut-wrap">
    <svg width="148" height="148" viewBox="0 0 148 148" role="img" aria-label="Artwork format breakdown">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="18" />
      ${arcs}
      <text x="${cx}" y="${cy - 2}" text-anchor="middle" fill="#f3f6ff" font-size="20" font-weight="800" font-family="monospace">${fmtNum(total)}</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="#93a1c6" font-size="10">ACTIVE ART</text>
    </svg>
    <div class="legend-list">${legend}</div>
  </div>`;
}

function buildWorldDensityMapSvg(clusters = []) {
  const w = 720;
  const h = 300;
  const gridLines = [];
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * h;
    gridLines.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="rgba(255,255,255,0.05)" />`);
  }
  for (let lng = -150; lng <= 150; lng += 30) {
    const x = ((lng + 180) / 360) * w;
    gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="rgba(255,255,255,0.05)" />`);
  }
  // Subtle equator + prime meridian
  gridLines.push(`<line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="rgba(0,245,212,0.12)" stroke-dasharray="4 4" />`);
  gridLines.push(`<line x1="${w / 2}" y1="0" x2="${w / 2}" y2="${h}" stroke="rgba(0,245,212,0.08)" stroke-dasharray="4 4" />`);

  const maxLands = Math.max(1, ...clusters.map((c) => Number(c.lands || 1)));
  const dots = clusters
    .map((c) => {
      const x = ((Number(c.lng) + 180) / 360) * w;
      const y = ((90 - Number(c.lat)) / 180) * h;
      const ratio = Number(c.lands || 1) / maxLands;
      const r = 3.5 + ratio * 9;
      const color = Number(c.artworks || 0) > 0 ? '#00f5d4' : '#ffd166';
      return `<g>
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 2.1).toFixed(1)}" fill="${color}" opacity="0.14" />
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" stroke="#07090f" stroke-width="1">
          <title>Region ${esc(c.region)} (~${c.lat}, ${c.lng}): ${c.lands} lands, ${c.artworks} artworks</title>
        </circle>
      </g>`;
    })
    .join('');

  return `<svg class="svg-chart" viewBox="0 0 ${w} ${h}" style="border-radius:12px;background:rgba(5,7,13,0.9);border:1px solid rgba(255,255,255,0.08)" role="img" aria-label="Anonymized global Virtual Land geohash density map">
    ${gridLines.join('')}
    ${dots || `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="#93a1c6" font-size="13">Waiting for region clusters…</text>`}
  </svg>
  <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:8px;font-size:11.5px;color:var(--muted)">
    <span>Privacy-safe 3-character geohash grid (~156×156 km buckets) · ${clusters.length} active regions</span>
    <span><span class="legend-swatch" style="background:#00f5d4"></span>Built lands &nbsp; <span class="legend-swatch" style="background:#ffd166"></span>Pre-claimed</span>
  </div>`;
}

/* ==================== SECTION RENDERERS ==================== */

function renderOverview(d) {
  const ov = d.overview || {};
  const st = d.stats || {};
  const bk = d.backups || {};
  const la = d.landsArchive || {};
  const heroCls = ov.overallStatus === 'outage' ? 'is-outage' : ov.overallStatus === 'degraded' ? 'is-degraded' : '';

  return `
    <section class="hero ${heroCls}">
      <div class="hero-top">
        <div>
          ${statusPillHtml(ov.overallStatus, ov.label)}
          <h1 class="hero-title">${esc(ov.label || 'All Systems Operational')}</h1>
          <p class="hero-sub">Real-time health of the SPRAY.LAND spatial network, 8 open 3D model libraries, platform features, global creator statistics, downloadable zero-PII lands, and 3-2-1-1-0 disaster recovery backups.</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${shareBtnHtml({
            section: 'overview',
            title: `SPRAY.LAND — ${ov.label}`,
            text: `SPRAY.LAND status: ${ov.label} (${ov.uptime90dPct}% 90d uptime · ${fmtNum(st.lands)} lands · ${fmtNum(st.activeSculptures)} 3D artworks · ${fmtNum(d.models?.totalAssetsIndexed)} models)`,
            url: canonicalShareUrl('overview')
          }, 'Share Status', false)}
        </div>
      </div>
      <div class="hero-meta">
        <span>Data source: <strong style="color:${state.sourceMode === 'live' ? 'var(--accent)' : 'var(--gold)'}">${state.sourceMode === 'live' ? 'Live Edge API' : 'Static GitHub Pages Snapshot'}</strong>${state.livePingMs ? ` <span class="mono">(${state.livePingMs}ms)</span>` : ''}</span>
        <span>Updated: <span class="mono">${esc(fmtRelTime(d.generatedAt))}</span> (${esc(fmtUtc(d.generatedAt))})</span>
        <span>Chain: <span class="mono">${esc(ov.chainNetwork || 'testnet')}</span></span>
      </div>
    </section>

    <div class="kpi-grid cols-6">
      <div class="card kpi-card"><span class="kpi-label">90d Uptime</span><span class="kpi-value num" style="color:var(--accent)">${esc(ov.uptime90dPct ?? 100)}%</span><span class="kpi-sub">${ov.componentsOperational}/${ov.componentsTotal} services</span></div>
      <div class="card kpi-card"><span class="kpi-label">Virtual Lands</span><span class="kpi-value num">${fmtNum(st.lands)}</span><span class="kpi-sub"><span class="delta-up">+${fmtNum(st.deltas?.lands7d)}</span> 7d</span></div>
      <div class="card kpi-card"><span class="kpi-label">3D Artworks</span><span class="kpi-value num">${fmtNum(st.activeSculptures)}</span><span class="kpi-sub"><span class="delta-up">+${fmtNum(st.deltas?.sculptures7d)}</span> 7d</span></div>
      <div class="card kpi-card"><span class="kpi-label">Catalog Models</span><span class="kpi-value num">${fmtNum(d.models?.totalAssetsIndexed)}</span><span class="kpi-sub">${ov.modelSourcesOperational}/${ov.modelSourcesTotal} libraries</span></div>
      <div class="card kpi-card"><span class="kpi-label">Creators &amp; Agents</span><span class="kpi-value num">${fmtNum(st.users)} <span style="font-size:15px;color:var(--pink)">+${fmtNum(st.verifiedAgents)}</span></span><span class="kpi-sub">humans + AI</span></div>
      <div class="card kpi-card"><span class="kpi-label">MCP Tools</span><span class="kpi-value num">${fmtNum(st.mcpToolsCount || 60)}</span><span class="kpi-sub">4 public status</span></div>
    </div>

    <div class="card" style="margin-bottom:20px">
      <div class="card-head">
        <div>
          <h2 class="card-title">90-Day Network Uptime</h2>
          <div class="comp-desc">Hover or tap any daily bar to inspect uptime percentage &amp; probe latency.</div>
        </div>
        <a class="btn btn-sm" href="${esc(sectionUrl('network'))}" data-nav="network">Full Network →</a>
      </div>
      ${buildUptimeBarsHtml(d.network?.uptimeDays90)}
    </div>

    <div class="grid-3">
      <article class="card">
        <div class="card-head"><h3 class="card-title">🧊 3D Model Libraries</h3>${statusPillHtml(ov.modelSourcesOperational === ov.modelSourcesTotal ? 'operational' : 'degraded', `${ov.modelSourcesOperational}/${ov.modelSourcesTotal} OK`)}</div>
        <p class="comp-desc">${fmtNum(d.models?.totalAssetsIndexed)} CC0, Public Domain &amp; open 3D assets across Kenney, Quaternius, NASA, KayKit, Babylon, Khronos, Pixels Atlas &amp; XeroEmoji.</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <a class="btn btn-sm btn-accent" href="${esc(sectionUrl('models'))}" data-nav="models">Inspect Models →</a>
          ${shareBtnHtml({ section: 'models', title: 'SPRAY.LAND 3D Model Catalog Status', text: `${fmtNum(d.models?.totalAssetsIndexed)} 3D models live across 8 open libraries on SPRAY.LAND`, url: canonicalShareUrl('models') }, 'Share')}
        </div>
      </article>
      <article class="card">
        <div class="card-head"><h3 class="card-title">✨ Platform Features</h3><span class="tag mono">${d.features?.counts?.operational || 0} live · ${d.features?.counts?.beta || 0} beta</span></div>
        <p class="comp-desc">Live probe-backed matrix for all ${d.features?.counts?.total || 26} Spatial AR, Virtual Land, E2EE Chat, Passkey Web3, DAO, and MCP agentic capabilities.</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <a class="btn btn-sm btn-accent" href="${esc(sectionUrl('features'))}" data-nav="features">View Matrix →</a>
          ${shareBtnHtml({ section: 'features', title: 'SPRAY.LAND Feature Status Matrix', text: `${d.features?.counts?.total || 26} SPRAY.LAND features tracked live`, url: canonicalShareUrl('features') }, 'Share')}
        </div>
      </article>
      <article class="card">
        <div class="card-head"><h3 class="card-title">📊 Global World Stats</h3><span class="tag mono">${fmtNum(st.totalPageViews)} views</span></div>
        <p class="comp-desc">Privacy-safe global metrics: ${fmtNum(st.countries)} countries, ${fmtNum(st.totalVoxels)} voxels drawn, weekly growth curves, and anonymized world coverage map.</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <a class="btn btn-sm btn-accent" href="${esc(sectionUrl('stats'))}" data-nav="stats">Explore Stats →</a>
          ${shareBtnHtml({ section: 'stats', title: 'SPRAY.LAND Global Stats', text: `${fmtNum(st.lands)} Virtual Lands · ${fmtNum(st.activeSculptures)} 3D Artworks · ${fmtNum(st.totalPageViews)} views on SPRAY.LAND`, url: canonicalShareUrl('stats') }, 'Share')}
        </div>
      </article>
      <article class="card">
        <div class="card-head"><h3 class="card-title">🌍 Open Lands Archive</h3><span class="tag mono">Zero-PII</span></div>
        <p class="comp-desc">Download every public land in JSON, RFC 7946 GeoJSON, NDJSON &amp; voxel formats—plus offline custom GLB bundles for remixing and extending SPRAY.LAND.</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <a class="btn btn-sm btn-accent" href="${esc(sectionUrl('lands'))}" data-nav="lands">Download (${fmtNum(la.counts?.lands)}) →</a>
          ${shareBtnHtml({ section: 'lands', title: 'SPRAY.LAND Open-Data Lands Archive', text: `Download ${fmtNum(la.counts?.lands)} public 3D Virtual Lands (GeoJSON, JSON, GLBs)`, url: canonicalShareUrl('lands') }, 'Share')}
        </div>
      </article>
      <article class="card">
        <div class="card-head"><h3 class="card-title">🛡️ 3-2-1-1-0 DR Backups</h3>${statusPillHtml(bk.health)}</div>
        <p class="comp-desc">Asymmetric age-encrypted D1/KV snapshots every 6h, incremental R2 replication, immutable B2/S3 Object Lock, mirror repo, and weekly restore drills.</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <a class="btn btn-sm btn-accent" href="${esc(sectionUrl('backups'))}" data-nav="backups">DR Status →</a>
          ${shareBtnHtml({ section: 'backups', title: 'SPRAY.LAND 3-2-1-1-0 DR Backup Health', text: `RPO 1s PITR / 6h off-Cloudflare · RTO 15m · age-encrypted`, url: canonicalShareUrl('backups') }, 'Share')}
        </div>
      </article>
      <article class="card">
        <div class="card-head"><h3 class="card-title">🤖 Agentic Data Access</h3><span class="tag mono">MCP · MD · JSON</span></div>
        <p class="comp-desc">Pull live status via JSON REST, <code>Accept: text/markdown</code>, static outage-proof JSON, Atom feed, or 4 zero-auth MCP tools (<code>get_network_status</code>, etc.).</p>
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center">
          <button type="button" class="btn btn-sm btn-pink" data-open-agents="1">Open Agent Snippets</button>
          <a class="btn btn-sm" href="${esc(BASE_PATH)}index.md" target="_blank" rel="noopener">Raw .md</a>
        </div>
      </article>
    </div>`;
}

function renderNetwork(d) {
  const net = d.network || {};
  const comps = net.components || [];
  const groups = Array.from(new Set(comps.map((c) => c.group)));

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>📡 Network &amp; Infrastructure Status</h2>
        <p>Live probes across Cloudflare Edge, D1, R2, IPFS/Pinata, Durable Objects, Robinhood Chain RPC, MCP, and GitHub Pages fallback.</p>
      </div>
      ${shareBtnHtml({ section: 'network', title: 'SPRAY.LAND Network Status', text: `SPRAY.LAND network: ${d.overview?.label} (${net.uptime90dPct}% 90d uptime)`, url: canonicalShareUrl('network') }, 'Share Network')}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h3 class="card-title">90-Day Aggregate Uptime</h3><span class="mono" style="color:var(--accent);font-weight:700">${esc(net.uptime90dPct)}%</span></div>
        ${buildUptimeBarsHtml(net.uptimeDays90)}
      </div>
      <div class="card">
        <div class="card-head"><h3 class="card-title">Probe Latency (Recent 48 Runs)</h3><span class="tag mono">D1 ${esc(d.overview?.d1LatencyMs || 0)}ms</span></div>
        ${buildLatencySparklineSvg(net.latencySeries)}
      </div>
    </div>

    ${groups
      .map(
        (grp) => `
      <div class="sec-head"><div><h2>${esc(grp)}</h2></div></div>
      <div class="row-list">
        ${comps
          .filter((c) => c.group === grp)
          .map(
            (c) => `<div class="comp-row" id="comp-${esc(c.id)}">
              <div class="comp-info">
                <div class="comp-name">${esc(c.name)} <span class="tag mono">${esc(c.host)}</span></div>
                <div class="comp-desc">${esc(c.description)}</div>
              </div>
              <div class="comp-metrics">
                <span class="mono" style="font-size:12px;color:var(--muted)">${c.latencyMs ? `${c.latencyMs}ms` : '—'} · ${c.uptimePct}%</span>
                ${statusPillHtml(c.status)}
              </div>
            </div>`
          )
          .join('')}
      </div>`
      )
      .join('')}

    <div class="sec-head"><div><h2>Incident Timeline</h2><p>Automatically logged outage events and resolved advisories. Subscribe via <a href="${esc(BASE_PATH)}feed.xml">Atom RSS feed</a>.</p></div></div>
    <div class="card">
      ${
        (net.incidents || []).length
          ? `<div class="row-list">${net.incidents
              .map(
                (inc) => `<div class="comp-row">
                  <div class="comp-info">
                    <div class="comp-name">${esc(inc.title)}</div>
                    <div class="comp-desc mono">${esc(fmtUtc(inc.startedAt))}</div>
                  </div>
                  ${statusPillHtml(inc.severity === 'major' ? 'outage' : 'degraded', inc.status)}
                </div>`
              )
              .join('')}</div>`
          : `<div style="text-align:center;padding:18px 8px;color:var(--accent);font-weight:600">✓ Zero active or recent major incidents in the recorded window.</div>`
      }
    </div>`;
}

function renderModels(d) {
  const m = d.models || {};
  const pipe = m.customPipeline || {};
  const allSources = m.sources || [];
  const q = state.modelQuery.trim().toLowerCase();
  const filtered = allSources.filter((s) => {
    if (state.modelLicense === 'cc0' && !/cc0/i.test(s.license)) return false;
    if (state.modelLicense === 'pd' && !/public domain/i.test(s.license)) return false;
    if (state.modelLicense === 'other' && (/cc0/i.test(s.license) || /public domain/i.test(s.license))) return false;
    if (q && !`${s.name} ${s.id} ${s.description} ${s.license} ${s.cdnHost}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>🧊 3D Model Catalog &amp; Pipeline Health</h2>
        <p>${fmtNum(m.totalAssetsIndexed)} ready-to-place 3D models across ${allSources.length} active sources · Manifest refreshed <span class="mono">${esc(fmtUtc(m.manifestGeneratedAt))}</span>.</p>
      </div>
      ${shareBtnHtml({ section: 'models', title: 'SPRAY.LAND 3D Model Catalog Status', text: `All ${allSources.length} open 3D model libraries (${fmtNum(m.totalAssetsIndexed)} models) status on SPRAY.LAND`, url: canonicalShareUrl('models') }, 'Share Models')}
    </div>

    <div class="kpi-grid cols-4">
      <div class="card kpi-card"><span class="kpi-label">Total Catalog Assets</span><span class="kpi-value num" style="color:var(--accent)">${fmtNum(m.totalAssetsIndexed)}</span><span class="kpi-sub">${fmtNum(m.pinnedManifestAssets)} SHA-pinned GLBs</span></div>
      <div class="card kpi-card"><span class="kpi-label">Catalog Placed</span><span class="kpi-value num">${fmtNum(pipe.catalogModelsPlaced)}</span><span class="kpi-sub">Active across lands</span></div>
      <div class="card kpi-card"><span class="kpi-label">Custom GLBs Uploaded</span><span class="kpi-value num">${fmtNum(pipe.customModelsPlaced)}</span><span class="kpi-sub">${pipe.r2MediaObjects ? `${fmtNum(pipe.r2MediaObjects)} R2 objs` : 'R2 + IPFS'}</span></div>
      <div class="card kpi-card"><span class="kpi-label">Pinata 24h Errors</span><span class="kpi-value num" style="color:${pipe.pinErrors24h > 0 ? 'var(--gold)' : 'var(--accent)'}">${fmtNum(pipe.pinErrors24h)}</span><span class="kpi-sub">Draco WASM: OK</span></div>
    </div>

    <div class="toolbar">
      <div class="chip-row" role="group" aria-label="License filter">
        ${[
          ['all', `All (${allSources.length})`],
          ['cc0', 'CC0'],
          ['pd', 'Public Domain'],
          ['other', 'Open / CC-BY']
        ]
          .map(
            ([k, lbl]) =>
              `<button type="button" class="chip ${state.modelLicense === k ? 'active' : ''}" data-model-lic="${k}">${esc(lbl)}</button>`
          )
          .join('')}
      </div>
      <input type="search" class="search-input" placeholder="Filter libraries, CDN, license…" value="${esc(state.modelQuery)}" data-input="modelQuery" aria-label="Filter 3D model libraries" />
    </div>

    <div class="grid-2">
      ${filtered
        .map(
          (s) => `<article class="card" id="source-${esc(s.id)}">
            <div class="card-head">
              <div>
                <h3 class="card-title">${esc(s.name)}</h3>
                <div class="comp-desc mono" style="font-size:11.5px">${esc(s.cdnHost)} · ${s.kind === 'pinned-manifest' ? 'Immutable @SHA' : 'Live Index'}</div>
              </div>
              ${statusPillHtml(s.status)}
            </div>
            <p class="comp-desc" style="margin-bottom:12px">${esc(s.description)}</p>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
              <span class="tag mono">${fmtNum(s.count)} models</span>
              <span class="tag">${esc(s.license)}</span>
              <span class="tag mono">placed: ${fmtNum(s.placedOnLands)}</span>
              ${s.latencyMs ? `<span class="tag mono">${s.latencyMs}ms</span>` : ''}
              <a class="tag mono" href="${esc(s.repoUrl)}" target="_blank" rel="noopener">@${esc(s.commitShort)} ↗</a>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <a class="btn btn-sm" href="${esc(s.repoUrl)}" target="_blank" rel="noopener">Source Repo ↗</a>
              ${shareBtnHtml({
                section: 'models',
                title: `${s.name} on SPRAY.LAND`,
                text: `${s.name}: ${s.status} · ${fmtNum(s.count)} models (${s.license}) on SPRAY.LAND`,
                url: canonicalShareUrl('models', { source: s.id })
              }, 'Share')}
            </div>
          </article>`
        )
        .join('')}
    </div>

    <div class="card">
      <div class="card-head"><h3 class="card-title">Custom User Models &amp; Voxel Pipeline</h3>${statusPillHtml(pipe.status)}</div>
      <div class="row-list">
        <div class="comp-row"><div class="comp-info"><div class="comp-name">Draco WASM Geometry Decoders</div><div class="comp-desc">Self-hosted under <code>/draco/gltf/</code> with immutable browser caching.</div></div>${statusPillHtml(pipe.dracoWasmStatus)}</div>
        <div class="comp-row"><div class="comp-info"><div class="comp-name">4× Voxel → GLB Binary Exporter</div><div class="comp-desc">${fmtNum(pipe.voxelArtworksPlaced)} hand-drawn voxel sculptures active across lands.</div></div>${statusPillHtml(pipe.voxelExporterStatus)}</div>
        <div class="comp-row"><div class="comp-info"><div class="comp-name">IPFS Metadata &amp; Model Pinning (${esc(pipe.ipfsProvider)})</div><div class="comp-desc">${fmtNum(pipe.pinErrors24h)} errors in the last 24h · Max pinned catalog file: ${fmtBytes(m.maxPinnedBytes)}.</div></div>${statusPillHtml(pipe.pinErrors24h > 10 ? 'degraded' : 'operational')}</div>
      </div>
    </div>`;
}

function renderFeatures(d) {
  const f = d.features || {};
  const cats = f.categories || [];
  const items = f.items || [];
  const q = state.featureQuery.trim().toLowerCase();
  const filtered = items.filter((it) => {
    if (state.featureCategory !== 'all' && it.category !== state.featureCategory) return false;
    if (state.featureStatus !== 'all' && it.status !== state.featureStatus) return false;
    if (q && !`${it.name} ${it.summary} ${(it.platforms || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>✨ Platform Feature Status Matrix</h2>
        <p>${f.counts?.operational || 0} operational · ${f.counts?.beta || 0} beta · ${f.counts?.degraded || 0} degraded · ${f.counts?.outage || 0} outage — dynamically derived from live infrastructure probes.</p>
      </div>
      ${shareBtnHtml({ section: 'features', title: 'SPRAY.LAND Feature Status Matrix', text: `Explore live status for all ${f.counts?.total || 26} SPRAY.LAND spatial AR & AI agent features`, url: canonicalShareUrl('features') }, 'Share Features')}
    </div>

    <div class="toolbar">
      <div class="chip-row" role="group" aria-label="Category filter">
        <button type="button" class="chip ${state.featureCategory === 'all' ? 'active' : ''}" data-feat-cat="all">All (${items.length})</button>
        ${cats
          .map(
            (c) =>
              `<button type="button" class="chip ${state.featureCategory === c.id ? 'active' : ''}" data-feat-cat="${esc(c.id)}">${esc(c.icon)} ${esc(c.label)}</button>`
          )
          .join('')}
      </div>
      <input type="search" class="search-input" placeholder="Search features or platforms…" value="${esc(state.featureQuery)}" data-input="featureQuery" aria-label="Search features" />
    </div>

    <div class="row-list">
      ${
        filtered.length
          ? filtered
              .map(
                (it) => `<div class="comp-row" id="feature-${esc(it.id)}">
                  <div class="comp-info">
                    <div class="comp-name">${esc(it.name)}</div>
                    <div class="comp-desc">${esc(it.summary)}</div>
                    <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:7px">
                      ${(it.platforms || []).map((p) => `<span class="tag">${esc(p)}</span>`).join('')}
                    </div>
                  </div>
                  <div class="comp-metrics">
                    ${statusPillHtml(it.status)}
                    ${shareBtnHtml({
                      section: 'features',
                      title: `${it.name} — SPRAY.LAND`,
                      text: `${it.name} is currently ${it.status} on SPRAY.LAND`,
                      url: `${canonicalShareUrl('features', { feature: it.id })}#feature-${it.id}`
                    }, 'Link')}
                  </div>
                </div>`
              )
              .join('')
          : `<div class="card" style="text-align:center;color:var(--muted)">No features match your filter.</div>`
      }
    </div>`;
}

function renderStats(d) {
  const s = d.stats || {};
  const topLands = (s.topPublicLands || []).slice(0, 12);

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>📊 Global User &amp; World Statistics</h2>
        <p>Strictly privacy-safe, zero-PII aggregate metrics across SPRAY.LAND.</p>
      </div>
      ${shareBtnHtml({ section: 'stats', title: 'SPRAY.LAND Global Stats', text: `${fmtNum(s.lands)} Virtual Lands · ${fmtNum(s.activeSculptures)} 3D Artworks · ${fmtNum(s.users)} Creators · ${fmtNum(s.verifiedAgents)} AI Agents on SPRAY.LAND`, url: canonicalShareUrl('stats') }, 'Share Stats')}
    </div>

    <div class="kpi-grid cols-4">
      <div class="card kpi-card"><span class="kpi-label">Virtual Lands</span><span class="kpi-value num" style="color:var(--accent)">${fmtNum(s.lands)}</span><span class="kpi-sub">${fmtNum(s.landsWithArt)} built · <span class="delta-up">+${fmtNum(s.deltas?.lands30d)}</span> 30d</span></div>
      <div class="card kpi-card"><span class="kpi-label">Active 3D Artworks</span><span class="kpi-value num" style="color:var(--pink)">${fmtNum(s.activeSculptures)}</span><span class="kpi-sub"><span class="delta-up">+${fmtNum(s.deltas?.sculptures7d)}</span> 7d · +${fmtNum(s.deltas?.sculptures30d)} 30d</span></div>
      <div class="card kpi-card"><span class="kpi-label">Total Creators</span><span class="kpi-value num">${fmtNum(s.users)}</span><span class="kpi-sub">${fmtNum(s.publicProfiles)} public · <span class="delta-up">+${fmtNum(s.deltas?.users30d)}</span> 30d</span></div>
      <div class="card kpi-card"><span class="kpi-label">Verified AI Agents</span><span class="kpi-value num">${fmtNum(s.verifiedAgents)}</span><span class="kpi-sub">${fmtNum(s.agentStewardLands)} agent-stewarded lands</span></div>
      <div class="card kpi-card"><span class="kpi-label">Web Land Views</span><span class="kpi-value num">${fmtNum(s.totalPageViews)}</span><span class="kpi-sub">${fmtNum(s.totalInPersonViews)} verified IRL visits</span></div>
      <div class="card kpi-card"><span class="kpi-label">Countries / Regions</span><span class="kpi-value num">${fmtNum(s.countries)}</span><span class="kpi-sub">${(s.worldDensity || []).length} geohash clusters</span></div>
      <div class="card kpi-card"><span class="kpi-label">Total Voxels Drawn</span><span class="kpi-value num">${fmtNum(s.totalVoxels)}</span><span class="kpi-sub">${fmtNum(s.voxelSculptures)} voxel pieces</span></div>
      <div class="card kpi-card"><span class="kpi-label">On-Chain Mints</span><span class="kpi-value num">${fmtNum(s.onchainMints)}</span><span class="kpi-sub">${fmtNum(s.awakenedLands)} awakened lands</span></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h3 class="card-title">Weekly Creation Activity</h3><span class="tag mono">Last 12 weeks</span></div>
        ${buildWeeklyGrowthSvg(s.weeklyGrowth)}
      </div>
      <div class="card">
        <div class="card-head"><h3 class="card-title">3D Artwork Format Mix</h3><span class="tag mono">${fmtNum(s.activeSculptures)} total</span></div>
        ${buildArtworkDonutSvg(s.artworkBreakdown)}
      </div>
    </div>

    <div class="card" style="margin-bottom:20px">
      <div class="card-head"><h3 class="card-title">Global Spatial Coverage (Anonymized)</h3><span class="tag mono">Zero PII · 3-char geohash</span></div>
      ${buildWorldDensityMapSvg(s.worldDensity)}
    </div>

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">Top Public Virtual Lands</h3>
        <a class="btn btn-sm" href="${esc(sectionUrl('lands'))}" data-nav="lands">Download All →</a>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Land</th><th>Parcel ID</th><th>Artworks</th><th>Web Views</th><th>IRL</th><th>Actions</th></tr></thead>
          <tbody>
            ${topLands
              .map(
                (l) => `<tr>
                  <td><strong>${esc(l.name)}</strong> ${l.awakened ? '<span class="tag" style="color:var(--accent)">Permanent</span>' : ''}</td>
                  <td class="mono">${esc(l.parcelId)}</td>
                  <td class="mono">${fmtNum(l.sculptureCount)}</td>
                  <td class="mono">${fmtNum(l.pageViews)}</td>
                  <td class="mono">${fmtNum(l.inPersonViews)}</td>
                  <td style="white-space:nowrap">
                    <a class="btn btn-sm" href="${esc(l.viewUrl)}" target="_blank" rel="noopener">3D ↗</a>
                    <a class="btn btn-sm" href="${esc(l.exportJsonUrl)}" target="_blank" rel="noopener">JSON</a>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderLandsArchive(d) {
  const la = d.landsArchive || {};
  const dl = la.downloads || {};
  const q = state.landQuery.trim().toLowerCase();
  const rows = (la.featuredLands || []).filter(
    (l) => !q || `${l.name} ${l.parcelId} ${l.geohash}`.toLowerCase().includes(q)
  );

  const starterCode =
    state.starterTab === 'three'
      ? `// Load any public Virtual Land into Three.js\nconst land = await fetch('${API_ORIGIN}/api/public/lands/GLAND-WTW3SJQ6/export').then(r => r.json());\nconsole.log(land.name, land.volume, land.sculptures.length);`
      : state.starterTab === 'python'
      ? `# Analyze all lands via Python / DuckDB\nimport json, urllib.request\ngeo = json.loads(urllib.request.urlopen('${dl.landsGeoJson || ''}').read())\nprint(f"Loaded {len(geo['features'])} Virtual Land footprints")`
      : `# Fetch a single land as JSON, RFC 7946 GeoJSON, or LLM Markdown\ncurl -s "${API_ORIGIN}/api/public/lands/GLAND-WTW3SJQ6/export"\ncurl -s "${API_ORIGIN}/api/public/lands/GLAND-WTW3SJQ6/export?format=geojson"\ncurl -s -H "Accept: text/markdown" "${API_ORIGIN}/api/public/lands/GLAND-WTW3SJQ6/export"`;

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>🌍 Open-Data Virtual Lands Archive</h2>
        <p>Separate public, <strong>zero-PII</strong> repository for downloading, mapping, remixing, and extending SPRAY.LAND.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn btn-sm btn-accent" href="${esc(la.repositoryUrl || '#')}" target="_blank" rel="noopener">GitHub Repo ↗</a>
        ${shareBtnHtml({ section: 'lands', title: 'SPRAY.LAND Open-Data Virtual Lands Archive', text: `Download ${fmtNum(la.counts?.lands)} zero-PII 3D Virtual Lands (GeoJSON, JSON, NDJSON & offline GLBs)`, url: canonicalShareUrl('lands') }, 'Share')}
      </div>
    </div>

    <div class="grid-3">
      <div class="card"><h3 class="card-title">🗺️ GeoJSON Footprints</h3><p class="comp-desc">RFC 7946 rotated polygon footprints ready for MapLibre, Mapbox, QGIS &amp; Leaflet.</p><div style="margin-top:12px"><a class="btn btn-sm btn-accent" href="${esc(dl.landsGeoJson || '#')}" target="_blank" rel="noopener">lands.geojson ↗</a></div></div>
      <div class="card"><h3 class="card-title">📦 Compact Catalog Index</h3><p class="comp-desc">Fast lightweight JSON array of all ${fmtNum(la.counts?.lands)} lands with SHA-256 digests &amp; paths.</p><div style="margin-top:12px"><a class="btn btn-sm btn-accent" href="${esc(dl.indexJson || '#')}" target="_blank" rel="noopener">index.json ↗</a></div></div>
      <div class="card"><h3 class="card-title">🌊 Artworks Stream (NDJSON)</h3><p class="comp-desc">Newline-delimited JSON of all ${fmtNum(la.counts?.sculptures)} visible 3D artworks for DuckDB &amp; Pandas.</p><div style="margin-top:12px"><a class="btn btn-sm btn-accent" href="${esc(dl.sculpturesNdjson || '#')}" target="_blank" rel="noopener">sculptures.ndjson ↗</a></div></div>
      <div class="card"><h3 class="card-title">🧱 Offline Custom GLB Pack</h3><p class="comp-desc">Versioned GitHub Releases with full data <code>.zip</code> + custom user GLBs <code>.tar.zst</code> + SHA256SUMS.</p><div style="margin-top:12px"><a class="btn btn-sm btn-pink" href="${esc(la.latestReleaseUrl || dl.releasesUrl || '#')}" target="_blank" rel="noopener">${la.latestReleaseTag ? esc(la.latestReleaseTag) : 'View Releases'} ↗</a></div></div>
      <div class="card"><h3 class="card-title">📐 JSON Schema 2020-12</h3><p class="comp-desc">Strict machine-readable validation schema for building extensions &amp; importers.</p><div style="margin-top:12px"><a class="btn btn-sm" href="${esc(dl.schemaJson || '#')}" target="_blank" rel="noopener">land-archive.v1.schema.json ↗</a></div></div>
      <div class="card"><h3 class="card-title">📜 Attribution &amp; Privacy</h3><p class="comp-desc">Creator credits &amp; catalog licenses (CC0 / PD / CC-BY). Emails, wallets &amp; hidden items excluded.</p><div style="margin-top:12px"><a class="btn btn-sm" href="${esc(dl.attributionMd || '#')}" target="_blank" rel="noopener">ATTRIBUTION.md ↗</a></div></div>
    </div>

    <div class="card" style="margin-bottom:20px">
      <div class="card-head">
        <h3 class="card-title">Quickstart for Builders &amp; Agents</h3>
        <div class="chip-row">
          ${[['curl', 'cURL'], ['three', 'Three.js'], ['python', 'Python']].map(([k, lbl]) => `<button type="button" class="chip ${state.starterTab === k ? 'active' : ''}" data-starter-tab="${k}">${lbl}</button>`).join('')}
          <button type="button" class="btn btn-sm" data-copy="${esc(starterCode)}" data-copy-label="Snippet copied">Copy</button>
        </div>
      </div>
      <pre class="code-box"><code>${esc(starterCode)}</code></pre>
    </div>

    <div class="card">
      <div class="card-head">
        <h3 class="card-title">Download Individual Public Lands (Live API)</h3>
        <input type="search" class="search-input" placeholder="Search land name or GLAND-…" value="${esc(state.landQuery)}" data-input="landQuery" aria-label="Search public lands" />
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Parcel ID</th><th>Artworks</th><th>Views</th><th>Export</th></tr></thead>
          <tbody>
            ${rows
              .map(
                (l) => `<tr>
                  <td><strong>${esc(l.name)}</strong></td>
                  <td class="mono">${esc(l.parcelId)}</td>
                  <td class="mono">${fmtNum(l.sculptureCount)}</td>
                  <td class="mono">${fmtNum(l.pageViews)}</td>
                  <td style="white-space:nowrap;display:flex;gap:6px">
                    <a class="btn btn-sm" href="${esc(l.exportJsonUrl)}?download=1">JSON</a>
                    <a class="btn btn-sm" href="${esc(l.exportGeoJsonUrl)}" target="_blank" rel="noopener">GeoJSON</a>
                    <a class="btn btn-sm" href="${esc(l.exportJsonUrl)}?format=md" target="_blank" rel="noopener">MD</a>
                    <a class="btn btn-sm btn-accent" href="${esc(l.viewUrl)}" target="_blank" rel="noopener">3D ↗</a>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderBackups(d) {
  const bk = d.backups || {};
  const snap = bk.latestSnapshot;
  const media = bk.mediaSync;
  const drill = bk.lastRestoreDrill;

  return `
    <div class="sec-head" style="margin-top:4px">
      <div>
        <h2>🛡️ Disaster Recovery &amp; 3-2-1-1-0 Backups</h2>
        <p>Public transparency ledger — zero private vault links, zero plaintext user data, zero secrets exposed.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${statusPillHtml(bk.health)}
        ${shareBtnHtml({ section: 'backups', title: 'SPRAY.LAND 3-2-1-1-0 Disaster Recovery', text: `SPRAY.LAND DR: ${bk.health} · RPO 1s PITR / 6h off-Cloudflare · RTO 15m`, url: canonicalShareUrl('backups') }, 'Share')}
      </div>
    </div>

    <div class="rule-strip">
      <div class="rule-tile"><div class="rule-digit mono">3</div><div class="rule-label">Copies</div><div class="rule-sub">Prod + Vault + B2/S3</div></div>
      <div class="rule-tile"><div class="rule-digit mono">2</div><div class="rule-label">Providers</div><div class="rule-sub">Cloudflare + GitHub</div></div>
      <div class="rule-tile"><div class="rule-digit mono">1</div><div class="rule-label">Off-Provider</div><div class="rule-sub">Outside Cloudflare</div></div>
      <div class="rule-tile"><div class="rule-digit mono">1</div><div class="rule-label">Immutable</div><div class="rule-sub">Object Lock + age X25519</div></div>
      <div class="rule-tile"><div class="rule-digit mono">0</div><div class="rule-label">Untested</div><div class="rule-sub">Weekly restore drill</div></div>
    </div>

    <div class="kpi-grid cols-4">
      <div class="card kpi-card"><span class="kpi-label">RPO (Cloudflare PITR)</span><span class="kpi-value num" style="color:var(--accent)">${esc(bk.targets?.rpoCloudflareSeconds ?? 1)}s</span><span class="kpi-sub">D1 Time Travel (30d)</span></div>
      <div class="card kpi-card"><span class="kpi-label">RPO (Off-Cloudflare)</span><span class="kpi-value num">${esc(bk.targets?.rpoOffCloudflareHours ?? 6)}h</span><span class="kpi-sub">Encrypted snapshot cadence</span></div>
      <div class="card kpi-card"><span class="kpi-label">Target RTO</span><span class="kpi-value num">${esc(bk.targets?.rtoMinutes ?? 15)}m</span><span class="kpi-sub">One-command failover CLI</span></div>
      <div class="card kpi-card"><span class="kpi-label">Last Backup Age</span><span class="kpi-value num">${bk.backupAgeHours != null ? `${bk.backupAgeHours}h` : 'Ready'}</span><span class="kpi-sub">${esc(fmtRelTime(bk.lastBackupAt))}</span></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h3 class="card-title">Latest Encrypted D1 + KV Snapshot</h3><span class="tag mono">age X25519</span></div>
        ${
          snap
            ? `<div class="row-list">
                <div class="comp-row"><span>Snapshot ID</span><span class="mono">${esc(snap.snapshotId)}</span></div>
                <div class="comp-row"><span>Captured</span><span class="mono">${esc(fmtUtc(snap.capturedAt))}</span></div>
                <div class="comp-row"><span>Raw SQL / Ciphertext</span><span class="mono">${fmtBytes(snap.d1RawSqlBytes)} → ${fmtBytes(snap.ciphertextBytes)}</span></div>
                <div class="comp-row"><span>Tables / Rows / KV / CIDs</span><span class="mono">${snap.tableCount} / ${fmtNum(snap.totalRows)} / ${snap.kvKeyCount} / ${fmtNum(snap.ipfsCidCount)}</span></div>
                <div class="comp-row"><span>Ciphertext SHA-256</span><span class="mono">${esc(snap.ciphertextSha256Short)}…</span></div>
              </div>`
            : `<p class="comp-desc">Workflow installed and waiting for your first scheduled or manual run once <code>AGE_PUBLIC_KEY</code> is added. CI holds <strong>ONLY</strong> the public key and can never decrypt backups.</p>`
        }
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">Weekly Automated Restore Drill</h3>${drill ? statusPillHtml(drill.passed ? 'pass' : 'fail', drill.passed ? 'PASS' : 'FAIL') : statusPillHtml('awaiting_first_run')}</div>
        ${
          drill
            ? `<div class="row-list">
                <div class="comp-row"><span>Verified At</span><span class="mono">${esc(fmtUtc(drill.checkedAt))}</span></div>
                <div class="comp-row"><span>SQLite Integrity</span><span class="mono" style="color:var(--accent)">${esc(drill.integrityCheck)}</span></div>
                <div class="comp-row"><span>Mode</span><span class="mono">${esc(drill.mode)}</span></div>
                <div class="comp-row"><span>Tables / Rows Verified</span><span class="mono">${drill.checkedTables} / ${fmtNum(drill.totalActualRows)}</span></div>
              </div>`
            : `<p class="comp-desc">Runs every Sunday 08:00 UTC to verify backup freshness SLA, ciphertext SHA-256, <code>PRAGMA integrity_check</code>, and exact table row-count parity in ephemeral tmpfs.</p>`
        }
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h3 class="card-title">R2 Media Incremental Replication</h3><span class="tag mono">30d soft-delete guard</span></div>
        ${
          media
            ? `<div class="row-list">
                <div class="comp-row"><span>Synced At</span><span class="mono">${esc(fmtUtc(media.syncedAt))}</span></div>
                <div class="comp-row"><span>Objects / Volume</span><span class="mono">${fmtNum(media.objectCount)} objs · ${fmtBytes(media.totalBytes)}</span></div>
                <div class="comp-row"><span>Secondary R2 (graffiland-media-dr)</span>${statusPillHtml(media.secondaryR2Status)}</div>
                <div class="comp-row"><span>Off-Cloudflare B2 / S3</span>${statusPillHtml(media.offCloudflareStatus)}</div>
              </div>`
            : `<p class="comp-desc">Replicates <code>graffiland-media</code> every 6h via <code>rclone sync --backup-dir deleted/&lt;date&gt;</code> to secondary R2 (<code>graffiland-media-dr</code>) and off-Cloudflare B2/S3.</p>`
        }
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">Failover Mirror &amp; Runbook</h3><span class="tag mono">GFS Retention</span></div>
        <p class="comp-desc" style="margin-bottom:12px">Retention: <strong>6-hourly</strong> (7d) · <strong>Daily</strong> (30d) · <strong>Weekly</strong> (12w) · <strong>Monthly</strong> (12m) · always-keep safety floor ≥ 1.</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <a class="btn btn-sm btn-accent" href="${esc(bk.mirrorRepositoryUrl || '#')}" target="_blank" rel="noopener">Failover Mirror Repo ↗</a>
          <a class="btn btn-sm" href="${esc(bk.mirrorStatusUrl || '#')}" target="_blank" rel="noopener">Independent Mirror Status ↗</a>
          <a class="btn btn-sm" href="${esc(bk.runbookUrl || '#')}" target="_blank" rel="noopener">DISASTER_RECOVERY.md ↗</a>
        </div>
      </div>
    </div>`;
}

/* ==================== SHELL & OVERLAYS ==================== */

function renderApp() {
  const root = document.getElementById('status-app');
  if (!root || !state.data) return;

  const d = state.data;
  const notice =
    state.sourceMode === 'degraded-fallback'
      ? `<div class="notice-banner outage" role="status">
          <span>⚠️ <strong>Live Edge API unreachable</strong> (${esc(state.liveError || 'network error')}) — displaying last verified static GitHub Pages snapshot from <span class="mono">${esc(fmtUtc(d.generatedAt))}</span>.</span>
          <a class="btn btn-sm" href="${esc(d.backups?.mirrorStatusUrl || '#')}" target="_blank" rel="noopener">Mirror Status ↗</a>
        </div>`
      : '';

  let bodyHtml = '';
  if (state.section === 'network') bodyHtml = renderNetwork(d);
  else if (state.section === 'models') bodyHtml = renderModels(d);
  else if (state.section === 'features') bodyHtml = renderFeatures(d);
  else if (state.section === 'stats') bodyHtml = renderStats(d);
  else if (state.section === 'lands') bodyHtml = renderLandsArchive(d);
  else if (state.section === 'backups') bodyHtml = renderBackups(d);
  else bodyHtml = renderOverview(d);

  root.innerHTML = `${notice}${bodyHtml}`;

  // Update active nav pills
  document.querySelectorAll('[data-nav]').forEach((el) => {
    const isAct = el.getAttribute('data-nav') === state.section;
    if (el.classList.contains('nav-pill')) {
      if (isAct) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    }
  });
}

function renderOverlays() {
  let host = document.getElementById('status-overlays');
  if (!host) {
    host = document.createElement('div');
    host.id = 'status-overlays';
    document.body.appendChild(host);
  }
  const d = state.data || {};
  const mcpCurl = `curl -s -X POST "${API_ORIGIN}/api/mcp" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_network_status","arguments":{}}}'`;
  const mdCurl = `curl -s -H "Accept: text/markdown" "${PUBLIC_ORIGIN}/status/"`;
  const badgeMd = `[![SPRAY.LAND Status](${PUBLIC_ORIGIN}/status/badge.svg)](${PUBLIC_ORIGIN}/status/)`;

  let html = '';
  if (state.agentDrawerOpen) {
    html += `<div class="backdrop is-drawer" data-close-overlay="1" role="dialog" aria-modal="true" aria-label="Agentic data access">
      <aside class="drawer-panel" data-stop="1">
        <div class="card-head">
          <h2 class="card-title">🤖 For AI Agents &amp; Automation</h2>
          <button type="button" class="btn btn-sm" data-close-overlay="1" aria-label="Close">✕</button>
        </div>
        <p class="comp-desc">All endpoints below are <strong>zero-auth</strong>, <strong>zero-PII</strong>, CORS-enabled (<code>*</code>), and match SPRAY.LAND's primary discovery stack (RFC 8288 <code>Link</code>, Content-Signal, RFC 9421 Web Bot Auth).</p>

        <div class="agent-clients-block" aria-label="Compatible AI agents and MCP clients">
          <div class="agent-clients-label">Works with</div>
          <div class="agent-client-grid">
            ${SUPPORTED_AGENTS.map(
              (agent) =>
                `<a class="agent-client-chip" href="${esc(agent.url)}" target="_blank" rel="noopener noreferrer">${esc(agent.name)} <span aria-hidden="true">↗</span></a>`
            ).join('')}
            <a class="agent-client-chip is-directory" href="${esc(MCP_CLIENTS_DIRECTORY_URL)}" target="_blank" rel="noopener noreferrer">Other MCP clients <span aria-hidden="true">↗</span></a>
          </div>
        </div>

        <div class="sec-head"><div><h2 style="font-size:14px">1. Live JSON &amp; Outage-Proof Fallback</h2></div></div>
        <div class="row-list">
          <div class="comp-row"><span class="mono" style="font-size:11.5px">/api/public/status</span><button type="button" class="btn btn-sm" data-copy="${esc(`${API_ORIGIN}/api/public/status`)}" data-copy-label="API URL copied">Copy</button></div>
          <div class="comp-row"><span class="mono" style="font-size:11.5px">/status/data/status.json</span><button type="button" class="btn btn-sm" data-copy="${esc(`${PUBLIC_ORIGIN}/status/data/status.json`)}" data-copy-label="Fallback URL copied">Copy</button></div>
          <div class="comp-row"><span class="mono" style="font-size:11.5px">/status/feed.xml (Atom)</span><a class="btn btn-sm" href="${esc(BASE_PATH)}feed.xml" target="_blank" rel="noopener">Open</a></div>
        </div>

        <div class="sec-head"><div><h2 style="font-size:14px">2. Markdown Negotiation (<code>X-Markdown-Tokens</code>)</h2></div><button type="button" class="btn btn-sm" data-copy="${esc(mdCurl)}" data-copy-label="cURL copied">Copy</button></div>
        <pre class="code-box"><code>${esc(mdCurl)}</code></pre>

        <div class="sec-head"><div><h2 style="font-size:14px">3. Zero-Auth MCP Tools (JSON-RPC 2.0)</h2></div><button type="button" class="btn btn-sm" data-copy="${esc(mcpCurl)}" data-copy-label="MCP cURL copied">Copy</button></div>
        <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px">
          ${['get_network_status', 'get_model_catalog_status', 'get_feature_status', 'get_global_stats'].map((t) => `<span class="tag mono">${t}</span>`).join('')}
        </div>
        <pre class="code-box"><code>${esc(mcpCurl)}</code></pre>

        <div class="sec-head"><div><h2 style="font-size:14px">4. Discovery Manifests &amp; Skill</h2></div></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          <a class="btn btn-sm" href="${esc(PUBLIC_ORIGIN)}/llms.txt" target="_blank" rel="noopener">llms.txt ↗</a>
          <a class="btn btn-sm" href="${esc(PUBLIC_ORIGIN)}/openapi.json" target="_blank" rel="noopener">openapi.json ↗</a>
          <a class="btn btn-sm" href="${esc(PUBLIC_ORIGIN)}/.well-known/mcp/server-card.json" target="_blank" rel="noopener">MCP Card ↗</a>
          <a class="btn btn-sm" href="${esc(PUBLIC_ORIGIN)}/.well-known/agent-skills/sprayland-status-and-archive/SKILL.md" target="_blank" rel="noopener">SKILL.md ↗</a>
        </div>

        <div class="sec-head"><div><h2 style="font-size:14px">5. README Status Badge</h2></div><button type="button" class="btn btn-sm" data-copy="${esc(badgeMd)}" data-copy-label="Badge Markdown copied">Copy</button></div>
        <div style="margin:6px 0"><img src="${esc(BASE_PATH)}badge.svg" alt="SPRAY.LAND Status Badge" height="22" /></div>
        <pre class="code-box"><code>${esc(badgeMd)}</code></pre>
      </aside>
    </div>`;
  }

  if (state.shareModal) {
    const sm = state.shareModal;
    const xUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(sm.text)}&url=${encodeURIComponent(sm.url)}`;
    const hasNative = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    const secBadge = `[![${sm.title}](${PUBLIC_ORIGIN}/status/badge.svg)](${sm.url})`;
    html += `<div class="backdrop" data-close-overlay="1" role="dialog" aria-modal="true" aria-label="Share status card">
      <div class="modal-panel" data-stop="1">
        <div class="card-head">
          <h3 class="card-title">↗ Share ${esc(sm.title)}</h3>
          <button type="button" class="btn btn-sm" data-close-overlay="1" aria-label="Close">✕</button>
        </div>
        <p class="comp-desc">Includes a cache-busted <code>1200×630</code> PNG Open Graph banner for X, Discord, Slack, Telegram &amp; iMessage.</p>
        <input type="text" class="share-url-box" readonly value="${esc(sm.url)}" onclick="this.select()" aria-label="Shareable URL" />
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <button type="button" class="btn btn-accent" data-copy="${esc(sm.url)}" data-copy-label="Share link copied">Copy Link</button>
          <a class="btn" href="${esc(xUrl)}" target="_blank" rel="noopener">Share on X ↗</a>
          ${hasNative ? `<button type="button" class="btn" data-native-share="1">System Share</button>` : ''}
          <button type="button" class="btn" data-copy="${esc(secBadge)}" data-copy-label="Badge Markdown copied">Copy MD Badge</button>
        </div>
        <div style="margin-top:12px;font-size:11.5px;color:var(--muted)">Snapshot digest timestamp: <span class="mono">${esc(fmtUtc(d.generatedAt))}</span></div>
      </div>
    </div>`;
  }

  if (state.toastText) {
    html += `<div class="toast" role="status" aria-live="polite">${esc(state.toastText)}</div>`;
  }
  host.innerHTML = html;
}

/* ==================== NAVIGATION & EVENTS ==================== */

function navigateTo(secId, push = true) {
  const valid = SECTIONS.find((s) => s.id === secId) ? secId : 'overview';
  state.section = valid;
  state.hoveredDay = null;
  if (push && window.history?.pushState) {
    window.history.pushState({ section: valid }, '', sectionUrl(valid));
  }
  const meta = SECTIONS.find((s) => s.id === valid);
  document.title = valid === 'overview' ? 'SPRAY.LAND Status' : `SPRAY.LAND Status — ${meta?.label || valid}`;
  renderApp();
  window.scrollTo({ top: 0, behavior: 'auto' });
}

document.addEventListener('click', (e) => {
  const target = e.target.closest('button, a, [data-close-overlay]');
  if (!target) return;

  if (target.hasAttribute('data-stop')) return;
  if (target.hasAttribute('data-close-overlay') && (e.target === target || target.tagName === 'BUTTON')) {
    state.agentDrawerOpen = false;
    state.shareModal = null;
    renderOverlays();
    return;
  }

  const navSec = target.getAttribute('data-nav');
  if (navSec && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    navigateTo(navSec, true);
    return;
  }

  if (target.hasAttribute('data-open-agents')) {
    state.agentDrawerOpen = true;
    renderOverlays();
    return;
  }

  const copyPayload = target.getAttribute('data-copy');
  if (copyPayload !== null) {
    copyText(copyPayload, target.getAttribute('data-copy-label') || 'Copied');
    return;
  }

  const shareRaw = target.getAttribute('data-share');
  if (shareRaw) {
    try {
      state.shareModal = JSON.parse(shareRaw);
      renderOverlays();
    } catch {}
    return;
  }

  if (target.hasAttribute('data-native-share') && state.shareModal && navigator.share) {
    navigator
      .share({
        title: state.shareModal.title,
        text: state.shareModal.text,
        url: state.shareModal.url
      })
      .catch(() => {});
    return;
  }

  const dayIdx = target.getAttribute('data-day-idx');
  if (dayIdx !== null) {
    state.hoveredDay = Number(dayIdx);
    renderApp();
    return;
  }

  const lic = target.getAttribute('data-model-lic');
  if (lic) {
    state.modelLicense = lic;
    renderApp();
    return;
  }

  const fc = target.getAttribute('data-feat-cat');
  if (fc) {
    state.featureCategory = fc;
    renderApp();
    return;
  }

  const st = target.getAttribute('data-starter-tab');
  if (st) {
    state.starterTab = st;
    renderApp();
  }
});

document.addEventListener('mouseover', (e) => {
  const seg = e.target.closest?.('[data-day-idx]');
  if (!seg) return;
  const idx = Number(seg.getAttribute('data-day-idx'));
  if (Number.isFinite(idx) && state.hoveredDay !== idx) {
    state.hoveredDay = idx;
    const tipHost = seg.closest('.uptime-bar-wrap');
    const days = state.data?.network?.uptimeDays90 || [];
    const active = days[idx];
    if (tipHost && active) {
      let box = tipHost.querySelector('.uptime-tooltip');
      if (!box) {
        box = document.createElement('div');
        box.className = 'uptime-tooltip';
        tipHost.appendChild(box);
      }
      box.innerHTML = `<span><strong>${esc(active.date)}</strong> · ${
        active.checks > 0
          ? `${esc(active.uptimePct)}% operational (${esc(active.checks)} probes)`
          : 'Before probe tracking started'
      }</span><span class="mono">${active.avgLatencyMs != null ? `avg ${esc(active.avgLatencyMs)}ms` : '—'}</span>`;
    }
  }
});

document.addEventListener('input', (e) => {
  const key = e.target?.getAttribute?.('data-input');
  if (!key) return;
  const caret = e.target.selectionStart;
  state[key] = e.target.value;
  renderApp();
  const next = document.querySelector(`[data-input="${key}"]`);
  if (next) {
    next.focus();
    if (typeof caret === 'number') next.setSelectionRange(caret, caret);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (state.agentDrawerOpen || state.shareModal)) {
    state.agentDrawerOpen = false;
    state.shareModal = null;
    renderOverlays();
  }
});

window.addEventListener('popstate', () => {
  navigateTo(detectSectionFromLocation(), false);
});

/* ==================== LIVE HYDRATION ==================== */

async function hydrateLiveStatus() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  const started = performance.now();
  try {
    const res = await fetch(`${API_ORIGIN}/api/public/status`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const live = await res.json();
    if (!live?.overview) throw new Error('Invalid status payload');
    state.data = live;
    state.sourceMode = 'live';
    state.livePingMs = Math.max(1, Math.round(performance.now() - started));
    state.liveError = '';
    renderApp();
  } catch (err) {
    // Fallback to static snapshot JSON bundled on GitHub Pages
    try {
      if (!state.data) {
        const fb = await fetch(`${BASE_PATH}data/status.json`);
        if (fb.ok) state.data = await fb.json();
      }
    } catch {}
    state.sourceMode = 'degraded-fallback';
    state.liveError = err?.name === 'AbortError' ? 'timeout (5.5s)' : String(err?.message || 'unreachable');
    renderApp();
  } finally {
    clearTimeout(timer);
  }
}

renderApp();
hydrateLiveStatus();
setInterval(hydrateLiveStatus, 60000);
