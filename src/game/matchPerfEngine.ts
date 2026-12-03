/**
 * Arcane Royale — 60 FPS Mobile Match Performance Engine
 *
 * Pure, zero-GC HTML5 2D Canvas performance utilities:
 *   1. Fixed-Cell Spatial Hash Grid (`SpatialHashGrid`) with 3x3 neighborhood &
 *      bounds queries using integer cell keys and stamp-based deduplication
 *      (zero string keys, zero `.filter()`/`.map()`/`.sort()` allocations).
 *   2. Adaptive Resolution / Frame-Time Guard (`AdaptiveResolutionGuard`) that
 *      steps internal canvas resolution scale down to 0.85x if average frame
 *      time stays above 26ms (< 38 FPS) for 2 continuous seconds after match start.
 *   3. Staggered 4-Frame Bucket Scheduler for distant bots (> 750u) with dt * 4.
 *   4. Pre-Squashed Floor Tile Cache specs (256x184) & Minimap Backdrop cap (<= 320x320).
 *   5. Pre-Baked 512x512 Radial Fog-of-War Vignette helper aligned to exact 520u vision.
 *   6. Overhead Nameplate Offscreen Cache key generator & FPS/ms diagnostic formatter.
 */

export const SPATIAL_HASH_CELL_SIZE = 320;
export const BIOME_TILE_SQUASHED_WIDTH = 256;
export const BIOME_TILE_SQUASHED_HEIGHT = 184; // Math.round(256 * 0.72)
export const MINIMAP_BACKDROP_MAX_SIZE = 320;
export const FOG_VIGNETTE_CACHE_SIZE = 512;
export const FOG_VIGNETTE_CLEAR_RATIO = 0.56;
export const WORLD_VISION_RADIUS = 520;
export const REVERSE_TILT_Y = 0.72;

export const DISTANT_BOT_STAGGER_DIST = 750;
export const DISTANT_BOT_STAGGER_DIST_SQ = DISTANT_BOT_STAGGER_DIST * DISTANT_BOT_STAGGER_DIST;
export const DISTANT_BOT_BUCKETS = 4;

export const ADAPTIVE_RES_SLOW_FRAME_MS = 26;
export const ADAPTIVE_RES_SUSTAIN_SEC = 2.0;
export const ADAPTIVE_RES_DEGRADED_SCALE = 0.85;
export const ADAPTIVE_RES_DEFAULT_SCALE = 1.0;

export interface SpatialHashItem {
  __shId?: number;
}

/**
 * Fixed-cell 2D spatial hash grid supporting point+radius and AABB rect items.
 * Queries populate caller-owned scratch arrays with zero heap allocations.
 */
export class SpatialHashGrid<T extends object> {
  public readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<number, T[]>();
  private readonly itemIds = new WeakMap<T, number>();
  private stampTable = new Uint32Array(256);
  private nextItemId = 1;
  private currentStamp = 1;
  private totalItems = 0;

  constructor(cellSize = SPATIAL_HASH_CELL_SIZE) {
    this.cellSize = Math.max(32, Math.floor(cellSize));
    this.invCellSize = 1 / this.cellSize;
  }

  private encodeKey(cx: number, cy: number): number {
    // Supports cell coordinates in [-32768, 32767] without string allocation
    return ((cx + 32768) << 16) | ((cy + 32768) & 0xffff);
  }

  private getOrAssignItemId(item: T): number {
    let id = this.itemIds.get(item);
    if (id === undefined) {
      id = this.nextItemId++;
      this.itemIds.set(item, id);
      if (id >= this.stampTable.length) {
        const grown = new Uint32Array(this.stampTable.length * 2);
        grown.set(this.stampTable);
        this.stampTable = grown;
      }
    }
    return id;
  }

  private bumpStamp(): number {
    this.currentStamp += 1;
    if (this.currentStamp >= 0xfffffffe) {
      this.stampTable.fill(0);
      this.currentStamp = 1;
    }
    return this.currentStamp;
  }

