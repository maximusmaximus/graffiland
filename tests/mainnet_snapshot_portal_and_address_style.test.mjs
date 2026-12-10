import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { ethers } from 'ethers';
import { JSDOM } from 'jsdom';
import {
  abbreviateEthAddress,
  abbreviateTxHash,
  buildExplorerUrl,
  formatMarkdownChainLink,
  getChainCopyPayload,
  isEvmAddress,
  isEvmTxHash,
  renderHtmlChainBadge
} from '../shared/ethAddress.mjs';
import {
  auditSnapshotZeroPii,
  buildFreezeListingsSql,
  buildMainnetGenesisSnapshot,
  buildMainnetRemapSql,
  buildMainnetRollbackSql,
  computeSnapshotMerkleTree,
  renderMainnetReadinessMarkdown,
  SNAPSHOT_SCHEMA_VERSION,
  verifyMerkleProof,
  verifySnapshotIntegrity
} from '../shared/mainnetSnapshot.mjs';
import {
  buildPublicSnapshotPortalData,
  isChainMutatingRoute,
  isMainnetCutoverFreezeEnabled,
  renderSnapshotPortalMarkdown
} from '../shared/snapshotPortalService.mjs';
import { buildMigrationNotificationCopy } from '../scripts/notify-mainnet-migration.mjs';
import {
  buildMigrationEmailContent,
  buildSnapshotHubUrl,
  sendViaCloudflareEmailBinding,
  sendViaCloudflareEmailRest
} from '../shared/emailService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_ROOT = path.join(ROOT, 'node_modules', '.cache');
fs.mkdirSync(CACHE_ROOT, { recursive: true });
const TMP_DIR = fs.mkdtempSync(path.join(CACHE_ROOT, 'sprayland-snapshot-test-'));

