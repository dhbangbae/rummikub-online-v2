'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let firebaseAppMod = null;
let firebaseFirestoreMod = null;
try {
  firebaseAppMod = require('firebase-admin/app');
  firebaseFirestoreMod = require('firebase-admin/firestore');
} catch (_err) {
  firebaseAppMod = null;
  firebaseFirestoreMod = null;
}

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const LOCAL_DB_PATH = path.join(DATA_DIR, 'local-db.json');

const COLLECTIONS = {
  MEMBERS: 'rummi_members',
  TOURNAMENT_APPS: 'rummi_tournament_applications',
  TOURNAMENT_USERS: 'rummi_tournament_users',
  TOURNAMENT_MATCHES: 'rummi_tournament_matches',
  TOURNAMENT_SETTINGS: 'rummi_tournament_settings',
  TOURNAMENT_HISTORY: 'rummi_tournament_history',
  PRACTICE_TOURNAMENT_APPS: 'rummi_pt_applications',
  PRACTICE_TOURNAMENT_MATCHES: 'rummi_pt_matches',
  PRACTICE_TOURNAMENT_SETTINGS: 'rummi_pt_settings',
  CHALLENGE_WINNERS: 'rummi_challenge_winners',
  GAME_HISTORY: 'rummi_game_history',
  GAME_REPLAYS: 'rummi_game_replays',
};

let firestore = null;
let mode = 'local'; // 'firestore' | 'local'

function initFirebase() {
  if (!firebaseAppMod || !firebaseFirestoreMod) {
    console.warn('[DB] firebase-admin 미설치 -> 로컬 JSON 저장소(data/local-db.json) 모드로 동작합니다.');
    return;
  }

  try {
    let serviceAccount = null;

    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (parsed.private_key) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      serviceAccount = parsed;
    } else if (
      process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY
    ) {
      serviceAccount = {
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      };
    } else {
      const keyFilePath = path.join(__dirname, '..', '..', 'firebase-service-account.json');
      if (fs.existsSync(keyFilePath)) {
        serviceAccount = JSON.parse(fs.readFileSync(keyFilePath, 'utf8'));
      }
    }

    if (serviceAccount) {
      const credential = firebaseAppMod.cert(serviceAccount);
      const app = firebaseAppMod.getApps().length
        ? firebaseAppMod.getApp()
        : firebaseAppMod.initializeApp({ credential });
      firestore = firebaseFirestoreMod.getFirestore(app);
      mode = 'firestore';
      console.log('[DB] Firebase Firestore 연결 완료!');
    } else {
      console.warn('[DB] Firebase 환경변수(FIREBASE_SERVICE_ACCOUNT_JSON) 미설정 -> 로컬 JSON 모드로 동작합니다.');
    }
  } catch (err) {
    console.error('[DB] Firebase 초기화 실패, 로컬 JSON 모드로 폴백합니다:', err.message);
    firestore = null;
    mode = 'local';
  }
}

initFirebase();

// ==================== LOCAL JSON FALLBACK ====================
function loadLocalDb() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(LOCAL_DB_PATH)) {
      const empty = {};
      Object.values(COLLECTIONS).forEach((c) => { empty[c] = {}; });
      fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(empty, null, 2), 'utf8');
      return empty;
    }
    const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    Object.values(COLLECTIONS).forEach((c) => {
      if (!parsed[c] || typeof parsed[c] !== 'object') parsed[c] = {};
    });
    return parsed;
  } catch (err) {
    console.error('[DB] 로컬 DB 읽기 오류:', err.message);
    const empty = {};
    Object.values(COLLECTIONS).forEach((c) => { empty[c] = {}; });
    return empty;
  }
}

function saveLocalDb(dbObj) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(dbObj, null, 2), 'utf8');
  } catch (err) {
    console.error('[DB] 로컬 DB 저장 오류:', err.message);
  }
}

function genId() {
  return crypto.randomBytes(10).toString('hex');
}

// ==================== WRITE-THROUGH IN-MEMORY CACHE (FIRESTORE QUOTA PROTECTION) ====================
// 단일 인스턴스(WEB_CONCURRENCY=1) 환경에서 Firestore 읽기 할당량(일 50,000건)을 보호하기 위해
// 컬렉션 전체를 메모리에 캐시하고, 쓰기/수정/삭제 시 즉시 캐시에 반영합니다.
const CACHE_TTL_MS = 10 * 60 * 1000; // 10분
const collCache = new Map(); // collName -> { fetchedAt: number, docs: Map<string, object> }
const inflightListLoads = new Map(); // collName -> Promise<Map<string, object>>

function cloneDoc(doc) {
  if (!doc) return null;
  try {
    return JSON.parse(JSON.stringify(doc));
  } catch (_e) {
    return { ...doc };
  }
}

function getFreshCollectionCache(collName) {
  const entry = collCache.get(collName);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
    collCache.delete(collName);
    return null;
  }
  return entry.docs;
}

async function ensureCollectionCached(collName) {
  const cached = getFreshCollectionCache(collName);
  if (cached) return cached;
  if (inflightListLoads.has(collName)) return inflightListLoads.get(collName);

  const loadPromise = (async () => {
    const snap = await firestore.collection(collName).get();
    const docsMap = new Map();
    snap.docs.forEach((d) => {
      docsMap.set(d.id, { id: d.id, ...d.data() });
    });
    collCache.set(collName, { fetchedAt: Date.now(), docs: docsMap });
    return docsMap;
  })();

  inflightListLoads.set(collName, loadPromise);
  try {
    return await loadPromise;
  } finally {
    inflightListLoads.delete(collName);
  }
}

