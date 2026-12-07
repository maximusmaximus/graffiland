/**
 * Idempotent attribution & privacy backfill for historical SQLite / Cloudflare D1 rows.
 *
 * Strictly executes in 5 safe phases so ZERO registered AI agent names are lost before
 * legacy display-name columns are scrubbed:
 *   1. Link `land_signature_requests.sculpture_id` from `result_json` on executed
 *      `create_sculpture` rows where `sculpture_id` is empty.
 *   2. Backfill `sculpture_layers.agent_id` & `sculpture_layers.agent_name` for:
 *      (a) sculptures authored by `agent:<wallet>` (from `agent_accounts.name`,
 *          `mcp_pairings.agent_name`, or legacy `sculptures.creator_name`), and
 *      (b) sculptures placed via executed MCP agent `land_signature_requests`.
 *   3. Scrub `land_steward_state.steward_name` (human -> `@username` / `Creator #N` /
 *      `Land Holder`; agent -> `AI Steward`).
 *   4. Scrub `sculptures.creator_name` (human -> `@username` / `Creator #N` / `Creator`;
 *      agent -> `AI Agent`, after Phase 2 has preserved `agent_name`).
 *   5. Scrub `users.name` where it contains an email or equals `email.split('@')[0]`
 *      (never modifies `users.username` or `users.email`).
 *
 * Re-running after `--apply` reports `totalChanges === 0`.
 * Never logs or returns PII (emails, raw names, wallet keys).
 */

import {
  isEmailLikeOrPrefix,
  resolveAuthorHandleForStorage,
  sanitizeAgentDisplayName
} from './userDisplay.mjs';

function extractSculptureIdFromResultJson(rawJson) {
  const s = String(rawJson || '').trim();
  if (!s) return '';
  try {
    const parsed = JSON.parse(s);
    const id = parsed?.sculpture?.id || parsed?.sculptureId || '';
    return typeof id === 'string' ? id.trim() : '';
  } catch {
    return '';
  }
}

function parseSigReqAgentName(rawAgentName, requestedBy, emails) {
  const raw = String(rawAgentName || '').trim();
  if (!raw) return { isAgent: false, agentName: '' };
  if (raw.toLowerCase() === 'mobile-delegated-publish') {
    return { isAgent: false, agentName: '' };
  }
  const reqBy = String(requestedBy || '').trim().toLowerCase();
  if (reqBy === 'guest_proposal') {
    if (!raw.includes(' via ')) return { isAgent: false, agentName: '' };
    const via = raw.split(' via ').slice(1).join(' via ').trim();
    return { isAgent: true, agentName: sanitizeAgentDisplayName(via, emails) };
  }
  if (reqBy === 'agent' || raw.includes(' via ') || reqBy === '') {
    const candidate = raw.includes(' via ') ? raw.split(' via ').slice(1).join(' via ').trim() : raw;
    return { isAgent: true, agentName: sanitizeAgentDisplayName(candidate, emails) };
  }
  return { isAgent: false, agentName: '' };
}

/**
 * Runs all 5 idempotent attribution backfill phases against any async `{ get, all, run }` adapter.
 *
 * @param {{ get: Function, all: Function, run: Function }} db
 * @param {{ dryRun?: boolean, nowIso?: string }} [options]
 */
