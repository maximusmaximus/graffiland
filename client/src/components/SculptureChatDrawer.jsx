import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatLandChatAccessModeLabel,
  normalizeLandChatName,
  resolveLandChatDisplayName
} from '../../../shared/chatPolicy.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  resolveAuthorHandleForStorage,
  resolveSafeUserAvatar
} from '../../../shared/userDisplay.mjs';
import { api } from '../utils/api.js';
import { getActionCooldown, useActionCooldown } from '../utils/abusePow.js';
import { exitDomFullscreenSafely } from '../utils/cameraRecovery.js';
import {
  buildChatProfileHref,
  buildChatTimelineItems,
  formatChatFullDateTime,
  resolveChatProfileHandle,
  tokenizeChatMessageText
} from '../utils/chatMessageHelpers.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { dispatchErrorResolveAction, resolveErrorNextAction } from '../utils/errorResolution.js';
import { formatDistanceMeters } from '../utils/landMapHelpers.js';
import { useMeasurementUnits } from '../utils/measurementUnits.js';
import { useVisualViewportLayout } from '../hooks/useVisualViewportLayout.js';
import {
  computeFallbackKeyboardInset,
  isCoarseTouchMobileViewport
} from '../utils/visualViewportMetrics.js';
import { scrollFieldInsideContainer } from '../utils/virtualKeyboardOverlay.js';
import {
  CHAT_BACKUP_MIN_PIN_LEN,
  computeRoomPossessionProof,
  decryptChatKeyBackup,
  decryptChatMessage,
  decryptPinnedIpfsBatch,
  encryptChatKeyBackup,
  encryptChatMessage,
  encryptPinnedIpfsBatch,
  exportLocalChatVaultPayload,
  generateRoomKeyB64,
  getOrCreateDeviceIdentity,
  importLocalChatVaultPayload,
  listAllLocalRoomKeysForUserAsync,
  loadLocalRoomKeyAsync,
  removeLocalRoomKey,
  saveLocalRoomKey,
  signParcelPresenceProof,
  signSightProof,
  unwrapRoomKeyFromGrant,
  unwrapRoomKeyWithClue,
  wrapRoomKeyForRecipient,
  wrapRoomKeyWithClue
} from '../utils/chatCrypto.js';
import { derivePasskeyPrfKeyMaterial, isWebAuthnSupported } from '../utils/passkeyClient.js';
import { EmojiInput } from './EmojiField.jsx';
import { GlobalNotificationBell } from './NotificationCenter.jsx';
import UserHandleBadge from './UserHandleBadge.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

export const CHAT_BOARD_POLL_INTERVAL_MS = 28000;

