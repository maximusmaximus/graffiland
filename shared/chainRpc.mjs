import { ethers } from 'ethers';

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SCULPTURE_MINTED_TOPIC = '0x12c9ec7a1d125a1ca82558158573c715cba8260d417457476843bbb9da31e5a5';

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveRpcUrlCandidates(rpcUrlSpec = '') {
  const parts = String(rpcUrlSpec || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const url of parts) {
    if (!out.includes(url)) out.push(url);
    // Secondary Robinhood public path if primary root URL is specified
    if (/^https:\/\/rpc\.testnet\.chain\.robinhood\.com\/?$/i.test(url)) {
      const alt = 'https://rpc.testnet.chain.robinhood.com/rpc';
      if (!out.includes(alt)) out.push(alt);
    }
  }
  return out;
}

export function isRpcRateLimitError(err) {
  const text = `${err?.message || ''} ${err?.shortMessage || ''} ${JSON.stringify(err?.info || {})}`.toLowerCase();
  return (
    text.includes('429') ||
    text.includes('rate limit') ||
    text.includes('too many requests') ||
    text.includes('599 client escalated') ||
    text.includes('exceeded maximum retry limit')
  );
}

export const FRIENDLY_RETRY_SHORTLY_MESSAGE =
  'Please try again shortly (about 30 seconds).';

export function isBlockchainTechnicalErrorMessage(raw = '') {
  const text = String(raw || '').toLowerCase();
  if (!text) return false;
  return (
    text.includes('robinhood chain') ||
    text.includes('blockchain') ||
    /\brpc\b/.test(text) ||
    text.includes('jsonrpc') ||
    text.includes('json-rpc') ||
    text.includes('testnet') ||
    text.includes('mainnet') ||
    text.includes('code=server_error') ||
    text.includes('code=network_error') ||
    text.includes('code=timeout') ||
    text.includes('code=call_exception') ||
    text.includes('code=replacement_underpriced') ||
    text.includes('code=nonce_expired') ||
    text.includes('code=insufficient_funds') ||
    text.includes('execution reverted') ||
    text.includes('transaction reverted') ||
    text.includes('replacement transaction underpriced') ||
    text.includes('nonce too low') ||
    text.includes('already known') ||
    text.includes('insufficient funds for gas') ||
    text.includes('gas required exceeds') ||
    text.includes('relayer') ||
    text.includes('"responsebody"') ||
    (text.includes('429') &&
      (text.includes('rate limit') ||
        text.includes('too many requests') ||
        text.includes('exceeded maximum retry limit')))
  );
}

export function formatChainRpcError(err, _networkName = 'Robinhood Chain') {
  if (!err) {
    /** @type {any} */
    const clean = new Error(FRIENDLY_RETRY_SHORTLY_MESSAGE);
    clean.statusCode = 503;
    clean.extra = { code: 'RPC_UNAVAILABLE', retryAfterSec: 30 };
    return clean;
  }
  if (isRpcRateLimitError(err)) {
    /** @type {any} */
    const clean = new Error(FRIENDLY_RETRY_SHORTLY_MESSAGE);
    clean.statusCode = 503;
    clean.extra = { code: 'RPC_RATE_LIMITED', retryAfterSec: 30 };
    return clean;
  }
  const msg = String(err?.message || '');
  if (
    isBlockchainTechnicalErrorMessage(msg) ||
    isBlockchainTechnicalErrorMessage(err?.shortMessage || '') ||
    msg.length > 260
  ) {
    /** @type {any} */
    const clean = new Error(FRIENDLY_RETRY_SHORTLY_MESSAGE);
    clean.statusCode = 503;
    clean.extra = { code: 'RPC_UNAVAILABLE', retryAfterSec: 30 };
    return clean;
  }
  return err;
}

export function createLowNoiseJsonRpcProvider(rpcUrl, chainId) {
  const req = new ethers.FetchRequest(rpcUrl);
  // Keep throttle retries small so a 60s RPC rate-limit window isn't hammered
  req.setThrottleParams({ maxAttempts: 3, slotInterval: 1000 });
  const network = ethers.Network.from(Number(chainId));
  return new ethers.JsonRpcProvider(req, network, {
    staticNetwork: network,
    batchMaxCount: 1,
    pollingInterval: 2500
  });
}

