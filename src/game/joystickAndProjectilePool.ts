export interface Vector2 {
  x: number;
  y: number;
}

export interface JoystickStateSnapshot {
  active: boolean;
  centerX: number;
  centerY: number;
  maxRange: number;
  deadzoneRatio: number;
  knobX: number;
  knobY: number;
  x: number;
  y: number;
  magnitude: number;
  angle: number;
}

export interface FighterTarget {
  id?: string | number;
  x: number;
  y: number;
  radius: number;
  isAlive: boolean;
  isPlayer?: boolean;
  isSquadMate?: boolean;
  hp?: number;
  takeDamage: (
    amount: number,
    attacker: FighterTarget | null,
    isProjectile?: boolean,
    knockback?: number,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface ProjectileInitOptions {
  x: number;
  y: number;
  angle: number;
  speed: number;
  damage: number;
  owner: FighterTarget | null;
  type?: string;
  pierce?: number;
  maxRange?: number;
  isWave?: boolean;
  lifespan?: number;
  radius?: number;
  width?: number;
  height?: number;
  color?: string;
  z?: number;
}

export interface ProjectileObstacle {
  x: number;
  y: number;
  w: number;
  h: number;
  zHeight?: number;
}

export interface ProjectileStaticProp {
  x: number;
  y: number;
  collisionRadius: number;
  zHeight?: number;
}

export interface ProjectileHitCallbacks {
  onExpire?: (projectile: Projectile) => void;
  onObstacleHit?: (projectile: Projectile) => void;
  onPropHit?: (projectile: Projectile, prop: ProjectileStaticProp) => void;
  onFighterHit?: (projectile: Projectile, target: FighterTarget) => void;
  onBombPlant?: (projectile: Projectile, target: FighterTarget) => void;
}

/**
 * Shortest Euclidean distance from point (px, py) to line segment (x1, y1)-(x2, y2).
 * Used for swept projectile-to-fighter collision checks so fast projectiles cannot tunnel.
 */
export function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Virtual joystick movement controller with radial deadzone, circular range clamping,
 * smooth quadratic analog acceleration curve, touch/pointer isolation, and keyboard merge.
 */
export class VirtualJoystickController {
  public active = false;
  public pointerId: number | null = null;
  public touchId: number | null = null;
  public centerX = 0;
  public centerY = 0;
  public maxRange: number;
  public deadzoneRatio: number;
  public knobX = 0;
  public knobY = 0;
  public x = 0;
  public y = 0;
  public magnitude = 0;
  public angle = 0;

  constructor(maxRange = 45, deadzoneRatio = 0.1) {
    this.maxRange = Math.max(16, maxRange);
    this.deadzoneRatio = Math.max(0, Math.min(0.5, deadzoneRatio));
  }

  public setBounds(centerX: number, centerY: number, maxRange?: number): void {
    this.centerX = centerX;
    this.centerY = centerY;
    if (typeof maxRange === 'number' && Number.isFinite(maxRange)) {
      this.maxRange = Math.max(16, maxRange);
    }
  }

  public startTouch(touchId: number, clientX: number, clientY: number): boolean {
    if (this.active) return false;
    this.active = true;
    this.touchId = touchId;
    this.pointerId = null;
    this.update(clientX, clientY);
    return true;
  }

  public startPointer(pointerId: number, clientX: number, clientY: number): boolean {
    if (this.active) return false;
    this.active = true;
    this.pointerId = pointerId;
    this.touchId = null;
    this.update(clientX, clientY);
    return true;
  }

  public update(clientX: number, clientY: number): Vector2 {
    let dx = clientX - this.centerX;
    let dy = clientY - this.centerY;
    let distance = Math.hypot(dx, dy);
    const maxRange = this.maxRange > 0 ? this.maxRange : 45;
    const deadzone = maxRange * this.deadzoneRatio;

    if (distance > maxRange) {
      const scale = maxRange / distance;
      dx *= scale;
      dy *= scale;
      distance = maxRange;
    }

    this.knobX = dx;
    this.knobY = dy;

    if (distance < deadzone || distance <= 1e-6) {
      this.x = 0;
      this.y = 0;
      this.magnitude = 0;
      return { x: 0, y: 0 };
    }

    const remapped = Math.min(1, (distance - deadzone) / Math.max(1e-6, maxRange - deadzone));
    const curved = remapped * remapped;
    const dirX = dx / distance;
    const dirY = dy / distance;

    this.x = dirX * curved;
    this.y = dirY * curved;
    this.magnitude = curved;
    this.angle = Math.atan2(dirY, dirX);

    return { x: this.x, y: this.y };
  }

  public releaseTouch(touchId: number): boolean {
    if (!this.active || this.touchId !== touchId) return false;
    this.reset();
    return true;
  }

  public releasePointer(pointerId: number): boolean {
    if (!this.active || this.pointerId !== pointerId) return false;
    this.reset();
    return true;
  }

  public reset(): void {
    this.active = false;
    this.pointerId = null;
    this.touchId = null;
    this.knobX = 0;
    this.knobY = 0;
    this.x = 0;
    this.y = 0;
    this.magnitude = 0;
  }

  public getCombinedVector(keyX = 0, keyY = 0): Vector2 {
    let vx = this.x + keyX;
    let vy = this.y + keyY;
    const len = Math.hypot(vx, vy);
    if (len > 1) {
      vx /= len;
      vy /= len;
    }
    return { x: vx, y: vy };
  }

  public getSnapshot(): JoystickStateSnapshot {
    return {
      active: this.active,
      centerX: this.centerX,
      centerY: this.centerY,
      maxRange: this.maxRange,
      deadzoneRatio: this.deadzoneRatio,
      knobX: this.knobX,
      knobY: this.knobY,
      x: this.x,
      y: this.y,
      magnitude: this.magnitude,
      angle: this.angle,
    };
  }
}

export const DEFAULT_MAX_PROJECTILES = 300;
export const DEFAULT_MAX_PROJECTILE_TRAIL = 24;

/**
 * Pooled projectile entity with range enforcement, damage delivery, pierce support,
 * wave taper, trail ring buffer, and swept collision detection against fighter objects.
 */
export class Projectile {
  public active = false;
  public x = 0;
  public y = 0;
  public z = 18;
  public vx = 0;
  public vy = 0;
  public radius = 10;
  public damage = 0;
  public owner: FighterTarget | null = null;
  public lifespan = 0;
  public type = 'NORMAL';
  public pierce = 0;
  public color = '#ffffff';
  public originX = 0;
  public originY = 0;
  public maxRange = 600;
  public distanceTraveled = 0;
  public width = 0;
  public height = 0;
  public isWave = false;
  public hitEntities: FighterTarget[] = [];
  public trailPoints: Vector2[];
  public trailCount = 0;
  public lastTrailX = 0;
  public lastTrailY = 0;
  private readonly _hitMetaScratch: {
    kind: string;
    projectileType: string;
    color: string;
    originX: number;
    originY: number;
    hitX: number;
    hitY: number;
    vx: number;
    vy: number;
    trailPoints: Vector2[];
    trailCount: number;
    damage: number;
  };

  constructor(maxTrailPoints = DEFAULT_MAX_PROJECTILE_TRAIL) {
    this.trailPoints = [];
    for (let i = 0; i < maxTrailPoints; i++) {
      this.trailPoints.push({ x: 0, y: 0 });
    }
    this._hitMetaScratch = {
      kind: 'PROJECTILE',
      projectileType: 'NORMAL',
      color: '#ffffff',
      originX: 0,
      originY: 0,
      hitX: 0,
      hitY: 0,
      vx: 0,
      vy: 0,
      trailPoints: this.trailPoints,
      trailCount: 0,
      damage: 0,
    };
  }

  public init(opts: ProjectileInitOptions): this {
    this.active = true;
    this.x = opts.x;
    this.y = opts.y;
    this.z = opts.z ?? 18;
    this.originX = opts.x;
    this.originY = opts.y;
    this.vx = Math.cos(opts.angle) * opts.speed;
    this.vy = Math.sin(opts.angle) * opts.speed;
    this.damage = opts.damage;
    this.owner = opts.owner;
    this.type = opts.type ?? 'NORMAL';
    this.lifespan = opts.lifespan ?? (this.type === 'BOMB' ? 0.65 : 2.5);
    this.pierce = opts.pierce ?? 0;
    this.maxRange = opts.maxRange ?? 600;
    this.distanceTraveled = 0;
    this.isWave = Boolean(opts.isWave);
    this.hitEntities.length = 0;
    this.trailCount = 1;
    if (this.trailPoints.length > 0) {
      this.trailPoints[0].x = opts.x;
      this.trailPoints[0].y = opts.y;
    }
    this.lastTrailX = opts.x;
    this.lastTrailY = opts.y;

    if (this.isWave) {
      this.radius = opts.radius ?? 28;
      this.width = opts.width ?? 65;
      this.height = opts.height ?? 24;
      this.color = opts.color ?? '#38bdf8';
    } else if (this.type === 'EMBER') {
      this.radius = opts.radius ?? 16;
      this.color = opts.color ?? '#f97316';
    } else if (this.type === 'AQUA') {
      this.radius = opts.radius ?? 13;
      this.color = opts.color ?? '#38bdf8';
    } else if (this.type === 'SHADOW') {
      this.radius = opts.radius ?? 12;
      this.color = opts.color ?? '#c084fc';
    } else if (this.type === 'MANA') {
      this.radius = opts.radius ?? 7;
      this.color = opts.color ?? '#67e8f9';
    } else if (this.type === 'BOMB') {
      this.radius = opts.radius ?? 11;
      this.color = opts.color ?? '#f43f5e';
    } else {
      this.radius = opts.radius ?? 14;
      this.color = opts.color ?? '#ffffff';
    }
    return this;
  }

  public deactivate(): void {
    this.active = false;
    this.owner = null;
    this.hitEntities.length = 0;
  }

  public hasExceededRange(): boolean {
    return this.maxRange > 0 && this.distanceTraveled >= this.maxRange;
  }

  public isOutOfBounds(arenaWidth: number, arenaHeight: number): boolean {
    return this.x < 0 || this.x > arenaWidth || this.y < 0 || this.y > arenaHeight;
  }

  /**
   * Advances projectile position using 60Hz-normalized step, updates trail buffer & wave taper,
   * and returns whether the projectile remains alive within lifespan, maxRange, and arena bounds.
   */
  public step(deltaTime: number, arenaWidth: number, arenaHeight: number): {
    prevX: number;
    prevY: number;
    expired: boolean;
  } {
    const prevX = this.x;
    const prevY = this.y;

    this.x += this.vx * (deltaTime * 60);
    this.y += this.vy * (deltaTime * 60);
    this.lifespan -= deltaTime;

    if (
      this.trailCount < this.trailPoints.length &&
      Math.hypot(this.x - this.lastTrailX, this.y - this.lastTrailY) >= 28
    ) {
      this.trailPoints[this.trailCount].x = this.x;
      this.trailPoints[this.trailCount].y = this.y;
      this.trailCount++;
      this.lastTrailX = this.x;
      this.lastTrailY = this.y;
    }

    this.distanceTraveled = Math.hypot(this.x - this.originX, this.y - this.originY);

    if (this.isWave && this.maxRange > 0) {
      const waveTaper = Math.max(0.62, 1.0 - 0.38 * Math.min(1, this.distanceTraveled / this.maxRange));
      this.radius = 28 * waveTaper;
      this.width = 65 * waveTaper;
    }

    const expired =
      this.lifespan <= 0 ||
      this.hasExceededRange() ||
      this.isOutOfBounds(arenaWidth, arenaHeight);

    return { prevX, prevY, expired };
  }

  public canHitFighter(fighter: FighterTarget | null | undefined): boolean {
    if (!this.active || !fighter || !fighter.isAlive) return false;
    if (fighter === this.owner) return false;
    if (
      (fighter.isPlayer || fighter.isSquadMate) &&
      this.owner &&
      (this.owner.isPlayer || this.owner.isSquadMate)
    ) {
      return false;
    }
    return !this.hitEntities.includes(fighter);
  }

  public getHitDistance(fighter: FighterTarget): number {
    return this.isWave
      ? this.radius + fighter.radius + 25
      : this.radius + fighter.radius + 10;
  }

  public checkFighterCollision(
    fighter: FighterTarget,
    prevX: number,
    prevY: number,
  ): boolean {
    if (!this.canHitFighter(fighter)) return false;
    const hitDist = this.getHitDistance(fighter);
    return distancePointToSegment(fighter.x, fighter.y, prevX, prevY, this.x, this.y) < hitDist;
  }

  /**
   * Resolves a confirmed hit against a fighter object: tracks hit deduplication,
   * plants bombs without premature damage, delivers projectile damage, and decrements pierce or deactivates.
   * Returns true if the projectile was deactivated (stopped) by this hit.
   */
  public resolveFighterHit(
    fighter: FighterTarget,
    callbacks?: ProjectileHitCallbacks,
  ): boolean {
    this.hitEntities.push(fighter);

    if (this.type === 'BOMB') {
      this.vx = 0;
      this.vy = 0;
      callbacks?.onBombPlant?.(this, fighter);
      return true;
    }

    const meta = this._hitMetaScratch;
    meta.kind = 'PROJECTILE';
    meta.projectileType = this.type;
    meta.color = this.color;
    meta.originX = this.originX;
    meta.originY = this.originY;
    meta.hitX = fighter.x;
    meta.hitY = fighter.y;
    meta.vx = this.vx;
    meta.vy = this.vy;
    meta.trailPoints = this.trailPoints;
    meta.trailCount = this.trailCount;
    meta.damage = this.damage;

    fighter.takeDamage(this.damage, this.owner, true, 12, meta);

    callbacks?.onFighterHit?.(this, fighter);

    if (this.pierce > 0) {
      this.pierce--;
      return false;
    }

    this.deactivate();
    return true;
  }
}

/**
 * Fixed-capacity zero-GC object pool for Projectile instances.
 */
export class ProjectilePool {
  public readonly items: Projectile[];
  public readonly capacity: number;

  constructor(
    capacity = DEFAULT_MAX_PROJECTILES,
    maxTrailPoints = DEFAULT_MAX_PROJECTILE_TRAIL,
  ) {
    this.capacity = Math.max(1, capacity);
    this.items = [];
    for (let i = 0; i < this.capacity; i++) {
      this.items.push(new Projectile(maxTrailPoints));
    }
  }

  public spawn(opts: ProjectileInitOptions): Projectile | null {
    for (let i = 0; i < this.items.length; i++) {
      const p = this.items[i];
      if (!p.active) {
        return p.init(opts);
      }
    }
    return null;
  }

  public releaseAll(): void {
    for (let i = 0; i < this.items.length; i++) {
      this.items[i].deactivate();
    }
  }

  public getActiveCount(): number {
    let active = 0;
    for (let i = 0; i < this.items.length; i++) {
      if (this.items[i].active) active++;
    }
    return active;
  }

  public updateAll(
    deltaTime: number,
    arenaWidth: number,
    arenaHeight: number,
    fighters: readonly FighterTarget[],
    obstacles: readonly ProjectileObstacle[] = [],
    staticProps: readonly ProjectileStaticProp[] = [],
    callbacks?: ProjectileHitCallbacks,
  ): void {
    for (let i = 0; i < this.items.length; i++) {
      const p = this.items[i];
      if (!p.active) continue;

      const { prevX, prevY, expired } = p.step(deltaTime, arenaWidth, arenaHeight);
      if (expired) {
        if (callbacks?.onExpire) {
          callbacks.onExpire(p);
        } else {
          p.deactivate();
        }
        continue;
      }

      let hitWall = false;
      for (let k = 0; k < obstacles.length; k++) {
        const obs = obstacles[k];
        if (p.x > obs.x && p.x < obs.x + obs.w && p.y > obs.y && p.y < obs.y + obs.h) {
          if ((p.z || 16) >= (obs.zHeight ?? 30)) continue;
          if (p.type === 'BOMB') {
            p.vx = 0;
            p.vy = 0;
          } else {
            p.deactivate();
          }
          hitWall = true;
          callbacks?.onObstacleHit?.(p);
          break;
        }
      }

      if (!hitWall) {
        for (let k = 0; k < staticProps.length; k++) {
          const prop = staticProps[k];
          if ((p.z || 16) >= (prop.zHeight ?? 64)) continue;
          const hitR = prop.collisionRadius + p.radius * 0.65;
          if (Math.abs(p.x - prop.x) > hitR + 24 || Math.abs(p.y - prop.y) > hitR + 24) continue;
          if (distancePointToSegment(prop.x, prop.y, prevX, prevY, p.x, p.y) < hitR) {
            if (p.type === 'BOMB') {
              p.vx = 0;
              p.vy = 0;
            } else {
              p.deactivate();
            }
            hitWall = true;
            callbacks?.onPropHit?.(p, prop);
            break;
          }
        }
      }
      if (hitWall) continue;

      for (let j = 0; j < fighters.length; j++) {
        const target = fighters[j];
        if (p.checkFighterCollision(target, prevX, prevY)) {
          const stopped = p.resolveFighterHit(target, callbacks);
          if (stopped) break;
        }
      }
    }
  }
}
