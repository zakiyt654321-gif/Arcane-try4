import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VirtualJoystickController,
  Projectile,
  ProjectilePool,
  distancePointToSegment,
  type FighterTarget,
} from './joystickAndProjectilePool';

function makeFighter(overrides: Partial<FighterTarget> = {}): FighterTarget & {
  damageLog: Array<{ amount: number; attacker: FighterTarget | null }>;
} {
  const damageLog: Array<{ amount: number; attacker: FighterTarget | null }> = [];
  const fighter: FighterTarget & {
    damageLog: Array<{ amount: number; attacker: FighterTarget | null }>;
  } = {
    x: 200,
    y: 200,
    radius: 22,
    isAlive: true,
    isPlayer: false,
    isSquadMate: false,
    hp: 100,
    damageLog,
    takeDamage(amount, attacker) {
      damageLog.push({ amount, attacker });
      fighter.hp = Math.max(0, (fighter.hp ?? 100) - amount);
      if (fighter.hp <= 0) fighter.isAlive = false;
    },
    ...overrides,
  };
  return fighter;
}

test('VirtualJoystickController suppresses deadzone, applies quadratic curve, and clamps to maxRange', () => {
  const joy = new VirtualJoystickController(50, 0.1);
  joy.setBounds(100, 100, 50);

  // Inside 10% deadzone (5px) -> zero output
  joy.startPointer(1, 103, 102);
  assert.equal(joy.x, 0);
  assert.equal(joy.y, 0);
  assert.equal(joy.magnitude, 0);

  // Halfway past deadzone (distance = 27.5px => remapped = 0.5 => curved = 0.25)
  joy.update(127.5, 100);
  assert.ok(Math.abs(joy.x - 0.25) < 1e-6);
  assert.equal(joy.y, 0);
  assert.ok(Math.abs(joy.magnitude - 0.25) < 1e-6);

  // Beyond maxRange (100px away diagonally) -> clamped knob radius = 50px, magnitude = 1.0
  joy.update(200, 200);
  assert.ok(Math.abs(Math.hypot(joy.knobX, joy.knobY) - 50) < 1e-6);
  assert.ok(Math.abs(Math.hypot(joy.x, joy.y) - 1) < 1e-6);
  assert.ok(Math.abs(joy.angle - Math.PI / 4) < 1e-6);

  // Wrong pointerId cannot release active joystick
  assert.equal(joy.releasePointer(99), false);
  assert.equal(joy.active, true);

  // Matching pointerId resets joystick cleanly
  assert.equal(joy.releasePointer(1), true);
  assert.equal(joy.active, false);
  assert.equal(joy.x, 0);
  assert.equal(joy.y, 0);
  assert.equal(joy.knobX, 0);
  assert.equal(joy.knobY, 0);
});

test('VirtualJoystickController isolates touch identifiers and normalizes combined keyboard+joystick vector', () => {
  const joy = new VirtualJoystickController(40, 0.1);
  joy.setBounds(50, 50, 40);

  assert.equal(joy.startTouch(7, 90, 50), true);
  assert.equal(joy.startTouch(8, 50, 90), false, 'second touch must not hijack active joystick');

  const combined = joy.getCombinedVector(1, 1);
  assert.ok(Math.hypot(combined.x, combined.y) <= 1 + 1e-6, 'combined vector must never exceed unit length');
  assert.ok(combined.x > combined.y, 'joystick + right/down bias preserves directional angle');

  assert.equal(joy.releaseTouch(8), false);
  assert.equal(joy.releaseTouch(7), true);
  assert.equal(joy.active, false);
});

