import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  AUTO_FADE_DRAW_TOOLS,
  HIDE_OTHER_LAND_LABELS_TOOLS,
  shouldAutoFadeOtherArt,
  shouldHideOtherLandLabelsForTooling
} from '../client/src/utils/arLandGuidance.js';

const ROOT = path.resolve(process.cwd());

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Hide Other AR Land Labels When Using Brush & Related Sculpting Tooling', () => {
  test('shouldHideOtherLandLabelsForTooling returns true across Brush, Pencil, Spraycan, Erase, Stack, Transform & related creation tools', () => {
    for (const toolId of [
      'brush',
      'pencil',
      'pen',
      'spraycan',
      'stack',
      'erase',
      'transform',
      'undo',
      'clear',
      'recenter',
      'search',
      'drafts',
      'publish'
    ]) {
      assert.equal(HIDE_OTHER_LAND_LABELS_TOOLS.has(toolId), true, `Expected ${toolId} in HIDE_OTHER_LAND_LABELS_TOOLS`);
      assert.equal(
        shouldHideOtherLandLabelsForTooling({ mode: 'draw', activeKeyTool: toolId, tool: toolId }),
        true,
        `Tool "${toolId}" must hide floating labels from other lands`
      );
    }

    // Active transform mode, active stroke/hold, staged 3D item, publish & snapshot all hide floating land labels
    assert.equal(
      shouldHideOtherLandLabelsForTooling({ mode: 'transform', activeKeyTool: 'transform', tool: 'brush' }),
      true
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({ mode: 'draw', activeKeyTool: '', tool: '', painting: true }),
      true
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({ mode: 'draw', activeKeyTool: '', tool: '', toolHolding: true }),
      true
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({ mode: 'draw', activeKeyTool: '', tool: '', hasPlacedCatalogItem: true }),
      true
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({ mode: 'publish', activeKeyTool: 'publish', tool: 'brush' }),
      true
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({
        mode: 'snapshot',
        activeKeyTool: 'brush',
        tool: 'brush',
        isArViewOnly: true
      }),
      true
    );

    // Spraycan & Pen also participate in auto-fading nearby sculptures while drawing
    assert.equal(AUTO_FADE_DRAW_TOOLS.has('spraycan'), true);
    assert.equal(AUTO_FADE_DRAW_TOOLS.has('pen'), true);
    assert.equal(
      shouldAutoFadeOtherArt({ mode: 'draw', activeKeyTool: 'spraycan', tool: 'spraycan' }),
      true
    );
  });

  test('shouldHideOtherLandLabelsForTooling keeps floating land labels visible in Review (preview), Land Inspect, and AR View-Only modes', () => {
    assert.equal(
      shouldHideOtherLandLabelsForTooling({
        mode: 'preview',
        activeKeyTool: 'preview',
        tool: 'brush',
        isArViewOnly: true
      }),
      false,
      'Review (preview) mode must show floating AR land labels'
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({
        mode: 'preview',
        activeKeyTool: 'brush',
        tool: 'brush',
        isArViewOnly: false
      }),
      false,
      'Preview mode must show floating AR land labels even if last selected tool was brush'
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({
        mode: 'draw',
        activeKeyTool: 'brush',
        tool: 'brush',
        isInteractingWithLand: true
      }),
      false,
      'Inspecting a land must keep floating AR land labels available'
    );
    assert.equal(
      shouldHideOtherLandLabelsForTooling({
        mode: 'draw',
        activeKeyTool: 'brush',
        tool: 'brush',
        isArViewOnly: true
      }),
      false,
      'View-in-AR session must keep floating AR land labels visible'
    );
  });

  test('MobileStudio and ARViewportCanvas wire hideOtherLandLabelsForTooling to suppress ARFloatingLandLabels and 60fps label projection', () => {
    const mobileSrc = readSrc('client/src/components/MobileStudio.jsx');
    const viewportSrc = readSrc('client/src/components/studio/ARViewportCanvas.jsx');

    assert.match(mobileSrc, /shouldHideOtherLandLabelsForTooling/);
    assert.match(mobileSrc, /const hideFloatingLandLabelsRef = useRef\(false\);/);
    assert.match(mobileSrc, /const hideOtherLandLabelsForTooling = shouldHideOtherLandLabelsForTooling\(\{/);
    assert.match(mobileSrc, /hideFloatingLandLabelsRef\.current = hideOtherLandLabelsForTooling;/);
    assert.match(mobileSrc, /hideFloatingLandLabelsRef=\{hideFloatingLandLabelsRef\}/);
    assert.match(
      mobileSrc,
      /\(pol\.calibrationReady \|\| isArViewOnly\) &&\s*!hideOtherLandLabelsForTooling &&[\s\S]*?<ARFloatingLandLabels/
    );

    assert.match(viewportSrc, /hideFloatingLandLabelsRef = null,/);
    assert.match(
      viewportSrc,
      /!hideFloatingLandLabelsRef\?\.current &&[\s\S]*?projectArLandCenterLabels\(/
    );
  });
});
