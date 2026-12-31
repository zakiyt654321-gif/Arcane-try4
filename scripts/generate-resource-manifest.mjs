#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, 'public', 'resource-manifest.json');

const DELETED_25D_NAMES = new Set(['props_structures.png', 'props_nature_loot.png']);
const RUNTIME_TILE_PNGS = new Set([
  'tile_citadel.png',
  'tile_grove.png',
  'tile_obsidian.png',
  'tile_tidal.png',
]);

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function addFileEntry(entries, seenUrls, absPath, relUrl, category, uiPersistent = false) {
  if (!fs.existsSync(absPath)) return;
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) return;
  if (seenUrls.has(relUrl)) return;
  seenUrls.add(relUrl);

  const buf = fs.readFileSync(absPath);
  entries.push({
    id: relUrl.replace(/^\.\//, ''),
    url: relUrl,
    category,
    bytes: stat.size,
    hash: hashBuffer(buf),
    ...(uiPersistent ? { uiPersistent: true } : {}),
  });
}

export function collectResourceManifest(rootDir = ROOT) {
  const entries = [];
  const seenUrls = new Set();

  // 1. Active public/assets/Image/*.webp (moonlit ground + WebP champion portraits & spritesheets)
  const publicImgDir = path.join(rootDir, 'public', 'assets', 'Image');
  if (fs.existsSync(publicImgDir)) {
    const files = fs.readdirSync(publicImgDir).sort();
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.webp')) continue;
      if (DELETED_25D_NAMES.has(file)) continue;
      const isPortrait = /_Portrait\.webp$/i.test(file);
      addFileEntry(
        entries,
        seenUrls,
        path.join(publicImgDir, file),
        `./assets/Image/${file}`,
        'image',
        isPortrait
      );
    }
  }

  // 2. Runtime arena tile PNGs in assets/Image/ (copied verbatim to dist/assets/Image/)
  const rawImgDir = path.join(rootDir, 'assets', 'Image');
  if (fs.existsSync(rawImgDir)) {
    const files = fs.readdirSync(rawImgDir).sort();
    for (const file of files) {
      if (!RUNTIME_TILE_PNGS.has(file)) continue;
      addFileEntry(entries, seenUrls, path.join(rawImgDir, file), `./assets/Image/${file}`, 'image', false);
    }
  }

  // 3. Optional future public/assets/textures/* (.webp / .png)
  const texturesDir = path.join(rootDir, 'public', 'assets', 'textures');
  if (fs.existsSync(texturesDir)) {
    const files = fs.readdirSync(texturesDir).sort();
    for (const file of files) {
      if (!/\.(webp|png)$/i.test(file)) continue;
      addFileEntry(entries, seenUrls, path.join(texturesDir, file), `./assets/textures/${file}`, 'image', false);
    }
  }

  // 4. Runtime arcane ground & UI icon (excluding unused portraits & scratch files)
  addFileEntry(
    entries,
    seenUrls,
    path.join(rootDir, 'public', 'assets', 'arcane', 'ground-runic.webp'),
    './assets/arcane/ground-runic.webp',
    'image',
    false
  );
  addFileEntry(
    entries,
    seenUrls,
    path.join(rootDir, 'public', 'assets', 'arcane', 'icon-192.png'),
    './assets/arcane/icon-192.png',
    'image',
    true
  );

  // 5. Runtime audio tracks in public/assets/arcane/audio/*.mp3
  const audioDir = path.join(rootDir, 'public', 'assets', 'arcane', 'audio');
  if (fs.existsSync(audioDir)) {
    const files = fs.readdirSync(audioDir).sort();
    for (const file of files) {
      if (!/\.(mp3|ogg|wav)$/i.test(file)) continue;
      addFileEntry(entries, seenUrls, path.join(audioDir, file), `./assets/arcane/audio/${file}`, 'audio', false);
    }
  }

  // 6. Runtime 3D Sculta GLB models in public/assets/models/*.glb and characters/*.glb
  const modelsDir = path.join(rootDir, 'public', 'assets', 'models');
  if (fs.existsSync(modelsDir)) {
    const files = fs.readdirSync(modelsDir).sort();
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.glb')) continue;
      addFileEntry(entries, seenUrls, path.join(modelsDir, file), `./assets/models/${file}`, 'model', false);
    }
    const charsDir = path.join(modelsDir, 'characters');
    if (fs.existsSync(charsDir)) {
      const charFiles = fs.readdirSync(charsDir).sort();
      for (const file of charFiles) {
        if (!file.toLowerCase().endsWith('.glb')) continue;
        addFileEntry(
          entries,
          seenUrls,
          path.join(charsDir, file),
          `./assets/models/characters/${file}`,
          'model',
          false
        );
      }
    }
  }

  let totalBytes = 0;
  const masterHash = crypto.createHash('sha256');
  for (const e of entries) {
    totalBytes += e.bytes;
    masterHash.update(`${e.id}:${e.hash}:${e.bytes};`);
  }

  return {
    version: `ar-pack-${masterHash.digest('hex').slice(0, 12)}`,
    totalBytes,
    entryCount: entries.length,
    entries,
  };
}

export function writeResourceManifest(rootDir = ROOT, outFile = OUT_FILE) {
  const manifest = collectResourceManifest(rootDir);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const manifest = writeResourceManifest();
  const mb = (manifest.totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[resource-manifest] ${manifest.version} · ${manifest.entryCount} assets (${mb} MB) -> public/resource-manifest.json`
  );
}
