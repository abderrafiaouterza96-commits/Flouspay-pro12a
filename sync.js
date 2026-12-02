/**
 * FlousPay v12.0 — Real-Time Cloud Sync, Auth & Receipt Storage Module
 * Native ES Module (flat root structure).
 *
 * Uses Firebase 10.14.1 modular ESM from gstatic.com:
 * - IndexedDB offline persistence + targeted onSnapshot listeners on users/{uid}
 * - Conflict resolution via serverTimestamp() + updatedAt + soft-delete tombstones (deletedAt)
 * - Canvas-compressed (560px, JPEG 0.55) receipt upload to Firebase Storage with offline queue fallback
 * - Google Sign-In (popup + redirect fallback), account switch merge confirmation, reauthenticateWithPopup
 */

import {
  initializeApp,
  getApps,
  getApp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  reauthenticateWithPopup,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  writeBatch,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js';

import { APP_VERSION } from './constants.js';
import { db } from './db.js';
import { encryptPayload, decryptPayload, isEncryptedPayload } from './crypto.js';

// Project 'flouspay-ffe15' configuration (can be overridden via globalThis.__FLOUSPAY_FIREBASE_CONFIG__ or localStorage)
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: 'flouspay-ffe15.firebaseapp.com',
  projectId: 'flouspay-ffe15',
  storageBucket: 'flouspay-ffe15.appspot.com',
  messagingSenderId: '',
  appId: ''
};

export const SYNC_COLLECTIONS = Object.freeze([
  'accounts',
  'transactions',
  'envelopes',
  'debts',
  'lent',
  'fixed',
  'goals',
  'archive'
]);

const SYNC_STATE_META_KEY = 'sync_state';
const RECEIPT_QUEUE_META_KEY = 'receipt_upload_queue';
const TOMBSTONES_META_KEY = 'sync_tombstones';
const MAX_BATCH_OPS = 200;

let firebaseApp = null;
let auth = null;
let firestore = null;
let storage = null;
let googleProvider = null;

let activeListeners = [];
let activeUid = null;
let syncDebounceTimer = null;
let isPushing = false;
let pendingPushAgain = false;

let hooks = {
  onStatusChange: () => {},
  onAuthChange: () => {},
  onDataChange: () => {},
  onAccountSwitchConfirm: async () => true,
  getCryptoKey: () => null
};

let currentStatus = 'off'; // 'ok' | 'sy' | 'off' | 'err' | 'na'

function setSyncStatus(status, detail = null) {
  currentStatus = status;
  hooks.onStatusChange({ status, detail, uid: activeUid });
}

export function getSyncStatus() {
  return { status: currentStatus, uid: activeUid };
}

export function getFirebaseConfig() {
  let stored = null;
  try {
    const raw = globalThis.localStorage?.getItem('flouspay_firebase_config');
    if (raw) stored = JSON.parse(raw);
  } catch (_err) {
    stored = null;
  }
  return {
    ...DEFAULT_FIREBASE_CONFIG,
    ...(stored && typeof stored === 'object' ? stored : {}),
    ...(globalThis.__FLOUSPAY_FIREBASE_CONFIG__ || {})
  };
}

export function configureFirebase(customConfig) {
  if (customConfig && typeof customConfig === 'object') {
    globalThis.__FLOUSPAY_FIREBASE_CONFIG__ = customConfig;
    try {
      globalThis.localStorage?.setItem('flouspay_firebase_config', JSON.stringify(customConfig));
    } catch (_err) {
      // ignore storage failure
    }
  }
}

function getRecordKeyField(colName) {
  if (colName === 'archive') return 'month';
  if (colName === 'meta') return 'key';
  return 'id';
}

function okDocId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 180 && !id.includes('/') && id !== '.' && id !== '..';
}

