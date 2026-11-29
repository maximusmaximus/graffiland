import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  computeClampedPopoverLayout,
  computeInlineContainmentGuard
} from '../client/src/utils/viewportClamp.js';

const ROOT = path.resolve(process.cwd());

function walkSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(jsx|js)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Viewport Overflow & InfoTip Containment Guards (App-Wide)', () => {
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
      jsx: 'automatic',
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-overflow-guard-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true });
    Object.defineProperty(globalThis.window, 'innerHeight', { value: 844, configurable: true });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  });

  test('1. viewportClamp keeps popover & inline panels strictly inside enclosing modal & viewport bounds', () => {
    // Popover poking past right edge of a 620px modal centered on a 1280px desktop viewport
    const modalBounds = { left: 342, right: 938, maxWidth: 596 };
    const rightOverflow = computeClampedPopoverLayout({
      panelRect: { left: 760, right: 1055, width: 295 },
      bounds: modalBounds
    });
    assert.equal(rightOverflow.maxWidth, 596);
    assert.ok(760 + rightOverflow.shiftX + 295 <= modalBounds.right);
    assert.ok(760 + rightOverflow.shiftX >= modalBounds.left);

    // Popover on narrow 360px mobile viewport wider than available width gets maxWidth capped
    const mobileBounds = { left: 10, right: 350, maxWidth: 340 };
    const wideMobile = computeClampedPopoverLayout({
      panelRect: { left: 220, right: 620, width: 400 },
      bounds: mobileBounds
    });
    assert.equal(wideMobile.maxWidth, 340);
    assert.equal(220 + wideMobile.shiftX, 10);

    // Inline panel overflowing past right edge triggers runtime containment clamp
    const inlineOverflow = computeInlineContainmentGuard({
      panelRect: { left: 200, right: 780, width: 580 },
      bounds: { left: 20, right: 620, maxWidth: 600 }
    });
    assert.equal(inlineOverflow.needsClamp, true);
    assert.equal(inlineOverflow.maxWidth, 600);
    assert.ok(200 + inlineOverflow.shiftX + 580 <= 620);
    assert.ok(200 + inlineOverflow.shiftX >= 20);

    // Properly wrapped inline panel already inside bounds needs zero transform override
    const inlineClean = computeInlineContainmentGuard({
      panelRect: { left: 30, right: 600, width: 570 },
      bounds: { left: 20, right: 620, maxWidth: 600 }
    });
    assert.equal(inlineClean.needsClamp, false);
  });

  test('2. InfoTip runtime guard clamps both inline & popover tooltips inside modal bounds and recomputes on resize', async () => {
    const { default: InfoTip } = await loadJsxModule('client/src/components/InfoTip.jsx');

    // Simulate a 360px modal container whose inner bounds are [16, 344]
    const view = RTL.render(
      React.createElement(
        'div',
        { className: 'modal-card', 'data-testid': 'narrow-modal', style: { padding: '16px' } },
        React.createElement(
          'div',
          null,
          React.createElement(
            InfoTip,
            { title: 'Feature Rating (95 / 100)', mode: 'inline' },
            'Long explanation with many chips'
          ),
          React.createElement(
            InfoTip,
            { title: 'Toolbar Popover', mode: 'popover', align: 'left' },
            'Popover near right edge'
          )
        )
      )
    );

    const modal = view.getByTestId('narrow-modal');
    modal.getBoundingClientRect = () => ({ left: 0, right: 360, top: 0, bottom: 700, width: 360, height: 700 });

    // Open inline tip & simulate an overflowing un-wrapped layout rect -> runtime guard clamps it
    const origGetRect = globalThis.HTMLElement.prototype.getBoundingClientRect;
    globalThis.HTMLElement.prototype.getBoundingClientRect = function mockRect() {
      if (this.getAttribute?.('data-info-tip-mode') === 'inline') {
        return { left: 180, right: 520, top: 100, bottom: 260, width: 340, height: 160 };
      }
      if (this.getAttribute?.('data-info-tip-mode') === 'popover') {
        return { left: 240, right: 535, top: 120, bottom: 220, width: 295, height: 100 };
      }
      return origGetRect.call(this);
    };

    try {
      RTL.fireEvent.click(view.getByRole('button', { name: 'Info: Feature Rating (95 / 100)' }));
      const inlinePanel = view.getByRole('tooltip');
      assert.equal(inlinePanel.getAttribute('data-info-tip-mode'), 'inline');
      assert.ok(inlinePanel.style.maxWidth, 'Overflowing inline InfoTip must receive runtime maxWidth clamp');
      assert.match(inlinePanel.style.transform, /translateX\(-\d+px\)/, 'Overflowing inline InfoTip must shift back inside bounds');

      // Switch to popover tip near right edge -> shifted left & maxWidth capped inside modal
      RTL.fireEvent.click(view.getByRole('button', { name: 'Info: Toolbar Popover' }));
      const popPanel = view.getByRole('tooltip');
      assert.equal(popPanel.getAttribute('data-info-tip-mode'), 'popover');
      assert.ok(popPanel.style.maxWidth, 'Popover must cap maxWidth inside modal/viewport bounds');
      assert.match(popPanel.style.transform, /translateX\(-\d+px\)/, 'Right-edge popover must shift inside bounds');
    } finally {
      globalThis.HTMLElement.prototype.getBoundingClientRect = origGetRect;
      cleanup();
    }
  });

  test('3. Repo-wide static guard prevents ANY existing or newly added InfoTip or modal field from overflowing off-view', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Global CSS containment shield must remain intact
    assert.match(
      css,
      /:has\(>\s*\.info-tip-wrap\.is-inline\s*>\s*\.info-tip-unfold\)\s*\{[\s\S]*flex-wrap:\s*wrap\s*!important;/,
      'Global :has() inline InfoTip flex-wrap shield must remain in client/src/styles.css'
    );
    assert.match(
      css,
      /\.info-tip-unfold\s*\{[\s\S]*max-width:\s*100%;[\s\S]*min-width:\s*0;[\s\S]*overflow-x:\s*hidden;/,
      '.info-tip-unfold must strictly enforce max-width: 100%, min-width: 0, and overflow-x: hidden'
    );
    assert.match(
      css,
      /\.modal-card\s*\{[\s\S]*overflow-x:\s*hidden;[\s\S]*min-width:\s*0;/,
      '.modal-card must enforce overflow-x: hidden and min-width: 0'
    );
    assert.match(
      css,
      /\.profile-modal-body\s*\{[\s\S]*overflow-x:\s*hidden;[\s\S]*min-width:\s*0;/,
      '.profile-modal-body must enforce overflow-x: hidden and min-width: 0'
    );
    assert.match(
      css,
      /\.profile-feature-rating-left\s*\{[\s\S]*flex-wrap:\s*wrap;[\s\S]*min-width:\s*0;[\s\S]*max-width:\s*100%;/,
      '.profile-feature-rating-left must wrap cleanly so Feature Rating InfoTip never clips'
    );
    assert.match(
      css,
      /\.input,\s*[\r\n]+\.textarea\s*\{[\s\S]*max-width:\s*100%;[\s\S]*min-width:\s*0;[\s\S]*box-sizing:\s*border-box;/,
      'Base .input/.textarea fields must enforce max-width: 100%, min-width: 0, box-sizing: border-box'
    );

    // Scan EVERY JSX/JS file under client/src/ so future features cannot introduce nowrap inline-flex InfoTip parents
    const violations = [];
    for (const filePath of walkSourceFiles(path.join(ROOT, 'client/src'))) {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].includes('<InfoTip')) continue;
        const tagSlice = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
        if (/mode=["']popover["']/.test(tagSlice)) continue;
        const prevWindow = lines.slice(Math.max(0, i - 8), i).join('\n');
        const hasInlineFlexStyle = /style=\{\{[^}]*display:\s*['"](?:inline-)?flex['"][^}]*\}\}/.test(
          prevWindow
        );
        if (hasInlineFlexStyle) {
          const flexMatches = [
            ...prevWindow.matchAll(/style=\{\{([^}]*display:\s*['"](?:inline-)?flex['"][^}]*)\}\}/g)
          ];
          const nearest = flexMatches[flexMatches.length - 1]?.[1] || '';
          const wrapsOrStacks =
            /flexWrap:\s*['"]wrap['"]/.test(nearest) ||
            /flexDirection:\s*['"]column['"]/.test(nearest);
          if (!wrapsOrStacks) {
            violations.push(`${path.relative(ROOT, filePath)}:${i + 1}`);
          }
        }
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Inline <InfoTip> found inside inline-styled flex row without flexWrap: 'wrap': ${violations.join(', ')}`
    );
  });
});
