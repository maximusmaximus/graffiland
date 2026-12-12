import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ethers } from 'ethers';
import { buildParcelShareUrl, resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import { getAddressExplorerUrl } from '../utils/chainLinks.js';
import { buildLandOgShareUrl, copyToClipboard } from '../utils/clipboard.js';
import { triggerHaptic } from '../utils/haptics.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import { openShareHub } from '../utils/shareHistory.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import ShareIcon from './ShareIcon.jsx';
import DaoStatsPanel from './DaoStatsPanel.jsx';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls, useDesktopWindow } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';

const INITIAL_LANDS_VISIBLE = 24;

const QUEUE_FILTER_OPTIONS = [
  {
    key: 'all',
    label: 'All Queues',
    emoji: '📋',
    hint: 'Shows every proposal type together in one unified review list.'
  },
  {
    key: 'trigger',
    label: 'Triggers',
    emoji: '⚡',
    hint: 'Interactive events on a land (such as tap, drag, walk-in, or chat commands).'
  },
  {
    key: 'link',
    label: 'Links',
    emoji: '🔗',
    hint: 'Web or media links attached to a land surface or artwork.'
  },
  {
    key: 'edit',
    label: 'Edits',
    emoji: '✏️',
    hint: 'Changes to land editing rules, settings, or community updates.'
  },
  {
    key: 'dao_config',
    label: 'DAO Config',
    emoji: '🏛️',
    hint: 'Updates to Land DAO rules such as on-land GPS presence and camera verification.'
  },
  {
    key: 'dao_treasury',
    label: 'Treasury',
    emoji: '💰',
    hint: 'Requests to spend shared Land DAO treasury funds.'
  },
  {
    key: 'transport',
    label: 'Transport',
    emoji: '🌀',
    hint: 'Requests to move a 3D object onto or off a governed land.'
  },
  {
    key: 'activity',
    label: 'Activity',
    emoji: '🎮',
    hint: 'Playable games, quests, and interactive activities proposed for a land.'
  }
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

const QUEUE_DESCRIPTIONS = {
  trigger: 'Adds or updates an interactive Trigger event on this land.',
  link: 'Attaches or updates a Surface Link pointing visitors to an HTTPS destination.',
  edit: 'Updates this land’s editing permissions or settings.',
  dao_config: 'Changes governance rules, editing mode, or on-land presence requirements for this Land DAO.',
  dao_treasury: 'Spends shared Land DAO treasury funds once enough members vote Accept.',
  transport: 'Moves a 3D object between lands and lets you choose whether its Triggers and Links stay attached.',
  activity: 'Deploys or updates a playable Activity (such as a hunt or interactive game) on this land.'
};

function formatStatusBadge(status) {
  if (status === 'accepted') return { label: 'Accepted', cls: 'is-accepted' };
  if (status === 'rejected') return { label: 'Rejected', cls: 'is-rejected' };
  if (status === 'expired') return { label: 'Expired', cls: 'is-expired' };
  return { label: 'Pending', cls: 'is-pending' };
}

function formatProposerLabel(proposal) {
  const cleanName = String(proposal?.proposerName || '').trim();
  if (cleanName) return cleanName;
  const role = String(proposal?.proposerRole || '').trim();
  if (role === 'ai_agent') return 'AI Agent';
  if (role === 'dao_member') return 'DAO Member';
  if (role === 'co_curator') return 'First-Spark Co-Curator';
  if (role === 'landholder') return 'Landholder';
  return 'Community Member';
}

/**
 * Crisp, zero-WebGL isometric wireframe cube emblem for Governed Land cards.
 * Keeps browsing 50+ lands instant, readable, and free of squished map chrome.
 */
function GovLandCubeThumb({ isDao = false, hasPending = false }) {
  const stroke = isDao ? '#00f5d4' : hasPending ? '#ff6ba3' : '#ffd166';
  const fillTop = isDao
    ? 'rgba(0, 245, 212, 0.2)'
    : hasPending
    ? 'rgba(255, 62, 127, 0.22)'
    : 'rgba(255, 209, 102, 0.18)';
  const fillLeft = isDao
    ? 'rgba(0, 245, 212, 0.1)'
    : hasPending
    ? 'rgba(255, 62, 127, 0.12)'
    : 'rgba(255, 209, 102, 0.09)';
  const fillRight = isDao
    ? 'rgba(56, 189, 248, 0.12)'
    : hasPending
    ? 'rgba(255, 138, 178, 0.14)'
    : 'rgba(255, 184, 77, 0.12)';

  return (
    <svg
      width="48"
      height="48"
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className="gov-land-cube-svg"
    >
      <polygon points="24,6 40,15 24,24 8,15" fill={fillTop} stroke={stroke} strokeWidth="1.6" />
      <polygon points="8,15 24,24 24,42 8,33" fill={fillLeft} stroke={stroke} strokeWidth="1.5" />
      <polygon points="40,15 24,24 24,42 40,33" fill={fillRight} stroke={stroke} strokeWidth="1.5" />
      <line x1="24" y1="24" x2="24" y2="42" stroke={stroke} strokeWidth="1.4" strokeOpacity="0.85" />
    </svg>
  );
}

/**
 * SPRAY.LAND Governance & Proposal Hub (Mobile & Desktop).
 * - Governed Lands directory with search, quick filters, clean cards & quick actions.
 * - Manage Proposals tab with separate typed queues and strict Accept / Reject decisions.
 * - Create Proposal tab for Land DAO settings, treasury spends, Triggers, Links, and edits.
 * - Stats & Treasury tab for participation metrics and treasury ledger.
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
  const desktopWin = useDesktopWindow();
  const [isExpanded, setIsExpanded] = useState(false);
  const [governedLands, setGovernedLands] = useState([]);
  const [landsSearch, setLandsSearch] = useState('');
  const [landsFilter, setLandsFilter] = useState('all'); // 'all' | 'pending' | 'dao' | 'owner'
  const [visibleLandsCount, setVisibleLandsCount] = useState(INITIAL_LANDS_VISIBLE);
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
  const [propTreasuryAssetMode, setPropTreasuryAssetMode] = useState('native');
  const [propTreasuryTokenAddress, setPropTreasuryTokenAddress] = useState('');
  const [propTreasuryTokenSymbol, setPropTreasuryTokenSymbol] = useState('ETH');
  const [propTreasuryTokenDecimals, setPropTreasuryTokenDecimals] = useState(18);
  const [propTreasuryTokenMeta, setPropTreasuryTokenMeta] = useState(null);
  const [propTreasuryLookupBusy, setPropTreasuryLookupBusy] = useState(false);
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
    if (!open || desktopWin?.isMinimized || typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, desktopWin?.isMinimized, onClose]);

  useEffect(() => {
    setVisibleLandsCount(INITIAL_LANDS_VISIBLE);
  }, [landsSearch, landsFilter]);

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

  const landsCounts = useMemo(() => {
    let pending = 0;
    let dao = 0;
    let owner = 0;
    for (const l of governedLands) {
      if (Number(l.pendingProposals || 0) > 0) pending += 1;
      if (l.governanceMode === 'dao') dao += 1;
      else owner += 1;
    }
    return { all: governedLands.length, pending, dao, owner };
  }, [governedLands]);

  const filteredLands = useMemo(() => {
    const q = landsSearch.trim().toLowerCase();
    return governedLands.filter((land) => {
      if (landsFilter === 'pending' && Number(land.pendingProposals || 0) <= 0) return false;
      if (landsFilter === 'dao' && land.governanceMode !== 'dao') return false;
      if (landsFilter === 'owner' && land.governanceMode === 'dao') return false;
      if (!q) return true;
      const name = resolveLandDisplayName(
        { customName: land.customName, displayName: land.displayName },
        { defaultName: land.parcelId }
      ).toLowerCase();
      return name.includes(q) || String(land.parcelId || '').toLowerCase().includes(q);
    });
  }, [governedLands, landsFilter, landsSearch]);

  const displayedLands = useMemo(() => {
    if (landsSearch.trim() || landsFilter !== 'all') return filteredLands;
    return filteredLands.slice(0, visibleLandsCount);
  }, [filteredLands, landsSearch, landsFilter, visibleLandsCount]);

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
    const cleanName = land.customName || land.displayName || '';
    const label = resolveLandDisplayName(land, { fallback: land.displayName || land.parcelId });
    const url =
      buildLandOgShareUrl({
        parcelId: land.parcelId,
        customName: cleanName,
        landName: label
      }) ||
      buildParcelShareUrl({
        parcelId: land.parcelId,
        customName: cleanName
      });
    const opened = openShareHub({
      kind: 'land',
      parcelId: land.parcelId,
      title: label,
      landName: label,
      shareUrl: url
    });
    if (opened) return;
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
      const effectiveQueue =
        !isDao && (propQueueType === 'dao_config' || propQueueType === 'dao_treasury')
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
        const isCustomErc20 = propTreasuryAssetMode === 'erc20';
        const cleanTokenAddr = isCustomErc20 ? propTreasuryTokenAddress.trim() : ethers.ZeroAddress;
        if (isCustomErc20 && (!cleanTokenAddr || !ethers.isAddress(cleanTokenAddr))) {
          throw new Error('Enter a valid 0x Robinhood Chain ERC-20 token address.');
        }
        const activeDecimals = isCustomErc20 ? Number(propTreasuryTokenDecimals ?? 18) : 18;
        if (!Number.isInteger(activeDecimals) || activeDecimals < 0 || activeDecimals > 36) {
          throw new Error('Token decimals must be a whole number between 0 and 36.');
        }
        const rawAmtStr = String(propTreasuryAmountEth || '').trim();
        let weiBig;
        try {
          weiBig = ethers.parseUnits(rawAmtStr, activeDecimals);
        } catch {
          throw new Error(`Enter a valid amount (up to ${activeDecimals} decimal places).`);
        }
        if (weiBig <= 0n) {
          throw new Error('Enter a valid amount greater than 0.');
        }
        payload = {
          recipient: propTreasuryRecipient.trim(),
          amountWei: weiBig.toString(),
          tokenAddress: cleanTokenAddr,
          tokenSymbol:
            (isCustomErc20 ? propTreasuryTokenSymbol : 'ETH').trim() ||
            (isCustomErc20 ? 'TOKEN' : 'ETH'),
          tokenDecimals: activeDecimals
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
        payload = { publicEditMode: propPublicEditMode };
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
      setNotice('Proposal queued! Reviewers will see it in their Notification Bell and Governance.');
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
  const selectedLandDisplayName = selectedLand
    ? resolveLandDisplayName(
        { customName: selectedLand.customName, displayName: selectedLand.displayName },
        { defaultName: selectedLand.parcelId }
      )
    : selectedParcelId;
  const expandedDesktop = !isMobile && (desktopWin ? desktopWin.isExpanded : isExpanded);

  return (
    <div
      className={`modal-backdrop gov-backdrop ${isMobile ? 'is-mobile' : ''} ${
        expandedDesktop ? 'is-expanded' : ''
      }`}
      data-testid="governance-panel-backdrop"
      {...backdropProps}
    >
      <div
        className={`modal-sheet gov-sheet ${isMobile ? 'is-mobile' : ''} ${
          expandedDesktop ? 'is-expanded' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-label="Land Governance and Proposals"
        data-testid="governance-panel"
        data-expanded={expandedDesktop ? 'true' : 'false'}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="gov-header">
          <div className="gov-header-title">
            {!isMobile && (
              <div className="gov-inline-group">
                <DesktopWindowControls
                  compact
                  viewLabel="Governance"
                  expandTestId="governance-expand-btn"
                  showMinimize={Boolean(desktopWin)}
                  isExpandedOverride={expandedDesktop}
                  onToggleExpandOverride={() => {
                    triggerHaptic('tap');
                    if (desktopWin) desktopWin.toggleExpand();
                    else setIsExpanded((prev) => !prev);
                  }}
                />
                <InfoTip title="Full-Screen View" mode="popover" align="left">
                  Minimize Governance to the bottom dock or expand to full screen on desktop so you
                  can browse more lands, proposals, and DAO tables side-by-side at once.
                </InfoTip>
              </div>
            )}
            <XeroIcon emoji="🏛️" size={20} />
            <h2>Governance</h2>
            {pendingTotal > 0 && (
              <span className="gov-badge-count" data-testid="gov-total-pending-badge">
                {pendingTotal} pending
              </span>
            )}
            <InfoTip title="How Governance Works" mode="popover" align="left">
              Governance is your control center for every land you own or co-govern in a Land DAO.
              Browse your lands, review incoming community or AI agent proposals with simple{' '}
              <strong>Accept</strong> or <strong>Reject</strong> decisions, submit new proposals,
              and track DAO participation and treasury activity.
            </InfoTip>
          </div>
          <div className="gov-header-actions">
            {onOpenActivities && (
              <div className="gov-inline-group">
                <button
                  type="button"
                  className="btn btn-sm btn-outline gov-header-pill-btn"
                  data-testid="gov-open-activities-btn"
                  onClick={() => {
                    triggerHaptic('tap');
                    onOpenActivities(selectedLand?.parcelId || selectedParcelId || '');
                  }}
                >
                  <XeroIcon emoji="🎮" size={14} />
                  <span>Activities</span>
                </button>
                <InfoTip title="Activities & Games" mode="popover" align="right">
                  Open the playable Activities Gallery and Builder to launch hunts, interactive
                  games, or quests directly on your lands.
                </InfoTip>
              </div>
            )}
            <button
              type="button"
              className="btn btn-sm gov-close-btn is-red-close-btn"
              data-testid="governance-close-btn"
              onClick={() => {
                triggerHaptic('tap');
                onClose?.();
              }}
              aria-label="Close Governance"
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>

        {/* Primary 4-Tab Navigation with per-tab (i) InfoTips */}
        <div className="gov-tabs has-4-tabs" role="tablist" aria-label="Governance sections">
          <div className={`gov-tab-item ${activeTab === 'lands' ? 'is-active' : ''}`}>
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
                {isMobile
                  ? `Lands (${governedLands.length})`
                  : `Governed Lands (${governedLands.length})`}
              </span>
            </button>
            <InfoTip title="Governed Lands" mode="popover" align="left">
              Lists every land you hold as an Owner or co-govern as a Land DAO member. Search by
              name, filter to lands with pending proposals, or jump straight into Manage, Settings,
              or the Map.
            </InfoTip>
          </div>

          <div className={`gov-tab-item ${activeTab === 'manage' ? 'is-active' : ''}`}>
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
            <InfoTip title="Manage Proposals" mode="popover" align="left">
              Shows proposals across all your governed lands in one place, grouped by type. Click{' '}
              <strong>Accept</strong> to approve or cast your DAO vote, or <strong>Reject</strong>{' '}
              to decline.
            </InfoTip>
          </div>

          <div className={`gov-tab-item ${activeTab === 'create' ? 'is-active' : ''}`}>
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
            <InfoTip title="Create Proposal" mode="popover" align="right">
              Submit a new Trigger, Link, land editing rule update, DAO configuration change, or
              Treasury spend request for any land you govern.
            </InfoTip>
          </div>

          <div className={`gov-tab-item ${activeTab === 'stats' ? 'is-active' : ''}`}>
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
            <InfoTip title="Stats & Treasury" mode="popover" align="right">
              View a land’s governance setup, active features, DAO member voting participation, and
              shared Treasury balance and history.
            </InfoTip>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="gov-body">
          {!user ? (
            <div className="gov-empty-card">
              <p>
                Sign in with Google to view your governed lands, activate a Land DAO, or vote on
                proposals.
              </p>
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

              {/* TAB 1: GOVERNED LANDS */}
              {activeTab === 'lands' && (
                <div className="gov-lands-section" data-testid="gov-lands-list">
                  {governedLands.length > 0 && (
                    <div className="gov-lands-toolbar">
                      <div className="gov-search-wrap">
                        <input
                          type="search"
                          className="input gov-search-input"
                          data-testid="gov-lands-search-input"
                          placeholder="Search your lands by name…"
                          aria-label="Search governed lands"
                          value={landsSearch}
                          onChange={(e) => setLandsSearch(e.target.value)}
                        />
                        {landsSearch && (
                          <button
                            type="button"
                            className="gov-search-clear"
                            aria-label="Clear land search"
                            onClick={() => setLandsSearch('')}
                          >
                            ✕
                          </button>
                        )}
                      </div>
                      <div className="gov-lands-filter-row">
                        <div className="gov-lands-filters" role="group" aria-label="Filter lands">
                          <button
                            type="button"
                            data-testid="gov-lands-filter-all"
                            className={`gov-filter-chip ${landsFilter === 'all' ? 'is-active' : ''}`}
                            onClick={() => setLandsFilter('all')}
                          >
                            All ({landsCounts.all})
                          </button>
                          <button
                            type="button"
                            data-testid="gov-lands-filter-pending"
                            className={`gov-filter-chip ${
                              landsFilter === 'pending' ? 'is-active' : ''
                            } ${landsCounts.pending > 0 ? 'has-alert' : ''}`}
                            onClick={() => setLandsFilter('pending')}
                          >
                            Needs Review ({landsCounts.pending})
                          </button>
                          <button
                            type="button"
                            data-testid="gov-lands-filter-dao"
                            className={`gov-filter-chip ${landsFilter === 'dao' ? 'is-active' : ''}`}
                            onClick={() => setLandsFilter('dao')}
                          >
                            DAO ({landsCounts.dao})
                          </button>
                          <button
                            type="button"
                            data-testid="gov-lands-filter-owner"
                            className={`gov-filter-chip ${
                              landsFilter === 'owner' ? 'is-active' : ''
                            }`}
                            onClick={() => setLandsFilter('owner')}
                          >
                            Owner ({landsCounts.owner})
                          </button>
                        </div>
                        <InfoTip title="Finding & Managing Your Lands">
                          Filter to <strong>Needs Review</strong> to jump straight to lands with
                          open proposals. On any card: <strong>Manage</strong> reviews proposals,{' '}
                          <strong>Create</strong> drafts a new proposal, <strong>Copy</strong>{' '}
                          copies a share link, <strong>Settings</strong> opens Land &amp; DAO
                          options, and <strong>Map</strong> focuses the land on the map.
                        </InfoTip>
                      </div>
                    </div>
                  )}

                  {loading && governedLands.length === 0 ? (
                    <div className="gov-empty-card">Loading your governed lands…</div>
                  ) : governedLands.length === 0 ? (
                    <div className="gov-empty-card">
                      <strong>No governed lands yet</strong>
                      <p>
                        Claim a land or join a Land Chat to become one of the first members of a
                        Land DAO (3-of-5, 5-of-9, or 6-of-11).
                      </p>
                    </div>
                  ) : displayedLands.length === 0 ? (
                    <div className="gov-empty-card">
                      <strong>No lands match that filter</strong>
                      <p>Clear your search or switch back to All to see all governed lands.</p>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setLandsSearch('');
                          setLandsFilter('all');
                        }}
                      >
                        Show all {governedLands.length} lands
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="gov-land-grid">
                        {displayedLands.map((land) => {
                          const displayName = resolveLandDisplayName(
                            { customName: land.customName, displayName: land.displayName },
                            { defaultName: land.parcelId }
                          );
                          const isDao = land.governanceMode === 'dao';
                          const isCoCurator =
                            land.governanceMode === 'co_curator' || land.role === 'co_curator';
                          const pendingCount = Number(land.pendingProposals || 0);
                          const isSelected =
                            Boolean(selectedParcelId) &&
                            String(land.parcelId).toUpperCase() ===
                              String(selectedParcelId).toUpperCase();
                          return (
                            <article
                              key={land.parcelId}
                              className={`gov-land-card ${isSelected ? 'is-selected' : ''} ${
                                pendingCount > 0 ? 'has-pending-items' : ''
                              }`}
                              data-testid={`gov-land-card-${land.parcelId}`}
                            >
                              <button
                                type="button"
                                className="gov-land-thumb-btn"
                                title={`Focus ${displayName} on map`}
                                aria-label={`Focus ${displayName} on map`}
                                onClick={() => {
                                  triggerHaptic('tap');
                                  setSelectedParcelId(land.parcelId);
                                  onFocusParcel?.(land.parcelId);
                                }}
                              >
                                <GovLandCubeThumb isDao={isDao} hasPending={pendingCount > 0} />
                              </button>

                              <div className="gov-land-meta">
                                <div className="gov-land-title-row">
                                  <strong className="gov-land-name" title={displayName}>
                                    {displayName}
                                  </strong>
                                  <div className="gov-land-badges">
                                    {pendingCount > 0 && (
                                      <button
                                        type="button"
                                        className="gov-pending-chip is-clickable"
                                        title="Review pending proposals for this land"
                                        onClick={() => {
                                          triggerHaptic('tap');
                                          setSelectedParcelId(land.parcelId);
                                          setStatusFilter('pending');
                                          setQueueFilter('all');
                                          setActiveTab('manage');
                                        }}
                                      >
                                        {pendingCount} pending →
                                      </button>
                                    )}
                                    <span
                                      className={`gov-mode-pill ${
                                        isDao ? 'is-dao' : isCoCurator ? 'is-cocurator' : 'is-owner'
                                      }`}
                                    >
                                      {isDao
                                        ? `🏛️ ${land.preset} DAO`
                                        : isCoCurator
                                          ? '🔥 Co-Curator'
                                          : '👑 Landholder'}
                                    </span>
                                    <InfoTip
                                      title={
                                        isDao
                                          ? `${land.preset} Land DAO`
                                          : isCoCurator
                                            ? 'First-Spark Co-Curator Rights'
                                            : 'Landholder Control'
                                      }
                                    >
                                      {isDao
                                        ? `Shared governance with ${land.memberCap} seats. Proposals pass once ${land.quorumThreshold} members vote Accept. You hold Seat #${land.seatIndex}.`
                                        : isCoCurator
                                          ? 'You awakened this land in Mobile AR! You permanently hold 1% First-Spark royalties (from the 3% steward tier), Co-Curator proposal approval/rejection alongside the steward, protected awakening artwork, and a guaranteed founding seat if a Land DAO activates.'
                                          : 'You govern this land directly — your single Accept or Reject decision resolves proposals immediately. You can upgrade to a Land DAO anytime in Settings.'}
                                    </InfoTip>
                                  </div>
                                </div>

                                <div className="gov-land-sub">
                                  {isDao ? (
                                    <span>
                                      Seat #{land.seatIndex} · {land.quorumThreshold} of{' '}
                                      {land.memberCap} votes needed to pass
                                    </span>
                                  ) : isCoCurator ? (
                                    <span>
                                      First-Spark Co-Curator · 1% royalty · Guaranteed DAO seat
                                    </span>
                                  ) : (
                                    <span>Direct owner approval</span>
                                  )}
                                </div>

                                <div className="gov-land-actions">
                                  <button
                                    type="button"
                                    className={`btn btn-sm gov-icon-action ${
                                      pendingCount > 0 ? 'btn-primary' : ''
                                    }`}
                                    data-testid={`gov-land-manage-${land.parcelId}`}
                                    title="Review proposals for this land"
                                    aria-label={`Manage ${displayName}`}
                                    onClick={() => {
                                      triggerHaptic('tap');
                                      setSelectedParcelId(land.parcelId);
                                      setStatusFilter('pending');
                                      setQueueFilter('all');
                                      setActiveTab('manage');
                                    }}
                                  >
                                    <XeroIcon emoji="🗳️" size={14} />
                                    <span>Manage</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm gov-icon-action"
                                    data-testid={`gov-land-create-${land.parcelId}`}
                                    title="Create a new proposal for this land"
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
                                    data-testid={`gov-land-copy-${land.parcelId}`}
                                    title="Share this land (link, X, Instagram, QR & more)"
                                    aria-label={`Share ${displayName}`}
                                    onClick={() => handleCopyLandLink(land)}
                                  >
                                    <ShareIcon size={14} />
                                    <span>
                                      {copiedParcelId === land.parcelId ? 'Copied' : 'Share'}
                                    </span>
                                  </button>
                                  {onOpenLandManage && (
                                    <button
                                      type="button"
                                      className="btn btn-sm gov-icon-action"
                                      title="Open Land Settings & DAO setup"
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
                                  {onFocusParcel && (
                                    <button
                                      type="button"
                                      className="btn btn-sm gov-icon-action"
                                      title="Locate this land on the map"
                                      aria-label={`Locate ${displayName} on map`}
                                      onClick={() => {
                                        triggerHaptic('tap');
                                        setSelectedParcelId(land.parcelId);
                                        onFocusParcel(land.parcelId);
                                      }}
                                    >
                                      <XeroIcon emoji="🗺️" size={14} />
                                      <span>Map</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>

                      {!landsSearch.trim() &&
                        landsFilter === 'all' &&
                        filteredLands.length > displayedLands.length && (
                          <div className="gov-load-more-row">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline"
                              data-testid="gov-lands-load-more-btn"
                              onClick={() =>
                                setVisibleLandsCount((n) => n + INITIAL_LANDS_VISIBLE)
                              }
                            >
                              Show more lands ({filteredLands.length - displayedLands.length}{' '}
                              remaining)
                            </button>
                          </div>
                        )}
                    </>
                  )}
                </div>
              )}

              {/* TAB 2: MANAGE PROPOSALS (Separate Typed Queues + Accept / Reject ONLY) */}
              {activeTab === 'manage' && (
                <div className="gov-manage-section" data-testid="gov-manage-section">
                  {governedLands.length > 0 && (
                    <div className="gov-filter-bar">
                      <div className="gov-filter-group is-grow">
                        <div className="gov-field-head">
                          <label htmlFor="gov-manage-parcel-select">Land Scope</label>
                          <InfoTip title="Land Scope Filter">
                            Keep <strong>All My Governed Lands</strong> selected to review every
                            proposal across all of your lands at once, or pick a single land to
                            focus only on its history. Lands with pending proposals appear at the
                            top of the list.
                          </InfoTip>
                        </div>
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
                      </div>

                      <div className="gov-filter-group is-status">
                        <div className="gov-field-head">
                          <label htmlFor="gov-manage-status-select">Status</label>
                          <InfoTip title="Proposal Status Filter">
                            Switch between <strong>Pending</strong> (needs your decision),{' '}
                            <strong>Accepted</strong> (approved &amp; applied),{' '}
                            <strong>Rejected</strong> (declined), or <strong>All</strong>.
                          </InfoTip>
                        </div>
                        <select
                          id="gov-manage-status-select"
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
                    </div>
                  )}

                  {/* Separate Typed Queue Pills + InfoTip */}
                  <div className="gov-queue-section">
                    <div className="gov-field-head">
                      <span className="gov-section-label">Proposal Queues</span>
                      <InfoTip title="How Proposal Queues Work">
                        Proposals are organized by category so you can review them quickly:{' '}
                        <strong>Triggers</strong> (interactive events), <strong>Links</strong>{' '}
                        (attached URLs), <strong>Edits</strong> (land rules),{' '}
                        <strong>DAO Config</strong> (voting/presence rules),{' '}
                        <strong>Treasury</strong> (fund spends), <strong>Transport</strong>{' '}
                        (moving 3D items between lands), and <strong>Activity</strong> (playable
                        games &amp; hunts).
                      </InfoTip>
                    </div>
                    <div className="gov-queue-pills" role="group" aria-label="Proposal queues">
                      {QUEUE_FILTER_OPTIONS.map((q) => {
                        const count = queueCounts[q.key] || 0;
                        return (
                          <button
                            key={q.key}
                            type="button"
                            data-testid={`gov-queue-pill-${q.key}`}
                            className={`gov-queue-pill ${queueFilter === q.key ? 'is-active' : ''}`}
                            title={q.hint}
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
                  </div>

                  {loading && proposals.length === 0 ? (
                    <div className="gov-empty-card">Loading proposals…</div>
                  ) : filteredProposals.length === 0 ? (
                    <div className="gov-empty-card">
                      <strong>
                        No {statusFilter === 'all' ? '' : `${statusFilter} `}proposals in this
                        queue
                      </strong>
                      <p>
                        Community edits, AI agent proposals, Triggers, Links, Activities, and DAO
                        votes appear here organized by type.
                      </p>
                      {selectedParcelId && pendingTotal > 0 ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-testid="gov-show-all-lands-btn"
                          style={{ marginTop: 8 }}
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
                      ) : proposals.length > 0 &&
                        (queueFilter !== 'all' || statusFilter !== 'all') ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-testid="gov-reset-filters-btn"
                          style={{ marginTop: 8 }}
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
                        const cleanLandName =
                          landLabel && landLabel !== 'Land' ? landLabel : p.parcelId;
                        const required = Math.max(1, Number(p.requiredApprovals || 1));
                        const pct = Math.min(
                          100,
                          Math.round((Number(p.acceptCount || 0) / required) * 100)
                        );
                        const isDaoProp = p.governanceMode === 'dao';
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
                              <InfoTip
                                title={`${QUEUE_LABELS[p.queueType] || 'Governance'} Proposal`}
                              >
                                {QUEUE_DESCRIPTIONS[p.queueType] ||
                                  'Reviews a proposed change for this land.'}{' '}
                                {isDaoProp
                                  ? `Requires ${required} DAO member approvals to pass (currently ${p.acceptCount}/${required}).`
                                  : 'As Landholder, accepting applies this change immediately.'}
                              </InfoTip>
                            </div>

                            <h3 className="gov-prop-title">{p.title}</h3>
                            {p.summary && <p className="gov-prop-summary">{p.summary}</p>}

                            <div className="gov-prop-meta">
                              <span className="gov-prop-land-name">📍 {cleanLandName}</span>
                              <span>· by {formatProposerLabel(p)}</span>
                              {isDaoProp ? (
                                <span>
                                  · {p.acceptCount} of {required} accepts
                                  {Number(p.rejectCount || 0) > 0
                                    ? ` · ${p.rejectCount} rejects`
                                    : ''}
                                </span>
                              ) : p.status === 'pending' ? (
                                <span>· Awaiting your decision</span>
                              ) : null}
                            </div>

                            {isDaoProp && (
                              <div className="gov-quorum-bar" aria-label="Quorum progress">
                                <div className="gov-quorum-fill" style={{ width: `${pct}%` }} />
                              </div>
                            )}

                            {/* Inbound Transport feature persistence choice */}
                            {p.status === 'pending' && p.action === 'approve_transport_inbound' && (
                              <div
                                className="gov-transport-policy-box"
                                data-testid={`gov-transport-policy-${p.id}`}
                              >
                                <div className="gov-field-head">
                                  <label htmlFor={`gov-tp-${p.id}`}>
                                    Incoming Object Features (
                                    {Number(p.payload?.attachedTriggersCount || 0)}{' '}
                                    {Number(p.payload?.attachedTriggersCount || 0) === 1
                                      ? 'Trigger'
                                      : 'Triggers'}{' '}
                                    · {Number(p.payload?.attachedLinksCount || 0)}{' '}
                                    {Number(p.payload?.attachedLinksCount || 0) === 1
                                      ? 'Link'
                                      : 'Links'}
                                    )
                                  </label>
                                  <InfoTip title="Incoming Object Features">
                                    Choose whether this arriving 3D object keeps all of its
                                    attached Triggers and Links, keeps only Links, or arrives clean
                                    without extra features.
                                  </InfoTip>
                                </div>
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
                                  <option value="strip_all">Strip all Triggers &amp; Links</option>
                                </select>
                              </div>
                            )}

                            {/* Strictly Accept or Reject ONLY (with InfoTip placed above the 2-button row) */}
                            {p.status === 'pending' && (
                              <div className="gov-decision-block">
                                <div className="gov-field-head gov-decision-head">
                                  <span className="gov-section-label">Your Decision</span>
                                  <InfoTip title="Accept or Reject">
                                    <strong>Accept</strong>{' '}
                                    {isDaoProp
                                      ? 'casts your DAO approval vote (the change executes automatically once quorum is reached).'
                                      : 'approves and applies this proposal immediately.'}{' '}
                                    <strong>Reject</strong> turns the proposal down without
                                    changing your land.
                                  </InfoTip>
                                </div>
                                <div className="gov-decision-row">
                                  <button
                                    type="button"
                                    className="btn gov-btn-accept"
                                    data-testid={`gov-accept-btn-${p.id}`}
                                    disabled={busyId !== ''}
                                    onClick={() => handleDecision(p, 'accept')}
                                  >
                                    {busyId === `${p.id}:accept` ? (
                                      <SprayCanPendingLoader size={14} label="Accepting…" testId="gov-accept-spray-loader" />
                                    ) : (
                                      '✓ Accept'
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn gov-btn-reject"
                                    data-testid={`gov-reject-btn-${p.id}`}
                                    disabled={busyId !== ''}
                                    onClick={() => handleDecision(p, 'reject')}
                                  >
                                    {busyId === `${p.id}:reject` ? (
                                      <SprayCanPendingLoader size={14} label="Rejecting…" testId="gov-reject-spray-loader" />
                                    ) : (
                                      '✕ Reject'
                                    )}
                                  </button>
                                </div>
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
                    <div className="gov-field-head">
                      <label htmlFor="gov-create-parcel">Target Land</label>
                      <InfoTip title="Target Land">
                        Choose which governed land this proposal applies to. DAO lands also unlock
                        DAO Config and Treasury Spend proposal types.
                      </InfoTip>
                    </div>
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
                          {l.governanceMode === 'dao' ? `${l.preset} DAO` : 'Owner'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="gov-field">
                    <div className="gov-field-head">
                      <label htmlFor="gov-create-queue">Proposal Queue</label>
                      <InfoTip title="Proposal Queues">
                        Each proposal routes into its own category so owners and DAO voters can
                        review Triggers, Links, Land Rules, and Treasury Spends cleanly without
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
                      {isSelectedDao && (
                        <option value="dao_config">🏛️ DAO Config &amp; Presence</option>
                      )}
                      {isSelectedDao && <option value="dao_treasury">💰 DAO Treasury Spend</option>}
                      <option value="trigger">⚡ Add Trigger</option>
                      <option value="link">🔗 Attach Link</option>
                      <option value="edit">✏️ Land Settings / Edit</option>
                    </select>
                  </div>

                  <div className="gov-field">
                    <div className="gov-field-head">
                      <label htmlFor="gov-create-title">Title</label>
                      <InfoTip title="Proposal Title">
                        Write a short, clear headline describing what will change. This title
                        appears in the Notification Bell and the proposal list.
                      </InfoTip>
                    </div>
                    <input
                      id="gov-create-title"
                      className="input"
                      data-testid="gov-create-title-input"
                      maxLength={120}
                      placeholder="Short, clear title for reviewers"
                      value={propTitle}
                      onChange={(e) => setPropTitle(e.target.value)}
                      required
                    />
                  </div>

                  <div className="gov-field">
                    <div className="gov-field-head">
                      <label htmlFor="gov-create-summary">Summary</label>
                      <InfoTip title="Proposal Summary">
                        Explain why this change is useful and what visitors or members will notice
                        once it is accepted.
                      </InfoTip>
                    </div>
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-public-edit-mode">Public Editing Mode</label>
                          <InfoTip title="Public Editing Mode">
                            <strong>Open to Proposals</strong> lets anyone suggest updates for your
                            approval. <strong>Open Direct</strong> lets community edits go live
                            immediately. <strong>Restricted</strong> limits edits strictly to the
                            Owner or Land DAO.
                          </InfoTip>
                        </div>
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
                          <div className="gov-field-head">
                            <span className="gov-section-label">On-Land Presence Rules</span>
                            <InfoTip title="On-Land Presence & Proof-of-Location">
                              Optional safeguards requiring members to physically visit the land
                              (GPS) or verify with their camera (Proof-of-Location) before chatting,
                              proposing, or voting on major DAO decisions.
                            </InfoTip>
                          </div>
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
                      {Array.isArray(daoDetail?.treasury?.balances) &&
                        daoDetail.treasury.balances.length > 0 && (
                          <div className="gov-field">
                            <div className="gov-field-head">
                              <span>Quick-pick from Treasury</span>
                              <InfoTip title="Held Treasury Tokens">
                                Pick any confirmed native ETH or custom Robinhood ERC-20 balance
                                currently held in this Land DAO Treasury.
                              </InfoTip>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {daoDetail.treasury.balances.map((b) => {
                                const isNative =
                                  !b.tokenAddress ||
                                  String(b.tokenAddress).toLowerCase() ===
                                    ethers.ZeroAddress.toLowerCase();
                                return (
                                  <button
                                    key={`${b.tokenAddress || 'native'}-${b.tokenSymbol}`}
                                    type="button"
                                    className="btn btn-xs btn-outline mono"
                                    onClick={() => {
                                      setPropTreasuryAssetMode(isNative ? 'native' : 'erc20');
                                      setPropTreasuryTokenAddress(isNative ? '' : b.tokenAddress);
                                      setPropTreasuryTokenSymbol(b.tokenSymbol || (isNative ? 'ETH' : 'TOKEN'));
                                      setPropTreasuryTokenDecimals(
                                        Number.isInteger(Number(b.tokenDecimals))
                                          ? Number(b.tokenDecimals)
                                          : 18
                                      );
                                      setPropTreasuryTokenMeta(null);
                                    }}
                                  >
                                    {b.balanceDisplay} {b.tokenSymbol}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      <div className="gov-field">
                        <div className="gov-field-head">
                          <label htmlFor="gov-treasury-asset-mode">Treasury Asset</label>
                          <InfoTip title="Treasury Asset Type">
                            Spend native Robinhood ETH or any custom Robinhood Chain ERC-20 token
                            held in this Land DAO Treasury.
                          </InfoTip>
                        </div>
                        <select
                          id="gov-treasury-asset-mode"
                          data-testid="gov-treasury-asset-mode"
                          className="input"
                          value={propTreasuryAssetMode}
                          onChange={(e) => {
                            const nextMode = e.target.value;
                            setPropTreasuryAssetMode(nextMode);
                            setPropTreasuryTokenMeta(null);
                            if (nextMode === 'native') {
                              setPropTreasuryTokenAddress('');
                              setPropTreasuryTokenSymbol('ETH');
                              setPropTreasuryTokenDecimals(18);
                            } else if (propTreasuryTokenSymbol === 'ETH') {
                              setPropTreasuryTokenSymbol('');
                            }
                          }}
                        >
                          <option value="native">Native ETH (Robinhood Chain)</option>
                          <option value="erc20">Custom Robinhood ERC-20 Token</option>
                        </select>
                      </div>
                      {propTreasuryAssetMode === 'erc20' && (
                        <>
                          <div className="gov-field">
                            <div className="gov-field-head">
                              <label htmlFor="gov-treasury-token-addr">ERC-20 Contract Address</label>
                              <InfoTip title="ERC-20 Token Address">
                                Paste the Robinhood Chain ERC-20 contract address and click Read
                                Token to load its exact on-chain symbol and decimals.
                              </InfoTip>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <input
                                id="gov-treasury-token-addr"
                                data-testid="gov-treasury-token-address"
                                className="input mono"
                                style={{ flex: '1 1 220px' }}
                                placeholder="0x..."
                                value={propTreasuryTokenAddress}
                                onChange={(e) => {
                                  setPropTreasuryTokenAddress(e.target.value);
                                  setPropTreasuryTokenMeta(null);
                                }}
                                required
                              />
                              <button
                                type="button"
                                className={`btn btn-xs btn-outline${propTreasuryLookupBusy ? ' is-spray-pending' : ''}`}
                                data-testid="gov-treasury-token-lookup-btn"
                                disabled={propTreasuryLookupBusy || !propTreasuryTokenAddress.trim()}
                                onClick={async () => {
                                  const addr = propTreasuryTokenAddress.trim();
                                  if (!ethers.isAddress(addr)) {
                                    setErrorMsg('Enter a valid 0x Robinhood Chain ERC-20 contract address.');
                                    return;
                                  }
                                  setPropTreasuryLookupBusy(true);
                                  setErrorMsg('');
                                  try {
                                    const chainId = Number(daoDetail?.dao?.treasuryChainId || 46630);
                                    const meta = await api.getTokenMetadata(addr, chainId);
                                    setPropTreasuryTokenMeta(meta);
                                    setPropTreasuryTokenAddress(meta.tokenAddress || addr);
                                    setPropTreasuryTokenSymbol(meta.symbol || 'TOKEN');
                                    setPropTreasuryTokenDecimals(
                                      Number.isInteger(Number(meta.decimals)) ? Number(meta.decimals) : 18
                                    );
                                  } catch (err) {
                                    setPropTreasuryTokenMeta(null);
                                    setErrorMsg(err?.message || 'Could not read ERC-20 token metadata.');
                                  } finally {
                                    setPropTreasuryLookupBusy(false);
                                  }
                                }}
                              >
                                {propTreasuryLookupBusy ? (
                                  <SprayCanPendingLoader size={12} label="Reading…" />
                                ) : (
                                  '🔍 Read Token'
                                )}
                              </button>
                            </div>
                            {propTreasuryTokenMeta && (
                              <div className="prim-item-meta" style={{ marginTop: 4 }}>
                                ✓ <strong>{propTreasuryTokenMeta.symbol}</strong> ({propTreasuryTokenMeta.name} ·{' '}
                                {propTreasuryTokenMeta.decimals} decimals){' '}
                                {getAddressExplorerUrl(
                                  propTreasuryTokenMeta.tokenAddress,
                                  Number(daoDetail?.dao?.treasuryChainId || 46630)
                                ) && (
                                  <a
                                    href={getAddressExplorerUrl(
                                      propTreasuryTokenMeta.tokenAddress,
                                      Number(daoDetail?.dao?.treasuryChainId || 46630)
                                    )}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: '#38bdf8', textDecoration: 'underline' }}
                                  >
                                    {`${propTreasuryTokenMeta.tokenAddress.slice(0, 3)}...${propTreasuryTokenMeta.tokenAddress.slice(-4)}`}
                                  </a>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-xs btn-outline"
                                  style={{ marginLeft: 4, padding: '1px 5px', fontSize: 11 }}
                                  title="Copy raw contract address"
                                  onClick={async () => {
                                    await copyToClipboard(propTreasuryTokenMeta.tokenAddress);
                                    notifySettingsSaved('Copied raw token contract address.');
                                  }}
                                >
                                  📋
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="prim-form-grid">
                            <div className="gov-field">
                              <label htmlFor="gov-treasury-token-sym">Symbol</label>
                              <input
                                id="gov-treasury-token-sym"
                                data-testid="gov-treasury-token-symbol"
                                className="input mono"
                                placeholder="USDC"
                                value={propTreasuryTokenSymbol}
                                onChange={(e) => setPropTreasuryTokenSymbol(e.target.value)}
                                required
                              />
                            </div>
                            <div className="gov-field">
                              <label htmlFor="gov-treasury-token-dec">Decimals</label>
                              <input
                                id="gov-treasury-token-dec"
                                data-testid="gov-treasury-token-decimals"
                                type="number"
                                min="0"
                                max="36"
                                step="1"
                                className="input mono"
                                value={propTreasuryTokenDecimals}
                                onChange={(e) => setPropTreasuryTokenDecimals(Number(e.target.value))}
                                required
                              />
                            </div>
                          </div>
                        </>
                      )}
                      <div className="gov-field">
                        <div className="gov-field-head">
                          <label htmlFor="gov-treasury-recipient">Recipient Wallet Address</label>
                          <InfoTip title="Recipient Wallet">
                            Enter the 0x wallet address that will receive funds if DAO members reach
                            quorum and approve this spend proposal.
                          </InfoTip>
                        </div>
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-treasury-amount">
                            Amount ({propTreasuryAssetMode === 'erc20' ? propTreasuryTokenSymbol || 'TOKEN' : 'ETH'})
                          </label>
                          <InfoTip title="Treasury Spend Amount">
                            The amount to transfer from this land’s shared DAO Treasury once
                            approved by quorum.
                          </InfoTip>
                        </div>
                        <input
                          id="gov-treasury-amount"
                          type="text"
                          inputMode="decimal"
                          className="input mono"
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-trigger-type">Trigger Event</label>
                          <InfoTip title="How Trigger Events Fire">
                            Choose what visitor action activates this Trigger: tapping an object,
                            moving/dragging it, walking onto the land, or typing a secret chat
                            command.
                          </InfoTip>
                        </div>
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-trigger-action">Trigger Action</label>
                          <InfoTip title="What Happens When Triggered">
                            Pick the response when the Trigger fires: display a notification, reveal
                            hidden links, open a link, or grant a reward.
                          </InfoTip>
                        </div>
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-link-url">Target HTTPS URL</label>
                          <InfoTip title="Attached Link URL">
                            Must be a secure <code>https://</code> address. Visitors can open this
                            link directly from your land once accepted.
                          </InfoTip>
                        </div>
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
                        <div className="gov-field-head">
                          <label htmlFor="gov-link-dir">Link Direction</label>
                          <InfoTip title="Link Direction">
                            <strong>Bidirectional</strong> both sends visitors out and pulls preview
                            context in; <strong>Pull</strong> brings external content onto the land;{' '}
                            <strong>Send</strong> directs visitors outward.
                          </InfoTip>
                        </div>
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

                  <div className="gov-submit-row">
                    <button
                      type="submit"
                      className="btn btn-primary gov-submit-btn"
                      data-testid="gov-create-submit-btn"
                      disabled={busyId !== ''}
                    >
                      {busyId === 'create' ? (
                        <SprayCanPendingLoader size={14} label="Submitting Proposal…" testId="gov-create-spray-loader" />
                      ) : (
                        'Submit Proposal'
                      )}
                    </button>
                    <InfoTip title="Submitting a Proposal">
                      Your proposal is queued right away and alerts reviewers in their Notification
                      Bell so they can Accept or Reject it in Manage Proposals.
                    </InfoTip>
                  </div>
                </form>
              )}

              {/* TAB 4: DAO STATS, PARTICIPATION & TREASURY */}
              {activeTab === 'stats' && (
                <div className="gov-section" data-testid="gov-stats-tab-panel">
                  {governedLands.length > 0 && (
                    <div className="gov-filter-bar">
                      <div className="gov-filter-group is-grow">
                        <div className="gov-field-head">
                          <label htmlFor="gov-stats-land-select">Inspect Land</label>
                          <InfoTip title="Land Stats & Treasury">
                            Choose any governed land to view its governance mode, active Triggers
                            and Links, DAO voting participation table, and shared Treasury balance.
                          </InfoTip>
                        </div>
                        <select
                          id="gov-stats-land-select"
                          className="input gov-select"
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
                    </div>
                  )}
                  <DaoStatsPanel
                    parcelId={selectedLand?.parcelId || selectedParcelId}
                    landName={selectedLandDisplayName}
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
