import {
  Application,
  Container,
  Graphics,
  Rectangle,
  Sprite,
  Texture,
  TilingSprite,
} from 'pixi.js';
import {
  TILT_Y_SCALE,
  createProceduralBiomeTiles,
  createProceduralPropSprites,
  screenToWorld25D,
  worldToScreen25D,
  computeShadowMetricsForZ,
} from './island25d.ts';

export { TILT_Y_SCALE, screenToWorld25D, worldToScreen25D };

export const FRUSTUM_CULL_MARGIN = 120;
export const FOG_VISION_RADIUS = 520;
export const SHEET_DRAW_SIZE = 74;

export type RendererMode = 'GL' | 'C2D';

export type PoolTelemetry = {
  fightersActive: number;
  fightersMax: number;
  shadowsActive: number;
  crownsActive: number;
  nameplatesActive: number;
  propsActive: number;
  propsMax: number;
  destructiblesActive: number;
  destructiblesMax: number;
  lootActive: number;
  lootMax: number;
  projectilesActive: number;
  projectilesMax: number;
  vfxActive: number;
  vfxMax: number;
  groundFxActive: number;
  groundFxMax: number;
};

export const POOL_LIMITS = Object.freeze({
  fighters: 50,
  props: 160,
  destructibles: 48,
  loot: 80,
  projectiles: 120,
  vfx: 220,
  groundFx: 64,
});

export function createEmptyPoolTelemetry(): PoolTelemetry {
  return {
    fightersActive: 0,
    fightersMax: POOL_LIMITS.fighters,
    shadowsActive: 0,
    crownsActive: 0,
    nameplatesActive: 0,
    propsActive: 0,
    propsMax: POOL_LIMITS.props,
    destructiblesActive: 0,
    destructiblesMax: POOL_LIMITS.destructibles,
    lootActive: 0,
    lootMax: POOL_LIMITS.loot,
    projectilesActive: 0,
    projectilesMax: POOL_LIMITS.projectiles,
    vfxActive: 0,
    vfxMax: POOL_LIMITS.vfx,
    groundFxActive: 0,
    groundFxMax: POOL_LIMITS.groundFx,
  };
}

/**
 * Resolution cap strictly enforcing mobile 4 GB RAM Chrome thermal/memory headroom:
 * Low = 1.0, Medium = 1.25, High <= 1.5.
 */
export function getTargetDprForQuality(quality: string, deviceDpr = 1): number {
  const safeDpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  const q = String(quality || 'high').toLowerCase();
  if (q === 'low') return 1.0;
  if (q === 'medium') return Math.min(safeDpr, 1.25);
  return Math.min(safeDpr, 1.5);
}

export type ProjectedEntityResult = {
  visible: boolean;
  worldX: number;
  worldY: number;
  screenX: number;
  screenY: number;
  footY: number;
  zIndex: number;
  shadowScale: number;
  shadowAlpha: number;
};

/**
 * Pure frustum culling (120u margin) + exact 0.72 oblique tilt projection.
 */
export function cullAndProjectEntity25D(
  x: number,
  y: number,
  zHeight: number,
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number,
  margin: number = FRUSTUM_CULL_MARGIN,
  extraRadius: number = 0
): ProjectedEntityResult {
  const pad = Math.max(0, margin) + Math.max(0, extraRadius);
  const visible =
    x >= viewLeft - pad &&
    x <= viewRight + pad &&
    y >= viewTop - pad &&
    y <= viewBottom + pad;
  const footY = y * TILT_Y_SCALE;
  const screenY = footY - Math.max(0, zHeight || 0);
  const shadow = computeShadowMetricsForZ(Math.max(0, zHeight || 0));
  return {
    visible,
    worldX: x,
    worldY: y,
    screenX: x,
    screenY,
    footY,
    zIndex: Math.round(footY),
    shadowScale: shadow.scale,
    shadowAlpha: shadow.alpha,
  };
}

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

export type PixiFrameAssets = {
  biomeTiles?: Record<string, HTMLCanvasElement | HTMLImageElement | null>;
  propSprites?: Record<string, HTMLCanvasElement | null>;
  championSheets?: Record<string, HTMLImageElement | HTMLCanvasElement | null>;
  championGrids?: Record<string, { cols: number; rows: number }>;
  fogCanvas?: HTMLCanvasElement | null;
};

export type PixiWorldSnapshot = {
  time: number;
  arenaWidth: number;
  arenaHeight: number;
  viewportWidth: number;
  viewportHeight: number;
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
    x: number;
    y: number;
    w?: number;
    h?: number;
    height?: number;
    radius?: number;
    biome?: string;
  }>;
  destructibles: Array<{
    active?: boolean;
    kind?: string;
    type?: string;
    x: number;
    y: number;
    hp?: number;
    maxHp?: number;
    radius?: number;
    hitFlash?: number;
  }>;
  jumpPads?: Array<{ x: number; y: number; radius?: number; cooldown?: number }>;
  loot: Array<{
    active?: boolean;
    x: number;
    y: number;
    z?: number;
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
    maxLife?: number;
    color?: string;
    kind?: string;
  }>;
  groundEffects?: Array<{
    x: number;
    y: number;
    radius: number;
    color: string;
    alpha?: number;
    ring?: boolean;
  }>;
  vfxRings?: Array<{
    x: number;
    y: number;
    radius: number;
    color: string;
    alpha?: number;
    rotation?: number;
    kind?: string;
  }>;
};

type FighterPoolSlot = {
  sprite: Sprite;
  shadow: Sprite;
  aura: Sprite;
  crown: Sprite;
  barBg: Graphics;
  barFill: Graphics;
  shieldFill: Graphics;
  hpRatio: number;
  shieldRatio: number;
  lastBarColor: number;
};

function parseColorHex(raw: string | undefined, fallback = 0x38bdf8): number {
  if (!raw || typeof raw !== 'string') return fallback;
  const s = raw.trim();
  if (s.startsWith('#')) {
    const clean = s.slice(1);
    if (clean.length === 3) {
      const r = clean[0] + clean[0];
      const g = clean[1] + clean[1];
      const b = clean[2] + clean[2];
      const n = parseInt(r + g + b, 16);
      return Number.isFinite(n) ? n : fallback;
    }
    const n = parseInt(clean.slice(0, 6), 16);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function bakeSkyGradientTexture(): Texture {
  const c = makeCanvas(4, 256);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#071124');
    g.addColorStop(0.55, '#102544');
    g.addColorStop(1, '#1a3a61');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 4, 256);
  }
  return Texture.from(c);
}

function bakeCloudTileTexture(): Texture {
  const c = makeCanvas(512, 320);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 512, 320);
    ctx.fillStyle = 'rgba(186, 220, 255, 0.12)';
    const drawPuff = (x: number, y: number, rx: number, ry: number) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawPuff(130, 92, 108, 36);
    drawPuff(192, 80, 74, 28);
    drawPuff(82, 98, 62, 24);
    ctx.fillStyle = 'rgba(224, 242, 254, 0.08)';
    drawPuff(370, 228, 118, 38);
    drawPuff(316, 218, 72, 26);
    drawPuff(426, 234, 62, 22);
  }
  const tex = Texture.from(c);
  tex.source.addressMode = 'repeat';
  return tex;
}

