// @ts-check
/**
 * Strictly READ-ONLY Ops MCP JSON-RPC 2.0 handler (`POST /api/admin/mcp`).
 * Designed to sit behind a Cloudflare Access `Service Auth` policy using a dedicated
 * Cloudflare Access Service Token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`)
 * or a verified admin Access JWT with `admin:ops_mcp:read`.
 *
 * Security invariants:
 *  - ZERO mutating tools are registered or accepted.
 *  - PII (`email`, `walletAddress`) is redacted by default across all tool outputs.
 *  - Forbidden secret columns (`encrypted_wallet_json`, private keys, challenges) are physically absent.
 *  - Every `tools/call` invocation is recorded in the tamper-evident `admin_audit_log`.
 */
import {
  listAdminAuditLog,
  recordAdminAuditEvent,
  scrubForbiddenAdminFields,
  verifyAdminAuditChain
} from './adminSecurity.mjs';
import {
  getAdminOverviewStats,
  getAdminUser360,
  listAdminSignatureQueue,
  listUserActionEvents,
  searchAdminLands,
  searchAdminUsers
} from './adminService.mjs';
import { listAdminAbuseReport } from './abuseGuard.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

export const ADMIN_MCP_PROTOCOL_VERSION = '2025-03-26';
export const ADMIN_MCP_SERVER_INFO = Object.freeze({
  name: 'sprayland-admin-ops-mcp',
  version: '1.0.0'
});

export const ADMIN_OPS_MCP_TOOLS = Object.freeze([
  {
    name: 'admin_overview_stats',
    description:
      'Read-only snapshot of live SPRAY.LAND platform KPIs (users, lands, artworks, pending signatures, abuse strikes, 24h action count, probe health, and audit chain integrity).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'admin_search_users',
    description:
      'Read-only search over user accounts (PII emails & wallets redacted by default; never returns private keys).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional search substring (@username, id, name)' },
        filter: {
          type: 'string',
          enum: ['all', 'admins', 'humans', 'agents', 'muted', 'passkeys'],
          description: 'Optional cohort filter'
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'admin_user_summary',
    description:
      'Read-only redacted 360-degree summary for a specific userId (lands, sculptures, pairings, pending queue, strikes, RBAC roles, recent actions).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'Exact user id (sub)' }
      },
      required: ['userId'],
      additionalProperties: false
    }
  },
  {
    name: 'admin_search_lands',
    description:
      'Read-only search over virtual lands with live/hidden artwork counts, freeze flags, and pending signature queue depth.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Parcel ID, custom name, @owner, or geohash' },
        filter: { type: 'string', enum: ['all', 'frozen', 'pending_queue', 'has_hidden'] },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'admin_recent_actions',
    description:
      'Read-only tail of unified server-side user & AI agent actions from user_action_events.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Optional category (auth, land, sculpture, mcp, moderation, approval)' },
        action: { type: 'string', description: 'Optional action substring filter' },
        parcelId: { type: 'string', description: 'Optional GLAND-* parcel ID' },
        status: { type: 'string', description: 'Optional status (ok, error, blocked)' },
        sinceHours: { type: 'number', minimum: 0, maximum: 720, default: 24 },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 40 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'admin_abuse_and_queue_report',
    description:
      'Read-only combined report of active abuse strikes/mutes plus stuck or expired pending signature requests.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string', description: 'Optional parcel ID filter for pending requests' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 40 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'admin_audit_log_tail',
    description:
      'Read-only tail of the tamper-evident hash-chained admin_audit_log, optionally verifying SHA-256 chain integrity.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Optional action substring filter' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
        verifyChain: { type: 'boolean', default: true }
      },
      additionalProperties: false
    }
  }
]);

const TOOL_NAMES = new Set(ADMIN_OPS_MCP_TOOLS.map((t) => t.name));

/**
 * Handles a single JSON-RPC 2.0 request for the read-only Ops MCP server.
 * Caller MUST have already verified Cloudflare Access Service Token / admin RBAC!
 *
 * @param {DbAdapter} db
 * @param {any} rpcBody
 * @param {{
 *   actorId: string,
 *   actorEmail?: string,
 *   actorType: 'service_token' | 'human',
 *   actorRole: string,
 *   accessMode: string,
 *   ipHash?: string,
 *   cfColo?: string,
 *   runtime?: Record<string, any>
 * }} authCtx
 */