function computeContentHash(obj) {
  const clone = {};
  const keys = Object.keys(obj || {})
    .filter((k) => k !== 'updatedAt' && k !== 'serverUpdatedAt' && k !== 'deletedAt' && k !== 'deleted' && k !== 'localReceiptData')
    .sort();
  for (const k of keys) {
    clone[k] = obj[k];
  }
  const str = JSON.stringify(clone);
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function getSyncMeta() {
  const rec = await db.meta.get(SYNC_STATE_META_KEY);
  return rec?.value || {
    uid: null,
    syncedHashes: {},
    lastServerSyncTs: {},
    lastPullTs: 0
  };
}

async function saveSyncMeta(value) {
  await db.meta.put({
    key: SYNC_STATE_META_KEY,
    value,
    updatedAt: Date.now()
  });
}

async function getTombstones() {
  const rec = await db.meta.get(TOMBSTONES_META_KEY);
  return rec?.value || {};
}

async function saveTombstones(tombstones) {
  await db.meta.put({
    key: TOMBSTONES_META_KEY,
    value: tombstones,
    updatedAt: Date.now()
  });
}

/**
 * Records a soft-delete tombstone in IndexedDB so cloud sync propagates deletions without clock-skew loss.
 */
export async function markSoftDeleted(colName, docId) {
  if (!okDocId(docId)) return;
  const tombstones = await getTombstones();
  if (!tombstones[colName]) tombstones[colName] = {};
  tombstones[colName][docId] = {
    deleted: true,
    deletedAt: Date.now(),
    updatedAt: Date.now()
  };
  await saveTombstones(tombstones);
  scheduleSync();
}

// ---------------- Receipt Compression & Firebase Storage Queue ----------------

function dataUrlToBlob(dataUrl) {
  const [header, b64] = String(dataUrl).split(',');
  const mimeMatch = header?.match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const bin = atob(b64 || '');
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Compresses an image File/Blob onto an offscreen Canvas (max 560px longest side, JPEG quality 0.55).
 * @param {File|Blob} fileOrBlob
 * @returns {Promise<{ blob: Blob, dataUrl: string, width: number, height: number }>}
 */
export async function compressReceiptImage(fileOrBlob, maxDim = 560, quality = 0.55) {
  const dataUrlInput = await blobToDataUrl(fileOrBlob);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image file'));
    el.src = dataUrlInput;
  });

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.max(w, h) > maxDim ? maxDim / Math.max(w, h) : 1;
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const blob = await new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((b) => resolve(b || dataUrlToBlob(dataUrl)), 'image/jpeg', quality);
    } else {
      resolve(dataUrlToBlob(dataUrl));
    }
  });

  return { blob, dataUrl, width: targetW, height: targetH };
}

async function getReceiptQueue() {
  const rec = await db.meta.get(RECEIPT_QUEUE_META_KEY);
  return Array.isArray(rec?.value) ? rec.value : [];
}

async function saveReceiptQueue(queue) {
  await db.meta.put({
    key: RECEIPT_QUEUE_META_KEY,
    value: queue,
    updatedAt: Date.now()
  });
}

async function enqueueReceiptUpload(txId, dataUrl) {
  const queue = await getReceiptQueue();
  const filtered = queue.filter((q) => q.txId !== txId);
  filtered.push({ txId, dataUrl, queuedAt: Date.now() });
  await saveReceiptQueue(filtered);
}

/**
 * Compresses and attaches a receipt to a transaction.
 * Uploads to Firebase Storage at `users/{uid}/receipts/{txId}.jpg` if online & signed in,
 * storing only the `receiptUrl` in Firestore. Queues in IndexedDB if offline.
 * @param {string} txId
 * @param {File|Blob} fileOrBlob
 */
