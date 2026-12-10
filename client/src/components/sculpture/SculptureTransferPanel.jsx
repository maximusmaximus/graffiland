import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../utils/api.js';
import { validateTransferDestination } from '../../utils/transferValidation.js';
import EthAddressBadge from '../EthAddressBadge.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Dedicated "Transfer" panel placed separately below Metadata.
 * Features:
 * - Real-time EVM & Robinhood Chain destination address validation (format, length, EIP-55 checksum, zero/self guard).
 * - Explicit "Are you sure you want to..." confirmation step with address verification checkbox before sending.
 * - Clear persistent "Sent!" confirmation banner with recipient, tx hash, and explorer link after sending.
 * - Built-in Marketplace listing & Provenance history.
 */
export default function SculptureTransferPanel({
  sculpture,
  user = null,
  ownerAddr = '',
  isEmbeddedOwner = false,
  isPropertyOwner = false,
  transfers = [],
  explorerBaseUrl = '',
  busyAction = '',
  onExecuteEmbeddedTransfer = null,
  onExecuteExternalTransfer = null,
  transferError = '',
  lastSentTransfer = null,
  forceOpenTick = 0
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [toAddress, setToAddress] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [localError, setLocalError] = useState('');
  const [listingPrice, setListingPrice] = useState('0.05');
  const [listingBusy, setListingBusy] = useState(false);
  const [listingNotice, setListingNotice] = useState('');
  const [listingError, setListingError] = useState('');

  useEffect(() => {
    if (forceOpenTick > 0 || lastSentTransfer || transferError) {
      setPanelOpen(true);
    }
  }, [forceOpenTick, lastSentTransfer, transferError]);

  const chainName = sculpture?.chain?.chainName || 'Robinhood Chain';
  const chainId = sculpture?.chain?.chainId || null;
  const tokenId = sculpture?.chain?.tokenId;

  const validation = useMemo(
    () =>
      validateTransferDestination({
        toAddress,
        ownerAddress: ownerAddr,
        chainName,
        chainId
      }),
    [chainId, chainName, ownerAddr, toAddress]
  );

  const isTransferBusy = busyAction === 'transfer-embedded' || busyAction === 'transfer-external';

  const handleRequestConfirm = (e) => {
    e?.preventDefault?.();
    setLocalError('');
    if (!validation.valid) {
      setLocalError(validation.error || `Enter a valid ${chainName} 0x address.`);
      return;
    }
    setConfirmChecked(false);
    setConfirmOpen(true);
  };

  const handleConfirmSend = async () => {
    if (!validation.valid || !confirmChecked || isTransferBusy) return;
    setLocalError('');
    const dest = validation.normalizedAddress;
    const ok = isEmbeddedOwner
      ? await onExecuteEmbeddedTransfer?.(dest)
      : await onExecuteExternalTransfer?.(dest);
    if (ok) {
      setToAddress('');
      setConfirmOpen(false);
      setConfirmChecked(false);
    }
  };

  const sentTxHref =
    lastSentTransfer?.txHash && explorerBaseUrl && !sculpture?.chain?.simulated
      ? `${String(explorerBaseUrl).replace(/\/+$/, '')}/tx/${lastSentTransfer.txHash}`
      : '';

  return (
    <section
      className="card sculpture-panel sculpture-transfer-panel"
      data-testid="sculpture-transfer-panel"
      data-transfer-open={panelOpen ? 'true' : 'false'}
      aria-label="Transfer"
    >
      <div
        className="sculpture-panel-header is-clickable"
        onClick={() => setPanelOpen((v) => !v)}
      >
        <div className="sculpture-panel-heading">
          <XeroIcon emoji="📤" size={17} />
          <span>Transfer</span>
          <span className="badge mono" style={{ fontSize: 10 }}>
            {chainName}
            {chainId ? ` · #${chainId}` : ''}
          </span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {tokenId != null && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              Token #{tokenId}
            </span>
          )}
          <button
            type="button"
            className="btn btn-xs"
            data-testid="transfer-panel-toggle"
            aria-expanded={panelOpen}
            onClick={(e) => {
              e.stopPropagation();
              setPanelOpen((v) => !v);
            }}
          >
            {panelOpen ? '▾ Hide' : '▸ Show'}
          </button>
        </div>
      </div>

      {panelOpen && (
      <div className="sculpture-panel-body">

      {/* Persistent "Sent!" Confirmation Banner */}
      {lastSentTransfer && (
        <div
          className="sculpture-transfer-sent-banner"
          data-testid="transfer-sent-banner"
          role="status"
        >
          <div className="sculpture-transfer-sent-title">
            ✅ Sent! NFT #{lastSentTransfer.tokenId ?? tokenId} has been transferred
          </div>
          <div className="sculpture-transfer-sent-meta mono">
            <span>To: </span>
            <EthAddressBadge
              address={lastSentTransfer.toAddress}
              chainId={sculpture?.chain?.chainId}
              testId="transfer-sent-recipient"
            />
          </div>
          {lastSentTransfer.txHash && (
            <div className="sculpture-transfer-sent-meta mono">
              <span>Tx: </span>
              <EthAddressBadge
                address={lastSentTransfer.txHash}
                kind="tx"
                chainId={sculpture?.chain?.chainId}
                simulated={Boolean(sculpture?.chain?.simulated)}
                href={sentTxHref || undefined}
                testId="transfer-sent-tx"
                copyTestId="transfer-sent-tx-copy-btn"
              />
            </div>
          )}
        </div>
      )}

      {user ? (
        <div className="sculpture-transfer-body">
          <form onSubmit={handleRequestConfirm} noValidate className="sculpture-transfer-form">
            <label className="sculpture-transfer-label" htmlFor="sculpture-transfer-dest-input">
              Destination wallet address ({chainName})
            </label>
            <div className="sculpture-transfer-input-row">
              <input
                id="sculpture-transfer-dest-input"
                className={`input mono ${
                  !validation.empty ? (validation.valid ? 'is-valid-addr' : 'is-invalid-addr') : ''
                }`.trim()}
                data-testid="transfer-destination-input"
                style={{ flex: '1 1 240px', fontSize: 12 }}
                placeholder="0x... (Robinhood Wallet, MetaMask, hardware wallet)"
                value={toAddress}
                disabled={isTransferBusy}
                onChange={(e) => {
                  setToAddress(e.target.value);
                  setLocalError('');
                  if (confirmOpen) {
                    setConfirmOpen(false);
                    setConfirmChecked(false);
                  }
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="transfer-initiate-btn"
                disabled={busyAction !== '' || !validation.valid}
              >
                <XeroIcon emoji={isEmbeddedOwner ? '📤' : '🦊'} size={14} />{' '}
                {isEmbeddedOwner ? 'Transfer NFT' : 'Sign & Transfer'}
              </button>
            </div>
          </form>

          {/* Live Chain & Address Validation Feedback */}
          {!validation.empty && validation.error && (
            <div
              className="sculpture-transfer-validation is-error"
              data-testid="transfer-validation-error"
              role="alert"
            >
              ⚠️ {validation.error}
            </div>
          )}
          {validation.valid && (
            <div
              className="sculpture-transfer-validation is-valid mono"
              data-testid="transfer-validation-ok"
            >
              ✓ Valid {validation.chainLabel} address (
              <EthAddressBadge
                address={validation.normalizedAddress}
                chainId={sculpture?.chain?.chainId}
                testId="transfer-validated-address"
                copyTestId="transfer-validated-address-copy-btn"
              />
              )
            </div>
          )}
          {validation.warning && (
            <div
              className="sculpture-transfer-validation is-warning"
              data-testid="transfer-validation-warning"
              role="alert"
            >
              ⚠️ {validation.warning}
            </div>
          )}

          {/* Two-Step "Are you sure you want to..." Confirmation Check */}
          {confirmOpen && validation.valid && (
            <div
              className="sculpture-transfer-confirm-box"
              data-testid="transfer-confirm-box"
              role="alertdialog"
              aria-label="Confirm NFT transfer"
            >
              <div className="sculpture-transfer-confirm-title">
                ⚠️ Are you sure you want to transfer &ldquo;{sculpture.title || 'this NFT'}&rdquo;
                {tokenId != null ? ` (Token #${tokenId})` : ''}?
              </div>
              <div className="sculpture-transfer-confirm-details mono">
                <div>
                  <strong>Network:</strong> {validation.chainLabel}
                </div>
                {ownerAddr && (
                  <div>
                    <strong>From:</strong> {ownerAddr}
                  </div>
                )}
                <div>
                  <strong>To:</strong> {validation.normalizedAddress}
                </div>
              </div>
              <p className="sculpture-transfer-confirm-warn">
                Blockchain transfers cannot be reversed. Make sure the recipient address supports{' '}
                <strong>{chainName}</strong> ERC-721 tokens before sending.
              </p>
              <label className="sculpture-transfer-confirm-check">
                <input
                  type="checkbox"
                  data-testid="transfer-confirm-checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                />
                <span>
                  I verified this recipient address is correct for {chainName}.
                </span>
              </label>
              <div className="sculpture-transfer-confirm-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="transfer-confirm-send-btn"
                  disabled={!confirmChecked || isTransferBusy}
                  onClick={handleConfirmSend}
                >
                  {isTransferBusy ? (
                    <SprayCanPendingLoader size={14} label="Sending…" testId="transfer-send-spray-loader" />
                  ) : (
                    '✅ Yes, Send Now'
                  )}
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="transfer-confirm-cancel-btn"
                  disabled={isTransferBusy}
                  onClick={() => {
                    setConfirmOpen(false);
                    setConfirmChecked(false);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {(localError || transferError) && (
            <div
              className="mono"
              data-testid="transfer-error-msg"
              role="alert"
              style={{ marginTop: 8, fontSize: 12, color: 'var(--danger, #ff5e7e)' }}
            >
              {localError || transferError}
            </div>
          )}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Sign in with Google or connect the owning wallet to transfer ERC-721 custody on {chainName}.
        </div>
      )}

      {isPropertyOwner && user && (
        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px solid rgba(255,255,255,0.08)'
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 4 }}>
            <XeroIcon emoji="🛒" size={14} /> List on Built-In Marketplace (5% · 3% · 2% Split)
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
            5% Platform · 3% Land Steward · 2% Human Contributors Pool · 90% To Seller
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input mono"
              type="number"
              min="0.0001"
              step="0.01"
              value={listingPrice}
              onChange={(e) => setListingPrice(e.target.value)}
              style={{ width: 120, fontSize: 12 }}
              aria-label="Listing price in ETH"
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={listingBusy}
              onClick={async () => {
                setListingBusy(true);
                setListingNotice('');
                setListingError('');
                try {
                  const res = await api.createMarketplaceListing({
                    sculptureId: sculpture.id,
                    priceEth: Number(listingPrice)
                  });
                  setListingNotice(
                    `Listed for ${res.listing.priceEth} ETH! (${res.listing.splits?.summary || '5% / 3% / 2% / 90%'})`
                  );
                } catch (err) {
                  setListingError(err.message || 'Listing failed');
                } finally {
                  setListingBusy(false);
                }
              }}
            >
              {listingBusy ? (
                <SprayCanPendingLoader size={14} label="Listing…" testId="transfer-list-spray-loader" />
              ) : (
                'List for Sale (ETH)'
              )}
            </button>
          </div>
          {listingNotice && (
            <div className="mono" style={{ marginTop: 6, fontSize: 11.5, color: 'var(--accent)' }}>
              {listingNotice}
            </div>
          )}
          {listingError && (
            <div className="mono" style={{ marginTop: 6, fontSize: 11.5, color: 'var(--danger, #ff5e7e)' }}>
              {listingError}
            </div>
          )}
        </div>
      )}

      {transfers.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
            Provenance &amp; Transfer History ({transfers.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {transfers.slice(0, 5).map((t) => (
              <div
                key={t.id}
                className="mono"
                style={{
                  fontSize: 11,
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: 'rgba(255,255,255,0.04)',
                  wordBreak: 'break-all'
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <EthAddressBadge address={t.fromAddress} chainId={t.chainId || sculpture?.chain?.chainId} />
                  <span>→</span>
                  <EthAddressBadge address={t.toAddress} chainId={t.chainId || sculpture?.chain?.chainId} />
                  <span>· {t.method} ·</span>
                  <EthAddressBadge
                    address={t.txHash}
                    kind="tx"
                    chainId={t.chainId || sculpture?.chain?.chainId}
                    simulated={Boolean(sculpture?.chain?.simulated)}
                  />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
      )}
    </section>
  );
}
