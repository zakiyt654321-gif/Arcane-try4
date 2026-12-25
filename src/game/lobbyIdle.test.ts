import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LOBBY_SVG_ICONS,
  computeLobbyPowerState,
  getLobbyFreezeUiState,
  shouldRunGameLoop,
  shouldRunHeroCanvasLoop,
  shouldRunLobbyAudio,
  shouldRunShopCooldownTimer,
} from './lobbyIdle.ts';

const ROOT = process.cwd();

describe('Lobby Idle & Freeze power controller', () => {
  it('computes authoritative power state across Lobby, Frozen, Match, and HUD Editor', () => {
    assert.equal(
      computeLobbyPowerState({ gameState: 'LOBBY', hudEditorOpen: false, lobbyFrozen: false }),
      'LOBBY_IDLE',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'LOBBY', hudEditorOpen: false, lobbyFrozen: true }),
      'LOBBY_FROZEN',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'PLAYING', hudEditorOpen: false, lobbyFrozen: false }),
      'ACTIVE_MATCH',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'PLAYING', hudEditorOpen: false, lobbyFrozen: true }),
      'ACTIVE_MATCH',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'DROPPING', hudEditorOpen: false, lobbyFrozen: false }),
      'ACTIVE_MATCH',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'LOBBY', hudEditorOpen: true, lobbyFrozen: true }),
      'HUD_EDITOR_OPEN',
    );
    assert.equal(
      computeLobbyPowerState({ gameState: 'GAMEOVER', hudEditorOpen: false, lobbyFrozen: false }),
      'LOBBY_IDLE',
    );
  });

  it('gates simulation rAF loop, hero canvas rAF loop, Shop cooldown timer, and audio strictly', () => {
    assert.equal(shouldRunGameLoop('LOBBY_IDLE'), false);
    assert.equal(shouldRunGameLoop('LOBBY_FROZEN'), false);
    assert.equal(shouldRunGameLoop('ACTIVE_MATCH'), true);
    assert.equal(shouldRunGameLoop('HUD_EDITOR_OPEN'), true);

    assert.equal(
      shouldRunHeroCanvasLoop({ hasPortraitImg: true, state: 'LOBBY_IDLE', reducedMotion: false }),
      false,
    );
    assert.equal(
      shouldRunHeroCanvasLoop({ hasPortraitImg: false, state: 'LOBBY_IDLE', reducedMotion: true }),
      false,
    );
    assert.equal(
      shouldRunHeroCanvasLoop({ hasPortraitImg: false, state: 'LOBBY_FROZEN', reducedMotion: false }),
      false,
    );
    assert.equal(
      shouldRunHeroCanvasLoop({ hasPortraitImg: false, state: 'ACTIVE_MATCH', reducedMotion: false }),
      false,
    );
    assert.equal(
      shouldRunHeroCanvasLoop({ hasPortraitImg: false, state: 'LOBBY_IDLE', reducedMotion: false }),
      true,
    );

    assert.equal(shouldRunShopCooldownTimer({ shopOpen: false, lobbyFrozen: false }), false);
    assert.equal(shouldRunShopCooldownTimer({ shopOpen: true, lobbyFrozen: true }), false);
    assert.equal(shouldRunShopCooldownTimer({ shopOpen: true, lobbyFrozen: false }), true);

    assert.equal(shouldRunLobbyAudio({ state: 'LOBBY_IDLE', quickMuted: false }), true);
    assert.equal(shouldRunLobbyAudio({ state: 'LOBBY_IDLE', quickMuted: true }), false);
    assert.equal(shouldRunLobbyAudio({ state: 'LOBBY_FROZEN', quickMuted: false }), false);
    assert.equal(shouldRunLobbyAudio({ state: 'ACTIVE_MATCH', quickMuted: false }), true);
  });

  it('produces accessible Freeze button UI state and inline SVG icons', () => {
    const idleUi = getLobbyFreezeUiState(false);
    assert.equal(idleUi.frozen, false);
    assert.equal(idleUi.label, 'Freeze');
    assert.equal(idleUi.ariaPressed, 'false');
    assert.equal(idleUi.statusText, '');

    const frozenUi = getLobbyFreezeUiState(true);
    assert.equal(frozenUi.frozen, true);
    assert.equal(frozenUi.label, 'Frozen');
    assert.equal(frozenUi.ariaPressed, 'true');
    assert.equal(frozenUi.statusText, 'Paused · Idle');

    for (const [name, svg] of Object.entries(LOBBY_SVG_ICONS)) {
      assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `Icon ${name} must be inline SVG`);
      assert.ok(svg.includes('aria-hidden="true"'), `Icon ${name} must hide decorative SVG from SR`);
    }
  });
});

describe('Obsidian & Brass Lobby HTML integrity & asset protections', () => {
  it('removes raw emojis from #lobby-screen and wires Freeze controls strictly inside Lobby', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const lobbyStart = html.indexOf('<div id="lobby-screen"');
    const lobbyEnd = html.indexOf('<!-- DAILY MISSIONS DRAWER MODAL');
    assert.ok(lobbyStart !== -1 && lobbyEnd > lobbyStart);
    const lobbySection = html.slice(lobbyStart, lobbyEnd);

    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    assert.equal(emojiRegex.test(lobbySection), false, '#lobby-screen HTML must contain zero raw emojis');

    assert.ok(lobbySection.includes('id="btn-lobby-freeze"'));
    assert.ok(lobbySection.includes('data-ar-click="toggleLobbyFreeze"'));
    assert.ok(lobbySection.includes('id="lobby-idle-status"'));
    assert.ok(html.includes('toggleLobbyFreeze'));
    assert.ok(html.includes('--ob-canvas'));
    assert.ok(html.includes('--ob-brass'));
    assert.ok(html.includes('Cinzel'));
    assert.ok(html.includes('Plus Jakarta Sans'));
    assert.ok(html.includes('stopHeroShowcaseAnimation'));
    assert.ok(html.includes('window.__AR_LOBBY_POWER__'));
    assert.equal(html.includes('Unlock Tidecaller (500 🪙)'), false);
    assert.equal(html.includes('Unlock Shadow (1000 🪙 / 50 💎)'), false);
    assert.ok(html.includes('Unlock Tidecaller · 500 Coins'));
    assert.ok(html.includes('Unlock Shadow · 1,000 Coins / 50 Gems'));

    // Ensure #btn-lobby-freeze does not leak outside #lobby-screen
    assert.equal(html.slice(lobbyEnd).includes('id="btn-lobby-freeze"'), false);
  });

  it('preserves all 6 original champion PNGs, The Berserker label, and base: ./ in vite.config.ts', () => {
    const requiredPngs = [
      'Beserker_Portrait.png',
      'Beserker_Sprite.png',
      'Tidecaller_Portrait.png',
      'Tidecaller_Sprite.png',
      'Shadow_Portrait.png',
      'Shadow_Sprite.png',
    ];
    for (const file of requiredPngs) {
      assert.equal(
        fs.existsSync(path.join(ROOT, 'assets', 'Image', file)),
        true,
        `Missing required champion PNG: ${file}`,
      );
    }
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('The Berserker'));

    const viteConfig = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    assert.ok(viteConfig.includes("base: './'"), "vite.config.ts must preserve base: './'");
  });
});
