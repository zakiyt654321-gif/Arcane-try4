// ============================================================================
// ARCANE ROYALE — PURE LOOT VISUALS & COMBAT ANIMATION MATH (ZERO-GC)
// ============================================================================
// Pure, DOM-free helpers for resolving loot 3D archetypes, rarity styling,
// loot hover/spawn/beacon animations, and fighter procedural motion states.
// Tested directly via `node:test`.
// ============================================================================

export const LOOT_ARCHETYPES = [
  'gold',
  'gem',
  'xp',
  'medkit',
  'mana',
  'shield',
  'haste',
  'bomb',
] as const;

export type LootArchetype = (typeof LOOT_ARCHETYPES)[number];

export interface LootRarityStyle {
  key: 'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY';
  rank: number;
  hex: number;
  cssColor: string;
  glowHex: number;
  beaconHeight: number;
  beaconRadius: number;
  beaconOpacity: number;
  ringOpacity: number;
  pulseSpeed: number;
  spinSpeed: number;
  scaleMul: number;
  emissiveBoost: number;
}

const RARITY_STYLES: Readonly<Record<'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY', LootRarityStyle>> = Object.freeze({
  COMMON: Object.freeze({
    key: 'COMMON',
    rank: 1,
    hex: 0xcbd5e1,
    cssColor: '#cbd5e1',
    glowHex: 0x94a3b8,
    beaconHeight: 1.4,
    beaconRadius: 1.05,
    beaconOpacity: 0.14,
    ringOpacity: 0.42,
    pulseSpeed: 2.2,
    spinSpeed: 1.45,
    scaleMul: 1.0,
    emissiveBoost: 0.25,
  }),
  RARE: Object.freeze({
    key: 'RARE',
    rank: 2,
    hex: 0x38bdf8,
    cssColor: '#38bdf8',
    glowHex: 0x0ea5e9,
    beaconHeight: 3.1,
    beaconRadius: 1.25,
    beaconOpacity: 0.26,
    ringOpacity: 0.62,
    pulseSpeed: 3.0,
    spinSpeed: 1.85,
    scaleMul: 1.08,
    emissiveBoost: 0.42,
  }),
  EPIC: Object.freeze({
    key: 'EPIC',
    rank: 3,
    hex: 0xc084fc,
    cssColor: '#c084fc',
    glowHex: 0xa855f7,
    beaconHeight: 4.5,
    beaconRadius: 1.4,
    beaconOpacity: 0.36,
    ringOpacity: 0.78,
    pulseSpeed: 3.8,
    spinSpeed: 2.25,
    scaleMul: 1.15,
    emissiveBoost: 0.58,
  }),
  LEGENDARY: Object.freeze({
    key: 'LEGENDARY',
    rank: 4,
    hex: 0xfbbf24,
    cssColor: '#fbbf24',
    glowHex: 0xf59e0b,
    beaconHeight: 6.2,
    beaconRadius: 1.58,
    beaconOpacity: 0.46,
    ringOpacity: 0.92,
    pulseSpeed: 4.6,
    spinSpeed: 2.65,
    scaleMul: 1.22,
    emissiveBoost: 0.76,
  }),
});

export const LOOT_ARCHETYPE_DEFAULT_COLOR: Readonly<Record<LootArchetype, number>> = Object.freeze({
  gold: 0xfbbf24,
  gem: 0x38bdf8,
  xp: 0xfde047,
  medkit: 0xf87171,
  mana: 0x60a5fa,
  shield: 0x22d3ee,
  haste: 0xf59e0b,
  bomb: 0xe879f9,
});

