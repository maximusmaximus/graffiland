import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LAND_VOLUME_LIMITS } from '../shared/constants.mjs';
import { buildPublishArtFingerprint } from '../shared/abuseGuard.mjs';
import { CUSTOM_MODEL_MAX_BYTES, MAX_CUSTOM_MODEL_TEXTURES, MAX_CUSTOM_MODEL_TRIANGLES } from '../shared/model3d.mjs';
import { MAX_ARTWORK_SCALE } from '../shared/sculpturePlacement.mjs';
import {
  buildDefaultDropDescription,
  buildDraftModelPreviewSculpture,
  computeAutoScaleToLandFraction,
  computeInitialDropLandAndModel,
  computeMaxSquareLandDimensions,
  computeShrunkLandToClearOverlaps,
  computeTightLandForModel,
  findNearestOpenLandSpot,
  pickDroppedModelFile,
  suggestModelTitleFromFilename,
  validateDropArtworkTitle,
  validateDropDescription,
  validateDroppedModelFileBytes
} from '../client/src/utils/desktopModelDrop.js';

function buildMinimalGlb({
  min = [0, 0, 0],
  max = [2, 2, 2],
  includeBounds = true,
  indexCount = 3,
  textureCount = 0
} = {}) {
  const posAccessor = {
    bufferView: 0,
    componentType: 5126,
    count: 3,
    type: 'VEC3',
    ...(includeBounds ? { min, max } : {})
  };
  const accessors = [posAccessor];
  const primitive = { attributes: { POSITION: 0 }, mode: 4 };
  if (indexCount > 3) {
    accessors.push({ componentType: 5125, count: indexCount, type: 'SCALAR' });
    primitive.indices = 1;
  }
  const textures = Array.from({ length: textureCount }, (_, i) => ({ source: i }));
  const jsonObj = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [primitive] }],
    accessors,
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
    ...(textureCount > 0 ? { textures } : {})
  };
  const enc = new TextEncoder();
  let jsonBytes = enc.encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }
  const binBytes = new Uint8Array(36);
  const f32 = new Float32Array(binBytes.buffer);
  f32.set([min[0], min[1], min[2], max[0], min[1], min[2], max[0], max[1], max[2]]);

  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  // 'glTF' magic
  out.set([0x67, 0x6c, 0x54, 0x46], 0);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  // JSON chunk
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  // BIN chunk
  const binOff = 20 + jsonBytes.length;
  dv.setUint32(binOff, binBytes.length, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  out.set(binBytes, binOff + 8);
  return out;
}

const SAMPLE_OBJ = new TextEncoder().encode(
  ['v 0 0 0', 'v 2 0 0', 'v 2 3 0', 'v 0 3 1', 'f 1 2 3', 'f 1 3 4'].join('\n')
);

const SAMPLE_STL_ASCII = new TextEncoder().encode(
  [
    'solid tri',
    '  facet normal 0 0 1',
    '    outer loop',
    '      vertex 0 0 0',
    '      vertex 4 0 0',
    '      vertex 0 2 2',
    '    endloop',
    '  endfacet',
    'endsolid tri'
  ].join('\n')
);

const SAMPLE_PLY_ASCII = new TextEncoder().encode(
  [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'element face 1',
    'property list uchar int vertex_indices',
    'end_header',
    '0 0 0',
    '1 0 0',
    '0 2 1',
    '3 0 1 2'
  ].join('\n')
);

function buildEmbeddedGltf({ bufferUri = 'data:application/octet-stream;base64,AAAA', imageUri = '' } = {}) {
  const doc = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 2] }],
    buffers: [{ byteLength: 36, uri: bufferUri }],
    ...(imageUri ? { images: [{ uri: imageUri }] } : {})
  };
  return new TextEncoder().encode(JSON.stringify(doc));
}

