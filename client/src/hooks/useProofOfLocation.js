import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  detectBrowserAltitudeDatum,
  normalizeAltitudeToMsl
} from '../../../shared/altitudeDatum.mjs';
import { api } from '../utils/api.js';
import {
  CALIBRATION_MIN_SECTORS,
  buildCalibrationLossDetails,
  createCalibrationHealthState,
  createCalibrationProgressMonitorState,
  evaluateCalibrationReadiness,
  isCameraSceneTooDark,
  isSessionOrbRelockMatch,
  resolveRelativeOrbBucket,
  stepCalibrationHealthMonitor,
  stepCalibrationProgressMonitor
} from '../utils/arCalibrationManager.js';
import { extractPoseFromSensors } from '../utils/overlayCalibrationCollector.js';
import {
  acquireRearCameraStream,
  flushVideoElement,
  getRetryBackoffMs,
  getWatchdogCooldownMs,
  inspectCameraFeedHealth,
  isAutoplayBlockedError,
  isPermissionDeniedError,
  isTransientHardwareError,
  resumeVideoElementPlayback,
  stopMediaStreamTracks
} from '../utils/cameraRecovery.js';
import {
  describeCameraError,
  describeGeolocationError,
  describeHttpsRequiredError,
  describeMotionError
} from '../utils/permissionMessages.js';
import { tryLockPortraitOrientation } from '../utils/mobilePortraitLock.js';
import { OrbLandmarkTracker } from '../utils/orbTracker.js';
import { computeTrueNorthOrbYawErrorRad } from '../utils/orbMatcher.js';
import { isWebAuthnSupported, registerHardwarePasskey } from '../utils/passkeyClient.js';
import {
  ArOrientationFusion,
  ArPositionKalmanFilter
} from '../utils/arSensorFusion.js';
import { ArSpatialDrawTracker } from '../utils/arSpatialDrawTracker.js';
import { isWebXrArSupported } from '../utils/webxrArSession.js';
import {
  encodeCoarseGeohash6,
  registerCalibrationAbandonmentProvider,
  trackTelemetryEvent
} from '../utils/clientTelemetry.js';
import { ProofOfLocationTracker } from '../components/ProofOfLocation.js';
import { computeSolarLightVector } from '../components/VoxelEngine3D.js';
import { triggerHaptic } from '../utils/haptics.js';
import { VEHICLE_AR_REFRESH_COOLDOWN_MS } from '../utils/vehicleArMode.js';

/**
 * Manages mobile camera feed (with disconnect/reconnect, background/foreground,
 * track-ended, and frozen-frame auto-recovery), GPS watch, iOS/Android DeviceOrientation
 * (with graceful touch-drag fallback when gyro is denied), Proof-of-Location coverage,
 * WebXR probe, ORB keyframes, and WebAuthn biometric passkey status.
 */
