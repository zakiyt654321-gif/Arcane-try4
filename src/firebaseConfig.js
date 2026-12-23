import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import { getAuth } from 'firebase/auth';
import { initializeFirestore, getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import { getDatabase, ref as rtdbRef, onValue, off } from 'firebase/database';
import appletConfig from '../firebase-applet-config.json';
import {
  recordDiagnosticEvent,
  registerKnownUid,
  setLastDiagnosticsSnapshot,
} from './debugReport.js';

const viteEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};

const PLACEHOLDER_RE = /your_|placeholder|remixed-project-id|xxxx|replace_me|^none$|^null$|^undefined$|^false$/i;

function pickConfigValue(primary, fallback = '') {
  const p = String(primary ?? '').trim();
  if (p && !PLACEHOLDER_RE.test(p)) return p;
  return String(fallback ?? '').trim();
}

/**
 * Public client-side Firebase Web App identifiers for Arcane Royale.
 * Used as a guaranteed fallback whenever build-time VITE_FIREBASE_* env vars
 * are missing or blank on GitHub Pages so live builds never drop into Local Sandbox Mode.
 */
export const PUBLIC_ARCANE_FIREBASE_FALLBACK = Object.freeze({
  apiKey: appletConfig.apiKey || 'AIzaSyBNfAOgYs6_Zzlv_e_EPMy8Y4C6dtDU7Qk',
  authDomain: appletConfig.authDomain || 'plexiform-forcaster-801dl.firebaseapp.com',
  databaseURL: appletConfig.databaseURL || '',
  projectId: appletConfig.projectId || 'plexiform-forcaster-801dl',
  storageBucket: appletConfig.storageBucket || 'plexiform-forcaster-801dl.firebasestorage.app',
  messagingSenderId: appletConfig.messagingSenderId || '611885539148',
  appId: appletConfig.appId || '1:611885539148:web:71a15335a78a706e0ff9e9',
  firestoreDatabaseId:
    appletConfig.firestoreDatabaseId ||
    'ai-studio-remixarcaneroyal-c5c90971-ecdb-477e-85dc-4d04cd313b2e',
});

export const DEFAULT_LIVE_FIREBASE_CONFIG = PUBLIC_ARCANE_FIREBASE_FALLBACK;

/**
 * Resolves Firebase web configuration by reading VITE_FIREBASE_* first
 * and falling back to PUBLIC_ARCANE_FIREBASE_FALLBACK whenever any env var is missing or blank.
 */
export function resolveFirebaseConfig(env = viteEnv, fallback = DEFAULT_LIVE_FIREBASE_CONFIG) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const projectId = pickConfigValue(safeEnv.VITE_FIREBASE_PROJECT_ID, fallback.projectId);
  const hasCustomProjectOverride = Boolean(
    projectId && fallback.projectId && projectId !== fallback.projectId
  );
  return {
    apiKey: pickConfigValue(safeEnv.VITE_FIREBASE_API_KEY, fallback.apiKey),
    authDomain: pickConfigValue(safeEnv.VITE_FIREBASE_AUTH_DOMAIN, fallback.authDomain),
    databaseURL: pickConfigValue(safeEnv.VITE_FIREBASE_DATABASE_URL, fallback.databaseURL),
    projectId,
    storageBucket: pickConfigValue(safeEnv.VITE_FIREBASE_STORAGE_BUCKET, fallback.storageBucket),
    messagingSenderId: pickConfigValue(
      safeEnv.VITE_FIREBASE_MESSAGING_SENDER_ID,
      fallback.messagingSenderId
    ),
    appId: pickConfigValue(safeEnv.VITE_FIREBASE_APP_ID, fallback.appId),
    firestoreDatabaseId:
      pickConfigValue(safeEnv.VITE_FIREBASE_DATABASE_ID, '') ||
      (hasCustomProjectOverride ? '(default)' : fallback.firestoreDatabaseId || '(default)'),
  };
}

export const FIREBASE_CONFIG = resolveFirebaseConfig(viteEnv, DEFAULT_LIVE_FIREBASE_CONFIG);

export const SIM_CHANNEL_NAME = 'arcane_royale_sim';
/**
 * Master reversible switch for offline-first Local Sandbox Mode.
 * Flip to `false` to re-enable live Firebase Auth, Cloud Firestore, and RTDB without restoring deleted files.
 */
export const LOCAL_SANDBOX_MODE = true;
export const DEV_DEMO_ENABLED = LOCAL_SANDBOX_MODE ? true : true;

