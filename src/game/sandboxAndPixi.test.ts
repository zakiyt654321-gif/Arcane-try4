import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  LOCAL_SANDBOX_MODE,
  getFirebaseServices,
  isSandboxMode,
  isRtdbConfigured,
  runFirebaseDiagnostics,
  testFirestoreConnection,
} from '../firebaseConfig.js';
import { authService } from '../authService.js';
import { generateDebugMarkdownReport } from '../debugReport.js';
import {
  SpatialHashGrid,
  evaluateStaggeredBotSchedule,
} from './matchPerfEngine.ts';

// Minimal in-memory localStorage shim for Node unit tests
function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mock = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  });
  return store;
}

test('LOCAL_SANDBOX_MODE bypasses Firebase initialization and network probes cleanly', async () => {
  assert.equal(LOCAL_SANDBOX_MODE, true);
  assert.equal(isSandboxMode(), true);
  assert.equal(isRtdbConfigured(), false);

  const services = getFirebaseServices();
  assert.equal(services.app, null);
  assert.equal(services.auth, null);
  assert.equal(services.db, null);
  assert.equal(services.rtdb, null);
  assert.equal(services.liveFirestore, false);
  assert.equal(services.liveRtdb, false);

  const probed = await testFirestoreConnection();
  assert.equal(probed, false);

  const diag = (await runFirebaseDiagnostics()) as {
    localSandboxMode?: boolean;
    sandboxMode?: boolean;
    allOk: boolean;
    auth: { label: string };
    firestore: { label: string };
  };
  assert.equal(diag.localSandboxMode, true);
  assert.equal(diag.sandboxMode, true);
  assert.equal(diag.allOk, true);
  assert.equal(diag.auth.label, 'Sandbox Ready');
  assert.equal(diag.firestore.label, 'Local Save');
});

test('authService auto-provisions persistent sandbox_player and handles local spend atomically', async () => {
  installMemoryLocalStorage();
  const profile = authService.ensureDefaultSandboxProfile('ArcaneHero', {
    coins: 500,
    gems: 50,
    crystals: 100,
  });
  assert.equal(profile.uid, 'sandbox_player');
  assert.match(profile.friendCode, /^ARC-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(authService.getState().statusLabel, 'Sandbox Mode · Local Save');
  assert.equal(authService.getState().localSandboxMode, true);

  const okSpend = await authService.spendCurrencyTransaction({
    costCoins: 200,
    unlockField: 'unlockedRunes',
    unlockId: 'SWIFT_SIGIL',
  });
  assert.equal(okSpend.ok, true);
  assert.equal(okSpend.sandbox, true);
  assert.equal(authService.getState().profile?.coins, 300);

  // Overspend must fail cleanly without dropping negative
  const badSpend = await authService.spendCurrencyTransaction({
    costCoins: 99999,
  });
  assert.equal(badSpend.ok, false);
  assert.equal(authService.getState().profile?.coins, 300);
});

test('Spatial hash grid and staggered offscreen bot schedule stay accurate and bounded', () => {
  const grid = new SpatialHashGrid<{ id: string }>(256);
  const a = { id: 'pillar-a' };
  const b = { id: 'pillar-b' };
  grid.insertCircle(a, 1000, 1000, 40);
  grid.insertCircle(b, 5000, 5000, 40);

  const out: Array<{ id: string }> = [];
  grid.query3x3(1020, 1010, out);
  assert.deepEqual(
    out.map((x) => x.id),
    ['pillar-a']
  );

  // Distant bots stagger across 4 frames with dt * 4; nearby bots tick every frame
  const near = evaluateStaggeredBotSchedule(100, 0, 0, 0, 0, 0, 0.016, 750);
  assert.equal(near.shouldTick, true);
  assert.equal(near.effectiveDt, 0.016);

  let ticks = 0;
  for (let f = 0; f < 4; f++) {
    const res = evaluateStaggeredBotSchedule(2000, 0, 0, 0, 2, f, 0.016, 750);
    if (res.shouldTick) {
      ticks++;
      assert.ok(Math.abs(res.effectiveDt - 0.016 * 4) < 0.0001, 'staggered tick must conserve total dt across 4 frames');
    }
  }
  assert.equal(ticks, 1);
});

test('Debug report markdown export includes Mode, Renderer, GPU string, S/D/H, and pool counts', () => {
  const md = generateDebugMarkdownReport({
    firebaseMode: 'Local Sandbox Mode',
    rendererMode: '3D',
    rendererName: 'Three.js WebGL 3D',
    gpuRenderer: 'ANGLE (Qualcomm, Adreno 610)',
    fps: 60,
    simMs: 2.1,
    drawMs: 4.3,
    hudMs: 0.4,
    avgFrameMs: 6.8,
    poolCounts: {
      fightersActive: 14,
      fightersMax: 50,
      propsActive: 28,
      propsMax: 160,
      destructiblesActive: 6,
      destructiblesMax: 48,
      lootActive: 11,
      lootMax: 80,
      projectilesActive: 5,
      projectilesMax: 120,
      vfxActive: 22,
      vfxMax: 220,
      crownsActive: 1,
    },
  });
  assert.ok(md.includes('Local Sandbox Mode'));
  assert.ok(md.includes('Three.js WebGL 3D'));
  assert.ok(md.includes('Adreno 610'));
  assert.ok(md.includes('60 FPS · 3D · S:2 D:4 H:0'));
  assert.ok(md.includes('fighters 14/50'));

  // Confirm all 10 required exact case-sensitive asset PNGs exist and 2.5D sheets are removed
  const required = [
    'Beserker_Portrait.png',
    'Beserker_Sprite.png',
    'Tidecaller_Portrait.png',
    'Tidecaller_Sprite.png',
    'Shadow_Portrait.png',
    'Shadow_Sprite.png',
    'tile_citadel.png',
    'tile_grove.png',
    'tile_obsidian.png',
    'tile_tidal.png',
  ];
  const imgDir = path.join(process.cwd(), 'assets', 'Image');
  const present = new Set(fs.readdirSync(imgDir));
  for (const file of required) {
    assert.ok(present.has(file), `Missing case-sensitive asset: ${file}`);
  }
  assert.equal(present.has('props_structures.png'), false);
  assert.equal(present.has('props_nature_loot.png'), false);
});
