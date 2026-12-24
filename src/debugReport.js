/**
 * Arcane Royale — Unified Zero-Overhead Diagnostic & Error Log Collector
 *
 * - Fixed 80-entry ring buffer (oldest dropped first, zero memory leak).
 * - Zero per-frame allocations inside requestAnimationFrame (reads rolling FPS / frame-time scalars on demand).
 * - Automatic privacy & secret redaction:
 *     * Email addresses -> u***@domain.com
 *     * Full UIDs -> first 6 chars + "..."
 *     * Passwords / credentials -> [REDACTED]
 *     * Bearer / JWT tokens & Firebase API keys (AIza...) -> first 6 chars + "..."
 * - 1-tap Copy (.md) with Android Chrome textarea fallback & 1-tap Download (.md) with 5s URL revoke.
 */

export const MAX_DIAGNOSTIC_ENTRIES = 80;

export const REQUIRED_12_IMAGE_ASSETS = Object.freeze([
  { file: 'Beserker_Portrait.png', key: 'portrait_BERSERKER', path: './assets/Image/Beserker_Portrait.png' },
  { file: 'Beserker_Sprite.png', key: 'sprite_BERSERKER', path: './assets/Image/Beserker_Sprite.png' },
  { file: 'Tidecaller_Portrait.png', key: 'portrait_TIDECALLER', path: './assets/Image/Tidecaller_Portrait.png' },
  { file: 'Tidecaller_Sprite.png', key: 'sprite_TIDECALLER', path: './assets/Image/Tidecaller_Sprite.png' },
  { file: 'Shadow_Portrait.png', key: 'portrait_SHADOW', path: './assets/Image/Shadow_Portrait.png' },
  { file: 'Shadow_Sprite.png', key: 'sprite_SHADOW', path: './assets/Image/Shadow_Sprite.png' },
  { file: 'tile_citadel.png', key: 'tile_citadel', path: './assets/Image/tile_citadel.png' },
  { file: 'tile_grove.png', key: 'tile_grove', path: './assets/Image/tile_grove.png' },
  { file: 'tile_obsidian.png', key: 'tile_obsidian', path: './assets/Image/tile_obsidian.png' },
  { file: 'tile_tidal.png', key: 'tile_tidal', path: './assets/Image/tile_tidal.png' },
]);

const ringBuffer = [];
const knownUids = new Set();

let collectorInitialized = false;
let inConsoleHook = false;

let lastDiagnosticsSnapshot = null;
let lastSyncSnapshot = null;
let lastAuthErrorSnapshot = { code: null, message: null, timestamp: null };

export function registerKnownUid(uid) {
  const clean = String(uid || '').trim();
  if (clean.length > 6) {
    knownUids.add(clean);
  }
}

