/**
 * Pure helpers connecting NotificationCenter alerts to the feature/view the user is
 * currently inside, plus building actionable Saved Draft notifications.
 *
 * - If the user is currently inside the feature an alert points to (e.g., Live Chat for
 *   that land, Drafts/Publish for a draft alert, Land Details, Sculpture Viewer, Snapshot
 *   Viewer, or Pair/Approvals), we suppress the redundant notification alert badge and
 *   record that feature as visited so the notification displays a clear checkmark (`✓`)
 *   on the right.
 */

function toNormalizedSet(values, { uppercase = false } = {}) {
  const out = new Set();
  if (!values) return out;
  const list = values instanceof Set ? Array.from(values) : Array.isArray(values) ? values : [values];
  for (const raw of list) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    out.add(uppercase ? clean.toUpperCase() : clean);
  }
  return out;
}

export function normalizeActiveFeatures(activeFeatures = null) {
  if (!activeFeatures || typeof activeFeatures !== 'object') {
    return {
      chatParcelIds: new Set(),
      landParcelIds: new Set(),
      sculptureIds: new Set(),
      snapshotIds: new Set(),
      draftsActive: false,
      approvalsOpen: false
    };
  }
  return {
    chatParcelIds: toNormalizedSet(activeFeatures.chatParcelIds, { uppercase: true }),
    landParcelIds: toNormalizedSet(activeFeatures.landParcelIds, { uppercase: true }),
    sculptureIds: toNormalizedSet(activeFeatures.sculptureIds),
    snapshotIds: toNormalizedSet(activeFeatures.snapshotIds),
    draftsActive: Boolean(activeFeatures.draftsActive),
    approvalsOpen: Boolean(activeFeatures.approvalsOpen)
  };
}

/**
 * Resolves a stable feature identifier for a notification item so NotificationCenter
 * can suppress alerts while the user is inside that feature and show a right-side `✓`
 * checkmark letting them know they have already been there.
 */
export function resolveNotificationFeatureKey(item) {
  if (!item || typeof item !== 'object') return '';
  const parcelId = String(item.parcelId || item.meta?.parcelId || '').trim().toUpperCase();
  const sculptureId = String(item.sculptureId || item.meta?.sculptureId || '').trim();
  const snapshotId = String(item.meta?.snapshotId || '').trim();
  const actionType = String(item.actionType || '').trim();

  if (item.isLiveLandChat || actionType === 'open_land_chat') {
    return parcelId ? `chat:${parcelId}` : 'chat';
  }
  if (item.isDraftAlert || actionType === 'resume_draft' || item.category === 'drafts') {
    return 'drafts';
  }
  if (actionType === 'open_snapshot') {
    return snapshotId ? `snapshot:${snapshotId}` : 'snapshot';
  }
  if (actionType === 'open_land_approval') {
    return 'approvals';
  }
  if (actionType === 'open_sculpture' && sculptureId) {
    return `sculpture:${sculptureId}`;
  }
  if (
    (actionType === 'open_land' || actionType === 'open_land_manage' || actionType === 'manage_land') &&
    parcelId
  ) {
    return `land:${parcelId}`;
  }
  if (sculptureId) {
    return `sculpture:${sculptureId}`;
  }
  if (parcelId) {
    return `land:${parcelId}`;
  }
  return '';
}

/**
 * Returns the set of feature keys currently active in the UI.
 */
export function collectActiveFeatureKeys(activeFeatures = null) {
  const norm = normalizeActiveFeatures(activeFeatures);
  const keys = new Set();
  for (const pid of norm.chatParcelIds) keys.add(`chat:${pid}`);
  for (const pid of norm.landParcelIds) keys.add(`land:${pid}`);
  for (const sid of norm.sculptureIds) keys.add(`sculpture:${sid}`);
  for (const snapId of norm.snapshotIds) keys.add(`snapshot:${snapId}`);
  if (norm.draftsActive) keys.add('drafts');
  if (norm.approvalsOpen) keys.add('approvals');
  return keys;
}

/**
 * Returns true if the user is currently inside the exact feature that `item` notifies about.
 */
