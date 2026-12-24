#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

// Node.js 22 FileReader shim for Three.js GLTFExporter binary output
if (typeof globalThis.FileReader === 'undefined') {
  globalThis.FileReader = class NodeFileReader {
    constructor() {
      this.result = null;
      this.onloadend = null;
      this.onerror = null;
    }
    readAsArrayBuffer(blob) {
      blob
        .arrayBuffer()
        .then((ab) => {
          this.result = ab;
          if (typeof this.onloadend === 'function') this.onloadend({ target: this });
        })
        .catch((err) => {
          if (typeof this.onerror === 'function') this.onerror(err);
        });
    }
  };
}

const OUT_DIR = path.resolve(process.cwd(), 'public/assets/models');
const MAX_NON_INDEXED_VERTS = 3500; // Strict ceiling < 3600 BatchedMesh reservedPerProp

// Cohesive Moonlit Arcane Citadel Material Palette
const MATS = {
  basalt: () => new THREE.MeshStandardMaterial({ color: 0x333c52, roughness: 0.78, metalness: 0.14 }),
  slate: () => new THREE.MeshStandardMaterial({ color: 0x62708f, roughness: 0.68, metalness: 0.10 }),
  lightStone: () => new THREE.MeshStandardMaterial({ color: 0x9aa6c0, roughness: 0.64, metalness: 0.08 }),
  mossStone: () => new THREE.MeshStandardMaterial({ color: 0x4b5d6c, roughness: 0.85, metalness: 0.05 }),
  brass: () => new THREE.MeshStandardMaterial({ color: 0xe6b547, roughness: 0.28, metalness: 0.84 }),
  iron: () => new THREE.MeshStandardMaterial({ color: 0x262e3d, roughness: 0.42, metalness: 0.76 }),
  oak: () => new THREE.MeshStandardMaterial({ color: 0x7a4828, roughness: 0.78, metalness: 0.04 }),
  darkOak: () => new THREE.MeshStandardMaterial({ color: 0x54301a, roughness: 0.84, metalness: 0.03 }),
  pineDark: () => new THREE.MeshStandardMaterial({ color: 0x3d8b66, roughness: 0.82, metalness: 0.02 }),
  pineLight: () => new THREE.MeshStandardMaterial({ color: 0x52ad7d, roughness: 0.78, metalness: 0.02 }),
  cyanRune: () =>
    new THREE.MeshStandardMaterial({
      color: 0x38e4ff,
      emissive: 0x38e4ff,
      emissiveIntensity: 1.0,
      roughness: 0.2,
      metalness: 0.05,
    }),
  violetRune: () =>
    new THREE.MeshStandardMaterial({
      color: 0xb76eff,
      emissive: 0xb76eff,
      emissiveIntensity: 1.0,
      roughness: 0.2,
      metalness: 0.05,
    }),
  amberRune: () =>
    new THREE.MeshStandardMaterial({
      color: 0xffc247,
      emissive: 0xffb732,
      emissiveIntensity: 0.95,
      roughness: 0.25,
      metalness: 0.05,
    }),
};

function addPart(group, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.scale.set(sx, sy, sz);
  group.add(m);
  return m;
}

function hash3(x, y, z, seed = 17) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 19.3) * 43758.5453123;
  return n - Math.floor(n);
}

function sculptGeometryNoise(geo, amp, freq = 1.6, seed = 7, flatBottom = false) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    let vz = pos.getZ(i);
    const n = (hash3(vx * freq, vy * freq, vz * freq, seed) - 0.5) * 2;
    const len = Math.max(0.001, Math.hypot(vx, vy, vz));
    vx += (vx / len) * n * amp;
    vy += (vy / len) * n * amp * 0.85;
    vz += (vz / len) * n * amp;
    if (flatBottom && vy < -0.35) vy = -0.35 + (vy + 0.35) * 0.2;
    pos.setXYZ(i, vx, vy, vz);
  }
  geo.computeVertexNormals();
  return geo;
}

