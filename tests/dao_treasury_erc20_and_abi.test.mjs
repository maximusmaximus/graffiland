import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { ethers } from 'ethers';

import {
  fetchErc20TokenMetadata,
  verifyTreasuryDepositOnChain
} from '../shared/chainRpc.mjs';
import {
  activateLandDao,
  createDaoProposal,
  getLandDao,
  getLandDaoTreasurySummary,
  getTreasurySpendExecutionBundle,
  inferTokenDecimals,
  recordTreasuryDeposit,
  voteDaoProposal
} from '../shared/daoService.mjs';
import { parcelIdToBytes32 } from '../shared/daoTreasuryCrypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeTempDb() {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  sqlite.exec(schemaSql);
  const db = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    },
    close() {
      sqlite.close();
    }
  };
  return { db };
}

async function seedParcelAndDao(db, parcelId, vaultAddress = '') {
  const now = new Date().toISOString();
  const wallets = Array.from({ length: 6 }, () => ethers.Wallet.createRandom());
  const users = wallets.map((w, i) => ({
    id: `user-${i}`,
    sub: `user-${i}`,
    email: `u${i}@spray.land`,
    name: `Member ${i}`,
    username: `member_${i}`,
    wallet_address: w.address,
    walletAddress: w.address
  }));

  for (const u of users) {
    await db.run(
      `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
      [u.id, u.email, u.name, u.username, u.walletAddress, now, now]
    );
  }

  await db.run(
    `INSERT INTO land_parcels (
      parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
      latest_claimant_address, sculpture_count, updated_at
    ) VALUES (?, '9q9p1', 39.7285, -121.8375, ?, ?, ?, 1, ?)`,
    [parcelId, users[0].id, users[0].walletAddress, users[0].walletAddress, now]
  );

  for (let i = 0; i < 5; i += 1) {
    await db.run(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, ?, 1, ?, ?, '{}', 'iv', 'ct', '{}', 'sig', ?)`,
      [`msg-${parcelId}-${i}`, parcelId, users[i].id, `fp-${i}`, new Date(Date.now() - (5 - i) * 1000).toISOString()]
    );
  }

  await activateLandDao(db, {
    parcelId,
    preset: '3-of-5',
    treasuryContractAddress: vaultAddress,
    treasuryChainId: 46630,
    user: users[0]
  });

  return { users, wallets };
}

test('Phase 0.1: DaoStatsPanel executeSpend ABI & selector match compiled GraffilandLandTreasury.sol (7 args)', async () => {
  const artifact = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'contracts/build/GraffilandLandTreasury.json'), 'utf8')
  );
  const contractIface = new ethers.Interface(artifact.abi);
  const contractFn = contractIface.getFunction('executeSpend');
  assert.ok(contractFn, 'Compiled GraffilandLandTreasury must expose executeSpend');
  assert.equal(contractFn.inputs.length, 7, 'executeSpend must take exactly 7 arguments');

  const panelSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DaoStatsPanel.jsx'), 'utf8');
  const abiMatch = panelSrc.match(/['"](function executeSpend\([^'"]+\)[^'"]*)['"]/);
  assert.ok(abiMatch, 'DaoStatsPanel.jsx must declare executeSpend ABI');
  const uiIface = new ethers.Interface([abiMatch[1]]);
  const uiFn = uiIface.getFunction('executeSpend');
  assert.ok(uiFn);
  assert.equal(uiFn.inputs.length, 7, 'DaoStatsPanel executeSpend ABI must have 7 args (no nonce)');
  assert.equal(
    uiFn.selector,
    contractFn.selector,
    `DaoStatsPanel selector ${uiFn.selector} must match contract selector ${contractFn.selector}`
  );
  assert.deepEqual(
    uiFn.inputs.map((inp) => inp.type),
    contractFn.inputs.map((inp) => inp.type)
  );
});

