/**
 * Mobile AR / GPS / WebXR Spatial Checkpoint Tracker & Spatial LOD Selector.
 *
 * Reuses exact oriented parcel-local segment intersection math from `shared/checkpointGeometry.mjs`
 * so client-side instant haptics/ring-glow feedback matches server-side verification (`checkpointService.mjs`).
 *
 * - Spatial LOD: mounts Three.js meshes ONLY for the closest `16` + next `3` ordered unpassed checkpoints,
 *   keeping 60 FPS even on 1,000+ checkpoint courses.
 * - Offline retry queue: buffers crossing samples with unique single-use `passNonce` IDs and retries
 *   automatically when network recovers or new samples arrive.
 */
import {
  computePositionToleranceMeters,
  distanceToCheckpointMeters,
  doesSegmentCrossCheckpoint,
  geoToParcelLocalPoint,
  isPointInCheckpoint
} from '../../../shared/checkpointGeometry.mjs';
import {
  parcelLocalMetersToWorldMeters,
  parcelLocalYawToWorldYawRad
} from '../../../shared/sculpturePlacement.mjs';

export const DEFAULT_LOD_MAX_CLOSEST = 16;
export const DEFAULT_LOD_MAX_NEXT_ORDERED = 3;

function makePassNonce() {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(9);
    globalThis.crypto.getRandomValues(bytes);
    return `cpn_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  return `cpn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Selects the bounded subset of checkpoints to mount as live 3D Three.js meshes
 * (`closest 16` + `next 3 ordered` unpassed gates) while honoring course visibility.
 *
 * @param {Array<any>} checkpoints
 * @param {{ dx: number, dy?: number, dz: number } | null} currentLocalPoint
 * @param {{
 *   passedIds?: Set<string>,
 *   visibility?: string,
 *   completionMode?: string,
 *   maxClosest?: number,
 *   maxNextOrdered?: number
 * }} [opts]
 */
export function selectSpatialLodCheckpoints(
  checkpoints,
  currentLocalPoint,
  {
    passedIds = new Set(),
    visibility = 'visible',
    completionMode = 'all_any_order',
    maxClosest = DEFAULT_LOD_MAX_CLOSEST,
    maxNextOrdered = DEFAULT_LOD_MAX_NEXT_ORDERED
  } = {}
) {
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) return [];
  const enabled = checkpoints.filter((c) => c && c.enabled !== false && c.enabled !== 0);
  if (enabled.length === 0) return [];

  if (visibility === 'hidden') {
    return enabled.filter((c) => passedIds.has(c.id)).slice(-maxClosest);
  }

  const ordered = [...enabled].sort(
    (a, b) => Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0)
  );
  const unpassedOrdered = ordered.filter((c) => !passedIds.has(c.id));

  if (visibility === 'next_only') {
    const nextOne = unpassedOrdered.slice(0, 1).map((c) => ({ ...c, isNextTarget: true }));
    const recentPassed = ordered.filter((c) => passedIds.has(c.id)).slice(-3);
    return [...recentPassed, ...nextOne];
  }

  const selected = new Map();
  // Always include the next N ordered checkpoints first for crisp visual breadcrumbs
  const nextCount = completionMode === 'all_ordered' ? Math.max(1, maxNextOrdered) : Math.min(2, maxNextOrdered);
  for (let i = 0; i < Math.min(nextCount, unpassedOrdered.length); i += 1) {
    const cp = unpassedOrdered[i];
    selected.set(cp.id, { ...cp, isNextTarget: i === 0, isLodPriority: true });
  }

  // Fill remaining slots with closest checkpoints around the device pose
  const origin = currentLocalPoint || { dx: 0, dy: 0, dz: 0 };
  const byDist = enabled
    .map((cp) => ({
      cp,
      dist: distanceToCheckpointMeters(origin, cp),
      passed: passedIds.has(cp.id)
    }))
    .sort((a, b) => {
      if (a.passed !== b.passed) return a.passed ? 1 : -1;
      return a.dist - b.dist;
    });

  let closestAdded = 0;
  for (const item of byDist) {
    if (closestAdded >= maxClosest) break;
    if (!selected.has(item.cp.id)) {
      selected.set(item.cp.id, { ...item.cp, isNextTarget: false, distanceM: item.dist });
    }
    closestAdded += 1;
  }

  return Array.from(selected.values());
}

