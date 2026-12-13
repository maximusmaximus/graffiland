#!/usr/bin/env node
/**
 * Autonomous shadow-mode UX evolution sweep runner for SPRAY.LAND (`maximusmaximus/graffiland`).
 * Signs in to `POST /api/ux-agent/auth/token` (GitHub Actions OIDC Workload Identity preferred,
 * falling back to `client_credentials` or `cf_service_token`), calls `POST /api/ux-agent/mcp`
 * following `skills/app-ux-evolution/SKILL.md`, emits an evidence-backed Markdown + JSON digest
 * citing every signed `query_receipt_id` and `cluster_id`, and releases the exclusive cadence lease.
 *
 * Usage:
 *   node scripts/run-ux-evolution-sweep.mjs [--cadence weekly|biweekly|monthly] [--agent-slug ux-weekly-bot]
 *     [--api-origin https://api.spray.land] [--out-dir dist] [--soft-unconfigured]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_VERSION = '1.0.0';
const OIDC_AUDIENCE = 'api.spray.land/api/ux-agent/mcp';
const CADENCE_DAYS = { weekly: 7, biweekly: 14, monthly: 30 };

function parseCli(argv) {
  const out = {
    cadence: 'weekly',
    agentSlug: process.env.UX_AGENT_SLUG || 'ux-weekly-bot',
    apiOrigin: (process.env.UX_AGENT_API_ORIGIN || 'https://api.spray.land').replace(/\/+$/, ''),
    outDir: 'dist',
    softUnconfigured: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--cadence' && argv[i + 1]) out.cadence = argv[++i];
    else if (argv[i] === '--agent-slug' && argv[i + 1]) out.agentSlug = argv[++i];
    else if (argv[i] === '--api-origin' && argv[i + 1]) out.apiOrigin = argv[++i].replace(/\/+$/, '');
    else if (argv[i] === '--out-dir' && argv[i + 1]) out.outDir = argv[++i];
    else if (argv[i] === '--soft-unconfigured') out.softUnconfigured = true;
  }
  if (!Object.prototype.hasOwnProperty.call(CADENCE_DAYS, out.cadence)) {
    throw new Error(`Invalid cadence "${out.cadence}" (use weekly, biweekly, or monthly).`);
  }
  return out;
}

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function computeWindowKey(cadence, now = new Date()) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  if (cadence === 'monthly') return `${y}-${m}`;
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const dayOfYear = Math.floor((now.getTime() - Date.UTC(y, 0, 1)) / 86_400_000) + 1;
  const week = Math.max(1, Math.ceil((dayOfYear + jan4.getUTCDay()) / 7));
  if (cadence === 'biweekly') return `${y}-BW${String(Math.ceil(week / 2)).padStart(2, '0')}`;
  const dow = DOW_LABELS[now.getUTCDay()] || 'Run';
  return `${y}-W${String(week).padStart(2, '0')}-${dow}`;
}

async function authenticate({ apiOrigin, agentSlug, fetchImpl = globalThis.fetch }) {
  const tokenUrl = `${apiOrigin}/api/ux-agent/auth/token`;
  const common = { client_version: 'sprayland-ux-sweep/1.0', skill_version: SKILL_VERSION };
  let body = null;
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  let mode = '';

  if (process.env.UX_AGENT_CLIENT_ID && process.env.UX_AGENT_CLIENT_SECRET) {
    mode = 'client_credentials';
    body = {
      ...common,
      grant_type: 'client_credentials',
      client_id: process.env.UX_AGENT_CLIENT_ID,
      client_secret: process.env.UX_AGENT_CLIENT_SECRET
    };
  } else if (process.env.CF_ACCESS_JWT_ASSERTION) {
    mode = 'cf_service_token';
    headers['Cf-Access-Jwt-Assertion'] = process.env.CF_ACCESS_JWT_ASSERTION;
    if (process.env.CF_ACCESS_CLIENT_ID) headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
    body = { ...common, grant_type: 'cf_service_token' };
  } else if (process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    mode = 'oidc_federation';
    const sep = process.env.ACTIONS_ID_TOKEN_REQUEST_URL.includes('?') ? '&' : '?';
    const oidcRes = await fetchImpl(`${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}${sep}audience=${encodeURIComponent(OIDC_AUDIENCE)}`, {
      headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }
    });
    if (!oidcRes.ok) {
      return { ok: false, unconfigured: true, reason: `GitHub OIDC token request returned HTTP ${oidcRes.status}.` };
    }
    const oidcData = await oidcRes.json();
    body = { ...common, grant_type: 'oidc_federation', agent_slug: agentSlug, assertion: oidcData.value };
  } else {
    return {
      ok: false,
      unconfigured: true,
      reason: 'No credentials present (set GitHub Actions OIDC id-token:write + register an oidc_federation agent, or provide UX_AGENT_CLIENT_ID and UX_AGENT_CLIENT_SECRET).'
    };
  }

  const res = await fetchImpl(tokenUrl, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    const isSetupGap = res.status === 404 || res.status === 503 || data?.code === 'INVALID_ASSERTION' || data?.code === 'INVALID_CLIENT';
    return {
      ok: false,
      unconfigured: isSetupGap,
      reason: `Token exchange (${mode}) failed with HTTP ${res.status}: ${data?.error || data?.code || 'unknown error'}`
    };
  }
  return { ok: true, mode, accessToken: data.access_token, agentSlug: data.agent_slug || agentSlug, scopes: data.scopes || [] };
}

async function callMcp(apiOrigin, accessToken, id, toolName, args = {}, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`${apiOrigin}/api/ux-agent/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: toolName, arguments: args } })
  });
  const rpc = await res.json().catch(() => ({}));
  if (!res.ok || rpc?.error) {
    throw new Error(`${toolName}: ${rpc?.error?.message || `HTTP ${res.status}`}`);
  }
  const text = rpc?.result?.content?.[0]?.text || '{}';
  return JSON.parse(text);
}

/**
 * Extracts plain-English telemetry highlights, drift hotspots, and land engagement summary
 * from signed MCP view responses for both Markdown reports and the `admin.spray.land` feed.
 */
