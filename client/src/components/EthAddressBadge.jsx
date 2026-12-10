import React, { useEffect, useRef, useState } from 'react';
import { getAddressExplorerUrl, getTxExplorerUrl } from '../utils/chainLinks.js';
import { copyToClipboard } from '../utils/clipboard.js';
import {
  DEFAULT_ADDRESS_PREFIX_CHARS,
  DEFAULT_ADDRESS_SUFFIX_CHARS,
  abbreviateEthAddress,
  getChainCopyPayload,
  inferChainIdentifierKind,
  isEvmAddress,
  isEvmTxHash
} from '../utils/ethAddress.js';
import XeroIcon from './XeroIcon.jsx';

/**
 * Canonical SPRAY.LAND badge for blockchain addresses and transaction hashes:
 * - Abbreviates to first 3 characters + `...` + last 4 characters (e.g. `0x6...0Fe5`).
 * - Automatically links valid non-simulated EVM accounts/contracts to the chain's primary
 *   explorer (`/address/<full>`) and transactions to `/tx/<full>`.
 * - Places a one-tap copy button immediately to the right:
 *   - For addresses: copies the raw full public address (`0x...`), NEVER the explorer URL.
 *   - For linked transactions: copies the full explorer transaction URL (`https://.../tx/0x...`),
 *     falling back to the raw tx hash only when simulated/unlinked.
 *   - Pass `kind="raw"` for non-EVM strings such as IPFS CIDs.
 */
export default function EthAddressBadge({
  address,
  value = '',
  kind = 'auto',
  chainId = null,
  explorerBaseUrl = '',
  simulated = false,
  href = undefined,
  prefixLabel = '',
  className = '',
  style = undefined,
  prefixChars = DEFAULT_ADDRESS_PREFIX_CHARS,
  suffixChars = DEFAULT_ADDRESS_SUFFIX_CHARS,
  testId = 'eth-address-badge',
  copyTestId = 'eth-address-copy-btn',
  onCopied = null
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const full = String(address || value || '').trim();
  if (!full) return null;

  const resolvedKind = inferChainIdentifierKind(full, kind);
  const short = abbreviateEthAddress(full, { prefixChars, suffixChars });

  let resolvedHref = '';
  if (typeof href === 'string' && href.trim()) {
    resolvedHref = href.trim();
  } else if (href !== null && !simulated && resolvedKind !== 'raw') {
    const cleanBase = String(explorerBaseUrl || '').trim().replace(/\/+$/, '');
    const explicitConfig = cleanBase ? { network: { explorerUrl: cleanBase } } : undefined;
    if (resolvedKind === 'tx' && isEvmTxHash(full)) {
      resolvedHref = getTxExplorerUrl(full, chainId, explicitConfig);
    } else if (resolvedKind === 'address' && isEvmAddress(full)) {
      resolvedHref = getAddressExplorerUrl(full, chainId, explicitConfig);
    }
  }

  const copyPayload = getChainCopyPayload(full, { kind: resolvedKind, href: resolvedHref });
  const isLinkedTx = resolvedKind === 'tx' && Boolean(resolvedHref);

  const ariaCopyLabel = copied
    ? isLinkedTx
      ? 'Transaction link copied'
      : resolvedKind === 'tx'
        ? 'Transaction hash copied'
        : 'Address copied'
    : isLinkedTx
      ? `Copy transaction link ${short}`
      : resolvedKind === 'tx'
        ? `Copy transaction hash ${short}`
        : resolvedKind === 'address'
          ? `Copy full address ${short}`
          : `Copy ${short}`;

  const copyTitle = copied
    ? 'Copied!'
    : isLinkedTx
      ? `Copy explorer transaction link (${resolvedHref})`
      : resolvedKind === 'tx'
        ? `Copy transaction hash (${full})`
        : resolvedKind === 'address'
          ? `Copy full public address (${full})`
          : `Copy (${full})`;

  const linkTitle =
    resolvedKind === 'tx'
      ? `View transaction ${full} on block explorer`
      : `View account ${full} on block explorer`;

  const handleCopy = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyToClipboard(copyPayload);
    if (ok) {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    }
    onCopied?.(ok, copyPayload);
  };

  return (
    <span
      className={`eth-address-badge mono ${className}`.trim()}
      style={style}
      data-testid={testId}
      data-chain-kind={resolvedKind}
      data-full-address={full}
      data-copy-value={copyPayload}
      title={full}
    >
      {prefixLabel ? <span className="eth-address-prefix">{prefixLabel}</span> : null}
      {resolvedHref ? (
        <a
          href={resolvedHref}
          target="_blank"
          rel="noopener noreferrer"
          className="eth-address-link"
          title={linkTitle}
          onClick={(e) => e.stopPropagation()}
        >
          {short}
        </a>
      ) : (
        <span className="eth-address-text">{short}</span>
      )}
      <button
        type="button"
        className={`eth-address-copy-btn${copied ? ' is-copied' : ''}`}
        data-testid={copyTestId}
        aria-label={ariaCopyLabel}
        title={copyTitle}
        onClick={handleCopy}
      >
        {copied ? '✓' : <XeroIcon emoji="📋" size={12} />}
      </button>
    </span>
  );
}
