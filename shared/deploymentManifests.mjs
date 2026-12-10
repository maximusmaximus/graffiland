/**
 * Bundler- and runtime-safe mirror of `deployments/testnet-46630.json` and `deployments/mainnet-4663.json`.
 * Runtime Cloudflare Worker / Express env bindings override any empty address automatically.
 */
export const TESTNET_DEPLOYMENT_MANIFEST = {
  schemaVersion: 'sprayland.deployments.v1',
  status: 'active',
  network: 'testnet',
  networkName: 'Robinhood Chain Testnet',
  chainId: 46630,
  explorerUrl: 'https://explorer.testnet.chain.robinhood.com',
  contracts: {
    royaltyRouter: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    nft: {
      address: '0x6af29001302db349271dEE90890EdB60268Cf231',
      deployTxHash: '',
      deployBlockNumber: null,
      verified: false
    },
    landDeed: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    snapshotNft: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    marketplace: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    landTreasury: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false }
  }
};

export const MAINNET_DEPLOYMENT_MANIFEST = {
  schemaVersion: 'sprayland.deployments.v1',
  status: 'pending',
  network: 'mainnet',
  networkName: 'Robinhood Chain',
  chainId: 4663,
  explorerUrl: 'https://robinhoodchain.blockscout.com',
  snapshotRepoUrl: 'https://github.com/maximusmaximus/sprayland-snapshot',
  snapshotTag: 'v0.1.0-testnet-preview',
  previewManifestSha256: 'ead3d3f04754810c2cf27b656b17a91be80efa898141d09b725ed2f49b93b38f',
  previewMerkleRoot: '0x7232fcbcb98301e2d581dac438d711d1f334eec336959594f94820b9112b1b26',
  previewAnchorBlockNumber: 163164978,
  genesisBlockNumber: null,
  genesisAt: '',
  owner: '',
  relayer: '',
  royaltyReceiver: '',
  contracts: {
    royaltyRouter: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    nft: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    landDeed: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    snapshotNft: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    marketplace: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false },
    landTreasury: { address: '', deployTxHash: '', deployBlockNumber: null, verified: false }
  }
};