export const SANDBOX_STORAGE_KEYS = Object.freeze({
  users: 'arcane_sandbox_users_v1',
  session: 'arcane_sandbox_session_v1',
  friendCodes: 'arcane_sandbox_friendcodes_v1',
  friends: 'arcane_sandbox_friends_v1',
  requests: 'arcane_sandbox_requests_v1',
  presence: 'arcane_sandbox_presence_v1',
  squads: 'arcane_sandbox_squads_v1',
  invites: 'arcane_sandbox_invites_v1',
  matches: 'arcane_sandbox_matches_v1',
});

export const CLOUD_CACHE_STORAGE_KEYS = Object.freeze({
  profile: 'arcane_cloud_cache_profile_v1',
  meta: 'arcane_cloud_cache_meta_v1',
});

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function isFirebaseConfigured(cfg = FIREBASE_CONFIG) {
  if (!cfg || typeof cfg !== 'object') return false;
  const apiKey = String(cfg.apiKey || '').trim();
  const projectId = String(cfg.projectId || '').trim();
  const appId = String(cfg.appId || '').trim();
  if (!apiKey || !projectId || !appId) return false;
  if (PLACEHOLDER_RE.test(apiKey) || PLACEHOLDER_RE.test(projectId) || PLACEHOLDER_RE.test(appId)) {
    return false;
  }
  return true;
}

export function isRtdbConfigured(cfg = FIREBASE_CONFIG) {
  if (LOCAL_SANDBOX_MODE) return false;
  if (!isFirebaseConfigured(cfg)) return false;
  const url = String(cfg.databaseURL || '').trim();
  if (!url || PLACEHOLDER_RE.test(url)) return false;
  return /^https:\/\/[a-z0-9.-]+(firebaseio\.com|firebasedatabase\.app)\/?$/i.test(url);
}

export function isSandboxMode(cfg = FIREBASE_CONFIG) {
  if (LOCAL_SANDBOX_MODE) return true;
  return !isFirebaseConfigured(cfg);
}

export function isSimBroadcastEnabled(cfg = FIREBASE_CONFIG) {
  if (LOCAL_SANDBOX_MODE) return true;
  return !isFirebaseConfigured(cfg);
}

/**
 * Validates whether a reCAPTCHA v3 site key is a real non-empty key (length > 20 and not a placeholder).
 */
export function isValidRecaptchaSiteKey(rawKey) {
  const key = String(rawKey ?? '').trim();
  if (key.length <= 20) return false;
  if (PLACEHOLDER_RE.test(key)) return false;
  return true;
}

let appCheckStatus = { configured: false, status: 'Skipped', instance: null };

export function getAppCheckStatus() {
  return appCheckStatus;
}

/**
 * Initializes Firebase App Check ONLY when VITE_RECAPTCHA_SITE_KEY / RECAPTCHA_V3_SITE_KEY
 * is a real non-empty key (length > 20 and not a placeholder) and window is defined.
 * Otherwise skips App Check cleanly without throwing or blocking Firebase Auth.
 */
export function initSafeAppCheck(
  app,
  rawSiteKey = viteEnv.VITE_RECAPTCHA_SITE_KEY ||
    viteEnv.RECAPTCHA_V3_SITE_KEY ||
    appletConfig.recaptchaSiteKey ||
    '',
  hasWindow = typeof window !== 'undefined'
) {
  const cleanKey = String(rawSiteKey ?? '').trim();
  if (!hasWindow || !app || !isValidRecaptchaSiteKey(cleanKey)) {
    appCheckStatus = { configured: false, status: 'Skipped', instance: null };
    return appCheckStatus;
  }
  try {
    const instance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(cleanKey),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckStatus = { configured: true, status: 'Configured', instance };
    return appCheckStatus;
  } catch (err) {
    recordDiagnosticEvent(
      'app-check',
      `App Check initialization skipped: ${err instanceof Error ? err.message : String(err)}`,
      err?.code || 'app-check/skipped',
      'WARN'
    );
    appCheckStatus = { configured: false, status: 'Skipped', instance: null };
    return appCheckStatus;
  }
}

let cachedServices = null;

function buildAppInitConfig(cfg) {
  const initCfg = {
    apiKey: cfg.apiKey,
    authDomain: cfg.authDomain,
    projectId: cfg.projectId,
    storageBucket: cfg.storageBucket,
    messagingSenderId: cfg.messagingSenderId,
    appId: cfg.appId,
  };
  if (isRtdbConfigured(cfg)) {
    initCfg.databaseURL = cfg.databaseURL;
  }
  return initCfg;
}

