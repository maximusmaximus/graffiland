import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { resolveLandDisplayName } from '../../../../shared/landVolume.mjs';
import { sanitizeApiErrorMessage } from '../../utils/api.js';
import {
  buildSculptureOgShareUrl,
  buildSculptureShareUrl,
  copyToClipboard
} from '../../utils/clipboard.js';
import { openShareHub } from '../../utils/shareHistory.js';
import { hasWebGLSupport } from '../../utils/loadMapLibre.js';
import { shouldAvoidSecondWebGlInPublishModal } from '../../utils/mobileGpuBudget.js';
import { isWebAuthnSupported } from '../../utils/passkeyClient.js';
import { useSafeBackdropClose } from '../../utils/modalBackdropGuard.js';
import { exitDomFullscreenSafely } from '../../utils/cameraRecovery.js';
import { scrollFieldInsideContainer } from '../../utils/virtualKeyboardOverlay.js';
import { useVisualViewportLayout } from '../../hooks/useVisualViewportLayout.js';
import { projectVoxelsToIsoCubes } from '../../utils/sculptureThumbnailRenderer.js';
import { dispatchErrorResolveAction, resolveErrorNextAction } from '../../utils/errorResolution.js';
import { useActionCooldown } from '../../utils/abusePow.js';
import { isLandOwnedByUser } from '../../utils/landMapHelpers.js';
import { formatShortLength, useMeasurementUnits } from '../../utils/measurementUnits.js';
import {
  computePublishPreSubmitFitPreview,
  formatCleanDimensionTriple,
  formatEdgeDistanceLabel,
  formatPublishFitWarning,
  formatPublishOverlapWarning,
  formatScaleFactor,
  formatScalePercentLabel,
  localizePublishErrorText
} from '../../utils/publishFitFormatting.js';
import { resolvePublishedShareTarget } from '../../utils/publishedShareHelpers.js';
import { EmojiInput, EmojiTextarea } from '../EmojiField.jsx';
import BarcodeIcon from '../BarcodeIcon.jsx';
import ShareIcon from '../ShareIcon.jsx';
import EthAddressBadge from '../EthAddressBadge.jsx';
import InfoTip from '../InfoTip.jsx';
import ScrollEdgeFade, { useScrollEdgeFade } from '../ScrollEdgeFade.jsx';
import InstagramIcon from '../InstagramIcon.jsx';
import { GlobalNotificationBell } from '../NotificationCenter.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import XeroIcon from '../XeroIcon.jsx';
import InstagramStoryShareModal from './InstagramStoryShareModal.jsx';
import PublishCelebrationBurst from './PublishCelebrationBurst.jsx';
import PublishQrShareModal from './PublishQrShareModal.jsx';

const LazySculptureViewer3D = React.lazy(() => import('../SculptureViewer3D.jsx'));

const PREVIEW_SPIN_RESUME_DELAY_MS = 2000;