  public clear(): void {
    this.cells.clear();
    this.totalItems = 0;
  }

  public getItemCount(): number {
    return this.totalItems;
  }

  public getCellCount(): number {
    return this.cells.size;
  }

  public insertCircle(item: T, x: number, y: number, radius: number): void {
    const r = Math.max(0, radius || 0);
    this.insertRect(item, x - r, y - r, r * 2, r * 2);
  }

  public insertRect(item: T, x: number, y: number, w: number, h: number): void {
    this.getOrAssignItemId(item);
    const minCx = Math.floor(x * this.invCellSize);
    const maxCx = Math.floor((x + Math.max(0, w)) * this.invCellSize);
    const minCy = Math.floor(y * this.invCellSize);
    const maxCy = Math.floor((y + Math.max(0, h)) * this.invCellSize);

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.encodeKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(item);
      }
    }
    this.totalItems += 1;
  }

  /**
   * Queries ONLY the 3x3 cell neighborhood around `(x, y)` into `outBuffer`.
   * Deduplicates multi-cell items in O(1) using an integer stamp table (zero allocations).
   */
  public query3x3(x: number, y: number, outBuffer: T[]): number {
    outBuffer.length = 0;
    const centerCx = Math.floor(x * this.invCellSize);
    const centerCy = Math.floor(y * this.invCellSize);
    const stamp = this.bumpStamp();

    for (let dy = -1; dy <= 1; dy++) {
      const cy = centerCy + dy;
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.cells.get(this.encodeKey(centerCx + dx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          const id = this.itemIds.get(item);
          if (id === undefined || this.stampTable[id] === stamp) continue;
          this.stampTable[id] = stamp;
          outBuffer.push(item);
        }
      }
    }
    return outBuffer.length;
  }

  /**
   * Queries all cells intersecting the AABB `[minX..maxX, minY..maxY]` into `outBuffer`.
   * Ideal for viewport frustum culling and swept projectile segments.
   */
  public queryBounds(minX: number, minY: number, maxX: number, maxY: number, outBuffer: T[]): number {
    outBuffer.length = 0;
    const minCx = Math.floor(minX * this.invCellSize);
    const maxCx = Math.floor(maxX * this.invCellSize);
    const minCy = Math.floor(minY * this.invCellSize);
    const maxCy = Math.floor(maxY * this.invCellSize);
    const stamp = this.bumpStamp();

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.cells.get(this.encodeKey(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          const id = this.itemIds.get(item);
          if (id === undefined || this.stampTable[id] === stamp) continue;
          this.stampTable[id] = stamp;
          outBuffer.push(item);
        }
      }
    }
    return outBuffer.length;
  }
}

export interface AdaptiveResolutionSnapshot {
  scale: number;
  changed: boolean;
  avgFrameMs: number;
  consecutiveSlowSec: number;
  degraded: boolean;
}

export interface AdaptiveResolutionOptions {
  slowFrameThresholdMs?: number;
  sustainSeconds?: number;
  degradedScale?: number;
  smoothingAlpha?: number;
}

/**
 * Automatic frame-time guard: if rolling average frame time remains above 26ms
 * (< 38 FPS) for 2.0 continuous seconds during an active match, automatically
 * steps internal canvas resolution scale down from 1.0 to 0.85 without changing
 * CSS dimensions or touch/pointer coordinates.
 */
export class AdaptiveResolutionGuard {
  public readonly slowFrameThresholdMs: number;
  public readonly sustainSeconds: number;
  public readonly degradedScale: number;
  private readonly smoothingAlpha: number;

  private scale = ADAPTIVE_RES_DEFAULT_SCALE;
  private avgFrameMs = 16.0;
  private consecutiveSlowSec = 0;
  private sampleCount = 0;

