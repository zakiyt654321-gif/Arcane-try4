import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAMERA_ACTION_ZOOM,
  CAMERA_LOOKAHEAD_MAX,
  WORLD_VISION_CAP,
  classifyIslandBiome,
  computeCameraFocusTarget,
  generateIslandWorld,
  getBiomeDisplayName,
  getBiomeTileKey,
  isWithinWorldVisionCap,
} from './islandWorld.ts';

test('classifyIslandBiome, getBiomeTileKey, and getBiomeDisplayName map all 4 biomes cleanly', () => {
  assert.equal(classifyIslandBiome(10000, 10000), 'CITADEL');
  assert.equal(classifyIslandBiome(3500, 4000), 'GROVE');
  assert.equal(classifyIslandBiome(16500, 4000), 'OBSIDIAN');
  assert.equal(classifyIslandBiome(10000, 16500), 'TIDAL');

  assert.equal(getBiomeTileKey('CITADEL'), 'tile_citadel');
  assert.equal(getBiomeTileKey('GROVE'), 'tile_grove');
  assert.equal(getBiomeTileKey('OBSIDIAN'), 'tile_obsidian');
  assert.equal(getBiomeTileKey('TIDAL'), 'tile_tidal');

  assert.equal(getBiomeDisplayName('CITADEL'), 'Arcane Citadel');
  assert.equal(getBiomeDisplayName('GROVE'), 'Whispering Grove');
  assert.equal(getBiomeDisplayName('OBSIDIAN'), 'Obsidian Forge');
  assert.equal(getBiomeDisplayName('TIDAL'), 'Tidal Ruins');
});

test('generateIslandWorld produces deterministic staticProps, destructibles, jumpPads, and paths', () => {
  const a = generateIslandWorld(20000, 20000, 20260725);
  const b = generateIslandWorld(20000, 20000, 20260725);

  assert.equal(a.staticProps.length, b.staticProps.length);
  assert.equal(a.destructibles.length, b.destructibles.length);
  assert.equal(a.jumpPads.length, 8);
  assert.equal(a.paths.length, 12);
  assert.deepEqual(a.staticProps[0], b.staticProps[0]);
  assert.deepEqual(a.destructibles[0], b.destructibles[0]);
  assert.ok(a.staticProps.length >= 200, `Expected rich island staticProps, got ${a.staticProps.length}`);
  assert.ok(a.destructibles.length >= 30, `Expected destructibles, got ${a.destructibles.length}`);
});

test('computeCameraFocusTarget clamps look-ahead & action zoom and enforces 520u vision cap', () => {
  assert.equal(WORLD_VISION_CAP, 520);
  const aimed = computeCameraFocusTarget({
    playerX: 10000,
    playerY: 10000,
    playerZ: 0,
    isAiming: true,
    aimAngle: 0,
    velX: 0,
    velY: 0,
    maxSpeed: 240,
    isDashing: true,
    isJumpPadAirborne: false,
    isDropping: false,
    currentLookX: 0,
    currentLookY: 0,
    currentActionZoom: 1.0,
    deltaTime: 0.1,
    reducedMotion: false,
  });
  assert.ok(aimed.lookAheadX > 0 && aimed.lookAheadX <= CAMERA_LOOKAHEAD_MAX);
  assert.ok(aimed.actionZoom < 1.0 && aimed.actionZoom >= CAMERA_ACTION_ZOOM);

  assert.equal(isWithinWorldVisionCap(10000, 10000, 10520, 10000), true);
  assert.equal(isWithinWorldVisionCap(10000, 10000, 10521, 10000), false);
});

test('index.html is strictly 3D-only with zero 2.5D UI toggles, legacy canvases, or prop sheet references', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.equal(html.includes('2.5D Classic'), false, 'index.html must not contain 2.5D Classic toggle');
  assert.equal(html.includes('Arena Renderer'), false, 'index.html must not contain Arena Renderer toggle');
  assert.equal(html.includes('id="gameCanvas"'), false, 'Legacy #gameCanvas must be removed');
  assert.equal(html.includes('id="pixiGameCanvas"'), false, 'Legacy #pixiGameCanvas must be removed');
  assert.equal(html.includes('ar_renderer_mode'), false, 'Legacy ar_renderer_mode key must be removed');
  assert.equal(html.includes('props_structures.png'), false, 'Unused props_structures.png reference must be removed');
  assert.equal(html.includes('props_nature_loot.png'), false, 'Unused props_nature_loot.png reference must be removed');
  assert.ok(html.includes('id="threeGameCanvas"'), '#threeGameCanvas must be present');
  assert.ok(html.includes('id="hudOverlayCanvas"'), '#hudOverlayCanvas must be present');
});
