// @ts-check
/**
 * Zero-dependency 1200×630 PNG Open Graph card renderer and metadata builder for shared
 * `?u=<username>&agent=<agentKey>` AI Agent Feature Rating links.
 *
 * Reuses the official pre-rasterized SPRAY.LAND lockup, Audiowide font atlases, and
 * CompressionStream-based RGB PNG encoder exported from `shared/statusOgRenderer.mjs`.
 * Keeps all primary typography and chrome above `y = 532` (X.com bottom pill safe-zone).
 */
import { buildAgentRatingOgImageUrl } from './agentFeatureCatalog.mjs';
import { buildPublicAgentRatingUrl, normalizeUsername } from './profileRules.mjs';
import {
  STATUS_OG_HEIGHT,
  STATUS_OG_WIDTH,
  encodeRgbPng,
  getDecodedBrandAssets,
  sanitizeAtlasText
} from './statusOgRenderer.mjs';

export const AGENT_OG_RENDER_VERSION = 'v1';

/**
 * Validates that a candidate agent key is a safe public key (never a raw `GLP-...` pairing code).
 * @param {string} raw
 * @returns {boolean}
 */
export function isValidPublicAgentKey(raw) {
  const s = String(raw || '').trim();
  return Boolean(s && !/^glp-/i.test(s) && /^[a-z0-9_-]{4,48}$/i.test(s));
}

/**
 * Builds crawler-readable Open Graph / Twitter Card metadata for a public profile's scored agent.
 * Expects `agent` loaded from an unauthenticated `getPublicProfile` call (already anonymized if
 * `showAgentNames` is OFF and absent when the profile is private).
 *
 * @param {{
 *   username: string,
 *   agent: Record<string, any>,
 *   publicUrl?: string,
 *   apiOrigin?: string
 * }} params
 */
export function buildAgentRatingOgMetadata({
  username,
  agent,
  publicUrl = 'https://spray.land',
  apiOrigin = 'https://api.spray.land'
}) {
  const handle = normalizeUsername(username);
  const agentKey = String(agent?.agentKey || '').trim();
  if (!handle || !isValidPublicAgentKey(agentKey)) return null;

  const rating = agent?.rating || {};
  const score = Math.max(0, Math.min(100, Math.round(Number(rating.score || 0))));
  const completedCount = Math.max(0, Math.floor(Number(rating.completedCount || 0)));
  const totalFeatures = Math.max(0, Math.floor(Number(rating.totalFeatures || 0)));
  const totalCalls = Math.max(0, Math.floor(Number(rating.totalCalls || 0)));
  const displayName = String(agent?.displayName || 'AI Agent').trim().slice(0, 64) || 'AI Agent';

  const pub = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const api = String(apiOrigin || pub).replace(/\/+$/, '');
  const targetAppUrl = buildPublicAgentRatingUrl({ origin: pub, pathname: '/', username: handle, agentKey });
  const baseImageUrl = buildAgentRatingOgImageUrl({ apiOrigin: api, username: handle, agentKey });
  const sig = `${AGENT_OG_RENDER_VERSION}-${score}-${completedCount}-${totalFeatures}-${encodeURIComponent(displayName.slice(0, 20))}`;
  const ogImageUrl = `${baseImageUrl}?v=${sig}`;
  const callsNote = totalCalls > 0 ? ` across ${totalCalls.toLocaleString('en-US')} tool calls` : '';
  const ogTitle = `${displayName} · ${score}/100 AI Agent Rating (@${handle}) — SPRAY.LAND`;
  const ogDescription = `${displayName} has completed ${completedCount}/${totalFeatures} live SPRAY.LAND MCP features${callsNote}. Auto-weighted out of 100 as new features ship.`;

  return {
    ogTitle,
    ogDescription,
    ogImageUrl,
    ogImageMime: 'image/png',
    ogImageAlt: `${displayName} AI Agent Feature Rating card: ${score} out of 100 (${completedCount} of ${totalFeatures} MCP features completed) on @${handle}.`,
    targetAppUrl,
    sharePageUrl: targetAppUrl,
    modifiedTime: String(agent?.lastActiveAt || '')
  };
}

