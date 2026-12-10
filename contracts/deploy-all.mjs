/**
 * Unified, resumable 6-contract deployer for SPRAY.LAND on Robinhood Chain.
 *
 * Deploys in strict dependency order:
 *   1. GraffilandRoyaltyRouter
 *   2. GraffilandNFT (GLAND)
 *   3. GraffilandLandDeed (SLAND)
 *   4. GraffilandSnapshotNFT (SSNAP)
 *   5. GraffilandMarketplace (bound to GraffilandNFT + GraffilandRoyaltyRouter)
 *   6. GraffilandLandTreasury
 *
 * Then wires:
 *   - setRoyaltyRouter(router) on GraffilandNFT, GraffilandLandDeed, GraffilandSnapshotNFT
 *   - setLandDeedNft(landDeed) on GraffilandMarketplace
 *   - Optional EIP-7572 setContractURI(...) via ROBINHOOD_*_CONTRACT_URI env vars
 *   - Optional transferOwnership(ROBINHOOD_MULTISIG_OWNER) once wiring succeeds
 *
 * Usage:
 *   npm run contract:compile
 *   ROBINHOOD_NETWORK=mainnet node contracts/deploy-all.mjs --dry-run
 *   ROBINHOOD_NETWORK=testnet node contracts/deploy-all.mjs --execute
 *   ROBINHOOD_NETWORK=mainnet node contracts/deploy-all.mjs --execute --confirm-mainnet-chain-4663
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';
import { CONTRACT_DEPLOYMENT_ORDER } from '../shared/mainnetSnapshot.mjs';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(__dirname, 'build');
const DEPLOYMENTS_DIR = path.join(ROOT_DIR, 'deployments');

function parseArgs(argv) {
  const args = {
    network: String(process.env.ROBINHOOD_NETWORK || 'testnet').toLowerCase(),
    execute: false,
    confirmMainnet: false,
    out: '',
    mirrorOut: ''
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--network' && argv[i + 1]) args.network = String(argv[++i]).toLowerCase();
    else if (tok === '--execute') args.execute = true;
    else if (tok === '--dry-run') args.execute = false;
    else if (tok === '--confirm-mainnet-chain-4663') args.confirmMainnet = true;
    else if (tok === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (tok === '--mirror-out' && argv[i + 1]) args.mirrorOut = argv[++i];
  }
  return args;
}

function loadArtifact(contractName) {
  const filePath = path.join(BUILD_DIR, `${contractName}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing compiled artifact ${filePath}. Run \`npm run contract:compile\` first.`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const abiSha256 = crypto.createHash('sha256').update(JSON.stringify(raw.abi)).digest('hex');
  return { ...raw, abiSha256 };
}

function saveManifest(filePath, manifest) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function buildConstructorArgs(spec, ctx, deployed) {
  switch (spec.key) {
    case 'royaltyRouter':
      return [ctx.tempOwner, ctx.relayerAddress, ctx.treasuryAddress];
    case 'nft':
    case 'landDeed':
    case 'snapshotNft':
      return [ctx.tempOwner, ctx.relayerAddress, ctx.royaltyReceiver];
    case 'marketplace':
      return [ctx.tempOwner, ctx.relayerAddress, deployed.nft.address, deployed.royaltyRouter.address];
    case 'landTreasury':
      return [ctx.tempOwner, ctx.relayerAddress];
    default:
      throw new Error(`Unsupported contract key: ${spec.key}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseNet = ROBINHOOD_NETWORKS[args.network];
  if (!baseNet) {
    throw new Error(`Unknown network "${args.network}". Use "testnet" or "mainnet".`);
  }
  const rpcUrl =
    args.network === 'mainnet'
      ? process.env.ROBINHOOD_MAINNET_RPC || baseNet.rpcUrl
      : process.env.ROBINHOOD_TESTNET_RPC || baseNet.rpcUrl;
  const manifestPath = args.out
    ? path.resolve(args.out)
    : path.join(DEPLOYMENTS_DIR, `${baseNet.key}-${baseNet.chainId}.json`);

  const existing = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : null;

  const totalDeployGas =
    CONTRACT_DEPLOYMENT_ORDER.reduce((sum, s) => sum + s.deployGasEstimate, 0) + 400_000;

  if (!args.execute) {
    console.log(`[DRY-RUN] SPRAY.LAND 6-Contract Deployment Plan (${baseNet.name}, chainId ${baseNet.chainId})`);
    console.log(`  RPC URL:          ${rpcUrl}`);
    console.log(`  Explorer:         ${baseNet.explorerUrl}`);
    console.log(`  Manifest Path:    ${manifestPath}`);
    console.log(`  Est. Deploy Gas:  ${totalDeployGas.toLocaleString('en-US')} gas units`);
    console.log('');
    for (const spec of CONTRACT_DEPLOYMENT_ORDER) {
      const prior = existing?.contracts?.[spec.key]?.address || '(pending)';
      const artifactExists = fs.existsSync(path.join(BUILD_DIR, `${spec.contractName}.json`));
      console.log(
        `  ${spec.order}. ${spec.contractName}${spec.symbol ? ` (${spec.symbol})` : ''} -> ${prior} [compiled: ${artifactExists ? 'yes' : 'no'}] (${spec.envVar})`
      );
    }
    console.log('');
    console.log('Pass --execute (plus --confirm-mainnet-chain-4663 for mainnet) to deploy.');
    return;
  }

  if (args.network === 'mainnet' && !args.confirmMainnet) {
    throw new Error(
      'Mainnet deploy blocked: re-run with BOTH --execute and --confirm-mainnet-chain-4663 after checking relayer funds & multisig owner.'
    );
  }

  const privateKey = String(process.env.ROBINHOOD_RELAYER_PRIVATE_KEY || '').trim();
  if (!privateKey) {
    throw new Error('ROBINHOOD_RELAYER_PRIVATE_KEY is required in environment (never commit to git).');
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl, baseNet.chainId);
  const liveNet = await provider.getNetwork();
  if (Number(liveNet.chainId) !== Number(baseNet.chainId)) {
    throw new Error(`RPC chainId mismatch: expected ${baseNet.chainId}, got ${liveNet.chainId}.`);
  }

  const deployer = new ethers.Wallet(privateKey, provider);
  const relayerAddress = ethers.getAddress(process.env.ROBINHOOD_RELAYER_ADDRESS || deployer.address);
  const royaltyReceiver = ethers.getAddress(process.env.ROBINHOOD_ROYALTY_RECEIVER || deployer.address);
  const treasuryAddress = ethers.getAddress(process.env.ROBINHOOD_PLATFORM_TREASURY || royaltyReceiver);
  const finalOwner = ethers.getAddress(process.env.ROBINHOOD_MULTISIG_OWNER || deployer.address);
  // Use deployer while applying cross-contract wiring setters, then hand off ownership to finalOwner if distinct.
  const ctx = { tempOwner: deployer.address, relayerAddress, royaltyReceiver, treasuryAddress, finalOwner };

  const balanceWei = await provider.getBalance(deployer.address);
  const feeData = await provider.getFeeData();
  const gasPriceWei = feeData.maxFeePerGas || feeData.gasPrice || ethers.parseUnits('0.1', 'gwei');
  const requiredWei = (BigInt(totalDeployGas) * gasPriceWei * 135n) / 100n;
  console.log(`Deploying to ${baseNet.name} (chainId ${baseNet.chainId})`);
  console.log(`  Deployer:          ${deployer.address}`);
  console.log(`  Relayer:           ${relayerAddress}`);
  console.log(`  Royalty Receiver:  ${royaltyReceiver}`);
  console.log(`  Platform Treasury: ${treasuryAddress}`);
  console.log(`  Final Owner:       ${finalOwner}`);
  console.log(`  Balance:           ${ethers.formatEther(balanceWei)} ETH (est. incl. 1.35x buffer: ${ethers.formatEther(requiredWei)} ETH)`);
  if (balanceWei === 0n) {
    throw new Error('Deployer balance is 0 ETH. Fund deployer wallet before executing.');
  }

  const manifest = {
    schemaVersion: 'sprayland.deployments.v1',
    status: 'deploying',
    network: baseNet.key,
    networkName: baseNet.name,
    chainId: baseNet.chainId,
    explorerUrl: baseNet.explorerUrl,
    deployer: deployer.address,
    relayer: relayerAddress,
    royaltyReceiver,
    platformTreasury: treasuryAddress,
    owner: deployer.address,
    targetFinalOwner: finalOwner,
    updatedAt: new Date().toISOString(),
    contracts: existing?.contracts ? { ...existing.contracts } : {},
    wiring: existing?.wiring ? { ...existing.wiring } : {}
  };

  for (const spec of CONTRACT_DEPLOYMENT_ORDER) {
    const prev = manifest.contracts[spec.key];
    if (prev?.address && ethers.isAddress(prev.address)) {
      const code = await provider.getCode(prev.address);
      if (code && code !== '0x') {
        console.log(`  [SKIP] ${spec.contractName} already deployed at ${prev.address}`);
        continue;
      }
    }
    const artifact = loadArtifact(spec.contractName);
    const ctorArgs = buildConstructorArgs(spec, ctx, manifest.contracts);
    console.log(`  [${spec.order}/6] Deploying ${spec.contractName}...`);
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
    const contract = await factory.deploy(...ctorArgs);
    const tx = contract.deploymentTransaction();
    const receipt = await tx.wait();
    const address = await contract.getAddress();
    manifest.contracts[spec.key] = {
      order: spec.order,
      contractName: spec.contractName,
      symbol: spec.symbol,
      envVar: spec.envVar,
      address,
      deployTxHash: tx.hash,
      deployBlockNumber: receipt?.blockNumber ?? null,
      constructorArgs: ctorArgs,
      abiSha256: artifact.abiSha256,
      verified: false,
      deployedAt: new Date().toISOString()
    };
    manifest.updatedAt = new Date().toISOString();
    saveManifest(manifestPath, manifest);
    console.log(`         -> ${address} (tx ${tx.hash}, block #${receipt?.blockNumber ?? '?'})`);
  }

  // Cross-contract wiring
  const routerAddr = manifest.contracts.royaltyRouter.address;
  const deedAddr = manifest.contracts.landDeed.address;
  for (const key of ['nft', 'landDeed', 'snapshotNft']) {
    const wireKey = `${key}.setRoyaltyRouter`;
    if (manifest.wiring[wireKey]?.router?.toLowerCase() === routerAddr.toLowerCase()) continue;
    const rec = manifest.contracts[key];
    const c = new ethers.Contract(rec.address, ['function setRoyaltyRouter(address) external'], deployer);
    console.log(`  [WIRE] ${rec.contractName}.setRoyaltyRouter(${routerAddr})`);
    const tx = await c.setRoyaltyRouter(routerAddr);
    const receipt = await tx.wait();
    manifest.wiring[wireKey] = { router: routerAddr, txHash: tx.hash, blockNumber: receipt?.blockNumber ?? null };
    saveManifest(manifestPath, manifest);
  }

  if (manifest.wiring['marketplace.setLandDeedNft']?.landDeed?.toLowerCase() !== deedAddr.toLowerCase()) {
    const mkt = new ethers.Contract(
      manifest.contracts.marketplace.address,
      ['function setLandDeedNft(address) external'],
      deployer
    );
    console.log(`  [WIRE] GraffilandMarketplace.setLandDeedNft(${deedAddr})`);
    const tx = await mkt.setLandDeedNft(deedAddr);
    const receipt = await tx.wait();
    manifest.wiring['marketplace.setLandDeedNft'] = {
      landDeed: deedAddr,
      txHash: tx.hash,
      blockNumber: receipt?.blockNumber ?? null
    };
    saveManifest(manifestPath, manifest);
  }

  // Optional EIP-7572 contractURI setup
  const uriMap = {
    nft: process.env.ROBINHOOD_NFT_CONTRACT_URI || '',
    landDeed: process.env.ROBINHOOD_DEED_CONTRACT_URI || '',
    snapshotNft: process.env.ROBINHOOD_SNAPSHOT_CONTRACT_URI || ''
  };
  for (const [key, uri] of Object.entries(uriMap)) {
    const cleanUri = String(uri || '').trim();
    if (!cleanUri) continue;
    const wireKey = `${key}.setContractURI`;
    if (manifest.wiring[wireKey]?.uri === cleanUri) continue;
    const rec = manifest.contracts[key];
    const c = new ethers.Contract(rec.address, ['function setContractURI(string) external'], deployer);
    console.log(`  [URI]  ${rec.contractName}.setContractURI(${cleanUri})`);
    const tx = await c.setContractURI(cleanUri);
    const receipt = await tx.wait();
    manifest.wiring[wireKey] = { uri: cleanUri, txHash: tx.hash, blockNumber: receipt?.blockNumber ?? null };
    saveManifest(manifestPath, manifest);
  }

  // Optional Ownable ownership transfer to multisig / hardware wallet
  if (finalOwner.toLowerCase() !== deployer.address.toLowerCase()) {
    for (const spec of CONTRACT_DEPLOYMENT_ORDER) {
      const rec = manifest.contracts[spec.key];
      const c = new ethers.Contract(
        rec.address,
        ['function owner() view returns (address)', 'function transferOwnership(address) external'],
        deployer
      );
      const currentOwner = await c.owner();
      if (currentOwner.toLowerCase() === finalOwner.toLowerCase()) continue;
      console.log(`  [OWN]  ${rec.contractName}.transferOwnership(${finalOwner})`);
      const tx = await c.transferOwnership(finalOwner);
      const receipt = await tx.wait();
      manifest.wiring[`${spec.key}.transferOwnership`] = {
        newOwner: finalOwner,
        txHash: tx.hash,
        blockNumber: receipt?.blockNumber ?? null
      };
      saveManifest(manifestPath, manifest);
    }
    manifest.owner = finalOwner;
  }

  manifest.status = 'deployed';
  manifest.updatedAt = new Date().toISOString();
  saveManifest(manifestPath, manifest);
  if (args.mirrorOut) {
    saveManifest(path.resolve(args.mirrorOut), manifest);
  }

  console.log('');
  console.log(`All 6 contracts deployed & wired! Manifest saved to ${manifestPath}`);
  console.log('Cloudflare Worker env vars to set after genesis replay:');
  for (const spec of CONTRACT_DEPLOYMENT_ORDER) {
    console.log(`  ${spec.envVar}=${manifest.contracts[spec.key].address}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
