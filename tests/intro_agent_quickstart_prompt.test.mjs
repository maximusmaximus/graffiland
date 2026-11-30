import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { buildAgenticQuickStartPrompt } from '../shared/landSignatureMessage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dom;
let React;
let RTL;
let cleanup;
let outTmpDir;

async function loadJsxModule(relPath) {
  const absIn = path.join(ROOT, relPath);
  const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
  const absOut = path.join(outTmpDir, `${safeName}.mjs`);
  await esbuild.build({
    entryPoints: [absIn],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    plugins: [
      {
        name: 'stub-css-for-jsdom',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, () => ({
            path: 'stub.css',
            namespace: 'stub-css'
          }));
          build.onResolve({ filter: /\?url$/ }, () => ({
            path: 'stub-url',
            namespace: 'stub-url'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
            contents: '',
            loader: 'js'
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ],
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Intro "For AI Agents" copy button & Agentic Quick Start Prompt', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.intro-agent-copy-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('buildAgenticQuickStartPrompt includes all 4 official skills, discovery docs, auth paths, MCP tools, and economics', () => {
    const prompt = buildAgenticQuickStartPrompt({
      apiOrigin: 'https://api.spray.land/',
      publicUrl: 'https://spray.land/'
    });

    // Official Agent Skills discovery + all 4 skills
    assert.ok(prompt.includes('https://spray.land/.well-known/agent-skills/index.json'));
    assert.ok(
      prompt.includes('https://spray.land/.well-known/agent-skills/scout-and-claim-land/SKILL.md')
    );
    assert.ok(
      prompt.includes(
        'https://spray.land/.well-known/agent-skills/search-and-place-3d-models/SKILL.md'
      )
    );
    assert.ok(
      prompt.includes('https://spray.land/.well-known/agent-skills/pair-with-mobile-ar/SKILL.md')
    );
    assert.ok(
      prompt.includes('https://spray.land/.well-known/agent-skills/curate-land-and-chat/SKILL.md')
    );

    // Machine-readable discovery endpoints
    for (const endpoint of [
      'https://spray.land/llms.txt',
      'https://spray.land/llms-full.txt',
      'https://spray.land/auth.md',
      'https://spray.land/openapi.json',
      'https://spray.land/.well-known/agent.json',
      'https://spray.land/.well-known/mcp/server-card.json',
      'https://spray.land/.well-known/api-catalog',
      'https://api.spray.land/api/search?q=<keyword>'
    ]) {
      assert.ok(prompt.includes(endpoint), `Expected prompt to include ${endpoint}`);
    }

    // All 3 connection modes
    assert.ok(prompt.includes('npx -y graffiland-mcp'));
    assert.ok(prompt.includes('POST https://api.spray.land/api/agents/challenge'));
    assert.ok(prompt.includes('POST https://api.spray.land/api/agents/register'));
    assert.ok(prompt.includes('POST https://api.spray.land/api/mcp/pairings/connect'));
    assert.ok(prompt.includes('X-Graffiland-Pairing-Code'));

    // Key MCP tools & product overview rules
    for (const token of [
      'scout_lands',
      'claim_land',
      'search_3d_catalog',
      'load_3d_model_on_land',
      'batch_build_land',
      'create_art_quest',
      'update_land_settings',
      'land_chat',
      '90% Seller · 5% Platform · 3% Agent Steward · 2% Human Contributors Pool',
      '1 unit = 1 meter',
      '3D models and drawn voxel art must be separate works'
    ]) {
      assert.ok(prompt.includes(token), `Expected prompt to include "${token}"`);
    }
  });

  test('FirstVisitWelcomeOverlay places copy emoji Agentic Quickstart button on right of "For AI Agents" box and copies full prompt', async () => {
    const { default: FirstVisitWelcomeOverlay } = await loadJsxModule(
      'client/src/components/FirstVisitWelcomeOverlay.jsx'
    );

    const copiedTexts = [];
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          copiedTexts.push(text);
        }
      },
      configurable: true
    });

    const toastEvents = [];
    const onToast = (ev) => toastEvents.push(ev.detail);
    dom.window.addEventListener('graffiland:settings-saved', onToast);

    const exploreCalls = [];
    const view = RTL.render(
      React.createElement(FirstVisitWelcomeOverlay, {
        onExplore: (dontShow) => exploreCalls.push(dontShow),
        onConnectAgent: () => {}
      })
    );

    try {
      const agentBox = view.container.querySelector('section.welcome-role-box.is-agent');
      assert.ok(agentBox, 'Expected "For AI Agents" role box to exist');
      const layout = agentBox.querySelector('.welcome-role-agent-layout');
      assert.ok(layout, 'Expected right-aligned flex layout inside "For AI Agents" box');

      const copyBtn = view.getByTestId('welcome-agent-quickstart-copy-btn');
      assert.ok(agentBox.contains(copyBtn), 'Copy button must sit inside the "For AI Agents" box');
      assert.equal(
        layout.lastElementChild,
        copyBtn,
        'Copy button must be positioned on the right side of the "For AI Agents" box'
      );
      assert.equal(copyBtn.getAttribute('aria-label'), 'Copy Agentic Quickstart Prompt');
      assert.ok(copyBtn.textContent.includes('Agentic Quickstart'));
      assert.ok(copyBtn.querySelector('.welcome-agent-copy-emoji'), 'Expected copy emoji icon');

      // Must NOT collide with primary "Quick Start" button lookup
      const primaryQuickStart = view.getByRole('button', { name: /Quick Start/i });
      assert.equal(primaryQuickStart.getAttribute('data-testid'), 'welcome-quick-start-btn');

      // Clicking copy button copies full Agentic Quick Start prompt, shows Copied!, and keeps intro open
      await RTL.act(async () => {
        RTL.fireEvent.click(copyBtn);
      });

      assert.equal(copiedTexts.length, 1);
      assert.equal(
        copiedTexts[0],
        buildAgenticQuickStartPrompt({
          apiOrigin: 'https://api.spray.land',
          publicUrl: 'https://spray.land'
        })
      );
      assert.ok(copyBtn.textContent.includes('Copied!'));
      assert.equal(copyBtn.getAttribute('aria-label'), 'Copied Agentic Quickstart Prompt');
      assert.equal(copyBtn.classList.contains('is-copied'), true);
      assert.equal(exploreCalls.length, 0, 'Clicking copy must not dismiss the intro overlay');
      assert.ok(
        toastEvents.some((d) => String(d?.message || '').includes('Agentic Quickstart Prompt')),
        'Expected confirmation toast notification'
      );
    } finally {
      dom.window.removeEventListener('graffiland:settings-saved', onToast);
      cleanup();
    }
  });
});
