import xeroemoji from 'xeroemoji';
import {
  expandCatalogAssetFetchUrls,
  resolveGithubRawToJsDelivrUrl,
  resolveJsDelivrGithubFallbackUrl
} from './catalogAssetUrls.mjs';
import { CATALOG_MANIFEST } from './catalogManifest.mjs';
import { buildEmojiGlbFromPngBytes } from './glb.mjs';

export {
  expandCatalogAssetFetchUrls,
  resolveGithubRawToJsDelivrUrl,
  resolveJsDelivrGithubFallbackUrl
};

/** @type {Record<string, any>} */
const MANIFEST_SOURCES = CATALOG_MANIFEST?.sources || {};

function manifestCommit(key) {
  return String(MANIFEST_SOURCES?.[key]?.commit || 'main');
}

export const CATALOG_SOURCES = Object.freeze({
  kenney: {
    id: 'kenney',
    name: 'Kenney 3D (CC0)',
    shortName: 'Kenney',
    repo: MANIFEST_SOURCES.kenney?.repo || 'maximusmaximus/kenney',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.kenney?.repo || 'maximusmaximus/kenney'}`,
    license: MANIFEST_SOURCES.kenney?.license || 'CC0-1.0',
    commit: manifestCommit('kenney'),
    description: `${MANIFEST_SOURCES.kenney?.count || 4812} CC0 low-poly 3D GLB props, buildings, vehicles, furniture & nature kits`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.kenney?.repo || 'maximusmaximus/kenney'}@${manifestCommit('kenney')}/${MANIFEST_SOURCES.kenney?.basePrefix || '3d/'}`
  },
  quaternius: {
    id: 'quaternius',
    name: 'Quaternius (CC0)',
    shortName: 'Quaternius',
    repo: MANIFEST_SOURCES.quaternius?.repo || 'maximusmaximus/quaternius-showcase',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.quaternius?.repo || 'maximusmaximus/quaternius-showcase'}`,
    license: MANIFEST_SOURCES.quaternius?.license || 'CC0-1.0',
    commit: manifestCommit('quaternius'),
    description: `${MANIFEST_SOURCES.quaternius?.count || 1545} CC0 stylized animals, characters, sci-fi, fantasy & nature 3D GLBs`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.quaternius?.repo || 'maximusmaximus/quaternius-showcase'}@${manifestCommit('quaternius')}/${MANIFEST_SOURCES.quaternius?.basePrefix || 'public/glb/'}`
  },
  nasa: {
    id: 'nasa',
    name: 'NASA 3D',
    shortName: 'NASA',
    repo: MANIFEST_SOURCES.nasa?.repo || 'nasa/NASA-3D-Resources',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.nasa?.repo || 'nasa/NASA-3D-Resources'}`,
    license: MANIFEST_SOURCES.nasa?.license || 'Public Domain (NASA)',
    commit: manifestCommit('nasa'),
    description: `${MANIFEST_SOURCES.nasa?.count || 233} public-domain NASA spacecraft, rovers, moons, asteroids & planetary GLBs`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.nasa?.repo || 'nasa/NASA-3D-Resources'}@${manifestCommit('nasa')}/${(MANIFEST_SOURCES.nasa?.basePrefix || '3D Models/').split('/').map(encodeURIComponent).join('/')}`
  },
  khronos: {
    id: 'khronos',
    name: 'Khronos PBR',
    shortName: 'Khronos',
    repo: MANIFEST_SOURCES.khronos?.repo || 'KhronosGroup/glTF-Sample-Assets',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.khronos?.repo || 'KhronosGroup/glTF-Sample-Assets'}`,
    license: MANIFEST_SOURCES.khronos?.license || 'CC0 / CC-BY / Apache-2.0',
    commit: manifestCommit('khronos'),
    description: `${MANIFEST_SOURCES.khronos?.count || 86} reference PBR glTF 2.0 binary (.glb) showcase models`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.khronos?.repo || 'KhronosGroup/glTF-Sample-Assets'}@${manifestCommit('khronos')}/${MANIFEST_SOURCES.khronos?.basePrefix || 'Models/'}`
  },
  kaykit: {
    id: 'kaykit',
    name: 'KayKit 3D (CC0)',
    shortName: 'KayKit',
    repo: MANIFEST_SOURCES.kaykit?.repo || 'KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.kaykit?.repo || 'KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0'}`,
    license: MANIFEST_SOURCES.kaykit?.license || 'CC0-1.0',
    commit: manifestCommit('kaykit'),
    description: `${MANIFEST_SOURCES.kaykit?.count || 203} CC0 stylized fantasy & medieval 3D GLB props (chests, torches, banners, swords, pillars)`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.kaykit?.repo || 'KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0'}@${manifestCommit('kaykit')}/${MANIFEST_SOURCES.kaykit?.basePrefix || 'addons/kaykit_dungeon_remastered/Assets/gltf/'}`
  },
  babylon: {
    id: 'babylon',
    name: 'BabylonJS 3D',
    shortName: 'Babylon',
    repo: MANIFEST_SOURCES.babylon?.repo || 'BabylonJS/Assets',
    repoUrl: `https://github.com/${MANIFEST_SOURCES.babylon?.repo || 'BabylonJS/Assets'}`,
    license: MANIFEST_SOURCES.babylon?.license || 'CC-BY-4.0',
    commit: manifestCommit('babylon'),
    description: `${MANIFEST_SOURCES.babylon?.count || 159} curated BabylonJS PBR 3D showcase models (dragon, cannon, weapons, village & landmarks)`,
    glbBaseUrl: `https://cdn.jsdelivr.net/gh/${MANIFEST_SOURCES.babylon?.repo || 'BabylonJS/Assets'}@${manifestCommit('babylon')}/${MANIFEST_SOURCES.babylon?.basePrefix || 'meshes/'}`
  },
  pixels: {
    id: 'pixels',
    name: 'Pixels Atlas',
    shortName: 'Pixels',
    repo: 'maximusmaximus/pixels',
    repoUrl: 'https://github.com/maximusmaximus/pixels',
    license: 'Open Catalog',
    description: '6,194 Pixel Art Atlas 3D GLB models (meshopt + WebP)',
    indexUrl: 'https://raw.githubusercontent.com/maximusmaximus/pixels/main/src/data/atlas-ids.json',
    glbBaseUrl: 'https://huggingface.co/datasets/codepawl/pixel-atlas-glb/resolve/main/objects'
  },
  xeroemoji: {
    id: 'xeroemoji',
    name: 'XeroEmoji Pile',
    shortName: 'XeroEmoji',
    repo: 'maximusmaximus/xeroemoji-pile',
    repoUrl: 'https://github.com/maximusmaximus/xeroemoji-pile',
    license: 'Open Catalog',
    description: 'Top 500 ranked 3D extruded Xero Emojis',
    indexUrl: 'https://raw.githubusercontent.com/maximusmaximus/xeroemoji-pile/main/src/data/top500.ts',
    rawBaseUrl: 'https://raw.githubusercontent.com/maximusmaximus/xeroemoji/v1.0.2',
    cdnBaseUrl: 'https://cdn.jsdelivr.net/gh/maximusmaximus/xeroemoji@v1.0.2',
    fastlyCdnBaseUrl: 'https://fastly.jsdelivr.net/gh/maximusmaximus/xeroemoji@v1.0.2'
  }
});

export const MY_MODELS_SOURCE_META = Object.freeze({
  id: 'my_models',
  name: 'My Models',
  shortName: 'My Models',
  repo: 'spray.land/my-models',
  repoUrl: '',
  license: 'Created by You',
  description: '3D sculptures & models you previously created on SPRAY.LAND'
});

export const ACTIVE_CATALOG_SOURCE_IDS = Object.freeze([
  'kenney',
  'quaternius',
  'nasa',
  'khronos',
  'kaykit',
  'babylon',
  'pixels',
  'xeroemoji'
]);

const MANIFEST_SOURCE_IDS = Object.freeze([
  'kenney',
  'quaternius',
  'nasa',
  'khronos',
  'kaykit',
  'babylon'
]);

const FALLBACK_PIXELS_IDS = [
  'acoustic_guitar',
  'arcade_machine',
  'bonsai_tree',
  'cactus',
  'campfire',
  'coffee_cup',
  'crown',
  'crystal_ball',
  'dragon_egg',
  'flamingo',
  'mushroom',
  'pizza_slice',
  'rocket',
  'skateboard',
  'treasure_chest',
  'ufo'
];

const FALLBACK_XEROEMOJI_TOP_IDS = [
  '1f525', '2764', '1f602', '1f60d', '1f680', '1f451', '1f48e', '1f389',
  '2728', '1f308', '1f355', '1f47b', '1f480', '1f4a9', '1f3a8', '1f3b8',
  '1f3c6', '26a1', '1f335', '1f344', '1f436', '1f431', '1f984', '1f47d',
  '1f916', '2615', '1f388', '1f3af', '1f31f', '1f4af'
];

// Curated bidirectional 3D asset synonym clusters (applied as a low-priority recall boost
// so exact and partial word-boundary matches ALWAYS outrank synonym expansions).
const SYNONYM_CLUSTERS = [
  ['car', 'auto', 'vehicle', 'sedan', 'coupe', 'truck', 'taxi', 'racer', 'suv'],
  ['ship', 'boat', 'yacht', 'vessel', 'spacecraft', 'spaceship', 'cruiser', 'frigate'],
  ['house', 'home', 'cottage', 'cabin', 'building', 'villa', 'hut'],
  ['sword', 'blade', 'katana', 'saber', 'dagger', 'axe'],
  ['gun', 'blaster', 'rifle', 'pistol', 'cannon', 'turret'],
  ['tree', 'pine', 'oak', 'palm', 'bonsai', 'forest', 'sapling'],
  ['dog', 'puppy', 'hound', 'wolf', 'corgi', 'shiba'],
  ['cat', 'kitten', 'feline', 'kitty'],
  ['chair', 'seat', 'stool', 'armchair', 'throne', 'bench'],
  ['sofa', 'couch', 'loveseat', 'lounge'],
  ['lamp', 'light', 'lantern', 'torch', 'candle', 'chandelier', 'bulb'],
  ['rocket', 'shuttle', 'spacecraft', 'spaceship', 'missile'],
  ['planet', 'globe', 'mars', 'moon', 'earth', 'saturn', 'asteroid'],
  ['food', 'fruit', 'burger', 'pizza', 'bread', 'cake', 'apple', 'snack'],
  ['robot', 'mech', 'android', 'bot', 'drone', 'cyborg'],
  ['monster', 'dragon', 'goblin', 'demon', 'beast', 'creature', 'zombie'],
  ['flower', 'plant', 'rose', 'tulip', 'cactus', 'bush', 'mushroom'],
  ['table', 'desk', 'counter', 'workbench'],
  ['cup', 'mug', 'glass', 'goblet', 'coffee', 'bottle'],
  ['box', 'crate', 'chest', 'trunk', 'barrel', 'keg', 'container'],
  ['coin', 'gold', 'treasure', 'gem', 'crystal', 'crown', 'trophy'],
  ['castle', 'dungeon', 'tower', 'pillar', 'column', 'arch', 'gate', 'wall'],
  ['guitar', 'piano', 'drum', 'music', 'boombox', 'speaker']
];

