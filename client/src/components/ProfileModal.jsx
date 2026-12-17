import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import { buildWhatsNewUrl } from '../../../shared/featureCatalog.mjs';
import { markWhatsNewReleaseSeen } from '../utils/whatsNewSeen.js';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import {
  BIO_MAX_LEN,
  PROFILE_HEADER_PRESETS,
  buildPublicProfileUrl,
  computeProfileFeatureScore,
  findHeaderPreset,
  formatUserNumber,
  normalizeUsername,
  validateBio,
  validateProfileImage,
  validateUsername
} from '../../../shared/profileRules.mjs';
import {
  api,
  isDatabaseBusyTechnicalMessage,
  isTemporaryRetryableError,
  resolveApiUrl,
  sanitizeApiErrorMessage
} from '../utils/api.js';
import { getSculptureChainLinks } from '../utils/chainLinks.js';
import { buildSculptureShareUrl, copyToClipboard } from '../utils/clipboard.js';
import { openShareHub } from '../utils/shareHistory.js';
import {
  emitStarredLandsUpdated,
  subscribeStarredLandsUpdated
} from '../utils/starredLands.js';
import ShareIcon from './ShareIcon.jsx';
import {
  formatLandDimensions,
  formatLandExpiration,
  formatSculptureAssetMeta,
  formatShortDate
} from '../utils/landMapHelpers.js';
import {
  prepareProfileImageFile,
  prepareProfileImageFromUrl
} from '../utils/profileImageHelper.js';
import {
  formatArea,
  formatShortLength,
  formatVolume,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { isTelemetryOptedOut, setTelemetryOptedOut } from '../utils/clientTelemetry.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  clearLastViewedItems,
  clearUserActionHistory,
  loadLastViewedItems,
  loadUserActionHistory,
  recordUserAction,
  subscribeUserHistory
} from '../utils/userHistory.js';
import ArTrackingSettings from './ArTrackingSettings.jsx';
import BrandLogo from './BrandLogo.jsx';
import { EmojiTextarea } from './EmojiField.jsx';
import EthAddressBadge from './EthAddressBadge.jsx';
import InfoTip from './InfoTip.jsx';
import { useScrollEdgeFade } from './ScrollEdgeFade.jsx';
import MeasurementUnitSetting from './MeasurementUnitSetting.jsx';
import { GlobalNotificationBell, useNotificationCenter } from './NotificationCenter.jsx';
import PairWorkbench3D from './PairWorkbench3D.jsx';
import ProfileMediaLightbox from './ProfileMediaLightbox.jsx';
import ProfileObjectAngleEditor from './ProfileObjectAngleEditor.jsx';
import { enqueueSculptureThumbnailBackfill } from '../utils/thumbnailBackfillQueue.js';
import SculptureThumbnail from './SculptureThumbnail.jsx';
import SnapshotLightboxModal from './SnapshotLightboxModal.jsx';
import SnapshotScrubBar from './SnapshotScrubBar.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';

