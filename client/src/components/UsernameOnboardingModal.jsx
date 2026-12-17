import React, { useEffect, useState } from 'react';
import {
  BIO_MAX_LEN,
  buildPublicProfileUrl,
  normalizeUsername,
  suggestUsernameFromName,
  validateBio,
  validateUsername
} from '../../../shared/profileRules.mjs';
import {
  api,
  isDatabaseBusyTechnicalMessage,
  isTemporaryRetryableError,
  sanitizeApiErrorMessage
} from '../utils/api.js';
import BrandLogo from './BrandLogo.jsx';
import { EmojiTextarea } from './EmojiField.jsx';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

function buildInitialOnboardingHandle(user) {
  const existing = String(user?.username || '').trim();
  if (existing) return existing;
  const rawName = String(user?.name || '').trim();
  if (!rawName || /^creator$/i.test(rawName) || /^artist$/i.test(rawName) || rawName.includes('@')) {
    return '';
  }
  return suggestUsernameFromName(rawName);
}

function buildFallbackSuggestions(baseHandle) {
  const clean = normalizeUsername(baseHandle);
  if (!clean) return [];
  const stem = clean.replace(/[_-]+$/, '').slice(0, 18) || 'creator';
  const suffixes = ['_2', '_art', '_irl'];
  const out = [];
  for (const suffix of suffixes) {
    const candidate = normalizeUsername(`${stem}${suffix}`.slice(0, 24));
    if (candidate && candidate !== clean && validateUsername(candidate).ok) {
      out.push(candidate);
    }
  }
  return out;
}

