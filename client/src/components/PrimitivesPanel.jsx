import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import InfoTip from './InfoTip.jsx';
import XeroIcon from './XeroIcon.jsx';
import MediaLinkPreviewModal from './MediaLinkPreviewModal.jsx';
import TransportModal from './TransportModal.jsx';
import ConsensusKeyModal from './ConsensusKeyModal.jsx';
import ActivityGalleryModal from './ActivityGalleryModal.jsx';
import ActivityBuilderModal from './ActivityBuilderModal.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import TriggerForm from './primitives/TriggerForm.jsx';
import TriggerItemCard from './primitives/TriggerItemCard.jsx';
import TriggerAuditDrawer from './primitives/TriggerAuditDrawer.jsx';
import LinkForm from './primitives/LinkForm.jsx';
import LinkItemCard from './primitives/LinkItemCard.jsx';
import {
  formatTriggerFireOutcome,
  linkDraftToPayload,
  triggerDraftToPayload
} from './primitives/primitivesConstants.js';

/**
 * Swappable Triggers & Surface Links panel usable on both Lands (LandManagementModal)
 * and 3D Sculptures/Objects (SculptureModal) across Mobile & Desktop.
 */
export default function PrimitivesPanel({
  parcelId = '',
  parcelName = '',
  sculptureId = '',
  sculpture = null,
  user = null,
  userLocation = null,
  compact = false,
  onFocusParcel = null,
  onChanged = null
}) {
  const [triggers, setTriggers] = useState([]);
  const [hiddenTriggerCount, setHiddenTriggerCount] = useState(0);
  const [links, setLinks] = useState([]);
  const [hiddenLinkCount, setHiddenLinkCount] = useState(0);
  const [unlockedTriggerIds, setUnlockedTriggerIds] = useState([]);
  const unlockedTriggerIdsRef = useRef(unlockedTriggerIds);
  unlockedTriggerIdsRef.current = unlockedTriggerIds;
  const [role, setRole] = useState('other_human');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null); // { text: string, actionUrl?: string }
  const [errorMsg, setErrorMsg] = useState('');

  const [activeTab, setActiveTab] = useState('all'); // 'all' | 'triggers' | 'links'
  const [filterQuery, setFilterQuery] = useState('');
  const [unlockInput, setUnlockInput] = useState('');
  const [showAddTrigger, setShowAddTrigger] = useState(false);
  const [showAddLink, setShowAddLink] = useState(false);
  const [linkPreset, setLinkPreset] = useState(null);
  const [editingTriggerId, setEditingTriggerId] = useState('');
  const [editingLinkId, setEditingLinkId] = useState('');
  const [confirmDeleteTriggerId, setConfirmDeleteTriggerId] = useState('');
  const [confirmDeleteLinkId, setConfirmDeleteLinkId] = useState('');
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [auditRefreshToken, setAuditRefreshToken] = useState(0);

  const [previewMediaLink, setPreviewMediaLink] = useState(null);
  const [transportOpen, setTransportOpen] = useState(false);
  const [consensusOpen, setConsensusOpen] = useState(false);
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderTemplate, setBuilderTemplate] = useState(null);

  const loadPrimitives = useCallback(
    async (extraSecret = '', extraUnlockedIds = null) => {
      if (!parcelId) return;
      setLoading(true);
      try {
        const idsToUse = extraUnlockedIds || unlockedTriggerIdsRef.current;
        const [trgRes, lnkRes] = await Promise.all([
          api.listTriggers(parcelId, {
            sculptureId,
            includeHidden: true,
            unlockSecret: extraSecret || undefined
          }),
          api.listLinks(parcelId, {
            sculptureId,
            includeHidden: true,
            unlockedTriggerIds: idsToUse
          })
        ]);
        setTriggers(Array.isArray(trgRes?.triggers) ? trgRes.triggers : []);
        setHiddenTriggerCount(Number(trgRes?.hiddenCount || 0));
        setLinks(Array.isArray(lnkRes?.links) ? lnkRes.links : []);
        setHiddenLinkCount(Number(lnkRes?.hiddenCount || 0));
        if (trgRes?.role) setRole(trgRes.role);
      } catch (err) {
        setErrorMsg(err?.message || 'Could not load Triggers & Links.');
      } finally {
        setLoading(false);
      }
    },
    [parcelId, sculptureId]
  );

  useEffect(() => {
    if (parcelId) loadPrimitives();
  }, [parcelId, sculptureId, loadPrimitives]);

  const showNotice = (text, actionUrl = '') => {
    setNotice(text ? { text, actionUrl } : null);
    if (text) notifySettingsSaved(text);
  };

  const resetInlineModes = () => {
    setShowAddTrigger(false);
    setShowAddLink(false);
    setLinkPreset(null);
    setEditingTriggerId('');
    setEditingLinkId('');
    setConfirmDeleteTriggerId('');
    setConfirmDeleteLinkId('');
  };

  const bumpAuditIfOpen = () => {
    if (showAuditLog) {
      setAuditRefreshToken((n) => n + 1);
    }
  };

  const handleFireTrigger = async (trg) => {
    if (!trg?.id || busy) return;
    triggerHaptic('tap');
    setBusy(`fire:${trg.id}`);
    setErrorMsg('');
    setNotice(null);
    try {
      const res = await api.fireTrigger(trg.id, {
        chatCommand: trg.triggerType === 'chat_command' ? trg.chatCommand || unlockInput : unlockInput,
        unlockSecret: unlockInput,
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      triggerHaptic('success');
      const nextUnlocked = Array.from(new Set([...unlockedTriggerIds, trg.id]));
      setUnlockedTriggerIds(nextUnlocked);
      const formatted = formatTriggerFireOutcome(trg, res, links);
      showNotice(formatted.text, formatted.actionUrl);
      await loadPrimitives(unlockInput, nextUnlocked);
      bumpAuditIfOpen();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not fire Trigger.');
      bumpAuditIfOpen();
    } finally {
      setBusy('');
    }
  };

  const handleCreateTrigger = async (draft) => {
    if (!parcelId || !draft?.name?.trim()) return;
    triggerHaptic('tap');
    setBusy('create_trigger');
    setErrorMsg('');
    setNotice(null);
    try {
      const payload = triggerDraftToPayload(draft, { sculptureId, userLocation });
      const res = await api.createTrigger(parcelId, payload);
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Trigger "${payload.name}" submitted to the Trigger proposal queue!`
          : `Trigger "${payload.name}" added!`;
      showNotice(msg);
      setShowAddTrigger(false);
      if (activeTab === 'links') setActiveTab('all');
      await loadPrimitives();
      bumpAuditIfOpen();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not create Trigger.');
    } finally {
      setBusy('');
    }
  };

  const handleUpdateTrigger = async (trigger, draft) => {
    if (!trigger?.id || !draft?.name?.trim()) return;
    triggerHaptic('tap');
    setBusy(`edit_trg:${trigger.id}`);
    setErrorMsg('');
    setNotice(null);
    try {
      const payload = triggerDraftToPayload(draft, {
        sculptureId: trigger.sculptureId || sculptureId,
        userLocation
      });
      const res = await api.updateTrigger(trigger.id, payload);
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Edit for "${payload.name}" submitted to the Trigger proposal queue!`
          : `Updated trigger "${payload.name}".`;
      showNotice(msg);
      setEditingTriggerId('');
      await loadPrimitives();
      bumpAuditIfOpen();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update Trigger.');
    } finally {
      setBusy('');
    }
  };

  const handleDeleteTrigger = async (trigger) => {
    if (!trigger?.id || busy) return;
    triggerHaptic('tap');
    setBusy(`del_trg:${trigger.id}`);
    setErrorMsg('');
    setNotice(null);
    try {
      const res = await api.deleteTrigger(trigger.id, {
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      triggerHaptic('success');
      const unboundNote =
        Number(res?.unboundLinks || 0) > 0
          ? ` (${res.unboundLinks} hidden link${res.unboundLinks === 1 ? '' : 's'} unbound)`
          : '';
      const msg =
        res?.status === 'pending_approval'
          ? `Removal of "${trigger.name}" submitted to the Trigger proposal queue.`
          : `Deleted trigger "${trigger.name}"${unboundNote}.`;
      showNotice(msg);
      setConfirmDeleteTriggerId('');
      if (editingTriggerId === trigger.id) setEditingTriggerId('');
      await loadPrimitives();
      bumpAuditIfOpen();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not delete Trigger.');
    } finally {
      setBusy('');
    }
  };

  const handleCreateLink = async (draft) => {
    if (!parcelId || !draft?.title?.trim()) return;
    triggerHaptic('tap');
    setBusy('create_link');
    setErrorMsg('');
    setNotice(null);
    try {
      const payload = linkDraftToPayload(draft, { sculptureId, userLocation });
      const res = await api.createLink(parcelId, payload);
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Link "${payload.title}" submitted to the Link proposal queue!`
          : `Link "${payload.title}" attached to ${draft.face} surface!`;
      showNotice(msg);
      setShowAddLink(false);
      setLinkPreset(null);
      if (activeTab === 'triggers') setActiveTab('all');
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not attach Link.');
    } finally {
      setBusy('');
    }
  };

  const handleUpdateLink = async (link, draft) => {
    if (!link?.id || !draft?.title?.trim()) return;
    triggerHaptic('tap');
    setBusy(`edit_lnk:${link.id}`);
    setErrorMsg('');
    setNotice(null);
    try {
      const payload = linkDraftToPayload(draft, {
        sculptureId: link.sculptureId || sculptureId,
        userLocation
      });
      const res = await api.updateLink(link.id, payload);
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Edit for "${payload.title}" submitted to the Link proposal queue!`
          : `Updated link "${payload.title}".`;
      showNotice(msg);
      setEditingLinkId('');
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update Link.');
    } finally {
      setBusy('');
    }
  };

  const handleDeleteLink = async (link) => {
    if (!link?.id || busy) return;
    triggerHaptic('tap');
    setBusy(`del:${link.id}`);
    setErrorMsg('');
    setNotice(null);
    try {
      const res = await api.deleteLink(link.id, {
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      const msg =
        res?.status === 'pending_approval'
          ? `Removal of "${link.title}" sent to Link proposal queue.`
          : `Removed Link "${link.title}".`;
      showNotice(msg);
      setConfirmDeleteLinkId('');
      if (editingLinkId === link.id) setEditingLinkId('');
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not remove Link.');
    } finally {
      setBusy('');
    }
  };

  const handleAttachHiddenLinkForTrigger = (trg) => {
    triggerHaptic('tap');
    resetInlineModes();
    setLinkPreset({ isHidden: true, unlockTriggerId: trg.id, title: trg.name || '' });
    setShowAddLink(true);
  };

  const handleTeleportLink = async (l) => {
    triggerHaptic('tap');
    try {
      const dest = await api.resolveViewportTransport({
        linkId: l.id,
        targetParcelId: l.targetParcelId,
        sourceParcelId: parcelId
      });
      onFocusParcel?.(dest.targetParcelId, dest);
    } catch {
      onFocusParcel?.(l.targetParcelId);
    }
  };

  const triggerById = useMemo(() => {
    const map = new Map();
    for (const t of triggers) {
      if (t?.id) map.set(t.id, t);
    }
    return map;
  }, [triggers]);

  const boundHiddenLinksByTriggerId = useMemo(() => {
    const map = new Map();
    for (const l of links) {
      if (l?.unlockTriggerId) {
        const list = map.get(l.unlockTriggerId) || [];
        list.push(l);
        map.set(l.unlockTriggerId, list);
      }
    }
    return map;
  }, [links]);

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filteredTriggers = useMemo(() => {
    if (!normalizedQuery) return triggers;
    return triggers.filter((t) =>
      `${t.name || ''} ${t.description || ''} ${t.triggerType || ''} ${t.actionType || ''} ${t.chatCommand || ''}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [triggers, normalizedQuery]);

  const filteredLinks = useMemo(() => {
    if (!normalizedQuery) return links;
    return links.filter((l) =>
      `${l.title || ''} ${l.targetUrl || ''} ${l.targetParcelId || ''} ${l.linkType || ''} ${l.surfaceAttachment?.face || ''}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [links, normalizedQuery]);

  if (!parcelId) return null;

  const isProposalRole = role !== 'landholder';
  const totalCount = triggers.length + links.length;
  const showTriggersSection =
    (activeTab === 'all' || activeTab === 'triggers') && filteredTriggers.length > 0;
  const showLinksSection =
    (activeTab === 'all' || activeTab === 'links') && filteredLinks.length > 0;

  return (
    <section
      className={`card prim-panel ${compact ? 'is-compact' : ''}`}
      data-testid={sculptureId ? 'sculpture-primitives-panel' : 'land-primitives-panel'}
      aria-label="Triggers and Links"
    >
      <div className="prim-header">
        <div className="prim-title-group">
          <XeroIcon emoji="⚡" size={15} />
          <strong>
            Triggers ({triggers.length}) &amp; Links ({links.length})
          </strong>
          <InfoTip title="Triggers & Surface Links">
            <strong>Triggers</strong> react to taps, drags, entering proximity, or chat commands —
            you can edit or remove them anytime. <strong>Links</strong> attach to any surface of a
            Land or 3D Object to pull/send data, link media previews (cached up to 512px / 150 KB),
            or connect Lands. Non-owners &amp; DAO members submit changes into typed approval
            queues.
          </InfoTip>
        </div>
        <div className="prim-header-actions">
          {sculptureId ? (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid="prim-open-transport-btn"
              onClick={() => {
                triggerHaptic('tap');
                setTransportOpen(true);
              }}
            >
              🌀 Transport
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="prim-open-activities-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setActivitiesOpen(true);
                }}
              >
                🎮 Activities
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="prim-open-consensus-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setConsensusOpen(true);
                }}
              >
                🔑 Keys
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="prim-open-transport-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setTransportOpen(true);
                }}
              >
                🌀 Teleport
              </button>
            </>
          )}
          {user && (
            <>
              <button
                type="button"
                className={`btn btn-xs ${showAddTrigger ? 'btn-primary' : 'btn-outline'}`}
                data-testid="prim-toggle-add-trigger-btn"
                aria-expanded={showAddTrigger}
                onClick={() => {
                  triggerHaptic('tap');
                  const next = !showAddTrigger;
                  resetInlineModes();
                  setShowAddTrigger(next);
                }}
              >
                {showAddTrigger ? 'Close' : '+ Trigger'}
              </button>
              <button
                type="button"
                className={`btn btn-xs ${showAddLink ? 'btn-primary' : 'btn-outline'}`}
                data-testid="prim-toggle-add-link-btn"
                aria-expanded={showAddLink}
                onClick={() => {
                  triggerHaptic('tap');
                  const next = !showAddLink;
                  resetInlineModes();
                  setShowAddLink(next);
                }}
              >
                {showAddLink ? 'Close' : '+ Link'}
              </button>
              <button
                type="button"
                className={`btn btn-xs ${showAuditLog ? 'btn-primary' : 'btn-outline'}`}
                data-testid="prim-toggle-audit-btn"
                aria-expanded={showAuditLog}
                title="View recent trigger activity log"
                onClick={() => {
                  triggerHaptic('tap');
                  setShowAuditLog((prev) => !prev);
                }}
              >
                {showAuditLog ? 'Hide Log' : '📜 Log'}
              </button>
            </>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="status-banner status-banner-error prim-banner" role="alert">
          <span>⚠️ {errorMsg}</span>
          <button
            type="button"
            className="prim-banner-dismiss"
            aria-label="Dismiss error"
            onClick={() => setErrorMsg('')}
          >
            ✕
          </button>
        </div>
      )}
      {notice && (
        <div className="status-banner status-banner-ok prim-banner" role="status">
          <span>✅ {notice.text}</span>
          <div className="prim-banner-actions">
            {notice.actionUrl && (
              <a
                className="btn btn-xs btn-primary"
                href={notice.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="prim-notice-open-link"
              >
                Open Link ↗
              </a>
            )}
            <button
              type="button"
              className="prim-banner-dismiss"
              aria-label="Dismiss notice"
              onClick={() => setNotice(null)}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Hidden Discovery Unlock Bar */}
      {(hiddenTriggerCount > 0 || hiddenLinkCount > 0) && (
        <div className="prim-hidden-bar">
          <span className="prim-hidden-label">
            🕵️ {hiddenTriggerCount} hidden Trigger{hiddenTriggerCount === 1 ? '' : 's'}
            {hiddenLinkCount > 0
              ? ` · ${hiddenLinkCount} hidden Link${hiddenLinkCount === 1 ? '' : 's'}`
              : ''}
          </span>
          <div className="prim-unlock-row">
            <input
              className="input"
              placeholder="Enter /command or key…"
              value={unlockInput}
              onChange={(e) => setUnlockInput(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={() => loadPrimitives(unlockInput)}
            >
              Unlock
            </button>
          </div>
        </div>
      )}

      {/* Add Trigger Form */}
      {showAddTrigger && user && (
        <TriggerForm
          mode="create"
          links={links}
          isProposalRole={isProposalRole}
          busy={busy === 'create_trigger'}
          disabled={busy !== '' && busy !== 'create_trigger'}
          onSubmit={handleCreateTrigger}
          onCancel={() => setShowAddTrigger(false)}
        />
      )}

      {/* Add Link Form */}
      {showAddLink && user && (
        <LinkForm
          triggers={triggers}
          preset={linkPreset}
          isProposalRole={isProposalRole}
          busy={busy === 'create_link'}
          disabled={busy !== '' && busy !== 'create_link'}
          onSubmit={handleCreateLink}
          onCancel={() => {
            setShowAddLink(false);
            setLinkPreset(null);
          }}
          onError={setErrorMsg}
        />
      )}

      {/* Segmented filter tabs + search when managing multiple items */}
      {totalCount > 0 && (triggers.length > 0 && links.length > 0 || totalCount >= 4) && (
        <div className="prim-toolbar" data-testid="prim-filter-toolbar">
          <div className="prim-tabs" role="tablist" aria-label="Filter Triggers and Links">
            {[
              { id: 'all', label: `All (${totalCount})` },
              { id: 'triggers', label: `Triggers (${triggers.length})` },
              { id: 'links', label: `Links (${links.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                data-testid={`prim-tab-${tab.id}`}
                className={`prim-tab ${activeTab === tab.id ? 'is-active' : ''}`.trim()}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {totalCount >= 4 && (
            <input
              type="search"
              className="input prim-search-input"
              placeholder="Filter…"
              aria-label="Filter triggers and links"
              data-testid="prim-filter-input"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
          )}
        </div>
      )}

      {/* Active Triggers & Links Lists */}
      {loading && triggers.length === 0 && links.length === 0 ? (
        <div className="prim-muted prim-loading-row">
          <SprayCanPendingLoader size={14} label="Loading Triggers & Links…" />
        </div>
      ) : (
        <div className="prim-lists">
          {showTriggersSection && (
            <div className="prim-group">
              <div className="prim-group-label">
                <span>Triggers</span>
                <span className="prim-group-count">{filteredTriggers.length}</span>
              </div>
              {filteredTriggers.map((t) => (
                <TriggerItemCard
                  key={t.id}
                  trigger={t}
                  links={links}
                  boundHiddenLinks={boundHiddenLinksByTriggerId.get(t.id) || []}
                  canManage={Boolean(user)}
                  isProposalRole={isProposalRole}
                  isEditing={editingTriggerId === t.id}
                  isConfirmingDelete={confirmDeleteTriggerId === t.id}
                  busyKey={busy}
                  onFire={handleFireTrigger}
                  onStartEdit={(trg) => {
                    triggerHaptic('tap');
                    resetInlineModes();
                    setEditingTriggerId(trg.id);
                  }}
                  onCancelEdit={() => setEditingTriggerId('')}
                  onSaveEdit={handleUpdateTrigger}
                  onRequestDelete={(trg) => {
                    triggerHaptic('tap');
                    setEditingTriggerId('');
                    setEditingLinkId('');
                    setConfirmDeleteLinkId('');
                    setConfirmDeleteTriggerId((prev) => (prev === trg.id ? '' : trg.id));
                  }}
                  onCancelDelete={() => setConfirmDeleteTriggerId('')}
                  onConfirmDelete={handleDeleteTrigger}
                  onAttachHiddenLink={handleAttachHiddenLinkForTrigger}
                />
              ))}
            </div>
          )}

          {showLinksSection && (
            <div className="prim-group">
              <div className="prim-group-label">
                <span>Surface Links</span>
                <span className="prim-group-count">{filteredLinks.length}</span>
              </div>
              {filteredLinks.map((l) => (
                <LinkItemCard
                  key={l.id}
                  link={l}
                  triggers={triggers}
                  boundTrigger={l.unlockTriggerId ? triggerById.get(l.unlockTriggerId) || null : null}
                  canManage={Boolean(user)}
                  isProposalRole={isProposalRole}
                  isEditing={editingLinkId === l.id}
                  isConfirmingDelete={confirmDeleteLinkId === l.id}
                  busyKey={busy}
                  onPreviewMedia={(item) => {
                    triggerHaptic('tap');
                    setPreviewMediaLink(item);
                  }}
                  onTeleport={onFocusParcel ? handleTeleportLink : null}
                  onStartEdit={(item) => {
                    triggerHaptic('tap');
                    resetInlineModes();
                    setEditingLinkId(item.id);
                  }}
                  onCancelEdit={() => setEditingLinkId('')}
                  onSaveEdit={handleUpdateLink}
                  onError={setErrorMsg}
                  onRequestDelete={(item) => {
                    triggerHaptic('tap');
                    setEditingTriggerId('');
                    setEditingLinkId('');
                    setConfirmDeleteTriggerId('');
                    setConfirmDeleteLinkId((prev) => (prev === item.id ? '' : item.id));
                  }}
                  onCancelDelete={() => setConfirmDeleteLinkId('')}
                  onConfirmDelete={handleDeleteLink}
                />
              ))}
            </div>
          )}

          {totalCount === 0 && (
            <div className="prim-muted">No Triggers or Surface Links attached yet.</div>
          )}

          {totalCount > 0 && !showTriggersSection && !showLinksSection && (
            <div className="prim-muted">
              {normalizedQuery
                ? `No matches for "${filterQuery.trim()}".`
                : activeTab === 'triggers'
                  ? 'No Triggers attached yet.'
                  : 'No Surface Links attached yet.'}
            </div>
          )}
        </div>
      )}

      {showAuditLog && user && (
        <TriggerAuditDrawer
          parcelId={parcelId}
          sculptureId={sculptureId}
          triggers={triggers}
          refreshToken={auditRefreshToken}
          isManager={role === 'landholder' || role === 'dao_member'}
          onClose={() => setShowAuditLog(false)}
        />
      )}

      <MediaLinkPreviewModal
        open={Boolean(previewMediaLink)}
        link={previewMediaLink}
        onLandPresent={Boolean(userLocation?.lat != null && userLocation?.lng != null)}
        onClose={() => setPreviewMediaLink(null)}
      />

      <TransportModal
        open={transportOpen}
        mode={sculptureId ? 'entity' : 'viewport'}
        sourceParcelId={parcelId}
        sculpture={sculpture || (sculptureId ? { id: sculptureId, title: sculptureId } : null)}
        links={links}
        user={user}
        userLocation={userLocation}
        onViewportTeleport={(dest) => {
          if (dest?.targetParcelId && onFocusParcel) {
            onFocusParcel(dest.targetParcelId, dest);
          }
          setTransportOpen(false);
        }}
        onTransportCreated={() => {
          loadPrimitives();
          onChanged?.();
        }}
        onClose={() => setTransportOpen(false)}
      />

      <ConsensusKeyModal
        open={consensusOpen}
        parcelId={parcelId}
        parcelName={parcelName}
        user={user}
        userLocation={userLocation}
        isMobile={compact}
        onViewportTeleport={(dest) => {
          if (dest?.targetParcelId && onFocusParcel) {
            onFocusParcel(dest.targetParcelId, dest);
          }
          setConsensusOpen(false);
        }}
        onClose={() => setConsensusOpen(false)}
      />

      <ActivityGalleryModal
        open={activitiesOpen}
        parcelId={parcelId}
        user={user}
        isMobile={compact}
        onOpenBuilder={(tpl) => {
          setActivitiesOpen(false);
          setBuilderTemplate(tpl || null);
          setBuilderOpen(true);
        }}
        onFocusParcel={(pid) => {
          setActivitiesOpen(false);
          onFocusParcel?.(pid);
        }}
        onClose={() => setActivitiesOpen(false)}
      />

      <ActivityBuilderModal
        open={builderOpen}
        initialParcelId={parcelId}
        initialTemplate={builderTemplate}
        user={user}
        userLocation={userLocation}
        isMobile={compact}
        onPublished={() => {
          loadPrimitives();
          onChanged?.();
        }}
        onClose={() => setBuilderOpen(false)}
      />
    </section>
  );
}