/**
 * Computes smooth 3D parabolic ghost-arc hops between consecutive ordered checkpoints
 * (ideal for Demo 07's `Pedestal Dock -> Mid-Arc Ring -> Elevated Apex Orb (2.2m) -> Catch Pad`
 * and multi-gate circuits). Returns one hop entry per consecutive gate pair.
 *
 * @param {Array<any>} checkpoints
 * @param {{
 *   parcelRotationDeg?: number,
 *   passedIds?: Set<string>,
 *   segmentsPerHop?: number,
 *   gravityLiftM?: number
 * }} [opts]
 */
export function computeOrderedGateArcPoints(
  checkpoints,
  { parcelRotationDeg = 0, passedIds = new Set(), segmentsPerHop = 14, gravityLiftM = 0.7 } = {}
) {
  if (!Array.isArray(checkpoints) || checkpoints.length < 2) return [];
  const ordered = checkpoints
    .filter((c) => c && c.enabled !== false && c.enabled !== 0)
    .sort((a, b) => Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0));
  if (ordered.length < 2) return [];

  const segs = Math.max(4, Math.min(32, Math.floor(Number(segmentsPerHop || 14))));
  const toAnchor = (cp) => {
    const { east, south } = parcelLocalMetersToWorldMeters(
      Number(cp.dx || 0),
      Number(cp.dz || 0),
      parcelRotationDeg
    );
    const shape = String(cp.shape || 'cylinder');
    const dy = Number(cp.dy || 0);
    const h = Math.max(0.5, Number(cp.heightM ?? cp.height_m ?? 2.8));
    const y = shape === 'sphere' ? dy : dy + Math.min(1.25, h * 0.42);
    return { x: east, y, z: south };
  };

  const firstUnpassedIdx = ordered.findIndex((c) => !passedIds.has(c.id) && !c.passed);
  const hops = [];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const fromCp = ordered[i];
    const toCp = ordered[i + 1];
    const a = toAnchor(fromCp);
    const b = toAnchor(toCp);
    const horizDist = Math.hypot(b.x - a.x, b.z - a.z);
    const lift = Math.min(1.8, Math.max(0.25, Math.min(horizDist * 0.16, Number(gravityLiftM || 0.7))));
    const ctrl = {
      x: (a.x + b.x) * 0.5,
      y: Math.max(a.y, b.y) + lift,
      z: (a.z + b.z) * 0.5
    };
    const points = [];
    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const omt = 1 - t;
      points.push({
        x: omt * omt * a.x + 2 * omt * t * ctrl.x + t * t * b.x,
        y: omt * omt * a.y + 2 * omt * t * ctrl.y + t * t * b.y,
        z: omt * omt * a.z + 2 * omt * t * ctrl.z + t * t * b.z
      });
    }
    const fromPassed = passedIds.has(fromCp.id) || Boolean(fromCp.passed);
    const toPassed = passedIds.has(toCp.id) || Boolean(toCp.passed);
    const isActiveHop = firstUnpassedIdx === i + 1 || (firstUnpassedIdx === 0 && i === 0);
    hops.push({
      hopIndex: i,
      fromId: fromCp.id,
      toId: toCp.id,
      passed: fromPassed && toPassed,
      isActiveHop,
      color: fromPassed && toPassed ? '#22c55e' : toCp.color || '#a78bfa',
      points
    });
  }
  return hops;
}

/**
 * Populates a Three.js `THREE.Group` with lightweight spatial LOD meshes for `checkpoints`
 * (glowing ground ring for `cylinder`, arch frame + optional one-way chevron for `gate_plane`,
 * translucent volume + wireframe for `box`, elevated orb halo for `sphere`), plus optional
 * 3D parabolic ghost arcs connecting consecutive gates on `all_ordered` courses.
 * Disposes prior children safely so repeated updates never leak GPU memory.
 *
 * @param {any} THREE
 * @param {any} containerGroup
 * @param {Array<any>} lodCheckpoints
 * @param {{
 *   passedIds?: Set<string>,
 *   parcelRotationDeg?: number,
 *   dwellProgressMap?: Record<string, number>,
 *   completionMode?: string,
 *   showParabolicArc?: boolean
 * }} [opts]
 */
