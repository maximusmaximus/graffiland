import React, { useState } from 'react';
import { ethers } from 'ethers';
import { api } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import InfoTip from './InfoTip.jsx';

const TREASURY_EXECUTE_ABI = [
  'function executeSpend(bytes32 parcelBytes32, bytes32 proposalIdBytes32, address token, address payable recipient, uint256 amount, uint256 nonce, uint256 deadline, bytes[] calldata signatures) external'
];

function shortAddr(addr) {
  const s = String(addr || '').trim();
  if (s.length < 12) return s || '—';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * Desktop-rich DAO Stats, Member Participation & Robinhood Chain Treasury Tables
 * (PRD Sec 3.5 + User Decision A2: live D1 ledger + one-click EIP-712 on-chain vault execution
 * when `treasuryContractAddress` is deployed, with graceful "Awaiting Vault Deploy" badge before).
 */
export default function DaoStatsPanel({
  parcelId = '',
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
        Select a governed Land to inspect DAO participation stats and Treasury ledger tables.
      </div>
    );
  }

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
      const msg = `Submitted on-chain Robinhood Treasury spend tx ${shortAddr(tx.hash)}!`;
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

      {/* KPI Summary Strip */}
      <div className="dao-kpi-grid" data-testid="dao-kpi-grid">
        <div className="dao-kpi-card">
          <span className="dao-kpi-label">Governance Model</span>
          <strong className="dao-kpi-value">
            {isDao ? `${dao.preset} DAO` : 'Landholder (Pre-DAO)'}
          </strong>
          <span className="dao-kpi-sub">
            {isDao ? `Full Delegation · ${memberStats.length}/${dao.memberCap} seats` : 'Single-holder mode'}
          </span>
        </div>
        <div className="dao-kpi-card">
          <span className="dao-kpi-label">DAO Treasury Balance</span>
          <strong className="dao-kpi-value mono">{primaryBalance}</strong>
          <span className="dao-kpi-sub">
            {hasVaultContract ? `Vault ${shortAddr(vaultAddress)}` : 'Off-Chain D1 Ledger Active'}
          </span>
        </div>
        <div className="dao-kpi-card">
          <span className="dao-kpi-label">Proposals &amp; Votes</span>
          <strong className="dao-kpi-value">
            {overview.totalProposals || 0} ({overview.pendingProposals || 0} open)
          </strong>
          <span className="dao-kpi-sub">
            ✓ {overview.acceptedProposals || 0} accepted · ✕ {overview.rejectedProposals || 0} rejected ·{' '}
            {overview.totalVotesCast || 0} votes
          </span>
        </div>
        <div className="dao-kpi-card">
          <span className="dao-kpi-label">Active Land Primitives</span>
          <strong className="dao-kpi-value">
            ⚡ {overview.activeTriggersCount || 0} · 🔗 {overview.activeLinksCount || 0}
          </strong>
          <span className="dao-kpi-sub">
            🔑 {overview.physicalKeysCount || 0} keys · 🎮 {overview.activeActivitiesCount || 0} activities
          </span>
        </div>
      </div>

      {/* Robinhood Chain Vault Status Banner (User Decision A2) */}
      <div className="dao-vault-banner" data-testid="dao-vault-status-banner">
        <div>
          <div className="gov-field-head">
            <strong>Robinhood Chain DAO Treasury Vault</strong>
            <InfoTip title="DAO Treasury Vault & EIP-712 Quorum Spends">
              Spending proposals collect ascending-sorted EIP-712 signatures from DAO members. Once
              the <code>GraffilandLandTreasury</code> contract address is configured on the Worker,
              any member can submit the quorum bundle on-chain with one click. Until then, all
              deposits and approved spends track cleanly in the auditable D1 treasury ledger.
            </InfoTip>
          </div>
          <div className="prim-item-meta">
            {hasVaultContract ? (
              <>
                <span className="dao-vault-pill is-live">● On-Chain Vault Active</span>{' '}
                <span className="mono">{vaultAddress}</span> (Chain #{dao?.treasuryChainId || 46630})
              </>
            ) : (
              <>
                <span className="dao-vault-pill is-awaiting" data-testid="dao-vault-awaiting-badge">
                  ⏳ Awaiting Vault Deploy (Off-Chain Ledger Active)
                </span>{' '}
                Set <code>ROBINHOOD_TREASURY_CONTRACT_ADDRESS</code> to enable 1-click on-chain spends.
              </>
            )}
          </div>
        </div>
        {user && (
          <button
            type="button"
            className="btn btn-xs btn-primary"
            data-testid="dao-toggle-deposit-btn"
            onClick={() => setShowDepositForm((v) => !v)}
          >
            {showDepositForm ? 'Cancel' : '+ Record Deposit'}
          </button>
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
            placeholder="Optional Robinhood Chain deposit tx hash (0x…)"
            value={depositTxHash}
            onChange={(e) => setDepositTxHash(e.target.value)}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy !== ''}>
            {busy === 'deposit' ? 'Recording…' : 'Save Treasury Deposit'}
          </button>
        </form>
      )}

      {/* Member Participation Table */}
      <div className="dao-table-section">
        <div className="prim-form-head">
          <strong>DAO Member Participation ({memberStats.length})</strong>
          {isDao && (
            <span className="prim-chip">
              Presence Rules: Chat {dao.requirePresenceChat ? '📍' : '🌐'} · Proposals{' '}
              {dao.requirePresenceProposals ? '📍' : '🌐'} · Major{' '}
              {dao.requirePresenceMajorDecisions ? (dao.requirePolMajorDecisions ? '📍+📷' : '📍') : '🌐'}
            </span>
          )}
        </div>
        {memberStats.length === 0 ? (
          <div className="prim-muted">
            Activate a Land DAO (`3-of-5`, `5-of-9`, or `6-of-11`) in Land Settings to populate the
            multi-member voting roster table.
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
                          Original Holder (Delegated)
                        </span>
                      )}
                    </td>
                    <td className="mono">{shortAddr(m.walletAddress)}</td>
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
          <strong>Treasury Ledger ({ledger.length} entries)</strong>
        </div>
        {ledger.length === 0 ? (
          <div className="prim-muted">
            No treasury deposits or spend proposals recorded yet for {parcelId}.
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
                    <td className="mono">{shortAddr(row.toAddress || row.fromAddress)}</td>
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
                              className="btn btn-xs btn-primary"
                              disabled={busy !== ''}
                              onClick={() => handleExecuteOnChain(row.proposalId)}
                            >
                              ⚡ Execute On-Chain
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="prim-muted mono">{row.txHash ? shortAddr(row.txHash) : 'Ledger'}</span>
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
