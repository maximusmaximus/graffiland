import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import {
  NOTIFICATIONS_WINDOW_ID,
  isWindowExpanded,
  isWindowMinimized
} from '../utils/desktopWindowState.js';
import {
  DesktopWindowControls,
  clearTextSelectionSafely,
  isInteractiveHeaderTarget,
  useDesktopWindowManager
} from './DesktopWindowManager.jsx';
import { CAMERA_SNAPSHOT_POLICY, LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import {
  api,
  FRIENDLY_SESSION_EXPIRED_NOTICE,
  isAuthRequiredError,
  isTemporaryRetryableError,
  sanitizeApiErrorMessage
} from '../utils/api';
import {
  BROWSER_PUSH_PROMPT_MIN_RESPONSES,
  disableBrowserNotificationRouting,
  enableBrowserNotificationRouting,
  forwardBellNotificationToBrowser,
  getBrowserNotificationPermission,
  getIosHomeScreenGuideCopy,
  getIosWebPushContext,
  readLocalNotifResponseState,
  recordLocalNotifResponse,
  setLocalBrowserPushPromptStatus,
  shouldOfferBrowserPushPrompt,
  subscribeServiceWorkerNotificationEvents,
  syncExistingPushSubscription
} from '../utils/browserNotifications.js';
import { getSlowdownExplanation, useAnyActiveCooldown } from '../utils/abusePow.js';
import {
  filterHudVisibleNearbyNotifications,
  normalizeNearbyParcelId,
  recordNearbyLandDismissed
} from '../utils/nearbyLandNotifications.js';
import {
  buildApprovalToastCopyActions,
  buildBatchApprovalSharePayload,
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved,
  subscribePendingRequestResolved
} from '../utils/pendingRequestSync.js';
import {
  clearAllDriftWarningNotifications,
  dismissDriftWarningNotification,
  getActiveDriftWarningNotifications,
  subscribeDriftWarningNotifications
} from '../utils/driftWarningNotif.js';
import {
  clearAllSpeedGuardNotifications,
  dismissSpeedGuardNotification,
  getActiveSpeedGuardNotifications,
  subscribeSpeedGuardNotifications
} from '../utils/walkingSpeedGuard.js';
import { dispatchErrorResolveAction } from '../utils/errorResolution.js';
import { buildLandChatLockNoticeOptions } from '../utils/landChatHelpers.js';
import {
  localizeMetricDimensionsInText,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { isPendingSculptureAction } from '../utils/pendingApprovalPreview.js';
import {
  cancelRetryNotification,
  clearAllActiveRetryNotifications,
  dismissRetryNotification,
  getActiveRetryNotifications,
  scheduleRetryNotification,
  subscribeRetryNotifications,
  triggerRetryNotificationAction
} from '../utils/retryReminder.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  formatPrivateAgentLabel,
  maskNotificationTextAgentName
} from '../../../shared/userDisplay.mjs';
import {
  formatHistoryTimestamp,
  getHistoryCategoryBadge,
  groupNotificationsByDateBucket,
  HISTORY_FILTER_CHIPS,
  HISTORY_SWIPE_UP_MIN_PX,
  isSwipeDownFromHistoryGesture,
  isSwipeUpToHistoryGesture,
  matchesNotificationHistoryFilter,
  resolveHistoryQueryParams
} from '../utils/notificationHistoryHelpers.js';
import DaoConversionWizardModal from './DaoConversionWizardModal.jsx';
import InfoTip from './InfoTip.jsx';
import NotificationModelPreview3D from './NotificationModelPreview3D.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

export const NOTIF_POLL_INTERVAL_MS = 150000;
export const NOTIF_EXIT_ANIM_MS = 380;
const NOTIF_FOCUS_MIN_GAP_MS = 30000;

const COMPACT_ACTION_LABEL_MAP = new Map([
  ['rename land', 'Rename'],
  ['go to land', 'Land'],
  ['open land', 'Land'],
  ['view land', 'Land'],
  ['visit land', 'Land'],
  ['view art', 'Art'],
  ['view sculpture', 'Art'],
  ['open art', 'Art'],
  ['open sculpture', 'Art'],
  ['inspect land', 'Inspect'],
  ['preview on land', 'Preview'],
  ['review & approve', 'Review'],
  ['review on land', 'Review'],
  ['review in governance', 'Review'],
  ['review proposal', 'Review'],
  ['open governance', 'Governance'],
  ['open chat', 'Chat'],
  ['open land chat', 'Chat'],
  ['land chat', 'Chat'],
  ['re-pair now', 'Re-pair'],
  ['re-pair agent', 'Re-pair'],
  ['view screenshot', 'View'],
  ['open screenshot', 'View'],
  ['view snapshot', 'View'],
  ['sign terms & opt in', 'Sign'],
  ['sign terms', 'Sign'],
  ['retry now', 'Retry'],
  ['retry approval', 'Retry'],
  ['retry reject', 'Retry'],
  ['navigate to land', 'Navigate'],
  ['how to mint land', 'Mint'],
  ['pair phone & sculpt irl', 'Pair'],
  ['i want my own land for this', 'Claim'],
  ['open alerts', 'Alerts'],
  ['clear all', 'Clear'],
  ['turn on', 'On']
]);

export function compactNotifActionLabel(rawLabel, fallback = 'Open') {
  const cleaned = String(rawLabel || '')
    .replace(/[\u2190-\u21FF]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const strippedEmoji = cleaned
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/gu, '')
    .trim();
  const mapped = COMPACT_ACTION_LABEL_MAP.get(strippedEmoji.toLowerCase());
  if (mapped) return mapped;
  return strippedEmoji || fallback;
}

function toAbsoluteShareUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^(data|blob|javascript):/i.test(clean)) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  try {
    return new URL(clean, origin).href;
  } catch {
    return '';
  }
}

export function isDeletedArtworkNotification(item) {
  if (!item || typeof item !== 'object') return false;
  const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
  const title = String(item.title || '').trim();
  const reqStatus = String(meta.requestStatus || item.status || '').trim().toLowerCase();
  if (
    item.isSyntheticPending ||
    item.actionType === 'open_land_approval' ||
    reqStatus === 'pending' ||
    /^✍️\s*approval\s+needed:/i.test(title)
  ) {
    return false;
  }
  const action = String(meta.action || '').trim().toLowerCase();
  if (action === 'delete_sculpture' || action === 'remove_sculpture' || action === 'erase_land') {
    return true;
  }
  if (/^(?:✅\s*)?approved(?:\s*&\s*executed)?:\s*(?:delete|remove)\s+(?:artwork|sculpture|model|item)\b/i.test(title)) {
    return true;
  }
  const message = String(item.message || '').trim();
  return /"?(?:delete|remove)\s+(?:artwork|sculpture|model|item)"?\s+was\s+approved\b/i.test(message);
}

export function resolveNotificationShareLinks(item, { artHref = '', parcelHref = '' } = {}) {
  if (!item || typeof item !== 'object') return { primary: null, secondary: null };
  const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
  const cleanLandTitle = String(meta.landTitle || meta.parcelName || meta.landName || '').trim();
  const cleanScTitle = String(meta.sculptureTitle || meta.modelName || '').trim();
  const hideDeletedArt = isDeletedArtworkNotification(item);

  const scId = hideDeletedArt ? '' : String(item.sculptureId || meta.sculptureId || '').trim();
  const sculptureUrl = hideDeletedArt
    ? ''
    : scId
    ? buildSculptureOgShareUrl({ sculptureId: scId }) ||
      buildSculptureShareUrl(scId) ||
      toAbsoluteShareUrl(artHref)
    : toAbsoluteShareUrl(artHref);

  const pid = String(item.parcelId || meta.parcelId || '').trim();
  const landUrl = pid
    ? buildLandOgShareUrl({ parcelId: pid, customName: cleanLandTitle }) ||
      toAbsoluteShareUrl(parcelHref)
    : toAbsoluteShareUrl(parcelHref);

  const snapshotUrl = toAbsoluteShareUrl(meta.snapshotShareUrl || meta.snapshotUrl || '');
  const genericUrl = toAbsoluteShareUrl(meta.shareUrl || meta.profileUrl || meta.url || '');

  const artEntry = sculptureUrl
    ? {
        kind: 'art',
        url: sculptureUrl,
        label: cleanScTitle || 'artwork',
        title: cleanScTitle ? `Copy link to "${cleanScTitle}"` : 'Copy artwork link'
      }
    : null;
  const landEntry = landUrl
    ? {
        kind: 'land',
        url: landUrl,
        label: cleanLandTitle || 'land',
        title: cleanLandTitle ? `Copy link to "${cleanLandTitle}"` : 'Copy land link'
      }
    : null;

  if (item.actionType === 'open_snapshot' && snapshotUrl) {
    const snapEntry = {
      kind: 'snapshot',
      url: snapshotUrl,
      label: 'screenshot',
      title: 'Copy screenshot link'
    };
    const secondary = artEntry || landEntry;
    return {
      primary: snapEntry,
      secondary: secondary && secondary.url !== snapEntry.url ? secondary : null
    };
  }

  const preferLandPrimary =
    item.actionType === 'open_land' ||
    item.actionType === 'open_land_manage' ||
    item.actionType === 'manage_land' ||
    item.actionType === 'open_land_approval' ||
    item.actionType === 'open_land_chat' ||
    item.actionType === 'open_governance_proposal' ||
    Boolean(item.isLiveLandChat) ||
    Boolean(item.isGovProposal);

  if (preferLandPrimary && landEntry) {
    return {
      primary: landEntry,
      secondary: artEntry && artEntry.url !== landEntry.url ? artEntry : null
    };
  }
  if (artEntry) {
    return {
      primary: artEntry,
      secondary: landEntry && landEntry.url !== artEntry.url ? landEntry : null
    };
  }
  if (landEntry) return { primary: landEntry, secondary: null };
  if (snapshotUrl) {
    return {
      primary: {
        kind: 'snapshot',
        url: snapshotUrl,
        label: 'screenshot',
        title: 'Copy screenshot link'
      },
      secondary: null
    };
  }
  if (genericUrl) {
    return {
      primary: { kind: 'link', url: genericUrl, label: 'link', title: 'Copy link' },
      secondary: null
    };
  }
  return { primary: null, secondary: null };
}

const CATEGORY_META = [
  {
    key: 'sculpture_on_land',
    icon: '🎨',
    label: 'New art on your lands & contributions',
    hint: 'Direct links whenever new art is minted on a land you own or contributed to.'
  },
  {
    key: 'mint_slots_unlocked',
    icon: '🎉',
    label: 'Minting unlocked & new slots',
    hint: 'Know right away when you can mint more Desktop lands or awaken a parcel.'
  },
  {
    key: 'mint_limit_reached',
    icon: '📱',
    label: 'Free mint cap & Mobile IRL tips',
    hint: `Next steps when your ${LAND_VOLUME_LIMITS.starterFreeHumanClaims} starter Desktop land slots are full.`
  },
  {
    key: 'land_expiring',
    icon: '⏳',
    label: 'Land expiry & archive alerts',
    hint: 'Alerts 3 hours before a land expires (72h agent limit or 28-day inactivity) and when archived.'
  },
  {
    key: 'land_activity',
    icon: '💎',
    label: 'Sales, royalties & land activity',
    hint: 'Marketplace purchases, royalties, and quest updates on your lands.'
  },
  {
    key: 'governance_proposals',
    icon: '🏛️',
    label: 'Proposals & Land DAO governance',
    hint: 'Incoming edit, Trigger, Link, Transport, Activity, and DAO vote proposals to review in Governance.'
  }
];

const GOV_QUEUE_DISPLAY_LABELS = {
  trigger: 'Trigger',
  link: 'Link',
  edit: 'Edit',
  dao_config: 'DAO Config',
  dao_treasury: 'Treasury',
  transport: 'Transport',
  activity: 'Activity'
};

const DEFAULT_PREFS = {
  sculpture_on_land: true,
  mint_slots_unlocked: true,
  mint_limit_reached: true,
  land_expiring: true,
  land_activity: true,
  governance_proposals: true,
  browser_push_enabled: false
};

const NOTIF_FETCH_LIMIT = 40;
const NOTIF_HISTORY_PAGE_SIZE = 40;
const normalizeNotifTab = (tab) => (tab === 'settings' ? 'settings' : 'inbox');

const NOTIF_CONTEXT_KEY = Symbol.for('sprayland.NotificationContext.v1');
const NotificationContext =
  (typeof globalThis !== 'undefined' && globalThis[NOTIF_CONTEXT_KEY]) ||
  (() => {
    const ctx = createContext(null);
    if (typeof globalThis !== 'undefined') globalThis[NOTIF_CONTEXT_KEY] = ctx;
    return ctx;
  })();