export default function UsernameOnboardingModal({
  user,
  onComplete,
  onSkip = null,
  onLogout,
  checkUsernameFn = null,
  saveProfileFn = null
}) {
  const [usernameInput, setUsernameInput] = useState(() => buildInitialOnboardingHandle(user));
  const [bioInput, setBioInput] = useState(() => user?.bio || '');
  const [availability, setAvailability] = useState({
    state: 'idle', // 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'ready'
    username: '',
    message: '',
    suggestions: []
  });
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const normalized = normalizeUsername(usernameInput);
  const localValidation = validateUsername(usernameInput);
  const bioValidation = validateBio(bioInput);

  useEffect(() => {
    if (!onSkip) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !saving) {
        onSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSkip, saving]);

  useEffect(() => {
    setSubmitError('');
    if (!String(usernameInput || '').trim()) {
      setAvailability({
        state: 'idle',
        username: '',
        message: 'Pick a handle — or click Skip for now to jump straight in.',
        suggestions: []
      });
      return undefined;
    }
    if (!localValidation.ok) {
      setAvailability({
        state: 'invalid',
        username: localValidation.username,
        message: localValidation.error,
        suggestions: []
      });
      return undefined;
    }

    let cancelled = false;
    let retryTimer = null;
    setAvailability({
      state: 'checking',
      username: localValidation.username,
      message: 'Checking availability...',
      suggestions: []
    });

    const checker = checkUsernameFn || ((u) => api.checkUsername(u));
    const retryDelays = checkUsernameFn ? [100, 180, 260] : [1200, 2200, 3200];

    const runCheck = async (attempt = 0) => {
      try {
        const res = await checker(localValidation.username);
        if (cancelled) return;
        const available = Boolean(res?.available);
        const serverSuggestions = Array.isArray(res?.suggestions)
          ? res.suggestions.filter((s) => typeof s === 'string' && s.trim())
          : [];
        setAvailability({
          state: available ? 'available' : 'taken',
          username: res?.username || localValidation.username,
          message:
            res?.reason ||
            (available
              ? `@${localValidation.username} is available!`
              : `@${localValidation.username} is already taken.`),
          suggestions: available
            ? []
            : serverSuggestions.length > 0
              ? serverSuggestions.slice(0, 3)
              : buildFallbackSuggestions(localValidation.username)
        });
      } catch (err) {
        if (cancelled) return;
        const isTransient =
          isTemporaryRetryableError(err) ||
          isDatabaseBusyTechnicalMessage(err?.message) ||
          Number(err?.status || err?.statusCode || 0) === 503;
        if (isTransient && attempt < retryDelays.length) {
          setAvailability({
            state: 'checking',
            username: localValidation.username,
            message: 'Checking availability... you can click Save now.',
            suggestions: []
          });
          retryTimer = setTimeout(() => {
            if (!cancelled) runCheck(attempt + 1);
          }, retryDelays[attempt]);
          return;
        }
        // Never trap or show technical database messages: keep Save enabled so
        // PATCH /api/profile verifies and claims the handle immediately.
        setAvailability({
          state: 'ready',
          username: localValidation.username,
          message: `Ready to claim @${localValidation.username} — click Save to continue.`,
          suggestions: []
        });
      }
    };

    const timer = setTimeout(() => {
      runCheck(0);
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [usernameInput, localValidation.ok, localValidation.username, localValidation.error, checkUsernameFn]);

  const previewUrl = normalized
    ? buildPublicProfileUrl({
        origin: typeof window !== 'undefined' ? window.location.origin : '',
        pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
        username: normalized
      })
    : '';

  const isConfirmedTaken =
    availability.state === 'taken' && availability.username === localValidation.username;

  // Never block the user from saving while a pre-flight check is running or briefly busy:
  // PATCH /api/profile atomically enforces uniqueness on the server.
  const canSubmit = !saving && localValidation.ok && bioValidation.ok && !isConfirmedTaken;

  async function runSaveWithAutoRetry(saver, payload) {
    const retryDelays = saveProfileFn ? [120, 240] : [1400, 2400];
    let attempt = 0;
    while (true) {
      try {
        return await saver(payload);
      } catch (err) {
        const isTransient =
          isTemporaryRetryableError(err) ||
          isDatabaseBusyTechnicalMessage(err?.message) ||
          Number(err?.status || err?.statusCode || 0) === 503;
        if (!isTransient || attempt >= retryDelays.length) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        attempt += 1;
      }
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitError('');
    if (!localValidation.ok) {
      setSubmitError(localValidation.error);
      return;
    }
    if (!bioValidation.ok) {
      setSubmitError(bioValidation.error);
      return;
    }
    setSaving(true);
    try {
      const saver = saveProfileFn || ((payload) => api.updateProfile(payload));
      const res = await runSaveWithAutoRetry(saver, {
        username: localValidation.username,
        bio: bioValidation.bio
      });
      if (res?.user) {
        onComplete?.(res.user);
      }
    } catch (err) {
      const rawMsg = err?.message || 'Could not save username.';
      const msg =
        sanitizeApiErrorMessage(rawMsg, err?.status || err?.statusCode || 0, err?.data?.code) ||
        'Could not save username.';
      if (/taken/i.test(rawMsg) || Number(err?.status || err?.statusCode || 0) === 409) {
        const serverSuggestions = Array.isArray(err?.data?.suggestions)
          ? err.data.suggestions.filter((s) => typeof s === 'string' && s.trim())
          : [];
        setAvailability({
          state: 'taken',
          username: localValidation.username,
          message: msg,
          suggestions:
            serverSuggestions.length > 0
              ? serverSuggestions.slice(0, 3)
              : buildFallbackSuggestions(localValidation.username)
        });
      }
      setSubmitError(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="modal-backdrop username-onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Choose your SPRAY.LAND username"
      data-testid="username-onboarding-modal"
    >
      <div className="modal-card username-onboarding-card">
        <div className="modal-header" style={{ marginBottom: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <BrandLogo variant="lockup" height={26} />
            <h2 className="modal-title" style={{ fontSize: 17 }}>
              Claim Your Unique Username
              <InfoTip title="Public Profile Handle">
                Your handle is unique across SPRAY.LAND, links your public profile page, and can be
                set or updated anytime in Profile Settings.
              </InfoTip>
            </h2>
          </div>
          <span className="badge teal" style={{ fontSize: 10.5 }}>
            {onSkip ? 'Quick Setup' : 'Required'}
          </span>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
          {onSkip
            ? 'Pick a unique handle for your public profile — or skip for now and start right away.'
            : 'Pick a unique handle for your public profile.'}
        </p>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="field-label" htmlFor="onboarding-username-input">
              <span>Username (3–24 chars: letters, numbers, _ or -)</span>
            </label>
            <div className="profile-username-input-wrap">
              <span className="profile-username-at" aria-hidden="true">
                @
              </span>
              <input
                id="onboarding-username-input"
                aria-label="Choose username"
                className="input profile-username-input"
                type="text"
                autoComplete="username"
                autoFocus
                maxLength={24}
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value.replace(/\s+/g, ''))}
                placeholder="your_handle"
                required
              />
            </div>

            <div
              className={`profile-availability-status is-${availability.state}`}
              data-testid="onboarding-username-status"
              role="status"
              aria-live="polite"
            >
              {availability.state === 'checking' ? (
                <SprayCanPendingLoader size={13} />
              ) : (
                <XeroIcon
                  emoji={
                    availability.state === 'available' || availability.state === 'ready'
                      ? '✅'
                      : availability.state === 'idle'
                        ? '✨'
                        : '⚠️'
                  }
                  size={13}
                />
              )}
              <span>{availability.message}</span>
            </div>

            {availability.state === 'taken' && availability.suggestions?.length > 0 && (
              <div
                className="username-suggestions-row"
                data-testid="onboarding-username-suggestions"
              >
                <span className="username-suggestions-label">Available now:</span>
                {availability.suggestions.map((handle) => (
                  <button
                    key={handle}
                    type="button"
                    className="btn btn-xs username-suggestion-chip"
                    data-testid={`onboarding-suggestion-${handle}`}
                    onClick={() => {
                      setSubmitError('');
                      setUsernameInput(handle);
                    }}
                  >
                    @{handle}
                  </button>
                ))}
              </div>
            )}

            {previewUrl && localValidation.ok && (
              <div className="profile-link-preview mono">
                Public profile: <span>{previewUrl}</span>
              </div>
            )}
          </div>

          <div>
            <div className="field-label">
              <label htmlFor="onboarding-bio-input">Bio (optional)</label>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                {bioInput.length}/{BIO_MAX_LEN}
              </span>
            </div>
            <EmojiTextarea
              id="onboarding-bio-input"
              aria-label="Profile bio"
              className="textarea"
              rows={3}
              maxLength={BIO_MAX_LEN}
              value={bioInput}
              onChange={(e) => setBioInput(e.target.value)}
              placeholder="Tell others what you build on SPRAY.LAND... (type : for emojis)"
            />
          </div>

          {submitError && (
            <div className="profile-error-banner" role="alert">
              <XeroIcon emoji="⚠️" size={14} /> {submitError}
            </div>
          )}

          <div className="username-onboarding-actions">
            <button
              type="submit"
              className={`btn btn-primary${saving ? ' is-spray-pending' : ''}`}
              disabled={!canSubmit}
              data-testid="onboarding-save-username-btn"
              style={{ flex: 1, justifyContent: 'center' }}
            >
              {saving ? (
                <SprayCanPendingLoader size={16} label="Saving username…" />
              ) : (
                <>
                  <XeroIcon emoji="🚀" size={15} />
                  {`Save @${normalized || 'username'} & Continue`}
                </>
              )}
            </button>
            {onSkip && (
              <button
                type="button"
                className="btn"
                onClick={onSkip}
                disabled={saving}
                data-testid="onboarding-skip-btn"
                title="Start using SPRAY.LAND right away and pick a handle later in Profile"
              >
                Skip for now
              </button>
            )}
            {onLogout && (
              <button
                type="button"
                className="btn"
                onClick={onLogout}
                disabled={saving}
                title="Sign out of this account"
              >
                Sign Out
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