const SYNONYM_MAP = (() => {
  /** @type {Map<string, string[]>} */
  const map = new Map();
  for (const cluster of SYNONYM_CLUSTERS) {
    for (const term of cluster) {
      const existing = map.get(term) || [];
      for (const other of cluster) {
        if (other !== term && !existing.includes(other)) existing.push(other);
      }
      map.set(term, existing);
    }
  }
  return map;
})();

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const UPSTREAM_FETCH_TIMEOUT_MS = 3500; // Fast circuit-breaker so external slowdowns never stall search

const indexCache = {
  pixels: { loadedAt: 0, entries: null, promise: null },
  xeroemoji: { loadedAt: 0, entries: null, promise: null }
};

function toTitleCaseWord(word) {
  const w = String(word || '').trim();
  if (!w) return '';
  if (/^[A-Z0-9]{2,5}$/.test(w)) return w; // Keep acronyms like NASA, ISS, UFO, PBR, TV
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

function encodePathSegments(pathStr) {
  return String(pathStr || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Lightweight English stemmer for 3D model nouns/adjectives (plurals & basic inflections).
 */
export function stemCatalogWord(rawWord) {
  const w = String(rawWord || '').toLowerCase().trim();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length >= 5) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ves') && w.length >= 5) return `${w.slice(0, -3)}f`;
  if (/(?:ches|shes|xes|zes|ses)$/.test(w) && w.length >= 5) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1);
  }
  if (w.endsWith('ing') && w.length >= 6) return w.slice(0, -3);
  return w;
}

function tokenizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Fast O(n) 1-edit Damerau-Levenshtein check (substitution, insertion, deletion, or adjacent swap).
 * Avoids matrix allocation so scanning 16,000+ models takes only a couple milliseconds.
 */
function isWithinOneEdit(a, b) {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (a === b) return true;
  if (lenA === lenB) {
    let diff = -1;
    for (let i = 0; i < lenA; i += 1) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) {
        if (diff === -1) {
          diff = i;
        } else if (
          i === diff + 1 &&
          a.charCodeAt(diff) === b.charCodeAt(i) &&
          a.charCodeAt(i) === b.charCodeAt(diff)
        ) {
          // Adjacent transposition — check remainder is identical
          for (let j = i + 1; j < lenA; j += 1) {
            if (a.charCodeAt(j) !== b.charCodeAt(j)) return false;
          }
          return true;
        } else {
          return false;
        }
      }
    }
    return diff !== -1;
  }
  // Insertion or deletion of 1 character
  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter.charCodeAt(i) === longer.charCodeAt(j)) {
      i += 1;
      j += 1;
    } else if (!skipped) {
      skipped = true;
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}

function computeBaseVariantKey(sourceId, titleLower, rawId) {
  const cleanTitle = String(titleLower || '')
    .replace(/\b(?:pattern\s*[a-z0-9]+|variant\s*[a-z0-9]+|style\s*[a-z0-9]+|v\d+)\b/gi, '')
    .replace(/\b(?:blue|red|green|yellow|brown|white|black|purple|orange|pink|gold|silver|weathered|skewed|open|closed)\b/gi, '')
    .replace(/\b[a-d]?\d{1,2}\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (cleanTitle.length >= 3) return `${sourceId}:${cleanTitle}`;
  return `${sourceId}:${String(rawId || '').toLowerCase().replace(/[_-]?\d+$/, '')}`;
}

function attachSearchFields(entry) {
  const titleLower = String(entry.plainTitle || entry.title || '').toLowerCase().trim();
  const titleWords = tokenizeWords(titleLower);
  const titleStems = titleWords.map(stemCatalogWord);
  const catWords = tokenizeWords(entry.category || '');
  const rawWords = tokenizeWords(
    String(entry.rawId || '')
      .replace(/\.gltf$/i, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
  );
  const searchWordsSet = new Set([...titleWords, ...catWords, ...rawWords, ...tokenizeWords(entry.searchText || '')]);
  const searchWords = [...searchWordsSet];
  const searchStems = [...new Set(searchWords.map(stemCatalogWord))];
  const compactTitle = titleWords.join('');
  const baseVariantKey = computeBaseVariantKey(entry.source, titleLower, entry.rawId);

  return {
    ...entry,
    _titleLower: titleLower,
    _titleWords: titleWords,
    _titleStems: titleStems,
    _catWords: catWords,
    _searchWords: searchWords,
    _searchStems: searchStems,
    _compactTitle: compactTitle,
    _baseVariantKey: baseVariantKey
  };
}

/**
 * Formats a repository relative model path (without `.glb`) into a clean display label.
 */
export function formatCatalogPathLabel(relPath, customLabel = '') {
  if (customLabel && String(customLabel).trim()) {
    return String(customLabel).trim();
  }
  const clean = String(relPath || '').trim();
  if (!clean) return '3D Model';
  const segments = clean.split('/').filter(Boolean);
  let base = segments[segments.length - 1] || clean;
  // Strip intermediate `.gltf` extension (e.g. KayKit `banner_blue.gltf.glb` -> `banner_blue`)
  base = base.replace(/\.gltf$/i, '');
  // For Khronos `Avocado/glTF-Binary/Avocado` or NASA `Folder/Model`, keep crisp filename
  if (base.toLowerCase() === 'scene' && segments.length > 1) {
    base = segments[segments.length - 2];
  }
  // If BabylonJS uses `Georgia-Tech-Dragon/dragonUV`, strip trailing technical `UV` suffix
  base = base.replace(/([a-z])UV$/g, '$1');
  const tokens = base
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[_\-\s]+/)
    .filter(Boolean);
  if (tokens.length === 0) return base;
  const deduped = [];
  for (const tok of tokens) {
    if (deduped.length === 0 || deduped[deduped.length - 1].toLowerCase() !== tok.toLowerCase()) {
      deduped.push(tok);
    }
  }
  return deduped.map(toTitleCaseWord).join(' ');
}

export function formatPixelsLabel(rawId) {
  const clean = String(rawId || '').trim();
  if (!clean) return 'Pixel Model';
  return clean
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map(toTitleCaseWord)
    .join(' ');
}

function normalizeXeroEmojiKey(rawId) {
  return String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/\.glb$/i, '')
    .replace(/^u\+/, '')
    .replace(/[^0-9a-f-]/g, '');
}

/**
 * Builds ordered asset URLs for a XeroEmoji file (`png` or `svg`) using GitHub raw as primary
 * (immune to jsDelivr's 50 MB GitHub repo cap on the 340 MB xeroemoji repo) with jsDelivr mirrors
 * as automatic fallbacks.
 *
 * @param {string} file
 * @param {'png' | 'svg'} [kind]
 * @returns {string[]}
 */
export function buildXeroEmojiAssetUrls(file, kind = 'png') {
  const cleanFile = normalizeXeroEmojiKey(file);
  if (!cleanFile) return [];
  const ext = kind === 'svg' ? 'svg' : 'png';
  const dir = ext;
  const rawPrimary = `${CATALOG_SOURCES.xeroemoji.rawBaseUrl}/${dir}/${cleanFile}.${ext}`;
  const jsdFallback = `${CATALOG_SOURCES.xeroemoji.cdnBaseUrl}/${dir}/${cleanFile}.${ext}`;
  const fastlyFallback = `${CATALOG_SOURCES.xeroemoji.fastlyCdnBaseUrl}/${dir}/${cleanFile}.${ext}`;
  return [rawPrimary, jsdFallback, fastlyFallback];
}

function buildXeroEmojiLookupByFile() {
  const byFile = new Map();
  const mapObj = typeof xeroemoji?.map === 'function' ? xeroemoji.map() : xeroemoji?.map || {};
  for (const [key, entry] of Object.entries(mapObj)) {
    if (!entry) continue;
    let file = '';
    let emoji = '';
    let name = '';
    let group = '';
    let subgroup = '';
    if (Array.isArray(entry)) {
      file = String(entry[0] || key || '').toLowerCase();
      emoji = String(entry[1] || '');
      name = String(entry[2] || file);
      group = String(entry[3] || '');
      subgroup = String(entry[4] || '');
    } else if (typeof entry === 'object') {
      file = String(entry.file || entry.key || key || '').toLowerCase();
      emoji = String(entry.emoji || '');
      name = String(entry.name || file);
      group = String(entry.group || '');
      subgroup = String(entry.subgroup || '');
    }
    if (!file || byFile.has(file)) continue;
    byFile.set(file, {
      file,
      emoji,
      name,
      group,
      subgroup,
      svgUrl: `${CATALOG_SOURCES.xeroemoji.rawBaseUrl}/svg/${file}.svg`,
      pngUrl: `${CATALOG_SOURCES.xeroemoji.rawBaseUrl}/png/${file}.png`
    });
  }
  return byFile;
}

let cachedXeroLookup = null;
function getXeroLookup() {
  if (!cachedXeroLookup) cachedXeroLookup = buildXeroEmojiLookupByFile();
  return cachedXeroLookup;
}

