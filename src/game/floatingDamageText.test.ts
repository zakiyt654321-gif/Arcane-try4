import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAMAGE_INTENSITY_STYLES,
  classifyDamageIntensity,
  evaluateFloatingTextCurves,
  createFloatingDamageTextPool,
} from './floatingDamageText';

test('classifyDamageIntensity assigns distinct color-coded tiers from LOW to CRITICAL', () => {
  const low = classifyDamageIntensity(8, { targetMaxHp: 120 });
  const med = classifyDamageIntensity(20, { targetMaxHp: 120 });
  const high = classifyDamageIntensity(36, { targetMaxHp: 120 });
  const crit = classifyDamageIntensity(58, { targetMaxHp: 120 });

  assert.equal(low.tier, 'LOW');
  assert.equal(med.tier, 'MEDIUM');
  assert.equal(high.tier, 'HIGH');
  assert.equal(crit.tier, 'CRITICAL');

  // All 4 intensity tiers have distinct fill colors and ascending visual hierarchy
  const colors = new Set([
    low.style.fillColor,
    med.style.fillColor,
    high.style.fillColor,
    crit.style.fillColor,
  ]);
  assert.equal(colors.size, 4);
  assert.ok(low.style.fontSize < med.style.fontSize);
  assert.ok(med.style.fontSize < high.style.fontSize);
  assert.ok(high.style.fontSize < crit.style.fontSize);
  assert.ok(low.style.duration < med.style.duration);
  assert.ok(med.style.duration < high.style.duration);
  assert.ok(high.style.duration < crit.style.duration);

  assert.equal(low.formattedText, '8');
  assert.equal(med.formattedText, '20');
  assert.equal(high.formattedText, '36');
  assert.equal(crit.formattedText, '58!');
});

test('classifyDamageIntensity respects target maxHp percentage, critical flag, and edge inputs', () => {
  // 22 dmg against a fragile 50 HP target is 44% maxHp -> CRITICAL
  const pctCrit = classifyDamageIntensity(22, { targetMaxHp: 50 });
  assert.equal(pctCrit.tier, 'CRITICAL');

  // Explicit critical flag promotes moderate damage to CRITICAL
  const flaggedCrit = classifyDamageIntensity(24, { targetMaxHp: 150, isCritical: true });
  assert.equal(flaggedCrit.tier, 'CRITICAL');
  assert.equal(flaggedCrit.formattedText, '24!');

  // Heavy special promotes moderate hit to at least HIGH
  const heavySpecial = classifyDamageIntensity(18, { targetMaxHp: 150, isHeavySpecial: true });
  assert.equal(heavySpecial.tier, 'HIGH');

  // Fractional positive damage rounds to at least 1; zero/negative/NaN yield 0
  assert.equal(classifyDamageIntensity(0.4).displayValue, 1);
  assert.equal(classifyDamageIntensity(0).displayValue, 0);
  assert.equal(classifyDamageIntensity(-12).displayValue, 0);
  assert.equal(classifyDamageIntensity(Number.NaN).displayValue, 0);
});

test('FloatingDamageTextPool spawns above enemy nameplate and fans out rapid multi-hits without overlap', () => {
  const pool = createFloatingDamageTextPool(16);

  const hit1 = pool.spawnEnemyDamage(500, 400, 12, { targetId: 7, targetMaxHp: 100, rand: 0.5 });
  const hit2 = pool.spawnEnemyDamage(500, 400, 20, { targetId: 7, targetMaxHp: 100, rand: 0.5 });
  const hit3 = pool.spawnEnemyDamage(500, 400, 52, { targetId: 7, targetMaxHp: 100, rand: 0.5 });

  assert.ok(hit1 && hit2 && hit3);
  assert.equal(pool.getActiveCount(), 3);

  // All spawn well above the enemy overhead nameplate (barY=-45, pillY=-63 -> offsetY <= -72)
  assert.ok(hit1.offsetY <= -72);
  assert.ok(hit2.offsetY < hit1.offsetY);
  assert.ok(hit3.offsetY < hit2.offsetY);

  // Rapid multi-hits fan left and right to stay readable
  assert.equal(hit1.offsetX, 0);
  assert.ok(hit2.offsetX > 0);
  assert.ok(hit3.offsetX < 0);

  // Tiers & colors match intensity
  assert.equal(hit1.color, DAMAGE_INTENSITY_STYLES.LOW.fillColor);
  assert.equal(hit2.color, DAMAGE_INTENSITY_STYLES.MEDIUM.fillColor);
  assert.equal(hit3.color, DAMAGE_INTENSITY_STYLES.CRITICAL.fillColor);
});

test('FloatingDamageTextPool rises smoothly, peaks on pop-in, fades out, and deactivates', () => {
  const pool = createFloatingDamageTextPool(12);
  const entry = pool.spawnEnemyDamage(300, 300, 40, { targetId: 3, rand: 0.5 });
  assert.ok(entry);

  const initialOffsetY = entry.offsetY;
  // Advance to near pop peak (~0.06s)
  pool.step(0.03);
  pool.step(0.03);
  assert.ok(entry.offsetY < initialOffsetY, 'damage text should float upward');
  assert.ok(entry.scale > 1.2, `expected pop-in scale > 1.2, got ${entry.scale}`);
  assert.equal(entry.alpha, 1.0, 'alpha should remain crisp during initial hang');

  // Advance past fade start (~0.75s)
  for (let i = 0; i < 23; i++) pool.step(0.03);
  assert.ok(entry.active);
  assert.ok(entry.alpha < 0.85 && entry.alpha > 0, `expected mid-fade alpha, got ${entry.alpha}`);

  // Advance past full duration
  for (let i = 0; i < 15; i++) pool.step(0.03);
  assert.equal(entry.active, false);
  assert.equal(pool.getActiveCount(), 0);
});

test('FloatingDamageTextPool recycles oldest non-callout slot when full (zero-GC ring buffer)', () => {
  const pool = createFloatingDamageTextPool(8);
  const callout = pool.spawnText(100, 100, 'ELIMINATED', { callout: true, color: '#fbbf24' });
  const firstHit = pool.spawnEnemyDamage(200, 200, 10, { targetId: 1, rand: 0.5 });
  assert.ok(firstHit);

  for (let i = 0; i < 6; i++) {
    pool.spawnEnemyDamage(300 + i * 50, 300, 20, { targetId: i + 2, rand: 0.5 });
  }
  assert.equal(pool.getActiveCount(), 8);

  // 9th spawn should overwrite firstHit (oldest non-callout), preserving the elimination callout
  const recycled = pool.spawnEnemyDamage(900, 900, 55, { targetId: 99, rand: 0.5 });
  assert.equal(recycled, firstHit);
  assert.equal(callout.active, true);
  assert.equal(callout.text, 'ELIMINATED');
  assert.equal(pool.entries.length, 8);
});

test('evaluateFloatingTextCurves honors reducedMotion with steady settleScale and clean fade', () => {
  const early = evaluateFloatingTextCurves(0.04, 0.8, 1.6, 1.1, true);
  const late = evaluateFloatingTextCurves(0.72, 0.8, 1.6, 1.1, true);
  assert.equal(early.scale, 1.1);
  assert.equal(early.alpha, 1.0);
  assert.equal(late.scale, 1.1);
  assert.ok(late.alpha > 0 && late.alpha < 0.6);
});
