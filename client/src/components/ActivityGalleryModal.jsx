import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import { DesktopWindowControls } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';
import { buildAgentDeployPrompt, getPlayDemoSpec } from '../../../shared/activityDemoSpecs.mjs';

const GALLERY_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'discovery', label: '🔍 Discovery' },
  { key: 'collection', label: '🧩 Collection' },
  { key: 'transport', label: '🌀 Transport' },
  { key: 'chat_unlock', label: '💬 Chat Key' },
  { key: 'collaborative_build', label: '🤝 Build' },
  { key: 'consensus_key', label: '🔑 Physical Key' },
  { key: 'physics_blueprint', label: '🧪 Hand/Physics' },
  { key: 'checkpoint_course', label: '🚩 Checkpoints' }
];

const DIFFICULTY_BADGE = {
  simple: { label: 'Simple', cls: 'is-simple' },
  medium: { label: 'Medium', cls: 'is-medium' },
  advanced: { label: 'Advanced', cls: 'is-advanced' }
};

/**
 * Playable Activity Gallery Modal (PRD Sec 4 + User Decision A1):
 * - Displays the 7 playable starter templates (Simple -> Advanced) + Live Activities published on Lands.
 * - Interactive Play view lets humans step through and complete an Activity cleanly.
 * - One-tap Remix in Visual Activity Builder or Launch directly onto a Land.
 */
