import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  MAX_DIAGNOSTIC_ENTRIES,
  REQUIRED_12_IMAGE_ASSETS,
  clearDiagnosticEvents,
  getDiagnosticEvents,
  recordDiagnosticEvent,
  redactEmail,
  redactUid,
  redactApiKey,
  redactSensitiveText,
  registerKnownUid,
  collect12AssetLoadTable,
  generateDebugMarkdownReport,
} from '../debugReport.js';

import {
  PUBLIC_ARCANE_FIREBASE_FALLBACK,
  resolveFirebaseConfig,
  isValidRecaptchaSiteKey,
  initSafeAppCheck,
} from '../firebaseConfig.js';

import {
  AUTH_SAFETY_TIMEOUT_MS,
  authService,
  formatFriendlyAuthError,
  shouldFallbackToRedirect,
} from '../authService.js';

test('Part A.1: resolveFirebaseConfig falls back to public live Firebase config when VITE_FIREBASE_* vars are empty or missing', () => {
  const fromEmpty = resolveFirebaseConfig({});
  assert.equal(fromEmpty.projectId, PUBLIC_ARCANE_FIREBASE_FALLBACK.projectId);
  assert.equal(fromEmpty.authDomain, PUBLIC_ARCANE_FIREBASE_FALLBACK.authDomain);
  assert.ok(fromEmpty.apiKey.startsWith('AIza'));
  assert.equal(fromEmpty.apiKey, PUBLIC_ARCANE_FIREBASE_FALLBACK.apiKey);

  const fromBlankStrings = resolveFirebaseConfig({
    VITE_FIREBASE_API_KEY: '   ',
    VITE_FIREBASE_PROJECT_ID: '',
    VITE_FIREBASE_AUTH_DOMAIN: '  ',
  });
  assert.equal(fromBlankStrings.projectId, PUBLIC_ARCANE_FIREBASE_FALLBACK.projectId);
  assert.equal(fromBlankStrings.authDomain, PUBLIC_ARCANE_FIREBASE_FALLBACK.authDomain);
  assert.equal(fromBlankStrings.apiKey, PUBLIC_ARCANE_FIREBASE_FALLBACK.apiKey);

  const fromCustomEnv = resolveFirebaseConfig({
    VITE_FIREBASE_PROJECT_ID: 'custom-proj',
    VITE_FIREBASE_AUTH_DOMAIN: 'custom-proj.firebaseapp.com',
  });
  assert.equal(fromCustomEnv.projectId, 'custom-proj');
  assert.equal(fromCustomEnv.authDomain, 'custom-proj.firebaseapp.com');
  assert.equal(fromCustomEnv.apiKey, PUBLIC_ARCANE_FIREBASE_FALLBACK.apiKey);
});

test('Part A.2: Safe App Check guard skips initialization when site key is missing, placeholder, or in headless Node', () => {
  assert.equal(isValidRecaptchaSiteKey(''), false);
  assert.equal(isValidRecaptchaSiteKey('   '), false);
  assert.equal(isValidRecaptchaSiteKey('short-key'), false);
  assert.equal(isValidRecaptchaSiteKey('YOUR_RECAPTCHA_V3_SITE_KEY_PLACEHOLDER'), false);
  assert.equal(isValidRecaptchaSiteKey('6LcValidRecaptchaSiteKeyExample123456789'), true);

  const skippedMissingKey = initSafeAppCheck({ name: 'mockApp' }, '', true);
  assert.equal(skippedMissingKey.configured, false);
  assert.equal(skippedMissingKey.instance, null);

  const skippedPlaceholder = initSafeAppCheck(
    { name: 'mockApp' },
    'YOUR_RECAPTCHA_SITE_KEY_PLACEHOLDER_12345',
    true,
  );
  assert.equal(skippedPlaceholder.configured, false);
  assert.equal(skippedPlaceholder.instance, null);

  const skippedNoWindow = initSafeAppCheck(
    { name: 'mockApp' },
    '6LcValidRecaptchaSiteKeyExample123456789',
    false,
  );
  assert.equal(skippedNoWindow.configured, false);
  assert.ok(skippedNoWindow.status.includes('Skipped'));
});

