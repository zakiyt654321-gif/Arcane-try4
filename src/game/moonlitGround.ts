// ============================================================================
// ARCANE ROYALE — PART 1: MOONLIT BIOME GROUND SHADER & INSTANCED FLORA SYSTEM
// ============================================================================
// Vibrant moonlit fantasy terrain with:
//   - Single-pass branchless GLSL 4-biome splat shader (highp world UVs/noise,
//     mediump color/lighting, High-only dual-scale anti-tiling, fake moonlit
//     bevel normal relief, breathing cyan Tidal & molten Obsidian veins).
//   - Layered 3D beveled slate avenue curbs (replaces flat beige strips).
//   - Camera-centered deterministic GPU-instanced dressing pools:
//       • Swaying moonlit grass tufts (opaque geometry, vertex uTime sway)
//       • Glowing crystal flora clusters (opaque prisms + additive halo shell)
//       • Luminous Grove mushrooms (opaque stem + glowing cap)
//       • Broken marble rubble & mossy pebbles (opaque faceted stone chunks)
//   - Zero buffer churn: rebuilds instanceMatrix ONLY on spatial cell crossing.
//   - Zero per-frame allocations & full dispose() VRAM hygiene.
// ============================================================================

import * as THREE from 'three';
import { sharedResourcePack } from './resourcePack';

export const GROUND_WORLD_SCALE = 0.05;
export const DRESSING_CELL_WORLD = 280; // Spatial cell size in Arcane Royale world units (14m in 3D)
export const CITADEL_RADIUS_RATIO = 0.215;

export interface BiomeWeights {
  citadel: number;
  grove: number;
  obsidian: number;
  tidal: number;
}

export interface DressingCapSpec {
  gridRadiusCells: number;
  grassMax: number;
  crystalMax: number;
  mushroomMax: number;
  rubbleMax: number;
  dualScale: boolean;
}

export function getDressingCapsForQuality(
  quality: string,
  isMobile = false,
  isSoftwareGl = false
): DressingCapSpec {
  const q = String(quality || 'high').toLowerCase();
  if (q === 'low' || isSoftwareGl) {
    return {
      gridRadiusCells: 4,
      grassMax: 160,
      crystalMax: 52,
      mushroomMax: 32,
      rubbleMax: 110,
      dualScale: false,
    };
  }
  if (q === 'medium' || isMobile) {
    return {
      gridRadiusCells: 5,
      grassMax: 280,
      crystalMax: 84,
      mushroomMax: 56,
      rubbleMax: 180,
      dualScale: false,
    };
  }
  return {
    gridRadiusCells: 6,
    grassMax: 420,
    crystalMax: 120,
    mushroomMax: 84,
    rubbleMax: 240,
    dualScale: true,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic fast hash returning [0, 1) without Math.random or allocations.
 */
export function hash2D(ix: number, iz: number, seed = 0): number {
  const h = Math.sin(ix * 127.1 + iz * 311.7 + seed * 74.7) * 43758.5453123;
  return h - Math.floor(h);
}

/**
 * Pure biome weight evaluator mirroring the GLSL branchless mix/smoothstep shader
 * so instanced grass, crystals, mushrooms, and rubble match ground visuals seamlessly.
 */
export function evaluateBiomeWeights(
  wx: number,
  wy: number,
  arenaWidth = 20000,
  arenaHeight = 20000
): BiomeWeights {
  const nx = wx / Math.max(1, arenaWidth);
  const ny = wy / Math.max(1, arenaHeight);
  const dx = nx - 0.5;
  const dy = ny - 0.5;
  const dist = Math.hypot(dx, dy);

  // Subtle organic angular warp matching GLSL domain warp
  const warp =
    0.032 * Math.sin(nx * 19.0 + ny * 11.0) +
    0.018 * Math.cos(nx * 31.0 - ny * 23.0);

  const groveMask = 1.0 - smoothstepJS(0.45, 0.56, nx + warp * 0.65);
  const northMask = 1.0 - smoothstepJS(0.50, 0.63, ny - warp * 0.55);

  const rawGrove = groveMask * northMask;
  const rawObsidian = (1.0 - groveMask) * northMask;
  const rawTidal = 1.0 - northMask;

  // Arcane Citadel disc centered at (0.5, 0.5)
  const citadel = 1.0 - smoothstepJS(CITADEL_RADIUS_RATIO - 0.035, CITADEL_RADIUS_RATIO + 0.045, dist + warp * 0.55);
  const outer = 1.0 - citadel;

  const wC = citadel;
  const wG = rawGrove * outer;
  const wO = rawObsidian * outer;
  const wT = rawTidal * outer;
  const sum = Math.max(1e-5, wC + wG + wO + wT);
  return {
    citadel: wC / sum,
    grove: wG / sum,
    obsidian: wO / sum,
    tidal: wT / sum,
  };
}

/**
 * Returns true if a world point lies inside a protected gameplay clear zone
 * (spawn sanctuary ring, cardinal avenues, jump pad disks, or outside island rim).
 */
export function isDressingExcluded(
  wx: number,
  wy: number,
  arenaWidth = 20000,
  arenaHeight = 20000
): boolean {
  if (wx < 420 || wx > arenaWidth - 420 || wy < 420 || wy > arenaHeight - 420) return true;
  const cx = arenaWidth * 0.5;
  const cy = arenaHeight * 0.5;
  const dx = Math.abs(wx - cx);
  const dy = Math.abs(wy - cy);
  const distCenter = Math.hypot(dx, dy);

  // Inner spawn compass disc (keep hero spawn ultra-clean)
  if (distCenter < 290) return true;

  // Cardinal avenue walkways (keep stone pathways clean so sightlines lead directly to jump pads)
  const citR = Math.min(arenaWidth, arenaHeight) * CITADEL_RADIUS_RATIO;
  if (dx < 145 && dy < citR * 1.08) return true;
  if (dy < 145 && dx < citR * 1.08) return true;

  // Central Citadel + outer jump pads
  const padDist = 1650;
  if (
    Math.hypot(wx - cx, wy - (cy - padDist)) < 175 ||
    Math.hypot(wx - cx, wy - (cy + padDist)) < 175 ||
    Math.hypot(wx - (cx - padDist), wy - cy) < 175 ||
    Math.hypot(wx - (cx + padDist), wy - cy) < 175
  ) {
    return true;
  }

  return false;
}

/**
 * Simple cell-key tracker to guarantee instanceMatrix rebuilds happen ONLY
 * when the camera crosses into a new spatial cell.
 */
export function computeCameraCellCoords(
  camX: number,
  camY: number,
  cellSize: number = DRESSING_CELL_WORLD
): { cellX: number; cellY: number } {
  const safeSize = Math.max(32, cellSize);
  return {
    cellX: Math.floor(camX / safeSize),
    cellY: Math.floor(camY / safeSize),
  };
}

// ---------------------------------------------------------------------------
// GEOMETRY MERGE & PROCEDURAL FALLBACK TILE FACTORIES
// ---------------------------------------------------------------------------

function mergeSimpleGeometries(
  geos: THREE.BufferGeometry[],
  emissiveWeight = 0
): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
  }
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);
  const emArr = new Float32Array(totalVerts);
  colArr.fill(1.0);
  if (emissiveWeight !== 0) emArr.fill(emissiveWeight);
  let offset = 0;
  for (const g of nonIndexed) {
    g.computeVertexNormals();
    const p = g.attributes.position.array as Float32Array;
    const n = g.attributes.normal.array as Float32Array;
    posArr.set(p, offset * 3);
    normArr.set(n, offset * 3);
    offset += g.attributes.position.count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  merged.setAttribute('aFloraEmissive', new THREE.BufferAttribute(emArr, 1));
  return merged;
}

function buildCurbGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(0.68, 0.18, 1.0);
  geo.translate(0, 0.09, 0);
  return mergeSimpleGeometries([geo], 0.0);
}

function buildGrassTuftGeometry(): THREE.BufferGeometry {
  // Opaque crossed tapered blades — zero alpha overdraw on mobile, fuller natural clusters!
  const blades: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3 + 0.18;
    const h = i % 2 === 0 ? 1.15 : 0.84;
    const g = new THREE.ConeGeometry(0.22, h, 3, 1);
    g.scale(1.0, 1.0, 0.34);
    g.translate(0, h * 0.5, 0);
    g.rotateZ((i % 2 === 0 ? 1 : -1) * 0.28);
    g.rotateY(angle);
    g.translate(Math.cos(angle) * 0.2, 0, Math.sin(angle) * 0.2);
    blades.push(g);
  }
  return mergeSimpleGeometries(blades, 0.0);
}

function buildCrystalClusterGeometry(): THREE.BufferGeometry {
  // Opaque faceted hexagonal moonlit crystal cluster (main spire + 2 side shards)
  const parts: THREE.BufferGeometry[] = [];
  const main = new THREE.CylinderGeometry(0.06, 0.28, 1.55, 5, 1);
  main.translate(0, 0.77, 0);
  parts.push(main);

  const sideA = new THREE.CylinderGeometry(0.04, 0.2, 1.02, 5, 1);
  sideA.translate(0, 0.5, 0);
  sideA.rotateZ(-0.34);
  sideA.rotateY(0.5);
  sideA.translate(0.24, 0, 0.1);
  parts.push(sideA);

  const sideB = new THREE.CylinderGeometry(0.04, 0.16, 0.8, 5, 1);
  sideB.translate(0, 0.38, 0);
  sideB.rotateZ(0.42);
  sideB.rotateY(-1.2);
  sideB.translate(-0.22, 0, -0.08);
  parts.push(sideB);

  return mergeSimpleGeometries(parts, 0.56);
}

function buildMushroomGeometry(): THREE.BufferGeometry {
  const stem = new THREE.CylinderGeometry(0.08, 0.13, 0.52, 5, 1);
  stem.translate(0, 0.26, 0);
  const cap = new THREE.ConeGeometry(0.36, 0.28, 6, 1);
  cap.translate(0, 0.62, 0);
  return mergeSimpleGeometries([stem, cap], 0.34);
}

function buildRubbleGeometry(): THREE.BufferGeometry {
  // Low flattened angular stone slab + small chip
  const a = new THREE.DodecahedronGeometry(0.52, 0);
  a.scale(1.25, 0.34, 0.95);
  a.translate(0, 0.1, 0);
  const b = new THREE.DodecahedronGeometry(0.26, 0);
  b.scale(1.1, 0.42, 0.85);
  b.translate(0.55, 0.06, 0.28);
  return mergeSimpleGeometries([a, b], 0.0);
}

