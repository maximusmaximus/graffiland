import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_LAND_CHAT_ACCESS_MODE,
  DEFAULT_LAND_CHAT_ALLOW_AGENTS,
  LAND_CHAT_NAME_MAX_LEN,
  normalizeLandChatAccessMode,
  normalizeLandChatAllowAgents,
  normalizeLandChatName,
  resolveLandChatDisplayName
} from '../../../shared/chatPolicy.mjs';
import { buildPropertyOwnerPrompt } from '../../../shared/landSignatureMessage.mjs';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import { inspectCustomModelStats } from '../../../shared/model3d.mjs';
import {
  buildPlacementItemFromSculpture,
  evaluateModelFitInParcel,
  resolveParcelVolumeForPlacement
} from '../../../shared/sculpturePlacement.mjs';
import { api, API_BASE } from '../utils/api.js';
import { buildApprovalToastCopyActions, copyToClipboard } from '../utils/clipboard.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved,
  startSlowPendingTimer,
  subscribePendingRequestResolved
} from '../utils/pendingRequestSync.js';
import { isWebAuthnSupported, registerHardwarePasskey } from '../utils/passkeyClient.js';
import {
  formatDistance,
  formatSculptureDimensionTriple,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { buildPendingPreviewSculptures } from '../utils/pendingApprovalPreview.js';
import { EmojiInput, EmojiTextarea } from './EmojiField.jsx';
import EthAddressBadge from './EthAddressBadge.jsx';
import InfoTip from './InfoTip.jsx';
import LandDeedPanel from './LandDeedPanel.jsx';
import LandDaoSettingsCard from './LandDaoSettingsCard.jsx';
import LandIsometricPreview from './LandIsometricPreview.jsx';
import LandOgPreviewCard from './LandOgPreviewCard.jsx';
import { GlobalNotificationBell, useNotificationCenter } from './NotificationCenter.jsx';
import PrimitivesPanel from './PrimitivesPanel.jsx';
import SculptureRevisionsPanel from './SculptureRevisionsPanel.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import ShareIcon from './ShareIcon.jsx';
import { openShareHub } from '../utils/shareHistory.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';

const ENV_TIER_LABELS = {
  dense_urban: 'Dense Urban',
  suburban_plaza: 'Suburban / Plaza',
  open_nature: 'Open Nature',
  unknown: 'Balanced'
};

const ORIGIN_SOURCE_LABELS = {
  mobile_ar: 'Mobile AR',
  browser_map: 'Browser Map',
  agent_mcp: 'AI Agent',
  unknown: ''
};

function formatLightingSlotsLabel(slots = []) {
  if (!Array.isArray(slots) || slots.length === 0) return '';
  const hasDay = slots.includes('daylight');
  const hasNight = slots.includes('lowlight');
  if (hasDay && hasNight) return 'Day + Night';
  if (hasNight) return 'Night';
  if (hasDay) return 'Day';
  return '';
}

function normalizeParcelKey(id = '') {
  return String(id || '').trim().toUpperCase();
}

export default function LandManagementModal({
  user,
  initialParcelId = '',
  singleLandOnly = false,
  hideWalletInfo = false,
  userLocation = null,
  isMobile = false,
  onSelectSculpture,
  onOpenAddLandItem = null,
  onFocusParcel = null,
  onOpenGovernance = null,
  onWorkspaceChanged,
  onClose
}) {
  const { unitSystem } = useMeasurementUnits(userLocation);
  const notifCenter = useNotificationCenter();
  const prevNotifPendingCountRef = useRef(notifCenter?.pendingCount);
  const pendingHydrateBusyRef = useRef(false);
  const chatTitle = isMobile ? 'Chat' : 'Land Chat';
  const [workspace, setWorkspace] = useState(null);
  const [selectedParcelId, setSelectedParcelId] = useState(initialParcelId || '');
  const selectedParcelIdRef = useRef(selectedParcelId);
  selectedParcelIdRef.current = selectedParcelId;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [customName, setCustomName] = useState('');
  const [curationNote, setCurationNote] = useState('');
  const [allowAgentErase, setAllowAgentErase] = useState(true);
  const [allowContributorEdits, setAllowContributorEdits] = useState(true);
  const [requireApproval, setRequireApproval] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [chatAccessMode, setChatAccessMode] = useState(DEFAULT_LAND_CHAT_ACCESS_MODE);
  const [chatAllowAgents, setChatAllowAgents] = useState(DEFAULT_LAND_CHAT_ALLOW_AGENTS);
  const [chatName, setChatName] = useState('');
  const [requirePasskeyUnlock, setRequirePasskeyUnlock] = useState(false);
  const [requireOrbUnlock, setRequireOrbUnlock] = useState(false);
  const [useAutoOrb, setUseAutoOrb] = useState(true);
  const [lightingAdaptive, setLightingAdaptive] = useState(true);
  const [minOrbInliers, setMinOrbInliers] = useState(6);
  const [maxReprojErrPx, setMaxReprojErrPx] = useState(8.0);
  const [passkeys, setPasskeys] = useState([]);
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [previewActionBusyId, setPreviewActionBusyId] = useState('');
  const [previewActionBusyType, setPreviewActionBusyType] = useState('');
  const [previewActionSlowId, setPreviewActionSlowId] = useState('');
  const [expandedRevIds, setExpandedRevIds] = useState({});

  useEffect(() => {
    return subscribePendingRequestResolved(({ requestId }) => {
      setPendingApprovals((prev) =>
        prev.some((r) => r?.id === requestId) ? prev.filter((r) => r?.id !== requestId) : prev
      );
    });
  }, []);
  const [manualContribInput, setManualContribInput] = useState('');
  const [whitelistInput, setWhitelistInput] = useState('');
  const [eraseConfirmInput, setEraseConfirmInput] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [showLocalUpload, setShowLocalUpload] = useState(false);
  const [landsListOpen, setLandsListOpen] = useState(false);
  const previewSectionRef = useRef(null);

  // Direct browser custom 3D model uploader + anchorOffset calibration
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadFormat, setUploadFormat] = useState('glb');
  const [uploadBase64, setUploadBase64] = useState('');
  const [uploadFileName, setUploadFileName] = useState('');
  const [uploadStats, setUploadStats] = useState(null);
  const [uploadFitError, setUploadFitError] = useState(null);
  const [uploadScale, setUploadScale] = useState(1);
  const [anchorOffset, setAnchorOffset] = useState({ dx: 0, dy: 0, dz: 0, yaw: 0 });

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [res, pkRes, pendingRes] = await Promise.all([
        api.getMyLands(),
        api.getPasskeyStatus().catch(() => ({ passkeys: [] })),
        typeof api.listPendingSignatures === 'function'
          ? api.listPendingSignatures().catch(() => ({ requests: [] }))
          : Promise.resolve({ requests: [] })
      ]);
      const pendingList = Array.isArray(pendingRes?.requests)
        ? pendingRes.requests
        : Array.isArray(pendingRes?.pending)
          ? pendingRes.pending
          : [];
      setPendingApprovals(pendingList);
      let rawParcels = Array.isArray(res?.parcels) ? [...res.parcels] : [];
      const targetInitialKey = normalizeParcelKey(initialParcelId);
      if (
        singleLandOnly &&
        targetInitialKey &&
        !rawParcels.some((p) => normalizeParcelKey(p?.parcelId) === targetInitialKey)
      ) {
        try {
          const detailRes = await api.getLandDetail(initialParcelId);
          if (detailRes?.parcel?.parcelId) {
            rawParcels = [
              {
                ...detailRes.parcel,
                sculptures: Array.isArray(detailRes.sculptures)
                  ? detailRes.sculptures
                  : detailRes.parcel.sculptures || []
              },
              ...rawParcels
            ];
          }
        } catch {
          // Non-fatal: fall back to owned workspace parcels
        }
      }
      const nextWorkspace = res ? { ...res, parcels: rawParcels } : { parcels: rawParcels };
      setWorkspace(nextWorkspace);
      setPasskeys(pkRes?.passkeys || []);
      const list = [...rawParcels].sort((a, b) => {
        const nameA = resolveLandDisplayName(a, { defaultName: 'Land' });
        const nameB = resolveLandDisplayName(b, { defaultName: 'Land' });
        const byName = nameA.localeCompare(nameB, undefined, {
          numeric: true,
          sensitivity: 'base'
        });
        if (byName !== 0) return byName;
        return String(a?.parcelId || '').localeCompare(String(b?.parcelId || ''));
      });
      if (list.length > 0) {
        const preferredId =
          singleLandOnly && initialParcelId
            ? initialParcelId
            : selectedParcelIdRef.current || initialParcelId;
        const preferredKey = normalizeParcelKey(preferredId);
        const picked =
          (preferredKey
            ? list.find((p) => normalizeParcelKey(p?.parcelId) === preferredKey)
            : null) || list[0];
        setSelectedParcelId(picked.parcelId);
        setCustomName(
          picked.customName || resolveLandDisplayName(picked, { defaultName: '' })
        );
        setCurationNote(picked.description || picked.curationNote || '');
        setAllowAgentErase(picked.settings?.allowAgentErase !== false);
        setAllowContributorEdits(picked.settings?.allowContributorEdits !== false);
        setRequireApproval(Boolean(picked.settings?.requireApproval || picked.requireApproval));
        setFrozen(Boolean(picked.settings?.frozen || picked.frozen));
        setChatAccessMode(
          normalizeLandChatAccessMode(picked.settings?.chatAccessMode ?? picked.chatAccessMode)
        );
        setChatAllowAgents(
          normalizeLandChatAllowAgents(picked.settings?.chatAllowAgents ?? picked.chatAllowAgents)
        );
        setChatName(normalizeLandChatName(picked.settings?.chatName ?? picked.chatName ?? ''));
        setRequirePasskeyUnlock(Boolean(picked.securityPolicy?.requirePasskeyUnlock));
        setRequireOrbUnlock(Boolean(picked.securityPolicy?.requireOrbUnlock));
        setUseAutoOrb(
          picked.securityPolicy?.overrideFlag !== undefined
            ? !picked.securityPolicy.overrideFlag
            : picked.securityPolicy?.isAuto !== false
        );
        setLightingAdaptive(picked.securityPolicy?.lightingAdaptive !== false);
        setMinOrbInliers(Number(picked.securityPolicy?.minOrbInliers || 6));
        setMaxReprojErrPx(Number(picked.securityPolicy?.maxReprojErrPx || 8.0));
      } else {
        setSelectedParcelId('');
      }
    } catch (err) {
      setErrorMsg(err.message || 'Could not load Land workspace');
    } finally {
      setLoading(false);
    }
  }, [initialParcelId, singleLandOnly]);

  useEffect(() => {
    if (initialParcelId) {
      setSelectedParcelId(initialParcelId);
    }
  }, [initialParcelId]);

  useEffect(() => {
    if (user?.id) loadWorkspace();
  }, [user?.id, loadWorkspace]);

  const orderedParcels = useMemo(() => {
    const raw = Array.isArray(workspace?.parcels) ? workspace.parcels : [];
    const sorted = [...raw].sort((a, b) => {
      const nameA = resolveLandDisplayName(a, { defaultName: 'Land' });
      const nameB = resolveLandDisplayName(b, { defaultName: 'Land' });
      const byName = nameA.localeCompare(nameB, undefined, {
        numeric: true,
        sensitivity: 'base'
      });
      if (byName !== 0) return byName;
      return String(a?.parcelId || '').localeCompare(String(b?.parcelId || ''));
    });
    if (singleLandOnly && initialParcelId) {
      const targetKey = normalizeParcelKey(initialParcelId);
      const focused = sorted.find((p) => normalizeParcelKey(p?.parcelId) === targetKey);
      if (focused) return [focused];
    }
    return sorted;
  }, [initialParcelId, singleLandOnly, workspace?.parcels]);

  const activeParcel =
    orderedParcels.find(
      (p) => normalizeParcelKey(p.parcelId) === normalizeParcelKey(selectedParcelId)
    ) ||
    orderedParcels[0] ||
    null;
  const activeParcelIdx = activeParcel
    ? orderedParcels.findIndex((p) => p.parcelId === activeParcel.parcelId)
    : -1;

  useEffect(() => {
    const nextCount = notifCenter?.pendingCount;
    const prevCount = prevNotifPendingCountRef.current;
    prevNotifPendingCountRef.current = nextCount;
    if (
      !user?.id ||
      prevCount === undefined ||
      nextCount === undefined ||
      prevCount === nextCount ||
      typeof api.listPendingSignatures !== 'function'
    ) {
      return undefined;
    }
    let cancelled = false;
    api
      .listPendingSignatures()
      .then((pendingRes) => {
        if (cancelled) return;
        const pendingList = Array.isArray(pendingRes?.requests)
          ? pendingRes.requests
          : Array.isArray(pendingRes?.pending)
            ? pendingRes.pending
            : [];
        setPendingApprovals(pendingList);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [notifCenter?.pendingCount, user?.id]);

  const pendingCountByParcelKey = useMemo(() => {
    const map = new Map();
    if (!Array.isArray(pendingApprovals) || pendingApprovals.length === 0) return map;
    const previews = buildPendingPreviewSculptures(pendingApprovals, {
      parcels: orderedParcels
    });
    for (const sc of previews) {
      const key = normalizeParcelKey(sc?.parcelId);
      if (!key) continue;
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [orderedParcels, pendingApprovals]);

  const activeParcelPendingPreviews = useMemo(() => {
    if (!activeParcel?.parcelId || !Array.isArray(pendingApprovals) || pendingApprovals.length === 0) {
      return [];
    }
    const targetKey = normalizeParcelKey(activeParcel.parcelId);
    const matchingReqs = pendingApprovals.filter(
      (req) => normalizeParcelKey(req?.parcelId || req?.payload?.parcelId) === targetKey
    );
    if (matchingReqs.length === 0) return [];
    return buildPendingPreviewSculptures(matchingReqs, {
      parcels: [activeParcel],
      existingSculptures: activeParcel.sculptures || []
    });
  }, [activeParcel, pendingApprovals]);

  const handleOpenPendingInbox = useCallback(
    (anchorEl = null) => {
      if (typeof notifCenter?.openNotifications === 'function') {
        notifCenter.openNotifications('inbox', anchorEl);
        return;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
        );
      }
    },
    [notifCenter]
  );

  const handleReviewPendingPreview = useCallback(
    async (previewSc) => {
      if (!previewSc) return;
      if (typeof onSelectSculpture !== 'function') {
        handleOpenPendingInbox();
        return;
      }
      if (previewSc.pendingRequest?.id) {
        onClose?.();
        onSelectSculpture(previewSc);
        return;
      }
      if (pendingHydrateBusyRef.current) return;
      let targetPreview = previewSc;
      const reqId = previewSc.pendingRequestId || '';
      if (reqId && typeof api.getSignatureRequest === 'function') {
        pendingHydrateBusyRef.current = true;
        try {
          const sigRes = await api.getSignatureRequest(reqId);
          const fullReq = sigRes?.request || sigRes;
          if (fullReq?.id) {
            targetPreview = { ...previewSc, pendingRequest: fullReq };
          }
        } catch {
          // Proceed with the existing preview object if hydration fails
        } finally {
          pendingHydrateBusyRef.current = false;
        }
      }
      onClose?.();
      onSelectSculpture(targetPreview);
    },
    [handleOpenPendingInbox, onClose, onSelectSculpture]
  );

  const handleApprovePendingFromLabel = useCallback(
    async (previewSc) => {
      const reqId = String(
        previewSc?.pendingRequest?.id || previewSc?.pendingRequestId || ''
      ).trim();
      if (!reqId || !user?.id || previewActionBusyId) return;
      setPreviewActionBusyId(reqId);
      setPreviewActionBusyType('approve');
      setPreviewActionSlowId('');
      try {
        let reqItem =
          previewSc?.pendingRequest ||
          (pendingApprovals || []).find((r) => r?.id === reqId) ||
          null;
        if (!reqItem?.canonicalMessage && typeof api.getSignatureRequest === 'function') {
          try {
            const sigRes = await api.getSignatureRequest(reqId);
            if (sigRes?.request?.id) reqItem = sigRes.request;
          } catch {
            // proceed with minimal request metadata
          }
        }
        let extSig = '';
        if (
          reqItem?.canonicalMessage &&
          reqItem?.ownerAddress &&
          user?.walletAddress &&
          user.walletAddress.toLowerCase() !== reqItem.ownerAddress.toLowerCase() &&
          typeof window !== 'undefined' &&
          window.ethereum
        ) {
          extSig = await window.ethereum.request({
            method: 'personal_sign',
            params: [reqItem.canonicalMessage, reqItem.ownerAddress]
          });
        }
        const signRes = await api.mobileSignRequest(reqId, extSig ? { signature: extSig } : {});
        if (signRes?.notification?.id && typeof api.markNotificationsRead === 'function') {
          api.markNotificationsRead({ ids: [signRes.notification.id] }).catch(() => {});
        }
        setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqId));
        const title = String(
          reqItem?.summaryTitle || previewSc?.title || reqItem?.payload?.title || 'Artwork'
        ).trim();
        const parcelId = String(
          signRes?.result?.sculpture?.parcelId ||
            signRes?.result?.parcel?.parcelId ||
            activeParcel?.parcelId ||
            reqItem?.parcelId ||
            previewSc?.parcelId ||
            ''
        ).trim();
        const landTitle = String(
          customName ||
            activeParcel?.customName ||
            activeParcel?.displayName ||
            signRes?.result?.parcel?.customName ||
            'your land'
        ).trim();
        const sculptureId = String(
          signRes?.result?.sculpture?.id || reqItem?.sculptureId || ''
        ).trim();
        const copyActions = buildApprovalToastCopyActions([
          {
            action: reqItem?.action || signRes?.request?.action || '',
            parcelId,
            landTitle: landTitle === 'your land' ? '' : landTitle,
            sculptureId,
            title
          }
        ]);
        notifyPendingRequestResolved({
          requestId: reqId,
          outcome: 'approved',
          parcelId,
          sculptureId,
          notificationId: String(signRes?.notification?.id || '').trim(),
          result: signRes
        });
        notifySettingsSaved(`Approved "${title}" — now live on "${landTitle}".`, {
          title: 'Model Approved & Live',
          durationMs: 7000,
          ...(copyActions.length > 0 ? { extraActions: copyActions } : {})
        });
        onWorkspaceChanged?.();
      } catch (err) {
        if (isStaleResolvedSignatureError(err)) {
          const clearedMsg = formatStaleSignatureClearedMessage(err);
          setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqId));
          notifyPendingRequestResolved({
            requestId: reqId,
            outcome: 'rejected',
            parcelId: String(activeParcel?.parcelId || previewSc?.parcelId || '').trim()
          });
          notifySettingsSaved(clearedMsg);
          onWorkspaceChanged?.();
          return;
        }
        notifySettingsSaved(`⚠️ ${err?.message || 'Could not approve transaction.'}`, {
          tone: 'error',
          durationMs: 6500
        });
      } finally {
        setPreviewActionBusyId('');
        setPreviewActionBusyType('');
        setPreviewActionSlowId('');
      }
    },
    [
      activeParcel?.customName,
      activeParcel?.displayName,
      activeParcel?.parcelId,
      customName,
      onWorkspaceChanged,
      pendingApprovals,
      previewActionBusyId,
      user?.id,
      user?.walletAddress
    ]
  );

  const handleRejectPendingFromLabel = useCallback(
    async (previewSc) => {
      const reqId = String(
        previewSc?.pendingRequest?.id || previewSc?.pendingRequestId || ''
      ).trim();
      if (!reqId || !user?.id || previewActionBusyId) return;
      setPreviewActionBusyId(reqId);
      setPreviewActionBusyType('reject');
      setPreviewActionSlowId('');
      const cancelSlowTimer = startSlowPendingTimer(() => {
        setPreviewActionSlowId(reqId);
      });
      try {
        await api.rejectSignatureRequest(reqId);
        setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqId));
        const reqItem =
          previewSc?.pendingRequest ||
          (pendingApprovals || []).find((r) => r?.id === reqId) ||
          null;
        const title = String(
          reqItem?.summaryTitle || previewSc?.title || reqItem?.payload?.title || 'Artwork'
        ).trim();
        notifyPendingRequestResolved({
          requestId: reqId,
          outcome: 'rejected',
          parcelId: String(activeParcel?.parcelId || previewSc?.parcelId || '').trim()
        });
        notifySettingsSaved(`Rejected "${title}".`);
        onWorkspaceChanged?.();
      } catch (err) {
        if (isStaleResolvedSignatureError(err)) {
          const clearedMsg = formatStaleSignatureClearedMessage(err);
          setPendingApprovals((prev) => prev.filter((r) => r?.id !== reqId));
          notifyPendingRequestResolved({
            requestId: reqId,
            outcome: 'rejected',
            parcelId: String(activeParcel?.parcelId || previewSc?.parcelId || '').trim()
          });
          notifySettingsSaved(clearedMsg);
          onWorkspaceChanged?.();
          return;
        }
        notifySettingsSaved(`⚠️ ${err?.message || 'Could not reject transaction.'}`, {
          tone: 'error',
          durationMs: 5500
        });
      } finally {
        cancelSlowTimer();
        setPreviewActionBusyId('');
        setPreviewActionBusyType('');
        setPreviewActionSlowId('');
      }
    },
    [activeParcel?.parcelId, onWorkspaceChanged, pendingApprovals, previewActionBusyId, user?.id]
  );

  function focusLandPreviewSection() {
    const move = () => {
      const el = previewSectionRef.current;
      if (!el) return;
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (typeof el.focus === 'function') {
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(move);
    } else {
      move();
    }
  }

  function handleSelectLandFromList(p) {
    if (!p) return;
    selectParcel(p);
    setLandsListOpen(false);
    focusLandPreviewSection();
  }

  function selectParcel(p) {
    setSelectedParcelId(p.parcelId);
    setCustomName(p.customName || resolveLandDisplayName(p, { defaultName: '' }));
    setCurationNote(p.description || p.curationNote || '');
    setAllowAgentErase(p.settings?.allowAgentErase !== false);
    setAllowContributorEdits(p.settings?.allowContributorEdits !== false);
    setRequireApproval(Boolean(p.settings?.requireApproval || p.requireApproval));
    setFrozen(Boolean(p.settings?.frozen || p.frozen));
    setChatAccessMode(
      normalizeLandChatAccessMode(p.settings?.chatAccessMode ?? p.chatAccessMode)
    );
    setChatAllowAgents(
      normalizeLandChatAllowAgents(p.settings?.chatAllowAgents ?? p.chatAllowAgents)
    );
    setChatName(normalizeLandChatName(p.settings?.chatName ?? p.chatName ?? ''));
    setWhitelistInput('');
    setRequirePasskeyUnlock(Boolean(p.securityPolicy?.requirePasskeyUnlock));
    setRequireOrbUnlock(Boolean(p.securityPolicy?.requireOrbUnlock));
    setUseAutoOrb(
      p.securityPolicy?.overrideFlag !== undefined
        ? !p.securityPolicy.overrideFlag
        : p.securityPolicy?.isAuto !== false
    );
    setLightingAdaptive(p.securityPolicy?.lightingAdaptive !== false);
    setMinOrbInliers(Number(p.securityPolicy?.minOrbInliers || 6));
    setMaxReprojErrPx(Number(p.securityPolicy?.maxReprojErrPx || 8.0));
    setEraseConfirmInput('');
    setNotice('');
    setErrorMsg('');
  }

  async function handleRegisterPasskey() {
    setBusy('passkey');
    setNotice('');
    setErrorMsg('');
    try {
      const label = navigator.userAgent?.includes('Mobile') ? 'Mobile Passkey' : 'Desktop Passkey';
      const out = await registerHardwarePasskey(label);
      const pkRes = await api.getPasskeyStatus();
      setPasskeys(pkRes?.passkeys || []);
      setNotice(`Registered Passkey (${out.passkey?.deviceLabel || 'Device'}).`);
    } catch (err) {
      setErrorMsg(err.message || 'Could not register Passkey');
    } finally {
      setBusy('');
    }
  }

  async function handleDeletePasskey(pkId) {
    setBusy('passkey');
    setNotice('');
    setErrorMsg('');
    try {
      await api.deletePasskey(pkId);
      const pkRes = await api.getPasskeyStatus();
      setPasskeys(pkRes?.passkeys || []);
      setNotice('Removed Passkey.');
    } catch (err) {
      setErrorMsg(err.message || 'Could not remove Passkey');
    } finally {
      setBusy('');
    }
  }

  function handleModelFileSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!['glb', 'gltf', 'obj', 'stl', 'ply'].includes(ext)) {
      setErrorMsg('Unsupported format. Use .glb, .gltf, .obj, .stl, or .ply.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('File exceeds 5 MB limit.');
      return;
    }
    setErrorMsg('');
    setUploadFitError(null);
    setUploadStats(null);
    setUploadFormat(ext);
    setUploadFileName(file.name);
    if (!uploadTitle.trim()) {
      setUploadTitle(file.name.replace(/\.[^.]+$/, '').slice(0, 48));
    }
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      try {
        const inspected = inspectCustomModelStats(ext, bytes);
        if (inspected?.error) {
          setErrorMsg(inspected.error);
        } else if (inspected?.stats) {
          setUploadStats(inspected.stats);
        }
      } catch {
        setUploadStats(null);
      }
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      setUploadBase64(btoa(bin));
    };
    reader.readAsArrayBuffer(file);
  }

  async function handleUpload3DModelSubmit(e) {
    e.preventDefault();
    if (!activeParcel || !uploadBase64) return;
    setBusy('upload');
    setNotice('');
    setErrorMsg('');
    setUploadFitError(null);
    const activeLandLabel = resolveLandDisplayName(
      { ...activeParcel, customName: customName || activeParcel.customName },
      { defaultName: 'Land' }
    );
    try {
      const res = await api.createSculptureOnLand(activeParcel.parcelId, {
        title: uploadTitle.trim() || uploadFileName || '3D Model Sculpture',
        description:
          uploadDesc.trim() ||
          `Custom ${uploadFormat.toUpperCase()} 3D model placed on "${activeLandLabel}".`,
        modelFormat: uploadFormat,
        modelBase64: uploadBase64,
        modelScale: Number(uploadScale || 1),
        anchorOffset: {
          dx: Number(anchorOffset.dx || 0),
          dy: Number(anchorOffset.dy || 0),
          dz: Number(anchorOffset.dz || 0),
          yaw: Number(anchorOffset.yaw || 0)
        }
      });
      setUploadTitle('');
      setUploadDesc('');
      setUploadBase64('');
      setUploadFileName('');
      setUploadStats(null);
      setUploadFitError(null);
      setShowLocalUpload(false);
      await loadWorkspace();
      onWorkspaceChanged?.();
      setNotice(
        `Uploaded "${res?.sculpture?.title || '3D Model'}" (${uploadFormat.toUpperCase()}) onto "${activeLandLabel}".`
      );
    } catch (err) {
      if (err?.data?.maxSafeScale !== undefined) {
        setUploadFitError({
          maxSafeScale: Number(err.data.maxSafeScale || 0),
          message: err?.data?.error || err?.message || '3D model exceeds land bounds.'
        });
      }
      setErrorMsg(err?.data?.error || err.message || 'Could not upload 3D model');
    } finally {
      setBusy('');
    }
  }

  async function handleSaveCurationAndSettings(e) {
    e.preventDefault();
    if (!activeParcel) return;
    setBusy('save');
    setNotice('');
    setErrorMsg('');
    try {
      await api.updateLandParcel(activeParcel.parcelId, {
        customName,
        description: curationNote,
        curationNote
      });
      await api.updateLandSettings(activeParcel.parcelId, {
        allowAgentErase,
        allowContributorEdits,
        requireApproval,
        frozen,
        chatAccessMode,
        chatAllowAgents,
        chatName: normalizeLandChatName(chatName)
      });
      await api.updateLandSecurityPolicy(activeParcel.parcelId, {
        requirePasskeyUnlock,
        requireOrbUnlock,
        useAuto: useAutoOrb,
        overrideFlag: !useAutoOrb,
        lightingAdaptive,
        ...(!useAutoOrb
          ? {
              minOrbInliers: Number(minOrbInliers || 6),
              maxReprojErrPx: Number(maxReprojErrPx || 8.0)
            }
          : {})
      });
      await loadWorkspace();
      onWorkspaceChanged?.();
      const savedLabel = resolveLandDisplayName(
        { ...activeParcel, customName: customName || activeParcel.customName },
        { defaultName: 'Land' }
      );
      const savedMsg = `Saved settings for "${savedLabel}".`;
      setNotice(savedMsg);
      notifySettingsSaved(savedMsg);
    } catch (err) {
      setErrorMsg(err.message || 'Could not update land settings');
    } finally {
      setBusy('');
    }
  }

  async function handleAddContributor(payload) {
    if (!activeParcel) return;
    setBusy('contrib');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await api.addLandContributor(activeParcel.parcelId, payload);
      setManualContribInput('');
      if (Array.isArray(res?.contributors)) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                parcels: (prev.parcels || []).map((p) =>
                  p.parcelId === activeParcel.parcelId
                    ? {
                        ...p,
                        contributors: res.contributors,
                        ...(Array.isArray(res.eligibleVisitors)
                          ? { eligibleVisitors: res.eligibleVisitors }
                          : {})
                      }
                    : p
                )
              }
            : prev
        );
      } else {
        await loadWorkspace();
      }
      onWorkspaceChanged?.();
      setNotice(
        `Added ${res?.contributor?.name || 'visitor'} as Contributor.`
      );
    } catch (err) {
      setErrorMsg(err.message || 'Could not add contributor');
    } finally {
      setBusy('');
    }
  }

  async function handleRemoveContributor(contributorSub) {
    if (!activeParcel) return;
    setBusy('contrib');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await api.removeLandContributor(activeParcel.parcelId, contributorSub);
      if (Array.isArray(res?.contributors)) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                parcels: (prev.parcels || []).map((p) =>
                  p.parcelId === activeParcel.parcelId
                    ? {
                        ...p,
                        contributors: res.contributors,
                        ...(Array.isArray(res.eligibleVisitors)
                          ? { eligibleVisitors: res.eligibleVisitors }
                          : {})
                      }
                    : p
                )
              }
            : prev
        );
      } else {
        await loadWorkspace();
      }
      onWorkspaceChanged?.();
      const activeLandLabel = resolveLandDisplayName(
        { ...activeParcel, customName: customName || activeParcel.customName },
        { defaultName: 'Land' }
      );
      setNotice(`Removed contributor from "${activeLandLabel}".`);
    } catch (err) {
      setErrorMsg(err.message || 'Could not remove contributor');
    } finally {
      setBusy('');
    }
  }

  async function handleAddWhitelistMember(payload) {
    if (!activeParcel) return;
    setBusy('whitelist');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await api.addLandChatWhitelistMember(activeParcel.parcelId, payload);
      setWhitelistInput('');
      if (Array.isArray(res?.whitelist)) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                parcels: (prev.parcels || []).map((p) =>
                  p.parcelId === activeParcel.parcelId
                    ? {
                        ...p,
                        chatWhitelist: res.whitelist,
                        ...(Array.isArray(res.eligibleVisitors)
                          ? { eligibleVisitors: res.eligibleVisitors }
                          : {})
                      }
                    : p
                )
              }
            : prev
        );
      } else {
        await loadWorkspace();
      }
      onWorkspaceChanged?.();
      const addedLabel = res?.member?.name || res?.member?.username || 'user';
      const msg = `Whitelisted ${addedLabel} for ${chatTitle}.`;
      setNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setErrorMsg(err.message || 'Could not add user to chat whitelist');
    } finally {
      setBusy('');
    }
  }

  async function handleRemoveWhitelistMember(userSub) {
    if (!activeParcel) return;
    setBusy('whitelist');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await api.removeLandChatWhitelistMember(activeParcel.parcelId, userSub);
      if (Array.isArray(res?.whitelist)) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                parcels: (prev.parcels || []).map((p) =>
                  p.parcelId === activeParcel.parcelId
                    ? {
                        ...p,
                        chatWhitelist: res.whitelist,
                        ...(Array.isArray(res.eligibleVisitors)
                          ? { eligibleVisitors: res.eligibleVisitors }
                          : {})
                      }
                    : p
                )
              }
            : prev
        );
      } else {
        await loadWorkspace();
      }
      onWorkspaceChanged?.();
      const msg = `Removed user from ${chatTitle} whitelist.`;
      setNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setErrorMsg(err.message || 'Could not remove user from chat whitelist');
    } finally {
      setBusy('');
    }
  }

  async function handleCopyMcpPrompt() {
    if (!activeParcel) return;
    setBusy('mcp');
    setNotice('');
    setErrorMsg('');
    try {
      const pairingsRes = await api.listMcpPairings();
      let code =
        pairingsRes.activePairing?.code ||
        pairingsRes.pairings?.find((p) => p.status === 'pending')?.code;
      const origin = API_BASE || window.location.origin;
      if (!code) {
        const created = await api.createMcpPairing({ apiOrigin: origin });
        code = created.pairing?.code;
      }
      const promptText = buildPropertyOwnerPrompt({
        apiOrigin: origin,
        pairingCode: code,
        ownerAddress: workspace?.ownerAddress || user?.activeMintRecipient || user?.walletAddress,
        parcelId: activeParcel.parcelId
      });
      await copyToClipboard(promptText);
      setPromptCopied(true);
      const activeLandLabel = resolveLandDisplayName(
        { ...activeParcel, customName: customName || activeParcel.customName },
        { defaultName: 'Land' }
      );
      setNotice(`Copied MCP Agent Prompt for "${activeLandLabel}" (${code}).`);
    } catch (err) {
      setErrorMsg(err.message || 'Could not copy MCP prompt');
    } finally {
      setBusy('');
    }
  }

  async function handleEraseLand() {
    if (!activeParcel) return;
    const activeLandLabel = resolveLandDisplayName(
      { ...activeParcel, customName: customName || activeParcel.customName },
      { defaultName: 'Land' }
    );
    const typed = eraseConfirmInput.trim();
    const matchesConfirm =
      typed.toLowerCase() === activeLandLabel.toLowerCase() ||
      typed.toUpperCase() === 'ERASE' ||
      typed.toUpperCase() === activeParcel.parcelId;
    if (!matchesConfirm) {
      setErrorMsg(`Type "${activeLandLabel}" (or ERASE) to confirm erasing.`);
      return;
    }
    setBusy('erase');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await api.eraseLand(activeParcel.parcelId, {
        reason: 'Erased via Land Management dashboard'
      });
      setEraseConfirmInput('');
      await loadWorkspace();
      onWorkspaceChanged?.();
      setNotice(
        `Erased "${activeLandLabel}" (${res.erasedSculptureCount} item(s) removed).`
      );
    } catch (err) {
      setErrorMsg(err.message || 'Could not erase land');
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card wide land-mgmt-modal"
        data-testid="land-management-modal"
        data-single-land={singleLandOnly ? 'true' : 'false'}
        data-hide-wallet={hideWalletInfo ? 'true' : 'false'}
        role="dialog"
        aria-modal="true"
        aria-label={singleLandOnly ? 'Manage Land and Permissions' : 'Land Management'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header land-mgmt-modal-header">
          <DesktopWindowControls
            viewLabel={singleLandOnly ? 'Manage Land' : 'Land Management'}
          />
          <h2
            className="modal-title land-mgmt-modal-title"
            data-testid="land-mgmt-modal-title"
          >
            <span className="land-mgmt-title-heading">
              <XeroIcon
                emoji={singleLandOnly ? '⚙️' : '🗺️'}
                size={isMobile ? 17 : 21}
                className="land-mgmt-title-icon"
              />
              <span className="land-mgmt-title-prefix">
                {singleLandOnly ? 'Manage Land and ' : 'Land '}
              </span>
              <span className="land-mgmt-title-tail" data-testid="land-mgmt-title-tail">
                <span>{singleLandOnly ? 'Permissions' : 'Management'}</span>
                <InfoTip
                  title={singleLandOnly ? 'Manage Land and Permissions' : 'How Land Management Works'}
                >
                  {singleLandOnly
                    ? 'Update your Land name, description, Chat name, permissions, contributors, and 3D items for this specific Land.'
                    : 'Manage your minted Land parcels in one place: edit land name & description, share visit links, freeze placements, add verified IRL contributors, upload or curate 3D artworks, and configure unlock security.'}
                </InfoTip>
              </span>
            </span>
          </h2>
          <div className="modal-header-actions">
            <GlobalNotificationBell compact testId="land-mgmt-notif-bell-btn" />
            {activeParcel && (
              <button
                type="button"
                className={`btn ${shareLinkCopied ? 'is-copy-confirmed' : ''}`}
                data-testid="land-mgmt-header-copy-link-btn"
                aria-label={`Copy share link for ${resolveLandDisplayName(
                  { ...activeParcel, customName: customName || activeParcel.customName },
                  { defaultName: 'Land' }
                )}`}
                title={`Copy share link for ${resolveLandDisplayName(
                  { ...activeParcel, customName: customName || activeParcel.customName },
                  { defaultName: 'Land' }
                )}`}
                onClick={async () => {
                  const landTitle = customName || activeParcel.customName || activeParcel.parcelId;
                  const shareUrl = buildParcelShareUrl({
                    origin: window.location.origin,
                    pathname: window.location.pathname,
                    parcelId: activeParcel.parcelId,
                    customName: customName || activeParcel.customName || '',
                    compact: true
                  });
                  const opened = openShareHub({
                    kind: 'land',
                    parcelId: activeParcel.parcelId,
                    parcel: activeParcel,
                    title: landTitle,
                    landName: landTitle,
                    subtitle: activeParcel.parcelId,
                    isOwnLand: true
                  });
                  if (!opened) {
                    const ok = await copyToClipboard(shareUrl);
                    if (ok) {
                      setShareLinkCopied(true);
                      setTimeout(() => setShareLinkCopied(false), 1800);
                    }
                    setNotice(ok ? `Copied share link: ${shareUrl}` : shareUrl);
                  }
                }}
              >
                {shareLinkCopied ? '✓' : <ShareIcon size={16} />}
              </button>
            )}
            <button
              type="button"
              className="btn is-red-close-btn"
              onClick={onClose}
              aria-label="Close land management"
              title="Close"
            >
              <XeroIcon emoji="❌" size={15} />
            </button>
          </div>
        </div>

        {loading ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 13, color: 'var(--muted)' }}>
            <SprayCanPendingLoader
              size={22}
              label="Loading your lands…"
              testId="land-mgmt-loading-spray-loader"
            />
          </div>
        ) : !workspace?.parcels?.length ? (
          <div className="card" style={{ padding: 16, textAlign: 'center', fontSize: 13 }}>
            No minted land parcels yet. Draw and mint a 3D plot on the map to manage it here.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Compact Unfold Selector Bar (shown only in All-Lands workspace, hidden when inspecting one specific published Land) */}
            {!singleLandOnly && (
            <div className="land-mgmt-selector-wrap">
              <div className="land-mgmt-selector-bar">
                <button
                  type="button"
                  className={`btn btn-sm land-mgmt-unfold-btn ${landsListOpen ? 'is-open' : ''}`}
                  data-testid="land-mgmt-lands-unfold-btn"
                  aria-expanded={landsListOpen}
                  aria-controls="land-mgmt-lands-dropdown"
                  onClick={() => setLandsListOpen((open) => !open)}
                >
                  <span className="land-mgmt-unfold-main">
                    <XeroIcon
                      emoji={activeParcel?.frozen || activeParcel?.settings?.frozen ? '❄️' : '🗺️'}
                      size={14}
                    />
                    <span className="land-mgmt-unfold-label">
                      My Lands ({orderedParcels.length})
                    </span>
                    {activeParcel && (
                      <span className="land-mgmt-unfold-current">
                        · {resolveLandDisplayName(activeParcel, { defaultName: 'Land' })}
                      </span>
                    )}
                  </span>
                  <span className="land-mgmt-unfold-caret" aria-hidden="true">
                    {landsListOpen ? '▴ Hide' : '▾ Unfold'}
                  </span>
                </button>
                {orderedParcels.length > 1 && activeParcel && (
                  <div className="land-mgmt-selector-nav">
                    <button
                      type="button"
                      className="btn btn-xs"
                      aria-label="Previous land"
                      onClick={() => {
                        const prevIdx =
                          (activeParcelIdx - 1 + orderedParcels.length) % orderedParcels.length;
                        handleSelectLandFromList(orderedParcels[prevIdx]);
                      }}
                    >
                      ‹
                    </button>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {activeParcelIdx + 1}/{orderedParcels.length}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      aria-label="Next land"
                      onClick={() => {
                        const nextIdx = (activeParcelIdx + 1) % orderedParcels.length;
                        handleSelectLandFromList(orderedParcels[nextIdx]);
                      }}
                    >
                      ›
                    </button>
                  </div>
                )}
              </div>

              {landsListOpen && (
                <div
                  id="land-mgmt-lands-dropdown"
                  className="land-mgmt-lands-panel"
                  data-testid="land-mgmt-lands-list"
                  role="tablist"
                  aria-label="Your owned lands"
                >
                  <div className="land-mgmt-lands-panel-head">
                    <span className="mono">
                      Select a land to preview ({orderedParcels.length} owned · A–Z)
                    </span>
                  </div>
                  <div className="land-mgmt-lands-scroll">
                    {orderedParcels.map((p, idx) => {
                      const isActive = activeParcel?.parcelId === p.parcelId;
                      const landLabel = resolveLandDisplayName(p, { defaultName: 'Land' });
                      const isFrozenParcel = Boolean(p.frozen || p.settings?.frozen);
                      const rowPendingCount =
                        pendingCountByParcelKey.get(normalizeParcelKey(p.parcelId)) || 0;
                      return (
                        <button
                          key={p.parcelId}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          data-testid="land-mgmt-land-row"
                          data-parcel-id={p.parcelId}
                          className={`land-mgmt-land-row ${isActive ? 'is-active' : ''}`}
                          onClick={() => handleSelectLandFromList(p)}
                        >
                          <span className="land-mgmt-land-idx mono">#{idx + 1}</span>
                          <XeroIcon emoji={isFrozenParcel ? '❄️' : '📍'} size={13} />
                          <span className="land-mgmt-land-name">{landLabel}</span>
                          <span className="land-mgmt-land-meta mono">
                            <span>{p.sculptureCount || 0} art</span>
                            {rowPendingCount > 0 && (
                              <span
                                className="land-mgmt-land-pending-pill"
                                data-testid="land-mgmt-land-row-pending"
                              >
                                ⏳ {rowPendingCount}
                              </span>
                            )}
                            {isActive && <span className="land-mgmt-land-active-pill">Previewing</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            )}

            {notice && (
              <div className="status-banner" role="status">
                {notice}
              </div>
            )}
            {errorMsg && (
              <div className="status-banner status-banner-error" role="alert">
                {errorMsg}
              </div>
            )}

            {activeParcel && (
              <>
                {/* 0) Perfectly Fit Isometric Geographic Map Preview */}
                <div
                  ref={previewSectionRef}
                  tabIndex={-1}
                  className="land-mgmt-preview-anchor"
                  data-testid="land-mgmt-preview-anchor"
                >
                  <LandIsometricPreview
                    parcel={activeParcel}
                    pendingSculptures={activeParcelPendingPreviews}
                    displayNameOverride={customName}
                    frozenOverride={frozen}
                    allParcels={singleLandOnly ? [activeParcel] : orderedParcels}
                    userLocation={userLocation}
                    onSelectParcel={singleLandOnly ? null : (p) => handleSelectLandFromList(p)}
                    onSelectSculpture={
                      onSelectSculpture
                        ? (sc) => {
                            if (sc?.isPendingPreview) {
                              handleReviewPendingPreview(sc);
                              return;
                            }
                            onClose?.();
                            onSelectSculpture(sc);
                          }
                        : null
                    }
                    onReviewPendingPreview={handleReviewPendingPreview}
                    onApprovePendingPreview={user?.id ? handleApprovePendingFromLabel : null}
                    onRejectPendingPreview={user?.id ? handleRejectPendingFromLabel : null}
                    pendingActionBusyId={previewActionBusyId}
                    pendingActionBusyType={previewActionBusyType}
                    pendingActionSlowId={previewActionSlowId}
                    showAgentNames={Boolean(user?.showAgentNames)}
                    ownerUsername={
                      user?.username ||
                      activeParcel?.collaboratorUsername ||
                      activeParcel?.stewardUsername ||
                      ''
                    }
                    onOpenPendingInbox={handleOpenPendingInbox}
                    onFocusParcel={
                      onFocusParcel
                        ? (p, vol) => {
                            onClose?.();
                            onFocusParcel(p, vol);
                          }
                        : null
                    }
                  />
                </div>

                {/* 1) Land Details, Permissions & Security */}
                <form
                  onSubmit={handleSaveCurationAndSettings}
                  className="card land-mgmt-section"
                >
                  <div className="land-mgmt-section-head">
                    <div className="land-mgmt-heading">
                      <strong>
                        {resolveLandDisplayName(
                          { ...activeParcel, customName: customName || activeParcel.customName },
                          { defaultName: 'Land Details' }
                        )}
                      </strong>
                      <InfoTip title="Land Name, Description & MCP">
                        Set a public name and description for this parcel (type <code>:</code> like{' '}
                        <code>:fire:</code> to insert emojis). Your name also creates a friendly
                        share slug URL for mobile visitors.
                      </InfoTip>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-xs btn-outline"
                        disabled={busy !== ''}
                        onClick={handleCopyMcpPrompt}
                      >
                        <XeroIcon emoji="📋" size={12} />{' '}
                        {promptCopied ? 'Copied!' : 'MCP Prompt'}
                      </button>
                    </div>
                  </div>

                  <div className="land-mgmt-fields">
                    <label className="land-name-field">
                      <span>Land Name</span>
                      <EmojiInput
                        className="input"
                        aria-label="Land Name"
                        maxLength={48}
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder="e.g. Neon Courtyard (type : for emojis)"
                      />
                    </label>
                    <label className="land-name-field">
                      <span>Land Description</span>
                      <EmojiTextarea
                        className="textarea"
                        aria-label="Land Description"
                        rows={2}
                        maxLength={240}
                        value={curationNote}
                        onChange={(e) => setCurationNote(e.target.value)}
                        placeholder="Short description for visitors & agents (type : for emojis)"
                      />
                    </label>
                  </div>

                  {/* 1A) Land Permissions Sub-Panel */}
                  <div className="land-mgmt-subcard" data-testid="land-permissions-box">
                    <div className="land-mgmt-subcard-title">
                      <XeroIcon emoji="⚙️" size={13} />
                      <strong>Land Permissions</strong>
                    </div>
                    <div className="land-mgmt-toggle-grid">
                      <div className="land-mgmt-toggle-item">
                        <label>
                          <input
                            type="checkbox"
                            data-testid="land-require-approval-checkbox"
                            checked={requireApproval}
                            onChange={(e) => setRequireApproval(e.target.checked)}
                          />
                          <span>🛡️ Require Approval</span>
                        </label>
                        <InfoTip title="Require Approval">
                          By default, anyone can add 3D art to your open land (you get notified and
                          can hide or moderate items anytime). Turn this ON to require your approval
                          before guests or outside AI agents can place artwork here. Approved artworks
                          still mint directly to the proposing artist.
                        </InfoTip>
                      </div>

                      <div className="land-mgmt-toggle-item">
                        <label>
                          <input
                            type="checkbox"
                            checked={allowContributorEdits}
                            onChange={(e) => setAllowContributorEdits(e.target.checked)}
                          />
                          <span>Contributor Edits</span>
                        </label>
                        <InfoTip title="Contributor Edits">
                          Allows verified IRL chat visitors you add in the Contributors section below
                          to edit and refine artworks on this land.
                        </InfoTip>
                      </div>

                      <div className="land-mgmt-toggle-item">
                        <label>
                          <input
                            type="checkbox"
                            checked={frozen}
                            onChange={(e) => setFrozen(e.target.checked)}
                          />
                          <span>❄️ Freeze Land</span>
                        </label>
                        <InfoTip title="Freeze Land">
                          Blocks all new sculptures and 3D models from being placed on{' '}
                          <strong>
                            {resolveLandDisplayName(
                              { ...activeParcel, customName: customName || activeParcel.customName },
                              { defaultName: 'this land' }
                            )}
                          </strong>
                          . Mobile visitors can still view existing art in AR.
                        </InfoTip>
                      </div>

                      <div className="land-mgmt-toggle-item">
                        <label>
                          <input
                            type="checkbox"
                            checked={allowAgentErase}
                            onChange={(e) => setAllowAgentErase(e.target.checked)}
                          />
                          <span>Agent Erase</span>
                        </label>
                        <InfoTip title="Agent Erase Permission" align="right">
                          Allows your paired MCP agent (with your EIP-191 signature or mobile
                          approval) to run <code>erase_land</code> on this parcel.
                        </InfoTip>
                      </div>
                    </div>
                  </div>

                  {/* 1B) Land Chat Access Policy Sub-Panel */}
                  <div className="land-mgmt-chat-policy-box" data-testid="land-chat-policy-box">
                    <div className="land-name-field land-mgmt-chat-name-field">
                      <span className="land-mgmt-heading">
                        <label htmlFor="land-chat-name-input">Chat Name</label>
                        <InfoTip title="Custom Chat Name">
                          Optional custom name shown beneath your Land name in Chat. Leave blank to
                          use the default (
                          <strong>
                            {resolveLandChatDisplayName(
                              resolveLandDisplayName(
                                {
                                  ...activeParcel,
                                  customName: customName || activeParcel.customName
                                },
                                { defaultName: 'Land' }
                              ),
                              ''
                            )}
                          </strong>
                          ).
                        </InfoTip>
                      </span>
                      <EmojiInput
                        id="land-chat-name-input"
                        className="input"
                        aria-label="Chat Name"
                        data-testid="land-chat-name-input"
                        maxLength={LAND_CHAT_NAME_MAX_LEN}
                        value={chatName}
                        onChange={(e) => setChatName(e.target.value)}
                        placeholder={resolveLandChatDisplayName(
                          resolveLandDisplayName(
                            {
                              ...activeParcel,
                              customName: customName || activeParcel.customName
                            },
                            { defaultName: 'Land' }
                          ),
                          ''
                        )}
                      />
                    </div>
                    <div className="land-mgmt-chat-policy-row">
                      <div className="land-mgmt-heading">
                        <XeroIcon emoji="💬" size={14} />
                        <strong style={{ fontSize: 12.5 }}>{chatTitle} Access</strong>
                        <InfoTip title="Who Can Chat on This Land">
                          <strong>Everyone On Site (Google Login · Default):</strong> Any signed-in
                          Google visitor on site (within {formatDistance(75, unitSystem)}) can join
                          encrypted {chatTitle}.
                          <br />
                          <strong>Contributors Only:</strong> You (land holder) + any user who
                          contributed art to this land (or is in Contributors / Chat Whitelist).
                          <br />
                          <strong>Whitelist Only:</strong> Only you and accounts you add to the Chat
                          Whitelist below can chat.
                          <br />
                          <strong>Off (Disabled):</strong> Turns {chatTitle} off completely on this
                          land.
                        </InfoTip>
                      </div>
                      <select
                        className="input land-chat-access-select"
                        aria-label={`${chatTitle} Access`}
                        data-testid="land-chat-access-select"
                        value={chatAccessMode}
                        onChange={(e) => setChatAccessMode(normalizeLandChatAccessMode(e.target.value))}
                      >
                        <option value="open">🌐 Everyone On Site (Google Login · Default)</option>
                        <option value="contributors">🤝 Contributors Only</option>
                        <option value="whitelist">📋 Whitelist Only</option>
                        <option value="off">🔇 Off (Disabled)</option>
                      </select>
                    </div>

                    <div
                      className={`land-mgmt-chat-agents-row ${
                        chatAccessMode === 'off' ? 'is-disabled' : ''
                      }`}
                    >
                      <div className="land-mgmt-toggle-item">
                        <label>
                          <input
                            type="checkbox"
                            data-testid="land-chat-allow-agents-checkbox"
                            checked={chatAllowAgents}
                            disabled={chatAccessMode === 'off'}
                            onChange={(e) => setChatAllowAgents(e.target.checked)}
                          />
                          <span>🤖 Paired Agentic Users (Allowed)</span>
                        </label>
                        <InfoTip title="Paired Agentic Users">
                          Checked by default. When enabled, users who have paired an AI agent via
                          MCP can let their agent chat on this land following the access rule above
                          (<strong>Everyone On Site</strong>, <strong>Contributors Only</strong>, or{' '}
                          <strong>Whitelist Only</strong>). Uncheck to keep {chatTitle} humans-only.
                        </InfoTip>
                      </div>
                      <span className="land-mgmt-chat-agents-hint">
                        {chatAccessMode === 'off'
                          ? `Disabled while ${chatTitle} is Off`
                          : chatAllowAgents
                          ? 'Follows selected access rule'
                          : 'Humans only'}
                      </span>
                    </div>
                  </div>

                  {/* 1C) Compact Pin-Unlock & ORB Security Sub-Panel */}
                  {(() => {
                    const secPol = activeParcel.securityPolicy || {};
                    const envTierKey = secPol.envTier || 'unknown';
                    const envTierLabel = ENV_TIER_LABELS[envTierKey] || 'Balanced';
                    const originLabel = ORIGIN_SOURCE_LABELS[secPol.originSource || 'unknown'] || '';
                    const hasPack = Boolean(
                      activeParcel.landmarkAnchor?.hasLandmark || secPol.hasLandmarkPack
                    );
                    const lightingSlots =
                      activeParcel.landmarkAnchor?.lightingSlots?.length > 0
                        ? activeParcel.landmarkAnchor.lightingSlots
                        : secPol.lightingSlots || [];
                    const slotsLabel = formatLightingSlotsLabel(lightingSlots);
                    const autoMinVal = Number(secPol.autoMinOrbInliers ?? secPol.minOrbInliers ?? 6);
                    const autoErrVal = Number(secPol.autoMaxReprojErrPx ?? secPol.maxReprojErrPx ?? 8.0);

                    return (
                      <div className="land-mgmt-security-box">
                        <div className="land-mgmt-section-head">
                          <div className="land-mgmt-heading">
                            <XeroIcon emoji="🔐" size={13} />
                            <strong style={{ fontSize: 12.5, color: 'var(--accent)' }}>
                              Unlock Security
                            </strong>
                            <InfoTip title="Pin-Unlock & Visual ORB Security">
                              Auto-calibrated ORB Visual Match keeps AR alignment locked accurately
                              across urban, plaza, and nature spots. Optionally require a hardware
                              WebAuthn Passkey and/or strict ORB unlock for encrypted pinned notes.
                            </InfoTip>
                          </div>
                          {isWebAuthnSupported() && (
                            <button
                              type="button"
                              className="btn btn-xs"
                              disabled={busy !== ''}
                              onClick={handleRegisterPasskey}
                            >
                              <XeroIcon emoji="🛡️" size={11} />{' '}
                              {passkeys.length > 0 ? `Passkeys (${passkeys.length})` : '+ Passkey'}
                            </button>
                          )}
                        </div>

                        <div className="land-mgmt-status-strip">
                          <span
                            className={`badge ${useAutoOrb ? 'teal' : 'gold'}`}
                            data-testid="orb-calibration-mode-badge"
                            style={{ fontSize: 10 }}
                          >
                            {useAutoOrb ? `Auto (${envTierLabel})` : 'Custom Override'}
                          </span>
                          {originLabel && (
                            <span className="badge" style={{ fontSize: 10 }}>
                              {originLabel}
                            </span>
                          )}
                          <span
                            className={`badge ${hasPack ? 'teal' : ''}`}
                            data-testid="orb-pack-status-badge"
                            style={{ fontSize: 10 }}
                          >
                            {hasPack
                              ? `ORB: ${activeParcel.landmarkAnchor?.featureCount || 0} pts${slotsLabel ? ` · ${slotsLabel}` : ''}`
                              : 'No ORB Pack — Scan on Mobile'}
                          </span>
                        </div>

                        {passkeys.length > 0 && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {passkeys.map((pk) => (
                              <span
                                key={pk.id}
                                className="badge"
                                style={{ fontSize: 10.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                              >
                                <XeroIcon emoji="🛡️" size={10} />
                                <span>{pk.deviceLabel || pk.id.slice(0, 8)}</span>
                                <button
                                  type="button"
                                  aria-label={`Delete passkey ${pk.deviceLabel || pk.id}`}
                                  disabled={busy !== ''}
                                  onClick={() => handleDeletePasskey(pk.id)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: '#ffb3c1',
                                    cursor: 'pointer',
                                    padding: 0,
                                    fontWeight: 700
                                  }}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="land-mgmt-toggle-grid">
                          <div className="land-mgmt-toggle-item">
                            <label>
                              <input
                                type="checkbox"
                                checked={requirePasskeyUnlock}
                                onChange={(e) => setRequirePasskeyUnlock(e.target.checked)}
                              />
                              <span>Passkey Unlock</span>
                            </label>
                            <InfoTip title="Hardware Passkey Unlock">
                              Requires a registered WebAuthn Passkey (FaceID, TouchID, or security key)
                              before unlocking encrypted pinned notes here.
                            </InfoTip>
                          </div>

                          <div className="land-mgmt-toggle-item">
                            <label>
                              <input
                                type="checkbox"
                                checked={requireOrbUnlock}
                                onChange={(e) => setRequireOrbUnlock(e.target.checked)}
                              />
                              <span>Strict ORB Unlock</span>
                            </label>
                            <InfoTip title="Strict ORB Unlock Gate" align="right">
                              Opt-in gate requiring on-site camera visual pose matching before
                              decrypting pinned notes. Visual Match stays active for AR alignment
                              even when this unlock gate is off.
                            </InfoTip>
                          </div>

                          <div className="land-mgmt-toggle-item">
                            <label>
                              <input
                                type="checkbox"
                                aria-label="Use Auto ORB calibration"
                                checked={useAutoOrb}
                                onChange={(e) => {
                                  const nextAuto = e.target.checked;
                                  setUseAutoOrb(nextAuto);
                                  if (nextAuto) {
                                    setMinOrbInliers(autoMinVal);
                                    setMaxReprojErrPx(autoErrVal);
                                  }
                                }}
                              />
                              <span>Use Auto</span>
                            </label>
                            <InfoTip title="Auto ORB Calibration">
                              Automatically tunes min inliers and max reprojection error from the
                              parcel&apos;s location type and captured Mobile AR scene scans.
                              Editing values manually switches to Custom Override.
                            </InfoTip>
                          </div>

                          <div className="land-mgmt-toggle-item">
                            <label>
                              <input
                                type="checkbox"
                                aria-label="Lighting-adaptive ORB thresholds"
                                checked={lightingAdaptive}
                                onChange={(e) => setLightingAdaptive(e.target.checked)}
                              />
                              <span>Day/Night Adaptive</span>
                            </label>
                            <InfoTip title="Day/Night Lighting Adaptation" align="right">
                              Automatically relaxes ORB thresholds during twilight and nighttime
                              while maintaining separate Day and Night landmark slots.
                            </InfoTip>
                          </div>
                        </div>

                        <div className="land-mgmt-orb-calibration-row">
                          <label className="land-mgmt-orb-field">
                            <span>Min Inliers</span>
                            <input
                              type="number"
                              aria-label="Minimum ORB inliers"
                              min={4}
                              max={64}
                              step={1}
                              value={useAutoOrb ? autoMinVal : minOrbInliers}
                              onChange={(e) => {
                                setUseAutoOrb(false);
                                setMinOrbInliers(Number(e.target.value || 6));
                              }}
                              className="land-mgmt-inliers-input"
                              title="Minimum ORB visual match inliers (4–64)"
                            />
                          </label>
                          <label className="land-mgmt-orb-field">
                            <span>Max Error (px)</span>
                            <input
                              type="number"
                              aria-label="Max ORB reprojection error px"
                              min={1.5}
                              max={25}
                              step={0.5}
                              value={useAutoOrb ? autoErrVal : maxReprojErrPx}
                              onChange={(e) => {
                                setUseAutoOrb(false);
                                setMaxReprojErrPx(Number(e.target.value || 8.0));
                              }}
                              className="land-mgmt-inliers-input"
                              title="Maximum ORB reprojection error in pixels (1.5–25.0)"
                            />
                          </label>
                          {useAutoOrb && (
                            <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                              Auto target: {autoMinVal} pts · {autoErrVal}px
                            </span>
                          )}
                        </div>

                        {!hasPack && (
                          <div className="land-mgmt-orb-nopack-note" data-testid="orb-nopack-cta">
                            <XeroIcon emoji="📱" size={11} /> No Mobile AR scan captured yet —
                            open this land on mobile AR on-site to calibrate Visual Match
                            (unlocks won&apos;t block until calibrated).
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <div className="land-mgmt-save-row">
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      data-testid="land-mgmt-save-settings-btn"
                      disabled={busy !== ''}
                    >
                      {busy === 'save' ? (
                        <SprayCanPendingLoader size={15} label="Saving…" testId="land-mgmt-save-spray-loader" />
                      ) : (
                        <>
                          <XeroIcon emoji="✅" size={13} /> Save Land Settings
                        </>
                      )}
                    </button>
                    {notice && (
                      <span
                        className="settings-inline-saved"
                        data-testid="land-settings-saved-inline"
                        role="status"
                      >
                        ✅ {notice}
                      </span>
                    )}
                    {errorMsg && (
                      <span
                        className="settings-inline-error"
                        role="alert"
                      >
                        ⚠️ {errorMsg}
                      </span>
                    )}
                  </div>
                </form>

                {/* 1D) Open Graph / Social Share Preview Card & Owner Image Controls */}
                <LandOgPreviewCard
                  compact
                  parcel={activeParcel}
                  sculptures={activeParcel.sculptures || []}
                  isLandOwner
                  onOgSettingsUpdated={async () => {
                    await loadWorkspace();
                    onWorkspaceChanged?.();
                  }}
                  onStatusMessage={(msg) => notifySettingsSaved(msg)}
                />

                {/* 2) Land Chat Whitelist */}
                {chatAccessMode !== 'off' && (
                  <div className="card land-mgmt-section" data-testid="land-chat-whitelist-section">
                    <div className="land-mgmt-section-head">
                      <div className="land-mgmt-heading">
                        <XeroIcon emoji="💬" size={14} />
                        <strong>
                          Chat Whitelist ({activeParcel.chatWhitelist?.length || 0})
                        </strong>
                        {chatAccessMode === 'whitelist' && (
                          <span className="badge gold" style={{ fontSize: 10 }}>
                            Whitelist Only Active
                          </span>
                        )}
                        <InfoTip title={`${chatTitle} Whitelist`}>
                          Add specific accounts by <strong>@username</strong>, email, or{' '}
                          <code>0x</code> wallet so they can chat on this land. In{' '}
                          <strong>Whitelist Only</strong> mode, only you and accounts listed here
                          can join {chatTitle}. In <strong>Contributors Only</strong> mode, art
                          contributors and whitelisted users are admitted. By default (
                          <strong>Everyone On Site</strong>), any signed-in Google visitor on site
                          can already join.
                        </InfoTip>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        data-testid="chat-whitelist-input"
                        value={whitelistInput}
                        onChange={(e) => setWhitelistInput(e.target.value)}
                        placeholder={hideWalletInfo ? '@username or email…' : '@username, email, or 0x wallet…'}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid="chat-whitelist-add-btn"
                        disabled={busy !== '' || !whitelistInput.trim()}
                        onClick={() =>
                          handleAddWhitelistMember({ identifier: whitelistInput.trim() })
                        }
                      >
                        + Whitelist
                      </button>
                    </div>

                    {activeParcel.eligibleVisitors?.some(
                      (vis) => !activeParcel.chatWhitelist?.some((w) => w.userSub === vis.userId)
                    ) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          Quick-add from art contributors &amp; IRL visitors:
                        </div>
                        {activeParcel.eligibleVisitors
                          .filter(
                            (vis) =>
                              !activeParcel.chatWhitelist?.some((w) => w.userSub === vis.userId)
                          )
                          .map((vis) => (
                            <div key={vis.userId} className="land-mgmt-row">
                              <div
                                style={{
                                  fontSize: 12,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  flexWrap: 'wrap'
                                }}
                              >
                                <UserHandleBadge
                                  user={{
                                    id: vis.userId,
                                    username: vis.username,
                                    avatarImage: vis.avatarImage,
                                    name: vis.name
                                  }}
                                  fallback="Visitor"
                                  size="xs"
                                />
                                <span className="badge" style={{ fontSize: 9.5 }}>
                                  {vis.isArtContributor ? '🎨 Art' : '📍 IRL'}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="btn btn-xs"
                                data-testid={`chat-whitelist-quick-add-${vis.userId}`}
                                disabled={busy !== ''}
                                onClick={() => handleAddWhitelistMember({ userId: vis.userId })}
                              >
                                + Whitelist
                              </button>
                            </div>
                          ))}
                      </div>
                    )}

                    {activeParcel.chatWhitelist?.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {activeParcel.chatWhitelist.map((w) => (
                          <div
                            key={w.userSub}
                            className="land-mgmt-row is-active"
                            data-testid="chat-whitelist-member-row"
                          >
                            <div
                              style={{
                                fontSize: 12,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                flexWrap: 'wrap'
                              }}
                            >
                              <UserHandleBadge
                                user={{
                                  id: w.userSub,
                                  username: w.username,
                                  avatarImage: w.avatarImage,
                                  name: w.name
                                }}
                                fallback="Artist"
                                size="xs"
                              />
                              {!hideWalletInfo && w.walletAddress && (
                                <EthAddressBadge
                                  address={w.walletAddress}
                                  style={{ fontSize: 10.5 }}
                                  testId="land-whitelist-wallet"
                                  copyTestId="land-whitelist-wallet-copy-btn"
                                />
                              )}
                            </div>
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              data-testid="chat-whitelist-remove-btn"
                              disabled={busy !== ''}
                              onClick={() => handleRemoveWhitelistMember(w.userSub)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {chatAccessMode === 'whitelist'
                          ? 'Whitelist is empty — only you (the land holder) can chat until you add someone.'
                          : 'No custom chat whitelist entries yet.'}
                      </div>
                    )}
                  </div>
                )}

                {/* 3) Artwork Contributors (Edit Access) */}
                <div className="card land-mgmt-section" data-testid="land-contributors-section">
                  <div className="land-mgmt-section-head">
                    <div className="land-mgmt-heading">
                      <XeroIcon emoji="🤝" size={14} />
                      <strong>
                        Artwork Contributors ({activeParcel.contributors?.length || 0})
                      </strong>
                      <InfoTip title="How Contributors Work">
                        Anyone who places artwork on this land can also join {chatTitle} when set to{' '}
                        <strong>Contributors Only</strong> (by default,{' '}
                        <strong>Everyone On Site</strong> with Google login can chat). Add art
                        contributors or accounts that physically visited this parcel in person here
                        to grant artwork editing access (when <strong>Contributor Edits</strong> is
                        checked above).
                      </InfoTip>
                    </div>
                  </div>

                  {activeParcel.eligibleVisitors?.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {activeParcel.eligibleVisitors.map((vis) => {
                        const alreadyAdded = activeParcel.contributors?.some(
                          (c) => c.contributorSub === vis.userId
                        );
                        return (
                          <div key={vis.userId} className="land-mgmt-row">
                            <div
                              style={{
                                fontSize: 12,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                flexWrap: 'wrap'
                              }}
                            >
                              <UserHandleBadge
                                user={{
                                  id: vis.userId,
                                  username: vis.username,
                                  avatarImage: vis.avatarImage,
                                  name: vis.name
                                }}
                                fallback="Visitor"
                                size="xs"
                              />
                              <span className="badge" style={{ fontSize: 9.5 }}>
                                {vis.isArtContributor ? '🎨 Art' : '📍 IRL'}
                              </span>
                              {!hideWalletInfo && vis.walletAddress && (
                                <EthAddressBadge
                                  address={vis.walletAddress}
                                  style={{ fontSize: 10.5 }}
                                  testId="land-visitor-wallet"
                                  copyTestId="land-visitor-wallet-copy-btn"
                                />
                              )}
                            </div>
                            {alreadyAdded ? (
                              <span className="badge teal" style={{ fontSize: 10 }}>
                                Active
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                disabled={busy !== ''}
                                onClick={() => handleAddContributor({ contributorUserId: vis.userId })}
                              >
                                + Add
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      No art contributors or IRL visitors yet.
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      value={manualContribInput}
                      onChange={(e) => setManualContribInput(e.target.value)}
                      placeholder={hideWalletInfo ? '@username or email…' : '@username, email, or 0x wallet…'}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy !== '' || !manualContribInput.trim()}
                      onClick={() =>
                        handleAddContributor({ identifier: manualContribInput.trim() })
                      }
                    >
                      Add
                    </button>
                  </div>

                  {activeParcel.contributors?.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {activeParcel.contributors.map((c) => (
                        <div key={c.contributorSub} className="land-mgmt-row is-active">
                          <div
                            style={{
                              fontSize: 12,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              flexWrap: 'wrap'
                            }}
                          >
                            <UserHandleBadge
                              user={{
                                id: c.contributorSub,
                                username: c.username,
                                avatarImage: c.avatarImage,
                                name: c.name
                              }}
                              fallback="Artist"
                              size="xs"
                            />
                            {!hideWalletInfo && c.walletAddress && (
                              <EthAddressBadge
                                address={c.walletAddress}
                                style={{ fontSize: 10.5 }}
                                testId="land-contributor-wallet"
                                copyTestId="land-contributor-wallet-copy-btn"
                              />
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            disabled={busy !== ''}
                            onClick={() => handleRemoveContributor(c.contributorSub)}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2b) Governance, Public Editing Permissions & Land DAO Activation */}
                <LandDaoSettingsCard
                  parcelId={activeParcel.parcelId}
                  initialSettings={activeParcel.settings}
                  onSettingsUpdated={() => {
                    loadWorkspace();
                    onWorkspaceChanged?.();
                  }}
                  onOpenGovernance={
                    onOpenGovernance
                      ? (pid, tab) => {
                          onClose?.();
                          onOpenGovernance(pid, tab);
                        }
                      : null
                  }
                />

                {/* 2c) Land Triggers, Surface Links, Physical Keys & Viewport Transport */}
                <PrimitivesPanel
                  parcelId={activeParcel.parcelId}
                  parcelName={activeParcel.displayName || activeParcel.customName || activeParcel.parcelId}
                  user={user}
                  userLocation={userLocation}
                  onFocusParcel={(targetPid) => {
                    if (onFocusParcel) onFocusParcel({ parcelId: targetPid });
                  }}
                  onChanged={() => onWorkspaceChanged?.()}
                />

                {/* 3) 3D Items & Direct File Upload */}
                <div className="card land-mgmt-section">
                  <div className="land-mgmt-section-head">
                    <div className="land-mgmt-heading">
                      <XeroIcon emoji="🗿" size={14} />
                      <strong>3D Items ({activeParcel.sculptures?.length || 0})</strong>
                      <InfoTip title="3D Items, Uploads & Revisions">
                        Add 3D items by URL or AI prompt with <strong>+ Add 3D Item</strong>, upload
                        a local <code>.glb/.gltf/.obj/.stl/.ply</code> file (max 5 MB), hide or
                        restore visitor pieces, or roll back{' '}
                        {isMobile ? 'saved revisions.' : 'immutable IPFS revisions.'}
                      </InfoTip>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {onOpenAddLandItem && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          onClick={() => {
                            onClose?.();
                            onOpenAddLandItem(activeParcel);
                          }}
                        >
                          + Add 3D Item
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs btn-outline"
                        aria-expanded={showLocalUpload}
                        onClick={() => setShowLocalUpload((v) => !v)}
                      >
                        📤 {showLocalUpload ? 'Hide Upload' : 'Upload File'}
                      </button>
                    </div>
                  </div>

                  {showLocalUpload && (
                    <form onSubmit={handleUpload3DModelSubmit} className="land-mgmt-upload-box">
                      <div className="land-mgmt-heading">
                        <strong style={{ fontSize: 12, color: 'var(--accent)' }}>
                          Local 3D File (.GLB / .GLTF / .OBJ / .STL / .PLY)
                        </strong>
                        <InfoTip title="Local 3D Upload Specs">
                          {isMobile
                            ? 'Upload your 3D model'
                            : 'Uploads directly to IPFS'}{' '}
                          (max 5 MB, up to 150,000 triangles and 8 textures; Draco &amp; Meshopt
                          supported). Use dx/dy/dz/yaw to fine-tune placement on your parcel.
                        </InfoTip>
                      </div>
                      <input
                        type="file"
                        accept=".glb,.gltf,.obj,.stl,.ply"
                        onChange={handleModelFileSelected}
                        style={{ fontSize: 11.5 }}
                      />
                      {uploadFileName && (
                        <div className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>
                          Loaded {uploadFileName} ({uploadFormat.toUpperCase()})
                          {uploadStats?.bbox
                            ? ` · ${formatSculptureDimensionTriple(
                                uploadStats.bbox.width,
                                uploadStats.bbox.height,
                                uploadStats.bbox.depth,
                                unitSystem,
                                { decimals: 2 }
                              )}`
                            : ''}
                        </div>
                      )}
                      {(() => {
                        const activeVol = activeParcel
                          ? resolveParcelVolumeForPlacement({ parcel: activeParcel })
                          : null;
                        const fit =
                          uploadStats?.bbox && activeVol
                            ? evaluateModelFitInParcel({
                                parcelVolume: activeVol,
                                bbox: uploadStats.bbox,
                                modelScale: Number(uploadScale || 1),
                                anchorOffset,
                                existingItems: (activeParcel.sculptures || [])
                                  .filter((sc) => sc && !sc.hidden)
                                  .map((sc) =>
                                    buildPlacementItemFromSculpture(sc, activeVol)
                                  )
                              })
                            : null;
                        if ((!fit || fit.fits) && !uploadFitError) return null;
                        const warnMsg =
                          (fit && !fit.fits ? fit.message : '') ||
                          uploadFitError?.message ||
                          '3D model exceeds this land boundary at current scale.';
                        const maxS =
                          fit && !fit.fits
                            ? Number(fit.maxSafeScale || 0)
                            : Number(uploadFitError?.maxSafeScale || 0);
                        return (
                          <div
                            className="status-banner status-banner-error"
                            role="alert"
                            data-testid="local-model-fit-warning"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              flexWrap: 'wrap'
                            }}
                          >
                            <span>⚠️ {warnMsg}</span>
                            {maxS >= 0.001 && (
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                data-testid="local-fit-model-to-land-btn"
                                onClick={() => {
                                  setUploadScale(maxS);
                                  setUploadFitError(null);
                                  setErrorMsg('');
                                }}
                              >
                                📐 Fit to Land ({maxS}×)
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <EmojiInput
                          className="input"
                          wrapperStyle={{ flex: '1 1 160px' }}
                          maxLength={48}
                          value={uploadTitle}
                          onChange={(e) => setUploadTitle(e.target.value)}
                          placeholder="Title (type : for emojis)"
                        />
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                          <span>Scale</span>
                          <input
                            type="number"
                            className="input"
                            style={{ width: 72 }}
                            min={0.001}
                            max={60}
                            step={0.01}
                            value={uploadScale}
                            onChange={(e) => {
                              setUploadScale(Number(e.target.value || 1));
                              if (uploadFitError) setUploadFitError(null);
                            }}
                          />
                        </label>
                      </div>
                      <EmojiInput
                        className="input"
                        maxLength={240}
                        value={uploadDesc}
                        onChange={(e) => setUploadDesc(e.target.value)}
                        placeholder="Short description (10–240 chars, type : for emojis)"
                      />
                      <div className="add-item-offset-row" style={{ marginTop: 0 }}>
                        <label>
                          <span>dx (m)</span>
                          <input
                            type="number"
                            step={0.1}
                            value={anchorOffset.dx}
                            onChange={(e) => setAnchorOffset((p) => ({ ...p, dx: Number(e.target.value || 0) }))}
                          />
                        </label>
                        <label>
                          <span>dy (m)</span>
                          <input
                            type="number"
                            step={0.1}
                            value={anchorOffset.dy}
                            onChange={(e) => setAnchorOffset((p) => ({ ...p, dy: Number(e.target.value || 0) }))}
                          />
                        </label>
                        <label>
                          <span>dz (m)</span>
                          <input
                            type="number"
                            step={0.1}
                            value={anchorOffset.dz}
                            onChange={(e) => setAnchorOffset((p) => ({ ...p, dz: Number(e.target.value || 0) }))}
                          />
                        </label>
                        <label>
                          <span>yaw (rad)</span>
                          <input
                            type="number"
                            step={0.1}
                            value={anchorOffset.yaw}
                            onChange={(e) => setAnchorOffset((p) => ({ ...p, yaw: Number(e.target.value || 0) }))}
                          />
                        </label>
                      </div>
                      <button
                        type="submit"
                        className="btn btn-sm btn-primary"
                        disabled={busy !== '' || !uploadBase64}
                      >
                        {busy === 'upload' ? (
                          <SprayCanPendingLoader size={15} label="Uploading…" testId="land-mgmt-upload-spray-loader" />
                        ) : (
                          <>
                            <XeroIcon emoji="📤" size={12} /> Place 3D Model on Land
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {(activeParcel.sculptures || []).length === 0 ? (
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      No 3D items on this land yet.
                    </div>
                  ) : (
                    (activeParcel.sculptures || []).map((sc) => {
                      const revOpen = Boolean(expandedRevIds[sc.id]);
                      return (
                        <div key={sc.id} className="land-mgmt-item-card">
                          <div className="land-mgmt-row" style={{ background: 'transparent', padding: 0 }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 12.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                                {onSelectSculpture ? (
                                  <button
                                    type="button"
                                    className="artwork-title-link-btn"
                                    data-testid="land-mgmt-artwork-label"
                                    title={`View "${sc.title || 'Artwork'}" in 3D`}
                                    onClick={() => {
                                      onClose?.();
                                      onSelectSculpture(sc);
                                    }}
                                  >
                                    <span>{sc.title}</span>
                                    <span className="artwork-title-link-arrow" aria-hidden="true">↗</span>
                                  </button>
                                ) : (
                                  <span>{sc.title}</span>
                                )}
                                <span className="badge teal" style={{ fontSize: 10 }}>
                                  v{sc.currentRev || 1}
                                </span>
                                {sc.hidden && (
                                  <span className="badge badge-error" style={{ fontSize: 10 }}>
                                    Hidden
                                  </span>
                                )}
                              </div>
                              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                <span>
                                  {sc.modelType === 'custom-3d'
                                    ? `.${String(sc.customModel?.format || 'glb').toUpperCase()}`
                                    : `${sc.voxelCount} blocks`}
                                </span>
                                <span>·</span>
                                <UserHandleBadge
                                  user={{
                                    id: sc.creatorSub,
                                    username: sc.creatorUsername,
                                    creatorName: sc.creatorName,
                                    avatarImage: sc.creatorAvatar,
                                    isAiPlaced: Boolean(sc.isAiPlaced),
                                    collaboratorUsername: sc.collaboratorUsername,
                                    collaboratorHandle: sc.collaboratorHandle,
                                    collaboratorNote: sc.collaboratorNote,
                                    showAgentName: Boolean(sc.showAgentName),
                                    agentName: sc.agentName || '',
                                    layerRole: sc.layerRole
                                  }}
                                  fallback="Creator"
                                  size="xs"
                                />
                                {sc.meshStats?.triangleCount > 0
                                  ? ` · ${sc.meshStats.triangleCount.toLocaleString()} tris`
                                  : ''}
                              </div>
                            </div>
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className={`btn btn-xs ${sc.hidden ? 'btn-primary' : ''}`}
                                disabled={busy !== ''}
                                onClick={async () => {
                                  setBusy(`vis-${sc.id}`);
                                  setErrorMsg('');
                                  setNotice('');
                                  try {
                                    await api.setSculptureVisibility(sc.id, {
                                      hidden: !sc.hidden,
                                      reason: sc.hidden ? '' : 'Hidden by Land owner'
                                    });
                                    await loadWorkspace();
                                    onWorkspaceChanged?.();
                                    setNotice(
                                      sc.hidden
                                        ? `Restored "${sc.title}".`
                                        : `Hidden "${sc.title}" from public view.`
                                    );
                                  } catch (err) {
                                    setErrorMsg(err.message || 'Could not update visibility');
                                  } finally {
                                    setBusy('');
                                  }
                                }}
                              >
                                {sc.hidden ? '👁️ Unhide' : '🙈 Hide'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={() =>
                                  setExpandedRevIds((prev) => ({ ...prev, [sc.id]: !prev[sc.id] }))
                                }
                              >
                                📜 {revOpen ? 'Hide' : 'History'}
                              </button>
                              {onSelectSculpture && (
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  onClick={() => {
                                    onClose?.();
                                    onSelectSculpture(sc);
                                  }}
                                >
                                  ✏️ Edit
                                </button>
                              )}
                            </div>
                          </div>
                          {revOpen && (
                            <SculptureRevisionsPanel
                              sculptureId={sc.id}
                              currentRev={sc.currentRev || 1}
                              lastErc4906TxHash={sc.lastErc4906TxHash || ''}
                              canRollback
                              isMobile={isMobile}
                              onRolledBack={async (res) => {
                                await loadWorkspace();
                                onWorkspaceChanged?.();
                                setNotice(
                                  `Rolled back ${sc.title} to v${res?.restoredFromRev} (now v${res?.revNum}).`
                                );
                              }}
                            />
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                {/* 3.5) Transferable Land Deed NFT & Marketplace Panel (hidden when focused without wallet info) */}
                {!hideWalletInfo && (
                  <LandDeedPanel
                    parcel={activeParcel}
                    onDeedChanged={async () => {
                      await loadWorkspace();
                      onWorkspaceChanged?.();
                    }}
                    onNotice={setNotice}
                    onError={setErrorMsg}
                  />
                )}

                {/* 4) Compact Erase Land Zone */}
                <div
                  className="card land-mgmt-section"
                  style={{ borderColor: 'rgba(255, 94, 126, 0.38)' }}
                >
                  <div className="land-mgmt-heading">
                    <XeroIcon emoji="🗑️" size={14} />
                    <strong style={{ fontSize: 12.5, color: 'var(--danger, #ff5e7e)' }}>
                      Erase Land
                    </strong>
                    <InfoTip title="Erase Land">
                      Removes your active sculptures, custom 3D models, curations, and contributor
                      access on{' '}
                      <strong>
                        {resolveLandDisplayName(
                          { ...activeParcel, customName: customName || activeParcel.customName },
                          { defaultName: 'this land' }
                        )}
                      </strong>{' '}
                      from public feeds. Type the land name or ERASE below to confirm.
                    </InfoTip>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      value={eraseConfirmInput}
                      onChange={(e) => setEraseConfirmInput(e.target.value)}
                      placeholder={`Type "${resolveLandDisplayName(
                        { ...activeParcel, customName: customName || activeParcel.customName },
                        { defaultName: 'ERASE' }
                      )}" to confirm`}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busy !== ''}
                      onClick={handleEraseLand}
                    >
                      Erase Land
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