function formatMonthYear(iso) {
  if (!iso) return '';
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

const PROFILE_AUTO_REFRESH_DELAYS_MS = [2000, 3000, 4500, 6000];

function buildLocalOwnerFallbackData(curUser, origin = '', pathname = '/') {
  if (!curUser?.id) return null;
  const username = String(curUser.username || '').trim();
  const userNumber = Number(curUser.userNumber || curUser.user_number || 0) || 1;
  const isProfilePublic = curUser.profilePublic !== false;
  const avatarImage = String(curUser.avatarImage || curUser.picture || '');
  const headerImage = String(curUser.headerImage || '');
  return {
    isPrivate: false,
    partialProfileRefresh: true,
    user: curUser,
    profile: {
      id: String(curUser.id),
      userNumber,
      userNumberLabel: formatUserNumber(userNumber),
      username,
      displayName: username ? `@${username}` : `Creator ${formatUserNumber(userNumber)}`,
      bio: String(curUser.bio || ''),
      picture: avatarImage,
      avatarImage,
      headerImage,
      walletAddress: String(curUser.customPayoutAddress || curUser.walletAddress || ''),
      accountType: String(curUser.id).startsWith('agent:') ? 'agent' : 'human',
      joinedAt: String(curUser.createdAt || ''),
      profilePublic: isProfilePublic,
      showAgentNames: Boolean(curUser.showAgentNames),
      showActivitiesMenu: Boolean(curUser.showActivitiesMenu),
      showGovernanceMenu: Boolean(curUser.showGovernanceMenu),
      ...(curUser.email ? { email: String(curUser.email) } : {}),
      isPrivate: false,
      profileUrl:
        username && isProfilePublic
          ? buildPublicProfileUrl({ origin, pathname, username })
          : ''
    },
    stats: {
      landCount: 0,
      contributedLandCount: 0,
      starredLandCount: 0,
      sculptureCount: 0,
      activeListingCount: 0,
      questCount: 0,
      landsVisitedIrl: 0,
      actionCount: 0,
      snapshotCount: 0,
      totalBlocks: 0,
      awakenedLands: 0,
      totalXp: 0
    },
    triedFeatureIds: [],
    lands: [],
    contributedLands: [],
    starredLands: [],
    sculptures: [],
    listings: [],
    quests: [],
    actions: [],
    snapshots: [],
    snapshotStatus: null
  };
}

function mergeProfileRefreshPayload(prev, next) {
  if (!next) return prev;
  if (
    !next.partialProfileRefresh ||
    !prev?.profile?.id ||
    String(prev.profile.id) !== String(next?.profile?.id || '')
  ) {
    return next;
  }
  const hasPrevRichData =
    (prev.lands?.length || 0) > 0 ||
    (prev.sculptures?.length || 0) > 0 ||
    (prev.actions?.length || 0) > 0 ||
    (prev.snapshots?.length || 0) > 0 ||
    Number(prev.stats?.landCount || 0) > 0 ||
    Number(prev.stats?.sculptureCount || 0) > 0;
  if (!hasPrevRichData) return next;
  return {
    ...prev,
    ...next,
    profile: { ...(prev.profile || {}), ...(next.profile || {}) },
    lands: (next.lands?.length || 0) > 0 ? next.lands : prev.lands || [],
    contributedLands:
      (next.contributedLands?.length || 0) > 0
        ? next.contributedLands
        : prev.contributedLands || [],
    starredLands:
      (next.starredLands?.length || 0) > 0 ? next.starredLands : prev.starredLands || [],
    sculptures: (next.sculptures?.length || 0) > 0 ? next.sculptures : prev.sculptures || [],
    listings: (next.listings?.length || 0) > 0 ? next.listings : prev.listings || [],
    quests: (next.quests?.length || 0) > 0 ? next.quests : prev.quests || [],
    actions: (next.actions?.length || 0) > 0 ? next.actions : prev.actions || [],
    snapshots: (next.snapshots?.length || 0) > 0 ? next.snapshots : prev.snapshots || [],
    snapshotStatus: next.snapshotStatus || prev.snapshotStatus || null,
    triedFeatureIds:
      (next.triedFeatureIds?.length || 0) > 0
        ? next.triedFeatureIds
        : prev.triedFeatureIds || [],
    stats: prev.stats || next.stats
  };
}

export default function ProfileModal({
  handle = '',
  user = null,
  config = null,
  initialEditing = false,
  initialSection = '',
  onUserUpdate = null,
  onSelectSculpture = null,
  onOpenLand = null,
  onOpenMintGuide = null,
  onOpenPairing = null,
  onOpenWalletSettings = null,
  onLogout = null,
  onShowHint = null,
  webxrSupported = null,
  webxrActive = false,
  onEnableWebxr = null,
  onDisableWebxr = null,
  initialSnapshotId = '',
  viewerSnapshotEligible = null,
  onClose,
  fetchProfileFn = null,
  checkUsernameFn = null,
  saveProfileFn = null,
  reorderSnapshotsFn = null,
  deleteSnapshotFn = null,
  starLandFn = null,
  updateStarredLandFn = null,
  unstarLandFn = null
}) {
  const targetHandle = handle || user?.username || user?.id || '';
  const isOwnTarget = Boolean(
    user?.id &&
      (!handle ||
        String(handle) === String(user.id) ||
        String(handle).replace(/^@+/, '').toLowerCase() ===
          String(user.username || '').toLowerCase())
  );
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeTab, setActiveTab] = useState('lands'); // 'lands' | 'starred' | 'sculptures' | 'last-viewed' | 'actions'
  const [starredAddOpen, setStarredAddOpen] = useState(false);
  const [starredQuery, setStarredQuery] = useState('');
  const [starredNoteDraft, setStarredNoteDraft] = useState('');
  const [starredFilter, setStarredFilter] = useState('');
  const [starredSearchResults, setStarredSearchResults] = useState([]);
  const [starredSearchBusy, setStarredSearchBusy] = useState(false);
  const [starredBusyId, setStarredBusyId] = useState('');
  const [starredError, setStarredError] = useState('');
  const [editingStarParcelId, setEditingStarParcelId] = useState('');
  const [editingStarNote, setEditingStarNote] = useState('');
  const [editing, setEditing] = useState(Boolean(initialEditing));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);

  const [usernameInput, setUsernameInput] = useState(() =>
    isOwnTarget ? String(user?.username || '') : ''
  );
  const [bioInput, setBioInput] = useState(() => (isOwnTarget ? String(user?.bio || '') : ''));
  const [avatarInput, setAvatarInput] = useState(() =>
    isOwnTarget ? String(user?.avatarImage || '') : ''
  );
  const [headerInput, setHeaderInput] = useState(() =>
    isOwnTarget ? String(user?.headerImage || '') : ''
  );
  const [usernameDirty, setUsernameDirty] = useState(false);
  const [bioDirty, setBioDirty] = useState(false);
  const [avatarDirty, setAvatarDirty] = useState(false);
  const [headerDirty, setHeaderDirty] = useState(false);
  const [mediaBusy, setMediaBusy] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [avatarMediaTab, setAvatarMediaTab] = useState('upload'); // 'upload' | 'objects' | 'snapshots'
  const [headerMediaTab, setHeaderMediaTab] = useState('upload'); // 'upload' | 'objects' | 'snapshots'
  const [active3dEditor, setActive3dEditor] = useState(null); // { kind: 'avatar' | 'header', sculpture } | null
  const [fetchedOwnerSnapshots, setFetchedOwnerSnapshots] = useState([]);
  const [availability, setAvailability] = useState({
    state: 'idle',
    username: '',
    message: '',
    suggestions: []
  });
  const [saving, setSaving] = useState(false);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [agentNamePrefBusy, setAgentNamePrefBusy] = useState(false);
  const [menuPrefBusyKey, setMenuPrefBusyKey] = useState('');
  const [telemetryEnabled, setTelemetryEnabled] = useState(() => !isTelemetryOptedOut());

  useEffect(() => {
    const syncPref = () => setTelemetryEnabled(!isTelemetryOptedOut());
    const syncProfileSettings = (ev) => {
      const detail = ev?.detail || {};
      const patch = {};
      if (typeof detail.showAgentNames === 'boolean') {
        patch.showAgentNames = detail.showAgentNames;
      }
      if (typeof detail.showActivitiesMenu === 'boolean') {
        patch.showActivitiesMenu = detail.showActivitiesMenu;
      }
      if (typeof detail.showGovernanceMenu === 'boolean') {
        patch.showGovernanceMenu = detail.showGovernanceMenu;
      }
      if (Object.keys(patch).length > 0) {
        setData((prev) =>
          prev?.profile
            ? {
                ...prev,
                profile: {
                  ...prev.profile,
                  ...patch
                }
              }
            : prev
        );
      }
    };
    window.addEventListener('sprayland-telemetry-pref', syncPref);
    window.addEventListener('graffiland:profile-settings-updated', syncProfileSettings);
    return () => {
      window.removeEventListener('sprayland-telemetry-pref', syncPref);
      window.removeEventListener('graffiland:profile-settings-updated', syncProfileSettings);
    };
  }, []);

  const handleToggleTelemetry = () => {
    const nextEnabled = !telemetryEnabled;
    setTelemetryOptedOut(!nextEnabled);
    setTelemetryEnabled(nextEnabled);
    notifySettingsSaved(
      nextEnabled
        ? 'Diagnostic telemetry ON — anonymous sensor metrics help improve AR accuracy.'
        : 'Diagnostic telemetry OFF — no diagnostic events will be sent from this browser.'
    );
  };
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [expandedMedia, setExpandedMedia] = useState(null);
  const [hydratedPickerSculptures, setHydratedPickerSculptures] = useState({});
  const [avatarObjectQuery, setAvatarObjectQuery] = useState('');
  const [headerObjectQuery, setHeaderObjectQuery] = useState('');

  const handleHydratedPickerSculpture = useCallback((full) => {
    if (!full?.id) return;
    setHydratedPickerSculptures((prev) => {
      if (prev[full.id] === full) return prev;
      return { ...prev, [full.id]: full };
    });
  }, []);

  const avatarFileInputRef = useRef(null);
  const profileBodyScroll = useScrollEdgeFade([targetHandle, loading, activeTab, editing, settingsOpen]);
  const headerFileInputRef = useRef(null);
  const tabsRef = useRef(null);
  const mintCardRef = useRef(null);
  const scrolledInitialSectionRef = useRef('');
  const [limitsHighlight, setLimitsHighlight] = useState(false);

  const jumpToProfileTab = useCallback((tabKey) => {
    setActiveTab(tabKey);
    const el = tabsRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch {
        el.scrollIntoView();
      }
    }
  }, []);

  const profile = data?.profile || null;
  const stats = useMemo(
    () =>
      data?.stats || {
        landCount: 0,
        sculptureCount: 0,
        activeListingCount: 0,
        questCount: 0,
        landsVisitedIrl: 0,
        actionCount: 0,
        totalBlocks: 0,
        awakenedLands: 0,
        totalXp: 0
      },
    [data?.stats]
  );
  const lands = useMemo(() => data?.lands || [], [data?.lands]);
  const contributedLands = useMemo(
    () => (Array.isArray(data?.contributedLands) ? data.contributedLands : []),
    [data?.contributedLands]
  );
  const starredLands = useMemo(
    () => (Array.isArray(data?.starredLands) ? data.starredLands : []),
    [data?.starredLands]
  );
  const starredParcelIdSet = useMemo(
    () => new Set(starredLands.map((l) => String(l?.parcelId || '').toUpperCase())),
    [starredLands]
  );
  const sculptures = useMemo(() => data?.sculptures || [], [data?.sculptures]);
  const listings = useMemo(() => data?.listings || [], [data?.listings]);
  const actions = useMemo(() => data?.actions || [], [data?.actions]);
  const snapshots = useMemo(() => (Array.isArray(data?.snapshots) ? data.snapshots : []), [data?.snapshots]);
  const editableSnapshots = useMemo(() => {
    const merged = [];
    const seen = new Set();
    for (const s of [...snapshots, ...fetchedOwnerSnapshots]) {
      if (!s || (!s.imageUrl && !s.thumbUrl)) continue;
      const key = String(s.id || s.imageUrl || s.thumbUrl);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(s);
    }
    return merged;
  }, [snapshots, fetchedOwnerSnapshots]);
  const snapshotStatus = data?.snapshotStatus || null;
  const [activeSnapshotId, setActiveSnapshotId] = useState(initialSnapshotId || '');

  useEffect(() => {
    if (initialSnapshotId) setActiveSnapshotId(initialSnapshotId);
  }, [initialSnapshotId]);

  const activeSnapshot = useMemo(
    () => (activeSnapshotId ? snapshots.find((s) => s?.id === activeSnapshotId) || null : null),
    [activeSnapshotId, snapshots]
  );

  const isOwner = Boolean(user?.id && profile?.id && String(user.id) === String(profile.id));

  const applyStarredListUpdate = useCallback((nextItems, meta = {}) => {
    const clean = Array.isArray(nextItems) ? nextItems : [];
    setData((prev) =>
      prev
        ? {
            ...prev,
            starredLands: clean,
            stats: { ...(prev.stats || {}), starredLandCount: clean.length }
          }
        : prev
    );
    emitStarredLandsUpdated({ items: clean, ...meta });
  }, []);

  useEffect(() => {
    if (!isOwner) return undefined;
    return subscribeStarredLandsUpdated((detail) => {
      if (Array.isArray(detail?.items)) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                starredLands: detail.items,
                stats: { ...(prev.stats || {}), starredLandCount: detail.items.length }
              }
            : prev
        );
      }
    });
  }, [isOwner]);

  useEffect(() => {
    if (!isOwner || !starredAddOpen) {
      setStarredSearchResults([]);
      setStarredSearchBusy(false);
      return undefined;
    }
    const q = starredQuery.trim();
    if (q.length < 2 || typeof api.searchLocations !== 'function') {
      setStarredSearchResults([]);
      setStarredSearchBusy(false);
      return undefined;
    }
    let cancelled = false;
    setStarredSearchBusy(true);
    const timer = window.setTimeout(() => {
      api
        .searchLocations(q, null, 8)
        .then((res) => {
          if (cancelled) return;
          const raw = Array.isArray(res?.results) ? res.results : [];
          const onlyLands = raw.filter(
            (r) => r && r.parcelId && (r.source === 'virtual-land' || !r.isRegion)
          );
          setStarredSearchResults(onlyLands.slice(0, 6));
        })
        .catch(() => {
          if (!cancelled) setStarredSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setStarredSearchBusy(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOwner, starredAddOpen, starredQuery]);

  const handleStarLandSubmit = useCallback(
    async (rawParcelId, noteValue = '') => {
      const cleanId = String(rawParcelId || '').trim().toUpperCase();
      if (!isOwner || !cleanId) return;
      setStarredError('');
      setStarredBusyId(cleanId);
      try {
        const saver =
          starLandFn || ((pid, opts) => api.starLand(pid, opts));
        const res = await saver(cleanId, {
          ...(noteValue.trim() ? { note: noteValue.trim() } : {}),
          source: 'profile'
        });
        if (Array.isArray(res?.items)) {
          applyStarredListUpdate(res.items, { parcelId: cleanId, starred: true });
        }
        setStarredQuery('');
        setStarredNoteDraft('');
        setStarredSearchResults([]);
        onShowHint?.(`★ Starred ${res?.item?.displayName || cleanId}`);
      } catch (err) {
        setStarredError(
          sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
            `Could not star ${cleanId}.`
        );
      } finally {
        setStarredBusyId('');
      }
    },
    [isOwner, starLandFn, applyStarredListUpdate, onShowHint]
  );

  const handleSaveStarredNote = useCallback(
    async (parcelId) => {
      const cleanId = String(parcelId || '').trim().toUpperCase();
      if (!isOwner || !cleanId) return;
      setStarredError('');
      setStarredBusyId(cleanId);
      try {
        const updater =
          updateStarredLandFn || ((pid, nextNote) => api.updateStarredLand(pid, nextNote));
        const res = await updater(cleanId, editingStarNote);
        if (Array.isArray(res?.items)) {
          applyStarredListUpdate(res.items, { parcelId: cleanId, starred: true });
        } else {
          const updated = starredLands.map((l) =>
            String(l.parcelId).toUpperCase() === cleanId
              ? { ...l, note: editingStarNote.trim() }
              : l
          );
          applyStarredListUpdate(updated, { parcelId: cleanId, starred: true });
        }
        setEditingStarParcelId('');
        setEditingStarNote('');
      } catch (err) {
        setStarredError(
          sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
            'Could not update bookmark note.'
        );
      } finally {
        setStarredBusyId('');
      }
    },
    [isOwner, updateStarredLandFn, editingStarNote, starredLands, applyStarredListUpdate]
  );

  const handleUnstarLand = useCallback(
    async (parcelId, label = '') => {
      const cleanId = String(parcelId || '').trim().toUpperCase();
      if (!isOwner || !cleanId) return;
      setStarredError('');
      setStarredBusyId(cleanId);
      try {
        const remover = unstarLandFn || ((pid) => api.unstarLand(pid));
        const res = await remover(cleanId);
        if (Array.isArray(res?.items)) {
          applyStarredListUpdate(res.items, { parcelId: cleanId, starred: false });
        } else {
          const remaining = starredLands.filter(
            (l) => String(l.parcelId).toUpperCase() !== cleanId
          );
          applyStarredListUpdate(remaining, { parcelId: cleanId, starred: false });
        }
        if (editingStarParcelId === cleanId) {
          setEditingStarParcelId('');
          setEditingStarNote('');
        }
        onShowHint?.(`Removed ${label || cleanId} from Starred Lands`);
      } catch (err) {
        setStarredError(
          sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
            `Could not unstar ${label || cleanId}.`
        );
      } finally {
        setStarredBusyId('');
      }
    },
    [isOwner, unstarLandFn, starredLands, editingStarParcelId, applyStarredListUpdate, onShowHint]
  );

  const filteredStarredLands = useMemo(() => {
    const q = starredFilter.trim().toLowerCase();
    if (!q) return starredLands;
    return starredLands.filter((l) => {
      const hay = `${l.displayName || ''} ${l.parcelId || ''} ${l.note || ''} ${l.ownerHandle || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [starredLands, starredFilter]);
  useEffect(() => {
    if (!editing || !isOwner || snapshots.length > 0) return undefined;
    if (typeof api.listSnapshots !== 'function') return undefined;
    let cancelled = false;
    api
      .listSnapshots()
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.snapshots) ? res.snapshots : [];
        if (list.length > 0) setFetchedOwnerSnapshots(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [editing, isOwner, snapshots.length]);

  const showSnapshotScrubBar = isOwner
    ? Boolean(snapshotStatus?.eligible)
    : Boolean(snapshots.length > 0 && viewerSnapshotEligible !== false);

  const handleReorderSnapshots = useCallback(
    async (orderedIds, optimisticList) => {
      if (!isOwner || !Array.isArray(orderedIds) || orderedIds.length === 0) return;
      if (Array.isArray(optimisticList)) {
        setData((prev) => (prev ? { ...prev, snapshots: optimisticList } : prev));
      }
      try {
        const saver = reorderSnapshotsFn || ((ids) => api.reorderSnapshots(ids));
        const res = await saver(orderedIds);
        if (Array.isArray(res?.snapshots)) {
          setData((prev) => (prev ? { ...prev, snapshots: res.snapshots } : prev));
        }
      } catch (err) {
        notifySettingsSaved(err?.message || 'Could not save snapshot order.', { tone: 'error' });
      }
    },
    [isOwner, reorderSnapshotsFn]
  );

  const handleDeleteSnapshot = useCallback(
    async (snap) => {
      if (!isOwner || !snap?.id) return;
      try {
        const remover = deleteSnapshotFn || ((id) => api.deleteSnapshot(id));
        const res = await remover(snap.id);
        setData((prev) => {
          if (!prev) return prev;
          const nextSnaps = Array.isArray(res?.snapshots)
            ? res.snapshots
            : (prev.snapshots || []).filter((item) => item?.id !== snap.id);
          return {
            ...prev,
            snapshots: nextSnaps,
            snapshotStatus: res?.snapshotStatus || prev.snapshotStatus,
            stats: prev.stats ? { ...prev.stats, snapshotCount: nextSnaps.length } : prev.stats
          };
        });
        setActiveSnapshotId((curId) => (curId === snap.id ? '' : curId));
        notifySettingsSaved('Removed camera snapshot from profile.');
      } catch (err) {
        notifySettingsSaved(err?.message || 'Could not delete snapshot.', { tone: 'error' });
      }
    },
    [isOwner, deleteSnapshotFn]
  );
  const notifCtx = useNotificationCenter();
  const [fallbackMintStatus, setFallbackMintStatus] = useState(null);
  const { unitSystem } = useMeasurementUnits();

  useEffect(() => {
    if (!isOwner || data?.mintStatus || notifCtx?.mintStatus) return undefined;
    if (typeof api.getNotifications !== 'function') return undefined;
    let cancelled = false;
    api
      .getNotifications(1)
      .then((res) => {
        if (!cancelled && res?.mintStatus) {
          setFallbackMintStatus(res.mintStatus);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOwner, data?.mintStatus, notifCtx?.mintStatus]);

  const landLimits = useMemo(
    () => ({
      ...LAND_VOLUME_LIMITS,
      ...(config?.landVolumeLimits || config?.policy?.landVolumeLimits || {})
    }),
    [config]
  );

  const mintAllowance = useMemo(() => {
    if (!isOwner) return null;
    const src = data?.mintStatus || notifCtx?.mintStatus || fallbackMintStatus || null;
    const defaultMax = landLimits.starterFreeHumanClaims;
    if (src) {
      const maxSlots = Math.max(1, Number(src.maxSlots ?? defaultMax));
      const remainingSlots = Math.max(0, Number(src.remainingSlots ?? 0));
      const usedSlots = Math.max(0, Number(src.usedSlots ?? Math.max(0, maxSlots - remainingSlots)));
      const forfeitedSlots = Math.max(0, Number(src.forfeitedSlots ?? 0));
      const unbuiltParcels = Array.isArray(src.unbuiltParcels) ? src.unbuiltParcels : [];
      const unbuiltCount =
        unbuiltParcels.length > 0 ? unbuiltParcels.length : Math.max(0, usedSlots - forfeitedSlots);
      return {
        maxSlots,
        usedSlots,
        remainingSlots,
        forfeitedSlots,
        unbuiltCount,
        unbuiltParcels,
        canMintDesktop: remainingSlots > 0,
        usedPct: Math.min(100, Math.round((Math.min(usedSlots, maxSlots) / maxSlots) * 100))
      };
    }
    // Lightweight client fallback if API did not include mintStatus
    const unbuiltFromLands = lands.filter(
      (l) => Number(l?.sculptureCount || 0) === 0 && l?.stewardStatus !== 'awakened'
    );
    const usedSlots = unbuiltFromLands.length;
    const remainingSlots = Math.max(0, defaultMax - usedSlots);
    return {
      maxSlots: defaultMax,
      usedSlots,
      remainingSlots,
      forfeitedSlots: 0,
      unbuiltCount: usedSlots,
      unbuiltParcels: unbuiltFromLands.map((l) => ({
        parcelId: l.parcelId,
        customName: l.customName || '',
        displayName: resolveLandDisplayName(l, { defaultName: 'Land' })
      })),
      canMintDesktop: remainingSlots > 0,
      usedPct: Math.min(100, Math.round((Math.min(usedSlots, defaultMax) / defaultMax) * 100))
    };
  }, [isOwner, data?.mintStatus, notifCtx?.mintStatus, fallbackMintStatus, lands, landLimits.starterFreeHumanClaims]);
  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    if (initialSection !== 'limits' || loading || !isOwner || !mintAllowance) return undefined;
    const key = `${targetHandle}:limits`;
    if (scrolledInitialSectionRef.current === key) return undefined;
    scrolledInitialSectionRef.current = key;
    const el = mintCardRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        el.scrollIntoView();
      }
    }
    setLimitsHighlight(true);
    const t = setTimeout(() => setLimitsHighlight(false), 1600);
    return () => clearTimeout(t);
  }, [initialSection, loading, isOwner, mintAllowance, targetHandle]);

  useEffect(() => subscribeUserHistory(() => setHistoryTick((n) => n + 1)), []);

  const lastViewedItems = useMemo(() => {
    void historyTick;
    if (!isOwner && !isOwnTarget) return [];
    const own = user?.id ? loadLastViewedItems(user.id) : [];
    const guest = user?.id ? loadLastViewedItems('guest') : [];
    const merged = [];
    const seen = new Set();
    for (const item of [...own, ...guest]) {
      const k = item?.key || `${item?.kind || 'sculpture'}:${item?.id || ''}`;
      if (!item?.id || seen.has(k)) continue;
      seen.add(k);
      merged.push(item);
    }
    return merged.sort(
      (a, b) => (Date.parse(String(b.viewedAt || '')) || 0) - (Date.parse(String(a.viewedAt || '')) || 0)
    );
  }, [historyTick, isOwner, isOwnTarget, user?.id]);

  const localActions = useMemo(() => {
    void historyTick;
    if (!isOwner && !isOwnTarget) return [];
    const own = user?.id ? loadUserActionHistory(user.id) : [];
    const guest = user?.id ? loadUserActionHistory('guest') : [];
    const merged = [];
    const seen = new Set();
    for (const act of [...own, ...guest]) {
      if (!act?.id || seen.has(act.id)) continue;
      seen.add(act.id);
      merged.push(act);
    }
    return merged;
  }, [historyTick, isOwner, isOwnTarget, user?.id]);

  const combinedActions = useMemo(() => {
    if (!isOwner) return actions;
    const all = [...localActions, ...actions];
    return all.sort(
      (a, b) => (Date.parse(String(b.createdAt || '')) || 0) - (Date.parse(String(a.createdAt || '')) || 0)
    );
  }, [isOwner, localActions, actions]);

  const autoRefreshTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const dataRef = useRef(null);
  dataRef.current = data;
  const dirtyFlagsRef = useRef({
    usernameDirty: false,
    bioDirty: false,
    avatarDirty: false,
    headerDirty: false
  });
  dirtyFlagsRef.current = { usernameDirty, bioDirty, avatarDirty, headerDirty };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autoRefreshTimerRef.current) {
        clearTimeout(autoRefreshTimerRef.current);
        autoRefreshTimerRef.current = null;
      }
    };
  }, []);

  const loadProfile = useCallback(
    async ({ silent = false, retryAttempt = 0 } = {}) => {
      if (autoRefreshTimerRef.current) {
        clearTimeout(autoRefreshTimerRef.current);
        autoRefreshTimerRef.current = null;
      }
      if (!targetHandle) {
        setLoading(false);
        setLoadError('No profile specified.');
        return;
      }
      if (!silent) {
        setLoading(true);
        setLoadError('');
      }
      let keepLoadingForRetry = false;
      try {
        const curUser = userRef.current;
        const fetcher =
          fetchProfileFn ||
          ((id) =>
            curUser?.id &&
            (id === curUser.id ||
              id.toLowerCase() === String(curUser.username || '').toLowerCase())
              ? api.getMyProfile()
              : api.getPublicProfile(id));
        const res = await fetcher(targetHandle);
        if (!mountedRef.current) return;
        setData((prev) => mergeProfileRefreshPayload(prev, res));
        setLoadError('');
        const isSelfLoaded = Boolean(
          curUser?.id && res?.profile?.id && String(curUser.id) === String(res.profile.id)
        );
        const dirty = dirtyFlagsRef.current;
        if (!silent || !dirty.usernameDirty) {
          setUsernameInput(
            String(res?.profile?.username || (isSelfLoaded ? curUser?.username || '' : ''))
          );
          if (!silent) setUsernameDirty(false);
        }
        if (!silent || !dirty.bioDirty) {
          setBioInput(
            res?.profile?.bio !== undefined
              ? String(res.profile.bio)
              : isSelfLoaded
                ? String(curUser?.bio || '')
                : ''
          );
          if (!silent) setBioDirty(false);
        }
        if (!silent || !dirty.avatarDirty) {
          setAvatarInput(
            String(res?.profile?.avatarImage || (isSelfLoaded ? curUser?.avatarImage || '' : ''))
          );
          if (!silent) setAvatarDirty(false);
        }
        if (!silent || !dirty.headerDirty) {
          setHeaderInput(
            String(res?.profile?.headerImage || (isSelfLoaded ? curUser?.headerImage || '' : ''))
          );
          if (!silent) setHeaderDirty(false);
        }
        if (!silent) setMediaError('');
        if (
          !silent &&
          (res?.lands?.length || 0) === 0 &&
          (res?.sculptures?.length || 0) > 0
        ) {
          setActiveTab('sculptures');
        }
        // If server returned an immediate partial profile while concurrent land writes were busy,
        // silently auto-refresh full lands & stats once the land update settles.
        if (res?.partialProfileRefresh && retryAttempt < PROFILE_AUTO_REFRESH_DELAYS_MS.length) {
          const waitMs = PROFILE_AUTO_REFRESH_DELAYS_MS[retryAttempt] || 3000;
          autoRefreshTimerRef.current = setTimeout(() => {
            if (mountedRef.current) {
              loadProfile({ silent: true, retryAttempt: retryAttempt + 1 });
            }
          }, waitMs);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const isTransient =
          isTemporaryRetryableError(err) ||
          Number(err?.status || err?.statusCode || 0) === 503;
        const curUser = userRef.current;
        const isSelfTarget = Boolean(
          curUser?.id &&
            (!targetHandle ||
              String(targetHandle) === String(curUser.id) ||
              String(targetHandle).replace(/^@+/, '').toLowerCase() ===
                String(curUser.username || '').toLowerCase())
        );
        if (isTransient) {
          if (isSelfTarget && curUser?.id) {
            // Keep the signed-in user's profile immediately open & editable while lands update,
            // and silently refresh full stats in the background without showing any error banner.
            const curOrigin = typeof window !== 'undefined' ? window.location.origin : '';
            const curPathname = typeof window !== 'undefined' ? window.location.pathname : '/';
            setData(
              (prev) => prev || buildLocalOwnerFallbackData(curUser, curOrigin, curPathname)
            );
            setLoadError('');
            if (retryAttempt < PROFILE_AUTO_REFRESH_DELAYS_MS.length) {
              const waitMs = PROFILE_AUTO_REFRESH_DELAYS_MS[retryAttempt] || 3000;
              autoRefreshTimerRef.current = setTimeout(() => {
                if (mountedRef.current) {
                  loadProfile({ silent: true, retryAttempt: retryAttempt + 1 });
                }
              }, waitMs);
            }
          } else if (dataRef.current) {
            setLoadError('');
            if (retryAttempt < PROFILE_AUTO_REFRESH_DELAYS_MS.length) {
              const waitMs = PROFILE_AUTO_REFRESH_DELAYS_MS[retryAttempt] || 3000;
              autoRefreshTimerRef.current = setTimeout(() => {
                if (mountedRef.current) {
                  loadProfile({ silent: true, retryAttempt: retryAttempt + 1 });
                }
              }, waitMs);
            }
          } else if (retryAttempt < PROFILE_AUTO_REFRESH_DELAYS_MS.length) {
            // Keep the friendly SprayCan loader active while silently retrying for the user
            keepLoadingForRetry = true;
            setLoadError('');
            const waitMs = PROFILE_AUTO_REFRESH_DELAYS_MS[retryAttempt] || 2500;
            autoRefreshTimerRef.current = setTimeout(() => {
              if (mountedRef.current) {
                loadProfile({ silent: false, retryAttempt: retryAttempt + 1 });
              }
            }, waitMs);
          } else {
            setLoadError(
              sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 503, err?.data?.code) ||
                'Could not load profile right now.'
            );
          }
        } else if (!silent) {
          setLoadError(
            sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
              'Could not load profile.'
          );
        }
      } finally {
        if (mountedRef.current && !silent && !keepLoadingForRetry) {
          setLoading(false);
        }
      }
    },
    [targetHandle, fetchProfileFn]
  );

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  // Keep owner's username & bio inputs populated whenever logged-in user or loaded profile updates
  useEffect(() => {
    if (!isOwnTarget && !isOwner) return;
    const nextUsername = String(profile?.username || user?.username || '');
    const nextBio =
      profile?.bio !== undefined && profile?.bio !== ''
        ? String(profile.bio)
        : String(user?.bio || '');
    if (!usernameDirty && nextUsername && !usernameInput) {
      setUsernameInput(nextUsername);
    }
    if (!bioDirty && nextBio && !bioInput) {
      setBioInput(nextBio);
    }
  }, [isOwnTarget, isOwner, profile?.username, profile?.bio, user?.username, user?.bio, usernameDirty, bioDirty, usernameInput, bioInput]);

  const localUsernameValidation = validateUsername(usernameInput);
  const localBioValidation = validateBio(bioInput);
  const localAvatarValidation = validateProfileImage(avatarInput, { kind: 'avatar' });
  const localHeaderValidation = validateProfileImage(headerInput, { kind: 'header' });
  const currentUsernameNorm = normalizeUsername(profile?.username || '');

  // Live username uniqueness check while editing
  useEffect(() => {
    if (!editing) return undefined;
    setSaveError('');

    if (!localUsernameValidation.ok) {
      setAvailability({
        state: 'invalid',
        username: localUsernameValidation.username,
        message: localUsernameValidation.error
      });
      return undefined;
    }

    if (
      currentUsernameNorm &&
      localUsernameValidation.username === currentUsernameNorm
    ) {
      setAvailability({
        state: 'available',
        username: localUsernameValidation.username,
        message: 'This is your current username.'
      });
      return undefined;
    }

    let cancelled = false;
    let retryTimer = null;
    setAvailability({
      state: 'checking',
      username: localUsernameValidation.username,
      message: 'Checking availability...',
      suggestions: []
    });
    const checker = checkUsernameFn || ((u) => api.checkUsername(u));
    const retryDelays = checkUsernameFn ? [100, 180, 260] : [1200, 2200, 3200];

    const runCheck = async (attempt = 0) => {
      try {
        const res = await checker(localUsernameValidation.username);
        if (cancelled) return;
        const available = Boolean(res?.available);
        const serverSuggestions = Array.isArray(res?.suggestions)
          ? res.suggestions.filter((s) => typeof s === 'string' && s.trim())
          : [];
        setAvailability({
          state: available ? 'available' : 'taken',
          username: res?.username || localUsernameValidation.username,
          message:
            res?.reason ||
            (available
              ? `@${localUsernameValidation.username} is available!`
              : `@${localUsernameValidation.username} is already taken.`),
          suggestions: available ? [] : serverSuggestions.slice(0, 3)
        });
      } catch (err) {
        if (cancelled) return;
        const isTransient =
          isTemporaryRetryableError(err) ||
          isDatabaseBusyTechnicalMessage(err?.message) ||
          Number(err?.status || err?.statusCode || 0) === 503;
        if (isTransient && attempt < retryDelays.length) {
          setAvailability({
            state: 'checking',
            username: localUsernameValidation.username,
            message: 'Checking availability... you can click Save now.',
            suggestions: []
          });
          retryTimer = setTimeout(() => {
            if (!cancelled) runCheck(attempt + 1);
          }, retryDelays[attempt]);
          return;
        }
        setAvailability({
          state: 'ready',
          username: localUsernameValidation.username,
          message: `Ready to save @${localUsernameValidation.username}.`,
          suggestions: []
        });
      }
    };

    const timer = setTimeout(() => {
      runCheck(0);
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [
    editing,
    usernameInput,
    currentUsernameNorm,
    localUsernameValidation.ok,
    localUsernameValidation.username,
    localUsernameValidation.error,
    checkUsernameFn
  ]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';

  const isProfilePublic = profile
    ? profile.profilePublic !== false
    : user?.profilePublic !== false;
  const showAgentNames = Boolean(
    profile && profile.showAgentNames !== undefined
      ? profile.showAgentNames
      : user?.showAgentNames
  );
  const showActivitiesMenu = Boolean(
    profile && profile.showActivitiesMenu !== undefined
      ? profile.showActivitiesMenu
      : user?.showActivitiesMenu
  );
  const showGovernanceMenu = Boolean(
    profile && profile.showGovernanceMenu !== undefined
      ? profile.showGovernanceMenu
      : user?.showGovernanceMenu
  );
  const isLockedPrivate = Boolean(
    !isOwner && (data?.isPrivate || profile?.isPrivate || profile?.profilePublic === false)
  );

  const featureRating = useMemo(
    () =>
      computeProfileFeatureScore({
        profile,
        stats,
        lands,
        sculptures,
        listings,
        quests: data?.quests || [],
        snapshots: data?.snapshots || [],
        actions,
        localActions: isOwner ? localActions : [],
        triedFeatureIds: data?.triedFeatureIds || stats?.triedFeatureIds || [],
        lastViewed: isOwner ? lastViewedItems : []
      }),
    [
      profile,
      stats,
      lands,
      sculptures,
      listings,
      data?.quests,
      data?.snapshots,
      data?.triedFeatureIds,
      actions,
      isOwner,
      localActions,
      lastViewedItems
    ]
  );

  const whatsNewUrl = useMemo(
    () =>
      buildWhatsNewUrl({
        completedIds: featureRating.completed.map((m) => m.id),
        score: featureRating.score
      }),
    [featureRating.completed, featureRating.score]
  );

  const publicProfileUrl = useMemo(() => {
    if (!profile?.username || !isProfilePublic) return '';
    return buildPublicProfileUrl({ origin, pathname, username: profile.username });
  }, [origin, pathname, profile?.username, isProfilePublic]);

  async function runProfileSaveWithAutoRetry(saver, payload) {
    const delays = saveProfileFn ? [120, 240] : [1500, 2500];
    let attempt = 0;
    while (true) {
      try {
        return await saver(payload);
      } catch (err) {
        const isTransient =
          isTemporaryRetryableError(err) ||
          Number(err?.status || err?.statusCode || 0) === 503;
        if (!isTransient || attempt >= delays.length) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        attempt += 1;
      }
    }
  }

  async function handleTogglePublicProfile() {
    if (!isOwner || privacyBusy) return;
    const nextPublic = !isProfilePublic;
    setPrivacyBusy(true);
    setSaveError('');
    try {
      const saver = saveProfileFn || ((payload) => api.updateProfile(payload));
      const res = await runProfileSaveWithAutoRetry(saver, { profilePublic: nextPublic });
      if (res?.user) {
        onUserUpdate?.(res.user);
      }
      if (res?.profile) {
        setData((prev) => mergeProfileRefreshPayload(prev, res));
        if (res?.partialProfileRefresh) {
          autoRefreshTimerRef.current = setTimeout(() => {
            if (mountedRef.current) loadProfile({ silent: true, retryAttempt: 0 });
          }, 2000);
        }
      } else {
        setData((prev) =>
          prev
            ? {
                ...prev,
                isPrivate: !nextPublic,
                profile: {
                  ...(prev.profile || {}),
                  profilePublic: nextPublic,
                  profileUrl: nextPublic
                    ? prev.profile?.username
                      ? buildPublicProfileUrl({
                          origin,
                          pathname,
                          username: prev.profile.username
                        })
                      : ''
                    : ''
                }
              }
            : prev
        );
      }
      const msg = nextPublic
        ? 'Public profile turned ON — visible to anyone with your link.'
        : 'Public profile turned OFF — hidden from other visitors.';
      setSaveNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setSaveError(
        sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
          'Could not update public profile setting.'
      );
    } finally {
      setPrivacyBusy(false);
    }
  }

  async function handleToggleShowAgentNames() {
    if (!isOwner || agentNamePrefBusy) return;
    const nextShow = !showAgentNames;
    setAgentNamePrefBusy(true);
    setSaveError('');
    try {
      const saver = saveProfileFn || ((payload) => api.updateProfile(payload));
      const res = await runProfileSaveWithAutoRetry(saver, { showAgentNames: nextShow });
      if (res?.user) {
        onUserUpdate?.(res.user);
      }
      if (res?.profile) {
        setData((prev) => mergeProfileRefreshPayload(prev, res));
        if (res?.partialProfileRefresh) {
          autoRefreshTimerRef.current = setTimeout(() => {
            if (mountedRef.current) loadProfile({ silent: true, retryAttempt: 0 });
          }, 2000);
        }
      } else {
        setData((prev) =>
          prev
            ? {
                ...prev,
                profile: {
                  ...(prev.profile || {}),
                  showAgentNames: nextShow
                }
              }
            : prev
        );
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('graffiland:profile-settings-updated', {
            detail: { showAgentNames: nextShow, user: res?.user || null }
          })
        );
      }
      const msg = nextShow
        ? 'AI agent names turned ON — your paired agent names will appear alongside the AI label.'
        : 'AI agent names turned OFF — AI actions will show your primary @username with the AI label.';
      setSaveNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setSaveError(
        sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
          'Could not update AI agent name setting.'
      );
    } finally {
      setAgentNamePrefBusy(false);
    }
  }

  async function handleToggleKeyMenuPref(prefKey) {
    if (!isOwner || menuPrefBusyKey) return;
    const isActivities = prefKey === 'showActivitiesMenu';
    const nextVal = isActivities ? !showActivitiesMenu : !showGovernanceMenu;
    setMenuPrefBusyKey(prefKey);
    setSaveError('');
    try {
      const saver = saveProfileFn || ((payload) => api.updateProfile(payload));
      const res = await runProfileSaveWithAutoRetry(saver, { [prefKey]: nextVal });
      if (res?.user) {
        onUserUpdate?.(res.user);
      }
      if (res?.profile) {
        setData((prev) => mergeProfileRefreshPayload(prev, res));
        if (res?.partialProfileRefresh) {
          autoRefreshTimerRef.current = setTimeout(() => {
            if (mountedRef.current) loadProfile({ silent: true, retryAttempt: 0 });
          }, 2000);
        }
      } else {
        setData((prev) =>
          prev
            ? {
                ...prev,
                profile: {
                  ...(prev.profile || {}),
                  [prefKey]: nextVal
                }
              }
            : prev
        );
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('graffiland:profile-settings-updated', {
            detail: { [prefKey]: nextVal, user: res?.user || null }
          })
        );
      }
      const label = isActivities ? 'Activities' : 'Governance';
      const msg = nextVal
        ? `${label} turned ON in your key menu.`
        : `${label} hidden from your key menu.`;
      setSaveNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setSaveError(
        sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
          'Could not update menu preference.'
      );
    } finally {
      setMenuPrefBusyKey('');
    }
  }

  function flashCopy(key, message) {
    setCopiedKey(key);
    onShowHint?.(message);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? '' : prev));
    }, 1800);
  }

  async function handleCopyUrl(key, url, label) {
    if (!url) return;
    const ok = await copyToClipboard(url);
    flashCopy(key, ok ? `Copied ${label}!` : 'Copy unavailable');
  }

  const usernameUnchanged = Boolean(
    currentUsernameNorm && localUsernameValidation.username === currentUsernameNorm
  );
  const usernameConfirmedTaken =
    availability.state === 'taken' &&
    availability.username === localUsernameValidation.username;
  const usernameReadyToSave =
    usernameUnchanged || (localUsernameValidation.ok && !usernameConfirmedTaken);

  const canSaveEdit =
    !saving &&
    !mediaBusy &&
    localUsernameValidation.ok &&
    localBioValidation.ok &&
    (!avatarDirty || localAvatarValidation.ok) &&
    (!headerDirty || localHeaderValidation.ok) &&
    usernameReadyToSave;

  async function handleImageUpload(e, kind) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMediaBusy(kind);
    setMediaError('');
    setSaveError('');
    try {
      const dataUrl = await prepareProfileImageFile(file, kind);
      if (kind === 'avatar') {
        setAvatarInput(dataUrl);
        setAvatarDirty(true);
      } else {
        setHeaderInput(dataUrl);
        setHeaderDirty(true);
      }
      setActive3dEditor(null);
    } catch (err) {
      setMediaError(err?.message || 'Could not process selected image.');
    } finally {
      setMediaBusy('');
    }
  }

  async function handleSelectSnapshotForProfile(snap, kind) {
    const rawUrl = String(snap?.imageUrl || snap?.thumbUrl || '').trim();
    if (!rawUrl) return;
    setMediaBusy(kind);
    setMediaError('');
    setSaveError('');
    try {
      const resolvedSrc = rawUrl.startsWith('data:') ? rawUrl : resolveApiUrl(rawUrl) || rawUrl;
      let prepared = '';
      try {
        prepared = await prepareProfileImageFromUrl(resolvedSrc, kind);
      } catch {
        // Fallback cleanly to validated rawUrl (supports same-origin /api/snapshots/... or https://)
        const directCheck = validateProfileImage(rawUrl, { kind });
        if (!directCheck.ok) throw new Error(directCheck.error || 'Could not apply snapshot.');
        prepared = directCheck.value;
      }
      if (kind === 'avatar') {
        setAvatarInput(prepared);
        setAvatarDirty(true);
      } else {
        setHeaderInput(prepared);
        setHeaderDirty(true);
      }
      setActive3dEditor(null);
      notifySettingsSaved(
        kind === 'header'
          ? 'Snapshot applied to Profile Banner preview — tap Save Profile to publish.'
          : 'Snapshot applied to Bio Image preview — tap Save Profile to publish.'
      );
    } catch (err) {
      setMediaError(err?.message || 'Could not apply snapshot image.');
    } finally {
      setMediaBusy('');
    }
  }

  function handleApplyRendered3dImage(dataUrl, kind) {
    if (!dataUrl) return;
    setMediaError('');
    setSaveError('');
    if (kind === 'avatar') {
      setAvatarInput(dataUrl);
      setAvatarDirty(true);
    } else {
      setHeaderInput(dataUrl);
      setHeaderDirty(true);
    }
    setActive3dEditor(null);
    notifySettingsSaved(
      kind === 'header'
        ? 'High-quality 3D banner rendered — tap Save Profile to publish.'
        : 'High-quality 3D bio image rendered — tap Save Profile to publish.'
    );
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    setSaveError('');
    setMediaError('');
    setSaveNotice('');
    if (!localUsernameValidation.ok) {
      setSaveError(localUsernameValidation.error);
      return;
    }
    if (!localBioValidation.ok) {
      setSaveError(localBioValidation.error);
      return;
    }
    if (avatarDirty && !localAvatarValidation.ok) {
      setSaveError(localAvatarValidation.error);
      return;
    }
    if (headerDirty && !localHeaderValidation.ok) {
      setSaveError(localHeaderValidation.error);
      return;
    }
    setSaving(true);
    try {
      const saver = saveProfileFn || ((payload) => api.updateProfile(payload));
      /** @type {any} */
      const payload = {
        bio: localBioValidation.bio
      };
      if (usernameDirty || !currentUsernameNorm) {
        payload.username = localUsernameValidation.username;
      }
      if (avatarDirty) {
        payload.avatarImage = localAvatarValidation.value;
      }
      if (headerDirty) {
        payload.headerImage = localHeaderValidation.value;
      }
      const res = await runProfileSaveWithAutoRetry(saver, payload);
      if (res?.user) {
        onUserUpdate?.(res.user);
      }
      if (res?.profile) {
        setData((prev) => mergeProfileRefreshPayload(prev, res));
        setUsernameInput(res.profile.username || localUsernameValidation.username);
        setBioInput(res.profile.bio !== undefined ? String(res.profile.bio) : localBioValidation.bio);
        setAvatarInput(res.profile.avatarImage || '');
        setHeaderInput(res.profile.headerImage || '');
        if (res?.partialProfileRefresh) {
          autoRefreshTimerRef.current = setTimeout(() => {
            if (mountedRef.current) loadProfile({ silent: true, retryAttempt: 0 });
          }, 2000);
        }
      } else {
        await loadProfile({ silent: true });
      }
      setUsernameDirty(false);
      setBioDirty(false);
      setAvatarDirty(false);
      setHeaderDirty(false);
      setActive3dEditor(null);
      setEditing(false);
      setSaveNotice('Profile saved!');
      notifySettingsSaved(`Profile settings saved (@${localUsernameValidation.username}).`);
      recordUserAction(user?.id, {
        type: 'update_profile',
        icon: '✏️',
        title: `Updated profile (@${localUsernameValidation.username})`,
        detail: 'Saved username, bio, or banner'
      });
      onShowHint?.(`Profile updated (@${localUsernameValidation.username})`);

      // Keep ?u= URL synced if user was viewing their own public URL
      if (typeof window !== 'undefined' && res?.profile?.username) {
        const curUrl = new URL(window.location.href);
        if (curUrl.searchParams.has('u') || curUrl.searchParams.has('profile')) {
          curUrl.searchParams.set('u', res.profile.username);
          curUrl.searchParams.delete('profile');
          window.history.replaceState({}, '', curUrl.toString());
        }
      }
      setTimeout(() => setSaveNotice(''), 2500);
    } catch (err) {
      const msg =
        sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
        'Failed to save profile.';
      setSaveError(msg);
      if (/taken/i.test(msg) || Number(err?.status || err?.statusCode || 0) === 409) {
        const serverSuggestions = Array.isArray(err?.data?.suggestions)
          ? err.data.suggestions.filter((s) => typeof s === 'string' && s.trim())
          : [];
        setAvailability({
          state: 'taken',
          username: localUsernameValidation.username,
          message: msg,
          suggestions: serverSuggestions.slice(0, 3)
        });
      }
    } finally {
      setSaving(false);
    }
  }

  function resolveLandUrl(land) {
    return buildParcelShareUrl({
      origin,
      pathname,
      parcelId: land.parcelId,
      customName: land.customName || '',
      compact: true
    });
  }

  function resolveSculptureUrl(sculptureId) {
    return buildSculptureShareUrl(sculptureId) || `${origin}${pathname}?sculpture=${encodeURIComponent(sculptureId)}`;
  }

  function resolveActionUrl(act) {
    if (act.sculptureId) return resolveSculptureUrl(act.sculptureId);
    if (act.parcelId) {
      return buildParcelShareUrl({
        origin,
        pathname,
        parcelId: act.parcelId,
        compact: true
      });
    }
    return act.url || '';
  }

  const displayUsername = editing && localUsernameValidation.username
    ? localUsernameValidation.username
    : profile?.username || '';
  const monogram = String(displayUsername || profile?.displayName || '?')
    .replace(/^@/, '')
    .slice(0, 2)
    .toUpperCase();

  const rawAvatarSrc = editing && avatarDirty
    ? localAvatarValidation.ok
      ? localAvatarValidation.value
      : ''
    : profile?.avatarImage || '';
  const liveAvatarSrc =
    rawAvatarSrc && rawAvatarSrc.startsWith('/api/')
      ? resolveApiUrl(rawAvatarSrc) || rawAvatarSrc
      : rawAvatarSrc;

  const liveHeaderValue = editing && headerDirty
    ? localHeaderValidation.ok
      ? localHeaderValidation.value
      : ''
    : profile?.headerImage || '';

  const hasCustomAvatar = Boolean(liveAvatarSrc);
  const hasCustomHeader = Boolean(liveHeaderValue);

  function openEditMode(triggerPicker = '') {
    if (!editing) {
      setUsernameInput(String(profile?.username || user?.username || ''));
      setBioInput(
        profile?.bio !== undefined
          ? String(profile.bio)
          : String(user?.bio || '')
      );
      setAvatarInput(String(profile?.avatarImage || user?.avatarImage || ''));
      setHeaderInput(String(profile?.headerImage || user?.headerImage || ''));
      setUsernameDirty(false);
      setBioDirty(false);
      setAvatarDirty(false);
      setHeaderDirty(false);
      setActive3dEditor(null);
      setAvatarObjectQuery('');
      setHeaderObjectQuery('');
      setMediaError('');
      setSaveError('');
      setEditing(true);
    }
    if (triggerPicker === 'avatar') {
      avatarFileInputRef.current?.click();
    } else if (triggerPicker === 'header') {
      headerFileInputRef.current?.click();
    }
  }

  const headerPreset = liveHeaderValue.startsWith('preset:') || !liveHeaderValue
    ? findHeaderPreset(liveHeaderValue)
    : null;
  const rawHeaderBgUrl = !headerPreset && liveHeaderValue ? liveHeaderValue : '';
  const headerBgImageUrl =
    rawHeaderBgUrl && rawHeaderBgUrl.startsWith('/api/')
      ? resolveApiUrl(rawHeaderBgUrl) || rawHeaderBgUrl
      : rawHeaderBgUrl;
  const userNumberLabel =
    profile?.userNumberLabel || formatUserNumber(profile?.userNumber || user?.userNumber || 0);
  const lightboxHandleLabel = displayUsername
    ? `@${displayUsername}`
    : profile?.displayName || '';

  useEffect(() => {
    setExpandedMedia(null);
  }, [profile?.id, profile?.username]);

  const openMediaLightbox = useCallback(
    (kind) => {
      if (kind === 'header') {
        setExpandedMedia({
          kind: 'header',
          imageUrl: headerBgImageUrl || '',
          preset: headerBgImageUrl ? null : headerPreset,
          handleLabel: lightboxHandleLabel
        });
        return;
      }
      setExpandedMedia({
        kind: 'avatar',
        imageUrl: liveAvatarSrc || '',
        monogram,
        handleLabel: lightboxHandleLabel
      });
    },
    [headerBgImageUrl, headerPreset, liveAvatarSrc, monogram, lightboxHandleLabel]
  );

  const canBackfillThumbnails = Boolean(user?.id && (isOwner || user?.isAdmin || user?.is_admin));
  const handleLiveRenderedThumbnail = useCallback(
    (sc, renderedDataUrl) => {
      if (!canBackfillThumbnails || !sc?.id || !renderedDataUrl) return;
      if (String(sc.previewDataUrl || '').trim()) return;
      enqueueSculptureThumbnailBackfill({
        sculptureId: sc.id,
        previewDataUrl: renderedDataUrl,
        onSaved: (savedUrl) => {
          setHydratedPickerSculptures((prev) => ({
            ...prev,
            [sc.id]: { ...(prev[sc.id] || {}), id: sc.id, previewDataUrl: savedUrl }
          }));
          setData((prev) => {
            if (!prev || !Array.isArray(prev.sculptures)) return prev;
            let changed = false;
            const nextSculptures = prev.sculptures.map((item) => {
              if (!item || item.id !== sc.id || item.previewDataUrl === savedUrl) return item;
              changed = true;
              return { ...item, previewDataUrl: savedUrl };
            });
            return changed ? { ...prev, sculptures: nextSculptures } : prev;
          });
        }
      });
    },
    [canBackfillThumbnails]
  );

  function renderProfileObjectPicker(kind, emptyCopy) {
    const isHeader = kind === 'header';
    const pickerTestId = isHeader ? 'profile-header-objects-picker' : 'profile-avatar-objects-picker';
    const cardPrefix = isHeader ? 'profile-header-pick-object-' : 'profile-avatar-pick-object-';
    const searchTestId = isHeader ? 'profile-header-objects-search' : 'profile-avatar-objects-search';
    const clearTestId = isHeader
      ? 'profile-header-objects-search-clear'
      : 'profile-avatar-objects-search-clear';
    const rawQuery = isHeader ? headerObjectQuery : avatarObjectQuery;
    const setQuery = isHeader ? setHeaderObjectQuery : setAvatarObjectQuery;
    const normalizedQuery = rawQuery.trim().toLowerCase();
    const showSearch = sculptures.length >= 8;
    const filteredSculptures =
      showSearch && normalizedQuery
        ? sculptures.filter((sc) => {
            const haystack = [
              sc.title,
              sc.parcelName,
              sc.landDisplayName,
              sc.description,
              sc.modelType,
              sc.customModel?.format
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            return haystack.includes(normalizedQuery);
          })
        : sculptures;

    return (
      <div className="profile-media-picker-panel" data-testid={pickerTestId}>
        {sculptures.length === 0 ? (
          <div className="profile-media-empty">{emptyCopy}</div>
        ) : (
          <>
            {showSearch && (
              <div className="profile-media-search-row">
                <input
                  type="search"
                  className="input profile-media-search-input"
                  data-testid={searchTestId}
                  aria-label="Search my 3D objects"
                  placeholder={`Search ${sculptures.length} 3D objects…`}
                  value={rawQuery}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {normalizedQuery && (
                  <>
                    <span className="profile-media-search-count mono" data-testid={`${searchTestId}-count`}>
                      {filteredSculptures.length}/{sculptures.length}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs profile-media-search-clear"
                      data-testid={clearTestId}
                      aria-label="Clear 3D object search"
                      onClick={() => setQuery('')}
                    >
                      ×
                    </button>
                  </>
                )}
              </div>
            )}
            {filteredSculptures.length === 0 ? (
              <div className="profile-media-empty">
                No 3D objects match &ldquo;{rawQuery.trim()}&rdquo;.{' '}
                <button
                  type="button"
                  className="btn btn-xs"
                  style={{ marginLeft: 6 }}
                  onClick={() => setQuery('')}
                >
                  Clear search
                </button>
              </div>
            ) : (
              <div className="profile-media-picker-grid">
                {filteredSculptures.map((sc) => {
                  const hydrated = hydratedPickerSculptures[sc.id];
                  const resolvedSc = hydrated ? { ...sc, ...hydrated } : sc;
                  const isActive =
                    active3dEditor?.kind === kind && active3dEditor?.sculpture?.id === sc.id;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      className={`profile-media-pick-card ${isActive ? 'is-active' : ''}`}
                      data-testid={`${cardPrefix}${sc.id}`}
                      onClick={() => setActive3dEditor({ kind, sculpture: resolvedSc })}
                    >
                      <div className="profile-media-pick-thumb">
                        <SculptureThumbnail
                          sculpture={resolvedSc}
                          variant="square"
                          allowWebgl
                          preferDirectPreview
                          hydrateOnVisible
                          onHydrated={handleHydratedPickerSculpture}
                          onLiveRendered={canBackfillThumbnails ? handleLiveRenderedThumbnail : null}
                        />
                      </div>
                      <span className="profile-media-pick-name">{sc.title || '3D Object'}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
        {active3dEditor?.kind === kind && active3dEditor.sculpture && (
          <ProfileObjectAngleEditor
            sculpture={active3dEditor.sculpture}
            targetKind={kind}
            onApplyImage={(dataUrl) => handleApplyRendered3dImage(dataUrl, kind)}
            onCancel={() => setActive3dEditor(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop profile-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={profile?.username ? `Profile @${profile.username}` : 'Creator Profile'}
      data-testid="profile-modal"
      onClick={onClose}
    >
      <div className="modal-card profile-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header profile-modal-header" style={{ marginBottom: 10 }}>
          <DesktopWindowControls
            viewLabel={profile?.username ? `Profile @${profile.username}` : 'Profile'}
          />
          <h2 className="modal-title profile-modal-title">
            <UserHandleBadge
              user={profile || (isOwnTarget ? user : null)}
              username={displayUsername || (isOwnTarget ? user?.username || '' : '')}
              avatarImage={liveAvatarSrc || (isOwnTarget ? user?.avatarImage || '' : '')}
              fallback="Profile"
              size="md"
              onAvatarClick={
                profile && !isLockedPrivate ? () => openMediaLightbox('avatar') : null
              }
              avatarAriaLabel="View profile image larger"
              avatarTitle="Click to view profile image larger"
              avatarTestId="profile-header-mini-avatar-btn"
            />
          </h2>
          <div className="profile-modal-header-actions">
            <GlobalNotificationBell compact testId="profile-modal-notif-bell-btn" />
            {isOwner && (
              <button
                type="button"
                className={`btn btn-sm profile-settings-gear-btn ${settingsOpen ? 'is-open' : ''}`}
                data-testid="profile-settings-gear-btn"
                aria-label="User settings"
                aria-expanded={settingsOpen}
                title={settingsOpen ? 'Hide settings' : 'User settings (units, wallet & paired agent)'}
                onClick={() => setSettingsOpen((prev) => !prev)}
              >
                <XeroIcon emoji="⚙️" size={16} />
              </button>
            )}
            {isOwner && !editing && (
              <button
                type="button"
                className="btn btn-sm btn-primary profile-edit-header-btn"
                onClick={() => openEditMode()}
                data-testid="profile-edit-btn"
                aria-label="Edit profile"
                title="Edit Profile"
              >
                <XeroIcon emoji="✏️" size={13} />
                <span className="profile-edit-btn-label">Edit</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm is-red-close-btn"
              onClick={onClose}
              aria-label="Close profile"
              title="Close"
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>

        {loading ? (
          <div
            className="card"
            style={{
              padding: 24,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--muted)',
              fontSize: 13
            }}
          >
            <SprayCanPendingLoader
              size={30}
              label="Loading profile…"
              testId="profile-loading-spray-loader"
            />
          </div>
        ) : loadError || !profile ? (
          <div className="card" style={{ padding: 16, textAlign: 'center', color: '#fda4af', fontSize: 13 }}>
            <XeroIcon emoji="⚠️" size={16} /> {loadError || 'Profile not found.'}
          </div>
        ) : isLockedPrivate ? (
          <div
            className="card profile-private-gate"
            data-testid="profile-private-gate"
            role="status"
          >
            <XeroIcon emoji="🔒" size={28} />
            <strong>
              {profile.username ? `@${profile.username}` : 'This profile'} is private
            </strong>
            <p>
              This creator has turned off their public profile in Settings. Only they can view
              their profile details, lands, and activity history.
            </p>
          </div>
        ) : (
          <div
            ref={profileBodyScroll.ref}
            className="profile-modal-body has-scroll-edge-fade is-pseudo-scroll-fade"
            data-has-scroll-top={profileBodyScroll.edges.top ? 'true' : 'false'}
            data-has-scroll-bottom={profileBodyScroll.edges.bottom ? 'true' : 'false'}
            onScroll={profileBodyScroll.onScroll}
          >
            {/* Hidden file inputs always mounted for owner so banner/avatar + buttons work immediately */}
            {isOwner && (
              <>
                <input
                  ref={avatarFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  data-testid="profile-avatar-file-input"
                  style={{ display: 'none' }}
                  onChange={(e) => handleImageUpload(e, 'avatar')}
                />
                <input
                  ref={headerFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  data-testid="profile-header-file-input"
                  style={{ display: 'none' }}
                  onChange={(e) => handleImageUpload(e, 'header')}
                />
              </>
            )}

            {/* Clean Public Profile Banner & Identity Card */}
            <div className="card profile-hero-card">
              <div
                className="profile-public-banner is-expandable"
                data-testid="public-profile-banner"
                data-header-preset={headerPreset ? headerPreset.id : 'custom'}
                style={headerPreset ? { background: headerPreset.background } : undefined}
                onClick={(e) => {
                  if (
                    e.target?.closest?.(
                      'button, a, input, textarea, select, [role="button"], .profile-banner-avatar-wrap, .eth-address-badge, .info-tip-wrap'
                    )
                  ) {
                    return;
                  }
                  openMediaLightbox('header');
                }}
              >
                {headerBgImageUrl && (
                  <img
                    className="profile-banner-bg-img"
                    src={headerBgImageUrl}
                    alt=""
                    data-testid="profile-banner-bg-img"
                  />
                )}
                <div className="profile-banner-grid-overlay" aria-hidden="true" />
                <div className="profile-banner-scrim" aria-hidden="true" />
                <button
                  type="button"
                  className="profile-banner-expand-hit"
                  data-testid="profile-banner-expand-btn"
                  aria-label="View profile banner larger"
                  title="Click to view banner larger"
                  onClick={(e) => {
                    e.stopPropagation();
                    openMediaLightbox('header');
                  }}
                />

                {/* Top Row: Role Badge + User Number Pill */}
                <div className="profile-banner-top">
                  <span className="profile-banner-role-pill">
                    <XeroIcon emoji={profile.accountType === 'agent' ? '🤖' : '🎨'} size={11} />
                    <span>{profile.accountType === 'agent' ? 'AI Steward' : 'Creator'}</span>
                  </span>

                  <div className="profile-banner-top-right">
                    {userNumberLabel && (
                      <span
                        className="profile-user-number-pill mono"
                        data-testid="profile-user-number"
                        title={`SPRAY.LAND Member ${userNumberLabel}`}
                      >
                        USER {userNumberLabel}
                      </span>
                    )}
                    {isOwner && !editing && !hasCustomHeader && (
                      <button
                        type="button"
                        className={`profile-banner-add-plus-btn${mediaBusy === 'header' ? ' is-spray-pending' : ''}`}
                        data-testid="profile-add-header-btn"
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditMode('header');
                        }}
                        title="Add a custom header banner image"
                      >
                        {mediaBusy === 'header' ? (
                          <SprayCanPendingLoader size={14} label="Optimizing…" />
                        ) : (
                          <>
                            <span className="profile-plus-glyph" aria-hidden="true">+</span>
                            <span>Add Banner</span>
                          </>
                        )}
                      </button>
                    )}
                    {isOwner && editing && (
                      <button
                        type="button"
                        className={`profile-banner-edit-chip${mediaBusy === 'header' ? ' is-spray-pending' : ''}`}
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          headerFileInputRef.current?.click();
                        }}
                        title="Upload a custom profile header background"
                      >
                        {mediaBusy === 'header' ? (
                          <SprayCanPendingLoader size={13} label="Optimizing…" />
                        ) : (
                          <>
                            <XeroIcon emoji="🖼️" size={11} /> Header
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Bottom Row: Profile Icon (Bio Image) + Username & Identity */}
                <div className="profile-banner-bottom">
                  <div className="profile-banner-avatar-wrap">
                    <button
                      type="button"
                      className="profile-avatar profile-banner-avatar is-expandable"
                      data-testid="profile-avatar-expand-btn"
                      aria-label="View profile image larger"
                      title="Click to view profile image larger"
                      onClick={(e) => {
                        e.stopPropagation();
                        openMediaLightbox('avatar');
                      }}
                    >
                      {liveAvatarSrc ? (
                        <img
                          src={liveAvatarSrc}
                          alt={profile.displayName}
                          data-testid="profile-banner-avatar-img"
                        />
                      ) : (
                        <div
                          className="profile-default-emblem"
                          data-testid="profile-default-avatar"
                          aria-label="Default SPRAY.LAND creator icon"
                        >
                          <BrandLogo
                            variant="mark"
                            size={44}
                            decorative
                            className="profile-default-emblem-svg"
                          />
                          <span className="profile-default-emblem-monogram">{monogram}</span>
                        </div>
                      )}
                    </button>
                    {isOwner && !editing && !hasCustomAvatar && (
                      <button
                        type="button"
                        className="profile-avatar-add-plus-btn"
                        data-testid="profile-add-avatar-btn"
                        aria-label="Add bio image"
                        title="Add your profile bio image"
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditMode('avatar');
                        }}
                      >
                        +
                      </button>
                    )}
                    {isOwner && editing && (
                      <button
                        type="button"
                        className="profile-avatar-edit-dot"
                        aria-label="Upload bio image"
                        title="Change bio image"
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          avatarFileInputRef.current?.click();
                        }}
                      >
                        <XeroIcon emoji="📷" size={11} />
                      </button>
                    )}
                  </div>

                  <div className="profile-banner-identity">
                    <div className="profile-banner-username-row">
                      <strong className="profile-banner-username" data-testid="profile-handle">
                        {displayUsername
                          ? `@${displayUsername}`
                          : profile.accountType === 'agent'
                          ? profile.displayName || 'AI Agent'
                          : userNumberLabel
                          ? `Creator ${userNumberLabel}`
                          : 'Creator'}
                      </strong>
                    </div>
                    <div className="profile-banner-sub-row">
                      {profile.walletAddress && (
                        <EthAddressBadge
                          address={profile.walletAddress}
                          className="profile-banner-meta-pill"
                          testId="profile-wallet-address"
                          copyTestId="profile-wallet-copy-btn"
                        />
                      )}
                      {profile.joinedAt && (
                        <span className="profile-banner-meta-pill">
                          Joined {formatMonthYear(profile.joinedAt)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="profile-hero-content">
                {/* Bio Display */}
                {!editing && (
                  <div className="profile-bio-block" data-testid="profile-bio">
                    {profile.bio ? (
                      <p className="profile-bio-text">{profile.bio}</p>
                    ) : isOwner ? (
                      <p className="profile-bio-placeholder">
                        No bio yet — tap <strong>Edit Profile</strong> to add your bio, icon, and
                        banner header.
                      </p>
                    ) : (
                      <p className="profile-bio-placeholder">No bio added yet.</p>
                    )}
                  </div>
                )}

                {/* Share Public Profile Bar */}
                <div className="profile-share-bar">
                  {isOwner && !isProfilePublic && (
                    <span
                      className="badge profile-private-owner-badge"
                      data-testid="profile-private-owner-badge"
                    >
                      <XeroIcon emoji="🔒" size={12} /> Private Profile (hidden from others)
                    </span>
                  )}
                  {publicProfileUrl && (
                    <button
                      type="button"
                      className={`btn btn-xs profile-public-link-btn is-icon-only-link ${
                        copiedKey === 'profile-share' ? 'is-copy-confirmed' : ''
                      }`}
                      data-testid="profile-share-btn"
                      aria-label="Share profile"
                      title="Share profile (link, X, Instagram, QR & more)"
                      onClick={() => {
                        const opened = openShareHub({
                          kind: 'profile',
                          title: `@${profile.username || 'creator'}`,
                          username: profile.username || '',
                          subtitle: 'SPRAY.LAND Profile',
                          shareUrl: publicProfileUrl,
                          previewImageUrl: profile.headerImage || profile.avatarImage || ''
                        });
                        if (!opened) {
                          handleCopyUrl('profile-share', publicProfileUrl, 'profile link');
                        }
                      }}
                    >
                      {copiedKey === 'profile-share' ? (
                        '✓'
                      ) : (
                        <>
                          <ShareIcon size={13} /> Share
                        </>
                      )}
                    </button>
                  )}
                  <InfoTip title="Share Profile & Paired Agent Updates">
                    {isProfilePublic ? (
                      <>
                        Copy your public profile link (
                        <code>?u=@{profile.username || 'handle'}</code>) to share your lands,
                        sculptures, and bio anywhere. When your account is paired with an AI agent (
                        <code>GLP-...</code>), your paired agent can also inspect and update your{' '}
                        <code>@username</code>, <code>bio</code>, <code>avatarImage</code>, and{' '}
                        <code>headerImage</code> directly via MCP tools <code>get_my_profile</code>{' '}
                        and <code>update_profile</code>.
                      </>
                    ) : (
                      <>
                        Your public profile is currently turned <strong>OFF</strong> — other
                        visitors only see a private lock notice. Turn <strong>Public Profile</strong>{' '}
                        back ON anytime inside ⚙️ Settings to re-enable your shareable link.
                      </>
                    )}
                  </InfoTip>
                </div>

                {saveNotice && (
                  <div className="profile-success-banner" role="status">
                    <XeroIcon emoji="✅" size={13} /> {saveNotice}
                  </div>
                )}

                {isOwner && settingsOpen && (
                  <div
                    className="profile-settings-panel"
                    data-testid="profile-settings-panel"
                    role="region"
                    aria-label="User settings"
                  >
                    <div className="profile-settings-panel-head">
                      <strong>
                        <XeroIcon emoji="⚙️" size={13} /> User Settings
                      </strong>
                      <InfoTip title="User Settings & Paired Agent Profile Sync">
                        Toggle your Public Profile visibility, customize your Measurement Units,
                        toggle 6-DoF ARCore calibration, manage your Wallet &amp; Payout address, or
                        let your paired MCP agent update your profile using{' '}
                        <code>get_my_profile</code> and <code>update_profile</code>.
                      </InfoTip>
                    </div>

                    <div className="profile-settings-group-label">Privacy &amp; Account</div>

                    <div
                      className="unit-setting-card profile-public-setting-card"
                      data-testid="profile-public-setting"
                      data-public-profile={isProfilePublic ? 'true' : 'false'}
                    >
                      <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                        <div className="ar-settings-toggle-copy">
                          <strong>
                            <XeroIcon emoji={isProfilePublic ? '🌐' : '🔒'} size={13} /> Public
                            Profile
                          </strong>
                          <span>
                            {isProfilePublic
                              ? 'Anyone with your profile link can view your bio, lands, sculptures & score.'
                              : 'Private — hidden from other visitors. Only you can view your profile.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isProfilePublic}
                          aria-label="Toggle Public Profile"
                          data-testid="setting-toggle-public-profile"
                          disabled={privacyBusy}
                          className={`btn btn-xs ar-setting-switch-btn ${
                            isProfilePublic ? 'btn-primary is-on' : ''
                          }${privacyBusy ? ' is-spray-pending' : ''}`}
                          onClick={handleTogglePublicProfile}
                        >
                          {privacyBusy ? (
                            <SprayCanPendingLoader size={13} />
                          ) : isProfilePublic ? (
                            'ON'
                          ) : (
                            'OFF'
                          )}
                        </button>
                      </div>
                    </div>

                    <div
                      className="unit-setting-card profile-privacy-setting-card"
                      data-testid="profile-agent-names-setting"
                      data-show-agent-names={showAgentNames ? 'true' : 'false'}
                    >
                      <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                        <div className="ar-settings-toggle-copy">
                          <strong>
                            <span className="profile-ai-pill is-inline" aria-hidden="true">AI</span>{' '}
                            Show Agent Names in Activity
                          </strong>
                          <span>
                            {showAgentNames
                              ? 'Visible — AI-placed items and recent activities show your paired agent name with an AI badge linked to your primary account.'
                              : 'Hidden (default) — AI-placed items show your primary @username with an AI badge and collaborator info.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showAgentNames}
                          aria-label="Toggle Show Agent Names in Activity"
                          data-testid="setting-toggle-show-agent-names"
                          disabled={agentNamePrefBusy}
                          className={`btn btn-xs ar-setting-switch-btn ${
                            showAgentNames ? 'btn-primary is-on' : ''
                          }${agentNamePrefBusy ? ' is-spray-pending' : ''}`}
                          onClick={handleToggleShowAgentNames}
                        >
                          {agentNamePrefBusy ? (
                            <SprayCanPendingLoader size={13} />
                          ) : showAgentNames ? (
                            'ON'
                          ) : (
                            'OFF'
                          )}
                        </button>
                      </div>
                    </div>

                    {(profile?.email || user?.email) && (
                      <div
                        className="unit-setting-card profile-owner-email-card"
                        data-testid="profile-owner-email"
                      >
                        <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                          <div className="ar-settings-toggle-copy">
                            <strong>
                              <XeroIcon emoji="🔒" size={12} /> Account Email (Private)
                            </strong>
                            <span className="mono">{profile?.email || user?.email}</span>
                            <span>Only visible to you in your profile — never shown publicly.</span>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="profile-settings-group-label">Key Menu</div>

                    <div
                      className="unit-setting-card profile-menu-setting-card"
                      data-testid="profile-activities-menu-setting"
                      data-show-activities-menu={showActivitiesMenu ? 'true' : 'false'}
                    >
                      <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                        <div className="ar-settings-toggle-copy">
                          <strong>
                            <XeroIcon emoji="🎮" size={13} /> Show Activities in Key Menu
                          </strong>
                          <span>
                            {showActivitiesMenu
                              ? 'Visible — Activities & Games shortcut is shown in your main menu bar.'
                              : 'Hidden (default) — turn ON to show Activities in your main menu bar.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showActivitiesMenu}
                          aria-label="Toggle Show Activities in Key Menu"
                          data-testid="setting-toggle-show-activities-menu"
                          disabled={menuPrefBusyKey === 'showActivitiesMenu'}
                          className={`btn btn-xs ar-setting-switch-btn ${
                            showActivitiesMenu ? 'btn-primary is-on' : ''
                          }${menuPrefBusyKey === 'showActivitiesMenu' ? ' is-spray-pending' : ''}`}
                          onClick={() => handleToggleKeyMenuPref('showActivitiesMenu')}
                        >
                          {menuPrefBusyKey === 'showActivitiesMenu' ? (
                            <SprayCanPendingLoader size={13} />
                          ) : showActivitiesMenu ? (
                            'ON'
                          ) : (
                            'OFF'
                          )}
                        </button>
                      </div>
                    </div>

                    <div
                      className="unit-setting-card profile-menu-setting-card"
                      data-testid="profile-governance-menu-setting"
                      data-show-governance-menu={showGovernanceMenu ? 'true' : 'false'}
                    >
                      <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                        <div className="ar-settings-toggle-copy">
                          <strong>
                            <XeroIcon emoji="🏛️" size={13} /> Show Governance in Key Menu
                          </strong>
                          <span>
                            {showGovernanceMenu
                              ? 'Visible — Land Governance & Proposals shortcut is shown in your main menu bar.'
                              : 'Hidden (default) — turn ON to show Governance in your main menu bar.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showGovernanceMenu}
                          aria-label="Toggle Show Governance in Key Menu"
                          data-testid="setting-toggle-show-governance-menu"
                          disabled={menuPrefBusyKey === 'showGovernanceMenu'}
                          className={`btn btn-xs ar-setting-switch-btn ${
                            showGovernanceMenu ? 'btn-primary is-on' : ''
                          }${menuPrefBusyKey === 'showGovernanceMenu' ? ' is-spray-pending' : ''}`}
                          onClick={() => handleToggleKeyMenuPref('showGovernanceMenu')}
                        >
                          {menuPrefBusyKey === 'showGovernanceMenu' ? (
                            <SprayCanPendingLoader size={13} />
                          ) : showGovernanceMenu ? (
                            'ON'
                          ) : (
                            'OFF'
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="profile-settings-group-label">Preferences &amp; AR</div>

                    <MeasurementUnitSetting />

                    <ArTrackingSettings
                      webxrSupported={webxrSupported}
                      webxrActive={webxrActive}
                      onEnableWebxr={onEnableWebxr}
                      onDisableWebxr={onDisableWebxr}
                    />

                    <div
                      className="unit-setting-card profile-telemetry-setting-card"
                      data-testid="profile-telemetry-setting"
                      data-telemetry-enabled={telemetryEnabled ? 'true' : 'false'}
                    >
                      <div className="ar-settings-toggle-row" style={{ borderTop: 'none', paddingTop: 0 }}>
                        <div className="ar-settings-toggle-copy">
                          <strong>
                            <XeroIcon emoji="📊" size={13} /> Diagnostic Telemetry
                          </strong>
                          <span>
                            {telemetryEnabled
                              ? 'Anonymous sensor & calibration metrics (coarse 6-char geohash, zero video frames) help improve AR lock accuracy.'
                              : 'Opted out — no diagnostic or funnel events are sent from this browser.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={telemetryEnabled}
                          aria-label="Toggle Diagnostic Telemetry"
                          data-testid="setting-toggle-telemetry"
                          className={`btn btn-xs ar-setting-switch-btn ${
                            telemetryEnabled ? 'btn-primary is-on' : ''
                          }`}
                          onClick={handleToggleTelemetry}
                        >
                          {telemetryEnabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    </div>

                    <div className="profile-settings-group-label">Connected Agents</div>

                    <div className="profile-settings-agent-note" data-testid="profile-agent-sync-note">
                      <XeroIcon emoji="🤖" size={13} />
                      <span>
                        <strong>Paired Agent Profile Updates:</strong> Connected <code>GLP-...</code>{' '}
                        agents can read &amp; update your <code>@username</code>, <code>bio</code>,
                        avatar, and banner via MCP <code>get_my_profile</code> &amp;{' '}
                        <code>update_profile</code>.
                      </span>
                    </div>

                    {(onOpenWalletSettings || onLogout) && (
                      <div className="profile-settings-actions">
                        {onOpenWalletSettings && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            data-testid="profile-settings-wallet-btn"
                            onClick={() => {
                              onClose?.();
                              onOpenWalletSettings();
                            }}
                          >
                            <XeroIcon emoji="💳" size={12} /> Wallet &amp; Payouts
                          </button>
                        )}
                        {onLogout && (
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            data-testid="profile-settings-logout-btn"
                            onClick={() => {
                              onClose?.();
                              onLogout();
                            }}
                          >
                            <XeroIcon emoji="🚪" size={12} /> Sign Out
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Owner Edit Form */}
            {isOwner && editing && (
              <form
                className="card profile-edit-card"
                data-testid="profile-edit-form"
                onSubmit={handleSaveProfile}
                noValidate
              >
                <div className="profile-edit-section-head">
                  <strong style={{ fontSize: 13.5 }}>
                    <XeroIcon emoji="✏️" size={14} /> Customize Profile Banner, Bio Image &amp; Bio
                  </strong>
                  <InfoTip title="Profile Banner & Image Tips">
                    Your public banner above updates live as you edit. Upload any PNG, JPEG, or WebP
                    photo (auto-cropped to a crisp 512×512 icon or 1200×400 widescreen banner), frame
                    and render any of your placed 3D objects in HD, choose a saved Camera Snapshot,
                    paste an HTTPS image URL, or pick a curated header background preset.
                  </InfoTip>
                </div>

                {/* Bio Image (Profile Icon) Controls */}
                <div className="profile-media-block" data-testid="profile-avatar-editor-block">
                  <div className="profile-media-head">
                    <span className="field-label" style={{ marginBottom: 0 }}>
                      Bio Image (Profile Icon)
                    </span>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`btn btn-xs btn-primary${mediaBusy === 'avatar' ? ' is-spray-pending' : ''}`}
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          avatarFileInputRef.current?.click();
                        }}
                      >
                        {mediaBusy === 'avatar' ? (
                          <SprayCanPendingLoader size={13} label="Optimizing…" />
                        ) : (
                          <>
                            <XeroIcon emoji="📷" size={11} /> Upload Photo
                          </>
                        )}
                      </button>
                      {(avatarInput || profile.avatarImage) && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={Boolean(mediaBusy)}
                          onClick={() => {
                            setAvatarInput('');
                            setAvatarDirty(true);
                            setMediaError('');
                            if (active3dEditor?.kind === 'avatar') setActive3dEditor(null);
                          }}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Source Tabs: Image/URL, Placed 3D Objects, Saved Snapshots */}
                  <div className="profile-media-source-tabs" role="tablist" aria-label="Bio image source">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={avatarMediaTab === 'upload'}
                      className={`btn btn-xs ${avatarMediaTab === 'upload' ? 'btn-primary' : ''}`}
                      data-testid="profile-avatar-tab-upload"
                      onClick={() => setAvatarMediaTab('upload')}
                    >
                      <XeroIcon emoji="📷" size={12} /> Image / URL
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={avatarMediaTab === 'objects'}
                      className={`btn btn-xs ${avatarMediaTab === 'objects' ? 'btn-primary' : ''}`}
                      data-testid="profile-avatar-tab-objects"
                      onClick={() => setAvatarMediaTab('objects')}
                    >
                      <XeroIcon emoji="🧊" size={12} /> My 3D Objects ({sculptures.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={avatarMediaTab === 'snapshots'}
                      className={`btn btn-xs ${avatarMediaTab === 'snapshots' ? 'btn-primary' : ''}`}
                      data-testid="profile-avatar-tab-snapshots"
                      onClick={() => setAvatarMediaTab('snapshots')}
                    >
                      <XeroIcon emoji="📸" size={12} /> My Snapshots ({editableSnapshots.length})
                    </button>
                  </div>

                  {avatarMediaTab === 'upload' && (
                    <input
                      type="text"
                      inputMode="url"
                      className="input"
                      aria-label="Bio image URL"
                      placeholder="Or paste an https:// image URL…"
                      value={
                        avatarInput.startsWith('data:') || avatarInput.startsWith('/api/')
                          ? ''
                          : avatarInput
                      }
                      onChange={(e) => {
                        setAvatarInput(e.target.value.trim());
                        setAvatarDirty(true);
                        setMediaError('');
                      }}
                    />
                  )}

                  {avatarMediaTab === 'objects' &&
                    renderProfileObjectPicker(
                      'avatar',
                      'Place a 3D artwork or model in the world first to render it here in HD!'
                    )}

                  {avatarMediaTab === 'snapshots' && (
                    <div className="profile-media-picker-panel" data-testid="profile-avatar-snapshots-picker">
                      {editableSnapshots.length === 0 ? (
                        <div className="profile-media-empty">
                          No camera snapshots on file yet. Take an AR snapshot on a land to use it here!
                        </div>
                      ) : (
                        <div className="profile-media-picker-grid">
                          {editableSnapshots.map((snap) => {
                            const rawImg = snap.thumbUrl || snap.imageUrl || '';
                            const src = rawImg.startsWith('/api/') ? resolveApiUrl(rawImg) || rawImg : rawImg;
                            return (
                              <button
                                key={snap.id}
                                type="button"
                                className="profile-media-pick-card"
                                data-testid={`profile-avatar-pick-snapshot-${snap.id}`}
                                disabled={Boolean(mediaBusy)}
                                onClick={() => handleSelectSnapshotForProfile(snap, 'avatar')}
                              >
                                <div className="profile-media-pick-thumb">
                                  <img
                                    src={src}
                                    alt={snap.modelName || snap.landName || 'Snapshot'}
                                    loading="lazy"
                                    decoding="async"
                                  />
                                </div>
                                <span className="profile-media-pick-name">
                                  {snap.modelName || snap.landName || 'Snapshot'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {(avatarInput.startsWith('data:') || avatarInput.startsWith('/api/')) && (
                    <div className="profile-media-hint mono">
                      {avatarInput.startsWith('data:')
                        ? `✓ Custom bio image ready (${Math.round(avatarInput.length / 1024)} KB)`
                        : '✓ Selected snapshot / hosted bio image ready'}
                    </div>
                  )}
                  {avatarDirty && !localAvatarValidation.ok && (
                    <div className="profile-media-err">{localAvatarValidation.error}</div>
                  )}
                </div>

                {/* Profile Header (Banner Background) Controls */}
                <div className="profile-media-block" data-testid="profile-header-editor-block">
                  <div className="profile-media-head">
                    <span className="field-label" style={{ marginBottom: 0 }}>
                      Profile Header Background
                    </span>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`btn btn-xs btn-primary${mediaBusy === 'header' ? ' is-spray-pending' : ''}`}
                        disabled={Boolean(mediaBusy)}
                        onClick={(e) => {
                          e.stopPropagation();
                          headerFileInputRef.current?.click();
                        }}
                      >
                        {mediaBusy === 'header' ? (
                          <SprayCanPendingLoader size={13} label="Optimizing…" />
                        ) : (
                          <>
                            <XeroIcon emoji="🖼️" size={11} /> Upload Header
                          </>
                        )}
                      </button>
                      {headerInput && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={Boolean(mediaBusy)}
                          onClick={() => {
                            setHeaderInput('');
                            setHeaderDirty(true);
                            setMediaError('');
                            if (active3dEditor?.kind === 'header') setActive3dEditor(null);
                          }}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Source Tabs: Image/Presets, Placed 3D Objects, Saved Snapshots */}
                  <div className="profile-media-source-tabs" role="tablist" aria-label="Profile banner source">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={headerMediaTab === 'upload'}
                      className={`btn btn-xs ${headerMediaTab === 'upload' ? 'btn-primary' : ''}`}
                      data-testid="profile-header-tab-upload"
                      onClick={() => setHeaderMediaTab('upload')}
                    >
                      <XeroIcon emoji="🖼️" size={12} /> Image / Presets
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={headerMediaTab === 'objects'}
                      className={`btn btn-xs ${headerMediaTab === 'objects' ? 'btn-primary' : ''}`}
                      data-testid="profile-header-tab-objects"
                      onClick={() => setHeaderMediaTab('objects')}
                    >
                      <XeroIcon emoji="🧊" size={12} /> My 3D Objects ({sculptures.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={headerMediaTab === 'snapshots'}
                      className={`btn btn-xs ${headerMediaTab === 'snapshots' ? 'btn-primary' : ''}`}
                      data-testid="profile-header-tab-snapshots"
                      onClick={() => setHeaderMediaTab('snapshots')}
                    >
                      <XeroIcon emoji="📸" size={12} /> My Snapshots ({editableSnapshots.length})
                    </button>
                  </div>

                  {headerMediaTab === 'upload' && (
                    <>
                      {/* Curated Background Theme Presets */}
                      <div
                        className="profile-header-presets"
                        role="group"
                        aria-label="Profile header background presets"
                      >
                        {PROFILE_HEADER_PRESETS.map((preset) => {
                          const active =
                            (headerInput || 'preset:cyber-grid').toLowerCase() === preset.token;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className={`profile-preset-swatch ${active ? 'is-active' : ''}`}
                              style={{ background: preset.background }}
                              aria-pressed={active}
                              aria-label={`Header preset: ${preset.label}`}
                              title={preset.label}
                              onClick={() => {
                                setHeaderInput(preset.token);
                                setHeaderDirty(true);
                                setMediaError('');
                              }}
                            >
                              <span className="profile-preset-label">{preset.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <input
                        type="text"
                        inputMode="url"
                        className="input"
                        aria-label="Profile header URL"
                        placeholder="Or paste an https:// banner image URL…"
                        value={
                          headerInput.startsWith('data:') ||
                          headerInput.startsWith('preset:') ||
                          headerInput.startsWith('/api/')
                            ? ''
                            : headerInput
                        }
                        onChange={(e) => {
                          setHeaderInput(e.target.value.trim());
                          setHeaderDirty(true);
                          setMediaError('');
                        }}
                      />
                    </>
                  )}

                  {headerMediaTab === 'objects' &&
                    renderProfileObjectPicker(
                      'header',
                      'Place a 3D artwork or model in the world first to frame & render it as an HD banner!'
                    )}

                  {headerMediaTab === 'snapshots' && (
                    <div className="profile-media-picker-panel" data-testid="profile-header-snapshots-picker">
                      {editableSnapshots.length === 0 ? (
                        <div className="profile-media-empty">
                          No camera snapshots on file yet. Take an AR snapshot on a land to use it as your banner!
                        </div>
                      ) : (
                        <div className="profile-media-picker-grid">
                          {editableSnapshots.map((snap) => {
                            const rawImg = snap.thumbUrl || snap.imageUrl || '';
                            const src = rawImg.startsWith('/api/') ? resolveApiUrl(rawImg) || rawImg : rawImg;
                            return (
                              <button
                                key={snap.id}
                                type="button"
                                className="profile-media-pick-card"
                                data-testid={`profile-header-pick-snapshot-${snap.id}`}
                                disabled={Boolean(mediaBusy)}
                                onClick={() => handleSelectSnapshotForProfile(snap, 'header')}
                              >
                                <div className="profile-media-pick-thumb">
                                  <img
                                    src={src}
                                    alt={snap.modelName || snap.landName || 'Snapshot'}
                                    loading="lazy"
                                    decoding="async"
                                  />
                                </div>
                                <span className="profile-media-pick-name">
                                  {snap.modelName || snap.landName || 'Snapshot'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {(headerInput.startsWith('data:') || headerInput.startsWith('/api/')) && (
                    <div className="profile-media-hint mono">
                      {headerInput.startsWith('data:')
                        ? `✓ Custom header photo ready (${Math.round(headerInput.length / 1024)} KB)`
                        : '✓ Selected snapshot / hosted header banner ready'}
                    </div>
                  )}
                  {headerDirty && !localHeaderValidation.ok && (
                    <div className="profile-media-err">{localHeaderValidation.error}</div>
                  )}
                </div>

                {mediaError && (
                  <div className="profile-error-banner" role="alert">
                    <XeroIcon emoji="⚠️" size={14} /> {mediaError}
                  </div>
                )}

                <div>
                  <label className="field-label" htmlFor="profile-edit-username">
                    <span>Username (unique across SPRAY.LAND)</span>
                  </label>
                  <div className="profile-username-input-wrap">
                    <span className="profile-username-at" aria-hidden="true">
                      @
                    </span>
                    <input
                      id="profile-edit-username"
                      aria-label="Username"
                      className="input profile-username-input"
                      type="text"
                      maxLength={24}
                      value={usernameInput}
                      onChange={(e) => {
                        setUsernameDirty(true);
                        setUsernameInput(e.target.value.replace(/\s+/g, ''));
                      }}
                      placeholder="your_handle"
                      required
                    />
                  </div>
                  <div
                    className={`profile-availability-status is-${availability.state}`}
                    data-testid="profile-username-status"
                    role="status"
                    aria-live="polite"
                  >
                    {availability.state === 'checking' ? (
                      <SprayCanPendingLoader size={13} />
                    ) : (
                      <XeroIcon
                        emoji={
                          availability.state === 'available' || availability.state === 'ready'
                            ? '✅'
                            : '⚠️'
                        }
                        size={13}
                      />
                    )}
                    <span>{availability.message}</span>
                  </div>
                  {availability.state === 'taken' && availability.suggestions?.length > 0 && (
                    <div
                      className="username-suggestions-row"
                      data-testid="profile-username-suggestions"
                    >
                      <span className="username-suggestions-label">Available now:</span>
                      {availability.suggestions.map((handle) => (
                        <button
                          key={handle}
                          type="button"
                          className="btn btn-xs username-suggestion-chip"
                          onClick={() => {
                            setSaveError('');
                            setUsernameDirty(true);
                            setUsernameInput(handle);
                          }}
                        >
                          @{handle}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div className="field-label">
                    <label htmlFor="profile-edit-bio">Bio</label>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                      {bioInput.length}/{BIO_MAX_LEN}
                    </span>
                  </div>
                  <EmojiTextarea
                    id="profile-edit-bio"
                    aria-label="Bio"
                    className="textarea"
                    rows={3}
                    maxLength={BIO_MAX_LEN}
                    value={bioInput}
                    onChange={(e) => {
                      setBioDirty(true);
                      setBioInput(e.target.value);
                    }}
                    placeholder="Share your artistic style, cities you sculpt in, or links... (type : for emojis)"
                  />
                </div>

                {saveError && (
                  <div className="profile-error-banner" role="alert">
                    <XeroIcon emoji="⚠️" size={14} /> {saveError}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving}
                    onClick={() => {
                      setUsernameInput(String(profile?.username || user?.username || ''));
                      setBioInput(
                        profile?.bio !== undefined
                          ? String(profile.bio)
                          : String(user?.bio || '')
                      );
                      setAvatarInput(String(profile?.avatarImage || user?.avatarImage || ''));
                      setHeaderInput(String(profile?.headerImage || user?.headerImage || ''));
                      setUsernameDirty(false);
                      setBioDirty(false);
                      setAvatarDirty(false);
                      setHeaderDirty(false);
                      setActive3dEditor(null);
                      setMediaError('');
                      setEditing(false);
                      setSaveError('');
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    disabled={!canSaveEdit}
                    data-testid="profile-save-btn"
                  >
                    {saving ? (
                      <SprayCanPendingLoader size={15} label="Saving…" testId="profile-save-spray-loader" />
                    ) : (
                      <>
                        <XeroIcon emoji="💾" size={13} /> Save Profile
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

            {/* Organized Overview Card: KPI Stats + Feature Rating */}
            <section
              className="card profile-overview-card"
              data-testid="profile-overview-card"
              aria-label="Creator overview and stats"
            >
              <div className="profile-section-eyebrow">Overview</div>
              <div className="profile-stats-grid" data-testid="profile-stats-grid">
                <button
                  type="button"
                  className={`profile-stat-box is-interactive ${activeTab === 'lands' ? 'is-active-tab' : ''}`.trim()}
                  data-testid="profile-stat-lands"
                  aria-pressed={activeTab === 'lands'}
                  title="Jump to Lands tab"
                  onClick={() => jumpToProfileTab('lands')}
                >
                  <div className="profile-stat-val mono">{stats.landCount}</div>
                  <div className="profile-stat-lbl">Lands</div>
                </button>
                <button
                  type="button"
                  className={`profile-stat-box is-interactive ${activeTab === 'starred' ? 'is-active-tab' : ''}`.trim()}
                  data-testid="profile-stat-starred"
                  aria-pressed={activeTab === 'starred'}
                  title="Jump to Starred Lands tab"
                  onClick={() => jumpToProfileTab('starred')}
                >
                  <div className="profile-stat-val mono">
                    {starredLands.length || Number(stats.starredLandCount || 0)}
                  </div>
                  <div className="profile-stat-lbl">Starred</div>
                </button>
                <button
                  type="button"
                  className={`profile-stat-box is-interactive ${activeTab === 'sculptures' ? 'is-active-tab' : ''}`.trim()}
                  data-testid="profile-stat-sculptures"
                  aria-pressed={activeTab === 'sculptures'}
                  title="Jump to Sculptures tab"
                  onClick={() => jumpToProfileTab('sculptures')}
                >
                  <div className="profile-stat-val mono">{stats.sculptureCount}</div>
                  <div className="profile-stat-lbl">Sculptures</div>
                </button>
                <div className="profile-stat-box">
                  <div className="profile-stat-val mono">{Number(stats.totalBlocks || 0).toLocaleString()}</div>
                  <div className="profile-stat-lbl">3D Blocks</div>
                </div>
                <div
                  className="profile-stat-box"
                  data-testid="profile-stat-lands-visited-irl"
                  title="Distinct Lands visited in person (IRL)"
                >
                  <div className="profile-stat-val mono" data-testid="profile-stat-lands-visited-irl-val">
                    {Number(stats.landsVisitedIrl || 0).toLocaleString()}
                  </div>
                  <div className="profile-stat-lbl">Lands Visited IRL</div>
                </div>
                <button
                  type="button"
                  className={`profile-stat-box is-interactive ${activeTab === 'actions' ? 'is-active-tab' : ''}`.trim()}
                  data-testid="profile-stat-actions"
                  aria-pressed={activeTab === 'actions'}
                  title={isOwner ? 'Jump to Actions & History tab' : 'Jump to Actions tab'}
                  onClick={() => jumpToProfileTab('actions')}
                >
                  <div className="profile-stat-val mono">
                    {isOwner ? Math.max(Number(stats.actionCount || 0), combinedActions.length) : stats.actionCount}
                  </div>
                  <div className="profile-stat-lbl">Actions</div>
                </button>
              </div>

              {/* Dynamic Feature Rating (X / 100) — "i" opens https://new.spray.land visual changelog in a new tab */}
              <div
                className="profile-feature-rating-bar is-integrated"
                data-testid="profile-feature-rating"
                data-feature-score={featureRating.score}
                data-feature-completed={featureRating.completedCount}
                data-feature-total={featureRating.totalFeatures}
              >
                <div className="profile-feature-rating-left">
                  <XeroIcon emoji="⭐" size={14} />
                  <span className="profile-feature-rating-label">Feature Rating</span>
                  <strong className="profile-feature-rating-score mono" data-testid="profile-feature-score-value">
                    {featureRating.score}/100
                  </strong>
                  <a
                    href={whatsNewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="info-tip-btn profile-feature-info-link"
                    data-testid="profile-feature-info-link"
                    onClick={() => markWhatsNewReleaseSeen()}
                    onAuxClick={(e) => {
                      if (e.button === 1) markWhatsNewReleaseSeen();
                    }}
                    aria-label="Open What's New feature changelog & checklist in a new tab"
                    title="See all new features & what to try next (opens new.spray.land in a new tab)"
                  >
                    i
                  </a>
                  {featureRating.newUncompletedCount > 0 && (
                    <a
                      href={whatsNewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="profile-feature-new-pill"
                      data-testid="profile-feature-new-pill"
                      onClick={() => markWhatsNewReleaseSeen()}
                      onAuxClick={(e) => {
                        if (e.button === 1) markWhatsNewReleaseSeen();
                      }}
                      title="New features available to try — click to view changelog"
                    >
                      ✨ {featureRating.newUncompletedCount} new
                    </a>
                  )}
                </div>
                <div className="profile-feature-rating-track" aria-hidden="true">
                  <div
                    className="profile-feature-rating-fill"
                    style={{ width: `${featureRating.score}%` }}
                  />
                </div>
              </div>
            </section>

            {/* Owner Land Capacity & 3D Plot Limits Card (unified starter slots + plot size caps) */}
            {isOwner && mintAllowance && (
              <section
                ref={mintCardRef}
                className={`card profile-mint-card ${
                  mintAllowance.canMintDesktop ? 'is-open' : 'is-full'
                }${limitsHighlight ? ' is-section-focus' : ''}`}
                data-testid="profile-mint-allowance"
                aria-label="Land capacity and 3D plot limits"
              >
                <div className="profile-mint-head">
                  <div className="profile-mint-title-row">
                    <span className="profile-mint-title">
                      <XeroIcon emoji="🏗️" size={14} /> Land Capacity &amp; Limits
                    </span>
                    <InfoTip title="How Land Mint Allowances Work" mode="inline">
                      <div className="profile-mint-tip-body">
                        <p>
                          <strong>Desktop 3D Plots ({mintAllowance.maxSlots} starter slots):</strong>{' '}
                          You can mint up to <strong>{mintAllowance.maxSlots}</strong> Desktop lands
                          before adding human art. Once a human visits one of those lands in person
                          on Mobile AR and adds a 3+ block sculpture, that land becomes permanently
                          owned and <strong>frees up its slot</strong>.
                        </p>
                        <p>
                          <strong>Mobile AR (Unlimited &amp; Instant Permanent):</strong> Sculpting
                          in person on Mobile AR creates an immediately permanent land and never
                          uses a Desktop starter slot.
                        </p>
                        <p>
                          <strong>Timers &amp; Expired Slots:</strong> Unbuilt Desktop lands expire
                          after 28 days (72h for AI-agent lands) without an in-person human visit.
                          Expired unvisited starter lands permanently consume their slot
                          {mintAllowance.forfeitedSlots > 0
                            ? ` (${mintAllowance.forfeitedSlots} forfeited so far)`
                            : ''}
                          .
                        </p>
                        {mintAllowance.unbuiltParcels.length > 0 && (
                          <div className="profile-mint-tip-unbuilt">
                            <div className="profile-mint-tip-unbuilt-lbl">
                              Lands waiting for human AR art ({mintAllowance.unbuiltParcels.length}):
                            </div>
                            <div className="profile-mint-tip-chips">
                              {mintAllowance.unbuiltParcels.slice(0, 6).map((p) =>
                                onOpenLand ? (
                                  <button
                                    key={p.parcelId}
                                    type="button"
                                    className="profile-mint-unbuilt-chip"
                                    onClick={() => onOpenLand(p)}
                                  >
                                    📍 {p.displayName || p.parcelId}
                                  </button>
                                ) : (
                                  <span key={p.parcelId} className="profile-mint-unbuilt-chip">
                                    📍 {p.displayName || p.parcelId}
                                  </span>
                                )
                              )}
                              {mintAllowance.unbuiltParcels.length > 6 && (
                                <span className="profile-mint-unbuilt-more">
                                  +{mintAllowance.unbuiltParcels.length - 6} more
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </InfoTip>
                  </div>
                  <div className="profile-mint-pill-group">
                    <span
                      className={`profile-mint-used-pill mono ${
                        mintAllowance.canMintDesktop ? '' : 'is-full'
                      }`.trim()}
                      data-testid="land-mint-capacity-badge"
                    >
                      {mintAllowance.usedSlots}/{mintAllowance.maxSlots} starter slots used
                    </span>
                    <span
                      className={`profile-mint-pill mono ${
                        mintAllowance.canMintDesktop ? 'is-open' : 'is-full'
                      }`}
                      data-testid="profile-mint-status-pill"
                    >
                      {mintAllowance.remainingSlots} / {mintAllowance.maxSlots} open
                    </span>
                  </div>
                </div>

                <div
                  className="profile-mint-bar"
                  role="progressbar"
                  aria-label="Desktop land mint slots used"
                  aria-valuemin={0}
                  aria-valuemax={mintAllowance.maxSlots}
                  aria-valuenow={mintAllowance.usedSlots}
                >
                  <div
                    className="profile-mint-bar-fill"
                    style={{ width: `${mintAllowance.usedPct}%` }}
                  />
                </div>

                <div className="profile-mint-metrics">
                  <div className="profile-mint-metric">
                    <div
                      className="profile-mint-metric-val mono"
                      data-testid="profile-mint-remaining-val"
                    >
                      {mintAllowance.remainingSlots}
                    </div>
                    <div className="profile-mint-metric-lbl">Can Mint Now</div>
                  </div>
                  <div className="profile-mint-metric">
                    <div
                      className="profile-mint-metric-val mono"
                      data-testid="profile-mint-unbuilt-val"
                    >
                      {mintAllowance.unbuiltCount}
                    </div>
                    <div className="profile-mint-metric-lbl">
                      Need Human Art
                      {mintAllowance.forfeitedSlots > 0
                        ? ` · ${mintAllowance.forfeitedSlots} expired`
                        : ''}
                    </div>
                  </div>
                  <div className="profile-mint-metric">
                    <div className="profile-mint-metric-val">Unlimited</div>
                    <div className="profile-mint-metric-lbl">Mobile AR Mints</div>
                  </div>
                </div>

                {/* 3D Plot Size & Claim Limits (moved from Desktop Land Builder sidebar) */}
                <div className="profile-limits-block" data-testid="land-limits-card">
                  <div className="profile-limits-head">
                    <span className="profile-section-eyebrow">3D Plot Limits</span>
                    <InfoTip title="3D Land Limits & Rules" align="right" mode="inline">
                      <div className="profile-mint-tip-body">
                        <div>
                          <strong>Width / Depth:</strong>{' '}
                          {formatShortLength(landLimits.minWidthMeters, unitSystem, { decimals: 0 })}–
                          {formatShortLength(landLimits.maxWidthMeters, unitSystem, { decimals: 0 })} (max{' '}
                          {formatArea(landLimits.maxFootprintAreaSqM, unitSystem)})
                        </div>
                        <div>
                          <strong>Height (Z):</strong>{' '}
                          {formatShortLength(landLimits.minHeightMeters, unitSystem, { decimals: 0 })}–
                          {formatShortLength(landLimits.maxHeightMeters, unitSystem, { decimals: 0 })} (max{' '}
                          {formatVolume(landLimits.maxVolumeCubicM, unitSystem)})
                        </div>
                        <div>
                          <strong>Rotation:</strong> {landLimits.rotationMinDeg}°–
                          {landLimits.rotationMaxDeg}° · <strong>Batch:</strong> up to{' '}
                          {landLimits.maxSelectionBatch} plots
                        </div>
                        <div>
                          Humans get {landLimits.starterFreeHumanClaims} free starter Desktop lands.
                          Build a sculpture on one to unlock another Desktop slot, or sculpt IRL on
                          mobile anytime!
                        </div>
                      </div>
                    </InfoTip>
                  </div>
                  <div className="profile-limits-grid">
                    <div className="profile-limit-tile">
                      <div className="profile-limit-val mono">
                        {formatArea(landLimits.maxFootprintAreaSqM, unitSystem)}
                      </div>
                      <div className="profile-limit-lbl">Max Footprint</div>
                    </div>
                    <div className="profile-limit-tile">
                      <div className="profile-limit-val mono">
                        {formatVolume(landLimits.maxVolumeCubicM, unitSystem)}
                      </div>
                      <div className="profile-limit-lbl">Max Volume</div>
                    </div>
                    <div className="profile-limit-tile">
                      <div className="profile-limit-val mono">
                        {landLimits.starterFreeHumanClaims}{' '}
                      </div>
                      <div className="profile-limit-lbl">free human claims</div>
                    </div>
                  </div>
                </div>

                <div className="profile-mint-footer">
                  <span className="profile-mint-summary" data-testid="profile-mint-summary">
                    {mintAllowance.canMintDesktop
                      ? mintAllowance.unbuiltCount > 0
                        ? `You can mint ${mintAllowance.remainingSlots} more Desktop land${
                            mintAllowance.remainingSlots === 1 ? '' : 's'
                          } before needing human AR art on your ${mintAllowance.unbuiltCount} unbuilt land${
                            mintAllowance.unbuiltCount === 1 ? '' : 's'
                          }.`
                        : `You can mint up to ${mintAllowance.remainingSlots} Desktop land${
                            mintAllowance.remainingSlots === 1 ? '' : 's'
                          } before needing human AR art on them.`
                      : `All ${mintAllowance.maxSlots} Desktop slots used — add human AR art on an unbuilt land to unlock more, or mint in Mobile AR.`}
                  </span>
                  {onOpenMintGuide && (
                    <button
                      type="button"
                      className="btn btn-xs profile-mint-action-btn"
                      data-testid="profile-mint-guide-btn"
                      onClick={() => {
                        onClose?.();
                        onOpenMintGuide();
                      }}
                    >
                      🏗️ {mintAllowance.canMintDesktop ? 'Mint Land' : 'How to Unlock'}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Camera Snapshots Scrub Bar (hidden completely until user has visited lands & made art on land) */}
            {showSnapshotScrubBar && (
              <SnapshotScrubBar
                snapshots={snapshots}
                snapshotStatus={snapshotStatus}
                isOwner={isOwner}
                onSelectSnapshot={(snap) => snap?.id && setActiveSnapshotId(snap.id)}
                onReorderSnapshots={handleReorderSnapshots}
                onDeleteSnapshot={handleDeleteSnapshot}
              />
            )}

            {/* Public & Owner Content Tabs */}
            <div ref={tabsRef} className="profile-tabs" role="tablist" aria-label="Profile content">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'lands'}
                className={`btn btn-xs ${activeTab === 'lands' ? 'btn-primary' : ''}`}
                onClick={() => setActiveTab('lands')}
              >
                <XeroIcon emoji="🗺️" size={12} /> Lands ({lands.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'starred'}
                className={`btn btn-xs ${activeTab === 'starred' ? 'btn-primary' : ''}`}
                data-testid="profile-tab-starred"
                onClick={() => setActiveTab('starred')}
              >
                <XeroIcon emoji="⭐" size={12} /> Starred ({starredLands.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'sculptures'}
                className={`btn btn-xs ${activeTab === 'sculptures' ? 'btn-primary' : ''}`}
                onClick={() => setActiveTab('sculptures')}
              >
                <XeroIcon emoji="🧊" size={12} /> Sculptures ({sculptures.length})
              </button>
              {isOwner && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'last-viewed'}
                  className={`btn btn-xs ${activeTab === 'last-viewed' ? 'btn-primary' : ''}`}
                  data-testid="profile-tab-last-viewed"
                  onClick={() => setActiveTab('last-viewed')}
                >
                  <XeroIcon emoji="🕒" size={12} /> Last Viewed ({lastViewedItems.length})
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'actions'}
                className={`btn btn-xs ${activeTab === 'actions' ? 'btn-primary' : ''}`}
                data-testid="profile-tab-actions"
                onClick={() => setActiveTab('actions')}
              >
                <XeroIcon emoji="⚡" size={12} /> {isOwner ? 'Actions & History' : 'Actions'} ({combinedActions.length})
              </button>
            </div>

            {/* Tab 1: Lands with Public Links */}
            {activeTab === 'lands' && (
              <div className="profile-section-list" data-testid="profile-lands-list">
                {lands.length === 0 && contributedLands.length === 0 ? (
                  <div className="profile-empty-box">No Lands created by this account yet.</div>
                ) : (
                  <>
                    {lands.map((land) => {
                      const landUrl = resolveLandUrl(land);
                      const dims = formatLandDimensions(land, unitSystem);
                      const exp = formatLandExpiration(land);
                      return (
                        <div key={land.parcelId} className="profile-item-card" data-testid="profile-land-item">
                          <div className="profile-item-head">
                            <div style={{ minWidth: 0 }}>
                              <div className="profile-item-title">
                                {resolveLandDisplayName(land, { defaultName: 'Land' })}
                              </div>
                            </div>
                            {exp.state !== 'permanent' && (
                              <span className="land-preview-timer-group">
                                <span
                                  className={`badge ${exp.urgent ? 'danger' : 'is-needs-human-art'}`}
                                  style={{ fontSize: 10 }}
                                >
                                  ⏱️ {exp.badgeText}
                                </span>
                                <InfoTip title="What This Countdown Means" mode="popover" align="right">
                                  {exp.detailText}. Visit this land in person on{' '}
                                  <strong>Mobile AR</strong> and place 3D artwork to make it permanent
                                  (turns from <strong>Amber</strong> to <strong>Neon Pink</strong>).
                                </InfoTip>
                              </span>
                            )}
                          </div>
                          {land.description && (
                            <div className="profile-item-desc">{land.description}</div>
                          )}
                          <div className="profile-item-chips">
                            {land.landDeed?.tokenId ? (
                              <span
                                className="mobile-sc-chip"
                                data-testid="profile-land-deed-badge"
                              >
                                🏷️ Deed #{land.landDeed.tokenId}
                              </span>
                            ) : null}
                            {land.activeLandListing ? (
                              <span
                                className="badge gold"
                                style={{ fontSize: 10 }}
                                data-testid="profile-land-forsale-badge"
                              >
                                💎 For Sale · {land.activeLandListing.priceEth} ETH
                              </span>
                            ) : null}
                            {dims && <span className="mobile-sc-chip">📐 {dims}</span>}
                            <span className="mobile-sc-chip">
                              🎨 {land.sculptureCount} sculpture{land.sculptureCount === 1 ? '' : 's'}
                            </span>
                            {land.frozen && <span className="mobile-sc-chip">❄️ Frozen</span>}
                          </div>
                          <div className="profile-item-actions">
                            <a
                              className="btn btn-xs profile-public-link-btn is-icon-only-link"
                              href={landUrl}
                              target="_blank"
                              rel="noreferrer"
                              data-testid="profile-land-public-link"
                              aria-label="Open public land link"
                              title="Open public land link"
                            >
                              ↗
                            </a>
                            <button
                              type="button"
                              className={`btn btn-xs notif-copy-link-btn ${
                                copiedKey === `land-${land.parcelId}` ? 'is-copy-confirmed' : ''
                              }`.trim()}
                              data-testid="profile-land-copy-link-btn"
                              aria-label="Copy land link"
                              title={copiedKey === `land-${land.parcelId}` ? 'Copied!' : 'Copy land link'}
                              onClick={() => handleCopyUrl(`land-${land.parcelId}`, landUrl, 'land link')}
                            >
                              {copiedKey === `land-${land.parcelId}` ? (
                                '✓'
                              ) : (
                                <XeroIcon emoji="🔗" size={12} alt="Copy land link" />
                              )}
                            </button>
                            {land.googleMapsUrl && (
                              <a
                                className="btn btn-xs"
                                href={land.googleMapsUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <XeroIcon emoji="🧭" size={11} /> Navigate
                              </a>
                            )}
                            {onOpenLand && (
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                onClick={() => {
                                  onClose?.();
                                  onOpenLand(land);
                                }}
                              >
                                <XeroIcon emoji="📍" size={11} /> View
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {contributedLands.length > 0 && (
                      <div
                        className="profile-contributed-section"
                        data-testid="profile-contributed-lands-list"
                      >
                        <div className="profile-subsection-head">
                          <XeroIcon emoji="🤝" size={13} />
                          <strong>Contributor On ({contributedLands.length})</strong>
                        </div>
                        {contributedLands.map((land) => {
                          const landUrl = resolveLandUrl(land);
                          return (
                            <div
                              key={`contrib-${land.parcelId}`}
                              className="profile-item-card is-contributed-land"
                              data-testid="profile-contributed-land-item"
                            >
                              <div className="profile-item-head">
                                <div style={{ minWidth: 0 }}>
                                  <div className="profile-item-title">
                                    {resolveLandDisplayName(land, { defaultName: 'Land' })}
                                  </div>
                                </div>
                                <span className="badge teal" style={{ fontSize: 10 }}>
                                  🤝 Contributor
                                </span>
                              </div>
                              {land.description && (
                                <div className="profile-item-desc">{land.description}</div>
                              )}
                              <div className="profile-item-chips">
                                {land.ownerHandle && (
                                  <span className="mobile-sc-chip">Owner: {land.ownerHandle}</span>
                                )}
                                <span className="mobile-sc-chip">
                                  🎨 {land.sculptureCount} sculpture{land.sculptureCount === 1 ? '' : 's'}
                                </span>
                                {land.frozen && <span className="mobile-sc-chip">❄️ Frozen</span>}
                              </div>
                              <div className="profile-item-actions">
                                <a
                                  className="btn btn-xs profile-public-link-btn is-icon-only-link"
                                  href={landUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  aria-label="Open contributed land link"
                                  title="Open contributed land link"
                                >
                                  ↗
                                </a>
                                {onOpenLand && (
                                  <button
                                    type="button"
                                    className="btn btn-xs btn-primary"
                                    onClick={() => {
                                      onClose?.();
                                      onOpenLand(land);
                                    }}
                                  >
                                    <XeroIcon emoji="📍" size={11} /> Visit Land
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Tab 1b: Starred (Bookmarked) Lands — public on profile, manageable by owner & paired agent */}
            {activeTab === 'starred' && (
              <div className="profile-section-list" data-testid="profile-starred-list">
                {isOwner && (
                  <div className="profile-starred-toolbar">
                    {starredLands.length >= 4 && (
                      <input
                        type="search"
                        className="input profile-starred-filter-input"
                        data-testid="profile-starred-filter-input"
                        placeholder="Filter starred lands..."
                        value={starredFilter}
                        onChange={(e) => setStarredFilter(e.target.value)}
                      />
                    )}
                    <button
                      type="button"
                      className={`btn btn-xs ${starredAddOpen ? '' : 'btn-primary'}`}
                      data-testid="profile-star-add-toggle"
                      onClick={() => {
                        setStarredAddOpen((v) => !v);
                        setStarredError('');
                      }}
                    >
                      {starredAddOpen ? 'Close' : '+ Star a Land'}
                    </button>
                  </div>
                )}

                {isOwner && starredAddOpen && (
                  <form
                    className="profile-starred-add-card"
                    data-testid="profile-star-add-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = starredQuery.trim();
                      if (/^GLAND-[A-Z0-9_-]{3,}$/i.test(clean)) {
                        handleStarLandSubmit(clean, starredNoteDraft);
                      } else if (starredSearchResults.length === 1) {
                        handleStarLandSubmit(starredSearchResults[0].parcelId, starredNoteDraft);
                      } else {
                        setStarredError('Pick a matching land below or enter an exact GLAND-... ID.');
                      }
                    }}
                  >
                    <input
                      type="text"
                      className="input"
                      data-testid="profile-star-add-input"
                      placeholder="Search land name or enter GLAND-... ID"
                      value={starredQuery}
                      onChange={(e) => {
                        setStarredQuery(e.target.value);
                        if (starredError) setStarredError('');
                      }}
                    />
                    <input
                      type="text"
                      className="input"
                      data-testid="profile-star-add-note-input"
                      maxLength={160}
                      placeholder="Optional public note (e.g. Favorite mural spot)"
                      value={starredNoteDraft}
                      onChange={(e) => setStarredNoteDraft(e.target.value)}
                    />
                    {starredSearchBusy && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        Searching lands…
                      </div>
                    )}
                    {starredSearchResults.length > 0 && (
                      <div className="profile-starred-search-results">
                        {starredSearchResults.map((hit) => {
                          const pid = String(hit.parcelId || '').toUpperCase();
                          const already = starredParcelIdSet.has(pid);
                          return (
                            <div key={pid} className="profile-starred-search-row">
                              <div className="profile-starred-search-meta">
                                <span className="profile-starred-search-name">
                                  {hit.label || hit.displayTitle || pid}
                                </span>
                                <span className="profile-starred-search-sub mono">{pid}</span>
                              </div>
                              <button
                                type="button"
                                className={`btn btn-xs ${already ? '' : 'btn-primary'}`}
                                disabled={already || starredBusyId === pid}
                                onClick={() => handleStarLandSubmit(pid, starredNoteDraft)}
                              >
                                {already ? '★ Starred' : starredBusyId === pid ? 'Saving…' : '★ Star'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="profile-starred-add-actions">
                      <button
                        type="submit"
                        className="btn btn-xs btn-primary"
                        data-testid="profile-star-add-submit"
                        disabled={!starredQuery.trim() || Boolean(starredBusyId)}
                      >
                        {starredBusyId ? 'Saving…' : 'Save Bookmark'}
                      </button>
                    </div>
                  </form>
                )}

                {starredError && (
                  <div className="approval-inline-error-msg" role="alert" data-testid="profile-starred-error">
                    ⚠️ {starredError}
                  </div>
                )}

                {filteredStarredLands.length === 0 ? (
                  <div className="profile-empty-box">
                    {starredLands.length === 0
                      ? isOwner
                        ? 'No starred lands yet. Tap ★ Star on a nearby-land alert, add one above, or ask your paired AI agent to bookmark lands.'
                        : 'No starred lands on this profile yet.'
                      : 'No starred lands match that filter.'}
                  </div>
                ) : (
                  filteredStarredLands.map((land) => {
                    const pid = String(land.parcelId || '').toUpperCase();
                    const landName = resolveLandDisplayName(land, { defaultName: pid });
                    const landUrl = land.url || resolveLandUrl(land);
                    const arHref = land.arUrl || `/?parcel=${encodeURIComponent(pid)}&view=ar`;
                    const thumbSrc = land.previewImageUrl ? resolveApiUrl(land.previewImageUrl) : '';
                    const isEditingNote = editingStarParcelId === pid;
                    const isBusy = starredBusyId === pid;
                    return (
                      <div
                        key={pid}
                        className="profile-item-card profile-starred-card"
                        data-testid="profile-starred-item"
                        data-parcel-id={pid}
                      >
                        <div className="profile-starred-head-row">
                          {thumbSrc ? (
                            <img
                              src={thumbSrc}
                              alt={landName}
                              className="profile-starred-thumb"
                              loading="lazy"
                            />
                          ) : (
                            <div className="profile-starred-thumb is-placeholder" aria-hidden="true">
                              ★
                            </div>
                          )}
                          <div className="profile-starred-info">
                            <div className="profile-item-title">{landName}</div>
                            <div className="profile-item-sub">
                              {land.ownerHandle ? `by ${land.ownerHandle}` : pid}
                              {land.starredAt ? ` · Saved ${formatShortDate(land.starredAt)}` : ''}
                            </div>
                          </div>
                        </div>

                        {!isEditingNote && land.note && (
                          <div className="profile-starred-note" data-testid="profile-starred-note">
                            “{land.note}”
                          </div>
                        )}

                        {isOwner && isEditingNote && (
                          <form
                            className="profile-starred-note-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              handleSaveStarredNote(pid);
                            }}
                          >
                            <input
                              type="text"
                              className="input"
                              data-testid="profile-starred-note-input"
                              maxLength={160}
                              placeholder="Add a short public note (leave blank to clear)"
                              value={editingStarNote}
                              onChange={(e) => setEditingStarNote(e.target.value)}
                            />
                            <div className="profile-starred-add-actions">
                              <button
                                type="submit"
                                className="btn btn-xs btn-primary"
                                data-testid="profile-starred-note-save-btn"
                                disabled={isBusy}
                              >
                                {isBusy ? 'Saving…' : 'Save Note'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={() => {
                                  setEditingStarParcelId('');
                                  setEditingStarNote('');
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}

                        <div className="profile-item-chips">
                          <span className="mobile-sc-chip">
                            🎨 {land.sculptureCount} artwork{land.sculptureCount === 1 ? '' : 's'}
                          </span>
                          {land.frozen && <span className="mobile-sc-chip">❄️ Frozen</span>}
                          {land.starredVia === 'agent' && (
                            <span className="mobile-sc-chip">🤖 Saved by agent</span>
                          )}
                          {land.starredVia === 'notification' && (
                            <span className="mobile-sc-chip">📍 Nearby alert</span>
                          )}
                        </div>

                        <div className="profile-item-actions">
                          <a
                            className="btn btn-xs profile-public-link-btn is-icon-only-link"
                            href={landUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Open public land link"
                            title="Open public land link"
                          >
                            ↗
                          </a>
                          <button
                            type="button"
                            className={`btn btn-xs notif-copy-link-btn ${
                              copiedKey === `star-${pid}` ? 'is-copy-confirmed' : ''
                            }`.trim()}
                            aria-label="Copy land link"
                            title={copiedKey === `star-${pid}` ? 'Copied!' : 'Copy land link'}
                            onClick={() => handleCopyUrl(`star-${pid}`, landUrl, 'land link')}
                          >
                            {copiedKey === `star-${pid}` ? (
                              '✓'
                            ) : (
                              <XeroIcon emoji="🔗" size={12} alt="Copy land link" />
                            )}
                          </button>
                          {onOpenLand ? (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              data-testid="profile-starred-open-btn"
                              onClick={() => {
                                onClose?.();
                                onOpenLand({ ...land, parcelId: pid });
                              }}
                            >
                              <XeroIcon emoji="📍" size={11} /> Visit Land
                            </button>
                          ) : (
                            <a className="btn btn-xs btn-primary" href={arHref}>
                              👁️ See AR Land
                            </a>
                          )}
                          {isOwner && !isEditingNote && (
                            <button
                              type="button"
                              className="btn btn-xs"
                              data-testid="profile-starred-edit-note-btn"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingStarParcelId(pid);
                                setEditingStarNote(String(land.note || ''));
                                setStarredError('');
                              }}
                            >
                              {land.note ? 'Edit Note' : 'Add Note'}
                            </button>
                          )}
                          {isOwner && (
                            <button
                              type="button"
                              className="btn btn-xs danger"
                              data-testid="profile-starred-unstar-btn"
                              disabled={isBusy}
                              onClick={() => handleUnstarLand(pid, landName)}
                            >
                              {isBusy ? 'Removing…' : 'Unstar'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                {isOwner && (
                  <div className="profile-starred-agent-hint">
                    Paired AI agents can manage these bookmarks with <code>list_starred_lands</code>,{' '}
                    <code>star_land</code>, <code>update_starred_land</code>, and{' '}
                    <code>unstar_land</code>.
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Sculptures with Public Links */}
            {activeTab === 'sculptures' && (
              <div className="profile-section-list" data-testid="profile-sculptures-list">
                {sculptures.length === 0 ? (
                  <div className="profile-empty-box">No published sculptures on this account yet.</div>
                ) : (
                  sculptures.map((sc) => {
                    const hydrated = hydratedPickerSculptures[sc.id];
                    const resolvedSc = hydrated ? { ...sc, ...hydrated } : sc;
                    const scUrl = resolveSculptureUrl(sc.id);
                    const chainLinks = getSculptureChainLinks(sc, config);
                    return (
                      <div
                        key={sc.id}
                        className={`profile-item-card${onSelectSculpture ? ' is-clickable' : ''}`}
                        data-testid="profile-sculpture-item"
                        role={onSelectSculpture ? 'button' : undefined}
                        tabIndex={onSelectSculpture ? 0 : undefined}
                        title={onSelectSculpture ? `View "${sc.title || 'Artwork'}" in 3D` : undefined}
                        onClick={
                          onSelectSculpture
                            ? () => {
                                onClose?.();
                                onSelectSculpture(resolvedSc);
                              }
                            : undefined
                        }
                        onKeyDown={
                          onSelectSculpture
                            ? (e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onClose?.();
                                  onSelectSculpture(resolvedSc);
                                }
                              }
                            : undefined
                        }
                      >
                        <div className="profile-item-head">
                          <div className="profile-sculpture-head-main">
                            <SculptureThumbnail
                              sculpture={resolvedSc}
                              variant="square"
                              size={52}
                              className="profile-sculpture-row-thumb"
                              testId="profile-sculpture-row-thumb"
                              allowWebgl
                              preferDirectPreview
                              hydrateOnVisible
                              onHydrated={handleHydratedPickerSculpture}
                              onLiveRendered={canBackfillThumbnails ? handleLiveRenderedThumbnail : null}
                            />
                            <div style={{ minWidth: 0 }}>
                            {onSelectSculpture ? (
                              <div
                                className="profile-item-title artwork-title-link-btn"
                                data-testid="profile-artwork-label"
                              >
                                {sc.isAiPlaced && (
                                  <span
                                    className="profile-ai-pill"
                                    data-testid="profile-sculpture-ai-pill"
                                    title={sc.collaboratorNote || 'Placed by a paired AI agent'}
                                  >
                                    AI
                                  </span>
                                )}
                                <span>{sc.title}</span>
                                <span className="artwork-title-link-arrow" aria-hidden="true">↗</span>
                              </div>
                            ) : (
                              <a
                                className="profile-item-title artwork-title-link-btn"
                                data-testid="profile-artwork-label"
                                href={scUrl}
                                title={`View "${sc.title || 'Artwork'}" in 3D`}
                              >
                                {sc.isAiPlaced && (
                                  <span
                                    className="profile-ai-pill"
                                    data-testid="profile-sculpture-ai-pill"
                                    title={sc.collaboratorNote || 'Placed by a paired AI agent'}
                                  >
                                    AI
                                  </span>
                                )}
                                <span>{sc.title}</span>
                                <span className="artwork-title-link-arrow" aria-hidden="true">↗</span>
                              </a>
                            )}
                            <div className="profile-item-sub mono">
                              {resolveLandDisplayName(
                                {
                                  customName: sc.parcelName || sc.landDisplayName || '',
                                  firstSculptureTitle: sc.title || ''
                                },
                                { defaultName: 'Land' }
                              )}{' '}
                              · {formatShortDate(sc.createdAt)}
                            </div>
                          </div>
                          </div>
                          <span className="badge" style={{ fontSize: 10 }}>
                            {formatSculptureAssetMeta(sc)}
                          </span>
                        </div>
                        {sc.description && <div className="profile-item-desc">{sc.description}</div>}
                        <div className="profile-item-chips">
                          {Number(sc.polScore || 0) > 0 && (
                            <span className="mobile-sc-chip">🛡️ PoL {Math.round(sc.polScore)}</span>
                          )}
                          {chainLinks.txUrl ? (
                            <a
                              className="mobile-sc-chip is-link"
                              href={chainLinks.txUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                            >
                              ⛓️ Tx {sc.chain.txHash.slice(0, 8)}...
                            </a>
                          ) : sc.chain?.txHash ? (
                            <span className="mobile-sc-chip">
                              ⛓️ Pre-chain {sc.chain.txHash.slice(0, 8)}...
                            </span>
                          ) : null}
                        </div>
                        <div className="profile-item-actions">
                          <a
                            className="btn btn-xs profile-public-link-btn is-icon-only-link"
                            href={scUrl}
                            target="_blank"
                            rel="noreferrer"
                            data-testid="profile-sculpture-public-link"
                            aria-label="Open public artwork link"
                            title="Open public artwork link"
                            onClick={(e) => e.stopPropagation()}
                          >
                            ↗
                          </a>
                          <button
                            type="button"
                            className={`btn btn-xs notif-copy-link-btn ${
                              copiedKey === `sc-${sc.id}` ? 'is-copy-confirmed' : ''
                            }`.trim()}
                            data-testid="profile-sculpture-copy-link-btn"
                            aria-label="Copy artwork link"
                            title={copiedKey === `sc-${sc.id}` ? 'Copied!' : 'Copy artwork link'}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopyUrl(`sc-${sc.id}`, scUrl, 'sculpture link');
                            }}
                          >
                            {copiedKey === `sc-${sc.id}` ? (
                              '✓'
                            ) : (
                              <XeroIcon emoji="🔗" size={12} alt="Copy artwork link" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Tab 3 (Owner): Last Viewed Items */}
            {isOwner && activeTab === 'last-viewed' && (
              <div className="profile-section-list" data-testid="profile-last-viewed-list">
                <div className="profile-history-bar">
                  <div className="profile-sub-heading" style={{ margin: 0 }}>
                    Recently Viewed Sculptures &amp; Lands ({lastViewedItems.length})
                  </div>
                  {lastViewedItems.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="profile-clear-last-viewed-btn"
                      onClick={() => {
                        if (user?.id) clearLastViewedItems(user.id);
                        clearLastViewedItems('guest');
                        setHistoryTick((n) => n + 1);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {lastViewedItems.length === 0 ? (
                  <div className="profile-empty-box">
                    No recently viewed items yet. Open any sculpture or land on the map and it will appear here for quick access.
                  </div>
                ) : (
                  lastViewedItems.map((item) => {
                    const isLandItem = item.kind === 'land';
                    const itemUrl = isLandItem
                      ? buildParcelShareUrl({
                          origin,
                          pathname,
                          parcelId: item.parcelId || item.id,
                          customName: item.title || '',
                          compact: true
                        })
                      : resolveSculptureUrl(item.sculptureId || item.id);
                    const canReopen = isLandItem ? Boolean(onOpenLand) : Boolean(onSelectSculpture);
                    return (
                      <div
                        key={item.key || `${item.kind}:${item.id}`}
                        className="profile-action-row"
                        data-testid="profile-last-viewed-item"
                        data-kind={item.kind}
                      >
                        <div className="profile-action-icon" aria-hidden="true">
                          <XeroIcon emoji={isLandItem ? '🗺️' : '🧊'} size={15} />
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="profile-action-title">{item.title}</div>
                          <div className="profile-action-meta">
                            {isLandItem ? 'Land' : 'Sculpture'}
                            {item.subtitle ? ` · ${item.subtitle}` : ''}
                            {item.viewedAt ? ` · ${formatShortDate(item.viewedAt)}` : ''}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                          {canReopen && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              data-testid="profile-last-viewed-open-btn"
                              onClick={() => {
                                onClose?.();
                                if (isLandItem) {
                                  onOpenLand?.(
                                    item.snapshot || {
                                      parcelId: item.parcelId || item.id,
                                      customName: item.title
                                    }
                                  );
                                } else {
                                  onSelectSculpture?.(
                                    item.snapshot || {
                                      id: item.sculptureId || item.id,
                                      title: item.title,
                                      parcelId: item.parcelId
                                    }
                                  );
                                }
                              }}
                            >
                              Open
                            </button>
                          )}
                          {itemUrl && (
                            <>
                              <button
                                type="button"
                                className={`btn btn-xs notif-copy-link-btn ${
                                  copiedKey === `contrib-${item.id || item.parcelId || itemUrl}` ? 'is-copy-confirmed' : ''
                                }`.trim()}
                                data-testid="profile-contrib-copy-link-btn"
                                aria-label="Copy link"
                                title={copiedKey === `contrib-${item.id || item.parcelId || itemUrl}` ? 'Copied!' : 'Copy link'}
                                onClick={() =>
                                  handleCopyUrl(
                                    `contrib-${item.id || item.parcelId || itemUrl}`,
                                    itemUrl,
                                    'link'
                                  )
                                }
                              >
                                {copiedKey === `contrib-${item.id || item.parcelId || itemUrl}` ? (
                                  '✓'
                                ) : (
                                  <XeroIcon emoji="🔗" size={11} />
                                )}
                              </button>
                              <a
                                className="btn btn-xs profile-public-link-btn"
                                href={itemUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Open link"
                              >
                                ↗
                              </a>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Tab 4: History of Actions & Public Activity */}
            {activeTab === 'actions' && (
              <div className="profile-section-list" data-testid="profile-actions-list">
                {listings.length > 0 && (
                  <div className="profile-sub-heading">
                    Active Marketplace Listings ({listings.length})
                  </div>
                )}
                {listings.map((lst) => {
                  const lstUrl = resolveSculptureUrl(lst.sculptureId);
                  return (
                    <div key={`lst-${lst.id}`} className="profile-item-card">
                      <div className="profile-item-head">
                        <div className="profile-item-title">🏷️ {lst.sculptureTitle}</div>
                        <span className="badge gold" style={{ fontSize: 10 }}>
                          {lst.priceEth} ETH
                        </span>
                      </div>
                      <div className="profile-item-actions">
                        <a
                          className="btn btn-xs profile-public-link-btn is-icon-only-link"
                          href={lstUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="Open public listing link"
                          title="Open public listing link"
                        >
                          ↗
                        </a>
                        <button
                          type="button"
                          className={`btn btn-xs notif-copy-link-btn ${
                            copiedKey === `lst-${lst.id}` ? 'is-copy-confirmed' : ''
                          }`.trim()}
                          data-testid="profile-listing-copy-link-btn"
                          aria-label="Copy listing link"
                          title={copiedKey === `lst-${lst.id}` ? 'Copied!' : 'Copy listing link'}
                          onClick={() => handleCopyUrl(`lst-${lst.id}`, lstUrl, 'listing link')}
                        >
                          {copiedKey === `lst-${lst.id}` ? (
                            '✓'
                          ) : (
                            <XeroIcon emoji="🔗" size={11} alt="Copy listing link" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}

                {isOwner && (
                  <div className="profile-history-bar">
                    <div className="profile-sub-heading" style={{ margin: 0 }}>
                      History of Actions ({combinedActions.length})
                    </div>
                    {localActions.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        data-testid="profile-clear-actions-btn"
                        title="Clear local action history"
                        onClick={() => {
                          if (user?.id) clearUserActionHistory(user.id);
                          clearUserActionHistory('guest');
                          setHistoryTick((n) => n + 1);
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}

                {combinedActions.length === 0 ? (
                  <div className="profile-empty-box">No account actions recorded yet.</div>
                ) : (
                  combinedActions.map((act) => {
                    const actUrl = resolveActionUrl(act);
                    const actIsAi = Boolean(act.isAiPlaced);
                    const actCollabLabel =
                      String(act.collaboratorHandle || '').trim() ||
                      (act.collaboratorUsername ? `@${act.collaboratorUsername}` : '') ||
                      (profile?.username ? `@${profile.username}` : profile?.displayName || '');
                    return (
                      <div
                        key={act.id}
                        className={`profile-action-row${actIsAi ? ' is-ai-placed' : ''}`}
                        data-testid="profile-action-item"
                        data-ai-placed={actIsAi ? 'true' : 'false'}
                      >
                        <div className="profile-action-icon" aria-hidden="true">
                          <XeroIcon emoji={act.icon || '⚡'} size={15} />
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="profile-action-title profile-action-title-row">
                            {actIsAi && (
                              <span
                                className="profile-ai-pill"
                                data-testid="profile-action-ai-pill"
                                title={act.collaboratorNote || 'Placed by a paired AI agent'}
                              >
                                AI
                              </span>
                            )}
                            <span>{act.title}</span>
                            {actIsAi && actCollabLabel && (
                              <InfoTip
                                title="AI Agent & Human Collaborator"
                                mode="popover"
                                className="user-handle-collab-tip"
                              >
                                {act.showAgentName && act.agentName ? (
                                  <>
                                    AI agent <strong>{act.agentName}</strong> is paired with human
                                    collaborator <strong>{actCollabLabel}</strong> (primary account
                                    holder).
                                  </>
                                ) : (
                                  <>
                                    This AI agent has a human collaborator with primary account name{' '}
                                    <strong>{actCollabLabel}</strong>.
                                  </>
                                )}
                              </InfoTip>
                            )}
                          </div>
                          <div className="profile-action-meta">
                            {act.detail}
                            {act.createdAt ? `${act.detail ? ' · ' : ''}${formatShortDate(act.createdAt)}` : ''}
                          </div>
                        </div>
                        {actUrl && (() => {
                          const rawActLabel = String(act.linkLabel || 'Open link').trim();
                          const actCopyKey = `act-${act.id || actUrl}`;
                          const isActCopied = copiedKey === actCopyKey;
                          return (
                            <div className="profile-action-link-group">
                              <a
                                className="btn btn-xs profile-public-link-btn is-icon-only-link"
                                href={actUrl}
                                target="_blank"
                                rel="noreferrer"
                                data-testid="profile-action-link"
                                aria-label={rawActLabel}
                                title={rawActLabel}
                              >
                                ↗
                              </a>
                              <button
                                type="button"
                                className={`btn btn-xs notif-copy-link-btn ${
                                  isActCopied ? 'is-copy-confirmed' : ''
                                }`.trim()}
                                data-testid="profile-action-copy-link-btn"
                                aria-label={`Copy link: ${rawActLabel}`}
                                title={isActCopied ? 'Copied!' : `Copy link: ${rawActLabel}`}
                                onClick={() => handleCopyUrl(actCopyKey, actUrl, 'link')}
                              >
                                {isActCopied ? (
                                  '✓'
                                ) : (
                                  <XeroIcon emoji="🔗" size={11} alt={`Copy link: ${rawActLabel}`} />
                                )}
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Secret Tools (Experimental Features) at the bottom of your profile */}
            {isOwner && (
              <section
                className="profile-secret-tools-section"
                data-testid="profile-secret-tools"
                aria-label="Secret Tools"
              >
                <div className="profile-secret-tools-head">
                  <div className="profile-secret-tools-title-row">
                    <XeroIcon emoji="🧪" size={16} />
                    <strong>Secret Tools</strong>
                    <span
                      className="badge gold"
                      data-testid="secret-tools-experimental-badge"
                      style={{ fontSize: 10 }}
                    >
                      Experimental Feature
                    </span>
                  </div>
                  <p className="profile-secret-tools-intro">
                    Experimental tools you can try out on your account.
                  </p>
                </div>

                <PairWorkbench3D
                  mode="live-view"
                  inModal
                  onOpenPairing={
                    onOpenPairing
                      ? () => {
                          onClose?.();
                          onOpenPairing();
                        }
                      : null
                  }
                />
              </section>
            )}
          </div>
        )}
      </div>

      <SnapshotLightboxModal
        open={Boolean(activeSnapshot)}
        snapshot={activeSnapshot}
        snapshots={snapshots}
        snapshotStatus={snapshotStatus}
        canDelete={isOwner}
        onSelectSnapshot={(snap) => snap?.id && setActiveSnapshotId(snap.id)}
        onDeleteSnapshot={handleDeleteSnapshot}
        onShowHint={onShowHint}
        onClose={() => setActiveSnapshotId('')}
      />

      <ProfileMediaLightbox
        media={expandedMedia}
        onClose={() => setExpandedMedia(null)}
      />
    </div>
  );
}
