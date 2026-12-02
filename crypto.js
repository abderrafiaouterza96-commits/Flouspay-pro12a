/**
 * FlousPay v12.0 — Web Crypto & WebAuthn Security Module
 * Native ES Module (flat root structure).
 *
 * Features:
 * - PBKDF2 (100,000 iterations, SHA-256) key derivation -> 256-bit AES-GCM
 * - AES-GCM authenticated encryption/decryption (encryptPayload / decryptPayload)
 * - Persistent exponential brute-force lockout stored in IndexedDB ('security' store)
 * - Cryptographic WebAuthn bioRegister & bioUnlock linked to local key unwrapping
 * - Arabic-Indic & Persian digit normalization via nd()
 */

import { db } from './db.js';

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const AUTH_LOCK_KEY = 'auth_lock';
const BRUTEFORCE_KEY = 'bruteforce_state';
const SENTINEL_TEXT = 'FLOUSPAY_V12_KEY_VERIFIER';

// Exponential backoff durations (ms) starting from the 5th consecutive failed attempt
const LOCKOUT_SCHEDULE_MS = [
  30_000,      // 5th failure: 30s
  60_000,      // 6th failure: 1m
  120_000,     // 7th failure: 2m
  300_000,     // 8th failure: 5m
  900_000,     // 9th failure: 15m
  3_600_000    // 10th+ failure: 60m
];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getSubtle() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) requires a secure context (HTTPS or localhost).');
  }
  return subtle;
}

/**
 * Normalizes Arabic-Indic (٠-٩) and Persian/Extended Arabic-Indic (۰-۹) digits to Latin (0-9).
 * @param {string|number} raw
 * @returns {string}
 */
export function nd(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0))
    .trim();
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlToBytes(b64u) {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (b64u.length % 4)) % 4);
  return base64ToBytes(padded);
}

function constantTimeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Generates a cryptographically secure random salt encoded as Base64.
 * @param {number} byteLength
 * @returns {string}
 */
export function generateSalt(byteLength = SALT_BYTES) {
  const salt = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(salt);
  return bytesToBase64(salt);
}

/**
 * Derives a 256-bit AES-GCM CryptoKey from a 6-digit PIN (or password) via PBKDF2 (100k, SHA-256).
 * @param {string} rawPin
 * @param {string|Uint8Array} saltB64OrBytes
 * @param {{ usages?: string[], extractable?: boolean }} [options]
 * @returns {Promise<CryptoKey>}
 */
export async function deriveKeyFromPin(rawPin, saltB64OrBytes, options = {}) {
  const subtle = getSubtle();
  const normalizedPin = nd(rawPin);
  if (!normalizedPin || normalizedPin.length < 6) {
    throw new Error('PIN/password must be at least 6 characters.');
  }

  const saltBytes = typeof saltB64OrBytes === 'string'
    ? base64ToBytes(saltB64OrBytes)
    : new Uint8Array(saltB64OrBytes);

  const keyMaterial = await subtle.importKey(
    'raw',
    textEncoder.encode(normalizedPin),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const usages = options.usages || ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'];
  const extractable = Boolean(options.extractable);

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    extractable,
    usages
  );
}

/**
 * Checks whether a value is an encrypted FlousPay v12 cipher envelope.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isEncryptedPayload(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && value.__enc === true
    && typeof value.iv === 'string'
    && typeof value.data === 'string'
  );
}

/**
 * Encrypts a JSON-serializable object with AES-256-GCM.
 * @param {any} obj
 * @param {CryptoKey} cryptoKey
 * @returns {Promise<{ __enc: true, v: number, alg: string, iv: string, data: string }>}
 */
export async function encryptPayload(obj, cryptoKey) {
  if (!cryptoKey) throw new Error('Encryption key is required.');
  const subtle = getSubtle();
  const iv = new Uint8Array(IV_BYTES);
  globalThis.crypto.getRandomValues(iv);

  const plaintext = textEncoder.encode(JSON.stringify(obj));
  const ciphertextBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );

  return {
    __enc: true,
    v: 12,
    alg: 'AES-GCM',
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ciphertextBuffer))
  };
}

