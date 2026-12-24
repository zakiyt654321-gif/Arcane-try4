// ============================================================================
// ARCANE ROYALE — 4-BIOME FLOATING ISLAND WORLD DATA & ACTION CAMERA HELPERS
// ============================================================================
// Shared deterministic map layout, biome classification, 520u vision cap, and
// smooth action-camera focus helpers used by the 3D renderer, simulation, and
// AI NavMesh.
// ============================================================================

export const CAMERA_LOOKAHEAD_MAX = 55;
export const CAMERA_ACTION_ZOOM = 0.92;
export const WORLD_VISION_CAP = 520;
export const TILT_Y_SCALE = 0.72;
export const INV_TILT_Y_SCALE = 1 / TILT_Y_SCALE;

export type IslandBiomeId = 'CITADEL' | 'GROVE' | 'OBSIDIAN' | 'TIDAL';

export type BiomeTileKey =
  | 'tile_citadel'
  | 'tile_grove'
  | 'tile_obsidian'
  | 'tile_tidal';

export type PropSpriteKey =
  | 'pillar'
  | 'wall'
  | 'obelisk'
  | 'jump_pad'
  | 'tree'
  | 'dead_tree'
  | 'bush'
  | 'boulder'
  | 'chest'
  | 'barrel';

export interface MapAssetEntry {
  key: BiomeTileKey;
  path: string;
  kind: 'tile';
}

export const ISLAND_MAP_MANIFEST: ReadonlyArray<MapAssetEntry> = Object.freeze([
  { key: 'tile_citadel', path: './assets/Image/tile_citadel.png', kind: 'tile' },
  { key: 'tile_grove', path: './assets/Image/tile_grove.png', kind: 'tile' },
  { key: 'tile_obsidian', path: './assets/Image/tile_obsidian.png', kind: 'tile' },
  { key: 'tile_tidal', path: './assets/Image/tile_tidal.png', kind: 'tile' },
]);

export interface IslandStaticProp {
  id: string;
  spriteKey: 'pillar' | 'wall' | 'obelisk' | 'tree' | 'dead_tree' | 'bush' | 'boulder';
  biome: IslandBiomeId;
  x: number;
  y: number;
  footY: number;
  collisionRadius: number;
  drawScale: number;
  shadowRx: number;
  shadowRy: number;
  zHeight: number;
  flipX: boolean;
}

export interface IslandDestructibleSpawn {
  id: string;
  kind: 'CRATE' | 'BARREL' | 'CRYSTAL_PILLAR';
  spriteKey: 'chest' | 'barrel' | 'boulder' | 'obelisk';
  biome: IslandBiomeId;
  x: number;
  y: number;
  radius: number;
  maxHp: number;
  drawScale: number;
}

export interface IslandJumpPadSpawn {
  id: string;
  biome: IslandBiomeId;
  x: number;
  y: number;
  radius: number;
  label: string;
  pulseOffset: number;
}

export interface IslandPathSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  biome: IslandBiomeId;
  kind: 'stone_path' | 'tidal_channel' | 'magma_vein' | 'citadel_ring';
}

export interface IslandBiomeRegion {
  id: IslandBiomeId;
  name: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  color: string;
  accent: string;
}

export interface IslandWorldData {
  seed: number;
  arenaWidth: number;
  arenaHeight: number;
  citadelRadius: number;
  regions: IslandBiomeRegion[];
  staticProps: IslandStaticProp[];
  destructibles: IslandDestructibleSpawn[];
  jumpPads: IslandJumpPadSpawn[];
  paths: IslandPathSegment[];
}

export interface CameraFocusInput {
  playerX: number;
  playerY: number;
  playerZ: number;
  isAiming: boolean;
  aimAngle: number;
  velX: number;
  velY: number;
  maxSpeed: number;
  isDashing: boolean;
  isJumpPadAirborne: boolean;
  isDropping: boolean;
  currentLookX: number;
  currentLookY: number;
  currentActionZoom: number;
  deltaTime: number;
  reducedMotion: boolean;
}