export function syncThreeCheckpointMeshes(
  THREE,
  containerGroup,
  lodCheckpoints,
  {
    passedIds = new Set(),
    parcelRotationDeg = 0,
    dwellProgressMap = {},
    completionMode = 'all_any_order',
    showParabolicArc = true
  } = {}
) {
  if (!THREE || !containerGroup) return;
  while (containerGroup.children.length > 0) {
    const child = containerGroup.children.pop();
    child.traverse?.((node) => {
      node.geometry?.dispose?.();
      if (Array.isArray(node.material)) node.material.forEach((m) => m?.dispose?.());
      else node.material?.dispose?.();
    });
  }

  for (const cp of lodCheckpoints || []) {
    const isPassed = passedIds.has(cp.id) || Boolean(cp.passed);
    const isNext = Boolean(cp.isNextTarget);
    const baseHex = isPassed ? '#22c55e' : cp.color || '#00f0ff';
    const baseColor = new THREE.Color(baseHex);
    const opacity = isPassed ? 0.24 : isNext ? 0.72 : 0.42;

    const { east, south } = parcelLocalMetersToWorldMeters(
      Number(cp.dx || 0),
      Number(cp.dz || 0),
      parcelRotationDeg
    );
    const yawRad = parcelLocalYawToWorldYawRad(Number(cp.yawDeg ?? cp.yaw_deg ?? 0), parcelRotationDeg);
    const dy = Number(cp.dy || 0);
    const shape = String(cp.shape || 'cylinder');

    const holder = new THREE.Group();
    holder.position.set(east, dy, south);
    holder.rotation.y = yawRad;
    holder.userData = { checkpointId: cp.id, shape, isPassed, isNext };

    if (shape === 'cylinder') {
      const r = Math.max(0.5, Number(cp.radiusM ?? cp.radius_m ?? 2));
      const h = Math.max(0.5, Number(cp.heightM ?? cp.height_m ?? 3));
      const ringGeo = new THREE.TorusGeometry(r, isNext ? 0.08 : 0.05, 10, 32);
      ringGeo.rotateX(Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: Math.min(0.95, opacity + 0.2) });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.y = 0.06;
      holder.add(ring);

      const wallGeo = new THREE.CylinderGeometry(r, r, h, 24, 1, true);
      const wallMat = new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: opacity * 0.25,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.position.y = h * 0.5;
      holder.add(wall);
    } else if (shape === 'gate_plane') {
      const w = Math.max(0.5, Number(cp.widthM ?? cp.width_m ?? 2.5));
      const h = Math.max(0.5, Number(cp.heightM ?? cp.height_m ?? 3.0));
      const postGeo = new THREE.BoxGeometry(0.12, h, 0.12);
      const frameMat = new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: Math.min(0.95, opacity + 0.2) });
      const leftPost = new THREE.Mesh(postGeo, frameMat);
      leftPost.position.set(-w * 0.5, h * 0.5, 0);
      const rightPost = new THREE.Mesh(postGeo.clone(), frameMat.clone());
      rightPost.position.set(w * 0.5, h * 0.5, 0);
      const topBarGeo = new THREE.BoxGeometry(w + 0.12, 0.14, 0.14);
      const topBar = new THREE.Mesh(topBarGeo, frameMat.clone());
      topBar.position.set(0, h, 0);
      holder.add(leftPost, rightPost, topBar);

      const ribbonGeo = new THREE.PlaneGeometry(w, h);
      const ribbonMat = new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: opacity * 0.22,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
      ribbon.position.set(0, h * 0.5, 0);
      holder.add(ribbon);

      if (cp.oneWay || cp.one_way) {
        const coneGeo = new THREE.ConeGeometry(0.22, 0.48, 8);
        coneGeo.rotateX(Math.PI / 2);
        const cone = new THREE.Mesh(coneGeo, frameMat.clone());
        cone.position.set(0, h * 0.55, 0.32);
        holder.add(cone);
      }
    } else if (shape === 'box') {
      const w = Math.max(0.5, Number(cp.widthM ?? cp.width_m ?? 2.5));
      const d = Math.max(0.2, Number(cp.depthM ?? cp.depth_m ?? 2.5));
      const h = Math.max(0.5, Number(cp.heightM ?? cp.height_m ?? 3.0));
      const boxGeo = new THREE.BoxGeometry(w, h, d);
      const fillMat = new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: opacity * 0.18,
        depthWrite: false
      });
      const fill = new THREE.Mesh(boxGeo, fillMat);
      fill.position.y = h * 0.5;
      const edgesGeo = new THREE.EdgesGeometry(boxGeo);
      const lineMat = new THREE.LineBasicMaterial({ color: baseColor, transparent: true, opacity: Math.min(0.95, opacity + 0.25) });
      const wire = new THREE.LineSegments(edgesGeo, lineMat);
      wire.position.y = h * 0.5;
      holder.add(fill, wire);
    } else if (shape === 'sphere') {
      const r = Math.max(0.5, Number(cp.radiusM ?? cp.radius_m ?? 1.35));
      const sphGeo = new THREE.SphereGeometry(r, 18, 14);
      const sphMat = new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: opacity * 0.28,
        wireframe: false,
        depthWrite: false
      });
      const haloGeo = new THREE.TorusGeometry(r * 1.04, 0.045, 8, 28);
      const haloMat = new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: Math.min(0.95, opacity + 0.2) });
      holder.add(new THREE.Mesh(sphGeo, sphMat), new THREE.Mesh(haloGeo, haloMat));
    }

    // Optional live dwell-progress ground halo ring
    const dwellPct = Number(dwellProgressMap[cp.id] || 0);
    if (dwellPct > 0 && dwellPct < 1 && !isPassed) {
      const rDwell = Math.max(
        0.6,
        Number(cp.radiusM ?? (Number.isFinite(Number(cp.widthM)) ? Number(cp.widthM) * 0.5 : 1.5))
      );
      const arcGeo = new THREE.RingGeometry(rDwell * 0.78, rDwell * 0.94, 24, 1, 0, Math.PI * 2 * dwellPct);
      arcGeo.rotateX(-Math.PI / 2);
      const arcMat = new THREE.MeshBasicMaterial({
        color: '#facc15',
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide
      });
      const arc = new THREE.Mesh(arcGeo, arcMat);
      arc.position.y = 0.09;
      holder.add(arc);
    }

    containerGroup.add(holder);
  }

  // Render smooth 3D parabolic ghost arcs between consecutive ordered gates (e.g. Demo 07 & Circuit Run)
  if (showParabolicArc && completionMode === 'all_ordered' && (lodCheckpoints || []).length >= 2) {
    const hops = computeOrderedGateArcPoints(lodCheckpoints, {
      parcelRotationDeg,
      passedIds,
      segmentsPerHop: 14,
      gravityLiftM: 0.72
    });
    for (const hop of hops) {
      const vecs = hop.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const arcGeo = new THREE.BufferGeometry().setFromPoints(vecs);
      const lineMat =
        typeof THREE.LineDashedMaterial === 'function'
          ? new THREE.LineDashedMaterial({
              color: new THREE.Color(hop.color),
              dashSize: 0.28,
              gapSize: 0.16,
              transparent: true,
              opacity: hop.passed ? 0.35 : hop.isActiveHop ? 0.92 : 0.55
            })
          : new THREE.LineBasicMaterial({
              color: new THREE.Color(hop.color),
              transparent: true,
              opacity: hop.passed ? 0.35 : hop.isActiveHop ? 0.92 : 0.55
            });
      const arcLine = new THREE.Line(arcGeo, lineMat);
      arcLine.computeLineDistances?.();
      arcLine.userData = { checkpointArcHop: hop.hopIndex, isActiveHop: hop.isActiveHop };
      containerGroup.add(arcLine);

      // Add subtle floating trajectory bead dots along the active next hop for instant AR readability
      if (hop.isActiveHop && !hop.passed) {
        const beadGeo = new THREE.SphereGeometry(0.06, 8, 6);
        const beadMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(hop.color),
          transparent: true,
          opacity: 0.88
        });
        for (const fracIdx of [3, 7, 11]) {
          const bp = hop.points[fracIdx];
          if (!bp) continue;
          const bead = new THREE.Mesh(beadGeo.clone(), beadMat.clone());
          bead.position.set(bp.x, bp.y, bp.z);
          bead.userData = { checkpointArcBead: true, hopIndex: hop.hopIndex };
          containerGroup.add(bead);
        }
        beadGeo.dispose?.();
        beadMat.dispose?.();
      }
    }
  }
}

