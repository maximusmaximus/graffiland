import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildPendingPreviewQueue,
  getPendingPreviewQueuePosition,
  resolvePendingApprovalAdvance,
  stepPendingPreviewQueue
} from '../client/src/utils/pendingApprovalPreview.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function makePendingModelReq(id, title, parcelId = 'GLAND-9Q8YYWE3', extra = {}) {
  return {
    id,
    status: 'pending',
    action: 'create_sculpture',
    parcelId,
    parcelName: extra.parcelName || 'BUY BITCOIN Spring Mountain',
    agentName: extra.agentName || 'Spray.land Testing 1',
    summaryTitle: `Place "${title}"`,
    payload: {
      title,
      description: `Preview for ${title}`,
      modelFormat: 'glb',
      hasAttachedModel: true,
      modelScale: 1,
      ...(extra.payload || {})
    },
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    ...extra
  };
}

function makePendingLandActionReq(id, action = 'update_land_volume', parcelId = 'GLAND-9Q8YYWE3') {
  return {
    id,
    status: 'pending',
    action,
    parcelId,
    parcelName: 'BUY BITCOIN Spring Mountain',
    agentName: 'Spray.land Testing 1',
    summaryTitle: 'Resize Land Volume',
    payload: { widthMeters: 30, depthMeters: 30, heightMeters: 40 }
  };
}

test('resolvePendingApprovalAdvance steps sequentially through multi-item approval queue and closes when empty', () => {
  const queue = [
    makePendingModelReq('req-1', 'BUY BITCOIN Angles'),
    makePendingModelReq('req-2', 'Neon Tower'),
    makePendingModelReq('req-3', 'Solar Arch')
  ];

  // Approving item 1 of 3 advances directly to item 2 (preserving returnToNotificationsOnClose)
  const step1 = resolvePendingApprovalAdvance({
    pendingRequests: queue,
    currentRequestId: 'req-1',
    returnToNotificationsOnClose: true
  });
  assert.equal(step1.nextPreview?.pendingRequestId, 'req-2');
  assert.equal(step1.nextPreview?.title, 'Neon Tower');
  assert.equal(step1.nextPreview?.returnToNotificationsOnClose, true);
  assert.equal(step1.remainingPreviewCount, 2);
  assert.equal(step1.remainingTotalCount, 2);

  // Approving item 2 of remaining 2 advances directly to item 3
  const step2 = resolvePendingApprovalAdvance({
    pendingRequests: queue.slice(1),
    currentRequestId: 'req-2',
    returnToNotificationsOnClose: true
  });
  assert.equal(step2.nextPreview?.pendingRequestId, 'req-3');
  assert.equal(step2.nextPreview?.title, 'Solar Arch');
  assert.equal(step2.remainingPreviewCount, 1);

  // Approving the final item returns null so the modal closes cleanly
  const step3 = resolvePendingApprovalAdvance({
    pendingRequests: queue.slice(2),
    currentRequestId: 'req-3',
    returnToNotificationsOnClose: true
  });
  assert.equal(step3.nextPreview, null);
  assert.equal(step3.nextHydrateRequest, null);
  assert.equal(step3.nextNonPreviewRequest, null);
  assert.equal(step3.remainingPreviewCount, 0);
  assert.equal(step3.remainingTotalCount, 0);
});

test('resolvePendingApprovalAdvance wraps cleanly when approving the last item while earlier items remain', () => {
  const queue = [
    makePendingModelReq('req-1', 'First Model'),
    makePendingModelReq('req-2', 'Second Model'),
    makePendingModelReq('req-3', 'Last Model')
  ];

  const afterLast = resolvePendingApprovalAdvance({
    pendingRequests: queue,
    currentRequestId: 'req-3'
  });
  assert.equal(afterLast.nextPreview?.pendingRequestId, 'req-1');
  assert.equal(afterLast.remainingPreviewCount, 2);
});

