import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../utils/api.js';
import { getActivityTemplate } from '../../../../shared/activityTemplates.mjs';
import {
  buildAgentDeployPrompt,
  buildCliDeployCommand
} from '../../../../shared/activityDemoSpecs.mjs';

const FACES = ['north', 'south', 'east', 'west', 'top', 'front', 'back'];

function cloneTemplate(templateId, fallbackSpec) {
  const base = getActivityTemplate(templateId);
  if (base) return JSON.parse(JSON.stringify(base));
  return {
    schemaVersion: 'spray-activity-v1',
    templateId: fallbackSpec.templateId,
    title: fallbackSpec.title,
    description: fallbackSpec.tagline,
    category: fallbackSpec.category,
    difficulty: fallbackSpec.difficulty,
    triggers: [],
    links: [],
    transports: [],
    consensusKeys: [],
    options: { replayablePerVisit: false },
    rewards: [{ rewardType: 'badge', label: fallbackSpec.badgeLabel }],
    steps: []
  };
}

/**
 * Shared "Deploy to a Land" + "Copy MCP / Agent Deploy Prompt" modal drawer shown across all
 * `/play/<slug>` live demos. Lets humans or AI agents deploy to their own Land or submit a
 * proposal onto someone else's Land respecting its `public_edit_mode`.
 */