function createFirestoreInstance(app, databaseId) {
  // Auto-detect long-polling so normal browsers use fast WebChannel streaming
  // (~150ms) while restricted WebViews/proxies still fall back seamlessly.
  const firestoreSettings =
    typeof window !== 'undefined' ? { experimentalAutoDetectLongPolling: true } : {};
  try {
    return databaseId
      ? initializeFirestore(app, firestoreSettings, databaseId)
      : initializeFirestore(app, firestoreSettings);
  } catch (initErr) {
    recordDiagnosticEvent(
      'firestore',
      `initializeFirestore fallback to getFirestore: ${initErr?.message || String(initErr)}`,
      initErr?.code || 'firestore/init-fallback',
      'WARN'
    );
    console.warn('[FirebaseConfig] initializeFirestore fallback to getFirestore:', {
      code: initErr?.code || 'firestore-init-fallback',
      message: initErr?.message || String(initErr),
      databaseId: databaseId || '(default)',
    });
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
}

export function getFirebaseServices() {
  if (LOCAL_SANDBOX_MODE) {
    if (!cachedServices) {
      cachedServices = {
        app: null,
        auth: null,
        db: null,
        rtdb: null,
        appCheck: null,
        appCheckConfigured: false,
        liveFirestore: false,
        liveRtdb: false,
        sandboxMode: true,
      };
    }
    return cachedServices;
  }
  if (cachedServices) return cachedServices;
  if (!isFirebaseConfigured(FIREBASE_CONFIG)) {
    recordDiagnosticEvent(
      'firebase',
      'Firebase config missing or placeholder; running in Local Sandbox Mode.',
      'firebase/sandbox-fallback',
      'WARN'
    );
    console.warn('[FirebaseConfig] Firebase config missing or placeholder; running in Local Sandbox Mode.', {
      projectId: FIREBASE_CONFIG.projectId || null,
      authDomain: FIREBASE_CONFIG.authDomain || null,
    });
    cachedServices = {
      app: null,
      auth: null,
      db: null,
      rtdb: null,
      appCheck: null,
      appCheckConfigured: false,
      liveFirestore: false,
      liveRtdb: false,
    };
    return cachedServices;
  }
  try {
    const app = getApps().length ? getApp() : initializeApp(buildAppInitConfig(FIREBASE_CONFIG));
    const ac = initSafeAppCheck(app);
    const auth = getAuth(app);
    const databaseId =
      FIREBASE_CONFIG.firestoreDatabaseId && FIREBASE_CONFIG.firestoreDatabaseId !== '(default)'
        ? FIREBASE_CONFIG.firestoreDatabaseId
        : undefined;
    const db = createFirestoreInstance(app, databaseId);
    let rtdb = null;
    if (isRtdbConfigured(FIREBASE_CONFIG)) {
      try {
        rtdb = getDatabase(app, FIREBASE_CONFIG.databaseURL);
      } catch (rtdbErr) {
        recordDiagnosticEvent(
          'rtdb',
          `Realtime Database initialization skipped: ${rtdbErr?.message || String(rtdbErr)}`,
          rtdbErr?.code || 'rtdb/init-error',
          'WARN'
        );
        console.warn('[FirebaseConfig] Realtime Database initialization skipped:', {
          code: rtdbErr?.code || 'rtdb-init-error',
          message: rtdbErr?.message || String(rtdbErr),
        });
        rtdb = null;
      }
    }
    cachedServices = {
      app,
      auth,
      db,
      rtdb,
      appCheck: ac.instance,
      appCheckConfigured: ac.configured,
      liveFirestore: Boolean(db),
      liveRtdb: Boolean(rtdb),
    };
    return cachedServices;
  } catch (err) {
    recordDiagnosticEvent(
      'firebase',
      `Firebase client initialization failed: ${err?.message || String(err)}`,
      err?.code || 'firebase/init-error',
      'ERROR'
    );
    console.error('[FirebaseConfig] Firebase client initialization failed:', {
      code: err?.code || 'firebase-init-error',
      message: err?.message || String(err),
      projectId: FIREBASE_CONFIG.projectId,
      authDomain: FIREBASE_CONFIG.authDomain,
      firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId,
    });
    cachedServices = {
      app: null,
      auth: null,
      db: null,
      rtdb: null,
      appCheck: null,
      appCheckConfigured: false,
      liveFirestore: false,
      liveRtdb: false,
    };
    return cachedServices;
  }
}

function withTimeout(promise, ms, timeoutMessage = 'timeout') {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(timeoutMessage)), ms)),
  ]);
}

let connectionCheckPromise = null;

