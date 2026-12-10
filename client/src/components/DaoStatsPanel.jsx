import React, { useState } from 'react';
import { ethers } from 'ethers';
import { api } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { abbreviateTxHash } from '../utils/ethAddress.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import EthAddressBadge from './EthAddressBadge.jsx';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';

const TREASURY_EXECUTE_ABI = [
  'function executeSpend(bytes32 parcelBytes32, bytes32 proposalIdBytes32, address token, address payable recipient, uint256 amount, uint256 nonce, uint256 deadline, bytes[] calldata signatures) external'
];

/**
 * Desktop-rich DAO Stats, Member Participation & Robinhood Chain Treasury Tables
 * (PRD Sec 3.5 + User Decision A2: live D1 ledger + one-click EIP-712 on-chain vault execution
 * when `treasuryContractAddress` is deployed, with graceful "Awaiting Vault Deploy" badge before).
 */
export default function DaoStatsPanel({
  parcelId = '',
  landName = '',
  daoDetail = null,
  user = null,
  onChanged = null
}) {
  const [depositAmountEth, setDepositAmountEth] = useState('0.05');
  const [depositTokenSymbol, setDepositTokenSymbol] = useState('ETH');
  const [depositTxHash, setDepositTxHash] = useState('');
  const [showDepositForm, setShowDepositForm] = useState(false);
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
  const ledger = Array.isArray(treasury.ledger) ? treasury.ledger : [];
  const vaultAddress = String(dao?.treasuryContractAddress || '').trim();
  const hasVaultContract = Boolean(vaultAddress && /^0x[0-9a-fA-F]{40}$/.test(vaultAddress));

  const primaryBalance = balances.length > 0 ? `${balances[0].balanceDisplay} ${balances[0].tokenSymbol}` : '0 ETH';

  const handleRecordDeposit = async (e) => {
    e.preventDefault();
    if (!user || busy) return;
    setBusy('deposit');
    setErrorMsg('');
    setNotice('');
    try {
      const wei = ethers.parseEther(String(depositAmountEth || '0').trim()).toString();
      await api.recordTreasuryDeposit(parcelId, {
        tokenSymbol: depositTokenSymbol.trim() || 'ETH',
        amountWei: wei,
        txHash: depositTxHash.trim()
      });
      triggerHaptic('success');
      const msg = `Recorded ${depositAmountEth} ${depositTokenSymbol} deposit to ${parcelId} DAO Treasury.`;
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

  const handleCopySpendBundle = async (proposalId) => {
    if (!proposalId || busy) return;
    setBusy(`bundle:${proposalId}`);
    setErrorMsg('');
    try {
      const bundle = await api.getTreasurySpendBundle(parcelId, proposalId);
      await copyToClipboard(JSON.stringify(bundle, null, 2));
      triggerHaptic('success');
      const msg = `Copied EIP-712 quorum spend bundle (${bundle.signatureCount}/${bundle.quorumThreshold} sigs).`;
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
    try {
      const bundle = await api.getTreasurySpendBundle(parcelId, proposalId);
      if (!bundle.readyToSubmitOnChain) {
        throw new Error(
          `Need ${bundle.quorumThreshold} EIP-712 DAO signatures before on-chain submit (currently ${bundle.signatureCount}).`
        );
      }
      if (typeof window === 'undefined' || !window.ethereum) {
        await copyToClipboard(JSON.stringify(bundle, null, 2));
        throw new Error('No browser wallet detected — copied the EIP-712 spend bundle to clipboard.');
      }
      const provider = new ethers.BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      const contract = new ethers.Contract(vaultAddress, TREASURY_EXECUTE_ABI, signer);
      const tx = await contract.executeSpend(
        bundle.parcelBytes32,
        bundle.proposalIdBytes32,
        bundle.spend.tokenAddress,
        bundle.spend.recipient,
        bundle.spend.amountWei,
        bundle.spend.nonce,
        bundle.spend.deadline,
        bundle.signatures
      );
      triggerHaptic('success');
      const msg = `Submitted on-chain Robinhood Treasury spend tx ${abbreviateTxHash(tx.hash)}!`;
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
          ✅ {notice}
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
              Shared balance tracked for this land’s upgrades, community rewards, and approved
              spending proposals.
            </InfoTip>
          </div>
          <strong className="dao-kpi-value mono">{primaryBalance}</strong>
          <span className="dao-kpi-sub">
            {hasVaultContract ? (
              <>
                On-chain vault <EthAddressBadge address={vaultAddress} chainId={dao?.chainId} />
              </>
            ) : (
              'Treasury ledger active'
            )}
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
              DAO spending proposals collect signed member approvals until quorum is met. Deposits
              and approved spends are tracked in the auditable ledger below, and when the on-chain
              vault is live for this land any member can submit an approved payout with one click.
            </InfoTip>
          </div>
          <div className="prim-item-meta">
            {hasVaultContract ? (
              <>
                <span className="dao-vault-pill is-live">● On-Chain Vault Active</span>{' '}
                <EthAddressBadge address={vaultAddress} chainId={dao?.chainId} />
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
              Log a new contribution to this land’s shared Treasury ledger with an optional
              transaction hash for transparency.
            </InfoTip>
          </div>
        )}
      </div>

      {showDepositForm && (
        <form className="prim-inline-form" onSubmit={handleRecordDeposit}>
          <div className="prim-form-grid">
            <input
              className="input mono"
              placeholder="Amount (e.g. 0.05)"
              value={depositAmountEth}
              onChange={(e) => setDepositAmountEth(e.target.value)}
              required
            />
            <input
              className="input mono"
              placeholder="Token symbol (ETH)"
              value={depositTokenSymbol}
              onChange={(e) => setDepositTokenSymbol(e.target.value)}
            />
          </div>
          <input
            className="input mono"
            placeholder="Optional transaction hash (0x…)"
            value={depositTxHash}
            onChange={(e) => setDepositTxHash(e.target.value)}
          />
          <button
            type="submit"
            className={`btn btn-sm btn-primary${busy === 'deposit' ? ' is-spray-pending' : ''}`}
            disabled={busy !== ''}
          >
            {busy === 'deposit' ? (
              <SprayCanPendingLoader size={15} label="Recording…" />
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
                    <td className="mono">
                      {m.walletAddress ? (
                        <EthAddressBadge address={m.walletAddress} chainId={dao?.chainId} />
                      ) : (
                        '—'
                      )}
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
                      {row.amountDisplay} {row.tokenSymbol}
                    </td>
                    <td className="mono">
                      {row.toAddress || row.fromAddress ? (
                        <EthAddressBadge
                          address={row.toAddress || row.fromAddress}
                          chainId={row.chainId || dao?.chainId}
                        />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <span className="prim-chip">{row.status}</span>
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
                      ) : (
                        <span className="prim-muted mono">
                          {row.txHash ? (
                            <EthAddressBadge
                              address={row.txHash}
                              kind="tx"
                              chainId={row.chainId || dao?.chainId}
                            />
                          ) : (
                            'Ledger'
                          )}
                        </span>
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
