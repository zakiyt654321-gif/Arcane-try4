// ============================================================================
// ARCANE ROYALE — THREE.JS 3D-ONLY MATCH RENDERER
// ============================================================================
// Unified low-poly 3D floating island + Sculta-generated .glb environment props
// (single-material vertex-colored InstancedMesh batched) + instanced animated
// champion sprite billboards. Zero per-frame allocations and < 20-25 draw calls.
// ============================================================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MoonlitGroundSystem } from './moonlitGround.ts';
import { sharedResourcePack } from './resourcePack';
import {
  LOOT_ARCHETYPES,
  type LootArchetype,
  resolveLootArchetype,
  resolveLootRarityStyle,
  createLootAnimOut,
  computeLootAnimState,
  createFighterAnimOut,
  computeFighterAnimState,
} from './lootVisuals.ts';

export const WORLD_TO_3D_SCALE = 0.05; // 100 world units = 5 Three.js meters
export const CAMERA_PITCH_RAD = (31 * Math.PI) / 180; // 31° low-brawler 3D action camera (~0.541 rad)
export const CAMERA_FOV_DEG = 46;
export const ISLAND_WORLD_DEFAULT = 20000;
export const ISLAND_SKIRT_DEPTH = 36;
export const FOG_VISION_RADIUS = 520;

export const GLB_PROP_KEYS = [
  'pillar',
  'wall',
  'obelisk',
  'chest',
  'barrel',
  'boulder',
  'tree',
  'dead_tree',
  'bush',
] as const;

export const SCULTA_PROP_KEYS = [
  ...GLB_PROP_KEYS,
  'jump_pad',
] as const;

export const MAX_POOLED_DYNAMIC_LIGHTS = 3;
export const MAX_DYNAMIC_LIGHTS = MAX_POOLED_DYNAMIC_LIGHTS;

export interface DynamicLightCandidate {
  x: number;
  y: number;
  wx: number;
  wy: number;
  wz: number;
  priority: number;
  colorHex: number;
  intensity: number;
  distance: number;
  decay: number;
  active: boolean;
}

/**
 * Selects up to `maxSlots` highest-scoring dynamic light candidates using
 * `priority / (distSq + 1)` with zero heap allocations.
 */
export function selectPriorityDynamicLightIndices(
  candidates: ReadonlyArray<DynamicLightCandidate>,
  camX: number,
  camY: number,
  outIndices: Int32Array,
  outScores: Float32Array,
  maxSlots: number = MAX_DYNAMIC_LIGHTS
): number {
  const slots = Math.max(0, Math.min(maxSlots, outIndices.length, outScores.length));
  for (let s = 0; s < slots; s++) {
    outIndices[s] = -1;
    outScores[s] = -1;
  }
  if (slots === 0) return 0;

  let chosen = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c || !c.active || c.intensity <= 0.001) continue;
    const dx = c.x - camX;
    const dy = c.y - camY;
    const distSq = dx * dx + dy * dy;
    const score = Math.max(0, c.priority) / (distSq + 1);
    if (score <= 0) continue;

    // Insert into fixed descending top-K list (slots <= 3)
    let insertAt = -1;
    for (let s = 0; s < slots; s++) {
      if (score > outScores[s]) {
        insertAt = s;
        break;
      }
    }
    if (insertAt < 0) continue;
    for (let s = slots - 1; s > insertAt; s--) {
      outIndices[s] = outIndices[s - 1];
      outScores[s] = outScores[s - 1];
    }
    outIndices[insertAt] = i;
    outScores[insertAt] = score;
    if (chosen < slots) chosen++;
  }
  return chosen;
}

export type ScultaPropKey = (typeof SCULTA_PROP_KEYS)[number];
export type ChampionKey = 'BERSERKER' | 'TIDECALLER' | 'SHADOW';
const CHAMPION_KEYS: readonly ChampionKey[] = ['BERSERKER', 'TIDECALLER', 'SHADOW'];

const GLB_ALIAS_URLS: Partial<Record<ScultaPropKey, readonly string[]>> = {
  boulder: ['./assets/models/boulder.glb', './assets/models/rock.glb'],
  wall: ['./assets/models/wall.glb', './assets/models/ruin.glb'],
  chest: ['./assets/models/chest.glb', './assets/models/crate.glb'],
  obelisk: ['./assets/models/obelisk.glb', './assets/models/pedestal.glb'],
};

export interface PropTargetScaleSpec {
  height: number;
  maxFootprint: number;
  yOffset?: number;
}

export const PROP_TARGET_SPECS: Readonly<Record<ScultaPropKey, PropTargetScaleSpec>> = Object.freeze({
  pillar: { height: 9.2, maxFootprint: 5.4 },
  wall: { height: 6.2, maxFootprint: 10.2 },
  obelisk: { height: 11.4, maxFootprint: 5.2 },
  chest: { height: 2.8, maxFootprint: 3.6 },
  barrel: { height: 2.8, maxFootprint: 2.5 },
  jump_pad: { height: 0.9, maxFootprint: 6.2 },
  boulder: { height: 5.0, maxFootprint: 6.8 },
  tree: { height: 11.5, maxFootprint: 7.4 },
  dead_tree: { height: 11.0, maxFootprint: 6.8 },
  bush: { height: 3.8, maxFootprint: 4.8 },
});

const POOL_CAPS = Object.freeze({
  fighters: 50,
  propsPerKey: 240,
  loot: 120,
  projectiles: 140,
  particles: 220,
  clouds: 26,
  crowns: 16,
  contactShadows: 560,
});

// Direction order: right, down-right, down, down-left, left, up-left, up, up-right.
// Frame slots per direction: [idle, walkA, walkB, attack].
export const DIRECTION_FRAME_MAP: Record<string, number[][][]> = {
  BERSERKER: [
    [[1, 4], [2, 3], [2, 4], [3, 4]],
    [[0, 3], [0, 4], [1, 3], [0, 4]],
    [[0, 0], [0, 2], [0, 3], [0, 2]],
    [[1, 0], [1, 2], [2, 0], [3, 0]],
    [[1, 1], [2, 1], [1, 1], [2, 1]],
    [[3, 3, 1], [3, 3, 1], [3, 1], [3, 3, 1]],
    [[0, 1], [2, 2], [3, 1], [3, 2]],
    [[3, 3], [3, 4], [3, 3], [3, 4]],
  ],
  TIDECALLER: [
    [[2, 0, 1], [2, 1, 1], [2, 0, 1], [2, 1, 1]],
    [[1, 0, 1], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[0, 0], [0, 1], [0, 2], [0, 4]],
    [[1, 0], [1, 1], [1, 0], [1, 1]],
    [[2, 0], [2, 1], [2, 0], [2, 1]],
    [[3, 0], [4, 3, 1], [5, 3, 1], [3, 0]],
    [[2, 2], [3, 1], [4, 0], [5, 1]],
    [[2, 4], [3, 4], [4, 4], [5, 4]],
  ],
  SHADOW: [
    [[1, 4], [2, 3], [2, 4], [3, 4]],
    [[0, 0], [0, 1], [0, 2], [0, 4]],
    [[0, 0], [0, 2], [0, 3], [0, 4]],
    [[1, 0], [0, 1, 1], [1, 0], [0, 3, 1]],
    [[1, 1], [1, 2], [2, 0], [1, 2]],
    [[2, 0], [2, 1], [1, 1], [2, 0]],
    [[1, 3], [2, 1], [2, 2], [3, 1]],
    [[2, 3], [3, 0], [3, 3], [3, 4]],
  ],
};

export function resolveSpriteFrameDescriptor(
  charKey: string,
  facingAngle: number,
  animFrame: number
): { sector: number; row: number; col: number; flipX: boolean } {
  const twoPi = Math.PI * 2;
  const norm = ((facingAngle % twoPi) + twoPi) % twoPi;
  const sector = Math.floor(((norm + Math.PI / 8) % twoPi) / (Math.PI / 4)) % 8;
  const table = DIRECTION_FRAME_MAP[charKey] || DIRECTION_FRAME_MAP.BERSERKER;
  const dirFrames = table[sector] || table[0];
  const idx = Math.max(0, Math.min(dirFrames.length - 1, Number.isFinite(animFrame) ? Math.floor(animFrame) : 0));
  const f = dirFrames[idx] || dirFrames[0];
  return {
    sector,
    row: f[0] || 0,
    col: f[1] || 0,
    flipX: Boolean(f[2]),
  };
}

export type ThreeFrameAssets = {
  biomeTiles?: Record<string, HTMLCanvasElement | HTMLImageElement | null>;
  championSheets?: Record<string, HTMLImageElement | HTMLCanvasElement | null>;
  championGrids?: Record<string, { cols: number; rows: number }>;
};

export type ThreeWorldSnapshot = {
  time: number;
  arenaWidth: number;
  arenaHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  focalY?: number;
  cameraX: number;
  cameraY: number;
  cameraZoom: number;
  shakeX: number;
  shakeY: number;
  graphicsQuality: string;
  reducedMotion: boolean;
  fogRadius: number;
  player: {
    x: number;
    y: number;
    z: number;
    alive: boolean;
  } | null;
  storm: {
    x: number;
    y: number;
    radius: number;
    nextX: number;
    nextY: number;
    nextRadius: number;
    state?: string;
  };
  paths?: Array<{ kind: string; x1: number; y1: number; x2: number; y2: number; width: number }>;
  staticProps: Array<{
    kind?: string;
    spriteKey?: string;
    x: number;
    y: number;
    w?: number;
    h?: number;
    height?: number;
    radius?: number;
    biome?: string;
    drawScale?: number;
    flipX?: boolean;
  }>;
  destructibles: Array<{
    active?: boolean;
    kind?: string;
    type?: string;
    spriteKey?: string;
    x: number;
    y: number;
    hp?: number;
    maxHp?: number;
    radius?: number;
    hitFlash?: number;
    drawScale?: number;
  }>;
  jumpPads?: Array<{ x: number; y: number; radius?: number; cooldown?: number }>;
  loot: Array<{
    active?: boolean;
    x: number;
    y: number;
    z?: number;
    vz?: number;
    bounceCount?: number;
    color?: string;
    kind?: string;
    type?: string;
    amount?: number;
    rarity?: string;
  }>;
  entities: Array<{
    id?: string | number;
    alive: boolean;
    isPlayer?: boolean;
    isSquadMate?: boolean;
    charKey: string;
    x: number;
    y: number;
    z?: number;
    radius?: number;
    facingAngle: number;
    animState?: string;
    animFrame?: number;
    squashAmount?: number;
    invuln?: number;
    hitFlash?: number;
    hp: number;
    maxHp: number;
    shield?: number;
    maxShield?: number;
    mp?: number;
    maxMp?: number;
    elims?: number;
    inBush?: boolean;
    invisible?: boolean;
    shieldActive?: boolean;
    ultReady?: boolean;
    isDashing?: boolean;
    hasBounty?: boolean;
    color?: string;
  }>;
  projectiles: Array<{
    active?: boolean;
    x: number;
    y: number;
    z?: number;
    radius?: number;
    vx?: number;
    vy?: number;
    color?: string;
    kind?: string;
    type?: string;
  }>;
  particles: Array<{
    active?: boolean;
    x: number;
    y: number;
    z?: number;
    size?: number;
    alpha?: number;
    life?: number;
    color?: string;
  }>;
};

// Zero-GC module-scope scratch math objects
const _v3A = new THREE.Vector3();
const _v3B = new THREE.Vector3();
const _camRight = new THREE.Vector3(1, 0, 0);
const _camUp = new THREE.Vector3(0, 1, 0);
const _spriteUp = new THREE.Vector3(0, 1, 0);
const _worldUp = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _mat4 = new THREE.Matrix4();
const _projScreenMatrix = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _box3 = new THREE.Box3();
const _scale = new THREE.Vector3();
const _ndc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitVec = new THREE.Vector3();
const _lootAnimOut = createLootAnimOut();
const _fighterAnimOut = createFighterAnimOut();
const _lootBeaconColor = new THREE.Color();

// ---------------------------------------------------------------------------
// PURE TESTABLE MATH HELPERS
// ---------------------------------------------------------------------------

export function worldTo3D(
  wx: number,
  wy: number,
  wz = 0,
  scale: number = WORLD_TO_3D_SCALE
): { x: number; y: number; z: number } {
  const s = Number.isFinite(scale) && scale > 0 ? scale : WORLD_TO_3D_SCALE;
  return {
    x: (Number.isFinite(wx) ? wx : 0) * s,
    y: Math.max(0, Number.isFinite(wz) ? wz : 0) * s,
    z: (Number.isFinite(wy) ? wy : 0) * s,
  };
}

export function computeStaticPropCacheKey(
  cameraX: number,
  cameraY: number,
  cameraZoom: number,
  sProps: ReadonlyArray<{ x: number; y: number }>,
  glbLoadedCount: number,
  sanctuaryNear: boolean
): string {
  const cellX = Math.floor((cameraX || 0) / 120);
  const cellY = Math.floor((cameraY || 0) / 120);
  const zoomQ = Math.round((cameraZoom || 1) * 20);
  const count = sProps.length;
  const first = count > 0 ? sProps[0] : null;
  const last = count > 0 ? sProps[count - 1] : null;
  const fx = first ? Math.round(first.x) : 0;
  const fy = first ? Math.round(first.y) : 0;
  const lx = last ? Math.round(last.x) : 0;
  const ly = last ? Math.round(last.y) : 0;
  return `${cellX},${cellY}|${zoomQ}|${count}|${fx},${fy},${lx},${ly}|${glbLoadedCount}|${sanctuaryNear ? 1 : 0}`;
}

export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  return window.innerWidth <= 900 && ('ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0);
}

export function getThreeTargetDpr(
  quality: string,
  deviceDpr = 1,
  isSoftwareGl = false
): number {
  if (isSoftwareGl) return 1;
  const safeDpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  const q = String(quality || 'high').toLowerCase();
  if (q === 'low') return 1;
  if (q === 'medium') return Math.min(safeDpr, 1.15);
  return Math.min(safeDpr, 1.5);
}

/**
 * Pure testable ground-plane raycast converting screen CSS pixels into exact
 * unscaled Arcane Royale world coordinates (matching hitboxes 1:1).
 */
export function screenToWorld3DWithCamera(
  screenX: number,
  screenY: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: THREE.Camera | null,
  scale: number = WORLD_TO_3D_SCALE
): { x: number; y: number; hit: boolean } {
  if (!camera || viewportWidth <= 0 || viewportHeight <= 0 || scale <= 0) {
    return { x: 0, y: 0, hit: false };
  }
  _ndc.set((screenX / viewportWidth) * 2 - 1, -(screenY / viewportHeight) * 2 + 1);
  _raycaster.setFromCamera(_ndc, camera);
  const intersected = _raycaster.ray.intersectPlane(_groundPlane, _hitVec);
  if (!intersected) {
    return { x: 0, y: 0, hit: false };
  }
  return {
    x: intersected.x / scale,
    y: intersected.z / scale,
    hit: true,
  };
}

export interface Camera3DPose {
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  fovDeg: number;
}

export function compute3DCameraPose(
  camX: number,
  camY: number,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
  options?: {
    scale?: number;
    fovDeg?: number;
    pitchRad?: number;
    shakeX?: number;
    shakeY?: number;
  }
): Camera3DPose {
  const s = options?.scale ?? WORLD_TO_3D_SCALE;
  const fovDeg = options?.fovDeg ?? CAMERA_FOV_DEG;
  const pitchRad = options?.pitchRad ?? CAMERA_PITCH_RAD;
  const safeZoom = Math.max(0.28, Math.min(3.5, Number.isFinite(zoom) && zoom > 0 ? zoom : 1));
  const safeW = Math.max(240, Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280);
  const safeH = Math.max(240, Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 720);
  const fovRad = (fovDeg * Math.PI) / 180;
  // Equal visible arena area across Portrait and Landscape using geometric mean dimension
  const eqDim = Math.sqrt(safeW * safeH);
  const desiredWorldSpan = (eqDim * s) / safeZoom;
  const distance = Math.max(36, Math.min(165, (desiredWorldSpan / (2 * Math.tan(fovRad * 0.5))) * 0.94));

  const targetX = (camX + (options?.shakeX || 0)) * s;
  const targetY = 0;
  const targetZ = (camY + (options?.shakeY || 0)) * s;

  return {
    posX: targetX,
    posY: targetY + Math.sin(pitchRad) * distance,
    posZ: targetZ + Math.cos(pitchRad) * distance,
    targetX,
    targetY,
    targetZ,
    distance,
    fovDeg,
  };
}

/**
 * Applies vertical principal-point framing offset in Portrait mode via setViewOffset
 * so the 3D arena stays 100% full-bleed behind translucent controls while the hero sits
 * cleanly in the upper playable zone aligned 1:1 with HUD overlays and raycasting.
 */
export function applyPortraitFocalOffset(
  camera: THREE.PerspectiveCamera,
  viewportWidth: number,
  viewportHeight: number,
  focalY?: number
): number {
  const vw = Math.max(1, Math.round(viewportWidth));
  const vh = Math.max(1, Math.round(viewportHeight));
  const targetFocal =
    Number.isFinite(focalY) && (focalY as number) > 0
      ? (focalY as number)
      : vh > vw
        ? Math.round(vh * 0.34)
        : vh * 0.5;
  const offsetY = Math.round(vh * 0.5 - targetFocal);
  if (Math.abs(offsetY) > 1) {
    camera.setViewOffset(vw, vh, 0, offsetY, vw, vh);
    return offsetY;
  }
  camera.clearViewOffset();
  camera.aspect = vw / vh;
  camera.updateProjectionMatrix();
  return 0;
}

export interface BillboardUvCoords {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  flipX: boolean;
  row: number;
  col: number;
}

export function computeBillboardUvOffset(
  charKey: string,
  facingAngle: number,
  animFrame: number,
  cols: number,
  rows: number
): BillboardUvCoords {
  const safeCols = Math.max(1, Math.floor(cols) || 5);
  const safeRows = Math.max(1, Math.floor(rows) || 4);
  const desc = resolveSpriteFrameDescriptor(charKey, facingAngle, animFrame);
  const col = Math.max(0, Math.min(safeCols - 1, desc.col));
  const row = Math.max(0, Math.min(safeRows - 1, desc.row));
  const padU = 0.0025;
  const padV = 0.0025;
  const rawU0 = col / safeCols + padU;
  const rawU1 = (col + 1) / safeCols - padU;
  const v1 = 1 - row / safeRows - padV;
  const v0 = 1 - (row + 1) / safeRows + padV;
  return {
    u0: desc.flipX ? rawU1 : rawU0,
    u1: desc.flipX ? rawU0 : rawU1,
    v0,
    v1,
    flipX: desc.flipX,
    row,
    col,
  };
}

export function resolvePropModelKey(rawKey?: string, kind?: string): ScultaPropKey {
  const k = String(rawKey || '').toLowerCase();
  if ((SCULTA_PROP_KEYS as readonly string[]).includes(k)) {
    return k as ScultaPropKey;
  }
  const upper = String(kind || rawKey || '').toUpperCase();
  if (upper.includes('BARREL')) return 'barrel';
  if (upper.includes('CRATE') || upper.includes('CHEST')) return 'chest';
  if (upper.includes('JUMP') || upper.includes('PAD')) return 'jump_pad';
  if (upper.includes('OBELISK') || upper.includes('CRYSTAL') || upper.includes('PEDESTAL')) return 'obelisk';
  if (upper.includes('DEAD_TREE') || upper.includes('DEADTREE')) return 'dead_tree';
  if (upper.includes('BUSH') || upper.includes('SHRUB')) return 'bush';
  if (upper.includes('TREE')) return 'tree';
  if (upper.includes('WALL') || upper.includes('RUIN')) return 'wall';
  if (upper.includes('PILLAR') || upper.includes('COLUMN')) return 'pillar';
  return 'boulder';
}

// ---------------------------------------------------------------------------
// GEOMETRY MERGING & PROP PART BATCHING (1 DRAW CALL PER ARCHETYPE)
// ---------------------------------------------------------------------------

interface PropSubPiece {
  geometry: THREE.BufferGeometry;
  color: THREE.Color;
  emissiveWeight: number;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
}

interface PropModelEntry {
  key: ScultaPropKey;
  loadedFromGlb: boolean;
  mesh: THREE.InstancedMesh;
  maxCount: number;
  count: number;
}

interface UnifiedFighterPool {
  mesh: THREE.InstancedMesh;
  material: THREE.ShaderMaterial;
  uvAttr: THREE.InstancedBufferAttribute;
  tintAttr: THREE.InstancedBufferAttribute;
  heroIdxAttr: THREE.InstancedBufferAttribute;
  tiltAttr: THREE.InstancedBufferAttribute;
  count: number;
}

export interface DrawCallContributor {
  name: string;
  type: string;
  instances: number;
  estimatedDrawCalls: number;
}

export interface DrawCallStatsSnapshot {
  drawCalls: number;
  triangles: number;
  visibleContributors: number;
  contributors: DrawCallContributor[];
}

export type ThreeInitResult = {
  ok: boolean;
  reason?: string;
};

export interface ThreePoolTelemetry {
  fightersActive: number;
  fightersMax: number;
  propsActive: number;
  destructiblesActive: number;
  jumpPadsActive: number;
  lootActive: number;
  projectilesActive: number;
  particlesActive: number;
  glbModelsLoaded: number;
  glbModelsTotal: number;
  isSoftwareGl: boolean;
  drawCalls: number;
  grassActive: number;
  crystalsActive: number;
  mushroomsActive: number;
  rubbleActive: number;
  curbsActive: number;
  dressingRebuilds: number;
}

