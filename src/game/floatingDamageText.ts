/**
 * Arcane Royale — Color-Coded Floating Combat Damage Text System
 *
 * Pure, zero-GC pooled floating text controller & 2.5D upright Canvas renderer.
 * Displays color-coded damage values above struck enemies scaled by damage intensity
 * (LOW, MEDIUM, HIGH, CRITICAL) alongside shield absorbs and combat callouts.
 */

export type DamageIntensity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type FloatingTextKind = 'ENEMY_DAMAGE' | 'PLAYER_DAMAGE' | 'SHIELD' | 'CALLOUT' | 'INFO';

export interface DamageIntensityStyle {
  tier: DamageIntensity;
  fillColor: string;
  accentColor: string;
  strokeColor: string;
  fontSize: number;
  fontWeight: number;
  strokeWidth: number;
  peakScale: number;
  settleScale: number;
  duration: number;
  initialVy: number;
  jitterAmp: number;
  suffix: string;
}

export const DAMAGE_INTENSITY_STYLES: Record<DamageIntensity, DamageIntensityStyle> = {
  LOW: {
    tier: 'LOW',
    fillColor: '#f1f5f9',      // Crisp Slate-White for light / chip damage
    accentColor: '#cbd5e1',
    strokeColor: 'rgba(15, 23, 42, 0.92)',
    fontSize: 14,
    fontWeight: 800,
    strokeWidth: 3.2,
    peakScale: 1.12,
    settleScale: 0.96,
    duration: 0.72,
    initialVy: -44,
    jitterAmp: 0,
    suffix: '',
  },
  MEDIUM: {
    tier: 'MEDIUM',
    fillColor: '#fde047',      // Warm Arcane Gold for solid standard hits
    accentColor: '#fef08a',
    strokeColor: 'rgba(28, 18, 4, 0.94)',
    fontSize: 16,
    fontWeight: 800,
    strokeWidth: 3.6,
    peakScale: 1.28,
    settleScale: 1.0,
    duration: 0.84,
    initialVy: -52,
    jitterAmp: 0,
    suffix: '',
  },
  HIGH: {
    tier: 'HIGH',
    fillColor: '#fb923c',      // Blazing Ember Orange for heavy hits & signature spells
    accentColor: '#fed7aa',
    strokeColor: 'rgba(41, 13, 4, 0.96)',
    fontSize: 19,
    fontWeight: 900,
    strokeWidth: 4.2,
    peakScale: 1.44,
    settleScale: 1.06,
    duration: 0.96,
    initialVy: -60,
    jitterAmp: 1.0,
    suffix: '',
  },
  CRITICAL: {
    tier: 'CRITICAL',
    fillColor: '#ff3b5c',      // Vivid Crimson Ruby for critical / burst / execute strikes
    accentColor: '#fde047',
    strokeColor: 'rgba(43, 4, 16, 0.98)',
    fontSize: 23,
    fontWeight: 900,
    strokeWidth: 4.8,
    peakScale: 1.65,
    settleScale: 1.14,
    duration: 1.12,
    initialVy: -70,
    jitterAmp: 2.2,
    suffix: '!',
  },
};

export interface ClassifyDamageOptions {
  /** Target's maximum HP (used for percentage-based intensity escalation). */
  targetMaxHp?: number;
  /** Explicit critical / backstab / execute / elemental burst flag. */
  isCritical?: boolean;
  /** Bonus reaction or wall-slam burst flag (promotes at least to HIGH). */
  isHeavySpecial?: boolean;
}

export interface DamageIntensityResult {
  tier: DamageIntensity;
  displayValue: number;
  formattedText: string;
  style: DamageIntensityStyle;
  /** Normalized intensity ratio in [0, 1] for animations or telemetry. */
  intensityRatio: number;
}

/**
 * Classifies a hit's damage amount into LOW / MEDIUM / HIGH / CRITICAL
 * using both absolute damage thresholds and optional % of target maxHp.
 */
