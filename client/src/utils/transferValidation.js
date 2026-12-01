import { getAddress, isAddress } from 'ethers';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const BURN_DEAD_ADDRESS = '0x000000000000000000000000000000000000dead';

/**
 * Validates an EVM / Robinhood Chain destination address for NFT transfer.
 * Catches empty inputs, missing 0x prefix, bad length/hex characters, bad EIP-55 mixed-case
 * checksums, zero address, self-transfers, and warns on common burn addresses.
 */
export function validateTransferDestination({
  toAddress = '',
  ownerAddress = '',
  chainName = 'Robinhood Chain',
  chainId = null
} = {}) {
  const raw = String(toAddress || '').trim();
  const chainLabel = chainId ? `${chainName} (Chain ID ${chainId})` : chainName;

  if (!raw) {
    return {
      valid: false,
      empty: true,
      normalizedAddress: '',
      error: '',
      warning: '',
      chainLabel
    };
  }

  if (!raw.startsWith('0x') && !raw.startsWith('0X')) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: `Address must start with 0x for ${chainLabel}.`,
      warning: '',
      chainLabel
    };
  }

  if (raw.length !== 42) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: `EVM addresses must be 42 characters (0x + 40 hex chars) — currently ${raw.length}.`,
      warning: '',
      chainLabel
    };
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: 'Address contains invalid non-hex characters (only 0-9 and a-f allowed).',
      warning: '',
      chainLabel
    };
  }

  if (!isAddress(raw)) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: 'Invalid EIP-55 address checksum — double-check capitalization or paste the full address again.',
      warning: '',
      chainLabel
    };
  }

  const normalized = getAddress(raw);
  const lower = normalized.toLowerCase();

  if (lower === ZERO_ADDRESS) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: 'Cannot transfer to the zero address (0x0000…0000) — the NFT would be permanently destroyed.',
      warning: '',
      chainLabel
    };
  }

  const ownerLower = String(ownerAddress || '').trim().toLowerCase();
  if (ownerLower && lower === ownerLower) {
    return {
      valid: false,
      empty: false,
      normalizedAddress: '',
      error: 'Destination address is already the current owner of this NFT.',
      warning: '',
      chainLabel
    };
  }

  const warning =
    lower === BURN_DEAD_ADDRESS
      ? 'Warning: 0x…dEaD is a burn address. Sending to it will permanently lock this NFT.'
      : '';

  return {
    valid: true,
    empty: false,
    normalizedAddress: normalized,
    error: '',
    warning,
    chainLabel
  };
}
