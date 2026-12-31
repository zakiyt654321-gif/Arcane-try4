import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {
  CAMERA_PITCH_RAD,
  GLB_PROP_KEYS,
  MAX_DYNAMIC_LIGHTS,
  MAX_POOLED_DYNAMIC_LIGHTS,
  PROP_TARGET_SPECS,
  SCULTA_PROP_KEYS,
  WORLD_TO_3D_SCALE,
  ThreeWorldRenderer,
  applyPortraitFocalOffset,
  compute3DCameraPose,
  computeBillboardUvOffset,
  computeStaticPropCacheKey,
  extractNormalizedGlbMergedProp,
  getThreeTargetDpr,
  resolvePropModelKey,
  screenToWorld3DWithCamera,
  selectPriorityDynamicLightIndices,
  splitMultiPropVariations,
  worldTo3D,
} from './threeRenderer.ts';

describe('threeRenderer pure math helpers', () => {
  it('maps Arcane Royale world coordinates to Three.js Y-up space cleanly', () => {
    const origin = worldTo3D(0, 0, 0);
    assert.deepEqual(origin, { x: 0, y: 0, z: 0 });

    const center = worldTo3D(10000, 10000, 100);
    assert.equal(center.x, 10000 * WORLD_TO_3D_SCALE);
    assert.equal(center.y, 100 * WORLD_TO_3D_SCALE);
    assert.equal(center.z, 10000 * WORLD_TO_3D_SCALE);

    // Negative jump height clamps cleanly to ground plane
    assert.equal(worldTo3D(500, 500, -12).y, 0);
  });

  it('keeps static prop cache keys stable inside a 120u cell and invalidates across cell/prop changes', () => {
    const props = [{ x: 9600, y: 9700 }, { x: 10200, y: 10300 }];
    const k1 = computeStaticPropCacheKey(10010, 10015, 1.0, props, 8, true);
    const k2 = computeStaticPropCacheKey(10075, 10060, 1.0, props, 8, true);
    assert.equal(k1, k2, 'sub-cell jitter keeps static prop cache hot');
    const kNextCell = computeStaticPropCacheKey(10130, 10015, 1.0, props, 8, true);
    assert.notEqual(k1, kNextCell, 'crossing 120u cell boundary invalidates cache');
    const kPropDelta = computeStaticPropCacheKey(10010, 10015, 1.0, [props[0]], 8, true);
    assert.notEqual(k1, kPropDelta, 'prop list delta invalidates cache');
  });

  it('caps DPR safely for mobile 4 GB RAM and software WebGL', () => {
    assert.equal(getThreeTargetDpr('high', 3, true), 1);
    assert.equal(getThreeTargetDpr('high', 3, false), 1.5);
    assert.equal(getThreeTargetDpr('medium', 2.5, false), 1.15);
    assert.equal(getThreeTargetDpr('low', 2, false), 1);
  });

  it('computes 3D low-brawler camera pose aligned with 31° pitch and equal visible area', () => {
    const pose = compute3DCameraPose(10000, 10000, 1.0, 1440, 900);
    assert.equal(pose.targetX, 10000 * WORLD_TO_3D_SCALE);
    assert.equal(pose.targetY, 0);
    assert.equal(pose.targetZ, 10000 * WORLD_TO_3D_SCALE);
    assert.ok(pose.posY > 0);
    assert.ok(pose.posZ > pose.targetZ);
    const pitch = Math.atan2(pose.posY - pose.targetY, pose.posZ - pose.targetZ);
    assert.ok(Math.abs(pitch - CAMERA_PITCH_RAD) < 0.001);
    assert.ok(Math.abs((CAMERA_PITCH_RAD * 180) / Math.PI - 31) < 0.01);

    // Equal area check: same pixel area in portrait vs landscape yields identical camera distance
    const land = compute3DCameraPose(10000, 10000, 1.0, 900, 450);
    const port = compute3DCameraPose(10000, 10000, 1.0, 450, 900);
    assert.ok(Math.abs(land.distance - port.distance) < 0.01);

    // Zooming in reduces camera distance
    const zoomedIn = compute3DCameraPose(10000, 10000, 1.5, 1440, 900);
    assert.ok(zoomedIn.distance < pose.distance);
  });

  it('computes valid non-bleeding UV bounds for champion sprite billboards', () => {
    const uv = computeBillboardUvOffset('BERSERKER', 0, 0, 5, 4);
    assert.ok(uv.v1 > uv.v0);
    assert.ok(Math.min(uv.u0, uv.u1) >= 0);
    assert.ok(Math.max(uv.u0, uv.u1) <= 1);
    assert.ok(uv.v0 >= 0 && uv.v1 <= 1);

    // Verify flipX reverses u0/u1 cleanly
    const flipped = computeBillboardUvOffset('TIDECALLER', 0, 0, 5, 6);
    assert.equal(flipped.flipX, true);
    assert.ok(flipped.u0 > flipped.u1);
  });

  it('maps prop kinds and spriteKeys to valid Sculta model keys', () => {
    assert.equal(resolvePropModelKey('pillar'), 'pillar');
    assert.equal(resolvePropModelKey('wall'), 'wall');
    assert.equal(resolvePropModelKey(undefined, 'CRATE'), 'chest');
    assert.equal(resolvePropModelKey(undefined, 'BARREL'), 'barrel');
    assert.equal(resolvePropModelKey(undefined, 'CRYSTAL_PILLAR'), 'obelisk');
    assert.equal(resolvePropModelKey('unknown', 'UNKNOWN'), 'boulder');
    for (const k of SCULTA_PROP_KEYS) {
      assert.ok(PROP_TARGET_SPECS[k].height > 0);
      assert.ok(PROP_TARGET_SPECS[k].maxFootprint > 0);
    }
  });

  it('reports safe headless fallback when no WebGL canvas is available', () => {
    const r = new ThreeWorldRenderer();
    assert.equal(r.isReady(), false);
    const init = r.init(null as unknown as HTMLCanvasElement);
    assert.equal(init.ok, false);
    assert.equal(r.getGlbLoadedCount(), 0);
    assert.equal(r.getDrawCalls(), 0);
    const proj = r.projectWorldToScreen(10000, 10000, 0);
    assert.equal(proj.visible, false);
    const stats = r.getDrawCallStats();
    assert.equal(stats.drawCalls, 0);
    assert.deepEqual(stats.contributors, []);
    // Double dispose is completely safe
    r.dispose();
    r.dispose();
    assert.equal(r.getDrawCalls(), 0);
    assert.equal(r.getPoolTelemetry().grassActive, 0);
  });

  it('registers __arcane3dStats helper and uses batched Sculta prop, unified fighter, and merged brazier pools', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/game/threeRenderer.ts'), 'utf8');
    assert.ok(src.includes('win.__arcane3dStats = () => sharedThreeRenderer.logDrawCallStats()'));
    assert.ok(src.includes('mergePropPiecesIntoSingleMesh'));
    assert.ok(src.includes('ScultaPropsBatched'));
    assert.ok(src.includes('Fighters_All'));
    assert.ok(src.includes('ArcaneSanctuaryDais'));
    assert.ok(src.includes('aShadowStretch'));
    assert.ok(src.includes('applyPortraitFocalOffset'));
    assert.ok(src.includes('SkyParallaxClouds'));
    assert.ok(src.includes('FighterHpShieldBars'));
    assert.ok(src.includes('BiomePathsMerged'));
  });

  it('raycasts 3D screen coordinates to exact unscaled world coordinates (aim parity)', () => {
    const camX = 10000;
    const camY = 10000;
    const vw = 1440;
    const vh = 900;
    const pose = compute3DCameraPose(camX, camY, 1.0, vw, vh);
    const cam = new THREE.PerspectiveCamera(pose.fovDeg, vw / vh, 0.8, 1200);
    cam.position.set(pose.posX, pose.posY, pose.posZ);
    cam.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    cam.updateMatrixWorld();

    // Center of viewport maps strictly to exact camera ground target
    const center = screenToWorld3DWithCamera(vw * 0.5, vh * 0.5, vw, vh, cam, WORLD_TO_3D_SCALE);
    assert.equal(center.hit, true);
    assert.ok(Math.abs(center.x - camX) < 1e-2, `center.x=${center.x} expected ${camX}`);
    assert.ok(Math.abs(center.y - camY) < 1e-2, `center.y=${center.y} expected ${camY}`);

    // Right of center maps to +X, above center maps to -Y (north)
    const right = screenToWorld3DWithCamera(vw * 0.75, vh * 0.5, vw, vh, cam, WORLD_TO_3D_SCALE);
    const north = screenToWorld3DWithCamera(vw * 0.5, vh * 0.25, vw, vh, cam, WORLD_TO_3D_SCALE);
    assert.ok(right.hit && right.x > camX + 100);
    assert.ok(north.hit && north.y < camY - 100);

    // Null camera fails safely
    assert.equal(screenToWorld3DWithCamera(100, 100, vw, vh, null).hit, false);
  });

  it('applies full-bleed portrait focalY framing with exact projection and raycast parity', () => {
    const camX = 10000;
    const camY = 10000;
    const vw = 390;
    const vh = 844;
    const focalY = 270;
    const pose = compute3DCameraPose(camX, camY, 0.72, vw, vh);
    const cam = new THREE.PerspectiveCamera(pose.fovDeg, vw / vh, 0.8, 1200);
    cam.position.set(pose.posX, pose.posY, pose.posZ);
    cam.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    cam.updateMatrixWorld();

    const appliedOffset = applyPortraitFocalOffset(cam, vw, vh, focalY);
    assert.equal(appliedOffset, Math.round(vh * 0.5 - focalY));

    // Projected world center must land at pixel (vw * 0.5, focalY)
    const p3 = worldTo3D(camX, camY, 0);
    const projected = new THREE.Vector3(p3.x, p3.y, p3.z).project(cam);
    const screenX = (projected.x * 0.5 + 0.5) * vw;
    const screenY = (-projected.y * 0.5 + 0.5) * vh;
    assert.ok(Math.abs(screenX - vw * 0.5) < 0.5, `screenX=${screenX}`);
    assert.ok(Math.abs(screenY - focalY) < 0.5, `screenY=${screenY} expected ${focalY}`);

    // Raycasting at pixel (vw * 0.5, focalY) must hit exact (camX, camY)
    const rayHit = screenToWorld3DWithCamera(vw * 0.5, focalY, vw, vh, cam, WORLD_TO_3D_SCALE);
    assert.equal(rayHit.hit, true);
    assert.ok(Math.abs(rayHit.x - camX) < 1e-2, `rayHit.x=${rayHit.x}`);
    assert.ok(Math.abs(rayHit.y - camY) < 1e-2, `rayHit.y=${rayHit.y}`);

    // Landscape clears viewOffset back to 0 cleanly
    const landscapeOffset = applyPortraitFocalOffset(cam, 1440, 900, 450);
    assert.equal(landscapeOffset, 0);
    assert.equal(cam.view?.enabled, false);
  });
});