// 1. PILLAR — Carved Fluted Citadel Column with Brass Collars & Runic Frieze
function buildPillar() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const slate = MATS.slate();
  const light = MATS.lightStone();
  const brass = MATS.brass();
  const cyan = MATS.cyanRune();

  // Stepped octagonal base plinth
  addPart(g, new THREE.CylinderGeometry(1.85, 2.05, 0.42, 8), basalt, 0, 0.21, 0);
  addPart(g, new THREE.CylinderGeometry(1.52, 1.78, 0.36, 8), slate, 0, 0.60, 0);
  addPart(g, new THREE.CylinderGeometry(1.42, 1.46, 0.16, 8), brass, 0, 0.86, 0);

  // 4 corner plinth buttress spurs
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5) + Math.PI * 0.25;
    addPart(
      g,
      new THREE.BoxGeometry(0.42, 0.92, 0.72),
      basalt,
      Math.cos(a) * 1.38,
      0.46,
      Math.sin(a) * 1.38,
      0,
      -a,
      0
    );
  }

  // Main entasis column shaft + 8 vertical fluting ribs
  addPart(g, new THREE.CylinderGeometry(1.06, 1.24, 4.9, 10), light, 0, 3.38, 0);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    addPart(
      g,
      new THREE.BoxGeometry(0.24, 4.55, 0.22),
      slate,
      Math.cos(a) * 1.12,
      3.38,
      Math.sin(a) * 1.12,
      0,
      -a,
      0
    );
  }

  // Glowing cyan arcane rune collar + 4 vertical rune tablets
  addPart(g, new THREE.CylinderGeometry(1.26, 1.26, 0.34, 8), cyan, 0, 3.55, 0);
  addPart(g, new THREE.CylinderGeometry(1.30, 1.30, 0.10, 8), brass, 0, 3.76, 0);
  addPart(g, new THREE.CylinderGeometry(1.30, 1.30, 0.10, 8), brass, 0, 3.34, 0);
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5);
    addPart(g, new THREE.BoxGeometry(0.18, 0.95, 0.28), cyan, Math.cos(a) * 1.20, 2.15, Math.sin(a) * 1.20, 0, -a, 0);
  }

  // Ornate stepped capital + rune crown finial
  addPart(g, new THREE.CylinderGeometry(1.42, 1.10, 0.42, 8), brass, 0, 6.02, 0);
  addPart(g, new THREE.BoxGeometry(3.15, 0.48, 3.15), basalt, 0, 6.46, 0);
  addPart(g, new THREE.BoxGeometry(2.55, 0.28, 2.55), slate, 0, 6.84, 0);
  addPart(g, new THREE.OctahedronGeometry(0.42, 0), cyan, 0, 7.36, 0);
  return g;
}

// 2. WALL — Fortified Battlement Wall with Buttresses, Glowing Frieze & Crenellations
function buildWall() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const slate = MATS.slate();
  const light = MATS.lightStone();
  const brass = MATS.brass();
  const cyan = MATS.cyanRune();

  // Stepped foundation plinth
  addPart(g, new THREE.BoxGeometry(8.4, 0.65, 2.7), basalt, 0, 0.325, 0);
  addPart(g, new THREE.BoxGeometry(8.0, 0.35, 2.35), slate, 0, 0.82, 0);

  // Main carved masonry curtain wall
  addPart(g, new THREE.BoxGeometry(7.7, 2.65, 1.95), light, 0, 2.32, 0);

  // 3 front + 3 back sloped pilaster buttresses
  for (const bx of [-3.1, 0, 3.1]) {
    for (const sz of [-1, 1]) {
      addPart(g, new THREE.BoxGeometry(0.95, 2.7, 0.46), basalt, bx, 1.85, sz * 1.12);
      addPart(g, new THREE.BoxGeometry(1.04, 0.22, 0.52), brass, bx, 3.24, sz * 1.12);
    }
  }

  // Glowing cyan arcane ward frieze recessed along both faces + brass cornice
  addPart(g, new THREE.BoxGeometry(7.4, 0.24, 2.08), cyan, 0, 2.72, 0);
  addPart(g, new THREE.BoxGeometry(7.9, 0.16, 2.22), brass, 0, 3.68, 0);
  addPart(g, new THREE.BoxGeometry(8.15, 0.34, 2.38), basalt, 0, 3.92, 0);

  // 3 notched stone merlon battlements with beveled caps
  for (const mx of [-2.85, 0, 2.85]) {
    addPart(g, new THREE.BoxGeometry(1.68, 0.85, 1.95), slate, mx, 4.50, 0);
    addPart(g, new THREE.BoxGeometry(1.86, 0.22, 2.15), basalt, mx, 5.02, 0);
  }
  return g;
}

