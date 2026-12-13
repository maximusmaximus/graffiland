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
          primitivesMd: `${publicOrigin}/primitives.md`,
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
        'Scout real-world Lands near a latitude/longitude (or list public lands if coordinates are omitted).',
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
        'Inspect a specific Land parcel by parcelId (e.g. GLAND-9Q8YYK9P) or slug, returning 3D bounds, frozen status, chat access rules, and placed sculptures.',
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
    },
    {
      name: 'sprayland_list_triggers_and_links',
      description: 'List active Triggers and Surface Links (including Media preview metadata) attached to a Land or 3D Object.',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string', description: 'Target Land ID (e.g. GLAND-9Q9P1).' },
          sculptureId: { type: 'string', description: 'Optional 3D Object ID filter.' }
        },
        required: ['parcelId']
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const parcelId = String(input?.parcelId || '').trim();
        if (!parcelId) throw new Error('parcelId is required');
        const [triggers, links] = await Promise.all([
          apiClient.listTriggers(parcelId, { sculptureId: input?.sculptureId || '' }),
          apiClient.listLinks(parcelId, { sculptureId: input?.sculptureId || '' })
        ]);
        return { parcelId, triggers: triggers?.triggers || [], links: links?.links || [] };
      }
    },
    {
      name: 'sprayland_list_proposals',
      description: 'Inspect typed Land proposal queues (edit, trigger, link, transport, dao_config, dao_treasury, activity).',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string' },
          queueType: { type: 'string' },
          status: { type: 'string' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.listProposals(input || {})
    },
    {
      name: 'sprayland_get_land_dao',
      description: 'Inspect Land DAO status, quorum preset, member participation stats, presence rules, and Robinhood Chain treasury ledger.',
      inputSchema: {
        type: 'object',
        properties: { parcelId: { type: 'string' } },
        required: ['parcelId']
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const parcelId = String(input?.parcelId || '').trim();
        if (!parcelId) throw new Error('parcelId is required');
        return apiClient.getLandDao(parcelId);
      }
    },
    {
      name: 'sprayland_get_consensus_status',
      description: 'Check PII-minimized Physical Object Consensus Key multi-camera status on a Land.',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string' },
          keyObjectId: { type: 'string' },
          sessionId: { type: 'string' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.getConsensusStatus(input || {})
    },
    {
      name: 'sprayland_list_activity_templates',
      description: 'List the 7 playable starter spray-activity-v1 templates (Discovery, Collection, Transport, Chat Unlock, Build, Physical Key, Hand/Physics Blueprint).',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          difficulty: { type: 'string' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.listActivityTemplates(input || {})
    },
    {
      name: 'sprayland_list_activities',
      description: 'List published Activities & Games across Lands.',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string' },
          category: { type: 'string' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.listActivities(input || {})
    },
    {
      name: 'sprayland_query_lands_analytics',
      description:
        'Query privacy-safe (k-anonymized) Virtual Land analytics: IRL/Web visitors, total/avg/median dwell time, popularity score, stars, shares, chat velocity, and coarse AR drift health.',
      inputSchema: {
        type: 'object',
        properties: {
          lat: { type: 'number' },
          lng: { type: 'number' },
          radiusMeters: { type: 'number' },
          window: { type: 'string', enum: ['24h', '7d', '30d', 'all'] },
          sortBy: { type: 'string' },
          limit: { type: 'integer' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.queryLandsAnalytics(input || {})
    },
    {
      name: 'sprayland_recommend_land_spots',
      description:
        'Get collision-checked open claimable land spot recommendations near popular or high-dwell Virtual Lands with First-Spark survival odds and AR drift avoidance.',
      inputSchema: {
        type: 'object',
        properties: {
          lat: { type: 'number' },
          lng: { type: 'number' },
          nearParcelId: { type: 'string' },
          radiusMeters: { type: 'number' },
          strategy: {
            type: 'string',
            enum: [
              'adjacent_to_popular',
              'high_dwell_hangout',
              'rising_corridor',
              'open_contribution_hubs',
              'awakening_rescue'
            ]
          },
          limit: { type: 'integer' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.recommendLandSpots(input || {})
    },
    {
      name: 'sprayland_query_land_objects_analytics',
      description:
        'Query per-object 3D sculpture inspect views, average inspect dwell time, snapshots, shares, triggers, and load latency.',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string' },
          modelType: { type: 'string' },
          sortBy: { type: 'string' },
          limit: { type: 'integer' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.queryLandObjectsAnalytics(input || {})
    },
    {
      name: 'sprayland_query_activity_analytics',
      description:
        'Query Activity completion funnels, Trigger fire counts & unlock rates, Portal click traffic graph, Quest fill rates, and Consensus Key success rates.',
      inputSchema: {
        type: 'object',
        properties: {
          parcelId: { type: 'string' },
          category: { type: 'string' },
          limit: { type: 'integer' }
        }
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => apiClient.queryActivityAnalytics(input || {})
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