export async function attachAndUploadReceipt(txId, fileOrBlob) {
  const { blob, dataUrl } = await compressReceiptImage(fileOrBlob, 560, 0.55);

  // Immediately persist local preview on transaction so offline UI works seamlessly
  const tx = await db.transactions.get(txId);
  if (tx) {
    await db.transactions.put({
      ...tx,
      localReceiptData: dataUrl,
      updatedAt: Date.now()
    });
  }

  if (!storage || !activeUid || !navigator.onLine) {
    await enqueueReceiptUpload(txId, dataUrl);
    return { uploaded: false, queued: true, localReceiptData: dataUrl };
  }

  try {
    const storagePath = `users/${activeUid}/receipts/${txId}.jpg`;
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
    const receiptUrl = await getDownloadURL(storageRef);

    const latestTx = await db.transactions.get(txId);
    if (latestTx) {
      await db.transactions.put({
        ...latestTx,
        receiptUrl,
        receiptImg: null,
        localReceiptData: dataUrl,
        updatedAt: Date.now()
      });
    }
    scheduleSync();
    return { uploaded: true, queued: false, receiptUrl, localReceiptData: dataUrl };
  } catch (_err) {
    await enqueueReceiptUpload(txId, dataUrl);
    return { uploaded: false, queued: true, localReceiptData: dataUrl };
  }
}

export async function processReceiptUploadQueue(uid = activeUid) {
  if (!storage || !uid || !navigator.onLine) return { uploadedCount: 0 };
  const queue = await getReceiptQueue();
  if (queue.length === 0) return { uploadedCount: 0 };

  const remaining = [];
  let uploadedCount = 0;

  for (const item of queue) {
    try {
      const tx = await db.transactions.get(item.txId);
      if (!tx) continue; // Transaction was deleted before upload

      const blob = dataUrlToBlob(item.dataUrl);
      const storageRef = ref(storage, `users/${uid}/receipts/${item.txId}.jpg`);
      await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
      const receiptUrl = await getDownloadURL(storageRef);

      await db.transactions.put({
        ...tx,
        receiptUrl,
        receiptImg: null,
        updatedAt: Date.now()
      });
      uploadedCount += 1;
    } catch (_err) {
      remaining.push(item);
    }
  }

  await saveReceiptQueue(remaining);
  if (uploadedCount > 0) {
    scheduleSync();
  }
  return { uploadedCount, remainingCount: remaining.length };
}

// ---------------- Conflict Resolution & Payload Serialization ----------------

function resolveEffectiveTs(remoteDoc) {
  const srvTs = remoteDoc?.serverUpdatedAt && typeof remoteDoc.serverUpdatedAt.toMillis === 'function'
    ? remoteDoc.serverUpdatedAt.toMillis()
    : 0;
  const clientTs = Number(remoteDoc?.updatedAt) || 0;
  const delTs = Number(remoteDoc?.deletedAt) || 0;
  return Math.max(srvTs, clientTs, delTs);
}

async function prepareOutgoingPayload(record, keyField) {
  const clean = { ...record };
  // Never store large base64 receipt blobs inside Firestore when externalized to Storage
  if ('localReceiptData' in clean) delete clean.localReceiptData;
  if ('receiptImg' in clean && clean.receiptUrl) delete clean.receiptImg;

  const cryptoKey = hooks.getCryptoKey ? hooks.getCryptoKey() : null;
  const updatedAt = Number(clean.updatedAt) || Date.now();

  if (cryptoKey) {
    const encrypted = await encryptPayload(clean, cryptoKey);
    return {
      ...encrypted,
      [keyField]: clean[keyField],
      updatedAt,
      deleted: false,
      serverUpdatedAt: serverTimestamp()
    };
  }

  return {
    ...clean,
    updatedAt,
    deleted: false,
    serverUpdatedAt: serverTimestamp()
  };
}

async function decodeIncomingDoc(docData) {
  if (!docData || typeof docData !== 'object') return null;
  const cryptoKey = hooks.getCryptoKey ? hooks.getCryptoKey() : null;

  if (isEncryptedPayload(docData)) {
    if (!cryptoKey) {
      // Keep encrypted envelope untouched until user unlocks PIN
      return { locked: true, raw: docData };
    }
    const plain = await decryptPayload(docData, cryptoKey);
    return { locked: false, data: { ...plain, updatedAt: Number(docData.updatedAt) || Number(plain.updatedAt) || 0 } };
  }

  const copy = { ...docData };
  delete copy.serverUpdatedAt;
  delete copy.deleted;
  delete copy.deletedAt;
  return { locked: false, data: copy };
}

