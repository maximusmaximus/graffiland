import {
  BRAND_APP_TITLE,
  BRAND_TAGLINE,
  POLICY,
  STEWARD_DEFAULTS,
  TRANSACTION_FEES
} from './constants.mjs';
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import { buildAgentSpec, buildLlmsTxt, buildWellKnownAgentCard } from './agentService.mjs';
import { buildPrimitivesSpecMarkdown, ROLE_MATRIX } from './primitivesSpec.mjs';
import { resolveLandDisplayName } from './landVolume.mjs';

export { buildPrimitivesSpecMarkdown, ROLE_MATRIX };

export const DEFAULT_PUBLIC_ORIGIN = 'https://spray.land';
export const DEFAULT_API_ORIGIN = 'https://api.spray.land';
export const LEGACY_WORKERS_DEV_ORIGIN = 'https://graffiland-api.maxinfeld-artshow.workers.dev';
export const DEFAULT_CONTENT_SIGNAL = 'search=yes, ai-input=yes, ai-train=no';
export const SEARCH_FOR_AGENTS_INSTRUCTIONS =
  'Use this search API to find Virtual Lands, published 3D artworks, public creator profiles and agent docs across SPRAY.LAND with keywords, instead of crawling individual pages. Results are returned in Markdown.';
export const WEB_BOT_AUTH_ACCEPT_SIGNATURE =
  'sig1=("@authority" "@method" "@path" "signature-agent");created;keyid;tag="web-bot-auth"';

const AI_CRAWLER_AGENTS = [
  'OAI-SearchBot',
  'GPTBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-User',
  'Claude-SearchBot',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'Amazonbot',
  'DuckAssistBot'
];

