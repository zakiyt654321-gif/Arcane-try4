export interface FullscreenDocumentLike {
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  documentElement?: {
    requestFullscreen?: () => Promise<void> | void;
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
}

export interface FullscreenUiState {
  supported: boolean;
  active: boolean;
  label: string;
  title: string;
  ariaLabel: string;
  ariaPressed: 'true' | 'false';
}

export const FULLSCREEN_SVG_ICONS = Object.freeze({
  enter:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  exit:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
});

function getDoc(doc?: FullscreenDocumentLike): FullscreenDocumentLike | null {
  if (doc) return doc;
  if (typeof document !== 'undefined') return document as unknown as FullscreenDocumentLike;
  return null;
}

export function isFullscreenSupported(doc?: FullscreenDocumentLike): boolean {
  const d = getDoc(doc);
  if (!d) return false;
  const el = d.documentElement;
  const hasRequest = Boolean(
    el && (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function')
  );
  if (!hasRequest) return false;
  if (d.fullscreenEnabled === false && d.webkitFullscreenEnabled !== true) return false;
  return true;
}

export function isFullscreenActive(doc?: FullscreenDocumentLike): boolean {
  const d = getDoc(doc);
  if (!d) return false;
  return Boolean(d.fullscreenElement || d.webkitFullscreenElement);
}

export function getFullscreenUiState(doc?: FullscreenDocumentLike): FullscreenUiState {
  const supported = isFullscreenSupported(doc);
  const active = isFullscreenActive(doc);
  if (!supported) {
    return {
      supported: false,
      active: false,
      label: 'Fullscreen Unavailable',
      title: 'Fullscreen is not available in this browser view',
      ariaLabel: 'Fullscreen is not available in this browser view',
      ariaPressed: 'false',
    };
  }
  if (active) {
    return {
      supported: true,
      active: true,
      label: 'Exit Fullscreen',
      title: 'Exit fullscreen (F)',
      ariaLabel: 'Exit fullscreen',
      ariaPressed: 'true',
    };
  }
  return {
    supported: true,
    active: false,
    label: 'Enter Fullscreen',
    title: 'Enter fullscreen (F)',
    ariaLabel: 'Enter fullscreen',
    ariaPressed: 'false',
  };
}

export async function toggleFullscreen(
  doc?: FullscreenDocumentLike
): Promise<{ ok: boolean; active: boolean; reason?: string }> {
  const d = getDoc(doc);
  if (!d || !isFullscreenSupported(d)) {
    return { ok: false, active: false, reason: 'unsupported' };
  }
  try {
    if (isFullscreenActive(d)) {
      if (typeof d.exitFullscreen === 'function') {
        await d.exitFullscreen();
      } else if (typeof d.webkitExitFullscreen === 'function') {
        await d.webkitExitFullscreen();
      }
      return { ok: true, active: false };
    }
    const el = d.documentElement;
    if (el && typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
      return { ok: true, active: true };
    }
    if (el && typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
      return { ok: true, active: true };
    }
    return { ok: false, active: false, reason: 'unsupported' };
  } catch (err) {
    return {
      ok: false,
      active: isFullscreenActive(d),
      reason: err instanceof Error ? err.message : 'blocked',
    };
  }
}

declare global {
  interface Window {
    ArcaneFullscreen?: {
      isSupported: typeof isFullscreenSupported;
      isActive: typeof isFullscreenActive;
      getUiState: typeof getFullscreenUiState;
      toggle: typeof toggleFullscreen;
      icons: typeof FULLSCREEN_SVG_ICONS;
    };
  }
}

if (typeof window !== 'undefined') {
  window.ArcaneFullscreen = {
    isSupported: isFullscreenSupported,
    isActive: isFullscreenActive,
    getUiState: getFullscreenUiState,
    toggle: toggleFullscreen,
    icons: FULLSCREEN_SVG_ICONS,
  };
}