export function redactEmail(email) {
  const raw = String(email || '').trim();
  if (!raw || !raw.includes('@')) return raw;
  return raw.replace(
    /([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
    (_, local, domain) => `${local.charAt(0)}***@${domain}`
  );
}

export function redactUid(uid) {
  const raw = String(uid || '').trim();
  if (!raw) return 'none';
  if (raw.length <= 6) return `${raw}...`;
  return `${raw.slice(0, 6)}...`;
}

export function redactApiKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return 'none';
  if (raw.length <= 6) return `${raw}...`;
  return `${raw.slice(0, 6)}...`;
}

/**
 * Redacts emails, UIDs, passwords, Bearer/JWT tokens, and long API keys (AIza...)
 * from arbitrary log strings or serialized objects.
 */
export function redactSensitiveText(input, extraUids = []) {
  if (input === null || input === undefined) return '';
  let text = typeof input === 'string' ? input : '';
  if (typeof input !== 'string') {
    try {
      text = JSON.stringify(input);
    } catch {
      text = String(input);
    }
  }
  if (!text) return '';

  // 1. Redact email addresses -> u***@domain.com
  text = text.replace(
    /\b([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g,
    (_, local, domain) => `${local.charAt(0)}***@${domain}`
  );

  // 2. Redact Google / Firebase API keys (AIza...) -> first 6 chars + ...
  text = text.replace(/\b(AIza[0-9A-Za-z_-]{6,})\b/g, (match) => `${match.slice(0, 6)}...`);

  // 3. Redact JWT tokens (eyJ...)
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g,
    'eyJ...[REDACTED_JWT]'
  );

  // 4. Redact Bearer tokens
  text = text.replace(
    /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi,
    (_, prefix) => `${prefix}[REDACTED_TOKEN]`
  );

  // 5. Redact password / secret / token fields in JSON or key=value pairs
  text = text.replace(
    /("?(?:password|confirmPassword|passwd|pwd|secret|clientSecret|accessToken|refreshToken|idToken|apiKey)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    (full, prefix, val) => {
      const cleanVal = String(val).replace(/^["']|["']$/g, '');
      if (/^AIza/i.test(cleanVal)) {
        return `${prefix}"${cleanVal.slice(0, 6)}..."`;
      }
      return `${prefix}"[REDACTED]"`;
    }
  );

  // 6. Redact Firestore path users/<uid>
  text = text.replace(/\busers\/([A-Za-z0-9_-]{7,})\b/g, (_, uid) => `users/${uid.slice(0, 6)}...`);

  // 7. Redact JSON / key-value UID fields ("uid": "...", "userId": "...", etc.)
  text = text.replace(
    /("?(?:uid|userId|currentUid|fromUid|targetUid|leaderUid|hostUid)"?\s*[:=]\s*")([A-Za-z0-9_-]{7,})(")/gi,
    (_, pre, uid, post) => `${pre}${uid.slice(0, 6)}...${post}`
  );
  text = text.replace(
    /\b((?:uid|userId|currentUid)\s*[:=]\s*)([A-Za-z0-9_-]{7,})\b/gi,
    (_, pre, uid) => `${pre}${uid.slice(0, 6)}...`
  );

  // 8. Redact any registered runtime UIDs
  const allUids = new Set([...knownUids, ...(Array.isArray(extraUids) ? extraUids : [])]);
  for (const uid of allUids) {
    if (typeof uid === 'string' && uid.length > 6 && text.includes(uid)) {
      text = text.split(uid).join(`${uid.slice(0, 6)}...`);
    }
  }

  return text;
}

function serializeConsoleArgs(args) {
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a instanceof Error) {
      const code = a.code ? ` (${a.code})` : '';
      parts.push(`${a.name || 'Error'}${code}: ${a.message}`);
    } else if (typeof a === 'string') {
      parts.push(a);
    } else if (a && typeof a === 'object') {
      try {
        parts.push(JSON.stringify(a));
      } catch {
        parts.push(String(a));
      }
    } else {
      parts.push(String(a));
    }
  }
  return parts.join(' ');
}

function pushRingEntry(entry) {
  if (ringBuffer.length >= MAX_DIAGNOSTIC_ENTRIES) {
    ringBuffer.shift();
  }
  ringBuffer.push(entry);
  return entry;
}

/**
 * Records a structured diagnostic event into the 80-entry ring buffer.
 * Zero per-frame overhead (only called when an event or error occurs).
 * @param {string} category
 * @param {unknown} message
 * @param {string | null} [code]
 * @param {string} [level]
 */
export function recordDiagnosticEvent(category, message, code = '', level = 'ERROR') {
  const safeCategory = String(category || 'general').trim().toLowerCase() || 'general';
  const safeCode = code ? String(code).trim() : null;
  const safeLevel = String(level || 'ERROR').toUpperCase();
  const rawMessage =
    message instanceof Error
      ? message.message
      : typeof message === 'string'
        ? message
        : serializeConsoleArgs([message]);

  const timestamp = new Date().toISOString();
  const redactedMsg = redactSensitiveText(rawMessage);
  const redactedCode = safeCode ? redactSensitiveText(safeCode) : null;

  if (safeCategory === 'auth' && (safeLevel === 'ERROR' || safeLevel === 'WARN') && (redactedCode || redactedMsg)) {
    lastAuthErrorSnapshot = {
      code: redactedCode || 'auth/error',
      message: redactedMsg,
      timestamp,
    };
  }

  return pushRingEntry({
    timestamp,
    level: safeLevel,
    category: safeCategory,
    code: redactedCode,
    message: redactedMsg,
  });
}

export function setLastDiagnosticsSnapshot(diag) {
  if (diag && typeof diag === 'object') {
    if (diag.uid) registerKnownUid(diag.uid);
    lastDiagnosticsSnapshot = diag;
  }
}

export function setLastSyncSnapshot(syncRes) {
  if (syncRes && typeof syncRes === 'object') {
    lastSyncSnapshot = syncRes;
  }
}

export function getDiagnosticEvents() {
  return ringBuffer.slice();
}

export function clearDiagnosticEvents() {
  ringBuffer.length = 0;
  lastAuthErrorSnapshot = { code: null, message: null, timestamp: null };
}

/**
 * Installs global console.error, console.warn, window.onerror, and window.onunhandledrejection
 * interceptors once at boot. Safe in headless/Node unit tests.
 */
export function initDiagnosticCollector() {
  if (collectorInitialized) return;
  collectorInitialized = true;

  if (typeof console !== 'undefined') {
    const origError = typeof console.error === 'function' ? console.error.bind(console) : null;
    const origWarn = typeof console.warn === 'function' ? console.warn.bind(console) : null;

    if (origError) {
      console.error = (...args) => {
        if (!inConsoleHook) {
          inConsoleHook = true;
          try {
            const msg = serializeConsoleArgs(args);
            pushRingEntry({
              timestamp: new Date().toISOString(),
              level: 'ERROR',
              category: 'console.error',
              code: null,
              message: redactSensitiveText(msg),
            });
          } catch {
            // Never disrupt application logging
          } finally {
            inConsoleHook = false;
          }
        }
        return origError(...args);
      };
    }

    if (origWarn) {
      console.warn = (...args) => {
        if (!inConsoleHook) {
          inConsoleHook = true;
          try {
            const msg = serializeConsoleArgs(args);
            pushRingEntry({
              timestamp: new Date().toISOString(),
              level: 'WARN',
              category: 'console.warn',
              code: null,
              message: redactSensitiveText(msg),
            });
          } catch {
            // Never disrupt application logging
          } finally {
            inConsoleHook = false;
          }
        }
        return origWarn(...args);
      };
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('error', (ev) => {
      try {
        const errTarget = ev?.target;
        if (errTarget && errTarget !== window && (errTarget.tagName === 'IMG' || errTarget.tagName === 'SCRIPT')) {
          const src = errTarget.currentSrc || errTarget.src || 'unknown-resource';
          recordDiagnosticEvent('asset', `Resource load failed: ${src}`, 'asset/load-error', 'ERROR');
          return;
        }
        const msg = ev?.error?.message || ev?.message || 'Uncaught window.onerror';
        const loc = ev?.filename ? ` (${ev.filename}:${ev.lineno || 0})` : '';
        recordDiagnosticEvent('runtime', `${msg}${loc}`, ev?.error?.code || 'window/onerror', 'ERROR');
      } catch {
        // Ignore handler errors
      }
    });

    window.addEventListener('unhandledrejection', (ev) => {
      try {
        const reason = ev?.reason;
        const code = reason?.code || 'promise/unhandled-rejection';
        const msg =
          reason instanceof Error
            ? reason.message
            : typeof reason === 'string'
              ? reason
              : serializeConsoleArgs([reason]);
        recordDiagnosticEvent('promise', `Unhandled rejection: ${msg}`, code, 'ERROR');
      } catch {
        // Ignore handler errors
      }
    });
  }
}

/**
 * Inspects the 12 required `./assets/Image/*.png` files from the active AssetLoader
 * (or custom override map in unit tests).
 * @param {any} [assetLoaderOverride]
 */
export function collect12AssetLoadTable(assetLoaderOverride = undefined) {
  const loader =
    assetLoaderOverride ||
    (typeof window !== 'undefined' && (window.__AR_ASSET_LOADER__ || window.AssetLoader)) ||
    null;

  return REQUIRED_12_IMAGE_ASSETS.map((item) => {
    const imagesMap = loader && loader.images ? loader.images : null;
    const failedSet = loader && loader.failed ? loader.failed : null;
    const img = imagesMap ? imagesMap[item.key] || imagesMap[item.file] : null;
    const isFailed =
      failedSet instanceof Set
        ? failedSet.has(item.key) || failedSet.has(item.file)
        : Array.isArray(failedSet)
          ? failedSet.includes(item.key) || failedSet.includes(item.file)
          : false;

    if (img && (img.naturalWidth > 0 || img.width > 0)) {
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      return {
        file: item.file,
        path: item.path,
        status: 'OK',
        dimensions: `${w}x${h}`,
      };
    }
    if (isFailed) {
      return {
        file: item.file,
        path: item.path,
        status: 'Failed',
        dimensions: '0x0',
      };
    }
    return {
      file: item.file,
      path: item.path,
      status: 'Pending',
      dimensions: '—',
    };
  });
}

function normalizeSyncStatusLabel(rawStatus) {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'in-sync' || s.includes('in sync')) return 'In Sync';
  if (s === 'out-of-sync' || s.includes('out of sync')) return 'Out of Sync';
  if (s === 'asset-missing' || s === 'unreachable' || s.includes('error') || s.includes('unreachable')) {
    return 'Error';
  }
  return rawStatus ? String(rawStatus) : 'Out of Sync';
}

/**
 * Generates the 5-section redacted Markdown diagnostic report on demand.
 * Zero per-frame work: reads existing scalars only when called.
 */
export function generateDebugMarkdownReport(overrides = {}) {
  const nowIso = new Date().toISOString();
  const win = typeof window !== 'undefined' ? window : null;
  const viteEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};

  // Runtime hooks exposed by index.html / modules
  const runtimeHooks = (win && win.__AR_RUNTIME_TELEMETRY__) || {};
  const liveSnap = typeof runtimeHooks.getSnapshot === 'function' ? runtimeHooks.getSnapshot() : {};
  const merged = { ...liveSnap, ...overrides };

  if (merged.uid) registerKnownUid(merged.uid);

  // --- Section 1: Build & Sync Snapshot ---
  const locationHref = redactSensitiveText(
    merged.href || (win && win.location ? win.location.href : 'headless://unit-test')
  );
  const deploySync = (win && win.__AR_DEPLOY_SYNC__) || null;
  const localBuildId =
    merged.localBuildId ||
    (deploySync && deploySync.BUILD_SYNC_INFO && deploySync.BUILD_SYNC_INFO.buildId) ||
    'AR-2026.11.29-SYNC1';
  const syncSnap = merged.syncSnapshot || lastSyncSnapshot || {};
  const liveBuildId =
    merged.liveBuildId ||
    syncSnap.liveBuildId ||
    (typeof document !== 'undefined' && document.getElementById('pages-sync-live-id')?.textContent) ||
    'Not probed yet';
  const rawSyncStatus =
    merged.syncStatus ||
    syncSnap.status ||
    syncSnap.badgeText ||
    (typeof document !== 'undefined' && document.getElementById('pages-sync-badge')?.textContent) ||
    'Pending';
  const syncStatus = normalizeSyncStatusLabel(rawSyncStatus);
  const buildMode = merged.mode || viteEnv.MODE || 'production';
  const devDemoEnabled =
    merged.devDemoEnabled !== undefined ? Boolean(merged.devDemoEnabled) : true;

  // --- Section 2: Device & Match FPS Telemetry ---
  const vw = merged.viewportWidth || (win ? win.innerWidth : 1440) || 1440;
  const vh = merged.viewportHeight || (win ? win.innerHeight : 900) || 900;
  const orientation = vw >= vh ? 'Landscape' : 'Portrait';
  const dpr = Number(merged.devicePixelRatio || (win ? win.devicePixelRatio : 1) || 1).toFixed(2);
  const graphicsQuality = String(merged.graphicsQuality || 'Medium');
  const batterySaver30 = Boolean(merged.batterySaver30);
  const canvasScale = Number(merged.canvasScale || 1.0).toFixed(2);
  const audioState = String(merged.audioState || 'suspended');
  const audioLatencyMs =
    merged.audioLatencyMs !== undefined && merged.audioLatencyMs !== null
      ? `${Math.round(Number(merged.audioLatencyMs) || 0)}ms`
      : '0ms';
  const currentFps = Math.round(Number(merged.fps ?? 60));
  const avgFrameTimeMs = Number(merged.frameTimeMs ?? merged.avgFrameMs ?? 16.6).toFixed(1);
  const simMs = Number(merged.simMs ?? 0).toFixed(1);
  const drawMs = Number(merged.drawMs ?? 0).toFixed(1);
  const hudMs = Number(merged.hudMs ?? 0).toFixed(1);
  const rendererModeTag = String(merged.rendererMode || '3D');
  const rendererName = String(
    merged.rendererName || 'Three.js WebGL 3D'
  );
  const gpuRenderer = redactSensitiveText(
    merged.gpuRenderer || 'WebGL 3D GPU'
  );
  const poolCounts = merged.poolCounts && typeof merged.poolCounts === 'object' ? merged.poolCounts : null;
  const drawCalls =
    merged.drawCalls !== undefined && merged.drawCalls !== null
      ? Number(merged.drawCalls)
      : poolCounts && poolCounts.drawCalls !== undefined
        ? Number(poolCounts.drawCalls)
        : null;
  const dcSegment = drawCalls !== null && Number.isFinite(drawCalls) ? ` · DC:${Math.round(drawCalls)}` : '';
  const dressingPart =
    poolCounts && poolCounts.grassActive !== undefined
      ? `, grass ${poolCounts.grassActive ?? 0}, crystals ${poolCounts.crystalsActive ?? 0}, mush ${poolCounts.mushroomsActive ?? 0}, rubble ${poolCounts.rubbleActive ?? 0}, curbs ${poolCounts.curbsActive ?? 0} (rebuilds ${poolCounts.dressingRebuilds ?? 0})`
      : '';
  const poolSummary = poolCounts
    ? `fighters ${poolCounts.fightersActive ?? 0}/${poolCounts.fightersMax ?? 50}, props ${poolCounts.propsActive ?? 0}/${poolCounts.propsMax ?? 160}, dest ${poolCounts.destructiblesActive ?? 0}/${poolCounts.destructiblesMax ?? 48}, loot ${poolCounts.lootActive ?? 0}/${poolCounts.lootMax ?? 80}, proj ${poolCounts.projectilesActive ?? 0}/${poolCounts.projectilesMax ?? 120}, vfx ${poolCounts.vfxActive ?? 0}/${poolCounts.vfxMax ?? 220}, crowns ${poolCounts.crownsActive ?? 0}${dressingPart}`
    : 'N/A (Three.js 3D Idle)';

  // --- Section 3: Firebase & Auth Diagnostics ---
  const fbMode = merged.firebaseMode || (merged.sandboxMode ? 'Local Sandbox Mode' : 'Live Cloud');
  const projectId = merged.projectId || 'plexiform-forcaster-801dl';
  const authDomain = merged.authDomain || 'plexiform-forcaster-801dl.firebaseapp.com';
  const apiKeyMasked = redactApiKey(merged.apiKey || 'AIzaSy');
  const provider = merged.authProvider || (merged.signedIn ? 'password' : 'none');
  const redactedUidStr = merged.uid ? redactUid(merged.uid) : 'none';
  const redactedEmailStr = merged.email ? redactEmail(merged.email) : 'none';
  const appCheckStatus = merged.appCheckConfigured ? 'Configured' : 'Skipped';
  const lastAuthErrCode =
    merged.lastAuthErrorCode || lastAuthErrorSnapshot.code || 'none';
  const lastAuthErrMsg = redactSensitiveText(
    merged.lastAuthError || lastAuthErrorSnapshot.message || 'none'
  );

  const diag = merged.diagnostics || lastDiagnosticsSnapshot || null;
  const authTestLine = diag?.auth
    ? `${diag.auth.ok ? 'OK' : 'FAIL'} (${diag.auth.label}: ${redactSensitiveText(diag.auth.detail)})`
    : 'Not run in this session';
  const fsTestLine = diag?.firestore
    ? `${diag.firestore.ok ? 'OK' : 'FAIL'} (${diag.firestore.label}: ${redactSensitiveText(diag.firestore.detail)})`
    : 'Not run in this session';
  const rtdbTestLine = diag?.rtdb
    ? `${diag.rtdb.ok ? 'OK' : 'FAIL'} (${diag.rtdb.label}: ${redactSensitiveText(diag.rtdb.detail)})`
    : 'Not run in this session';

  // --- Section 4: 12-Asset Load Table ---
  const assetRows = collect12AssetLoadTable(merged.assetLoader || null);
  const assetTableLines = [
    '| # | Asset File (`./assets/Image/`) | Status | Dimensions |',
    '|---|--------------------------------|--------|------------|',
    ...assetRows.map(
      (r, idx) => `| ${idx + 1} | \`${r.file}\` | **${r.status}** | ${r.dimensions} |`
    ),
  ];

  // --- Section 5: Recent Errors & Warnings (Max 80) ---
  const events = getDiagnosticEvents();
  const formattedEvents =
    events.length > 0
      ? events
          .map((e) => {
            const codePart = e.code ? ` (${e.code})` : '';
            return `[${e.timestamp}] [${e.level}] [${e.category}]${codePart} ${redactSensitiveText(e.message)}`;
          })
          .join('\n')
      : 'No runtime errors captured.';

  const lines = [
    '# Arcane Royale — Diagnostic & Error Log Report',
    `Generated: \`${nowIso}\``,
    '',
    '## 1. Build & Sync Snapshot',
    `- **Location URL**: \`${locationHref}\``,
    `- **Local Build ID**: \`${localBuildId}\``,
    `- **Live GitHub Pages Build ID**: \`${liveBuildId}\``,
    `- **Sync Status**: **${syncStatus}**`,
    `- **Environment Mode (\`import.meta.env.MODE\`)**: \`${buildMode}\``,
    `- **Runtime Mode**: **${fbMode}**`,
    `- **DEV_DEMO_ENABLED**: \`${devDemoEnabled}\``,
    '',
    '## 2. Device & Match FPS Telemetry',
    `- **Viewport**: \`${vw}x${vh}\` (${orientation})`,
    `- **Device Pixel Ratio**: \`${dpr}\``,
    `- **Active Renderer**: **${rendererName}** (\`${rendererModeTag}\`)`,
    `- **GPU Renderer String**: \`${gpuRenderer}\``,
    `- **Active Graphics Quality**: \`${graphicsQuality}\``,
    `- **30 FPS Battery Saver**: \`${batterySaver30 ? 'ON' : 'OFF'}\``,
    `- **Active Canvas Scale**: \`${canvasScale}x\``,
    `- **Web Audio State & Latency**: \`${audioState}\` (${audioLatencyMs})`,
    `- **Latest Measured FPS & Breakdown**: \`${currentFps} FPS · ${rendererModeTag}${dcSegment} · S:${Math.round(Number(simMs))} D:${Math.round(Number(drawMs))} H:${Math.round(Number(hudMs))}\` (avg \`${avgFrameTimeMs}ms\`)`,
    `- **Active Sprite Pool Counts**: \`${poolSummary}\``,
    '',
    '## 3. Firebase & Auth Diagnostics',
    `- **Firebase Mode**: **${fbMode}**`,
    `- **Project ID / Auth Domain**: \`${projectId}\` / \`${authDomain}\` (Key: \`${apiKeyMasked}\`)`,
    `- **Sign-In Provider**: \`${provider}\``,
    `- **Redacted UID / Email**: \`${redactedUidStr}\` / \`${redactedEmailStr}\``,
    `- **App Check Status**: **${appCheckStatus}**`,
    `- **Last Auth Error Code**: \`${lastAuthErrCode}\` (${lastAuthErrMsg})`,
    `- **Test Live — Auth**: ${authTestLine}`,
    `- **Test Live — Firestore**: ${fsTestLine}`,
    `- **Test Live — RTDB**: ${rtdbTestLine}`,
    '',
    '## 4. 10-Asset Load Table',
    ...assetTableLines,
    '',
    '## 5. Recent Errors & Warnings (Max 80)',
    '```text',
    formattedEvents,
    '```',
    '',
  ];

  return lines.join('\n');
}

export function formatDebugLogFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `arcane-royale-log-${yyyy}-${mm}-${dd}-${hh}${min}.md`;
}

