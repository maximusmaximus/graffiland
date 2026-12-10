import React, { useEffect, useState } from 'react';
import { buildSafePublicSculptureMetadata } from '../../../../shared/sculpture.mjs';
import { resolveApiUrl } from '../../utils/api.js';
import { copyToClipboard } from '../../utils/clipboard.js';
import EthAddressBadge from '../EthAddressBadge.jsx';
import InfoTip from '../InfoTip.jsx';
import SculptureRevisionsPanel from '../SculptureRevisionsPanel.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * "Metadata" panel (formerly "IPFS, 3D GLB & Robinhood Chain NFT")
 * with "Proof of Location" (formerly "Camera + GPS Proof of Location") nested cleanly inside it.
 * Transfer controls are intentionally extracted into their own separate panel below.
 */
export default function SculptureMetadataPanel({
  sculpture,
  ownerAddr = '',
  elevation = {},
  sensors = {},
  parcelFrozen = false,
  config = null,
  isPropertyOwner = false,
  isMobile = false,
  glbUrl = '',
  tokenMetaUrl = '',
  explorerContractUrl = '',
  explorerTxUrl = '',
  explorerTokenUrl = '',
  busyAction = '',
  onAddToWallet = null,
  onSyncOwner = null,
  onRolledBack = null,
  nftNotice = '',
  nftError = '',
  forceOpenTick = 0
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [showAllMetadata, setShowAllMetadata] = useState(false);
  const [metadataCopied, setMetadataCopied] = useState(false);

  useEffect(() => {
    if (forceOpenTick > 0) setPanelOpen(true);
  }, [forceOpenTick]);
  const hasIpfsDetails = Boolean(
    sculpture.ipfs?.metadataUri ||
      sculpture.ipfs?.gatewayUrl ||
      sculpture.ipfs?.modelUri ||
      sculpture.ipfs?.imageUri
  );

  return (
    <section
      className="card sculpture-panel sculpture-metadata-panel"
      data-testid="sculpture-metadata-panel"
      data-metadata-open={panelOpen ? 'true' : 'false'}
      aria-label="Metadata"
    >
      <div
        className="sculpture-panel-header is-clickable"
        onClick={() => setPanelOpen((v) => !v)}
      >
        <div className="sculpture-panel-heading">
          <XeroIcon emoji="💎" size={17} />
          <span>Metadata</span>
          {sculpture.chain?.tokenId != null && (
            <span className="badge mono" style={{ fontSize: 10 }}>
              #{sculpture.chain.tokenId}
            </span>
          )}
          {!isMobile && hasIpfsDetails && (
            <InfoTip title="IPFS Storage" mode="popover">
              <div
                style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                data-testid="desktop-object-ipfs-details"
              >
                {sculpture.ipfs?.metadataUri && (
                  <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                    <strong>Metadata:</strong>{' '}
                    {sculpture.ipfs?.gatewayUrl ? (
                      <a
                        href={resolveApiUrl(sculpture.ipfs.gatewayUrl)}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--accent)' }}
                      >
                        {sculpture.ipfs.metadataUri}
                      </a>
                    ) : (
                      sculpture.ipfs.metadataUri
                    )}
                  </div>
                )}
                {sculpture.ipfs?.modelUri && (
                  <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                    <strong>3D Asset:</strong> {sculpture.ipfs.modelUri}
                  </div>
                )}
                {sculpture.ipfs?.imageUri && (
                  <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                    <strong>Preview:</strong> {sculpture.ipfs.imageUri}
                  </div>
                )}
              </div>
            </InfoTip>
          )}
        </div>
        <button
          type="button"
          className="btn btn-xs"
          data-testid="metadata-panel-toggle"
          aria-expanded={panelOpen}
          onClick={(e) => {
            e.stopPropagation();
            setPanelOpen((v) => !v);
          }}
        >
          {panelOpen ? '▾ Hide' : '▸ Show'}
        </button>
      </div>

      {panelOpen && (
        <div className="sculpture-panel-body">
          <table className="kv-table">
            <tbody>
              <tr>
                <th>Network</th>
                <td className="mono">
                  {sculpture.chain?.chainName} (Chain ID {sculpture.chain?.chainId})
                </td>
              </tr>
              <tr>
                <th>Current Owner</th>
                <td className="mono">
                  <EthAddressBadge
                    address={ownerAddr}
                    chainId={sculpture.chain?.chainId}
                    testId="sculpture-owner-wallet"
                    copyTestId="sculpture-owner-wallet-copy-btn"
                  />
                </td>
              </tr>
              <tr>
                <th>Token ID / Contract</th>
                <td className="mono">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>#{sculpture.chain?.tokenId} ·</span>
                    <EthAddressBadge
                      address={sculpture.chain?.contractAddress}
                      chainId={sculpture.chain?.chainId}
                      simulated={Boolean(sculpture.chain?.simulated)}
                      href={explorerContractUrl || undefined}
                      testId="sculpture-contract-address"
                      copyTestId="sculpture-contract-copy-btn"
                    />
                  </span>
                </td>
              </tr>
              <tr>
                <th>Resale Royalty</th>
                <td className="mono">
                  {sculpture.chain?.royaltyPercent}% ({sculpture.chain?.royaltyBps} bps ERC-2981)
                </td>
              </tr>
              <tr>
                <th>Version &amp; ERC-4906</th>
                <td className="mono">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>Rev v{sculpture.currentRev || 1}</span>
                    {sculpture.lastErc4906TxHash ? (
                      <>
                        <span>· ERC-4906</span>
                        <EthAddressBadge
                          address={sculpture.lastErc4906TxHash}
                          kind="tx"
                          chainId={sculpture.chain?.chainId}
                          simulated={Boolean(sculpture.chain?.simulated)}
                          testId="sculpture-erc4906-tx"
                          copyTestId="sculpture-erc4906-tx-copy-btn"
                        />
                      </>
                    ) : null}
                  </span>
                </td>
              </tr>
              <tr>
                <th>Tx Hash</th>
                <td className="mono">
                  {sculpture.chain?.txHash ? (
                    <EthAddressBadge
                      address={sculpture.chain.txHash}
                      kind="tx"
                      chainId={sculpture.chain?.chainId}
                      simulated={Boolean(sculpture.chain?.simulated)}
                      href={explorerTxUrl || undefined}
                      testId="sculpture-tx-hash"
                      copyTestId="sculpture-tx-hash-copy-btn"
                    />
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
              {sculpture.chain?.testnetTxHash && (
                <tr>
                  <th>Testnet Genesis</th>
                  <td className="mono">
                    <EthAddressBadge
                      address={sculpture.chain.testnetTxHash}
                      kind="tx"
                      chainId={sculpture.chain.testnetChainId || 46630}
                      prefixLabel={
                        sculpture.chain.testnetTokenId != null
                          ? `#${sculpture.chain.testnetTokenId} · `
                          : ''
                      }
                      testId="sculpture-testnet-tx-hash"
                      copyTestId="sculpture-testnet-tx-copy-btn"
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <SculptureRevisionsPanel
            sculptureId={sculpture.id}
            currentRev={sculpture.currentRev || 1}
            lastErc4906TxHash={sculpture.lastErc4906TxHash || ''}
            explorerUrl={config?.chain?.network?.explorerUrl || ''}
            canRollback={isPropertyOwner}
            isMobile={isMobile}
            onRolledBack={onRolledBack}
          />

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-sm"
              aria-expanded={showAllMetadata}
              onClick={() => setShowAllMetadata((v) => !v)}
            >
              <XeroIcon emoji="🧾" size={14} />{' '}
              {showAllMetadata ? 'Hide All Metadata' : 'View All Metadata'}
            </button>
            <a
              className="btn btn-sm"
              href={glbUrl}
              download={`graffiland-${sculpture.id}.glb`}
              target="_blank"
              rel="noreferrer"
            >
              <XeroIcon emoji="📦" size={14} /> Export 3D .GLB
            </a>
            <a className="btn btn-sm" href={tokenMetaUrl} target="_blank" rel="noreferrer">
              <XeroIcon emoji="🏷️" size={14} /> ERC-721 JSON
            </a>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyAction !== ''}
              onClick={onAddToWallet}
            >
              <XeroIcon emoji="🦊" size={14} /> Add to Wallet
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyAction !== ''}
              onClick={onSyncOwner}
            >
              <XeroIcon emoji="🔄" size={14} /> Sync Owner
            </button>
            {explorerTxUrl && (
              <a className="btn btn-sm btn-primary" href={explorerTxUrl} target="_blank" rel="noreferrer">
                <XeroIcon emoji="⛓️" size={14} /> View Tx On Chain
              </a>
            )}
            {explorerTokenUrl && (
              <a className="btn btn-sm" href={explorerTokenUrl} target="_blank" rel="noreferrer">
                <XeroIcon emoji="🌐" size={14} /> Blockscout Token
              </a>
            )}
          </div>

          {nftNotice && (
            <div className="mono" style={{ marginTop: 8, fontSize: 12, color: 'var(--accent)' }}>
              {nftNotice}
            </div>
          )}
          {nftError && (
            <div className="mono" style={{ marginTop: 8, fontSize: 12, color: 'var(--danger, #ff5e7e)' }}>
              {nftError}
            </div>
          )}

          {showAllMetadata &&
            (() => {
              const safePublicMeta = buildSafePublicSculptureMetadata(sculpture, {
                ownerAddress: ownerAddr,
                elevation,
                parcelFrozen
              });
              return (
                <div className="sculpture-raw-meta-wrap" data-testid="sculpture-all-metadata">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 6
                    }}
                  >
                    <strong style={{ fontSize: 12, color: 'var(--accent)' }}>
                      Complete Artwork Metadata (JSON)
                    </strong>
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="sculpture-copy-metadata-btn"
                      onClick={async () => {
                        const ok = await copyToClipboard(JSON.stringify(safePublicMeta, null, 2));
                        setMetadataCopied(ok);
                      }}
                    >
                      {metadataCopied ? '✅ Copied JSON' : '📋 Copy Metadata JSON'}
                    </button>
                  </div>
                  <pre className="desktop-prompt-preview mono" style={{ maxHeight: 220 }}>
                    {JSON.stringify(safePublicMeta, null, 2)}
                  </pre>
                </div>
              );
            })()}

          {/* Nested Proof of Location Subsection (formerly standalone "Camera + GPS Proof of Location") */}
          <div
            className="sculpture-metadata-subsection"
            data-testid="metadata-proof-of-location"
          >
            <div className="sculpture-metadata-subhead">
              <XeroIcon emoji="📷" size={16} />
              <span>Proof of Location</span>
              {sculpture.polScore != null && (
                <span className="badge gold mono" style={{ fontSize: 10 }}>
                  {sculpture.polScore}/100
                </span>
              )}
            </div>
            <table className="kv-table">
              <tbody>
                <tr>
                  <th>Camera-Gyro Flow</th>
                  <td className="mono">
                    {Math.round((sensors.opticalFlowCorrelation || 0) * 100)}% match
                  </td>
                </tr>
                <tr>
                  <th>Horizon Luminance</th>
                  <td className="mono">{sensors.horizonLuminance ?? '—'} / 255</td>
                </tr>
                <tr>
                  <th>Visual dHash</th>
                  <td className="mono">{sensors.visualDHash || '—'}</td>
                </tr>
                <tr>
                  <th>Ambient Palette</th>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {(sensors.ambientPalette || []).map((c, idx) => (
                        <span
                          key={idx}
                          title={c}
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 4,
                            background: c,
                            border: '1px solid rgba(255,255,255,0.25)'
                          }}
                        />
                      ))}
                    </div>
                  </td>
                </tr>
                <tr>
                  <th>Sensors</th>
                  <td className="mono">
                    {sensors.cameraFrames || 0} cam · {sensors.gyroSamples || 0} gyro ·{' '}
                    {sensors.gpsSampleCount || 1} gps
                  </td>
                </tr>
                <tr>
                  <th>Proof Hash</th>
                  <td className="mono" style={{ wordBreak: 'break-all', fontSize: 10 }}>
                    {sculpture.proofHash || '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