// 3. OBELISK — Faceted Leyline Monolith with Radial Buttresses & Floating Apex Crystal
function buildObelisk() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const slate = MATS.slate();
  const brass = MATS.brass();
  const cyan = MATS.cyanRune();
  const violet = MATS.violetRune();

  // Hexagonal stepped altar dais
  addPart(g, new THREE.CylinderGeometry(2.15, 2.45, 0.55, 6), basalt, 0, 0.275, 0);
  addPart(g, new THREE.CylinderGeometry(1.70, 1.95, 0.45, 6), slate, 0, 0.77, 0);
  addPart(g, new THREE.CylinderGeometry(1.52, 1.62, 0.24, 6), brass, 0, 1.12, 0);

  // 4 radial stone cradle buttress fins
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5) + Math.PI * 0.25;
    addPart(
      g,
      new THREE.BoxGeometry(0.38, 1.85, 0.85),
      basalt,
      Math.cos(a) * 1.18,
      1.65,
      Math.sin(a) * 1.18,
      0,
      -a,
      0
    );
  }

  // Lower tapered monolith shaft + middle brass ring + upper tapered spire
  addPart(g, new THREE.CylinderGeometry(0.86, 1.25, 3.0, 4), slate, 0, 2.75, 0, 0, Math.PI * 0.25, 0);
  addPart(g, new THREE.CylinderGeometry(0.95, 0.95, 0.22, 4), brass, 0, 4.30, 0, 0, Math.PI * 0.25, 0);
  addPart(g, new THREE.CylinderGeometry(0.82, 0.88, 0.26, 4), cyan, 0, 4.54, 0, 0, Math.PI * 0.25, 0);
  addPart(g, new THREE.CylinderGeometry(0.48, 0.82, 2.8, 4), basalt, 0, 6.06, 0, 0, Math.PI * 0.25, 0);
  addPart(g, new THREE.CylinderGeometry(0.62, 0.62, 0.16, 4), brass, 0, 7.52, 0, 0, Math.PI * 0.25, 0);

  // 4 recessed vertical glowing conduit strips on faces
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5);
    addPart(g, new THREE.BoxGeometry(0.14, 4.6, 0.14), violet, Math.cos(a) * 0.68, 4.9, Math.sin(a) * 0.68, 0, -a, 0);
  }

  // Floating leyline crystal apex hovering cleanly above spire
  addPart(g, new THREE.OctahedronGeometry(0.66, 0), cyan, 0, 8.65, 0, 0, 0, 0, 0.88, 1.55, 0.88);
  return g;
}