export function resolveLootArchetype(type?: string, kind?: string): LootArchetype {
  const token = String(type || kind || '').trim().toUpperCase();
  if (token === 'GOLD' || token === 'COIN' || token === 'COINS') return 'gold';
  if (token === 'GEMS' || token === 'GEM' || token === 'CRYSTAL') return 'gem';
  if (token === 'XP' || token === 'ORB' || token === 'RELIC') return 'xp';
  if (token === 'MEDKIT' || token === 'HEAL' || token === 'HEALTH' || token === 'POTION') return 'medkit';
  if (token === 'MANA' || token === 'MP' || token === 'ELIXIR') return 'mana';
  if (token === 'SHIELD' || token === 'ARMOR' || token === 'TONIC') return 'shield';
  if (token === 'HASTE' || token === 'SPEED' || token === 'BOOST') return 'haste';
  if (token === 'BOMB' || token === 'GRENADE' || token === 'ARCANE_BOMB') return 'bomb';
  return 'gold';
}

export function resolveLootRarityStyle(rarity?: string, archetype?: LootArchetype): LootRarityStyle {
  const token = String(rarity || '').trim().toUpperCase();
  if (token === 'LEGENDARY') return RARITY_STYLES.LEGENDARY;
  if (token === 'EPIC') return RARITY_STYLES.EPIC;
  if (token === 'RARE') return RARITY_STYLES.RARE;
  if (token === 'COMMON') {
    if (archetype === 'gem') return RARITY_STYLES.RARE;
    if (archetype === 'xp') return RARITY_STYLES.EPIC;
    return RARITY_STYLES.COMMON;
  }
  if (archetype === 'gem') return RARITY_STYLES.RARE;
  if (archetype === 'xp') return RARITY_STYLES.EPIC;
  return RARITY_STYLES.COMMON;
}

export interface LootAnimInput {
  time: number;
  index: number;
  z: number;
  vz: number;
  bounceCount: number;
  archetype: LootArchetype;
  rarity: LootRarityStyle;
  reducedMotion: boolean;
}

export interface LootAnimOut {
  bobY: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  glint: number;
  beaconHeight: number;
  beaconRadius: number;
  beaconOpacity: number;
  ringOpacity: number;
}

export function createLootAnimOut(): LootAnimOut {
  return {
    bobY: 0,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    glint: 1,
    beaconHeight: 1.5,
    beaconRadius: 1.1,
    beaconOpacity: 0.2,
    ringOpacity: 0.5,
  };
}

/**
 * Computes zero-GC transform & rarity beacon animation state for a loot item.
 * Handles airborne spawn arc tumble, landing squash-stretch, hover bob, and pulse.
 */
