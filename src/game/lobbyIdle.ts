export type LobbyPowerState =
  | 'ACTIVE_MATCH'
  | 'LOBBY_IDLE'
  | 'LOBBY_FROZEN'
  | 'HUD_EDITOR_OPEN';

export interface LobbyPowerInput {
  gameState: string;
  hudEditorOpen: boolean;
  lobbyFrozen: boolean;
}

export interface LobbyFreezeUiState {
  frozen: boolean;
  label: string;
  ariaLabel: string;
  ariaPressed: 'true' | 'false';
  statusText: string;
}

/**
 * Resolves the single authoritative power/idle mode for the app shell.
 * Lobby never runs the simulation loop, regardless of whether Freeze is toggled.
 */
export function computeLobbyPowerState(input: LobbyPowerInput): LobbyPowerState {
  if (input.hudEditorOpen) return 'HUD_EDITOR_OPEN';
  const gs = String(input.gameState || 'LOBBY').toUpperCase();
  if (gs === 'PLAYING' || gs === 'DROPPING') return 'ACTIVE_MATCH';
  return input.lobbyFrozen ? 'LOBBY_FROZEN' : 'LOBBY_IDLE';
}

/**
 * Simulation and rendering rAF loop runs strictly during active matches or HUD editing.
 */
export function shouldRunGameLoop(state: LobbyPowerState): boolean {
  return state === 'ACTIVE_MATCH' || state === 'HUD_EDITOR_OPEN';
}

/**
 * Legacy 60 FPS hero portrait canvas loop stays completely off whenever a crisp
 * DOM portrait <img> is available, when Lobby Freeze is active, or under Reduced Motion.
 */
export function shouldRunHeroCanvasLoop(input: {
  hasPortraitImg: boolean;
  state: LobbyPowerState;
  reducedMotion: boolean;
}): boolean {
  if (input.hasPortraitImg) return false;
  if (input.reducedMotion) return false;
  return input.state === 'LOBBY_IDLE';
}

/**
 * Modal countdown interval for the Shop Vault runs only when the Shop is visible
 * and the Lobby is not frozen.
 */
export function shouldRunShopCooldownTimer(input: {
  shopOpen: boolean;
  lobbyFrozen: boolean;
}): boolean {
  return Boolean(input.shopOpen) && !input.lobbyFrozen;
}

/**
 * Determines whether background music scheduling should be active.
 */
export function shouldRunLobbyAudio(input: {
  state: LobbyPowerState;
  quickMuted: boolean;
}): boolean {
  if (input.quickMuted) return false;
  return input.state !== 'LOBBY_FROZEN';
}

export function getLobbyFreezeUiState(frozen: boolean): LobbyFreezeUiState {
  if (frozen) {
    return {
      frozen: true,
      label: 'Frozen',
      ariaLabel: 'Unfreeze lobby animations and audio',
      ariaPressed: 'true',
      statusText: 'Paused · Idle',
    };
  }
  return {
    frozen: false,
    label: 'Freeze',
    ariaLabel: 'Freeze lobby animations and audio',
    ariaPressed: 'false',
    statusText: '',
  };
}

/**
 * Exposes crisp inline 1.6px-stroke SVG icons for Lobby & Navigation controls
 * so no raw system emoji leak into the Matte Obsidian & Antique Brass shell.
 */
export const LOBBY_SVG_ICONS = Object.freeze({
  volumeOn:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.8a9 9 0 0 1 0 12.4"/></svg>',
  volumeOff:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  crown:
    '<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M3 18h18l-2-11-4.5 4L12 5 9.5 11 5 7 3 18z"/></svg>',
  lock:
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
});

declare global {
  interface Window {
    ArcaneLobbyIdle?: {
      computeLobbyPowerState: typeof computeLobbyPowerState;
      shouldRunGameLoop: typeof shouldRunGameLoop;
      shouldRunHeroCanvasLoop: typeof shouldRunHeroCanvasLoop;
      shouldRunShopCooldownTimer: typeof shouldRunShopCooldownTimer;
      shouldRunLobbyAudio: typeof shouldRunLobbyAudio;
      getLobbyFreezeUiState: typeof getLobbyFreezeUiState;
      icons: typeof LOBBY_SVG_ICONS;
    };
  }
}

if (typeof window !== 'undefined') {
  window.ArcaneLobbyIdle = {
    computeLobbyPowerState,
    shouldRunGameLoop,
    shouldRunHeroCanvasLoop,
    shouldRunShopCooldownTimer,
    shouldRunLobbyAudio,
    getLobbyFreezeUiState,
    icons: LOBBY_SVG_ICONS,
  };
}