export function useNotificationCenter() {
  return useContext(NotificationContext);
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function iconForCategory(category) {
  const found = CATEGORY_META.find((c) => c.key === category);
  return found ? found.icon : '🔔';
}

function computePortalAnchorStyle(anchorEl, isMobile) {
  if (isMobile || typeof window === 'undefined' || !anchorEl?.getBoundingClientRect) {
    return null;
  }
  try {
    const rect = anchorEl.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const popW = Math.min(410, vw - 24);
    const top = Math.max(10, Math.min(rect.bottom + 8, Math.max(10, vh - 320)));
    const desiredRight = Math.max(12, vw - rect.right);
    const maxRight = Math.max(12, vw - popW - 12);
    const right = Math.min(desiredRight, maxRight);
    return {
      top: `${Math.round(top)}px`,
      right: `${Math.round(right)}px`
    };
  } catch {
    return null;
  }
}

function useNotificationEngine({
  user = null,
  variant = 'desktop',
  refreshSignal = 0,
  pendingApprovals = null,
  pendingApprovalsLoaded = true,
  pendingGovernanceProposals = null,
  pendingGovernanceProposalsLoaded = true,
  liveLandChats = null,
  hudVisibleParcelIds = null,
  onStarNearbyLand = null,
  onRequestPendingRefresh = null,
  onApprovalResolved = null,
  onSnapshotOptInResolved = null,
  onAction = null,
  onOpenSettingsExternal = null,
  onWindowStateChange = null,
  usePortal = true
}) {
  const desktopWinMgr = useDesktopWindowManager();
  const hudVisibleParcelKey =
    hudVisibleParcelIds instanceof Set
      ? [...hudVisibleParcelIds].map(normalizeNearbyParcelId).filter(Boolean).sort().join(',')
      : Array.isArray(hudVisibleParcelIds)
        ? hudVisibleParcelIds.map(normalizeNearbyParcelId).filter(Boolean).sort().join(',')
        : '';
  const hudVisibleParcelSet = useMemo(
    () => new Set(hudVisibleParcelKey ? hudVisibleParcelKey.split(',') : []),
    [hudVisibleParcelKey]
  );
  const hudVisibleParcelSetRef = useRef(hudVisibleParcelSet);
  hudVisibleParcelSetRef.current = hudVisibleParcelSet;
  const isDesktopDockable = variant === 'desktop' && usePortal && Boolean(desktopWinMgr);
  const notifWinMinimized = Boolean(
    isDesktopDockable && isWindowMinimized(desktopWinMgr.state, NOTIFICATIONS_WINDOW_ID)
  );
  const notifWinExpanded = Boolean(
    isDesktopDockable && isWindowExpanded(desktopWinMgr.state, NOTIFICATIONS_WINDOW_ID, false)
  );
  const onWindowStateChangeRef = useRef(onWindowStateChange);
  onWindowStateChangeRef.current = onWindowStateChange;
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('inbox');
  const [rawNotifications, setRawNotifications] = useState([]);
  const rawNotificationsRef = useRef([]);
  // Keep ref synchronized immediately during render so cross-component events fired right after
  // a DOM commit (before passive effects flush) never inspect a stale notification list.
  rawNotificationsRef.current = rawNotifications;
  const [serverUnreadCount, setServerUnreadCount] = useState(0);
  const [serverHistoryCount, setServerHistoryCount] = useState(0);
  const [hasFullUnreadPage, setHasFullUnreadPage] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyOpenRef = useRef(false);
  useEffect(() => {
    historyOpenRef.current = historyOpen;
  }, [historyOpen]);
  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyNextOffset, setHistoryNextOffset] = useState(0);
  const [historyTotalCount, setHistoryTotalCount] = useState(0);
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState('all');
  const [historyPullPx, setHistoryPullPx] = useState(0);
  const inboxBodyRef = useRef(null);
  const historyScrollRef = useRef(null);
  const historySearchInputRef = useRef(null);
  const historySwipeRef = useRef(null);
  const historyDownSwipeRef = useRef(null);
  const historyFetchSeqRef = useRef(0);
  const historyLoadedOnceRef = useRef(false);
  const historySearchDebounceRef = useRef(null);
  const historyDidInitEffectRef = useRef(false);
  const [fetchedPending, setFetchedPending] = useState([]);
  const [fetchedPendingLoaded, setFetchedPendingLoaded] = useState(false);
  const [fetchedGovProposals, setFetchedGovProposals] = useState([]);
  const [fetchedGovProposalsLoaded, setFetchedGovProposalsLoaded] = useState(false);
  const [resolvedRequestIds, setResolvedRequestIds] = useState(() => new Set());
  const [viewedWhileOpenIds, setViewedWhileOpenIds] = useState(() => new Set());
  const [dismissedLiveChatIds, setDismissedLiveChatIds] = useState(() => new Set());
  const [seenLiveChatIds, setSeenLiveChatIds] = useState(() => new Set());
  const [retryReminderNotifs, setRetryReminderNotifs] = useState(() =>
    getActiveRetryNotifications()
  );
  const [driftWarningNotifs, setDriftWarningNotifs] = useState(() =>
    getActiveDriftWarningNotifications()
  );
  const [speedGuardNotifs, setSpeedGuardNotifs] = useState(() =>
    getActiveSpeedGuardNotifications()
  );

  useEffect(() => {
    setRetryReminderNotifs(getActiveRetryNotifications());
    const unsubRetry = subscribeRetryNotifications(() => {
      setRetryReminderNotifs(getActiveRetryNotifications());
    });
    setDriftWarningNotifs(getActiveDriftWarningNotifications());
    const unsubDrift = subscribeDriftWarningNotifications(() => {
      setDriftWarningNotifs(getActiveDriftWarningNotifications());
    });
    setSpeedGuardNotifs(getActiveSpeedGuardNotifications());
    const unsubSpeedGuard = subscribeSpeedGuardNotifications(() => {
      setSpeedGuardNotifs(getActiveSpeedGuardNotifications());
    });
    const onRetryReady = (ev) => {
      if (openRef.current) return;
      const title = String(ev?.detail?.title || 'Ready to try again').trim();
      notifySettingsSaved(`${title} — tap to retry.`, {
        tone: 'info',
        durationMs: 6000,
        actionLabel: '🔔 Open Alerts',
        onAction: () => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
            );
          }
        }
      });
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('sprayland:retry-reminder-ready', onRetryReady);
    }
    return () => {
      unsubRetry();
      unsubDrift();
      unsubSpeedGuard();
      if (typeof window !== 'undefined') {
        window.removeEventListener('sprayland:retry-reminder-ready', onRetryReady);
      }
    };
  }, []);
  const [approvalBusyId, setApprovalBusyId] = useState('');
  const [approvalBusyAction, setApprovalBusyAction] = useState(''); // 'approve' | 'reject' | ''
  const [approvalErrors, setApprovalErrors] = useState({});
  const [approvalNotice, setApprovalNotice] = useState(null);
  const [daoPromptBusyId, setDaoPromptBusyId] = useState('');
  const [daoWizardTarget, setDaoWizardTarget] = useState(null);

  useEffect(() => {
    setApprovalErrors({});
    setApprovalNotice(null);
  }, [user?.id]);
  const [approveAllConfirmOpen, setApproveAllConfirmOpen] = useState(false);
  const [approveAllState, setApproveAllState] = useState({
    running: false,
    total: 0,
    completed: 0,
    succeeded: 0,
    failed: 0,
    currentTitle: ''
  });
  const [exitingItems, setExitingItems] = useState([]); // [{ key, item, requestId, outcome, index }]
  const exitingTimersRef = useRef(new Map());
  const mountedRef = useRef(true);
  const [snapshotOptInBusyId, setSnapshotOptInBusyId] = useState('');
  const [snapshotOptInError, setSnapshotOptInError] = useState('');
  const [preferences, setPreferences] = useState(DEFAULT_PREFS);
  const [mintStatus, setMintStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [savingPrefKey, setSavingPrefKey] = useState('');
  const [browserPerm, setBrowserPerm] = useState(getBrowserNotificationPermission);
  const [pushFeedback, setPushFeedback] = useState('');
  const [pushRoutingMode, setPushRoutingMode] = useState('');
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const [iosLinkCopied, setIosLinkCopied] = useState(false);
  const [respondedCount, setRespondedCount] = useState(
    () => readLocalNotifResponseState(user?.id).respondedCount
  );
  const [pushPromptStatus, setPushPromptStatus] = useState(
    () => readLocalNotifResponseState(user?.id).promptStatus
  );
  const iosPushCtx = useMemo(
    () => getIosWebPushContext({ hasNotification: browserPerm !== 'unsupported' }),
    [browserPerm]
  );
  const iosGuideCopy = useMemo(
    () => (iosPushCtx.needsHomeScreenInstall ? getIosHomeScreenGuideCopy(iosPushCtx) : null),
    [iosPushCtx]
  );
  const [settingsSavedNotice, setSettingsSavedNotice] = useState('');
  const [liveShowAgentNames, setLiveShowAgentNames] = useState(() =>
    Boolean(user?.showAgentNames)
  );
  const [anchorStyle, setAnchorStyle] = useState(null);
  const settingsNoticeTimerRef = useRef(null);

  useEffect(() => {
    setLiveShowAgentNames(Boolean(user?.showAgentNames));
  }, [user?.showAgentNames]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onSettingsUpdated = (ev) => {
      if (typeof ev?.detail?.showAgentNames === 'boolean') {
        setLiveShowAgentNames(ev.detail.showAgentNames);
      }
    };
    window.addEventListener('graffiland:profile-settings-updated', onSettingsUpdated);
    return () =>
      window.removeEventListener('graffiland:profile-settings-updated', onSettingsUpdated);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const timers = exitingTimersRef.current;
    return () => {
      mountedRef.current = false;
      if (settingsNoticeTimerRef.current) clearTimeout(settingsNoticeTimerRef.current);
      if (historySearchDebounceRef.current) clearTimeout(historySearchDebounceRef.current);
      for (const timerId of timers.values()) {
        clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const flashSettingsSaved = useCallback((msg, tone = 'success') => {
    setSettingsSavedNotice(msg);
    notifySettingsSaved(msg, { tone });
    if (settingsNoticeTimerRef.current) clearTimeout(settingsNoticeTimerRef.current);
    settingsNoticeTimerRef.current = setTimeout(() => {
      setSettingsSavedNotice('');
      settingsNoticeTimerRef.current = null;
    }, 3200);
  }, []);

  const containerRef = useRef(null);
  const popoverRef = useRef(null);
  const seenIdsRef = useRef(new Set());
  const swPushedIdsRef = useRef(new Set());
  const syntheticSeenIdsRef = useRef(new Set());
  const syntheticInitializedRef = useRef(false);
  const viewedWhileOpenIdsRef = useRef(new Set());
  const syncedReadIdsRef = useRef(new Set());
  const viewedLiveChatIdsRef = useRef(new Set());
  const requestedPendingSyncIdsRef = useRef(new Set());
  const openRef = useRef(false);
  const initializedRef = useRef(false);
  const lastFocusRefreshMsRef = useRef(0);
  const toastOfferedForThresholdRef = useRef(false);
  const pushSyncedUserRef = useRef('');
  const pendingApprovalsRef = useRef(pendingApprovals);
  pendingApprovalsRef.current = pendingApprovals;
  const pendingGovProposalsRef = useRef(pendingGovernanceProposals);
  pendingGovProposalsRef.current = pendingGovernanceProposals;
  const onRequestPendingRefreshRef = useRef(onRequestPendingRefresh);
  onRequestPendingRefreshRef.current = onRequestPendingRefresh;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const respondedCountRef = useRef(respondedCount);
  respondedCountRef.current = respondedCount;
  const pushPromptStatusRef = useRef(pushPromptStatus);
  pushPromptStatusRef.current = pushPromptStatus;
  const enableBrowserPushRef = useRef(null);
  const trackNotificationResponseRef = useRef(null);
  const copiedNotifLinkTimerRef = useRef(null);
  const [copiedNotifLinkKey, setCopiedNotifLinkKey] = useState('');

  useEffect(() => {
    return () => {
      if (copiedNotifLinkTimerRef.current) clearTimeout(copiedNotifLinkTimerRef.current);
    };
  }, []);

  const handleCopyNotifShareLink = useCallback(async (e, key, url, toastMessage = 'Copied link!') => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (!url) return;
    const ok = await copyToClipboard(url);
    if (!ok) {
      notifySettingsSaved('Copy unavailable', { tone: 'error', durationMs: 2200 });
      return;
    }
    setCopiedNotifLinkKey(key);
    if (copiedNotifLinkTimerRef.current) clearTimeout(copiedNotifLinkTimerRef.current);
    copiedNotifLinkTimerRef.current = setTimeout(() => {
      setCopiedNotifLinkKey((cur) => (cur === key ? '' : cur));
    }, 1800);
    notifySettingsSaved(toastMessage || 'Copied link!', { durationMs: 2000 });
  }, []);

  const renderNotifCopyLinkBtn = (entry, key, testId = 'notif-copy-link-btn') => {
    if (!entry?.url) return null;
    const isCopied = copiedNotifLinkKey === key;
    return (
      <button
        type="button"
        className={`btn btn-xs notif-copy-link-btn ${isCopied ? 'is-copy-confirmed' : ''}`.trim()}
        data-testid={testId}
        data-share-kind={entry.kind}
        data-copy-count={entry.count > 1 ? entry.count : undefined}
        aria-label={entry.title}
        title={isCopied ? 'Copied!' : entry.title}
        onClick={(e) => handleCopyNotifShareLink(e, key, entry.url, entry.toastMessage)}
      >
        {isCopied ? '✓' : <XeroIcon emoji="🔗" size={13} alt={entry.title} />}
      </button>
    );
  };

  const globalCooldown = useAnyActiveCooldown();
  const { unitSystem } = useMeasurementUnits();
  const hasSlowdown = Boolean(globalCooldown?.active);
  const slowdownExplanation = useMemo(
    () => (hasSlowdown ? getSlowdownExplanation(globalCooldown) : null),
    [hasSlowdown, globalCooldown]
  );

  const isMobile = variant === 'mobile';
  const hasPendingSync = Array.isArray(pendingApprovals)
    ? pendingApprovalsLoaded !== false
    : fetchedPendingLoaded;
  const hasGovProposalsSync = Array.isArray(pendingGovernanceProposals)
    ? pendingGovernanceProposalsLoaded !== false
    : fetchedGovProposalsLoaded;

  const livePendingList = useMemo(() => {
    const source = Array.isArray(pendingApprovals) ? pendingApprovals : fetchedPending;
    return (source || []).filter(
      (r) => r && r.id && r.status === 'pending' && !resolvedRequestIds.has(r.id)
    );
  }, [pendingApprovals, fetchedPending, resolvedRequestIds]);

  const pendingById = useMemo(() => {
    const map = new Map();
    for (const req of livePendingList) {
      map.set(req.id, req);
    }
    return map;
  }, [livePendingList]);

  const livePendingGovProposals = useMemo(() => {
    if (preferences.governance_proposals === false) return [];
    const source = Array.isArray(pendingGovernanceProposals)
      ? pendingGovernanceProposals
      : fetchedGovProposals;
    return (source || []).filter((p) => p && p.id && p.status === 'pending');
  }, [pendingGovernanceProposals, fetchedGovProposals, preferences.governance_proposals]);

  const pendingGovById = useMemo(() => {
    const map = new Map();
    for (const prop of livePendingGovProposals) {
      map.set(String(prop.id), prop);
    }
    return map;
  }, [livePendingGovProposals]);

  // Reactively derive inbox lists so async pendingApprovals updates NEVER drop alerts
  const allNotifications = useMemo(
    () =>
      rawNotifications.filter((n) => {
        const sigReqId = String(n?.meta?.requestId || '').trim();
        const isSigReqAlert =
          n?.actionType === 'open_land_approval' ||
          n?.type === 'signature_request' ||
          (sigReqId && String(n?.dedupeKey || '').trim() === `sigreq:${sigReqId}`);
        if (isSigReqAlert && sigReqId && resolvedRequestIds.has(sigReqId)) {
          return false;
        }
        if (n.actionType === 'open_land_approval' && n.meta?.requestId) {
          if (pendingById.has(n.meta.requestId)) return true;
          // While parent pending list is still loading, preserve unread approval alerts (no 0 flicker)
          return !hasPendingSync && !n.read;
        }
        return true;
      }),
    [rawNotifications, resolvedRequestIds, pendingById, hasPendingSync]
  );

  const notifications = useMemo(
    () =>
      filterHudVisibleNearbyNotifications(
        allNotifications.filter((n) => {
          if (n.actionType === 'open_land_approval' && n.meta?.requestId) {
            if (resolvedRequestIds.has(n.meta.requestId)) return false;
            if (pendingById.has(n.meta.requestId)) return true;
            return !hasPendingSync && !n.read;
          }
          if (n.actionType === 'open_governance_proposal' && n.meta?.proposalId) {
            const propId = String(n.meta.proposalId);
            const isPendingPropAlert = !n.meta?.status || n.meta.status === 'pending';
            if (isPendingPropAlert) {
              if (pendingGovById.has(propId)) return true;
              if (hasGovProposalsSync) return false;
              return !n.read;
            }
          }
          return !n.read || (open && viewedWhileOpenIds.has(n.id));
        }),
        hudVisibleParcelSet
      ),
    [
      allNotifications,
      resolvedRequestIds,
      pendingById,
      hasPendingSync,
      pendingGovById,
      hasGovProposalsSync,
      open,
      viewedWhileOpenIds,
      hudVisibleParcelSet
    ]
  );

  const isMobileVariant = variant === 'mobile';
  const activeLiveLandChatNotifs = useMemo(() => {
    const list = Array.isArray(liveLandChats) ? liveLandChats : [];
    const chatWord = isMobileVariant ? 'Chat' : 'Land Chat';
    return list
      .filter((entry) => entry && entry.parcelId && !dismissedLiveChatIds.has(entry.parcelId))
      .map((entry) => ({
        id: entry.id || `live-land-chat:${entry.parcelId}`,
        isLiveLandChat: true,
        isSyntheticPending: true,
        read: seenLiveChatIds.has(entry.parcelId),
        category: 'live_land_chat',
        severity: 'action',
        title: entry.title || `Live ${chatWord} at ${entry.displayName || 'this land'}`,
        message:
          entry.message ||
          `You're on ${entry.displayName || 'this land'} — encrypted ${chatWord} is live here.`,
        parcelId: entry.parcelId,
        displayName: entry.displayName || 'this land',
        land: entry.land || null,
        chatTarget: entry.chatTarget || null,
        chatAvailability: entry.chatAvailability || {
          canChat: true,
          code: 'ready',
          title: '',
          reason: ''
        },
        messageCount: Number(entry.messageCount || 0),
        pinCount: Number(entry.pinCount || 0),
        actionType: 'open_land_chat',
        actionLabel: 'Chat',
        createdAt: '',
        meta: {
          parcelId: entry.parcelId,
          landTitle: entry.displayName || ''
        }
      }));
  }, [liveLandChats, dismissedLiveChatIds, isMobileVariant, seenLiveChatIds]);

  // Prune dismissed/seen live land chat entries once the user leaves those lands so re-entering alerts fresh
  useEffect(() => {
    const activeIds = new Set(
      (Array.isArray(liveLandChats) ? liveLandChats : [])
        .map((entry) => entry?.parcelId)
        .filter(Boolean)
    );
    setDismissedLiveChatIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set();
      for (const id of prev) {
        if (activeIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setSeenLiveChatIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set();
      for (const id of prev) {
        if (activeIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [liveLandChats]);

  useEffect(() => {
    if (!open || activeTab !== 'inbox' || activeLiveLandChatNotifs.length === 0) return;
    for (const item of activeLiveLandChatNotifs) {
      if (item.parcelId) viewedLiveChatIdsRef.current.add(item.parcelId);
    }
  }, [open, activeTab, activeLiveLandChatNotifs]);

  const markLiveChatSeen = useCallback((parcelId) => {
    if (!parcelId) return;
    viewedLiveChatIdsRef.current.delete(parcelId);
    setSeenLiveChatIds((prev) => {
      if (prev.has(parcelId)) return prev;
      const next = new Set(prev);
      next.add(parcelId);
      return next;
    });
  }, []);

  const handleDismissLiveChat = useCallback((e, parcelId) => {
    e?.stopPropagation?.();
    if (!parcelId) return;
    trackNotificationResponseRef.current?.(`live-land-chat:${parcelId}`);
    viewedLiveChatIdsRef.current.delete(parcelId);
    setDismissedLiveChatIds((prev) => {
      if (prev.has(parcelId)) return prev;
      const next = new Set(prev);
      next.add(parcelId);
      return next;
    });
  }, []);

  const closePopover = useCallback(() => {
    openRef.current = false;
    historyOpenRef.current = false;
    setOpen(false);
    setHistoryOpen(false);
    setHistoryPullPx(0);
    historySwipeRef.current = null;
    historyDownSwipeRef.current = null;
    setApprovalNotice(null);
    setApproveAllConfirmOpen(false);
    if (exitingTimersRef.current.size > 0) {
      for (const timerId of exitingTimersRef.current.values()) {
        clearTimeout(timerId);
      }
      exitingTimersRef.current.clear();
      setExitingItems([]);
    }
    if (viewedLiveChatIdsRef.current.size > 0) {
      const seenNow = Array.from(viewedLiveChatIdsRef.current);
      viewedLiveChatIdsRef.current.clear();
      setSeenLiveChatIds((prev) => {
        const next = new Set(prev);
        for (const pid of seenNow) next.add(pid);
        return next;
      });
    }
    if (viewedWhileOpenIdsRef.current.size > 0) {
      const dismissedIds = new Set(viewedWhileOpenIdsRef.current);
      viewedWhileOpenIdsRef.current.clear();
      let unsyncedCount = 0;
      for (const id of dismissedIds) {
        if (syncedReadIdsRef.current.has(id)) {
          syncedReadIdsRef.current.delete(id);
        } else {
          unsyncedCount += 1;
        }
      }
      setViewedWhileOpenIds(new Set());
      setRawNotifications((prev) => prev.filter((n) => !dismissedIds.has(n.id)));
      if (unsyncedCount > 0) {
        setServerUnreadCount((c) => Math.max(0, c - unsyncedCount));
      }
    }
  }, []);

  const forwardNotificationItemToBrowser = useCallback((item, { force = false } = {}) => {
    if (!item) return Promise.resolve(false);
    const isNearby = item.category === 'nearby_land' || item.actionType === 'open_ar_land';
    if (isNearby && !force) {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        return Promise.resolve(false);
      }
      const pid = normalizeNearbyParcelId(item.parcelId || item.meta?.parcelId || '');
      if (pid && hudVisibleParcelSetRef.current.has(pid)) {
        return Promise.resolve(false);
      }
    }
    const id = String(item.id || item.tag || '').trim();
    if (!force && id && swPushedIdsRef.current.has(id)) {
      return Promise.resolve(false);
    }
    return forwardBellNotificationToBrowser(item, {
      force,
      onClick: (clicked) => {
        if (clicked?.id) {
          trackNotificationResponseRef.current?.(clicked.id);
        }
        if (clicked?.id && !clicked.isSyntheticPending && typeof api.markNotificationsRead === 'function') {
          api.markNotificationsRead({ ids: [clicked.id] }).catch(() => {});
        }
        if (onActionRef.current) {
          onActionRef.current(clicked);
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
          );
        }
      }
    });
  }, []);

  const trackNotificationResponse = useCallback(
    (idOrIds, { popoverWillClose = false } = {}) => {
      const uid = user?.id;
      if (!uid) return;
      const ids = (Array.isArray(idOrIds) ? idOrIds : [idOrIds])
        .map((v) => String(v || '').trim().slice(0, 128))
        .filter(Boolean);
      if (ids.length === 0) return;

      const localRes = recordLocalNotifResponse(uid, ids);
      const prevCount = Math.max(respondedCountRef.current, localRes.prevCount);
      const nextCount = Math.max(prevCount, localRes.respondedCount);
      if (nextCount !== respondedCountRef.current) {
        respondedCountRef.current = nextCount;
        setRespondedCount(nextCount);
      }

      if (typeof api.recordNotificationResponse === 'function') {
        api
          .recordNotificationResponse({ ids })
          .then((res) => {
            if (!mountedRef.current || !res) return;
            const serverCount = Number(res.respondedCount || res.pushPrompt?.respondedCount || 0);
            if (serverCount > respondedCountRef.current) {
              respondedCountRef.current = serverCount;
              setRespondedCount(serverCount);
            }
            const serverStatus = String(res.promptStatus || res.pushPrompt?.promptStatus || '');
            if (serverStatus && serverStatus !== pushPromptStatusRef.current) {
              pushPromptStatusRef.current = serverStatus;
              setPushPromptStatus(serverStatus);
              setLocalBrowserPushPromptStatus(uid, serverStatus);
            }
          })
          .catch(() => {});
      }

      const crossedThreshold =
        prevCount < BROWSER_PUSH_PROMPT_MIN_RESPONSES &&
        nextCount >= BROWSER_PUSH_PROMPT_MIN_RESPONSES;
      if (
        crossedThreshold &&
        !toastOfferedForThresholdRef.current &&
        (popoverWillClose || !openRef.current) &&
        shouldOfferBrowserPushPrompt({
          user,
          respondedCount: nextCount,
          promptStatus: pushPromptStatusRef.current,
          browserPushEnabled: preferencesRef.current.browser_push_enabled,
          browserPermission: getBrowserNotificationPermission(),
          iosNeedsHomeScreenInstall: getIosWebPushContext().needsHomeScreenInstall
        })
      ) {
        toastOfferedForThresholdRef.current = true;
        const needsIosInstall = getIosWebPushContext().needsHomeScreenInstall;
        notifySettingsSaved(
          needsIosInstall
            ? "You've responded to 3 notifications! Add SPRAY.LAND to your Home Screen to get bell alerts on your device."
            : "You've responded to 3 notifications! Forward future bell alerts directly to your browser?",
          {
            tone: 'info',
            durationMs: 9000,
            actionLabel: needsIosInstall ? '📲 Setup Guide' : '🔔 Turn On',
            onAction: () => {
              enableBrowserPushRef.current?.();
            }
          }
        );
      }
    },
    [user]
  );
  trackNotificationResponseRef.current = trackNotificationResponse;

  const loadNotifications = useCallback(
    async ({ silent = false } = {}) => {
      if (!user) {
        setRawNotifications([]);
        setServerUnreadCount(0);
        setHasFullUnreadPage(false);
        setFetchedPending([]);
        setFetchedPendingLoaded(false);
        setFetchedGovProposals([]);
        setFetchedGovProposalsLoaded(false);
        setResolvedRequestIds(new Set());
        viewedWhileOpenIdsRef.current.clear();
        syncedReadIdsRef.current.clear();
        setViewedWhileOpenIds(new Set());
        setMintStatus(null);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const shouldFetchPending =
          !Array.isArray(pendingApprovalsRef.current) &&
          typeof api.listPendingSignatures === 'function';
        const shouldFetchGovProposals =
          !Array.isArray(pendingGovProposalsRef.current) &&
          typeof api.listProposals === 'function';
        const [res, sigRes, govRes] = await Promise.all([
          api.getNotifications(NOTIF_FETCH_LIMIT, { unreadOnly: true }),
          shouldFetchPending
            ? api.listPendingSignatures().catch(() => null)
            : Promise.resolve(null),
          shouldFetchGovProposals
            ? api
                .listProposals({ governedOnly: true, status: 'pending', limit: 40 })
                .catch(() => null)
            : Promise.resolve(null)
        ]);
        const list = Array.isArray(res?.notifications) ? res.notifications : [];
        const prefs = res?.preferences ? { ...DEFAULT_PREFS, ...res.preferences } : DEFAULT_PREFS;
        const localResp = readLocalNotifResponseState(user.id);
        const serverRespondedCount = Math.max(
          Number(res?.pushPrompt?.respondedCount || 0),
          Number(res?.preferences?.responded_count || 0)
        );
        const mergedRespondedCount = Math.max(
          respondedCountRef.current,
          localResp.respondedCount,
          serverRespondedCount
        );
        const serverPromptStatus = String(
          res?.pushPrompt?.promptStatus || res?.preferences?.browser_push_prompt_status || ''
        );
        const mergedPromptStatus =
          serverPromptStatus ||
          localResp.promptStatus ||
          (prefs.browser_push_enabled ? 'accepted' : '');
        if (mergedRespondedCount !== respondedCountRef.current) {
          respondedCountRef.current = mergedRespondedCount;
          setRespondedCount(mergedRespondedCount);
        }
        if (mergedPromptStatus && mergedPromptStatus !== pushPromptStatusRef.current) {
          pushPromptStatusRef.current = mergedPromptStatus;
          setPushPromptStatus(mergedPromptStatus);
          setLocalBrowserPushPromptStatus(user.id, mergedPromptStatus);
        }

        if (sigRes && Array.isArray(sigRes.requests)) {
          const freshPending = sigRes.requests.filter((r) => r && r.id && r.status === 'pending');
          setFetchedPending(freshPending);
          setFetchedPendingLoaded(true);
          const freshIds = new Set(freshPending.map((r) => r.id));
          setResolvedRequestIds((prev) => {
            if (prev.size === 0) return prev;
            const next = new Set();
            for (const id of prev) {
              if (freshIds.has(id)) next.add(id);
            }
            return next;
          });
        }
        if (govRes && Array.isArray(govRes.proposals)) {
          const freshGovPending = govRes.proposals.filter(
            (p) => p && p.id && p.status === 'pending'
          );
          setFetchedGovProposals(freshGovPending);
          setFetchedGovProposalsLoaded(true);
        }
        const unreadList = list.filter((n) => {
          if (!n || n.read) return false;
          const rid = String(n.id || '').trim();
          if (rid && syncedReadIdsRef.current.has(rid)) return false;
          return true;
        });
        const reportedUnread = Number.isFinite(Number(res?.unreadCount))
          ? Number(res.unreadCount)
          : unreadList.length;
        setHasFullUnreadPage(
          list.length >= NOTIF_FETCH_LIMIT && unreadList.length >= NOTIF_FETCH_LIMIT
        );
        setRawNotifications((prev) => {
          let next = unreadList;
          if (openRef.current && viewedWhileOpenIdsRef.current.size > 0) {
            const freshIds = new Set(unreadList.map((n) => n.id));
            const stillViewing = prev.filter(
              (n) => n && viewedWhileOpenIdsRef.current.has(n.id) && !freshIds.has(n.id)
            );
            if (stillViewing.length > 0) {
              next = [...unreadList, ...stillViewing].sort((a, b) =>
                String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''))
              );
            }
          }
          rawNotificationsRef.current = next;
          return next;
        });
        setServerUnreadCount(Math.max(0, reportedUnread));
        if (Number.isFinite(Number(res?.readCount))) {
          setServerHistoryCount(Math.max(0, Number(res.readCount)));
        } else if (Number.isFinite(Number(res?.totalCount))) {
          setServerHistoryCount(Math.max(0, Number(res.totalCount)));
        }
        setPreferences(prefs);
        if (res?.mintStatus) setMintStatus(res.mintStatus);

        const currentPerm = getBrowserNotificationPermission();
        setBrowserPerm(currentPerm);

        // Self-healing W3C Web Push subscription sync when browser notifications are enabled on this device
        if (
          prefs.browser_push_enabled &&
          currentPerm === 'granted' &&
          pushSyncedUserRef.current !== user.id
        ) {
          pushSyncedUserRef.current = user.id;
          syncExistingPushSubscription(api)
            .then((syncRes) => {
              if (mountedRef.current && syncRes?.synced) {
                setPushRoutingMode('webpush');
              }
            })
            .catch(() => {});
        }

        if (initializedRef.current && prefs.browser_push_enabled && currentPerm === 'granted') {
          const freshUnread = list.filter(
            (n) => !n.read && !seenIdsRef.current.has(n.id) && !swPushedIdsRef.current.has(n.id)
          );
          for (const item of freshUnread.slice(0, 3)) {
            forwardNotificationItemToBrowser(item);
          }
        }
        for (const item of list) {
          seenIdsRef.current.add(item.id);
        }
        initializedRef.current = true;
      } catch {
        // Non-fatal background fetch failure
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [user, forwardNotificationItemToBrowser]
  );

  // If /api/notifications discovers a brand-new unread approval before parent's next poll, request immediate sync
  useEffect(() => {
    if (!user || !hasPendingSync || typeof onRequestPendingRefreshRef.current !== 'function') {
      return;
    }
    const missingReqIds = [];
    for (const n of rawNotifications) {
      if (n.actionType !== 'open_land_approval' || n.read) continue;
      const reqId = String(n.meta?.requestId || '').trim();
      if (!reqId) continue;
      if (pendingById.has(reqId) || resolvedRequestIds.has(reqId)) continue;
      if (requestedPendingSyncIdsRef.current.has(reqId)) continue;
      requestedPendingSyncIdsRef.current.add(reqId);
      missingReqIds.push(reqId);
    }
    if (missingReqIds.length > 0) {
      onRequestPendingRefreshRef.current();
    }
  }, [user, hasPendingSync, rawNotifications, pendingById, resolvedRequestIds]);

  const userId = user?.id || '';
  const loadNotificationsRef = useRef(loadNotifications);
  loadNotificationsRef.current = loadNotifications;
  useEffect(() => {
    seenIdsRef.current = new Set();
    swPushedIdsRef.current = new Set();
    syntheticSeenIdsRef.current = new Set();
    syntheticInitializedRef.current = false;
    viewedWhileOpenIdsRef.current = new Set();
    requestedPendingSyncIdsRef.current = new Set();
    openRef.current = false;
    initializedRef.current = false;
    toastOfferedForThresholdRef.current = false;
    pushSyncedUserRef.current = '';
    historyOpenRef.current = false;
    historyLoadedOnceRef.current = false;
    historyDidInitEffectRef.current = false;
    setHistoryOpen(false);
    setHistoryItems([]);
    setHistoryError('');
    setHistoryHasMore(false);
    setHistoryNextOffset(0);
    setHistoryTotalCount(0);
    setServerHistoryCount(0);
    setHistorySearch('');
    setHistoryFilter('all');
    setHistoryPullPx(0);
    setViewedWhileOpenIds(new Set());
    if (!userId) {
      respondedCountRef.current = 0;
      pushPromptStatusRef.current = '';
      setRespondedCount(0);
      setPushPromptStatus('');
      setPushRoutingMode('');
      setOpen(false);
      setRawNotifications([]);
      setServerUnreadCount(0);
      setFetchedPending([]);
      setFetchedPendingLoaded(false);
      setFetchedGovProposals([]);
      setFetchedGovProposalsLoaded(false);
      setMintStatus(null);
      return;
    }
    const localResp = readLocalNotifResponseState(userId);
    respondedCountRef.current = localResp.respondedCount;
    pushPromptStatusRef.current = localResp.promptStatus;
    setRespondedCount(localResp.respondedCount);
    setPushPromptStatus(localResp.promptStatus);
    loadNotificationsRef.current({ silent: false });
    lastFocusRefreshMsRef.current = Date.now();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadNotificationsRef.current({ silent: true });
      lastFocusRefreshMsRef.current = Date.now();
    }, NOTIF_POLL_INTERVAL_MS);
    const refreshIfStale = () => {
      const now = Date.now();
      if (now - lastFocusRefreshMsRef.current < NOTIF_FOCUS_MIN_GAP_MS) return;
      lastFocusRefreshMsRef.current = now;
      loadNotificationsRef.current({ silent: true });
    };
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshIfStale();
      }
    };
    const onFocus = () => {
      refreshIfStale();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      window.removeEventListener('focus', onFocus);
    };
  }, [userId]);

  useEffect(() => {
    if (user && refreshSignal > 0) {
      loadNotificationsRef.current({ silent: true });
    }
  }, [user, refreshSignal]);

  // Automatically mark displayed non-approval inbox notifications as seen/read when the user opens Inbox
  // (Pending approvals & pending governance proposals stay actionable in the bell until resolved!)
  useEffect(() => {
    if (!open || activeTab !== 'inbox' || !user) return;
    const newlyViewedIds = notifications
      .filter((n) => {
        if (viewedWhileOpenIdsRef.current.has(n.id)) return false;
        const pendingReqId = n.actionType === 'open_land_approval' ? n.meta?.requestId : '';
        if (pendingReqId && pendingById.has(pendingReqId)) return false;
        const pendingPropId =
          n.actionType === 'open_governance_proposal' ? String(n.meta?.proposalId || '') : '';
        if (pendingPropId && pendingGovById.has(pendingPropId)) return false;
        if (n.actionType === 'sign_snapshot_terms' || n.actionType === 'dao_eligibility_prompt') {
          return false;
        }
        return !n.read;
      })
      .map((n) => n.id);
    if (newlyViewedIds.length === 0) return;
    for (const id of newlyViewedIds) {
      viewedWhileOpenIdsRef.current.add(id);
    }
    setViewedWhileOpenIds(new Set(viewedWhileOpenIdsRef.current));
    api
      .markNotificationsRead({ ids: newlyViewedIds })
      .then((res) => {
        if (!mountedRef.current) return;
        if (Number.isFinite(Number(res?.unreadCount))) {
          for (const id of newlyViewedIds) {
            syncedReadIdsRef.current.add(id);
          }
          setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
        }
      })
      .catch(() => {});
  }, [open, activeTab, notifications, pendingById, pendingGovById, user]);

  const loadNotificationHistory = useCallback(
    async ({ offset = 0, append = false, query = '', filter = 'all' } = {}) => {
      if (!user) return;
      const seq = ++historyFetchSeqRef.current;
      if (append) {
        setHistoryLoadingMore(true);
      } else {
        setHistoryLoading(true);
      }
      setHistoryError('');
      try {
        const { status, category } = resolveHistoryQueryParams(filter);
        const res = await api.getNotifications(NOTIF_HISTORY_PAGE_SIZE, {
          unreadOnly: false,
          history: true,
          offset,
          status,
          category,
          search: String(query || '').trim()
        });
        if (!mountedRef.current || seq !== historyFetchSeqRef.current) return;
        const rows = Array.isArray(res?.notifications) ? res.notifications : [];
        historyLoadedOnceRef.current = true;
        setHistoryItems((prev) => {
          if (!append) return rows;
          const seen = new Set(prev.map((n) => n?.id).filter(Boolean));
          const merged = [...prev];
          for (const row of rows) {
            if (row && (!row.id || !seen.has(row.id))) {
              if (row.id) seen.add(row.id);
              merged.push(row);
            }
          }
          return merged;
        });
        setHistoryHasMore(Boolean(res?.hasMore));
        setHistoryNextOffset(
          Number.isFinite(Number(res?.nextOffset))
            ? Number(res.nextOffset)
            : offset + rows.length
        );
        if (Number.isFinite(Number(res?.totalCount))) {
          setHistoryTotalCount(Math.max(0, Number(res.totalCount)));
        } else if (!append) {
          setHistoryTotalCount(rows.length);
        }
        if (Number.isFinite(Number(res?.readCount))) {
          setServerHistoryCount(Math.max(0, Number(res.readCount)));
        }
      } catch (err) {
        if (!mountedRef.current || seq !== historyFetchSeqRef.current) return;
        setHistoryError(
          isAuthRequiredError(err)
            ? FRIENDLY_SESSION_EXPIRED_NOTICE
            : sanitizeApiErrorMessage(err?.message, 'Could not load notification history.')
        );
      } finally {
        if (mountedRef.current && seq === historyFetchSeqRef.current) {
          setHistoryLoading(false);
          setHistoryLoadingMore(false);
        }
      }
    },
    [user]
  );

  const openNotificationHistory = useCallback(() => {
    if (!user) return;
    historySwipeRef.current = null;
    historyDownSwipeRef.current = null;
    setHistoryPullPx(0);
    setActiveTab('inbox');
    historyOpenRef.current = true;
    historyDidInitEffectRef.current = false;
    setHistoryOpen(true);
    loadNotificationHistory({
      offset: 0,
      append: false,
      query: historySearch,
      filter: historyFilter
    });
  }, [user, loadNotificationHistory, historySearch, historyFilter]);

  const exitNotificationHistory = useCallback(() => {
    historyOpenRef.current = false;
    historyDownSwipeRef.current = null;
    setHistoryOpen(false);
    setHistoryPullPx(0);
    setActiveTab('inbox');
  }, []);

  // Re-query server history when user types a search or picks a filter chip while History is open
  useEffect(() => {
    if (!open || !historyOpen || !user) return undefined;
    if (!historyDidInitEffectRef.current) {
      historyDidInitEffectRef.current = true;
      return undefined;
    }
    if (historySearchDebounceRef.current) {
      clearTimeout(historySearchDebounceRef.current);
    }
    const delayMs = historySearch.trim() ? 220 : 0;
    historySearchDebounceRef.current = setTimeout(() => {
      historySearchDebounceRef.current = null;
      loadNotificationHistory({
        offset: 0,
        append: false,
        query: historySearch,
        filter: historyFilter
      });
    }, delayMs);
    return () => {
      if (historySearchDebounceRef.current) {
        clearTimeout(historySearchDebounceRef.current);
        historySearchDebounceRef.current = null;
      }
    };
  }, [open, historyOpen, user, historySearch, historyFilter, loadNotificationHistory]);

  const handleInboxHistoryTouchStart = useCallback((e, { fromHandle = false } = {}) => {
    if (!user || historyOpenRef.current) return;
    const touch = e?.touches?.[0] || e?.changedTouches?.[0];
    if (!touch) return;
    const bodyEl = inboxBodyRef.current;
    const atBottom =
      fromHandle ||
      !bodyEl ||
      bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 8;
    historySwipeRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startedAtBottom: atBottom,
      fromHandle
    };
  }, [user]);

  const handleInboxHistoryTouchMove = useCallback((e) => {
    const start = historySwipeRef.current;
    if (!start || !start.startedAtBottom || historyOpenRef.current) return;
    const touch = e?.touches?.[0] || e?.changedTouches?.[0];
    if (!touch) return;
    const dy = start.startY - touch.clientY;
    const dx = Math.abs(touch.clientX - start.startX);
    if (dy > 4 && dy >= dx * 1.1) {
      setHistoryPullPx(Math.min(54, Math.round(dy * 0.65)));
    } else {
      setHistoryPullPx(0);
    }
  }, []);

  const handleInboxHistoryTouchEnd = useCallback(
    (e) => {
      const start = historySwipeRef.current;
      historySwipeRef.current = null;
      setHistoryPullPx(0);
      if (!start || historyOpenRef.current) return;
      const touch = e?.changedTouches?.[0] || e?.touches?.[0];
      if (!touch) return;
      if (
        isSwipeUpToHistoryGesture({
          startX: start.startX,
          startY: start.startY,
          endX: touch.clientX,
          endY: touch.clientY,
          startedAtBottom: start.startedAtBottom
        })
      ) {
        openNotificationHistory();
      }
    },
    [openNotificationHistory]
  );

  const handleHistoryDownTouchStart = useCallback((e, { fromHeader = false } = {}) => {
    const touch = e?.touches?.[0] || e?.changedTouches?.[0];
    if (!touch) return;
    const scrollEl = historyScrollRef.current;
    const atTop = fromHeader || !scrollEl || scrollEl.scrollTop <= 4;
    historyDownSwipeRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startedAtTop: atTop
    };
  }, []);

  const handleHistoryDownTouchEnd = useCallback(
    (e) => {
      const start = historyDownSwipeRef.current;
      historyDownSwipeRef.current = null;
      if (!start) return;
      const touch = e?.changedTouches?.[0] || e?.touches?.[0];
      if (!touch) return;
      if (
        isSwipeDownFromHistoryGesture({
          startX: start.startX,
          startY: start.startY,
          endX: touch.clientX,
          endY: touch.clientY,
          startedAtTop: start.startedAtTop
        })
      ) {
        exitNotificationHistory();
      }
    },
    [exitNotificationHistory]
  );

  useEffect(() => {
    if (!open || notifWinMinimized) return undefined;
    const onDocDown = (e) => {
      if (popoverRef.current && popoverRef.current.contains(e.target)) return;
      if (containerRef.current && containerRef.current.contains(e.target)) return;
      if (e.target?.closest?.('[data-notif-trigger="1"]')) return;
      if (e.target?.closest?.('[data-testid="desktop-window-dock"]')) return;
      if (e.target?.closest?.('[data-infotip-portaled="true"]')) return;
      closePopover();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-infotip-portaled="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        if (historyOpenRef.current) {
          exitNotificationHistory();
          return;
        }
        closePopover();
      }
    };
    document.addEventListener('pointerdown', onDocDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, notifWinMinimized, closePopover, exitNotificationHistory]);

  const openNotifications = useCallback(
    (preferredTab = '', anchorEl = null) => {
      if (preferredTab) {
        setActiveTab(normalizeNotifTab(preferredTab));
        historyOpenRef.current = false;
        setHistoryOpen(false);
      }
      if (usePortal) {
        setAnchorStyle(computePortalAnchorStyle(anchorEl, isMobile));
      }
      openRef.current = true;
      setOpen(true);
      if (isDesktopDockable) {
        desktopWinMgr?.restore?.(NOTIFICATIONS_WINDOW_ID);
      }
      setBrowserPerm(getBrowserNotificationPermission());
      loadNotifications({ silent: true });
      if (onOpenSettingsExternal) onOpenSettingsExternal();
    },
    [usePortal, isMobile, isDesktopDockable, desktopWinMgr, loadNotifications, onOpenSettingsExternal]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOpenEvent = (ev) => {
      const tab = normalizeNotifTab(ev?.detail?.tab || 'inbox');
      const trigger =
        typeof document !== 'undefined' ? document.querySelector('[data-notif-trigger="1"]') : null;
      openNotifications(tab, trigger);
    };
    window.addEventListener('sprayland:open-notifications', onOpenEvent);
    window.addEventListener('sprayland:close-notifications', closePopover);
    return () => {
      window.removeEventListener('sprayland:open-notifications', onOpenEvent);
      window.removeEventListener('sprayland:close-notifications', closePopover);
    };
  }, [openNotifications, closePopover]);

  // Clear matching pending request & persisted notifications immediately when approved/rejected from any PREVIEW label or view
  useEffect(() => {
    return subscribePendingRequestResolved(({ requestId, notificationId }) => {
      const reqId = String(requestId || '').trim();
      if (!reqId) return;
      const notifId = String(notificationId || '').trim();
      setResolvedRequestIds((prev) => (prev.has(reqId) ? prev : new Set([...prev, reqId])));
      setFetchedPending((prev) =>
        prev.some((r) => r?.id === reqId) ? prev.filter((r) => r?.id !== reqId) : prev
      );
      setApprovalErrors((prev) => {
        if (!prev[reqId]) return prev;
        const next = { ...prev };
        delete next[reqId];
        return next;
      });
      const matchesResolved = (n) => {
        if (!n) return false;
        if (notifId && String(n.id || '').trim() === notifId) return true;
        const metaReqId = String(n.meta?.requestId || '').trim();
        if (metaReqId && metaReqId === reqId) return true;
        const dedupe = String(n.dedupeKey || '').trim();
        if (dedupe && dedupe === `sigreq:${reqId}`) return true;
        return false;
      };
      const currentRows = Array.isArray(rawNotificationsRef.current)
        ? rawNotificationsRef.current
        : [];
      const matchedRows = currentRows.filter(matchesResolved);
      if (matchedRows.length > 0) {
        const persistedIdsToMark = [];
        let unreadDecrement = 0;
        for (const row of matchedRows) {
          const rid = String(row?.id || '').trim();
          if (rid && !row.isSyntheticPending && !row.read && !syncedReadIdsRef.current.has(rid)) {
            unreadDecrement += 1;
            persistedIdsToMark.push(rid);
            syncedReadIdsRef.current.add(rid);
          }
          if (rid) {
            viewedWhileOpenIdsRef.current.delete(rid);
          }
        }
        const nextRows = currentRows.filter((n) => !matchesResolved(n));
        rawNotificationsRef.current = nextRows;
        setRawNotifications((prev) => prev.filter((n) => !matchesResolved(n)));
        if (unreadDecrement > 0) {
          setServerUnreadCount((c) => Math.max(0, c - unreadDecrement));
        }
        if (persistedIdsToMark.length > 0 && typeof api.markNotificationsRead === 'function') {
          api
            .markNotificationsRead({ ids: persistedIdsToMark })
            .then((res) => {
              if (!mountedRef.current) return;
              if (Number.isFinite(Number(res?.unreadCount))) {
                setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
              }
            })
            .catch(() => {});
        }
      }
    });
  }, []);

  // Subscribe to Service Worker push delivery (zero-duplicate dedup) & OS notification click routing
  useEffect(() => {
    return subscribeServiceWorkerNotificationEvents({
      onPushDelivered: (deliveredId) => {
        swPushedIdsRef.current.add(deliveredId);
        seenIdsRef.current.add(deliveredId);
      },
      onNotificationClick: (notifData) => {
        if (!notifData) return;
        const notifId = String(notifData.id || notifData.tag || '').trim();
        if (notifId) {
          trackNotificationResponseRef.current?.(notifId);
          if (typeof api.markNotificationsRead === 'function') {
            api.markNotificationsRead({ ids: [notifId] }).catch(() => {});
          }
        }
        if (
          onActionRef.current &&
          (notifData.actionType || notifData.parcelId || notifData.sculptureId)
        ) {
          closePopover();
          onActionRef.current(notifData);
        } else {
          const trigger =
            typeof document !== 'undefined'
              ? document.querySelector('[data-notif-trigger="1"]')
              : null;
          openNotifications('inbox', trigger);
        }
      }
    });
  }, [closePopover, openNotifications]);

  // Honor `/?openNotifications=1` deep link when launched from a background OS notification
  useEffect(() => {
    if (!userId || typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (params.get('openNotifications') === '1') {
        params.delete('openNotifications');
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
        window.history?.replaceState?.({}, '', nextUrl);
        const trigger =
          typeof document !== 'undefined'
            ? document.querySelector('[data-notif-trigger="1"]')
            : null;
        openNotifications('inbox', trigger);
      }
    } catch {
      // Ignore malformed URL query
    }
  }, [userId, openNotifications]);

  const toggleNotifications = useCallback(
    (preferredTab = '', anchorEl = null) => {
      const normalized = preferredTab ? normalizeNotifTab(preferredTab) : '';
      if (openRef.current && notifWinMinimized) {
        if (normalized) {
          setActiveTab(normalized);
          historyOpenRef.current = false;
          setHistoryOpen(false);
        }
        desktopWinMgr?.restore?.(NOTIFICATIONS_WINDOW_ID);
        loadNotifications({ silent: true });
        return;
      }
      if (openRef.current && (!normalized || normalized === activeTab)) {
        closePopover();
        return;
      }
      openNotifications(normalized, anchorEl);
    },
    [activeTab, notifWinMinimized, desktopWinMgr, loadNotifications, closePopover, openNotifications]
  );

  const handleNotificationAction = async (item, overrideAction = null) => {
    const effective = overrideAction ? { ...item, ...overrideAction } : item;
    const responseId = String(
      item?.id || item?.meta?.requestId || item?.meta?.proposalId || item?.parcelId || ''
    ).trim();
    if (responseId) {
      trackNotificationResponse(responseId, { popoverWillClose: Boolean(onAction) });
    }
    const pendingReqId = item?.actionType === 'open_land_approval' ? item?.meta?.requestId : '';
    const isStillPendingApproval = Boolean(pendingReqId && pendingById.has(pendingReqId));
    const pendingPropId =
      item?.actionType === 'open_governance_proposal' ? String(item?.meta?.proposalId || '') : '';
    const isStillPendingGovProposal = Boolean(pendingPropId && pendingGovById.has(pendingPropId));
    if (
      item?.id &&
      !item.isSyntheticPending &&
      !item.isRetryReminder &&
      !item.isDriftWarning &&
      !item.isSpeedGuard &&
      !item.isLiveLandChat &&
      !isStillPendingApproval &&
      !isStillPendingGovProposal
    ) {
      viewedWhileOpenIdsRef.current.add(item.id);
      setViewedWhileOpenIds(new Set(viewedWhileOpenIdsRef.current));
      api
        .markNotificationsRead({ ids: [item.id] })
        .then((res) => {
          if (!mountedRef.current) return;
          if (Number.isFinite(Number(res?.unreadCount))) {
            syncedReadIdsRef.current.add(item.id);
            setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
          }
        })
        .catch(() => {});
    }
    if (onAction) {
      closePopover();
      onAction(effective);
    }
  };

  const baseDisplayNotifsRef = useRef([]);
  const actionablePendingApprovalsRef = useRef([]);

  const scheduleItemExit = useCallback(({ item, requestId = '', outcome = 'approved' }) => {
    const key = String(requestId || item?.id || '').trim();
    if (!key || !item) return;
    const currentList = baseDisplayNotifsRef.current || [];
    const foundIdx = currentList.findIndex(
      (n) =>
        (requestId && n?.meta?.requestId === requestId) ||
        (item?.id && n?.id === item.id)
    );
    const snapshotIndex = foundIdx >= 0 ? foundIdx : 0;
    const snapshot = {
      key,
      requestId: String(requestId || ''),
      outcome,
      index: snapshotIndex,
      item: { ...item }
    };

    setExitingItems((prev) => {
      const filtered = prev.filter((e) => e.key !== key);
      return [...filtered, snapshot];
    });

    const prevTimer = exitingTimersRef.current.get(key);
    if (prevTimer) clearTimeout(prevTimer);
    const timerId = setTimeout(() => {
      exitingTimersRef.current.delete(key);
      if (!mountedRef.current) return;
      setExitingItems((prev) => prev.filter((e) => e.key !== key));
    }, NOTIF_EXIT_ANIM_MS);
    exitingTimersRef.current.set(key, timerId);
  }, []);

  const approveSingleRequest = async (
    reqObj,
    item,
    {
      autoFitScale = false,
      targetParcelId: retargetParcelId = '',
      suppressNotice = false,
      isBatch = false,
      batchComplete = false,
      batchCount = 0,
      retryTransientOnce = false
    } = {}
  ) => {
    const requestId = reqObj?.id || item?.meta?.requestId || '';
    if (!requestId) return { ok: false, error: 'Missing request ID' };
    setApprovalBusyId(requestId);
    setApprovalBusyAction('approve');
    if (!suppressNotice) setApprovalNotice(null);
    setApprovalErrors((prev) => {
      if (!prev[requestId]) return prev;
      const next = { ...prev };
      delete next[requestId];
      return next;
    });

    const executeSignCall = async () => {
      const cleanRetargetParcelId = String(retargetParcelId || '').trim();
      let extSig = '';
      if (
        !autoFitScale &&
        !cleanRetargetParcelId &&
        reqObj?.canonicalMessage &&
        reqObj?.ownerAddress &&
        user?.walletAddress &&
        user.walletAddress.toLowerCase() !== reqObj.ownerAddress.toLowerCase() &&
        typeof window !== 'undefined' &&
        window.ethereum
      ) {
        extSig = await window.ethereum.request({
          method: 'personal_sign',
          params: [reqObj.canonicalMessage, reqObj.ownerAddress]
        });
      }
      const signPayload = {
        ...(extSig ? { signature: extSig } : {}),
        ...(autoFitScale ? { autoFitScale: true } : {}),
        ...(cleanRetargetParcelId ? { targetParcelId: cleanRetargetParcelId } : {})
      };
      const signRes = await api.mobileSignRequest(requestId, signPayload);
      if (signRes?.ok === false || signRes?.status === 'failed') {
        throw new Error(signRes?.error || 'Approval did not confirm on server.');
      }
      return signRes;
    };

    try {
      let signRes;
      try {
        signRes = await executeSignCall();
      } catch (firstErr) {
        const status = Number(firstErr?.status || 0);
        const isTransient = retryTransientOnce && (!status || status >= 500 || status === 429);
        if (!isTransient) throw firstErr;
        await new Promise((r) => setTimeout(r, 320));
        signRes = await executeSignCall();
      }

      const targetParcelId = String(
        signRes?.result?.sculpture?.parcelId ||
          signRes?.result?.parcel?.parcelId ||
          signRes?.request?.parcelId ||
          reqObj?.parcelId ||
          item?.parcelId ||
          ''
      ).trim();
      const targetSculptureId = String(
        signRes?.result?.sculpture?.id || reqObj?.sculptureId || item?.sculptureId || ''
      ).trim();
      const targetLandTitle = String(
        signRes?.request?.landDisplayName ||
          reqObj?.landDisplayName ||
          reqObj?.parcelName ||
          item?.meta?.landTitle ||
          ''
      ).trim();
      const executedNotifId = String(signRes?.notification?.id || '').trim();

      const supersededIds = Array.isArray(signRes?.supersededRequestIds)
        ? signRes.supersededRequestIds
        : Array.isArray(signRes?.result?.supersededRequestIds)
        ? signRes.result.supersededRequestIds
        : [];
      const clearedReqIdSet = new Set([
        requestId,
        ...supersededIds.map((id) => String(id || '').trim()).filter(Boolean)
      ]);
      const supersededNotifIds = (rawNotificationsRef.current || [])
        .filter(
          (n) =>
            n?.id &&
            !n.isSyntheticPending &&
            n.meta?.requestId &&
            clearedReqIdSet.has(n.meta.requestId)
        )
        .map((n) => n.id);

      cancelRetryNotification(`approve:${requestId}`);
      trackNotificationResponse(item?.id || `pending-notif:${requestId}`);
      scheduleItemExit({ item, requestId, outcome: 'approved' });
      setResolvedRequestIds((prev) => new Set([...prev, ...clearedReqIdSet]));
      setFetchedPending((prev) => prev.filter((r) => !clearedReqIdSet.has(r.id)));
      const hadUnsyncedPersistedUnread = Boolean(
        item?.id &&
          !item.isSyntheticPending &&
          !item.read &&
          !syncedReadIdsRef.current.has(item.id)
      );
      if (item?.id) {
        viewedWhileOpenIdsRef.current.delete(item.id);
        if (!item.isSyntheticPending) {
          syncedReadIdsRef.current.add(item.id);
        }
      }
      for (const sid of supersededNotifIds) {
        viewedWhileOpenIdsRef.current.delete(sid);
        syncedReadIdsRef.current.add(sid);
      }
      if (executedNotifId) {
        syncedReadIdsRef.current.add(executedNotifId);
      }
      rawNotificationsRef.current = (rawNotificationsRef.current || []).filter(
        (n) =>
          n.id !== item?.id &&
          !clearedReqIdSet.has(n.meta?.requestId) &&
          (!executedNotifId || n.id !== executedNotifId)
      );
      setRawNotifications((prev) =>
        prev.filter(
          (n) =>
            n.id !== item?.id &&
            !clearedReqIdSet.has(n.meta?.requestId) &&
            (!executedNotifId || n.id !== executedNotifId)
        )
      );
      if (hadUnsyncedPersistedUnread) {
        setServerUnreadCount((c) => Math.max(0, c - 1));
      }
      const readIdsToMark = Array.from(
        new Set([
          ...(item?.id && !item.isSyntheticPending ? [item.id] : []),
          ...supersededNotifIds,
          ...(executedNotifId ? [executedNotifId] : [])
        ])
      );
      if (readIdsToMark.length > 0) {
        api
          .markNotificationsRead({ ids: readIdsToMark })
          .then((res) => {
            if (!mountedRef.current) return;
            if (Number.isFinite(Number(res?.unreadCount))) {
              setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
            }
          })
          .catch(() => {});
      }

      const resolvedAction = String(
        signRes?.request?.action || reqObj?.action || item?.meta?.action || ''
      )
        .trim()
        .toLowerCase();
      const isDeleteOrErase =
        resolvedAction === 'delete_sculpture' ||
        resolvedAction === 'remove_sculpture' ||
        resolvedAction === 'erase_land';
      const isMintAction =
        !resolvedAction ||
        resolvedAction === 'create_sculpture' ||
        resolvedAction === 'publish_sculpture';
      const title =
        reqObj?.summaryTitle ||
        String(item?.title || 'Land Transaction').replace(/^✍️\s*Approval needed:\s*/i, '');
      const quotedTitle = title.includes('"') ? title : `"${title}"`;
      const fitSuffix = signRes?.autoFittedScale ? ` (auto-fitted to ${signRes.autoFittedScale}×)` : '';
      const landSuffix = targetLandTitle ? ` on "${targetLandTitle}"` : '';
      const alreadyRemoved = Boolean(
        signRes?.result?.alreadyDeleted || signRes?.result?.alreadyErased
      );
      const alreadyPublished = Boolean(signRes?.result?.alreadyPublished);
      const msg = isDeleteOrErase
        ? alreadyRemoved
          ? `Already removed — cleared ${quotedTitle}${landSuffix}.`
          : `Approved ${quotedTitle}${landSuffix}!`
        : alreadyPublished
        ? `Already published — cleared duplicate alert for ${quotedTitle}${landSuffix}.`
        : isMintAction
        ? `Approved & minted ${quotedTitle}${fitSuffix}${landSuffix}!`
        : `Approved ${quotedTitle}${fitSuffix}${landSuffix}!`;
      const toastTitle = isDeleteOrErase
        ? resolvedAction === 'erase_land'
          ? 'Land Erased'
          : 'Artwork Removed'
        : alreadyPublished
        ? 'Duplicate Alert Cleared'
        : isMintAction
        ? 'Model Approved & Live'
        : 'Request Approved';
      const remainingPendingCount = (actionablePendingApprovalsRef.current || []).filter(
        (entry) => !clearedReqIdSet.has(String(entry?.requestId || ''))
      ).length;
      if (!suppressNotice) {
        setApprovalNotice({
          text: msg,
          title,
          parcelId: targetParcelId,
          landTitle: targetLandTitle,
          sculptureId: targetSculptureId,
          remainingPendingCount,
          isApproved: true
        });
        const goLandItem = targetParcelId
          ? {
              id: executedNotifId || '',
              isSyntheticPending: !executedNotifId,
              parcelId: targetParcelId,
              sculptureId: targetSculptureId,
              focusApprovedItem: Boolean(targetSculptureId),
              actionType: 'open_land',
              actionLabel: 'Land',
              meta: {
                parcelId: targetParcelId,
                parcelUrl: `?parcel=${encodeURIComponent(targetParcelId)}`,
                sculptureId: targetSculptureId,
                landTitle: targetLandTitle,
                focusApprovedItem: Boolean(targetSculptureId)
              }
            }
          : null;
        const singleCopyActions = buildApprovalToastCopyActions([
          {
            action: resolvedAction,
            parcelId: targetParcelId,
            landTitle: targetLandTitle,
            sculptureId: targetSculptureId,
            title
          }
        ]);
        notifySettingsSaved(
          msg,
          {
            title: toastTitle,
            durationMs: 7000,
            ...(goLandItem && onAction
              ? {
                  actionLabel: 'Go to Land',
                  actionEmoji: '🗺️',
                  actionIconOnly: true,
                  actionAriaLabel: targetLandTitle ? `Go to Land: ${targetLandTitle}` : 'Go to Land',
                  onAction: () => {
                    closePopover();
                    onAction(goLandItem);
                  }
                }
              : {}),
            ...(singleCopyActions.length > 0 ? { extraActions: singleCopyActions } : {})
          }
        );
      }
      notifyPendingRequestResolved({
        requestId,
        outcome: 'approved',
        parcelId: targetParcelId,
        sculptureId: targetSculptureId,
        notificationId: executedNotifId || '',
        supersededRequestIds: supersededIds,
        result: signRes
      });
      onApprovalResolved?.({
        type: 'approved',
        requestId,
        supersededRequestIds: supersededIds,
        parcelId: targetParcelId,
        landTitle: targetLandTitle,
        sculptureId: targetSculptureId,
        title,
        remainingPendingCount: isBatch && batchComplete ? 0 : remainingPendingCount,
        batchComplete: Boolean(isBatch && batchComplete),
        batchCount: isBatch && batchComplete ? batchCount : 0,
        result: signRes,
        isBatch
      });
      return {
        ok: true,
        requestId,
        supersededRequestIds: supersededIds,
        parcelId: targetParcelId,
        landTitle: targetLandTitle,
        sculptureId: targetSculptureId
      };
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        cancelRetryNotification(`approve:${requestId}`);
        trackNotificationResponse(item?.id || `pending-notif:${requestId}`);
        scheduleItemExit({ item, requestId, outcome: 'rejected' });
        setResolvedRequestIds((prev) => new Set([...prev, requestId]));
        setFetchedPending((prev) => prev.filter((r) => r.id !== requestId));
        rawNotificationsRef.current = (rawNotificationsRef.current || []).filter(
          (n) => n.id !== item?.id && n.meta?.requestId !== requestId
        );
        setRawNotifications((prev) =>
          prev.filter((n) => n.id !== item?.id && n.meta?.requestId !== requestId)
        );
        if (item?.id && !item.isSyntheticPending) {
          syncedReadIdsRef.current.add(item.id);
          api
            .markNotificationsRead({ ids: [item.id] })
            .then((res) => {
              if (!mountedRef.current) return;
              if (Number.isFinite(Number(res?.unreadCount))) {
                setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
              }
            })
            .catch(() => {});
        }
        notifyPendingRequestResolved({
          requestId,
          outcome: 'rejected',
          parcelId: reqObj?.parcelId || item?.parcelId || ''
        });
        if (!suppressNotice) {
          setApprovalNotice({
            text: clearedMsg,
            parcelId: '',
            landTitle: '',
            sculptureId: '',
            isApproved: false
          });
          notifySettingsSaved(clearedMsg);
        }
        return { ok: true, staleCleared: true, requestId };
      }
      const authExpired = isAuthRequiredError(err);
      const errMsg = authExpired
        ? FRIENDLY_SESSION_EXPIRED_NOTICE
        : sanitizeApiErrorMessage(
            err?.message || 'Could not approve transaction.',
            err?.status || 0,
            err?.data?.code || ''
          );
      const maxSafe = Number(err?.data?.maxSafeScale ?? err?.data?.suggestedScale ?? 0);
      const conflictParcelId = !authExpired ? String(err?.data?.conflictingParcelId || '').trim() : '';
      const conflictLandName = !authExpired ? String(err?.data?.conflictingLandName || '').trim() : '';
      setApprovalErrors((prev) => ({
        ...prev,
        [requestId]: {
          message: errMsg,
          code: authExpired ? 'signed_out' : String(err?.data?.code || ''),
          isAuthError: authExpired,
          action: 'approve',
          maxSafeScale: !authExpired && Number.isFinite(maxSafe) && maxSafe > 0 ? maxSafe : null,
          conflictingParcelId: conflictParcelId || null,
          conflictingLandName: conflictLandName || null
        }
      }));
      if (!authExpired && isTemporaryRetryableError(err)) {
        const cleanTitle =
          reqObj?.summaryTitle ||
          String(item?.title || 'Approval').replace(/^✍️\s*Approval needed:\s*/i, '');
        scheduleRetryNotification({
          key: `approve:${requestId}`,
          actionTitle: cleanTitle,
          actionLabel: 'Retry Approval',
          requestId,
          parcelId: reqObj?.parcelId || item?.parcelId || '',
          onRetry: async () => {
            if (approvalBusyId || approveAllState.running) return;
            try {
              await approveSingleRequest(reqObj, item, {
                autoFitScale: Boolean(autoFitScale),
                suppressNotice: false,
                isBatch: false
              });
            } finally {
              setApprovalBusyId('');
              setApprovalBusyAction('');
            }
          }
        });
      }
      if (!suppressNotice) {
        notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 6500 });
      }
      return { ok: false, requestId, error: errMsg };
    }
  };

  const handleInlineApprove = async (e, reqObj, item, options = {}) => {
    e.stopPropagation();
    const requestId = reqObj?.id || item?.meta?.requestId || '';
    if (!requestId || approvalBusyId || approveAllState.running) return;
    setApproveAllConfirmOpen(false);
    try {
      await approveSingleRequest(reqObj, item, {
        autoFitScale: Boolean(options?.autoFitScale),
        targetParcelId: String(options?.targetParcelId || '').trim(),
        suppressNotice: false,
        isBatch: false
      });
    } finally {
      setApprovalBusyId('');
      setApprovalBusyAction('');
    }
  };

  const handleConfirmApproveAll = async () => {
    if (approvalBusyId || approveAllState.running) return;
    const queue = [...(actionablePendingApprovalsRef.current || [])];
    if (queue.length === 0) {
      setApproveAllConfirmOpen(false);
      return;
    }

    setApproveAllConfirmOpen(false);
    setApprovalNotice(null);
    setApproveAllState({
      running: true,
      total: queue.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      currentTitle: ''
    });

    const succeededIds = [];
    const failedEntries = [];
    const skippedSupersededIds = new Set();
    const approvedByReqId = new Map();
    let lastTarget = { parcelId: '', landTitle: '', sculptureId: '' };

    try {
      for (let i = 0; i < queue.length; i += 1) {
        const entry = queue[i];
        if (skippedSupersededIds.has(String(entry.requestId || ''))) {
          succeededIds.push(entry.requestId);
          setApproveAllState((prev) => ({
            ...prev,
            completed: prev.completed + 1,
            succeeded: prev.succeeded + 1
          }));
          continue;
        }
        const cleanTitle =
          entry.reqObj?.summaryTitle ||
          String(entry.item?.title || 'Pending item').replace(/^✍️\s*Approval needed:\s*/i, '');
        setApproveAllState((prev) => ({
          ...prev,
          currentTitle: cleanTitle
        }));
        const res = await approveSingleRequest(entry.reqObj, entry.item, {
          suppressNotice: true,
          isBatch: true,
          batchComplete: i === queue.length - 1,
          batchCount: queue.length,
          retryTransientOnce: true
        });
        if (res.ok) {
          for (const supId of res.supersededRequestIds || []) {
            if (supId) skippedSupersededIds.add(String(supId));
          }
          succeededIds.push(entry.requestId);
          approvedByReqId.set(entry.requestId, {
            action: entry.reqObj?.action || entry.item?.meta?.action || '',
            parcelId: res.parcelId || entry.reqObj?.parcelId || entry.item?.parcelId || '',
            landTitle: res.landTitle || entry.reqObj?.landDisplayName || entry.item?.meta?.landTitle || '',
            sculptureId: res.sculptureId || entry.reqObj?.sculptureId || entry.item?.sculptureId || '',
            title: cleanTitle
          });
          if (res.parcelId) {
            lastTarget = {
              parcelId: res.parcelId,
              landTitle: res.landTitle || '',
              sculptureId: res.sculptureId || ''
            };
          }
        } else {
          failedEntries.push(entry);
        }
        setApproveAllState((prev) => ({
          ...prev,
          completed: i + 1,
          succeeded: succeededIds.length,
          failed: failedEntries.length
        }));
      }

      // Server verification pass: confirm none of the approved requests remained pending on server
      if (typeof api.listPendingSignatures === 'function') {
        try {
          const verifyRes = await api.listPendingSignatures();
          if (Array.isArray(verifyRes?.requests)) {
            const stillPendingMap = new Map(
              verifyRes.requests
                .filter((r) => r && r.id && r.status === 'pending')
                .map((r) => [r.id, r])
            );
            for (const entry of queue) {
              if (!stillPendingMap.has(entry.requestId)) continue;
              if (failedEntries.some((f) => f.requestId === entry.requestId)) continue;
              const retryRes = await approveSingleRequest(stillPendingMap.get(entry.requestId), entry.item, {
                suppressNotice: true,
                isBatch: true
              });
              if (!retryRes.ok) {
                failedEntries.push(entry);
                approvedByReqId.delete(entry.requestId);
              } else {
                const retryTitle =
                  entry.reqObj?.summaryTitle ||
                  String(entry.item?.title || 'Pending item').replace(/^✍️\s*Approval needed:\s*/i, '');
                approvedByReqId.set(entry.requestId, {
                  action: entry.reqObj?.action || entry.item?.meta?.action || '',
                  parcelId: retryRes.parcelId || entry.reqObj?.parcelId || entry.item?.parcelId || '',
                  landTitle:
                    retryRes.landTitle || entry.reqObj?.landDisplayName || entry.item?.meta?.landTitle || '',
                  sculptureId:
                    retryRes.sculptureId || entry.reqObj?.sculptureId || entry.item?.sculptureId || '',
                  title: retryTitle
                });
              }
            }
            const resolvedSet = new Set(
              succeededIds.filter((id) => !failedEntries.some((f) => f.requestId === id))
            );
            setFetchedPending(
              verifyRes.requests.filter(
                (r) => r && r.id && r.status === 'pending' && !resolvedSet.has(r.id)
              )
            );
          }
        } catch {
          // non-fatal verification sync error
        }
      }
      onRequestPendingRefreshRef.current?.();

      const failedIdSet = new Set(failedEntries.map((f) => f.requestId));
      const confirmedRecords = [];
      for (const entry of queue) {
        if (failedIdSet.has(entry.requestId)) continue;
        const rec = approvedByReqId.get(entry.requestId);
        if (rec) confirmedRecords.push(rec);
      }
      const batchShare = buildBatchApprovalSharePayload(confirmedRecords);

      const confirmedCount = queue.length - failedEntries.length;
      if (failedEntries.length === 0) {
        const msg = `Approved & confirmed all ${confirmedCount} item${confirmedCount === 1 ? '' : 's'}!`;
        setApprovalNotice({
          text: msg,
          parcelId: lastTarget.parcelId,
          landTitle: lastTarget.landTitle,
          sculptureId: lastTarget.sculptureId,
          isApproved: true,
          batchShareText: batchShare.text,
          batchShareCount: batchShare.count,
          batchShareTitle: batchShare.title
        });
        const goLandItem = lastTarget.parcelId
          ? {
              id: '',
              isSyntheticPending: true,
              parcelId: lastTarget.parcelId,
              sculptureId: lastTarget.sculptureId,
              actionType: 'open_land',
              actionLabel: 'Land',
              meta: {
                parcelId: lastTarget.parcelId,
                parcelUrl: `?parcel=${encodeURIComponent(lastTarget.parcelId)}`,
                sculptureId: lastTarget.sculptureId,
                landTitle: lastTarget.landTitle
              }
            }
          : null;
        notifySettingsSaved(msg, {
          title: 'Models Approved & Live',
          durationMs: 7000,
          ...(goLandItem && onAction
            ? {
                actionLabel: 'Go to Land',
                actionEmoji: '🗺️',
                actionIconOnly: true,
                actionAriaLabel: lastTarget?.landTitle
                  ? `Go to Land: ${lastTarget.landTitle}`
                  : 'Go to Land',
                onAction: () => {
                  closePopover();
                  onAction(goLandItem);
                }
              }
            : {}),
          ...(batchShare.text
            ? {
                extraActions: [
                  {
                    actionType: 'copy_batch_links',
                    emoji: '🔗',
                    iconOnly: true,
                    label: batchShare.title || 'Copy share links',
                    testId: 'settings-toast-copy-links-btn',
                    keepOpen: true,
                    onAction: () => copyToClipboard(batchShare.text)
                  }
                ]
              }
            : {})
        });
      } else {
        const msg =
          confirmedCount > 0
            ? `Confirmed ${confirmedCount} of ${queue.length} items — ${failedEntries.length} could not be confirmed.`
            : `Could not confirm ${failedEntries.length} pending item${failedEntries.length === 1 ? '' : 's'} — check details below.`;
        setApprovalNotice({
          text: msg,
          parcelId: lastTarget.parcelId,
          landTitle: lastTarget.landTitle,
          sculptureId: lastTarget.sculptureId,
          isApproved: confirmedCount > 0,
          batchShareText: confirmedCount > 0 ? batchShare.text : '',
          batchShareCount: confirmedCount > 0 ? batchShare.count : 0,
          batchShareTitle: confirmedCount > 0 ? batchShare.title : ''
        });
        notifySettingsSaved(`⚠️ ${msg}`, { tone: 'error', durationMs: 6500 });
      }
    } finally {
      setApprovalBusyId('');
      setApprovalBusyAction('');
      setApproveAllState({
        running: false,
        total: 0,
        completed: 0,
        succeeded: 0,
        failed: 0,
        currentTitle: ''
      });
    }
  };

  const handleInlineReject = async (e, reqObj, item) => {
    e.stopPropagation();
    const requestId = reqObj?.id || item?.meta?.requestId || '';
    if (!requestId || approvalBusyId || approveAllState.running) return;
    setApproveAllConfirmOpen(false);
    setApprovalBusyId(requestId);
    setApprovalBusyAction('reject');
    setApprovalNotice(null);
    setApprovalErrors((prev) => {
      if (!prev[requestId]) return prev;
      const next = { ...prev };
      delete next[requestId];
      return next;
    });
    try {
      await api.rejectSignatureRequest(requestId);
      trackNotificationResponse(item?.id || `pending-notif:${requestId}`);
      scheduleItemExit({ item, requestId, outcome: 'rejected' });
      setResolvedRequestIds((prev) => new Set([...prev, requestId]));
      setFetchedPending((prev) => prev.filter((r) => r.id !== requestId));
      const hadUnsyncedPersistedUnread = Boolean(
        item?.id &&
          !item.isSyntheticPending &&
          !item.read &&
          !syncedReadIdsRef.current.has(item.id)
      );
      if (item?.id) {
        viewedWhileOpenIdsRef.current.delete(item.id);
        if (!item.isSyntheticPending) {
          syncedReadIdsRef.current.add(item.id);
        }
      }
      rawNotificationsRef.current = (rawNotificationsRef.current || []).filter(
        (n) => n.id !== item?.id && n.meta?.requestId !== requestId
      );
      setRawNotifications((prev) =>
        prev.filter((n) => n.id !== item?.id && n.meta?.requestId !== requestId)
      );
      if (hadUnsyncedPersistedUnread) {
        setServerUnreadCount((c) => Math.max(0, c - 1));
      }
      if (item?.id && !item.isSyntheticPending) {
        api
          .markNotificationsRead({ ids: [item.id] })
          .then((res) => {
            if (!mountedRef.current) return;
            if (Number.isFinite(Number(res?.unreadCount))) {
              setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
            }
          })
          .catch(() => {});
      }
      const title =
        reqObj?.summaryTitle ||
        String(item?.title || 'Land Transaction').replace(/^✍️\s*Approval needed:\s*/i, '');
      const msg = `Rejected "${title}".`;
      setApprovalNotice({
        text: msg,
        parcelId: '',
        landTitle: '',
        sculptureId: '',
        isApproved: false
      });
      notifySettingsSaved(msg);
      notifyPendingRequestResolved({
        requestId,
        outcome: 'rejected',
        parcelId: reqObj?.parcelId || item?.parcelId || ''
      });
      onApprovalResolved?.({
        type: 'rejected',
        requestId,
        parcelId: reqObj?.parcelId || item?.parcelId || ''
      });
    } catch (err) {
      if (isStaleResolvedSignatureError(err)) {
        const clearedMsg = formatStaleSignatureClearedMessage(err);
        trackNotificationResponse(item?.id || `pending-notif:${requestId}`);
        scheduleItemExit({ item, requestId, outcome: 'rejected' });
        setResolvedRequestIds((prev) => new Set([...prev, requestId]));
        setFetchedPending((prev) => prev.filter((r) => r.id !== requestId));
        rawNotificationsRef.current = (rawNotificationsRef.current || []).filter(
          (n) => n.id !== item?.id && n.meta?.requestId !== requestId
        );
        setRawNotifications((prev) =>
          prev.filter((n) => n.id !== item?.id && n.meta?.requestId !== requestId)
        );
        if (item?.id && !item.isSyntheticPending) {
          syncedReadIdsRef.current.add(item.id);
          api
            .markNotificationsRead({ ids: [item.id] })
            .then((res) => {
              if (!mountedRef.current) return;
              if (Number.isFinite(Number(res?.unreadCount))) {
                setServerUnreadCount(Math.max(0, Number(res.unreadCount)));
              }
            })
            .catch(() => {});
        }
        setApprovalNotice({
          text: clearedMsg,
          parcelId: '',
          landTitle: '',
          sculptureId: '',
          isApproved: false
        });
        notifySettingsSaved(clearedMsg);
        notifyPendingRequestResolved({
          requestId,
          outcome: 'rejected',
          parcelId: reqObj?.parcelId || item?.parcelId || ''
        });
        return;
      }
      const authExpired = isAuthRequiredError(err);
      const errMsg = authExpired
        ? FRIENDLY_SESSION_EXPIRED_NOTICE
        : sanitizeApiErrorMessage(
            err?.message || 'Could not reject transaction.',
            err?.status || 0,
            err?.data?.code || ''
          );
      setApprovalErrors((prev) => ({
        ...prev,
        [requestId]: {
          message: errMsg,
          code: authExpired ? 'signed_out' : String(err?.data?.code || ''),
          isAuthError: authExpired,
          action: 'reject',
          maxSafeScale: null
        }
      }));
      if (!authExpired && isTemporaryRetryableError(err)) {
        const cleanTitle =
          reqObj?.summaryTitle ||
          String(item?.title || 'Request').replace(/^✍️\s*Approval needed:\s*/i, '');
        scheduleRetryNotification({
          key: `reject:${requestId}`,
          actionTitle: `Reject ${cleanTitle}`,
          actionLabel: 'Retry Reject',
          requestId,
          parcelId: reqObj?.parcelId || item?.parcelId || '',
          onRetry: () => handleInlineReject({ stopPropagation: () => {} }, reqObj, item)
        });
      }
    } finally {
      setApprovalBusyId('');
      setApprovalBusyAction('');
    }
  };

  const handleSnapshotSignTerms = async (e, item) => {
    e.stopPropagation();
    if (!item?.id || snapshotOptInBusyId) return;
    setSnapshotOptInBusyId(item.id);
    setSnapshotOptInError('');
    try {
      let extSig = '';
      let extSigner = '';
      const canonical = String(item?.meta?.canonicalMessage || '').trim();
      if (
        canonical &&
        user?.payoutAddress &&
        user?.walletAddress &&
        user.payoutAddress.toLowerCase() !== user.walletAddress.toLowerCase() &&
        typeof window !== 'undefined' &&
        window.ethereum
      ) {
        extSigner = user.payoutAddress;
        extSig = await window.ethereum.request({
          method: 'personal_sign',
          params: [canonical, user.payoutAddress]
        });
      }
      const res = await api.optInCameraSnapshots(
        extSig ? { signature: extSig, signerAddress: extSigner } : {}
      );
      const readyNotif = res?.notification?.id ? res.notification : null;
      trackNotificationResponse(item.id);
      const removedUnread = rawNotifications.filter(
        (n) =>
          (n.actionType === 'sign_snapshot_terms' || n.id === item.id) &&
          !n.read &&
          !syncedReadIdsRef.current.has(n.id)
      ).length;
      setRawNotifications((prev) => {
        const next = prev.filter(
          (n) => n.actionType !== 'sign_snapshot_terms' && n.id !== item.id
        );
        if (!readyNotif || readyNotif.read) return next;
        return [readyNotif, ...next.filter((n) => n.id !== readyNotif.id)];
      });
      const addedUnread = readyNotif && !readyNotif.read ? 1 : 0;
      const unreadDelta = addedUnread - removedUnread;
      if (unreadDelta !== 0) {
        setServerUnreadCount((c) => Math.max(addedUnread, c + unreadDelta));
      } else if (addedUnread > 0) {
        setServerUnreadCount((c) => Math.max(1, c));
      }
      onSnapshotOptInResolved?.(res);
      notifySettingsSaved(
        'Signed Camera Snapshot terms! Your SPRAY.LAND screenshot is ready.',
        readyNotif && onAction
          ? {
              actionLabel: '📸 View Screenshot →',
              onAction: () => {
                closePopover();
                onAction(readyNotif);
              }
            }
          : undefined
      );
    } catch (err) {
      const msg = err?.message || 'Could not sign Camera Snapshot terms.';
      setSnapshotOptInError(msg);
      notifySettingsSaved(`⚠️ ${msg}`, { tone: 'error' });
    } finally {
      setSnapshotOptInBusyId('');
    }
  };

  const removeDaoEligibilityNotifLocally = useCallback((parcelId, notifId = '') => {
    const cleanPid = String(parcelId || '').trim().toUpperCase();
    const removedUnread = (rawNotificationsRef.current || []).filter((n) => {
      const matches =
        (notifId && n.id === notifId) ||
        (cleanPid &&
          n.actionType === 'dao_eligibility_prompt' &&
          String(n.parcelId || '').trim().toUpperCase() === cleanPid);
      return matches && !n.read && !syncedReadIdsRef.current.has(n.id);
    });
    for (const r of removedUnread) {
      syncedReadIdsRef.current.add(r.id);
      viewedWhileOpenIdsRef.current.delete(r.id);
    }
    const filterFn = (n) =>
      !(
        (notifId && n.id === notifId) ||
        (cleanPid &&
          n.actionType === 'dao_eligibility_prompt' &&
          String(n.parcelId || '').trim().toUpperCase() === cleanPid)
      );
    rawNotificationsRef.current = (rawNotificationsRef.current || []).filter(filterFn);
    setRawNotifications((prev) => prev.filter(filterFn));
    if (removedUnread.length > 0) {
      setServerUnreadCount((c) => Math.max(0, c - removedUnread.length));
    }
  }, []);

  const handleDaoEligibilityApprove = (e, item) => {
    e.stopPropagation();
    const pid = String(item?.parcelId || item?.meta?.parcelId || '').trim();
    if (!pid || daoPromptBusyId) return;
    trackNotificationResponse(item.id, { popoverWillClose: true });
    closePopover();
    setDaoWizardTarget({
      parcelId: pid,
      landTitle: String(item?.meta?.landTitle || '').trim(),
      notificationId: String(item?.id || ''),
      threshold: Number(item?.meta?.threshold || 0)
    });
  };

  const handleDaoEligibilityReject = async (e, item) => {
    e.stopPropagation();
    const pid = String(item?.parcelId || item?.meta?.parcelId || '').trim();
    if (!pid || daoPromptBusyId) return;
    setDaoPromptBusyId(item.id || pid);
    try {
      const res = await api.dismissLandDaoEligibility(pid, {
        mode: 'reject',
        threshold: Number(item?.meta?.threshold || 0),
        notificationId: String(item?.id || '')
      });
      trackNotificationResponse(item.id || `dao-elig:${pid}`);
      scheduleItemExit({ item, outcome: 'rejected' });
      removeDaoEligibilityNotifLocally(pid, item.id);
      const nextT = res?.nextThreshold;
      const landName = String(item?.meta?.landTitle || 'your Land').trim();
      notifySettingsSaved(
        nextT
          ? `Dismissed — we'll notify you again when "${landName}" reaches ${nextT} verified users.`
          : `DAO prompt dismissed for "${landName}".`
      );
    } catch (err) {
      notifySettingsSaved(`⚠️ ${err?.message || 'Could not dismiss DAO prompt.'}`, {
        tone: 'error'
      });
    } finally {
      setDaoPromptBusyId('');
    }
  };

  const handleDaoEligibilityMoreInfo = (e, item) => {
    e.stopPropagation();
    const pid = String(item?.parcelId || item?.meta?.parcelId || '').trim();
    closePopover();
    if (typeof window !== 'undefined') {
      const href = pid ? `/dao?land=${encodeURIComponent(pid)}` : '/dao';
      window.location.assign(href);
    }
  };

  const handleSnapshotDecline = async (e, item) => {
    e.stopPropagation();
    if (!item?.id || snapshotOptInBusyId) return;
    setSnapshotOptInBusyId(item.id);
    setSnapshotOptInError('');
    try {
      const res = await api.declinePendingSnapshots();
      trackNotificationResponse(item.id);
      const removedUnread = rawNotifications.filter(
        (n) =>
          (n.actionType === 'sign_snapshot_terms' || n.id === item.id) &&
          !n.read &&
          !syncedReadIdsRef.current.has(n.id)
      ).length;
      setRawNotifications((prev) =>
        prev.filter((n) => n.actionType !== 'sign_snapshot_terms' && n.id !== item.id)
      );
      if (removedUnread > 0) {
        setServerUnreadCount((c) => Math.max(0, c - removedUnread));
      }
      onSnapshotOptInResolved?.(res);
      notifySettingsSaved('Declined Camera Snapshot opt-in — pending photo discarded.');
    } catch (err) {
      setSnapshotOptInError(err?.message || 'Could not discard pending snapshot.');
    } finally {
      setSnapshotOptInBusyId('');
    }
  };

  const handleDelete = async (e, id) => {
    e.stopPropagation();
    trackNotificationResponse(id);
    const retryTarget = retryReminderNotifs.find((n) => n.id === id);
    if (retryTarget) {
      scheduleItemExit({ item: retryTarget, outcome: 'dismissed' });
      dismissRetryNotification(id);
      return;
    }
    const driftTarget = driftWarningNotifs.find((n) => n.id === id);
    if (driftTarget) {
      // Safe dismiss: hides ONLY this notification card — never touches or breaks active drawing
      scheduleItemExit({ item: driftTarget, outcome: 'dismissed' });
      dismissDriftWarningNotification(id);
      return;
    }
    const speedTarget = speedGuardNotifs.find((n) => n.id === id);
    if (speedTarget) {
      // Safe dismiss: hides ONLY this alert card — never resets draft artwork or lifts speed check
      scheduleItemExit({ item: speedTarget, outcome: 'dismissed' });
      dismissSpeedGuardNotification(id);
      return;
    }
    const target = rawNotifications.find((n) => n.id === id);
    if (target) {
      scheduleItemExit({ item: target, outcome: 'dismissed' });
    }
    const wasViewedSynced = syncedReadIdsRef.current.has(id);
    viewedWhileOpenIdsRef.current.delete(id);
    syncedReadIdsRef.current.delete(id);
    setViewedWhileOpenIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setRawNotifications((prev) => prev.filter((n) => n.id !== id));
    setHistoryItems((prev) => {
      const removed = prev.find((n) => n?.id === id);
      if (!removed) return prev;
      setHistoryTotalCount((c) => Math.max(0, c - 1));
      if (removed.read) {
        setServerHistoryCount((c) => Math.max(0, c - 1));
      }
      return prev.filter((n) => n?.id !== id);
    });
    if (target && !target.read && !wasViewedSynced) {
      setServerUnreadCount((c) => Math.max(0, c - 1));
    }
    api.deleteNotification(id).catch(() => {});
  };

  const handleClearAllInbox = async (e) => {
    e?.stopPropagation?.();
    const hasLocalOnly =
      retryReminderNotifs.length > 0 ||
      driftWarningNotifs.length > 0 ||
      speedGuardNotifs.length > 0;
    if (clearingAll || (allNotifications.length === 0 && !hasLocalOnly)) return;
    setClearingAll(true);
    try {
      const clearedIds = allNotifications.map((n) => n?.id).filter(Boolean);
      if (clearedIds.length > 0) {
        trackNotificationResponse(clearedIds);
      }
      if (allNotifications.length > 0 && typeof api.clearNotifications === 'function') {
        await api.clearNotifications('all');
      }
      setRawNotifications([]);
      setHistoryItems([]);
      setHistoryTotalCount(0);
      setServerHistoryCount(0);
      setHistoryHasMore(false);
      setServerUnreadCount(0);
      setHasFullUnreadPage(false);
      viewedWhileOpenIdsRef.current.clear();
      syncedReadIdsRef.current.clear();
      setViewedWhileOpenIds(new Set());
      // Clearing notifications clears ONLY alert items — never disrupts active drawing
      clearAllActiveRetryNotifications();
      clearAllDriftWarningNotifications();
      clearAllSpeedGuardNotifications();
      notifySettingsSaved('Cleared notifications.');
    } catch {
      notifySettingsSaved('Could not clear notifications.', { tone: 'error' });
    } finally {
      setClearingAll(false);
    }
  };

  const handleTogglePref = async (key) => {
    const nextVal = !preferences[key];
    setSavingPrefKey(key);
    setPreferences((prev) => ({ ...prev, [key]: nextVal }));
    try {
      const res = await api.updateNotificationPreferences({ [key]: nextVal });
      if (res?.preferences) setPreferences({ ...DEFAULT_PREFS, ...res.preferences });
      const cat = CATEGORY_META.find((c) => c.key === key);
      const label = cat ? cat.label : key === 'browser_push_enabled' ? 'Browser alerts' : 'Notification setting';
      flashSettingsSaved(`Saved: ${label} ${nextVal ? 'enabled' : 'disabled'}.`);
    } catch {
      setPreferences((prev) => ({ ...prev, [key]: !nextVal }));
      flashSettingsSaved('Could not save notification preference.', 'error');
    } finally {
      setSavingPrefKey('');
    }
  };

  const handleCopyIosSafariLink = useCallback(async (e) => {
    e?.stopPropagation?.();
    const shareUrl =
      typeof window !== 'undefined' && window.location?.href
        ? window.location.href
        : 'https://spray.land/';
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      }
      setIosLinkCopied(true);
      flashSettingsSaved('Link copied — paste it into Safari to add SPRAY.LAND to your Home Screen.');
      setTimeout(() => {
        if (mountedRef.current) setIosLinkCopied(false);
      }, 2600);
    } catch {
      flashSettingsSaved(`Open ${shareUrl} in Safari to add to Home Screen.`, 'info');
    }
  }, [flashSettingsSaved]);

  const handleEnableBrowserPush = useCallback(async () => {
    setPushFeedback('');
    const currentIosCtx = getIosWebPushContext();
    if (currentIosCtx.needsHomeScreenInstall) {
      if (!openRef.current) {
        setIosGuideOpen(true);
        const trigger =
          typeof document !== 'undefined'
            ? document.querySelector('[data-notif-trigger="1"]')
            : null;
        openNotifications('inbox', trigger);
      } else {
        setIosGuideOpen((prev) => !prev);
      }
      return false;
    }
    setSavingPrefKey('browser_push_enabled');
    try {
      const result = await enableBrowserNotificationRouting(api);
      setBrowserPerm(result.permission || getBrowserNotificationPermission());
      if (!result.ok) {
        const msg =
          result.reason || 'Permission was not granted — you will still get in-app alerts here.';
        setPushFeedback(msg);
        if (result.permission === 'denied') {
          flashSettingsSaved(msg, 'error');
        }
        return false;
      }
      if (result.preferences) {
        setPreferences({ ...DEFAULT_PREFS, ...result.preferences });
      } else {
        setPreferences((prev) => ({
          ...prev,
          browser_push_enabled: true,
          browser_push_prompt_status: 'accepted'
        }));
      }
      pushPromptStatusRef.current = 'accepted';
      setPushPromptStatus('accepted');
      if (user?.id) {
        setLocalBrowserPushPromptStatus(user.id, 'accepted');
        pushSyncedUserRef.current = user.id;
      }
      setPushRoutingMode(result.pushSubscribed ? 'webpush' : 'foreground');
      const successMsg = result.pushSubscribed
        ? 'Browser notifications active — bell alerts will reach this device even when the tab is closed!'
        : 'Browser notifications enabled!';
      setPushFeedback(successMsg);
      flashSettingsSaved('Saved: Browser notifications enabled.');
      await forwardNotificationItemToBrowser(
        {
          id: 'graffiland-push-enabled',
          tag: 'graffiland-push-enabled',
          title: 'SPRAY.LAND Notifications Active',
          message:
            'Bell notifications will now be forwarded directly to your browser so you never miss updates.'
        },
        { force: true }
      );
      return true;
    } catch {
      setPushFeedback('Could not save browser notification setting.');
      flashSettingsSaved('Could not save browser notification setting.', 'error');
      return false;
    } finally {
      setSavingPrefKey('');
    }
  }, [user?.id, flashSettingsSaved, forwardNotificationItemToBrowser, openNotifications]);
  enableBrowserPushRef.current = handleEnableBrowserPush;

  const handleDismissBrowserPushOptIn = useCallback(async () => {
    setIosGuideOpen(false);
    pushPromptStatusRef.current = 'dismissed';
    setPushPromptStatus('dismissed');
    if (user?.id) {
      setLocalBrowserPushPromptStatus(user.id, 'dismissed');
    }
    if (typeof api.updateNotificationPreferences === 'function') {
      api
        .updateNotificationPreferences({ browser_push_prompt_status: 'dismissed' })
        .then((res) => {
          if (mountedRef.current && res?.preferences) {
            setPreferences({ ...DEFAULT_PREFS, ...res.preferences });
          }
        })
        .catch(() => {});
    }
    flashSettingsSaved('Got it — you can turn on browser notifications anytime in Settings.', 'info');
  }, [user?.id, flashSettingsSaved]);

  const handleToggleBrowserPush = async () => {
    setPushFeedback('');
    const currentIosCtx = getIosWebPushContext();
    if (currentIosCtx.needsHomeScreenInstall) {
      setIosGuideOpen((prev) => !prev);
      return;
    }
    const currentPerm = getBrowserNotificationPermission();
    setBrowserPerm(currentPerm);

    if (currentPerm === 'unsupported') {
      setPushFeedback('Browser notifications are not supported on this device/browser.');
      return;
    }

    if (preferences.browser_push_enabled && currentPerm === 'granted') {
      setSavingPrefKey('browser_push_enabled');
      try {
        const res = await disableBrowserNotificationRouting(api);
        if (res?.preferences) {
          setPreferences({ ...DEFAULT_PREFS, ...res.preferences });
        } else {
          setPreferences((prev) => ({ ...prev, browser_push_enabled: false }));
        }
        setPushRoutingMode('');
        pushSyncedUserRef.current = '';
        setPushFeedback('Browser notifications paused.');
        flashSettingsSaved('Saved: Browser alerts disabled.');
      } catch {
        setPushFeedback('Could not pause browser notifications.');
      } finally {
        setSavingPrefKey('');
      }
      return;
    }

    await handleEnableBrowserPush();
  };

  // Combine persisted notifications with any live pending approvals whose notification was already read/dismissed
  const syntheticPendingNotifs = useMemo(() => {
    const existingReqIdsInNotifs = new Set(
      notifications
        .filter((n) => n.actionType === 'open_land_approval' && n.meta?.requestId)
        .map((n) => n.meta.requestId)
    );
    return livePendingList
      .filter((req) => !existingReqIdsInNotifs.has(req.id))
      .map((req) => {
        const hasPreview = isPendingSculptureAction(req.action);
        const landTitle = req.landDisplayName || req.parcelName || 'your land';
        const rawReqAgent = String(req.agentName || '').trim();
        const isMobileDelegated = rawReqAgent.toLowerCase() === 'mobile-delegated-publish';
        const isAiReq = Boolean(
          !isMobileDelegated &&
            (String(req.requestedBy || '').toLowerCase() === 'agent' ||
              rawReqAgent.includes(' via ') ||
              Boolean(req.pairingCode) ||
              Boolean(rawReqAgent))
        );
        const actorLabel = isAiReq
          ? formatPrivateAgentLabel({
              agentName: rawReqAgent,
              username: user?.username || '',
              userNumber: user?.userNumber || 0,
              email: user?.email || '',
              showAgentNames: liveShowAgentNames,
              fallback: 'Your paired AI agent'
            })
          : rawReqAgent || 'Your paired AI agent';
        return {
          id: `pending-notif:${req.id}`,
          isSyntheticPending: true,
          read: false,
          category: 'land_activity',
          severity: 'action',
          title: `✍️ Approval needed: ${req.summaryTitle || 'Land Transaction'}`,
          message: hasPreview
            ? `${actorLabel} requested "${req.summaryTitle || req.action}" on "${landTitle}". Preview on the map or approve right here.`
            : `${actorLabel} requested "${req.summaryTitle || req.action}" on "${landTitle}".`,
          parcelId: req.parcelId || '',
          sculptureId: req.sculptureId || '',
          actionType: 'open_land_approval',
          actionLabel: hasPreview ? 'Preview on Land' : 'Review on Land',
          createdAt: req.createdAt,
          meta: {
            requestId: req.id,
            action: req.action,
            isAiPlaced: isAiReq,
            agentName: rawReqAgent,
            landTitle,
            hasSculpturePreview: hasPreview
          }
        };
      });
  }, [
    notifications,
    livePendingList,
    liveShowAgentNames,
    user?.email,
    user?.userNumber,
    user?.username
  ]);

  const syntheticGovProposalNotifs = useMemo(() => {
    const existingGovPropIdsInNotifs = new Set(
      notifications
        .filter((n) => n.actionType === 'open_governance_proposal' && n.meta?.proposalId)
        .map((n) => String(n.meta.proposalId))
    );
    return livePendingGovProposals
      .filter((prop) => !existingGovPropIdsInNotifs.has(String(prop.id)))
      .map((prop) => {
        const queueLabel = GOV_QUEUE_DISPLAY_LABELS[prop.queueType] || 'Governance';
        const landTitle = prop.landDisplayName || prop.parcelId || 'your Land';
        const byLabel = prop.proposerName ? ` by ${prop.proposerName}` : '';
        return {
          id: `gov-proposal:${prop.id}`,
          isSyntheticPending: true,
          isGovProposal: true,
          read: false,
          category: 'governance_proposals',
          severity: prop.queueType === 'dao_treasury' ? 'warning' : 'action',
          title: `🏛️ Proposal: ${prop.title || 'Governance Proposal'}`,
          message: `${queueLabel} proposal on ${landTitle}${byLabel} — open Governance to review all pending proposals.`,
          parcelId: prop.parcelId || '',
          sculptureId: prop.sculptureId || '',
          actionType: 'open_governance_proposal',
          actionLabel: 'Review in Governance',
          createdAt: prop.createdAt || '',
          meta: {
            proposalId: prop.id,
            queueType: prop.queueType || '',
            action: prop.action || '',
            status: 'pending',
            governanceMode: prop.governanceMode || 'landholder',
            landTitle
          }
        };
      });
  }, [notifications, livePendingGovProposals]);

  const syntheticAlertItems = useMemo(
    () => [...syntheticPendingNotifs, ...syntheticGovProposalNotifs],
    [syntheticPendingNotifs, syntheticGovProposalNotifs]
  );

  // Forward brand-new synthetic live pending approval / governance alerts to browser notifications when enabled
  useEffect(() => {
    if (!user?.id) return;
    if (!syntheticInitializedRef.current) {
      for (const item of syntheticAlertItems) {
        syntheticSeenIdsRef.current.add(item.id);
      }
      syntheticInitializedRef.current = true;
      return;
    }
    const fresh = syntheticAlertItems.filter((item) => !syntheticSeenIdsRef.current.has(item.id));
    for (const item of syntheticAlertItems) {
      syntheticSeenIdsRef.current.add(item.id);
    }
    if (
      fresh.length > 0 &&
      preferences.browser_push_enabled &&
      getBrowserNotificationPermission() === 'granted'
    ) {
      for (const item of fresh.slice(0, 3)) {
        const reqId = String(item.meta?.requestId || '');
        const propId = String(item.meta?.proposalId || '');
        const alreadyPushedViaPersisted =
          (reqId && swPushedIdsRef.current.has(reqId)) ||
          (propId && swPushedIdsRef.current.has(propId));
        if (!alreadyPushedViaPersisted) {
          forwardNotificationItemToBrowser(item);
        }
      }
    }
  }, [user?.id, syntheticAlertItems, preferences.browser_push_enabled, forwardNotificationItemToBrowser]);

  const exitingKeySet = useMemo(() => {
    const set = new Set();
    for (const entry of exitingItems) {
      if (entry.key) set.add(entry.key);
      if (entry.requestId) set.add(entry.requestId);
      if (entry.item?.id) set.add(entry.item.id);
    }
    return set;
  }, [exitingItems]);

  const baseDisplayNotifications = [
    ...speedGuardNotifs,
    ...retryReminderNotifs,
    ...driftWarningNotifs,
    ...activeLiveLandChatNotifs,
    ...syntheticPendingNotifs,
    ...syntheticGovProposalNotifs,
    ...notifications
  ].filter((item) => {
    const reqId = item.actionType === 'open_land_approval' ? item.meta?.requestId : '';
    if (reqId && (resolvedRequestIds.has(reqId) || exitingKeySet.has(reqId))) return false;
    if (item?.id && exitingKeySet.has(item.id)) return false;
    return true;
  });
  baseDisplayNotifsRef.current = baseDisplayNotifications;

  const actionablePendingApprovals = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const item of baseDisplayNotifications) {
      if (item.isLiveLandChat || item.actionType !== 'open_land_approval') continue;
      const reqId = String(item.meta?.requestId || '').trim();
      if (!reqId || seen.has(reqId) || resolvedRequestIds.has(reqId) || exitingKeySet.has(reqId)) {
        continue;
      }
      const liveReq = pendingById.get(reqId) || null;
      const reqObj = liveReq || {
        id: reqId,
        parcelId: item.parcelId || '',
        action: item.meta?.action || '',
        summaryTitle: String(item.title || '').replace(/^✍️\s*Approval needed:\s*/i, '')
      };
      seen.add(reqId);
      list.push({ requestId: reqId, reqObj, item });
    }
    return list;
  }, [baseDisplayNotifications, resolvedRequestIds, exitingKeySet, pendingById]);
  actionablePendingApprovalsRef.current = actionablePendingApprovals;

  // Keep exiting notifications mounted in their exact list slots for 380ms so they fade/slide out
  // while remaining notifications below glide smoothly upward into place.
  const displayNotifications = useMemo(() => {
    if (exitingItems.length === 0) return baseDisplayNotifications;
    const merged = [...baseDisplayNotifications];
    const sortedExiting = [...exitingItems].sort((a, b) => a.index - b.index);
    for (const entry of sortedExiting) {
      const insertAt = Math.max(0, Math.min(merged.length, entry.index));
      merged.splice(insertAt, 0, {
        ...entry.item,
        _exitOutcome: entry.outcome,
        _exitKey: entry.key
      });
    }
    return merged;
  }, [baseDisplayNotifications, exitingItems]);

  const activeAlertCount = baseDisplayNotifications.length;
  const hasMultiplePendingApprovals = actionablePendingApprovals.length > 1;

  const hasClearableInboxAlerts = useMemo(() => {
    if (
      retryReminderNotifs.length > 0 ||
      driftWarningNotifs.length > 0 ||
      speedGuardNotifs.length > 0
    ) {
      return true;
    }
    return allNotifications.some((n) => {
      if (!n) return false;
      const reqId = n.actionType === 'open_land_approval' ? n.meta?.requestId : '';
      if (reqId && pendingById.has(reqId)) return false;
      const propId =
        n.actionType === 'open_governance_proposal' ? String(n.meta?.proposalId || '') : '';
      if (propId && pendingGovById.has(propId)) return false;
      return true;
    });
  }, [
    allNotifications,
    pendingById,
    pendingGovById,
    retryReminderNotifs.length,
    driftWarningNotifs.length,
    speedGuardNotifs.length
  ]);

  const unreadRegularCount = useMemo(() => {
    const visibleUnreadRegular = notifications.filter((n) => {
      if (n.read || viewedWhileOpenIds.has(n.id) || exitingKeySet.has(n.id)) return false;
      const pendingReqId = n.actionType === 'open_land_approval' ? n.meta?.requestId : '';
      if (pendingReqId && (pendingById.has(pendingReqId) || exitingKeySet.has(pendingReqId))) {
        return false; // counted via livePendingList or exiting
      }
      const pendingPropId =
        n.actionType === 'open_governance_proposal' ? String(n.meta?.proposalId || '') : '';
      if (pendingPropId && pendingGovById.has(pendingPropId)) return false; // counted via livePendingGovProposals
      return true;
    }).length;
    if (open && activeTab === 'inbox') return 0;
    const rawUnreadInPage = rawNotifications.filter((n) => n && !n.read).length;
    const extraBeyondPage =
      hasFullUnreadPage && viewedWhileOpenIds.size === 0
        ? Math.max(0, serverUnreadCount - rawUnreadInPage)
        : 0;
    return visibleUnreadRegular + extraBeyondPage;
  }, [
    notifications,
    viewedWhileOpenIds,
    exitingKeySet,
    pendingById,
    pendingGovById,
    open,
    activeTab,
    rawNotifications,
    hasFullUnreadPage,
    serverUnreadCount
  ]);

  const unseenLiveChatCount = useMemo(() => {
    if (open && activeTab === 'inbox') return 0;
    return activeLiveLandChatNotifs.filter((n) => !seenLiveChatIds.has(n.parcelId)).length;
  }, [activeLiveLandChatNotifs, seenLiveChatIds, open, activeTab]);

  // Bell badge reflects unread notifications + unresolved pending approvals + pending governance proposals + active unseen on-land live chats + active retry/drift alerts + active Slow Down notice
  const badgeCount =
    unreadRegularCount +
    livePendingList.length +
    livePendingGovProposals.length +
    unseenLiveChatCount +
    retryReminderNotifs.length +
    driftWarningNotifs.length +
    speedGuardNotifs.length +
    (hasSlowdown ? 1 : 0);
  const hasLiveChatAlerts = activeLiveLandChatNotifs.length > 0;
  const canShowBell = Boolean(
    user ||
      hasLiveChatAlerts ||
      retryReminderNotifs.length > 0 ||
      driftWarningNotifs.length > 0 ||
      speedGuardNotifs.length > 0 ||
      hasSlowdown
  );

  const renderNotificationList = (items) => (
    <div className="notif-list">
      {items.map((item) => {
        const isDeletedArt = isDeletedArtworkNotification(item);
        const artHref = isDeletedArt
          ? ''
          : item.meta?.sculptureUrl ||
            (item.sculptureId ? `?sculpture=${encodeURIComponent(item.sculptureId)}` : '');
        const parcelHref =
          item.meta?.parcelUrl ||
          (item.parcelId ? `?parcel=${encodeURIComponent(item.parcelId)}` : '');
        const isLiveLandChat = Boolean(item.isLiveLandChat);
        const isRetryReminder = Boolean(item.isRetryReminder || item.actionType === 'retry_scheduled_action');
        const isDriftWarning = Boolean(item.isDriftWarning || item.actionType === 'land_drift_warning');
        const isSpeedGuard = Boolean(item.isSpeedGuard || item.actionType === 'walking_speed_guard');
        const isVehicleArExited = Boolean(
          item.isVehicleArExited || item.actionType === 'vehicle_ar_exited'
        );
        const isNearbyLandAlert = Boolean(item.category === 'nearby_land' || item.actionType === 'open_ar_land');
        const liveChatAvail = item.chatAvailability || {
          canChat: true,
          code: 'ready',
          title: '',
          reason: ''
        };
        const isLiveChatLocked = isLiveLandChat && liveChatAvail.canChat === false;
        const resolveLockedLiveChat = () => {
          const res = liveChatAvail.resolution || null;
          if (res?.actionType === 'get_directions' && res.href && typeof window !== 'undefined' && typeof window.open === 'function') {
            closePopover();
            window.open(res.href, '_blank', 'noopener,noreferrer');
            return;
          }
          if (onAction) {
            closePopover();
            onAction({
              ...item,
              actionType: 'resolve_land_chat_lock',
              lockCode: liveChatAvail.code || '',
              resolution: res,
              returnToChat: true,
              source: 'chat'
            });
            return;
          }
          closePopover();
          dispatchErrorResolveAction({
            actionType: res?.actionType || 'enable_camera',
            parcelId: item.parcelId || '',
            land: item.land || null,
            chatTarget: item.chatTarget || null,
            returnToChat: true,
            source: 'chat',
            href: res?.href || '',
            code: liveChatAvail.code || ''
          });
        };
        const showLockedLiveChatToast = () => {
          notifySettingsSaved(
            liveChatAvail.reason ||
              (isMobileVariant
                ? 'Chat is currently locked here.'
                : 'Land Chat is currently locked here.'),
            buildLandChatLockNoticeOptions(liveChatAvail, {
              land: item.land,
              onResolve: resolveLockedLiveChat,
              isDesktop: !isMobileVariant
            })
          );
        };
        const isApprovalLink = !isLiveLandChat && item.actionType === 'open_land_approval';
        const requestId = isApprovalLink ? String(item.meta?.requestId || '') : '';
        const liveReq = requestId ? pendingById.get(requestId) || null : null;
        const effectiveReq =
          liveReq ||
          (requestId
            ? {
                id: requestId,
                parcelId: item.parcelId || '',
                action: item.meta?.action || '',
                summaryTitle: String(item.title || '').replace(/^✍️\s*Approval needed:\s*/i, '')
              }
            : null);
        const hasSculpturePreview = Boolean(
          isApprovalLink &&
            (item.meta?.hasSculpturePreview ||
              isPendingSculptureAction(effectiveReq?.action || ''))
        );
        const isBusyApproval = Boolean(requestId && approvalBusyId === requestId);
        const isBusyApproving = isBusyApproval && approvalBusyAction !== 'reject';
        const isBusyRejecting = isBusyApproval && approvalBusyAction === 'reject';
        const exitOutcome = String(item._exitOutcome || '');
        const isExiting = Boolean(exitOutcome);
        const itemApprovalErr = requestId ? approvalErrors?.[requestId] || null : null;
        const canAutoFit =
          itemApprovalErr?.code === 'exceeds_land_bounds' &&
          Number(itemApprovalErr?.maxSafeScale) >= 0.001;
        const canRetargetOverlapLand =
          (itemApprovalErr?.code === 'new_land_overlaps_existing' ||
            itemApprovalErr?.code === 'footprint_overlap') &&
          Boolean(itemApprovalErr?.conflictingParcelId) &&
          String(effectiveReq?.action || item?.meta?.action || '').trim().toLowerCase() ===
            'publish_sculpture';
        const isRepairAlert = Boolean(item.meta?.needsRepair);
        const isGovProposal =
          !isLiveLandChat &&
          (Boolean(item.isGovProposal) || item.actionType === 'open_governance_proposal');
        const isSnapshotOptIn = !isLiveLandChat && item.actionType === 'sign_snapshot_terms';
        const isSnapshotReady = !isLiveLandChat && item.actionType === 'open_snapshot';
        const isDaoEligibilityPrompt =
          !isLiveLandChat && item.actionType === 'dao_eligibility_prompt';
        const isLandLink =
          !isLiveLandChat &&
          !isApprovalLink &&
          !isGovProposal &&
          !isSnapshotOptIn &&
          !isSnapshotReady &&
          !isDaoEligibilityPrompt &&
          item.actionType === 'open_land' &&
          Boolean(parcelHref);
        const isArtLink =
          !isLiveLandChat &&
          !isApprovalLink &&
          !isGovProposal &&
          !isSnapshotOptIn &&
          !isSnapshotReady &&
          !isDaoEligibilityPrompt &&
          !isLandLink &&
          Boolean(artHref) &&
          (item.actionType === 'open_sculpture' || Boolean(item.sculptureId));
        const shareLinks = resolveNotificationShareLinks(item, { artHref, parcelHref });
        const hasStandaloneLandPill = Boolean(
          !isLiveLandChat &&
            !isApprovalLink &&
            !isSnapshotOptIn &&
            !isSnapshotReady &&
            !isDaoEligibilityPrompt &&
            !isLandLink &&
            parcelHref
        );
        const showSecondaryCopyBtn = Boolean(
          shareLinks.secondary &&
            ((isLandLink && Boolean(artHref)) ||
              (hasStandaloneLandPill && shareLinks.primary?.kind !== 'land'))
        );
        const pairPrimaryWithPrimaryLand = Boolean(isLandLink && shareLinks.primary?.kind === 'land');
        const pairPrimaryWithStandaloneLand = Boolean(
          !pairPrimaryWithPrimaryLand && hasStandaloneLandPill && shareLinks.primary?.kind === 'land'
        );
        const pairPrimaryWithArt = Boolean(isArtLink && shareLinks.primary?.kind === 'art');
        const pairSecondaryWithArt = Boolean(
          isLandLink && Boolean(artHref) && showSecondaryCopyBtn && shareLinks.secondary?.kind === 'art'
        );
        const pairSecondaryWithStandaloneLand = Boolean(
          hasStandaloneLandPill && showSecondaryCopyBtn && shareLinks.secondary?.kind === 'land'
        );
        const primaryCopyAlreadyPaired =
          pairPrimaryWithPrimaryLand || pairPrimaryWithStandaloneLand || pairPrimaryWithArt;
        const secondaryCopyAlreadyPaired = pairSecondaryWithArt || pairSecondaryWithStandaloneLand;
        const itemKey = String(item._exitKey || item.id || item.parcelId || item.sculptureId || 'notif');
        return (
          <div
            key={item._exitKey ? `exit:${item._exitKey}` : item.id}
            className={`notif-item-slot ${
              isExiting ? `is-exiting is-exiting-${exitOutcome}` : ''
            }`.trim()}
            data-exit-state={exitOutcome || 'idle'}
          >
          <div className="notif-item-slot-inner">
          <div
            className={`notif-item severity-${item.severity || 'info'} ${
              item.read ? 'is-read' : 'is-unread'
            } ${isLiveLandChat ? 'is-live-land-chat' : ''} ${
              isSnapshotOptIn ? 'is-snapshot-optin' : isSnapshotReady ? 'is-snapshot-ready' : ''
            } ${isBusyApproval ? 'is-pending-busy' : ''}`.trim()}
            data-testid={
              isRetryReminder
                ? 'notif-retry-reminder-item'
                : isDriftWarning
                ? 'notif-drift-warning-item'
                : isSpeedGuard
                ? 'notif-speed-guard-item'
                : isLiveLandChat
                ? 'notif-live-land-chat-item'
                : isGovProposal
                ? 'notif-gov-proposal-item'
                : isDaoEligibilityPrompt
                ? 'notif-dao-eligibility-item'
                : isSnapshotOptIn
                ? 'notif-snapshot-optin-item'
                : isSnapshotReady
                ? 'notif-snapshot-ready-item'
                : undefined
            }
            data-parcel-id={
              isLiveLandChat || isDriftWarning || isGovProposal || isDaoEligibilityPrompt
                ? item.parcelId
                : undefined
            }
            data-proposal-id={isGovProposal ? item.meta?.proposalId || undefined : undefined}
            data-request-id={requestId || undefined}
            data-snapshot-id={item.meta?.snapshotId || undefined}
            data-exit-outcome={exitOutcome || undefined}
            onClick={() => {
              if (isExiting || isSnapshotOptIn || isDaoEligibilityPrompt || isDriftWarning) return;
              if (isSpeedGuard) {
                trackNotificationResponse(item.id, { popoverWillClose: true });
                closePopover();
                if (typeof item.onOpenNearbyMap === 'function') {
                  item.onOpenNearbyMap();
                } else {
                  handleNotificationAction(item, { actionType: 'walking_speed_guard' });
                }
                return;
              }
              if (isRetryReminder) {
                trackNotificationResponse(item.id);
                triggerRetryNotificationAction(item.id);
                return;
              }
              if (isLiveLandChat) {
                if (isLiveChatLocked) {
                  showLockedLiveChatToast();
                  return;
                }
                markLiveChatSeen(item.parcelId);
                handleNotificationAction(item, { actionType: 'open_land_chat' });
                return;
              }
              if (hasSculpturePreview && effectiveReq) {
                handleNotificationAction(item, {
                  actionType: 'preview_pending_sculpture',
                  pendingRequest: liveReq || effectiveReq,
                  returnToNotificationsOnClose: true
                });
                return;
              }
              handleNotificationAction(item);
            }}
          >
            <div className="notif-item-icon" aria-hidden="true">
              {isBusyApproval ? (
                <SprayCanPendingLoader size={24} testId="notif-row-spray-loader" />
              ) : exitOutcome === 'approved' ? (
                '✅'
              ) : exitOutcome === 'rejected' ? (
                '✕'
              ) : isRetryReminder ? (
                '🔄'
              ) : isDriftWarning ? (
                '⚠️'
              ) : isSpeedGuard ? (
                '🚶'
              ) : isLiveLandChat ? (
                '💬'
              ) : isGovProposal ? (
                '🏛️'
              ) : isSnapshotOptIn || isSnapshotReady ? (
                '📸'
              ) : isApprovalLink ? (
                '✍️'
              ) : isRepairAlert ? (
                '🔗'
              ) : item.meta?.approvedAndMinted ? (
                '✨'
              ) : item.meta?.eventType === 'contributor_added' ? (
                '🤝'
              ) : item.meta?.landMinted ? (
                '🗺️'
              ) : (
                iconForCategory(item.category)
              )}
            </div>
            <div className="notif-item-content">
              <div className="notif-item-top">
                <strong className="notif-item-title">
                  {isLiveLandChat && (
                    <span
                      className="notif-live-chat-pill"
                      data-testid="notif-live-chat-pill"
                    >
                      Live
                    </span>
                  )}
                  {isGovProposal && (!item.meta?.status || item.meta.status === 'pending') && (
                    <span className="notif-gov-proposal-pill">Proposal</span>
                  )}
                  {hasSculpturePreview && (
                    <span
                      className="map-preview-pill"
                      style={{ marginRight: 5, verticalAlign: 'middle' }}
                    >
                      Preview
                    </span>
                  )}
                  {(item.meta?.isAiPlaced ||
                    item.actionType === 'open_land_approval' ||
                    item.meta?.needsRepair) && (
                    <span
                      className="profile-ai-pill is-inline"
                      data-testid="notif-item-ai-pill"
                      style={{ marginRight: 5, verticalAlign: 'middle' }}
                    >
                      AI
                    </span>
                  )}
                  {localizeMetricDimensionsInText(
                    item.meta?.agentName
                      ? maskNotificationTextAgentName(item.title, {
                          rawAgentName: item.meta.agentName,
                          username: user?.username || '',
                          userNumber: user?.userNumber || 0,
                          email: user?.email || '',
                          showAgentNames: liveShowAgentNames,
                          fallback: item.meta?.needsRepair ? 'your paired AI agent' : 'Your paired AI agent'
                        })
                      : item.title,
                    unitSystem,
                    { volume: item.meta?.volume || null, compact: true }
                  )}
                </strong>
                <span className="notif-item-time">
                  {isLiveLandChat ? 'On site' : formatRelativeTime(item.createdAt)}
                </span>
              </div>
              <p className="notif-item-msg" data-testid="notif-item-msg">
                {localizeMetricDimensionsInText(
                  item.meta?.agentName
                    ? maskNotificationTextAgentName(item.message, {
                        rawAgentName: item.meta.agentName,
                        username: user?.username || '',
                        userNumber: user?.userNumber || 0,
                        email: user?.email || '',
                        showAgentNames: liveShowAgentNames,
                        fallback: item.meta?.needsRepair ? 'your paired AI agent' : 'Your paired AI agent'
                      })
                    : item.message,
                  unitSystem,
                  { volume: item.meta?.volume || null, compact: true }
                )}
              </p>
              {isApprovalLink && hasSculpturePreview && (liveReq || effectiveReq) && !isExiting && (
                <NotificationModelPreview3D
                  request={liveReq || effectiveReq}
                  onOpenFullPreview={(reqObj) => {
                    handleNotificationAction(item, {
                      actionType: 'preview_pending_sculpture',
                      pendingRequest: reqObj || liveReq || effectiveReq,
                      returnToNotificationsOnClose: true
                    });
                  }}
                />
              )}
              {isSnapshotOptIn && (
                <div
                  className="notif-snapshot-terms-card"
                  data-testid="notif-snapshot-terms-box"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="notif-snapshot-terms-warn">
                    Public Ledger Notice: All Camera Snapshot photos may be publicly visible and
                    recorded on IPFS &amp; Robinhood Chain (up to 10 auto-mints per account in the
                    separate SPRAY.LAND Camera Snapshots collection).
                  </div>
                  <details className="notif-snapshot-terms-details">
                    <summary>Read Snapshot Terms</summary>
                    <ul>
                      {(Array.isArray(item.meta?.termsClauses) && item.meta.termsClauses.length > 0
                        ? item.meta.termsClauses
                        : CAMERA_SNAPSHOT_POLICY.termsClauses
                      ).map((clause, idx) => (
                        <li key={idx}>{clause}</li>
                      ))}
                    </ul>
                  </details>
                  {snapshotOptInError && (
                    <div className="approval-inline-error-msg" role="alert">
                      ⚠️ {snapshotOptInError}
                    </div>
                  )}
                </div>
              )}
              {isSnapshotReady && (item.meta?.thumbUrl || item.meta?.imageUrl) && (
                <div className="notif-snapshot-ready-preview">
                  <img
                    src={item.meta.thumbUrl || item.meta.imageUrl}
                    alt={item.meta?.modelName || item.meta?.landName || 'SPRAY.LAND Screenshot'}
                    className="notif-snapshot-ready-thumb"
                    data-testid="notif-snapshot-ready-thumb"
                  />
                  <div className="notif-snapshot-ready-meta">
                    <strong>{item.meta?.modelName || item.meta?.landName || 'Camera Snapshot'}</strong>
                    <span>
                      {item.meta?.autoMinted && item.meta?.tokenId
                        ? `SSNAP #${item.meta.tokenId} · Tap to share, download, or delete`
                        : 'Tap to share, download, or delete'}
                    </span>
                  </div>
                </div>
              )}
              {itemApprovalErr?.message && (() => {
                const isItemAuthErr =
                  Boolean(itemApprovalErr.isAuthError) ||
                  isAuthRequiredError(itemApprovalErr.message, 0, itemApprovalErr.code || '');
                const displayErrMsg = isItemAuthErr
                  ? FRIENDLY_SESSION_EXPIRED_NOTICE
                  : itemApprovalErr.message;
                const retryIsReject = itemApprovalErr.action === 'reject';
                return (
                <div
                  className="approval-inline-error"
                  data-testid="notif-approval-error"
                  role="alert"
                  onClick={(e) => e.stopPropagation()}
                  style={{ marginBottom: 6 }}
                >
                  <div className="approval-inline-error-msg">⚠️ {displayErrMsg}</div>
                  {isItemAuthErr ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="notif-approval-signin-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        closePopover();
                        dispatchErrorResolveAction({
                          actionType: 'sign_in',
                          code: 'signed_out',
                          message: displayErrMsg
                        });
                      }}
                    >
                      🔑 Sign In
                    </button>
                  ) : canAutoFit && effectiveReq ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="notif-autofit-approve-btn"
                      disabled={Boolean(approvalBusyId)}
                      onClick={(e) =>
                        handleInlineApprove(e, effectiveReq, item, {
                          autoFitScale: true
                        })
                      }
                    >
                      {isBusyApproval ? (
                        <SprayCanPendingLoader size={14} label="Fitting…" testId="notif-autofit-spray-loader" />
                      ) : (
                        `📐 Auto-Fit (${itemApprovalErr.maxSafeScale}×) & Approve`
                      )}
                    </button>
                  ) : canRetargetOverlapLand && effectiveReq ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="notif-retarget-approve-btn"
                      disabled={Boolean(approvalBusyId)}
                      onClick={(e) =>
                        handleInlineApprove(e, effectiveReq, item, {
                          targetParcelId: itemApprovalErr.conflictingParcelId
                        })
                      }
                    >
                      {isBusyApproval ? (
                        <SprayCanPendingLoader size={14} label="Adding to land…" testId="notif-retarget-spray-loader" />
                      ) : (
                        `📍 Add to "${itemApprovalErr.conflictingLandName || itemApprovalErr.conflictingParcelId}"`
                      )}
                    </button>
                  ) : effectiveReq ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="notif-approval-retry-btn"
                      disabled={Boolean(approvalBusyId)}
                      onClick={(e) =>
                        retryIsReject
                          ? handleInlineReject(e, effectiveReq, item)
                          : handleInlineApprove(e, effectiveReq, item)
                      }
                    >
                      {isBusyApproval ? (
                        <SprayCanPendingLoader size={14} label="Retrying…" testId="notif-retry-spray-loader" />
                      ) : (
                        '🔄 Retry'
                      )}
                    </button>
                  ) : null}
                </div>
                );
              })()}
              {(item.actionLabel || isRetryReminder || isDriftWarning || isSpeedGuard || isLiveLandChat || isGovProposal || isDaoEligibilityPrompt || isLandLink || isArtLink || isSnapshotOptIn || isSnapshotReady || Boolean(effectiveReq) || Boolean(shareLinks.primary)) && (
                <div className="notif-item-actions">
                  {isRetryReminder ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary notif-action-btn"
                      data-testid="notif-retry-reminder-btn"
                      title={item.actionLabel || 'Retry Now'}
                      onClick={(e) => {
                        e.stopPropagation();
                        trackNotificationResponse(item.id);
                        triggerRetryNotificationAction(item.id);
                      }}
                    >
                      <XeroIcon emoji="🔄" size={16} /> {compactNotifActionLabel(item.actionLabel, 'Retry')}
                    </button>
                  ) : isDriftWarning ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn"
                        data-testid="notif-drift-navigate-btn"
                        title="Navigate to Land"
                        onClick={(e) => {
                          e.stopPropagation();
                          trackNotificationResponse(item.id, { popoverWillClose: true });
                          closePopover();
                          item.onNavigateToLand?.();
                        }}
                      >
                        <XeroIcon emoji="🧭" size={16} /> Navigate
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn"
                        data-testid="notif-drift-own-land-btn"
                        title="I want my own land for this"
                        onClick={(e) => {
                          e.stopPropagation();
                          trackNotificationResponse(item.id, { popoverWillClose: true });
                          closePopover();
                          item.onMakeOwnLand?.();
                        }}
                      >
                        <XeroIcon emoji="🌱" size={16} /> Claim
                      </button>
                    </>
                  ) : isSpeedGuard ? (
                    isVehicleArExited ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn"
                        data-testid="notif-vehicle-ar-exited-map-btn"
                        title="Open Nearby Map"
                        onClick={(e) => {
                          e.stopPropagation();
                          trackNotificationResponse(item.id, { popoverWillClose: true });
                          closePopover();
                          if (typeof item.onOpenNearbyMap === 'function') {
                            item.onOpenNearbyMap();
                          } else {
                            handleNotificationAction(item, { actionType: 'walking_speed_guard' });
                          }
                        }}
                      >
                        <XeroIcon emoji="🗺️" size={16} /> Nearby Map
                      </button>
                    ) : (
                      <>
                        {item.vehicleArActive ? (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary notif-action-btn"
                            data-testid="notif-vehicle-ar-exit-btn"
                            title="Exit Live Vehicle AR mode"
                            onClick={(e) => {
                              e.stopPropagation();
                              trackNotificationResponse(item.id, { popoverWillClose: true });
                              closePopover();
                              if (typeof item.onExitVehicleAr === 'function') {
                                item.onExitVehicleAr();
                              } else {
                                handleNotificationAction(item, { actionType: 'exit_vehicle_ar' });
                              }
                            }}
                          >
                            <XeroIcon emoji="🛑" size={15} /> Exit Vehicle Mode
                          </button>
                        ) : (
                          (typeof item.onEnterVehicleAr === 'function' || onAction) && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary notif-action-btn"
                              data-testid="notif-speed-guard-vehicle-ar-btn"
                              title="Switch to HD Live Vehicle AR viewer"
                              onClick={(e) => {
                                e.stopPropagation();
                                trackNotificationResponse(item.id, { popoverWillClose: true });
                                closePopover();
                                if (typeof item.onEnterVehicleAr === 'function') {
                                  item.onEnterVehicleAr();
                                } else {
                                  handleNotificationAction(item, {
                                    actionType: 'enter_vehicle_ar'
                                  });
                                }
                              }}
                            >
                              <XeroIcon emoji="🚗" size={15} /> Live Vehicle AR
                            </button>
                          )
                        )}
                        <button
                          type="button"
                          className="btn btn-xs notif-action-btn"
                          data-testid="notif-speed-guard-map-btn"
                          title="Open Nearby Map"
                          onClick={(e) => {
                            e.stopPropagation();
                            trackNotificationResponse(item.id, { popoverWillClose: true });
                            closePopover();
                            if (typeof item.onOpenNearbyMap === 'function') {
                              item.onOpenNearbyMap();
                            } else {
                              handleNotificationAction(item, {
                                actionType: 'walking_speed_guard'
                              });
                            }
                          }}
                        >
                          <XeroIcon emoji="🗺️" size={16} /> Nearby Map
                        </button>
                      </>
                    )
                  ) : isNearbyLandAlert ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn"
                        data-testid="notif-nearby-view-ar-btn"
                        title="See this land in AR"
                        onClick={(e) => {
                          e.stopPropagation();
                          trackNotificationResponse(item.id, { popoverWillClose: true });
                          closePopover();
                          onActionRef.current?.({ ...item, actionType: 'open_ar_land' });
                        }}
                      >
                        <XeroIcon emoji="👁️" size={15} /> See AR Land
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn"
                        data-testid="notif-nearby-star-btn"
                        title="Bookmark this land to your public profile"
                        onClick={(e) => {
                          e.stopPropagation();
                          const pid = String(item.parcelId || item.meta?.parcelId || '').trim();
                          if (pid) recordNearbyLandDismissed(pid);
                          trackNotificationResponse(item.id);
                          onStarNearbyLand?.({
                            parcelId: pid,
                            displayName: String(item.displayName || item.meta?.displayName || '').trim(),
                            source: 'notification'
                          });
                          handleDelete(e, item.id);
                        }}
                      >
                        <XeroIcon emoji="⭐" size={14} /> Star
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn"
                        data-testid="notif-nearby-dismiss-btn"
                        title="Dismiss nearby land notification"
                        onClick={(e) => {
                          const pid = String(item.parcelId || item.meta?.parcelId || '').trim();
                          if (pid) recordNearbyLandDismissed(pid);
                          handleDelete(e, item.id);
                        }}
                      >
                        Dismiss
                      </button>
                    </>
                  ) : isLiveLandChat ? (
                    isLiveChatLocked ? (
                      <span
                        className="chat-locked-inline-group"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="btn btn-xs notif-action-btn notif-open-land-chat-btn is-action-locked"
                          data-testid="notif-open-land-chat-btn"
                          data-locked="true"
                          aria-disabled="true"
                          title={isMobileVariant ? 'Chat (locked)' : 'Land Chat (locked)'}
                          onClick={(e) => {
                            e.stopPropagation();
                            showLockedLiveChatToast();
                          }}
                        >
                          <XeroIcon emoji="🔒" size={12} /> Chat
                        </button>
                        <span data-testid="notif-land-chat-lock-info">
                          <InfoTip
                            title={
                              liveChatAvail.title ||
                              (isMobileVariant ? 'Why Chat is locked' : 'Why Land Chat is locked')
                            }
                            mode="popover"
                            align="right"
                          >
                            <div className="chat-lock-infotip-body">
                              <span>{liveChatAvail.reason}</span>
                              {liveChatAvail.resolution?.label && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary chat-lock-resolve-btn"
                                  data-testid="notif-land-chat-resolve-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    resolveLockedLiveChat();
                                  }}
                                >
                                  {liveChatAvail.resolution.label}
                                </button>
                              )}
                            </div>
                          </InfoTip>
                        </span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn notif-open-land-chat-btn"
                        data-testid="notif-open-land-chat-btn"
                        data-locked="false"
                        title={isMobileVariant ? 'Open Chat' : 'Open Land Chat'}
                        onClick={(e) => {
                          e.stopPropagation();
                          markLiveChatSeen(item.parcelId);
                          handleNotificationAction(item, { actionType: 'open_land_chat' });
                        }}
                      >
                        💬 {compactNotifActionLabel(item.actionLabel, 'Chat')}
                      </button>
                    )
                  ) : isApprovalLink && effectiveReq ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-inline-approve-btn"
                        data-testid="notif-inline-approve-btn"
                        disabled={Boolean(approvalBusyId) || approveAllState.running || isExiting}
                        onClick={(e) => handleInlineApprove(e, effectiveReq, item)}
                      >
                        {isBusyApproving ? (
                          <span className="notif-btn-pending-inline">
                            <SprayCanPendingLoader size={15} testId="notif-btn-spray-loader" />
                            <span>Approving…</span>
                          </span>
                        ) : (
                          '✅ Approve'
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger notif-inline-reject-btn"
                        data-testid="notif-inline-reject-btn"
                        disabled={Boolean(approvalBusyId) || approveAllState.running || isExiting}
                        onClick={(e) => handleInlineReject(e, effectiveReq, item)}
                      >
                        {isBusyRejecting ? (
                          <span className="notif-btn-pending-inline">
                            <SprayCanPendingLoader size={15} testId="notif-btn-spray-loader" />
                            <span>Rejecting…</span>
                          </span>
                        ) : (
                          <>
                            <XeroIcon emoji="❌" size={11} /> Reject
                          </>
                        )}
                      </button>
                      {hasSculpturePreview && (
                        <button
                          type="button"
                          className="btn btn-xs notif-action-btn"
                          data-testid="notif-preview-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNotificationAction(item, {
                              actionType: 'preview_pending_sculpture',
                              pendingRequest: liveReq || effectiveReq,
                              returnToNotificationsOnClose: true
                            });
                          }}
                        >
                          <XeroIcon emoji="👁️" size={16} /> Preview
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn notif-open-land-btn notif-icon-only-btn"
                        data-testid="notif-approve-land-btn"
                        aria-label={item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'}
                        title={item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleNotificationAction(item);
                        }}
                      >
                        <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                      </button>
                    </>
                  ) : isDaoEligibilityPrompt ? (
                    <div className="notif-dao-actions-row">
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn notif-dao-approve-btn"
                        data-testid="notif-dao-approve-btn"
                        title="Choose Custodian size or convert this Land to a DAO"
                        disabled={Boolean(daoPromptBusyId)}
                        onClick={(e) => handleDaoEligibilityApprove(e, item)}
                      >
                        ✅ Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn notif-reject-btn notif-dao-reject-btn"
                        data-testid="notif-dao-reject-btn"
                        title="Dismiss now — remind me at the next user threshold"
                        disabled={Boolean(daoPromptBusyId)}
                        onClick={(e) => handleDaoEligibilityReject(e, item)}
                      >
                        {daoPromptBusyId === (item.id || item.parcelId) ? (
                          <SprayCanPendingLoader size={12} label="Dismissing…" />
                        ) : (
                          '❌ Reject'
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-outline notif-action-btn notif-dao-info-btn"
                        data-testid="notif-dao-info-btn"
                        title="Read the full Land DAO guide and see all eligible Lands"
                        disabled={Boolean(daoPromptBusyId)}
                        onClick={(e) => handleDaoEligibilityMoreInfo(e, item)}
                      >
                        ℹ️ More Info
                      </button>
                    </div>
                  ) : isGovProposal ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary notif-action-btn notif-gov-review-btn"
                      data-testid="notif-gov-review-btn"
                      title="Review in Governance"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNotificationAction(item, {
                          actionType: 'open_governance_proposal'
                        });
                      }}
                    >
                      <XeroIcon emoji="🏛️" size={15} /> Review
                    </button>
                  ) : isSnapshotOptIn ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary notif-action-btn"
                        data-testid="notif-snapshot-sign-btn"
                        title="Sign Terms & Opt In"
                        disabled={Boolean(snapshotOptInBusyId)}
                        onClick={(e) => handleSnapshotSignTerms(e, item)}
                      >
                        {snapshotOptInBusyId === item.id ? (
                          <SprayCanPendingLoader size={14} label="Signing…" testId="notif-snapshot-sign-spray-loader" />
                        ) : (
                          '✍️ Sign'
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs notif-action-btn"
                        data-testid="notif-snapshot-decline-btn"
                        disabled={Boolean(snapshotOptInBusyId)}
                        onClick={(e) => handleSnapshotDecline(e, item)}
                      >
                        Decline
                      </button>
                    </>
                  ) : isSnapshotReady ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary notif-action-btn"
                      data-testid="notif-open-snapshot-btn"
                      title={item.actionLabel || 'View Screenshot'}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNotificationAction(item, { actionType: 'open_snapshot' });
                      }}
                    >
                      📸 {compactNotifActionLabel(item.actionLabel, 'View')}
                    </button>
                  ) : isLandLink ? (
                    <>
                      <span
                        className={pairPrimaryWithPrimaryLand ? 'notif-action-pair' : undefined}
                        data-testid={pairPrimaryWithPrimaryLand ? 'notif-land-action-pair' : undefined}
                      >
                        <button
                          type="button"
                          className="btn btn-xs btn-primary notif-action-btn notif-go-land-btn notif-icon-only-btn"
                          data-testid="notif-go-to-land-btn"
                          aria-label={
                            item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'
                          }
                          title={
                            item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNotificationAction(item, { actionType: 'open_land' });
                          }}
                        >
                          <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                        </button>
                        {pairPrimaryWithPrimaryLand &&
                          renderNotifCopyLinkBtn(
                            shareLinks.primary,
                            `${itemKey}:primary`,
                            'notif-copy-link-btn'
                          )}
                      </span>
                      {artHref && (
                        <span
                          className={pairSecondaryWithArt ? 'notif-action-pair' : undefined}
                          data-testid={pairSecondaryWithArt ? 'notif-art-action-pair' : undefined}
                        >
                          <a
                            href={artHref}
                            className="btn btn-xs notif-action-btn notif-art-icon-btn notif-icon-only-btn"
                            data-testid="notif-art-link"
                            aria-label={
                              item.meta?.sculptureTitle
                                ? `View Art: ${item.meta.sculptureTitle}`
                                : 'View Art'
                            }
                            title={
                              item.meta?.sculptureTitle
                                ? `View Art: ${item.meta.sculptureTitle}`
                                : 'View Art'
                            }
                            onClick={(e) => {
                              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                                e.preventDefault();
                                e.stopPropagation();
                                handleNotificationAction(item, {
                                  actionType: 'open_sculpture'
                                });
                              }
                            }}
                          >
                            <XeroIcon emoji="👀" size={16} alt="View Art" />
                          </a>
                          {pairSecondaryWithArt &&
                            renderNotifCopyLinkBtn(
                              shareLinks.secondary,
                              `${itemKey}:secondary`,
                              'notif-copy-secondary-link-btn'
                            )}
                        </span>
                      )}
                    </>
                  ) : isArtLink ? (
                    <span
                      className={pairPrimaryWithArt ? 'notif-action-pair' : undefined}
                      data-testid={pairPrimaryWithArt ? 'notif-art-action-pair' : undefined}
                    >
                      <a
                        href={artHref}
                        className="btn btn-xs notif-action-btn notif-art-icon-btn notif-icon-only-btn"
                        data-testid="notif-art-link"
                        aria-label={
                          item.meta?.sculptureTitle
                            ? `View Art: ${item.meta.sculptureTitle}`
                            : 'View Art'
                        }
                        title={
                          item.meta?.sculptureTitle
                            ? `View Art: ${item.meta.sculptureTitle}`
                            : 'View Art'
                        }
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                            e.preventDefault();
                            e.stopPropagation();
                            handleNotificationAction(item, { actionType: 'open_sculpture' });
                          }
                        }}
                      >
                        <XeroIcon emoji="👀" size={16} alt="View Art" />
                      </a>
                      {pairPrimaryWithArt &&
                        renderNotifCopyLinkBtn(
                          shareLinks.primary,
                          `${itemKey}:primary`,
                          'notif-copy-link-btn'
                        )}
                    </span>
                  ) : item.actionLabel ? (
                    <button
                      type="button"
                      className={
                        item.actionType === 'open_land_manage' || item.actionType === 'manage_land'
                          ? 'btn btn-xs btn-primary notif-action-btn'
                          : 'btn-xs notif-action-btn'
                      }
                      data-testid={
                        isApprovalLink
                          ? 'notif-approve-land-btn'
                          : isRepairAlert
                          ? 'notif-repair-btn'
                          : item.actionType === 'open_land_manage' || item.actionType === 'manage_land'
                          ? 'notif-rename-land-btn'
                          : undefined
                      }
                      title={item.actionLabel}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNotificationAction(item);
                      }}
                    >
                      {item.actionType === 'open_land_manage' || item.actionType === 'manage_land'
                        ? `✏️ ${compactNotifActionLabel(item.actionLabel, 'Rename')}`
                        : compactNotifActionLabel(item.actionLabel, 'Open')}
                    </button>
                  ) : null}
                  {hasStandaloneLandPill && (
                    <span
                      className={
                        pairPrimaryWithStandaloneLand || pairSecondaryWithStandaloneLand
                          ? 'notif-action-pair'
                          : undefined
                      }
                      data-testid={
                        pairPrimaryWithStandaloneLand || pairSecondaryWithStandaloneLand
                          ? 'notif-land-action-pair'
                          : undefined
                      }
                    >
                      <a
                        href={parcelHref}
                        className="btn btn-xs notif-action-btn notif-land-pill-link notif-icon-only-btn"
                        data-testid="notif-land-link"
                        aria-label={
                          item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'
                        }
                        title={
                          item.meta?.landTitle ? `Go to Land: ${item.meta.landTitle}` : 'Go to Land'
                        }
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                            e.preventDefault();
                            e.stopPropagation();
                            handleNotificationAction(item, { actionType: 'open_land' });
                          }
                        }}
                      >
                        <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                      </a>
                      {pairPrimaryWithStandaloneLand &&
                        renderNotifCopyLinkBtn(
                          shareLinks.primary,
                          `${itemKey}:primary`,
                          'notif-copy-link-btn'
                        )}
                      {pairSecondaryWithStandaloneLand &&
                        renderNotifCopyLinkBtn(
                          shareLinks.secondary,
                          `${itemKey}:secondary`,
                          'notif-copy-secondary-link-btn'
                        )}
                    </span>
                  )}
                  {!primaryCopyAlreadyPaired &&
                    renderNotifCopyLinkBtn(shareLinks.primary, `${itemKey}:primary`, 'notif-copy-link-btn')}
                  {!secondaryCopyAlreadyPaired &&
                    showSecondaryCopyBtn &&
                    renderNotifCopyLinkBtn(
                      shareLinks.secondary,
                      `${itemKey}:secondary`,
                      'notif-copy-secondary-link-btn'
                    )}
                </div>
              )}
            </div>
            {isLiveLandChat ? (
              <button
                type="button"
                className="notif-dismiss-btn is-red-close-btn"
                data-testid="notif-dismiss-live-chat-btn"
                aria-label="Dismiss live land chat alert"
                title="Dismiss"
                onClick={(e) => handleDismissLiveChat(e, item.parcelId)}
              >
                <XeroIcon emoji="❌" size={12} />
              </button>
            ) : !item.isSyntheticPending ? (
              <button
                type="button"
                className="notif-dismiss-btn is-red-close-btn"
                aria-label="Dismiss notification"
                title="Dismiss"
                disabled={isExiting}
                onClick={(e) => handleDelete(e, item.id)}
              >
                <XeroIcon emoji="❌" size={12} />
              </button>
            ) : null}
          </div>
          </div>
          </div>
        );
      })}
    </div>
  );

  const showBrowserPushOptInCard = shouldOfferBrowserPushPrompt({
    user,
    respondedCount,
    promptStatus: pushPromptStatus,
    browserPushEnabled: preferences.browser_push_enabled,
    browserPermission: browserPerm,
    iosNeedsHomeScreenInstall: iosPushCtx.needsHomeScreenInstall
  });
  const showEnableOnThisDeviceCard = Boolean(
    user &&
      preferences.browser_push_enabled &&
      (browserPerm === 'default' || iosPushCtx.needsHomeScreenInstall)
  );

  const renderIosHomeScreenGuide = () => {
    if (!iosGuideOpen || !iosGuideCopy) return null;
    return (
      <div
        className="notif-ios-install-guide"
        data-testid="notif-ios-install-guide"
        role="region"
        aria-label="iOS Home Screen push notification setup"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="notif-ios-guide-head">
          <span className="notif-ios-share-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v12" />
              <path d="M7 8l5-5 5 5" />
              <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
            </svg>
          </span>
          <div className="notif-ios-guide-titles">
            <strong>{iosGuideCopy.title}</strong>
            <span>{iosGuideCopy.subtitle}</span>
          </div>
        </div>
        <ol className="notif-ios-install-steps">
          {iosGuideCopy.steps.map((stepText, idx) => (
            <li key={idx}>
              <span className="notif-ios-step-num" aria-hidden="true">
                {idx + 1}
              </span>
              <span>{stepText}</span>
            </li>
          ))}
        </ol>
        {iosGuideCopy.footnote && (
          <div className="notif-ios-guide-footnote">{iosGuideCopy.footnote}</div>
        )}
        <div className="notif-ios-guide-actions">
          {iosGuideCopy.showCopyLink && (
            <button
              type="button"
              className={`btn btn-xs btn-primary ${iosLinkCopied ? 'is-copy-confirmed' : ''}`.trim()}
              data-testid="notif-ios-copy-link-btn"
              aria-label="Copy link to open in Safari"
              title={iosLinkCopied ? 'Copied!' : 'Copy link to open in Safari'}
              onClick={handleCopyIosSafariLink}
            >
              {iosLinkCopied ? '✓' : <XeroIcon emoji="🔗" size={14} alt="Copy link for Safari" />}
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs"
            data-testid="notif-ios-guide-close"
            onClick={(e) => {
              e.stopPropagation();
              setIosGuideOpen(false);
            }}
          >
            Got it
          </button>
        </div>
      </div>
    );
  };

  const formatHistoryItemCopy = useCallback(
    (rawText, item) =>
      localizeMetricDimensionsInText(
        item?.meta?.agentName
          ? maskNotificationTextAgentName(rawText || '', {
              rawAgentName: item.meta.agentName,
              username: user?.username || '',
              userNumber: user?.userNumber || 0,
              email: user?.email || '',
              showAgentNames: liveShowAgentNames,
              fallback: item.meta?.needsRepair ? 'your paired AI agent' : 'Your paired AI agent'
            })
          : String(rawText || ''),
        unitSystem,
        { volume: item?.meta?.volume || null, compact: true }
      ),
    [user?.username, user?.userNumber, user?.email, liveShowAgentNames, unitSystem]
  );

  const visibleHistoryItems = useMemo(() => {
    const cleanQuery = historySearch.trim();
    return (historyItems || []).filter((item) => {
      if (!item) return false;
      const safeItem =
        !liveShowAgentNames && item.meta?.agentName
          ? {
              ...item,
              title: formatHistoryItemCopy(item.title, item),
              message: formatHistoryItemCopy(item.message, item),
              meta: { ...item.meta, agentName: '' }
            }
          : item;
      return matchesNotificationHistoryFilter(safeItem, {
        filter: historyFilter,
        query: cleanQuery
      });
    });
  }, [historyItems, historyFilter, historySearch, liveShowAgentNames, formatHistoryItemCopy]);

  const groupedHistory = useMemo(
    () => groupNotificationsByDateBucket(visibleHistoryItems),
    [visibleHistoryItems]
  );

  const renderHistoryView = () => {
    const hasActiveFilter = historyFilter !== 'all' || Boolean(historySearch.trim());
    const countLabel = hasActiveFilter
      ? `${visibleHistoryItems.length} match${visibleHistoryItems.length === 1 ? '' : 'es'}`
      : historyTotalCount > visibleHistoryItems.length
        ? `${visibleHistoryItems.length} of ${historyTotalCount}`
        : `${visibleHistoryItems.length}`;

    return (
      <div
        className="notif-history-view"
        data-testid="notif-history-view"
        role="region"
        aria-label="Notification history"
      >
        <div
          className="notif-history-top"
          onTouchStart={(e) => handleHistoryDownTouchStart(e, { fromHeader: true })}
          onTouchEnd={handleHistoryDownTouchEnd}
        >
          <span className="notif-history-grabber" aria-hidden="true" />
          <div className="notif-history-bar">
            <button
              type="button"
              className="notif-history-back-btn"
              data-testid="notif-history-back-btn"
              aria-label="Back to notifications"
              onClick={exitNotificationHistory}
            >
              <span aria-hidden="true">←</span>
              <span>Back</span>
            </button>
            <div className="notif-history-heading">
              <XeroIcon emoji="🕘" size={14} alt="" />
              <strong>History</strong>
              {historyLoading ? (
                <SprayCanPendingLoader size={12} />
              ) : (
                (historyItems.length > 0 || historyTotalCount > 0) && (
                  <span className="notif-history-count-pill" data-testid="notif-history-count">
                    {countLabel}
                  </span>
                )
              )}
            </div>
            <span className="notif-history-bar-spacer" aria-hidden="true" />
          </div>

          <div className="notif-history-search-wrap">
            <span className="notif-history-search-icon" aria-hidden="true">
              <XeroIcon emoji="🔍" size={13} alt="" />
            </span>
            <input
              ref={historySearchInputRef}
              type="search"
              className="notif-history-search-input"
              data-testid="notif-history-search-input"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Search notifications, lands, art…"
              aria-label="Search notification history"
              autoComplete="off"
              spellCheck={false}
            />
            {historySearch && (
              <button
                type="button"
                className="notif-history-search-clear"
                data-testid="notif-history-search-clear-btn"
                aria-label="Clear search"
                onClick={() => {
                  setHistorySearch('');
                  historySearchInputRef.current?.focus?.();
                }}
              >
                ×
              </button>
            )}
          </div>

          <div
            className="notif-history-filters"
            data-testid="notif-history-filters"
            role="group"
            aria-label="Filter notification history"
          >
            {HISTORY_FILTER_CHIPS.map((chip) => {
              const active = historyFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`notif-history-filter-${chip.key}`}
                  className={`notif-history-chip ${active ? 'is-active' : ''}`}
                  onClick={() => setHistoryFilter(chip.key)}
                >
                  <XeroIcon emoji={chip.icon} size={12} alt="" />
                  <span>{chip.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div
          ref={historyScrollRef}
          className="notif-history-scroll"
          data-testid="notif-history-list"
          onTouchStart={(e) => handleHistoryDownTouchStart(e, { fromHeader: false })}
          onTouchEnd={handleHistoryDownTouchEnd}
        >
          {historyLoading && visibleHistoryItems.length === 0 ? (
            <div className="notif-history-state" data-testid="notif-history-loading">
              <SprayCanPendingLoader size={20} label="Loading history…" />
            </div>
          ) : historyError && visibleHistoryItems.length === 0 ? (
            <div className="notif-history-state is-error" role="alert">
              <div className="notif-empty-icon">⚠️</div>
              <strong>Couldn’t load history</strong>
              <p>{historyError}</p>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() =>
                  loadNotificationHistory({
                    offset: 0,
                    append: false,
                    query: historySearch,
                    filter: historyFilter
                  })
                }
              >
                Retry
              </button>
            </div>
          ) : visibleHistoryItems.length === 0 ? (
            <div className="notif-history-state" data-testid="notif-history-empty">
              <div className="notif-empty-icon">{hasActiveFilter ? '🔍' : '🕘'}</div>
              <strong>
                {hasActiveFilter ? 'No matching notifications' : 'No notification history yet'}
              </strong>
              <p>
                {hasActiveFilter
                  ? 'Try a different keyword or switch your filter back to All.'
                  : 'Past alerts for art mints, approvals, lands, and DAOs will appear here.'}
              </p>
              {hasActiveFilter ? (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="notif-history-clear-filters-btn"
                  onClick={() => {
                    setHistorySearch('');
                    setHistoryFilter('all');
                  }}
                >
                  Clear search &amp; filters
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  onClick={exitNotificationHistory}
                >
                  ← Back to Inbox
                </button>
              )}
            </div>
          ) : (
            <>
              {groupedHistory.map((group) => (
                <section key={group.key} className="notif-history-group" aria-label={group.label}>
                  <div className="notif-history-group-label">{group.label}</div>
                  <div className="notif-history-group-items">
                    {group.items.map((item) => {
                      const badge = getHistoryCategoryBadge(item);
                      const ts = formatHistoryTimestamp(item.createdAt);
                      const displayTitle = formatHistoryItemCopy(item.title, item);
                      const displayMsg = formatHistoryItemCopy(item.message, item);
                      const isUnread = !item.read && !viewedWhileOpenIds.has(item.id);
                      const parcelId = String(item.parcelId || item.meta?.parcelId || '').trim();
                      const hideDeletedArt = isDeletedArtworkNotification(item);
                      const sculptureId = hideDeletedArt
                        ? ''
                        : String(item.sculptureId || item.meta?.sculptureId || '').trim();
                      const parcelHref =
                        item.meta?.parcelUrl ||
                        (parcelId ? `?parcel=${encodeURIComponent(parcelId)}` : '');
                      const artHref = hideDeletedArt
                        ? ''
                        : item.meta?.sculptureUrl ||
                          (sculptureId ? `?sculpture=${encodeURIComponent(sculptureId)}` : '');
                      const shareLinks = resolveNotificationShareLinks(item, {
                        artHref,
                        parcelHref
                      });
                      const isDaoGuide =
                        item.actionType === 'dao_eligibility_prompt' ||
                        item.actionType === 'open_dao_guide';
                      const canOpenPrimary = Boolean(
                        isDaoGuide || parcelId || sculptureId || item.actionType
                      );
                      const primaryLabel = isDaoGuide
                        ? 'DAO Guide'
                        : compactNotifActionLabel(
                            item.actionLabel,
                            sculptureId ? 'Art' : parcelId ? 'Land' : 'Open'
                          );
                      return (
                        <article
                          key={item.id}
                          className={`notif-history-card ${isUnread ? 'is-unread' : 'is-read'}`}
                          data-testid="notif-history-item"
                          data-read={isUnread ? 'false' : 'true'}
                        >
                          <div className="notif-history-card-icon" aria-hidden="true">
                            <XeroIcon emoji={badge.icon} size={15} alt="" />
                          </div>
                          <div className="notif-history-card-body">
                            <div className="notif-history-card-head">
                              <strong className="notif-history-card-title">
                                {isUnread && (
                                  <span
                                    className="notif-history-unread-dot"
                                    aria-label="Unread"
                                    title="Unread"
                                  />
                                )}
                                <span>{displayTitle || 'Notification'}</span>
                              </strong>
                              {ts.short && (
                                <time
                                  className="notif-history-card-time"
                                  dateTime={item.createdAt || undefined}
                                  title={ts.full || undefined}
                                >
                                  {ts.short}
                                </time>
                              )}
                            </div>
                            {displayMsg && (
                              <p className="notif-history-card-msg">{displayMsg}</p>
                            )}
                            <div className="notif-history-card-foot">
                              <span className="notif-history-tag">{badge.label}</span>
                              {item.meta?.landTitle && (
                                <span className="notif-history-land-pill" title={item.meta.landTitle}>
                                  {item.meta.landTitle}
                                </span>
                              )}
                              <div className="notif-history-card-actions">
                                {canOpenPrimary &&
                                  (isDaoGuide ? (
                                    <a
                                      href={
                                        parcelId
                                          ? `/dao?land=${encodeURIComponent(parcelId)}`
                                          : '/dao'
                                      }
                                      className="btn btn-xs notif-history-open-btn"
                                      onClick={() => closePopover()}
                                    >
                                      {primaryLabel}
                                    </a>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn btn-xs notif-history-open-btn"
                                      onClick={() => handleNotificationAction(item)}
                                    >
                                      {primaryLabel}
                                    </button>
                                  ))}
                                {shareLinks.primary &&
                                  renderNotifCopyLinkBtn(
                                    shareLinks.primary,
                                    `history:${item.id}`,
                                    'notif-history-copy-link-btn'
                                  )}
                                <button
                                  type="button"
                                  className="notif-history-delete-btn"
                                  data-testid="notif-history-delete-btn"
                                  aria-label="Delete notification from history"
                                  title="Delete"
                                  onClick={(e) => handleDelete(e, item.id)}
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))}
              {historyHasMore && (
                <div className="notif-history-more-wrap">
                  <button
                    type="button"
                    className="btn btn-xs btn-outline notif-history-more-btn"
                    data-testid="notif-history-load-more-btn"
                    disabled={historyLoadingMore}
                    onClick={() =>
                      loadNotificationHistory({
                        offset: historyNextOffset,
                        append: true,
                        query: historySearch,
                        filter: historyFilter
                      })
                    }
                  >
                    {historyLoadingMore ? (
                      <SprayCanPendingLoader size={13} label="Loading older…" />
                    ) : (
                      'Load older notifications'
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const popoverNode =
    open && canShowBell ? (
      <div
        ref={popoverRef}
        className={`notif-popover glass-card ${isMobile ? 'notif-popover-mobile' : ''} ${
          usePortal ? 'notif-popover-portal' : ''
        } ${historyOpen && activeTab === 'inbox' ? 'is-history-open' : ''} ${
          notifWinMinimized ? 'is-desktop-win-minimized' : ''
        } ${notifWinExpanded ? 'is-desktop-win-expanded' : ''}`.trim()}
        style={usePortal && anchorStyle && !notifWinExpanded ? anchorStyle : undefined}
        role="dialog"
        aria-label="Notifications"
        data-testid="notif-popover"
        data-window-minimized={notifWinMinimized ? 'true' : 'false'}
        data-window-expanded={notifWinExpanded ? 'true' : 'false'}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div
          className="notif-header"
          onDoubleClick={(e) => {
            if (!isDesktopDockable || isInteractiveHeaderTarget(e.target)) return;
            e.stopPropagation();
            clearTextSelectionSafely();
            desktopWinMgr?.toggleExpand?.(NOTIFICATIONS_WINDOW_ID, false);
          }}
        >
          <div className="notif-header-title">
            {isDesktopDockable && (
              <DesktopWindowControls
                compact
                viewLabel="Notifications"
                minimizeTestId="desktop-win-minimize-notifications"
                expandTestId="desktop-win-expand-notifications"
                isExpandedOverride={notifWinExpanded}
                onMinimizeOverride={() => desktopWinMgr?.minimize?.(NOTIFICATIONS_WINDOW_ID)}
                onToggleExpandOverride={() =>
                  desktopWinMgr?.toggleExpand?.(NOTIFICATIONS_WINDOW_ID, false)
                }
              />
            )}
            <span
              className="notif-header-bell"
              data-testid="notif-header-bell"
              aria-label="Notifications"
              title="Notifications"
            >
              <XeroIcon emoji="🔔" size={18} alt="Notifications" />
            </span>
            {badgeCount > 0 && (() => {
              const countKind =
                unseenLiveChatCount > 0 &&
                unreadRegularCount === 0 &&
                livePendingList.length === 0 &&
                livePendingGovProposals.length === 0
                  ? 'live'
                  : unreadRegularCount > 0
                  ? 'new'
                  : 'pending';
              const countDesc = `${badgeCount} ${countKind}`;
              return (
                <span
                  className="notif-pill-unread"
                  data-testid="notif-header-count-pill"
                  aria-label={countDesc}
                  title={countDesc}
                >
                  {(livePendingList.length > 0 || Boolean(approvalBusyId) || approveAllState.running) && (
                    <SprayCanPendingLoader size={15} testId="notif-pending-spray-loader" />
                  )}
                  <span>{badgeCount}</span>
                </span>
              );
            })()}
          </div>
          <div className="notif-header-actions">
            <div className="notif-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'inbox'}
                data-testid="notif-tab-inbox"
                className={`notif-tab ${activeTab === 'inbox' ? 'active' : ''}`}
                title="Inbox"
                onClick={() => {
                  setHistoryOpen(false);
                  setActiveTab('inbox');
                }}
              >
                <XeroIcon emoji="📥" size={14} /> <span>Inbox</span>
              </button>
              {user && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'settings'}
                  data-testid="notif-tab-settings"
                  className={`notif-tab notif-tab-icon-only ${activeTab === 'settings' ? 'active' : ''}`}
                  aria-label="Settings"
                  title="Settings"
                  onClick={() => {
                    setHistoryOpen(false);
                    setActiveTab('settings');
                  }}
                >
                  <XeroIcon emoji="⚙️" size={16} alt="Settings" />
                </button>
              )}
            </div>
            <button
              type="button"
              className="notif-close-btn is-red-close-btn"
              aria-label="Close notifications"
              title="Close"
              onClick={closePopover}
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>

        {hasSlowdown && slowdownExplanation && (
          <div
            className="notif-slowdown-banner"
            data-testid="notif-slowdown-banner"
            role="status"
            aria-live="polite"
          >
            <div className="notif-slowdown-row">
              <span className="notif-slowdown-copy">
                <XeroIcon emoji="⏳" size={15} />
                <span>Slow down — please wait {globalCooldown.formatted}</span>
              </span>
              <InfoTip title={slowdownExplanation.title} mode="inline">
                <div className="notif-slowdown-info-body" data-testid="notif-slowdown-info-body">
                  <div>{slowdownExplanation.summary}</div>
                  <div>{slowdownExplanation.tip}</div>
                </div>
              </InfoTip>
            </div>
          </div>
        )}

        {activeTab === 'inbox' && historyOpen ? (
          renderHistoryView()
        ) : activeTab === 'inbox' ? (
          <>
          <div
            ref={inboxBodyRef}
            className="notif-inbox-body"
            onTouchStart={(e) => handleInboxHistoryTouchStart(e, { fromHandle: false })}
            onTouchMove={handleInboxHistoryTouchMove}
            onTouchEnd={handleInboxHistoryTouchEnd}
            onTouchCancel={() => {
              historySwipeRef.current = null;
              setHistoryPullPx(0);
            }}
          >
            <div className="notif-inbox-toolbar">
              <span className="notif-toolbar-meta">
                {loading ? (
                  <SprayCanPendingLoader size={14} label="Refreshing…" testId="notif-inbox-refresh-spray-loader" />
                ) : activeAlertCount > 0 ? (
                  `${activeAlertCount} alert${activeAlertCount === 1 ? '' : 's'}`
                ) : (
                  'No unread alerts'
                )}
              </span>
              <div className="notif-toolbar-btns">
                {hasMultiplePendingApprovals && !approveAllConfirmOpen && !approveAllState.running && (
                  <button
                    type="button"
                    className="btn btn-xs btn-primary notif-approve-all-btn"
                    data-testid="notif-approve-all-btn"
                    disabled={Boolean(approvalBusyId)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setApproveAllConfirmOpen(true);
                    }}
                  >
                    ✅ Approve All ({actionablePendingApprovals.length})
                  </button>
                )}
                {user &&
                  !preferences.browser_push_enabled &&
                  !showBrowserPushOptInCard &&
                  respondedCount >= BROWSER_PUSH_PROMPT_MIN_RESPONSES &&
                  (browserPerm !== 'unsupported' || iosPushCtx.needsHomeScreenInstall) && (
                  <button
                    type="button"
                    className="notif-link-btn"
                    onClick={() => {
                      setActiveTab('settings');
                      if (iosPushCtx.needsHomeScreenInstall) setIosGuideOpen(true);
                    }}
                  >
                    🔔 Enable Browser Alerts
                  </button>
                )}
                {hasClearableInboxAlerts && (
                  <button
                    type="button"
                    className="notif-link-btn notif-clear-btn"
                    data-testid="notif-clear-all-btn"
                    title="Clear all notifications"
                    disabled={clearingAll}
                    onClick={handleClearAllInbox}
                  >
                    {clearingAll ? (
                      <SprayCanPendingLoader size={13} label="Clearing…" testId="notif-clear-all-spray-loader" />
                    ) : (
                      '🗑️ Clear'
                    )}
                  </button>
                )}
              </div>
            </div>

            {showBrowserPushOptInCard && (
              <div
                className="notif-browser-optin-card"
                data-testid="notif-browser-optin-card"
                role="region"
                aria-label="Enable browser notifications"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="notif-browser-optin-head">
                  <span className="notif-browser-optin-icon" aria-hidden="true">
                    {iosPushCtx.needsHomeScreenInstall ? '📲' : '🔔'}
                  </span>
                  <div className="notif-browser-optin-copy">
                    <strong>
                      {iosPushCtx.needsHomeScreenInstall
                        ? `Get bell notifications on your ${iosPushCtx.deviceLabel}?`
                        : 'Get bell notifications in your browser?'}
                    </strong>
                    <span>
                      {iosPushCtx.needsHomeScreenInstall
                        ? `You’ve responded to your first ${BROWSER_PUSH_PROMPT_MIN_RESPONSES} notifications. Add SPRAY.LAND to your Home Screen so Apple can forward bell alerts straight to your lock screen.`
                        : `You’ve responded to your first ${BROWSER_PUSH_PROMPT_MIN_RESPONSES} notifications. Turn on browser notifications to forward bell alerts right to this device — even when SPRAY.LAND is closed.`}
                    </span>
                  </div>
                </div>
                <div className="notif-browser-optin-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    data-testid="notif-browser-optin-accept"
                    disabled={savingPrefKey === 'browser_push_enabled'}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleEnableBrowserPush();
                    }}
                  >
                    {savingPrefKey === 'browser_push_enabled' ? (
                      <SprayCanPendingLoader size={14} label="Enabling…" testId="notif-push-optin-spray-loader" />
                    ) : iosPushCtx.needsHomeScreenInstall ? (
                      iosGuideOpen ? (
                        '📲 Hide Setup Steps'
                      ) : (
                        '📲 Show Add to Home Screen Steps'
                      )
                    ) : (
                      '🔔 Turn On Browser Notifications'
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    data-testid="notif-browser-optin-dismiss"
                    disabled={savingPrefKey === 'browser_push_enabled'}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDismissBrowserPushOptIn();
                    }}
                  >
                    Not now
                  </button>
                </div>
                {renderIosHomeScreenGuide()}
              </div>
            )}

            {showEnableOnThisDeviceCard && (
              <div
                className="notif-browser-optin-card is-device-sync"
                data-testid="notif-browser-device-sync-card"
                role="region"
                aria-label="Enable browser notifications on this device"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="notif-browser-optin-head">
                  <span className="notif-browser-optin-icon" aria-hidden="true">
                    📲
                  </span>
                  <div className="notif-browser-optin-copy">
                    <strong>
                      {iosPushCtx.needsHomeScreenInstall
                        ? `Get bell alerts on this ${iosPushCtx.deviceLabel} too?`
                        : 'Enable browser alerts on this device too?'}
                    </strong>
                    <span>
                      {iosPushCtx.needsHomeScreenInstall
                        ? 'Browser notifications are on for your account. Add SPRAY.LAND to your Home Screen to receive them on this device.'
                        : 'Browser notifications are on for your account. Allow them here so bell alerts also forward to this browser.'}
                    </span>
                  </div>
                </div>
                <div className="notif-browser-optin-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    data-testid="notif-browser-device-sync-accept"
                    disabled={savingPrefKey === 'browser_push_enabled'}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleEnableBrowserPush();
                    }}
                  >
                    {savingPrefKey === 'browser_push_enabled' ? (
                      <SprayCanPendingLoader size={14} label="Enabling…" testId="notif-push-device-spray-loader" />
                    ) : iosPushCtx.needsHomeScreenInstall ? (
                      '📲 Show 3-Step Setup'
                    ) : (
                      '🔔 Enable on This Device'
                    )}
                  </button>
                </div>
                {renderIosHomeScreenGuide()}
              </div>
            )}

            {approveAllConfirmOpen && hasMultiplePendingApprovals && !approveAllState.running && (
              <div
                className="notif-approve-all-confirm"
                data-testid="notif-approve-all-confirm"
                role="alertdialog"
                aria-label="Confirm approve all pending notifications"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="notif-approve-all-confirm-copy">
                  <strong>Are you sure?</strong>
                  <span>
                    Approve and confirm all {actionablePendingApprovals.length} pending notifications?
                  </span>
                </div>
                <div className="notif-approve-all-confirm-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary notif-approve-all-confirm-btn"
                    data-testid="notif-approve-all-confirm-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleConfirmApproveAll();
                    }}
                  >
                    ✅ Yes, Approve All ({actionablePendingApprovals.length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs notif-approve-all-cancel-btn"
                    data-testid="notif-approve-all-cancel-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setApproveAllConfirmOpen(false);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {approveAllState.running && (
              <div
                className="notif-approve-all-progress"
                data-testid="notif-approve-all-progress"
                role="status"
                aria-live="polite"
              >
                <SprayCanPendingLoader size={24} testId="notif-approve-all-spray-loader" />
                <div className="notif-approve-all-progress-copy">
                  <strong>
                    Confirming {Math.min(approveAllState.completed + 1, approveAllState.total)} of{' '}
                    {approveAllState.total}…
                  </strong>
                  {approveAllState.currentTitle && <span>{approveAllState.currentTitle}</span>}
                </div>
              </div>
            )}

            {approvalNotice?.text && (
              <div
                className="settings-inline-saved notif-settings-saved-pill notif-approval-status-bar"
                data-testid="notif-approval-status"
                role="status"
                style={{ margin: '0 12px 8px' }}
              >
                <span className="notif-approval-status-text">✅ {approvalNotice.text}</span>
                {approvalNotice.isApproved &&
                  (approvalNotice.parcelId || approvalNotice.batchShareText) && (() => {
                    const isMultiBatch = Number(approvalNotice.batchShareCount || 0) > 1;
                    const copyPayload =
                      approvalNotice.batchShareText ||
                      (approvalNotice.parcelId
                        ? buildLandOgShareUrl({
                            parcelId: approvalNotice.parcelId,
                            customName: approvalNotice.landTitle || ''
                          })
                        : '');
                    const copyTitle =
                      approvalNotice.batchShareTitle ||
                      (approvalNotice.landTitle
                        ? `Copy link to "${approvalNotice.landTitle}"`
                        : 'Copy land link');
                    const copyToastMsg = isMultiBatch
                      ? `Copied ${approvalNotice.batchShareCount} links!`
                      : 'Copied link!';
                    const showGoBtn = Boolean(approvalNotice.parcelId);
                    const showJumpItemBtn = Boolean(
                      !isMultiBatch &&
                        approvalNotice.parcelId &&
                        approvalNotice.sculptureId &&
                        Number(approvalNotice.remainingPendingCount || 0) > 0
                    );
                    const showCopyBtn = Boolean(copyPayload);
                    const jumpToApprovedPayload = {
                      id: '',
                      isSyntheticPending: true,
                      parcelId: approvalNotice.parcelId,
                      sculptureId: approvalNotice.sculptureId || '',
                      focusApprovedItem: Boolean(approvalNotice.sculptureId),
                      actionType: 'open_land',
                      actionLabel: showJumpItemBtn ? 'Jump to item' : 'Land',
                      meta: {
                        parcelId: approvalNotice.parcelId,
                        parcelUrl: `?parcel=${encodeURIComponent(approvalNotice.parcelId)}`,
                        sculptureId: approvalNotice.sculptureId || '',
                        landTitle: approvalNotice.landTitle || '',
                        focusApprovedItem: Boolean(approvalNotice.sculptureId)
                      }
                    };
                    return (
                      <span
                        className={
                          showGoBtn || showJumpItemBtn || showCopyBtn
                            ? 'notif-action-pair'
                            : undefined
                        }
                        data-testid="notif-approved-land-action-pair"
                      >
                        {showJumpItemBtn && (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary notif-approved-jump-item-btn"
                            data-testid="notif-approved-jump-item-btn"
                            aria-label={
                              approvalNotice.title
                                ? `Jump to approved item: ${approvalNotice.title}`
                                : 'Jump to approved item'
                            }
                            title={
                              approvalNotice.landTitle
                                ? `Jump to item on ${approvalNotice.landTitle}`
                                : 'Jump to item'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              handleNotificationAction(jumpToApprovedPayload, {
                                actionType: 'open_land',
                                focusApprovedItem: true
                              });
                            }}
                          >
                            <XeroIcon emoji="🎯" size={13} alt="" /> Jump to item
                          </button>
                        )}
                        {showGoBtn && (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary notif-approved-go-land-btn notif-icon-only-btn"
                            data-testid="notif-approved-go-to-land-btn"
                            aria-label={
                              approvalNotice.landTitle
                                ? `Go to Land: ${approvalNotice.landTitle}`
                                : 'Go to Land'
                            }
                            title={
                              approvalNotice.landTitle
                                ? `Go to Land: ${approvalNotice.landTitle}`
                                : 'Go to Land'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              handleNotificationAction(jumpToApprovedPayload, {
                                actionType: 'open_land'
                              });
                            }}
                          >
                            <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                          </button>
                        )}
                        {showCopyBtn &&
                          renderNotifCopyLinkBtn(
                            {
                              kind: isMultiBatch ? 'batch' : 'land',
                              url: copyPayload,
                              count: approvalNotice.batchShareCount || 1,
                              label: approvalNotice.landTitle || 'approved items',
                              title: copyTitle,
                              toastMessage: copyToastMsg
                            },
                            `approved-notice:${approvalNotice.parcelId || 'batch'}:${
                              approvalNotice.batchShareCount || 1
                            }`,
                            'notif-approved-copy-link-btn'
                          )}
                      </span>
                    );
                  })()}
              </div>
            )}

            {displayNotifications.length === 0 ? (
              <div className="notif-empty">
                <div className="notif-empty-icon">✨</div>
                <strong>You’re all caught up!</strong>
                <p>
                  You’ll see alerts with direct links here whenever new art is minted on a land you
                  own or contributed to, or when mint slots change.
                </p>
              </div>
            ) : (
              renderNotificationList(displayNotifications)
            )}
          </div>
          {user && (
            <button
              type="button"
              className={`notif-history-dock-trigger ${
                historyPullPx >= Math.round(HISTORY_SWIPE_UP_MIN_PX * 0.65) ? 'is-pull-ready' : ''
              }`.trim()}
              style={
                historyPullPx > 0
                  ? { transform: `translateY(${-Math.min(14, Math.round(historyPullPx * 0.35))}px)` }
                  : undefined
              }
              data-testid="notif-history-trigger"
              aria-label="Open notification history — click or swipe up"
              onClick={openNotificationHistory}
              onTouchStart={(e) => handleInboxHistoryTouchStart(e, { fromHandle: true })}
              onTouchMove={handleInboxHistoryTouchMove}
              onTouchEnd={handleInboxHistoryTouchEnd}
              onTouchCancel={() => {
                historySwipeRef.current = null;
                setHistoryPullPx(0);
              }}
            >
              <span className="notif-history-dock-pill" aria-hidden="true" />
              <span className="notif-history-dock-row">
                <span className="notif-history-dock-label">
                  <XeroIcon emoji="🕘" size={14} alt="" />
                  <span>Notification History</span>
                  {serverHistoryCount > 0 && (
                    <span className="notif-history-dock-badge" data-testid="notif-history-dock-count">
                      {serverHistoryCount > 99 ? '99+' : serverHistoryCount}
                    </span>
                  )}
                </span>
                <span className="notif-history-dock-hint">
                  {historyPullPx >= Math.round(HISTORY_SWIPE_UP_MIN_PX * 0.65)
                    ? 'Release to open ↑'
                    : 'Swipe up ↑'}
                </span>
              </span>
            </button>
          )}
          </>
        ) : (
          <div className="notif-settings-body">
            {settingsSavedNotice && (
              <div
                className="settings-inline-saved notif-settings-saved-pill"
                data-testid="notif-settings-saved"
                role="status"
              >
                ✅ {settingsSavedNotice}
              </div>
            )}
            <div className="notif-push-card">
              <div className="notif-push-info">
                <strong>🔔 Browser Notifications</strong>
                <span>
                  {iosPushCtx.needsHomeScreenInstall
                    ? `On ${iosPushCtx.deviceLabel}, add SPRAY.LAND to your Home Screen first so Apple enables push alerts.`
                    : browserPerm === 'unsupported'
                    ? 'Not supported in this browser.'
                    : browserPerm === 'denied'
                    ? 'Blocked in browser permissions — enable in site settings.'
                    : preferences.browser_push_enabled && browserPerm === 'granted'
                    ? pushRoutingMode === 'webpush'
                      ? 'Active — bell notifications forward straight to this device even when the tab is closed.'
                      : 'Active — bell notifications forward to your browser in real time.'
                    : 'Forward bell notifications straight to your browser (even when the tab is closed).'}
                </span>
              </div>
              <button
                type="button"
                className={`btn btn-xs notif-push-toggle-btn ${
                  preferences.browser_push_enabled && browserPerm === 'granted' ? 'btn-primary' : ''
                }`}
                disabled={
                  savingPrefKey === 'browser_push_enabled' ||
                  (browserPerm === 'unsupported' && !iosPushCtx.needsHomeScreenInstall)
                }
                onClick={handleToggleBrowserPush}
              >
                {iosPushCtx.needsHomeScreenInstall
                  ? iosGuideOpen
                    ? 'Hide'
                    : 'Setup'
                  : preferences.browser_push_enabled && browserPerm === 'granted'
                  ? 'On ✓'
                  : 'On'}
              </button>
            </div>
            {renderIosHomeScreenGuide()}
            {pushFeedback && <div className="notif-push-feedback">{pushFeedback}</div>}

            <div className="notif-pref-list">
              {CATEGORY_META.map((cat) => {
                const enabled = Boolean(preferences[cat.key]);
                return (
                  <label key={cat.key} className="notif-pref-row">
                    <div className="notif-pref-copy">
                      <strong>
                        {cat.icon} {cat.label}
                      </strong>
                      <span>{cat.hint}</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={enabled}
                      disabled={savingPrefKey === cat.key}
                      onChange={() => handleTogglePref(cat.key)}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
    ) : null;

  useEffect(() => {
    if (typeof onWindowStateChangeRef.current !== 'function') return;
    onWindowStateChangeRef.current({
      open: Boolean(open && canShowBell),
      badgeCount: Number(badgeCount || 0),
      close: closePopover
    });
  }, [open, canShowBell, badgeCount, closePopover]);

  const notifPortalRoot = getOverlayPortalRoot();
  const portalElement =
    usePortal && open && canShowBell && notifPortalRoot
      ? createPortal(
          <>
            <div
              className={`notif-portal-backdrop ${
                notifWinMinimized ? 'is-desktop-win-minimized' : ''
              } ${notifWinExpanded ? 'is-desktop-win-expanded' : ''}`.trim()}
              data-testid="notif-portal-backdrop"
              onClick={(e) => {
                e.stopPropagation();
                closePopover();
              }}
              onPointerDown={(e) => e.stopPropagation()}
            />
            {popoverNode}
          </>,
          notifPortalRoot
        )
      : null;

  const contextValue = useMemo(
    () => ({
      available: true,
      user,
      canShowBell,
      variant,
      open,
      activeTab,
      badgeCount,
      hasSlowdown,
      unreadCount: unreadRegularCount,
      pendingCount: livePendingList.length,
      pendingGovCount: livePendingGovProposals.length,
      liveLandChatCount: activeLiveLandChatNotifs.length,
      historyCount: 0,
      mintStatus,
      openNotifications,
      closeNotifications: closePopover,
      toggleNotifications,
      refreshNotifications: () => loadNotifications({ silent: false })
    }),
    [
      user,
      canShowBell,
      variant,
      open,
      activeTab,
      badgeCount,
      hasSlowdown,
      unreadRegularCount,
      livePendingList.length,
      livePendingGovProposals.length,
      activeLiveLandChatNotifs.length,
      mintStatus,
      openNotifications,
      closePopover,
      toggleNotifications,
      loadNotifications
    ]
  );

  const daoWizardModalNode = (
    <DaoConversionWizardModal
      open={Boolean(daoWizardTarget?.parcelId)}
      parcelId={daoWizardTarget?.parcelId || ''}
      landTitleHint={daoWizardTarget?.landTitle || ''}
      notificationId={daoWizardTarget?.notificationId || ''}
      initialThreshold={daoWizardTarget?.threshold || 0}
      onClose={() => setDaoWizardTarget(null)}
      onDismissed={() => {
        if (daoWizardTarget?.parcelId) {
          removeDaoEligibilityNotifLocally(
            daoWizardTarget.parcelId,
            daoWizardTarget.notificationId
          );
        }
      }}
      onActivated={() => {
        if (daoWizardTarget?.parcelId) {
          removeDaoEligibilityNotifLocally(
            daoWizardTarget.parcelId,
            daoWizardTarget.notificationId
          );
        }
        loadNotifications({ silent: true });
      }}
      onOpenGovernance={(pid) => {
        if (onAction) {
          onAction({ actionType: 'open_governance_land', parcelId: pid });
        }
      }}
    />
  );

  return {
    containerRef,
    contextValue,
    canShowBell,
    badgeCount,
    hasSlowdown,
    open,
    toggleNotifications,
    popoverNode,
    portalElement,
    daoWizardModalNode
  };
}

export function NotificationProvider({
  user = null,
  variant = 'desktop',
  refreshSignal = 0,
  pendingApprovals = null,
  pendingApprovalsLoaded = true,
  pendingGovernanceProposals = null,
  pendingGovernanceProposalsLoaded = true,
  liveLandChats = null,
  hudVisibleParcelIds = null,
  onStarNearbyLand = null,
  onRequestPendingRefresh = null,
  onApprovalResolved = null,
  onSnapshotOptInResolved = null,
  onAction = null,
  onOpenSettingsExternal = null,
  onWindowStateChange = null,
  children
}) {
  const engine = useNotificationEngine({
    user,
    variant,
    refreshSignal,
    pendingApprovals,
    pendingApprovalsLoaded,
    pendingGovernanceProposals,
    pendingGovernanceProposalsLoaded,
    liveLandChats,
    hudVisibleParcelIds,
    onStarNearbyLand,
    onRequestPendingRefresh,
    onApprovalResolved,
    onSnapshotOptInResolved,
    onAction,
    onOpenSettingsExternal,
    onWindowStateChange,
    usePortal: true
  });

  return (
    <NotificationContext.Provider value={engine.contextValue}>
      {children}
      {engine.portalElement}
      {engine.daoWizardModalNode}
    </NotificationContext.Provider>
  );
}

export function GlobalNotificationBell({
  compact = false,
  variantOverride = '',
  className = '',
  testId = ''
}) {
  const ctx = useContext(NotificationContext);
  if (!ctx?.available || (!ctx.user && !ctx.canShowBell)) return null;
  const isMobile = (variantOverride || ctx.variant) === 'mobile';
  const badgeCount = ctx.badgeCount || 0;
  return (
    <button
      type="button"
      data-notif-trigger="1"
      data-testid={testId || undefined}
      className={`notif-bell-btn ${
        compact
          ? 'notif-bell-compact'
          : isMobile
          ? 'hud-pill notif-bell-mobile'
          : 'btn-ghost'
      } ${badgeCount > 0 ? 'has-unread' : ''} ${ctx.hasSlowdown ? 'has-slowdown' : ''} ${ctx.open ? 'is-open' : ''} ${className}`.trim()}
      aria-label={`Notifications${badgeCount > 0 ? ` (${badgeCount} unread)` : ''}`}
      aria-expanded={ctx.open}
      aria-haspopup="dialog"
      title="Notifications & alert settings"
      onClick={(e) => {
        e.stopPropagation();
        ctx.toggleNotifications('', e.currentTarget);
      }}
    >
      <span aria-hidden="true">🔔</span>
      {badgeCount > 0 && (
        <span className="notif-count-badge" data-testid="notif-unread-badge">
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}
    </button>
  );
}

function StandaloneNotificationCenter(props) {
  const { variant = 'desktop' } = props;
  const isMobile = variant === 'mobile';
  const engine = useNotificationEngine({
    ...props,
    usePortal: false
  });

  if (!engine.canShowBell) return null;

  return (
    <div
      ref={engine.containerRef}
      className={`notif-center ${isMobile ? 'notif-center-mobile' : 'notif-center-desktop'}`}
    >
      <button
        type="button"
        data-notif-trigger="1"
        className={`notif-bell-btn ${isMobile ? 'hud-pill notif-bell-mobile' : 'btn-ghost'} ${
          engine.badgeCount > 0 ? 'has-unread' : ''
        } ${engine.hasSlowdown ? 'has-slowdown' : ''} ${engine.open ? 'is-open' : ''}`}
        aria-label={`Notifications${engine.badgeCount > 0 ? ` (${engine.badgeCount} unread)` : ''}`}
        aria-expanded={engine.open}
        aria-haspopup="dialog"
        title="Notifications & alert settings"
        onClick={(e) => engine.toggleNotifications('', e.currentTarget)}
      >
        <span aria-hidden="true">🔔</span>
        {engine.badgeCount > 0 && (
          <span className="notif-count-badge" data-testid="notif-unread-badge">
            {engine.badgeCount > 99 ? '99+' : engine.badgeCount}
          </span>
        )}
      </button>
      {engine.popoverNode}
      {engine.daoWizardModalNode}
    </div>
  );
}

export default function NotificationCenter(props) {
  const ctx = useContext(NotificationContext);
  if (ctx?.available) {
    if (!ctx.user && !ctx.canShowBell) return null;
    const isMobile = (props.variant || ctx.variant) === 'mobile';
    return (
      <div className={`notif-center ${isMobile ? 'notif-center-mobile' : 'notif-center-desktop'}`}>
        <GlobalNotificationBell variantOverride={props.variant} />
      </div>
    );
  }
  return <StandaloneNotificationCenter {...props} />;
}