// 4. CHEST — Royal Vault Chest with Arched Vaulted Lid, Brass Straps & Glowing Lock Gem
function buildChest() {
  const g = new THREE.Group();
  const oak = MATS.oak();
  const darkOak = MATS.darkOak();
  const brass = MATS.brass();
  const iron = MATS.iron();
  const cyan = MATS.cyanRune();

  // Lower carved oak body + corner iron/brass guards + side ring brackets
  addPart(g, new THREE.BoxGeometry(2.85, 0.24, 2.05), iron, 0, 0.12, 0);
  addPart(g, new THREE.BoxGeometry(2.68, 1.25, 1.88), oak, 0, 0.86, 0);
  addPart(g, new THREE.BoxGeometry(2.82, 0.18, 2.02), brass, 0, 1.50, 0);

  // 4 corner vertical brass brackets
  for (const sx of [-1.28, 1.28]) {
    for (const sz of [-0.88, 0.88]) {
      addPart(g, new THREE.BoxGeometry(0.24, 1.38, 0.24), brass, sx, 0.86, sz);
    }
  }

  // Curved half-cylinder vaulted lid aligned along X-axis
  const lidGeo = new THREE.CylinderGeometry(0.94, 0.94, 2.68, 10, 1, false, 0, Math.PI);
  lidGeo.rotateZ(Math.PI * 0.5);
  addPart(g, lidGeo, darkOak, 0, 1.56, 0);

  // 3 arched brass binding ribs over the vaulted lid
  for (const rx of [-1.18, 0, 1.18]) {
    const bandGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.24, 10, 1, false, 0, Math.PI);
    bandGeo.rotateZ(Math.PI * 0.5);
    addPart(g, bandGeo, brass, rx, 1.56, 0);
  }

  // Front ornate brass lockplate & faceted cyan arcane clasp gem
  addPart(g, new THREE.BoxGeometry(0.72, 0.72, 0.20), brass, 0, 1.46, 0.98);
  addPart(g, new THREE.OctahedronGeometry(0.24, 0), cyan, 0, 1.46, 1.12, 0, 0, 0, 1.0, 1.15, 0.65);

  // Left & right side handle brackets
  for (const sx of [-1.42, 1.42]) {
    addPart(g, new THREE.BoxGeometry(0.14, 0.36, 0.56), brass, sx, 0.96, 0);
  }
  return g;
}

// 5. BARREL — Bulged Alchemist Oak Cask with 3 Iron/Brass Hoops & Rune Seal
function buildBarrel() {
  const g = new THREE.Group();
  const oak = MATS.oak();
  const darkOak = MATS.darkOak();
  const brass = MATS.brass();
  const iron = MATS.iron();
  const amber = MATS.amberRune();

  // Lathe bulged wooden barrel silhouette (zero inner voids, crisp silhouette)
  const pts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.84, 0.0),
    new THREE.Vector2(0.98, 0.55),
    new THREE.Vector2(1.05, 1.15),
    new THREE.Vector2(0.98, 1.75),
    new THREE.Vector2(0.84, 2.25),
    new THREE.Vector2(0.74, 2.25),
    new THREE.Vector2(0.74, 2.12),
    new THREE.Vector2(0.0, 2.12),
  ];
  const lathe = new THREE.LatheGeometry(pts, 14);
  addPart(g, lathe, oak, 0, 0, 0);

  // 8 subtle stave trim ribs around the circumference
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    addPart(g, new THREE.BoxGeometry(0.10, 1.95, 0.08), darkOak, Math.cos(a) * 1.0, 1.12, Math.sin(a) * 1.0, 0, -a, 0);
  }

  // 3 riveted metal barrel hoops
  addPart(g, new THREE.CylinderGeometry(0.93, 0.89, 0.16, 14), iron, 0, 0.34, 0);
  addPart(g, new THREE.CylinderGeometry(1.08, 1.08, 0.16, 14), brass, 0, 1.15, 0);
  addPart(g, new THREE.CylinderGeometry(0.89, 0.93, 0.16, 14), iron, 0, 1.92, 0);

  // Front glowing alchemical rune medallion + top cork bung
  addPart(g, new THREE.CylinderGeometry(0.28, 0.28, 0.14, 6), amber, 0, 1.15, 1.06, Math.PI * 0.5, 0, 0);
  addPart(g, new THREE.CylinderGeometry(0.12, 0.10, 0.16, 8), brass, 0.28, 2.16, 0.15);
  return g;
}