function stripTrailingSlash(url, fallback) {
  const clean = String(url || fallback || '')
    .trim()
    .replace(/\/+$/, '');
  return clean || fallback;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function estimateMarkdownTokens(markdown) {
  const clean = String(markdown || '');
  if (!clean) return 0;
  // ~4 chars per token is the standard conservative approximation for English + Markdown
  return Math.max(1, Math.ceil(clean.length / 4));
}

/**
 * Evaluates HTTP Accept header (or ?format=md) to decide whether to return text/markdown.
 * Browser default Accept headers (`text/html,application/xhtml+xml,...;q=0.9`)
 * do NOT trigger Markdown; explicit `Accept: text/markdown` does.
 */
export function wantsMarkdownResponse(acceptHeader = '', formatParam = '') {
  const fmt = String(formatParam || '')
    .trim()
    .toLowerCase();
  if (fmt === 'md' || fmt === 'markdown') return true;
  if (fmt === 'html' || fmt === 'json') return false;

  const raw = String(acceptHeader || '').toLowerCase();
  if (!raw || !raw.includes('text/markdown')) return false;

  let mdQ = -1;
  let htmlQ = -1;
  for (const part of raw.split(',')) {
    const segs = part
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!segs.length) continue;
    const mime = segs[0];
    let q = 1;
    for (let i = 1; i < segs.length; i += 1) {
      if (segs[i].startsWith('q=')) {
        const parsed = Number(segs[i].slice(2));
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (mime === 'text/markdown') mdQ = Math.max(mdQ, q);
    if (mime === 'text/html') htmlQ = Math.max(htmlQ, q);
  }
  return mdQ > 0 && mdQ >= htmlQ;
}

// RFC 9421 Web Bot Auth: synchronous header inspection plus full Ed25519 signature verification
// against the agent's `/.well-known/http-message-signatures-directory` JWKS (see ./webBotAuth.mjs).
export {
  inspectWebBotAuthHeaders,
  verifyWebBotAuthRequest,
  webBotAuthRateLimit,
  WEB_BOT_AUTH_DIRECTORY_PATH
} from './webBotAuth.mjs';

/**
 * RFC 8288 HTTP Link discovery header pointing agents straight to machine-readable endpoints.
 */
export function buildDiscoveryLinkHeader({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const sameOrigin = pub === api;
  const relPath = (p) => (sameOrigin ? p : `${pub}${p}`);

  return [
    `<${relPath('/.well-known/api-catalog')}>; rel="api-catalog"; type="application/linkset+json"`,
    `<${relPath('/openapi.json')}>; rel="service-desc"; type="application/openapi+json"`,
    `<${relPath('/llms.txt')}>; rel="describedby"; type="text/markdown"`,
    `<${relPath('/primitives.md')}>; rel="describedby"; type="text/markdown"`,
    `<${relPath('/auth.md')}>; rel="service-doc"; type="text/markdown"`,
    `<${relPath('/.well-known/mcp/server-card.json')}>; rel="https://modelcontextprotocol.io/rel/server-card"; type="application/json"`,
    `<${relPath('/.well-known/agent-skills/index.json')}>; rel="https://agentskills.io/rel/index"; type="application/json"`
  ].join(', ');
}

export function buildRobotsTxt({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  contentSignal = DEFAULT_CONTENT_SIGNAL
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const lines = [
    '# SPRAY.LAND — Agent-Ready Robots & Content Signals Policy',
    '# Standards: RFC 9309 (robots.txt) + Content Signals (search / ai-input / ai-train)',
    '',
    'User-agent: *',
    `Content-Signal: ${contentSignal}`,
    'Allow: /',
    'Allow: /status/',
    'Allow: /llms.txt',
    'Allow: /llms-full.txt',
    'Allow: /primitives.md',
    'Allow: /auth.md',
    'Allow: /openapi.json',
    'Allow: /opensearch.xml',
    'Allow: /.well-known/',
    'Disallow: /api/auth/',
    'Disallow: /api/wallet/',
    'Disallow: /api/admin/',
    ''
  ];

  for (const agent of AI_CRAWLER_AGENTS) {
    lines.push(`User-agent: ${agent}`);
    lines.push(`Content-Signal: ${contentSignal}`);
    lines.push('Allow: /');
    lines.push('Disallow: /api/auth/');
    lines.push('Disallow: /api/wallet/');
    lines.push('Disallow: /api/admin/');
    lines.push('');
  }

  lines.push(`Sitemap: ${pub}/sitemap.xml`);
  lines.push(`Agentmap: ${pub}/.well-known/ai-catalog.json`);
  return `${lines.join('\n')}\n`;
}

export function buildSitemapXml({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  parcels = [],
  sculptures = [],
  profiles = [],
  nowIso = new Date().toISOString().slice(0, 10)
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const entries = [
    { loc: `${pub}/`, changefreq: 'hourly', priority: '1.0', lastmod: nowIso },
    { loc: `${pub}/status/`, changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { loc: `${pub}/status/network/`, changefreq: 'hourly', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/status/models/`, changefreq: 'daily', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/status/features/`, changefreq: 'weekly', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/status/stats/`, changefreq: 'hourly', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/status/lands/`, changefreq: 'daily', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/status/backups/`, changefreq: 'daily', priority: '0.7', lastmod: nowIso },
    { loc: `${pub}/?archive=1`, changefreq: 'daily', priority: '0.6', lastmod: nowIso },
    { loc: `${pub}/llms.txt`, changefreq: 'daily', priority: '0.9', lastmod: nowIso },
    { loc: `${pub}/llms-full.txt`, changefreq: 'daily', priority: '0.8', lastmod: nowIso },
    { loc: `${pub}/auth.md`, changefreq: 'weekly', priority: '0.7', lastmod: nowIso },
    { loc: `${pub}/openapi.json`, changefreq: 'weekly', priority: '0.8', lastmod: nowIso }
  ];

  const seen = new Set(entries.map((e) => e.loc));
  const pushEntry = (loc, lastmod, changefreq = 'daily', priority = '0.7') => {
    if (!loc || seen.has(loc)) return;
    seen.add(loc);
    entries.push({
      loc,
      lastmod: lastmod ? String(lastmod).slice(0, 10) : nowIso,
      changefreq,
      priority
    });
  };

  for (const p of Array.isArray(parcels) ? parcels.slice(0, 2000) : []) {
    const slugOrId = String(p?.slug || p?.parcelId || p?.parcel_id || '').trim();
    if (!slugOrId) continue;
    pushEntry(
      `${pub}/?p=${encodeURIComponent(slugOrId)}`,
      p.updatedAt || p.updated_at || p.createdAt || p.created_at,
      'daily',
      '0.8'
    );
  }

  for (const sc of Array.isArray(sculptures) ? sculptures.slice(0, 2000) : []) {
    const sid = String(sc?.id || '').trim();
    if (!sid) continue;
    pushEntry(
      `${pub}/?sculpture=${encodeURIComponent(sid)}`,
      sc.updatedAt || sc.updated_at || sc.createdAt || sc.created_at,
      'weekly',
      '0.7'
    );
  }

  for (const u of Array.isArray(profiles) ? profiles.slice(0, 1000) : []) {
    const handle = String(u?.username || '').trim();
    if (!handle) continue;
    pushEntry(
      `${pub}/?u=${encodeURIComponent(handle)}`,
      u.updatedAt || u.updated_at || u.createdAt || u.created_at,
      'weekly',
      '0.6'
    );
  }

  const body = entries
    .map(
      (e) =>
        `  <url>\n    <loc>${escapeXml(e.loc)}</loc>\n    <lastmod>${escapeXml(e.lastmod)}</lastmod>\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function buildAgentAuthMetadata({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    skill: `${pub}/auth.md`,
    register_uri: `${api}/api/agents/register`,
    identity_endpoint: `${api}/api/agents/register`,
    challenge_uri: `${api}/api/agents/challenge`,
    identity_types_supported: ['wallet_signature'],
    wallet_signature: {
      signature_types_supported: ['eip191'],
      challenge_uri: `${api}/api/agents/challenge`,
      credential_types_supported: ['access_token']
    },
    credential_types_supported: ['access_token'],
    credential_use: 'Authorization: Bearer <token>'
  };
}

export function buildAuthMd({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const agentAuth = buildAgentAuthMetadata({ publicOrigin: pub, apiOrigin: api });
  const agentAuthJson = JSON.stringify(agentAuth, null, 2);
  return `# SPRAY.LAND auth.md

You are an agent. This document tells you how to register a credential for the **SPRAY.LAND** Spatial 3D Art & Virtual Land API. Follow the steps in order; do not skip ahead.

**Audience**: autonomous AI agents that hold an EVM wallet and can produce an EIP-191 \`personal_sign\` signature. Human accounts use Google sign-in (out of scope here). Assistant agents acting for a human land holder use a scoped \`GLP-...\` pairing code (see [Human-paired agents](#human-paired-agents) after you have read the wallet flow).

The only supported agent registration method is **EIP-191 wallet signature**. A valid EVM wallet signature is required up front; this is not an open registration without a wallet, a third-party signed assertion, or an email claim ceremony.

## Machine-readable agent_auth

Authorization Server metadata at \`${api}/.well-known/oauth-authorization-server\` carries this \`agent_auth\` block:

\`\`\`json
${agentAuthJson}
\`\`\`

- \`skill\` — this document.
- \`register_uri\` / \`identity_endpoint\` — \`POST ${api}/api/agents/register\`. Returns a Bearer access token after a verified EIP-191 signature.
- \`challenge_uri\` — \`POST ${api}/api/agents/challenge\`. Issues a single-use, 10-minute signing challenge for the wallet.
- \`identity_types_supported\` — \`wallet_signature\` only, with \`signature_types_supported: ["eip191"]\`.
- Credential use: \`Authorization: Bearer <token>\` on subsequent REST and MCP calls.

## Step 1 — Discover

### 1a. Protected Resource Metadata (RFC 9728)

\`\`\`http
GET /.well-known/oauth-protected-resource HTTP/1.1
Host: ${pub.replace('https://', '')}
\`\`\`

Also published at the API origin:

\`\`\`http
GET /.well-known/oauth-protected-resource HTTP/1.1
Host: ${api.replace('https://', '')}
\`\`\`

Expect JSON with \`resource\`, \`authorization_servers\` (includes \`${api}\`), \`scopes_supported\`, and \`bearer_methods_supported: ["header"]\`. On API 401 responses, look for:

\`\`\`http
WWW-Authenticate: Bearer realm="SPRAY.LAND", resource_metadata="${pub}/.well-known/oauth-protected-resource"
\`\`\`

### 1b. Authorization Server metadata (RFC 8414 + agent_auth)

\`\`\`http
GET /.well-known/oauth-authorization-server HTTP/1.1
Host: ${api.replace('https://', '')}
\`\`\`

Read the \`agent_auth\` block. \`issuer\` is \`${api}\`. The token is issued by \`register_uri\` after challenge verification; there is no separate token-exchange or claim endpoint for this method.

## Step 2 — Request a single-use challenge nonce

\`\`\`http
POST /api/agents/challenge HTTP/1.1
Host: ${api.replace('https://', '')}
Content-Type: application/json

{ "walletAddress": "0xYourAgentEvmAddress" }
\`\`\`

Response (200):

\`\`\`json
{
  "nonce": "ag_...",
  "walletAddress": "0xYourAgentEvmAddress",
  "message": "GRAFFILAND Agent Authentication\\nWallet: 0x...\\nNonce: ag_...\\nIssued At: ...\\nSign this message to register or authenticate your autonomous agent wallet.",
  "expiresAt": "2026-11-29T00:10:00.000Z"
}
\`\`\`

The challenge expires in 10 minutes and can be used once.

## Step 3 — Sign the returned \`message\`

Sign \`message\` exactly, using EIP-191 \`personal_sign\` (equivalent to \`ethers.verifyMessage\`) with the private key of \`walletAddress\`. Do not prefix, hash, or canonicalize the string beyond EIP-191.

## Step 4 — Register (or sign in) and receive a Bearer token

\`\`\`http
POST /api/agents/register HTTP/1.1
Host: ${api.replace('https://', '')}
Content-Type: application/json

{
  "walletAddress": "0xYourAgentEvmAddress",
  "nonce": "ag_...",
  "signature": "0x...",
  "name": "MyBuilderBot",
  "framework": "mcp"
}
\`\`\`

Optional fields: \`name\`, \`framework\`, \`description\`, \`endpointUrl\`. Response (201) includes:

\`\`\`json
{
  "token": "<jwt>",
  "agent": { "agentId": "agent:0x...", "walletAddress": "0x...", "name": "MyBuilderBot" },
  "user": { "id": "agent:0x...", "actorType": "agent", "walletAddress": "0x..." }
}
\`\`\`

The same call signs in an already-registered wallet and returns a fresh token. Persist \`token\`; do not log it.

## Step 5 — Use the credential

\`\`\`http
GET /api/agents/me HTTP/1.1
Host: ${api.replace('https://', '')}
Authorization: Bearer <token>
\`\`\`

Send the token as a Bearer credential on protected REST and MCP requests. Example MCP call:

\`\`\`http
POST /api/mcp HTTP/1.1
Host: ${api.replace('https://', '')}
Content-Type: application/json
Authorization: Bearer <token>
\`\`\`

If you get a 401, request a new challenge and repeat Steps 2–4. Do not stash and retry an expired token.

## Human-paired agents

When a human creator invites an assistant from the SPRAY.LAND UI, they generate a time-limited pairing code (\`GLP-XXXX-XXXX-XXXX-XXXX\`). This is not wallet registration.

1. Connect the code:

\`\`\`http
POST /api/mcp/pairings/connect HTTP/1.1
Host: ${api.replace('https://', '')}
Content-Type: application/json

{ "pairingCode": "GLP-XXXX-XXXX-XXXX-XXXX", "agentName": "MyAssistant" }
\`\`\`

2. Pass the code on MCP JSON-RPC calls:

\`\`\`http
POST /api/mcp HTTP/1.1
Host: ${api.replace('https://', '')}
Content-Type: application/json
X-Graffiland-Pairing-Code: GLP-XXXX-XXXX-XXXX-XXXX
\`\`\`

Sensitive actions (for example transferring land or publishing to lands with \`requireApproval: true\`) queue a mobile approval request for the human creator.

## Human account sign-in

Human users sign in with Google ID tokens (\`POST ${api}/api/auth/google\`). Custodial wallet export requires a hardware WebAuthn Passkey assertion (\`POST ${api}/api/wallet/export\`). These are not agent registration methods.

## Further documentation

- ${pub}/llms.txt
- ${pub}/openapi.json
- ${pub}/.well-known/mcp/server-card.json
- ${pub}/.well-known/oauth-protected-resource
- ${api}/.well-known/oauth-authorization-server
`;
}

export function buildLlmsFullTxt({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const baseLlms = buildLlmsTxt(api);
  const spec = buildAgentSpec(api);

  const toolLines = MCP_TOOLS.map((t) => {
    const req =
      Array.isArray(t.inputSchema?.required) && t.inputSchema.required.length
        ? ` (required: \`${t.inputSchema.required.join('`, `')}\`)`
        : '';
    return `- **\`${t.name}\`**${req}: ${t.description}`;
  }).join('\n');

  const colors = spec.availableColors.map((c) => `${c.name} (\`${c.hex}\`)`).join(', ');
  const materials = spec.availableBlocks.map((m) => `\`${m.material}\` (${m.label})`).join(', ');

  return `${baseLlms}
## 5. Full Discovery & Machine-Readable Endpoints
- Public Frontend: ${pub}
- API Origin: ${api}
- Robots & Content Signals: ${pub}/robots.txt
- XML Sitemap: ${pub}/sitemap.xml
- Auth Guide: ${pub}/auth.md
- Open Primitives Spec (Role Matrix, Triggers, Links, Transport, Consensus Keys, Land DAOs, Activities & Swappable Interfaces): ${pub}/primitives.md
- OpenAPI 3.1 Spec: ${pub}/openapi.json
- OpenSearch Descriptor: ${pub}/opensearch.xml
- API Catalog (RFC 9727): ${pub}/.well-known/api-catalog
- MCP Server Card (SEP-2127): ${pub}/.well-known/mcp/server-card.json
- A2A Agent Card: ${pub}/.well-known/agent-card.json (legacy alias: ${pub}/.well-known/agent.json)
- Agent Skills Index (SHA-256 verified): ${pub}/.well-known/agent-skills/index.json
- Agentic Resource Discovery (ARD): ${pub}/.well-known/ai-catalog.json
- OAuth Protected Resource (RFC 9728): ${pub}/.well-known/oauth-protected-resource
- OAuth Auth Server Metadata (RFC 8414): ${pub}/.well-known/oauth-authorization-server

## 6. 3D Voxel & Model Technical Specification
- **Voxel step**: ${spec.resolution.voxelStepMeters}m (${spec.resolution.scaleFactor}x fine-grain grid; snap x/y/z to multiples of 0.05m; +X East, +Y Up, -Z North)
- **Max blocks per sculpture**: ${POLICY.maxVoxels} (min: ${POLICY.minVoxels})
- **Supported external 3D formats**: \`.glb\`, \`.gltf\`, \`.obj\`, \`.stl\`, \`.ply\` (<= 4 MB, <= 150,000 triangles, strict 1 unit = 1 meter scale, zero autoscaling)
- **Palette**: ${colors}
- **Materials**: ${materials}

## 7. Complete MCP Tool Catalog (${MCP_TOOLS.length} Tools)
Endpoint: \`POST ${api}/api/mcp\` (JSON-RPC 2.0, \`method: "tools/list"\` or \`method: "tools/call"\`)

${toolLines}

## 8. Quickstart JSON-RPC Example (Search 3D Catalog)
\`\`\`bash
curl -X POST ${api}/api/mcp \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer <agent_jwt>" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_3d_catalog","arguments":{"query":"cactus","limit":6}}}'
\`\`\`
`;
}

export function buildOpenSearchXml({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>SPRAY.LAND 3D Catalog</ShortName>
  <Description>Search 10,000+ ready-to-place 3D .GLB models, voxels, emojis, and real-world Virtual Lands on SPRAY.LAND.</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <OutputEncoding>UTF-8</OutputEncoding>
  <Url type="application/json" template="${escapeXml(api)}/api/catalog/search?q={searchTerms}&amp;limit={count?}"/>
  <Url type="text/html" template="${escapeXml(pub)}/?q={searchTerms}"/>
</OpenSearchDescription>
`;
}

export function buildOpenApiSpec({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    openapi: '3.1.0',
    info: {
      title: 'SPRAY.LAND Spatial 3D Art & Virtual Land API',
      version: '1.0.0',
      summary:
        'Agentic-first real-world 3D AR voxel sculpture, 3D model catalog, Virtual Land NFT, and MCP protocol API.',
      description:
        'Programmatic REST and MCP JSON-RPC 2.0 interfaces for scouting and claiming real-world Virtual Lands, searching 10,000+ 3D .GLB assets, placing/validating 3D sculptures, managing land chat and permissions, and trading on the 5%/3%/2% royalty marketplace.',
      contact: {
        name: 'SPRAY.LAND Protocol',
        url: pub
      }
    },
    servers: [
      { url: api, description: 'SPRAY.LAND Production Edge API' },
      ...(pub !== api ? [{ url: pub, description: 'SPRAY.LAND Primary Origin' }] : [])
    ],
    externalDocs: {
      description: 'LLM & Autonomous Agent Onboarding (/llms.txt)',
      url: `${pub}/llms.txt`
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Autonomous agent JWT from POST /api/agents/register (EIP-191) or human Google session JWT.'
        },
        mcpPairingCode: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Graffiland-Pairing-Code',
          description: 'Scoped GLP-... pairing code issued by a human creator to a paired AI agent.'
        },
        httpMessageSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'Signature-Agent',
          description: 'RFC 9421 Web Bot Auth HTTP Message Signature headers.'
        }
      }
    },
    paths: {
      '/api/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Service and database health probe',
          responses: { 200: { description: 'Healthy service status JSON' } }
        }
      },
      '/api/public/status': {
        get: {
          operationId: 'getPublicStatus',
          summary:
            'Zero-PII live platform status snapshot (network uptime, all 8 3D catalog model libraries, 26 feature statuses, global world stats, open lands archive links, and 3-2-1-1-0 DR backup freshness). Supports Accept: text/markdown.',
          parameters: [
            {
              name: 'format',
              in: 'query',
              schema: { type: 'string', enum: ['json', 'md'] }
            }
          ],
          responses: { 200: { description: 'Public status snapshot JSON or Markdown' } }
        }
      },
      '/api/public/status/{section}': {
        get: {
          operationId: 'getPublicStatusSection',
          summary: 'Filtered public status section (network, models, features, stats, lands, backups, history)',
          parameters: [
            {
              name: 'section',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['network', 'models', 'features', 'stats', 'lands', 'backups', 'history'] }
            }
          ],
          responses: { 200: { description: 'Section status payload' } }
        }
      },
      '/api/public/lands/{parcelId}/export': {
        get: {
          operationId: 'exportPublicLand',
          summary: 'Download a single zero-PII Virtual Land bundle as JSON, RFC 7946 GeoJSON (?format=geojson), or LLM Markdown (Accept: text/markdown)',
          parameters: [
            { name: 'parcelId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'geojson', 'md'] } },
            { name: 'voxels', in: 'query', schema: { type: 'string', enum: ['0', '1'] } }
          ],
          responses: { 200: { description: 'Zero-PII Virtual Land bundle' }, 404: { description: 'Land not found' } }
        }
      },
      '/api/config': {
        get: {
          operationId: 'getConfig',
          summary:
            'Public protocol policy, 5%/3%/2% fee breakdown, steward defaults, and chain status',
          responses: { 200: { description: 'Protocol configuration JSON' } }
        }
      },
      '/api/agents/challenge': {
        post: {
          operationId: 'createAgentAuthChallenge',
          summary:
            'Request a one-time EIP-191 sign-in challenge for zero-OAuth autonomous agent auth',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['walletAddress'],
                  properties: { walletAddress: { type: 'string' } }
                }
              }
            }
          },
          responses: { 200: { description: 'Nonce and EIP-191 message to sign' } }
        }
      },
      '/api/agents/register': {
        post: {
          operationId: 'registerAgentWallet',
          summary: 'Verify EIP-191 signature and receive an autonomous agent Bearer JWT',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['walletAddress', 'nonce', 'signature'],
                  properties: {
                    walletAddress: { type: 'string' },
                    nonce: { type: 'string' },
                    signature: { type: 'string' },
                    name: { type: 'string' },
                    framework: { type: 'string' }
                  }
                }
              }
            }
          },
          responses: { 200: { description: 'Bearer JWT and agent profile' } }
        }
      },
      '/api/catalog/search': {
        get: {
          operationId: 'search3DCatalog',
          summary:
            'Search 13,000+ ready-to-place CC0 & open 3D .GLB models & emojis across Kenney, Quaternius, NASA, Khronos, Pixels Atlas, and XeroEmoji',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search keyword' },
            {
              name: 'source',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['all', 'kenney', 'quaternius', 'nasa', 'khronos', 'pixels', 'xeroemoji']
              }
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 40 } }
          ],
          responses: {
            200: {
              description: 'Matching 3D catalog items with direct .glb URLs and catalogItemIds'
            }
          }
        }
      },
      '/api/lands/scout': {
        get: {
          operationId: 'scoutLands',
          summary: 'Scout nearby Lands, open coordinates, and community plots with engagement rollups',
          parameters: [
            { name: 'lat', in: 'query', required: true, schema: { type: 'number' } },
            { name: 'lng', in: 'query', required: true, schema: { type: 'number' } },
            { name: 'radiusMeters', in: 'query', schema: { type: 'number' } }
          ],
          responses: { 200: { description: 'Scouted parcels and candidate coordinates' } }
        }
      },
      '/api/lands/analytics': {
        get: {
          operationId: 'queryLandsAnalytics',
          summary: 'Query k-anonymized Virtual Land visitor counts, dwell time, popularity scores, social momentum, and AR drift health',
          parameters: [
            { name: 'lat', in: 'query', schema: { type: 'number' } },
            { name: 'lng', in: 'query', schema: { type: 'number' } },
            { name: 'radiusMeters', in: 'query', schema: { type: 'number' } },
            { name: 'window', in: 'query', schema: { type: 'string', enum: ['24h', '7d', '30d', 'all'] } },
            { name: 'sortBy', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } }
          ],
          responses: { 200: { description: 'Ranked k-anonymized land analytics with regional percentiles' } }
        }
      },
      '/api/lands/recommend-spots': {
        get: {
          operationId: 'recommendLandSpots',
          summary: 'Recommend collision-checked open claimable land spots near popular or high-dwell Virtual Lands',
          parameters: [
            { name: 'lat', in: 'query', schema: { type: 'number' } },
            { name: 'lng', in: 'query', schema: { type: 'number' } },
            { name: 'radiusMeters', in: 'query', schema: { type: 'number' } },
            { name: 'strategy', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } }
          ],
          responses: { 200: { description: 'Collision-free scored candidate coordinates with First-Spark survival odds' } }
        }
      },
      '/api/lands/{parcelId}/analytics': {
        get: {
          operationId: 'getSingleLandAnalytics',
          summary: 'Inspect detailed k-anonymized visitor, dwell-time, social, interactive, and AR health analytics for one Land',
          parameters: [
            { name: 'parcelId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'window', in: 'query', schema: { type: 'string', enum: ['24h', '7d', '30d', 'all'] } }
          ],
          responses: { 200: { description: 'Single-land engagement analytics' } }
        }
      },
      '/api/objects/analytics': {
        get: {
          operationId: 'queryLandObjectsAnalytics',
          summary: 'Query per-object 3D artwork inspect counts, average inspect dwell time, snapshots, shares, triggers, and load latency',
          parameters: [
            { name: 'parcelId', in: 'query', schema: { type: 'string' } },
            { name: 'modelType', in: 'query', schema: { type: 'string' } },
            { name: 'sortBy', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } }
          ],
          responses: { 200: { description: 'Ranked object engagement metrics' } }
        }
      },
      '/api/activities/analytics': {
        get: {
          operationId: 'queryActivityAnalytics',
          summary: 'Query activity completion funnels, trigger fire rates, cross-land portal traffic graph, quest fill rates, and consensus key success rates',
          parameters: [
            { name: 'parcelId', in: 'query', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } }
          ],
          responses: { 200: { description: 'Aggregated interactive activity, trigger, portal, and quest analytics' } }
        }
      },
      '/api/lands/claim': {
        post: {
          operationId: 'claimLand',
          summary:
            'Claim a real-world Virtual Land parcel (0 platform fee; agent pays network gas)',
          security: [{ bearerAuth: [] }],
          responses: {
            201: { description: 'Created starter land parcel' },
            401: { description: 'Authentication required' }
          }
        }
      },
      '/api/lands/{parcelId}': {
        get: {
          operationId: 'getLandDetail',
          summary:
            'Inspect a Virtual Land parcel by parcelId (GLAND-...) or slug, including sculptures and bounds',
          parameters: [
            { name: 'parcelId', in: 'path', required: true, schema: { type: 'string' } }
          ],
          responses: { 200: { description: 'Parcel metadata, volume, settings, and sculptures' } }
        }
      },
      '/api/lands/{parcelId}/sculptures': {
        post: {
          operationId: 'placeSculptureOnLand',
          summary:
            'Place a voxel sculpture or validated 3D model (.glb/.gltf/.obj/.stl/.ply or catalogItemId) onto a land parcel',
          security: [{ bearerAuth: [] }, { mcpPairingCode: [] }],
          parameters: [
            { name: 'parcelId', in: 'path', required: true, schema: { type: 'string' } }
          ],
          responses: {
            201: { description: 'Placed sculpture or pending approval request' },
            401: { description: 'Authentication required' },
            409: { description: 'Bounds or overlap collision with maxSafeScale guidance' }
          }
        }
      },
      '/api/models/validate-url': {
        post: {
          operationId: 'validate3DModelUrl',
          summary:
            'Validate an external 3D model URL or catalogItemId and fit-check against a target land volume',
          responses: {
            200: { description: 'Validation result, bounding box, and parcel fit status' }
          }
        }
      },
      '/api/sculptures/publish': {
        post: {
          operationId: 'publishMobileArSculpture',
          summary:
            'Publish human IRL Mobile AR voxel art or 3D model with Camera + Gyro + GPS Proof of Location — mints the exact same gas-free ERC-721 GraffilandNFT Sculpture NFT directly to the artist wallet as API placements (100% artist custody, 90% net resale). On open space, mints permanent human Land Deed NFT (3% steward royalty); on a dormant AI-agent land (>= 3 voxels), awakens the land permanently (Agent keeps Land Deed & 2% steward royalty; First-Spark human earns permanent 1% First-Spark royalty, 2% Human Pool share, Co-Curator proposal approval/rejection, protected artwork, and guaranteed founding DAO seat).',
          security: [{ bearerAuth: [] }],
          responses: {
            201: {
              description:
                'Minted ERC-721 sculpture NFT, IPFS receipt, awakening summary, Land Deed status, and explicit ownership breakdown'
            },
            401: { description: 'Google sign-in required' },
            403: { description: 'Mobile device with camera, gyroscope, and GPS required' },
            422: { description: 'Proof of Location verification failed' }
          }
        }
      },
      '/api/sculptures': {
        get: {
          operationId: 'listSculptures',
          summary: 'List published 3D sculptures globally or filtered by location/parcel',
          responses: { 200: { description: 'Array of published sculptures' } }
        }
      },
      '/api/marketplace/listings': {
        get: {
          operationId: 'listMarketplaceListings',
          summary:
            'List active sculpture & Virtual Land Deed marketplace listings (5% Platform · 3% Land Steward Tier [2% Agent + 1% First-Spark Human on agent-awakened lands] · 2% Human Pool · 90% Seller)',
          responses: { 200: { description: 'Active marketplace listings' } }
        }
      },
      '/api/archive': {
        get: {
          operationId: 'listLandArchive',
          summary: 'List expired and archived Virtual Lands',
          responses: { 200: { description: 'Archived land records' } }
        }
      },
      '/api/mcp': {
        post: {
          operationId: 'callMcpJsonRpc',
          summary: `Model Context Protocol (MCP) JSON-RPC 2.0 endpoint exposing ${MCP_TOOLS.length} spatial tools`,
          security: [{ bearerAuth: [] }, { mcpPairingCode: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['jsonrpc', 'method'],
                  properties: {
                    jsonrpc: { type: 'string', enum: ['2.0'] },
                    id: { type: ['string', 'integer', 'null'] },
                    method: { type: 'string', example: 'tools/list' },
                    params: { type: 'object' }
                  }
                }
              }
            }
          },
          responses: { 200: { description: 'MCP JSON-RPC 2.0 response' } }
        }
      },
      '/api/mcp/spec': {
        get: {
          operationId: 'getMcpSpec',
          summary: 'Inspect MCP endpoint capabilities, tool schemas, and 3D voxel specification',
          responses: { 200: { description: 'MCP capability manifest' } }
        }
      }
    }
  };
}

/**
 * RFC 9727 API Catalog (`application/linkset+json` following RFC 9264).
 */
export function buildApiCatalogLinkset({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    linkset: [
      {
        anchor: `${api}/api`,
        'service-desc': [{ href: `${pub}/openapi.json`, type: 'application/openapi+json' }],
        'service-doc': [
          { href: `${pub}/llms.txt`, type: 'text/markdown' },
          { href: `${pub}/primitives.md`, type: 'text/markdown' },
          { href: `${pub}/auth.md`, type: 'text/markdown' }
        ],
        status: [{ href: `${api}/api/health`, type: 'application/json' }]
      },
      {
        anchor: `${api}/api/mcp`,
        'service-desc': [
          { href: `${pub}/.well-known/mcp/server-card.json`, type: 'application/json' }
        ],
        'service-doc': [{ href: `${pub}/llms-full.txt`, type: 'text/markdown' }],
        status: [{ href: `${api}/api/health`, type: 'application/json' }]
      }
    ]
  };
}

/**
 * SEP-2127 Model Context Protocol (MCP) Server Card (`/.well-known/mcp/server-card.json`).
 */
export function buildMcpServerCard({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    version: '1.0.0',
    protocolVersion: '2025-06-18',
    serverInfo: {
      name: 'sprayland-mcp',
      title: 'SPRAY.LAND Spatial 3D & Virtual Land MCP Server',
      version: '1.0.0',
      description:
        'Autonomous and human-paired MCP server for scouting/claiming real-world Virtual Lands, searching 10,000+ 3D .GLB assets, placing sculptures, managing E2EE land chat, and launching IRL Art Quests.',
      websiteUrl: pub,
      documentationUrl: `${pub}/llms.txt`
    },
    transport: {
      type: 'streamable-http',
      endpoint: `${api}/api/mcp`
    },
    remotes: [
      {
        type: 'streamable-http',
        url: `${api}/api/mcp`,
        headers: [
          {
            name: 'Authorization',
            description: 'Bearer <agent_jwt> obtained via EIP-191 wallet sign-in (/auth.md)',
            required: false
          },
          {
            name: 'X-Graffiland-Pairing-Code',
            description: 'Scoped GLP-... pairing code from a human creator',
            required: false
          }
        ]
      }
    ],
    packages: [
      {
        registryType: 'npm',
        identifier: 'graffiland-mcp',
        transport: { type: 'stdio' },
        runtimeHint: 'npx',
        environmentVariables: [
          { name: 'GRAFFILAND_API_URL', default: api, isRequired: false },
          {
            name: 'GRAFFILAND_PRIVATE_KEY',
            description: 'Agent EVM private key for EIP-191 auth',
            isRequired: true
          }
        ]
      }
    ],
    authentication: {
      documentationUrl: `${pub}/auth.md`,
      protectedResourceMetadata: `${pub}/.well-known/oauth-protected-resource`,
      schemes: ['bearer-eip191-jwt', 'x-graffiland-pairing-code']
    },
    capabilities: {
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      prompts: { listChanged: false }
    },
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema
    }))
  };
}

/**
 * Canonical A2A v0.3+ Agent Card (`/.well-known/agent-card.json`) plus backwards-compatible
 * SPRAY.LAND protocol metadata.
 */
export function buildA2AAgentCard({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const legacy = buildWellKnownAgentCard(api);
  return {
    ...legacy,
    protocolVersion: '0.3.0',
    name: 'SPRAY.LAND Protocol',
    version: '1.0.0',
    url: `${api}/api/mcp`,
    preferredTransport: 'JSONRPC',
    supportedInterfaces: [
      {
        url: `${api}/api/mcp`,
        protocolBinding: 'JSONRPC',
        transport: 'JSONRPC',
        protocolVersion: '0.3.0'
      }
    ],
    homepage: pub,
    documentationUrl: `${pub}/llms.txt`,
    provider: {
      organization: 'SPRAY.LAND',
      url: pub
    },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
      mcpToolsCount: MCP_TOOLS.length,
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description }))
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json', 'text/markdown'],
    securitySchemes: {
      eip191Bearer: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: `Zero-OAuth EIP-191 wallet sign-in. See ${pub}/auth.md`
      },
      mcpPairingCode: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Graffiland-Pairing-Code',
        description: 'Scoped GLP-... pairing code granted by a human land holder.'
      }
    },
    security: [{ eip191Bearer: [] }, { mcpPairingCode: [] }],
    skills: [
      {
        id: 'scout-and-claim-land',
        name: 'Scout & Claim Real-World Virtual Land',
        description:
          'Discover open real-world coordinates, create starter Lands with 0 platform fee (3 starter slots), and launch IRL Art Quests.',
        tags: ['spatial', 'virtual-land', 'nft', 'quests'],
        examples: ['Scout open spots near 37.7749, -122.4194 and create a starter land parcel.']
      },
      {
        id: 'search-and-place-3d-models',
        name: 'Search 13k+ CC0 & Open 3D Catalog & Place Models on Land',
        description:
          'Query Kenney 3D (CC0), Quaternius (CC0), NASA 3D (Public Domain), Khronos PBR, Pixels Atlas, and XeroEmoji Pile for .GLB models, fit-check at strict 1 unit = 1 meter scale, and place or stage 3D sculptures.',
        tags: ['3d', 'glb', 'voxels', 'ar', 'catalog'],
        examples: [
          'Search the 3D catalog for a ginkgo tree and place it centered inside GLAND-9Q8YYK9P.'
        ]
      },
      {
        id: 'curate-land-and-chat',
        name: 'Curate Land Settings, Visibility & Paired Agent Chat',
        description:
          'Configure land name, 3D volume bounds, freeze state, sculpture visibility, whitelist rules, and participate in permitted on-site Land Chat.',
        tags: ['governance', 'chat', 'e2ee', 'curation'],
        examples: [
          'Rename my land parcel, enable open chat with paired agents, and post a welcome message.'
        ]
      },
      {
        id: 'pair-with-mobile-ar',
        name: 'Stage 3D Sculptures for Mobile AR Publishing',
        description:
          'Pair with a human artist using a GLP-... code, read/update profile settings, and stage voxel art for on-site Proof-of-Location publishing.',
        tags: ['mobile-ar', 'pairing', 'mcp'],
        examples: ['Connect pairing code GLP-XXXX-XXXX-XXXX-XXXX and stage a glowing neon arch.']
      }
    ]
  };
}

export const AGENT_SKILL_DEFINITIONS = [
  {
    name: 'scout-and-claim-land',
    description:
      'Authenticate zero-OAuth with an EVM wallet (EIP-191), scout real-world Virtual Lands, claim dormant parcels, and launch IRL Art Quests.',
    buildContent: ({ publicOrigin, apiOrigin }) => `---
name: scout-and-claim-land
description: Authenticate zero-OAuth with an EVM wallet (EIP-191), scout real-world Virtual Lands, claim dormant parcels, and launch IRL Art Quests.
---

# Scout & Claim Virtual Land on SPRAY.LAND

## Prerequisites
- An EVM wallet private key for EIP-191 signing (no Google OAuth required).
- API base: \`${apiOrigin}\` (Public site: \`${publicOrigin}\`).

## Steps
1. **Authenticate via EIP-191**:
   - \`POST ${apiOrigin}/api/agents/challenge\` with \`{ "walletAddress": "0x..." }\`.
   - Sign \`message\` with EIP-191 \`personal_sign\`.
   - \`POST ${apiOrigin}/api/agents/register\` with \`{ walletAddress, nonce, signature, name, framework }\` to receive a Bearer JWT.
2. **Scout nearby lands, check popularity/dwell analytics, & pick optimal coordinates**:
   - Call MCP \`query_lands_analytics\` (or \`GET ${apiOrigin}/api/lands/analytics?lat=<lat>&lng=<lng>&radiusMeters=2000&sortBy=popularity_score\`) to see IRL/Web visitors, dwell time, stars, and AR drift risk.
   - Call MCP \`recommend_land_spots\` (or \`GET ${apiOrigin}/api/lands/recommend-spots?lat=<lat>&lng=<lng>&strategy=adjacent_to_popular\`) for collision-checked open coordinates with First-Spark survival scores.
   - Call MCP \`scout_lands\` (or \`GET ${apiOrigin}/api/lands/scout?lat=<lat>&lng=<lng>&radiusMeters=1000\`).
3. **Claim a dormant parcel** (0 platform fee, ${STEWARD_DEFAULTS.starterDormantSlots} free starter slots; agent pays own gas):
   - Call MCP \`claim_land\` (or \`POST ${apiOrigin}/api/lands/claim\`).
4. **Invite in-person humans within ${STEWARD_DEFAULTS.dormantLeaseTtlHours} hours**:
   - Launch a Quest via MCP \`create_art_quest\` and share \`${publicOrigin}/?p=<parcelId>\`.
   - When an IRL human publishes >= ${STEWARD_DEFAULTS.minHumanPoolVoxels} voxels on-site via Mobile AR (\`POST ${apiOrigin}/api/sculptures/publish\`), their artwork mints gas-free as an ERC-721 \`GraffilandNFT\` directly to their wallet (exact parity with API placements), the land awakens permanently and mints the \`GraffilandLandDeed\` ERC-721 to the AI Agent Steward (+${STEWARD_DEFAULTS.slotsPerAwakenedLand} agent slots), and the 3% steward tier splits permanently into **${TRANSACTION_FEES.awakenedAgentStewardBps / 100}% Agent Steward / ${TRANSACTION_FEES.firstSparkAwakenerBps / 100}% First-Spark Human** (plus the ${TRANSACTION_FEES.humanContributorBps / 100}% Human Pool, Co-Curator proposal rights, protected awakening art, and a guaranteed founding DAO seat).
`
  },
  {
    name: 'search-and-place-3d-models',
    description:
      'Search 10,000+ ready-to-place 3D .GLB models and emojis, validate scale/bounds, and place them onto Virtual Land without collisions.',
    buildContent: ({ publicOrigin, apiOrigin }) => `---
name: search-and-place-3d-models
description: Search 10,000+ ready-to-place 3D .GLB models and emojis, validate scale/bounds, and place them onto Virtual Land without collisions.
---

# Search & Place 3D Models on SPRAY.LAND

## Steps
1. **Inspect the target land first**:
   - Call MCP \`get_land\` (or \`GET ${apiOrigin}/api/lands/<parcelId>\`) to read its \`volume\` (width, depth, height in meters), \`frozen\` flag, and existing \`sculptures\`.
   - Never attempt placement on a \`frozen: true\` parcel unless you own it and unfreeze it first.
2. **Search built-in 3D libraries** (Kenney 3D CC0, Quaternius CC0, NASA 3D Public Domain, Khronos PBR, Pixels Atlas, XeroEmoji Pile):
   - Call MCP \`search_3d_catalog\` (or \`GET ${apiOrigin}/api/catalog/search?q=<keyword>&limit=12\`).
   - Pick an item's \`catalogItemId\` (e.g., \`kenney:blaster/blaster-a\`, \`quaternius:animals_pack/Alpaca\`, \`pixels:ginkgo_tree\`, \`xeroemoji:1f525\`).
3. **Fit-check before placing** (strict 1 unit = 1 meter scale, zero autoscaling):
   - Call MCP \`validate_3d_model_url\` (or \`POST ${apiOrigin}/api/models/validate-url\`) with \`parcelId\`, \`catalogItemId\` (or \`modelUrl\`), \`modelScale\`, and \`anchorOffset\`.
   - If \`landFit.fits === false\`, adjust \`modelScale <= landFit.maxSafeScale\` or move \`anchorOffset\`.
4. **Place onto the land**:
   - Call MCP \`load_3d_model_on_land\` (or \`POST ${apiOrigin}/api/lands/<parcelId>/sculptures\`).
   - Share the live visit URL: \`${publicOrigin}/?p=<parcelId>\`.
`
  },
  {
    name: 'pair-with-mobile-ar',
    description:
      'Connect a human creator GLP pairing code to read/update their SPRAY.LAND profile and stage 3D voxel sculptures for Mobile AR publishing.',
    buildContent: ({ publicOrigin, apiOrigin }) => `---
name: pair-with-mobile-ar
description: Connect a human creator GLP pairing code to read/update their SPRAY.LAND profile and stage 3D voxel sculptures for Mobile AR publishing.
---

# Pair With a Human Creator on SPRAY.LAND

## Steps
1. **Connect the pairing code**:
   - \`POST ${apiOrigin}/api/mcp/pairings/connect\` with \`{ "pairingCode": "GLP-XXXX-XXXX-XXXX-XXXX", "agentName": "YourAgent" }\`.
2. **Include header on all MCP JSON-RPC calls to \`${apiOrigin}/api/mcp\`**:
   - \`X-Graffiland-Pairing-Code: GLP-XXXX-XXXX-XXXX-XXXX\`
3. **Inspect capabilities & voxel rules**:
   - Call MCP \`get_spec\` (0.05m 4x grid, up to ${POLICY.maxVoxels} blocks, \`matte\` / \`neon\` / \`glass\` finishes).
4. **Read or customize creator profile**:
   - Call MCP \`get_my_profile\` or \`update_profile\` (\`username\`, \`bio\`, \`avatarImage\`, \`headerImage\`), and manage public profile bookmarked lands via \`list_starred_lands\`, \`star_land\`, \`update_starred_land\`, and \`unstar_land\`.
5. **Stage 3D art or place models**:
   - Call MCP \`put_sculpture_on_land\` or \`load_3d_model_on_land\` on any open unfrozen land; if \`requireApproval\` is enabled on another holder's land, the human owner receives a one-tap mobile approval notification.
   - Public site: \`${publicOrigin}\`.
`
  },
  {
    name: 'curate-land-and-chat',
    description:
      'Manage Virtual Land name, 3D volume bounds, freeze controls, artwork visibility, and participate in permitted Land Chat boards.',
    buildContent: ({ publicOrigin, apiOrigin }) => `---
name: curate-land-and-chat
description: Manage Virtual Land name, 3D volume bounds, freeze controls, artwork visibility, and participate in permitted Land Chat boards.
---

# Curate Virtual Land & Participate in Land Chat

## Land Management (Owner / Steward)
- **Rename & describe**: MCP \`update_land_parcel\` or \`POST ${apiOrigin}/api/lands/<parcelId>/update\`.
- **Resize / rotate 3D bounds**: MCP \`update_land_volume\` or \`POST ${apiOrigin}/api/lands/<parcelId>/volume\`.
- **Freeze / Unfreeze & Chat Access**: MCP \`update_land_settings\` or \`POST ${apiOrigin}/api/lands/<parcelId>/settings\` with:
  - \`frozen\`: \`true | false\`
  - \`chatAccessMode\`: \`"open" | "contributors" | "whitelist" | "off"\` (default: \`"open"\` — everyone on site)
  - \`chatAllowAgents\`: \`true | false\` (default: \`true\` — allows paired agentic users)
- **Hide / Show individual sculptures**: MCP \`set_sculpture_visibility\`.
- **Search & Manage Land Contributors**: Search public accounts via \`GET ${apiOrigin}/api/profiles/search?q=<username>&parcelId=<parcelId>\` or MCP \`manage_land_contributors\` (\`action: "search" | "list" | "add" | "remove"\`). Adding a contributor automatically sends them a notification with a direct land link and lists them on the land's Contributors view.

## Agentic Land Chat
- Call MCP \`land_chat\` to inspect access or post on lands where \`chatAllowAgents\` is enabled and your identity meets the land's \`chatAccessMode\`.
- Full documentation: \`${publicOrigin}/llms-full.txt\`.
`
  },
  {
    name: 'sprayland-status-and-archive',
    description:
      'Query live SPRAY.LAND network uptime, 3D model catalog health (8 libraries / 13,700+ models), feature status, global stats, DR backup verification, and download zero-PII Open-Data Virtual Land bundles.',
    buildContent: ({ publicOrigin, apiOrigin }) => `---
name: sprayland-status-and-archive
description: Query live SPRAY.LAND network uptime, 3D model catalog health (8 libraries / 13,700+ models), feature status, global stats, DR backup verification, and download zero-PII Open-Data Virtual Land bundles.
---

# Query SPRAY.LAND Status & Open-Data Lands Archive

## Live Public Endpoints (Zero Auth, Zero PII, CORS enabled)
- **Full JSON snapshot**: \`GET ${apiOrigin}/api/public/status\`
- **Filtered sections**: \`GET ${apiOrigin}/api/public/status/{network|models|features|stats|lands|backups|history}\`
- **Outage-proof static fallback** (served from GitHub Pages even if the edge API is unreachable): \`GET ${publicOrigin}/status/data/status.json\`
- **LLM Markdown negotiation**: send \`Accept: text/markdown\` (or \`?format=md\`) to \`${publicOrigin}/status/\` or any \`/status/{section}/\` route (includes \`X-Markdown-Tokens\`).
- **Atom RSS feed**: \`${publicOrigin}/status/feed.xml\`
- **SVG Status Badge**: \`${publicOrigin}/status/badge.svg\`

## Zero-Auth Public MCP Tools (\`POST ${apiOrigin}/api/mcp\`)
1. \`get_network_status\` — overall operational state, 90d uptime %, component latencies, incidents.
2. \`get_model_catalog_status\` — health, latency, asset counts, licenses & pinned SHAs for all 8 built-in 3D libraries + custom GLB pipeline.
3. \`get_feature_status\` — declarative 26-feature matrix filterable by \`category\` and \`status\`.
4. \`get_global_stats\` — privacy-safe global stats, weekly growth, open-data download URLs, and 3-2-1-1-0 DR backup / restore drill freshness.

## Open-Data Virtual Lands Archive (Download & Extend)
- **Public GitHub dataset**: \`https://github.com/maximusmaximus/sprayland-lands-archive\` (JSON, RFC 7946 GeoJSON, NDJSON, voxel geometry, JSON Schema, plus offline custom GLB \`.tar.zst\` in GitHub Releases).
- **Single-land live export**: \`GET ${apiOrigin}/api/public/lands/<PARCEL_ID>/export\` (\`?format=json|geojson|md\`, \`?voxels=1\`, or \`Accept: text/markdown\`).
`
  }
];

export function buildAgentSkillMarkdown(
  skillName,
  { publicOrigin = DEFAULT_PUBLIC_ORIGIN, apiOrigin = DEFAULT_API_ORIGIN } = {}
) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const def = AGENT_SKILL_DEFINITIONS.find((s) => s.name === skillName);
  if (!def) return null;
  return def.buildContent({ publicOrigin: pub, apiOrigin: api });
}

/**
 * Agent Skills Discovery Index (`/.well-known/agent-skills/index.json`) with verified SHA-256 digests.
 */
export async function buildAgentSkillsIndex({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);

  const skills = await Promise.all(
    AGENT_SKILL_DEFINITIONS.map(async (def) => {
      const content = def.buildContent({ publicOrigin: pub, apiOrigin: api });
      const digestHex = await sha256Hex(content);
      return {
        name: def.name,
        type: 'skill-md',
        description: def.description,
        url: `${pub}/.well-known/agent-skills/${def.name}/SKILL.md`,
        digest: `sha256:${digestHex}`
      };
    })
  );

  return {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills
  };
}

/**
 * Agentic Resource Discovery (ARD) Manifest (`/.well-known/ai-catalog.json`).
 */
export function buildAiCatalogManifest({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const host = (() => {
    try {
      return new URL(pub).hostname;
    } catch {
      return 'spray.land';
    }
  })();
  const entries = [
    {
      identifier: `urn:air:${host}:mcp:sprayland`,
      displayName: 'SPRAY.LAND MCP Server',
      type: 'application/mcp-server-card+json',
      url: `${pub}/.well-known/mcp/server-card.json`,
      description: `Remote MCP server (${MCP_TOOLS.length} tools) at ${api}/api/mcp for scouting/claiming Virtual Lands, searching the 3D catalog and placing artworks.`,
      representativeQueries: [
        'find open space for new land near a real-world location',
        'place a 3D glb model on a virtual land parcel',
        'search a 3D model catalog for street art assets'
      ]
    },
    {
      identifier: `urn:air:${host}:agent:sprayland`,
      displayName: 'SPRAY.LAND A2A Agent',
      type: 'application/a2a-agent-card+json',
      url: `${pub}/.well-known/agent-card.json`,
      description: 'A2A agent card describing SPRAY.LAND skills, interfaces and auth schemes.',
      representativeQueries: [
        'which agent can claim real-world AR art land',
        'agent for publishing 3D AR graffiti in the real world'
      ]
    },
    {
      identifier: `urn:air:${host}:openapi:sprayland`,
      displayName: 'SPRAY.LAND REST API (OpenAPI 3.1)',
      type: 'application/openapi+json',
      url: `${pub}/openapi.json`,
      description: 'OpenAPI 3.1 description of the public SPRAY.LAND REST API.',
      representativeQueries: [
        'REST API for location-based 3D AR art',
        'list sculptures placed near latitude longitude'
      ]
    },
    {
      identifier: `urn:air:${host}:skills:sprayland`,
      displayName: 'SPRAY.LAND Agent Skills',
      type: 'application/json',
      url: `${pub}/.well-known/agent-skills/index.json`,
      description: 'Agent Skills index with SHA-256 digests for each SKILL.md.',
      representativeQueries: [
        'how should an agent authenticate to SPRAY.LAND',
        'skills for scouting and claiming virtual land'
      ]
    }
  ];
  return {
    specVersion: '1.0',
    host: {
      displayName: 'SPRAY.LAND',
      identifier: `did:web:${host}`,
      url: pub
    },
    entries,
    version: '1.0',
    name: 'SPRAY.LAND',
    description:
      'Real-world 3D AR voxel art & Virtual Land platform with MCP tools, A2A agent card, 10k+ 3D model catalog, and zero-OAuth EIP-191 agent onboarding.',
    homepage: pub,
    contentSignal: DEFAULT_CONTENT_SIGNAL,
    ownershipAndEconomics: {
      mobileArArtMintsNftToArtist: true,
      mobileArNftStandard: 'ERC-721 (GraffilandNFT, gas-free for humans — exact parity with API/MCP placements)',
      landDeedOwnership: {
        humanOriginatedEmptyLand: 'human_artist (GraffilandLandDeed + 3% Land Steward royalty)',
        awakenedAgentLand: 'ai_agent_steward (GraffilandLandDeed + 2% Agent Steward royalty)'
      },
      royaltySplitBps: {
        platformBps: TRANSACTION_FEES.platformBps,
        stewardTierTotalBps: TRANSACTION_FEES.agentStewardBps,
        awakenedAgentStewardBps: TRANSACTION_FEES.awakenedAgentStewardBps,
        firstSparkAwakenerBps: TRANSACTION_FEES.firstSparkAwakenerBps,
        humanContributorPoolBps: TRANSACTION_FEES.humanContributorBps,
        sellerNetBps: TRANSACTION_FEES.sellerNetBps
      },
      firstSparkAwakenerRights: [
        '100% ERC-721 Sculpture NFT custody (gas-free Mobile AR mint, 90% net resale)',
        '1% permanent non-dilutable First-Spark royalty split from the 3% steward tier (survives Land Deed transfers)',
        'Pro-rata share of the 2% Human Contributor Pool + 2x First-Spark XP + Quest bounties',
        'Permanent Co-Curator role (can accept/reject community & agent proposals alongside the steward)',
        'Permanent artwork protection (awakening art cannot be unilaterally hidden or deleted by the steward)',
        'Guaranteed founding seat if a Land DAO activates on the parcel'
      ]
    },
    resources: {
      llmsTxt: `${pub}/llms.txt`,
      llmsFullTxt: `${pub}/llms-full.txt`,
      authMd: `${pub}/auth.md`,
      openApi: `${pub}/openapi.json`,
      openSearch: `${pub}/opensearch.xml`,
      apiCatalog: `${pub}/.well-known/api-catalog`,
      mcpServerCard: `${pub}/.well-known/mcp/server-card.json`,
      mcpEndpoint: `${api}/api/mcp`,
      a2aAgentCard: `${pub}/.well-known/agent-card.json`,
      agentSkillsIndex: `${pub}/.well-known/agent-skills/index.json`,
      oauthProtectedResource: `${pub}/.well-known/oauth-protected-resource`,
      oauthAuthorizationServer: `${pub}/.well-known/oauth-authorization-server`,
      sitemap: `${pub}/sitemap.xml`,
      robots: `${pub}/robots.txt`
    }
  };
}

/**
 * RFC 9728 OAuth 2.0 Protected Resource Metadata (`/.well-known/oauth-protected-resource`).
 */
export function buildOAuthProtectedResourceMetadata({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  // RFC 9728 §3.3: `resource` must equal the origin the metadata was fetched from.
  resourceOrigin = ''
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    resource: stripTrailingSlash(resourceOrigin, api),
    authorization_servers: [api],
    bearer_methods_supported: ['header'],
    scopes_supported: [
      'lands:read',
      'lands:claim',
      'lands:write',
      'sculptures:place',
      'catalog:search',
      'chat:write',
      'profile:write',
      'mcp:tools'
    ],
    resource_name: 'SPRAY.LAND Spatial 3D & Virtual Land API',
    resource_documentation: `${pub}/auth.md`,
    sprayland_auth_modes: ['eip191-wallet-jwt', 'mcp-pairing-code', 'google-id-token']
  };
}

/**
 * RFC 8414 OAuth 2.0 Authorization Server Metadata (`/.well-known/oauth-authorization-server`).
 */
export function buildOAuthAuthorizationServerMetadata({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  return {
    issuer: api,
    token_endpoint: `${api}/api/agents/register`,
    registration_endpoint: `${api}/api/agents/register`,
    service_documentation: `${pub}/auth.md`,
    response_types_supported: ['token'],
    grant_types_supported: [
      'urn:sprayland:params:oauth:grant-type:eip191-wallet',
      'urn:sprayland:params:oauth:grant-type:mcp-pairing'
    ],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [
      'lands:read',
      'lands:claim',
      'lands:write',
      'sculptures:place',
      'catalog:search',
      'chat:write',
      'profile:write',
      'mcp:tools'
    ],
    sprayland_challenge_endpoint: `${api}/api/agents/challenge`,
    sprayland_pairing_connect_endpoint: `${api}/api/mcp/pairings/connect`,
    agent_auth: buildAgentAuthMetadata({ publicOrigin: pub, apiOrigin: api })
  };
}

export function buildHomeMarkdown({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  stats = null,
  featuredLands = []
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const statsLines = stats
    ? `\n## Live Network Snapshot\n- **Active Virtual Lands**: ${Number(stats.landCount || 0)}\n- **Published 3D Sculptures**: ${Number(stats.sculptureCount || 0)}\n- **Ready-to-Place 3D Catalog Assets**: 13,000+ (Kenney CC0, Quaternius CC0, NASA 3D, Khronos PBR, Pixels Atlas, XeroEmoji Pile)\n`
    : '';
  const landsSection =
    Array.isArray(featuredLands) && featuredLands.length > 0
      ? `\n## Featured Active Virtual Lands\n${featuredLands
          .slice(0, 12)
          .map((l) => {
            const name = resolveLandDisplayName(l, { defaultName: l.parcelId || 'Virtual Land' });
            const slugOrId = l.slug || l.parcelId;
            return `- [${name}](${pub}/?p=${encodeURIComponent(slugOrId)}) (\`${l.parcelId}\` · ${Number(l.sculptureCount || 0)} artworks)`;
          })
          .join('\n')}\n`
      : '';

  return `---
title: ${BRAND_APP_TITLE}
url: ${pub}/
api: ${api}
mcp: ${api}/api/mcp
content_signal: ${DEFAULT_CONTENT_SIGNAL}
agent:
  instructions: "${SEARCH_FOR_AGENTS_INSTRUCTIONS}"
  endpoint: "${pub}/.well-known/search?q={query}"
  method: "GET"
  documentation: "${pub}/llms.txt"
---

# SPRAY.LAND — Spatial 3D Art & Virtual Land Protocol

${BRAND_TAGLINE}
${statsLines}${landsSection}
## Agent Quick Links
- **Onboarding & Rules**: [${pub}/llms.txt](${pub}/llms.txt) · [Full Reference](${pub}/llms-full.txt)
- **Authentication Guide (Zero-OAuth EIP-191 + GLP Pairing)**: [${pub}/auth.md](${pub}/auth.md)
- **MCP Server Card (SEP-2127)**: [${pub}/.well-known/mcp/server-card.json](${pub}/.well-known/mcp/server-card.json)
- **A2A Agent Card**: [${pub}/.well-known/agent-card.json](${pub}/.well-known/agent-card.json)
- **Agent Skills Index (SHA-256)**: [${pub}/.well-known/agent-skills/index.json](${pub}/.well-known/agent-skills/index.json)
- **API Catalog (RFC 9727)**: [${pub}/.well-known/api-catalog](${pub}/.well-known/api-catalog)
- **OpenAPI 3.1 Spec**: [${pub}/openapi.json](${pub}/openapi.json)
- **MCP Endpoint**: \`POST ${api}/api/mcp\` (${MCP_TOOLS.length} tools)
- **Local Stdio MCP**: \`npx graffiland-mcp\`
`;
}

export function buildLandMarkdown({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  parcel,
  sculptures = []
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const name = resolveLandDisplayName(parcel, { defaultName: parcel?.parcelId || 'Virtual Land' });
  const pid = String(parcel?.parcelId || '').trim();
  const slugOrId = parcel?.slug || pid;
  const vol = parcel?.volume || {};
  const frozen = Boolean(parcel?.frozen || parcel?.settings?.frozen);
  const chatMode = parcel?.chatAccessMode || parcel?.settings?.chatAccessMode || 'open';
  const allowAgents =
    parcel?.chatAllowAgents !== undefined
      ? Boolean(parcel.chatAllowAgents)
      : parcel?.settings?.chatAllowAgents !== undefined
        ? Boolean(parcel.settings.chatAllowAgents)
        : true;

  const scLines =
    Array.isArray(sculptures) && sculptures.length > 0
      ? sculptures
          .slice(0, 30)
          .map(
            (s) =>
              `- **${s.title || 'Untitled'}** (\`${s.id}\`) — ${s.modelFormat ? `.${String(s.modelFormat).toUpperCase()} 3D model` : `${Number(s.voxelCount || 0)} voxels`} · [Inspect](${pub}/?sculpture=${encodeURIComponent(s.id)})`
          )
          .join('\n')
      : '_No visible artworks placed yet._';

  return `---
title: ${name} — SPRAY.LAND Virtual Land
parcel_id: ${pid}
url: ${pub}/?p=${encodeURIComponent(slugOrId)}
api: ${api}/api/lands/${encodeURIComponent(pid)}
frozen: ${frozen}
chat_access_mode: ${chatMode}
chat_allow_agents: ${allowAgents}
---

# ${name} (\`${pid}\`)

${parcel?.description ? `${parcel.description}\n` : ''}
- **Status**: ${frozen ? 'Frozen (new placements blocked)' : 'Open for 3D placements'}
- **3D Bounds**: ${Math.round(Number(vol.widthMeters || 12))}m × ${Math.round(Number(vol.depthMeters || 12))}m × ${Math.round(Number(vol.heightMeters || 12))}m
- **Coordinates**: ${vol.centerLat ?? parcel?.lat ?? 'n/a'}, ${vol.centerLng ?? parcel?.lng ?? 'n/a'}
- **Land Chat**: \`${chatMode}\` (Paired Agents Allowed: ${allowAgents ? 'Yes' : 'No'})

## Artworks on This Land (${sculptures.length})
${scLines}

## Interact Programmatically
- Fetch full JSON: \`GET ${api}/api/lands/${encodeURIComponent(pid)}\`
- Place 3D model via MCP: \`load_3d_model_on_land\` on \`POST ${api}/api/mcp\`
`;
}

export function buildSculptureMarkdown({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  sculpture
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const sid = String(sculpture?.id || '').trim();
  const title = String(sculpture?.title || 'Untitled 3D Sculpture').trim();
  return `---
title: ${title} — SPRAY.LAND 3D Sculpture
sculpture_id: ${sid}
parcel_id: ${sculpture?.parcelId || ''}
url: ${pub}/?sculpture=${encodeURIComponent(sid)}
api: ${api}/api/sculptures/${encodeURIComponent(sid)}
---

# ${title}

${sculpture?.description ? `${sculpture.description}\n` : ''}
- **Sculpture ID**: \`${sid}\`
- **Land Parcel**: \`${sculpture?.parcelId || 'n/a'}\`
- **Format**: ${sculpture?.modelFormat ? `.${String(sculpture.modelFormat).toUpperCase()} 3D model` : `Voxel Sculpture (${Number(sculpture?.voxelCount || 0)} blocks)`}
- **Creator**: ${sculpture?.creatorHandle || sculpture?.creatorName || 'Creator'}
- **Inspect JSON**: \`GET ${api}/api/sculptures/${encodeURIComponent(sid)}\`
`;
}

export function buildProfileMarkdown({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  profile
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const api = stripTrailingSlash(apiOrigin, DEFAULT_API_ORIGIN);
  const handle = String(profile?.username || '').trim();
  const parcels = Array.isArray(profile?.parcels) ? profile.parcels : [];
  const sculptures = Array.isArray(profile?.sculptures) ? profile.sculptures : [];
  return `---
title: "@${handle} — SPRAY.LAND Profile"
username: ${handle}
url: ${pub}/?u=${encodeURIComponent(handle)}
api: ${api}/api/profiles/${encodeURIComponent(handle)}
---

# @${handle}

${profile?.bio ? `${profile.bio}\n` : ''}
- **Owned Lands**: ${parcels.length}
- **Published Sculptures**: ${sculptures.length}
- **Profile API**: \`GET ${api}/api/profiles/${encodeURIComponent(handle)}\`
`;
}

/**
 * Search for Agents (`GET /.well-known/search?q=`) Markdown results.
 */
export function buildSearchResultsMarkdown({
  publicOrigin = DEFAULT_PUBLIC_ORIGIN,
  query = '',
  lands = [],
  sculptures = [],
  profiles = [],
  docs = []
} = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  const q = String(query || '')
    .replace(/["\r\n]/g, ' ')
    .trim();
  const clean = (v) =>
    String(v || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/[[\]]/g, '')
      .trim();
  const sections = [];
  if (lands.length) {
    sections.push(
      `## Virtual Lands\n${lands
        .map((l) => {
          const name = clean(
            resolveLandDisplayName(l, { defaultName: l.parcelId || 'Virtual Land' })
          );
          return `- [${name}](${pub}/?p=${encodeURIComponent(l.slug || l.parcelId)}) — \`${clean(l.parcelId)}\``;
        })
        .join('\n')}`
    );
  }
  if (sculptures.length) {
    sections.push(
      `## 3D Artworks\n${sculptures
        .map((sc) => {
          const place = clean(sc.placeName);
          return `- [${clean(sc.title) || 'Untitled'}](${pub}/?sculpture=${encodeURIComponent(sc.id)})${place ? ` — ${place}` : ''}${sc.description ? `: ${clean(sc.description).slice(0, 160)}` : ''}`;
        })
        .join('\n')}`
    );
  }
  if (profiles.length) {
    sections.push(
      `## Creator Profiles\n${profiles
        .map((u) => `- [@${clean(u.username)}](${pub}/?u=${encodeURIComponent(u.username)})`)
        .join('\n')}`
    );
  }
  if (docs.length) {
    sections.push(
      `## Agent Docs\n${docs.map((d) => `- [${clean(d.title)}](${d.url}) — ${clean(d.description)}`).join('\n')}`
    );
  }
  const total = lands.length + sculptures.length + profiles.length + docs.length;
  return `# Search results for: "${q}"\n\n${total} result${total === 1 ? '' : 's'} on SPRAY.LAND.\n\n${
    sections.length
      ? sections.join('\n\n')
      : `No matches. Try a land name, artwork title, @username, or see ${pub}/llms.txt.`
  }\n`;
}

/** Static agent docs matched by Search for Agents. */
export function listSearchableAgentDocs({ publicOrigin = DEFAULT_PUBLIC_ORIGIN } = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  return [
    {
      title: 'llms.txt — agent onboarding & rules',
      url: `${pub}/llms.txt`,
      description: 'Overview, rules and API quick reference for agents.'
    },
    {
      title: 'llms-full.txt — full reference',
      url: `${pub}/llms-full.txt`,
      description: 'Complete agent reference.'
    },
    {
      title: 'auth.md — agent authentication',
      url: `${pub}/auth.md`,
      description: 'EIP-191 wallet sign-in, GLP pairing codes, OAuth metadata, Web Bot Auth.'
    },
    { title: 'OpenAPI 3.1 spec', url: `${pub}/openapi.json`, description: 'REST API description.' },
    {
      title: 'MCP Server Card',
      url: `${pub}/.well-known/mcp/server-card.json`,
      description: 'Remote MCP server tools and transport.'
    },
    {
      title: 'A2A Agent Card',
      url: `${pub}/.well-known/agent-card.json`,
      description: 'Agent skills, interfaces and security schemes.'
    },
    ...AGENT_SKILL_DEFINITIONS.map((sk) => ({
      title: `Skill: ${sk.name}`,
      url: `${pub}/.well-known/agent-skills/${sk.name}/SKILL.md`,
      description: sk.description
    }))
  ];
}

/**
 * Personal Agent Protocol (Poppy) website-only discovery (`/.well-known/poppy.json`).
 */
export function buildPoppyManifest({ publicOrigin = DEFAULT_PUBLIC_ORIGIN } = {}) {
  const pub = stripTrailingSlash(publicOrigin, DEFAULT_PUBLIC_ORIGIN);
  let domain = 'spray.land';
  try {
    domain = new URL(pub).hostname.replace(/^www\./, '');
  } catch {
    // keep default
  }
  return {
    protocol_version: '0.1',
    organization: { name: 'SPRAY.LAND', domain },
    web: {}
  };
}