export function isNotificationInActiveFeature(item, activeFeatures = null) {
  if (!item || !activeFeatures) return false;
  const norm = normalizeActiveFeatures(activeFeatures);
  const parcelId = String(item.parcelId || item.meta?.parcelId || '').trim().toUpperCase();
  const sculptureId = String(item.sculptureId || item.meta?.sculptureId || '').trim();
  const snapshotId = String(item.meta?.snapshotId || '').trim();
  const actionType = String(item.actionType || '').trim();

  if (item.isLiveLandChat || actionType === 'open_land_chat') {
    return Boolean(parcelId && norm.chatParcelIds.has(parcelId));
  }
  if (item.isDraftAlert || actionType === 'resume_draft' || item.category === 'drafts') {
    return norm.draftsActive;
  }
  if (actionType === 'open_snapshot') {
    return Boolean(snapshotId && norm.snapshotIds.has(snapshotId));
  }
  if (actionType === 'open_land_approval') {
    return norm.approvalsOpen;
  }
  if (actionType === 'open_sculpture') {
    return Boolean(sculptureId && norm.sculptureIds.has(sculptureId));
  }
  if (actionType === 'open_land' || actionType === 'open_land_manage' || actionType === 'manage_land') {
    return Boolean(parcelId && norm.landParcelIds.has(parcelId));
  }
  if (sculptureId && norm.sculptureIds.has(sculptureId)) return true;
  if (parcelId && norm.landParcelIds.has(parcelId)) return true;
  return false;
}

/**
 * Builds an actionable NotificationCenter alert whenever the user has one or more
 * unfinished/saved drafts ready to resume, finish, and place in AR.
 */
export function buildSavedDraftNotification({
  cloudDrafts = [],
  localVoxelsCount = 0,
  localTitle = '',
  activeDraftId = ''
} = {}) {
  const validCloud = (Array.isArray(cloudDrafts) ? cloudDrafts : []).filter(
    (d) =>
      d &&
      d.id &&
      (Number(d.voxelCount || (Array.isArray(d.voxels) ? d.voxels.length : 0)) > 0 ||
        Boolean(String(d.title || '').trim()))
  );
  const safeLocalCount = Math.max(0, Math.round(Number(localVoxelsCount) || 0));
  const cleanActiveId = String(activeDraftId || '').trim();
  const localRepresentedInCloud = Boolean(
    cleanActiveId && validCloud.some((d) => String(d.id) === cleanActiveId)
  );
  const hasUnsyncedLocal = safeLocalCount > 0 && !localRepresentedInCloud;

  const totalCount = validCloud.length + (hasUnsyncedLocal ? 1 : 0);
  if (totalCount <= 0) return null;

  const primaryCloud = validCloud[0] || null;
  const primaryDraft = primaryCloud
    ? {
        ...primaryCloud,
        isLocal: false
      }
    : {
        id: cleanActiveId || 'local-draft',
        isLocal: true,
        title: String(localTitle || '').trim() || 'Untitled Draft',
        voxelCount: safeLocalCount
      };

  const primaryTitle = String(primaryDraft.title || '').trim() || 'Untitled Draft';
  const primaryBlocks = Math.max(
    0,
    Math.round(
      Number(
        primaryDraft.voxelCount ??
          (Array.isArray(primaryDraft.voxels) ? primaryDraft.voxels.length : safeLocalCount)
      ) || 0
    )
  );
  const latestStamp = String(primaryCloud?.updatedAt || primaryCloud?.createdAt || primaryBlocks);
  const draftKey = `drafts:${totalCount}:${primaryDraft.id || 'local'}:${latestStamp}`;

  const title =
    totalCount === 1
      ? `Draft ready: ${primaryTitle}`
      : `${totalCount} saved drafts ready`;
  const message =
    totalCount === 1
      ? primaryBlocks > 0
        ? `${primaryBlocks} block${primaryBlocks === 1 ? '' : 's'} saved — resume to finish and place in AR.`
        : 'Saved draft ready — resume to finish and place in AR.'
      : `Latest: "${primaryTitle}" — pick a draft to finish and place in AR.`;

  return {
    id: `saved-draft-notif:${primaryDraft.id || 'local'}`,
    draftKey,
    isDraftAlert: true,
    isSyntheticPending: true,
    category: 'drafts',
    severity: 'action',
    draftCount: totalCount,
    primaryDraft,
    title,
    message,
    actionType: 'resume_draft',
    actionLabel: totalCount === 1 ? 'Resume & Place' : 'Resume Draft',
    createdAt: primaryCloud?.updatedAt || primaryCloud?.createdAt || '',
    meta: {
      draftId: primaryDraft.isLocal ? '' : String(primaryDraft.id || ''),
      draftCount: totalCount,
      hasLocalDraft: safeLocalCount > 0,
      blockCount: primaryBlocks
    }
  };
}