// 6. JUMP_PAD — Runic Levitation Plate with Anchor Claws, Brass Ring & Floating Core Crystal
function buildJumpPad() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const brass = MATS.brass();
  const cyan = MATS.cyanRune();

  // Octagonal stone base & brass containment collar
  addPart(g, new THREE.CylinderGeometry(2.45, 2.75, 0.34, 8), basalt, 0, 0.17, 0);
  addPart(g, new THREE.CylinderGeometry(2.22, 2.34, 0.20, 10), brass, 0, 0.42, 0);
  addPart(g, new THREE.CylinderGeometry(1.78, 1.78, 0.14, 12), cyan, 0, 0.54, 0);

  // 4 outward beveled anchor claws + glowing chevron fins
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5) + Math.PI * 0.25;
    addPart(g, new THREE.BoxGeometry(0.65, 0.44, 0.95), basalt, Math.cos(a) * 2.25, 0.32, Math.sin(a) * 2.25, 0, -a, 0);
    addPart(g, new THREE.BoxGeometry(0.22, 0.18, 0.65), cyan, Math.cos(a) * 1.45, 0.64, Math.sin(a) * 1.45, 0, -a, 0);
  }

  // Hovering central arcane levitation crystal
  addPart(g, new THREE.OctahedronGeometry(0.46, 0), cyan, 0, 1.18, 0, 0, 0, 0, 1.0, 1.35, 1.0);
  return g;
}

// 7. TREE — Moonlit Elder Grove Pine with Buttress Roots, Forked Trunk & Sculpted Canopy Tiers
function buildTree() {
  const g = new THREE.Group();
  const darkOak = MATS.darkOak();
  const oak = MATS.oak();
  const pineDark = MATS.pineDark();
  const pineLight = MATS.pineLight();
  const cyan = MATS.cyanRune();

  // Gnarled trunk + 4 buttress root spurs gripping the forest floor
  addPart(g, new THREE.CylinderGeometry(0.46, 0.92, 4.1, 8), darkOak, 0, 2.05, 0);
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5) + 0.35;
    addPart(
      g,
      new THREE.CylinderGeometry(0.20, 0.44, 1.55, 6),
      oak,
      Math.cos(a) * 0.85,
      0.55,
      Math.sin(a) * 0.85,
      Math.sin(a) * 0.58,
      0,
      -Math.cos(a) * 0.58
    );
  }

  // Two angled upper limbs for organic silhouette break-up
  addPart(g, new THREE.CylinderGeometry(0.18, 0.32, 1.85, 6), oak, -0.75, 3.65, 0.35, 0.25, 0, 0.55);
  addPart(g, new THREE.CylinderGeometry(0.16, 0.28, 1.65, 6), oak, 0.72, 4.10, -0.30, -0.22, 0, -0.50);

  // Sculpted organic canopy whorls using perturbed icosahedron/cone clusters
  const tiers = [
    { r: 2.35, h: 2.35, y: 3.9, ox: 0.0, oz: 0.0, mat: pineDark, seed: 11 },
    { r: 1.95, h: 2.15, y: 5.2, ox: -0.24, oz: 0.16, mat: pineLight, seed: 23 },
    { r: 1.48, h: 1.95, y: 6.45, ox: 0.20, oz: -0.14, mat: pineDark, seed: 37 },
    { r: 0.96, h: 1.65, y: 7.55, ox: 0.0, oz: 0.0, mat: pineLight, seed: 41 },
  ];
  for (const t of tiers) {
    const geo = new THREE.ConeGeometry(t.r, t.h, 9, 2);
    sculptGeometryNoise(geo, t.r * 0.13, 1.4, t.seed, false);
    addPart(g, geo, t.mat, t.ox, t.y, t.oz);
  }

  // Asymmetric lower bough tufts + subtle glowing arcane wisp blossoms
  const tuftCoords = [
    [-1.45, 3.65, 0.65, 1.05],
    [1.35, 3.95, -0.55, 0.95],
    [0.25, 4.45, 1.35, 0.88],
  ];
  tuftCoords.forEach(([tx, ty, tz, tr], idx) => {
    const tg = sculptGeometryNoise(new THREE.IcosahedronGeometry(tr, 1), tr * 0.18, 1.8, 60 + idx, false);
    addPart(g, tg, idx % 2 === 0 ? pineLight : pineDark, tx, ty, tz, 0, 0, 0, 1.15, 0.72, 1.1);
  });
  addPart(g, new THREE.OctahedronGeometry(0.18, 0), cyan, -1.25, 3.35, 0.95);
  addPart(g, new THREE.OctahedronGeometry(0.16, 0), cyan, 1.18, 4.15, -0.68);
  return g;
}