export function extractTokenIdFromLogs(logs = [], contractInterface = null) {
  for (const log of logs || []) {
    if (contractInterface && Array.isArray(log?.topics) && log?.data !== undefined) {
      try {
        const parsed = contractInterface.parseLog({
          topics: log.topics.filter(Boolean),
          data: log.data || '0x'
        });
        if (parsed?.name === 'SculptureMinted' && parsed?.args?.tokenId !== undefined) {
          return parsed.args.tokenId.toString();
        }
        if (parsed?.name === 'Transfer' && parsed?.args?.tokenId !== undefined) {
          return parsed.args.tokenId.toString();
        }
      } catch {
        // try raw/decoded fallbacks
      }
    }
    // Blockscout decoded log shape
    if (Array.isArray(log?.decoded?.parameters)) {
      const tokParam = log.decoded.parameters.find((p) => p?.name === 'tokenId' && p?.value);
      if (tokParam && /^\d+$/.test(String(tokParam.value))) {
        return String(tokParam.value);
      }
    }
    const topics = Array.isArray(log?.topics) ? log.topics.filter(Boolean) : [];
    if (topics.length >= 2 && String(topics[0]).toLowerCase() === SCULPTURE_MINTED_TOPIC) {
      try {
        return BigInt(topics[1]).toString();
      } catch {
        // ignore
      }
    }
    if (topics.length >= 4 && String(topics[0]).toLowerCase() === TRANSFER_TOPIC) {
      try {
        return BigInt(topics[3]).toString();
      } catch {
        // ignore
      }
    }
  }
  return '0';
}

export async function fetchReceiptFromBlockscoutExplorer({
  explorerUrl = '',
  txHash = '',
  contractInterface = null,
  fetchFn = globalThis.fetch
}) {
  const base = String(explorerUrl || '').replace(/\/$/, '');
  if (!base || !txHash || typeof fetchFn !== 'function') return null;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      const txRes = await fetchFn(`${base}/api/v2/transactions/${encodeURIComponent(txHash)}`, {
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {})
      });
      if (!txRes.ok) return null;
      const txData = await txRes.json().catch(() => null);
      if (!txData) return null;
      const txStatus = String(txData.status || '').toLowerCase();
      const txResult = String(txData.result || '').toLowerCase();
      if (txStatus === 'error' || txResult.includes('revert')) {
        return {
          confirmed: true,
          reverted: true,
          hash: txData.hash || txHash,
          from: txData.from?.hash || '',
          tokenId: '0',
          source: 'explorer'
        };
      }
      if (txStatus !== 'ok' && txResult !== 'success') {
        return null;
      }
      let tokenId = '0';
      const logsRes = await fetchFn(
        `${base}/api/v2/transactions/${encodeURIComponent(txHash)}/logs`,
        {
          headers: { Accept: 'application/json' },
          ...(controller ? { signal: controller.signal } : {})
        }
      ).catch(() => null);
      if (logsRes && logsRes.ok) {
        const logsData = await logsRes.json().catch(() => null);
        tokenId = extractTokenIdFromLogs(logsData?.items || [], contractInterface);
      }
      return {
        confirmed: true,
        reverted: false,
        hash: txData.hash || txHash,
        from: txData.from?.hash || '',
        tokenId,
        source: 'explorer'
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function waitForTxReceiptResilient({
  provider,
  txHash,
  explorerUrl = '',
  contractInterface = null,
  maxWaitMs = 15000,
  initialDelayMs = 1200,
  pollIntervalMs = 2000,
  fetchFn = globalThis.fetch,
  sleepFn = defaultSleep
}) {
  const startedAt = Date.now();
  let rpcRateLimited = false;

  if (initialDelayMs > 0) {
    await sleepFn(initialDelayMs);
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!rpcRateLimited && provider && typeof provider.getTransactionReceipt === 'function') {
      try {
        const receipt = await provider.getTransactionReceipt(txHash);
        if (receipt) {
          if (receipt.status === 0) {
            throw new Error(`On-chain transaction ${txHash} reverted.`);
          }
          const tokenId = extractTokenIdFromLogs(receipt.logs || [], contractInterface);
          return {
            confirmed: true,
            receiptPending: false,
            hash: receipt.hash || txHash,
            from: receipt.from || '',
            tokenId,
            source: 'rpc'
          };
        }
      } catch (err) {
        if (String(err?.message || '').includes('reverted')) throw err;
        if (isRpcRateLimitError(err)) {
          // Stop hitting the rate-limited RPC and switch immediately to Blockscout Explorer API
          rpcRateLimited = true;
        }
      }
    }

    // Fallback to Blockscout Explorer API whenever RPC is rate-limited or hasn't returned a receipt yet
    if (explorerUrl && (rpcRateLimited || attempt >= 1)) {
      const explorerReceipt = await fetchReceiptFromBlockscoutExplorer({
        explorerUrl,
        txHash,
        contractInterface,
        fetchFn
      });
      if (explorerReceipt?.reverted) {
        throw new Error(`On-chain transaction ${txHash} reverted.`);
      }
      if (explorerReceipt?.confirmed) {
        return {
          confirmed: true,
          receiptPending: false,
          hash: explorerReceipt.hash || txHash,
          from: explorerReceipt.from || '',
          tokenId: explorerReceipt.tokenId || '0',
          source: 'explorer'
        };
      }
    }

    if (Date.now() - startedAt >= maxWaitMs) break;
    await sleepFn(pollIntervalMs);
  }

  // Never discard an already-broadcast on-chain transaction when receipt lookup is rate-limited
  return {
    confirmed: false,
    receiptPending: true,
    hash: txHash,
    from: '',
    tokenId: '0',
    source: 'pending'
  };
}