after(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const SAMPLE_ADDR = '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5';
const SAMPLE_ADDR_2 = '0x2222222222222222222222222222222222222222';
const SAMPLE_ADDR_3 = '0x3333333333333333333333333333333333333333';
const SAMPLE_TX = '0x9a4b000000000000000000000000000000000000000000000000000000004a1c';
const SAMPLE_CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';

async function bundleComponent(entryRel) {
  const outFile = path.join(TMP_DIR, `${path.basename(entryRel)}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRel)],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.png': 'dataurl' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'ethers']
  });
  return import(pathToFileURL(outFile).href);
}

describe('Canonical blockchain address & transaction style standard', () => {
  test('abbreviates EVM addresses and tx hashes as first 3 chars + "..." + last 4 chars', () => {
    assert.equal(abbreviateEthAddress(SAMPLE_ADDR), '0x6...0Fe5');
    assert.equal(abbreviateTxHash(SAMPLE_TX), '0x9...4a1c');
    assert.equal(isEvmAddress(SAMPLE_ADDR), true);
    assert.equal(isEvmAddress(SAMPLE_TX), false);
    assert.equal(isEvmAddress(SAMPLE_CID), false);
    assert.equal(isEvmTxHash(SAMPLE_TX), true);
    assert.equal(isEvmTxHash(SAMPLE_ADDR), false);
  });

  test('resolves primary explorer URLs for Testnet (46630) and Mainnet (4663) and skips simulated/CIDs', () => {
    assert.equal(
      buildExplorerUrl(SAMPLE_ADDR, { chainId: 46630 }),
      `https://explorer.testnet.chain.robinhood.com/address/${SAMPLE_ADDR}`
    );
    assert.equal(
      buildExplorerUrl(SAMPLE_ADDR, { chainId: 4663 }),
      `https://robinhoodchain.blockscout.com/address/${SAMPLE_ADDR}`
    );
    assert.equal(
      buildExplorerUrl(SAMPLE_TX, { chainId: 4663 }),
      `https://robinhoodchain.blockscout.com/tx/${SAMPLE_TX}`
    );
    assert.equal(buildExplorerUrl(SAMPLE_TX, { chainId: 4663, simulated: true }), '');
    assert.equal(buildExplorerUrl(SAMPLE_CID, { chainId: 4663 }), '');
  });

  test('copies raw public key for addresses and full explorer URL for linked txs', () => {
    const addrUrl = buildExplorerUrl(SAMPLE_ADDR, { chainId: 4663 });
    const txUrl = buildExplorerUrl(SAMPLE_TX, { chainId: 4663 });
    assert.equal(getChainCopyPayload(SAMPLE_ADDR, { kind: 'address', href: addrUrl }), SAMPLE_ADDR);
    assert.equal(getChainCopyPayload(SAMPLE_TX, { kind: 'tx', href: txUrl }), txUrl);
    assert.equal(getChainCopyPayload(SAMPLE_TX, { kind: 'tx', href: '' }), SAMPLE_TX);

    const htmlAddr = renderHtmlChainBadge(SAMPLE_ADDR, { chainId: 4663 });
    assert.ok(htmlAddr.includes(`href="${addrUrl}"`));
    assert.ok(htmlAddr.includes('>0x6...0Fe5<'));
    assert.ok(htmlAddr.includes(`data-copy-value="${SAMPLE_ADDR}"`));

    const htmlTx = renderHtmlChainBadge(SAMPLE_TX, { chainId: 4663 });
    assert.ok(htmlTx.includes(`href="${txUrl}"`));
    assert.ok(htmlTx.includes('>0x9...4a1c<'));
    assert.ok(htmlTx.includes(`data-copy-value="${txUrl}"`));

    assert.equal(formatMarkdownChainLink(SAMPLE_ADDR, { chainId: 4663 }), `[\`0x6...0Fe5\`](${addrUrl})`);
  });

  test('EthAddressBadge auto-links EVM addresses/txs, skips IPFS CIDs, and copies the required payload', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://snapshot.spray.land/'
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevNav = globalThis.navigator;
    let copied = '';
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'node.js',
        clipboard: {
          writeText: async (text) => {
            copied = String(text);
          }
        }
      },
      configurable: true
    });
    dom.window.navigator.clipboard = globalThis.navigator.clipboard;

    try {
      const React = (await import('react')).default;
      const RTL = await import('@testing-library/react');
      const { default: EthAddressBadge } = await bundleComponent('client/src/components/EthAddressBadge.jsx');

      const view = RTL.render(
        React.createElement(
          'div',
          null,
          React.createElement(EthAddressBadge, {
            address: SAMPLE_ADDR,
            chainId: 4663,
            testId: 'b-addr',
            copyTestId: 'b-addr-copy'
          }),
          React.createElement(EthAddressBadge, {
            address: SAMPLE_TX,
            chainId: 4663,
            testId: 'b-tx',
            copyTestId: 'b-tx-copy'
          }),
          React.createElement(EthAddressBadge, {
            address: SAMPLE_TX,
            kind: 'tx',
            chainId: 46630,
            simulated: true,
            testId: 'b-tx-sim',
            copyTestId: 'b-tx-sim-copy'
          }),
          React.createElement(EthAddressBadge, {
            address: SAMPLE_CID,
            kind: 'raw',
            prefixChars: 8,
            suffixChars: 6,
            testId: 'b-cid',
            copyTestId: 'b-cid-copy'
          })
        )
      );

      // Address links to Blockscout /address/... but copy button copies raw public key ONLY
      const addrLink = view.getByTestId('b-addr').querySelector('a');
      assert.ok(addrLink);
      assert.equal(addrLink.textContent, '0x6...0Fe5');
      assert.equal(addrLink.getAttribute('href'), `https://robinhoodchain.blockscout.com/address/${SAMPLE_ADDR}`);
      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByTestId('b-addr-copy'));
      });
      assert.equal(copied, SAMPLE_ADDR);

      // Linked tx links to Blockscout /tx/... AND copy button copies the full explorer tx URL
      const txLink = view.getByTestId('b-tx').querySelector('a');
      assert.ok(txLink);
      assert.equal(txLink.textContent, '0x9...4a1c');
      const expectedTxUrl = `https://robinhoodchain.blockscout.com/tx/${SAMPLE_TX}`;
      assert.equal(txLink.getAttribute('href'), expectedTxUrl);
      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByTestId('b-tx-copy'));
      });
      assert.equal(copied, expectedTxUrl);

      // Simulated/pre-chain tx stays unlinked and falls back to copying raw tx hash
      assert.equal(view.getByTestId('b-tx-sim').querySelector('a'), null);
      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByTestId('b-tx-sim-copy'));
      });
      assert.equal(copied, SAMPLE_TX);

      // IPFS CID with kind="raw" never links to block explorer
      assert.equal(view.getByTestId('b-cid').querySelector('a'), null);
      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByTestId('b-cid-copy'));
      });
      assert.equal(copied, SAMPLE_CID);

      RTL.cleanup();
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    }
  });

  test('no component regresses to raw local shortAddr() or sliced wallet/tx literals', () => {
    const compDir = path.join(ROOT, 'client', 'src', 'components');
    const bad = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(jsx?|tsx?)$/.test(entry.name)) {
          const src = fs.readFileSync(full, 'utf8');
          if (/function\s+shortAddr\s*\(/.test(src)) {
            bad.push(`${path.relative(ROOT, full)}: reintroduces shortAddr()`);
          }
          if (/\b(?:walletAddress|contractAddress|txHash|lastErc4906TxHash|onChainTxHash|normalizedAddress|fromAddress|toAddress)\.slice\(/.test(src)) {
            bad.push(`${path.relative(ROOT, full)}: slices EVM address/tx directly instead of EthAddressBadge/abbreviateEthAddress`);
          }
        }
      }
    };
    walk(compDir);
    assert.deepEqual(bad, []);
  });
});

