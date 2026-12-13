import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_SIGHT_MAX_DISTANCE_M,
  haversineMeters
} from '../../../shared/chatPolicy.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api } from '../utils/api.js';
import { getActionCooldown } from '../utils/abusePow.js';
import { exitDomFullscreenSafely, resumeVideoElementPlayback } from '../utils/cameraRecovery.js';
import {
  ORB_DEFAULT_MAX_REPROJ_ERR_PX,
  unwrapOrbPackCacheEntry
} from '../utils/orbMatcher.js';
import { buildGoogleMapsLandUrl } from '../utils/landMapHelpers.js';
import { isWithinDirectionsRange } from '../utils/landDirectionsQr.js';
import { formatDistance, resolveUnitSystem } from '../utils/measurementUnits.js';
import { dispatchErrorResolveAction } from '../utils/errorResolution.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import {
  decryptPinnedIpfsBatch,
  getOrCreateDeviceIdentity,
  loadLocalRoomKeyAsync,
  signParcelPresenceProof,
  signSightProof,
  wrapRoomKeyForRecipient
} from '../utils/chatCrypto.js';
import { isWebAuthnSupported, requestPasskeyAssertion } from '../utils/passkeyClient.js';

export const CHAT_PENDING_GRANTS_POLL_MS = 150000;

/**
 * Manages background E2EE ECDH key-wrap auto-granting, AR Pinned IPFS message unlocking
 * (including server-verified ORB descriptors and inline Passkey enrollment/retry),
 * and launching camera-locked sculpture chat.
 */
