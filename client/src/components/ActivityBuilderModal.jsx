import React, { useEffect, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';

const CATEGORY_OPTIONS = [
  { value: 'discovery', label: '🔍 Discovery' },
  { value: 'collection', label: '🧩 Collection' },
  { value: 'transport', label: '🌀 Transport' },
  { value: 'chat_unlock', label: '💬 Chat Unlock' },
  { value: 'collaborative_build', label: '🤝 Collaborative Build' },
  { value: 'consensus_key', label: '🔑 Physical Key' },
  { value: 'physics_blueprint', label: '🧪 Hand & Physics Blueprint' },
  { value: 'checkpoint_course', label: '🚩 Checkpoint Course (Advanced)' },
  { value: 'custom', label: '✨ Custom' }
];

const HAND_MODE_OPTIONS = [
  { value: 'none', label: 'None (Standard Tap)' },
  { value: 'tap_impulse', label: 'Tap Impulse' },
  { value: 'grab', label: 'Hand Grab (WebXR post-v1)' },
  { value: 'push', label: 'Hand Push (WebXR post-v1)' },
  { value: 'gesture_wave', label: 'Wave Gesture' },
  { value: 'pinch_scale', label: 'Two-Hand Pinch Scale' }
];

function createEmptyDefinition() {
  return {
    schemaVersion: 'spray-activity-v1',
    templateId: '',
    title: '',
    description: '',
    category: 'discovery',
    difficulty: 'simple',
    triggers: [
      {
        name: 'Starter Beacon',
        triggerType: 'press_tap',
        targetType: 'land',
        isHidden: false,
        chatCommand: '',
        actionType: 'notify',
        actionPayload: { message: 'Activity started!' }
      }
    ],
    links: [],
    transports: [],
    consensusKeys: [],
    rewards: [{ rewardType: 'badge', label: 'Explorer Badge', amountEth: 0 }],
    steps: [
      { order: 1, title: 'Step 1', instruction: 'Tap the Starter Beacon on this Land.' }
    ],
    physicsMeta: {
      gravityEnabled: false,
      massKg: 1,
      restitution: 0.35,
      snapSurface: 'ground',
      collisionMode: 'box',
      notes: ''
    },
    handInteraction: {
      interactionMode: 'none',
      twoHanded: false,
      hapticPulseMs: 20,
      webxrTarget: 'post-v1',
      fallbackInput: 'tap_or_drag'
    }
  };
}

/**
 * Visual + Declarative Activity Builder (PRD Sec 4 + User Decisions A1 & A3).
 * Composes Triggers, Surface Links, Transports, Physical Consensus Keys, Rewards, Steps,
 * and typed Hand/Physics hooks into `spray-activity-v1` JSON (the exact contract AI Agents use via MCP).
 */
export default function ActivityBuilderModal({
  open = false,
  initialParcelId = '',
  initialTemplate = null,
  user = null,
  userLocation = null,
  isMobile = false,
  onPublished = null,
  onClose = null
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [editorTab, setEditorTab] = useState('visual'); // 'visual' | 'json'
  const [targetParcelId, setTargetParcelId] = useState(initialParcelId || '');
  const [governedLands, setGovernedLands] = useState([]);
  const [def, setDef] = useState(() => createEmptyDefinition());
  const [jsonDraft, setJsonDraft] = useState('');
  const [validation, setValidation] = useState(null);
  const [materializePrimitives, setMaterializePrimitives] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [lastDeployed, setLastDeployed] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    const base = initialTemplate
      ? {
          ...createEmptyDefinition(),
          ...JSON.parse(JSON.stringify(initialTemplate))
        }
      : createEmptyDefinition();
    setDef(base);
    setJsonDraft(JSON.stringify(base, null, 2));
    setValidation(null);
    setNotice('');
    setLastDeployed(null);
    setErrorMsg('');
    if (initialParcelId) setTargetParcelId(initialParcelId);
    if (user) {
      api
        .listGovernedLands()
        .then((res) => {
          const lands = Array.isArray(res?.lands) ? res.lands : [];
          setGovernedLands(lands);
          if (!initialParcelId && lands[0]?.parcelId) {
            setTargetParcelId((prev) => prev || lands[0].parcelId);
          }
        })
        .catch(() => {});
    }
  }, [open, initialParcelId, initialTemplate, user]);

  if (!open) return null;

  const updateDef = (updater) => {
    setDef((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      setJsonDraft(JSON.stringify(next, null, 2));
      return next;
    });
  };

  const resolveActiveDefinition = () => {
    if (editorTab === 'json') {
      return JSON.parse(jsonDraft);
    }
    return def;
  };

  const handleValidate = async () => {
    setBusy('validate');
    setErrorMsg('');
    setNotice('');
    try {
      const candidate = resolveActiveDefinition();
      const res = await api.validateActivity(candidate);
      setValidation(res);
      if (res.valid) {
        triggerHaptic('success');
        const cpStat =
          res.stats?.checkpointGroupsCount > 0
            ? `, ${res.stats.checkpointGroupsCount} checkpoint course(s) / ${res.stats.checkpointsCount || 0} zones`
            : '';
        setNotice(
          `Valid spray-activity-v1 schema (${res.stats?.triggersCount || 0} triggers, ${res.stats?.linksCount || 0} links, ${res.stats?.transportsCount || 0} transports, ${res.stats?.consensusKeysCount || 0} physical keys${cpStat}).`
        );
      } else {
        setErrorMsg((res.errors || ['Schema validation failed.']).join(' '));
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Could not validate Activity JSON.');
    } finally {
      setBusy('');
    }
  };

  const handlePublish = async (e) => {
    e.preventDefault();
    if (!targetParcelId.trim()) {
      setErrorMsg('Choose or enter a destination Land ID first.');
      return;
    }
    setBusy('publish');
    setErrorMsg('');
    setNotice('');
    setLastDeployed(null);
    try {
      const candidate = resolveActiveDefinition();
      const pid = targetParcelId.trim();
      const res = await api.createActivity(pid, {
        definition: candidate,
        materializePrimitives,
        ...(userLocation?.lat != null && userLocation?.lng != null
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : {})
      });
      triggerHaptic('success');
      const isProposed = res.mode === 'proposed';
      const msg = isProposed
        ? `Activity "${candidate.title}" submitted to the Activity proposal queue on ${pid}!`
        : `Deployed "${candidate.title}" live on ${pid}!`;
      if (!isProposed && res.activity?.id) {
        setLastDeployed({
          activityId: res.activity.id,
          title: candidate.title || 'Activity',
          parcelId: pid
        });
      }
      setNotice(msg);
      notifySettingsSaved(msg);
      onPublished?.(res);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not publish Activity.');
    } finally {
      setBusy('');
    }
  };

  const handleUndoDeploy = async () => {
    if (!lastDeployed?.activityId) return;
    const target = lastDeployed;
    triggerHaptic('tap');
    setBusy('undo');
    setErrorMsg('');
    try {
      await api.deleteActivity(target.activityId);
      triggerHaptic('success');
      setLastDeployed(null);
      const msg = `Undid "${target.title}" on ${target.parcelId}.`;
      setNotice(msg);
      notifySettingsSaved(msg);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not undo deployed Activity.');
    } finally {
      setBusy('');
    }
  };

  const addTrigger = () =>
    updateDef((prev) => ({
      ...prev,
      triggers: [
        ...(prev.triggers || []),
        {
          name: `Trigger ${(prev.triggers || []).length + 1}`,
          triggerType: 'press_tap',
          targetType: 'land',
          isHidden: false,
          chatCommand: '',
          actionType: 'notify',
          actionPayload: {}
        }
      ]
    }));

  const addLink = () =>
    updateDef((prev) => ({
      ...prev,
      links: [
        ...(prev.links || []),
        {
          title: `Surface Link ${(prev.links || []).length + 1}`,
          linkType: 'web',
          direction: 'bidirectional',
          entityType: 'land',
          targetUrl: 'https://spray.land',
          targetParcelId: '',
          isHidden: false,
          fullResPolicy: 'creator_url',
          surfaceAttachment: { face: 'front', shapeAnchor: 'land' }
        }
      ]
    }));

  const addTransport = () =>
    updateDef((prev) => ({
      ...prev,
      transports: [
        ...(prev.transports || []),
        {
          label: `Portal Hop ${(prev.transports || []).length + 1}`,
          transportKind: 'viewport',
          targetParcelId: '',
          featurePersistencePolicy: 'keep_all'
        }
      ]
    }));

  const addConsensusKey = () =>
    updateDef((prev) => ({
      ...prev,
      consensusKeys: [
        ...(prev.consensusKeys || []),
        {
          name: `Physical Key ${(prev.consensusKeys || []).length + 1}`,
          objectCategory: 'collectible',
          requiredCameras: 2,
          sessionWindowSec: 120,
          outcomeType: 'faucet_reward',
          outcomePayload: { rewardLabel: 'Explorer Drop', rewardAmountEth: 0.001 }
        }
      ]
    }));

  const addCheckpointGroup = () =>
    updateDef((prev) => ({
      ...prev,
      difficulty: 'advanced',
      checkpointGroups: [
        ...(prev.checkpointGroups || []),
        {
          name: `Checkpoint Course ${(prev.checkpointGroups || []).length + 1}`,
          completionMode: 'all_ordered',
          visibility: 'visible',
          presenceMode: 'gps_or_ar',
          resetWindowSec: 90,
          repeatable: false,
          onCompleteActionType: 'notify',
          onCompletePayload: { message: 'All checkpoints cleared!' },
          checkpoints: [
            { sortOrder: 0, label: 'Start Gate', shape: 'cylinder', dx: -3, dy: 0, dz: 0, radiusM: 1.6, color: '#00f0ff' },
            { sortOrder: 1, label: 'Finish Gate', shape: 'gate_plane', dx: 3, dy: 0, dz: 0, widthM: 2.6, yawDeg: 90, color: '#22c55e' }
          ]
        }
      ]
    }));

  const addStep = () =>
    updateDef((prev) => ({
      ...prev,
      steps: [
        ...(prev.steps || []),
        {
          order: (prev.steps || []).length + 1,
          title: `Step ${(prev.steps || []).length + 1}`,
          instruction: ''
        }
      ]
    }));

  return (
    <div
      className={`modal-backdrop gov-backdrop ${isMobile ? 'is-mobile' : ''}`}
      data-testid="activity-builder-backdrop"
      {...backdropProps}
    >
      <div
        className={`modal-sheet gov-sheet act-builder-sheet ${isMobile ? 'is-mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Visual and Declarative Activity Builder"
        data-testid="activity-builder-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gov-header">
          <div className="gov-header-title">
            {!isMobile && <DesktopWindowControls compact viewLabel="Activity Builder" />}
            <XeroIcon emoji="🛠️" size={18} />
            <h2>Activity Builder</h2>
            <InfoTip title="Visual + Declarative Activity Builder" mode="popover" align="left">
              Compose Triggers, Links, Transports, Physical Keys, Rewards, and post-v1 Hand/Physics
              hooks visually or as portable <code>spray-activity-v1</code> JSON. Pre-DAO Landholders
              publish immediately; Land DAOs, visitors, and AI Agents route into the Activity
              proposal queue.
            </InfoTip>
          </div>
          <button
            type="button"
            className="btn btn-sm gov-close-btn is-red-close-btn"
            aria-label="Close Activity Builder"
            data-testid="activity-builder-close"
            onClick={() => {
              triggerHaptic('tap');
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={14} />
          </button>
        </div>

        <div className="gov-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={editorTab === 'visual'}
            className={`gov-tab-btn ${editorTab === 'visual' ? 'is-active' : ''}`}
            data-testid="builder-tab-visual"
            onClick={() => {
              if (editorTab === 'json') {
                try {
                  setDef(JSON.parse(jsonDraft));
                  setErrorMsg('');
                } catch {
                  setErrorMsg('Fix invalid JSON syntax before switching back to Visual mode.');
                  return;
                }
              }
              setEditorTab('visual');
            }}
          >
            <XeroIcon emoji="🧩" size={14} />
            <span>Visual Composer</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={editorTab === 'json'}
            className={`gov-tab-btn ${editorTab === 'json' ? 'is-active' : ''}`}
            data-testid="builder-tab-json"
            onClick={() => {
              setJsonDraft(JSON.stringify(def, null, 2));
              setEditorTab('json');
            }}
          >
            <XeroIcon emoji="📄" size={14} />
            <span>Declarative JSON</span>
          </button>
        </div>

        <form className="gov-body act-builder-body" onSubmit={handlePublish}>
          {errorMsg && (
            <div className="status-banner status-banner-error" role="alert">
              ⚠️ {errorMsg}
            </div>
          )}
          {notice && (
            <div
              className={`status-banner status-banner-ok ${
                lastDeployed ? 'status-banner-with-action' : ''
              }`.trim()}
              role="status"
              data-testid="activity-builder-status-banner"
            >
              <span>✅ {notice}</span>
              {lastDeployed && (
                <button
                  type="button"
                  className="btn btn-xs status-banner-undo-btn"
                  data-testid="activity-builder-deploy-undo-btn"
                  disabled={busy === 'undo'}
                  onClick={handleUndoDeploy}
                >
                  {busy === 'undo' ? (
                    <SprayCanPendingLoader size={14} label="Undoing…" testId="activity-undo-spray-loader" />
                  ) : (
                    '↩ Undo'
                  )}
                </button>
              )}
            </div>
          )}

          {/* Target Land Selector */}
          <div className="prim-form-grid">
            <div className="gov-field">
              <label htmlFor="act-target-parcel">Target Land ID</label>
              <input
                id="act-target-parcel"
                className="input mono"
                data-testid="builder-parcel-input"
                placeholder="GLAND-9Q9P1..."
                value={targetParcelId}
                onChange={(e) => setTargetParcelId(e.target.value)}
                required
              />
            </div>
            {governedLands.length > 0 && (
              <div className="gov-field">
                <label htmlFor="act-land-quick">Quick Select Governed Land</label>
                <select
                  id="act-land-quick"
                  className="input"
                  value={governedLands.some((l) => l.parcelId === targetParcelId) ? targetParcelId : ''}
                  onChange={(e) => {
                    if (e.target.value) setTargetParcelId(e.target.value);
                  }}
                >
                  <option value="">Choose a Land…</option>
                  {governedLands.map((l) => (
                    <option key={l.parcelId} value={l.parcelId}>
                      {l.displayName || l.parcelId}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {editorTab === 'visual' ? (
            <div className="act-builder-sections">
              {/* Basics */}
              <div className="act-builder-card">
                <div className="prim-form-head">
                  <strong>1. Activity Overview</strong>
                </div>
                <input
                  className="input"
                  maxLength={90}
                  placeholder="Activity title (e.g. Solar Plaza Signal Hunt)"
                  data-testid="builder-title-input"
                  value={def.title}
                  onChange={(e) => updateDef((p) => ({ ...p, title: e.target.value }))}
                  required
                />
                <textarea
                  className="input"
                  rows={2}
                  maxLength={500}
                  placeholder="Describe what visitors & agents do in this experience…"
                  value={def.description}
                  onChange={(e) => updateDef((p) => ({ ...p, description: e.target.value }))}
                />
                <div className="prim-form-grid">
                  <select
                    className="input"
                    aria-label="Activity category"
                    value={def.category}
                    onChange={(e) => updateDef((p) => ({ ...p, category: e.target.value }))}
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input"
                    aria-label="Activity difficulty"
                    value={def.difficulty}
                    onChange={(e) => updateDef((p) => ({ ...p, difficulty: e.target.value }))}
                  >
                    <option value="simple">Simple (Quick Fun)</option>
                    <option value="medium">Medium</option>
                    <option value="advanced">Advanced</option>
                  </select>
                </div>
              </div>

              {/* Triggers */}
              <div className="act-builder-card">
                <div className="prim-form-head">
                  <strong>2. Triggers ({(def.triggers || []).length})</strong>
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    data-testid="builder-add-trigger"
                    onClick={addTrigger}
                  >
                    + Trigger
                  </button>
                </div>
                {(def.triggers || []).map((t, idx) => (
                  <div key={idx} className="act-row-box">
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder="Trigger name"
                        value={t.name || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            triggers: p.triggers.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <select
                        className="input"
                        value={t.triggerType || 'press_tap'}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            triggers: p.triggers.map((item, i) =>
                              i === idx ? { ...item, triggerType: e.target.value } : item
                            )
                          }))
                        }
                      >
                        <option value="press_tap">👆 Press / Tap</option>
                        <option value="move_drag">✋ Move / Drag</option>
                        <option value="proximity_enter">📍 Proximity Enter</option>
                        <option value="chat_command">💬 Chat Command</option>
                      </select>
                    </div>
                    <div className="act-row-foot">
                      <label className="gov-check-row">
                        <input
                          type="checkbox"
                          checked={Boolean(t.isHidden)}
                          onChange={(e) =>
                            updateDef((p) => ({
                              ...p,
                              triggers: p.triggers.map((item, i) =>
                                i === idx ? { ...item, isHidden: e.target.checked } : item
                              )
                            }))
                          }
                        />
                        <span>Hidden</span>
                      </label>
                      <select
                        className="input"
                        style={{ maxWidth: 120 }}
                        aria-label={`Trigger ${idx + 1} surface face`}
                        value={t.surfaceAttachment?.face || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            triggers: p.triggers.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    surfaceAttachment: e.target.value
                                      ? { face: e.target.value, shapeAnchor: 'land' }
                                      : undefined
                                  }
                                : item
                            )
                          }))
                        }
                      >
                        <option value="">Any face</option>
                        <option value="front">Front</option>
                        <option value="north">North</option>
                        <option value="east">East</option>
                        <option value="south">South</option>
                        <option value="west">West</option>
                        <option value="top">Top / Crown</option>
                        <option value="back">Back</option>
                      </select>
                      {t.triggerType === 'proximity_enter' && (
                        <>
                          <input
                            type="number"
                            className="input mono"
                            style={{ maxWidth: 82 }}
                            min={2}
                            max={15}
                            title="Proximity radius in meters (default 6m)"
                            placeholder="6m"
                            value={t.proximityRadiusM ?? 6}
                            onChange={(e) =>
                              updateDef((p) => ({
                                ...p,
                                triggers: p.triggers.map((item, i) =>
                                  i === idx ? { ...item, proximityRadiusM: Number(e.target.value) || 6 } : item
                                )
                              }))
                            }
                          />
                          <input
                            type="number"
                            className="input mono"
                            style={{ maxWidth: 82 }}
                            min={-50}
                            max={50}
                            step={0.5}
                            title="North offset in meters from Land center"
                            placeholder="N m"
                            value={t.offsetNorthM ?? 0}
                            onChange={(e) =>
                              updateDef((p) => ({
                                ...p,
                                triggers: p.triggers.map((item, i) =>
                                  i === idx ? { ...item, offsetNorthM: Number(e.target.value) || 0 } : item
                                )
                              }))
                            }
                          />
                          <input
                            type="number"
                            className="input mono"
                            style={{ maxWidth: 82 }}
                            min={-50}
                            max={50}
                            step={0.5}
                            title="East offset in meters from Land center"
                            placeholder="E m"
                            value={t.offsetEastM ?? 0}
                            onChange={(e) =>
                              updateDef((p) => ({
                                ...p,
                                triggers: p.triggers.map((item, i) =>
                                  i === idx ? { ...item, offsetEastM: Number(e.target.value) || 0 } : item
                                )
                              }))
                            }
                          />
                        </>
                      )}
                      {t.triggerType === 'chat_command' && (
                        <input
                          className="input mono"
                          placeholder="/command"
                          style={{ maxWidth: 160 }}
                          value={t.chatCommand || ''}
                          onChange={(e) =>
                            updateDef((p) => ({
                              ...p,
                              triggers: p.triggers.map((item, i) =>
                                i === idx ? { ...item, chatCommand: e.target.value } : item
                              )
                            }))
                          }
                        />
                      )}
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={() =>
                          updateDef((p) => ({
                            ...p,
                            triggers: p.triggers.filter((_, i) => i !== idx)
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Links, Transports & Physical Keys */}
              <div className="act-builder-card">
                <div className="prim-form-head">
                  <strong>
                    3. Surface Links ({(def.links || []).length}), Transports ({(def.transports || []).length}) &amp; Physical Keys ({(def.consensusKeys || []).length})
                  </strong>
                  <div className="prim-header-actions">
                    <button type="button" className="btn btn-xs btn-outline" onClick={addLink}>
                      + Link
                    </button>
                    <button type="button" className="btn btn-xs btn-outline" onClick={addTransport}>
                      + Transport
                    </button>
                    <button type="button" className="btn btn-xs btn-outline" onClick={addConsensusKey}>
                      + Physical Key
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      data-testid="builder-add-checkpoint-group-btn"
                      onClick={addCheckpointGroup}
                    >
                      + Checkpoints
                    </button>
                  </div>
                </div>
                {(def.links || []).map((l, idx) => (
                  <div key={`l-${idx}`} className="act-row-box">
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder="Link title"
                        value={l.title || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            links: p.links.map((item, i) =>
                              i === idx ? { ...item, title: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <select
                        className="input"
                        value={l.linkType || 'web'}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            links: p.links.map((item, i) =>
                              i === idx ? { ...item, linkType: e.target.value } : item
                            )
                          }))
                        }
                      >
                        <option value="web">🌐 Web</option>
                        <option value="media">🖼️ Media Preview</option>
                        <option value="old_medium">🎞️ Old Medium</option>
                        <option value="transport">🌀 Transport Link</option>
                        <option value="land">🗺️ Land</option>
                      </select>
                    </div>
                    <div className="act-row-foot">
                      <input
                        className="input"
                        placeholder={l.linkType === 'transport' || l.linkType === 'land' ? 'Target GLAND-...' : 'https://...'}
                        value={l.linkType === 'transport' || l.linkType === 'land' ? l.targetParcelId || '' : l.targetUrl || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            links: p.links.map((item, i) =>
                              i === idx
                                ? l.linkType === 'transport' || l.linkType === 'land'
                                  ? { ...item, targetParcelId: e.target.value }
                                  : { ...item, targetUrl: e.target.value }
                                : item
                            )
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={() =>
                          updateDef((p) => ({
                            ...p,
                            links: p.links.filter((_, i) => i !== idx)
                          }))
                        }
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}

                {(def.transports || []).map((tr, idx) => (
                  <div key={`t-${idx}`} className="act-row-box">
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder="Transport label"
                        value={tr.label || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            transports: p.transports.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <input
                        className="input mono"
                        placeholder="Target GLAND-..."
                        value={tr.targetParcelId || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            transports: p.transports.map((item, i) =>
                              i === idx ? { ...item, targetParcelId: e.target.value } : item
                            )
                          }))
                        }
                      />
                    </div>
                    <div className="act-row-foot">
                      <span className="prim-chip">Policy: {tr.featurePersistencePolicy || 'keep_all'}</span>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={() =>
                          updateDef((p) => ({
                            ...p,
                            transports: p.transports.filter((_, i) => i !== idx)
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}

                {(def.consensusKeys || []).map((ck, idx) => (
                  <div key={`ck-${idx}`} className="act-row-box">
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder="Physical object key name"
                        value={ck.name || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            consensusKeys: p.consensusKeys.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <select
                        className="input"
                        value={ck.outcomeType || 'faucet_reward'}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            consensusKeys: p.consensusKeys.map((item, i) =>
                              i === idx ? { ...item, outcomeType: e.target.value } : item
                            )
                          }))
                        }
                      >
                        <option value="faucet_reward">🪙 Per-User Faucet Reward</option>
                        <option value="transport_user">🚀 Teleport Users</option>
                        <option value="transport_both">🌀 Teleport User + Twin</option>
                        <option value="trigger">⚡ Fire Trigger</option>
                      </select>
                    </div>
                    <div className="act-row-foot">
                      <span className="prim-chip mono">📷 {ck.requiredCameras || 2}+ cameras · {ck.sessionWindowSec || 120}s</span>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={() =>
                          updateDef((p) => ({
                            ...p,
                            consensusKeys: p.consensusKeys.filter((_, i) => i !== idx)
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}

                {(def.checkpointGroups || []).map((cg, idx) => (
                  <div key={`cg-${idx}`} className="act-row-box" data-testid={`builder-checkpoint-group-${idx}`}>
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder="Checkpoint course name"
                        value={cg.name || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            checkpointGroups: (p.checkpointGroups || []).map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <select
                        className="input"
                        value={cg.completionMode || 'all_any_order'}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            checkpointGroups: (p.checkpointGroups || []).map((item, i) =>
                              i === idx ? { ...item, completionMode: e.target.value } : item
                            )
                          }))
                        }
                      >
                        <option value="all_any_order">Any Order</option>
                        <option value="all_ordered">Strict Order (1→N)</option>
                        <option value="k_of_n">K of N</option>
                      </select>
                      <select
                        className="input"
                        value={cg.onCompleteActionType || 'notify'}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            checkpointGroups: (p.checkpointGroups || []).map((item, i) =>
                              i === idx ? { ...item, onCompleteActionType: e.target.value } : item
                            )
                          }))
                        }
                      >
                        <option value="notify">📣 Notify</option>
                        <option value="fire_trigger">⚡ Fire Trigger</option>
                        <option value="reveal_hidden_link">🔗 Reveal Hidden Link</option>
                        <option value="reveal_hidden_trigger">🕵️ Reveal Hidden Trigger</option>
                        <option value="unlock_consensus_key">🔑 Arm Physical Key</option>
                        <option value="transport_viewport">🌀 Teleport Viewport</option>
                        <option value="unlock_checkpoint_group">⛓️ Unlock Next Course</option>
                        <option value="reward">🏆 Award Badge / Faucet</option>
                      </select>
                    </div>
                    <div className="act-row-foot">
                      <span className="prim-chip mono">
                        🚩 {(cg.checkpoints || []).length} zone(s)
                        {cg.resetWindowSec ? ` · ⏱️ ${cg.resetWindowSec}s` : ''} · unlimited via batch API
                      </span>
                      <div className="prim-header-actions">
                        <button
                          type="button"
                          className="btn btn-xs btn-outline"
                          onClick={() =>
                            updateDef((p) => ({
                              ...p,
                              checkpointGroups: (p.checkpointGroups || []).map((item, i) => {
                                if (i !== idx) return item;
                                const list = item.checkpoints || [];
                                return {
                                  ...item,
                                  checkpoints: [
                                    ...list,
                                    {
                                      sortOrder: list.length,
                                      label: `Checkpoint ${list.length + 1}`,
                                      shape: 'cylinder',
                                      dx: Number((((list.length % 5) - 2) * 1.6).toFixed(1)),
                                      dy: 0,
                                      dz: Number((Math.floor(list.length / 5) * 1.6).toFixed(1)),
                                      radiusM: 1.5,
                                      color: '#00f0ff'
                                    }
                                  ]
                                };
                              })
                            }))
                          }
                        >
                          + Zone
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          onClick={() =>
                            updateDef((p) => ({
                              ...p,
                              checkpointGroups: (p.checkpointGroups || []).filter((_, i) => i !== idx)
                            }))
                          }
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Player Steps */}
              <div className="act-builder-card">
                <div className="prim-form-head">
                  <strong>4. Player Steps ({(def.steps || []).length})</strong>
                  <button type="button" className="btn btn-xs btn-outline" onClick={addStep}>
                    + Step
                  </button>
                </div>
                {(def.steps || []).map((st, idx) => (
                  <div key={idx} className="act-row-box">
                    <div className="prim-form-grid">
                      <input
                        className="input"
                        placeholder={`Step ${idx + 1} title`}
                        value={st.title || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            steps: p.steps.map((item, i) =>
                              i === idx ? { ...item, title: e.target.value } : item
                            )
                          }))
                        }
                      />
                      <input
                        className="input"
                        placeholder="Short instruction"
                        value={st.instruction || ''}
                        onChange={(e) =>
                          updateDef((p) => ({
                            ...p,
                            steps: p.steps.map((item, i) =>
                              i === idx ? { ...item, instruction: e.target.value } : item
                            )
                          }))
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>

              {/* Hand & Physics Post-v1 Schema Hooks (User Decision A3) */}
              <div className="act-builder-card">
                <div className="prim-form-head">
                  <strong>5. Hand &amp; Physics Hooks (Post-v1 WebXR Blueprint)</strong>
                  <InfoTip title="Hand & Physics Schema Hooks">
                    Typed metadata saved inside the Activity JSON so future WebXR/AR spatial
                    Interfaces can execute hand grabs, tosses, and gravity bounce while v1 clients
                    use tap/drag triggers cleanly.
                  </InfoTip>
                </div>
                <div className="prim-form-grid">
                  <select
                    className="input"
                    aria-label="Hand interaction mode"
                    data-testid="builder-hand-mode-select"
                    value={def.handInteraction?.interactionMode || 'none'}
                    onChange={(e) =>
                      updateDef((p) => ({
                        ...p,
                        handInteraction: {
                          ...(p.handInteraction || {}),
                          interactionMode: e.target.value,
                          webxrTarget: 'post-v1'
                        }
                      }))
                    }
                  >
                    {HAND_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <label className="gov-check-row">
                    <input
                      type="checkbox"
                      checked={Boolean(def.physicsMeta?.gravityEnabled)}
                      onChange={(e) =>
                        updateDef((p) => ({
                          ...p,
                          physicsMeta: { ...(p.physicsMeta || {}), gravityEnabled: e.target.checked }
                        }))
                      }
                    />
                    <span>Enable Rigid-Body Gravity Metadata</span>
                  </label>
                </div>
              </div>
            </div>
          ) : (
            <div className="act-builder-card">
              <div className="prim-form-head">
                <strong>Declarative `spray-activity-v1` JSON</strong>
                <span className="prim-chip mono">MCP Agent Compatible</span>
              </div>
              <textarea
                className="input mono act-json-textarea"
                rows={16}
                data-testid="builder-json-textarea"
                value={jsonDraft}
                onChange={(e) => setJsonDraft(e.target.value)}
              />
            </div>
          )}

          <label className="gov-check-row">
            <input
              type="checkbox"
              checked={materializePrimitives}
              onChange={(e) => setMaterializePrimitives(e.target.checked)}
            />
            <span>Automatically attach defined Triggers, Links &amp; Physical Keys to the Land when approved</span>
          </label>

          {validation?.stats && (
            <div className="prim-meta-pills" data-testid="builder-validation-stats">
              <span className="prim-chip">⚡ {validation.stats.triggersCount} Triggers</span>
              <span className="prim-chip">🔗 {validation.stats.linksCount} Links</span>
              <span className="prim-chip">🌀 {validation.stats.transportsCount} Transports</span>
              <span className="prim-chip">🔑 {validation.stats.consensusKeysCount} Physical Keys</span>
              {validation.stats.hasPhysicsHooks && (
                <span className="prim-chip">🧪 Physics/Hand Hooks Active</span>
              )}
            </div>
          )}

          <div className="act-builder-footer">
            <button
              type="button"
              className="btn btn-outline"
              data-testid="builder-validate-btn"
              disabled={busy !== ''}
              onClick={handleValidate}
            >
              {busy === 'validate' ? (
                <SprayCanPendingLoader size={14} label="Validating…" testId="activity-validate-spray-loader" />
              ) : (
                '✓ Validate Schema'
              )}
            </button>
            <button
              type="submit"
              className={`btn btn-primary${busy === 'publish' ? ' is-spray-pending' : ''}`}
              data-testid="builder-publish-btn"
              disabled={busy !== '' || !user}
            >
              {busy === 'publish' ? (
                <SprayCanPendingLoader size={15} label="Publishing…" testId="activity-publish-spray-loader" />
              ) : !user ? (
                'Sign in to Publish'
              ) : (
                '🚀 Publish / Propose Activity'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