export function classifyDamageIntensity(
  rawDamage: number,
  options: ClassifyDamageOptions = {}
): DamageIntensityResult {
  const safeDamage = Number.isFinite(rawDamage) ? Math.max(0, rawDamage) : 0;
  const displayValue = safeDamage > 0 ? Math.max(1, Math.round(safeDamage)) : 0;
  const maxHp = Number.isFinite(options.targetMaxHp) && (options.targetMaxHp as number) > 0
    ? (options.targetMaxHp as number)
    : 100;
  const hpPct = safeDamage / maxHp;

  let tier: DamageIntensity = 'LOW';

  if (options.isCritical || safeDamage >= 50 || hpPct >= 0.42) {
    tier = 'CRITICAL';
  } else if (options.isHeavySpecial || safeDamage >= 30 || hpPct >= 0.25) {
    tier = 'HIGH';
  } else if (safeDamage >= 15 || hpPct >= 0.13) {
    tier = 'MEDIUM';
  } else {
    tier = 'LOW';
  }

  const style = DAMAGE_INTENSITY_STYLES[tier];
  const formattedText = `${displayValue}${style.suffix}`;
  const intensityRatio = Math.max(0, Math.min(1, safeDamage / 60));

  return {
    tier,
    displayValue,
    formattedText,
    style,
    intensityRatio,
  };
}

export interface FloatingDamageEntry {
  active: boolean;
  seq: number;
  kind: FloatingTextKind;
  tier: DamageIntensity;
  targetId: number;
  /** World X anchor */
  x: number;
  /** World Y anchor (ground plane) */
  y: number;
  /** Upright vertical offset above world (x, y) in screen-aligned pixels (negative = up) */
  offsetY: number;
  /** Horizontal pixel offset from anchor */
  offsetX: number;
  /** Horizontal drift velocity in px/sec */
  vx: number;
  /** Vertical drift velocity in px/sec (negative = rising) */
  vy: number;
  /** Vertical deceleration (positive slows upward climb into a crisp hang) */
  gravityY: number;
  text: string;
  color: string;
  accentColor: string;
  strokeColor: string;
  fontSize: number;
  fontWeight: number;
  strokeWidth: number;
  alpha: number;
  age: number;
  duration: number;
  scale: number;
  peakScale: number;
  settleScale: number;
  jitterAmp: number;
  callout: boolean;
  damageValue: number;
}

export interface SpawnEnemyDamageOptions {
  targetId?: number;
  targetMaxHp?: number;
  /** World elevation Z of the target (e.g. airborne knockback). */
  targetZ?: number;
  /** Upright Y start offset above feet (defaults to -72 to clear sprite + HP bar + nameplate). */
  headClearancePx?: number;
  isCritical?: boolean;
  isHeavySpecial?: boolean;
  /** Optional prefix badge (e.g. '⚡ ' or ''). Defaults to clean numeral. */
  prefix?: string;
  /** Reduced motion accessibility toggle. */
  reducedMotion?: boolean;
  /** Deterministic random value in [0, 1) for tests; defaults to Math.random(). */
  rand?: number;
}

export interface SpawnGenericTextOptions {
  kind?: FloatingTextKind;
  color?: string;
  callout?: boolean;
  offsetY?: number;
  duration?: number;
  fontSize?: number;
  targetId?: number;
  rand?: number;
}

export interface ViewportCullRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const DEFAULT_POOL_CAPACITY = 64;
const DEFAULT_HEAD_CLEARANCE_PX = -72;
const POP_PHASE_SEC = 0.14;
const FADE_START_PROGRESS = 0.62;

/**
 * Evaluates the pop-in / settle scale curve and opacity at normalized age.
 */
export function evaluateFloatingTextCurves(
  age: number,
  duration: number,
  peakScale: number,
  settleScale: number,
  reducedMotion = false
): { scale: number; alpha: number } {
  const safeDur = Math.max(0.05, duration);
  const t = Math.max(0, Math.min(1, age / safeDur));

  // Opacity holds crisp at 1.0 during initial hang, then eases smoothly out.
  let alpha = 1.0;
  if (t > FADE_START_PROGRESS) {
    const fadeT = (t - FADE_START_PROGRESS) / (1 - FADE_START_PROGRESS);
    alpha = Math.max(0, 1 - fadeT * fadeT);
  }

  if (reducedMotion) {
    return { scale: settleScale, alpha };
  }

  // Elastic pop-in: fast ramp to peakScale over first 45% of POP_PHASE_SEC, then ease to settleScale
  let scale = settleScale;
  if (age < POP_PHASE_SEC) {
    const halfPop = POP_PHASE_SEC * 0.45;
    if (age <= halfPop) {
      const p = age / halfPop;
      const startScale = 0.62;
      // Smooth ease-out cubic into peak
      const eased = 1 - Math.pow(1 - p, 3);
      scale = startScale + (peakScale - startScale) * eased;
    } else {
      const p = (age - halfPop) / (POP_PHASE_SEC - halfPop);
      const eased = 1 - Math.pow(1 - p, 2);
      scale = peakScale + (settleScale - peakScale) * eased;
    }
  } else if (t > 0.78) {
    // Subtle shrink on exit tail
    const tailT = (t - 0.78) / 0.22;
    scale = settleScale * (1 - tailT * 0.08);
  }

  return { scale, alpha };
}

