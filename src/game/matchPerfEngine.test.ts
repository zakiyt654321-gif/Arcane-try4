import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SPATIAL_HASH_CELL_SIZE,
  BIOME_TILE_SQUASHED_WIDTH,
  BIOME_TILE_SQUASHED_HEIGHT,
  MINIMAP_BACKDROP_MAX_SIZE,
  FOG_VIGNETTE_CACHE_SIZE,
  WORLD_VISION_RADIUS,
  REVERSE_TILT_Y,
  SpatialHashGrid,
  AdaptiveResolutionGuard,
  evaluateStaggeredBotSchedule,
  computeFogVignetteDrawRect,
  computeNameplateCacheKey,
  formatFpsDiagnostics,
} from './matchPerfEngine';

test('SpatialHashGrid query3x3 returns only 3x3 neighborhood props and deduplicates multi-cell obstacles', () => {
  interface MockProp {
    id: string;
    x: number;
    y: number;
    r: number;
  }

  const grid = new SpatialHashGrid<MockProp>(SPATIAL_HASH_CELL_SIZE);
  const nearCenter: MockProp = { id: 'near', x: 1000, y: 1000, r: 28 };
  const neighborCell: MockProp = { id: 'neighbor', x: 1290, y: 1290, r: 24 };
  const spanningWall: MockProp = { id: 'spanning', x: 960, y: 960, r: 180 }; // Spans multiple cells
  const farAway: MockProp = { id: 'far', x: 4200, y: 4200, r: 30 };

  grid.insertCircle(nearCenter, nearCenter.x, nearCenter.y, nearCenter.r);
  grid.insertCircle(neighborCell, neighborCell.x, neighborCell.y, neighborCell.r);
  grid.insertRect(spanningWall, spanningWall.x - 180, spanningWall.y - 180, 360, 360);
  grid.insertCircle(farAway, farAway.x, farAway.y, farAway.r);

  // Reused scratch buffer (zero allocations)
  const out: MockProp[] = [];
  const count = grid.query3x3(1010, 1010, out);

  assert.equal(count, 3);
  const ids = out.map((p) => p.id).sort();
  assert.deepEqual(ids, ['near', 'neighbor', 'spanning']);
  assert.ok(!ids.includes('far'), 'Props outside the 3x3 neighborhood must not be returned');

  // Reusing outBuffer cleanly overwrites previous results without leaking items
  const farCount = grid.query3x3(4210, 4210, out);
  assert.equal(farCount, 1);
  assert.equal(out[0].id, 'far');

  // Bounds query for viewport frustum culling
  const frustumCount = grid.queryBounds(900, 900, 1400, 1400, out);
  assert.equal(frustumCount, 3);
});

test('AdaptiveResolutionGuard steps canvas scale down to 0.85 after 2 continuous seconds above 26ms', () => {
  const guard = new AdaptiveResolutionGuard({
    slowFrameThresholdMs: 26,
    sustainSeconds: 2.0,
    degradedScale: 0.85,
    smoothingAlpha: 1.0, // Deterministic exact average for testing
  });

  assert.equal(guard.getScale(), 1.0);

  // Healthy 14ms frames never degrade
  for (let i = 0; i < 180; i++) {
    const snap = guard.recordFrame(14, 1 / 60, true);
    assert.equal(snap.scale, 1.0);
    assert.equal(snap.changed, false);
  }

  // Brief slow spike (1.2s) followed by recovery resets continuous timer
  for (let i = 0; i < 36; i++) {
    guard.recordFrame(32, 1 / 30, true);
  }
  assert.equal(guard.getScale(), 1.0);
  const recovered = guard.recordFrame(15, 1 / 60, true);
  assert.equal(recovered.consecutiveSlowSec, 0);
  assert.equal(recovered.scale, 1.0);

  // Inactive lobby frames never trigger match resolution drop
  for (let i = 0; i < 90; i++) {
    guard.recordFrame(40, 1 / 30, false);
  }
  assert.equal(guard.getScale(), 1.0);

  // Sustained > 26ms for 2.0 continuous seconds during active match steps scale to 0.85
  let triggeredAtStep = -1;
  for (let i = 1; i <= 70; i++) {
    const snap = guard.recordFrame(31, 0.04, true); // 50 steps * 0.04s = 2.0s
    if (snap.changed) {
      triggeredAtStep = i;
      assert.equal(snap.scale, 0.85);
      assert.equal(snap.degraded, true);
      break;
    }
  }
  assert.equal(triggeredAtStep, 50, 'Should trigger right at 2.0 continuous seconds');
  assert.equal(guard.getScale(), 0.85);

  // Reset restores full 1.0 resolution scale
  guard.reset();
  assert.equal(guard.getScale(), 1.0);
});