test('Part A.3: shouldFallbackToRedirect returns true ONLY for auth/popup-blocked and auth/operation-not-supported-in-this-environment', () => {
  assert.equal(shouldFallbackToRedirect({ code: 'auth/popup-blocked' }), true);
  assert.equal(
    shouldFallbackToRedirect({ code: 'auth/operation-not-supported-in-this-environment' }),
    true,
  );

  // Must NOT redirect-loop on user close, unauthorized domain, network failure, or app-check errors
  assert.equal(shouldFallbackToRedirect({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/cancelled-popup-request' }), false);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/unauthorized-domain' }), false);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/network-request-failed' }), false);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/app-check-token-is-invalid' }), false);
  assert.equal(shouldFallbackToRedirect(null), false);
});

test('Part A.4: authInFlight always resets to false on error or timeout, and post-login Firestore sync failure never rolls back auth', async () => {
  assert.equal(AUTH_SAFETY_TIMEOUT_MS, 15000);
  assert.equal(authService.authInFlight, false);

  // 1. Verify _runAuthFlowWithSafetyTimeout resets authInFlight on thrown exception
  const thrownRes = await authService._runAuthFlowWithSafetyTimeout(
    'TestThrowAuth',
    async () => {
      assert.equal(authService.authInFlight, true);
      const err = new Error('Simulated popup failure') as Error & { code?: string };
      err.code = 'auth/network-request-failed';
      throw err;
    },
    200,
  );
  assert.equal(authService.authInFlight, false);
  assert.equal(thrownRes.ok, false);
  assert.equal(thrownRes.code, 'auth/network-request-failed');
  assert.ok(String(thrownRes.error).includes('auth/network-request-failed'));

  // 2. Verify _runAuthFlowWithSafetyTimeout enforces timeout and resets authInFlight to false
  const timeoutRes = await authService._runAuthFlowWithSafetyTimeout(
    'TestHangingAuth',
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ ok: true }), 500);
      }),
    40,
  );
  assert.equal(authService.authInFlight, false);
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.code, 'auth/timeout');
  assert.ok(String(timeoutRes.error).includes('auth/timeout'));

  // 3. Verify _safePostLoginProfileSync catches Firestore permission/offline errors without rolling back authService.user
  clearDiagnosticEvents();
  const origSyncFn = authService._ensureCloudProfile;
  const prevUser = authService.user;
  const prevProfile = authService.profile;
  try {
    authService.profile = null;
    authService._ensureCloudProfile = async () => {
      const err = new Error('Missing or insufficient permissions.') as Error & { code?: string };
      err.code = 'firestore/permission-denied';
      throw err;
    };
    const mockFbUser = {
      uid: 'FQKmHcc6crf69SsKIZJ740Y4dFo1',
      email: 'bakwas12345678901@gmail.com',
      displayName: 'ZakiHero',
      isAnonymous: false,
      providerData: [{ providerId: 'google.com' }],
    };
    const syncedProfile = await authService._safePostLoginProfileSync(
      mockFbUser,
      'ZakiHero',
      { level: 12, coins: 1500 },
      {},
    );
    assert.ok(syncedProfile, 'Fallback profile should be created even when Firestore rejects sync');
    assert.ok(authService.user, 'authService.user must remain signed in after Firestore sync failure');
    assert.equal(authService.user.uid, 'FQKmHcc6crf69SsKIZJ740Y4dFo1');
    assert.equal(authService.profile.displayName, 'ZakiHero');

    const events = getDiagnosticEvents();
    assert.ok(
      events.some((e) => e.category === 'firestore' && e.code === 'firestore/permission-denied'),
      'Post-login Firestore failure must be recorded in debugReport.js ring buffer',
    );
  } finally {
    authService._ensureCloudProfile = origSyncFn;
    authService.user = prevUser;
    authService.profile = prevProfile;
  }

  // 4. Verify formatFriendlyAuthError always includes exact Firebase error code
  const friendlyMsg = formatFriendlyAuthError({
    code: 'auth/unauthorized-domain',
    message: 'Domain not authorized',
  });
  assert.ok(friendlyMsg.includes('auth/unauthorized-domain'));
  assert.ok(friendlyMsg.includes('Authorized domains'));
});