export async function sendMintTxResilient({
  rpcUrl,
  chainId,
  networkName = 'Robinhood Chain',
  explorerUrl = '',
  privateKey,
  contractAddress,
  abi,
  args = [],
  fetchFn = globalThis.fetch,
  sleepFn = defaultSleep,
  providerFactory = createLowNoiseJsonRpcProvider
}) {
  const candidates = resolveRpcUrlCandidates(rpcUrl);
  if (candidates.length === 0) {
    throw new Error(`No RPC URL configured for ${networkName}.`);
  }

  let broadcastTx = null;
  let activeProvider = null;
  let activeContract = null;
  let relayerAddress = '';
  let lastErr = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const candidateUrl = candidates[i];
    try {
      const provider = providerFactory(candidateUrl, chainId);
      const relayer = new ethers.Wallet(privateKey, provider);
      relayerAddress = relayer.address;
      const contract = new ethers.Contract(contractAddress, abi, relayer);
      const tx = await contract.mintSculpture(...args);
      broadcastTx = tx;
      activeProvider = provider;
      activeContract = contract;
      break;
    } catch (err) {
      lastErr = err;
      if (isRpcRateLimitError(err) && i + 1 < candidates.length) {
        await sleepFn(1200);
        continue;
      }
      // Single gentle retry on the final candidate if hit by transient pre-broadcast 429
      if (isRpcRateLimitError(err) && i + 1 === candidates.length) {
        await sleepFn(2000);
        try {
          const provider = providerFactory(candidateUrl, chainId);
          const relayer = new ethers.Wallet(privateKey, provider);
          relayerAddress = relayer.address;
          const contract = new ethers.Contract(contractAddress, abi, relayer);
          const tx = await contract.mintSculpture(...args);
          broadcastTx = tx;
          activeProvider = provider;
          activeContract = contract;
          lastErr = null;
          break;
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }
      break;
    }
  }

  if (!broadcastTx?.hash) {
    throw formatChainRpcError(lastErr, networkName);
  }

  const receiptInfo = await waitForTxReceiptResilient({
    provider: activeProvider,
    txHash: broadcastTx.hash,
    explorerUrl,
    contractInterface: activeContract?.interface || new ethers.Interface(abi),
    fetchFn,
    sleepFn
  });

  return {
    txHash: receiptInfo.hash || broadcastTx.hash,
    tokenId: receiptInfo.tokenId || '0',
    receiptPending: Boolean(receiptInfo.receiptPending),
    receiptSource: receiptInfo.source,
    relayerAddress
  };
}

const ERC20_METADATA_STRING_ABI = [
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)'
];

const ERC20_METADATA_BYTES32_ABI = [
  'function symbol() view returns (bytes32)',
  'function name() view returns (bytes32)'
];

const TREASURY_DEPOSIT_EVENT_IFACE = new ethers.Interface([
  'event NativeDeposited(bytes32 indexed parcelId, address indexed depositor, uint256 amount)',
  'event ERC20Deposited(bytes32 indexed parcelId, address indexed token, address indexed depositor, uint256 amount)'
]);