// ---------------- Real-Time onSnapshot Listeners & Batch Push ----------------

export function detachRealtimeListeners() {
  for (const unsub of activeListeners) {
    try {
      unsub();
    } catch (_err) {
      // ignore
    }
  }
  activeListeners = [];
}

async function applyRemoteCollectionSnapshot(uid, colName, snapshot) {
  const keyField = getRecordKeyField(colName);
  const syncMeta = await getSyncMeta();
  const tombstones = await getTombstones();
  const colTomb = tombstones[colName] || {};
  const colHashes = { ...(syncMeta.syncedHashes?.[colName] || {}) };
  let dbChanged = false;
  let tombChanged = false;

  for (const change of snapshot.docChanges()) {
    const docId = change.doc.id;
    const raw = change.doc.data();
    const remoteTs = resolveEffectiveTs(raw);

    if (change.type === 'removed' || raw?.deleted === true) {
      const localRec = await db.table(colName).get(docId);
      if (localRec && remoteTs >= (Number(localRec.updatedAt) || 0)) {
        await db.table(colName).delete(docId);
        delete colHashes[docId];
        colTomb[docId] = { deleted: true, deletedAt: remoteTs, updatedAt: remoteTs, synced: true };
        dbChanged = true;
        tombChanged = true;
      }
      continue;
    }

    // Check if local device deleted this record more recently than remote update
    const localTomb = colTomb[docId];
    if (localTomb && (Number(localTomb.deletedAt) || 0) > remoteTs) {
      continue;
    }

    const decoded = await decodeIncomingDoc(raw);
    if (!decoded || decoded.locked) continue;

    const remoteItem = { ...decoded.data, [keyField]: docId };
    const localRec = await db.table(colName).get(docId);

    if (!localRec) {
      if (localTomb) {
        delete colTomb[docId];
        tombChanged = true;
      }
      await db.table(colName).put(remoteItem);
      colHashes[docId] = computeContentHash(remoteItem);
      dbChanged = true;
    } else {
      const localTs = Number(localRec.updatedAt) || 0;
      const remoteHash = computeContentHash(remoteItem);
      const localHash = computeContentHash(localRec);

      if (remoteHash === localHash) {
        colHashes[docId] = remoteHash;
      } else if (remoteTs > localTs) {
        await db.table(colName).put({
          ...remoteItem,
          localReceiptData: localRec.localReceiptData || null
        });
        colHashes[docId] = remoteHash;
        dbChanged = true;
      }
    }
  }

  syncMeta.syncedHashes = { ...(syncMeta.syncedHashes || {}), [colName]: colHashes };
  syncMeta.lastServerSyncTs = { ...(syncMeta.lastServerSyncTs || {}), [colName]: Date.now() };
  await saveSyncMeta(syncMeta);

  if (tombChanged) {
    tombstones[colName] = colTomb;
    await saveTombstones(tombstones);
  }

  if (dbChanged) {
    hooks.onDataChange({ source: 'snapshot', collection: colName, uid });
  }
}

async function applyRemoteMetaSnapshot(uid, snapshot) {
  if (!snapshot.exists()) return;
  const raw = snapshot.data();
  if (raw?.deleted === true) return;

  const remoteTs = resolveEffectiveTs(raw);
  const decoded = await decodeIncomingDoc(raw);
  if (!decoded || decoded.locked) return;

  const localMeta = await db.meta.get('settings');
  const localTs = Number(localMeta?.updatedAt) || 0;

  if (!localMeta || remoteTs > localTs) {
    await db.meta.put({
      key: 'settings',
      value: decoded.data.value || decoded.data,
      updatedAt: remoteTs || Date.now()
    });
    const syncMeta = await getSyncMeta();
    syncMeta.syncedHashes = {
      ...(syncMeta.syncedHashes || {}),
      meta_settings: computeContentHash(decoded.data.value || decoded.data)
    };
    await saveSyncMeta(syncMeta);
    hooks.onDataChange({ source: 'snapshot', collection: 'meta', uid });
  }
}