test('resolvePendingApprovalAdvance falls back to hydrate or non-preview pending request when no 3D previews remain', () => {
  const mixed = [
    makePendingModelReq('req-1', 'Only 3D Preview'),
    makePendingLandActionReq('req-2', 'update_land_volume', 'GLAND-9Q8YYWE3')
  ];
  const afterModel = resolvePendingApprovalAdvance({
    pendingRequests: mixed,
    currentRequestId: 'req-1'
  });
  assert.equal(afterModel.nextPreview, null);
  assert.equal(afterModel.nextHydrateRequest, null);
  assert.equal(afterModel.nextNonPreviewRequest?.id, 'req-2');
  assert.equal(afterModel.remainingTotalCount, 1);

  const strippedVoxelPending = {
    id: 'req-voxel-compact',
    status: 'pending',
    action: 'create_sculpture',
    parcelId: 'GLAND-9Q8YYWE3',
    payload: { title: 'Compact Voxel Art', voxelCount: 42 }
  };
  const afterModelWithCompact = resolvePendingApprovalAdvance({
    pendingRequests: [makePendingModelReq('req-1', 'Model A'), strippedVoxelPending],
    currentRequestId: 'req-1'
  });
  assert.equal(afterModelWithCompact.nextPreview, null);
  assert.equal(afterModelWithCompact.nextHydrateRequest?.id, 'req-voxel-compact');
});

test('getPendingPreviewQueuePosition and stepPendingPreviewQueue support manual prev/next navigation', () => {
  const queue = [
    makePendingModelReq('req-1', 'Alpha'),
    makePendingModelReq('req-2', 'Beta'),
    makePendingModelReq('req-3', 'Gamma')
  ];
  assert.equal(buildPendingPreviewQueue(queue).length, 3);

  const pos1 = getPendingPreviewQueuePosition(queue, 'req-1');
  assert.equal(pos1.currentNumber, 1);
  assert.equal(pos1.total, 3);
  assert.equal(pos1.nextTitle, 'Beta');
  assert.equal(pos1.prevTitle, 'Gamma');

  const next = stepPendingPreviewQueue({
    pendingRequests: queue,
    currentRequestId: 'req-1',
    direction: 1,
    returnToNotificationsOnClose: true
  });
  assert.equal(next?.pendingRequestId, 'req-2');
  assert.equal(next?.returnToNotificationsOnClose, true);

  const prevWrapped = stepPendingPreviewQueue({
    pendingRequests: queue,
    currentRequestId: 'req-1',
    direction: -1
  });
  assert.equal(prevWrapped?.pendingRequestId, 'req-3');
});

test('DesktopHub, MobileStudio, PlotVisitView, and SculptureModal wire automatic next-item advance', () => {
  const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
  const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
  const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/SculptureModal.jsx'), 'utf8');

  assert.match(desktopSrc, /resolvePendingApprovalAdvance/);
  assert.match(desktopSrc, /pendingQueueInfo=\{desktopPendingQueueInfo\}/);
  assert.match(desktopSrc, /onStepPendingPreview=\{handleStepDesktopPendingPreview\}/);

  assert.match(mobileSrc, /resolvePendingApprovalAdvance/);
  assert.match(mobileSrc, /advanceMobilePendingPreview\(reqItem\.id/);
  assert.match(mobileSrc, /pendingQueueInfo=\{mobilePendingQueueInfo\}/);
  assert.match(mobileSrc, /onStepPendingPreview=\{handleStepMobilePendingPreview\}/);

  assert.match(plotSrc, /resolvePendingApprovalAdvance/);
  assert.match(plotSrc, /setSelectedSculptureId\(nextAdvance\.nextPreview\.id\)/);

  assert.match(modalSrc, /data-testid="preview-queue-nav"/);
  assert.match(modalSrc, /data-testid="preview-queue-next-btn"/);
  assert.match(modalSrc, /key=\{isPendingPreview \? sculpture\.id \|\| sculpture\.pendingRequestId : 'live-studio'\}/);
});
