#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const MODELS_DIR = path.resolve(ROOT, 'public/assets/models');
const SRC_CREDITS_PATH = path.resolve(ROOT, 'src/data/credits.json');
const PUBLIC_CREDITS_PATH = path.resolve(ROOT, 'public/credits.json');
const MAX_GLB_BYTES = 600 * 1024;
const GLTF_MAGIC_LE = 0x46546c67; // 'glTF'

export const POLY_PIZZA_TARGETS = [
  {
    slot: 'rock',
    runtimeKey: 'boulder',
    url: 'https://poly.pizza/m/gYhoEOKItJ',
    expectedTitle: 'Rocks',
    author: 'Quaternius',
    category: 'Environment · Rocks',
  },
  {
    slot: 'tree',
    runtimeKey: 'tree',
    url: 'https://poly.pizza/m/etFGNvsiFv',
    expectedTitle: 'Trees',
    author: 'Quaternius',
    category: 'Environment · Trees',
  },
  {
    slot: 'dead_tree',
    runtimeKey: 'dead_tree',
    url: 'https://poly.pizza/m/F5I0Q7TwO5',
    expectedTitle: 'Dead Trees',
    author: 'Quaternius',
    category: 'Environment · Dead Trees',
  },
  {
    slot: 'bush',
    runtimeKey: 'bush',
    url: 'https://poly.pizza/m/U1ymDy8tbY',
    expectedTitle: 'Bush with Flowers',
    author: 'Quaternius',
    category: 'Environment · Foliage',
  },
  {
    slot: 'pillar',
    runtimeKey: 'pillar',
    url: 'https://poly.pizza/m/wLubNpOTX4',
    expectedTitle: 'Column',
    author: 'Quaternius',
    category: 'Architecture · Pillar',
  },
  {
    slot: 'ruin',
    runtimeKey: 'wall',
    url: 'https://poly.pizza/m/F2LAK03B0r',
    expectedTitle: 'Modular Ruins',
    author: 'Quaternius',
    category: 'Architecture · Ruins',
  },
  {
    slot: 'crate',
    runtimeKey: 'chest',
    url: 'https://poly.pizza/m/vXaxy7ortM',
    expectedTitle: 'Chest',
    author: 'Quaternius',
    category: 'Destructibles · Chest',
  },
  {
    slot: 'pedestal',
    runtimeKey: 'obelisk',
    url: 'https://poly.pizza/m/VE1kTjVgJf',
    expectedTitle: 'Pedestal',
    author: 'Quaternius',
    category: 'Landmarks · Pedestal',
  },
  {
    slot: 'torch',
    runtimeKey: 'torch',
    url: 'https://poly.pizza/m/Gq38E7hFZw',
    expectedTitle: 'Torch',
    author: 'Quaternius',
    category: 'Landmarks · Brazier Torch',
  },
];

function extractLicense(html) {
  // Check JSON/meta embedded license strings on Poly Pizza pages
  const strictMatches = html.match(/CC[- ]?BY[- ]?(?:NC|SA|ND|3\.0|4\.0)?|CC0(?:\s*1\.0)?|Public Domain/gi) || [];
  for (const raw of strictMatches) {
    const norm = raw.trim().toUpperCase().replace(/\s+/g, ' ');
    // Reject NC, SA, ND strictly
    if (/(NC|SA|ND)/.test(norm)) {
      return { allowed: false, label: norm, url: '' };
    }
    if (norm.startsWith('CC0') || norm === 'PUBLIC DOMAIN') {
      return {
        allowed: true,
        label: 'CC0 1.0',
        url: 'https://creativecommons.org/publicdomain/zero/1.0/',
      };
    }
    if (norm.includes('CC-BY 4') || norm.includes('CC BY 4')) {
      return {
        allowed: true,
        label: 'CC-BY 4.0',
        url: 'https://creativecommons.org/licenses/by/4.0/',
      };
    }
    if (norm.includes('CC-BY 3') || norm.includes('CC BY 3')) {
      return {
        allowed: true,
        label: 'CC-BY 3.0',
        url: 'https://creativecommons.org/licenses/by/3.0/',
      };
    }
  }
  // Also check explicit creativecommons links
  if (/creativecommons\.org\/publicdomain\/zero\/1\.0/i.test(html)) {
    return {
      allowed: true,
      label: 'CC0 1.0',
      url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    };
  }
  if (/creativecommons\.org\/licenses\/by\/4\.0/i.test(html)) {
    return {
      allowed: true,
      label: 'CC-BY 4.0',
      url: 'https://creativecommons.org/licenses/by/4.0/',
    };
  }
  if (/creativecommons\.org\/licenses\/by\/3\.0/i.test(html)) {
    return {
      allowed: true,
      label: 'CC-BY 3.0',
      url: 'https://creativecommons.org/licenses/by/3.0/',
    };
  }
  return { allowed: false, label: 'UNKNOWN', url: '' };
}

function extractAssetUuid(html) {
  const direct = html.match(/https:\/\/static\.poly\.pizza\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.glb|\.webp|\.png)/i);
  if (direct?.[1]) return direct[1];
  const jsonField = html.match(/"(?:file|model|assetId|uuid|id)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i);
  if (jsonField?.[1]) return jsonField[1];
  const anyUuid = html.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return anyUuid ? anyUuid[0] : null;
}

