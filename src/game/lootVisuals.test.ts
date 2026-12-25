import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOOT_ARCHETYPES,
  resolveLootArchetype,
  resolveLootRarityStyle,
  createLootAnimOut,
  computeLootAnimState,
  createFighterAnimOut,
  computeFighterAnimState,
} from './lootVisuals.ts';

test('resolveLootArchetype maps every real Arcane Royale loot type distinctly', () => {
  assert.equal(resolveLootArchetype('GOLD'), 'gold');
  assert.equal(resolveLootArchetype('GEMS'), 'gem');
  assert.equal(resolveLootArchetype('XP'), 'xp');
  assert.equal(resolveLootArchetype('MEDKIT'), 'medkit');
  assert.equal(resolveLootArchetype('MANA'), 'mana');
  assert.equal(resolveLootArchetype('SHIELD'), 'shield');
  assert.equal(resolveLootArchetype('HASTE'), 'haste');
  assert.equal(resolveLootArchetype('BOMB'), 'bomb');
  assert.equal(resolveLootArchetype('unknown_relic'), 'gold');
  assert.equal(new Set(LOOT_ARCHETYPES).size, 8);
});

test('resolveLootRarityStyle orders rarity scale, emissive boost, and beacon height monotonically', () => {
  const c = resolveLootRarityStyle('COMMON');
  const r = resolveLootRarityStyle('RARE');
  const e = resolveLootRarityStyle('EPIC');
  const l = resolveLootRarityStyle('LEGENDARY');

  assert.ok(c.rank < r.rank && r.rank < e.rank && e.rank < l.rank);
  assert.ok(c.beaconHeight < r.beaconHeight && r.beaconHeight < e.beaconHeight && e.beaconHeight < l.beaconHeight);
  assert.ok(c.beaconOpacity < r.beaconOpacity && r.beaconOpacity < e.beaconOpacity && e.beaconOpacity < l.beaconOpacity);
  assert.ok(c.emissiveBoost < r.emissiveBoost && r.emissiveBoost < e.emissiveBoost && e.emissiveBoost < l.emissiveBoost);

  // Gems and XP default to higher visibility rarity tiers when unspecified
  assert.equal(resolveLootRarityStyle(undefined, 'gem').key, 'RARE');
  assert.equal(resolveLootRarityStyle(undefined, 'xp').key, 'EPIC');
});

test('computeLootAnimState produces grounded hover motion and airborne spawn squash-stretch', () => {
  const outGrounded = createLootAnimOut();
  const outAirborne = createLootAnimOut();
  const rarity = resolveLootRarityStyle('LEGENDARY');

  const grounded = computeLootAnimState(
    { time: 1.25, index: 3, z: 0, vz: 0, bounceCount: 1, archetype: 'medkit', rarity, reducedMotion: false },
    outGrounded
  );
  assert.ok(grounded.bobY > 0.05 && grounded.bobY < 0.7);
  assert.ok(grounded.beaconHeight > 4.0);
  assert.ok(grounded.ringOpacity > 0.5);

  const airborne = computeLootAnimState(
    { time: 1.25, index: 3, z: 45, vz: 160, bounceCount: 0, archetype: 'mana', rarity, reducedMotion: false },
    outAirborne
  );
  assert.ok(airborne.scaleY > airborne.scaleX, 'airborne rising loot should stretch vertically');
  assert.ok(airborne.beaconOpacity < grounded.beaconOpacity, 'high airborne loot attenuates ground beacon');

  // Reduced motion freezes hover oscillation deterministically
  const rmA = computeLootAnimState(
    { time: 0.5, index: 2, z: 0, vz: 0, bounceCount: 1, archetype: 'gold', rarity, reducedMotion: true },
    createLootAnimOut()
  );
  const rmB = computeLootAnimState(
    { time: 4.8, index: 2, z: 0, vz: 0, bounceCount: 1, archetype: 'gold', rarity, reducedMotion: true },
    createLootAnimOut()
  );
  assert.equal(rmA.bobY, rmB.bobY);
  assert.equal(rmA.rotY, rmB.rotY);
  assert.equal(rmA.beaconHeight, rmB.beaconHeight);
});

test('computeFighterAnimState applies walk tilt, dash lean/stretch, hit knockback, and low-HP pulse', () => {
  const out = createFighterAnimOut();

  const dash = computeFighterAnimState(
    { time: 2.0, index: 0, animState: 'walk', isDashing: true, hitFlash: 0, squashAmount: 0, hpRatio: 1, facingAngle: 0, reducedMotion: false },
    out
  );
  assert.ok(dash.scaleX > 1.1, 'dashing widens/stretches silhouette horizontally');
  assert.ok(dash.tiltZ < -0.1, 'dashing right leans forward');
  assert.ok(dash.tintB > dash.tintR, 'dashing adds subtle arcane cyan speed sheen');

  const hit = computeFighterAnimState(
    { time: 2.0, index: 0, animState: 'idle', isDashing: false, hitFlash: 1.0, squashAmount: 0, hpRatio: 0.6, facingAngle: 0, reducedMotion: false },
    out
  );
  assert.ok(hit.tintR > 1.1 && hit.tintG < 0.8, 'hit flash tints warm crimson/white');
  assert.ok(hit.tiltZ > 0.08, 'hit flash recoils backward');

  const lowHp = computeFighterAnimState(
    { time: 0.25, index: 0, animState: 'idle', isDashing: false, hitFlash: 0, squashAmount: 0, hpRatio: 0.2, facingAngle: 0, reducedMotion: false },
    out
  );
  assert.equal(lowHp.isLowHp, true);
  assert.ok(lowHp.lowHpPulse >= 0 && lowHp.lowHpPulse <= 1);
  assert.ok(lowHp.auraPulse > 0.9);
});