/**
 * Pre-allocated, zero-GC floating text pool for Arcane Royale.
 */
export class FloatingDamageTextPool {
  public readonly entries: FloatingDamageEntry[];
  private seqCounter = 0;

  constructor(capacity = DEFAULT_POOL_CAPACITY) {
    const safeCap = Math.max(8, Math.floor(capacity));
    this.entries = [];
    for (let i = 0; i < safeCap; i++) {
      this.entries.push({
        active: false,
        seq: 0,
        kind: 'ENEMY_DAMAGE',
        tier: 'LOW',
        targetId: -1,
        x: 0,
        y: 0,
        offsetY: DEFAULT_HEAD_CLEARANCE_PX,
        offsetX: 0,
        vx: 0,
        vy: -50,
        gravityY: 56,
        text: '',
        color: '#f1f5f9',
        accentColor: '#cbd5e1',
        strokeColor: 'rgba(15, 23, 42, 0.92)',
        fontSize: 14,
        fontWeight: 800,
        strokeWidth: 3.2,
        alpha: 1,
        age: 0,
        duration: 0.8,
        scale: 1,
        peakScale: 1.2,
        settleScale: 1,
        jitterAmp: 0,
        callout: false,
        damageValue: 0,
      });
    }
  }

  public clear(): void {
    for (let i = 0; i < this.entries.length; i++) {
      this.entries[i].active = false;
    }
  }

