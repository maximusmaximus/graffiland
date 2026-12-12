import React, { useState } from 'react';
import { ethers } from 'ethers';
import { api } from '../utils/api.js';
import { getAddressExplorerUrl, getTxExplorerUrl } from '../utils/chainLinks.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';

const NATIVE_TOKEN_ADDRESS = ethers.ZeroAddress;

export const TREASURY_EXECUTE_ABI = [
  'function executeSpend(bytes32 parcelId, bytes32 proposalId, address token, address recipient, uint256 amount, uint256 deadline, bytes[] calldata signatures) external'
];

/**
 * Formats an EVM address or transaction hash per platform style:
 * first 3 chars + `...` + last 4 chars (e.g. `0x7...9a2F`).
 */
export function formatAbbrevHash(value) {
  const s = String(value || '').trim();
  if (!s) return '—';
  if (s.length <= 10) return s;
  return `${s.slice(0, 3)}...${s.slice(-4)}`;
}

/**
 * Normalizes the 7 canonical contract arguments expected by
 * `GraffilandLandTreasury.executeSpend(parcelId, proposalId, token, recipient, amount, deadline, signatures)`.
 */
export function resolveSpendExecutionArgs(bundle) {
  const args = bundle?.callArgs && typeof bundle.callArgs === 'object' ? bundle.callArgs : {};
  const sigCount = Number(
    bundle?.eip712SignaturesCollected ??
      bundle?.signatureCount ??
      (Array.isArray(args.signatures) ? args.signatures.length : 0)
  );
  const ready = Boolean(bundle?.readyForContractCall ?? bundle?.readyToSubmitOnChain);
  return {
    ready,
    sigCount,
    quorumThreshold: Number(bundle?.quorumThreshold || 0),
    chainId: Number(bundle?.chainId || 46630),
    parcelIdBytes32: String(args.parcelIdBytes32 || bundle?.parcelBytes32 || ''),
    proposalIdBytes32: String(args.proposalIdBytes32 || bundle?.proposalIdBytes32 || ''),
    token: String(args.token || bundle?.spend?.tokenAddress || NATIVE_TOKEN_ADDRESS),
    recipient: String(args.recipient || bundle?.spend?.recipient || ''),
    amount: String(args.amount || bundle?.spend?.amountWei || '0'),
    deadline: Number(args.deadline || bundle?.spend?.deadline || 0),
    signatures: Array.isArray(args.signatures)
      ? args.signatures
      : Array.isArray(bundle?.signatures)
        ? bundle.signatures
        : []
  };
}

function isNonNativeAddress(addr) {
  const s = String(addr || '').trim();
  return Boolean(s && ethers.isAddress(s) && s.toLowerCase() !== NATIVE_TOKEN_ADDRESS.toLowerCase());
}

function ExplorerHashLink({ value = '', kind = 'address', chainId = 46630, label = '' }) {
  const raw = String(value || '').trim();
  if (!raw) return <span className="prim-muted">—</span>;
  const href =
    kind === 'tx'
      ? getTxExplorerUrl(raw, chainId)
      : getAddressExplorerUrl(raw, chainId);
  const display = label || formatAbbrevHash(raw);
  const handleCopy = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await copyToClipboard(raw);
    triggerHaptic('success');
    notifySettingsSaved(kind === 'tx' ? 'Copied raw transaction hash.' : 'Copied raw address.');
  };

  return (
    <span
      className="mono"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        flexWrap: 'nowrap',
        whiteSpace: 'nowrap'
      }}
    >
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title={raw}
          style={{ color: '#38bdf8', textDecoration: 'underline' }}
        >
          {display}
        </a>
      ) : (
        <span title={raw}>{display}</span>
      )}
      <button
        type="button"
        className="btn btn-xs btn-outline"
        title={kind === 'tx' ? 'Copy raw transaction hash' : 'Copy raw public address'}
        aria-label={kind === 'tx' ? 'Copy raw transaction hash' : 'Copy raw public address'}
        onClick={handleCopy}
        style={{ padding: '1px 5px', fontSize: 11, lineHeight: 1.2 }}
      >
        📋
      </button>
    </span>
  );
}

