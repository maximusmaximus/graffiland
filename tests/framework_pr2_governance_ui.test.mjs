import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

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
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('SPRAY.LAND Framework PR2: Governance Emoji HUD, GovernancePanel, PrimitivesPanel & Land DAO Settings UI', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-pr2-ui-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('New PR2 UI components contain zero forbidden "Virtual Land" wording and expose contextual InfoTips', () => {
    for (const rel of [
      'client/src/components/GovernancePanel.jsx',
      'client/src/components/PrimitivesPanel.jsx',
      'client/src/components/LandDaoSettingsCard.jsx'
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!/Virtual Land/i.test(src), `${rel} must never mention "Virtual Land"`);
      assert.ok(src.includes('<InfoTip'), `${rel} must provide contextual (i) InfoTip help`);
    }
  });

  test('StudioHudTopBar renders clean Governance emoji button immediately LEFT of the notification bell without separate Gov badge', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );
    let openedGov = 0;
    const { container, getByTestId, queryByTestId } = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-1', username: 'builder', name: 'Builder' },
        mode: 'draw',
        dockOpen: false,
        voxels: [],
        originStatus: { originBlocked: false },
        sceneScan: { optimal: true },
        onOpenGovernance: () => {
          openedGov += 1;
        }
      })
    );

    const govBtn = getByTestId('mobile-governance-btn');
    assert.equal(
      queryByTestId('mobile-governance-badge'),
      null,
      'Governance proposal badges belong strictly in the regular Notification Bell, not on the Gov icon'
    );

    // Verify Governance emoji sits immediately before the notification bell wrapper in DOM order
    const topRightRow = container.querySelector('.mobile-top-hud-row');
    assert.ok(topRightRow, 'Top-right mobile HUD row must render');
    const children = Array.from(topRightRow.children);
    assert.equal(children[0], govBtn, 'Governance emoji must be immediately to the left of the bell');

    RTL.fireEvent.click(govBtn);
    assert.equal(openedGov, 1);
    cleanup();
  });

  test('GovernancePanel renders Governed Lands (Create / Manage / Copy icons), typed queues & strict Accept/Reject only', async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method || 'GET', body: init.body });
      if (u.includes('/api/governance/lands')) {
        return new Response(
          JSON.stringify({
            lands: [
              {
                parcelId: 'GLAND-9Q9P1',
                displayName: 'Solar Plaza',
                customName: 'Solar Plaza',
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
      if (u.includes('/api/lands/GLAND-9Q9P1/dao') && (!init.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-9Q9P1',
            active: true,
            dao: {
              preset: '3-of-5',
              quorumThreshold: 3,
              memberCap: 5,
              requirePresenceChat: false,
              requirePresenceProposals: false,
              requirePresenceMajorDecisions: true,
              requirePolMajorDecisions: true,
              members: []
            },
            landSettings: { publicEditMode: 'proposal_required' }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/proposals')) {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: 'prop_demo_1',
                parcelId: 'GLAND-9Q9P1',
                queueType: 'trigger',
                action: 'create_trigger',
                title: 'Add Welcome Chime Trigger',
                summary: 'Chimes when someone enters Solar Plaza.',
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
      if (u.includes('/vote')) {
        return new Response(
          JSON.stringify({ status: 'pending', acceptCount: 2, requiredApprovals: 3 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { default: GovernancePanel } = await loadJsxModule(
      'client/src/components/GovernancePanel.jsx'
    );
    const { getByTestId, findByTestId } = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'builder' },
        initialTab: 'lands',
        isMobile: true,
        onClose: () => {}
      })
    );

    // Governed Land card with Create, Manage, Copy icons
    await findByTestId('gov-land-card-GLAND-9Q9P1');
    assert.ok(getByTestId('gov-land-create-GLAND-9Q9P1'));
    assert.ok(getByTestId('gov-land-manage-GLAND-9Q9P1'));
    assert.ok(getByTestId('gov-land-copy-GLAND-9Q9P1'));

    // Switch to Manage Proposals -> Accept / Reject only
    RTL.fireEvent.click(getByTestId('gov-land-manage-GLAND-9Q9P1'));
    const card = await findByTestId('gov-proposal-card-prop_demo_1');
    const acceptBtn = getByTestId('gov-accept-btn-prop_demo_1');
    const rejectBtn = getByTestId('gov-reject-btn-prop_demo_1');
    assert.ok(acceptBtn && rejectBtn);
    assert.equal(card.querySelectorAll('.gov-decision-row button').length, 2);

    RTL.fireEvent.click(acceptBtn);
    await new Promise((r) => setTimeout(r, 30));
    const voteCall = calls.find((c) => c.url.includes('/vote'));
    assert.ok(voteCall, 'Clicking Accept must invoke DAO vote endpoint');
    assert.equal(JSON.parse(voteCall.body).decision, 'accept');
    cleanup();
  });

  test('PrimitivesPanel renders Triggers & Surface Links and LandDaoSettingsCard exposes 3-of-5/5-of-9/6-of-11 wizard', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/triggers')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-9Q9P1',
            role: 'landholder',
            triggers: [
              {
                id: 'trg_1',
                name: 'Tap Bell',
                triggerType: 'press_tap',
                actionType: 'notify',
                fireCount: 2,
                isHidden: false
              }
            ],
            hiddenCount: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/links')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-9Q9P1',
            role: 'landholder',
            links: [
              {
                id: 'lnk_1',
                title: 'Poster Archive',
                linkType: 'old_medium',
                direction: 'bidirectional',
                targetUrl: 'https://spray.land/poster',
                surfaceAttachment: { face: 'north' },
                media: { fullResPolicy: 'creator_url', previewUrl: '' }
              }
            ],
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/dao')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-9Q9P1',
            active: false,
            canActivateDao: true,
            eligibleChatMemberCount: 5,
            landSettings: {
              publicEditMode: 'proposal_required',
              allowPublicTriggers: true,
              allowPublicLinks: true
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { default: PrimitivesPanel } = await loadJsxModule(
      'client/src/components/PrimitivesPanel.jsx'
    );
    const { default: LandDaoSettingsCard } = await loadJsxModule(
      'client/src/components/LandDaoSettingsCard.jsx'
    );

    const primView = RTL.render(
      React.createElement(PrimitivesPanel, {
        parcelId: 'GLAND-9Q9P1',
        user: { id: 'u-1' }
      })
    );
    await primView.findByTestId('prim-trigger-row-trg_1');
    await primView.findByTestId('prim-link-row-lnk_1');
    cleanup();

    const daoView = RTL.render(
      React.createElement(LandDaoSettingsCard, {
        parcelId: 'GLAND-9Q9P1'
      })
    );
    const toggleBtn = await daoView.findByTestId('land-dao-toggle-wizard-btn');
    RTL.fireEvent.click(toggleBtn);
    assert.ok(daoView.getByTestId('dao-preset-3-of-5'));
    assert.ok(daoView.getByTestId('dao-preset-5-of-9'));
    assert.ok(daoView.getByTestId('dao-preset-6-of-11'));
    assert.equal(daoView.getByTestId('dao-activate-submit-btn').disabled, true);
    RTL.fireEvent.click(daoView.getByTestId('dao-confirm-delegation-checkbox'));
    assert.equal(daoView.getByTestId('dao-activate-submit-btn').disabled, false);
    cleanup();
  });
});
