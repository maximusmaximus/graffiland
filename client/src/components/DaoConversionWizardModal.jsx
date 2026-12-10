import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  isValidIrreversibleConfirmPhrase,
  solvePowStamp
} from '../../../shared/daoCaptcha.mjs';
import { api } from '../utils/api.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import EthAddressBadge from './EthAddressBadge.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

const SOURCE_LABELS = {
  landholder_delegated: '🏠 Landholder (Seat #1)',
  first_spark_awakener: '✨ First-Spark Awakener',
  in_person_visit: '📍 IRL Visitor',
  art_contributor: '🎨 Art Contributor',
  chat_member: '💬 Chat Member'
};

function renderMathSvg(prompt, seed = 421) {
  const s = Math.abs(Number(seed) || 421);
  const y1 = 12 + (s % 18);
  const y2 = 34 - ((s >> 3) % 16);
  const y3 = 18 + ((s >> 5) % 20);
  const skew = ((s % 7) - 3) * 1.4;
  return (
    <svg
      className="dao-captcha-math-svg"
      viewBox="0 0 240 54"
      role="img"
      aria-label={`Security math question: ${prompt}`}
    >
      <defs>
        <linearGradient id={`dao-math-bg-${s}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="rgba(0, 245, 212, 0.14)" />
          <stop offset="100%" stopColor="rgba(102, 163, 224, 0.14)" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="240" height="54" rx="10" fill={`url(#dao-math-bg-${s})`} />
      <path
        d={`M 8 ${y1} Q 120 ${y2 + 14}, 232 ${y3}`}
        stroke="rgba(0, 245, 212, 0.28)"
        strokeWidth="1.4"
        fill="none"
        strokeDasharray="5 4"
      />
      <path
        d={`M 12 ${48 - (y1 % 16)} Q 115 ${y3 - 10}, 228 ${y2}`}
        stroke="rgba(255, 209, 102, 0.24)"
        strokeWidth="1.2"
        fill="none"
      />
      <text
        x="120"
        y="34"
        textAnchor="middle"
        fill="#f2fbff"
        fontSize="21"
        fontWeight="800"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        letterSpacing="2"
        transform={`rotate(${skew.toFixed(1)} 120 27)`}
      >
        {prompt} = ?
      </text>
    </svg>
  );
}

/**
 * Multi-step irreversible Land DAO conversion wizard shared across:
 * - Notification Bell (`✅ Approve` on `dao_eligibility_prompt`)
 * - Full-view `/dao` Guide page (`🚀 Convert to DAO` on eligible lands)
 * - Land Settings (`LandDaoSettingsCard`)
 *
 * Steps:
 * 1. `choose`  — Pick preset (3-of-5 / 5-of-9 / 6-of-11), wait for more Custodians, or dismiss
 * 2. `confirm` — "Are you sure?" irreversible on-chain impact, custodian preview & 3 acknowledgements
 * 3. `captcha` — Optional Cloudflare Turnstile + 3×3 tile sequence + math check + SHA-256 PoW + typed phrase
 * 4. `details` — Atomic final Land Name & Description + presence toggles + visitor alert summary
 * 5. `done`    — Activation receipt with Custodian/visitor notification counts & honest on-chain status
 */
export default function DaoConversionWizardModal({
  open = false,
  parcelId = '',
  landTitleHint = '',
  notificationId = '',
  initialThreshold = 0,
  initialStep = 'choose',
  initialPreset = '',
  initialPresence = null,
  onClose = null,
  onDismissed = null,
  onActivated = null,
  onOpenGovernance = null,
  onOpenMoreInfo = null
}) {
  const [step, setStep] = useState(initialStep);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState('');

  // Step 1: preset or wait threshold
  const [preset, setPreset] = useState(initialPreset || '3-of-5');
  const [waitTarget, setWaitTarget] = useState(0);

  // Step 2: irreversible acknowledgements
  const [ackIrreversible, setAckIrreversible] = useState(false);
  const [ackOnChain, setAckOnChain] = useState(false);
  const [ackOrdinary, setAckOrdinary] = useState(false);

  // Step 3: CAPTCHA state
  const [challenge, setChallenge] = useState(null);
  const [loadingChallenge, setLoadingChallenge] = useState(false);
  const [selectedTileIds, setSelectedTileIds] = useState([]);
  const [mathAnswer, setMathAnswer] = useState('');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [powNonce, setPowNonce] = useState('');
  const [powSolving, setPowSolving] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileError, setTurnstileError] = useState('');
  const turnstileHostRef = useRef(null);
  const turnstileWidgetIdRef = useRef(null);

  // Step 4: final name, description & presence rules
  const [finalName, setFinalName] = useState('');
  const [finalDesc, setFinalDesc] = useState('');
  const [reqPresenceChat, setReqPresenceChat] = useState(false);
  const [reqPresenceProposals, setReqPresenceProposals] = useState(false);
  const [reqPresenceMajor, setReqPresenceMajor] = useState(false);
  const [reqPolMajor, setReqPolMajor] = useState(false);

  // Step 5: receipt
  const [receipt, setReceipt] = useState(null);

  const safeClose = useCallback(() => {
    if (busy) return;
    onClose?.();
  }, [busy, onClose]);
  const backdropCloseProps = useSafeBackdropClose(safeClose);

  // Load eligibility preview whenever modal opens for a parcel
  useEffect(() => {
    if (!open || !parcelId) return undefined;
    let cancelled = false;
    setStep(initialStep === 'confirm' ? 'confirm' : 'choose');
    setErrorMsg('');
    setReceipt(null);
    setAckIrreversible(false);
    setAckOnChain(false);
    setAckOrdinary(false);
    setChallenge(null);
    setSelectedTileIds([]);
    setMathAnswer('');
    setConfirmPhrase('');
    setPowNonce('');
    setTurnstileToken('');
    setTurnstileError('');
    setLoadingPreview(true);

    api
      .getLandDaoEligibility(parcelId)
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setFinalName(String(res?.customName || ''));
        setFinalDesc(String(res?.curationNote || ''));
        const defaultPreset =
          initialPreset && (res?.presets || []).some((p) => p.preset === initialPreset && p.reached)
            ? initialPreset
            : res?.presets?.find((p) => p.reached)?.preset || '3-of-5';
        setPreset(defaultPreset);
        const firstWait = Array.isArray(res?.waitOptions) && res.waitOptions.length > 0
          ? res.waitOptions[0]
          : 0;
        setWaitTarget(firstWait);
        setReqPresenceChat(Boolean(initialPresence?.requirePresenceChat));
        setReqPresenceProposals(Boolean(initialPresence?.requirePresenceProposals));
        setReqPresenceMajor(Boolean(initialPresence?.requirePresenceMajorDecisions));
        setReqPolMajor(Boolean(initialPresence?.requirePolMajorDecisions));
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err?.message || 'Could not load Land DAO eligibility details.');
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, parcelId, initialStep, initialPreset, initialPresence]);

  // Fetch a fresh server-issued CAPTCHA challenge & solve PoW stamp in background
  const loadFreshChallenge = useCallback(async () => {
    if (!parcelId) return;
    setLoadingChallenge(true);
    setErrorMsg('');
    setSelectedTileIds([]);
    setMathAnswer('');
    setPowNonce('');
    setPowSolving(false);
    setTurnstileToken('');
    setTurnstileError('');
    try {
      const ch = await api.createDaoActivationChallenge(parcelId);
      setChallenge(ch);
      if (ch?.powPrefix) {
        setPowSolving(true);
        const nonce = await solvePowStamp(ch.powPrefix, Number(ch.powDifficulty ?? 3));
        setPowNonce(nonce);
        setPowSolving(false);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Could not start human verification challenge.');
      setPowSolving(false);
    } finally {
      setLoadingChallenge(false);
    }
  }, [parcelId]);

  useEffect(() => {
    if (open && step === 'captcha' && !challenge && !loadingChallenge) {
      loadFreshChallenge();
    }
  }, [open, step, challenge, loadingChallenge, loadFreshChallenge]);

  // Mount optional Cloudflare Turnstile widget when deployment configures sitekey + secret
  useEffect(() => {
    if (!open || step !== 'captcha' || !challenge?.turnstileRequired || !challenge?.turnstileSiteKey) {
      return undefined;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    let cancelled = false;

    const renderWidget = () => {
      if (cancelled || !turnstileHostRef.current || !window.turnstile?.render) return;
      if (turnstileWidgetIdRef.current !== null && window.turnstile?.remove) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileHostRef.current, {
        sitekey: challenge.turnstileSiteKey,
        action: challenge.action || 'dao_activate',
        theme: 'dark',
        callback: (token) => {
          if (!cancelled) {
            setTurnstileToken(String(token || ''));
            setTurnstileError('');
          }
        },
        'expired-callback': () => {
          if (!cancelled) {
            setTurnstileToken('');
            setTurnstileError('Turnstile expired — please verify again.');
          }
        },
        'error-callback': () => {
          if (!cancelled) {
            setTurnstileToken('');
            setTurnstileError('Turnstile failed to verify — click retry.');
          }
        }
      });
    };

    if (window.turnstile?.render) {
      renderWidget();
    } else {
      const existingScript = document.querySelector('script[data-sprayland-turnstile="1"]');
      if (existingScript) {
        existingScript.addEventListener('load', renderWidget, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.dataset.spraylandTurnstile = '1';
        script.addEventListener('load', renderWidget, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current !== null && window.turnstile?.remove) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [open, step, challenge?.turnstileRequired, challenge?.turnstileSiteKey, challenge?.action, challenge?.challengeId]);

  // Escape key closes modal safely
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') safeClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, safeClose]);

  const landDisplayName = preview?.displayName || landTitleHint || parcelId || 'Your Land';
  const selectedPresetMeta = useMemo(() => {
    const list = preview?.presets || [
      { preset: '3-of-5', threshold: 3, memberCap: 5, reached: false, needed: 5 }
    ];
    return list.find((p) => p.preset === preset) || list[0];
  }, [preview?.presets, preset]);

  const seatedPreview = useMemo(() => {
    const cap = Number(selectedPresetMeta?.memberCap || 5);
    return (preview?.custodianPreview || []).slice(0, cap);
  }, [preview?.custodianPreview, selectedPresetMeta?.memberCap]);

  const extraVisitorCount = Math.max(
    0,
    Number(preview?.eligibleCount || 0) - Number(selectedPresetMeta?.memberCap || 5)
  );
  const allAcksChecked = ackIrreversible && ackOnChain && ackOrdinary;
  const phraseValid = isValidIrreversibleConfirmPhrase(confirmPhrase, landDisplayName);
  const tilesComplete =
    Boolean(challenge) && selectedTileIds.length === Number(challenge?.sequenceLength || 3);
  const mathFilled = /^-?\d+$/.test(String(mathAnswer || '').trim());
  const turnstileReady = !challenge?.turnstileRequired || Boolean(turnstileToken);
  const powReady = Boolean(challenge) && (Number(challenge.powDifficulty || 0) === 0 || Boolean(powNonce));
  const captchaStepReady = tilesComplete && mathFilled && phraseValid && powReady && turnstileReady;

  const handleToggleTile = (tileId) => {
    triggerHaptic('tap');
    setErrorMsg('');
    setSelectedTileIds((prev) => {
      const idx = prev.indexOf(tileId);
      if (idx >= 0) return prev.filter((id) => id !== tileId);
      const maxLen = Number(challenge?.sequenceLength || 3);
      if (prev.length >= maxLen) return prev;
      return [...prev, tileId];
    });
  };

  const handleDismissOrWait = async (mode) => {
    if (!parcelId || busy) return;
    triggerHaptic('tap');
    setBusy(mode);
    setErrorMsg('');
    try {
      const res = await api.dismissLandDaoEligibility(parcelId, {
        mode,
        threshold: Number(preview?.currentThreshold || initialThreshold || 0),
        waitTargetThreshold: mode === 'wait' ? Number(waitTarget || 0) : 0,
        notificationId
      });
      const nextT = res?.nextThreshold;
      notifySettingsSaved(
        mode === 'wait' && nextT
          ? `⏳ Got it — we'll notify you again when "${landDisplayName}" hits ${nextT} eligible users!`
          : nextT
          ? `Dismissed — we'll remind you at ${nextT} eligible users.`
          : 'DAO prompt dismissed.'
      );
      onDismissed?.(res);
      onClose?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update DAO notification preference.');
    } finally {
      setBusy('');
    }
  };

  const handleFinalActivate = async () => {
    if (!parcelId || busy) return;
    triggerHaptic('tap');
    setBusy('activate');
    setErrorMsg('');
    try {
      const res = await api.activateLandDao(parcelId, {
        preset,
        requirePresenceChat: reqPresenceChat,
        requirePresenceProposals: reqPresenceProposals,
        requirePresenceMajorDecisions: reqPresenceMajor,
        requirePolMajorDecisions: reqPolMajor,
        finalCustomName: finalName.trim(),
        finalDescription: finalDesc.trim(),
        challengeId: challenge?.challengeId || '',
        selectedTileIds,
        mathAnswer: String(mathAnswer || '').trim(),
        powNonce,
        confirmPhrase: confirmPhrase.trim(),
        ...(turnstileToken ? { turnstileToken } : {})
      });
      triggerHaptic('success');
      setReceipt(res);
      setStep('done');
      notifySettingsSaved(`🏛️ "${res?.finalLandName || landDisplayName}" is now a ${preset} DAO!`);
      onActivated?.(res);
    } catch (err) {
      const code = String(err?.data?.code || '');
      const msg = err?.message || 'Could not activate Land DAO.';
      setErrorMsg(msg);
      if (
        code.startsWith('CAPTCHA_') ||
        /challenge|captcha|turnstile|proof-of-work|irreversible/i.test(msg)
      ) {
        setStep('captcha');
        if (
          code === 'CAPTCHA_EXPIRED' ||
          code === 'CAPTCHA_REPLAYED' ||
          code === 'CAPTCHA_LOCKED' ||
          code === 'CAPTCHA_INVALID'
        ) {
          setChallenge(null);
        }
      }
    } finally {
      setBusy('');
    }
  };

  const handleOpenGuide = () => {
    if (typeof onOpenMoreInfo === 'function') {
      onOpenMoreInfo(parcelId);
      return;
    }
    if (typeof window !== 'undefined') {
      const target = parcelId ? `/dao?land=${encodeURIComponent(parcelId)}` : '/dao';
      window.location.assign(target);
    }
  };

  if (!open || !parcelId) return null;

  const stepIndex =
    step === 'choose' ? 1 : step === 'confirm' ? 2 : step === 'captcha' ? 3 : step === 'details' ? 4 : 5;

  const modalContent = (
    <div
      className="modal-backdrop dao-wizard-backdrop"
      data-testid="dao-conversion-wizard-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Convert ${landDisplayName} to a Land DAO`}
      {...backdropCloseProps}
    >
      <div
        className="card modal-card dao-wizard-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dao-wizard-topbar">
          <div className="dao-wizard-title-wrap">
            <XeroIcon emoji="🏛️" size={18} />
            <div>
              <h2 className="dao-wizard-title">Convert to Land DAO</h2>
              <div className="dao-wizard-subtitle">{landDisplayName}</div>
            </div>
          </div>
          <div className="dao-wizard-topbar-actions">
            {step !== 'done' && (
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="dao-wizard-more-info-btn"
                onClick={handleOpenGuide}
              >
                ℹ️ Guide
              </button>
            )}
            <button
              type="button"
              className="btn btn-xs btn-ghost dao-wizard-close-btn"
              data-testid="dao-wizard-close-btn"
              aria-label="Close DAO conversion wizard"
              disabled={busy !== ''}
              onClick={safeClose}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Step progress strip */}
        {step !== 'done' && (
          <div className="dao-wizard-steps" aria-label={`Step ${stepIndex} of 4`}>
            {[
              { n: 1, label: '👥 Size' },
              { n: 2, label: '⚠️ Impact' },
              { n: 3, label: '🔐 Verify' },
              { n: 4, label: '✏️ Finalize' }
            ].map((s) => (
              <span
                key={s.n}
                className={`dao-wizard-step-pill ${
                  stepIndex === s.n ? 'is-active' : stepIndex > s.n ? 'is-done' : ''
                }`}
              >
                {stepIndex > s.n ? '✓' : s.n}. {s.label}
              </span>
            ))}
          </div>
        )}

        {errorMsg && (
          <div className="status-banner status-banner-error" role="alert" data-testid="dao-wizard-error">
            ⚠️ {errorMsg}
          </div>
        )}

        <div className="dao-wizard-body">
          {loadingPreview ? (
            <div className="dao-wizard-loading">
              <SprayCanPendingLoader size={22} label="Checking eligible Custodians & Land status…" />
            </div>
          ) : step === 'choose' && preview ? (
            <div className="dao-wizard-panel" data-testid="dao-wizard-step-choose">
              <div className="dao-elig-hero-strip">
                <span className="dao-elig-count-badge">
                  👥 <strong>{preview.eligibleCount}</strong> verified humans
                </span>
                <span className="dao-elig-hero-note">
                  {preview.isEligible
                    ? 'Ready to launch now — or wait for more Custodians!'
                    : `Need ${Math.max(0, 5 - preview.eligibleCount)} more verified visitors to unlock minimum 3-of-5 DAO.`}
                </span>
              </div>

              {preview.hasActiveMarketplaceListing && (
                <div className="dao-warn-box is-blocker" data-testid="dao-wizard-listing-blocker">
                  <strong>🏷️ Active Marketplace Listing</strong>
                  <p>
                    Cancel your active sale listing on <strong>{landDisplayName}</strong> first so
                    you don&apos;t sell a deed right after delegating away control.
                  </p>
                </div>
              )}

              {preview.pendingProposalsCount > 0 && (
                <div className="dao-warn-box">
                  📋 <strong>{preview.pendingProposalsCount}</strong> pending proposal
                  {preview.pendingProposalsCount === 1 ? '' : 's'} will automatically carry over
                  into the new DAO voting queue.
                </div>
              )}

              {preview.isFrozen && (
                <div className="dao-warn-box">
                  ❄️ This Land is currently <strong>frozen</strong>. After conversion, only a DAO
                  quorum vote can unfreeze it.
                </div>
              )}

              <div className="dao-section-label">🗳️ Option A — Convert now with a Custodian tier</div>
              <div className="dao-preset-cards" role="radiogroup" aria-label="Choose DAO Custodian size">
                {(preview.presets || []).map((p) => {
                  const isSelected = preset === p.preset;
                  const isMin = p.preset === '3-of-5';
                  return (
                    <button
                      key={p.preset}
                      type="button"
                      disabled={!p.reached}
                      data-testid={`dao-wizard-preset-${p.preset}`}
                      className={`dao-preset-card ${isSelected ? 'is-selected' : ''} ${
                        p.reached ? 'is-ready' : 'is-locked'
                      }`}
                      onClick={() => {
                        triggerHaptic('tap');
                        setPreset(p.preset);
                      }}
                    >
                      <div className="dao-preset-card-top">
                        <strong>{p.preset}</strong>
                        <span className={`dao-preset-tag ${p.reached ? 'is-ready' : ''}`}>
                          {p.reached ? (isMin ? '✅ Minimum ready' : '✅ Ready') : `🔒 +${p.needed} needed`}
                        </span>
                      </div>
                      <div className="dao-preset-card-meta">
                        👑 {p.memberCap} Custodians · 🗳️ {p.threshold} votes to pass
                      </div>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="btn btn-primary dao-wizard-full-btn"
                data-testid="dao-wizard-continue-confirm-btn"
                disabled={
                  !preview.canActivateDao ||
                  !selectedPresetMeta?.reached ||
                  preview.hasActiveMarketplaceListing ||
                  busy !== ''
                }
                onClick={() => {
                  triggerHaptic('tap');
                  setErrorMsg('');
                  setStep('confirm');
                }}
              >
                🚀 Continue with {selectedPresetMeta?.preset || preset} ({selectedPresetMeta?.memberCap || 5} Custodians) →
              </button>

              {Array.isArray(preview.waitOptions) && preview.waitOptions.length > 0 && (
                <div className="dao-wait-card">
                  <div className="dao-section-label">⏳ Option B — Wait for more governing Custodians</div>
                  <p className="dao-muted-text">
                    Keep solo control for now and get a fresh notification when more visitors join:
                  </p>
                  <div className="dao-wait-chips">
                    {preview.waitOptions.map((t) => (
                      <button
                        key={t}
                        type="button"
                        data-testid={`dao-wait-chip-${t}`}
                        className={`btn btn-xs ${waitTarget === t ? 'btn-primary' : 'btn-outline'}`}
                        onClick={() => {
                          triggerHaptic('tap');
                          setWaitTarget(t);
                        }}
                      >
                        {t} users{t === 9 ? ' (5-of-9)' : t === 11 ? ' (6-of-11)' : ''}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm dao-wizard-full-btn"
                    data-testid="dao-wizard-wait-btn"
                    disabled={busy !== '' || !waitTarget}
                    onClick={() => handleDismissOrWait('wait')}
                  >
                    {busy === 'wait'
                      ? '⏳ Saving reminder…'
                      : `⏳ Wait & Remind Me at ${waitTarget} Users`}
                  </button>
                </div>
              )}

              <div className="dao-wizard-footer-row">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="dao-wizard-dismiss-btn"
                  disabled={busy !== ''}
                  onClick={() => handleDismissOrWait('dismiss')}
                >
                  {busy === 'dismiss' ? 'Dismissing…' : '✖️ Dismiss for Now'}
                </button>
              </div>
            </div>
          ) : step === 'confirm' && preview ? (
            <div className="dao-wizard-panel" data-testid="dao-wizard-step-confirm">
              <div className="dao-danger-banner">
                <div className="dao-danger-banner-title">
                  ⚠️ Are You Sure? This Action Is Permanent &amp; Irreversible
                </div>
                <p>
                  Once converted to a <strong>{selectedPresetMeta.preset} Land DAO</strong>,{' '}
                  <strong>{landDisplayName}</strong> can <strong>NEVER</strong> be reverted back to
                  solo Landholder ownership.
                </p>
              </div>

              <div className="dao-impact-list">
                <div className="dao-impact-item">
                  <span className="dao-impact-emoji">⛓️</span>
                  <div>
                    <strong>Delegated to an On-Chain Mechanism</strong>
                    <p>
                      Governance is delegated to the <code>GraffilandLandTreasury</code> contract on
                      Robinhood Chain.{' '}
                      <span className={`dao-chain-pill ${preview.onChainConfigured ? 'is-live' : ''}`}>
                        {preview.onChainConfigured
                          ? '🟢 Live treasury contract configured'
                          : '🟡 Calldata queued for Robinhood Chain contract'}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="dao-impact-item">
                  <span className="dao-impact-emoji">🔒</span>
                  <div>
                    <strong>Immutable Community Control</strong>
                    <p>
                      All actions relating to this Land — name, description, settings, Triggers,
                      Links, art approvals, unfreezing, and treasury spending — are governed by
                      quorum (<strong>{selectedPresetMeta.threshold} of {selectedPresetMeta.memberCap}</strong>{' '}
                      Custodians) and are <strong>immutable</strong> to solo override.
                    </p>
                  </div>
                </div>
                <div className="dao-impact-item">
                  <span className="dao-impact-emoji">👤</span>
                  <div>
                    <strong>Your New Role: Ordinary Custodian (Seat #1)</strong>
                    <p>
                      You surrender solo admin rights and hold <strong>1 equal vote</strong> alongside
                      the other {selectedPresetMeta.memberCap - 1} founding Custodians — no veto and
                      no undo button.
                    </p>
                  </div>
                </div>
                <div className="dao-impact-item">
                  <span className="dao-impact-emoji">📜</span>
                  <div>
                    <strong>Shared Responsibilities</strong>
                    <p>
                      Custodians are responsible for reviewing community &amp; AI-agent proposals,
                      voting honestly, maintaining safe chat &amp; 3D art, and stewarding the Land
                      treasury responsibly.
                    </p>
                  </div>
                </div>
              </div>

              <div className="dao-custodian-preview-box">
                <div className="dao-section-label">
                  👑 Founding Custodians Preview ({seatedPreview.length} / {selectedPresetMeta.memberCap})
                </div>
                <div className="dao-custodian-list">
                  {seatedPreview.map((c) => (
                    <div key={c.userSub} className="dao-custodian-row">
                      <span className="dao-seat-num">#{c.seatIndex}</span>
                      <span className="dao-seat-name">{c.displayName}</span>
                      <span className="dao-seat-src">{SOURCE_LABELS[c.source] || '👤 Visitor'}</span>
                      <span
                        className={`dao-seat-wallet ${c.hasWallet ? 'is-ok' : 'is-warn'}`}
                        title={c.hasWallet ? 'Wallet ready for on-chain EIP-712 voting' : 'No wallet linked yet'}
                      >
                        {c.hasWallet ? '🔑' : '⚠️'}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="dao-muted-text" style={{ marginTop: 6 }}>
                  📣 All {seatedPreview.length} founding Custodians
                  {extraVisitorCount > 0
                    ? ` + ${extraVisitorCount} other signed-in visitor${extraVisitorCount === 1 ? '' : 's'}`
                    : ''}{' '}
                  will be notified right after activation.
                </div>
              </div>

              <div className="dao-ack-stack">
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    data-testid="dao-ack-irreversible"
                    checked={ackIrreversible}
                    onChange={(e) => setAckIrreversible(e.target.checked)}
                  />
                  <span>
                    I understand this conversion is <strong>permanent and irreversible</strong> and
                    cannot be undone by me or support.
                  </span>
                </label>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    data-testid="dao-ack-onchain"
                    checked={ackOnChain}
                    onChange={(e) => setAckOnChain(e.target.checked)}
                  />
                  <span>
                    I understand this Land is delegated to an <strong>on-chain mechanism</strong>{' '}
                    and community actions on this Land become <strong>immutable</strong> under
                    quorum rules.
                  </span>
                </label>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    data-testid="dao-ack-ordinary"
                    checked={ackOrdinary}
                    onChange={(e) => setAckOrdinary(e.target.checked)}
                  />
                  <span>
                    I understand I become an <strong>ordinary Custodian (1 vote, no override)</strong>{' '}
                    and accept the shared governance responsibilities.
                  </span>
                </label>
              </div>

              <div className="dao-wizard-nav-row">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setStep('choose')}
                >
                  ← Back
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="dao-wizard-go-captcha-btn"
                  disabled={!allAcksChecked}
                  onClick={() => {
                    triggerHaptic('tap');
                    setErrorMsg('');
                    setStep('captcha');
                  }}
                >
                  🔐 I Understand — Verify Human →
                </button>
              </div>
            </div>
          ) : step === 'captcha' ? (
            <div className="dao-wizard-panel" data-testid="dao-wizard-step-captcha">
              <div className="dao-captcha-head">
                <div>
                  <strong>🔐 Multi-Layer Human Verification</strong>
                  <p className="dao-muted-text">
                    Required to prevent automated or accidental irreversible DAO delegation.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="dao-captcha-refresh-btn"
                  disabled={loadingChallenge}
                  onClick={loadFreshChallenge}
                >
                  🔄 New Challenge
                </button>
              </div>

              {loadingChallenge || !challenge ? (
                <div className="dao-wizard-loading">
                  <SprayCanPendingLoader size={20} label="Generating cryptographic verification challenge…" />
                </div>
              ) : (
                <>
                  {/* Proof-of-Work indicator */}
                  <div className={`dao-pow-pill ${powReady ? 'is-ready' : ''}`} data-testid="dao-captcha-pow-status">
                    {powReady
                      ? '✅ Cryptographic Proof-of-Work stamp verified'
                      : powSolving
                      ? '⏳ Solving SHA-256 Proof-of-Work stamp…'
                      : '🛡️ Proof-of-Work pending'}
                  </div>

                  {/* Optional Cloudflare Turnstile widget */}
                  {challenge.turnstileRequired && (
                    <div className="dao-turnstile-box" data-testid="dao-turnstile-box">
                      <div className="dao-section-label">☁️ Cloudflare Turnstile Check</div>
                      <div ref={turnstileHostRef} />
                      {turnstileError && <div className="dao-inline-err">⚠️ {turnstileError}</div>}
                    </div>
                  )}

                  {/* Part 1: 3x3 Multi-Attribute Sequence Grid */}
                  <div className="dao-captcha-section">
                    <div className="dao-section-label-row">
                      <span>🧩 1. Tap these 3 tiles in exact order:</span>
                      {selectedTileIds.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => setSelectedTileIds([])}
                        >
                          ↩️ Clear
                        </button>
                      )}
                    </div>
                    <div className="dao-captcha-prompts">
                      {(challenge.prompts || []).map((pr, idx) => {
                        const done = selectedTileIds.length > idx;
                        return (
                          <span
                            key={pr.step}
                            className={`dao-captcha-prompt-chip ${done ? 'is-picked' : ''}`}
                            style={{ borderColor: pr.ringHex }}
                          >
                            {done ? '✓' : `${pr.step}.`} {pr.glyph} {pr.label}{' '}
                            <span className="mono">#{pr.tag}</span>
                          </span>
                        );
                      })}
                    </div>
                    <div className="dao-captcha-grid" role="group" aria-label="Security tile grid">
                      {(challenge.tiles || []).map((tile) => {
                        const pickIdx = selectedTileIds.indexOf(tile.id);
                        const isPicked = pickIdx >= 0;
                        return (
                          <button
                            key={tile.id}
                            type="button"
                            data-testid={`dao-captcha-tile-${tile.id}`}
                            data-tile-label={tile.label}
                            data-tile-tag={tile.tag}
                            aria-pressed={isPicked}
                            aria-label={`${tile.label} number ${tile.tag}, ${tile.ringName} ring${
                              isPicked ? `, selected step ${pickIdx + 1}` : ''
                            }`}
                            className={`dao-captcha-tile is-shape-${tile.shape} ${
                              isPicked ? 'is-picked' : ''
                            }`}
                            style={{ '--tile-ring': tile.ringHex }}
                            onClick={() => handleToggleTile(tile.id)}
                          >
                            {isPicked && <span className="dao-captcha-pick-badge">{pickIdx + 1}</span>}
                            <span
                              className="dao-captcha-tile-glyph"
                              style={{ transform: `rotate(${tile.rotationDeg}deg)` }}
                            >
                              {tile.glyph}
                            </span>
                            <span className="dao-captcha-tile-tag mono">#{tile.tag}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Part 2: Visual Arithmetic Check */}
                  <div className="dao-captcha-section">
                    <label className="dao-field-label" htmlFor="dao-captcha-math">
                      🧮 2. Solve the distorted equation:
                    </label>
                    <div className="dao-captcha-math-row">
                      {renderMathSvg(challenge.mathPrompt, challenge.mathNoiseSeed)}
                      <input
                        id="dao-captcha-math"
                        type="text"
                        inputMode="numeric"
                        className="input dao-captcha-math-input"
                        data-testid="dao-captcha-math-input"
                        placeholder="Answer"
                        value={mathAnswer}
                        onChange={(e) => setMathAnswer(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* Part 3: Typed Irreversible Phrase */}
                  <div className="dao-captcha-section">
                    <label className="dao-field-label" htmlFor="dao-captcha-phrase">
                      ✍️ 3. Type <code>IRREVERSIBLE</code> (or <strong>{landDisplayName}</strong>):
                    </label>
                    <input
                      id="dao-captcha-phrase"
                      type="text"
                      className="input"
                      data-testid="dao-captcha-phrase-input"
                      placeholder="IRREVERSIBLE"
                      autoComplete="off"
                      value={confirmPhrase}
                      onChange={(e) => setConfirmPhrase(e.target.value)}
                    />
                  </div>
                </>
              )}

              <div className="dao-wizard-nav-row">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setStep('confirm')}
                >
                  ← Back
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="dao-wizard-go-details-btn"
                  disabled={!captchaStepReady || loadingChallenge}
                  onClick={() => {
                    triggerHaptic('tap');
                    setErrorMsg('');
                    setStep('details');
                  }}
                >
                  ✏️ Final Name &amp; Details →
                </button>
              </div>
            </div>
          ) : step === 'details' ? (
            <div className="dao-wizard-panel" data-testid="dao-wizard-step-details">
              <div className="dao-warn-box">
                ✏️ <strong>Last chance for direct edits:</strong> once activated, changing this
                Land&apos;s name, description, or presence rules will require a{' '}
                <strong>{selectedPresetMeta.preset} DAO quorum proposal</strong>.
              </div>

              <label className="dao-field-stack">
                <span className="dao-field-label">🏷️ Final Land Name</span>
                <input
                  type="text"
                  className="input"
                  data-testid="dao-final-name-input"
                  maxLength={48}
                  placeholder={landDisplayName}
                  value={finalName}
                  onChange={(e) => setFinalName(e.target.value)}
                />
              </label>

              <label className="dao-field-stack">
                <span className="dao-field-label">📝 Final Land Description</span>
                <textarea
                  className="input dao-final-desc-input"
                  data-testid="dao-final-desc-input"
                  rows={3}
                  maxLength={240}
                  placeholder="Describe this community Land's mission, vibe, and rules for Custodians…"
                  value={finalDesc}
                  onChange={(e) => setFinalDesc(e.target.value)}
                />
              </label>

              <div className="dao-presence-box">
                <div className="dao-section-label">📍 Optional Physical Presence &amp; PoL Rules</div>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceChat}
                    onChange={(e) => setReqPresenceChat(e.target.checked)}
                  />
                  <span>💬 Require on-land GPS presence for Land Chat</span>
                </label>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceProposals}
                    onChange={(e) => setReqPresenceProposals(e.target.checked)}
                  />
                  <span>📋 Require on-land GPS presence to submit proposals</span>
                </label>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    checked={reqPresenceMajor}
                    onChange={(e) => setReqPresenceMajor(e.target.checked)}
                  />
                  <span>🏛️ Require on-land GPS presence for major votes &amp; treasury spends</span>
                </label>
                <label className="dao-ack-row">
                  <input
                    type="checkbox"
                    checked={reqPolMajor}
                    onChange={(e) => setReqPolMajor(e.target.checked)}
                  />
                  <span>📸 Require live camera Proof-of-Location for major votes</span>
                </label>
              </div>

              <div className="dao-notify-preview-banner" data-testid="dao-notify-preview-banner">
                📣 <strong>Who gets notified right now:</strong> The top{' '}
                <strong>{selectedPresetMeta.memberCap} founding Custodians</strong> (seats #1–#
                {selectedPresetMeta.memberCap}) will be notified they can now help make decisions
                {extraVisitorCount > 0
                  ? `, and ${extraVisitorCount} other signed-in visitor${
                      extraVisitorCount === 1 ? '' : 's'
                    } of this Land will also be alerted it is now a community DAO.`
                  : '.'}
              </div>

              <div className="dao-wizard-nav-row">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy !== ''}
                  onClick={() => setStep('captcha')}
                >
                  ← Back
                </button>
                <button
                  type="button"
                  className="btn btn-danger-strong"
                  data-testid="dao-wizard-activate-btn"
                  disabled={busy !== ''}
                  onClick={handleFinalActivate}
                >
                  {busy === 'activate' ? (
                    <SprayCanPendingLoader size={15} label="Activating Irreversible DAO…" />
                  ) : (
                    `🏛️ Activate Irreversible ${selectedPresetMeta.preset} DAO`
                  )}
                </button>
              </div>
            </div>
          ) : step === 'done' && receipt ? (
            <div className="dao-wizard-panel dao-done-panel" data-testid="dao-wizard-step-done">
              <div className="dao-done-icon">🏛️✨</div>
              <h3>{receipt.finalLandName || landDisplayName} is now a DAO!</h3>
              <p className="dao-muted-text">
                Permanent <strong>{receipt.dao?.preset || preset}</strong> community governance is
                now active. You hold founding <strong>Custodian Seat #1</strong>.
              </p>

              <div className="dao-done-stats">
                <div className="dao-done-stat">
                  <span>👑 Custodians Notified</span>
                  <strong>{receipt.custodiansNotifiedCount ?? receipt.dao?.members?.length ?? 0}</strong>
                </div>
                <div className="dao-done-stat">
                  <span>📣 Visitors Notified</span>
                  <strong>{receipt.visitorsNotifiedCount ?? 0}</strong>
                </div>
                <div className="dao-done-stat">
                  <span>⛓️ On-Chain Status</span>
                  <strong>
                    {receipt.onChainStatus === 'anchored' && receipt.onChainTxHash ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span>Anchored</span>
                        <EthAddressBadge
                          address={receipt.onChainTxHash}
                          kind="tx"
                          chainId={receipt.chainId}
                          testId="dao-anchored-tx"
                          copyTestId="dao-anchored-tx-copy-btn"
                        />
                      </span>
                    ) : (
                      'Calldata Queued'
                    )}
                  </strong>
                </div>
              </div>

              <p className="dao-muted-text" style={{ fontSize: 11.5 }}>
                {receipt.onChainStatus === 'anchored'
                  ? '✅ Recorded on Robinhood Chain GraffilandLandTreasury.'
                  : 'ℹ️ Full delegation is active and enforced immediately. Robinhood Chain treasury calldata is queued and ready whenever the vault contract address is linked.'}
              </p>

              <div className="dao-wizard-nav-row is-centered">
                {typeof onOpenGovernance === 'function' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="dao-done-open-gov-btn"
                    onClick={() => {
                      onClose?.();
                      onOpenGovernance(parcelId, 'manage');
                    }}
                  >
                    🏛️ Open Governance
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={handleOpenGuide}
                >
                  📖 DAO Guide
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid="dao-done-close-btn"
                  onClick={() => onClose?.()}
                >
                  Done
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