test('Part B.5: debugReport.js ring buffer caps strictly at 80 entries (oldest dropped first)', () => {
  clearDiagnosticEvents();
  assert.equal(MAX_DIAGNOSTIC_ENTRIES, 80);

  for (let i = 1; i <= 105; i++) {
    recordDiagnosticEvent('test-cat', `Diagnostic entry #${i}`, `test/code-${i}`, 'WARN');
  }

  const events = getDiagnosticEvents();
  assert.equal(events.length, 80, 'Ring buffer must cap strictly at 80 entries');
  assert.equal(events[0].code, 'test/code-26', 'Oldest 25 entries (1..25) must be dropped first');
  assert.equal(events[79].code, 'test/code-105', 'Newest entry (#105) must be at the tail');
});

test('Part B.6: Privacy & Secret Redaction masks emails, UIDs, passwords, Bearer/JWT tokens, and AIza API keys', () => {
  assert.equal(redactEmail('bakwas12345678901@gmail.com'), 'b***@gmail.com');
  assert.equal(redactUid('FQKmHcc6crf69SsKIZJ740Y4dFo1'), 'FQKmHc...');
  assert.equal(redactApiKey('AIzaSyD4CEk6p9T2cR36k4uF8v1234567890abc'), 'AIzaSy...');

  registerKnownUid('FQKmHcc6crf69SsKIZJ740Y4dFo1');
  const rawLeak = [
    'User bakwas12345678901@gmail.com failed update on users/FQKmHcc6crf69SsKIZJ740Y4dFo1',
    'apiKey=AIzaSyD4CEk6p9T2cR36k4uF8v1234567890abc',
    '"password": "MySuperSecretPassword123!"',
    'Authorization: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ].join(' | ');

  const scrubbed = redactSensitiveText(rawLeak);
  assert.ok(!scrubbed.includes('bakwas12345678901@gmail.com'), 'Full email must not appear');
  assert.ok(scrubbed.includes('b***@gmail.com'), 'Redacted email pattern must appear');
  assert.ok(!scrubbed.includes('FQKmHcc6crf69SsKIZJ740Y4dFo1'), 'Full UID must not appear');
  assert.ok(scrubbed.includes('FQKmHc...'), 'Redacted UID (first 6 chars + ...) must appear');
  assert.ok(!scrubbed.includes('AIzaSyD4CEk6p9T2cR36k4uF8v1234567890abc'), 'Full AIza key must not appear');
  assert.ok(scrubbed.includes('AIzaSy...'), 'Redacted AIza key (first 6 chars + ...) must appear');
  assert.ok(!scrubbed.includes('MySuperSecretPassword123!'), 'Password value must not appear');
  assert.ok(!scrubbed.includes('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9'), 'JWT token must not appear');
});

test('Part B.7: generateDebugMarkdownReport outputs all 5 required sections and 12-asset table cleanly in headless Node', () => {
  clearDiagnosticEvents();
  recordDiagnosticEvent(
    'auth',
    'Sign-in failed for player@example.com with key AIzaSyD4CEk6p9T2cR36k4uF8v1234567890abc',
    'auth/unauthorized-domain',
    'ERROR',
  );

  const table = collect12AssetLoadTable({
    images: {
      portrait_BERSERKER: { complete: true, naturalWidth: 256, naturalHeight: 256 },
    },
    failed: new Set(['sprite_SHADOW']),
  });
  assert.equal(table.length, 12);
  assert.equal(REQUIRED_12_IMAGE_ASSETS.length, 12);
  assert.equal(table[0].file, 'Beserker_Portrait.png');
  assert.equal(table[0].status, 'OK');
  assert.equal(table[0].dimensions, '256x256');
  const shadowSprite = table.find((r) => r.file === 'Shadow_Sprite.png');
  assert.equal(shadowSprite?.status, 'Failed');

  const md = generateDebugMarkdownReport({
    uid: 'FQKmHcc6crf69SsKIZJ740Y4dFo1',
    email: 'player@example.com',
    lastAuthErrorCode: 'auth/unauthorized-domain',
  });

  assert.ok(md.includes('## 1. Build & Sync Snapshot'));
  assert.ok(md.includes('## 2. Device & Match FPS Telemetry'));
  assert.ok(md.includes('## 3. Firebase & Auth Diagnostics'));
  assert.ok(md.includes('## 4. 12-Asset Load Table'));
  assert.ok(md.includes('## 5. Recent Errors & Warnings (Max 80)'));

  // Verify all 12 asset filenames appear in the markdown table
  for (const item of REQUIRED_12_IMAGE_ASSETS) {
    assert.ok(md.includes(item.file), `Markdown report must list ${item.file}`);
  }

  // Verify sensitive data is redacted inside the generated report
  assert.ok(!md.includes('player@example.com'));
  assert.ok(md.includes('p***@example.com'));
  assert.ok(!md.includes('FQKmHcc6crf69SsKIZJ740Y4dFo1'));
  assert.ok(md.includes('FQKmHc...'));
  assert.ok(!md.includes('AIzaSyD4CEk6p9T2cR36k4uF8v1234567890abc'));
  assert.ok(md.includes('AIzaSy...'));
});

test('Part B.8: index.html wires Copy/Download .md buttons in both Login error banner and Settings -> Save Data with zero per-frame diagnostic work', () => {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert.ok(html.includes('id="btn-copy-debug-md"'), 'Settings -> Save Data must include #btn-copy-debug-md');
  assert.ok(html.includes('id="btn-download-debug-md"'), 'Settings -> Save Data must include #btn-download-debug-md');
  assert.ok(html.includes('id="btn-auth-copy-debug-md"'), 'Login error banner must render #btn-auth-copy-debug-md');
  assert.ok(html.includes('id="btn-auth-download-debug-md"'), 'Login error banner must render #btn-auth-download-debug-md');
  assert.ok(html.includes('Copied .md log!'), 'Copy action must show "Copied .md log!" confirmation toast');

  // Verify gameLoop has zero debugReport calls so 4GB RAM mobile frame budget is untouched
  const loopStart = html.indexOf('function gameLoop(currentTime)');
  const loopEnd = html.indexOf('function unlockAudioOnGesture()');
  assert.ok(loopStart > 0 && loopEnd > loopStart);
  const loopBody = html.slice(loopStart, loopEnd);
  assert.ok(
    !loopBody.includes('__AR_DEBUG_REPORT__') && !loopBody.includes('generateDebugMarkdownReport'),
    'gameLoop must not invoke debugReport or allocate diagnostic objects per frame',
  );
});

test('Firestore Regression: fallback friendCode never produces forbidden I/O chars and firestore.rules enforces strict owner + timestamp integrity', () => {
  const uidWithForbiddenSuffix = 'FQKmHcc6crf69SsKIZJ740Y4dFo1';
  const fallback = `ARC-${uidWithForbiddenSuffix
    .slice(-4)
    .toUpperCase()
    .replace(/[^A-HJ-NP-Z2-9]/g, 'X')
    .padEnd(4, 'X')}`;
  assert.match(fallback, /^ARC-[A-HJ-NP-Z2-9]{4}$/, 'Fallback friendCode must match Firestore regex');
  assert.ok(!fallback.includes('O') && !fallback.includes('I'), 'Fallback friendCode must exclude I and O');

  const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/authService.js'), 'utf8');
  assert.ok(
    authSrc.includes('replace(/[^A-HJ-NP-Z2-9]/g'),
    'src/authService.js must use [^A-HJ-NP-Z2-9] for fallback friend codes',
  );
  assert.ok(
    authSrc.includes('getDocFromServer'),
    'src/authService.js must fetch authoritative server timestamps via getDocFromServer before schema repair',
  );

  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('allow read, write: if false;'), 'Default-deny catch-all must remain intact');
  assert.ok(rules.includes('function isOwner(userId)'), 'Owner ownership guard must remain intact');
  assert.ok(rules.includes('function isValidUserProfile(data)'), 'Strict UserProfile schema validator must remain intact');
  assert.ok(rules.includes('function isStandardUserProfileUpdate()'), 'Standard update guard must remain intact');
  assert.ok(rules.includes('function isLegacyUserSchemaRepair()'), 'Legacy repair guard must remain intact');
  assert.ok(
    rules.includes("'createdAtMs' in incoming() && incoming().createdAtMs == existing().createdAtMs"),
    'createdAtMs immutability check must guard membership before property access',
  );
  assert.ok(
    rules.includes('incoming().createdAt == request.time'),
    'Legacy repair must enforce server request.time when existing createdAt is missing/invalid',
  );
});

