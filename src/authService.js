import {
  setPersistence,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInAnonymously,
  linkWithCredential,
  EmailAuthProvider,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
  updateProfile,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import {
  FIREBASE_CONFIG,
  LOCAL_SANDBOX_MODE,
  getFirebaseServices,
  isFirebaseConfigured,
  isRtdbConfigured,
  isSandboxMode,
  isSimBroadcastEnabled,
  SIM_CHANNEL_NAME,
  SANDBOX_STORAGE_KEYS,
  CLOUD_CACHE_STORAGE_KEYS,
  OperationType,
  handleFirestoreError,
  testFirestoreConnection,
} from './firebaseConfig.js';
import { recordDiagnosticEvent, registerKnownUid } from './debugReport.js';

export const AUTH_SAFETY_TIMEOUT_MS = 15000;

// Excludes visually confusing characters 0, O, 1, I
export const FRIEND_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SIM_USERS_KEY = SANDBOX_STORAGE_KEYS.users;
const SIM_SESSION_KEY = SANDBOX_STORAGE_KEYS.session;
const SIM_CODES_KEY = SANDBOX_STORAGE_KEYS.friendCodes;
const RESERVED_NAME_PREFIX_RE = /^(admin|system|warbrite|dev)/i;

export function generateFriendCode(rng = Math.random) {
  let code = '';
  for (let i = 0; i < 4; i++) {
    const idx = Math.floor(rng() * FRIEND_CODE_ALPHABET.length) % FRIEND_CODE_ALPHABET.length;
    code += FRIEND_CODE_ALPHABET[idx];
  }
  return `ARC-${code}`;
}

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return ch;
    }
  });
}

export function validateChampionName(raw) {
  const trimmed = String(raw || '').trim();
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_]/g, '');
  if (!/^[a-zA-Z0-9_]{3,12}$/.test(trimmed) || cleaned.length < 3 || cleaned.length > 12) {
    return { valid: false, cleaned: cleaned.slice(0, 12), error: 'Champion Name must be 3–12 letters, numbers, or underscores.' };
  }
  if (RESERVED_NAME_PREFIX_RE.test(cleaned)) {
    return { valid: false, cleaned: cleaned.slice(0, 12), error: 'That name prefix is reserved (Admin, System, Warbrite, Dev).' };
  }
  return { valid: true, cleaned, error: null };
}

export function sanitizeChampionId(raw) {
  if (raw === 'TIDECALLER' || raw === 'MAGE') return 'TIDECALLER';
  if (raw === 'SHADOW' || raw === 'ASSASSIN') return 'SHADOW';
  return 'BERSERKER';
}

export function sanitizeUnlockedChampions(raw) {
  const list = Array.isArray(raw) ? raw.map(sanitizeChampionId) : [];
  const unique = Array.from(new Set(list));
  if (!unique.includes('BERSERKER')) unique.unshift('BERSERKER');
  return unique.slice(0, 5);
}

const FRIEND_CODE_RE = /^ARC-[A-HJ-NP-Z2-9]{4}$/;
const ALLOWED_AUTH_PROVIDERS = new Set(['password', 'google', 'anonymous']);
const ALLOWED_STAT_KEYS = new Set(['PWR', 'FOC', 'AGI', 'VIT', 'maxHealth', 'movementSpeed', 'attackPower']);
export const ALLOWED_USER_PROFILE_KEYS = Object.freeze([
  'uid',
  'displayName',
  'displayNameLower',
  'friendCode',
  'authProvider',
  'isPublic',
  'level',
  'xp',
  'coins',
  'crystals',
  'gems',
  'unlockedChampions',
  'selectedChampion',
  'unlockedRunes',
  'equippedRune',
  'unlockedTrails',
  'equippedTrail',
  'statTiers',
  'careerStats',
  'hudLayouts',
  'createdAtMs',
  'updatedAtMs',
]);

const EXPECTED_USER_AUTH_ERROR_CODES = new Set([
  'auth/invalid-credential',
  'auth/invalid-login-credentials',
  'auth/wrong-password',
  'auth/user-not-found',
  'auth/invalid-email',
  'auth/weak-password',
  'auth/email-already-in-use',
  'auth/credential-already-in-use',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/invalid-display-name',
  'auth/password-mismatch',
  'auth/too-many-requests',
]);

export function isExpectedUserAuthError(code) {
  return EXPECTED_USER_AUTH_ERROR_CODES.has(String(code || '').toLowerCase());
}

function clampInt(val, min, max, fallback = min) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function sanitizeDisplayName(raw, uid = '') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 12);
  const check = validateChampionName(cleaned);
  if (check.valid) return check.cleaned;
  const suffix = String(uid || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-4)
    .toUpperCase()
    .padEnd(4, 'X');
  return `Arcane_${suffix}`;
}

export function sanitizeStatTiers(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (!ALLOWED_STAT_KEYS.has(key)) continue;
      out[key] = clampInt(raw[key], 0, 25, 0);
    }
  }
  if (Object.keys(out).length === 0) {
    return { maxHealth: 0, movementSpeed: 0, attackPower: 0 };
  }
  return out;
}

function sanitizeStringList(raw, maxLen, fallback = []) {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 32);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxLen) break;
  }
  return out.length > 0 ? out : [...fallback];
}

function sanitizeHudLayouts(raw, fallbackPortrait = null, fallbackLandscape = null) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const portrait =
    src.portrait && typeof src.portrait === 'object' && !Array.isArray(src.portrait)
      ? src.portrait
      : fallbackPortrait && typeof fallbackPortrait === 'object' && !Array.isArray(fallbackPortrait)
        ? fallbackPortrait
        : null;
  const landscape =
    src.landscape && typeof src.landscape === 'object' && !Array.isArray(src.landscape)
      ? src.landscape
      : fallbackLandscape && typeof fallbackLandscape === 'object' && !Array.isArray(fallbackLandscape)
        ? fallbackLandscape
        : null;
  return { portrait, landscape };
}

export function sanitizeUserProfileForFirestore(profile, uid, fallbackProvider = 'password') {
  const src = profile && typeof profile === 'object' ? profile : {};
  const safeUid = String(uid || src.uid || '').trim();
  const safeName = sanitizeDisplayName(src.displayName || src.playerName, safeUid);
  const rawCode = String(src.friendCode || '').trim().toUpperCase();
  const safeFriendCode = FRIEND_CODE_RE.test(rawCode) ? rawCode : generateFriendCode();
  const rawProvider = String(src.authProvider || fallbackProvider || 'password');
  const safeProvider = ALLOWED_AUTH_PROVIDERS.has(rawProvider) ? rawProvider : 'password';
  const now = Date.now();
  const createdAtMs = clampInt(src.createdAtMs ?? now, 0, Number.MAX_SAFE_INTEGER, now);
  const updatedAtMs = clampInt(src.updatedAtMs ?? now, 0, Number.MAX_SAFE_INTEGER, now);
  const rawStats = src.careerStats && typeof src.careerStats === 'object' ? src.careerStats : {};
  const equippedRune =
    typeof src.equippedRune === 'string' && src.equippedRune.trim()
      ? src.equippedRune.trim().slice(0, 32)
      : null;
  const equippedTrail =
    typeof src.equippedTrail === 'string' && src.equippedTrail.trim()
      ? src.equippedTrail.trim().slice(0, 32)
      : 'DEFAULT';

  return {
    uid: safeUid,
    displayName: safeName,
    displayNameLower: safeName.toLowerCase(),
    friendCode: safeFriendCode,
    authProvider: safeProvider,
    isPublic: src.isPublic !== false,
    level: clampInt(src.level, 1, 100, 1),
    xp: clampInt(src.xp, 0, 10000000, 0),
    coins: clampInt(src.coins ?? src.gold, 0, 999999999, 0),
    crystals: clampInt(src.crystals ?? src.astralCrystals, 0, 999999999, 0),
    gems: clampInt(src.gems, 0, 999999999, 0),
    unlockedChampions: sanitizeUnlockedChampions(src.unlockedChampions || src.unlockedFighters),
    selectedChampion: sanitizeChampionId(src.selectedChampion || src.selectedFighter),
    unlockedRunes: sanitizeStringList(src.unlockedRunes, 12, []),
    equippedRune,
    unlockedTrails: sanitizeStringList(src.unlockedTrails, 12, ['DEFAULT']),
    equippedTrail,
    statTiers: sanitizeStatTiers(src.statTiers),
    careerStats: {
      wins: clampInt(rawStats.wins ?? src.wins, 0, 1000000, 0),
      elims: clampInt(rawStats.elims ?? src.eliminations, 0, 5000000, 0),
      matches: clampInt(rawStats.matches ?? src.matches, 0, 1000000, 0),
      damageDealt: clampInt(rawStats.damageDealt, 0, 999999999, 0),
      revives: clampInt(rawStats.revives, 0, 1000000, 0),
      top10: clampInt(rawStats.top10, 0, 1000000, 0),
    },
    hudLayouts: sanitizeHudLayouts(src.hudLayouts, src.hudLayoutPortrait, src.hudLayoutLandscape),
    createdAtMs,
    updatedAtMs,
  };
}

function isFirestoreTimestamp(val) {
  return Boolean(
    val &&
      typeof val === 'object' &&
      (typeof val.toMillis === 'function' ||
        (typeof val.seconds === 'number' && typeof val.nanoseconds === 'number'))
  );
}