  public getActiveCount(): number {
    let count = 0;
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].active) count++;
    }
    return count;
  }

  /**
   * Acquires an inactive slot, or recycles the oldest non-callout slot (then oldest slot)
   * so high-intensity combat bursts never drop fresh hits and never allocate memory.
   */
  private acquireSlot(): FloatingDamageEntry {
    let oldestNonCallout: FloatingDamageEntry | null = null;
    let oldestAny: FloatingDamageEntry = this.entries[0];

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.active) return e;
      if (e.seq < oldestAny.seq) oldestAny = e;
      if (!e.callout && (!oldestNonCallout || e.seq < oldestNonCallout.seq)) {
        oldestNonCallout = e;
      }
    }
    return oldestNonCallout || oldestAny;
  }

  /**
   * Computes a clean fan-out offset when multiple numbers spawn on the same enemy
   * or nearby world position within a short window, preventing unreadable blobs.
   */
  private computeAntiOverlapShift(
    x: number,
    y: number,
    targetId: number,
    baseOffsetY: number
  ): { shiftX: number; shiftY: number; fanDir: number } {
    let nearbyCount = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.active || e.age > 0.36) continue;
      const sameTarget = targetId >= 0 && e.targetId === targetId;
      const closeSpatial = Math.abs(e.x - x) < 34 && Math.abs(e.y - y) < 34;
      if (sameTarget || closeSpatial) {
        nearbyCount++;
      }
    }
    if (nearbyCount === 0) {
      return { shiftX: 0, shiftY: baseOffsetY, fanDir: 0 };
    }
    // Alternate left / right fan and climb slightly higher per stacked hit
    const fanDir = nearbyCount % 2 === 1 ? 1 : -1;
    const lane = Math.min(3, Math.ceil(nearbyCount / 2));
    return {
      shiftX: fanDir * (14 * lane),
      shiftY: baseOffsetY - Math.min(3, nearbyCount) * 12,
      fanDir,
    };
  }

  /**
   * Spawns a color-coded floating damage number above an enemy based on damage intensity.
   */
  public spawnEnemyDamage(
    x: number,
    y: number,
    rawDamage: number,
    options: SpawnEnemyDamageOptions = {}
  ): FloatingDamageEntry | null {
    const classification = classifyDamageIntensity(rawDamage, {
      targetMaxHp: options.targetMaxHp,
      isCritical: options.isCritical,
      isHeavySpecial: options.isHeavySpecial,
    });
    if (classification.displayValue <= 0) return null;

    const slot = this.acquireSlot();
    const style = classification.style;
    const targetId = Number.isFinite(options.targetId) ? (options.targetId as number) : -1;
    const zLift = Number.isFinite(options.targetZ) ? Math.max(0, options.targetZ as number) : 0;
    const baseHeadOffset = (options.headClearancePx ?? DEFAULT_HEAD_CLEARANCE_PX) - zLift;
    const overlap = this.computeAntiOverlapShift(x, y, targetId, baseHeadOffset);
    const rand = typeof options.rand === 'number' ? options.rand : Math.random();
    const jitterX = (rand - 0.5) * 14;
    const horizontalDir = overlap.fanDir !== 0 ? overlap.fanDir : (rand >= 0.5 ? 1 : -1);

    this.seqCounter += 1;
    slot.active = true;
    slot.seq = this.seqCounter;
    slot.kind = 'ENEMY_DAMAGE';
    slot.tier = classification.tier;
    slot.targetId = targetId;
    slot.x = x;
    slot.y = y;
    slot.offsetX = overlap.shiftX + jitterX;
    slot.offsetY = overlap.shiftY;
    slot.vx = options.reducedMotion
      ? 0
      : horizontalDir * (12 + (classification.tier === 'CRITICAL' ? 14 : 8) * Math.abs(rand - 0.5) * 2);
    slot.vy = style.initialVy;
    slot.gravityY = Math.abs(style.initialVy) * 0.88;
    slot.text = options.prefix ? `${options.prefix}${classification.formattedText}` : classification.formattedText;
    slot.color = style.fillColor;
    slot.accentColor = style.accentColor;
    slot.strokeColor = style.strokeColor;
    slot.fontSize = style.fontSize;
    slot.fontWeight = style.fontWeight;
    slot.strokeWidth = style.strokeWidth;
    slot.alpha = 1.0;
    slot.age = 0;
    slot.duration = style.duration;
    slot.peakScale = style.peakScale;
    slot.settleScale = style.settleScale;
    slot.scale = options.reducedMotion ? style.settleScale : 0.62;
    slot.jitterAmp = options.reducedMotion ? 0 : style.jitterAmp;
    slot.callout = false;
    slot.damageValue = classification.displayValue;
    return slot;
  }

  /**
   * Spawns a generic floating combat text (shield absorb, player damage, heal, loot, reaction callout).
   */
  public spawnText(
    x: number,
    y: number,
    text: string,
    options: SpawnGenericTextOptions = {}
  ): FloatingDamageEntry {
    const slot = this.acquireSlot();
    const isCallout = Boolean(options.callout);
    const kind: FloatingTextKind = options.kind || (isCallout ? 'CALLOUT' : 'INFO');
    const rand = typeof options.rand === 'number' ? options.rand : Math.random();
    const targetId = Number.isFinite(options.targetId) ? (options.targetId as number) : -1;

    let baseOffsetY = options.offsetY;
    if (baseOffsetY === undefined) {
      if (isCallout) baseOffsetY = -88;
      else if (kind === 'SHIELD') baseOffsetY = -58;
      else if (kind === 'PLAYER_DAMAGE') baseOffsetY = -68;
      else baseOffsetY = -48;
    }

    const overlap = kind === 'SHIELD' || kind === 'PLAYER_DAMAGE'
      ? this.computeAntiOverlapShift(x, y, targetId, baseOffsetY)
      : { shiftX: 0, shiftY: baseOffsetY, fanDir: 0 };

    this.seqCounter += 1;
    slot.active = true;
    slot.seq = this.seqCounter;
    slot.kind = kind;
    slot.tier = isCallout ? 'HIGH' : 'LOW';
    slot.targetId = targetId;
    slot.x = x;
    slot.y = y;
    slot.offsetX = isCallout ? 0 : overlap.shiftX + (rand - 0.5) * 16;
    slot.offsetY = overlap.shiftY;
    slot.vx = isCallout ? 0 : overlap.fanDir * 10;
    slot.vy = isCallout ? -36 : -46;
    slot.gravityY = isCallout ? 24 : 38;
    slot.text = text;
    slot.color = options.color || '#ffedd5';
    slot.accentColor = slot.color;
    slot.strokeColor = isCallout ? 'rgba(2, 6, 23, 0.94)' : 'rgba(2, 6, 23, 0.88)';
    slot.fontSize = options.fontSize ?? (isCallout ? 15 : 14);
    slot.fontWeight = isCallout ? 900 : 800;
    slot.strokeWidth = isCallout ? 4.0 : 3.2;
    slot.alpha = 1.0;
    slot.age = 0;
    slot.duration = options.duration ?? (isCallout ? 1.25 : 0.78);
    slot.peakScale = isCallout ? 1.2 : 1.12;
    slot.settleScale = 1.0;
    slot.scale = 1.0;
    slot.jitterAmp = 0;
    slot.callout = isCallout;
    slot.damageValue = 0;
    return slot;
  }

  /**
   * Advances all active floating texts in-place (zero allocations).
   */
  public step(deltaTime: number, reducedMotion = false): void {
    const dt = Number.isFinite(deltaTime) ? Math.max(0, Math.min(0.05, deltaTime)) : 0;
    if (dt <= 0) return;

    const damp = Math.pow(0.88, dt * 60);
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.active) continue;

      e.age += dt;
      if (e.age >= e.duration) {
        e.active = false;
        e.alpha = 0;
        continue;
      }

      e.offsetX += e.vx * dt;
      e.vx *= damp;
      e.offsetY += e.vy * dt;
      // Gently decelerate upward motion without ever falling back down over the enemy
      e.vy = Math.min(-6, e.vy + e.gravityY * dt);

      const curves = evaluateFloatingTextCurves(
        e.age,
        e.duration,
        e.peakScale,
        e.settleScale,
        reducedMotion
      );
      e.scale = curves.scale;
      e.alpha = curves.alpha;
    }
  }

  /**
   * Renders all visible active floating texts upright inside the 2.5D pitched world transform.
   * Zero `shadowBlur`, zero allocations, frustum-culled to the camera viewport.
   */
  public renderToCanvas2D(
    ctx: CanvasRenderingContext2D,
    invCameraPitch: number,
    cullRect?: ViewportCullRect
  ): number {
    let drawn = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.active || e.alpha <= 0.01) continue;

      if (cullRect) {
        if (
          e.x < cullRect.left ||
          e.x > cullRect.right ||
          e.y < cullRect.top ||
          e.y > cullRect.bottom
        ) {
          continue;
        }
      }

      // Brief impact shake during the first 100ms on HIGH / CRITICAL strikes
      let shakeX = 0;
      if (e.jitterAmp > 0 && e.age < 0.11) {
        const decay = 1 - e.age / 0.11;
        shakeX = Math.sin(e.age * 135 + e.seq * 2.1) * e.jitterAmp * decay;
      }

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, e.alpha));
      ctx.translate(e.x, e.y);
      // Compensate for the 45-degree 2.5D camera pitch so numerals render crisp & upright
      ctx.scale(1.0, invCameraPitch);
      ctx.translate(e.offsetX + shakeX, e.offsetY);
      if (Math.abs(e.scale - 1) > 0.002) {
        ctx.scale(e.scale, e.scale);
      }

      ctx.font = `${e.fontWeight} ${e.fontSize}px system-ui, -apple-system, sans-serif`;

      // Extra high-contrast outer accent halo for CRITICAL strikes (no shadowBlur!)
      if (e.kind === 'ENEMY_DAMAGE' && e.tier === 'CRITICAL') {
        ctx.strokeStyle = e.accentColor;
        ctx.lineWidth = e.strokeWidth + 2.2;
        ctx.strokeText(e.text, 0, 0);
      }

      ctx.strokeStyle = e.strokeColor;
      ctx.lineWidth = e.strokeWidth;
      ctx.strokeText(e.text, 0, 0);

      ctx.fillStyle = e.color;
      ctx.fillText(e.text, 0, 0);
      ctx.restore();
      drawn++;
    }

    ctx.textBaseline = 'alphabetic';
    return drawn;
  }
}

export function createFloatingDamageTextPool(capacity = DEFAULT_POOL_CAPACITY): FloatingDamageTextPool {
  return new FloatingDamageTextPool(capacity);
}

// ============================================================================
// WINDOW BRIDGE FOR ARCANE ROYALE ENGINE (index.html)
// ============================================================================
export const FloatingDamageTextBridge = {
  DAMAGE_INTENSITY_STYLES,
  classifyDamageIntensity,
  evaluateFloatingTextCurves,
  FloatingDamageTextPool,
  createFloatingDamageTextPool,
  livePool: null as FloatingDamageTextPool | null,
};

if (typeof window !== 'undefined') {
  (window as unknown as { __AR_DAMAGE_TEXT__?: typeof FloatingDamageTextBridge }).__AR_DAMAGE_TEXT__ =
    FloatingDamageTextBridge;
  window.dispatchEvent(new CustomEvent('ar:damage-text-ready', { detail: FloatingDamageTextBridge }));
}