// ==================== GENERIC CRUD ====================
async function listDocs(collName) {
  if (mode === 'firestore' && firestore) {
    const docsMap = await ensureCollectionCached(collName);
    return Array.from(docsMap.values(), (d) => cloneDoc(d));
  }
  const db = loadLocalDb();
  return Object.entries(db[collName] || {}).map(([id, data]) => ({ id, ...data }));
}

async function getDocById(collName, docId) {
  if (!docId) return null;
  const key = String(docId);
  if (mode === 'firestore' && firestore) {
    const cached = getFreshCollectionCache(collName);
    if (cached) {
      const hit = cached.get(key);
      return hit ? cloneDoc(hit) : null;
    }
    const snap = await firestore.collection(collName).doc(key).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const db = loadLocalDb();
  const item = db[collName]?.[key];
  return item ? { id: key, ...item } : null;
}

async function findOneByField(collName, field, value) {
  if (mode === 'firestore' && firestore) {
    const cached = getFreshCollectionCache(collName);
    if (cached) {
      for (const d of cached.values()) {
        if (d && d[field] === value) return cloneDoc(d);
      }
      return null;
    }
    const snap = await firestore.collection(collName).where(field, '==', value).limit(1).get();
    if (snap.empty) return null;
    const d = snap.docs[0];
    return { id: d.id, ...d.data() };
  }
  const db = loadLocalDb();
  for (const [id, data] of Object.entries(db[collName] || {})) {
    if (data && data[field] === value) return { id, ...data };
  }
  return null;
}

async function createDoc(collName, data, explicitId = null) {
  const nowIso = new Date().toISOString();
  const payload = { ...data, createdAt: data.createdAt || nowIso, updatedAt: nowIso };
  if (mode === 'firestore' && firestore) {
    let created;
    if (explicitId) {
      const key = String(explicitId);
      await firestore.collection(collName).doc(key).set(payload);
      created = { id: key, ...payload };
    } else {
      const ref = await firestore.collection(collName).add(payload);
      created = { id: ref.id, ...payload };
    }
    const cached = getFreshCollectionCache(collName);
    if (cached) cached.set(created.id, cloneDoc(created));
    return cloneDoc(created);
  }
  const db = loadLocalDb();
  const id = explicitId ? String(explicitId) : genId();
  db[collName][id] = payload;
  saveLocalDb(db);
  return { id, ...payload };
}

async function setDocMerge(collName, docId, data) {
  const key = String(docId);
  const nowIso = new Date().toISOString();
  const payload = { ...data, updatedAt: nowIso };
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(key).set(payload, { merge: true });
    const cached = getFreshCollectionCache(collName);
    if (cached) {
      const prev = cached.get(key) || { id: key };
      const merged = { ...prev, ...payload, id: key };
      cached.set(key, cloneDoc(merged));
      return cloneDoc(merged);
    }
    const snap = await firestore.collection(collName).doc(key).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : { id: key, ...payload };
  }
  const db = loadLocalDb();
  db[collName][key] = { ...(db[collName][key] || {}), ...payload };
  saveLocalDb(db);
  return { id: key, ...db[collName][key] };
}

async function updateDocById(collName, docId, patch) {
  const key = String(docId);
  const nowIso = new Date().toISOString();
  const payload = { ...patch, updatedAt: nowIso };
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(key).update(payload);
    const cached = getFreshCollectionCache(collName);
    if (cached) {
      const prev = cached.get(key) || { id: key };
      const merged = { ...prev, ...payload, id: key };
      cached.set(key, cloneDoc(merged));
      return cloneDoc(merged);
    }
    const snap = await firestore.collection(collName).doc(key).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const db = loadLocalDb();
  if (!db[collName][key]) return null;
  db[collName][key] = { ...db[collName][key], ...payload };
  saveLocalDb(db);
  return { id: key, ...db[collName][key] };
}

async function deleteDocById(collName, docId) {
  const key = String(docId);
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(key).delete();
    const cached = getFreshCollectionCache(collName);
    if (cached) cached.delete(key);
    return true;
  }
  const db = loadLocalDb();
  if (db[collName] && Object.prototype.hasOwnProperty.call(db[collName], key)) {
    delete db[collName][key];
    saveLocalDb(db);
    return true;
  }
  return false;
}

async function deleteDocsByField(collName, field, value) {
  if (mode === 'firestore' && firestore) {
    const snap = await firestore.collection(collName).where(field, '==', value).get();
    const batch = firestore.batch();
    const deletedIds = [];
    snap.docs.forEach((d) => {
      batch.delete(d.ref);
      deletedIds.push(d.id);
    });
    if (!snap.empty) await batch.commit();
    const cached = getFreshCollectionCache(collName);
    if (cached) deletedIds.forEach((id) => cached.delete(id));
    return snap.size;
  }
  const db = loadLocalDb();
  let count = 0;
  for (const [id, data] of Object.entries(db[collName] || {})) {
    if (data && data[field] === value) {
      delete db[collName][id];
      count++;
    }
  }
  if (count > 0) saveLocalDb(db);
  return count;
}

async function clearCollection(collName) {
  if (mode === 'firestore' && firestore) {
    const snap = await firestore.collection(collName).get();
    const batch = firestore.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    if (!snap.empty) await batch.commit();
    collCache.set(collName, { fetchedAt: Date.now(), docs: new Map() });
    return snap.size;
  }
  const db = loadLocalDb();
  const count = Object.keys(db[collName] || {}).length;
  db[collName] = {};
  saveLocalDb(db);
  return count;
}

function getDbStatus() {
  return {
    mode,
    isFirebaseConnected: mode === 'firestore',
  };
}

module.exports = {
  COLLECTIONS,
  getDbStatus,
  listDocs,
  getDocById,
  findOneByField,
  createDoc,
  setDocMerge,
  updateDocById,
  deleteDocById,
  deleteDocsByField,
  clearCollection,
};
