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
import LandInsightsCard from './LandInsightsCard.jsx';
import LandIsometricPreview from './LandIsometricPreview.jsx';
import LandOgPreviewCard from './LandOgPreviewCard.jsx';
import LandViewLoadingStage from './LandViewLoadingStage.jsx';
import { GlobalNotificationBell, useNotificationCenter } from './NotificationCenter.jsx';
import PrimitivesPanel from './PrimitivesPanel.jsx';
import SculptureRevisionsPanel from './SculptureRevisionsPanel.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import ShareIcon from './ShareIcon.jsx';
import { openShareHub } from '../utils/shareHistory.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls, useDesktopWindow } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';
import {
  computeLandPortfolioSummary,
  createDefaultOpenExtras,
  filterAndSortManagedLands,
  getLandShortStatus,
  getParcelArtCount,
  getParcelPendingCount,
  getParcelPreviewThumb,
  normalizeParcelKey
} from '../utils/landManagementWorkspace.js';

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
  onApprovalResolved = null,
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
  const [contribSearchResults, setContribSearchResults] = useState([]);
  const [contribSearchBusy, setContribSearchBusy] = useState(false);
  const [contribSearchError, setContribSearchError] = useState('');
  const [contribSearchOpen, setContribSearchOpen] = useState(false);
  const [contribFeedback, setContribFeedback] = useState(null); // { tone: 'success'|'info'|'error', text: string }
  const [recentAddedContribs, setRecentAddedContribs] = useState({}); // { [sub]: { notified: boolean } }
  const [whitelistInput, setWhitelistInput] = useState('');
  const [eraseConfirmInput, setEraseConfirmInput] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [showLocalUpload, setShowLocalUpload] = useState(false);
  const [landsListOpen, setLandsListOpen] = useState(false);
  const desktopWin = useDesktopWindow();
  const isFullWorkspace = !isMobile && Boolean(desktopWin);
  const isWindowExpanded = Boolean(desktopWin?.isExpanded);
  const [landQuery, setLandQuery] = useState('');
  const [landFilter, setLandFilter] = useState('all');
  const [landSort, setLandSort] = useState('name_asc');
  const [workspaceView, setWorkspaceView] = useState('split');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');
  const [openExtras, setOpenExtras] = useState(() => createDefaultOpenExtras());
  const toggleExtraSection = useCallback((key) => {
    setOpenExtras((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);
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

  const portfolioSummary = useMemo(
    () => computeLandPortfolioSummary(orderedParcels, pendingCountByParcelKey),
    [orderedParcels, pendingCountByParcelKey]
  );

  const filteredParcels = useMemo(
    () =>
      filterAndSortManagedLands(orderedParcels, {
        query: landQuery,
        filter: landFilter,
        sort: landSort,
        pendingCountByParcelKey
      }),
    [landFilter, landQuery, landSort, orderedParcels, pendingCountByParcelKey]
  );

  useEffect(() => {
    if (landFilter === 'pending' && portfolioSummary.pendingLands === 0) {
      setLandFilter('all');
    } else if (landFilter === 'frozen' && portfolioSummary.frozen === 0) {
      setLandFilter('all');
    } else if (landFilter === 'empty' && portfolioSummary.empty === 0) {
      setLandFilter('all');
    }
  }, [landFilter, portfolioSummary.empty, portfolioSummary.frozen, portfolioSummary.pendingLands]);

  const handleOpenParcelShare = useCallback(
    async (parcel, titleOverride = '') => {
      if (!parcel?.parcelId) return;
      const landTitle =
        titleOverride ||
        resolveLandDisplayName(parcel, { defaultName: parcel.parcelId || 'Land' });
      const shareUrl = buildParcelShareUrl({
        origin: window.location.origin,
        pathname: window.location.pathname,
        parcelId: parcel.parcelId,
        customName: titleOverride || parcel.customName || '',
        compact: true
      });
      const opened = openShareHub({
        kind: 'land',
        parcelId: parcel.parcelId,
        parcel,
        title: landTitle,
        landName: landTitle,
        subtitle: parcel.parcelId,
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
    },
    []
  );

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
        onApprovalResolved?.({
          type: 'approved',
          requestId: reqId,
          parcelId,
          landTitle: landTitle === 'your land' ? '' : landTitle,
          sculptureId,
          title,
          result: signRes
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
      onApprovalResolved,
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

  function handleSelectLandFromList(p, { switchToSplit = false } = {}) {
    if (!p) return;
    selectParcel(p);
    setLandsListOpen(false);
    if (switchToSplit) {
      setWorkspaceView('split');
    }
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
    setShowLocalUpload(false);
    setOpenExtras((prev) => (prev.erase ? { ...prev, erase: false } : prev));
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

  // Reset contributor search & inline feedback when switching between lands
  useEffect(() => {
    setManualContribInput('');
    setContribSearchResults([]);
    setContribSearchBusy(false);
    setContribSearchError('');
    setContribSearchOpen(false);
    setContribFeedback(null);
    setRecentAddedContribs({});
  }, [selectedParcelId]);

  // Debounced live search over public accounts by @username when adding Contributors
  useEffect(() => {
    const parcelId = activeParcel?.parcelId || '';
    const cleanQ = manualContribInput.trim().replace(/^@+/, '');
    if (!parcelId || cleanQ.length < 1) {
      setContribSearchResults([]);
      setContribSearchBusy(false);
      setContribSearchError('');
      return undefined;
    }
    if (typeof api.searchPublicProfiles !== 'function') {
      return undefined;
    }
    let cancelled = false;
    setContribSearchBusy(true);
    setContribSearchError('');
    const timer = setTimeout(async () => {
      try {
        const res = await api.searchPublicProfiles(cleanQ, { parcelId, limit: 8 });
        if (cancelled) return;
        setContribSearchResults(Array.isArray(res?.accounts) ? res.accounts : []);
      } catch (err) {
        if (cancelled) return;
        setContribSearchResults([]);
        setContribSearchError(err?.message || 'Could not search public accounts.');
      } finally {
        if (!cancelled) setContribSearchBusy(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeParcel?.parcelId, manualContribInput]);

  async function handleAddContributor(payload) {
    if (!activeParcel) return;
    setBusy('contrib');
    setNotice('');
    setErrorMsg('');
    setContribFeedback(null);
    try {
      const res = await api.addLandContributor(activeParcel.parcelId, payload);
      setManualContribInput('');
      setContribSearchResults([]);
      setContribSearchOpen(false);
      setContribSearchError('');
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
      const addedHandle =
        res?.contributor?.name ||
        (res?.contributor?.username ? `@${res.contributor.username}` : 'account');
      const activeLandName =
        res?.landName ||
        resolveLandDisplayName(
          { ...activeParcel, customName: customName || activeParcel.customName },
          { defaultName: 'Land' }
        );
      if (res?.alreadyContributor) {
        const msg = res?.message || `${addedHandle} is already a Contributor on "${activeLandName}".`;
        setContribFeedback({ tone: 'info', text: msg });
        setNotice(msg);
      } else {
        const addedSub = res?.contributor?.contributorSub || '';
        if (addedSub) {
          setRecentAddedContribs((prev) => ({
            ...prev,
            [addedSub]: { notified: Boolean(res?.notified) }
          }));
        }
        const msg =
          res?.message ||
          (res?.notified
            ? `Added ${addedHandle} as a Contributor on "${activeLandName}" — notification sent.`
            : `Added ${addedHandle} as a Contributor on "${activeLandName}".`);
        setContribFeedback({ tone: 'success', text: msg });
        setNotice(msg);
        notifySettingsSaved(msg);
      }
    } catch (err) {
      const msg = err?.message || 'Could not add contributor';
      setContribFeedback({ tone: 'error', text: msg });
      setErrorMsg(msg);
    } finally {
      setBusy('');
    }
  }

  async function handleRemoveContributor(contributorSub) {
    if (!activeParcel) return;
    setBusy('contrib');
    setNotice('');
    setErrorMsg('');
    setContribFeedback(null);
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
      setRecentAddedContribs((prev) => {
        if (!prev[contributorSub]) return prev;
        const copy = { ...prev };
        delete copy[contributorSub];
        return copy;
      });
      onWorkspaceChanged?.();
      const activeLandLabel =
        res?.landName ||
        resolveLandDisplayName(
          { ...activeParcel, customName: customName || activeParcel.customName },
          { defaultName: 'Land' }
        );
      const msg = res?.message || `Removed contributor from "${activeLandLabel}".`;
      setContribFeedback({ tone: 'info', text: msg });
      setNotice(msg);
    } catch (err) {
      const msg = err?.message || 'Could not remove contributor';
      setContribFeedback({ tone: 'error', text: msg });
      setErrorMsg(msg);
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

  const activeLandLabel = activeParcel
    ? resolveLandDisplayName(
        { ...activeParcel, customName: customName || activeParcel.customName },
        { defaultName: 'Land' }
      )
    : 'Land';
  const activePendingCount = activeParcel
    ? getParcelPendingCount(activeParcel, pendingCountByParcelKey)
    : 0;
  const activeArtCount = activeParcel ? getParcelArtCount(activeParcel) : 0;
  const activeStatus = activeParcel
    ? getLandShortStatus(
        { ...activeParcel, frozen, requireApproval },
        activePendingCount
      )
    : null;
  const activePeopleCount =
    (activeParcel?.chatWhitelist?.length || 0) + (activeParcel?.contributors?.length || 0);
  const stepList =
    activeParcel && filteredParcels.some((p) => p.parcelId === activeParcel.parcelId)
      ? filteredParcels
      : orderedParcels;
  const stepIdx = activeParcel
    ? stepList.findIndex((p) => p.parcelId === activeParcel.parcelId)
    : -1;
  const hasActiveFilter = landQuery.trim() !== '' || landFilter !== 'all';
  const resetLandFilters = () => {
    setLandQuery('');
    setLandFilter('all');
  };

  const renderFilterControls = ({ layout = 'sidebar' } = {}) => {
    const filterItems = [
      { key: 'all', label: 'All', count: portfolioSummary.total },
      ...(portfolioSummary.pendingLands > 0
        ? [{ key: 'pending', label: '⏳ Pending', count: portfolioSummary.pendingLands, tone: 'gold' }]
        : []),
      { key: 'has_art', label: '🗿 Art', count: portfolioSummary.withArt },
      ...(portfolioSummary.empty > 0
        ? [{ key: 'empty', label: 'Empty', count: portfolioSummary.empty }]
        : []),
      ...(portfolioSummary.frozen > 0
        ? [{ key: 'frozen', label: '❄️ Frozen', count: portfolioSummary.frozen, tone: 'ice' }]
        : [])
    ];
    return (
      <div className={`land-mgmt-filter-controls is-${layout}`}>
        <div className="land-mgmt-search-wrap">
          <span className="land-mgmt-search-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
              <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.8" />
              <path d="M13.6 13.6L17.5 17.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </span>
          <input
            type="search"
            className="input land-mgmt-search-input"
            data-testid="land-mgmt-search-input"
            aria-label="Search owned lands"
            value={landQuery}
            onChange={(e) => setLandQuery(e.target.value)}
            placeholder="Search lands or ID…"
          />
          {landQuery && (
            <button
              type="button"
              className="land-mgmt-search-clear"
              data-testid="land-mgmt-search-clear-btn"
              aria-label="Clear land search"
              onClick={() => setLandQuery('')}
            >
              ×
            </button>
          )}
        </div>

        <div className="land-mgmt-filter-bar" data-testid="land-mgmt-filter-bar" role="group" aria-label="Filter lands">
          {filterItems.map((item) => {
            const active = landFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-testid={`land-mgmt-filter-${item.key}`}
                aria-pressed={active}
                className={`land-mgmt-filter-chip ${active ? 'is-active' : ''} ${
                  item.tone ? `is-${item.tone}` : ''
                }`.trim()}
                onClick={() => setLandFilter(item.key)}
              >
                <span>{item.label}</span>
                <span className="land-mgmt-filter-count mono">{item.count}</span>
              </button>
            );
          })}
        </div>

        <div className="land-mgmt-sort-row">
          <span className="land-mgmt-sort-count mono">
            {hasActiveFilter
              ? `${filteredParcels.length} of ${portfolioSummary.total}`
              : `${portfolioSummary.total} ${portfolioSummary.total === 1 ? 'land' : 'lands'}`}
          </span>
          <select
            className="input land-mgmt-sort-select"
            data-testid="land-mgmt-sort-select"
            aria-label="Sort lands"
            value={landSort}
            onChange={(e) => setLandSort(e.target.value)}
          >
            <option value="name_asc">A–Z</option>
            <option value="art_desc">Most Art</option>
            <option value="recent_desc">Recently Active</option>
            {portfolioSummary.pendingLands > 0 && (
              <option value="pending_desc">Pending First</option>
            )}
          </select>
        </div>
      </div>
    );
  };

  const renderDisclosureCard = ({
    extraKey,
    icon,
    title,
    subtitle = '',
    badges = null,
    danger = false,
    children
  }) => {
    const isOpen = Boolean(openExtras[extraKey]);
    return (
      <div
        className={`card land-mgmt-extra-card ${isOpen ? 'is-open' : ''} ${
          danger ? 'is-danger' : ''
        }`.trim()}
        data-testid={`land-mgmt-extra-${extraKey}`}
        data-expanded={isOpen ? 'true' : 'false'}
      >
        <button
          type="button"
          className="land-mgmt-extra-toggle"
          data-testid={`land-mgmt-extra-toggle-${extraKey}`}
          aria-expanded={isOpen}
          onClick={() => toggleExtraSection(extraKey)}
        >
          <span className="land-mgmt-extra-toggle-main">
            <span className="land-mgmt-extra-icon" aria-hidden="true">
              <XeroIcon emoji={icon} size={15} />
            </span>
            <span className="land-mgmt-extra-toggle-text">
              <span className="land-mgmt-extra-toggle-title">{title}</span>
              {subtitle && <span className="land-mgmt-extra-toggle-sub">{subtitle}</span>}
            </span>
          </span>
          <span className="land-mgmt-extra-toggle-right">
            {badges}
            <span className="land-mgmt-extra-caret mono" aria-hidden="true">
              {isOpen ? 'Hide ▴' : 'Show ▾'}
            </span>
          </span>
        </button>
        {isOpen && <div className="land-mgmt-extra-body">{children}</div>}
      </div>
    );
  };

  const secPol = activeParcel?.securityPolicy || {};
  const envTierKey = secPol.envTier || 'unknown';
  const envTierLabel = ENV_TIER_LABELS[envTierKey] || 'Balanced';
  const originLabel = ORIGIN_SOURCE_LABELS[secPol.originSource || 'unknown'] || '';
  const hasOrbPack = Boolean(
    activeParcel?.landmarkAnchor?.hasLandmark || secPol.hasLandmarkPack
  );
  const orbLightingSlots =
    activeParcel?.landmarkAnchor?.lightingSlots?.length > 0
      ? activeParcel.landmarkAnchor.lightingSlots
      : secPol.lightingSlots || [];
  const orbSlotsLabel = formatLightingSlotsLabel(orbLightingSlots);
  const autoMinVal = Number(secPol.autoMinOrbInliers ?? secPol.minOrbInliers ?? 6);
  const autoErrVal = Number(secPol.autoMaxReprojErrPx ?? secPol.maxReprojErrPx ?? 8.0);

  const previewNode = activeParcel && (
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
  );

  const unlockSecurityBoxNode = activeParcel && (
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
          className={`badge ${hasOrbPack ? 'teal' : ''}`}
          data-testid="orb-pack-status-badge"
          style={{ fontSize: 10 }}
        >
          {hasOrbPack
            ? `ORB: ${activeParcel.landmarkAnchor?.featureCount || 0} pts${orbSlotsLabel ? ` · ${orbSlotsLabel}` : ''}`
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

      {!hasOrbPack && (
        <div className="land-mgmt-orb-nopack-note" data-testid="orb-nopack-cta">
          <XeroIcon emoji="📱" size={11} /> No Mobile AR scan captured yet —
          open this land on mobile AR on-site to calibrate Visual Match
          (unlocks won&apos;t block until calibrated).
        </div>
      )}
    </div>
  );

  const coreSettingsFormNode = activeParcel && (
    <form onSubmit={handleSaveCurationAndSettings} className="card land-mgmt-section land-mgmt-details-card">
      <div className="land-mgmt-section-head">
        <div className="land-mgmt-heading">
          <strong>{isFullWorkspace ? 'Details & Permissions' : activeLandLabel}</strong>
          <InfoTip title="Land Name, Description & MCP">
            Set a public name and description for this parcel (type <code>:</code> like{' '}
            <code>:fire:</code> to insert emojis). Your name also creates a friendly
            share slug URL for mobile visitors.
          </InfoTip>
        </div>
        {!isFullWorkspace && (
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
        )}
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
              Allows accounts you add in Contributors to edit and refine artworks on this land.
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
              <strong>{activeLandLabel}</strong>. Mobile visitors can still view existing art in AR.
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

      <div className="land-mgmt-chat-policy-box" data-testid="land-chat-policy-box">
        <div className="land-name-field land-mgmt-chat-name-field">
          <span className="land-mgmt-heading">
            <label htmlFor="land-chat-name-input">Chat Name</label>
            <InfoTip title="Custom Chat Name">
              Optional custom name shown beneath your Land name in Chat. Leave blank to
              use the default (<strong>{resolveLandChatDisplayName(activeLandLabel, '')}</strong>).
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
            placeholder={resolveLandChatDisplayName(activeLandLabel, '')}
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
              Whitelist can chat.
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
          className={`land-mgmt-chat-agents-row ${chatAccessMode === 'off' ? 'is-disabled' : ''}`}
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

        {isFullWorkspace && chatAccessMode === 'whitelist' && (
          <div className="land-mgmt-inline-jump-row">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              onClick={() => setActiveTab('people')}
            >
              Manage Chat Whitelist ({activeParcel.chatWhitelist?.length || 0}) →
            </button>
          </div>
        )}
      </div>

      {!isFullWorkspace && unlockSecurityBoxNode}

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
          <span className="settings-inline-error" role="alert">
            ⚠️ {errorMsg}
          </span>
        )}
      </div>
    </form>
  );

  const whitelistNode = activeParcel &&
    (chatAccessMode !== 'off' ? (
      <div className="card land-mgmt-section" data-testid="land-chat-whitelist-section">
        <div className="land-mgmt-section-head">
          <div className="land-mgmt-heading">
            <XeroIcon emoji="💬" size={14} />
            <strong>Chat Whitelist ({activeParcel.chatWhitelist?.length || 0})</strong>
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
            onClick={() => handleAddWhitelistMember({ identifier: whitelistInput.trim() })}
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
              .filter((vis) => !activeParcel.chatWhitelist?.some((w) => w.userSub === vis.userId))
              .map((vis) => (
                <div key={vis.userId} className="land-mgmt-row">
                  <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
                <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
    ) : isFullWorkspace ? (
      <div className="card land-mgmt-section land-mgmt-muted-card">
        <div className="land-mgmt-heading">
          <XeroIcon emoji="🔇" size={14} />
          <strong>{chatTitle} is Off</strong>
        </div>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
          Enable {chatTitle} in Overview to manage a custom chat whitelist.
        </p>
        <div>
          <button
            type="button"
            className="btn btn-xs btn-outline"
            onClick={() => setActiveTab('overview')}
          >
            Go to Overview →
          </button>
        </div>
      </div>
    ) : null);

  const contribSubSet = new Set(
    (activeParcel?.contributors || []).map((c) => String(c?.contributorSub || ''))
  );
  const unaddedEligibleVisitors = (activeParcel?.eligibleVisitors || []).filter(
    (vis) => vis?.userId && !contribSubSet.has(String(vis.userId))
  );
  const cleanContribQuery = manualContribInput.trim().replace(/^@+/, '');

  function handleSubmitManualContributor() {
    const trimmed = manualContribInput.trim();
    if (!trimmed || busy !== '') return;
    const lowerClean = trimmed.replace(/^@+/, '').toLowerCase();
    const exactMatch = contribSearchResults.find(
      (acc) =>
        acc &&
        !acc.isLandOwner &&
        !acc.isAlreadyContributor &&
        !contribSubSet.has(String(acc.id)) &&
        String(acc.username || '').toLowerCase() === lowerClean
    );
    if (exactMatch) {
      handleAddContributor({ contributorUserId: exactMatch.id, username: exactMatch.username });
      return;
    }
    handleAddContributor({ identifier: trimmed });
  }

  const contributorsNode = activeParcel && (
    <div className="card land-mgmt-section" data-testid="land-contributors-section">
      <div className="land-mgmt-section-head">
        <div className="land-mgmt-heading">
          <XeroIcon emoji="🤝" size={14} />
          <strong>Artwork Contributors ({activeParcel.contributors?.length || 0})</strong>
          <InfoTip title="How Contributors Work">
            Search any public account by <strong>@username</strong> (or quick-add accounts
            that placed art or visited this land in person). Added contributors are{' '}
            <strong>notified automatically</strong>, appear on this land&apos;s contributor list,
            can join {chatTitle} when set to <strong>Contributors Only</strong>, and can edit
            artworks when <strong>Contributor Edits</strong> is checked above.
          </InfoTip>
        </div>
      </div>

      {/* Live public account username search + manual fallback */}
      <div className="land-contrib-search-wrap">
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="input"
            data-testid="contributor-search-input"
            value={manualContribInput}
            onFocus={() => setContribSearchOpen(true)}
            onChange={(e) => {
              setManualContribInput(e.target.value);
              setContribSearchOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSubmitManualContributor();
              } else if (e.key === 'Escape') {
                setContribSearchOpen(false);
              }
            }}
            placeholder={
              hideWalletInfo
                ? 'Search public @username…'
                : 'Search public @username, email, or 0x wallet…'
            }
            aria-label="Search public accounts by username to add contributor"
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="contributor-add-btn"
            disabled={busy !== '' || !manualContribInput.trim()}
            onClick={handleSubmitManualContributor}
          >
            {busy === 'contrib' ? 'Adding…' : 'Add'}
          </button>
        </div>

        {contribSearchOpen && cleanContribQuery.length >= 1 && (
          <div
            className="land-contrib-search-results"
            data-testid="contributor-search-results"
            role="listbox"
            aria-label="Matching public accounts"
          >
            {contribSearchBusy ? (
              <div className="land-contrib-search-status mono">
                Searching public accounts for @{cleanContribQuery}…
              </div>
            ) : contribSearchError ? (
              <div className="land-contrib-search-status is-err">{contribSearchError}</div>
            ) : contribSearchResults.length === 0 ? (
              <div className="land-contrib-search-status">
                No public accounts found matching <strong>@{cleanContribQuery}</strong>. Only
                public profiles appear in search.
              </div>
            ) : (
              contribSearchResults.map((acc) => {
                const alreadyAdded = Boolean(
                  acc.isAlreadyContributor || contribSubSet.has(String(acc.id))
                );
                return (
                  <div
                    key={acc.id}
                    className={`land-contrib-search-item${alreadyAdded || acc.isLandOwner ? ' is-disabled' : ''}`}
                    data-testid={`contributor-search-item-${acc.username || acc.id}`}
                    role="option"
                    aria-selected={alreadyAdded}
                  >
                    <div className="land-contrib-search-item-meta">
                      <UserHandleBadge
                        user={{
                          id: acc.id,
                          username: acc.username,
                          avatarImage: acc.avatarImage,
                          name: acc.name,
                          isAiPlaced: Boolean(acc.isAgent)
                        }}
                        isAiPlaced={Boolean(acc.isAgent)}
                        fallback="Artist"
                        size="xs"
                      />
                      {acc.isArtContributor && (
                        <span className="badge" style={{ fontSize: 9.5 }}>
                          🎨 Art
                        </span>
                      )}
                      {!acc.isArtContributor && acc.isIrlVisitor && (
                        <span className="badge" style={{ fontSize: 9.5 }}>
                          📍 IRL
                        </span>
                      )}
                    </div>
                    {acc.isLandOwner ? (
                      <span className="badge" style={{ fontSize: 10 }}>
                        Owner
                      </span>
                    ) : alreadyAdded ? (
                      <span className="badge teal" style={{ fontSize: 10 }}>
                        ✓ Added
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid={`contributor-search-add-${acc.username || acc.id}`}
                        disabled={busy !== ''}
                        onClick={() =>
                          handleAddContributor({
                            contributorUserId: acc.id,
                            username: acc.username
                          })
                        }
                      >
                        + Add
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Inline validation confirmation right inside Contributors card */}
      {contribFeedback?.text && (
        <div
          className={`land-contrib-feedback is-${contribFeedback.tone || 'info'}`}
          data-testid="land-contributor-feedback"
          role={contribFeedback.tone === 'error' ? 'alert' : 'status'}
        >
          <span>
            {contribFeedback.tone === 'success'
              ? '✅ '
              : contribFeedback.tone === 'error'
                ? '⚠️ '
                : 'ℹ️ '}
            {contribFeedback.text}
          </span>
          <button
            type="button"
            className="land-contrib-feedback-close"
            aria-label="Dismiss contributor status"
            onClick={() => setContribFeedback(null)}
          >
            ✕
          </button>
        </div>
      )}

      {/* Clearly visible list of everyone currently added to this Land */}
      {activeParcel.contributors?.length > 0 ? (
        <div
          className="land-contrib-added-list"
          data-testid="land-contributors-list"
          style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
        >
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            Added to this land ({activeParcel.contributors.length}):
          </div>
          {activeParcel.contributors.map((c) => {
            const recent = recentAddedContribs[c.contributorSub];
            const addedDate = c.createdAt
              ? new Date(c.createdAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric'
                })
              : '';
            return (
              <div
                key={c.contributorSub}
                className={`land-mgmt-row is-active${recent ? ' is-just-added' : ''}`}
                data-testid="land-contributor-row"
                data-contributor-sub={c.contributorSub}
              >
                <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <UserHandleBadge
                    user={{
                      id: c.contributorSub,
                      username: c.username,
                      avatarImage: c.avatarImage,
                      name: c.name,
                      isAiPlaced: Boolean(c.isAgent)
                    }}
                    isAiPlaced={Boolean(c.isAgent)}
                    fallback="Artist"
                    size="xs"
                  />
                  <span className="badge teal" style={{ fontSize: 9.5 }}>
                    ✓ Contributor
                  </span>
                  {recent?.notified && (
                    <span
                      className="badge gold"
                      data-testid="land-contributor-notified-badge"
                      style={{ fontSize: 9.5 }}
                    >
                      🔔 Notified
                    </span>
                  )}
                  {addedDate && (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                      {addedDate}
                    </span>
                  )}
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
                  data-testid="land-contributor-remove-btn"
                  disabled={busy !== ''}
                  onClick={() => handleRemoveContributor(c.contributorSub)}
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className="mono"
          data-testid="land-contributors-empty"
          style={{ fontSize: 11, color: 'var(--muted)' }}
        >
          No contributors added yet — search a public @username above to invite someone.
        </div>
      )}

      {/* Optional 1-click quick-add suggestions from accounts that already placed art or visited IRL */}
      {unaddedEligibleVisitors.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2 }}>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            Quick-add from art &amp; IRL visitors:
          </div>
          {unaddedEligibleVisitors.map((vis) => (
            <div key={vis.userId} className="land-mgmt-row">
              <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy !== ''}
                onClick={() => handleAddContributor({ contributorUserId: vis.userId })}
              >
                + Add
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const itemsNode = activeParcel && (
    <div className="card land-mgmt-section" data-testid="land-mgmt-items-section">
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
              {isMobile ? 'Upload your 3D model' : 'Uploads directly to IPFS'}{' '}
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
                      .map((sc) => buildPlacementItemFromSculpture(sc, activeVol))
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
        <div className="mono land-mgmt-empty-inline">
          No 3D items on this land yet.
        </div>
      ) : (
        <div className={isFullWorkspace ? 'land-mgmt-items-grid' : 'land-mgmt-items-stack'}>
          {(activeParcel.sculptures || []).map((sc) => {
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
                          showAgentName: Boolean(user?.showAgentNames),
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
          })}
        </div>
      )}
    </div>
  );

  const extrasPanelNode = activeParcel && (
    <div className="land-mgmt-extras-stack" data-testid="land-mgmt-more-panel">
      {isFullWorkspace &&
        renderDisclosureCard({
          extraKey: 'security',
          icon: '🔐',
          title: 'Unlock Security (Passkey & ORB)',
          subtitle: 'Hardware passkey lock & visual AR pose calibration',
          badges: (
            <span className="land-mgmt-extra-badges">
              <span className={`badge ${useAutoOrb ? 'teal' : 'gold'}`} style={{ fontSize: 10 }}>
                {useAutoOrb ? `Auto (${envTierLabel})` : 'Custom'}
              </span>
              {requirePasskeyUnlock && (
                <span className="badge teal" style={{ fontSize: 10 }}>
                  Passkey
                </span>
              )}
            </span>
          ),
          children: (
            <form onSubmit={handleSaveCurationAndSettings} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {unlockSecurityBoxNode}
              <div className="land-mgmt-save-row">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busy !== ''}
                >
                  {busy === 'save' ? 'Saving…' : '✅ Save Security Settings'}
                </button>
              </div>
            </form>
          )
        })}

      {renderDisclosureCard({
        extraKey: 'primitives',
        icon: '⚡',
        title: 'Triggers, Surface Links & Keys',
        subtitle: 'Proximity triggers, links, physical keys & viewport transport',
        children: (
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
        )
      })}

      {renderDisclosureCard({
        extraKey: 'dao',
        icon: '🏛️',
        title: 'Governance & Land DAO',
        subtitle: 'Public editing policy, proposals & multi-member DAO settings',
        children: (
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
        )
      })}

      {renderDisclosureCard({
        extraKey: 'sharePreview',
        icon: '🖼️',
        title: 'Social Share Preview',
        subtitle: 'Hidden by default — customize the X / social card image or switch to logo mode',
        children: (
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
        )
      })}

      {!hideWalletInfo &&
        renderDisclosureCard({
          extraKey: 'deed',
          icon: '📜',
          title: 'Land Deed NFT & Transfer',
          subtitle: 'Ownership deed status, marketplace listing & transfer controls',
          children: (
            <LandDeedPanel
              parcel={activeParcel}
              onDeedChanged={async () => {
                await loadWorkspace();
                onWorkspaceChanged?.();
              }}
              onNotice={setNotice}
              onError={setErrorMsg}
            />
          )
        })}

      {renderDisclosureCard({
        extraKey: 'erase',
        icon: '🗑️',
        title: 'Erase Land',
        subtitle: 'Remove active sculptures, curations & contributor access from public feeds',
        danger: true,
        children: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="land-mgmt-heading">
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                Type <strong>{activeLandLabel}</strong> or <code>ERASE</code> to confirm.
              </span>
              <InfoTip title="Erase Land">
                Removes your active sculptures, custom 3D models, curations, and contributor
                access on <strong>{activeLandLabel}</strong> from public feeds. Type the land
                name or ERASE below to confirm.
              </InfoTip>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                value={eraseConfirmInput}
                onChange={(e) => setEraseConfirmInput(e.target.value)}
                placeholder={`Type "${activeLandLabel}" to confirm`}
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
        )
      })}
    </div>
  );

  const sidebarNode = isFullWorkspace && !singleLandOnly && workspaceView === 'split' && sidebarOpen && (
    <aside className="land-mgmt-sidebar" data-testid="land-mgmt-sidebar" aria-label="Your lands">
      <div className="land-mgmt-sidebar-top">{renderFilterControls({ layout: 'sidebar' })}</div>
      <div
        className="land-mgmt-sidebar-list"
        data-testid="land-mgmt-sidebar-list"
        role="tablist"
        aria-orientation="vertical"
        aria-label="Your owned lands"
      >
        {filteredParcels.length === 0 ? (
          <div className="land-mgmt-sidebar-empty">
            <div>No lands match your current filter.</div>
            <button type="button" className="btn btn-xs btn-outline" onClick={resetLandFilters}>
              Reset filters
            </button>
          </div>
        ) : (
          filteredParcels.map((p) => {
            const isActive = activeParcel?.parcelId === p.parcelId;
            const landLabel = resolveLandDisplayName(p, { defaultName: 'Land' });
            const artCount = getParcelArtCount(p);
            const rowPending = getParcelPendingCount(p, pendingCountByParcelKey);
            const status = getLandShortStatus(p, rowPending);
            const thumb = getParcelPreviewThumb(p);
            return (
              <div
                key={p.parcelId}
                className={`land-mgmt-sidebar-item ${isActive ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-testid="land-mgmt-sidebar-row"
                  data-parcel-id={p.parcelId}
                  className={`land-mgmt-sidebar-row ${isActive ? 'is-active' : ''}`}
                  onClick={() => handleSelectLandFromList(p)}
                >
                  <span className={`land-mgmt-row-thumb ${thumb ? 'has-img' : ''}`} aria-hidden="true">
                    {thumb ? (
                      <img src={thumb} alt="" loading="lazy" />
                    ) : (
                      <XeroIcon emoji={status.emoji === '❄️' ? '❄️' : '🗺️'} size={17} />
                    )}
                  </span>
                  <span className="land-mgmt-row-copy">
                    <span className="land-mgmt-row-title">{landLabel}</span>
                    <span className="land-mgmt-row-sub mono">
                      <span>{artCount} art</span>
                      <span className={`land-mgmt-mini-status is-${status.tone}`}>
                        {status.emoji} {status.label}
                      </span>
                    </span>
                  </span>
                </button>
                {onFocusParcel && (
                  <button
                    type="button"
                    className="land-mgmt-row-jump-btn"
                    aria-label={`Locate ${landLabel} on map`}
                    title={`Open ${landLabel} on map`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose?.();
                      onFocusParcel(p, p.volume);
                    }}
                  >
                    ↗
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );

  const portfolioGridNode = isFullWorkspace && !singleLandOnly && workspaceView === 'grid' && (
    <div className="land-mgmt-portfolio-wrap" data-testid="land-mgmt-portfolio-grid">
      <div className="land-mgmt-portfolio-toolbar">{renderFilterControls({ layout: 'grid' })}</div>
      {filteredParcels.length === 0 ? (
        <div className="land-mgmt-sidebar-empty" style={{ padding: 48 }}>
          <div>No lands match your current filter.</div>
          <button type="button" className="btn btn-sm btn-outline" onClick={resetLandFilters}>
            Reset filters
          </button>
        </div>
      ) : (
        <div className="land-mgmt-portfolio-cards">
          {filteredParcels.map((p) => {
            const isActive = activeParcel?.parcelId === p.parcelId;
            const landLabel = resolveLandDisplayName(p, { defaultName: 'Land' });
            const artCount = getParcelArtCount(p);
            const rowPending = getParcelPendingCount(p, pendingCountByParcelKey);
            const status = getLandShortStatus(p, rowPending);
            const thumb = getParcelPreviewThumb(p);
            const desc = String(p.description || p.curationNote || '').trim();
            return (
              <article
                key={p.parcelId}
                data-testid="land-mgmt-grid-card"
                data-parcel-id={p.parcelId}
                className={`card land-mgmt-grid-card ${isActive ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  className="land-mgmt-grid-card-media"
                  onClick={() => {
                    setActiveTab('overview');
                    handleSelectLandFromList(p, { switchToSplit: true });
                  }}
                >
                  {thumb ? (
                    <img src={thumb} alt={landLabel} loading="lazy" />
                  ) : (
                    <span className="land-mgmt-grid-card-placeholder">
                      <XeroIcon emoji={status.emoji === '❄️' ? '❄️' : '🗺️'} size={28} />
                      <span className="mono">{p.parcelId}</span>
                    </span>
                  )}
                  <span className={`land-mgmt-grid-status is-${status.tone} mono`}>
                    {status.emoji} {status.label}
                  </span>
                </button>
                <div className="land-mgmt-grid-card-body">
                  <div className="land-mgmt-grid-card-head">
                    <strong className="land-mgmt-grid-card-title">{landLabel}</strong>
                    <span className="badge mono" style={{ fontSize: 10 }}>
                      {artCount} art
                    </span>
                  </div>
                  <div className="mono land-mgmt-grid-card-id">{p.parcelId}</div>
                  {desc && <p className="land-mgmt-grid-card-desc">{desc}</p>}
                  <div className="land-mgmt-grid-card-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setActiveTab('overview');
                        handleSelectLandFromList(p, { switchToSplit: true });
                      }}
                    >
                      ⚙️ Manage
                    </button>
                    {onFocusParcel && (
                      <button
                        type="button"
                        className="btn btn-xs btn-outline"
                        onClick={() => {
                          onClose?.();
                          onFocusParcel(p, p.volume);
                        }}
                      >
                        📍 Map
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs"
                      aria-label={`Share ${landLabel}`}
                      title={`Share ${landLabel}`}
                      onClick={() => handleOpenParcelShare(p, landLabel)}
                    >
                      <ShareIcon size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className={`modal-backdrop ${isFullWorkspace ? 'land-mgmt-backdrop-desktop' : ''}`} onClick={onClose}>
      <div
        className={`modal-card wide land-mgmt-modal ${
          isFullWorkspace ? 'is-desktop-workspace' : ''
        } ${isFullWorkspace && isWindowExpanded ? 'is-full-view' : ''}`.trim()}
        data-testid="land-management-modal"
        data-single-land={singleLandOnly ? 'true' : 'false'}
        data-hide-wallet={hideWalletInfo ? 'true' : 'false'}
        data-workspace-mode={isFullWorkspace ? 'desktop-full' : 'stacked'}
        data-workspace-view={workspaceView}
        data-window-expanded={isWindowExpanded ? 'true' : 'false'}
        role="dialog"
        aria-modal="true"
        aria-label={singleLandOnly ? 'Manage Land and Permissions' : 'Land Management'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header land-mgmt-modal-header">
          <DesktopWindowControls
            viewLabel={singleLandOnly ? 'Manage Land' : 'Land Management'}
          />
          {isFullWorkspace && !singleLandOnly && workspaceView === 'split' && orderedParcels.length > 0 && (
            <button
              type="button"
              className={`btn desktop-win-btn land-mgmt-sidebar-toggle ${sidebarOpen ? 'is-active' : ''}`}
              data-testid="land-mgmt-sidebar-toggle-btn"
              aria-pressed={sidebarOpen}
              aria-label={sidebarOpen ? 'Hide lands list sidebar' : 'Show lands list sidebar'}
              title={sidebarOpen ? 'Hide lands sidebar' : 'Show lands sidebar'}
              onClick={() => setSidebarOpen((open) => !open)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.5" />
                <path d="M6.2 2.8V13.2" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
          )}
          <h2
            className="modal-title land-mgmt-modal-title"
            data-testid="land-mgmt-modal-title"
          >
            <span className="land-mgmt-title-heading">
              <XeroIcon
                emoji={singleLandOnly ? '⚙️' : '🗺️'}
                size={isMobile ? 17 : 20}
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
                    : 'Full-screen hub for your owned lands: search, filter, and switch between lands in the sidebar or All Lands grid, update names and permissions, manage 3D items and people, and expand optional panels under More when needed.'}
                </InfoTip>
              </span>
            </span>
          </h2>
          {isFullWorkspace && !singleLandOnly && portfolioSummary.total > 0 && (
            <div className="land-mgmt-header-stats">
              <span className="land-mgmt-stat-chip mono">
                {portfolioSummary.total} {portfolioSummary.total === 1 ? 'land' : 'lands'} · {portfolioSummary.totalArt} art
              </span>
              {portfolioSummary.pendingItems > 0 && (
                <button
                  type="button"
                  className="land-mgmt-stat-chip is-pending mono"
                  data-testid="land-mgmt-header-pending-btn"
                  onClick={() => {
                    setLandFilter('pending');
                    setLandSort('pending_desc');
                    setSidebarOpen(true);
                    const firstPending = orderedParcels.find(
                      (p) => getParcelPendingCount(p, pendingCountByParcelKey) > 0
                    );
                    if (firstPending) {
                      selectParcel(firstPending);
                    }
                  }}
                >
                  ⏳ {portfolioSummary.pendingItems} pending
                </button>
              )}
            </div>
          )}
          <div className="modal-header-actions">
            {isFullWorkspace && !singleLandOnly && orderedParcels.length > 0 && (
              <div className="land-mgmt-view-switch" role="group" aria-label="Workspace layout">
                <button
                  type="button"
                  data-testid="land-mgmt-mode-split-btn"
                  aria-pressed={workspaceView === 'split'}
                  className={`land-mgmt-view-switch-btn ${workspaceView === 'split' ? 'is-active' : ''}`}
                  onClick={() => setWorkspaceView('split')}
                >
                  Split
                </button>
                <button
                  type="button"
                  data-testid="land-mgmt-mode-grid-btn"
                  aria-pressed={workspaceView === 'grid'}
                  className={`land-mgmt-view-switch-btn ${workspaceView === 'grid' ? 'is-active' : ''}`}
                  onClick={() => setWorkspaceView('grid')}
                >
                  All Lands
                </button>
              </div>
            )}
            <GlobalNotificationBell compact testId="land-mgmt-notif-bell-btn" />
            {activeParcel && (
              <button
                type="button"
                className={`btn ${shareLinkCopied ? 'is-copy-confirmed' : ''}`}
                data-testid="land-mgmt-header-copy-link-btn"
                aria-label={`Copy share link for ${activeLandLabel}`}
                title={`Share ${activeLandLabel}`}
                onClick={() => handleOpenParcelShare(activeParcel, customName || activeParcel.customName || '')}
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
          <div className="land-mgmt-state-box" data-testid="land-mgmt-loading-container">
            <LandViewLoadingStage
              variant="hero"
              context="your-lands"
              title="Loading your lands"
              spraySize={64}
              testId="land-mgmt-loading-stage"
              loaderTestId="land-mgmt-loading-spray-loader"
              ariaLabel="Loading your lands"
            />
          </div>
        ) : !workspace?.parcels?.length ? (
          <div className="land-mgmt-state-box">
            <div className="card" style={{ padding: 20, maxWidth: 420 }}>
              No minted land parcels yet. Draw and mint a 3D plot on the map to manage it here.
            </div>
          </div>
        ) : isFullWorkspace ? (
          <div className="land-mgmt-workspace-body">
            {workspaceView === 'grid' && !singleLandOnly ? (
              portfolioGridNode
            ) : (
              <div className={`land-mgmt-split-shell ${sidebarOpen && !singleLandOnly ? 'has-sidebar' : 'no-sidebar'}`}>
                {sidebarNode}
                <main className="land-mgmt-detail-pane" data-testid="land-mgmt-detail-pane">
                  {activeParcel && (
                    <>
                      <div className="land-mgmt-hero-bar">
                        <div className="land-mgmt-hero-identity">
                          <div className="land-mgmt-hero-title-row">
                            <h3 className="land-mgmt-hero-title">{activeLandLabel}</h3>
                            {activeStatus && (
                              <span className={`land-mgmt-mini-status is-${activeStatus.tone} mono`}>
                                {activeStatus.emoji} {activeStatus.label}
                              </span>
                            )}
                          </div>
                          <div className="land-mgmt-hero-meta mono">
                            <span>{activeParcel.parcelId}</span>
                            <span>·</span>
                            <span>{activeArtCount} {activeArtCount === 1 ? 'artwork' : 'artworks'}</span>
                            {activePendingCount > 0 && (
                              <>
                                <span>·</span>
                                <button
                                  type="button"
                                  className="land-mgmt-hero-pending-link mono"
                                  onClick={() => handleOpenPendingInbox()}
                                >
                                  Review {activePendingCount} pending
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="land-mgmt-hero-actions">
                          {!singleLandOnly && stepList.length > 1 && stepIdx >= 0 && (
                            <div className="land-mgmt-selector-nav">
                              <button
                                type="button"
                                className="btn btn-xs"
                                aria-label="Previous land"
                                onClick={() => {
                                  const prevIdx = (stepIdx - 1 + stepList.length) % stepList.length;
                                  handleSelectLandFromList(stepList[prevIdx]);
                                }}
                              >
                                ‹
                              </button>
                              <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {stepIdx + 1}/{stepList.length}
                              </span>
                              <button
                                type="button"
                                className="btn btn-xs"
                                aria-label="Next land"
                                onClick={() => {
                                  const nextIdx = (stepIdx + 1) % stepList.length;
                                  handleSelectLandFromList(stepList[nextIdx]);
                                }}
                              >
                                ›
                              </button>
                            </div>
                          )}
                          {onFocusParcel && (
                            <button
                              type="button"
                              className="btn btn-xs btn-outline"
                              onClick={() => {
                                onClose?.();
                                onFocusParcel(activeParcel, activeParcel.volume);
                              }}
                            >
                              📍 Map
                            </button>
                          )}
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
                            disabled={busy !== ''}
                            onClick={handleCopyMcpPrompt}
                            title="Copy MCP owner agent prompt for this land"
                          >
                            <XeroIcon emoji="📋" size={12} />{' '}
                            {promptCopied ? 'Copied!' : 'MCP'}
                          </button>
                        </div>
                      </div>

                      <div className="land-mgmt-section-tabs" data-testid="land-mgmt-section-tabs" role="tablist" aria-label="Land management sections">
                        {[
                          { id: 'overview', emoji: '⚙️', label: 'Overview' },
                          { id: 'items', emoji: '🗿', label: '3D Items', count: activeArtCount },
                          { id: 'people', emoji: '👥', label: 'People', count: activePeopleCount },
                          { id: 'more', emoji: '🧩', label: 'More' }
                        ].map((tab) => {
                          const isTabActive = activeTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              role="tab"
                              aria-selected={isTabActive}
                              data-testid={`land-mgmt-tab-${tab.id}`}
                              className={`land-mgmt-section-tab ${isTabActive ? 'is-active' : ''}`}
                              onClick={() => setActiveTab(tab.id)}
                            >
                              <XeroIcon emoji={tab.emoji} size={13} />
                              <span>{tab.label}</span>
                              {typeof tab.count === 'number' && (
                                <span className="land-mgmt-tab-count mono">{tab.count}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <div className="land-mgmt-detail-scroll">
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

                        {activeTab === 'overview' && (
                          <div className="land-mgmt-overview-grid">
                            <div className="land-mgmt-overview-preview-col">
                              {previewNode}
                              {activeParcel?.parcelId && (
                                <LandInsightsCard
                                  parcelId={activeParcel.parcelId}
                                  compact
                                  fallbackViews={{
                                    pageViews: activeParcel.pageViews || 0,
                                    inPersonViews: activeParcel.inPersonViews || 0
                                  }}
                                />
                              )}
                            </div>
                            <div className="land-mgmt-overview-form-col">{coreSettingsFormNode}</div>
                          </div>
                        )}
                        {activeTab === 'items' && itemsNode}
                        {activeTab === 'people' && (
                          <div className="land-mgmt-people-grid">
                            {whitelistNode}
                            {contributorsNode}
                          </div>
                        )}
                        {activeTab === 'more' && extrasPanelNode}
                      </div>
                    </>
                  )}
                </main>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                    {orderedParcels.length >= 4 ? (
                      <div className="land-mgmt-lands-panel-filters">
                        {renderFilterControls({ layout: 'dropdown' })}
                      </div>
                    ) : (
                      <div className="land-mgmt-lands-panel-head">
                        <span className="mono">
                          Select a land to preview ({orderedParcels.length} owned · A–Z)
                        </span>
                      </div>
                    )}
                    <div className="land-mgmt-lands-scroll">
                      {(orderedParcels.length >= 4 ? filteredParcels : orderedParcels).map((p, idx) => {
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
                              <span>{getParcelArtCount(p)} art</span>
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
                {previewNode}
                {activeParcel.parcelId && (
                  <LandInsightsCard
                    parcelId={activeParcel.parcelId}
                    compact
                    fallbackViews={{
                      pageViews: activeParcel.pageViews || 0,
                      inPersonViews: activeParcel.inPersonViews || 0
                    }}
                  />
                )}
                {coreSettingsFormNode}
                {whitelistNode}
                {contributorsNode}
                {itemsNode}
                {extrasPanelNode}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