function bakeContactShadowTexture(): Texture {
  const c = makeCanvas(64, 32);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 16, 2, 32, 16, 28);
    g.addColorStop(0, 'rgba(4, 8, 18, 0.58)');
    g.addColorStop(0.55, 'rgba(4, 8, 18, 0.30)');
    g.addColorStop(1, 'rgba(4, 8, 18, 0)');
    ctx.fillStyle = g;
    ctx.scale(1, 0.5);
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fill();
  }
  return Texture.from(c);
}

function bakeGlowOrbTexture(): Texture {
  const c = makeCanvas(64, 64);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255, 255, 255, 1)');
    g.addColorStop(0.32, 'rgba(255, 255, 255, 0.58)');
    g.addColorStop(0.68, 'rgba(255, 255, 255, 0.16)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  return Texture.from(c);
}

function bakeShockwaveRingTexture(): Texture {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(64, 64, 54, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(64, 64, 50, 0, Math.PI * 2);
    ctx.stroke();
  }
  return Texture.from(c);
}

function bakeSlashArcTexture(): Texture {
  const c = makeCanvas(96, 96);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.strokeStyle = 'rgba(254, 240, 138, 0.55)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(48, 48, 36, -Math.PI / 3, Math.PI / 3);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(48, 48, 36, -Math.PI / 3, Math.PI / 3);
    ctx.stroke();
  }
  return Texture.from(c);
}

function bakeParticleDotTexture(): Texture {
  const c = makeCanvas(16, 16);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(8, 8, 1, 8, 8, 8);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.65)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 16, 16);
  }
  return Texture.from(c);
}