export function attachRealtimeListeners(uid) {
  detachRealtimeListeners();
  if (!firestore || !uid) return;

  for (const colName of SYNC_COLLECTIONS) {
    const colRef = collection(firestore, 'users', uid, colName);
    const unsub = onSnapshot(
      colRef,
      { includeMetadataChanges: false },
      async (snap) => {
        try {
          await applyRemoteCollectionSnapshot(uid, colName, snap);
          setSyncStatus(navigator.onLine ? 'ok' : 'off');
        } catch (err) {
          setSyncStatus('err', err?.message || 'Snapshot merge error');
        }
      },
      (err) => {
        setSyncStatus(navigator.onLine ? 'err' : 'off', err?.message);
      }
    );
    activeListeners.push(unsub);
  }

  const metaRef = doc(firestore, 'users', uid, 'meta', 'settings');
  const unsubMeta = onSnapshot(
    metaRef,
    async (snap) => {
      try {
        await applyRemoteMetaSnapshot(uid, snap);
      } catch (err) {
        setSyncStatus('err', err?.message || 'Meta snapshot error');
      }
    },
    (err) => {
      setSyncStatus(navigator.onLine ? 'err' : 'off', err?.message);
    }
  );
  activeListeners.push(unsubMeta);
}

/**
 * Pushes locally created/modified/soft-deleted records to Firestore in atomic batches (<= 200 ops/batch).
 */
export async function pushPendingChanges(uid = activeUid) {
  if (!firestore || !uid || !auth?.currentUser || auth.currentUser.uid !== uid) {
    setSyncStatus('off');
    return { pushed: 0 };
  }
  if (!navigator.onLine) {
    setSyncStatus('off');
    return { pushed: 0 };
  }
  if (isPushing) {
    pendingPushAgain = true;
    return { pushed: 0, deferred: true };
  }

  isPushing = true;
  setSyncStatus('sy');

  try {
    await processReceiptUploadQueue(uid);

    const syncMeta = await getSyncMeta();
    const tombstones = await getTombstones();
    const nextSyncedHashes = { ...(syncMeta.syncedHashes || {}) };
    const ops = [];

    for (const colName of SYNC_COLLECTIONS) {
      const keyField = getRecordKeyField(colName);
      const rows = await db.table(colName).toArray();
      const syncedCol = { ...(nextSyncedHashes[colName] || {}) };
      const colTomb = { ...(tombstones[colName] || {}) };

      for (const row of rows) {
        const docId = String(row[keyField] || '');
        if (!okDocId(docId)) continue;
        const hash = computeContentHash(row);
        if (syncedCol[docId] !== hash) {
          const payload = await prepareOutgoingPayload(row, keyField);
          const docRef = doc(firestore, 'users', uid, colName, docId);
          ops.push({
            docRef,
            payload,
            onCommit: () => {
              syncedCol[docId] = hash;
              delete colTomb[docId];
            }
          });
        }
      }

      // Soft-delete tombstones so other devices see deleted: true & deletedAt cleanly
      for (const [delId, tomb] of Object.entries(colTomb)) {
        if (!okDocId(delId) || tomb.synced) continue;
        const docRef = doc(firestore, 'users', uid, colName, delId);
        ops.push({
          docRef,
          payload: {
            [keyField]: delId,
            deleted: true,
            deletedAt: Number(tomb.deletedAt) || Date.now(),
            updatedAt: Number(tomb.updatedAt) || Date.now(),
            serverUpdatedAt: serverTimestamp()
          },
          onCommit: () => {
            delete syncedCol[delId];
            colTomb[delId] = { ...tomb, synced: true };
          }
        });
      }

      nextSyncedHashes[colName] = syncedCol;
      tombstones[colName] = colTomb;
    }

    // Meta settings document
    const settingsRec = await db.meta.get('settings');
    if (settingsRec?.value) {
      const mHash = computeContentHash(settingsRec.value);
      if (nextSyncedHashes.meta_settings !== mHash) {
        const metaDocRef = doc(firestore, 'users', uid, 'meta', 'settings');
        const payload = await prepareOutgoingPayload(
          { key: 'settings', value: settingsRec.value, updatedAt: settingsRec.updatedAt || Date.now() },
          'key'
        );
        ops.push({
          docRef: metaDocRef,
          payload,
          onCommit: () => {
            nextSyncedHashes.meta_settings = mHash;
          }
        });
      }
    }

    let totalCommitted = 0;
    for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
      const slice = ops.slice(i, i + MAX_BATCH_OPS);
      const batch = writeBatch(firestore);
      for (const op of slice) {
        batch.set(op.docRef, op.payload, { merge: true });
      }
      await batch.commit();
      for (const op of slice) op.onCommit();
      totalCommitted += slice.length;
    }

    syncMeta.uid = uid;
    syncMeta.syncedHashes = nextSyncedHashes;
    syncMeta.lastPullTs = Date.now();
    await saveSyncMeta(syncMeta);
    await saveTombstones(tombstones);

    setSyncStatus('ok');
    return { pushed: totalCommitted };
  } catch (err) {
    setSyncStatus(navigator.onLine ? 'err' : 'off', err?.message || 'Sync push failed');
    return { pushed: 0, error: err?.message };
  } finally {
    isPushing = false;
    if (pendingPushAgain) {
      pendingPushAgain = false;
      pushPendingChanges(uid);
    }
  }
}

