#!/usr/bin/env node
/**
 * Syncs the pinned CC0 / Public-Domain 3D GLB catalog manifest (`shared/catalogManifest.mjs`)
 * from verified public GitHub repositories & owned mirrors:
 *   - maximusmaximus/kenney (CC0 1.0 mirror of Kenney 3D)
 *   - maximusmaximus/quaternius-showcase (CC0 1.0 mirror of Quaternius)
 *   - nasa/NASA-3D-Resources (US Public Domain)
 *   - KhronosGroup/glTF-Sample-Assets (CC0 / CC-BY / Apache-2.0)
 *   - KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0 (CC0 1.0 stylized fantasy props)
 *   - BabylonJS/Assets (CC-BY-4.0 / Apache-2.0 BabylonJS 3D showcase assets)
 *
 * Pins every source to an exact 40-character immutable Git commit SHA so jsDelivr URLs
 * (`https://cdn.jsdelivr.net/gh/<repo>@<sha>/<path>`) remain immutable and never break on
 * upstream branch renames, force-pushes, or transient GitHub API rate limits.
 *
 * Usage:
 *   node scripts/sync-catalog-manifest.mjs
 *   GITHUB_TOKEN=... node scripts/sync-catalog-manifest.mjs
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'shared', 'catalogManifest.mjs');
const MAX_GLB_BYTES = 4_000_000; // Fits safely inside CUSTOM_MODEL_MAX_BYTES & mobile WebGL memory

function resolveGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  try {
    return execSync('gh auth token', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

const GH_TOKEN = resolveGitHubToken();

async function ghFetchJson(url) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'spray-land-catalog-sync/1.0'
  };
  if (GH_TOKEN) {
    headers.Authorization = `Bearer ${GH_TOKEN}`;
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub API ${res.status} for ${url}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchRepoTree(repo, branch) {
  const branchInfo = await ghFetchJson(`https://api.github.com/repos/${repo}/branches/${branch}`);
  const commit = String(branchInfo?.commit?.sha || '').trim();
  if (!/^[a-f0-9]{40}$/i.test(commit)) {
    throw new Error(`Invalid commit SHA for ${repo}@${branch}: ${commit}`);
  }
  const treeInfo = await ghFetchJson(
    `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`
  );
  if (treeInfo?.truncated) {
    console.warn(`Warning: git tree for ${repo}@${commit} was truncated by GitHub API.`);
  }
  const tree = Array.isArray(treeInfo?.tree) ? treeInfo.tree : [];
  return { commit, tree };
}

function packCompactSource({ repo, branch, commit, license, basePrefix, rawEntries }) {
  const categoryIndexByName = new Map();
  const categories = [];
  const items = [];

  for (const entry of rawEntries) {
    const cat = String(entry.category || 'prop').trim().toLowerCase() || 'prop';
    let catIdx = categoryIndexByName.get(cat);
    if (catIdx === undefined) {
      catIdx = categories.length;
      categoryIndexByName.set(cat, catIdx);
      categories.push(cat);
    }
    const rel = String(entry.relPath || '').trim();
    if (!rel) continue;
    if (entry.customLabel) {
      items.push([catIdx, rel, entry.customLabel]);
    } else {
      items.push([catIdx, rel]);
    }
  }

  return {
    repo,
    branch,
    commit,
    license,
    basePrefix,
    count: items.length,
    categories,
    items
  };
}

async function syncKenney() {
  const repo = 'maximusmaximus/kenney';
  const branch = 'main';
  const basePrefix = '3d/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const rawEntries = [];
  for (const node of tree) {
    if (node.type !== 'blob') continue;
    const p = String(node.path || '');
    if (!p.startsWith(basePrefix) || !p.toLowerCase().endsWith('.glb')) continue;
    if (Number(node.size || 0) <= 0 || Number(node.size || 0) > MAX_GLB_BYTES) continue;
    const rel = p.slice(basePrefix.length, -4); // strip `3d/` and `.glb`
    const slashIdx = rel.indexOf('/');
    const category = slashIdx > 0 ? rel.slice(0, slashIdx) : 'kenney';
    rawEntries.push({ category, relPath: rel });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'CC0-1.0',
    basePrefix,
    rawEntries
  });
}

async function syncQuaternius() {
  const repo = 'maximusmaximus/quaternius-showcase';
  const branch = 'main';
  const basePrefix = 'public/glb/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const rawEntries = [];
  for (const node of tree) {
    if (node.type !== 'blob') continue;
    const p = String(node.path || '');
    if (!p.startsWith(basePrefix) || !p.toLowerCase().endsWith('.glb')) continue;
    if (Number(node.size || 0) <= 0 || Number(node.size || 0) > MAX_GLB_BYTES) continue;
    const rel = p.slice(basePrefix.length, -4); // strip `public/glb/` and `.glb`
    const slashIdx = rel.indexOf('/');
    const category = slashIdx > 0 ? rel.slice(0, slashIdx).replace(/_pack$/i, '') : 'quaternius';
    rawEntries.push({ category, relPath: rel });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'CC0-1.0',
    basePrefix,
    rawEntries
  });
}

async function syncNasa() {
  const repo = 'nasa/NASA-3D-Resources';
  const branch = 'master';
  const basePrefix = '3D Models/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const rawEntries = [];
  for (const node of tree) {
    if (node.type !== 'blob') continue;
    const p = String(node.path || '');
    if (!p.startsWith(basePrefix) || !p.toLowerCase().endsWith('.glb')) continue;
    if (Number(node.size || 0) <= 0 || Number(node.size || 0) > MAX_GLB_BYTES) continue;
    const rel = p.slice(basePrefix.length, -4);
    rawEntries.push({ category: 'space', relPath: rel });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'Public Domain (NASA)',
    basePrefix,
    rawEntries
  });
}

async function syncKhronos() {
  const repo = 'KhronosGroup/glTF-Sample-Assets';
  const branch = 'main';
  const basePrefix = 'Models/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const sizeByPath = new Map();
  for (const node of tree) {
    if (node.type === 'blob') {
      sizeByPath.set(String(node.path || ''), Number(node.size || 0));
    }
  }

  const indexUrl = `https://raw.githubusercontent.com/${repo}/${commit}/Models/model-index.json`;
  const idxRes = await fetch(indexUrl);
  if (!idxRes.ok) {
    throw new Error(`Failed to fetch Khronos model-index.json: HTTP ${idxRes.status}`);
  }
  const modelList = await idxRes.json();

  const rawEntries = [];
  for (const model of Array.isArray(modelList) ? modelList : []) {
    const name = String(model?.name || '').trim();
    const glbFile = model?.variants?.['glTF-Binary'];
    if (!name || !glbFile || !String(glbFile).toLowerCase().endsWith('.glb')) continue;
    const fullPath = `Models/${name}/glTF-Binary/${glbFile}`;
    const bytes = sizeByPath.get(fullPath) || 0;
    if (bytes <= 0 || bytes > MAX_GLB_BYTES) continue;
    const rel = fullPath.slice(basePrefix.length, -4);
    const label = String(model?.label || name).trim();
    const tags = Array.isArray(model?.tags) ? model.tags : [];
    const category = String(tags[0] || 'showcase').toLowerCase();
    rawEntries.push({
      category,
      relPath: rel,
      customLabel: label !== name ? label : ''
    });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'CC0 / CC-BY / Apache-2.0',
    basePrefix,
    rawEntries
  });
}

async function syncKayKit() {
  const repo = 'KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0';
  const branch = 'main';
  const basePrefix = 'addons/kaykit_dungeon_remastered/Assets/gltf/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const rawEntries = [];
  for (const node of tree) {
    if (node.type !== 'blob') continue;
    const p = String(node.path || '');
    if (!p.startsWith(basePrefix) || !p.toLowerCase().endsWith('.glb')) continue;
    if (Number(node.size || 0) <= 0 || Number(node.size || 0) > MAX_GLB_BYTES) continue;
    const rel = p.slice(basePrefix.length, -4); // strip basePrefix and `.glb`
    const cleanBase = rel.replace(/\.gltf$/i, '').split('/').pop() || rel;
    const firstToken = cleanBase
      .replace(/([a-z])([A-Z])/g, '$1_$2')
      .split(/[_\-\s]+/)[0]
      ?.toLowerCase();
    const category = firstToken && firstToken.length >= 2 ? firstToken : 'dungeon';
    rawEntries.push({ category, relPath: rel });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'CC0-1.0',
    basePrefix,
    rawEntries
  });
}

async function syncBabylon() {
  const repo = 'BabylonJS/Assets';
  const branch = 'master';
  const basePrefix = 'meshes/';
  const { commit, tree } = await fetchRepoTree(repo, branch);

  const skipPattern =
    /(?:Test|Tests|NavMesh|ShadowCatcher|NoMat|NoMorph|Calibration|Benchmark|Debug|Collider|Placeholder|ShaderBall|previewSphere|PBR_Spheres|SphereWithTangents|highPolyPlane|morphLoader|anisotropyMesh|riggedMesh|LevelOfDetail|surface_transmission)|(?:^|\/)(?:controllers|cloth|morphTargetDemo|NeuralTexture|SurfaceTinting)\//i;

  const rawEntries = [];
  for (const node of tree) {
    if (node.type !== 'blob') continue;
    const p = String(node.path || '');
    if (!p.startsWith(basePrefix) || !p.toLowerCase().endsWith('.glb')) continue;
    if (Number(node.size || 0) <= 0 || Number(node.size || 0) > MAX_GLB_BYTES) continue;
    const rel = p.slice(basePrefix.length, -4); // strip `meshes/` and `.glb`
    if (skipPattern.test(rel)) continue;
    const slashIdx = rel.indexOf('/');
    const category =
      slashIdx > 0
        ? rel
            .slice(0, slashIdx)
            .replace(/([a-z])([A-Z])/g, '$1_$2')
            .toLowerCase()
        : 'showcase';
    rawEntries.push({ category, relPath: rel });
  }
  rawEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return packCompactSource({
    repo,
    branch,
    commit,
    license: 'CC-BY-4.0',
    basePrefix,
    rawEntries
  });
}

async function readExistingManifest(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
    return mod?.CATALOG_MANIFEST || mod?.default || null;
  } catch {
    return null;
  }
}

async function main() {
  const forceWrite = process.argv.includes('--force');
  console.log('Syncing pinned CC0 / Public-Domain 3D GLB catalog manifest...');
  const [kenney, quaternius, nasa, khronos, kaykit, babylon] = await Promise.all([
    syncKenney(),
    syncQuaternius(),
    syncNasa(),
    syncKhronos(),
    syncKayKit(),
    syncBabylon()
  ]);

  const nextSources = {
    kenney,
    quaternius,
    nasa,
    khronos,
    kaykit,
    babylon
  };

  const existing = await readExistingManifest(OUT_FILE);
  const totalCount =
    kenney.count +
    quaternius.count +
    nasa.count +
    khronos.count +
    kaykit.count +
    babylon.count;
  if (
    !forceWrite &&
    existing &&
    Number(existing.version) === 1 &&
    Number(existing.maxBytes) === MAX_GLB_BYTES &&
    JSON.stringify(existing.sources) === JSON.stringify(nextSources)
  ) {
    console.log(
      `No upstream catalog changes detected (${totalCount} pinned models unchanged); ` +
        `keeping ${path.relative(ROOT, OUT_FILE)} untouched.`
    );
    return;
  }

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    maxBytes: MAX_GLB_BYTES,
    sources: nextSources
  };

  const serialized = JSON.stringify(manifest);
  const content = [
    '// Auto-generated by scripts/sync-catalog-manifest.mjs — do not edit by hand.',
    `// Total pinned GLB models (<= ${MAX_GLB_BYTES} bytes): ${totalCount}`,
    `export const CATALOG_MANIFEST = ${serialized};`,
    'export default CATALOG_MANIFEST;',
    ''
  ].join('\n');

  fs.writeFileSync(OUT_FILE, content, 'utf8');
  const sizeKb = (Buffer.byteLength(content, 'utf8') / 1024).toFixed(1);
  console.log(
    `Wrote ${path.relative(ROOT, OUT_FILE)} (${sizeKb} KB): ` +
      `kenney=${kenney.count}@${kenney.commit.slice(0, 8)}, ` +
      `quaternius=${quaternius.count}@${quaternius.commit.slice(0, 8)}, ` +
      `nasa=${nasa.count}@${nasa.commit.slice(0, 8)}, ` +
      `khronos=${khronos.count}@${khronos.commit.slice(0, 8)}, ` +
      `kaykit=${kaykit.count}@${kaykit.commit.slice(0, 8)}, ` +
      `babylon=${babylon.count}@${babylon.commit.slice(0, 8)} ` +
      `(total=${totalCount})`
  );
}

main().catch((err) => {
  console.error('Catalog manifest sync failed:', err?.message || err);
  process.exit(1);
});
