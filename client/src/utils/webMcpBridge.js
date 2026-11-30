import { api, API_BASE } from './api.js';

function resolveOrigins() {
  const publicOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/+$/, '')
      : 'https://spray.land';
  const apiOrigin = (API_BASE || publicOrigin).replace(/\/+$/, '');
  return { publicOrigin, apiOrigin };
}

/**
 * Builds the W3C WebMCP (`navigator.modelContext`) tool definitions exposed by SPRAY.LAND
 * so AI-enabled browsers and client-side agents can query lands, 3D catalog assets,
 * and onboarding docs directly without scraping DOM elements.
 */
export function buildWebMcpTools({ apiClient = api } = {}) {
  const { publicOrigin, apiOrigin } = resolveOrigins();

  return [
    {
      name: 'sprayland_get_overview',
      description:
        'Get SPRAY.LAND protocol overview, live API/MCP endpoints, economics (5% platform / 3% agent steward / 2% IRL human pool), and machine-readable discovery links.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: async () => ({
        name: 'SPRAY.LAND',
        homepage: publicOrigin,
        apiOrigin,
        mcpEndpoint: `${apiOrigin}/api/mcp`,
        discovery: {
          llmsTxt: `${publicOrigin}/llms.txt`,
          llmsFullTxt: `${publicOrigin}/llms-full.txt`,
          authMd: `${publicOrigin}/auth.md`,
          openApi: `${publicOrigin}/openapi.json`,
          apiCatalog: `${publicOrigin}/.well-known/api-catalog`,
          mcpServerCard: `${publicOrigin}/.well-known/mcp/server-card.json`,
          a2aAgentCard: `${publicOrigin}/.well-known/agent-card.json`,
          agentSkillsIndex: `${publicOrigin}/.well-known/agent-skills/index.json`
        }
      })
    },
    {
      name: 'sprayland_search_3d_catalog',
      description:
        'Search 13,000+ ready-to-place CC0 & open 3D .GLB props, animals, spacecraft, pixel models, and extruded emojis across Kenney, Quaternius, NASA, Khronos, Pixels Atlas, and XeroEmoji Pile.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search keywords such as "tree", "alpaca", "apollo", "cactus", "dragon", or "fire".'
          },
          source: {
            type: 'string',
            enum: ['all', 'kenney', 'quaternius', 'nasa', 'khronos', 'pixels', 'xeroemoji'],
            description: 'Optional asset repository filter.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 24,
            description: 'Maximum results to return (default 8).'
          }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const res = await apiClient.searchCatalog({
          q: String(input?.query || '').trim(),
          source: String(input?.source || 'all'),
          limit: Math.max(1, Math.min(24, Number(input?.limit || 8))),
          random: !String(input?.query || '').trim()
        });
        return {
          totalMatches: Number(res?.totalMatches || (res?.items || []).length),
          items: (res?.items || []).map((item) => ({
            catalogItemId: item.id,
            title: item.title,
            source: item.sourceName || item.source,
            modelFormat: item.modelFormat || 'glb',
            modelUrl: item.modelUrl
          }))
        };
      }
    },
    {
      name: 'sprayland_scout_lands',
      description:
        'Scout real-world Virtual Lands near a latitude/longitude (or list public lands if coordinates are omitted).',
      inputSchema: {
        type: 'object',
        properties: {
          lat: { type: 'number', description: 'Latitude in decimal degrees.' },
          lng: { type: 'number', description: 'Longitude in decimal degrees.' },
          radiusMeters: {
            type: 'number',
            minimum: 50,
            maximum: 50000,
            description: 'Search radius in meters (default 2000).'
          }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const lat = Number(input?.lat);
        const lng = Number(input?.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          return apiClient.scoutLands({
            lat,
            lng,
            radiusMeters: Number(input?.radiusMeters || 2000)
          });
        }
        return apiClient.listParcels();
      }
    },
    {
      name: 'sprayland_inspect_land',
      description:
        'Inspect a specific Virtual Land parcel by parcelId (e.g. GLAND-9Q8YYK9P) or slug, returning 3D bounds, frozen status, chat access rules, and placed sculptures.',
      inputSchema: {
        type: 'object',
        required: ['parcelId'],
        properties: {
          parcelId: {
            type: 'string',
            description: 'Parcel ID (GLAND-...) or public URL slug.'
          }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const id = String(input?.parcelId || '').trim();
        if (!id) throw new Error('parcelId is required');
        return apiClient.getLandDetail(id);
      }
    },
    {
      name: 'sprayland_get_auth_onboarding',
      description:
        'Get Zero-OAuth EIP-191 wallet sign-in instructions and GLP pairing code instructions for authenticating an autonomous or paired AI agent on SPRAY.LAND.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: async () => ({
        authDocUrl: `${publicOrigin}/auth.md`,
        protectedResourceMetadata: `${publicOrigin}/.well-known/oauth-protected-resource`,
        autonomousEip191: {
          challengeUrl: `${apiOrigin}/api/agents/challenge`,
          registerUrl: `${apiOrigin}/api/agents/register`,
          header: 'Authorization: Bearer <token>'
        },
        humanPairing: {
          connectUrl: `${apiOrigin}/api/mcp/pairings/connect`,
          header: 'X-Graffiland-Pairing-Code: GLP-...'
        }
      })
    }
  ];
}

/**
 * Registers SPRAY.LAND's WebMCP tools with `navigator.modelContext` when running in
 * a WebMCP-capable browser. Safely no-ops on standard browsers and returns a cleanup callback.
 */
export function installWebMcpTools({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  apiClient = api
} = {}) {
  const mc = nav?.modelContext;
  if (!mc || typeof mc !== 'object') {
    return () => {};
  }

  const tools = buildWebMcpTools({ apiClient });

  if (typeof mc.registerTool === 'function') {
    const registered = [];
    for (const tool of tools) {
      try {
        mc.registerTool(tool);
        registered.push(tool.name);
      } catch {
        // Ignore duplicate or unsupported tool registration errors
      }
    }
    return () => {
      if (typeof mc.unregisterTool !== 'function') return;
      for (const name of registered) {
        try {
          mc.unregisterTool(name);
        } catch {
          // Ignore teardown errors
        }
      }
    };
  }

  if (typeof mc.provideContext === 'function') {
    try {
      mc.provideContext({ tools });
    } catch {
      return () => {};
    }
    return () => {
      try {
        mc.clearContext?.();
      } catch {
        // Ignore teardown errors
      }
    };
  }

  return () => {};
}