export function scheduleSync(delayMs = 1200) {
  if (!activeUid) return;
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    pushPendingChanges(activeUid);
  }, delayMs);
}

/**
 * Full manual sync: ensures Firestore pull for any uncached docs, processes receipt queue, and pushes pending changes.
 */
export async function syncNow() {
  if (!firestore || !activeUid) {
    setSyncStatus('na');
    return { ok: false, error: 'NOT_SIGNED_IN' };
  }
  if (!navigator.onLine) {
    setSyncStatus('off');
    return { ok: false, error: 'OFFLINE' };
  }

  setSyncStatus('sy');
  try {
    for (const colName of SYNC_COLLECTIONS) {
      const snap = await getDocs(collection(firestore, 'users', activeUid, colName));
      await applyRemoteCollectionSnapshot(activeUid, colName, snap);
    }
    const metaSnap = await getDoc(doc(firestore, 'users', activeUid, 'meta', 'settings'));
    await applyRemoteMetaSnapshot(activeUid, metaSnap);

    const res = await pushPendingChanges(activeUid);
    setSyncStatus('ok');
    return { ok: true, ...res };
  } catch (err) {
    setSyncStatus(navigator.onLine ? 'err' : 'off', err?.message);
    return { ok: false, error: err?.message };
  }
}

// ---------------- Firebase Init & Auth Flows ----------------

async function handleAuthUser(user) {
  if (!user) {
    detachRealtimeListeners();
    activeUid = null;
    setSyncStatus('off');
    hooks.onAuthChange(null);
    return;
  }

  const syncMeta = await getSyncMeta();
  const prevUid = syncMeta.uid;

  // Account switch merge confirmation if device previously belonged to another Google account
  if (prevUid && prevUid !== user.uid) {
    const txCount = await db.transactions.count();
    const debtCount = await db.debts.count();
    if (txCount > 0 || debtCount > 0) {
      const confirmed = await hooks.onAccountSwitchConfirm({
        prevUid,
        newUid: user.uid,
        email: user.email,
        displayName: user.displayName
      });
      if (!confirmed) {
        await signOutUser();
        return;
      }
      // Reset sync hash map so local device data merges cleanly under the new UID
      await saveSyncMeta({
        uid: user.uid,
        syncedHashes: {},
        lastServerSyncTs: {},
        lastPullTs: 0
      });
    } else {
      await saveSyncMeta({ ...syncMeta, uid: user.uid });
    }
  } else if (!prevUid) {
    await saveSyncMeta({ ...syncMeta, uid: user.uid });
  }

  activeUid = user.uid;
  hooks.onAuthChange({
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || '',
    photoURL: user.photoURL || ''
  });

  attachRealtimeListeners(user.uid);
  await syncNow();
}