export interface CameraFocusOutput {
  lookAheadX: number;
  lookAheadY: number;
  targetX: number;
  targetY: number;
  actionZoom: number;
}

// ============================================================================
// DETERMINISTIC SEEDED PRNG (`worldRng`)
// ============================================================================

export function createWorldRng(seed = 20260725): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// CAMERA FOCUS & 520u VISION CAP
// ============================================================================

export function computeCameraFocusTarget(input: CameraFocusInput): CameraFocusOutput {
  const dt = Math.max(0, Math.min(0.1, input.deltaTime || 0));

  let desiredLookX = 0;
  let desiredLookY = 0;

  if (!input.isDropping) {
    if (input.isAiming) {
      desiredLookX = Math.cos(input.aimAngle) * CAMERA_LOOKAHEAD_MAX;
      desiredLookY = Math.sin(input.aimAngle) * CAMERA_LOOKAHEAD_MAX;
    } else {
      const speed = Math.hypot(input.velX || 0, input.velY || 0);
      const refSpeed = Math.max(80, input.maxSpeed || 240);
      if (speed > 28) {
        const mag = Math.min(1, speed / refSpeed) * CAMERA_LOOKAHEAD_MAX;
        desiredLookX = (input.velX / speed) * mag;
        desiredLookY = (input.velY / speed) * mag;
      }
    }
  }

  const desiredMag = Math.hypot(desiredLookX, desiredLookY);
  if (desiredMag > CAMERA_LOOKAHEAD_MAX) {
    const s = CAMERA_LOOKAHEAD_MAX / desiredMag;
    desiredLookX *= s;
    desiredLookY *= s;
  }

  const lookBlend = 1 - Math.exp(-(input.reducedMotion ? 3.5 : 6.2) * dt);
  const lookAheadX = input.currentLookX + (desiredLookX - input.currentLookX) * lookBlend;
  const lookAheadY = input.currentLookY + (desiredLookY - input.currentLookY) * lookBlend;

  const wantsActionZoom =
    !input.reducedMotion && !input.isDropping && (input.isDashing || input.isJumpPadAirborne);
  const targetActionZoom = wantsActionZoom ? CAMERA_ACTION_ZOOM : 1.0;
  const zoomRate = wantsActionZoom ? 7.5 : 4.2;
  const zoomBlend = 1 - Math.exp(-zoomRate * dt);
  const actionZoom = input.currentActionZoom + (targetActionZoom - input.currentActionZoom) * zoomBlend;

  const targetX = input.playerX + lookAheadX;
  const targetY = input.isDropping
    ? input.playerY - (input.playerZ || 0) * INV_TILT_Y_SCALE
    : input.playerY + lookAheadY;

  return {
    lookAheadX,
    lookAheadY,
    targetX,
    targetY,
    actionZoom,
  };
}

export function isWithinWorldVisionCap(
  observerX: number,
  observerY: number,
  targetX: number,
  targetY: number,
  visionRadius = WORLD_VISION_CAP
): boolean {
  const dx = targetX - observerX;
  const dy = targetY - observerY;
  return dx * dx + dy * dy <= visionRadius * visionRadius;
}

// ============================================================================
// 4-BIOME ISLAND CLASSIFIER & DETERMINISTIC WORLD GEN
// ============================================================================

export function classifyIslandBiome(
  x: number,
  y: number,
  arenaWidth = 20000,
  arenaHeight = 20000
): IslandBiomeId {
  const cx = arenaWidth * 0.5;
  const cy = arenaHeight * 0.5;
  const dx = x - cx;
  const dy = y - cy;
  const citadelRadius = Math.min(arenaWidth, arenaHeight) * 0.21;

  const angle = Math.atan2(dy, dx);
  const organicRim = citadelRadius * (1 + 0.045 * Math.cos(angle * 4));
  if (dx * dx + dy * dy <= organicRim * organicRim) {
    return 'CITADEL';
  }

  const seamX = cx + Math.sin(y * 0.00045) * 650;
  const seamY = cy + Math.cos(x * 0.00045) * 650;

  if (x < seamX && y < seamY + 1100) {
    return 'GROVE';
  }

  if (x >= seamX && y < seamY + 300) {
    return 'OBSIDIAN';
  }

  return 'TIDAL';
}