export default function ActivityGalleryModal({
  open = false,
  parcelId = '',
  user = null,
  isMobile = false,
  onOpenBuilder = null,
  onFocusParcel = null,
  onClose = null
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [viewMode, setViewMode] = useState('templates'); // 'templates' | 'live'
  const [category, setCategory] = useState('all');
  const [templates, setTemplates] = useState([]);
  const [liveActivities, setLiveActivities] = useState([]);
  const [activePlayItem, setActivePlayItem] = useState(null);
  const [checkedSteps, setCheckedSteps] = useState({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState('');
  const [lastDeployed, setLastDeployed] = useState(null); // { activityId, title, parcelId }
  const [errorMsg, setErrorMsg] = useState('');

  const loadGallery = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [tplRes, liveRes] = await Promise.all([
        api.listActivityTemplates({ category: category === 'all' ? undefined : category }),
        api.listActivities({
          parcelId: parcelId || undefined,
          category: category === 'all' ? undefined : category,
          limit: 40
        })
      ]);
      setTemplates(Array.isArray(tplRes?.templates) ? tplRes.templates : []);
      setLiveActivities(Array.isArray(liveRes?.activities) ? liveRes.activities : []);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not load Activity Gallery.');
    } finally {
      setLoading(false);
    }
  }, [category, parcelId]);

  useEffect(() => {
    if (open) {
      setNotice('');
      setLastDeployed(null);
      setActivePlayItem(null);
      setCheckedSteps({});
      loadGallery();
    }
  }, [open, loadGallery]);

  if (!open) return null;

  const handleStartPlay = (item, isLive = false) => {
    triggerHaptic('tap');
    setActivePlayItem({ item, isLive });
    setCheckedSteps({});
    setNotice('');
    setLastDeployed(null);
  };

  const handleCompletePlay = async () => {
    if (!activePlayItem) return;
    triggerHaptic('success');
    if (activePlayItem.isLive && activePlayItem.item?.id) {
      setBusyId(`play:${activePlayItem.item.id}`);
      try {
        await api.recordActivityPlay(activePlayItem.item.id, { completed: true });
        await loadGallery();
      } catch {
        // non-fatal
      } finally {
        setBusyId('');
      }
    }
    const msg = `Completed "${activePlayItem.item?.title || 'Activity'}"!`;
    setLastDeployed(null);
    setNotice(msg);
    notifySettingsSaved(msg);
  };

  const handleQuickDeploy = async (tpl) => {
    if (!user) {
      setErrorMsg('Sign in with Google to deploy or propose an Activity on a Land.');
      return;
    }
    if (!parcelId || tpl?.options?.requiresTargetParcel || tpl?.options?.requiresCustomSecretCommand) {
      onOpenBuilder?.(tpl);
      return;
    }
    triggerHaptic('tap');
    setBusyId(`deploy:${tpl.templateId}`);
    setErrorMsg('');
    setNotice('');
    setLastDeployed(null);
    try {
      const res = await api.createActivity(parcelId, {
        definition: tpl,
        materializePrimitives: true
      });
      triggerHaptic('success');
      const isProposed = res.mode === 'proposed';
      const msg = isProposed
        ? `Proposed "${tpl.title}" into ${parcelId}'s Activity queue!`
        : `Deployed "${tpl.title}" live on ${parcelId}!`;
      if (!isProposed && res.activity?.id) {
        setLastDeployed({
          activityId: res.activity.id,
          title: tpl.title,
          parcelId
        });
      }
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadGallery();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not deploy template.');
    } finally {
      setBusyId('');
    }
  };

  const handleUndoDeploy = async () => {
    if (!lastDeployed?.activityId) return;
    const target = lastDeployed;
    triggerHaptic('tap');
    setBusyId(`undo:${target.activityId}`);
    setErrorMsg('');
    try {
      await api.deleteActivity(target.activityId);
      triggerHaptic('success');
      setLastDeployed(null);
      const msg = `Undid "${target.title}" on ${target.parcelId}.`;
      setNotice(msg);
      notifySettingsSaved(msg);
      await loadGallery();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not undo deployed Activity.');
    } finally {
      setBusyId('');
    }
  };

  const playDef = activePlayItem
    ? activePlayItem.isLive
      ? activePlayItem.item.definition || activePlayItem.item
      : activePlayItem.item
    : null;
  const playSteps = Array.isArray(playDef?.steps) ? playDef.steps : [];
  const completedCount = playSteps.filter((_, i) => checkedSteps[i]).length;

  return (
    <div
      className={`modal-backdrop gov-backdrop ${isMobile ? 'is-mobile' : ''}`}
      data-testid="activity-gallery-backdrop"
      {...backdropProps}
    >
      <div
        className={`modal-sheet gov-sheet act-gallery-sheet ${isMobile ? 'is-mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="SPRAY.LAND Activity Gallery"
        data-testid="activity-gallery-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gov-header">
          <div className="gov-header-title">
            {!isMobile && <DesktopWindowControls compact viewLabel="Activities & Games" />}
            <XeroIcon emoji="🎮" size={19} />
            <h2>Activities &amp; Games</h2>
            <InfoTip title="Activity / Game Layer" mode="popover" align="left">
              Activities compose SPRAY.LAND primitives (Triggers, Surface Links, Transport,
              Physical Consensus Keys, and Rewards) into fun experiences. Play any starter activity,
              deploy it to a Land, or remix it in the Visual Activity Builder. Built on an open
              declarative spec so alternate Interfaces and AI Agents speak the same schema.
            </InfoTip>
          </div>
          <div className="prim-header-actions">
            <a href="/play" className="btn btn-sm btn-outline" title="Open all 8 public zero-login demos">
              🌐 /play Hub
            </a>
            {onOpenBuilder && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="gallery-open-builder-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  onOpenBuilder(null);
                }}
              >
                + Build Activity
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm gov-close-btn is-red-close-btn"
              aria-label="Close Activity Gallery"
              data-testid="activity-gallery-close"
              onClick={() => {
                triggerHaptic('tap');
                onClose?.();
              }}
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>
        </div>

        {/* Switcher: Starter Gallery (7) vs Published Live Activities */}
        <div className="gov-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'templates'}
            className={`gov-tab-btn ${viewMode === 'templates' ? 'is-active' : ''}`}
            data-testid="gallery-tab-templates"
            onClick={() => {
              setActivePlayItem(null);
              setViewMode('templates');
            }}
          >
            <XeroIcon emoji="✨" size={14} />
            <span>Starter Gallery ({templates.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'live'}
            className={`gov-tab-btn ${viewMode === 'live' ? 'is-active' : ''}`}
            data-testid="gallery-tab-live"
            onClick={() => {
              setActivePlayItem(null);
              setViewMode('live');
            }}
          >
            <XeroIcon emoji="🌍" size={14} />
            <span>Live on Lands ({liveActivities.length})</span>
          </button>
        </div>

        <div className="gov-body">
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
              data-testid="activity-deploy-status-banner"
            >
              <span>✅ {notice}</span>
              {lastDeployed && (
                <button
                  type="button"
                  className={`btn btn-xs status-banner-undo-btn${busyId === `undo:${lastDeployed.activityId}` ? ' is-spray-pending' : ''}`}
                  data-testid="activity-deploy-undo-btn"
                  disabled={busyId === `undo:${lastDeployed.activityId}`}
                  onClick={handleUndoDeploy}
                >
                  {busyId === `undo:${lastDeployed.activityId}` ? (
                    <SprayCanPendingLoader size={13} label="Undoing…" />
                  ) : (
                    '↩ Undo'
                  )}
                </button>
              )}
            </div>
          )}

          {activePlayItem && playDef ? (
            /* Interactive Play View */
            <div className="act-play-view" data-testid="activity-play-view">
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() => setActivePlayItem(null)}
              >
                ← Back to Gallery
              </button>
              <div className="act-play-head">
                <h3>{playDef.title}</h3>
                <span className={`act-diff-badge ${DIFFICULTY_BADGE[playDef.difficulty]?.cls || ''}`}>
                  {DIFFICULTY_BADGE[playDef.difficulty]?.label || playDef.difficulty}
                </span>
              </div>
              {playDef.description && <p className="gov-prop-summary">{playDef.description}</p>}

              <div className="prim-meta-pills">
                <span className="prim-chip">⚡ {(playDef.triggers || []).length} Triggers</span>
                <span className="prim-chip">🔗 {(playDef.links || []).length} Links</span>
                <span className="prim-chip">🌀 {(playDef.transports || []).length} Transports</span>
                <span className="prim-chip">🔑 {(playDef.consensusKeys || []).length} Physical Keys</span>
                {playDef.handInteraction?.interactionMode &&
                  playDef.handInteraction.interactionMode !== 'none' && (
                    <span className="prim-chip">
                      🧪 Hand: {playDef.handInteraction.interactionMode} (post-v1 WebXR)
                    </span>
                  )}
              </div>

              <div className="act-steps-card">
                <div className="consensus-meter-head">
                  <strong>Interactive Play Checklist</strong>
                  <span className="mono">
                    {completedCount}/{playSteps.length} steps
                  </span>
                </div>
                {playSteps.map((st, idx) => (
                  <label key={idx} className="act-step-check">
                    <input
                      type="checkbox"
                      checked={Boolean(checkedSteps[idx])}
                      onChange={(e) =>
                        setCheckedSteps((prev) => ({ ...prev, [idx]: e.target.checked }))
                      }
                    />
                    <div>
                      <strong>{st.title}</strong>
                      {st.instruction && <div className="prim-item-meta">{st.instruction}</div>}
                    </div>
                  </label>
                ))}
              </div>

              {Array.isArray(playDef.checkpointGroups) && playDef.checkpointGroups.length > 0 && (
                <div className="status-banner status-banner-info" data-testid="activity-play-checkpoints-summary">
                  🚩 <strong>Spatial Checkpoint Gate{playDef.checkpointGroups.length === 1 ? '' : 's'}:</strong>{' '}
                  {playDef.checkpointGroups
                    .map(
                      (cg) =>
                        `${cg.name} (${(cg.checkpoints || []).length} zones · ${String(cg.completionMode || 'all_any_order').replace(/_/g, ' ')}${cg.resetWindowSec ? ` · ${cg.resetWindowSec}s` : ''} → ${String(cg.onCompleteActionType || 'notify').replace(/_/g, ' ')})`
                    )
                    .join(' · ')}
                </div>
              )}

              {playDef.physicsMeta?.notes && (
                <div className="status-banner status-banner-info">
                  🧪 <strong>Hand / Physics Blueprint Note:</strong> {playDef.physicsMeta.notes}
                </div>
              )}

              <div className="act-builder-footer">
                {onOpenBuilder && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => onOpenBuilder(playDef)}
                  >
                    🛠️ Remix in Builder
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="activity-complete-play-btn"
                  disabled={busyId !== ''}
                  onClick={handleCompletePlay}
                >
                  🏁 Complete Activity Run
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Category Filter Row */}
              <div className="gov-queue-pills" role="group" aria-label="Filter activities by category">
                {GALLERY_FILTERS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    className={`gov-queue-pill ${category === f.key ? 'is-active' : ''}`}
                    onClick={() => setCategory(f.key)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {loading ? (
                <div className="gov-empty-card">Loading Activities…</div>
              ) : viewMode === 'templates' ? (
                <div className="act-gallery-grid" data-testid="activity-templates-grid">
                  {templates.map((tpl) => {
                    const diff = DIFFICULTY_BADGE[tpl.difficulty] || DIFFICULTY_BADGE.simple;
                    return (
                      <article
                        key={tpl.templateId}
                        className="act-card"
                        data-testid={`activity-template-card-${tpl.templateId}`}
                      >
                        <div className="gov-prop-top">
                          <span className={`act-diff-badge ${diff.cls}`}>{diff.label}</span>
                          <span className="prim-chip">{tpl.category.replace(/_/g, ' ')}</span>
                          {Array.isArray(tpl.checkpointGroups) && tpl.checkpointGroups.length > 0 && (
                            <span className="prim-chip mono" data-testid={`activity-cp-badge-${tpl.templateId}`}>
                              🚩{' '}
                              {tpl.checkpointGroups.reduce(
                                (sum, g) => sum + (Array.isArray(g.checkpoints) ? g.checkpoints.length : 0),
                                0
                              )}{' '}
                              checkpoints
                            </span>
                          )}
                          {tpl.estimatedMinutes && (
                            <span className="prim-chip mono">~{tpl.estimatedMinutes}m</span>
                          )}
                        </div>
                        <h3 className="gov-prop-title">{tpl.title}</h3>
                        <p className="gov-prop-summary">{tpl.description}</p>
                        <div className="prim-meta-pills">
                          {(tpl.primitivesUsed || []).map((pu, idx) => (
                            <span key={idx} className="consensus-view-pill">
                              {pu}
                            </span>
                          ))}
                        </div>
                        <div className="act-card-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid={`activity-play-${tpl.templateId}`}
                            onClick={() => handleStartPlay(tpl, false)}
                          >
                            ▶ Play
                          </button>
                          <a
                            href={`/play/${tpl.templateId}`}
                            className="btn btn-sm btn-outline"
                            title="Open zero-login direct-slug interactive sandbox"
                          >
                            🎮 Demo
                          </a>
                          <button
                            type="button"
                            className="btn btn-sm btn-outline"
                            title="Copy ready-to-run MCP prompt for your AI agent"
                            onClick={() => {
                              const spec = getPlayDemoSpec(tpl.templateId);
                              if (!spec) return;
                              const prompt = buildAgentDeployPrompt({
                                spec,
                                parcelId: parcelId || 'GLAND-YOUR_PARCEL',
                                definition: tpl,
                                origin: typeof window !== 'undefined' ? window.location.origin : 'https://spray.land'
                              });
                              navigator.clipboard?.writeText(prompt).catch(() => {});
                              notifySettingsSaved?.(`Copied MCP Agent deploy prompt for ${tpl.title}`);
                            }}
                          >
                            🤖 Agent
                          </button>
                          {onOpenBuilder && (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline"
                              data-testid={`activity-remix-${tpl.templateId}`}
                              onClick={() => {
                                triggerHaptic('tap');
                                onOpenBuilder(tpl);
                              }}
                            >
                              🛠️ Remix
                            </button>
                          )}
                          <button
                            type="button"
                            className={`btn btn-sm btn-outline${busyId === `deploy:${tpl.templateId}` ? ' is-spray-pending' : ''}`}
                            disabled={busyId !== ''}
                            onClick={() => handleQuickDeploy(tpl)}
                          >
                            {busyId === `deploy:${tpl.templateId}` ? (
                              <SprayCanPendingLoader size={14} label="Launching…" />
                            ) : (
                              '🚀 Launch'
                            )}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : liveActivities.length === 0 ? (
                <div className="gov-empty-card">
                  <strong>No live Activities published yet{parcelId ? ` on ${parcelId}` : ''}</strong>
                  <p>
                    Launch any of the 7 Starter Gallery templates onto your Land or compose your own
                    in the Visual Activity Builder.
                  </p>
                </div>
              ) : (
                <div className="act-gallery-grid" data-testid="activity-live-grid">
                  {liveActivities.map((act) => {
                    const diff = DIFFICULTY_BADGE[act.difficulty] || DIFFICULTY_BADGE.simple;
                    return (
                      <article key={act.id} className="act-card" data-testid={`activity-live-card-${act.id}`}>
                        <div className="gov-prop-top">
                          <span className={`act-diff-badge ${diff.cls}`}>{diff.label}</span>
                          <span className="prim-chip mono">{act.parcelId}</span>
                          <span className="prim-chip mono">
                            ▶ {act.playCount} · ✓ {act.completionCount}
                          </span>
                        </div>
                        <h3 className="gov-prop-title">{act.title}</h3>
                        {act.description && <p className="gov-prop-summary">{act.description}</p>}
                        <div className="act-card-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => handleStartPlay(act, true)}
                          >
                            ▶ Play
                          </button>
                          {onFocusParcel && (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline"
                              onClick={() => {
                                onClose?.();
                                onFocusParcel(act.parcelId);
                              }}
                            >
                              🗺️ Visit Land
                            </button>
                          )}
                          {onOpenBuilder && (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline"
                              onClick={() => onOpenBuilder(act.definition)}
                            >
                              🛠️ Remix
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
