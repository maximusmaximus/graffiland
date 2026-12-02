// @ts-check
/**
 * Pure EIP-712 & encoding helpers matching contracts/GraffilandLandTreasury.sol 1:1.
 * Zero Node-only built-ins — runs identically on Cloudflare Workers and Node Express.
 */
import { ethers } from 'ethers';

export const TREASURY_EIP712_NAME = 'SPRAY.LAND DAO Treasury';
export const TREASURY_EIP712_VERSION = '1';
export const NATIVE_TOKEN_ADDRESS = ethers.ZeroAddress;
export const DEFAULT_TREASURY_CHAIN_ID = 46630; // Robinhood Chain Testnet

export const TREASURY_SPEND_TYPES = Object.freeze({
  SpendProposal: [
    { name: 'parcelId', type: 'bytes32' },
    { name: 'proposalId', type: 'bytes32' },
    { name: 'token', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }
  ]
});

export const TREASURY_UPDATE_MEMBERS_TYPES = Object.freeze({
  UpdateMembersProposal: [
    { name: 'parcelId', type: 'bytes32' },
    { name: 'proposalId', type: 'bytes32' },
    { name: 'membersHash', type: 'bytes32' },
    { name: 'threshold', type: 'uint8' },
    { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }
  ]
});

/**
 * Deterministic bytes32 key for a parcelId (matches keccak256(utf8(parcelId))).
 * @param {string} parcelId
 */
export function parcelIdToBytes32(parcelId) {
  const clean = String(parcelId || '').trim().toUpperCase();
  return ethers.keccak256(ethers.toUtf8Bytes(clean));
}

/**
 * Deterministic bytes32 key for a proposalId.
 * @param {string} proposalId
 */
export function proposalIdToBytes32(proposalId) {
  const clean = String(proposalId || '').trim();
  return ethers.keccak256(ethers.toUtf8Bytes(clean));
}

/**
 * Builds the EIP-712 domain matching GraffilandLandTreasury.sol constructor.
 * @param {{ chainId?: number, verifyingContract: string }} params
 */
export function buildTreasuryDomain({ chainId = DEFAULT_TREASURY_CHAIN_ID, verifyingContract }) {
  const contractAddr =
    verifyingContract && ethers.isAddress(verifyingContract)
      ? ethers.getAddress(verifyingContract)
      : ethers.ZeroAddress;
  return {
    name: TREASURY_EIP712_NAME,
    version: TREASURY_EIP712_VERSION,
    chainId: Number(chainId || DEFAULT_TREASURY_CHAIN_ID),
    verifyingContract: contractAddr
  };
}

/**
 * Builds the canonical EIP-712 typed-data payload for a GraffilandLandTreasury.executeSpend call.
 * @param {{
 *   parcelId: string,
 *   proposalId: string,
 *   tokenAddress?: string,
 *   recipient: string,
 *   amountWei: string | bigint,
 *   deadlineSec: number,
 *   nonce: number,
 *   chainId?: number,
 *   verifyingContract: string
 * }} params
 */
export function buildTreasurySpendTypedData({
  parcelId,
  proposalId,
  tokenAddress = NATIVE_TOKEN_ADDRESS,
  recipient,
  amountWei,
  deadlineSec,
  nonce,
  chainId = DEFAULT_TREASURY_CHAIN_ID,
  verifyingContract
}) {
  const domain = buildTreasuryDomain({ chainId, verifyingContract });
  const token =
    tokenAddress && ethers.isAddress(tokenAddress)
      ? ethers.getAddress(tokenAddress)
      : NATIVE_TOKEN_ADDRESS;
  const cleanRecipient = ethers.getAddress(recipient);
  const message = {
    parcelId: parcelIdToBytes32(parcelId),
    proposalId: proposalIdToBytes32(proposalId),
    token,
    recipient: cleanRecipient,
    amount: BigInt(amountWei).toString(),
    deadline: Math.floor(Number(deadlineSec)),
    nonce: Math.floor(Number(nonce || 0))
  };
  return {
    domain,
    types: TREASURY_SPEND_TYPES,
    primaryType: 'SpendProposal',
    message
  };
}

/**
 * Computes the exact EIP-712 digest identical to GraffilandLandTreasury.hashSpendProposal().
 * @param {ReturnType<typeof buildTreasurySpendTypedData>} typedData
 */
export function hashTreasurySpendTypedData(typedData) {
  return ethers.TypedDataEncoder.hash(typedData.domain, typedData.types, typedData.message);
}

/**
 * Recovers and verifies the EIP-712 signer address for a SpendProposal signature.
 * @param {ReturnType<typeof buildTreasurySpendTypedData>} typedData
 * @param {string} signature
 */
export function recoverTreasurySpendSigner(typedData, signature) {
  return ethers.getAddress(
    ethers.verifyTypedData(typedData.domain, typedData.types, typedData.message, signature)
  );
}

/**
 * Sorts (signer, signature) pairs in strictly ascending address order as required by
 * GraffilandLandTreasury._verifyQuorumSignatures (guarantees zero duplicates on-chain).
 * @param {Array<{ signer: string, signature: string }>} entries
 */
export function sortQuorumSignaturesAscending(entries) {
  const deduped = new Map();
  for (const item of entries || []) {
    if (!item?.signer || !item?.signature) continue;
    const addr = ethers.getAddress(item.signer);
    const key = addr.toLowerCase();
    if (!deduped.has(key)) {
      deduped.set(key, { signer: addr, signature: String(item.signature) });
    }
  }
  return Array.from(deduped.values()).sort((a, b) => {
    const ba = BigInt(a.signer);
    const bb = BigInt(b.signer);
    if (ba < bb) return -1;
    if (ba > bb) return 1;
    return 0;
  });
}

/**
 * Canonical EIP-191 text message for signed Trigger creation (PRD Sec 3.1).
 */
export function buildTriggerCreationMessage({
  parcelId,
  sculptureId = '',
  triggerType,
  name,
  actionType,
  signerAddress,
  nonce = ''
}) {
  return [
    'SPRAY.LAND Primitive Authorization: Create Trigger',
    `Land: ${String(parcelId || '').trim().toUpperCase()}`,
    ...(sculptureId ? [`Sculpture: ${sculptureId}`] : []),
    `Trigger Type: ${triggerType}`,
    `Name: ${name}`,
    `Action Type: ${actionType}`,
    `Signer: ${signerAddress}`,
    ...(nonce ? [`Nonce: ${nonce}`] : [])
  ].join('\n');
}

/**
 * Canonical EIP-191 text message for signed Proposal Accept/Reject decisions (PRD Sec 3.6).
 */
export function buildProposalDecisionMessage({
  proposalId,
  parcelId,
  decision,
  signerAddress
}) {
  return [
    'SPRAY.LAND Governance Proposal Decision',
    `Proposal ID: ${proposalId}`,
    `Land: ${String(parcelId || '').trim().toUpperCase()}`,
    `Decision: ${String(decision || '').toLowerCase()}`,
    `Signer: ${signerAddress}`
  ].join('\n');
}
