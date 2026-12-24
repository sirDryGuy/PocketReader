// Backup and restore: the whole library in one .zip file (books, reading places, bookmarks and notes,
// settings and listening stats). Audio isn't included: it's made again when needed.

import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/fflate/fflate.mjs';
import * as db from './db.js';
import * as stats from './stats.js';
import { APP_VERSION } from './version.js';

// Settings that belong to this phone rather than to the reader.
// The Claude key never leaves this phone, so it's never in a backup.
const LOCAL_ONLY = /^pr-(last-book|seen-version|music-seeds|music-recent|stats|claude-key)$/;

/** Makes the backup: {blob, name, books}. onProgress(0..1). */
export async function makeBackup(onProgress) {
  const books = await db.all('books');
  const files = {};
  const types = {};
  const add = async (path, value) => {
    if (value == null) return;
    if (typeof value === 'string') files[path] = [strToU8(value), { level: 6 }];
    else {
      const blob = value instanceof Blob ? value : new Blob([value]);
      files[path] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]; // PDFs and pictures are already packed
      if (blob.type) types[path] = blob.type;
      if (value instanceof File) types[path + '#name'] = value.name;
    }
  };
  for (let i = 0; i < books.length; i++) {
    const b = books[i];
    await add(`files/${b.id}`, await db.get('files', b.id));
    for (const [k, v] of await db.range('images', `${b.id}:`, `${b.id}:￿`)) await add(`images/${k}`, v);
    for (const [k, v] of await db.range('texts', `${b.id}:`, `${b.id}:￿`)) await add(`texts/${k}`, v);
    onProgress?.((i + 1) / books.length);
  }
  const settings = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith('pr-') && !LOCAL_ONLY.test(k)) settings[k] = localStorage.getItem(k);
    }
  } catch {}
  const info = { app: 'PocketReader', format: 1, version: APP_VERSION, created: Date.now(), books, settings, stats: stats.load(), types };
  files['pocketreader.json'] = [strToU8(JSON.stringify(info)), { level: 6 }];
  const zip = zipSync(files);
  const d = new Date();
  const name = `Pocket Reader backup ${stats.dayKey(d)}.zip`;
  return { blob: new Blob([zip], { type: 'application/zip' }), name, books: books.length };
}

/** What a backup file holds, before restoring it: {info, entries}. Throws if it isn't one. */
export async function readBackup(file) {
  let entries;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  } catch {
    throw new Error('That file isn’t a Pocket Reader backup.');
  }
  const raw = entries['pocketreader.json'];
  const info = raw && JSON.parse(strFromU8(raw));
  if (info?.app !== 'PocketReader' || !Array.isArray(info.books)) throw new Error('That file isn’t a Pocket Reader backup.');
  return { info, entries };
}

/**
 * Puts a backup's books and settings on this phone. Books already here are kept, with the bookmarks
 * and notes from the backup added to them. Returns {added, merged}.
 */
export async function restore({ info, entries }, onProgress) {
  const have = new Map((await db.all('books')).map((b) => [b.id, b]));
  let added = 0, merged = 0;
  const blob = (path) => {
    const bytes = entries[path];
    if (!bytes) return null;
    const type = info.types?.[path] || '';
    const name = info.types?.[path + '#name'];
    return name ? new File([bytes], name, { type }) : new Blob([bytes], { type });
  };
  // The welcome guide is made on every phone: the backup's copy counts as the one already here.
  const welcome = (b) => b.title === 'Welcome to Pocket Reader' && b.pageCount <= 5;
  const myWelcome = [...have.values()].find(welcome);
  for (let i = 0; i < info.books.length; i++) {
    const b = info.books[i];
    const mine = have.get(b.id) || (welcome(b) ? myWelcome : null);
    if (mine) {
      const ids = new Set((mine.marks || []).map((m) => m.id));
      const extra = (b.marks || []).filter((m) => !ids.has(m.id));
      if (extra.length) { mine.marks = [...(mine.marks || []), ...extra]; await db.put('books', mine); }
      merged++;
    } else {
      const f = blob(`files/${b.id}`);
      if (f) await db.put('files', f, b.id);
      const imgs = [], texts = [];
      for (const path of Object.keys(entries)) {
        if (path.startsWith(`images/${b.id}:`)) imgs.push([path.slice(7), blob(path)]);
        else if (path.startsWith(`texts/${b.id}:`)) texts.push([path.slice(6), strFromU8(entries[path])]);
      }
      if (imgs.length) await db.putMany('images', imgs);
      if (texts.length) await db.putMany('texts', texts);
      await db.put('books', b);
      added++;
    }
    onProgress?.((i + 1) / info.books.length);
  }
  try {
    for (const [k, v] of Object.entries(info.settings || {})) if (k.startsWith('pr-') && !LOCAL_ONLY.test(k)) localStorage.setItem(k, v);
  } catch {}
  stats.merge(info.stats);
  return { added, merged };
}
