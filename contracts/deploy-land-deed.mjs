import 'dotenv/config';
import { ethers } from 'ethers';
import { compileAllContracts } from './compile.mjs';

const NETWORKS = {
  testnet: {
    name: 'Robinhood Chain Testnet',
    chainId: 46630,
    rpcUrl: process.env.ROBINHOOD_TESTNET_RPC || 'https://rpc.testnet.chain.robinhood.com',
    explorer: 'https://explorer.testnet.chain.robinhood.com'
  },
  mainnet: {
    name: 'Robinhood Chain Mainnet',
    chainId: 4663,
    rpcUrl: process.env.ROBINHOOD_MAINNET_RPC || 'https://rpc.mainnet.chain.robinhood.com',
    explorer: 'https://robinhoodchain.blockscout.com'
  }
};

async function main() {
  const target = (process.env.ROBINHOOD_NETWORK || 'testnet').toLowerCase();
  const net = NETWORKS[target];
  if (!net) throw new Error(`Unknown ROBINHOOD_NETWORK: ${target}`);

  const privateKey = process.env.ROBINHOOD_RELAYER_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error('Missing ROBINHOOD_RELAYER_PRIVATE_KEY in environment / .env');
  }

  const artifacts = compileAllContracts();
  const artifact = artifacts.GraffilandLandDeed;
  if (!artifact?.abi || !artifact?.bytecode) {
    throw new Error('Failed to compile GraffilandLandDeed artifact');
  }

  const provider = new ethers.JsonRpcProvider(net.rpcUrl, net.chainId);
  const wallet = new ethers.Wallet(privateKey, provider);
  const initialOwner = process.env.ROBINHOOD_DEED_OWNER_ADDRESS || wallet.address;
  const initialRelayer = process.env.ROBINHOOD_DEED_RELAYER_ADDRESS || wallet.address;
  const royaltyReceiver = process.env.ROBINHOOD_ROYALTY_RECEIVER || wallet.address;
  const contractUri =
    process.env.ROBINHOOD_LAND_DEED_CONTRACT_URI ||
    'https://api.spray.land/api/contract/land-deeds.json';

  console.log(`Deploying GraffilandLandDeed to ${net.name} (${net.chainId}) from ${wallet.address}...`);
  console.log(`Owner: ${initialOwner} | Relayer: ${initialRelayer} | Royalty Receiver: ${royaltyReceiver}`);

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const contract = await factory.deploy(initialOwner, initialRelayer, royaltyReceiver);
  console.log(`Tx submitted: ${contract.deploymentTransaction().hash}`);
  await contract.waitForDeployment();
  const address = await contract.getAddress();

  if (contractUri && initialOwner.toLowerCase() === wallet.address.toLowerCase()) {
    const uriTx = await contract.setContractURI(contractUri);
    await uriTx.wait();
    console.log(`Set EIP-7572 contractURI -> ${contractUri}`);
  }

  const royaltyRouter = process.env.ROBINHOOD_ROYALTY_ROUTER_ADDRESS || '';
  if (
    royaltyRouter &&
    ethers.isAddress(royaltyRouter) &&
    initialOwner.toLowerCase() === wallet.address.toLowerCase()
  ) {
    const routerTx = await contract.setRoyaltyRouter(royaltyRouter);
    await routerTx.wait();
    console.log(`Linked GraffilandRoyaltyRouter -> ${royaltyRouter}`);
  }

  console.log(`\nGraffilandLandDeed deployed at: ${address}`);
  console.log(`Explorer: ${net.explorer}/address/${address}`);
  console.log(`\nNext step (Cloudflare Worker):`);
  console.log(`  npx wrangler secret put ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS --config worker/wrangler.toml`);
  console.log(`  (value: ${address})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
