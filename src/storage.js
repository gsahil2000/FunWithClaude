// Tiny IndexedDB wrapper. Stores:
//   photos:     { id, name, blob, width, height, added }
//   placements: { id, sceneId, photoId, width, height, locked, style, handle, anchorFrom, pos, quat, updated }
//   scenes:     { id, name, created }
const DB_NAME = 'wallframe';
const DB_VERSION = 2;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('placements')) db.createObjectStore('placements', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('scenes')) db.createObjectStore('scenes', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const store = {
  getAll: (name) => run(name, 'readonly', (s) => s.getAll()),
  get: (name, key) => run(name, 'readonly', (s) => s.get(key)),
  put: (name, value) => run(name, 'readwrite', (s) => s.put(value)),
  delete: (name, key) => run(name, 'readwrite', (s) => s.delete(key)),
  clear: (name) => run(name, 'readwrite', (s) => s.clear()),
};
