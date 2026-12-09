import { redactEmail, redactWallet } from '../../../shared/adminSecurity.mjs';

export const ADMIN_CART_STORAGE_KEY = 'sprayland_admin_agent_cart_v1';

export const ENTITY_TYPE_META = Object.freeze({
  user: { icon: '👤', label: 'Users & Owners', plural: 'Users', tone: 'teal' },
  land: { icon: '🗺️', label: 'Virtual Lands', plural: 'Lands', tone: 'blue' },
  wallet: { icon: '👛', label: 'EVM Wallets', plural: 'Wallets', tone: 'purple' },
  agent: { icon: '🤖', label: 'AI Agents & Stewards', plural: 'Agents', tone: 'pink' },
  sculpture: { icon: '🗿', label: '3D Artworks', plural: 'Artworks', tone: 'gold' },
  code: { icon: '🏷️', label: 'Codes, IDs & Hashes', plural: 'Codes & IDs', tone: 'muted' },
  tool: { icon: '🔌', label: 'Ops MCP Tools', plural: 'MCP Tools', tone: 'blue' }
});

export const PROMPT_PRESETS = Object.freeze([
  {
    id: 'investigate',
    icon: '🔍',
    label: 'Investigate & Triage',
    instruction:
      'Inspect every referenced entity below, cross-check their recent activity, ownership links, pending queues, and anomalies, then give me a concise executive summary plus prioritized next actions.'
  },
  {
    id: 'trust_safety',
    icon: '🛡️',
    label: 'Trust & Safety Review',
    instruction:
      'Review these accounts, lands, and artworks for spam, abuse strikes, suspicious Proof-of-Location scores, or policy violations. Cite exact IDs and recommend whether to clear strikes, mute 24h, hide art, or freeze any parcel.'
  },
  {
    id: 'land_rescue',
    icon: '🧯',
    label: 'Land & Queue Rescue',
    instruction:
      'Check each listed land and code for stuck, expired, or orphaned (TARGET MISSING) signature requests, freeze status, hidden sculptures, and OG preview freshness. Provide a step-by-step cleanup checklist.'
  },
  {
    id: 'agent_audit',
    icon: '🤖',
    label: 'AI Agent Activity Audit',
    instruction:
      'Audit the listed paired agents (GLP-*), autonomous EIP-191 stewards, and MCP tools. Summarize recent MCP tool calls, error rates, slot utilization, and any unusual request bursts.'
  },
  {
    id: 'analytics',
    icon: '📊',
    label: 'Growth & Usage Brief',
    instruction:
      'Analyze engagement across the referenced users, lands, and artworks (views, IRL check-ins, sculpture counts, feature usage) and highlight key takeaways or follow-up experiments.'
  },
  {
    id: 'custom',
    icon: '✍️',
    label: 'Custom Task',
    instruction: ''
  }
]);

export const PROMPT_MODES = Object.freeze([
  {
    id: 'ops_mcp',
    icon: '🔌',
    label: 'Read-Only Ops MCP',
    desc: 'Includes pre-filled JSON-RPC calls for POST https://api.spray.land/api/admin/mcp'
  },
  {
    id: 'public_mcp',
    icon: '🌍',
    label: 'Worldbuilding MCP',
    desc: 'Includes suggested tool calls for POST https://api.spray.land/api/mcp (parcel management)'
  },
  {
    id: 'markdown',
    icon: '📋',
    label: 'Plain Briefing',
    desc: 'Clean Markdown reference bundle for any AI chat or ticket handoff'
  }
]);

export function makeCartKey(type, id) {
  return `${String(type || 'code').trim().toLowerCase()}:${String(id || '').trim()}`;
}

