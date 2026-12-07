import React, { useEffect, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const PERSISTENCE_OPTIONS = [
  {
    value: 'keep_all',
    label: 'Keep all Triggers & Links (Default)',
    desc: 'Attached Triggers and Surface Links stay active on the destination Land unless its Landholder/DAO chooses to strip them.'
  },
  {
    value: 'keep_links_only',
    label: 'Keep Links only (Strip Triggers)',
    desc: 'Surface Links follow the 3D object; attached Triggers are disabled on arrival.'
  },
  {
    value: 'strip_all',
    label: 'Strip all Triggers & Links',
    desc: 'Move only the clean 3D object geometry; disable attached Triggers & Links.'
  }
];

/**
 * Transport Modal (PRD Sec 3.3 + User Decision A1):
 * - Entity Transport: Move a 3D Object to another Land with size/cavity fit check,
 *   multi-party consent, single-use replayNonce, and keep_all default feature persistence.
 * - Viewport Transport: Teleport camera/AR viewport to a target Land via simple Link or Land ID.
 */
export default function TransportModal({
  open = false,
  mode = 'entity', // 'entity' | 'viewport'
  sourceParcelId = '',
  sculpture = null,
  links = [],
  user = null,
  userLocation = null,
  onViewportTeleport = null,
  onTransportCreated = null,
  onClose = null
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [transportKind, setTransportKind] = useState(sculpture?.id ? mode : 'viewport');
  const [targetParcelId, setTargetParcelId] = useState('');
  const [selectedLinkId, setSelectedLinkId] = useState('');
  const [persistencePolicy, setPersistencePolicy] = useState('keep_all'); // User Decision A1
  const [autoFit, setAutoFit] = useState(true);
  const [reason, setReason] = useState('');
  const [knownLands, setKnownLands] = useState([]);
  const [recentTransports, setRecentTransports] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setTransportKind(sculpture?.id ? mode : 'viewport');
    setResult(null);
    setErrorMsg('');
    if (user) {
      api
        .listGovernedLands()
        .then((res) => {
          const list = Array.isArray(res?.lands) ? res.lands : [];
          setKnownLands(list.filter((l) => l.parcelId !== sourceParcelId));
        })
        .catch(() => {});
    }
    if (sourceParcelId || sculpture?.id) {
      api
        .listTransports({
          parcelId: sourceParcelId || undefined,
          sculptureId: sculpture?.id || undefined,
          limit: 10
        })
        .then((res) => setRecentTransports(Array.isArray(res?.transports) ? res.transports : []))
        .catch(() => {});
    }
  }, [open, mode, sourceParcelId, sculpture?.id, user]);

  if (!open) return null;

  const landLinks = (links || []).filter((l) => l.targetParcelId);

  const handleSelectLink = (id) => {
    setSelectedLinkId(id);
    const match = landLinks.find((l) => l.id === id);
    if (match?.targetParcelId) setTargetParcelId(match.targetParcelId);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    triggerHaptic('tap');
    setBusy(true);
    setErrorMsg('');
    setResult(null);

    try {
      if (transportKind === 'viewport') {
        const dest = await api.resolveViewportTransport({
          targetParcelId: targetParcelId.trim(),
          linkId: selectedLinkId || undefined,
          sourceParcelId: sourceParcelId || undefined
        });
        triggerHaptic('success');
        setResult({ kind: 'viewport', dest });
        notifySettingsSaved(`Teleporting viewport to ${dest.displayName || dest.targetParcelId}`);
        onViewportTeleport?.(dest);
      } else {
        const res = await api.proposeEntityTransport({
          sculptureId: sculpture?.id,
          targetParcelId: targetParcelId.trim(),
          linkId: selectedLinkId || undefined,
          featurePersistencePolicy: persistencePolicy,
          autoFit,
          reason: reason.trim(),
          ...(userLocation?.lat != null && userLocation?.lng != null
            ? { lat: userLocation.lat, lng: userLocation.lng }
            : {})
        });
        triggerHaptic('success');
        setResult({ kind: 'entity', ...res });
        const msg =
          res.mode === 'executed'
            ? `Moved "${sculpture?.title || sculpture?.id}" to ${targetParcelId.trim()}!`
            : `Transport proposal queued for Landholder/DAO approval!`;
        notifySettingsSaved(msg);
        onTransportCreated?.(res);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Transport failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop prim-modal-backdrop"
      data-testid="transport-modal-backdrop"
      {...backdropProps}
    >
      <div
        className="modal-sheet prim-modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Transport Viewport or 3D Object"
        data-testid="transport-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gov-header">
          <div className="gov-header-title">
            <XeroIcon emoji="🌀" size={18} />
            <h2>Transport</h2>
            <InfoTip title="Transport Primitive" mode="popover" align="left">
              Move your camera viewport or relocate a 3D Object to another Land using a simple Link
              or Land ID. Entity moves check destination size &amp; cavity bounds, require source +
              target Landholder/DAO consent, and protect execution with a single-use replay nonce.
            </InfoTip>
          </div>
          <button
            type="button"
            className="btn btn-sm gov-close-btn is-red-close-btn"
            aria-label="Close Transport"
            data-testid="transport-modal-close"
            onClick={() => {
              triggerHaptic('tap');
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={14} />
          </button>
        </div>

        <div className="gov-body">
          {sculpture?.id && (
            <div className="gov-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={transportKind === 'entity'}
                className={`gov-tab-btn ${transportKind === 'entity' ? 'is-active' : ''}`}
                data-testid="transport-tab-entity"
                onClick={() => setTransportKind('entity')}
              >
                <XeroIcon emoji="📦" size={14} />
                <span>Move Object</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={transportKind === 'viewport'}
                className={`gov-tab-btn ${transportKind === 'viewport' ? 'is-active' : ''}`}
                data-testid="transport-tab-viewport"
                onClick={() => setTransportKind('viewport')}
              >
                <XeroIcon emoji="🚀" size={14} />
                <span>Teleport View</span>
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="status-banner status-banner-error" role="alert">
              ⚠️ {errorMsg}
            </div>
          )}

          {result?.kind === 'entity' && (
            <div className="status-banner status-banner-ok" data-testid="transport-result-banner">
              ✅{' '}
              {result.mode === 'executed'
                ? `Transport executed (${result.execution?.resolvedPersistencePolicy?.replace(/_/g, ' ')}) · Nonce consumed.`
                : `Transport queued for multi-party approval (Source: ${result.transport?.sourceConsentStatus}, Target: ${result.transport?.targetConsentStatus}).`}
            </div>
          )}

          {result?.kind === 'viewport' && (
            <div className="status-banner status-banner-ok" data-testid="transport-viewport-banner">
              🚀 Viewport destination ready: <strong>{result.dest?.displayName}</strong> (
              <span className="mono">{result.dest?.targetParcelId}</span>)
            </div>
          )}

          <form className="gov-create-form" onSubmit={handleSubmit}>
            {transportKind === 'entity' && sculpture && (
              <div className="transport-source-card">
                <div>
                  <strong>{sculpture.title || sculpture.id}</strong>
                  <div className="prim-item-meta mono">From Land: {sourceParcelId}</div>
                </div>
                <span className="prim-chip">3D Object</span>
              </div>
            )}

            {landLinks.length > 0 && (
              <div className="gov-field">
                <label htmlFor="transport-link-select">Use Existing Surface Link (Optional)</label>
                <select
                  id="transport-link-select"
                  className="input"
                  value={selectedLinkId}
                  onChange={(e) => handleSelectLink(e.target.value)}
                >
                  <option value="">Direct Land ID (no Link required)</option>
                  {landLinks.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title} → {l.targetParcelId}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="gov-field">
              <label htmlFor="transport-target-parcel">Destination Land ID</label>
              <input
                id="transport-target-parcel"
                className="input mono"
                data-testid="transport-target-parcel-input"
                placeholder="GLAND-9Q9P1..."
                value={targetParcelId}
                onChange={(e) => setTargetParcelId(e.target.value)}
                required
              />
              {knownLands.length > 0 && (
                <div className="transport-quick-lands">
                  {knownLands.slice(0, 6).map((l) => (
                    <button
                      key={l.parcelId}
                      type="button"
                      className={`gov-queue-pill ${targetParcelId === l.parcelId ? 'is-active' : ''}`}
                      onClick={() => setTargetParcelId(l.parcelId)}
                    >
                      {l.displayName || l.parcelId}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {transportKind === 'entity' && (
              <>
                <div className="gov-field">
                  <div className="gov-field-head">
                    <label>Feature Persistence Policy</label>
                    <InfoTip title="Triggers & Links Persistence">
                      Triggers and Links stay attached by default when an Object moves. The
                      receiving Landholder or DAO can still override this choice when accepting the
                      inbound Transport proposal.
                    </InfoTip>
                  </div>
                  <div className="transport-policy-list">
                    {PERSISTENCE_OPTIONS.map((opt) => (
                      <label
                        key={opt.value}
                        className={`transport-policy-option ${persistencePolicy === opt.value ? 'is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="transport-persistence"
                          value={opt.value}
                          checked={persistencePolicy === opt.value}
                          onChange={() => setPersistencePolicy(opt.value)}
                        />
                        <div>
                          <strong>{opt.label}</strong>
                          <div className="prim-item-meta">{opt.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <label className="gov-check-row">
                  <input
                    type="checkbox"
                    checked={autoFit}
                    onChange={(e) => setAutoFit(e.target.checked)}
                  />
                  <span>Auto-find open cavity &amp; safe scale inside destination Land bounds</span>
                </label>

                <div className="gov-field">
                  <label htmlFor="transport-reason">Note for Receiving Landholder / DAO</label>
                  <input
                    id="transport-reason"
                    className="input"
                    maxLength={200}
                    placeholder="Optional note (e.g. Moving quest trophy to plaza)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              className={`btn btn-primary${busy ? ' is-spray-pending' : ''}`}
              data-testid="transport-submit-btn"
              disabled={busy || !targetParcelId.trim()}
            >
              {busy ? (
                <SprayCanPendingLoader size={16} label="Processing…" />
              ) : transportKind === 'viewport' ? (
                '🚀 Teleport Viewport'
              ) : (
                '🌀 Propose / Move Object'
              )}
            </button>
          </form>

          {recentTransports.length > 0 && (
            <div className="prim-group" style={{ marginTop: 14 }}>
              <div className="prim-group-label">Recent Transports</div>
              {recentTransports.slice(0, 4).map((tr) => (
                <div key={tr.id} className="prim-item-row">
                  <div className="prim-item-info">
                    <div className="prim-item-title">
                      <span className="mono">{tr.sourceParcelId} → {tr.targetParcelId}</span>
                      <span className="prim-chip">{tr.status}</span>
                    </div>
                    <div className="prim-item-meta">
                      Policy: {(tr.resolvedPersistencePolicy || tr.featurePersistencePolicy).replace(/_/g, ' ')} ·
                      Source: {tr.sourceConsentStatus} · Target: {tr.targetConsentStatus}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
