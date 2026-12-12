import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import {
  MAX_BULK_GENERATE_COUNT,
  exportCheckpointsToJson,
  generatePresetCheckpoints,
  parseBulkCheckpointsText
} from '../utils/checkpointPresets.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const SHAPE_OPTIONS = [
  { value: 'cylinder', label: '⭕ Cylinder Ring' },
  { value: 'gate_plane', label: '🚪 Walk-Through Arch' },
  { value: 'box', label: '⬜ 3D Box Zone' },
  { value: 'sphere', label: '🔮 3D Sphere Orb' }
];

const MODE_LABELS = {
  all_any_order: 'Any Order',
  all_ordered: 'Strict Order (1→N)',
  k_of_n: 'K of N'
};

const ACTION_OPTIONS = [
  { value: 'notify', label: '📣 Notify Player' },
  { value: 'fire_trigger', label: '⚡ Fire Trigger' },
  { value: 'reveal_hidden_link', label: '🔗 Reveal Hidden Link' },
  { value: 'reveal_hidden_trigger', label: '🕵️ Reveal Hidden Trigger' },
  { value: 'open_link', label: '🌐 Open Link URL' },
  { value: 'unlock_consensus_key', label: '🔑 Arm Physical Consensus Key' },
  { value: 'transport_viewport', label: '🌀 Teleport Viewport to Land' },
  { value: 'unlock_checkpoint_group', label: '⛓️ Unlock Next Checkpoint Course' },
  { value: 'reward', label: '🏆 Award Badge / Faucet Drop' },
  { value: 'webhook_event', label: '🪝 Emit Webhook Event' },
  { value: 'custom', label: '✨ Custom Payload' }
];

const DEFAULT_COLORS = ['#00f0ff', '#10b981', '#a78bfa', '#f472b6', '#f59e0b', '#38bdf8'];
const PAGE_SIZE = 50;
const BATCH_CHUNK_SIZE = 200;

/**
 * Interactive Spatial Checkpoints & Gate Courses modal:
 * - Unlimited courses & checkpoints per Land (chunked 200/request batch upload + paginated table)
 * - 2D SVG Land-local Floor-Plan Click-to-Place Editor (cylinder, gate_plane, box, sphere)
 * - "When All Met → Activate Feature" target picker (Triggers, Links, Consensus Keys, Chained Groups)
 * - Landholder Desktop/Mobile Test Walk Simulator (`preview_sim`) calling real `/cross` verification
 */