export function extractSweepFindings(viewResults = []) {
  const highlights = [];
  const plainHighlights = [];
  const receipts = [];
  const driftHotspots = [];
  let landEngagement = null;

  for (const r of viewResults) {
    if (r.query_receipt_id) receipts.push(r.query_receipt_id);
    if (r.status === 'ok' && r.view === 'ar_calibration_funnel' && Array.isArray(r.data)) {
      const visible = r.data.filter((d) => !d.suppressed && Number(d.calibration_started || 0) > 0);
      const started = visible.reduce((s, d) => s + Number(d.calibration_started || 0), 0);
      const locked = visible.reduce((s, d) => s + Number(d.calibration_locked || 0), 0);
      const abandoned = visible.reduce((s, d) => s + Number(d.calibration_abandoned || 0), 0);
      if (started > 0) {
        const lockPct = ((locked / started) * 100).toFixed(1);
        const abandPct = ((abandoned / started) * 100).toFixed(1);
        highlights.push(`AR calibration: **${lockPct}%** lock rate, **${abandPct}%** abandonment across **${started}** started sessions (\`${r.query_receipt_id}\`).`);
        plainHighlights.push(`AR calibration: ${lockPct}% lock rate, ${abandPct}% abandonment across ${started} sessions.`);
      }
    }
    if (r.status === 'ok' && r.view === 'ar_hud_friction' && Array.isArray(r.data)) {
      const visible = r.data.filter((d) => !d.suppressed);
      const taps = visible.reduce((s, d) => s + Number(d.help_friction_taps || 0), 0);
      const drifts = visible.reduce((s, d) => s + Number(d.drift_events || 0), 0);
      if (taps > 0 || drifts > 0) {
        highlights.push(`AR HUD friction: **${taps}** help-tip taps and **${drifts}** tracking drift events (\`${r.query_receipt_id}\`).`);
        plainHighlights.push(`AR HUD friction: ${taps} help-tip taps and ${drifts} tracking drift events.`);
      }
    }
    if (r.status === 'ok' && r.view === 'ar_drift_hotspots' && r.data && typeof r.data === 'object') {
      const d = r.data;
      const visibleSpots = (Array.isArray(d.hotspots) ? d.hotspots : []).filter((s) => !s.suppressed);
      for (const spot of visibleSpots.slice(0, 8)) {
        driftHotspots.push({
          geohash_6: spot.geohash_6,
          events: spot.events,
          affected_sessions: spot.affected_sessions
        });
      }
      if (!d.suppressed && Number(d.events || 0) > 0) {
        const spotList = visibleSpots.slice(0, 3).map((s) => `#${s.geohash_6} (${s.events})`).join(', ');
        highlights.push(
          `AR tracking drift: **${d.events}** events across **${d.affected_sessions}** sessions (auto-recover ${d.auto_recover_pct ?? 0}%${spotList ? `, top hotspots: ${spotList}` : ''}) (\`${r.query_receipt_id}\`).`
        );
        plainHighlights.push(
          `AR tracking drift: ${d.events} events across ${d.affected_sessions} sessions (${d.auto_recover_pct ?? 0}% auto-recover${spotList ? `; hotspots ${spotList}` : ''}).`
        );
      }
    }
    if (r.status === 'ok' && r.view === 'land_engagement_analytics' && r.data && typeof r.data === 'object') {
      const reg = r.data.regional_summary || null;
      const act = r.data.activity_summary || null;
      if (reg) {
        landEngagement = {
          land_count: Number(reg.land_count || 0),
          high_drift_cells_count: Number(reg.high_drift_cells_count || 0),
          total_unique_visitors: reg.suppressed ? null : Number(reg.total_unique_visitors || 0),
          median_avg_dwell_sec: reg.suppressed ? null : Number(reg.median_avg_dwell_sec || 0)
        };
        if (!reg.suppressed) {
          highlights.push(
            `Land engagement (${r.data.window || '14d'}): **${reg.total_unique_visitors}** unique visitors across **${reg.land_count}** lands (median dwell **${Math.round(Number(reg.median_avg_dwell_sec || 0))}s**, **${reg.high_drift_cells_count}** high-drift cell(s)) (\`${r.query_receipt_id}\`).`
          );
          plainHighlights.push(
            `Land engagement: ${reg.total_unique_visitors} unique visitors across ${reg.land_count} lands (median dwell ${Math.round(Number(reg.median_avg_dwell_sec || 0))}s, ${reg.high_drift_cells_count} high-drift cells).`
          );
        }
      }
      if (act && act.total_plays !== null && act.total_plays !== undefined) {
        highlights.push(
          `Activities & primitives: **${act.total_plays}** plays (**${act.completion_rate_pct ?? 0}%** completion) across **${act.activities_count}** activities (\`${r.query_receipt_id}\`).`
        );
        plainHighlights.push(
          `Activities: ${act.total_plays} plays (${act.completion_rate_pct ?? 0}% completion) across ${act.activities_count} activities.`
        );
      }
    }
    if (r.status === 'ok' && r.view === 'user_action_summary' && Array.isArray(r.data)) {
      const topErr = r.data.find((d) => !d.suppressed && (d.status === 'error' || d.status === 'blocked'));
      if (topErr) {
        highlights.push(`Top failing/blocked action: \`${topErr.category}:${topErr.action}\` (${topErr.event_count} events across ${topErr.unique_actors} actors, \`${r.query_receipt_id}\`).`);
        plainHighlights.push(`Top failing/blocked action: ${topErr.category}:${topErr.action} (${topErr.event_count} events across ${topErr.unique_actors} actors).`);
      }
    }
    if (r.status === 'ok' && r.view === 'status_probe_health' && Array.isArray(r.data)) {
      const degraded = r.data.filter((d) => d.overall_status && d.overall_status !== 'operational');
      if (degraded.length > 0) {
        highlights.push(`Status probe recorded **${degraded.length}** non-operational day bucket(s) (\`${r.query_receipt_id}\`).`);
        plainHighlights.push(`Status probe recorded ${degraded.length} non-operational day bucket(s).`);
      }
    }
  }
  return { highlights, plainHighlights, receipts, driftHotspots, landEngagement };
}