describe('Snapshot v2 Merkle tree, zero-PII scrubbing, Land Deeds, Snapshots & provenance remap SQL', () => {
  test('includes simulated sculptures with IPFS by default, scrubs emails/private handles, builds verifiable Merkle proofs, and preserves testnet provenance', async () => {
    const proofHash = ethers.keccak256(ethers.toUtf8Bytes('pol-proof-v2'));
    const snap = await buildMainnetGenesisSnapshot({
      inclusionMode: 'built',
      includeSimulatedWithIpfs: true,
      enforceVerifiedPayouts: true,
      sourceAnchor: { blockNumber: 123456, blockHash: SAMPLE_TX, blockTimestamp: '2026-12-09T18:00:00.000Z' },
      users: [
        {
          id: 'u-priv',
          username: 'secretuser',
          profile_public: 0,
          email: 'leak@example.com',
          wallet_address: SAMPLE_ADDR,
          custom_payout_address: SAMPLE_ADDR_3 // intentionally unproven -> must fall back to SAMPLE_ADDR
        },
        {
          id: 'u-spark',
          username: 'sparky',
          profile_public: 1,
          email: 'spark@example.com',
          wallet_address: SAMPLE_ADDR_2,
          custom_payout_address: ''
        }
      ],
      payoutAddressProofs: [],
      parcels: [
        { parcel_id: 'GLAND-V2TEST01', geohash: '9r165834', center_lat: 39.72, center_lng: -121.83, first_claimant_sub: 'u-priv', first_claimant_address: SAMPLE_ADDR }
      ],
      stewardStates: [
        {
          parcel_id: 'GLAND-V2TEST01',
          steward_sub: 'u-priv',
          steward_address: SAMPLE_ADDR,
          steward_type: 'agent',
          status: 'awakened',
          had_human_interaction: 1,
          first_human_sub: 'u-spark',
          first_human_address: SAMPLE_ADDR_2
        }
      ],
      volumes: [
        {
          parcel_id: 'GLAND-V2TEST01',
          center_lat: 39.72,
          center_lng: -121.83,
          width_meters: 14,
          depth_meters: 14,
          height_meters: 18,
          base_altitude_m: 1.5,
          anchor_altitude_msl_m: 62.4,
          altitude_accuracy_m: 1.2,
          altitude_source: 'gps'
        }
      ],
      sculptures: [
        {
          id: 'sc-sim-ipfs',
          parcel_id: 'GLAND-V2TEST01',
          title: 'Neon Totem',
          creator_sub: 'u-priv',
          creator_name: 'leak@example.com',
          recipient_address: '',
          lat: 39.72,
          lng: -121.83,
          proof_hash: proofHash,
          ipfs_metadata_cid: SAMPLE_CID,
          chain_id: 46630,
          tx_hash: SAMPLE_TX,
          simulated_chain: 1,
          hidden: 0,
          created_at: '2026-12-01T00:00:00.000Z'
        }
      ],
      sculptureLayers: [
        { sculpture_id: 'sc-sim-ipfs', parcel_id: 'GLAND-V2TEST01', layer_role: 'artist_work', agent_name: 'PainterBot', qual_contributor: 1 }
      ],
      landDeeds: [
        {
          parcel_id: 'GLAND-V2TEST01',
          token_id: '7',
          contract_address: SAMPLE_ADDR_3,
          chain_id: 46630,
          owner_sub: 'u-priv',
          owner_address: SAMPLE_ADDR,
          tx_hash: SAMPLE_TX,
          metadata_uri: `ipfs://${SAMPLE_CID}`,
          simulated: 0
        }
      ],
      cameraSnapshots: [
        {
          id: 'cs-1',
          user_sub: 'u-spark',
          username: 'sparky',
          parcel_id: 'GLAND-V2TEST01',
          ipfs_metadata_cid: SAMPLE_CID,
          chain_id: 46630,
          tx_hash: SAMPLE_TX,
          simulated_chain: 1,
          deleted: 0,
          created_at: '2026-12-02T00:00:00.000Z'
        }
      ],
      openMarketplaceListingsCount: 2
    });

    assert.equal(snap.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
    assert.equal(snap.sourceAnchor.blockNumber, 123456);
    assert.equal(snap.summary.eligibleSculpturesCount, 1);
    assert.equal(snap.summary.eligibleSculpturesSimulatedCount, 1);
    assert.equal(snap.summary.eligibleLandDeedsCount, 1);
    assert.equal(snap.summary.eligibleCameraSnapshotsCount, 1);
    assert.equal(snap.summary.unverifiedCustomPayoutsCount, 1);
    assert.equal(snap.parcels[0].ownerHandle, '');
    assert.equal(snap.parcels[0].sculptures[0].artistHandle, '');
    assert.equal(snap.parcels[0].sculptures[0].recipientAddress, SAMPLE_ADDR);
    assert.equal(snap.parcels[0].firstSpark.hasDistinctFirstSpark, true);
    assert.equal(snap.parcels[0].volume.anchorAltitudeMslM, 62.4);
    assert.equal(snap.parcels[0].sculptures[0].layer.agentName, 'PainterBot');
    assert.equal(snap.readiness.metrics.contractsToDeploy, 6);

    const pii = auditSnapshotZeroPii(snap);
    assert.equal(pii.clean, true, pii.issues.join('; '));
    assert.equal(JSON.stringify(snap).includes('secretuser'), false);

    const integrity = await verifySnapshotIntegrity(snap);
    assert.equal(integrity.valid, true);
    assert.equal(integrity.merkleLeafCount, 3);

    const tree = await computeSnapshotMerkleTree(snap, { includeProofs: true });
    assert.equal(tree.root, snap.merkleRoot);
    for (const entry of Object.values(tree.proofs)) {
      assert.equal(await verifyMerkleProof(entry.leaf, entry.proof, tree.root), true);
    }

    const md = renderMainnetReadinessMarkdown(snap);
    assert.ok(md.includes('0x6...0Fe5'));
    assert.ok(md.includes('https://explorer.testnet.chain.robinhood.com/address/' + SAMPLE_ADDR));

    const remapSql = buildMainnetRemapSql({
      contractAddress: SAMPLE_ADDR_3,
      landDeedContractAddress: SAMPLE_ADDR_2,
      snapshotContractAddress: SAMPLE_ADDR,
      mintedRecords: [{ sculptureId: 'sc-sim-ipfs', parcelId: 'GLAND-V2TEST01', recipientAddress: SAMPLE_ADDR, mainnetTokenId: '1', mainnetTxHash: SAMPLE_TX }],
      deedRecords: [{ parcelId: 'GLAND-V2TEST01', ownerAddress: SAMPLE_ADDR, mainnetTokenId: '1', mainnetTxHash: SAMPLE_TX }],
      snapshotRecords: [{ snapshotId: 'cs-1', parcelId: 'GLAND-V2TEST01', recipientAddress: SAMPLE_ADDR_2, mainnetTokenId: '1', mainnetTxHash: SAMPLE_TX }],
      awakenedRecords: [{ parcelId: 'GLAND-V2TEST01', firstHumanArtist: SAMPLE_ADDR_2, mainnetTxHash: SAMPLE_TX }]
    });
    assert.ok(remapSql.includes('testnet_tx_hash'));
    assert.ok(remapSql.includes('INSERT INTO mainnet_genesis_receipts'));
    assert.ok(buildMainnetRollbackSql().includes('SET chain_id = testnet_chain_id'));
    assert.ok(buildFreezeListingsSql().includes('cancelled_mainnet_cutover'));

    // Passing includeSimulatedWithIpfs: false excludes simulated sculpture
    const onlyOnChain = await buildMainnetGenesisSnapshot({
      inclusionMode: 'built',
      includeSimulatedWithIpfs: false,
      users: [{ id: 'u1', wallet_address: SAMPLE_ADDR }],
      parcels: [{ parcel_id: 'GLAND-V2TEST01', center_lat: 0, center_lng: 0, first_claimant_sub: 'u1', first_claimant_address: SAMPLE_ADDR }],
      sculptures: [{ id: 'sc-sim', parcel_id: 'GLAND-V2TEST01', recipient_address: SAMPLE_ADDR, lat: 0, lng: 0, proof_hash: proofHash, ipfs_metadata_cid: SAMPLE_CID, simulated_chain: 1, hidden: 0 }]
    });
    assert.equal(onlyOnChain.summary.eligibleSculpturesCount, 0);
  });
});

describe('Snapshot portal service, freeze guard & migration notification copy', () => {
  test('switches cleanly between pre_snapshot, freeze_window, and mainnet_live with lookup receipts', async () => {
    const fakeDb = {
      all: async (sql) => {
        if (sql.includes('FROM users')) return [{ id: 'u1', username: 'max', profile_public: 1, wallet_address: SAMPLE_ADDR, created_at: '2026-12-08T00:00:00.000Z' }];
        if (sql.includes('FROM land_parcels')) return [
          { parcel_id: 'GLAND-AAA', geohash: '9r16', first_claimant_sub: 'u1', first_claimant_address: SAMPLE_ADDR, updated_at: '2026-12-08T00:00:00.000Z' },
          { parcel_id: 'GLAND-EMPTY', geohash: '9r17', first_claimant_sub: 'u1', first_claimant_address: SAMPLE_ADDR, updated_at: '2026-12-08T00:00:00.000Z' }
        ];
        if (sql.includes('FROM land_steward_state')) return [
          { parcel_id: 'GLAND-AAA', steward_sub: 'u1', steward_address: SAMPLE_ADDR, steward_type: 'human', status: 'awakened', had_human_interaction: 1 },
          { parcel_id: 'GLAND-EMPTY', steward_sub: 'u1', steward_address: SAMPLE_ADDR, steward_type: 'human', status: 'awakened', had_human_interaction: 0 }
        ];
        if (sql.includes('FROM parcel_curations')) return [{ parcel_id: 'GLAND-AAA', custom_name: 'Alpha Plaza' }];
        if (sql.includes('FROM sculptures')) return [
          { id: 'sc-1', parcel_id: 'GLAND-AAA', title: 'Beacon', creator_sub: 'u1', recipient_address: SAMPLE_ADDR, voxel_count: 50, ipfs_metadata_cid: SAMPLE_CID, chain_id: 4663, contract_address: SAMPLE_ADDR_3, token_id: '1', tx_hash: SAMPLE_TX, simulated_chain: 0, created_at: '2026-12-08T00:00:00.000Z' }
        ];
        if (sql.includes('FROM mainnet_genesis_receipts')) return [
          { asset_type: 'sculpture', asset_id: 'sc-1', parcel_id: 'GLAND-AAA', recipient_address: SAMPLE_ADDR, testnet_chain_id: 46630, testnet_token_id: '10', testnet_tx_hash: SAMPLE_TX, mainnet_chain_id: 4663, mainnet_contract_address: SAMPLE_ADDR_3, mainnet_token_id: '1', mainnet_tx_hash: SAMPLE_TX, mainnet_block_number: 555, snapshot_tag: 'v1.0.0-migrated', migrated_at: '2026-12-10T00:00:00.000Z' }
        ];
        return [];
      },
      get: async () => ({ cnt: 0, vol: 1.25, fees: 0.0625, page_views: 42, irl_views: 9 })
    };

    const pre = await buildPublicSnapshotPortalData(fakeDb, { env: { ROBINHOOD_NETWORK: 'testnet' }, query: SAMPLE_ADDR, includeRpc: false });
    assert.equal(pre.phase.id, 'pre_snapshot');
    assert.equal(pre.tierPreviews.built.eligibleParcels, 1);
    assert.equal(pre.tierPreviews['all-active'].eligibleParcels, 2);
    assert.equal(pre.lookup.matchedParcelsCount, 2);
    assert.equal(pre.lookup.emptyLandsNeedingArt, 1);

    const frozenEnv = { ROBINHOOD_NETWORK: 'testnet', MAINNET_CUTOVER_FREEZE: 'true' };
    assert.equal(isMainnetCutoverFreezeEnabled(frozenEnv), true);
    assert.equal(isChainMutatingRoute('POST', '/api/sculptures/publish'), true);
    assert.equal(isChainMutatingRoute('GET', '/api/public/snapshot'), false);
    const frozen = await buildPublicSnapshotPortalData(fakeDb, { env: frozenEnv, includeRpc: false });
    assert.equal(frozen.phase.id, 'freeze_window');

    const live = await buildPublicSnapshotPortalData(fakeDb, {
      env: { ROBINHOOD_NETWORK: 'mainnet', ROBINHOOD_CONTRACT_ADDRESS: SAMPLE_ADDR_3 },
      includeRpc: false
    });
    assert.equal(live.phase.id, 'mainnet_live');
    assert.equal(live.mainnet.live, true);
    assert.equal(live.mainnet.contractsDeployed, 1);
    assert.equal(live.mainnet.genesisSculpturesMigrated, 1);
    assert.equal(live.usage.totalPageViews, 42);
    const md = renderSnapshotPortalMarkdown(live);
    assert.ok(md.includes('Mainnet Live'));
    assert.ok(md.includes('0x3...3333'));

    for (const phase of ['pre_7d', 'pre_24h', 'freeze', 'migrated', 'reminder_48h']) {
      const c = buildMigrationNotificationCopy({
        phase,
        tag: 'v1.0.0-migrated',
        cutoff: '2026-12-20T18:00:00Z',
        snapshotUrl: 'https://snapshot.spray.land',
        walletAddress: SAMPLE_ADDR,
        eligibleLands: 2,
        emptyLands: 1,
        sculptures: 5,
        sampleTxHash: SAMPLE_TX
      });
      assert.equal(c.dedupeKey, `mainnet_migration:v1.0.0-migrated:${phase}`);
      assert.ok(c.title.length > 5);
    }
  });

  test('SnapshotPage renders Testnet tier switcher, lookup/contract badges, and promotes Mainnet stats when live', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://snapshot.spray.land/'
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevNav = globalThis.navigator;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'node.js', clipboard: { writeText: async () => {} } },
      configurable: true
    });
    dom.window.navigator.clipboard = globalThis.navigator.clipboard;
    try {
      const React = (await import('react')).default;
      const RTL = await import('@testing-library/react');
      const { default: SnapshotPage } = await bundleComponent('client/src/components/SnapshotPage.jsx');
      const baseData = {
        activeNetwork: 'testnet',
        generatedAt: '2026-12-10T00:34:04Z',
        phase: { id: 'pre_snapshot', label: 'Pre-Snapshot · Testnet Active', tone: 'testnet', description: 'Live testnet.' },
        snapshotRepo: { url: 'https://github.com/maximusmaximus/sprayland-snapshot', pagesUrl: 'https://maximusmaximus.github.io/sprayland-snapshot/', latestTag: 'v0.1.0-testnet-preview', manifestSha256: 'abc', merkleRoot: '0xdef' },
        networks: {
          testnet: { chainId: 46630, name: 'Robinhood Chain Testnet', rpcUrl: 'https://rpc.testnet.chain.robinhood.com', explorerUrl: 'https://explorer.testnet.chain.robinhood.com', rpc: { reachable: true, blockNumber: 163164978, gasPriceGwei: 0.02 } },
          mainnet: { chainId: 4663, name: 'Robinhood Chain', rpcUrl: 'https://rpc.mainnet.chain.robinhood.com', explorerUrl: 'https://robinhoodchain.blockscout.com', rpc: { reachable: true, blockNumber: 12000000, gasPriceGwei: 0.02 } }
        },
        selectedTier: 'built',
        tierPreviews: {
          permanent: { eligibleParcels: 35, eligibleSculptures: 90, eligibleSculpturesOnChain: 85, eligibleSculpturesPreChainWithIpfs: 5, uniqueWallets: 8 },
          built: { eligibleParcels: 229, eligibleSculptures: 464, eligibleSculpturesOnChain: 381, eligibleSculpturesPreChainWithIpfs: 83, uniqueWallets: 14 },
          'all-active': { eligibleParcels: 273, eligibleSculptures: 464, eligibleSculpturesOnChain: 381, eligibleSculpturesPreChainWithIpfs: 83, uniqueWallets: 21 }
        },
        testnet: { totalParcels: 273, tierCounts: { permanent_irl: 35, built_active: 194, empty_unbuilt: 44, excluded: 0 }, agentStewardLands: 1, activeSculptures: 464, artworkBreakdown: { customGlb: 349, catalogGlb: 37, voxel: 78, totalVoxels: 96940 }, landDeeds: 34, eligibleLandDeeds: 34, cameraSnapshots: 1, eligibleCameraSnapshots: 0, openMarketplaceListings: 0, openLandListings: 0, totalReplayTransactions: 533, recommendedRelayerEthBuffer: 0.03 },
        mainnet: { live: false, latestBlockNumber: 12000000, gasPriceGwei: 0.02, contractsDeployed: 0, contractsVerified: 0, contractsTotal: 6, sculpturesTotal: 0, genesisSculpturesMigrated: 0, postGenesisSculpturesMinted: 0, landDeedsTotal: 0, cameraSnapshotsTotal: 0, genesisSnapshotsMigrated: 0, landAwakeningsAnchored: 0, totalOnChainTransfers: 0, marketplaceVolumeEth: 0, activeDaos: 0 },
        usage: { users: 21, publicProfiles: 21, verifiedAgents: 6, totalPageViews: 827, totalInPersonViews: 66, totalTransfersAllChains: 4, activeTriggers: 11, surfaceLinks: 7, activeActivities: 2, activeDaos: 0, deltas: { users7d: 15, lands7d: 226, sculptures7d: 391, sculptures30d: 464 }, weeklyGrowth: [{ week: '2026-W49', artworks: 112, lands: 50 }] },
        contracts: {
          mainnet: [{ order: 2, key: 'nft', contractName: 'GraffilandNFT', symbol: 'GLAND', chainId: 4663, address: '', deployTxHash: '', status: 'pending', purpose: 'Core NFT' }],
          testnet: [{ order: 2, key: 'nft', contractName: 'GraffilandNFT', symbol: 'GLAND', chainId: 46630, address: '0x6af29001302db349271dEE90890EdB60268Cf231', deployTxHash: SAMPLE_TX, status: 'deployed', purpose: 'Core NFT' }]
        },
        phases: [{ step: 1, id: 'prep', title: 'Prep', timing: 'T-7d', status: 'active', detail: 'Ready.' }],
        lookup: null
      };
      const view = RTL.render(React.createElement(SnapshotPage, { initialData: baseData }));
      assert.ok(view.getByTestId('snapshot-testnet-section').textContent.includes('229'));
      RTL.fireEvent.click(view.getByTestId('snapshot-tier-btn-permanent'));
      assert.ok(view.getByTestId('snapshot-testnet-section').textContent.includes('35'));
      RTL.fireEvent.click(view.getByText('Testnet (46630)'));
      const nftAddr = view.getByTestId('contract-addr-nft');
      assert.equal(nftAddr.querySelector('a')?.textContent, '0x6...f231');
      assert.equal(nftAddr.getAttribute('data-copy-value'), '0x6af29001302db349271dEE90890EdB60268Cf231');
      const nftTx = view.getByTestId('contract-tx-nft');
      assert.equal(nftTx.querySelector('a')?.textContent, '0x9...4a1c');
      assert.equal(nftTx.getAttribute('data-copy-value'), `https://explorer.testnet.chain.robinhood.com/tx/${SAMPLE_TX}`);
      RTL.cleanup();

      // Mainnet Live mode renders Mainnet stats BEFORE Testnet archive baseline
      const liveView = RTL.render(
        React.createElement(SnapshotPage, {
          initialData: {
            ...baseData,
            activeNetwork: 'mainnet',
            phase: { id: 'mainnet_live', label: 'Mainnet Live · Robinhood Chain (4663)', tone: 'mainnet', description: 'Live!' },
            mainnet: { ...baseData.mainnet, live: true, sculpturesTotal: 510, genesisSculpturesMigrated: 464, postGenesisSculpturesMinted: 46 }
          }
        })
      );
      const html = liveView.container.innerHTML;
      assert.ok(html.indexOf('snapshot-mainnet-section') < html.indexOf('snapshot-testnet-section'));
      assert.ok(liveView.getByTestId('snapshot-mainnet-section').textContent.includes('510'));
      RTL.cleanup();
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    }
  });
});

