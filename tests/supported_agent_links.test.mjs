import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MCP_CLIENTS_DIRECTORY_URL as SHARED_DIRECTORY_URL,
  SUPPORTED_AI_AGENTS as SHARED_AGENTS
} from '../shared/supportedAiAgents.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let tmpDir;
let mod;

describe('SupportedAgentLinks component, /status/ drawer, and pairing copy consistency', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.supported-agent-links-test-'));
    const outFile = path.join(tmpDir, 'SupportedAgentLinks.mjs');
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'client/src/components/SupportedAgentLinks.jsx')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      outfile: outFile
    });
    mod = await import(pathToFileURL(outFile).href);
  });

  after(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('exports expected MCP-compatible AI agents with valid unique https URLs', () => {
    assert.deepEqual(mod.SUPPORTED_AI_AGENTS, SHARED_AGENTS);
    assert.equal(mod.MCP_CLIENTS_DIRECTORY_URL, SHARED_DIRECTORY_URL);

    const names = mod.SUPPORTED_AI_AGENTS.map((a) => a.name);
    for (const required of [
      'Claude',
      'Cursor',
      'OpenClaw',
      'GrokBot',
      'Hermes Agent',
      'Antigravity',
      'ChatGPT',
      'Windsurf',
      'Gemini CLI',
      'Codex CLI',
      'Cline',
      'VS Code Copilot'
    ]) {
      assert.ok(names.includes(required), `Missing required agent: ${required}`);
    }

    const grokBot = mod.SUPPORTED_AI_AGENTS.find((a) => a.name === 'GrokBot');
    assert.equal(grokBot?.url, 'https://grok.com/product/bot');

    const seenUrls = new Set();
    for (const agent of mod.SUPPORTED_AI_AGENTS) {
      const parsed = new URL(agent.url);
      assert.equal(parsed.protocol, 'https:', `URL must use https for ${agent.name}`);
      assert.equal(seenUrls.has(agent.url), false, `Duplicate URL detected: ${agent.url}`);
      seenUrls.add(agent.url);
    }

    assert.equal(new URL(mod.MCP_CLIENTS_DIRECTORY_URL).protocol, 'https:');
  });

  test('renders safe external links for every client plus the MCP clients directory', () => {
    const SupportedAgentLinks = mod.default;
    const html = renderToStaticMarkup(React.createElement(SupportedAgentLinks));

    for (const agent of mod.SUPPORTED_AI_AGENTS) {
      const expected = `<a href="${agent.url}" target="_blank" rel="noopener noreferrer" class="agent-client-inline-link">${agent.name}</a>`;
      assert.ok(html.includes(expected), `Missing safe external anchor for ${agent.name}`);
    }

    assert.ok(
      html.includes(
        `<a href="${mod.MCP_CLIENTS_DIRECTORY_URL}" target="_blank" rel="noopener noreferrer" class="agent-client-inline-link">other MCP clients</a>`
      ),
      'Missing link to MCP clients directory'
    );
    assert.ok(html.includes(', or <a href="https://modelcontextprotocol.io/clients"'));
  });

  test('supports includeMoreLink=false with natural Oxford comma grammar', () => {
    const SupportedAgentLinks = mod.default;
    const html = renderToStaticMarkup(
      React.createElement(SupportedAgentLinks, { includeMoreLink: false })
    );

    const lastAgent = mod.SUPPORTED_AI_AGENTS[mod.SUPPORTED_AI_AGENTS.length - 1];
    assert.equal(html.includes(mod.MCP_CLIENTS_DIRECTORY_URL), false);
    assert.ok(html.includes(`, or <a href="${lastAgent.url}"`));
  });

  test('replaces legacy unlinked agent lists across pairing UI and README', () => {
    const files = [
      'client/src/components/DesktopHub.jsx',
      'client/src/components/studio/MobilePairApprovalDropdown.jsx',
      'client/src/components/studio/AgentPairModals.jsx',
      'README.md'
    ];

    for (const rel of files) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(
        /Claude,\s*Cursor,\s*or\s*OpenClaw/i.test(src),
        false,
        `Legacy unlinked "Claude, Cursor, or OpenClaw" remains in ${rel}`
      );
      assert.equal(
        /Claude Desktop,\s*Cursor,\s*or\s*OpenClaw/i.test(src),
        false,
        `Legacy unlinked "Claude Desktop, Cursor, or OpenClaw" remains in ${rel}`
      );
      assert.equal(
        /like Claude or Cursor\b/i.test(src),
        false,
        `Legacy unlinked "like Claude or Cursor" remains in ${rel}`
      );
    }

    for (const jsxRel of files.slice(0, 3)) {
      const src = fs.readFileSync(path.join(ROOT, jsxRel), 'utf8');
      assert.ok(src.includes('<SupportedAgentLinks'), `Expected <SupportedAgentLinks /> in ${jsxRel}`);
    }

    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    for (const agent of mod.SUPPORTED_AI_AGENTS) {
      assert.ok(
        readme.includes(`[${agent.name}](${agent.url})`),
        `Expected Markdown link for ${agent.name} in README.md`
      );
    }
    assert.ok(readme.includes(`[other MCP clients](${mod.MCP_CLIENTS_DIRECTORY_URL})`));
  });

  test('surfaces the same canonical client list inside the /status/ For Agents drawer', () => {
    const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts/build-status-portal.mjs'), 'utf8');
    assert.ok(
      buildSrc.includes('../shared/supportedAiAgents.mjs'),
      'build-status-portal.mjs must import canonical supportedAiAgents.mjs'
    );
    assert.ok(
      buildSrc.includes('supportedAgents: SUPPORTED_AI_AGENTS'),
      'build-status-portal.mjs must pass supportedAgents into status bootstrap'
    );

    const statusApp = fs.readFileSync(path.join(ROOT, 'client/status/app.js'), 'utf8');
    assert.ok(
      statusApp.includes('agent-client-chip') && statusApp.includes('rel="noopener noreferrer"'),
      'client/status/app.js drawer must render safe external client chips'
    );
    for (const agent of SHARED_AGENTS) {
      assert.ok(
        statusApp.includes(`name: '${agent.name}', url: '${agent.url}'`),
        `Status portal fallback list out of sync for ${agent.name}`
      );
    }
    assert.ok(statusApp.includes(SHARED_DIRECTORY_URL));
  });
});
