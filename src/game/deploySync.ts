import { recordDiagnosticEvent, setLastSyncSnapshot } from '../debugReport.js';

export type PagesSyncStatus = 'in-sync' | 'out-of-sync' | 'asset-missing' | 'unreachable';

export interface BuildSyncManifest {
  app: string;
  buildId: string;
  builtAt: string;
  targetPagesUrl: string;
  verificationFile: string;
  requiredAssets: readonly string[];
}

export interface AssetProbeSummary {
  checked: number;
  ok: number;
  failedAssets: string[];
}

export interface PagesSyncEvaluationInput {
  localBuildId: string;
  manifestReachable: boolean;
  manifestStatus: number;
  liveBuildId: string | null;
  liveBuiltAt?: string | null;
  livePageReachable: boolean;
  liveLastModified?: string | null;
  assets: AssetProbeSummary;
  errorMessage?: string | null;
}

export interface PagesSyncResult {
  status: PagesSyncStatus;
  badgeText: string;
  detail: string;
  localBuildId: string;
  liveBuildId: string;
  liveLastModified: string | null;
  assetsChecked: number;
  assetsOk: number;
  failedAssets: string[];
  checkedAt: string;
  targetUrl: string;
}

export const BUILD_SYNC_INFO: BuildSyncManifest = Object.freeze({
  app: 'Arcane Royale',
  buildId: 'AR-2026.11.29-SYNC1',
  builtAt: '2026-11-29T13:05:00Z',
  targetPagesUrl: 'https://zakiyt654321-gif.github.io/Arcane-try4/',
  verificationFile: 'google13f3d000d1f9c862.html',
  requiredAssets: Object.freeze([
    'Beserker_Portrait.png',
    'Beserker_Sprite.png',
    'Tidecaller_Portrait.png',
    'Tidecaller_Sprite.png',
    'Shadow_Portrait.png',
    'Shadow_Sprite.png',
    'Beserker_Portrait.webp',
    'Beserker_Sprite.webp',
    'Tidecaller_Portrait.webp',
    'Tidecaller_Sprite.webp',
    'Shadow_Portrait.webp',
    'Shadow_Sprite.webp',
    'tile_citadel.png',
    'tile_grove.png',
    'tile_obsidian.png',
    'tile_tidal.png',
  ]),
});

export const LIVE_ASSET_PROBES: readonly string[] = Object.freeze([
  'assets/Image/tile_citadel.png',
  'assets/Image/Beserker_Portrait.png',
  'google13f3d000d1f9c862.html',
]);