function buildManifestEntry(sourceId, relPath, category, customLabel = '') {
  const srcMeta = CATALOG_SOURCES[sourceId];
  const manifestSrc = MANIFEST_SOURCES[sourceId];
  const title = formatCatalogPathLabel(relPath, customLabel);
  const pathTokens = String(relPath || '')
    .replace(/\.gltf$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[/._-]+/g, ' ')
    .toLowerCase();
  const cleanCat = String(category || sourceId).replace(/[_-]+/g, ' ').toLowerCase();
  const fullRepoPath = `${manifestSrc.basePrefix}${relPath}.glb`;
  const modelUrl = `https://cdn.jsdelivr.net/gh/${manifestSrc.repo}@${manifestSrc.commit}/${encodePathSegments(fullRepoPath)}`;
  const sourceKeywords =
    sourceId === 'kenney'
      ? 'kenney cc0 lowpoly prop kit'
      : sourceId === 'quaternius'
      ? 'quaternius cc0 stylized game pack'
      : sourceId === 'nasa'
      ? 'nasa space spacecraft rocket planet public domain'
      : sourceId === 'kaykit'
      ? 'kaykit cc0 dungeon medieval fantasy stylized prop'
      : sourceId === 'babylon'
      ? 'babylon babylonjs pbr showcase'
      : 'khronos gltf pbr showcase';

  return attachSearchFields({
    id: `${sourceId}:${relPath}`,
    rawId: relPath,
    source: sourceId,
    sourceName: srcMeta.name,
    repoUrl: srcMeta.repoUrl,
    license: srcMeta.license || '',
    title,
    category: cleanCat,
    searchText: `${title.toLowerCase()} ${cleanCat} ${pathTokens} ${sourceKeywords}`,
    modelFormat: 'glb',
    modelUrl,
    previewImageUrl: null,
    recommendedScale: 1
  });
}

let cachedManifestIndex = null;
function getManifestIndex() {
  if (cachedManifestIndex) return cachedManifestIndex;
  const bySource = {};
  const byFullId = new Map();
  for (const srcId of MANIFEST_SOURCE_IDS) {
    const src = MANIFEST_SOURCES[srcId];
    const cats = Array.isArray(src?.categories) ? src.categories : [];
    const rawItems = Array.isArray(src?.items) ? src.items : [];
    const list = [];
    for (const tuple of rawItems) {
      if (!Array.isArray(tuple) || tuple.length < 2) continue;
      const cat = cats[tuple[0]] || srcId;
      const relPath = String(tuple[1] || '').trim();
      const customLabel = tuple[2] ? String(tuple[2]) : '';
      if (!relPath) continue;
      const entry = buildManifestEntry(srcId, relPath, cat, customLabel);
      list.push(entry);
      byFullId.set(entry.id.toLowerCase(), entry);
    }
    bySource[srcId] = list;
  }
  cachedManifestIndex = { bySource, byFullId };
  return cachedManifestIndex;
}

function buildPixelsEntry(rawId) {
  const id = String(rawId || '').trim();
  const title = formatPixelsLabel(id);
  const tokens = id.replace(/[_-]+/g, ' ').toLowerCase();
  return attachSearchFields({
    id: `pixels:${id}`,
    rawId: id,
    source: 'pixels',
    sourceName: CATALOG_SOURCES.pixels.name,
    repoUrl: CATALOG_SOURCES.pixels.repoUrl,
    license: CATALOG_SOURCES.pixels.license,
    title,
    category: 'pixel-art',
    searchText: `${title.toLowerCase()} ${tokens} pixel pixels voxel art`,
    modelFormat: 'glb',
    modelUrl: `${CATALOG_SOURCES.pixels.glbBaseUrl}/${encodeURIComponent(id)}/${encodeURIComponent(id)}.glb`,
    previewImageUrl: null,
    recommendedScale: 1
  });
}

function buildXeroEmojiEntry(rawId, rank = 9999, apiOrigin = '') {
  const file = normalizeXeroEmojiKey(rawId);
  const lookup = getXeroLookup();
  const meta = lookup.get(file) || {
    file,
    emoji: '',
    name: file,
    group: 'Emoji',
    subgroup: '',
    svgUrl: `${CATALOG_SOURCES.xeroemoji.rawBaseUrl}/svg/${file}.svg`,
    pngUrl: `${CATALOG_SOURCES.xeroemoji.rawBaseUrl}/png/${file}.png`
  };
  const cleanTitle = meta.name
    .split(/[\s\-_]+/)
    .filter(Boolean)
    .map(toTitleCaseWord)
    .join(' ');
  const base = String(apiOrigin || '').replace(/\/$/, '');
  const modelPath = `/api/catalog/emoji/${encodeURIComponent(file)}.glb`;
  return attachSearchFields({
    id: `xeroemoji:${file}`,
    rawId: file,
    source: 'xeroemoji',
    sourceName: CATALOG_SOURCES.xeroemoji.name,
    repoUrl: CATALOG_SOURCES.xeroemoji.repoUrl,
    license: CATALOG_SOURCES.xeroemoji.license,
    title: meta.emoji ? `${meta.emoji} ${cleanTitle}` : cleanTitle,
    plainTitle: cleanTitle,
    emoji: meta.emoji || '',
    category: meta.group || 'Emoji',
    rank,
    searchText: `${meta.emoji} ${meta.name} ${meta.group} ${meta.subgroup} ${file} emoji xeroemoji`.toLowerCase(),
    modelFormat: 'glb',
    modelUrl: base ? `${base}${modelPath}` : modelPath,
    previewImageUrl: meta.svgUrl,
    pngUrl: meta.pngUrl,
    recommendedScale: 1
  });
}

/**
 * Extracts a user-created sculpture ID from a `user_model:<id>` catalogItemId
 * or `/api/sculptures/<id>/model(.glb)?` URL.
 */