export async function handleAdminOpsMcpJsonRpc(db, rpcBody, authCtx) {
  const id = rpcBody?.id ?? null;
  const method = String(rpcBody?.method || '').trim();

  if (!rpcBody || rpcBody.jsonrpc !== '2.0' || !method) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' }
    };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: ADMIN_MCP_PROTOCOL_VERSION,
        serverInfo: ADMIN_MCP_SERVER_INFO,
        capabilities: { tools: { listChanged: false } },
        instructions:
          'Read-only SPRAY.LAND Ops MCP server. All outputs redact PII and exclude secrets. Every tool call is hash-chain audited.'
      }
    };
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: ADMIN_OPS_MCP_TOOLS }
    };
  }

  if (method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  }

  const toolName = String(rpcBody?.params?.name || '').trim();
  const args =
    rpcBody?.params?.arguments && typeof rpcBody.params.arguments === 'object'
      ? rpcBody.params.arguments
      : {};

  if (!TOOL_NAMES.has(toolName)) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32602,
        message: `Unknown or non-read-only Ops MCP tool "${toolName}". Allowed: ${[...TOOL_NAMES].join(', ')}`
      }
    };
  }

  let data;
  let rowCount = 0;
  try {
    if (toolName === 'admin_overview_stats') {
      data = await getAdminOverviewStats(db, authCtx.runtime || {});
      rowCount = 1;
    } else if (toolName === 'admin_search_users') {
      data = await searchAdminUsers(db, {
        query: String(args.query || ''),
        filter: String(args.filter || 'all'),
        limit: Math.min(50, Math.max(1, Number(args.limit || 20))),
        redactPii: true
      });
      rowCount = data.users.length;
    } else if (toolName === 'admin_user_summary') {
      const uid = String(args.userId || '').trim();
      if (!uid) {
        return {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: 'userId is required' }] }
        };
      }
      const dossier = await getAdminUser360(db, uid, { redactPii: true });
      if (!dossier) {
        return {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: `User "${uid}" not found` }] }
        };
      }
      data = dossier;
      rowCount = 1;
    } else if (toolName === 'admin_search_lands') {
      data = await searchAdminLands(db, {
        query: String(args.query || ''),
        filter: String(args.filter || 'all'),
        limit: Math.min(50, Math.max(1, Number(args.limit || 25)))
      });
      rowCount = data.lands.length;
    } else if (toolName === 'admin_recent_actions') {
      data = await listUserActionEvents(db, {
        category: String(args.category || ''),
        action: String(args.action || ''),
        parcelId: String(args.parcelId || ''),
        status: String(args.status || ''),
        sinceHours: args.sinceHours !== undefined ? Number(args.sinceHours) : 24,
        limit: Math.min(100, Math.max(1, Number(args.limit || 40)))
      });
      rowCount = data.events.length;
    } else if (toolName === 'admin_abuse_and_queue_report') {
      const [abuse, queue] = await Promise.all([
        listAdminAbuseReport(db),
        listAdminSignatureQueue(db, {
          status: 'pending',
          parcelId: String(args.parcelId || ''),
          limit: Math.min(100, Math.max(1, Number(args.limit || 40)))
        })
      ]);
      data = { abuse, pendingQueue: queue.requests };
      rowCount = queue.requests.length + (Array.isArray(abuse?.actors) ? abuse.actors.length : 0);
    } else if (toolName === 'admin_audit_log_tail') {
      const [tail, integrity] = await Promise.all([
        listAdminAuditLog(db, {
          action: String(args.action || ''),
          limit: Math.min(100, Math.max(1, Number(args.limit || 25)))
        }),
        args.verifyChain !== false ? verifyAdminAuditChain(db, { limit: 300 }) : Promise.resolve(null)
      ]);
      data = { ...tail, integrity };
      rowCount = tail.entries.length;
    }

    const safePayload = scrubForbiddenAdminFields(data);
    await recordAdminAuditEvent(db, {
      actorUserId: authCtx.actorId,
      actorEmail: authCtx.actorEmail || authCtx.actorId,
      actorType: authCtx.actorType,
      actorRole: authCtx.actorRole,
      accessMode: authCtx.accessMode,
      action: `ops_mcp:${toolName}`,
      targetType: 'mcp_tool',
      targetId: toolName,
      status: 'ok',
      rowCount,
      meta: { args: scrubForbiddenAdminFields(args) },
      ipHash: authCtx.ipHash || '',
      cfColo: authCtx.cfColo || ''
    }).catch(() => {});

    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(safePayload, null, 2) }],
        structuredContent: safePayload
      }
    };
  } catch (err) {
    const msg = err?.message || 'Ops MCP tool execution failed';
    await recordAdminAuditEvent(db, {
      actorUserId: authCtx.actorId,
      actorEmail: authCtx.actorEmail || authCtx.actorId,
      actorType: authCtx.actorType,
      actorRole: authCtx.actorRole,
      accessMode: authCtx.accessMode,
      action: `ops_mcp:${toolName}`,
      targetType: 'mcp_tool',
      targetId: toolName,
      status: 'error',
      meta: { error: msg },
      ipHash: authCtx.ipHash || '',
      cfColo: authCtx.cfColo || ''
    }).catch(() => {});
    return {
      jsonrpc: '2.0',
      id,
      result: { isError: true, content: [{ type: 'text', text: msg }] }
    };
  }
}