test('Phase 0.2: fetchErc20TokenMetadata reads 6-decimal ERC-20s, decodes bytes32 symbols, handles native ETH, and rejects EOAs', async () => {
  const nativeMeta = await fetchErc20TokenMetadata({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    tokenAddress: ''
  });
  assert.equal(nativeMeta.isNative, true);
  assert.equal(nativeMeta.decimals, 18);
  assert.equal(nativeMeta.symbol, 'ETH');

  const usdcAddr = ethers.getAddress('0x0000000000000000000000000000000000001234');
  const strIface = new ethers.Interface([
    'function symbol() view returns (string)',
    'function name() view returns (string)',
    'function decimals() view returns (uint8)'
  ]);

  const mockProvider = {
    getCode: async (addr) => (addr.toLowerCase() === usdcAddr.toLowerCase() ? '0x60806040' : '0x'),
    call: async ({ data }) => {
      if (data === strIface.encodeFunctionData('decimals')) {
        return strIface.encodeFunctionResult('decimals', [6]);
      }
      if (data === strIface.encodeFunctionData('symbol')) {
        return strIface.encodeFunctionResult('symbol', ['USDC']);
      }
      if (data === strIface.encodeFunctionData('name')) {
        return strIface.encodeFunctionResult('name', ['USD Coin']);
      }
      throw new Error('unexpected call');
    }
  };

  const usdcMeta = await fetchErc20TokenMetadata({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    tokenAddress: usdcAddr,
    providerFactory: () => mockProvider
  });
  assert.equal(usdcMeta.isNative, false);
  assert.equal(usdcMeta.tokenAddress, usdcAddr);
  assert.equal(usdcMeta.symbol, 'USDC');
  assert.equal(usdcMeta.name, 'USD Coin');
  assert.equal(usdcMeta.decimals, 6);

  // Rejects EOA (no bytecode)
  await assert.rejects(
    () =>
      fetchErc20TokenMetadata({
        rpcUrl: 'https://rpc.example.invalid',
        chainId: 46630,
        tokenAddress: ethers.Wallet.createRandom().address,
        providerFactory: () => mockProvider
      }),
    (err) => err?.statusCode === 400 && err?.extra?.code === 'TOKEN_NOT_CONTRACT'
  );
});