/**
 * Formats a deterministic, zero-hallucination shadow-mode Markdown digest from raw MCP outputs.
 */
export function buildSweepMarkdownReport({
  cadence,
  windowKey,
  startDate,
  endDate,
  agentSlug,
  authMode,
  capabilities,
  viewResults,
  bugs,
  features,
  decisions
}) {
  const lines = [
    `# SPRAY.LAND Autonomous UX Sweep (${cadence} · ${windowKey})`,
    '',
    `- **Window:** \`${startDate}\` → \`${endDate}\``,
    `- **Agent:** \`${agentSlug}\` (role: \`${capabilities?.role_preset || 'unknown'}\`, auth: \`${authMode}\`, env: \`${capabilities?.environment || 'unknown'}\`)`,
    `- **Repo visibility policy:** \`${capabilities?.repo_visibility || 'private'}\` · **k-anonymity floor:** \`n >= ${capabilities?.policy?.effective_k_min ?? 10}\``,
    `- **Mode:** Shadow digest (read-only evidence gathering; zero automatic merges or unreviewed pushes)`,
    '',
    '## 1. Signed Telemetry Views Queried',
    '',
    '| View | Source | Status | Suppressed Buckets | Signed Query Receipt |',
    '| --- | --- | --- | ---: | --- |'
  ];

  const { highlights, receipts } = extractSweepFindings(viewResults);
  for (const r of viewResults) {
    lines.push(
      `| \`${r.view}\` | \`${r.source || '—'}\` | ${r.status} | ${r.suppressed_buckets ?? 0} | \`${r.query_receipt_id || '—'}\` |`
    );
  }

  lines.push('', '## 2. Automated Telemetry Highlights', '');
  if (highlights.length === 0) {
    lines.push('_No unsuppressed metric anomalies above the k-anonymity floor in this window._');
  } else {
    for (const h of highlights) lines.push(`- ${h}`);
  }

  const renderClusters = (heading, items) => {
    lines.push('', `## ${heading}`, '');
    if (!items || items.length === 0) {
      lines.push('_None open (sync GitHub Issues via `GITHUB_ISSUES_READ_TOKEN` or promote redacted `@spray.land` emails in `admin.spray.land`)._');
      return;
    }
    lines.push('| Cluster | Severity | Reporters | Impact | Refs | Title (untrusted, redacted) |');
    lines.push('| --- | --- | ---: | ---: | --- | --- |');
    for (const c of items.slice(0, 10)) {
      const safeTitle = c.injectionFlagDetected
        ? '_[redacted_suspected_prompt_injection]_'
        : String(c.titleRedacted || '').replace(/\|/g, '\\|');
      lines.push(
        `| \`${c.clusterId}\` | ${c.severity} | ${c.uniqueReporters} | ${c.weightedImpact} | ${(c.externalRefs || []).join(', ') || '—'} | ${safeTitle} |`
      );
    }
  };

  renderClusters('3. Top User Bug Clusters', bugs);
  renderClusters('4. Top User Feature Request Clusters', features);

  const mergedWithDelta = (decisions || []).filter(
    (d) => (d.status === 'merged' || d.status === 'merged_with_edits') && d.post_ship_delta_7d?.status === 'ok'
  );
  lines.push('', '## 5. Closed-Loop Proposal Ledger Snapshot', '');
  lines.push(`- Tracked historical proposals: **${(decisions || []).length}** · Merged with T+7d telemetry delta: **${mergedWithDelta.length}**`);
  for (const d of mergedWithDelta.slice(0, 5)) {
    const dt = d.post_ship_delta_7d;
    lines.push(
      `  - ${d.external_ref} (${d.tier}): lock \`${dt.calibration_lock_rate_pp ?? '—'}pp\`, abandon \`${dt.abandon_rate_pp ?? '—'}pp\`, fps \`${dt.avg_fps_p95_delta ?? '—'}\``
    );
  }
  lines.push('', `---`, `Verified query receipts (${receipts.length}): ${receipts.map((r) => `\`${r}\``).join(', ') || 'none'}`);
  return `${lines.join('\n')}\n`;
}

function writeSummary(markdown, outDir, jsonData) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'ux-sweep-report.md'), markdown, 'utf8');
  fs.writeFileSync(path.join(outDir, 'ux-sweep-report.json'), `${JSON.stringify(jsonData, null, 2)}\n`, 'utf8');
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const now = new Date();
  const days = CADENCE_DAYS[opts.cadence];
  const endDate = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const windowKey = computeWindowKey(opts.cadence, now);

  const auth = await authenticate(opts);
  if (!auth.ok) {
    const md = [
      `# SPRAY.LAND UX Sweep — Awaiting Setup (${opts.cadence} · ${windowKey})`,
      '',
      `> ${auth.reason}`,
      '',
      'To activate automated weekly runs:',
      '1. Merge this PR to `main` so `cd-canary.yml` deploys `POST /api/ux-agent/auth/token` and `POST /api/ux-agent/mcp`.',
      '2. Open `https://admin.spray.land` → **AI Agents & MCP** → **UX Evolution Agents** → **+ Register Agent**.',
      `3. Create slug \`${opts.agentSlug}\` with role \`analyst\` using **OIDC Workload Identity** (` +
        '`repo:maximusmaximus/graffiland:ref:refs/heads/main`), or store `UX_AGENT_CLIENT_ID` / `UX_AGENT_CLIENT_SECRET` as GitHub Actions secrets.'
    ].join('\n');
    writeSummary(md, opts.outDir, { status: 'awaiting_setup', reason: auth.reason });
    console.log(md);
    process.exit(opts.softUnconfigured && auth.unconfigured ? 0 : 1);
  }

  let seq = 1;
  const mcp = (name, args) => callMcp(opts.apiOrigin, auth.accessToken, seq++, name, args);
  const caps = await mcp('system_get_capabilities', { skill_name: 'app-ux-evolution', skill_version: SKILL_VERSION });
  if (caps.global_paused) {
    const md = `# SPRAY.LAND UX Sweep — Skipped (Global Pause Active)\n\nWindow \`${windowKey}\` skipped cleanly because the admin global pause switch is ON.\n`;
    writeSummary(md, opts.outDir, { status: 'skipped_global_pause', windowKey });
    console.log(md);
    return;
  }

  const lease = await mcp('runs_acquire_lease', { cadence: opts.cadence, window_key: windowKey, ttl_minutes: 30 });
  if (!lease.acquired) {
    const md = `# SPRAY.LAND UX Sweep — Skipped (Lease Held)\n\nAnother agent already holds lease \`${opts.cadence}/${windowKey}\`.\n`;
    writeSummary(md, opts.outDir, { status: 'skipped_lease_held', windowKey });
    console.log(md);
    return;
  }

  const viewResults = [];
  let bugs = [];
  let features = [];
  let decisions = [];
  let outcome = 'completed';
  let md = '';
  try {
    const allowedViews = Array.isArray(caps.allowed_views) ? caps.allowed_views : [];
    const desired =
      opts.cadence === 'monthly'
        ? [
            'feature_adoption',
            'land_engagement_analytics',
            'ar_drift_hotspots',
            'posthog_funnels',
            'ar_calibration_funnel',
            'ar_hud_friction',
            'release_deltas'
          ]
        : [
            'ar_calibration_funnel',
            'ar_hud_friction',
            'ar_drift_hotspots',
            'land_engagement_analytics',
            'user_action_summary',
            'feature_adoption',
            'status_probe_health',
            'release_deltas',
            'cf_edge_metrics',
            'posthog_funnels',
            'sentry_regressions'
          ];

    for (const view of desired) {
      if (!allowedViews.includes(view)) continue;
      const res = await mcp('telemetry_query_view', { view, start_date: startDate, end_date: endDate });
      viewResults.push(res);
    }
    if ((caps.granted_scopes || []).includes('feedback:read')) {
      bugs = (await mcp('feedback_list_clusters', { kind: 'bug', status: 'open', limit: 10 })).clusters || [];
      features = (await mcp('feedback_list_clusters', { kind: 'feature_request', status: 'open', limit: 10 })).clusters || [];
    }
    if ((caps.granted_scopes || []).includes('ledger:read')) {
      decisions = (await mcp('ledger_search_decisions', { lookback_days: 90 })).decisions || [];
    }
    md = buildSweepMarkdownReport({
      cadence: opts.cadence,
      windowKey,
      startDate,
      endDate,
      agentSlug: auth.agentSlug,
      authMode: auth.mode,
      capabilities: caps,
      viewResults,
      bugs,
      features,
      decisions
    });
  } catch (err) {
    outcome = 'partial';
    throw err;
  } finally {
    const { plainHighlights, receipts, driftHotspots, landEngagement } = extractSweepFindings(viewResults);
    const injectionCount = [...bugs, ...features].filter((c) => c.injectionFlagDetected).length;
    const githubRunUrl = String(process.env.GITHUB_RUN_URL || '').trim();
    await mcp('runs_release_lease', {
      lease_id: lease.lease_id,
      outcome,
      summary: {
        headline: `UX Sweep (${opts.cadence} · ${windowKey}) — ${viewResults.length} views, ${bugs.length} bug / ${features.length} feature clusters`,
        start_date: startDate,
        end_date: endDate,
        candidates_evaluated: bugs.length + features.length + viewResults.length,
        proposals_created: 0,
        bug_clusters_count: bugs.length,
        feature_clusters_count: features.length,
        views_queried: viewResults.map((r) => r.view).filter(Boolean),
        receipts_used: receipts,
        highlights: plainHighlights.slice(0, 10),
        drift_hotspots: driftHotspots,
        ...(landEngagement ? { land_engagement: landEngagement } : {}),
        ...(githubRunUrl ? { github_run_url: githubRunUrl } : {}),
        ...(md ? { report_excerpt: md.slice(0, 2200) } : {}),
        injection_flags_encountered: injectionCount
      }
    }).catch(() => {});
  }

  writeSummary(md, opts.outDir, {
    status: 'ok',
    cadence: opts.cadence,
    windowKey,
    startDate,
    endDate,
    agentSlug: auth.agentSlug,
    authMode: auth.mode,
    viewCount: viewResults.length,
    bugClusters: bugs.length,
    featureClusters: features.length,
    receipts: viewResults.map((r) => r.query_receipt_id).filter(Boolean)
  });
  console.log(md);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((err) => {
    console.error(`[ux-sweep] Failed: ${err?.message || err}`);
    process.exit(1);
  });
}