function hasCleanFirestoreUserSchema(remote, expectedUid = '') {
  if (!remote || typeof remote !== 'object') return false;
  const allowedWithTimestamps = new Set([...ALLOWED_USER_PROFILE_KEYS, 'createdAt', 'updatedAt']);
  const requiredKeys = [
    'uid',
    'displayName',
    'displayNameLower',
    'friendCode',
    'authProvider',
    'isPublic',
    'level',
    'xp',
    'coins',
    'crystals',
    'gems',
    'unlockedChampions',
    'selectedChampion',
    'careerStats',
    'createdAt',
    'updatedAt',
  ];
  for (const key of Object.keys(remote)) {
    if (!allowedWithTimestamps.has(key)) return false;
  }
  for (const req of requiredKeys) {
    if (!(req in remote)) return false;
  }
  if (expectedUid && remote.uid !== expectedUid) return false;
  if (!validateChampionName(remote.displayName).valid) return false;
  if (typeof remote.displayNameLower !== 'string' || !validateChampionName(remote.displayNameLower).valid || remote.displayNameLower !== remote.displayNameLower.toLowerCase()) return false;
  if (!FRIEND_CODE_RE.test(String(remote.friendCode || ''))) return false;
  if (!ALLOWED_AUTH_PROVIDERS.has(String(remote.authProvider || ''))) return false;
  if (typeof remote.isPublic !== 'boolean') return false;
  if (!Array.isArray(remote.unlockedChampions) || remote.unlockedChampions.length < 1 || remote.unlockedChampions.length > 5) return false;
  if (!['BERSERKER', 'TIDECALLER', 'SHADOW'].includes(remote.selectedChampion)) return false;
  if (!remote.careerStats || typeof remote.careerStats !== 'object' || Array.isArray(remote.careerStats)) return false;
  if (!isFirestoreTimestamp(remote.createdAt)) return false;
  if (!isFirestoreTimestamp(remote.updatedAt)) return false;
  if ('createdAtMs' in remote && (typeof remote.createdAtMs !== 'number' || !Number.isFinite(remote.createdAtMs) || remote.createdAtMs < 0)) return false;
  return true;
}

export function mergeProfileConflict(localProfile, remoteProfile) {
  if (!remoteProfile || typeof remoteProfile !== 'object') return { ...localProfile };
  if (!localProfile || typeof localProfile !== 'object') return { ...remoteProfile };

  const localUpdated = Number(localProfile.updatedAtMs || 0);
  const remoteUpdated = Number(remoteProfile.updatedAtMs || 0);
  const localScore = (Number(localProfile.level) || 1) * 100000 + (Number(localProfile.xp) || 0);
  const remoteScore = (Number(remoteProfile.level) || 1) * 100000 + (Number(remoteProfile.xp) || 0);
  const preferRemote = remoteScore > localScore || (remoteScore === localScore && remoteUpdated > localUpdated);

  const lc = localProfile.careerStats || {};
  const rc = remoteProfile.careerStats || {};

  const lt = localProfile.statTiers || {};
  const rt = remoteProfile.statTiers || {};
  const mergedStatTiers = {};
  const allStatKeys = new Set([...Object.keys(lt), ...Object.keys(rt)]);
  if (allStatKeys.size === 0) {
    allStatKeys.add('maxHealth');
    allStatKeys.add('movementSpeed');
    allStatKeys.add('attackPower');
  }
  for (const k of allStatKeys) {
    if (!ALLOWED_STAT_KEYS.has(k)) continue;
    mergedStatTiers[k] = clampInt(Math.max(Number(lt[k]) || 0, Number(rt[k]) || 0), 0, 25, 0);
  }

  const localLevel = clampInt(localProfile.level, 1, 100, 1);
  const remoteLevel = clampInt(remoteProfile.level, 1, 100, 1);
  const mergedLevel = Math.max(localLevel, remoteLevel);
  const mergedXp =
    localLevel === remoteLevel
      ? clampInt(Math.max(Number(localProfile.xp) || 0, Number(remoteProfile.xp) || 0), 0, 10000000, 0)
      : remoteLevel > localLevel
        ? clampInt(remoteProfile.xp, 0, 10000000, 0)
        : clampInt(localProfile.xp, 0, 10000000, 0);

  const uid = remoteProfile.uid || localProfile.uid || '';
  const preferredName = preferRemote ? remoteProfile.displayName : localProfile.displayName;
  const fallbackName = preferRemote ? localProfile.displayName : remoteProfile.displayName;
  const safeName = validateChampionName(preferredName).valid
    ? validateChampionName(preferredName).cleaned
    : sanitizeDisplayName(fallbackName || preferredName, uid);
  const rawFriendCode = String(remoteProfile.friendCode || localProfile.friendCode || '').trim().toUpperCase();
  const safeFriendCode = FRIEND_CODE_RE.test(rawFriendCode) ? rawFriendCode : generateFriendCode();

  return {
    ...(uid ? { uid } : {}),
    displayName: safeName,
    displayNameLower: safeName.toLowerCase(),
    friendCode: safeFriendCode,
    authProvider: ALLOWED_AUTH_PROVIDERS.has(String(remoteProfile.authProvider || localProfile.authProvider || ''))
      ? String(remoteProfile.authProvider || localProfile.authProvider)
      : 'password',
    isPublic: (preferRemote ? remoteProfile.isPublic : localProfile.isPublic) !== false,
    level: mergedLevel,
    xp: mergedXp,
    coins: clampInt(Math.max(Number(localProfile.coins) || 0, Number(remoteProfile.coins) || 0), 0, 999999999, 0),
    crystals: clampInt(Math.max(Number(localProfile.crystals) || 0, Number(remoteProfile.crystals) || 0), 0, 999999999, 0),
    gems: clampInt(Math.max(Number(localProfile.gems) || 0, Number(remoteProfile.gems) || 0), 0, 999999999, 0),
    unlockedChampions: Array.from(
      new Set([
        ...sanitizeUnlockedChampions(localProfile.unlockedChampions),
        ...sanitizeUnlockedChampions(remoteProfile.unlockedChampions),
      ])
    ).slice(0, 5),
    selectedChampion: sanitizeChampionId(preferRemote ? remoteProfile.selectedChampion : localProfile.selectedChampion),
    unlockedRunes: sanitizeStringList([...(localProfile.unlockedRunes || []), ...(remoteProfile.unlockedRunes || [])], 12, []),
    equippedRune: (preferRemote ? remoteProfile.equippedRune : localProfile.equippedRune) ?? localProfile.equippedRune ?? null,
    unlockedTrails: sanitizeStringList([...(localProfile.unlockedTrails || ['DEFAULT']), ...(remoteProfile.unlockedTrails || ['DEFAULT'])], 12, ['DEFAULT']),
    equippedTrail: String((preferRemote ? remoteProfile.equippedTrail : localProfile.equippedTrail) || 'DEFAULT').slice(0, 32),
    statTiers: mergedStatTiers,
    careerStats: {
      wins: clampInt(Math.max(Number(lc.wins) || 0, Number(rc.wins) || 0), 0, 1000000, 0),
      elims: clampInt(Math.max(Number(lc.elims) || 0, Number(rc.elims) || 0), 0, 5000000, 0),
      matches: clampInt(Math.max(Number(lc.matches) || 0, Number(rc.matches) || 0), 0, 1000000, 0),
      damageDealt: clampInt(Math.max(Number(lc.damageDealt) || 0, Number(rc.damageDealt) || 0), 0, 999999999, 0),
      revives: clampInt(Math.max(Number(lc.revives) || 0, Number(rc.revives) || 0), 0, 1000000, 0),
      top10: clampInt(Math.max(Number(lc.top10) || 0, Number(rc.top10) || 0), 0, 1000000, 0),
    },
    hudLayouts: {
      portrait: (preferRemote ? remoteProfile.hudLayouts?.portrait : localProfile.hudLayouts?.portrait) || localProfile.hudLayouts?.portrait || remoteProfile.hudLayouts?.portrait || null,
      landscape: (preferRemote ? remoteProfile.hudLayouts?.landscape : localProfile.hudLayouts?.landscape) || localProfile.hudLayouts?.landscape || remoteProfile.hudLayouts?.landscape || null,
    },
    createdAtMs: clampInt(
      remoteProfile.createdAtMs ?? localProfile.createdAtMs ?? Date.now(),
      0,
      Number.MAX_SAFE_INTEGER,
      Date.now()
    ),
    updatedAtMs: Math.max(localUpdated, remoteUpdated, Date.now()),
  };
}

function readJsonStorage(key, fallback) {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota errors in restricted WebViews
  }
}

function hashSimPassword(pw) {
  let h = 2166136261;
  const str = `AR_SIM_PW|${String(pw || '')}`;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
  }
  return `sim_${h.toString(16)}`;
}

function createSimChannel() {
  if (!isSimBroadcastEnabled()) return null;
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(SIM_CHANNEL_NAME);
  } catch {
    return null;
  }
}

function buildDefaultUserDoc(uid, displayName, authProvider, friendCode, seedLocal = {}) {
  const now = Date.now();
  return sanitizeUserProfileForFirestore(
    {
      ...seedLocal,
      uid,
      displayName,
      friendCode,
      authProvider,
      isPublic: true,
      createdAtMs: now,
      updatedAtMs: now,
    },
    uid,
    authProvider
  );
}

export function isEmbeddedAndroidWebView() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = String(navigator.userAgent || '');
  const isAndroidWv = /\bAndroid\b/i.test(ua) && (/\bwv\)/i.test(ua) || /; wv\b/i.test(ua) || /Version\/\d+\.\d+/i.test(ua));
  const isCapacitorNative = Boolean(window.Capacitor?.isNativePlatform?.());
  return Boolean(isAndroidWv || /ArcaneRoyaleAPK/i.test(ua) || (isCapacitorNative && /\bAndroid\b/i.test(ua)));
}