test('validateDroppedModelFileBytes accepts all 5 official formats (.glb, .gltf, .obj, .stl, .ply)', () => {
  const cases = [
    ['sculpture.glb', 'model/gltf-binary', buildMinimalGlb()],
    ['embedded.gltf', 'model/gltf+json', buildEmbeddedGltf()],
    ['statue.obj', 'model/obj', SAMPLE_OBJ],
    ['monument.stl', 'model/stl', SAMPLE_STL_ASCII],
    ['scan.ply', 'application/x-ply', SAMPLE_PLY_ASCII]
  ];
  for (const [fileName, mimeType, bytes] of cases) {
    const res = validateDroppedModelFileBytes({ fileName, mimeType, bytes });
    assert.equal(res.ok, true, `${fileName} should validate cleanly (got: ${res.error})`);
    assert.ok(res.bbox.width > 0 && res.bbox.height > 0 && res.bbox.depth > 0);
  }
});

test('validateDroppedModelFileBytes enforces file size, unsupported formats, mismatches, external .bin, bbox & budgets', () => {
  assert.equal(
    validateDroppedModelFileBytes({ fileName: 'empty.glb', bytes: new Uint8Array(0) }).code,
    'empty_file'
  );

  const tooBig = new Uint8Array(CUSTOM_MODEL_MAX_BYTES + 16);
  assert.equal(
    validateDroppedModelFileBytes({ fileName: 'huge.glb', bytes: tooBig }).code,
    'file_too_large'
  );

  const fbx = validateDroppedModelFileBytes({ fileName: 'mesh.fbx', bytes: new Uint8Array(32) });
  assert.equal(fbx.ok, false);
  assert.equal(fbx.code, 'unsupported_format');
  assert.match(fbx.error, /\.GLB/);

  const mismatch = validateDroppedModelFileBytes({ fileName: 'fake.glb', bytes: SAMPLE_OBJ });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'format_mismatch');

  const splitGltf = validateDroppedModelFileBytes({
    fileName: 'scene.gltf',
    bytes: buildEmbeddedGltf({ bufferUri: 'scene.bin' })
  });
  assert.equal(splitGltf.ok, false);
  assert.equal(splitGltf.code, 'external_gltf_buffer');

  const extTexGltf = validateDroppedModelFileBytes({
    fileName: 'textured.gltf',
    bytes: buildEmbeddedGltf({ imageUri: 'albedo.png' })
  });
  assert.equal(extTexGltf.ok, true);
  assert.equal(extTexGltf.warnings.length, 1);

  const noBbox = validateDroppedModelFileBytes({
    fileName: 'nobounds.glb',
    bytes: buildMinimalGlb({ includeBounds: false })
  });
  assert.equal(noBbox.ok, false);
  assert.equal(noBbox.code, 'missing_bbox');

  const tooManyTris = validateDroppedModelFileBytes({
    fileName: 'dense.glb',
    bytes: buildMinimalGlb({ indexCount: (MAX_CUSTOM_MODEL_TRIANGLES + 10) * 3 })
  });
  assert.equal(tooManyTris.ok, false);
  assert.equal(tooManyTris.code, 'triangle_budget_exceeded');

  const tooManyTex = validateDroppedModelFileBytes({
    fileName: 'heavy_tex.glb',
    bytes: buildMinimalGlb({ textureCount: MAX_CUSTOM_MODEL_TEXTURES + 1 })
  });
  assert.equal(tooManyTex.ok, false);
  assert.equal(tooManyTex.code, 'texture_budget_exceeded');

  const planetary = validateDroppedModelFileBytes({
    fileName: 'giant.glb',
    bytes: buildMinimalGlb({ min: [0, 0, 0], max: [200000, 200000, 200000] })
  });
  assert.equal(planetary.ok, false);
  assert.equal(planetary.code, 'native_scale_too_large');
});

test('pickDroppedModelFile detects split .gltf + .bin and reports ignored extras', () => {
  const split = pickDroppedModelFile([{ name: 'model.gltf' }, { name: 'model.bin' }]);
  assert.ok(split.error);
  assert.match(split.error, /GLB/i);

  const objMtl = pickDroppedModelFile([{ name: 'rock.mtl' }, { name: 'rock.obj' }]);
  assert.equal(objMtl.error, null);
  assert.equal(objMtl.file.name, 'rock.obj');
  assert.match(objMtl.notice, /MTL/i);
});

