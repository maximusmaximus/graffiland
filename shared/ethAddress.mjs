import { ROBINHOOD_NETWORKS } from './constants.mjs';

export const DEFAULT_ADDRESS_PREFIX_CHARS = 3;
export const DEFAULT_ADDRESS_SUFFIX_CHARS = 4;
export const DEFAULT_ADDRESS_SEPARATOR = '...';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

/**
 * Returns true if the input is a 20-byte EVM hex address (`0x` + 40 hex chars).
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isEvmAddress(value) {
  return EVM_ADDRESS_RE.test(String(value || '').trim());
}

/**
 * Returns true if the input is a 32-byte EVM transaction hash (`0x` + 64 hex chars).
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isEvmTxHash(value) {
  return EVM_TX_HASH_RE.test(String(value || '').trim());
}

/**
 * Resolves display kind for a chain identifier without falsely linking non-EVM values (e.g. IPFS CIDs).
 * @param {string | null | undefined} value
 * @param {'auto' | 'address' | 'tx' | 'raw'} [kind]
 * @returns {'address' | 'tx' | 'raw'}
 */
export function inferChainIdentifierKind(value, kind = 'auto') {
  if (kind === 'address' || kind === 'tx' || kind === 'raw') {
    return kind;
  }
  const clean = String(value || '').trim();
  if (isEvmTxHash(clean)) return 'tx';
  if (isEvmAddress(clean)) return 'address';
  return 'raw';
}

/**
 * Canonical SPRAY.LAND formatter for blockchain addresses and transaction hashes:
 * first 3 characters + three ASCII periods (`...`) + last 4 characters (e.g. `0x6...0Fe5`).
 *
 * @param {string | null | undefined} value
 * @param {{ prefixChars?: number, suffixChars?: number, separator?: string }} [options]
 * @returns {string}
 */
export function abbreviateEthAddress(
  value,
  {
    prefixChars = DEFAULT_ADDRESS_PREFIX_CHARS,
    suffixChars = DEFAULT_ADDRESS_SUFFIX_CHARS,
    separator = DEFAULT_ADDRESS_SEPARATOR
  } = {}
) {
  const clean = String(value || '').trim();
  if (!clean) return '';
  if (clean.length <= prefixChars + suffixChars + separator.length) {
    return clean;
  }
  return `${clean.slice(0, prefixChars)}${separator}${clean.slice(-suffixChars)}`;
}

/**
 * Formats an EVM transaction hash using the canonical `0x9...4a1c` pattern.
 * @param {string | null | undefined} txHash
 * @param {{ prefixChars?: number, suffixChars?: number, separator?: string }} [options]
 * @returns {string}
 */
export function abbreviateTxHash(txHash, options = {}) {
  return abbreviateEthAddress(txHash, options);
}

/**
 * Resolves the canonical public explorer origin for a given Robinhood Chain ID.
 * Mainnet (4663) -> Blockscout (`https://robinhoodchain.blockscout.com`)
 * Testnet (46630) -> Blockscout (`https://explorer.testnet.chain.robinhood.com`)
 *
 * @param {number | string | null | undefined} chainId
 * @param {string} [fallbackExplorerUrl]
 * @returns {string}
 */
export function resolveExplorerBaseUrl(chainId, fallbackExplorerUrl = '') {
  const numeric = Number(chainId);
  if (numeric === Number(ROBINHOOD_NETWORKS.mainnet.chainId)) {
    return ROBINHOOD_NETWORKS.mainnet.explorerUrl.replace(/\/+$/, '');
  }
  if (numeric === Number(ROBINHOOD_NETWORKS.testnet.chainId)) {
    return ROBINHOOD_NETWORKS.testnet.explorerUrl.replace(/\/+$/, '');
  }
  const fallback = String(fallbackExplorerUrl || '').trim();
  if (fallback) {
    return fallback.replace(/\/+$/, '');
  }
  return ROBINHOOD_NETWORKS.testnet.explorerUrl.replace(/\/+$/, '');
}

/**
 * Builds the canonical explorer URL for an EVM address or transaction hash.
 *
 * @param {string | null | undefined} value
 * @param {{ kind?: 'auto' | 'address' | 'tx' | 'raw', chainId?: number | string | null, explorerBaseUrl?: string, simulated?: boolean }} [options]
 * @returns {string}
 */
