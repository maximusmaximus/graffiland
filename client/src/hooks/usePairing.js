import { useCallback, useEffect, useRef, useState } from 'react';
import { api, API_BASE } from '../utils/api.js';
import { getWsUrl } from '../utils/device.js';
import { buildApprovalToastCopyActions, copyToClipboard } from '../utils/clipboard.js';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError,
  notifyPendingRequestResolved,
  startSlowPendingTimer,
  subscribePendingRequestResolved
} from '../utils/pendingRequestSync.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { recordUserAction } from '../utils/userHistory.js';

/**
 * Manages desktop WebSocket live-mirror pairing, robust MCP agent pairing lifecycle,
 * real-time mobile signature notifications, and delegated publish polling.
 */
export function usePairing({
  user,
  voxels,
  voxelsRef,
  rawOrientationRef,
  yawOffsetRef,
  showTemporaryHint,
  onOpenLogin,
  onDesktopCommand,
  onDelegatedPublishExecuted,
  onSignatureExecuted = null,
  onConnectionStateChange = null,
  onNavigateToLand = null
}) {
  const wsRef = useRef(null);
  const onDesktopCommandRef = useRef(onDesktopCommand);
  const onDelegatedPublishRef = useRef(onDelegatedPublishExecuted);
  const onSignatureExecutedRef = useRef(onSignatureExecuted);
  const showHintRef = useRef(showTemporaryHint);
  const onConnectionStateChangeRef = useRef(onConnectionStateChange);
  const onNavigateToLandRef = useRef(onNavigateToLand);
  const activePairCodeRef = useRef('');
  const hadDisconnectRef = useRef(false);
  const reconnectTimerRef = useRef(null);
  const pairPingTimerRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const unmountedRef = useRef(false);

  useEffect(() => {
    onDesktopCommandRef.current = onDesktopCommand;
    onDelegatedPublishRef.current = onDelegatedPublishExecuted;
    onSignatureExecutedRef.current = onSignatureExecuted;
    showHintRef.current = showTemporaryHint;
    onConnectionStateChangeRef.current = onConnectionStateChange;
    onNavigateToLandRef.current = onNavigateToLand;
  }, [
    onDesktopCommand,
    onDelegatedPublishExecuted,
    onSignatureExecuted,
    showTemporaryHint,
    onConnectionStateChange,
    onNavigateToLand
  ]);

  const [pairOpen, setPairOpen] = useState(false);
  const [pairCodeInput, setPairCodeInput] = useState(() => {
    if (typeof window === 'undefined') return '';
    const p = new URLSearchParams(window.location.search).get('pair') || '';
    return p.toUpperCase();
  });
  const [pairedCode, setPairedCode] = useState('');
  const [pairError, setPairError] = useState('');

  const [mcpPairingsState, setMcpPairingsState] = useState({
    mcpActive: false,
    activePairing: null,
    latestPairing: null,
    needsRepair: false,
    expiringSoon: false,
    repairReason: '',
    pairings: []
  });
  const [mcpPairBusy, setMcpPairBusy] = useState(false);
  const [mcpPairNotice, setMcpPairNotice] = useState('');
  const [repairNotice, setRepairNotice] = useState(null);
  const notifiedRepairKeysRef = useRef(new Set());
  const [pendingSignatures, setPendingSignatures] = useState([]);
  const [pendingSignaturesLoaded, setPendingSignaturesLoaded] = useState(false);
  const [signatureHistory, setSignatureHistory] = useState([]);
  const [pendingSigBusyId, setPendingSigBusyId] = useState('');
  const [pendingSigBusyAction, setPendingSigBusyAction] = useState('');
  const [pendingSigSlowId, setPendingSigSlowId] = useState('');
  const [pendingSigErrors, setPendingSigErrors] = useState({});
  const [agentPublishPrompt, setAgentPublishPrompt] = useState(null);

  useEffect(() => {
    return subscribePendingRequestResolved(({ requestId }) => {
      setPendingSignatures((prev) =>
        prev.some((r) => r?.id === requestId) ? prev.filter((r) => r?.id !== requestId) : prev
      );
    });
  }, []);

  useEffect(() => {
    if (wsRef.current?.readyState === 1 && pairedCode) {
      wsRef.current.send(JSON.stringify({ type: 'voxels_sync', voxels }));
    }
  }, [voxels, pairedCode]);

  const refreshMcpPairings = useCallback(async () => {
    if (!user?.id) {
      setMcpPairingsState({
        mcpActive: false,
        activePairing: null,
        latestPairing: null,
        needsRepair: false,
        expiringSoon: false,
        repairReason: '',
        pairings: []
      });
      return null;
    }
    try {
      const res = await api.listMcpPairings();
      setMcpPairingsState(res);
      if (res?.needsRepair || res?.expiringSoon) {
        const code = res.latestPairing?.code || res.activePairing?.code || '';
        const reason = res.needsRepair ? res.repairReason || 'expired' : 'expiring_soon';
        const dedupeKey = `mcp:${reason}:${code}`;
        const msg =
          reason === 'expiring_soon'
            ? `Your AI agent pairing (${code || 'MCP'}) expires soon — re-pair to stay connected.`
            : `Your AI agent pairing (${code || 'MCP'}) ${
                reason === 'disconnected' ? 'was disconnected' : 'expired'
              } — tap Pair to re-pair.`;
        setRepairNotice((prev) =>
          prev && prev.kind === 'desktop' ? prev : { kind: 'mcp', reason, code, message: msg }
        );
        if (!notifiedRepairKeysRef.current.has(dedupeKey)) {
          notifiedRepairKeysRef.current.add(dedupeKey);
          notifySettingsSaved(`🔗 Re-pair needed: ${msg}`, { tone: 'warning', durationMs: 6000 });
          showHintRef.current?.(`🔗 ${msg}`);
        }
      } else if (res?.mcpActive) {
        setRepairNotice((prev) => (prev?.kind === 'mcp' ? null : prev));
      }
      return res;
    } catch {
      return null;
    }
  }, [user?.id]);

  const mcpWsConnectedRef = useRef(false);

  const refreshPendingSignatures = useCallback(
    async ({ includeHistory = false } = {}) => {
      if (!user?.id) {
        setPendingSignatures([]);
        setSignatureHistory([]);
        setPendingSignaturesLoaded(true);
        return [];
      }
      try {
        const res = await api.listPendingSignatures({ includeHistory });
        const list = res.requests || [];
        setPendingSignatures(list);
        setPendingSignaturesLoaded(true);
        if (Array.isArray(res.history)) {
          setSignatureHistory(res.history);
        }
        return list;
      } catch {
        return [];
      }
    },
    [user?.id]
  );

  useEffect(() => {
    setPendingSignaturesLoaded(false);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setMcpPairingsState({ mcpActive: false, activePairing: null, pairings: [] });
      setPendingSignatures([]);
      setSignatureHistory([]);
      return undefined;
    }
    refreshMcpPairings();
    refreshPendingSignatures({ includeHistory: true });
    let timer = null;
    let disposed = false;

    const scheduleNext = () => {
      if (disposed) return;
      clearTimeout(timer);
      // When the live MCP WebSocket is connected, fall back to a light 25s safety poll;
      // when offline, poll every 10s (paused automatically while the tab is hidden).
      const delayMs = mcpWsConnectedRef.current ? 25000 : 10000;
      timer = setTimeout(async () => {
        if (disposed) return;
        const isHidden =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!isHidden) {
          await Promise.all([
            refreshMcpPairings(),
            refreshPendingSignatures({ includeHistory: false })
          ]);
        }
        scheduleNext();
      }, delayMs);
    };
    scheduleNext();

    const onVisibility = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshMcpPairings();
        refreshPendingSignatures({ includeHistory: false });
        scheduleNext();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [user?.id, refreshMcpPairings, refreshPendingSignatures]);

  useEffect(() => {
    const activeCode = mcpPairingsState.activePairing?.code;
    if (!user?.id || !activeCode) return undefined;

    let closed = false;
    let ws = null;
    let retryTimer = null;
    let pingTimer = null;

    const openMcpSocket = () => {
      if (closed) return;
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
      try {
        const nextWs = new WebSocket(getWsUrl());
        ws = nextWs;
        nextWs.onopen = () => {
          if (closed || ws !== nextWs) return;
          mcpWsConnectedRef.current = true;
          nextWs.send(JSON.stringify({ type: 'subscribe_mcp', pairingCode: activeCode }));
          clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (!closed && ws === nextWs && nextWs.readyState === 1) {
              try {
                nextWs.send(JSON.stringify({ type: 'ping' }));
              } catch {
                // ignore
              }
            }
          }, 20000);
        };
        nextWs.onmessage = (ev) => {
          if (closed || ws !== nextWs) return;
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'pong') return;
            if (msg.type === 'signature_request') {
              refreshPendingSignatures();
              showHintRef.current?.(
                `🔔 Agent requests signature for ${msg.request?.parcelId || 'your land'}`
              );
            }
          } catch {
            // ignore malformed frames
          }
        };
        nextWs.onclose = () => {
          if (closed || ws !== nextWs) return;
          mcpWsConnectedRef.current = false;
          clearInterval(pingTimer);
          pingTimer = null;
          ws = null;
          if (
            typeof navigator !== 'undefined' &&
            navigator.onLine === false
          ) {
            return;
          }
          clearTimeout(retryTimer);
          retryTimer = setTimeout(openMcpSocket, 3500);
        };
      } catch {
        // fallback to polling
      }
    };

    const onReconnectEvent = () => {
      if (closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      openMcpSocket();
    };

    openMcpSocket();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onReconnectEvent);
      window.addEventListener('pageshow', onReconnectEvent);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onReconnectEvent);
    }
    return () => {
      closed = true;
      mcpWsConnectedRef.current = false;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onReconnectEvent);
        window.removeEventListener('pageshow', onReconnectEvent);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onReconnectEvent);
      }
      try {
        if (ws) {
          ws.onclose = null;
          ws.onmessage = null;
          ws.close();
        }
      } catch {
        // ignore
      }
    };
  }, [user?.id, mcpPairingsState.activePairing?.code, refreshPendingSignatures]);

  useEffect(() => {
    const reqId = agentPublishPrompt?.requestId;
    if (!reqId) return undefined;
    let cancelled = false;
    const poll = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const res = await api.getSignatureRequest(reqId, agentPublishPrompt.pairingCode);
        const reqObj = res?.request;
        if (!cancelled && reqObj?.status === 'executed' && reqObj?.result?.sculpture) {
          setAgentPublishPrompt(null);
          refreshPendingSignatures();
          onDelegatedPublishRef.current?.(reqObj.result);
        }
      } catch {
        // keep polling
      }
    };
    const timer = setInterval(poll, 22000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [agentPublishPrompt?.requestId, agentPublishPrompt?.pairingCode, refreshPendingSignatures]);

  const connectPairCode = useCallback(
    (codeToJoin, { isReconnect = false } = {}) => {
      const clean = String(codeToJoin || '').trim().toUpperCase();
      if (!clean) return;
      setPairError('');
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      clearInterval(pairPingTimerRef.current);
      pairPingTimerRef.current = null;
      activePairCodeRef.current = clean;

      const prevWs = wsRef.current;
      if (prevWs) {
        prevWs.onopen = null;
        prevWs.onmessage = null;
        prevWs.onclose = null;
        prevWs.onerror = null;
        try {
          prevWs.close();
        } catch {
          // ignore
        }
      }

      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws || unmountedRef.current) return;
        ws.send(JSON.stringify({ type: 'join_pair', code: clean }));
        clearInterval(pairPingTimerRef.current);
        pairPingTimerRef.current = setInterval(() => {
          if (wsRef.current === ws && !unmountedRef.current && ws.readyState === 1) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 20000);
      };

      ws.onmessage = (ev) => {
        if (wsRef.current !== ws || unmountedRef.current) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'pong' || msg.type === 'desktop_reconnecting') return;
          if (msg.type === 'pair_connected') {
            reconnectAttemptRef.current = 0;
            const status = isReconnect || hadDisconnectRef.current ? 'reconnected' : 'connected';
            hadDisconnectRef.current = false;
            activePairCodeRef.current = msg.code || clean;
            setPairedCode(msg.code);
            setPairOpen(false);
            setRepairNotice((prev) => (prev?.kind === 'desktop' ? null : prev));
            ws.send(JSON.stringify({ type: 'voxels_sync', voxels: voxelsRef.current }));
            onConnectionStateChangeRef.current?.({
              kind: 'desktop',
              status,
              code: msg.code || clean
            });
          } else if (msg.type === 'pair_error') {
            activePairCodeRef.current = '';
            setPairError(msg.error);
            const errMsg = msg.error || 'Desktop pairing code expired or invalid — please re-pair.';
            setRepairNotice({
              kind: 'desktop',
              reason: 'pair_error',
              code: clean,
              message: `${errMsg} Scan a fresh QR code on Desktop to re-pair.`
            });
            notifySettingsSaved(`🔗 Re-pair needed: ${errMsg}`, { tone: 'warning', durationMs: 6000 });
            showHintRef.current?.(`🔗 ${errMsg}`);
          } else if (msg.type === 'pair_ended') {
            activePairCodeRef.current = '';
            hadDisconnectRef.current = true;
            setPairedCode('');
            const endedMsg = 'Desktop pairing ended — scan QR or enter a new code to re-pair.';
            setRepairNotice({
              kind: 'desktop',
              reason: 'pair_ended',
              code: clean,
              message: endedMsg
            });
            notifySettingsSaved(`🔗 ${endedMsg}`, { tone: 'warning', durationMs: 6000 });
            showHintRef.current?.(`🔗 ${endedMsg}`);
            onConnectionStateChangeRef.current?.({
              kind: 'desktop',
              status: 'ended',
              code: clean
            });
          } else if (msg.type === 'desktop_command') {
            if (msg.action === 'recenter' && rawOrientationRef.current) {
              yawOffsetRef.current = rawOrientationRef.current.alpha;
            } else {
              onDesktopCommandRef.current?.(msg);
            }
          }
        } catch {
          // ignore malformed
        }
      };

      ws.onclose = () => {
        if (wsRef.current !== ws || unmountedRef.current) return;
        clearInterval(pairPingTimerRef.current);
        pairPingTimerRef.current = null;
        wsRef.current = null;
        setPairedCode('');
        hadDisconnectRef.current = true;
        onConnectionStateChangeRef.current?.({
          kind: 'desktop',
          status: 'disconnected',
          code: clean,
          unexpected: Boolean(activePairCodeRef.current === clean)
        });
        if (activePairCodeRef.current === clean) {
          const delays = [1500, 3000, 5000, 10000, 15000, 20000];
          const delay = delays[reconnectAttemptRef.current];
          if (
            delay != null &&
            (typeof navigator === 'undefined' || navigator.onLine !== false) &&
            (typeof document === 'undefined' || document.visibilityState !== 'hidden')
          ) {
            reconnectAttemptRef.current += 1;
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = setTimeout(() => {
              if (!unmountedRef.current && activePairCodeRef.current === clean) {
                connectPairCode(clean, { isReconnect: true });
              }
            }, delay);
          } else if (delay == null) {
            const lostMsg = 'Desktop live pairing lost — scan QR or enter a new code to re-pair.';
            setRepairNotice({
              kind: 'desktop',
              reason: 'reconnect_failed',
              code: clean,
              message: lostMsg
            });
            notifySettingsSaved(`🔗 ${lostMsg}`, { tone: 'warning', durationMs: 6000 });
            showHintRef.current?.(`🔗 ${lostMsg}`);
          }
        }
      };
    },
    [rawOrientationRef, voxelsRef, yawOffsetRef]
  );

  useEffect(() => {
    unmountedRef.current = false;
    const urlPair = typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('pair') || '').toUpperCase()
      : '';
    if (urlPair && urlPair.length === 6) {
      connectPairCode(urlPair);
    }

    const tryAutoReconnect = () => {
      if (unmountedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const code = activePairCodeRef.current;
      if (!code) return;
      const state = wsRef.current?.readyState;
      if (state === 0 || state === 1) return;
      reconnectAttemptRef.current = 0;
      connectPairCode(code, { isReconnect: true });
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', tryAutoReconnect);
      window.addEventListener('pageshow', tryAutoReconnect);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', tryAutoReconnect);
    }

    return () => {
      unmountedRef.current = true;
      clearTimeout(reconnectTimerRef.current);
      clearInterval(pairPingTimerRef.current);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', tryAutoReconnect);
        window.removeEventListener('pageshow', tryAutoReconnect);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', tryAutoReconnect);
      }
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [connectPairCode]);

  const handleCreateMcpPairing = useCallback(async () => {
    if (!user) {
      onOpenLogin?.();
      return;
    }
    setMcpPairBusy(true);
    setMcpPairNotice('');
    try {
      const res = await api.createMcpPairing({ apiOrigin: API_BASE || window.location.origin });
      await refreshMcpPairings();
      const copied = res.ownerPrompt ? await copyToClipboard(res.ownerPrompt) : false;
      setRepairNotice((prev) => (prev?.kind === 'mcp' ? null : prev));
      setMcpPairNotice(
        `Generated ${res.pairing?.code}${copied ? ' & copied full Owner MCP Prompt!' : ''}`
      );
      const status = hadDisconnectRef.current ? 'reconnected' : 'connected';
      hadDisconnectRef.current = false;
      onConnectionStateChangeRef.current?.({
        kind: 'mcp',
        status,
        code: res.pairing?.code || ''
      });
    } catch (err) {
      setMcpPairNotice(err.message || 'Failed to generate pairing code');
    } finally {
      setMcpPairBusy(false);
    }
  }, [user, onOpenLogin, refreshMcpPairings]);

  const handleDisconnectMcpPairing = useCallback(
    async (code) => {
      setMcpPairBusy(true);
      setMcpPairNotice('');
      try {
        await api.disconnectMcpPairing(code);
        await refreshMcpPairings();
        hadDisconnectRef.current = true;
        setMcpPairNotice('Disconnected MCP pairing — MCP service is now inactive.');
        onConnectionStateChangeRef.current?.({
          kind: 'mcp',
          status: 'disconnected',
          code: code || '',
          manual: true
        });
      } catch (err) {
        setMcpPairNotice(err.message || 'Disconnect failed');
      } finally {
        setMcpPairBusy(false);
      }
    },
    [refreshMcpPairings]
  );

  const disconnectDesktopPair = useCallback(() => {
    clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    clearInterval(pairPingTimerRef.current);
    pairPingTimerRef.current = null;
    const prevCode = activePairCodeRef.current;
    activePairCodeRef.current = '';
    hadDisconnectRef.current = true;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    setPairedCode('');
    setPairError('');
    onConnectionStateChangeRef.current?.({
      kind: 'desktop',
      status: 'disconnected',
      code: prevCode,
      manual: true
    });
  }, []);

  const handleMobileSignPending = useCallback(
    async (reqItem, options = {}) => {
      if (!reqItem?.id) return;
      const autoFitScale = Boolean(options?.autoFitScale);
      const overrideScale = options?.overrideScale ?? null;
      const retargetParcelId = String(options?.targetParcelId || '').trim();
      setPendingSigBusyId(reqItem.id);
      setPendingSigBusyAction('approve');
      setPendingSigSlowId('');
      setPendingSigErrors((prev) => {
        if (!prev[reqItem.id]) return prev;
        const next = { ...prev };
        delete next[reqItem.id];
        return next;
      });
      try {
        let extSig = '';
        if (
          !autoFitScale &&
          !overrideScale &&
          !retargetParcelId &&
          user?.walletAddress &&
          reqItem.ownerAddress &&
          user.walletAddress.toLowerCase() !== reqItem.ownerAddress.toLowerCase() &&
          typeof window !== 'undefined' &&
          window.ethereum
        ) {
          extSig = await window.ethereum.request({
            method: 'personal_sign',
            params: [reqItem.canonicalMessage, reqItem.ownerAddress]
          });
        }
        const payload = {
          ...(extSig ? { signature: extSig } : {}),
          ...(autoFitScale ? { autoFitScale: true } : {}),
          ...(overrideScale ? { overrideScale } : {}),
          ...(retargetParcelId ? { targetParcelId: retargetParcelId } : {})
        };
        const res = await api.mobileSignRequest(reqItem.id, payload);
        if (res?.notification?.id && typeof api.markNotificationsRead === 'function') {
          api.markNotificationsRead({ ids: [res.notification.id] }).catch(() => {});
        }
        const targetParcelId = String(
          res?.result?.sculpture?.parcelId ||
            res?.result?.parcel?.parcelId ||
            res?.request?.parcelId ||
            reqItem.parcelId ||
            ''
        ).trim();
        const supersededIds = Array.isArray(res?.supersededRequestIds)
          ? res.supersededRequestIds
          : Array.isArray(res?.result?.supersededRequestIds)
          ? res.result.supersededRequestIds
          : [];
        const clearedIds = new Set([reqItem.id, ...supersededIds]);
        setPendingSignatures((prev) => prev.filter((r) => !clearedIds.has(r?.id)));
        notifyPendingRequestResolved({
          requestId: reqItem.id,
          outcome: 'approved',
          parcelId: targetParcelId,
          sculptureId: String(res?.result?.sculpture?.id || reqItem.sculptureId || '').trim(),
          notificationId: String(res?.notification?.id || '').trim(),
          supersededRequestIds: supersededIds,
          result: res
        });
        refreshPendingSignatures({ includeHistory: true }).catch(() => {});
        onSignatureExecutedRef.current?.(res, reqItem);
        const resolvedAction = String(res?.request?.action || reqItem?.action || '')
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
        const label =
          reqItem.summaryTitle ||
          String(reqItem.action || 'land action').replace(/_/g, ' ');
        const landLabel =
          reqItem.landDisplayName || reqItem.parcelName || targetParcelId || 'your land';
        const fitSuffix = res?.autoFittedScale ? ` (auto-fitted to ${res.autoFittedScale}×)` : '';
        const alreadyRemoved = Boolean(
          res?.result?.alreadyDeleted || res?.result?.alreadyErased
        );
        const alreadyPublished = Boolean(res?.result?.alreadyPublished);
        const msg = isDeleteOrErase
          ? alreadyRemoved
            ? `Already removed — cleared ${label} on ${landLabel}.`
            : `Approved ${label} on ${landLabel}!`
          : alreadyPublished
          ? `Already published — cleared duplicate alert for ${label} on ${landLabel}.`
          : isMintAction
          ? `Approved & minted ${label}${fitSuffix} on ${landLabel}!`
          : `Approved ${label}${fitSuffix} on ${landLabel}!`;
        const toastTitle = isDeleteOrErase
          ? resolvedAction === 'erase_land'
            ? 'Land Erased'
            : 'Artwork Removed'
          : alreadyPublished
          ? 'Duplicate Alert Cleared'
          : isMintAction
          ? 'Model Approved & Live'
          : 'Request Approved';
        if (user?.id) {
          const reqIsAi =
            String(reqItem?.agentName || '').trim().toLowerCase() !== 'mobile-delegated-publish' &&
            (String(reqItem?.requestedBy || '').toLowerCase() === 'agent' ||
              Boolean(reqItem?.pairingCode) ||
              Boolean(reqItem?.agentName));
          recordUserAction(user.id, {
            type: 'approve_land_tx',
            icon: '✅',
            title: `Approved ${label}${fitSuffix}`,
            detail: landLabel,
            isAiPlaced: reqIsAi,
            collaboratorUsername: user?.username || '',
            collaboratorHandle: user?.username ? `@${user.username}` : '',
            showAgentName: Boolean(user?.showAgentNames && reqItem?.agentName),
            agentName: user?.showAgentNames ? String(reqItem?.agentName || '').trim() : '',
            parcelId: targetParcelId,
            sculptureId: res?.result?.sculpture?.id || reqItem.sculptureId || '',
            linkLabel: 'Land'
          });
        }
        const approvedCopyActions = buildApprovalToastCopyActions([
          {
            action: reqItem?.action || res?.request?.action || '',
            parcelId: targetParcelId,
            landTitle: reqItem.landDisplayName || reqItem.parcelName || '',
            sculptureId: res?.result?.sculpture?.id || reqItem.sculptureId || '',
            title: label
          }
        ]);
        notifySettingsSaved(msg, {
          tone: 'success',
          title: toastTitle,
          durationMs: 7000,
          ...(targetParcelId && onNavigateToLandRef.current
            ? {
                actionLabel: 'Go to Land',
                actionEmoji: '🗺️',
                actionIconOnly: true,
                actionAriaLabel: 'Go to Land',
                onAction: () => onNavigateToLandRef.current?.(targetParcelId)
              }
            : {}),
          ...(approvedCopyActions.length > 0 ? { extraActions: approvedCopyActions } : {})
        });
        showHintRef.current?.(msg);
        return res;
      } catch (err) {
        if (isStaleResolvedSignatureError(err)) {
          const clearedMsg = formatStaleSignatureClearedMessage(err);
          setPendingSignatures((prev) => prev.filter((r) => r?.id !== reqItem.id));
          notifyPendingRequestResolved({
            requestId: reqItem.id,
            outcome: 'rejected',
            parcelId: reqItem.parcelId || ''
          });
          notifySettingsSaved(clearedMsg);
          showHintRef.current?.(clearedMsg);
          refreshPendingSignatures({ includeHistory: true }).catch(() => {});
          return { ok: true, staleCleared: true };
        }
        const errMsg = err?.message || 'Could not sign request';
        const maxSafe = Number(err?.data?.maxSafeScale ?? err?.data?.suggestedScale ?? 0);
        setPendingSigErrors((prev) => ({
          ...prev,
          [reqItem.id]: {
            message: errMsg,
            code: String(err?.data?.code || ''),
            maxSafeScale: Number.isFinite(maxSafe) && maxSafe > 0 ? maxSafe : null,
            conflictingParcelId: String(err?.data?.conflictingParcelId || '').trim() || null,
            conflictingLandName: String(err?.data?.conflictingLandName || '').trim() || null
          }
        }));
        notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 6500 });
        showHintRef.current?.(errMsg);
      } finally {
        setPendingSigBusyId('');
        setPendingSigBusyAction('');
        setPendingSigSlowId('');
      }
    },
    [user?.id, user?.username, user?.showAgentNames, user?.walletAddress, refreshPendingSignatures]
  );

  const handleMobileRejectPending = useCallback(
    async (reqId) => {
      if (!reqId) return;
      setPendingSigBusyId(reqId);
      setPendingSigBusyAction('reject');
      setPendingSigSlowId('');
      const cancelSlowTimer = startSlowPendingTimer(() => {
        setPendingSigSlowId(reqId);
      });
      setPendingSigErrors((prev) => {
        if (!prev[reqId]) return prev;
        const next = { ...prev };
        delete next[reqId];
        return next;
      });
      try {
        await api.rejectSignatureRequest(reqId);
        setPendingSignatures((prev) => prev.filter((r) => r?.id !== reqId));
        notifyPendingRequestResolved({
          requestId: reqId,
          outcome: 'rejected'
        });
        notifySettingsSaved('Signature request rejected.');
        showHintRef.current?.('Signature request rejected.');
        refreshPendingSignatures({ includeHistory: true }).catch(() => {});
      } catch (err) {
        if (isStaleResolvedSignatureError(err)) {
          const clearedMsg = formatStaleSignatureClearedMessage(err);
          setPendingSignatures((prev) => prev.filter((r) => r?.id !== reqId));
          notifyPendingRequestResolved({ requestId: reqId, outcome: 'rejected' });
          notifySettingsSaved(clearedMsg);
          showHintRef.current?.(clearedMsg);
          refreshPendingSignatures({ includeHistory: true }).catch(() => {});
          return;
        }
        const errMsg = err?.message || 'Could not reject request';
        setPendingSigErrors((prev) => ({
          ...prev,
          [reqId]: { message: errMsg, code: String(err?.data?.code || ''), maxSafeScale: null }
        }));
        notifySettingsSaved(`⚠️ ${errMsg}`, { tone: 'error', durationMs: 5500 });
        showHintRef.current?.(errMsg);
      } finally {
        cancelSlowTimer();
        setPendingSigBusyId('');
        setPendingSigBusyAction('');
        setPendingSigSlowId('');
      }
    },
    [refreshPendingSignatures]
  );

  return {
    wsRef,
    pairOpen,
    setPairOpen,
    pairCodeInput,
    setPairCodeInput,
    pairedCode,
    pairError,
    connectPairCode,
    disconnectDesktopPair,
    mcpPairingsState,
    mcpPairBusy,
    mcpPairNotice,
    setMcpPairNotice,
    repairNotice,
    dismissRepairNotice: () => setRepairNotice(null),
    refreshMcpPairings,
    handleCreateMcpPairing,
    handleDisconnectMcpPairing,
    pendingSignatures,
    pendingSignaturesLoaded,
    signatureHistory,
    pendingSigBusyId,
    pendingSigBusyAction,
    pendingSigSlowId,
    pendingSigErrors,
    refreshPendingSignatures,
    handleMobileSignPending,
    handleMobileRejectPending,
    agentPublishPrompt,
    setAgentPublishPrompt
  };
}