/**
 * 1-tap Copy (.md) with navigator.clipboard.writeText and automatic
 * hidden <textarea> + document.execCommand('copy') fallback for Android Chrome.
 */
export async function copyDebugMarkdownReport(overrides = {}) {
  const md = generateDebugMarkdownReport(overrides);
  let copied = false;

  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(md);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied && typeof document !== 'undefined' && document.body) {
    try {
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, md.length);
      copied = Boolean(document.execCommand && document.execCommand('copy'));
      document.body.removeChild(ta);
    } catch {
      copied = false;
    }
  }

  return { ok: copied, markdown: md };
}

/**
 * 1-tap Download (.md) using Blob('text/markdown;charset=utf-8') and <a download="arcane-royale-log-YYYY-MM-DD-HHmm.md">,
 * revoking the Object URL after 5 seconds.
 */
export function downloadDebugMarkdownReport(overrides = {}) {
  const md = generateDebugMarkdownReport(overrides);
  const filename = formatDebugLogFilename(new Date());

  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof Blob === 'undefined') {
    return { ok: false, filename, markdown: md };
  }

  try {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors
      }
    }, 5000);
    return { ok: true, filename, markdown: md };
  } catch (err) {
    recordDiagnosticEvent('export', err, 'export/download-failed', 'WARN');
    return { ok: false, filename, markdown: md };
  }
}

// Initialize once on module load
initDiagnosticCollector();

if (typeof window !== 'undefined') {
  window.__AR_DEBUG_REPORT__ = {
    MAX_DIAGNOSTIC_ENTRIES,
    REQUIRED_12_IMAGE_ASSETS,
    recordDiagnosticEvent,
    getDiagnosticEvents,
    clearDiagnosticEvents,
    redactSensitiveText,
    redactEmail,
    redactUid,
    redactApiKey,
    registerKnownUid,
    setLastDiagnosticsSnapshot,
    setLastSyncSnapshot,
    collect12AssetLoadTable,
    generateDebugMarkdownReport,
    copyDebugMarkdownReport,
    downloadDebugMarkdownReport,
    formatDebugLogFilename,
  };
}