export function useProofOfLocation({
  user,
  dirLightRef,
  onLocationUpdate,
  onCameraRefreshed = null,
  onNetworkReconnect = null,
  mappingPausedRef = null,
  cameraSuspendedRef = null,
  backgroundCalibrationActiveRef = null,
  overlayCalibrationActiveRef = null,
  walkingApproachRef = null,
  vehicleArModeRef = null,
  calibrationPausedRef = null,
  sensorsDeferred = false
}) {
  const videoRef = useRef(null);
  const polRef = useRef(new ProofOfLocationTracker());
  const orbTrackerRef = useRef(new OrbLandmarkTracker());
  const orbKeyframesRef = useRef(new Map());
  const orbPackCacheRef = useRef(new Map());
  const latestOrbProofRef = useRef(null);

  const rawOrientationRef = useRef(null);
  const yawOffsetRef = useRef(0);
  const draftYawOffsetRef = useRef(0);
  const orientationFusionRef = useRef(new ArOrientationFusion());
  const positionFilterRef = useRef(new ArPositionKalmanFilter());
  const spatialDrawTrackerRef = useRef(new ArSpatialDrawTracker());
  const orientationDetachRef = useRef(null);
  const webxrActiveRef = useRef(false);
  const webxrStartingRef = useRef(false);
  const fallbackEulerRef = useRef({ yaw: 0, pitch: 0 });
  const cameraStreamRef = useRef(null);
  const locationRef = useRef(null);
  const cameraReadyRef = useRef(false);
  const onLocationUpdateRef = useRef(onLocationUpdate);
  const onCameraRefreshedRef = useRef(onCameraRefreshed);
  const onNetworkReconnectRef = useRef(onNetworkReconnect);
  const mappingPausedBridgeRef = useRef(mappingPausedRef);
  const cameraSuspendedBridgeRef = useRef(cameraSuspendedRef);
  const backgroundCalBridgeRef = useRef(backgroundCalibrationActiveRef);
  const overlayCalBridgeRef = useRef(overlayCalibrationActiveRef);
  const walkingApproachBridgeRef = useRef(walkingApproachRef);
  const calibrationPausedBridgeRef = useRef(calibrationPausedRef);

  const cameraOpIdRef = useRef(0);
  const unmountedRef = useRef(false);
  const tearingDownCameraRef = useRef(false);
  const inFlightCameraRef = useRef(null);
  const lastRefreshStartAtRef = useRef(0);
  const streamStartedAtRef = useRef(0);
  const trackMutedSinceRef = useRef(0);
  const trackCleanupRef = useRef(null);
  const videoCleanupRef = useRef(null);
  const boundVideoElRef = useRef(null);
  const gestureResumeCleanupRef = useRef(null);
  const rvfcCleanupRef = useRef(null);
  const rvfcFrameCountRef = useRef(0);
  const healthSampleRef = useRef(null);
  const cameraRetryTimerRef = useRef(null);
  const cameraRetryAttemptRef = useRef(0);
  const watchdogRestartCountRef = useRef(0);
  const lastWatchdogRestartAtRef = useRef(0);
  const permissionBlockedRef = useRef(false);
  const needsRefreshOnVisibleRef = useRef(false);
  const wasHiddenRef = useRef(false);
  const wasOfflineRef = useRef(false);
  const hasEverStartedCameraRef = useRef(false);
  const refreshCameraRef = useRef(null);
  const ensureCameraLiveRef = useRef(null);
  const refreshLocationNowRef = useRef(null);
  const lastManualGpsRefreshAtRef = useRef(0);

  useEffect(() => {
    onLocationUpdateRef.current = onLocationUpdate;
    onCameraRefreshedRef.current = onCameraRefreshed;
    onNetworkReconnectRef.current = onNetworkReconnect;
    mappingPausedBridgeRef.current = mappingPausedRef;
    cameraSuspendedBridgeRef.current = cameraSuspendedRef;
    backgroundCalBridgeRef.current = backgroundCalibrationActiveRef;
    overlayCalBridgeRef.current = overlayCalibrationActiveRef;
    walkingApproachBridgeRef.current = walkingApproachRef;
    calibrationPausedBridgeRef.current = calibrationPausedRef;
  }, [
    onLocationUpdate,
    onCameraRefreshed,
    onNetworkReconnect,
    mappingPausedRef,
    cameraSuspendedRef,
    backgroundCalibrationActiveRef,
    overlayCalibrationActiveRef,
    walkingApproachRef,
    calibrationPausedRef
  ]);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraRecovering, setCameraRecovering] = useState(false);
  const [cameraPermission, setCameraPermission] = useState('prompt');
  const [motionPermission, setMotionPermission] = useState('prompt');
  const [locationPermission, setLocationPermission] = useState('prompt');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );
  const [sensorBanner, setSensorBanner] = useState('');
  const [needsGyroTap, setNeedsGyroTap] = useState(false);
  const [gyroFallbackActive, setGyroFallbackActive] = useState(false);
  const sensorsDeferredRef = useRef(Boolean(sensorsDeferred));
  sensorsDeferredRef.current = Boolean(sensorsDeferred);
  const gyroFallbackProbeTimerRef = useRef(null);
  const [location, setLocation] = useState(null);
  const [polStats, setPolStats] = useState({ frames: 0, gyro: 0, flow: 0 });
  const [sceneScan, setSceneScan] = useState({
    coveragePct: 0,
    scannedCount: 0,
    targetCount: CALIBRATION_MIN_SECTORS,
    sectors: Array(12).fill(false),
    cursorX: 0.5,
    cursorY: 0.5,
    relYaw: 0,
    optimal: false,
    precisionMeters: 2.4,
    hint: 'Pan phone slowly around your space'
  });
  const [scanBoxCollapsed, setScanBoxCollapsed] = useState(false);
  const [unmappedGrid, setUnmappedGrid] = useState(() => Array(48).fill(false));
  const [orbStatus, setOrbStatus] = useState({
    keyframes: 0,
    features: 0,
    relocalizedInliers: 0,
    reprojErrPx: null,
    engine: 'Gyro+ORB'
  });
  const [mappingRestartPrompt, setMappingRestartPrompt] = useState(null);
  const [calibrationState, setCalibrationState] = useState('calibrating'); // 'calibrating' | 'relocalizing' | 'calibrated' | 'lost'
  const [calibrationLoss, setCalibrationLoss] = useState(null);
  const [calibrationJustLocked, setCalibrationJustLocked] = useState(false);
  const [calibrationStartedAt, setCalibrationStartedAt] = useState(() => Date.now());
  const [calibrationElapsedTick, setCalibrationElapsedTick] = useState(0);
  const [calibrationDismissedReason, setCalibrationDismissedReason] = useState('');
  const [calibrationTooDarkEvent, setCalibrationTooDarkEvent] = useState(null);
  const [calibrationStuckEvent, setCalibrationStuckEvent] = useState(null);
  const [calibrationStuckHint, setCalibrationStuckHint] = useState(false);
  const [passkeyCount, setPasskeyCount] = useState(0);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [webxrSupported, setWebxrSupported] = useState(false);
  const [webxrActive, setWebxrActive] = useState(false);
  const [sensorStatus, setSensorStatus] = useState(() => ({
    ...orientationFusionRef.current.getSensorQuality(),
    gpsInterference: false,
    gpsInterferenceReason: '',
    rawGpsAccuracyM: null,
    recoilRejectedCount: 0,
    trackingInterference: { active: false, kind: '', label: '', reason: '' }
  }));
  const lastDriftTelemetryAtRef = useRef(0);
  const lastDriftTelemetryKeyRef = useRef('');
  const lastAppliedDerivedCourseTsRef = useRef(0);
  const interferenceEventsCountRef = useRef(0);
  const interferenceStartedAtRef = useRef(0);
  const wasTrackingInterferenceRef = useRef(false);
  const vehicleArModeBridgeRef = useRef(vehicleArModeRef);
  vehicleArModeBridgeRef.current = vehicleArModeRef;

  const lastUnmappedMaskRef = useRef('');
  const mappingCompletedNoticeShownRef = useRef(false);
  const mappingRestartPromptRef = useRef(null);
  const calibrationStateRef = useRef('calibrating');
  const calibrationHealthRef = useRef(createCalibrationHealthState());
  const calibrationProgressMonitorRef = useRef(createCalibrationProgressMonitorState());
  const calibrationDismissedReasonRef = useRef('');
  const calibrationReadinessRef = useRef(null);
  const cameraPermissionRef = useRef('prompt');
  const motionPermissionRef = useRef('prompt');
  cameraPermissionRef.current = cameraPermission;
  motionPermissionRef.current = motionPermission;
  const calibratedAnchorLocRef = useRef(null);
  const lastOrientationEventTsRef = useRef(0);
  const hasOrientationHardwareRef = useRef(false);
  const lastLocationTsRef = useRef(0);
  const orbRelockBusyRef = useRef(false);
  const justLockedTimerRef = useRef(null);
  const leaveCheckpointRef = useRef(null);
  const pendingReturnCheckRef = useRef(false);
  const notifyMappingViewLeftRef = useRef(null);
  const notifyMappingViewReturnedRef = useRef(null);
  const lastScanUiRef = useRef({
    coveragePct: -1,
    scannedCount: -1,
    optimal: false,
    cursorX: -1,
    cursorY: -1,
    hint: ''
  });

  useEffect(() => {
    mappingRestartPromptRef.current = mappingRestartPrompt;
  }, [mappingRestartPrompt]);

  const prevTelemetryCalStateRef = useRef('init');
  const everCalibratedTelemetryRef = useRef(false);
  const calTelemetryStartRef = useRef(Date.now());

  useEffect(() => {
    calibrationStateRef.current = calibrationState;
    const prevState = prevTelemetryCalStateRef.current;
    if (prevState !== calibrationState) {
      prevTelemetryCalStateRef.current = calibrationState;
      const nowMs = Date.now();
      if (calibrationState === 'calibrating') {
        calTelemetryStartRef.current = nowMs;
      }
      if (calibrationState === 'calibrated') {
        everCalibratedTelemetryRef.current = true;
      }
      const elapsedMs = Math.max(0, nowMs - (calTelemetryStartRef.current || nowMs));
      const readiness = calibrationReadinessRef.current;
      trackTelemetryEvent('calibration_stage_change', {
        from_state: prevState,
        to_state: calibrationState,
        elapsed_ms: elapsedMs,
        orb_keyframes: orbKeyframesRef.current?.size || 0,
        avg_luminance: Math.round(
          Number(polRef.current?.meanLuminance ?? polRef.current?.horizonLuminance ?? 0)
        ),
        gps_accuracy_m: Number.isFinite(Number(locationRef.current?.accuracy))
          ? Math.round(Number(locationRef.current.accuracy) * 10) / 10
          : -1,
        webxr_active: Boolean(webxrActiveRef.current),
        blocking_sensor: readiness?.blockingStep || ''
      });
    }
  }, [calibrationState]);

  useEffect(() => {
    return registerCalibrationAbandonmentProvider(() => {
      if (everCalibratedTelemetryRef.current || calibrationStateRef.current === 'calibrated') {
        return { abandoned: false };
      }
      const dismissed = calibrationDismissedReasonRef.current;
      const camPerm = cameraPermissionRef.current;
      const motPerm = motionPermissionRef.current;
      const readiness = calibrationReadinessRef.current;
      let blockingSensor = 'scan_incomplete';
      if (dismissed === 'too_dark') blockingSensor = 'low_light';
      else if (camPerm === 'denied') blockingSensor = 'camera_denied';
      else if (motPerm === 'denied') blockingSensor = 'motion_denied';
      else if (/no (rear )?camera|camera not found/i.test(String(sensorBanner || ''))) {
        blockingSensor = 'no_rear_camera';
      } else if (readiness?.blockingStep) {
        blockingSensor = String(readiness.blockingStep);
      }
      return {
        abandoned: true,
        props: {
          last_state: calibrationStateRef.current || 'calibrating',
          total_wait_ms: Math.max(0, Date.now() - (calTelemetryStartRef.current || Date.now())),
          blocking_sensor: blockingSensor,
          orb_keyframes: orbKeyframesRef.current?.size || 0,
          avg_luminance: Math.round(
            Number(polRef.current?.meanLuminance ?? polRef.current?.horizonLuminance ?? 0)
          )
        }
      };
    });
  }, [sensorBanner]);

  useEffect(() => {
    return () => {
      if (justLockedTimerRef.current) {
        clearTimeout(justLockedTimerRef.current);
        justLockedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    cameraReadyRef.current = cameraReady;
  }, [cameraReady]);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  const refreshLocationNow = useCallback(({ notifyNearby = false, force = false } = {}) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation?.getCurrentPosition) {
      return;
    }
    const now = Date.now();
    if (!force && now - lastManualGpsRefreshAtRef.current < 4000) {
      return;
    }
    lastManualGpsRefreshAtRef.current = now;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (unmountedRef.current) return;
        setLocationPermission('granted');
        polRef.current.recordGps(pos);
        orientationFusionRef.current.setLocation(pos.coords.latitude, pos.coords.longitude);
        const kalmanLoc = positionFilterRef.current.updateGps(pos);
        const altitudeDatum = detectBrowserAltitudeDatum();
        const rawAltNorm = normalizeAltitudeToMsl({
          altitude: pos.coords.altitude,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          datum: altitudeDatum
        });
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          altitude: pos.coords.altitude,
          altitudeAccuracy: pos.coords.altitudeAccuracy,
          altitudeDatum: rawAltNorm.datum,
          altitudeMsl: rawAltNorm.altitudeMslM,
          altitudeMslNormalized: rawAltNorm.normalized,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        };
        const polRefined = polRef.current.getRefinedLocation(loc) || loc;
        const mergedAlt = kalmanLoc ? kalmanLoc.altitude ?? polRefined.altitude : polRefined.altitude;
        const mergedAltAcc = kalmanLoc
          ? kalmanLoc.altitudeAccuracy ?? polRefined.altitudeAccuracy ?? pos.coords.altitudeAccuracy
          : polRefined.altitudeAccuracy ?? pos.coords.altitudeAccuracy;
        const mergedLat = kalmanLoc ? kalmanLoc.lat : polRefined.lat;
        const mergedLng = kalmanLoc ? kalmanLoc.lng : polRefined.lng;
        const mergedAltNorm = normalizeAltitudeToMsl({
          altitude: mergedAlt,
          lat: mergedLat,
          lng: mergedLng,
          datum: altitudeDatum
        });
        const refined = kalmanLoc
          ? {
              ...polRefined,
              lat: kalmanLoc.lat,
              lng: kalmanLoc.lng,
              accuracy: kalmanLoc.accuracy,
              rawAccuracy: pos.coords.accuracy,
              gpsInterference: Boolean(kalmanLoc.gpsInterference),
              recoilRejectedCount: kalmanLoc.recoilRejectedCount || 0,
              altitude: mergedAlt,
              altitudeAccuracy: mergedAltAcc,
              altitudeDatum: mergedAltNorm.datum,
              altitudeMsl: mergedAltNorm.altitudeMslM,
              altitudeMslNormalized: mergedAltNorm.normalized,
              speed: kalmanLoc.speed,
              rawSpeed: pos.coords.speed
            }
          : {
              ...polRefined,
              rawAccuracy: pos.coords.accuracy,
              gpsInterference: false,
              recoilRejectedCount: 0,
              altitudeAccuracy: mergedAltAcc,
              altitudeDatum: mergedAltNorm.datum,
              altitudeMsl: mergedAltNorm.altitudeMslM,
              altitudeMslNormalized: mergedAltNorm.normalized,
              rawSpeed: pos.coords.speed
            };
        setLocation(refined);
        locationRef.current = refined;
        lastLocationTsRef.current = Date.now();
        setSensorBanner((prev) =>
          prev && /location|gps/i.test(prev) ? '' : prev
        );
        if (notifyNearby) {
          onLocationUpdateRef.current?.(loc, refined);
        }
      },
      (err) => {
        if (!unmountedRef.current) {
          if (err && Number(err.code) === 1) {
            setLocationPermission('denied');
          }
          if (!locationRef.current) {
            setSensorBanner(describeGeolocationError(err));
          }
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }
    );
  }, []);
  refreshLocationNowRef.current = refreshLocationNow;

  // Never forcibly hijack mobile browsers into DOM requestFullscreen() on routine AR taps:
  // Android Chrome / Chromium frequently locks or pauses hardware <video> camera surfaces
  // and drops pointer capture during DOM fullscreen transitions. Keep portrait orientation
  // synced safely and recover the camera cleanly whenever the user enters/exits browser fullscreen.
  const enterFullscreen = useCallback(() => {
    tryLockPortraitOrientation();
  }, []);

  const clearRetryTimer = useCallback(() => {
    if (cameraRetryTimerRef.current) {
      clearTimeout(cameraRetryTimerRef.current);
      cameraRetryTimerRef.current = null;
    }
  }, []);

  const clearGestureResume = useCallback(() => {
    if (gestureResumeCleanupRef.current) {
      gestureResumeCleanupRef.current();
      gestureResumeCleanupRef.current = null;
    }
  }, []);

  const clearRvfcWatcher = useCallback(() => {
    if (rvfcCleanupRef.current) {
      rvfcCleanupRef.current();
      rvfcCleanupRef.current = null;
    }
  }, []);

  const detachTrackListeners = useCallback(() => {
    if (trackCleanupRef.current) {
      trackCleanupRef.current();
      trackCleanupRef.current = null;
    }
  }, []);

  const detachVideoListeners = useCallback(() => {
    if (videoCleanupRef.current) {
      videoCleanupRef.current();
      videoCleanupRef.current = null;
      boundVideoElRef.current = null;
    }
  }, []);

  const startRvfcWatcher = useCallback(
    (videoEl) => {
      clearRvfcWatcher();
      if (!videoEl || typeof videoEl.requestVideoFrameCallback !== 'function') return;
      let cancelled = false;
      let handle = 0;
      const onFrame = () => {
        if (cancelled || unmountedRef.current) return;
        rvfcFrameCountRef.current += 1;
        watchdogRestartCountRef.current = 0;
        try {
          handle = videoEl.requestVideoFrameCallback(onFrame);
        } catch {
          // ignore if video was torn down
        }
      };
      try {
        handle = videoEl.requestVideoFrameCallback(onFrame);
      } catch {
        return;
      }
      rvfcCleanupRef.current = () => {
        cancelled = true;
        if (handle && typeof videoEl.cancelVideoFrameCallback === 'function') {
          try {
            videoEl.cancelVideoFrameCallback(handle);
          } catch {
            // ignore
          }
        }
      };
    },
    [clearRvfcWatcher]
  );

  const bindGesturePlayResume = useCallback(
    (videoEl) => {
      clearGestureResume();
      if (!videoEl || typeof window === 'undefined') return;
      const onGesture = () => {
        clearGestureResume();
        if (unmountedRef.current) return;
        const activeVideo = videoRef.current || videoEl;
        if (!activeVideo) return;
        if (cameraStreamRef.current && activeVideo.srcObject !== cameraStreamRef.current) {
          activeVideo.srcObject = cameraStreamRef.current;
        }
        const playPromise = typeof activeVideo.play === 'function' ? activeVideo.play() : null;
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              if (!unmountedRef.current) {
                setCameraReady(true);
                cameraReadyRef.current = true;
                setSensorBanner('');
              }
            })
            .catch(() => {
              refreshCameraRef.current?.({ reason: 'gesture_resume', force: true });
            });
        }
      };
      window.addEventListener('pointerdown', onGesture, { passive: true, once: true });
      window.addEventListener('touchstart', onGesture, { passive: true, once: true });
      window.addEventListener('click', onGesture, { passive: true, once: true });
      gestureResumeCleanupRef.current = () => {
        window.removeEventListener('pointerdown', onGesture);
        window.removeEventListener('touchstart', onGesture);
        window.removeEventListener('click', onGesture);
      };
    },
    [clearGestureResume]
  );

  const attachVideoListeners = useCallback(
    (videoEl) => {
      if (!videoEl || boundVideoElRef.current === videoEl) return;
      detachVideoListeners();
      boundVideoElRef.current = videoEl;

      const onPlaying = () => {
        if (unmountedRef.current || tearingDownCameraRef.current) return;
        if (cameraStreamRef.current) {
          setCameraReady(true);
          cameraReadyRef.current = true;
          setCameraRecovering(false);
          setSensorBanner((prev) =>
            prev === 'Reconnecting camera…' || prev.includes('Camera') ? '' : prev
          );
        }
      };

      const onPause = () => {
        if (unmountedRef.current || tearingDownCameraRef.current) return;
        if (cameraSuspendedBridgeRef.current?.current) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          needsRefreshOnVisibleRef.current = true;
          return;
        }
        if (!cameraStreamRef.current) return;
        const live = cameraStreamRef.current
          .getVideoTracks?.()
          .some((t) => t?.readyState === 'live');
        if (!live) {
          refreshCameraRef.current?.({ reason: 'video_pause_dead_track', force: true });
          return;
        }
        const p = typeof videoEl.play === 'function' ? videoEl.play() : null;
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (isAutoplayBlockedError(err)) {
              bindGesturePlayResume(videoEl);
            } else {
              refreshCameraRef.current?.({ reason: 'video_pause_recovery', force: true });
            }
          });
        }
      };

      const onStalledOrError = (ev) => {
        if (unmountedRef.current || tearingDownCameraRef.current) return;
        if (cameraSuspendedBridgeRef.current?.current) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          needsRefreshOnVisibleRef.current = true;
          return;
        }
        if (!cameraStreamRef.current) return;
        refreshCameraRef.current?.({
          reason: `video_${ev?.type || 'stalled'}`,
          force: true
        });
      };

      videoEl.addEventListener('playing', onPlaying);
      videoEl.addEventListener('loadeddata', onPlaying);
      videoEl.addEventListener('pause', onPause);
      videoEl.addEventListener('stalled', onStalledOrError);
      videoEl.addEventListener('emptied', onStalledOrError);
      videoEl.addEventListener('error', onStalledOrError);
      videoEl.addEventListener('abort', onStalledOrError);

      videoCleanupRef.current = () => {
        videoEl.removeEventListener('playing', onPlaying);
        videoEl.removeEventListener('loadeddata', onPlaying);
        videoEl.removeEventListener('pause', onPause);
        videoEl.removeEventListener('stalled', onStalledOrError);
        videoEl.removeEventListener('emptied', onStalledOrError);
        videoEl.removeEventListener('error', onStalledOrError);
        videoEl.removeEventListener('abort', onStalledOrError);
      };
    },
    [bindGesturePlayResume, detachVideoListeners]
  );

  const attachTrackListeners = useCallback(
    (stream) => {
      detachTrackListeners();
      const tracks = typeof stream?.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
      if (!tracks.length) return;

      const cleanups = [];
      for (const track of tracks) {
        if (!track || typeof track.addEventListener !== 'function') continue;

        const onEnded = () => {
          if (
            unmountedRef.current ||
            tearingDownCameraRef.current ||
            cameraStreamRef.current !== stream
          ) {
            return;
          }
          setCameraReady(false);
          cameraReadyRef.current = false;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            needsRefreshOnVisibleRef.current = true;
            return;
          }
          refreshCameraRef.current?.({ reason: 'track_ended', force: true });
        };

        const onMute = () => {
          if (
            unmountedRef.current ||
            tearingDownCameraRef.current ||
            cameraStreamRef.current !== stream
          ) {
            return;
          }
          if (!trackMutedSinceRef.current) {
            trackMutedSinceRef.current = Date.now();
          }
        };

        const onUnmute = () => {
          if (unmountedRef.current || cameraStreamRef.current !== stream) return;
          trackMutedSinceRef.current = 0;
          const videoEl = videoRef.current;
          if (videoEl && videoEl.paused && typeof videoEl.play === 'function') {
            videoEl.play().catch(() => {});
          }
        };

        track.addEventListener('ended', onEnded);
        track.addEventListener('mute', onMute);
        track.addEventListener('unmute', onUnmute);
        cleanups.push(() => {
          track.removeEventListener('ended', onEnded);
          track.removeEventListener('mute', onMute);
          track.removeEventListener('unmute', onUnmute);
        });
      }

      trackCleanupRef.current = () => {
        for (const fn of cleanups) fn();
      };
    },
    [detachTrackListeners]
  );

  const refreshCamera = useCallback(
    async ({ reason = 'manual', force = false, isWatchdog = false } = {}) => {
      if (unmountedRef.current) return false;
      // While WebXR immersive-ar owns (or is acquiring) the hardware rear camera, never fight ARCore with getUserMedia
      if (
        (webxrActiveRef.current || webxrStartingRef.current) &&
        reason !== 'webxr_ended' &&
        reason !== 'webxr_start_failed'
      ) {
        setCameraReady(true);
        cameraReadyRef.current = true;
        setCameraRecovering(false);
        return true;
      }

      if (cameraSuspendedBridgeRef.current?.current && reason !== 'manual') {
        return false;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setSensorBanner(describeHttpsRequiredError());
        return false;
      }

      if (reason === 'manual') {
        permissionBlockedRef.current = false;
        cameraRetryAttemptRef.current = 0;
        watchdogRestartCountRef.current = 0;
      }

      if (permissionBlockedRef.current && reason !== 'manual') {
        try {
          const perm = await navigator.permissions?.query?.({ name: 'camera' });
          if (perm?.state === 'granted') {
            permissionBlockedRef.current = false;
          } else {
            return false;
          }
        } catch {
          return false;
        }
      }

      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden' &&
        reason !== 'manual'
      ) {
        needsRefreshOnVisibleRef.current = true;
        return false;
      }

      if (inFlightCameraRef.current) {
        const elapsed = Date.now() - lastRefreshStartAtRef.current;
        if (!force || (reason !== 'manual' && elapsed < 280)) {
          return inFlightCameraRef.current;
        }
      }

      clearRetryTimer();
      clearGestureResume();
      clearRvfcWatcher();

      const opId = ++cameraOpIdRef.current;
      lastRefreshStartAtRef.current = Date.now();

      if (hasEverStartedCameraRef.current && reason !== 'initial') {
        setCameraRecovering(true);
      }

      const task = (async () => {
        try {
          tearingDownCameraRef.current = true;
          detachTrackListeners();
          const oldStream = cameraStreamRef.current;
          cameraStreamRef.current = null;
          const videoElBefore = videoRef.current;
          const attachedStream = videoElBefore?.srcObject || null;
          stopMediaStreamTracks(oldStream);
          if (attachedStream && attachedStream !== oldStream) {
            stopMediaStreamTracks(attachedStream);
          }
          flushVideoElement(videoElBefore);
          tearingDownCameraRef.current = false;

          const stream = await acquireRearCameraStream(navigator.mediaDevices);

          if (unmountedRef.current || opId !== cameraOpIdRef.current) {
            stopMediaStreamTracks(stream);
            return false;
          }

          const startedAt = Date.now();
          cameraStreamRef.current = stream;
          hasEverStartedCameraRef.current = true;
          streamStartedAtRef.current = startedAt;
          trackMutedSinceRef.current = 0;
          rvfcFrameCountRef.current = 0;
          healthSampleRef.current = {
            currentTime: 0,
            totalFrames: 0,
            rvfcFrameCount: 0,
            videoWidth: 0,
            videoHeight: 0,
            lastProgressAt: startedAt
          };
          cameraRetryAttemptRef.current = 0;
          permissionBlockedRef.current = false;
          needsRefreshOnVisibleRef.current = false;

          attachTrackListeners(stream);

          const videoEl = videoRef.current;
          if (videoEl) {
            attachVideoListeners(videoEl);
            videoEl.playsInline = true;
            videoEl.muted = true;
            videoEl.autoplay = true;
            videoEl.srcObject = stream;
            try {
              if (typeof videoEl.play === 'function') {
                await videoEl.play();
              }
            } catch (playErr) {
              if (isAutoplayBlockedError(playErr)) {
                bindGesturePlayResume(videoEl);
              }
            }
            if (unmountedRef.current || opId !== cameraOpIdRef.current) {
              return false;
            }
            startRvfcWatcher(videoEl);
            setCameraReady(true);
            cameraReadyRef.current = true;
            setCameraPermission('granted');
            setSensorBanner('');
            onCameraRefreshedRef.current?.({ reason, isWatchdog });
          }
          return true;
        } catch (err) {
          tearingDownCameraRef.current = false;
          if (unmountedRef.current || opId !== cameraOpIdRef.current) {
            return false;
          }
          setCameraReady(false);
          cameraReadyRef.current = false;

          if (isPermissionDeniedError(err)) {
            permissionBlockedRef.current = true;
            setCameraPermission('denied');
            setSensorBanner(describeCameraError(err));
          } else if (isTransientHardwareError(err)) {
            const backoff = getRetryBackoffMs(cameraRetryAttemptRef.current);
            if (backoff !== null) {
              cameraRetryAttemptRef.current += 1;
              setSensorBanner('Reconnecting camera…');
              cameraRetryTimerRef.current = setTimeout(() => {
                cameraRetryTimerRef.current = null;
                refreshCameraRef.current?.({ reason: 'hardware_retry', force: true });
              }, backoff);
            } else {
              setSensorBanner(describeCameraError(err));
            }
          } else {
            setSensorBanner(describeCameraError(err));
          }
          return false;
        } finally {
          tearingDownCameraRef.current = false;
          if (opId === cameraOpIdRef.current) {
            inFlightCameraRef.current = null;
            setCameraRecovering(false);
          }
        }
      })();

      inFlightCameraRef.current = task;
      return task;
    },
    [
      attachTrackListeners,
      attachVideoListeners,
      bindGesturePlayResume,
      clearGestureResume,
      clearRetryTimer,
      clearRvfcWatcher,
      detachTrackListeners,
      startRvfcWatcher
    ]
  );

  refreshCameraRef.current = refreshCamera;

  const ensureCameraLive = useCallback(
    async ({ reason = 'health_check', allowRestart = true } = {}) => {
      if (unmountedRef.current || inFlightCameraRef.current) return false;
      if (webxrActiveRef.current || webxrStartingRef.current) {
        if (!cameraReadyRef.current) {
          setCameraReady(true);
          cameraReadyRef.current = true;
        }
        return true;
      }
      if (cameraSuspendedBridgeRef.current?.current) return false;
      if (permissionBlockedRef.current) return false;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
      if (!navigator.mediaDevices?.getUserMedia) return false;

      const now = Date.now();
      const videoEl = videoRef.current;
      const stream = cameraStreamRef.current;

      const health = inspectCameraFeedHealth(videoEl, stream, healthSampleRef.current, now, {
        streamStartedAt: streamStartedAtRef.current,
        mutedSince: trackMutedSinceRef.current,
        rvfcFrameCount: rvfcFrameCountRef.current
      });
      healthSampleRef.current = health.nextSample;

      if (health.frameAdvanced) {
        watchdogRestartCountRef.current = 0;
      }

      if (health.healthy) {
        if (videoEl) {
          attachVideoListeners(videoEl);
        }
        if (!cameraReadyRef.current && videoEl && videoEl.readyState >= 2) {
          setCameraReady(true);
          cameraReadyRef.current = true;
        }
        return true;
      }

      if (health.action === 'reattach' && videoEl && stream) {
        attachVideoListeners(videoEl);
        videoEl.playsInline = true;
        videoEl.muted = true;
        videoEl.autoplay = true;
        videoEl.srcObject = stream;
        try {
          if (typeof videoEl.play === 'function') {
            await videoEl.play();
          }
          startRvfcWatcher(videoEl);
          setCameraReady(true);
          cameraReadyRef.current = true;
          return true;
        } catch (playErr) {
          if (isAutoplayBlockedError(playErr)) {
            bindGesturePlayResume(videoEl);
            return false;
          }
        }
      }

      if (health.action === 'play' && videoEl) {
        try {
          if (typeof videoEl.play === 'function') {
            await videoEl.play();
          }
          if (!videoEl.paused) {
            setCameraReady(true);
            cameraReadyRef.current = true;
            return true;
          }
        } catch (playErr) {
          if (isAutoplayBlockedError(playErr)) {
            bindGesturePlayResume(videoEl);
            return false;
          }
        }
      }

      if (!allowRestart) return false;

      if (reason === 'watchdog') {
        const cooldown = getWatchdogCooldownMs(watchdogRestartCountRef.current);
        if (now - lastWatchdogRestartAtRef.current < cooldown) {
          return false;
        }
        watchdogRestartCountRef.current += 1;
        lastWatchdogRestartAtRef.current = now;
      }

      return refreshCamera({
        reason: health.reason || reason,
        force: true,
        isWatchdog: reason === 'watchdog'
      });
    },
    [attachVideoListeners, bindGesturePlayResume, refreshCamera, startRvfcWatcher]
  );

  ensureCameraLiveRef.current = ensureCameraLive;

  const reattachVideoStream = useCallback(() => {
    if (unmountedRef.current) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;
    attachVideoListeners(videoEl);
    const stream = cameraStreamRef.current;
    const hasLiveTrack = Boolean(
      stream?.getVideoTracks?.().some((t) => t?.readyState === 'live')
    );
    if (stream && hasLiveTrack) {
      if (videoEl.srcObject !== stream) {
        videoEl.playsInline = true;
        videoEl.muted = true;
        videoEl.autoplay = true;
        videoEl.srcObject = stream;
      }
      if (typeof videoEl.play === 'function') {
        videoEl.play().catch((err) => {
          if (isAutoplayBlockedError(err)) {
            bindGesturePlayResume(videoEl);
          } else {
            refreshCameraRef.current?.({ reason: 'video_remount', force: true });
          }
        });
      }
      startRvfcWatcher(videoEl);
    } else if (hasEverStartedCameraRef.current && !inFlightCameraRef.current) {
      refreshCameraRef.current?.({ reason: 'video_remount', force: true });
    }
  }, [attachVideoListeners, bindGesturePlayResume, startRvfcWatcher]);

  const initCamera = useCallback(
    () => refreshCamera({ reason: 'manual', force: true }),
    [refreshCamera]
  );

  useEffect(() => {
    unmountedRef.current = false;
    const initialVideoEl = videoRef.current;
    if (!cameraSuspendedBridgeRef.current?.current && !sensorsDeferredRef.current) {
      refreshCamera({ reason: 'initial', force: true });
    }

    let lastHealthCheckAt = 0;
    const samplerId = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (cameraSuspendedBridgeRef.current?.current) return;
      const nowMs = Date.now();
      const curCalState = calibrationStateRef.current;
      const checkPendingReturn = pendingReturnCheckRef.current && Boolean(leaveCheckpointRef.current);

      // Periodic tick while calibrating so low-texture ORB fallback timer stays responsive
      if (curCalState === 'calibrating') {
        setCalibrationElapsedTick((n) => (n + 1) % 10000);
      }

      const bgCalEnabled = Boolean(backgroundCalBridgeRef.current?.current);
      const walkInfo = walkingApproachBridgeRef.current?.current || null;
      const isWalkingNow = Boolean(walkInfo?.isWalking);
      const isWalkingTowardLand = Boolean(
        walkInfo?.isWalking && walkInfo?.primaryApproachingParcelId
      );
      const hasUnsavedDraft = Boolean(walkInfo?.hasUnsavedDraft);
      const allowSilentWalkRefresh = Boolean(
        bgCalEnabled &&
          (isWalkingTowardLand ||
            (isWalkingNow && !hasUnsavedDraft) ||
            (mappingPausedBridgeRef.current?.current && !hasUnsavedDraft))
      );

      // If a prior relocation prompt exists while user is actively walking toward a land
      // with the camera open and no locked unsaved draft, seamlessly resume background calibration.
      if (
        mappingRestartPromptRef.current?.code === 'relocated' &&
        allowSilentWalkRefresh &&
        isWalkingNow
      ) {
        mappingRestartPromptRef.current = null;
        setMappingRestartPrompt(null);
        setCalibrationLoss(null);
        calibrationHealthRef.current = createCalibrationHealthState();
        calibratedAnchorLocRef.current = locationRef.current ? { ...locationRef.current } : null;
        calibrationStateRef.current = 'calibrating';
        setCalibrationState('calibrating');
        setCalibrationStartedAt(Date.now());
        orbKeyframesRef.current.clear();
        setOrbStatus((prev) => ({ ...prev, keyframes: 0, features: 0 }));
      }

      // Continuous lightweight health & silent ORB relocalization monitor while calibrated/relocalizing
      if (
        (curCalState === 'calibrated' || curCalState === 'relocalizing') &&
        (!mappingPausedBridgeRef.current?.current || bgCalEnabled) &&
        !mappingRestartPromptRef.current
      ) {
        if (nowMs - lastHealthCheckAt >= 900) {
          lastHealthCheckAt = nowMs;
          const videoEl = videoRef.current;
          const videoLive = Boolean(
            videoEl &&
              videoEl.readyState >= 2 &&
              videoEl.videoWidth > 0 &&
              !videoEl.paused
          );
          if (videoLive) {
            polRef.current.sampleLightHealth(videoEl);
          }

          const xrLive = Boolean(webxrActiveRef.current);
          const hasSessionOrb = orbKeyframesRef.current.size > 0;
          const healthResult = stepCalibrationHealthMonitor(calibrationHealthRef.current, {
            nowMs,
            isVisible: true,
            cameraReady: xrLive ? true : Boolean(cameraReadyRef.current && videoLive),
            cameraRecovering: Boolean(inFlightCameraRef.current || webxrStartingRef.current),
            sceneContrast: xrLive && !videoLive ? 12 : polRef.current.sceneContrast,
            horizonLuminance: xrLive && !videoLive ? 120 : polRef.current.horizonLuminance,
            hasOrientationHardware: hasOrientationHardwareRef.current,
            lastOrientationEventTs: lastOrientationEventTsRef.current,
            webxrActive: xrLive,
            magneticInterference: Boolean(orientationFusionRef.current?.magneticInterference),
            gyroHeadingHoldActive: Boolean(
              orientationFusionRef.current?.hasGyroHeadingHold?.(nowMs)
            ),
            hasUnsavedDraft,
            anchorLocation: calibratedAnchorLocRef.current,
            currentLocation: locationRef.current,
            currentLocationTs: lastLocationTsRef.current,
            hasSessionOrbKeyframes: hasSessionOrb,
            orbRelockMatched: false,
            backgroundWalkCalibration: allowSilentWalkRefresh
          });

          if (healthResult.backgroundWalkRefresh) {
            if (locationRef.current) {
              calibratedAnchorLocRef.current = { ...locationRef.current };
            }
            // Refresh session ORB visual keyframes silently in the background as user walks up to the land
            orbKeyframesRef.current.clear();
            setOrbStatus((prev) => ({ ...prev, keyframes: 0, features: 0 }));
            if (calibrationStateRef.current !== 'calibrated') {
              calibrationStateRef.current = 'calibrated';
              setCalibrationState('calibrated');
            }
          } else if (healthResult.status === 'relocalizing') {
            if (calibrationStateRef.current !== 'relocalizing') {
              calibrationStateRef.current = 'relocalizing';
              setCalibrationState('relocalizing');
            }
            if (hasSessionOrb && videoLive && !orbRelockBusyRef.current) {
              orbRelockBusyRef.current = true;
              const sessionPack = {
                descriptorDigest: 'session-local',
                keyframes: Array.from(orbKeyframesRef.current.values())
              };
              orbTrackerRef.current
                ?.matchLiveFrame(videoEl, sessionPack)
                .then((matchRes) => {
                  if (unmountedRef.current || calibrationStateRef.current !== 'relocalizing') return;
                  const relocMatched = isSessionOrbRelockMatch(matchRes);
                  trackTelemetryEvent('relocalization_outcome', {
                    locked_bool: relocMatched,
                    orb_inliers: Number(matchRes?.inlierCount || 0),
                    reproj_err_px: Number.isFinite(Number(matchRes?.reprojectionErrorPx))
                      ? Math.round(Number(matchRes.reprojectionErrorPx) * 10) / 10
                      : 999
                  });
                  if (relocMatched) {
                    const liveHeading = orientationFusionRef.current?.initialized
                      ? orientationFusionRef.current.getTrueHeadingDeg()
                      : null;
                    const residualOrbYawRad = computeTrueNorthOrbYawErrorRad({
                      match: matchRes,
                      liveTrueHeadingDeg: liveHeading,
                      maxCorrectionRad: 0.45
                    });
                    if (residualOrbYawRad !== null) {
                      const prevOrb = Number(orientationFusionRef.current.orbYawCorrectionRad || 0);
                      const nextOrb = Math.max(
                        -0.45,
                        Math.min(0.45, prevOrb + residualOrbYawRad * 0.4)
                      );
                      orientationFusionRef.current.setOrbYawCorrectionRad(nextOrb);
                    }
                    stepCalibrationHealthMonitor(calibrationHealthRef.current, {
                      nowMs: Date.now(),
                      orbRelockMatched: true
                    });
                    if (locationRef.current) {
                      calibratedAnchorLocRef.current = { ...locationRef.current };
                    }
                    calibrationStateRef.current = 'calibrated';
                    setCalibrationState('calibrated');
                    setCalibrationLoss(null);
                    setOrbStatus((prev) => ({
                      ...prev,
                      relocalizedInliers: matchRes.inlierCount || prev.relocalizedInliers,
                      reprojErrPx:
                        Number.isFinite(matchRes.reprojectionErrorPx)
                          ? Math.round(matchRes.reprojectionErrorPx * 10) / 10
                          : prev.reprojErrPx
                    }));
                  }
                })
                .catch(() => {})
                .finally(() => {
                  orbRelockBusyRef.current = false;
                });
            }
          } else if (healthResult.status === 'lost' && healthResult.loss) {
            if (healthResult.loss.code === 'camera_occluded') {
              calibrationStateRef.current = 'calibrating';
              setCalibrationState('calibrating');
              setCalibrationLoss(null);
              mappingRestartPromptRef.current = null;
              setMappingRestartPrompt(null);
              calibrationDismissedReasonRef.current = 'too_dark';
              setCalibrationDismissedReason('too_dark');
              setCalibrationStuckHint(false);
              lastUnmappedMaskRef.current = '0'.repeat(48);
              setUnmappedGrid(Array(48).fill(false));
              setCalibrationTooDarkEvent({
                ts: nowMs,
                luminance: polRef.current.meanLuminance ?? polRef.current.horizonLuminance ?? 0,
                contrast: polRef.current.sceneContrast || 0
              });
            } else {
              calibrationStateRef.current = 'lost';
              setCalibrationState('lost');
              setCalibrationLoss(healthResult.loss);
              mappingRestartPromptRef.current = healthResult.loss;
              setMappingRestartPrompt(healthResult.loss);
              setScanBoxCollapsed(false);
              lastUnmappedMaskRef.current = '0'.repeat(48);
              setUnmappedGrid(Array(48).fill(false));
            }
          }
        }

        if (!checkPendingReturn) return;
      }

      // Monitor active calibration for sustained low-light (too dark) or stalling/getting stuck
      if (curCalState === 'calibrating') {
        const calPaused = Boolean(
          sensorsDeferredRef.current ||
            calibrationPausedBridgeRef.current?.current ||
            mappingPausedBridgeRef.current?.current
        );
        const activeDismissed = calibrationDismissedReasonRef.current;
        if (activeDismissed === 'too_dark' && !calPaused && nowMs - lastHealthCheckAt >= 900) {
          lastHealthCheckAt = nowMs;
          const vEl = videoRef.current;
          if (vEl && vEl.readyState >= 2 && vEl.videoWidth > 0 && !vEl.paused) {
            polRef.current.sampleLightHealth(vEl);
          }
        }
        const xrLive = Boolean(webxrActiveRef.current);
        const liveReadiness = calibrationReadinessRef.current;
        const covNow = polRef.current.getSceneCoverage();
        const effectiveFramesNow = xrLive
          ? Math.max(4, polRef.current.cameraFrames || 0, polRef.current.webxrFrames || 0)
          : polRef.current.cameraFrames || 0;
        const directLight = isCameraSceneTooDark({
          cameraReady: Boolean(cameraReadyRef.current || xrLive),
          cameraFrames: effectiveFramesNow,
          meanLuminance: polRef.current.meanLuminance,
          horizonLuminance: polRef.current.horizonLuminance,
          sceneContrast: polRef.current.sceneContrast,
          webxrActive: xrLive
        });
        const progRes = stepCalibrationProgressMonitor(calibrationProgressMonitorRef.current, {
          nowMs,
          isCalibrating: true,
          isPaused: calPaused,
          cameraReady: Boolean(cameraReadyRef.current || xrLive),
          cameraFrames: effectiveFramesNow,
          cameraTooDark: xrLive ? false : Boolean(directLight.tooDark),
          lensOccluded: xrLive ? false : Boolean(directLight.lensOccluded),
          blockingStep: liveReadiness?.blockingStep || 'camera',
          progressPct: liveReadiness?.progressPct ?? covNow?.coveragePct ?? 0,
          scannedCount: covNow?.scannedCount || 0,
          orbKeyframes: orbKeyframesRef.current.size,
          cameraPermission: cameraPermissionRef.current,
          motionPermission: motionPermissionRef.current,
          dismissedReason: activeDismissed
        });
        if (progRes.action === 'too_dark') {
          calibrationDismissedReasonRef.current = 'too_dark';
          setCalibrationDismissedReason('too_dark');
          setCalibrationStuckHint(false);
          lastUnmappedMaskRef.current = '0'.repeat(48);
          setUnmappedGrid(Array(48).fill(false));
          setCalibrationTooDarkEvent({
            ts: nowMs,
            luminance: polRef.current.meanLuminance ?? polRef.current.horizonLuminance ?? 0,
            contrast: polRef.current.sceneContrast || 0
          });
          return;
        }
        if (progRes.action === 'stuck') {
          calibrationDismissedReasonRef.current = 'stuck';
          setCalibrationDismissedReason('stuck');
          setCalibrationStuckHint(false);
          lastUnmappedMaskRef.current = '0'.repeat(48);
          setUnmappedGrid(Array(48).fill(false));
          setCalibrationStuckEvent({
            ts: nowMs,
            blockingStep: progRes.blockingStep || 'sweep',
            progressPct: progRes.progressPct || 0,
            scannedCount: covNow?.scannedCount || 0
          });
          return;
        }
        if (progRes.action === 'bright_recovered') {
          calibrationDismissedReasonRef.current = '';
          setCalibrationDismissedReason('');
          setCalibrationStuckHint(false);
          calibrationProgressMonitorRef.current = createCalibrationProgressMonitorState();
          setCalibrationStartedAt(nowMs);
        } else {
          setCalibrationStuckHint(Boolean(progRes.showStuckHint));
        }
        if (calibrationDismissedReasonRef.current) {
          return;
        }
      }

      const uiMappingPaused = Boolean(mappingPausedBridgeRef.current?.current);
      if (uiMappingPaused && !bgCalEnabled && !checkPendingReturn) return;
      if (mappingRestartPromptRef.current) return;
      const isAlreadyOptimal = polRef.current.getSceneCoverage().optimal;
      const needsBgOrbRefresh = Boolean(
        bgCalEnabled && (isWalkingNow || orbKeyframesRef.current.size < 3)
      );
      if (
        isAlreadyOptimal &&
        curCalState === 'calibrated' &&
        !needsBgOrbRefresh &&
        !checkPendingReturn
      ) {
        return;
      }
      if (
        videoRef.current &&
        videoRef.current.readyState >= 2 &&
        videoRef.current.videoWidth > 0 &&
        !videoRef.current.paused
      ) {
        const snap = polRef.current.sampleCameraFrame(videoRef.current);
        if (snap) {
          // Self-heal cameraReady whenever live decoded video frames are actively arriving
          // (prevents false "Camera Needed" state after fullscreen / viewport transitions)
          if (!cameraReadyRef.current) {
            cameraReadyRef.current = true;
            setCameraReady(true);
            setCameraRecovering(false);
            setCameraPermission('granted');
          }
          if (checkPendingReturn) {
            const checkpoint = leaveCheckpointRef.current;
            pendingReturnCheckRef.current = false;
            leaveCheckpointRef.current = null;
            const moveCheck = polRef.current.evaluateMovementSince(checkpoint, {
              location: locationRef.current,
              visualDHash: snap.visualDHash || ''
            });
            if (moveCheck.movedSubstantially) {
              const lossDetails = buildCalibrationLossDetails('relocated', {
                distanceMeters: moveCheck.distanceMeters
              });
              if (orbKeyframesRef.current.size > 0 && calibrationStateRef.current === 'calibrated') {
                // Give session ORB a ~2.4s silent chance to confirm whether user is still in same room
                calibrationHealthRef.current.relocalizingSinceMs = Date.now();
                calibrationHealthRef.current.relocalizingReason = 'relocated';
                calibrationHealthRef.current.relocalizingMeta = {
                  distanceMeters: moveCheck.distanceMeters
                };
                calibrationStateRef.current = 'relocalizing';
                setCalibrationState('relocalizing');
              } else {
                calibrationStateRef.current = 'lost';
                setCalibrationState('lost');
                setCalibrationLoss(lossDetails);
                mappingRestartPromptRef.current = { ...moveCheck, ...lossDetails };
                setMappingRestartPrompt({ ...moveCheck, ...lossDetails });
                setScanBoxCollapsed(false);
                lastUnmappedMaskRef.current = '0'.repeat(48);
                setUnmappedGrid(Array(48).fill(false));
              }
              return;
            }
            if (isAlreadyOptimal && calibrationStateRef.current === 'calibrated') {
              return;
            }
          }

          setPolStats({
            frames: snap.cameraFrames,
            gyro: snap.gyroSamples,
            flow: Math.round(snap.opticalFlowCorrelation * 100)
          });
          const cov = polRef.current.getSceneCoverage();
          if (cov.optimal || uiMappingPaused) {
            if (cov.optimal) {
              lastUnmappedMaskRef.current = '0'.repeat(48);
              setUnmappedGrid(Array(48).fill(false));
            }
          } else {
            const vpGrid = polRef.current.getViewportUnmappedGrid(8, 6);
            const vpKey = vpGrid.map((b) => (b ? '1' : '0')).join('');
            if (lastUnmappedMaskRef.current !== vpKey) {
              lastUnmappedMaskRef.current = vpKey;
              setUnmappedGrid(vpGrid);
            }
          }
          lastScanUiRef.current = {
            coveragePct: cov.coveragePct,
            scannedCount: cov.scannedCount,
            optimal: cov.optimal,
            cursorX: cov.cursorX,
            cursorY: cov.cursorY,
            hint: cov.hint
          };
          setSceneScan(cov);
        }
      }
    }, 450);

    let lastOverlayFrameSampleAt = 0;
    let lastOverlayOrbAt = 0;
    let overlayOrbBusy = false;
    const overlayCalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (sensorsDeferredRef.current) return;
      if (!overlayCalBridgeRef.current?.current) return;

      const nowMs = Date.now();
      const videoEl = videoRef.current;
      const videoLive = Boolean(
        videoEl &&
          videoEl.readyState >= 2 &&
          videoEl.videoWidth > 0 &&
          !videoEl.paused
      );

      // 1) Collect lightweight 48x36 camera frame & optical-flow samples while screen-covering
      // views (Map, Land View, Drafts, Login, Info, etc.) keep the live video active behind them.
      if (videoLive && nowMs - lastOverlayFrameSampleAt >= 650) {
        lastOverlayFrameSampleAt = nowMs;
        const snap = polRef.current.sampleCameraFrame(videoEl);
        if (snap) {
          if (!cameraReadyRef.current) {
            cameraReadyRef.current = true;
            setCameraReady(true);
            setCameraRecovering(false);
            setCameraPermission('granted');
          }
          setPolStats({
            frames: snap.cameraFrames,
            gyro: snap.gyroSamples,
            flow: Math.round(snap.opticalFlowCorrelation * 100)
          });
        }
      }

      // 2) Record live sensor-fusion / gyro orientation poses so coverage builds silently
      // while the user navigates menus/modals leading up to placing items anywhere.
      const screenAngle =
        typeof window !== 'undefined' ? window.screen?.orientation?.angle || 0 : 0;
      const pose = extractPoseFromSensors({
        orientationFusion: orientationFusionRef.current,
        rawOrientation: rawOrientationRef.current,
        yawOffsetDeg: yawOffsetRef.current,
        screenAngle
      });
      if (pose) {
        const hasCameraSignal = Boolean(
          videoLive ||
            webxrActiveRef.current ||
            (cameraReadyRef.current && polRef.current.cameraFrames >= 2)
        );
        const cov = polRef.current.recordViewPose({
          yawDeg: pose.yawDeg,
          pitchDeg: pose.pitchDeg,
          hasCamera: hasCameraSignal,
          hasMotion: true,
          poseSource: webxrActiveRef.current ? 'webxr' : pose.poseSource
        });
        const prev = lastScanUiRef.current;
        if (
          cov.coveragePct !== prev.coveragePct ||
          cov.scannedCount !== prev.scannedCount ||
          cov.optimal !== prev.optimal
        ) {
          lastScanUiRef.current = {
            coveragePct: cov.coveragePct,
            scannedCount: cov.scannedCount,
            optimal: cov.optimal,
            cursorX: cov.cursorX,
            cursorY: cov.cursorY,
            hint: cov.hint
          };
          setSceneScan(cov);
        }

        // 3) Silently harvest up to 3 ORB landmark keyframes when live video is available
        if (
          videoLive &&
          !webxrActiveRef.current &&
          !overlayOrbBusy &&
          orbKeyframesRef.current.size < 3 &&
          nowMs - lastOverlayOrbAt >= 1250
        ) {
          const bucket = resolveRelativeOrbBucket(cov.relYaw);
          if (!orbKeyframesRef.current.has(bucket)) {
            lastOverlayOrbAt = nowMs;
            overlayOrbBusy = true;
            orbTrackerRef.current
              ?.extractKeyframeFeatures(videoEl, {
                yawDeg: pose.yawDeg,
                pitchDeg: pose.pitchDeg,
                headingFrame: orientationFusionRef.current?.trueNorthLocked
                  ? 'true-north'
                  : 'relative'
              })
              .then((kf) => {
                if (kf?.features?.length >= 4 && !orbKeyframesRef.current.has(bucket)) {
                  orbKeyframesRef.current.set(bucket, kf);
                  let totalPts = 0;
                  for (const item of orbKeyframesRef.current.values()) {
                    totalPts += item.features.length;
                  }
                  setOrbStatus((prevSt) => ({
                    ...prevSt,
                    keyframes: orbKeyframesRef.current.size,
                    features: totalPts,
                    lightingSlot: kf.lightingTag || prevSt.lightingSlot || 'daylight'
                  }));
                }
              })
              .catch(() => {})
              .finally(() => {
                overlayOrbBusy = false;
              });
          }
        }
      }
    }, 450);

    const watchdogId = setInterval(() => {
      if (!hasEverStartedCameraRef.current && !cameraStreamRef.current) return;
      ensureCameraLiveRef.current?.({ reason: 'watchdog' });
    }, 1500);

    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        wasHiddenRef.current = true;
        notifyMappingViewLeftRef.current?.();
        return;
      }
      if (document.visibilityState === 'visible') {
        const returningFromHidden = wasHiddenRef.current;
        if (returningFromHidden || needsRefreshOnVisibleRef.current) {
          wasHiddenRef.current = false;
          watchdogRestartCountRef.current = 0;
          cameraRetryAttemptRef.current = 0;
          refreshCameraRef.current?.({ reason: 'visibility_visible', force: true });
        } else {
          ensureCameraLiveRef.current?.({ reason: 'visibility_check' });
        }
        if (returningFromHidden) {
          refreshLocationNowRef.current?.({ notifyNearby: false });
        }
        notifyMappingViewReturnedRef.current?.();
      }
    };

    const onPageShow = (ev) => {
      if (ev?.persisted || needsRefreshOnVisibleRef.current) {
        watchdogRestartCountRef.current = 0;
        cameraRetryAttemptRef.current = 0;
        refreshCameraRef.current?.({ reason: 'pageshow', force: true });
        refreshLocationNowRef.current?.({ notifyNearby: false });
      } else {
        ensureCameraLiveRef.current?.({ reason: 'pageshow_check' });
      }
      notifyMappingViewReturnedRef.current?.();
    };

    const onFocus = () => {
      ensureCameraLiveRef.current?.({ reason: 'window_focus' });
    };

    const onOffline = () => {
      setIsOnline(false);
      wasOfflineRef.current = true;
    };

    const onOnline = () => {
      setIsOnline(true);
      const reconnectingAfterDrop = wasOfflineRef.current;
      wasOfflineRef.current = false;
      watchdogRestartCountRef.current = 0;
      cameraRetryAttemptRef.current = 0;
      refreshCameraRef.current?.({
        reason: reconnectingAfterDrop ? 'network_reconnected' : 'network_online',
        force: true
      });
      refreshLocationNowRef.current?.({ notifyNearby: true, force: true });
      onNetworkReconnectRef.current?.();
    };

    const fullscreenSettleTimers = new Set();
    const clearFullscreenSettleTimers = () => {
      for (const id of fullscreenSettleTimers) clearTimeout(id);
      fullscreenSettleTimers.clear();
    };

    const recoverCameraAfterViewportTransition = (reason = 'fullscreen_change') => {
      if (unmountedRef.current || webxrActiveRef.current || webxrStartingRef.current) return;
      if (cameraSuspendedBridgeRef.current?.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        needsRefreshOnVisibleRef.current = true;
        return;
      }
      watchdogRestartCountRef.current = 0;
      const videoEl = videoRef.current;
      const stream = cameraStreamRef.current;
      if (videoEl && stream) {
        resumeVideoElementPlayback(videoEl, stream).then((playing) => {
          if (!unmountedRef.current && playing) {
            setCameraReady(true);
            cameraReadyRef.current = true;
            setCameraRecovering(false);
          }
        });
      }
      ensureCameraLiveRef.current?.({ reason, allowRestart: true });
      clearFullscreenSettleTimers();
      for (const delayMs of [180, 550]) {
        const tid = setTimeout(() => {
          fullscreenSettleTimers.delete(tid);
          if (unmountedRef.current || webxrActiveRef.current) return;
          if (cameraSuspendedBridgeRef.current?.current) return;
          const vEl = videoRef.current;
          const curStream = cameraStreamRef.current;
          const stalled =
            !vEl ||
            !curStream ||
            vEl.paused ||
            vEl.readyState < 2 ||
            vEl.videoWidth <= 0 ||
            vEl.videoHeight <= 0;
          if (stalled && delayMs >= 500) {
            refreshCameraRef.current?.({ reason: `${reason}_recover`, force: true });
          } else {
            if (vEl && curStream) {
              resumeVideoElementPlayback(vEl, curStream).catch(() => {});
            }
            ensureCameraLiveRef.current?.({ reason: `${reason}_settle`, allowRestart: true });
          }
        }, delayMs);
        fullscreenSettleTimers.add(tid);
      }
    };

    const onFullscreenChange = () => {
      recoverCameraAfterViewportTransition('fullscreen_change');
    };

    const onOrientationChange = () => {
      recoverCameraAfterViewportTransition('orientation_change');
    };

    const onDeviceChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        needsRefreshOnVisibleRef.current = true;
        return;
      }
      watchdogRestartCountRef.current = 0;
      refreshCameraRef.current?.({ reason: 'devicechange', force: true });
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('fullscreenchange', onFullscreenChange);
      document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', onPageShow);
      window.addEventListener('focus', onFocus);
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
      window.addEventListener('orientationchange', onOrientationChange);
    }
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    return () => {
      unmountedRef.current = true;
      cameraOpIdRef.current += 1;
      clearInterval(samplerId);
      clearInterval(overlayCalId);
      clearInterval(watchdogId);
      clearFullscreenSettleTimers();
      clearRetryTimer();
      clearGestureResume();
      clearRvfcWatcher();
      const activeVideoEl = boundVideoElRef.current || initialVideoEl;
      detachTrackListeners();
      detachVideoListeners();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        document.removeEventListener('fullscreenchange', onFullscreenChange);
        document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', onPageShow);
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
        window.removeEventListener('orientationchange', onOrientationChange);
      }
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      tearingDownCameraRef.current = true;
      stopMediaStreamTracks(cameraStreamRef.current);
      cameraStreamRef.current = null;
      flushVideoElement(activeVideoEl);
      tearingDownCameraRef.current = false;
    };
  }, [
    clearGestureResume,
    clearRetryTimer,
    clearRvfcWatcher,
    detachTrackListeners,
    detachVideoListeners,
    refreshCamera
  ]);

  useEffect(() => {
    let active = true;
    const tracker = orbTrackerRef.current;
    isWebXrArSupported()
      .then((supported) => {
        if (active && supported) {
          setWebxrSupported(true);
          setOrbStatus((prev) => ({ ...prev, engine: 'WebXR+ORB' }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      tracker?.dispose();
    };
  }, []);

  const refreshPasskeyStatus = useCallback(async () => {
    if (!user?.id) {
      setPasskeyCount(0);
      return 0;
    }
    try {
      const res = await api.getPasskeyStatus();
      const cnt = (res?.passkeys || []).length;
      setPasskeyCount(cnt);
      return cnt;
    } catch {
      return 0;
    }
  }, [user?.id]);

  useEffect(() => {
    refreshPasskeyStatus();
  }, [refreshPasskeyStatus]);

  const handleEnrollPasskey = useCallback(async () => {
    if (!user?.id || !isWebAuthnSupported()) return false;
    setPasskeyBusy(true);
    try {
      await registerHardwarePasskey('Mobile Biometric Passkey');
      await refreshPasskeyStatus();
      return true;
    } finally {
      setPasskeyBusy(false);
    }
  }, [refreshPasskeyStatus, user?.id]);

  const syncSensorStatus = useCallback(() => {
    const nowMs = Date.now();
    const gpsDiag = positionFilterRef.current.getTrackingDiagnostics(nowMs);
    const rawGpsAccuracyM = Number.isFinite(Number(locationRef.current?.rawAccuracy))
      ? Math.round(Number(locationRef.current.rawAccuracy))
      : Number.isFinite(Number(gpsDiag.rawAccuracyM))
        ? Math.round(Number(gpsDiag.rawAccuracyM))
        : null;
    const base = orientationFusionRef.current.getSensorQuality({
      gpsAccuracyM: locationRef.current?.accuracy ?? null,
      webxrActive: webxrActiveRef.current
    });
    const gpsInterference = Boolean(!webxrActiveRef.current && gpsDiag.gpsInterference);
    const magInterference = Boolean(!webxrActiveRef.current && base.magneticInterference);
    let trackingInterference = { active: false, kind: '', label: '', reason: '' };
    if (magInterference && gpsInterference) {
      trackingInterference = {
        active: true,
        kind: 'combined',
        label: 'Signal & compass interference',
        reason: base.interferenceReason || gpsDiag.reason || 'combined'
      };
    } else if (magInterference) {
      trackingInterference = {
        active: true,
        kind: 'compass',
        label: 'Compass interference',
        reason: base.interferenceReason || 'magnetic_spike'
      };
    } else if (gpsInterference) {
      trackingInterference = {
        active: true,
        kind: 'gps',
        label: 'GPS signal drift',
        reason: gpsDiag.reason || 'gps_interference'
      };
    }

    if (trackingInterference.active) {
      if (!wasTrackingInterferenceRef.current) {
        interferenceEventsCountRef.current += 1;
        interferenceStartedAtRef.current = nowMs;
      }
      wasTrackingInterferenceRef.current = true;
      const sustainedMs =
        interferenceStartedAtRef.current > 0
          ? Math.max(0, nowMs - interferenceStartedAtRef.current)
          : 0;
      trackingInterference = {
        ...trackingInterference,
        eventsCount: interferenceEventsCountRef.current,
        sustainedMs
      };
      const eventKey = `${trackingInterference.kind}:${trackingInterference.reason}:${gpsDiag.recoilRejectedCount}`;
      const isNewSignal = eventKey !== lastDriftTelemetryKeyRef.current;
      if (nowMs - lastDriftTelemetryAtRef.current >= 15000 && (isNewSignal || nowMs - lastDriftTelemetryAtRef.current >= 30000)) {
        lastDriftTelemetryAtRef.current = nowMs;
        lastDriftTelemetryKeyRef.current = eventKey;
        const coarseGeohash6 = encodeCoarseGeohash6(
          locationRef.current?.lat,
          locationRef.current?.lng
        );
        trackTelemetryEvent('tracking_drift_event', {
          kind: trackingInterference.kind,
          reason: trackingInterference.reason,
          sensor_source: base.source,
          magnetic_interference: magInterference,
          gps_interference: gpsInterference,
          raw_gps_accuracy_m: rawGpsAccuracyM,
          filtered_gps_accuracy_m: base.gpsAccuracyM,
          recoil_rejected_count: gpsDiag.recoilRejectedCount,
          last_innovation_m: gpsDiag.lastInnovationMeters,
          webxr_active: Boolean(webxrActiveRef.current),
          ...(coarseGeohash6 ? { geohash_6: coarseGeohash6 } : {})
        });
      }
    } else {
      wasTrackingInterferenceRef.current = false;
      interferenceStartedAtRef.current = 0;
      lastDriftTelemetryKeyRef.current = '';
      trackingInterference = {
        ...trackingInterference,
        eventsCount: interferenceEventsCountRef.current,
        sustainedMs: 0
      };
    }

    const next = {
      ...base,
      gpsInterference,
      gpsInterferenceReason: gpsDiag.reason,
      rawGpsAccuracyM,
      recoilRejectedCount: gpsDiag.recoilRejectedCount,
      trackingInterference
    };
    setSensorStatus((prev) => {
      if (
        prev.source === next.source &&
        prev.trueNorthLocked === next.trueNorthLocked &&
        prev.headingAccuracyDeg === next.headingAccuracyDeg &&
        prev.gpsAccuracyM === next.gpsAccuracyM &&
        prev.rawGpsAccuracyM === next.rawGpsAccuracyM &&
        prev.magneticInterference === next.magneticInterference &&
        prev.gpsInterference === next.gpsInterference &&
        prev.recoilRejectedCount === next.recoilRejectedCount &&
        prev.trackingInterference?.active === next.trackingInterference?.active &&
        prev.trackingInterference?.kind === next.trackingInterference?.kind &&
        prev.trackingInterference?.eventsCount === next.trackingInterference?.eventsCount &&
        Math.floor((prev.trackingInterference?.sustainedMs || 0) / 3000) ===
          Math.floor((next.trackingInterference?.sustainedMs || 0) / 3000) &&
        prev.needsCompassCalibration === next.needsCompassCalibration &&
        prev.manualYawNudgeDeg === next.manualYawNudgeDeg &&
        prev.confidenceLabel === next.confidenceLabel &&
        Math.abs((prev.headingDeg ?? 0) - (next.headingDeg ?? 0)) < 2
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const prevSensorsDeferredRef = useRef(Boolean(sensorsDeferred));
  useEffect(() => {
    const wasDeferred = prevSensorsDeferredRef.current;
    prevSensorsDeferredRef.current = Boolean(sensorsDeferred);
    if (wasDeferred && !sensorsDeferred && !cameraSuspendedBridgeRef.current?.current) {
      setCalibrationStartedAt(Date.now());
      if (!cameraReadyRef.current && !hasEverStartedCameraRef.current) {
        refreshCamera({ reason: 'initial', force: true });
      }
    }
  }, [refreshCamera, sensorsDeferred]);

  useEffect(() => {
    if (sensorsDeferred) {
      return undefined;
    }
    if (!navigator.geolocation) {
      setSensorBanner('GPS unsupported. Open in Safari or Chrome.');
      return undefined;
    }

    let lastFetchAt = 0;
    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        setLocationPermission('granted');
        polRef.current.recordGps(pos);
        orientationFusionRef.current.setLocation(pos.coords.latitude, pos.coords.longitude);
        const kalmanLoc = positionFilterRef.current.updateGps(pos);
        if (
          pos.coords.heading !== null &&
          pos.coords.heading !== undefined &&
          Number.isFinite(Number(pos.coords.heading))
        ) {
          orientationFusionRef.current.updateFromGpsCourse({
            headingDeg: pos.coords.heading,
            speedMps: pos.coords.speed,
            accuracyM: pos.coords.accuracy
          });
        } else if (
          kalmanLoc?.derivedCourse &&
          kalmanLoc.derivedCourse.ts !== lastAppliedDerivedCourseTsRef.current
        ) {
          lastAppliedDerivedCourseTsRef.current = kalmanLoc.derivedCourse.ts;
          orientationFusionRef.current.updateFromGpsCourse({
            headingDeg: kalmanLoc.derivedCourse.headingDeg,
            speedMps: kalmanLoc.derivedCourse.speedMps,
            accuracyM: kalmanLoc.derivedCourse.accuracyM
          });
        }
        const altitudeDatum = detectBrowserAltitudeDatum();
        const rawAltNorm = normalizeAltitudeToMsl({
          altitude: pos.coords.altitude,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          datum: altitudeDatum
        });
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          altitude: pos.coords.altitude,
          altitudeAccuracy: pos.coords.altitudeAccuracy,
          altitudeDatum: rawAltNorm.datum,
          altitudeMsl: rawAltNorm.altitudeMslM,
          altitudeMslNormalized: rawAltNorm.normalized,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        };
        const polRefined = polRef.current.getRefinedLocation(loc) || loc;
        const mergedAlt = kalmanLoc ? kalmanLoc.altitude ?? polRefined.altitude : polRefined.altitude;
        const mergedAltAcc = kalmanLoc
          ? kalmanLoc.altitudeAccuracy ?? polRefined.altitudeAccuracy ?? pos.coords.altitudeAccuracy
          : polRefined.altitudeAccuracy ?? pos.coords.altitudeAccuracy;
        const mergedLat = kalmanLoc ? kalmanLoc.lat : polRefined.lat;
        const mergedLng = kalmanLoc ? kalmanLoc.lng : polRefined.lng;
        const mergedAltNorm = normalizeAltitudeToMsl({
          altitude: mergedAlt,
          lat: mergedLat,
          lng: mergedLng,
          datum: altitudeDatum
        });
        const refined = kalmanLoc
          ? {
              ...polRefined,
              lat: kalmanLoc.lat,
              lng: kalmanLoc.lng,
              accuracy: kalmanLoc.accuracy,
              rawAccuracy: pos.coords.accuracy,
              gpsInterference: Boolean(kalmanLoc.gpsInterference),
              recoilRejectedCount: kalmanLoc.recoilRejectedCount || 0,
              altitude: mergedAlt,
              altitudeAccuracy: mergedAltAcc,
              altitudeDatum: mergedAltNorm.datum,
              altitudeMsl: mergedAltNorm.altitudeMslM,
              altitudeMslNormalized: mergedAltNorm.normalized,
              speed: kalmanLoc.speed,
              rawSpeed: pos.coords.speed
            }
          : {
              ...polRefined,
              rawAccuracy: pos.coords.accuracy,
              gpsInterference: false,
              recoilRejectedCount: 0,
              altitudeAccuracy: mergedAltAcc,
              altitudeDatum: mergedAltNorm.datum,
              altitudeMsl: mergedAltNorm.altitudeMslM,
              altitudeMslNormalized: mergedAltNorm.normalized,
              rawSpeed: pos.coords.speed
            };
        setLocation(refined);
        locationRef.current = refined;
        lastLocationTsRef.current = Date.now();
        setSensorBanner((prev) =>
          prev && /location|gps/i.test(prev) ? '' : prev
        );
        syncSensorStatus();

        if (dirLightRef.current) {
          const sun = computeSolarLightVector(loc.lat, loc.lng, new Date());
          dirLightRef.current.position.set(sun.x, sun.y, sun.z);
          dirLightRef.current.intensity = sun.isDaylight ? 1.55 : 0.95;
        }

        const now = Date.now();
        const walkingRefreshCooldown = vehicleArModeBridgeRef.current?.current
          ? VEHICLE_AR_REFRESH_COOLDOWN_MS
          : (Number(pos.coords.speed) || 0) >= 0.3 ||
            (Number(kalmanLoc?.speed) || 0) >= 0.3 ||
            Boolean(walkingApproachBridgeRef.current?.current?.isWalking)
          ? 4500
          : 12000;
        if (now - lastFetchAt > walkingRefreshCooldown) {
          lastFetchAt = now;
          try {
            await onLocationUpdateRef.current?.(loc, refined);
          } catch {
            // ignore offline fetch retry
          }
        }
      },
      (err) => {
        if (err && Number(err.code) === 1) {
          setLocationPermission('denied');
        }
        setSensorBanner(describeGeolocationError(err));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );

    return () => navigator.geolocation?.clearWatch?.(watchId);
  }, [dirLightRef, sensorsDeferred, syncSensorStatus]);

  const attachOrientation = useCallback(() => {
    if (orientationDetachRef.current) {
      orientationDetachRef.current();
      orientationDetachRef.current = null;
    }

    const getScreenAngle = () =>
      (typeof window !== 'undefined' && (window.screen?.orientation?.angle ?? window.orientation)) || 0;

    let relSensor = null;
    let absSensor = null;
    let absSensorActive = false;

    const onRelSensorReading = () => {
      if (!relSensor?.quaternion) return;
      lastOrientationEventTsRef.current = Date.now();
      hasOrientationHardwareRef.current = true;
      orientationFusionRef.current.updateFromRelativeSensor(relSensor.quaternion, getScreenAngle());
      const headingDeg = orientationFusionRef.current.getTrueHeadingDeg();
      const alpha = (360 - headingDeg) % 360;
      const beta = rawOrientationRef.current?.beta ?? 90;
      const gamma = rawOrientationRef.current?.gamma ?? 0;
      rawOrientationRef.current = {
        alpha,
        beta,
        gamma,
        absolute: Boolean(orientationFusionRef.current.trueNorthLocked)
      };
      polRef.current.recordFusedHeading({
        headingDeg,
        pitchDeg: beta - 90,
        source: orientationFusionRef.current.source,
        trueNorthLocked: orientationFusionRef.current.trueNorthLocked
      });
      polRef.current.recordGyro(alpha, beta, gamma);
      setMotionPermission('granted');
      setNeedsGyroTap(false);
      setGyroFallbackActive(false);
    };

    try {
      if (typeof window !== 'undefined' && typeof window.RelativeOrientationSensor === 'function') {
        relSensor = new window.RelativeOrientationSensor({
          frequency: 60,
          referenceFrame: 'device'
        });
        relSensor.addEventListener('reading', onRelSensorReading);
        relSensor.addEventListener('error', () => {
          // Gracefully falls back to non-absolute deviceorientation / AbsoluteOrientationSensor
        });
        relSensor.start();
      }
    } catch {
      relSensor = null;
    }

    const onAbsSensorReading = () => {
      if (!absSensor?.quaternion) return;
      absSensorActive = true;
      lastOrientationEventTsRef.current = Date.now();
      hasOrientationHardwareRef.current = true;
      orientationFusionRef.current.updateFromAbsoluteSensor(absSensor.quaternion, getScreenAngle());
      const headingDeg = orientationFusionRef.current.getTrueHeadingDeg();
      const alpha = (360 - headingDeg) % 360;
      const beta = rawOrientationRef.current?.beta ?? 90;
      const gamma = rawOrientationRef.current?.gamma ?? 0;
      rawOrientationRef.current = {
        alpha,
        beta,
        gamma,
        absolute: true
      };
      polRef.current.recordFusedHeading({
        headingDeg,
        pitchDeg: beta - 90,
        source: 'absolute-sensor',
        trueNorthLocked: true
      });
      polRef.current.recordGyro(alpha, beta, gamma);
      setMotionPermission('granted');
      setNeedsGyroTap(false);
      setGyroFallbackActive(false);
    };

    try {
      if (typeof window !== 'undefined' && typeof window.AbsoluteOrientationSensor === 'function') {
        absSensor = new window.AbsoluteOrientationSensor({
          frequency: 60,
          referenceFrame: 'device'
        });
        absSensor.addEventListener('reading', onAbsSensorReading);
        absSensor.addEventListener('error', () => {
          absSensorActive = false;
        });
        absSensor.start();
      }
    } catch {
      absSensor = null;
    }

    const absOrientationHandler = (e) => {
      if (e.alpha === null && e.beta === null) return;
      const safeAlpha = Number.isFinite(Number(e.alpha)) ? Number(e.alpha) : 0;
      const safeBeta = Number.isFinite(Number(e.beta)) ? Number(e.beta) : 90;
      const safeGamma = Number.isFinite(Number(e.gamma)) ? Number(e.gamma) : 0;
      lastOrientationEventTsRef.current = Date.now();
      hasOrientationHardwareRef.current = true;
      if (!absSensorActive) {
        orientationFusionRef.current.updateFromDeviceOrientation(
          {
            alpha: safeAlpha,
            beta: safeBeta,
            gamma: safeGamma,
            absolute: true
          },
          getScreenAngle()
        );
      }
      rawOrientationRef.current = {
        alpha: safeAlpha,
        beta: safeBeta,
        gamma: safeGamma,
        absolute: true
      };
      if (orientationFusionRef.current.initialized) {
        polRef.current.recordFusedHeading({
          headingDeg: orientationFusionRef.current.getTrueHeadingDeg(),
          pitchDeg: safeBeta - 90,
          source: orientationFusionRef.current.source,
          trueNorthLocked: orientationFusionRef.current.trueNorthLocked
        });
      }
      setMotionPermission('granted');
      setNeedsGyroTap(false);
      setGyroFallbackActive(false);
      polRef.current.recordGyro(safeAlpha, safeBeta, safeGamma);
    };

    const orientationHandler = (e) => {
      if (e.alpha === null && e.beta === null) return;
      const safeAlpha = Number.isFinite(Number(e.alpha)) ? Number(e.alpha) : 0;
      const safeBeta = Number.isFinite(Number(e.beta)) ? Number(e.beta) : 90;
      const safeGamma = Number.isFinite(Number(e.gamma)) ? Number(e.gamma) : 0;
      lastOrientationEventTsRef.current = Date.now();
      hasOrientationHardwareRef.current = true;
      orientationFusionRef.current.updateFromDeviceOrientation(
        {
          alpha: safeAlpha,
          beta: safeBeta,
          gamma: safeGamma,
          absolute: e.absolute,
          webkitCompassHeading: e.webkitCompassHeading,
          webkitCompassAccuracy: e.webkitCompassAccuracy
        },
        getScreenAngle()
      );
      rawOrientationRef.current = {
        alpha: safeAlpha,
        beta: safeBeta,
        gamma: safeGamma,
        absolute: Boolean(e.absolute || typeof e.webkitCompassHeading === 'number'),
        webkitCompassHeading: e.webkitCompassHeading,
        webkitCompassAccuracy: e.webkitCompassAccuracy
      };
      if (orientationFusionRef.current.initialized) {
        polRef.current.recordFusedHeading({
          headingDeg: orientationFusionRef.current.getTrueHeadingDeg(),
          pitchDeg: safeBeta - 90,
          source: orientationFusionRef.current.source,
          trueNorthLocked: orientationFusionRef.current.trueNorthLocked
        });
      }
      setMotionPermission('granted');
      setNeedsGyroTap(false);
      setGyroFallbackActive(false);
      polRef.current.recordGyro(safeAlpha, safeBeta, safeGamma);
    };

    const motionHandler = (e) => {
      const screenAngle = getScreenAngle();
      orientationFusionRef.current.updateFromDeviceMotion(e, screenAngle);
      if (orientationFusionRef.current.initialized) {
        const magInterference = orientationFusionRef.current.magneticInterference;
        const resilientHeadingDeg = orientationFusionRef.current.getInterferenceResilientHeadingDeg({
          requireGyro: true
        });
        positionFilterRef.current.updateImuMotion({
          accelWithGravity: e.accelerationIncludingGravity,
          headingDeg: orientationFusionRef.current.getTrueHeadingDeg(),
          magneticInterference: magInterference,
          headingAccuracyDeg: orientationFusionRef.current.headingAccuracyDeg,
          fallbackHeadingDeg: resilientHeadingDeg
        });
        if (e.acceleration) {
          spatialDrawTrackerRef.current.updateFromDeviceMotion({
            acceleration: e.acceleration,
            cameraQuat: orientationFusionRef.current.getCameraQuaternion(),
            screenOrientDeg: screenAngle
          });
        }
      }
    };

    window.addEventListener('deviceorientationabsolute', absOrientationHandler, true);
    window.addEventListener('deviceorientation', orientationHandler, true);
    window.addEventListener('devicemotion', motionHandler, true);

    const statusInterval = setInterval(() => {
      syncSensorStatus();
    }, 650);

    const detach = () => {
      clearInterval(statusInterval);
      window.removeEventListener('deviceorientationabsolute', absOrientationHandler, true);
      window.removeEventListener('deviceorientation', orientationHandler, true);
      window.removeEventListener('devicemotion', motionHandler, true);
      if (relSensor) {
        try {
          relSensor.removeEventListener('reading', onRelSensorReading);
          relSensor.stop();
        } catch {
          // ignore sensor teardown error
        }
        relSensor = null;
      }
      if (absSensor) {
        try {
          absSensor.removeEventListener('reading', onAbsSensorReading);
          absSensor.stop();
        } catch {
          // ignore sensor teardown error
        }
        absSensor = null;
      }
    };
    orientationDetachRef.current = detach;
    return detach;
  }, [syncSensorStatus]);

  const scheduleGyroFallbackProbe = useCallback((delayMs = 2400) => {
    if (gyroFallbackProbeTimerRef.current) {
      clearTimeout(gyroFallbackProbeTimerRef.current);
      gyroFallbackProbeTimerRef.current = null;
    }
    gyroFallbackProbeTimerRef.current = setTimeout(async () => {
      gyroFallbackProbeTimerRef.current = null;
      if (unmountedRef.current) return;
      if (rawOrientationRef.current || orientationFusionRef.current.initialized) return;
      // Never bypass an explicitly denied browser motion permission with touch fallback
      try {
        const perm = await navigator.permissions?.query?.({ name: 'gyroscope' });
        if (perm?.state === 'denied') {
          setMotionPermission('denied');
          setNeedsGyroTap(true);
          setGyroFallbackActive(false);
          setSensorBanner(describeMotionError('denied'));
          return;
        }
      } catch {
        // Permissions API gyroscope name unsupported on Safari/Firefox
      }
      setMotionPermission('fallback');
      setGyroFallbackActive(true);
    }, delayMs);
  }, []);

  useEffect(() => {
    if (sensorsDeferred) {
      return undefined;
    }
    let cancelled = false;
    let probeCleanup = null;

    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
    ) {
      // Check if motion events are ALREADY streaming or already granted (e.g. Chrome/Android or
      // returning Safari session) so we never trap users behind an unnecessary Allow Motion card.
      let receivedLiveEvent = false;
      const probeHandler = (e) => {
        if (cancelled || receivedLiveEvent) return;
        if (e.alpha !== null || e.beta !== null) {
          receivedLiveEvent = true;
          probeCleanup?.();
          setMotionPermission('granted');
          setNeedsGyroTap(false);
          setGyroFallbackActive(false);
          attachOrientation();
        }
      };
      window.addEventListener('deviceorientationabsolute', probeHandler, true);
      window.addEventListener('deviceorientation', probeHandler, true);
      const probeTimer = setTimeout(() => {
        probeCleanup?.();
        if (!cancelled && !receivedLiveEvent && !rawOrientationRef.current) {
          setNeedsGyroTap(true);
        }
      }, 450);
      probeCleanup = () => {
        clearTimeout(probeTimer);
        window.removeEventListener('deviceorientationabsolute', probeHandler, true);
        window.removeEventListener('deviceorientation', probeHandler, true);
      };

      navigator.permissions
        ?.query?.({ name: 'gyroscope' })
        .then((perm) => {
          if (cancelled || receivedLiveEvent) return;
          if (perm?.state === 'granted') {
            receivedLiveEvent = true;
            probeCleanup?.();
            setMotionPermission('granted');
            setNeedsGyroTap(false);
            attachOrientation();
            scheduleGyroFallbackProbe(2400);
          } else if (perm?.state === 'denied') {
            probeCleanup?.();
            setMotionPermission('denied');
            setNeedsGyroTap(true);
          }
        })
        .catch(() => {});

      return () => {
        cancelled = true;
        probeCleanup?.();
        if (gyroFallbackProbeTimerRef.current) {
          clearTimeout(gyroFallbackProbeTimerRef.current);
          gyroFallbackProbeTimerRef.current = null;
        }
        if (orientationDetachRef.current) {
          orientationDetachRef.current();
          orientationDetachRef.current = null;
        }
      };
    }

    const detach = attachOrientation();
    navigator.permissions
      ?.query?.({ name: 'gyroscope' })
      .then((perm) => {
        if (cancelled) return;
        if (perm?.state === 'denied') {
          setMotionPermission('denied');
          setNeedsGyroTap(true);
          setGyroFallbackActive(false);
        } else if (perm?.state === 'granted') {
          setMotionPermission('granted');
        }
      })
      .catch(() => {});
    scheduleGyroFallbackProbe(2400);
    return () => {
      cancelled = true;
      if (gyroFallbackProbeTimerRef.current) {
        clearTimeout(gyroFallbackProbeTimerRef.current);
        gyroFallbackProbeTimerRef.current = null;
      }
      detach();
    };
  }, [attachOrientation, scheduleGyroFallbackProbe, sensorsDeferred]);

  const enableIosGyro = useCallback(async () => {
    const withTimeout = (promise, ms = 4000) =>
      Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))
      ]);

    const hasRequestPerm =
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function';

    if (hasRequestPerm) {
      // IMPORTANT: Invoke DeviceOrientationEvent.requestPermission() FIRST synchronously inside
      // the user tap gesture (before screen.orientation.lock / enterFullscreen) so iOS Safari and
      // Chromium never lose the user activation token or stall permission resolution.
      try {
        const res = await withTimeout(DeviceOrientationEvent.requestPermission(), 4000);
        if (
          typeof DeviceMotionEvent !== 'undefined' &&
          typeof DeviceMotionEvent.requestPermission === 'function'
        ) {
          await withTimeout(
            DeviceMotionEvent.requestPermission().catch(() => 'ignored'),
            3000
          );
        }
        enterFullscreen();
        if (res === 'granted') {
          setMotionPermission('granted');
          setNeedsGyroTap(false);
          setGyroFallbackActive(false);
          setSensorBanner((prev) => (prev && /motion|gyro/i.test(prev) ? '' : prev));
          attachOrientation();
          scheduleGyroFallbackProbe(2600);
          return true;
        }
        if (res === 'denied') {
          setMotionPermission('denied');
          setNeedsGyroTap(true);
          setGyroFallbackActive(false);
          setSensorBanner(describeMotionError('denied'));
          return false;
        }
        // Timeout or non-standard response: still attempt attaching orientation listeners so
        // browsers whose requestPermission shim doesn't resolve can still calibrate smoothly.
        setNeedsGyroTap(false);
        attachOrientation();
        scheduleGyroFallbackProbe(1800);
        return true;
      } catch {
        enterFullscreen();
        // If requestPermission threw (e.g. non-iOS shim), attach orientation listeners and probe
        setNeedsGyroTap(false);
        attachOrientation();
        scheduleGyroFallbackProbe(1800);
        return false;
      }
    }

    // Standard browsers without requestPermission: re-check Permissions API & re-attach listeners
    enterFullscreen();
    try {
      const perm = await navigator.permissions?.query?.({ name: 'gyroscope' });
      if (perm?.state === 'denied') {
        setMotionPermission('denied');
        setNeedsGyroTap(true);
        setGyroFallbackActive(false);
        setSensorBanner(describeMotionError('denied'));
        return false;
      }
    } catch {
      // ignore unsupported permission descriptor
    }
    setNeedsGyroTap(false);
    setGyroFallbackActive(false);
    setSensorBanner((prev) => (prev && /motion|gyro/i.test(prev) ? '' : prev));
    attachOrientation();
    scheduleGyroFallbackProbe(2400);
    return true;
  }, [attachOrientation, enterFullscreen, scheduleGyroFallbackProbe]);

  // Unified single-tap sensor activation used by the onboarding walkthrough & sensor gate card.
  // Calls motion permission FIRST synchronously inside the user gesture, then starts Camera + GPS.
  const activateArSensors = useCallback(async () => {
    calibrationDismissedReasonRef.current = '';
    setCalibrationDismissedReason('');
    setCalibrationStuckHint(false);
    calibrationProgressMonitorRef.current = createCalibrationProgressMonitorState();
    setCalibrationStartedAt(Date.now());
    const motionPromise = enableIosGyro();
    const cameraPromise = cameraReadyRef.current
      ? Promise.resolve(true)
      : refreshCamera({ reason: 'manual', force: true });
    refreshLocationNow({ notifyNearby: true, force: true });
    const [motionOk, camOk] = await Promise.all([motionPromise, cameraPromise]);
    return { motionOk: Boolean(motionOk), cameraOk: Boolean(camOk) };
  }, [enableIosGyro, refreshCamera, refreshLocationNow]);

  const resetSpatialDrawOrigin = useCallback(() => {
    const pf = positionFilterRef.current;
    spatialDrawTrackerRef.current.resetOrigin({
      currentEnu: pf?.initialized ? { east: pf.east, north: pf.north } : null
    });
  }, []);

  // Recenter ONLY re-anchors spatial draw origin when no piece is locked, keeping
  // GPS-anchored lands & existing placed artwork strictly locked in real world space!
  const recenterAim = useCallback(() => {
    resetSpatialDrawOrigin();
    if (orientationFusionRef.current.initialized) {
      const headingDeg = orientationFusionRef.current.getTrueHeadingDeg();
      draftYawOffsetRef.current = -(headingDeg * Math.PI) / 180;
    } else if (rawOrientationRef.current) {
      draftYawOffsetRef.current = ((rawOrientationRef.current.alpha || 0) * Math.PI) / 180;
    } else {
      fallbackEulerRef.current = { yaw: 0, pitch: 0 };
    }
  }, [resetSpatialDrawOrigin]);

  const adjustCompassNudge = useCallback(
    (deltaDeg) => {
      orientationFusionRef.current.adjustManualYawNudgeDeg(deltaDeg);
      syncSensorStatus();
    },
    [syncSensorStatus]
  );

  const resetCompassNudge = useCallback(() => {
    orientationFusionRef.current.setManualYawNudgeDeg(0);
    syncSensorStatus();
  }, [syncSensorStatus]);

  const releaseCameraForWebXr = useCallback(async () => {
    webxrStartingRef.current = true;
    cameraOpIdRef.current += 1;
    clearRetryTimer();
    clearGestureResume();
    clearRvfcWatcher();
    tearingDownCameraRef.current = true;
    detachTrackListeners();
    const oldStream = cameraStreamRef.current;
    cameraStreamRef.current = null;
    const videoEl = videoRef.current;
    const attachedStream = videoEl?.srcObject || null;
    stopMediaStreamTracks(oldStream);
    if (attachedStream && attachedStream !== oldStream) {
      stopMediaStreamTracks(attachedStream);
    }
    flushVideoElement(videoEl);
    tearingDownCameraRef.current = false;
    // Give Android Camera2 HAL a brief moment to release the exclusive rear camera handle
    // before ARCore / WebXR immersive-ar opens its passthrough camera session.
    await new Promise((resolve) => setTimeout(resolve, 90));
  }, [clearGestureResume, clearRetryTimer, clearRvfcWatcher, detachTrackListeners]);

  const cancelWebXrCameraHold = useCallback(() => {
    webxrStartingRef.current = false;
    if (!webxrActiveRef.current && !cameraSuspendedBridgeRef.current?.current) {
      refreshCameraRef.current?.({ reason: 'webxr_start_failed', force: true });
    }
  }, []);

  const setWebxrState = useCallback(
    (active) => {
      const wasActive = webxrActiveRef.current;
      const next = Boolean(active);
      webxrActiveRef.current = next;
      webxrStartingRef.current = false;
      polRef.current.setWebxrActive(next);
      setWebxrActive(next);
      setSceneScan(polRef.current.getSceneCoverage());
      if (next) {
        cameraReadyRef.current = true;
        setCameraReady(true);
        setCameraRecovering(false);
        setCameraPermission('granted');
        setSensorBanner((prev) => (prev && /camera/i.test(prev) ? '' : prev));
        calibrationHealthRef.current.cameraDownSinceMs = 0;
        calibrationHealthRef.current.occludedSinceMs = 0;
        // Ensure no lingering getUserMedia camera track fights Android Camera2 ARCore passthrough
        tearingDownCameraRef.current = true;
        detachTrackListeners();
        const lingeringStream = cameraStreamRef.current;
        cameraStreamRef.current = null;
        const videoEl = videoRef.current;
        const attachedStream = videoEl?.srcObject || null;
        stopMediaStreamTracks(lingeringStream);
        if (attachedStream && attachedStream !== lingeringStream) {
          stopMediaStreamTracks(attachedStream);
        }
        flushVideoElement(videoEl);
        tearingDownCameraRef.current = false;
      } else if (wasActive) {
        if (calibrationStateRef.current === 'calibrated' && orbKeyframesRef.current.size > 0) {
          calibrationHealthRef.current.relocalizingSinceMs = Date.now();
          calibrationHealthRef.current.relocalizingReason = 'webxr_lost';
          calibrationHealthRef.current.relocalizingMeta = {};
          calibrationStateRef.current = 'relocalizing';
          setCalibrationState('relocalizing');
        }
        if (!cameraSuspendedBridgeRef.current?.current) {
          refreshCameraRef.current?.({ reason: 'webxr_ended', force: true });
        }
      }
      syncSensorStatus();
    },
    [detachTrackListeners, syncSensorStatus]
  );

  const resetOrbKeyframes = useCallback(() => {
    orbKeyframesRef.current.clear();
    setOrbStatus((prev) => ({ ...prev, keyframes: 0, features: 0, relocalizedInliers: 0 }));
  }, []);

  const invalidateScanPreviewCaches = useCallback(() => {
    lastUnmappedMaskRef.current = '';
    lastScanUiRef.current = {
      coveragePct: -1,
      scannedCount: -1,
      optimal: false,
      cursorX: -1,
      cursorY: -1,
      hint: ''
    };
  }, []);

  const notifyMappingViewLeft = useCallback(() => {
    if (mappingRestartPromptRef.current) return;
    if (!leaveCheckpointRef.current) {
      leaveCheckpointRef.current = polRef.current.captureScanCheckpoint(locationRef.current);
    }
    pendingReturnCheckRef.current = false;
  }, []);

  const notifyMappingViewReturned = useCallback(() => {
    invalidateScanPreviewCaches();

    if (mappingRestartPromptRef.current) {
      lastUnmappedMaskRef.current = '0'.repeat(48);
      setUnmappedGrid(Array(48).fill(false));
      setScanBoxCollapsed(false);
      ensureCameraLiveRef.current?.({
        reason: 'mapping_return_pending_restart',
        allowRestart: true
      });
      return;
    }

    const checkpoint = leaveCheckpointRef.current;
    if (!checkpoint || (checkpoint.scannedCount <= 0 && !checkpoint.optimal)) {
      leaveCheckpointRef.current = null;
      pendingReturnCheckRef.current = false;
      const cov = polRef.current.getSceneCoverage();
      setSceneScan(cov);
      if (cov.optimal) {
        lastUnmappedMaskRef.current = '0'.repeat(48);
        setUnmappedGrid(Array(48).fill(false));
      } else {
        const vpGrid = polRef.current.getViewportUnmappedGrid(8, 6);
        lastUnmappedMaskRef.current = vpGrid.map((b) => (b ? '1' : '0')).join('');
        setUnmappedGrid(vpGrid);
      }
      ensureCameraLiveRef.current?.({ reason: 'mapping_return', allowRestart: true });
      return;
    }

    // Immediate accuracy-aware physical relocation check
    const immediateCheck = polRef.current.evaluateMovementSince(checkpoint, {
      location: locationRef.current,
      visualDHash: ''
    });
    if (immediateCheck.movedSubstantially) {
      leaveCheckpointRef.current = null;
      pendingReturnCheckRef.current = false;
      const lossDetails = buildCalibrationLossDetails('relocated', {
        distanceMeters: immediateCheck.distanceMeters
      });
      if (orbKeyframesRef.current.size > 0 && calibrationStateRef.current === 'calibrated') {
        calibrationHealthRef.current.relocalizingSinceMs = Date.now();
        calibrationHealthRef.current.relocalizingReason = 'relocated';
        calibrationHealthRef.current.relocalizingMeta = {
          distanceMeters: immediateCheck.distanceMeters
        };
        calibrationStateRef.current = 'relocalizing';
        setCalibrationState('relocalizing');
        ensureCameraLiveRef.current?.({ reason: 'mapping_return_relocalizing', allowRestart: true });
        return;
      }
      calibrationStateRef.current = 'lost';
      setCalibrationState('lost');
      setCalibrationLoss(lossDetails);
      const mergedPrompt = { ...immediateCheck, ...lossDetails };
      mappingRestartPromptRef.current = mergedPrompt;
      setMappingRestartPrompt(mergedPrompt);
      setScanBoxCollapsed(false);
      lastUnmappedMaskRef.current = '0'.repeat(48);
      setUnmappedGrid(Array(48).fill(false));
      ensureCameraLiveRef.current?.({ reason: 'mapping_return_moved', allowRestart: true });
      return;
    }

    // Defer secondary check until fresh post-return frame arrives (never interrupts unless GPS moved)
    leaveCheckpointRef.current = { ...checkpoint, returnedAt: Date.now() };
    pendingReturnCheckRef.current = true;
    const cov = polRef.current.getSceneCoverage();
    setSceneScan(cov);
    if (!cov.optimal) {
      const vpGrid = polRef.current.getViewportUnmappedGrid(8, 6);
      lastUnmappedMaskRef.current = vpGrid.map((b) => (b ? '1' : '0')).join('');
      setUnmappedGrid(vpGrid);
    }
    ensureCameraLiveRef.current?.({ reason: 'mapping_return', allowRestart: true });
  }, [invalidateScanPreviewCaches]);

  notifyMappingViewLeftRef.current = notifyMappingViewLeft;
  notifyMappingViewReturnedRef.current = notifyMappingViewReturned;

  const orbWorkerSupported = typeof Worker !== 'undefined';
  const calibrationReadiness = useMemo(
    () =>
      evaluateCalibrationReadiness({
        cameraReady: Boolean(cameraReady || webxrActive),
        cameraFrames: webxrActive
          ? Math.max(4, polStats.frames, polRef.current.cameraFrames || 0, polRef.current.webxrFrames || 0)
          : Math.max(polStats.frames, polRef.current.cameraFrames || 0),
        sceneContrast: polRef.current.sceneContrast || 0,
        horizonLuminance: polRef.current.horizonLuminance ?? 128,
        meanLuminance: polRef.current.meanLuminance ?? null,
        needsGyroTap,
        motionPermission,
        orientationInitialized: Boolean(
          orientationFusionRef.current?.initialized ||
            rawOrientationRef.current ||
            (polRef.current.gyroSamples || 0) > 0
        ),
        gyroSamples: Math.max(polStats.gyro, polRef.current.gyroSamples || 0),
        gyroFallbackActive,
        webxrActive,
        scannedCount: sceneScan?.scannedCount || 0,
        orbKeyframes: orbStatus?.keyframes || 0,
        orbFeatures: orbStatus?.features || 0,
        orbWorkerSupported,
        elapsedScanningMs: Math.max(0, Date.now() - calibrationStartedAt),
        gpsAccuracyM: location?.accuracy ?? null,
        hasLocation: Boolean(location),
        magneticInterference: Boolean(sensorStatus?.magneticInterference),
        sweepHint: sceneScan?.hint,
        hasSharedCalibrationPrior: Boolean(orbStatus?.sharedPriorAvailable),
        sharedStructuralScore: Number(orbStatus?.sharedStructuralScore || 0),
        sharedOrbInliers: Number(orbStatus?.relocalizedInliers || 0)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      cameraReady,
      polStats.frames,
      polStats.gyro,
      needsGyroTap,
      motionPermission,
      gyroFallbackActive,
      webxrActive,
      sceneScan?.scannedCount,
      sceneScan?.optimal,
      sceneScan?.hint,
      orbStatus?.keyframes,
      orbStatus?.features,
      orbStatus?.sharedPriorAvailable,
      orbStatus?.sharedStructuralScore,
      orbStatus?.relocalizedInliers,
      orbWorkerSupported,
      calibrationStartedAt,
      calibrationElapsedTick,
      location,
      sensorStatus?.magneticInterference
    ]
  );
  calibrationReadinessRef.current = calibrationReadiness;

  const isForegroundCalibrationVisible = useCallback(
    () =>
      !calibrationPausedBridgeRef.current?.current &&
      !mappingPausedBridgeRef.current?.current &&
      !overlayCalBridgeRef.current?.current &&
      !calibrationDismissedReasonRef.current &&
      (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
    []
  );

  // Fire a subtle micro-tick haptic as each new logo tile lights up during active foreground calibration.
  const prevScannedForHapticRef = useRef(0);
  useEffect(() => {
    const curScanned = Number(sceneScan?.scannedCount || 0);
    if (calibrationState !== 'calibrating' || mappingRestartPrompt) {
      prevScannedForHapticRef.current = curScanned;
      return;
    }
    const prevScanned = prevScannedForHapticRef.current;
    prevScannedForHapticRef.current = curScanned;
    if (
      curScanned > prevScanned &&
      cameraReady &&
      !calibrationReadiness.sufficient &&
      isForegroundCalibrationVisible()
    ) {
      triggerHaptic('calTile');
    }
  }, [
    calibrationState,
    sceneScan?.scannedCount,
    mappingRestartPrompt,
    cameraReady,
    calibrationReadiness.sufficient,
    isForegroundCalibrationVisible
  ]);

  const dismissCalibrationFallback = useCallback((reason = 'too_dark') => {
    const clean = String(reason || 'too_dark');
    calibrationDismissedReasonRef.current = clean;
    setCalibrationDismissedReason(clean);
    setCalibrationStuckHint(false);
    mappingRestartPromptRef.current = null;
    setMappingRestartPrompt(null);
    setCalibrationLoss(null);
    lastUnmappedMaskRef.current = '0'.repeat(48);
    setUnmappedGrid(Array(48).fill(false));
  }, []);

  const clearCalibrationDismissed = useCallback(() => {
    calibrationDismissedReasonRef.current = '';
    setCalibrationDismissedReason('');
    setCalibrationStuckHint(false);
    calibrationProgressMonitorRef.current = createCalibrationProgressMonitorState();
  }, []);

  const prevCalibrationReadyRef = useRef(false);
  useEffect(() => {
    const isSufficient = Boolean(calibrationReadiness.sufficient && !mappingRestartPrompt);
    if (isSufficient && calibrationStateRef.current === 'calibrating') {
      calibrationStateRef.current = 'calibrated';
      setCalibrationState('calibrated');
      setCalibrationLoss(null);
      calibrationDismissedReasonRef.current = '';
      setCalibrationDismissedReason('');
      setCalibrationStuckHint(false);
      calibrationProgressMonitorRef.current = createCalibrationProgressMonitorState();
      calibrationHealthRef.current = createCalibrationHealthState();
      calibratedAnchorLocRef.current = locationRef.current ? { ...locationRef.current } : null;
      if (calibrationReadiness.quickLocked && !polRef.current.getSceneCoverage().optimal) {
        const lockedCov = polRef.current.completeQuickLock();
        lastScanUiRef.current = {
          coveragePct: lockedCov.coveragePct,
          scannedCount: lockedCov.scannedCount,
          optimal: lockedCov.optimal,
          cursorX: lockedCov.cursorX,
          cursorY: lockedCov.cursorY,
          hint: lockedCov.hint
        };
        setSceneScan(lockedCov);
        lastUnmappedMaskRef.current = '0'.repeat(48);
        setUnmappedGrid(Array(48).fill(false));
      }
      if (isForegroundCalibrationVisible()) {
        triggerHaptic('calLock');
      }
      setScanBoxCollapsed(true);
      setCalibrationJustLocked(true);
      if (justLockedTimerRef.current) clearTimeout(justLockedTimerRef.current);
      justLockedTimerRef.current = setTimeout(() => {
        justLockedTimerRef.current = null;
        setCalibrationJustLocked(false);
      }, 1500);
      prevCalibrationReadyRef.current = true;
      return;
    }

    // Legacy direct-state sync compatibility (e.g. sceneScan.optimal set programmatically)
    const wasReady = prevCalibrationReadyRef.current;
    if (!wasReady && sceneScan?.optimal && !mappingRestartPrompt && calibrationReadiness.sufficient) {
      setScanBoxCollapsed(true);
      prevCalibrationReadyRef.current = true;
    } else if (wasReady && (!sceneScan?.optimal || Boolean(mappingRestartPrompt))) {
      setScanBoxCollapsed(false);
      prevCalibrationReadyRef.current = false;
    }
  }, [
    calibrationReadiness.sufficient,
    calibrationReadiness.quickLocked,
    mappingRestartPrompt,
    sceneScan?.optimal,
    isForegroundCalibrationVisible
  ]);

  useEffect(() => {
    if (mappingRestartPrompt) {
      setScanBoxCollapsed(false);
    }
  }, [mappingRestartPrompt]);

  const markCalibrationLost = useCallback((code = 'manual', meta = {}) => {
    const loss = buildCalibrationLossDetails(code, meta);
    calibrationStateRef.current = 'lost';
    prevScannedForHapticRef.current = 0;
    setCalibrationState('lost');
    setCalibrationLoss(loss);
    mappingRestartPromptRef.current = loss;
    setMappingRestartPrompt(loss);
    setScanBoxCollapsed(false);
    lastUnmappedMaskRef.current = '0'.repeat(48);
    setUnmappedGrid(Array(48).fill(false));
  }, []);

  const restartSceneMapping = useCallback(
    async ({ reason = 'manual', refreshCameraFeed = true } = {}) => {
      leaveCheckpointRef.current = null;
      pendingReturnCheckRef.current = false;
      mappingRestartPromptRef.current = null;
      prevScannedForHapticRef.current = 0;
      setMappingRestartPrompt(null);
      setCalibrationLoss(null);
      setCalibrationJustLocked(false);
      calibrationDismissedReasonRef.current = '';
      setCalibrationDismissedReason('');
      setCalibrationStuckHint(false);
      calibrationProgressMonitorRef.current = createCalibrationProgressMonitorState();
      calibrationHealthRef.current = createCalibrationHealthState();
      calibratedAnchorLocRef.current = null;
      calibrationStateRef.current = 'calibrating';
      setCalibrationState('calibrating');
      setCalibrationStartedAt(Date.now());
      mappingCompletedNoticeShownRef.current = false;
      invalidateScanPreviewCaches();

      const freshCov = polRef.current.resetSceneScan({ preserveGps: true });
      resetOrbKeyframes();
      setSceneScan(freshCov);
      setUnmappedGrid(Array(48).fill(false));
      setPolStats((prev) => ({ frames: 0, gyro: prev.gyro, flow: 0 }));
      setScanBoxCollapsed(false);

      if (orientationFusionRef.current.initialized) {
        draftYawOffsetRef.current = -(orientationFusionRef.current.getTrueHeadingDeg() * Math.PI) / 180;
      } else if (rawOrientationRef.current) {
        draftYawOffsetRef.current = ((rawOrientationRef.current.alpha || 0) * Math.PI) / 180;
      }

      if (refreshCameraFeed) {
        const videoEl = videoRef.current;
        const videoLive = Boolean(
          videoEl &&
            videoEl.readyState >= 2 &&
            videoEl.videoWidth > 0 &&
            !videoEl.paused
        );
        if (!videoLive) {
          await refreshCameraRef.current?.({
            reason: `mapping_restart_${reason}`,
            force: true
          });
        } else {
          ensureCameraLiveRef.current?.({
            reason: `mapping_restart_${reason}`,
            allowRestart: true
          });
          const snap = polRef.current.sampleCameraFrame(videoEl);
          if (snap) {
            const cov = polRef.current.getSceneCoverage();
            setPolStats({
              frames: snap.cameraFrames,
              gyro: snap.gyroSamples,
              flow: Math.round(snap.opticalFlowCorrelation * 100)
            });
            setSceneScan(cov);
            const vpGrid = polRef.current.getViewportUnmappedGrid(8, 6);
            lastUnmappedMaskRef.current = vpGrid.map((b) => (b ? '1' : '0')).join('');
            setUnmappedGrid(vpGrid);
          }
        }
      }

      return freshCov;
    },
    [invalidateScanPreviewCaches, resetOrbKeyframes]
  );

  const calibrationReady = calibrationState === 'calibrated';
  const motionReady = Boolean(calibrationReadiness?.checks?.motion);

  return {
    videoRef,
    polRef,
    orbTrackerRef,
    orbKeyframesRef,
    orbPackCacheRef,
    latestOrbProofRef,
    rawOrientationRef,
    yawOffsetRef,
    draftYawOffsetRef,
    orientationFusionRef,
    positionFilterRef,
    spatialDrawTrackerRef,
    resetSpatialDrawOrigin,
    fallbackEulerRef,
    sensorStatus,
    adjustCompassNudge,
    resetCompassNudge,
    webxrSupported,
    webxrActive,
    webxrActiveRef,
    releaseCameraForWebXr,
    cancelWebXrCameraHold,
    setWebxrState,
    locationRef,
    lastLocationTsRef,
    cameraReadyRef,
    cameraReady,
    cameraRecovering,
    cameraPermission,
    motionPermission,
    locationPermission,
    motionReady,
    activateArSensors,
    isOnline,
    retryCameraAccess: initCamera,
    refreshCamera,
    ensureCameraLive,
    reattachVideoStream,
    sensorBanner,
    setSensorBanner,
    needsGyroTap,
    gyroFallbackActive,
    enableIosGyro,
    recenterAim,
    location,
    setLocation,
    refreshLocationNow,
    polStats,
    sceneScan,
    setSceneScan,
    scanBoxCollapsed,
    setScanBoxCollapsed,
    unmappedGrid,
    setUnmappedGrid,
    lastUnmappedMaskRef,
    mappingCompletedNoticeShownRef,
    lastScanUiRef,
    mappingRestartPrompt,
    setMappingRestartPrompt,
    calibrationState,
    calibrationStartedAt,
    calibrationReady,
    calibrationReadiness,
    calibrationLoss,
    calibrationJustLocked,
    calibrationDismissedReason,
    calibrationTooDarkEvent,
    calibrationStuckEvent,
    calibrationStuckHint,
    dismissCalibrationFallback,
    clearCalibrationDismissed,
    markCalibrationLost,
    notifyMappingViewLeft,
    notifyMappingViewReturned,
    restartSceneMapping,
    orbStatus,
    setOrbStatus,
    resetOrbKeyframes,
    passkeyCount,
    setPasskeyCount,
    passkeyBusy,
    refreshPasskeyStatus,
    handleEnrollPasskey,
    enterFullscreen
  };
}