function bakeCrownTexture(): Texture {
  const c = makeCanvas(40, 32);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#fbbf24';
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(6, 26);
    ctx.lineTo(4, 10);
    ctx.lineTo(14, 18);
    ctx.lineTo(20, 6);
    ctx.lineTo(26, 18);
    ctx.lineTo(36, 10);
    ctx.lineTo(34, 26);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(10, 22, 20, 3);
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(20, 12, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  return Texture.from(c);
}

function bakeFogVignetteTexture(): Texture {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(256, 256, 130, 256, 256, 256);
    g.addColorStop(0, 'rgba(5, 8, 20, 0)');
    g.addColorStop(0.62, 'rgba(5, 8, 20, 0.04)');
    g.addColorStop(0.84, 'rgba(5, 8, 20, 0.34)');
    g.addColorStop(1, 'rgba(5, 8, 20, 0.66)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
  }
  return Texture.from(c);
}

function bakeFallbackFighterTexture(colorHex: string): Texture {
  const c = makeCanvas(72, 72);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = colorHex;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(36, 40, 18, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(36, 20, 10, 0, Math.PI * 2);
    ctx.fill();
  }
  return Texture.from(c);
}

function normalizePropKey(kind: string | undefined): string {
  const k = String(kind || 'pillar').toLowerCase();
  if (k.includes('wall')) return 'wall';
  if (k.includes('obelisk') || k.includes('ruin') || k.includes('crystal')) return 'obelisk';
  if (k.includes('jump')) return 'jump_pad';
  if (k.includes('tree') || k.includes('foliage') || k.includes('bush')) return 'tree';
  if (k.includes('boulder') || k.includes('rock') || k.includes('magma')) return 'boulder';
  if (k.includes('chest') || k.includes('crate') || k.includes('supply')) return 'chest';
  if (k.includes('barrel') || k.includes('urn') || k.includes('vase')) return 'barrel';
  return 'pillar';
}

export class PixiWorldRenderer {
  private app: Application | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private initialized = false;
  private contextLost = false;
  private mode: RendererMode = 'C2D';
  private gpuRendererString = 'Canvas 2D Fallback';
  private currentQuality = 'high';
  private currentDpr = 1;
  private arenaW = 14000;
  private arenaH = 14000;
  private lastStormKey = '';
  private worldGeometryBuilt = false;
  private assetUploadVersion = 0;

  // 5-Layer Scene Graph
  private skyLayer: Container | null = null;
  private cameraRoot: Container | null = null;
  private groundLayer: Container | null = null;
  private worldEntityLayer: Container | null = null;
  private vfxLayer: Container | null = null;
  private fogAndUiOverlayLayer: Container | null = null;

  // Sky / Ground persistent nodes
  private skyGradientSprite: Sprite | null = null;
  private cloudTileSprite: TilingSprite | null = null;
  private cliffGraphics: Graphics | null = null;
  private biomeSprites: {
    tidal: TilingSprite | null;
    grove: TilingSprite | null;
    obsidian: TilingSprite | null;
    citadel: TilingSprite | null;
    groveMask: Graphics | null;
    obsidianMask: Graphics | null;
    citadelMask: Graphics | null;
  } = {
    tidal: null,
    grove: null,
    obsidian: null,
    citadel: null,
    groveMask: null,
    obsidianMask: null,
    citadelMask: null,
  };
  private landmarkGraphics: Graphics | null = null;
  private stormGraphics: Graphics | null = null;
  private fogSprite: Sprite | null = null;

  // Cached GPU Textures
  private texShadow: Texture | null = null;
  private texGlow: Texture | null = null;
  private texRing: Texture | null = null;
  private texSlash: Texture | null = null;
  private texDot: Texture | null = null;
  private texCrown: Texture | null = null;
  private texFog: Texture | null = null;
  private texBiome: Record<string, Texture> = {};
  private texProps: Record<string, Texture> = {};
  private texFallbackFighter: Record<string, Texture> = {};
  private championFrames: Record<string, Texture[][][]> = {};
  private championAspect: Record<string, number> = {
    BERSERKER: 1,
    TIDECALLER: 1,
    SHADOW: 1,
  };

  // Fixed pre-allocated object pools (zero per-frame allocations)
  private fighterPool: FighterPoolSlot[] = [];
  private propPool: Sprite[] = [];
  private propShadowPool: Sprite[] = [];
  private destructiblePool: Sprite[] = [];
  private lootPool: Sprite[] = [];
  private lootGlowPool: Sprite[] = [];
  private projectilePool: Sprite[] = [];
  private vfxPool: Sprite[] = [];
  private groundFxPool: Sprite[] = [];
  private telemetry: PoolTelemetry = createEmptyPoolTelemetry();

  private onContextLostCb: ((reason: string) => void) | null = null;
  private boundContextLost = (ev: Event) => {
    ev.preventDefault();
    this.contextLost = true;
    this.mode = 'C2D';
    this.onContextLostCb?.('webglcontextlost');
  };
  private boundContextRestored = () => {
    this.contextLost = false;
    if (this.initialized && this.app) {
      this.mode = 'GL';
    }
  };

  isReady(): boolean {
    return this.initialized && !this.contextLost && this.mode === 'GL' && Boolean(this.app);
  }

  getRendererMode(): RendererMode {
    return this.isReady() ? 'GL' : 'C2D';
  }

  getGpuRendererString(): string {
    return this.gpuRendererString;
  }

  getPoolTelemetry(): PoolTelemetry {
    return { ...this.telemetry };
  }

  getAssetUploadVersion(): number {
    return this.assetUploadVersion;
  }

  async init(
    canvas: HTMLCanvasElement | null,
    options: {
      width?: number;
      height?: number;
      quality?: string;
      assets?: PixiFrameAssets;
      onContextLost?: (reason: string) => void;
    } = {}
  ): Promise<{ ok: boolean; rendererMode: RendererMode; gpuRenderer: string; reason?: string }> {
    this.onContextLostCb = options.onContextLost || null;
    if (typeof window === 'undefined' || typeof document === 'undefined' || !canvas) {
      this.mode = 'C2D';
      this.gpuRendererString = 'Canvas 2D Fallback';
      return { ok: false, rendererMode: 'C2D', gpuRenderer: this.gpuRendererString, reason: 'no-dom-or-canvas' };
    }

    const quality = options.quality || 'high';
    this.currentQuality = quality;
    this.currentDpr = getTargetDprForQuality(quality, window.devicePixelRatio || 1);

    try {
      const app = new Application();
      await app.init({
        canvas,
        preference: 'webgl',
        antialias: false,
        powerPreference: 'high-performance',
        backgroundColor: 0x050814,
        resolution: this.currentDpr,
        autoDensity: false,
        roundPixels: true,
        autoStart: false,
        width: Math.max(1, Math.round(options.width || window.innerWidth || 1280)),
        height: Math.max(1, Math.round(options.height || window.innerHeight || 720)),
      });

      this.app = app;
      this.canvas = canvas;
      canvas.addEventListener('webglcontextlost', this.boundContextLost, false);
      canvas.addEventListener('webglcontextrestored', this.boundContextRestored, false);

      this.gpuRendererString = this._readGpuRendererString(canvas);
      this._buildTexturesAndScene(options.assets);
      this.initialized = true;
      this.contextLost = false;
      this.mode = 'GL';

      return {
        ok: true,
        rendererMode: 'GL',
        gpuRenderer: this.gpuRendererString,
      };
    } catch (err) {
      this.mode = 'C2D';
      this.initialized = false;
      this.gpuRendererString = 'Canvas 2D Fallback';
      return {
        ok: false,
        rendererMode: 'C2D',
        gpuRenderer: this.gpuRendererString,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private _readGpuRendererString(canvas: HTMLCanvasElement): string {
    try {
      const gl =
        (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
        (canvas.getContext('webgl') as WebGLRenderingContext | null);
      if (!gl) return 'WebGL (unknown GPU)';
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const unmasked = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        if (unmasked) return String(unmasked).slice(0, 120);
      }
      const r = gl.getParameter(gl.RENDERER);
      return r ? String(r).slice(0, 120) : 'WebGL 2D GPU';
    } catch {
      return 'WebGL 2D GPU';
    }
  }

  private _buildTexturesAndScene(assets?: PixiFrameAssets) {
    if (!this.app) return;
    const stage = this.app.stage;
    stage.removeChildren();

    // Base reusable procedural GPU textures (baked once)
    this.texShadow = bakeContactShadowTexture();
    this.texGlow = bakeGlowOrbTexture();
    this.texRing = bakeShockwaveRingTexture();
    this.texSlash = bakeSlashArcTexture();
    this.texDot = bakeParticleDotTexture();
    this.texCrown = bakeCrownTexture();
    this.texFog = bakeFogVignetteTexture();
    this.texFallbackFighter = {
      BERSERKER: bakeFallbackFighterTexture('#f59e0b'),
      TIDECALLER: bakeFallbackFighterTexture('#38bdf8'),
      SHADOW: bakeFallbackFighterTexture('#a855f7'),
    };

    // Upload biome tiles + prop sprites + champion sub-frames
    this.syncAssets(assets || {});

    // 1. Sky Layer (screen space behind cameraRoot)
    const skyLayer = new Container();
    this.skyGradientSprite = new Sprite(bakeSkyGradientTexture());
    this.skyGradientSprite.width = this.app.screen.width;
    this.skyGradientSprite.height = this.app.screen.height;
    skyLayer.addChild(this.skyGradientSprite);

    this.cloudTileSprite = new TilingSprite({
      texture: bakeCloudTileTexture(),
      width: this.app.screen.width,
      height: this.app.screen.height,
    });
    skyLayer.addChild(this.cloudTileSprite);
    stage.addChild(skyLayer);
    this.skyLayer = skyLayer;

    // Camera root holds world layers
    const cameraRoot = new Container();
    stage.addChild(cameraRoot);
    this.cameraRoot = cameraRoot;

    // 2. Ground Layer (scale.y = 0.72 oblique tilt)
    const groundLayer = new Container();
    groundLayer.scale.set(1, TILT_Y_SCALE);
    cameraRoot.addChild(groundLayer);
    this.groundLayer = groundLayer;

    this.cliffGraphics = new Graphics();
    groundLayer.addChild(this.cliffGraphics);

    // 4 tiled biome surfaces
    const tidalTex = this.texBiome.TIDAL || Texture.WHITE;
    const groveTex = this.texBiome.GROVE || Texture.WHITE;
    const obsidianTex = this.texBiome.OBSIDIAN || Texture.WHITE;
    const citadelTex = this.texBiome.CITADEL || Texture.WHITE;

    const tidal = new TilingSprite({ texture: tidalTex, width: this.arenaW, height: this.arenaH });
    const grove = new TilingSprite({ texture: groveTex, width: this.arenaW, height: this.arenaH });
    const obsidian = new TilingSprite({ texture: obsidianTex, width: this.arenaW, height: this.arenaH });
    const citadel = new TilingSprite({ texture: citadelTex, width: this.arenaW, height: this.arenaH });

    const groveMask = new Graphics();
    const obsidianMask = new Graphics();
    const citadelMask = new Graphics();
    grove.mask = groveMask;
    obsidian.mask = obsidianMask;
    citadel.mask = citadelMask;

    groundLayer.addChild(tidal, grove, groveMask, obsidian, obsidianMask, citadel, citadelMask);
    this.biomeSprites = { tidal, grove, obsidian, citadel, groveMask, obsidianMask, citadelMask };

    this.landmarkGraphics = new Graphics();
    groundLayer.addChild(this.landmarkGraphics);

    // Pre-allocate ground FX pool (jump pad glows, telegraphs, frost, vents)
    this.groundFxPool = [];
    for (let i = 0; i < POOL_LIMITS.groundFx; i++) {
      const s = new Sprite(this.texGlow);
      s.anchor.set(0.5);
      s.visible = false;
      groundLayer.addChild(s);
      this.groundFxPool.push(s);
    }

    this.stormGraphics = new Graphics();
    groundLayer.addChild(this.stormGraphics);

    // Pre-allocate shadow ovals inside groundLayer (flat 0.72 plane under upright entities)
    this.propShadowPool = [];
    for (let i = 0; i < POOL_LIMITS.props; i++) {
      const s = new Sprite(this.texShadow);
      s.anchor.set(0.5);
      s.visible = false;
      groundLayer.addChild(s);
      this.propShadowPool.push(s);
    }

    // 3. World Entity Layer (sortableChildren = true, upright scale.y = 1.0)
    const worldEntityLayer = new Container();
    worldEntityLayer.sortableChildren = true;
    cameraRoot.addChild(worldEntityLayer);
    this.worldEntityLayer = worldEntityLayer;

    // Pre-allocate prop pool (bottom-center foot anchor 0.5, 0.92)
    this.propPool = [];
    for (let i = 0; i < POOL_LIMITS.props; i++) {
      const s = new Sprite(this.texProps.pillar || Texture.WHITE);
      s.anchor.set(0.5, 0.92);
      s.visible = false;
      worldEntityLayer.addChild(s);
      this.propPool.push(s);
    }

    // Pre-allocate destructibles pool
    this.destructiblePool = [];
    for (let i = 0; i < POOL_LIMITS.destructibles; i++) {
      const s = new Sprite(this.texProps.chest || Texture.WHITE);
      s.anchor.set(0.5, 0.88);
      s.visible = false;
      worldEntityLayer.addChild(s);
      this.destructiblePool.push(s);
    }

    // Pre-allocate loot pool + glow
    this.lootGlowPool = [];
    this.lootPool = [];
    for (let i = 0; i < POOL_LIMITS.loot; i++) {
      const g = new Sprite(this.texGlow);
      g.anchor.set(0.5);
      g.blendMode = 'add';
      g.visible = false;
      worldEntityLayer.addChild(g);
      this.lootGlowPool.push(g);

      const s = new Sprite(this.texDot);
      s.anchor.set(0.5);
      s.visible = false;
      worldEntityLayer.addChild(s);
      this.lootPool.push(s);
    }

    // Pre-allocate 50 fighter slots (shadow in groundLayer, sprite/aura/crown/bars in worldEntityLayer)
    this.fighterPool = [];
    for (let i = 0; i < POOL_LIMITS.fighters; i++) {
      const shadow = new Sprite(this.texShadow);
      shadow.anchor.set(0.5);
      shadow.visible = false;
      groundLayer.addChild(shadow);

      const aura = new Sprite(this.texGlow);
      aura.anchor.set(0.5);
      aura.blendMode = 'add';
      aura.visible = false;
      worldEntityLayer.addChild(aura);

      const sprite = new Sprite(this.texFallbackFighter.BERSERKER);
      sprite.anchor.set(0.5, 0.72);
      sprite.visible = false;
      worldEntityLayer.addChild(sprite);

      const crown = new Sprite(this.texCrown);
      crown.anchor.set(0.5);
      crown.visible = false;
      worldEntityLayer.addChild(crown);

      const barBg = new Graphics();
      barBg.rect(-24, -4, 48, 6).fill({ color: 0x050814, alpha: 0.85 });
      barBg.rect(-24, -4, 48, 6).stroke({ color: 0x0f172a, width: 1 });
      barBg.visible = false;
      worldEntityLayer.addChild(barBg);

      const barFill = new Graphics();
      barFill.rect(0, -3, 46, 4).fill({ color: 0x22c55e });
      barFill.visible = false;
      worldEntityLayer.addChild(barFill);

      const shieldFill = new Graphics();
      shieldFill.rect(0, -6, 46, 2).fill({ color: 0x38bdf8 });
      shieldFill.visible = false;
      worldEntityLayer.addChild(shieldFill);

      this.fighterPool.push({
        sprite,
        shadow,
        aura,
        crown,
        barBg,
        barFill,
        shieldFill,
        hpRatio: 1,
        shieldRatio: 0,
        lastBarColor: 0x22c55e,
      });
    }

    // 4. VFX Layer (projectiles + additive particles / slashes / shockwaves)
    const vfxLayer = new Container();
    cameraRoot.addChild(vfxLayer);
    this.vfxLayer = vfxLayer;

    this.projectilePool = [];
    for (let i = 0; i < POOL_LIMITS.projectiles; i++) {
      const s = new Sprite(this.texGlow);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.visible = false;
      vfxLayer.addChild(s);
      this.projectilePool.push(s);
    }

    this.vfxPool = [];
    for (let i = 0; i < POOL_LIMITS.vfx; i++) {
      const s = new Sprite(this.texDot);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      s.visible = false;
      vfxLayer.addChild(s);
      this.vfxPool.push(s);
    }

    // 5. Fog & Overlay Layer (single scaled 512x512 520u radial vignette sprite locked to player)
    const fogLayer = new Container();
    this.fogSprite = new Sprite(this.texFog);
    this.fogSprite.anchor.set(0.5);
    this.fogSprite.visible = false;
    fogLayer.addChild(this.fogSprite);
    stage.addChild(fogLayer);
    this.fogAndUiOverlayLayer = fogLayer;
  }

  /**
   * Uploads/refreshes real 12-asset PNG textures & sliced sprites into GPU cache once they finish loading.
   */
  private _extractDrawableSource(src: unknown): HTMLCanvasElement | HTMLImageElement | null {
    if (!src) return null;
    if (typeof HTMLCanvasElement !== 'undefined' && src instanceof HTMLCanvasElement) return src;
    if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement) {
      return src.complete && src.naturalWidth > 0 ? src : null;
    }
    if (typeof src === 'object' && 'canvas' in (src as Record<string, unknown>)) {
      const inner = (src as { canvas?: unknown }).canvas;
      if (typeof HTMLCanvasElement !== 'undefined' && inner instanceof HTMLCanvasElement) return inner;
    }
    return null;
  }

  syncAssets(assets: PixiFrameAssets): void {
    const procTiles = createProceduralBiomeTiles();
    const procProps = createProceduralPropSprites();

    const biomeKeys = ['CITADEL', 'GROVE', 'OBSIDIAN', 'TIDAL'];
    let uploaded = false;
    for (const key of biomeKeys) {
      const candidate =
        this._extractDrawableSource(assets.biomeTiles?.[key]) ||
        this._extractDrawableSource(procTiles[key as keyof typeof procTiles]);
      if (!candidate) continue;
      const existing = this.texBiome[key];
      if (!existing || existing.source.resource !== candidate) {
        const tex = Texture.from(candidate);
        tex.source.addressMode = 'repeat';
        this.texBiome[key] = tex;
        uploaded = true;
      }
    }
    const applyBiomeTex = (sp: TilingSprite | null, tex: Texture | undefined) => {
      if (!sp || !tex) return;
      sp.texture = tex;
      // AssetLoader pre-squashes 256x184 floor tiles by ~0.72; undo one squash inside tilted groundLayer
      const isPresquashed = tex.width > 0 && tex.height > 0 && tex.height < tex.width * 0.85;
      sp.tileScale.set(1, isPresquashed ? tex.width / tex.height : 1);
    };
    applyBiomeTex(this.biomeSprites.tidal, this.texBiome.TIDAL);
    applyBiomeTex(this.biomeSprites.grove, this.texBiome.GROVE);
    applyBiomeTex(this.biomeSprites.obsidian, this.texBiome.OBSIDIAN);
    applyBiomeTex(this.biomeSprites.citadel, this.texBiome.CITADEL);

    const propKeys = ['pillar', 'wall', 'obelisk', 'jump_pad', 'tree', 'boulder', 'chest', 'barrel'];
    for (const key of propKeys) {
      const candidate =
        this._extractDrawableSource(assets.propSprites?.[key]) ||
        this._extractDrawableSource(procProps[key as keyof typeof procProps]);
      if (!candidate) continue;
      const existing = this.texProps[key];
      if (!existing || existing.source.resource !== candidate) {
        this.texProps[key] = Texture.from(candidate);
        uploaded = true;
      }
    }

    const fogDrawable = this._extractDrawableSource(assets.fogCanvas);
    if (fogDrawable && (!this.texFog || this.texFog.source.resource !== fogDrawable)) {
      this.texFog = Texture.from(fogDrawable);
      if (this.fogSprite) this.fogSprite.texture = this.texFog;
      uploaded = true;
    }

    const charKeys = ['BERSERKER', 'TIDECALLER', 'SHADOW'];
    for (const charKey of charKeys) {
      const sheet = this._extractDrawableSource(assets.championSheets?.[charKey]);
      if (!sheet) continue;
      const w = (sheet as HTMLImageElement).naturalWidth || (sheet as HTMLCanvasElement).width || 0;
      const h = (sheet as HTMLImageElement).naturalHeight || (sheet as HTMLCanvasElement).height || 0;
      if (w <= 0 || h <= 0) continue;
      if (this.championFrames[charKey]) continue;

      const grid = assets.championGrids?.[charKey] || {
        cols: 5,
        rows: charKey === 'TIDECALLER' ? 6 : 4,
      };
      const cols = Math.max(1, grid.cols);
      const rows = Math.max(1, grid.rows);
      const cellW = w / cols;
      const cellH = h / rows;
      this.championAspect[charKey] = cellW / cellH;

      const baseTex = Texture.from(sheet);
      const bleed = cellW > 4 && cellH > 4 ? 0.5 : 0;
      const cache: Texture[][][] = [];
      for (let r = 0; r < rows; r++) {
        cache[r] = [];
        for (let c = 0; c < cols; c++) {
          const rect = new Rectangle(
            c * cellW + bleed,
            r * cellH + bleed,
            Math.max(1, cellW - bleed * 2),
            Math.max(1, cellH - bleed * 2)
          );
          const sub = new Texture({ source: baseTex.source, frame: rect });
          cache[r][c] = [sub];
        }
      }
      this.championFrames[charKey] = cache;
      uploaded = true;
    }

    if (uploaded) {
      this.assetUploadVersion += 1;
    }
  }

  private _ensureWorldGeometry(
    arenaW: number,
    arenaH: number,
    paths?: PixiWorldSnapshot['paths']
  ) {
    if (this.worldGeometryBuilt && arenaW === this.arenaW && arenaH === this.arenaH) return;
    this.arenaW = arenaW;
    this.arenaH = arenaH;
    this.worldGeometryBuilt = true;

    const { tidal, grove, obsidian, citadel, groveMask, obsidianMask, citadelMask } = this.biomeSprites;
    if (tidal) {
      tidal.width = arenaW;
      tidal.height = arenaH;
    }
    if (grove) {
      grove.width = arenaW;
      grove.height = arenaH;
    }
    if (obsidian) {
      obsidian.width = arenaW;
      obsidian.height = arenaH;
    }
    if (citadel) {
      citadel.width = arenaW;
      citadel.height = arenaH;
    }

    const cx = arenaW * 0.5;
    const cy = arenaH * 0.5;
    const citR = arenaW * 0.21;

    // Rocky floating island drop shadow & perimeter cliffs
    if (this.cliffGraphics) {
      const g = this.cliffGraphics;
      g.clear();
      g.rect(-44, -28, arenaW + 88, arenaH + 410).fill({ color: 0x030914, alpha: 0.55 });
      g.rect(0, arenaH, arenaW, 340).fill({ color: 0x1e293b, alpha: 0.95 });
      g.rect(0, arenaH + 140, arenaW, 200).fill({ color: 0x0f172a, alpha: 0.96 });
      // Subtle rocky lip around perimeter
      g.rect(12, 12, arenaW - 24, arenaH - 24).stroke({ color: 0xcbd5e1, width: 10, alpha: 0.28 });
    }

    // Whispering Grove smooth analytical mask (West / NW)
    if (groveMask) {
      groveMask.clear();
      groveMask.moveTo(0, 0);
      groveMask.lineTo(cx, 0);
      for (let sy = 0; sy <= cy + 1800; sy += 240) {
        groveMask.lineTo(cx + Math.sin(sy * 0.00045) * 650, sy);
      }
      for (let sx = cx + 650; sx >= 0; sx -= 240) {
        groveMask.lineTo(sx, cy + 1100 + Math.cos(sx * 0.00045) * 650);
      }
      groveMask.closePath().fill({ color: 0xffffff });
    }

    // Obsidian Forge smooth analytical mask (East / NE)
    if (obsidianMask) {
      obsidianMask.clear();
      obsidianMask.moveTo(arenaW, 0);
      for (let sy = 0; sy <= cy + 1100; sy += 240) {
        obsidianMask.lineTo(cx + Math.sin(sy * 0.00045) * 650, sy);
      }
      for (let sx = cx - 650; sx <= arenaW; sx += 240) {
        obsidianMask.lineTo(sx, cy + 300 + Math.cos(sx * 0.00045) * 650);
      }
      obsidianMask.lineTo(arenaW, 0);
      obsidianMask.closePath().fill({ color: 0xffffff });
    }

    // Arcane Citadel organic courtyard mask (Center)
    if (citadelMask) {
      citadelMask.clear();
      const steps = 64;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const r = citR * (1 + 0.045 * Math.cos(a * 4));
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) citadelMask.moveTo(px, py);
        else citadelMask.lineTo(px, py);
      }
      citadelMask.closePath().fill({ color: 0xffffff });
    }

    // Landmark stone curb, courtyard rings, avenues, biome paths/channels/magma veins
    if (this.landmarkGraphics) {
      const lg = this.landmarkGraphics;
      lg.clear();

      // Citadel border bevel
      const steps = 64;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const r = citR * (1 + 0.045 * Math.cos(a * 4));
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) lg.moveTo(px, py);
        else lg.lineTo(px, py);
      }
      lg.closePath().stroke({ color: 0x2a2218, width: 34, alpha: 0.55 });
      lg.stroke({ color: 0xf5c556, width: 8, alpha: 0.52 });

      // Concentric Citadel marble rings
      const rings = [420, 980, 1650, 2350, 3450, 4180];
      for (let i = 0; i < rings.length; i++) {
        const isGold = i === 0 || i === 5;
        lg.circle(cx, cy, rings[i]).stroke({
          color: isGold ? 0xfbbf24 : 0xf5e8cc,
          width: i === 5 ? 18 : i === 0 ? 10 : 8,
          alpha: isGold ? 0.36 : 0.24,
        });
      }

      // Cardinal avenues with soft stone runner & gold trim
      lg.moveTo(cx - 4200, cy).lineTo(cx + 4200, cy).stroke({ color: 0xf5e0b2, width: 176, alpha: 0.11 });
      lg.moveTo(cx, cy - 4200).lineTo(cx, cy + 4200).stroke({ color: 0xf5e0b2, width: 176, alpha: 0.11 });
      lg.moveTo(cx - 4200, cy - 88).lineTo(cx + 4200, cy - 88).stroke({ color: 0xfbbf24, width: 4, alpha: 0.24 });
      lg.moveTo(cx - 4200, cy + 88).lineTo(cx + 4200, cy + 88).stroke({ color: 0xfbbf24, width: 4, alpha: 0.24 });
      lg.moveTo(cx - 88, cy - 4200).lineTo(cx - 88, cy + 4200).stroke({ color: 0xfbbf24, width: 4, alpha: 0.24 });
      lg.moveTo(cx + 88, cy - 4200).lineTo(cx + 88, cy + 4200).stroke({ color: 0xfbbf24, width: 4, alpha: 0.24 });

      // World paths/channels/magma veins
      if (Array.isArray(paths)) {
        for (let i = 0; i < paths.length; i++) {
          const seg = paths[i];
          if (seg.kind === 'stone_path') {
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x1c241e, width: seg.width + 18, alpha: 0.45, cap: 'round' });
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x8a8678, width: seg.width, alpha: 0.62, cap: 'round' });
          } else if (seg.kind === 'tidal_channel') {
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x0f2234, width: seg.width + 26, alpha: 0.72, cap: 'round' });
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x0e7490, width: seg.width * 0.78, alpha: 0.72, cap: 'round' });
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x38bdf8, width: seg.width * 0.34, alpha: 0.58, cap: 'round' });
          } else if (seg.kind === 'magma_vein') {
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0x7c2d12, width: seg.width * 0.45, alpha: 0.58, cap: 'round' });
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0xf97316, width: seg.width * 0.16, alpha: 0.78, cap: 'round' });
            lg.moveTo(seg.x1, seg.y1).lineTo(seg.x2, seg.y2).stroke({ color: 0xfef08a, width: 6, alpha: 0.65, cap: 'round' });
          }
        }
      }
    }
  }

  resize(width: number, height: number, quality?: string): void {
    if (!this.app) return;
    if (quality) this.currentQuality = quality;
    const nextDpr = getTargetDprForQuality(this.currentQuality, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (Math.abs(nextDpr - this.currentDpr) > 0.01) {
      this.currentDpr = nextDpr;
      this.app.renderer.resolution = nextDpr;
    }
    this.app.renderer.resize(w, h);
    if (this.skyGradientSprite) {
      this.skyGradientSprite.width = w;
      this.skyGradientSprite.height = h;
    }
    if (this.cloudTileSprite) {
      this.cloudTileSprite.width = w;
      this.cloudTileSprite.height = h;
    }
  }

  /**
   * Renders one complete frame using pre-allocated pools only.
   * ZERO new Sprite/Graphics/addChild/removeChild allocations per frame.
   */
  renderFrame(snapshot: PixiWorldSnapshot): boolean {
    if (!this.isReady() || !this.app || !this.cameraRoot) return false;

    const vw = Math.max(1, snapshot.viewportWidth);
    const vh = Math.max(1, snapshot.viewportHeight);
    if (this.app.screen.width !== Math.round(vw) || this.app.screen.height !== Math.round(vh)) {
      this.resize(vw, vh, snapshot.graphicsQuality);
    }

    this._ensureWorldGeometry(snapshot.arenaWidth, snapshot.arenaHeight, snapshot.paths);

    const zoom = Math.max(0.2, snapshot.cameraZoom || 1);
    const camX = snapshot.cameraX + (snapshot.shakeX || 0);
    const camY = snapshot.cameraY + (snapshot.shakeY || 0);

    // 1. Sky Parallax Layer (camera * 0.72)
    if (this.cloudTileSprite) {
      const drift = snapshot.reducedMotion ? 0 : snapshot.time * 14;
      this.cloudTileSprite.tilePosition.x = -(camX * 0.72 + drift);
      this.cloudTileSprite.tilePosition.y = -(camY * 0.72 * TILT_Y_SCALE);
    }

    // Position world cameraRoot preserving exact 0.72 oblique projection
    this.cameraRoot.scale.set(zoom, zoom);
    this.cameraRoot.position.set(
      vw * 0.5 - camX * zoom,
      vh * 0.5 - camY * TILT_Y_SCALE * zoom
    );

    const halfW = (vw * 0.5) / zoom;
    const halfH = (vh * 0.5) / (zoom * TILT_Y_SCALE);
    const viewLeft = camX - halfW;
    const viewRight = camX + halfW;
    const viewTop = camY - halfH;
    const viewBottom = camY + halfH;

    // 2. Storm Ring (redrawn ONLY when radius or center changes by >= 1u)
    const st = snapshot.storm;
    const stormKey = `${Math.round(st.x)},${Math.round(st.y)},${Math.round(st.radius)},${Math.round(st.nextRadius)}`;
    if (this.stormGraphics && stormKey !== this.lastStormKey) {
      this.lastStormKey = stormKey;
      const sg = this.stormGraphics;
      sg.clear();
      // Safe next zone dashed-feel thin guide ring
      if (st.nextRadius > 10) {
        sg.circle(st.nextX, st.nextY, st.nextRadius).stroke({ color: 0x38bdf8, width: 6, alpha: 0.35 });
      }
      // Outer purple storm overlay via even-odd cutout
      const outerPad = Math.max(snapshot.arenaWidth, snapshot.arenaHeight) + 2000;
      sg.rect(-1000, -1000, outerPad, outerPad).fill({ color: 0x581c87, alpha: 0.32 });
      sg.circle(st.x, st.y, Math.max(1, st.radius)).cut();
      // Bright electric storm wall border
      sg.circle(st.x, st.y, Math.max(1, st.radius)).stroke({ color: 0xc084fc, width: 22, alpha: 0.52 });
      sg.circle(st.x, st.y, Math.max(1, st.radius)).stroke({ color: 0xf5d0fe, width: 6, alpha: 0.92 });
    }

    // 2b. Ground FX pool (jump pads + telegraphs/frost/vents)
    let groundFxIdx = 0;
    const jumpPads = snapshot.jumpPads || [];
    for (let i = 0; i < jumpPads.length && groundFxIdx < POOL_LIMITS.groundFx; i++) {
      const jp = jumpPads[i];
      if (jp.x < viewLeft - 140 || jp.x > viewRight + 140 || jp.y < viewTop - 140 || jp.y > viewBottom + 140) continue;
      const s = this.groundFxPool[groundFxIdx++];
      const pulse = snapshot.reducedMotion ? 1 : 0.92 + Math.sin(snapshot.time * 4 + i) * 0.12;
      s.texture = this.texGlow!;
      s.position.set(jp.x, jp.y);
      s.tint = jp.cooldown && jp.cooldown > 0 ? 0x64748b : 0x38bdf8;
      s.alpha = jp.cooldown && jp.cooldown > 0 ? 0.25 : 0.65;
      const r = (jp.radius || 52) * 2.2 * pulse;
      s.width = r;
      s.height = r;
      s.visible = true;
    }
    const gEffects = snapshot.groundEffects || [];
    for (let i = 0; i < gEffects.length && groundFxIdx < POOL_LIMITS.groundFx; i++) {
      const fx = gEffects[i];
      if (fx.x < viewLeft - fx.radius - 80 || fx.x > viewRight + fx.radius + 80 || fx.y < viewTop - fx.radius - 80 || fx.y > viewBottom + fx.radius + 80) continue;
      const s = this.groundFxPool[groundFxIdx++];
      s.texture = fx.ring ? this.texRing! : this.texGlow!;
      s.position.set(fx.x, fx.y);
      s.tint = parseColorHex(fx.color, 0x38bdf8);
      s.alpha = fx.alpha ?? 0.55;
      const d = fx.radius * 2;
      s.width = d;
      s.height = d;
      s.visible = true;
    }
    for (let i = groundFxIdx; i < POOL_LIMITS.groundFx; i++) {
      this.groundFxPool[i].visible = false;
    }

    // 3a. Static 2.5D Props (pooled, frustum-culled 120u margin, bottom-center anchor)
    let propIdx = 0;
    const staticProps = snapshot.staticProps;
    for (let i = 0; i < staticProps.length && propIdx < POOL_LIMITS.props; i++) {
      const p = staticProps[i];
      const extraR = Math.max(p.radius || 48, (p.w || 64) * 0.6);
      const proj = cullAndProjectEntity25D(p.x, p.y, 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, extraR);
      if (!proj.visible) continue;

      const pKey = normalizePropKey(p.kind);
      const tex = this.texProps[pKey] || this.texProps.pillar || Texture.WHITE;
      const sp = this.propPool[propIdx];
      sp.texture = tex;
      const drawW = p.w || (pKey === 'tree' ? 140 : pKey === 'wall' ? 156 : 112);
      const drawH = p.h || (pKey === 'tree' ? 156 : pKey === 'pillar' || pKey === 'obelisk' ? 142 : 108);
      sp.width = drawW;
      sp.height = drawH;
      sp.position.set(p.x, proj.footY + 6);
      sp.zIndex = proj.zIndex;
      sp.alpha = 1;
      sp.visible = true;

      const sh = this.propShadowPool[propIdx];
      sh.position.set(p.x + 10, p.y + 8);
      sh.width = drawW * 0.92;
      sh.height = drawW * 0.42;
      sh.alpha = 0.55;
      sh.visible = true;
      propIdx++;
    }
    for (let i = propIdx; i < POOL_LIMITS.props; i++) {
      this.propPool[i].visible = false;
      this.propShadowPool[i].visible = false;
    }

    // 3b. Destructible Props (chests / barrels)
    let destIdx = 0;
    const dests = snapshot.destructibles;
    for (let i = 0; i < dests.length && destIdx < POOL_LIMITS.destructibles; i++) {
      const d = dests[i];
      if (d.active === false || (d.hp !== undefined && d.hp <= 0)) continue;
      const proj = cullAndProjectEntity25D(d.x, d.y, 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, 48);
      if (!proj.visible) continue;
      const pKey = normalizePropKey(d.kind || d.type || 'chest');
      const sp = this.destructiblePool[destIdx++];
      sp.texture = this.texProps[pKey] || this.texProps.chest || Texture.WHITE;
      const sz = (d.radius || 24) * 2.5;
      sp.width = sz;
      sp.height = sz;
      sp.position.set(d.x, proj.footY + 8);
      sp.zIndex = proj.zIndex;
      sp.tint = d.hitFlash && d.hitFlash > 0 ? 0xffdddd : 0xffffff;
      sp.visible = true;
    }
    for (let i = destIdx; i < POOL_LIMITS.destructibles; i++) {
      this.destructiblePool[i].visible = false;
    }

    // 3c. Loot Drops (pooled + additive glow)
    let lootIdx = 0;
    const loots = snapshot.loot;
    for (let i = 0; i < loots.length && lootIdx < POOL_LIMITS.loot; i++) {
      const lt = loots[i];
      if (lt.active === false) continue;
      const proj = cullAndProjectEntity25D(lt.x, lt.y, lt.z || 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, 28);
      if (!proj.visible) continue;
      const bob = snapshot.reducedMotion ? 0 : Math.sin(snapshot.time * 4 + i) * 3.5;
      const color = parseColorHex(lt.color, 0xfbbf24);

      const gl = this.lootGlowPool[lootIdx];
      gl.position.set(lt.x, proj.screenY - 4 + bob);
      gl.width = 36;
      gl.height = 36;
      gl.tint = color;
      gl.alpha = 0.52;
      gl.zIndex = proj.zIndex - 1;
      gl.visible = true;

      const sp = this.lootPool[lootIdx];
      sp.position.set(lt.x, proj.screenY - 4 + bob);
      sp.width = 16;
      sp.height = 16;
      sp.tint = color;
      sp.zIndex = proj.zIndex;
      sp.visible = true;
      lootIdx++;
    }
    for (let i = lootIdx; i < POOL_LIMITS.loot; i++) {
      this.lootGlowPool[i].visible = false;
      this.lootPool[i].visible = false;
    }

    // 3d. 50 Fighters (upright scale.y = 1.0, z-sorted by footY, shadows, auras, Bounty Crown, HP/Shield bars)
    let fighterIdx = 0;
    let shadowsActive = 0;
    let crownsActive = 0;
    let nameplatesActive = 0;
    const entities = snapshot.entities;
    const px = snapshot.player?.x ?? camX;
    const py = snapshot.player?.y ?? camY;
    const fogR = Math.max(120, snapshot.fogRadius || FOG_VISION_RADIUS);
    const fogR2 = (fogR + 96) * (fogR + 96);

    for (let i = 0; i < entities.length && fighterIdx < POOL_LIMITS.fighters; i++) {
      const e = entities[i];
      if (!e.alive) continue;
      // Preserve 520u fog-of-war visibility cap for non-player / non-squad fighters
      if (!e.isPlayer && !e.isSquadMate) {
        const dxp = e.x - px;
        const dyp = e.y - py;
        if (dxp * dxp + dyp * dyp > fogR2) continue;
      }

      const zH = e.z || 0;
      const proj = cullAndProjectEntity25D(e.x, e.y, zH, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, 48);
      if (!proj.visible) continue;

      const slot = this.fighterPool[fighterIdx++];
      const charKey = e.charKey || 'BERSERKER';
      const bobSpeed = e.animState === 'walk' ? 0.009 : 0.0048;
      const bobAmp = e.animState === 'walk' ? 2.2 : 1.3;
      const bob = snapshot.reducedMotion ? 0 : Math.sin(snapshot.time * 1000 * bobSpeed + i) * bobAmp;

      // Contact shadow on groundLayer (shrinks & fades with zHeight)
      slot.shadow.position.set(e.x + 6, e.y + 4);
      slot.shadow.width = 48 * proj.shadowScale;
      slot.shadow.height = 24 * proj.shadowScale;
      slot.shadow.alpha = (e.inBush ? 0.35 : 0.72) * proj.shadowAlpha;
      slot.shadow.visible = true;
      shadowsActive++;

      // Resolve cached sub-frame GPU Texture
      const frame = resolveSpriteFrameDescriptor(charKey, e.facingAngle || 0, e.animFrame || 0);
      const sheetCache = this.championFrames[charKey];
      const subTex =
        sheetCache?.[frame.row]?.[frame.col]?.[0] ||
        this.texFallbackFighter[charKey] ||
        this.texFallbackFighter.BERSERKER;
      slot.sprite.texture = subTex;

      const aspect = this.championAspect[charKey] || 1;
      const drawW = aspect < 1 ? SHEET_DRAW_SIZE * aspect : SHEET_DRAW_SIZE;
      const drawH = aspect > 1 ? SHEET_DRAW_SIZE / aspect : SHEET_DRAW_SIZE;
      const squash = e.squashAmount || 0;
      const flipMult = frame.flipX ? -1 : 1;

      slot.sprite.width = drawW * (1 + squash);
      slot.sprite.height = drawH * (1 - squash * 0.5);
      slot.sprite.scale.x = Math.abs(slot.sprite.scale.x) * flipMult;
      slot.sprite.position.set(e.x, proj.screenY + bob);
      slot.sprite.zIndex = proj.zIndex;

      let alpha = 1;
      if (e.invuln && e.invuln > 0) alpha = 0.55;
      else if (e.invisible && !e.isPlayer) alpha = 0.16;
      else if (e.inBush) alpha = e.isPlayer ? 0.65 : 0.42;
      slot.sprite.alpha = alpha;
      slot.sprite.visible = true;

      if (e.hitFlash && e.hitFlash > 0) {
        slot.sprite.tint = 0xffffff;
        slot.aura.tint = 0xffffff;
        slot.aura.alpha = 0.62;
        slot.aura.width = 76;
        slot.aura.height = 76;
        slot.aura.position.set(e.x, proj.screenY - 12);
        slot.aura.zIndex = proj.zIndex - 1;
        slot.aura.visible = true;
      } else if (e.isPlayer || e.shieldActive || e.ultReady || e.isDashing) {
        slot.sprite.tint = 0xffffff;
        slot.aura.tint = e.shieldActive ? 0x38bdf8 : e.isDashing ? 0xfef08a : 0xfbbf24;
        slot.aura.alpha = e.shieldActive ? 0.48 : 0.34;
        slot.aura.width = 86;
        slot.aura.height = 86;
        slot.aura.position.set(e.x, proj.screenY - 10);
        slot.aura.zIndex = proj.zIndex - 1;
        slot.aura.visible = true;
      } else {
        slot.sprite.tint = 0xffffff;
        slot.aura.visible = false;
      }

      // Bounty Crown for 3+ elim fighters
      const showCrown = Boolean(e.hasBounty || (e.elims !== undefined && e.elims >= 3));
      if (showCrown) {
        const crownBob = snapshot.reducedMotion ? 0 : Math.sin(snapshot.time * 5) * 2.5;
        slot.crown.position.set(e.x, proj.screenY - 78 + crownBob);
        slot.crown.width = 28;
        slot.crown.height = 22;
        slot.crown.zIndex = proj.zIndex + 2;
        slot.crown.visible = true;
        crownsActive++;
      } else {
        slot.crown.visible = false;
      }

      // Vector HP / Shield bars (pooled Graphics, dirty-checked color)
      const hpRatio = Math.max(0, Math.min(1, (e.hp || 0) / Math.max(1, e.maxHp || 1)));
      const barY = proj.screenY - 62;
      slot.barBg.position.set(e.x, barY);
      slot.barBg.zIndex = proj.zIndex + 3;
      slot.barBg.visible = true;

      const barColor = e.isPlayer ? 0x22c55e : e.isSquadMate ? 0x38bdf8 : 0xef4444;
      if (slot.lastBarColor !== barColor) {
        slot.lastBarColor = barColor;
        slot.barFill.clear().rect(0, -3, 46, 4).fill({ color: barColor });
      }
      slot.barFill.position.set(e.x - 23, barY);
      slot.barFill.scale.x = hpRatio;
      slot.barFill.zIndex = proj.zIndex + 4;
      slot.barFill.visible = hpRatio > 0;

      const shRatio =
        e.maxShield && e.maxShield > 0
          ? Math.max(0, Math.min(1, (e.shield || 0) / e.maxShield))
          : 0;
      if (shRatio > 0.01) {
        slot.shieldFill.position.set(e.x - 23, barY - 2);
        slot.shieldFill.scale.x = shRatio;
        slot.shieldFill.zIndex = proj.zIndex + 4;
        slot.shieldFill.visible = true;
      } else {
        slot.shieldFill.visible = false;
      }
      nameplatesActive++;
    }
    for (let i = fighterIdx; i < POOL_LIMITS.fighters; i++) {
      const slot = this.fighterPool[i];
      slot.sprite.visible = false;
      slot.shadow.visible = false;
      slot.aura.visible = false;
      slot.crown.visible = false;
      slot.barBg.visible = false;
      slot.barFill.visible = false;
      slot.shieldFill.visible = false;
    }

    // 4a. Projectiles (additive spell glows)
    let projIdx = 0;
    const projectiles = snapshot.projectiles;
    for (let i = 0; i < projectiles.length && projIdx < POOL_LIMITS.projectiles; i++) {
      const pr = projectiles[i];
      if (pr.active === false) continue;
      const proj = cullAndProjectEntity25D(pr.x, pr.y, pr.z || 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, 28);
      if (!proj.visible) continue;
      const sp = this.projectilePool[projIdx++];
      const sz = Math.max(18, (pr.radius || 8) * 4.2);
      sp.position.set(pr.x, proj.screenY);
      sp.width = sz;
      sp.height = sz;
      sp.tint = parseColorHex(pr.color, 0x38bdf8);
      sp.alpha = 0.94;
      sp.visible = true;
    }
    for (let i = projIdx; i < POOL_LIMITS.projectiles; i++) {
      this.projectilePool[i].visible = false;
    }

    // 4b. VFX Rings & Particles (pooled additive sprites)
    let vfxIdx = 0;
    const rings = snapshot.vfxRings || [];
    for (let i = 0; i < rings.length && vfxIdx < POOL_LIMITS.vfx; i++) {
      const rg = rings[i];
      const proj = cullAndProjectEntity25D(rg.x, rg.y, 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, rg.radius);
      if (!proj.visible) continue;
      const sp = this.vfxPool[vfxIdx++];
      sp.texture = rg.kind === 'slash' ? this.texSlash! : this.texRing!;
      sp.position.set(rg.x, proj.screenY);
      sp.width = rg.radius * 2;
      sp.height = rg.radius * 2 * (rg.kind === 'slash' ? 1 : TILT_Y_SCALE);
      sp.rotation = rg.rotation || 0;
      sp.tint = parseColorHex(rg.color, 0xfef08a);
      sp.alpha = rg.alpha ?? 0.8;
      sp.visible = true;
    }
    const particles = snapshot.particles;
    for (let i = 0; i < particles.length && vfxIdx < POOL_LIMITS.vfx; i++) {
      const pt = particles[i];
      if (pt.active === false) continue;
      const proj = cullAndProjectEntity25D(pt.x, pt.y, pt.z || 0, viewLeft, viewTop, viewRight, viewBottom, FRUSTUM_CULL_MARGIN, 18);
      if (!proj.visible) continue;
      const sp = this.vfxPool[vfxIdx++];
      sp.texture = this.texDot!;
      const sz = Math.max(4, (pt.size || 4) * 2.4);
      sp.position.set(pt.x, proj.screenY);
      sp.width = sz;
      sp.height = sz;
      sp.rotation = 0;
      sp.tint = parseColorHex(pt.color, 0xffffff);
      const lifeRatio =
        pt.alpha !== undefined
          ? pt.alpha
          : pt.maxLife && pt.life !== undefined
            ? Math.max(0, Math.min(1, pt.life / pt.maxLife))
            : 0.85;
      sp.alpha = lifeRatio;
      sp.visible = true;
    }
    for (let i = vfxIdx; i < POOL_LIMITS.vfx; i++) {
      this.vfxPool[i].visible = false;
    }

    // 5. Fog-of-War 520u Vignette Sprite centered on player
    if (this.fogSprite) {
      const pScreenX = vw * 0.5 + (px - camX) * zoom;
      const pScreenY = vh * 0.5 + (py - camY) * TILT_Y_SCALE * zoom;
      const diam = Math.max(vw, vh) * 1.45;
      const targetDiam = Math.max(diam, fogR * 2.75 * zoom);
      this.fogSprite.position.set(pScreenX, pScreenY);
      this.fogSprite.width = targetDiam;
      this.fogSprite.height = targetDiam;
      this.fogSprite.visible = Boolean(snapshot.player?.alive);
    }

    // Record live pool counts (zero allocations)
    this.telemetry.fightersActive = fighterIdx;
    this.telemetry.shadowsActive = shadowsActive;
    this.telemetry.crownsActive = crownsActive;
    this.telemetry.nameplatesActive = nameplatesActive;
    this.telemetry.propsActive = propIdx;
    this.telemetry.destructiblesActive = destIdx;
    this.telemetry.lootActive = lootIdx;
    this.telemetry.projectilesActive = projIdx;
    this.telemetry.vfxActive = vfxIdx;
    this.telemetry.groundFxActive = groundFxIdx;

    this.app.render();
    return true;
  }

  destroy(): void {
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.boundContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.boundContextRestored);
    }
    if (this.app) {
      try {
        this.app.destroy(false, { children: true, texture: false });
      } catch {
        // ignore teardown errors
      }
      this.app = null;
    }
    this.initialized = false;
    this.contextLost = false;
    this.mode = 'C2D';
  }
}

export const sharedPixiRenderer = new PixiWorldRenderer();

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__AR_PIXI_RENDERER__ = sharedPixiRenderer;
}
