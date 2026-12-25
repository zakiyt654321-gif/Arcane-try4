import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BUILD_SYNC_INFO,
  LIVE_ASSET_PROBES,
  evaluatePagesSyncResult,
  normalizePagesBaseUrl,
} from './deploySync';

const ROOT = process.cwd();

test('deploy.yml primary workflow exists with Node 22, --legacy-peer-deps, dist audit, .nojekyll, and Pages v4/v5 actions', () => {
  const deployPath = path.join(ROOT, '.github', 'workflows', 'deploy.yml');
  assert.equal(fs.existsSync(deployPath), true, '.github/workflows/deploy.yml must exist');
  const yml = fs.readFileSync(deployPath, 'utf8');

  assert.match(yml, /branches:\s*\["main"\]/, 'deploy.yml must trigger on main pushes');
  assert.match(yml, /workflow_dispatch:/, 'deploy.yml must support manual workflow_dispatch');
  assert.match(yml, /node-version:\s*"?22"?/, 'deploy.yml must use Node 22');
  assert.ok(yml.includes('npm install --legacy-peer-deps'), 'deploy.yml must use --legacy-peer-deps');
  assert.ok(yml.includes('npm run build'), 'deploy.yml must run npm run build');
  assert.ok(yml.includes('./dist'), 'deploy.yml must upload ./dist');
  assert.ok(yml.includes('.nojekyll'), 'deploy.yml must create dist/.nojekyll');
  assert.ok(yml.includes('sync-version.json'), 'deploy.yml must audit dist/sync-version.json');
  assert.ok(yml.includes('google13f3d000d1f9c862.html'), 'deploy.yml must audit verification html');
  assert.ok(yml.includes('actions/configure-pages@v5'), 'deploy.yml must use configure-pages@v5');
  assert.ok(yml.includes('actions/upload-pages-artifact@v4'), 'deploy.yml must use upload-pages-artifact@v4');
  assert.ok(yml.includes('actions/deploy-pages@v4'), 'deploy.yml must use deploy-pages@v4');
});

test('deploy-pages.yml coexists alongside deploy.yml as manual workflow_dispatch fallback without push race', () => {
  const secondaryPath = path.join(ROOT, '.github', 'workflows', 'deploy-pages.yml');
  assert.equal(fs.existsSync(secondaryPath), true, '.github/workflows/deploy-pages.yml must remain present');
  const yml = fs.readFileSync(secondaryPath, 'utf8');

  assert.match(yml, /workflow_dispatch:/, 'deploy-pages.yml must support workflow_dispatch');
  assert.doesNotMatch(yml, /^\s*push:/m, 'deploy-pages.yml must not auto-trigger on push to avoid racing deploy.yml');
  assert.ok(yml.includes('npm install --legacy-peer-deps'), 'deploy-pages.yml must use --legacy-peer-deps');
  assert.ok(yml.includes('actions/upload-pages-artifact@v4'), 'deploy-pages.yml must use upload-pages-artifact@v4');
  assert.ok(yml.includes('actions/deploy-pages@v4'), 'deploy-pages.yml must use deploy-pages@v4');
});