export function computeLootAnimState(input: LootAnimInput, out: LootAnimOut): LootAnimOut {
  const { time, index, z, vz, archetype, rarity, reducedMotion } = input;
  const phase = index * 1.37;
  const baseScale = rarity.scaleMul * (archetype === 'gold' ? 0.96 : archetype === 'xp' ? 1.06 : 1.02);

  if (reducedMotion) {
    out.bobY = 0.28;
    out.rotX = archetype === 'shield' ? -0.14 : archetype === 'medkit' ? 0 : 0.08;
    out.rotY = phase * 0.6;
    out.rotZ = 0;
    out.scaleX = baseScale;
    out.scaleY = baseScale;
    out.scaleZ = baseScale;
    out.glint = 1.0;
    out.beaconHeight = rarity.beaconHeight * 0.85;
    out.beaconRadius = rarity.beaconRadius;
    out.beaconOpacity = rarity.beaconOpacity * 0.78;
    out.ringOpacity = rarity.ringOpacity * 0.85;
    return out;
  }

  const airborne = z > 2.5 || Math.abs(vz) > 22;
  const hoverWave = Math.sin(time * (2.5 + rarity.rank * 0.35) + phase);
  const pulse = 0.5 + 0.5 * Math.sin(time * rarity.pulseSpeed + phase * 1.4);

  out.bobY = airborne ? 0.1 : 0.32 + hoverWave * 0.22;

  // Distinct per-archetype heroic silhouettes & spins
  let rx = 0;
  let ry = time * rarity.spinSpeed + phase;
  let rz = 0;

  if (archetype === 'gold') {
    ry = time * (rarity.spinSpeed + 0.95) + phase;
    rz = Math.sin(time * 2.1 + phase) * 0.1;
  } else if (archetype === 'gem' || archetype === 'xp') {
    rx = Math.sin(time * 1.9 + phase) * 0.18;
    rz = Math.cos(time * 1.6 + phase) * 0.14;
    ry = time * (rarity.spinSpeed + 0.45) + phase;
  } else if (archetype === 'medkit') {
    ry = time * 1.15 + phase;
    rz = Math.sin(time * 2.0 + phase) * 0.07;
  } else if (archetype === 'mana' || archetype === 'haste') {
    rx = Math.sin(time * 2.2 + phase) * 0.09;
    rz = Math.sin(time * 1.7 + phase) * 0.12;
  } else if (archetype === 'shield') {
    rx = -0.12 + Math.sin(time * 1.8 + phase) * 0.06;
    ry = time * 1.25 + phase;
  } else if (archetype === 'bomb') {
    rx = Math.sin(time * 4.2 + phase) * 0.08;
    rz = Math.cos(time * 3.8 + phase) * 0.12;
    ry = time * 1.9 + phase;
  }

  // Airborne spawn arc tumble + velocity squash-stretch
  let stretchY = 1.0;
  let squashXZ = 1.0;
  if (airborne) {
    const velNorm = Math.max(-1, Math.min(1, vz / 180));
    stretchY = 1.0 + Math.abs(velNorm) * 0.22;
    squashXZ = 1.0 - Math.abs(velNorm) * 0.12;
    rx += velNorm * 0.42;
    ry += time * 3.4;
  } else if (archetype === 'bomb') {
    const tick = 0.045 * Math.sin(time * 8.5 + phase);
    stretchY += tick;
    squashXZ += tick;
  } else {
    const breathe = 0.03 * Math.sin(time * 3.6 + phase);
    stretchY += breathe;
    squashXZ -= breathe * 0.45;
  }

  out.rotX = rx;
  out.rotY = ry;
  out.rotZ = rz;
  out.glint = 0.92 + pulse * (0.14 + rarity.rank * 0.04);
  out.scaleX = baseScale * squashXZ * out.glint;
  out.scaleY = baseScale * stretchY * out.glint;
  out.scaleZ = baseScale * squashXZ * out.glint;

  // Height attenuation when airborne keeps beam anchored tightly to ground shadow
  const groundFade = airborne ? Math.max(0.28, 1.0 - z / 90) : 1.0;
  out.beaconHeight = rarity.beaconHeight * (0.86 + pulse * 0.26) * groundFade;
  out.beaconRadius = rarity.beaconRadius * (0.94 + pulse * 0.14);
  out.beaconOpacity = rarity.beaconOpacity * (0.76 + pulse * 0.42) * groundFade;
  out.ringOpacity = rarity.ringOpacity * (0.72 + pulse * 0.36) * groundFade;
  return out;
}

export interface FighterAnimInput {
  time: number;
  index: number;
  animState?: string;
  isDashing?: boolean;
  hitFlash?: number;
  squashAmount?: number;
  hpRatio: number;
  facingAngle: number;
  reducedMotion: boolean;
}

export interface FighterAnimOut {
  bobY: number;
  tiltZ: number;
  scaleX: number;
  scaleY: number;
  tintR: number;
  tintG: number;
  tintB: number;
  auraPulse: number;
  lowHpPulse: number;
  isLowHp: boolean;
}

export function createFighterAnimOut(): FighterAnimOut {
  return {
    bobY: 0,
    tiltZ: 0,
    scaleX: 1,
    scaleY: 1,
    tintR: 1,
    tintG: 1,
    tintB: 1,
    auraPulse: 1,
    lowHpPulse: 0,
    isLowHp: false,
  };
}