/**
 * Desktop-rich DAO Stats, Member Participation & Robinhood Chain Treasury Tables
 * (PRD Sec 3.5 + Phase 0 ERC-20 & ABI repair: live D1 ledger, custom Robinhood ERC-20
 * deposit/metadata verification, and exact 7-arg EIP-712 on-chain vault execution).
 */
export default function DaoStatsPanel({
  parcelId = '',
  landName = '',
  daoDetail = null,
  user = null,
  onChanged = null
}) {
  const [depositAssetMode, setDepositAssetMode] = useState('native');
  const [depositTokenAddress, setDepositTokenAddress] = useState('');
  const [depositTokenSymbol, setDepositTokenSymbol] = useState('ETH');
  const [depositTokenDecimals, setDepositTokenDecimals] = useState(18);
  const [depositTokenMeta, setDepositTokenMeta] = useState(null);
  const [depositAmount, setDepositAmount] = useState('0.05');
  const [depositTxHash, setDepositTxHash] = useState('');
  const [showDepositForm, setShowDepositForm] = useState(false);
  const [lastExecutedTxHash, setLastExecutedTxHash] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  if (!parcelId || !daoDetail) {
    return (
      <div className="gov-empty-card">
        Select a governed land to inspect DAO participation stats and Treasury records.
      </div>
    );
  }

  const displayLandName = String(landName || '').trim() || parcelId;

  const isDao = Boolean(daoDetail.active && daoDetail.dao);
  const dao = daoDetail.dao;
  const overview = daoDetail.overviewStats || {};
  const memberStats = Array.isArray(daoDetail.memberStats) ? daoDetail.memberStats : [];
  const treasury = daoDetail.treasury || {};
  const balances = Array.isArray(treasury.balances) ? treasury.balances : [];
  const ledger = Array.isArray(treasury.recentEntries)
    ? treasury.recentEntries
    : Array.isArray(treasury.ledger)
      ? treasury.ledger
      : [];
  const vaultAddress = String(dao?.treasuryContractAddress || '').trim();
  const hasVaultContract = Boolean(vaultAddress && /^0x[0-9a-fA-F]{40}$/.test(vaultAddress));
  const treasuryChainId = Number(dao?.treasuryChainId || 46630);

  const primaryBalance =
    balances.length > 0 ? `${balances[0].balanceDisplay} ${balances[0].tokenSymbol}` : '0 ETH';

  const handleLookupDepositToken = async (addrOverride = null) => {
    const targetAddr = String(addrOverride ?? depositTokenAddress).trim();
    if (!targetAddr || !ethers.isAddress(targetAddr)) {
      setErrorMsg('Enter a valid 0x Robinhood Chain ERC-20 contract address first.');
      return;
    }
    setBusy('token-lookup');
    setErrorMsg('');
    try {
      const meta = await api.getTokenMetadata(targetAddr, treasuryChainId);
      setDepositTokenMeta(meta);
      setDepositTokenAddress(meta.tokenAddress || targetAddr);
      setDepositTokenSymbol(meta.symbol || 'TOKEN');
      setDepositTokenDecimals(Number.isInteger(Number(meta.decimals)) ? Number(meta.decimals) : 18);
      setNotice(
        `Loaded ${meta.symbol} (${meta.name}, ${meta.decimals} decimals) from Robinhood Chain.`
      );
    } catch (err) {
      setDepositTokenMeta(null);
      setErrorMsg(err?.message || 'Could not read ERC-20 metadata from Robinhood Chain.');
    } finally {
      setBusy('');
    }
  };

  const handleRecordDeposit = async (e) => {
    e.preventDefault();
    if (!user || busy) return;
    setBusy('deposit');
    setErrorMsg('');
    setNotice('');
    try {
      const isCustomErc20 = depositAssetMode === 'erc20';
      const cleanTokenAddr = isCustomErc20 ? depositTokenAddress.trim() : NATIVE_TOKEN_ADDRESS;
      if (isCustomErc20 && (!cleanTokenAddr || !ethers.isAddress(cleanTokenAddr))) {
        throw new Error('Enter a valid 0x Robinhood Chain ERC-20 token address.');
      }
      const decimals = isCustomErc20 ? Number(depositTokenDecimals ?? 18) : 18;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
        throw new Error('Token decimals must be a whole number between 0 and 36.');
      }
      const cleanAmt = String(depositAmount || '').trim();
      let rawBaseUnits;
      try {
        rawBaseUnits = ethers.parseUnits(cleanAmt, decimals);
      } catch {
        throw new Error(`Enter a valid decimal amount (up to ${decimals} decimal places).`);
      }
      if (rawBaseUnits <= 0n) {
        throw new Error('Deposit amount must be greater than 0.');
      }

      const out = await api.recordTreasuryDeposit(parcelId, {
        tokenAddress: cleanTokenAddr,
        tokenSymbol: (isCustomErc20 ? depositTokenSymbol : 'ETH').trim() || (isCustomErc20 ? 'TOKEN' : 'ETH'),
        tokenDecimals: decimals,
        amountWei: rawBaseUnits.toString(),
        txHash: depositTxHash.trim()
      });
      triggerHaptic('success');
      const finalSym = out?.tokenSymbol || depositTokenSymbol || 'ETH';
      const finalDisp = out?.amountDisplay || cleanAmt;
      const msg =
        out?.status === 'pending_verification'
          ? `Saved ${finalDisp} ${finalSym} as pending verification. ${out?.verificationNote || ''}`.trim()
          : out?.onChainVerified
            ? `Verified on-chain deposit of ${finalDisp} ${finalSym} into ${parcelId} DAO Treasury.`
            : `Recorded ${finalDisp} ${finalSym} deposit to ${parcelId} DAO Treasury.`;
      setNotice(msg);
      notifySettingsSaved(msg);
      setDepositTxHash('');
      setShowDepositForm(false);
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not record treasury deposit.');
    } finally {
      setBusy('');
    }
  };

  const handleReverifyDeposit = async (row) => {
    if (!user || !row?.txHash || busy) return;
    setBusy(`reverify:${row.id}`);
    setErrorMsg('');
    setNotice('');
    try {
      const out = await api.recordTreasuryDeposit(parcelId, {
        tokenAddress: row.tokenAddress || NATIVE_TOKEN_ADDRESS,
        tokenSymbol: row.tokenSymbol || 'ETH',
        tokenDecimals: Number.isInteger(Number(row.tokenDecimals)) ? Number(row.tokenDecimals) : 18,
        amountWei: String(row.amountWei || '0'),
        txHash: row.txHash
      });
      triggerHaptic('success');
      const msg =
        out?.status === 'confirmed'
          ? `Deposit ${formatAbbrevHash(row.txHash)} verified on-chain (${out.amountDisplay} ${out.tokenSymbol}).`
          : out?.verificationNote || 'Transaction is still pending on-chain confirmation.';
      setNotice(msg);
      notifySettingsSaved(msg);
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not re-verify deposit transaction.');
    } finally {
      setBusy('');
    }
  };

  const handleCopySpendBundle = async (proposalId) => {
    if (!proposalId || busy) return;
    setBusy(`bundle:${proposalId}`);
    setErrorMsg('');
    try {
      const bundle = await api.getTreasurySpendBundle(parcelId, proposalId);
      const parsed = resolveSpendExecutionArgs(bundle);
      await copyToClipboard(JSON.stringify(bundle, null, 2));
      triggerHaptic('success');
      const msg = `Copied EIP-712 quorum spend bundle (${parsed.sigCount}/${parsed.quorumThreshold} sigs).`;
      setNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not load EIP-712 spend bundle.');
    } finally {
      setBusy('');
    }
  };

  const handleExecuteOnChain = async (proposalId) => {
    if (!proposalId || !hasVaultContract || busy) return;
    setBusy(`exec:${proposalId}`);
    setErrorMsg('');
    setNotice('');
    setLastExecutedTxHash('');
    try {
      const bundle = await api.getTreasurySpendBundle(parcelId, proposalId);
      const args = resolveSpendExecutionArgs(bundle);
      if (!args.ready) {
        throw new Error(
          `Need ${args.quorumThreshold} EIP-712 DAO signatures before on-chain submit (currently ${args.sigCount}).`
        );
      }
      if (typeof window === 'undefined' || !window.ethereum) {
        await copyToClipboard(JSON.stringify(bundle, null, 2));
        throw new Error('No browser wallet detected — copied the EIP-712 spend bundle to clipboard.');
      }

      let provider = new ethers.BrowserProvider(window.ethereum);
      const network = await provider.getNetwork().catch(() => null);
      if (network && Number(network.chainId) !== args.chainId) {
        try {
          await window.ethereum.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: `0x${args.chainId.toString(16)}` }]
          });
          provider = new ethers.BrowserProvider(window.ethereum);
        } catch {
          throw new Error(
            `Please switch your wallet to Robinhood Chain (Chain ID ${args.chainId}) before executing this spend.`
          );
        }
      }

      const signer = await provider.getSigner();
      const targetVault = bundle?.contractAddress && ethers.isAddress(bundle.contractAddress)
        ? bundle.contractAddress
        : vaultAddress;
      const contract = new ethers.Contract(targetVault, TREASURY_EXECUTE_ABI, signer);
      const tx = await contract.executeSpend(
        args.parcelIdBytes32,
        args.proposalIdBytes32,
        args.token,
        args.recipient,
        args.amount,
        args.deadline,
        args.signatures
      );
      setLastExecutedTxHash(tx.hash);
      triggerHaptic('success');
      const msg = `Submitted on-chain Robinhood Treasury spend tx ${formatAbbrevHash(tx.hash)}!`;
      setNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setErrorMsg(err?.shortMessage || err?.message || 'On-chain treasury execution failed.');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="dao-stats-root" data-testid="dao-stats-panel">
      {errorMsg && (
        <div className="status-banner status-banner-error" role="alert">
          ⚠️ {errorMsg}
        </div>
      )}
      {notice && (
        <div className="status-banner status-banner-ok" role="status">
          <span>✅ {notice}</span>
          {lastExecutedTxHash && (
            <span style={{ marginLeft: 8 }}>
              <ExplorerHashLink value={lastExecutedTxHash} kind="tx" chainId={treasuryChainId} />
            </span>
          )}
        </div>
      )}

      {/* KPI Summary Strip with (i) InfoTips on every metric */}
      <div className="dao-kpi-grid" data-testid="dao-kpi-grid">
        <div className="dao-kpi-card">
          <div className="gov-field-head">
            <span className="dao-kpi-label">Governance Model</span>
            <InfoTip title="Governance Model">
              Shows whether this land is controlled directly by a single Landholder or co-governed
              by a multi-seat Land DAO where members vote on proposals.
            </InfoTip>
          </div>
          <strong className="dao-kpi-value">
            {isDao ? `${dao.preset} DAO` : 'Landholder (Owner)'}
          </strong>
          <span className="dao-kpi-sub">
            {isDao
              ? `${memberStats.length} of ${dao.memberCap} active seats`
              : 'Direct owner approval'}
          </span>
        </div>
        <div className="dao-kpi-card">
          <div className="gov-field-head">
            <span className="dao-kpi-label">DAO Treasury</span>
            <InfoTip title="DAO Treasury Balance">
              Confirmed balances held in this land’s shared Robinhood Chain Treasury across native
              ETH and custom ERC-20 tokens.
            </InfoTip>
          </div>
          <strong className="dao-kpi-value mono">{primaryBalance}</strong>
          <span className="dao-kpi-sub">
            {balances.length > 1
              ? `+ ${balances.length - 1} more token${balances.length - 1 === 1 ? '' : 's'}`
              : hasVaultContract
                ? 'On-chain vault active'
                : 'Treasury ledger active'}
          </span>
        </div>
        <div className="dao-kpi-card">
          <div className="gov-field-head">
            <span className="dao-kpi-label">Proposals &amp; Votes</span>
            <InfoTip title="Proposals & Voting History">
              Total proposals submitted for this land, how many are still open for review, and how
              many votes have been cast so far.
            </InfoTip>
          </div>
          <strong className="dao-kpi-value">
            {overview.totalProposals || 0} ({overview.pendingProposals || 0} open)
          </strong>
          <span className="dao-kpi-sub">
            ✓ {overview.acceptedProposals || 0} accepted · ✕ {overview.rejectedProposals || 0}{' '}
            rejected · {overview.totalVotesCast || 0} votes
          </span>
        </div>
        <div className="dao-kpi-card">
          <div className="gov-field-head">
            <span className="dao-kpi-label">Active Features</span>
            <InfoTip title="Active Land Features">
              Counts interactive elements live on this land right now: Triggers, Surface Links,
              Consensus Keys, and playable Activities.
            </InfoTip>
          </div>
          <strong className="dao-kpi-value">
            ⚡ {overview.activeTriggersCount || 0} · 🔗 {overview.activeLinksCount || 0}
          </strong>
          <span className="dao-kpi-sub">
            🔑 {overview.physicalKeysCount || 0} keys · 🎮 {overview.activeActivitiesCount || 0}{' '}
            activities
          </span>
        </div>
      </div>

      {/* DAO Treasury Vault Banner */}
      <div className="dao-vault-banner" data-testid="dao-vault-status-banner">
        <div>
          <div className="gov-field-head">
            <strong>Shared DAO Treasury Vault</strong>
            <InfoTip title="How the Shared Treasury Works">
              Supports native ETH and any Robinhood Chain ERC-20 token. DAO spending proposals
              collect EIP-712 member approvals until quorum is met, and any member can execute the
              approved spend on-chain in one click once the vault is live.
            </InfoTip>
          </div>
          <div className="prim-item-meta">
            {hasVaultContract ? (
              <>
                <span className="dao-vault-pill is-live">● On-Chain Vault Active</span>{' '}
                <ExplorerHashLink value={vaultAddress} kind="address" chainId={treasuryChainId} />
              </>
            ) : (
              <>
                <span className="dao-vault-pill is-awaiting" data-testid="dao-vault-awaiting-badge">
                  ⏳ Treasury Ledger Active
                </span>{' '}
                Deposits and approved spends track here; on-chain payouts unlock automatically when
                vault deployment is enabled.
              </>
            )}
          </div>
          {balances.length > 0 && (
            <div
              data-testid="dao-treasury-balances-strip"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}
            >
              {balances.map((b) => (
                <span
                  key={`${b.tokenAddress || 'native'}-${b.tokenSymbol}`}
                  className="prim-chip mono"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                >
                  <strong>
                    {b.balanceDisplay} {b.tokenSymbol}
                  </strong>
                  {isNonNativeAddress(b.tokenAddress) && (
                    <ExplorerHashLink
                      value={b.tokenAddress}
                      kind="address"
                      chainId={treasuryChainId}
                    />
                  )}
                  {BigInt(String(b.pendingDepositsWei || '0')) > 0n && (
                    <span className="prim-muted">
                      (+{b.pendingDepositsDisplay} pending)
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
        {user && (
          <div className="gov-inline-group">
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid="dao-toggle-deposit-btn"
              onClick={() => setShowDepositForm((v) => !v)}
            >
              {showDepositForm ? 'Cancel' : '+ Record Deposit'}
            </button>
            <InfoTip title="Record a Treasury Deposit">
              Log a native ETH or Robinhood Chain ERC-20 contribution. When an on-chain transaction
              hash is supplied, Spray.Land verifies the vault deposit receipt directly on Robinhood
              Chain before crediting spendable balance.
            </InfoTip>
          </div>
        )}
      </div>

      {showDepositForm && (
        <form
          className="prim-inline-form"
          data-testid="dao-deposit-form"
          onSubmit={handleRecordDeposit}
        >
          <div className="prim-form-grid">
            <select
              className="input"
              data-testid="dao-deposit-asset-mode"
              value={depositAssetMode}
              onChange={(e) => {
                const nextMode = e.target.value;
                setDepositAssetMode(nextMode);
                setErrorMsg('');
                if (nextMode === 'native') {
                  setDepositTokenAddress('');
                  setDepositTokenSymbol('ETH');
                  setDepositTokenDecimals(18);
                  setDepositTokenMeta(null);
                } else if (depositTokenSymbol === 'ETH') {
                  setDepositTokenSymbol('');
                }
              }}
            >
              <option value="native">Native ETH (Robinhood Chain)</option>
              <option value="erc20">Custom Robinhood ERC-20 Token</option>
            </select>
            <input
              className="input mono"
              data-testid="dao-deposit-amount"
              placeholder={depositAssetMode === 'erc20' ? 'Amount (e.g. 250)' : 'Amount (e.g. 0.05)'}
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              required
            />
          </div>

          {depositAssetMode === 'erc20' && (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <input
                  className="input mono"
                  data-testid="dao-deposit-token-address"
                  style={{ flex: '1 1 240px' }}
                  placeholder="ERC-20 contract address (0x...)"
                  value={depositTokenAddress}
                  onChange={(e) => {
                    const nextAddr = e.target.value;
                    setDepositTokenAddress(nextAddr);
                    setDepositTokenMeta(null);
                  }}
                  required
                />
                <button
                  type="button"
                  className={`btn btn-xs btn-outline${busy === 'token-lookup' ? ' is-spray-pending' : ''}`}
                  data-testid="dao-deposit-token-lookup-btn"
                  disabled={busy !== '' || !depositTokenAddress.trim()}
                  onClick={() => handleLookupDepositToken()}
                >
                  {busy === 'token-lookup' ? (
                    <SprayCanPendingLoader size={13} label="Reading…" />
                  ) : (
                    '🔍 Read Token'
                  )}
                </button>
              </div>
              <div className="prim-form-grid">
                <input
                  className="input mono"
                  data-testid="dao-deposit-token-symbol"
                  placeholder="Token symbol (e.g. USDC)"
                  value={depositTokenSymbol}
                  onChange={(e) => setDepositTokenSymbol(e.target.value)}
                  required
                />
                <input
                  type="number"
                  min="0"
                  max="36"
                  step="1"
                  className="input mono"
                  data-testid="dao-deposit-token-decimals"
                  placeholder="Decimals (e.g. 6 or 18)"
                  value={depositTokenDecimals}
                  onChange={(e) => setDepositTokenDecimals(Number(e.target.value))}
                  required
                />
              </div>
              {depositTokenMeta && (
                <div className="prim-item-meta" data-testid="dao-deposit-token-meta">
                  <span>
                    ✓ On-chain ERC-20: <strong>{depositTokenMeta.symbol}</strong> ({depositTokenMeta.name} ·{' '}
                    {depositTokenMeta.decimals} decimals){' '}
                  </span>
                  <ExplorerHashLink
                    value={depositTokenMeta.tokenAddress}
                    kind="address"
                    chainId={treasuryChainId}
                  />
                </div>
              )}
            </>
          )}

          <input
            className="input mono"
            data-testid="dao-deposit-tx-hash"
            placeholder={
              hasVaultContract
                ? 'On-chain deposit tx hash (0x... — required for instant confirmation)'
                : 'Optional transaction hash (0x...)'
            }
            value={depositTxHash}
            onChange={(e) => setDepositTxHash(e.target.value)}
          />
          <button
            type="submit"
            className={`btn btn-sm btn-primary${busy === 'deposit' ? ' is-spray-pending' : ''}`}
            disabled={busy !== ''}
          >
            {busy === 'deposit' ? (
              <SprayCanPendingLoader size={15} label="Verifying & saving…" />
            ) : (
              'Save Treasury Deposit'
            )}
          </button>
        </form>
      )}

      {/* Member Participation Table */}
      <div className="dao-table-section">
        <div className="prim-form-head">
          <div className="gov-field-head">
            <strong>DAO Member Participation ({memberStats.length})</strong>
            <InfoTip title="DAO Member Participation">
              Shows each seated member in this Land DAO, how many proposals they voted on, their
              Accept/Reject totals, how many votes were verified on-land by GPS, and overall
              participation rate.
            </InfoTip>
          </div>
          {isDao && (
            <span className="prim-chip">
              Presence: Chat {dao.requirePresenceChat ? '📍' : '🌐'} · Proposals{' '}
              {dao.requirePresenceProposals ? '📍' : '🌐'} · Major{' '}
              {dao.requirePresenceMajorDecisions
                ? dao.requirePolMajorDecisions
                  ? '📍+📷'
                  : '📍'
                : '🌐'}
            </span>
          )}
        </div>
        {memberStats.length === 0 ? (
          <div className="prim-muted">
            Activate a Land DAO (3-of-5, 5-of-9, or 6-of-11) in Land Settings to track member
            voting participation here.
          </div>
        ) : (
          <div className="dao-table-scroll">
            <table className="dao-stats-table" data-testid="dao-members-table">
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Member</th>
                  <th>Wallet</th>
                  <th>Votes</th>
                  <th>Accept / Reject</th>
                  <th>On-Land</th>
                  <th>Participation</th>
                </tr>
              </thead>
              <tbody>
                {memberStats.map((m) => (
                  <tr key={m.id || m.userSub}>
                    <td className="mono">#{m.seatIndex}</td>
                    <td>
                      <strong>{m.displayName || m.userSub}</strong>
                      {m.isOriginalLandholder && (
                        <span className="prim-chip" style={{ marginLeft: 6 }}>
                          Original Holder
                        </span>
                      )}
                    </td>
                    <td>
                      <ExplorerHashLink
                        value={m.walletAddress}
                        kind="address"
                        chainId={treasuryChainId}
                      />
                    </td>
                    <td className="mono">{m.votesCast}</td>
                    <td className="mono">
                      ✓ {m.accepts} / ✕ {m.rejects}
                    </td>
                    <td className="mono">{m.presenceVerifiedVotes}</td>
                    <td className="mono">{m.participationPct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Treasury Ledger Table */}
      <div className="dao-table-section">
        <div className="prim-form-head">
          <div className="gov-field-head">
            <strong>Treasury Ledger ({ledger.length} entries)</strong>
            <InfoTip title="Treasury Ledger">
              Chronological record of deposits into this land’s Treasury and approved spending
              proposals. Use <strong>Bundle</strong> to copy an approved spend package or execute it
              on-chain when available.
            </InfoTip>
          </div>
        </div>
        {ledger.length === 0 ? (
          <div className="prim-muted">
            No treasury deposits or spend proposals recorded yet for {displayLandName}.
          </div>
        ) : (
          <div className="dao-table-scroll">
            <table className="dao-stats-table" data-testid="dao-treasury-table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Amount</th>
                  <th>Counterparty</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span className="prim-chip">{row.entryType.replace(/_/g, ' ')}</span>
                    </td>
                    <td className="mono">
                      <div>
                        {row.amountDisplay} {row.tokenSymbol}
                      </div>
                      {isNonNativeAddress(row.tokenAddress) && (
                        <div style={{ marginTop: 2 }}>
                          <ExplorerHashLink
                            value={row.tokenAddress}
                            kind="address"
                            chainId={row.chainId || treasuryChainId}
                          />
                        </div>
                      )}
                    </td>
                    <td>
                      <ExplorerHashLink
                        value={row.toAddress || row.fromAddress}
                        kind="address"
                        chainId={row.chainId || treasuryChainId}
                      />
                    </td>
                    <td>
                      <span className="prim-chip">{String(row.status || '').replace(/_/g, ' ')}</span>
                    </td>
                    <td>
                      {row.proposalId ? (
                        <div className="prim-header-actions">
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            disabled={busy !== ''}
                            onClick={() => handleCopySpendBundle(row.proposalId)}
                          >
                            📋 Bundle
                          </button>
                          {hasVaultContract && row.status === 'pending_onchain' && (
                            <button
                              type="button"
                              className={`btn btn-xs btn-primary${busy === `exec:${row.proposalId}` ? ' is-spray-pending' : ''}`}
                              data-testid={`dao-execute-spend-${row.proposalId}`}
                              disabled={busy !== ''}
                              onClick={() => handleExecuteOnChain(row.proposalId)}
                            >
                              {busy === `exec:${row.proposalId}` ? (
                                <SprayCanPendingLoader size={13} label="Executing…" />
                              ) : (
                                '⚡ Execute On-Chain'
                              )}
                            </button>
                          )}
                        </div>
                      ) : row.txHash ? (
                        <div className="prim-header-actions">
                          <ExplorerHashLink
                            value={row.txHash}
                            kind="tx"
                            chainId={row.chainId || treasuryChainId}
                          />
                          {user && row.status === 'pending_verification' && (
                            <button
                              type="button"
                              className={`btn btn-xs btn-outline${busy === `reverify:${row.id}` ? ' is-spray-pending' : ''}`}
                              disabled={busy !== ''}
                              onClick={() => handleReverifyDeposit(row)}
                            >
                              {busy === `reverify:${row.id}` ? (
                                <SprayCanPendingLoader size={12} label="Checking…" />
                              ) : (
                                '↻ Re-verify'
                              )}
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="prim-muted mono">Ledger</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