  constructor(options: AdaptiveResolutionOptions = {}) {
    this.slowFrameThresholdMs = options.slowFrameThresholdMs ?? ADAPTIVE_RES_SLOW_FRAME_MS;
    this.sustainSeconds = options.sustainSeconds ?? ADAPTIVE_RES_SUSTAIN_SEC;
    this.degradedScale = options.degradedScale ?? ADAPTIVE_RES_DEGRADED_SCALE;
    this.smoothingAlpha = options.smoothingAlpha ?? 0.14;
  }

  public reset(): void {
    this.scale = ADAPTIVE_RES_DEFAULT_SCALE;
    this.avgFrameMs = 16.0;
    this.consecutiveSlowSec = 0;
    this.sampleCount = 0;
  }

  public getScale(): number {
    return this.scale;
  }

  public getAvgFrameMs(): number {
    return this.avgFrameMs;
  }

  public recordFrame(
    frameTimeMs: number,
    deltaSec: number,
    isActiveMatch: boolean
  ): AdaptiveResolutionSnapshot {
    const clampedMs = Number.isFinite(frameTimeMs) ? Math.max(0.5, Math.min(200, frameTimeMs)) : 16;
    const clampedDt = Number.isFinite(deltaSec) ? Math.max(0, Math.min(0.1, deltaSec)) : 0;

    if (this.sampleCount === 0) {
      this.avgFrameMs = clampedMs;
    } else {
      this.avgFrameMs += (clampedMs - this.avgFrameMs) * this.smoothingAlpha;
    }
    this.sampleCount += 1;

    let changed = false;
    if (!isActiveMatch) {
      this.consecutiveSlowSec = 0;
    } else if (this.scale > this.degradedScale) {
      if (this.avgFrameMs > this.slowFrameThresholdMs) {
        this.consecutiveSlowSec += clampedDt;
        if (this.consecutiveSlowSec >= this.sustainSeconds) {
          this.scale = this.degradedScale;
          this.consecutiveSlowSec = 0;
          changed = true;
        }
      } else {
        // Reset continuous slow timer as soon as average drops back to <= 26ms
        this.consecutiveSlowSec = 0;
      }
    }

    return {
      scale: this.scale,
      changed,
      avgFrameMs: this.avgFrameMs,
      consecutiveSlowSec: this.consecutiveSlowSec,
      degraded: this.scale < ADAPTIVE_RES_DEFAULT_SCALE - 0.001,
    };
  }
}

export interface StaggeredBotSchedule {
  isDistant: boolean;
  shouldTick: boolean;
  effectiveDt: number;
}

/**
 * Staggers non-visible / distant bot AI decisions (`distance > 750u`) across
 * 4-frame buckets (`botIndex % 4 === frameTick % 4`) with `dt * 4`, while
 * keeping nearby combat bots (`<= 750u`) at full 60Hz responsiveness.
 */
export function evaluateStaggeredBotSchedule(
  botX: number,
  botY: number,
  refX: number,
  refY: number,
  botIndex: number,
  frameTick: number,
  deltaTime: number,
  distantRadius = DISTANT_BOT_STAGGER_DIST
): StaggeredBotSchedule {
  const dx = botX - refX;
  const dy = botY - refY;
  const distSq = dx * dx + dy * dy;
  const threshSq = distantRadius * distantRadius;

  if (distSq <= threshSq) {
    return {
      isDistant: false,
      shouldTick: true,
      effectiveDt: deltaTime,
    };
  }

  const bucket = ((botIndex % DISTANT_BOT_BUCKETS) + DISTANT_BOT_BUCKETS) % DISTANT_BOT_BUCKETS;
  const activeBucket = ((frameTick % DISTANT_BOT_BUCKETS) + DISTANT_BOT_BUCKETS) % DISTANT_BOT_BUCKETS;
  const shouldTick = bucket === activeBucket;
  return {
    isDistant: true,
    shouldTick,
    effectiveDt: shouldTick ? deltaTime * DISTANT_BOT_BUCKETS : 0,
  };
}