describe('Cloudflare Email Sending adapters, Snapshot Hub nav links & active camera snapshot count', () => {
  test('builds paired HTML + text migration email and uses exact field names for Workers binding vs REST API', async () => {
    const copy = buildMigrationNotificationCopy({
      phase: 'migrated',
      tag: 'v1.0.0-migrated',
      walletAddress: SAMPLE_ADDR,
      eligibleLands: 3,
      sculptures: 9,
      sampleTxHash: SAMPLE_TX
    });
    const msg = buildMigrationEmailContent(copy, {
      recipientEmail: 'holder@example.com',
      fromAddress: 'noreply@notifications.spray.land',
      fromName: 'SPRAY.LAND',
      replyTo: 'support@spray.land'
    });
    assert.ok(msg.html.includes('0x6...0Fe5'));
    assert.ok(msg.html.includes(`https://robinhoodchain.blockscout.com/address/${SAMPLE_ADDR}`));
    assert.ok(msg.html.includes(`https://robinhoodchain.blockscout.com/tx/${SAMPLE_TX}`));
    assert.ok(msg.text.includes('Chain ID: 4663'));
    assert.ok(msg.text.includes(buildSnapshotHubUrl(SAMPLE_ADDR)));

    // Workers binding MUST use from.email and camelCase replyTo
    let bindingPayload = null;
    const bindingOk = await sendViaCloudflareEmailBinding(
      {
        send: async (p) => {
          bindingPayload = p;
          return { messageId: 'msg-worker-1' };
        }
      },
      msg
    );
    assert.equal(bindingOk.ok, true);
    assert.equal(bindingOk.messageId, 'msg-worker-1');
    assert.deepEqual(bindingPayload.from, { email: 'noreply@notifications.spray.land', name: 'SPRAY.LAND' });
    assert.equal(bindingPayload.replyTo, 'support@spray.land');
    assert.equal('reply_to' in bindingPayload, false);

    const bindingMissing = await sendViaCloudflareEmailBinding(null, msg);
    assert.equal(bindingMissing.ok, false);
    assert.equal(bindingMissing.code, 'EMAIL_BINDING_MISSING');

    // REST API MUST use from.address and snake_case reply_to
    let restReq = null;
    const restOk = await sendViaCloudflareEmailRest({
      accountId: 'acc_123',
      apiToken: 'tok_test',
      message: msg,
      fetchImpl: async (url, init) => {
        restReq = { url, headers: init.headers, body: JSON.parse(init.body) };
        return new Response(JSON.stringify({ success: true, result: { message_id: 'msg-rest-1' } }), { status: 200 });
      }
    });
    assert.equal(restOk.ok, true);
    assert.equal(restOk.messageId, 'msg-rest-1');
    assert.equal(restReq.url, 'https://api.cloudflare.com/client/v4/accounts/acc_123/email/sending/send');
    assert.deepEqual(restReq.body.from, { address: 'noreply@notifications.spray.land', name: 'SPRAY.LAND' });
    assert.equal(restReq.body.reply_to, 'support@spray.land');
    assert.equal('replyTo' in restReq.body, false);

    // Retryable 429 vs permanent 400
    const rest429 = await sendViaCloudflareEmailRest({
      accountId: 'acc_123',
      apiToken: 'tok_test',
      message: msg,
      fetchImpl: async () => new Response(JSON.stringify({ success: false, errors: [{ code: 429, message: 'slow down' }] }), { status: 429 })
    });
    assert.equal(rest429.ok, false);
    assert.equal(rest429.retryable, true);

    const rest400 = await sendViaCloudflareEmailRest({
      accountId: 'acc_123',
      apiToken: 'tok_test',
      message: msg,
      fetchImpl: async () => new Response(JSON.stringify({ success: false, errors: [{ code: 1001, message: 'domain not onboarded' }] }), { status: 400 })
    });
    assert.equal(rest400.ok, false);
    assert.equal(rest400.retryable, false);
  });

  test('wires Snapshot Hub buttons in Desktop & Mobile HUD and excludes deleted camera snapshots in status counts', () => {
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/studio/StudioHudTopBar.jsx'), 'utf8');
    const statusSrc = fs.readFileSync(path.join(ROOT, 'shared/statusService.mjs'), 'utf8');
    assert.ok(desktopSrc.includes('data-testid="desktop-snapshot-btn"'));
    assert.ok(mobileSrc.includes('data-testid="mobile-snapshot-btn"'));
    assert.ok(statusSrc.includes('FROM camera_snapshots WHERE deleted = 0'));
  });
});
