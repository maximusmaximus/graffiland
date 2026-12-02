import React from 'react';
import { CAMERA_SNAPSHOT_POLICY } from '../../../shared/constants.mjs';

/**
 * Shared explanation body used inside the "i" InfoTip on BOTH:
 *  - Top-left of the full-bleed Snapshot Popup Viewer
 *  - The Profile Snapshot Scrub Bar header
 */
export default function SnapshotInfoTipContent({ snapshot = null, snapshotStatus = null }) {
  const maxMints = Number(
    snapshotStatus?.maxAutoMints || CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount
  );
  const usedMints = Math.max(0, Number(snapshotStatus?.autoMintCount || 0));
  const remainingMints = Math.max(0, maxMints - usedMints);
  const collectionName =
    snapshot?.nft?.collectionName ||
    snapshotStatus?.collectionName ||
    CAMERA_SNAPSHOT_POLICY.collectionName;
  const collectionSymbol =
    snapshot?.nft?.collectionSymbol ||
    snapshotStatus?.collectionSymbol ||
    CAMERA_SNAPSHOT_POLICY.collectionSymbol;
  const royaltySplit =
    snapshot?.nft?.royaltySplit ||
    snapshotStatus?.royaltySplit ||
    CAMERA_SNAPSHOT_POLICY.royaltySplitLabel;

  return (
    <div className="snapshot-infotip-body" data-testid="snapshot-infotip-body">
      <p>
        <strong>Auto-Capture (2s Hold):</strong> In Camera Snapshot Mode, hold your phone still for{' '}
        <strong>2 seconds</strong> facing a Land or 3D Model to take a clean photo with no labels or
        HUD overlays.
      </p>
      <p>
        <strong>Auto-Minted NFTs ({usedMints}/{maxMints} used):</strong> Up to{' '}
        <strong>{maxMints} screenshots per account</strong> are automatically minted into the
        separate <strong>{collectionName}</strong> (<code>{collectionSymbol}</code>) collection on a
        public ledger (IPFS &amp; Robinhood Chain) with simple metadata (Land name, Model name,{' '}
        <code>@username</code>, and capture info).{' '}
        {remainingMints > 0
          ? `${remainingMints} free auto-mint${remainingMints === 1 ? '' : 's'} remaining.`
          : 'All 10 auto-mints used — additional snapshots still save to your profile.'}
      </p>
      <p>
        <strong>Royalties &amp; Privacy:</strong> Same fee split as other SPRAY.LAND collections (
        {royaltySplit}). Opting in makes snapshots eligible for public display and permanent ledger
        recording.
      </p>
      {snapshot && (
        <div className="snapshot-infotip-meta" data-testid="snapshot-infotip-meta">
          <div>
            <strong>Land:</strong> {snapshot.landName || 'Land'}
          </div>
          {snapshot.modelName && (
            <div>
              <strong>Model:</strong> {snapshot.modelName}
            </div>
          )}
          {snapshot.username && (
            <div>
              <strong>Creator:</strong> @{String(snapshot.username).replace(/^@+/, '')}
            </div>
          )}
          <div>
            <strong>NFT Status:</strong>{' '}
            {snapshot.nft?.autoMinted && snapshot.nft?.tokenId
              ? `${collectionSymbol} #${snapshot.nft.tokenId} (Auto-Minted)`
              : 'Saved to Profile'}
          </div>
        </div>
      )}
    </div>
  );
}
