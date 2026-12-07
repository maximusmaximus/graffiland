import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  buildPlacementItemFromSculpture,
  checkStrictNonAffectingPlacement,
  evaluateModelFitInParcel,
  findAutoFitPlacementInParcel,
  scaleVoxelsUniformly
} from '../shared/sculpturePlacement.mjs';
import { sanitizeVoxels, validatePublishPayload } from '../server/services/moderation.mjs';
import { evaluateMobileModelPlacementGate } from '../client/src/utils/modelPlacementGate.js';
import worker from '../worker/src/index.js';

const ROOT = path.resolve(process.cwd());
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/15E148';

function makePolEvidence(lat, lng) {
  const now = Date.now();
  return {
    cameraFrames: 8,
    gyroSamples: 14,
    opticalFlowCorrelation: 0.9,
    horizonLuminance: 138,
    visualDHash: '1a2b3c4d5e6f7890',
    ambientPalette: ['#00f5d4', '#1a2b4c'],
    cameraFacingMode: 'environment',
    cameraResolution: '1920x1080',
    sculptDurationMs: 9000,
    sceneCoveragePct: 100,
    gpsSamples: [
      { lat, lng, t: now - 3500 },
      { lat: lat + 0.000005, lng: lng + 0.000005, t: now - 400 }
    ]
  };
}

