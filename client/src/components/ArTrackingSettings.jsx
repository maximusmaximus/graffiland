import React, { useEffect, useRef, useState } from 'react';
import { useArSettings } from '../utils/arSettings.js';
import { triggerHaptic } from '../utils/haptics.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import { isWebXrArSupported } from '../utils/webxrArSession.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * User-configurable AR calibration & 6-DoF ARCore settings displayed inside
 * Profile ⚙️ Settings (and Account Settings). Lets users toggle 6-DoF ARCore
 * tracking and the pre-calibration 6-DoF prompt ON or OFF cleanly.
 */
export default function ArTrackingSettings({
  webxrSupported = null,
  webxrActive = false,
  onEnableWebxr = null,
  onDisableWebxr = null,
  compact = false
}) {
  const { settings, updateSettings } = useArSettings();
  const [detectedSupport, setDetectedSupport] = useState(
    typeof webxrSupported === 'boolean' ? webxrSupported : false
  );
  const [savedNotice, setSavedNotice] = useState('');
  const [xrBusy, setXrBusy] = useState(false);
  const savedTimerRef = useRef(null);

  useEffect(() => {
    if (typeof webxrSupported === 'boolean') {
      setDetectedSupport(webxrSupported);
      return undefined;
    }
    let cancelled = false;
    isWebXrArSupported().then((ok) => {
      if (!cancelled) setDetectedSupport(Boolean(ok));
    });
    return () => {
      cancelled = true;
    };
  }, [webxrSupported]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const flashSaved = (shortLabel, toastMsg) => {
    setSavedNotice(shortLabel);
    notifySettingsSaved(toastMsg);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => {
      setSavedNotice('');
      savedTimerRef.current = null;
    }, 3000);
  };

  const handleToggleWebXr = async () => {
    const nextVal = !settings.useWebXr6Dof;
    updateSettings({ useWebXr6Dof: nextVal });
    flashSaved(
      nextVal ? '6-DoF ON' : '6-DoF OFF',
      nextVal
        ? '6-DoF ARCore calibration enabled.'
        : '6-DoF ARCore disabled — using standard sensor calibration.'
    );
    if (nextVal && detectedSupport && !webxrActive && typeof onEnableWebxr === 'function') {
      setXrBusy(true);
      try {
        await onEnableWebxr({ fromSettings: true });
      } catch {
        // Preference stays saved even if browser declines session start inside modal
      } finally {
        setXrBusy(false);
      }
    } else if (!nextVal && webxrActive && typeof onDisableWebxr === 'function') {
      setXrBusy(true);
      try {
        await onDisableWebxr();
      } catch {
        // ignore stop failure
      } finally {
        setXrBusy(false);
      }
    }
  };

  const handleTogglePreCalPrompt = () => {
    const nextVal = !settings.autoPreCalibrationPrompt;
    updateSettings({ autoPreCalibrationPrompt: nextVal });
    flashSaved(
      nextVal ? 'Prompt ON' : 'Prompt OFF',
      nextVal
        ? 'Fullscreen 6-DoF AR prompt after calibration turned ON.'
        : 'Fullscreen 6-DoF AR prompt after calibration turned OFF.'
    );
  };

  const handleToggleHaptics = () => {
    const nextVal = !settings.hapticsEnabled;
    updateSettings({ hapticsEnabled: nextVal });
    if (nextVal) {
      triggerHaptic('tap', { force: true });
    }
    flashSaved(
      nextVal ? 'Haptics ON' : 'Haptics OFF',
      nextVal
        ? 'Haptic feedback enabled for undo, redo, and drawing actions.'
        : 'Haptic feedback turned OFF.'
    );
  };

  const handleToggleWalkWhilePainting = () => {
    const nextVal = !settings.allowWalkWhilePainting;
    updateSettings({ allowWalkWhilePainting: nextVal });
    flashSaved(
      nextVal ? 'Walk Paint ON' : 'Area Locked',
      nextVal
        ? 'Walk While Painting turned ON for standard (non-WebXR) AR.'
        : 'Painting area locked in place during standard (non-WebXR) AR.'
    );
  };

  const handleToggleCalibrationDiagnostics = () => {
    const nextVal = !settings.shareCalibrationDiagnostics;
    updateSettings({ shareCalibrationDiagnostics: nextVal });
    flashSaved(
      nextVal ? 'Diagnostics ON' : 'Diagnostics OFF',
      nextVal
        ? 'Shared room calibration diagnostics enabled to improve tracking accuracy.'
        : 'Shared room calibration diagnostic image sampling turned OFF.'
    );
  };

  const supportLabel = webxrActive
    ? '6-DoF ARCore Active'
    : detectedSupport
    ? 'Supported on this device'
    : 'Not available on this browser';

  return (
    <div
      className={`unit-setting-card ar-settings-card ${compact ? 'is-compact' : ''}`}
      data-testid="ar-tracking-settings"
      data-webxr-enabled={settings.useWebXr6Dof ? 'true' : 'false'}
      data-webxr-prompt={settings.autoPreCalibrationPrompt ? 'true' : 'false'}
      data-haptics-enabled={settings.hapticsEnabled ? 'true' : 'false'}
      data-walk-paint-enabled={settings.allowWalkWhilePainting ? 'true' : 'false'}
      data-webxr-supported={detectedSupport ? 'true' : 'false'}
    >
      <div className="unit-setting-head">
        <div className="unit-setting-title-wrap">
          <strong className="unit-setting-title">
            <XeroIcon emoji="✨" size={13} /> AR Calibration &amp; 6-DoF ARCore
          </strong>
          <span className="unit-setting-hint" data-testid="ar-settings-device-status">
            {supportLabel}
          </span>
        </div>
        {savedNotice && (
          <span
            className="unit-setting-saved-badge"
            data-testid="ar-settings-saved"
            role="status"
          >
            ✓ {savedNotice}
          </span>
        )}
      </div>

      <div className="ar-settings-toggle-list">
        <div className="ar-settings-toggle-row">
          <div className="ar-settings-toggle-copy">
            <strong>6-DoF ARCore Tracking</strong>
            <span>
              Use hardware 6-DoF ARCore when supported for faster, tighter calibration &amp; world
              lock.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.useWebXr6Dof}
            aria-label="Toggle 6-DoF ARCore Tracking"
            data-testid="setting-toggle-webxr-6dof"
            disabled={xrBusy}
            className={`btn btn-xs ar-setting-switch-btn ${
              settings.useWebXr6Dof ? 'btn-primary is-on' : ''
            }${xrBusy ? ' is-spray-pending' : ''}`}
            onClick={handleToggleWebXr}
          >
            {xrBusy ? (
              <SprayCanPendingLoader size={13} />
            ) : settings.useWebXr6Dof ? (
              'ON'
            ) : (
              'OFF'
            )}
          </button>
        </div>

        <div className="ar-settings-toggle-row">
          <div className="ar-settings-toggle-copy">
            <strong>Fullscreen AR Prompt After Calibration</strong>
            <span>
              Offer to switch to Fullscreen 6-DoF AR right after calibration finishes on supported
              devices.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoPreCalibrationPrompt && settings.useWebXr6Dof}
            aria-label="Toggle Fullscreen AR Prompt After Calibration"
            data-testid="setting-toggle-webxr-prompt"
            disabled={!settings.useWebXr6Dof}
            className={`btn btn-xs ar-setting-switch-btn ${
              settings.useWebXr6Dof && settings.autoPreCalibrationPrompt
                ? 'btn-primary is-on'
                : ''
            }`}
            onClick={handleTogglePreCalPrompt}
          >
            {settings.useWebXr6Dof && settings.autoPreCalibrationPrompt ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="ar-settings-toggle-row">
          <div className="ar-settings-toggle-copy">
            <strong>Haptic Feedback</strong>
            <span>
              Tactile vibration response when undoing, redoing, or locking strokes in AR.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.hapticsEnabled}
            aria-label="Toggle Haptic Feedback"
            data-testid="setting-toggle-haptics"
            className={`btn btn-xs ar-setting-switch-btn ${
              settings.hapticsEnabled ? 'btn-primary is-on' : ''
            }`}
            onClick={handleToggleHaptics}
          >
            {settings.hapticsEnabled ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="ar-settings-toggle-row">
          <div className="ar-settings-toggle-copy">
            <strong>Walk While Painting (Standard AR)</strong>
            <span>
              Off by default so your painting area stays locked. Turn on to track movement with
              camera motion when 6-DoF ARCore isn&apos;t active.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.allowWalkWhilePainting}
            aria-label="Toggle Walk While Painting"
            data-testid="setting-toggle-walk-while-painting"
            className={`btn btn-xs ar-setting-switch-btn ${
              settings.allowWalkWhilePainting ? 'btn-primary is-on' : ''
            }`}
            onClick={handleToggleWalkWhilePainting}
          >
            {settings.allowWalkWhilePainting ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="ar-settings-toggle-row">
          <div className="ar-settings-toggle-copy">
            <strong>Shared Room Calibration Diagnostics</strong>
            <span>
              Contributes room corners, floor angles, and occasional low-res calibration diagnostic
              frames (admin-only, never public) to sharpen AR tracking for everyone in the same
              space.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.shareCalibrationDiagnostics}
            aria-label="Toggle Shared Room Calibration Diagnostics"
            data-testid="setting-toggle-calibration-diagnostics"
            className={`btn btn-xs ar-setting-switch-btn ${
              settings.shareCalibrationDiagnostics ? 'btn-primary is-on' : ''
            }`}
            onClick={handleToggleCalibrationDiagnostics}
          >
            {settings.shareCalibrationDiagnostics ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
    </div>
  );
}
