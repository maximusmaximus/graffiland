import { ROBINHOOD_NETWORKS } from '../../../shared/constants.mjs';

let defaultChainConfig = null;

/**
 * Registers the live `/api/config` payload (or active chain object) so `EthAddressBadge`
 * and explorer link helpers automatically target Mainnet (`4663`) or Testnet (`46630`)
 * when an explicit per-row `chainId` is omitted.
 */
export function setDefaultChainContext(configOrChain) {
  defaultChainConfig = configOrChain || null;
}

export function getDefaultChainContext() {
  return defaultChainConfig;
}

export function getExplorerBaseUrl(chain, config = defaultChainConfig) {
  const effectiveConfig = config || defaultChainConfig;
  const chainIdNum = Number(chain?.chainId);
  if (chainIdNum === Number(ROBINHOOD_NETWORKS.mainnet.chainId)) {
    return ROBINHOOD_NETWORKS.mainnet.explorerUrl.replace(/\/+$/, '');
  }
  if (chainIdNum === Number(ROBINHOOD_NETWORKS.testnet.chainId)) {
    return ROBINHOOD_NETWORKS.testnet.explorerUrl.replace(/\/+$/, '');
  }
  const activeChainId = Number(
    effectiveConfig?.chain?.network?.chainId ??
      effectiveConfig?.network?.chainId ??
      effectiveConfig?.chainId
  );
  if (activeChainId === Number(ROBINHOOD_NETWORKS.mainnet.chainId)) {
    return ROBINHOOD_NETWORKS.mainnet.explorerUrl.replace(/\/+$/, '');
  }
  if (activeChainId === Number(ROBINHOOD_NETWORKS.testnet.chainId)) {
    return ROBINHOOD_NETWORKS.testnet.explorerUrl.replace(/\/+$/, '');
  }
  const configured =
    effectiveConfig?.chain?.network?.explorerUrl ||
    effectiveConfig?.chain?.network?.explorer ||
    effectiveConfig?.network?.explorerUrl ||
    ROBINHOOD_NETWORKS.testnet.explorerUrl;
  return String(configured || '').replace(/\/+$/, '');
}

export function getSculptureChainLinks(sculpture, config = defaultChainConfig) {
  const chain = sculpture?.chain || {};
  const explorerBase = String(getExplorerBaseUrl(chain, config) || '').replace(/\/$/, '');
  const isSimulated = Boolean(chain.simulated);
  const txHash = String(chain.txHash || '');
  const contractAddress = String(chain.contractAddress || '');
  const tokenId = chain.tokenId;

  return {
    explorerBase,
    isSimulated,
    txUrl: !isSimulated && explorerBase && txHash ? `${explorerBase}/tx/${txHash}` : '',
    tokenUrl:
      !isSimulated && explorerBase && contractAddress && tokenId != null
        ? `${explorerBase}/token/${contractAddress}/instance/${tokenId}`
        : '',
    contractUrl:
      !isSimulated && explorerBase && contractAddress
        ? `${explorerBase}/address/${contractAddress}`
        : ''
  };
}

export function getTxExplorerUrl(txHash, chainId, config = defaultChainConfig) {
  const cleanHash = String(txHash || '').trim();
  if (!cleanHash || !/^0x[0-9a-fA-F]{64}$/.test(cleanHash)) return '';
  const base = String(getExplorerBaseUrl({ chainId }, config) || '').replace(/\/$/, '');
  return base ? `${base}/tx/${cleanHash}` : '';
}

export function getAddressExplorerUrl(address, chainId, config = defaultChainConfig) {
  const cleanAddr = String(address || '').trim();
  if (!cleanAddr || !/^0x[0-9a-fA-F]{40}$/.test(cleanAddr)) return '';
  const base = String(getExplorerBaseUrl({ chainId }, config) || '').replace(/\/$/, '');
  return base ? `${base}/address/${cleanAddr}` : '';
}