export async function testFirestoreConnection() {
  if (LOCAL_SANDBOX_MODE) return false;
  const { db } = getFirebaseServices();
  if (!db) return false;
  if (connectionCheckPromise) return connectionCheckPromise;
  connectionCheckPromise = (async () => {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      console.info('[FirebaseConfig] Cloud Firestore connection verified.', {
        projectId: FIREBASE_CONFIG.projectId,
        firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId,
      });
      return true;
    } catch (error) {
      const code = String(error?.code || '');
      const message = error instanceof Error ? error.message : String(error);
      if (code === 'permission-denied' || code === 'not-found') {
        console.info('[FirebaseConfig] Cloud Firestore backend reachable (security rules active).', {
          code,
          projectId: FIREBASE_CONFIG.projectId,
          firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId,
        });
        return true;
      }
      if (error instanceof Error && message.includes('the client is offline')) {
        recordDiagnosticEvent('firestore', 'Please check your Firebase configuration (client offline).', code || 'firestore/offline', 'ERROR');
        console.error('Please check your Firebase configuration.');
      } else {
        recordDiagnosticEvent('firestore', `Cloud Firestore startup probe warning: ${message}`, code || 'firestore/connection-warning', 'WARN');
        console.warn('[FirebaseConfig] Cloud Firestore startup probe did not complete cleanly:', {
          code: code || 'connection-warning',
          message,
          projectId: FIREBASE_CONFIG.projectId,
          firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId,
        });
      }
      return false;
    } finally {
      connectionCheckPromise = null;
    }
  })();
  return connectionCheckPromise;
}

/**
 * Live Diagnostics Helper for Settings -> Save Data.
 * Tests Auth, Firestore, and Realtime Database live with bounded timeouts
 * so the player sees clear green/red status pills and exact Firebase Console fixes.
 */