export interface FogVignetteDrawRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes the screen-space destination rectangle for drawing a pre-baked
 * 512x512 radial fog-of-war vignette sprite so its inner clear radius aligns
 * exactly with the `520u` world vision boundary under the `0.72` camera tilt.
 */
export function computeFogVignetteDrawRect(
  focalX: number,
  focalY: number,
  visionRadiusWorld = WORLD_VISION_RADIUS,
  cameraZoom = 1,
  tiltYScale = REVERSE_TILT_Y,
  clearRadiusNorm = FOG_VIGNETTE_CLEAR_RATIO
): FogVignetteDrawRect {
  const safeZoom = Math.max(0.1, cameraZoom);
  const safeNorm = Math.max(0.15, Math.min(0.9, clearRadiusNorm));
  const halfW = (visionRadiusWorld * safeZoom) / safeNorm;
  const halfH = (visionRadiusWorld * safeZoom * tiltYScale) / safeNorm;
  return {
    x: focalX - halfW,
    y: focalY - halfH,
    width: halfW * 2,
    height: halfH * 2,
  };
}

/**
 * Pre-bakes a single 512x512 radial fog-of-war vignette canvas ONCE at boot
 * (replaces per-frame `destination-out` or `createRadialGradient` passes).
 */
export function bakeRadialFogVignetteCanvas(
  kind: 'VISION' | 'SNOWSTORM' | 'FOREST_RAIN' | 'DUST' = 'VISION',
  size = FOG_VIGNETTE_CACHE_SIZE
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const dim = Math.max(128, Math.min(512, Math.round(size)));
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = dim * 0.5;
  const clearR = half * (kind === 'VISION' ? FOG_VIGNETTE_CLEAR_RATIO : 0.34);
  const grad = ctx.createRadialGradient(half, half, clearR * 0.88, half, half, half);

  if (kind === 'SNOWSTORM') {
    grad.addColorStop(0, 'rgba(226, 240, 255, 0)');
    grad.addColorStop(0.42, 'rgba(203, 225, 248, 0.34)');
    grad.addColorStop(1, 'rgba(186, 214, 245, 0.80)');
  } else if (kind === 'FOREST_RAIN') {
    grad.addColorStop(0, 'rgba(10, 25, 47, 0)');
    grad.addColorStop(1, 'rgba(8, 20, 38, 0.34)');
  } else if (kind === 'DUST') {
    grad.addColorStop(0, 'rgba(28, 25, 23, 0)');
    grad.addColorStop(1, 'rgba(28, 25, 23, 0.52)');
  } else {
    // 520u Vision Boundary Fog Shroud (transparent inside 520u, soft dark veil outside)
    grad.addColorStop(0, 'rgba(5, 8, 20, 0)');
    grad.addColorStop(0.18, 'rgba(15, 23, 42, 0.24)');
    grad.addColorStop(0.55, 'rgba(8, 13, 28, 0.56)');
    grad.addColorStop(1, 'rgba(5, 8, 20, 0.78)');
  }

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, dim, dim);
  return canvas;
}

/**
 * Pre-scales and pre-squashes a floor tile image ONCE at boot into a 256x184
 * offscreen canvas (matching the 0.72 camera pitch and saving 28% mobile VRAM).
 */
export function createSquashedBiomeTileCanvas(
  img: HTMLImageElement | HTMLCanvasElement,
  width = BIOME_TILE_SQUASHED_WIDTH,
  height = BIOME_TILE_SQUASHED_HEIGHT
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const srcW = (img as HTMLImageElement).naturalWidth || img.width || 0;
  const srcH = (img as HTMLImageElement).naturalHeight || img.height || 0;
  if (srcW < 16 || srcH < 16) return null;
  const targetW = Math.max(64, Math.min(256, Math.round(width)));
  const targetH = Math.max(48, Math.min(256, Math.round(height)));
  const off = document.createElement('canvas');
  off.width = targetW;
  off.height = targetH;
  const octx = off.getContext('2d', { alpha: false });
  if (!octx) return null;
  octx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in octx) {
    octx.imageSmoothingQuality = 'high';
  }
  octx.drawImage(img, 0, 0, srcW, srcH, 0, 0, targetW, targetH);
  return off;
}