export function buildExplorerUrl(
  value,
  { kind = 'auto', chainId = null, explorerBaseUrl = '', simulated = false } = {}
) {
  const clean = String(value || '').trim();
  if (!clean || simulated) return '';
  const resolvedKind = inferChainIdentifierKind(clean, kind);
  if (resolvedKind === 'raw') return '';
  if (resolvedKind === 'address' && !isEvmAddress(clean)) return '';
  if (resolvedKind === 'tx' && !isEvmTxHash(clean)) return '';
  const base = resolveExplorerBaseUrl(chainId, explorerBaseUrl);
  if (!base) return '';
  return resolvedKind === 'tx' ? `${base}/tx/${clean}` : `${base}/address/${clean}`;
}

/**
 * Determines the clipboard copy payload per SPRAY.LAND style contract:
 * - Blockchain account/contract addresses ALWAYS copy the raw full public address (`0x...`), never the explorer URL.
 * - Linked transactions copy the full explorer transaction URL (`https://.../tx/0x...`), falling back to raw hash if unlinked/simulated.
 * - Raw strings (e.g. IPFS CIDs) copy verbatim.
 *
 * @param {string | null | undefined} value
 * @param {{ kind?: 'auto' | 'address' | 'tx' | 'raw', href?: string }} [options]
 * @returns {string}
 */
export function getChainCopyPayload(value, { kind = 'auto', href = '' } = {}) {
  const clean = String(value || '').trim();
  if (!clean) return '';
  const resolvedKind = inferChainIdentifierKind(clean, kind);
  if (resolvedKind === 'tx') {
    const cleanHref = String(href || '').trim();
    return cleanHref || clean;
  }
  return clean;
}

/**
 * Formats a blockchain address or transaction hash as a compact Markdown explorer link (`[0x6...0Fe5](...)`).
 *
 * @param {string | null | undefined} value
 * @param {{ kind?: 'auto' | 'address' | 'tx' | 'raw', chainId?: number | string | null, explorerBaseUrl?: string, simulated?: boolean }} [options]
 * @returns {string}
 */
export function formatMarkdownChainLink(value, options = {}) {
  const clean = String(value || '').trim();
  if (!clean) return '—';
  const short = abbreviateEthAddress(clean);
  const url = buildExplorerUrl(clean, options);
  return url ? `[\`${short}\`](${url})` : `\`${short}\``;
}

function escapeHtmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Renders framework-free HTML markup for an abbreviated, explorer-linked address or tx with a right-side copy button.
 *
 * @param {string | null | undefined} value
 * @param {{ kind?: 'auto' | 'address' | 'tx' | 'raw', chainId?: number | string | null, explorerBaseUrl?: string, simulated?: boolean, className?: string }} [options]
 * @returns {string}
 */
export function renderHtmlChainBadge(value, options = {}) {
  const clean = String(value || '').trim();
  if (!clean) return '—';
  const resolvedKind = inferChainIdentifierKind(clean, options.kind || 'auto');
  const short = abbreviateEthAddress(clean);
  const href = buildExplorerUrl(clean, { ...options, kind: resolvedKind });
  const copyPayload = getChainCopyPayload(clean, { kind: resolvedKind, href });
  const label =
    resolvedKind === 'tx' && href
      ? `Copy explorer transaction URL (${short})`
      : `Copy full address (${short})`;
  const cls = options.className ? `eth-address-badge mono ${options.className}` : 'eth-address-badge mono';
  const inner = href
    ? `<a href="${escapeHtmlAttr(href)}" target="_blank" rel="noopener noreferrer" class="eth-address-link" title="${escapeHtmlAttr(clean)}">${escapeHtmlAttr(short)}</a>`
    : `<span class="eth-address-text" title="${escapeHtmlAttr(clean)}">${escapeHtmlAttr(short)}</span>`;
  return (
    `<span class="${escapeHtmlAttr(cls)}" data-chain-kind="${escapeHtmlAttr(resolvedKind)}" data-full-address="${escapeHtmlAttr(clean)}">` +
    inner +
    `<button type="button" class="eth-address-copy-btn" data-copy-value="${escapeHtmlAttr(copyPayload)}" aria-label="${escapeHtmlAttr(label)}" title="${escapeHtmlAttr(label)}">📋</button>` +
    `</span>`
  );
}