test('Projectile enforces maxRange expiration and swept collision detection against fighters', () => {
  const attacker = makeFighter({ x: 100, y: 100, isPlayer: true });
  const enemy = makeFighter({ x: 180, y: 100, radius: 22, hp: 100 });
  const ally = makeFighter({ x: 140, y: 100, radius: 22, isSquadMate: true, hp: 100 });

  const proj = new Projectile();
  proj.init({
    x: 100,
    y: 100,
    angle: 0,
    speed: 20, // fast shot: 20 units per 60Hz tick
    damage: 35,
    owner: attacker,
    type: 'MANA',
    maxRange: 120,
    pierce: 0,
  });

  // Self and squadmate immunity
  assert.equal(proj.canHitFighter(attacker), false);
  assert.equal(proj.canHitFighter(ally), false);
  assert.equal(proj.canHitFighter(enemy), true);

  // Swept collision catches fast projectile passing directly through enemy between frames
  const { prevX, prevY, expired } = proj.step(1 / 12, 3000, 3000); // moves 100 units from x=100 to x=200
  assert.equal(expired, false);
  assert.equal(proj.checkFighterCollision(enemy, prevX, prevY), true);

  const stopped = proj.resolveFighterHit(enemy);
  assert.equal(stopped, true);
  assert.equal(proj.active, false);
  assert.equal(enemy.hp, 65);
  assert.equal(enemy.damageLog.length, 1);
  assert.equal(enemy.damageLog[0].amount, 35);
  assert.equal(enemy.damageLog[0].attacker, attacker);

  // Range expiration test
  const ranged = new Projectile();
  ranged.init({
    x: 500,
    y: 500,
    angle: 0,
    speed: 15,
    damage: 25,
    owner: attacker,
    type: 'EMBER',
    maxRange: 90,
  });
  let isExpired = false;
  for (let frame = 0; frame < 6; frame++) {
    const res = ranged.step(1 / 60, 3000, 3000);
    if (res.expired) {
      isExpired = true;
      break;
    }
  }
  assert.equal(isExpired, true);
  assert.equal(ranged.hasExceededRange(), true);
});

test('Projectile pierce hits multiple distinct fighters once each without double-hitting', () => {
  const owner = makeFighter({ x: 50, y: 200, isPlayer: true });
  const foe1 = makeFighter({ x: 100, y: 200, radius: 20, hp: 100 });
  const foe2 = makeFighter({ x: 160, y: 200, radius: 20, hp: 100 });

  const pool = new ProjectilePool(4);
  const wave = pool.spawn({
    x: 60,
    y: 200,
    angle: 0,
    speed: 10,
    damage: 40,
    owner,
    type: 'TIDAL',
    pierce: 1,
    maxRange: 400,
    isWave: true,
  });
  assert.ok(wave);

  // Simulate 15 ticks so wave passes across both fighters
  for (let i = 0; i < 15; i++) {
    pool.updateAll(1 / 60, 3000, 3000, [owner, foe1, foe2]);
  }

  assert.equal(foe1.damageLog.length, 1, 'foe1 must only be damaged once');
  assert.equal(foe2.damageLog.length, 1, 'foe2 must only be damaged once');
  assert.equal(foe1.hp, 60);
  assert.equal(foe2.hp, 60);
  assert.equal(wave.active, false, 'wave deactivates after consuming its pierce charge on second target');
});

test('ProjectilePool reuses pre-allocated Projectile instances without allocating new slots', () => {
  const owner = makeFighter({ x: 100, y: 100, isPlayer: true });
  const pool = new ProjectilePool(3);

  const p1 = pool.spawn({ x: 100, y: 100, angle: 0, speed: 10, damage: 20, owner });
  const p2 = pool.spawn({ x: 100, y: 100, angle: 1, speed: 10, damage: 20, owner });
  const p3 = pool.spawn({ x: 100, y: 100, angle: 2, speed: 10, damage: 20, owner });
  const overflow = pool.spawn({ x: 100, y: 100, angle: 3, speed: 10, damage: 20, owner });

  assert.ok(p1 && p2 && p3);
  assert.equal(overflow, null, 'pool must cap active projectiles cleanly at capacity');
  assert.equal(pool.getActiveCount(), 3);

  // Deactivate p2 and verify exact instance is recycled
  p2.deactivate();
  assert.equal(pool.getActiveCount(), 2);
  const recycled = pool.spawn({ x: 250, y: 300, angle: 0, speed: 12, damage: 50, owner });
  assert.equal(recycled, p2, 'pool must reuse the exact deactivated Projectile object');
  assert.equal(recycled?.damage, 50);

  pool.releaseAll();
  assert.equal(pool.getActiveCount(), 0);
});

test('distancePointToSegment accurately measures perpendicular and endpoint distances', () => {
  assert.equal(distancePointToSegment(5, 3, 0, 0, 10, 0), 3);
  assert.equal(distancePointToSegment(15, 0, 0, 0, 10, 0), 5);
  assert.equal(distancePointToSegment(4, 3, 0, 0, 0, 0), 5);
});
