import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {
  DRESSING_CELL_WORLD,
  MoonlitGroundSystem,
  computeCameraCellCoords,
  evaluateBiomeWeights,
  getDressingCapsForQuality,
  hash2D,
  isDressingExcluded,
} from './moonlitGround.ts';

describe('moonlitGround biome weights & clearance mask', () => {
  it('computes normalized 4-biome weights summing to 1.0 in every quadrant', () => {
    const samples: Array<[number, number, keyof ReturnType<typeof evaluateBiomeWeights>]> = [
      [10000, 10000, 'citadel'], // Center Arcane Citadel
      [3500, 3500, 'grove'], // NW Whispering Grove
      [16500, 3500, 'obsidian'], // NE Obsidian Forge
      [10000, 17000, 'tidal'], // South Tidal Ruins
    ];
    for (const [x, y, expectedDominant] of samples) {
      const w = evaluateBiomeWeights(x, y, 20000, 20000);
      const sum = w.citadel + w.grove + w.obsidian + w.tidal;
      assert.ok(Math.abs(sum - 1.0) < 1e-4, `weights sum=${sum} at (${x},${y})`);
      assert.ok(w[expectedDominant] > 0.75, `expected ${expectedDominant} dominant at (${x},${y}), got ${JSON.stringify(w)}`);
    }
  });

  it('protects spawn sanctuary, cardinal avenues, jump pads, and outer rim from clutter', () => {
    // Center spawn disc
    assert.equal(isDressingExcluded(10000, 10000), true);
    assert.equal(isDressingExcluded(10180, 10080), true);
    // Cardinal avenues
    assert.equal(isDressingExcluded(10000, 11200), true);
    assert.equal(isDressingExcluded(11200, 10000), true);
    // Outer jump pads (offset 1650u)
    assert.equal(isDressingExcluded(10000, 10000 - 1650), true);
    assert.equal(isDressingExcluded(10000, 10000 + 1650), true);
    assert.equal(isDressingExcluded(10000 - 1650, 10000), true);
    assert.equal(isDressingExcluded(10000 + 1650, 10000), true);
    // Outside rim
    assert.equal(isDressingExcluded(100, 10000), true);
    assert.equal(isDressingExcluded(19900, 10000), true);
    // Open courtyard corners outside avenues & spawn compass are allowed
    assert.equal(isDressingExcluded(10800, 10800), false);
    assert.equal(isDressingExcluded(8800, 9200), false);
  });

  it('returns deterministic hashes in [0, 1)', () => {
    for (let i = -5; i < 15; i++) {
      const a = hash2D(i, i * 3, 1.1);
      const b = hash2D(i, i * 3, 1.1);
      assert.equal(a, b);
      assert.ok(a >= 0 && a < 1);
    }
  });
});

