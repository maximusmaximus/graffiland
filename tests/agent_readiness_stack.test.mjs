import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import worker from '../worker/src/index.js';
import {
  AGENT_SKILL_DEFINITIONS,
  buildA2AAgentCard,
  buildAgentSkillMarkdown,
  buildAgentSkillsIndex,
  buildAiCatalogManifest,
  buildApiCatalogLinkset,
  buildAuthMd,
  buildDiscoveryLinkHeader,
  buildLlmsFullTxt,
  buildMcpServerCard,
  buildOAuthAuthorizationServerMetadata,
  buildOAuthProtectedResourceMetadata,
  buildOpenApiSpec,
  buildOpenSearchXml,
  buildRobotsTxt,
  buildSitemapXml,
  estimateMarkdownTokens,
  inspectWebBotAuthHeaders,
  sha256Hex,
  wantsMarkdownResponse
} from '../shared/agentDiscovery.mjs';
import { generateAgentDiscoveryFiles } from '../scripts/generate-agent-discovery.mjs';
import { installWebMcpTools } from '../client/src/utils/webMcpBridge.js';

const ROOT = path.resolve(process.cwd());
const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-agent-ready-'));
process.env.GRAFFILAND_DB_PATH = path.join(tmpDbDir, 'test.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDbDir, 'ipfs');
const { createAppServer } = await import('../server/index.mjs');

function makeMockWorkerEnv() {
  return {
    PUBLIC_URL: 'https://spray.land',
    SESSION_SECRET: 'test-session-secret-32-chars-minimum-001',
    WALLET_ENCRYPTION_KEY: 'test-wallet-enc-key-32-chars-minimum-001',
    DB: {
      prepare(sql) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (/COUNT\(\*\)/i.test(sql)) return { cnt: 2 };
            return { ok: 1 };
          },
          async all() {
            if (/FROM land_parcels/i.test(sql)) {
              return {
                results: [
                  {
                    parcel_id: 'GLAND-9Q8YYK9P',
                    slug: 'twin-palms',
                    custom_name: 'Twin Palms',
                    updated_at: '2026-11-28T10:00:00.000Z',
                    created_at: '2026-11-20T10:00:00.000Z'
                  }
                ]
              };
            }
            if (/FROM sculptures/i.test(sql)) {
              return {
                results: [{ id: 'sc-1', created_at: '2026-11-28T10:00:00.000Z' }]
              };
            }
            if (/FROM users/i.test(sql)) {
              return {
                results: [{ username: 'bigdog', created_at: '2026-11-25T10:00:00.000Z' }]
              };
            }
            return { results: [] };
          }
        };
      }
    }
  };
}

