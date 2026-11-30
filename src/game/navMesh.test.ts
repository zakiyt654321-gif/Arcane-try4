import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NavMesh,
  buildNavMesh,
  createBotNavAgent,
  smoothPathFunnel,
  type NavPoint,
} from './navMesh.ts';
import { generateIsland25DWorld } from './island25d.ts';

function pathLength(start: NavPoint, waypoints: ReadonlyArray<NavPoint>): number {
  let len = 0;
  let px = start.x;
  let py = start.y;
  for (const wp of waypoints) {
    len += Math.hypot(wp.x - px, wp.y - py);
    px = wp.x;
    py = wp.y;
  }
  return len;
}

test('NavMesh builds adaptive quadtree with symmetric portals and excludes blocked obstacles', () => {
  const mesh = buildNavMesh({
    worldWidth: 2048,
    worldHeight: 2048,
    agentRadius: 20,
    minCellSize: 64,
    maxCellSize: 512,
    rectObstacles: [
      { id: 'wall', x: 960, y: 640, w: 128, h: 768 },
      { id: 'bush', x: 300, y: 300, w: 120, h: 120, type: 'bush' },
    ],
    circleObstacles: [
      { id: 'pillar', x: 1500, y: 1024, collisionRadius: 56 },
    ],
  });

  const stats = mesh.getStats();
  assert.ok(stats.polyCount > 8, `Expected multiple walkable polys, got ${stats.polyCount}`);
  assert.ok(stats.portalCount > 8, `Expected linked portals, got ${stats.portalCount}`);

  // Wall center and circular pillar center must NOT be walkable
  assert.equal(mesh.findPolygonAt(1024, 1024), null);
  assert.equal(mesh.findPolygonAt(1500, 1024), null);

  // Bushes are passable cover and must remain walkable
  assert.notEqual(mesh.findPolygonAt(360, 360), null);

  // Portal adjacency must be strictly symmetric
  for (const poly of mesh.polys) {
    for (const portal of poly.portals) {
      const nb = mesh.polys[portal.neighborId];
      assert.ok(nb, `Missing neighbor ${portal.neighborId}`);
      const reverse = nb.portals.find((p) => p.neighborId === poly.id);
      assert.ok(reverse, `Portal ${poly.id} -> ${nb.id} missing reverse edge`);
    }
  }
});

test('A* + Funnel routes cleanly around a solid wall and U-shaped trap without clipping obstacles', () => {
  // U-shaped trap opening to the West: bot starts inside the U pocket at (820, 1024),
  // goal is directly East across the back wall at (1320, 1024).
  // Naive steering gets stuck inside the U; A* must exit West and wrap around the arms!
  const mesh = buildNavMesh({
    worldWidth: 2048,
    worldHeight: 2048,
    agentRadius: 20,
    minCellSize: 64,
    maxCellSize: 512,
    rectObstacles: [
      // Back vertical wall (East side of U)
      { id: 'u_back', x: 1000, y: 720, w: 80, h: 608 },
      // Top arm extending West
      { id: 'u_top', x: 640, y: 720, w: 360, h: 80 },
      // Bottom arm extending West
      { id: 'u_bot', x: 640, y: 1248, w: 360, h: 80 },
    ],
  });

  const start = { x: 840, y: 1024 };
  const goal = { x: 1320, y: 1024 };

  assert.equal(mesh.hasLineOfSight(start.x, start.y, goal.x, goal.y), false);

  const res = mesh.findPath(start.x, start.y, goal.x, goal.y, { smooth: true });
  assert.equal(res.found, true, 'Expected A* to escape U-shaped trap');
  assert.equal(res.partial, false);
  assert.ok(res.waypoints.length >= 2, `Expected multi-segment detour around U-trap, got ${res.waypoints.length}`);

  // Verify every consecutive segment of the smoothed path has unobstructed LOS
  let prev = start;
  for (const wp of res.waypoints) {
    assert.ok(Number.isFinite(wp.x) && Number.isFinite(wp.y));
    assert.equal(
      mesh.hasLineOfSight(prev.x, prev.y, wp.x, wp.y),
      true,
      `Smoothed segment (${prev.x.toFixed(1)},${prev.y.toFixed(1)}) -> (${wp.x.toFixed(1)},${wp.y.toFixed(1)}) clipped obstacle`
    );
    prev = wp;
  }

  // Final waypoint reaches goal
  const last = res.waypoints[res.waypoints.length - 1];
  assert.ok(Math.hypot(last.x - goal.x, last.y - goal.y) < 10);

  // Compare smoothed funnel path length vs unsmoothed portal-midpoint path length
  const raw = mesh.findPath(start.x, start.y, goal.x, goal.y, { smooth: false });
  assert.equal(raw.found, true);
  const smoothLen = pathLength(start, res.waypoints);
  const rawLen = pathLength(start, raw.waypoints);
  assert.ok(
    smoothLen <= rawLen + 1,
    `Expected funnel smoothed path (${smoothLen.toFixed(1)}) <= raw midpoint path (${rawLen.toFixed(1)})`
  );
  assert.ok(
    res.waypoints.length < raw.waypoints.length,
    `Expected funnel (${res.waypoints.length} pts) to prune raw portal waypoints (${raw.waypoints.length} pts)`
  );
});