describe('moonlitGround quality caps & cell-crossing rebuilds', () => {
  it('enforces dualScale strictly on desktop high quality and tiered dressing caps', () => {
    const low = getDressingCapsForQuality('low', false, false);
    const med = getDressingCapsForQuality('medium', false, false);
    const mobHigh = getDressingCapsForQuality('high', true, false);
    const soft = getDressingCapsForQuality('high', false, true);
    const high = getDressingCapsForQuality('high', false, false);

    assert.equal(low.dualScale, false);
    assert.equal(med.dualScale, false);
    assert.equal(mobHigh.dualScale, false);
    assert.equal(soft.dualScale, false);
    assert.equal(high.dualScale, true);

    assert.ok(low.grassMax < med.grassMax && med.grassMax < high.grassMax);
    assert.ok(low.crystalMax < med.crystalMax && med.crystalMax < high.crystalMax);
    assert.ok(low.mushroomMax < med.mushroomMax && med.mushroomMax < high.mushroomMax);
    assert.ok(low.rubbleMax < med.rubbleMax && med.rubbleMax < high.rubbleMax);
  });

  it('computes spatial cell coordinates cleanly across cell boundaries', () => {
    const c0 = computeCameraCellCoords(10000, 10000, DRESSING_CELL_WORLD);
    const c1 = computeCameraCellCoords(10000 + 20, 10000 + 10, DRESSING_CELL_WORLD);
    assert.deepEqual(c0, c1);
    const c2 = computeCameraCellCoords(10000 + DRESSING_CELL_WORLD, 10000, DRESSING_CELL_WORLD);
    assert.notEqual(c0.cellX, c2.cellX);
    assert.equal(c0.cellY, c2.cellY);
  });

  it('rebuilds instanced dressing strictly on cell crossing, disables frustum culling, uses opaque geometry, and disposes cleanly', () => {
    const parent = new THREE.Group();
    const sys = new MoonlitGroundSystem(parent, {
      arenaW: 20000,
      arenaH: 20000,
      quality: 'high',
      isMobile: false,
      isSoftwareGl: false,
      maxAnisotropy: 4,
    });

    const camPos = new THREE.Vector3(500, 50, 560);
    // First frame builds once
    sys.update(10000, 10000, camPos, 1.5, false);
    assert.equal(sys.getRebuildCount(), 1);
    const counts = sys.getActiveCounts();
    assert.ok(counts.grass > 0, `expected grass > 0, got ${counts.grass}`);
    assert.ok(counts.crystal > 0, `expected crystal > 0, got ${counts.crystal}`);
    assert.ok(counts.rubble > 0, `expected rubble > 0, got ${counts.rubble}`);
    assert.equal(counts.curbs, 80);

    // Same cell motion must NOT rebuild buffers
    sys.update(10025, 10018, camPos, 2.5, false);
    assert.equal(sys.getRebuildCount(), 1);

    // Crossing into a new cell triggers exactly one rebuild
    sys.update(10000 + DRESSING_CELL_WORLD * 1.5, 10000, camPos, 3.0, false);
    assert.equal(sys.getRebuildCount(), 2);

    // Verify all InstancedMesh pools have frustumCulled = false and opaque materials except additive crystal glow
    const instanced: THREE.InstancedMesh[] = [];
    parent.traverse((obj) => {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        instanced.push(obj as THREE.InstancedMesh);
      }
    });
    assert.equal(instanced.length, 6, 'expected curbs + grass + crystal + crystalGlow + mushroom + rubble');
    let additiveGlowCount = 0;
    for (const m of instanced) {
      assert.equal(m.frustumCulled, false, 'camera-centered InstancedMesh must disable frustumCulled');
      const mat = m.material as THREE.Material & { transparent?: boolean; blending?: number; depthWrite?: boolean };
      if (mat.blending === THREE.AdditiveBlending) {
        additiveGlowCount++;
        assert.equal(mat.depthWrite, false);
      } else {
        assert.ok(!mat.transparent, 'opaque dressing geometry must not use alpha blending overdraw');
      }
    }
    assert.equal(additiveGlowCount, 1);

    // Verify Reduced Motion freezes uTime cleanly
    sys.update(10000 + DRESSING_CELL_WORLD * 1.5, 10000, camPos, 99.0, true);
    let terrainMat: THREE.ShaderMaterial | null = null;
    parent.traverse((obj) => {
      if (obj.name === 'moonlit_terrain_mesh') {
        terrainMat = (obj as THREE.Mesh).material as THREE.ShaderMaterial;
      }
    });
    assert.ok(terrainMat);
    assert.equal((terrainMat as THREE.ShaderMaterial).uniforms.uTime.value, 0);

    // Dispose removes all groups cleanly & is idempotent
    sys.dispose();
    sys.dispose();
    assert.equal(parent.children.length, 0);
  });

  it('batches curbs, crystals, mushrooms, and rubble into ONE BatchedMesh when supportsMultiDraw is true and updates vision/safe-zone uniforms', () => {
    const parent = new THREE.Group();
    const sys = new MoonlitGroundSystem(parent, {
      arenaW: 20000,
      arenaH: 20000,
      quality: 'medium',
      isMobile: true,
      isSoftwareGl: false,
      maxAnisotropy: 2,
      supportsMultiDraw: true,
    });

    const camPos = new THREE.Vector3(500, 50, 560);
    sys.update(10000, 10000, camPos, 1.0, false);
    sys.setVisionAndSafeZone(10000, 10000, 520, 10200, 9800, 4200);

    let batchCount = 0;
    let instCount = 0;
    let terrainMat: THREE.ShaderMaterial | null = null;
    parent.traverse((obj) => {
      if ((obj as THREE.BatchedMesh).isBatchedMesh) batchCount++;
      else if ((obj as THREE.InstancedMesh).isInstancedMesh) instCount++;
      if (obj.name === 'moonlit_terrain_mesh') {
        terrainMat = (obj as THREE.Mesh).material as THREE.ShaderMaterial;
      }
    });

    assert.equal(batchCount, 1, 'curbs+crystals+mushrooms+rubble must collapse into 1 BatchedMesh');
    assert.equal(instCount, 2, 'only grass + crystal halo InstancedMeshes remain separate');
    assert.ok(terrainMat);
    const uniforms = (terrainMat as THREE.ShaderMaterial).uniforms;
    assert.equal(uniforms.uPlayerVision.value.z, 520 * 0.05);
    assert.equal(uniforms.uSafeZoneXYZR.value.w, 1);

    sys.setVisionAndSafeZone(10000, 10000, 0, 10000, 10000, 0);
    assert.equal(uniforms.uPlayerVision.value.z, 0);
    assert.equal(uniforms.uSafeZoneXYZR.value.w, 0);

    sys.dispose();
    assert.equal(parent.children.length, 0);
  });
});

describe('Part 1 asset & GLSL precision guardrails', () => {
  it('ships valid moonlit WebP biome textures in public/assets/Image and keeps original ground.webp untouched', () => {
    for (const rel of [
      'assets/Image/ground.webp',
      'public/assets/Image/ground.webp',
      'public/assets/Image/grove_moonlit.webp',
      'public/assets/Image/obsidian_moonlit.webp',
      'public/assets/Image/tidal_moonlit.webp',
    ]) {
      const full = path.resolve(process.cwd(), rel);
      assert.ok(fs.existsSync(full), `Missing ${rel}`);
      const buf = fs.readFileSync(full);
      assert.ok(buf.length > 10000, `${rel} unexpectedly small`);
      assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
      assert.equal(buf.toString('ascii', 8, 12), 'WEBP');
    }
  });

  it('guards GLSL shader precision cleanly without invalid constructor qualifiers', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/game/moonlitGround.ts'), 'utf8');
    assert.ok(src.includes('#ifdef GL_FRAGMENT_PRECISION_HIGH'));
    assert.ok(!src.includes('P_MED vec3('), 'invalid GLSL qualifier on vec3 constructor');
    assert.ok(!src.includes('P_HI vec3('), 'invalid GLSL qualifier on vec3 constructor');
  });
});
