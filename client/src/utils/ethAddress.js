/**
 * Client re-export of canonical SPRAY.LAND blockchain address & tx formatting helpers.
 * Standard format: first 3 characters + three ASCII dots (`...`) + last 4 characters (e.g. `0x6...0Fe5`).
 */
export {
  DEFAULT_ADDRESS_PREFIX_CHARS,
  DEFAULT_ADDRESS_SEPARATOR,
  DEFAULT_ADDRESS_SUFFIX_CHARS,
  abbreviateEthAddress,
  abbreviateTxHash,
  buildExplorerUrl,
  formatMarkdownChainLink,
  getChainCopyPayload,
  inferChainIdentifierKind,
  isEvmAddress,
  isEvmTxHash,
  resolveExplorerBaseUrl
} from '../../../shared/ethAddress.mjs';