function sanitizeTokenText(raw, fallback = '', maxLen = 32) {
  const clean = Array.from(String(raw || ''))
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function decodeBytes32StringSafe(val) {
  try {
    if (typeof val === 'string' && /^0x[0-9a-fA-F]{64}$/.test(val)) {
      return sanitizeTokenText(ethers.decodeBytes32String(val));
    }
  } catch {
    // ignore invalid bytes32 string
  }
  return '';
}

/**
 * Reads canonical on-chain ERC-20 metadata (`symbol`, `name`, `decimals`) via RPC.
 * Handles the zero address as the chain's native gas token and falls back cleanly for
 * legacy bytes32 `symbol()` / `name()` contracts.
 */
export async function fetchErc20TokenMetadata({
  rpcUrl = '',
  chainId = 46630,
  tokenAddress = '',
  nativeSymbol = 'ETH',
  networkName = 'Robinhood Chain',
  providerFactory = createLowNoiseJsonRpcProvider
}) {
  const rawAddr = String(tokenAddress || '').trim();
  if (!rawAddr || /^0x0{40}$/i.test(rawAddr)) {
    return {
      tokenAddress: ethers.ZeroAddress,
      isNative: true,
      symbol: sanitizeTokenText(nativeSymbol, 'ETH', 16),
      name: `${networkName} Native Gas`,
      decimals: 18,
      chainId: Number(chainId || 46630),
      verifiedOnChain: true
    };
  }
  if (!ethers.isAddress(rawAddr)) {
    /** @type {any} */
    const err = new Error('Token contract address must be a valid 0x EVM address.');
    err.statusCode = 400;
    throw err;
  }
  const checksummed = ethers.getAddress(rawAddr);
  const candidates = resolveRpcUrlCandidates(rpcUrl);
  if (candidates.length === 0) {
    /** @type {any} */
    const err = new Error(`No RPC URL configured for ${networkName}.`);
    err.statusCode = 503;
    throw err;
  }

  let lastErr = null;
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      const provider = providerFactory(candidates[i], Number(chainId || 46630));
      const code = await provider.getCode(checksummed);
      if (!code || code === '0x' || code === '0x0') {
        /** @type {any} */
        const notContractErr = new Error('No smart contract code found at that token address.');
        notContractErr.statusCode = 400;
        notContractErr.extra = { code: 'TOKEN_NOT_CONTRACT' };
        throw notContractErr;
      }

      const strContract = new ethers.Contract(checksummed, ERC20_METADATA_STRING_ABI, provider);
      const b32Contract = new ethers.Contract(checksummed, ERC20_METADATA_BYTES32_ABI, provider);

      let decimalsRaw = null;
      try {
        decimalsRaw = await strContract.decimals();
      } catch {
        decimalsRaw = null;
      }
      const decimalsNum = Number(decimalsRaw);
      if (!Number.isInteger(decimalsNum) || decimalsNum < 0 || decimalsNum > 36) {
        /** @type {any} */
        const badDecErr = new Error('Contract does not expose a valid ERC-20 decimals() value (0–36).');
        badDecErr.statusCode = 400;
        badDecErr.extra = { code: 'INVALID_ERC20_DECIMALS' };
        throw badDecErr;
      }

      let symbol = '';
      try {
        symbol = sanitizeTokenText(await strContract.symbol(), '', 16);
      } catch {
        try {
          symbol = decodeBytes32StringSafe(await b32Contract.symbol()).slice(0, 16);
        } catch {
          symbol = '';
        }
      }

      let name = '';
      try {
        name = sanitizeTokenText(await strContract.name(), '', 64);
      } catch {
        try {
          name = decodeBytes32StringSafe(await b32Contract.name()).slice(0, 64);
        } catch {
          name = '';
        }
      }

      return {
        tokenAddress: checksummed,
        isNative: false,
        symbol: symbol || 'TOKEN',
        name: name || symbol || 'ERC-20 Token',
        decimals: decimalsNum,
        chainId: Number(chainId || 46630),
        verifiedOnChain: true
      };
    } catch (err) {
      if (err?.statusCode === 400) throw err;
      lastErr = err;
      if (isRpcRateLimitError(err) && i + 1 < candidates.length) {
        continue;
      }
    }
  }

  throw formatChainRpcError(lastErr, networkName);
}