test('A* navigates over a walkable bridge across an impassable water moat', () => {
  const mesh = buildNavMesh({
    worldWidth: 2048,
    worldHeight: 2048,
    agentRadius: 20,
    minCellSize: 64,
    maxCellSize: 512,
    waterRects: [
      { id: 'river', x: 920, y: 0, w: 200, h: 2048, solid: true },
    ],
    bridgeRects: [
      { id: 'bridge_north', x: 860, y: 384, w: 320, h: 192 },
    ],
  });

  // Open water away from bridge must be non-walkable; bridge deck must be walkable
  assert.equal(mesh.findPolygonAt(1020, 1500), null);
  assert.notEqual(mesh.findPolygonAt(1020, 480), null);

  const start = { x: 400, y: 1500 };
  const goal = { x: 1640, y: 1500 };
  assert.equal(mesh.hasLineOfSight(start.x, start.y, goal.x, goal.y), false);

  const res = mesh.findPath(start.x, start.y, goal.x, goal.y, { smooth: true });
  assert.equal(res.found, true, 'Expected A* to route across north bridge');

  // At least one waypoint must pass through the bridge latitude band (y in [340, 620])
  const crossesBridge = res.waypoints.some((wp) => wp.y >= 340 && wp.y <= 620);
  assert.equal(crossesBridge, true, `Expected path to detour through north bridge, waypoints: ${JSON.stringify(res.waypoints)}`);

  // Every segment must stay clear of unbridged water
  let prev = start;
  for (const wp of res.waypoints) {
    assert.equal(mesh.hasLineOfSight(prev.x, prev.y, wp.x, wp.y), true);
    prev = wp;
  }
});

test('Dynamic destructible obstacles penalize NavMesh polygons and open up immediately when shattered', () => {
  const mesh = buildNavMesh({
    worldWidth: 2048,
    worldHeight: 2048,
    agentRadius: 20,
    minCellSize: 64,
    maxCellSize: 256,
  });

  const pillar = { id: 'crystal_1', x: 1024, y: 1024, radius: 36, active: true };
  mesh.syncDynamicObstacles([pillar]);

  assert.equal(mesh.getStats().dynamicObstacleCount, 1);
  assert.ok(mesh.getStats().penalizedPolyCount >= 1);
  assert.equal(mesh.hasLineOfSight(700, 1024, 1348, 1024, true), false);

  // Shatter the crystal pillar
  pillar.active = false;
  mesh.syncDynamicObstacles([pillar]);

  assert.equal(mesh.getStats().dynamicObstacleCount, 0);
  assert.equal(mesh.getStats().penalizedPolyCount, 0);
  assert.equal(mesh.hasLineOfSight(700, 1024, 1348, 1024, true), true);
});