describe('In-Person Auto-Fit Placement, Strict Separation of 3D Models vs Drawing & Non-Affecting Model Sizing', () => {
  describe('1. Pure non-affecting placement & auto-fit geometry solver', () => {
    const parcelVolume = {
      centerLat: 37.7749,
      centerLng: -122.4194,
      widthMeters: 10,
      depthMeters: 10,
      heightMeters: 10,
      rotationDeg: 0
    };

    const existingSculpture = buildPlacementItemFromSculpture(
      {
        id: 'existing-1',
        title: 'Center Statue',
        lat: 37.7749,
        lng: -122.4194,
        modelType: 'custom-3d',
        meshStats: { bbox: { width: 2, height: 2, depth: 2 } },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, scale: 1 }
      },
      parcelVolume
    );

    test('checkStrictNonAffectingPlacement detects overlap, out-of-bounds, and oversized items without mutating existing items', () => {
      const beforeExisting = JSON.stringify(existingSculpture);

      // Overlapping at (0, 0)
      const overlapCand = {
        ...existingSculpture,
        id: 'cand-overlap',
        title: 'New Model',
        dx: 0.2,
        dz: 0.1
      };
      const overlapRes = checkStrictNonAffectingPlacement({
        parcelVolume,
        candidate: overlapCand,
        existingItems: [existingSculpture],
        landName: 'Twin Palms'
      });
      assert.equal(overlapRes.ok, false);
      assert.equal(overlapRes.reason, 'intersects_existing_item');
      assert.deepEqual(overlapRes.collidingIds, ['existing-1']);
      assert.match(overlapRes.message, /Center Statue/);

      // Extending outside land boundary
      const outCand = {
        ...existingSculpture,
        id: 'cand-out',
        dx: 6.5,
        dz: 0
      };
      const outRes = checkStrictNonAffectingPlacement({
        parcelVolume,
        candidate: outCand,
        existingItems: [existingSculpture],
        landName: 'Twin Palms'
      });
      assert.equal(outRes.ok, false);
      assert.equal(outRes.reason, 'outside_land_bounds');

      // Exceeds land size
      const giantCand = {
        ...existingSculpture,
        id: 'cand-giant',
        baseWidth: 25,
        baseHeight: 25,
        baseDepth: 25,
        scale: 1
      };
      const giantRes = checkStrictNonAffectingPlacement({
        parcelVolume,
        candidate: giantCand,
        existingItems: [existingSculpture],
        landName: 'Twin Palms'
      });
      assert.equal(giantRes.ok, false);
      assert.equal(giantRes.reason, 'exceeds_land_bounds');

      // Existing item never mutated
      assert.equal(JSON.stringify(existingSculpture), beforeExisting);
    });

    test('findAutoFitPlacementInParcel moves overlapping & out-of-bounds items to open spot and scales oversized models without affecting any existing item', () => {
      // 1) Overlapping item at center -> moved to closest open spot with pushedSiblings = []
      const overlapAuto = findAutoFitPlacementInParcel({
        parcelVolume,
        candidate: {
          ...existingSculpture,
          id: 'new-1',
          title: 'Dragon Model',
          dx: 0,
          dz: 0,
          scale: 1
        },
        existingItems: [existingSculpture],
        landName: 'Twin Palms'
      });
      assert.equal(overlapAuto.ok, true);
      assert.equal(overlapAuto.moved, true);
      assert.equal(overlapAuto.scaled, false);
      assert.deepEqual(overlapAuto.pushedSiblings, []);
      const verifyOverlap = checkStrictNonAffectingPlacement({
        parcelVolume,
        candidate: {
          ...existingSculpture,
          id: 'new-1',
          dx: overlapAuto.dx,
          dy: overlapAuto.dy,
          dz: overlapAuto.dz,
          scale: overlapAuto.scale
        },
        existingItems: [existingSculpture]
      });
      assert.equal(verifyOverlap.ok, true, `Auto-fitted overlap placement must strictly verify: ${verifyOverlap.message}`);

      // 2) Oversized 30m model on crowded land -> auto-scaled AND moved into an open pocket
      const crowdedExisting = [
        { ...existingSculpture, id: 'ex-c', dx: 0, dz: 0, baseWidth: 4, baseDepth: 4, baseHeight: 4 },
        { ...existingSculpture, id: 'ex-e', dx: 3.2, dz: 0, baseWidth: 2.5, baseDepth: 4, baseHeight: 4 }
      ];
      const giantAuto = findAutoFitPlacementInParcel({
        parcelVolume,
        candidate: {
          id: 'giant-1',
          title: 'Mega Tower',
          baseX: 0,
          baseZ: 0,
          dx: 0,
          dy: 0,
          dz: 0,
          yaw: 0,
          pitch: 0,
          roll: 0,
          scale: 1,
          baseWidth: 30,
          baseHeight: 30,
          baseDepth: 30
        },
        existingItems: crowdedExisting,
        landName: 'Twin Palms'
      });
      assert.equal(giantAuto.ok, true, JSON.stringify(giantAuto));
      assert.equal(giantAuto.scaled, true);
      assert.ok(giantAuto.scale > 0.001 && giantAuto.scale < 0.35, `Expected safe downscale, got ${giantAuto.scale}`);
      assert.deepEqual(giantAuto.pushedSiblings, []);
      const verifyGiant = checkStrictNonAffectingPlacement({
        parcelVolume,
        candidate: {
          id: 'giant-1',
          baseX: 0,
          baseZ: 0,
          dx: giantAuto.dx,
          dy: giantAuto.dy,
          dz: giantAuto.dz,
          yaw: giantAuto.yaw,
          pitch: giantAuto.pitch,
          roll: giantAuto.roll,
          scale: giantAuto.scale,
          baseWidth: 30,
          baseHeight: 30,
          baseDepth: 30
        },
        existingItems: crowdedExisting
      });
      assert.equal(verifyGiant.ok, true, `Auto-fitted giant model must strictly verify: ${verifyGiant.message}`);

      // 3) evaluateModelFitInParcel surfaces strictFits & autoFitPlacement
      const evalRes = evaluateModelFitInParcel({
        parcelVolume,
        bbox: { width: 2, height: 2, depth: 2 },
        modelScale: 1,
        anchorOffset: { dx: 0, dy: 0, dz: 0 },
        existingItems: [existingSculpture]
      });
      assert.equal(evalRes.strictFits, false);
      assert.equal(evalRes.autoFitPlacement?.ok, true);
      assert.equal(evalRes.autoFitPlacement?.moved, true);
    });

    test('scaleVoxelsUniformly shrinks voxel drawings cleanly and stays valid under sanitizeVoxels', () => {
      const wideVoxels = [
        { x: -2, y: 0, z: -2, color: '#00f5d4', material: 'neon', scale: 1 },
        { x: 0, y: 1, z: 0, color: '#ff3e7f', material: 'matte', scale: 1 },
        { x: 2, y: 2, z: 2, color: '#ffd166', material: 'glass', scale: 1 }
      ];
      const shrunk = scaleVoxelsUniformly(wideVoxels, 0.5);
      assert.equal(shrunk.length, 3);
      assert.equal(shrunk[0].x, -1);
      assert.equal(shrunk[2].x, 1);
      assert.ok(shrunk.every((v) => v.scale >= 0.25 && v.scale <= 2));
      const san = sanitizeVoxels(shrunk);
      assert.deepEqual(san.errors, []);
    });
  });

  describe('2. Strict separation of 3D models vs drawn artwork (moderation & mobile gate)', () => {
    test('validatePublishPayload rejects combining 3D model with drawn voxels, allows each separately', () => {
      const combined = validatePublishPayload({
        title: 'Combined Test Piece',
        description: 'Trying to mix drawn voxel blocks with a placed 3D model.',
        termsAccepted: true,
        catalogItemId: 'pixels:ginkgo_tree',
        modelUrl: 'https://assets.example.com/ginkgo.glb',
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }]
      });
      assert.equal(combined.ok, false);
      assert.ok(
        combined.errors.some((e) => /cannot be combined/i.test(e) && /separate works/i.test(e)),
        `Expected separate works error, got: ${JSON.stringify(combined.errors)}`
      );

      const modelOnly = validatePublishPayload({
        title: 'Ginkgo Tree Only',
        description: 'Standalone 3D model placed cleanly on land.',
        termsAccepted: true,
        catalogItemId: 'pixels:ginkgo_tree',
        modelUrl: 'https://assets.example.com/ginkgo.glb',
        voxels: []
      });
      assert.equal(modelOnly.ok, true, JSON.stringify(modelOnly.errors));

      const drawingOnly = validatePublishPayload({
        title: 'Voxel Drawing Only',
        description: 'Standalone drawn voxel artwork on land.',
        termsAccepted: true,
        voxels: [{ x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' }]
      });
      assert.equal(drawingOnly.ok, true, JSON.stringify(drawingOnly.errors));
    });

    test('evaluateMobileModelPlacementGate blocks placing a 3D model when user has drawn voxels staged', () => {
      const gate = evaluateMobileModelPlacementGate({
        cameraReady: true,
        location: { lat: 37.7749, lng: -122.4194 },
        calibrationReady: true,
        hasDrawnVoxels: true
      });
      assert.equal(gate.canPlace, false);
      assert.equal(gate.code, 'drawing_in_progress');
      assert.equal(gate.actionType, 'clear_drawing');
      assert.match(gate.message, /cannot be combined/i);
      assert.match(gate.message, /separate works/i);

      const gateClean = evaluateMobileModelPlacementGate({
        cameraReady: true,
        location: { lat: 37.7749, lng: -122.4194 },
        calibrationReady: true,
        hasDrawnVoxels: false
      });
      assert.equal(gateClean.canPlace, true);
    });
  });

  describe('3. End-to-end Express & Cloudflare Worker API enforcement (409 -> autoFit: true -> 201, zero sibling drift)', () => {
    let tmpDir;
    let server;
    let baseUrl;
    let assetServer;
    let assetBase;
    let ownerToken;
    let visitorToken;
    let landParcelId;
    let seedSculptureId;
    let seedSculptureOriginal;

    const smallObj = [
      'o SmallCube',
      'v 0 0 0',
      'v 1 0 0',
      'v 1 0 1',
      'v 0 0 1',
      'v 0 1 0',
      'v 1 1 0',
      'v 1 1 1',
      'v 0 1 1',
      'f 1 2 3',
      'f 1 3 4',
      'f 5 6 7',
      'f 5 7 8'
    ].join('\n');

    const giantObj = [
      'o GiantMonument',
      'v 0 0 0',
      'v 40 0 0',
      'v 20 40 40',
      'f 1 2 3'
    ].join('\n');

    before(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-autofit-test-'));
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');
      process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
      process.env.GRAFFILAND_ALLOW_PRIVATE_MODEL_HOSTS = '1';
      process.env.ALLOW_DEV_GOOGLE_AUTH = 'true';
      process.env.PINATA_JWT = '';
      process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
      process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

      assetServer = http.createServer((req, res) => {
        if (req.url === '/models/small-cube.obj') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(smallObj);
          return;
        }
        if (req.url === '/models/small-cube-auto.obj') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`# variant auto-placed\n${smallObj}`);
          return;
        }
        if (req.url === '/models/small-cube-collide.obj') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`# variant explicit-collide\n${smallObj}`);
          return;
        }
        if (req.url === '/models/giant-monument.obj') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(giantObj);
          return;
        }
        res.writeHead(404);
        res.end('not found');
      });
      await new Promise((r) => assetServer.listen(0, '127.0.0.1', r));
      assetBase = `http://127.0.0.1:${assetServer.address().port}`;

      const { createAppServer } = await import(`../server/index.mjs?autofit=${Date.now()}`);
      const built = await createAppServer();
      server = built.server;
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;

      const loginOwner = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'owner-autofit@test.dev', name: 'Land Owner' } })
      }).then((r) => r.json());
      ownerToken = loginOwner.token;

      const loginVisitor = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'visitor-autofit@test.dev', name: 'AR Visitor' } })
      }).then((r) => r.json());
      visitorToken = loginVisitor.token;

      // Claim a 10m x 10m x 10m land at Twin Palms test coords
      const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          lat: 37.7749,
          lng: -122.4194,
          customName: 'Twin Palms Test Plaza',
          volume: {
            centerLat: 37.7749,
            centerLng: -122.4194,
            widthMeters: 10,
            depthMeters: 10,
            heightMeters: 10,
            rotationDeg: 0
          }
        })
      }).then((r) => r.json());
      landParcelId = claimRes.parcelId;
      assert.ok(landParcelId, JSON.stringify(claimRes));

      // Place an initial artwork "Happy Maxident" right at center (0, 0)
      const seedRes = await fetch(`${baseUrl}/api/lands/${landParcelId}/sculptures`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          title: 'Happy Maxident',
          description: 'Existing center sculpture that MUST NEVER be moved or affected.',
          modelUrl: `${assetBase}/models/small-cube.obj`,
          modelScale: 1.5,
          anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
        })
      });
      const seedBody = await seedRes.json();
      assert.equal(seedRes.status, 200, JSON.stringify(seedBody));
      seedSculptureId = seedBody.sculpture.id;
      seedSculptureOriginal = {
        lat: seedBody.sculpture.lat,
        lng: seedBody.sculpture.lng,
        dx: seedBody.sculpture.anchorOffset?.dx ?? 0,
        dy: seedBody.sculpture.anchorOffset?.dy ?? 0,
        dz: seedBody.sculpture.anchorOffset?.dz ?? 0
      };
    });

    after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (assetServer) await new Promise((r) => assetServer.close(r));
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // SQLite file lock on Windows tmp dir cleanup is non-fatal
        }
      }
    });

    test('Express /api/sculptures/publish rejects overlapping in-person art with 409 + canAutoFit, and autoFit: true places cleanly without touching existing art', async () => {
      // 1) Try to publish drawn art directly inside "Happy Maxident" at (0, 0)
      const conflictRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visitorToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Scrib',
          description: 'In-person AR drawing colliding with existing center model.',
          termsAccepted: true,
          targetParcelId: landParcelId,
          location: { lat: 37.7749, lng: -122.4194, altitude: 12, accuracy: 4 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true },
          voxels: [
            { x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' },
            { x: 0.2, y: 0.2, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.4, y: 0.4, z: 0, color: '#ffd166', material: 'neon' }
          ]
        })
      });
      const conflictBody = await conflictRes.json();
      assert.equal(conflictRes.status, 409, JSON.stringify(conflictBody));
      assert.equal(conflictBody.code, 'intersects_existing_item');
      assert.equal(conflictBody.canAutoFit, true);
      assert.equal(conflictBody.autoFitPlacement?.ok, true);
      assert.equal(conflictBody.autoFitPlacement?.moved, true);
      assert.deepEqual(conflictBody.autoFitPlacement?.pushedSiblings, []);

      // 2) Retry with autoFit: true -> succeeds cleanly inside the land!
      const autoFitRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visitorToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Scrib',
          description: 'In-person AR drawing auto-fitted into an open spot.',
          termsAccepted: true,
          targetParcelId: landParcelId,
          autoFit: true,
          location: { lat: 37.7749, lng: -122.4194, altitude: 12, accuracy: 4 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true },
          voxels: [
            { x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' },
            { x: 0.2, y: 0.2, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.4, y: 0.4, z: 0, color: '#ffd166', material: 'neon' }
          ]
        })
      });
      const autoFitBody = await autoFitRes.json();
      assert.equal(autoFitRes.status, 201, JSON.stringify(autoFitBody));
      assert.equal(autoFitBody.sculpture.parcelId, landParcelId);
      assert.equal(autoFitBody.autoFitApplied?.ok, true);
      assert.equal(autoFitBody.autoFitApplied?.moved, true);

      // Verify existing "Happy Maxident" was NOT moved or affected in ANY way!
      const landAfter = await fetch(`${baseUrl}/api/lands/${landParcelId}`).then((r) => r.json());
      const seedAfter = (landAfter.sculptures || []).find((s) => s.id === seedSculptureId);
      assert.ok(seedAfter);
      assert.equal(seedAfter.lat, seedSculptureOriginal.lat);
      assert.equal(seedAfter.lng, seedSculptureOriginal.lng);
      assert.equal(seedAfter.anchorOffset?.dx ?? 0, seedSculptureOriginal.dx);
      assert.equal(seedAfter.anchorOffset?.dy ?? 0, seedSculptureOriginal.dy);
      assert.equal(seedAfter.anchorOffset?.dz ?? 0, seedSculptureOriginal.dz);
    });

    test('Express /api/sculptures/publish rejects combined 3D model + voxels (400), and auto-fits oversized 3D model cleanly without affecting existing art', async () => {
      // 1) Reject combined 3D model + drawn voxels
      const combinedRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visitorToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Invalid Combined Piece',
          description: 'Must be rejected because 3D models and drawings are separate works.',
          termsAccepted: true,
          targetParcelId: landParcelId,
          modelUrl: `${assetBase}/models/small-cube.obj`,
          modelFormat: 'obj',
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }],
          location: { lat: 37.7749, lng: -122.4194, altitude: 12, accuracy: 4 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      const combinedBody = await combinedRes.json();
      assert.equal(combinedRes.status, 400, JSON.stringify(combinedBody));
      assert.match(combinedBody.error || '', /separate works/i);

      // 2) Oversized 40m 3D model in person -> 409 with canAutoFit & autoFitPlacement
      const giantConflictRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visitorToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Giant Monument',
          description: 'Too large for the 10m land until auto-fitted.',
          termsAccepted: true,
          targetParcelId: landParcelId,
          modelUrl: `${assetBase}/models/giant-monument.obj`,
          modelFormat: 'obj',
          modelScale: 1,
          voxels: [],
          location: { lat: 37.7749, lng: -122.4194, altitude: 12, accuracy: 4 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      const giantConflict = await giantConflictRes.json();
      assert.equal(giantConflictRes.status, 409, JSON.stringify(giantConflict));
      assert.equal(giantConflict.code, 'exceeds_land_bounds');
      assert.equal(giantConflict.canAutoFit, true);
      assert.equal(giantConflict.autoFitPlacement?.scaled, true);
      assert.ok(giantConflict.maxSafeScale > 0.001 && giantConflict.maxSafeScale < 0.3);

      // 3) Retry with autoFit: true -> succeeds, scaled down & placed in open spot, zero existing drift!
      const giantFitRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visitorToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Giant Monument',
          description: 'Auto-fitted 3D model placed cleanly without touching existing art.',
          termsAccepted: true,
          targetParcelId: landParcelId,
          autoFit: true,
          modelUrl: `${assetBase}/models/giant-monument.obj`,
          modelFormat: 'obj',
          modelScale: 1,
          voxels: [],
          location: { lat: 37.7749, lng: -122.4194, altitude: 12, accuracy: 4 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      const giantFit = await giantFitRes.json();
      assert.equal(giantFitRes.status, 201, JSON.stringify(giantFit));
      assert.equal(giantFit.sculpture.modelType, 'custom-3d');
      assert.equal(giantFit.sculpture.voxels.length, 0);
      assert.equal(giantFit.autoFitApplied?.ok, true);
      assert.equal(giantFit.autoFitApplied?.scaled, true);
      assert.ok(giantFit.sculpture.customModel.scale < 0.3);

      // Verify existing "Happy Maxident" is STILL 100% untouched!
      const landAfter = await fetch(`${baseUrl}/api/lands/${landParcelId}`).then((r) => r.json());
      const seedAfter = (landAfter.sculptures || []).find((s) => s.id === seedSculptureId);
      assert.equal(seedAfter.anchorOffset?.dx ?? 0, seedSculptureOriginal.dx);
      assert.equal(seedAfter.anchorOffset?.dz ?? 0, seedSculptureOriginal.dz);
    });

    test('Express POST /api/lands/:parcelId/sculptures enforces separate works and NEVER pushes existing siblings when adding a 3D model', async () => {
      // 1) Reject combined 3D model + voxels on direct land placement too
      const combinedDirect = await fetch(`${baseUrl}/api/lands/${landParcelId}/sculptures`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          title: 'Bad Mix Direct',
          description: 'Cannot mix 3D model and voxel drawing on direct placement.',
          modelUrl: `${assetBase}/models/small-cube.obj`,
          voxels: [{ x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' }]
        })
      });
      const combinedDirectBody = await combinedDirect.json();
      assert.equal(combinedDirect.status, 400, JSON.stringify(combinedDirectBody));
      assert.equal(combinedDirectBody.code, 'separate_works_required');

      // 2) Placing a new 3D model with NO explicit anchorOffset picks an open spot with pushedSiblings = []
      const cleanDirect = await fetch(`${baseUrl}/api/lands/${landParcelId}/sculptures`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          title: 'Auto Placed Cube',
          description: 'Must find an open spot without pushing any existing artwork.',
          modelUrl: `${assetBase}/models/small-cube-auto.obj`,
          modelScale: 1
        })
      });
      const cleanDirectBody = await cleanDirect.json();
      assert.equal(cleanDirect.status, 200, JSON.stringify(cleanDirectBody));
      assert.deepEqual(cleanDirectBody.pushedSiblings || [], []);

      // 3) Explicit colliding coordinate returns 409 + canAutoFit: true; retry with autoFit: true places cleanly
      const explicitCollide = await fetch(`${baseUrl}/api/lands/${landParcelId}/sculptures`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          title: 'Explicit Collide Cube',
          description: 'Explicitly aimed at center sculpture.',
          modelUrl: `${assetBase}/models/small-cube-collide.obj`,
          modelScale: 1,
          anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
        })
      });
      const explicitCollideBody = await explicitCollide.json();
      assert.equal(explicitCollide.status, 409, JSON.stringify(explicitCollideBody));
      assert.equal(explicitCollideBody.code, 'intersects_existing_item');
      assert.equal(explicitCollideBody.canAutoFit, true);

      const retryAutoFit = await fetch(`${baseUrl}/api/lands/${landParcelId}/sculptures`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`
        },
        body: JSON.stringify({
          title: 'Explicit Collide Cube',
          description: 'Retried with autoFit: true to move to an open spot.',
          modelUrl: `${assetBase}/models/small-cube-collide.obj`,
          modelScale: 1,
          anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 },
          autoFit: true
        })
      });
      const retryBody = await retryAutoFit.json();
      assert.equal(retryAutoFit.status, 200, JSON.stringify(retryBody));
      assert.deepEqual(retryBody.pushedSiblings || [], []);

      // Verify existing "Happy Maxident" STILL at exact (0, 0, 0)
      const landAfter = await fetch(`${baseUrl}/api/lands/${landParcelId}`).then((r) => r.json());
      const seedAfter = (landAfter.sculptures || []).find((s) => s.id === seedSculptureId);
      assert.equal(seedAfter.anchorOffset?.dx ?? 0, seedSculptureOriginal.dx);
      assert.equal(seedAfter.anchorOffset?.dz ?? 0, seedSculptureOriginal.dz);
    });

    test('Cloudflare Worker /api/sculptures/publish enforces separate works and 409 -> autoFit: true identically', async () => {
      const db = new DatabaseSync(':memory:');
      db.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
      const env = {
        DB: {
          prepare: (sql) => {
            let params = [];
            const stmt = {
              bind: (...p) => {
                params = p;
                return stmt;
              },
              first: async () => db.prepare(sql).get(...params) ?? null,
              all: async () => ({ results: db.prepare(sql).all(...params) }),
              run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } })
            };
            return stmt;
          }
        },
        PUBLIC_URL: 'https://spray.land',
        ALLOW_DEV_GOOGLE_AUTH: 'true',
        SESSION_SECRET: 'worker-autofit-session-secret',
        WALLET_ENCRYPTION_KEY: 'worker-autofit-wallet-key',
        IPFS_KV: {
          put: async () => {},
          get: async () => null
        }
      };
      const wFetch = async (route, opts = {}) => {
        const res = await worker.fetch(
          new Request(`https://api.spray.land${route}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
          }),
          env
        );
        return { status: res.status, body: await res.json().catch(() => ({})) };
      };

      const auth = await wFetch('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ devProfile: { email: 'worker-af@test.dev', name: 'Worker Artist' } })
      });
      assert.equal(auth.status, 200);
      const tok = auth.body.token;

      // 1) Reject combined 3D model + voxels
      const badCombo = await wFetch('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'User-Agent': MOBILE_UA },
        body: JSON.stringify({
          title: 'Worker Combined Bad',
          description: 'Worker must reject mixing 3D model and voxels.',
          termsAccepted: true,
          catalogItemId: 'pixels:tree',
          modelUrl: 'https://assets.example.com/tree.glb',
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }],
          location: { lat: 37.7749, lng: -122.4194, altitude: 10, accuracy: 5 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      assert.equal(badCombo.status, 400);
      assert.match(badCombo.body.error || '', /separate works/i);

      // 2) Claim a 10m x 10m land, publish first art at center, then overlap -> 409 + canAutoFit -> retry with autoFit: true -> 201
      const claim = await wFetch('/api/lands/claim', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
        body: JSON.stringify({
          lat: 37.7749,
          lng: -122.4194,
          customName: 'Worker Plaza',
          volume: {
            centerLat: 37.7749,
            centerLng: -122.4194,
            widthMeters: 10,
            depthMeters: 10,
            heightMeters: 10,
            rotationDeg: 0
          }
        })
      });
      assert.equal(claim.status, 201);
      const pid = claim.body.parcelId;

      const first = await wFetch('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'User-Agent': MOBILE_UA },
        body: JSON.stringify({
          title: 'Worker First Art',
          description: 'First artwork at center of Worker Plaza.',
          termsAccepted: true,
          targetParcelId: pid,
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.2, y: 0.2, z: 0, color: '#ff3e7f', material: 'neon' },
            { x: 0.4, y: 0.4, z: 0, color: '#ffd166', material: 'neon' }
          ],
          location: { lat: 37.7749, lng: -122.4194, altitude: 10, accuracy: 5 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      assert.equal(first.status, 201, JSON.stringify(first.body));

      const overlap = await wFetch('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'User-Agent': MOBILE_UA },
        body: JSON.stringify({
          title: 'Worker Second Art',
          description: 'Overlaps first artwork until auto-fitted.',
          termsAccepted: true,
          targetParcelId: pid,
          voxels: [
            { x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' },
            { x: 0.2, y: 0.2, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.4, y: 0.4, z: 0, color: '#ffd166', material: 'neon' }
          ],
          location: { lat: 37.7749, lng: -122.4194, altitude: 10, accuracy: 5 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      assert.equal(overlap.status, 409, JSON.stringify(overlap.body));
      assert.equal(overlap.body.canAutoFit, true);

      const fitted = await wFetch('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'User-Agent': MOBILE_UA },
        body: JSON.stringify({
          title: 'Worker Second Art',
          description: 'Auto-fitted into an open spot on Worker Plaza.',
          termsAccepted: true,
          targetParcelId: pid,
          autoFit: true,
          voxels: [
            { x: 0, y: 0, z: 0, color: '#ff3e7f', material: 'neon' },
            { x: 0.2, y: 0.2, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.4, y: 0.4, z: 0, color: '#ffd166', material: 'neon' }
          ],
          location: { lat: 37.7749, lng: -122.4194, altitude: 10, accuracy: 5 },
          proofOfLocation: makePolEvidence(37.7749, -122.4194),
          deviceProfile: { isMobile: true }
        })
      });
      assert.equal(fitted.status, 201, JSON.stringify(fitted.body));
      assert.equal(fitted.body.autoFitApplied?.ok, true);
      assert.equal(fitted.body.autoFitApplied?.moved, true);
    });
  });

  describe('4. React UI tests (PublishSculptureModal auto-fit button, ToolCarouselBar auto-fit spot, AddLandItemModal safe catalog placement)', () => {
    let dom;
    let React;
    let RTL;
    let cleanup;
    let outTmpDir;

    async function loadJsxModule(relPath) {
      const absIn = path.join(ROOT, relPath);
      const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
      const absOut = path.join(outTmpDir, `${safeName}.mjs`);
      await esbuild.build({
        entryPoints: [absIn],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        jsx: 'automatic',
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'ignore-css-and-url',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'ignore-css'
              }));
              build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onResolve({ filter: /\?url$/ }, (args) => ({
                path: args.path,
                namespace: 'mock-url'
              }));
              build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
            }
          }
        ],
        loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
    }

    before(async () => {
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-autofit-ui-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.Event = dom.window.Event;
      globalThis.MouseEvent = dom.window.MouseEvent;
      globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent;
      globalThis.KeyboardEvent = dom.window.KeyboardEvent;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    after(() => {
      try {
        cleanup?.();
      } catch {
        // ignore
      }
      dom?.window?.close();
      if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    });

    test('PublishSculptureModal shows one-tap Auto-Fit & Move button on fit conflict and renders autoFitApplied receipt badge', async () => {
      const { default: PublishSculptureModal } = await loadJsxModule(
        'client/src/components/studio/PublishSculptureModal.jsx'
      );
      const calls = [];
      const view = RTL.render(
        React.createElement(PublishSculptureModal, {
          config: { policy: { titleMax: 48, descriptionMax: 240 } },
          user: { id: 'u1', walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' },
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }],
          placedCatalogItem: null,
          title: 'Scrib',
          setTitle: () => {},
          description: 'Another test piece',
          setDescription: () => {},
          cluePrompt: '',
          setCluePrompt: () => {},
          clueAnswer: '',
          setClueAnswer: () => {},
          termsAccepted: true,
          setTermsAccepted: () => {},
          publishing: false,
          publishError: 'Cannot place inside "Happy Maxident" — overlaps existing artwork on "Twin Palms".',
          setPublishError: () => {},
          publishFitIssue: {
            code: 'intersects_existing_item',
            canAutoFit: true,
            autoFitPlacement: {
              ok: true,
              moved: true,
              scaled: true,
              scale: 0.65,
              summary: 'Auto-fitted to 0.65× and moved to an open spot inside "Twin Palms" without affecting existing art.'
            }
          },
          onAutoFitAndMove: (opts) => calls.push(opts),
          mintReceipt: null,
          mcpPairingsState: { mcpActive: false },
          onSubmitPublish: (e) => e.preventDefault(),
          onCopyAgentPublishPrompt: () => {},
          onManualSaveDraft: () => {},
          onOpenInfo: () => {},
          onOpenPair: () => {},
          onOpenManageLand: () => {},
          onViewInARPreview: () => {},
          onClose: () => {}
        })
      );

      const autoFitBtn = view.getByTestId('publish-autofit-move-btn');
      assert.match(autoFitBtn.textContent, /Auto-Fit \(0\.65×\) & Move to Open Spot/);
      RTL.fireEvent.click(autoFitBtn);
      assert.deepEqual(calls, [{ submitAfter: true }]);
      cleanup();

      // Verify receipt badge & separate-works label (never "Art + 3D Model")
      const receiptView = RTL.render(
        React.createElement(PublishSculptureModal, {
          config: { policy: { titleMax: 48, descriptionMax: 240 } },
          user: { id: 'u1', walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' },
          voxels: [],
          placedCatalogItem: { id: 'pixels:tree', title: 'Ginkgo Tree', modelFormat: 'glb' },
          title: 'Ginkgo Tree',
          setTitle: () => {},
          description: 'Placed cleanly',
          setDescription: () => {},
          cluePrompt: '',
          setCluePrompt: () => {},
          clueAnswer: '',
          setClueAnswer: () => {},
          termsAccepted: true,
          setTermsAccepted: () => {},
          publishing: false,
          publishError: '',
          setPublishError: () => {},
          mintReceipt: {
            addedToExistingLand: true,
            landDisplayName: 'Twin Palms',
            autoFitApplied: {
              summary: 'Moved to an open spot inside "Twin Palms" without affecting existing art.'
            },
            sculpture: { id: 'sc-9', title: 'Ginkgo Tree', parcelId: 'GLAND-TEST' },
            mint: { tokenId: 42, txHash: '0x1234567890abcdef1234567890abcdef12345678' },
            ipfs: { metadataCid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi' }
          },
          mcpPairingsState: { mcpActive: false },
          onSubmitPublish: (e) => e.preventDefault(),
          onCopyAgentPublishPrompt: () => {},
          onManualSaveDraft: () => {},
          onOpenInfo: () => {},
          onOpenPair: () => {},
          onOpenManageLand: () => {},
          onViewInARPreview: () => {},
          onClose: () => {}
        })
      );
      assert.ok(receiptView.getByTestId('publish-autofit-applied-badge'));
      assert.equal(receiptView.container.textContent.includes('Art + 3D Model'), false);
      cleanup();
    });

    test('ToolCarouselBar renders Auto-Fit Spot button during AR collision warning and shows Done (not Draw) for 3D models', async () => {
      const { default: ToolCarouselBar } = await loadJsxModule(
        'client/src/components/studio/ToolCarouselBar.jsx'
      );
      let autoFitClicks = 0;
      const view = RTL.render(
        React.createElement(ToolCarouselBar, {
          activeKeyTool: 'transform',
          toolAvailability: {
            brush: { usable: false, reason: 'Separate works' },
            pencil: { usable: false, reason: 'Separate works' },
            stack: { usable: false, reason: 'Separate works' },
            erase: { usable: true, reason: '' },
            transform: { usable: true, reason: '' }
          },
          canTouch: true,
          swipeDragPx: 0,
          isDraggingKey: false,
          painting: false,
          mode: 'transform',
          dockOpen: false,
          voxelsLength: 0,
          placedCatalogItem: { id: 'pixels:tree', title: 'Ginkgo Tree' },
          transformCollision: { blocked: true, title: 'Happy Maxident' },
          onAutoFitPlacement: () => {
            autoFitClicks += 1;
          },
          onRemoveCatalogItem: () => {},
          artTransform: { scale: 1, offsetX: 0, offsetY: 0, offsetZ: 0, rotXDeg: 0, rotYDeg: 0, rotZDeg: 0 },
          onSetArtTransform: () => {},
          onToggleTransformLock: () => {},
          onStepKeyTool: () => {},
          onKeyPointerDown: () => {},
          onKeyPointerMove: () => {},
          onKeyPointerUp: () => {},
          onKeyPointerCancel: () => {}
        })
      );

      assert.ok(view.getByRole('button', { name: /^Done$/i }));
      const btn = view.getByTestId('ar-autofit-spot-btn');
      RTL.fireEvent.click(btn);
      assert.equal(autoFitClicks, 1);
      cleanup();
    });
  });
});