function parseTreasuryDepositLogs(logs = [], expectedVaultAddress = '') {
  const cleanVault =
    expectedVaultAddress && ethers.isAddress(expectedVaultAddress)
      ? ethers.getAddress(expectedVaultAddress).toLowerCase()
      : '';
  const matches = [];

  for (const log of logs || []) {
    const logAddr = String(log?.address?.hash || log?.address || '').toLowerCase();
    if (cleanVault && logAddr && logAddr !== cleanVault) {
      continue;
    }
    const topics = Array.isArray(log?.topics) ? log.topics.filter(Boolean) : [];
    const data = typeof log?.data === 'string' ? log.data : '0x';
    if (topics.length > 0) {
      try {
        const parsed = TREASURY_DEPOSIT_EVENT_IFACE.parseLog({ topics, data });
        if (parsed?.name === 'NativeDeposited') {
          matches.push({
            eventName: 'NativeDeposited',
            vaultAddress: logAddr ? ethers.getAddress(logAddr) : expectedVaultAddress || '',
            parcelIdBytes32: String(parsed.args.parcelId).toLowerCase(),
            tokenAddress: ethers.ZeroAddress,
            depositor: ethers.getAddress(String(parsed.args.depositor)),
            amountWei: BigInt(parsed.args.amount).toString()
          });
          continue;
        }
        if (parsed?.name === 'ERC20Deposited') {
          matches.push({
            eventName: 'ERC20Deposited',
            vaultAddress: logAddr ? ethers.getAddress(logAddr) : expectedVaultAddress || '',
            parcelIdBytes32: String(parsed.args.parcelId).toLowerCase(),
            tokenAddress: ethers.getAddress(String(parsed.args.token)),
            depositor: ethers.getAddress(String(parsed.args.depositor)),
            amountWei: BigInt(parsed.args.amount).toString()
          });
          continue;
        }
      } catch {
        // non-matching log
      }
    }

    // Blockscout decoded-parameter fallback if raw topics weren't parseable
    if (log?.decoded?.method_call && Array.isArray(log?.decoded?.parameters)) {
      const byName = new Map(
        log.decoded.parameters.map((p) => [String(p?.name || ''), String(p?.value || '')])
      );
      if (String(log.decoded.method_call).startsWith('NativeDeposited(')) {
        const pId = byName.get('parcelId') || '';
        const dep = byName.get('depositor') || '';
        const amt = byName.get('amount') || '0';
        if (/^0x[0-9a-fA-F]{64}$/.test(pId) && ethers.isAddress(dep)) {
          matches.push({
            eventName: 'NativeDeposited',
            vaultAddress: logAddr ? ethers.getAddress(logAddr) : expectedVaultAddress || '',
            parcelIdBytes32: pId.toLowerCase(),
            tokenAddress: ethers.ZeroAddress,
            depositor: ethers.getAddress(dep),
            amountWei: BigInt(amt).toString()
          });
        }
      } else if (String(log.decoded.method_call).startsWith('ERC20Deposited(')) {
        const pId = byName.get('parcelId') || '';
        const tok = byName.get('token') || '';
        const dep = byName.get('depositor') || '';
        const amt = byName.get('amount') || '0';
        if (/^0x[0-9a-fA-F]{64}$/.test(pId) && ethers.isAddress(tok) && ethers.isAddress(dep)) {
          matches.push({
            eventName: 'ERC20Deposited',
            vaultAddress: logAddr ? ethers.getAddress(logAddr) : expectedVaultAddress || '',
            parcelIdBytes32: pId.toLowerCase(),
            tokenAddress: ethers.getAddress(tok),
            depositor: ethers.getAddress(dep),
            amountWei: BigInt(amt).toString()
          });
        }
      }
    }
  }
  return matches;
}

/**
 * Verifies an on-chain `GraffilandLandTreasury` deposit receipt (`NativeDeposited` or
 * `ERC20Deposited`) via JSON-RPC with Blockscout Explorer API fallback.
 */