// 8. BOULDER — Sculpted Multi-Crag Granite Outcrop with Protruding Mana Crystal Vein
function buildBoulder() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const slate = MATS.slate();
  const moss = MATS.mossStone();
  const cyan = MATS.cyanRune();
  const violet = MATS.violetRune();

  // Main faceted crag core (detail=1 icosahedron vertex-sculpted & flattened on bottom)
  const mainGeo = sculptGeometryNoise(new THREE.IcosahedronGeometry(1.95, 1), 0.34, 1.25, 19, true);
  addPart(g, mainGeo, slate, -0.1, 1.25, 0, 0.12, 0.4, -0.08, 1.24, 0.88, 1.04);

  // Two interlocking flanking rock shards for craggy silhouette
  const shardA = sculptGeometryNoise(new THREE.DodecahedronGeometry(1.18, 0), 0.18, 1.5, 31, true);
  addPart(g, shardA, basalt, 1.35, 0.82, 0.55, 0.25, 0.9, 0.32, 1.05, 0.82, 0.95);

  const shardB = sculptGeometryNoise(new THREE.DodecahedronGeometry(0.95, 0), 0.15, 1.7, 47, true);
  addPart(g, shardB, moss, -1.22, 0.68, -0.62, -0.2, 0.3, -0.28, 1.1, 0.72, 1.0);

  // Embedded glowing mana crystal cluster sprouting from rock fissure
  addPart(g, new THREE.CylinderGeometry(0.06, 0.28, 1.35, 5), cyan, 0.42, 2.05, 0.25, 0.22, 0.3, -0.35);
  addPart(g, new THREE.CylinderGeometry(0.04, 0.20, 0.95, 5), violet, 0.78, 1.78, 0.52, 0.42, -0.4, -0.52);
  return g;
}

// 9. DEAD_TREE — Charred Twisted Obsidian Oak with Gnarled Limbs & Ember Knot Crystals
function buildDeadTree() {
  const g = new THREE.Group();
  const basalt = MATS.basalt();
  const iron = MATS.iron();
  const darkOak = MATS.darkOak();
  const amber = MATS.amberRune();

  // Twisted charred trunk + 4 gnarly root claws gripping ash
  addPart(g, new THREE.CylinderGeometry(0.42, 0.96, 4.4, 7), darkOak, 0, 2.2, 0, 0.06, 0, -0.05);
  for (let i = 0; i < 4; i++) {
    const a = i * (Math.PI * 0.5) + 0.45;
    addPart(
      g,
      new THREE.CylinderGeometry(0.16, 0.40, 1.65, 5),
      basalt,
      Math.cos(a) * 0.88,
      0.52,
      Math.sin(a) * 0.88,
      Math.sin(a) * 0.62,
      0,
      -Math.cos(a) * 0.62
    );
  }

  // Asymmetric dead crooked branches reaching skyward
  addPart(g, new THREE.CylinderGeometry(0.14, 0.34, 2.9, 6), darkOak, -0.82, 4.4, 0.28, 0.18, 0, 0.62);
  addPart(g, new THREE.CylinderGeometry(0.08, 0.18, 1.7, 5), iron, -1.78, 5.45, 0.48, 0.25, 0, 0.35);
  addPart(g, new THREE.CylinderGeometry(0.12, 0.30, 2.6, 6), darkOak, 0.78, 4.8, -0.32, -0.22, 0, -0.56);
  addPart(g, new THREE.CylinderGeometry(0.06, 0.16, 1.5, 5), iron, 1.58, 5.85, -0.58, -0.18, 0, -0.28);
  addPart(g, new THREE.CylinderGeometry(0.10, 0.24, 2.1, 5), darkOak, 0.12, 5.25, 0.65, 0.52, 0, 0.12);

  // Subtle glowing forge ember knots wedged in charred bark clefts
  addPart(g, new THREE.OctahedronGeometry(0.24, 0), amber, -0.34, 3.25, 0.36);
  addPart(g, new THREE.OctahedronGeometry(0.18, 0), amber, 0.42, 4.15, -0.28);
  return g;
}