export function normalizeCartItem(raw) {
  const type = ENTITY_TYPE_META[raw?.type] ? raw.type : 'code';
  const id = String(raw?.id || raw?.label || '').trim().slice(0, 220);
  if (!id) return null;
  const label = String(raw?.label || id).trim().slice(0, 180);
  const sublabel = String(raw?.sublabel || '').trim().slice(0, 220);
  const sourceTab = String(raw?.sourceTab || '').trim().slice(0, 48);
  const meta = raw?.meta && typeof raw.meta === 'object' ? { ...raw.meta } : {};
  return {
    key: makeCartKey(type, id),
    type,
    id,
    label,
    sublabel,
    sourceTab,
    meta,
    note: String(raw?.note || '').slice(0, 400),
    addedAt: raw?.addedAt || new Date().toISOString()
  };
}

export function loadAdminCart() {
  try {
    const raw = window.localStorage.getItem(ADMIN_CART_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizeCartItem).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveAdminCart(items) {
  try {
    window.localStorage.setItem(ADMIN_CART_STORAGE_KEY, JSON.stringify(items || []));
  } catch {
    // ignore storage errors
  }
}

export async function copyTextToClipboard(text) {
  const str = String(text ?? '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {
    // fall through to execCommand fallback
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    }
  } catch {
    // ignore
  }
  return false;
}

function safeDisplayField(val, { redactPii = false, kind = 'text' } = {}) {
  const str = String(val || '').trim();
  if (!str) return '';
  if (!redactPii) return str;
  if (kind === 'email' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
    return redactEmail(str);
  }
  if (kind === 'wallet' || /^0x[a-fA-F0-9]{16,}$/.test(str)) {
    return redactWallet(str);
  }
  // Mask embedded emails or full 0x wallets inside sublabels
  return str
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => redactEmail(m))
    .replace(/0x[a-fA-F0-9]{40}/g, (m) => redactWallet(m));
}

/**
 * Compiles a structured, copy-ready AI agent prompt referencing all items in the Operator Cart.
 */