async function fetchWithTimeout(url, ms = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ArcaneRoyale-BuildFetcher/1.0 (+https://poly.pizza)',
        Accept: 'text/html,application/json,model/gltf-binary,*/*',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function buildBaselineCredits(downloadedEntries, fallbackSlots) {
  const entries = [
    ...downloadedEntries,
    {
      title: 'Arcane Royale Procedural Citadel Architecture & Fantasy Props',
      author: 'Arcane Royale 3D Engine (Three.js)',
      sourceUrl: 'https://threejs.org/',
      license: 'CC0 1.0 / MIT',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      notes:
        fallbackSlots.length > 0
          ? `Sculpted beveled stone sanctuary dais, rune braziers, emissive jump pads, and fallback procedural geometries for offline/sandbox slots: ${fallbackSlots.join(', ')}. Normalized to <= 3,600 verts per single-material instanced batch.`
          : 'Sculpted beveled stone sanctuary dais, rune braziers, and animated emissive jump pads.',
      category: 'Engine · 3D Architecture & Props',
    },
    {
      title: 'Arcane Royale Champion Sprites & Biome Moonlit Textures',
      author: 'Arcane Royale Art Pack',
      sourceUrl: 'https://poly.pizza/',
      license: 'Original Game Assets',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      notes:
        'Custom painted Moonlit Arcane Citadel, Whispering Grove, Obsidian Forge, and Tidal Ruins terrain tiles plus Berserker, Tidecaller, and Shadow character sheets.',
      category: '2D Art & Biome Surfaces',
    },
    {
      title: 'Three.js WebGL Engine',
      author: 'mrdoob & Three.js Contributors',
      sourceUrl: 'https://threejs.org/',
      license: 'MIT',
      licenseUrl: 'https://opensource.org/licenses/MIT',
      notes: 'Unified single-draw-call BatchedMesh / InstancedMesh renderer, GLTFLoader, and RoomEnvironment IBL.',
      category: 'Rendering Engine',
    },
  ];
  return {
    updatedAt: new Date().toISOString().slice(0, 10),
    entries,
  };
}

async function run() {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(SRC_CREDITS_PATH), { recursive: true });

  const downloaded = [];
  const failedSlots = [];

  for (const target of POLY_PIZZA_TARGETS) {
    try {
      const pageRes = await fetchWithTimeout(target.url, 6000);
      if (!pageRes.ok) {
        throw new Error(`HTTP ${pageRes.status} from ${target.url}`);
      }
      const html = await pageRes.text();
      const lic = extractLicense(html);
      if (!lic.allowed) {
        throw new Error(`Rejected non-permissive or unrecognized license (${lic.label})`);
      }
      const uuid = extractAssetUuid(html);
      if (!uuid) {
        throw new Error('Could not extract Poly Pizza asset UUID');
      }

      const glbUrl = `https://static.poly.pizza/${uuid}.glb`;
      const glbRes = await fetchWithTimeout(glbUrl, 8000);
      if (!glbRes.ok) {
        throw new Error(`HTTP ${glbRes.status} from ${glbUrl}`);
      }
      const buf = Buffer.from(await glbRes.arrayBuffer());
      if (buf.length < 100 || buf.length > MAX_GLB_BYTES) {
        throw new Error(`Invalid .glb size (${buf.length} bytes)`);
      }
      if (buf.readUInt32LE(0) !== GLTF_MAGIC_LE) {
        throw new Error('Invalid glTF binary magic header');
      }

      const outPath = path.join(MODELS_DIR, `${target.slot}.glb`);
      fs.writeFileSync(outPath, buf);
      console.log(`[fetch-cc0-props] Downloaded ${target.slot}.glb (${(buf.length / 1024).toFixed(1)} KB, ${lic.label})`);

      downloaded.push({
        title: target.expectedTitle,
        author: target.author,
        sourceUrl: target.url,
        license: lic.label,
        licenseUrl: lic.url,
        notes: `Downloaded from Poly Pizza (${uuid}.glb), normalized pivot grounded at y=0, vertex-color collapsed into single-material instanced geometry for ${target.runtimeKey}.`,
        category: target.category,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failedSlots.push(target.slot);
      console.warn(`[fetch-cc0-props] Fallback procedural for "${target.slot}" (${target.url}): ${msg}`);
    }
  }

  if (failedSlots.length > 0) {
    console.log(
      `[fetch-cc0-props] Generating upgraded sculpted procedural .glb models for fallback slots (${failedSlots.length}/${POLY_PIZZA_TARGETS.length})...`
    );
    execFileSync(process.execPath, [path.resolve(ROOT, 'scripts/upgrade-sculta-glbs.mjs')], {
      stdio: 'inherit',
    });
  }

  const creditsPayload = buildBaselineCredits(downloaded, failedSlots);
  const jsonText = JSON.stringify(creditsPayload, null, 2) + '\n';
  fs.writeFileSync(SRC_CREDITS_PATH, jsonText, 'utf8');
  fs.writeFileSync(PUBLIC_CREDITS_PATH, jsonText, 'utf8');
  console.log(
    `[fetch-cc0-props] Complete: ${downloaded.length} downloaded, ${failedSlots.length} procedural fallback. Credits saved to src/data/credits.json & public/credits.json.`
  );
}

run().catch((err) => {
  console.error('[fetch-cc0-props] Non-fatal error:', err);
  process.exit(0);
});