test('public/sync-version.json matches BUILD_SYNC_INFO, index.html stamp, and all 16 runtime image assets (10 PNG + 6 WebP)', () => {
  const manifestPath = path.join(ROOT, 'public', 'sync-version.json');
  assert.equal(fs.existsSync(manifestPath), true, 'public/sync-version.json must exist');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.buildId, BUILD_SYNC_INFO.buildId);
  assert.equal(manifest.targetPagesUrl, BUILD_SYNC_INFO.targetPagesUrl);
  assert.equal(manifest.verificationFile, 'google13f3d000d1f9c862.html');
  assert.equal(manifest.requiredAssets.length, 16);
  assert.ok(manifest.requiredAssets.length >= 12, 'Must satisfy deploy.yml requiredAssets.length >= 12 audit');

  for (const img of manifest.requiredAssets) {
    const rawPath = path.join(ROOT, 'assets', 'Image', img);
    const pubPath = path.join(ROOT, 'public', 'assets', 'Image', img);
    assert.equal(fs.existsSync(rawPath) || fs.existsSync(pubPath), true, `Missing required source image: ${img}`);
    const distDir = path.join(ROOT, 'dist', 'assets', 'Image');
    if (fs.existsSync(distDir)) {
      assert.equal(fs.existsSync(path.join(distDir, img)), true, `Missing built dist image: ${img}`);
    }
  }

  const verifyPath = path.join(ROOT, 'public', 'google13f3d000d1f9c862.html');
  assert.equal(fs.existsSync(verifyPath), true, 'public/google13f3d000d1f9c862.html must remain intact');

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes(BUILD_SYNC_INFO.buildId), 'index.html must embed the exact BUILD_SYNC_INFO.buildId');
  assert.ok(html.includes('/src/game/deploySync.ts'), 'index.html must load /src/game/deploySync.ts');
  assert.ok(html.includes('./assets/arcane/audio/lobby-theme.mp3'), 'BGM audio must use GitHub Pages subpath-safe relative ./ path');
  assert.ok(html.includes('./?_ar_ping='), 'Connectivity ping must use GitHub Pages subpath-safe relative ./ path');
});

test('evaluatePagesSyncResult returns exact in-sync, out-of-sync, asset-missing, and unreachable statuses', () => {
  const synced = evaluatePagesSyncResult({
    localBuildId: 'AR-2026.11.29-SYNC1',
    manifestReachable: true,
    manifestStatus: 200,
    liveBuildId: 'AR-2026.11.29-SYNC1',
    liveBuiltAt: '2026-11-29T13:05:00Z',
    livePageReachable: true,
    assets: { checked: 4, ok: 4, failedAssets: [] },
  });
  assert.equal(synced.status, 'in-sync');
  assert.equal(synced.badgeText, 'In Sync');

  const behind = evaluatePagesSyncResult({
    localBuildId: 'AR-2026.11.29-SYNC1',
    manifestReachable: false,
    manifestStatus: 404,
    liveBuildId: null,
    livePageReachable: true,
    liveLastModified: 'Sun, 29 Nov 2026 03:48:27 GMT',
    assets: { checked: 4, ok: 4, failedAssets: [] },
  });
  assert.equal(behind.status, 'out-of-sync');
  assert.equal(behind.badgeText, 'Out of Sync');
  assert.match(behind.detail, /behind AI Studio/i);
  assert.match(behind.detail, /03:48:27 GMT/);

  const olderStamp = evaluatePagesSyncResult({
    localBuildId: 'AR-2026.11.29-SYNC2',
    manifestReachable: true,
    manifestStatus: 200,
    liveBuildId: 'AR-2026.11.29-SYNC1',
    livePageReachable: true,
    assets: { checked: 4, ok: 4, failedAssets: [] },
  });
  assert.equal(olderStamp.status, 'out-of-sync');
  assert.equal(olderStamp.liveBuildId, 'AR-2026.11.29-SYNC1');

  const missingAsset = evaluatePagesSyncResult({
    localBuildId: 'AR-2026.11.29-SYNC1',
    manifestReachable: true,
    manifestStatus: 200,
    liveBuildId: 'AR-2026.11.29-SYNC1',
    livePageReachable: true,
    assets: { checked: 4, ok: 3, failedAssets: ['assets/Image/tile_citadel.png'] },
  });
  assert.equal(missingAsset.status, 'asset-missing');
  assert.equal(missingAsset.badgeText, 'Asset Error');
  assert.match(missingAsset.detail, /tile_citadel\.png/);

  const offline = evaluatePagesSyncResult({
    localBuildId: 'AR-2026.11.29-SYNC1',
    manifestReachable: false,
    manifestStatus: 0,
    liveBuildId: null,
    livePageReachable: false,
    assets: { checked: 0, ok: 0, failedAssets: [] },
    errorMessage: 'Failed to fetch',
  });
  assert.equal(offline.status, 'unreachable');
  assert.equal(offline.badgeText, 'Unreachable');
  assert.equal(normalizePagesBaseUrl('https://zakiyt654321-gif.github.io/Arcane-try4'), 'https://zakiyt654321-gif.github.io/Arcane-try4/');
  assert.equal(LIVE_ASSET_PROBES.length, 3);
});
