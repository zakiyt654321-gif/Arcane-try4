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
  FRUSTUM_CULL_MARGIN,
  POOL_LIMITS,
  PixiWorldRenderer,
  TILT_Y_SCALE,
  createEmptyPoolTelemetry,
  cullAndProjectEntity25D,
  getTargetDprForQuality,
  resolveSpriteFrameDescriptor,
  screenToWorld25D,
  worldToScreen25D,
} from './pixiRenderer.ts';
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

test('PixiWorldRenderer falls back cleanly to Canvas 2D in headless Node without throwing', async () => {
  const renderer = new PixiWorldRenderer();
  assert.equal(renderer.isReady(), false);
  assert.equal(renderer.getRendererMode(), 'C2D');

  const initRes = await renderer.init(null, { width: 1280, height: 720, quality: 'high' });
  assert.equal(initRes.ok, false);
  assert.equal(initRes.rendererMode, 'C2D');
  assert.equal(renderer.getGpuRendererString(), 'Canvas 2D Fallback');

  const pools = renderer.getPoolTelemetry();
  assert.equal(pools.fightersMax, 50);
  assert.equal(pools.propsMax, POOL_LIMITS.props);
  assert.equal(pools.projectilesMax, POOL_LIMITS.projectiles);
  assert.equal(pools.vfxMax, POOL_LIMITS.vfx);
  renderer.destroy();
});

test('Pixi renderer enforces exact 0.72 tilt math, DPR caps, frustum culling, and pool limits', () => {
  assert.equal(TILT_Y_SCALE, 0.72);
  assert.equal(FRUSTUM_CULL_MARGIN, 120);

  // DPR caps: Low = 1.0, Medium = 1.25, High <= 1.5
  assert.equal(getTargetDprForQuality('low', 3.0), 1.0);
  assert.equal(getTargetDprForQuality('medium', 3.0), 1.25);
  assert.equal(getTargetDprForQuality('high', 3.0), 1.5);
  assert.equal(getTargetDprForQuality('high', 1.0), 1.0);

  // Exact round-trip 0.72 oblique projection & reverse-tilt aim mapping
  const worldX = 10420;
  const worldY = 9830;
  const camX = 10000;
  const camY = 10000;
  const zoom = 1.15;
  const focalX = 640;
  const focalY = 360;
  const sc = worldToScreen25D(worldX, worldY, 0, camX, camY, zoom, focalX, focalY);
  const back = screenToWorld25D(sc.sx, sc.sy, camX, camY, zoom, focalX, focalY);
  assert.ok(Math.abs(back.wx - worldX) < 0.001, 'reverse-tilt X mismatch');
  assert.ok(Math.abs(back.wy - worldY) < 0.001, 'reverse-tilt Y mismatch');

  // Frustum culling with 120u margin & zHeight elevation
  const inside = cullAndProjectEntity25D(500, 400, 50, 0, 0, 1000, 800, 120, 0);
  assert.equal(inside.visible, true);
  assert.ok(Math.abs(inside.footY - 400 * 0.72) < 0.001);
  assert.ok(Math.abs(inside.screenY - (400 * 0.72 - 50)) < 0.001);
  assert.ok(inside.shadowScale < 1, 'shadow must shrink when airborne');

  const outside = cullAndProjectEntity25D(1500, 400, 0, 0, 0, 1000, 800, 120, 0);
  assert.equal(outside.visible, false);

  const empty = createEmptyPoolTelemetry();
  assert.equal(empty.fightersActive, 0);
  assert.equal(empty.fightersMax, 50);

  // Frame descriptors cover all 3 champions cleanly
  for (const key of ['BERSERKER', 'TIDECALLER', 'SHADOW']) {
    for (let s = 0; s < 8; s++) {
      const desc = resolveSpriteFrameDescriptor(key, (s * Math.PI) / 4, 1);
      assert.equal(desc.sector, s);
      assert.ok(desc.row >= 0 && desc.col >= 0);
    }
  }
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
    rendererMode: 'GL',
    rendererName: 'PixiJS v8 WebGL',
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
  assert.ok(md.includes('PixiJS v8 WebGL'));
  assert.ok(md.includes('Adreno 610'));
  assert.ok(md.includes('60 FPS · GL · S:2 D:4 H:0'));
  assert.ok(md.includes('fighters 14/50'));

  // Confirm all 12 required exact case-sensitive asset PNGs exist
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
    'props_structures.png',
    'props_nature_loot.png',
  ];
  const imgDir = path.join(process.cwd(), 'assets', 'Image');
  const present = new Set(fs.readdirSync(imgDir));
  for (const file of required) {
    assert.ok(present.has(file), `Missing case-sensitive asset: ${file}`);
  }
});