test('evaluateStaggeredBotSchedule ticks nearby bots at 60Hz and staggers distant bots (>750u) across 4 buckets with dt*4', () => {
  // Nearby bot (400u away) ticks every frame with normal dt
  const near = evaluateStaggeredBotSchedule(1400, 1000, 1000, 1000, 3, 1, 1 / 60);
  assert.equal(near.isDistant, false);
  assert.equal(near.shouldTick, true);
  assert.ok(Math.abs(near.effectiveDt - 1 / 60) < 1e-6);

  // Distant bot (900u away, botIndex=2) ticks ONLY when frameTick % 4 === 2 with dt * 4
  const dt = 1 / 60;
  let tickCount = 0;
  for (let frame = 0; frame < 8; frame++) {
    const res = evaluateStaggeredBotSchedule(1900, 1000, 1000, 1000, 2, frame, dt);
    assert.equal(res.isDistant, true);
    if (frame % 4 === 2) {
      assert.equal(res.shouldTick, true);
      assert.ok(Math.abs(res.effectiveDt - dt * 4) < 1e-6);
      tickCount++;
    } else {
      assert.equal(res.shouldTick, false);
      assert.equal(res.effectiveDt, 0);
    }
  }
  assert.equal(tickCount, 2);
});

test('Pre-baked 512x512 fog vignette, 256x184 squashed tiles, minimap cap, nameplate cache key & FPS formatter', () => {
  assert.equal(BIOME_TILE_SQUASHED_WIDTH, 256);
  assert.equal(BIOME_TILE_SQUASHED_HEIGHT, 184);
  assert.ok(MINIMAP_BACKDROP_MAX_SIZE <= 320);
  assert.equal(FOG_VIGNETTE_CACHE_SIZE, 512);

  // Fog vignette rectangle aligns exact 520u vision boundary with 0.72 vertical camera tilt
  const rect = computeFogVignetteDrawRect(720, 450, WORLD_VISION_RADIUS, 0.9, REVERSE_TILT_Y, 0.56);
  assert.ok(Math.abs(rect.height / rect.width - REVERSE_TILT_Y) < 1e-6);
  assert.ok(Math.abs(rect.x + rect.width / 2 - 720) < 1e-6);
  assert.ok(Math.abs(rect.y + rect.height / 2 - 450) < 1e-6);

  // Nameplate cache key stays identical when state is unchanged and invalidates when HP changes
  const basePlate = {
    hp: 100, maxHp: 120, shield: 20, trailHp: 100, level: 7,
    name: 'Kael', role: 'BRAWLER', charKey: 'BERSERKER',
    isPlayer: false, isBounty: false, isPinged: false,
    primedElement: null, antiHeal: false, isCompact: true,
  };
  assert.equal(computeNameplateCacheKey(basePlate), computeNameplateCacheKey({ ...basePlate }));
  assert.notEqual(
    computeNameplateCacheKey(basePlate),
    computeNameplateCacheKey({ ...basePlate, hp: 82 })
  );

  // FPS diagnostics pill format (`60 FPS · 9ms`) and color coding
  const fast = formatFpsDiagnostics(60, 9.2);
  assert.equal(fast.label, '60 FPS · 9ms');
  assert.equal(fast.color, '#4ade80');
  const warn = formatFpsDiagnostics(45, 22.1);
  assert.equal(warn.label, '45 FPS · 22ms');
  assert.equal(warn.color, '#fbbf24');
  const slow = formatFpsDiagnostics(30, 33.4);
  assert.equal(slow.label, '30 FPS · 33ms');
  assert.equal(slow.color, '#fb7185');
});

test('Static HTML audit: hardware canvas context, in-match zero backdrop-filter, zero per-frame destination-out fog', () => {
  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.ok(
    indexHtml.includes("getContext('2d', { alpha: false, desynchronized: true })"),
    'Main canvas must request hardware-friendly { alpha: false, desynchronized: true } context'
  );
  assert.equal(
    /CANVAS\.getContext\([^)]*willReadFrequently\s*:\s*true/.test(indexHtml),
    false,
    'Main canvas must never use willReadFrequently: true'
  );
  assert.ok(
    indexHtml.includes('body.in-match'),
    'In-match CSS class must disable backdrop-filter and heavy box-shadow on HUD'
  );
  assert.equal(
    /globalCompositeOperation\s*=\s*['"]destination-out['"]/.test(indexHtml),
    false,
    'Zero per-frame destination-out fog compositing'
  );
});
