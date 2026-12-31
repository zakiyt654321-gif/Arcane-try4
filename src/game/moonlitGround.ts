// ============================================================================
// ARCANE ROYALE — SUNLIT HIGHLAND BIOME GROUND & CLEAN FLORA SYSTEM (WORLD 1+3)
// ============================================================================
// Sun-bleached ivory flagstones, desaturated olive highland grass, and subtle
// oxidized verdigris-copper inlays with:
//   - Single-pass branchless GLSL 4-biome splat shader (highp world UVs/noise,
//     mediump color/lighting, High-only dual-scale anti-tiling).
//   - Calmed larger flagstone UVs + razor-thin pale-azure/white-gold safe arc.
//   - Subtle outer horizon-haze transition past the 520u vision radius.
//   - Sunlit carved ivory & oxidized-copper avenue curbs (0 neon clutter).
//   - Natural swaying olive highland grass tufts ONLY in grass-dominant zones
//     (zero neon crystal spikes, glowing mushrooms, or pebble smudges).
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
      grassMax: 120,
      crystalMax: 0,
      mushroomMax: 0,
      rubbleMax: 0,
      dualScale: false,
    };
  }
  if (q === 'medium' || isMobile) {
    return {
      gridRadiusCells: 5,
      grassMax: 210,
      crystalMax: 0,
      mushroomMax: 0,
      rubbleMax: 0,
      dualScale: false,
    };
  }
  return {
    gridRadiusCells: 6,
    grassMax: 320,
    crystalMax: 0,
    mushroomMax: 0,
    rubbleMax: 0,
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

    P_MED vec3 srgbToLin(P_MED vec3 c) {
      return pow(max(c, vec3(0.0)), vec3(2.2));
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

      // Calmed, larger world-space tiling UVs (~1.65x larger flagstones than old grid)
      P_HI vec2 uvC = vWorldXZ * 0.0265;
      P_HI vec2 uvG = vWorldXZ * 0.0320;
      P_HI vec2 uvO = vWorldXZ * 0.0275;
      P_HI vec2 uvT = vWorldXZ * 0.0275;

      P_MED vec3 sCit = sampleTile(uCitadelTex, uvC);
      P_MED vec3 sGro = sampleTile(uGroveTex, uvG);
      P_MED vec3 sObs = sampleTile(uObsidianTex, uvO);
      P_MED vec3 sTid = sampleTile(uTidalTex, uvT);

      // Extract luminance/stone mortar structure from unmodified .webp tiles (already linear under SRGBColorSpace)
      // and retint cleanly in linear space to World 1+3 Sunlit Fantasy Highland + Ivory/Verdigris Temple
      P_MED float lCit = pow(clamp(dot(sCit, vec3(0.299, 0.587, 0.114)), 0.0, 1.0), 0.52);
      P_MED float lGro = pow(clamp(dot(sGro, vec3(0.299, 0.587, 0.114)), 0.0, 1.0), 0.55);
      P_MED float lObs = pow(clamp(dot(sObs, vec3(0.299, 0.587, 0.114)), 0.0, 1.0), 0.52);
      P_MED float lTid = pow(clamp(dot(sTid, vec3(0.299, 0.587, 0.114)), 0.0, 1.0), 0.52);

      // Warm ivory limestone flagstones (#DDD3BE) with olive-moss mortar crevices
      P_MED float citStone = smoothstep(0.16, 0.62, lCit);
      P_MED vec3 cCit = mix(srgbToLin(vec3(0.39, 0.42, 0.24)), srgbToLin(vec3(0.84, 0.78, 0.65)), citStone);
      cCit *= (0.86 + 0.22 * smoothstep(0.28, 0.88, lCit));

      // Rich olive highland grass (#7D8E54) with sunlit meadow variation
      P_HI float macro = noise2D(vWorldXZ * 0.022);
      P_HI float fine = noise2D(vWorldXZ * 0.11);
      P_MED float groBlade = smoothstep(0.14, 0.58, lGro);
      P_MED vec3 cGro = mix(srgbToLin(vec3(0.29, 0.37, 0.18)), srgbToLin(vec3(0.54, 0.62, 0.33)), groBlade * 0.76 + fine * 0.24);

      // Warm sun-baked highland travertine/sandstone (replaces dark Obsidian forge)
      P_MED float obsStone = smoothstep(0.16, 0.60, lObs);
      P_MED vec3 cObs = mix(srgbToLin(vec3(0.37, 0.33, 0.25)), srgbToLin(vec3(0.75, 0.66, 0.52)), obsStone);

      // Sun-bleached marble + muted oxidized verdigris-copper (#5F8D86) accents
      P_MED float tidStone = smoothstep(0.16, 0.60, lTid);
      P_MED vec3 cTid = mix(srgbToLin(vec3(0.30, 0.47, 0.44)), srgbToLin(vec3(0.76, 0.78, 0.69)), tidStone);

      // Branchless biome mix + subtle sunlit grass seam tufts in Citadel flagstones
      P_MED vec3 baseCol = cCit * wCitadel + cGro * wGrove + cObs * wObsidian + cTid * wTidal;
      P_MED float mossPatch = smoothstep(0.56, 0.80, macro) * (1.0 - smoothstep(0.22, 0.50, lCit)) * wCitadel;
      baseCol = mix(baseCol, srgbToLin(vec3(0.45, 0.53, 0.28)), mossPatch * 0.64);

      // Subtle stone tile block contrast + sunlit cloud-dapple variation (zero flat milkiness)
      P_MED float dapple = 0.88 + 0.18 * macro + 0.08 * (fine - 0.5);
      baseCol *= dapple;

      // Crisp carved sun-warmed stone highlight
      P_HI float fineDir = noise2D(vWorldXZ * 0.11 + vec2(0.32, 0.24));
      P_MED float bevelSlope = clamp((fine - fineDir) * 1.2 + 0.5, 0.0, 1.0);
      baseCol += srgbToLin(vec3(0.26, 0.23, 0.16)) * smoothstep(0.32, 0.74, citStone * wCitadel + obsStone * wObsidian) * bevelSlope * 0.42;

      // Sunlit Sanctuary Courtyard Medallion & Oxidized-Copper Greek-Key Trim (branchless!)
      P_HI vec2 wc = vWorldXZ - uArenaSize * 0.5;
      P_HI float rSpawn = length(wc);
      P_HI float ringVerdigrisOuter = 1.0 - smoothstep(0.24, 0.58, abs(rSpawn - 13.8));
      P_HI float ringVerdigrisInner = 1.0 - smoothstep(0.18, 0.44, abs(rSpawn - 8.5));
      P_HI float ringBronzeCenter = 1.0 - smoothstep(0.14, 0.36, abs(rSpawn - 4.7));
      P_HI float ringOuterBorder = 1.0 - smoothstep(0.36, 0.92, abs(rSpawn - 107.0));
      P_MED float sanctCenter = 1.0 - smoothstep(7.9, 8.6, rSpawn);

      P_MED vec3 verdigris = srgbToLin(vec3(0.34, 0.54, 0.51));
      P_MED vec3 antiqueBronze = srgbToLin(vec3(0.65, 0.52, 0.30));
      P_MED vec3 ivoryStone = srgbToLin(vec3(0.86, 0.80, 0.68));

      // Subtle carved ivory compass plaza at spawn
      baseCol = mix(baseCol, ivoryStone * (0.90 + 0.12 * fine), sanctCenter * 0.62);
      baseCol = mix(baseCol, verdigris, (ringVerdigrisOuter * 0.75 + ringVerdigrisInner * 0.72 + ringOuterBorder * 0.52));
      baseCol = mix(baseCol, antiqueBronze, ringBronzeCenter * 0.68);

      // Flagstone cardinal avenues leading N/S/E/W framed with subtle oxidized-copper trim lines
      P_HI float onEW = (1.0 - smoothstep(4.1, 4.7, abs(wc.y))) * step(abs(wc.x), 110.0);
      P_HI float onNS = (1.0 - smoothstep(4.1, 4.7, abs(wc.x))) * step(abs(wc.y), 110.0);
      P_HI float onAve = max(onEW, onNS) * (1.0 - sanctCenter);
      P_MED vec3 aveIvory = mix(srgbToLin(vec3(0.66, 0.62, 0.50)), srgbToLin(vec3(0.86, 0.81, 0.69)), citStone);
      baseCol = mix(baseCol, aveIvory, onAve * 0.84);

      // Subtle Greek-key-inspired segmented verdigris border strip along avenue edges
      P_HI float ewBorder = (1.0 - smoothstep(0.14, 0.34, abs(abs(wc.y) - 3.65))) * step(13.8, abs(wc.x)) * step(abs(wc.x), 107.0);
      P_HI float nsBorder = (1.0 - smoothstep(0.14, 0.34, abs(abs(wc.x) - 3.65))) * step(13.8, abs(wc.y)) * step(abs(wc.y), 107.0);
      P_HI float keyDashEW = step(0.32, fract(wc.x * 0.82));
      P_HI float keyDashNS = step(0.32, fract(wc.y * 0.82));
      P_MED float copperTrim = max(ewBorder * (0.48 + 0.52 * keyDashEW), nsBorder * (0.48 + 0.52 * keyDashNS));
      baseCol = mix(baseCol, verdigris * 0.85, copperTrim * 0.82);

      // Subtle outer fog-of-war transition past 520u vision radius (soft daylight haze, zero purple ring!)
      P_HI float dVision = length(vWorldXZ - uPlayerVision.xy);
      P_MED float outsideVision = smoothstep(uPlayerVision.z - 2.0, uPlayerVision.z + 18.0, dVision) * step(1.0, uPlayerVision.z);
      baseCol = mix(baseCol, mix(baseCol, uFogColor, 0.30), outsideVision * 0.52);

      // Razor-thin luminous white-gold / pale-azure safe-zone arc line (zero thick neon stripe!)
      P_HI float dSafe = length(vWorldXZ - uSafeZoneXYZR.xy);
      P_HI float safeLineCore = (1.0 - smoothstep(0.05, 0.16, abs(dSafe - uSafeZoneXYZR.z))) * uSafeZoneXYZR.w;
      P_HI float safeLineGlow = (1.0 - smoothstep(0.12, 0.44, abs(dSafe - uSafeZoneXYZR.z))) * uSafeZoneXYZR.w;
      baseCol += srgbToLin(vec3(0.68, 0.90, 1.0)) * safeLineGlow * 0.42;
      baseCol = mix(baseCol, srgbToLin(vec3(0.98, 0.98, 0.94)), clamp(safeLineCore * 0.94, 0.0, 0.96));

      // Clean linear sky-blue horizon fog measured in horizontal XZ distance from active focus
      // so the arena stays crisp & vibrant even while diving from high altitude during drop!
      P_MED float fogFactor = smoothstep(64.0, 215.0, dVision);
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
      uFogColor: { value: new THREE.Color(0xc2dbee) },
      uFogDensity: { value: 0.0012 },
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
 * Custom lightweight vertex-sway opaque highland grass material driven solely by uTime.
 */
function createSwayGrassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(0xc2dbee) },
      uFogDensity: { value: 0.0012 },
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
        float sway = sin(uTime * 1.9 + phase) * 0.14 * vHeight * vHeight;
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
        G_MED vec3 col = vColor * (0.72 + 0.42 * vHeight);
        // Warm sunlit blade tip catch
        col += vec3(0.10, 0.11, 0.03) * smoothstep(0.50, 1.0, vHeight);
        G_MED float fogFactor = smoothstep(68.0, 210.0, vFogDist);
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
    const cit = createFallbackTileTexture('#ddd3be', '#9f977b', '#5f8d86')!;
    const gro = createFallbackTileTexture('#7d8e54', '#5c6b3d', '#94a664')!;
    const obs = createFallbackTileTexture('#c1b298', '#8e7e64', '#5f8d86')!;
    const tid = createFallbackTileTexture('#c4ccc2', '#6c8d86', '#5f8d86')!;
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
            this._col.setHex(s % 2 === 0 ? 0xddd3be : 0xc8bc9f);
            batch.setColorAt(slot, this._col);
            batch.setVisibleAt(slot, true);
            this.batchCurbSlots.push(slot);
            idx++;
          }
        }
      }

      this.batchDressingSlots = [];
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
      color: 0xd9cfb8,
      roughness: 0.78,
      metalness: 0.08,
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
          this._col.setHex(s % 2 === 0 ? 0xddd3be : 0xc8bc9f);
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
    // Sunlit olive highland grass tufts ONLY (zero neon crystals, glowing mushrooms, or rubble smudges)
    const grassGeo = buildGrassTuftGeometry();
    this.grassMat = createSwayGrassMaterial();
    this.grassMesh = new THREE.InstancedMesh(grassGeo, this.grassMat, this.caps.grassMax);
    this.grassMesh.name = 'MoonlitGrass';
    this.grassMesh.count = 0;
    this.grassMesh.frustumCulled = false;
    this.grassMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.grassMesh);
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
    const rad = this.caps.gridRadiusCells;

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
          // Only place grass tufts in grass-dominant zones (avoid stone courtyard center!)
          if (bw.citadel > 0.65) continue;

          const pick = hash2D(cx * 3 + s, cy * 7 - s, 9.7);
          const grassChance = bw.grove * 0.62 + bw.tidal * 0.24 + bw.obsidian * 0.16 + bw.citadel * 0.10;
          if (pick < grassChance && gIdx < this.caps.grassMax && this.grassMesh) {
            const yaw = hash2D(cx + s, cy + s, 4.2) * Math.PI * 2;
            const scaleVar = 0.72 + hash2D(cx - s, cy + s * 2, 6.5) * 0.72;
            this._pos.set(wx * GROUND_WORLD_SCALE, 0, wy * GROUND_WORLD_SCALE);
            this._euler.set(0, yaw, 0);
            this._quat.setFromEuler(this._euler);
            this._scale.set(scaleVar * 1.12, scaleVar * 0.92, scaleVar * 1.12);
            this._mat4.compose(this._pos, this._quat, this._scale);
            this.grassMesh.setMatrixAt(gIdx, this._mat4);

            if (bw.grove > 0.45) this._col.setHex(rx > 0.5 ? 0x6f8245 : 0x7d8e54);
            else if (bw.tidal > 0.45) this._col.setHex(0x6c865b);
            else this._col.setHex(0x889152);

            this.grassMesh.setColorAt(gIdx, this._col);
            gIdx++;
          }
        }
      }
    }

    if (this.grassMesh) {
      this.grassMesh.count = gIdx;
      if (gIdx > 0) {
        this.grassMesh.instanceMatrix.needsUpdate = true;
        if (this.grassMesh.instanceColor) this.grassMesh.instanceColor.needsUpdate = true;
      }
    }

    this.activeCounts.grass = gIdx;
    this.activeCounts.crystal = 0;
    this.activeCounts.mushroom = 0;
    this.activeCounts.rubble = 0;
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
