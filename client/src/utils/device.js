export function isPhoneUserAgent(ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '') {
  return /iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(String(ua || ''));
}

export function isMobileDevice() {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const mobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
  const coarsePointer = Boolean(
    window.matchMedia?.('(pointer: coarse)')?.matches ||
      window.matchMedia?.('(any-pointer: coarse)')?.matches
  );
  const shortestSide = Math.min(window.innerWidth || 0, window.innerHeight || window.innerWidth || 0);
  const narrowTouch = navigator.maxTouchPoints > 0 && shortestSide <= 1024;
  return Boolean(mobileUa || (coarsePointer && narrowTouch));
}

/**
 * Inspects media devices without prompting for permissions.
 * Identifies devices with zero cameras or only front-facing webcams (e.g. touch laptops / tablets).
 */
export async function probeCameraHardware(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav?.mediaDevices || typeof nav.mediaDevices.enumerateDevices !== 'function') {
    return { supported: false, videoInputCount: null, hasLikelyRearCamera: null };
  }
  try {
    const devices = await nav.mediaDevices.enumerateDevices();
    const videoInputs = (devices || []).filter((d) => d && d.kind === 'videoinput');
    const labels = videoInputs.map((d) => String(d.label || '').toLowerCase()).filter(Boolean);
    let hasLikelyRearCamera = videoInputs.length > 0;
    if (videoInputs.length === 0) {
      hasLikelyRearCamera = false;
    } else if (labels.length === videoInputs.length && labels.length > 0) {
      const anyRear = labels.some((l) => /back|rear|environment|world|camera2 0/i.test(l));
      const allFront = labels.every((l) => /front|user|facetime|integrated|webcam|hd camera|usb/i.test(l));
      if (!anyRear && allFront) {
        hasLikelyRearCamera = false;
      }
    }
    return {
      supported: true,
      videoInputCount: videoInputs.length,
      hasLikelyRearCamera
    };
  } catch {
    return { supported: true, videoInputCount: null, hasLikelyRearCamera: null };
  }
}

/**
 * Determines whether a device routed to mobile studio (e.g. touch-screen laptop, Surface,
 * or camera-less tablet) should automatically route into the 3D Desktop Explorer & QR Pair
 * instead of hitting a "No rear camera found" dead end.
 */
export function shouldAutoFallbackToDesktopExplorer({
  isMobile = false,
  ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '',
  videoInputCount = null,
  hasLikelyRearCamera = null
} = {}) {
  if (!isMobile) return false;
  if (isPhoneUserAgent(ua)) return false;
  if (videoInputCount === 0) return true;
  if (hasLikelyRearCamera === false) return true;
  return false;
}

export function getWsUrl() {
  // @ts-expect-error Vite statically replaces literal import.meta.env.VITE_API_BASE during builds
  const rawApiBase = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_API_BASE : '';
  const apiBase = String(rawApiBase || '').trim();
  if (apiBase) {
    const parsed = new URL(apiBase);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export function getMobileLaunchUrl(pairCode = '') {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (pairCode) {
    url.searchParams.set('pair', pairCode);
  }
  return url.toString();
}
