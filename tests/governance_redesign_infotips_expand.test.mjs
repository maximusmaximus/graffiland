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

function installGovernanceMockFetch() {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/governance/lands')) {
      return new Response(
        JSON.stringify({
          lands: [
            {
              parcelId: 'GLAND-9Q8ZJF6X',
              displayName: 'GOT CRYPTO BROTENDOS',
              customName: 'GOT CRYPTO BROTENDOS',
              governanceMode: 'landholder',
              role: 'landholder',
              preset: '',
              pendingProposals: 0
            },
            {
              parcelId: 'GLAND-SOLAR1',
              displayName: 'Solar Plaza',
              customName: 'Solar Plaza',
              governanceMode: 'dao',
              role: 'dao_member',
              preset: '3-of-5',
              quorumThreshold: 3,
              memberCap: 5,
              seatIndex: 1,
              pendingProposals: 2
            }
          ],
          totalGovernedLands: 2,
          totalPendingProposals: 2
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('/api/proposals')) {
      return new Response(
        JSON.stringify({
          proposals: [
            {
              id: 'prop_solar_1',
              parcelId: 'GLAND-SOLAR1',
              landDisplayName: 'Solar Plaza',
              queueType: 'trigger',
              action: 'create_trigger',
              title: 'Add Welcome Bell Trigger',
              summary: 'Chimes when someone walks into Solar Plaza.',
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
    if (u.includes('/dao')) {
      return new Response(
        JSON.stringify({
          parcelId: 'GLAND-SOLAR1',
          active: true,
          dao: {
            preset: '3-of-5',
            quorumThreshold: 3,
            memberCap: 5,
            treasuryContractAddress: '',
            requirePresenceChat: false,
            requirePresenceProposals: true,
            requirePresenceMajorDecisions: true,
            requirePolMajorDecisions: false,
            members: []
          },
          overviewStats: {
            totalProposals: 3,
            pendingProposals: 2,
            acceptedProposals: 1,
            rejectedProposals: 0,
            totalVotesCast: 4,
            activeTriggersCount: 2,
            activeLinksCount: 1,
            physicalKeysCount: 0,
            activeActivitiesCount: 1
          },
          memberStats: [
            {
              id: 'm1',
              seatIndex: 1,
              displayName: 'Max',
              walletAddress: '0x1111111111111111111111111111111111111111',
              votesCast: 3,
              accepts: 3,
              rejects: 0,
              presenceVerifiedVotes: 2,
              participationPct: 100,
              isOriginalLandholder: true
            }
          ],
          treasury: { balances: [{ tokenSymbol: 'ETH', balanceDisplay: '0.50' }], ledger: [] },
          landSettings: { publicEditMode: 'proposal_required' }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

describe('Governance Redesign: Clean Cards, Per-Element InfoTips & Desktop Full-Expand', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-gov-redesign-'));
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

  test('Desktop Governance supports full-screen expansion via top emoji button and hides expand toggle on mobile', async () => {
    installGovernanceMockFetch();
    const { default: GovernancePanel } = await loadJsxModule(
      'client/src/components/GovernancePanel.jsx'
    );

    const desktopView = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'owner' },
        initialTab: 'lands',
        isMobile: false,
        onOpenActivities: () => {},
        onClose: () => {}
      })
    );

    const panel = desktopView.getByTestId('governance-panel');
    const backdrop = desktopView.getByTestId('governance-panel-backdrop');
    const expandBtn = desktopView.getByTestId('governance-expand-btn');

    assert.equal(panel.getAttribute('data-expanded'), 'false');
    assert.equal(expandBtn.getAttribute('aria-pressed'), 'false');

    RTL.fireEvent.click(expandBtn);
    assert.equal(panel.getAttribute('data-expanded'), 'true');
    assert.equal(expandBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(panel.className.includes('is-expanded'));
    assert.ok(backdrop.className.includes('is-expanded'));

    RTL.fireEvent.click(expandBtn);
    assert.equal(panel.getAttribute('data-expanded'), 'false');
    cleanup();

    const mobileView = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'owner' },
        initialTab: 'lands',
        isMobile: true,
        onClose: () => {}
      })
    );
    assert.equal(
      mobileView.queryByTestId('governance-expand-btn'),
      null,
      'Desktop full-expand button should not render on mobile'
    );
    cleanup();
  });

  test('Governed Lands removes squished map/coords/footprint clutter and provides search & quick filters', async () => {
    installGovernanceMockFetch();
    const { default: GovernancePanel } = await loadJsxModule(
      'client/src/components/GovernancePanel.jsx'
    );

    const { container, getByTestId, findByTestId, queryByTestId } = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'owner' },
        initialTab: 'lands',
        isMobile: false,
        onFocusParcel: () => {},
        onOpenLandManage: () => {},
        onClose: () => {}
      })
    );

    const solarCard = await findByTestId('gov-land-card-GLAND-SOLAR1');
    const broCard = getByTestId('gov-land-card-GLAND-9Q8ZJF6X');
    assert.ok(solarCard.querySelector('.gov-land-cube-svg'), 'Uses lightweight isometric cube icon');
    assert.ok(
      !/3D FOOTPRINT|SPATIAL CONTEXT|Geohash|Copy Coords/i.test(container.textContent),
      'Must not render squished map dimensions, geohash, or raw coordinate clutter'
    );
    assert.ok(
      !broCard.textContent.includes('GLAND-9Q8ZJF6X'),
      'Named land cards should hide raw internal parcel code clutter'
    );

    // Filter to "Needs Review" isolates Solar Plaza
    RTL.fireEvent.click(getByTestId('gov-lands-filter-pending'));
    assert.ok(getByTestId('gov-land-card-GLAND-SOLAR1'));
    assert.equal(queryByTestId('gov-land-card-GLAND-9Q8ZJF6X'), null);

    // Switch back to All and search by name
    RTL.fireEvent.click(getByTestId('gov-lands-filter-all'));
    RTL.fireEvent.change(getByTestId('gov-lands-search-input'), {
      target: { value: 'BROTENDOS' }
    });
    assert.ok(getByTestId('gov-land-card-GLAND-9Q8ZJF6X'));
    assert.equal(queryByTestId('gov-land-card-GLAND-SOLAR1'), null);
    cleanup();
  });

  test('Governance exposes (i) InfoTip help buttons next to every key element across all 4 tabs and hides dev env jargon', async () => {
    installGovernanceMockFetch();
    const { default: GovernancePanel } = await loadJsxModule(
      'client/src/components/GovernancePanel.jsx'
    );

    const { container, getByTestId, findByTestId } = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'owner' },
        initialTab: 'lands',
        isMobile: false,
        onOpenActivities: () => {},
        onClose: () => {}
      })
    );

    await findByTestId('gov-land-card-GLAND-SOLAR1');
    const getTipLabels = () =>
      Array.from(container.querySelectorAll('.info-tip-btn')).map((btn) =>
        btn.getAttribute('aria-label')
      );

    // Header + 4 tabs + lands toolbar + land cards
    const landsTips = getTipLabels();
    for (const expected of [
      'Info: How Governance Works',
      'Info: Activities & Games',
      'Info: Full-Screen View',
      'Info: Governed Lands',
      'Info: Manage Proposals',
      'Info: Create Proposal',
      'Info: Stats & Treasury',
      'Info: Finding & Managing Your Lands'
    ]) {
      assert.ok(landsTips.includes(expected), `Missing InfoTip "${expected}" on Governed Lands tab`);
    }

    // Tab 2: Manage Proposals
    RTL.fireEvent.click(getByTestId('gov-tab-manage'));
    await findByTestId('gov-proposal-card-prop_solar_1');
    const manageTips = getTipLabels();
    for (const expected of [
      'Info: Land Scope Filter',
      'Info: Proposal Status Filter',
      'Info: How Proposal Queues Work',
      'Info: Trigger Proposal',
      'Info: Accept or Reject'
    ]) {
      assert.ok(manageTips.includes(expected), `Missing InfoTip "${expected}" on Manage Proposals tab`);
    }

    // Tab 3: Create Proposal
    RTL.fireEvent.click(getByTestId('gov-tab-create'));
    await findByTestId('gov-create-form');
    const createTips = getTipLabels();
    for (const expected of [
      'Info: Target Land',
      'Info: Proposal Queues',
      'Info: Proposal Title',
      'Info: Proposal Summary',
      'Info: Public Editing Mode',
      'Info: Submitting a Proposal'
    ]) {
      assert.ok(createTips.includes(expected), `Missing InfoTip "${expected}" on Create Proposal tab`);
    }

    // Tab 4: Stats & Treasury
    RTL.fireEvent.click(getByTestId('gov-tab-stats'));
    await findByTestId('dao-stats-panel');
    const statsTips = getTipLabels();
    for (const expected of [
      'Info: Land Stats & Treasury',
      'Info: Governance Model',
      'Info: DAO Treasury Balance',
      'Info: Proposals & Voting History',
      'Info: Active Land Features',
      'Info: How the Shared Treasury Works',
      'Info: Record a Treasury Deposit',
      'Info: DAO Member Participation',
      'Info: Treasury Ledger'
    ]) {
      assert.ok(statsTips.includes(expected), `Missing InfoTip "${expected}" on Stats & Treasury tab`);
    }

    assert.ok(
      !container.textContent.includes('ROBINHOOD_TREASURY_CONTRACT_ADDRESS'),
      'Internal env var name should not clutter the Governance Stats view'
    );
    cleanup();
  });
});