test('computeInitialDropLandAndModel auto-scales to 50% of max land size and fits inside boundary', () => {
  const maxLand = computeMaxSquareLandDimensions(LAND_VOLUME_LIMITS);
  assert.equal(maxLand.widthMeters, 70);
  assert.equal(maxLand.depthMeters, 70);
  assert.equal(maxLand.heightMeters, 102);

  // 1x1x1 cube -> ~35m (50% of 70m) inside 70x70x70m land
  const cubeDrop = computeInitialDropLandAndModel({
    bbox: { width: 1, height: 1, depth: 1 },
    centerLat: 36.1147,
    centerLng: -115.1728
  });
  assert.equal(cubeDrop.fit.fits, true);
  assert.equal(cubeDrop.draftLand.widthMeters, 70);
  assert.equal(cubeDrop.draftLand.depthMeters, 70);
  assert.ok(cubeDrop.modelTransform.scale > 34.5 && cubeDrop.modelTransform.scale <= 35.1);

  // Tall 2x10x2 tower -> height capped at 50% of 102m = ~51m (scale ~5.1x)
  const towerDrop = computeInitialDropLandAndModel({
    bbox: { width: 2, height: 10, depth: 2 },
    centerLat: 36.1147,
    centerLng: -115.1728
  });
  assert.equal(towerDrop.fit.fits, true);
  assert.ok(towerDrop.scaleInfo.scaledDimensions.heightMeters <= 51.1);
  assert.ok(towerDrop.scaleInfo.scaledDimensions.heightMeters >= 50.5);

  // Huge millimeter STL (10000 x 5000 x 10000) -> auto-scaled down cleanly to ~35m
  const mmDrop = computeInitialDropLandAndModel({
    bbox: { width: 10000, height: 5000, depth: 10000 },
    centerLat: 36.1147,
    centerLng: -115.1728
  });
  assert.equal(mmDrop.fit.fits, true);
  assert.ok(mmDrop.scaleInfo.scaledDimensions.widthMeters <= 35.1);

  // Tiny 0.1m model -> clamped to MAX_ARTWORK_SCALE (60x) without exceeding limits
  const tinyDrop = computeInitialDropLandAndModel({
    bbox: { width: 0.1, height: 0.1, depth: 0.1 },
    centerLat: 36.1147,
    centerLng: -115.1728
  });
  assert.equal(tinyDrop.modelTransform.scale, MAX_ARTWORK_SCALE);
  assert.equal(tinyDrop.scaleInfo.clampedToMax, true);
  assert.equal(tinyDrop.fit.fits, true);

  // Fractional helper works for custom land sizes too
  const halfSmall = computeAutoScaleToLandFraction({
    bbox: { width: 2, height: 2, depth: 2 },
    parcelVolume: { widthMeters: 20, depthMeters: 20, heightMeters: 20 },
    fraction: 0.5
  });
  assert.ok(halfSmall.scale > 4.9 && halfSmall.scale <= 5.0);
});

test('overlap recovery helpers move or shrink dropped land clear of existing parcels', () => {
  const existing = [
    {
      centerLat: 36.1147,
      centerLng: -115.1728,
      widthMeters: 20,
      depthMeters: 20,
      heightMeters: 18,
      rotationDeg: 0
    }
  ];
  const open = findNearestOpenLandSpot({
    centerLat: 36.1147,
    centerLng: -115.1728,
    widthMeters: 70,
    depthMeters: 70,
    heightMeters: 30,
    existingVolumes: existing
  });
  assert.ok(open && open.distanceMeters > 0);

  // Drop offset 25m north of neighbor (70m box overlaps neighbor edge, shrinking clears it!)
  const shrunk = computeShrunkLandToClearOverlaps({
    centerLat: 36.1147 + 25 / 111320,
    centerLng: -115.1728,
    widthMeters: 70,
    depthMeters: 70,
    heightMeters: 30,
    existingVolumes: existing
  });
  assert.ok(shrunk && shrunk.widthMeters < 70 && shrunk.widthMeters >= 20);

  const tight = computeTightLandForModel({
    bbox: { width: 5, height: 4, depth: 3 },
    modelTransform: { scale: 2, yaw: 0, pitch: 0, roll: 0, dy: 0 },
    paddingMultiplier: 2
  });
  assert.equal(tight.widthMeters, 20);
  assert.equal(tight.depthMeters, 12);
});