/**
 * Decrypts a cipher envelope produced by encryptPayload().
 * If passed a non-encrypted plaintext object (e.g. pre-PIN record), returns it as-is.
 * @param {any} cipherObj
 * @param {CryptoKey} cryptoKey
 * @returns {Promise<any>}
 */
export async function decryptPayload(cipherObj, cryptoKey) {
  if (cipherObj === null || cipherObj === undefined) return cipherObj;
  if (!isEncryptedPayload(cipherObj)) {
    return cipherObj;
  }
  if (!cryptoKey) throw new Error('Decryption key is required.');

  const subtle = getSubtle();
  const iv = base64ToBytes(cipherObj.iv);
  const data = base64ToBytes(cipherObj.data);

  const plaintextBuffer = await subtle.decrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    data
  );

  return JSON.parse(textDecoder.decode(plaintextBuffer));
}

async function generateMasterDek() {
  const subtle = getSubtle();
  // Extractable solely so it can be wrapped immediately by PBKDF2-KEK / WebAuthn-WrapKey
  return subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

async function wrapDek(dek, wrappingKey) {
  const subtle = getSubtle();
  const iv = new Uint8Array(IV_BYTES);
  globalThis.crypto.getRandomValues(iv);
  const wrapped = await subtle.wrapKey('raw', dek, wrappingKey, { name: 'AES-GCM', iv });
  return {
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(wrapped))
  };
}