export default function PublishSculptureModal({
  config,
  user,
  voxels,
  placedCatalogItem = null,
  artTransformScale = 1,
  artPreviewUrl = '',
  polStats,
  location,
  orbStatus,
  activeQuest = null,
  selectedPlinthSlot = null,
  activeTargetLand = null,
  edgeNearbyLands = [],
  publishLandMode = null,
  selectedEdgeParcelId = '',
  onChangePublishLandMode = null,
  onSelectEdgeParcel = null,
  upstairsAnchorDyM = 0,
  anchorOnViewerFloor = true,
  onToggleAnchorOnViewerFloor = null,
  passkeyCount,
  passkeyBusy,
  onEnrollPasskey,
  title = '',
  setTitle = () => {},
  description = '',
  setDescription = () => {},
  cluePrompt = '',
  setCluePrompt = () => {},
  clueAnswer = '',
  setClueAnswer = () => {},
  termsAccepted = false,
  setTermsAccepted = () => {},
  publishing = false,
  publishError = '',
  setPublishError = () => {},
  publishFitIssue = null,
  publishOverlapIssue = null,
  onSwitchToConflictLand = null,
  onAutoFitAndMove = null,
  mintReceipt,
  mcpPairingsState = { mcpActive: false, activePairing: null, pairings: [] },
  agentPublishPrompt,
  draftsBusy,
  draftStatusText,
  onSubmitPublish,
  onCopyAgentPublishPrompt,
  onManualSaveDraft,
  onOpenInfo,
  onOpenPair,
  onOpenManageLand,
  onOpenLandChat = null,
  onViewInARPreview,
  onRequestLogin = null,
  onShowHint,
  returnLabel = 'Back to Drawing',
  elevated = false,
  isMobile = false,
  onClose
}) {
  const { unitSystem } = useMeasurementUnits(location);
  const policy = config?.policy;
  const safeVoxels = useMemo(() => (Array.isArray(voxels) ? voxels : []), [voxels]);
  const hasPublishableArt = safeVoxels.length > 0 || Boolean(placedCatalogItem);
  const wordCount = useMemo(
    () => (description.trim() ? description.trim().split(/\s+/).filter(Boolean).length : 0),
    [description]
  );
  const safeEdgeLands = useMemo(
    () => (Array.isArray(edgeNearbyLands) ? edgeNearbyLands.filter((l) => l?.parcelId) : []),
    [edgeNearbyLands]
  );
  const hasEdgeToggle = safeEdgeLands.length > 0;
  const effectiveLandMode = hasEdgeToggle
    ? publishLandMode === 'new'
      ? 'new'
      : 'existing'
    : publishLandMode === 'new'
    ? 'new'
    : activeTargetLand
    ? 'existing'
    : 'new';
  const selectedEdgeLand = useMemo(() => {
    if (!hasEdgeToggle) return null;
    const cleanSel = String(selectedEdgeParcelId || '').trim().toUpperCase();
    if (cleanSel) {
      const hit = safeEdgeLands.find(
        (l) => String(l.parcelId || '').trim().toUpperCase() === cleanSel
      );
      if (hit) return hit;
    }
    return safeEdgeLands[0] || null;
  }, [hasEdgeToggle, safeEdgeLands, selectedEdgeParcelId]);
  const effectiveTargetLand = hasEdgeToggle
    ? effectiveLandMode === 'existing'
      ? selectedEdgeLand || activeTargetLand
      : null
    : activeTargetLand;
  const isAddingToExistingLand = Boolean(effectiveTargetLand);
  const isCreatingNewLand = !isAddingToExistingLand;
  const targetLandName = effectiveTargetLand
    ? resolveLandDisplayName(effectiveTargetLand, { fallback: 'Land' })
    : '';
  const edgePrimaryLandName = selectedEdgeLand
    ? resolveLandDisplayName(selectedEdgeLand, { fallback: 'Nearby Land' })
    : '';
  const edgePrimaryDistLabel =
    selectedEdgeLand && Number.isFinite(Number(selectedEdgeLand.edgeDistanceMetersExact))
      ? formatEdgeDistanceLabel(selectedEdgeLand.edgeDistanceMetersExact, unitSystem)
      : '';
  const targetLandFrozen = Boolean(effectiveTargetLand?.isFrozen);
  const preSubmitFitPreview = useMemo(() => {
    if (
      mintReceipt ||
      !isAddingToExistingLand ||
      targetLandFrozen ||
      !hasPublishableArt ||
      publishFitIssue ||
      publishOverlapIssue
    ) {
      return null;
    }
    return computePublishPreSubmitFitPreview({
      targetLand: effectiveTargetLand,
      voxels: safeVoxels,
      placedCatalogItem,
      modelScaleMultiplier: artTransformScale
    });
  }, [
    mintReceipt,
    isAddingToExistingLand,
    targetLandFrozen,
    hasPublishableArt,
    publishFitIssue,
    publishOverlapIssue,
    effectiveTargetLand,
    safeVoxels,
    placedCatalogItem,
    artTransformScale
  ]);
  const isFormReadyToSubmit = Boolean(
    user &&
      hasPublishableArt &&
      !targetLandFrozen &&
      String(title || '').trim() &&
      String(description || '').trim() &&
      termsAccepted
  );
  const publishCooldown = useActionCooldown('publish');
  const landCreateCooldown = useActionCooldown('land_create');
  const activePublishCooldown =
    isCreatingNewLand && landCreateCooldown.active ? landCreateCooldown : publishCooldown;
  const backdropCloseProps = useSafeBackdropClose(onClose);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [showReceiptMore, setShowReceiptMore] = useState(false);
  const [qrShareOpen, setQrShareOpen] = useState(false);
  const [instaStoryOpen, setInstaStoryOpen] = useState(false);
  const [webglReady] = useState(() => hasWebGLSupport());
  const [previewYaw, setPreviewYaw] = useState(0);
  const [previewPitch, setPreviewPitch] = useState(0);
  const [thumbInteracted, setThumbInteracted] = useState(false);
  const [autoSpinPaused, setAutoSpinPaused] = useState(false);
  const [secretQuestionEnabled, setSecretQuestionEnabled] = useState(() =>
    isCreatingNewLand &&
    Boolean(String(cluePrompt || '').trim() || String(clueAnswer || '').trim())
  );
  const prevIsAddingRef = useRef(isAddingToExistingLand);
  useEffect(() => {
    const wasAdding = prevIsAddingRef.current;
    prevIsAddingRef.current = isAddingToExistingLand;
    if (isAddingToExistingLand) {
      setSecretQuestionEnabled(false);
    } else if (wasAdding && (String(cluePrompt || '').trim() || String(clueAnswer || '').trim())) {
      setSecretQuestionEnabled(true);
    }
  }, [isAddingToExistingLand, cluePrompt, clueAnswer]);
  const thumbDragRef = useRef(null);
  const spinResumeTimerRef = useRef(null);
  const focusScrollTimersRef = useRef(new Set());
  const viewport = useVisualViewportLayout(true, { preferVirtualKeyboardOverlay: true });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const modalCardRef = useRef(null);
  const titleInputRef = useRef(null);
  const [securityExpanded, setSecurityExpanded] = useState(false);
  const modalScroll = useScrollEdgeFade([
    mintReceipt?.sculpture?.id || '',
    secretQuestionEnabled,
    securityExpanded,
    publishError,
    agentPublishPrompt?.requestId || '',
    mcpPairingsState.mcpActive
  ]);
  const bindModalCardRef = (node) => {
    modalCardRef.current = node;
    modalScroll.ref.current = node;
  };

  const mintReceiptId = String(mintReceipt?.sculpture?.id || mintReceipt?.mint?.tokenId || '');
  useEffect(() => {
    setShowReceiptMore(false);
    setQrShareOpen(false);
    setInstaStoryOpen(false);
    if (!mintReceiptId) return undefined;
    // Blur any open text input so virtual keyboard collapses immediately, and snap the
    // Published Art card right back to scrollTop=0 so "🎊 Published Art" + square 3D
    // showcase are always front-and-center (never left scrolled below the fold!).
    try {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      if (typeof window !== 'undefined' && (window.scrollX || window.scrollY)) {
        window.scrollTo?.(0, 0);
      }
    } catch {
      // ignore non-DOM environments
    }
    const scrollToTop = () => {
      if (modalCardRef.current) {
        modalCardRef.current.scrollTop = 0;
      }
    };
    scrollToTop();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(scrollToTop)
        : 0;
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [mintReceiptId]);

  // Lock background page scroll, exit DOM fullscreen if active (no-op in WebXR :xr-overlay),
  // and mark document as publish-modal-open so mobile virtual keyboards sit strictly flush
  // against the Publish sheet with zero gap and zero AR camera bleed underneath.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    exitDomFullscreenSafely();
    try {
      if (typeof window !== 'undefined' && (window.scrollX || window.scrollY)) {
        window.scrollTo?.(0, 0);
      }
    } catch {
      // ignore non-scrollable environments
    }
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html?.style?.overflow || '';
    const prevBodyOverflow = body?.style?.overflow || '';
    if (html?.style) html.style.overflow = 'hidden';
    if (body?.style) body.style.overflow = 'hidden';
    html?.classList?.add('publish-modal-open');
    body?.classList?.add('publish-modal-open');
    const focusTimers = focusScrollTimersRef.current;
    return () => {
      for (const tid of focusTimers) clearTimeout(tid);
      focusTimers.clear();
      html?.classList?.remove('publish-modal-open');
      body?.classList?.remove('publish-modal-open');
      if (html?.style) html.style.overflow = prevHtmlOverflow;
      if (body?.style) body.style.overflow = prevBodyOverflow;
    };
  }, []);

  // Always start publish sheet at top with focus cleanly on Title (never Description!)
  // using preventScroll: true so mobile keyboards never shove the viewport upward.
  useEffect(() => {
    if (mintReceipt) return undefined;
    if (modalCardRef.current) {
      modalCardRef.current.scrollTop = 0;
    }
    const focusTitle = () => {
      const el = titleInputRef.current;
      if (el && typeof el.focus === 'function') {
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      }
      if (modalCardRef.current) {
        modalCardRef.current.scrollTop = 0;
      }
    };
    focusTitle();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(focusTitle)
        : 0;
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [mintReceipt]);

  const layoutInnerH =
    typeof window !== 'undefined' && Number.isFinite(Number(window.innerHeight))
      ? Math.round(Number(window.innerHeight))
      : 0;
  const vkOverlayActive = Boolean(viewport.vkOverlaysContent && !viewport.viewportShrunk);
  const publishKeyboardPad = vkOverlayActive
    ? viewport.vkInsetHeight > 0
      ? `${viewport.vkInsetHeight + 48}px`
      : viewport.inputFocused
      ? '42dvh'
      : '0px'
    : '';
  const needsVisualViewportPin =
    !vkOverlayActive &&
    (viewport.top > 0 ||
      viewport.left > 0 ||
      (viewport.height > 0 && layoutInnerH > 0 && viewport.height < layoutInnerH - 20));
  const backdropStyle = needsVisualViewportPin
    ? {
        top: `${viewport.top}px`,
        left: `${viewport.left}px`,
        height: `${viewport.height}px`,
        width: viewport.width > 0 ? `${viewport.width}px` : '100%',
        bottom: 'auto',
        right: 'auto'
      }
    : vkOverlayActive
    ? {
        '--publish-keyboard-pad': publishKeyboardPad
      }
    : undefined;

  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === 'Escape' && !publishing && !qrShareOpen && !instaStoryOpen) {
        e.preventDefault();
        if (elevated) e.stopPropagation();
        onClose?.();
      }
    }
    window.addEventListener('keydown', handleKeyDown, Boolean(elevated));
    return () => window.removeEventListener('keydown', handleKeyDown, Boolean(elevated));
  }, [elevated, instaStoryOpen, onClose, publishing, qrShareOpen]);

  const recipientWallet = user?.activeMintRecipient || user?.walletAddress || '';
  const [newLandHeaderDismissed, setNewLandHeaderDismissed] = useState(false);

  useEffect(() => {
    setNewLandHeaderDismissed(false);
  }, [effectiveTargetLand?.parcelId, mintReceipt?.sculpture?.id]);

  const isPublishedView = Boolean(mintReceipt);
  const publishedShareTarget = useMemo(
    () => (mintReceipt ? resolvePublishedShareTarget(mintReceipt) : null),
    [mintReceipt]
  );
  const isOwnPublishedLand = Boolean(
    mintReceipt &&
      (!mintReceipt.addedToExistingLand ||
        mintReceipt.mintedNewLand ||
        mintReceipt.isLandOwner ||
        isLandOwnedByUser(effectiveTargetLand, { user }))
  );
  const celebrationKey = mintReceipt
    ? String(mintReceipt?.sculpture?.id || mintReceipt?.mint?.tokenId || 'published-art')
    : '';

  const isolatedPreviewUrl = mintReceipt
    ? mintReceipt.sculpture?.previewDataUrl || artPreviewUrl || ''
    : artPreviewUrl || placedCatalogItem?.previewImageUrl || '';
  const previewSourceVoxels = useMemo(
    () =>
      Array.isArray(mintReceipt?.sculpture?.voxels) && mintReceipt.sculpture.voxels.length > 0
        ? mintReceipt.sculpture.voxels
        : safeVoxels,
    [mintReceipt, safeVoxels]
  );
  const publishedCustomModel = mintReceipt?.sculpture?.customModel || null;
  const has3dModelData = Boolean(
    previewSourceVoxels.length > 0 || placedCatalogItem || publishedCustomModel?.format
  );
  // On mobile / iOS Safari, ARViewportCanvas already holds the live camera WebGL context underneath.
  // Mounting a second high-DPR Three.js renderer inside Publish triggers WebKit Jetsam OOM reloads
  // ("This website was reloaded because a problem occurred"). Use the crisp isolated snapshot and
  // zero-WebGL interactive isometric SVG turntable instead.
  const avoidSecondWebGl = shouldAvoidSecondWebGlInPublishModal({
    isMobile: Boolean(isMobile),
    hasIsolatedSnapshot: Boolean(isolatedPreviewUrl),
    hasVoxels: previewSourceVoxels.length > 0,
    hasPlacedCatalogItem: Boolean(placedCatalogItem || publishedCustomModel?.format)
  });
  const useInteractive3dPreview = Boolean(webglReady && has3dModelData && !avoidSecondWebGl);
  const previewSculptureObj = useMemo(() => {
    if (!useInteractive3dPreview) return null;
    if (mintReceipt?.sculpture) {
      if (publishedCustomModel?.format && previewSourceVoxels.length === 0) {
        return {
          ...mintReceipt.sculpture,
          modelType: 'custom-3d',
          voxels: [],
          customModel: publishedCustomModel
        };
      }
      return {
        ...mintReceipt.sculpture,
        id: mintReceipt.sculpture.id || 'published-art-voxels',
        title: mintReceipt.sculpture.title || title.trim() || 'Published Art',
        modelType: 'voxels',
        voxelCount: previewSourceVoxels.length,
        voxels: previewSourceVoxels
      };
    }
    if (placedCatalogItem && previewSourceVoxels.length === 0) {
      return {
        id: `draft-publish-${placedCatalogItem.id || 'model'}`,
        title: placedCatalogItem.title || title.trim() || 'Your Placed 3D Model',
        modelType: 'custom-3d',
        voxels: [],
        customModel: {
          format: placedCatalogItem.modelFormat || 'glb',
          downloadUrl: placedCatalogItem.modelUrl || placedCatalogItem.downloadUrl || '',
          scale: Number(placedCatalogItem.scale || 1)
        }
      };
    }
    return {
      id: 'draft-publish-voxels',
      title: title.trim() || 'Your New Art',
      modelType: 'voxels',
      voxelCount: previewSourceVoxels.length,
      voxels: previewSourceVoxels
    };
  }, [mintReceipt, placedCatalogItem, previewSourceVoxels, publishedCustomModel, title, useInteractive3dPreview]);
  const isoCubes = useMemo(() => {
    if (previewSourceVoxels.length === 0) return [];
    if (!isPublishedView && isolatedPreviewUrl && !thumbInteracted && !useInteractive3dPreview) {
      return [];
    }
    return projectVoxelsToIsoCubes(previewSourceVoxels, {
      width: 280,
      height: isPublishedView ? 280 : 170,
      maxCubes: 260,
      yawDeg: previewYaw,
      pitchDeg: previewPitch,
      marginFraction: isPublishedView ? 0.16 : 0.14,
      spinSafe: isPublishedView
    });
  }, [
    isPublishedView,
    isolatedPreviewUrl,
    previewPitch,
    previewSourceVoxels,
    previewYaw,
    thumbInteracted,
    useInteractive3dPreview
  ]);
  const showIsolatedPreview = Boolean(
    useInteractive3dPreview || isolatedPreviewUrl || isoCubes.length > 0 || placedCatalogItem
  );
  const showInteractiveSvg = Boolean(
    !useInteractive3dPreview &&
      isoCubes.length > 0 &&
      (isPublishedView || !isolatedPreviewUrl || thumbInteracted)
  );
  const isolatedPreviewKind = useInteractive3dPreview
    ? 'interactive-3d'
    : showInteractiveSvg
    ? 'voxel-iso'
    : isolatedPreviewUrl
    ? 'snapshot'
    : 'model-card';
  const isolatedPreviewTitle = placedCatalogItem
    ? placedCatalogItem.title || 'Your Placed 3D Model'
    : mintReceipt?.sculpture?.title || title.trim() || 'Your New Art';
  const canThumbRotatePreview = Boolean(has3dModelData);

  // Clean up any pending 2-second auto-spin resume timer on unmount
  useEffect(() => {
    return () => {
      if (spinResumeTimerRef.current) {
        clearTimeout(spinResumeTimerRef.current);
        spinResumeTimerRef.current = null;
      }
    };
  }, []);

  // Auto-spin the non-WebGL SVG fallback preview smoothly (slow 360° showcase loop)
  useEffect(() => {
    if (!canThumbRotatePreview || useInteractive3dPreview || !showInteractiveSvg || autoSpinPaused) {
      return undefined;
    }
    const stepDeg = isPublishedView ? 2 : 3;
    const intervalMs = isPublishedView ? 100 : 90;
    const timer = setInterval(() => {
      setPreviewYaw((prev) => (prev + stepDeg) % 360);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [autoSpinPaused, canThumbRotatePreview, isPublishedView, showInteractiveSvg, useInteractive3dPreview]);

  const pauseAutoSpinForInteraction = () => {
    if (spinResumeTimerRef.current) {
      clearTimeout(spinResumeTimerRef.current);
      spinResumeTimerRef.current = null;
    }
    setAutoSpinPaused(true);
  };

  const scheduleAutoSpinResume = () => {
    if (spinResumeTimerRef.current) {
      clearTimeout(spinResumeTimerRef.current);
    }
    spinResumeTimerRef.current = setTimeout(() => {
      spinResumeTimerRef.current = null;
      setAutoSpinPaused(false);
    }, PREVIEW_SPIN_RESUME_DELAY_MS);
  };

  const handleThumbPointerDown = (e) => {
    if (!canThumbRotatePreview) return;
    if (e.target?.closest?.('button')) return;
    pauseAutoSpinForInteraction();
    if (useInteractive3dPreview) return;
    thumbDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startYaw: previewYaw,
      startPitch: previewPitch
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic events
    }
  };

  const handleThumbPointerMove = (e) => {
    const drag = thumbDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      setThumbInteracted(true);
    }
    setPreviewYaw(Math.round(drag.startYaw + dx * 0.75));
    setPreviewPitch(Math.max(-55, Math.min(65, Math.round(drag.startPitch + dy * 0.45))));
  };

  const handleThumbPointerUp = (e) => {
    if (canThumbRotatePreview) {
      scheduleAutoSpinResume();
    }
    if (!thumbDragRef.current || thumbDragRef.current.pointerId !== e.pointerId) return;
    thumbDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleCardFocusCapture = (e) => {
    const fieldEl = e.target;
    const tag = String(fieldEl?.tagName || '').toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return;
    if (typeof window === 'undefined') return;
    const alignFocusedField = () => {
      const curVp = viewportRef.current;
      const overlaysNow = Boolean(curVp?.vkOverlaysContent && !curVp?.viewportShrunk);
      const bottomObstructionPx = overlaysNow
        ? curVp.vkInsetHeight > 0
          ? curVp.vkInsetHeight + 16
          : Math.round((window.innerHeight || 0) * 0.42)
        : 0;
      scrollFieldInsideContainer(modalCardRef.current, fieldEl, {
        bottomObstructionPx
      });
    };
    for (const delayMs of [160, 360]) {
      const tid = window.setTimeout(() => {
        focusScrollTimersRef.current.delete(tid);
        alignFocusedField();
      }, delayMs);
      focusScrollTimersRef.current.add(tid);
    }
  };

  const isolatedArtPreviewBlock = showIsolatedPreview ? (
    <div
      className={`publish-art-preview-card ${canThumbRotatePreview ? 'is-thumb-rotatable' : ''} ${
        isPublishedView ? 'is-published-square' : ''
      }`.trim()}
      data-testid="publish-isolated-art-preview"
      data-isolated-only="true"
      data-published-square={isPublishedView ? 'true' : 'false'}
      data-fit-margin={isPublishedView ? '0.15' : '0'}
      data-preview-kind={isolatedPreviewKind}
      data-thumb-interactive={canThumbRotatePreview ? 'true' : 'false'}
      data-auto-spin={autoSpinPaused ? 'paused' : 'active'}
      data-spin-resume-ms={String(PREVIEW_SPIN_RESUME_DELAY_MS)}
      data-preview-yaw={String(previewYaw)}
      data-preview-pitch={String(previewPitch)}
    >
      <div
        className={`publish-art-preview-stage ${isPublishedView ? 'is-published-square' : ''}`.trim()}
        onPointerDown={handleThumbPointerDown}
        onPointerMove={handleThumbPointerMove}
        onPointerUp={handleThumbPointerUp}
        onPointerCancel={handleThumbPointerUp}
      >
        {useInteractive3dPreview && previewSculptureObj ? (
          <div className="publish-art-preview-3d-wrap" data-testid="publish-art-preview-3d">
            <Suspense
              fallback={
                isolatedPreviewUrl ? (
                  <img
                    src={isolatedPreviewUrl}
                    alt={`Isolated preview of ${isolatedPreviewTitle}`}
                    className="publish-art-preview-img"
                    data-testid="publish-art-preview-img"
                  />
                ) : (
                  <div className="publish-art-preview-loading mono">Loading 3D preview…</div>
                )
              }
            >
              <LazySculptureViewer3D
                key={isPublishedView ? `published-showcase-${mintReceiptId || 'art'}` : 'draft-publish-preview'}
                sculpture={previewSculptureObj}
                voxels={previewSourceVoxels}
                height={isPublishedView ? 320 : viewport.keyboardOpen ? 116 : 204}
                fillHeight={isPublishedView}
                autoRotate={true}
                autoRotateSpeed={isPublishedView ? 0.85 : 1.4}
                autoRotateResumeDelayMs={PREVIEW_SPIN_RESUME_DELAY_MS}
                fitMarginFraction={isPublishedView ? 0.15 : 0}
                cleanShowcase={isPublishedView}
                isometricFocus={true}
                cameraFocus="model"
                showLandBounds={false}
                showEditGizmo={false}
                showArtworkCallouts={false}
                minimalMobileHud={true}
              />
            </Suspense>
          </div>
        ) : showInteractiveSvg ? (
          <svg
            className={`publish-art-preview-svg ${isPublishedView ? 'is-published-square' : ''}`.trim()}
            data-testid="publish-art-preview-voxel-svg"
            viewBox={isPublishedView ? '0 0 280 280' : '0 0 280 170'}
            role="img"
            aria-label={`Isolated preview of ${isolatedPreviewTitle}`}
          >
            {isoCubes.map((cube, idx) => (
              <g key={idx}>
                <polygon points={cube.left} fill={cube.leftFill} />
                <polygon points={cube.right} fill={cube.rightFill} />
                <polygon points={cube.top} fill={cube.topFill} />
              </g>
            ))}
          </svg>
        ) : isolatedPreviewUrl ? (
          <img
            src={isolatedPreviewUrl}
            alt={`Isolated preview of ${isolatedPreviewTitle}`}
            className="publish-art-preview-img"
            data-testid="publish-art-preview-img"
          />
        ) : (
          <div
            className="publish-art-preview-model-fallback"
            data-testid="publish-art-preview-model-fallback"
          >
            <XeroIcon emoji="🧊" size={34} />
            <strong>{placedCatalogItem?.title || isolatedPreviewTitle || 'Placed 3D Model'}</strong>
            <span className="mono">
              {String(
                placedCatalogItem?.modelFormat || publishedCustomModel?.format || 'GLB'
              ).toUpperCase()}
              {placedCatalogItem?.sourceName ? ` · ${placedCatalogItem.sourceName}` : ''}
            </span>
          </div>
        )}
        {!isPublishedView && (
          <>
            <span className="publish-art-preview-pill">
              <XeroIcon emoji={placedCatalogItem ? '🧊' : '🎨'} size={12} />
              <span>{placedCatalogItem ? 'Your Placed 3D Model' : 'Your New Art'}</span>
            </span>
            <span className="publish-art-preview-tag mono">
              {canThumbRotatePreview ? '👆 Drag to inspect' : 'Only your piece'}
            </span>
          </>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      <div
        className={`publish-modal-opaque-shield ${elevated ? 'is-elevated-showcase' : ''}`.trim()}
        data-testid="publish-opaque-shield"
        aria-hidden="true"
      />
      <div
        className={`modal-backdrop publish-modal-backdrop ${
          viewport.keyboardOpen ? 'is-keyboard-open' : ''
        } ${viewport.compact ? 'is-compact-viewport' : ''} ${
          vkOverlayActive ? 'is-vk-overlay' : ''
        } ${elevated ? 'is-elevated-showcase' : ''}`.trim()}
        data-testid="publish-sculpture-modal"
        data-publish-isolated="true"
        data-keyboard-open={viewport.keyboardOpen ? 'true' : 'false'}
        data-vk-overlay={vkOverlayActive ? 'true' : 'false'}
        data-vk-inset={String(viewport.vkInsetHeight || 0)}
        style={backdropStyle}
        {...backdropCloseProps}
      >
        <div
          ref={bindModalCardRef}
          className="modal-card publish-modal-card has-scroll-edge-fade"
          data-has-scroll-top={modalScroll.edges.top ? 'true' : 'false'}
          data-has-scroll-bottom={modalScroll.edges.bottom ? 'true' : 'false'}
          onScroll={modalScroll.onScroll}
          onClick={(e) => e.stopPropagation()}
          onFocusCapture={handleCardFocusCapture}
        >
        <ScrollEdgeFade position="top" visible={modalScroll.edges.top} />
        <div className="modal-header publish-modal-header">
          <div
            className="modal-header-actions publish-modal-top-left-actions"
            data-testid="publish-modal-header-actions"
          >
            <button
              type="button"
              className="btn publish-back-btn"
              data-testid="publish-back-btn"
              disabled={publishing}
              onClick={onClose}
              aria-label={returnLabel}
              title={returnLabel}
            >
              <XeroIcon emoji="⬅️" size={19} />
            </button>
            <GlobalNotificationBell compact testId="publish-modal-notif-bell-btn" />
            <button
              type="button"
              className="btn publish-close-btn"
              onClick={onClose}
              aria-label="Close publish sheet"
            >
              <XeroIcon emoji="❌" size={18} />
            </button>
          </div>
          <div className="publish-modal-title-group">
            <h3
              className="modal-title"
              style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}
            >
            {mintReceipt ? (
              <>
                <XeroIcon emoji="🎊" size={23} />
                <span>Published Art</span>
              </>
            ) : effectiveTargetLand ? (
              <>
                <XeroIcon emoji={targetLandFrozen ? '❄️' : '🎨'} size={23} />
                <span>
                  {targetLandFrozen ? `Frozen: ${targetLandName}` : `Add Art to ${targetLandName}`}
                </span>
              </>
            ) : (
              <>
                <XeroIcon emoji="🚀" size={23} />
                <span>Publish Art</span>
              </>
            )}
            {!mintReceipt && (
              <InfoTip title="Publish & Chain Details" mode="inline">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div>
                    {isMobile
                      ? 'Mints gas-free on Robinhood Chain (5% resale royalty).'
                      : 'Mints gas-free on IPFS & Robinhood Chain (5% resale royalty).'}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {polStats?.frames ?? 0} frames / {polStats?.flow ?? 0}% flow
                    {location?.altitude != null
                      ? ` · ${formatShortLength(location.altitude, unitSystem, { decimals: 0 })} alt`
                      : ''}
                    {orbStatus?.features >= 12
                      ? ` · ${orbStatus.keyframes}/3 ORB angles (${orbStatus.features} pts)`
                      : ''}
                  </div>
                </div>
              </InfoTip>
            )}
          </h3>
          </div>
          {mintReceipt?.sculpture?.id && (
            <div className="modal-header-actions publish-modal-right-actions">
              <button
                type="button"
                className={`btn ${shareLinkCopied ? 'is-copy-confirmed' : ''}`}
                data-testid="publish-header-share-btn"
                aria-label="Share published sculpture"
                title="Share (link, X, Instagram, QR & more)"
                onClick={async () => {
                  const shareUrl =
                    buildSculptureOgShareUrl({ sculptureId: mintReceipt.sculpture.id }) ||
                    buildSculptureShareUrl(mintReceipt.sculpture.id);
                  const opened = openShareHub({
                    kind: 'sculpture',
                    sculptureId: mintReceipt.sculpture.id,
                    parcelId: mintReceipt.sculpture.parcelId || '',
                    title: mintReceipt.sculpture.title || 'Published Art',
                    landName: publishedShareTarget?.landName || '',
                    parcelName: mintReceipt.sculpture.parcelName || '',
                    subtitle: publishedShareTarget?.landName || '',
                    shareUrl,
                    isOwnLand: isOwnPublishedLand,
                    onOpenInstaStory: () => setInstaStoryOpen(true),
                    onOpenQrModal: () => setQrShareOpen(true)
                  });
                  if (!opened) {
                    const ok = await copyToClipboard(shareUrl);
                    if (ok) {
                      setShareLinkCopied(true);
                      setTimeout(() => setShareLinkCopied(false), 1800);
                    }
                    onShowHint?.(ok ? 'Copied shareable link with OG preview!' : 'Copy unavailable');
                  }
                }}
              >
                {shareLinkCopied ? '✓' : <ShareIcon size={16} />}
              </button>
            </div>
          )}
        </div>

        {!mintReceipt && hasEdgeToggle && (
          <div
            className="publish-edge-land-card"
            data-testid="publish-edge-land-card"
            data-mode={effectiveLandMode}
            data-parcel-id={effectiveTargetLand?.parcelId || selectedEdgeLand?.parcelId || ''}
          >
            <div className="publish-edge-land-caption">
              <XeroIcon emoji="📍" size={14} />
              <span className="publish-edge-land-caption-text">
                Near <strong>{edgePrimaryLandName}</strong>
                {edgePrimaryDistLabel ? ` · ${edgePrimaryDistLabel}` : ''}
              </span>
              <InfoTip title="On the Edge of a Land">
                You&apos;re standing right outside an existing Land. Choose whether to add this art
                to <strong>{edgePrimaryLandName}</strong> or mint your own brand-new Land here.
              </InfoTip>
            </div>
            <div
              className="publish-edge-mode-toggle"
              data-testid="publish-land-mode-toggle"
              role="radiogroup"
              aria-label="Choose where to publish"
            >
              <button
                type="button"
                role="radio"
                aria-checked={effectiveLandMode === 'existing'}
                className={`publish-edge-mode-btn is-existing ${
                  effectiveLandMode === 'existing' ? 'is-active' : ''
                }`}
                data-testid="publish-mode-existing-btn"
                disabled={publishing}
                onClick={() => onChangePublishLandMode?.('existing')}
              >
                <XeroIcon emoji="🎨" size={14} />
                <span className="publish-edge-mode-label">Add to {edgePrimaryLandName}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={effectiveLandMode === 'new'}
                className={`publish-edge-mode-btn is-new ${
                  effectiveLandMode === 'new' ? 'is-active' : ''
                }`}
                data-testid="publish-mode-new-btn"
                disabled={publishing}
                onClick={() => onChangePublishLandMode?.('new')}
              >
                <XeroIcon emoji="🌱" size={14} />
                <span className="publish-edge-mode-label">Mint New Land</span>
              </button>
            </div>
            {effectiveLandMode === 'existing' && safeEdgeLands.length > 1 && (
              <div
                className="publish-edge-land-picker"
                data-testid="publish-edge-land-picker"
                role="group"
                aria-label="Choose nearby Land"
              >
                {safeEdgeLands.map((land) => {
                  const isSel =
                    String(land.parcelId || '').toUpperCase() ===
                    String(selectedEdgeLand?.parcelId || '').toUpperCase();
                  const lName = resolveLandDisplayName(land, { fallback: 'Land' });
                  const lDist = Number.isFinite(Number(land.edgeDistanceMetersExact))
                    ? formatEdgeDistanceLabel(land.edgeDistanceMetersExact, unitSystem)
                    : '';
                  return (
                    <button
                      key={land.parcelId}
                      type="button"
                      className={`publish-edge-land-chip ${isSel ? 'is-selected' : ''}`}
                      data-testid={`publish-edge-land-chip-${land.parcelId}`}
                      aria-pressed={isSel}
                      disabled={publishing}
                      onClick={() => onSelectEdgeParcel?.(land.parcelId)}
                    >
                      <span>{lName}</span>
                      {lDist ? <span className="publish-edge-land-chip-dist">{lDist}</span> : null}
                    </button>
                  );
                })}
              </div>
            )}
            {effectiveLandMode === 'existing' && targetLandFrozen && (
              <div className="publish-edge-frozen-note" role="status">
                <XeroIcon emoji="❄️" size={13} />
                <span>
                  {targetLandName} is frozen — switch to <strong>Mint New Land</strong> to publish nearby.
                </span>
              </div>
            )}
            {effectiveLandMode === 'existing' &&
              !targetLandFrozen &&
              Number(upstairsAnchorDyM) >= 1.0 &&
              typeof onToggleAnchorOnViewerFloor === 'function' && (() => {
                const dyM = Number(upstairsAnchorDyM);
                const dyLabel =
                  unitSystem === 'metric'
                    ? `+${Number(dyM.toFixed(1))} m`
                    : `+${Math.round(dyM * 3.28084)} ft`;
                return (
                  <label
                    className="publish-upstairs-floor-toggle"
                    data-testid="publish-upstairs-floor-toggle"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(anchorOnViewerFloor)}
                      onChange={(e) => onToggleAnchorOnViewerFloor(e.target.checked)}
                    />
                    <span>
                      <XeroIcon emoji="🏢" size={12} /> Place on my floor ({dyLabel} above land base)
                    </span>
                  </label>
                );
              })()}
          </div>
        )}

        {!mintReceipt && !hasEdgeToggle && isCreatingNewLand && !newLandHeaderDismissed && (
          <div
            className="publish-new-land-header-notice"
            data-testid="publish-new-land-header-notice"
            role="status"
          >
            <span className="publish-new-land-header-text">
              <XeroIcon emoji="🌱" size={17} />
              <span>This publish will create a new Land here.</span>
            </span>
            <button
              type="button"
              className="publish-new-land-header-dismiss"
              data-testid="publish-new-land-header-dismiss"
              aria-label="Dismiss new land message"
              title="Dismiss"
              onClick={() => setNewLandHeaderDismissed(true)}
            >
              ✕
            </button>
          </div>
        )}

        {mintReceipt ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <PublishCelebrationBurst triggerKey={celebrationKey} />
            {isolatedArtPreviewBlock}
            <div
              className="badge teal publish-congrats-badge"
              data-testid="publish-congrats-badge"
              style={{ alignSelf: 'flex-start' }}
            >
              <XeroIcon emoji="🎊" size={15} />{' '}
              {mintReceipt.addedToExistingLand
                ? `Congrats! Added art to "${publishedShareTarget?.landName || 'Land'}" & minted artwork!`
                : 'Congrats! Minted artwork & created your Land!'}
            </div>
            {mintReceipt.autoFitApplied && (
              <div
                className="badge"
                data-testid="publish-autofit-applied-badge"
                style={{
                  alignSelf: 'flex-start',
                  background: 'rgba(0, 245, 212, 0.14)',
                  borderColor: 'rgba(0, 245, 212, 0.45)',
                  color: 'var(--accent)',
                  fontSize: 11.5
                }}
              >
                <XeroIcon emoji="✨" size={13} />{' '}
                {mintReceipt.autoFitApplied.summary ||
                  'Auto-fitted and placed in an open spot inside this land without affecting existing art.'}
              </div>
            )}
            <div
              className="card publish-receipt-card"
              data-testid="publish-receipt-card"
              style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              <div>
                <strong>Title:</strong> {mintReceipt.sculpture.title}
              </div>
              <div className="publish-hosted-land-row">
                <div>
                  <strong>Hosted Land:</strong>{' '}
                  <span data-testid="publish-hosted-land-name">
                    {publishedShareTarget?.landName || 'Land'}
                  </span>
                </div>
                <button
                  type="button"
                  className="publish-receipt-more-btn"
                  data-testid="publish-receipt-more-btn"
                  aria-expanded={showReceiptMore}
                  onClick={() => setShowReceiptMore((prev) => !prev)}
                >
                  <span>{showReceiptMore ? 'Less' : 'More'}</span>
                  <span aria-hidden="true">{showReceiptMore ? '▴' : '▾'}</span>
                </button>
              </div>
              {showReceiptMore && (
                <div
                  className="publish-receipt-more-panel"
                  data-testid="publish-receipt-more-panel"
                >
                  {mintReceipt.mint?.tokenId !== undefined && mintReceipt.mint?.tokenId !== null && (
                    <div>
                      <strong>Token ID:</strong>{' '}
                      <span className="mono">#{mintReceipt.mint.tokenId}</span>
                    </div>
                  )}
                  <div>
                    <strong>Sculpture NFT:</strong> 100% yours (gas-free ERC-721 · 90% net resale)
                  </div>
                  <div>
                    <strong>Resale Fee:</strong> 5% (ERC-2981)
                  </div>
                  {!isMobile && mintReceipt.ipfs?.metadataCid && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>IPFS CID:</strong>{' '}
                      <EthAddressBadge
                        address={mintReceipt.ipfs.metadataCid}
                        prefixChars={8}
                        suffixChars={6}
                        testId="publish-receipt-cid"
                        copyTestId="publish-receipt-cid-copy-btn"
                        onCopied={(ok) => onShowHint?.(ok ? 'Copied IPFS CID!' : 'Copy unavailable')}
                      />
                    </div>
                  )}
                  {mintReceipt.mint?.txHash && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>Tx Hash:</strong>{' '}
                      <EthAddressBadge
                        address={mintReceipt.mint.txHash}
                        testId="publish-receipt-tx-hash"
                        copyTestId="publish-receipt-tx-copy-btn"
                        onCopied={(ok) => onShowHint?.(ok ? 'Copied tx hash!' : 'Copy unavailable')}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
            {mintReceipt.awakening && (
              <div
                className="card publish-xp-card"
                data-testid="publish-xp-card"
                style={{
                  fontSize: 12,
                  borderColor: mintReceipt.awakening.awakenedParcel
                    ? 'rgba(255, 107, 53, 0.7)'
                    : 'rgba(0, 245, 212, 0.4)'
                }}
              >
                <div className="publish-xp-header-row">
                  <span
                    style={{
                      fontWeight: 700,
                      color: mintReceipt.awakening.awakenedParcel ? '#ff9f1c' : 'var(--accent)'
                    }}
                  >
                    {mintReceipt.awakening.awakenedParcel
                      ? `🔥 First-Spark Awakening! (+${mintReceipt.awakening.xpAwarded} XP · 2x Rush)`
                      : `⚡ Published to Land (+${mintReceipt.awakening.xpAwarded} XP)`}
                  </span>
                  <InfoTip title="Land Rewards, NFT Ownership & First-Spark Stake" mode="popover">
                    <div data-testid="publish-qualified-info-body">
                      {mintReceipt.awakening.awakenedParcel &&
                      mintReceipt.awakening.firstSparkRights?.isFirstSparkAwakener ? (
                        <>
                          🔥 <strong>First-Spark Co-Curator unlocked!</strong> Your Mobile AR
                          artwork minted gas-free as your ERC-721 Sculpture NFT (100% custody). The
                          AI Agent keeps the permanent Land Deed (2% steward royalty), while you
                          permanently earn a <strong>1% First-Spark royalty</strong> (non-dilutable,
                          survives Deed transfers), your <strong>2% Human Contributor Pool</strong>{' '}
                          share, <strong>Co-Curator</strong> proposal voting,{' '}
                          <strong>protected artwork</strong>, and a{' '}
                          <strong>guaranteed founding Land DAO seat</strong>.
                        </>
                      ) : mintReceipt.awakening.qualifiesForContributorPool ? (
                        '✅ Qualified for permanent 2% Human Contributor Pool share on this Land (and your Mobile AR art minted gas-free as your ERC-721 Sculpture NFT).'
                      ) : (
                        `Your Mobile AR art minted gas-free as your ERC-721 Sculpture NFT. Sculpt at least ${mintReceipt.awakening.minVoxelsRequired || 3} voxels next time to unlock the 2% Human Contributor Pool share.`
                      )}
                      {mintReceipt.awakening.slotsUnlockedForAgent > 0
                        ? ` AI Steward unlocked +${mintReceipt.awakening.slotsUnlockedForAgent} more free land slots!`
                        : ''}
                    </div>
                  </InfoTip>
                </div>
                {mintReceipt.awakening.awakenedParcel &&
                  mintReceipt.awakening.firstSparkRights?.isFirstSparkAwakener && (
                    <div
                      data-testid="publish-first-spark-stake-summary"
                      style={{
                        marginTop: 6,
                        fontSize: 11,
                        lineHeight: 1.4,
                        color: 'var(--text)'
                      }}
                    >
                      ✅ Your NFT minted gas-free · Permanent <strong>1% First-Spark royalty</strong>{' '}
                      + <strong>2% Human Pool</strong> · <strong>Co-Curator</strong> &amp;{' '}
                      <strong>Guaranteed DAO Seat</strong>
                    </div>
                  )}
              </div>
            )}
            <div className="publish-receipt-actions-row">
              {typeof onViewInARPreview === 'function' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="publish-ar-btn"
                  aria-label="View in AR"
                  onClick={onViewInARPreview}
                >
                  <XeroIcon emoji="👁️" size={16} /> AR
                </button>
              )}
              <button
                type="button"
                className="btn"
                data-testid="publish-share-btn"
                aria-label="Share published artwork"
                onClick={() => {
                  const shareUrl =
                    buildSculptureOgShareUrl({ sculptureId: mintReceipt.sculpture.id }) ||
                    buildSculptureShareUrl(mintReceipt.sculpture.id);
                  openShareHub({
                    kind: 'sculpture',
                    sculptureId: mintReceipt.sculpture.id,
                    parcelId: mintReceipt.sculpture.parcelId || '',
                    title: mintReceipt.sculpture.title || 'Published Art',
                    landName: publishedShareTarget?.landName || '',
                    parcelName: mintReceipt.sculpture.parcelName || '',
                    subtitle: publishedShareTarget?.landName || '',
                    shareUrl,
                    isOwnLand: isOwnPublishedLand,
                    onOpenInstaStory: () => setInstaStoryOpen(true),
                    onOpenQrModal: () => setQrShareOpen(true)
                  });
                }}
              >
                <ShareIcon size={15} /> Share
              </button>
              <button
                type="button"
                className="btn publish-share-icon-btn"
                data-testid="publish-share-qr-btn"
                aria-label="Show QR code to share"
                title="Show QR code to share"
                onClick={() => setQrShareOpen(true)}
              >
                <BarcodeIcon size={17} />
              </button>
              <button
                type="button"
                className="btn publish-share-icon-btn is-instagram"
                data-testid="publish-share-insta-btn"
                aria-label="Share to Instagram Story"
                title="Share to Instagram Story"
                onClick={() => setInstaStoryOpen(true)}
              >
                <InstagramIcon size={17} />
              </button>
            </div>
            {(() => {
              const publishedParcelId = String(
                mintReceipt?.sculpture?.parcelId || mintReceipt?.parcelId || ''
              ).trim();
              const showManageBtn = typeof onOpenManageLand === 'function';
              const showChatBtn = Boolean(typeof onOpenLandChat === 'function' && publishedParcelId);
              if (!showManageBtn && !showChatBtn) return null;
              return (
                <div
                  className={`publish-receipt-land-pair${
                    showManageBtn && showChatBtn ? ' is-two-col' : ''
                  }`}
                  data-testid="publish-land-actions-pair"
                >
                  {showManageBtn && (
                    <button
                      type="button"
                      className="btn publish-receipt-land-btn is-manage"
                      data-testid="publish-manage-land-btn"
                      onClick={() => onOpenManageLand(publishedParcelId)}
                    >
                      <span className="publish-receipt-land-btn-title">
                        <XeroIcon emoji="⚙️" size={16} /> Manage Land
                      </span>{' '}
                      <span className="publish-receipt-land-btn-sub">
                        and Permissions <XeroIcon emoji="👀" size={14} />
                      </span>
                    </button>
                  )}
                  {showChatBtn && (
                    <button
                      type="button"
                      className="btn publish-receipt-land-btn is-chat"
                      data-testid="publish-land-chat-btn"
                      aria-label="Open Land Chat to leave messages for visitors"
                      title="Leave a message for visitors on this Land"
                      onClick={() =>
                        onOpenLandChat({
                          parcelId: publishedParcelId,
                          mintReceipt,
                          landName: publishedShareTarget?.landName || ''
                        })
                      }
                    >
                      <span className="publish-receipt-land-btn-title">
                        <XeroIcon emoji="💬" size={16} /> Chat
                      </span>{' '}
                      <span className="publish-receipt-land-btn-sub">Leave a message</span>
                    </button>
                  )}
                </div>
              );
            })()}
            <div className="publish-receipt-footer-row">
              <button
                type="button"
                className="btn publish-receipt-return-btn"
                data-testid="publish-return-prev-btn"
                onClick={onClose}
              >
                <span aria-hidden="true">←</span> {returnLabel}
              </button>
            </div>
            <PublishQrShareModal
              open={qrShareOpen}
              landName={publishedShareTarget?.landName || 'Land'}
              modelTitle={publishedShareTarget?.modelTitle || mintReceipt.sculpture.title || ''}
              shareUrl={publishedShareTarget?.shareUrl || ''}
              shareTargetType={publishedShareTarget?.shareTargetType || 'land'}
              onShowHint={onShowHint}
              onClose={() => setQrShareOpen(false)}
            />
            <InstagramStoryShareModal
              open={instaStoryOpen}
              mintReceipt={mintReceipt}
              activeTargetLand={effectiveTargetLand}
              previewSourceVoxels={previewSourceVoxels}
              placedCatalogItem={placedCatalogItem}
              landName={publishedShareTarget?.landName || 'Land'}
              modelTitle={publishedShareTarget?.modelTitle || mintReceipt.sculpture.title || ''}
              shareUrl={publishedShareTarget?.shareUrl || ''}
              shareTargetType={publishedShareTarget?.shareTargetType || 'land'}
              onShowHint={onShowHint}
              onClose={() => setInstaStoryOpen(false)}
            />
          </div>
        ) : (
          <form onSubmit={onSubmitPublish} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            {isolatedArtPreviewBlock}

            {placedCatalogItem && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="badge gold" data-testid="publish-catalog-item-badge">
                  <XeroIcon emoji="🧊" size={13} /> {placedCatalogItem.title}
                </span>
              </div>
            )}

            {!hasEdgeToggle && effectiveTargetLand && (
              <div
                className="card"
                data-testid="publish-target-land-banner"
                data-parcel-id={effectiveTargetLand.parcelId || ''}
                style={{
                  padding: '8px 11px',
                  fontSize: 12,
                  borderColor: targetLandFrozen
                    ? 'rgba(255, 92, 138, 0.72)'
                    : 'rgba(255, 209, 102, 0.72)',
                  background: targetLandFrozen
                    ? 'rgba(42, 10, 22, 0.88)'
                    : 'rgba(26, 20, 8, 0.88)'
                }}
              >
                <div
                  style={{
                    fontWeight: 700,
                    color: targetLandFrozen ? '#ffb3c1' : '#ffd166',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap'
                  }}
                >
                  <XeroIcon emoji={targetLandFrozen ? '❄️' : '🎨'} size={14} />
                  <span>
                    {targetLandFrozen
                      ? `${targetLandName} is frozen`
                      : `Adding Art to: ${targetLandName}`}
                  </span>
                  <InfoTip title={targetLandFrozen ? 'Frozen Land' : 'Adding to Existing Land'}>
                    {targetLandFrozen
                      ? 'This land is frozen by its owner — new art cannot be added here.'
                      : 'You are inside this existing land. Publishing attaches your art here and will not mint a new land.'}
                  </InfoTip>
                </div>
                {!targetLandFrozen &&
                  Number(upstairsAnchorDyM) >= 1.0 &&
                  typeof onToggleAnchorOnViewerFloor === 'function' && (() => {
                    const dyM = Number(upstairsAnchorDyM);
                    const dyLabel =
                      unitSystem === 'metric'
                        ? `+${Number(dyM.toFixed(1))} m`
                        : `+${Math.round(dyM * 3.28084)} ft`;
                    return (
                      <label
                        className="publish-upstairs-floor-toggle"
                        data-testid="publish-upstairs-floor-toggle"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(anchorOnViewerFloor)}
                          onChange={(e) => onToggleAnchorOnViewerFloor(e.target.checked)}
                        />
                        <span>
                          <XeroIcon emoji="🏢" size={12} /> Place on my floor ({dyLabel} above land base)
                        </span>
                      </label>
                    );
                  })()}
              </div>
            )}

            {activeQuest && (
              <div
                className="card"
                style={{
                  padding: '8px 11px',
                  fontSize: 12,
                  borderColor: activeQuest.firstSparkBoost
                    ? 'rgba(255, 107, 53, 0.7)'
                    : 'rgba(0, 245, 212, 0.45)'
                }}
              >
                <div
                  style={{
                    fontWeight: 700,
                    color: activeQuest.firstSparkBoost ? '#ff9f1c' : 'var(--accent)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>{activeQuest.badgeLabel || '🎨 Quest Active'} · {activeQuest.title}</span>
                  <InfoTip title="Quest Details">
                    {selectedPlinthSlot ? `Snapped to plinth "${selectedPlinthSlot.label}". ` : ''}
                    {safeVoxels.length >= 3
                      ? '3+ blocks verified — qualifies for the 2% Contributor Pool & quest rewards.'
                      : `Add at least ${3 - safeVoxels.length} more block(s) to unlock the 2% Contributor Pool & awaken dormant land.`}
                  </InfoTip>
                </div>
              </div>
            )}

            <div>
              <div className="field-label">
                <span className="publish-field-label-group">
                  <span>Title</span>
                  <InfoTip title="Title">
                    Give your piece a short name (up to {policy?.titleMax || 48} characters). Type{' '}
                    <code>:</code> for emoji shortcuts.
                  </InfoTip>
                </span>
                <span className="mono">{title.length}/{policy?.titleMax || 48}</span>
              </div>
              <EmojiInput
                ref={titleInputRef}
                className="input"
                data-testid="publish-title-input"
                autoFocus
                required
                maxLength={policy?.titleMax || 48}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (publishError && /duplicate/i.test(publishError)) setPublishError('');
                }}
                placeholder="Name your art"
              />
            </div>

            <div>
              <div className="field-label">
                <span className="publish-field-label-group">
                  <span>Description</span>
                  <InfoTip title="Description">
                    Optional short story or note (Limited Terms: up to {policy?.descriptionMax || 240}{' '}
                    characters and {policy?.descriptionMaxWords || 45} words — currently {wordCount}/
                    {policy?.descriptionMaxWords || 45} words). Type <code>:</code> for emoji shortcuts.
                  </InfoTip>
                </span>
                <span className="mono">{description.length}/{policy?.descriptionMax || 240}</span>
              </div>
              <EmojiTextarea
                className="textarea"
                data-testid="publish-description-input"
                rows={3}
                required
                maxLength={policy?.descriptionMax || 240}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (publishError && /duplicate/i.test(publishError)) setPublishError('');
                }}
                placeholder="Short note about this piece..."
              />
            </div>

            {isCreatingNewLand && (
              <div className="publish-secret-question-section" data-testid="publish-secret-question-section">
                <div className="publish-secret-question-row">
                  <span className="publish-field-label-group">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={secretQuestionEnabled}
                      className={`publish-toggle-switch ${secretQuestionEnabled ? 'is-on' : ''}`}
                      data-testid="publish-secret-question-toggle"
                      onClick={() => {
                        setSecretQuestionEnabled((prev) => {
                          const next = !prev;
                          if (!next) {
                            setCluePrompt('');
                            setClueAnswer('');
                          }
                          return next;
                        });
                      }}
                    >
                      <span className="publish-toggle-thumb" aria-hidden="true" />
                    </button>
                    <span
                      className="publish-secret-question-label"
                      onClick={() => {
                        setSecretQuestionEnabled((prev) => {
                          const next = !prev;
                          if (!next) {
                            setCluePrompt('');
                            setClueAnswer('');
                          }
                          return next;
                        });
                      }}
                    >
                      <XeroIcon emoji="🗝️" size={14} /> Secret Spot Question
                    </span>
                    <InfoTip title="Secret Spot Question (Solo IRL Chat Unlock)" mode="popover">
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div>
                          Let people visiting this new Land in real life unlock its private{' '}
                          <strong>IRL Chat</strong> on their own, 24/7 — just by answering a fun
                          question about something only someone standing right here can see (like a
                          nearby sign, mural, or street number).
                        </div>
                        <div>
                          Leave this <strong>OFF</strong> if you&apos;d rather approve visitors in
                          person. Your answer is scrambled locally on your phone (E2EE · PBKDF2) and
                          is never sent to our servers.
                        </div>
                      </div>
                    </InfoTip>
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {secretQuestionEnabled ? 'On' : 'Off'}
                  </span>
                </div>
                {secretQuestionEnabled && (
                  <div className="publish-secret-question-fields" data-testid="publish-secret-question-fields">
                    <EmojiInput
                      className="input"
                      data-testid="publish-clue-prompt-input"
                      maxLength={140}
                      value={cluePrompt}
                      onChange={(e) => setCluePrompt(e.target.value)}
                      placeholder="Ask something only someone here can see…"
                      required
                    />
                    <input
                      className="input"
                      data-testid="publish-clue-answer-input"
                      value={clueAnswer}
                      onChange={(e) => setClueAnswer(e.target.value)}
                      placeholder="Secret answer (locked on your phone)"
                      required
                    />
                  </div>
                )}
              </div>
            )}

            {user && (recipientWallet || isWebAuthnSupported()) && (
              <div
                className={`publish-security-disclosure ${securityExpanded ? 'is-open' : ''}`.trim()}
                data-testid="publish-security-disclosure"
              >
                <button
                  type="button"
                  className="publish-security-toggle"
                  data-testid="publish-security-toggle"
                  aria-expanded={securityExpanded}
                  onClick={() => setSecurityExpanded((open) => !open)}
                >
                  <span className="publish-security-toggle-left">
                    <XeroIcon emoji="🛡️" size={12} />
                    <span>Security</span>
                  </span>
                  <span className="publish-security-toggle-meta mono">
                    {!securityExpanded && recipientWallet
                      ? `${recipientWallet.slice(0, 6)}…${recipientWallet.slice(-4)}`
                      : ''}
                    {!securityExpanded && recipientWallet && isWebAuthnSupported() ? ' · ' : ''}
                    {!securityExpanded && isWebAuthnSupported()
                      ? passkeyCount > 0
                        ? `${passkeyCount} passkey${passkeyCount === 1 ? '' : 's'}`
                        : 'No passkey'
                      : ''}
                    <span className="publish-security-caret" aria-hidden="true">
                      {securityExpanded ? '▾' : '▸'}
                    </span>
                  </span>
                </button>
                {securityExpanded && (
                  <div className="publish-security-row" data-testid="publish-security-row">
                    {recipientWallet && (
                      <div className="publish-wallet-row is-compact">
                        <span className="publish-field-label-group">
                          <span>Wallet</span>
                          <InfoTip title="Artwork Recipient Wallet">
                            Minted artwork recipient wallet on Robinhood Chain. Tap the copy icon to
                            copy the full wallet address.
                          </InfoTip>
                        </span>
                        <EthAddressBadge
                          address={recipientWallet}
                          testId="publish-recipient-wallet"
                          copyTestId="publish-wallet-copy-btn"
                          onCopied={(ok) =>
                            onShowHint?.(ok ? 'Copied wallet address!' : 'Copy unavailable')
                          }
                        />
                      </div>
                    )}
                    {isWebAuthnSupported() && (
                      <div className="publish-passkey-row is-compact">
                        <span
                          className="publish-passkey-group"
                          data-testid="publish-passkey-group"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          <button
                            type="button"
                            className="btn publish-passkey-compact-btn"
                            data-testid="publish-passkey-btn"
                            disabled={passkeyBusy}
                            onClick={async () => {
                              setPublishError('');
                              try {
                                await onEnrollPasskey();
                              } catch (err) {
                                setPublishError(err.message || 'Passkey registration failed');
                              }
                            }}
                          >
                            <XeroIcon emoji="🛡️" size={11} />{' '}
                            {passkeyCount > 0 ? `Passkey (${passkeyCount})` : 'Add Passkey'}
                          </button>
                          <InfoTip title="Why & How Passkeys Are Used" mode="popover" align="right">
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div>
                                <strong>Why:</strong> Locks your embedded SPRAY.LAND wallet with
                                your device&apos;s Face ID, fingerprint, or PIN so nobody else can
                                export your private key or move your art even if they access your
                                account.
                              </div>
                              <div>
                                <strong>How:</strong> Tap <strong>Passkey</strong> to link this
                                device (you can add multiple devices as backups). You&apos;ll only
                                be prompted when exporting your wallet key or confirming protected
                                wallet actions.
                              </div>
                            </div>
                          </InfoTip>
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                />
                <span>
                  I accept the{' '}
                  <button
                    type="button"
                    onClick={onOpenInfo}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--accent)',
                      padding: 0,
                      textDecoration: 'underline',
                      cursor: 'pointer'
                    }}
                  >
                    SPRAY.LAND Terms
                  </button>
                </span>
              </label>
              <InfoTip title="Terms & Land Policy">
                Confirms real physical presence at this location, acceptance of the SPRAY.LAND Terms
                &amp; Land Policy, and the 5% Robinhood resale royalty.
              </InfoTip>
            </div>

            {(() => {
              const overlapWarning =
                isCreatingNewLand && publishOverlapIssue
                  ? formatPublishOverlapWarning({ publishOverlapIssue, unitSystem })
                  : null;
              if (overlapWarning) {
                return (
                  <div
                    role="alert"
                    data-testid="publish-overlap-banner"
                    className="publish-warning-card is-overlap"
                  >
                    <div className="publish-warning-headline">
                      <XeroIcon emoji="⚠️" size={15} />
                      <span>{overlapWarning.headline}</span>
                    </div>
                    <div className="publish-warning-hint">{overlapWarning.hint}</div>
                    {typeof onSwitchToConflictLand === 'function' && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-testid="publish-switch-to-existing-land-btn"
                          disabled={publishing}
                          style={{ flex: '1 1 200px', fontSize: 12, padding: '8px 12px' }}
                          onClick={() => onSwitchToConflictLand(publishOverlapIssue)}
                        >
                          <XeroIcon emoji="🎨" size={14} /> Add to &ldquo;{overlapWarning.landName}&rdquo;
                        </button>
                      </div>
                    )}
                  </div>
                );
              }

              const fitCode = String(publishFitIssue?.code || '').trim();
              const isExistingLandResizeCode =
                fitCode === 'exceeds_land_bounds' || fitCode === 'outside_land_bounds';
              const suppressFitForNewLand =
                publishLandMode === 'new' || (isCreatingNewLand && isExistingLandResizeCode);
              const activeFitIssue =
                publishFitIssue && !suppressFitForNewLand ? publishFitIssue : null;
              const isLegacyResizeTextInNewMode =
                isCreatingNewLand &&
                !activeFitIssue &&
                /is too large for\s+"|extends outside the boundary/i.test(String(publishError || ''));

              if (!activeFitIssue && (!publishError || isLegacyResizeTextInNewMode)) {
                if (preSubmitFitPreview?.status === 'too_big') {
                  const previewWarning = formatPublishFitWarning({
                    publishFitIssue: preSubmitFitPreview,
                    targetLandName,
                    unitSystem,
                    isEdgeMode: hasEdgeToggle
                  });
                  const previewScale = preSubmitFitPreview.autoFitPlacement?.scale;
                  const previewScaleFactor = previewScale ? formatScaleFactor(previewScale) : '';
                  const previewScalePct = previewScale ? formatScalePercentLabel(previewScale) : '';
                  const submitOnClick = isFormReadyToSubmit && !activePublishCooldown.active;
                  return (
                    <div
                      role="status"
                      data-testid="publish-presubmit-fit-warning"
                      className="publish-warning-card is-preflight"
                    >
                      <div className="publish-warning-headline">
                        <XeroIcon emoji="⚠️" size={15} />
                        <span>{previewWarning.headline}</span>
                      </div>
                      {previewWarning.dimsLine && (
                        <div className="publish-fit-dims-row" data-testid="publish-presubmit-fit-dims">
                          {previewWarning.dimsLine}
                        </div>
                      )}
                      <div className="publish-warning-hint">{previewWarning.hint}</div>
                      {preSubmitFitPreview.canAutoFit && typeof onAutoFitAndMove === 'function' && (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-testid="publish-presubmit-autofit-btn"
                            disabled={publishing}
                            style={{ flex: '1 1 200px', fontSize: 12, padding: '8px 12px' }}
                            onClick={() =>
                              onAutoFitAndMove({
                                submitAfter: submitOnClick,
                                plan: preSubmitFitPreview.autoFitPlacement
                              })
                            }
                          >
                            {publishing ? (
                              <SprayCanPendingLoader
                                size={16}
                                label="Auto-Fitting & Publishing…"
                                testId="publish-autofit-spray-loader"
                              />
                            ) : submitOnClick ? (
                              <>
                                <XeroIcon emoji="✨" size={14} />{' '}
                                {previewScaleFactor
                                  ? `Auto-Fit (${previewScaleFactor}×) & Publish`
                                  : 'Auto-Fit & Publish'}
                              </>
                            ) : (
                              <>
                                <XeroIcon emoji="✨" size={14} />{' '}
                                {previewScalePct
                                  ? `Resize to ${previewScalePct} to Fit`
                                  : 'Resize to Fit'}
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }
                if (preSubmitFitPreview?.status === 'fits') {
                  const pieceDimsLabel = formatCleanDimensionTriple(
                    preSubmitFitPreview.pieceDimensions,
                    unitSystem
                  );
                  return (
                    <div
                      role="status"
                      data-testid="publish-presubmit-fit-ok"
                      className="publish-fit-ok-pill"
                    >
                      <XeroIcon emoji="✅" size={13} />
                      <span>
                        Fits inside {targetLandName || 'this Land'}
                        {pieceDimsLabel ? ` · ${pieceDimsLabel}` : ''}
                      </span>
                    </div>
                  );
                }
                return null;
              }

              if (activeFitIssue) {
                const fitWarning = formatPublishFitWarning({
                  publishFitIssue: activeFitIssue,
                  publishError: sanitizeApiErrorMessage(publishError),
                  targetLandName,
                  unitSystem,
                  isEdgeMode: hasEdgeToggle
                });
                const scaleFactorLabel = activeFitIssue.autoFitPlacement?.scaled
                  ? formatScaleFactor(activeFitIssue.autoFitPlacement.scale)
                  : '';
                return (
                  <div
                    role="alert"
                    data-testid="publish-error-banner"
                    className="publish-warning-card"
                  >
                    <div className="publish-warning-headline">
                      <XeroIcon emoji="⚠️" size={15} />
                      <span>{fitWarning.headline}</span>
                    </div>
                    {fitWarning.dimsLine && (
                      <div className="publish-fit-dims-row" data-testid="publish-fit-dims">
                        {fitWarning.dimsLine}
                      </div>
                    )}
                    <div className="publish-warning-hint">{fitWarning.hint}</div>
                    {activeFitIssue.canAutoFit && typeof onAutoFitAndMove === 'function' && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-testid="publish-autofit-move-btn"
                          disabled={publishing}
                          style={{ flex: '1 1 200px', fontSize: 12, padding: '8px 12px' }}
                          onClick={() => onAutoFitAndMove({ submitAfter: true })}
                        >
                          {publishing ? (
                            <SprayCanPendingLoader
                              size={16}
                              label="Auto-Fitting & Publishing…"
                              testId="publish-autofit-spray-loader"
                            />
                          ) : (
                            <>
                              <XeroIcon emoji="✨" size={14} />{' '}
                              {scaleFactorLabel
                                ? `Auto-Fit (${scaleFactorLabel}×) & Move to Open Spot`
                                : 'Auto-Fit & Move to Open Spot'}
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              }

              const localizedErrorText = localizePublishErrorText(
                sanitizeApiErrorMessage(publishError),
                unitSystem
              );
              const publishErrAction = resolveErrorNextAction(publishError, {
                tone: 'error',
                parcelId: effectiveTargetLand?.parcelId || ''
              });
              const handlePublishErrorResolve = () => {
                if (!publishErrAction) return;
                if (publishErrAction.actionType === 'edit_publish_content') {
                  setPublishError('');
                  titleInputRef.current?.focus?.();
                  titleInputRef.current?.select?.();
                  return;
                }
                if (publishErrAction.actionType === 'sign_in' && typeof onRequestLogin === 'function') {
                  onRequestLogin();
                  return;
                }
                if (
                  (publishErrAction.actionType === 'open_help' ||
                    publishErrAction.actionType === 'retry_or_help') &&
                  typeof onOpenInfo === 'function'
                ) {
                  onOpenInfo();
                  return;
                }
                if (publishErrAction.actionType === 'open_pair' && typeof onOpenPair === 'function') {
                  onOpenPair();
                  return;
                }
                if (
                  (publishErrAction.actionType === 'manage_land' ||
                    publishErrAction.actionType === 'open_land_manage' ||
                    publishErrAction.actionType === 'view_land') &&
                  typeof onOpenManageLand === 'function' &&
                  effectiveTargetLand?.parcelId
                ) {
                  onOpenManageLand(effectiveTargetLand.parcelId);
                  return;
                }
                dispatchErrorResolveAction({
                  actionType: publishErrAction.actionType,
                  parcelId: effectiveTargetLand?.parcelId || '',
                  land: effectiveTargetLand || null,
                  href: publishErrAction.actionHref || '',
                  message: publishError
                });
              };
              return (
                <div
                  role="alert"
                  data-testid="publish-error-banner"
                  className="publish-warning-card"
                >
                  <div>
                    <XeroIcon emoji="⚠️" size={16} /> {localizedErrorText}
                  </div>
                  {publishErrAction?.actionLabel ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {publishErrAction.actionHref ? (
                        <a
                          href={publishErrAction.actionHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-xs btn-primary"
                          data-testid="publish-error-resolve-btn"
                        >
                          {publishErrAction.actionLabel}
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          data-testid="publish-error-resolve-btn"
                          onClick={handlePublishErrorResolve}
                        >
                          {publishErrAction.actionLabel}
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {mcpPairingsState.mcpActive && mcpPairingsState.activePairing && (
              <div
                className="card"
                style={{
                  padding: '8px 10px',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  flexWrap: 'wrap'
                }}
              >
                <span className="badge teal">
                  <XeroIcon emoji="🔑" size={12} /> Agent Connected
                </span>
                <InfoTip title="Paired AI Agent">
                  Pairing code <code>{mcpPairingsState.activePairing.code}</code>. Sign here on
                  mobile or delegate signing to your paired agent.
                </InfoTip>
              </div>
            )}

            <div className="publish-primary-actions-row" data-testid="publish-primary-actions-row">
              {!user && typeof onRequestLogin === 'function' ? (
                <button
                  type="button"
                  className="btn btn-primary publish-submit-inline-btn"
                  data-testid="publish-submit-btn"
                  aria-label="Sign in with Google to Publish"
                  onClick={onRequestLogin}
                >
                  <XeroIcon emoji="🔐" size={15} />
                  <span className="publish-btn-label">Sign in to Publish</span>
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn-pink publish-submit-inline-btn"
                  data-testid="publish-submit-btn"
                  aria-label={
                    !publishing && !activePublishCooldown.active && !targetLandFrozen && effectiveTargetLand
                      ? `Add Art to ${targetLandName}`
                      : undefined
                  }
                  disabled={
                    publishing ||
                    !hasPublishableArt ||
                    targetLandFrozen ||
                    activePublishCooldown.active
                  }
                >
                  {publishing ? (
                    <SprayCanPendingLoader size={15} label="Publishing…" testId="publish-submit-spray-loader" />
                  ) : (
                    <>
                      <XeroIcon
                        emoji={
                          activePublishCooldown.active
                            ? '⏳'
                            : effectiveTargetLand
                            ? '🎨'
                            : hasEdgeToggle
                            ? '🌱'
                            : '🚀'
                        }
                        size={15}
                      />
                      <span className="publish-btn-label">
                        {activePublishCooldown.active
                          ? `Wait ${activePublishCooldown.formatted}`
                          : targetLandFrozen
                          ? 'Land Frozen'
                          : effectiveTargetLand
                          ? `Add to ${targetLandName}`
                          : hasEdgeToggle
                          ? 'Publish & Mint'
                          : 'Publish'}
                      </span>
                    </>
                  )}
                </button>
              )}
              {mcpPairingsState.mcpActive && (
                <button
                  type="button"
                  className="btn btn-primary publish-agent-prompt-inline-btn"
                  data-testid="publish-agent-prompt-btn"
                  aria-label="Copy Agent Prompt"
                  title="Copy Agent Publish Prompt"
                  disabled={publishing || !hasPublishableArt || targetLandFrozen}
                  onClick={onCopyAgentPublishPrompt}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                  <span>Agent Prompt</span>
                </button>
              )}
              <button
                type="button"
                className="btn publish-save-draft-icon-btn"
                data-testid="publish-save-draft-btn"
                aria-label="Save Draft"
                title="Save Draft"
                disabled={publishing || draftsBusy || (!hasPublishableArt && !title.trim() && !description.trim())}
                onClick={() => onManualSaveDraft({ closePublish: true })}
              >
                {draftsBusy ? (
                  <SprayCanPendingLoader size={15} label="" testId="publish-save-draft-spray-loader" />
                ) : (
                  <XeroIcon emoji="💾" size={16} />
                )}
              </button>
            </div>

            <div className="publish-secondary-actions-row">
              <button
                type="button"
                className="btn publish-return-btn"
                data-testid="publish-return-prev-btn"
                disabled={publishing}
                onClick={onClose}
              >
                <span aria-hidden="true">←</span> {returnLabel}
              </button>
            </div>

            {agentPublishPrompt && (
              <div className="card" style={{ padding: 10, fontSize: 12, borderColor: 'rgba(0, 245, 212, 0.45)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <strong style={{ color: 'var(--accent)' }}>
                    ⏳ Waiting for Agent ({agentPublishPrompt.requestId.slice(0, 10)}…)
                  </strong>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '4px 8px', fontSize: 11 }}
                    onClick={() => copyToClipboard(agentPublishPrompt.promptText)}
                  >
                    📋 Copy
                  </button>
                </div>
                <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 10, maxHeight: 140, overflowY: 'auto', color: 'var(--muted)' }}>
                  {agentPublishPrompt.promptText}
                </pre>
              </div>
            )}

            {!mcpPairingsState.mcpActive && (
              <div style={{ fontSize: 11.5, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  onClick={onOpenPair}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent)',
                    padding: 0,
                    textDecoration: 'underline',
                    cursor: 'pointer',
                    fontSize: 11.5
                  }}
                >
                  Pair AI Agent
                </button>
                <InfoTip title="AI Agent Signing">
                  Pair a <code>GLP-...</code> code under Pair Desktop &amp; MCP Agent to let your AI
                  agent sign and publish on your behalf.
                </InfoTip>
              </div>
            )}

            {draftStatusText && (
              <div className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>
                <XeroIcon emoji="💾" size={12} /> {draftStatusText}
              </div>
            )}
          </form>
        )}
        <ScrollEdgeFade position="bottom" visible={modalScroll.edges.bottom} />
      </div>
    </div>
    </>
  );
}