function isSoftwareWebGLRenderer(rendererName: string): boolean {
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererName || '');
}

function createRadialTexture(
  stops: Array<[number, string]>,
  size = 64
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const half = size * 0.5;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  for (let i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createRingTexture(
  innerColor: string,
  outerColor: string,
  size = 96
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const half = size * 0.5;
  const g = ctx.createRadialGradient(half, half, half * 0.42, half, half, half);
  g.addColorStop(0.0, 'rgba(0,0,0,0)');
  g.addColorStop(0.42, 'rgba(0,0,0,0)');
  g.addColorStop(0.62, innerColor);
  g.addColorStop(0.82, outerColor);
  g.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function extractImageSource(raw: unknown): HTMLImageElement | HTMLCanvasElement | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { canvas?: unknown; tagName?: string };
  if (rec.canvas && typeof rec.canvas === 'object') {
    return rec.canvas as HTMLCanvasElement;
  }
  const tag = String(rec.tagName || '').toUpperCase();
  if (tag === 'CANVAS' || tag === 'IMG') {
    return raw as HTMLImageElement | HTMLCanvasElement;
  }
  return null;
}

function hashSeeded(x: number, y: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// Shared uniforms for zero-DC shader-based pillar/wall/obelisk/tree occlusion fade
const _sharedOccUniforms = {
  uOccCamPos: { value: new THREE.Vector3(500, 30, 540) },
  uOccPlayerPos: { value: new THREE.Vector3(500, 2.2, 500) },
  uOccEnabled: { value: 1.0 },
};

function createPropStandardMaterial(
  roughness = 0.72,
  metalness = 0.08,
  envMapIntensity = 0.28
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness,
    metalness,
    envMapIntensity,
  });
  mat.customProgramCacheKey = () => 'arcane-prop-sunlit-occ-v3';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOccCamPos = _sharedOccUniforms.uOccCamPos;
    shader.uniforms.uOccPlayerPos = _sharedOccUniforms.uOccPlayerPos;
    shader.uniforms.uOccEnabled = _sharedOccUniforms.uOccEnabled;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aEmissive;\nvarying float vPropEmissive;\nvarying vec3 vPropWorldPos;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPropEmissive = aEmissive;'
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 _wpOcc = vec4(transformed, 1.0);
        #ifdef USE_BATCHING
          _wpOcc = batchingMatrix * _wpOcc;
        #endif
        #ifdef USE_INSTANCING
          _wpOcc = instanceMatrix * _wpOcc;
        #endif
        vPropWorldPos = (modelMatrix * _wpOcc).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uOccCamPos;
        uniform vec3 uOccPlayerPos;
        uniform float uOccEnabled;
        varying float vPropEmissive;
        varying vec3 vPropWorldPos;`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (uOccEnabled > 0.5 && vPropWorldPos.y > 1.35) {
          vec3 _seg = uOccPlayerPos - uOccCamPos;
          float _segLenSq = max(0.001, dot(_seg, _seg));
          float _tOcc = dot(vPropWorldPos - uOccCamPos, _seg) / _segLenSq;
          if (_tOcc > 0.08 && _tOcc < 0.94) {
            vec3 _closest = uOccCamPos + _seg * _tOcc;
            float _dRay = length(vPropWorldPos.xz - _closest.xz);
            float _fadeRad = mix(4.2, 3.1, _tOcc);
            if (_dRay < _fadeRad) {
              float _keep = smoothstep(0.6, _fadeRad, _dRay) * 0.72 + 0.18;
              float _dither = fract(sin(dot(floor(gl_FragCoord.xy * 0.5), vec2(12.9898, 78.233))) * 43758.5453);
              if (_dither > _keep) discard;
            }
          }
        }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n  totalEmissiveRadiance += vColor.rgb * vPropEmissive * 0.35;\n#endif'
      );
  };
  return mat;
}

/**
 * Merges multiple sub-meshes of a single prop into ONE vertex-colored BufferGeometry
 * with an `aEmissive` attribute and ONE shared MeshStandardMaterial shader program,
 * collapsing 3–5 draw calls per Sculta .glb prop down to 1 draw call.
 */
function mergePropPiecesIntoSingleMesh(
  pieces: PropSubPiece[]
): { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } {
  const prepared: Array<{
    pos: Float32Array;
    norm: Float32Array;
    vCount: number;
    srcColor: THREE.BufferAttribute | null;
    color: THREE.Color;
    emissiveWeight: number;
  }> = [];

  let totalVerts = 0;
  let roughSum = 0;
  let metalSum = 0;
  let envSum = 0;

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const nonIdx = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry;
    if (!nonIdx.attributes.normal) {
      nonIdx.computeVertexNormals();
    }
    const posAttr = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
    const normAttr = nonIdx.attributes.normal as THREE.BufferAttribute | undefined;
    if (!posAttr || posAttr.count === 0) {
      if (nonIdx !== p.geometry) nonIdx.dispose();
      continue;
    }

    const vCount = posAttr.count;
    const posCopy = new Float32Array(vCount * 3);
    const normCopy = new Float32Array(vCount * 3);
    for (let v = 0; v < vCount; v++) {
      posCopy[v * 3] = posAttr.getX(v);
      posCopy[v * 3 + 1] = posAttr.getY(v);
      posCopy[v * 3 + 2] = posAttr.getZ(v);
      normCopy[v * 3] = normAttr ? normAttr.getX(v) : 0;
      normCopy[v * 3 + 1] = normAttr ? normAttr.getY(v) : 1;
      normCopy[v * 3 + 2] = normAttr ? normAttr.getZ(v) : 0;
    }

    const srcColor = (nonIdx.attributes.color as THREE.BufferAttribute | undefined) || null;
    prepared.push({
      pos: posCopy,
      norm: normCopy,
      vCount,
      srcColor,
      color: p.color,
      emissiveWeight: p.emissiveWeight,
    });
    totalVerts += vCount;
    roughSum += p.roughness;
    metalSum += p.metalness;
    envSum += p.envMapIntensity;

    if (nonIdx !== p.geometry) nonIdx.dispose();
    p.geometry.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);
  const outEmissive = new Float32Array(totalVerts);

  let cursor = 0;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    outPos.set(item.pos, cursor * 3);
    outNorm.set(item.norm, cursor * 3);
    for (let v = 0; v < item.vCount; v++) {
      const idx = (cursor + v) * 3;
      if (item.srcColor) {
        outCol[idx] = item.srcColor.getX(v) * item.color.r;
        outCol[idx + 1] = item.srcColor.getY(v) * item.color.g;
        outCol[idx + 2] = item.srcColor.getZ(v) * item.color.b;
      } else {
        outCol[idx] = item.color.r;
        outCol[idx + 1] = item.color.g;
        outCol[idx + 2] = item.color.b;
      }
      outEmissive[cursor + v] = item.emissiveWeight;
    }
    cursor += item.vCount;
  }

  const mergedGeo = new THREE.BufferGeometry();
  mergedGeo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  mergedGeo.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  mergedGeo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  mergedGeo.setAttribute('aEmissive', new THREE.BufferAttribute(outEmissive, 1));
  mergedGeo.computeBoundingSphere();

  const count = Math.max(1, prepared.length);
  const mat = createPropStandardMaterial(roughSum / count, metalSum / count, envSum / count);

  return { geometry: mergedGeo, material: mat };
}

function buildFallbackMergedProp(key: ScultaPropKey): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
} {
  const stoneColor = new THREE.Color(0xddd3be);
  const darkColor = new THREE.Color(0x9a907d);
  const slateColor = new THREE.Color(0xc4b9a3);
  const goldColor = new THREE.Color(0xb89658);
  const glowColor = new THREE.Color(0x5f8d86);
  const violetColor = new THREE.Color(0x7fb4b0);
  const amberColor = new THREE.Color(0xd99b44);
  const woodColor = new THREE.Color(0x8c6239);

  const makeBox = (
    w: number,
    h: number,
    d: number,
    y: number,
    color: THREE.Color,
    emissiveWeight = 0,
    roughness = 0.7,
    metalness = 0.1,
    ox = 0,
    oz = 0,
    rotY = 0
  ): PropSubPiece => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rotY !== 0) g.rotateY(rotY);
    g.translate(ox, y + h * 0.5, oz);
    return { geometry: g, color, emissiveWeight, roughness, metalness, envMapIntensity: metalness > 0.4 ? 1.18 : 0.62 };
  };
  const makeCyl = (
    rt: number,
    rb: number,
    h: number,
    y: number,
    segs: number,
    color: THREE.Color,
    emissiveWeight = 0,
    roughness = 0.7,
    metalness = 0.1,
    ox = 0,
    oz = 0
  ): PropSubPiece => {
    const g = new THREE.CylinderGeometry(rt, rb, h, segs);
    g.translate(ox, y + h * 0.5, oz);
    return { geometry: g, color, emissiveWeight, roughness, metalness, envMapIntensity: metalness > 0.4 ? 1.18 : 0.62 };
  };

  let pieces: PropSubPiece[];
  switch (key) {
    case 'pillar':
      pieces = [
        makeCyl(1.85, 2.05, 0.42, 0, 8, darkColor, 0, 0.74, 0.14),
        makeCyl(1.52, 1.78, 0.36, 0.42, 8, slateColor, 0, 0.68, 0.10),
        makeCyl(1.42, 1.46, 0.16, 0.78, 8, goldColor, 0, 0.28, 0.84),
        makeCyl(1.08, 1.24, 4.9, 0.94, 10, stoneColor, 0, 0.66, 0.08),
        makeCyl(1.26, 1.26, 0.34, 3.38, 8, glowColor, 1.0, 0.2, 0.0),
        makeCyl(1.42, 1.10, 0.42, 5.84, 8, goldColor, 0, 0.28, 0.84),
        makeBox(3.15, 0.48, 3.15, 6.26, darkColor, 0, 0.72, 0.14),
        makeBox(2.55, 0.28, 2.55, 6.74, slateColor, 0, 0.66, 0.10),
      ];
      break;
    case 'wall':
      pieces = [
        makeBox(8.4, 0.65, 2.7, 0, darkColor, 0, 0.74, 0.14),
        makeBox(7.7, 2.9, 1.95, 0.65, stoneColor, 0, 0.68, 0.08),
        makeBox(7.4, 0.24, 2.08, 2.58, glowColor, 0.95, 0.2, 0.0),
        makeBox(7.9, 0.16, 2.22, 3.55, goldColor, 0, 0.28, 0.84),
        makeBox(8.15, 0.34, 2.38, 3.71, darkColor, 0, 0.72, 0.14),
        makeBox(1.68, 0.85, 1.95, 4.05, slateColor, 0, 0.68, 0.1, -2.85, 0),
        makeBox(1.68, 0.85, 1.95, 4.05, slateColor, 0, 0.68, 0.1, 0, 0),
        makeBox(1.68, 0.85, 1.95, 4.05, slateColor, 0, 0.68, 0.1, 2.85, 0),
      ];
      break;
    case 'obelisk':
      pieces = [
        makeCyl(2.15, 2.45, 0.55, 0, 6, darkColor, 0, 0.74, 0.14),
        makeCyl(1.70, 1.95, 0.45, 0.55, 6, slateColor, 0, 0.68, 0.10),
        makeCyl(1.52, 1.62, 0.24, 1.0, 6, goldColor, 0, 0.28, 0.84),
        makeCyl(0.86, 1.25, 3.0, 1.24, 4, slateColor, 0, 0.68, 0.10),
        makeCyl(0.95, 0.95, 0.22, 4.24, 4, goldColor, 0, 0.28, 0.84),
        makeCyl(0.82, 0.88, 0.26, 4.46, 4, glowColor, 1.0, 0.2, 0.0),
        makeCyl(0.48, 0.82, 2.8, 4.72, 4, darkColor, 0, 0.72, 0.14),
        makeCyl(0.06, 0.56, 1.5, 7.9, 4, violetColor, 1.0, 0.2, 0.0),
      ];
      break;
    case 'chest': {
      const lidGeo = new THREE.CylinderGeometry(0.94, 0.94, 2.68, 8, 1, false, 0, Math.PI);
      lidGeo.rotateZ(Math.PI * 0.5);
      lidGeo.translate(0, 1.56, 0);
      pieces = [
        makeBox(2.85, 0.24, 2.05, 0, darkColor, 0, 0.45, 0.65),
        makeBox(2.68, 1.25, 1.88, 0.24, woodColor, 0, 0.78, 0.04),
        makeBox(2.82, 0.18, 2.02, 1.41, goldColor, 0, 0.28, 0.84),
        { geometry: lidGeo, color: new THREE.Color(0x54301a), emissiveWeight: 0, roughness: 0.82, metalness: 0.04, envMapIntensity: 0.55 },
        makeBox(0.72, 0.72, 0.20, 1.10, goldColor, 0, 0.28, 0.84, 0, 0.98),
        makeBox(0.32, 0.38, 0.16, 1.28, glowColor, 1.0, 0.2, 0.0, 0, 1.08),
      ];
      break;
    }
    case 'barrel':
      pieces = [
        makeCyl(0.98, 0.84, 1.15, 0, 12, woodColor, 0, 0.78, 0.04),
        makeCyl(0.84, 0.98, 1.10, 1.15, 12, woodColor, 0, 0.78, 0.04),
        makeCyl(0.93, 0.89, 0.16, 0.26, 12, darkColor, 0, 0.45, 0.72),
        makeCyl(1.06, 1.06, 0.16, 1.07, 12, goldColor, 0, 0.28, 0.84),
        makeCyl(0.89, 0.93, 0.16, 1.84, 12, darkColor, 0, 0.45, 0.72),
        makeBox(0.34, 0.34, 0.14, 0.98, amberColor, 0.95, 0.25, 0.05, 0, 0.98),
      ];
      break;
    case 'jump_pad': {
      const ringGeo = new THREE.CylinderGeometry(2.1, 2.25, 0.14, 16, 1, true);
      const violetRim = new THREE.Color(0xb76eff);
      pieces = [
        makeCyl(2.55, 2.85, 0.28, 0, 8, darkColor, 0, 0.72, 0.14),
        makeCyl(2.32, 2.44, 0.16, 0.28, 12, goldColor, 0, 0.28, 0.84),
        makeCyl(1.92, 1.92, 0.10, 0.42, 16, glowColor, 1.0, 0.18, 0.0),
        { geometry: ringGeo, color: violetRim, emissiveWeight: 0.95, roughness: 0.2, metalness: 0.1, envMapIntensity: 0.85 },
        makeBox(0.32, 0.14, 1.4, 0.46, goldColor, 0, 0.28, 0.84, 0, 0),
        makeBox(1.4, 0.14, 0.32, 0.46, goldColor, 0, 0.28, 0.84, 0, 0),
        makeCyl(0.05, 0.46, 0.72, 0.84, 4, glowColor, 1.0, 0.18, 0.0),
      ];
      ringGeo.translate(0, 0.50, 0);
      break;
    }
    case 'tree':
      pieces = [
        makeCyl(0.46, 0.92, 3.9, 0, 8, new THREE.Color(0x54301a), 0, 0.84, 0.02),
        makeCyl(1.2, 2.35, 2.35, 2.75, 8, new THREE.Color(0x1f5c3e), 0, 0.82, 0.0),
        makeCyl(0.95, 1.95, 2.15, 4.15, 8, new THREE.Color(0x2d7d4f), 0, 0.8, 0.0, -0.22, 0.15),
        makeCyl(0.65, 1.48, 1.95, 5.45, 8, new THREE.Color(0x1f5c3e), 0, 0.82, 0.0, 0.18, -0.14),
        makeCyl(0.12, 0.96, 1.65, 6.75, 8, new THREE.Color(0x2d7d4f), 0, 0.8, 0.0),
      ];
      break;
    case 'dead_tree':
      pieces = [
        makeCyl(0.42, 0.96, 4.4, 0, 7, new THREE.Color(0x3a2621), 0, 0.86, 0.04),
        makeBox(0.32, 2.6, 0.32, 3.2, new THREE.Color(0x2f2326), 0, 0.86, 0.05, -0.78, 0.25, 0.45),
        makeBox(0.28, 2.3, 0.28, 3.7, new THREE.Color(0x2f2326), 0, 0.86, 0.05, 0.72, -0.25, -0.45),
        makeCyl(0.12, 0.28, 0.65, 2.95, 5, amberColor, 0.95, 0.25, 0.05, -0.32, 0.32),
      ];
      break;
    case 'bush': {
      const b1 = new THREE.IcosahedronGeometry(1.15, 1);
      b1.scale(1.1, 0.84, 1.1);
      b1.translate(0, 0.95, 0);
      const b2 = new THREE.IcosahedronGeometry(0.82, 1);
      b2.scale(1.05, 0.82, 1.05);
      b2.translate(-0.76, 0.72, 0.34);
      const b3 = new THREE.IcosahedronGeometry(0.80, 1);
      b3.scale(1.05, 0.82, 1.05);
      b3.translate(0.74, 0.72, -0.28);
      pieces = [
        { geometry: b1, color: new THREE.Color(0x246b49), emissiveWeight: 0, roughness: 0.82, metalness: 0.02, envMapIntensity: 0.55 },
        { geometry: b2, color: new THREE.Color(0x368f64), emissiveWeight: 0, roughness: 0.80, metalness: 0.02, envMapIntensity: 0.55 },
        { geometry: b3, color: new THREE.Color(0x2d7d56), emissiveWeight: 0, roughness: 0.82, metalness: 0.02, envMapIntensity: 0.55 },
        makeBox(0.28, 0.28, 0.28, 1.48, glowColor, 0.95, 0.2, 0.0, 0.05, 0.1),
      ];
      break;
    }
    case 'boulder':
    default: {
      const gMain = new THREE.IcosahedronGeometry(1.95, 1);
      gMain.scale(1.24, 0.84, 1.04);
      gMain.translate(-0.1, 1.25, 0);
      const gShard = new THREE.DodecahedronGeometry(1.15, 0);
      gShard.scale(1.05, 0.82, 0.95);
      gShard.translate(1.32, 0.80, 0.50);
      pieces = [
        { geometry: gMain, color: slateColor, emissiveWeight: 0, roughness: 0.86, metalness: 0.06, envMapIntensity: 0.55 },
        { geometry: gShard, color: darkColor, emissiveWeight: 0, roughness: 0.88, metalness: 0.08, envMapIntensity: 0.52 },
        makeCyl(0.06, 0.26, 1.25, 1.38, 5, glowColor, 1.0, 0.2, 0.0, 0.42, 0.25),
      ];
      break;
    }
  }
  return mergePropPiecesIntoSingleMesh(pieces);
}

/**
 * Splits multi-variation `.glb` packs (such as Poly Pizza `Rocks`, `Trees`, `Dead Trees`,
 * or `Modular Ruins`) into individual child props with pivots re-centered at XZ (0, 0)
 * and bounding-box minimum grounded cleanly at `y = 0`. Composite single-prop groups
 * with overlapping parts around the origin remain intact as a single entry.
 */
export function splitMultiPropVariations(root: THREE.Object3D): THREE.Object3D[] {
  root.updateMatrixWorld(true);
  const container =
    root.children.length === 1 && root.children[0].children.length > 1 ? root.children[0] : root;
  const children = container.children.filter((ch) => {
    let hasMesh = false;
    ch.traverse((n) => {
      if ((n as THREE.Mesh).isMesh) hasMesh = true;
    });
    return hasMesh;
  });
  if (children.length <= 1) return [root];

  const childBoxes: Array<{ obj: THREE.Object3D; box: THREE.Box3; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  for (const ch of children) {
    const b = new THREE.Box3().setFromObject(ch);
    childBoxes.push({ obj: ch, box: b, minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z });
  }

  // Group children by overlapping/touching XZ bounding boxes (union-find).
  // Composite single props (wall piers/merlons, obelisk hovering crystal, pillar spurs)
  // share overlapping XZ footprints with their parent body and stay 1 connected prop;
  // disjoint multi-prop packs (e.g. two trees side-by-side) split cleanly.
  const n = childBoxes.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const next = parent[c];
      parent[c] = r;
      c = next;
    }
    return r;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const touchPad = 0.12;
  for (let i = 0; i < n; i++) {
    const a = childBoxes[i];
    for (let j = i + 1; j < n; j++) {
      const b = childBoxes[j];
      const overlapX = a.maxX + touchPad >= b.minX && b.maxX + touchPad >= a.minX;
      const overlapZ = a.maxZ + touchPad >= b.minZ && b.maxZ + touchPad >= a.minZ;
      if (overlapX && overlapZ) {
        unite(i, j);
      }
    }
  }

  const components = new Map<number, THREE.Object3D[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = components.get(r);
    if (!list) {
      list = [];
      components.set(r, list);
    }
    list.push(childBoxes[i].obj);
  }
  if (components.size <= 1) return [root];

  const splitGroups: THREE.Object3D[] = [];
  components.forEach((objs) => {
    const wrapper = new THREE.Group();
    wrapper.name = objs[0]?.name || `Variation_${splitGroups.length}`;
    for (const src of objs) {
      const clone = src.clone(true);
      wrapper.add(clone);
    }
    wrapper.updateMatrixWorld(true);
    const lb = new THREE.Box3().setFromObject(wrapper);
    const lc = new THREE.Vector3();
    lb.getCenter(lc);
    for (const ch of wrapper.children) {
      ch.position.x -= lc.x;
      ch.position.y -= lb.min.y;
      ch.position.z -= lc.z;
    }
    wrapper.updateMatrixWorld(true);
    splitGroups.push(wrapper);
  });
  return splitGroups.length > 0 ? splitGroups : [root];
}

/**
 * Normalizes and merges loaded glTF scene parts into ONE single vertex-colored
 * BufferGeometry + Material per archetype (1 draw call per Sculta/CC0 .glb!).
 * Enforces XZ centering, `y = 0` grounding, collider-safe scale, and `<= 3600` verts.
 */
export function extractNormalizedGlbMergedProp(
  root: THREE.Object3D,
  spec: PropTargetScaleSpec,
  propKey?: ScultaPropKey
): { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } | null {
  const variations = splitMultiPropVariations(root);
  const chosenRoot = variations[0] || root;
  chosenRoot.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(chosenRoot);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  rawBox.getSize(size);
  rawBox.getCenter(center);

  // Pair external pedestal.glb (`obelisk`) with a hovering sculpted emissive crystal apex if none exists
  let hasHighEmissive = false;
  chosenRoot.traverse((child) => {
    const mesh = child as THREE.Mesh;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const std = mat as THREE.MeshStandardMaterial | undefined;
    if (std?.emissive && std.emissive.r + std.emissive.g + std.emissive.b > 0.05) {
      hasHighEmissive = true;
    }
  });
  const appendCrystalCrown = propKey === 'obelisk' && !hasHighEmissive;

  const safeH = Math.max(0.01, size.y * (appendCrystalCrown ? 1.32 : 1.0));
  const safeFoot = Math.max(0.01, Math.max(size.x, size.z));
  const scaleFactor = Math.min(spec.height / safeH, spec.maxFootprint / safeFoot);
  const offsetX = -center.x * scaleFactor;
  const offsetY = -rawBox.min.y * scaleFactor + (spec.yOffset || 0);
  const offsetZ = -center.z * scaleFactor;

  const bakeMatrix = new THREE.Matrix4().makeTranslation(offsetX, offsetY, offsetZ);
  const scaleMat = new THREE.Matrix4().makeScale(scaleFactor, scaleFactor, scaleFactor);
  bakeMatrix.multiply(scaleMat);

  const pieces: PropSubPiece[] = [];
  chosenRoot.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    geo.applyMatrix4(bakeMatrix);
    geo.computeVertexNormals();

    const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const std = srcMat as THREE.MeshStandardMaterial | undefined;
    const col = new THREE.Color(0xcbd5e1);
    let emissiveWeight = 0;
    let roughness = 0.72;
    let metalness = 0.08;
    let envMapIntensity = 0.62;

    if (std && std.isMeshStandardMaterial) {
      if (std.color) {
        col.copy(std.color);
        // Re-grade foliage greens to sunlit highland olive/cypress pine (World 1+3)
        if (col.g > col.r * 1.12 && col.g > col.b * 1.04) {
          col.multiply(new THREE.Color(0.84, 0.96, 0.72));
          roughness = Math.max(std.roughness ?? 0.80, 0.84);
        } else {
          // Gently warm neutral stones toward sun-bleached ivory limestone
          col.lerp(new THREE.Color(0xddd3be), 0.24);
          roughness = Math.max(0.68, std.roughness ?? 0.78);
        }
      }
      metalness = Math.min(0.45, std.metalness ?? 0.08);
      envMapIntensity = metalness > 0.35 ? 0.75 : 0.48;
      if (std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b) > 0.05) {
        // Soften neon emissives into restrained sunlit verdigris/bronze accents
        emissiveWeight = Math.min(0.32, (std.emissiveIntensity || 0.3) * 0.4);
        col.copy(std.emissive).lerp(new THREE.Color(0x6ea099), 0.55);
      }
    }

    pieces.push({
      geometry: geo,
      color: col,
      emissiveWeight,
      roughness,
      metalness,
      envMapIntensity,
    });
  });

  if (appendCrystalCrown && pieces.length > 0) {
    const topY = (rawBox.max.y - rawBox.min.y) * scaleFactor + (spec.yOffset || 0);
    const crystalGeo = new THREE.OctahedronGeometry(0.72, 0);
    crystalGeo.scale(0.88, 1.6, 0.88);
    crystalGeo.translate(0, topY + 1.45, 0);
    pieces.push({
      geometry: crystalGeo,
      color: new THREE.Color(0x7ec8e3),
      emissiveWeight: 1.0,
      roughness: 0.22,
      metalness: 0.08,
      envMapIntensity: 0.75,
    });
  }

  if (pieces.length === 0) return null;
  const merged = mergePropPiecesIntoSingleMesh(pieces);
  merged.geometry.computeBoundingBox();
  if (merged.geometry.attributes.position.count > 3600) {
    merged.geometry.dispose();
    merged.material.dispose();
    return null;
  }
  return merged;
}

// ---------------------------------------------------------------------------
// PROCEDURAL PBR LOOT TEXTURES & 8 MULTI-PART SCULPTED LOOT ARCHETYPES
// ---------------------------------------------------------------------------

interface LootPbrTextureSet {
  albedoMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function createLootPbrTextureSet(): LootPbrTextureSet | null {
  if (typeof document === 'undefined') return null;
  const size = 256;

  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  };

  // 1. Albedo micro-surface map (sRGB): subtle brushed metallic/enamel bevels + hammered grain
  const cAlbedo = makeCanvas();
  const aCtx = cAlbedo.getContext('2d');
  // 2. Roughness map (Linear): varied specular response (darker = glossier, lighter = matte)
  const cRough = makeCanvas();
  const rCtx = cRough.getContext('2d');
  // 3. Bump map (Linear): forged edge relief & tactile micro-facets
  const cBump = makeCanvas();
  const bCtx = cBump.getContext('2d');
  if (!aCtx || !rCtx || !bCtx) return null;

  aCtx.fillStyle = '#eceef4';
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#6c6c6c';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Subtle brushed diagonal sheen streaks
  for (let i = 0; i < 180; i++) {
    const x = (i * 47) % size;
    const y = (i * 83) % size;
    const len = 18 + (i % 5) * 14;
    const bright = i % 2 === 0 ? 250 : 214;
    aCtx.strokeStyle = `rgba(${bright}, ${bright}, ${Math.min(255, bright + 4)}, 0.14)`;
    aCtx.lineWidth = 1.5;
    aCtx.beginPath();
    aCtx.moveTo(x, y);
    aCtx.lineTo(x + len, y + len * 0.25);
    aCtx.stroke();

    const rVal = i % 2 === 0 ? 78 : 138;
    rCtx.strokeStyle = `rgba(${rVal}, ${rVal}, ${rVal}, 0.2)`;
    rCtx.beginPath();
    rCtx.moveTo(x, y);
    rCtx.lineTo(x + len, y + len * 0.25);
    rCtx.stroke();
  }

  // Deterministic hammered micro-relief specks for forged metal / carved relic feel
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 420; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const rad = 2 + rand() * 7;
    const g = aCtx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    const v = 222 + Math.round((rand() - 0.5) * 34);
    g.addColorStop(0, `rgba(${v},${v},${v},0.16)`);
    g.addColorStop(1, 'rgba(235,238,244,0)');
    aCtx.fillStyle = g;
    aCtx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);

    const bv = 128 + Math.round((rand() - 0.5) * 68);
    bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.32)`;
    bCtx.beginPath();
    bCtx.arc(cx, cy, rad * 0.72, 0, Math.PI * 2);
    bCtx.fill();

    const rv = 92 + Math.round((rand() - 0.5) * 86);
    rCtx.fillStyle = `rgba(${rv},${rv},${rv},0.28)`;
    rCtx.beginPath();
    rCtx.arc(cx, cy, rad * 0.7, 0, Math.PI * 2);
    rCtx.fill();
  }

  // Etched border seam frame (gives every box/bevel face a crisp hand-crafted metallic rim)
  aCtx.strokeStyle = 'rgba(255,255,255,0.42)';
  aCtx.lineWidth = 10;
  aCtx.strokeRect(8, 8, size - 16, size - 16);
  aCtx.strokeStyle = 'rgba(30,36,52,0.22)';
  aCtx.lineWidth = 4;
  aCtx.strokeRect(18, 18, size - 36, size - 36);

  bCtx.strokeStyle = 'rgba(218,218,218,0.68)';
  bCtx.lineWidth = 10;
  bCtx.strokeRect(8, 8, size - 16, size - 16);
  bCtx.strokeStyle = 'rgba(70,70,70,0.45)';
  bCtx.lineWidth = 4;
  bCtx.strokeRect(18, 18, size - 36, size - 36);

  const albedoMap = new THREE.CanvasTexture(cAlbedo);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.RepeatWrapping;
  albedoMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(cRough);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;

  return { albedoMap, roughnessMap, bumpMap };
}