/**
 * Initializes Firebase App, Auth, Storage, and Firestore with IndexedDB persistent cache.
 * Safe on cold offline boot: enters 'na'/'off' gracefully without blocking local app startup.
 */
export async function initCloudSync(callbacks = {}) {
  hooks = { ...hooks, ...callbacks };

  const cfg = getFirebaseConfig();
  if (!cfg.projectId || !cfg.apiKey) {
    setSyncStatus('na', 'Firebase Web API key not configured; running in local-only mode.');
    return { ready: false, reason: 'missing_config' };
  }

  try {
    firebaseApp = getApps().length > 0 ? getApp() : initializeApp(cfg);
    auth = getAuth(firebaseApp);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    storage = getStorage(firebaseApp);

    try {
      firestore = initializeFirestore(firebaseApp, {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager()
        })
      });
    } catch (_alreadyInit) {
      firestore = getFirestore(firebaseApp);
    }

    // Complete pending redirect sign-in if returning from signInWithRedirect
    getRedirectResult(auth).catch(() => {});

    onAuthStateChanged(auth, (user) => {
      handleAuthUser(user);
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (activeUid) syncNow();
      });
      window.addEventListener('offline', () => {
        setSyncStatus('off');
      });
    }

    return { ready: true, version: APP_VERSION };
  } catch (err) {
    setSyncStatus('na', err?.message || 'Firebase unavailable offline');
    return { ready: false, error: err?.message };
  }
}

/**
 * Google Sign-In via signInWithPopup with automatic signInWithRedirect fallback.
 */
export async function signInWithGoogle() {
  if (!auth || !googleProvider) {
    return { ok: false, error: 'FIREBASE_NOT_INITIALIZED' };
  }
  try {
    const res = await signInWithPopup(auth, googleProvider);
    return { ok: true, user: res.user };
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/cancelled-popup-request'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return { ok: true, redirected: true };
    }
    return { ok: false, code, error: err?.message || 'Sign-in failed' };
  }
}

/**
 * Re-authenticates the signed-in user with Google popup for "Forgot PIN" recovery.
 */
export async function reauthenticateForForgotPin() {
  if (!auth || !auth.currentUser || !googleProvider) {
    return { ok: false, error: 'NO_SIGNED_IN_USER' };
  }
  if (!navigator.onLine) {
    return { ok: false, error: 'OFFLINE' };
  }

  const expectedUid = auth.currentUser.uid;
  try {
    const res = await reauthenticateWithPopup(auth.currentUser, googleProvider);
    if (res.user.uid !== expectedUid) {
      return { ok: false, error: 'DIFFERENT_ACCOUNT' };
    }
    return { ok: true, user: res.user };
  } catch (err) {
    const code = err?.code || '';
    if (code === 'auth/user-mismatch') {
      return { ok: false, error: 'DIFFERENT_ACCOUNT' };
    }
    if (code === 'auth/popup-blocked') {
      return { ok: false, error: 'POPUP_BLOCKED' };
    }
    return { ok: false, code, error: err?.message || 'REAUTH_FAILED' };
  }
}

/**
 * Signs out of Firebase Auth and stops real-time listeners without erasing local IndexedDB data.
 */
export async function signOutUser() {
  detachRealtimeListeners();
  activeUid = null;
  if (auth) {
    await signOut(auth);
  }
  setSyncStatus('off');
  hooks.onAuthChange(null);
}