export async function verifyTreasuryDepositOnChain({
  rpcUrl = '',
  chainId = 46630,
  explorerUrl = '',
  txHash = '',
  expectedParcelIdBytes32 = '',
  expectedTokenAddress = ethers.ZeroAddress,
  expectedVaultAddress = '',
  fetchFn = globalThis.fetch,
  providerFactory = createLowNoiseJsonRpcProvider
}) {
  const cleanHash = String(txHash || '').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(cleanHash)) {
    return {
      status: 'invalid_tx_hash',
      confirmed: false,
      onChainVerified: false,
      reason: 'Transaction hash must be a 66-character 0x hex hash.'
    };
  }

  let receipt = null;
  let source = '';
  const candidates = resolveRpcUrlCandidates(rpcUrl);

  for (let i = 0; i < candidates.length; i += 1) {
    try {
      const provider = providerFactory(candidates[i], Number(chainId || 46630));
      const r = await provider.getTransactionReceipt(cleanHash);
      if (r) {
        receipt = {
          status: r.status,
          hash: r.hash || cleanHash,
          from: r.from || '',
          logs: r.logs || []
        };
        source = 'rpc';
        break;
      }
    } catch (err) {
      if (isRpcRateLimitError(err) && i + 1 < candidates.length) continue;
    }
  }

  // Fallback to Blockscout Explorer API v2 if RPC missed or was rate-limited
  if (!receipt && explorerUrl && typeof fetchFn === 'function') {
    const base = String(explorerUrl).replace(/\/$/, '');
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      try {
        const txRes = await fetchFn(`${base}/api/v2/transactions/${encodeURIComponent(cleanHash)}`, {
          headers: { Accept: 'application/json' },
          ...(controller ? { signal: controller.signal } : {})
        });
        if (txRes.ok) {
          const txData = await txRes.json().catch(() => null);
          const txStatus = String(txData?.status || '').toLowerCase();
          const txResult = String(txData?.result || '').toLowerCase();
          if (txStatus === 'error' || txResult.includes('revert')) {
            receipt = { status: 0, hash: txData?.hash || cleanHash, from: txData?.from?.hash || '', logs: [] };
            source = 'explorer';
          } else if (txStatus === 'ok' || txResult === 'success') {
            const logsRes = await fetchFn(
              `${base}/api/v2/transactions/${encodeURIComponent(cleanHash)}/logs`,
              {
                headers: { Accept: 'application/json' },
                ...(controller ? { signal: controller.signal } : {})
              }
            ).catch(() => null);
            const logsData = logsRes && logsRes.ok ? await logsRes.json().catch(() => null) : null;
            receipt = {
              status: 1,
              hash: txData?.hash || cleanHash,
              from: txData?.from?.hash || '',
              logs: Array.isArray(logsData?.items) ? logsData.items : []
            };
            source = 'explorer';
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      // keep pending_verification below
    }
  }

  if (!receipt) {
    return {
      status: 'pending_verification',
      confirmed: false,
      onChainVerified: false,
      source: 'pending',
      txHash: cleanHash,
      reason: 'receipt_not_found_yet'
    };
  }

  if (Number(receipt.status) === 0) {
    return {
      status: 'reverted',
      confirmed: true,
      reverted: true,
      onChainVerified: false,
      source,
      txHash: receipt.hash || cleanHash,
      reason: 'tx_reverted'
    };
  }

  const parsedEvents = parseTreasuryDepositLogs(receipt.logs, expectedVaultAddress);
  if (parsedEvents.length === 0) {
    return {
      status: 'missing_deposit_log',
      confirmed: true,
      onChainVerified: false,
      source,
      txHash: receipt.hash || cleanHash,
      reason: expectedVaultAddress
        ? `No NativeDeposited or ERC20Deposited event was emitted by vault ${expectedVaultAddress} in this transaction.`
        : 'No GraffilandLandTreasury deposit event was found in this transaction.'
    };
  }

  const cleanExpectedParcel = String(expectedParcelIdBytes32 || '').toLowerCase();
  const cleanExpectedToken =
    expectedTokenAddress && ethers.isAddress(expectedTokenAddress)
      ? ethers.getAddress(expectedTokenAddress).toLowerCase()
      : ethers.ZeroAddress.toLowerCase();

  const matching = parsedEvents.find(
    (ev) =>
      (!cleanExpectedParcel || ev.parcelIdBytes32 === cleanExpectedParcel) &&
      ev.tokenAddress.toLowerCase() === cleanExpectedToken
  );

  if (!matching) {
    return {
      status: 'mismatch',
      confirmed: true,
      onChainVerified: false,
      source,
      txHash: receipt.hash || cleanHash,
      foundEvents: parsedEvents,
      reason: 'On-chain deposit event parcelId or token address does not match this Land DAO deposit request.'
    };
  }

  return {
    status: 'confirmed',
    confirmed: true,
    onChainVerified: true,
    source,
    txHash: receipt.hash || cleanHash,
    eventName: matching.eventName,
    vaultAddress: matching.vaultAddress,
    depositor: matching.depositor,
    tokenAddress: matching.tokenAddress,
    amountWei: matching.amountWei
  };
}