function createLootStandardMaterial(tex: LootPbrTextureSet | null): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: tex ? 0.62 : 0.32,
    metalness: 0.28,
    envMapIntensity: 0.72,
    map: tex?.albedoMap || null,
    roughnessMap: tex?.roughnessMap || null,
    bumpMap: tex?.bumpMap || null,
    bumpScale: tex ? 0.055 : 0,
  });
  mat.customProgramCacheKey = () => 'arcane-loot-pbr-emissive-v2';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aEmissive;\nvarying float vLootEmissive;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvLootEmissive = aEmissive;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLootEmissive;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n  totalEmissiveRadiance += vColor.rgb * vLootEmissive * 0.46;\n#endif'
      );
  };
  return mat;
}

interface LootSubPiece {
  geometry: THREE.BufferGeometry;
  color: THREE.Color;
  emissiveWeight: number;
}

function mergeLootPieces(pieces: LootSubPiece[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const normalized: Array<{
    pos: Float32Array;
    norm: Float32Array;
    uv: Float32Array;
    count: number;
    color: THREE.Color;
    emissiveWeight: number;
  }> = [];

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry;
    if (!g.attributes.normal) g.computeVertexNormals();
    const posAttr = g.attributes.position as THREE.BufferAttribute;
    const normAttr = g.attributes.normal as THREE.BufferAttribute;
    const uvAttr = g.attributes.uv as THREE.BufferAttribute | undefined;
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);

    for (let v = 0; v < count; v++) {
      const px = posAttr.getX(v);
      const py = posAttr.getY(v);
      const pz = posAttr.getZ(v);
      const nx = normAttr.getX(v);
      const ny = normAttr.getY(v);
      const nz = normAttr.getZ(v);
      pos[v * 3] = px;
      pos[v * 3 + 1] = py;
      pos[v * 3 + 2] = pz;
      norm[v * 3] = nx;
      norm[v * 3 + 1] = ny;
      norm[v * 3 + 2] = nz;
      if (uvAttr) {
        uv[v * 2] = uvAttr.getX(v);
        uv[v * 2 + 1] = uvAttr.getY(v);
      } else {
        // Fallback box projection UVs
        const ax = Math.abs(nx);
        const ay = Math.abs(ny);
        const az = Math.abs(nz);
        if (ay >= ax && ay >= az) {
          uv[v * 2] = px * 0.5 + 0.5;
          uv[v * 2 + 1] = pz * 0.5 + 0.5;
        } else if (ax >= az) {
          uv[v * 2] = pz * 0.5 + 0.5;
          uv[v * 2 + 1] = py * 0.5;
        } else {
          uv[v * 2] = px * 0.5 + 0.5;
          uv[v * 2 + 1] = py * 0.5;
        }
      }
    }

    normalized.push({ pos, norm, uv, count, color: p.color, emissiveWeight: p.emissiveWeight });
    totalVerts += count;
    if (g !== p.geometry) g.dispose();
    p.geometry.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = new Float32Array(totalVerts * 3);
  const outEm = new Float32Array(totalVerts);

  let cursor = 0;
  for (let i = 0; i < normalized.length; i++) {
    const it = normalized[i];
    outPos.set(it.pos, cursor * 3);
    outNorm.set(it.norm, cursor * 3);
    outUv.set(it.uv, cursor * 2);
    for (let v = 0; v < it.count; v++) {
      const cIdx = (cursor + v) * 3;
      outCol[cIdx] = it.color.r;
      outCol[cIdx + 1] = it.color.g;
      outCol[cIdx + 2] = it.color.b;
      outEm[cursor + v] = it.emissiveWeight;
    }
    cursor += it.count;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  geo.setAttribute('aEmissive', new THREE.BufferAttribute(outEm, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildLootArchetypeGeometry(archetype: LootArchetype): THREE.BufferGeometry {
  const brass = new THREE.Color(0xb88b3a);
  const brassBright = new THREE.Color(0xeab308);
  const goldDeep = new THREE.Color(0xb45309);
  const obsidian = new THREE.Color(0x1b202c);
  const steel = new THREE.Color(0x475569);
  const ivory = new THREE.Color(0xe6dfd0);
  const cork = new THREE.Color(0x8c5a32);
  const leather = new THREE.Color(0x3f2a1d);

  const pieces: LootSubPiece[] = [];
  const add = (
    geometry: THREE.BufferGeometry,
    color: THREE.Color,
    emissiveWeight = 0
  ) => {
    pieces.push({ geometry, color, emissiveWeight });
  };

  switch (archetype) {
    case 'gold': {
      // Stacked minted sun-gold coins with upright hero display coin + gleaming rim
      const coinA = new THREE.CylinderGeometry(0.62, 0.62, 0.16, 12);
      coinA.translate(-0.22, 0.12, -0.14);
      add(coinA, goldDeep, 0.12);

      const coinB = new THREE.CylinderGeometry(0.62, 0.62, 0.16, 12);
      coinB.translate(0.18, 0.28, 0.12);
      add(coinB, brassBright, 0.2);

      const heroCoin = new THREE.CylinderGeometry(0.72, 0.72, 0.18, 12);
      heroCoin.rotateX(Math.PI * 0.5);
      heroCoin.translate(0, 1.05, 0);
      add(heroCoin, brassBright, 0.26);

      const emblem = new THREE.OctahedronGeometry(0.28, 0);
      emblem.scale(0.85, 1.15, 0.7);
      emblem.translate(0, 1.05, 0.08);
      add(emblem, new THREE.Color(0xfacc15), 0.65);
      const emblemBack = new THREE.OctahedronGeometry(0.28, 0);
      emblemBack.scale(0.85, 1.15, 0.7);
      emblemBack.translate(0, 1.05, -0.08);
      add(emblemBack, new THREE.Color(0xfacc15), 0.65);
      break;
    }

    case 'gem': {
      // Tall stepped astral diamond crystal held in an antique brass prong cradle
      const base = new THREE.CylinderGeometry(0.56, 0.66, 0.22, 6);
      base.translate(0, 0.16, 0);
      add(base, brass, 0.08);

      const crown = new THREE.OctahedronGeometry(0.76, 0);
      crown.scale(0.86, 1.55, 0.86);
      crown.translate(0, 1.32, 0);
      add(crown, new THREE.Color(0x0284c7), 0.62);

      const innerCore = new THREE.OctahedronGeometry(0.42, 0);
      innerCore.scale(0.8, 1.25, 0.8);
      innerCore.translate(0, 1.36, 0);
      add(innerCore, new THREE.Color(0x7dd3fc), 0.9);

      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const prong = new THREE.BoxGeometry(0.11, 0.82, 0.11);
        prong.rotateZ(0.22);
        prong.rotateY(ang);
        prong.translate(Math.cos(ang) * 0.44, 0.66, Math.sin(ang) * 0.44);
        add(prong, brassBright, 0.14);
      }
      break;
    }

    case 'xp': {
      // Radiant golden sun-star relic with tilted glowing orbital ring
      const plinth = new THREE.CylinderGeometry(0.32, 0.56, 0.24, 6);
      plinth.translate(0, 0.16, 0);
      add(plinth, obsidian, 0.04);

      const coreA = new THREE.OctahedronGeometry(0.72, 0);
      coreA.scale(0.92, 1.22, 0.92);
      coreA.translate(0, 1.28, 0);
      add(coreA, new THREE.Color(0xeab308), 0.68);

      const coreB = new THREE.OctahedronGeometry(0.68, 0);
      coreB.rotateY(Math.PI * 0.25);
      coreB.scale(0.92, 0.92, 0.92);
      coreB.translate(0, 1.28, 0);
      add(coreB, new THREE.Color(0xf59e0b), 0.55);

      const halo = new THREE.TorusGeometry(0.92, 0.085, 6, 16);
      halo.rotateX(Math.PI * 0.32);
      halo.translate(0, 1.28, 0);
      add(halo, new THREE.Color(0xfde047), 0.78);
      break;
    }

    case 'medkit': {
      // Apothecary satchel box with antique brass clasps, leather handle & glowing crimson cross
      const body = new THREE.BoxGeometry(1.42, 1.06, 0.82);
      body.translate(0, 0.72, 0);
      add(body, ivory, 0.04);

      const strapL = new THREE.BoxGeometry(0.16, 1.12, 0.88);
      strapL.translate(-0.46, 0.72, 0);
      add(strapL, brass, 0.1);

      const strapR = new THREE.BoxGeometry(0.16, 1.12, 0.88);
      strapR.translate(0.46, 0.72, 0);
      add(strapR, brass, 0.1);

      const handleTop = new THREE.BoxGeometry(0.56, 0.14, 0.16);
      handleTop.translate(0, 1.48, 0);
      add(handleTop, leather, 0);
      const handleL = new THREE.BoxGeometry(0.12, 0.26, 0.16);
      handleL.translate(-0.22, 1.34, 0);
      add(handleL, brass, 0.08);
      const handleR = new THREE.BoxGeometry(0.12, 0.26, 0.16);
      handleR.translate(0.22, 1.34, 0);
      add(handleR, brass, 0.08);

      const crossColor = new THREE.Color(0xdc2626);
      const crossFV = new THREE.BoxGeometry(0.22, 0.64, 0.9);
      crossFV.translate(0, 0.72, 0);
      add(crossFV, crossColor, 0.65);
      const crossFH = new THREE.BoxGeometry(0.64, 0.22, 0.9);
      crossFH.translate(0, 0.72, 0);
      add(crossFH, crossColor, 0.65);
      break;
    }

    case 'mana': {
      // Rounded glass arcane mana flask with brass collar, cork stopper & rich sapphire elixir
      const liquid = new THREE.DodecahedronGeometry(0.66, 0);
      liquid.scale(1.0, 0.96, 1.0);
      liquid.translate(0, 0.74, 0);
      add(liquid, new THREE.Color(0x1d4ed8), 0.62);

      const glowBelt = new THREE.CylinderGeometry(0.7, 0.7, 0.18, 10);
      glowBelt.translate(0, 0.74, 0);
      add(glowBelt, new THREE.Color(0x38bdf8), 0.78);

      const collarBase = new THREE.CylinderGeometry(0.32, 0.42, 0.24, 8);
      collarBase.translate(0, 1.32, 0);
      add(collarBase, brass, 0.14);

      const neck = new THREE.CylinderGeometry(0.24, 0.26, 0.44, 8);
      neck.translate(0, 1.62, 0);
      add(neck, new THREE.Color(0x60a5fa), 0.28);

      const lip = new THREE.CylinderGeometry(0.32, 0.28, 0.12, 8);
      lip.translate(0, 1.84, 0);
      add(lip, brassBright, 0.16);

      const stopper = new THREE.CylinderGeometry(0.18, 0.2, 0.26, 7);
      stopper.translate(0, 1.98, 0);
      add(stopper, cork, 0);
      break;
    }

    case 'shield': {
      // Heraldic kite-shield crest with antique brass rim & glowing cyan aegis diamond
      const plate = new THREE.BoxGeometry(1.14, 1.24, 0.24);
      plate.translate(0, 1.08, 0);
      add(plate, steel, 0.08);

      const tip = new THREE.ConeGeometry(0.81, 0.78, 4);
      tip.rotateY(Math.PI * 0.25);
      tip.rotateZ(Math.PI);
      tip.scale(1.0, 1.0, 0.24);
      tip.translate(0, 0.34, 0);
      add(tip, steel, 0.08);

      const rimTop = new THREE.BoxGeometry(1.26, 0.18, 0.3);
      rimTop.translate(0, 1.66, 0);
      add(rimTop, brassBright, 0.18);

      const rimL = new THREE.BoxGeometry(0.15, 1.22, 0.3);
      rimL.translate(-0.56, 1.04, 0);
      add(rimL, brass, 0.15);
      const rimR = new THREE.BoxGeometry(0.15, 1.22, 0.3);
      rimR.translate(0.56, 1.04, 0);
      add(rimR, brass, 0.15);

      const aegisCore = new THREE.OctahedronGeometry(0.46, 0);
      aegisCore.scale(0.88, 1.15, 0.56);
      aegisCore.translate(0, 1.06, 0.06);
      add(aegisCore, new THREE.Color(0x06b6d4), 0.76);
      const aegisBack = new THREE.OctahedronGeometry(0.46, 0);
      aegisBack.scale(0.88, 1.15, 0.56);
      aegisBack.translate(0, 1.06, -0.06);
      add(aegisBack, new THREE.Color(0x06b6d4), 0.76);
      break;
    }

    case 'haste': {
      // Twin-winged amber speed elixir vial
      const body = new THREE.CylinderGeometry(0.46, 0.32, 1.22, 8);
      body.translate(0, 0.78, 0);
      add(body, new THREE.Color(0xd97706), 0.62);

      const neck = new THREE.CylinderGeometry(0.24, 0.36, 0.34, 8);
      neck.translate(0, 1.54, 0);
      add(neck, brassBright, 0.18);

      const cap = new THREE.ConeGeometry(0.26, 0.34, 6);
      cap.translate(0, 1.86, 0);
      add(cap, new THREE.Color(0xfacc15), 0.58);

      const wingL = new THREE.BoxGeometry(0.76, 0.28, 0.12);
      wingL.rotateZ(0.48);
      wingL.translate(-0.62, 1.08, 0);
      add(wingL, brassBright, 0.35);

      const wingR = new THREE.BoxGeometry(0.76, 0.28, 0.12);
      wingR.rotateZ(-0.48);
      wingR.translate(0.62, 1.08, 0);
      add(wingR, brassBright, 0.35);
      break;
    }

    case 'bomb': {
      // Heavy faceted obsidian arcane bomb with brass band & lit glowing magenta rune spark
      const sphere = new THREE.DodecahedronGeometry(0.74, 0);
      sphere.translate(0, 0.78, 0);
      add(sphere, obsidian, 0.04);

      const runeBand = new THREE.TorusGeometry(0.72, 0.09, 6, 12);
      runeBand.rotateX(Math.PI * 0.5);
      runeBand.translate(0, 0.78, 0);
      add(runeBand, new THREE.Color(0xc026d3), 0.78);

      const collar = new THREE.CylinderGeometry(0.32, 0.38, 0.28, 8);
      collar.translate(0, 1.48, 0);
      add(collar, brass, 0.18);

      const fuse = new THREE.CylinderGeometry(0.08, 0.09, 0.36, 6);
      fuse.rotateZ(-0.34);
      fuse.translate(0.08, 1.72, 0);
      add(fuse, leather, 0);

      const spark = new THREE.OctahedronGeometry(0.24, 0);
      spark.translate(0.2, 1.92, 0);
      add(spark, new THREE.Color(0xf0abfc), 1.1);
      break;
    }
  }

  return mergeLootPieces(pieces);
}

/**
 * Builds the composite geometry for 1-draw-call LootRarityBeacons:
 * flat ground rune ring quad + crossed soft vertical light shaft quads.
 * Vertex `aPartKind` encodes 0 = ground ring, 1 = vertical shaft.
 */
function buildLootBeaconGeometry(): THREE.BufferGeometry {
  const parts: Array<{ pos: Float32Array; uv: Float32Array; kind: number }> = [];

  const pushPlane = (w: number, h: number, rotX: number, rotY: number, ty: number, kind: number) => {
    const g = new THREE.PlaneGeometry(w, h);
    if (rotX !== 0) g.rotateX(rotX);
    if (rotY !== 0) g.rotateY(rotY);
    if (ty !== 0) g.translate(0, ty, 0);
    const nonIdx = g.index ? g.toNonIndexed() : g;
    const pAttr = nonIdx.attributes.position as THREE.BufferAttribute;
    const uAttr = nonIdx.attributes.uv as THREE.BufferAttribute;
    const pos = new Float32Array(pAttr.array);
    const uv = new Float32Array(uAttr.array);
    parts.push({ pos, uv, kind });
    if (nonIdx !== g) nonIdx.dispose();
    g.dispose();
  };

  // Ground rune ring disc
  pushPlane(2.6, 2.6, -Math.PI * 0.5, 0, 0.09, 0);
  // Two crossed vertical light shafts (always visible cleanly from 3/4 orbit angle)
  pushPlane(1.15, 1.0, 0, 0, 0.5, 1);
  pushPlane(1.15, 1.0, 0, Math.PI * 0.5, 0.5, 1);

  let total = 0;
  for (const p of parts) total += p.pos.length / 3;
  const outPos = new Float32Array(total * 3);
  const outUv = new Float32Array(total * 2);
  const outKind = new Float32Array(total);
  let cursor = 0;
  for (const p of parts) {
    const vc = p.pos.length / 3;
    outPos.set(p.pos, cursor * 3);
    outUv.set(p.uv, cursor * 2);
    outKind.fill(p.kind, cursor, cursor + vc);
    cursor += vc;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  geo.setAttribute('aPartKind', new THREE.BufferAttribute(outKind, 1));
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// THREE.JS UNIFIED 3D WORLD RENDERER
// ---------------------------------------------------------------------------

export class ThreeWorldRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private ready = false;
  private isSoftwareGl = false;
  private gpuRendererString = 'uninitialized';
  private glbLoadedCount = 0;
  private currentQuality = 'high';
  private arenaW = ISLAND_WORLD_DEFAULT;
  private arenaH = ISLAND_WORLD_DEFAULT;

  // World hierarchy
  private worldGroup: THREE.Group | null = null;
  private moonlitGround: MoonlitGroundSystem | null = null;
  private islandCliffMesh: THREE.Mesh | null = null;
  private borderWardMesh: THREE.LineLoop | null = null;
  private sanctuaryDaisMesh: THREE.Mesh | null = null;
  private cloudsMesh: THREE.InstancedMesh | null = null;
  private cloudBaseOffsets: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; speed: number; phase: number }> = [];
  private pathsMesh: THREE.Mesh | null = null;
  private lastPathsCount = -1;
  private lastGroundBuildToken = '';
  private isMobile = false;
  private supportsMultiDraw = false;
  private lastViewW = -1;
  private lastViewH = -1;
  private lastFocalOffsetY = 0;
  private lastInitOptions: { width?: number; height?: number; quality?: string; onContextLost?: (reason: string) => void } | null = null;

  // Storm wall (safe zone & 520u vision ring live inside moonlitGround shader = 0 extra DCs)
  private stormWallMesh: THREE.Mesh | null = null;
  private stormWallMat: THREE.ShaderMaterial | null = null;

  // Unified Sculta .glb prop pools: ONE BatchedMesh (1 DC!) when WEBGL_multi_draw is supported, else 8 InstancedMeshes
  private propBatchMesh: THREE.BatchedMesh | null = null;
  private propBatchMat: THREE.MeshStandardMaterial | null = null;
  private propBatchGeoIds: Partial<Record<ScultaPropKey, number>> = {};
  private propBatchSlots: number[] = [];
  private propBatchActiveCount = 0;
  private propBatchPrevCount = 0;
  private propEntries: Map<ScultaPropKey, PropModelEntry> = new Map();
  private propModelsGroup: THREE.Group | null = null;

  // Unified Instanced Champion Billboard Pool (strictly 1 draw call across ALL 50 fighters!)
  private fighterPool: UnifiedFighterPool | null = null;
  private fightersGroup: THREE.Group | null = null;
  private fighterAuraMesh: THREE.InstancedMesh | null = null;
  private fighterCrownMesh: THREE.InstancedMesh | null = null;
  private fighterBarMesh: THREE.InstancedMesh | null = null;
  private fighterBarMat: THREE.ShaderMaterial | null = null;
  private fighterBarDataAttr: THREE.InstancedBufferAttribute | null = null;

  private championTextures: Record<string, THREE.Texture> = {};
  private championGrids: Record<string, { cols: number; rows: number }> = {
    BERSERKER: { cols: 5, rows: 4 },
    TIDECALLER: { cols: 5, rows: 6 },
    SHADOW: { cols: 5, rows: 4 },
  };
  private championSources: Record<string, HTMLImageElement | HTMLCanvasElement | null> = {};
  private fallbackFighterTex: THREE.Texture | null = null;
  private shadowTex: THREE.CanvasTexture | null = null;
  private auraTex: THREE.CanvasTexture | null = null;
  private glowTex: THREE.CanvasTexture | null = null;

  private lootBatchMesh: THREE.BatchedMesh | null = null;
  private lootBatchMat: THREE.MeshStandardMaterial | null = null;
  private lootBatchGeoIds: Partial<Record<LootArchetype, number>> = {};
  private lootBatchSlots: number[] = [];
  private lootBatchPrevCount = 0;
  private lootFallbackMeshes: Map<LootArchetype, THREE.InstancedMesh> = new Map();
  private lootPbrTex: LootPbrTextureSet | null = null;
  private lootBeaconMesh: THREE.InstancedMesh | null = null;
  private lootBeaconMat: THREE.ShaderMaterial | null = null;
  private lootBeaconDataAttr: THREE.InstancedBufferAttribute | null = null;
  private projectileMesh: THREE.InstancedMesh | null = null;
  private particleMesh: THREE.InstancedMesh | null = null;
  private contactShadowMesh: THREE.InstancedMesh | null = null;
  private contactShadowStretchAttr: THREE.InstancedBufferAttribute | null = null;
  private shadowCatcherMesh: THREE.Mesh | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  private dynamicDprMult = 1.0;
  private smoothCamLookX = 10000;
  private smoothCamLookY = 10000;
  private contactShadowCount = 0;

  // Dirty-cell static prop & baked contact-shadow matrix cache (skips ~95% static matrix builds)
  private staticPropCacheKey = '';
  private staticPropEndSlot = 0;
  private staticPropsCachedCount = 0;
  private staticShadowEndSlot = 0;
  private staticShadowMatCache = new Float32Array(POOL_CAPS.contactShadows * 16);
  private staticShadowStretchCache = new Float32Array(POOL_CAPS.contactShadows * 2);

  // Single global dynamic light pool: strictly MAX_DYNAMIC_LIGHTS (3) PointLights total (zero shadows, zero add/remove)
  private pooledPointLights: THREE.PointLight[] = [];
  private pooledPointLightIntensities = new Float32Array(MAX_DYNAMIC_LIGHTS);
  private dynamicLightCandidates: DynamicLightCandidate[] = [];
  private dynamicLightBestIndices = new Int32Array(MAX_DYNAMIC_LIGHTS);
  private dynamicLightBestScores = new Float32Array(MAX_DYNAMIC_LIGHTS);
  private lastLightFrameTime = 0;

  // Telemetry & lifecycle
  private onContextLostCb: ((reason: string) => void) | null = null;
  private handleLostBound: ((e: Event) => void) | null = null;
  private handleRestoredBound: (() => void) | null = null;
  private telemetry: ThreePoolTelemetry = {
    fightersActive: 0,
    fightersMax: POOL_CAPS.fighters,
    propsActive: 0,
    destructiblesActive: 0,
    jumpPadsActive: 0,
    lootActive: 0,
    projectilesActive: 0,
    particlesActive: 0,
    glbModelsLoaded: 0,
    glbModelsTotal: GLB_PROP_KEYS.length,
    isSoftwareGl: false,
    drawCalls: 0,
    grassActive: 0,
    crystalsActive: 0,
    mushroomsActive: 0,
    rubbleActive: 0,
    curbsActive: 0,
    dressingRebuilds: 0,
  };
  private glbLoadStarted = false;

  public isReady(): boolean {
    return this.ready && Boolean(this.renderer && this.scene && this.camera);
  }

  public getGpuRendererString(): string {
    return this.gpuRendererString;
  }

  public getIsSoftwareGl(): boolean {
    return this.isSoftwareGl;
  }

  public getDrawCalls(): number {
    return this.telemetry.drawCalls;
  }

  public getPoolTelemetry(): ThreePoolTelemetry {
    return { ...this.telemetry };
  }

  public getGlbLoadedCount(): number {
    return this.glbLoadedCount;
  }

  public getMountedDynamicLightCount(): number {
    return this.pooledPointLights.length;
  }

  public getDrawCallStats(): DrawCallStatsSnapshot {
    const contributors: DrawCallContributor[] = [];
    if (!this.scene || !this.camera || !this.renderer) {
      return { drawCalls: this.telemetry.drawCalls, triangles: 0, visibleContributors: 0, contributors };
    }

    this.camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);

    this.scene.traverseVisible((obj) => {
      const asBatch = obj as THREE.BatchedMesh;
      const asInst = obj as THREE.InstancedMesh;
      const asMesh = obj as THREE.Mesh & THREE.LineLoop;
      if (!asMesh.geometry) return;

      if (asBatch.isBatchedMesh) {
        let visCount = 0;
        const n = asBatch.instanceCount;
        for (let i = 0; i < n; i++) {
          if (asBatch.getVisibleAt(i)) visCount++;
        }
        if (visCount <= 0) return;
        contributors.push({
          name: obj.name || 'BatchedMesh',
          type: 'BatchedMesh',
          instances: visCount,
          estimatedDrawCalls: 1,
        });
        return;
      }

      if (asInst.isInstancedMesh) {
        if (asInst.count <= 0) return;
        if (asInst.frustumCulled) {
          if (!asInst.boundingBox && asInst.geometry.boundingBox) {
            _box3.copy(asInst.geometry.boundingBox).applyMatrix4(asInst.matrixWorld);
          } else if (asInst.boundingBox) {
            _box3.copy(asInst.boundingBox).applyMatrix4(asInst.matrixWorld);
          } else {
            asInst.computeBoundingBox();
            if (asInst.boundingBox) _box3.copy(asInst.boundingBox).applyMatrix4(asInst.matrixWorld);
          }
          if (!_frustum.intersectsBox(_box3)) return;
        }
        contributors.push({
          name: obj.name || 'InstancedMesh',
          type: 'InstancedMesh',
          instances: asInst.count,
          estimatedDrawCalls: 1,
        });
        return;
      }

      if (asMesh.isMesh || (obj as THREE.LineLoop).isLineLoop) {
        if (asMesh.frustumCulled && !_frustum.intersectsObject(asMesh)) return;
        contributors.push({
          name: obj.name || (asMesh.isMesh ? 'Mesh' : 'LineLoop'),
          type: asMesh.isMesh ? 'Mesh' : 'LineLoop',
          instances: 1,
          estimatedDrawCalls: 1,
        });
      }
    });

    contributors.sort((a, b) => b.instances - a.instances || a.name.localeCompare(b.name));
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      visibleContributors: contributors.length,
      contributors,
    };
  }

  public logDrawCallStats(): DrawCallStatsSnapshot {
    const stats = this.getDrawCallStats();
    if (typeof console !== 'undefined' && typeof console.table === 'function') {
      console.log(
        `[Arcane3D] Total DC: ${stats.drawCalls} | Triangles: ${stats.triangles} | Visible contributors: ${stats.visibleContributors}`
      );
      console.table(stats.contributors);
    }
    return stats;
  }

  public init(
    canvas: HTMLCanvasElement,
    options?: {
      width?: number;
      height?: number;
      quality?: string;
      onContextLost?: (reason: string) => void;
    }
  ): ThreeInitResult {
    if (this.ready && this.canvas === canvas) {
      if (options?.width && options?.height) {
        this.resize(options.width, options.height, options.quality);
      }
      return { ok: true };
    }
    if (typeof window === 'undefined' || !canvas) {
      return { ok: false, reason: 'no-dom' };
    }

    this.onContextLostCb = options?.onContextLost || null;
    this.lastInitOptions = options ? { ...options } : null;
    this.canvas = canvas;
    this.currentQuality = String(options?.quality || 'high').toLowerCase();
    this.isMobile = isMobileDevice();

    let glProbe: WebGLRenderingContext | null = null;
    try {
      glProbe =
        (canvas.getContext('webgl2', { antialias: !this.isMobile, powerPreference: 'high-performance' }) as WebGLRenderingContext | null) ||
        (canvas.getContext('webgl', { antialias: !this.isMobile, powerPreference: 'high-performance' }) as WebGLRenderingContext | null);
    } catch {
      glProbe = null;
    }
    if (!glProbe) {
      return { ok: false, reason: 'webgl-unavailable' };
    }
    try {
      const ext = glProbe.getExtension('WEBGL_debug_renderer_info');
      this.gpuRendererString = ext
        ? String(glProbe.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'WebGL')
        : String(glProbe.getParameter(glProbe.RENDERER) || 'WebGL');
    } catch {
      this.gpuRendererString = 'WebGL';
    }
    this.isSoftwareGl = isSoftwareWebGLRenderer(this.gpuRendererString);
    this.telemetry.isSoftwareGl = this.isSoftwareGl;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        context: glProbe,
        antialias: !this.isMobile && !this.isSoftwareGl,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : 'webgl-init-failed' };
    }

    const w = Math.max(1, options?.width || window.innerWidth || 1280);
    const h = Math.max(1, options?.height || window.innerHeight || 720);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.94;
    renderer.setPixelRatio(getThreeTargetDpr(this.currentQuality, window.devicePixelRatio || 1, this.isSoftwareGl));
    renderer.setSize(w, h, false);
    // Crisp sunlit directional shadows on real GPUs (1 tight frustum following player, 0 shadows on software GL)
    renderer.shadowMap.enabled = !this.isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.supportsMultiDraw = Boolean(renderer.extensions.has('WEBGL_multi_draw'));
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xc2dbee);
    scene.fog = new THREE.Fog(0xc2dbee, 98, 260);
    this.scene = scene;

    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      this.envRT = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = this.envRT.texture;
      roomEnv.dispose();
      pmrem.dispose();
    } catch {
      // Optional IBL
    }

    // World 1+3 Sunlit Highland Lighting: calibrated warm sun + crisp olive/sky contrast
    const hemi = new THREE.HemisphereLight(0xd8ecff, 0x545d3b, 0.68);
    scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xffedc2, 1.56);
    sunLight.position.set(538, 62, 526);
    if (!this.isSoftwareGl) {
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 10;
      sunLight.shadow.camera.far = 160;
      sunLight.shadow.camera.left = -40;
      sunLight.shadow.camera.right = 40;
      sunLight.shadow.camera.top = 40;
      sunLight.shadow.camera.bottom = -40;
      sunLight.shadow.bias = -0.0005;
      sunLight.shadow.normalBias = 0.025;
    }
    scene.add(sunLight);
    scene.add(sunLight.target);
    this.sunLight = sunLight;

    const fillLight = new THREE.DirectionalLight(0x88b2dc, 0.30);
    fillLight.position.set(-140, 80, -135);
    scene.add(fillLight);

    // Single Global Dynamic Light Pool: strictly MAX_DYNAMIC_LIGHTS (3) PointLights total (shared by braziers + bursts)
    this.pooledPointLights = [];
    this.pooledPointLightIntensities.fill(0);
    this.lastLightFrameTime = 0;
    for (let li = 0; li < MAX_DYNAMIC_LIGHTS; li++) {
      const pt = new THREE.PointLight(0xffa940, 0, 30, 1.65);
      pt.castShadow = false;
      pt.position.set(0, 4.2, 0);
      scene.add(pt);
      this.pooledPointLights.push(pt);
    }

    const cxW = this.arenaW * 0.5;
    const cyW = this.arenaH * 0.5;
    const brazierWorldOffset = 18.5 / WORLD_TO_3D_SCALE;
    const brazierCoords: Array<[number, number]> = [
      [cxW + brazierWorldOffset, cyW + brazierWorldOffset],
      [cxW - brazierWorldOffset, cyW + brazierWorldOffset],
      [cxW + brazierWorldOffset, cyW - brazierWorldOffset],
      [cxW - brazierWorldOffset, cyW - brazierWorldOffset],
    ];
    this.dynamicLightCandidates = brazierCoords.map(([bx, by]) => ({
      x: bx,
      y: by,
      wx: bx * WORLD_TO_3D_SCALE,
      wy: 4.15,
      wz: by * WORLD_TO_3D_SCALE,
      priority: 1.0,
      colorHex: 0xffa940,
      intensity: 2.95,
      distance: 30,
      decay: 1.65,
      active: false,
    }));

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, w / h, 0.8, 1200);
    this.camera = camera;

    this.shadowTex = createRadialTexture([
      [0.0, 'rgba(4, 8, 18, 0.74)'],
      [0.55, 'rgba(4, 8, 18, 0.38)'],
      [1.0, 'rgba(4, 8, 18, 0.0)'],
    ]);
    this.auraTex = createRingTexture('rgba(56, 189, 248, 0.92)', 'rgba(125, 211, 252, 0.45)');
    this.glowTex = createRadialTexture([
      [0.0, 'rgba(255, 255, 255, 1.0)'],
      [0.45, 'rgba(186, 230, 253, 0.72)'],
      [1.0, 'rgba(56, 189, 248, 0.0)'],
    ]);
    this.fallbackFighterTex = createRadialTexture([
      [0.0, 'rgba(248, 250, 252, 1.0)'],
      [0.65, 'rgba(56, 189, 248, 0.88)'],
      [1.0, 'rgba(56, 189, 248, 0.0)'],
    ]) as THREE.Texture;

    const worldGroup = new THREE.Group();
    scene.add(worldGroup);
    this.worldGroup = worldGroup;

    this.buildFloatingIslandGeometry(worldGroup, this.arenaW, this.arenaH);
    this.buildParallaxSkyClouds(worldGroup, this.arenaW, this.arenaH);
    this.buildStormAndRings(worldGroup);

    const propModelsGroup = new THREE.Group();
    worldGroup.add(propModelsGroup);
    this.propModelsGroup = propModelsGroup;
    this.initPropPools(propModelsGroup);

    this.initDynamicPools(worldGroup);

    const fightersGroup = new THREE.Group();
    worldGroup.add(fightersGroup);
    this.fightersGroup = fightersGroup;
    this.initFighterPools(fightersGroup);

    this.handleLostBound = (e: Event) => {
      if (e && typeof (e as Event & { preventDefault?: () => void }).preventDefault === 'function') {
        e.preventDefault();
      }
      this.ready = false;
      if (this.onContextLostCb) this.onContextLostCb('webglcontextlost');
    };
    this.handleRestoredBound = () => {
      const savedCanvas = this.canvas;
      const savedOpts = this.lastInitOptions;
      if (!savedCanvas) return;
      try {
        this.dispose();
        const res = this.init(savedCanvas, savedOpts || undefined);
        if (!res.ok && savedOpts?.onContextLost) {
          savedOpts.onContextLost(res.reason || 'webglcontextrestore-failed');
        }
      } catch {
        this.ready = false;
        if (savedOpts?.onContextLost) savedOpts.onContextLost('webglcontextrestore-failed');
      }
    };
    canvas.addEventListener('webglcontextlost', this.handleLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.handleRestoredBound, false);

    this.ready = true;
    this.loadScultaGlbModels();

    return { ok: true };
  }

  public setDynamicDprScale(scale: number): void {
    const next = Math.max(0.65, Math.min(1.0, Number.isFinite(scale) ? scale : 1.0));
    if (Math.abs(next - this.dynamicDprMult) < 0.04) return;
    this.dynamicDprMult = next;
    if (!this.renderer) return;
    const base = getThreeTargetDpr(this.currentQuality, window.devicePixelRatio || 1, this.isSoftwareGl);
    const clamped = this.isSoftwareGl ? 1 : Math.max(1.0, Math.min(1.5, base * this.dynamicDprMult));
    this.renderer.setPixelRatio(clamped);
  }

  public resize(width: number, height: number, quality?: string): void {
    if (!this.renderer || !this.camera) return;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (quality) this.currentQuality = String(quality).toLowerCase();
    this.lastViewW = -1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const base = getThreeTargetDpr(this.currentQuality, window.devicePixelRatio || 1, this.isSoftwareGl);
    const clamped = this.isSoftwareGl ? 1 : Math.max(1.0, Math.min(1.5, base * this.dynamicDprMult));
    this.renderer.setPixelRatio(clamped);
    this.renderer.setSize(w, h, false);
  }

  public syncAssets(assets: ThreeFrameAssets): void {
    if (!this.ready || !assets) return;

    if (assets.championGrids) {
      for (const k of CHAMPION_KEYS) {
        if (assets.championGrids[k]) this.championGrids[k] = assets.championGrids[k];
      }
    }
    if (assets.championSheets) {
      for (const k of CHAMPION_KEYS) {
        const src = extractImageSource(assets.championSheets[k]);
        if (src && src !== this.championSources[k]) {
          this.championSources[k] = src;
          const prev = this.championTextures[k];
          if (prev) prev.dispose();
          const tex = new THREE.Texture(src);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.magFilter = THREE.LinearFilter;
          tex.minFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          tex.needsUpdate = true;
          this.championTextures[k] = tex;
          if (this.fighterPool) {
            const heroIdx = CHAMPION_KEYS.indexOf(k);
            if (heroIdx >= 0) {
              this.fighterPool.material.uniforms[`uTex${heroIdx}`].value = tex;
            }
          }
        }
      }
    }

    if (assets.biomeTiles && this.moonlitGround) {
      const token = ['CITADEL', 'GROVE', 'OBSIDIAN', 'TIDAL']
        .map((k) => (extractImageSource(assets.biomeTiles?.[k]) ? '1' : '0'))
        .join('');
      if (token !== this.lastGroundBuildToken) {
        this.lastGroundBuildToken = token;
        this.moonlitGround.syncBiomeTiles(assets.biomeTiles);
      }
    }
  }

  private buildFloatingIslandGeometry(parent: THREE.Group, aw: number, ah: number): void {
    const w = aw * WORLD_TO_3D_SCALE;
    const d = ah * WORLD_TO_3D_SCALE;
    const cx = w * 0.5;
    const cz = d * 0.5;

    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
    this.moonlitGround = new MoonlitGroundSystem(parent, {
      arenaW: aw,
      arenaH: ah,
      quality: this.currentQuality,
      isMobile: this.isMobile,
      isSoftwareGl: this.isSoftwareGl,
      maxAnisotropy: maxAniso,
      supportsMultiDraw: this.supportsMultiDraw,
    });

    // Lightweight shadow-catcher plane receiving crisp directional sun shadows over custom GLSL terrain (1 DC)
    if (!this.isSoftwareGl) {
      const scGeo = new THREE.PlaneGeometry(110, 110);
      scGeo.rotateX(-Math.PI / 2);
      const scMat = new THREE.ShadowMaterial({ color: 0x354656, opacity: 0.34, depthWrite: false });
      const scMesh = new THREE.Mesh(scGeo, scMat);
      scMesh.name = 'SunShadowCatcher';
      scMesh.position.set(cx, 0.018, cz);
      scMesh.receiveShadow = true;
      parent.add(scMesh);
      this.shadowCatcherMesh = scMesh;
    }

    // Full 3D Carved Sunlit Sanctuary Dais at Spawn (ivory limestone + antique bronze + verdigris)
    const daisPieces: PropSubPiece[] = [];
    const darkSlate = new THREE.Color(0x9e937d);
    const bevelStone = new THREE.Color(0xddd3be);
    const brassTrim = new THREE.Color(0xb89658);
    const cyanRune = new THREE.Color(0x5f8d86);
    const violetCrystal = new THREE.Color(0x7fb4b0);
    const amberFlame = new THREE.Color(0xd99b44);

    const addDaisPiece = (
      geo: THREE.BufferGeometry,
      px: number,
      py: number,
      pz: number,
      rotY: number,
      color: THREE.Color,
      emissiveWeight = 0,
      roughness = 0.68,
      metalness = 0.14
    ) => {
      if (rotY !== 0) geo.rotateY(rotY);
      geo.translate(px, py, pz);
      daisPieces.push({
        geometry: geo,
        color,
        emissiveWeight,
        roughness,
        metalness,
        envMapIntensity: metalness > 0.4 ? 1.18 : 0.66,
      });
    };

    // 1. 4 Diagonal Outer Sanctuary Stepped Stone Curb Arcs + Brass Rails + Cyan Rune Inlays (keeps N/S/E/W avenues open!)
    const outerRadius = 13.7;
    for (let q = 0; q < 4; q++) {
      const quadBase = q * (Math.PI * 0.5) + Math.PI * 0.25;
      for (let s = -2; s <= 2; s++) {
        const ang = quadBase + s * 0.22;
        const rx = cx + Math.cos(ang) * outerRadius;
        const rz = cz + Math.sin(ang) * outerRadius;
        const rot = -ang;
        // Lower outer plinth step
        addDaisPiece(new THREE.BoxGeometry(1.45, 0.22, 3.05), rx, 0.11, rz, rot, darkSlate, 0, 0.78, 0.12);
        // Upper beveled coping cap
        addDaisPiece(new THREE.BoxGeometry(0.95, 0.16, 2.85), rx, 0.30, rz, rot, bevelStone, 0, 0.62, 0.16);
        // Antique brass inner rim
        addDaisPiece(
          new THREE.BoxGeometry(0.22, 0.08, 2.82),
          cx + Math.cos(ang) * (outerRadius - 0.58),
          0.25,
          cz + Math.sin(ang) * (outerRadius - 0.58),
          rot,
          brassTrim,
          0,
          0.32,
          0.78
        );
        // Glowing cyan rune channel on curb top
        addDaisPiece(new THREE.BoxGeometry(0.22, 0.05, 2.2), rx, 0.40, rz, rot, cyanRune, 0.88, 0.2, 0.0);
      }
    }

    // 2. 8 Flanking Avenue Threshold Piers framing the 4 N/S/E/W walkways
    const gateCoords: Array<[number, number, number]> = [
      [cx - 5.15, cz - 13.4, 0],
      [cx + 5.15, cz - 13.4, 0],
      [cx - 5.15, cz + 13.4, 0],
      [cx + 5.15, cz + 13.4, 0],
      [cx - 13.4, cz - 5.15, Math.PI * 0.5],
      [cx - 13.4, cz + 5.15, Math.PI * 0.5],
      [cx + 13.4, cz - 5.15, Math.PI * 0.5],
      [cx + 13.4, cz + 5.15, Math.PI * 0.5],
    ];
    for (const [gx, gz, rot] of gateCoords) {
      addDaisPiece(new THREE.CylinderGeometry(0.95, 1.12, 0.36, 8), gx, 0.18, gz, rot, darkSlate, 0, 0.74, 0.15);
      addDaisPiece(new THREE.BoxGeometry(1.18, 0.34, 1.18), gx, 0.52, gz, rot, bevelStone, 0, 0.60, 0.18);
      addDaisPiece(new THREE.BoxGeometry(1.28, 0.09, 1.28), gx, 0.71, gz, rot, brassTrim, 0, 0.28, 0.82);
      addDaisPiece(new THREE.OctahedronGeometry(0.36, 0), gx, 1.12, gz, rot, cyanRune, 1.0, 0.18, 0.0);
    }

    // 3. Inner Diagonal Compass Rim & Brass Corner Brackets (r = 8.4, leaves floor flat at center)
    const innerR = 8.45;
    for (let q = 0; q < 4; q++) {
      const ang = q * (Math.PI * 0.5) + Math.PI * 0.25;
      for (const delta of [-0.19, 0.19]) {
        const a = ang + delta;
        const ix = cx + Math.cos(a) * innerR;
        const iz = cz + Math.sin(a) * innerR;
        addDaisPiece(new THREE.BoxGeometry(0.66, 0.14, 2.75), ix, 0.07, iz, -a, bevelStone, 0, 0.64, 0.18);
        addDaisPiece(new THREE.BoxGeometry(0.18, 0.06, 2.55), ix, 0.16, iz, -a, brassTrim, 0, 0.28, 0.82);
      }
    }

    // 4. 4 Carved Diagonal Sanctuary Runic Pylons + 4 Outer Citadel Rune Braziers (merged = 0 extra DC!)
    const pylonDist = 10.6;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = cx + sx * pylonDist;
        const pz = cz + sz * pylonDist;
        // Stepped octagonal pedestal + 4 radial stone buttress spurs
        addDaisPiece(new THREE.CylinderGeometry(1.18, 1.38, 0.34, 8), px, 0.17, pz, 0, darkSlate, 0, 0.74, 0.16);
        addDaisPiece(new THREE.CylinderGeometry(0.86, 1.05, 0.28, 8), px, 0.48, pz, 0, bevelStone, 0, 0.62, 0.18);
        for (let f = 0; f < 4; f++) {
          const fa = f * (Math.PI * 0.5) + Math.PI * 0.25;
          addDaisPiece(
            new THREE.BoxGeometry(0.28, 0.95, 0.54),
            px + Math.cos(fa) * 0.78,
            0.55,
            pz + Math.sin(fa) * 0.78,
            -fa,
            darkSlate,
            0,
            0.72,
            0.16
          );
        }
        // Tapered fluted shaft + cyan rune frieze + brass collar + towering violet crystal apex
        addDaisPiece(new THREE.CylinderGeometry(0.56, 0.74, 1.75, 6), px, 1.48, pz, 0, bevelStone, 0, 0.62, 0.18);
        addDaisPiece(new THREE.CylinderGeometry(0.72, 0.72, 0.16, 6), px, 1.62, pz, 0, cyanRune, 0.96, 0.2, 0.0);
        addDaisPiece(new THREE.CylinderGeometry(0.82, 0.64, 0.20, 6), px, 2.42, pz, 0, brassTrim, 0, 0.28, 0.84);
        const pylonCrystal = new THREE.OctahedronGeometry(0.56, 0);
        pylonCrystal.scale(0.86, 1.42, 0.86);
        addDaisPiece(pylonCrystal, px, 3.25, pz, Math.PI * 0.25, violetCrystal, 1.0, 0.15, 0.1);
      }
    }
    const brazierOffsets: Array<[number, number]> = [
      [18.5, 18.5],
      [-18.5, 18.5],
      [18.5, -18.5],
      [-18.5, -18.5],
    ];
    for (const [dx, dz] of brazierOffsets) {
      const bx = cx + dx;
      const bz = cz + dz;
      // Wide stepped octagonal basalt plinth + 4 architectural corner buttresses
      addDaisPiece(new THREE.CylinderGeometry(1.75, 2.02, 0.36, 8), bx, 0.18, bz, 0, darkSlate, 0, 0.76, 0.16);
      addDaisPiece(new THREE.CylinderGeometry(1.36, 1.62, 0.32, 8), bx, 0.52, bz, 0, bevelStone, 0, 0.64, 0.18);
      for (let b = 0; b < 4; b++) {
        const ba = b * (Math.PI * 0.5) + Math.PI * 0.25;
        addDaisPiece(
          new THREE.BoxGeometry(0.38, 1.45, 0.78),
          bx + Math.cos(ba) * 1.18,
          0.88,
          bz + Math.sin(ba) * 1.18,
          -ba,
          darkSlate,
          0,
          0.74,
          0.16
        );
        // Decorative brass prong claw framing the fire bowl
        addDaisPiece(
          new THREE.BoxGeometry(0.18, 0.82, 0.22),
          bx + Math.cos(ba) * 1.38,
          2.68,
          bz + Math.sin(ba) * 1.38,
          -ba,
          brassTrim,
          0,
          0.28,
          0.84
        );
      }
      // Flared stone pedestal + rune belly band + wide wrought brass brazier cauldron
      addDaisPiece(new THREE.CylinderGeometry(1.06, 1.32, 1.45, 8), bx, 1.40, bz, 0, darkSlate, 0, 0.68, 0.22);
      addDaisPiece(new THREE.CylinderGeometry(1.22, 1.22, 0.18, 8), bx, 1.45, bz, 0, cyanRune, 0.92, 0.2, 0.0);
      addDaisPiece(new THREE.CylinderGeometry(1.56, 1.04, 0.62, 8), bx, 2.38, bz, 0, darkSlate, 0, 0.55, 0.42);
      addDaisPiece(new THREE.CylinderGeometry(1.66, 1.54, 0.18, 8), bx, 2.74, bz, 0, brassTrim, 0, 0.26, 0.86);
      // Glowing ember hearth disk + dual-tone amber flame & arcane cyan spire crystals
      addDaisPiece(new THREE.CylinderGeometry(1.32, 1.18, 0.16, 8), bx, 2.72, bz, 0, amberFlame, 1.0, 0.2, 0.0);
      const flameCore = new THREE.OctahedronGeometry(0.76, 0);
      flameCore.scale(0.84, 1.58, 0.84);
      addDaisPiece(flameCore, bx, 3.55, bz, 0, cyanRune, 1.0, 0.15, 0.05);
      const emberTongueA = new THREE.OctahedronGeometry(0.46, 0);
      emberTongueA.scale(0.75, 1.35, 0.75);
      addDaisPiece(emberTongueA, bx + 0.42, 3.22, bz - 0.28, 0.4, amberFlame, 1.0, 0.2, 0.0);
      const emberTongueB = new THREE.OctahedronGeometry(0.42, 0);
      emberTongueB.scale(0.75, 1.30, 0.75);
      addDaisPiece(emberTongueB, bx - 0.38, 3.18, bz + 0.34, -0.35, amberFlame, 1.0, 0.2, 0.0);
    }

    const mergedDais = mergePropPiecesIntoSingleMesh(daisPieces);
    const daisMesh = new THREE.Mesh(mergedDais.geometry, mergedDais.material);
    daisMesh.name = 'ArcaneSanctuaryDais';
    daisMesh.castShadow = !this.isSoftwareGl;
    daisMesh.receiveShadow = !this.isSoftwareGl;
    daisMesh.geometry.computeBoundingSphere();
    daisMesh.geometry.computeBoundingBox();
    parent.add(daisMesh);
    this.sanctuaryDaisMesh = daisMesh;

    // Warm sunlit highland limestone cliff slab underneath the arena
    const cliffGeo = new THREE.BoxGeometry(w + 6, ISLAND_SKIRT_DEPTH, d + 6);
    const cliffMat = new THREE.MeshStandardMaterial({
      color: 0x9b927f,
      roughness: 0.94,
      metalness: 0.04,
      flatShading: true,
    });
    const cliffMesh = new THREE.Mesh(cliffGeo, cliffMat);
    cliffMesh.name = 'IslandCliffSlab';
    cliffMesh.position.set(cx, -ISLAND_SKIRT_DEPTH * 0.5 - 0.15, cz);
    parent.add(cliffMesh);
    this.islandCliffMesh = cliffMesh;

    // Subtle sunlit sandstone/pale-azure island perimeter hairline
    const pts = [
      new THREE.Vector3(0.4, 0.35, 0.4),
      new THREE.Vector3(w - 0.4, 0.35, 0.4),
      new THREE.Vector3(w - 0.4, 0.35, d - 0.4),
      new THREE.Vector3(0.4, 0.35, d - 0.4),
    ];
    const borderGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const borderMat = new THREE.LineBasicMaterial({ color: 0xa8cde0, transparent: true, opacity: 0.45 });
    const borderLoop = new THREE.LineLoop(borderGeo, borderMat);
    borderLoop.name = 'IslandBorderWard';
    parent.add(borderLoop);
    this.borderWardMesh = borderLoop;
  }

  private buildParallaxSkyClouds(parent: THREE.Group, aw: number, ah: number): void {
    const w = aw * WORLD_TO_3D_SCALE;
    const d = ah * WORLD_TO_3D_SCALE;
    const cloudMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const puffGeo = new THREE.IcosahedronGeometry(1, 0);
    const inst = new THREE.InstancedMesh(puffGeo, cloudMat, POOL_CAPS.clouds);
    inst.name = 'SkyParallaxClouds';
    inst.frustumCulled = false;

    this.cloudBaseOffsets = [];
    _quat.identity();
    for (let i = 0; i < POOL_CAPS.clouds; i++) {
      const cx = hashSeeded(i + 1, 7) * (w + 320) - 160;
      const cz = hashSeeded(i + 3, 19) * (d + 320) - 160;
      const cy = 22 + hashSeeded(i + 5, 31) * 32;
      const s = 18 + hashSeeded(i + 11, 41) * 32;
      const sx = s * 1.9;
      const sy = s * 0.42;
      const sz = s * 1.3;
      _v3A.set(cx, cy, cz);
      _scale.set(sx, sy, sz);
      _mat4.compose(_v3A, _quat, _scale);
      inst.setMatrixAt(i, _mat4);
      this.cloudBaseOffsets.push({
        x: cx,
        y: cy,
        z: cz,
        sx,
        sy,
        sz,
        speed: 0.8 + hashSeeded(i, 9) * 1.4,
        phase: i * 1.7,
      });
    }
    inst.count = POOL_CAPS.clouds;
    inst.instanceMatrix.needsUpdate = true;
    parent.add(inst);
    this.cloudsMesh = inst;
  }

  private buildStormAndRings(parent: THREE.Group): void {
    const wallGeo = new THREE.CylinderGeometry(1, 1, 24, 72, 1, true);
    const wallMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.34 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
          precision highp float;
        #else
          precision mediump float;
        #endif
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float vertFade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.32, 1.0, vUv.y));
          float baseRim = exp(-vUv.y * 18.0) * 1.15;
          float waveA = sin(vUv.x * 84.0 + uTime * 1.9 + sin(vUv.y * 12.0 - uTime * 2.4));
          float waveB = sin(vUv.x * 140.0 - uTime * 1.2 + vUv.y * 18.0);
          float streak = smoothstep(0.38, 0.96, 0.5 + 0.5 * (waveA * 0.65 + waveB * 0.35));
          float pulseBand = 0.5 + 0.5 * sin(vUv.y * 26.0 - uTime * 3.1);
          vec3 mistAzure = vec3(0.68, 0.86, 0.96);
          vec3 whiteGold = vec3(0.96, 0.97, 0.92);
          vec3 col = mix(mistAzure, whiteGold, streak * 0.45 + baseRim * 0.65 + pulseBand * 0.12);
          float alpha = (vertFade * (0.12 + streak * 0.18) + baseRim * 0.38) * uOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const wallMesh = new THREE.Mesh(wallGeo, wallMat);
    wallMesh.name = 'StormWall';
    wallMesh.position.y = 12;
    wallMesh.frustumCulled = false;
    parent.add(wallMesh);
    this.stormWallMesh = wallMesh;
    this.stormWallMat = wallMat;
  }

  private createPropEntry(
    parent: THREE.Group,
    key: ScultaPropKey,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    maxCount: number,
    loadedFromGlb: boolean
  ): PropModelEntry {
    const inst = new THREE.InstancedMesh(geo, mat, maxCount);
    inst.name = `Prop_${key}`;
    inst.count = 0;
    inst.frustumCulled = false;
    inst.castShadow = !this.isSoftwareGl;
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(inst);
    return { key, loadedFromGlb, mesh: inst, maxCount, count: 0 };
  }

  private disposePropEntry(entry: PropModelEntry | undefined): void {
    if (!entry || !this.propModelsGroup) return;
    this.propModelsGroup.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    const mat = entry.mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
  }

  private initPropPools(parent: THREE.Group): void {
    if (this.supportsMultiDraw) {
      const maxSlots = 1000;
      const reservedPerProp = 3600;
      const totalVerts = SCULTA_PROP_KEYS.length * reservedPerProp;
      const batchMat = createPropStandardMaterial(0.74, 0.08, 0.52);
      const batch = new THREE.BatchedMesh(maxSlots, totalVerts, 0, batchMat);
      batch.name = 'ScultaPropsBatched';
      batch.frustumCulled = false;
      batch.perObjectFrustumCulled = !this.isMobile;
      batch.castShadow = !this.isSoftwareGl;
      batch.sortObjects = false;

      this.propBatchGeoIds = {};
      for (const key of SCULTA_PROP_KEYS) {
        const merged = buildFallbackMergedProp(key);
        const geoId = batch.addGeometry(merged.geometry, reservedPerProp);
        this.propBatchGeoIds[key] = geoId;
        merged.geometry.dispose();
        merged.material.dispose();
      }

      const fallbackGeoId = this.propBatchGeoIds.boulder ?? 0;
      this.propBatchSlots = [];
      _mat4.identity();
      for (let i = 0; i < maxSlots; i++) {
        const slot = batch.addInstance(fallbackGeoId);
        batch.setMatrixAt(slot, _mat4);
        batch.setVisibleAt(slot, false);
        this.propBatchSlots.push(slot);
      }

      this.propBatchMesh = batch;
      this.propBatchMat = batchMat;
      this.propBatchActiveCount = 0;
      this.propBatchPrevCount = 0;
      parent.add(batch);
      return;
    }

    for (const key of SCULTA_PROP_KEYS) {
      const cap = key === 'jump_pad' ? 24 : POOL_CAPS.propsPerKey;
      const merged = buildFallbackMergedProp(key);
      this.propEntries.set(
        key,
        this.createPropEntry(parent, key, merged.geometry, merged.material, cap, false)
      );
    }
  }

  private loadScultaGlbModels(): void {
    if (this.glbLoadStarted || typeof window === 'undefined') return;
    this.glbLoadStarted = true;
    const loader = new GLTFLoader();

    const applyGlbScene = (key: ScultaPropKey, gltf: { scene?: THREE.Group } | null | undefined) => {
      if (!this.propModelsGroup || !gltf || !gltf.scene) return;
      const spec = PROP_TARGET_SPECS[key];
      const merged = extractNormalizedGlbMergedProp(gltf.scene, spec, key);
      if (!merged) return;

      if (this.propBatchMesh) {
        const geoId = this.propBatchGeoIds[key];
        if (geoId !== undefined && merged.geometry.attributes.position.count <= 3600) {
          this.propBatchMesh.setGeometryAt(geoId, merged.geometry);
          this.glbLoadedCount++;
          this.telemetry.glbModelsLoaded = this.glbLoadedCount;
        }
        merged.geometry.dispose();
        merged.material.dispose();
        return;
      }

      const prev = this.propEntries.get(key);
      const cap = prev ? prev.maxCount : POOL_CAPS.propsPerKey;
      this.disposePropEntry(prev);
      this.propEntries.set(
        key,
        this.createPropEntry(this.propModelsGroup, key, merged.geometry, merged.material, cap, true)
      );

      this.glbLoadedCount++;
      this.telemetry.glbModelsLoaded = this.glbLoadedCount;
    };

    const loadUrlList = (key: ScultaPropKey, urls: readonly string[], idx: number) => {
      if (idx >= urls.length) return;
      const url = urls[idx];
      sharedResourcePack
        .consumeBinaryBuffer(url)
        .then((rawBuf) => {
          if (rawBuf) {
            let transientBuf: ArrayBuffer | null = rawBuf;
            loader.parse(
              transientBuf,
              '',
              (gltf) => {
                transientBuf = null;
                applyGlbScene(key, gltf);
              },
              () => {
                transientBuf = null;
                loadUrlList(key, urls, idx + 1);
              }
            );
            transientBuf = null;
            return;
          }
          loader.load(
            url,
            (gltf) => applyGlbScene(key, gltf),
            undefined,
            () => {
              loadUrlList(key, urls, idx + 1);
            }
          );
        })
        .catch(() => {
          loader.load(
            url,
            (gltf) => applyGlbScene(key, gltf),
            undefined,
            () => {
              loadUrlList(key, urls, idx + 1);
            }
          );
        });
    };

    // Keep jump_pad strictly procedural as an animated emissive rune disc; load .glb for GLB_PROP_KEYS only
    for (const key of GLB_PROP_KEYS) {
      const urls = GLB_ALIAS_URLS[key] || [`./assets/models/${key}.glb`];
      loadUrlList(key, urls, 0);
    }
  }

  private initDynamicPools(parent: THREE.Group): void {
    // 1. Textured Multi-Part PBR 3D Loot Pool (1 DC via BatchedMesh, fallback InstancedMeshes)
    this.lootPbrTex = createLootPbrTextureSet();
    const lootMat = createLootStandardMaterial(this.lootPbrTex);
    this.lootBatchMat = lootMat;

    if (this.supportsMultiDraw) {
      const maxSlots = POOL_CAPS.loot;
      const reservedPerArchetype = 900;
      const totalVerts = LOOT_ARCHETYPES.length * reservedPerArchetype;
      const batch = new THREE.BatchedMesh(maxSlots, totalVerts, 0, lootMat);
      batch.name = 'LootItemsBatched';
      batch.frustumCulled = false;
      batch.perObjectFrustumCulled = false;
      batch.sortObjects = false;

      this.lootBatchGeoIds = {};
      for (const arch of LOOT_ARCHETYPES) {
        const geo = buildLootArchetypeGeometry(arch);
        const geoId = batch.addGeometry(geo, reservedPerArchetype);
        this.lootBatchGeoIds[arch] = geoId;
        geo.dispose();
      }

      const fallbackGeoId = this.lootBatchGeoIds.gold ?? 0;
      this.lootBatchSlots = [];
      _mat4.identity();
      for (let i = 0; i < maxSlots; i++) {
        const slot = batch.addInstance(fallbackGeoId);
        batch.setMatrixAt(slot, _mat4);
        batch.setVisibleAt(slot, false);
        this.lootBatchSlots.push(slot);
      }
      this.lootBatchMesh = batch;
      this.lootBatchPrevCount = 0;
      parent.add(batch);
    } else {
      this.lootFallbackMeshes.clear();
      for (const arch of LOOT_ARCHETYPES) {
        const geo = buildLootArchetypeGeometry(arch);
        const inst = new THREE.InstancedMesh(geo, lootMat, POOL_CAPS.loot);
        inst.name = `Loot_${arch}`;
        inst.count = 0;
        inst.frustumCulled = false;
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        parent.add(inst);
        this.lootFallbackMeshes.set(arch, inst);
      }
    }

    // 2. Loot Rarity Rune Rings & Rising Light Shafts (strictly 1 DC total!)
    const beaconGeo = buildLootBeaconGeometry();
    const beaconData = new Float32Array(POOL_CAPS.loot * 4);
    const beaconAttr = new THREE.InstancedBufferAttribute(beaconData, 4);
    beaconAttr.setUsage(THREE.DynamicDrawUsage);
    beaconGeo.setAttribute('aBeaconData', beaconAttr);
    this.lootBeaconDataAttr = beaconAttr;

    const beaconMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        attribute float aPartKind;
        attribute vec4 aBeaconData;
        varying vec2 vUv;
        varying float vKind;
        varying vec4 vData;
        varying vec3 vColor;
        void main() {
          vUv = uv;
          vKind = aPartKind;
          vData = aBeaconData;
          #ifdef USE_INSTANCING_COLOR
            vColor = instanceColor;
          #else
            vColor = vec3(0.98, 0.78, 0.25);
          #endif
          vec3 p = position;
          if (aPartKind > 0.5) {
            p.y *= aBeaconData.x;
            p.xz *= max(0.75, aBeaconData.w * 0.8);
          } else {
            p.xz *= aBeaconData.w;
          }
          vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        varying float vKind;
        varying vec4 vData;
        varying vec3 vColor;
        void main() {
          float shaftAlpha = vData.y;
          float ringAlpha = vData.z;
          if (vKind < 0.5) {
            vec2 centered = (vUv - 0.5) * 2.0;
            float r = length(centered);
            float outerRing = smoothstep(0.92, 0.78, r) * smoothstep(0.60, 0.75, r);
            float innerGlow = exp(-r * r * 3.8) * 0.42;
            float a = (outerRing + innerGlow) * ringAlpha;
            if (a < 0.02) discard;
            gl_FragColor = vec4(vColor * (1.05 + outerRing * 0.55), a);
            return;
          }
          float edgeX = 1.0 - abs(vUv.x - 0.5) * 2.0;
          float beamWidth = pow(max(0.0, edgeX), 1.65);
          float fadeY = pow(max(0.0, 1.0 - vUv.y), 1.38) * smoothstep(0.0, 0.1, vUv.y);
          float shimmer = 0.84 + 0.16 * sin(vUv.y * 8.5 - uTime * 3.8);
          float a = beamWidth * fadeY * shaftAlpha * 1.45 * shimmer;
          if (a < 0.015) discard;
          gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.22 * (1.0 - vUv.y)), a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.lootBeaconMat = beaconMat;
    this.lootBeaconMesh = new THREE.InstancedMesh(beaconGeo, beaconMat, POOL_CAPS.loot);
    this.lootBeaconMesh.name = 'LootRarityBeacons';
    this.lootBeaconMesh.count = 0;
    this.lootBeaconMesh.frustumCulled = false;
    this.lootBeaconMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lootBeaconMesh.setColorAt(0, _lootBeaconColor.setHex(0xfbbf24));
    parent.add(this.lootBeaconMesh);

    const projGeo = new THREE.SphereGeometry(0.75, 10, 8);
    const projMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.projectileMesh = new THREE.InstancedMesh(projGeo, projMat, POOL_CAPS.projectiles);
    this.projectileMesh.name = 'Projectiles';
    this.projectileMesh.count = 0;
    this.projectileMesh.frustumCulled = false;
    this.projectileMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.projectileMesh);

    const partGeo = new THREE.OctahedronGeometry(0.45, 0);
    const partMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.particleMesh = new THREE.InstancedMesh(partGeo, partMat, POOL_CAPS.particles);
    this.particleMesh.name = 'Particles';
    this.particleMesh.count = 0;
    this.particleMesh.frustumCulled = false;
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.particleMesh);

    // Directional Soft Drop Shadow + Deep Base Ambient Occlusion Shader (strictly 1 DC total!)
    const aoGeo = new THREE.PlaneGeometry(1, 1);
    aoGeo.rotateX(-Math.PI / 2);
    const stretchAttr = new THREE.InstancedBufferAttribute(new Float32Array(POOL_CAPS.contactShadows * 2), 2);
    stretchAttr.setUsage(THREE.DynamicDrawUsage);
    aoGeo.setAttribute('aShadowStretch', stretchAttr);
    this.contactShadowStretchAttr = stretchAttr;

    const aoMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: `
        attribute vec2 aShadowStretch;
        varying vec2 vUv;
        varying vec2 vStretch;
        void main() {
          vUv = uv;
          vStretch = aShadowStretch;
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
          precision highp float;
        #else
          precision mediump float;
        #endif
        varying vec2 vUv;
        varying vec2 vStretch;
        void main() {
          // Base ambient occlusion directly beneath prop/fighter center
          vec2 dBase = (vUv - vec2(0.32, 0.50)) * vec2(3.1, 2.5);
          float rBase = dot(dBase, dBase);
          float ao = exp(-rBase * 3.1) * 0.52;

          // Soft directional drop shadow tail fading cleanly to zero before quad borders
          float tailScale = max(1.0, vStretch.x);
          vec2 tailCenter = vec2(0.32 + 0.16 * tailScale, 0.50);
          vec2 dTail = (vUv - tailCenter) * vec2(2.0 / tailScale, 2.8);
          float rTail = dot(dTail, dTail);
          float dirShadow = exp(-rTail * 3.0) * 0.30;

          // Hard-free elliptical edge mask guarantees ZERO boxy quad edges!
          vec2 edgeDist = abs(vUv - vec2(0.5)) * 2.0;
          float edgeMask = (1.0 - smoothstep(0.62, 0.98, edgeDist.x)) * (1.0 - smoothstep(0.55, 0.96, edgeDist.y));

          float alpha = clamp(ao + dirShadow * (1.0 - ao * 0.5), 0.0, 0.46) * edgeMask * vStretch.y;
          if (alpha < 0.012) discard;
          gl_FragColor = vec4(0.14, 0.19, 0.22, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.contactShadowMesh = new THREE.InstancedMesh(aoGeo, aoMat, POOL_CAPS.contactShadows);
    this.contactShadowMesh.name = 'BakedContactShadows';
    this.contactShadowMesh.count = 0;
    this.contactShadowMesh.frustumCulled = false;
    this.contactShadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.contactShadowMesh);
  }

  private initFighterPools(parent: THREE.Group): void {
    // 1. Unified Upright Grounded Champion Instanced Sprite Billboards (+22% scale, boots at y=0, max ~9° tilt)
    const geo = new THREE.PlaneGeometry(5.25, 5.25);
    const uvArray = new Float32Array(POOL_CAPS.fighters * 4);
    const tintArray = new Float32Array(POOL_CAPS.fighters * 4);
    const heroIdxArray = new Float32Array(POOL_CAPS.fighters);
    const uvAttr = new THREE.InstancedBufferAttribute(uvArray, 4);
    uvAttr.setUsage(THREE.DynamicDrawUsage);
    const tintAttr = new THREE.InstancedBufferAttribute(tintArray, 4);
    tintAttr.setUsage(THREE.DynamicDrawUsage);
    const heroIdxAttr = new THREE.InstancedBufferAttribute(heroIdxArray, 1);
    heroIdxAttr.setUsage(THREE.DynamicDrawUsage);
    const tiltArray = new Float32Array(POOL_CAPS.fighters);
    const tiltAttr = new THREE.InstancedBufferAttribute(tiltArray, 1);
    tiltAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aUvRect', uvAttr);
    geo.setAttribute('aTintAlpha', tintAttr);
    geo.setAttribute('aHeroIdx', heroIdxAttr);
    geo.setAttribute('aTilt', tiltAttr);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTex0: { value: this.championTextures.BERSERKER || this.fallbackFighterTex },
        uTex1: { value: this.championTextures.TIDECALLER || this.fallbackFighterTex },
        uTex2: { value: this.championTextures.SHADOW || this.fallbackFighterTex },
        uCamRight: { value: new THREE.Vector3(1, 0, 0) },
        uCamUp: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: `
        attribute vec4 aUvRect;
        attribute vec4 aTintAlpha;
        attribute float aHeroIdx;
        attribute float aTilt;
        uniform vec3 uCamRight;
        uniform vec3 uCamUp;
        varying vec2 vUv;
        varying vec4 vTintAlpha;
        varying float vHeroIdx;
        void main() {
          vec3 instBase = vec3(instanceMatrix[3].xyz);
          float sx = length(vec3(instanceMatrix[0].xyz));
          float sy = length(vec3(instanceMatrix[1].xyz));
          float lx = position.x * sx;
          float ly = (position.y + 2.48) * sy;
          float ct = cos(aTilt);
          float st = sin(aTilt);
          float rx = lx * ct - ly * st;
          float ry = lx * st + ly * ct;
          vec3 worldPos = instBase + uCamRight * rx + uCamUp * ry;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
          vUv = vec2(mix(aUvRect.x, aUvRect.z, uv.x), mix(aUvRect.y, aUvRect.w, uv.y));
          vTintAlpha = aTintAlpha;
          vHeroIdx = aHeroIdx;
        }
      `,
      fragmentShader: `
        uniform sampler2D uTex0;
        uniform sampler2D uTex1;
        uniform sampler2D uTex2;
        varying vec2 vUv;
        varying vec4 vTintAlpha;
        varying float vHeroIdx;
        void main() {
          vec4 texel;
          if (vHeroIdx < 0.5) texel = texture2D(uTex0, vUv);
          else if (vHeroIdx < 1.5) texel = texture2D(uTex1, vUv);
          else texel = texture2D(uTex2, vUv);
          if (texel.a < 0.24) discard;
          // Subtle warm daylight integration tint matching sunlit highland key light
          vec3 sunlit = texel.rgb * vTintAlpha.rgb * vec3(1.06, 1.03, 0.96);
          gl_FragColor = vec4(sunlit, texel.a * vTintAlpha.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
    });

    const inst = new THREE.InstancedMesh(geo, mat, POOL_CAPS.fighters);
    inst.name = 'Fighters_All';
    inst.count = 0;
    inst.frustumCulled = false;
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(inst);

    this.fighterPool = {
      mesh: inst,
      material: mat,
      uvAttr,
      tintAttr,
      heroIdxAttr,
      tiltAttr,
      count: 0,
    };

    // 2. Shared Foot Aura Ring Pool (1 DC total)
    const auraGeo = new THREE.PlaneGeometry(4.6, 4.6);
    auraGeo.rotateX(-Math.PI / 2);
    const auraMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.auraTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.52,
    });
    this.fighterAuraMesh = new THREE.InstancedMesh(auraGeo, auraMat, POOL_CAPS.fighters);
    this.fighterAuraMesh.name = 'FighterAuras';
    this.fighterAuraMesh.count = 0;
    this.fighterAuraMesh.frustumCulled = false;
    this.fighterAuraMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.fighterAuraMesh);

    // 3. Shared Bounty Crown Pool (1 DC total)
    const crownGeo = new THREE.ConeGeometry(0.55, 0.72, 5);
    const crownMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xd97706,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.9,
    });
    this.fighterCrownMesh = new THREE.InstancedMesh(crownGeo, crownMat, POOL_CAPS.crowns);
    this.fighterCrownMesh.name = 'BountyCrowns';
    this.fighterCrownMesh.count = 0;
    this.fighterCrownMesh.frustumCulled = false;
    this.fighterCrownMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.fighterCrownMesh);

    // 4. Unified HP + Shield Bar Pool (1 DC total for ALL visible fighters!)
    const barGeo = new THREE.PlaneGeometry(2.8, 0.56);
    const barAttr = new THREE.InstancedBufferAttribute(new Float32Array(POOL_CAPS.fighters * 4), 4);
    barAttr.setUsage(THREE.DynamicDrawUsage);
    barGeo.setAttribute('aBarData', barAttr);
    this.fighterBarDataAttr = barAttr;

    const barMat = new THREE.ShaderMaterial({
      uniforms: {
        uCamRight: { value: new THREE.Vector3(1, 0, 0) },
        uCamUp: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: `
        attribute vec4 aBarData;
        uniform vec3 uCamRight;
        uniform vec3 uCamUp;
        varying vec2 vUv;
        varying vec4 vBarData;
        void main() {
          vec3 instCenter = vec3(instanceMatrix[3].xyz);
          vec3 worldPos = instCenter + uCamRight * position.x + uCamUp * position.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
          vUv = uv;
          vBarData = aBarData;
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        varying vec4 vBarData;
        void main() {
          float hpRatio = vBarData.x;
          float shRatio = vBarData.y;
          float mode = vBarData.z;
          float hasShield = step(0.01, shRatio);

          // Upper region [0.68..1.0] = optional cyan shield bar
          if (vUv.y > 0.66) {
            if (hasShield < 0.5 || vUv.y > 0.96) discard;
            float sxMin = 0.04;
            float sxMax = 0.04 + 0.92 * clamp(shRatio, 0.0, 1.0);
            if (vUv.x >= sxMin && vUv.x <= sxMax && vUv.y >= 0.72 && vUv.y <= 0.90) {
              gl_FragColor = vec4(0.220, 0.741, 0.973, 0.96);
              return;
            }
            gl_FragColor = vec4(0.035, 0.051, 0.086, 0.72);
            return;
          }

          // Lower region [0.0..0.60] = HP background + colored fill
          if (vUv.y > 0.60) discard;
          float fxMin = 0.04;
          float fxMax = 0.04 + 0.92 * clamp(hpRatio, 0.0, 1.0);
          if (vUv.x >= fxMin && vUv.x <= fxMax && vUv.y >= 0.12 && vUv.y <= 0.48) {
            vec3 fillCol = vec3(0.937, 0.267, 0.267);
            if (mode < 0.5) fillCol = vec3(0.133, 0.773, 0.369);
            else if (mode < 1.5) fillCol = vec3(0.220, 0.741, 0.973);
            else if (mode < 2.5) fillCol = vec3(0.961, 0.620, 0.043);
            gl_FragColor = vec4(fillCol, 0.98);
            return;
          }
          gl_FragColor = vec4(0.035, 0.051, 0.086, 0.84);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.fighterBarMat = barMat;

    const barMesh = new THREE.InstancedMesh(barGeo, barMat, POOL_CAPS.fighters);
    barMesh.name = 'FighterHpShieldBars';
    barMesh.count = 0;
    barMesh.frustumCulled = false;
    barMesh.renderOrder = 21;
    barMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(barMesh);
    this.fighterBarMesh = barMesh;
  }

  private syncPathMeshes(paths: ThreeWorldSnapshot['paths']): void {
    if (!this.worldGroup || !paths || paths.length === this.lastPathsCount) return;
    this.lastPathsCount = paths.length;
    if (this.pathsMesh) {
      this.worldGroup.remove(this.pathsMesh);
      this.pathsMesh.geometry.dispose();
      const mat = this.pathsMesh.material as THREE.Material;
      if (mat) mat.dispose();
      this.pathsMesh = null;
    }

    const pieces: Array<{ geo: THREE.BufferGeometry; col: THREE.Color }> = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const dx = (p.x2 - p.x1) * WORLD_TO_3D_SCALE;
      const dz = (p.y2 - p.y1) * WORLD_TO_3D_SCALE;
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;
      const w = Math.max(1.2, (p.width || 160) * WORLD_TO_3D_SCALE * 0.45);
      const geo = new THREE.PlaneGeometry(len, w);
      geo.rotateX(-Math.PI / 2);
      geo.rotateY(-Math.atan2(dz, dx));
      geo.translate(
        ((p.x1 + p.x2) * 0.5) * WORLD_TO_3D_SCALE,
        0.06,
        ((p.y1 + p.y2) * 0.5) * WORLD_TO_3D_SCALE
      );

      let hex = 0xb8ad97;
      if (p.kind === 'magma_vein') hex = 0xf97316;
      else if (p.kind === 'tidal_channel') hex = 0x22d3ee;
      const col = new THREE.Color(hex);
      pieces.push({ geo: geo.index ? geo.toNonIndexed() : geo, col });
      if (geo.index) geo.dispose();
    }

    if (pieces.length === 0) return;
    let totalVerts = 0;
    for (let i = 0; i < pieces.length; i++) {
      totalVerts += pieces[i].geo.attributes.position.count;
    }
    const outPos = new Float32Array(totalVerts * 3);
    const outNorm = new Float32Array(totalVerts * 3);
    const outCol = new Float32Array(totalVerts * 3);
    let cursor = 0;
    for (let i = 0; i < pieces.length; i++) {
      const { geo, col } = pieces[i];
      const posAttr = geo.attributes.position as THREE.BufferAttribute;
      const n = posAttr.count;
      for (let v = 0; v < n; v++) {
        const idx = (cursor + v) * 3;
        outPos[idx] = posAttr.getX(v);
        outPos[idx + 1] = posAttr.getY(v);
        outPos[idx + 2] = posAttr.getZ(v);
        outNorm[idx] = 0;
        outNorm[idx + 1] = 1;
        outNorm[idx + 2] = 0;
        outCol[idx] = col.r;
        outCol[idx + 1] = col.g;
        outCol[idx + 2] = col.b;
      }
      cursor += n;
      geo.dispose();
    }

    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
    merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
    merged.computeBoundingSphere();

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'BiomePathsMerged';
    this.worldGroup.add(mesh);
    this.pathsMesh = mesh;
  }

  private resetPropInstanceCounts(): void {
    this.propBatchActiveCount = 0;
    this.propEntries.forEach((entry) => {
      entry.count = 0;
    });
    this.contactShadowCount = 0;
  }

  private pushGroundContactShadow(
    wx: number,
    wy: number,
    radiusX: number,
    radiusZ: number,
    stretchLen = 1.45,
    strength = 1.0
  ): void {
    if (!this.contactShadowMesh || this.contactShadowCount >= POOL_CAPS.contactShadows) return;
    const idx = this.contactShadowCount++;
    // Align quad +X cleanly opposite the moon key light (145, 195, 110) => cast (-145, -110)
    const moonShadowYaw = 2.4926;
    const totalLen = radiusX * (1.28 + stretchLen * 0.48);
    _v3A.set(wx * WORLD_TO_3D_SCALE, 0.035, wy * WORLD_TO_3D_SCALE);
    _euler.set(0, moonShadowYaw, 0);
    _quat.setFromEuler(_euler);
    // Offset quad slightly along +X cast vector so tight AO sits centered at UV (0.32, 0.50)
    const shift = totalLen * 0.18;
    _v3A.x += Math.cos(moonShadowYaw) * shift;
    _v3A.z -= Math.sin(moonShadowYaw) * shift;
    _scale.set(totalLen, 1, radiusZ * 1.15);
    _mat4.compose(_v3A, _quat, _scale);
    this.contactShadowMesh.setMatrixAt(idx, _mat4);
    if (this.contactShadowStretchAttr) {
      this.contactShadowStretchAttr.setXY(idx, stretchLen, Math.max(0.15, Math.min(1.0, strength)));
    }
  }

  private pushPropInstance(
    key: ScultaPropKey,
    wx: number,
    wy: number,
    rotY: number,
    scaleFactor: number
  ): boolean {
    const isTall = key === 'pillar' || key === 'obelisk' || key === 'tree' || key === 'wall';
    const stretch = isTall ? 1.85 : 1.35;

    if (this.propBatchMesh) {
      if (this.propBatchActiveCount >= this.propBatchSlots.length) return false;
      const geoId = this.propBatchGeoIds[key];
      if (geoId === undefined) return false;
      const slot = this.propBatchSlots[this.propBatchActiveCount++];
      _v3A.set(wx * WORLD_TO_3D_SCALE, 0, wy * WORLD_TO_3D_SCALE);
      _euler.set(0, rotY, 0);
      _quat.setFromEuler(_euler);
      _scale.set(scaleFactor, scaleFactor, scaleFactor);
      _mat4.compose(_v3A, _quat, _scale);
      this.propBatchMesh.setGeometryIdAt(slot, geoId);
      this.propBatchMesh.setMatrixAt(slot, _mat4);
      this.propBatchMesh.setVisibleAt(slot, true);
      if (key !== 'jump_pad') {
        const spec = PROP_TARGET_SPECS[key];
        const radius = Math.max(2.6, spec.maxFootprint * 1.12) * scaleFactor;
        this.pushGroundContactShadow(wx, wy, radius, radius * 0.92, stretch, 1.0);
      }
      return true;
    }

    const entry = this.propEntries.get(key);
    if (!entry || entry.count >= entry.maxCount) return false;
    const idx = entry.count++;
    _v3A.set(wx * WORLD_TO_3D_SCALE, 0, wy * WORLD_TO_3D_SCALE);
    _euler.set(0, rotY, 0);
    _quat.setFromEuler(_euler);
    _scale.set(scaleFactor, scaleFactor, scaleFactor);
    _mat4.compose(_v3A, _quat, _scale);
    entry.mesh.setMatrixAt(idx, _mat4);
    if (key !== 'jump_pad') {
      const spec = PROP_TARGET_SPECS[key];
      const radius = Math.max(2.6, spec.maxFootprint * 1.12) * scaleFactor;
      this.pushGroundContactShadow(wx, wy, radius, radius * 0.92, stretch, 1.0);
    }
    return true;
  }

  private commitPropInstanceCounts(): void {
    if (this.propBatchMesh) {
      for (let i = this.propBatchActiveCount; i < this.propBatchPrevCount; i++) {
        this.propBatchMesh.setVisibleAt(this.propBatchSlots[i], false);
      }
      this.propBatchPrevCount = this.propBatchActiveCount;
    } else {
      this.propEntries.forEach((entry) => {
        entry.mesh.count = entry.count;
        if (entry.count > 0) entry.mesh.instanceMatrix.needsUpdate = true;
      });
    }
    if (this.contactShadowMesh) {
      this.contactShadowMesh.count = this.contactShadowCount;
      if (this.contactShadowCount > 0) {
        this.contactShadowMesh.instanceMatrix.needsUpdate = true;
        if (this.contactShadowStretchAttr) this.contactShadowStretchAttr.needsUpdate = true;
      }
    }
  }

  public projectWorldToScreen(
    wx: number,
    wy: number,
    wz = 0
  ): { x: number; y: number; visible: boolean } {
    if (!this.camera || !this.canvas) {
      return { x: -9999, y: -9999, visible: false };
    }
    const p = worldTo3D(wx, wy, wz);
    _v3B.set(p.x, p.y, p.z).project(this.camera);
    const visible = _v3B.z >= -1 && _v3B.z <= 1;
    const vw = this.canvas.clientWidth || window.innerWidth || 1280;
    const vh = this.canvas.clientHeight || window.innerHeight || 720;
    return {
      x: (_v3B.x * 0.5 + 0.5) * vw,
      y: (-_v3B.y * 0.5 + 0.5) * vh,
      visible,
    };
  }

  public screenToWorld3D(
    screenX: number,
    screenY: number,
    viewportWidth?: number,
    viewportHeight?: number
  ): { x: number; y: number; hit: boolean } {
    const vw = viewportWidth || this.canvas?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
    const vh = viewportHeight || this.canvas?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);
    return screenToWorld3DWithCamera(screenX, screenY, vw, vh, this.camera, WORLD_TO_3D_SCALE);
  }

  public renderFrame(snap: ThreeWorldSnapshot): boolean {
    if (!this.ready || !this.renderer || !this.scene || !this.camera) return false;

    const vw = Math.max(1, snap.viewportWidth || window.innerWidth || 1280);
    const vh = Math.max(1, snap.viewportHeight || window.innerHeight || 720);
    const t = snap.time || 0;

    // Damped subtle look-ahead smoothing so camera glides cleanly without jitter
    const snapDist = Math.hypot(snap.cameraX - this.smoothCamLookX, snap.cameraY - this.smoothCamLookY);
    if (snapDist > 900 || !Number.isFinite(this.smoothCamLookX)) {
      this.smoothCamLookX = snap.cameraX;
      this.smoothCamLookY = snap.cameraY;
    } else {
      this.smoothCamLookX += (snap.cameraX - this.smoothCamLookX) * 0.28;
      this.smoothCamLookY += (snap.cameraY - this.smoothCamLookY) * 0.28;
    }

    // 1. Update 31° camera pose + full-bleed portrait focal offset (zero projection churn)
    const pose = compute3DCameraPose(snap.cameraX, snap.cameraY, snap.cameraZoom, vw, vh, {
      shakeX: snap.reducedMotion ? 0 : snap.shakeX,
      shakeY: snap.reducedMotion ? 0 : snap.shakeY,
    });
    const desiredOffset = Math.round(
      vh * 0.5 -
        (Number.isFinite(snap.focalY) && (snap.focalY as number) > 0
          ? (snap.focalY as number)
          : vh > vw
            ? Math.round(vh * 0.34)
            : vh * 0.5)
    );
    const normalizedOffset = Math.abs(desiredOffset) > 1 ? desiredOffset : 0;
    if (vw !== this.lastViewW || vh !== this.lastViewH || normalizedOffset !== this.lastFocalOffsetY) {
      this.lastViewW = vw;
      this.lastViewH = vh;
      this.lastFocalOffsetY = applyPortraitFocalOffset(this.camera, vw, vh, snap.focalY);
    }
    this.camera.position.set(pose.posX, pose.posY, pose.posZ);
    this.camera.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    this.camera.updateMatrixWorld();

    // Update tight directional shadow frustum & shadow-catcher plane centered on active target
    if (this.sunLight) {
      this.sunLight.target.position.set(pose.targetX, 0, pose.targetZ);
      this.sunLight.position.set(pose.targetX + 38, 62, pose.targetZ + 26);
      this.sunLight.target.updateMatrixWorld();
    }
    if (this.shadowCatcherMesh) {
      this.shadowCatcherMesh.position.set(pose.targetX, 0.018, pose.targetZ);
    }

    // Update shared occlusion-fade ray uniforms (camera -> active player torso)
    _sharedOccUniforms.uOccCamPos.value.copy(this.camera.position);
    if (snap.player?.alive) {
      _sharedOccUniforms.uOccPlayerPos.value.set(
        snap.player.x * WORLD_TO_3D_SCALE,
        Math.max(0, snap.player.z || 0) * WORLD_TO_3D_SCALE + 2.4,
        snap.player.y * WORLD_TO_3D_SCALE
      );
      _sharedOccUniforms.uOccEnabled.value = 1.0;
    } else {
      _sharedOccUniforms.uOccEnabled.value = 0.0;
    }

    // Extract camera Right/Up vectors + upright cylindrical sprite Up vector (max ~9° tilt!)
    _camRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    _camUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    _spriteUp.copy(_worldUp).lerp(_camUp, 0.16).normalize();

    if (this.moonlitGround) {
      this.moonlitGround.update(snap.cameraX, snap.cameraY, this.camera.position, t, Boolean(snap.reducedMotion));
    }

    // 2. Subtle drifting parallax clouds (visible only near island cliff rim!)
    if (this.cloudsMesh) {
      const nearEdge =
        snap.cameraX < 3600 ||
        snap.cameraX > this.arenaW - 3600 ||
        snap.cameraY < 3600 ||
        snap.cameraY > this.arenaH - 3600;
      this.cloudsMesh.visible = nearEdge;
      if (nearEdge && !snap.reducedMotion) {
        _quat.identity();
        for (let i = 0; i < this.cloudBaseOffsets.length; i++) {
          const meta = this.cloudBaseOffsets[i];
          _v3A.set(meta.x + Math.sin(t * 0.04 * meta.speed + meta.phase) * 26, meta.y, meta.z);
          _scale.set(meta.sx, meta.sy, meta.sz);
          _mat4.compose(_v3A, _quat, _scale);
          this.cloudsMesh.setMatrixAt(i, _mat4);
        }
        this.cloudsMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // 3. Single merged path mesh
    if (snap.paths) this.syncPathMeshes(snap.paths);

    // 4. Storm wall GLSL shader + border ward breathing + ground-shader safe zone & 520u vision ring (0 extra DCs!)
    if (this.borderWardMesh && this.borderWardMesh.material instanceof THREE.LineBasicMaterial) {
      this.borderWardMesh.material.opacity = snap.reducedMotion ? 0.78 : 0.68 + 0.22 * Math.sin(t * 2.1);
    }
    if (this.stormWallMesh && this.stormWallMat && snap.storm) {
      const sr = Math.max(1, (snap.storm.radius || 10000) * WORLD_TO_3D_SCALE);
      this.stormWallMesh.position.set(
        (snap.storm.x || 10000) * WORLD_TO_3D_SCALE,
        12,
        (snap.storm.y || 10000) * WORLD_TO_3D_SCALE
      );
      this.stormWallMesh.scale.set(sr, 1, sr);
      this.stormWallMat.uniforms.uTime.value = snap.reducedMotion ? 0 : t;
      this.stormWallMat.uniforms.uOpacity.value = snap.reducedMotion ? 0.34 : 0.38 + 0.1 * Math.sin(t * 2.8);
    }
    const fogRadius = Number.isFinite(snap.fogRadius) && snap.fogRadius > 0 ? snap.fogRadius : FOG_VISION_RADIUS;
    const playerX = snap.player?.alive ? snap.player.x : snap.cameraX;
    const playerY = snap.player?.alive ? snap.player.y : snap.cameraY;
    if (this.moonlitGround) {
      this.moonlitGround.setVisionAndSafeZone(
        playerX,
        playerY,
        snap.player?.alive ? fogRadius : 0,
        snap.storm?.nextX ?? snap.storm?.x ?? 10000,
        snap.storm?.nextY ?? snap.storm?.y ?? 10000,
        snap.storm?.nextRadius ?? 0
      );
    }

    // 5. Unified Static Props + Destructibles + Jump Pads + Sanctuary Pylon Shadows & Pooled Brazier Lights
    this.resetPropInstanceCounts();
    const sProps = snap.staticProps || [];
    const sanctuaryNear = Math.hypot(snap.cameraX - this.arenaW * 0.5, snap.cameraY - this.arenaH * 0.5) < 2200;
    if (this.pooledPointLights.length > 0) {
      const dtLight =
        this.lastLightFrameTime > 0 && t > this.lastLightFrameTime
          ? Math.min(0.1, t - this.lastLightFrameTime)
          : 0.016;
      this.lastLightFrameTime = t;
      const lerpAlpha = 1 - Math.exp(-8.5 * dtLight);

      for (let bi = 0; bi < this.dynamicLightCandidates.length; bi++) {
        const c = this.dynamicLightCandidates[bi];
        c.active = sanctuaryNear;
        if (sanctuaryNear) {
          const flicker = snap.reducedMotion
            ? 1.0
            : 0.88 + 0.14 * Math.sin(t * 6.8 + bi * 1.9) + 0.06 * Math.sin(t * 14.3 + bi * 3.1);
          c.intensity = 2.95 * flicker;
        }
      }

      const activeSlots = selectPriorityDynamicLightIndices(
        this.dynamicLightCandidates,
        snap.cameraX,
        snap.cameraY,
        this.dynamicLightBestIndices,
        this.dynamicLightBestScores,
        this.pooledPointLights.length
      );

      for (let slot = 0; slot < this.pooledPointLights.length; slot++) {
        const pt = this.pooledPointLights[slot];
        const candIdx = slot < activeSlots ? this.dynamicLightBestIndices[slot] : -1;
        let targetIntensity = 0;
        if (candIdx >= 0) {
          const c = this.dynamicLightCandidates[candIdx];
          pt.position.set(c.wx, c.wy, c.wz);
          pt.color.setHex(c.colorHex);
          pt.distance = c.distance;
          pt.decay = c.decay;
          targetIntensity = c.intensity;
        }
        const cur = this.pooledPointLightIntensities[slot];
        const next = cur + (targetIntensity - cur) * lerpAlpha;
        const clamped = next < 0.01 && targetIntensity === 0 ? 0 : next;
        this.pooledPointLightIntensities[slot] = clamped;
        pt.intensity = clamped;
      }
    }
    let propsActive = 0;

    const canUseStaticCache = Boolean(this.propBatchMesh);
    const cacheKey = canUseStaticCache
      ? computeStaticPropCacheKey(snap.cameraX, snap.cameraY, snap.cameraZoom, sProps, this.glbLoadedCount, sanctuaryNear)
      : '';

    if (canUseStaticCache && cacheKey === this.staticPropCacheKey && this.staticPropEndSlot > 0) {
      // Cache HIT: static prop batch slots [0..staticPropEndSlot-1] are untouched, and static contact shadows copy via TypedArray.set()
      this.propBatchActiveCount = this.staticPropEndSlot;
      propsActive = this.staticPropsCachedCount;
      if (this.contactShadowMesh && this.staticShadowEndSlot > 0) {
        const shadowCount = Math.min(this.staticShadowEndSlot, POOL_CAPS.contactShadows);
        const matArr = this.contactShadowMesh.instanceMatrix.array as Float32Array;
        matArr.set(this.staticShadowMatCache.subarray(0, shadowCount * 16));
        if (this.contactShadowStretchAttr) {
          const stArr = this.contactShadowStretchAttr.array as Float32Array;
          stArr.set(this.staticShadowStretchCache.subarray(0, shadowCount * 2));
        }
        this.contactShadowCount = shadowCount;
      }
    } else {
      if (sanctuaryNear) {
        const cxWorld = this.arenaW * 0.5;
        const cyWorld = this.arenaH * 0.5;
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            this.pushGroundContactShadow(cxWorld + sx * 212, cyWorld + sy * 212, 3.4, 3.2, 1.65, 0.95);
            this.pushGroundContactShadow(cxWorld + sx * 370, cyWorld + sy * 370, 4.4, 4.2, 1.75, 0.95);
          }
        }
      }
      for (let i = 0; i < sProps.length; i++) {
        const sp = sProps[i];
        const key = resolvePropModelKey(sp.spriteKey || sp.kind, sp.kind);
        const scaleMul = Math.max(0.7, Math.min(1.55, Number(sp.drawScale) || 1.0));
        const rotY = key === 'wall' ? (sp.flipX ? Math.PI * 0.5 : 0) : hashSeeded(sp.x, sp.y) * Math.PI * 2;
        if (this.pushPropInstance(key, sp.x, sp.y, rotY, scaleMul)) {
          propsActive++;
        }
      }
      if (canUseStaticCache) {
        this.staticPropCacheKey = cacheKey;
        this.staticPropEndSlot = this.propBatchActiveCount;
        this.staticPropsCachedCount = propsActive;
        this.staticShadowEndSlot = this.contactShadowCount;
        if (this.contactShadowMesh && this.staticShadowEndSlot > 0) {
          const matArr = this.contactShadowMesh.instanceMatrix.array as Float32Array;
          this.staticShadowMatCache.set(matArr.subarray(0, this.staticShadowEndSlot * 16));
          if (this.contactShadowStretchAttr) {
            const stArr = this.contactShadowStretchAttr.array as Float32Array;
            this.staticShadowStretchCache.set(stArr.subarray(0, this.staticShadowEndSlot * 2));
          }
        }
      }
    }

    let destructiblesActive = 0;
    const dests = snap.destructibles || [];
    for (let i = 0; i < dests.length; i++) {
      const d = dests[i];
      if (d.active === false) continue;
      const key = resolvePropModelKey(d.spriteKey || d.kind || d.type, d.kind || d.type);
      const scaleMul = Math.max(0.75, Math.min(1.4, Number(d.drawScale) || 1.0));
      const rotY = hashSeeded(d.x * 0.3, d.y * 0.3) * Math.PI * 2;
      if (this.pushPropInstance(key, d.x, d.y, rotY, scaleMul)) {
        destructiblesActive++;
      }
    }

    let jumpPadsActive = 0;
    const pads = snap.jumpPads || [];
    for (let i = 0; i < pads.length; i++) {
      const jp = pads[i];
      const pulse = snap.reducedMotion ? 1.0 : 0.96 + 0.06 * Math.sin(t * 4.5 + i);
      if (this.pushPropInstance('jump_pad', jp.x, jp.y, t * 0.35, pulse)) {
        jumpPadsActive++;
      }
    }

    // 6. Unified Upright Champion Billboards + Auras + Bounty Crowns + Unified HP/Shield Bars
    if (this.fighterPool) {
      this.fighterPool.count = 0;
      this.fighterPool.material.uniforms.uCamRight.value.copy(_camRight);
      this.fighterPool.material.uniforms.uCamUp.value.copy(_spriteUp);
    }
    if (this.fighterBarMat) {
      this.fighterBarMat.uniforms.uCamRight.value.copy(_camRight);
      this.fighterBarMat.uniforms.uCamUp.value.copy(_camUp);
    }

    const ents = snap.entities || [];
    let fightersActive = 0;
    let auraCount = 0;
    let crownCount = 0;
    let barCount = 0;

    for (let i = 0; i < ents.length && fightersActive < POOL_CAPS.fighters; i++) {
      const e = ents[i];
      if (!e || !e.alive) continue;

      if (!e.isPlayer && !e.isSquadMate) {
        const dist = Math.hypot(e.x - playerX, e.y - playerY);
        if (dist > fogRadius + 40) continue;
      }

      if (!this.fighterPool || this.fighterPool.count >= POOL_CAPS.fighters) continue;
      const rawKey: ChampionKey =
        e.charKey === 'TIDECALLER' || e.charKey === 'SHADOW' || e.charKey === 'BERSERKER'
          ? e.charKey
          : 'BERSERKER';
      const heroIdx = rawKey === 'TIDECALLER' ? 1 : rawKey === 'SHADOW' ? 2 : 0;

      fightersActive++;
      const p3 = worldTo3D(e.x, e.y, e.z || 0);
      const hpRatio = Math.max(0, Math.min(1, (e.hp || 0) / Math.max(1, e.maxHp || 100)));
      const fAnim = computeFighterAnimState(
        {
          time: t,
          index: i,
          animState: e.animState,
          isDashing: e.isDashing,
          hitFlash: e.hitFlash,
          squashAmount: e.squashAmount,
          hpRatio,
          facingAngle: e.facingAngle || 0,
          reducedMotion: snap.reducedMotion,
        },
        _fighterAnimOut
      );

      // Boots anchored directly at ground plane y=0 (+22% larger upright hero!)
      const slotIdx = this.fighterPool.count++;
      _v3A.set(p3.x, p3.y + fAnim.bobY, p3.z);
      _quat.identity();
      _scale.set(fAnim.scaleX, fAnim.scaleY, 1);
      _mat4.compose(_v3A, _quat, _scale);
      this.fighterPool.mesh.setMatrixAt(slotIdx, _mat4);

      const grid = this.championGrids[rawKey] || { cols: 5, rows: 4 };
      const uv = computeBillboardUvOffset(rawKey, e.facingAngle || 0, e.animFrame || 0, grid.cols, grid.rows);
      this.fighterPool.uvAttr.setXYZW(slotIdx, uv.u0, uv.v0, uv.u1, uv.v1);

      const alpha = e.invisible ? 0.25 : e.inBush ? 0.55 : 1.0;
      this.fighterPool.tintAttr.setXYZW(slotIdx, fAnim.tintR, fAnim.tintG, fAnim.tintB, alpha);
      this.fighterPool.heroIdxAttr.setX(slotIdx, heroIdx);
      this.fighterPool.tiltAttr.setX(slotIdx, fAnim.tiltZ);

      // Shared directional drop shadow + base AO under fighter boots
      const sScale = Math.max(0.45, 1 - p3.y * 0.075);
      this.pushGroundContactShadow(e.x, e.y, 3.6 * sScale, 3.0 * sScale, 1.55, Math.max(0.45, 1 - p3.y * 0.06));

      // Subtle class-tinted foot ring (ember / cyan / violet) for hero clarity
      if (this.fighterAuraMesh && (e.isPlayer || e.isSquadMate || e.shieldActive || e.ultReady || fAnim.isLowHp)) {
        _v3A.set(p3.x, 0.08, p3.z);
        _euler.set(0, snap.reducedMotion ? 0 : t * (e.ultReady ? 1.8 : 0.7), 0);
        _quat.setFromEuler(_euler);
        _scale.set(fAnim.auraPulse * 1.05, 1, fAnim.auraPulse * 1.05);
        _mat4.compose(_v3A, _quat, _scale);
        this.fighterAuraMesh.setMatrixAt(auraCount, _mat4);
        if (fAnim.isLowHp && e.isPlayer) _color.setHex(0xef4444);
        else if (e.shieldActive) _color.setHex(0x38bdf8);
        else if (e.ultReady) _color.setHex(0xfbbf24);
        else if (e.isSquadMate) _color.setHex(0x34d399);
        else if (e.isPlayer) {
          if (rawKey === 'BERSERKER') _color.setHex(0xef4444);
          else if (rawKey === 'TIDECALLER') _color.setHex(0x38bdf8);
          else _color.setHex(0xa855f7);
        } else _color.setHex(0xf87171);
        this.fighterAuraMesh.setColorAt(auraCount, _color);
        auraCount++;
      }

      // Bounty crown
      if (this.fighterCrownMesh && e.hasBounty && crownCount < POOL_CAPS.crowns) {
        const cy = 6.2 + p3.y + (snap.reducedMotion ? 0 : Math.sin(t * 4) * 0.14);
        _v3A.set(p3.x, cy, p3.z);
        _euler.set(0, t * 2.1 + i, 0);
        _quat.setFromEuler(_euler);
        _scale.set(1, 1, 1);
        _mat4.compose(_v3A, _quat, _scale);
        this.fighterCrownMesh.setMatrixAt(crownCount++, _mat4);
      }

      // Unified HP + Shield Bar (above taller upright sprite)
      if (this.fighterBarMesh && this.fighterBarDataAttr) {
        _v3A.set(p3.x, 5.55 + p3.y, p3.z);
        _quat.identity();
        _scale.set(1, 1, 1);
        _mat4.compose(_v3A, _quat, _scale);
        this.fighterBarMesh.setMatrixAt(barCount, _mat4);
        const shRatio =
          (e.maxShield || 0) > 0
            ? Math.max(0, Math.min(1, (e.shield || 0) / Math.max(1, e.maxShield || 1)))
            : 0;
        const colorMode = e.isPlayer ? 0 : e.isSquadMate ? 1 : hpRatio > 0.45 ? 2 : 3;
        this.fighterBarDataAttr.setXYZW(barCount, hpRatio, shRatio, colorMode, 1.0);
        barCount++;
      }
    }

    // 7. Textured Multi-Part PBR 3D Loot Models + Rarity Light Beacons & Ground Contact Shadows
    let lootActive = 0;
    const loot = snap.loot || [];
    if (this.lootBeaconMat) {
      this.lootBeaconMat.uniforms.uTime.value = snap.reducedMotion ? 0 : t;
    }
    if (!this.lootBatchMesh && this.lootFallbackMeshes.size > 0) {
      this.lootFallbackMeshes.forEach((m) => { m.count = 0; });
    }
    for (let i = 0; i < loot.length && lootActive < POOL_CAPS.loot; i++) {
      const l = loot[i];
      if (!l || l.active === false) continue;
      const arch = resolveLootArchetype(l.type, l.kind);
      const rar = resolveLootRarityStyle(l.rarity, arch);
      const anim = computeLootAnimState(
        {
          time: t,
          index: i,
          z: l.z || 0,
          vz: l.vz || 0,
          bounceCount: l.bounceCount || 0,
          archetype: arch,
          rarity: rar,
          reducedMotion: snap.reducedMotion,
        },
        _lootAnimOut
      );

      const lx = l.x * WORLD_TO_3D_SCALE;
      const lz = l.y * WORLD_TO_3D_SCALE;
      const ly = anim.bobY + (l.z || 0) * WORLD_TO_3D_SCALE;

      _v3A.set(lx, ly, lz);
      _euler.set(anim.rotX, anim.rotY, anim.rotZ);
      _quat.setFromEuler(_euler);
      _scale.set(anim.scaleX, anim.scaleY, anim.scaleZ);
      _mat4.compose(_v3A, _quat, _scale);

      if (this.lootBatchMesh) {
        const slot = this.lootBatchSlots[lootActive];
        const geoId = this.lootBatchGeoIds[arch] ?? this.lootBatchGeoIds.gold ?? 0;
        this.lootBatchMesh.setGeometryIdAt(slot, geoId);
        this.lootBatchMesh.setMatrixAt(slot, _mat4);
        this.lootBatchMesh.setVisibleAt(slot, true);
      } else {
        const fb = this.lootFallbackMeshes.get(arch);
        if (fb && fb.count < POOL_CAPS.loot) {
          fb.setMatrixAt(fb.count++, _mat4);
        }
      }

      // Ground contact shadow anchors loot onto the moonlit terrain
      const shadowScale = Math.max(0.5, 1.0 - (l.z || 0) * 0.004);
      this.pushGroundContactShadow(l.x, l.y, 1.85 * shadowScale, 1.55 * shadowScale, 1.15, 0.72 * shadowScale);

      // Rarity beacon ring + rising vertical shimmer shaft
      if (this.lootBeaconMesh && this.lootBeaconDataAttr) {
        _v3A.set(lx, 0.02, lz);
        _quat.identity();
        _scale.set(1, 1, 1);
        _mat4.compose(_v3A, _quat, _scale);
        this.lootBeaconMesh.setMatrixAt(lootActive, _mat4);
        _lootBeaconColor.setHex(rar.hex);
        this.lootBeaconMesh.setColorAt(lootActive, _lootBeaconColor);
        this.lootBeaconDataAttr.setXYZW(
          lootActive,
          anim.beaconHeight,
          anim.beaconOpacity,
          anim.ringOpacity,
          anim.beaconRadius
        );
      }
      lootActive++;
    }
    if (this.lootBatchMesh) {
      for (let i = lootActive; i < this.lootBatchPrevCount; i++) {
        this.lootBatchMesh.setVisibleAt(this.lootBatchSlots[i], false);
      }
      this.lootBatchPrevCount = lootActive;
    } else if (this.lootFallbackMeshes.size > 0) {
      this.lootFallbackMeshes.forEach((m) => {
        if (m.count > 0) m.instanceMatrix.needsUpdate = true;
      });
    }
    if (this.lootBeaconMesh && this.lootBeaconDataAttr) {
      this.lootBeaconMesh.count = lootActive;
      if (lootActive > 0) {
        this.lootBeaconMesh.instanceMatrix.needsUpdate = true;
        this.lootBeaconDataAttr.needsUpdate = true;
        if (this.lootBeaconMesh.instanceColor) this.lootBeaconMesh.instanceColor.needsUpdate = true;
      }
    }

    // Commit prop & contact shadow buffers now that fighter + loot shadows have been pushed too
    this.commitPropInstanceCounts();

    if (this.fighterPool) {
      this.fighterPool.mesh.count = this.fighterPool.count;
      if (this.fighterPool.count > 0) {
        this.fighterPool.mesh.instanceMatrix.needsUpdate = true;
        this.fighterPool.uvAttr.needsUpdate = true;
        this.fighterPool.tintAttr.needsUpdate = true;
        this.fighterPool.heroIdxAttr.needsUpdate = true;
        this.fighterPool.tiltAttr.needsUpdate = true;
      }
    }
    if (this.fighterAuraMesh) {
      this.fighterAuraMesh.count = auraCount;
      if (auraCount > 0) {
        this.fighterAuraMesh.instanceMatrix.needsUpdate = true;
        if (this.fighterAuraMesh.instanceColor) this.fighterAuraMesh.instanceColor.needsUpdate = true;
      }
    }
    if (this.fighterCrownMesh) {
      this.fighterCrownMesh.count = crownCount;
      if (crownCount > 0) this.fighterCrownMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.fighterBarMesh && this.fighterBarDataAttr) {
      this.fighterBarMesh.count = barCount;
      if (barCount > 0) {
        this.fighterBarMesh.instanceMatrix.needsUpdate = true;
        this.fighterBarDataAttr.needsUpdate = true;
      }
    }

    // 8. Projectiles (velocity-aligned stretched glowing energy bolts with subtle harmonic pulse)
    let projectilesActive = 0;
    if (this.projectileMesh) {
      const projs = snap.projectiles || [];
      for (let i = 0; i < projs.length && projectilesActive < POOL_CAPS.projectiles; i++) {
        const pr = projs[i];
        if (!pr || pr.active === false) continue;
        const rad = Math.max(0.45, Math.min(1.65, (pr.radius || 10) * WORLD_TO_3D_SCALE * 1.25));
        const vx = pr.vx || 0;
        const vy = pr.vy || 0;
        const speedSq = vx * vx + vy * vy;
        const pulse = snap.reducedMotion ? 1.0 : 0.94 + 0.14 * Math.sin(t * 22.0 + i * 1.7);
        _v3A.set(pr.x * WORLD_TO_3D_SCALE, 1.65 + (pr.z || 0) * WORLD_TO_3D_SCALE, pr.y * WORLD_TO_3D_SCALE);
        if (speedSq > 1e-2) {
          _euler.set(0, -Math.atan2(vy, vx), 0);
          _quat.setFromEuler(_euler);
          _scale.set(rad * 2.15 * pulse, rad * 0.72, rad * 0.72);
        } else {
          _quat.identity();
          _scale.set(rad * pulse, rad * pulse, rad * pulse);
        }
        _mat4.compose(_v3A, _quat, _scale);
        this.projectileMesh.setMatrixAt(projectilesActive, _mat4);
        _color.set(pr.color || '#38bdf8').multiplyScalar(1.25);
        this.projectileMesh.setColorAt(projectilesActive, _color);
        projectilesActive++;
      }
      this.projectileMesh.count = projectilesActive;
      if (projectilesActive > 0) {
        this.projectileMesh.instanceMatrix.needsUpdate = true;
        if (this.projectileMesh.instanceColor) this.projectileMesh.instanceColor.needsUpdate = true;
      }
    }

    // 9. Particles (faceted tumbling sparks with ember buoyancy & alpha-eased scale)
    let particlesActive = 0;
    if (this.particleMesh) {
      const parts = snap.particles || [];
      for (let i = 0; i < parts.length && particlesActive < POOL_CAPS.particles; i++) {
        const pt = parts[i];
        if (!pt || pt.active === false) continue;
        const alpha = Math.max(0, Math.min(1, pt.alpha ?? 1));
        if (alpha <= 0.02) continue;
        const ease = alpha * (2.0 - alpha);
        const s = Math.max(0.18, Math.min(1.65, (pt.size || 5) * WORLD_TO_3D_SCALE * (0.45 + ease * 1.12)));
        const lift = snap.reducedMotion ? 0 : (1.0 - alpha) * 0.78;
        _v3A.set(pt.x * WORLD_TO_3D_SCALE, 0.9 + (pt.z || 0) * WORLD_TO_3D_SCALE + lift, pt.y * WORLD_TO_3D_SCALE);
        if (snap.reducedMotion) {
          _quat.identity();
        } else {
          _euler.set(t * 4.4 + i * 1.1, t * 5.2 + i * 0.7, i * 0.9);
          _quat.setFromEuler(_euler);
        }
        _scale.set(s, s * 1.24, s);
        _mat4.compose(_v3A, _quat, _scale);
        this.particleMesh.setMatrixAt(particlesActive, _mat4);
        _color.set(pt.color || '#fde047').multiplyScalar(0.82 + ease * 0.78);
        this.particleMesh.setColorAt(particlesActive, _color);
        particlesActive++;
      }
      this.particleMesh.count = particlesActive;
      if (particlesActive > 0) {
        this.particleMesh.instanceMatrix.needsUpdate = true;
        if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
      }
    }

    this.telemetry.fightersActive = fightersActive;
    this.telemetry.propsActive = propsActive;
    this.telemetry.destructiblesActive = destructiblesActive;
    this.telemetry.jumpPadsActive = jumpPadsActive;
    this.telemetry.lootActive = lootActive;
    this.telemetry.projectilesActive = projectilesActive;
    this.telemetry.particlesActive = particlesActive;

    this.renderer.render(this.scene, this.camera);

    this.telemetry.drawCalls = this.renderer.info.render.calls;
    if (this.moonlitGround) {
      const dc = this.moonlitGround.getActiveCounts();
      this.telemetry.grassActive = dc.grass;
      this.telemetry.crystalsActive = dc.crystal;
      this.telemetry.mushroomsActive = dc.mushroom;
      this.telemetry.rubbleActive = dc.rubble;
      this.telemetry.curbsActive = dc.curbs;
      this.telemetry.dressingRebuilds = this.moonlitGround.getRebuildCount();
    }
    return true;
  }

  public dispose(): void {
    this.ready = false;
    if (this.canvas) {
      if (this.handleLostBound) this.canvas.removeEventListener('webglcontextlost', this.handleLostBound);
      if (this.handleRestoredBound) this.canvas.removeEventListener('webglcontextrestored', this.handleRestoredBound);
    }
    this.handleLostBound = null;
    this.handleRestoredBound = null;

    if (this.moonlitGround) {
      this.moonlitGround.dispose();
      this.moonlitGround = null;
    }

    if (this.propBatchMesh) {
      this.propBatchMesh.dispose();
      this.propBatchMesh = null;
    }
    if (this.propBatchMat) {
      this.propBatchMat.dispose();
      this.propBatchMat = null;
    }
    this.propBatchGeoIds = {};
    this.propBatchSlots = [];
    this.propBatchActiveCount = 0;
    this.propBatchPrevCount = 0;

    this.propEntries.forEach((e) => this.disposePropEntry(e));
    this.propEntries.clear();

    if (this.worldGroup) {
      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposedMats = new Set<THREE.Material>();
      this.worldGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh & THREE.LineLoop;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        const mat = mesh.material;
        if (Array.isArray(mat)) {
          for (const m of mat) {
            if (m && !disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        } else if (mat && !disposedMats.has(mat)) {
          disposedMats.add(mat);
          mat.dispose();
        }
      });
      if (this.scene) this.scene.remove(this.worldGroup);
      this.worldGroup = null;
    }

    if (this.shadowTex) { this.shadowTex.dispose(); this.shadowTex = null; }
    if (this.auraTex) { this.auraTex.dispose(); this.auraTex = null; }
    if (this.glowTex) { this.glowTex.dispose(); this.glowTex = null; }
    if (this.fallbackFighterTex) { this.fallbackFighterTex.dispose(); this.fallbackFighterTex = null; }
    Object.values(this.championTextures).forEach((t) => t.dispose());
    this.championTextures = {};
    this.championSources = {};
    if (this.envRT) { this.envRT.dispose(); this.envRT = null; }

    this.fighterPool = null;
    this.fighterAuraMesh = null;
    this.fighterCrownMesh = null;
    this.fighterBarMesh = null;
    this.fighterBarMat = null;
    this.fighterBarDataAttr = null;
    this.cloudBaseOffsets = [];
    this.cloudsMesh = null;
    this.shadowCatcherMesh = null;
    this.sunLight = null;
    this.sanctuaryDaisMesh = null;
    this.islandCliffMesh = null;
    this.borderWardMesh = null;
    this.pathsMesh = null;
    this.stormWallMesh = null;
    this.stormWallMat = null;
    this.propModelsGroup = null;
    this.fightersGroup = null;
    if (this.lootBatchMesh) {
      this.lootBatchMesh.dispose();
      this.lootBatchMesh = null;
    }
    if (this.lootBatchMat) {
      this.lootBatchMat.dispose();
      this.lootBatchMat = null;
    }
    if (this.lootPbrTex) {
      this.lootPbrTex.albedoMap.dispose();
      this.lootPbrTex.roughnessMap.dispose();
      this.lootPbrTex.bumpMap.dispose();
      this.lootPbrTex = null;
    }
    this.lootBatchGeoIds = {};
    this.lootBatchSlots = [];
    this.lootBatchPrevCount = 0;
    this.lootFallbackMeshes.clear();
    this.lootBeaconMesh = null;
    this.lootBeaconMat = null;
    this.lootBeaconDataAttr = null;
    this.projectileMesh = null;
    this.particleMesh = null;
    this.contactShadowMesh = null;
    this.contactShadowStretchAttr = null;
    this.contactShadowCount = 0;
    this.staticPropCacheKey = '';
    this.staticPropEndSlot = 0;
    this.staticPropsCachedCount = 0;
    this.staticShadowEndSlot = 0;
    this.staticShadowMatCache.fill(0);
    this.staticShadowStretchCache.fill(0);
    this.lastPathsCount = -1;
    this.lastGroundBuildToken = '';
    this.lastViewW = -1;
    this.lastViewH = -1;
    this.lastFocalOffsetY = 0;
    this.supportsMultiDraw = false;
    this.glbLoadStarted = false;
    this.glbLoadedCount = 0;
    this.telemetry.glbModelsLoaded = 0;
    this.telemetry.drawCalls = 0;
    this.telemetry.grassActive = 0;
    this.telemetry.crystalsActive = 0;
    this.telemetry.mushroomsActive = 0;
    this.telemetry.rubbleActive = 0;
    this.telemetry.curbsActive = 0;
    this.telemetry.dressingRebuilds = 0;

    if (this.scene) {
      for (const pt of this.pooledPointLights) {
        this.scene.remove(pt);
        pt.dispose();
      }
    }
    this.pooledPointLights = [];
    this.pooledPointLightIntensities.fill(0);
    this.dynamicLightCandidates = [];
    this.dynamicLightBestIndices.fill(-1);
    this.dynamicLightBestScores.fill(-1);
    this.lastLightFrameTime = 0;

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.canvas = null;
  }
}

export const sharedThreeRenderer = new ThreeWorldRenderer();

if (typeof window !== 'undefined') {
  const win = window as unknown as Record<string, unknown>;
  win.__AR_THREE_RENDERER__ = sharedThreeRenderer;
  win.__arcane3dStats = () => sharedThreeRenderer.logDrawCallStats();
}
