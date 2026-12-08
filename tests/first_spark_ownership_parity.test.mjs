import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ethers } from 'ethers';
import {
  buildAiCatalogManifest,
  buildOpenApiSpec,
  buildPrimitivesSpecMarkdown
} from '../shared/agentDiscovery.mjs';
import { buildLlmsTxt, buildWellKnownAgentCard } from '../shared/agentService.mjs';
import { TRANSACTION_FEES } from '../shared/constants.mjs';
import { solvePowStamp } from '../shared/daoCaptcha.mjs';
import { calculateFeeSplitBreakdown } from '../shared/marketplaceService.mjs';

const ROOT = process.cwd();
const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spray-first-spark-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'first-spark.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.ROBINHOOD_ROYALTY_RECEIVER = '0x000000000000000000000000000000000000dEaD';

const { createAppServer } = await import('../server/index.mjs');

function makePolPayload(lat, lng) {
  const now = Date.now();
  return {
    gpsSamples: [
      { lat, lng, t: now - 5000 },
      { lat: lat + 0.00001, lng: lng + 0.00001, t: now - 1000 }
    ],
    gyroSamples: 24,
    cameraFrames: 12,
    opticalFlowCorrelation: 0.9,
    horizonLuminance: 140,
    ambientPalette: ['#00f5d4', '#1a2b4c', '#ffd166'],
    visualDHash: 'a1b2c3d4e5f60718',
    cameraFacingMode: 'environment',
    cameraResolution: '3840x2160',
    sculptDurationMs: 12000,
    sceneCoveragePct: 100,
    scannedSectors: 10,
    placementPrecisionMeters: 0.12
  };
}

