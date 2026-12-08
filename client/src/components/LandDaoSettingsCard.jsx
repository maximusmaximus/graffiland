import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import InfoTip from './InfoTip.jsx';
import DaoConversionWizardModal from './DaoConversionWizardModal.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const DAO_PRESET_INFO = [
  { key: '3-of-5', label: '3-of-5', required: 5, threshold: 3 },
  { key: '5-of-9', label: '5-of-9', required: 9, threshold: 5 },
  { key: '6-of-11', label: '6-of-11', required: 11, threshold: 6 }
];

/**
 * Advanced Land Settings panel for Public Editing permissions & Land DAO activation (PRD Sec 3.5 & 3.6).
 * - Public Editing defaults to 'proposal_required' (landholder/DAO must explicitly restrict).
 * - Land DAO activates with first N distinct Land Chat members (3-of-5, 5-of-9, 6-of-11).
 * - Full delegation: original Landholder becomes an ordinary DAO member with 1 vote.
 * - Separate presence toggles for Chat, Proposals, Major Decisions + optional camera PoL.
 */
export default function LandDaoSettingsCard({
  parcelId = '',
  initialSettings = null,
  onSettingsUpdated = null,
  onOpenGovernance = null
}) {
  const [daoState, setDaoState] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Public Editing permissions
  const [publicEditMode, setPublicEditMode] = useState(
    initialSettings?.publicEditMode || 'proposal_required'
  );
  const [allowPublicTriggers, setAllowPublicTriggers] = useState(
    initialSettings?.allowPublicTriggers !== false
  );
  const [allowPublicLinks, setAllowPublicLinks] = useState(
    initialSettings?.allowPublicLinks !== false
  );

  // DAO activation wizard (progressive disclosure)
  const [showDaoWizard, setShowDaoWizard] = useState(false);
  const [preset, setPreset] = useState('3-of-5');
  const [reqPresenceChat, setReqPresenceChat] = useState(false);
  const [reqPresenceProposals, setReqPresenceProposals] = useState(false);
  const [reqPresenceMajor, setReqPresenceMajor] = useState(false);
  const [reqPolMajor, setReqPolMajor] = useState(false);
  const [confirmDelegation, setConfirmDelegation] = useState(false);
  const [conversionModalOpen, setConversionModalOpen] = useState(false);

  const loadDao = useCallback(async () => {
    if (!parcelId) return;
    setLoading(true);
    try {
      const res = await api.getLandDao(parcelId);
      setDaoState(res);
      if (res?.landSettings) {
        setPublicEditMode(res.landSettings.publicEditMode || 'proposal_required');
        setAllowPublicTriggers(res.landSettings.allowPublicTriggers !== false);
        setAllowPublicLinks(res.landSettings.allowPublicLinks !== false);
      }
    } catch {
      // Non-fatal fallback
    } finally {
      setLoading(false);
    }
  }, [parcelId]);

  useEffect(() => {
    if (parcelId) loadDao();
  }, [parcelId, loadDao]);

  const handleSavePublicEditSettings = async () => {
    if (!parcelId || busy) return;
    triggerHaptic('tap');
    setBusy('save_perms');
    setErrorMsg('');
    setNotice('');
    try {
      await api.updateLandSettings(parcelId, {
        publicEditMode,
        allowPublicTriggers,
        allowPublicLinks
      });
      triggerHaptic('success');
      setNotice('Updated public editing & primitive permissions.');
      notifySettingsSaved('Permissions saved');
      onSettingsUpdated?.();
      await loadDao();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update Land permissions.');
    } finally {
      setBusy('');
    }
  };

  const handleActivateDao = () => {
    if (!parcelId || busy) return;
    if (!confirmDelegation) {
      setErrorMsg('Please confirm full delegation before activating the Land DAO.');
      return;
    }
    triggerHaptic('tap');
    setErrorMsg('');
    setNotice('');
    setConversionModalOpen(true);
  };

  if (!parcelId) return null;

  const isDaoActive = Boolean(daoState?.active && daoState?.dao);
  const selectedPresetMeta = DAO_PRESET_INFO.find((p) => p.key === preset) || DAO_PRESET_INFO[0];
  const eligibleCount = Number(daoState?.eligibleChatMemberCount || 0);
  const chatMembersShort = Math.max(0, selectedPresetMeta.required - eligibleCount);

  return (
    <section
      className="card land-mgmt-section dao-settings-card"
      data-testid="land-dao-settings-card"
      aria-label="Land DAO Governance and Public Permissions"
    >
      <div className="land-mgmt-section-head">
        <div className="land-mgmt-heading">
          <XeroIcon emoji="🏛️" size={15} />
          <strong>Governance, Permissions &amp; Land DAO</strong>
          <InfoTip title="Land DAO & Public Editing">
            Public editing starts <strong>open to proposals</strong> by default until you restrict
            it. Activating a <strong>Land DAO</strong> turns the first N distinct Land Chat members
            into equal governors (3-of-5, 5-of-9, or 6-of-11) with full delegation — the original
            Landholder becomes an ordinary member and all settings &amp; Robinhood Chain treasury
            spends pass through quorum proposals.
          </InfoTip>
        </div>
        {isDaoActive && (
          <span className="gov-mode-pill is-dao" data-testid="land-dao-active-badge">
            🏛️ {daoState.dao.preset} DAO Active
          </span>
        )}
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

      {isDaoActive ? (
        <div className="dao-active-summary" data-testid="land-dao-active-summary">
          <p className="dao-delegation-note">
            <strong>Full Delegation Active:</strong> Direct settings edits are locked. All Land
            settings, Triggers, Links, and Treasury spends are governed by{' '}
            <strong>{daoState.dao.quorumThreshold}-of-{daoState.dao.memberCap}</strong> quorum.
          </p>

          <div className="dao-stats-strip">
            <div className="dao-stat-box">
              <span className="dao-stat-label">Quorum</span>
              <strong>{daoState.dao.preset}</strong>
            </div>
            <div className="dao-stat-box">
              <span className="dao-stat-label">Members</span>
              <strong>{daoState.dao.members?.length || 0}</strong>
            </div>
            <div className="dao-stat-box">
              <span className="dao-stat-label">Treasury</span>
              <strong>
                {daoState.treasury?.balances?.[0]
                  ? `${daoState.treasury.balances[0].balanceDisplay} ${daoState.treasury.balances[0].tokenSymbol}`
                  : '0 ETH'}
              </strong>
            </div>
          </div>

          <div className="dao-presence-tags">
            <span className={`prim-chip ${daoState.dao.requirePresenceChat ? 'is-on' : ''}`}>
              Chat GPS: {daoState.dao.requirePresenceChat ? 'Required' : 'Anywhere'}
            </span>
            <span className={`prim-chip ${daoState.dao.requirePresenceProposals ? 'is-on' : ''}`}>
              Proposals GPS: {daoState.dao.requirePresenceProposals ? 'Required' : 'Anywhere'}
            </span>
            <span className={`prim-chip ${daoState.dao.requirePresenceMajorDecisions ? 'is-on' : ''}`}>
              Major Decisions:{' '}
              {daoState.dao.requirePolMajorDecisions
                ? 'GPS + Camera PoL'
                : daoState.dao.requirePresenceMajorDecisions
                  ? 'On-Land GPS'
                  : 'Anywhere'}
            </span>
          </div>

          {onOpenGovernance && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="land-dao-open-gov-btn"
              onClick={() => {
                triggerHaptic('tap');
                onOpenGovernance(parcelId, 'manage');
              }}
            >
              🏛️ Open Governance &amp; Proposals
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Pre-DAO Public Editing Controls */}
          <div className="dao-perms-box">
            <label className="gov-field">
              <span>Public Editing Access (open to proposals by default)</span>
              <select
                className="input"
                data-testid="land-public-edit-select"
                value={publicEditMode}
                onChange={(e) => setPublicEditMode(e.target.value)}
              >
                <option value="proposal_required">Open to Proposals (default)</option>
                <option value="open_direct">Open Direct (no approval needed)</option>
                <option value="restricted">Restricted (Landholder only)</option>
              </select>
            </label>
            <div className="gov-toggle-stack">
              <label className="gov-check-row">
                <input
                  type="checkbox"
                  checked={allowPublicTriggers}
                  onChange={(e) => setAllowPublicTriggers(e.target.checked)}
                />
                <span>Allow visitors &amp; agents to propose Triggers</span>
              </label>
              <label className="gov-check-row">
                <input
                  type="checkbox"
                  checked={allowPublicLinks}
                  onChange={(e) => setAllowPublicLinks(e.target.checked)}
                />
                <span>Allow visitors &amp; agents to propose Surface Links</span>
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="land-save-public-perms-btn"
                disabled={busy !== ''}
                onClick={handleSavePublicEditSettings}
              >
                {busy === 'save_perms' ? (
                  <SprayCanPendingLoader size={14} label="Saving…" testId="land-dao-perms-spray-loader" />
                ) : (
                  'Save Permissions'
                )}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                data-testid="land-dao-toggle-wizard-btn"
                onClick={() => {
                  triggerHaptic('tap');
                  setShowDaoWizard((v) => !v);
                }}
              >
                🏛️ {showDaoWizard ? 'Hide DAO Setup' : 'Activate Land DAO'}
              </button>
              <a
                className="btn btn-sm btn-ghost"
                data-testid="land-dao-guide-link"
                href={`/dao?land=${encodeURIComponent(parcelId)}`}
              >
                ℹ️ DAO Guide
              </a>
            </div>
          </div>

          {/* Progressive Disclosure: Land DAO Activation Wizard */}
          {showDaoWizard && (
            <div className="dao-wizard-box" data-testid="land-dao-wizard">
              <div className="dao-wizard-head">
                <strong>Convert Land to Structural DAO</strong>
                <span className="mono" style={{ fontSize: 11 }}>
                  {loading
                    ? 'Checking eligible users…'
                    : `${eligibleCount} / ${selectedPresetMeta.required} verified users`}
                </span>
              </div>

              <div className="dao-preset-row" role="radiogroup" aria-label="DAO Quorum Threshold">
                {DAO_PRESET_INFO.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    data-testid={`dao-preset-${p.key}`}
                    className={`btn btn-sm ${preset === p.key ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => {
                      triggerHaptic('tap');
                      setPreset(p.key);
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {chatMembersShort > 0 && (
                <div className="dao-hint-warn">
                  Invite {chatMembersShort} more human member{chatMembersShort === 1 ? '' : 's'} to
                  Land Chat before activating {preset}.
                </div>
              )}

              <div className="gov-toggle-stack">
                <div className="prim-group-label">Separate Physical Presence Rules</div>
                <label className="gov-check-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceChat}
                    onChange={(e) => setReqPresenceChat(e.target.checked)}
                  />
                  <span>Require on-land GPS presence for Chat</span>
                </label>
                <label className="gov-check-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceProposals}
                    onChange={(e) => setReqPresenceProposals(e.target.checked)}
                  />
                  <span>Require on-land GPS presence to create proposals</span>
                </label>
                <label className="gov-check-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceMajor}
                    onChange={(e) => setReqPresenceMajor(e.target.checked)}
                  />
                  <span>Require on-land GPS presence for major decisions (config &amp; treasury)</span>
                </label>
                <label className="gov-check-row">
                  <input
                    type="checkbox"
                    checked={reqPolMajor}
                    onChange={(e) => setReqPolMajor(e.target.checked)}
                  />
                  <span>Require camera Proof-of-Location (PoL) for major decisions</span>
                </label>
              </div>

              <label className="gov-check-row dao-delegation-check">
                <input
                  type="checkbox"
                  data-testid="dao-confirm-delegation-checkbox"
                  checked={confirmDelegation}
                  onChange={(e) => setConfirmDelegation(e.target.checked)}
                />
                <span>
                  I understand this grants <strong>full delegation</strong>: I become an ordinary
                  DAO member (1 vote) and cannot override quorum.
                </span>
              </label>

              <button
                type="button"
                className="btn btn-primary"
                data-testid="dao-activate-submit-btn"
                disabled={busy !== '' || !confirmDelegation}
                onClick={handleActivateDao}
              >
                {busy === 'activate' ? (
                  <SprayCanPendingLoader size={15} label="Activating Land DAO…" testId="land-dao-activate-spray-loader" />
                ) : (
                  `🏛️ Activate ${preset} Land DAO`
                )}
              </button>
            </div>
          )}
        </>
      )}
      <DaoConversionWizardModal
        open={conversionModalOpen}
        parcelId={parcelId}
        landTitleHint={daoState?.displayName || ''}
        initialStep="confirm"
        initialPreset={preset}
        initialPresence={{
          requirePresenceChat: reqPresenceChat,
          requirePresenceProposals: reqPresenceProposals,
          requirePresenceMajorDecisions: reqPresenceMajor,
          requirePolMajorDecisions: reqPolMajor
        }}
        onClose={() => setConversionModalOpen(false)}
        onOpenGovernance={onOpenGovernance}
        onActivated={async (res) => {
          setShowDaoWizard(false);
          setConfirmDelegation(false);
          setNotice(
            `🏛️ Land DAO (${res?.dao?.preset || preset}) activated! ${
              res?.custodiansNotifiedCount ?? res?.dao?.members?.length ?? 0
            } Custodians and ${res?.visitorsNotifiedCount ?? 0} visitors notified.`
          );
          onSettingsUpdated?.();
          await loadDao();
        }}
      />
    </section>
  );
}