export function getBiomeTileKey(biome: IslandBiomeId): BiomeTileKey {
  switch (biome) {
    case 'CITADEL':
      return 'tile_citadel';
    case 'GROVE':
      return 'tile_grove';
    case 'OBSIDIAN':
      return 'tile_obsidian';
    case 'TIDAL':
      return 'tile_tidal';
  }
}

export function getBiomeDisplayName(biome: IslandBiomeId): string {
  switch (biome) {
    case 'CITADEL':
      return 'Arcane Citadel';
    case 'GROVE':
      return 'Whispering Grove';
    case 'OBSIDIAN':
      return 'Obsidian Forge';
    case 'TIDAL':
      return 'Tidal Ruins';
  }
}

export function generateIslandWorld(
  arenaWidth = 20000,
  arenaHeight = 20000,
  seed = 20260725
): IslandWorldData {
  const rng = createWorldRng(seed);
  const cx = arenaWidth * 0.5;
  const cy = arenaHeight * 0.5;
  const citadelRadius = Math.min(arenaWidth, arenaHeight) * 0.21;

  const regions: IslandBiomeRegion[] = [
    { id: 'CITADEL', name: 'Arcane Citadel', x: 0.5, y: 0.5, color: '#c8b48c', accent: '#fbbf24' },
    { id: 'GROVE', name: 'Whispering Grove', x: 0.23, y: 0.28, color: '#2d6a4f', accent: '#4ade80' },
    { id: 'OBSIDIAN', name: 'Obsidian Forge', x: 0.77, y: 0.26, color: '#3b1f2b', accent: '#f97316' },
    { id: 'TIDAL', name: 'Tidal Ruins', x: 0.56, y: 0.79, color: '#1b4965', accent: '#22d3ee' },
  ];

  const jumpPads: IslandJumpPadSpawn[] = [
    { id: 'JP_CITADEL_N', biome: 'CITADEL', x: cx, y: cy - 1650, radius: 42, label: 'Citadel North Pad', pulseOffset: 0.0 },
    { id: 'JP_CITADEL_S', biome: 'CITADEL', x: cx, y: cy + 1650, radius: 42, label: 'Citadel South Pad', pulseOffset: 1.1 },
    { id: 'JP_CITADEL_W', biome: 'CITADEL', x: cx - 1650, y: cy, radius: 42, label: 'Citadel West Pad', pulseOffset: 2.2 },
    { id: 'JP_CITADEL_E', biome: 'CITADEL', x: cx + 1650, y: cy, radius: 42, label: 'Citadel East Pad', pulseOffset: 3.3 },
    { id: 'JP_GROVE_NW', biome: 'GROVE', x: 4800, y: 5200, radius: 42, label: 'Grove Canopy Pad', pulseOffset: 4.4 },
    { id: 'JP_OBSIDIAN_NE', biome: 'OBSIDIAN', x: 15200, y: 5100, radius: 42, label: 'Forge Spire Pad', pulseOffset: 5.5 },
    { id: 'JP_TIDAL_SW', biome: 'TIDAL', x: 6200, y: 15200, radius: 42, label: 'Tidal West Flank', pulseOffset: 6.6 },
    { id: 'JP_TIDAL_SE', biome: 'TIDAL', x: 14600, y: 15000, radius: 42, label: 'Tidal East Flank', pulseOffset: 7.7 },
  ];

  const paths: IslandPathSegment[] = [
    { x1: 1800, y1: 3200, x2: 4400, y2: 5200, width: 220, biome: 'GROVE', kind: 'stone_path' },
    { x1: 4400, y1: 5200, x2: 6400, y2: 7600, width: 210, biome: 'GROVE', kind: 'stone_path' },
    { x1: 6400, y1: 7600, x2: 8000, y2: 9600, width: 230, biome: 'GROVE', kind: 'stone_path' },
    { x1: 2200, y1: 9400, x2: 5600, y2: 9800, width: 190, biome: 'GROVE', kind: 'stone_path' },
    { x1: 5600, y1: 9800, x2: 7800, y2: 10000, width: 210, biome: 'GROVE', kind: 'stone_path' },
    { x1: 12200, y1: 9800, x2: 15200, y2: 7800, width: 190, biome: 'OBSIDIAN', kind: 'magma_vein' },
    { x1: 15200, y1: 7800, x2: 17800, y2: 4600, width: 170, biome: 'OBSIDIAN', kind: 'magma_vein' },
    { x1: 13200, y1: 3200, x2: 15400, y2: 5800, width: 165, biome: 'OBSIDIAN', kind: 'magma_vein' },
    { x1: 10000, y1: 13400, x2: 10000, y2: 18200, width: 240, biome: 'TIDAL', kind: 'tidal_channel' },
    { x1: 5800, y1: 15600, x2: 10000, y2: 15200, width: 200, biome: 'TIDAL', kind: 'tidal_channel' },
    { x1: 10000, y1: 15200, x2: 15200, y2: 15600, width: 200, biome: 'TIDAL', kind: 'tidal_channel' },
    { x1: 13400, y1: 12600, x2: 16600, y2: 16800, width: 180, biome: 'TIDAL', kind: 'tidal_channel' },
  ];

  const staticProps: IslandStaticProp[] = [];
  const destructibles: IslandDestructibleSpawn[] = [];

  const isClearOfSpecials = (x: number, y: number, minGap: number): boolean => {
    if (x < 680 || x > arenaWidth - 680 || y < 680 || y > arenaHeight - 680) return false;
    if (Math.hypot(x - cx, y - cy) < 420) return false;
    for (let i = 0; i < jumpPads.length; i++) {
      if (Math.hypot(x - jumpPads[i].x, y - jumpPads[i].y) < 230) return false;
    }
    for (let i = 0; i < staticProps.length; i++) {
      const p = staticProps[i];
      if (Math.hypot(x - p.x, y - p.y) < minGap + p.collisionRadius) return false;
    }
    for (let i = 0; i < destructibles.length; i++) {
      const d = destructibles[i];
      if (Math.hypot(x - d.x, y - d.y) < Math.max(110, minGap * 0.72)) return false;
    }
    return true;
  };

  let propSeq = 1;
  const pushStatic = (
    spriteKey: IslandStaticProp['spriteKey'],
    biome: IslandBiomeId,
    x: number,
    y: number,
    drawScale = 1.0,
    flipX = false
  ) => {
    const specMap: Record<
      IslandStaticProp['spriteKey'],
      { r: number; sx: number; sy: number; zh: number }
    > = {
      pillar: { r: 28, sx: 36, sy: 18, zh: 76 },
      wall: { r: 44, sx: 58, sy: 24, zh: 68 },
      obelisk: { r: 30, sx: 38, sy: 19, zh: 96 },
      tree: { r: 32, sx: 50, sy: 24, zh: 112 },
      dead_tree: { r: 32, sx: 48, sy: 22, zh: 108 },
      bush: { r: 22, sx: 32, sy: 16, zh: 42 },
      boulder: { r: 36, sx: 46, sy: 22, zh: 58 },
    };
    const sp = specMap[spriteKey];
    staticProps.push({
      id: `prop_${propSeq++}`,
      spriteKey,
      biome,
      x: Math.round(x),
      y: Math.round(y),
      footY: Math.round(y),
      collisionRadius: Math.round(sp.r * drawScale),
      drawScale,
      shadowRx: Math.round(sp.sx * drawScale),
      shadowRy: Math.round(sp.sy * drawScale),
      zHeight: Math.round(sp.zh * drawScale),
      flipX,
    });
  };

  let destSeq = 1;
  const pushDestructible = (
    kind: IslandDestructibleSpawn['kind'],
    spriteKey: IslandDestructibleSpawn['spriteKey'],
    biome: IslandBiomeId,
    x: number,
    y: number,
    drawScale = 1.0
  ) => {
    const radius = kind === 'CRYSTAL_PILLAR' ? 28 : kind === 'BARREL' ? 20 : 22;
    const maxHp = kind === 'CRYSTAL_PILLAR' ? 110 : kind === 'BARREL' ? 35 : 45;
    destructibles.push({
      id: `dest_${destSeq++}`,
      kind,
      spriteKey,
      biome,
      x: Math.round(x),
      y: Math.round(y),
      radius,
      maxHp,
      drawScale,
    });
  };

  // 1. ARCANE CITADEL (Center)
  const sanctuaryRingR = 620;
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const px = cx + Math.cos(ang) * sanctuaryRingR;
    const py = cy + Math.sin(ang) * sanctuaryRingR;
    pushStatic(i % 2 === 0 ? 'pillar' : 'wall', 'CITADEL', px, py, 1.0, i % 2 === 1);
  }
  const innerRingR = 1120;
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2 + Math.PI / 10;
    const px = cx + Math.cos(ang) * innerRingR;
    const py = cy + Math.sin(ang) * innerRingR;
    if (isClearOfSpecials(px, py, 210)) {
      pushStatic(i % 3 === 0 ? 'wall' : 'pillar', 'CITADEL', px, py, 1.08, i % 2 === 1);
    }
  }
  const midWallR = 2350;
  for (let i = 0; i < 14; i++) {
    if (i % 4 === 0) continue;
    const ang = (i / 14) * Math.PI * 2;
    const wx = cx + Math.cos(ang) * midWallR;
    const wy = cy + Math.sin(ang) * midWallR;
    if (isClearOfSpecials(wx, wy, 220)) {
      pushStatic(i % 2 === 0 ? 'wall' : 'pillar', 'CITADEL', wx, wy, 1.05, i % 2 === 1);
    }
  }
  const outerCitadelR = 3450;
  for (let i = 0; i < 18; i++) {
    if (i % 4 === 0) continue;
    const ang = (i / 18) * Math.PI * 2 + 0.1;
    const px = cx + Math.cos(ang) * outerCitadelR;
    const py = cy + Math.sin(ang) * outerCitadelR;
    if (isClearOfSpecials(px, py, 220)) {
      pushStatic(i % 3 === 0 ? 'wall' : 'pillar', 'CITADEL', px, py, 0.96 + rng() * 0.18, rng() > 0.5);
    }
  }
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2 + 0.25;
    const r = i < 4 ? 760 : 1450 + (i % 2) * 1400;
    const tx = cx + Math.cos(ang) * r;
    const ty = cy + Math.sin(ang) * r;
    if (isClearOfSpecials(tx, ty, 140)) {
      pushDestructible('CRATE', 'chest', 'CITADEL', tx, ty, 1.0);
    }
  }

  // 2. WHISPERING GROVE (West / Northwest)
  for (let attempt = 0; attempt < 260 && staticProps.length < 135; attempt++) {
    const x = 900 + rng() * 8800;
    const y = 900 + rng() * 10400;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'GROVE') continue;
    if (!isClearOfSpecials(x, y, 275)) continue;
    const roll = rng();
    const key: IslandStaticProp['spriteKey'] = roll < 0.54 ? 'tree' : roll < 0.78 ? 'bush' : 'boulder';
    pushStatic(key, 'GROVE', x, y, 0.92 + rng() * 0.32, rng() > 0.5);
  }
  for (let attempt = 0; attempt < 45 && destructibles.length < 22; attempt++) {
    const x = 1200 + rng() * 8200;
    const y = 1200 + rng() * 9800;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'GROVE') continue;
    if (!isClearOfSpecials(x, y, 200)) continue;
    const kind = rng() < 0.65 ? 'CRATE' : 'CRYSTAL_PILLAR';
    pushDestructible(kind, kind === 'CRATE' ? 'chest' : 'boulder', 'GROVE', x, y, 1.0);
  }

  // 3. OBSIDIAN FORGE (East / Northeast)
  for (let attempt = 0; attempt < 220 && staticProps.length < 195; attempt++) {
    const x = 10400 + rng() * 8700;
    const y = 900 + rng() * 9600;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'OBSIDIAN') continue;
    if (!isClearOfSpecials(x, y, 290)) continue;
    const roll = rng();
    const key: IslandStaticProp['spriteKey'] =
      roll < 0.44 ? 'boulder' : roll < 0.66 ? 'dead_tree' : roll < 0.86 ? 'wall' : 'pillar';
    pushStatic(key, 'OBSIDIAN', x, y, 0.94 + rng() * 0.28, rng() > 0.5);
  }
  for (let attempt = 0; attempt < 95 && destructibles.length < 44; attempt++) {
    const x = 10800 + rng() * 8000;
    const y = 1200 + rng() * 8800;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'OBSIDIAN') continue;
    if (!isClearOfSpecials(x, y, 190)) continue;
    const roll = rng();
    if (roll < 0.58) {
      pushDestructible('BARREL', 'barrel', 'OBSIDIAN', x, y, 1.05);
      if (rng() < 0.4 && destructibles.length < 44) {
        const bx2 = x + (rng() > 0.5 ? 78 : -78);
        const by2 = y + (rng() - 0.5) * 64;
        if (isClearOfSpecials(bx2, by2, 70)) {
          pushDestructible('BARREL', 'barrel', 'OBSIDIAN', bx2, by2, 1.0);
        }
      }
    } else if (roll < 0.85) {
      pushDestructible('CRATE', 'chest', 'OBSIDIAN', x, y, 1.06);
    } else {
      pushDestructible('CRYSTAL_PILLAR', 'boulder', 'OBSIDIAN', x, y, 1.0);
    }
  }

  // 4. TIDAL RUINS (South / Southeast)
  for (let attempt = 0; attempt < 240 && staticProps.length < 258; attempt++) {
    const x = 1000 + rng() * 18000;
    const y = 10600 + rng() * 8400;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'TIDAL') continue;
    if (!isClearOfSpecials(x, y, 285)) continue;
    const roll = rng();
    const key: IslandStaticProp['spriteKey'] = roll < 0.45 ? 'obelisk' : roll < 0.78 ? 'pillar' : 'wall';
    pushStatic(key, 'TIDAL', x, y, 0.95 + rng() * 0.28, rng() > 0.5);
  }
  for (let attempt = 0; attempt < 60 && destructibles.length < 54; attempt++) {
    const x = 1400 + rng() * 17200;
    const y = 11000 + rng() * 7800;
    if (classifyIslandBiome(x, y, arenaWidth, arenaHeight) !== 'TIDAL') continue;
    if (!isClearOfSpecials(x, y, 200)) continue;
    const roll = rng();
    if (roll < 0.45) {
      pushDestructible('CRATE', 'chest', 'TIDAL', x, y, 1.0);
    } else if (roll < 0.75) {
      pushDestructible('BARREL', 'barrel', 'TIDAL', x, y, 1.0);
    } else {
      pushDestructible('CRYSTAL_PILLAR', 'obelisk', 'TIDAL', x, y, 0.92);
    }
  }

  return {
    seed,
    arenaWidth,
    arenaHeight,
    citadelRadius,
    regions,
    staticProps,
    destructibles,
    jumpPads,
    paths,
  };
}

export const IslandWorldBridge = {
  CAMERA_LOOKAHEAD_MAX,
  CAMERA_ACTION_ZOOM,
  WORLD_VISION_CAP,
  TILT_Y_SCALE,
  INV_TILT_Y_SCALE,
  ISLAND_MAP_MANIFEST,
  createWorldRng,
  computeCameraFocusTarget,
  isWithinWorldVisionCap,
  classifyIslandBiome,
  getBiomeTileKey,
  getBiomeDisplayName,
  generateIslandWorld,
};

if (typeof window !== 'undefined') {
  (window as unknown as { __AR_ISLAND_WORLD__?: typeof IslandWorldBridge }).__AR_ISLAND_WORLD__ = IslandWorldBridge;
  window.dispatchEvent(new CustomEvent('ar:island-world-ready', { detail: IslandWorldBridge }));
}