export interface NameplateCacheInput {
  hp: number;
  maxHp: number;
  shield: number;
  trailHp: number;
  level: number;
  name: string;
  role: string;
  charKey: string;
  isPlayer: boolean;
  isBounty: boolean;
  isPinged: boolean;
  primedElement: string | null;
  antiHeal: boolean;
  isCompact: boolean;
}

/**
 * Builds a compact state key for an entity's offscreen overhead nameplate cache.
 * The nameplate canvas only re-renders when this key changes (zero per-frame fillText!).
 */
export function computeNameplateCacheKey(input: NameplateCacheInput): string {
  const hpQ = Math.round(Math.max(0, input.hp));
  const maxHpQ = Math.max(1, Math.round(input.maxHp));
  const shQ = Math.round(Math.max(0, input.shield));
  const trQ = Math.round(Math.max(0, input.trailHp));
  const flags =
    (input.isPlayer ? 1 : 0) |
    (input.isBounty ? 2 : 0) |
    (input.isPinged ? 4 : 0) |
    (input.antiHeal ? 8 : 0) |
    (input.isCompact ? 16 : 0);
  return `${hpQ}/${maxHpQ}|${shQ}|${trQ}|${input.level}|${input.charKey}|${input.primedElement || ''}|${flags}|${input.name}|${input.role}`;
}

export interface FpsDiagnosticDisplay {
  label: string;
  color: string;
  fps: number;
  frameMs: number;
}

/**
 * Formats live FPS + frame time in milliseconds (e.g. `60 FPS · 9ms`)
 * with clear color thresholds for 16.6ms (60 FPS) and 26ms (adaptive guard).
 */
export function formatFpsDiagnostics(fps: number, avgFrameMs: number): FpsDiagnosticDisplay {
  const safeFps = Math.max(0, Math.min(240, Math.round(Number.isFinite(fps) ? fps : 0)));
  const safeMs = Math.max(1, Math.min(999, Math.round(Number.isFinite(avgFrameMs) ? avgFrameMs : 16)));
  const color = safeMs <= 16 ? '#4ade80' : safeMs <= 26 ? '#fbbf24' : '#fb7185';
  return {
    label: `${safeFps} FPS · ${safeMs}ms`,
    color,
    fps: safeFps,
    frameMs: safeMs,
  };
}

// ============================================================================
// WINDOW BRIDGE FOR ARCANE ROYALE ENGINE (index.html)
// ============================================================================
export const MatchPerfBridge = {
  SPATIAL_HASH_CELL_SIZE,
  BIOME_TILE_SQUASHED_WIDTH,
  BIOME_TILE_SQUASHED_HEIGHT,
  MINIMAP_BACKDROP_MAX_SIZE,
  FOG_VIGNETTE_CACHE_SIZE,
  FOG_VIGNETTE_CLEAR_RATIO,
  DISTANT_BOT_STAGGER_DIST,
  DISTANT_BOT_BUCKETS,
  ADAPTIVE_RES_SLOW_FRAME_MS,
  ADAPTIVE_RES_SUSTAIN_SEC,
  ADAPTIVE_RES_DEGRADED_SCALE,
  SpatialHashGrid,
  AdaptiveResolutionGuard,
  evaluateStaggeredBotSchedule,
  computeFogVignetteDrawRect,
  bakeRadialFogVignetteCanvas,
  createSquashedBiomeTileCanvas,
  computeNameplateCacheKey,
  formatFpsDiagnostics,
};

if (typeof window !== 'undefined') {
  (window as unknown as { __AR_MATCH_PERF__?: typeof MatchPerfBridge }).__AR_MATCH_PERF__ = MatchPerfBridge;
  window.dispatchEvent(new CustomEvent('ar:match-perf-ready', { detail: MatchPerfBridge }));
}
