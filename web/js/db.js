// Tiny IndexedDB wrapper. Stores:
//  books   {id, title, kind:'pdf'|'scan'|'text', pageCount, created, opened, page, sentence, stopAfterPage}
//  files   key bookId → PDF Blob
//  images  key `${bookId}:${page}` → JPEG Blob (scanned pages)
//  texts   key `${bookId}:${page}` → page text (string)
//  audio   key `${voice}:${bookId}:${page}` (a page's audio from its first sentence) or
//          `${voice}:${bookId}:${page}:${from}` (a piece starting later) → {blob (MP3), from, to, starts, duration, created}
//  downloads {id, title, kind:'video'|'audio', blob, ext, mime, seconds, created}
//  music   key `${style}:${level}:${seed}` → {blob (MP3), title, style, level, seed, duration, created}

const DB_NAME = 'pocketreader';
const DB_VERSION = 3;
const STORES = ['books', 'files', 'images', 'texts', 'audio', 'downloads', 'music'];
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, s === 'books' ? { keyPath: 'id' } : undefined);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await open();
  const t = db.transaction(store, mode);
  const result = fn(t.objectStore(store));
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage aborted'));
  });
  return result instanceof IDBRequest ? result.result : result;
}

export const get = (store, key) => tx(store, 'readonly', (s) => s.get(key));
export const put = (store, value, key) => tx(store, 'readwrite', (s) => (store === 'books' ? s.put(value) : s.put(value, key)));
export const del = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
export const all = (store) => tx(store, 'readonly', (s) => s.getAll());
export const keys = (store) => tx(store, 'readonly', (s) => s.getAllKeys());

/** Puts many [key, value] pairs in one go (one transaction). */
export const putMany = (store, entries) => tx(store, 'readwrite', (s) => { for (const [k, v] of entries) s.put(v, k); });

/** [key, value] pairs whose keys lie between `lower` and `upper` (inclusive). */
export async function range(store, lower, upper) {
  const db = await open();
  const s = db.transaction(store, 'readonly').objectStore(store);
  const r = IDBKeyRange.bound(lower, upper);
  const [ks, vs] = await Promise.all([wrap(s.getAllKeys(r)), wrap(s.getAll(r))]);
  return ks.map((k, i) => [k, vs[i]]);
}

/** Deletes every key in `store` that starts with `prefix`. */
export async function delPrefix(store, prefix) {
  const db = await open();
  const t = db.transaction(store, 'readwrite');
  const range = IDBKeyRange.bound(prefix, prefix + '￿');
  t.objectStore(store).delete(range);
  await new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = () => reject(t.error); });
}

export async function deleteBook(id) {
  await del('books', id);
  await del('files', id);
  await delPrefix('images', id + ':');
  await delPrefix('texts', id + ':');
  const ks = await keys('audio');
  for (const k of ks) if (String(k).split(':')[1] === id) await del('audio', k);
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export { wrap };
