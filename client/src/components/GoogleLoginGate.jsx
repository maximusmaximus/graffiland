import React, { useEffect, useRef, useState } from 'react';
import { api, sanitizeApiErrorMessage, setStoredToken } from '../utils/api.js';
import BrandLogo from './BrandLogo.jsx';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

export default function GoogleLoginGate({
  config,
  onSuccess,
  onClose,
  inline = false,
  backdropClassName = '',
  subtitle = ''
}) {
  const gsiRef = useRef(null);
  const [devEmail, setDevEmail] = useState('artist@graffiland.local');
  const [devName, setDevName] = useState('Street Voxel Artist');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!config?.googleClientId || !gsiRef.current) return;

    let cancelled = false;
    function renderGsi() {
      if (cancelled || !window.google?.accounts?.id || !gsiRef.current) return;
      window.google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: async (response) => {
          setLoading(true);
          setError('');
          try {
            const data = await api.loginWithGoogle({ credential: response.credential });
            setStoredToken(data.token);
            onSuccess(data.user);
          } catch (err) {
            setError(
              sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
                'Sign-in failed. Please try again.'
            );
          } finally {
            setLoading(false);
          }
        }
      });
      gsiRef.current.innerHTML = '';
      window.google.accounts.id.renderButton(gsiRef.current, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'continue_with'
      });
    }

    if (window.google?.accounts?.id) {
      renderGsi();
    } else {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = renderGsi;
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
    };
  }, [config?.googleClientId, onSuccess]);

  async function handleDevGoogleLogin(emailOverride, nameOverride) {
    setLoading(true);
    setError('');
    try {
      const data = await api.loginWithGoogle({
        devProfile: {
          email: emailOverride || devEmail,
          name: nameOverride || devName
        }
      });
      setStoredToken(data.token);
      onSuccess(data.user);
    } catch (err) {
      setError(
        sanitizeApiErrorMessage(err?.message, err?.status || err?.statusCode || 0, err?.data?.code) ||
          'Sign-in failed. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  const card = (
    <div className="modal-card" data-testid="google-login-gate" style={{ maxWidth: 440 }}>
      <div className="modal-header">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <BrandLogo variant="lockup" height={28} />
          <h2 className="modal-title" style={{ fontSize: 16 }}>
            Sign in with Google
            <InfoTip title="Gas-Free Account Wallet">
              SPRAY.LAND uses Google Sign-In exclusively. When you publish 3D art in person, gas is
              sponsored for you and your NFT is minted directly to your account wallet.
            </InfoTip>
          </h2>
        </div>
        {onClose && (
          <button className="btn" onClick={onClose} aria-label="Close">
            <XeroIcon emoji="❌" size={16} />
          </button>
        )}
      </div>

      <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 0, lineHeight: 1.5 }}>
        {subtitle || 'Sign in free to save your art, own your land, and keep everything in your account.'}
      </p>

      {error && (
        <div
          style={{
            background: 'rgba(255,77,109,0.14)',
            border: '1px solid rgba(255,77,109,0.45)',
            borderRadius: 10,
            padding: '10px 12px',
            fontSize: 13,
            color: '#ffb3c1',
            marginBottom: 12
          }}
        >
          <XeroIcon emoji="⚠️" size={16} /> {error}
        </div>
      )}

      {config?.googleClientId ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div ref={gsiRef} />
          {loading && <div className="mono" style={{ fontSize: 12 }}>Verifying Google account...</div>}
        </div>
      ) : config?.allowDevGoogleAuth ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="badge gold" style={{ alignSelf: 'flex-start' }}>
            <XeroIcon emoji="⚙️" size={18} /> Local Google Dev Fallback (set GOOGLE_CLIENT_ID in .env for OAuth)
          </div>
          <div>
            <div className="field-label">
              <span>Google Email</span>
            </div>
            <input
              className="input"
              type="email"
              value={devEmail}
              onChange={(e) => setDevEmail(e.target.value)}
              placeholder="you@gmail.com"
            />
          </div>
          <div>
            <div className="field-label">
              <span>Display Name</span>
            </div>
            <input
              className="input"
              type="text"
              value={devName}
              onChange={(e) => setDevName(e.target.value)}
              placeholder="Your artist name"
            />
          </div>
          <button
            className={`btn btn-primary${loading ? ' is-spray-pending' : ''}`}
            disabled={loading}
            onClick={() => handleDevGoogleLogin()}
          >
            {loading ? (
              <SprayCanPendingLoader size={16} label="Signing in…" />
            ) : (
              <>
                <XeroIcon emoji="🌐" size={18} />
                Continue with Google
              </>
            )}
          </button>
          <button
            className="btn"
            disabled={loading}
            onClick={() => handleDevGoogleLogin('admin@graffiland.local', 'SPRAY.LAND Admin')}
          >
            <XeroIcon emoji="🛡️" size={16} />
            Quick Sign-In as Admin (Dev)
          </button>
        </div>
      ) : (
        <p style={{ color: 'var(--danger)', fontSize: 13 }}>
          Google OAuth Client ID is not configured on the server.
        </p>
      )}
    </div>
  );

  if (inline) return card;

  return (
    <div className={`modal-backdrop${backdropClassName ? ` ${backdropClassName}` : ''}`}>
      {card}
    </div>
  );
}
