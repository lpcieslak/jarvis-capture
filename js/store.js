// IndexedDB persistence for the offline upload queue (one record per capture,
// keyed by captureID).

const DB_NAME = 'jarvis-capture';
const DB_VERSION = 1;
const STORE = 'queue';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'captureID' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function run(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    const req = fn(store);
    if (req) req.onsuccess = () => (result = req.result);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export function getAll() {
  return run('readonly', (s) => s.getAll()).then((r) => r || []);
}

export function get(captureID) {
  return run('readonly', (s) => s.get(captureID));
}

export function put(item) {
  return run('readwrite', (s) => s.put(item));
}

export function remove(captureID) {
  return run('readwrite', (s) => s.delete(captureID));
}
