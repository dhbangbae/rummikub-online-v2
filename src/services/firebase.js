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

// ==================== GENERIC CRUD ====================
async function listDocs(collName) {
  if (mode === 'firestore' && firestore) {
    const snap = await firestore.collection(collName).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
  const db = loadLocalDb();
  return Object.entries(db[collName] || {}).map(([id, data]) => ({ id, ...data }));
}

async function getDocById(collName, docId) {
  if (!docId) return null;
  if (mode === 'firestore' && firestore) {
    const snap = await firestore.collection(collName).doc(String(docId)).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const db = loadLocalDb();
  const item = db[collName]?.[String(docId)];
  return item ? { id: String(docId), ...item } : null;
}

async function findOneByField(collName, field, value) {
  if (mode === 'firestore' && firestore) {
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
    if (explicitId) {
      await firestore.collection(collName).doc(String(explicitId)).set(payload);
      return { id: String(explicitId), ...payload };
    }
    const ref = await firestore.collection(collName).add(payload);
    return { id: ref.id, ...payload };
  }
  const db = loadLocalDb();
  const id = explicitId ? String(explicitId) : genId();
  db[collName][id] = payload;
  saveLocalDb(db);
  return { id, ...payload };
}

async function setDocMerge(collName, docId, data) {
  const nowIso = new Date().toISOString();
  const payload = { ...data, updatedAt: nowIso };
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(String(docId)).set(payload, { merge: true });
    const updated = await getDocById(collName, docId);
    return updated;
  }
  const db = loadLocalDb();
  db[collName][String(docId)] = { ...(db[collName][String(docId)] || {}), ...payload };
  saveLocalDb(db);
  return { id: String(docId), ...db[collName][String(docId)] };
}

async function updateDocById(collName, docId, patch) {
  const nowIso = new Date().toISOString();
  const payload = { ...patch, updatedAt: nowIso };
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(String(docId)).update(payload);
    return getDocById(collName, docId);
  }
  const db = loadLocalDb();
  if (!db[collName][String(docId)]) return null;
  db[collName][String(docId)] = { ...db[collName][String(docId)], ...payload };
  saveLocalDb(db);
  return { id: String(docId), ...db[collName][String(docId)] };
}

async function deleteDocById(collName, docId) {
  if (mode === 'firestore' && firestore) {
    await firestore.collection(collName).doc(String(docId)).delete();
    return true;
  }
  const db = loadLocalDb();
  if (db[collName] && Object.prototype.hasOwnProperty.call(db[collName], String(docId))) {
    delete db[collName][String(docId)];
    saveLocalDb(db);
    return true;
  }
  return false;
}

async function deleteDocsByField(collName, field, value) {
  if (mode === 'firestore' && firestore) {
    const snap = await firestore.collection(collName).where(field, '==', value).get();
    const batch = firestore.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    if (!snap.empty) await batch.commit();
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