/**
 * Stateful live checkpoint tracker managing segment-crossing detection, dwell timers,
 * debounced batch sync to `POST /api/checkpoint-groups/:groupId/cross`, and offline retry queue.
 */
export function createCheckpointTracker({
  group,
  checkpoints = [],
  parcelVolume,
  initialPassedIds = [],
  debounceMs = 650,
  syncFn = null,
  onLocalPass = null,
  onDwellUpdate = null,
  onWrongDirection = null,
  onSyncResult = null,
  onSyncError = null
}) {
  let activeGroup = group || null;
  let allCheckpoints = Array.isArray(checkpoints) ? [...checkpoints] : [];
  let volume = parcelVolume || { centerLat: 0, centerLng: 0, widthMeters: 14, depthMeters: 14, heightMeters: 18, rotationDeg: 0 };
  const serverPassedIds = new Set(initialPassedIds || []);
  const localPassedIds = new Set(initialPassedIds || []);
  const dwellStartMs = new Map();
  let prevPoint = null;
  let pendingQueue = [];
  let retryQueue = [];
  let flushTimer = null;
  let flushing = false;
  let destroyed = false;

  const scheduleFlush = () => {
    if (destroyed || !syncFn || !activeGroup?.id) return;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush().catch(() => {});
    }, Math.max(50, debounceMs));
  };

  async function flush() {
    if (destroyed || flushing || !syncFn || !activeGroup?.id) return null;
    const batch = [...retryQueue, ...pendingQueue].slice(0, 50);
    if (batch.length === 0) return null;
    const takenFromRetry = Math.min(retryQueue.length, batch.length);
    const takenFromPending = batch.length - takenFromRetry;
    retryQueue = retryQueue.slice(takenFromRetry);
    pendingQueue = pendingQueue.slice(takenFromPending);
    flushing = true;
    try {
      const res = await syncFn(activeGroup.id, { samples: batch });
      if (Array.isArray(res?.progress?.passedCheckpointIds)) {
        serverPassedIds.clear();
        for (const id of res.progress.passedCheckpointIds) {
          serverPassedIds.add(id);
          localPassedIds.add(id);
        }
      }
      onSyncResult?.(res);
      return res;
    } catch (err) {
      // Preserve samples for offline retry unless rejected cleanly as 4xx replay/rule error
      const status = Number(err?.statusCode || err?.status || 0);
      if (!status || status >= 500 || status === 429) {
        retryQueue = [...batch, ...retryQueue].slice(-150);
      }
      onSyncError?.(err, batch);
      return null;
    } finally {
      flushing = false;
      if (pendingQueue.length > 0 && !destroyed) {
        scheduleFlush();
      }
    }
  }

  /**
   * Processes one device pose/GPS tick (`{ dx, dy, dz }` or `{ lat, lng, altitudeM }`).
   */
  function pushSample(rawSample) {
    if (destroyed || !activeGroup) return { newlyCrossed: [], dwellMap: {}, lod: [] };
    const nowMs = rawSample?.nowMs || Date.now();
    const detectionSource = String(rawSample?.detectionSource || 'gps').toLowerCase();
    const accuracyM = Math.max(0, Number(rawSample?.accuracyM ?? rawSample?.accuracy ?? 0) || 0);

    let curr;
    if (
      rawSample?.dx !== undefined &&
      rawSample?.dz !== undefined &&
      Number.isFinite(Number(rawSample.dx)) &&
      Number.isFinite(Number(rawSample.dz))
    ) {
      curr = {
        dx: Number(rawSample.dx),
        dy: Number.isFinite(Number(rawSample.dy)) ? Number(rawSample.dy) : 0,
        dz: Number(rawSample.dz)
      };
    } else if (
      rawSample?.lat !== undefined &&
      rawSample?.lng !== undefined &&
      Number.isFinite(Number(rawSample.lat)) &&
      Number.isFinite(Number(rawSample.lng))
    ) {
      curr = geoToParcelLocalPoint(
        { lat: Number(rawSample.lat), lng: Number(rawSample.lng), dy: rawSample.dy, altitudeM: rawSample.altitudeM },
        volume
      );
    } else {
      return { newlyCrossed: [], dwellMap: {}, lod: [] };
    }

    const toleranceM = computePositionToleranceMeters({ accuracyM, detectionSource });
    const ordered = [...allCheckpoints].sort(
      (a, b) => Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0)
    );
    const nextExpected = ordered.find((c) => !localPassedIds.has(c.id)) || null;

    const newlyCrossed = [];
    const dwellMap = {};
    let shouldEnqueue = false;
    let maxDwellHit = 0;

    for (const cp of ordered) {
      if (cp.enabled === false || cp.enabled === 0) continue;
      if (localPassedIds.has(cp.id)) continue;

      const reqDwell = Number(cp.dwellMs ?? cp.dwell_ms ?? 0);
      const res = doesSegmentCrossCheckpoint(prevPoint, curr, cp, { toleranceM });

      if (res.wrongDirection) {
        onWrongDirection?.(cp);
        continue;
      }

      if (reqDwell > 0) {
        const insideNow = isPointInCheckpoint(curr, cp, { toleranceM });
        if (insideNow) {
          if (!dwellStartMs.has(cp.id)) dwellStartMs.set(cp.id, nowMs);
          const elapsed = nowMs - dwellStartMs.get(cp.id);
          const ratio = Math.min(1, elapsed / reqDwell);
          dwellMap[cp.id] = ratio;
          if (elapsed < reqDwell) continue;
          maxDwellHit = Math.max(maxDwellHit, elapsed);
        } else {
          dwellStartMs.delete(cp.id);
          continue;
        }
      } else if (!res.crossed) {
        continue;
      }

      if (activeGroup.completionMode === 'all_ordered' && nextExpected && cp.id !== nextExpected.id) {
        continue;
      }

      localPassedIds.add(cp.id);
      dwellStartMs.delete(cp.id);
      newlyCrossed.push(cp);
      shouldEnqueue = true;
      onLocalPass?.(cp, { passedCount: localPassedIds.size, total: ordered.length });
    }

    onDwellUpdate?.(dwellMap);

    if (shouldEnqueue) {
      // Include prior anchor point so server-side segment-crossing matches exact trajectory
      if (prevPoint) {
        pendingQueue.push({
          dx: prevPoint.dx,
          dy: prevPoint.dy,
          dz: prevPoint.dz,
          accuracyM,
          dwellMs: 0,
          detectionSource,
          sampledAt: new Date(Math.max(0, nowMs - 150)).toISOString()
        });
      }
      pendingQueue.push({
        dx: curr.dx,
        dy: curr.dy,
        dz: curr.dz,
        accuracyM,
        dwellMs: maxDwellHit,
        detectionSource,
        passNonce: makePassNonce(),
        sampledAt: new Date(nowMs).toISOString()
      });
      scheduleFlush();
    }

    prevPoint = curr;
    const lod = selectSpatialLodCheckpoints(allCheckpoints, curr, {
      passedIds: localPassedIds,
      visibility: activeGroup.visibility || 'visible',
      completionMode: activeGroup.completionMode || 'all_any_order'
    });
    return { newlyCrossed, dwellMap, lod, currentLocalPoint: curr };
  }

  return {
    pushSample,
    flush,
    getState: () => ({
      passedIds: new Set(localPassedIds),
      serverPassedIds: new Set(serverPassedIds),
      pendingCount: pendingQueue.length,
      retryCount: retryQueue.length,
      prevPoint
    }),
    updateCourse: ({ group: nextGroup, checkpoints: nextCps, parcelVolume: nextVol, passedIds }) => {
      if (nextGroup) activeGroup = nextGroup;
      if (Array.isArray(nextCps)) allCheckpoints = [...nextCps];
      if (nextVol) volume = nextVol;
      if (Array.isArray(passedIds)) {
        serverPassedIds.clear();
        localPassedIds.clear();
        for (const id of passedIds) {
          serverPassedIds.add(id);
          localPassedIds.add(id);
        }
      }
    },
    resetLocal: () => {
      serverPassedIds.clear();
      localPassedIds.clear();
      dwellStartMs.clear();
      pendingQueue = [];
      retryQueue = [];
      prevPoint = null;
    },
    destroy: () => {
      destroyed = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    }
  };
}