export function extractUserModelSculptureId({ catalogItemId = '', modelUrl = '' } = {}) {
  const cid = String(catalogItemId || '').trim();
  if (/^user_model:/i.test(cid)) {
    const id = cid.slice(11).trim();
    if (id && /^[a-zA-Z0-9._-]{2,128}$/.test(id)) return id;
  }
  const url = String(modelUrl || '').trim();
  const match = url.match(/\/api\/sculptures\/([^/?#]+)\/model(?:\.glb)?(?:[?#].*)?$/i);
  if (match) {
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      if (decoded && /^[a-zA-Z0-9._-]{2,128}$/.test(decoded)) return decoded;
    } catch {
      // ignore malformed encoding
    }
  }
  return '';
}

/**
 * Builds a search-ready `my_models` catalog entry from a user's sculpture DB row.
 */
export function buildUserCreatedCatalogEntry(row, apiOrigin = '') {
  const id = String(row?.id || '').trim();
  if (!id) return null;
  const title = String(row?.title || '').trim() || 'My 3D Model';
  const desc = String(row?.description || '').trim();
  const parcelName = String(row?.parcel_name || row?.parcelName || row?.parcel_id || '').trim();
  const modelFmt = row?.model_format ? String(row.model_format).toLowerCase() : 'glb';
  const base = String(apiOrigin || '').replace(/\/$/, '');
  const modelPath = `/api/sculptures/${encodeURIComponent(id)}/model.glb`;
  const rawPreview = String(row?.og_preview_url || row?.preview_data_url || '').trim();
  const previewImageUrl =
    rawPreview && (rawPreview.startsWith('https://') || rawPreview.startsWith('http://') || rawPreview.startsWith('/'))
      ? rawPreview.startsWith('/') && base
        ? `${base}${rawPreview}`
        : rawPreview
      : null;

  return attachSearchFields({
    id: `user_model:${id}`,
    rawId: id,
    source: 'my_models',
    sourceName: MY_MODELS_SOURCE_META.name,
    repoUrl: '',
    license: MY_MODELS_SOURCE_META.license,
    title,
    plainTitle: title,
    category: row?.model_format ? `my ${modelFmt}` : 'my voxel',
    searchText: `${title} ${desc} ${parcelName} my model mine custom created ${modelFmt}`.toLowerCase(),
    modelFormat: modelFmt === 'gltf' || modelFmt === 'obj' || modelFmt === 'stl' || modelFmt === 'ply' ? modelFmt : 'glb',
    modelUrl: base ? `${base}${modelPath}` : modelPath,
    previewImageUrl,
    recommendedScale: Number(row?.scale) > 0 ? Number(row.scale) : 1,
    parcelId: String(row?.parcel_id || ''),
    parcelName,
    createdAt: String(row?.created_at || ''),
    isUserModel: true
  });
}

/**
 * Lists up to 150 non-hidden 3D models/sculptures created by `userSub` so the user
 * can search them by name and place them onto other lands.
 */
export async function listUserCreatedCatalogModels(db, userSub, { apiOrigin = '', limit = 150 } = {}) {
  if (!db || !userSub) return [];
  const maxRows = Math.max(1, Math.min(250, Math.round(Number(limit) || 150)));
  try {
    const rows = await db.all(
      `SELECT
         s.id,
         s.title,
         s.description,
         s.parcel_id,
         s.voxel_count,
         s.preview_data_url,
         s.og_preview_url,
         s.created_at,
         m.model_format,
         m.model_url,
         m.scale,
         pc.custom_name AS parcel_name
       FROM sculptures s
       LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       WHERE s.creator_sub = ?
         AND COALESCE(s.hidden, 0) = 0
       ORDER BY s.created_at DESC
       LIMIT ?`,
      [String(userSub), maxRows]
    );
    const out = [];
    const seenIds = new Set();
    const seenTitleAndSource = new Set();
    for (const row of rows || []) {
      const id = String(row?.id || '').trim();
      if (!id || seenIds.has(id)) continue;
      // Skip duplicate re-placements that point back to an earlier user_model by this user
      const refUserSculptureId = extractUserModelSculptureId({ modelUrl: row?.model_url || '' });
      if (refUserSculptureId && refUserSculptureId !== id && (rows || []).some((r) => r.id === refUserSculptureId)) {
        continue;
      }
      const dedupeKey = `${String(row?.title || '').trim().toLowerCase()}::${String(row?.model_url || '').trim().toLowerCase()}`;
      if (row?.model_url && seenTitleAndSource.has(dedupeKey)) continue;
      if (row?.model_url) seenTitleAndSource.add(dedupeKey);
      seenIds.add(id);
      const entry = buildUserCreatedCatalogEntry(row, apiOrigin);
      if (entry) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Normalizes any catalogItemId or modelUrl into a stable, commit-SHA-agnostic usage key.
 */
export function canonicalizeCatalogUsageKey({ catalogItemId = '', modelUrl = '' } = {}) {
  const cid = String(catalogItemId || '').trim();
  if (cid && cid.includes(':')) {
    const colon = cid.indexOf(':');
    const src = cid.slice(0, colon).toLowerCase();
    const rest = cid.slice(colon + 1).trim();
    if (src === 'xeroemoji') {
      const k = normalizeXeroEmojiKey(rest);
      if (k) return `xeroemoji:${k}`;
    }
    if (src === 'user_model') {
      const sid = extractUserModelSculptureId({ catalogItemId: cid });
      if (sid) return `user_model:${sid}`;
    }
    if (rest) return `${src}:${rest.toLowerCase()}`;
  }

  const rawUrl = String(modelUrl || '').trim();
  if (!rawUrl) return '';

  const emojiId = extractCatalogEmojiId({ modelUrl: rawUrl });
  if (emojiId) return `xeroemoji:${emojiId}`;

  const userSculptureId = extractUserModelSculptureId({ modelUrl: rawUrl });
  if (userSculptureId) return `user_model:${userSculptureId}`;

  // Normalize pinned jsDelivr GitHub repo URLs regardless of commit SHA
  const jsdMatch = rawUrl.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/([^@/]+\/[^@/]+)@[^/]+\/(.+?)\.glb(?:[?#].*)?$/i);
  if (jsdMatch) {
    const repoLower = jsdMatch[1].toLowerCase();
    let decodedPath = jsdMatch[2];
    try {
      decodedPath = decodedPath
        .split('/')
        .map((s) => decodeURIComponent(s))
        .join('/');
    } catch {
      // keep raw path
    }
    for (const srcId of MANIFEST_SOURCE_IDS) {
      const mSrc = MANIFEST_SOURCES[srcId];
      if (!mSrc) continue;
      const prefix = String(mSrc.basePrefix || '');
      const knownRepos = [String(mSrc.repo || '').toLowerCase()];
      if (srcId === 'kenney') knownRepos.push('shorepine/kenney');
      if (srcId === 'quaternius') knownRepos.push('trebeljahr/quaternius-showcase');
      if (knownRepos.includes(repoLower) && decodedPath.toLowerCase().startsWith(prefix.toLowerCase())) {
        const rel = decodedPath.slice(prefix.length);
        if (rel) return `${srcId}:${rel.toLowerCase()}`;
      }
    }
  }

  // Normalize Pixels Atlas HuggingFace URLs
  const pxMatch = rawUrl.match(/\/pixel-atlas-glb\/resolve\/main\/objects\/([^/?#]+)\/\1\.glb(?:[?#].*)?$/i);
  if (pxMatch) {
    return `pixels:${decodeURIComponent(pxMatch[1]).toLowerCase()}`;
  }

  return rawUrl.split('#')[0].toLowerCase();
}

/**
 * Increments persistent usage count for a placed 3D model in `catalog_model_usage`.
 */
export async function incrementCatalogModelUsage(db, { catalogItemId = '', modelUrl = '' } = {}) {
  if (!db) return null;
  const key = canonicalizeCatalogUsageKey({ catalogItemId, modelUrl });
  if (!key) return null;
  const cleanUrl = String(modelUrl || '').trim();
  const now = new Date().toISOString();
  try {
    await db.run(
      `INSERT INTO catalog_model_usage (catalog_item_id, model_url, use_count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(catalog_item_id) DO UPDATE SET
         use_count = catalog_model_usage.use_count + 1,
         model_url = CASE WHEN excluded.model_url != '' THEN excluded.model_url ELSE catalog_model_usage.model_url END,
         updated_at = excluded.updated_at`,
      [key, cleanUrl, now]
    );
    return key;
  } catch {
    return null;
  }
}

/**
 * Loads top tracked model usage counts into a fast Map<canonicalKey, count> for search ranking
 * and "Most Used" sorting, merging `catalog_model_usage` with historical `sculpture_models` rows.
 */
export async function loadUsageCountsMapForSearch(db, { limit = 500 } = {}) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  if (!db) return counts;
  const maxRows = Math.max(1, Math.min(2000, Number(limit) || 500));
  try {
    const rows = await db.all(
      `SELECT catalog_item_id, use_count
       FROM catalog_model_usage
       WHERE use_count > 0
       ORDER BY use_count DESC
       LIMIT ?`,
      [maxRows]
    );
    for (const r of rows || []) {
      const k = String(r?.catalog_item_id || '').toLowerCase();
      const c = Number(r?.use_count || 0);
      if (k && c > 0) counts.set(k, Math.max(counts.get(k) || 0, c));
    }
  } catch {
    // Table may not exist in minimal legacy DB fixtures
  }
  try {
    const liveRows = await db.all(
      `SELECT model_url, COUNT(*) AS cnt
       FROM sculpture_models
       WHERE COALESCE(model_url, '') != ''
       GROUP BY model_url
       ORDER BY cnt DESC
       LIMIT ?`,
      [maxRows]
    );
    /** @type {Map<string, number>} */
    const liveByCanonical = new Map();
    for (const r of liveRows || []) {
      const canonical = canonicalizeCatalogUsageKey({ modelUrl: r?.model_url || '' });
      const cnt = Number(r?.cnt || 0);
      if (canonical && cnt > 0) {
        liveByCanonical.set(canonical, (liveByCanonical.get(canonical) || 0) + cnt);
      }
    }
    for (const [k, cnt] of liveByCanonical.entries()) {
      counts.set(k, Math.max(counts.get(k) || 0, cnt));
    }
  } catch {
    // Ignore on minimal DB fixtures
  }
  return counts;
}

/**
 * Hydrates accurate `usageCount` onto a batch of returned catalog items by combining
 * `catalog_model_usage` with live counts from `sculpture_models` (so pre-existing placements
 * before `catalog_model_usage` existed are also reflected).
 */
export async function hydrateCatalogUsageCounts(db, items = [], { sort = 'relevance' } = {}) {
  if (!Array.isArray(items) || items.length === 0) return items;
  const keys = [];
  const urls = [];
  const keyByItemIdx = [];
  const urlByItemIdx = [];

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const key = canonicalizeCatalogUsageKey({ catalogItemId: it?.id || '', modelUrl: it?.modelUrl || '' });
    const rawUrl = String(it?.modelUrl || '').trim();
    const relPathUrl = rawUrl.replace(/^https?:\/\/[^/]+/i, '');
    keyByItemIdx[i] = key;
    urlByItemIdx[i] = [rawUrl, relPathUrl].filter(Boolean);
    if (key) keys.push(key);
    for (const u of urlByItemIdx[i]) urls.push(u);
  }

  const uniqueKeys = [...new Set(keys)];
  const uniqueUrls = [...new Set(urls)];
  /** @type {Map<string, number>} */
  const trackedByKey = new Map();
  /** @type {Map<string, number>} */
  const liveByKey = new Map();

  if (db && uniqueKeys.length > 0) {
    try {
      const placeholders = uniqueKeys.map(() => '?').join(', ');
      const rows = await db.all(
        `SELECT catalog_item_id, use_count FROM catalog_model_usage WHERE catalog_item_id IN (${placeholders})`,
        uniqueKeys
      );
      for (const r of rows || []) {
        const k = String(r?.catalog_item_id || '').toLowerCase();
        trackedByKey.set(k, Number(r?.use_count || 0));
      }
    } catch {
      // Ignore if table not yet migrated
    }
  }

  if (db && uniqueUrls.length > 0) {
    try {
      const placeholders = uniqueUrls.map(() => '?').join(', ');
      const rows = await db.all(
        `SELECT model_url, COUNT(*) AS cnt
         FROM sculpture_models
         WHERE model_url IN (${placeholders})
         GROUP BY model_url`,
        uniqueUrls
      );
      for (const r of rows || []) {
        const canonical = canonicalizeCatalogUsageKey({ modelUrl: r?.model_url || '' });
        const cnt = Number(r?.cnt || 0);
        if (canonical && cnt > 0) {
          liveByKey.set(canonical, (liveByKey.get(canonical) || 0) + cnt);
        }
      }
    } catch {
      // Ignore on minimal DB fixtures
    }
  }

  const hydrated = items.map((it, idx) => {
    const key = keyByItemIdx[idx];
    const tracked = trackedByKey.get(key) || 0;
    const live = liveByKey.get(key) || 0;
    const isUserModel = it?.source === 'my_models' || String(it?.id || '').startsWith('user_model:');
    const usageCount = isUserModel
      ? 1 + Math.max(tracked, live)
      : Math.max(Number(it?.usageCount || 0), tracked, live);
    return {
      ...it,
      usageCount
    };
  });
  if (String(sort || '').trim().toLowerCase() === 'most_used') {
    return hydrated
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => (b.item.usageCount || 0) - (a.item.usageCount || 0) || a.idx - b.idx)
      .map((x) => x.item);
  }
  return hydrated;
}

async function fetchJsonOrTextWithTimeout(
  url,
  fetchImpl = globalThis.fetch,
  timeoutMs = UPSTREAM_FETCH_TIMEOUT_MS
) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: controller?.signal,
      headers: { Accept: 'application/json, text/plain, */*' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function loadPixelsEntries(fetchImpl = globalThis.fetch) {
  const slot = indexCache.pixels;
  if (slot.entries && Date.now() - slot.loadedAt < CACHE_TTL_MS) return slot.entries;
  if (slot.promise) return slot.promise;

  slot.promise = (async () => {
    try {
      const txt = await fetchJsonOrTextWithTimeout(CATALOG_SOURCES.pixels.indexUrl, fetchImpl);
      const ids = JSON.parse(txt);
      if (Array.isArray(ids) && ids.length > 0) {
        slot.entries = ids
          .filter((id) => typeof id === 'string' && id.trim())
          .map(buildPixelsEntry);
        slot.loadedAt = Date.now();
        return slot.entries;
      }
    } catch {
      // Fall back to curated offline list
    }
    if (!slot.entries) {
      slot.entries = FALLBACK_PIXELS_IDS.map(buildPixelsEntry);
      slot.loadedAt = Date.now() - CACHE_TTL_MS + 60_000;
    }
    return slot.entries;
  })().finally(() => {
    slot.promise = null;
  });

  return slot.promise;
}

async function loadXeroEmojiEntries(fetchImpl = globalThis.fetch) {
  const slot = indexCache.xeroemoji;
  if (slot.entries && Date.now() - slot.loadedAt < CACHE_TTL_MS) return slot.entries;
  if (slot.promise) return slot.promise;

  slot.promise = (async () => {
    let topIds = null;
    try {
      const txt = await fetchJsonOrTextWithTimeout(CATALOG_SOURCES.xeroemoji.indexUrl, fetchImpl);
      const matches = [...txt.matchAll(/"([0-9a-f-]+)"/gi)].map((m) => m[1].toLowerCase());
      if (matches.length >= 50) {
        topIds = matches;
      }
    } catch {
      // Fall back to bundled top ids + xeroemoji package catalog
    }

    const seen = new Set();
    const ordered = [];
    const primaryIds = topIds || FALLBACK_XEROEMOJI_TOP_IDS;
    for (let i = 0; i < primaryIds.length; i += 1) {
      const k = normalizeXeroEmojiKey(primaryIds[i]);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      ordered.push(buildXeroEmojiEntry(k, i));
    }
    // Append remaining non-skin-tone Xero emojis from bundled xeroemoji library so any emoji keyword matches
    const lookup = getXeroLookup();
    let extraRank = ordered.length;
    for (const [file, meta] of lookup.entries()) {
      if (seen.has(file)) continue;
      if (/(?:1f3fb|1f3fc|1f3fd|1f3fe|1f3ff)/.test(file)) continue;
      seen.add(file);
      ordered.push(buildXeroEmojiEntry(meta.file, extraRank));
      extraRank += 1;
    }

    slot.entries = ordered;
    slot.loadedAt = topIds ? Date.now() : Date.now() - CACHE_TTL_MS + 60_000;
    return slot.entries;
  })().finally(() => {
    slot.promise = null;
  });

  return slot.promise;
}

const EMOJI_GLB_MEM_CACHE_MAX = 64;
const emojiGlbMemoryCache = new Map();

function readEmojiGlbFromMemory(file) {
  const hit = emojiGlbMemoryCache.get(file);
  if (!hit) return null;
  // Refresh LRU order
  emojiGlbMemoryCache.delete(file);
  emojiGlbMemoryCache.set(file, hit);
  return hit;
}

function writeEmojiGlbToMemory(file, bytes) {
  if (!file || !(bytes instanceof Uint8Array) || bytes.length === 0) return;
  if (emojiGlbMemoryCache.has(file)) emojiGlbMemoryCache.delete(file);
  emojiGlbMemoryCache.set(file, bytes);
  while (emojiGlbMemoryCache.size > EMOJI_GLB_MEM_CACHE_MAX) {
    const oldestKey = emojiGlbMemoryCache.keys().next().value;
    if (!oldestKey) break;
    emojiGlbMemoryCache.delete(oldestKey);
  }
}

export function resetCatalogCacheForTests() {
  for (const key of Object.keys(indexCache)) {
    indexCache[key] = { loadedAt: 0, entries: null, promise: null };
  }
  emojiGlbMemoryCache.clear();
}

function scoreSingleToken(tok, tokStem, entry) {
  const titleWords = entry._titleWords || [];
  const titleStems = entry._titleStems || [];
  const searchWords = entry._searchWords || [];
  const searchStems = entry._searchStems || [];
  const titleLower = entry._titleLower || '';
  const compactTitle = entry._compactTitle || '';

  let best = 0;
  let matchPos = -1;
  let matchKind = 'none';

  // 1. Title word exact / prefix / stem (highest relevance)
  for (let i = 0; i < titleWords.length; i += 1) {
    const w = titleWords[i];
    const st = titleStems[i] || w;
    if (w === tok) {
      const s = i === 0 ? 230 : 195;
      if (s > best) {
        best = s;
        matchPos = i;
        matchKind = 'exact';
      }
      break;
    }
    if (st === tokStem && tokStem.length >= 3) {
      const s = i === 0 ? 185 : 165;
      if (s > best) {
        best = s;
        matchPos = i;
        matchKind = 'stem';
      }
    }
    if (w.startsWith(tok)) {
      // Partial word prefix match (e.g., "drag" -> "dragon", "roc" -> "rocket")
      const coverage = Math.min(1, tok.length / Math.max(1, w.length));
      const s = (i === 0 ? 148 : 128) + Math.round(coverage * 48);
      if (s > best) {
        best = s;
        matchPos = i;
        matchKind = 'prefix';
      }
    } else if (tok.length >= 3 && st.startsWith(tokStem) && tokStem.length >= 3) {
      const coverage = Math.min(1, tokStem.length / Math.max(1, st.length));
      const s = (i === 0 ? 132 : 114) + Math.round(coverage * 36);
      if (s > best) {
        best = s;
        matchPos = i;
        matchKind = 'prefix';
      }
    }
  }

  // 2. Compound title match (e.g., "racecar" -> "Race Car", "campfire" -> "Camp Fire")
  if (best < 140 && tok.length >= 4 && compactTitle) {
    if (compactTitle === tok) {
      best = 215;
      matchPos = 0;
      matchKind = 'compound';
    } else if (compactTitle.startsWith(tok)) {
      best = Math.max(best, 145);
      if (matchPos === -1) matchPos = 0;
      matchKind = 'compound';
    } else if (compactTitle.includes(tok)) {
      best = Math.max(best, 105);
      matchKind = 'compound';
    }
  }

  // 3. Category / path / search words exact / stem / prefix
  if (best < 110) {
    for (let i = 0; i < searchWords.length; i += 1) {
      const w = searchWords[i];
      if (w === tok) {
        best = Math.max(best, 102);
        if (matchKind === 'none') matchKind = 'meta_exact';
        break;
      }
      if (w.startsWith(tok)) {
        const coverage = Math.min(1, tok.length / Math.max(1, w.length));
        const s = 66 + Math.round(coverage * 26);
        if (s > best) {
          best = s;
          if (matchKind === 'none') matchKind = 'meta_prefix';
        }
      }
    }
    if (best < 90 && tokStem.length >= 3) {
      for (let i = 0; i < searchStems.length; i += 1) {
        if (searchStems[i] === tokStem) {
          best = Math.max(best, 88);
          if (matchKind === 'none') matchKind = 'meta_stem';
          break;
        }
      }
    }
  }

  // 4. 1-edit Damerau-Levenshtein typo tolerance on title/category words (tokens >= 4 chars)
  if (best === 0 && tok.length >= 4) {
    for (let i = 0; i < titleWords.length; i += 1) {
      const w = titleWords[i];
      if (w.length >= 4 && isWithinOneEdit(tok, w)) {
        best = i === 0 ? 86 : 76;
        matchPos = i;
        matchKind = 'fuzzy';
        break;
      }
    }
    if (best === 0) {
      const catWords = entry._catWords || [];
      for (let i = 0; i < catWords.length; i += 1) {
        const w = catWords[i];
        if (w.length >= 4 && isWithinOneEdit(tok, w)) {
          best = 58;
          matchKind = 'fuzzy';
          break;
        }
      }
    }
  }

  // 5. Curated 3D synonym expansion (only when token has no direct match)
  if (best === 0 && tok.length >= 3) {
    const syns = SYNONYM_MAP.get(tok) || SYNONYM_MAP.get(tokStem);
    if (syns) {
      for (const syn of syns) {
        for (let i = 0; i < titleWords.length; i += 1) {
          const w = titleWords[i];
          if (w === syn) {
            best = 60;
            matchPos = i;
            matchKind = 'synonym';
            break;
          }
          if (w.startsWith(syn) && syn.length >= 4) {
            best = Math.max(best, 44);
            matchKind = 'synonym';
          }
        }
        if (best >= 60) break;
      }
    }
  }

  // 6. Mid-word substring fallback in title (strictly low weight so "car" puts Car >> Scarf)
  if (best === 0 && tok.length >= 3 && titleLower.includes(tok)) {
    best = 28;
    matchKind = 'substring';
  }

  return { score: best, pos: matchPos, kind: matchKind };
}

function scoreEntry(entry, queryLower, queryTokens, queryStems, compactQuery, usageCount = 0) {
  const titleLower = entry._titleLower || (entry.plainTitle || entry.title || '').toLowerCase();
  const rawLower = (entry.rawId || '').toLowerCase();
  const compactTitle = entry._compactTitle || '';

  // Exact emoji character match gets top priority
  if (entry.emoji && entry.emoji === queryLower.trim()) {
    return 1050;
  }

  let tokenScoreSum = 0;
  let matchedTokens = 0;
  let prevPos = -1;
  let inOrderHits = 0;
  let hasStrongMatch = false;

  for (let i = 0; i < queryTokens.length; i += 1) {
    const tok = queryTokens[i];
    if (!tok) continue;
    const tokStem = queryStems[i] || tok;
    const hit = scoreSingleToken(tok, tokStem, entry);
    if (hit.score <= 0) {
      return 0; // Require all search terms to match
    }
    tokenScoreSum += hit.score;
    matchedTokens += 1;
    if (hit.kind !== 'substring' && hit.kind !== 'synonym') {
      hasStrongMatch = true;
    }
    if (hit.pos >= 0) {
      if (prevPos >= 0 && hit.pos > prevPos) {
        inOrderHits += 1;
      }
      prevPos = hit.pos;
    }
  }

  if (queryTokens.length > 0 && matchedTokens < queryTokens.length) {
    return 0;
  }

  let score = tokenScoreSum;

  // Whole-phrase precision bonuses
  if (titleLower === queryLower || rawLower === queryLower) {
    score += 520;
  } else if (titleLower.startsWith(queryLower)) {
    const nextChar = titleLower.charAt(queryLower.length);
    const endsOnBoundary = !nextChar || /[^a-z0-9]/.test(nextChar);
    score += endsOnBoundary ? 320 : 250;
  } else if (compactQuery.length >= 4 && compactTitle === compactQuery) {
    score += 360;
  } else if (compactQuery.length >= 4 && compactTitle.startsWith(compactQuery)) {
    score += 210;
  } else if (` ${titleLower}`.includes(` ${queryLower}`)) {
    score += 185;
  }

  // Multi-word order bonus (e.g. "fire sword" matching "Fire Sword" in sequence)
  if (inOrderHits > 0) {
    score += inOrderHits * 55;
  }

  if (score <= 0) return 0;

  // Prefer cleaner, tighter titles when match quality is equal
  if (hasStrongMatch) {
    score += Math.max(0, 38 - titleLower.length * 0.65);
  } else {
    score += Math.max(0, 12 - titleLower.length * 0.35);
  }

  // Boost user's own created models when they match by name
  if (entry.source === 'my_models') {
    score += hasStrongMatch ? 125 : 40;
  }

  // Popularity boost based on actual placements (logarithmic so exact relevance stays king)
  if (usageCount > 0) {
    score += Math.min(60, Math.round(Math.log2(usageCount + 1) * 14));
  }

  if (entry.source === 'xeroemoji' && Number.isFinite(entry.rank)) {
    score += entry.rank < 500 ? Math.max(5, 42 - entry.rank * 0.08) : 0;
  }
  return score;
}

/**
 * Computes partial-completion autocomplete suggestions for the current search query.
 * Supports single partial words ("dr" -> "Dragon", "Drone"), multi-word partial completion
 * ("red b" -> "red banner", "wooden ch" -> "wooden chair"), and user-created model names.
 */
export function computeCatalogAutocompleteSuggestions({
  query = '',
  scoredHits = [],
  limit = 6
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];
  const queryLower = cleanQuery.toLowerCase();
  const rawTokens = cleanQuery.split(/\s+/).filter(Boolean);
  const lastTok = (rawTokens[rawTokens.length - 1] || '').toLowerCase();
  const prefixTokens = rawTokens.slice(0, -1).join(' ');
  const maxSuggestions = Math.max(1, Math.min(10, Number(limit) || 6));

  /** @type {Map<string, { text: string, score: number, matchCount: number, source: string, isMyModel: boolean }>} */
  const candidates = new Map();

  const addCandidate = (rawText, weight, source, isMyModel = false) => {
    const text = String(rawText || '').trim();
    if (!text) return;
    const key = text.toLowerCase();
    if (key === queryLower) return; // Don't suggest the exact string already typed
    const prev = candidates.get(key);
    if (prev) {
      prev.matchCount += 1;
      if (weight > prev.score) prev.score = weight;
      if (isMyModel) prev.isMyModel = true;
    } else {
      candidates.set(key, {
        text,
        score: weight,
        matchCount: 1,
        source: source || '',
        isMyModel: Boolean(isMyModel)
      });
    }
  };

  const scanCap = Math.min(scoredHits.length, 240);
  for (let i = 0; i < scanCap; i += 1) {
    const hit = scoredHits[i];
    const entry = hit?.entry;
    if (!entry) continue;
    const plainTitle = String(entry.plainTitle || entry.title || '').trim();
    const titleLower = entry._titleLower || plainTitle.toLowerCase();
    const isMyModel = entry.source === 'my_models';
    const baseWeight = (hit.score || 100) + (isMyModel ? 180 : 0);

    // 1. Full title starts with queryLower (e.g. "drag" -> "Dragon", "Dragon Egg")
    if (titleLower.startsWith(queryLower) && plainTitle.length <= 42) {
      addCandidate(plainTitle, baseWeight + 160 - plainTitle.length * 1.2, entry.source, isMyModel);
    }

    // 2. Single-word partial completion: complete the partial word cleanly (e.g. "roc" -> "Rocket")
    if (rawTokens.length === 1 && lastTok.length >= 1) {
      const words = entry._titleWords || [];
      for (let wIdx = 0; wIdx < words.length; wIdx += 1) {
        const w = words[wIdx];
        if (w.length > lastTok.length && w.startsWith(lastTok)) {
          addCandidate(
            toTitleCaseWord(w),
            baseWeight + (wIdx === 0 ? 140 : 95) - w.length,
            entry.source,
            isMyModel
          );
          // Also offer concise 2-word phrase starting at that word (e.g. "dragon egg", "coffee cup")
          if (wIdx + 1 < words.length) {
            const twoWord = `${toTitleCaseWord(w)} ${toTitleCaseWord(words[wIdx + 1])}`;
            if (twoWord.toLowerCase().startsWith(queryLower) && twoWord.length <= 32) {
              addCandidate(twoWord, baseWeight + 115 - twoWord.length, entry.source, isMyModel);
            }
          }
        }
      }
    } else if (rawTokens.length >= 2 && lastTok.length >= 1) {
      // 3. Multi-word partial completion: keep typed prefix words and complete the last word
      const words = entry._titleWords || [];
      for (const w of words) {
        if (w.length > lastTok.length && w.startsWith(lastTok)) {
          const completed = `${prefixTokens} ${toTitleCaseWord(w)}`.trim();
          addCandidate(completed, baseWeight + 145 - completed.length, entry.source, isMyModel);
        }
      }
      // Also include the full title if it starts with all prefix tokens
      if (titleLower.includes(queryLower) && plainTitle.length <= 42) {
        addCandidate(plainTitle, baseWeight + 110 - plainTitle.length, entry.source, isMyModel);
      }
    }
  }

  const ranked = [...candidates.values()]
    .sort((a, b) => {
      const aStarts = a.text.toLowerCase().startsWith(queryLower) ? 1 : 0;
      const bStarts = b.text.toLowerCase().startsWith(queryLower) ? 1 : 0;
      if (bStarts !== aStarts) return bStarts - aStarts;
      const aScore = a.score + Math.min(80, Math.log2(a.matchCount + 1) * 24);
      const bScore = b.score + Math.min(80, Math.log2(b.matchCount + 1) * 24);
      return bScore - aScore || a.text.length - b.text.length || a.text.localeCompare(b.text);
    })
    .slice(0, maxSuggestions);

  return ranked.map((item) => {
    const startsWithExact = item.text.toLowerCase().startsWith(queryLower);
    return {
      text: item.text,
      completionSuffix: startsWithExact ? item.text.slice(cleanQuery.length) : '',
      matchCount: item.matchCount,
      source: item.source,
      isMyModel: item.isMyModel
    };
  });
}

function attachApiOriginToItem(entry, apiOrigin = '', usageCount = 0) {
  const base = String(apiOrigin || '').replace(/\/$/, '');
  const modelUrl =
    (entry.source === 'xeroemoji' || entry.source === 'my_models') &&
    base &&
    entry.modelUrl.startsWith('/')
      ? `${base}${entry.modelUrl}`
      : entry.modelUrl;
  const resolvedUsage =
    entry.source === 'my_models'
      ? Math.max(1, Number(usageCount || entry.usageCount || 1))
      : Math.max(0, Number(usageCount || entry.usageCount || 0));
  return {
    id: entry.id,
    rawId: entry.rawId,
    source: entry.source,
    sourceName: entry.sourceName,
    repoUrl: entry.repoUrl || '',
    license: entry.license || '',
    title: entry.title,
    category: entry.category,
    emoji: entry.emoji || '',
    modelFormat: entry.modelFormat,
    modelUrl,
    previewImageUrl: entry.previewImageUrl || null,
    recommendedScale: entry.recommendedScale || 1,
    usageCount: resolvedUsage,
    ...(entry.isUserModel
      ? {
          isUserModel: true,
          parcelId: entry.parcelId || '',
          parcelName: entry.parcelName || ''
        }
      : {})
  };
}

function createSeededRng(seedStr) {
  let h = 2166136261 >>> 0;
  const s = String(seedStr || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let state = h || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRandomSample(list, count, rng) {
  if (!Array.isArray(list) || list.length === 0 || count <= 0) return [];
  const n = list.length;
  const take = Math.min(n, count);
  const chosenIndices = new Set();
  const out = [];
  let attempts = 0;
  while (out.length < take && attempts < take * 12) {
    attempts += 1;
    const idx = Math.floor(rng() * n);
    if (!chosenIndices.has(idx)) {
      chosenIndices.add(idx);
      out.push(list[idx]);
    }
  }
  if (out.length < take) {
    for (let i = 0; i < n && out.length < take; i += 1) {
      if (!chosenIndices.has(i)) {
        chosenIndices.add(i);
        out.push(list[i]);
      }
    }
  }
  return out;
}

function shuffleArrayInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function pickFeaturedFromList(list, preferredSubstrings, limit) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const picked = [];
  const seen = new Set();
  for (const needle of preferredSubstrings) {
    const low = needle.toLowerCase();
    const found = list.find(
      (item) =>
        !seen.has(item.id) &&
        (item.rawId.toLowerCase() === low ||
          item.rawId.toLowerCase().includes(low) ||
          item.title.toLowerCase().includes(low))
    );
    if (found) {
      seen.add(found.id);
      picked.push(found);
    }
  }
  if (picked.length < limit) {
    for (const item of list) {
      if (picked.length >= limit) break;
      if (!seen.has(item.id)) {
        seen.add(item.id);
        picked.push(item);
      }
    }
  }
  return picked;
}

function diversifyVariantHits(hits) {
  if (hits.length <= 2) return hits;
  const variantSeen = new Map();
  const adjusted = hits.map((h) => {
    const key = h.entry._baseVariantKey || h.entry.id;
    const count = variantSeen.get(key) || 0;
    variantSeen.set(key, count + 1);
    const penalty = count >= 2 ? (count - 1) * 140 : 0;
    return { entry: h.entry, score: h.score - penalty, rawScore: h.score };
  });
  adjusted.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
  return adjusted;
}

function lookupUsageCount(entry, usageCountsMap) {
  if (!usageCountsMap || typeof usageCountsMap.get !== 'function') return 0;
  const key = canonicalizeCatalogUsageKey({ catalogItemId: entry.id, modelUrl: entry.modelUrl });
  return Number(usageCountsMap.get(key) || 0);
}

function lookupEffectiveUsageCount(entry, usageCountsMap) {
  const raw = lookupUsageCount(entry, usageCountsMap);
  return entry?.source === 'my_models' ? 1 + raw : raw;
}

/**
 * Searches across Kenney 3D (CC0), Quaternius (CC0), NASA 3D (Public Domain),
 * Khronos PBR, KayKit 3D (CC0), BabylonJS 3D, Pixels Atlas, XeroEmoji Pile,
 * and (when signed in) the caller's own previously created models (`my_models`).
 */
export async function search3dAssetCatalog({
  query = '',
  source = 'all',
  sort = 'relevance',
  limit = 12,
  random = false,
  seed = '',
  apiOrigin = '',
  fetchImpl = globalThis.fetch,
  userModels = [],
  usageCounts = null
} = {}) {
  const normalizedSrc = String(source || '').toLowerCase();
  const isMyModelsOnly = normalizedSrc === 'my_models';
  const cleanSource = isMyModelsOnly
    ? 'my_models'
    : ACTIVE_CATALOG_SOURCE_IDS.includes(normalizedSrc)
      ? normalizedSrc
      : 'all';
  const normalizedSort = String(sort || '').trim().toLowerCase();
  const cleanSort =
    normalizedSort === 'most_used' || normalizedSort === 'popular' ? 'most_used' : 'relevance';
  const clampedLimit = Math.max(1, Math.min(40, Math.round(Number(limit) || 12)));
  const cleanQuery = String(query || '').trim();
  const queryLower = cleanQuery.toLowerCase();
  const queryTokens = queryLower
    .split(/[^a-z0-9\p{Extended_Pictographic}]+/u)
    .filter(Boolean);
  const queryStems = queryTokens.map(stemCatalogWord);
  const compactQuery = queryTokens.join('');
  const isRandomMode =
    cleanSort !== 'most_used' &&
    Boolean(random) &&
    String(random).toLowerCase() !== 'false' &&
    String(random) !== '0';

  const cleanUserModels = Array.isArray(userModels)
    ? userModels.map((m) => (m?._titleWords ? m : attachSearchFields(m)))
    : [];

  const wantedSources = isMyModelsOnly
    ? ['my_models']
    : cleanSource === 'all'
      ? [...ACTIVE_CATALOG_SOURCE_IDS]
      : [cleanSource];
  const manifestIdx = getManifestIndex();

  const loadedBySource = {
    my_models: cleanUserModels
  };
  await Promise.all(
    wantedSources.map(async (src) => {
      if (src === 'my_models') {
        loadedBySource.my_models = cleanUserModels;
      } else if (MANIFEST_SOURCE_IDS.includes(src)) {
        loadedBySource[src] = manifestIdx.bySource[src] || [];
      } else if (src === 'pixels') {
        loadedBySource.pixels = await loadPixelsEntries(fetchImpl);
      } else if (src === 'xeroemoji') {
        loadedBySource.xeroemoji = await loadXeroEmojiEntries(fetchImpl);
      }
    })
  );

  const totalCatalogCount =
    Object.entries(loadedBySource)
      .filter(([k]) => isMyModelsOnly || k !== 'my_models')
      .reduce((sum, [, list]) => sum + (Array.isArray(list) ? list.length : 0), 0) +
    (!isMyModelsOnly ? cleanUserModels.length : 0);

  const buildSourcesSummary = (scoredMap = null) => {
    const base = Object.values(CATALOG_SOURCES).map((s) => ({
      id: s.id,
      name: s.name,
      shortName: s.shortName,
      repo: s.repo,
      repoUrl: s.repoUrl,
      license: s.license || '',
      count: loadedBySource[s.id]?.length || 0,
      ...(scoredMap ? { matches: scoredMap[s.id]?.length || 0 } : {})
    }));
    base.push({
      id: MY_MODELS_SOURCE_META.id,
      name: MY_MODELS_SOURCE_META.name,
      shortName: MY_MODELS_SOURCE_META.shortName,
      repo: MY_MODELS_SOURCE_META.repo,
      repoUrl: MY_MODELS_SOURCE_META.repoUrl,
      license: MY_MODELS_SOURCE_META.license,
      count: cleanUserModels.length,
      ...(scoredMap ? { matches: scoredMap.my_models?.length || 0 } : {})
    });
    return base;
  };

  // Empty query + random mode -> return fresh random items balanced across requested sources
  if (!cleanQuery && isRandomMode) {
    const rng = seed ? createSeededRng(String(seed)) : Math.random;
    const perSourceBase = Math.floor(clampedLimit / wantedSources.length);
    let remainder = clampedLimit - perSourceBase * wantedSources.length;
    const shuffledSources = shuffleArrayInPlace([...wantedSources], rng);
    const chosen = [];
    const chosenIds = new Set();

    for (const src of shuffledSources) {
      const want = perSourceBase + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      const sample = pickRandomSample(loadedBySource[src] || [], want, rng);
      for (const item of sample) {
        if (!chosenIds.has(item.id)) {
          chosenIds.add(item.id);
          chosen.push(item);
        }
      }
    }

    if (chosen.length < clampedLimit) {
      const pool = wantedSources
        .flatMap((src) => loadedBySource[src] || [])
        .filter((item) => !chosenIds.has(item.id));
      for (const extra of pickRandomSample(pool, clampedLimit - chosen.length, rng)) {
        chosen.push(extra);
      }
    }

    shuffleArrayInPlace(chosen, rng);

    return {
      query: '',
      source: cleanSource,
      sort: cleanSort,
      randomized: true,
      totalMatches: totalCatalogCount,
      totalCatalogCount,
      suggestions: [],
      sources: buildSourcesSummary(),
      items: chosen
        .slice(0, clampedLimit)
        .map((e) => attachApiOriginToItem(e, apiOrigin, lookupUsageCount(e, usageCounts)))
    };
  }

  // Empty query -> return Most Used items or balanced featured picks across requested sources
  if (!cleanQuery) {
    if (isMyModelsOnly) {
      const orderedMyModels =
        cleanSort === 'most_used'
          ? [...cleanUserModels].sort(
              (a, b) =>
                lookupEffectiveUsageCount(b, usageCounts) -
                  lookupEffectiveUsageCount(a, usageCounts) ||
                a.title.localeCompare(b.title)
            )
          : cleanUserModels;
      return {
        query: '',
        source: 'my_models',
        sort: cleanSort,
        totalMatches: cleanUserModels.length,
        totalCatalogCount: cleanUserModels.length,
        suggestions: [],
        sources: buildSourcesSummary(),
        items: orderedMyModels
          .slice(0, clampedLimit)
          .map((e) => attachApiOriginToItem(e, apiOrigin, lookupUsageCount(e, usageCounts)))
      };
    }

    const featuredBySource = {
      kenney: ['tree', 'building', 'car', 'chair', 'lamp', 'bench', 'crate', 'rocket'],
      quaternius: ['alpaca', 'fox', 'tree', 'robot', 'dragon', 'sword', 'house', 'cat'],
      nasa: ['apollo', 'mars', 'voyager', 'hubble', 'iss', 'curiosity', 'shuttle', 'rover'],
      khronos: ['avocado', 'duck', 'lantern', 'boombox', 'damagedhelmet', 'waterbottle', 'fox'],
      kaykit: ['chest', 'torch', 'sword', 'banner', 'candle', 'barrel', 'table', 'pillar'],
      babylon: ['dragon', 'cannon', 'snowman', 'frostaxe', 'runesword', 'pumpkin', 'car', 'village'],
      pixels: [
        'acoustic_guitar',
        'arcade_machine',
        'bonsai_tree',
        'cactus',
        'dragon_egg',
        'rocket',
        'skateboard',
        'treasure_chest'
      ],
      xeroemoji: ['1f525', '1f680', '1f451', '1f48e', '1f308', '1f355', '1f47b', '1f3a8']
    };

    const buckets = [];
    for (const src of wantedSources) {
      const list = loadedBySource[src] || [];
      buckets.push(pickFeaturedFromList(list, featuredBySource[src] || [], clampedLimit));
    }

    const featuredMerged = [];
    let cursor = 0;
    while (featuredMerged.length < clampedLimit) {
      let addedAny = false;
      for (const b of buckets) {
        if (cursor < b.length && featuredMerged.length < clampedLimit) {
          featuredMerged.push(b[cursor]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      cursor += 1;
    }

    if (cleanSort === 'most_used') {
      const poolSources =
        cleanSource === 'all' && cleanUserModels.length > 0
          ? ['my_models', ...wantedSources]
          : wantedSources;
      const usedItems = [];
      const seenUsed = new Set();
      for (const src of poolSources) {
        for (const entry of loadedBySource[src] || []) {
          const eff = lookupEffectiveUsageCount(entry, usageCounts);
          if (eff > 0 && !seenUsed.has(entry.id)) {
            seenUsed.add(entry.id);
            usedItems.push({ entry, usageCount: eff });
          }
        }
      }
      usedItems.sort(
        (a, b) => b.usageCount - a.usageCount || a.entry.title.localeCompare(b.entry.title)
      );
      const chosenMostUsed = usedItems.slice(0, clampedLimit).map((x) => x.entry);
      const chosenIds = new Set(chosenMostUsed.map((e) => e.id));
      for (const fallbackEntry of featuredMerged) {
        if (chosenMostUsed.length >= clampedLimit) break;
        if (!chosenIds.has(fallbackEntry.id)) {
          chosenIds.add(fallbackEntry.id);
          chosenMostUsed.push(fallbackEntry);
        }
      }
      return {
        query: '',
        source: cleanSource,
        sort: 'most_used',
        totalMatches: totalCatalogCount,
        totalCatalogCount,
        suggestions: [],
        sources: buildSourcesSummary(),
        items: chosenMostUsed.map((e) =>
          attachApiOriginToItem(e, apiOrigin, lookupUsageCount(e, usageCounts))
        )
      };
    }

    return {
      query: '',
      source: cleanSource,
      sort: cleanSort,
      totalMatches: totalCatalogCount,
      totalCatalogCount,
      suggestions: [],
      sources: buildSourcesSummary(),
      items: featuredMerged.map((e) =>
        attachApiOriginToItem(e, apiOrigin, lookupUsageCount(e, usageCounts))
      )
    };
  }

  // Scored search across requested sources (always include user's own `my_models` in `all` mode!)
  const searchSources =
    cleanSource === 'all' && cleanUserModels.length > 0
      ? ['my_models', ...wantedSources]
      : wantedSources;

  const scoredBySource = {};
  let totalMatches = 0;
  let globalTopScore = 0;
  const allScoredHits = [];

  for (const src of searchSources) {
    const list = loadedBySource[src] || [];
    const hits = [];
    for (const entry of list) {
      const uCount = lookupUsageCount(entry, usageCounts);
      const sc = scoreEntry(entry, queryLower, queryTokens, queryStems, compactQuery, uCount);
      if (sc > 0) {
        hits.push({ entry, score: sc });
        if (sc > globalTopScore) globalTopScore = sc;
      }
    }
    hits.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
    const diversified = diversifyVariantHits(hits);
    totalMatches += diversified.length;
    scoredBySource[src] = diversified;
    for (let i = 0; i < Math.min(diversified.length, 48); i += 1) {
      allScoredHits.push(diversified[i]);
    }
  }

  allScoredHits.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
  const suggestions = computeCatalogAutocompleteSuggestions({
    query: cleanQuery,
    scoredHits: allScoredHits,
    limit: 6
  });

  // Relevance-gated cross-source interleaving so weak hits never beat strong matches,
  // while user's own matching `my_models` surface right at the top when searched by name.
  let chosen = [];
  if (cleanSort === 'most_used') {
    const strongFloor = Math.max(95, globalTopScore * 0.35);
    const taken = new Set();
    const rankedByUsage = searchSources
      .flatMap((src) => scoredBySource[src] || [])
      .filter((h) => {
        if (taken.has(h.entry.id)) return false;
        taken.add(h.entry.id);
        return true;
      })
      .map((h) => ({
        entry: h.entry,
        score: h.score,
        isStrong: h.score >= strongFloor ? 1 : 0,
        usageCount: lookupEffectiveUsageCount(h.entry, usageCounts)
      }))
      .sort(
        (a, b) =>
          b.isStrong - a.isStrong ||
          b.usageCount - a.usageCount ||
          b.score - a.score ||
          a.entry.title.localeCompare(b.entry.title)
      );
    chosen = rankedByUsage.slice(0, clampedLimit).map((h) => h.entry);
  } else if (cleanSource === 'all') {
    const taken = new Set();

    // 1. Surface strong matches from the user's own models first (up to 3 slots)
    const myHits = scoredBySource.my_models || [];
    const myFloor = Math.max(80, globalTopScore * 0.42);
    for (let i = 0; i < Math.min(myHits.length, 3) && chosen.length < clampedLimit; i += 1) {
      if (myHits[i].score >= myFloor && !taken.has(myHits[i].entry.id)) {
        taken.add(myHits[i].entry.id);
        chosen.push(myHits[i].entry);
      }
    }

    // 2. Interleave high-relevance matching public repositories (>= 58% of top score)
    const minInterleaveScore = globalTopScore * 0.58;
    const publicQueues = wantedSources
      .map((src) => scoredBySource[src] || [])
      .filter((q) => q.length > 0 && q[0].score >= minInterleaveScore)
      .sort((a, b) => b[0].score - a[0].score);

    for (let round = 0; round < 2 && chosen.length < clampedLimit; round += 1) {
      for (const q of publicQueues) {
        if (round < q.length && chosen.length < clampedLimit) {
          const hit = q[round];
          if (hit.score >= minInterleaveScore && !taken.has(hit.entry.id)) {
            taken.add(hit.entry.id);
            chosen.push(hit.entry);
          }
        }
      }
    }

    // 3. Fill remaining slots strictly by global relevance score
    if (chosen.length < clampedLimit) {
      const rest = searchSources
        .flatMap((src) => scoredBySource[src] || [])
        .filter((h) => !taken.has(h.entry.id))
        .sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
      for (const hit of rest) {
        if (chosen.length >= clampedLimit) break;
        taken.add(hit.entry.id);
        chosen.push(hit.entry);
      }
    }
  } else {
    chosen = (scoredBySource[cleanSource] || []).slice(0, clampedLimit).map((h) => h.entry);
  }

  return {
    query: cleanQuery,
    source: cleanSource,
    sort: cleanSort,
    totalMatches,
    totalCatalogCount,
    suggestions,
    sources: buildSourcesSummary(scoredBySource),
    items: chosen.map((e) => attachApiOriginToItem(e, apiOrigin, lookupUsageCount(e, usageCounts)))
  };
}

/**
 * Extracts a XeroEmoji ID if a URL or catalogItemId references our dynamic 3D emoji GLB route.
 */
export function extractCatalogEmojiId({ catalogItemId = '', modelUrl = '' } = {}) {
  const cid = String(catalogItemId || '').trim();
  if (/^xeroemoji:/i.test(cid)) {
    const key = normalizeXeroEmojiKey(cid.slice(10));
    if (key && /^[0-9a-f]{2,8}(?:-[0-9a-f]{2,8})*$/i.test(key)) return key;
  }
  const url = String(modelUrl || '').trim();
  const match = url.match(/\/api\/catalog\/emoji\/([0-9a-f-]+)(?:\.glb)?(?:[?#].*)?$/i);
  if (match) {
    const key = normalizeXeroEmojiKey(match[1]);
    if (key && /^[0-9a-f]{2,8}(?:-[0-9a-f]{2,8})*$/i.test(key)) return key;
  }
  return '';
}

/**
 * Resolves a `catalogItemId` (e.g., `kenney:blaster/blaster-a`, `quaternius:animals_pack/Alpaca`,
 * `nasa:...`, `khronos:Avocado/glTF-Binary/Avocado`, `kaykit:banner_blue.gltf`,
 * `babylon:pirateFort/cannon`, `pixels:acoustic_guitar`, `xeroemoji:1f525`,
 * or `user_model:<sculptureId>`) into its canonical modelUrl, title, and metadata.
 */
export function resolveCatalogItemReference({ catalogItemId = '', apiOrigin = '' } = {}) {
  const raw = String(catalogItemId || '').trim();
  if (!raw || !raw.includes(':')) return null;
  const colonIdx = raw.indexOf(':');
  const source = raw.slice(0, colonIdx).toLowerCase();
  const itemId = raw.slice(colonIdx + 1).trim();
  if (!itemId) return null;

  if (MANIFEST_SOURCE_IDS.includes(source)) {
    const manifestIdx = getManifestIndex();
    const matched = manifestIdx.byFullId.get(`${source}:${itemId}`.toLowerCase());
    if (!matched) return null;
    return attachApiOriginToItem(matched, apiOrigin);
  }
  if (source === 'pixels') {
    if (!/^[a-zA-Z0-9._-]+$/.test(itemId)) return null;
    return attachApiOriginToItem(buildPixelsEntry(itemId), apiOrigin);
  }
  if (source === 'xeroemoji') {
    const key = normalizeXeroEmojiKey(itemId);
    if (!key || !/^[0-9a-f]{2,8}(?:-[0-9a-f]{2,8})*$/i.test(key)) return null;
    return attachApiOriginToItem(buildXeroEmojiEntry(key, 0, apiOrigin), apiOrigin);
  }
  if (source === 'user_model') {
    if (!/^[a-zA-Z0-9._-]{2,128}$/.test(itemId)) return null;
    const base = String(apiOrigin || '').replace(/\/$/, '');
    const modelPath = `/api/sculptures/${encodeURIComponent(itemId)}/model.glb`;
    return {
      id: `user_model:${itemId}`,
      rawId: itemId,
      source: 'my_models',
      sourceName: MY_MODELS_SOURCE_META.name,
      repoUrl: '',
      license: MY_MODELS_SOURCE_META.license,
      title: '',
      category: 'my-model',
      emoji: '',
      modelFormat: 'glb',
      modelUrl: base ? `${base}${modelPath}` : modelPath,
      previewImageUrl: null,
      recommendedScale: 1,
      isUserModel: true
    };
  }
  return null;
}

function hasValidPngSignature(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function hasValidGlbSignature(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.length >= 20 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  );
}

/**
 * Builds a real glTF 2.0 binary (.glb) for a XeroEmoji ID by fetching its crisp PNG
 * from GitHub raw (primary, immune to jsDelivr's 50 MB repo cap) with automatic jsDelivr
 * CDN fallbacks, packaging it with buildEmojiGlbFromPngBytes, and supporting in-memory +
 * persistent R2/edge caching so repeat validations & placements are instantaneous.
 *
 * @param {string} rawEmojiId
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   readCachedGlb?: ((emojiId: string) => Promise<Uint8Array | null>) | null,
 *   writeCachedGlb?: ((emojiId: string, bytes: Uint8Array) => Promise<void> | void) | null,
 *   useMemoryCache?: boolean
 * }} [options]
 */
export async function buildCatalogEmojiGlb(
  rawEmojiId,
  {
    fetchImpl = globalThis.fetch,
    readCachedGlb = null,
    writeCachedGlb = null,
    useMemoryCache = fetchImpl === globalThis.fetch
  } = {}
) {
  const key = normalizeXeroEmojiKey(rawEmojiId);
  if (!key || !/^[0-9a-f]{2,8}(?:-[0-9a-f]{2,8})*$/i.test(key)) {
    throw new Error('Invalid XeroEmoji ID.');
  }
  const lookup = getXeroLookup();
  const meta = lookup.get(key);
  const file = meta?.file || key;
  const candidatePngUrls = buildXeroEmojiAssetUrls(file, 'png');
  if (meta?.pngUrl && !candidatePngUrls.includes(meta.pngUrl)) {
    candidatePngUrls.unshift(meta.pngUrl);
  }
  const pngUrl = candidatePngUrls[0];
  const svgUrl = meta?.svgUrl || buildXeroEmojiAssetUrls(file, 'svg')[0];
  const title = meta?.name
    ? meta.name
        .split(/[\s\-_]+/)
        .filter(Boolean)
        .map(toTitleCaseWord)
        .join(' ')
    : `Emoji ${file}`;

  // Layer 1: Isolate in-memory LRU cache (eliminates back-to-back validate + create double-fetches)
  if (useMemoryCache) {
    const memHit = readEmojiGlbFromMemory(file);
    if (hasValidGlbSignature(memHit)) {
      return {
        bytes: memHit,
        emojiId: file,
        title,
        emoji: meta?.emoji || '',
        pngUrl,
        svgUrl,
        cacheHit: 'memory'
      };
    }
  }

  // Layer 2: Persistent R2 / external binary cache
  if (typeof readCachedGlb === 'function') {
    try {
      const cached = await readCachedGlb(file);
      const cachedBytes = cached instanceof Uint8Array ? cached : cached ? new Uint8Array(cached) : null;
      if (hasValidGlbSignature(cachedBytes)) {
        if (useMemoryCache) writeEmojiGlbToMemory(file, cachedBytes);
        return {
          bytes: cachedBytes,
          emojiId: file,
          title,
          emoji: meta?.emoji || '',
          pngUrl,
          svgUrl,
          cacheHit: 'r2'
        };
      }
    } catch {
      // Cache miss or transient R2 read error — proceed to origin fetch
    }
  }

  // Layer 3: Multi-origin PNG fetch (GitHub raw primary -> cdn.jsdelivr.net -> fastly.jsdelivr.net)
  let pngBytes = null;
  let resolvedPngUrl = pngUrl;
  let lastStatus = 0;
  let lastNetworkErr = null;

  for (const candidateUrl of candidatePngUrls) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const res = await fetchImpl(candidateUrl, {
        redirect: 'follow',
        signal: controller?.signal,
        headers: {
          Accept: 'image/png,image/*;q=0.8,*/*;q=0.5',
          'User-Agent': 'SPRAY.LAND/1.0 (+https://spray.land)'
        }
      });
      if (!res || !res.ok) {
        lastStatus = Number(res?.status || 0);
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!hasValidPngSignature(bytes)) {
        lastStatus = 502;
        continue;
      }
      pngBytes = bytes;
      resolvedPngUrl = candidateUrl;
      break;
    } catch (err) {
      lastNetworkErr = err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!pngBytes) {
    if (lastStatus > 0) {
      throw new Error(`Could not fetch XeroEmoji artwork (${lastStatus}).`);
    }
    throw new Error(
      lastNetworkErr?.message
        ? `Could not fetch XeroEmoji artwork (${lastNetworkErr.message}).`
        : 'Could not fetch XeroEmoji artwork.'
    );
  }

  const glbBytes = buildEmojiGlbFromPngBytes(pngBytes, {
    emojiId: file,
    title
  });
  if (useMemoryCache) {
    writeEmojiGlbToMemory(file, glbBytes);
  }
  if (typeof writeCachedGlb === 'function') {
    try {
      await Promise.resolve(writeCachedGlb(file, glbBytes)).catch(() => {});
    } catch {
      // Never fail placement on background cache write
    }
  }
  return {
    bytes: glbBytes,
    emojiId: file,
    title,
    emoji: meta?.emoji || '',
    pngUrl: resolvedPngUrl,
    svgUrl,
    cacheHit: 'origin'
  };
}
