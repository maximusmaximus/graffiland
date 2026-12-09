import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  formatActionLabel,
  formatRelativeTimeShort,
  formatTriggerFireOutcome,
  linkDraftToPayload,
  linkToFormDraft,
  triggerDraftToPayload,
  triggerToFormDraft
} from '../client/src/components/primitives/primitivesConstants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteAdapter(sqliteDb) {
  return {
    get: async (sql, params = []) => sqliteDb.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqliteDb.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const info = sqliteDb.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0), lastRowId: info?.lastInsertRowid };
    }
  };
}

describe('Triggers & Links Panel Refactor: Modify, Delete, Proposal Queues & UX', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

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
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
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
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    origFetch = globalThis.fetch;
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-trigger-manage-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    globalThis.fetch = origFetch;
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Pure form helpers format human action labels, convert drafts cleanly, and validate https URLs', () => {
    assert.equal(formatActionLabel('reveal_hidden'), 'Reveal Hidden Links');
    assert.equal(formatActionLabel('open_link'), 'Open Link');
    assert.equal(formatActionLabel('notify'), 'Show Notice');

    const draft = triggerToFormDraft({
      id: 'trg_1',
      name: 'SoundCloud Link',
      triggerType: 'press_tap',
      actionType: 'open_link',
      actionPayload: { url: 'https://soundcloud.com/voidride', customFlag: true },
      cooldownSec: 15,
      isHidden: true,
      unlockMode: 'key',
      hasUnlockSecret: true,
      unlockHint: 'Ask DJ'
    });
    assert.equal(draft.actionUrl, 'https://soundcloud.com/voidride');
    assert.equal(draft.hasExistingSecret, true);
    assert.equal(draft.unlockSecret, '');

    const payload = triggerDraftToPayload(
      { ...draft, name: 'Updated Set', actionUrl: 'https://soundcloud.com/voidride/live' },
      { sculptureId: 'sc_9' }
    );
    assert.equal(payload.name, 'Updated Set');
    assert.equal(payload.sculptureId, 'sc_9');
    assert.equal(payload.actionPayload.url, 'https://soundcloud.com/voidride/live');
    assert.equal(payload.actionPayload.customFlag, true);
    assert.equal(payload.cooldownSec, 15);
    assert.equal(Object.prototype.hasOwnProperty.call(payload, 'unlockSecret'), false);

    // Unsafe javascript: URL is stripped by formatTriggerFireOutcome
    const unsafeOutcome = formatTriggerFireOutcome(
      { name: 'Bad', actionType: 'open_link' },
      { outcome: { actionType: 'open_link', actionPayload: { url: 'javascript:alert(1)' } } }
    );
    assert.equal(unsafeOutcome.actionUrl, '');

    const safeOutcome = formatTriggerFireOutcome(
      { name: 'SoundCloud Link', actionType: 'open_link' },
      {
        outcome: {
          actionType: 'open_link',
          actionPayload: { url: 'https://soundcloud.com/voidride' }
        }
      }
    );
    assert.equal(safeOutcome.actionUrl, 'https://soundcloud.com/voidride');
  });

  test('2. Trigger service & proposal queues support direct edit/delete, secret preservation, link unbinding, unsafe URL rejection, and proposal execution', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-trg-svc-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const { fireTrigger, listTriggerAuditLog, listTriggers } = await import(
      '../shared/triggerService.mjs'
    );
    const {
      createLinkOrPropose,
      createTriggerOrPropose,
      deleteTriggerOrPropose,
      respondToProposal,
      updateTriggerOrPropose
    } = await import('../shared/proposalQueueService.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { issueSessionToken } = await import('../server/services/auth.mjs');

    const { server } = createAppServer();
    const rawDb = getDb();
    const db = createSqliteAdapter(rawDb);
    const nowIso = new Date().toISOString();

    try {
    const ownerUser = {
      id: 'u-trg-owner',
      email: 'owner@spray.land',
      wallet_address: '0x2222222222222222222222222222222222222222'
    };
    const visitorUser = {
      id: 'u-trg-visitor',
      email: 'visitor@spray.land',
      wallet_address: '0x3333333333333333333333333333333333333333'
    };
    const thirdUser = {
      id: 'u-trg-third',
      email: 'third@spray.land',
      wallet_address: '0x4444444444444444444444444444444444444444'
    };
    for (const [u, uname] of [
      [ownerUser, 'trgowner'],
      [visitorUser, 'trgvisitor'],
      [thirdUser, 'trgthird']
    ]) {
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`
        )
        .run(u.id, u.email, uname, uname, u.wallet_address, nowIso, nowIso);
    }

    const parcelId = 'GLAND-TRGMGMT1';
    rawDb
      .prepare(
        `INSERT OR REPLACE INTO land_parcels (
          parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
          latest_claimant_address, sculpture_count, updated_at
        ) VALUES (?, '9q8yy', 39.7285, -121.8375, ?, ?, ?, 1, ?)`
      )
      .run(parcelId, ownerUser.id, ownerUser.wallet_address, ownerUser.wallet_address, nowIso);
    rawDb
      .prepare(
        `INSERT OR REPLACE INTO land_volumes (
          parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
        ) VALUES (?, 39.7285, -121.8375, 20, 20, 12, ?)`
      )
      .run(parcelId, nowIso);

    // 2a) Create hidden key-locked trigger + bound hidden link
    const created = await createTriggerOrPropose(db, {
      parcelId,
      user: ownerUser,
      input: {
        name: 'Secret Drop',
        triggerType: 'press_tap',
        actionType: 'reveal_hidden',
        isHidden: true,
        unlockMode: 'key',
        unlockSecret: 'open-sesame',
        unlockHint: 'Magic phrase'
      }
    });
    assert.equal(created.status, 'created');
    const trgId = created.trigger.id;
    assert.equal(created.trigger.hasUnlockSecret, true);

    await createLinkOrPropose(db, {
      parcelId,
      user: ownerUser,
      input: {
        linkType: 'web',
        title: 'Hidden SoundCloud',
        targetUrl: 'https://soundcloud.com/voidride',
        isHidden: true,
        unlockTriggerId: trgId
      }
    });

    // Fire once so fireCount = 1
    await fireTrigger(db, { triggerId: trgId, user: visitorUser, unlockSecret: 'open-sesame' });

    // 2b) Update WITHOUT re-entering unlockSecret -> preserves hash & fireCount!
    const upd1 = await updateTriggerOrPropose(db, {
      triggerId: trgId,
      user: ownerUser,
      input: {
        name: 'SoundCloud VIP Drop',
        description: 'Tap to reveal the new mix',
        cooldownSec: 0,
        isHidden: true,
        unlockMode: 'key'
      }
    });
    assert.equal(upd1.status, 'updated');
    assert.equal(upd1.trigger.name, 'SoundCloud VIP Drop');
    assert.equal(upd1.trigger.fireCount, 1);
    assert.equal(upd1.trigger.hasUnlockSecret, true);
    // Original secret STILL unlocks it; wrong secret rejected
    await assert.rejects(
      () => fireTrigger(db, { triggerId: trgId, user: visitorUser, unlockSecret: 'wrong-key' }),
      /requires the matching/i
    );
    await fireTrigger(db, { triggerId: trgId, user: visitorUser, unlockSecret: 'open-sesame' });

    // 2c) Reject unsafe javascript: / http: / private URL in actionPayload
    for (const badUrl of [
      'javascript:alert(1)',
      'http://soundcloud.com/insecure',
      'https://127.0.0.1/secret'
    ]) {
      await assert.rejects(
        () =>
          updateTriggerOrPropose(db, {
            triggerId: trgId,
            user: ownerUser,
            input: { actionType: 'open_link', actionPayload: { url: badUrl } }
          }),
        /https|Private|Invalid/i
      );
    }

    // 2d) Visitor on proposal_required land submits update_trigger proposal (no plaintext secret in DB!)
    const editProp = await updateTriggerOrPropose(db, {
      triggerId: trgId,
      user: visitorUser,
      input: {
        name: 'Community Renamed Drop',
        actionType: 'open_link',
        actionPayload: { url: 'https://soundcloud.com/voidride/vip' },
        isHidden: true,
        unlockMode: 'key',
        unlockSecret: 'super-secret-phrase-xyz'
      }
    });
    assert.equal(editProp.status, 'pending_approval');
    const propRow = rawDb
      .prepare('SELECT payload_json FROM proposal_queues WHERE id = ?')
      .get(editProp.proposal.id);
    assert.equal(String(propRow.payload_json).includes('super-secret-phrase-xyz'), false);

    // Owner accepts update_trigger proposal -> trigger updates in place!
    await respondToProposal(db, {
      proposalId: editProp.proposal.id,
      decision: 'accept',
      user: ownerUser
    });
    const afterPropList = await listTriggers(db, { parcelId, user: ownerUser, includeHidden: true });
    const afterPropTrg = afterPropList.triggers.find((t) => t.id === trgId);
    assert.equal(afterPropTrg.name, 'Community Renamed Drop');
    assert.equal(afterPropTrg.actionType, 'open_link');
    assert.equal(afterPropTrg.actionPayload.url, 'https://soundcloud.com/voidride/vip');

    // Un-hiding clears secret hash
    const unhidden = await updateTriggerOrPropose(db, {
      triggerId: trgId,
      user: ownerUser,
      input: { isHidden: false }
    });
    assert.equal(unhidden.trigger.isHidden, false);
    assert.equal(unhidden.trigger.hasUnlockSecret, false);
    assert.equal(unhidden.trigger.unlockMode, 'none');

    // 2e) Visitor submits delete_trigger proposal -> owner accepts -> disables trigger & unbinds link!
    const delProp = await deleteTriggerOrPropose(db, {
      triggerId: trgId,
      user: visitorUser
    });
    assert.equal(delProp.status, 'pending_approval');
    await respondToProposal(db, {
      proposalId: delProp.proposal.id,
      decision: 'accept',
      user: ownerUser
    });
    const remaining = await listTriggers(db, { parcelId, user: ownerUser, includeHidden: true });
    assert.equal(remaining.triggers.length, 0);
    const linkRow = rawDb
      .prepare('SELECT unlock_trigger_id FROM entity_links WHERE parcel_id = ? AND enabled = 1')
      .get(parcelId);
    assert.equal(linkRow.unlock_trigger_id, '');
    await assert.rejects(() => fireTrigger(db, { triggerId: trgId, user: ownerUser }), /not found/i);

    // 2f) open_direct land: creator edits & deletes their OWN trigger directly, while thirdUser proposes
    rawDb
      .prepare(
        `INSERT OR REPLACE INTO land_settings (parcel_id, owner_sub, owner_address, public_edit_mode, allow_public_triggers, allow_public_links, updated_at)
         VALUES (?, ?, ?, 'open_direct', 1, 1, ?)`
      )
      .run(parcelId, ownerUser.id, ownerUser.wallet_address, nowIso);
    const openTrg = await createTriggerOrPropose(db, {
      parcelId,
      user: visitorUser,
      input: { name: 'Visitor Bell', triggerType: 'press_tap', actionType: 'notify' }
    });
    assert.equal(openTrg.status, 'created');
    const thirdAttempt = await deleteTriggerOrPropose(db, {
      triggerId: openTrg.trigger.id,
      user: thirdUser
    });
    assert.equal(thirdAttempt.status, 'pending_approval');
    const ownEdit = await updateTriggerOrPropose(db, {
      triggerId: openTrg.trigger.id,
      user: visitorUser,
      input: { name: 'Visitor Chime' }
    });
    assert.equal(ownEdit.status, 'updated');
    assert.equal(ownEdit.trigger.name, 'Visitor Chime');
    const ownDel = await deleteTriggerOrPropose(db, {
      triggerId: openTrg.trigger.id,
      user: visitorUser
    });
    assert.equal(ownDel.status, 'deleted');

    // 2g) Live Express HTTP round-trip (PATCH & DELETE /api/triggers/:id + audit log)
    const token = issueSessionToken(ownerUser);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    };
      const postRes = await origFetch(`${baseUrl}/api/lands/${parcelId}/triggers`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'SoundCloud Link',
          triggerType: 'press_tap',
          actionType: 'reveal_hidden'
        })
      });
      assert.equal(postRes.status, 200);
      const { trigger: httpTrg } = await postRes.json();

      // Unauthenticated PATCH/DELETE -> 401
      const unauthPatch = await origFetch(`${baseUrl}/api/triggers/${httpTrg.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Hijack' })
      });
      assert.equal(unauthPatch.status, 401);
      const unauthDel = await origFetch(`${baseUrl}/api/triggers/${httpTrg.id}`, {
        method: 'DELETE'
      });
      assert.equal(unauthDel.status, 401);

      // Fire once
      const fireRes = await origFetch(`${baseUrl}/api/triggers/${httpTrg.id}/fire`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({})
      });
      assert.equal(fireRes.status, 200);

      // PATCH modify to open_link with SoundCloud URL
      const patchRes = await origFetch(`${baseUrl}/api/triggers/${httpTrg.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'SoundCloud Set',
          actionType: 'open_link',
          actionPayload: { url: 'https://soundcloud.com/voidride/set' },
          cooldownSec: 10
        })
      });
      assert.equal(patchRes.status, 200);
      const patchJson = await patchRes.json();
      assert.equal(patchJson.status, 'updated');
      assert.equal(patchJson.trigger.name, 'SoundCloud Set');
      assert.equal(patchJson.trigger.actionType, 'open_link');
      assert.equal(patchJson.trigger.fireCount, 1);
      assert.equal(patchJson.trigger.cooldownSec, 10);

      // DELETE removes trigger
      const delRes = await origFetch(`${baseUrl}/api/triggers/${httpTrg.id}`, {
        method: 'DELETE',
        headers: authHeaders
      });
      assert.equal(delRes.status, 200);
      const delJson = await delRes.json();
      assert.equal(delJson.deleted, true);

      const audit = await listTriggerAuditLog(db, { parcelId, triggerId: httpTrg.id });
      const events = audit.map((e) => e.eventType);
      assert.ok(events.includes('created'));
      assert.ok(events.includes('fired'));
      assert.ok(events.includes('updated'));
      assert.ok(events.includes('deleted'));
    } finally {
      server.closeAllConnections?.();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore open SQLite handle on Windows
      }
    }
  });

  test('3. Refactored PrimitivesPanel supports inline Edit, Escape cancel, two-step Delete confirm, friendly labels, Open Link banner, and attach-hidden-link shortcut', async () => {
    let stateTriggers = [
      {
        id: 'trg_sc',
        name: 'SoundCloud Link',
        description: '',
        triggerType: 'press_tap',
        actionType: 'reveal_hidden',
        actionPayload: {},
        cooldownSec: 0,
        fireCount: 1,
        isHidden: false
      }
    ];
    let stateLinks = [];
    const calls = [];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts.method || 'GET').toUpperCase();
      calls.push({ url: u, method, body: opts.body ? JSON.parse(opts.body) : null });

      if (u.includes('/api/lands/GLAND-DEMO/triggers') && method === 'GET') {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-DEMO',
            role: 'landholder',
            triggers: stateTriggers,
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/lands/GLAND-DEMO/links') && method === 'GET') {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-DEMO',
            role: 'landholder',
            links: stateLinks,
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/api/triggers/trg_sc') && method === 'PATCH') {
        const body = JSON.parse(opts.body);
        stateTriggers = stateTriggers.map((t) =>
          t.id === 'trg_sc'
            ? {
                ...t,
                name: body.name,
                actionType: body.actionType,
                actionPayload: body.actionPayload || {},
                cooldownSec: Number(body.cooldownSec || 0)
              }
            : t
        );
        return new Response(
          JSON.stringify({ status: 'updated', executedDirectly: true, trigger: stateTriggers[0] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/api/triggers/trg_sc/fire') && method === 'POST') {
        stateTriggers = stateTriggers.map((t) =>
          t.id === 'trg_sc' ? { ...t, fireCount: t.fireCount + 1 } : t
        );
        return new Response(
          JSON.stringify({
            fired: true,
            trigger: stateTriggers[0],
            outcome: {
              actionType: stateTriggers[0].actionType,
              actionPayload: stateTriggers[0].actionPayload,
              revealedLinks: []
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/api/triggers/trg_sc') && method === 'DELETE') {
        stateTriggers = stateTriggers.filter((t) => t.id !== 'trg_sc');
        return new Response(
          JSON.stringify({ status: 'deleted', deleted: true, triggerId: 'trg_sc', unboundLinks: 0 }),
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
    const view = RTL.render(
      React.createElement(PrimitivesPanel, {
        parcelId: 'GLAND-DEMO',
        sculptureId: 'sc_1',
        user: { id: 'u-1' }
      })
    );

    const row = await view.findByTestId('prim-trigger-row-trg_sc');
    // Shows friendly label instead of raw snake_case `reveal_hidden`
    assert.ok(row.textContent.includes('Reveal Hidden Links'));
    assert.equal(row.textContent.includes('reveal_hidden'), false);
    assert.ok(view.getByTestId('prim-bind-link-trigger-trg_sc'));

    // Clicking "+ Attach hidden link" opens LinkForm pre-checked hidden and pre-bound
    RTL.fireEvent.click(view.getByTestId('prim-bind-link-trigger-trg_sc'));
    const linkForm = view.getByTestId('prim-add-link-form');
    const hiddenCheck = linkForm.querySelector('input[type="checkbox"]');
    assert.equal(hiddenCheck?.checked, true);

    // Click Edit -> opens inline form; Escape cancels without PATCH
    RTL.fireEvent.click(view.getByTestId('prim-edit-trigger-trg_sc'));
    const editForm = view.getByTestId('prim-edit-trigger-form-trg_sc');
    RTL.fireEvent.keyDown(editForm, { key: 'Escape' });
    assert.equal(view.queryByTestId('prim-edit-trigger-form-trg_sc'), null);
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);

    // Edit to Open Link with SoundCloud URL + save
    RTL.fireEvent.click(view.getByTestId('prim-edit-trigger-trg_sc'));
    RTL.fireEvent.change(view.getByTestId('prim-edit-trigger-name-input'), {
      target: { value: 'SoundCloud Mix' }
    });
    RTL.fireEvent.change(view.getByTestId('prim-edit-trigger-action-select'), {
      target: { value: 'open_link' }
    });
    RTL.fireEvent.change(view.getByTestId('prim-edit-trigger-url-input'), {
      target: { value: 'https://soundcloud.com/voidride/mix' }
    });
    RTL.fireEvent.change(view.getByTestId('prim-edit-trigger-cooldown-input'), {
      target: { value: '30' }
    });
    RTL.fireEvent.submit(view.getByTestId('prim-edit-trigger-form-trg_sc'));

    await RTL.waitFor(() => {
      assert.ok(!view.queryByTestId('prim-edit-trigger-form-trg_sc'));
      assert.ok(view.getByTestId('prim-trigger-row-trg_sc').textContent.includes('SoundCloud Mix'));
    });
    const patchCall = calls.find((c) => c.method === 'PATCH');
    assert.ok(patchCall);
    assert.equal(patchCall.body.actionType, 'open_link');
    assert.equal(patchCall.body.actionPayload.url, 'https://soundcloud.com/voidride/mix');
    assert.equal(patchCall.body.cooldownSec, 30);

    // Fire open_link trigger -> banner displays Open Link button
    RTL.fireEvent.click(view.getByTestId('prim-fire-trigger-trg_sc'));
    const openAnchor = await view.findByTestId('prim-notice-open-link');
    assert.equal(openAnchor.getAttribute('href'), 'https://soundcloud.com/voidride/mix');

    // Two-step Delete: first click ONLY shows confirmation bar (no DELETE yet)
    RTL.fireEvent.click(view.getByTestId('prim-delete-trigger-trg_sc'));
    assert.ok(view.getByTestId('prim-delete-confirm-trg_sc'));
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);

    // Cancel closes confirmation safely
    RTL.fireEvent.click(view.getByTestId('prim-cancel-delete-trigger-trg_sc'));
    assert.equal(view.queryByTestId('prim-delete-confirm-trg_sc'), null);

    // Re-open & confirm DELETE
    RTL.fireEvent.click(view.getByTestId('prim-delete-trigger-trg_sc'));
    RTL.fireEvent.click(view.getByTestId('prim-confirm-delete-trigger-trg_sc'));
    await RTL.waitFor(() => {
      assert.ok(!view.queryByTestId('prim-trigger-row-trg_sc'));
    });
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 1);
    view.unmount();
  });

  test('4. PrimitivesPanel hides edit/delete for signed-out visitors, filters tabs/search cleanly, and Cloudflare Worker mirrors /api/triggers/:id routes', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/triggers')) {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-F1',
            role: 'other_human',
            triggers: [
              { id: 't1', name: 'Alpha Bell', triggerType: 'press_tap', actionType: 'notify', fireCount: 0 },
              { id: 't2', name: 'Beta Portal', triggerType: 'proximity_enter', actionType: 'transport', fireCount: 3 }
            ],
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          parcelId: 'GLAND-F1',
          role: 'other_human',
          links: [
            { id: 'l1', title: 'SoundCloud Page', linkType: 'web', direction: 'send', targetUrl: 'https://soundcloud.com/x' },
            { id: 'l2', title: 'Gallery Poster', linkType: 'media', direction: 'pull', targetUrl: 'https://spray.land/x' }
          ],
          hiddenCount: 0
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { default: PrimitivesPanel } = await loadJsxModule(
      'client/src/components/PrimitivesPanel.jsx'
    );

    // Signed-out visitor sees Fire only, zero Edit/Delete buttons
    const guestView = RTL.render(
      React.createElement(PrimitivesPanel, { parcelId: 'GLAND-F1', user: null })
    );
    await guestView.findByTestId('prim-trigger-row-t1');
    assert.ok(guestView.getByTestId('prim-fire-trigger-t1'));
    assert.equal(guestView.queryByTestId('prim-edit-trigger-t1'), null);
    assert.equal(guestView.queryByTestId('prim-delete-trigger-t1'), null);

    // Tabs + search filter work (4 total items -> search input shown)
    RTL.fireEvent.click(guestView.getByTestId('prim-tab-links'));
    assert.equal(guestView.queryByTestId('prim-trigger-row-t1'), null);
    assert.ok(guestView.getByTestId('prim-link-row-l1'));
    RTL.fireEvent.click(guestView.getByTestId('prim-tab-all'));
    RTL.fireEvent.change(guestView.getByTestId('prim-filter-input'), { target: { value: 'beta' } });
    assert.ok(guestView.getByTestId('prim-trigger-row-t2'));
    assert.equal(guestView.queryByTestId('prim-trigger-row-t1'), null);
    assert.equal(guestView.queryByTestId('prim-link-row-l1'), null);
    guestView.unmount();

    // Non-owner signed-in user gets Proposal copy in Edit & Delete confirmation
    const proposalView = RTL.render(
      React.createElement(PrimitivesPanel, { parcelId: 'GLAND-F1', user: { id: 'u-visitor' } })
    );
    await proposalView.findByTestId('prim-trigger-row-t1');
    RTL.fireEvent.click(proposalView.getByTestId('prim-edit-trigger-t1'));
    assert.ok(
      proposalView.getByTestId('prim-edit-trigger-submit-btn').textContent.includes('Proposal')
    );
    RTL.fireEvent.click(proposalView.getByTestId('prim-edit-trigger-cancel-btn'));
    RTL.fireEvent.click(proposalView.getByTestId('prim-delete-trigger-t1'));
    assert.ok(
      proposalView.getByTestId('prim-confirm-delete-trigger-t1').textContent.includes('Submit Removal')
    );
    proposalView.unmount();

    // Worker route parity check
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(workerSrc, /pathname\.match\(\/\^\\\/api\\\/triggers\\\/\(\[\^\/\]\+\)\$\/\)/);
    assert.match(workerSrc, /updateTriggerOrPropose\(d1Adapter/);
    assert.match(workerSrc, /deleteTriggerOrPropose\(d1Adapter/);
    assert.match(workerSrc, /pathname\.match\(\/\^\\\/api\\\/links\\\/\(\[\^\/\]\+\)\$\/\)/);
    assert.match(workerSrc, /updateLinkOrPropose\(d1Adapter/);
    assert.match(workerSrc, /listTriggerAuditLog\(d1Adapter,\s*\{[\s\S]*?sculptureId[\s\S]*?\buser\b/);
  });

  test('5. Surface Link inline edit: preview preserve/replace/remove, proposal queue, open_direct creator, unsafe URL rejection, and Express PATCH/PUT', async () => {
    // Pure helper round-trip
    const lDraft = linkToFormDraft({
      id: 'lnk_demo',
      linkType: 'media',
      direction: 'pull',
      title: 'Poster',
      description: 'Old note',
      targetUrl: 'https://spray.land/poster',
      surfaceAttachment: { face: 'north' },
      isHidden: true,
      unlockTriggerId: 'trg_9',
      media: { previewUrl: 'https://cdn.spray.land/p.webp', fullResPolicy: 'on_land_unlock' }
    });
    assert.equal(lDraft.existingPreviewUrl, 'https://cdn.spray.land/p.webp');
    assert.equal(lDraft.face, 'north');
    const lPayload = linkDraftToPayload({ ...lDraft, isHidden: false, removePreview: true });
    assert.equal(lPayload.unlockTriggerId, '');
    assert.equal(lPayload.removePreview, true);
    assert.equal(formatRelativeTimeShort(new Date(Date.now() - 180_000).toISOString()), '3m ago');

    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const tinyPngDataUrl2 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-lnk-edit-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const { listLinks } = await import('../shared/linkService.mjs');
    const {
      createLinkOrPropose,
      respondToProposal,
      updateLinkOrPropose
    } = await import('../shared/proposalQueueService.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { issueSessionToken } = await import('../server/services/auth.mjs');

    const { server } = createAppServer();
    const rawDb = getDb();
    const db = createSqliteAdapter(rawDb);
    const nowIso = new Date().toISOString();

    try {
      const ownerUser = {
        id: 'u-lnk-owner',
        email: 'lnkowner@spray.land',
        wallet_address: '0x5555555555555555555555555555555555555555'
      };
      const visitorUser = {
        id: 'u-lnk-visitor',
        email: 'lnkvisitor@spray.land',
        wallet_address: '0x6666666666666666666666666666666666666666'
      };
      const thirdUser = {
        id: 'u-lnk-third',
        email: 'lnkthird@spray.land',
        wallet_address: '0x7777777777777777777777777777777777777777'
      };
      for (const [u, uname] of [
        [ownerUser, 'lnkowner'],
        [visitorUser, 'lnkvisitor'],
        [thirdUser, 'lnkthird']
      ]) {
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
             VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`
          )
          .run(u.id, u.email, uname, uname, u.wallet_address, nowIso, nowIso);
      }

      const parcelId = 'GLAND-LNKEDIT1';
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO land_parcels (
            parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
            latest_claimant_address, sculpture_count, updated_at
          ) VALUES (?, '9q8yy', 39.7285, -121.8375, ?, ?, ?, 1, ?)`
        )
        .run(parcelId, ownerUser.id, ownerUser.wallet_address, ownerUser.wallet_address, nowIso);
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO land_volumes (
            parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
          ) VALUES (?, 39.7285, -121.8375, 20, 20, 12, ?)`
        )
        .run(parcelId, nowIso);

      // 5a) Create media link with offloaded R2 preview + custom UV coordinates
      const created = await createLinkOrPropose(db, {
        parcelId,
        user: ownerUser,
        input: {
          linkType: 'media',
          direction: 'bidirectional',
          title: 'Vinyl Cover',
          targetUrl: 'https://soundcloud.com/voidride/ep1',
          surfaceAttachment: { face: 'front', uv: { u: 0.25, v: 0.75 }, localOffset: { x: 1, y: 2, z: 0 } },
          isHidden: true,
          unlockTriggerId: 'trg_secret',
          previewDataUrl: tinyPngDataUrl,
          previewWidth: 256,
          previewHeight: 256,
          fullResPolicy: 'creator_url'
        },
        offloadPreviewFn: async ({ linkId }) => ({
          url: `https://api.spray.land/media/link-previews/${linkId}-v1.png`,
          key: `link-previews/${linkId}-v1.png`,
          bytes: 68,
          mimeType: 'image/png'
        })
      });
      assert.equal(created.status, 'created');
      const linkId = created.link.id;
      assert.equal(created.link.media.previewR2Key, `link-previews/${linkId}-v1.png`);

      // 5b) Partial edit without previewDataUrl preserves R2 preview & UV, updates default fullResUrl & clears unlockTriggerId when un-hidden
      const upd1 = await updateLinkOrPropose(db, {
        linkId,
        user: ownerUser,
        input: {
          title: 'Vinyl Cover Deluxe',
          description: 'Remastered artwork',
          targetUrl: 'https://soundcloud.com/voidride/ep1-deluxe',
          surfaceAttachment: { face: 'top' },
          isHidden: false
        }
      });
      assert.equal(upd1.status, 'updated');
      assert.equal(upd1.link.title, 'Vinyl Cover Deluxe');
      assert.equal(upd1.link.description, 'Remastered artwork');
      assert.equal(upd1.link.targetUrl, 'https://soundcloud.com/voidride/ep1-deluxe');
      assert.equal(upd1.link.media.fullResUrl, 'https://soundcloud.com/voidride/ep1-deluxe');
      assert.equal(upd1.link.media.previewUrl, `https://api.spray.land/media/link-previews/${linkId}-v1.png`);
      assert.equal(upd1.link.media.previewR2Key, `link-previews/${linkId}-v1.png`);
      assert.equal(upd1.link.media.previewWidth, 256);
      assert.equal(upd1.link.surfaceAttachment.face, 'top');
      assert.equal(upd1.link.surfaceAttachment.uv.u, 0.25);
      assert.equal(upd1.link.isHidden, false);
      assert.equal(upd1.link.unlockTriggerId, '');

      // 5c) Reject unsafe URLs on edit
      for (const badUrl of [
        'javascript:alert(1)',
        'http://example.com/plain',
        'https://127.0.0.1/internal'
      ]) {
        await assert.rejects(
          () => updateLinkOrPropose(db, { linkId, user: ownerUser, input: { targetUrl: badUrl } }),
          /https|Private|Invalid/i
        );
      }

      // 5d) Visitor submits update_link proposal with replacement preview -> Owner approves -> offloads v2 preview!
      const prop = await updateLinkOrPropose(db, {
        linkId,
        user: visitorUser,
        input: {
          title: 'Vinyl Cover Community Cut',
          fullResPolicy: 'on_land_unlock',
          previewDataUrl: tinyPngDataUrl2,
          previewWidth: 128,
          previewHeight: 128
        }
      });
      assert.equal(prop.status, 'pending_approval');
      assert.equal(prop.proposal.queueType, 'link');
      assert.equal(prop.proposal.action, 'update_link');

      await respondToProposal(db, {
        proposalId: prop.proposal.id,
        decision: 'accept',
        user: ownerUser,
        offloadPreviewFn: async ({ linkId: targetId }) => ({
          url: `https://api.spray.land/media/link-previews/${targetId}-v2.png`,
          key: `link-previews/${targetId}-v2.png`,
          bytes: 67,
          mimeType: 'image/png'
        })
      });
      const listedAfter = await listLinks(db, { parcelId, user: ownerUser, includeHidden: true });
      const afterLink = listedAfter.links.find((l) => l.id === linkId);
      assert.equal(afterLink.title, 'Vinyl Cover Community Cut');
      assert.equal(afterLink.media.fullResPolicy, 'on_land_unlock');
      assert.equal(afterLink.media.previewR2Key, `link-previews/${linkId}-v2.png`);
      assert.equal(afterLink.media.previewWidth, 128);

      // 5e) Explicit removePreview clears preview fields
      const cleared = await updateLinkOrPropose(db, {
        linkId,
        user: ownerUser,
        input: { removePreview: true }
      });
      assert.equal(cleared.link.media.previewUrl, '');
      assert.equal(cleared.link.media.previewR2Key, '');
      assert.equal(cleared.link.media.previewStatus, 'pending');

      // 5f) open_direct land with allow_public_links: creator edits own link directly; thirdUser queues proposal
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO land_settings (parcel_id, owner_sub, owner_address, public_edit_mode, allow_public_triggers, allow_public_links, updated_at)
           VALUES (?, ?, ?, 'open_direct', 1, 1, ?)`
        )
        .run(parcelId, ownerUser.id, ownerUser.wallet_address, nowIso);
      const visitorLink = await createLinkOrPropose(db, {
        parcelId,
        user: visitorUser,
        input: { linkType: 'web', title: 'Visitor Blog', targetUrl: 'https://example.org/blog' }
      });
      assert.equal(visitorLink.status, 'created');
      const thirdEdit = await updateLinkOrPropose(db, {
        linkId: visitorLink.link.id,
        user: thirdUser,
        input: { title: 'Third Party Rename' }
      });
      assert.equal(thirdEdit.status, 'pending_approval');
      const selfEdit = await updateLinkOrPropose(db, {
        linkId: visitorLink.link.id,
        user: visitorUser,
        input: { title: 'Visitor Zine' }
      });
      assert.equal(selfEdit.status, 'updated');
      assert.equal(selfEdit.link.title, 'Visitor Zine');

      // 5g) Live Express HTTP PATCH & PUT /api/links/:id round-trip
      const ownerToken = issueSessionToken(ownerUser);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const unauth = await origFetch(`${baseUrl}/api/links/${linkId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'No Auth' })
      });
      assert.equal(unauth.status, 401);

      const patchRes = await origFetch(`${baseUrl}/api/links/${linkId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'HTTP Patched Link', direction: 'send' })
      });
      assert.equal(patchRes.status, 200);
      const patchJson = await patchRes.json();
      assert.equal(patchJson.status, 'updated');
      assert.equal(patchJson.link.title, 'HTTP Patched Link');
      assert.equal(patchJson.link.direction, 'send');

      const putRes = await origFetch(`${baseUrl}/api/links/${linkId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'HTTP Put Link' })
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.link.title, 'HTTP Put Link');
    } finally {
      server.closeAllConnections?.();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore open SQLite handle on Windows
      }
    }
  });

  test('6. MCP exposes update_trigger/delete_trigger/update_link (paired agent always proposes) & trigger audit log enforces hidden-trigger privacy + cross-parcel isolation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-mcp-aud-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const { MCP_TOOLS } = await import('../shared/mcp/toolSchemas.mjs');
    const {
      connectMcpPairing,
      createLinkOrPropose,
      createMcpPairing,
      createTriggerOrPropose,
      deleteTriggerOrPropose,
      fireTrigger,
      handleMcpJsonRpc,
      listTriggerAuditLog
    } = await import('../shared/mcpService.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { issueSessionToken } = await import('../server/services/auth.mjs');

    const toolMap = new Map(MCP_TOOLS.map((t) => [t.name, t]));
    assert.deepEqual(toolMap.get('update_trigger')?.inputSchema?.required, ['triggerId']);
    assert.deepEqual(toolMap.get('delete_trigger')?.inputSchema?.required, ['triggerId']);
    assert.deepEqual(toolMap.get('update_link')?.inputSchema?.required, ['linkId']);

    const { server } = createAppServer();
    const rawDb = getDb();
    const db = createSqliteAdapter(rawDb);
    const nowIso = new Date().toISOString();

    try {
      const ownerUser = {
        id: 'u-mcp-owner',
        email: 'mcpowner@spray.land',
        name: 'MCPOwner',
        wallet_address: '0x8888888888888888888888888888888888888888'
      };
      const visitorUser = {
        id: 'u-mcp-visitor',
        email: 'mcpvisitor@spray.land',
        name: 'MCPVisitor',
        wallet_address: '0x9999999999999999999999999999999999999999'
      };
      for (const [u, uname] of [
        [ownerUser, 'mcpowner'],
        [visitorUser, 'mcpvisitor']
      ]) {
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
             VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`
          )
          .run(u.id, u.email, uname, uname, u.wallet_address, nowIso, nowIso);
      }

      const parcelA = 'GLAND-MCPAUD1';
      const parcelB = 'GLAND-MCPAUD2';
      for (const pid of [parcelA, parcelB]) {
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO land_parcels (
              parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
              latest_claimant_address, sculpture_count, updated_at
            ) VALUES (?, '9q8yy', 39.7285, -121.8375, ?, ?, ?, 1, ?)`
          )
          .run(pid, ownerUser.id, ownerUser.wallet_address, ownerUser.wallet_address, nowIso);
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO land_volumes (
              parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
            ) VALUES (?, 39.7285, -121.8375, 20, 20, 12, ?)`
          )
          .run(pid, nowIso);
      }

      const pubTrg = await createTriggerOrPropose(db, {
        parcelId: parcelA,
        user: ownerUser,
        input: { name: 'Public Bell', triggerType: 'press_tap', actionType: 'notify' }
      });
      const hidTrg = await createTriggerOrPropose(db, {
        parcelId: parcelA,
        user: ownerUser,
        input: {
          name: 'Vault Secret',
          triggerType: 'press_tap',
          actionType: 'reveal_hidden',
          isHidden: true,
          unlockMode: 'key',
          unlockSecret: 'vault-pass-42'
        }
      });
      const link = await createLinkOrPropose(db, {
        parcelId: parcelA,
        user: ownerUser,
        input: { linkType: 'web', title: 'Main Link', targetUrl: 'https://spray.land/a' }
      });

      // Pair an AI agent belonging to the owner — MUST still queue proposals (never direct execute!)
      const createdPairing = await createMcpPairing(db, {
        user: ownerUser,
        agentName: 'TestAgentBot',
        ttlHours: 2
      });
      const pairingCode = createdPairing.pairing.code;
      await connectMcpPairing(db, { pairingCode, agentName: 'TestAgentBot' });

      const callPaired = async (name, args) => {
        const res = await handleMcpJsonRpc(db, {
          pairingCode,
          rpcBody: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
          apiOrigin: 'https://api.spray.land'
        });
        return JSON.parse(res.result.content[0].text);
      };

      const mcpUpdTrg = await callPaired('update_trigger', {
        triggerId: pubTrg.trigger.id,
        name: 'Agent Renamed Bell',
        isHidden: true,
        unlockMode: 'key',
        unlockSecret: 'agent-secret-no-plaintext'
      });
      assert.equal(mcpUpdTrg.status, 'pending_approval');
      assert.equal(mcpUpdTrg.proposal.queueType, 'trigger');
      assert.equal(mcpUpdTrg.proposal.action, 'update_trigger');
      const propRow = rawDb
        .prepare('SELECT payload_json FROM proposal_queues WHERE id = ?')
        .get(mcpUpdTrg.proposal.id);
      assert.equal(String(propRow.payload_json).includes('agent-secret-no-plaintext'), false);

      const mcpDelTrg = await callPaired('delete_trigger', { triggerId: pubTrg.trigger.id });
      assert.equal(mcpDelTrg.status, 'pending_approval');
      assert.equal(mcpDelTrg.proposal.queueType, 'trigger');
      assert.equal(mcpDelTrg.proposal.action, 'delete_trigger');

      const mcpUpdLink = await callPaired('update_link', {
        linkId: link.link.id,
        title: 'Agent Link Title',
        targetUrl: 'https://spray.land/agent'
      });
      assert.equal(mcpUpdLink.status, 'pending_approval');
      assert.equal(mcpUpdLink.proposal.queueType, 'link');
      assert.equal(mcpUpdLink.proposal.action, 'update_link');

      // Generate audit events on public & hidden triggers, then soft-delete public trigger
      await fireTrigger(db, { triggerId: pubTrg.trigger.id, user: visitorUser });
      await assert.rejects(
        () => fireTrigger(db, { triggerId: hidTrg.trigger.id, user: visitorUser, unlockSecret: 'nope' }),
        /requires the matching/i
      );
      await fireTrigger(db, {
        triggerId: hidTrg.trigger.id,
        user: visitorUser,
        unlockSecret: 'vault-pass-42'
      });
      await deleteTriggerOrPropose(db, { triggerId: pubTrg.trigger.id, user: ownerUser });

      // Owner sees BOTH public and hidden triggers + triggerName preserved even after delete + actorAddress
      const ownerAudit = await listTriggerAuditLog(db, { parcelId: parcelA, user: ownerUser });
      assert.ok(ownerAudit.some((e) => e.triggerId === hidTrg.trigger.id && e.eventType === 'unlocked'));
      assert.ok(ownerAudit.some((e) => e.triggerId === hidTrg.trigger.id && e.eventType === 'denied'));
      const delEntry = ownerAudit.find(
        (e) => e.triggerId === pubTrg.trigger.id && e.eventType === 'deleted'
      );
      assert.equal(delEntry?.triggerName, 'Public Bell');
      assert.equal(delEntry?.triggerEnabled, false);
      assert.equal(delEntry?.actorAddress, ownerUser.wallet_address);

      // Visitor NEVER sees hidden trigger rows, actorAddress, or other users' actorSub
      const visitorAudit = await listTriggerAuditLog(db, { parcelId: parcelA, user: visitorUser });
      assert.equal(visitorAudit.some((e) => e.triggerId === hidTrg.trigger.id), false);
      assert.equal(visitorAudit.some((e) => e.eventType === 'unlocked'), false);
      assert.ok(visitorAudit.some((e) => e.triggerId === pubTrg.trigger.id && e.eventType === 'fired'));
      const ownerCreatedForVisitor = visitorAudit.find(
        (e) => e.triggerId === pubTrg.trigger.id && e.eventType === 'created'
      );
      assert.equal(ownerCreatedForVisitor?.actorAddress, '');
      assert.equal(ownerCreatedForVisitor?.actorSub, '');
      assert.equal(ownerCreatedForVisitor?.actorRole, 'landholder');

      // Cross-land triggerId probing returns []
      const crossParcel = await listTriggerAuditLog(db, {
        parcelId: parcelB,
        triggerId: pubTrg.trigger.id,
        user: ownerUser
      });
      assert.equal(crossParcel.length, 0);

      // Live Express HTTP audit route verifies privacy & auth
      const visitorToken = issueSessionToken(visitorUser);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const unauthRes = await origFetch(`${baseUrl}/api/lands/${parcelA}/triggers/audit`);
      assert.equal(unauthRes.status, 401);
      const httpVisRes = await origFetch(`${baseUrl}/api/lands/${parcelA}/triggers/audit`, {
        headers: { Authorization: `Bearer ${visitorToken}` }
      });
      assert.equal(httpVisRes.status, 200);
      const httpVisEntries = await httpVisRes.json();
      assert.equal(httpVisEntries.some((e) => e.triggerId === hidTrg.trigger.id), false);
      assert.ok(httpVisEntries.some((e) => e.triggerName === 'Public Bell'));
    } finally {
      server.closeAllConnections?.();
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore open SQLite handle on Windows
      }
    }
  });

  test('7. PrimitivesPanel supports inline Link edit (with Esc cancel & removePreview) and lazy Trigger Audit Log drawer (filter, refresh, auto-refresh on fire, hidden for guests)', async () => {
    let stateLinks = [
      {
        id: 'lnk_1',
        linkType: 'media',
        direction: 'bidirectional',
        title: 'Flyer Preview',
        description: 'First edition',
        targetUrl: 'https://spray.land/flyer',
        surfaceAttachment: { face: 'front' },
        isHidden: false,
        media: {
          previewUrl: 'https://cdn.spray.land/flyer.webp',
          fullResPolicy: 'creator_url'
        }
      }
    ];
    let auditEntries = [
      {
        id: 'aud_1',
        triggerId: 't_alpha',
        triggerName: 'Alpha Bell',
        triggerEnabled: true,
        triggerHidden: false,
        eventType: 'updated',
        actorRole: 'landholder',
        detail: { changedFields: ['name', 'actionType', 'cooldownSec'] },
        createdAt: new Date(Date.now() - 45_000).toISOString()
      },
      {
        id: 'aud_2',
        triggerId: 't_beta',
        triggerName: 'Beta Gate',
        triggerEnabled: true,
        triggerHidden: false,
        eventType: 'denied',
        actorRole: 'other_human',
        detail: { reason: 'cooldown', retryAfterSec: 12 },
        createdAt: new Date(Date.now() - 120_000).toISOString()
      }
    ];
    const calls = [];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts.method || 'GET').toUpperCase();
      calls.push({ url: u, method, body: opts.body ? JSON.parse(opts.body) : null });

      if (u.includes('/triggers/audit') && method === 'GET') {
        const parsed = new URL(u, 'https://spray.land');
        const filterId = parsed.searchParams.get('triggerId') || '';
        const filtered = filterId
          ? auditEntries.filter((e) => e.triggerId === filterId)
          : auditEntries;
        return new Response(JSON.stringify(filtered), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/lands/GLAND-UI7/triggers') && method === 'GET') {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-UI7',
            role: 'landholder',
            triggers: [
              { id: 't_alpha', name: 'Alpha Bell', triggerType: 'press_tap', actionType: 'notify', fireCount: 2 },
              { id: 't_beta', name: 'Beta Gate', triggerType: 'press_tap', actionType: 'reward', fireCount: 0 }
            ],
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/lands/GLAND-UI7/links') && method === 'GET') {
        return new Response(
          JSON.stringify({
            parcelId: 'GLAND-UI7',
            role: 'landholder',
            links: stateLinks,
            hiddenCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/api/links/lnk_1') && method === 'PATCH') {
        const body = JSON.parse(opts.body);
        stateLinks = stateLinks.map((l) =>
          l.id === 'lnk_1'
            ? {
                ...l,
                title: body.title,
                description: body.description || '',
                targetUrl: body.targetUrl,
                media: {
                  ...l.media,
                  previewUrl: body.removePreview ? '' : l.media.previewUrl
                }
              }
            : l
        );
        return new Response(
          JSON.stringify({ status: 'updated', executedDirectly: true, link: stateLinks[0] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.endsWith('/api/triggers/t_alpha/fire') && method === 'POST') {
        auditEntries = [
          {
            id: 'aud_3',
            triggerId: 't_alpha',
            triggerName: 'Alpha Bell',
            triggerEnabled: true,
            triggerHidden: false,
            eventType: 'fired',
            actorRole: 'landholder',
            detail: { actionType: 'notify' },
            createdAt: new Date().toISOString()
          },
          ...auditEntries
        ];
        return new Response(
          JSON.stringify({
            fired: true,
            outcome: { actionType: 'notify', actionPayload: {}, revealedLinks: [] }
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

    // Signed-out visitor does not see Log toggle or link Edit button
    const guestView = RTL.render(
      React.createElement(PrimitivesPanel, { parcelId: 'GLAND-UI7', user: null })
    );
    await guestView.findByTestId('prim-link-row-lnk_1');
    assert.equal(guestView.queryByTestId('prim-toggle-audit-btn'), null);
    assert.equal(guestView.queryByTestId('prim-edit-link-lnk_1'), null);
    guestView.unmount();

    // Signed-in landholder: zero audit fetch before expanding drawer
    calls.length = 0;
    const view = RTL.render(
      React.createElement(PrimitivesPanel, {
        parcelId: 'GLAND-UI7',
        sculptureId: 'sc_7',
        user: { id: 'u-owner' }
      })
    );
    await view.findByTestId('prim-link-row-lnk_1');
    assert.equal(calls.filter((c) => c.url.includes('/triggers/audit')).length, 0);

    // Inline Link Edit: Escape cancels without PATCH
    RTL.fireEvent.click(view.getByTestId('prim-edit-link-lnk_1'));
    const linkEditForm = view.getByTestId('prim-edit-link-form-lnk_1');
    RTL.fireEvent.keyDown(linkEditForm, { key: 'Escape' });
    assert.equal(view.queryByTestId('prim-edit-link-form-lnk_1'), null);
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);

    // Re-open Link Edit, change title/url/description + remove preview -> PATCH /api/links/lnk_1
    RTL.fireEvent.click(view.getByTestId('prim-edit-link-lnk_1'));
    RTL.fireEvent.change(view.getByTestId('prim-edit-link-title-input'), {
      target: { value: 'Updated Flyer' }
    });
    RTL.fireEvent.change(view.getByTestId('prim-edit-link-url-input'), {
      target: { value: 'https://spray.land/flyer-v2' }
    });
    RTL.fireEvent.change(view.getByTestId('prim-edit-link-desc-input'), {
      target: { value: 'Second printing' }
    });
    RTL.fireEvent.click(view.getByTestId('prim-edit-link-remove-preview'));
    RTL.fireEvent.submit(view.getByTestId('prim-edit-link-form-lnk_1'));

    await RTL.waitFor(() => {
      assert.ok(!view.queryByTestId('prim-edit-link-form-lnk_1'));
      assert.ok(view.getByTestId('prim-link-row-lnk_1').textContent.includes('Updated Flyer'));
    });
    const linkPatch = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/api/links/lnk_1'));
    assert.ok(linkPatch);
    assert.equal(linkPatch.body.title, 'Updated Flyer');
    assert.equal(linkPatch.body.targetUrl, 'https://spray.land/flyer-v2');
    assert.equal(linkPatch.body.description, 'Second printing');
    assert.equal(linkPatch.body.removePreview, true);
    assert.ok(view.getByTestId('prim-link-row-lnk_1').textContent.includes('Second printing'));

    // Expand Audit Log drawer -> lazy-fetches with sculptureId=sc_7
    RTL.fireEvent.click(view.getByTestId('prim-toggle-audit-btn'));
    const aud1 = await view.findByTestId('prim-audit-row-aud_1');
    assert.ok(aud1.textContent.includes('Updated'));
    assert.ok(aud1.textContent.includes('Alpha Bell'));
    assert.ok(aud1.textContent.includes('Changed: name, action, cooldown'));
    const aud2 = view.getByTestId('prim-audit-row-aud_2');
    assert.ok(aud2.textContent.includes('Cooling down (12s left)'));
    assert.ok(calls.some((c) => c.url.includes('/triggers/audit') && c.url.includes('sculptureId=sc_7')));

    // Filter by triggerId -> refetches and narrows list
    RTL.fireEvent.change(view.getByTestId('prim-audit-trigger-filter'), {
      target: { value: 't_beta' }
    });
    await RTL.waitFor(() => {
      assert.ok(!view.queryByTestId('prim-audit-row-aud_1'));
      assert.ok(view.queryByTestId('prim-audit-row-aud_2'));
    });

    // Reset filter + click Refresh button
    RTL.fireEvent.change(view.getByTestId('prim-audit-trigger-filter'), {
      target: { value: '' }
    });
    await view.findByTestId('prim-audit-row-aud_1');
    const beforeRefreshCount = calls.filter((c) => c.url.includes('/triggers/audit')).length;
    RTL.fireEvent.click(view.getByTestId('prim-audit-refresh-btn'));
    await RTL.waitFor(() => {
      assert.ok(calls.filter((c) => c.url.includes('/triggers/audit')).length > beforeRefreshCount);
    });

    // Firing a trigger while drawer is open automatically refreshes and renders aud_3
    RTL.fireEvent.click(view.getByTestId('prim-fire-trigger-t_alpha'));
    const aud3 = await view.findByTestId('prim-audit-row-aud_3');
    assert.ok(aud3.textContent.includes('Fired'));

    // Close button collapses drawer
    RTL.fireEvent.click(view.getByTestId('prim-audit-close-btn'));
    assert.equal(view.queryByTestId('prim-audit-drawer'), null);
    view.unmount();
  });
});