test('title/description helpers, draft preview sculpture, and local base64 dedupe fingerprint', () => {
  assert.equal(suggestModelTitleFromFilename('cool_neon-dragon_v2.glb'), 'cool neon dragon v2');
  assert.equal(suggestModelTitleFromFilename('a.obj', 'obj'), '3D OBJ Model');
  assert.equal(validateDropArtworkTitle('Neon Dragon').ok, true);
  assert.equal(validateDropArtworkTitle('ab').ok, false);
  assert.equal(validateDropDescription('').ok, true);
  assert.match(buildDefaultDropDescription('stl', 'Cyber Plaza'), /\.STL.*Cyber Plaza/);

  const preview = buildDraftModelPreviewSculpture({
    draft: {
      id: 'draft-1',
      centerLat: 36.11,
      centerLng: -115.17,
      widthMeters: 70,
      depthMeters: 70,
      heightMeters: 70,
      rotationDeg: 45
    },
    stagedModel: {
      id: 'drop-1',
      format: 'glb',
      inlineBase64: 'Z2xURg==',
      suggestedTitle: 'Dragon',
      bbox: { width: 1, height: 1, depth: 1 },
      transform: { scale: 35, dx: 2, dy: 1, dz: -3, yaw: 90, pitch: 0, roll: 0 }
    },
    fitsBoundary: true
  });
  assert.equal(preview.isPendingPreview, true);
  assert.equal(preview.isDraftModelPreview, true);
  assert.equal(preview.draftParcelVolume.rotationDeg, 45);
  assert.equal(preview.anchorOffset.scale, 35);

  const fpA = buildPublishArtFingerprint({ modelBase64: 'AAAA'.repeat(100) });
  const fpB = buildPublishArtFingerprint({ modelBase64: 'BBBB'.repeat(100) });
  assert.ok(fpA.startsWith('b64:'));
  assert.notEqual(fpA, fpB);
});

test('UI and 3D map wiring contracts stay intact', () => {
  const root = process.cwd();
  const mapSrc = fs.readFileSync(path.join(root, 'client/src/components/MapView3D.jsx'), 'utf8');
  const hubSrc = fs.readFileSync(path.join(root, 'client/src/components/DesktopHub.jsx'), 'utf8');
  const layerSrc = fs.readFileSync(path.join(root, 'client/src/utils/map3dSculptureLayer.js'), 'utf8');
  const celebSrc = fs.readFileSync(
    path.join(root, 'client/src/components/DesktopPlacementCelebrationModal.jsx'),
    'utf8'
  );

  assert.match(mapSrc, /map3d-model-drop-overlay/);
  assert.match(mapSrc, /map3d-model-loading-overlay/);
  assert.match(mapSrc, /onDropModelFiles/);
  assert.match(hubSrc, /stagedDroppedModelRef\.current\?\.phase === 'name'/);
  assert.match(hubSrc, /alreadyMintedParcel/);
  assert.match(hubSrc, /DesktopPlacementCelebrationModal/);
  assert.match(layerSrc, /buildSculptureAssetSignature/);
  assert.match(layerSrc, /sc\.draftParcelVolume/);
  assert.match(celebSrc, /PublishCelebrationBurst/);
  assert.match(celebSrc, /LandIsometricPreview/);
});
