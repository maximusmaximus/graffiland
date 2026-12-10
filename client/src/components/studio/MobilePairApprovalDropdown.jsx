import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAutonomousAgentPrompt,
  buildPropertyOwnerPrompt,
  buildStdioMcpSnippet
} from '../../../../shared/landSignatureMessage.mjs';
import { resolveLandDisplayName } from '../../../../shared/landVolume.mjs';
import {
  API_BASE,
  FRIENDLY_SESSION_EXPIRED_NOTICE,
  isAuthRequiredError,
  sanitizeApiErrorMessage
} from '../../utils/api.js';
import { dispatchErrorResolveAction } from '../../utils/errorResolution.js';
import {
  buildBatchApprovalSharePayload,
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../../utils/clipboard.js';
import { parseDesktopPairQrText } from '../../utils/qrPairScanner.js';
import { isPendingSculptureAction } from '../../utils/pendingApprovalPreview.js';
import InfoTip from '../InfoTip.jsx';
import NotificationModelPreview3D from '../NotificationModelPreview3D.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import SupportedAgentLinks from '../SupportedAgentLinks.jsx';
import UserHandleBadge from '../UserHandleBadge.jsx';
import XeroIcon from '../XeroIcon.jsx';
import DesktopQrScanner from './DesktopQrScanner.jsx';

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function formatExpiresIn(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const remainMin = Math.max(0, Math.ceil((ts - Date.now()) / 60000));
  if (remainMin === 0) return 'expiring soon';
  return `${remainMin}m left`;
}

function getActionEmoji(action = '') {
  if (action === 'create_sculpture' || action === 'publish_sculpture') return '🎨';
  if (action === 'update_sculpture' || action === 'rollback_sculpture_revision') return '🛠️';
  if (action === 'set_sculpture_visibility') return '👁️';
  if (action === 'delete_sculpture' || action === 'erase_land') return '🗑️';
  if (action === 'update_land_settings') return '❄️';
  if (action === 'update_land_volume') return '📐';
  if (action === 'update_parcel') return '🏷️';
  return '✍️';
}

function fallbackSummary(item) {
  const title =
    item?.summaryTitle ||
    String(item?.action || 'Land Action')
      .replace(/_/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase());
  const desc =
    item?.summaryDescription ||
    item?.payload?.description ||
    item?.payload?.reason ||
    `Execute ${String(item?.action || 'action').replace(/_/g, ' ')} on ${resolveLandDisplayName(
      { customName: item?.parcelName || item?.landDisplayName || '' },
      { defaultName: 'your land' }
    )}.`;
  return { title, desc };
}

export default function MobilePairApprovalDropdown({
  open,
  activeTab,
  onSelectTab,
  onClose,
  user,
  onOpenLogin,
  videoRef = null,
  onCameraRefreshNeeded = null,
  pairCodeInput,
  setPairCodeInput,
  pairedCode,
  pairError,
  onConnectPairCode,
  onDisconnectDesktopPair,
  mcpPairingsState,
  mcpPairBusy,
  mcpPairNotice,
  setMcpPairNotice,
  repairNotice = null,
  onDismissRepairNotice = null,
  onCreateMcpPairing,
  onDisconnectMcpPairing,
  onOpenAgentHandoff,
  pendingSignatures = [],
  signatureHistory = [],
  pendingSigBusyId = '',
  pendingSigErrors = {},
  onMobileSignPending,
  onMobileRejectPending,
  onPreviewPending = null,
  onNavigateToLand = null,
  onRefreshSignatures
}) {
  const panelRef = useRef(null);
  const copiedLinkTimerRef = useRef(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [copiedLinkKey, setCopiedLinkKey] = useState('');
  const [expandedId, setExpandedId] = useState('');
  const [lastApprovedBanner, setLastApprovedBanner] = useState(null);
  const [approveAllConfirmOpen, setApproveAllConfirmOpen] = useState(false);
  const [approveAllProgress, setApproveAllProgress] = useState({
    running: false,
    total: 0,
    completed: 0,
    currentTitle: ''
  });
  const [localBusyActionById, setLocalBusyActionById] = useState({});
  const [liveShowAgentNames, setLiveShowAgentNames] = useState(() =>
    Boolean(user?.showAgentNames)
  );

  useEffect(() => {
    setLiveShowAgentNames(Boolean(user?.showAgentNames));
  }, [user?.showAgentNames]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const sync = (ev) => {
      if (typeof ev?.detail?.showAgentNames === 'boolean') {
        setLiveShowAgentNames(ev.detail.showAgentNames);
      }
    };
    window.addEventListener('graffiland:profile-settings-updated', sync);
    return () => window.removeEventListener('graffiland:profile-settings-updated', sync);
  }, []);

  useEffect(() => {
    return () => {
      if (copiedLinkTimerRef.current) clearTimeout(copiedLinkTimerRef.current);
    };
  }, []);

  const isDeletedExecutedItem = (item) => {
    const action = String(item?.action || '').trim().toLowerCase();
    const status = String(item?.status || '').trim().toLowerCase();
    return (
      (status === 'executed' || status === 'approved') &&
      (action === 'delete_sculpture' || action === 'remove_sculpture' || action === 'erase_land')
    );
  };

  const resolveCardShareUrl = (item) => {
    if (!item) return '';
    const scId = isDeletedExecutedItem(item)
      ? ''
      : String(item.sculptureId || item.result?.sculpture?.id || '').trim();
    if (scId) {
      return buildSculptureOgShareUrl({ sculptureId: scId }) || buildSculptureShareUrl(scId);
    }
    const pid = String(item.parcelId || item.result?.parcel?.parcelId || '').trim();
    if (pid) {
      return buildLandOgShareUrl({
        parcelId: pid,
        customName: item.parcelName || item.landDisplayName || ''
      });
    }
    return '';
  };

  const handleCopyCardLink = async (e, key, url) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (!url) return;
    const ok = await copyToClipboard(url);
    if (!ok) return;
    setCopiedLinkKey(key);
    if (copiedLinkTimerRef.current) clearTimeout(copiedLinkTimerRef.current);
    copiedLinkTimerRef.current = setTimeout(() => {
      setCopiedLinkKey((cur) => (cur === key ? '' : cur));
    }, 1800);
  };

  useEffect(() => {
    if (!open) {
      setScannerOpen(false);
      setLastApprovedBanner(null);
      setApproveAllConfirmOpen(false);
      return undefined;
    }
    onRefreshSignatures?.({ includeHistory: true });
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-infotip-portaled="true"]')) return;
        onClose?.();
      }
    };
    const onOutside = (e) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target) &&
        !e.target.closest?.('[data-pair-hub-trigger="1"]') &&
        !e.target.closest?.('[data-infotip-portaled="true"]')
      ) {
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside);
    };
  }, [open, onClose, onRefreshSignatures]);

  const apiOrigin = useMemo(
    () => API_BASE || (typeof window !== 'undefined' ? window.location.origin : ''),
    []
  );

  const activeMcpCode =
    mcpPairingsState?.activePairing?.code ||
    mcpPairingsState?.pairings?.find((p) => p.status === 'pending')?.code ||
    '';

  if (!open) return null;

  const flashCopy = (msg) => {
    setCopyStatus(msg);
    setTimeout(() => setCopyStatus((prev) => (prev === msg ? '' : prev)), 3200);
  };

  const handleDesktopConnect = (rawInput) => {
    const parsed = parseDesktopPairQrText(rawInput);
    if (parsed?.kind === 'desktop') {
      setPairCodeInput?.(parsed.code);
      onConnectPairCode?.(parsed.code);
      setScannerOpen(false);
      flashCopy(`Connecting to Desktop ${parsed.code}…`);
      return;
    }
    const clean = String(rawInput || '').trim().toUpperCase();
    if (clean) {
      onConnectPairCode?.(clean);
    }
  };

  const handleQrDetected = (parsed) => {
    if (!parsed?.code) return;
    if (parsed.kind === 'desktop') {
      setPairCodeInput?.(parsed.code);
      onConnectPairCode?.(parsed.code);
      setScannerOpen(false);
      flashCopy(`✅ Scanned Desktop code ${parsed.code}`);
    } else if (parsed.kind === 'mcp') {
      setScannerOpen(false);
      copyToClipboard(parsed.code).then(() => {
        flashCopy(`✅ Scanned MCP code ${parsed.code} (copied)`);
      });
    }
  };

  const handleCopyAgentConnector = async () => {
    if (!user) {
      onOpenLogin?.();
      return;
    }
    if (!activeMcpCode) {
      await onCreateMcpPairing?.();
      return;
    }
    const txt = buildPropertyOwnerPrompt({
      apiOrigin,
      pairingCode: activeMcpCode,
      ownerAddress: user?.activeMintRecipient || user?.walletAddress
    });
    const ok = await copyToClipboard(txt);
    setMcpPairNotice?.(ok ? 'Copied full Agent Connector Prompt!' : 'Copy failed — try again.');
    flashCopy(ok ? '✅ Copied Agent Connector Prompt!' : 'Could not copy to clipboard.');
  };

  const handleCopyMcpJson = async () => {
    const snippet = buildStdioMcpSnippet({ apiOrigin });
    const ok = await copyToClipboard(snippet);
    flashCopy(ok ? '✅ Copied MCP JSON config!' : 'Could not copy MCP JSON.');
  };

  const handleCopyAutonomousGuide = async () => {
    const txt = buildAutonomousAgentPrompt({
      apiOrigin,
      publicUrl: typeof window !== 'undefined' ? window.location.origin + window.location.pathname : ''
    });
    const ok = await copyToClipboard(txt);
    flashCopy(ok ? '✅ Copied Autonomous Agent Guide!' : 'Could not copy guide.');
  };

  const connectionSummary = pairedCode
    ? `Desktop ${pairedCode}`
    : mcpPairingsState?.mcpActive
    ? 'MCP Active'
    : 'Ready to Pair';

  const handleApproveAndTrack = async (item, options = {}) => {
    setLocalBusyActionById((prev) => ({ ...prev, [item.id]: 'approve' }));
    try {
      const res = await onMobileSignPending?.(item, options);
      if (res?.ok !== false && res) {
        const targetParcelId = String(
          res?.result?.sculpture?.parcelId ||
            res?.result?.parcel?.parcelId ||
            res?.request?.parcelId ||
            item?.parcelId ||
            ''
        ).trim();
        const { title } = fallbackSummary(item);
        setLastApprovedBanner({
          title,
          parcelId: targetParcelId
        });
      }
      return res;
    } finally {
      setLocalBusyActionById((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleRejectTracked = async (itemId) => {
    setLocalBusyActionById((prev) => ({ ...prev, [itemId]: 'reject' }));
    try {
      await onMobileRejectPending?.(itemId);
    } finally {
      setLocalBusyActionById((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }
  };

  const handleConfirmApproveAllMobile = async () => {
    if (approveAllProgress.running || pendingSigBusyId) return;
    const queue = [...(pendingSignatures || [])];
    if (queue.length === 0) {
      setApproveAllConfirmOpen(false);
      return;
    }
    setApproveAllConfirmOpen(false);
    setApproveAllProgress({ running: true, total: queue.length, completed: 0, currentTitle: '' });
    let succeeded = 0;
    let lastParcelId = '';
    const approvedRecords = [];
    try {
      for (let i = 0; i < queue.length; i += 1) {
        const item = queue[i];
        const { title } = fallbackSummary(item);
        setApproveAllProgress({
          running: true,
          total: queue.length,
          completed: i,
          currentTitle: title
        });
        const res = await handleApproveAndTrack(item);
        if (res?.ok !== false && res) {
          succeeded += 1;
          const pid = String(
            res?.result?.sculpture?.parcelId ||
              res?.result?.parcel?.parcelId ||
              res?.request?.parcelId ||
              item?.parcelId ||
              ''
          ).trim();
          const scId = String(
            res?.result?.sculpture?.id || res?.request?.sculptureId || item?.sculptureId || ''
          ).trim();
          const landTitle = String(
            res?.result?.parcel?.customName || item?.parcelName || item?.landDisplayName || ''
          ).trim();
          if (pid) lastParcelId = pid;
          approvedRecords.push({
            action: item?.action || res?.request?.action || '',
            parcelId: pid,
            landTitle,
            sculptureId: scId,
            title
          });
        }
        setApproveAllProgress({
          running: true,
          total: queue.length,
          completed: i + 1,
          currentTitle: title
        });
      }
      await onRefreshSignatures?.({ includeHistory: true });
      if (succeeded > 0) {
        const batchShare = buildBatchApprovalSharePayload(approvedRecords);
        setLastApprovedBanner({
          title:
            succeeded === queue.length
              ? `all ${succeeded} pending items`
              : `${succeeded} of ${queue.length} pending items`,
          parcelId: lastParcelId,
          shareText: batchShare.text,
          shareCount: batchShare.count,
          shareTitle: batchShare.title
        });
      }
    } finally {
      setApproveAllProgress({ running: false, total: 0, completed: 0, currentTitle: '' });
    }
  };

  return (
    <div
      ref={panelRef}
      className="mobile-pair-dropdown hud-interactive"
      role="dialog"
      aria-label="Mobile Pairing and Approvals"
      data-testid="mobile-pair-dropdown"
    >
      <div className="mobile-pair-dropdown-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <XeroIcon emoji="🔗" size={16} />
          <strong style={{ fontSize: 13.5 }}>Pair &amp; Approvals</strong>
          <span
            className={`badge ${
              pairedCode || mcpPairingsState?.mcpActive ? 'teal' : 'gold'
            }`}
            style={{ fontSize: 10, padding: '2px 7px' }}
          >
            {connectionSummary}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-xs btn-ghost is-red-close-btn"
          aria-label="Close Pairing and Approvals"
          title="Close"
          onClick={onClose}
        >
          <XeroIcon emoji="❌" size={13} />
        </button>
      </div>

      <div className="mobile-pair-tabs" role="tablist" aria-label="Pairing and approval sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pending'}
          className={`mobile-pair-tab ${activeTab === 'pending' ? 'active' : ''}`}
          onClick={() => onSelectTab('pending')}
        >
          <span>🔔 Pending</span>
          {pendingSignatures.length > 0 && (
            <span className="mobile-pair-tab-pill is-alert">
              <SprayCanPendingLoader size={13} testId="mobile-pair-pending-spray-loader" />
              <span>{pendingSignatures.length}</span>
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pair'}
          className={`mobile-pair-tab ${activeTab === 'pair' ? 'active' : ''}`}
          onClick={() => onSelectTab('pair')}
        >
          <span>🔗 Pair</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          className={`mobile-pair-tab ${activeTab === 'history' ? 'active' : ''}`}
          onClick={() => {
            onSelectTab('history');
            onRefreshSignatures?.({ includeHistory: true });
          }}
        >
          <span>📜 History</span>
          {signatureHistory.length > 0 && (
            <span className="mobile-pair-tab-pill">{signatureHistory.length}</span>
          )}
        </button>
      </div>

      <div className="mobile-pair-dropdown-body">
        {activeTab === 'pending' && (
          <div className="mobile-approval-list" data-testid="mobile-pending-list">
            {lastApprovedBanner && (
              <div
                className="settings-inline-saved notif-settings-saved-pill notif-approval-status-bar"
                data-testid="mobile-approval-success-banner"
                role="status"
              >
                <span className="notif-approval-status-text">
                  ✅ Approved &amp; minted{' '}
                  {lastApprovedBanner.title.includes('"')
                    ? lastApprovedBanner.title
                    : `"${lastApprovedBanner.title}"`}
                  !
                </span>
                {(() => {
                  const bannerSharePayload =
                    lastApprovedBanner.shareText ||
                    (lastApprovedBanner.parcelId
                      ? buildLandOgShareUrl({ parcelId: lastApprovedBanner.parcelId })
                      : '');
                  const bannerCopyKey = `banner:${lastApprovedBanner.parcelId || 'batch'}:${
                    lastApprovedBanner.shareCount || 1
                  }`;
                  const bannerCopyLabel =
                    lastApprovedBanner.shareTitle ||
                    (lastApprovedBanner.shareCount > 1
                      ? `Copy ${lastApprovedBanner.shareCount} share links`
                      : 'Copy land share link');
                  const showGoBtn = Boolean(lastApprovedBanner.parcelId && onNavigateToLand);
                  const showCopyBtn = Boolean(bannerSharePayload);
                  if (!showGoBtn && !showCopyBtn) return null;
                  return (
                    <span className={showGoBtn && showCopyBtn ? 'notif-action-pair' : undefined}>
                      {showGoBtn && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary notif-approved-go-land-btn notif-icon-only-btn"
                          data-testid="mobile-approval-go-land-btn"
                          aria-label="Go to Land"
                          title="Go to Land"
                          onClick={() => {
                            const pid = lastApprovedBanner.parcelId;
                            onClose?.();
                            onNavigateToLand(pid);
                          }}
                        >
                          <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                        </button>
                      )}
                      {showCopyBtn && (
                        <button
                          type="button"
                          className={`btn btn-xs notif-copy-link-btn ${
                            copiedLinkKey === bannerCopyKey ? 'is-copy-confirmed' : ''
                          }`.trim()}
                          data-testid="mobile-approval-banner-copy-link-btn"
                          data-copy-count={lastApprovedBanner.shareCount || 1}
                          aria-label={bannerCopyLabel}
                          title={copiedLinkKey === bannerCopyKey ? 'Copied!' : bannerCopyLabel}
                          onClick={(e) => handleCopyCardLink(e, bannerCopyKey, bannerSharePayload)}
                        >
                          {copiedLinkKey === bannerCopyKey ? (
                            '✓'
                          ) : (
                            <XeroIcon emoji="🔗" size={12} alt={bannerCopyLabel} />
                          )}
                        </button>
                      )}
                    </span>
                  );
                })()}
              </div>
            )}
            {user && pendingSignatures.length > 1 && !approveAllConfirmOpen && !approveAllProgress.running && (
              <div className="mobile-approve-all-bar">
                <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {pendingSignatures.length} pending approvals
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-primary notif-approve-all-btn"
                  data-testid="mobile-pair-approve-all-btn"
                  disabled={Boolean(pendingSigBusyId)}
                  onClick={() => setApproveAllConfirmOpen(true)}
                >
                  ✅ Approve All ({pendingSignatures.length})
                </button>
              </div>
            )}
            {approveAllConfirmOpen && pendingSignatures.length > 1 && !approveAllProgress.running && (
              <div
                className="notif-approve-all-confirm"
                data-testid="mobile-pair-approve-all-confirm"
                role="alertdialog"
                aria-label="Confirm approve all pending approvals"
              >
                <div className="notif-approve-all-confirm-copy">
                  <strong>Are you sure?</strong>
                  <span>Approve and confirm all {pendingSignatures.length} pending requests?</span>
                </div>
                <div className="notif-approve-all-confirm-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary notif-approve-all-confirm-btn"
                    data-testid="mobile-pair-approve-all-confirm-btn"
                    onClick={handleConfirmApproveAllMobile}
                  >
                    ✅ Yes, Approve All ({pendingSignatures.length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs notif-approve-all-cancel-btn"
                    data-testid="mobile-pair-approve-all-cancel-btn"
                    onClick={() => setApproveAllConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {approveAllProgress.running && (
              <div
                className="notif-approve-all-progress"
                data-testid="mobile-pair-approve-all-progress"
                role="status"
                aria-live="polite"
              >
                <SprayCanPendingLoader size={22} testId="mobile-pair-approve-all-spray-loader" />
                <div className="notif-approve-all-progress-copy">
                  <strong>
                    Confirming {Math.min(approveAllProgress.completed + 1, approveAllProgress.total)}{' '}
                    of {approveAllProgress.total}…
                  </strong>
                  {approveAllProgress.currentTitle && <span>{approveAllProgress.currentTitle}</span>}
                </div>
              </div>
            )}
            {!user ? (
              <div className="mobile-pair-empty">
                <div>Sign in to view and approve AI agent requests for your land.</div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    onClose?.();
                    onOpenLogin?.();
                  }}
                >
                  🔐 Sign In
                </button>
              </div>
            ) : pendingSignatures.length === 0 ? (
              <div className="mobile-pair-empty">
                <div style={{ fontWeight: 600, color: 'var(--text)' }}>No pending approvals</div>
                <div>
                  When a paired AI agent requests a land edit, 3D placement, or signature, it will
                  appear here for you to approve or reject.
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => onSelectTab('pair')}
                  >
                    🔗 Pair Agent / Desktop
                  </button>
                  {signatureHistory.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      onClick={() => onSelectTab('history')}
                    >
                      📜 View History ({signatureHistory.length})
                    </button>
                  )}
                </div>
              </div>
            ) : (
              pendingSignatures.map((item) => {
                const busy = pendingSigBusyId === item.id;
                const { title, desc } = fallbackSummary(item);
                const isExpanded = expandedId === item.id;
                const itemError = pendingSigErrors?.[item.id] || null;
                const canAutoFit =
                  itemError?.code === 'exceeds_land_bounds' &&
                  Number(itemError?.maxSafeScale) >= 0.001;
                return (
                  <div
                    key={item.id}
                    className="mobile-approval-card is-pending"
                    data-testid="mobile-pending-item"
                  >
                    <div className="mobile-approval-card-head">
                      <span className="mobile-approval-title">
                        <XeroIcon emoji={getActionEmoji(item.action)} size={14} />
                        <span>{title}</span>
                      </span>
                      <span className="mobile-approval-time">{formatExpiresIn(item.expiresAt)}</span>
                    </div>

                    <div className="mobile-approval-meta">
                      <UserHandleBadge
                        user={{
                          id: user?.id,
                          username: user?.username,
                          userNumber: user?.userNumber,
                          email: user?.email,
                          isAiPlaced: true,
                          agentName: item.agentName || '',
                          showAgentNames: liveShowAgentNames
                        }}
                        isAiPlaced
                        fallback="AI Agent"
                        size="xs"
                      />
                      <span>·</span>
                      <span>
                        {resolveLandDisplayName(
                          { customName: item.parcelName || item.landDisplayName || '' },
                          { defaultName: 'Land' }
                        )}
                      </span>
                    </div>

                    <p className="mobile-approval-desc">{desc}</p>

                    {isPendingSculptureAction(item.action) && (
                      <NotificationModelPreview3D
                        request={item}
                        onOpenFullPreview={(reqObj) => {
                          onClose?.();
                          onPreviewPending?.({
                            ...(reqObj || item),
                            returnToNotificationsOnClose: true
                          });
                        }}
                      />
                    )}

                    {itemError?.message && (() => {
                      const isItemAuthErr = isAuthRequiredError(
                        itemError.message,
                        0,
                        itemError.code || ''
                      );
                      const displayErrMsg = isItemAuthErr
                        ? FRIENDLY_SESSION_EXPIRED_NOTICE
                        : sanitizeApiErrorMessage(itemError.message, 0, itemError.code || '');
                      return (
                      <div
                        className="approval-inline-error"
                        data-testid="mobile-approval-error"
                        role="alert"
                      >
                        <div className="approval-inline-error-msg">⚠️ {displayErrMsg}</div>
                        {isItemAuthErr ? (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            data-testid="mobile-approval-signin-btn"
                            onClick={() => {
                              onClose?.();
                              dispatchErrorResolveAction({
                                actionType: 'sign_in',
                                code: 'signed_out',
                                message: displayErrMsg
                              });
                            }}
                          >
                            🔑 Sign In
                          </button>
                        ) : canAutoFit ? (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            data-testid="mobile-autofit-approve-btn"
                            disabled={busy}
                            onClick={() => handleApproveAndTrack(item, { autoFitScale: true })}
                          >
                            {busy ? (
                              <SprayCanPendingLoader size={14} label="Fitting & Placing…" testId="mobile-autofit-spray-loader" />
                            ) : (
                              `📐 Auto-Fit (${itemError.maxSafeScale}×) & Approve`
                            )}
                          </button>
                        ) : (itemError.code === 'new_land_overlaps_existing' ||
                            itemError.code === 'footprint_overlap') &&
                          itemError.conflictingParcelId &&
                          String(item?.action || '').trim().toLowerCase() === 'publish_sculpture' ? (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            data-testid="mobile-retarget-approve-btn"
                            disabled={busy}
                            onClick={() =>
                              handleApproveAndTrack(item, {
                                targetParcelId: itemError.conflictingParcelId
                              })
                            }
                          >
                            {busy ? (
                              <SprayCanPendingLoader size={14} label="Adding to land…" testId="mobile-retarget-spray-loader" />
                            ) : (
                              `📍 Add to "${itemError.conflictingLandName || itemError.conflictingParcelId}"`
                            )}
                          </button>
                        ) : null}
                      </div>
                      );
                    })()}

                    {isExpanded && (
                      <div className="mobile-approval-details mono">
                        <div>Action: {item.action}</div>
                        <div>Request: {item.id}</div>
                        {item.sculptureId && <div>Sculpture: {item.sculptureId}</div>}
                        {item.pairingCode && <div>Pair: {item.pairingCode}</div>}
                      </div>
                    )}

                    <div className="mobile-approval-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy || approveAllProgress.running}
                        onClick={() => handleApproveAndTrack(item)}
                      >
                        {busy && localBusyActionById[item.id] !== 'reject' ? (
                          <span className="notif-btn-pending-inline">
                            <SprayCanPendingLoader size={15} />
                            <span>Approving…</span>
                          </span>
                        ) : (
                          '✅ Approve'
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy || approveAllProgress.running}
                        onClick={() => handleRejectTracked(item.id)}
                      >
                        {busy && localBusyActionById[item.id] === 'reject' ? (
                          <span className="notif-btn-pending-inline">
                            <SprayCanPendingLoader size={15} />
                            <span>Rejecting…</span>
                          </span>
                        ) : (
                          <>
                            <XeroIcon emoji="❌" size={11} /> Reject
                          </>
                        )}
                      </button>
                      {onPreviewPending && isPendingSculptureAction(item.action) && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          data-testid="mobile-approval-preview-btn"
                          onClick={() => {
                            onClose?.();
                            onPreviewPending(item);
                          }}
                        >
                          👁️ Preview
                        </button>
                      )}
                      {(() => {
                        const cardShareUrl = resolveCardShareUrl(item);
                        if (!cardShareUrl) return null;
                        const copyKey = `pending:${item.id}`;
                        const isCopied = copiedLinkKey === copyKey;
                        return (
                          <button
                            type="button"
                            className={`btn btn-xs notif-copy-link-btn ${
                              isCopied ? 'is-copy-confirmed' : ''
                            }`.trim()}
                            data-testid="mobile-approval-copy-link-btn"
                            aria-label={item.sculptureId ? 'Copy artwork share link' : 'Copy land share link'}
                            title={isCopied ? 'Copied!' : 'Copy link'}
                            onClick={(e) => handleCopyCardLink(e, copyKey, cardShareUrl)}
                          >
                            {isCopied ? '✓' : <XeroIcon emoji="🔗" size={12} />}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost"
                        style={{ marginLeft: 'auto' }}
                        onClick={() => setExpandedId(isExpanded ? '' : item.id)}
                      >
                        {isExpanded ? 'Hide' : 'Details'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'pair' && (
          <div className="mobile-pair-sections" data-testid="mobile-pair-panel">
            {(repairNotice || mcpPairingsState?.needsRepair || mcpPairingsState?.expiringSoon) && (
              <div
                className="mobile-repair-banner"
                data-testid="mobile-repair-banner"
                role="alert"
              >
                <div className="mobile-repair-banner-text">
                  <strong>🔗 Re-pair Needed</strong>
                  <span>
                    {repairNotice?.message ||
                      (mcpPairingsState?.expiringSoon
                        ? 'Your AI agent pairing expires soon — generate a fresh code to stay connected.'
                        : 'Your previous pairing expired or disconnected — generate a fresh code or scan Desktop QR to re-pair.')}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {repairNotice?.kind === 'desktop' ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() => setScannerOpen(true)}
                    >
                      📷 Scan QR to Re-pair
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      disabled={mcpPairBusy}
                      onClick={() => onCreateMcpPairing?.()}
                    >
                      {mcpPairBusy ? (
                        <SprayCanPendingLoader size={14} label="Generating…" testId="pair-gen-code-spray-loader" />
                      ) : (
                        '🔑 Generate Fresh Code'
                      )}
                    </button>
                  )}
                  {onDismissRepairNotice && repairNotice && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={onDismissRepairNotice}
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Section 1: Desktop Live Mirror + QR Scanner */}
            <div className="mobile-pair-card">
              <div className="mobile-pair-card-head">
                <strong style={{ fontSize: 12.5 }}>Desktop Live 3D Pair</strong>
                <InfoTip title="Desktop Live Mirror" align="right">
                  Scan the QR code on Desktop → Pairing (or type its 6-character code) to mirror
                  your mobile 3D brush live on a big screen.
                </InfoTip>
              </div>

              {pairedCode ? (
                <div className="mobile-pair-connected-row">
                  <button
                    type="button"
                    className="badge teal pair-code-copy-pill"
                    data-testid="mobile-desktop-code-value"
                    title="Tap to copy Desktop pair code"
                    aria-label={`Copy Desktop pair code ${pairedCode}`}
                    onClick={async () => {
                      const ok = await copyToClipboard(pairedCode);
                      flashCopy(ok ? `✅ Copied ${pairedCode}` : 'Copy failed.');
                    }}
                  >
                    <XeroIcon emoji="✅" size={12} /> Paired to {pairedCode}{' '}
                    <span aria-hidden="true">📋</span>
                  </button>
                  <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      data-testid="mobile-desktop-code-copy-btn"
                      aria-label="Copy Desktop pair code"
                      title="Copy Desktop pair code"
                      onClick={async () => {
                        const ok = await copyToClipboard(pairedCode);
                        flashCopy(ok ? `✅ Copied ${pairedCode}` : 'Copy failed.');
                      }}
                    >
                      <XeroIcon emoji="📋" size={12} /> Copy
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={onDisconnectDesktopPair}
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    style={{ width: '100%' }}
                    onClick={() => setScannerOpen((v) => !v)}
                  >
                    <XeroIcon emoji="📷" size={15} />{' '}
                    {scannerOpen ? 'Hide QR Scanner' : 'Scan Desktop QR Code'}
                  </button>

                  {scannerOpen && (
                    <DesktopQrScanner
                      existingVideoRef={videoRef}
                      onCameraRefreshNeeded={onCameraRefreshNeeded}
                      onDetected={handleQrDetected}
                      onClose={() => setScannerOpen(false)}
                    />
                  )}

                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <input
                      className="input mono"
                      style={{ flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 12 }}
                      aria-label="Desktop pair code"
                      value={pairCodeInput}
                      onChange={(e) => setPairCodeInput(e.target.value.toUpperCase())}
                      placeholder="6-char code or URL"
                      maxLength={120}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => handleDesktopConnect(pairCodeInput)}
                    >
                      Connect
                    </button>
                  </div>
                </>
              )}

              {pairError && (
                <div style={{ color: '#ff99ac', fontSize: 11.5, marginTop: 4 }}>{pairError}</div>
              )}
            </div>

            {/* Section 2: Agent Connector & MCP Pairing */}
            <div className="mobile-pair-card">
              <div className="mobile-pair-card-head">
                <strong style={{ fontSize: 12.5 }}>AI Agent Connector (MCP)</strong>
                <span
                  className={`badge ${mcpPairingsState?.mcpActive ? 'teal' : 'gold'}`}
                  style={{ fontSize: 10, padding: '2px 6px', marginLeft: 'auto' }}
                >
                  {mcpPairingsState?.mcpActive
                    ? mcpPairingsState.activePairing?.keyConnected
                      ? '🟢 Keys Live'
                      : '🟢 Active'
                    : '🟡 Standby'}
                </span>
                <InfoTip title="Agent Connector & Approvals" align="right">
                  Copy your connector prompt or MCP config into <SupportedAgentLinks />. If
                  your agent does not hold your wallet key, every edit lands in your Pending tab
                  here for one-tap Yes/No approval.
                </InfoTip>
              </div>

              {activeMcpCode && (
                <div className="mobile-mcp-code-row">
                  <button
                    type="button"
                    className="mobile-mcp-code-btn mono"
                    data-testid="mobile-mcp-code-value"
                    title="Tap to copy pairing code"
                    aria-label={`Copy pairing code ${activeMcpCode}`}
                    onClick={async () => {
                      const ok = await copyToClipboard(activeMcpCode);
                      flashCopy(ok ? `✅ Copied ${activeMcpCode}` : 'Copy failed.');
                    }}
                  >
                    <span>{activeMcpCode}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    data-testid="mobile-mcp-code-copy-btn"
                    aria-label="Copy pairing code"
                    title="Copy pairing code"
                    onClick={async () => {
                      const ok = await copyToClipboard(activeMcpCode);
                      flashCopy(ok ? `✅ Copied ${activeMcpCode}` : 'Copy failed.');
                    }}
                  >
                    <XeroIcon emoji="📋" size={12} /> Copy
                  </button>
                </div>
              )}

              <button
                type="button"
                className={`btn btn-sm btn-primary${mcpPairBusy ? ' is-spray-pending' : ''}`}
                style={{ width: '100%' }}
                disabled={mcpPairBusy}
                onClick={handleCopyAgentConnector}
              >
                {mcpPairBusy ? (
                  <SprayCanPendingLoader size={14} label="Generating…" testId="pair-copy-connector-spray-loader" />
                ) : (
                  <>
                    <XeroIcon emoji="📋" size={14} />{' '}
                    {activeMcpCode
                      ? 'Copy Agent Connector Prompt'
                      : 'Generate & Copy Agent Connector'}
                  </>
                )}
              </button>

              <div className="mobile-pair-secondary-grid">
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  onClick={handleCopyMcpJson}
                >
                  📋 MCP JSON
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  onClick={handleCopyAutonomousGuide}
                >
                  🤖 Agent Guide
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                {onOpenAgentHandoff && (
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    style={{ flex: 1 }}
                    onClick={() => {
                      onClose?.();
                      onOpenAgentHandoff();
                    }}
                  >
                    <XeroIcon emoji="🤖" size={12} /> Agent Sculpture Code
                  </button>
                )}
                {mcpPairingsState?.activePairing && (
                  <button
                    type="button"
                    className="btn btn-xs btn-danger"
                    disabled={mcpPairBusy}
                    onClick={() => onDisconnectMcpPairing?.(mcpPairingsState.activePairing.code)}
                  >
                    Disconnect MCP
                  </button>
                )}
              </div>

              {(copyStatus || mcpPairNotice) && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--accent)', marginTop: 4 }}>
                  {copyStatus || mcpPairNotice}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'history' && (
          <div className="mobile-approval-list" data-testid="mobile-history-list">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Past approved, rejected &amp; expired items
              </span>
            </div>

            {!user ? (
              <div className="mobile-pair-empty">Sign in to view approval history.</div>
            ) : signatureHistory.length === 0 ? (
              <div className="mobile-pair-empty">
                No past approval items yet. Items you approve or reject will be logged here.
              </div>
            ) : (
              signatureHistory.map((item) => {
                const { title, desc } = fallbackSummary(item);
                const statusBadge =
                  item.status === 'executed'
                    ? { cls: 'teal', label: '✅ Approved' }
                    : item.status === 'rejected'
                    ? { cls: 'crimson', label: '❌ Rejected' }
                    : { cls: 'gold', label: '⏱️ Expired' };
                return (
                  <div
                    key={item.id}
                    className={`mobile-approval-card is-history status-${item.status}`}
                    data-testid="mobile-history-item"
                  >
                    <div className="mobile-approval-card-head">
                      <span className="mobile-approval-title">
                        <XeroIcon emoji={getActionEmoji(item.action)} size={13} />
                        <span>{title}</span>
                      </span>
                      <span className={`badge ${statusBadge.cls}`} style={{ fontSize: 10, padding: '2px 6px' }}>
                        {statusBadge.label}
                      </span>
                    </div>
                    <p className="mobile-approval-desc">{desc}</p>
                    <div className="mobile-approval-meta">
                      <UserHandleBadge
                        user={{
                          id: user?.id,
                          username: user?.username,
                          userNumber: user?.userNumber,
                          email: user?.email,
                          isAiPlaced:
                            String(item.agentName || '').toLowerCase() !== 'mobile-delegated-publish',
                          agentName: item.agentName || '',
                          showAgentNames: liveShowAgentNames
                        }}
                        isAiPlaced={
                          String(item.agentName || '').toLowerCase() !== 'mobile-delegated-publish'
                        }
                        fallback="AI Agent"
                        size="xs"
                      />
                      <span>·</span>
                      <span>
                        {resolveLandDisplayName(
                          { customName: item.parcelName || item.landDisplayName || '' },
                          { defaultName: 'Land' }
                        )}
                      </span>
                      {item.signedBy && (
                        <>
                          <span>·</span>
                          <span>{item.signedBy}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{formatRelativeTime(item.updatedAt || item.createdAt)}</span>
                    </div>
                    {(() => {
                      const showGoLand = Boolean(
                        item.status === 'executed' && item.parcelId && onNavigateToLand
                      );
                      const historyShareUrl = resolveCardShareUrl(item);
                      if (!showGoLand && !historyShareUrl) return null;
                      const copyKey = `history:${item.id}`;
                      const isCopied = copiedLinkKey === copyKey;
                      return (
                        <div className="mobile-approval-actions" style={{ marginTop: 6 }}>
                          {showGoLand && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary notif-icon-only-btn"
                              data-testid="mobile-history-go-land-btn"
                              aria-label="Go to Land"
                              title="Go to Land"
                              onClick={() => {
                                onClose?.();
                                onNavigateToLand(item.parcelId);
                              }}
                            >
                              <XeroIcon emoji="🗺️" size={16} alt="Go to Land" />
                            </button>
                          )}
                          {historyShareUrl && (
                            <button
                              type="button"
                              className={`btn btn-xs notif-copy-link-btn ${
                                isCopied ? 'is-copy-confirmed' : ''
                              }`.trim()}
                              data-testid="mobile-history-copy-link-btn"
                              aria-label={
                                item.sculptureId && !isDeletedExecutedItem(item)
                                  ? 'Copy artwork share link'
                                  : 'Copy land share link'
                              }
                              title={isCopied ? 'Copied!' : 'Copy link'}
                              onClick={(e) => handleCopyCardLink(e, copyKey, historyShareUrl)}
                            >
                              {isCopied ? '✓' : <XeroIcon emoji="🔗" size={12} />}
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