describe('Mobile AR ERC-721 NFT Parity & First-Spark Human Awakener Rights', () => {
  let db;
  let server;
  let baseUrl;
  let agent1Wallet;
  let agent1Token;
  let agent2Wallet;
  let agent2Token;
  let firstSparkHuman;
  let bystanderHuman;
  let chatHumans = [];
  let parcelId;
  let awakeningSculptureId;
  let agentStageSculptureId;

  async function apiJson(route, opts = {}) {
    const res = await fetch(`${baseUrl}${route}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers || {})
      }
    });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body };
  }

  async function registerHuman(email, name) {
    const res = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ devProfile: { email, name } })
    });
    assert.equal(res.status, 200);
    return {
      token: res.body.token,
      id: res.body.user.id,
      walletAddress: res.body.user.walletAddress
    };
  }

  async function registerAgent(wallet, name) {
    const chal = await apiJson('/api/agents/challenge', {
      method: 'POST',
      body: JSON.stringify({ walletAddress: wallet.address })
    });
    assert.equal(chal.status, 200);
    const sig = await wallet.signMessage(chal.body.message);
    const reg = await apiJson('/api/agents/register', {
      method: 'POST',
      body: JSON.stringify({
        walletAddress: wallet.address,
        nonce: chal.body.nonce,
        signature: sig,
        name,
        framework: 'openclaw'
      })
    });
    assert.equal(reg.status, 201);
    return reg.body.token;
  }

  async function mcpCall(name, args, token) {
    return apiJson('/api/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Math.floor(Math.random() * 100000),
        method: 'tools/call',
        params: { name, arguments: args }
      })
    });
  }

  before(async () => {
    const created = createAppServer({ publishRateLimit: 200, mcpRateLimit: 400 });
    server = created.server;
    db = created.db;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    agent1Wallet = ethers.Wallet.createRandom();
    agent2Wallet = ethers.Wallet.createRandom();
    agent1Token = await registerAgent(agent1Wallet, 'FirstSparkBotOne');
    agent2Token = await registerAgent(agent2Wallet, 'FirstSparkBotTwo');
    firstSparkHuman = await registerHuman('firstspark@sland.test', 'First Spark Human');
    bystanderHuman = await registerHuman('bystander@sland.test', 'Bystander Human');
    for (let i = 0; i < 4; i += 1) {
      chatHumans.push(await registerHuman(`chat${i}@sland.test`, `Chat Member ${i + 1}`));
    }
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      db?.close?.();
    } catch {
      // ignore
    }
    try {
      if (testTmpDir) {
        fs.rmSync(testTmpDir, { recursive: true, force: true });
      }
    } catch {
      // ignore Windows SQLite handle release race on teardown
    }
  });

  test('1. calculateFeeSplitBreakdown splits 3% steward tier into 2% Agent Steward / 1% First-Spark Human only when distinct', () => {
    const agentAddr = ethers.Wallet.createRandom().address;
    const humanAddr = ethers.Wallet.createRandom().address;
    const sellerAddr = ethers.Wallet.createRandom().address;
    const platformAddr = ethers.Wallet.createRandom().address;

    // Human-originated land (no distinct first-spark awakener) -> full 3% Land Steward
    const humanLandSplit = calculateFeeSplitBreakdown(1.0, {
      sellerAddress: sellerAddr,
      platformAddress: platformAddr,
      agentStewardAddress: humanAddr,
      firstSparkAwakenerAddress: humanAddr,
      humanContributors: [{ userId: 'u1', name: 'Human', address: humanAddr }]
    });
    assert.equal(humanLandSplit.platform.bps, 500);
    assert.equal(humanLandSplit.agentSteward.bps, 300);
    assert.equal(humanLandSplit.agentSteward.amountEth, 0.03);
    assert.equal(humanLandSplit.firstSparkAwakener.active, false);
    assert.equal(humanLandSplit.firstSparkAwakener.bps, 0);
    assert.equal(humanLandSplit.firstSparkAwakener.amountEth, 0);
    assert.equal(humanLandSplit.humanContributors.bps, 200);
    assert.equal(humanLandSplit.seller.bps, 9000);

    // Agent-awakened land (distinct First-Spark human) -> 2% Agent Steward + 1% First-Spark Human + 2% Human Pool
    const awakenedSplit = calculateFeeSplitBreakdown(1.0, {
      sellerAddress: sellerAddr,
      platformAddress: platformAddr,
      agentStewardAddress: agentAddr,
      firstSparkAwakenerAddress: humanAddr,
      firstSparkAwakenerSub: 'u-first-spark',
      firstSparkAwakenerName: '@firstspark',
      humanContributors: [
        { userId: 'u-first-spark', name: 'First Spark', address: humanAddr },
        { userId: 'u-second', name: 'Second Artist', address: ethers.Wallet.createRandom().address }
      ]
    });
    assert.equal(awakenedSplit.platform.bps, TRANSACTION_FEES.platformBps);
    assert.equal(awakenedSplit.agentSteward.bps, TRANSACTION_FEES.awakenedAgentStewardBps);
    assert.equal(awakenedSplit.agentSteward.amountEth, 0.02);
    assert.equal(awakenedSplit.firstSparkAwakener.active, true);
    assert.equal(awakenedSplit.firstSparkAwakener.bps, TRANSACTION_FEES.firstSparkAwakenerBps);
    assert.equal(awakenedSplit.firstSparkAwakener.amountEth, 0.01);
    assert.equal(awakenedSplit.firstSparkAwakener.address, humanAddr);
    assert.equal(awakenedSplit.humanContributors.poolEth, 0.02);
    assert.equal(awakenedSplit.seller.amountEth, 0.9);
  });

  test('2. Mobile AR awakening mints ERC-721 Sculpture NFT to human artist (full API parity), grants 1% First-Spark royalty + Co-Curator rights, and survives Deed transfer', async () => {
    // Agent1 claims dormant land & stages a plinth
    const scoutRes = await mcpCall(
      'scout_lands',
      { lat: 37.762, lng: -122.431, radiusMeters: 1500, statusFilter: 'unclaimed' },
      agent1Token
    );
    assert.equal(scoutRes.status, 200);
    parcelId = scoutRes.body.result.structuredContent.parcels[0].parcelId;

    const claimRes = await mcpCall(
      'claim_land',
      { parcelId, customName: 'First Spark Plaza' },
      agent1Token
    );
    assert.equal(claimRes.status, 200);

    const buildRes = await mcpCall(
      'batch_build_land',
      {
        parcelId,
        items: [
          {
            prefab: 'plinth',
            title: 'Agent Stage Pedestal',
            description: 'Glowing stage waiting for the First-Spark human artist.',
            primaryColor: '#1b2845',
            accentColor: '#00f5d4',
            widthBlocks: 4,
            heightBlocks: 3
          }
        ]
      },
      agent1Token
    );
    assert.equal(buildRes.status, 200);
    agentStageSculptureId = buildRes.body.result.structuredContent.sculptures[0].id;

    const tel = await apiJson(`/api/lands/${parcelId}/telemetry`);
    assert.equal(tel.status, 200);
    const parcelMeta = await apiJson(`/api/lands/${parcelId}`);
    const pLat = parcelMeta.body.parcel.centerLat;
    const pLng = parcelMeta.body.parcel.centerLng;

    // First-Spark human physically publishes 3+ voxel art in Mobile AR
    const pubRes = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${firstSparkHuman.token}`,
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      },
      body: JSON.stringify({
        title: 'First Spark Beacon',
        description: 'Mobile AR sculpture awakening an autonomous agent land permanently.',
        termsAccepted: true,
        targetParcelId: parcelId,
        voxels: [
          { x: 0.4, y: 0, z: 0.4, color: '#ff3e7f', material: 'neon', scale: 1 },
          { x: 0.45, y: 0.05, z: 0.4, color: '#ffd166', material: 'neon', scale: 1 },
          { x: 0.4, y: 0.1, z: 0.4, color: '#00f5d4', material: 'glass', scale: 1 }
        ],
        location: { lat: pLat, lng: pLng, accuracy: 5, altitude: 10 },
        proofOfLocation: makePolPayload(pLat, pLng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(pubRes.status, 201, `Mobile AR publish failed: ${JSON.stringify(pubRes.body)}`);
    awakeningSculptureId = pubRes.body.sculpture.id;

    // Verify explicit Mobile AR ERC-721 Sculpture NFT parity
    assert.equal(pubRes.body.ownership.sculptureNft.standard, 'ERC-721');
    assert.equal(pubRes.body.ownership.sculptureNft.parityWithApiPlacements, true);
    assert.equal(pubRes.body.ownership.sculptureNft.custody, 'artist_100_percent');
    assert.equal(pubRes.body.ownership.sculptureNft.gasSponsoredByPlatform, true);
    assert.equal(
      pubRes.body.ownership.sculptureNft.mintedTo.toLowerCase(),
      firstSparkHuman.walletAddress.toLowerCase()
    );
    assert.equal(pubRes.body.ownership.landDeed.ownedByArtist, false);
    assert.equal(
      pubRes.body.ownership.landDeed.ownerAddress.toLowerCase(),
      agent1Wallet.address.toLowerCase()
    );

    // Verify First-Spark rights returned on awakening
    assert.equal(pubRes.body.awakening.awakenedParcel, true);
    assert.equal(pubRes.body.awakening.firstSparkRights.isFirstSparkAwakener, true);
    assert.equal(pubRes.body.awakening.firstSparkRights.royaltyBps, 100);
    assert.equal(pubRes.body.awakening.firstSparkRights.stewardRoyaltyBps, 200);
    assert.equal(pubRes.body.awakening.firstSparkRights.coCurator, true);
    assert.equal(pubRes.body.awakening.firstSparkRights.artProtected, true);
    assert.equal(pubRes.body.awakening.firstSparkRights.guaranteedDaoSeat, true);

    // Verify Land Deed summary & ERC-721 deed.json metadata reflect the 2% / 1% permanent split
    const deedRes = await apiJson(`/api/lands/${parcelId}/deed`, {
      headers: { Authorization: `Bearer ${firstSparkHuman.token}` }
    });
    assert.equal(deedRes.status, 200);
    assert.equal(deedRes.body.firstSparkAwakener.active, true);
    assert.equal(deedRes.body.firstSparkAwakener.isCallerFirstSpark, true);
    assert.equal(deedRes.body.royaltySplit.stewardBps, 200);
    assert.equal(deedRes.body.royaltySplit.firstSparkAwakenerBps, 100);

    const deedJsonRes = await apiJson(`/api/lands/${parcelId}/deed.json`);
    assert.equal(deedJsonRes.status, 200);
    assert.equal(deedJsonRes.body.seller_fee_basis_points, 1000);
    assert.equal(
      deedJsonRes.body.virtual_land_deed.first_spark_awakener.address.toLowerCase(),
      firstSparkHuman.walletAddress.toLowerCase()
    );
    assert.equal(deedJsonRes.body.virtual_land_deed.first_spark_awakener.royalty_bps, 100);

    // Agent1 transfers the Land Deed to Agent2 -> First-Spark human STILL keeps their 1% royalty forever!
    const xferRes = await mcpCall(
      'transfer_land_deed',
      { parcelId, toAddress: agent2Wallet.address },
      agent1Token
    );
    assert.equal(xferRes.status, 200);

    const listAfterXfer = await apiJson('/api/marketplace/listings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agent1Token}` },
      body: JSON.stringify({ sculptureId: agentStageSculptureId, priceEth: 1.0 })
    });
    assert.equal(listAfterXfer.status, 201);
    assert.equal(listAfterXfer.body.listing.splits.agentSteward.bps, 200);
    assert.equal(
      listAfterXfer.body.listing.splits.agentSteward.address.toLowerCase(),
      agent2Wallet.address.toLowerCase()
    );
    assert.equal(listAfterXfer.body.listing.splits.firstSparkAwakener.active, true);
    assert.equal(listAfterXfer.body.listing.splits.firstSparkAwakener.bps, 100);
    assert.equal(
      listAfterXfer.body.listing.splits.firstSparkAwakener.address.toLowerCase(),
      firstSparkHuman.walletAddress.toLowerCase()
    );
  });

  test('3. First-Spark human is listed as Co-Curator in Governance, can Accept/Reject proposals, and their artwork is protected from unilateral steward hiding', async () => {
    // Governance lists the awakened land under First-Spark human with role=co_curator
    const govRes = await apiJson('/api/governance/lands', {
      headers: { Authorization: `Bearer ${firstSparkHuman.token}` }
    });
    assert.equal(govRes.status, 200);
    const coCurated = (govRes.body.lands || []).find((l) => l.parcelId === parcelId);
    assert.ok(coCurated, 'Awakened land must appear in First-Spark human Governance list');
    assert.equal(coCurated.role, 'co_curator');
    assert.equal(coCurated.governanceMode, 'co_curator');

    // Bystander submits a Trigger proposal on the awakened land
    const propRes = await apiJson(`/api/lands/${parcelId}/triggers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bystanderHuman.token}` },
      body: JSON.stringify({
        name: 'Community Welcome Pulse',
        description: 'Greets visitors arriving at First Spark Plaza.',
        triggerType: 'proximity_enter',
        actionType: 'notify',
        actionPayload: { message: 'Welcome to First Spark Plaza!' }
      })
    });
    assert.ok(
      propRes.status === 200 || propRes.status === 202,
      `Expected proposal queued: ${JSON.stringify(propRes.body)}`
    );
    assert.equal(propRes.body.status, 'pending_approval');
    assert.ok(
      (propRes.body.notifiedUsers || []).includes(firstSparkHuman.id),
      'First-Spark Co-Curator must be notified of new community proposals'
    );
    const proposalId = propRes.body.proposal.id;

    // Bystander CANNOT approve their own proposal
    const bystanderDeny = await apiJson(`/api/proposals/${proposalId}/respond`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bystanderHuman.token}` },
      body: JSON.stringify({ decision: 'accept' })
    });
    assert.equal(bystanderDeny.status, 403);

    // First-Spark Co-Curator CAN accept the proposal directly!
    const coCuratorAccept = await apiJson(`/api/proposals/${proposalId}/respond`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstSparkHuman.token}` },
      body: JSON.stringify({ decision: 'accept', note: 'Approved by First-Spark Co-Curator' })
    });
    assert.equal(
      coCuratorAccept.status,
      200,
      `Co-Curator accept failed: ${JSON.stringify(coCuratorAccept.body)}`
    );
    assert.equal(coCuratorAccept.body.status, 'accepted');

    // First-Spark Art Protection: Agent2 (current Land Deed holder) CANNOT hide the First-Spark human's artwork
    const hideByAgentSteward = await apiJson(`/api/sculptures/${awakeningSculptureId}/visibility`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agent2Token}` },
      body: JSON.stringify({ hidden: true, reason: 'Unilateral hide attempt by agent steward' })
    });
    assert.equal(hideByAgentSteward.status, 403);
  });

  test('4. First-Spark artwork stays protected after Deed transfer to a human owner, and activating a Land DAO reserves a Guaranteed Founding Seat for the First-Spark human', async () => {
    // Transfer Land Deed from Agent2 to a human owner so we can test human-steward art protection & Land DAO activation
    const newHumanOwner = await registerHuman('newlandholder@sland.test', 'New Human Owner');
    const xferToHuman = await mcpCall(
      'transfer_land_deed',
      { parcelId, toAddress: newHumanOwner.walletAddress },
      agent2Token
    );
    assert.equal(xferToHuman.status, 200);

    // Even a human buyer who acquires the awakened Land Deed CANNOT unilaterally hide the First-Spark human's artwork
    const hideByHumanOwner = await apiJson(`/api/sculptures/${awakeningSculptureId}/visibility`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newHumanOwner.token}` },
      body: JSON.stringify({ hidden: true, reason: 'Unilateral hide attempt by new human deed holder' })
    });
    assert.equal(hideByHumanOwner.status, 403);
    assert.equal(hideByHumanOwner.body.code, 'FIRST_SPARK_ART_PROTECTED');

    // Whitelist 4 other chat humans (NOT firstSparkHuman!) via REST API so only 3 chat slots remain after Landholder + First-Spark!
    for (let i = 0; i < chatHumans.length; i += 1) {
      const wlRes = await apiJson(`/api/lands/${parcelId}/chat-whitelist`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${newHumanOwner.token}` },
        body: JSON.stringify({ userSub: chatHumans[i].id })
      });
      assert.ok(wlRes.status < 300, `Whitelist failed: ${JSON.stringify(wlRes.body)}`);
    }

    // Activate 3-of-5 DAO: Seat #1 = Landholder, Seat #2 = Guaranteed First-Spark Awakener, Seats #3-#5 = first 3 chat members
    const unverifiedDaoRes = await apiJson(`/api/lands/${parcelId}/dao/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newHumanOwner.token}` },
      body: JSON.stringify({ preset: '3-of-5' })
    });
    assert.equal(unverifiedDaoRes.status, 400);
    assert.equal(unverifiedDaoRes.body.code, 'CAPTCHA_PHRASE_REQUIRED');

    const challengeRes = await apiJson(`/api/lands/${parcelId}/dao/challenge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newHumanOwner.token}` }
    });
    assert.equal(
      challengeRes.status,
      200,
      `DAO challenge failed: ${JSON.stringify(challengeRes.body)}`
    );
    const ch = challengeRes.body;
    const selectedTileIds = ch.prompts.map((p) => {
      const tile = ch.tiles.find((t) => t.label === p.label && t.tag === p.tag);
      assert.ok(tile, `Missing challenge tile for prompt ${JSON.stringify(p)}`);
      return tile.id;
    });
    const mathExpr = String(ch.mathPrompt).replace(/×/g, '*').replace(/−/g, '-');
    assert.match(mathExpr, /^[0-9+\-*()\s]+$/);
    const mathAnswer = Function(`"use strict"; return (${mathExpr});`)();
    const powNonce = await solvePowStamp(ch.powPrefix, ch.powDifficulty);

    const daoRes = await apiJson(`/api/lands/${parcelId}/dao/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newHumanOwner.token}` },
      body: JSON.stringify({
        preset: '3-of-5',
        challengeId: ch.challengeId,
        selectedTileIds,
        mathAnswer: String(mathAnswer),
        powNonce,
        confirmPhrase: 'IRREVERSIBLE'
      })
    });
    assert.ok(
      daoRes.status === 200 || daoRes.status === 201,
      `DAO activate failed: ${JSON.stringify(daoRes.body)}`
    );
    const members = daoRes.body.dao.members;
    assert.equal(members.length, 5);
    assert.equal(members[0].userSub, newHumanOwner.id);
    assert.equal(members[0].source, 'landholder_delegated');
    assert.equal(members[1].userSub, firstSparkHuman.id);
    assert.equal(members[1].source, 'first_spark_awakener');
    assert.equal(members[1].seatIndex, 2);
  });

  test('5. Machine-readable catalog, OpenAPI, llms.txt, primitives.md, agent.json, and README document Mobile AR NFT parity and First-Spark rights consistently', () => {
    const llms = buildLlmsTxt('https://api.spray.land');
    const agentCard = buildWellKnownAgentCard('https://api.spray.land');
    const openApi = buildOpenApiSpec({
      publicOrigin: 'https://spray.land',
      apiOrigin: 'https://api.spray.land'
    });
    const aiCatalog = buildAiCatalogManifest({
      publicOrigin: 'https://spray.land',
      apiOrigin: 'https://api.spray.land'
    });
    const primitivesMd = buildPrimitivesSpecMarkdown({
      publicOrigin: 'https://spray.land',
      apiOrigin: 'https://api.spray.land'
    });
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

    assert.ok(openApi.paths['/api/sculptures/publish']?.post, 'OpenAPI must document Mobile AR publish');
    assert.match(
      openApi.paths['/api/sculptures/publish'].post.summary,
      /ERC-721.*GraffilandNFT/i,
      'OpenAPI Mobile AR publish must confirm ERC-721 Sculpture NFT parity'
    );
    assert.equal(aiCatalog.ownershipAndEconomics.mobileArArtMintsNftToArtist, true);
    assert.equal(aiCatalog.ownershipAndEconomics.royaltySplitBps.awakenedAgentStewardBps, 200);
    assert.equal(aiCatalog.ownershipAndEconomics.royaltySplitBps.firstSparkAwakenerBps, 100);
    assert.equal(agentCard.economics.mobileArNftParity.mintsErc721ToArtist, true);
    assert.equal(agentCard.economics.firstSparkAwakenerStake.firstSparkRoyaltyBps, 100);
    assert.equal(agentCard.economics.firstSparkAwakenerStake.coCuratorProposalVoting, true);
    assert.equal(agentCard.economics.firstSparkAwakenerStake.guaranteedFoundingDaoSeat, true);

    assert.match(llms, /2%.*Agent Land Steward.*1%.*First-Spark Human/i);
    assert.match(llms, /ERC-721 Sculpture NFT/i);
    assert.match(primitivesMd, /First-Spark Co-Curator/i);
    assert.match(primitivesMd, /Guaranteed Founding Land DAO Seat/i);
    assert.match(readme, /Who Owns What\?/i);
    assert.match(readme, /2%.*Agent Steward.*1%.*First-Spark Human/i);
  });

  test('6. Check-In loophole sealed: Check-In extends timer to 28d without claiming 1% First-Spark stake, 1-voxel spam cannot claim it, and first 3+ block Mobile AR artist gets 1% + Co-Curator + 2x XP', async () => {
    const checkInHuman = await registerHuman('checkin-only@sland.test', 'Check-In Visitor');
    const spamHuman = await registerHuman('one-voxel@sland.test', 'One Block Spammer');
    const trueArtist = await registerHuman('true-artist@sland.test', 'True First-Spark Artist');

    // Agent2 claims a fresh dormant land
    const scoutRes = await mcpCall(
      'scout_lands',
      { lat: 37.7525, lng: -122.4185, radiusMeters: 1500, statusFilter: 'unclaimed' },
      agent2Token
    );
    assert.equal(scoutRes.status, 200);
    const checkInParcelId = scoutRes.body.result.structuredContent.parcels[0].parcelId;

    const claimRes = await mcpCall(
      'claim_land',
      { parcelId: checkInParcelId, customName: 'Check-In Loophole Test Plaza' },
      agent2Token
    );
    assert.equal(claimRes.status, 200);

    const parcelMeta = await apiJson(`/api/lands/${checkInParcelId}`);
    const pLat = parcelMeta.body.parcel.centerLat;
    const pLng = parcelMeta.body.parcel.centerLng;

    // Step 1: Human A taps Mobile AR Check-In -> saves 72h timer to 28d, but gets ZERO First-Spark stake!
    const checkInRes = await apiJson(`/api/lands/${checkInParcelId}/checkin`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${checkInHuman.token}`,
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      },
      body: JSON.stringify({
        location: { lat: pLat, lng: pLng },
        proofOfLocation: makePolPayload(pLat, pLng),
        deviceProfile: { isMobile: true, hasCamera: true }
      })
    });
    assert.equal(checkInRes.status, 200);
    assert.equal(checkInRes.body.checkedIn, true);
    assert.ok(checkInRes.body.inactivityExpiresAt, 'Check-in must leave 28-day timer active until art is added');

    // Check-In visitor must NOT get Co-Curator or First-Spark status, and Deed must NOT mint yet
    const deedAfterCheckIn = await apiJson(`/api/lands/${checkInParcelId}/deed`, {
      headers: { Authorization: `Bearer ${checkInHuman.token}` }
    });
    assert.equal(deedAfterCheckIn.status, 200);
    assert.equal(deedAfterCheckIn.body.eligible, false);
    assert.equal(deedAfterCheckIn.body.eligibilityStatus, 'pending_human_art');
    assert.equal(deedAfterCheckIn.body.firstSparkAwakener.active, false);

    const checkInGov = await apiJson('/api/governance/lands', {
      headers: { Authorization: `Bearer ${checkInHuman.token}` }
    });
    assert.equal(
      (checkInGov.body.lands || []).some((l) => l.parcelId === checkInParcelId),
      false,
      'Check-in-only visitor must NOT become Co-Curator'
    );

    // Step 2: 1-voxel spammer publishes 1 block -> STILL does NOT claim First-Spark stake!
    const spamPub = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${spamHuman.token}`,
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      },
      body: JSON.stringify({
        title: 'Tiny 1-Block Dot',
        description: 'Single voxel spam after a check-in should never steal First-Spark.',
        termsAccepted: true,
        targetParcelId: checkInParcelId,
        voxels: [{ x: 0.9, y: 0, z: 0.9, color: '#ffffff', material: 'matte', scale: 1 }],
        location: { lat: pLat, lng: pLng, accuracy: 5, altitude: 10 },
        proofOfLocation: makePolPayload(pLat, pLng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(spamPub.status, 201);
    assert.equal(spamPub.body.awakening.awakenedParcel, false);
    assert.equal(spamPub.body.awakening.firstSparkRights.isFirstSparkAwakener, false);

    // Step 3: True Artist publishes 3+ block Mobile AR art -> earns full First-Spark Awakening (2x XP, 1%, Co-Curator, +2 slots)!
    const artPub = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trueArtist.token}`,
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      },
      body: JSON.stringify({
        title: 'True First-Spark Crown',
        description: 'First qualifying 3+ voxel Mobile AR artwork after an earlier check-in.',
        termsAccepted: true,
        targetParcelId: checkInParcelId,
        voxels: [
          { x: -0.4, y: 0, z: -0.4, color: '#ff3e7f', material: 'neon', scale: 1 },
          { x: -0.35, y: 0.05, z: -0.4, color: '#ffd166', material: 'neon', scale: 1 },
          { x: -0.4, y: 0.1, z: -0.4, color: '#00f5d4', material: 'glass', scale: 1 }
        ],
        location: { lat: pLat, lng: pLng, accuracy: 5, altitude: 10 },
        proofOfLocation: makePolPayload(pLat, pLng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(artPub.status, 201, `Art publish failed: ${JSON.stringify(artPub.body)}`);
    assert.equal(artPub.body.awakening.awakenedParcel, true);
    assert.equal(artPub.body.awakening.xpAwarded, 300);
    assert.equal(artPub.body.awakening.slotsUnlockedForAgent, 2);
    assert.equal(artPub.body.awakening.firstSparkRights.isFirstSparkAwakener, true);
    assert.equal(artPub.body.awakening.firstSparkRights.royaltyBps, 100);
    assert.equal(artPub.body.awakening.firstSparkRights.coCurator, true);
    assert.equal(artPub.body.awakening.firstSparkRights.guaranteedDaoSeat, true);

    // Permanent Land Deed is now minted & True Artist (NOT Check-In visitor) holds the 1% First-Spark stake + Co-Curator role!
    const deedAfterArt = await apiJson(`/api/lands/${checkInParcelId}/deed`, {
      headers: { Authorization: `Bearer ${trueArtist.token}` }
    });
    assert.equal(deedAfterArt.status, 200);
    assert.equal(deedAfterArt.body.eligible, true);
    assert.equal(deedAfterArt.body.minted, true);
    assert.equal(deedAfterArt.body.firstSparkAwakener.active, true);
    assert.equal(
      deedAfterArt.body.firstSparkAwakener.address.toLowerCase(),
      trueArtist.walletAddress.toLowerCase()
    );
    assert.equal(deedAfterArt.body.royaltySplit.stewardBps, 200);
    assert.equal(deedAfterArt.body.royaltySplit.firstSparkAwakenerBps, 100);

    const artistGov = await apiJson('/api/governance/lands', {
      headers: { Authorization: `Bearer ${trueArtist.token}` }
    });
    const coCurated = (artistGov.body.lands || []).find((l) => l.parcelId === checkInParcelId);
    assert.ok(coCurated, 'True First-Spark Artist must appear as Co-Curator in Governance');
    assert.equal(coCurated.role, 'co_curator');
  });
});