export async function runFirebaseDiagnostics() {
  const domain = typeof window !== 'undefined' && window.location ? window.location.hostname : 'localhost';
  if (LOCAL_SANDBOX_MODE) {
    const diagResult = {
      sandboxMode: true,
      localSandboxMode: true,
      projectId: 'local-sandbox',
      authDomain: domain,
      databaseURL: '',
      domain,
      signedIn: true,
      uid: 'sandbox_player',
      appCheckConfigured: false,
      auth: {
        ok: true,
        label: 'Sandbox Ready',
        detail: 'Running in instant Local Sandbox Mode (Firebase Auth dormant).',
      },
      firestore: {
        ok: true,
        label: 'Local Save',
        detail: 'Progress, unlocks, upgrades, and HUD layouts save instantly to localStorage.',
      },
      rtdb: {
        ok: true,
        label: 'Local Sim',
        detail: '50-fighter Arena runs offline with zero network calls.',
      },
      allOk: true,
      checkedAt: Date.now(),
    };
    setLastDiagnosticsSnapshot(diagResult);
    return diagResult;
  }
  const { auth, db, rtdb, appCheckConfigured } = getFirebaseServices();
  const currentUser = auth?.currentUser || null;
  if (currentUser?.uid) registerKnownUid(currentUser.uid);

  // 1. Auth Check
  const authResult = auth
    ? {
        ok: true,
        label: currentUser
          ? currentUser.isAnonymous
            ? 'Guest Signed In'
            : 'Signed In'
          : 'Ready',
        detail: currentUser
          ? `Authenticated (${currentUser.isAnonymous ? 'Anonymous' : (currentUser.email || 'Google')}) on ${domain}.`
          : `Auth SDK live for ${FIREBASE_CONFIG.projectId} (${domain}). Sign in to verify cloud profile sync.`,
      }
    : {
        ok: false,
        label: 'Not Ready',
        detail: 'Firebase Auth failed to initialize. Check your Firebase web config.',
      };

  // 2 & 3. Run Cloud Firestore and Realtime Database probes in parallel
  const checkFirestore = async () => {
    if (!db) {
      return { ok: false, label: 'Offline', detail: 'Firestore not initialized.' };
    }
    try {
      const probeRef = currentUser ? doc(db, 'users', currentUser.uid) : doc(db, 'test', 'connection');
      await withTimeout(getDocFromServer(probeRef), 10000, 'firestore-timeout');
      return {
        ok: true,
        label: 'Connected',
        detail: currentUser
          ? 'Cloud Firestore read succeeded for your profile.'
          : 'Cloud Firestore backend reachable.',
      };
    } catch (err) {
      const code = String(err?.code || '');
      const msg = String(err?.message || '');
      if (code === 'not-found') {
        return {
          ok: true,
          label: 'Connected',
          detail: 'Cloud Firestore reachable (profile document will auto-create on sign-in).',
        };
      }
      if (code === 'permission-denied') {
        if (!currentUser) {
          return {
            ok: true,
            label: 'Reachable',
            detail: 'Cloud Firestore is online and enforcing security rules (sign in to sync).',
          };
        }
        recordDiagnosticEvent('firestore', 'Firestore permission-denied during live check.', 'firestore/permission-denied', 'ERROR');
        return {
          ok: false,
          label: 'Rules Blocked',
          detail: 'Firestore permission-denied. Tap "Copy firestore.rules" and publish it in Firebase Console → Firestore → Rules.',
        };
      }
      if (msg === 'firestore-timeout' || msg.includes('offline') || code === 'unavailable') {
        recordDiagnosticEvent('firestore', `Firestore timed out or offline: ${msg}`, code || 'firestore/unavailable', 'WARN');
        return {
          ok: false,
          label: 'Offline',
          detail: 'Firestore timed out. Make sure Cloud Firestore database is created in Firebase Console.',
        };
      }
      recordDiagnosticEvent('firestore', `Firestore check failed: ${msg || code}`, code || 'firestore/error', 'ERROR');
      return {
        ok: false,
        label: 'Error',
        detail: `Firestore check failed (${code || msg || 'unknown'}).`,
      };
    }
  };

  const checkRtdb = async () => {
    if (!rtdb) {
      return {
        ok: true,
        label: 'Sim Ready',
        detail: 'Auth & Cloud Firestore are live. Squad rooms run in instant local/sim mode (set optional VITE_FIREBASE_DATABASE_URL for cross-device RTDB).',
      };
    }
    return new Promise((resolve) => {
      let settled = false;
      const connRef = rtdbRef(rtdb, '.info/connected');
      const finish = (res) => {
        if (settled) return;
        settled = true;
        try {
          off(connRef, 'value', handler);
        } catch {}
        clearTimeout(timer);
        resolve(res);
      };
      const handler = (snap) => {
        if (snap.val() === true) {
          finish({
            ok: true,
            label: 'Connected',
            detail: `Realtime Database live (${FIREBASE_CONFIG.databaseURL}).`,
          });
        }
      };
      const timer = setTimeout(() => {
        recordDiagnosticEvent('rtdb', 'Realtime Database probe timed out after 3.5s.', 'rtdb/timeout', 'WARN');
        finish({
          ok: false,
          label: 'Offline',
          detail: 'Realtime Database did not connect. Enable Realtime Database in Firebase Console and publish database.rules.json.',
        });
      }, 3500);
      try {
        onValue(connRef, handler, (err) => {
          recordDiagnosticEvent('rtdb', `RTDB probe error: ${err?.message || String(err)}`, err?.code || 'rtdb/error', 'ERROR');
          finish({
            ok: false,
            label: 'Error',
            detail: `RTDB error: ${err?.message || 'check database.rules.json'}`,
          });
        });
      } catch (err) {
        recordDiagnosticEvent('rtdb', `RTDB init error: ${err instanceof Error ? err.message : String(err)}`, 'rtdb/init-error', 'ERROR');
        finish({
          ok: false,
          label: 'Error',
          detail: `RTDB init error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    });
  };

  const [firestoreResult, rtdbResult] = await Promise.all([checkFirestore(), checkRtdb()]);

  const diagResult = {
    projectId: FIREBASE_CONFIG.projectId,
    authDomain: FIREBASE_CONFIG.authDomain,
    databaseURL: FIREBASE_CONFIG.databaseURL,
    domain,
    signedIn: Boolean(currentUser),
    uid: currentUser?.uid || null,
    appCheckConfigured: Boolean(appCheckConfigured),
    auth: authResult,
    firestore: firestoreResult,
    rtdb: rtdbResult,
    allOk: Boolean(authResult.ok && firestoreResult.ok && rtdbResult.ok),
    checkedAt: Date.now(),
  };
  setLastDiagnosticsSnapshot(diagResult);
  return diagResult;
}

export function handleFirestoreError(error, operationType, path) {
  const { auth } = getFirebaseServices();
  const user = auth?.currentUser || null;
  if (user?.uid) registerKnownUid(user.uid);
  const code = String(error?.code || 'firestore/error');
  const errMsg = error instanceof Error ? error.message : String(error);
  recordDiagnosticEvent('firestore', `${operationType} ${path}: ${errMsg}`, code, 'ERROR');
  const errInfo = {
    error: errMsg,
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