export function formatFriendlyAuthError(err) {
  const rawCode = String(err?.code || '').trim();
  const code = rawCode.toLowerCase();
  const msg = String(err?.message || '');
  const host =
    typeof window !== 'undefined' && window.location && window.location.hostname
      ? window.location.hostname
      : 'this domain';
  const withCode = (friendlyText) =>
    rawCode ? `Sign-in failed (${rawCode}): ${friendlyText}` : friendlyText;

  if (code === 'auth/unauthorized-domain') {
    return withCode(
      `Domain "${host}" is not authorized in Firebase Auth. In Firebase Console → Authentication → Settings → Authorized domains, add "${host}".`
    );
  }
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation' || code === 'auth/restricted-operation') {
    return withCode(
      'This sign-in provider is disabled in Firebase Console. Go to Authentication → Sign-in method and enable Email/Password, Google, and Anonymous.'
    );
  }
  if (code === 'auth/email-already-in-use' || code === 'auth/credential-already-in-use') {
    return withCode(
      'That email is already linked to an Arcane account. Switch to Sign In or tap Forgot Password.'
    );
  }
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') {
    return withCode(
      'Incorrect email or password — or if you signed up with Google, tap Continue with Google (or switch to Create Account).'
    );
  }
  if (code === 'auth/user-not-found') {
    return withCode(
      'No Arcane account found with that email. Switch to Create Account to register.'
    );
  }
  if (code === 'auth/weak-password') {
    return withCode('Password is too weak — please use at least 6 characters.');
  }
  if (code === 'auth/invalid-email') {
    return withCode('Please enter a valid email address.');
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return withCode(
      'Google Sign-In popup was closed before completing. Tap Google Sign-In again to retry.'
    );
  }
  if (
    code === 'auth/disallowed-useragent' ||
    msg.toLowerCase().includes('disallowed_useragent') ||
    code === 'auth/web-storage-unsupported'
  ) {
    return withCode(
      'Google Sign-In is blocked inside embedded Android WebViews (disallowed_useragent). Please sign in with Email/Password or Play as Guest.'
    );
  }
  if (code === 'auth/popup-blocked') {
    const inIframe = typeof window !== 'undefined' && window.top !== window.self;
    return withCode(
      inIframe
        ? 'Your browser blocked the Google Sign-In popup. Allow popups, open the app in a new tab, or use Email / Play as Guest.'
        : 'Your browser blocked the Google Sign-In popup. Allow popups or tap Google Sign-In again.'
    );
  }
  if (code === 'auth/network-request-failed') {
    return withCode('Network error — check your mobile data or Wi-Fi connection and try again.');
  }
  if (code === 'auth/too-many-requests') {
    return withCode('Too many login attempts. Please wait a minute and try again.');
  }
  if (code === 'auth/timeout') {
    return withCode('Authentication timed out after 15 seconds. Check your connection and try again.');
  }
  if (code === 'permission-denied' || msg.toLowerCase().includes('permission-denied') || msg.toLowerCase().includes('missing or insufficient permissions')) {
    return withCode(
      'Firestore permission denied. Open Settings → Save Data, tap "Copy firestore.rules", and publish it in Firebase Console → Firestore → Rules.'
    );
  }
  const fallbackMsg =
    typeof err?.message === 'string' && err.message.trim()
      ? err.message.trim()
      : err instanceof Error
        ? err.message
        : 'Authentication failed. Please try again.';
  return withCode(fallbackMsg);
}

function shouldFallbackToSandbox(err) {
  // Never fall back silently into Local Sandbox Mode when live Firebase is configured;
  // surface exact actionable setup messages instead.
  if (isFirebaseConfigured()) return false;
  const code = String(err?.code || '');
  return (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/admin-restricted-operation' ||
    code === 'auth/restricted-operation' ||
    code === 'auth/configuration-not-found' ||
    code === 'auth/unauthorized-domain' ||
    code === 'auth/api-key-not-valid' ||
    code === 'auth/internal-error'
  );
}

export function shouldFallbackToRedirect(err) {
  const code = String(err?.code || '').toLowerCase();
  return (
    code === 'auth/popup-blocked' ||
    code === 'auth/operation-not-supported-in-this-environment'
  );
}

function withAuthTimeout(promise, ms, fallbackValue = null) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallbackValue), ms)),
  ]);
}

function logAuthError(context, err) {
  const code = String(err?.code || 'auth/unknown');
  const message =
    typeof err?.message === 'string' && err.message.trim()
      ? err.message.trim()
      : err instanceof Error
        ? err.message
        : String(err || 'Unknown auth error');
  const hostname =
    typeof window !== 'undefined' && window.location ? window.location.hostname : 'unknown';
  const inIframe =
    typeof window !== 'undefined' ? window.top !== window.self : false;
  const details = {
    code,
    message,
    hostname,
    authDomain: FIREBASE_CONFIG.authDomain,
    projectId: FIREBASE_CONFIG.projectId,
    inIframe,
  };
  recordDiagnosticEvent(
    'auth',
    `${context} (${code}): ${message} [host=${hostname}]`,
    code,
    isExpectedUserAuthError(code) ? 'WARN' : 'ERROR'
  );
  if (isExpectedUserAuthError(code)) {
    console.warn(`[FirebaseAuth] ${context} rejected:`, details);
  } else {
    console.error(`[FirebaseAuth] ${context} failed:`, details);
  }
  return code;
}

class AuthServiceImpl {
  constructor() {
    this.user = null;
    this.profile = null;
    this.ready = false;
    this.authInFlight = false;
    this.lastSyncedAt = 0;
    this.lastAuthError = null;
    this.lastAuthErrorCode = null;
    this.sandboxAuth = Boolean(LOCAL_SANDBOX_MODE || !isFirebaseConfigured());
    this.sandboxRtdb = Boolean(LOCAL_SANDBOX_MODE || !isRtdbConfigured());
    this._ensurePromises = new Map();
    this._bgPersistPromises = new Map();
    this._pendingAuthSeed = null;
    this._initPromise = null;
    this.listeners = new Set();
    this.channel = createSimChannel();
    if (this.channel) {
      this.channel.onmessage = (ev) => {
        if (ev?.data?.type === 'auth:profile_updated' && this.user && ev.data.uid === this.user.uid) {
          this.profile = mergeProfileConflict(this.profile, ev.data.profile);
          this._emit();
        }
      };
    }
  }

  /**
   * Executes an authentication flow with an authInFlight mutex that ALWAYS resets
   * in a finally block and enforces a 15-second safety timeout so buttons never stay stuck.
   */
  async _runAuthFlowWithSafetyTimeout(actionName, flowFn, timeoutMs = AUTH_SAFETY_TIMEOUT_MS) {
    this.authInFlight = true;
    let safetyTimer = null;
    const timeoutSentinel = { __arAuthTimedOut: true };
    try {
      const raceResult = await Promise.race([
        Promise.resolve().then(() => flowFn()),
        new Promise((resolve) => {
          safetyTimer = setTimeout(() => resolve(timeoutSentinel), timeoutMs);
        }),
      ]);
      if (raceResult && raceResult.__arAuthTimedOut) {
        const timeoutErr = {
          code: 'auth/timeout',
          message: `${actionName} timed out after ${Math.round(timeoutMs / 1000)}s.`,
        };
        const code = logAuthError(actionName, timeoutErr);
        const friendly = formatFriendlyAuthError(timeoutErr);
        this.lastAuthErrorCode = code;
        this.lastAuthError = friendly;
        this._emit();
        return { ok: false, code, error: friendly };
      }
      return raceResult;
    } catch (err) {
      const code = logAuthError(actionName, err);
      const friendly = formatFriendlyAuthError(err);
      this.lastAuthErrorCode = code;
      this.lastAuthError = friendly;
      this._emit();
      return { ok: false, code, error: friendly };
    } finally {
      if (safetyTimer) clearTimeout(safetyTimer);
      this.authInFlight = false;
    }
  }

  /**
   * Non-blocking post-login Firestore profile read/sync wrapper.
   * Ensures a Firestore rule rejection or offline blip NEVER rolls back or cancels
   * a valid Firebase Auth session (records the failure in debugReport.js instead).
   * @param {any} fbUser
   * @param {string | null} [preferredName]
   * @param {Record<string, any>} [seedLocal]
   * @param {Record<string, any>} [opts]
   */
  async _safePostLoginProfileSync(fbUser, preferredName = '', seedLocal = {}, opts = {}) {
    if (!fbUser || !fbUser.uid) return null;
    this.user = fbUser;
    registerKnownUid(fbUser.uid);
    try {
      await this._ensureCloudProfile(fbUser, preferredName || null, seedLocal, opts);
    } catch (syncErr) {
      const code = String(syncErr?.code || 'firestore/post-login-sync-failed');
      const msg = syncErr instanceof Error ? syncErr.message : String(syncErr);
      recordDiagnosticEvent(
        'firestore',
        `Post-login profile sync failed (non-blocking, session preserved): ${msg}`,
        code,
        'WARN'
      );
    }
    this.user = fbUser;
    if (!this.profile) {
      const provider = fbUser.isAnonymous
        ? 'anonymous'
        : fbUser.providerData?.some((p) => p.providerId === 'google.com')
          ? 'google'
          : 'password';
      const fallbackName = sanitizeDisplayName(
        preferredName || fbUser.displayName || seedLocal?.displayName || '',
        fbUser.uid
      );
      const code = this._claimSandboxFriendCode(fbUser.uid, fallbackName);
      this.profile = buildDefaultUserDoc(fbUser.uid, fallbackName, provider, code, seedLocal);
      this._persistCloudCache(this.profile);
    }
    return this.profile;
  }

  _persistCloudCache(profile) {
    if (!profile || this.sandboxAuth) return;
    writeJsonStorage(CLOUD_CACHE_STORAGE_KEYS.profile, profile);
    writeJsonStorage(CLOUD_CACHE_STORAGE_KEYS.meta, { lastSyncedAt: this.lastSyncedAt || Date.now() });
  }

  getState() {
    const isSandbox = Boolean(LOCAL_SANDBOX_MODE || this.sandboxAuth);
    const provider = this.profile?.authProvider || (this.user?.isAnonymous ? 'anonymous' : 'password');
    let statusLabel = LOCAL_SANDBOX_MODE
      ? 'Sandbox Mode · Local Save'
      : this.sandboxAuth
        ? 'Local Sandbox'
        : 'Live Cloud Ready';
    if (!LOCAL_SANDBOX_MODE && !this.sandboxAuth && this.user) {
      statusLabel = this.user.isAnonymous
        ? 'Live Cloud · Guest'
        : provider === 'google'
          ? 'Live Cloud · Google'
          : 'Live Cloud · Email';
    } else if (!LOCAL_SANDBOX_MODE && this.user && this.sandboxAuth) {
      statusLabel = this.user.isAnonymous ? 'Local Sandbox (Guest)' : 'Local Sandbox';
    }
    return {
      ready: this.ready,
      authInFlight: this.authInFlight,
      configured: isFirebaseConfigured(),
      rtdbConfigured: isRtdbConfigured(),
      localSandboxMode: Boolean(LOCAL_SANDBOX_MODE),
      sandboxMode: isSandbox,
      sandboxAuth: this.sandboxAuth,
      signedIn: Boolean(this.user),
      isAnonymous: Boolean(this.user?.isAnonymous),
      uid: this.user?.uid || null,
      email: this.user?.email || null,
      displayName: this.profile?.displayName || this.user?.displayName || null,
      friendCode: this.profile?.friendCode || null,
      authProvider: provider,
      profile: this.profile,
      lastSyncedAt: this.lastSyncedAt,
      lastAuthError: this.lastAuthError,
      lastAuthErrorCode: this.lastAuthErrorCode,
      statusLabel,
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.getState());
    return () => this.listeners.delete(fn);
  }