test('BotNavAgent uses LOS fast-path, obeys frame budget, and simulates full obstacle navigation to goal', () => {
  const mesh = buildNavMesh({
    worldWidth: 2048,
    worldHeight: 2048,
    agentRadius: 20,
    minCellSize: 64,
    maxCellSize: 512,
    rectObstacles: [
      { id: 'mid_wall', x: 960, y: 580, w: 128, h: 880 },
    ],
  });

  const agent = createBotNavAgent();

  // 1. Direct LOS fast-path skips A* completely
  const openStep = mesh.stepBotAgent(agent, 200, 200, 600, 200, 1.0, { canReplan: true });
  assert.equal(openStep.usedPath, false);
  assert.equal(openStep.replanned, false);
  assert.ok(openStep.moveX > 0.99);

  // 2. When frame budget is exhausted (canReplan: false), no A* search is executed
  const blockedNoBudget = mesh.stepBotAgent(agent, 700, 1024, 1340, 1024, 1.1, { canReplan: false });
  assert.equal(blockedNoBudget.replanned, false);

  // 3. Simulate a bot walking around the mid_wall from (700, 1024) to (1340, 1024)
  let bx = 700;
  let by = 1024;
  let t = 2.0;
  const speed = 280;
  const dt = 0.05;
  let replans = 0;

  for (let stepIdx = 0; stepIdx < 240; stepIdx++) {
    const step = mesh.stepBotAgent(agent, bx, by, 1340, 1024, t, {
      canReplan: true,
      repathInterval: 0.6,
    });
    if (step.replanned) replans++;
    bx += step.moveX * speed * dt;
    by += step.moveY * speed * dt;
    t += dt;

    // Ensure bot never enters the solid wall interior
    const insideWall = bx > 960 && bx < 1088 && by > 580 && by < 1460;
    assert.equal(insideWall, false, `Bot entered solid wall at (${bx.toFixed(1)}, ${by.toFixed(1)})`);

    if (Math.hypot(bx - 1340, by - 1024) < 30) break;
  }

  assert.ok(replans >= 1, 'Expected at least one A* plan to navigate around wall');
  assert.ok(
    Math.hypot(bx - 1340, by - 1024) < 35,
    `Expected bot to reach goal around wall, ended at (${bx.toFixed(1)}, ${by.toFixed(1)})`
  );
});

test('smoothPathFunnel pulls straight line taut through wide corridor portals', () => {
  const portals = [
    { left: { x: 100, y: 0 }, right: { x: 100, y: 200 } },
    { left: { x: 200, y: 0 }, right: { x: 200, y: 200 } },
    { left: { x: 300, y: 0 }, right: { x: 300, y: 200 } },
  ];
  const pts = smoothPathFunnel({ x: 0, y: 100 }, { x: 400, y: 100 }, portals);
  assert.equal(pts.length, 1);
  assert.deepEqual(pts[0], { x: 400, y: 100 });
});

test('Full 20,000x20,000 Arcane Royale 2.5D island builds NavMesh and runs A* within mobile budget', () => {
  const world = generateIsland25DWorld(20000, 20000, 1337);
  const t0 = performance.now();
  const mesh = new NavMesh({
    worldWidth: 20000,
    worldHeight: 20000,
    agentRadius: 22,
    minCellSize: 64,
    maxCellSize: 625,
    minPortalWidth: 18,
    circleObstacles: world.staticProps,
  });
  const buildMs = performance.now() - t0;

  const stats = mesh.getStats();
  assert.ok(stats.polyCount > 500, `Expected rich 20k NavMesh, got ${stats.polyCount} polys`);
  assert.ok(stats.portalCount > 500, `Expected linked portals, got ${stats.portalCount}`);
  assert.ok(buildMs < 1500, `NavMesh build too slow: ${buildMs.toFixed(1)}ms`);

  // Run 10 cross-Citadel / multi-biome A* queries and verify fast execution
  const pairs: [number, number, number, number][] = [
    [8200, 8200, 11800, 11800],
    [10000, 7400, 10000, 12600],
    [6000, 6000, 14000, 14000],
    [13500, 6500, 6500, 13500],
    [9200, 9600, 10800, 10400],
  ];

  const qStart = performance.now();
  for (const [sx, sy, gx, gy] of pairs) {
    const res = mesh.findPath(sx, sy, gx, gy, { maxExpansions: 1200, smooth: true });
    assert.ok(res.found || res.partial, `Expected valid path from (${sx},${sy}) to (${gx},${gy})`);
    assert.ok(res.waypoints.length >= 1);
  }
  const avgMs = (performance.now() - qStart) / pairs.length;
  assert.ok(avgMs < 25, `Average A* query time (${avgMs.toFixed(2)}ms) exceeded budget`);
});