async function unwrapDek(wrappedObj, unwrappingKey) {
  const subtle = getSubtle();
  const iv = base64ToBytes(wrappedObj.iv);
  const wrappedBytes = base64ToBytes(wrappedObj.data);
  return subtle.unwrapKey(
    'raw',
    wrappedBytes,
    unwrappingKey,
    { name: 'AES-GCM', iv },
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

// ---------------- Persistent Brute-Force Lockout (IndexedDB) ----------------

/**
 * Reads persistent PIN brute-force lockout state from IndexedDB ('security' store).
 * Survives page reloads and clearing localStorage.
 */
export async function getLockoutStatus() {
  const rec = await db.security.get(BRUTEFORCE_KEY);
  const now = Date.now();
  const failedCount = Number(rec?.failedCount) || 0;
  const lockedUntil = Number(rec?.lockedUntil) || 0;
  const remainingMs = Math.max(0, lockedUntil - now);

  return {
    isLocked: remainingMs > 0,
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    failedCount,
    lockedUntil,
    totalLockouts: Number(rec?.totalLockouts) || 0
  };
}

async function recordFailedAttempt() {
  const now = Date.now();
  const prev = (await db.security.get(BRUTEFORCE_KEY)) || {
    key: BRUTEFORCE_KEY,
    failedCount: 0,
    lockedUntil: 0,
    totalLockouts: 0
  };

  const nextCount = (Number(prev.failedCount) || 0) + 1;
  let nextLockedUntil = 0;
  let nextTotalLockouts = Number(prev.totalLockouts) || 0;

  if (nextCount >= 5) {
    const idx = Math.min(nextCount - 5, LOCKOUT_SCHEDULE_MS.length - 1);
    nextLockedUntil = now + LOCKOUT_SCHEDULE_MS[idx];
    nextTotalLockouts += 1;
  }

  await db.security.put({
    key: BRUTEFORCE_KEY,
    failedCount: nextCount,
    lockedUntil: nextLockedUntil,
    lastFailedAt: now,
    totalLockouts: nextTotalLockouts
  });

  const remainingMs = Math.max(0, nextLockedUntil - now);
  return {
    isLocked: remainingMs > 0,
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    failedCount: nextCount,
    lockedUntil: nextLockedUntil
  };
}

async function resetBruteForceState() {
  await db.security.put({
    key: BRUTEFORCE_KEY,
    failedCount: 0,
    lockedUntil: 0,
    lastFailedAt: 0,
    totalLockouts: 0
  });
}

// ---------------- PIN Lock Lifecycle ----------------

export async function hasPinLock() {
  const lock = await db.security.get(AUTH_LOCK_KEY);
  return Boolean(lock?.salt && lock?.pinWrappedDek && lock?.verifier);
}

/**
 * Configures a new 6-digit PIN (or password >= 6 chars).
 * Derives a PBKDF2 KEK, creates a 256-bit Master DEK, wraps DEK, and persists metadata in IndexedDB.
 * @param {string} rawPin
 * @returns {Promise<CryptoKey>} Live Master DEK
 */
export async function setupPinLock(rawPin) {
  const pin = nd(rawPin);
  if (pin.length < 6) {
    throw new Error('PIN must be at least 6 digits or characters.');
  }

  const salt = generateSalt();
  const kek = await deriveKeyFromPin(pin, salt);
  const dek = await generateMasterDek();
  const pinWrappedDek = await wrapDek(dek, kek);
  const verifier = await encryptPayload({ sentinel: SENTINEL_TEXT, v: 12 }, dek);

  const prev = (await db.security.get(AUTH_LOCK_KEY)) || {};
  await db.security.put({
    ...prev,
    key: AUTH_LOCK_KEY,
    salt,
    iterations: PBKDF2_ITERATIONS,
    pinWrappedDek,
    verifier,
    pinVersion: 12,
    updatedAt: Date.now()
  });

  await resetBruteForceState();
  return dek;
}

/**
 * Verifies the user's PIN against PBKDF2-wrapped DEK while enforcing persistent exponential lockout.
 * @param {string} rawPin
 * @returns {Promise<{ ok: boolean, key?: CryptoKey, locked?: boolean, remainingMs?: number, remainingSeconds?: number, failedCount?: number, error?: string }>}
 */
export async function verifyPin(rawPin) {
  const lockStatus = await getLockoutStatus();
  if (lockStatus.isLocked) {
    return {
      ok: false,
      locked: true,
      remainingMs: lockStatus.remainingMs,
      remainingSeconds: lockStatus.remainingSeconds,
      failedCount: lockStatus.failedCount,
      error: 'LOCKED_OUT'
    };
  }

  const lockRec = await db.security.get(AUTH_LOCK_KEY);
  if (!lockRec?.salt || !lockRec?.pinWrappedDek || !lockRec?.verifier) {
    return { ok: false, error: 'NO_PIN_CONFIGURED' };
  }

  const pin = nd(rawPin);
  if (pin.length < 6) {
    const fail = await recordFailedAttempt();
    return {
      ok: false,
      locked: fail.isLocked,
      remainingMs: fail.remainingMs,
      remainingSeconds: fail.remainingSeconds,
      failedCount: fail.failedCount,
      error: 'INVALID_PIN'
    };
  }

  try {
    const kek = await deriveKeyFromPin(pin, lockRec.salt);
    const dek = await unwrapDek(lockRec.pinWrappedDek, kek);
    const decoded = await decryptPayload(lockRec.verifier, dek);
    if (decoded?.sentinel !== SENTINEL_TEXT) {
      throw new Error('Verifier mismatch');
    }
    await resetBruteForceState();
    return { ok: true, key: dek, locked: false, failedCount: 0 };
  } catch (_err) {
    const fail = await recordFailedAttempt();
    return {
      ok: false,
      locked: fail.isLocked,
      remainingMs: fail.remainingMs,
      remainingSeconds: fail.remainingSeconds,
      failedCount: fail.failedCount,
      error: fail.isLocked ? 'LOCKED_OUT' : 'INVALID_PIN'
    };
  }
}

/**
 * Changes the PIN by unwrapping and re-wrapping the existing Master DEK (no re-encryption of records needed).
 * @param {string} oldRawPin
 * @param {string} newRawPin
 * @returns {Promise<{ ok: boolean, key?: CryptoKey, locked?: boolean, remainingSeconds?: number, error?: string }>}
 */
export async function changePinLock(oldRawPin, newRawPin) {
  const newPin = nd(newRawPin);
  if (newPin.length < 6) {
    return { ok: false, error: 'PIN_TOO_SHORT' };
  }

  const check = await verifyPin(oldRawPin);
  if (!check.ok || !check.key) {
    return check;
  }

  const newSalt = generateSalt();
  const newKek = await deriveKeyFromPin(newPin, newSalt);
  const newWrappedDek = await wrapDek(check.key, newKek);

  const prev = (await db.security.get(AUTH_LOCK_KEY)) || {};
  await db.security.put({
    ...prev,
    key: AUTH_LOCK_KEY,
    salt: newSalt,
    iterations: PBKDF2_ITERATIONS,
    pinWrappedDek: newWrappedDek,
    pinVersion: 12,
    updatedAt: Date.now()
  });

  return { ok: true, key: check.key };
}

/**
 * Disables PIN & biometric lock after verifying the current PIN.
 * @param {string} currentRawPin
 */
export async function disablePinLock(currentRawPin) {
  const check = await verifyPin(currentRawPin);
  if (!check.ok) return check;

  await db.security.delete(AUTH_LOCK_KEY);
  await resetBruteForceState();
  return { ok: true, oldKey: check.key };
}

/**
 * Clears all security lock state (used after Google re-auth recovery or full local wipe).
 */
export async function clearSecurityLock() {
  await db.security.delete(AUTH_LOCK_KEY);
  await resetBruteForceState();
}

// ---------------- Cryptographic WebAuthn Biometrics ----------------

export async function isBiometricAvailable() {
  if (!globalThis.isSecureContext || typeof globalThis.PublicKeyCredential === 'undefined') {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch (_err) {
    return false;
  }
}

export async function hasBiometricEnabled() {
  const lockRec = await db.security.get(AUTH_LOCK_KEY);
  return Boolean(lockRec?.bioId && (lockRec?.bioWrappedDek || lockRec?.bioPrfWrappedDek));
}

async function derivePrfWrapKey(prfFirstBytes, saltBytes) {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    new Uint8Array(prfFirstBytes),
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(saltBytes),
      info: textEncoder.encode('FlousPay-v12-WebAuthn-DEK-Wrap')
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  );
}

// Converts ASN.1 DER ECDSA signature (WebAuthn ES256) to IEEE P1363 raw (r || s) for Web Crypto
function derToP1363(der, partLen = 32) {
  if (der[0] !== 0x30) return der;
  let offset = 2;
  if (der[1] & 0x80) {
    offset = 2 + (der[1] & 0x7f);
  }
  if (der[offset] !== 0x02) throw new Error('Invalid DER signature (r)');
  const rLen = der[offset + 1];
  const rStart = offset + 2;
  const rBytes = der.subarray(rStart, rStart + rLen);

  const sTagIdx = rStart + rLen;
  if (der[sTagIdx] !== 0x02) throw new Error('Invalid DER signature (s)');
  const sLen = der[sTagIdx + 1];
  const sStart = sTagIdx + 2;
  const sBytes = der.subarray(sStart, sStart + sLen);

  const out = new Uint8Array(partLen * 2);
  const rTrim = rBytes.length > partLen ? rBytes.subarray(rBytes.length - partLen) : rBytes;
  const sTrim = sBytes.length > partLen ? sBytes.subarray(sBytes.length - partLen) : sBytes;
  out.set(rTrim, partLen - rTrim.length);
  out.set(sTrim, partLen * 2 - sTrim.length);
  return out;
}

async function verifyWebAuthnAssertion({ assertion, expectedChallenge, expectedRpId, storedPubKeyB64, storedPubAlg }) {
  const subtle = getSubtle();
  const resp = assertion.response;

  // 1. Verify clientDataJSON
  const clientData = JSON.parse(textDecoder.decode(resp.clientDataJSON));
  if (clientData.type !== 'webauthn.get') {
    throw new Error('Invalid WebAuthn ceremony type');
  }
  if (clientData.challenge !== bytesToBase64Url(expectedChallenge)) {
    throw new Error('WebAuthn challenge mismatch');
  }
  if (clientData.origin !== window.location.origin) {
    throw new Error('WebAuthn origin mismatch');
  }

  // 2. Verify authenticatorData: RP ID hash + User Present (0x01) + User Verified (0x04)
  const authData = new Uint8Array(resp.authenticatorData);
  if (authData.length < 37) throw new Error('Malformed authenticatorData');

  const expectedRpHash = new Uint8Array(
    await subtle.digest('SHA-256', textEncoder.encode(expectedRpId))
  );
  if (!constantTimeEqual(authData.subarray(0, 32), expectedRpHash)) {
    throw new Error('RP ID hash mismatch');
  }

  const flags = authData[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent || !userVerified) {
    throw new Error('Biometric user verification required');
  }

  // 3. Verify signature against stored SPKI public key if browser exposed getPublicKey() during registration
  if (storedPubKeyB64 && (storedPubAlg === -7 || storedPubAlg === -257)) {
    const spkiBytes = base64ToBytes(storedPubKeyB64);
    const clientDataHash = new Uint8Array(await subtle.digest('SHA-256', resp.clientDataJSON));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);

    let sigBytes = new Uint8Array(resp.signature);
    let verifyAlg;
    let importAlg;

    if (storedPubAlg === -7) {
      importAlg = { name: 'ECDSA', namedCurve: 'P-256' };
      verifyAlg = { name: 'ECDSA', hash: 'SHA-256' };
      sigBytes = derToP1363(sigBytes, 32);
    } else {
      importAlg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
      verifyAlg = { name: 'RSASSA-PKCS1-v1_5' };
    }

    const pubKey = await subtle.importKey('spki', spkiBytes, importAlg, false, ['verify']);
    const valid = await subtle.verify(verifyAlg, pubKey, sigBytes, signedData);
    if (!valid) {
      throw new Error('Biometric signature verification failed');
    }
  }
}

/**
 * Registers platform biometric credential (WebAuthn) and binds it to cryptographic DEK unwrapping.
 * Uses WebAuthn PRF key derivation when supported, plus a non-extractable IndexedDB CryptoKey wrapper.
 * @param {CryptoKey} dek Unlocked 256-bit Master DEK
 * @param {string} [userLabel]
 */
export async function bioRegister(dek, userLabel = 'FlousPay') {
  if (!dek) throw new Error('App must be unlocked with PIN before enabling biometrics.');
  const available = await isBiometricAvailable();
  if (!available) throw new Error('Platform biometrics unavailable on this device.');

  const subtle = getSubtle();
  const challenge = new Uint8Array(32);
  const userId = new Uint8Array(16);
  const prfSalt = new Uint8Array(32);
  globalThis.crypto.getRandomValues(challenge);
  globalThis.crypto.getRandomValues(userId);
  globalThis.crypto.getRandomValues(prfSalt);

  const rpId = window.location.hostname || 'localhost';
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'FlousPay', id: rpId },
      user: {
        id: userId,
        name: userLabel,
        displayName: userLabel
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256
        { type: 'public-key', alg: -257 }  // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'discouraged'
      },
      timeout: 60_000,
      attestation: 'none',
      extensions: {
        prf: { eval: { first: prfSalt } }
      }
    }
  });

  if (!credential) throw new Error('Biometric registration cancelled.');

  const bioId = bytesToBase64(new Uint8Array(credential.rawId));
  let bioPubKey = null;
  let bioPubAlg = null;
  if (typeof credential.response?.getPublicKey === 'function') {
    const spki = credential.response.getPublicKey();
    if (spki) {
      bioPubKey = bytesToBase64(new Uint8Array(spki));
      bioPubAlg = typeof credential.response.getPublicKeyAlgorithm === 'function'
        ? credential.response.getPublicKeyAlgorithm()
        : -7;
    }
  }

  // Non-extractable local unwrapping key stored safely as a CryptoKey object in IndexedDB
  const bioWrapKey = await subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  );
  const bioWrappedDek = await wrapDek(dek, bioWrapKey);

  // Hardware-backed WebAuthn PRF wrapping if authenticator returned PRF output
  const extResults = typeof credential.getClientExtensionResults === 'function'
    ? credential.getClientExtensionResults()
    : {};
  let bioPrfWrappedDek = null;
  let bioPrfSalt = null;
  const prfFirst = extResults?.prf?.results?.first;
  if (prfFirst) {
    bioPrfSalt = bytesToBase64(prfSalt);
    const prfKey = await derivePrfWrapKey(prfFirst, prfSalt);
    bioPrfWrappedDek = await wrapDek(dek, prfKey);
  }

  const prev = (await db.security.get(AUTH_LOCK_KEY)) || {};
  await db.security.put({
    ...prev,
    key: AUTH_LOCK_KEY,
    bioId,
    bioRpId: rpId,
    bioPubKey,
    bioPubAlg,
    bioWrapKey,
    bioWrappedDek,
    bioPrfSalt,
    bioPrfWrappedDek,
    updatedAt: Date.now()
  });

  return { ok: true, bioId, prfEnabled: Boolean(bioPrfWrappedDek) };
}