export function useChat({
  user,
  mode,
  arTargetedSculpture,
  locationRef,
  cameraReadyRef,
  webxrActiveRef = null,
  ensureCameraLive = null,
  polRef,
  videoRef,
  orbPackCacheRef,
  orbTrackerRef,
  latestOrbProofRef,
  handleEnrollPasskey,
  onQueueChatAfterCalibration = null,
  setArSelectHint,
  showTemporaryHint
}) {
  const [chatSelection, setChatSelection] = useState(null);
  const [arPinPreview, setArPinPreview] = useState(null);
  const [pinUnlockNonce, setPinUnlockNonce] = useState(0);
  const arPinCacheRef = useRef(new Map());

  // Background ECDH key-wrap loop for sculptures whose K_room is held locally on this phone
  useEffect(() => {
    if (!user?.id) return undefined;
    let active = true;
    let lastCheckedAt = 0;
    async function processPending() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (getActionCooldown('chat_admin').active || getActionCooldown('global').active) return;
      const nowMs = Date.now();
      if (nowMs - lastCheckedAt < 12000) return;
      lastCheckedAt = nowMs;
      try {
        const res = await api.listPendingChatGrants();
        const grants = res.grants || [];
        if (!grants.length || !active) return;
        const identity = await getOrCreateDeviceIdentity(user.id);
        for (const reqGrant of grants) {
          if (!active) break;
          if (getActionCooldown('chat_admin').active || getActionCooldown('global').active) break;
          if (reqGrant.sightDistanceM > 75 || reqGrant.sightScore < 45) continue;
          const roomKeyB64 = await loadLocalRoomKeyAsync(
            user.id,
            reqGrant.sculptureId,
            reqGrant.keyEpoch
          );
          if (!roomKeyB64) continue;
          const { wrappedKeyJson, grantSig } = await wrapRoomKeyForRecipient({
            roomKeyB64,
            sculptureId: reqGrant.sculptureId,
            keyEpoch: reqGrant.keyEpoch,
            recipientEcdhPubJwk: reqGrant.requesterEcdhPubJwk,
            recipientPubFp: reqGrant.requesterPubFp,
            grantorIdentity: identity
          });
          await api.submitSculptureChatGrant(reqGrant.sculptureId, {
            targetGrantId: reqGrant.id,
            wrappedKeyJson,
            grantorEcdhPubJwk: identity.ecdhPublicJwk,
            grantorSignPubJwk: identity.signPublicJwk,
            grantSig
          });
        }
      } catch {
        // non-blocking background auto-grant
      }
    }
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        processPending();
      }
    };
    const initTimer = setTimeout(processPending, 1800);
    const intervalId = setInterval(processPending, CHAT_PENDING_GRANTS_POLL_MS);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      active = false;
      clearTimeout(initTimer);
      clearInterval(intervalId);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [user?.id]);

  // Automatic IRL AR unlock of Pinned IPFS Message batches when aiming at a parcel sculpture
  useEffect(() => {
    const sc = arTargetedSculpture?.sculpture;
    if (mode !== 'preview' || !sc?.id) {
      setArPinPreview(null);
      return undefined;
    }
    const summary = sc.pinSummary;
    const seq = Number(summary?.batchSeq || 0);
    const cacheKey = `${sc.id}:${seq}`;
    const cached = arPinCacheRef.current.get(cacheKey);
    if (cached) {
      setArPinPreview(cached);
      return undefined;
    }
    if (!summary?.hasPins) {
      setArPinPreview({
        sculptureId: sc.id,
        status: 'none',
        pins: [],
        batchSeq: 0,
        meta: summary || null,
        error: '',
        needsPasskey: false
      });
      return undefined;
    }
    if (!user?.id) {
      setArPinPreview({
        sculptureId: sc.id,
        status: 'locked',
        pins: [],
        batchSeq: seq,
        meta: summary,
        error: `Sign in & visit this land in person to unlock Pinned Messages.`,
        needsPasskey: false
      });
      return undefined;
    }

    let cancelled = false;
    setArPinPreview({
      sculptureId: sc.id,
      status: 'loading',
      pins: [],
      batchSeq: seq,
      meta: summary,
      error: '',
      needsPasskey: false
    });

    (async () => {
      try {
        const idObj = await getOrCreateDeviceIdentity(user.id);
        const ownerWallets = [user?.walletAddress, user?.customPayoutAddress]
          .filter(Boolean)
          .map((a) => a.toLowerCase());
        const ownerAddr = String(sc.recipientAddress || sc.ownerAddress || '').toLowerCase();
        if (ownerAddr && ownerWallets.includes(ownerAddr)) {
          const sealRes = await api.getOwnerPinSeal(sc.id);
          if (sealRes.encryptedBatch && !cancelled) {
            const dec = await decryptPinnedIpfsBatch({
              encryptedBatch: sealRes.encryptedBatch,
              parcelSealKeyB64: sealRes.parcelSealKeyB64,
              sculptureId: sc.id,
              parcelId: sc.parcelId,
              geohash: sc.geohash
            });
            const nextState = {
              sculptureId: sc.id,
              status: 'unlocked',
              pins: dec.pins || [],
              batchSeq: dec.batchSeq || seq,
              meta: sealRes.meta || summary,
              error: '',
              needsPasskey: false
            };
            arPinCacheRef.current.set(cacheKey, nextState);
            setArPinPreview(nextState);
          }
          return;
        }

        const loc = locationRef.current;
        const polSnap = polRef.current?.getSnapshot ? polRef.current.getSnapshot() : {};
        if (!cameraReadyRef.current || !loc) {
          throw new Error(`Point live AR camera on site inside ${sc.parcelId} to decrypt.`);
        }

        const unsignedSight = {
          selectionMethod: 'ar-camera-raycast',
          rayHit: true,
          inFrustum: true,
          cameraReady: true,
          cameraFrames: Math.max(3, polSnap.cameraFrames || 0),
          opticalFlowCorrelation: polSnap.opticalFlowCorrelation ?? 0.65,
          visualDHash: polSnap.visualDHash || '',
          lat: loc.lat,
          lng: loc.lng,
          altitude: loc.altitude ?? null,
          rayHitDistanceM: arTargetedSculpture?.distanceM ?? null,
          selectedAt: new Date().toISOString()
        };
        const freshSight = await signSightProof(idObj, {
          sculptureId: sc.id,
          parcelId: sc.parcelId,
          sightProof: unsignedSight
        });
        const ch = await api.issueParcelPinChallenge(sc.id, {
          lat: loc.lat,
          lng: loc.lng,
          deviceProfile: { isMobile: true }
        });
        let orbProof = latestOrbProofRef.current;
        const cachedEntry = unwrapOrbPackCacheEntry(orbPackCacheRef.current.get(sc.parcelId));
        const effectiveMaxErr = Number(
          ch.maxReprojErrPx ||
            cachedEntry.effectivePolicy?.maxReprojErrPx ||
            ORB_DEFAULT_MAX_REPROJ_ERR_PX
        );
        if (cachedEntry.anchorPack && videoRef.current?.readyState >= 2) {
          const freshOrb = await orbTrackerRef.current?.matchLiveFrame(
            videoRef.current,
            cachedEntry.anchorPack,
            { maxReprojErr: effectiveMaxErr }
          );
          if (freshOrb?.descriptorDigest) {
            orbProof = {
              descriptorDigest: freshOrb.descriptorDigest,
              inlierCount: freshOrb.inlierCount,
              reprojectionErrorPx: freshOrb.reprojectionErrorPx,
              poseCorrectionYawRad: freshOrb.poseCorrectionYawRad || 0,
              matchedDescriptors: Array.isArray(freshOrb.matchedDescriptors)
                ? freshOrb.matchedDescriptors
                : []
            };
          }
        }
        const hasUsableOrbProof = Boolean(
          orbProof?.descriptorDigest &&
            (!ch.descriptorDigest || orbProof.descriptorDigest === ch.descriptorDigest) &&
            Array.isArray(orbProof.matchedDescriptors) &&
            orbProof.matchedDescriptors.length > 0
        );
        let webauthnAssertion = null;
        if (ch.webauthnRequired) {
          webauthnAssertion = await requestPasskeyAssertion(
            ch.challengeNonce,
            ch.allowedCredentialIds || []
          );
        }
        const signed = await signParcelPresenceProof(idObj, {
          sculptureId: sc.id,
          parcelId: sc.parcelId,
          geohash: sc.geohash,
          challengeId: ch.challengeId,
          challengeNonce: ch.challengeNonce,
          sightProof: freshSight,
          polSnapshot: polSnap
        });
        const unlocked = await api.unlockPinnedIpfsBatch(sc.id, {
          ...signed,
          ...(hasUsableOrbProof ? { orbProof } : {}),
          ...(webauthnAssertion ? { webauthnAssertion } : {}),
          deviceProfile: { isMobile: true }
        });
        if (!cancelled && unlocked.encryptedBatch && unlocked.parcelSealKeyB64) {
          const dec = await decryptPinnedIpfsBatch({
            encryptedBatch: unlocked.encryptedBatch,
            parcelSealKeyB64: unlocked.parcelSealKeyB64,
            sculptureId: sc.id,
            parcelId: sc.parcelId,
            geohash: sc.geohash
          });
          const nextState = {
            sculptureId: sc.id,
            status: 'unlocked',
            pins: dec.pins || [],
            batchSeq: dec.batchSeq || seq,
            meta: unlocked.meta || summary,
            orbStatus: unlocked.orbStatus || ch.orbStatus || '',
            upgradePath: unlocked.upgradePath || ch.upgradePath || '',
            error: '',
            needsPasskey: false
          };
          arPinCacheRef.current.set(cacheKey, nextState);
          setArPinPreview(nextState);
        }
      } catch (err) {
        if (!cancelled) {
          const msg =
            err.message || `Visit this land in person to unlock Pinned Messages.`;
          const needsPasskey = /passkey/i.test(msg) && isWebAuthnSupported();
          setArPinPreview({
            sculptureId: sc.id,
            status: 'locked',
            pins: [],
            batchSeq: seq,
            meta: summary,
            error: msg,
            needsPasskey
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    arTargetedSculpture?.distanceM,
    arTargetedSculpture?.sculpture,
    cameraReadyRef,
    latestOrbProofRef,
    locationRef,
    mode,
    orbPackCacheRef,
    orbTrackerRef,
    pinUnlockNonce,
    polRef,
    user,
    videoRef
  ]);

  const enrollPasskeyAndRetryPinUnlock = useCallback(async () => {
    try {
      const ok = await handleEnrollPasskey?.();
      if (ok) {
        arPinCacheRef.current.clear();
        setPinUnlockNonce((n) => n + 1);
        showTemporaryHint('🛡️ Passkey enrolled — re-checking parcel unlock...');
      }
    } catch (err) {
      showTemporaryHint(err.message || 'Passkey enrollment cancelled.');
    }
  }, [handleEnrollPasskey, showTemporaryHint]);

  const openCameraSelectedChat = useCallback(
    (sc, rayHitDistanceM = null, pinPreviewData = null) => {
      if (!sc) return false;
      // Chat is strictly Land-only: block raw 3D object/sculpture targets that were not
      // resolved as a canonical Land chat target (`resolveLandChatTarget` or `GLAND-...`).
      const hasLandTargetIdentity = Boolean(
        sc.isLandChatTarget ||
          sc.isParcelChat ||
          /^GLAND-/i.test(String(sc.id || '').trim())
      );
      if (!hasLandTargetIdentity || !String(sc.parcelId || '').trim()) {
        return false;
      }
      const notifyBlocked = (msg, opts = {}) => {
        showTemporaryHint?.(msg);
        notifySettingsSaved(msg, { tone: 'warning', durationMs: 6800, ...opts });
        return false;
      };
      const loc = locationRef.current;
      const videoEl = videoRef?.current || null;
      const liveStream = videoEl?.srcObject || null;
      const hasLiveVideoTrack = Boolean(
        liveStream?.getVideoTracks?.().some((t) => t?.readyState === 'live')
      );
      const isWebXrLive = Boolean(webxrActiveRef?.current);
      const isCameraLive = Boolean(cameraReadyRef.current || isWebXrLive || hasLiveVideoTrack);

      if (!isCameraLive) {
        const pendingAction = {
          actionType: 'enable_camera',
          parcelId: sc?.parcelId || '',
          chatTarget: sc,
          rayHitDistanceM,
          pinPreviewData,
          returnToChat: true,
          source: 'chat',
          code: 'no_camera'
        };
        onQueueChatAfterCalibration?.(pendingAction);
        ensureCameraLive?.({ reason: 'open_land_chat', allowRestart: true });
        return notifyBlocked(
          'Turn on your live mobile AR camera to confirm you are on site and unlock Chat.',
          {
            title: 'Turn On AR Camera to Chat',
            code: 'no_camera',
            actionType: 'enable_camera',
            actionLabel: '📷 Enable AR Camera',
            onAction: () => {
              onQueueChatAfterCalibration?.(pendingAction);
              dispatchErrorResolveAction(pendingAction);
              ensureCameraLive?.({ reason: 'open_land_chat_retry', allowRestart: true });
            }
          }
        );
      }
      if (hasLiveVideoTrack && videoEl?.paused) {
        resumeVideoElementPlayback(videoEl, liveStream).catch(() => {});
      }
      if (!loc) {
        return notifyBlocked(
          'Enable GPS location so we can confirm you are at this Land before unlocking chat.',
          {
            title: 'Enable Location to Chat',
            code: 'no_gps'
          }
        );
      }
      const targetLat = Number(sc.lat ?? sc.centerLat);
      const targetLng = Number(sc.lng ?? sc.centerLng);
      const landLabel = resolveLandDisplayName(
        {
          customName: sc.parcelName || sc.customName || sc.landDisplayName || '',
          firstSculptureTitle: sc.title || ''
        },
        { defaultName: sc.title || 'this land' }
      );
      if (Number.isFinite(targetLat) && Number.isFinite(targetLng)) {
        const centerDistM = haversineMeters(loc.lat, loc.lng, targetLat, targetLng);
        const effectiveDistM =
          rayHitDistanceM !== null && Number.isFinite(Number(rayHitDistanceM))
            ? Math.min(centerDistM, Math.max(0, Number(rayHitDistanceM)))
            : centerDistM;
        if (effectiveDistM > CHAT_SIGHT_MAX_DISTANCE_M) {
          const mapsUrl = buildGoogleMapsLandUrl(targetLat, targetLng);
          const uSys = resolveUnitSystem({ location: loc }).unitSystem;
          const distLabel = formatDistance(effectiveDistM, uSys);
          const withinLabel = formatDistance(CHAT_SIGHT_MAX_DISTANCE_M, uSys);
          const allowDir = Boolean(mapsUrl && isWithinDirectionsRange(effectiveDistM));
          return notifyBlocked(
            `You're ${distLabel} from "${landLabel}" — walk within ${withinLabel} in person to unlock Chat.`,
            {
              title: 'Move Closer to Chat',
              code: 'out_of_range',
              ...(allowDir
                ? {
                    actionType: 'get_directions',
                    actionLabel: '🧭 Get Directions',
                    actionHref: mapsUrl,
                    directionsUrl: mapsUrl
                  }
                : {})
            }
          );
        }
      }

      // Immediately sample live video frames on demand so users standing on a land
      // (including WebXR 6-DoF or View-in-AR / Map entry) NEVER get blocked by stale cameraFrames=0!
      let polSnap = polRef.current?.getSnapshot ? polRef.current.getSnapshot() : {};
      if (
        videoEl &&
        videoEl.readyState >= 2 &&
        videoEl.videoWidth > 0 &&
        !videoEl.paused &&
        typeof polRef.current?.sampleCameraFrame === 'function' &&
        (polSnap.cameraFrames || 0) < 2
      ) {
        try {
          polRef.current.sampleCameraFrame(videoEl);
          polRef.current.sampleCameraFrame(videoEl);
          polSnap = polRef.current.getSnapshot();
        } catch {
          // ignore transient canvas read failure
        }
      }
      const effectiveFrames = Math.max(2, Number(polSnap.cameraFrames || 0));

      // Exit DOM fullscreen cleanly before opening keyboard-driven full-screen Land Chat
      exitDomFullscreenSafely();

      setArSelectHint('');
      setChatSelection({
        sculpture: sc,
        pinData:
          pinPreviewData?.sculptureId === sc.id
            ? {
                unlocked: pinPreviewData.status === 'unlocked',
                pins: pinPreviewData.pins || [],
                batchSeq: pinPreviewData.batchSeq || 0,
                meta: pinPreviewData.meta || sc.pinSummary || null,
                error: pinPreviewData.error || ''
              }
            : null,
        sightProof: {
          selectionMethod: 'ar-camera-raycast',
          rayHit: true,
          inFrustum: true,
          cameraReady: true,
          cameraFrames: effectiveFrames,
          opticalFlowCorrelation: Number.isFinite(Number(polSnap.opticalFlowCorrelation))
            ? Number(polSnap.opticalFlowCorrelation)
            : 0.65,
          visualDHash: polSnap.visualDHash || '',
          lat: loc.lat,
          lng: loc.lng,
          altitude: loc.altitude ?? null,
          rayHitDistanceM:
            rayHitDistanceM !== null && Number.isFinite(Number(rayHitDistanceM))
              ? Math.round(Number(rayHitDistanceM) * 100) / 100
              : null,
          selectedAt: new Date().toISOString()
        }
      });
      return true;
    },
    [
      cameraReadyRef,
      ensureCameraLive,
      locationRef,
      onQueueChatAfterCalibration,
      polRef,
      setArSelectHint,
      showTemporaryHint,
      videoRef,
      webxrActiveRef
    ]
  );

  return {
    chatSelection,
    setChatSelection,
    arPinPreview,
    arPinCacheRef,
    enrollPasskeyAndRetryPinUnlock,
    openCameraSelectedChat
  };
}