export default function SculptureChatDrawer({
  sculpture,
  user,
  location,
  polTracker,
  cameraReady,
  initialSightProof,
  initialPinData,
  onOpenProfile = null,
  onRequestLogin,
  onClose
}) {
  const { unitSystem } = useMeasurementUnits();
  const [loading, setLoading] = useState(true);
  const [entered, setEntered] = useState(null);
  const [identity, setIdentity] = useState(null);
  const [roomKeyB64, setRoomKeyB64] = useState('');
  const [messages, setMessages] = useState([]);
  const [unreadablePriorCount, setUnreadablePriorCount] = useState(0);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [oldestCursor, setOldestCursor] = useState(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingGrants, setPendingGrants] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');

  // Zero-knowledge cross-device chat key backup state
  const [keyBackupState, setKeyBackupState] = useState({
    loaded: false,
    hasBackup: false,
    backup: null,
    passkeyCredentialIds: []
  });
  const [backupMode, setBackupMode] = useState(''); // '' | 'setup-pin' | 'restore-pin'
  const [backupPinInput, setBackupPinInput] = useState('');
  const [backupPinConfirm, setBackupPinConfirm] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [backupStatusMsg, setBackupStatusMsg] = useState('');

  const [pinMeta, setPinMeta] = useState(initialPinData?.meta || sculpture.pinSummary || null);
  const [pinnedItems, setPinnedItems] = useState(initialPinData?.pins || []);
  const [pinUnlockStatus, setPinUnlockStatus] = useState(
    initialPinData?.unlocked ? 'unlocked' : initialPinData?.error ? 'locked' : 'idle'
  );
  const [pinUnlockError, setPinUnlockError] = useState(initialPinData?.error || '');
  const [pinInput, setPinInput] = useState('');
  const [editingPinId, setEditingPinId] = useState('');
  const [editingPinText, setEditingPinText] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  const [clueInput, setClueInput] = useState('');
  const [clueBusy, setClueBusy] = useState(false);
  const [clueError, setClueError] = useState('');

  const [msgInput, setMsgInput] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState(null);
  const [copiedMsgId, setCopiedMsgId] = useState('');
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  const [clueEditOpen, setClueEditOpen] = useState(false);
  const [newCluePrompt, setNewCluePrompt] = useState('');
  const [newClueAnswer, setNewClueAnswer] = useState('');
  const [savingClue, setSavingClue] = useState(false);
  const [activeTab, setActiveTab] = useState('chat'); // 'chat' | 'pins' | 'access'
  const [isWebXrOverlay, setIsWebXrOverlay] = useState(() =>
    typeof document !== 'undefined' &&
    Boolean(document.documentElement?.classList?.contains('webxr-ar-active'))
  );
  const [fallbackKeyboardInset, setFallbackKeyboardInset] = useState(0);
  const viewport = useVisualViewportLayout(true, {
    preferVirtualKeyboardOverlay: isWebXrOverlay
  });

  const reqSentRef = useRef(false);
  const autoInitRef = useRef(false);
  const pinAttemptedRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const syncSeqRef = useRef(0);
  const latestAppliedSeqRef = useRef(0);
  const keyMapRef = useRef(new Map());
  const olderMessagesRef = useRef([]);
  const skipNextAutoScrollRef = useRef(false);
  const mountedRef = useRef(true);
  const lastUnlockedSeqRef = useRef(Number(initialPinData?.batchSeq || 0));
  const sightRef = useRef(initialSightProof);
  const locationRef = useRef(location);
  const cameraReadyRef = useRef(cameraReady);
  const polTrackerRef = useRef(polTracker);
  const pinUnlockStatusRef = useRef(pinUnlockStatus);
  const boardIdRef = useRef(sculpture.id);
  const backdropRef = useRef(null);
  const modalRef = useRef(null);
  const accessPanelRef = useRef(null);
  const focusScrollTimersRef = useRef(new Set());
  const fallbackInsetRef = useRef(0);
  const listEndRef = useRef(null);
  const feedRef = useRef(null);
  const composerInputRef = useRef(null);

  locationRef.current = location;
  cameraReadyRef.current = cameraReady;
  polTrackerRef.current = polTracker;
  pinUnlockStatusRef.current = pinUnlockStatus;
  fallbackInsetRef.current = fallbackKeyboardInset;
  if (initialSightProof && !sightRef.current) {
    sightRef.current = initialSightProof;
  }

  useEffect(() => {
    mountedRef.current = true;
    exitDomFullscreenSafely();
    if (typeof document !== 'undefined') {
      document.documentElement?.classList?.add('chat-modal-open');
      document.body?.classList?.add('chat-modal-open');
    }
    try {
      if (typeof window !== 'undefined' && (window.scrollX || window.scrollY)) {
        window.scrollTo?.(0, 0);
      }
    } catch {
      // ignore non-scrollable environments
    }

    let xrObserver = null;
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
      try {
        xrObserver = new MutationObserver(() => {
          setIsWebXrOverlay(Boolean(document.documentElement?.classList?.contains('webxr-ar-active')));
        });
        xrObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class']
        });
      } catch {
        xrObserver = null;
      }
    }

    const focusTimers = focusScrollTimersRef.current;
    return () => {
      mountedRef.current = false;
      xrObserver?.disconnect?.();
      for (const tid of focusTimers) clearTimeout(tid);
      focusTimers.clear();
      if (typeof document !== 'undefined') {
        document.documentElement?.classList?.remove('chat-modal-open');
        document.body?.classList?.remove('chat-modal-open');
      }
    };
  }, []);

  // Defense-in-depth safety lift for mobile browsers/WebViews (e.g. Android Chrome with
  // Bottom Address Bar + Samsung Keyboard) where ALL native resize signals report 0 shrink
  // while the user is actively focused/typing in a chat input.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (
      viewport.viewportShrunk ||
      viewport.vkInsetHeight >= 80 ||
      viewport.hasObservedNativeResize
    ) {
      setFallbackKeyboardInset(0);
      return undefined;
    }

    if (!viewport.inputFocused) {
      if (fallbackInsetRef.current <= 0) return undefined;
      // Hold briefly on blur so tapping Send/Emoji never shifts away mid-tap.
      const clearTimer = setTimeout(() => {
        if (mountedRef.current) setFallbackKeyboardInset(0);
      }, 160);
      return () => clearTimeout(clearTimer);
    }

    const settleTimer = setTimeout(() => {
      if (!mountedRef.current) return;
      const coarseMobile = isCoarseTouchMobileViewport(
        window,
        typeof navigator !== 'undefined' ? navigator : null
      );
      const baselineH = Math.max(viewport.baselineHeight || 0, viewport.height || 0);
      const bdRect = backdropRef.current?.getBoundingClientRect?.();
      const cssViewportShrunk = Boolean(
        bdRect && bdRect.height > 0 && baselineH > 0 && bdRect.height <= baselineH - 80
      );
      let cssEnvInsetPx = 0;
      if (
        fallbackInsetRef.current === 0 &&
        modalRef.current &&
        typeof window.getComputedStyle === 'function'
      ) {
        try {
          const pb = parseFloat(window.getComputedStyle(modalRef.current).paddingBottom || '0');
          if (Number.isFinite(pb) && pb > 0) cssEnvInsetPx = pb;
        } catch {
          cssEnvInsetPx = 0;
        }
      }
      const nextFallback = computeFallbackKeyboardInset({
        baselineHeight: baselineH,
        viewportWidth: viewport.width || window.innerWidth || 0,
        viewportHeight: viewport.height || window.innerHeight || 0,
        isCoarseTouch: coarseMobile,
        inputFocused: true,
        hasObservedNativeResize: viewport.hasObservedNativeResize,
        viewportShrunk: viewport.viewportShrunk,
        vkInsetHeight: viewport.vkInsetHeight,
        cssViewportShrunk,
        cssEnvInsetPx
      });
      setFallbackKeyboardInset(nextFallback);
    }, 420);

    return () => clearTimeout(settleTimer);
  }, [
    viewport.baselineHeight,
    viewport.hasObservedNativeResize,
    viewport.height,
    viewport.inputFocused,
    viewport.viewportShrunk,
    viewport.vkInsetHeight,
    viewport.width
  ]);

  const scrollFeedToBottom = useCallback((smooth = false) => {
    const feedEl = feedRef.current;
    if (feedEl) {
      if (smooth && typeof feedEl.scrollTo === 'function') {
        try {
          feedEl.scrollTo({ top: feedEl.scrollHeight, behavior: 'smooth' });
          return;
        } catch {
          // fallback below
        }
      }
      feedEl.scrollTop = feedEl.scrollHeight;
      return;
    }
    if (typeof listEndRef.current?.scrollIntoView === 'function') {
      listEndRef.current.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'end' });
    }
  }, []);

  const landChatRouteId = String(sculpture?.parcelId || '').trim() || sculpture.id;

  useEffect(() => {
    boardIdRef.current = landChatRouteId;
    sightRef.current = initialSightProof;
    reqSentRef.current = false;
    autoInitRef.current = false;
    pinAttemptedRef.current = false;
    latestAppliedSeqRef.current = 0;
    keyMapRef.current = new Map();
    olderMessagesRef.current = [];
    skipNextAutoScrollRef.current = false;
    setUnreadablePriorCount(0);
    setHasMoreOlder(false);
    setOldestCursor(null);
    setLoadingOlder(false);
  }, [initialSightProof, landChatRouteId, sculpture.id]);

  const activeBoardId = entered?.board?.sculptureId || entered?.boardId || landChatRouteId;
  const chatCooldown = useActionCooldown('chat_message');

  const refreshKeyBackupState = useCallback(async () => {
    if (!user?.id || typeof api.getChatKeyBackup !== 'function') return null;
    try {
      const res = await api.getChatKeyBackup();
      if (!mountedRef.current) return null;
      const next = {
        loaded: true,
        hasBackup: Boolean(res?.hasBackup && res?.backup),
        backup: res?.backup || null,
        passkeyCredentialIds: Array.isArray(res?.passkeyCredentialIds)
          ? res.passkeyCredentialIds
          : []
      };
      setKeyBackupState(next);
      return next;
    } catch {
      return null;
    }
  }, [user?.id]);

  useEffect(() => {
    refreshKeyBackupState();
  }, [refreshKeyBackupState]);

  const buildFreshSightProof = useCallback(
    async (idObj) => {
      const tracker = polTrackerRef.current;
      const snap = tracker?.getSnapshot ? tracker.getSnapshot() : {};
      const liveLoc = locationRef.current;
      const initSight = sightRef.current || {};
      const resolvedCamReady = Boolean(cameraReadyRef.current || initSight.cameraReady);
      const base = {
        ...initSight,
        selectionMethod: 'ar-camera-raycast',
        rayHit: true,
        inFrustum: true,
        cameraReady: resolvedCamReady,
        cameraFrames: Math.max(
          resolvedCamReady ? 2 : 0,
          Number(snap.cameraFrames || 0),
          Number(initSight.cameraFrames || 0)
        ),
        opticalFlowCorrelation:
          snap.opticalFlowCorrelation ?? initSight.opticalFlowCorrelation ?? 0.65,
        visualDHash: snap.visualDHash || initSight.visualDHash || '',
        lat: liveLoc?.lat ?? initSight.lat,
        lng: liveLoc?.lng ?? initSight.lng,
        altitude: liveLoc?.altitude ?? initSight.altitude ?? null,
        selectedAt: new Date().toISOString()
      };
      if (!idObj) return base;
      return signSightProof(idObj, {
        sculptureId: sculpture.id,
        parcelId: sculpture.parcelId,
        sightProof: base
      });
    },
    [sculpture.id, sculpture.parcelId]
  );

  const autoWrapPendingGrants = useCallback(
    async (activeKeyOrMap, activeIdentity, targetBoardId = null) => {
      const roomId = targetBoardId || boardIdRef.current || landChatRouteId;
      const hasAnyKey =
        activeKeyOrMap instanceof Map ? activeKeyOrMap.size > 0 : Boolean(activeKeyOrMap);
      if (!hasAnyKey || !activeIdentity || !roomId) return;
      try {
        const res = await api.listLandPendingGrants(landChatRouteId);
        const list = res.grants || [];
        setPendingGrants(list);
        for (const reqGrant of list) {
          if (reqGrant.sightDistanceM <= 75 && reqGrant.sightScore >= 45) {
            const grantBoardId = reqGrant.sculptureId || roomId;
            const grantKeyB64 =
              activeKeyOrMap instanceof Map
                ? activeKeyOrMap.get(`${grantBoardId}:${Number(reqGrant.keyEpoch || 1)}`) || ''
                : grantBoardId === roomId
                  ? activeKeyOrMap
                  : '';
            if (!grantKeyB64) continue;
            const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
              roomKeyB64: grantKeyB64,
              sculptureId: grantBoardId,
              keyEpoch: reqGrant.keyEpoch,
              recipientEcdhPubJwk: reqGrant.requesterEcdhPubJwk,
              recipientPubFp: reqGrant.requesterPubFp,
              grantorIdentity: activeIdentity
            });
            await api.submitLandChatGrant(landChatRouteId, {
              targetGrantId: reqGrant.id,
              wrappedKeyJson,
              grantorEcdhPubJwk: activeIdentity.ecdhPublicJwk,
              grantorSignPubJwk: activeIdentity.signPublicJwk,
              grantSig
            });
          }
        }
        if (list.length > 0) {
          const refreshed = await api.listLandPendingGrants(landChatRouteId);
          setPendingGrants(refreshed.grants || []);
        }
      } catch {
        // non-fatal background check
      }
    },
    [landChatRouteId]
  );

  const syncPinnedBatch = useCallback(
    async (res, idObj, freshSight) => {
      const nextMeta = res?.pinMeta || null;
      if (nextMeta) setPinMeta(nextMeta);
      const serverSeq = Number(nextMeta?.batchSeq || 0);

      if (sculpture.isParcelChat) {
        setPinnedItems([]);
        setPinUnlockStatus('no-pins');
        setPinUnlockError('');
        return;
      }

      if (res?.isLandHolder) {
        if (
          lastUnlockedSeqRef.current === serverSeq &&
          serverSeq > 0 &&
          pinUnlockStatusRef.current === 'unlocked'
        ) {
          return;
        }
        try {
          const sealRes = await api.getOwnerPinSeal(sculpture.id);
          if (sealRes.meta) setPinMeta(sealRes.meta);
          if (sealRes.encryptedBatch) {
            const dec = await decryptPinnedIpfsBatch({
              encryptedBatch: sealRes.encryptedBatch,
              parcelSealKeyB64: sealRes.parcelSealKeyB64,
              sculptureId: sculpture.id,
              parcelId: sculpture.parcelId,
              geohash: sculpture.geohash
            });
            setPinnedItems(dec.pins || []);
            lastUnlockedSeqRef.current = Number(dec.batchSeq || serverSeq);
          } else {
            setPinnedItems([]);
            lastUnlockedSeqRef.current = serverSeq;
          }
          setPinUnlockStatus('unlocked');
          setPinUnlockError('');
        } catch (err) {
          setPinUnlockError(err.message || 'Could not load pinned messages');
        }
        return;
      }

      if (!nextMeta?.hasPins) {
        setPinnedItems([]);
        setPinUnlockStatus('no-pins');
        setPinUnlockError('');
        return;
      }

      if (lastUnlockedSeqRef.current === serverSeq && pinUnlockStatusRef.current === 'unlocked') {
        return;
      }
      if (pinAttemptedRef.current && serverSeq <= lastUnlockedSeqRef.current) {
        return;
      }

      pinAttemptedRef.current = true;
      try {
        const ch = await api.issueParcelPinChallenge(sculpture.id, {
          deviceProfile: { isMobile: true }
        });
        const tracker = polTrackerRef.current;
        const snap = tracker?.getSnapshot ? tracker.getSnapshot() : {};
        const signed = await signParcelPresenceProof(idObj, {
          sculptureId: sculpture.id,
          parcelId: sculpture.parcelId,
          geohash: sculpture.geohash,
          challengeId: ch.challengeId,
          challengeNonce: ch.challengeNonce,
          sightProof: freshSight,
          polSnapshot: snap
        });
        const unlocked = await api.unlockPinnedIpfsBatch(sculpture.id, {
          ...signed,
          deviceProfile: { isMobile: true }
        });
        if (unlocked.meta) setPinMeta(unlocked.meta);
        if (unlocked.encryptedBatch && unlocked.parcelSealKeyB64) {
          const dec = await decryptPinnedIpfsBatch({
            encryptedBatch: unlocked.encryptedBatch,
            parcelSealKeyB64: unlocked.parcelSealKeyB64,
            sculptureId: sculpture.id,
            parcelId: sculpture.parcelId,
            geohash: sculpture.geohash
          });
          setPinnedItems(dec.pins || []);
          lastUnlockedSeqRef.current = Number(dec.batchSeq || serverSeq);
          setPinUnlockStatus('unlocked');
          setPinUnlockError('');
        } else {
          setPinnedItems([]);
          setPinUnlockStatus('no-pins');
        }
      } catch (err) {
        setPinUnlockStatus('locked');
        setPinUnlockError(
          err.message ||
            'Stand physically inside this land with live AR camera and GPS to unlock pinned messages.'
        );
      }
    },
    [sculpture.geohash, sculpture.id, sculpture.isParcelChat, sculpture.parcelId]
  );

  const syncBoard = useCallback(async ({ force = false } = {}) => {
    if (!user) {
      setLoading(false);
      return;
    }
    if (syncInFlightRef.current && !force) return;
    syncInFlightRef.current = true;
    const seq = ++syncSeqRef.current;
    try {
      const idObj = await getOrCreateDeviceIdentity(user.id);
      if (!mountedRef.current || seq < latestAppliedSeqRef.current) return;
      setIdentity(idObj);
      const freshSight = await buildFreshSightProof(idObj);
      let res = await api.enterLandChat(landChatRouteId, {
        requesterPubFp: idObj.pubFingerprint,
        sightProof: freshSight,
        deviceProfile: { isMobile: true }
      });

      // Automatically join/initialize the land's shared chatbox on selection so the selector is immediately part of it
      const resolvedInitId = res.board?.sculptureId || res.boardId || landChatRouteId;
      if (!res.initialized && !autoInitRef.current) {
        autoInitRef.current = true;
        try {
          const keyB64 = generateRoomKeyB64();
          const epoch = 1;
          const { roomKeyCommit } = await computeRoomPossessionProof(keyB64, resolvedInitId, epoch);
          const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
            roomKeyB64: keyB64,
            sculptureId: resolvedInitId,
            keyEpoch: epoch,
            recipientEcdhPubJwk: idObj.ecdhPublicJwk,
            recipientPubFp: idObj.pubFingerprint,
            grantorIdentity: idObj
          });
          const initRes = await api.initLandChat(landChatRouteId, {
            ownerEcdhPubJwk: idObj.ecdhPublicJwk,
            ownerSignPubJwk: idObj.signPublicJwk,
            ownerPubFp: idObj.pubFingerprint,
            selfGrantEnvelope: wrappedKeyJson,
            selfGrantSig: grantSig,
            roomKeyCommit,
            sightProof: freshSight,
            deviceProfile: { isMobile: true }
          });
          const confirmedBoardId = initRes?.boardId || initRes?.board?.sculptureId || resolvedInitId;
          const confirmedEpoch = Number(initRes?.board?.keyEpoch || epoch);
          const serverCommit = String(initRes?.board?.roomKeyCommit || '').toLowerCase();
          if (!serverCommit || serverCommit === roomKeyCommit.toLowerCase()) {
            saveLocalRoomKey(user.id, confirmedBoardId, confirmedEpoch, keyB64);
          }
          res = await api.enterLandChat(landChatRouteId, {
            requesterPubFp: idObj.pubFingerprint,
            sightProof: freshSight,
            deviceProfile: { isMobile: true }
          });
        } catch {
          // Another user may have initialized concurrently; re-enter cleanly
          res = await api.enterLandChat(landChatRouteId, {
            requesterPubFp: idObj.pubFingerprint,
            sightProof: freshSight,
            deviceProfile: { isMobile: true }
          });
        }
      }

      if (!mountedRef.current || seq < latestAppliedSeqRef.current) return;

      const canonicalBoardId = res.board?.sculptureId || res.boardId || landChatRouteId;
      boardIdRef.current = canonicalBoardId;
      setEntered(res);
      setErrorMsg('');

      if (res.hasKeyBackup) {
        refreshKeyBackupState();
      }

      await syncPinnedBatch(res, idObj, freshSight);

      if (!mountedRef.current || seq < latestAppliedSeqRef.current) return;

      if (!res.initialized || !res.board) {
        latestAppliedSeqRef.current = seq;
        keyMapRef.current = new Map();
        olderMessagesRef.current = [];
        setRoomKeyB64('');
        setMessages([]);
        setUnreadablePriorCount(0);
        setHasMoreOlder(false);
        setOldestCursor(null);
        return;
      }

      const epoch = Number(res.board.keyEpoch || 1);
      const relatedIds = new Set(
        [
          canonicalBoardId,
          landChatRouteId,
          sculpture.id,
          ...(Array.isArray(res.relatedBoardIds) ? res.relatedBoardIds : [])
        ].filter(Boolean)
      );
      const boardCommitMap = new Map();
      const boardsList = Array.isArray(res.boards) && res.boards.length > 0 ? res.boards : [res.board];
      for (const b of boardsList) {
        if (b?.sculptureId && b?.roomKeyCommit) {
          boardCommitMap.set(
            `${b.sculptureId}:${Number(b.keyEpoch || 1)}`,
            String(b.roomKeyCommit).toLowerCase()
          );
        }
      }

      const keyMap = new Map();
      const verifyKeyAgainstCommit = async (candidateKey, bId, ep) => {
        if (!candidateKey) return false;
        const expectedCommit = boardCommitMap.get(`${bId}:${Number(ep || 1)}`);
        if (!expectedCommit) return true;
        try {
          const { roomKeyCommit } = await computeRoomPossessionProof(candidateKey, bId, Number(ep || 1));
          return roomKeyCommit.toLowerCase() === expectedCommit;
        } catch {
          return false;
        }
      };

      // 1) Hydrate all cached keys for this Land from localStorage + IndexedDB, verifying commitments
      const localEntries = await listAllLocalRoomKeysForUserAsync(user.id);
      const directCurrentKey = await loadLocalRoomKeyAsync(user.id, canonicalBoardId, epoch);
      if (directCurrentKey) {
        localEntries.push({
          sculptureId: canonicalBoardId,
          keyEpoch: epoch,
          roomKeyB64: directCurrentKey
        });
      }
      for (const entry of localEntries) {
        if (!entry?.sculptureId || !entry?.roomKeyB64) continue;
        if (!relatedIds.has(entry.sculptureId)) continue;
        const mapKey = `${entry.sculptureId}:${Number(entry.keyEpoch || 1)}`;
        if (keyMap.has(mapKey)) continue;
        const valid = await verifyKeyAgainstCommit(entry.roomKeyB64, entry.sculptureId, entry.keyEpoch);
        if (valid) {
          keyMap.set(mapKey, entry.roomKeyB64);
        } else {
          // Discard mismatched/corrupted local key (e.g. from a concurrent init race) so grant unwrap runs cleanly
          removeLocalRoomKey(user.id, entry.sculptureId, entry.keyEpoch);
        }
      }

      // Only unwrap grants specifically addressed to THIS device's ECDH/ECDSA key fingerprint;
      // grants wrapped for a prior browser/device fingerprint can never verify or decrypt here.
      const myGrantMatchesDevice = Boolean(
        res.myGrant &&
          (!res.myGrant.requesterPubFp || res.myGrant.requesterPubFp === idObj.pubFingerprint)
      );
      const myDeviceGrant = myGrantMatchesDevice ? res.myGrant : null;

      // 2) Unwrap ALL granted envelopes across every legacy board & prior epoch on this Land
      const grantCandidates = [];
      const seenGrantKeys = new Set();
      for (const g of [
        ...(Array.isArray(res.myGrants) ? res.myGrants : []),
        ...(myDeviceGrant ? [myDeviceGrant] : [])
      ]) {
        if (!g || g.status !== 'granted' || !g.wrappedKeyJson) continue;
        if (g.requesterPubFp && g.requesterPubFp !== idObj.pubFingerprint) continue;
        const gKey = `${g.id || ''}:${g.sculptureId || canonicalBoardId}:${Number(g.keyEpoch || epoch)}`;
        if (seenGrantKeys.has(gKey)) continue;
        seenGrantKeys.add(gKey);
        grantCandidates.push(g);
      }

      for (const grant of grantCandidates) {
        const gBoardId = grant.sculptureId || canonicalBoardId;
        const gEpoch = Number(grant.keyEpoch || epoch);
        const mapKey = `${gBoardId}:${gEpoch}`;
        if (keyMap.has(mapKey)) continue;
        const candidateIds = Array.from(
          new Set([grant.sculptureId, canonicalBoardId, sculpture.id].filter(Boolean))
        );
        for (const candId of candidateIds) {
          try {
            const unwrapped = await unwrapRoomKeyFromGrant({
              wrappedKeyJson: grant.wrappedKeyJson,
              grantSig: grant.grantSig,
              grantorSignPubJwk: grant.grantorSignPubJwk,
              sculptureId: candId,
              keyEpoch: gEpoch,
              identity: idObj
            });
            const valid = await verifyKeyAgainstCommit(unwrapped, candId, gEpoch);
            if (!valid) continue;
            keyMap.set(`${candId}:${gEpoch}`, unwrapped);
            keyMap.set(mapKey, unwrapped);
            saveLocalRoomKey(user.id, candId, gEpoch, unwrapped);
            if (candId !== gBoardId) {
              saveLocalRoomKey(user.id, gBoardId, gEpoch, unwrapped);
            }
            break;
          } catch {
            // Try next candidate ID cleanly
          }
        }
      }

      const activeKey = keyMap.get(`${canonicalBoardId}:${epoch}`) || '';

      const chatAdminCoolingDown =
        getActionCooldown('chat_admin').active || getActionCooldown('global').active;

      // If locked and no pending/granted request exists for THIS device, submit an ECDH grant request automatically
      if (!activeKey && !myDeviceGrant && !reqSentRef.current && !chatAdminCoolingDown) {
        reqSentRef.current = true;
        await api
          .requestLandChatGrant(landChatRouteId, {
            requesterEcdhPubJwk: idObj.ecdhPublicJwk,
            requesterSignPubJwk: idObj.signPublicJwk,
            requesterPubFp: idObj.pubFingerprint,
            sightProof: freshSight,
            deviceProfile: { isMobile: true }
          })
          .catch(() => {});
      }

      const decList = [];
      let priorUnreadable = 0;
      for (const rawMsg of res.messages || []) {
        const msgBoardId = rawMsg.sculptureId || canonicalBoardId;
        const msgEpoch = Number(rawMsg.keyEpoch || epoch);
        const isCurrentBucket = msgBoardId === canonicalBoardId && msgEpoch === epoch;
        const msgKey =
          keyMap.get(`${msgBoardId}:${msgEpoch}`) || (isCurrentBucket ? activeKey : '');

        if (!msgKey) {
          if (activeKey) {
            priorUnreadable += 1;
          }
          continue;
        }

        try {
          const plain = await decryptChatMessage({
            msg: rawMsg,
            roomKeyB64: msgKey,
            sculptureId: msgBoardId
          });
          decList.push(plain);
        } catch {
          if (isCurrentBucket) {
            decList.push({
              id: rawMsg.id,
              senderSub: rawMsg.senderSub,
              senderPubFp: rawMsg.senderPubFp,
              authorName: 'Unverified / Previous Epoch',
              text: '[Encrypted message failed signature or key check]',
              verifiedSig: false,
              createdAt: rawMsg.createdAt
            });
          } else {
            priorUnreadable += 1;
          }
        }
      }

      if (!mountedRef.current || seq < latestAppliedSeqRef.current) return;
      latestAppliedSeqRef.current = seq;
      keyMapRef.current = keyMap;
      setRoomKeyB64(activeKey);

      // Preserve any older paginated messages already loaded by the user across background polls
      if (olderMessagesRef.current.length > 0) {
        const latestIds = new Set(decList.map((m) => m.id));
        const keptOlder = olderMessagesRef.current.filter((m) => !latestIds.has(m.id));
        setMessages([...keptOlder, ...decList]);
      } else {
        setMessages(decList);
        setHasMoreOlder(Boolean(res.hasMoreOlder));
        setOldestCursor(res.oldestCursor || null);
      }
      setUnreadablePriorCount(priorUnreadable);

      if ((activeKey || keyMap.size > 0) && res.pendingRequestsCount > 0 && !chatAdminCoolingDown) {
        await autoWrapPendingGrants(keyMap, idObj, canonicalBoardId);
      } else if (res.pendingRequestsCount === 0) {
        setPendingGrants([]);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err.message || 'Unable to verify AR camera presence for chat');
      }
    } finally {
      syncInFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [
    autoWrapPendingGrants,
    buildFreshSightProof,
    landChatRouteId,
    refreshKeyBackupState,
    sculpture.id,
    syncPinnedBatch,
    user
  ]);

  useEffect(() => {
    syncBoard();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncBoard();
    }, CHAT_BOARD_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [syncBoard]);

  useEffect(() => {
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }
    scrollFeedToBottom(true);
  }, [messages.length, scrollFeedToBottom]);

  const scheduleComposerScrollToBottom = useCallback(() => {
    scrollFeedToBottom(false);
    for (const delayMs of [160, 440]) {
      const id = setTimeout(() => {
        focusScrollTimersRef.current.delete(id);
        if (mountedRef.current) {
          scrollFeedToBottom(false);
        }
      }, delayMs);
      focusScrollTimersRef.current.add(id);
    }
  }, [scrollFeedToBottom]);

  // Keep latest messages & composer smoothly visible whenever the virtual keyboard opens or resizes
  useEffect(() => {
    if (activeTab !== 'chat') return;
    scrollFeedToBottom(false);
  }, [activeTab, fallbackKeyboardInset, scrollFeedToBottom, viewport.height, viewport.keyboardOpen, viewport.vkInsetHeight]);

  // Lock background document scrolling while full-screen chat is open and support Escape to close
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  async function handleInitializeBoard({ forceResetEpoch = false } = {}) {
    if (!user || !identity) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const roomId = activeBoardId;
      const epoch = forceResetEpoch ? Math.max(2, Number(entered?.board?.keyEpoch || 1) + 1) : 1;
      const keyB64 = generateRoomKeyB64();
      const { roomKeyCommit } = await computeRoomPossessionProof(keyB64, roomId, epoch);
      const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
        roomKeyB64: keyB64,
        sculptureId: roomId,
        keyEpoch: epoch,
        recipientEcdhPubJwk: identity.ecdhPublicJwk,
        recipientPubFp: identity.pubFingerprint,
        grantorIdentity: identity
      });
      const freshSight = await buildFreshSightProof(identity);
      const initRes = await api.initLandChat(landChatRouteId, {
        ownerEcdhPubJwk: identity.ecdhPublicJwk,
        ownerSignPubJwk: identity.signPublicJwk,
        ownerPubFp: identity.pubFingerprint,
        selfGrantEnvelope: wrappedKeyJson,
        selfGrantSig: grantSig,
        roomKeyCommit,
        forceResetEpoch,
        sightProof: freshSight,
        deviceProfile: { isMobile: true }
      });
      const confirmedBoardId = initRes?.boardId || initRes?.board?.sculptureId || roomId;
      const confirmedEpoch = Number(initRes?.board?.keyEpoch || epoch);
      const serverCommit = String(initRes?.board?.roomKeyCommit || '').toLowerCase();
      if (!serverCommit || serverCommit === roomKeyCommit.toLowerCase()) {
        saveLocalRoomKey(user.id, confirmedBoardId, confirmedEpoch, keyB64);
      }
      reqSentRef.current = false;
      await syncBoard({ force: true });
    } catch (err) {
      setErrorMsg(err.message || 'Could not initialize encrypted board');
      setLoading(false);
    }
  }

  async function handleUnlockClue(e) {
    e.preventDefault();
    if (!entered?.board?.clueWrappedJson || !identity) return;
    setClueBusy(true);
    setClueError('');
    try {
      const roomId = activeBoardId;
      const epoch = entered.board.keyEpoch;
      const unlocked = await unwrapRoomKeyWithClue({
        clueWrappedJson: entered.board.clueWrappedJson,
        sculptureId: roomId,
        keyEpoch: epoch,
        clueAnswer: clueInput
      });
      saveLocalRoomKey(user.id, roomId, epoch, unlocked);

      // Prove knowledge of K_room via blinded HMAC commitment so viewer joins peer group cleanly
      const { roomProofToken } = await computeRoomPossessionProof(unlocked, roomId, epoch);
      const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
        roomKeyB64: unlocked,
        sculptureId: roomId,
        keyEpoch: epoch,
        recipientEcdhPubJwk: identity.ecdhPublicJwk,
        recipientPubFp: identity.pubFingerprint,
        grantorIdentity: identity
      });
      const freshSight = await buildFreshSightProof(identity);
      await api.claimClueLandChatGrant(landChatRouteId, {
        roomProofToken,
        requesterEcdhPubJwk: identity.ecdhPublicJwk,
        requesterSignPubJwk: identity.signPublicJwk,
        requesterPubFp: identity.pubFingerprint,
        selfGrantEnvelope: wrappedKeyJson,
        selfGrantSig: grantSig,
        sightProof: freshSight,
        deviceProfile: { isMobile: true }
      });
      setClueInput('');
      await syncBoard({ force: true });
    } catch {
      setClueError(
        'Incorrect real-world clue answer. Inspect this location carefully or wait for an admitted peer.'
      );
    } finally {
      setClueBusy(false);
    }
  }

  async function handleSendMessage(e) {
    e.preventDefault();
    if (!roomKeyB64 || !identity || !msgInput.trim()) return;
    setSending(true);
    setErrorMsg('');
    try {
      const roomId = activeBoardId;
      const epoch = entered?.board?.keyEpoch || 1;
      const freshSight = await buildFreshSightProof(identity);
      const sentText = msgInput.trim();
      const sentReply = replyTarget;
      const authorLabel = resolveAuthorHandleForStorage(user, 'Artist');
      const payload = await encryptChatMessage({
        roomKeyB64,
        sculptureId: roomId,
        keyEpoch: epoch,
        senderSub: user.id,
        identity,
        text: sentText,
        authorName: authorLabel,
        authorUsername: user?.username || '',
        replyTo: sentReply,
        sightDistM: entered?.sight?.distanceMeters ?? null,
        altM: location?.altitude != null ? Math.round(location.altitude) : null
      });
      const postRes = await api.postLandChatMessage(landChatRouteId, {
        ...payload,
        sightProof: freshSight,
        deviceProfile: { isMobile: true }
      });
      const optimisticMsg = {
        id: postRes?.message?.id || payload.id,
        senderSub: user.id,
        senderUsername: user?.username || '',
        senderAvatar: user?.avatarImage || '',
        senderPubFp: identity.pubFingerprint,
        createdAt: postRes?.message?.createdAt || new Date().toISOString(),
        sentAt: postRes?.message?.createdAt || new Date().toISOString(),
        verifiedSig: true,
        text: sentText,
        authorName: authorLabel,
        replyTo: sentReply,
        sightDistM: entered?.sight?.distanceMeters ?? null,
        altM: location?.altitude != null ? Math.round(location.altitude) : null
      };
      setMessages((prev) =>
        prev.some((m) => m.id === optimisticMsg.id) ? prev : [...prev, optimisticMsg]
      );
      setMsgInput('');
      setReplyTarget(null);
      await syncBoard({ force: true });

      // Framework PR2: Check if a slash command in Land Chat unlocks/fires a chat_command Trigger
      const parcelForCmd = String(sculpture?.parcelId || '').trim();
      if (sentText.startsWith('/') && parcelForCmd && typeof api.listTriggers === 'function') {
        try {
          const cmdToken = sentText.split(/\s+/)[0].toLowerCase();
          const trgRes = await api.listTriggers(parcelForCmd, {
            unlockSecret: cmdToken
          });
          const matched = (trgRes?.triggers || []).find(
            (t) =>
              (t.triggerType === 'chat_command' &&
                String(t.chatCommand || '').toLowerCase() === cmdToken) ||
              (t.isHidden && t.unlocked)
          );
          if (matched && typeof api.fireTrigger === 'function') {
            const fired = await api.fireTrigger(matched.id, {
              chatCommand: cmdToken,
              unlockSecret: cmdToken,
              ...(location?.lat != null && location?.lng != null
                ? { lat: location.lat, lng: location.lng }
                : {})
            });
            const linksCount = fired?.outcome?.revealedLinks?.length || 0;
            notifySettingsSaved(
              linksCount > 0
                ? `⚡ Trigger "${matched.name}" unlocked ${linksCount} hidden Link${linksCount === 1 ? '' : 's'}!`
                : `⚡ Trigger "${matched.name}" fired!`
            );
          }
        } catch {
          // Non-fatal: normal chat message already delivered
        }
      }
    } catch (err) {
      setErrorMsg(err.message || 'Failed to send encrypted message');
    } finally {
      setSending(false);
    }
  }

  async function handleSaveClue(e) {
    e.preventDefault();
    if (!roomKeyB64 || !entered?.board) return;
    setSavingClue(true);
    setErrorMsg('');
    try {
      const roomId = activeBoardId;
      const epoch = entered.board.keyEpoch;
      let clueWrappedJson = '';
      if (newCluePrompt.trim()) {
        clueWrappedJson = await wrapRoomKeyWithClue({
          roomKeyB64,
          sculptureId: roomId,
          keyEpoch: epoch,
          clueAnswer: newClueAnswer
        });
      }
      await api.updateLandChatClue(landChatRouteId, {
        cluePrompt: newCluePrompt.trim(),
        clueWrappedJson,
        deviceProfile: { isMobile: true }
      });
      setClueEditOpen(false);
      setNewClueAnswer('');
      await syncBoard({ force: true });
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update on-site clue');
    } finally {
      setSavingClue(false);
    }
  }

  async function handleLoadOlderMessages() {
    if (!user || !identity || !oldestCursor?.createdAt || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const freshSight = await buildFreshSightProof(identity);
      const olderRes = await api.enterLandChat(landChatRouteId, {
        requesterPubFp: identity.pubFingerprint,
        sightProof: freshSight,
        beforeCreatedAt: oldestCursor.createdAt,
        beforeId: oldestCursor.id || '',
        deviceProfile: { isMobile: true }
      });

      const canonicalBoardId = olderRes.board?.sculptureId || olderRes.boardId || activeBoardId;
      const epoch = Number(olderRes.board?.keyEpoch || entered?.board?.keyEpoch || 1);
      const keyMap = keyMapRef.current;

      const decOlder = [];
      let addedUnreadable = 0;
      for (const rawMsg of olderRes.messages || []) {
        const msgBoardId = rawMsg.sculptureId || canonicalBoardId;
        const msgEpoch = Number(rawMsg.keyEpoch || epoch);
        const msgKey =
          keyMap.get(`${msgBoardId}:${msgEpoch}`) ||
          (msgBoardId === canonicalBoardId && msgEpoch === epoch ? roomKeyB64 : '');
        if (!msgKey) {
          addedUnreadable += 1;
          continue;
        }
        try {
          const plain = await decryptChatMessage({
            msg: rawMsg,
            roomKeyB64: msgKey,
            sculptureId: msgBoardId
          });
          decOlder.push(plain);
        } catch {
          addedUnreadable += 1;
        }
      }

      if (!mountedRef.current) return;
      const feedEl = feedRef.current;
      const prevScrollHeight = feedEl?.scrollHeight || 0;

      const existingIds = new Set([
        ...olderMessagesRef.current.map((m) => m.id),
        ...messages.map((m) => m.id)
      ]);
      const uniqueOlder = decOlder.filter((m) => !existingIds.has(m.id));
      if (uniqueOlder.length > 0) {
        olderMessagesRef.current = [...uniqueOlder, ...olderMessagesRef.current];
        skipNextAutoScrollRef.current = true;
        setMessages((prev) => {
          const prevIds = new Set(prev.map((m) => m.id));
          const toPrepend = uniqueOlder.filter((m) => !prevIds.has(m.id));
          return [...toPrepend, ...prev];
        });
        requestAnimationFrame(() => {
          const curFeed = feedRef.current;
          if (curFeed && prevScrollHeight > 0) {
            curFeed.scrollTop += Math.max(0, curFeed.scrollHeight - prevScrollHeight);
          }
        });
      }
      if (addedUnreadable > 0) {
        setUnreadablePriorCount((c) => c + addedUnreadable);
      }
      setHasMoreOlder(Boolean(olderRes.hasMoreOlder));
      setOldestCursor(olderRes.oldestCursor || null);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err.message || 'Could not load older messages');
      }
    } finally {
      if (mountedRef.current) {
        setLoadingOlder(false);
      }
    }
  }

  async function handleSaveBackupWithPin(e) {
    e.preventDefault();
    if (!user?.id) return;
    setBackupError('');
    setBackupStatusMsg('');
    const pin = backupPinInput.trim();
    if (pin.length < CHAT_BACKUP_MIN_PIN_LEN) {
      setBackupError(`Use at least ${CHAT_BACKUP_MIN_PIN_LEN} characters for your Recovery PIN.`);
      return;
    }
    if (backupPinConfirm && pin !== backupPinConfirm.trim()) {
      setBackupError('Recovery PIN confirmation does not match.');
      return;
    }
    setBackupBusy(true);
    try {
      const vaultPayload = await exportLocalChatVaultPayload(user.id);
      const encrypted = await encryptChatKeyBackup({
        userId: user.id,
        vaultPayload,
        wrapMethod: 'pin-pbkdf2',
        recoveryPin: pin
      });
      const saved = await api.saveChatKeyBackup(encrypted);
      if (!mountedRef.current) return;
      setKeyBackupState((prev) => ({
        ...prev,
        loaded: true,
        hasBackup: Boolean(saved?.hasBackup && saved?.backup),
        backup: saved?.backup || encrypted
      }));
      setBackupPinInput('');
      setBackupPinConfirm('');
      setBackupMode('');
      setBackupStatusMsg(
        `Encrypted backup saved (${vaultPayload.keyCount} land ${
          vaultPayload.keyCount === 1 ? 'key' : 'keys'
        }).`
      );
      notifySettingsSaved('☁️ Encrypted Land Chat key backup saved!');
    } catch (err) {
      if (mountedRef.current) {
        setBackupError(err.message || 'Could not save encrypted key backup.');
      }
    } finally {
      if (mountedRef.current) setBackupBusy(false);
    }
  }

  async function handleSaveBackupWithPasskey() {
    if (!user?.id) return;
    setBackupError('');
    setBackupStatusMsg('');
    setBackupBusy(true);
    try {
      const saltBytes = crypto.getRandomValues(new Uint8Array(32));
      const { credentialId, prfBytes } = await derivePasskeyPrfKeyMaterial({
        saltBytes,
        allowedCredentialIds: keyBackupState.passkeyCredentialIds || []
      });
      const vaultPayload = await exportLocalChatVaultPayload(user.id);
      let saltBin = '';
      for (let i = 0; i < saltBytes.length; i += 1) saltBin += String.fromCharCode(saltBytes[i]);
      const encrypted = await encryptChatKeyBackup({
        userId: user.id,
        vaultPayload,
        wrapMethod: 'passkey-prf',
        prfBytes,
        prfCredentialId: credentialId,
        saltB64: btoa(saltBin)
      });
      const saved = await api.saveChatKeyBackup(encrypted);
      if (!mountedRef.current) return;
      setKeyBackupState((prev) => ({
        ...prev,
        loaded: true,
        hasBackup: Boolean(saved?.hasBackup && saved?.backup),
        backup: saved?.backup || encrypted
      }));
      setBackupMode('');
      setBackupStatusMsg(
        `Passkey-encrypted backup saved (${vaultPayload.keyCount} land ${
          vaultPayload.keyCount === 1 ? 'key' : 'keys'
        }).`
      );
      notifySettingsSaved('☁️ Passkey-protected Land Chat key backup saved!');
    } catch (err) {
      if (mountedRef.current) {
        setBackupError(err.message || 'Passkey backup unavailable — use Recovery PIN instead.');
      }
    } finally {
      if (mountedRef.current) setBackupBusy(false);
    }
  }

  async function handleRestoreBackupWithPin(e) {
    e.preventDefault();
    if (!user?.id) return;
    setBackupError('');
    setBackupStatusMsg('');
    setBackupBusy(true);
    try {
      const latest = keyBackupState.backup ? keyBackupState : await refreshKeyBackupState();
      if (!latest?.backup) {
        throw new Error('No cloud key backup found for this account.');
      }
      const vaultPayload = await decryptChatKeyBackup({
        userId: user.id,
        backup: latest.backup,
        recoveryPin: backupPinInput
      });
      const restored = await importLocalChatVaultPayload(user.id, vaultPayload);
      if (!mountedRef.current) return;
      setBackupPinInput('');
      setBackupMode('');
      reqSentRef.current = false;
      olderMessagesRef.current = [];
      setBackupStatusMsg(
        `Restored device key ${restored.pubFingerprint} + ${restored.restoredKeyCount} land ${
          restored.restoredKeyCount === 1 ? 'key' : 'keys'
        }.`
      );
      notifySettingsSaved('🔓 Chat history keys restored on this phone!');
      await syncBoard({ force: true });
    } catch (err) {
      if (mountedRef.current) {
        setBackupError(err.message || 'Could not restore encrypted key backup.');
      }
    } finally {
      if (mountedRef.current) setBackupBusy(false);
    }
  }

  async function handleRestoreBackupWithPasskey() {
    if (!user?.id) return;
    setBackupError('');
    setBackupStatusMsg('');
    setBackupBusy(true);
    try {
      const latest = keyBackupState.backup ? keyBackupState : await refreshKeyBackupState();
      if (!latest?.backup) {
        throw new Error('No cloud key backup found for this account.');
      }
      const saltBin = atob(String(latest.backup.saltB64 || ''));
      const saltBytes = new Uint8Array(saltBin.length);
      for (let i = 0; i < saltBin.length; i += 1) saltBytes[i] = saltBin.charCodeAt(i);
      const allowedIds = Array.from(
        new Set(
          [latest.backup.prfCredentialId, ...(latest.passkeyCredentialIds || [])].filter(Boolean)
        )
      );
      const { prfBytes } = await derivePasskeyPrfKeyMaterial({
        saltBytes,
        allowedCredentialIds: allowedIds
      });
      const vaultPayload = await decryptChatKeyBackup({
        userId: user.id,
        backup: latest.backup,
        prfBytes
      });
      const restored = await importLocalChatVaultPayload(user.id, vaultPayload);
      if (!mountedRef.current) return;
      setBackupMode('');
      reqSentRef.current = false;
      olderMessagesRef.current = [];
      setBackupStatusMsg(
        `Restored device key ${restored.pubFingerprint} + ${restored.restoredKeyCount} land ${
          restored.restoredKeyCount === 1 ? 'key' : 'keys'
        }.`
      );
      notifySettingsSaved('🔓 Chat history keys restored via Passkey!');
      await syncBoard({ force: true });
    } catch (err) {
      if (mountedRef.current) {
        setBackupError(err.message || 'Could not restore key backup with Passkey.');
      }
    } finally {
      if (mountedRef.current) setBackupBusy(false);
    }
  }

  async function handleDeleteCloudBackup() {
    if (!user?.id) return;
    setBackupBusy(true);
    setBackupError('');
    setBackupStatusMsg('');
    try {
      await api.deleteChatKeyBackup();
      if (!mountedRef.current) return;
      setKeyBackupState((prev) => ({
        ...prev,
        loaded: true,
        hasBackup: false,
        backup: null
      }));
      setBackupMode('');
      setBackupStatusMsg('Cloud key backup removed. Keys remain stored locally on this phone.');
    } catch (err) {
      if (mountedRef.current) {
        setBackupError(err.message || 'Could not delete cloud key backup.');
      }
    } finally {
      if (mountedRef.current) setBackupBusy(false);
    }
  }

  async function persistPinBatch(nextPins) {
    if (!identity) return;
    setPinBusy(true);
    setPinUnlockError('');
    try {
      const sealRes = await api.getOwnerPinSeal(sculpture.id);
      const encryptedBatch = await encryptPinnedIpfsBatch({
        pins: nextPins,
        sculptureId: sculpture.id,
        parcelId: sculpture.parcelId,
        geohash: sculpture.geohash,
        batchSeq: sealRes.nextBatchSeq,
        parcelSealKeyB64: sealRes.parcelSealKeyB64,
        identity
      });
      const saved = await api.saveEncryptedPinBatch(sculpture.id, { encryptedBatch });
      if (saved.meta) setPinMeta(saved.meta);
      const dec = await decryptPinnedIpfsBatch({
        encryptedBatch,
        parcelSealKeyB64: sealRes.parcelSealKeyB64,
        sculptureId: sculpture.id,
        parcelId: sculpture.parcelId,
        geohash: sculpture.geohash
      });
      setPinnedItems(dec.pins || []);
      lastUnlockedSeqRef.current = Number(saved.meta?.batchSeq || sealRes.nextBatchSeq);
      setPinUnlockStatus('unlocked');
    } catch (err) {
      setPinUnlockError(err.message || 'Failed to save pinned message');
    } finally {
      setPinBusy(false);
    }
  }

  async function handleAddPin(e) {
    e.preventDefault();
    const text = pinInput.trim();
    if (!text) return;
    const nowIso = new Date().toISOString();
    const next = [
      ...pinnedItems,
      {
        id: crypto.randomUUID(),
        text,
        authorName: resolveAuthorHandleForStorage(user, 'Land Holder'),
        authorUsername: user?.username || '',
        authorAvatar: resolveSafeUserAvatar(user?.avatarImage || ''),
        authorAddress: user?.customPayoutAddress || user?.walletAddress || '',
        pinnedAt: nowIso,
        updatedAt: nowIso
      }
    ];
    await persistPinBatch(next);
    setPinInput('');
  }

  async function handleSavePinEdit(pinId) {
    const clean = editingPinText.trim();
    if (!clean) return;
    const next = pinnedItems.map((p) =>
      p.id === pinId ? { ...p, text: clean, updatedAt: new Date().toISOString() } : p
    );
    await persistPinBatch(next);
    setEditingPinId('');
    setEditingPinText('');
  }

  async function handleDeletePin(pinId) {
    const next = pinnedItems.filter((p) => p.id !== pinId);
    await persistPinBatch(next);
  }

  const rawDistMeters =
    entered?.sight?.distanceMeters != null
      ? Number(entered.sight.distanceMeters)
      : sculpture.distanceMeters != null
        ? Number(sculpture.distanceMeters)
        : null;
  const distLabel =
    rawDistMeters !== null && Number.isFinite(rawDistMeters)
      ? formatDistanceMeters(rawDistMeters, unitSystem)
      : 'In View';
  const landDisplayName = resolveLandDisplayName(
    {
      customName: sculpture.parcelName || sculpture.landDisplayName || '',
      firstSculptureTitle: sculpture.title || '',
      placeName: sculpture.placeName || ''
    },
    { defaultName: 'Land' }
  );
  const customChatName = normalizeLandChatName(
    entered?.chatName ?? sculpture.parcelChatName ?? sculpture.chatName ?? ''
  );
  const chatDisplayName = resolveLandChatDisplayName(landDisplayName, customChatName);
  const isUnlocked = Boolean(roomKeyB64);
  const hasPinsTab = Boolean(
    pinMeta?.hasPins || entered?.isLandHolder || pinUnlockStatus === 'locked' || pinnedItems.length > 0
  );

  const timelineItems = useMemo(
    () =>
      buildChatTimelineItems(messages, {
        currentUserId: user?.id || '',
        currentUsername: user?.username || ''
      }),
    [messages, user?.id, user?.username]
  );

  const creatorUserObj = useMemo(
    () => ({
      id: sculpture.landOwnerSub || sculpture.creatorSub,
      username: sculpture.landStewardUsername || sculpture.creatorUsername,
      creatorName: sculpture.landStewardName || sculpture.creatorName,
      avatarImage: sculpture.landStewardAvatar || sculpture.creatorAvatar
    }),
    [
      sculpture.creatorAvatar,
      sculpture.creatorName,
      sculpture.creatorSub,
      sculpture.creatorUsername,
      sculpture.landOwnerSub,
      sculpture.landStewardAvatar,
      sculpture.landStewardName,
      sculpture.landStewardUsername
    ]
  );
  const creatorHandle = resolveChatProfileHandle(creatorUserObj);
  const creatorProfileHref = buildChatProfileHref(creatorHandle);

  const handleProfileLinkClick = (handle) => (e) => {
    if (!handle) return;
    if (typeof onOpenProfile === 'function' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      onOpenProfile(handle);
    } else {
      e.stopPropagation();
    }
  };

  const renderProfileBadgeLink = (
    entity,
    { fallback = 'Artist', size = 'xs', testId = 'chat-profile-link', className = '' } = {}
  ) => {
    const handle = resolveChatProfileHandle(entity);
    const href = buildChatProfileHref(handle);
    const badge = (
      <UserHandleBadge
        user={entity}
        fallback={fallback}
        size={size}
        interactive={Boolean(href)}
      />
    );
    if (!href) return badge;
    return (
      <a
        href={href}
        className={`chat-profile-link ${className}`.trim()}
        data-testid={testId}
        data-profile-handle={handle}
        title={`View @${handle}'s profile`}
        onClick={handleProfileLinkClick(handle)}
      >
        {badge}
      </a>
    );
  };

  const renderRichChatText = (text) => {
    const tokens = tokenizeChatMessageText(text);
    if (tokens.length === 0) return text;
    return tokens.map((tok, idx) => {
      if (tok.type === 'mention') {
        return (
          <a
            key={idx}
            href={tok.href}
            className="chat-inline-mention"
            data-testid="chat-inline-mention"
            data-profile-handle={tok.handle}
            title={`View @${tok.handle}'s profile`}
            onClick={handleProfileLinkClick(tok.handle)}
          >
            {tok.value}
          </a>
        );
      }
      if (tok.type === 'link') {
        return (
          <a
            key={idx}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="chat-inline-url"
            onClick={(e) => e.stopPropagation()}
          >
            {tok.value}
          </a>
        );
      }
      return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
    });
  };

  const handleFeedScroll = (e) => {
    const el = e.currentTarget;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpBottom(distFromBottom > 120);
  };

  const handleCopyMessage = async (msg) => {
    if (!msg?.text) return;
    const ok = await copyToClipboard(msg.text);
    if (ok) {
      setCopiedMsgId(msg.id);
      setTimeout(() => {
        setCopiedMsgId((cur) => (cur === msg.id ? '' : cur));
      }, 1500);
    }
  };

  const handleStartReply = (item) => {
    const m = item?.message;
    if (!m) return;
    const authorLabel = item.profileHandle ? `@${item.profileHandle}` : m.authorName || 'Artist';
    setReplyTarget({
      id: m.id,
      authorName: authorLabel,
      authorUsername: item.profileHandle || '',
      preview: String(m.text || '').slice(0, 110)
    });
    composerInputRef.current?.focus?.();
  };

  const vkOverlayActive = Boolean(viewport.vkOverlaysContent && !viewport.viewportShrunk);
  const effectiveVkInset = viewport.viewportShrunk
    ? 0
    : Math.max(0, viewport.vkInsetHeight || 0, fallbackKeyboardInset);
  const effectiveKeyboardOpen = Boolean(viewport.keyboardOpen || effectiveVkInset >= 80);
  const effectiveCompact = Boolean(viewport.compact || effectiveKeyboardOpen);
  const backdropStyle = vkOverlayActive
    ? {
        '--chat-vk-inset': `${effectiveVkInset}px`
      }
    : viewport.height > 0
    ? {
        top: `${viewport.top}px`,
        left: `${viewport.left}px`,
        height: `${viewport.height}px`,
        width: viewport.width > 0 ? `${viewport.width}px` : '100%',
        '--chat-vk-inset': `${effectiveVkInset}px`
      }
    : effectiveVkInset > 0
    ? {
        '--chat-vk-inset': `${effectiveVkInset}px`
      }
    : undefined;

  const handleAccessPanelFocusCapture = (e) => {
    const target = e?.target;
    if (!target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) return;
    const scrollAccessField = () => {
      if (!mountedRef.current || !accessPanelRef.current) return;
      scrollFieldInsideContainer(accessPanelRef.current, target, {
        bottomObstructionPx: 0,
        topMarginPx: 14,
        bottomMarginPx: 20
      });
    };
    scrollAccessField();
    for (const delayMs of [120, 320, 480]) {
      const id = setTimeout(() => {
        focusScrollTimersRef.current.delete(id);
        scrollAccessField();
      }, delayMs);
      focusScrollTimersRef.current.add(id);
    }
  };

  return (
    <div
      ref={backdropRef}
      className={`modal-backdrop chat-board-backdrop ${
        effectiveKeyboardOpen ? 'is-keyboard-open' : ''
      } ${effectiveCompact ? 'is-compact-viewport' : ''} ${
        vkOverlayActive ? 'is-vk-overlay' : ''
      } ${viewport.viewportShrunk ? 'is-viewport-shrunk' : ''} ${
        fallbackKeyboardInset > 0 ? 'is-keyboard-fallback' : ''
      }`.trim()}
      data-testid="sculpture-chat-backdrop"
      data-fullscreen="true"
      data-keyboard-open={effectiveKeyboardOpen ? 'true' : 'false'}
      data-vk-overlay={vkOverlayActive ? 'true' : 'false'}
      data-vk-inset={String(effectiveVkInset)}
      data-keyboard-fallback={fallbackKeyboardInset > 0 ? 'true' : 'false'}
      style={backdropStyle}
      role="dialog"
      aria-modal="true"
      aria-label={`Chat for ${landDisplayName}`}
      onClick={onClose}
    >
      <div
        ref={modalRef}
        className="modal-card chat-board-modal"
        data-testid="sculpture-chat-drawer"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sleek Modern Chat Header */}
        <div className="chat-board-header">
          <div className="chat-board-header-info">
            <div className="chat-board-title-row">
              <span className="chat-board-room-avatar" aria-hidden="true">
                <XeroIcon emoji="💬" size={16} />
              </span>
              <div className="chat-board-title-stack">
                <h3 className="chat-board-title" data-testid="chat-board-land-name">
                  {landDisplayName}
                </h3>
                <div className="chat-board-chat-name" data-testid="chat-board-chat-name">
                  {chatDisplayName}
                </div>
                {(sculpture.landStewardUsername ||
                  sculpture.landStewardName ||
                  sculpture.creatorUsername ||
                  sculpture.creatorName) && (
                  <div className="chat-board-meta-row">
                    {renderProfileBadgeLink(creatorUserObj, {
                      fallback: 'Land Holder',
                      size: 'xs',
                      testId: 'chat-header-profile-link',
                      className: 'is-header-link'
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="modal-header-actions">
            <GlobalNotificationBell compact testId="chat-drawer-notif-bell-btn" />
            <button
              type="button"
              className="btn btn-xs chat-board-close-btn"
              onClick={onClose}
              aria-label="Close chat"
            >
              <XeroIcon emoji="❌" size={13} />
            </button>
          </div>
        </div>

        {/* Clean 3-Segment Navigation Bar */}
        <div className="chat-board-tabs" role="tablist" aria-label="Chat board sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chat'}
            data-testid="chat-tab-messages"
            className={`chat-board-tab ${activeTab === 'chat' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('chat')}
          >
            <span>💬 Chat</span>
            <span className="chat-board-tab-count">{messages.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pins'}
            data-testid="chat-tab-pins"
            className={`chat-board-tab ${activeTab === 'pins' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('pins')}
          >
            <span>📌 Pinned</span>
            <span className="chat-board-tab-count">{pinnedItems.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'access'}
            data-testid="chat-tab-access"
            className={`chat-board-tab ${activeTab === 'access' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('access')}
          >
            <span>🔐 Access</span>
            {pendingGrants.length > 0 && (
              <span className="chat-board-tab-count is-alert">{pendingGrants.length}</span>
            )}
          </button>
        </div>

        {errorMsg && (() => {
          const resolved = resolveErrorNextAction(errorMsg, {
            tone: 'error',
            parcelId: sculpture?.parcelId || ''
          });
          const handleChatErrorResolve = () => {
            if (resolved.actionType === 'sign_in' && typeof onRequestLogin === 'function') {
              onRequestLogin();
              return;
            }
            if (
              resolved.actionType === 'reload_page' ||
              resolved.actionType === 'open_help' ||
              resolved.actionType === 'retry_or_help'
            ) {
              setErrorMsg('');
              setLoading(true);
              syncBoard({ force: true });
              return;
            }
            dispatchErrorResolveAction({
              actionType: resolved.actionType,
              parcelId: sculpture?.parcelId || '',
              chatTarget: sculpture,
              returnToChat: true,
              source: 'chat',
              href: resolved.actionHref || '',
              message: errorMsg
            });
          };
          const btnLabel =
            resolved.actionType === 'open_help' || resolved.actionType === 'retry_or_help'
              ? '🔄 Try Again'
              : resolved.actionLabel;
          return (
            <div className="chat-board-error" role="alert" data-testid="chat-board-error">
              <div className="chat-board-error-main">
                <XeroIcon emoji="⚠️" size={13} /> <span>{errorMsg}</span>
              </div>
              {resolved.actionHref ? (
                <a
                  href={resolved.actionHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-xs btn-primary chat-board-error-action"
                  data-testid="chat-error-resolve-btn"
                >
                  {btnLabel}
                </a>
              ) : (
                <button
                  type="button"
                  className="btn btn-xs btn-primary chat-board-error-action"
                  data-testid="chat-error-resolve-btn"
                  onClick={handleChatErrorResolve}
                >
                  {btnLabel}
                </button>
              )}
            </div>
          );
        })()}

        {/* TAB 1: CHAT FEED + STICKY BOTTOM COMPOSER */}
        {activeTab === 'chat' && (
          <div className="chat-board-panel is-chat-panel" role="tabpanel">
            {!user ? (
              <div className="chat-board-empty-card">
                <XeroIcon emoji="🔐" size={24} />
                <p>
                  Sign in to unlock your E2EE identity key and chat with visitors at{' '}
                  <strong>{landDisplayName}</strong>.
                </p>
                <button type="button" className="btn btn-primary" onClick={onRequestLogin}>
                  <XeroIcon emoji="🔑" size={15} /> Sign In to Chat
                </button>
              </div>
            ) : loading ? (
              <div className="chat-board-empty-card" data-testid="chat-loading-card">
                <XeroIcon emoji="⏳" size={22} />
                <p>Loading Chat…</p>
              </div>
            ) : !entered && errorMsg ? (
              <div className="chat-board-empty-card" data-testid="chat-error-retry-card">
                <XeroIcon emoji="⚠️" size={24} />
                <strong>Could Not Load Chat</strong>
                <p>{errorMsg}</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="chat-retry-btn"
                  onClick={() => {
                    setLoading(true);
                    setErrorMsg('');
                    syncBoard({ force: true });
                  }}
                >
                  <XeroIcon emoji="🔄" size={14} /> Try Again
                </button>
              </div>
            ) : entered && !entered.initialized ? (
              <div className="chat-board-empty-card">
                <XeroIcon emoji="🔐" size={24} />
                <strong>Start the Location Chat Board</strong>
                <p>
                  Generates an end-to-end encrypted AES-256-GCM room key strictly on your device.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleInitializeBoard()}
                >
                  <XeroIcon emoji="🔑" size={15} /> Create E2EE Board (Epoch 1)
                </button>
              </div>
            ) : !roomKeyB64 ? (
              <div className="chat-board-locked-wrap">
                {(entered?.hasKeyBackup || keyBackupState.hasBackup) && (
                  <div className="chat-board-clue-card chat-backup-card" data-testid="chat-backup-restore-card">
                    <div className="chat-board-clue-title">
                      <XeroIcon emoji="☁️" size={14} /> Restore Chat History from Backup
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>
                      Your encrypted Land Chat key backup is ready. Unlock it on this phone to
                      restore your identity key and decrypt all past messages immediately.
                    </div>
                    {keyBackupState.backup?.wrapMethod === 'passkey-prf' ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="chat-backup-restore-passkey-btn"
                        disabled={backupBusy}
                        onClick={handleRestoreBackupWithPasskey}
                      >
                        <XeroIcon emoji="🛡️" size={14} />{' '}
                        {backupBusy ? 'Restoring…' : 'Restore with Passkey'}
                      </button>
                    ) : (
                      <form onSubmit={handleRestoreBackupWithPin} className="chat-board-inline-row">
                        <input
                          type="password"
                          className="input"
                          data-testid="chat-backup-restore-pin-input"
                          value={backupPinInput}
                          onChange={(e) => setBackupPinInput(e.target.value)}
                          placeholder="Enter Recovery PIN / passphrase…"
                          autoComplete="off"
                          required
                        />
                        <button
                          type="submit"
                          className="btn btn-primary"
                          data-testid="chat-backup-restore-submit-btn"
                          disabled={backupBusy || !backupPinInput.trim()}
                        >
                          {backupBusy ? 'Restoring…' : 'Restore'}
                        </button>
                      </form>
                    )}
                    {backupError && <div className="chat-board-inline-err">{backupError}</div>}
                    {backupStatusMsg && <div className="chat-backup-status-ok">{backupStatusMsg}</div>}
                  </div>
                )}
                <div className="chat-board-empty-card">
                  <XeroIcon emoji="🔒" size={22} />
                  <strong>
                    Encrypted Board (
                    {Number(entered?.totalMessageCount ?? entered?.messages?.length ?? 0)} past{' '}
                    {Number(entered?.totalMessageCount ?? entered?.messages?.length ?? 0) === 1
                      ? 'post'
                      : 'posts'}
                    )
                  </strong>
                  <p>
                    {entered?.otherDeviceHasGrant
                      ? 'This chat key lives on your other device or browser. Restore your cloud key backup above, open SPRAY.LAND on that other device to sync automatically, answer the on-site clue, or start a fresh key on this phone.'
                      : 'Messages are end-to-end encrypted. Answer the on-site visual clue or wait for a nearby keyholder to admit your device.'}
                  </p>
                  {user && (entered?.isLandHolder || entered?.board?.creatorSub === user.id) && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="chat-reset-epoch-btn"
                      onClick={() => handleInitializeBoard({ forceResetEpoch: true })}
                    >
                      <XeroIcon emoji="🔑" size={14} /> Unlock Chat on This Phone
                    </button>
                  )}
                </div>
                {messages.length > 0 && (
                  <div className="chat-locked-history-preview" data-testid="chat-locked-history-preview">
                    <div className="chat-locked-history-title">
                      Earlier readable messages ({messages.length})
                    </div>
                    {messages.map((m) => (
                      <div key={m.id} className="chat-bubble is-other" data-testid="chat-locked-history-bubble">
                        <div className="chat-bubble-text">{renderRichChatText(m.text)}</div>
                      </div>
                    ))}
                  </div>
                )}
                {entered?.board?.hasClue && (
                  <form onSubmit={handleUnlockClue} className="chat-board-clue-card">
                    <div className="chat-board-clue-title">
                      <XeroIcon emoji="🧩" size={14} /> On-Site Clue Unlock
                    </div>
                    <div className="chat-board-clue-prompt">
                      &ldquo;{entered.board.cluePrompt}&rdquo;
                    </div>
                    <div className="chat-board-inline-row">
                      <input
                        className="input"
                        value={clueInput}
                        onChange={(e) => setClueInput(e.target.value)}
                        placeholder="Answer visible here…"
                        required
                      />
                      <button
                        className={`btn btn-primary${clueBusy ? ' is-spray-pending' : ''}`}
                        type="submit"
                        disabled={clueBusy}
                      >
                        {clueBusy ? (
                          <SprayCanPendingLoader size={14} label="Unlocking…" />
                        ) : (
                          <>
                            <XeroIcon emoji="🔑" size={13} /> Unlock
                          </>
                        )}
                      </button>
                    </div>
                    {clueError && <div className="chat-board-inline-err">{clueError}</div>}
                  </form>
                )}
              </div>
            ) : (
              <>
                {pinnedItems.length > 0 && (
                  <button
                    type="button"
                    className="chat-board-pin-teaser"
                    onClick={() => setActiveTab('pins')}
                  >
                    <span className="chat-board-pin-teaser-label">
                      <XeroIcon emoji="📌" size={12} /> Pinned ({pinnedItems.length}):
                    </span>
                    <span className="chat-board-pin-teaser-text">{pinnedItems[0].text}</span>
                    <span className="chat-board-pin-teaser-link">View ›</span>
                  </button>
                )}

                <div className="chat-board-feed-wrap">
                  <div
                    ref={feedRef}
                    className="chat-board-feed"
                    data-testid="chat-board-feed"
                    onScroll={handleFeedScroll}
                  >
                    {hasMoreOlder && (
                      <div className="chat-load-older-wrap">
                        <button
                          type="button"
                          className="chat-load-older-btn"
                          data-testid="chat-load-older-btn"
                          disabled={loadingOlder}
                          onClick={handleLoadOlderMessages}
                        >
                          {loadingOlder ? 'Loading older messages…' : '↑ Load older messages'}
                        </button>
                      </div>
                    )}
                    {unreadablePriorCount > 0 && (
                      <div className="chat-prior-epoch-banner" data-testid="chat-prior-epoch-banner">
                        <XeroIcon emoji="🔒" size={12} />{' '}
                        <span>
                          {unreadablePriorCount} earlier{' '}
                          {unreadablePriorCount === 1 ? 'message was' : 'messages were'} encrypted
                          on a previous device key
                        </span>
                      </div>
                    )}
                    {timelineItems.length === 0 ? (
                      <div className="chat-board-empty-card is-compact">
                        <XeroIcon emoji="💬" size={22} />
                        <strong>Start the conversation</strong>
                        <p>
                          Messages here are end-to-end encrypted and stay anchored to{' '}
                          <strong>{landDisplayName}</strong>. Say hi to fellow visitors!
                        </p>
                      </div>
                    ) : (
                      timelineItems.map((item) => {
                        if (item.kind === 'day-divider') {
                          return (
                            <div
                              key={item.id}
                              className="chat-day-divider"
                              data-testid="chat-day-divider"
                              data-day-key={item.dayKey}
                            >
                              <span className="chat-day-divider-pill">{item.label}</span>
                            </div>
                          );
                        }

                        const m = item.message;
                        const senderObj = {
                          id: m.senderSub,
                          username:
                            m.senderUsername ||
                            item.profileHandle ||
                            (item.isMine ? user?.username || '' : ''),
                          authorName: m.authorName,
                          avatarImage:
                            m.senderAvatar || (item.isMine ? user?.avatarImage || '' : '')
                        };
                        const senderHref = buildChatProfileHref(item.profileHandle);
                        const senderAvatarSrc = resolveSafeUserAvatar(senderObj.avatarImage);
                        const senderInitial = String(
                          item.profileHandle || m.authorName || 'A'
                        )
                          .replace(/^@+/, '')
                          .slice(0, 1)
                          .toUpperCase();
                        const msgDistLabel =
                          m.sightDistM != null && Number.isFinite(Number(m.sightDistM))
                            ? formatDistanceMeters(Number(m.sightDistM), unitSystem)
                            : '';

                        return (
                          <div
                            key={item.id}
                            className={`chat-msg-row ${item.isMine ? 'is-mine' : 'is-other'} ${
                              item.isGroupStart ? 'is-group-start' : 'is-group-mid'
                            } ${item.isGroupEnd ? 'is-group-end' : ''}`.trim()}
                            data-testid="chat-msg-row"
                            data-is-mine={item.isMine ? 'true' : 'false'}
                            data-group-start={item.isGroupStart ? 'true' : 'false'}
                          >
                            {!item.isMine && (
                              <div className="chat-msg-avatar-rail">
                                {item.isGroupEnd ? (
                                  senderHref ? (
                                    <a
                                      href={senderHref}
                                      className="chat-msg-avatar-link"
                                      data-testid="chat-msg-avatar-link"
                                      data-profile-handle={item.profileHandle}
                                      title={`View @${item.profileHandle}'s profile`}
                                      onClick={handleProfileLinkClick(item.profileHandle)}
                                    >
                                      {senderAvatarSrc ? (
                                        <img
                                          src={senderAvatarSrc}
                                          alt=""
                                          className="chat-msg-avatar-img"
                                        />
                                      ) : (
                                        <span className="chat-msg-avatar-fallback">
                                          {senderInitial}
                                        </span>
                                      )}
                                    </a>
                                  ) : (
                                    <span className="chat-msg-avatar-fallback" aria-hidden="true">
                                      {senderInitial}
                                    </span>
                                  )
                                ) : (
                                  <span className="chat-msg-avatar-spacer" aria-hidden="true" />
                                )}
                              </div>
                            )}

                            <div
                              className={`chat-bubble ${item.isMine ? 'is-mine' : 'is-other'} ${
                                item.isGroupStart ? 'is-group-start' : ''
                              } ${item.isGroupEnd ? 'is-group-end' : ''}`.trim()}
                              data-testid="chat-bubble"
                            >
                              {item.isGroupStart && (
                                <div className="chat-bubble-head">
                                  {renderProfileBadgeLink(senderObj, {
                                    fallback: 'Artist',
                                    size: 'xs',
                                    testId: 'chat-msg-profile-link'
                                  })}
                                </div>
                              )}

                              {m.replyTo?.preview && (
                                <div className="chat-bubble-reply-quote" data-testid="chat-bubble-reply">
                                  <span className="chat-bubble-reply-author">
                                    {m.replyTo.authorName || 'Reply'}
                                  </span>
                                  <span className="chat-bubble-reply-preview">
                                    {m.replyTo.preview}
                                  </span>
                                </div>
                              )}

                              <div className="chat-bubble-text">{renderRichChatText(m.text)}</div>

                              <div className="chat-bubble-footer">
                                <div className="chat-bubble-actions">
                                  <button
                                    type="button"
                                    className="chat-bubble-action-btn"
                                    data-testid="chat-msg-reply-btn"
                                    aria-label="Reply to message"
                                    title="Reply"
                                    onClick={() => handleStartReply(item)}
                                  >
                                    ↩
                                  </button>
                                  <button
                                    type="button"
                                    className="chat-bubble-action-btn"
                                    data-testid="chat-msg-copy-btn"
                                    aria-label="Copy message"
                                    title={copiedMsgId === m.id ? 'Copied!' : 'Copy'}
                                    onClick={() => handleCopyMessage(m)}
                                  >
                                    {copiedMsgId === m.id ? '✓' : '⧉'}
                                  </button>
                                </div>
                                <span
                                  className="chat-bubble-meta mono"
                                  title={item.fullDateTimeLabel || item.timeLabel}
                                >
                                  {msgDistLabel && <span>{msgDistLabel}</span>}
                                  {msgDistLabel && item.timeLabel && <span>·</span>}
                                  {item.timeLabel && (
                                    <time
                                      dateTime={m.createdAt || m.sentAt || ''}
                                      data-testid="chat-msg-time"
                                    >
                                      {item.timeLabel}
                                    </time>
                                  )}
                                  {m.verifiedSig !== false && (
                                    <span
                                      className="chat-bubble-verified"
                                      title="Verified E2EE signature"
                                    >
                                      🛡️
                                    </span>
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                    <div ref={listEndRef} />
                  </div>

                  {showJumpBottom && (
                    <button
                      type="button"
                      className="chat-jump-bottom-btn"
                      data-testid="chat-jump-bottom-btn"
                      aria-label="Jump to latest messages"
                      onClick={() => {
                        setShowJumpBottom(false);
                        scrollFeedToBottom(true);
                      }}
                    >
                      ↓ Latest
                    </button>
                  )}
                </div>

                {pendingGrants.length > 0 && (
                  <div className="chat-board-pending-strip">
                    <XeroIcon emoji="⏳" size={12} /> Auto-wrapping key for {pendingGrants.length}{' '}
                    nearby verified visitor{pendingGrants.length === 1 ? '' : 's'}…
                  </div>
                )}

                {replyTarget && (
                  <div className="chat-reply-draft-bar" data-testid="chat-reply-draft-bar">
                    <div className="chat-reply-draft-info">
                      <span className="chat-reply-draft-label">
                        ↩ Replying to <strong>{replyTarget.authorName}</strong>
                      </span>
                      <span className="chat-reply-draft-preview">{replyTarget.preview}</span>
                    </div>
                    <button
                      type="button"
                      className="chat-reply-draft-cancel"
                      aria-label="Cancel reply"
                      onClick={() => setReplyTarget(null)}
                    >
                      ×
                    </button>
                  </div>
                )}

                <form
                  onSubmit={handleSendMessage}
                  className="chat-board-composer"
                  data-testid="chat-composer-form"
                >
                  <div className="chat-composer-pill">
                    <EmojiInput
                      ref={composerInputRef}
                      className="input chat-composer-input"
                      data-testid="chat-composer-input"
                      wrapperStyle={{ flex: 1, minWidth: 0 }}
                      value={msgInput}
                      maxLength={500}
                      enterKeyHint="send"
                      autoComplete="off"
                      onFocus={scheduleComposerScrollToBottom}
                      onChange={(e) => setMsgInput(e.target.value)}
                      placeholder={`Message ${landDisplayName}…`}
                      required
                    />
                    {msgInput.length >= 350 && (
                      <span className="chat-composer-char-count mono">
                        {msgInput.length}/500
                      </span>
                    )}
                    <button
                      type="button"
                      className="chat-composer-emoji-btn"
                      aria-label="Insert emoji shortcode"
                      title="Add emoji (type :name:)"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setMsgInput((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}:`);
                        composerInputRef.current?.focus?.();
                      }}
                    >
                      ☺
                    </button>
                  </div>
                  <button
                    className={`chat-board-send-btn ${
                      msgInput.trim() && !sending && !chatCooldown.active ? 'is-ready' : ''
                    }`}
                    data-testid="chat-composer-send"
                    type="submit"
                    aria-label={
                      chatCooldown.active
                        ? `Slow mode: wait ${chatCooldown.formatted}`
                        : 'Send message'
                    }
                    title={
                      chatCooldown.active
                        ? `Please wait ${chatCooldown.formatted}`
                        : 'Send message'
                    }
                    disabled={sending || !msgInput.trim() || chatCooldown.active}
                  >
                    {sending ? (
                      <span className="mono" style={{ fontSize: 13 }}>…</span>
                    ) : chatCooldown.active ? (
                      <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>
                        {chatCooldown.remainingSec}s
                      </span>
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        width="19"
                        height="19"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M12 19V5M12 5L6 11M12 5L18 11"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                </form>
              </>
            )}
          </div>
        )}

        {/* TAB 2: PINNED MESSAGES */}
        {activeTab === 'pins' && (
          <div className="chat-board-panel is-pins-panel" role="tabpanel" data-testid="chat-panel-pins">
            <div className="chat-board-section-head">
              <strong>
                <XeroIcon emoji="📌" size={14} /> Pinned Message
              </strong>
            </div>

            {pinUnlockError && (() => {
              const pinResolved = resolveErrorNextAction(pinUnlockError, {
                tone: 'warning',
                parcelId: sculpture?.parcelId || ''
              });
              const canCalibrateForPin =
                pinResolved.actionType === 'open_calibration' ||
                pinResolved.actionType === 'enable_camera';
              return (
                <div className="chat-board-clue-card">
                  <div style={{ fontSize: 12, color: 'var(--accent-gold)' }}>
                    <XeroIcon emoji="🔒" size={12} /> {pinUnlockError}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    {pinUnlockStatus === 'locked' && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          pinAttemptedRef.current = false;
                          syncBoard({ force: true });
                        }}
                      >
                        Retry Parcel Unlock
                      </button>
                    )}
                    {canCalibrateForPin && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid="chat-pin-error-calibrate-btn"
                        onClick={() => {
                          dispatchErrorResolveAction({
                            actionType: pinResolved.actionType,
                            parcelId: sculpture?.parcelId || '',
                            chatTarget: sculpture,
                            returnToChat: true,
                            source: 'chat',
                            message: pinUnlockError
                          });
                        }}
                      >
                        {pinResolved.actionLabel}
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="chat-board-pins-list">
              {pinnedItems.length > 0 ? (
                pinnedItems.map((pin) => (
                  <div key={pin.id} className="chat-pin-card">
                    {editingPinId === pin.id ? (
                      <div className="chat-board-inline-row">
                        <EmojiInput
                          className="input"
                          wrapperStyle={{ flex: 1, minWidth: 0 }}
                          value={editingPinText}
                          maxLength={500}
                          onChange={(e) => setEditingPinText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={pinBusy}
                          onClick={() => handleSavePinEdit(pin.id)}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => setEditingPinId('')}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="chat-pin-text">{renderRichChatText(pin.text)}</div>
                        <div className="chat-pin-footer">
                          <div className="chat-pin-meta-left">
                            {renderProfileBadgeLink(
                              {
                                username: pin.authorUsername || '',
                                authorName: pin.authorName,
                                avatarImage: pin.authorAvatar || ''
                              },
                              {
                                fallback: 'Land Holder',
                                size: 'xs',
                                testId: 'chat-pin-profile-link'
                              }
                            )}
                            {(pin.updatedAt || pin.pinnedAt) && (
                              <time
                                className="chat-pin-date mono"
                                data-testid="chat-pin-date"
                                dateTime={pin.updatedAt || pin.pinnedAt}
                              >
                                {formatChatFullDateTime(pin.updatedAt || pin.pinnedAt)}
                              </time>
                            )}
                          </div>
                          {entered?.isLandHolder && (
                            <span style={{ display: 'inline-flex', gap: 4 }}>
                              <button
                                type="button"
                                className="btn btn-xs"
                                disabled={pinBusy}
                                onClick={() => {
                                  setEditingPinId(pin.id);
                                  setEditingPinText(pin.text);
                                }}
                              >
                                <XeroIcon emoji="✏️" size={10} /> Edit
                              </button>
                              <button
                                type="button"
                                className="btn btn-xs btn-danger"
                                disabled={pinBusy}
                                onClick={() => handleDeletePin(pin.id)}
                              >
                                <XeroIcon emoji="🗑️" size={10} /> Remove
                              </button>
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ))
              ) : (
                <div className="chat-board-empty-card is-compact">
                  <XeroIcon emoji="📌" size={18} />
                  <p>
                    {entered?.isLandHolder
                      ? 'Pin an encrypted note below that only in-person visitors on this land can read.'
                      : hasPinsTab
                      ? 'No unlocked pinned notes available yet.'
                      : 'No pinned notes on this land yet.'}
                  </p>
                </div>
              )}
            </div>

            {entered?.isLandHolder && (
              <form onSubmit={handleAddPin} className="chat-board-composer" data-testid="chat-pin-composer-form">
                <div className="chat-composer-pill">
                  <EmojiInput
                    className="input chat-composer-input"
                    data-testid="chat-pin-composer-input"
                    wrapperStyle={{ flex: 1, minWidth: 0 }}
                    value={pinInput}
                    maxLength={500}
                    enterKeyHint="send"
                    autoComplete="off"
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="Pin an encrypted note…"
                    required
                  />
                </div>
                <button
                  className={`chat-board-send-btn ${pinInput.trim() && !pinBusy ? 'is-ready' : ''}`}
                  data-testid="chat-pin-composer-send"
                  type="submit"
                  aria-label="Pin encrypted note"
                  disabled={pinBusy || !pinInput.trim()}
                >
                  <XeroIcon emoji="📌" size={14} />
                </button>
              </form>
            )}
          </div>
        )}

        {/* TAB 3: ACCESS, E2EE SECURITY & ON-SITE CLUE (interactive controls first, read-only info below) */}
        {activeTab === 'access' && (
          <div
            ref={accessPanelRef}
            className="chat-board-panel"
            role="tabpanel"
            data-testid="chat-panel-access"
            onFocusCapture={handleAccessPanelFocusCapture}
          >
            {entered?.board?.hasClue && !roomKeyB64 && (
              <form
                onSubmit={handleUnlockClue}
                className="chat-board-clue-card"
                data-testid="chat-access-clue-unlock-form"
              >
                <div className="chat-board-clue-title">
                  <XeroIcon emoji="🧩" size={14} /> Unlock with On-Site Visual Clue
                </div>
                <div className="chat-board-clue-prompt">&ldquo;{entered.board.cluePrompt}&rdquo;</div>
                <div className="chat-board-inline-row">
                  <input
                    className="input"
                    value={clueInput}
                    onChange={(e) => setClueInput(e.target.value)}
                    placeholder="Answer visible here…"
                    required
                  />
                  <button
                    className={`btn btn-primary${clueBusy ? ' is-spray-pending' : ''}`}
                    type="submit"
                    disabled={clueBusy}
                  >
                    {clueBusy ? (
                      <SprayCanPendingLoader size={14} label="Unlocking…" />
                    ) : (
                      <>
                        <XeroIcon emoji="🔑" size={13} /> Unlock
                      </>
                    )}
                  </button>
                </div>
                {clueError && <div className="chat-board-inline-err">{clueError}</div>}
              </form>
            )}

            {user &&
              (entered?.board?.creatorSub === user.id || entered?.isLandHolder) &&
              roomKeyB64 && (
              <div className="chat-pin-card" data-testid="chat-access-clue-editor-card">
                <div className="chat-board-section-head" style={{ marginBottom: 6 }}>
                  <strong>
                    <XeroIcon emoji="🧩" size={13} /> On-Site Visual Clue (Optional)
                  </strong>
                  <button
                    type="button"
                    className="btn btn-xs"
                    data-testid="chat-access-edit-clue-btn"
                    onClick={() => {
                      setNewCluePrompt(entered.board.cluePrompt || '');
                      setClueEditOpen((o) => !o);
                    }}
                  >
                    {clueEditOpen ? 'Close' : entered.board.hasClue ? 'Edit Clue' : '+ Add Clue'}
                  </button>
                </div>
                {!clueEditOpen && (
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {entered.board.hasClue
                      ? `Active clue: "${entered.board.cluePrompt}"`
                      : 'Add a real-world question so in-person visitors can unlock this chat without waiting.'}
                  </div>
                )}
                {clueEditOpen && (
                  <form onSubmit={handleSaveClue} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                    <EmojiInput
                      className="input"
                      maxLength={140}
                      value={newCluePrompt}
                      onChange={(e) => setNewCluePrompt(e.target.value)}
                      placeholder="Question visible at this location (type : for emojis)"
                    />
                    {newCluePrompt.trim() && (
                      <input
                        className="input"
                        value={newClueAnswer}
                        onChange={(e) => setNewClueAnswer(e.target.value)}
                        placeholder="Exact real-world answer (PBKDF2 hashed locally)"
                        required
                      />
                    )}
                    <button className="btn btn-primary btn-sm" type="submit" disabled={savingClue}>
                      {savingClue ? (
                        <SprayCanPendingLoader size={14} label="Saving…" testId="chat-clue-save-spray-loader" />
                      ) : newCluePrompt.trim() ? (
                        'Save Clue Envelope'
                      ) : (
                        'Disable Clue'
                      )}
                    </button>
                  </form>
                )}
              </div>
            )}

            {user && (
              <div className="chat-pin-card chat-backup-card" data-testid="chat-access-backup-card">
                <div className="chat-board-section-head" style={{ marginBottom: 2 }}>
                  <strong>
                    <XeroIcon emoji="☁️" size={13} /> Cross-Device Chat Key Backup
                  </strong>
                  <span style={{ fontSize: 11, color: keyBackupState.hasBackup ? '#6ee7b7' : 'var(--muted)' }}>
                    {keyBackupState.hasBackup
                      ? `${keyBackupState.backup?.wrapMethod === 'passkey-prf' ? 'Passkey' : 'Recovery PIN'} · ${
                          Number(keyBackupState.backup?.keyCount || 0)
                        } ${Number(keyBackupState.backup?.keyCount || 0) === 1 ? 'key' : 'keys'}`
                      : 'Not backed up'}
                  </span>
                </div>
                <div className="chat-backup-zero-note">
                  Back up your encrypted chat identity &amp; Land keys so a new phone or cleared
                  browser can decrypt all past messages. Everything is encrypted on your phone —
                  SPRAY.LAND never sees your PIN or keys.
                </div>

                {!backupMode && (
                  <div className="chat-backup-actions-row">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="chat-backup-pin-open-btn"
                      disabled={backupBusy}
                      onClick={() => {
                        setBackupError('');
                        setBackupStatusMsg('');
                        setBackupPinInput('');
                        setBackupPinConfirm('');
                        setBackupMode('setup-pin');
                      }}
                    >
                      <XeroIcon emoji="🔐" size={11} />{' '}
                      {keyBackupState.hasBackup ? 'Update PIN Backup' : 'Back Up with PIN'}
                    </button>
                    {isWebAuthnSupported() && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        data-testid="chat-backup-passkey-btn"
                        disabled={backupBusy}
                        onClick={handleSaveBackupWithPasskey}
                      >
                        <XeroIcon emoji="🛡️" size={11} />{' '}
                        {backupBusy ? 'Working…' : 'Back Up with Passkey'}
                      </button>
                    )}
                    {keyBackupState.hasBackup && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        data-testid="chat-backup-restore-open-btn"
                        disabled={backupBusy}
                        onClick={() => {
                          setBackupError('');
                          setBackupStatusMsg('');
                          setBackupPinInput('');
                          if (keyBackupState.backup?.wrapMethod === 'passkey-prf') {
                            handleRestoreBackupWithPasskey();
                          } else {
                            setBackupMode('restore-pin');
                          }
                        }}
                      >
                        <XeroIcon emoji="⬇️" size={11} /> Restore on This Phone
                      </button>
                    )}
                    {keyBackupState.hasBackup && (
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        data-testid="chat-backup-delete-btn"
                        disabled={backupBusy}
                        onClick={handleDeleteCloudBackup}
                      >
                        <XeroIcon emoji="🗑️" size={11} /> Remove
                      </button>
                    )}
                  </div>
                )}

                {backupMode === 'setup-pin' && (
                  <form
                    onSubmit={handleSaveBackupWithPin}
                    data-testid="chat-backup-setup-form"
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <input
                      type="password"
                      className="input"
                      data-testid="chat-backup-pin-input"
                      value={backupPinInput}
                      onChange={(e) => setBackupPinInput(e.target.value)}
                      placeholder={`Recovery PIN or passphrase (${CHAT_BACKUP_MIN_PIN_LEN}+ chars)`}
                      autoComplete="new-password"
                      required
                    />
                    <input
                      type="password"
                      className="input"
                      data-testid="chat-backup-pin-confirm-input"
                      value={backupPinConfirm}
                      onChange={(e) => setBackupPinConfirm(e.target.value)}
                      placeholder="Confirm Recovery PIN or passphrase"
                      autoComplete="new-password"
                      required
                    />
                    <div className="chat-backup-actions-row">
                      <button
                        type="submit"
                        className="btn btn-xs btn-primary"
                        data-testid="chat-backup-pin-save-btn"
                        disabled={backupBusy}
                      >
                        {backupBusy ? 'Encrypting…' : 'Save Encrypted Backup'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          setBackupMode('');
                          setBackupError('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {backupMode === 'restore-pin' && (
                  <form
                    onSubmit={handleRestoreBackupWithPin}
                    data-testid="chat-backup-access-restore-form"
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <input
                      type="password"
                      className="input"
                      data-testid="chat-backup-access-restore-pin"
                      value={backupPinInput}
                      onChange={(e) => setBackupPinInput(e.target.value)}
                      placeholder="Enter your Recovery PIN or passphrase"
                      autoComplete="off"
                      required
                    />
                    <div className="chat-backup-actions-row">
                      <button
                        type="submit"
                        className="btn btn-xs btn-primary"
                        data-testid="chat-backup-access-restore-submit"
                        disabled={backupBusy || !backupPinInput.trim()}
                      >
                        {backupBusy ? 'Restoring…' : 'Restore Keys'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          setBackupMode('');
                          setBackupError('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {backupError && <div className="chat-board-inline-err">{backupError}</div>}
                {backupStatusMsg && <div className="chat-backup-status-ok">{backupStatusMsg}</div>}
              </div>
            )}

            <div className="chat-access-grid" data-testid="chat-access-details-grid">
              {creatorProfileHref && (
                <div className="chat-access-stat">
                  <span className="chat-access-label">Land Holder</span>
                  <div className="chat-access-val">
                    {renderProfileBadgeLink(creatorUserObj, {
                      fallback: 'Land Holder',
                      size: 'xs',
                      testId: 'chat-access-holder-link'
                    })}
                  </div>
                </div>
              )}
              <div className="chat-access-stat" data-testid="chat-access-policy-stat">
                <span className="chat-access-label">Chat Access</span>
                <strong className="chat-access-val">
                  {formatLandChatAccessModeLabel(entered?.chatAccessMode)}
                </strong>
              </div>
              {entered?.chatAllowAgents !== undefined && (
                <div className="chat-access-stat" data-testid="chat-access-agents-stat">
                  <span className="chat-access-label">Paired Agents</span>
                  <strong className="chat-access-val">
                    {entered.chatAllowAgents ? '🤖 Allowed' : '🚫 Humans Only'}
                  </strong>
                </div>
              )}
              {entered?.viewerChatRole && (
                <div className="chat-access-stat" data-testid="chat-access-role-stat">
                  <span className="chat-access-label">Your Access</span>
                  <strong className="chat-access-val">
                    {entered.viewerChatRole === 'land_holder'
                      ? '👑 Land Holder'
                      : entered.viewerChatRole === 'contributor'
                      ? '🎨 Land Contributor'
                      : entered.viewerChatRole === 'whitelisted'
                      ? '✅ Whitelisted'
                      : '📍 On-Site Visitor'}
                  </strong>
                </div>
              )}
              <div className="chat-access-stat">
                <span className="chat-access-label">Room Key Status</span>
                <strong className="chat-access-val">
                  {isUnlocked ? '🔓 Unlocked on Device' : '🔒 Awaiting Unlock'}
                </strong>
              </div>
              <div className="chat-access-stat">
                <span className="chat-access-label">Sight Proximity</span>
                <strong className="chat-access-val">{distLabel}</strong>
              </div>
              <div className="chat-access-stat">
                <span className="chat-access-label">Encryption</span>
                <strong className="chat-access-val">AES-256-GCM · Epoch {entered?.board?.keyEpoch || 1}</strong>
              </div>
              {identity && (
                <div className="chat-access-stat">
                  <span className="chat-access-label">Device Fingerprint</span>
                  <strong className="chat-access-val mono">{identity.pubFingerprint}</strong>
                </div>
              )}
            </div>

            {(sculpture.landDescription || sculpture.description) && (
              <div className="chat-pin-card">
                <span className="chat-access-label">Land Description</span>
                <div style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.4 }}>
                  {sculpture.landDescription || sculpture.description}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