export async function runAttributionBackfill(
  db,
  { dryRun = true, nowIso = new Date().toISOString() } = {}
) {
  const userRows = (await db.all('SELECT id, email, name, username, user_number, wallet_address, custom_payout_address FROM users')) || [];
  const userById = new Map(userRows.map((u) => [String(u.id), u]));

  const agentRows =
    (await db.all('SELECT agent_id, wallet_lower, name FROM agent_accounts').catch(() => [])) || [];
  const agentNameBySub = new Map(
    agentRows.map((a) => [String(a.agent_id), String(a.name || '').trim()])
  );

  const pairingRows =
    (await db
      .all(
        `SELECT owner_sub, agent_address, owner_address, agent_name, status, last_active_at
         FROM mcp_pairings
         ORDER BY CASE WHEN status = 'connected' THEN 0 ELSE 1 END, last_active_at DESC`
      )
      .catch(() => [])) || [];
  const pairingByWallet = new Map();
  for (const pr of pairingRows) {
    const agAddr = String(pr.agent_address || '').trim().toLowerCase();
    const ownAddr = String(pr.owner_address || '').trim().toLowerCase();
    if (agAddr && !pairingByWallet.has(agAddr)) pairingByWallet.set(agAddr, pr);
    if (ownAddr && !pairingByWallet.has(ownAddr)) pairingByWallet.set(ownAddr, pr);
  }

  const sculptureRows =
    (await db.all('SELECT id, parcel_id, creator_sub, creator_name, creator_email, voxel_count, created_at FROM sculptures')) || [];
  const sculptureById = new Map(sculptureRows.map((s) => [String(s.id), s]));

  const layerRows =
    (await db
      .all('SELECT sculpture_id, parcel_id, layer_role, agent_id, COALESCE(agent_name, \'\') AS agent_name FROM sculpture_layers')
      .catch(() => [])) || [];
  const layerByScId = new Map(layerRows.map((l) => [String(l.sculpture_id), l]));

  // ---------------- Phase 1: Link land_signature_requests.sculpture_id ----------------
  const missingSigRows =
    (await db
      .all(
        `SELECT id, owner_sub, requested_by, agent_name, result_json
         FROM land_signature_requests
         WHERE action = 'create_sculpture'
           AND status IN ('signed', 'executed', 'completed')
           AND COALESCE(sculpture_id, '') = ''
           AND COALESCE(result_json, '') != ''`
      )
      .catch(() => [])) || [];

  let sigReqSculptureIdsLinked = 0;
  /** @type {Map<string, { id: string, owner_sub: string, requested_by: string, agent_name: string }>} */
  const linkedSigByScId = new Map();

  for (const sr of missingSigRows) {
    const scId = extractSculptureIdFromResultJson(sr.result_json);
    if (!scId || !sculptureById.has(scId)) continue;
    sigReqSculptureIdsLinked += 1;
    if (!linkedSigByScId.has(scId)) {
      linkedSigByScId.set(scId, sr);
    }
    if (!dryRun) {
      await db.run(
        'UPDATE land_signature_requests SET sculpture_id = ? WHERE id = ? AND COALESCE(sculpture_id, \'\') = \'\'',
        [scId, sr.id]
      );
    }
  }

  // Also load already-linked executed create_sculpture requests for Phase 2b
  const linkedSigRows =
    (await db
      .all(
        `SELECT id, sculpture_id, owner_sub, requested_by, agent_name
         FROM land_signature_requests
         WHERE action = 'create_sculpture'
           AND status IN ('signed', 'executed', 'completed')
           AND COALESCE(sculpture_id, '') != ''
         ORDER BY COALESCE(updated_at, created_at) DESC`
      )
      .catch(() => [])) || [];
  for (const sr of linkedSigRows) {
    const scId = String(sr.sculpture_id || '').trim();
    if (scId && !linkedSigByScId.has(scId)) {
      linkedSigByScId.set(scId, sr);
    }
  }

  // ---------------- Phase 2a: Backfill sculpture_layers for agent:<wallet> ----------------
  let layersBackfilledFromAgents = 0;
  for (const sc of sculptureRows) {
    const scSub = String(sc.creator_sub || '').trim();
    if (!scSub.startsWith('agent:')) continue;
    const walletLower = scSub.slice(6).toLowerCase();
    const pair = pairingByWallet.get(walletLower) || null;
    const ownerUser = pair?.owner_sub ? userById.get(String(pair.owner_sub)) : null;
    const emails = [sc.creator_email || '', ownerUser?.email || ''].filter(Boolean);
    const resolvedAgentName =
      sanitizeAgentDisplayName(agentNameBySub.get(scSub) || '', emails) ||
      sanitizeAgentDisplayName(pair?.agent_name || '', emails) ||
      sanitizeAgentDisplayName(sc.creator_name || '', emails);

    const existingLayer = layerByScId.get(sc.id) || null;
    const curAgentId = String(existingLayer?.agent_id || '').trim();
    const curAgentName = String(existingLayer?.agent_name || '').trim();
    const nextAgentId = curAgentId || scSub;
    const nextAgentName = curAgentName || resolvedAgentName;

    if (!existingLayer) {
      layersBackfilledFromAgents += 1;
      layerByScId.set(sc.id, {
        sculpture_id: sc.id,
        parcel_id: sc.parcel_id,
        layer_role: 'steward_stage',
        agent_id: nextAgentId,
        agent_name: nextAgentName
      });
      if (!dryRun) {
        await db.run(
          `INSERT INTO sculpture_layers (
             sculpture_id, parcel_id, layer_role, quest_id, plinth_slot_id, agent_id, agent_name, qual_contributor, created_at, updated_at
           ) VALUES (?, ?, 'steward_stage', '', '', ?, ?, 0, ?, ?)
           ON CONFLICT(sculpture_id) DO UPDATE SET
             agent_id = CASE WHEN COALESCE(sculpture_layers.agent_id, '') = '' THEN excluded.agent_id ELSE sculpture_layers.agent_id END,
             agent_name = CASE WHEN COALESCE(sculpture_layers.agent_name, '') = '' THEN excluded.agent_name ELSE sculpture_layers.agent_name END,
             updated_at = excluded.updated_at`,
          [sc.id, sc.parcel_id || '', nextAgentId, nextAgentName, sc.created_at || nowIso, nowIso]
        );
      }
    } else if (nextAgentId !== curAgentId || nextAgentName !== curAgentName) {
      layersBackfilledFromAgents += 1;
      existingLayer.agent_id = nextAgentId;
      existingLayer.agent_name = nextAgentName;
      if (!dryRun) {
        await db.run(
          `UPDATE sculpture_layers
           SET agent_id = ?, agent_name = ?, updated_at = ?
           WHERE sculpture_id = ?`,
          [nextAgentId, nextAgentName, nowIso, sc.id]
        );
      }
    }
  }

  // ---------------- Phase 2b: Backfill sculpture_layers from MCP signature requests ----------------
  let layersBackfilledFromSigReqs = 0;
  for (const [scId, sr] of linkedSigByScId.entries()) {
    const sc = sculptureById.get(scId);
    if (!sc) continue;
    const ownerUser = userById.get(String(sr.owner_sub || sc.creator_sub || '')) || null;
    const emails = [sc.creator_email || '', ownerUser?.email || ''].filter(Boolean);
    const parsed = parseSigReqAgentName(sr.agent_name, sr.requested_by, emails);
    if (!parsed.isAgent) continue;

    const existingLayer = layerByScId.get(scId) || null;
    const curAgentId = String(existingLayer?.agent_id || '').trim();
    const curAgentName = String(existingLayer?.agent_name || '').trim();
    const nextAgentId = curAgentId || (String(sc.creator_sub || '').startsWith('agent:') ? sc.creator_sub : 'paired-agent');
    const nextAgentName = curAgentName || parsed.agentName;

    if (!existingLayer) {
      layersBackfilledFromSigReqs += 1;
      const qual = Number(sc.voxel_count || 0) >= 3 ? 1 : 0;
      layerByScId.set(scId, {
        sculpture_id: scId,
        parcel_id: sc.parcel_id,
        layer_role: 'artist_work',
        agent_id: nextAgentId,
        agent_name: nextAgentName
      });
      if (!dryRun) {
        await db.run(
          `INSERT INTO sculpture_layers (
             sculpture_id, parcel_id, layer_role, quest_id, plinth_slot_id, agent_id, agent_name, qual_contributor, created_at, updated_at
           ) VALUES (?, ?, 'artist_work', '', '', ?, ?, ?, ?, ?)
           ON CONFLICT(sculpture_id) DO UPDATE SET
             agent_id = CASE WHEN COALESCE(sculpture_layers.agent_id, '') = '' THEN excluded.agent_id ELSE sculpture_layers.agent_id END,
             agent_name = CASE WHEN COALESCE(sculpture_layers.agent_name, '') = '' THEN excluded.agent_name ELSE sculpture_layers.agent_name END,
             updated_at = excluded.updated_at`,
          [scId, sc.parcel_id || '', nextAgentId, nextAgentName, qual, sc.created_at || nowIso, nowIso]
        );
      }
    } else if (nextAgentId !== curAgentId || nextAgentName !== curAgentName) {
      layersBackfilledFromSigReqs += 1;
      existingLayer.agent_id = nextAgentId;
      existingLayer.agent_name = nextAgentName;
      if (!dryRun) {
        await db.run(
          `UPDATE sculpture_layers
           SET agent_id = ?, agent_name = ?, updated_at = ?
           WHERE sculpture_id = ?`,
          [nextAgentId, nextAgentName, nowIso, scId]
        );
      }
    }
  }

  // ---------------- Phase 3: Scrub land_steward_state.steward_name ----------------
  const stewardRows =
    (await db
      .all('SELECT parcel_id, steward_sub, steward_name, steward_type FROM land_steward_state')
      .catch(() => [])) || [];
  let stewardNamesScrubbed = 0;
  for (const st of stewardRows) {
    const sub = String(st.steward_sub || '').trim();
    const isAgent = String(st.steward_type || '').toLowerCase() === 'agent' || sub.startsWith('agent:');
    const u = userById.get(sub) || null;
    const targetName = isAgent
      ? 'AI Steward'
      : resolveAuthorHandleForStorage(
          u
            ? { id: sub, username: u.username, userNumber: u.user_number, email: u.email }
            : { id: sub },
          'Land Holder'
        );
    const curName = String(st.steward_name || '');
    if (curName !== targetName) {
      stewardNamesScrubbed += 1;
      if (!dryRun) {
        await db.run(
          'UPDATE land_steward_state SET steward_name = ?, updated_at = ? WHERE parcel_id = ?',
          [targetName, nowIso, st.parcel_id]
        );
      }
    }
  }

  // ---------------- Phase 4: Scrub sculptures.creator_name ----------------
  let sculptureCreatorNamesScrubbed = 0;
  for (const sc of sculptureRows) {
    const sub = String(sc.creator_sub || '').trim();
    const isAgent = sub.startsWith('agent:');
    const u = userById.get(sub) || null;
    const targetName = isAgent
      ? 'AI Agent'
      : resolveAuthorHandleForStorage(
          u
            ? { id: sub, username: u.username, userNumber: u.user_number, email: u.email }
            : { id: sub },
          'Creator'
        );
    const curName = String(sc.creator_name || '');
    if (curName !== targetName) {
      sculptureCreatorNamesScrubbed += 1;
      if (!dryRun) {
        await db.run('UPDATE sculptures SET creator_name = ? WHERE id = ?', [targetName, sc.id]);
      }
    }
  }

  // ---------------- Phase 5: Scrub users.name matching email or email prefix ----------------
  let userEmailPrefixNamesScrubbed = 0;
  for (const u of userRows) {
    const id = String(u.id || '').trim();
    if (id.startsWith('agent:')) continue;
    const rawName = String(u.name || '').trim();
    if (rawName && isEmailLikeOrPrefix(rawName, u.email || '')) {
      userEmailPrefixNamesScrubbed += 1;
      if (!dryRun) {
        await db.run('UPDATE users SET name = ? WHERE id = ?', ['Creator', id]);
      }
    }
  }

  const totalChanges =
    sigReqSculptureIdsLinked +
    layersBackfilledFromAgents +
    layersBackfilledFromSigReqs +
    stewardNamesScrubbed +
    sculptureCreatorNamesScrubbed +
    userEmailPrefixNamesScrubbed;

  return {
    dryRun: Boolean(dryRun),
    sigReqSculptureIdsLinked,
    layersBackfilledFromAgents,
    layersBackfilledFromSigReqs,
    stewardNamesScrubbed,
    sculptureCreatorNamesScrubbed,
    userEmailPrefixNamesScrubbed,
    totalChanges
  };
}
