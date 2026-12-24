// ============================================================================
// ARCANE ROYALE — INDEXEDDB LOCAL RESOURCE PACK MANAGER
// ============================================================================
// Free Fire / BGMI / CrazyGames-style versioned local resource pack:
// - Uses IndexedDB (zero ServiceWorker / CacheStorage conflict with OnlineGuard).
// - Auto-downloads missing/updated relative (`./`) assets with live MB & % UI.
// - Separates lightweight `assetMeta` store from binary `assets` Blobs so warm
//   boot diffing completes in milliseconds without loading Blobs into JS heap.
// - Enforces non-blocking timeout guards so slow/blocked IndexedDB never hangs
//   loading screens.
// - Enforces mobile RAM discipline: raw `.glb` / `.mp3` ArrayBuffers are returned
//   to consumers without permanent JS map retention, and temp ObjectURLs for
//   3D/canvas textures revoke immediately after decode/upload, while UI portrait
//   URLs (`uiPersistent: true`) remain valid across screen transitions.
// ============================================================================

export type ResourceCategory = 'image' | 'model' | 'audio';

export interface ResourceManifestEntry {
  id: string;
  url: string;
  category: ResourceCategory;
  bytes: number;
  hash: string;
  uiPersistent?: boolean;
}

export interface ResourceManifest {
  version: string;
  totalBytes: number;
  entryCount: number;
  entries: ResourceManifestEntry[];
}

export interface CachedAssetMeta {
  id: string;
  url: string;
  category: ResourceCategory;
  bytes: number;
  hash: string;
  mimeType: string;
  updatedAt: number;
}

export interface ManifestDiffResult {
  toDownload: ResourceManifestEntry[];
  cachedValid: ResourceManifestEntry[];
  staleIds: string[];
  totalBytes: number;
  alreadyCachedBytes: number;
  remainingBytes: number;
}

export interface ResourcePackProgress {
  phase: 'checking' | 'downloading' | 'ready' | 'fallback';
  downloadedBytes: number;
  totalBytes: number;
  completedFiles: number;
  totalFiles: number;
  percent: number;
  label: string;
}

export interface ResourcePackStorageStats {
  supported: boolean;
  manifestVersion: string;
  status: 'ready' | 'partial' | 'updating' | 'empty' | 'unavailable';
  totalCount: number;
  cachedCount: number;
  totalBytes: number;
  cachedBytes: number;
  lastVerifiedAt: number;
}

export const RESOURCE_PACK_DB_NAME = 'arcane_resource_pack_v1';
export const RESOURCE_PACK_DB_VERSION = 1;
export const IDB_OPEN_TIMEOUT_MS = 900;
export const IDB_OP_TIMEOUT_MS = 1500;
export const MANIFEST_FETCH_TIMEOUT_MS = 2200;
export const DOWNLOAD_CONCURRENCY = 4;

const STORE_ASSETS = 'assets';
const STORE_META = 'assetMeta';
const STORE_STATUS = 'packStatus';

/**
 * Validates that a manifest URL is strictly relative (`./...`), contains no
 * path traversal (`..`), and carries no origin/scheme.
 */
export function isSafeRelativeAssetUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (!url.startsWith('./')) return false;
  if (url.includes('..') || url.includes('\\') || url.includes('://')) return false;
  return url.length > 2;
}

export function normalizeAssetId(urlOrId: string): string {
  return String(urlOrId || '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Computes which manifest entries need downloading vs already cached cleanly in IndexedDB.
 */
export function diffManifestAgainstCache(
  entries: readonly ResourceManifestEntry[],
  cachedMetaMap: ReadonlyMap<string, Pick<CachedAssetMeta, 'id' | 'hash' | 'bytes'>>
): ManifestDiffResult {
  const toDownload: ResourceManifestEntry[] = [];
  const cachedValid: ResourceManifestEntry[] = [];
  const activeIds = new Set<string>();
  let totalBytes = 0;
  let alreadyCachedBytes = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || !isSafeRelativeAssetUrl(entry.url)) continue;
    activeIds.add(entry.id);
    totalBytes += Math.max(0, entry.bytes || 0);

    const cached = cachedMetaMap.get(entry.id);
    if (cached && cached.hash === entry.hash && cached.bytes === entry.bytes) {
      cachedValid.push(entry);
      alreadyCachedBytes += Math.max(0, entry.bytes || 0);
    } else {
      toDownload.push(entry);
    }
  }

  const staleIds: string[] = [];
  cachedMetaMap.forEach((_val, id) => {
    if (!activeIds.has(id)) staleIds.push(id);
  });

  return {
    toDownload,
    cachedValid,
    staleIds,
    totalBytes,
    alreadyCachedBytes,
    remainingBytes: Math.max(0, totalBytes - alreadyCachedBytes),
  };
}