  _emit() {
    const snap = this.getState();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // isolate subscriber errors
      }
    });
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._initOnce();
    return this._initPromise;
  }

  async _initOnce() {
    if (LOCAL_SANDBOX_MODE) {
      this.sandboxAuth = true;
      this.sandboxRtdb = true;
      this._restoreSandboxSession();
      if (!this.user || !this.profile) {
        this.ensureDefaultSandboxProfile();
      }
      this.lastSyncedAt = this.lastSyncedAt || Date.now();
      this.ready = true;
      this._emit();
      return this.getState();
    }
    const { auth } = getFirebaseServices();
    if (!auth || this.sandboxAuth) {
      recordDiagnosticEvent(
        'auth',
        'Auth SDK unavailable or sandbox active; restoring local sandbox session.',
        'auth/sandbox-init',
        'WARN'
      );
      console.warn('[FirebaseAuth] Auth SDK unavailable or sandbox active; restoring local sandbox session.', {
        hasAuth: Boolean(auth),
        sandboxAuth: this.sandboxAuth,
        configured: isFirebaseConfigured(),
      });
      this._restoreSandboxSession();
      this.ready = true;
      this._emit();
      return this.getState();
    }

    // Configure auth persistence with bounded timeout so strict WebViews/iframes never stall
    try {
      await withAuthTimeout(
        setPersistence(auth, indexedDBLocalPersistence)
          .catch((e1) => {
            console.warn('[FirebaseAuth] indexedDBLocalPersistence unavailable, falling back to browserLocalPersistence:', e1?.code || e1?.message);
            return setPersistence(auth, browserLocalPersistence);
          })
          .catch((e2) => {
            console.warn('[FirebaseAuth] browserLocalPersistence unavailable, falling back to browserSessionPersistence:', e2?.code || e2?.message);
            return setPersistence(auth, browserSessionPersistence);
          })
          .catch((e3) => {
            console.warn('[FirebaseAuth] browserSessionPersistence unavailable, falling back to inMemoryPersistence:', e3?.code || e3?.message);
            return setPersistence(auth, inMemoryPersistence);
          }),
        1500,
        null
      );
    } catch (persistErr) {
      logAuthError('setPersistence', persistErr);
    }

    // Verify Firestore connectivity asynchronously (non-blocking)
    testFirestoreConnection();

    // Await getRedirectResult(auth) once on boot so any redirect completion or redirect error
    // is logged to recordDiagnosticEvent('auth', ...) and surfaced in the Login error banner.
    await withAuthTimeout(
      getRedirectResult(auth)
        .then(async (redirectResult) => {
          if (redirectResult && redirectResult.user) {
            const fbUser = redirectResult.user;
            registerKnownUid(fbUser.uid);
            console.info('[FirebaseAuth] Redirect sign-in completed:', {
              uid: fbUser.uid,
              providerId: 'google',
            });
            this.sandboxAuth = false;
            this.lastAuthError = null;
            this.lastAuthErrorCode = null;
            this.user = {
              uid: fbUser.uid,
              email: fbUser.email || null,
              displayName: fbUser.displayName || null,
              isAnonymous: Boolean(fbUser.isAnonymous),
              providerId: 'google',
            };
            await this._safePostLoginProfileSync(fbUser, fbUser.displayName || null);
            this._emit();
          }
          return redirectResult;
        })
        .catch((err) => {
          this.lastAuthErrorCode = logAuthError('getRedirectResult', err);
          this.lastAuthError = formatFriendlyAuthError(err);
          this._emit();
          return null;
        }),
      3000,
      null
    );

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.ready = true;
        this._emit();
        resolve(this.getState());
      };

      onAuthStateChanged(
        auth,
        async (fbUser) => {
          if (fbUser?.uid) registerKnownUid(fbUser.uid);
          console.info('[FirebaseAuth] onAuthStateChanged:', {
            signedIn: Boolean(fbUser),
            uid: fbUser?.uid || null,
            isAnonymous: Boolean(fbUser?.isAnonymous),
            providers: fbUser?.providerData?.map((p) => p.providerId) || [],
          });
          if (fbUser) {
            this.sandboxAuth = false;
            this.lastAuthError = null;
            this.lastAuthErrorCode = null;
            this.user = {
              uid: fbUser.uid,
              email: fbUser.email || null,
              displayName: fbUser.displayName || null,
              isAnonymous: Boolean(fbUser.isAnonymous),
              providerId: fbUser.isAnonymous
                ? 'anonymous'
                : fbUser.providerData?.some((p) => p.providerId === 'google.com')
                  ? 'google'
                  : 'password',
            };
            await this._safePostLoginProfileSync(fbUser);
          } else {
            if (!isFirebaseConfigured()) {
              const simSess = readJsonStorage(SIM_SESSION_KEY, null);
              if (simSess && simSess.uid) {
                this._restoreSandboxSession();
              } else {
                this.user = null;
                this.profile = null;
              }
            } else {
              this.user = null;
              this.profile = null;
            }
          }
          done();
          this._emit();
        },
        (observerErr) => {
          this.lastAuthErrorCode = logAuthError('onAuthStateChanged', observerErr);
          this.lastAuthError = formatFriendlyAuthError(observerErr);
          done();
          this._emit();
        }
      );

      setTimeout(() => {
        if (!settled) {
          console.warn('[FirebaseAuth] Initial onAuthStateChanged took >2200ms; unlocking UI while listener stays active.');
        }
        done();
      }, 2200);
    });
  }

  _restoreSandboxSession() {
    const sess = readJsonStorage(SIM_SESSION_KEY, null);
    if (!sess || !sess.uid) {
      this.user = null;
      this.profile = null;
      return;
    }
    const users = readJsonStorage(SIM_USERS_KEY, {});
    const record = users[sess.uid];
    if (!record) {
      this.user = null;
      this.profile = null;
      return;
    }
    this.sandboxAuth = true;
    this.user = {
      uid: record.uid,
      email: record.email || null,
      displayName: record.profile.displayName,
      isAnonymous: record.profile.authProvider === 'anonymous',
      providerId: record.profile.authProvider,
    };
    this.profile = record.profile;
  }

  ensureDefaultSandboxProfile(preferredName = 'ArcaneHero', seedLocal = {}) {
    const existingUsers = readJsonStorage(SIM_USERS_KEY, {});
    const defaultUid = 'sandbox_player';
    const existing = existingUsers[defaultUid];
    if (existing && existing.profile) {
      this.sandboxAuth = true;
      this.user = {
        uid: existing.uid || defaultUid,
        email: existing.email || null,
        displayName: existing.profile.displayName || 'ArcaneHero',
        isAnonymous: existing.profile.authProvider === 'anonymous',
        providerId: existing.profile.authProvider || 'anonymous',
      };
      this.profile = existing.profile;
      writeJsonStorage(SIM_SESSION_KEY, { uid: defaultUid, savedAt: Date.now() });
      return this.profile;
    }
    const nameCheck = validateChampionName(preferredName);
    const finalName = nameCheck.valid ? nameCheck.cleaned : 'ArcaneHero';
    const code = this._claimSandboxFriendCode(defaultUid, finalName);
    const profile = buildDefaultUserDoc(defaultUid, finalName, 'anonymous', code, seedLocal);
    this._saveSandboxAccount(defaultUid, null, null, profile);
    return profile;
  }

  _claimSandboxFriendCode(uid, displayName) {
    const codes = readJsonStorage(SIM_CODES_KEY, {});
    for (let attempt = 0; attempt < 25; attempt++) {
      const code = generateFriendCode();
      if (!codes[code]) {
        codes[code] = { uid, displayName };
        writeJsonStorage(SIM_CODES_KEY, codes);
        return code;
      }
    }
    const fallback = `ARC-${uid.slice(-4).toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, 'X').padEnd(4, 'X')}`;
    codes[fallback] = { uid, displayName };
    writeJsonStorage(SIM_CODES_KEY, codes);
    return fallback;
  }

  async _claimFirestoreFriendCode(db, uid, displayName) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = generateFriendCode();
      const codeRef = doc(db, 'friendCodes', code);
      try {
        const snap = await withAuthTimeout(getDoc(codeRef), 3500, '__timeout__');
        if (snap === '__timeout__') break;
        if (!snap.exists()) {
          await withAuthTimeout(
            setDoc(codeRef, {
              uid,
              displayName,
              createdAt: serverTimestamp(),
            }),
            3500,
            null
          );
          return code;
        }
      } catch {
        // Retry with another unique ARC-XXXX code or fall back to deterministic local code
      }
    }
    return this._claimSandboxFriendCode(uid, displayName);
  }

  async _ensureCloudProfile(fbUser, preferredName = null, seedLocal = {}, opts = {}) {
    const uid = fbUser.uid;
    if (this._ensurePromises.has(uid)) {
      return this._ensurePromises.get(uid);
    }
    const pending = this._pendingAuthSeed;
    this._pendingAuthSeed = null;
    const effPreferredName = preferredName || pending?.preferredName || null;
    const effSeedLocal =
      seedLocal && Object.keys(seedLocal).length > 0 ? seedLocal : pending?.seedLocal || {};
    const isNewAccount = Boolean(opts?.isNewAccount || pending?.isNewAccount);

    const task = this._ensureCloudProfileCore(fbUser, effPreferredName, effSeedLocal, isNewAccount).finally(() => {
      if (this._ensurePromises.get(uid) === task) {
        this._ensurePromises.delete(uid);
      }
    });
    this._ensurePromises.set(uid, task);
    return task;
  }

  _persistNewProfileInBackground(db, uid, docData) {
    if (!db || !uid || !docData) return;
    if (this._bgPersistPromises.has(uid)) return;
    const ref = doc(db, 'users', uid);
    const task = (async () => {
      try {
        // Reserve unique friendCode in Firestore (fall back to another if taken)
        let claimedCode = docData.friendCode;
        try {
          const codeRef = doc(db, 'friendCodes', claimedCode);
          const codeSnap = await withAuthTimeout(getDoc(codeRef), 3500, '__timeout__');
          if (codeSnap && codeSnap !== '__timeout__' && !codeSnap.exists()) {
            await withAuthTimeout(
              setDoc(codeRef, {
                uid,
                displayName: docData.displayName,
                createdAt: serverTimestamp(),
              }),
              3500,
              null
            );
          } else if (codeSnap && codeSnap !== '__timeout__' && codeSnap.exists() && codeSnap.data()?.uid !== uid) {
            claimedCode = await this._claimFirestoreFriendCode(db, uid, docData.displayName);
          }
        } catch {
          // Non-blocking: continue creating users/{uid}
        }

        const finalDoc = sanitizeUserProfileForFirestore(
          claimedCode !== docData.friendCode ? { ...docData, friendCode: claimedCode } : docData,
          uid,
          docData.authProvider
        );
        if (this.user?.uid === uid) {
          this.profile = mergeProfileConflict(this.profile || finalDoc, finalDoc);
          this.profile.friendCode = finalDoc.friendCode;
          this._persistCloudCache(this.profile);
        }

        const existingSnap = await withAuthTimeout(getDoc(ref), 3500, '__timeout__');
        if (existingSnap && existingSnap !== '__timeout__' && !existingSnap.exists()) {
          await withAuthTimeout(
            setDoc(ref, {
              ...finalDoc,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }),
            5000,
            null
          );
          if (this.user?.uid === uid) {
            this.lastSyncedAt = Date.now();
            this._emit();
          }
        }
      } catch (bgErr) {
        console.warn('[FirebaseAuth] Background profile creation deferred:', {
          code: bgErr?.code || 'bg-persist-deferred',
          message: bgErr instanceof Error ? bgErr.message : String(bgErr),
          uid,
        });
      } finally {
        if (this._bgPersistPromises.get(uid) === task) {
          this._bgPersistPromises.delete(uid);
        }
      }
    })();
    this._bgPersistPromises.set(uid, task);
  }

  async _ensureCloudProfileCore(fbUser, preferredName = null, seedLocal = {}, isNewAccount = false) {
    const { db } = getFirebaseServices();
    const uid = fbUser.uid;
    const provider = fbUser.isAnonymous
      ? 'anonymous'
      : fbUser.providerData?.some((p) => p.providerId === 'google.com')
        ? 'google'
        : 'password';
    const rawCandidate = String(preferredName || fbUser.displayName || seedLocal.displayName || '')
      .replace(/[^a-zA-Z0-9_]/g, '')
      .slice(0, 12);
    const validCandidate = validateChampionName(rawCandidate);
    const fallbackName = validCandidate.valid
      ? validCandidate.cleaned
      : `Arcane_${uid.slice(-4).replace(/[^a-zA-Z0-9]/g, 'X').toUpperCase()}`;

    if (!db) {
      const code = this._claimSandboxFriendCode(uid, fallbackName);
      this.profile = buildDefaultUserDoc(uid, fallbackName, provider, code, seedLocal);
      return this.profile;
    }

    // Fast path for brand-new accounts (Create Account / Play as Guest):
    // Return immediately (<1s total sign-in) and persist friendCode + users/{uid} in the background.
    if (isNewAccount) {
      const quickCode = this._claimSandboxFriendCode(uid, fallbackName);
      const docData = buildDefaultUserDoc(uid, fallbackName, provider, quickCode, seedLocal);
      this.profile = docData;
      this._persistCloudCache(docData);
      this._persistNewProfileInBackground(db, uid, docData);
      return this.profile;
    }

    const userPath = `users/${uid}`;
    const ref = doc(db, 'users', uid);
    try {
      const snap = await withAuthTimeout(getDoc(ref), 2800, '__timeout__');
      if (snap && snap !== '__timeout__' && snap.exists()) {
        const remote = snap.data();
        const remoteNormalized = {
          ...remote,
          displayName: remote.displayName || remote.playerName || fallbackName,
          displayNameLower: (remote.displayNameLower || remote.displayName || remote.playerName || fallbackName).toLowerCase(),
          coins: Number(remote.coins ?? remote.gold ?? 0),
          crystals: Number(remote.crystals ?? remote.astralCrystals ?? 0),
          gems: Number(remote.gems ?? 0),
          unlockedChampions: sanitizeUnlockedChampions(remote.unlockedChampions || remote.unlockedFighters),
          selectedChampion: sanitizeChampionId(remote.selectedChampion || remote.selectedFighter),
          careerStats: remote.careerStats || {
            wins: Number(remote.wins || 0),
            elims: Number(remote.eliminations || 0),
            matches: Number(remote.matches || 0),
            damageDealt: 0,
            revives: 0,
            top10: 0,
          },
          hudLayouts: remote.hudLayouts || {
            landscape: remote.hudLayoutLandscape || null,
            portrait: remote.hudLayoutPortrait || null,
          },
          friendCode: remote.friendCode || this._claimSandboxFriendCode(uid, remote.displayName || fallbackName),
          authProvider: remote.authProvider || provider,
        };
        this.profile = mergeProfileConflict(
          seedLocal.displayName ? buildDefaultUserDoc(uid, fallbackName, provider, remoteNormalized.friendCode, seedLocal) : remoteNormalized,
          remoteNormalized
        );
        this.lastSyncedAt = Date.now();
        this._persistCloudCache(this.profile);
        return this.profile;
      }

      // First-time Google/Email doc missing OR Firestore slow: enter lobby immediately and sync in background
      const cached = readJsonStorage(CLOUD_CACHE_STORAGE_KEYS.profile, null);
      if (snap === '__timeout__' && cached && cached.uid === uid) {
        this.profile = cached;
        return this.profile;
      }
      const friendCode = this._claimSandboxFriendCode(uid, fallbackName);
      const docData = buildDefaultUserDoc(uid, fallbackName, provider, friendCode, seedLocal);
      this.profile = docData;
      this._persistCloudCache(docData);
      this._persistNewProfileInBackground(db, uid, docData);
      return this.profile;
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.GET, userPath);
      } catch {
        // Keep login non-blocking even if Firestore rules need publishing; surface clear message in diagnostics
        const code = this._claimSandboxFriendCode(uid, fallbackName);
        this.profile = buildDefaultUserDoc(uid, fallbackName, provider, code, seedLocal);
        this._persistCloudCache(this.profile);
        return this.profile;
      }
    }
  }

  _saveSandboxAccount(uid, email, password, profile) {
    const users = readJsonStorage(SIM_USERS_KEY, {});
    users[uid] = {
      uid,
      email: email ? String(email).trim().toLowerCase() : null,
      passwordHash: password ? hashSimPassword(password) : users[uid]?.passwordHash || null,
      profile,
    };
    writeJsonStorage(SIM_USERS_KEY, users);
    writeJsonStorage(SIM_SESSION_KEY, { uid, ts: Date.now() });
    this.sandboxAuth = true;
    this.user = {
      uid,
      email: users[uid].email,
      displayName: profile.displayName,
      isAnonymous: profile.authProvider === 'anonymous',
      providerId: profile.authProvider,
    };
    this.profile = profile;
    if (this.channel) {
      this.channel.postMessage({ type: 'auth:profile_updated', uid, profile });
    }
    this._emit();
  }

  async signInWithEmail(email, password) {
    return this._runAuthFlowWithSafetyTimeout('signInWithEmail', async () => {
      this.lastAuthError = null;
      this.lastAuthErrorCode = null;
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        const err = { code: 'auth/invalid-email', message: 'Please enter a valid email address.' };
        logAuthError('signInWithEmail', err);
        return { ok: false, code: 'auth/invalid-email', error: formatFriendlyAuthError(err) };
      }
      if (!password || String(password).length < 6) {
        const err = { code: 'auth/weak-password', message: 'Password must be at least 6 characters.' };
        logAuthError('signInWithEmail', err);
        return { ok: false, code: 'auth/weak-password', error: formatFriendlyAuthError(err) };
      }

      const { auth } = getFirebaseServices();
      if (auth && !this.sandboxAuth) {
        let cred = null;
        try {
          cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        } catch (err) {
          const code = logAuthError('signInWithEmail', err);
          const friendly = formatFriendlyAuthError(err);
          if (!this.user) {
            this.lastAuthErrorCode = code;
            this.lastAuthError = friendly;
            this._emit();
          }
          if (!shouldFallbackToSandbox(err)) {
            return { ok: false, code, error: friendly };
          }
          this.sandboxAuth = true;
        }
        if (cred && cred.user) {
          this.user = {
            uid: cred.user.uid,
            email: cred.user.email,
            displayName: cred.user.displayName,
            isAnonymous: false,
            providerId: 'password',
          };
          await this._safePostLoginProfileSync(cred.user);
          this._emit();
          return { ok: true, state: this.getState() };
        }
      }

      // Local Sandbox Sign-In
      const users = readJsonStorage(SIM_USERS_KEY, {});
      const found = Object.values(users).find((u) => u.email === cleanEmail);
      if (!found) {
        const err = { code: 'auth/user-not-found', message: 'No local sandbox account found for that email. Switch to Create Account.' };
        logAuthError('signInWithEmail(sandbox)', err);
        return { ok: false, code: 'auth/user-not-found', error: formatFriendlyAuthError(err) };
      }
      if (found.passwordHash && found.passwordHash !== hashSimPassword(password)) {
        const err = { code: 'auth/invalid-credential', message: 'Incorrect email or password.' };
        logAuthError('signInWithEmail(sandbox)', err);
        return { ok: false, code: 'auth/invalid-credential', error: formatFriendlyAuthError(err) };
      }
      this._saveSandboxAccount(found.uid, found.email, null, found.profile);
      return { ok: true, sandbox: true, state: this.getState() };
    });
  }

  async createAccount(championName, email, password, confirmPassword, seedLocal = {}) {
    return this._runAuthFlowWithSafetyTimeout('createAccount', async () => {
      this.lastAuthError = null;
      this.lastAuthErrorCode = null;
      const nameCheck = validateChampionName(championName);
      if (!nameCheck.valid) {
        const err = { code: 'auth/invalid-display-name', message: nameCheck.error };
        logAuthError('createAccount', err);
        return { ok: false, code: 'auth/invalid-display-name', error: `Sign-in failed (auth/invalid-display-name): ${nameCheck.error}` };
      }
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        const err = { code: 'auth/invalid-email', message: 'Please enter a valid email address.' };
        logAuthError('createAccount', err);
        return { ok: false, code: 'auth/invalid-email', error: formatFriendlyAuthError(err) };
      }
      if (!password || String(password).length < 6) {
        const err = { code: 'auth/weak-password', message: 'Password must be at least 6 characters.' };
        logAuthError('createAccount', err);
        return { ok: false, code: 'auth/weak-password', error: formatFriendlyAuthError(err) };
      }
      if (confirmPassword !== undefined && password !== confirmPassword) {
        const err = { code: 'auth/password-mismatch', message: 'Passwords do not match.' };
        logAuthError('createAccount', err);
        return { ok: false, code: 'auth/password-mismatch', error: 'Sign-in failed (auth/password-mismatch): Passwords do not match.' };
      }

      const { auth } = getFirebaseServices();
      if (auth && !this.sandboxAuth) {
        let cred = null;
        try {
          this._pendingAuthSeed = { preferredName: nameCheck.cleaned, seedLocal, isNewAccount: true };
          cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        } catch (err) {
          this._pendingAuthSeed = null;
          const code = logAuthError('createAccount', err);
          const friendly = formatFriendlyAuthError(err);
          if (!this.user) {
            this.lastAuthErrorCode = code;
            this.lastAuthError = friendly;
            this._emit();
          }
          if (!shouldFallbackToSandbox(err)) {
            return { ok: false, code, error: friendly };
          }
          this.sandboxAuth = true;
        }
        if (cred && cred.user) {
          updateProfile(cred.user, { displayName: nameCheck.cleaned }).catch(() => null);
          this.user = {
            uid: cred.user.uid,
            email: cred.user.email,
            displayName: nameCheck.cleaned,
            isAnonymous: false,
            providerId: 'password',
          };
          await this._safePostLoginProfileSync(cred.user, nameCheck.cleaned, seedLocal, { isNewAccount: true });
          this._emit();
          return { ok: true, state: this.getState() };
        }
      }

      // Local Sandbox Create Account
      const users = readJsonStorage(SIM_USERS_KEY, {});
      if (Object.values(users).some((u) => u.email === cleanEmail)) {
        const err = { code: 'auth/email-already-in-use', message: 'That email is already registered in this browser.' };
        logAuthError('createAccount(sandbox)', err);
        return { ok: false, code: 'auth/email-already-in-use', error: formatFriendlyAuthError(err) };
      }
      const uid = `sim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const code = this._claimSandboxFriendCode(uid, nameCheck.cleaned);
      const profile = buildDefaultUserDoc(uid, nameCheck.cleaned, 'password', code, seedLocal);
      this._saveSandboxAccount(uid, cleanEmail, password, profile);
      return { ok: true, sandbox: true, state: this.getState() };
    });
  }

  async playAsGuest(preferredName = '', seedLocal = {}) {
    return this._runAuthFlowWithSafetyTimeout('playAsGuest', async () => {
      this.lastAuthError = null;
      this.lastAuthErrorCode = null;
      const trimmed = String(preferredName || '').trim();
      let finalName = '';
      if (trimmed) {
        const check = validateChampionName(trimmed);
        if (!check.valid) {
          const err = { code: 'auth/invalid-display-name', message: check.error };
          logAuthError('playAsGuest', err);
          return { ok: false, code: 'auth/invalid-display-name', error: `Sign-in failed (auth/invalid-display-name): ${check.error}` };
        }
        finalName = check.cleaned;
      } else {
        const suffix = Math.floor(1000 + Math.random() * 9000);
        finalName = `Arcane_${suffix}`;
      }

      const { auth } = getFirebaseServices();
      if (auth && !this.sandboxAuth) {
        let cred = null;
        try {
          this._pendingAuthSeed = { preferredName: finalName, seedLocal, isNewAccount: true };
          cred = await signInAnonymously(auth);
        } catch (err) {
          this._pendingAuthSeed = null;
          const code = logAuthError('playAsGuest', err);
          this.lastAuthErrorCode = code;
          this.lastAuthError = formatFriendlyAuthError(err);
          this._emit();
          if (!shouldFallbackToSandbox(err)) {
            return { ok: false, code, error: this.lastAuthError };
          }
          this.sandboxAuth = true;
        }
        if (cred && cred.user) {
          updateProfile(cred.user, { displayName: finalName }).catch(() => null);
          this.user = {
            uid: cred.user.uid,
            email: null,
            displayName: finalName,
            isAnonymous: true,
            providerId: 'anonymous',
          };
          await this._safePostLoginProfileSync(cred.user, finalName, seedLocal, { isNewAccount: true });
          this._emit();
          return { ok: true, state: this.getState() };
        }
      }

      const uid = `guest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const code = this._claimSandboxFriendCode(uid, finalName);
      const profile = buildDefaultUserDoc(uid, finalName, 'anonymous', code, seedLocal);
      this._saveSandboxAccount(uid, null, null, profile);
      return { ok: true, sandbox: true, state: this.getState() };
    });
  }

  async signInWithGoogle(seedLocal = {}) {
    return this._runAuthFlowWithSafetyTimeout('signInWithGoogle', async () => {
      this.lastAuthError = null;
      this.lastAuthErrorCode = null;
      // 1. Native Android APK WebView Hook (when running inside native wrapper)
      const bridge = typeof window !== 'undefined' ? window.ArcaneNativeBridge : null;
      if (bridge && bridge.isNativeApk && typeof bridge.signInWithGoogle === 'function') {
        try {
          const nativeRes = await bridge.signInWithGoogle();
          if (nativeRes && nativeRes.ok) {
            const uid = nativeRes.uid || `apk_${Date.now().toString(36)}`;
            const name = validateChampionName(nativeRes.displayName || 'ArcaneAPK').cleaned || 'ArcaneAPK';
            const code = this._claimSandboxFriendCode(uid, name);
            const profile = buildDefaultUserDoc(uid, name, 'google', code, seedLocal);
            this._saveSandboxAccount(uid, nativeRes.email || null, null, profile);
            return { ok: true, nativeApk: true, state: this.getState() };
          }
          if (nativeRes && nativeRes.fallbackWeb) {
            if (isEmbeddedAndroidWebView()) {
              const wvErr = {
                code: 'auth/disallowed-useragent',
                message: 'Google Sign-In is blocked inside embedded Android WebViews (disallowed_useragent).',
              };
              const code = logAuthError('signInWithGoogle(webview)', wvErr);
              const friendly = formatFriendlyAuthError(wvErr);
              this.lastAuthErrorCode = code;
              this.lastAuthError = friendly;
              this._emit();
              return { ok: false, code, error: friendly };
            }
            // No native plugin on standard web — fall through to popup/redirect flow below.
          } else {
            const cancelErr = { code: 'auth/popup-closed-by-user', message: nativeRes?.error || 'Google Sign-In cancelled.' };
            logAuthError('signInWithGoogle(native)', cancelErr);
            return { ok: false, code: 'auth/popup-closed-by-user', error: formatFriendlyAuthError(cancelErr) };
          }
        } catch (err) {
          const code = logAuthError('signInWithGoogle(native)', err);
          this.lastAuthErrorCode = code;
          this.lastAuthError = formatFriendlyAuthError(err);
          this._emit();
          return { ok: false, code, error: this.lastAuthError };
        }
      }

      // 1b. Bare embedded Android WebView check (no native Google plugin attached)
      if (isEmbeddedAndroidWebView()) {
        const wvErr = {
          code: 'auth/disallowed-useragent',
          message: 'Google Sign-In is blocked inside embedded Android WebViews (disallowed_useragent).',
        };
        const code = logAuthError('signInWithGoogle(webview)', wvErr);
        const friendly = formatFriendlyAuthError(wvErr);
        this.lastAuthErrorCode = code;
        this.lastAuthError = friendly;
        this._emit();
        return { ok: false, code, error: friendly };
      }

      // 2. Live Web & Mobile Chrome: try signInWithPopup first, then auto-fallback to signInWithRedirect
      // ONLY if Firebase throws auth/popup-blocked or auth/operation-not-supported-in-this-environment.
      const { auth } = getFirebaseServices();
      if (auth && !this.sandboxAuth) {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        let cred = null;
        try {
          this._pendingAuthSeed = { preferredName: null, seedLocal, isNewAccount: false };
          cred = await signInWithPopup(auth, provider);
        } catch (popupErr) {
          this._pendingAuthSeed = null;
          const popupCode = logAuthError('signInWithGoogle(popup)', popupErr);
          if (shouldFallbackToRedirect(popupErr)) {
            try {
              console.info('[FirebaseAuth] Falling back from popup to signInWithRedirect:', { popupCode });
              await signInWithRedirect(auth, provider);
              return { ok: true, redirecting: true };
            } catch (redirErr) {
              const redirCode = logAuthError('signInWithGoogle(redirect)', redirErr);
              const friendlyRedir = formatFriendlyAuthError(redirErr);
              if (!this.user) {
                this.lastAuthErrorCode = redirCode;
                this.lastAuthError = friendlyRedir;
                this._emit();
              }
              return { ok: false, code: redirCode, error: friendlyRedir };
            }
          }
          if (!shouldFallbackToSandbox(popupErr)) {
            const friendlyPopup = formatFriendlyAuthError(popupErr);
            if (!this.user) {
              this.lastAuthErrorCode = popupCode;
              this.lastAuthError = friendlyPopup;
              this._emit();
            }
            return { ok: false, code: popupCode, error: friendlyPopup };
          }
        }
        if (cred && cred.user) {
          this.sandboxAuth = false;
          this.lastAuthError = null;
          this.lastAuthErrorCode = null;
          this.user = {
            uid: cred.user.uid,
            email: cred.user.email || null,
            displayName: cred.user.displayName || null,
            isAnonymous: false,
            providerId: 'google',
          };
          await this._safePostLoginProfileSync(cred.user, cred.user.displayName || null, seedLocal);
          this._emit();
          return { ok: true, state: this.getState() };
        }
      }

      // 3. Offline / Unconfigured Sandbox Fallback
      const uid = `google_sim_${Date.now().toString(36)}`;
      const name = validateChampionName(seedLocal.displayName || 'ArcanePro').cleaned || 'ArcanePro';
      const code = this._claimSandboxFriendCode(uid, name);
      const profile = buildDefaultUserDoc(uid, name, 'google', code, seedLocal);
      this._saveSandboxAccount(uid, 'champion@arcane.local', null, profile);
      return {
        ok: true,
        sandbox: true,
        message: 'Signed in via Local Sandbox Preview.',
        state: this.getState(),
      };
    });
  }

  async sendPasswordReset(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return { ok: false, error: 'Enter your email address first.' };
    const { auth } = getFirebaseServices();
    if (auth && !this.sandboxAuth) {
      try {
        await sendPasswordResetEmail(auth, cleanEmail);
        return { ok: true, message: `Password reset email sent to ${cleanEmail}.` };
      } catch (err) {
        const code = logAuthError('sendPasswordReset', err);
        if (!shouldFallbackToSandbox(err)) {
          return { ok: false, code, error: formatFriendlyAuthError(err) };
        }
      }
    }
    return { ok: true, sandbox: true, message: `Sandbox mode: password reset instructions simulated for ${cleanEmail}.` };
  }

  async upgradeGuestToEmail(email, password, newName = '') {
    if (!this.user) return { ok: false, error: 'Sign in as Guest first.' };
    if (!this.user.isAnonymous) return { ok: false, error: 'Account is already permanently secured.' };
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return { ok: false, error: 'Please enter a valid email address.' };
    if (!password || String(password).length < 6) return { ok: false, error: 'Password must be at least 6 characters.' };

    let displayName = this.profile?.displayName || this.user.displayName || 'ArcaneHero';
    if (newName && newName.trim()) {
      const check = validateChampionName(newName);
      if (!check.valid) return { ok: false, error: check.error };
      displayName = check.cleaned;
    }

    const { auth, db } = getFirebaseServices();
    if (auth && auth.currentUser && !this.sandboxAuth) {
      try {
        const credential = EmailAuthProvider.credential(cleanEmail, password);
        const linked = await linkWithCredential(auth.currentUser, credential);
        await updateProfile(linked.user, { displayName }).catch(() => null);
        this.user = {
          uid: linked.user.uid,
          email: linked.user.email,
          displayName,
          isAnonymous: false,
          providerId: 'password',
        };
        if (this.profile) {
          const cleanUpgraded = sanitizeUserProfileForFirestore(
            {
              ...this.profile,
              displayName,
              displayNameLower: displayName.toLowerCase(),
              authProvider: 'password',
              updatedAtMs: Date.now(),
            },
            linked.user.uid,
            'password'
          );
          this.profile = cleanUpgraded;
          this._persistCloudCache(this.profile);
          if (db) {
            const userRef = doc(db, 'users', linked.user.uid);
            await withAuthTimeout(
              updateDoc(userRef, {
                displayName: cleanUpgraded.displayName,
                displayNameLower: cleanUpgraded.displayNameLower,
                authProvider: 'password',
                updatedAtMs: cleanUpgraded.updatedAtMs,
                updatedAt: serverTimestamp(),
              }).catch(() =>
                setDoc(userRef, {
                  ...cleanUpgraded,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                })
              ),
              5000,
              null
            );
          }
        } else {
          await this._ensureCloudProfile(linked.user, displayName);
        }
        this._emit();
        return { ok: true, state: this.getState() };
      } catch (err) {
        const code = logAuthError('upgradeGuestToEmail', err);
        if (!shouldFallbackToSandbox(err)) {
          return { ok: false, code, error: formatFriendlyAuthError(err) };
        }
      }
    }

    // Local Sandbox Guest Upgrade (preserves 100% of UID, currencies, upgrades, friends, HUD layouts)
    const users = readJsonStorage(SIM_USERS_KEY, {});
    if (Object.values(users).some((u) => u.email === cleanEmail && u.uid !== this.user.uid)) {
      return { ok: false, error: 'That email is already linked to another account.' };
    }
    const upgradedProfile = {
      ...(this.profile || buildDefaultUserDoc(this.user.uid, displayName, 'password', generateFriendCode())),
      displayName,
      displayNameLower: displayName.toLowerCase(),
      authProvider: 'password',
      updatedAtMs: Date.now(),
    };
    this._saveSandboxAccount(this.user.uid, cleanEmail, password, upgradedProfile);
    return { ok: true, sandbox: true, state: this.getState() };
  }

  async signOutUser() {
    if (!LOCAL_SANDBOX_MODE) {
      const { auth } = getFirebaseServices();
      if (auth && auth.currentUser) {
        await signOut(auth).catch(() => null);
      }
    }
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(SIM_SESSION_KEY);
    } catch {}
    this.user = null;
    this.profile = null;
    this._emit();
    return { ok: true, state: this.getState() };
  }

  async syncProfile(localData) {
    if (!this.user) return { ok: false, error: 'Not signed in.', mode: 'local' };
    const uid = this.user.uid;
    if (this._ensurePromises.has(uid)) {
      await this._ensurePromises.get(uid).catch(() => null);
    }
    if (this._bgPersistPromises.has(uid)) {
      await this._bgPersistPromises.get(uid).catch(() => null);
    }
    const provider =
      this.profile?.authProvider ||
      (this.user.isAnonymous ? 'anonymous' : this.user.providerId === 'google' ? 'google' : 'password');
    const friendCode =
      this.profile?.friendCode ||
      this._claimSandboxFriendCode(uid, localData.displayName || localData.playerName || 'ArcaneHero');
    const localNorm = buildDefaultUserDoc(
      uid,
      localData.displayName || localData.playerName || this.profile?.displayName || 'ArcaneHero',
      provider,
      friendCode,
      localData
    );
    const merged = sanitizeUserProfileForFirestore(
      mergeProfileConflict(localNorm, this.profile),
      uid,
      provider
    );
    merged.updatedAtMs = Date.now();
    this.profile = merged;

    const { db, auth } = getFirebaseServices();
    if (db && auth?.currentUser && !this.sandboxAuth) {
      const ref = doc(db, 'users', uid);
      let opType = OperationType.GET;
      try {
        let snap = await getDoc(ref);
        if (!snap.exists()) {
          opType = OperationType.CREATE;
          await setDoc(ref, {
            ...merged,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          this.lastSyncedAt = Date.now();
          this._persistCloudCache(merged);
          this._emit();
          return { ok: true, action: 'created', profile: merged, lastSyncedAt: this.lastSyncedAt };
        }
        let remote = snap.data() || {};
        // If local cache returned a pending serverTimestamp (null), fetch authoritative server doc
        // so we never overwrite an immutable server createdAt with a new serverTimestamp().
        if (!isFirestoreTimestamp(remote.createdAt) || !isFirestoreTimestamp(remote.updatedAt)) {
          try {
            const serverSnap = await withAuthTimeout(getDocFromServer(ref), 3500, null);
            if (serverSnap && serverSnap.exists()) {
              snap = serverSnap;
              remote = serverSnap.data() || {};
            }
          } catch {
            // Offline or unreachable — proceed with existing snapshot
          }
        }
        const buildMergedForRemote = (remoteDoc) => {
          const next = sanitizeUserProfileForFirestore(
            mergeProfileConflict(merged, remoteDoc),
            uid,
            remoteDoc.authProvider || provider
          );
          // Always preserve immutable remote identity/creation metadata when valid
          if (FRIEND_CODE_RE.test(String(remoteDoc.friendCode || ''))) {
            next.friendCode = remoteDoc.friendCode;
          }
          if (
            typeof remoteDoc.createdAtMs === 'number' &&
            Number.isFinite(remoteDoc.createdAtMs) &&
            remoteDoc.createdAtMs >= 0
          ) {
            next.createdAtMs = remoteDoc.createdAtMs;
          }
          next.updatedAtMs = Date.now();
          return next;
        };

        let finalMerged = buildMergedForRemote(remote);
        this.profile = finalMerged;
        opType = OperationType.UPDATE;

        const writeCleanRepair = async (sourceRemote = remote) => {
          let authoritativeRemote = sourceRemote;
          try {
            const serverSnap = await withAuthTimeout(getDocFromServer(ref), 3500, null);
            if (serverSnap && serverSnap.exists()) {
              authoritativeRemote = serverSnap.data() || sourceRemote;
            }
          } catch {
            // Fall back to provided remote snapshot
          }
          finalMerged = buildMergedForRemote(authoritativeRemote);
          this.profile = finalMerged;
          return setDoc(ref, {
            ...finalMerged,
            createdAt: isFirestoreTimestamp(authoritativeRemote.createdAt)
              ? authoritativeRemote.createdAt
              : serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        };

        if (hasCleanFirestoreUserSchema(remote, uid)) {
          try {
            await updateDoc(ref, {
              displayName: finalMerged.displayName,
              displayNameLower: finalMerged.displayNameLower,
              authProvider: finalMerged.authProvider,
              level: finalMerged.level,
              xp: finalMerged.xp,
              coins: finalMerged.coins,
              crystals: finalMerged.crystals,
              gems: finalMerged.gems,
              unlockedChampions: finalMerged.unlockedChampions,
              selectedChampion: finalMerged.selectedChampion,
              unlockedRunes: finalMerged.unlockedRunes,
              equippedRune: finalMerged.equippedRune,
              unlockedTrails: finalMerged.unlockedTrails,
              equippedTrail: finalMerged.equippedTrail,
              statTiers: finalMerged.statTiers,
              careerStats: finalMerged.careerStats,
              hudLayouts: finalMerged.hudLayouts,
              isPublic: true,
              updatedAtMs: finalMerged.updatedAtMs,
              updatedAt: serverTimestamp(),
            });
          } catch (updateErr) {
            if (String(updateErr?.code || '') === 'permission-denied') {
              await writeCleanRepair(remote);
            } else {
              throw updateErr;
            }
          }
        } else {
          // Repair legacy/extra-key documents cleanly into strict schema while preserving valid createdAt
          await writeCleanRepair(remote);
        }
        this.lastSyncedAt = Date.now();
        this._persistCloudCache(finalMerged);
        this._emit();
        return { ok: true, action: 'updated', profile: finalMerged, lastSyncedAt: this.lastSyncedAt };
      } catch (err) {
        this._persistCloudCache(merged);
        try {
          handleFirestoreError(err, opType, `users/${uid}`);
        } catch {
          // Persist locally so gameplay is never interrupted, without flipping sandboxAuth
        }
        this._emit();
        return {
          ok: false,
          action: 'cached_offline',
          profile: merged,
          error: formatFriendlyAuthError(err),
        };
      }
    }

    // Persist in local sandbox user store (keeps Friends/Leaderboard/Reload in sync)
    this.lastSyncedAt = Date.now();
    this._saveSandboxAccount(uid, this.user.email, null, merged);
    return { ok: true, action: 'sandbox_saved', profile: merged, lastSyncedAt: this.lastSyncedAt };
  }

  async updateDisplayName(newName) {
    if (!this.user) return { ok: false, error: 'Sign in first to edit your Champion Name.' };
    const check = validateChampionName(newName);
    if (!check.valid) return { ok: false, error: check.error };
    const clean = check.cleaned;
    const lower = clean.toLowerCase();
    const uid = this.user.uid;

    const { auth, db } = getFirebaseServices();
    if (auth && auth.currentUser && db && !this.sandboxAuth) {
      try {
        await updateProfile(auth.currentUser, { displayName: clean }).catch(() => null);
        try {
          await updateDoc(doc(db, 'users', uid), {
            displayName: clean,
            displayNameLower: lower,
            updatedAtMs: Date.now(),
            updatedAt: serverTimestamp(),
          });
        } catch (nameErr) {
          if (String(nameErr?.code || '') === 'permission-denied') {
            const repaired = await this.syncProfile({
              ...(this.profile || {}),
              displayName: clean,
              playerName: clean,
            });
            if (!repaired?.ok) throw nameErr;
          } else {
            throw nameErr;
          }
        }
        this.user = { ...this.user, displayName: clean };
        if (this.profile) {
          this.profile = { ...this.profile, displayName: clean, displayNameLower: lower, updatedAtMs: Date.now() };
          this.lastSyncedAt = Date.now();
          this._persistCloudCache(this.profile);
        }
        this._emit();
        return { ok: true, displayName: clean, state: this.getState() };
      } catch (err) {
        return { ok: false, error: formatFriendlyAuthError(err) };
      }
    }

    const updatedProfile = {
      ...(this.profile || buildDefaultUserDoc(uid, clean, 'anonymous', generateFriendCode())),
      displayName: clean,
      displayNameLower: lower,
      updatedAtMs: Date.now(),
    };
    const codes = readJsonStorage(SIM_CODES_KEY, {});
    if (updatedProfile.friendCode && codes[updatedProfile.friendCode]) {
      codes[updatedProfile.friendCode].displayName = clean;
      writeJsonStorage(SIM_CODES_KEY, codes);
    }
    this.lastSyncedAt = Date.now();
    this._saveSandboxAccount(uid, this.user.email, null, updatedProfile);
    return { ok: true, sandbox: true, displayName: clean, state: this.getState() };
  }

  /**
   * @param {{
   *   costCoins?: number,
   *   costCrystals?: number,
   *   costGems?: number,
   *   costXp?: number,
   *   unlockField?: string | null,
   *   unlockId?: string | null,
   *   equipField?: string | null,
   *   statKey?: string | null,
   *   nextTier?: number | null,
   *   patch?: Record<string, unknown>
   * }} [options]
   */
  async spendCurrencyTransaction({
    costCoins = 0,
    costCrystals = 0,
    costGems = 0,
    costXp = 0,
    unlockField = null,
    unlockId = null,
    equipField = null,
    statKey = null,
    nextTier = null,
    patch = {},
  } = {}) {
    const cCoins = Math.max(0, Math.floor(Number(costCoins) || 0));
    const cCrystals = Math.max(0, Math.floor(Number(costCrystals) || 0));
    const cGems = Math.max(0, Math.floor(Number(costGems) || 0));
    const cXp = Math.max(0, Math.floor(Number(costXp) || 0));
    const allowedUnlockFields = new Set(['unlockedChampions', 'unlockedRunes', 'unlockedTrails']);
    const allowedEquipFields = new Set(['selectedChampion', 'equippedRune', 'equippedTrail']);
    const allowedStatKeys = new Set(['PWR', 'FOC', 'AGI', 'VIT', 'maxHealth', 'movementSpeed', 'attackPower']);

    const computeNextPatch = (cur) => {
      const mergedPatch = { ...(patch && typeof patch === 'object' ? patch : {}) };
      if (unlockField && allowedUnlockFields.has(unlockField) && typeof unlockId === 'string' && unlockId.trim()) {
        const cleanId = unlockId.trim().slice(0, 32);
        const existingArr = Array.isArray(cur[unlockField]) ? cur[unlockField] : [];
        mergedPatch[unlockField] = Array.from(new Set([...existingArr, cleanId]));
      }
      if (equipField && allowedEquipFields.has(equipField) && typeof unlockId === 'string' && unlockId.trim()) {
        mergedPatch[equipField] = unlockId.trim().slice(0, 32);
      }
      if (statKey && allowedStatKeys.has(statKey) && Number.isFinite(Number(nextTier))) {
        const clampedTier = Math.max(0, Math.min(25, Math.floor(Number(nextTier))));
        mergedPatch.statTiers = {
          ...(cur.statTiers && typeof cur.statTiers === 'object' ? cur.statTiers : {}),
          [statKey]: clampedTier,
        };
      }
      return mergedPatch;
    };

    if (!this.user) {
      return { ok: true, localOnly: true };
    }
    const uid = this.user.uid;
    const { db, auth } = getFirebaseServices();
    if (db && auth?.currentUser && !this.sandboxAuth) {
      const ref = doc(db, 'users', uid);
      try {
        const resultProfile = await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) {
            throw new Error('Cloud profile not initialized.');
          }
          const cur = snap.data();
          const curCoins = Number(cur.coins || 0);
          const curCrystals = Number(cur.crystals || 0);
          const curGems = Number(cur.gems || 0);
          const curXp = Number(cur.xp || 0);
          if (curCoins < cCoins || curCrystals < cCrystals || curGems < cGems || (cXp > 0 && curXp < cXp)) {
            throw new Error('Insufficient currency balance.');
          }
          const resolvedPatch = computeNextPatch(cur);
          const nowMs = Date.now();
          const nextFields = {
            ...resolvedPatch,
            coins: curCoins - cCoins,
            crystals: curCrystals - cCrystals,
            gems: curGems - cGems,
            ...(cXp > 0 ? { xp: Math.max(0, curXp - cXp) } : {}),
            updatedAtMs: nowMs,
          };
          if (hasCleanFirestoreUserSchema(cur, uid)) {
            tx.update(ref, {
              ...nextFields,
              updatedAt: serverTimestamp(),
            });
            return {
              ...cur,
              ...nextFields,
            };
          }
          const repairedDoc = sanitizeUserProfileForFirestore(
            { ...cur, ...nextFields },
            uid,
            cur.authProvider || 'password'
          );
          if (FRIEND_CODE_RE.test(String(cur.friendCode || ''))) {
            repairedDoc.friendCode = cur.friendCode;
          }
          if (typeof cur.createdAtMs === 'number' && Number.isFinite(cur.createdAtMs) && cur.createdAtMs >= 0) {
            repairedDoc.createdAtMs = cur.createdAtMs;
          }
          repairedDoc.updatedAtMs = nowMs;
          tx.set(ref, {
            ...repairedDoc,
            createdAt: isFirestoreTimestamp(cur.createdAt) ? cur.createdAt : serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return repairedDoc;
        });
        this.profile = resultProfile;
        this.lastSyncedAt = Date.now();
        this._persistCloudCache(resultProfile);
        this._emit();
        return { ok: true, transactional: true, profile: resultProfile };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Transaction failed.' };
      }
    }

    // Atomic local sandbox balance verification + update
    const cur = this.profile || buildDefaultUserDoc(uid, this.user.displayName || 'ArcaneHero', 'anonymous', generateFriendCode());
    const curCoins = Number(cur.coins || 0);
    const curCrystals = Number(cur.crystals || 0);
    const curGems = Number(cur.gems || 0);
    const curXp = Number(cur.xp || 0);
    if (curCoins < cCoins || curCrystals < cCrystals || curGems < cGems || (cXp > 0 && curXp < cXp)) {
      return { ok: false, error: 'Insufficient currency balance.' };
    }
    const resolvedPatch = computeNextPatch(cur);
    const nextProfile = {
      ...cur,
      ...resolvedPatch,
      coins: curCoins - cCoins,
      crystals: curCrystals - cCrystals,
      gems: curGems - cGems,
      ...(cXp > 0 ? { xp: Math.max(0, curXp - cXp) } : {}),
      updatedAtMs: Date.now(),
    };
    this.lastSyncedAt = Date.now();
    this._saveSandboxAccount(uid, this.user.email, null, nextProfile);
    return { ok: true, sandbox: true, profile: nextProfile };
  }

  resetLocalCacheAndHud() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(CLOUD_CACHE_STORAGE_KEYS.profile);
        localStorage.removeItem(CLOUD_CACHE_STORAGE_KEYS.meta);
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('arcane_cloud_cache_') || k.startsWith('arcane_royale_hud_'))) {
            toRemove.push(k);
          }
        }
        toRemove.forEach((k) => localStorage.removeItem(k));
      }
    } catch {}
    return { ok: true };
  }
}

export const authService = new AuthServiceImpl();