export function normalizePagesBaseUrl(url: string): string {
  const trimmed = String(url || BUILD_SYNC_INFO.targetPagesUrl).trim();
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function evaluatePagesSyncResult(
  input: PagesSyncEvaluationInput,
  targetUrl = BUILD_SYNC_INFO.targetPagesUrl,
): PagesSyncResult {
  const checkedAt = new Date().toISOString();
  const normalizedTarget = normalizePagesBaseUrl(targetUrl);
  const assetsChecked = input.assets.checked;
  const assetsOk = input.assets.ok;
  const failedAssets = [...input.assets.failedAssets];

  if (!input.manifestReachable && !input.livePageReachable) {
    return {
      status: 'unreachable',
      badgeText: 'Unreachable',
      detail: input.errorMessage
        ? `Could not reach GitHub Pages (${input.errorMessage}). Check connection or Pages settings.`
        : 'Could not reach GitHub Pages. Check network access or repository Pages deployment.',
      localBuildId: input.localBuildId,
      liveBuildId: 'Offline / N/A',
      liveLastModified: input.liveLastModified || null,
      assetsChecked,
      assetsOk,
      failedAssets,
      checkedAt,
      targetUrl: normalizedTarget,
    };
  }

  if (assetsChecked > 0 && assetsOk < assetsChecked) {
    return {
      status: 'asset-missing',
      badgeText: 'Asset Error',
      detail: `GitHub Pages is missing ${assetsChecked - assetsOk}/${assetsChecked} audited asset(s): ${failedAssets.join(', ')}. Re-run deploy.yml.`,
      localBuildId: input.localBuildId,
      liveBuildId: input.liveBuildId || 'Legacy Build (pre-stamp)',
      liveLastModified: input.liveLastModified || null,
      assetsChecked,
      assetsOk,
      failedAssets,
      checkedAt,
      targetUrl: normalizedTarget,
    };
  }

  if (input.liveBuildId && input.liveBuildId === input.localBuildId) {
    return {
      status: 'in-sync',
      badgeText: 'In Sync',
      detail: `GitHub Pages matches AI Studio (${input.localBuildId}) and all ${assetsOk}/${assetsChecked} probed assets returned 200 OK.`,
      localBuildId: input.localBuildId,
      liveBuildId: input.liveBuildId,
      liveLastModified: input.liveBuiltAt || input.liveLastModified || null,
      assetsChecked,
      assetsOk,
      failedAssets,
      checkedAt,
      targetUrl: normalizedTarget,
    };
  }

  const deployedHint = input.liveLastModified
    ? ` (last deployed ${input.liveLastModified})`
    : '';
  const liveLabel = input.liveBuildId || 'Pre-stamp build';

  return {
    status: 'out-of-sync',
    badgeText: 'Out of Sync',
    detail: `Live GitHub Pages is behind AI Studio${deployedHint}. Push your latest changes to main so deploy.yml publishes ${input.localBuildId}.`,
    localBuildId: input.localBuildId,
    liveBuildId: liveLabel,
    liveLastModified: input.liveLastModified || null,
    assetsChecked,
    assetsOk,
    failedAssets,
    checkedAt,
    targetUrl: normalizedTarget,
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 7000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

export async function runLivePagesSyncCheck(
  targetUrl = BUILD_SYNC_INFO.targetPagesUrl,
  timeoutMs = 7000,
): Promise<PagesSyncResult> {
  const baseUrl = normalizePagesBaseUrl(targetUrl);
  const stamp = Date.now();

  let manifestReachable = false;
  let manifestStatus = 0;
  let liveBuildId: string | null = null;
  let liveBuiltAt: string | null = null;
  let livePageReachable = false;
  let liveLastModified: string | null = null;
  let errorMessage: string | null = null;

  try {
    const res = await fetchWithTimeout(`${baseUrl}sync-version.json?t=${stamp}`, { method: 'GET' }, timeoutMs);
    manifestStatus = res.status;
    if (res.ok) {
      manifestReachable = true;
      livePageReachable = true;
      liveLastModified = res.headers.get('last-modified');
      try {
        const data = (await res.json()) as Partial<BuildSyncManifest>;
        if (typeof data.buildId === 'string' && data.buildId.trim()) {
          liveBuildId = data.buildId.trim();
        }
        if (typeof data.builtAt === 'string' && data.builtAt.trim()) {
          liveBuiltAt = data.builtAt.trim();
        }
      } catch {
        // Non-JSON response treated as missing build stamp
      }
    } else if (res.status === 404) {
      // Older Pages deployment that predates sync-version.json — probe root index
      try {
        const rootRes = await fetchWithTimeout(`${baseUrl}?t=${stamp}`, { method: 'HEAD' }, timeoutMs);
        if (rootRes.ok) {
          livePageReachable = true;
          liveLastModified = rootRes.headers.get('last-modified');
        }
      } catch {
        // Fallback to GET if HEAD is blocked
        try {
          const rootGet = await fetchWithTimeout(`${baseUrl}?t=${stamp}`, { method: 'GET' }, timeoutMs);
          if (rootGet.ok) {
            livePageReachable = true;
            liveLastModified = rootGet.headers.get('last-modified');
          }
        } catch {
          // Handled below
        }
      }
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : 'network-error';
  }

  const failedAssets: string[] = [];
  let assetsOk = 0;

  if (livePageReachable || manifestReachable) {
    await Promise.all(
      LIVE_ASSET_PROBES.map(async (relPath) => {
        try {
          const probeRes = await fetchWithTimeout(
            `${baseUrl}${relPath}?t=${stamp}`,
            { method: 'HEAD' },
            timeoutMs,
          );
          if (probeRes.ok) {
            assetsOk++;
          } else {
            failedAssets.push(relPath);
            recordDiagnosticEvent(
              'pages-sync',
              `GitHub Pages asset probe failed (${probeRes.status}): ${relPath}`,
              `pages-sync/http-${probeRes.status}`,
              'ERROR',
            );
          }
        } catch (probeErr) {
          failedAssets.push(relPath);
          recordDiagnosticEvent(
            'pages-sync',
            `GitHub Pages asset probe network failure: ${relPath} (${probeErr instanceof Error ? probeErr.message : 'network-error'})`,
            'pages-sync/asset-network-error',
            'ERROR',
          );
        }
      }),
    );
  }

  const syncResult = evaluatePagesSyncResult(
    {
      localBuildId: BUILD_SYNC_INFO.buildId,
      manifestReachable,
      manifestStatus,
      liveBuildId,
      liveBuiltAt,
      livePageReachable,
      liveLastModified,
      assets: {
        checked: livePageReachable || manifestReachable ? LIVE_ASSET_PROBES.length : 0,
        ok: assetsOk,
        failedAssets,
      },
      errorMessage,
    },
    baseUrl,
  );

  setLastSyncSnapshot(syncResult);
  if (syncResult.status !== 'in-sync') {
    recordDiagnosticEvent(
      'pages-sync',
      syncResult.detail,
      `pages-sync/${syncResult.status}`,
      syncResult.status === 'out-of-sync' ? 'WARN' : 'ERROR',
    );
  }

  return syncResult;
}

declare global {
  interface Window {
    __AR_DEPLOY_SYNC__?: {
      BUILD_SYNC_INFO: BuildSyncManifest;
      LIVE_ASSET_PROBES: readonly string[];
      evaluatePagesSyncResult: typeof evaluatePagesSyncResult;
      runLivePagesSyncCheck: typeof runLivePagesSyncCheck;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__AR_DEPLOY_SYNC__ = {
    BUILD_SYNC_INFO,
    LIVE_ASSET_PROBES,
    evaluatePagesSyncResult,
    runLivePagesSyncCheck,
  };
  try {
    window.dispatchEvent(new CustomEvent('ar:deploysync-ready', { detail: BUILD_SYNC_INFO }));
  } catch {
    // CustomEvent dispatch optional in minimal test environments
  }
}
