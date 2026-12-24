import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

const CHAMPION_PAIRS = [
  'Beserker_Portrait',
  'Beserker_Sprite',
  'Tidecaller_Portrait',
  'Tidecaller_Sprite',
  'Shadow_Portrait',
  'Shadow_Sprite',
];

const ALL_10_PNGS = [
  'Beserker_Portrait.png',
  'Beserker_Sprite.png',
  'Tidecaller_Portrait.png',
  'Tidecaller_Sprite.png',
  'Shadow_Portrait.png',
  'Shadow_Sprite.png',
  'tile_citadel.png',
  'tile_grove.png',
  'tile_obsidian.png',
  'tile_tidal.png',
];

function isValidWebp(filePath: string): boolean {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 12) return false;
  return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
}

test('All 10 required PNG assets remain untouched in assets/Image/ and 2.5D prop sheets are removed', () => {
  for (const name of ALL_10_PNGS) {
    const full = path.join(ROOT, 'assets', 'Image', name);
    assert.ok(fs.existsSync(full), `Missing original asset: ${name}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'Image', 'props_structures.png')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'Image', 'props_nature_loot.png')), false);
});

test('Champion lossless WebP companions are valid RIFF/WEBP and strictly smaller than original PNGs', () => {
  for (const base of CHAMPION_PAIRS) {
    const pngPath = path.join(ROOT, 'assets', 'Image', `${base}.png`);
    const webpPath = path.join(ROOT, 'public', 'assets', 'Image', `${base}.webp`);
    assert.ok(fs.existsSync(webpPath), `Missing WebP companion: ${base}.webp`);
    assert.ok(isValidWebp(webpPath), `Invalid WebP header: ${base}.webp`);
    const pngSize = fs.statSync(pngPath).size;
    const webpSize = fs.statSync(webpPath).size;
    assert.ok(
      webpSize < pngSize,
      `${base}.webp (${webpSize}B) should be smaller than ${base}.png (${pngSize}B)`,
    );
  }
});

test('index.html configures WebP-first loading with multi-stage local PNG and remote PNG fallback', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const base of CHAMPION_PAIRS) {
    assert.ok(
      html.includes(`CHARACTER_ASSET_LOCAL_BASE + '${base}.webp'`),
      `Missing WebP-first binding for ${base}.webp`,
    );
  }
  assert.ok(html.includes('fallbackPaths: [CHARACTER_ASSET_CONFIG.BERSERKER.portraitUrl'));
  assert.ok(html.includes('const tryNextCandidate = () =>'));
  assert.ok(html.includes('cfg.portraitWebpUrl || cfg.portraitUrl'));
});
