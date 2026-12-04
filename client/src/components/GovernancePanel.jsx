import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { buildParcelShareUrl, resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { triggerHaptic } from '../utils/haptics.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import CopyLinkIcon from './CopyLinkIcon.jsx';
import InfoTip from './InfoTip.jsx';
import LandIsometricPreview from './LandIsometricPreview.jsx';
import DaoStatsPanel from './DaoStatsPanel.jsx';
import XeroIcon from './XeroIcon.jsx';

const QUEUE_FILTER_OPTIONS = [
  { key: 'all', label: 'All Queues', emoji: '📋' },
  { key: 'trigger', label: 'Triggers', emoji: '⚡' },
  { key: 'link', label: 'Links', emoji: '🔗' },
  { key: 'edit', label: 'Edits', emoji: '✏️' },
  { key: 'dao_config', label: 'DAO Config', emoji: '🏛️' },
  { key: 'dao_treasury', label: 'Treasury', emoji: '💰' },
  { key: 'transport', label: 'Transport', emoji: '🌀' },
  { key: 'activity', label: 'Activity', emoji: '🎮' }
];

const QUEUE_LABELS = {
  trigger: 'Trigger',
  link: 'Link',
  edit: 'Edit',
  dao_config: 'DAO Config',
  dao_treasury: 'Treasury',
  transport: 'Transport',
  activity: 'Activity'
};

function formatStatusBadge(status) {
  if (status === 'accepted') return { label: 'Accepted', cls: 'is-accepted' };
  if (status === 'rejected') return { label: 'Rejected', cls: 'is-rejected' };
  if (status === 'expired') return { label: 'Expired', cls: 'is-expired' };
  return { label: 'Pending', cls: 'is-pending' };
}

/**
 * SPRAY.LAND Governance & Proposal Hub (Mobile & Desktop).
 * - Governed Lands list with isometric preview + Create / Manage / Copy quick icons (PRD Sec 3.5).
 * - Manage Proposals tab with separate typed queues and strict Accept / Reject actions (PRD Sec 3.6).
 * - Create Proposal tab for Land DAO settings, treasury spends, Triggers, Links, and edits.
 */
export default function GovernancePanel({
  open = true,
  user = null,
  initialTab = 'lands',
  initialParcelId = '',
  initialProposalId = '',
  userLocation = null,
  isMobile = false,
  onOpenLandManage = null,
  onOpenActivities = null,
  onFocusParcel = null,
  onGovernanceChanged = null,
  onOpenLogin = null,
  onClose
}) {
  const [activeTab, setActiveTab] = useState(
    initialTab === 'create' ||
      initialTab === 'manage' ||
      initialTab === 'lands' ||
      initialTab === 'stats'
      ? initialTab
      : 'lands'
  );
  const [governedLands, setGovernedLands] = useState([]);
  const [selectedParcelId, setSelectedParcelId] = useState(initialParcelId || '');
  const [daoDetail, setDaoDetail] = useState(null);
  const [proposals, setProposals] = useState([]);
  const [queueFilter, setQueueFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('pending');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedParcelId, setCopiedParcelId] = useState('');
  const [transportPolicyByProp, setTransportPolicyByProp] = useState({});

  // Create Proposal form state
  const [propQueueType, setPropQueueType] = useState('dao_config');
  const [propTitle, setPropTitle] = useState('');
  const [propSummary, setPropSummary] = useState('');
  const [propPublicEditMode, setPropPublicEditMode] = useState('proposal_required');
  const [propPresenceChat, setPropPresenceChat] = useState(false);
  const [propPresenceProposals, setPropPresenceProposals] = useState(false);
  const [propPresenceMajor, setPropPresenceMajor] = useState(false);
  const [propPolMajor, setPropPolMajor] = useState(false);
  const [propTreasuryRecipient, setPropTreasuryRecipient] = useState('');
  const [propTreasuryAmountEth, setPropTreasuryAmountEth] = useState('0.1');
  const [propTriggerType, setPropTriggerType] = useState('press_tap');
  const [propTriggerAction, setPropTriggerAction] = useState('notify');
  const [propLinkUrl, setPropLinkUrl] = useState('');
  const [propLinkDirection, setPropLinkDirection] = useState('bidirectional');

  const backdropProps = useSafeBackdropClose(onClose);

  useEffect(() => {
    if (
      initialTab === 'create' ||
      initialTab === 'manage' ||
      initialTab === 'lands' ||
      initialTab === 'stats'
    ) {
      setActiveTab(initialTab);
    }
  }, [initialTab, open]);

  useEffect(() => {
    if (!open) return;
    setSelectedParcelId(initialParcelId || '');
  }, [initialParcelId, open]);

  useEffect(() => {
    if (!open || !initialProposalId) return;
    setQueueFilter('all');
  }, [initialProposalId, open]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const loadGovernanceData = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const govRes = await api.listGovernedLands();
      const landsList = (Array.isArray(govRes?.lands) ? [...govRes.lands] : []).sort((a, b) => {
        const pendingDiff = Number(b?.pendingProposals || 0) - Number(a?.pendingProposals || 0);
        if (pendingDiff !== 0) return pendingDiff;
        const daoDiff = (b?.governanceMode === 'dao' ? 1 : 0) - (a?.governanceMode === 'dao' ? 1 : 0);
        if (daoDiff !== 0) return daoDiff;
        return String(a?.displayName || a?.parcelId || '').localeCompare(
          String(b?.displayName || b?.parcelId || '')
        );
      });
      setGovernedLands(landsList);

      // Keep selectedParcelId === '' as "All My Governed Lands" so Manage Proposals shows
      // proposals across every governed land instead of locking onto landsList[0].
      const daoTargetParcel = selectedParcelId || landsList[0]?.parcelId || '';

      const [propRes, daoRes] = await Promise.all([
        api.listProposals(
          selectedParcelId
            ? { parcelId: selectedParcelId, limit: 120 }
            : { governedOnly: true, limit: 120 }
        ),
        daoTargetParcel
          ? api.getLandDao(daoTargetParcel).catch(() => null)
          : Promise.resolve(null)
      ]);
      const loadedProposals = Array.isArray(propRes?.proposals) ? propRes.proposals : [];
      setProposals(loadedProposals);
      if (initialProposalId) {
        const matched = loadedProposals.find(
          (p) => String(p?.id || '') === String(initialProposalId)
        );
        if (matched && matched.status && matched.status !== 'pending') {
          setStatusFilter('all');
        }
      }
      setDaoDetail(daoRes);
      if (daoRes?.dao) {
        setPropPresenceChat(Boolean(daoRes.dao.requirePresenceChat));
        setPropPresenceProposals(Boolean(daoRes.dao.requirePresenceProposals));
        setPropPresenceMajor(Boolean(daoRes.dao.requirePresenceMajorDecisions));
        setPropPolMajor(Boolean(daoRes.dao.requirePolMajorDecisions));
      }
      if (daoRes?.landSettings?.publicEditMode) {
        setPropPublicEditMode(daoRes.landSettings.publicEditMode);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Could not load governance data.');
    } finally {
      setLoading(false);
    }
  }, [user?.id, selectedParcelId, initialProposalId]);

  useEffect(() => {
    if (open && user?.id) {
      loadGovernanceData();
    }
  }, [open, user?.id, loadGovernanceData]);

  const landByParcelId = useMemo(() => {
    const map = new Map();
    for (const l of governedLands) {
      if (l?.parcelId) {
        map.set(String(l.parcelId).toUpperCase(), l);
      }
    }
    return map;
  }, [governedLands]);

  const selectedLand = useMemo(
    () =>
      (selectedParcelId
        ? governedLands.find(
            (l) => String(l.parcelId).toUpperCase() === String(selectedParcelId).toUpperCase()
          )
        : null) ||
      governedLands[0] ||
      null,
    [governedLands, selectedParcelId]
  );

  const pendingTotal = useMemo(
    () => governedLands.reduce((acc, l) => acc + Number(l.pendingProposals || 0), 0),
    [governedLands]
  );

  const filteredProposals = useMemo(() => {
    const list = (proposals || []).filter((p) => {
      if (queueFilter !== 'all' && p.queueType !== queueFilter) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      return true;
    });
    if (initialProposalId && list.length > 1) {
      const targetStr = String(initialProposalId);
      list.sort((a, b) => {
        const aHit = String(a?.id || '') === targetStr ? 1 : 0;
        const bHit = String(b?.id || '') === targetStr ? 1 : 0;
        return bHit - aHit;
      });
    }
    return list;
  }, [proposals, queueFilter, statusFilter, initialProposalId]);

  const queueCounts = useMemo(() => {
    const counts = { all: 0 };
    for (const p of proposals || []) {
      if (statusFilter !== 'all' && p.status !== statusFilter) continue;
      counts.all += 1;
      counts[p.queueType] = (counts[p.queueType] || 0) + 1;
    }
    return counts;
  }, [proposals, statusFilter]);

  const handleCopyLandLink = async (land) => {
    if (!land?.parcelId) return;
    triggerHaptic('tap');
    const url = buildParcelShareUrl({
      parcelId: land.parcelId,
      customName: land.customName || land.displayName || ''
    });
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedParcelId(land.parcelId);
      notifySettingsSaved(`Copied link for ${land.displayName || land.parcelId}`);
      setTimeout(() => setCopiedParcelId(''), 1800);
    }
  };

  const handleDecision = async (proposal, decision) => {
    if (!proposal?.id || busyId) return;
    triggerHaptic('tap');
    setBusyId(`${proposal.id}:${decision}`);
    setErrorMsg('');
    setNotice('');
    try {
      const chosenPolicy =
        proposal.action === 'approve_transport_inbound'
          ? transportPolicyByProp[proposal.id] ||
            proposal.payload?.featurePersistencePolicy ||
            'keep_all'
          : undefined;
      const payload = {
        decision,
        ...(chosenPolicy ? { featurePersistencePolicy: chosenPolicy } : {}),
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng, accuracy: userLocation.accuracy }
          : {})
      };
      const res =
        proposal.governanceMode === 'dao'
          ? await api.voteDaoProposal(proposal.parcelId, proposal.id, payload)
          : await api.respondToProposal(proposal.id, payload);
      triggerHaptic('success');
      const statusText =
        res?.status === 'pending'
          ? `Vote recorded (${res.acceptCount}/${res.requiredApprovals} accepts)`
          : `Proposal ${res?.status || decision}`;
      setNotice(statusText);
      notifySettingsSaved(statusText);
      await loadGovernanceData();
      onGovernanceChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || `Could not ${decision} proposal.`);
    } finally {
      setBusyId('');
    }
  };

  const handleCreateProposalSubmit = async (e) => {
    e.preventDefault();
    const targetParcelId = selectedLand?.parcelId || selectedParcelId;
    if (!targetParcelId) {
      setErrorMsg('Select a Land first.');
      return;
    }
    if (!propTitle.trim()) {
      setErrorMsg('Enter a clear proposal title.');
      return;
    }
    triggerHaptic('tap');
    setBusyId('create');
    setErrorMsg('');
    setNotice('');
    try {
      const isDao = Boolean(daoDetail?.active || selectedLand?.governanceMode === 'dao');
      const effectiveQueue = !isDao && (propQueueType === 'dao_config' || propQueueType === 'dao_treasury')
        ? 'edit'
        : propQueueType;

      let action = 'update_land_settings';
      let payload = {};
      if (effectiveQueue === 'dao_config') {
        action = 'update_dao_config';
        payload = {
          publicEditMode: propPublicEditMode,
          requirePresenceChat: propPresenceChat,
          requirePresenceProposals: propPresenceProposals,
          requirePresenceMajorDecisions: propPresenceMajor,
          requirePolMajorDecisions: propPolMajor
        };
      } else if (effectiveQueue === 'dao_treasury') {
        action = 'treasury_spend';
        const ethNum = Number(propTreasuryAmountEth || 0);
        if (!Number.isFinite(ethNum) || ethNum <= 0) {
          throw new Error('Enter a valid amount greater than 0.');
        }
        const weiBig = BigInt(Math.round(ethNum * 1e6)) * 1_000_000_000_000n;
        payload = {
          recipient: propTreasuryRecipient.trim(),
          amountWei: weiBig.toString(),
          tokenSymbol: 'ETH'
        };
      } else if (effectiveQueue === 'trigger') {
        action = 'create_trigger';
        payload = {
          triggerInput: {
            triggerType: propTriggerType,
            name: propTitle.trim(),
            description: propSummary.trim(),
            actionType: propTriggerAction
          }
        };
      } else if (effectiveQueue === 'link') {
        action = 'create_link';
        payload = {
          linkInput: {
            linkType: 'web',
            direction: propLinkDirection,
            title: propTitle.trim(),
            description: propSummary.trim(),
            targetUrl: propLinkUrl.trim()
          }
        };
      } else {
        action = 'update_land_settings';
        payload = { publicEditMode: propPublicEditMode, note: propSummary.trim() };
      }

      const locFields =
        userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng, accuracy: userLocation.accuracy }
          : {};

      if (isDao) {
        await api.createDaoProposal(targetParcelId, {
          queueType: effectiveQueue,
          action,
          title: propTitle.trim(),
          summary: propSummary.trim(),
          payload,
          ...locFields
        });
      } else {
        await api.createProposal({
          parcelId: targetParcelId,
          queueType: effectiveQueue,
          action,
          title: propTitle.trim(),
          summary: propSummary.trim(),
          payload,
          ...locFields
        });
      }

      triggerHaptic('success');
      setPropTitle('');
      setPropSummary('');
      setPropLinkUrl('');
      setNotice('Proposal queued! All members notified across Chat, App & Paired Agents.');
      notifySettingsSaved('Proposal submitted');
      setActiveTab('manage');
      setStatusFilter('pending');
      setQueueFilter('all');
      await loadGovernanceData();
      onGovernanceChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not create proposal.');
    } finally {
      setBusyId('');
    }
  };

  if (!open) return null;

  const isSelectedDao = Boolean(daoDetail?.active || selectedLand?.governanceMode === 'dao');

  return (
    <div
      className={`modal-backdrop gov-backdrop ${isMobile ? 'is-mobile' : ''}`}
      data-testid="governance-panel-backdrop"
      {...backdropProps}
    >
      <div
        className={`modal-sheet gov-sheet ${isMobile ? 'is-mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Land Governance and Proposals"
        data-testid="governance-panel"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="gov-header">
          <div className="gov-header-title">
            <XeroIcon emoji="🏛️" size={20} />
            <h2>Governance</h2>
            {pendingTotal > 0 && (
              <span className="gov-badge-count" data-testid="gov-total-pending-badge">
                {pendingTotal}
              </span>
            )}
            <InfoTip title="Land Governance & Proposals" mode="popover" align="left">
              Manage all Lands you hold or co-govern in a Land DAO. Proposals are separated by type
              (Triggers, Links, Edits, DAO Config, Treasury) and use strictly{' '}
              <strong>Accept</strong> or <strong>Reject</strong> decisions. Alerts sync across Chat,
              in-app Notifications, and paired AI agents.
            </InfoTip>
          </div>
          <div className="prim-header-actions">
            {onOpenActivities && (
              <button
                type="button"
                className="btn btn-sm btn-outline"
                data-testid="gov-open-activities-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  onOpenActivities(selectedLand?.parcelId || selectedParcelId || '');
                }}
              >
                <XeroIcon emoji="🎮" size={14} />
                <span>Activities</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm gov-close-btn"
              data-testid="governance-close-btn"
              onClick={() => {
                triggerHaptic('tap');
                onClose?.();
              }}
              aria-label="Close Governance"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Primary 4-Tab Switcher (thumb-friendly >= 44px) */}
        <div className="gov-tabs has-4-tabs" role="tablist" aria-label="Governance sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'lands'}
            data-testid="gov-tab-lands"
            className={`gov-tab-btn ${activeTab === 'lands' ? 'is-active' : ''}`}
            onClick={() => {
              triggerHaptic('tap');
              setActiveTab('lands');
            }}
          >
            <XeroIcon emoji="🗺️" size={14} />
            <span>
              {isMobile ? `Lands (${governedLands.length})` : `Governed Lands (${governedLands.length})`}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manage'}
            data-testid="gov-tab-manage"
            className={`gov-tab-btn ${activeTab === 'manage' ? 'is-active' : ''}`}
            onClick={() => {
              triggerHaptic('tap');
              setActiveTab('manage');
            }}
          >
            <XeroIcon emoji="🗳️" size={14} />
            <span>
              {isMobile
                ? `Proposals${pendingTotal > 0 ? ` (${pendingTotal})` : ''}`
                : `Manage Proposals${pendingTotal > 0 ? ` (${pendingTotal})` : ''}`}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'create'}
            data-testid="gov-tab-create"
            className={`gov-tab-btn ${activeTab === 'create' ? 'is-active' : ''}`}
            onClick={() => {
              triggerHaptic('tap');
              setActiveTab('create');
            }}
          >
            <XeroIcon emoji="➕" size={14} />
            <span>{isMobile ? 'Create' : 'Create Proposal'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stats'}
            data-testid="gov-tab-stats"
            className={`gov-tab-btn ${activeTab === 'stats' ? 'is-active' : ''}`}
            onClick={() => {
              triggerHaptic('tap');
              setActiveTab('stats');
            }}
          >
            <XeroIcon emoji="📊" size={14} />
            <span>{isMobile ? 'Stats' : 'Stats & Treasury'}</span>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="gov-body">
          {!user ? (
            <div className="gov-empty-card">
              <p>Sign in with Google to view your governed Lands, activate a Land DAO, or vote on proposals.</p>
              {onOpenLogin && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    onClose?.();
                    onOpenLogin();
                  }}
                >
                  <XeroIcon emoji="🔐" size={15} /> Sign In
                </button>
              )}
            </div>
          ) : (
            <>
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

              {/* TAB 1: GOVERNED LANDS (PRD Sec 3.5: preview + Create / Manage / Copy icons) */}
              {activeTab === 'lands' && (
                <div className="gov-lands-section" data-testid="gov-lands-list">
                  {loading && governedLands.length === 0 ? (
                    <div className="gov-empty-card">Loading your governed Lands…</div>
                  ) : governedLands.length === 0 ? (
                    <div className="gov-empty-card">
                      <strong>No governed Lands yet</strong>
                      <p>
                        Claim a Land or join a Land Chat to become one of the first N members of a
                        Land DAO (3-of-5, 5-of-9, or 6-of-11).
                      </p>
                    </div>
                  ) : (
                    <div className="gov-land-grid">
                      {governedLands.map((land) => {
                        const displayName = resolveLandDisplayName(
                          { customName: land.customName, displayName: land.displayName },
                          { defaultName: land.parcelId }
                        );
                        const isDao = land.governanceMode === 'dao';
                        const isSelected =
                          String(land.parcelId).toUpperCase() ===
                          String(selectedParcelId).toUpperCase();
                        return (
                          <article
                            key={land.parcelId}
                            className={`gov-land-card ${isSelected ? 'is-selected' : ''}`}
                            data-testid={`gov-land-card-${land.parcelId}`}
                          >
                            <div
                              className="gov-land-preview-wrap"
                              onClick={() => {
                                setSelectedParcelId(land.parcelId);
                                onFocusParcel?.(land.parcelId);
                              }}
                            >
                              <LandIsometricPreview
                                parcel={{
                                  parcelId: land.parcelId,
                                  customName: land.customName || land.displayName,
                                  centerLat: land.centerLat,
                                  centerLng: land.centerLng
                                }}
                                width={120}
                                height={86}
                              />
                            </div>
                            <div className="gov-land-meta">
                              <div className="gov-land-title-row">
                                <strong className="gov-land-name">{displayName}</strong>
                                <span
                                  className={`gov-mode-pill ${isDao ? 'is-dao' : 'is-owner'}`}
                                >
                                  {isDao ? `🏛️ ${land.preset} DAO` : '👑 Landholder'}
                                </span>
                              </div>
                              <div className="gov-land-sub">
                                <span className="mono">{land.parcelId}</span>
                                {isDao && <span>· Seat #{land.seatIndex}</span>}
                                {Number(land.pendingProposals || 0) > 0 && (
                                  <span className="gov-pending-chip">
                                    {land.pendingProposals} pending
                                  </span>
                                )}
                              </div>
                              {/* PRD Sec 3.5 exact 3 action icons: Create, Manage, Copy */}
                              <div className="gov-land-actions">
                                <button
                                  type="button"
                                  className="btn btn-sm gov-icon-action"
                                  data-testid={`gov-land-create-${land.parcelId}`}
                                  title="Create Proposal for this Land"
                                  aria-label={`Create proposal on ${displayName}`}
                                  onClick={() => {
                                    triggerHaptic('tap');
                                    setSelectedParcelId(land.parcelId);
                                    setActiveTab('create');
                                  }}
                                >
                                  <XeroIcon emoji="➕" size={14} />
                                  <span>Create</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm gov-icon-action"
                                  data-testid={`gov-land-manage-${land.parcelId}`}
                                  title="Manage Proposals & Settings"
                                  aria-label={`Manage ${displayName}`}
                                  onClick={() => {
                                    triggerHaptic('tap');
                                    setSelectedParcelId(land.parcelId);
                                    setActiveTab('manage');
                                  }}
                                >
                                  <XeroIcon emoji="⚙️" size={14} />
                                  <span>Manage</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm gov-icon-action"
                                  data-testid={`gov-land-copy-${land.parcelId}`}
                                  title="Copy Land Link"
                                  aria-label={`Copy link for ${displayName}`}
                                  onClick={() => handleCopyLandLink(land)}
                                >
                                  <CopyLinkIcon size={14} />
                                  <span>
                                    {copiedParcelId === land.parcelId ? 'Copied' : 'Copy'}
                                  </span>
                                </button>
                                {onOpenLandManage && (
                                  <button
                                    type="button"
                                    className="btn btn-sm gov-icon-action"
                                    title="Open Land Settings & DAO Activation"
                                    aria-label={`Land Settings for ${displayName}`}
                                    onClick={() => {
                                      triggerHaptic('tap');
                                      onClose?.();
                                      onOpenLandManage(land.parcelId);
                                    }}
                                  >
                                    <XeroIcon emoji="🛠️" size={14} />
                                    <span>Settings</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: MANAGE PROPOSALS (Separate Typed Queues + Accept / Reject ONLY) */}
              {activeTab === 'manage' && (
                <div className="gov-manage-section" data-testid="gov-manage-section">
                  {governedLands.length > 0 && (
                    <div className="gov-land-picker-row">
                      <label htmlFor="gov-manage-parcel-select">Land</label>
                      <select
                        id="gov-manage-parcel-select"
                        data-testid="gov-manage-parcel-select"
                        className="input gov-select"
                        value={selectedParcelId}
                        onChange={(e) => setSelectedParcelId(e.target.value)}
                      >
                        <option value="">
                          All My Governed Lands ({governedLands.length})
                          {pendingTotal > 0 ? ` · ${pendingTotal} pending` : ''}
                        </option>
                        {governedLands.map((l) => (
                          <option key={l.parcelId} value={l.parcelId}>
                            {l.displayName || l.parcelId} (
                            {l.governanceMode === 'dao' ? l.preset : 'Owner'})
                            {Number(l.pendingProposals || 0) > 0
                              ? ` · ${l.pendingProposals} pending`
                              : ''}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Filter proposal status"
                        data-testid="gov-manage-status-select"
                        className="input gov-select-sm"
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                      >
                        <option value="pending">Pending</option>
                        <option value="accepted">Accepted</option>
                        <option value="rejected">Rejected</option>
                        <option value="all">All</option>
                      </select>
                    </div>
                  )}

                  {/* Separate Typed Queue Pills */}
                  <div className="gov-queue-pills" role="group" aria-label="Proposal queues">
                    {QUEUE_FILTER_OPTIONS.map((q) => {
                      const count = queueCounts[q.key] || 0;
                      return (
                        <button
                          key={q.key}
                          type="button"
                          data-testid={`gov-queue-pill-${q.key}`}
                          className={`gov-queue-pill ${queueFilter === q.key ? 'is-active' : ''}`}
                          onClick={() => {
                            triggerHaptic('tap');
                            setQueueFilter(q.key);
                          }}
                        >
                          <span>{q.emoji}</span>
                          <span>{q.label}</span>
                          {count > 0 && <span className="gov-pill-num">{count}</span>}
                        </button>
                      );
                    })}
                  </div>

                  {loading && proposals.length === 0 ? (
                    <div className="gov-empty-card">Loading proposals…</div>
                  ) : filteredProposals.length === 0 ? (
                    <div className="gov-empty-card">
                      <strong>
                        No {statusFilter === 'all' ? '' : `${statusFilter} `}proposals in this queue
                      </strong>
                      <p>
                        Community edits, agent proposals, Triggers, Links, and DAO votes appear here
                        grouped by type.
                      </p>
                      {selectedParcelId && pendingTotal > 0 ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-testid="gov-show-all-lands-btn"
                          style={{ marginTop: 10 }}
                          onClick={() => {
                            triggerHaptic('tap');
                            setSelectedParcelId('');
                            setQueueFilter('all');
                            setStatusFilter('pending');
                          }}
                        >
                          View all {pendingTotal} pending proposal{pendingTotal === 1 ? '' : 's'}{' '}
                          across all lands
                        </button>
                      ) : proposals.length > 0 && (queueFilter !== 'all' || statusFilter !== 'all') ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-testid="gov-reset-filters-btn"
                          style={{ marginTop: 10 }}
                          onClick={() => {
                            triggerHaptic('tap');
                            setQueueFilter('all');
                            setStatusFilter('all');
                          }}
                        >
                          Show all {proposals.length} proposal{proposals.length === 1 ? '' : 's'}
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="gov-proposal-list">
                      {filteredProposals.map((p) => {
                        const badge = formatStatusBadge(p.status);
                        const isTarget =
                          initialProposalId && String(p.id) === String(initialProposalId);
                        const matchedLand = p.parcelId
                          ? landByParcelId.get(String(p.parcelId).toUpperCase())
                          : null;
                        const landLabel = resolveLandDisplayName(
                          {
                            customName: matchedLand?.customName || p.landDisplayName || '',
                            displayName: matchedLand?.displayName || p.landDisplayName || ''
                          },
                          { defaultName: '' }
                        );
                        const required = Math.max(1, Number(p.requiredApprovals || 1));
                        const pct = Math.min(
                          100,
                          Math.round((Number(p.acceptCount || 0) / required) * 100)
                        );
                        return (
                          <article
                            key={p.id}
                            className={`gov-proposal-card ${isTarget ? 'is-highlighted' : ''}`}
                            data-testid={`gov-proposal-card-${p.id}`}
                          >
                            <div className="gov-prop-top">
                              <span className="gov-prop-queue-tag">
                                {QUEUE_LABELS[p.queueType] || p.queueType}
                              </span>
                              <span className={`gov-prop-status ${badge.cls}`}>{badge.label}</span>
                              {p.proposerRole === 'ai_agent' && (
                                <span className="gov-prop-agent-tag">🤖 AI Agent</span>
                              )}
                              {p.requiresPresence && (
                                <span className="gov-prop-presence-tag">
                                  📍 {p.requiresPol ? 'GPS + Camera PoL' : 'On-Land GPS'}
                                </span>
                              )}
                            </div>

                            <h3 className="gov-prop-title">{p.title}</h3>
                            {p.summary && <p className="gov-prop-summary">{p.summary}</p>}

                            <div className="gov-prop-meta mono">
                              {landLabel &&
                              landLabel !== 'Land' &&
                              landLabel.toUpperCase() !== String(p.parcelId || '').toUpperCase() ? (
                                <span>
                                  📍 {landLabel} ({p.parcelId})
                                </span>
                              ) : (
                                <span>{p.parcelId}</span>
                              )}
                              <span>· by {p.proposerName || p.proposerRole}</span>
                              <span>
                                · {p.acceptCount}/{required} accepts · {p.rejectCount} rejects
                              </span>
                            </div>

                            {p.governanceMode === 'dao' && (
                              <div className="gov-quorum-bar" aria-label="Quorum progress">
                                <div className="gov-quorum-fill" style={{ width: `${pct}%` }} />
                              </div>
                            )}

                            {/* PRD Sec 3.3 + User Decision A1: Landholder/DAO chooses feature persistence on inbound Transport */}
                            {p.status === 'pending' && p.action === 'approve_transport_inbound' && (
                              <div
                                className="gov-transport-policy-box"
                                data-testid={`gov-transport-policy-${p.id}`}
                              >
                                <label htmlFor={`gov-tp-${p.id}`}>
                                  Incoming Object Features (
                                  {Number(p.payload?.attachedTriggersCount || 0)}{' '}
                                  {Number(p.payload?.attachedTriggersCount || 0) === 1 ? 'Trigger' : 'Triggers'} ·{' '}
                                  {Number(p.payload?.attachedLinksCount || 0)}{' '}
                                  {Number(p.payload?.attachedLinksCount || 0) === 1 ? 'Link' : 'Links'})
                                </label>
                                <select
                                  id={`gov-tp-${p.id}`}
                                  className="input"
                                  data-testid={`gov-transport-policy-select-${p.id}`}
                                  value={
                                    transportPolicyByProp[p.id] ||
                                    p.payload?.featurePersistencePolicy ||
                                    'keep_all'
                                  }
                                  onChange={(e) =>
                                    setTransportPolicyByProp((prev) => ({
                                      ...prev,
                                      [p.id]: e.target.value
                                    }))
                                  }
                                >
                                  <option value="keep_all">
                                    Keep all Triggers &amp; Links (Default)
                                  </option>
                                  <option value="keep_links_only">
                                    Keep Surface Links only (Strip Triggers)
                                  </option>
                                  <option value="strip_all">
                                    Strip all Triggers &amp; Links
                                  </option>
                                </select>
                              </div>
                            )}

                            {/* PRD Sec 3.6: Strictly Accept or Reject ONLY */}
                            {p.status === 'pending' && (
                              <div className="gov-decision-row">
                                <button
                                  type="button"
                                  className="btn gov-btn-accept"
                                  data-testid={`gov-accept-btn-${p.id}`}
                                  disabled={busyId !== ''}
                                  onClick={() => handleDecision(p, 'accept')}
                                >
                                  {busyId === `${p.id}:accept` ? 'Accepting…' : '✓ Accept'}
                                </button>
                                <button
                                  type="button"
                                  className="btn gov-btn-reject"
                                  data-testid={`gov-reject-btn-${p.id}`}
                                  disabled={busyId !== ''}
                                  onClick={() => handleDecision(p, 'reject')}
                                >
                                  {busyId === `${p.id}:reject` ? 'Rejecting…' : '✕ Reject'}
                                </button>
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: CREATE PROPOSAL */}
              {activeTab === 'create' && (
                <form
                  className="gov-create-form"
                  data-testid="gov-create-form"
                  onSubmit={handleCreateProposalSubmit}
                >
                  <div className="gov-field">
                    <label htmlFor="gov-create-parcel">Target Land</label>
                    <select
                      id="gov-create-parcel"
                      className="input"
                      value={selectedLand?.parcelId || selectedParcelId}
                      onChange={(e) => setSelectedParcelId(e.target.value)}
                      required
                    >
                      {governedLands.length === 0 && (
                        <option value={selectedParcelId || ''}>
                          {selectedParcelId || 'No Land selected'}
                        </option>
                      )}
                      {governedLands.map((l) => (
                        <option key={l.parcelId} value={l.parcelId}>
                          {l.displayName || l.parcelId} (
                          {l.governanceMode === 'dao' ? `${l.preset} DAO` : 'Landholder'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="gov-field">
                    <div className="gov-field-head">
                      <label htmlFor="gov-create-queue">Proposal Queue</label>
                      <InfoTip title="Separate Proposal Queues">
                        Each proposal routes into its own typed queue so DAO members and Landholders
                        can review Triggers, Links, Land Config, and Treasury Spends cleanly without
                        clutter.
                      </InfoTip>
                    </div>
                    <select
                      id="gov-create-queue"
                      className="input"
                      data-testid="gov-create-queue-select"
                      value={propQueueType}
                      onChange={(e) => setPropQueueType(e.target.value)}
                    >
                      {isSelectedDao && <option value="dao_config">🏛️ DAO Config &amp; Presence</option>}
                      {isSelectedDao && <option value="dao_treasury">💰 DAO Treasury Spend</option>}
                      <option value="trigger">⚡ Add Trigger</option>
                      <option value="link">🔗 Attach Link</option>
                      <option value="edit">✏️ Land Settings / Edit</option>
                    </select>
                  </div>

                  <div className="gov-field">
                    <label htmlFor="gov-create-title">Title</label>
                    <input
                      id="gov-create-title"
                      className="input"
                      data-testid="gov-create-title-input"
                      maxLength={120}
                      placeholder="Short, clear title for voters"
                      value={propTitle}
                      onChange={(e) => setPropTitle(e.target.value)}
                      required
                    />
                  </div>

                  <div className="gov-field">
                    <label htmlFor="gov-create-summary">Summary</label>
                    <textarea
                      id="gov-create-summary"
                      className="input"
                      rows={2}
                      maxLength={400}
                      placeholder="Explain what changes if accepted…"
                      value={propSummary}
                      onChange={(e) => setPropSummary(e.target.value)}
                    />
                  </div>

                  {/* Queue-Specific Progressive Fields */}
                  {(propQueueType === 'dao_config' || propQueueType === 'edit') && (
                    <div className="gov-subcard">
                      <div className="gov-field">
                        <label htmlFor="gov-public-edit-mode">Public Editing Mode</label>
                        <select
                          id="gov-public-edit-mode"
                          className="input"
                          value={propPublicEditMode}
                          onChange={(e) => setPropPublicEditMode(e.target.value)}
                        >
                          <option value="proposal_required">
                            Open to Proposals (default — approval required)
                          </option>
                          <option value="open_direct">Open Direct (community edits live)</option>
                          <option value="restricted">Restricted (Landholder / DAO only)</option>
                        </select>
                      </div>
                      {isSelectedDao && (
                        <div className="gov-toggle-stack">
                          <label className="gov-check-row">
                            <input
                              type="checkbox"
                              checked={propPresenceChat}
                              onChange={(e) => setPropPresenceChat(e.target.checked)}
                            />
                            <span>Require on-land GPS presence for Chat</span>
                          </label>
                          <label className="gov-check-row">
                            <input
                              type="checkbox"
                              checked={propPresenceProposals}
                              onChange={(e) => setPropPresenceProposals(e.target.checked)}
                            />
                            <span>Require on-land GPS presence to create proposals</span>
                          </label>
                          <label className="gov-check-row">
                            <input
                              type="checkbox"
                              checked={propPresenceMajor}
                              onChange={(e) => setPropPresenceMajor(e.target.checked)}
                            />
                            <span>Require on-land GPS presence for major decisions</span>
                          </label>
                          <label className="gov-check-row">
                            <input
                              type="checkbox"
                              checked={propPolMajor}
                              onChange={(e) => setPropPolMajor(e.target.checked)}
                            />
                            <span>Require camera Proof-of-Location (PoL) for major decisions</span>
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  {propQueueType === 'dao_treasury' && isSelectedDao && (
                    <div className="gov-subcard">
                      <div className="gov-field">
                        <label htmlFor="gov-treasury-recipient">Recipient 0x Address</label>
                        <input
                          id="gov-treasury-recipient"
                          className="input mono"
                          placeholder="0x..."
                          value={propTreasuryRecipient}
                          onChange={(e) => setPropTreasuryRecipient(e.target.value)}
                          required
                        />
                      </div>
                      <div className="gov-field">
                        <label htmlFor="gov-treasury-amount">Amount (Robinhood Chain ETH)</label>
                        <input
                          id="gov-treasury-amount"
                          type="number"
                          step="0.001"
                          min="0.0001"
                          className="input"
                          value={propTreasuryAmountEth}
                          onChange={(e) => setPropTreasuryAmountEth(e.target.value)}
                          required
                        />
                      </div>
                    </div>
                  )}

                  {propQueueType === 'trigger' && (
                    <div className="gov-subcard">
                      <div className="gov-field">
                        <label htmlFor="gov-trigger-type">Trigger Type</label>
                        <select
                          id="gov-trigger-type"
                          className="input"
                          value={propTriggerType}
                          onChange={(e) => setPropTriggerType(e.target.value)}
                        >
                          <option value="press_tap">👆 Press / Tap</option>
                          <option value="move_drag">✋ Move / Drag</option>
                          <option value="proximity_enter">📍 Proximity / Enter</option>
                          <option value="chat_command">💬 Chat Command</option>
                        </select>
                      </div>
                      <div className="gov-field">
                        <label htmlFor="gov-trigger-action">Action</label>
                        <select
                          id="gov-trigger-action"
                          className="input"
                          value={propTriggerAction}
                          onChange={(e) => setPropTriggerAction(e.target.value)}
                        >
                          <option value="notify">Show Notification</option>
                          <option value="reveal_hidden">Reveal Hidden Links</option>
                          <option value="open_link">Open Link</option>
                          <option value="reward">Reward / Faucet</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {propQueueType === 'link' && (
                    <div className="gov-subcard">
                      <div className="gov-field">
                        <label htmlFor="gov-link-url">Target HTTPS URL</label>
                        <input
                          id="gov-link-url"
                          type="url"
                          className="input"
                          placeholder="https://..."
                          value={propLinkUrl}
                          onChange={(e) => setPropLinkUrl(e.target.value)}
                          required
                        />
                      </div>
                      <div className="gov-field">
                        <label htmlFor="gov-link-dir">Direction</label>
                        <select
                          id="gov-link-dir"
                          className="input"
                          value={propLinkDirection}
                          onChange={(e) => setPropLinkDirection(e.target.value)}
                        >
                          <option value="bidirectional">⇄ Bidirectional (Pull &amp; Send)</option>
                          <option value="pull">↙ Pull</option>
                          <option value="send">↗ Send</option>
                        </select>
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="btn btn-primary gov-submit-btn"
                    data-testid="gov-create-submit-btn"
                    disabled={busyId !== ''}
                  >
                    {busyId === 'create' ? 'Submitting Proposal…' : 'Submit Proposal'}
                  </button>
                </form>
              )}

              {/* TAB 4: DESKTOP DAO STATS, PARTICIPATION & ROBINHOOD CHAIN TREASURY */}
              {activeTab === 'stats' && (
                <div className="gov-section" data-testid="gov-stats-tab-panel">
                  {governedLands.length > 0 && (
                    <div className="gov-land-picker-row">
                      <label htmlFor="gov-stats-land-select">Land</label>
                      <select
                        id="gov-stats-land-select"
                        className="input"
                        value={selectedLand?.parcelId || selectedParcelId}
                        onChange={(e) => setSelectedParcelId(e.target.value)}
                      >
                        {governedLands.map((l) => (
                          <option key={l.parcelId} value={l.parcelId}>
                            {l.displayName || l.parcelId} (
                            {l.governanceMode === 'dao' ? `${l.preset} DAO` : 'Owner'})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <DaoStatsPanel
                    parcelId={selectedLand?.parcelId || selectedParcelId}
                    daoDetail={daoDetail}
                    user={user}
                    onChanged={() => {
                      loadGovernanceData();
                      onGovernanceChanged?.();
                    }}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