/**
 * Computes zero-GC expressive procedural animation for champion sprite billboards:
 * idle breathing, stride bob + lean sway, dash stretch/lean, attack snap lunge,
 * hit-flash knockback tilt, and low-HP urgent pulse.
 */
export function computeFighterAnimState(input: FighterAnimInput, out: FighterAnimOut): FighterAnimOut {
  const { time, index, animState, isDashing, hitFlash, squashAmount, hpRatio, facingAngle, reducedMotion } = input;
  const sq = Math.max(-0.22, Math.min(0.28, squashAmount || 0));
  const isWalk = animState === 'walk';
  const isAttack = animState === 'attack';
  const isHit = (hitFlash || 0) > 0.05;
  const isLowHp = hpRatio > 0 && hpRatio <= 0.28;
  const faceSign = Math.cos(facingAngle || 0) >= 0 ? 1 : -1;

  out.isLowHp = isLowHp;

  if (reducedMotion) {
    out.bobY = 0;
    out.tiltZ = 0;
    out.scaleX = 1 + sq * 0.4;
    out.scaleY = 1 - sq * 0.3;
    out.tintR = isHit ? 1.18 : 1.0;
    out.tintG = isHit ? 0.65 : 1.0;
    out.tintB = isHit ? 0.65 : 1.0;
    out.auraPulse = 1.0;
    out.lowHpPulse = isLowHp ? 0.6 : 0;
    return out;
  }

  const phase = index * 1.13;
  const breath = Math.sin(time * 2.9 + phase) * 0.026;
  const strideWave = Math.sin(time * 14.5 + phase);
  const strideAbs = Math.abs(strideWave);

  let bobY = isWalk ? strideAbs * 0.24 : breath * 1.65;
  let tiltZ = 0;
  let dashStretchX = 0;
  let dashStretchY = 0;
  let atkPulseX = 0;
  let atkPulseY = 0;

  if (isWalk) {
    tiltZ = strideWave * 0.065;
  } else {
    tiltZ = Math.sin(time * 1.9 + phase) * 0.016;
  }

  if (isDashing) {
    dashStretchX = 0.16;
    dashStretchY = -0.07;
    tiltZ += -faceSign * 0.18;
    bobY += 0.14;
  }

  if (isAttack) {
    const snap = 0.5 + 0.5 * Math.sin(time * 24.0 + phase);
    atkPulseX = 0.1 + snap * 0.06;
    atkPulseY = 0.03 + snap * 0.04;
    tiltZ += -faceSign * (0.09 + snap * 0.06);
  }

  if (isHit) {
    const hitAmt = Math.min(1, hitFlash || 0);
    tiltZ += faceSign * 0.16 * hitAmt;
    bobY += 0.08 * hitAmt;
  }

  const lowHpWave = isLowHp ? 0.5 + 0.5 * Math.sin(time * 8.5 + phase) : 0;
  out.bobY = bobY;
  out.tiltZ = Math.max(-0.28, Math.min(0.28, tiltZ));
  out.scaleX = 1 + sq * 0.55 - breath * 0.55 + dashStretchX + atkPulseX;
  out.scaleY = 1 - sq * 0.45 + breath + dashStretchY + atkPulseY;

  if (isHit) {
    out.tintR = 1.24;
    out.tintG = 0.68;
    out.tintB = 0.68;
  } else if (isDashing) {
    out.tintR = 0.9;
    out.tintG = 1.08;
    out.tintB = 1.22;
  } else if (isLowHp && lowHpWave > 0.45) {
    out.tintR = 1.08;
    out.tintG = 0.88;
    out.tintB = 0.88;
  } else {
    out.tintR = 1.0;
    out.tintG = 1.0;
    out.tintB = 1.0;
  }

  out.lowHpPulse = lowHpWave;
  out.auraPulse = isLowHp
    ? 0.92 + 0.18 * lowHpWave
    : 0.93 + 0.09 * Math.sin(time * 5.0 + phase);
  return out;
}