export default function PlayDeployDrawer({
  open = false,
  spec = null,
  user = null,
  onRequestSignIn = null,
  onClose = null
}) {
  const [modeTab, setModeTab] = useState('human'); // 'human' | 'agent'
  const [myLands, setMyLands] = useState([]);
  const [parcelId, setParcelId] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [replayable, setReplayable] = useState(false);
  const [proposeOnly, setProposeOnly] = useState(false);

  // Template-specific custom fields (01-05)
  const [offsetNorthM, setOffsetNorthM] = useState(3);
  const [offsetEastM, setOffsetEastM] = useState(0);
  const [radiusM, setRadiusM] = useState(6);
  const [hiddenUrl, setHiddenUrl] = useState('https://spray.land');

  const [stamps, setStamps] = useState([
    { name: 'Stamp #1 — North Wall', face: 'north' },
    { name: 'Stamp #2 — East Corner', face: 'east' },
    { name: 'Stamp #3 — Crown Beacon', face: 'top' }
  ]);
  const [sequentialStamps, setSequentialStamps] = useState(false);

  const [targetParcelId, setTargetParcelId] = useState('');

  const [secretCommand, setSecretCommand] = useState('');
  const [unlockHint, setUnlockHint] = useState('');
  const [fullResPolicy, setFullResPolicy] = useState('on_land_unlock');
  const [announceToast, setAnnounceToast] = useState(true);
  const [archiveUrl, setArchiveUrl] = useState('https://spray.land');

  const [jamTheme, setJamTheme] = useState('');
  const [jamEndsAt, setJamEndsAt] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [resultMsg, setResultMsg] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (!open || !spec) return;
    setCustomTitle(spec.title);
    setReplayable(false);
    setProposeOnly(false);
    setOffsetNorthM(3);
    setOffsetEastM(0);
    setRadiusM(6);
    setHiddenUrl('https://spray.land');
    setStamps([
      { name: 'Stamp #1 — North Wall', face: 'north' },
      { name: 'Stamp #2 — East Corner', face: 'east' },
      { name: 'Stamp #3 — Crown Beacon', face: 'top' }
    ]);
    setSequentialStamps(false);
    setTargetParcelId('');
    setSecretCommand('');
    setUnlockHint('');
    setFullResPolicy('on_land_unlock');
    setAnnounceToast(true);
    setArchiveUrl('https://spray.land');
    setJamTheme('');
    setJamEndsAt('');
    setErrorMsg('');
    setResultMsg('');
  }, [open, spec]);

  useEffect(() => {
    if (!open || !user) return;
    let cancelled = false;
    api
      .getMyLands?.()
      ?.then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.lands) ? res.lands : Array.isArray(res) ? res : [];
        setMyLands(list);
        if (list.length > 0 && !parcelId) {
          setParcelId(String(list[0].parcelId || list[0].parcel_id || '').toUpperCase());
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, user, parcelId]);

  const builtDefinition = useMemo(() => {
    if (!spec) return null;
    const def = cloneTemplate(spec.templateId, spec);
    def.title = String(customTitle || spec.title).trim().slice(0, 90);
    def.options = { ...(def.options || {}), replayablePerVisit: Boolean(replayable) };

    if (spec.templateId === 'hidden-signal-hunt') {
      const prox = (def.triggers || []).find((t) => t.triggerType === 'proximity_enter');
      if (prox) {
        prox.proximityRadiusM = Math.max(2, Math.min(15, Number(radiusM) || 6));
        prox.offsetNorthM = Math.max(-50, Math.min(50, Number(offsetNorthM) || 0));
        prox.offsetEastM = Math.max(-50, Math.min(50, Number(offsetEastM) || 0));
      }
      if (def.links?.[0]) {
        def.links[0].targetUrl = String(hiddenUrl || 'https://spray.land').trim();
        def.links[0].unlockTriggerIndex = 1;
      }
    } else if (spec.templateId === 'block-collector') {
      def.options.requireSequentialStamps = Boolean(sequentialStamps);
      def.options.clampCrownAboveMeters = 10;
      def.triggers = stamps
        .filter((s) => String(s.name || '').trim().length >= 2)
        .map((s) => ({
          name: String(s.name).trim().slice(0, 80),
          description: `Tap the ${s.face} face stamp on-land.`,
          triggerType: 'press_tap',
          targetType: 'land',
          surfaceAttachment: { face: s.face || 'north', shapeAnchor: 'land' },
          actionType: 'notify',
          actionPayload: { message: `${String(s.name).trim()} collected!` }
        }));
    } else if (spec.templateId === 'cross-land-portal-hop') {
      const cleanDest = String(targetParcelId || '').trim().toUpperCase();
      if (def.links?.[0]) def.links[0].targetParcelId = cleanDest;
      if (def.transports?.[0]) def.transports[0].targetParcelId = cleanDest;
    } else if (spec.templateId === 'secret-phrase-vault') {
      const rawCmd = String(secretCommand || '').trim().toLowerCase();
      const normCmd = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`) : '';
      const cleanHint = String(unlockHint || '').trim();
      const cmdTrig = (def.triggers || []).find((t) => t.triggerType === 'chat_command');
      if (cmdTrig) {
        cmdTrig.chatCommand = normCmd;
        cmdTrig.unlockHint = cleanHint || 'Whisper the secret phrase in Land Chat.';
        cmdTrig.actionPayload = {
          ...(cmdTrig.actionPayload || {}),
          announceUnlockToast: Boolean(announceToast)
        };
      }
      if (def.triggers?.[0] && cleanHint) {
        def.triggers[0].actionPayload = { message: `Clue: ${cleanHint}` };
      }
      if (def.links?.[0]) {
        def.links[0].fullResPolicy = fullResPolicy;
        def.links[0].targetUrl = String(archiveUrl || 'https://spray.land').trim();
        def.links[0].unlockTriggerIndex = 1;
      }
      def.options.announceUnlockToast = Boolean(announceToast);
    } else if (spec.templateId === 'neighborhood-build-jam') {
      const cleanTheme = String(jamTheme || '').trim();
      def.options.jamTheme = cleanTheme;
      def.options.endsAt = jamEndsAt ? new Date(jamEndsAt).toISOString() : '';
      def.options.maxPendingPerActor = 3;
      if (cleanTheme && def.triggers?.[0]) {
        def.triggers[0].actionPayload = {
          message: `Build Jam theme: ${cleanTheme} — propose your remix!`
        };
      }
    }
    return def;
  }, [
    spec,
    customTitle,
    replayable,
    radiusM,
    offsetNorthM,
    offsetEastM,
    hiddenUrl,
    stamps,
    sequentialStamps,
    targetParcelId,
    secretCommand,
    unlockHint,
    fullResPolicy,
    announceToast,
    archiveUrl,
    jamTheme,
    jamEndsAt
  ]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://spray.land';
  const agentPrompt = useMemo(
    () =>
      spec
        ? buildAgentDeployPrompt({
            spec,
            parcelId: parcelId || 'GLAND-YOUR_PARCEL',
            definition: builtDefinition,
            origin
          })
        : '',
    [spec, parcelId, builtDefinition, origin]
  );

  const cliCmd = useMemo(() => {
    if (!spec) return '';
    let cmd = buildCliDeployCommand({ spec, parcelId: parcelId || 'GLAND-YOUR_PARCEL' });
    if (spec.templateId === 'cross-land-portal-hop' && targetParcelId.trim()) {
      cmd += ` --target-parcel ${targetParcelId.trim().toUpperCase()}`;
    }
    if (spec.templateId === 'secret-phrase-vault' && secretCommand.trim()) {
      cmd += ` --secret ${secretCommand.trim()}`;
    }
    if (spec.templateId === 'neighborhood-build-jam' && jamTheme.trim()) {
      cmd += ` --theme "${jamTheme.trim().replace(/"/g, '')}"`;
    }
    if (proposeOnly) cmd += ' --propose-only';
    return cmd;
  }, [spec, parcelId, targetParcelId, secretCommand, jamTheme, proposeOnly]);

  if (!open || !spec) return null;

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      setErrorMsg('Could not copy automatically — select and copy the snippet below.');
    }
  };

  const handleDeploy = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setResultMsg('');
    if (!user) {
      onRequestSignIn?.();
      return;
    }
    const cleanParcel = String(parcelId || '').trim().toUpperCase();
    if (!cleanParcel) {
      setErrorMsg('Enter your Land ID or any permitted destination Land (e.g. GLAND-…).');
      return;
    }
    if (spec.requiresCheckpointsEngine && spec.templateId === 'land-circuit-run') {
      setErrorMsg('Land Circuit Run deploys once the Spatial Checkpoints engine (PR B / PR #299) is merged.');
      return;
    }
    if (spec.templateId === 'cross-land-portal-hop' && !targetParcelId.trim()) {
      setErrorMsg('Choose a destination Land ID to link this portal.');
      return;
    }
    if (spec.templateId === 'secret-phrase-vault') {
      const c = String(secretCommand || '').trim().toLowerCase();
      const norm = c ? (c.startsWith('/') ? c : `/${c}`) : '';
      if (!norm || norm === '/aurora') {
        setErrorMsg('Set a unique custom secret /command (do not reuse the public /aurora demo phrase).');
        return;
      }
    }
    setBusy(true);
    try {
      const out = await api.createActivity(cleanParcel, {
        definition: builtDefinition,
        materializePrimitives: true,
        proposeOnly
      });
      if (out?.mode === 'proposed') {
        setResultMsg(
          `Submitted as proposal ${out.proposal?.id || ''} on ${cleanParcel}. It goes live once the Landholder or DAO approves it.`
        );
      } else {
        const portalNote =
          out?.returnPortalStatus === 'pending_target_approval'
            ? ` Outgoing portal A → B is live now; return leg B → A is queued for approval (${out.returnProposalId}).`
            : out?.returnPortalStatus === 'one_way_only_target_restricted'
              ? ' Outgoing portal A → B is live now (target Land is restricted, so return leg stays closed).'
              : '';
        setResultMsg(`Published "${out?.activity?.title || spec.title}" directly to ${cleanParcel}!${portalNote}`);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Could not deploy activity to that Land.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="play-modal-backdrop" role="dialog" aria-modal="true" aria-label={`Deploy ${spec.title}`} onClick={onClose}>
      <div className="play-modal" onClick={(e) => e.stopPropagation()} data-testid="play-deploy-drawer">
        <div className="play-modal-head">
          <div>
            <div className="play-kicker">DEPLOY OR PROPOSE · HUMAN &amp; AI AGENT PARITY</div>
            <h3>
              {spec.emoji} {spec.title}
            </h3>
          </div>
          <button type="button" className="play-btn ghost sm" onClick={onClose} aria-label="Close deploy drawer">
            ✕
          </button>
        </div>

        <div className="play-deploy-bar">
          <div className="play-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={modeTab === 'human'}
              className={modeTab === 'human' ? 'is-on' : ''}
              onClick={() => setModeTab('human')}
            >
              👤 Human UI
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modeTab === 'agent'}
              className={modeTab === 'agent' ? 'is-on' : ''}
              onClick={() => setModeTab('agent')}
            >
              🤖 AI Agent / MCP / CLI
            </button>
          </div>
          <button
            type="button"
            className="play-btn accent sm"
            data-testid="copy-agent-deploy-prompt-btn"
            onClick={() => copyText('prompt', agentPrompt)}
          >
            {copiedKey === 'prompt' ? '✓ Copied Agent Prompt' : '🤖 Copy MCP / Agent Deploy Prompt'}
          </button>
        </div>

        <p className="play-note">
          Works on <strong>your own Land</strong> or <strong>someone else&apos;s Land as permitted</strong>: follows each
          Land&apos;s <code>public_edit_mode</code> (<code>proposal_required</code> default queues for Landholder/DAO
          approval, <code>open_direct</code> publishes live, <code>restricted</code> blocks external edits).
        </p>

        {modeTab === 'human' ? (
          <form className="play-form" onSubmit={handleDeploy}>
            <div className="play-field-grid">
              <label className="play-field">
                <span>Target Land ID</span>
                <input
                  type="text"
                  value={parcelId}
                  onChange={(e) => setParcelId(e.target.value)}
                  placeholder="GLAND-9Q8YYWE3"
                  list="play-my-lands-list"
                  required
                />
                <datalist id="play-my-lands-list">
                  {myLands.map((l) => {
                    const pid = String(l.parcelId || l.parcel_id || '');
                    return (
                      <option key={pid} value={pid}>
                        {l.customName || l.displayName || pid}
                      </option>
                    );
                  })}
                </datalist>
              </label>

              <label className="play-field">
                <span>Activity Title</span>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  maxLength={90}
                  required
                />
              </label>
            </div>

            {spec.templateId === 'hidden-signal-hunt' && (
              <div className="play-subcard">
                <div className="play-subcard-title">Proximity Pin &amp; Hidden Link</div>
                <div className="play-field-grid three">
                  <label className="play-field">
                    <span>North Offset (m)</span>
                    <input type="number" min={-50} max={50} step={0.5} value={offsetNorthM} onChange={(e) => setOffsetNorthM(Number(e.target.value))} />
                  </label>
                  <label className="play-field">
                    <span>East Offset (m)</span>
                    <input type="number" min={-50} max={50} step={0.5} value={offsetEastM} onChange={(e) => setOffsetEastM(Number(e.target.value))} />
                  </label>
                  <label className="play-field">
                    <span>Radius (2–15m)</span>
                    <input type="number" min={2} max={15} step={1} value={radiusM} onChange={(e) => setRadiusM(Number(e.target.value))} />
                  </label>
                </div>
                <label className="play-field">
                  <span>Revealed HTTPS URL (scrubbed server-side until unlocked)</span>
                  <input type="url" value={hiddenUrl} onChange={(e) => setHiddenUrl(e.target.value)} placeholder="https://..." required />
                </label>
              </div>
            )}

            {spec.templateId === 'block-collector' && (
              <div className="play-subcard">
                <div className="play-subcard-row">
                  <span className="play-subcard-title">Face-Anchored Stamps ({stamps.length})</span>
                  <button
                    type="button"
                    className="play-btn ghost xs"
                    onClick={() =>
                      setStamps((prev) => [
                        ...prev,
                        { name: `Stamp #${prev.length + 1}`, face: FACES[prev.length % FACES.length] }
                      ])
                    }
                  >
                    + Add Stamp
                  </button>
                </div>
                {stamps.map((st, idx) => (
                  <div key={idx} className="play-stamp-edit-row">
                    <input
                      type="text"
                      value={st.name}
                      onChange={(e) =>
                        setStamps((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      aria-label={`Stamp ${idx + 1} label`}
                    />
                    <select
                      value={st.face}
                      onChange={(e) =>
                        setStamps((prev) => prev.map((x, i) => (i === idx ? { ...x, face: e.target.value } : x)))
                      }
                      aria-label={`Stamp ${idx + 1} face`}
                    >
                      {FACES.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                    {stamps.length > 1 && (
                      <button
                        type="button"
                        className="play-btn ghost xs"
                        onClick={() => setStamps((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label={`Remove stamp ${idx + 1}`}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
                <label className="play-check">
                  <input type="checkbox" checked={sequentialStamps} onChange={(e) => setSequentialStamps(e.target.checked)} />
                  <span>Require sequential stamp order (1 → 2 → 3…)</span>
                </label>
              </div>
            )}

            {spec.templateId === 'cross-land-portal-hop' && (
              <div className="play-subcard">
                <div className="play-subcard-title">Consensual Destination Portal</div>
                <label className="play-field">
                  <span>Destination Land ID (required — no placeholder)</span>
                  <input
                    type="text"
                    value={targetParcelId}
                    onChange={(e) => setTargetParcelId(e.target.value)}
                    placeholder="Enter another valid GLAND-… ID"
                    required
                  />
                </label>
                <div className="play-hint">
                  One-way <strong>A → B</strong> goes live immediately; the return portal <strong>B → A</strong> opens only
                  after Land B approves (unless you control Land B or it is <code>open_direct</code>).
                </div>
              </div>
            )}

            {spec.templateId === 'secret-phrase-vault' && (
              <div className="play-subcard">
                <div className="play-subcard-title">Unique Secret Slash Command</div>
                <div className="play-field-grid">
                  <label className="play-field">
                    <span>Custom /command (cannot reuse /aurora)</span>
                    <input
                      type="text"
                      value={secretCommand}
                      onChange={(e) => setSecretCommand(e.target.value)}
                      placeholder="/starlight"
                      required
                    />
                  </label>
                  <label className="play-field">
                    <span>Full-Res Policy</span>
                    <select value={fullResPolicy} onChange={(e) => setFullResPolicy(e.target.value)}>
                      <option value="on_land_unlock">on_land_unlock (default)</option>
                      <option value="creator_url">creator_url</option>
                      <option value="linked_app">linked_app</option>
                    </select>
                  </label>
                </div>
                <label className="play-field">
                  <span>Spoiler-free Riddle Hint</span>
                  <input
                    type="text"
                    value={unlockHint}
                    onChange={(e) => setUnlockHint(e.target.value)}
                    placeholder="What shines behind the old mural after midnight?"
                    maxLength={140}
                  />
                </label>
                <label className="play-field">
                  <span>Archive / Link HTTPS URL</span>
                  <input type="url" value={archiveUrl} onChange={(e) => setArchiveUrl(e.target.value)} required />
                </label>
                <label className="play-check">
                  <input type="checkbox" checked={announceToast} onChange={(e) => setAnnounceToast(e.target.checked)} />
                  <span>Post anonymized public toast (&quot;@user unsealed a vault!&quot;) without revealing the phrase</span>
                </label>
              </div>
            )}

            {spec.templateId === 'neighborhood-build-jam' && (
              <div className="play-subcard">
                <div className="play-subcard-title">Build Jam Theme &amp; Window</div>
                <div className="play-field-grid">
                  <label className="play-field">
                    <span>Custom Jam Theme</span>
                    <input
                      type="text"
                      value={jamTheme}
                      onChange={(e) => setJamTheme(e.target.value)}
                      placeholder="Neon Alley Benches"
                      maxLength={120}
                    />
                  </label>
                  <label className="play-field">
                    <span>Optional Submission End Date</span>
                    <input type="datetime-local" value={jamEndsAt} onChange={(e) => setJamEndsAt(e.target.value)} />
                  </label>
                </div>
                <div className="play-hint">
                  Capped at <strong>3 pending entries per user or agent</strong>. Non-DAO Lands automatically display the{' '}
                  <strong>Featured Builder</strong> Profile badge instead of 0.01 ETH.
                </div>
              </div>
            )}

            <div className="play-check-row">
              <label className="play-check">
                <input type="checkbox" checked={replayable} onChange={(e) => setReplayable(e.target.checked)} />
                <span>Replayable per visit</span>
              </label>
              <label className="play-check">
                <input type="checkbox" checked={proposeOnly} onChange={(e) => setProposeOnly(e.target.checked)} />
                <span>Submit as Governance proposal</span>
              </label>
            </div>

            {errorMsg && <div className="play-banner err">{errorMsg}</div>}
            {resultMsg && <div className="play-banner ok">{resultMsg}</div>}

            <div className="play-modal-foot">
              <button type="button" className="play-btn ghost" onClick={onClose}>
                Close
              </button>
              <button type="submit" className="play-btn primary" disabled={busy}>
                {!user ? 'Sign in to Deploy →' : busy ? 'Deploying…' : proposeOnly ? 'Submit Proposal' : '🚀 Deploy / Propose'}
              </button>
            </div>
          </form>
        ) : (
          <div className="play-agent-panel">
            <div className="play-code-head">
              <strong>CLI Command</strong>
              <button type="button" className="play-btn ghost xs" onClick={() => copyText('cli', cliCmd)}>
                {copiedKey === 'cli' ? '✓ Copied' : 'Copy'}
              </button>
            </div>
            <pre className="play-code">{cliCmd}</pre>

            <div className="play-code-head">
              <strong>MCP / Agent Prompt</strong>
              <button type="button" className="play-btn ghost xs" onClick={() => copyText('prompt2', agentPrompt)}>
                {copiedKey === 'prompt2' ? '✓ Copied' : 'Copy'}
              </button>
            </div>
            <pre className="play-code tall">{agentPrompt}</pre>

            <div className="play-hint">
              MCP tools: {spec.mcpTools.map((t) => <code key={t} style={{ marginRight: 6 }}>{t}</code>)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