export default function CheckpointsModal({
  open = false,
  parcelId = '',
  parcelName = '',
  triggers = [],
  links = [],
  user = null,
  isMobile = false,
  onChanged = null,
  onClose = null
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const svgRef = useRef(null);

  const [groups, setGroups] = useState([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [parcelVolume, setParcelVolume] = useState({
    widthMeters: 14,
    depthMeters: 14,
    heightMeters: 18,
    rotationDeg: 0
  });
  const [role, setRole] = useState('other_human');
  const [canManage, setCanManage] = useState(false);
  const [consensusKeys, setConsensusKeys] = useState([]);

  // Selected group paginated checkpoints, progress & Top-10 IRL leaderboard
  const [checkpoints, setCheckpoints] = useState([]);
  const [cpTotal, setCpTotal] = useState(0);
  const [cpOffset, setCpOffset] = useState(0);
  const [cpHasMore, setCpHasMore] = useState(false);
  const [progress, setProgress] = useState(null);
  const [leaderboard, setLeaderboard] = useState(null);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);

  // Sub-views & status
  const [modeTab, setModeTab] = useState('editor'); // 'editor' | 'simulator' | 'leaderboard' | 'create'
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // New Group form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newMode, setNewMode] = useState('all_any_order');
  const [newReqK, setNewReqK] = useState(2);
  const [newResetSec, setNewResetSec] = useState(0);
  const [newRepeatable, setNewRepeatable] = useState(false);
  const [newCooldownSec, setNewCooldownSec] = useState(0);
  const [newLeaderboardEnabled, setNewLeaderboardEnabled] = useState(false);
  const [newVisibility, setNewVisibility] = useState('visible');
  const [newPresence, setNewPresence] = useState('gps_or_ar');
  const [newMaxSpeed, setNewMaxSpeed] = useState(15);
  const [newPrereqId, setNewPrereqId] = useState('');
  const [newActionType, setNewActionType] = useState('notify');
  const [newTargetId, setNewTargetId] = useState('');
  const [newActionMsg, setNewActionMsg] = useState('');
  const [newBadgeLabel, setNewBadgeLabel] = useState('');
  const [newRewardEth, setNewRewardEth] = useState(0);

  // Pending draft checkpoint queue on 2D floor-plan
  const [draftShape, setDraftShape] = useState('cylinder');
  const [draftLabel, setDraftLabel] = useState('');
  const [draftRadiusM, setDraftRadiusM] = useState(1.6);
  const [draftWidthM, setDraftWidthM] = useState(2.6);
  const [draftDepthM, setDraftDepthM] = useState(2.2);
  const [draftHeightM, setDraftHeightM] = useState(3.0);
  const [draftDy, setDraftDy] = useState(0);
  const [draftYawDeg, setDraftYawDeg] = useState(0);
  const [draftOneWay, setDraftOneWay] = useState(false);
  const [draftDwellMs, setDraftDwellMs] = useState(0);
  const [draftReqAlt, setDraftReqAlt] = useState(false);
  const [draftColor, setDraftColor] = useState('#00f0ff');
  const [pendingDrafts, setPendingDrafts] = useState([]);
  const [bulkPreset, setBulkPreset] = useState('ring');
  const [bulkCount, setBulkCount] = useState(8);
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [importText, setImportText] = useState('');
  const importFileRef = useRef(null);

  // Test Walk Simulator state
  const [simDy, setSimDy] = useState(0);
  const [simDwellMs, setSimDwellMs] = useState(0);
  const [simPath, setSimPath] = useState([]);
  const [simLastResult, setSimLastResult] = useState(null);

  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) || null,
    [groups, selectedGroupId]
  );

  const passedIdSet = useMemo(
    () => new Set(progress?.passedCheckpointIds || []),
    [progress]
  );

  const loadGroups = useCallback(
    async (preferGroupId = '') => {
      if (!parcelId) return;
      setLoading(true);
      try {
        const [grpRes, keyRes] = await Promise.all([
          api.listCheckpointGroups(parcelId, { includeHidden: true, limit: 100 }),
          api.listPhysicalConsensusKeys(parcelId).catch(() => ({ keys: [] }))
        ]);
        const list = Array.isArray(grpRes?.groups) ? grpRes.groups : [];
        setGroups(list);
        if (grpRes?.parcelVolume) setParcelVolume(grpRes.parcelVolume);
        if (grpRes?.role) setRole(grpRes.role);
        setCanManage(Boolean(grpRes?.canManage));
        setConsensusKeys(Array.isArray(keyRes?.keys) ? keyRes.keys : []);

        const nextId =
          (preferGroupId && list.some((g) => g.id === preferGroupId) && preferGroupId) ||
          (selectedGroupId && list.some((g) => g.id === selectedGroupId) && selectedGroupId) ||
          list[0]?.id ||
          '';
        setSelectedGroupId(nextId);
        if (!nextId && list.length === 0) setModeTab('create');
      } catch (err) {
        setErrorMsg(err?.message || 'Could not load checkpoint courses.');
      } finally {
        setLoading(false);
      }
    },
    [parcelId, selectedGroupId]
  );

  const loadLeaderboard = useCallback(async (groupId) => {
    if (!groupId) {
      setLeaderboard(null);
      return;
    }
    setLeaderboardLoading(true);
    try {
      const lbRes = await api.getCheckpointLeaderboard(groupId, 10);
      setLeaderboard(lbRes || null);
    } catch {
      setLeaderboard(null);
    } finally {
      setLeaderboardLoading(false);
    }
  }, []);

  const loadSelectedGroupDetails = useCallback(
    async (groupId, offset = 0) => {
      if (!groupId) {
        setCheckpoints([]);
        setCpTotal(0);
        setCpHasMore(false);
        setProgress(null);
        setLeaderboard(null);
        return;
      }
      try {
        const [cpRes, progRes] = await Promise.all([
          api.listCheckpoints(groupId, { includeHidden: true, offset, limit: PAGE_SIZE }),
          api.getCheckpointProgress(groupId).catch(() => ({ progress: null }))
        ]);
        setCheckpoints(Array.isArray(cpRes?.checkpoints) ? cpRes.checkpoints : []);
        setCpTotal(Number(cpRes?.total || 0));
        setCpOffset(Number(cpRes?.offset || offset));
        setCpHasMore(Boolean(cpRes?.hasMore));
        if (cpRes?.parcelVolume) setParcelVolume(cpRes.parcelVolume);
        setProgress(progRes?.progress || null);
      } catch (err) {
        setErrorMsg(err?.message || 'Could not load checkpoints.');
      }
      loadLeaderboard(groupId);
    },
    [loadLeaderboard]
  );

  useEffect(() => {
    if (open && parcelId) {
      setErrorMsg('');
      setNotice('');
      setPendingDrafts([]);
      setSimPath([]);
      setSimLastResult(null);
      loadGroups();
    }
  }, [open, parcelId, loadGroups]);

  useEffect(() => {
    if (open && selectedGroupId) {
      loadSelectedGroupDetails(selectedGroupId, 0);
    }
  }, [open, selectedGroupId, loadSelectedGroupDetails]);

  if (!open) return null;

  const isProposalRole = role !== 'landholder';
  const halfW = Math.max(1, Number(parcelVolume.widthMeters || 14) / 2);
  const halfD = Math.max(1, Number(parcelVolume.depthMeters || 14) / 2);
  const heightM = Math.max(1, Number(parcelVolume.heightMeters || 18));

  const svgSize = 260;
  const pad = 18;
  const inner = svgSize - pad * 2;
  const toSvgX = (dx) => pad + ((dx + halfW) / (halfW * 2)) * inner;
  const toSvgY = (dz) => pad + ((dz + halfD) / (halfD * 2)) * inner;
  const scaleX = (m) => (m / (halfW * 2)) * inner;
  const scaleY = (m) => (m / (halfD * 2)) * inner;

  const handleFloorPlanClick = async (e) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * svgSize;
    const py = ((e.clientY - rect.top) / rect.height) * svgSize;
    const dx = Math.max(-halfW, Math.min(halfW, Number((((px - pad) / inner) * 2 * halfW - halfW).toFixed(2))));
    const dz = Math.max(-halfD, Math.min(halfD, Number((((py - pad) / inner) * 2 * halfD - halfD).toFixed(2))));

    if (modeTab === 'simulator' && selectedGroup) {
      const nextPt = {
        dx,
        dy: Number(simDy || 0),
        dz,
        dwellMs: Number(simDwellMs || 0),
        detectionSource: 'preview_sim',
        sampledAt: new Date().toISOString()
      };
      const prevPt = simPath.length > 0 ? simPath[simPath.length - 1] : null;
      setSimPath((prev) => [...prev.slice(-40), nextPt]);
      setBusy('sim');
      setErrorMsg('');
      try {
        const res = await api.crossCheckpointGroup(selectedGroup.id, {
          samples: [nextPt],
          ...(prevPt ? { prevDx: prevPt.dx, prevDy: prevPt.dy, prevDz: prevPt.dz } : {})
        });
        setSimLastResult(res);
        setProgress(res?.progress || null);
        if (res?.completedNow) {
          triggerHaptic('success');
          const msg =
            res?.activationResult?.message ||
            `All checkpoints cleared! Activated ${selectedGroup.onCompleteActionType}.`;
          setNotice(msg);
          notifySettingsSaved(msg);
          await loadGroups(selectedGroup.id);
          onChanged?.();
        } else if (res?.newlyPassed?.length > 0) {
          triggerHaptic('tap');
          setNotice(res.newlyPassed.map((p) => p.onPassMessage || `Passed ${p.label}`).join(' · '));
        } else if (res?.rejected?.length > 0) {
          const r = res.rejected[0];
          setErrorMsg(
            `Skipped ${r.label}: ${String(r.reason || 'blocked').replace(/_/g, ' ')}`
          );
        }
      } catch (err) {
        setErrorMsg(err?.message || 'Test Walk step failed.');
      } finally {
        setBusy('');
      }
      return;
    }

    if (modeTab === 'editor') {
      triggerHaptic('tap');
      const idx = cpTotal + pendingDrafts.length;
      const color = draftColor || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      setPendingDrafts((prev) => [
        ...prev,
        {
          sortOrder: idx,
          label: draftLabel.trim() || `CP ${idx + 1}`,
          shape: draftShape,
          dx,
          dy: draftShape === 'sphere' ? Math.max(0.5, Number(draftDy || 1.8)) : Number(draftDy || 0),
          dz,
          radiusM: Number(draftRadiusM || 1.6),
          widthM: Number(draftWidthM || 2.6),
          depthM: draftShape === 'gate_plane' ? 0.5 : Number(draftDepthM || 2.2),
          heightM: Number(draftHeightM || 3.0),
          yawDeg: Number(draftYawDeg || 0),
          oneWay: draftShape === 'gate_plane' ? Boolean(draftOneWay) : false,
          dwellMs: Number(draftDwellMs || 0),
          requireAltitudeMatch: draftShape === 'sphere' ? true : Boolean(draftReqAlt),
          color
        }
      ]);
      setDraftLabel('');
    }
  };

  const handleGeneratePreset = () => {
    const startIdx = cpTotal + pendingDrafts.length;
    const generated = generatePresetCheckpoints(bulkPreset, {
      count: Number(bulkCount || 8),
      parcelVolume,
      startIndex: startIdx,
      shape: draftShape,
      radiusM: Number(draftRadiusM || 1.4),
      widthM: Number(draftWidthM || 2.2),
      depthM: Number(draftDepthM || 1.8),
      heightM: Number(draftHeightM || 3.0),
      dy: Number(draftDy || 0),
      oneWay: Boolean(draftOneWay),
      dwellMs: Number(draftDwellMs || 0),
      requireAltitudeMatch: Boolean(draftReqAlt)
    });
    triggerHaptic('tap');
    setPendingDrafts((prev) => [...prev, ...generated]);
    setErrorMsg('');
    setNotice(
      `Queued ${generated.length} ${bulkPreset} checkpoints (auto-chunked in ${BATCH_CHUNK_SIZE}-item batches on Save).`
    );
  };

  const handleStageBulkImport = (rawSource = null) => {
    const text = String(typeof rawSource === 'string' ? rawSource : importText || '').trim();
    if (!text.startsWith('[') && !text.startsWith('{')) {
      setErrorMsg('Paste or upload a valid JSON array or { "checkpoints": [...] } file.');
      return;
    }
    const parsed = parseBulkCheckpointsText(text, {
      parcelVolume,
      startIndex: cpTotal + pendingDrafts.length,
      defaults: {
        shape: draftShape,
        radiusM: Number(draftRadiusM || 1.6),
        widthM: Number(draftWidthM || 2.5),
        depthM: Number(draftDepthM || 2.2),
        heightM: Number(draftHeightM || 3.0),
        dy: Number(draftDy || 0),
        yawDeg: Number(draftYawDeg || 0),
        oneWay: Boolean(draftOneWay),
        dwellMs: Number(draftDwellMs || 0),
        requireAltitudeMatch: Boolean(draftReqAlt)
      }
    });
    if (!parsed.ok || parsed.format !== 'json') {
      setErrorMsg(parsed.ok ? 'Only JSON checkpoint arrays or { "checkpoints": [...] } files are supported here.' : parsed.error || 'Could not parse JSON checkpoint import.');
      return;
    }
    triggerHaptic('success');
    setPendingDrafts((prev) => [...prev, ...parsed.checkpoints]);
    setImportText('');
    setShowImportDrawer(false);
    setErrorMsg('');
    const warnNote = parsed.warnings.length > 0 ? ` (${parsed.warnings[0]})` : '';
    setNotice(
      `Staged ${parsed.checkpoints.length} ${parsed.format.toUpperCase()} checkpoint(s)${warnNote} — click Save to upload in ${BATCH_CHUNK_SIZE}-item batches.`
    );
  };

  const handleImportFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('Import file exceeds 5 MB limit.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setImportText(content);
      handleStageBulkImport(content);
    };
    reader.onerror = () => setErrorMsg('Could not read import file.');
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExportJson = () => {
    const list = [...checkpoints, ...pendingDrafts];
    if (list.length === 0) return;
    const doc = exportCheckpointsToJson(list, {
      groupName: selectedGroup?.name || 'Checkpoints',
      parcelId
    });
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = String(selectedGroup?.name || parcelId || 'checkpoints')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    a.download = `${slug || 'checkpoints'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(`Exported ${list.length} checkpoint(s) as JSON.`);
  };

  const handleSavePendingDrafts = async () => {
    if (!selectedGroup || pendingDrafts.length === 0 || busy) return;
    setBusy('saveBatch');
    setErrorMsg('');
    setNotice('');
    try {
      let totalSent = 0;
      let proposedCount = 0;
      for (let i = 0; i < pendingDrafts.length; i += BATCH_CHUNK_SIZE) {
        const chunk = pendingDrafts.slice(i, i + BATCH_CHUNK_SIZE);
        const res = await api.addCheckpointsBatch(selectedGroup.id, chunk);
        if (res?.mode === 'proposed') proposedCount += 1;
        totalSent += chunk.length;
      }
      triggerHaptic('success');
      setPendingDrafts([]);
      const msg =
        proposedCount > 0
          ? `Proposed ${totalSent} checkpoint(s) in ${proposedCount} batch(es) to "${selectedGroup.name}".`
          : `Saved ${totalSent} checkpoint(s) to "${selectedGroup.name}"!`;
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadGroups(selectedGroup.id);
      await loadSelectedGroupDetails(selectedGroup.id, cpOffset);
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save checkpoints batch.');
    } finally {
      setBusy('');
    }
  };

  const handleCreateGroup = async (e) => {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    setBusy('createGroup');
    setErrorMsg('');
    setNotice('');
    try {
      const payload = {
        message: newActionMsg.trim() || undefined,
        badgeLabel: newBadgeLabel.trim() || undefined,
        rewardAmountEth: newActionType === 'reward' ? Number(newRewardEth || 0) : undefined,
        url: newActionType === 'open_link' ? newTargetId.trim() : undefined,
        targetParcelId: newActionType === 'transport_viewport' ? newTargetId.trim() : undefined
      };
      const res = await api.createCheckpointGroup(parcelId, {
        name: newName.trim(),
        description: newDesc.trim(),
        completionMode: newMode,
        requiredCount: newMode === 'k_of_n' ? Math.max(1, Number(newReqK || 1)) : 0,
        resetWindowSec: Math.max(0, Number(newResetSec || 0)),
        repeatable: Boolean(newRepeatable),
        cooldownSec: newRepeatable ? Math.max(0, Number(newCooldownSec || 0)) : 0,
        leaderboardEnabled: Boolean(newLeaderboardEnabled),
        visibility: newVisibility,
        presenceMode: newPresence,
        maxSpeedMps: Number(newMaxSpeed ?? 15),
        requiredPrerequisiteGroupId: newPrereqId.trim(),
        onCompleteActionType: newActionType,
        onCompleteTargetId: newActionType === 'open_link' ? '' : newTargetId.trim(),
        onCompletePayload: payload
      });
      triggerHaptic('success');
      const isProposed = res?.mode === 'proposed';
      const msg = isProposed
        ? `Proposed checkpoint course "${newName.trim()}" into the Checkpoint proposal queue!`
        : `Created checkpoint course "${newName.trim()}"! Click the floor plan to place unlimited checkpoints.`;
      setNotice(msg);
      notifySettingsSaved(msg);
      setNewName('');
      setNewDesc('');
      setNewActionMsg('');
      setNewBadgeLabel('');
      setNewRewardEth(0);
      await loadGroups(res?.group?.id || '');
      if (res?.group?.id) setModeTab('editor');
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not create checkpoint group.');
    } finally {
      setBusy('');
    }
  };

  const handleToggleLeaderboard = async (nextEnabled) => {
    if (!selectedGroup || busy) return;
    setBusy('leaderboard');
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.updateCheckpointGroup(selectedGroup.id, {
        leaderboardEnabled: Boolean(nextEnabled)
      });
      triggerHaptic('success');
      const msg =
        res?.mode === 'proposed' || res?.mode === 'awaiting_human_preapproval'
          ? 'Proposed leaderboard setting update into the Checkpoint proposal queue.'
          : nextEnabled
            ? 'Enabled Top-10 IRL Leaderboard for this course!'
            : 'Disabled Top-10 IRL Leaderboard for this course.';
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadGroups(selectedGroup.id);
      await loadLeaderboard(selectedGroup.id);
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update leaderboard setting.');
    } finally {
      setBusy('');
    }
  };

  const handleAutoWalkCourse = async () => {
    if (!selectedGroup || checkpoints.length === 0 || busy) return;
    setBusy('sim');
    setErrorMsg('');
    setNotice('');
    try {
      const ordered = [...checkpoints].sort((a, b) => a.sortOrder - b.sortOrder);
      const samples = [];
      const baseMs = Date.now();
      for (let i = 0; i < Math.min(20, ordered.length); i += 1) {
        const cp = ordered[i];
        if (passedIdSet.has(cp.id)) continue;
        // For one-way gate_plane, emit a pre-gate & post-gate pair along the forward normal (+lz)
        if (cp.shape === 'gate_plane') {
          const yr = ((cp.yawDeg || 0) * Math.PI) / 180;
          const nx = Math.sin(yr);
          const nz = Math.cos(yr);
          samples.push({
            dx: Number((cp.dx - nx * 0.8).toFixed(3)),
            dy: cp.dy + 0.5,
            dz: Number((cp.dz - nz * 0.8).toFixed(3)),
            dwellMs: 0,
            detectionSource: 'preview_sim',
            sampledAt: new Date(baseMs + samples.length * 1000).toISOString()
          });
          samples.push({
            dx: Number((cp.dx + nx * 0.8).toFixed(3)),
            dy: cp.dy + 0.5,
            dz: Number((cp.dz + nz * 0.8).toFixed(3)),
            dwellMs: Math.max(Number(cp.dwellMs || 0), 0),
            detectionSource: 'preview_sim',
            sampledAt: new Date(baseMs + samples.length * 1000).toISOString()
          });
        } else {
          samples.push({
            dx: cp.dx,
            dy: cp.shape === 'sphere' ? cp.dy : cp.dy + 0.5,
            dz: cp.dz,
            dwellMs: Math.max(Number(cp.dwellMs || 0), Number(simDwellMs || 0)),
            detectionSource: 'preview_sim',
            sampledAt: new Date(baseMs + samples.length * 1000).toISOString()
          });
        }
      }
      if (samples.length === 0) {
        setNotice('All loaded checkpoints are already cleared on this run.');
        return;
      }
      setSimPath(samples);
      const res = await api.crossCheckpointGroup(selectedGroup.id, { samples });
      setSimLastResult(res);
      setProgress(res?.progress || null);
      if (res?.completedNow) {
        triggerHaptic('success');
        setNotice(res?.activationResult?.message || `Simulated full clear! Activated ${selectedGroup.onCompleteActionType}.`);
        await loadGroups(selectedGroup.id);
        onChanged?.();
      } else {
        setNotice(`Simulated walk cleared ${res?.newlyPassed?.length || 0} checkpoint(s) (${res?.passedCount}/${res?.requiredCount}).`);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Auto-walk simulation failed.');
    } finally {
      setBusy('');
    }
  };

  const handleResetRun = async () => {
    if (!selectedGroup || busy) return;
    setBusy('reset');
    setErrorMsg('');
    try {
      await api.resetCheckpointProgress(selectedGroup.id);
      setSimPath([]);
      setSimLastResult(null);
      await loadSelectedGroupDetails(selectedGroup.id, cpOffset);
      setNotice('Checkpoint run reset — ready for a fresh pass.');
    } catch (err) {
      setErrorMsg(err?.message || 'Could not reset progress.');
    } finally {
      setBusy('');
    }
  };

  const handleDeleteGroup = async (grp) => {
    if (!grp || busy) return;
    setBusy(`delg:${grp.id}`);
    setErrorMsg('');
    try {
      const res = await api.deleteCheckpointGroup(grp.id);
      const msg =
        res?.mode === 'proposed'
          ? `Proposed disabling "${grp.name}".`
          : `Disabled checkpoint course "${grp.name}".`;
      setNotice(msg);
      await loadGroups();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not delete checkpoint group.');
    } finally {
      setBusy('');
    }
  };

  const handleDeleteCheckpoint = async (cp) => {
    if (!cp || busy) return;
    setBusy(`delc:${cp.id}`);
    setErrorMsg('');
    try {
      await api.deleteCheckpoint(cp.id);
      await loadSelectedGroupDetails(selectedGroupId, cpOffset);
      await loadGroups(selectedGroupId);
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not remove checkpoint.');
    } finally {
      setBusy('');
    }
  };

  const allPreviewPoints = [...checkpoints, ...pendingDrafts];
  const progressPassed = Number(progress?.passedCount || 0);
  const progressReq = Number(
    progress?.requiredCount || selectedGroup?.effectiveRequiredCount || selectedGroup?.checkpointCount || 0
  );
  const progressPct = progressReq > 0 ? Math.min(100, Math.round((progressPassed / progressReq) * 100)) : 0;

  return (
    <div
      className={`modal-backdrop gov-backdrop ${isMobile ? 'is-mobile' : ''}`}
      data-testid="checkpoints-modal-backdrop"
      {...backdropProps}
    >
      <div
        className={`modal-sheet gov-sheet act-gallery-sheet ${isMobile ? 'is-mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Spatial Checkpoints & Gate Courses"
        data-testid="checkpoints-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gov-header">
          <div className="gov-header-title">
            <XeroIcon emoji="🚩" size={19} />
            <h2>Spatial Checkpoints</h2>
            <InfoTip title="Unlimited Spatial Checkpoints (Primitive 2.7)" mode="popover" align="left">
              Place as many spatial zones as you want inside {parcelName || parcelId} (cylinders,
              walk-through arches, 3D boxes, or elevated spheres). When a visitor&apos;s device passes
              through all required zones, SPRAY.LAND atomically activates your chosen feature
              (trigger, hidden link, Physical Key scanner, teleport, next course stage, or reward).
            </InfoTip>
          </div>
          <button
            type="button"
            className="btn btn-sm gov-close-btn"
            aria-label="Close Spatial Checkpoints"
            data-testid="checkpoints-modal-close"
            onClick={() => {
              triggerHaptic('tap');
              onClose?.();
            }}
          >
            ✕
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="gov-tabs checkpoint-tabs-3" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'editor'}
            className={`gov-tab-btn ${modeTab === 'editor' ? 'is-active' : ''}`}
            data-testid="checkpoints-tab-editor"
            onClick={() => setModeTab('editor')}
          >
            🗺️ Floor-Plan ({groups.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'simulator'}
            className={`gov-tab-btn ${modeTab === 'simulator' ? 'is-active' : ''}`}
            data-testid="checkpoints-tab-simulator"
            disabled={!selectedGroup}
            onClick={() => setModeTab('simulator')}
          >
            🚶 Test Walk Sim
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'leaderboard'}
            className={`gov-tab-btn ${modeTab === 'leaderboard' ? 'is-active' : ''}`}
            data-testid="checkpoints-tab-leaderboard"
            disabled={!selectedGroup}
            onClick={() => {
              setModeTab('leaderboard');
              if (selectedGroup?.id) loadLeaderboard(selectedGroup.id);
            }}
          >
            🏆 Top-10 IRL{leaderboard?.total > 0 ? ` (${leaderboard.total})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'create'}
            className={`gov-tab-btn ${modeTab === 'create' ? 'is-active' : ''}`}
            data-testid="checkpoints-tab-create"
            onClick={() => setModeTab('create')}
          >
            + {isProposalRole ? 'Propose Course' : 'New Course'}
          </button>
        </div>

        <div className="gov-body">
          {errorMsg && (
            <div className="status-banner status-banner-error" role="alert">
              ⚠️ {errorMsg}
            </div>
          )}
          {notice && (
            <div className="status-banner status-banner-ok" role="status">
              ✅ {notice}
            </div>
          )}

          {modeTab === 'create' ? (
            <form className="prim-form" data-testid="checkpoint-create-group-form" onSubmit={handleCreateGroup}>
              <div className="prim-form-title">
                <strong>
                  {isProposalRole ? 'Propose Spatial Checkpoint Course' : 'Create Spatial Checkpoint Course'}
                </strong>
                <span className="prim-chip">Unlimited zones</span>
              </div>
              <div className="prim-form-grid">
                <input
                  className="input"
                  required
                  placeholder="Course name (e.g. Perimeter Gate)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <select className="input" value={newMode} onChange={(e) => setNewMode(e.target.value)}>
                  <option value="all_any_order">All Checkpoints (Any Order)</option>
                  <option value="all_ordered">All Checkpoints (Strict Order 1→N)</option>
                  <option value="k_of_n">At Least K of N</option>
                </select>
              </div>
              <input
                className="input"
                placeholder="Description / explorer instructions (optional)"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
              <div className="prim-form-grid">
                {newMode === 'k_of_n' && (
                  <label className="prim-item-meta">
                    Required K count
                    <input
                      type="number"
                      min={1}
                      className="input"
                      value={newReqK}
                      onChange={(e) => setNewReqK(e.target.value)}
                    />
                  </label>
                )}
                <label className="prim-item-meta">
                  Timed Window (sec, 0 = forever)
                  <input
                    type="number"
                    min={0}
                    max={604800}
                    className="input"
                    value={newResetSec}
                    onChange={(e) => setNewResetSec(e.target.value)}
                  />
                </label>
                <label className="prim-item-meta">
                  Visibility
                  <select className="input" value={newVisibility} onChange={(e) => setNewVisibility(e.target.value)}>
                    <option value="visible">Visible (all halos)</option>
                    <option value="next_only">Next Only (breadcrumbs)</option>
                    <option value="hidden">Hidden (invisible tripwires)</option>
                  </select>
                </label>
                <label className="prim-item-meta">
                  Presence Verification
                  <select className="input" value={newPresence} onChange={(e) => setNewPresence(e.target.value)}>
                    <option value="gps_or_ar">GPS or Calibrated AR</option>
                    <option value="ar_calibrated_strict">Strict Calibrated AR / WebXR</option>
                    <option value="allow_remote_preview">Remote Preview (no Faucet)</option>
                  </select>
                </label>
                <label className="prim-item-meta">
                  Max Speed (m/s, 0 = off)
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step="0.5"
                    className="input"
                    value={newMaxSpeed}
                    onChange={(e) => setNewMaxSpeed(e.target.value)}
                  />
                </label>
              </div>

              <div className="prim-form-grid">
                <label className="prim-checkbox-row">
                  <input
                    type="checkbox"
                    checked={newRepeatable}
                    onChange={(e) => setNewRepeatable(e.target.checked)}
                  />
                  <span>Repeatable course</span>
                </label>
                <label className="prim-checkbox-row">
                  <input
                    type="checkbox"
                    checked={newLeaderboardEnabled}
                    onChange={(e) => setNewLeaderboardEnabled(e.target.checked)}
                  />
                  <span>🏆 Enable Top-10 IRL Leaderboard</span>
                </label>
                {newRepeatable && (
                  <label className="prim-item-meta">
                    Cooldown (sec)
                    <input
                      type="number"
                      min={0}
                      max={86400}
                      className="input"
                      value={newCooldownSec}
                      onChange={(e) => setNewCooldownSec(e.target.value)}
                    />
                  </label>
                )}
                {groups.length > 0 && (
                  <label className="prim-item-meta">
                    Prerequisite Stage (optional)
                    <select className="input" value={newPrereqId} onChange={(e) => setNewPrereqId(e.target.value)}>
                      <option value="">None (open immediately)</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          After: {g.name} ({g.checkpointCount} cp)
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {/* When All Met -> Activate Feature Picker */}
              <div className="act-row-box">
                <strong style={{ fontSize: 12 }}>⚡ When All Met → Activate Feature</strong>
                <div className="prim-form-grid" style={{ marginTop: 6 }}>
                  <select
                    className="input"
                    data-testid="checkpoint-action-select"
                    value={newActionType}
                    onChange={(e) => {
                      setNewActionType(e.target.value);
                      setNewTargetId('');
                    }}
                  >
                    {ACTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  {(newActionType === 'fire_trigger' || newActionType === 'reveal_hidden_trigger') && (
                    <select className="input" value={newTargetId} onChange={(e) => setNewTargetId(e.target.value)}>
                      <option value="">Select Trigger…</option>
                      {triggers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.triggerType})
                        </option>
                      ))}
                    </select>
                  )}
                  {newActionType === 'reveal_hidden_link' && (
                    <select className="input" value={newTargetId} onChange={(e) => setNewTargetId(e.target.value)}>
                      <option value="">Select Link…</option>
                      {links.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.title} {l.isHidden ? '(hidden)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  {newActionType === 'unlock_consensus_key' && (
                    <select className="input" value={newTargetId} onChange={(e) => setNewTargetId(e.target.value)}>
                      <option value="">Select Physical Key…</option>
                      {consensusKeys.map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.name} ({k.requiredCameras}+ cams)
                        </option>
                      ))}
                    </select>
                  )}
                  {newActionType === 'unlock_checkpoint_group' && (
                    <select className="input" value={newTargetId} onChange={(e) => setNewTargetId(e.target.value)}>
                      <option value="">Select Next Course Stage…</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {(newActionType === 'open_link' || newActionType === 'transport_viewport') && (
                    <input
                      className="input mono"
                      placeholder={newActionType === 'open_link' ? 'https://...' : 'Destination GLAND-...'}
                      value={newTargetId}
                      onChange={(e) => setNewTargetId(e.target.value)}
                    />
                  )}
                </div>
                <div className="prim-form-grid" style={{ marginTop: 6 }}>
                  <input
                    className="input"
                    placeholder="Completion banner message"
                    value={newActionMsg}
                    onChange={(e) => setNewActionMsg(e.target.value)}
                  />
                  {newActionType === 'reward' && (
                    <>
                      <input
                        className="input"
                        placeholder="Badge label (e.g. Circuit Finisher)"
                        value={newBadgeLabel}
                        onChange={(e) => setNewBadgeLabel(e.target.value)}
                      />
                      <input
                        type="number"
                        min={0}
                        step="0.001"
                        className="input mono"
                        placeholder="Faucet ETH (optional)"
                        value={newRewardEth}
                        onChange={(e) => setNewRewardEth(e.target.value)}
                      />
                    </>
                  )}
                </div>
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                data-testid="checkpoint-create-group-submit"
                disabled={!user || busy !== '' || !newName.trim()}
              >
                {busy === 'createGroup' ? (
                  <SprayCanPendingLoader size={14} label="Saving…" />
                ) : isProposalRole ? (
                  '📨 Submit Course Proposal'
                ) : (
                  '🚩 Create Checkpoint Course'
                )}
              </button>
            </form>
          ) : loading ? (
            <div className="gov-empty-card">Loading Spatial Checkpoints…</div>
          ) : groups.length === 0 ? (
            <div className="gov-empty-card">
              <p>No spatial checkpoint courses on this Land yet.</p>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setModeTab('create')}
              >
                + Create First Course
              </button>
            </div>
          ) : (
            <div className="checkpoint-workspace">
              {/* Group selector pills */}
              <div className="gov-queue-pills" role="group" aria-label="Select checkpoint course">
                {groups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={`gov-queue-pill ${g.id === selectedGroupId ? 'is-active' : ''}`}
                    data-testid={`checkpoint-group-pill-${g.id}`}
                    onClick={() => {
                      setSelectedGroupId(g.id);
                      setPendingDrafts([]);
                      setSimPath([]);
                      setSimLastResult(null);
                    }}
                  >
                    🚩 {g.name} ({g.checkpointCount})
                  </button>
                ))}
              </div>

              {selectedGroup && (
                <>
                  {/* Selected Course summary card */}
                  <div className="act-row-box" data-testid="checkpoint-group-summary">
                    <div className="gov-prop-top">
                      <span className="prim-chip">
                        {MODE_LABELS[selectedGroup.completionMode] || selectedGroup.completionMode}
                      </span>
                      <span className="prim-chip">
                        ⚡ {selectedGroup.onCompleteActionType.replace(/_/g, ' ')}
                      </span>
                      <span className="prim-chip mono">
                        {selectedGroup.checkpointCount} zones · {selectedGroup.completionCount} clears
                      </span>
                      {selectedGroup.resetWindowSec > 0 && (
                        <span className="prim-chip mono">⏱️ {selectedGroup.resetWindowSec}s</span>
                      )}
                      {selectedGroup.visibility !== 'visible' && (
                        <span className="prim-chip">👁️ {selectedGroup.visibility}</span>
                      )}
                      {user && (
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          style={{ marginLeft: 'auto' }}
                          disabled={busy !== ''}
                          onClick={() => handleDeleteGroup(selectedGroup)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {selectedGroup.description && (
                      <div className="prim-item-meta" style={{ marginTop: 4 }}>
                        {selectedGroup.description}
                      </div>
                    )}
                    {/* Live progress bar */}
                    <div style={{ marginTop: 8 }}>
                      <div className="consensus-meter-head">
                        <span>
                          Progress: <strong>{progressPassed}/{progressReq}</strong> checkpoints
                          {progress?.status === 'completed' ? ' · ✅ Cleared!' : ''}
                        </span>
                        <span className="mono">
                          {progress?.remainingSec != null && progress?.status === 'in_progress'
                            ? `⏱️ ${progress.remainingSec}s left`
                            : `${parcelVolume.widthMeters.toFixed(1)}m × ${parcelVolume.depthMeters.toFixed(1)}m × ${heightM.toFixed(1)}m`}
                        </span>
                      </div>
                      <div className="gov-quorum-bar">
                        <div className="gov-quorum-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                    </div>
                  </div>

                  {modeTab === 'leaderboard' ? (
                    <div className="act-row-box" data-testid="checkpoint-leaderboard-panel" style={{ marginTop: 10 }}>
                      <div className="prim-form-head">
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <strong>🏆 Top-10 IRL Leaderboard</strong>
                          <InfoTip title="IRL Leaderboard Privacy & Integrity">
                            Only verified on-land human clears rank here. Public profiles show{' '}
                            <strong>@handle</strong>; private profiles show <strong>Runner #N</strong>.
                            Test Walk simulations, GPS-only 2D shadow runs, and AI agents are always excluded.
                          </InfoTip>
                        </div>
                        <div className="prim-header-actions">
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            data-testid="checkpoint-leaderboard-refresh-btn"
                            disabled={leaderboardLoading}
                            onClick={() => loadLeaderboard(selectedGroup.id)}
                          >
                            {leaderboardLoading ? 'Refreshing…' : '↻ Refresh'}
                          </button>
                          {canManage && user && leaderboard?.leaderboardEnabled && (
                            <button
                              type="button"
                              className="btn btn-xs btn-outline"
                              disabled={busy !== ''}
                              onClick={() => handleToggleLeaderboard(false)}
                            >
                              Disable
                            </button>
                          )}
                        </div>
                      </div>

                      {leaderboardLoading && !leaderboard ? (
                        <div className="prim-muted" style={{ padding: '14px 0' }}>
                          Loading Top-10 IRL rankings…
                        </div>
                      ) : leaderboard && leaderboard.leaderboardEnabled === false ? (
                        <div className="prim-muted" style={{ padding: '12px 0' }}>
                          <p style={{ margin: '0 0 8px' }}>
                            This course currently has the opt-in Top-10 IRL Leaderboard turned off.
                          </p>
                          {canManage && user && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              data-testid="checkpoint-leaderboard-enable-btn"
                              disabled={busy !== ''}
                              onClick={() => handleToggleLeaderboard(true)}
                            >
                              🏆 Enable Top-10 IRL Leaderboard
                            </button>
                          )}
                        </div>
                      ) : !leaderboard || (leaderboard.entries || []).length === 0 ? (
                        <div className="prim-muted" style={{ padding: '14px 0' }}>
                          No verified IRL clears recorded yet. Visit this Land in person to claim #1!
                        </div>
                      ) : (
                        <div className="prim-list" style={{ marginTop: 8 }}>
                          {leaderboard.entries.map((entry) => {
                            const medal =
                              entry.rank === 1
                                ? '🥇'
                                : entry.rank === 2
                                  ? '🥈'
                                  : entry.rank === 3
                                    ? '🥉'
                                    : `#${entry.rank}`;
                            return (
                              <div
                                key={`${entry.rank}-${entry.displayName}-${entry.proofHashShort}`}
                                className="prim-item-row"
                                data-testid={`checkpoint-lb-row-${entry.rank}`}
                                style={
                                  entry.isYou
                                    ? {
                                        borderColor: 'rgba(0, 240, 255, 0.55)',
                                        background: 'rgba(0, 240, 255, 0.08)'
                                      }
                                    : undefined
                                }
                              >
                                <div className="prim-item-main">
                                  <span className="prim-chip mono" style={{ minWidth: 36, textAlign: 'center' }}>
                                    {medal}
                                  </span>
                                  <strong>{entry.displayName}</strong>
                                  {entry.isYou && <span className="prim-chip">You</span>}
                                  {entry.anonymized && <span className="prim-item-meta">private</span>}
                                  {entry.stage1Ms > 0 && entry.stage2Ms > 0 && (
                                    <span className="prim-item-meta mono">
                                      S1 {(entry.stage1Ms / 1000).toFixed(1)}s · S2 {(entry.stage2Ms / 1000).toFixed(1)}s
                                    </span>
                                  )}
                                </div>
                                <span className="mono" style={{ fontWeight: 700, color: '#38bdf8' }}>
                                  {(Number(entry.totalMs || 0) / 1000).toFixed(2)}s
                                </span>
                              </div>
                            );
                          })}

                          {leaderboard.myEntry && leaderboard.myEntry.rank > 10 && (
                            <div
                              className="prim-item-row"
                              data-testid="checkpoint-lb-my-entry"
                              style={{
                                marginTop: 6,
                                borderColor: 'rgba(0, 240, 255, 0.55)',
                                background: 'rgba(0, 240, 255, 0.08)'
                              }}
                            >
                              <div className="prim-item-main">
                                <span className="prim-chip mono">#{leaderboard.myEntry.rank}</span>
                                <strong>{leaderboard.myEntry.displayName}</strong>
                                <span className="prim-chip">Your Personal Best</span>
                              </div>
                              <span className="mono" style={{ fontWeight: 700, color: '#38bdf8' }}>
                                {(Number(leaderboard.myEntry.totalMs || 0) / 1000).toFixed(2)}s
                              </span>
                            </div>
                          )}

                          <div className="prim-item-meta" style={{ marginTop: 6 }}>
                            Showing top {leaderboard.entries.length} of {leaderboard.total} verified IRL finisher
                            {leaderboard.total === 1 ? '' : 's'}.
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                  {/* Interactive 2D Land-Local Floor-Plan */}
                  <div className="checkpoint-floorplan-row">
                    <div className="checkpoint-svg-wrap">
                      <div className="prim-item-meta" style={{ marginBottom: 4 }}>
                        {modeTab === 'simulator'
                          ? '🚶 Click anywhere inside the Land to walk your simulated device across checkpoints'
                          : '🗺️ Click inside the Land footprint to drop a checkpoint (North = top)'}
                      </div>
                      <svg
                        ref={svgRef}
                        viewBox={`0 0 ${svgSize} ${svgSize}`}
                        className="checkpoint-floorplan-svg"
                        data-testid="checkpoint-floorplan-svg"
                        onClick={handleFloorPlanClick}
                        style={{
                          width: '100%',
                          maxWidth: 280,
                          height: 'auto',
                          background: '#09111d',
                          border: '1px solid rgba(0,240,255,0.35)',
                          borderRadius: 10,
                          cursor: 'crosshair',
                          display: 'block'
                        }}
                      >
                        {/* Land boundary rect & center crosshair */}
                        <rect
                          x={pad}
                          y={pad}
                          width={inner}
                          height={inner}
                          fill="rgba(0,240,255,0.04)"
                          stroke="rgba(0,240,255,0.45)"
                          strokeDasharray="4 3"
                        />
                        <line x1={pad} y1={svgSize / 2} x2={svgSize - pad} y2={svgSize / 2} stroke="rgba(148,163,184,0.18)" />
                        <line x1={svgSize / 2} y1={pad} x2={svgSize / 2} y2={svgSize - pad} stroke="rgba(148,163,184,0.18)" />
                        <text x={svgSize / 2} y={12} textAnchor="middle" fill="#64748b" fontSize="9">
                          N (−dz)
                        </text>

                        {/* Ordered parabolic ghost-arc preview */}
                        {selectedGroup.completionMode === 'all_ordered' && allPreviewPoints.length > 1 && (() => {
                          const sorted = allPreviewPoints
                            .slice()
                            .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
                          const hasElevation = sorted.some((c) => Number(c.dy || 0) >= 0.8);
                          return (
                            <g data-testid="checkpoint-floorplan-arcs">
                              {sorted.slice(0, -1).map((fromCp, hi) => {
                                const toCp = sorted[hi + 1];
                                const x1 = toSvgX(fromCp.dx);
                                const y1 = toSvgY(fromCp.dz);
                                const x2 = toSvgX(toCp.dx);
                                const y2 = toSvgY(toCp.dz);
                                const mx = (x1 + x2) * 0.5;
                                const my = (y1 + y2) * 0.5;
                                const arcLift = hasElevation
                                  ? Math.min(18, 6 + Math.max(Number(fromCp.dy || 0), Number(toCp.dy || 0)) * 4)
                                  : 0;
                                const hopPassed = Boolean(
                                  fromCp.id && toCp.id && passedIdSet.has(fromCp.id) && passedIdSet.has(toCp.id)
                                );
                                return (
                                  <path
                                    key={`arc-${hi}`}
                                    d={`M ${x1} ${y1} Q ${mx} ${my - arcLift} ${x2} ${y2}`}
                                    fill="none"
                                    stroke={hopPassed ? 'rgba(34,197,94,0.65)' : 'rgba(167,139,250,0.75)'}
                                    strokeWidth={hasElevation ? '1.8' : '1.5'}
                                    strokeDasharray="4 3"
                                  />
                                );
                              })}
                            </g>
                          );
                        })()}

                        {/* Rendered saved + pending checkpoints */}
                        {allPreviewPoints.map((cp, idx) => {
                          const cx = toSvgX(cp.dx);
                          const cy = toSvgY(cp.dz);
                          const isPending = !cp.id;
                          const isPassed = Boolean(cp.id && passedIdSet.has(cp.id));
                          const col = isPassed ? '#22c55e' : cp.color || '#00f0ff';
                          const fillOp = isPassed ? 0.36 : isPending ? 0.18 : 0.25;
                          const strokeDash = isPending ? '3 2' : undefined;
                          return (
                            <g key={cp.id || `draft-${idx}`}>
                              {cp.shape === 'cylinder' || cp.shape === 'sphere' ? (
                                <ellipse
                                  cx={cx}
                                  cy={cy}
                                  rx={Math.max(5, scaleX(cp.radiusM || 1.6))}
                                  ry={Math.max(5, scaleY(cp.radiusM || 1.6))}
                                  fill={col}
                                  fillOpacity={fillOp}
                                  stroke={col}
                                  strokeWidth={cp.shape === 'sphere' ? 2 : 1.5}
                                  strokeDasharray={strokeDash}
                                />
                              ) : cp.shape === 'box' ? (
                                <rect
                                  x={cx - Math.max(5, scaleX((cp.widthM || 2) / 2))}
                                  y={cy - Math.max(5, scaleY((cp.depthM || 2) / 2))}
                                  width={Math.max(10, scaleX(cp.widthM || 2))}
                                  height={Math.max(10, scaleY(cp.depthM || 2))}
                                  fill={col}
                                  fillOpacity={fillOp}
                                  stroke={col}
                                  strokeWidth={1.5}
                                  strokeDasharray={strokeDash}
                                  transform={`rotate(${-(cp.yawDeg || 0)} ${cx} ${cy})`}
                                />
                              ) : (
                                <g transform={`rotate(${-(cp.yawDeg || 0)} ${cx} ${cy})`}>
                                  <line
                                    x1={cx - Math.max(7, scaleX((cp.widthM || 2.5) / 2))}
                                    y1={cy}
                                    x2={cx + Math.max(7, scaleX((cp.widthM || 2.5) / 2))}
                                    y2={cy}
                                    stroke={col}
                                    strokeWidth="3.5"
                                    strokeLinecap="round"
                                  />
                                  {cp.oneWay && (
                                    <polygon
                                      points={`${cx},${cy + 8} ${cx - 4},${cy + 2} ${cx + 4},${cy + 2}`}
                                      fill={col}
                                    />
                                  )}
                                </g>
                              )}
                              <text
                                x={cx}
                                y={cy + 3}
                                textAnchor="middle"
                                fill="#f8fafc"
                                fontSize="8.5"
                                fontWeight="700"
                              >
                                {isPassed ? '✓' : Number(cp.sortOrder ?? idx) + 1}
                              </text>
                            </g>
                          );
                        })}

                        {/* Simulated walk trajectory */}
                        {simPath.length > 0 && (
                          <>
                            <polyline
                              fill="none"
                              stroke="#facc15"
                              strokeWidth="2"
                              points={simPath.map((p) => `${toSvgX(p.dx)},${toSvgY(p.dz)}`).join(' ')}
                            />
                            <circle
                              cx={toSvgX(simPath[simPath.length - 1].dx)}
                              cy={toSvgY(simPath[simPath.length - 1].dz)}
                              r="4.5"
                              fill="#facc15"
                              stroke="#09111d"
                              strokeWidth="1.5"
                            />
                          </>
                        )}
                      </svg>
                    </div>

                    {/* Right-side controls for Editor vs Test Walk Simulator */}
                    {modeTab === 'editor' ? (
                      <div className="checkpoint-controls-col">
                        <div className="prim-form-grid">
                          <select
                            className="input"
                            value={draftShape}
                            onChange={(e) => setDraftShape(e.target.value)}
                          >
                            {SHAPE_OPTIONS.map((s) => (
                              <option key={s.value} value={s.value}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input"
                            placeholder="Label (auto CP #)"
                            value={draftLabel}
                            onChange={(e) => setDraftLabel(e.target.value)}
                          />
                        </div>
                        <div className="prim-form-grid">
                          {draftShape === 'cylinder' || draftShape === 'sphere' ? (
                            <label className="prim-item-meta">
                              Radius (m)
                              <input
                                type="number"
                                step="0.2"
                                min={0.5}
                                max={60}
                                className="input mono"
                                value={draftRadiusM}
                                onChange={(e) => setDraftRadiusM(e.target.value)}
                              />
                            </label>
                          ) : (
                            <>
                              <label className="prim-item-meta">
                                Width (m)
                                <input
                                  type="number"
                                  step="0.2"
                                  min={0.5}
                                  max={120}
                                  className="input mono"
                                  value={draftWidthM}
                                  onChange={(e) => setDraftWidthM(e.target.value)}
                                />
                              </label>
                              {draftShape === 'box' && (
                                <label className="prim-item-meta">
                                  Depth (m)
                                  <input
                                    type="number"
                                    step="0.2"
                                    min={0.2}
                                    max={120}
                                    className="input mono"
                                    value={draftDepthM}
                                    onChange={(e) => setDraftDepthM(e.target.value)}
                                  />
                                </label>
                              )}
                              <label className="prim-item-meta">
                                Yaw (°)
                                <input
                                  type="number"
                                  min={-180}
                                  max={180}
                                  className="input mono"
                                  value={draftYawDeg}
                                  onChange={(e) => setDraftYawDeg(e.target.value)}
                                />
                              </label>
                            </>
                          )}
                          <label className="prim-item-meta">
                            Elev dy (m)
                            <input
                              type="number"
                              step="0.2"
                              min={0}
                              max={heightM}
                              className="input mono"
                              value={draftDy}
                              onChange={(e) => setDraftDy(e.target.value)}
                            />
                          </label>
                          {draftShape !== 'sphere' && (
                            <label className="prim-item-meta">
                              Height (m)
                              <input
                                type="number"
                                step="0.2"
                                min={0.5}
                                max={heightM}
                                className="input mono"
                                value={draftHeightM}
                                onChange={(e) => setDraftHeightM(e.target.value)}
                              />
                            </label>
                          )}
                          <label className="prim-item-meta">
                            Dwell (ms)
                            <input
                              type="number"
                              step="100"
                              min={0}
                              max={60000}
                              className="input mono"
                              value={draftDwellMs}
                              onChange={(e) => setDraftDwellMs(e.target.value)}
                            />
                          </label>
                          <label className="prim-item-meta">
                            Color
                            <input
                              type="color"
                              className="input checkpoint-color-input"
                              value={draftColor}
                              onChange={(e) => setDraftColor(e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="prim-form-grid">
                          {draftShape === 'gate_plane' && (
                            <label className="prim-checkbox-row">
                              <input
                                type="checkbox"
                                checked={draftOneWay}
                                onChange={(e) => setDraftOneWay(e.target.checked)}
                              />
                              <span>One-way arrow</span>
                            </label>
                          )}
                          <label className="prim-checkbox-row">
                            <input
                              type="checkbox"
                              checked={draftReqAlt}
                              onChange={(e) => setDraftReqAlt(e.target.checked)}
                            />
                            <span>Match altitude (3D AR)</span>
                          </label>
                        </div>

                        {/* Bulk preset generator (Ring / Spiral / Serpentine Grid) for unlimited scale */}
                        <div className="checkpoint-preset-row" style={{ marginTop: 6 }}>
                          <select
                            className="input"
                            data-testid="checkpoint-bulk-preset-select"
                            value={bulkPreset}
                            onChange={(e) => setBulkPreset(e.target.value)}
                            aria-label="Bulk generator preset shape"
                          >
                            <option value="square">▢ 4-Corner Square</option>
                            <option value="ring">⭕ Ring</option>
                            <option value="spiral">🌀 Spiral</option>
                            <option value="grid">⊞ Grid</option>
                          </select>
                          <input
                            type="number"
                            min={2}
                            max={MAX_BULK_GENERATE_COUNT}
                            className="input mono"
                            style={{ maxWidth: 74 }}
                            value={bulkPreset === 'square' ? 4 : bulkCount}
                            disabled={bulkPreset === 'square'}
                            onChange={(e) => setBulkCount(e.target.value)}
                            aria-label="Bulk preset checkpoint count"
                          />
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            data-testid="checkpoint-bulk-ring-btn"
                            onClick={handleGeneratePreset}
                          >
                            + Generate ({bulkPreset === 'square' ? 4 : bulkCount})
                          </button>
                        </div>

                        {/* Bulk JSON Import & Export toolbar (auto-chunked in batches of 200) */}
                        <div className="act-card-actions" style={{ marginTop: 4 }}>
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            data-testid="checkpoint-toggle-import-btn"
                            onClick={() => setShowImportDrawer((v) => !v)}
                          >
                            {showImportDrawer ? 'Close Import' : '📥 Import JSON'}
                          </button>
                          {(checkpoints.length > 0 || pendingDrafts.length > 0) && (
                            <button
                              type="button"
                              className="btn btn-xs btn-outline"
                              data-testid="checkpoint-export-json-btn"
                              onClick={handleExportJson}
                            >
                              📤 Export JSON
                            </button>
                          )}
                        </div>

                        {showImportDrawer && (
                          <div className="act-row-box" data-testid="checkpoint-import-drawer" style={{ marginTop: 4 }}>
                            <div className="prim-form-head">
                              <strong style={{ fontSize: 11 }}>Bulk Checkpoints JSON</strong>
                              <button
                                type="button"
                                className="btn btn-xs btn-outline"
                                onClick={() => importFileRef.current?.click()}
                              >
                                📂 Upload JSON
                              </button>
                              <input
                                ref={importFileRef}
                                type="file"
                                accept=".json,application/json"
                                style={{ display: 'none' }}
                                onChange={handleImportFileChange}
                              />
                            </div>
                            <textarea
                              className="input mono"
                              rows={3}
                              style={{ fontSize: 11, marginTop: 4, resize: 'vertical' }}
                              data-testid="checkpoint-import-textarea"
                              placeholder={'[{"label":"Gate 1","shape":"cylinder","dx":-3,"dy":0,"dz":2,"radiusM":1.5},{"label":"Apex","shape":"sphere","dx":1.3,"dy":1.8,"dz":-1.1,"radiusM":0.6}]'}
                              value={importText}
                              onChange={(e) => setImportText(e.target.value)}
                            />
                            <div className="act-card-actions" style={{ marginTop: 4 }}>
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                data-testid="checkpoint-import-stage-btn"
                                disabled={!importText.trim()}
                                onClick={() => handleStageBulkImport()}
                              >
                                Stage Imported Zones
                              </button>
                              <span className="prim-item-meta">Auto-chunks at 200/batch</span>
                            </div>
                          </div>
                        )}

                        {pendingDrafts.length > 0 && (
                          <div className="act-card-actions" style={{ marginTop: 8 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              data-testid="checkpoint-save-batch-btn"
                              disabled={!user || busy !== ''}
                              onClick={handleSavePendingDrafts}
                            >
                              {busy === 'saveBatch'
                                ? 'Saving batches…'
                                : `💾 ${isProposalRole ? 'Propose' : 'Save'} ${pendingDrafts.length} Staged`}
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-outline"
                              onClick={() => setPendingDrafts([])}
                            >
                              Clear
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="checkpoint-controls-col" data-testid="checkpoint-simulator-panel">
                        <strong style={{ fontSize: 12 }}>🚶 Landholder Test Walk Simulator</strong>
                        <p className="prim-item-meta">
                          Calls live server verification with <code>preview_sim</code>. Faucet ETH rewards
                          are strictly blocked during simulation.
                        </p>
                        <div className="prim-form-grid">
                          <label className="prim-item-meta">
                            Device Elevation dy: {simDy}m
                            <input
                              type="range"
                              min={0}
                              max={Math.min(10, heightM)}
                              step="0.2"
                              value={simDy}
                              onChange={(e) => setSimDy(Number(e.target.value))}
                            />
                          </label>
                          <label className="prim-item-meta">
                            Simulated Dwell (ms)
                            <input
                              type="number"
                              min={0}
                              step="200"
                              className="input mono"
                              value={simDwellMs}
                              onChange={(e) => setSimDwellMs(e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="act-card-actions" style={{ marginTop: 8 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid="checkpoint-sim-autowalk-btn"
                            disabled={!user || busy !== '' || checkpoints.length === 0 || (!canManage && selectedGroup.presenceMode !== 'allow_remote_preview')}
                            onClick={handleAutoWalkCourse}
                          >
                            ▶ Auto-Walk Course
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            data-testid="checkpoint-sim-reset-btn"
                            disabled={!user || busy !== ''}
                            onClick={handleResetRun}
                          >
                            ↺ Reset Run
                          </button>
                        </div>
                        {simLastResult?.activationResult?.actionType && progress?.status === 'completed' && (
                          <div className="status-banner status-banner-info" style={{ marginTop: 8 }}>
                            ⚡ <strong>Activated:</strong>{' '}
                            {simLastResult.activationResult.actionType.replace(/_/g, ' ')} —{' '}
                            {simLastResult.activationResult.message}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Paginated Checkpoints List */}
                  <div className="prim-list" style={{ marginTop: 10 }}>
                    <div className="prim-form-head">
                      <strong style={{ fontSize: 12 }}>
                        Saved Checkpoints ({cpTotal} total · showing {checkpoints.length})
                      </strong>
                      {cpTotal > PAGE_SIZE && (
                        <div className="prim-header-actions">
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            disabled={cpOffset === 0}
                            onClick={() => loadSelectedGroupDetails(selectedGroupId, Math.max(0, cpOffset - PAGE_SIZE))}
                          >
                            ‹ Prev
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-outline"
                            disabled={!cpHasMore}
                            onClick={() => loadSelectedGroupDetails(selectedGroupId, cpOffset + PAGE_SIZE)}
                          >
                            Next ›
                          </button>
                        </div>
                      )}
                    </div>
                    {checkpoints.length === 0 ? (
                      <div className="prim-muted">
                        Click the floor plan above or click &ldquo;Generate Ring&rdquo; to place checkpoints.
                      </div>
                    ) : (
                      checkpoints.map((cp) => (
                        <div key={cp.id} className="prim-item-row">
                          <div className="prim-item-main">
                            <span
                              className="prim-chip mono"
                              style={{ borderColor: passedIdSet.has(cp.id) ? '#22c55e' : cp.color }}
                            >
                              {passedIdSet.has(cp.id) ? '✓' : `#${cp.sortOrder + 1}`} {cp.shape}
                            </span>
                            <strong>{cp.label}</strong>
                            <span className="prim-item-meta mono">
                              ({cp.dx.toFixed(1)}, {cp.dy.toFixed(1)}, {cp.dz.toFixed(1)})m
                              {cp.oneWay ? ' · 1-way' : ''}
                              {cp.dwellMs > 0 ? ` · ${cp.dwellMs}ms dwell` : ''}
                            </span>
                          </div>
                          {role === 'landholder' && user && (
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              aria-label={`Delete checkpoint ${cp.label}`}
                              disabled={busy !== ''}
                              onClick={() => handleDeleteCheckpoint(cp)}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
