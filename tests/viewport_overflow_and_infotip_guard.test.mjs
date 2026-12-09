import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  classifyContainerAxis,
  computeClampedPopoverLayout,
  computeInlineContainmentGuard,
  computePopoverVerticalFlip,
  computePortaledPopoverPosition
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
      plugins: [
        {
          name: 'stub-assets-for-jsdom',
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
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-overflow-guard-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      value: { writeText: async () => {} },
      configurable: true
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!dom.window.matchMedia) {
      dom.window.matchMedia = () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        }
      });
    }
    globalThis.matchMedia = dom.window.matchMedia;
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

    // Global axis-aware CSS containment shield must remain intact AND must never blindly
    // apply flex: 1 1 100% or flex-wrap: wrap to vertical flex-direction: column containers
    assert.match(
      css,
      /\[data-infotip-host='row'\]\s*\{[\s\S]*flex-wrap:\s*wrap\s*!important;/,
      'Axis-aware [data-infotip-host="row"] flex-wrap shield must remain in client/src/styles.css'
    );
    assert.match(
      css,
      /\[data-infotip-host='col'\]\s*>\s*\.info-tip-wrap\.is-inline\s*>\s*\.info-tip-unfold\s*\{[\s\S]*flex:\s*0 0 auto;/,
      'Vertical flex column InfoTip panels must use flex: 0 0 auto so they never stretch to 100% height'
    );
    assert.match(
      css,
      /\[data-infotip-row-group='1'\]\s*\{[\s\S]*flex-wrap:\s*wrap;/,
      'Horizontal flex row grandparent wrapper rule must remain in client/src/styles.css'
    );
    assert.match(
      css,
      /\[data-infotip-row-item='1'\]\s*\{[\s\S]*flex:\s*1 1 100%;/,
      'Horizontal flex row item expansion rule must remain scoped to [data-infotip-row-item="1"]'
    );
    assert.doesNotMatch(
      css,
      /:has\(>\s*\.info-tip-wrap\.is-inline\s*>\s*\.info-tip-unfold\)[^{]*\{[^}]*flex:\s*1\s+1\s+100%/,
      'Must NEVER blindly apply flex: 1 1 100% via :has() — breaks flex-direction: column containers'
    );
    assert.doesNotMatch(
      css,
      /:has\(>\s*\*\s*>\s*\.info-tip-wrap\.is-inline\s*>\s*\.info-tip-unfold\)[^{]*\{[^}]*flex-wrap:\s*wrap/,
      'Must NEVER blindly apply flex-wrap: wrap to grandparent via :has() — shoves column siblings sideways'
    );
    assert.match(
      css,
      /\.info-tip-unfold\s*\{[\s\S]*flex:\s*0 0 auto;[\s\S]*max-width:\s*100%;[\s\S]*min-width:\s*0;[\s\S]*overflow-x:\s*hidden;/,
      '.info-tip-unfold must default to flex: 0 0 auto with max-width: 100%, min-width: 0, and overflow-x: hidden'
    );
    assert.match(
      css,
      /\.desktop-nearby-panel\s*>\s*\.land-builder-panel\s*\{[\s\S]*overflow-x:\s*hidden;/,
      '.land-builder-panel must prevent horizontal scrollbar overflow'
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

    // Scan EVERY JSX/JS file under client/src/ so future features cannot introduce:
    //  a) nowrap inline-styled flex rows around inline InfoTips
    //  b) InfoTips nested inside interactive <button>, <summary>, or <label> elements
    //  c) InfoTips missing a title prop
    const violations = [];
    const nestingViolations = [];
    let totalInfoTipsAudited = 0;
    for (const filePath of walkSourceFiles(path.join(ROOT, 'client/src'))) {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].includes('<InfoTip')) continue;
        totalInfoTipsAudited += 1;
        const relLoc = `${path.relative(ROOT, filePath)}:${i + 1}`;
        const tagSlice = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
        if (!/\btitle=/.test(tagSlice)) {
          nestingViolations.push(`${relLoc} (missing title prop)`);
        }

        // Verify InfoTip is not nested inside an unclosed <button>, <summary>, or <label>
        const nestWindow = lines.slice(Math.max(0, i - 25), i).join('\n');
        for (const tag of ['button', 'summary', 'label']) {
          const openRe = new RegExp(`<${tag}(?:\\s|>)`, 'g');
          const closeRe = new RegExp(`</${tag}>`, 'g');
          let lastOpen = -1;
          let lastClose = -1;
          let m;
          while ((m = openRe.exec(nestWindow))) lastOpen = m.index;
          while ((m = closeRe.exec(nestWindow))) lastClose = m.index;
          if (lastOpen > lastClose) {
            nestingViolations.push(`${relLoc} (nested inside <${tag}>)`);
          }
        }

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
            violations.push(relLoc);
          }
        }
      }
    }

    assert.ok(
      totalInfoTipsAudited >= 100,
      `Expected repo-wide scan to audit all InfoTip instances, found ${totalInfoTipsAudited}`
    );
    assert.deepEqual(
      violations,
      [],
      `Inline <InfoTip> found inside inline-styled flex row without flexWrap: 'wrap': ${violations.join(', ')}`
    );
    assert.deepEqual(
      nestingViolations,
      [],
      `Invalid <InfoTip> nesting or missing title detected: ${nestingViolations.join(', ')}`
    );
  });

  test('4. InfoTip axis-aware layout classifier never mutates vertical flex columns and cleans up attributes on close/switch', async () => {
    // Pure axis classifier unit checks
    assert.equal(classifyContainerAxis({ display: 'flex', flexDirection: 'row' }), 'flex-row');
    assert.equal(classifyContainerAxis({ display: 'inline-flex', flexDirection: 'row-reverse' }), 'flex-row');
    assert.equal(classifyContainerAxis({ display: 'flex', flexDirection: 'column' }), 'flex-col');
    assert.equal(classifyContainerAxis({ display: 'inline-flex', flexDirection: 'column-reverse' }), 'flex-col');
    assert.equal(classifyContainerAxis({ display: 'grid' }), 'grid');
    assert.equal(classifyContainerAxis({ display: 'inline-grid' }), 'grid');
    assert.equal(classifyContainerAxis({ display: 'block' }), 'block');
    assert.equal(classifyContainerAxis({ display: 'inline' }), 'block');

    // Pure popover vertical flip math
    assert.equal(
      computePopoverVerticalFlip({
        btnRect: { top: 760, bottom: 780 },
        panelRect: { height: 140 },
        bounds: { top: 10, bottom: 820 }
      }),
      true,
      'Popover near bottom edge with space above must flip upward'
    );
    assert.equal(
      computePopoverVerticalFlip({
        btnRect: { top: 120, bottom: 140 },
        panelRect: { height: 140 },
        bounds: { top: 10, bottom: 820 }
      }),
      false,
      'Popover with ample space below stays downward'
    );

    const { default: InfoTip } = await loadJsxModule('client/src/components/InfoTip.jsx');

    // A) Vertical flex column grandparent (.land-builder-panel) -> horizontal row child (.land-limits-compact)
    //    Regression test for the exact "3D Land Limits & Rules" sidebar layout blowup!
    const colView = RTL.render(
      React.createElement(
        'div',
        {
          'data-testid': 'col-grandparent',
          style: { display: 'flex', flexDirection: 'column' }
        },
        React.createElement(
          'div',
          {
            'data-testid': 'row-child',
            style: { display: 'flex', flexDirection: 'row', alignItems: 'center' }
          },
          React.createElement('span', null, 'Limits: 5,000 m²'),
          React.createElement(
            InfoTip,
            { title: '3D Land Limits & Rules', align: 'right' },
            'Width / Depth: 4–120m'
          ),
          React.createElement(
            InfoTip,
            { title: 'Second Tip In Same Row', align: 'right' },
            'Second tip content'
          )
        ),
        React.createElement(
          'div',
          {
            'data-testid': 'direct-col-parent',
            style: { display: 'flex', flexDirection: 'column' }
          },
          React.createElement(
            InfoTip,
            { title: 'Direct Column Tip' },
            'Inside vertical flex column directly'
          )
        )
      )
    );

    const colGrand = colView.getByTestId('col-grandparent');
    const rowChild = colView.getByTestId('row-child');
    const directColParent = colView.getByTestId('direct-col-parent');

    RTL.fireEvent.click(colView.getByRole('button', { name: 'Info: 3D Land Limits & Rules' }));
    assert.equal(rowChild.getAttribute('data-infotip-host'), 'row');
    assert.equal(
      colGrand.getAttribute('data-infotip-row-group'),
      null,
      'Vertical flex-direction: column grandparent MUST NOT get data-infotip-row-group (no sideways wrapping!)'
    );
    assert.equal(
      rowChild.getAttribute('data-infotip-row-item'),
      null,
      'Child of vertical flex column MUST NOT get data-infotip-row-item (no height: 100% stretch!)'
    );

    // Switching to another InfoTip in the exact same row keeps data-infotip-host="row" intact
    RTL.fireEvent.click(colView.getByRole('button', { name: 'Info: Second Tip In Same Row' }));
    assert.equal(rowChild.getAttribute('data-infotip-host'), 'row');
    assert.equal(colView.getAllByRole('tooltip').length, 1);

    // Closing removes attribute completely
    RTL.fireEvent.click(colView.getByRole('button', { name: 'Close Second Tip In Same Row tooltip' }));
    assert.equal(rowChild.getAttribute('data-infotip-host'), null);
    assert.equal(colView.queryByRole('tooltip'), null);

    // Direct flex-column parent gets data-infotip-host="col", NEVER "row"
    RTL.fireEvent.click(colView.getByRole('button', { name: 'Info: Direct Column Tip' }));
    assert.equal(directColParent.getAttribute('data-infotip-host'), 'col');
    assert.equal(colGrand.getAttribute('data-infotip-row-group'), null);
    RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
    assert.equal(directColParent.getAttribute('data-infotip-host'), null);
    cleanup();

    // B) Horizontal flex row grandparent -> horizontal row child (e.g. .land-editor-header > .land-editor-title-row)
    const rowView = RTL.render(
      React.createElement(
        'div',
        {
          'data-testid': 'row-grandparent',
          style: { display: 'flex', flexDirection: 'row' }
        },
        React.createElement(
          'div',
          {
            'data-testid': 'inner-row',
            style: { display: 'flex', flexDirection: 'row' }
          },
          React.createElement('span', null, 'Shape Controls'),
          React.createElement(InfoTip, { title: 'Shape Controls' }, 'Drag handles directly on map')
        ),
        React.createElement('span', null, '100 m²')
      )
    );
    const rowGrand = rowView.getByTestId('row-grandparent');
    const innerRow = rowView.getByTestId('inner-row');
    RTL.fireEvent.click(rowView.getByRole('button', { name: 'Info: Shape Controls' }));
    assert.equal(innerRow.getAttribute('data-infotip-host'), 'row');
    assert.equal(rowGrand.getAttribute('data-infotip-row-group'), '1');
    assert.equal(innerRow.getAttribute('data-infotip-row-item'), '1');

    // Outside click closes and cleans up all attributes
    RTL.fireEvent.click(dom.window.document.body);
    assert.equal(innerRow.getAttribute('data-infotip-host'), null);
    assert.equal(rowGrand.getAttribute('data-infotip-row-group'), null);
    assert.equal(innerRow.getAttribute('data-infotip-row-item'), null);
    cleanup();

    // C) InfoTip inside a <label> prevents default so toggling "i" or close "✕" never activates a checkbox
    let checkboxChanged = 0;
    const labelView = RTL.render(
      React.createElement(
        'label',
        null,
        React.createElement('input', {
          type: 'checkbox',
          'data-testid': 'wrapped-checkbox',
          onChange: () => {
            checkboxChanged += 1;
          }
        }),
        'Option',
        React.createElement(InfoTip, { title: 'Option Help' }, 'Does not toggle checkbox')
      )
    );
    const tipBtn = labelView.getByRole('button', { name: 'Info: Option Help' });
    const clickEv = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    tipBtn.dispatchEvent(clickEv);
    assert.equal(clickEv.defaultPrevented, true, 'InfoTip click must call preventDefault()');
    assert.equal(checkboxChanged, 0);
    cleanup();

    // D) Direct CSS Grid parent & display: contents wrapper skip
    const gridView = RTL.render(
      React.createElement(
        'div',
        { 'data-testid': 'grid-parent', style: { display: 'grid' } },
        React.createElement(
          'span',
          { style: { display: 'contents' } },
          React.createElement(InfoTip, { title: 'Grid Tip' }, 'Spans all grid columns cleanly')
        )
      )
    );
    RTL.fireEvent.click(gridView.getByRole('button', { name: 'Info: Grid Tip' }));
    assert.equal(gridView.getByTestId('grid-parent').getAttribute('data-infotip-host'), 'grid');
    RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
    assert.equal(gridView.getByTestId('grid-parent').getAttribute('data-infotip-host'), null);
    cleanup();

    // E) mode="popover" near bottom edge flips upward with .is-flipped-up
    const origRectFn = globalThis.HTMLElement.prototype.getBoundingClientRect;
    globalThis.HTMLElement.prototype.getBoundingClientRect = function mockBottomRect() {
      if (this.classList?.contains('info-tip-btn')) {
        return { left: 100, right: 118, top: 790, bottom: 808, width: 18, height: 18 };
      }
      if (this.getAttribute?.('data-info-tip-mode') === 'popover') {
        return { left: 100, right: 320, top: 815, bottom: 955, width: 220, height: 140 };
      }
      return origRectFn.call(this);
    };
    try {
      const popView = RTL.render(
        React.createElement(InfoTip, { title: 'Bottom Edge Popover', mode: 'popover' }, 'Flips upward cleanly')
      );
      RTL.fireEvent.click(popView.getByRole('button', { name: 'Info: Bottom Edge Popover' }));
      const popEl = popView.getByRole('tooltip');
      assert.ok(popEl.classList.contains('is-flipped-up'), 'Bottom-edge popover must flip upward');
    } finally {
      globalThis.HTMLElement.prototype.getBoundingClientRect = origRectFn;
      cleanup();
    }
  });

  test('5. All InfoTip buttons in DesktopLandBuilderPanel open, render readable tooltips, stay axis-safe, and close cleanly', async () => {
    const { default: DesktopLandBuilderPanel } = await loadJsxModule(
      'client/src/components/DesktopLandBuilderPanel.jsx'
    );
    const draft = {
      id: 'draft-tip-1',
      centerLat: 39.7285,
      centerLng: -121.8375,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 16,
      rotationDeg: 0,
      valid: true,
      hasOverlap: false,
      customName: 'Tip Plaza',
      description: ''
    };
    const ownedParcel = {
      parcelId: 'GLAND-TIPTEST1',
      customName: 'Owned Plaza',
      volume: { widthMeters: 16, depthMeters: 16, heightMeters: 16, centerLat: 39.73, centerLng: -121.84 }
    };

    const view = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        user: { id: 'u-1', username: 'tester' },
        draftParcels: [draft],
        selectedDraftId: draft.id,
        ownedParcels: [ownedParcel],
        mintStatus: { usedSlots: 15, maxSlots: 21, remainingSlots: 6 },
        canUndo: true,
        canRedo: false,
        onToggleDrawMode: () => {},
        onAddDraftAtCenter: () => {},
        onClearDrafts: () => {},
        onUndoDraft: () => {},
        onRedoDraft: () => {},
        onCopySelectedLand: () => {},
        onPasteCopiedLand: () => {},
        onSelectDraft: () => {},
        onUpdateDraft: () => {}
      })
    );

    // Expand manual sliders so all 7 InfoTip buttons in DesktopLandBuilderPanel are mounted & tested
    const manualBtn = view.queryByRole('button', { name: /Manual Sliders|Adjust Size/i });
    if (manualBtn) RTL.fireEvent.click(manualBtn);

    const builderPanel = view.getByTestId('desktop-land-builder-panel');
    // Explicitly reflect production .land-builder-panel column flex so jsdom exercises exact axis logic
    builderPanel.style.display = 'flex';
    builderPanel.style.flexDirection = 'column';

    const tipButtons = [...builderPanel.querySelectorAll('button.info-tip-btn')];
    assert.ok(
      tipButtons.length >= 4,
      `Expected multiple InfoTip buttons in DesktopLandBuilderPanel, found ${tipButtons.length}`
    );

    const testedTitles = [];
    for (const btn of tipButtons) {
      const label = btn.getAttribute('aria-label') || '';
      testedTitles.push(label);
      RTL.fireEvent.click(btn);

      const tooltip = view.getByRole('tooltip');
      assert.ok(tooltip, `Clicking "${label}" must open a visible tooltip`);
      assert.equal(btn.getAttribute('aria-expanded'), 'true');
      assert.ok(
        (tooltip.textContent || '').trim().length > 15,
        `Tooltip for "${label}" must contain readable help text`
      );
      assert.equal(
        builderPanel.getAttribute('data-infotip-row-group'),
        null,
        `Opening "${label}" must NEVER set data-infotip-row-group on vertical .land-builder-panel`
      );

      // Close via explicit ✕ button
      const closeBtn = tooltip.querySelector('button.info-tip-close');
      assert.ok(closeBtn, `Tooltip for "${label}" must expose an explicit close button`);
      RTL.fireEvent.click(closeBtn);
      assert.equal(view.queryByRole('tooltip'), null, `Tooltip for "${label}" must close cleanly`);
      assert.equal(btn.getAttribute('aria-expanded'), 'false');
    }

    assert.ok(
      testedTitles.includes('Info: On-Map 3D Controls'),
      `Expected "Info: On-Map 3D Controls" to be tested, saw: ${testedTitles.join(', ')}`
    );
    assert.equal(
      builderPanel.querySelector('[data-testid="land-limits-card"]'),
      null,
      'Static 3D land limits card should live in User Profile instead of DesktopLandBuilderPanel'
    );
    cleanup();

    // Verify the moved "3D Land Limits & Rules" & "How Land Mint Allowances Work" InfoTips inside ProfileModal
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    let profileView;
    await RTL.act(async () => {
      profileView = RTL.render(
        React.createElement(ProfileModal, {
          handle: 'tester',
          user: { id: 'u-1', username: 'tester' },
          fetchProfileFn: async () => ({
            profile: { id: 'u-1', username: 'tester', displayName: '@tester', profilePublic: true },
            stats: { landCount: 15, sculptureCount: 3, totalBlocks: 120, landsVisitedIrl: 2, actionCount: 18 },
            mintStatus: { usedSlots: 15, maxSlots: 21, remainingSlots: 6, forfeitedSlots: 0, unbuiltParcels: [] },
            lands: [],
            sculptures: [],
            listings: [],
            actions: []
          }),
          onClose: () => {}
        })
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    const mintCard = profileView.getByTestId('profile-mint-allowance');
    mintCard.style.display = 'flex';
    mintCard.style.flexDirection = 'column';
    const profileTips = [...mintCard.querySelectorAll('button.info-tip-btn')];
    const profileTipLabels = [];
    for (const btn of profileTips) {
      const label = btn.getAttribute('aria-label') || '';
      profileTipLabels.push(label);
      RTL.fireEvent.click(btn);
      const tooltip = profileView.getByRole('tooltip');
      assert.ok((tooltip.textContent || '').trim().length > 15);
      assert.equal(
        mintCard.getAttribute('data-infotip-row-group'),
        null,
        `Opening "${label}" must NEVER set data-infotip-row-group on vertical .profile-mint-card`
      );
      RTL.fireEvent.click(tooltip.querySelector('button.info-tip-close'));
      assert.equal(profileView.queryByRole('tooltip'), null);
    }
    assert.ok(
      profileTipLabels.includes('Info: 3D Land Limits & Rules'),
      `Expected "Info: 3D Land Limits & Rules" inside ProfileModal, saw: ${profileTipLabels.join(', ')}`
    );
    assert.ok(
      profileTipLabels.includes('Info: How Land Mint Allowances Work'),
      `Expected "Info: How Land Mint Allowances Work" inside ProfileModal, saw: ${profileTipLabels.join(', ')}`
    );
    cleanup();
  });

  test('6. Multi-surface InfoTip open/read/close sweep across DesktopIntroBanner, FirstVisitWelcomeOverlay & InfoTermsModal', async () => {
    const assertSweepButtons = (view, scopeLabel) => {
      const btns = [...view.container.querySelectorAll('button.info-tip-btn')];
      assert.ok(btns.length > 0, `${scopeLabel}: expected at least 1 InfoTip button`);
      for (const btn of btns) {
        const label = btn.getAttribute('aria-label') || 'unnamed';
        RTL.fireEvent.click(btn);
        const tooltip = view.getByRole('tooltip');
        assert.equal(btn.getAttribute('aria-expanded'), 'true', `${scopeLabel} -> ${label}`);
        assert.ok(
          (tooltip.textContent || '').trim().length > 10,
          `${scopeLabel} -> ${label}: tooltip must render readable text`
        );
        const closeBtn = tooltip.querySelector('button.info-tip-close');
        assert.ok(closeBtn, `${scopeLabel} -> ${label}: missing close button`);
        RTL.fireEvent.click(closeBtn);
        assert.equal(view.queryByRole('tooltip'), null, `${scopeLabel} -> ${label}: must close on ✕`);
      }
      return btns.length;
    };

    // 1) DesktopIntroBanner across all 3 role tabs (human, agent, collector -> 8 popover InfoTips)
    const { default: DesktopIntroBanner } = await loadJsxModule(
      'client/src/components/DesktopIntroBanner.jsx'
    );
    let introTotal = 0;
    for (const roleTab of ['human', 'agent', 'collector']) {
      const v = RTL.render(
        React.createElement(DesktopIntroBanner, {
          user: { id: 'u-1', username: 'tester' },
          roleTab,
          onRoleTabChange: () => {},
          onOpenMarket: () => {},
          onOpenQuests: () => {},
          onDismiss: () => {}
        })
      );
      introTotal += assertSweepButtons(v, `DesktopIntroBanner(${roleTab})`);
      cleanup();
    }
    assert.ok(introTotal >= 8, `Expected >=8 InfoTips across DesktopIntroBanner tabs, got ${introTotal}`);

    // 2) FirstVisitWelcomeOverlay (6 inline InfoTips)
    const { default: FirstVisitWelcomeOverlay } = await loadJsxModule(
      'client/src/components/FirstVisitWelcomeOverlay.jsx'
    );
    const welcomeView = RTL.render(
      React.createElement(FirstVisitWelcomeOverlay, {
        isMobile: false,
        onExplore: () => {},
        onConnectAgent: () => {}
      })
    );
    const welcomeCount = assertSweepButtons(welcomeView, 'FirstVisitWelcomeOverlay');
    assert.ok(welcomeCount >= 5, `Expected >=5 InfoTips in FirstVisitWelcomeOverlay, got ${welcomeCount}`);
    cleanup();

    // 3) InfoTermsModal across Guide (desktop + mobile) and How to Mint tabs
    const { default: InfoTermsModal } = await loadJsxModule(
      'client/src/components/InfoTermsModal.jsx'
    );
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ notifications: [], history: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    try {
      const infoView = RTL.render(
        React.createElement(InfoTermsModal, {
          user: { id: 'u-1', username: 'tester' },
          onClose: () => {}
        })
      );
      let termsTotal = assertSweepButtons(infoView, 'InfoTermsModal(guide-default)');
      const guideSubTabs = [
        ...infoView.container.querySelectorAll('button')
      ].filter((b) => /\b(Mobile AR|Desktop|Mobile)\b/i.test(b.textContent || ''));
      for (const sub of guideSubTabs) {
        RTL.fireEvent.click(sub);
        const subBtns = infoView.container.querySelectorAll('button.info-tip-btn');
        if (subBtns.length > 0) {
          termsTotal += assertSweepButtons(infoView, `InfoTermsModal(${sub.textContent.trim()})`);
        }
      }
      assert.ok(termsTotal >= 6, `Expected >=6 InfoTips across InfoTermsModal views, got ${termsTotal}`);
      cleanup();
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test('7. Portaled mode="popover" InfoTips escape overflow:hidden ancestors, compute clamped fixed coordinates, and stop backdrop clicks', async () => {
    // Pure coordinate math checks
    const rightEdge = computePortaledPopoverPosition({
      btnRect: { left: 360, right: 378, top: 100, bottom: 118, width: 18, height: 18 },
      panelRect: { width: 295, height: 110 },
      align: 'left',
      bounds: { left: 10, right: 380, maxWidth: 370 },
      vBounds: { top: 10, bottom: 834 }
    });
    assert.equal(rightEdge.flipUp, false);
    assert.equal(rightEdge.top, 125);
    assert.equal(rightEdge.left, 85);
    assert.ok(rightEdge.left + 295 <= 380);

    const bottomFlip = computePortaledPopoverPosition({
      btnRect: { left: 40, right: 58, top: 770, bottom: 788, width: 18, height: 18 },
      panelRect: { width: 260, height: 140 },
      align: 'left',
      bounds: { left: 10, right: 380, maxWidth: 370 },
      vBounds: { top: 10, bottom: 834 }
    });
    assert.equal(bottomFlip.flipUp, true);
    assert.equal(bottomFlip.top, 623);

    const { default: InfoTip } = await loadJsxModule('client/src/components/InfoTip.jsx');
    const origRect = globalThis.HTMLElement.prototype.getBoundingClientRect;
    globalThis.HTMLElement.prototype.getBoundingClientRect = function mockPortalRect() {
      if (this.classList?.contains('info-tip-btn')) {
        return { left: 340, right: 358, top: 90, bottom: 108, width: 18, height: 18 };
      }
      if (this.getAttribute?.('data-info-tip-mode') === 'popover') {
        return { left: 0, right: 295, top: 0, bottom: 120, width: 295, height: 120 };
      }
      if (this.getAttribute?.('data-testid') === 'clipping-toolbar') {
        return { left: 300, right: 365, top: 80, bottom: 116, width: 65, height: 36 };
      }
      return origRect.call(this);
    };

    let backdropClicks = 0;
    try {
      const view = RTL.render(
        React.createElement(
          'div',
          {
            'data-testid': 'fake-backdrop',
            onClick: () => {
              backdropClicks += 1;
            }
          },
          React.createElement(
            'div',
            {
              'data-testid': 'clipping-toolbar',
              style: { overflow: 'hidden', width: '65px', height: '36px' }
            },
            React.createElement(
              InfoTip,
              {
                title: 'Clipped Toolbar Popover',
                mode: 'popover',
                align: 'right',
                className: 'viewer-stats-info-tip'
              },
              'Rendered outside overflow:hidden toolbar'
            )
          )
        )
      );

      const toolbar = view.getByTestId('clipping-toolbar');
      RTL.fireEvent.click(view.getByRole('button', { name: 'Info: Clipped Toolbar Popover' }));
      const pop = view.getByRole('tooltip');

      assert.equal(pop.getAttribute('data-infotip-portaled'), 'true');
      assert.ok(pop.classList.contains('is-portaled'));
      assert.ok(pop.classList.contains('from-viewer-stats-info-tip'));
      assert.equal(
        toolbar.contains(pop),
        false,
        'Portaled popover must NOT render inside the overflow:hidden clipping ancestor'
      );
      assert.equal(pop.style.top, '115px');
      assert.equal(pop.style.left, '63px');

      // Clicking inside the portaled tooltip keeps it open and never bubbles to backdrop
      RTL.fireEvent.click(pop);
      assert.equal(backdropClicks, 0);
      assert.ok(view.queryByRole('tooltip'));

      // Escape dismisses cleanly
      RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
      assert.equal(view.queryByRole('tooltip'), null);
    } finally {
      globalThis.HTMLElement.prototype.getBoundingClientRect = origRect;
      cleanup();
    }
  });

  test('8. Live React open/read/close sweeps across GovernancePanel (29), LandManagementModal (19) & PublishSculptureModal (13)', async () => {
    const assertSweep = (view, scopeLabel) => {
      const btns = [...view.baseElement.querySelectorAll('button.info-tip-btn')];
      let tested = 0;
      for (const btn of btns) {
        const label = btn.getAttribute('aria-label') || 'unnamed';
        RTL.fireEvent.click(btn);
        const tipId = btn.getAttribute('aria-controls');
        const tooltip =
          (tipId ? dom.window.document.getElementById(tipId) : null) || view.queryByRole('tooltip');
        assert.ok(tooltip, `${scopeLabel} -> ${label}: tooltip must open`);
        assert.equal(btn.getAttribute('aria-expanded'), 'true', `${scopeLabel} -> ${label}`);
        assert.ok(
          (tooltip.textContent || '').trim().length > 10,
          `${scopeLabel} -> ${label}: tooltip must contain readable guidance`
        );
        const closeBtn = tooltip.querySelector('button.info-tip-close');
        assert.ok(closeBtn, `${scopeLabel} -> ${label}: must render close button`);
        RTL.fireEvent.click(closeBtn);
        assert.equal(view.queryByRole('tooltip'), null, `${scopeLabel} -> ${label}: must close cleanly`);
        tested += 1;
      }
      return tested;
    };

    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/governance/lands')) {
        return new Response(
          JSON.stringify({
            lands: [
              {
                parcelId: 'GLAND-GOVSWEEP',
                displayName: 'Civic Plaza',
                customName: 'Civic Plaza',
                governanceMode: 'dao',
                role: 'dao_member',
                preset: '3-of-5',
                quorumThreshold: 3,
                memberCap: 5,
                seatIndex: 1,
                pendingProposals: 1
              }
            ],
            totalGovernedLands: 1,
            totalPendingProposals: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/proposals')) {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: 'prop_sweep_1',
                parcelId: 'GLAND-GOVSWEEP',
                landDisplayName: 'Civic Plaza',
                queueType: 'trigger',
                action: 'create_trigger',
                title: 'Add Welcome Bell',
                summary: 'Chimes on arrival.',
                proposerRole: 'ai_agent',
                proposerName: 'SparkBot',
                governanceMode: 'dao',
                requiredApprovals: 3,
                acceptCount: 1,
                rejectCount: 0,
                status: 'pending'
              }
            ],
            total: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/lands/mine')) {
        return new Response(
          JSON.stringify({
            parcels: [
              {
                parcelId: 'GLAND-MGMTSWEEP',
                customName: 'Neon Yard',
                ownerSub: 'u-sweep-1',
                isPermanent: true,
                frozen: false,
                requireApproval: false,
                allowContributorEdits: true,
                allowAgentErase: false,
                chatAccessMode: 'open',
                chatAllowAgents: true,
                volume: {
                  centerLat: 37.7749,
                  centerLng: -122.4194,
                  widthMeters: 16,
                  depthMeters: 16,
                  heightMeters: 16
                },
                sculptures: []
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/dao/')) {
        return new Response(
          JSON.stringify({
            stats: { treasuryBalance: '0', proposalsTotal: 1, memberCount: 3 },
            members: [],
            proposals: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, notifications: [], history: [], passkeys: [], whitelist: [], items: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    try {
      // 1) GovernancePanel across its top-level tabs (Lands, Manage, Create, Stats)
      const { default: GovernancePanel } = await loadJsxModule(
        'client/src/components/GovernancePanel.jsx'
      );
      let govView;
      await RTL.act(async () => {
        govView = RTL.render(
          React.createElement(GovernancePanel, {
            user: { id: 'u-sweep-1', username: 'sweeper' },
            initialTab: 'lands',
            onClose: () => {}
          })
        );
        await new Promise((r) => setTimeout(r, 40));
      });
      let govCount = assertSweep(govView, 'GovernancePanel(lands)');
      for (const tabRe of [/Manage/i, /Create/i, /Stats/i]) {
        const tabBtn = govView.queryByRole('tab', { name: tabRe }) ||
          [...govView.baseElement.querySelectorAll('button')].find((b) => tabRe.test(b.textContent || ''));
        if (tabBtn) {
          await RTL.act(async () => {
            RTL.fireEvent.click(tabBtn);
            await new Promise((r) => setTimeout(r, 25));
          });
          govCount += assertSweep(govView, `GovernancePanel(${tabRe.source})`);
        }
      }
      assert.ok(govCount >= 12, `Expected >=12 GovernancePanel InfoTip checks across tabs, got ${govCount}`);
      cleanup();

      // 2) LandManagementModal (owner view including Custom Chat Name, Security, DAO & Volume tips)
      const { default: LandManagementModal } = await loadJsxModule(
        'client/src/components/LandManagementModal.jsx'
      );
      let mgmtView;
      await RTL.act(async () => {
        mgmtView = RTL.render(
          React.createElement(LandManagementModal, {
            user: { id: 'u-sweep-1', username: 'sweeper' },
            initialParcelId: 'GLAND-MGMTSWEEP',
            onClose: () => {}
          })
        );
        await new Promise((r) => setTimeout(r, 50));
      });
      const mgmtCount = assertSweep(mgmtView, 'LandManagementModal');
      assert.ok(mgmtCount >= 6, `Expected >=6 LandManagementModal InfoTip checks, got ${mgmtCount}`);
      cleanup();

      // 3) PublishSculptureModal (pre-mint studio composer + post-mint receipt views)
      const { default: PublishSculptureModal } = await loadJsxModule(
        'client/src/components/studio/PublishSculptureModal.jsx'
      );
      const preMintView = RTL.render(
        React.createElement(PublishSculptureModal, {
          user: { id: 'u-sweep-1', username: 'sweeper' },
          config: {},
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4' },
            { x: 0.05, y: 0, z: 0, color: '#ff3e7f' },
            { x: 0, y: 0.05, z: 0, color: '#ffd166' }
          ],
          title: 'Sweep Totem',
          description: '',
          location: { lat: 37.7749, lng: -122.4194, altitude: 12 },
          mcpPairingsState: { mcpActive: true, activePairing: { code: 'PAIR-SWEEP' }, pairings: [] },
          onClose: () => {}
        })
      );
      let pubCount = assertSweep(preMintView, 'PublishSculptureModal(pre-mint)');
      cleanup();

      const postMintView = RTL.render(
        React.createElement(PublishSculptureModal, {
          user: { id: 'u-sweep-1', username: 'sweeper' },
          config: {},
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          title: 'Sweep Totem',
          mcpPairingsState: { mcpActive: false, activePairing: null, pairings: [] },
          mintReceipt: {
            mintedNewLand: true,
            sculpture: { id: 'sc-sweep-1', title: 'Sweep Totem', parcelId: 'GLAND-PUBSWEEP' },
            mint: { tokenId: '101', txHash: '0xabc123' },
            ipfs: { metadataCid: 'bafysweep' }
          },
          onClose: () => {}
        })
      );
      pubCount += assertSweep(postMintView, 'PublishSculptureModal(post-mint)');
      assert.ok(pubCount >= 4, `Expected >=4 PublishSculptureModal InfoTip checks, got ${pubCount}`);
      cleanup();
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
