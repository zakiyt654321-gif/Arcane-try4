import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  diffManifestAgainstCache,
  formatPackProgressLabel,
  isSafeRelativeAssetUrl,
  IndexedDbResourcePackManager,
  type ResourceManifest,
  type ResourceManifestEntry,
  type CachedAssetMeta,
} from './resourcePack';

const ROOT = process.cwd();

test('public/resource-manifest.json exists with relative ./ URLs, real sizes, and excludes unused/2.5D files', () => {
  const manifestPath = path.join(ROOT, 'public', 'resource-manifest.json');
  assert.equal(fs.existsSync(manifestPath), true, 'public/resource-manifest.json must be generated');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ResourceManifest;
  assert.match(manifest.version, /^ar-pack-[a-f0-9]{12}$/);
  assert.ok(manifest.entries.length >= 20, 'Manifest must include WebP assets, tiles, audio, and GLB models');
  assert.equal(manifest.entryCount, manifest.entries.length);

  let summedBytes = 0;
  for (const entry of manifest.entries) {
    assert.equal(isSafeRelativeAssetUrl(entry.url), true, `URL must be safe relative ./ path: ${entry.url}`);
    assert.ok(entry.bytes > 0, `Entry bytes must be > 0 for ${entry.url}`);
    assert.match(entry.hash, /^[a-f0-9]{16}$/);
    summedBytes += entry.bytes;

    // Verify no unused/deleted 2.5D sheets or scratch aistudio files slip in
    assert.equal(entry.url.includes('props_structures.png'), false);
    assert.equal(entry.url.includes('props_nature_loot.png'), false);
    assert.equal(entry.url.includes('/aistudio/'), false);
  }
  assert.equal(manifest.totalBytes, summedBytes);

  // Portraits are marked uiPersistent so returning to Lobby never hits revoked ObjectURLs
  const berserkerPortrait = manifest.entries.find((e) => e.url === './assets/Image/Beserker_Portrait.webp');
  const groundWebp = manifest.entries.find((e) => e.url === './assets/Image/ground.webp');
  const treeGlb = manifest.entries.find((e) => e.url === './assets/models/tree.glb');
  assert.ok(berserkerPortrait && berserkerPortrait.uiPersistent === true);
  assert.ok(groundWebp && !groundWebp.uiPersistent);
  assert.ok(treeGlb && treeGlb.category === 'model' && !treeGlb.uiPersistent);
});

test('diffManifestAgainstCache computes delta downloads and stale cleanup ids accurately', () => {
  const entries: ResourceManifestEntry[] = [
    { id: 'assets/Image/ground.webp', url: './assets/Image/ground.webp', category: 'image', bytes: 1000, hash: 'h1' },
    { id: 'assets/models/tree.glb', url: './assets/models/tree.glb', category: 'model', bytes: 2000, hash: 'h2_new' },
    { id: 'assets/arcane/audio/lobby-theme.mp3', url: './assets/arcane/audio/lobby-theme.mp3', category: 'audio', bytes: 3000, hash: 'h3' },
  ];

  const cached = new Map<string, Pick<CachedAssetMeta, 'id' | 'hash' | 'bytes'>>([
    ['assets/Image/ground.webp', { id: 'assets/Image/ground.webp', hash: 'h1', bytes: 1000 }],
    ['assets/models/tree.glb', { id: 'assets/models/tree.glb', hash: 'h2_old', bytes: 1900 }],
    ['assets/Image/props_structures.png', { id: 'assets/Image/props_structures.png', hash: 'old', bytes: 500 }],
  ]);

  const diff = diffManifestAgainstCache(entries, cached);
  assert.equal(diff.cachedValid.length, 1);
  assert.equal(diff.cachedValid[0].id, 'assets/Image/ground.webp');
  assert.deepEqual(
    diff.toDownload.map((e) => e.id),
    ['assets/models/tree.glb', 'assets/arcane/audio/lobby-theme.mp3']
  );
  assert.deepEqual(diff.staleIds, ['assets/Image/props_structures.png']);
  assert.equal(diff.totalBytes, 6000);
  assert.equal(diff.alreadyCachedBytes, 1000);
  assert.equal(diff.remainingBytes, 5000);
});

test('formatPackProgressLabel renders tabular MB and percentages and manager degrades safely without indexedDB', async () => {
  assert.equal(
    formatPackProgressLabel(1.5 * 1024 * 1024, 3.0 * 1024 * 1024, 'downloading'),
    'DOWNLOADING RESOURCE PACK 1.50 / 3.00 MB · 50%'
  );
  assert.equal(
    formatPackProgressLabel(3.0 * 1024 * 1024, 3.0 * 1024 * 1024, 'ready'),
    'RESOURCE PACK READY (3.00 MB · 100%)'
  );

  // Safe non-blocking fallback when IndexedDB is unavailable in headless/node environment
  const mgr = new IndexedDbResourcePackManager();
  const stats = await mgr.initAndSync();
  assert.equal(stats.supported, false);
  assert.equal(stats.status, 'unavailable');
});