function createFallbackTileTexture(baseHex: string, lineHex: string, accentHex: string): THREE.Texture {
  if (typeof document === 'undefined') {
    const c = new THREE.Color(baseHex);
    const data = new Uint8Array([
      Math.round(c.r * 255),
      Math.round(c.g * 255),
      Math.round(c.b * 255),
      255,
    ]);
    const dt = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    dt.colorSpace = THREE.SRGBColorSpace;
    dt.wrapS = THREE.RepeatWrapping;
    dt.wrapT = THREE.RepeatWrapping;
    dt.needsUpdate = true;
    return dt;
  }
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) {
    const dt = new THREE.DataTexture(new Uint8Array([40, 48, 74, 255]), 1, 1, THREE.RGBAFormat);
    dt.needsUpdate = true;
    return dt;
  }
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = lineHex;
  ctx.lineWidth = 4;
  for (let y = 0; y < size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
    const off = (y / 64) % 2 === 0 ? 0 : 32;
    for (let x = off; x < size; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + 64);
      ctx.stroke();
    }
  }
  ctx.fillStyle = accentHex;
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 12; i++) {
    ctx.fillRect(hash2D(i, 1) * size, hash2D(i, 2) * size, 12, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// BRANCHLESS SINGLE-PASS GLSL BIOME-SPLAT GROUND SHADER
// ---------------------------------------------------------------------------

function createGroundShaderMaterial(
  textures: {
    citadel: THREE.Texture;
    grove: THREE.Texture;
    obsidian: THREE.Texture;
    tidal: THREE.Texture;
  },
  arenaW: number,
  arenaH: number,
  dualScale: boolean
): THREE.ShaderMaterial {
  const vertexShader = /* glsl */ `
    varying vec2 vWorldXZ;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldXZ = wp.xz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  // Strict Android fp16 precision guardrail: highp for world UVs, noise & biome splat;
  // mediump strictly for color/lighting calculations. Zero divergent if/else branches!
  const fragmentShader = /* glsl */ `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #define P_HI highp
      #define P_MED mediump
    #else
      precision mediump float;
      #define P_HI mediump
      #define P_MED mediump
    #endif

    uniform sampler2D uCitadelTex;
    uniform sampler2D uGroveTex;
    uniform sampler2D uObsidianTex;
    uniform sampler2D uTidalTex;
    uniform P_HI vec2 uArenaSize;
    uniform P_HI float uTime;
    uniform P_MED vec3 uFogColor;
    uniform P_HI float uFogDensity;
    uniform P_HI vec3 uCameraPos;
    uniform P_HI vec3 uPlayerVision;
    uniform P_HI vec4 uSafeZoneXYZR;

    varying P_HI vec2 vWorldXZ;
    varying P_HI vec2 vUv;

    P_HI float hash12(P_HI vec2 p) {
      P_HI vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    P_HI float noise2D(P_HI vec2 p) {
      P_HI vec2 i = floor(p);
      P_HI vec2 f = fract(p);
      P_HI vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
        mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    P_MED vec3 sampleTile(sampler2D tex, P_HI vec2 uv) {
      P_MED vec3 col = texture2D(tex, uv).rgb;
      #ifdef ENABLE_DUAL_SCALE
        // Subtle rotated second scale eliminates wallpaper tiling strictly on High quality
        P_HI mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        P_MED vec3 col2 = texture2D(tex, (rot * uv) * 0.37).rgb;
        col = mix(col, col2, 0.34);
      #endif
      return col;
    }

    void main() {
      P_HI vec2 npos = vWorldXZ / max(uArenaSize, vec2(1.0));
      P_HI vec2 centered = npos - 0.5;
      P_HI float distCenter = length(centered);

      // Organic domain warp matching CPU evaluateBiomeWeights()
      P_HI float warp = 0.032 * sin(npos.x * 19.0 + npos.y * 11.0)
                      + 0.018 * cos(npos.x * 31.0 - npos.y * 23.0);

      // Branchless biome blend weights
      P_HI float groveMask = 1.0 - smoothstep(0.45, 0.56, npos.x + warp * 0.65);
      P_HI float northMask = 1.0 - smoothstep(0.50, 0.63, npos.y - warp * 0.55);
      P_HI float wCitadel = 1.0 - smoothstep(0.180, 0.260, distCenter + warp * 0.55);
      P_HI float outer = 1.0 - wCitadel;
      P_HI float wGrove = groveMask * northMask * outer;
      P_HI float wObsidian = (1.0 - groveMask) * northMask * outer;
      P_HI float wTidal = (1.0 - northMask) * outer;
      P_HI float wSum = max(0.0001, wCitadel + wGrove + wObsidian + wTidal);
      wCitadel /= wSum;
      wGrove /= wSum;
      wObsidian /= wSum;
      wTidal /= wSum;

      // Crisp world-space tiling UVs (1 tile = ~20-23m in 3D = razor-sharp stone & moss!)
      P_HI vec2 uvC = vWorldXZ * 0.044;
      P_HI vec2 uvG = vWorldXZ * 0.052;
      P_HI vec2 uvO = vWorldXZ * 0.044;
      P_HI vec2 uvT = vWorldXZ * 0.044;

      P_MED vec3 cCit = sampleTile(uCitadelTex, uvC);
      P_MED vec3 cGro = sampleTile(uGroveTex, uvG);
      P_MED vec3 cObs = sampleTile(uObsidianTex, uvO);
      P_MED vec3 cTid = sampleTile(uTidalTex, uvT);

      // Moonlit artistic color grading per biome (vibrant nocturnal fantasy, zero washed-out lime!)
      cCit *= vec3(1.08, 1.12, 1.38);
      cGro *= vec3(0.92, 1.06, 1.08);
      cObs *= vec3(1.04, 0.88, 1.12);
      cTid *= vec3(0.84, 1.04, 1.24);

      // Macro moonlight dapple noise breaks up repetition at every quality tier
      P_HI float macro = noise2D(vWorldXZ * 0.022);
      P_HI float fine = noise2D(vWorldXZ * 0.14);
      P_MED float dapple = 0.86 + 0.30 * macro;

      // Branchless biome mix
      P_MED vec3 baseCol = cCit * wCitadel + cGro * wGrove + cObs * wObsidian + cTid * wTidal;
      baseCol *= dapple;

      // Soft pulsing emissive veins in Obsidian magma & Tidal cyan stone cracks
      P_MED float pulse = 0.72 + 0.28 * sin(uTime * 2.1 + macro * 5.0);
      P_MED float magmaMask = smoothstep(0.32, 0.62, cObs.r - cObs.b * 0.85) * wObsidian;
      P_MED float tidalGlowMask = smoothstep(0.18, 0.46, cTid.g + cTid.b - cTid.r * 1.45) * wTidal;
      P_MED float runeMask = smoothstep(0.10, 0.34, (cCit.b + cCit.r * 0.55) - cCit.g * 1.12) * wCitadel;

      baseCol += vec3(0.98, 0.36, 0.08) * magmaMask * (0.56 * pulse);
      baseCol += vec3(0.10, 0.78, 0.98) * tidalGlowMask * (0.48 * pulse);
      baseCol += vec3(0.52, 0.32, 1.0) * runeMask * (0.48 * (0.78 + 0.22 * sin(uTime * 1.6)));

      // Subtle silvered bevel sheen + directional moonlight normal relief from noise & luminance
      P_HI float fineDir = noise2D(vWorldXZ * 0.14 + vec2(0.35, 0.26));
      P_MED float bevelSlope = clamp((fine - fineDir) * 1.45 + 0.15, 0.0, 1.0);
      P_MED float lum = dot(baseCol, vec3(0.299, 0.587, 0.114));
      P_MED vec3 moonSpec = vec3(0.46, 0.64, 1.0) * smoothstep(0.14, 0.58, lum) * (0.14 + 0.14 * bevelSlope);
      baseCol += moonSpec * (0.85 + 0.15 * fine);

      // Carved glowing moonlit spawn sanctuary inlay (branchless!)
      P_HI vec2 wc = vWorldXZ - uArenaSize * 0.5;
      P_HI float rSpawn = length(wc);
      P_HI float ringCyan = 1.0 - smoothstep(0.22, 0.65, abs(rSpawn - 14.2));
      P_HI float ringInner = 1.0 - smoothstep(0.12, 0.36, abs(rSpawn - 4.7));
      P_HI float ringGold = 1.0 - smoothstep(0.22, 0.62, abs(rSpawn - 8.6));
      P_HI float ringOuter = 1.0 - smoothstep(0.32, 0.96, abs(rSpawn - 107.0));
      P_MED float sanctCenter = 1.0 - smoothstep(7.8, 8.6, rSpawn);

      // Refined dark slate compass floor with delicate glowing cyan arcane runic spokes
      P_HI float ang = atan(wc.y, wc.x);
      P_HI float spoke = smoothstep(0.976, 0.997, abs(cos(ang * 4.0))) * step(1.5, rSpawn) * (1.0 - smoothstep(7.5, 8.2, rSpawn));
      P_HI float centerStar = (1.0 - smoothstep(0.65, 1.45, rSpawn));
      baseCol = mix(baseCol, vec3(0.05, 0.08, 0.19), sanctCenter * 0.80);
      baseCol += vec3(0.14, 0.82, 1.0) * (ringCyan * 0.78 + ringInner * 0.42 + spoke * 0.70 + centerStar * 0.52) * (0.86 + 0.14 * sin(uTime * 2.2));
      baseCol += vec3(0.96, 0.76, 0.30) * (ringGold * 0.92 + ringOuter * 0.60);

      // Subtle flagstone cardinal avenues leading N/S/E/W toward the 4 Citadel Jump Pads
      P_HI float onEW = (1.0 - smoothstep(4.2, 4.9, abs(wc.y))) * step(abs(wc.x), 110.0);
      P_HI float onNS = (1.0 - smoothstep(4.2, 4.9, abs(wc.x))) * step(abs(wc.y), 110.0);
      P_HI float onAve = max(onEW, onNS) * (1.0 - sanctCenter);
      P_MED vec3 aveSlate = cCit * vec3(1.18, 1.22, 1.46) + vec3(0.03, 0.05, 0.10);
      baseCol = mix(baseCol, aveSlate, onAve * 0.72);
      // Glowing cyan inlay line running straight up the center of each avenue
      P_HI float centerLine = max(
        (1.0 - smoothstep(0.12, 0.38, abs(wc.y))) * step(14.3, abs(wc.x)) * step(abs(wc.x), 106.5),
        (1.0 - smoothstep(0.12, 0.38, abs(wc.x))) * step(14.3, abs(wc.y)) * step(abs(wc.y), 106.5)
      );
      baseCol += vec3(0.18, 0.82, 1.0) * centerLine * (0.48 + 0.16 * sin(uTime * 2.4 - rSpawn * 0.12));

      // Crisp 520u fog vision boundary & safe-zone ring directly in terrain shader (zero extra DCs!)
      P_HI float dVision = length(vWorldXZ - uPlayerVision.xy);
      P_HI float visionRing = (1.0 - smoothstep(0.14, 0.48, abs(dVision - uPlayerVision.z))) * step(1.0, uPlayerVision.z);
      baseCol += vec3(0.45, 0.38, 0.96) * visionRing * 0.36;

      P_HI float dSafe = length(vWorldXZ - uSafeZoneXYZR.xy);
      P_HI float safeRing = (1.0 - smoothstep(0.18, 0.56, abs(dSafe - uSafeZoneXYZR.z))) * uSafeZoneXYZR.w;
      baseCol += vec3(0.22, 0.74, 0.97) * safeRing * 0.72;

      // Exponential distance fog matching the moonlit twilight sky
      P_HI float fDist = length(uCameraPos - vec3(vWorldXZ.x, 0.0, vWorldXZ.y));
      P_MED float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * fDist * fDist);
      baseCol = mix(baseCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

      gl_FragColor = vec4(baseCol, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `;

  return new THREE.ShaderMaterial({
    uniforms: {
      uCitadelTex: { value: textures.citadel },
      uGroveTex: { value: textures.grove },
      uObsidianTex: { value: textures.obsidian },
      uTidalTex: { value: textures.tidal },
      uArenaSize: { value: new THREE.Vector2(arenaW * GROUND_WORLD_SCALE, arenaH * GROUND_WORLD_SCALE) },
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(0x09122b) },
      uFogDensity: { value: 0.0028 },
      uCameraPos: { value: new THREE.Vector3(500, 50, 500) },
      uPlayerVision: { value: new THREE.Vector3(500, 500, 26) },
      uSafeZoneXYZR: { value: new THREE.Vector4(500, 500, 400, 0) },
    },
    defines: dualScale ? { ENABLE_DUAL_SCALE: 1 } : {},
    vertexShader,
    fragmentShader,
    depthWrite: true,
    toneMapped: true,
  });
}

/**
 * Custom lightweight vertex-sway opaque grass material driven solely by uTime.
 */
function createSwayGrassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(0x09122b) },
      uFogDensity: { value: 0.0028 },
      uCameraPos: { value: new THREE.Vector3(500, 50, 500) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vColor;
      varying float vFogDist;
      varying float vHeight;
      uniform vec3 uCameraPos;
      void main() {
        vColor = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #endif
        vHeight = clamp(position.y, 0.0, 1.2);
        vec3 localPos = position;
        float phase = 0.0;
        #ifdef USE_INSTANCING
          vec4 iWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          phase = iWorld.x * 0.17 + iWorld.z * 0.23;
        #endif
        float sway = sin(uTime * 2.1 + phase) * 0.18 * vHeight * vHeight;
        localPos.x += sway;
        localPos.z += sway * 0.55;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);
        vFogDist = length(uCameraPos - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
        #define G_MED mediump
      #else
        precision mediump float;
        #define G_MED mediump
      #endif
      uniform G_MED vec3 uFogColor;
      uniform float uFogDensity;
      varying G_MED vec3 vColor;
      varying float vFogDist;
      varying float vHeight;
      void main() {
        G_MED vec3 col = vColor * (0.64 + 0.68 * vHeight);
        // Moonlight silver-teal tip catch
        col += vec3(0.08, 0.24, 0.34) * smoothstep(0.55, 1.0, vHeight);
        G_MED float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDist * vFogDist);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------
// MOONLIT GROUND + INSTANCED FLORA SYSTEM
// ---------------------------------------------------------------------------

export class MoonlitGroundSystem {
  private group: THREE.Group = new THREE.Group();
  private arenaW: number;
  private arenaH: number;
  private quality: string;
  private isMobile: boolean;
  private isSoftwareGl: boolean;
  private maxAnisotropy: number;
  private caps: DressingCapSpec;

  // Ground shader mesh & textures
  private groundMesh: THREE.Mesh | null = null;
  private groundMat: THREE.ShaderMaterial | null = null;
  private groundTextures: Record<'citadel' | 'grove' | 'obsidian' | 'tidal', THREE.Texture> = {} as Record<
    'citadel' | 'grove' | 'obsidian' | 'tidal',
    THREE.Texture
  >;
  private ownsTexture: Record<string, boolean> = {};
  private loadedGroundWebp = false;

  // Beveled 3D stone avenue curbs & dressing pools (BatchedMesh when WEBGL_multi_draw is supported!)
  private supportsMultiDraw: boolean;
  private opaqueBatchMesh: THREE.BatchedMesh | null = null;
  private opaqueBatchMat: THREE.MeshStandardMaterial | null = null;
  private batchGeoCurbId = -1;
  private batchGeoCrystalId = -1;
  private batchGeoMushroomId = -1;
  private batchGeoRubbleId = -1;
  private batchCurbSlots: number[] = [];
  private batchDressingSlots: number[] = [];

  private curbMesh: THREE.InstancedMesh | null = null;

  // Camera-centered deterministic instanced dressing pools
  private grassMesh: THREE.InstancedMesh | null = null;
  private grassMat: THREE.ShaderMaterial | null = null;
  private crystalMesh: THREE.InstancedMesh | null = null;
  private crystalMat: THREE.MeshStandardMaterial | null = null;
  private crystalGlowMesh: THREE.InstancedMesh | null = null;
  private crystalGlowMat: THREE.MeshBasicMaterial | null = null;
  private mushroomMesh: THREE.InstancedMesh | null = null;
  private mushroomMat: THREE.MeshStandardMaterial | null = null;
  private rubbleMesh: THREE.InstancedMesh | null = null;
  private rubbleMat: THREE.MeshStandardMaterial | null = null;

  // Cell-crossing tracking (zero buffer churn!)
  private lastCellX = Number.NaN;
  private lastCellY = Number.NaN;
  private rebuildCount = 0;
  private activeCounts = { grass: 0, crystal: 0, mushroom: 0, rubble: 0, curbs: 0 };

  // Pre-allocated scratch math objects (zero per-frame GC)
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _euler = new THREE.Euler();
  private readonly _scale = new THREE.Vector3();
  private readonly _col = new THREE.Color();

  constructor(
    parent: THREE.Group,
    options: {
      arenaW: number;
      arenaH: number;
      quality: string;
      isMobile: boolean;
      isSoftwareGl: boolean;
      maxAnisotropy: number;
      supportsMultiDraw?: boolean;
    }
  ) {
    this.arenaW = options.arenaW;
    this.arenaH = options.arenaH;
    this.quality = options.quality;
    this.isMobile = options.isMobile;
    this.isSoftwareGl = options.isSoftwareGl;
    this.supportsMultiDraw = Boolean(options.supportsMultiDraw);
    this.maxAnisotropy = options.isSoftwareGl
      ? 1
      : options.isMobile
        ? Math.min(2, options.maxAnisotropy)
        : Math.min(4, options.maxAnisotropy);
    this.caps = getDressingCapsForQuality(this.quality, this.isMobile, this.isSoftwareGl);

    this.group.name = 'moonlit_ground_system';
    parent.add(this.group);

    this.initTexturesAndShader();
    this.buildAvenueCurbs();
    this.buildDressingPools();
    this.loadGroundWebp();
  }

  public getRebuildCount(): number {
    return this.rebuildCount;
  }

  public getActiveCounts(): { grass: number; crystal: number; mushroom: number; rubble: number; curbs: number } {
    return { ...this.activeCounts };
  }

  public setVisionAndSafeZone(
    playerX: number,
    playerY: number,
    visionRadiusWorld: number,
    safeX: number,
    safeY: number,
    safeRadiusWorld: number
  ): void {
    if (!this.groundMat) return;
    this.groundMat.uniforms.uPlayerVision.value.set(
      playerX * GROUND_WORLD_SCALE,
      playerY * GROUND_WORLD_SCALE,
      Math.max(0, visionRadiusWorld) * GROUND_WORLD_SCALE
    );
    const sr = Math.max(0, safeRadiusWorld) * GROUND_WORLD_SCALE;
    this.groundMat.uniforms.uSafeZoneXYZR.value.set(
      safeX * GROUND_WORLD_SCALE,
      safeY * GROUND_WORLD_SCALE,
      sr,
      sr > 1 ? 1 : 0
    );
  }

  private configureFloorTexture(tex: THREE.Texture): THREE.Texture {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
  }

  private initTexturesAndShader(): void {
    const cit = createFallbackTileTexture('#242942', '#121524', '#7c5cbf')!;
    const gro = createFallbackTileTexture('#1b4036', '#0f241f', '#38bdf8')!;
    const obs = createFallbackTileTexture('#2a1f2e', '#160d18', '#f97316')!;
    const tid = createFallbackTileTexture('#19384f', '#0d2030', '#22d3ee')!;
    this.groundTextures = {
      citadel: this.configureFloorTexture(cit),
      grove: this.configureFloorTexture(gro),
      obsidian: this.configureFloorTexture(obs),
      tidal: this.configureFloorTexture(tid),
    };
    this.ownsTexture = { citadel: true, grove: true, obsidian: true, tidal: true };

    const w = this.arenaW * GROUND_WORLD_SCALE;
    const d = this.arenaH * GROUND_WORLD_SCALE;
    const geo = new THREE.PlaneGeometry(w, d, 1, 1);
    geo.rotateX(-Math.PI / 2);

    this.groundMat = createGroundShaderMaterial(
      this.groundTextures,
      this.arenaW,
      this.arenaH,
      this.caps.dualScale
    );
    this.groundMesh = new THREE.Mesh(geo, this.groundMat);
    this.groundMesh.position.set(w * 0.5, 0, d * 0.5);
    this.groundMesh.name = 'moonlit_terrain_mesh';
    this.group.add(this.groundMesh);
  }

  /**
   * Loads ALL 4 crisp full-resolution 1024x1024 square WebP biome floor textures directly
   * via relative `./assets/Image/` paths (strictly preserved for GitHub Pages `/Arcane-try4/`).
   * Replaces the squashed 256x184 Canvas 2D thumbnails that caused blurry pixelation on mobile!
   */
  private loadGroundWebp(): void {
    if (this.loadedGroundWebp || typeof window === 'undefined') return;
    this.loadedGroundWebp = true;
    const loader = new THREE.TextureLoader();
    const manifest: Array<['citadel' | 'grove' | 'obsidian' | 'tidal', string, string]> = [
      ['citadel', './assets/Image/ground.webp', 'uCitadelTex'],
      ['grove', './assets/Image/grove_moonlit.webp', 'uGroveTex'],
      ['obsidian', './assets/Image/obsidian_moonlit.webp', 'uObsidianTex'],
      ['tidal', './assets/Image/tidal_moonlit.webp', 'uTidalTex'],
    ];

    const applyLoadedTexture = (
      key: 'citadel' | 'grove' | 'obsidian' | 'tidal',
      uniformName: string,
      tex: THREE.Texture,
      srcUrl: string,
      isTempObjectUrl: boolean
    ) => {
      if (!this.groundMat) {
        if (isTempObjectUrl) sharedResourcePack.revokeTempUrl(srcUrl);
        tex.dispose();
        return;
      }
      this.configureFloorTexture(tex);
      if (isTempObjectUrl) {
        // Revoke temporary blob ObjectURL immediately after Three.js uploads pixels to GPU VRAM
        const prevOnUpdate = tex.onUpdate;
        tex.onUpdate = (t: THREE.Texture) => {
          sharedResourcePack.revokeTempUrl(srcUrl);
          if (typeof prevOnUpdate === 'function') prevOnUpdate.call(tex, t);
          tex.onUpdate = null;
        };
      }
      if (this.ownsTexture[key] && this.groundTextures[key]) {
        this.groundTextures[key].dispose();
      }
      this.groundTextures[key] = tex;
      this.ownsTexture[key] = true;
      this.groundMat.uniforms[uniformName].value = tex;
      this.groundMat.needsUpdate = true;
    };

    for (const [key, url, uniformName] of manifest) {
      sharedResourcePack
        .resolveImageSource(url)
        .then(({ src, isTempObjectUrl }) => {
          loader.load(
            src,
            (tex) => applyLoadedTexture(key, uniformName, tex, src, isTempObjectUrl),
            undefined,
            () => {
              if (isTempObjectUrl) sharedResourcePack.revokeTempUrl(src);
              if (src !== url) {
                loader.load(
                  url,
                  (tex) => applyLoadedTexture(key, uniformName, tex, url, false),
                  undefined,
                  () => {
                    // Procedural fallback tile remains active cleanly
                  }
                );
              }
            }
          );
        })
        .catch(() => {
          loader.load(
            url,
            (tex) => applyLoadedTexture(key, uniformName, tex, url, false),
            undefined,
            () => {
              // Procedural fallback tile remains active cleanly
            }
          );
        });
    }
  }

  /**
   * Intentionally ignores squashed 256x184 2D Canvas thumbnails so mobile WebGL stays
   * razor-sharp with our full 1024x1024 square moonlit WebP textures.
   */
  public syncBiomeTiles(_biomeTiles: Record<string, HTMLCanvasElement | HTMLImageElement | null>): void {
    this.loadGroundWebp();
  }

  private buildAvenueCurbs(): void {
    const cx = this.arenaW * 0.5 * GROUND_WORLD_SCALE;
    const cz = this.arenaH * 0.5 * GROUND_WORLD_SCALE;
    const aveLen = 107.0;
    const segsPerSide = 10;
    const maxCurbs = 4 * 2 * segsPerSide;

    if (this.supportsMultiDraw) {
      const curbGeo = buildCurbGeometry();
      const crystalGeo = buildCrystalClusterGeometry();
      const mushGeo = buildMushroomGeometry();
      const rubbleGeo = buildRubbleGeometry();

      const maxDress = this.caps.crystalMax + this.caps.mushroomMax + this.caps.rubbleMax;
      const totalSlots = maxCurbs + maxDress;
      const totalVerts =
        curbGeo.attributes.position.count +
        crystalGeo.attributes.position.count +
        mushGeo.attributes.position.count +
        rubbleGeo.attributes.position.count +
        64;

      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.62,
        metalness: 0.12,
        flatShading: true,
      });
      mat.customProgramCacheKey = () => 'moonlit-flora-batched-v1';
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute float aFloraEmissive;\nvarying float vFloraEmissive;'
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvFloraEmissive = aFloraEmissive;'
          );
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vFloraEmissive;')
          .replace(
            '#include <emissivemap_fragment>',
            '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n  totalEmissiveRadiance += vColor.rgb * vFloraEmissive;\n#endif'
          );
      };

      const batch = new THREE.BatchedMesh(totalSlots, totalVerts, 0, mat);
      batch.name = 'MoonlitDressingBatched';
      batch.frustumCulled = false;
      batch.perObjectFrustumCulled = false;
      batch.sortObjects = false;

      this.batchGeoCurbId = batch.addGeometry(curbGeo);
      this.batchGeoCrystalId = batch.addGeometry(crystalGeo);
      this.batchGeoMushroomId = batch.addGeometry(mushGeo);
      this.batchGeoRubbleId = batch.addGeometry(rubbleGeo);
      curbGeo.dispose();
      crystalGeo.dispose();
      mushGeo.dispose();
      rubbleGeo.dispose();

      this.batchCurbSlots = [];
      let idx = 0;
      const startDist = 15.6;
      const step = (aveLen - startDist) / segsPerSide;
      for (let dir = 0; dir < 4; dir++) {
        const isEW = dir >= 2;
        const sign = dir % 2 === 0 ? 1 : -1;
        for (const side of [-1, 1]) {
          for (let s = 0; s < segsPerSide; s++) {
            const slot = batch.addInstance(this.batchGeoCurbId);
            const dist = startDist + (s + 0.5) * step;
            if (isEW) {
              this._pos.set(cx + sign * dist, 0, cz + side * 4.82);
              this._euler.set(0, Math.PI * 0.5, 0);
            } else {
              this._pos.set(cx + side * 4.82, 0, cz + sign * dist);
              this._euler.set(0, 0, 0);
            }
            const jitter = 0.88 + hash2D(idx, dir) * 0.22;
            this._scale.set(1.0, jitter, step * 0.9);
            this._quat.setFromEuler(this._euler);
            this._mat4.compose(this._pos, this._quat, this._scale);
            batch.setMatrixAt(slot, this._mat4);
            this._col.setHex(s % 2 === 0 ? 0x4b5c82 : 0x2f3b57);
            batch.setColorAt(slot, this._col);
            batch.setVisibleAt(slot, true);
            this.batchCurbSlots.push(slot);
            idx++;
          }
        }
      }

      this.batchDressingSlots = [];
      this._mat4.identity();
      this._col.setHex(0xffffff);
      for (let i = 0; i < maxDress; i++) {
        const slot = batch.addInstance(this.batchGeoRubbleId);
        batch.setMatrixAt(slot, this._mat4);
        batch.setColorAt(slot, this._col);
        batch.setVisibleAt(slot, false);
        this.batchDressingSlots.push(slot);
      }

      this.opaqueBatchMesh = batch;
      this.opaqueBatchMat = mat;
      this.activeCounts.curbs = idx;
      this.group.add(batch);
      return;
    }

    // Fallback when WEBGL_multi_draw is unavailable
    const geo = new THREE.BoxGeometry(0.68, 0.18, 1.0);
    geo.translate(0, 0.09, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x3b4868,
      roughness: 0.72,
      metalness: 0.22,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, maxCurbs);
    mesh.name = 'MoonlitAvenueCurbs';
    mesh.frustumCulled = false;

    let idx = 0;
    const startDist = 15.6;
    const step = (aveLen - startDist) / segsPerSide;
    for (let dir = 0; dir < 4; dir++) {
      const isEW = dir >= 2;
      const sign = dir % 2 === 0 ? 1 : -1;
      for (const side of [-1, 1]) {
        for (let s = 0; s < segsPerSide; s++) {
          const dist = startDist + (s + 0.5) * step;
          if (isEW) {
            this._pos.set(cx + sign * dist, 0, cz + side * 4.82);
            this._euler.set(0, Math.PI * 0.5, 0);
          } else {
            this._pos.set(cx + side * 4.82, 0, cz + sign * dist);
            this._euler.set(0, 0, 0);
          }
          const jitter = 0.88 + hash2D(idx, dir) * 0.22;
          this._scale.set(1.0, jitter, step * 0.9);
          this._quat.setFromEuler(this._euler);
          this._mat4.compose(this._pos, this._quat, this._scale);
          mesh.setMatrixAt(idx, this._mat4);
          this._col.setHex(s % 2 === 0 ? 0x4b5c82 : 0x2f3b57);
          mesh.setColorAt(idx, this._col);
          idx++;
        }
      }
    }
    mesh.count = idx;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.curbMesh = mesh;
    this.activeCounts.curbs = idx;
    this.group.add(mesh);
  }

  private buildDressingPools(): void {
    // 1. Opaque swaying moonlit grass tufts
    const grassGeo = buildGrassTuftGeometry();
    this.grassMat = createSwayGrassMaterial();
    this.grassMesh = new THREE.InstancedMesh(grassGeo, this.grassMat, this.caps.grassMax);
    this.grassMesh.name = 'MoonlitGrass';
    this.grassMesh.count = 0;
    this.grassMesh.frustumCulled = false;
    this.grassMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.grassMesh);

    // 2. Soft additive glow halo for crystal flora
    const glowGeo = new THREE.IcosahedronGeometry(0.68, 1);
    glowGeo.scale(1.0, 1.15, 1.0);
    glowGeo.translate(0, 0.72, 0);
    this.crystalGlowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.085,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.crystalGlowMesh = new THREE.InstancedMesh(glowGeo, this.crystalGlowMat, this.caps.crystalMax);
    this.crystalGlowMesh.name = 'MoonlitCrystalHalos';
    this.crystalGlowMesh.count = 0;
    this.crystalGlowMesh.frustumCulled = false;
    this.crystalGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crystalGlowMesh);

    if (this.opaqueBatchMesh) {
      return;
    }

    // Fallback separate InstancedMeshes when multi-draw batching is unavailable
    const crystalGeo = buildCrystalClusterGeometry();
    this.crystalMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.22,
      metalness: 0.24,
      emissive: 0x0b2545,
      emissiveIntensity: 0.56,
    });
    this.crystalMesh = new THREE.InstancedMesh(crystalGeo, this.crystalMat, this.caps.crystalMax);
    this.crystalMesh.name = 'MoonlitCrystals';
    this.crystalMesh.count = 0;
    this.crystalMesh.frustumCulled = false;
    this.crystalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crystalMesh);

    const mushGeo = buildMushroomGeometry();
    this.mushroomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.06,
      emissive: 0x162447,
      emissiveIntensity: 0.42,
    });
    this.mushroomMesh = new THREE.InstancedMesh(mushGeo, this.mushroomMat, this.caps.mushroomMax);
    this.mushroomMesh.name = 'MoonlitMushrooms';
    this.mushroomMesh.count = 0;
    this.mushroomMesh.frustumCulled = false;
    this.mushroomMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.mushroomMesh);

    const rubbleGeo = buildRubbleGeometry();
    this.rubbleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0.06,
      flatShading: true,
    });
    this.rubbleMesh = new THREE.InstancedMesh(rubbleGeo, this.rubbleMat, this.caps.rubbleMax);
    this.rubbleMesh.name = 'MoonlitRubble';
    this.rubbleMesh.count = 0;
    this.rubbleMesh.frustumCulled = false;
    this.rubbleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.rubbleMesh);
  }

  /**
   * Rebuilds camera-centered dressing instances strictly when the camera crosses
   * into a new spatial cell. Per-frame animation runs purely via `uTime`.
   */
  public update(camX: number, camY: number, camPos: THREE.Vector3, time: number, reducedMotion: boolean): void {
    const uTime = reducedMotion ? 0.0 : time;

    if (this.groundMat) {
      this.groundMat.uniforms.uTime.value = uTime;
      this.groundMat.uniforms.uCameraPos.value.copy(camPos);
    }
    if (this.grassMat) {
      this.grassMat.uniforms.uTime.value = uTime;
      this.grassMat.uniforms.uCameraPos.value.copy(camPos);
    }
    if (this.crystalGlowMat) {
      this.crystalGlowMat.opacity = reducedMotion ? 0.09 : 0.065 + 0.04 * Math.sin(uTime * 2.2);
    }

    const { cellX, cellY } = computeCameraCellCoords(camX, camY, DRESSING_CELL_WORLD);
    if (cellX === this.lastCellX && cellY === this.lastCellY) return;
    this.lastCellX = cellX;
    this.lastCellY = cellY;
    this.rebuildDressingForCell(cellX, cellY);
  }

  private rebuildDressingForCell(centerCellX: number, centerCellY: number): void {
    this.rebuildCount++;
    let gIdx = 0;
    let cIdx = 0;
    let mIdx = 0;
    let rIdx = 0;
    let bIdx = 0;
    const rad = this.caps.gridRadiusCells;
    const useBatch = Boolean(this.opaqueBatchMesh);

    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const cx = centerCellX + dx;
        const cy = centerCellY + dy;
        const baseX = cx * DRESSING_CELL_WORLD;
        const baseY = cy * DRESSING_CELL_WORLD;

        for (let s = 0; s < 5; s++) {
          const rx = hash2D(cx + s * 13.7, cy - s * 5.3, 1.1);
          const ry = hash2D(cx - s * 7.1, cy + s * 17.9, 2.3);
          const wx = baseX + rx * DRESSING_CELL_WORLD;
          const wy = baseY + ry * DRESSING_CELL_WORLD;

          if (isDressingExcluded(wx, wy, this.arenaW, this.arenaH)) continue;

          const bw = evaluateBiomeWeights(wx, wy, this.arenaW, this.arenaH);
          const pick = hash2D(cx * 3 + s, cy * 7 - s, 9.7);
          const yaw = hash2D(cx + s, cy + s, 4.2) * Math.PI * 2;
          const scaleVar = 0.78 + hash2D(cx - s, cy + s * 2, 6.5) * 0.85;

          const px = wx * GROUND_WORLD_SCALE;
          const pz = wy * GROUND_WORLD_SCALE;

          // Crystal flora
          const crystalChance = bw.citadel * 0.24 + bw.tidal * 0.30 + bw.obsidian * 0.18 + bw.grove * 0.14;
          if (
            pick < crystalChance &&
            cIdx < this.caps.crystalMax &&
            this.crystalGlowMesh &&
            (useBatch ? bIdx < this.batchDressingSlots.length : Boolean(this.crystalMesh))
          ) {
            const cScale = 0.85 + scaleVar * 0.65;
            this._pos.set(px, 0, pz);
            this._euler.set(0, yaw, 0);
            this._quat.setFromEuler(this._euler);
            this._scale.set(cScale, cScale * (0.9 + rx * 0.35), cScale);
            this._mat4.compose(this._pos, this._quat, this._scale);

            if (bw.obsidian > 0.45) this._col.setHex(pick < 0.08 ? 0xea580c : 0x9333ea);
            else if (bw.citadel > 0.45) this._col.setHex(ry > 0.5 ? 0x0ea5e9 : 0x9333ea);
            else if (bw.grove > 0.45) this._col.setHex(ry > 0.5 ? 0x0d9488 : 0x6366f1);
            else this._col.setHex(0x0284c7);

            if (this.opaqueBatchMesh) {
              const slot = this.batchDressingSlots[bIdx++];
              this.opaqueBatchMesh.setGeometryIdAt(slot, this.batchGeoCrystalId);
              this.opaqueBatchMesh.setMatrixAt(slot, this._mat4);
              this.opaqueBatchMesh.setColorAt(slot, this._col);
              this.opaqueBatchMesh.setVisibleAt(slot, true);
            } else if (this.crystalMesh) {
              this.crystalMesh.setMatrixAt(cIdx, this._mat4);
              this.crystalMesh.setColorAt(cIdx, this._col);
            }
            this.crystalGlowMesh.setMatrixAt(cIdx, this._mat4);
            this.crystalGlowMesh.setColorAt(cIdx, this._col);
            cIdx++;
            continue;
          }

          // Swaying moonlit grass tufts
          const grassChance = crystalChance + bw.grove * 0.52 + bw.citadel * 0.28 + bw.tidal * 0.26;
          if (pick < grassChance && gIdx < this.caps.grassMax && this.grassMesh) {
            this._pos.set(px, 0, pz);
            this._euler.set(0, yaw, 0);
            this._quat.setFromEuler(this._euler);
            this._scale.set(scaleVar * 1.15, scaleVar * 1.1, scaleVar * 1.15);
            this._mat4.compose(this._pos, this._quat, this._scale);
            this.grassMesh.setMatrixAt(gIdx, this._mat4);

            if (bw.grove > 0.45) this._col.setHex(rx > 0.5 ? 0x166552 : 0x1c7d65);
            else if (bw.tidal > 0.45) this._col.setHex(0x1b6673);
            else this._col.setHex(0x284e63);

            this.grassMesh.setColorAt(gIdx, this._col);
            gIdx++;
            continue;
          }

          // Luminous Grove mushrooms
          const mushChance = grassChance + bw.grove * 0.16 + bw.citadel * 0.08 + bw.tidal * 0.08;
          if (
            pick < mushChance &&
            mIdx < this.caps.mushroomMax &&
            (useBatch ? bIdx < this.batchDressingSlots.length : Boolean(this.mushroomMesh))
          ) {
            const ms = 0.8 + scaleVar * 0.65;
            this._pos.set(px, 0, pz);
            this._euler.set(0, yaw, 0);
            this._quat.setFromEuler(this._euler);
            this._scale.set(ms, ms, ms);
            this._mat4.compose(this._pos, this._quat, this._scale);
            this._col.setHex(rx > 0.55 ? 0x06b6d4 : 0x8b5cf6);

            if (this.opaqueBatchMesh) {
              const slot = this.batchDressingSlots[bIdx++];
              this.opaqueBatchMesh.setGeometryIdAt(slot, this.batchGeoMushroomId);
              this.opaqueBatchMesh.setMatrixAt(slot, this._mat4);
              this.opaqueBatchMesh.setColorAt(slot, this._col);
              this.opaqueBatchMesh.setVisibleAt(slot, true);
            } else if (this.mushroomMesh) {
              this.mushroomMesh.setMatrixAt(mIdx, this._mat4);
              this.mushroomMesh.setColorAt(mIdx, this._col);
            }
            mIdx++;
            continue;
          }

          // Broken marble rubble & mossy pebbles
          if (
            rIdx < this.caps.rubbleMax &&
            (useBatch ? bIdx < this.batchDressingSlots.length : Boolean(this.rubbleMesh))
          ) {
            this._pos.set(px, 0, pz);
            this._euler.set(0, yaw, 0);
            this._quat.setFromEuler(this._euler);
            const rs = 0.72 + scaleVar * 0.6;
            this._scale.set(rs, rs * 0.9, rs);
            this._mat4.compose(this._pos, this._quat, this._scale);

            if (bw.obsidian > 0.45) this._col.setHex(0x3d3145);
            else if (bw.citadel > 0.45) this._col.setHex(0x525d7a);
            else if (bw.grove > 0.45) this._col.setHex(0x475e5a);
            else this._col.setHex(0x3c5870);

            if (this.opaqueBatchMesh) {
              const slot = this.batchDressingSlots[bIdx++];
              this.opaqueBatchMesh.setGeometryIdAt(slot, this.batchGeoRubbleId);
              this.opaqueBatchMesh.setMatrixAt(slot, this._mat4);
              this.opaqueBatchMesh.setColorAt(slot, this._col);
              this.opaqueBatchMesh.setVisibleAt(slot, true);
            } else if (this.rubbleMesh) {
              this.rubbleMesh.setMatrixAt(rIdx, this._mat4);
              this.rubbleMesh.setColorAt(rIdx, this._col);
            }
            rIdx++;
          }
        }
      }
    }

    if (this.opaqueBatchMesh) {
      for (let i = bIdx; i < this.batchDressingSlots.length; i++) {
        this.opaqueBatchMesh.setVisibleAt(this.batchDressingSlots[i], false);
      }
    }

    const commit = (mesh: THREE.InstancedMesh | null, count: number) => {
      if (!mesh) return;
      mesh.count = count;
      if (count > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    };
    commit(this.grassMesh, gIdx);
    commit(this.crystalMesh, cIdx);
    commit(this.crystalGlowMesh, cIdx);
    commit(this.mushroomMesh, mIdx);
    commit(this.rubbleMesh, rIdx);

    this.activeCounts.grass = gIdx;
    this.activeCounts.crystal = cIdx;
    this.activeCounts.mushroom = mIdx;
    this.activeCounts.rubble = rIdx;
  }

  public dispose(): void {
    const disposeMesh = (m: THREE.Mesh | THREE.InstancedMesh | THREE.BatchedMesh | null) => {
      if (!m) return;
      this.group.remove(m);
      if ('dispose' in m && typeof (m as THREE.BatchedMesh).dispose === 'function' && (m as THREE.BatchedMesh).isBatchedMesh) {
        (m as THREE.BatchedMesh).dispose();
      }
      if (m.geometry) m.geometry.dispose();
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    };
    disposeMesh(this.groundMesh);
    disposeMesh(this.opaqueBatchMesh);
    disposeMesh(this.curbMesh);
    disposeMesh(this.grassMesh);
    disposeMesh(this.crystalMesh);
    disposeMesh(this.crystalGlowMesh);
    disposeMesh(this.mushroomMesh);
    disposeMesh(this.rubbleMesh);

    for (const k of ['citadel', 'grove', 'obsidian', 'tidal'] as const) {
      if (this.ownsTexture[k] && this.groundTextures[k]) {
        this.groundTextures[k].dispose();
      }
    }
    this.ownsTexture = {};
    this.groundMesh = null;
    this.groundMat = null;
    this.opaqueBatchMesh = null;
    this.opaqueBatchMat = null;
    this.batchCurbSlots = [];
    this.batchDressingSlots = [];
    this.curbMesh = null;
    this.grassMesh = null;
    this.grassMat = null;
    this.crystalMesh = null;
    this.crystalMat = null;
    this.crystalGlowMesh = null;
    this.crystalGlowMat = null;
    this.mushroomMesh = null;
    this.mushroomMat = null;
    this.rubbleMesh = null;
    this.rubbleMat = null;

    if (this.group.parent) this.group.parent.remove(this.group);
  }
}