export function formatBytesMb(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  return (safe / (1024 * 1024)).toFixed(2);
}

export function formatPackProgressLabel(
  downloadedBytes: number,
  totalBytes: number,
  phase: ResourcePackProgress['phase']
): string {
  const dlMb = formatBytesMb(downloadedBytes);
  const totMb = formatBytesMb(Math.max(downloadedBytes, totalBytes));
  const pct =
    totalBytes > 0
      ? Math.max(0, Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)))
      : phase === 'ready'
        ? 100
        : 0;
  if (phase === 'checking') return 'CHECKING RESOURCE PACK...';
  if (phase === 'ready') return `RESOURCE PACK READY (${totMb} MB · 100%)`;
  if (phase === 'fallback') return `LOADING REALM ASSETS (${pct}%)`;
  return `DOWNLOADING RESOURCE PACK ${dlMb} / ${totMb} MB · ${pct}%`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve) => {
    let settled = false;
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise
      .then((val) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(fallback);
      });
  });
}

function guessMimeType(url: string, category: ResourceCategory): string {
  const lower = url.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.glb')) return 'model/gltf-binary';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (category === 'model') return 'model/gltf-binary';
  if (category === 'audio') return 'audio/mpeg';
  return 'application/octet-stream';
}

export class IndexedDbResourcePackManager {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private manifest: ResourceManifest | null = null;
  private manifestMap = new Map<string, ResourceManifestEntry>();
  private persistentImageUrls = new Map<string, string>();
  private activeObjectUrls = new Set<string>();
  private cachedMetaMap = new Map<string, CachedAssetMeta>();
  private syncing = false;
  private syncPromise: Promise<ResourcePackStorageStats> | null = null;
  private lastVerifiedAt = 0;
  private idbAvailable = typeof indexedDB !== 'undefined';