test('Phase 0.3: verifyTreasuryDepositOnChain verifies ERC20Deposited logs (RPC + Blockscout fallback) and rejects reverts/mismatches', async () => {
  const parcelId = 'GLAND-ERC20-TEST';
  const parcelBytes32 = parcelIdToBytes32(parcelId);
  const vaultAddr = ethers.Wallet.createRandom().address;
  const tokenAddr = ethers.Wallet.createRandom().address;
  const depositorAddr = ethers.Wallet.createRandom().address;
  const txHash = ethers.keccak256(ethers.toUtf8Bytes('erc20-deposit-tx-1'));

  const treasuryIface = new ethers.Interface([
    'event ERC20Deposited(bytes32 indexed parcelId, address indexed token, address indexed depositor, uint256 amount)'
  ]);
  const encodedLog = treasuryIface.encodeEventLog('ERC20Deposited', [
    parcelBytes32,
    tokenAddr,
    depositorAddr,
    245_000_000n // e.g. fee-on-transfer net received: 245 USDC (6 decimals)
  ]);

  // 1. Valid RPC receipt
  const verified = await verifyTreasuryDepositOnChain({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    txHash,
    expectedParcelIdBytes32: parcelBytes32,
    expectedTokenAddress: tokenAddr,
    expectedVaultAddress: vaultAddr,
    providerFactory: () => ({
      getTransactionReceipt: async () => ({
        status: 1,
        hash: txHash,
        from: depositorAddr,
        logs: [{ address: vaultAddr, topics: encodedLog.topics, data: encodedLog.data }]
      })
    })
  });
  assert.equal(verified.status, 'confirmed');
  assert.equal(verified.onChainVerified, true);
  assert.equal(verified.source, 'rpc');
  assert.equal(verified.amountWei, '245000000');
  assert.equal(verified.depositor, depositorAddr);

  // 2. Reverted receipt rejected
  const reverted = await verifyTreasuryDepositOnChain({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    txHash,
    expectedParcelIdBytes32: parcelBytes32,
    expectedTokenAddress: tokenAddr,
    expectedVaultAddress: vaultAddr,
    providerFactory: () => ({
      getTransactionReceipt: async () => ({ status: 0, hash: txHash, from: depositorAddr, logs: [] })
    })
  });
  assert.equal(reverted.status, 'reverted');

  // 3. Wrong parcelId rejected as mismatch
  const mismatched = await verifyTreasuryDepositOnChain({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    txHash,
    expectedParcelIdBytes32: parcelIdToBytes32('GLAND-OTHER'),
    expectedTokenAddress: tokenAddr,
    expectedVaultAddress: vaultAddr,
    providerFactory: () => ({
      getTransactionReceipt: async () => ({
        status: 1,
        hash: txHash,
        from: depositorAddr,
        logs: [{ address: vaultAddr, topics: encodedLog.topics, data: encodedLog.data }]
      })
    })
  });
  assert.equal(mismatched.status, 'mismatch');

  // 4. Blockscout Explorer API fallback when RPC returns null
  const explorerVerified = await verifyTreasuryDepositOnChain({
    rpcUrl: 'https://rpc.example.invalid',
    chainId: 46630,
    explorerUrl: 'https://explorer.testnet.chain.robinhood.com',
    txHash,
    expectedParcelIdBytes32: parcelBytes32,
    expectedTokenAddress: tokenAddr,
    expectedVaultAddress: vaultAddr,
    providerFactory: () => ({ getTransactionReceipt: async () => null }),
    fetchFn: async (url) => {
      if (String(url).endsWith('/logs')) {
        return new Response(
          JSON.stringify({
            items: [{ address: { hash: vaultAddr }, topics: encodedLog.topics, data: encodedLog.data }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ status: 'ok', result: 'success', hash: txHash, from: { hash: depositorAddr } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });
  assert.equal(explorerVerified.status, 'confirmed');
  assert.equal(explorerVerified.source, 'explorer');
  assert.equal(explorerVerified.amountWei, '245000000');
});

test('Phase 0.4: 6-decimal Robinhood ERC-20 full DAO deposit -> pending isolation -> re-verify -> quorum spend -> 7-arg bundle', async () => {
  const { db } = makeTempDb();
  try {
    const parcelId = 'GLAND-DAO-USDC';
    const vaultAddr = ethers.Wallet.createRandom().address;
    const usdcAddr = ethers.Wallet.createRandom().address;
    const { users, wallets } = await seedParcelAndDao(db, parcelId, vaultAddr);

    // 1. Decimal inference sanity checks (zero schema migrations)
    assert.equal(inferTokenDecimals(usdcAddr, '250500000', '250.5'), 6);
    assert.equal(inferTokenDecimals(usdcAddr, '42', '42'), 0);
    assert.equal(inferTokenDecimals(ethers.ZeroAddress, '250000000000000000', '0.25'), 18);

    // 2. Unverified manual deposit (no txHash) on active vault becomes pending_verification & cannot be spent
    const manualPending = await recordTreasuryDeposit(db, {
      parcelId,
      tokenAddress: usdcAddr,
      tokenSymbol: 'USDC',
      tokenDecimals: 6,
      amountWei: ethers.parseUnits('500', 6).toString(),
      user: users[0],
      requireOnChainWhenVaultActive: true
    });
    assert.equal(manualPending.status, 'pending_verification');
    assert.equal(manualPending.onChainVerified, false);
    assert.equal(manualPending.treasury.balances[0].balanceDisplay, '0.0');
    assert.equal(manualPending.treasury.balances[0].pendingDepositsDisplay, '500.0');

    // 3. Deposit with txHash while RPC is still indexing -> pending_verification, then re-verify -> confirmed
    const realTxHash = ethers.keccak256(ethers.toUtf8Bytes('usdc-deposit-250'));
    const pendingTxDep = await recordTreasuryDeposit(db, {
      parcelId,
      tokenAddress: usdcAddr,
      tokenSymbol: 'USDC',
      tokenDecimals: 6,
      amountWei: ethers.parseUnits('250.5', 6).toString(),
      txHash: realTxHash,
      user: users[0],
      verifyDepositFn: async () => ({ status: 'pending_verification', confirmed: false, onChainVerified: false })
    });
    assert.equal(pendingTxDep.status, 'pending_verification');

    const confirmedDep = await recordTreasuryDeposit(db, {
      parcelId,
      tokenAddress: usdcAddr,
      tokenSymbol: 'USDC',
      tokenDecimals: 6,
      amountWei: ethers.parseUnits('250.5', 6).toString(),
      txHash: realTxHash,
      user: users[0],
      verifyDepositFn: async () => ({
        status: 'confirmed',
        confirmed: true,
        onChainVerified: true,
        source: 'rpc',
        amountWei: ethers.parseUnits('250.5', 6).toString(),
        depositor: wallets[0].address
      })
    });
    assert.equal(confirmedDep.status, 'confirmed');
    assert.equal(confirmedDep.onChainVerified, true);
    assert.equal(confirmedDep.entryId, pendingTxDep.entryId, 'Re-verify upgrades existing pending row in place');
    assert.equal(confirmedDep.treasury.balances[0].balanceDisplay, '250.5');
    assert.equal(confirmedDep.treasury.balances[0].tokenDecimals, 6);
    assert.ok(Array.isArray(confirmedDep.treasury.recentEntries) && confirmedDep.treasury.recentEntries.length >= 2);
    assert.equal(confirmedDep.treasury.ledger.length, confirmedDep.treasury.recentEntries.length);

    // 4. Duplicate confirmed txHash is rejected with 409
    await assert.rejects(
      () =>
        recordTreasuryDeposit(db, {
          parcelId,
          tokenAddress: usdcAddr,
          tokenSymbol: 'USDC',
          tokenDecimals: 6,
          amountWei: ethers.parseUnits('250.5', 6).toString(),
          txHash: realTxHash,
          user: users[0],
          verifyDepositFn: async () => ({ status: 'confirmed', confirmed: true, onChainVerified: true })
        }),
      (err) => err?.statusCode === 409 && err?.extra?.code === 'DUPLICATE_DEPOSIT_TX'
    );

    // 5. Spend proposal exceeding confirmed balance (using pending balance) fails on quorum
    const overdraftProp = await createDaoProposal(db, {
      parcelId,
      queueType: 'dao_treasury',
      action: 'treasury_spend',
      title: 'Overdraft attempt against pending funds',
      payload: {
        recipient: wallets[5].address,
        tokenAddress: usdcAddr,
        tokenSymbol: 'USDC',
        tokenDecimals: 6,
        amountWei: ethers.parseUnits('400', 6).toString()
      },
      user: users[1]
    });
    await voteDaoProposal(db, { proposalId: overdraftProp.proposal.id, decision: 'accept', user: users[0] });
    await voteDaoProposal(db, { proposalId: overdraftProp.proposal.id, decision: 'accept', user: users[1] });
    await assert.rejects(
      () => voteDaoProposal(db, { proposalId: overdraftProp.proposal.id, decision: 'accept', user: users[2] }),
      (err) => err?.statusCode === 409 && err?.extra?.code === 'INSUFFICIENT_TREASURY_BALANCE'
    );

    // 6. Valid 6-decimal ERC-20 spend proposal (100.25 USDC) reaches 3-of-5 EIP-712 quorum
    const spendProp = await createDaoProposal(db, {
      parcelId,
      queueType: 'dao_treasury',
      action: 'treasury_spend',
      title: 'Pay 100.25 USDC Community Prize',
      payload: {
        recipient: wallets[5].address,
        tokenAddress: usdcAddr,
        tokenSymbol: 'USDC',
        tokenDecimals: 6,
        amountWei: ethers.parseUnits('100.25', 6).toString()
      },
      user: users[1]
    });
    const typedData = spendProp.proposal.payload.eip712TypedData;
    assert.equal(typedData.message.token, usdcAddr);
    assert.equal(typedData.message.amount, '100250000');

    for (let i = 0; i < 3; i += 1) {
      const sig = await wallets[i].signTypedData(typedData.domain, typedData.types, typedData.message);
      await voteDaoProposal(db, {
        proposalId: spendProp.proposal.id,
        decision: 'accept',
        user: users[i],
        signerAddress: wallets[i].address,
        treasuryEip712Signature: sig
      });
    }

    const summaryAfter = await getLandDaoTreasurySummary(db, parcelId);
    assert.equal(summaryAfter.balances[0].balanceDisplay, '150.25');
    const spendRow = summaryAfter.recentEntries.find((r) => r.entryType === 'spend_queued');
    assert.equal(spendRow.amountDisplay, '100.25');
    assert.equal(spendRow.tokenSymbol, 'USDC');

    // 7. Bundle encodes cleanly with compiled GraffilandLandTreasury.sol 7-arg executeSpend
    const bundle = await getTreasurySpendExecutionBundle(db, {
      parcelId,
      proposalId: spendProp.proposal.id
    });
    assert.equal(bundle.readyForContractCall, true);
    assert.equal(bundle.tokenSymbol, 'USDC');
    assert.equal(bundle.tokenDecimals, 6);

    const artifact = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'contracts/build/GraffilandLandTreasury.json'), 'utf8')
    );
    const contractIface = new ethers.Interface(artifact.abi);
    const encoded = contractIface.encodeFunctionData('executeSpend', [
      bundle.callArgs.parcelIdBytes32,
      bundle.callArgs.proposalIdBytes32,
      bundle.callArgs.token,
      bundle.callArgs.recipient,
      bundle.callArgs.amount,
      bundle.callArgs.deadline,
      bundle.callArgs.signatures
    ]);
    assert.ok(encoded.startsWith('0x') && encoded.length > 200);

    const daoView = await getLandDao(db, { parcelId, user: users[0] });
    assert.equal(daoView.treasury.balances[0].balanceDisplay, '150.25');
  } finally {
    try {
      db.close?.();
    } catch {
      // ignore
    }
  }
});

test('Phase 0.5: DaoStatsPanel renders recentEntries, multi-token balances, 0x7...9a2F explorer links, and ERC-20 deposit controls', async () => {
  const outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-dao-erc20-ui-'));
  const entry = path.join(outTmpDir, 'entry.jsx');
  fs.writeFileSync(
    entry,
    `export { default as DaoStatsPanel, formatAbbrevHash, resolveSpendExecutionArgs } from '${path
      .join(ROOT, 'client/src/components/DaoStatsPanel.jsx')
      .replace(/\\/g, '/')}';`,
    'utf8'
  );
  const bundlePath = path.join(outTmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    outfile: bundlePath
  });

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://spray.land/'
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.sessionStorage = dom.window.sessionStorage;

  try {
    const React = (await import('react')).default;
    const { createRoot } = await import('react-dom/client');
    const { DaoStatsPanel, formatAbbrevHash, resolveSpendExecutionArgs } = await import(
      `file://${bundlePath.replace(/\\/g, '/')}`
    );

    assert.equal(
      formatAbbrevHash('0x7aB4567890abcdef1234567890abcdef12349a2F'),
      '0x7...9a2F',
      'Addresses must use 3-char prefix + ... + 4-char suffix'
    );

    const parsed = resolveSpendExecutionArgs({
      readyForContractCall: true,
      eip712SignaturesCollected: 3,
      quorumThreshold: 3,
      chainId: 46630,
      callArgs: {
        parcelIdBytes32: '0x' + '11'.repeat(32),
        proposalIdBytes32: '0x' + '22'.repeat(32),
        token: '0x7aB4567890abcdef1234567890abcdef12349a2F',
        recipient: '0x9999999999999999999999999999999999999999',
        amount: '100250000',
        deadline: 1999999999,
        signatures: ['0xaa', '0xbb', '0xcc']
      }
    });
    assert.equal(parsed.ready, true);
    assert.equal(parsed.sigCount, 3);
    assert.equal(parsed.token, '0x7aB4567890abcdef1234567890abcdef12349a2F');
    assert.equal(parsed.amount, '100250000');

    const vaultAddr = '0x7aB4567890abcdef1234567890abcdef12349a2F';
    const usdcAddr = '0x5555555555555555555555555555555555558888';
    const doc = dom.window.document;
    const root = createRoot(doc.getElementById('root'));

    root.render(
      React.createElement(DaoStatsPanel, {
        parcelId: 'GLAND-DAO-UI',
        landName: 'Neon Plaza',
        user: { id: 'u1' },
        daoDetail: {
          active: true,
          dao: { preset: '3-of-5', memberCap: 5, treasuryContractAddress: vaultAddr, treasuryChainId: 46630 },
          overviewStats: { totalProposals: 2, pendingProposals: 0, acceptedProposals: 2, rejectedProposals: 0, totalVotesCast: 6 },
          memberStats: [],
          treasury: {
            balances: [
              { tokenSymbol: 'ETH', tokenAddress: ethers.ZeroAddress, tokenDecimals: 18, balanceDisplay: '1.5', pendingDepositsWei: '0', pendingDepositsDisplay: '0' },
              { tokenSymbol: 'USDC', tokenAddress: usdcAddr, tokenDecimals: 6, balanceDisplay: '250.5', pendingDepositsWei: '10000000', pendingDepositsDisplay: '10.0' }
            ],
            recentEntries: [
              {
                id: 'tled-1',
                entryType: 'spend_queued',
                tokenSymbol: 'USDC',
                tokenAddress: usdcAddr,
                tokenDecimals: 6,
                amountWei: '100250000',
                amountDisplay: '100.25',
                toAddress: '0x9999999999999999999999999999999999999999',
                proposalId: 'prop-1',
                status: 'pending_onchain',
                chainId: 46630
              },
              {
                id: 'tdep-2',
                entryType: 'deposit',
                tokenSymbol: 'USDC',
                tokenAddress: usdcAddr,
                tokenDecimals: 6,
                amountWei: '10000000',
                amountDisplay: '10.0',
                fromAddress: '0x1111111111111111111111111111111111111111',
                proposalId: '',
                txHash: '0x' + 'ab'.repeat(32),
                status: 'pending_verification',
                chainId: 46630
              }
            ]
          }
        }
      })
    );

    await new Promise((r) => setTimeout(r, 80));
    const html = doc.getElementById('root').innerHTML;
    assert.ok(html.includes('0x7...9a2F'), 'Vault address must render in 0x7...9a2F format');
    assert.ok(html.includes('0x5...8888'), 'ERC-20 contract address must render in 0x5...8888 format');
    assert.ok(html.includes('250.5 USDC'), 'Multi-token USDC balance must be visible');
    assert.ok(html.includes('100.25 USDC'), 'recentEntries ledger must render (not empty!)');
    assert.ok(doc.querySelector('[data-testid="dao-execute-spend-prop-1"]'), 'Execute On-Chain button must render');
    assert.ok(html.includes('Re-verify'), 'Pending verification deposit with txHash must show Re-verify button');
    assert.ok(html.includes('explorer.testnet.chain.robinhood.com/address/'), 'Explorer link must target Robinhood explorer');

    root.unmount();
  } finally {
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
