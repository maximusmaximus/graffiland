import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { listProposals } from '../shared/proposalQueueService.mjs';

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

describe('Governance proposals visibility, icon-only Gov menu & Notification Bell routing', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-gov-bell-'));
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

  test('listProposals supports parcelIds scoping across multiple governed lands and handles empty parcelIds', async () => {
    const executed = [];
    const mockDb = {
      async all(sql, params) {
        executed.push({ sql, params });
        if (sql.includes('land_dao_votes')) return [];
        return [
          {
            id: 'prop_land_b',
            parcel_id: 'GLAND-LAND-B',
            land_display_name: 'Neon Rooftop',
            sculpture_id: '',
            queue_type: 'activity',
            action: 'deploy_activity',
            title: 'Deploy Scavenger Hunt',
            summary: 'Adds 5 clues across Neon Rooftop.',
            payload_json: '{}',
            payload_hash: '',
            proposer_sub: 'agent-1',
            proposer_role: 'ai_agent',
            proposer_name: 'ScoutBot',
            proposer_address: '',
            proposer_signature: '',
            pairing_code: '',
            governance_mode: 'landholder',
            required_approvals: 1,
            accept_count: 0,
            reject_count: 0,
            requires_presence: 0,
            requires_pol: 0,
            status: 'pending',
            decision_by_sub: '',
            decision_signer_address: '',
            decision_signature: '',
            decision_note: '',
            execution_result_json: '{}',
            created_at: '2026-12-04T10:00:00.000Z',
            updated_at: '2026-12-04T10:00:00.000Z',
            resolved_at: '',
            expires_at: '2026-12-11T10:00:00.000Z'
          }
        ];
      }
    };

    const emptyOut = await listProposals(mockDb, { parcelIds: [], status: 'pending' });
    assert.equal(emptyOut.total, 0);
    assert.deepEqual(emptyOut.proposals, []);
    assert.equal(executed.length, 0, 'Empty parcelIds should short-circuit without querying DB');

    const scopedOut = await listProposals(mockDb, {
      parcelIds: ['gland-land-a', 'gland-land-b'],
      status: 'pending'
    });
    assert.equal(scopedOut.total, 1);
    assert.equal(scopedOut.proposals[0].id, 'prop_land_b');
    assert.equal(scopedOut.proposals[0].landDisplayName, 'Neon Rooftop');
    const queryCall = executed.find((c) => c.sql.includes('proposal_queues'));
    assert.ok(queryCall.sql.includes('pq.parcel_id IN (?, ?)'));
    assert.ok(queryCall.params.includes('GLAND-LAND-A'));
    assert.ok(queryCall.params.includes('GLAND-LAND-B'));
  });

  test('GovernancePanel defaults to All My Governed Lands so pending proposals on any governed land appear immediately', async () => {
    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      fetchedUrls.push(u);
      if (u.includes('/api/governance/lands')) {
        return new Response(
          JSON.stringify({
            lands: [
              {
                parcelId: 'GLAND-EMPTY-1',
                displayName: 'GOT CRYPTO BROTENDOS',
                customName: 'GOT CRYPTO BROTENDOS',
                governanceMode: 'landholder',
                role: 'landholder',
                preset: '',
                pendingProposals: 0
              },
              {
                parcelId: 'GLAND-ACTIVE-2',
                displayName: 'Solar Plaza',
                customName: 'Solar Plaza',
                governanceMode: 'landholder',
                role: 'landholder',
                preset: '',
                pendingProposals: 1
              },
              {
                parcelId: 'GLAND-ACTIVE-3',
                displayName: 'Neon Rooftop',
                customName: 'Neon Rooftop',
                governanceMode: 'dao',
                role: 'dao_member',
                preset: '3-of-5',
                quorumThreshold: 3,
                memberCap: 5,
                seatIndex: 1,
                pendingProposals: 1
              }
            ],
            totalGovernedLands: 3,
            totalPendingProposals: 2
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/proposals')) {
        if (u.includes('parcelId=GLAND-EMPTY-1')) {
          return new Response(JSON.stringify({ proposals: [], total: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: 'prop_solar_1',
                parcelId: 'GLAND-ACTIVE-2',
                landDisplayName: 'Solar Plaza',
                queueType: 'trigger',
                action: 'create_trigger',
                title: 'Add Welcome Bell Trigger',
                summary: 'Chimes when someone enters Solar Plaza.',
                proposerRole: 'ai_agent',
                proposerName: 'SparkBot',
                governanceMode: 'landholder',
                requiredApprovals: 1,
                acceptCount: 0,
                rejectCount: 0,
                status: 'pending'
              },
              {
                id: 'prop_neon_2',
                parcelId: 'GLAND-ACTIVE-3',
                landDisplayName: 'Neon Rooftop',
                queueType: 'activity',
                action: 'deploy_activity',
                title: 'Deploy Hidden Signal Hunt',
                summary: 'Launches an interactive treasure hunt.',
                proposerRole: 'other_human',
                proposerName: 'Max',
                governanceMode: 'dao',
                requiredApprovals: 3,
                acceptCount: 1,
                rejectCount: 0,
                status: 'pending'
              }
            ],
            total: 2
          }),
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
    const { container, getByTestId, findByTestId } = RTL.render(
      React.createElement(GovernancePanel, {
        open: true,
        user: { id: 'u-1', username: 'owner' },
        initialTab: 'manage',
        initialParcelId: '',
        initialProposalId: 'prop_neon_2',
        isMobile: false,
        onClose: () => {}
      })
    );

    const card1 = await findByTestId('gov-proposal-card-prop_solar_1');
    const card2 = await findByTestId('gov-proposal-card-prop_neon_2');
    assert.ok(card1.textContent.includes('Solar Plaza'));
    assert.ok(card2.textContent.includes('Neon Rooftop'));
    assert.ok(card2.className.includes('is-highlighted'));

    // Highlighted proposal should be sorted first while keeping all others visible below
    const cards = Array.from(container.querySelectorAll('[data-testid^="gov-proposal-card-"]'));
    assert.equal(cards.length, 2);
    assert.equal(cards[0].getAttribute('data-testid'), 'gov-proposal-card-prop_neon_2');

    // Land dropdown stays on "" (All My Governed Lands) and queried governedOnly=1
    const landSelect = getByTestId('gov-manage-parcel-select');
    assert.equal(landSelect.value, '');
    assert.ok(
      fetchedUrls.some((u) => u.includes('/api/proposals') && u.includes('governedOnly=1')),
      'All My Governed Lands must fetch governedOnly=1 proposals'
    );

    // Filtering to an empty land shows a one-click rescue button back to All Lands
    RTL.fireEvent.change(landSelect, { target: { value: 'GLAND-EMPTY-1' } });
    const rescueBtn = await findByTestId('gov-show-all-lands-btn');
    assert.ok(rescueBtn.textContent.includes('2 pending proposals'));

    // Clicking rescue restores All My Governed Lands and both proposals cleanly
    RTL.fireEvent.click(rescueBtn);
    await findByTestId('gov-proposal-card-prop_solar_1');
    assert.equal(getByTestId('gov-manage-parcel-select').value, '');
    cleanup();
  });

  test('DesktopHub and StudioHudTopBar remove "Gov" word and standalone governance badges; alerts route strictly through Notification Bell', () => {
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    const mobileHudSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/StudioHudTopBar.jsx'),
      'utf8'
    );
    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );

    assert.ok(
      !desktopSrc.includes('>Gov<'),
      'Desktop topbar must not render the word "Gov" on the key menu'
    );
    assert.ok(
      !desktopSrc.includes('desktop-governance-badge'),
      'Desktop governance button must not display a separate notification badge'
    );
    assert.ok(
      !mobileHudSrc.includes('mobile-governance-badge'),
      'Mobile governance button must not display a separate notification badge'
    );
    assert.ok(
      desktopSrc.includes("openDesktopGovernance('', 'manage', String(item.meta?.proposalId || ''))"),
      'Clicking a proposal alert in Desktop Notification Bell must open Governance Manage Proposals across all lands'
    );
    assert.ok(
      mobileStudioSrc.includes("openMobileGovernance('', 'manage', String(item.meta?.proposalId || ''))"),
      'Clicking a proposal alert in Mobile Notification Bell must open Governance Manage Proposals across all lands'
    );
  });

  test('Regular Notification Bell displays pending governance proposals (deduplicated) and opens Governance on Review click', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({
            notifications: [
              {
                id: 'notif_prop_1',
                category: 'governance_proposals',
                severity: 'info',
                title: 'New Trigger proposal on Solar Plaza',
                message: 'SparkBot proposed "Add Welcome Bell Trigger".',
                parcelId: 'GLAND-ACTIVE-2',
                actionType: 'open_governance_proposal',
                actionLabel: 'Review proposal',
                read: false,
                createdAt: '2026-12-04T10:00:00.000Z',
                meta: {
                  proposalId: 'prop_solar_1',
                  queueType: 'trigger',
                  status: 'pending'
                }
              }
            ],
            unreadCount: 1,
            preferences: { governance_proposals: true }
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
                parcelId: 'GLAND-ACTIVE-2',
                landDisplayName: 'Solar Plaza',
                queueType: 'trigger',
                action: 'create_trigger',
                title: 'Add Welcome Bell Trigger',
                proposerName: 'SparkBot',
                status: 'pending',
                createdAt: '2026-12-04T10:00:00.000Z'
              },
              {
                id: 'prop_neon_2',
                parcelId: 'GLAND-ACTIVE-3',
                landDisplayName: 'Neon Rooftop',
                queueType: 'activity',
                action: 'deploy_activity',
                title: 'Deploy Hidden Signal Hunt',
                proposerName: 'Max',
                status: 'pending',
                createdAt: '2026-12-04T11:00:00.000Z'
              }
            ],
            total: 2
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { default: NotificationCenter } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    const actions = [];
    const { container, findByTestId, findAllByTestId } = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-1', username: 'owner' },
        variant: 'desktop',
        pendingApprovals: [],
        onAction: (item) => actions.push(item)
      })
    );

    // Badge count must be 2 (1 server notif for prop_solar_1 deduplicated + 1 synthetic for prop_neon_2 = 2 total, NOT 3!)
    const badge = await findByTestId('notif-unread-badge');
    assert.equal(badge.textContent, '2');

    // Open the regular Notification Bell
    const bellBtn = container.querySelector('[data-notif-trigger="1"]');
    RTL.fireEvent.click(bellBtn);

    const govItems = await findAllByTestId('notif-gov-proposal-item');
    assert.equal(govItems.length, 2, 'Both pending governance proposals must appear in the Bell inbox');

    const reviewBtns = await findAllByTestId('notif-gov-review-btn');
    assert.equal(reviewBtns.length, 2);
    RTL.fireEvent.click(reviewBtns[0]);

    assert.equal(actions.length, 1);
    assert.equal(actions[0].actionType, 'open_governance_proposal');
    assert.ok(
      actions[0].meta?.proposalId === 'prop_neon_2' ||
        actions[0].meta?.proposalId === 'prop_solar_1'
    );
    cleanup();
  });
});