/**
 * Unlocks FlousPay using WebAuthn biometric assertion, verifies cryptographic proof,
 * and unwraps the local Master DEK.
 * @returns {Promise<{ ok: boolean, key?: CryptoKey, cancelled?: boolean, error?: string }>}
 */
export async function bioUnlock() {
  const lockRec = await db.security.get(AUTH_LOCK_KEY);
  if (!lockRec?.bioId || (!lockRec.bioWrappedDek && !lockRec.bioPrfWrappedDek)) {
    return { ok: false, error: 'BIOMETRIC_NOT_CONFIGURED' };
  }

  const available = await isBiometricAvailable();
  if (!available) {
    return { ok: false, error: 'BIOMETRIC_UNAVAILABLE' };
  }

  const challenge = new Uint8Array(32);
  globalThis.crypto.getRandomValues(challenge);
  const rpId = lockRec.bioRpId || window.location.hostname || 'localhost';

  const publicKeyOptions = {
    challenge,
    rpId,
    allowCredentials: [
      {
        type: 'public-key',
        id: base64ToBytes(lockRec.bioId),
        transports: ['internal']
      }
    ],
    userVerification: 'required',
    timeout: 60_000
  };

  if (lockRec.bioPrfSalt) {
    publicKeyOptions.extensions = {
      prf: {
        eval: { first: base64ToBytes(lockRec.bioPrfSalt) }
      }
    };
  }

  let assertion;
  try {
    assertion = await navigator.credentials.get({ publicKey: publicKeyOptions });
  } catch (err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'AbortError' || name === 'InvalidStateError') {
      return { ok: false, cancelled: true, error: name };
    }
    return { ok: false, error: err?.message || 'BIOMETRIC_FAILED' };
  }

  if (!assertion) {
    return { ok: false, cancelled: true, error: 'BIOMETRIC_CANCELLED' };
  }

  try {
    const returnedId = bytesToBase64(new Uint8Array(assertion.rawId));
    if (returnedId !== lockRec.bioId) {
      throw new Error('Credential ID mismatch');
    }

    await verifyWebAuthnAssertion({
      assertion,
      expectedChallenge: challenge,
      expectedRpId: rpId,
      storedPubKeyB64: lockRec.bioPubKey,
      storedPubAlg: lockRec.bioPubAlg
    });

    let dek = null;
    const extResults = typeof assertion.getClientExtensionResults === 'function'
      ? assertion.getClientExtensionResults()
      : {};
    const prfFirst = extResults?.prf?.results?.first;

    if (prfFirst && lockRec.bioPrfWrappedDek && lockRec.bioPrfSalt) {
      const prfKey = await derivePrfWrapKey(prfFirst, base64ToBytes(lockRec.bioPrfSalt));
      dek = await unwrapDek(lockRec.bioPrfWrappedDek, prfKey);
    } else if (lockRec.bioWrapKey && lockRec.bioWrappedDek) {
      dek = await unwrapDek(lockRec.bioWrappedDek, lockRec.bioWrapKey);
    }

    if (!dek) {
      throw new Error('Unable to unwrap local encryption key');
    }

    // Verify unwrapped key against stored sentinel
    const decoded = await decryptPayload(lockRec.verifier, dek);
    if (decoded?.sentinel !== SENTINEL_TEXT) {
      throw new Error('Key verifier failed');
    }

    await resetBruteForceState();
    return { ok: true, key: dek };
  } catch (err) {
    return { ok: false, error: err?.message || 'BIOMETRIC_VERIFICATION_FAILED' };
  }
}

export async function disableBiometric() {
  const prev = await db.security.get(AUTH_LOCK_KEY);
  if (!prev) return;
  const next = { ...prev, updatedAt: Date.now() };
  delete next.bioId;
  delete next.bioRpId;
  delete next.bioPubKey;
  delete next.bioPubAlg;
  delete next.bioWrapKey;
  delete next.bioWrappedDek;
  delete next.bioPrfSalt;
  delete next.bioPrfWrappedDek;
  await db.security.put(next);
}
