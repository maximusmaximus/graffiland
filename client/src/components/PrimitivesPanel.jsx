import React, { useCallback, useEffect, useState } from 'react';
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
import CheckpointsModal from './CheckpointsModal.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';

const TRIGGER_LABELS = {
  press_tap: '👆 Press / Tap',
  move_drag: '✋ Move / Drag',
  proximity_enter: '📍 Proximity',
  chat_command: '💬 Chat Command'
};

const LINK_DIR_LABELS = {
  bidirectional: '⇄ Pull & Send',
  pull: '↙ Pull',
  send: '↗ Send'
};

const FACE_OPTIONS = ['front', 'back', 'north', 'south', 'east', 'west', 'top', 'surface'];

/**
 * Downscales an uploaded image File to <= 512px max dimension and <= 150 KB JPEG/WebP
 * matching the platform Media Link low-res preview contract (Decision A2).
 */
async function downscaleMediaPreviewFile(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.readAsDataURL(file);
  });
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { dataUrl, width: 256, height: 256 };
  }
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unsupported image format'));
    el.src = dataUrl;
  });
  const scale = Math.min(1, 512 / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round((img.width || 256) * scale));
  const height = Math.max(1, Math.round((img.height || 256) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl, width, height };
  ctx.drawImage(img, 0, 0, width, height);
  let out = canvas.toDataURL('image/webp', 0.78);
  if (!out.startsWith('data:image/webp') || out.length > 195_000) {
    out = canvas.toDataURL('image/jpeg', 0.72);
  }
  return { dataUrl: out, width, height };
}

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
  const [role, setRole] = useState('other_human');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [unlockInput, setUnlockInput] = useState('');
  const [showAddTrigger, setShowAddTrigger] = useState(false);
  const [showAddLink, setShowAddLink] = useState(false);
  const [previewMediaLink, setPreviewMediaLink] = useState(null);
  const [transportOpen, setTransportOpen] = useState(false);
  const [consensusOpen, setConsensusOpen] = useState(false);
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);
  const [checkpointGroupCount, setCheckpointGroupCount] = useState(0);
  const [builderTemplate, setBuilderTemplate] = useState(null);

  // Add Trigger form
  const [trgType, setTrgType] = useState('press_tap');
  const [trgName, setTrgName] = useState('');
  const [trgDesc, setTrgDesc] = useState('');
  const [trgHidden, setTrgHidden] = useState(false);
  const [trgChatCmd, setTrgChatCmd] = useState('');
  const [trgUnlockSecret, setTrgUnlockSecret] = useState('');
  const [trgUnlockHint, setTrgUnlockHint] = useState('');
  const [trgRadiusM, setTrgRadiusM] = useState(4);
  const [trgActionType, setTrgActionType] = useState('notify');

  // Add Link form
  const [lnkType, setLnkType] = useState('web');
  const [lnkDir, setLnkDir] = useState('bidirectional');
  const [lnkTitle, setLnkTitle] = useState('');
  const [lnkUrl, setLnkUrl] = useState('');
  const [lnkTargetParcel, setLnkTargetParcel] = useState('');
  const [lnkFace, setLnkFace] = useState('front');
  const [lnkHidden, setLnkHidden] = useState(false);
  const [lnkUnlockTriggerId, setLnkUnlockTriggerId] = useState('');
  const [lnkFullResPolicy, setLnkFullResPolicy] = useState('creator_url');
  const [lnkPreview, setLnkPreview] = useState(null);

  const loadPrimitives = useCallback(
    async (extraSecret = '', extraUnlockedIds = null) => {
      if (!parcelId) return;
      setLoading(true);
      try {
        const idsToUse = extraUnlockedIds || unlockedTriggerIds;
        const [trgRes, lnkRes, cpRes] = await Promise.all([
          api.listTriggers(parcelId, {
            sculptureId,
            includeHidden: true,
            unlockSecret: extraSecret || undefined
          }),
          api.listLinks(parcelId, {
            sculptureId,
            includeHidden: true,
            unlockedTriggerIds: idsToUse
          }),
          !sculptureId
            ? api.listCheckpointGroups(parcelId, { limit: 20 }).catch(() => ({ total: 0 }))
            : Promise.resolve({ total: 0 })
        ]);
        setTriggers(Array.isArray(trgRes?.triggers) ? trgRes.triggers : []);
        setHiddenTriggerCount(Number(trgRes?.hiddenCount || 0));
        setLinks(Array.isArray(lnkRes?.links) ? lnkRes.links : []);
        setHiddenLinkCount(Number(lnkRes?.hiddenCount || 0));
        setCheckpointGroupCount(Number(cpRes?.total || 0));
        if (trgRes?.role) setRole(trgRes.role);
      } catch (err) {
        setErrorMsg(err?.message || 'Could not load Triggers & Links.');
      } finally {
        setLoading(false);
      }
    },
    [parcelId, sculptureId, unlockedTriggerIds]
  );

  useEffect(() => {
    if (parcelId) loadPrimitives();
  }, [parcelId, sculptureId, loadPrimitives]);

  const handleFireTrigger = async (trg) => {
    if (!trg?.id || busy) return;
    triggerHaptic('tap');
    setBusy(`fire:${trg.id}`);
    setErrorMsg('');
    setNotice('');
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
      const revealedCount = Array.isArray(res?.outcome?.revealedLinks)
        ? res.outcome.revealedLinks.length
        : 0;
      const msg =
        revealedCount > 0
          ? `Triggered "${trg.name}" — unlocked ${revealedCount} hidden Link${revealedCount === 1 ? '' : 's'}!`
          : `Triggered "${trg.name}" (${res?.outcome?.actionType || 'ok'})`;
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadPrimitives(unlockInput, nextUnlocked);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not fire Trigger.');
    } finally {
      setBusy('');
    }
  };

  const handleCreateTrigger = async (e) => {
    e.preventDefault();
    if (!parcelId || !trgName.trim()) return;
    triggerHaptic('tap');
    setBusy('create_trigger');
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.createTrigger(parcelId, {
        sculptureId: sculptureId || undefined,
        triggerType: trgType,
        name: trgName.trim(),
        description: trgDesc.trim(),
        isHidden: trgHidden,
        unlockMode: trgHidden ? (trgType === 'chat_command' ? 'chat_command' : 'key') : 'none',
        chatCommand: trgType === 'chat_command' ? trgChatCmd.trim() : '',
        unlockSecret: trgHidden ? trgUnlockSecret.trim() || trgChatCmd.trim() : '',
        unlockHint: trgHidden ? trgUnlockHint.trim() : '',
        proximityRadiusM: Number(trgRadiusM || 4),
        actionType: trgActionType,
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Trigger "${trgName.trim()}" submitted to the Trigger proposal queue!`
          : `Trigger "${trgName.trim()}" added!`;
      setNotice(msg);
      notifySettingsSaved(msg);
      setTrgName('');
      setTrgDesc('');
      setTrgChatCmd('');
      setTrgUnlockSecret('');
      setTrgUnlockHint('');
      setShowAddTrigger(false);
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not create Trigger.');
    } finally {
      setBusy('');
    }
  };

  const handleCreateLink = async (e) => {
    e.preventDefault();
    if (!parcelId || !lnkTitle.trim()) return;
    triggerHaptic('tap');
    setBusy('create_link');
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.createLink(parcelId, {
        sculptureId: sculptureId || undefined,
        linkType: lnkType,
        direction: lnkDir,
        title: lnkTitle.trim(),
        targetUrl: lnkUrl.trim(),
        targetParcelId: lnkTargetParcel.trim(),
        surfaceAttachment: { face: lnkFace, shapeAnchor: sculptureId ? 'object' : 'land' },
        isHidden: lnkHidden,
        unlockTriggerId: lnkUnlockTriggerId,
        fullResPolicy: lnkFullResPolicy,
        ...(lnkPreview
          ? {
              previewDataUrl: lnkPreview.dataUrl,
              previewWidth: lnkPreview.width,
              previewHeight: lnkPreview.height
            }
          : {}),
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      triggerHaptic('success');
      const msg =
        res?.status === 'pending_approval'
          ? `Link "${lnkTitle.trim()}" submitted to the Link proposal queue!`
          : `Link "${lnkTitle.trim()}" attached to ${lnkFace} surface!`;
      setNotice(msg);
      notifySettingsSaved(msg);
      setLnkTitle('');
      setLnkUrl('');
      setLnkTargetParcel('');
      setLnkPreview(null);
      setShowAddLink(false);
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not attach Link.');
    } finally {
      setBusy('');
    }
  };

  const handleDeleteLink = async (link) => {
    if (!link?.id || busy) return;
    triggerHaptic('tap');
    setBusy(`del:${link.id}`);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await api.deleteLink(link.id);
      const msg =
        res?.status === 'pending_approval'
          ? `Removal of "${link.title}" sent to Link proposal queue.`
          : `Removed Link "${link.title}".`;
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadPrimitives();
      onChanged?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not remove Link.');
    } finally {
      setBusy('');
    }
  };

  const handlePreviewFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const scaled = await downscaleMediaPreviewFile(file);
      setLnkPreview(scaled);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not process preview image.');
    }
  };

  if (!parcelId) return null;

  const isProposalRole = role !== 'landholder';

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
            <strong>Triggers</strong> react to taps, drags, entering proximity, or chat commands
            (including Hidden Triggers unlocked by a secret phrase or key). <strong>Links</strong>{' '}
            attach to any surface of a Land or 3D Object to pull/send data, link media previews
            (cached up to 512px / 150 KB), or connect Lands. Non-owners &amp; DAO members submit
            changes into typed approval queues.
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
                data-testid="prim-open-checkpoints-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setCheckpointsOpen(true);
                }}
              >
                🚩 Checkpoints{checkpointGroupCount > 0 ? ` (${checkpointGroupCount})` : ''}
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
                className="btn btn-xs btn-outline"
                data-testid="prim-toggle-add-trigger-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setShowAddTrigger((v) => !v);
                  setShowAddLink(false);
                }}
              >
                {showAddTrigger ? 'Close' : '+ Trigger'}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="prim-toggle-add-link-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setShowAddLink((v) => !v);
                  setShowAddTrigger(false);
                }}
              >
                {showAddLink ? 'Close' : '+ Link'}
              </button>
            </>
          )}
        </div>
      </div>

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

      {/* Hidden Discovery Unlock Bar */}
      {(hiddenTriggerCount > 0 || hiddenLinkCount > 0) && (
        <div className="prim-hidden-bar">
          <span className="prim-hidden-label">
            🕵️ {hiddenTriggerCount} hidden Trigger{hiddenTriggerCount === 1 ? '' : 's'}
            {hiddenLinkCount > 0 ? ` · ${hiddenLinkCount} hidden Link${hiddenLinkCount === 1 ? '' : 's'}` : ''}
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

      {/* Add Trigger Form (Progressive Disclosure) */}
      {showAddTrigger && user && (
        <form className="prim-form" data-testid="prim-add-trigger-form" onSubmit={handleCreateTrigger}>
          <div className="prim-form-title">
            <strong>{isProposalRole ? 'Propose Trigger' : 'Add Trigger'}</strong>
            <span className="prim-role-note">
              {isProposalRole ? 'Routes to Trigger queue for approval' : 'Activates immediately'}
            </span>
          </div>
          <div className="prim-form-grid">
            <select
              className="input"
              aria-label="Trigger type"
              value={trgType}
              onChange={(e) => setTrgType(e.target.value)}
            >
              <option value="press_tap">👆 Press / Tap</option>
              <option value="move_drag">✋ Move / Drag</option>
              <option value="proximity_enter">📍 Proximity / Enter</option>
              <option value="chat_command">💬 Chat Command</option>
            </select>
            <select
              className="input"
              aria-label="Trigger action"
              value={trgActionType}
              onChange={(e) => setTrgActionType(e.target.value)}
            >
              <option value="notify">Show Notice</option>
              <option value="reveal_hidden">Reveal Hidden Links</option>
              <option value="open_link">Open Link</option>
              <option value="reward">Reward / Faucet</option>
            </select>
          </div>
          <input
            className="input"
            maxLength={80}
            placeholder="Trigger name (e.g. Secret Doorbell)"
            data-testid="prim-trigger-name-input"
            value={trgName}
            onChange={(e) => setTrgName(e.target.value)}
            required
          />
          <input
            className="input"
            maxLength={240}
            placeholder="Optional description"
            value={trgDesc}
            onChange={(e) => setTrgDesc(e.target.value)}
          />
          {trgType === 'chat_command' && (
            <input
              className="input mono"
              placeholder="Chat command (e.g. /open)"
              value={trgChatCmd}
              onChange={(e) => setTrgChatCmd(e.target.value)}
              required
            />
          )}
          {trgType === 'proximity_enter' && (
            <label className="prim-inline-field">
              <span>Trigger radius (meters)</span>
              <input
                type="number"
                className="input"
                min={0.5}
                max={50}
                step={0.5}
                value={trgRadiusM}
                onChange={(e) => setTrgRadiusM(Number(e.target.value || 4))}
              />
            </label>
          )}
          <label className="gov-check-row">
            <input
              type="checkbox"
              checked={trgHidden}
              onChange={(e) => setTrgHidden(e.target.checked)}
            />
            <span>Hidden Trigger (unlocked via chat command or secret key)</span>
          </label>
          {trgHidden && (
            <div className="prim-form-grid">
              <input
                className="input"
                placeholder="Secret phrase or key"
                value={trgUnlockSecret}
                onChange={(e) => setTrgUnlockSecret(e.target.value)}
              />
              <input
                className="input"
                placeholder="Public clue / hint (optional)"
                value={trgUnlockHint}
                onChange={(e) => setTrgUnlockHint(e.target.value)}
              />
            </div>
          )}
          <button
            type="submit"
            className={`btn btn-primary btn-sm${busy === 'create_trigger' ? ' is-spray-pending' : ''}`}
            data-testid="prim-trigger-submit-btn"
            disabled={busy !== ''}
          >
            {busy === 'create_trigger' ? (
              <SprayCanPendingLoader size={14} label="Saving…" testId="primitives-save-spray-loader" />
            ) : isProposalRole ? (
              'Submit Trigger Proposal'
            ) : (
              'Save Trigger'
            )}
          </button>
        </form>
      )}

      {/* Add Link Form (Progressive Disclosure) */}
      {showAddLink && user && (
        <form className="prim-form" data-testid="prim-add-link-form" onSubmit={handleCreateLink}>
          <div className="prim-form-title">
            <strong>{isProposalRole ? 'Propose Surface Link' : 'Attach Surface Link'}</strong>
            <span className="prim-role-note">
              {isProposalRole ? 'Routes to Link queue for approval' : 'Attaches immediately'}
            </span>
          </div>
          <div className="prim-form-grid">
            <select
              className="input"
              aria-label="Link type"
              value={lnkType}
              onChange={(e) => setLnkType(e.target.value)}
            >
              <option value="web">🌐 Web Link</option>
              <option value="media">🖼️ Media (Low-Res Preview)</option>
              <option value="old_medium">🎞️ Old Medium / Archive</option>
              <option value="land">🗺️ Another Land</option>
              <option value="app">📱 Linked App</option>
              <option value="transport">🌀 Transport Link</option>
            </select>
            <select
              className="input"
              aria-label="Link direction"
              value={lnkDir}
              onChange={(e) => setLnkDir(e.target.value)}
            >
              <option value="bidirectional">⇄ Bidirectional</option>
              <option value="pull">↙ Pull</option>
              <option value="send">↗ Send</option>
            </select>
          </div>
          <div className="prim-form-grid">
            <input
              className="input"
              maxLength={80}
              placeholder="Link title"
              data-testid="prim-link-title-input"
              value={lnkTitle}
              onChange={(e) => setLnkTitle(e.target.value)}
              required
            />
            <select
              className="input"
              aria-label="Surface face"
              value={lnkFace}
              onChange={(e) => setLnkFace(e.target.value)}
            >
              {FACE_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  Surface: {f}
                </option>
              ))}
            </select>
          </div>
          {lnkType === 'land' || lnkType === 'transport' ? (
            <input
              className="input mono"
              placeholder="Target Land ID (e.g. GLAND-9Q9P1)"
              value={lnkTargetParcel}
              onChange={(e) => setLnkTargetParcel(e.target.value)}
            />
          ) : null}
          <input
            className="input"
            type="url"
            placeholder="https:// destination URL"
            data-testid="prim-link-url-input"
            value={lnkUrl}
            onChange={(e) => setLnkUrl(e.target.value)}
            required={lnkType !== 'land' && lnkType !== 'transport'}
          />
          {(lnkType === 'media' || lnkType === 'old_medium') && (
            <div className="prim-media-box">
              <label className="prim-inline-field">
                <span>Low-res preview image (auto-resized ≤512px / 150 KB)</span>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={handlePreviewFileChange} />
              </label>
              {lnkPreview && (
                <img
                  src={lnkPreview.dataUrl}
                  alt="Low-res media preview"
                  className="prim-thumb-preview"
                />
              )}
              <select
                className="input"
                aria-label="Higher-resolution viewing policy"
                value={lnkFullResPolicy}
                onChange={(e) => setLnkFullResPolicy(e.target.value)}
              >
                <option value="creator_url">Full-res via Creator URL</option>
                <option value="linked_app">Full-res via Linked App</option>
                <option value="on_land_unlock">Full-res unlocked On-Land</option>
              </select>
            </div>
          )}
          <label className="gov-check-row">
            <input
              type="checkbox"
              checked={lnkHidden}
              onChange={(e) => setLnkHidden(e.target.checked)}
            />
            <span>Hidden Link (revealed when a Trigger fires)</span>
          </label>
          {lnkHidden && triggers.length > 0 && (
            <select
              className="input"
              value={lnkUnlockTriggerId}
              onChange={(e) => setLnkUnlockTriggerId(e.target.value)}
            >
              <option value="">Optional: bind unlock to a Trigger…</option>
              {triggers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.triggerType})
                </option>
              ))}
            </select>
          )}
          <button
            type="submit"
            className={`btn btn-primary btn-sm${busy === 'create_link' ? ' is-spray-pending' : ''}`}
            data-testid="prim-link-submit-btn"
            disabled={busy !== ''}
          >
            {busy === 'create_link' ? (
              <SprayCanPendingLoader size={15} label="Attaching…" />
            ) : isProposalRole ? (
              'Submit Link Proposal'
            ) : (
              'Attach Link'
            )}
          </button>
        </form>
      )}

      {/* Active Triggers List */}
      {loading && triggers.length === 0 && links.length === 0 ? (
        <div className="prim-muted">Loading Triggers &amp; Links…</div>
      ) : (
        <div className="prim-lists">
          {triggers.length > 0 && (
            <div className="prim-group">
              <div className="prim-group-label">Triggers</div>
              {triggers.map((t) => (
                <div key={t.id} className="prim-item-row" data-testid={`prim-trigger-row-${t.id}`}>
                  <div className="prim-item-info">
                    <div className="prim-item-title">
                      <span>{t.name}</span>
                      <span className="prim-chip">
                        {TRIGGER_LABELS[t.triggerType] || t.triggerType}
                      </span>
                      {t.isHidden && <span className="prim-chip is-hidden">🕵️ Hidden</span>}
                    </div>
                    {t.description && <div className="prim-item-desc">{t.description}</div>}
                    <div className="prim-item-meta mono">
                      Action: {t.actionType} · Fired {t.fireCount}×
                      {t.chatCommand ? ` · ${t.chatCommand}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-xs btn-primary${busy === `fire:${t.id}` ? ' is-spray-pending' : ''}`}
                    data-testid={`prim-fire-trigger-${t.id}`}
                    disabled={busy !== ''}
                    onClick={() => handleFireTrigger(t)}
                  >
                    {busy === `fire:${t.id}` ? (
                      <SprayCanPendingLoader size={13} />
                    ) : (
                      '⚡ Fire'
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}

          {links.length > 0 && (
            <div className="prim-group">
              <div className="prim-group-label">Surface Links</div>
              {links.map((l) => (
                <div key={l.id} className="prim-item-row" data-testid={`prim-link-row-${l.id}`}>
                  {l.media?.previewUrl && (
                    <button
                      type="button"
                      className="prim-link-thumb-btn"
                      aria-label={`Preview media ${l.title}`}
                      data-testid={`prim-media-preview-trigger-${l.id}`}
                      onClick={() => {
                        triggerHaptic('tap');
                        setPreviewMediaLink(l);
                      }}
                    >
                      <img
                        src={l.media.previewUrl}
                        alt={l.title}
                        className="prim-link-thumb"
                      />
                    </button>
                  )}
                  <div className="prim-item-info">
                    <div className="prim-item-title">
                      <span>{l.title}</span>
                      <span className="prim-chip">{l.linkType}</span>
                      <span className="prim-chip">
                        {LINK_DIR_LABELS[l.direction] || l.direction}
                      </span>
                      {l.surfaceAttachment?.face && (
                        <span className="prim-chip">◻ {l.surfaceAttachment.face}</span>
                      )}
                    </div>
                    {l.targetParcelId && (
                      <div className="prim-item-meta mono">Target Land: {l.targetParcelId}</div>
                    )}
                    {l.media?.fullResPolicy && (l.linkType === 'media' || l.linkType === 'old_medium') && (
                      <div className="prim-item-meta">
                        Full-res policy: {l.media.fullResPolicy.replace(/_/g, ' ')}
                      </div>
                    )}
                  </div>
                  <div className="prim-item-actions">
                    {(l.linkType === 'media' || l.linkType === 'old_medium') && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid={`prim-media-preview-btn-${l.id}`}
                        onClick={() => {
                          triggerHaptic('tap');
                          setPreviewMediaLink(l);
                        }}
                      >
                        Preview
                      </button>
                    )}
                    {l.targetParcelId && onFocusParcel && (
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        data-testid={`prim-teleport-link-${l.id}`}
                        onClick={async () => {
                          triggerHaptic('tap');
                          try {
                            const dest = await api.resolveViewportTransport({
                              linkId: l.id,
                              targetParcelId: l.targetParcelId,
                              sourceParcelId: parcelId
                            });
                            onFocusParcel(dest.targetParcelId, dest);
                          } catch {
                            onFocusParcel(l.targetParcelId);
                          }
                        }}
                      >
                        🚀 Go
                      </button>
                    )}
                    {l.targetUrl && l.linkType !== 'media' && l.linkType !== 'old_medium' && (
                      <a
                        className="btn btn-xs btn-outline"
                        href={l.targetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open ↗
                      </a>
                    )}
                    {user && (
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        disabled={busy !== ''}
                        aria-label={`Remove link ${l.title}`}
                        onClick={() => handleDeleteLink(l)}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {triggers.length === 0 && links.length === 0 && (
            <div className="prim-muted">
              No Triggers or Surface Links attached yet.
            </div>
          )}
        </div>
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

      <CheckpointsModal
        open={checkpointsOpen}
        parcelId={parcelId}
        parcelName={parcelName}
        triggers={triggers}
        links={links}
        user={user}
        isMobile={compact}
        onChanged={() => {
          loadPrimitives();
          onChanged?.();
        }}
        onClose={() => setCheckpointsOpen(false)}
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
