import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildLlmsTxt, buildWellKnownAgentCard } from '../shared/agentService.mjs';
import {
  AGENT_SKILL_DEFINITIONS,
  buildA2AAgentCard,
  buildAgentSkillMarkdown,
  buildAgentSkillsIndex,
  buildAiCatalogManifest,
  buildApiCatalogLinkset,
  buildAuthMd,
  buildLlmsFullTxt,
  buildMcpServerCard,
  buildOAuthAuthorizationServerMetadata,
  buildOAuthProtectedResourceMetadata,
  buildOpenApiSpec,
  buildOpenSearchXml,
  buildPoppyManifest,
  buildPrimitivesSpecMarkdown,
  buildRobotsTxt,
  buildSitemapXml,
  DEFAULT_API_ORIGIN,
  DEFAULT_CONTENT_SIGNAL,
  DEFAULT_PUBLIC_ORIGIN
} from '../shared/agentDiscovery.mjs';

function writeUtf8Lf(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const normalized = String(content).replace(/\r\n/g, '\n');
  fs.writeFileSync(filePath, normalized, 'utf8');
}

/**
 * Generates static agent-readiness manifests into `outDir` (e.g. `dist/`)
 * so static hosting (GitHub Pages / Cloudflare Pages) serves every discovery
 * endpoint cleanly on the primary domain (`https://spray.land`).
 */
export async function generateAgentDiscoveryFiles({
  outDir = path.join(process.cwd(), 'dist'),
  publicOrigin = process.env.PUBLIC_URL || DEFAULT_PUBLIC_ORIGIN,
  apiOrigin = process.env.VITE_API_BASE || DEFAULT_API_ORIGIN,
  contentSignal = process.env.CONTENT_SIGNAL || DEFAULT_CONTENT_SIGNAL
} = {}) {
  const opts = { publicOrigin, apiOrigin };
  const written = [];

  const emit = (relPath, content) => {
    const absPath = path.join(outDir, relPath);
    writeUtf8Lf(absPath, content);
    written.push(relPath);
  };

  emit('robots.txt', buildRobotsTxt({ publicOrigin, contentSignal }));
  emit('sitemap.xml', buildSitemapXml({ publicOrigin }));
  emit('llms.txt', buildLlmsTxt(apiOrigin));
  emit('llms-full.txt', buildLlmsFullTxt(opts));
  emit('primitives.md', buildPrimitivesSpecMarkdown(opts));
  emit('auth.md', buildAuthMd(opts));
  emit('openapi.json', `${JSON.stringify(buildOpenApiSpec(opts), null, 2)}\n`);
  emit('opensearch.xml', buildOpenSearchXml(opts));

  emit('.well-known/api-catalog', `${JSON.stringify(buildApiCatalogLinkset(opts), null, 2)}\n`);
  emit(
    '.well-known/mcp/server-card.json',
    `${JSON.stringify(buildMcpServerCard(opts), null, 2)}\n`
  );
  emit('.well-known/agent-card.json', `${JSON.stringify(buildA2AAgentCard(opts), null, 2)}\n`);
  emit('.well-known/agent.json', `${JSON.stringify(buildWellKnownAgentCard(apiOrigin), null, 2)}\n`);
  emit('.well-known/ai-catalog.json', `${JSON.stringify(buildAiCatalogManifest(opts), null, 2)}\n`);
  emit('.well-known/poppy.json', `${JSON.stringify(buildPoppyManifest(opts), null, 2)}\n`);
  emit(
    '.well-known/oauth-protected-resource',
    `${JSON.stringify(buildOAuthProtectedResourceMetadata({ ...opts, resourceOrigin: publicOrigin }), null, 2)}\n`
  );
  emit(
    '.well-known/oauth-authorization-server',
    `${JSON.stringify(buildOAuthAuthorizationServerMetadata(opts), null, 2)}\n`
  );

  for (const def of AGENT_SKILL_DEFINITIONS) {
    const md = buildAgentSkillMarkdown(def.name, opts);
    if (md) {
      emit(`.well-known/agent-skills/${def.name}/SKILL.md`, md);
    }
  }
  const skillsIndex = await buildAgentSkillsIndex(opts);
  emit('.well-known/agent-skills/index.json', `${JSON.stringify(skillsIndex, null, 2)}\n`);

  return written;
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  generateAgentDiscoveryFiles().then((files) => {
    console.log(`Generated ${files.length} agent discovery artifacts in dist/.`);
  });
}