describe('Sculta-generated & CC0 .glb models and normalization', () => {
  it('ships all 9 valid binary glTF (.glb) environment prop models in public/assets/models/ within 3600-vert lock and keeps jump_pad strictly procedural', () => {
    const modelsDir = path.resolve(process.cwd(), 'public/assets/models');
    assert.ok(fs.existsSync(modelsDir), 'public/assets/models directory must exist');
    assert.equal(GLB_PROP_KEYS.length, 9);
    assert.equal(
      fs.existsSync(path.join(modelsDir, 'jump_pad.glb')),
      false,
      'jump_pad must remain strictly procedural as an animated emissive rune disc'
    );
    assert.equal(MAX_POOLED_DYNAMIC_LIGHTS, 3, 'Max pooled dynamic lights must stay locked at 3');
    assert.equal(MAX_DYNAMIC_LIGHTS, 3, 'Global MAX_DYNAMIC_LIGHTS must stay locked at 3');

    const srcText = fs.readFileSync(path.resolve(process.cwd(), 'src/game/threeRenderer.ts'), 'utf8');
    const pointLightMatches = srcText.match(/new THREE\.PointLight\(/g) || [];
    const spotLightMatches = srcText.match(/new THREE\.SpotLight\(/g) || [];
    assert.equal(pointLightMatches.length, 1, 'Only one shared MAX_DYNAMIC_LIGHTS PointLight pool loop may exist');
    assert.equal(spotLightMatches.length, 0, 'No extra SpotLight instances may be mounted');
    assert.ok(srcText.includes('for (let li = 0; li < MAX_DYNAMIC_LIGHTS; li++)'));

    for (const key of GLB_PROP_KEYS) {
      const filePath = path.join(modelsDir, `${key}.glb`);
      assert.ok(fs.existsSync(filePath), `Missing prop model: ${key}.glb`);
      const buf = fs.readFileSync(filePath);
      assert.ok(buf.length > 1024, `${key}.glb is unexpectedly small (${buf.length} bytes)`);
      assert.ok(buf.length <= 200 * 1024, `${key}.glb must stay <= 200 KB`);
      // Binary glTF magic header: ASCII "glTF" (0x46546C67 little-endian)
      assert.equal(buf.readUInt32LE(0), 0x46546c67, `${key}.glb missing glTF magic header`);
      assert.equal(buf.readUInt32LE(4), 2, `${key}.glb must be glTF version 2`);
      assert.equal(buf.readUInt32LE(8), buf.length, `${key}.glb length header mismatch`);

      // Parse JSON chunk to enforce uncompressed glTF, y=0 grounding, and BatchedMesh <= 3600 non-indexed vertex lock
      const jsonLen = buf.readUInt32LE(12);
      const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
      const exts = [...(gltf.extensionsUsed || []), ...(gltf.extensionsRequired || [])];
      for (const ext of exts) {
        assert.equal(
          /draco|ktx|basis/i.test(ext),
          false,
          `${key}.glb must not require compressed decoder extension (${ext})`
        );
      }

      let nonIdxVerts = 0;
      let minY = Infinity;
      for (const mesh of gltf.meshes || []) {
        for (const prim of mesh.primitives || []) {
          if (typeof prim.indices === 'number' && gltf.accessors?.[prim.indices]) {
            nonIdxVerts += gltf.accessors[prim.indices].count;
          } else if (typeof prim.attributes?.POSITION === 'number' && gltf.accessors?.[prim.attributes.POSITION]) {
            nonIdxVerts += gltf.accessors[prim.attributes.POSITION].count;
          }
          const posAcc = typeof prim.attributes?.POSITION === 'number' ? gltf.accessors?.[prim.attributes.POSITION] : null;
          if (Array.isArray(posAcc?.min) && Number.isFinite(posAcc.min[1])) {
            minY = Math.min(minY, posAcc.min[1]);
          }
        }
      }
      assert.ok(
        nonIdxVerts > 0 && nonIdxVerts <= 3600,
        `${key}.glb non-indexed vertex count (${nonIdxVerts}) must stay strictly <= 3600`
      );
      assert.ok(Math.abs(minY) < 1e-3, `${key}.glb must be grounded cleanly at y=0 (got minY=${minY})`);
    }
  });

  it('scores global dynamic light candidates by priority / (distSq + 1) within MAX_DYNAMIC_LIGHTS = 3', () => {
    const outIdx = new Int32Array(MAX_DYNAMIC_LIGHTS);
    const outScores = new Float32Array(MAX_DYNAMIC_LIGHTS);
    const candidates = [
      { x: 100, y: 0, wx: 5, wy: 4, wz: 0, priority: 1, colorHex: 0xffa940, intensity: 3, distance: 30, decay: 1.65, active: true },
      { x: 10, y: 0, wx: 0.5, wy: 4, wz: 0, priority: 1, colorHex: 0xffa940, intensity: 3, distance: 30, decay: 1.65, active: true },
      { x: 50, y: 0, wx: 2.5, wy: 4, wz: 0, priority: 4, colorHex: 0x38bdf8, intensity: 4, distance: 25, decay: 2, active: true },
      { x: 20, y: 0, wx: 1, wy: 4, wz: 0, priority: 1, colorHex: 0xffa940, intensity: 3, distance: 30, decay: 1.65, active: true },
      { x: 1, y: 0, wx: 0.05, wy: 4, wz: 0, priority: 10, colorHex: 0xff0000, intensity: 5, distance: 20, decay: 2, active: false },
    ];
    const picked = selectPriorityDynamicLightIndices(candidates, 0, 0, outIdx, outScores, MAX_DYNAMIC_LIGHTS);
    assert.equal(picked, 3);
    assert.deepEqual(Array.from(outIdx), [1, 3, 2]);
  });

  it('splits multi-prop variation packs into XZ-centered y=0 grounded entries while keeping composite props intact', () => {
    // Disjoint multi-prop pack (e.g. 2 trees side-by-side at x=-6 and x=+6)
    const packRoot = new THREE.Group();
    const treeA = new THREE.Mesh(new THREE.BoxGeometry(1, 4, 1), new THREE.MeshStandardMaterial({ color: 0x336633 }));
    treeA.position.set(-6, 5, 2);
    const treeB = new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1), new THREE.MeshStandardMaterial({ color: 0x225522 }));
    treeB.position.set(6, 1.5, -3);
    packRoot.add(treeA, treeB);

    const split = splitMultiPropVariations(packRoot);
    assert.equal(split.length, 2);
    for (const grp of split) {
      const box = new THREE.Box3().setFromObject(grp);
      const center = new THREE.Vector3();
      box.getCenter(center);
      assert.ok(Math.abs(center.x) < 1e-4, `split center.x=${center.x}`);
      assert.ok(Math.abs(center.z) < 1e-4, `split center.z=${center.z}`);
      assert.ok(Math.abs(box.min.y) < 1e-4, `split min.y=${box.min.y}`);
    }

    // Composite overlapping single prop (e.g. trunk + canopy overlapping around x=0, z=0) stays 1 entry
    const compositeRoot = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.5, 2, 6), new THREE.MeshStandardMaterial());
    trunk.position.set(0, 1, 0);
    const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.5, 2.2, 6), new THREE.MeshStandardMaterial());
    canopy.position.set(0, 2.4, 0);
    compositeRoot.add(trunk, canopy);
    assert.equal(splitMultiPropVariations(compositeRoot).length, 1);

    // Composite wide wall with disjoint left/right piers BOTH touching a shared plinth must stay 1 entry
    const wallRoot = new THREE.Group();
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.3, 1.5), new THREE.MeshStandardMaterial());
    plinth.position.set(0, 0.15, 0);
    const leftPier = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.8, 1.4), new THREE.MeshStandardMaterial());
    leftPier.position.set(-1.7, 0.9, 0);
    const rightPier = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.8, 1.4), new THREE.MeshStandardMaterial());
    rightPier.position.set(1.7, 0.9, 0);
    wallRoot.add(plinth, leftPier, rightPier);
    assert.equal(splitMultiPropVariations(wallRoot).length, 1, 'Wide wall piers touching shared plinth must stay intact');
  });

  it('normalizes multi-material props into 1 single vertex-colored BufferGeometry & pairs obelisk crystal apex', () => {
    const pedestalRoot = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(4, 2, 4),
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.8 })
    );
    base.position.set(12, 10, -8); // Intentionally off-origin and floating
    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(2.5, 3, 2.5),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.6 })
    );
    trim.position.set(12, 12.5, -8);
    pedestalRoot.add(base, trim);

    const spec = PROP_TARGET_SPECS.obelisk;
    const merged = extractNormalizedGlbMergedProp(pedestalRoot, spec, 'obelisk');
    assert.ok(merged, 'extractNormalizedGlbMergedProp should return merged asset');
    assert.equal(merged.material.vertexColors, true, 'must collapse to single vertexColors material');
    assert.ok(merged.geometry.attributes.color, 'must bake color attribute');
    assert.ok(merged.geometry.attributes.aEmissive, 'must bake aEmissive attribute');
    assert.ok(merged.geometry.attributes.position.count <= 3600, 'must stay within 3600 vert budget');

    const box = merged.geometry.boundingBox!;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    assert.ok(Math.abs(box.min.y) < 1e-3, `normalized obelisk min.y=${box.min.y}`);
    assert.ok(Math.abs(center.x) < 1e-3 && Math.abs(center.z) < 1e-3, 'must re-center XZ to (0,0)');
    assert.ok(size.y <= spec.height + 0.5 && Math.max(size.x, size.z) <= spec.maxFootprint + 1e-2);

    // Paired crystal apex has emissive weight > 0 on top vertices
    const emAttr = merged.geometry.attributes.aEmissive;
    let maxEmissive = 0;
    for (let i = 0; i < emAttr.count; i++) {
      maxEmissive = Math.max(maxEmissive, emAttr.getX(i));
    }
    assert.ok(maxEmissive >= 0.9, 'obelisk without emissive must receive hovering crystal apex');

    merged.geometry.dispose();
    merged.material.dispose();
  });
});