/**
 * Renders a branded 1200×630 RGB PNG score banner for a public AI agent rating.
 * @param {{ username: string, agent: Record<string, any> }} params
 * @returns {Promise<Uint8Array>}
 */
export async function renderAgentRatingOgPng({ username, agent }) {
  const W = STATUS_OG_WIDTH;
  const H = STATUS_OG_HEIGHT;
  const assets = await getDecodedBrandAssets();
  const rgb = new Uint8Array(W * H * 3);

  const handle = normalizeUsername(username) || 'creator';
  const displayName = String(agent?.displayName || 'AI Agent').trim() || 'AI Agent';
  const rating = agent?.rating || {};
  const score = Math.max(0, Math.min(100, Math.round(Number(rating.score || 0))));
  const completedCount = Math.max(0, Math.floor(Number(rating.completedCount || 0)));
  const totalFeatures = Math.max(0, Math.floor(Number(rating.totalFeatures || 0)));
  const totalCalls = Math.max(0, Math.floor(Number(rating.totalCalls || 0)));
  const unusedCount = Math.max(0, totalFeatures - completedCount);
  const status = String(agent?.status || '').toLowerCase();
  const statusBadge =
    status === 'connected'
      ? { label: 'LIVE AGENT', r: 0, g: 245, b: 212 }
      : status === 'autonomous'
      ? { label: 'AUTONOMOUS', r: 56, g: 189, b: 248 }
      : { label: 'PAST AGENT', r: 168, g: 184, b: 204 };

  /** @param {number} ix @param {number} iy @param {number} r @param {number} g @param {number} b @param {number} [a] */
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

  // Deep cyber background gradient + radial ambient glows + subtle grid lines
  for (let y = 0; y < H; y += 1) {
    const ty = y / (H - 1);
    const gridY = y % 48 === 0;
    for (let x = 0; x < W; x += 1) {
      const tx = x / (W - 1);
      let r = 6 + tx * 8 + ty * 4;
      let g = 13 + tx * 11 + ty * 9;
      let b = 26 + tx * 22 + ty * 16;

      // Top-left teal ambient glow
      const d1 = Math.hypot((x - 190) / 420, (y - 120) / 310);
      if (d1 < 1) {
        const k = (1 - d1) * (1 - d1) * 0.24;
        r += (0 - r) * k;
        g += (245 - g) * k;
        b += (212 - b) * k;
      }
      // Top-right violet ambient glow
      const d2 = Math.hypot((x - 1010) / 420, (y - 170) / 320);
      if (d2 < 1) {
        const k = (1 - d2) * (1 - d2) * 0.26;
        r += (167 - r) * k;
        g += (139 - g) * k;
        b += (250 - b) * k;
      }
      // Bottom-center sky glow
      const d3 = Math.hypot((x - 600) / 520, (y - 540) / 240);
      if (d3 < 1) {
        const k = (1 - d3) * (1 - d3) * 0.14;
        r += (56 - r) * k;
        g += (189 - g) * k;
        b += (248 - b) * k;
      }
      if (gridY || x % 48 === 0) {
        r += 7;
        g += 13;
        b += 20;
      }
      const idx = (y * W + x) * 3;
      rgb[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgb[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgb[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }

  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {number} radius @param {number} r @param {number} g @param {number} b @param {number} [a] */
  const fillRoundedRect = (x, y, w, h, radius, r, g, b, a = 1) => {
    if (w <= 0 || h <= 0 || a <= 0) return;
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const cx = x + w / 2;
    const cy = y + h / 2;
    const bx = w / 2 - rad;
    const by = h / 2 - rad;
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(W - 1, Math.ceil(x + w + 1));
    const y1 = Math.min(H - 1, Math.ceil(y + h + 1));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = Math.max(qy, 0);
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.hypot(Math.max(qx, 0), my) + Math.min(Math.max(qx, qy), 0) - rad;
        if (d < 0.75) {
          const cov = d <= -0.75 ? 1 : (0.75 - d) / 1.5;
          blend(px, py, r, g, b, a * cov);
        }
      }
    }
  };

  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {number} radius @param {number} thickness @param {number} r @param {number} g @param {number} b @param {number} [a] */
  const strokeRoundedRect = (x, y, w, h, radius, thickness, r, g, b, a = 1) => {
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const cx = x + w / 2;
    const cy = y + h / 2;
    const bx = w / 2 - rad;
    const by = h / 2 - rad;
    const halfT = thickness / 2;
    const x0 = Math.max(0, Math.floor(x - thickness));
    const y0 = Math.max(0, Math.floor(y - thickness));
    const x1 = Math.min(W - 1, Math.ceil(x + w + thickness));
    const y1 = Math.min(H - 1, Math.ceil(y + h + thickness));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = Math.max(qy, 0);
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.abs(Math.hypot(Math.max(qx, 0), my) + Math.min(Math.max(qx, qy), 0) - rad) - halfT;
        if (d < 0.75) {
          const cov = d <= -0.75 ? 1 : (0.75 - d) / 1.5;
          blend(px, py, r, g, b, a * cov);
        }
      }
    }
  };

  /** @param {{ width: number, height: number, rgba: Uint8Array }} sprite @param {number} dx @param {number} dy @param {number} dw @param {number} dh */
  const drawSprite = (sprite, dx, dy, dw, dh) => {
    const { width: sw, height: sh, rgba: src } = sprite;
    const x0 = Math.max(0, Math.floor(dx));
    const y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(W - 1, Math.ceil(dx + dw));
    const y1 = Math.min(H - 1, Math.ceil(dy + dh));
    for (let py = y0; py <= y1; py += 1) {
      const v = Math.max(0, Math.min(sh - 1, ((py + 0.5 - dy) / dh) * sh - 0.5));
      const sy0 = Math.floor(v);
      const sy1 = Math.min(sh - 1, sy0 + 1);
      const ty = v - sy0;
      for (let px = x0; px <= x1; px += 1) {
        const u = Math.max(0, Math.min(sw - 1, ((px + 0.5 - dx) / dw) * sw - 0.5));
        const sx0 = Math.floor(u);
        const sx1 = Math.min(sw - 1, sx0 + 1);
        const tx = u - sx0;
        const i00 = (sy0 * sw + sx0) * 4;
        const i10 = (sy0 * sw + sx1) * 4;
        const i01 = (sy1 * sw + sx0) * 4;
        const i11 = (sy1 * sw + sx1) * 4;
        const a00 = src[i00 + 3] * (1 - tx) * (1 - ty);
        const a10 = src[i10 + 3] * tx * (1 - ty);
        const a01 = src[i01 + 3] * (1 - tx) * ty;
        const a11 = src[i11 + 3] * tx * ty;
        const aSum = a00 + a10 + a01 + a11;
        if (aSum <= 1) continue;
        blend(
          px,
          py,
          (src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) / aSum,
          (src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) / aSum,
          (src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) / aSum,
          aSum / 255
        );
      }
    }
  };

  /** @param {number} fontSize */
  const pickFont = (fontSize) => (fontSize >= 34 ? assets.titleFont : assets.metaFont);

  /** @param {string} rawText @param {number} fontSize @param {number} [letterSpacing] */
  const measureText = (rawText, fontSize, letterSpacing = 0) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    const scale = fontSize / font.size;
    let total = 0;
    for (let i = 0; i < clean.length; i += 1) {
      const g = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!g) continue;
      total += g[6] * scale + (i < clean.length - 1 ? letterSpacing : 0);
    }
    return total;
  };

  /** @param {string} rawText @param {number} fontSize @param {number} maxWidth @param {number} [letterSpacing] */
  const fitText = (rawText, fontSize, maxWidth, letterSpacing = 0) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean || measureText(clean, fontSize, letterSpacing) <= maxWidth) return clean;
    const ell = font.glyphs['…'] ? '…' : '...';
    let lo = 1;
    let hi = clean.length;
    let best = ell;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cand = `${clean.slice(0, mid).trimEnd()}${ell}`;
      if (measureText(cand, fontSize, letterSpacing) <= maxWidth) {
        best = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  };

  /** @param {string} rawText @param {number} x @param {number} yTop @param {number} fontSize @param {number} r @param {number} g @param {number} b @param {number} [alpha] @param {number} [letterSpacing] */
  const drawText = (rawText, x, yTop, fontSize, r, g, b, alpha = 1, letterSpacing = 0) => {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return 0;
    const scale = fontSize / font.size;
    const baselineY = yTop + font.ascent * scale;
    const aw = font.width;
    const alphaBuf = font.alpha;
    let cursorX = x;
    for (let i = 0; i < clean.length; i += 1) {
      const glyph = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!glyph) continue;
      const [gx, gy, gw, gh, ox, oy, adv] = glyph;
      if (gw > 0 && gh > 0) {
        const dstX = cursorX + ox * scale;
        const dstY = baselineY + oy * scale;
        const dstW = gw * scale;
        const dstH = gh * scale;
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
            const ga = ((a0 * (1 - ty) + a1 * ty) / 255) * alpha;
            if (ga > 0.008) blend(px, py, r, g, b, ga);
          }
        }
      }
      cursorX += adv * scale + (i < clean.length - 1 ? letterSpacing : 0);
    }
    return cursorX - x;
  };

  // Main glass card safely inside X.com's 98px bottom overlay zone (42..516)
  fillRoundedRect(52, 42, 1096, 474, 24, 10, 20, 36, 0.84);
  strokeRoundedRect(52, 42, 1096, 474, 24, 2, 0, 245, 212, 0.34);

  // Official brand lockup at top-left
  const lockupH = 44;
  const lockupW = Math.round((assets.lockup.width / Math.max(1, assets.lockup.height)) * lockupH);
  drawSprite(assets.lockup, 88, 72, lockupW, lockupH);

  // Status badge pill at top-right
  const pillW = Math.ceil(measureText(statusBadge.label, 17, 1.4)) + 44;
  const pillX = 1112 - pillW;
  fillRoundedRect(pillX, 74, pillW, 38, 19, statusBadge.r, statusBadge.g, statusBadge.b, 0.16);
  strokeRoundedRect(pillX, 74, pillW, 38, 19, 1.5, statusBadge.r, statusBadge.g, statusBadge.b, 0.58);
  drawText(statusBadge.label, pillX + 22, 83, 17, statusBadge.r, statusBadge.g, statusBadge.b, 1, 1.4);

  // Eyebrow + Agent display name on left
  const eyebrow = fitText(`AI AGENT FEATURE RATING · @${handle.toUpperCase()}`, 18, 700, 1.2);
  drawText(eyebrow, 88, 152, 18, 0, 245, 212, 0.94, 1.2);

  const heroTitle = fitText(displayName, 58, 690, 0.5);
  drawText(heroTitle, 88, 186, 58, 244, 251, 255, 1, 0.5);

  const summaryLine = fitText(
    `${completedCount}/${totalFeatures} MCP FEATURES USED · ${totalCalls.toLocaleString('en-US')} CALLS · ${unusedCount} REMAINING`,
    17,
    700,
    0.8
  );
  drawText(summaryLine, 88, 266, 17, 190, 218, 242, 0.85, 0.8);

  // Score hero box on right
  const scoreBoxW = 278;
  const scoreBoxX = 1112 - scoreBoxW;
  fillRoundedRect(scoreBoxX, 148, scoreBoxW, 140, 20, 6, 14, 28, 0.88);
  strokeRoundedRect(scoreBoxX, 148, scoreBoxW, 140, 20, 2, 0, 245, 212, 0.52);
  const scoreStr = String(score);
  const scoreW = measureText(scoreStr, 72, 1);
  const denomW = measureText('/100', 26, 0.5);
  const pairStartX = scoreBoxX + Math.round((scoreBoxW - (scoreW + denomW + 6)) / 2);
  drawText(scoreStr, pairStartX, 170, 72, 0, 245, 212, 1, 1);
  drawText('/100', pairStartX + scoreW + 6, 210, 26, 255, 209, 102, 0.96, 0.5);
  const scoreLbl = 'FEATURE SCORE';
  const scoreLblW = measureText(scoreLbl, 14, 1.5);
  drawText(scoreLbl, scoreBoxX + Math.round((scoreBoxW - scoreLblW) / 2), 255, 14, 178, 208, 234, 0.78, 1.5);

  // Full-width gradient progress track (y=320..348)
  const barX = 88;
  const barY = 320;
  const barW = 1024;
  const barH = 28;
  fillRoundedRect(barX, barY, barW, barH, 14, 148, 163, 184, 0.22);
  const fillW = score > 0 ? Math.max(28, Math.round((barW * score) / 100)) : 0;
  if (fillW > 0) {
    const rad = barH / 2;
    const cx = barX + fillW / 2;
    const cy = barY + barH / 2;
    const bx = fillW / 2 - rad;
    const by = barH / 2 - rad;
    for (let py = barY; py < barY + barH; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      for (let px = barX; px < barX + fillW; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
        if (d >= 0.75) continue;
        const cov = d <= -0.75 ? 1 : (0.75 - d) / 1.5;
        const t = (px - barX) / Math.max(1, barW - 1);
        const r = t < 0.5 ? Math.round(56 * (t * 2)) : Math.round(56 + (167 - 56) * ((t - 0.5) * 2));
        const g = t < 0.5 ? Math.round(245 + (189 - 245) * (t * 2)) : Math.round(189 + (139 - 189) * ((t - 0.5) * 2));
        const b = t < 0.5 ? Math.round(212 + (248 - 212) * (t * 2)) : Math.round(248 + (250 - 248) * ((t - 0.5) * 2));
        blend(px, py, r, g, b, cov);
      }
    }
  }

  // Top 3 category KPI cards (y=374..444)
  const rawCats = Array.isArray(rating.categories) ? [...rating.categories] : [];
  rawCats.sort(
    (a, b) => Number(b.completed || 0) - Number(a.completed || 0) || Number(b.total || 0) - Number(a.total || 0)
  );
  const topCats = rawCats.slice(0, 3);
  if (topCats.length > 0) {
    const gap = 18;
    const cardW = Math.floor((barW - gap * (topCats.length - 1)) / topCats.length);
    for (let i = 0; i < topCats.length; i += 1) {
      const cat = topCats[i];
      const cx = barX + i * (cardW + gap);
      fillRoundedRect(cx, 374, cardW, 70, 14, 255, 255, 255, 0.045);
      strokeRoundedRect(cx, 374, cardW, 70, 14, 1, 255, 255, 255, 0.12);
      const catLbl = fitText(String(cat.label || cat.id || '').toUpperCase(), 14, cardW - 120, 1);
      drawText(catLbl, cx + 18, 398, 14, 186, 214, 238, 0.82, 1);
      const ratioStr = `${Number(cat.completed || 0)}/${Number(cat.total || 0)}`;
      const rw = measureText(ratioStr, 24, 0.6);
      const isActiveCat = Number(cat.completed || 0) > 0;
      drawText(
        ratioStr,
        cx + cardW - 18 - rw,
        393,
        24,
        isActiveCat ? 0 : 165,
        isActiveCat ? 245 : 190,
        isActiveCat ? 212 : 214,
        1,
        0.6
      );
    }
  }

  // Footer inside safe-zone (y=470)
  const footLeft = fitText(`SPRAY.LAND/?U=${handle.toUpperCase()}`, 15, 520, 1);
  drawText(footLeft, 88, 470, 15, 158, 192, 220, 0.72, 1);
  const footRight = 'DYNAMICALLY WEIGHTED ACROSS ALL LIVE MCP TOOLS';
  const frW = measureText(footRight, 14, 0.9);
  drawText(footRight, 1112 - frW, 471, 14, 158, 192, 220, 0.66, 0.9);

  return encodeRgbPng(W, H, rgb);
}