describe('IsItAgentReady Full Stack — Discovery, Headers, Markdown Negotiation, Skills & WebMCP', () => {
  let server;
  let baseUrl;

  before(async () => {
    const appBundle = createAppServer({ publishRateLimit: 100, mcpRateLimit: 300 });
    server = appBundle.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      fs.rmSync(tmpDbDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  test('1. Pure discovery builders emit compliant specs, SHA-256 skill digests, Content-Signal, and Markdown negotiation rules', async () => {
    const robots = buildRobotsTxt({ publicOrigin: 'https://spray.land' });
    assert.match(robots, /Content-Signal:\s*search=yes,\s*ai-input=yes,\s*ai-train=no/);
    assert.match(robots, /User-agent:\s*GPTBot/);
    assert.match(robots, /User-agent:\s*ClaudeBot/);
    assert.match(robots, /Sitemap:\s*https:\/\/spray\.land\/sitemap\.xml/);

    const sitemap = buildSitemapXml({
      publicOrigin: 'https://spray.land',
      parcels: [{ parcelId: 'GLAND-1', slug: 'twin-palms' }],
      sculptures: [{ id: 'sc-abc' }],
      profiles: [{ username: 'bigdog' }]
    });
    assert.match(sitemap, /https:\/\/spray\.land\/\?p=twin-palms/);
    assert.match(sitemap, /https:\/\/spray\.land\/\?sculpture=sc-abc/);
    assert.match(sitemap, /https:\/\/spray\.land\/\?u=bigdog/);

    const linkHeader = buildDiscoveryLinkHeader({
      publicOrigin: 'https://spray.land',
      apiOrigin: 'https://spray.land'
    });
    assert.match(linkHeader, /rel="api-catalog"/);
    assert.match(linkHeader, /rel="service-desc"/);
    assert.match(linkHeader, /rel="describedby"/);
    assert.match(linkHeader, /mcp\/server-card\.json/);
    assert.match(linkHeader, /agent-skills\/index\.json/);

    const catalog = buildApiCatalogLinkset();
    assert.ok(Array.isArray(catalog.linkset) && catalog.linkset.length >= 2);

    const openApi = buildOpenApiSpec();
    assert.equal(openApi.openapi, '3.1.0');
    assert.ok(openApi.paths['/api/mcp']);
    assert.ok(openApi.paths['/api/catalog/search']);
    assert.ok(openApi.components.securitySchemes.bearerAuth);

    const mcpCard = buildMcpServerCard();
    assert.match(mcpCard.$schema, /server-card\.schema\.json/);
    assert.ok(mcpCard.tools.length >= 10);
    assert.ok(mcpCard.remotes[0].url.endsWith('/api/mcp'));

    const a2aCard = buildA2AAgentCard();
    assert.equal(a2aCard.protocolVersion, '0.3.0');
    assert.ok(Array.isArray(a2aCard.skills) && a2aCard.skills.length >= 4);

    const skillsIdx = await buildAgentSkillsIndex({
      publicOrigin: 'https://spray.land',
      apiOrigin: 'https://graffiland-api.maxinfeld-artshow.workers.dev'
    });
    assert.match(skillsIdx.$schema, /agentskills\.io\/discovery\/0\.2\.0/);
    assert.equal(skillsIdx.skills.length, AGENT_SKILL_DEFINITIONS.length);
    for (const sk of skillsIdx.skills) {
      const md = buildAgentSkillMarkdown(sk.name, {
        publicOrigin: 'https://spray.land',
        apiOrigin: 'https://graffiland-api.maxinfeld-artshow.workers.dev'
      });
      const expectedDigest = `sha256:${await sha256Hex(md)}`;
      assert.equal(sk.digest, expectedDigest, `SHA-256 digest mismatch for ${sk.name}`);
    }

    assert.ok(buildAuthMd().includes('POST https://api.spray.land/api/agents/challenge'));
    assert.ok(buildLlmsFullTxt().includes('Complete MCP Tool Catalog'));
    assert.ok(buildOpenSearchXml().includes('OpenSearchDescription'));
    assert.ok(buildAiCatalogManifest().resources.mcpServerCard);
    assert.ok(buildOAuthProtectedResourceMetadata().resource_documentation.endsWith('/auth.md'));
    assert.ok(buildOAuthAuthorizationServerMetadata().token_endpoint.endsWith('/api/agents/register'));

    // Content negotiation must ignore normal browser Accept headers and trigger on text/markdown
    assert.equal(
      wantsMarkdownResponse('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'),
      false
    );
    assert.equal(wantsMarkdownResponse('text/markdown, text/html;q=0.8'), true);
    assert.equal(wantsMarkdownResponse('text/markdown'), true);
    assert.equal(wantsMarkdownResponse('text/html', 'md'), true);
    assert.ok(estimateMarkdownTokens('# Hello SPRAY.LAND') >= 4);

    const wba = inspectWebBotAuthHeaders({
      'Signature-Agent': '"https://bot.example"',
      'Signature-Input': 'sig1=("@authority");tag="web-bot-auth"',
      Signature: 'sig1=:AAAA:'
    });
    assert.equal(wba.present, true);
    assert.equal(wba.agent, 'https://bot.example');
    assert.equal(wba.isWebBotAuthTag, true);
  });

  test('2. Cloudflare Worker serves GET + HEAD across all discovery endpoints, Markdown negotiation, Link headers & 401 WWW-Authenticate', async () => {
    const env = makeMockWorkerEnv();
    const paths = [
      ['/robots.txt', 'text/plain'],
      ['/sitemap.xml', 'application/xml'],
      ['/llms.txt', 'text/markdown'],
      ['/llms-full.txt', 'text/markdown'],
      ['/auth.md', 'text/markdown'],
      ['/openapi.json', 'application/openapi+json'],
      ['/opensearch.xml', 'application/opensearchdescription+xml'],
      ['/.well-known/api-catalog', 'application/linkset+json'],
      ['/.well-known/mcp/server-card.json', 'application/json'],
      ['/.well-known/agent-card.json', 'application/json'],
      ['/.well-known/agent.json', 'application/json'],
      ['/.well-known/agent-skills/index.json', 'application/json'],
      ['/.well-known/agent-skills/scout-and-claim-land/SKILL.md', 'text/markdown'],
      ['/.well-known/ai-catalog.json', 'application/json'],
      ['/.well-known/oauth-protected-resource', 'application/json'],
      ['/.well-known/oauth-authorization-server', 'application/json']
    ];

    for (const [p, expectedMime] of paths) {
      const getRes = await worker.fetch(new Request(`https://api.spray.land${p}`), env);
      assert.equal(getRes.status, 200, `Worker GET ${p} must return 200`);
      assert.ok(
        (getRes.headers.get('Content-Type') || '').includes(expectedMime),
        `Worker GET ${p} Content-Type must include ${expectedMime}`
      );
      assert.ok(getRes.headers.get('Link'), `Worker GET ${p} must include RFC 8288 Link header`);
      assert.ok(
        getRes.headers.get('Content-Signal'),
        `Worker GET ${p} must include Content-Signal header`
      );

      const headRes = await worker.fetch(
        new Request(`https://api.spray.land${p}`, { method: 'HEAD' }),
        env
      );
      assert.equal(headRes.status, 200, `Worker HEAD ${p} must return 200`);
      assert.equal(await headRes.text(), '', `Worker HEAD ${p} body must be empty`);
    }

    // Dynamic sitemap includes mocked D1 parcel, sculpture, and user handle
    const smText = await (
      await worker.fetch(new Request('https://api.spray.land/sitemap.xml'), env)
    ).text();
    assert.match(smText, /\?p=twin-palms/);
    assert.match(smText, /\?sculpture=sc-1/);
    assert.match(smText, /\?u=bigdog/);

    // Markdown content negotiation on root with x-markdown-tokens + Vary: Accept + Web Bot Auth reflection
    const mdRes = await worker.fetch(
      new Request('https://api.spray.land/', {
        headers: {
          Accept: 'text/markdown',
          'Signature-Agent': '"https://agent.example"'
        }
      }),
      env
    );
    assert.equal(mdRes.status, 200);
    assert.match(mdRes.headers.get('Content-Type') || '', /text\/markdown/);
    assert.ok(Number(mdRes.headers.get('x-markdown-tokens')) > 20);
    assert.match(mdRes.headers.get('Vary') || '', /Accept/i);
    assert.equal(mdRes.headers.get('X-Web-Bot-Auth-Received'), 'https://agent.example');
    const mdBody = await mdRes.text();
    assert.match(mdBody, /SPRAY\.LAND/);
    assert.match(mdBody, /Twin Palms/);

    // 401 returns RFC 9728 WWW-Authenticate resource_metadata pointer
    const unauthRes = await worker.fetch(new Request('https://api.spray.land/api/auth/me'), env);
    assert.equal(unauthRes.status, 401);
    assert.match(
      unauthRes.headers.get('WWW-Authenticate') || '',
      /resource_metadata="https:\/\/api\.spray\.land\/\.well-known\/oauth-protected-resource"/
    );
  });

  test('3. Express server serves all discovery endpoints (GET + HEAD), live Markdown negotiation, matching skill digests & 401 WWW-Authenticate', async () => {
    const idxRes = await fetch(`${baseUrl}/.well-known/agent-skills/index.json`);
    assert.equal(idxRes.status, 200);
    assert.ok(idxRes.headers.get('Link'));
    assert.ok(idxRes.headers.get('Content-Signal'));
    const idx = await idxRes.json();
    assert.ok(idx.skills.length >= 4);

    for (const sk of idx.skills) {
      const skRes = await fetch(sk.url);
      assert.equal(skRes.status, 200);
      const raw = await skRes.text();
      const digest = `sha256:${crypto.createHash('sha256').update(raw, 'utf8').digest('hex')}`;
      assert.equal(sk.digest, digest, `Express skill digest must match served bytes for ${sk.name}`);
    }

    const catHead = await fetch(`${baseUrl}/.well-known/api-catalog`, { method: 'HEAD' });
    assert.equal(catHead.status, 200);
    assert.match(catHead.headers.get('Content-Type') || '', /application\/linkset\+json/);

    const mdHome = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/markdown' } });
    assert.equal(mdHome.status, 200);
    assert.match(mdHome.headers.get('Content-Type') || '', /text\/markdown/);
    assert.ok(Number(mdHome.headers.get('x-markdown-tokens')) > 20);
    assert.match(mdHome.headers.get('Vary') || '', /Accept/i);

    const unauth = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('WWW-Authenticate') || '', /oauth-protected-resource/);
  });

  test('4. Static Pages generator emits all discovery artifacts with byte-exact SHA-256 digests and client/index.html links them', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-pages-discovery-'));
    try {
      const files = await generateAgentDiscoveryFiles({
        outDir,
        publicOrigin: 'https://spray.land',
        apiOrigin: 'https://graffiland-api.maxinfeld-artshow.workers.dev'
      });
      assert.ok(files.includes('robots.txt'));
      assert.ok(files.includes('sitemap.xml'));
      assert.ok(files.includes('llms.txt'));
      assert.ok(files.includes('llms-full.txt'));
      assert.ok(files.includes('auth.md'));
      assert.ok(files.includes('openapi.json'));
      assert.ok(files.includes('opensearch.xml'));
      assert.ok(files.includes('.well-known/api-catalog'));
      assert.ok(files.includes('.well-known/mcp/server-card.json'));
      assert.ok(files.includes('.well-known/agent-card.json'));
      assert.ok(files.includes('.well-known/agent-skills/index.json'));
      assert.ok(files.includes('.well-known/ai-catalog.json'));
      assert.ok(files.includes('.well-known/oauth-protected-resource'));
      assert.ok(files.includes('.well-known/oauth-authorization-server'));

      const skillsIndex = JSON.parse(
        fs.readFileSync(path.join(outDir, '.well-known/agent-skills/index.json'), 'utf8')
      );
      for (const sk of skillsIndex.skills) {
        const diskBytes = fs.readFileSync(
          path.join(outDir, `.well-known/agent-skills/${sk.name}/SKILL.md`)
        );
        const diskHash = `sha256:${crypto.createHash('sha256').update(diskBytes).digest('hex')}`;
        assert.equal(sk.digest, diskHash, `Disk SHA-256 must match index.json for ${sk.name}`);
      }
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }

    const indexHtml = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8');
    assert.match(indexHtml, /rel="api-catalog"/);
    assert.match(indexHtml, /rel="service-desc"/);
    assert.match(indexHtml, /rel="describedby"/);
    assert.match(indexHtml, /application\/opensearchdescription\+xml/);
  });

  test('5. WebMCP bridge registers & executes browser tools on navigator.modelContext and cleanly unregisters', async () => {
    // No-op safely when navigator.modelContext is unavailable
    const noopCleanup = installWebMcpTools({ nav: {} });
    assert.equal(typeof noopCleanup, 'function');
    noopCleanup();

    // registerTool / unregisterTool API
    const toolsByName = new Map();
    const mockApi = {
      searchCatalog: async ({ q }) => ({
        totalMatches: 1,
        items: [
          {
            id: 'pixels:ginkgo_tree',
            title: `Match for ${q}`,
            source: 'pixels',
            sourceName: 'Pixels Atlas',
            modelFormat: 'glb',
            modelUrl: 'https://example.com/ginkgo.glb'
          }
        ]
      }),
      scoutLands: async ({ lat, lng }) => ({ lat, lng, parcels: [] }),
      listParcels: async () => ({ parcels: [] }),
      getLandDetail: async (id) => ({ parcel: { parcelId: id }, sculptures: [] }),
      queryLandsAnalytics: async (params) => ({ tier: 'public', params, lands: [] }),
      recommendLandSpots: async (params) => ({ tier: 'public', strategy: params.strategy || 'adjacent_to_popular', candidates: [] }),
      queryLandObjectsAnalytics: async () => ({ tier: 'public', objects: [] }),
      queryActivityAnalytics: async () => ({ tier: 'public', activities: [] })
    };

    const cleanup = installWebMcpTools({
      nav: {
        modelContext: {
          registerTool: (tool) => toolsByName.set(tool.name, tool),
          unregisterTool: (name) => toolsByName.delete(name)
        }
      },
      apiClient: mockApi
    });

    assert.equal(toolsByName.size, 15);
    const analyticsOut = await toolsByName
      .get('sprayland_query_lands_analytics')
      .execute({ sortBy: 'popularity_score' });
    assert.equal(analyticsOut.tier, 'public');
    const recOut = await toolsByName
      .get('sprayland_recommend_land_spots')
      .execute({ strategy: 'high_dwell_hangout' });
    assert.equal(recOut.strategy, 'high_dwell_hangout');
    const overview = await toolsByName.get('sprayland_get_overview').execute();
    assert.equal(overview.name, 'SPRAY.LAND');
    assert.ok(overview.discovery.mcpServerCard.endsWith('/.well-known/mcp/server-card.json'));
    assert.ok(overview.discovery.primitivesMd.endsWith('/primitives.md'));

    const searchOut = await toolsByName
      .get('sprayland_search_3d_catalog')
      .execute({ query: 'ginkgo', limit: 4 });
    assert.equal(searchOut.items[0].catalogItemId, 'pixels:ginkgo_tree');

    const landOut = await toolsByName
      .get('sprayland_inspect_land')
      .execute({ parcelId: 'GLAND-9Q8YYK9P' });
    assert.equal(landOut.parcel.parcelId, 'GLAND-9Q8YYK9P');

    const authOut = await toolsByName.get('sprayland_get_auth_onboarding').execute();
    assert.ok(authOut.autonomousEip191.challengeUrl.endsWith('/api/agents/challenge'));

    cleanup();
    assert.equal(toolsByName.size, 0);

    // provideContext / clearContext API fallback
    let provided = null;
    let cleared = 0;
    const cleanup2 = installWebMcpTools({
      nav: {
        modelContext: {
          provideContext: (ctx) => {
            provided = ctx;
          },
          clearContext: () => {
            cleared += 1;
          }
        }
      },
      apiClient: mockApi
    });
    assert.equal(provided?.tools?.length, 15);
    cleanup2();
    assert.equal(cleared, 1);
  });
});
