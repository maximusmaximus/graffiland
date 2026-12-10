import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACT_PATH = path.join(__dirname, 'build', 'GraffilandNFT.json');

const NETWORKS = {
  testnet: {
    ...ROBINHOOD_NETWORKS.testnet,
    rpcUrl: process.env.ROBINHOOD_TESTNET_RPC || ROBINHOOD_NETWORKS.testnet.rpcUrl
  },
  mainnet: {
    ...ROBINHOOD_NETWORKS.mainnet,
    rpcUrl: process.env.ROBINHOOD_MAINNET_RPC || ROBINHOOD_NETWORKS.mainnet.rpcUrl
  }
};

async function main() {
  if (!fs.existsSync(ARTIFACT_PATH)) {
    throw new Error('Compiled artifact not found. Run `npm run contract:compile` first.');
  }
  const privateKey = process.env.ROBINHOOD_RELAYER_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error('ROBINHOOD_RELAYER_PRIVATE_KEY is missing from environment variables.');
  }

  const netKey = (process.env.ROBINHOOD_NETWORK || 'testnet').toLowerCase();
  const net = NETWORKS[netKey];
  if (!net) {
    throw new Error(`Unknown ROBINHOOD_NETWORK "${netKey}". Use "testnet" or "mainnet".`);
  }

  const artifact = JSON.parse(fs.readFileSync(ARTIFACT_PATH, 'utf8'));
  const provider = new ethers.JsonRpcProvider(net.rpcUrl, net.chainId);
  const wallet = new ethers.Wallet(privateKey, provider);
  const initialOwner = process.env.ROBINHOOD_INITIAL_OWNER || wallet.address;
  const royaltyReceiver = process.env.ROBINHOOD_ROYALTY_RECEIVER || wallet.address;

  console.log(`Deploying GraffilandNFT to ${net.name} (chainId ${net.chainId})...`);
  console.log(`  Deployer / Relayer: ${wallet.address}`);
  console.log(`  Initial Owner:      ${initialOwner}`);
  console.log(`  Royalty Receiver:   ${royaltyReceiver} (5% / 500 bps default ERC-2981)`);

  const balance = await provider.getBalance(wallet.address);
  console.log(`  Deployer Balance:   ${ethers.formatEther(balance)} ETH`);
  if (balance === 0n) {
    throw new Error('Deployer wallet has 0 ETH on this Robinhood Chain network. Fund it with gas first.');
  }

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const contract = await factory.deploy(initialOwner, wallet.address, royaltyReceiver);
  console.log(`  Tx Hash:            ${contract.deploymentTransaction().hash}`);
  await contract.waitForDeployment();
  const address = await contract.getAddress();

  console.log('');
  console.log('Deployment complete!');
  console.log(`  Contract Address:   ${address}`);
  console.log(`  Explorer:           ${net.explorerUrl}/address/${address}`);
  console.log(`  Tx Explorer:        ${net.explorerUrl}/tx/${contract.deploymentTransaction().hash}`);
  console.log(`  Tip: For all 6 contracts + wiring, use \`node contracts/deploy-all.mjs --execute\`.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