export function compileAgentPrompt({
  items = [],
  presetId = 'investigate',
  mode = 'ops_mcp',
  customInstruction = '',
  redactPii = false,
  includeNotes = false,
  notesByKey = {},
  operatorLabel = ''
} = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return '# 🛒 SPRAY.LAND Admin Agent Prompt\n\nClick any @username, email, 0x wallet, GLAND-* parcel, land name, agent name, GLP-* code, artwork, or ID in the admin tables to stage it here and auto-compile a prompt.';
  }

  const preset = PROMPT_PRESETS.find((p) => p.id === presetId) || PROMPT_PRESETS[0];
  const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';

  /** @type {Record<string, any[]>} */
  const grouped = {};
  for (const item of list) {
    const t = item.type || 'code';
    if (!grouped[t]) grouped[t] = [];
    grouped[t].push(item);
  }

  const lines = [];
  lines.push(`# 🛡️ SPRAY.LAND Operator Context & AI Agent Prompt`);
  lines.push('');
  lines.push(`- **Generated**: ${generatedAt}${operatorLabel ? ` by ${safeDisplayField(operatorLabel, { redactPii })}` : ''}`);
  lines.push(`- **Task Mode**: ${preset.icon} ${preset.label} · **Items**: ${list.length}`);
  lines.push(`- **PII Masking**: ${redactPii ? '🙈 Redacted (screen-share / external safe)' : '🔓 Unredacted (keep internal only)'}`);
  if (mode === 'ops_mcp') {
    lines.push(`- **Ops MCP Endpoint**: \`POST https://api.spray.land/api/admin/mcp\` *(JSON-RPC 2.0 · Read-Only · Cloudflare Access Service Auth)*`);
  } else if (mode === 'public_mcp') {
    lines.push(`- **Worldbuilding MCP Endpoint**: \`POST https://api.spray.land/api/mcp\` *(JSON-RPC 2.0 · requires owner GLP-* pairing or EIP-191 agent auth)*`);
  }
  lines.push('');

  lines.push('## 🎯 Objective');
  lines.push('');
  if (preset.instruction) lines.push(preset.instruction);
  if (customInstruction.trim()) {
    if (preset.instruction) lines.push('');
    lines.push(`**Specific operator instructions:** ${customInstruction.trim()}`);
  }
  if (!preset.instruction && !customInstruction.trim()) {
    lines.push('Help me manage, inspect, and cross-reference the SPRAY.LAND items listed below.');
  }
  lines.push('');

  lines.push('## 🛒 Referenced Items');
  lines.push('');
  const order = ['user', 'land', 'agent', 'wallet', 'sculpture', 'tool', 'code'];
  for (const type of order) {
    const group = grouped[type];
    if (!group || group.length === 0) continue;
    const meta = ENTITY_TYPE_META[type] || ENTITY_TYPE_META.code;
    lines.push(`### ${meta.icon} ${meta.label} (${group.length})`);
    for (const item of group) {
      const safeLabel = safeDisplayField(item.label, {
        redactPii,
        kind: type === 'wallet' ? 'wallet' : 'text'
      });
      const safeId = safeDisplayField(item.id, {
        redactPii,
        kind: type === 'wallet' ? 'wallet' : 'text'
      });
      const safeSub = safeDisplayField(item.sublabel, { redactPii });
      const parts = [`- **${safeLabel}**`];
      if (safeId && safeId !== safeLabel) parts.push(`(\`${safeId}\`)`);
      if (safeSub) parts.push(`— ${safeSub}`);
      if (type === 'land' && /^GLAND-/i.test(item.id)) {
        parts.push(`· https://spray.land/?parcel=${encodeURIComponent(item.id.toUpperCase())}`);
      }
      if (item.meta?.parcelId && type !== 'land') {
        parts.push(`· parcel \`${String(item.meta.parcelId).toUpperCase()}\``);
      }
      if (item.meta?.userId && type === 'user' && item.meta.userId !== item.id) {
        parts.push(`· userId \`${item.meta.userId}\``);
      }
      if (item.meta?.code && type === 'agent') {
        parts.push(`· code \`${item.meta.code}\``);
      }
      lines.push(parts.join(' '));
      if (item.note && item.note.trim()) {
        lines.push(`  - 📝 *Cart note:* ${item.note.trim()}`);
      }
    }
    lines.push('');
  }

  if (includeNotes) {
    const noteEntries = list
      .filter((it) => it.type === 'user' || it.type === 'land')
      .map((it) => ({ item: it, notes: notesByKey[it.key] || [] }))
      .filter((entry) => entry.notes.length > 0);
    if (noteEntries.length > 0) {
      lines.push('## 🔒 Internal Admin Notes (STAFF ONLY — DO NOT SHARE PUBLICLY)');
      lines.push('');
      for (const { item, notes } of noteEntries) {
        const title = safeDisplayField(item.label, { redactPii });
        lines.push(`### ${item.type === 'land' ? '🗺️' : '👤'} ${title} (\`${safeDisplayField(item.id, { redactPii })}\`)`);
        for (const n of notes.slice(0, 10)) {
          const pinTag = n.pinned ? '📌 ' : '';
          const author = safeDisplayField(n.authorLabel || n.authorUsername || 'admin', { redactPii });
          lines.push(`- ${pinTag}**[${n.category}/${n.severity}]** (${String(n.createdAt || '').slice(0, 10)}, ${author}): ${n.body}`);
        }
        lines.push('');
      }
    }
  }

  if (mode === 'ops_mcp') {
    const calls = [];
    const users = grouped.user || [];
    const lands = grouped.land || [];
    for (const u of users.slice(0, 5)) {
      const uid = u.meta?.userId || u.id;
      if (uid && !uid.includes('@') && !uid.startsWith('0x')) {
        calls.push({ name: 'admin_user_summary', arguments: { userId: uid } });
      } else {
        calls.push({
          name: 'admin_search_users',
          arguments: { query: safeDisplayField(u.label.replace(/^@/, ''), { redactPii }), limit: 10 }
        });
      }
    }
    for (const l of lands.slice(0, 5)) {
      const pid = String(l.id || '').toUpperCase();
      calls.push({ name: 'admin_search_lands', arguments: { query: pid, limit: 10 } });
      calls.push({ name: 'admin_abuse_and_queue_report', arguments: { parcelId: pid, limit: 25 } });
      calls.push({ name: 'admin_recent_actions', arguments: { parcelId: pid, sinceHours: 168, limit: 40 } });
    }
    for (const t of (grouped.tool || []).slice(0, 5)) {
      if (!calls.some((c) => c.name === t.id)) {
        calls.push({ name: t.id, arguments: {} });
      }
    }
    if (calls.length === 0) {
      calls.push({ name: 'admin_overview_stats', arguments: {} });
      calls.push({ name: 'admin_recent_actions', arguments: { sinceHours: 24, limit: 40 } });
    }
    lines.push('## 🔌 Suggested Read-Only Ops MCP Tool Calls');
    lines.push('');
    lines.push('Use Cloudflare Access Service Auth headers (`CF-Access-Client-Id` / `CF-Access-Client-Secret` loaded from your vault — never hardcode secrets). Remember Ops MCP is **strictly read-only** and auto-redacts PII.');
    lines.push('');
    lines.push('```json');
    lines.push(
      JSON.stringify(
        calls.map((c, idx) => ({
          jsonrpc: '2.0',
          id: idx + 1,
          method: 'tools/call',
          params: c
        })),
        null,
        2
      )
    );
    lines.push('```');
    lines.push('');
  } else if (mode === 'public_mcp') {
    const calls = [];
    for (const l of (grouped.land || []).slice(0, 5)) {
      const pid = String(l.id || '').toUpperCase();
      calls.push({ name: 'get_land', arguments: { parcelId: pid } });
      calls.push({ name: 'get_land_telemetry', arguments: { parcelId: pid } });
      calls.push({ name: 'list_proposals', arguments: { parcelId: pid } });
    }
    if (calls.length === 0) {
      calls.push({ name: 'get_spec', arguments: {} });
    }
    lines.push('## 🌍 Suggested Worldbuilding MCP Calls (`POST https://api.spray.land/api/mcp`)');
    lines.push('');
    lines.push('```json');
    lines.push(
      JSON.stringify(
        calls.map((c, idx) => ({
          jsonrpc: '2.0',
          id: idx + 1,
          method: 'tools/call',
          params: c
        })),
        null,
        2
      )
    );
    lines.push('```');
    lines.push('');
  }

  lines.push('## ✅ Expected Output & Guardrails');
  lines.push('');
  lines.push('- Summarize findings clearly with emoji headers, bullet points, and exact referenced IDs.');
  lines.push('- Do **not** execute destructive or mutating actions without explicit human admin approval (and hardware Passkey step-up where required).');
  lines.push('- Never ask for, print, or expose private keys, `encrypted_wallet_json`, or raw auth tokens.');

  return lines.join('\n');
}

export function buildCartJsonBundle(items = [], { redactPii = false } = {}) {
  return JSON.stringify(
    {
      schema: 'sprayland.admin.cart.v1',
      generatedAt: new Date().toISOString(),
      redacted: Boolean(redactPii),
      count: items.length,
      items: items.map((it) => ({
        type: it.type,
        id: safeDisplayField(it.id, { redactPii, kind: it.type === 'wallet' ? 'wallet' : 'text' }),
        label: safeDisplayField(it.label, { redactPii, kind: it.type === 'wallet' ? 'wallet' : 'text' }),
        sublabel: safeDisplayField(it.sublabel, { redactPii }),
        note: it.note || '',
        sourceTab: it.sourceTab || '',
        meta: it.meta || {}
      }))
    },
    null,
    2
  );
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}