// 10. BUSH — Flowering Moonlit Whispering Grove Shrub with Luminous Blossoms
function buildBush() {
  const g = new THREE.Group();
  const darkOak = MATS.darkOak();
  const pineDark = MATS.pineDark();
  const pineLight = MATS.pineLight();
  const cyan = MATS.cyanRune();
  const violet = MATS.violetRune();

  // Short woody root stem anchored at y = 0
  addPart(g, new THREE.CylinderGeometry(0.24, 0.36, 0.55, 6), darkOak, 0, 0.275, 0);

  // 5 overlapping sculpted organic foliage clusters sitting flush near ground
  const lobes = [
    [0.0, 0.95, 0.0, 1.15, pineDark, 11],
    [-0.78, 0.72, 0.35, 0.84, pineLight, 23],
    [0.76, 0.74, 0.28, 0.82, pineLight, 31],
    [-0.28, 0.78, -0.74, 0.80, pineDark, 43],
    [0.36, 0.82, 0.76, 0.78, pineDark, 59],
  ];
  for (const [lx, ly, lz, lr, lmat, seed] of lobes) {
    const geo = sculptGeometryNoise(new THREE.IcosahedronGeometry(lr, 1), lr * 0.16, 1.7, seed, true);
    addPart(g, geo, lmat, lx, ly, lz, 0, 0, 0, 1.08, 0.84, 1.08);
  }

  // Glowing arcane moon-blossoms tucked across outer foliage
  const blooms = [
    [-0.95, 1.02, 0.58, cyan],
    [0.92, 1.05, 0.42, violet],
    [0.12, 1.58, 0.15, cyan],
    [-0.42, 1.12, -0.82, violet],
    [0.52, 1.08, 0.88, cyan],
  ];
  for (const [fx, fy, fz, fmat] of blooms) {
    addPart(g, new THREE.OctahedronGeometry(0.16, 0), fmat, fx, fy, fz);
  }
  return g;
}

const BUILDERS = {
  pillar: buildPillar,
  wall: buildWall,
  obelisk: buildObelisk,
  chest: buildChest,
  barrel: buildBarrel,
  tree: buildTree,
  dead_tree: buildDeadTree,
  bush: buildBush,
  boulder: buildBoulder,
};

function countNonIndexedVerts(root) {
  let verts = 0;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const g = obj.geometry;
    if (g.index) {
      verts += g.index.count;
    } else if (g.attributes.position) {
      verts += g.attributes.position.count;
    }
  });
  return verts;
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const exporter = new GLTFExporter();

  for (const [key, builder] of Object.entries(BUILDERS)) {
    const group = builder();
    group.name = `Sculta_${key}`;
    group.updateMatrixWorld(true);
    const nonIdxVerts = countNonIndexedVerts(group);
    if (nonIdxVerts > MAX_NON_INDEXED_VERTS) {
      throw new Error(`${key} exceeds vertex budget (${nonIdxVerts} > ${MAX_NON_INDEXED_VERTS})`);
    }
    const scene = new THREE.Scene();
    scene.add(group);
    const ab = await exporter.parseAsync(scene, { binary: true });
    const buf = Buffer.from(ab);
    const outPath = path.join(OUT_DIR, `${key}.glb`);
    fs.writeFileSync(outPath, buf);
    console.log(
      `[upgrade-sculta-glbs] ${key}.glb -> ${(buf.length / 1024).toFixed(1)} KB · ${nonIdxVerts} non-idx verts`
    );

    // Cleanup GPU memory representations
    group.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else if (obj.material) obj.material.dispose();
      }
    });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