  public isIdbSupported(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  public getManifest(): ResourceManifest | null {
    return this.manifest;
  }

  public isUiPersistentAsset(urlOrId: string): boolean {
    const id = normalizeAssetId(urlOrId);
    const entry = this.manifestMap.get(id);
    return Boolean(entry?.uiPersistent);
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (!this.isIdbSupported()) {
      this.idbAvailable = false;
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    const rawOpen = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(RESOURCE_PACK_DB_NAME, RESOURCE_PACK_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_ASSETS)) {
            db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_STATUS)) {
            db.createObjectStore(STORE_STATUS, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            try { db.close(); } catch {}
            this.dbPromise = null;
          };
          this.idbAvailable = true;
          resolve(db);
        };
        req.onerror = () => {
          this.idbAvailable = false;
          resolve(null);
        };
        req.onblocked = () => {
          this.idbAvailable = false;
          resolve(null);
        };
      } catch {
        this.idbAvailable = false;
        resolve(null);
      }
    });

    this.dbPromise = withTimeout(rawOpen, IDB_OPEN_TIMEOUT_MS, null).then((db) => {
      if (!db) {
        this.dbPromise = null;
        this.idbAvailable = false;
      }
      return db;
    });
    return this.dbPromise;
  }

  private async fetchManifest(): Promise<ResourceManifest | null> {
    if (typeof fetch !== 'function') return null;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), MANIFEST_FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch('./resource-manifest.json', {
        cache: 'no-cache',
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as ResourceManifest;
      if (!data || !Array.isArray(data.entries)) return null;
      this.manifest = data;
      this.manifestMap.clear();
      for (const e of data.entries) {
        if (e && isSafeRelativeAssetUrl(e.url)) {
          this.manifestMap.set(normalizeAssetId(e.id || e.url), e);
        }
      }
      return data;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async readAllCachedMeta(db: IDBDatabase): Promise<Map<string, CachedAssetMeta>> {
    const out = new Map<string, CachedAssetMeta>();
    const ok = await withTimeout(
      new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(STORE_META, 'readonly');
          const req = tx.objectStore(STORE_META).getAll();
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? (req.result as CachedAssetMeta[]) : [];
            for (const row of rows) {
              if (row && row.id) out.set(row.id, row);
            }
            resolve(true);
          };
          req.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      }),
      IDB_OP_TIMEOUT_MS,
      false
    );
    if (ok) this.cachedMetaMap = out;
    return out;
  }

  private async putAssetRecord(
    db: IDBDatabase,
    entry: ResourceManifestEntry,
    blob: Blob
  ): Promise<boolean> {
    const meta: CachedAssetMeta = {
      id: entry.id,
      url: entry.url,
      category: entry.category,
      bytes: blob.size || entry.bytes,
      hash: entry.hash,
      mimeType: blob.type || guessMimeType(entry.url, entry.category),
      updatedAt: Date.now(),
    };
    return withTimeout(
      new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction([STORE_ASSETS, STORE_META], 'readwrite');
          tx.objectStore(STORE_ASSETS).put({ id: entry.id, blob });
          tx.objectStore(STORE_META).put(meta);
          tx.oncomplete = () => {
            this.cachedMetaMap.set(entry.id, meta);
            resolve(true);
          };
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      }),
      IDB_OP_TIMEOUT_MS * 2,
      false
    );
  }

  private async deleteStaleIds(db: IDBDatabase, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await withTimeout(
      new Promise<void>((resolve) => {
        try {
          const tx = db.transaction([STORE_ASSETS, STORE_META], 'readwrite');
          const assetStore = tx.objectStore(STORE_ASSETS);
          const metaStore = tx.objectStore(STORE_META);
          for (const id of ids) {
            assetStore.delete(id);
            metaStore.delete(id);
            this.cachedMetaMap.delete(id);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      }),
      IDB_OP_TIMEOUT_MS,
      undefined
    );
  }

  private async writePackStatusMeta(db: IDBDatabase, manifest: ResourceManifest): Promise<void> {
    await withTimeout(
      new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_STATUS, 'readwrite');
          tx.objectStore(STORE_STATUS).put({
            key: 'packStatus',
            version: manifest.version,
            totalBytes: manifest.totalBytes,
            verifiedAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      }),
      IDB_OP_TIMEOUT_MS,
      undefined
    );
  }

  public async initAndSync(
    onProgress?: (prog: ResourcePackProgress) => void,
    options: { forceVerify?: boolean } = {}
  ): Promise<ResourcePackStorageStats> {
    if (this.syncPromise && !options.forceVerify) return this.syncPromise;

    const run = async (): Promise<ResourcePackStorageStats> => {
      this.syncing = true;
      try {
        onProgress?.({
          phase: 'checking',
          downloadedBytes: 0,
          totalBytes: 0,
          completedFiles: 0,
          totalFiles: 0,
          percent: 5,
          label: formatPackProgressLabel(0, 0, 'checking'),
        });

        const [manifest, db] = await Promise.all([this.fetchManifest(), this.openDb()]);
        if (!manifest) {
          onProgress?.({
            phase: 'fallback',
            downloadedBytes: 0,
            totalBytes: 0,
            completedFiles: 0,
            totalFiles: 0,
            percent: 100,
            label: formatPackProgressLabel(0, 0, 'fallback'),
          });
          return this.getStorageStats();
        }

        if (!db) {
          onProgress?.({
            phase: 'fallback',
            downloadedBytes: manifest.totalBytes,
            totalBytes: manifest.totalBytes,
            completedFiles: manifest.entries.length,
            totalFiles: manifest.entries.length,
            percent: 100,
            label: formatPackProgressLabel(manifest.totalBytes, manifest.totalBytes, 'fallback'),
          });
          return this.getStorageStats();
        }

        const metaMap = await this.readAllCachedMeta(db);
        const diff = diffManifestAgainstCache(manifest.entries, metaMap);

        if (diff.staleIds.length > 0) {
          await this.deleteStaleIds(db, diff.staleIds);
        }

        const totalFiles = manifest.entries.length;
        let completedFiles = diff.cachedValid.length;
        let downloadedBytes = diff.alreadyCachedBytes;

        if (diff.toDownload.length === 0) {
          this.lastVerifiedAt = Date.now();
          await this.writePackStatusMeta(db, manifest);
          onProgress?.({
            phase: 'ready',
            downloadedBytes: diff.totalBytes,
            totalBytes: diff.totalBytes,
            completedFiles: totalFiles,
            totalFiles,
            percent: 100,
            label: formatPackProgressLabel(diff.totalBytes, diff.totalBytes, 'ready'),
          });
          return this.getStorageStats();
        }

        onProgress?.({
          phase: 'downloading',
          downloadedBytes,
          totalBytes: diff.totalBytes,
          completedFiles,
          totalFiles,
          percent: diff.totalBytes > 0 ? Math.round((downloadedBytes / diff.totalBytes) * 100) : 0,
          label: formatPackProgressLabel(downloadedBytes, diff.totalBytes, 'downloading'),
        });

        let cursor = 0;
        const workerCount = Math.min(DOWNLOAD_CONCURRENCY, diff.toDownload.length);
        const downloadOne = async (entry: ResourceManifestEntry) => {
          try {
            const res = await fetch(entry.url, { cache: 'no-cache' });
            if (res.ok) {
              const blob = await res.blob();
              if (blob.size > 0) {
                await this.putAssetRecord(db, entry, blob);
              }
            }
          } catch {
            // Leave entry un-cached so direct fetch / procedural fallback still succeeds
          } finally {
            completedFiles++;
            downloadedBytes += Math.max(0, entry.bytes || 0);
            const pct =
              diff.totalBytes > 0
                ? Math.min(100, Math.round((downloadedBytes / diff.totalBytes) * 100))
                : Math.round((completedFiles / Math.max(1, totalFiles)) * 100);
            onProgress?.({
              phase: 'downloading',
              downloadedBytes: Math.min(downloadedBytes, diff.totalBytes),
              totalBytes: diff.totalBytes,
              completedFiles,
              totalFiles,
              percent: pct,
              label: formatPackProgressLabel(
                Math.min(downloadedBytes, diff.totalBytes),
                diff.totalBytes,
                'downloading'
              ),
            });
          }
        };

        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < diff.toDownload.length) {
              const idx = cursor++;
              if (idx >= diff.toDownload.length) break;
              await downloadOne(diff.toDownload[idx]);
            }
          })
        );

        this.lastVerifiedAt = Date.now();
        await this.writePackStatusMeta(db, manifest);
        onProgress?.({
          phase: 'ready',
          downloadedBytes: diff.totalBytes,
          totalBytes: diff.totalBytes,
          completedFiles: totalFiles,
          totalFiles,
          percent: 100,
          label: formatPackProgressLabel(diff.totalBytes, diff.totalBytes, 'ready'),
        });
        return this.getStorageStats();
      } finally {
        this.syncing = false;
      }
    };

    this.syncPromise = run();
    return this.syncPromise;
  }

  private async getBlobFromDb(urlOrId: string): Promise<Blob | null> {
    const id = normalizeAssetId(urlOrId);
    if (!id) return null;
    const db = await this.openDb();
    if (!db) return null;

    return withTimeout(
      new Promise<Blob | null>((resolve) => {
        try {
          const tx = db.transaction(STORE_ASSETS, 'readonly');
          const req = tx.objectStore(STORE_ASSETS).get(id);
          req.onsuccess = () => {
            const row = req.result as { id: string; blob?: Blob } | undefined;
            resolve(row && row.blob instanceof Blob ? row.blob : null);
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
      IDB_OP_TIMEOUT_MS,
      null
    );
  }

  /**
   * Resolves a transient or UI-persistent ObjectURL from IndexedDB Blob.
   * For 3D textures / spritesheets (`uiPersistent !== true`), callers MUST call
   * `revokeTempUrl(res.url)` immediately after Image.onload / GPU upload!
   */
  public async resolveImageSource(url: string): Promise<{ src: string; isTempObjectUrl: boolean }> {
    const id = normalizeAssetId(url);
    const existingPersistent = this.persistentImageUrls.get(id);
    if (existingPersistent) {
      return { src: existingPersistent, isTempObjectUrl: false };
    }
    const blob = await this.getBlobFromDb(id);
    if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return { src: url, isTempObjectUrl: false };
    }
    const objUrl = URL.createObjectURL(blob);
    if (this.isUiPersistentAsset(id)) {
      this.persistentImageUrls.set(id, objUrl);
      this.activeObjectUrls.add(objUrl);
      return { src: objUrl, isTempObjectUrl: false };
    }
    this.activeObjectUrls.add(objUrl);
    return { src: objUrl, isTempObjectUrl: true };
  }

  /**
   * Immediately revokes a transient ObjectURL after texture upload or Canvas decode
   * so mobile RAM does not hold duplicate image blobs. Never revokes UI-persistent
   * Lobby portrait URLs.
   */
  public revokeTempUrl(url: string): void {
    if (!url || !url.startsWith('blob:')) return;
    let protectedUrl = false;
    this.persistentImageUrls.forEach((pUrl) => {
      if (pUrl === url) protectedUrl = true;
    });
    if (protectedUrl) return;
    if (this.activeObjectUrls.has(url)) {
      this.activeObjectUrls.delete(url);
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  }

  /**
   * Reads a `.glb` or `.mp3` ArrayBuffer straight from IndexedDB on demand.
   * Returns a transient ArrayBuffer with ZERO in-memory retention inside ResourcePack.
   */
  public async consumeBinaryBuffer(url: string): Promise<ArrayBuffer | null> {
    const blob = await this.getBlobFromDb(url);
    if (!blob) return null;
    try {
      return await blob.arrayBuffer();
    } catch {
      return null;
    }
  }

  public async getStorageStats(): Promise<ResourcePackStorageStats> {
    const manifest = this.manifest;
    if (!this.isIdbSupported() || !this.idbAvailable) {
      return {
        supported: false,
        manifestVersion: manifest?.version || 'unavailable',
        status: 'unavailable',
        totalCount: manifest?.entryCount || 0,
        cachedCount: 0,
        totalBytes: manifest?.totalBytes || 0,
        cachedBytes: 0,
        lastVerifiedAt: this.lastVerifiedAt,
      };
    }

    const db = await this.openDb();
    if (!db) {
      return {
        supported: false,
        manifestVersion: manifest?.version || 'offline-fallback',
        status: 'unavailable',
        totalCount: manifest?.entryCount || 0,
        cachedCount: 0,
        totalBytes: manifest?.totalBytes || 0,
        cachedBytes: 0,
        lastVerifiedAt: this.lastVerifiedAt,
      };
    }

    const metaMap = await this.readAllCachedMeta(db);
    let cachedCount = 0;
    let cachedBytes = 0;

    if (manifest) {
      const diff = diffManifestAgainstCache(manifest.entries, metaMap);
      cachedCount = diff.cachedValid.length;
      cachedBytes = diff.alreadyCachedBytes;
      const status: ResourcePackStorageStats['status'] = this.syncing
        ? 'updating'
        : cachedCount === manifest.entries.length && manifest.entries.length > 0
          ? 'ready'
          : cachedCount > 0
            ? 'partial'
            : 'empty';
      return {
        supported: true,
        manifestVersion: manifest.version,
        status,
        totalCount: manifest.entries.length,
        cachedCount,
        totalBytes: diff.totalBytes,
        cachedBytes,
        lastVerifiedAt: this.lastVerifiedAt,
      };
    }

    metaMap.forEach((m) => {
      cachedCount++;
      cachedBytes += m.bytes || 0;
    });
    return {
      supported: true,
      manifestVersion: 'local-cache',
      status: cachedCount > 0 ? 'ready' : 'empty',
      totalCount: cachedCount,
      cachedCount,
      totalBytes: cachedBytes,
      cachedBytes,
      lastVerifiedAt: this.lastVerifiedAt,
    };
  }

  public async clearPack(): Promise<ResourcePackStorageStats> {
    this.activeObjectUrls.forEach((u) => {
      let protectedUrl = false;
      this.persistentImageUrls.forEach((pUrl) => {
        if (pUrl === u) protectedUrl = true;
      });
      if (!protectedUrl) {
        try { URL.revokeObjectURL(u); } catch {}
      }
    });
    this.cachedMetaMap.clear();
    this.lastVerifiedAt = 0;

    const db = await this.openDb();
    if (db) {
      await withTimeout(
        new Promise<void>((resolve) => {
          try {
            const tx = db.transaction([STORE_ASSETS, STORE_META, STORE_STATUS], 'readwrite');
            tx.objectStore(STORE_ASSETS).clear();
            tx.objectStore(STORE_META).clear();
            tx.objectStore(STORE_STATUS).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch {
            resolve();
          }
        }),
        IDB_OP_TIMEOUT_MS,
        undefined
      );
    }
    return this.getStorageStats();
  }
}

export const sharedResourcePack = new IndexedDbResourcePackManager();

if (typeof window !== 'undefined') {
  (window as unknown as { __AR_RESOURCE_PACK__?: IndexedDbResourcePackManager }).__AR_RESOURCE_PACK__ =
    sharedResourcePack;
  window.dispatchEvent(new CustomEvent('ar:resource-pack-ready', { detail: sharedResourcePack }));
}
