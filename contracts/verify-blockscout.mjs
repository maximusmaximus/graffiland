/**
 * Verifies deployed SPRAY.LAND contracts on Blockscout (Robinhood Chain Testnet 46630 or Mainnet 4663)
 * using the manifest produced by `contracts/deploy-all.mjs`.
 *
 * Usage:
 *   node contracts/verify-blockscout.mjs --network mainnet
 *   node contracts/verify-blockscout.mjs --network testnet --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';
import { CONTRACT_DEPLOYMENT_ORDER } from '../shared/mainnetSnapshot.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { network: 'testnet', manifest: '', compilerVersion: '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--network' && argv[i + 1]) args.network = String(argv[++i]).toLowerCase();
    else if (tok === '--manifest' && argv[i + 1]) args.manifest = argv[++i];
    else if (tok === '--compiler-version' && argv[i + 1]) args.compilerVersion = argv[++i];
    else if (tok === '--dry-run') args.dryRun = true;
  }
  return args;
}

function collectSources(entryFile, seen = {}) {
  const abs = path.resolve(entryFile);
  if (seen[abs]) return seen;
  const content = fs.readFileSync(abs, 'utf8');
  const rel = path.relative(ROOT_DIR, abs).replace(/\\/g, '/');
  seen[abs] = { key: rel, content };
  const importRe = /^\s*import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"];/gm;
  let m;
  while ((m = importRe.exec(content))) {
    const target = m[1];
    const resolved = target.startsWith('.')
      ? path.resolve(path.dirname(abs), target)
      : path.join(ROOT_DIR, 'node_modules', target);
    if (fs.existsSync(resolved)) {
      collectSources(resolved, seen);
    }
  }
  return seen;
}

function encodeCtorArgs(abi, args) {
  const ctor = (abi || []).find((item) => item.type === 'constructor');
  if (!ctor || !ctor.inputs?.length) return '';
  const iface = new ethers.Interface(abi);
  return iface.encodeDeploy(args || []).replace(/^0x/, '');
}

async function detectSolcVersion() {
  const solcMod = await import('solc');
  const solc = solcMod.default || solcMod;
  const raw = String(solc.version());
  return raw.startsWith('v') ? raw : `v${raw.replace(/\.Emscripten\.clang$/i, '')}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const net = ROBINHOOD_NETWORKS[args.network];
  if (!net) throw new Error(`Unknown network "${args.network}". Use testnet or mainnet.`);

  const manifestPath = args.manifest
    ? path.resolve(args.manifest)
    : path.join(ROOT_DIR, 'deployments', `${net.key}-${net.chainId}.json`);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Deployment manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const compilerVersion = args.compilerVersion || (await detectSolcVersion());
  const explorerBase = net.explorerUrl.replace(/\/+$/, '');

  for (const spec of CONTRACT_DEPLOYMENT_ORDER) {
    const rec = manifest.contracts?.[spec.key];
    if (!rec?.address || !ethers.isAddress(rec.address)) {
      console.log(`[SKIP] ${spec.contractName} — no deployed address in manifest`);
      continue;
    }
    const solPath = path.join(__dirname, `${spec.contractName}.sol`);
    const artifactPath = path.join(__dirname, 'build', `${spec.contractName}.json`);
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
    const collected = collectSources(solPath);
    const sources = {};
    for (const item of Object.values(collected)) {
      sources[item.key] = { content: item.content };
    }
    const standardInput = {
      language: 'Solidity',
      sources,
      settings: {
        optimizer: { enabled: true, runs: 200 },
        viaIR: true,
        outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'metadata'] } }
      }
    };
    const encodedArgs = encodeCtorArgs(artifact.abi, rec.constructorArgs);
    const endpoint = `${explorerBase}/api/v2/smart-contracts/${rec.address}/verification/via/standard-input`;

    if (args.dryRun) {
      console.log(
        `[DRY-RUN] POST ${endpoint} (${spec.contractName}, compiler=${compilerVersion}, sources=${Object.keys(sources).length})`
      );
      continue;
    }

    const form = new FormData();
    form.set('compiler_version', compilerVersion);
    form.set('contract_name', `contracts/${spec.contractName}.sol:${spec.contractName}`);
    form.set('license_type', 'mit');
    form.set('autodetect_constructor_args', encodedArgs ? 'false' : 'true');
    if (encodedArgs) form.set('constructor_args', encodedArgs);
    form.set(
      'files[0]',
      new Blob([JSON.stringify(standardInput)], { type: 'application/json' }),
      `${spec.contractName}-standard-input.json`
    );

    const res = await fetch(endpoint, { method: 'POST', body: form });
    const text = await res.text();
    if (res.ok) {
      rec.verified = true;
      rec.verifiedAt = new Date().toISOString();
      console.log(`[OK]   ${spec.contractName} (${rec.address}) submitted for verification.`);
    } else {
      console.warn(`[WARN] ${spec.contractName} (${rec.address}) HTTP ${res.status}: ${text.slice(0, 260)}`);
    }
  }

  if (!args.dryRun) {
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
