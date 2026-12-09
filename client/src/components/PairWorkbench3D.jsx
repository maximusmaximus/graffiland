import QRCode from 'qrcode';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BLOCK_SIZE_PRESETS,
  STANDARD_COLOR_PRESETS
} from '../../../shared/voxelStroke.mjs';
import { copyToClipboard } from '../utils/clipboard.js';
import { getMobileLaunchUrl, getWsUrl } from '../utils/device.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import SculptureViewer3D from './SculptureViewer3D.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const PAIR_VOXELS_STORAGE_KEY = 'graffiland_last_pair_voxels_v1';
const DESKTOP_PAIR_CODE_SESSION_KEY = 'graffiland_desktop_pair_code_v1';
const WS_PING_INTERVAL_MS = 20000;
const MOBILE_DISCONNECT_GRACE_MS = 12000;

function loadSavedPairVoxels() {
  try {
    const raw = localStorage.getItem(PAIR_VOXELS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadSavedDesktopPairCode() {
  try {
    const raw = sessionStorage.getItem(DESKTOP_PAIR_CODE_SESSION_KEY) || '';
    const clean = raw.trim().toUpperCase();
    return /^[A-Z2-9]{6}$/.test(clean) ? clean : '';
  } catch {
    return '';
  }
}

function saveDesktopPairCode(code) {
  try {
    if (code && /^[A-Z2-9]{6}$/.test(code)) {
      sessionStorage.setItem(DESKTOP_PAIR_CODE_SESSION_KEY, code);
    } else {
      sessionStorage.removeItem(DESKTOP_PAIR_CODE_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export default function PairWorkbench3D({
  inModal = false,
  mode = 'phone-only', // 'phone-only' | 'live-view' | 'full'
  onPhonePairedChange = null,
  onOpenPairing = null
}) {
  const wsRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const pingTimerRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const disconnectGraceTimerRef = useRef(null);
  const unmountedRef = useRef(false);
  const onPhonePairedChangeRef = useRef(onPhonePairedChange);
  onPhonePairedChangeRef.current = onPhonePairedChange;
  const [pairCode, setPairCode] = useState(() => loadSavedDesktopPairCode());
  const pairCodeRef = useRef(pairCode);
  pairCodeRef.current = pairCode;
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [mobileConnected, setMobileConnected] = useState(false);
  const [needsPhoneRepair, setNeedsPhoneRepair] = useState(false);
  const phoneWasConnectedRef = useRef(false);
  const [liveVoxels, setLiveVoxels] = useState(() => loadSavedPairVoxels());
  const [restoredFromLastSession, setRestoredFromLastSession] = useState(
    () => loadSavedPairVoxels().length > 0
  );
  const [hasClearedBackup, setHasClearedBackup] = useState(false);
  const [liveCursor, setLiveCursor] = useState(null);
  const [liveQuaternion, setLiveQuaternion] = useState(null);
  const [mobileState, setMobileState] = useState({
    mode: 'draw',
    tool: 'brush',
    color: '#00f5d4',
    blockSize: 1
  });
  const [pairNotice, setPairNotice] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const copiedTimerRef = useRef(null);
  const [showRemoteControls, setShowRemoteControls] = useState(false);
  const [liveViewFullscreen, setLiveViewFullscreen] = useState(false);
  const mobileLaunchUrl = useMemo(() => getMobileLaunchUrl(pairCode), [pairCode]);

  useEffect(() => {
    if (!liveViewFullscreen) return undefined;
    const handleKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setLiveViewFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [liveViewFullscreen]);

  const handleCopyPairCode = useCallback(async () => {
    if (!pairCode) return;
    await copyToClipboard(pairCode);
    setCopiedCode(true);
    clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopiedCode(false), 1800);
  }, [pairCode]);

  const startSession = useCallback(({ forceNew = false } = {}) => {
    clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    clearInterval(pingTimerRef.current);
    pingTimerRef.current = null;
    clearTimeout(disconnectGraceTimerRef.current);
    disconnectGraceTimerRef.current = null;

    if (forceNew) {
      reconnectAttemptRef.current = 0;
      const oldCode = pairCodeRef.current;
      if (wsRef.current?.readyState === 1 && oldCode) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'end_pair', code: oldCode }));
        } catch {
          // ignore
        }
      }
      saveDesktopPairCode('');
      pairCodeRef.current = '';
      setPairCode('');
      setQrDataUrl('');
      setMobileConnected(false);
      setNeedsPhoneRepair(false);
      phoneWasConnectedRef.current = false;
    }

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

    const WsCtor =
      typeof window !== 'undefined' && typeof window.WebSocket === 'function'
        ? window.WebSocket
        : null;
    if (!WsCtor) return;

    const preferredCode = forceNew ? '' : pairCodeRef.current || loadSavedDesktopPairCode();
    let ws = null;
    try {
      ws = new WsCtor(getWsUrl());
    } catch {
      return;
    }
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws || unmountedRef.current) return;
      reconnectAttemptRef.current = 0;
      ws.send(
        JSON.stringify(
          preferredCode
            ? { type: 'create_pair', preferredCode }
            : { type: 'create_pair' }
        )
      );
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = window.setInterval(() => {
        if (wsRef.current === ws && ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // ignore
          }
        }
      }, WS_PING_INTERVAL_MS);
    };

    ws.onmessage = async (ev) => {
      if (wsRef.current !== ws || unmountedRef.current) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'pong') return;
        if (msg.type === 'pair_created') {
          pairCodeRef.current = msg.code;
          setPairCode(msg.code);
          saveDesktopPairCode(msg.code);
          const url = getMobileLaunchUrl(msg.code);
          const qr = await QRCode.toDataURL(url, {
            width: 220,
            margin: 1,
            color: { dark: '#00f5d4', light: '#0b101b' }
          });
          if (!unmountedRef.current) {
            setQrDataUrl(qr);
          }
        } else if (msg.type === 'pair_connected') {
          clearTimeout(disconnectGraceTimerRef.current);
          disconnectGraceTimerRef.current = null;
          phoneWasConnectedRef.current = true;
          setMobileConnected(true);
          setNeedsPhoneRepair(false);
          setRestoredFromLastSession(false);
          onPhonePairedChangeRef.current?.(true);
        } else if (msg.type === 'mobile_disconnected') {
          setMobileConnected(false);
          setLiveCursor(null);
          if (phoneWasConnectedRef.current) {
            // Brief grace window so automatic mobile reconnects don't flash false disconnect alerts
            clearTimeout(disconnectGraceTimerRef.current);
            disconnectGraceTimerRef.current = window.setTimeout(() => {
              if (unmountedRef.current) return;
              setNeedsPhoneRepair(true);
              onPhonePairedChangeRef.current?.(false);
              notifySettingsSaved(
                '🔗 Phone disconnected — scan the QR code or enter the Pair Code on your phone to re-pair.',
                { tone: 'warning', durationMs: 6000 }
              );
            }, MOBILE_DISCONNECT_GRACE_MS);
          } else {
            onPhonePairedChangeRef.current?.(false);
          }
        } else if (msg.type === 'voxels_sync') {
          const incoming = Array.isArray(msg.voxels) ? msg.voxels : [];
          setLiveVoxels(incoming);
          setRestoredFromLastSession(false);
          try {
            localStorage.setItem(PAIR_VOXELS_STORAGE_KEY, JSON.stringify(incoming.slice(0, 4096)));
          } catch {
            // ignore quota errors
          }
        } else if (msg.type === 'brush_state') {
          setLiveCursor(msg.cursor || null);
          setLiveQuaternion(msg.q || null);
          setMobileState((prev) => ({
            ...prev,
            mode: msg.mode || 'draw',
            tool: msg.tool || 'brush',
            color: msg.color || '#00f5d4',
            ...(msg.blockSize != null ? { blockSize: Number(msg.blockSize) } : {})
          }));
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      if (wsRef.current !== ws || unmountedRef.current) return;
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
      wsRef.current = null;
      const delays = [1500, 3000, 5000, 10000, 15000];
      const delay = delays[Math.min(reconnectAttemptRef.current, delays.length - 1)];
      if (
        (typeof navigator === 'undefined' || navigator.onLine !== false) &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      ) {
        reconnectAttemptRef.current += 1;
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => {
          if (!unmountedRef.current) {
            startSession({ forceNew: false });
          }
        }, delay);
      }
    };
  }, []);

  const shouldAutoConnectWs =
    mode !== 'live-view' ||
    liveViewFullscreen ||
    Boolean(pairCode || loadSavedDesktopPairCode());

  useEffect(() => {
    unmountedRef.current = false;
    if (!shouldAutoConnectWs) return undefined;
    startSession({ forceNew: false });

    const tryReconnect = () => {
      if (unmountedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const state = wsRef.current?.readyState;
      if (state === 0 || state === 1) return;
      reconnectAttemptRef.current = 0;
      startSession({ forceNew: false });
    };

    window.addEventListener('online', tryReconnect);
    document.addEventListener('visibilitychange', tryReconnect);
    return () => {
      unmountedRef.current = true;
      clearTimeout(noticeTimerRef.current);
      clearTimeout(copiedTimerRef.current);
      clearTimeout(reconnectTimerRef.current);
      clearTimeout(disconnectGraceTimerRef.current);
      clearInterval(pingTimerRef.current);
      window.removeEventListener('online', tryReconnect);
      document.removeEventListener('visibilitychange', tryReconnect);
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
  }, [startSession, shouldAutoConnectWs]);

  useEffect(() => {
    if (liveVoxels.length > 0 && hasClearedBackup) {
      setHasClearedBackup(false);
    }
  }, [liveVoxels.length, hasClearedBackup]);

  const pairAvailability = useMemo(() => {
    const connectReason =
      'Pair your mobile phone first by scanning the QR code or entering the Pair Code.';
    const hasBlocks = liveVoxels.length > 0;
    const blockReason = (verb) =>
      `Place at least 1 block on your mobile phone first before ${verb}.`;

    return {
      brush: { usable: mobileConnected, reason: mobileConnected ? '' : connectReason },
      pencil: { usable: mobileConnected, reason: mobileConnected ? '' : connectReason },
      stack: {
        usable: mobileConnected && hasBlocks,
        reason: !mobileConnected ? connectReason : !hasBlocks ? blockReason('stacking onto block faces') : ''
      },
      erase: {
        usable: mobileConnected && hasBlocks,
        reason: !mobileConnected ? connectReason : !hasBlocks ? blockReason('erasing blocks') : ''
      },
      undo: {
        usable: mobileConnected && (hasBlocks || hasClearedBackup),
        reason: !mobileConnected
          ? connectReason
          : !hasBlocks && !hasClearedBackup
          ? 'Nothing to undo yet — place or clear blocks on your phone first.'
          : ''
      },
      recenter: { usable: mobileConnected, reason: mobileConnected ? '' : connectReason },
      preview: { usable: mobileConnected, reason: mobileConnected ? '' : connectReason },
      publish: {
        usable: mobileConnected && hasBlocks,
        reason: !mobileConnected ? connectReason : !hasBlocks ? blockReason('opening Publish') : ''
      },
      clear: {
        usable: mobileConnected && hasBlocks,
        reason: !mobileConnected
          ? connectReason
          : !hasBlocks
          ? 'Canvas is already empty — draw blocks on your phone first before clearing.'
          : ''
      },
      palette: { usable: mobileConnected, reason: mobileConnected ? '' : connectReason }
    };
  }, [mobileConnected, liveVoxels.length, hasClearedBackup]);

  function notifyPairUnavailable(reason) {
    setPairNotice(reason || 'Complete the prerequisite step first.');
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setPairNotice(''), 4200);
  }

  function runPairAction(key, action, extra = {}) {
    const avail = pairAvailability[key];
    if (avail && !avail.usable) {
      notifyPairUnavailable(avail.reason);
      return;
    }
    setPairNotice('');
    if (action === 'clear' && liveVoxels.length > 0) {
      setHasClearedBackup(true);
    } else if (action === 'undo' && liveVoxels.length === 0 && hasClearedBackup) {
      setHasClearedBackup(false);
    }
    if (wsRef.current?.readyState === 1) {
      wsRef.current.send(JSON.stringify({ type: 'desktop_command', action, ...extra }));
    }
  }

  const remoteControlsBody = (
    <div className="pair-remote-body">
      {pairNotice && (
        <div role="status" aria-live="polite" className="pair-remote-notice">
          <XeroIcon emoji="🔒" size={13} />
          <span>{pairNotice}</span>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        <button
          type="button"
          className={`btn btn-xs ${mobileState.tool === 'brush' ? 'btn-primary' : ''} ${!pairAvailability.brush.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.brush.usable || undefined}
          title={pairAvailability.brush.usable ? 'Switch phone to 3D Brush' : pairAvailability.brush.reason}
          onClick={() => runPairAction('brush', 'set_tool', { tool: 'brush' })}
        >
          <XeroIcon emoji="🖌️" size={13} /> Brush
        </button>
        <button
          type="button"
          className={`btn btn-xs ${mobileState.tool === 'pencil' ? 'btn-primary' : ''} ${!pairAvailability.pencil.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.pencil.usable || undefined}
          title={pairAvailability.pencil.usable ? 'Switch phone to Pencil' : pairAvailability.pencil.reason}
          onClick={() => runPairAction('pencil', 'set_tool', { tool: 'pencil' })}
        >
          <XeroIcon emoji="✏️" size={13} /> Pencil
        </button>
        <button
          type="button"
          className={`btn btn-xs ${mobileState.tool === 'stack' ? 'btn-primary' : ''} ${!pairAvailability.stack.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.stack.usable || undefined}
          title={pairAvailability.stack.usable ? 'Switch phone to Stack' : pairAvailability.stack.reason}
          onClick={() => runPairAction('stack', 'set_tool', { tool: 'stack' })}
        >
          <XeroIcon emoji="🧱" size={13} /> Stack
        </button>
        <button
          type="button"
          className={`btn btn-xs ${mobileState.tool === 'erase' ? 'btn-pink' : ''} ${!pairAvailability.erase.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.erase.usable || undefined}
          title={pairAvailability.erase.usable ? 'Switch phone to Erase' : pairAvailability.erase.reason}
          onClick={() => runPairAction('erase', 'set_tool', { tool: 'erase' })}
        >
          <XeroIcon emoji="🧽" size={13} /> Erase
        </button>
        <button
          type="button"
          className={`btn btn-xs ${!pairAvailability.undo.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.undo.usable || undefined}
          title={pairAvailability.undo.usable ? 'Undo last block on phone' : pairAvailability.undo.reason}
          onClick={() => runPairAction('undo', 'undo')}
        >
          <XeroIcon emoji="↩️" size={13} /> Undo
        </button>
        <button
          type="button"
          className={`btn btn-xs ${!pairAvailability.recenter.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.recenter.usable || undefined}
          title={pairAvailability.recenter.usable ? 'Recenter phone aim' : pairAvailability.recenter.reason}
          onClick={() => runPairAction('recenter', 'recenter')}
        >
          <XeroIcon emoji="🧭" size={13} /> Recenter
        </button>
        <button
          type="button"
          className={`btn btn-xs ${mobileState.mode === 'preview' ? 'btn-primary' : ''} ${!pairAvailability.preview.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.preview.usable || undefined}
          title={pairAvailability.preview.usable ? 'Toggle AR Preview on phone' : pairAvailability.preview.reason}
          onClick={() =>
            runPairAction('preview', 'set_mode', {
              mode: mobileState.mode === 'preview' ? 'draw' : 'preview'
            })
          }
        >
          <XeroIcon emoji="👁️" size={13} /> AR Preview
        </button>
        <button
          type="button"
          className={`btn btn-xs btn-pink ${!pairAvailability.publish.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.publish.usable || undefined}
          title={pairAvailability.publish.usable ? 'Open Publish on phone' : pairAvailability.publish.reason}
          onClick={() => runPairAction('publish', 'set_mode', { mode: 'publish' })}
        >
          <XeroIcon emoji="🚀" size={13} /> Publish
        </button>
        <button
          type="button"
          className={`btn btn-xs btn-danger ${!pairAvailability.clear.usable ? 'is-unavailable' : ''}`}
          aria-disabled={!pairAvailability.clear.usable || undefined}
          title={pairAvailability.clear.usable ? 'Clear phone canvas' : pairAvailability.clear.reason}
          onClick={() => runPairAction('clear', 'clear')}
        >
          <XeroIcon emoji="🗑️" size={13} /> Clear
        </button>
      </div>

      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
        {BLOCK_SIZE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`btn btn-xs ${Math.abs((mobileState.blockSize || 1) - preset.scale) < 0.05 ? 'btn-primary' : 'btn-outline'} ${!pairAvailability.palette.usable ? 'is-unavailable' : ''}`}
            aria-disabled={!pairAvailability.palette.usable || undefined}
            title={pairAvailability.palette.usable ? `Block size ${preset.hint}` : pairAvailability.palette.reason}
            onClick={() => {
              setMobileState((prev) => ({ ...prev, blockSize: preset.scale }));
              runPairAction('palette', 'set_block_size', { blockSize: preset.scale });
            }}
          >
            {preset.label} ({preset.scale}×)
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {STANDARD_COLOR_PRESETS.map((preset) => (
          <button
            key={preset.hex}
            type="button"
            className={`swatch ${mobileState.color === preset.hex ? 'active' : ''} ${!pairAvailability.palette.usable ? 'is-unavailable' : ''}`}
            style={{ backgroundColor: preset.hex }}
            aria-disabled={!pairAvailability.palette.usable || undefined}
            title={pairAvailability.palette.usable ? `Select ${preset.name} (${preset.hex})` : pairAvailability.palette.reason}
            onClick={() => runPairAction('palette', 'set_color', { color: preset.hex })}
          />
        ))}
      </div>
    </div>
  );

  const phonePairingCard = (
    <div className="card pair-col-card pair-qr-card" data-testid="pair-phone-column">
      <div className="pair-card-head">
        <div className="pair-card-title">
          <XeroIcon emoji="📱" size={18} />
          <span>Phone Pairing</span>
        </div>
        <span className={`badge ${mobileConnected ? 'teal' : needsPhoneRepair ? 'danger' : 'gold'}`}>
          {mobileConnected
            ? '🟢 Connected'
            : needsPhoneRepair
            ? '⚠️ Re-pair'
            : 'Waiting'}
        </span>
      </div>

      <p className="pair-col-desc" data-testid="pair-phone-col-desc">
        Connect your phone so you can draw 3D art in AR and sync it with this screen.
      </p>

      {needsPhoneRepair && !mobileConnected && (
        <div
          className="desktop-repair-banner"
          data-testid="desktop-phone-repair-banner"
          role="alert"
        >
          <span>
            🔗 Phone disconnected. Scan the QR code again or tap <strong>New</strong> for a fresh code.
          </span>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={() => {
              setNeedsPhoneRepair(false);
              startSession({ forceNew: true });
            }}
          >
            🔄 Fresh Code
          </button>
        </div>
      )}

      <div className="pair-qr-stage">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt="Phone Pairing QR Code"
            className="pair-qr-img"
          />
        ) : (
          <div className="pair-qr-skeleton">
            <SprayCanPendingLoader size={22} label="Loading QR…" testId="pair-qr-spray-loader" />
          </div>
        )}
        <div className="pair-code-block">
          <span className="pair-code-label">PHONE PAIRING CODE</span>
          <button
            type="button"
            className="pair-code-value mono is-clickable"
            data-testid="pair-phone-code-value"
            disabled={!pairCode}
            onClick={handleCopyPairCode}
            title={pairCode ? 'Click to copy phone code' : 'Creating phone code…'}
            aria-label={pairCode ? `Copy Phone Pairing Code ${pairCode}` : 'Phone pairing code loading'}
          >
            <span>{pairCode || '......'}</span>
            {pairCode && (
              <span className="pair-code-inline-icon" aria-hidden="true">
                {copiedCode ? '✓' : '📋'}
              </span>
            )}
          </button>
          <div className="pair-code-actions">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid="pair-phone-code-copy-btn"
              disabled={!pairCode}
              onClick={handleCopyPairCode}
              aria-label="Copy Phone Pairing Code"
            >
              {copiedCode ? '✓ Copied' : '📋 Copy Code'}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => startSession({ forceNew: true })}
            >
              🔄 New
            </button>
            <a
              href={mobileLaunchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-xs btn-outline"
            >
              📱 Open Link ↗
            </a>
          </div>
        </div>
      </div>

      <ol className="pair-quick-steps">
        <li><strong>Scan the QR code</strong> with your phone camera (or type the code on your phone).</li>
        <li><strong>Draw in AR</strong> on your phone and publish straight from mobile.</li>
      </ol>

      <div className="pair-remote-section">
        <button
          type="button"
          className="pair-remote-toggle"
          aria-expanded={showRemoteControls || mobileConnected}
          onClick={() => setShowRemoteControls((prev) => !prev)}
        >
          <span>🎛️ Phone Brush Controls</span>
          <span>{showRemoteControls || mobileConnected ? '▾' : '▸'}</span>
        </button>

        {(showRemoteControls || mobileConnected) && remoteControlsBody}
      </div>
    </div>
  );

  const portalRoot = typeof document !== 'undefined' ? document.body : null;
  const fullscreenOverlay = liveViewFullscreen ? (
    <div
      className="secret-tools-fullscreen-backdrop"
      data-testid="secret-tools-live-view-fullscreen"
      role="dialog"
      aria-modal="true"
      aria-label="Large Live 3D Drawing View Full Screen"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="secret-tools-fullscreen-bar">
        <div className="secret-tools-fullscreen-left">
          <strong className="secret-tools-fullscreen-title">
            <XeroIcon emoji="🖥️" size={18} /> Large Live 3D Drawing View
          </strong>
          <span className="badge gold" style={{ fontSize: 10 }}>
            🧪 Experimental
          </span>
          <span className="badge teal" style={{ fontSize: 10 }}>
            <XeroIcon emoji="🧱" size={12} /> {liveVoxels.length} blocks
          </span>
          <span className={`badge ${mobileConnected ? 'teal' : ''}`} style={{ fontSize: 10 }}>
            {mobileConnected
              ? '🟢 Phone Connected'
              : pairCode
              ? `Code: ${pairCode}`
              : 'Waiting for Phone'}
          </span>
        </div>
        <div className="secret-tools-fullscreen-right">
          {onOpenPairing && !mobileConnected && (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              onClick={() => {
                setLiveViewFullscreen(false);
                onOpenPairing();
              }}
            >
              🔗 Open Pairing
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-outline"
            aria-expanded={showRemoteControls}
            onClick={() => setShowRemoteControls((prev) => !prev)}
          >
            🎛️ Controls
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="secret-tools-live-view-exit-btn"
            onClick={() => setLiveViewFullscreen(false)}
          >
            ✕ Exit Full Screen
          </button>
        </div>
      </div>

      {showRemoteControls && (
        <div className="secret-tools-fullscreen-controls">{remoteControlsBody}</div>
      )}

      <div className="secret-tools-fullscreen-canvas">
        <SculptureViewer3D
          voxels={liveVoxels}
          fillHeight
          autoRotate={false}
          liveCursor={liveCursor}
          liveQuaternion={liveQuaternion}
        />
      </div>
    </div>
  ) : null;

  const liveDrawingViewCard = (
    <div className="card secret-tools-live-card" data-testid="secret-tools-live-view">
      <div className="secret-tools-live-head">
        <div className="secret-tools-live-title-group">
          <div className="secret-tools-live-title">
            <XeroIcon emoji="🖥️" size={18} />
            <span>Large Live 3D Drawing View</span>
          </div>
          <div className="secret-tools-live-badges">
            <span className="badge teal" style={{ fontSize: 10 }}>
              <XeroIcon emoji="🧱" size={12} /> {liveVoxels.length} blocks
            </span>
            {restoredFromLastSession && !mobileConnected && liveVoxels.length > 0 && (
              <span className="badge gold" style={{ fontSize: 10 }}>
                <XeroIcon emoji="🕒" size={11} /> Last Session
              </span>
            )}
            <span className={`badge ${mobileConnected ? 'teal' : ''}`} style={{ fontSize: 10 }}>
              {mobileConnected ? '🟢 Phone Live' : '📱 Waiting for Phone'}
            </span>
          </div>
        </div>
        <div className="secret-tools-live-actions">
          {onOpenPairing && !mobileConnected && (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid="secret-tools-open-pairing-btn"
              onClick={onOpenPairing}
            >
              🔗 Pair Phone
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-primary"
            data-testid="secret-tools-live-view-fullscreen-btn"
            onClick={() => setLiveViewFullscreen(true)}
          >
            ⛶ Full Screen
          </button>
        </div>
      </div>

      <p className="secret-tools-desc" data-testid="secret-tools-live-view-desc">
        Mirrors what you draw in AR on your phone live in 3D on this screen. Pair your phone in{' '}
        <strong>Pairing</strong> first, then click the 3D view below to make it full screen and
        watch your sculpture build in real time.
      </p>

      <div
        className="secret-tools-live-stage"
        data-testid="secret-tools-live-view-trigger"
        role="button"
        tabIndex={0}
        aria-label="Open Large Live 3D Drawing View full screen"
        onClick={() => setLiveViewFullscreen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setLiveViewFullscreen(true);
          }
        }}
      >
        {!liveViewFullscreen && (
          <div className="secret-tools-live-preview-canvas" aria-hidden="true">
            <SculptureViewer3D
              voxels={liveVoxels}
              height={inModal ? 240 : 420}
              autoRotate={false}
              liveCursor={liveCursor}
              liveQuaternion={liveQuaternion}
            />
          </div>
        )}
        <div className="secret-tools-fullscreen-hint">
          <span>⛶ Click view for Full Screen</span>
        </div>
      </div>

      {fullscreenOverlay && (portalRoot ? createPortal(fullscreenOverlay, portalRoot) : fullscreenOverlay)}
    </div>
  );

  if (mode === 'phone-only') {
    return phonePairingCard;
  }
  if (mode === 'live-view') {
    return liveDrawingViewCard;
  }

  return (
    <div className="pair-layout pair-layout-clean">
      {phonePairingCard}
      {liveDrawingViewCard}
    </div>
  );
}
