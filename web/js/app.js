import * as books from './books.js';
import * as db from './db.js';
import { Reader } from './player.js';
import { BUILT_IN_VOICES, SYSTEM_VOICE, voiceById, downloadedVoiceIds, removeVoice, voicesIn, sameLanguage, LANGUAGES, CAST_VOICE } from './voices.js';
import { detectLanguage } from './language.js';
import { fileToCanvas, detectCorners, straighten, cleanUp, canvasToBlob } from './imaging.js';
import { recognize } from './ocr.js';
import { ranges, chapterAt } from './chapters.js';
import { icon, iconEl, hydrateIcons } from './icons.js';
import { fmtTime, saveSettings, wavURL } from './voice-engine.js';
import * as exporter from './export.js';
import { pageContent, sentenceText } from './text.js';
import { APP_VERSION, APP_NOTES } from './version.js';
import { checkForUpdate, downloadUpdate, justUpdatedFrom } from './update.js';
import { Music, STYLES, LEVELS, clearMusic } from './music.js';
import { Ambient, SOUNDS, SOUND_LEVELS } from './ambient.js';
import { readEpub, readPlainText, readArticle, readPasted } from './ebooks.js';
import * as store from './store.js';
import { define } from './lookup.js';
import * as stats from './stats.js';
import { makeBackup, readBackup, restore } from './backup.js';
import { pronunciationFixes } from './text.js';
import { quoteCard } from './quote.js';
import { findNames, guessGenders, pitchOf } from './characters.js';
import { trainSettings, saveTrainSettings, trainProgress, resetTraining, speedAt, trainFraction, trainSummary, MIN_SPEED, MAX_SPEED } from './training.js';
import { chime } from './audio-tweaks.js';
import { dueMarks, schedule as scheduleReview, PER_DAY } from './review.js';
import { fetchFeed, newItems } from './feeds.js';
import { handoffData, handoffURL, readHandoff, findSameBook, applyHandoff, qrSVG, scanFrame } from './handoff.js';
import { LANGS, langName, translateText, translatePage, usage as translateUsage, isOnDevice, DAILY_FREE, DAILY_WITH_EMAIL } from './translate.js';
import * as claude from './claude.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};

const reader = new Reader();
window.pocketReader = reader; // handy for debugging from the console
const music = new Music();
window.pocketMusic = music;
const ambient = new Ambient();
window.pocketAmbient = ambient;

// ---------------- Text and theme ----------------
// Theme, font, size and spacing for reading, kept on this phone.

const LOOK_KEY = 'pr-look';
const SPACING = { tight: 1.4, normal: 1.6, roomy: 1.9 };
let look = { theme: 'auto', font: 'serif', size: 19, spacing: 'normal', focus: false };
try { look = { ...look, size: Number(localStorage.getItem('pr-font')) || 19, ...JSON.parse(localStorage.getItem(LOOK_KEY) || '{}') }; } catch {}
function applyLook() {
  const root = document.documentElement;
  const bedtime = reader.bedtimeNow();
  const theme = bedtime ? 'black' : look.theme;
  if (theme === 'auto') delete root.dataset.theme; else root.dataset.theme = theme;
  if (bedtime) root.dataset.bedtime = ''; else delete root.dataset.bedtime;
  if (look.font === 'serif') delete root.dataset.font; else root.dataset.font = look.font;
  if (look.focus) root.dataset.focus = ''; else delete root.dataset.focus;
  root.style.setProperty('--font-size', look.size + 'px');
  root.style.setProperty('--line-height', SPACING[look.spacing] || 1.6);
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    m.dataset.orig ||= m.content;
    m.content = theme === 'auto' ? m.dataset.orig : bg || m.dataset.orig;
  }
}
function saveLook(patch) {
  Object.assign(look, patch);
  try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch {}
  applyLook();
// Bedtime mode can start or end while the app is open (in the evening setting).
setInterval(() => { if (reader.bedtimeNow() !== ('bedtime' in document.documentElement.dataset)) applyLook(); }, 60000);
}
applyLook();
// Bedtime mode can start or end while the app is open (in the evening setting).
setInterval(() => { if (reader.bedtimeNow() !== ('bedtime' in document.documentElement.dataset)) applyLook(); }, 60000);

// ---------------- Screens ----------------

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

// ---------------- Progress ----------------
// Anything that makes you wait shows a bar and roughly how long is left, never just a spinning
// circle. When the real progress is known (bytes downloaded, pages read) the bar shows it; when it
// isn't (waiting on a website), the bar moves on an estimate of how long that usually takes.

const busyState = { stage: '', t0: 0, f: null, expect: 4, timer: 0 };

/** A short "how long is left": "12 s", "3 min". */
function fmtLeft(secs) {
  if (secs < 60) return `${Math.max(1, Math.ceil(secs))} s`;
  return fmtTime(secs);
}

/**
 * The waiting box. `f` is the fraction done (0–1) when known; `expect` is about how many seconds
 * the job usually takes, for the estimate when it isn't. busy(null) closes it.
 */
function busy(text, f = null, expect) {
  clearInterval(busyState.timer);
  $('#busy').hidden = !text;
  if (!text) { busyState.stage = ''; return; }
  // A new job (not just new numbers in the same message) starts the clock again.
  const stage = text.replace(/[\d.,]+\s*(%|MB)?/g, '#');
  if (stage !== busyState.stage) { busyState.stage = stage; busyState.t0 = performance.now(); busyState.expect = expect || 4; busyState.last = null; }
  else if (expect) busyState.expect = expect;
  busyState.f = typeof f === 'number' && isFinite(f) ? Math.max(0, Math.min(1, f)) : null;
  // The same job never goes backwards (some report their steps out of order).
  if (stage === busyState.stage && busyState.f != null && busyState.last != null) busyState.f = Math.max(busyState.f, busyState.last);
  busyState.last = busyState.f;
  $('#busy-text').textContent = text;
  drawBusy();
  busyState.timer = setInterval(drawBusy, 250);
}

/** A small bar that moves on an estimate (about `expect` seconds), for waits shown in a page. */
function estimateBar(expect) {
  const fill = el('div');
  const bar = el('div', { class: 'status-bar inline-bar', role: 'progressbar' }, fill);
  const t0 = performance.now();
  const tick = () => {
    const secs = (performance.now() - t0) / 1000;
    if (!bar.isConnected && secs > 1) return;
    fill.style.width = `${(92 * (1 - Math.exp((-1.6 * secs) / expect))).toFixed(1)}%`;
    setTimeout(tick, 250);
  };
  tick();
  return bar;
}

function drawBusy() {
  const { f, t0, expect } = busyState;
  const secs = (performance.now() - t0) / 1000;
  let shown, left;
  if (f != null) {
    shown = f;
    left = f >= 0.03 && secs > 1 ? `${Math.round(f * 100)}% · about ${fmtLeft((secs * (1 - f)) / f)} left` : `${Math.round(f * 100)}%`;
  } else {
    // An estimate: quick at first, slowing as it nears the end, never quite full until it's done.
    shown = 0.92 * (1 - Math.exp((-1.6 * secs) / expect));
    left = secs < expect ? `About ${fmtLeft(expect - secs)} left` : secs < expect * 3 ? 'Almost done…' : 'Taking longer than usual…';
  }
  $('#busy-bar').style.width = `${(shown * 100).toFixed(1)}%`;
  $('#busy-left').textContent = left;
}

// ---------------- Sheets ----------------

let sheetResolve = null;
function closeSheet(value) {
  stopDictation();
  $('#sheet').hidden = true;
  $('#sheet-backdrop').hidden = true;
  const r = sheetResolve;
  sheetResolve = null;
  r?.(value);
}
$('#sheet-backdrop').addEventListener('click', () => closeSheet(null));

/** Bottom sheet. items: [{label, sub, check, danger, value}] → resolves the chosen value (or null). */
function sheet({ title, text, body, items = [], input, inputType = 'text', inputValue = '', multiline = false, okLabel = 'OK', closeLabel = 'Cancel', dictate = false }) {
  if (sheetResolve) closeSheet(null);
  items = items.filter(Boolean); // menus leave out options that don't apply as null
  const box = $('#sheet');
  box.replaceChildren();
  if (title) box.append(el('h3', {}, title));
  if (text) box.append(el('p', {}, text));
  if (body) box.append(body);
  let field = null;
  if (input) {
    field = multiline
      ? el('textarea', { placeholder: input, rows: 7 })
      : el('input', { type: inputType, placeholder: input, inputmode: inputType === 'number' ? 'numeric' : null,
        autocapitalize: inputType === 'url' ? 'off' : null, autocorrect: inputType === 'url' ? 'off' : null });
    field.value = inputValue;
    box.append(field);
    if (dictate) box.append(dictateControl(field, dictate === 'now'));
    items = [{ label: okLabel, value: '__ok' }, ...items];
  }
  for (const it of items) {
    const b = el('button', { class: 'item' + (it.danger ? ' danger' : '') },
      el('span', {}, it.label, it.sub ? el('span', { class: 'sub' }, it.sub) : null),
      it.check ? el('span', { class: 'check' }, iconEl('check', 20)) : null);
    b.addEventListener('click', () => {
      it.onTap?.(); // things the phone only allows straight from a tap (choosing a file, sharing)
      closeSheet(it.value === '__ok' ? field.value : it.value);
    });
    box.append(b);
  }
  box.append(el('button', { class: 'item cancel', onclick: () => closeSheet(null) }, closeLabel));
  $('#sheet-backdrop').hidden = false;
  box.hidden = false;
  if (field) {
    setTimeout(() => field.focus(), 50);
    if (!multiline) field.addEventListener('keydown', (e) => { if (e.key === 'Enter') closeSheet(field.value); });
  }
  return new Promise((resolve) => { sheetResolve = resolve; });
}

// ---------------- Speaking a note ----------------

let dictation = null;
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

/** A button under a text box that writes down what you say (or a hint to use the keyboard's microphone). */
function dictateControl(field, startNow) {
  if (!Recognition) return el('p', { class: 'hint' }, 'To speak instead of typing, tap the microphone on the keyboard.');
  const btn = el('button', { class: 'seg-btn wide-btn dictate' }, '🎤 Speak your note');
  const start = () => {
    if (dictation) return stopDictation();
    if (reader.playing) { reader.pause(); notice('Reading paused while you speak'); }
    const rec = new Recognition();
    rec.lang = reader.book?.lang || navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    const base = field.value ? field.value.replace(/\s*$/, ' ') : '';
    rec.onresult = (e) => {
      let said = '';
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      said = said.trim();
      field.value = base + (said ? said[0].toUpperCase() + said.slice(1) : '');
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Pocket Reader isn’t allowed to use the microphone. You can still dictate with the microphone on the keyboard.');
      stopDictation();
    };
    rec.onend = () => { if (dictation?.rec === rec) stopDictation(); };
    dictation = { rec, btn };
    btn.classList.add('on');
    btn.textContent = '■ Stop — listening…';
    try { rec.start(); } catch { stopDictation(); }
  };
  btn.addEventListener('click', start);
  if (startNow) setTimeout(start, 0);
  return btn;
}

function stopDictation() {
  if (!dictation) return;
  const { rec, btn } = dictation;
  dictation = null;
  try { rec.stop(); } catch {}
  btn.classList.remove('on');
  btn.textContent = '🎤 Speak your note';
}

/** A short message that floats over the screen for a few seconds, without stopping anything. */
function notice(msg, ms = 3500) {
  let n = document.getElementById('notice');
  if (!n) { n = el('div', { id: 'notice', role: 'status', 'aria-live': 'polite' }); document.body.append(n); }
  n.textContent = msg;
  n.classList.add('show');
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => n.classList.remove('show'), ms);
}

function toast(msg) {
  return sheet({ title: msg, items: [], closeLabel: 'OK' });
}

// ---------------- Library ----------------

// Shelves: each book is on Reading, Want to read or Finished. Up next: books to play after this one.
const SHELVES = { all: 'All', reading: 'Reading', want: 'Want to read', finished: 'Finished' };
const SORTS = { recent: 'Recent', title: 'Title', author: 'Author' };
const shelfOf = (b) => b.shelf || (b.finished ? 'finished' : 'reading');
const LIB_KEY = 'pr-lib';
let libView = { shelf: 'all', sort: 'recent' };
try { libView = { ...libView, ...JSON.parse(localStorage.getItem(LIB_KEY) || '{}') }; } catch {}
const saveLibView = (patch) => { Object.assign(libView, patch); try { localStorage.setItem(LIB_KEY, JSON.stringify(libView)); } catch {} };

const QUEUE_KEY = 'pr-queue';
const upNext = {
  get() { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; } },
  set(ids) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify([...new Set(ids)])); } catch {} },
  has(id) { return this.get().includes(id); },
  add(id) { this.set([...this.get().filter((x) => x !== id), id]); },
  remove(id) { this.set(this.get().filter((x) => x !== id)); },
};

// A plain cover for books without a picture: the first letter on a colour picked from the title.
function coverColor(title) {
  let h = 0;
  for (const c of title) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 38% 42%)`;
}

const coverURLs = [];
function bookCover(b) {
  const cover = el('div', { class: 'book-cover', style: `background:${coverColor(b.title)};color:#fff` }, (b.title.trim()[0] || '?').toUpperCase());
  books.coverImage(b).then((blob) => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    coverURLs.push(u);
    cover.style.background = '';
    cover.replaceChildren(el('img', { src: u, alt: '' }));
  }).catch(() => {});
  return cover;
}

function bookRow(b, { queued = false } = {}) {
  const pct = b.pageCount > 1 ? Math.round((b.page / (b.pageCount - 1)) * 100) : 0;
  const more = el('button', { class: 'icon-btn', 'aria-label': 'More' }, iconEl('more'));
  more.addEventListener('click', (e) => { e.stopPropagation(); bookMenu(b); });
  const shelf = shelfOf(b);
  const where = shelf === 'finished' ? 'Finished' : shelf === 'want' && !b.page ? 'Want to read' : `Page ${b.page + 1} of ${b.pageCount}`;
  const row = el('li', { class: 'book' },
    bookCover(b),
    el('div', { class: 'book-info' },
      el('div', { class: 'book-title' }, b.title),
      el('div', { class: 'book-sub' }, `${b.author ? b.author + ' · ' : ''}${where}`),
      shelf === 'finished' ? null : el('div', { class: 'progress' }, el('div', { style: `width:${pct}%` }))),
    queued ? el('button', { class: 'icon-btn', 'aria-label': 'Remove from Up next', onclick: (e) => { e.stopPropagation(); upNext.remove(b.id); renderLibrary(); } }, iconEl('close')) : more);
  row.addEventListener('click', () => openBook(b.id));
  return row;
}

async function renderLibrary() {
  renderGoalRing();
  const list = $('#book-list');
  const all = await books.listBooks();
  for (const u of coverURLs.splice(0)) URL.revokeObjectURL(u);
  list.replaceChildren();
  $('#lib-empty').hidden = all.length > 0;

  // Up next
  const byId = new Map(all.map((b) => [b.id, b]));
  const queue = upNext.get().filter((id) => byId.has(id));
  if (queue.length !== upNext.get().length) upNext.set(queue);
  $('#queue-section').hidden = !queue.length;
  $('#queue-list').replaceChildren(...queue.map((id) => bookRow(byId.get(id), { queued: true })));

  // Shelves and order
  const counts = { all: all.length, reading: 0, want: 0, finished: 0 };
  for (const b of all) counts[shelfOf(b)]++;
  if (!libView.shelf.startsWith('c:') && !counts[libView.shelf]) libView.shelf = 'all';
  const chips = $('#shelf-chips');
  chips.hidden = all.length < 2;
  chips.replaceChildren(...Object.entries(SHELVES).filter(([k]) => k === 'all' || counts[k]).map(([k, label]) =>
    el('button', { class: 'chip' + (libView.shelf === k ? ' on' : ''), onclick: () => { saveLibView({ shelf: k }); renderLibrary(); } }, `${label} ${counts[k]}`)));
  $('#sort-btn').hidden = all.length < 2;
  $('#sort-btn').textContent = `By ${SORTS[libView.sort].toLowerCase()}`;
  // Collections (a series, or any group) get a chip too, after the shelves.
  const colls = [...new Set(all.map((b) => b.collection).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (libView.shelf.startsWith('c:') && !colls.includes(libView.shelf.slice(2))) libView.shelf = 'all';
  chips.append(...colls.map((c) => el('button', { class: 'chip coll' + (libView.shelf === 'c:' + c ? ' on' : ''), onclick: () => { saveLibView({ shelf: 'c:' + c }); renderLibrary(); } },
    `${c} ${all.filter((b) => b.collection === c).length}`)));
  if (colls.length) chips.hidden = false;
  const inColl = libView.shelf.startsWith('c:') ? libView.shelf.slice(2) : null;
  let shown = libView.shelf === 'all' ? all : inColl ? inCollection(all, inColl) : all.filter((b) => shelfOf(b) === libView.shelf);
  // By title without "The" or "A"; by author's last name, with books that have no author last.
  const titleKey = (b) => b.title.replace(/^(the|a|an)\s+/i, '');
  const authorKey = (b) => (b.author || '').trim().split(/\s+/).pop();
  const cmp = (x, y) => x.localeCompare(y, undefined, { sensitivity: 'base', numeric: true });
  if (inColl) { /* a collection keeps its own order */ } else if (libView.sort === 'title') shown = [...shown].sort((a, b) => cmp(titleKey(a), titleKey(b)));
  else if (libView.sort === 'author' && !inColl) shown = [...shown].sort((a, b) => (!authorKey(a) - !authorKey(b)) || cmp(authorKey(a), authorKey(b)) || cmp(titleKey(a), titleKey(b)));
  for (const b of shown) list.append(bookRow(b));

  renderDownloads();
  renderReviewCard(all);
  checkFeedsSoon();
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#install-hint').hidden = standalone || !/iPhone|iPad|iPod/.test(navigator.userAgent);
}

$('#sort-btn').addEventListener('click', () => sortMenu());
/** A collection's books in order: their number in the series if set, then by title. */
function inCollection(all, name) {
  return all.filter((b) => b.collection === name).sort((a, b) =>
    (a.seriesNo ?? 1e9) - (b.seriesNo ?? 1e9) || a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
}

/** The next book in this book's collection that isn't finished yet, or null. */
async function nextInCollection(b) {
  if (!b.collection) return null;
  const list = inCollection(await books.listBooks(), b.collection);
  const i = list.findIndex((x) => x.id === b.id);
  return list.slice(i + 1).find((x) => !x.finished) || null;
}

async function collectionMenu(b) {
  const all = await books.listBooks();
  const colls = [...new Set(all.map((x) => x.collection).filter(Boolean))].sort((a, c) => a.localeCompare(c));
  const v = await sheet({
    title: 'Collection',
    text: 'Group books, like a series or a book club list. A collection plays in order: finishing one book offers the next.',
    items: [
      ...colls.map((c) => ({ label: c, value: 'c:' + c, check: b.collection === c })),
      { label: 'New collection…', value: 'new' },
      b.collection ? { label: 'Number in the series…', sub: b.seriesNo != null ? `Book ${b.seriesNo}` : 'Sets the order', value: 'num' } : null,
      b.collection ? { label: 'Take out of the collection', value: 'none', danger: true } : null,
    ],
  });
  if (!v) return;
  if (v === 'new') {
    const name = await sheet({ title: 'New collection', input: 'Name, e.g. Sherlock Holmes', inputValue: b.author || '', okLabel: 'Add' });
    if (!name?.trim()) return;
    b.collection = name.trim().slice(0, 60);
  } else if (v === 'none') { b.collection = null; b.seriesNo = null; }
  else if (v === 'num') {
    const n = await sheet({ title: `Number in “${b.collection}”`, input: 'e.g. 2', inputType: 'number', inputValue: b.seriesNo ?? '', okLabel: 'Save' });
    if (n == null) return;
    b.seriesNo = n === '' ? null : Number(n);
  } else b.collection = v.slice(2);
  await books.saveBook(b);
  renderLibrary();
}

async function sortMenu() {
  const v = await sheet({ title: 'Order books by', items: Object.entries(SORTS).map(([k, label]) => ({ label, value: k, check: libView.sort === k })) });
  if (v) { saveLibView({ sort: v }); renderLibrary(); }
}

async function bookMenu(b) {
  const queued = upNext.has(b.id);
  const shelf = shelfOf(b);
  const choice = await sheet({
    title: b.title,
    items: [
      { label: queued ? 'Remove from Up next' : 'Add to Up next', sub: queued ? null : 'Plays after the book you’re listening to ends', value: 'queue' },
      { label: 'Shelf…', sub: SHELVES[shelf], value: 'shelf' },
      { label: 'Collection…', sub: b.collection ? `${b.collection}${b.seriesNo != null ? ` · book ${b.seriesNo}` : ''}` : 'A series, or any group of books', value: 'coll' },
      b.marks?.some((m) => m.highlight || m.note || m.bookmark) ? { label: 'Share highlights and notes…', value: 'export' } : null,
      { label: 'Rename', value: 'rename' },
      { label: 'Delete', value: 'delete', danger: true },
    ],
  });
  if (choice === 'queue') { if (queued) upNext.remove(b.id); else upNext.add(b.id); renderLibrary(); }
  else if (choice === 'shelf') {
    const v = await sheet({ title: 'Put on the shelf', items: ['reading', 'want', 'finished'].map((k) => ({ label: SHELVES[k], value: k, check: shelf === k })) });
    if (v) {
      b.shelf = v;
      if (v === 'finished') b.finished ||= Date.now(); else b.finished = null;
      await books.saveBook(b);
      renderLibrary();
    }
  } else if (choice === 'coll') collectionMenu(b);
  else if (choice === 'export') shareMarks([b]);
  else if (choice === 'rename') {
    const name = await sheet({ title: 'Rename', input: 'Title', inputValue: b.title, okLabel: 'Save' });
    if (name && name.trim()) { b.title = name.trim(); await books.saveBook(b); renderLibrary(); }
  } else if (choice === 'delete') {
    const sure = await sheet({ title: `Delete “${b.title}”?`, text: 'This removes the book and its audio from this phone.', items: [{ label: 'Delete', value: true, danger: true }] });
    if (sure) { await books.deleteBook(b.id); upNext.remove(b.id); renderLibrary(); }
  }
}

$('#pick-pdf').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const name = file.name || '';
  const kind = /\.epub$/i.test(name) || file.type === 'application/epub+zip' ? 'epub'
    : /\.txt$/i.test(name) || file.type === 'text/plain' ? 'text' : 'pdf';
  busy(kind === 'pdf' ? 'Opening PDF…' : 'Opening book…', null, 3);
  try {
    let b;
    if (kind === 'pdf') b = await books.addPDF(file);
    else {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const fallback = name.replace(/\.(epub|txt)$/i, '').replace(/[_]+/g, ' ');
      const parsed = kind === 'epub' ? readEpub(bytes) : readPlainText(store.decodeText(bytes), fallback);
      if (!parsed.title || parsed.title === 'Untitled book') parsed.title = fallback;
      b = await books.addTextBook(parsed, { from: kind });
    }
    busy(null);
    await openBook(b.id);
  } catch (err) {
    busy(null);
    toast(`Couldn’t open that ${kind === 'pdf' ? 'PDF' : 'book'}. ` + (err.message || ''));
  }
});

// ---------------- Daily highlight review ----------------

function renderReviewCard(all) {
  const due = settingsNow().review === false ? [] : dueMarks(all);
  $('#review-card').hidden = !due.length;
  if (due.length) $('#review-text').textContent = `${due.length} ${due.length === 1 ? 'highlight' : 'highlights'} to look back on · a minute or two`;
}
$('#review-card').addEventListener('click', () => reviewHighlights());

/** Goes through today's highlights one by one: hear it, remember it, or see it again soon. */
async function reviewHighlights() {
  const all = await books.listBooks();
  const due = dueMarks(all);
  if (!due.length) {
    const any = all.some((b) => b.marks?.some((m) => m.highlight || m.note));
    return toast(any ? 'Nothing to review today. Your highlights come back on their own, spaced out so they stick.'
      : 'No highlights yet. Press and hold a sentence in a book to highlight it, and it comes back here to review.');
  }
  let done = 0;
  for (let k = 0; k < due.length; k++) {
    const { book, mark } = due[k];
    const body = el('div', { class: 'recap' },
      el('p', { class: 'muted small' }, `${k + 1} of ${due.length} · ${book.title}, page ${mark.page + 1}`),
      el('blockquote', {}, `“${mark.text}”`, mark.note ? el('span', { class: 'sub' }, `Your note: ${mark.note}`) : null));
    let v;
    do {
      v = await sheet({
        title: 'Look back',
        body,
        items: [
          { label: 'Read it to me', value: 'hear' },
          { label: 'I remember it', sub: 'Comes back later, further apart each time', value: 'yes' },
          { label: 'Show me again tomorrow', value: 'again' },
          { label: 'Open it in the book', value: 'open' },
        ],
        closeLabel: 'Done for today',
      });
      if (v === 'hear' && window.speechSynthesis) {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(`${mark.text.replace(/[.!?…]+$/, '')}.${mark.note ? ` Your note: ${mark.note}` : ''}`);
        const sv = reader.systemVoice();
        if (sv) { u.voice = sv; u.lang = sv.lang; }
        speechSynthesis.speak(u);
      }
    } while (v === 'hear');
    if (!v) break;
    const days = scheduleReview(mark, v !== 'again');
    await books.saveBook(book);
    done++;
    if (v === 'open') { await openBook(book.id, { recap: false }); return reader.goTo(mark.page, mark.sentence); }
    if (k === due.length - 1) notice(`Done for today. ${done === 1 ? 'It comes' : 'They come'} back in ${days === 1 ? 'a day' : `${days} days`} or so.`, 4000);
  }
  renderLibrary();
}

// ---------------- Feeds ----------------
// Blogs and news sites you follow: new posts become short books in Up next. Checked when the library
// opens (at most once an hour), or now from the Feeds menu.

const feedList = () => settingsNow().feeds || [];
const saveFeeds = (list) => saveSettings({ feeds: list });
let feedsChecking = false;

/** A post as a book: its text from the feed, or the full article when the feed only has a summary. */
async function feedBook(feed, item) {
  const esc = (t) => t.replace(/</g, '&lt;');
  const wrap = (body) => `<html><head><title>${esc(item.title)}</title></head><body><article><h1>${esc(item.title)}</h1>${body}</article></body></html>`;
  let parsed = readArticle(wrap(/<[a-z][\s\S]*>/i.test(item.html) ? item.html : `<p>${esc(item.html)}</p>`), item.link);
  const len = parsed.sections[0].paragraphs.join(' ').length;
  if (len < 800 && item.link) {
    try {
      const r = await fetch(item.link, { mode: 'cors' });
      if (r.ok) { const full = readArticle(await r.text(), item.link); if (full.sections[0].paragraphs.join(' ').length > len * 1.5) parsed = full; }
    } catch {}
  }
  parsed.title = item.title;
  parsed.author = item.author || feed.title;
  return books.addTextBook(parsed, { from: 'feed', url: item.link, feed: feed.url, shelf: 'want' });
}

/** Looks for new posts in every feed. Returns how many were added. */
async function checkFeeds({ quiet = false } = {}) {
  if (feedsChecking || !feedList().length) return 0;
  feedsChecking = true;
  let added = 0;
  const names = [];
  try {
    const list = feedList();
    for (let k = 0; k < list.length; k++) {
      const f = list[k];
      if (!quiet) busy('Checking your feeds…', k / list.length);
      try {
        const got = await fetchFeed(f.url);
        const fresh = newItems(got, f.seen, f.seen?.length ? 5 : 3);
        for (const item of fresh.reverse()) { // oldest first, so Up next is in order
          const b = await feedBook({ ...f, title: f.title || got.title }, item);
          upNext.add(b.id);
          added++;
        }
        if (fresh.length) names.push(f.title || got.title);
        f.seen = [...new Set([...got.items.map((x) => x.id), ...(f.seen || [])])].slice(0, 300);
        f.last = Date.now();
        f.error = null;
      } catch (e) { f.error = e.message; }
    }
    saveFeeds(list);
  } finally {
    feedsChecking = false;
    if (!quiet) busy(null);
  }
  if (added) { notice(`${added} new ${added === 1 ? 'post' : 'posts'} from ${names.join(', ')} in Up next`, 4500); renderLibrary(); }
  return added;
}

/** When the library opens: new posts, at most once an hour. */
function checkFeedsSoon() {
  const due = feedList().some((f) => !f.last || Date.now() - f.last > 3600e3);
  if (due && navigator.onLine !== false) setTimeout(() => checkFeeds({ quiet: true }).catch(() => {}), 1500);
}

async function feedsMenu() {
  const list = feedList();
  const v = await sheet({
    title: 'Feeds',
    text: 'Follow blogs and news sites. Their new posts arrive in Up next as short books, ready to listen to. Use Get ready to listen to make their audio ahead.',
    items: [
      { label: 'Add a feed…', sub: 'A site’s address or its feed (RSS, Atom)', value: 'add' },
      list.length ? { label: 'Check for new posts now', value: 'check' } : null,
      ...list.map((f, i) => ({ label: f.title || f.url, sub: f.error ? `Couldn’t check: ${f.error}` : f.last ? `Checked ${new Date(f.last).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Not checked yet', value: 'f' + i })),
    ],
    closeLabel: 'Done',
  });
  if (v === 'add') return addFeed();
  if (v === 'check') { const n = await checkFeeds(); if (!n) toast('No new posts.'); return; }
  if (v?.startsWith('f')) {
    const f = list[+v.slice(1)];
    const w = await sheet({ title: f.title || f.url, text: f.url, items: [{ label: 'Stop following', danger: true, value: 'rm' }] });
    if (w === 'rm') { saveFeeds(list.filter((x) => x !== f)); notice(`Stopped following ${f.title || f.url}`); }
    return feedsMenu();
  }
}

async function addFeed(prefill = '') {
  const url = await sheet({ title: 'Add a feed', text: 'Type or paste a website’s address, like a blog or news site. Pocket Reader finds its feed.', input: 'example.com/blog', inputType: 'url', inputValue: prefill, okLabel: 'Follow' });
  if (!url?.trim()) return;
  busy('Finding the feed…', null, 5);
  let got;
  try { got = await fetchFeed(url); } catch (e) { busy(null); return toast(navigator.onLine === false ? 'You’re offline. Connect to the internet to add a feed.' : e.message); }
  busy(null);
  const list = feedList();
  if (list.some((f) => f.url === got.url)) return toast(`You already follow ${got.title}.`);
  const fresh = got.items.slice(0, 3);
  list.push({ url: got.url, title: got.title, seen: [], added: Date.now() });
  saveFeeds(list);
  const v = await sheet({
    title: `Following ${got.title}`,
    text: `${got.items.length} recent ${got.items.length === 1 ? 'post' : 'posts'}.${got.relayed ? ' This site only shares its feed with websites, so it’s read through rss2json.com, a free feed reader.' : ''} ${fresh.length === 1 ? 'The newest one goes' : `The newest ${fresh.length} go`} into Up next now, and new ones arrive as they’re posted.`,
    items: [{ label: 'Add them to Up next', value: 'go' }, { label: 'Only new posts from now on', value: 'later' }],
  });
  if (v === 'later') { list[list.length - 1].seen = got.items.map((x) => x.id); list[list.length - 1].last = Date.now(); saveFeeds(list); return; }
  await checkFeeds();
}

// ---------------- Hand off to another device ----------------

const appBase = () => location.origin + location.pathname.replace(/index\.html$/, '');

async function handoffMenu() {
  const b = reader.book;
  if (!b) return;
  if (reader.playing) reader.pause();
  reader.savePosition();
  const data = handoffData(b, reader.rate);
  const url = await handoffURL(data, appBase());
  const svg = await qrSVG(url);
  const cut = (await readHandoff(url))?.cut || 0;
  const canGet = !!data.src;
  const body = el('div', { class: 'handoff' }, svg,
    el('p', { class: 'muted small' }, `Page ${b.page + 1}, ${data.m.length} ${data.m.length === 1 ? 'mark' : 'marks'}${cut ? ` (the oldest ${cut} left out to keep the code small)` : ''}, at ${speedLabel(data.r)}.`));
  const v = await sheet({
    title: 'Carry on on another device',
    text: `On the other iPhone or iPad, open Pocket Reader, then ⋯ › Scan a hand-off code, and point it at this code. ${canGet ? 'It gets the book there too.' : 'That device needs this book already (open the same file there); the place and marks are then moved over.'}`,
    body,
    items: [
      navigator.share ? { label: 'Send the link instead', sub: 'By AirDrop, Messages or email', value: 'share' } : null,
      { label: 'Copy the link', value: 'copy' },
    ],
    closeLabel: 'Done',
  });
  if (v === 'share') navigator.share({ title: b.title, text: `Carry on “${b.title}” in Pocket Reader`, url }).catch(() => {});
  else if (v === 'copy') { try { await navigator.clipboard.writeText(url); notice('Copied'); } catch { toast('Couldn’t copy on this phone.'); } }
}

/** The camera, looking for a hand-off code. */
async function scanHandoff() {
  if (!navigator.mediaDevices?.getUserMedia) return toast('This browser can’t use the camera. Open the link from the other device instead (Send the link).');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch (e) {
    return toast('Pocket Reader needs the camera to scan the code. Allow it in Settings › Safari › Camera, or send the link from the other device instead.');
  }
  const video = el('video', { class: 'scan-video', playsinline: '', muted: '', autoplay: '' });
  video.srcObject = stream;
  video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  let found = null, stop = false;
  const look = async () => {
    if (stop) return;
    if (video.videoWidth) {
      const w = 480, h = Math.round((video.videoHeight / video.videoWidth) * w);
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      const code = await scanFrame(ctx.getImageData(0, 0, w, h)).catch(() => null);
      if (code && (await readHandoff(code))) { found = code; return closeSheet('found'); }
    }
    setTimeout(look, 180);
  };
  look();
  const v = await sheet({ title: 'Scan a hand-off code', text: 'Point the camera at the code on the other device: ⋯ › Hand off to another device.', body: video, closeLabel: 'Cancel' });
  stop = true;
  for (const t of stream.getTracks()) t.stop();
  if (v === 'found' && found) await receiveHandoff(await readHandoff(found));
}

async function receiveHandoff(d) {
  let all = await books.listBooks();
  let b = findSameBook(all, d);
  if (!b && d.src) {
    const ok = await sheet({ title: `Carry on “${d.t}”`, text: `${d.a ? d.a + ' · ' : ''}Page ${d.p + 1}. It isn’t on this device yet: get it now?`, items: [{ label: 'Get the book', value: 'get' }] });
    if (ok !== 'get') return;
    try {
      if (d.src.k === 'url') {
        await addArticle(d.src.id);
      } else {
        busy('Downloading the book…', 0);
        const got = await store.download({ source: d.src.k === 'se' ? 'se' : 'ia', id: d.src.id, title: d.t, author: d.a }, (f) => busy('Downloading the book…', f, 8));
        busy('Preparing the book…', null, 3);
        const parsed = got.kind === 'epub' ? readEpub(got.bytes) : readPlainText(store.decodeText(got.bytes, got.latin1), d.t);
        parsed.title = d.t;
        if (!parsed.author) parsed.author = d.a;
        await books.addTextBook(parsed, { from: d.src.k === 'se' ? 'standardebooks' : 'gutenberg', sourceId: d.src.id });
        busy(null);
      }
    } catch (e) { busy(null); return toast(`Couldn’t get the book. ${e.message || ''}`); }
    all = await books.listBooks();
    b = findSameBook(all, d) || all.find((x) => x.sourceId === d.src.id || x.url === d.src.id);
  }
  if (!b) {
    // Kept until the same book is added here.
    saveSettings({ pendingHandoffs: [...(settingsNow().pendingHandoffs || []).filter((x) => x.t !== d.t), d].slice(-10) });
    return toast(`“${d.t}” isn’t on this device. Add the same book here (open the same file), and your place and marks move over by themselves.`);
  }
  await placeHandoff(b, d);
}

async function placeHandoff(b, d) {
  if (reader.book?.id === b.id) { reader.close(); b = await books.getBook(b.id); }
  const texts = new Map();
  for (const [page] of d.m || []) if (!texts.has(page)) texts.set(page, pageContentFor(await books.pageText(b, page, false).catch(() => '')));
  const added = applyHandoff(b, d, (page, sentence) => {
    const c = texts.get(page);
    return c?.sentences[sentence] ? sentenceText(c, sentence).slice(0, 400) : '';
  });
  await books.saveBook(b);
  await openBook(b.id, { recap: false });
  notice(`Carrying on from page ${d.p + 1}${added ? ` · ${added} ${added === 1 ? 'mark' : 'marks'} added` : ''}`, 4000);
}
const pageContentFor = (text) => pageContent(text || '');

/** A book was just added: a hand-off waiting for it moves over now. */
async function pendingHandoffFor(b) {
  const list = settingsNow().pendingHandoffs || [];
  const d = list.find((x) => findSameBook([b], x));
  if (!d) return false;
  saveSettings({ pendingHandoffs: list.filter((x) => x !== d) });
  await placeHandoff(b, d);
  return true;
}

// ---------------- Free books ----------------

let storeSearch = 0;
$('#free-btn').addEventListener('click', () => {
  show('store');
  if (!$('#store-list').children.length) runStoreSearch('');
});
$('#store-back').addEventListener('click', () => { show('library'); renderLibrary(); });
$('#store-form').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#store-q').blur();
  runStoreSearch($('#store-q').value.trim());
});

async function runStoreSearch(q) {
  const n = ++storeSearch;
  const list = $('#store-list');
  $('#store-note').replaceChildren(q ? `Searching for “${q}”…` : 'Loading popular books…', estimateBar(5));
  list.replaceChildren();
  let results;
  try {
    results = await store.searchAll(q);
  } catch (err) {
    if (n !== storeSearch) return;
    $('#store-note').textContent = navigator.onLine === false ? 'You’re offline. Connect to the internet to find books.' : `Couldn’t search right now. ${err.message || ''}`;
    return;
  }
  if (n !== storeSearch) return;
  $('#store-note').textContent = results.length ? (q ? `${results.length} found` : 'Popular classics. Search for a title or author.') : `Nothing found for “${q}”. Try the author’s last name or fewer words.`;
  for (const r of results) {
    const cover = el('div', { class: 'book-cover' }, (r.title.trim()[0] || '?').toUpperCase());
    if (r.cover) {
      const img = el('img', { src: r.cover, alt: '', loading: 'lazy' });
      img.addEventListener('load', () => cover.replaceChildren(img), { once: true });
    }
    const row = el('li', { class: 'book' }, cover,
      el('div', { class: 'book-info' },
        el('div', { class: 'book-title' }, r.title),
        el('div', { class: 'book-sub' }, r.author || 'Unknown author'),
        el('span', { class: 'source-tag' }, r.note)),
      el('span', { class: 'icon-btn', 'aria-hidden': 'true' }, iconEl('download', 22)));
    row.addEventListener('click', () => getFreeBook(r));
    list.append(row);
  }
}

async function getFreeBook(r) {
  const ok = await sheet({
    title: r.title,
    text: `${r.author ? r.author + ' · ' : ''}${r.note}. Free to download and keep.`,
    items: [{ label: 'Add to my library', sub: 'Downloads the book (usually under 2 MB)', value: 'add' }],
  });
  if (ok !== 'add') return;
  busy('Downloading…');
  try {
    const got = await store.download(r, (f, bytes) => busy(f == null ? `Downloading… ${(bytes / 1e6).toFixed(1)} MB` : 'Downloading the book…', f, 8));
    busy('Preparing the book…', null, 3);
    const parsed = got.kind === 'epub' ? readEpub(got.bytes) : readPlainText(store.decodeText(got.bytes, got.latin1), r.title);
    if (!parsed.title || parsed.title === 'Untitled book') parsed.title = r.title;
    if (!parsed.author) parsed.author = r.author;
    const b = await books.addTextBook(parsed, { from: r.source === 'se' ? 'standardebooks' : 'gutenberg', sourceId: r.id });
    busy(null);
    await openBook(b.id);
  } catch (err) {
    busy(null);
    toast(navigator.onLine === false ? 'You’re offline. Connect to the internet to download books.' : `Couldn’t get that book. ${err.message || ''}`);
  }
}

// ---------------- Articles and pasted text ----------------

$('#article-btn').addEventListener('click', async () => {
  const v = await sheet({
    title: 'Add an article or text',
    text: 'Paste a link to a web article, or paste the text itself.',
    input: 'https://… or the text', multiline: true, okLabel: 'Add',
    items: [
      navigator.clipboard?.readText ? { label: 'Add what I copied', sub: 'A link or text you copied in another app', value: '__clip' } : null,
      { label: 'Send to Pocket Reader from other apps…', sub: 'How to add links and text in a couple of taps', value: '__how' },
      { label: 'Follow a blog or news site…', sub: 'New posts arrive in Up next', value: '__feed' },
    ],
  });
  if (v === '__clip') return addFromClipboard();
  if (v === '__feed') return addFeed();
  if (v === '__how') return sendHereGuide();
  if (!v || !v.trim()) return;
  return addLinkOrText(v);
});

/** A link becomes an article; anything else long enough is read as pasted text. */
async function addLinkOrText(v, title) {
  const t = v.trim();
  if (/^https?:\/\/\S+$/i.test(t)) return addArticle(t);
  if (t.length < 20) return toast('That’s too short to read. Paste a link, or more of the text.');
  const parsed = readPasted(t);
  if (title && parsed.title) parsed.title = title;
  const b = await books.addTextBook(parsed, { from: 'pasted' });
  await openBook(b.id);
}

async function addFromClipboard() {
  let t = '';
  try { t = await navigator.clipboard.readText(); } catch {}
  if (!t?.trim()) return toast('Nothing copied yet. Copy a link or some text in another app, then try again.');
  // A link inside shared text ("Read this: https://…") is the article.
  const url = t.trim().match(/^https?:\/\/\S+$/i) ? t.trim() : (t.length < 300 && t.match(/https?:\/\/\S+/i)?.[0]);
  return addLinkOrText(url || t);
}

async function sendHereGuide() {
  const base = location.href.split(/[?#]/)[0];
  const v = await sheet({
    title: 'Send to Pocket Reader',
    text: 'On iPhone, apps can’t send things straight into a web app on the Home Screen (Apple only allows that for App Store apps). The quickest way: in any app, tap Share › Copy (or copy a link or text), then open Pocket Reader and tap Article or text › Add what I copied. On Android, once Pocket Reader is installed it appears in the share menu. On a computer, add the bookmark below to your browser’s bookmarks bar and click it on any article.',
    items: [
      { label: 'Copy the bookmark for computers', sub: 'Adds the page you’re on to Pocket Reader', value: 'bm' },
      { label: 'Copy a link that adds something', sub: `${base}?add=…  (put a web address or text after add=)`, value: 'link' },
    ],
    closeLabel: 'Done',
  });
  const copy = async (text, msg) => { try { await navigator.clipboard.writeText(text); notice(msg); } catch { toast(text); } };
  if (v === 'bm') copy(`javascript:location.href='${base}?add='+encodeURIComponent(location.href)`, 'Bookmark copied. Make a new bookmark and paste it as the address.');
  if (v === 'link') copy(`${base}?add=`, 'Copied. Put a web address or some text after add=');
}

/** Opened with ?add=… (a link or text), or from Android's share menu (?url=, ?text=, ?title=). */
async function addFromLaunch() {
  const q = new URLSearchParams(location.search);
  if (q.get('handoff')) {
    const d = await readHandoff(location.search);
    history.replaceState(null, '', location.pathname);
    if (d) { await receiveHandoff(d); return true; }
  }
  const add = q.get('add') || q.get('url') || q.get('text');
  if (!add) return false;
  history.replaceState(null, '', location.pathname);
  const shared = q.get('text') || '';
  const link = q.get('add') || q.get('url') || (shared.length < 300 && shared.match(/https?:\/\/\S+/i)?.[0]) || shared;
  await addLinkOrText(link, q.get('title') || undefined);
  return true;
}

async function addArticle(url) {
  busy('Getting the article…', null, 6);
  let html = null;
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (res.ok) html = await res.text();
  } catch {}
  busy(null);
  const parsed = html && readArticle(html, url);
  if (!parsed || parsed.sections[0].paragraphs.join(' ').length < 200) {
    // Most websites don't let other apps read their pages.
    const v = await sheet({
      title: html ? 'Couldn’t find the article on that page' : 'That website won’t share its page',
      text: (html ? '' : 'Most news sites only let their own pages read their articles. ') +
        'Open the article in Safari, select the text (or use Reader view and Select All), copy it, then paste it here.',
      items: [{ label: 'Paste the text instead', value: 'paste' }],
    });
    if (v === 'paste') $('#article-btn').click();
    return;
  }
  const b = await books.addTextBook(parsed, { from: 'article', url });
  await openBook(b.id);
}

$('#lib-menu-btn').addEventListener('click', async () => {
  let used = '';
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.usage) used = `Using ${(est.usage / 1e6).toFixed(0)} MB on this phone.`;
  } catch {}
  const voices = await downloadedVoiceIds();
  const choice = await sheet({
    title: 'Pocket Reader',
    text: used,
    items: [
      ...voices.map((id) => ({ label: `Remove voice: ${voiceById(id).label}`, value: 'rm:' + id, danger: true })),
      { label: 'Check for updates', sub: `You have version ${APP_VERSION}`, value: 'update' },
      { label: 'Listening stats', value: 'stats' },
      { label: 'Word list…', sub: 'Words you looked up, and a quiz', value: 'words' },
      { label: 'Review highlights…', sub: `Up to ${PER_DAY} a day, spaced out so they stick`, value: 'review' },
      { label: 'Feeds…', sub: 'New posts from blogs and news sites, ready to listen to', value: 'feeds' },
      { label: 'Scan a hand-off code…', sub: 'Carry on a book from another device', value: 'scanqr' },
      { label: 'Listening options…', sub: 'Voice boost, shorter pauses, chapter titles, bedtime', value: 'listen' },
      { label: 'Claude…', sub: claude.hasKey() ? `Recaps and chapter summaries · spent ${claude.money(claude.spent().dollars)}` : 'Set up written recaps and chapter summaries', value: 'claude' },
      { label: 'Share all highlights and notes…', sub: 'One Markdown file for every book', value: 'marks' },
      { label: 'Back up my library', sub: 'Books, places, notes and settings in one file', value: 'backup' },
      { label: 'Restore from a backup…', value: 'restore', onTap: () => $('#pick-backup').click() },
      { label: 'Pronunciation fixes…', sub: 'Words the voice says wrong', value: 'pron' },
      { label: 'Lock-screen buttons…', sub: SKIP_MODES[reader.skipMode()].label, value: 'skip' },
      { label: 'Delete all saved audio', sub: 'Audio and music are made again when you listen.', value: 'audio' },
      { label: 'Show the welcome guide', value: 'welcome' },
    ],
  });
  if (!choice) return;
  if (choice === 'update') updateMenu();
  else if (choice === 'review') reviewHighlights();
  else if (choice === 'feeds') feedsMenu();
  else if (choice === 'scanqr') scanHandoff();
  else if (choice === 'stats') openStats();
  else if (choice === 'words') wordsMenu();
  else if (choice === 'listen') listeningMenu();
  else if (choice === 'claude') claudeSettings();
  else if (choice === 'backup') backupLibrary();
  else if (choice === 'marks') shareMarks(null);
  else if (choice === 'pron') pronunciationMenu();
  else if (choice === 'skip') skipMenu();
  else if (choice.startsWith('rm:')) { await removeVoice(choice.slice(3)); toast('Voice removed.'); }
  else if (choice === 'audio') { await reader.clearAudio(); await clearMusic().catch(() => {}); toast('Saved audio deleted.'); }
  else if (choice === 'welcome') {
    await books.addWelcome();
    renderLibrary();
  }
});

// ---------------- Updates ----------------

let latestUpdate = null; // what the last check found
let lastUpdateCheck = 0;

function showUpdate(info) {
  latestUpdate = info;
  $('#update-banner').hidden = !info?.newer;
  if (info?.newer) $('#update-text').textContent = `Version ${info.latest} is ready (you have ${info.current}). Tap to update.`;
}
$('#update-banner').addEventListener('click', () => updateMenu(latestUpdate));

/** Checks the website for a newer version (unless `info` is already known) and offers to update. */
async function updateMenu(info) {
  if (!info?.newer) {
    busy('Checking for updates…', null, 3);
    try {
      info = await checkForUpdate();
      lastUpdateCheck = Date.now();
    } catch (e) {
      busy(null);
      return toast(navigator.onLine === false ? 'You’re offline. Connect to the internet to check for updates.' : `Couldn’t check for updates. ${e.message}`);
    }
    busy(null);
    showUpdate(info);
  }
  if (!info.newer) return toast(`You have the latest version (${info.current}).`);
  const v = await sheet({
    title: `Update to version ${info.latest}?`,
    text: `You have version ${info.current}.${info.notes ? ` What’s new: ${info.notes}` : ''} Your books, audio and reading places are kept.`,
    items: [{ label: 'Update now', sub: 'Takes a few seconds, then the app restarts', value: 'go' }],
    closeLabel: 'Later',
  });
  if (v === 'go') installUpdate();
}

async function installUpdate() {
  if (reader.playing) reader.pause();
  music.pause();
  ambient.pause();
  reader.savePosition();
  busy('Downloading the update…', 0);
  try {
    await downloadUpdate((f) => busy('Downloading the update…', f));
  } catch (e) {
    busy(null);
    return toast(`The update didn’t finish downloading, so nothing changed. ${e.message} Try again later.`);
  }
  busy('Restarting…', null, 2);
  location.reload();
}

/** A quiet check now and then; if there's an update, the library shows a banner. */
async function autoCheckUpdate() {
  if (Date.now() - lastUpdateCheck < 60 * 60 * 1000 || navigator.onLine === false) return;
  lastUpdateCheck = Date.now();
  try { showUpdate(await checkForUpdate()); } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) autoCheckUpdate(); });

// ---------------- Reader ----------------

let shownPage = -1;
let showingImage = false;
let lastUserScroll = 0;
$('#page-scroll').addEventListener('touchmove', () => { lastUserScroll = Date.now(); }, { passive: true });
$('#page-scroll').addEventListener('wheel', () => { lastUserScroll = Date.now(); }, { passive: true });

// The book that was open, so the app can go straight back to it after the phone closes it.
const LAST_BOOK = 'pr-last-book';
const lastBook = {
  get() { try { return localStorage.getItem(LAST_BOOK); } catch { return null; } },
  set(id) { try { if (id) localStorage.setItem(LAST_BOOK, id); else localStorage.removeItem(LAST_BOOK); } catch {} },
};

async function openBook(id, { recap = true } = {}) {
  const b = await books.getBook(id);
  if (!b) { if (lastBook.get() === id) lastBook.set(null); return; }
  const away = b.opened ? Date.now() - b.opened : 0;
  if (!b.opened && settingsNow().pendingHandoffs?.length && (await pendingHandoffFor(b))) return;
  lastBook.set(id);
  show('reader');
  $('#book-title').textContent = b.title;
  showingImage = false;
  shownPage = -1;
  $('#page-text').replaceChildren(el('div', { class: 'empty' }, 'Loading…'));
  $('#undo-jump').hidden = true;
  await reader.open(b);
  applyKids();
  renderReader(true);
  checkReadySoon();
  checkLanguage(b);
  // Back after a few days: a reminder of where the story got to.
  if (recap && away > RECAP_AFTER && !b.finished && !b.snap && (b.page > 0 || b.sentence > 5) && settingsNow().recap !== false) storySoFar(true);
}

// ---------------- Read-along for kids ----------------
// Big, calm text; each word lights up as it's read; tapping a word says just that word. Only play,
// the pages and the sleep timer are shown, and the sleep timer starts by itself.

function applyKids() {
  const on = !!reader.book?.kids;
  $('#reader').classList.toggle('kids', on);
  $('#reader').dataset.kidsSize = reader.book?.kidsSize || 'big';
}

/** Says one word, slowly, with the iPhone voice (it starts at once), or the natural voice. */
function kidsSay(word, target) {
  target?.classList.add('said');
  setTimeout(() => target?.classList.remove('said'), 700);
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  if (window.speechSynthesis && reader.systemVoice()) {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    const v = reader.systemVoice();
    u.voice = v; u.lang = v.lang; u.rate = 0.75;
    speechSynthesis.speak(u);
  } else hearWord(word);
}

async function kidsMenu() {
  const b = reader.book;
  if (!b) return;
  if (b.kids) {
    const body = el('div', { class: 'look' });
    segRow(body, 'Word size', [['big', 'Big'], ['bigger', 'Bigger'], ['huge', 'Huge']], () => b.kidsSize || 'big', (v) => { b.kidsSize = v; applyKids(); reader.savePosition(); });
    segRow(body, 'Sleep timer when play is pressed', [[0, 'Off'], [10, '10 min'], [20, '20 min'], [30, '30 min']], () => b.kidsSleep ?? 20, (v) => { b.kidsSleep = v; reader.savePosition(); });
    const v = await sheet({ title: 'Read-along for kids', text: 'Tap any word to hear it. Press and hold a sentence for the usual options.', body,
      items: [{ label: 'Turn off read-along', danger: true, value: 'off' }], closeLabel: 'Done' });
    if (v === 'off') { b.kids = false; reader.savePosition(); applyKids(); renderReader(true); }
    return;
  }
  b.kids = true;
  b.kidsSize ||= 'big';
  reader.savePosition();
  applyKids();
  renderReader(true);
  notice('Read-along is on. Tap any word to hear it.', 3500);
}
reader.addEventListener('change', () => {
  // The sleep timer starts by itself in read-along.
  const b = reader.book;
  if (b?.kids && reader.playing && !reader.sleepEnd && !reader.sleepAtPageEnd && !reader.sleepAtChapterEnd && (b.kidsSleep ?? 20) > 0 && !reader.kidsTimerSet) {
    reader.kidsTimerSet = true;
    reader.setSleep(b.kidsSleep ?? 20);
  }
  if (!reader.playing) reader.kidsTimerSet = false;
});

// ---------------- Story so far ----------------
// Coming back to a book after a few days: the chapter, your own highlights and notes from before
// here, and the last few sentences you heard. Made from your own marks; nothing is sent anywhere.

const RECAP_AFTER = 3 * 864e5;

async function recapParts(b) {
  const parts = [];
  const ci = chapterAt(b, reader.page);
  if (ci >= 0) parts.push({ kind: 'chapter', text: b.chapters[ci].title });
  const marks = marksOf(b).filter((m) => (m.highlight || m.note) && (m.page < reader.page || (m.page === reader.page && m.sentence <= reader.sentence)));
  for (const m of marks.slice(-3)) parts.push({ kind: 'mark', page: m.page, text: m.text, note: m.note });
  // The last few sentences before here.
  const back = await reader.positionBack(4);
  const lines = [];
  for (let p = back.page; p <= reader.page; p++) {
    const c = await reader.content(p);
    const from = p === back.page ? back.sentence : 0;
    const to = p === reader.page ? reader.sentence : c.sentences.length;
    for (let i = from; i < to; i++) lines.push(sentenceText(c, i).replace(/\s+/g, ' ').trim());
  }
  if (lines.length) parts.push({ kind: 'last', text: lines.join(' '), page: back.page, sentence: back.sentence });
  return parts;
}

async function storySoFar(auto = false) {
  const b = reader.book;
  if (!b) return;
  const parts = await recapParts(b);
  if (reader.book !== b || (auto && reader.playing)) return;
  const body = el('div', { class: 'recap' });
  const pct = Math.round(((reader.page + 1) / b.pageCount) * 100);
  body.append(el('p', { class: 'muted small' }, `Page ${reader.page + 1} of ${b.pageCount} · ${pct}% through${b.opened ? '' : ''}`));
  const ch = parts.find((x) => x.kind === 'chapter');
  if (ch) body.append(el('p', {}, el('b', {}, 'Chapter: '), ch.text));
  const marks = parts.filter((x) => x.kind === 'mark');
  if (marks.length) {
    body.append(el('p', { class: 'recap-h' }, 'What you marked'));
    for (const m of marks) body.append(el('blockquote', {}, `“${m.text.length > 220 ? m.text.slice(0, 218) + '…' : m.text}”`, m.note ? el('span', { class: 'sub' }, `Your note: ${m.note}`) : null));
  }
  const last = parts.find((x) => x.kind === 'last');
  if (last) {
    body.append(el('p', { class: 'recap-h' }, 'Where you left off'));
    body.append(el('blockquote', {}, `…${last.text.length > 420 ? last.text.slice(-418) : last.text}`));
  }
  const v = await sheet({
    title: auto ? `Welcome back to “${b.title}”` : 'Story so far',
    body,
    items: [
      last ? { label: 'Hear the last part again', sub: 'Starts a few sentences back', value: 'again' } : null,
      { label: 'Read this recap to me', sub: 'With the iPhone voice', value: 'speak' },
      { label: 'Ask Claude for a recap', sub: claude.hasKey() ? 'A written recap of the story up to here' : 'Set up Claude to get a written recap of the story', value: 'claude' },
      { label: 'Carry on listening', value: 'play' },
      auto ? { label: 'Don’t show this again', sub: 'You can still find it in the book’s menu', value: 'never' } : null,
    ],
    closeLabel: auto ? 'Not now' : 'Close',
  });
  if (reader.book !== b) return;
  if (v === 'again') { reader.goTo(last.page, last.sentence); reader.play(); }
  else if (v === 'play') onPlayTap();
  else if (v === 'never') saveSettings({ recap: false });
  else if (v === 'claude') claudeSummary('recap');
  else if (v === 'speak') {
    speakAloud([ch ? `You're in the chapter: ${ch.text}.` : '', ...marks.map((m) => `You marked: ${m.text.replace(/[.!?…]+$/, '')}.${m.note ? ` Your note: ${m.note.replace(/[.!?…]+$/, '')}.` : ''}`),
      last ? `You left off at: ${last.text}` : ''].filter(Boolean).join(' '), 'Reading the recap. Tap play to carry on with the book.');
  }
}

/** Reads `say` with the iPhone voice, over whatever is paused. */
function speakAloud(say, msg) {
  if (!window.speechSynthesis) return toast('This phone can’t read it aloud.');
  if (reader.playing) reader.pause();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(say);
  const sv = reader.systemVoice();
  if (sv) { u.voice = sv; u.lang = sv.lang; }
  speechSynthesis.speak(u);
  notice(msg, 4000);
}

// ---------------- Claude: recaps and chapter summaries ----------------

const CLAUDE_KEYS_URL = 'https://platform.claude.com/keys/api-keys';
const CLAUDE_CONSOLE_URL = 'https://platform.claude.com/';

/** Asks for a key the first time. Resolves true once Claude is ready to use. */
async function claudeReady() {
  if (claude.hasKey()) return true;
  const v = await sheet({
    title: 'Recaps and summaries from Claude',
    text: 'Claude can write a recap of the story so far, or a summary of any chapter, and read it to you. It needs your own Claude API key. '
      + 'Claude.ai subscriptions (Pro and Max) can’t be used by other apps, so the key comes from the Claude Console and is paid as you go: '
      + 'a chapter summary usually costs well under 1¢. The key is kept only on this phone and is only ever sent to Claude.',
    items: [
      { label: 'Get a key', sub: 'Opens the Claude Console: sign in, add a little credit under Billing, then tap Create key', value: 'get', onTap: () => window.open(CLAUDE_KEYS_URL, '_blank', 'noopener') },
      { label: 'I have a key', sub: 'Paste it in', value: 'paste' },
    ],
    closeLabel: 'Not now',
  });
  return v ? claudePasteKey() : false;
}

async function claudePasteKey() {
  const k = (await sheet({
    title: 'Paste your Claude API key',
    text: 'It starts with sk-ant-. When you create it, choose a workspace (not Organization) as its scope.',
    input: 'sk-ant-…', inputType: 'password', okLabel: 'Save',
  }))?.trim();
  if (!k) return false;
  busy('Checking the key with Claude…', null, 3);
  try { await claude.checkKey(k); } catch (e) { busy(null); toast(e.message); return false; }
  busy(null);
  claude.setKey(k);
  notice('Claude is ready. Ask for a recap or a chapter summary from a book’s menu.', 4000);
  return true;
}

/** Claude's settings: the key, and what it has cost so far. */
async function claudeSettings() {
  if (!claude.hasKey()) return claudeReady();
  const s = claude.spent();
  const v = await sheet({
    title: 'Claude',
    text: `Recaps and chapter summaries are written by ${claude.MODEL_NAME} with your own key, kept only on this phone. `
      + (s.count ? `Spent on this phone so far: ${claude.money(s.dollars)} for ${s.count} ${s.count === 1 ? 'summary' : 'summaries'}.` : 'Nothing spent yet.'),
    items: [
      { label: 'Change the key', value: 'change' },
      { label: 'Open the Claude Console', sub: 'Your usage, credit and keys', value: 'console', onTap: () => window.open(CLAUDE_CONSOLE_URL, '_blank', 'noopener') },
      { label: 'Remove the key', sub: 'Saved summaries stay with their books', value: 'remove', danger: true },
    ],
  });
  if (v === 'change') claudePasteKey();
  else if (v === 'remove') { claude.clearKey(); toast('Claude key removed from this phone.'); }
}

/** The book's text from page `from` to `to`: up to and including sentence `upto` on the last page, or all of it. */
async function bookText(b, from, to, upto, onStep, backward = false) {
  from = b.matter?.on ? Math.max(from, b.matter.start) : from;
  const pages = [];
  let chars = 0;
  const n = to - from + 1;
  for (let k = 0; k < n; k++) {
    const p = backward ? to - k : from + k;
    onStep?.(k / n);
    let t;
    if (p === to && upto != null) {
      const c = await reader.content(p);
      const lines = [];
      for (let i = 0; i <= Math.min(upto, c.sentences.length - 1); i++) lines.push(sentenceText(c, i));
      t = lines.join(' ');
    } else t = await books.pageText(b, p);
    t = (t || '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*\n\s*/g, '\u2029').replace(/\s*\n\s*/g, ' ').replace(/\u2029/g, '\n\n').trim();
    if (!t) continue;
    if (backward) pages.unshift(t); else pages.push(t);
    chars += t.length + 2;
    if (backward && chars > claude.MAX_CHARS) break; // the start is cut off anyway
  }
  return pages.join('\n\n');
}

const claudeKey = (kind, r) => (kind === 'recap' ? 'recap' : `ch:${r.page}:${r.title}`);

/**
 * One summary: a saved one if it still fits where you are, otherwise a new one from Claude.
 * kind 'recap' (the story so far) or 'chapter' (chapter range `r`; the part heard so far if you're in it).
 * onStep({phase: 'gather'|'read'|'write', f, chars, expect}). Resolves {text, cost, at, saved, cut, partial}.
 */
async function getSummary(kind, r, { fresh = false, onStep } = {}) {
  const b = reader.book;
  const partial = kind === 'recap' || chapterAt(b, reader.page) === r.index;
  const upto = `${reader.page}:${reader.sentence}`;
  const key = claudeKey(kind, r);
  const old = b.claude?.[key];
  if (!fresh && old && (partial ? old.upto === upto : !old.upto)) return { ...old, saved: true, partial };
  const raw = kind === 'recap'
    ? await bookText(b, 0, reader.page, reader.sentence, (f) => onStep?.({ phase: 'gather', f }), true)
    : await bookText(b, r.page, partial ? reader.page : r.end, partial ? reader.sentence : null, (f) => onStep?.({ phase: 'gather', f }));
  if (!raw.trim()) throw new Error('There’s no text here for Claude to read yet.');
  const { text, trimmed } = claude.fitText(raw);
  // A long book's start doesn't fit: summaries already made of its first chapters stand in for it.
  const earlier = !trimmed ? [] : ranges(b).filter((c) => c.index < chapterAt(b, reader.page))
    .map((c) => ({ title: c.title, s: b.claude?.[claudeKey('chapter', c)] })).filter((c) => c.s && !c.s.upto).map((c) => ({ title: c.title, text: c.s.text }));
  const expect = kind === 'recap' ? 1700 : 1100; // characters a summary usually runs to
  onStep?.({ phase: 'read', expect: claude.expectSeconds(text.length) });
  const res = await claude.summarize({ kind, title: b.title, author: b.author, chapter: r?.title, partial: kind === 'chapter' && partial, text, earlier },
    ({ chars }) => onStep?.({ phase: 'write', f: Math.min(0.97, chars / expect), chars }));
  const out = { text: res.text, cost: res.cost, at: Date.now(), upto: partial ? upto : null };
  b.claude = { ...(b.claude || {}), [key]: out };
  if (reader.book === b) reader.savePosition();
  return { ...out, saved: false, cut: res.cut, partial };
}

/** A recap (kind 'recap') or one chapter's summary (kind 'chapter', range `r`), shown in a sheet. */
async function claudeSummary(kind, r = null, fresh = false) {
  const b = reader.book;
  if (!b || !(await claudeReady())) return;
  let res;
  try {
    res = await getSummary(kind, r, {
      fresh,
      onStep: ({ phase, f, expect }) => {
        if (phase === 'gather') busy('Gathering the text for Claude…', f, 3);
        else if (phase === 'read') busy('Claude is reading…', null, expect);
        else busy('Claude is writing…', f);
      },
    });
  } catch (e) { busy(null); return toast(e.message); }
  busy(null);
  if (reader.book !== b) return;
  const title = kind === 'recap' ? 'The story so far' : r.title;
  const v = await sheet({
    title,
    body: summaryBody([{ text: res.text }], res),
    items: [
      { label: 'Read it to me', sub: 'With the iPhone voice', value: 'speak' },
      { label: 'Share or copy', value: 'share' },
      res.saved ? { label: 'Write a new one', sub: 'Asks Claude again (costs about the same as the first)', value: 'fresh' } : null,
      { label: 'Carry on listening', value: 'play' },
    ],
    closeLabel: 'Close',
  });
  if (v === 'speak') speakAloud(res.text, 'Reading Claude’s summary. Tap play to carry on with the book.');
  else if (v === 'share') shareText(title, res.text);
  else if (v === 'fresh') claudeSummary(kind, r, true);
  else if (v === 'play') onPlayTap();
}

/** Summaries of every chapter up to here (the one you're in, as far as you've got), one after another. */
async function claudeAllChapters() {
  const b = reader.book;
  if (!b || !(await claudeReady())) return;
  const ci = chapterAt(b, reader.page);
  const list = ranges(b).filter((r) => r.index <= ci);
  const done = [];
  let error = null;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const at = (f) => busy(`Summarising chapter ${i + 1} of ${list.length}…`, (i + f) / list.length);
    try {
      const res = await getSummary('chapter', r, { onStep: ({ phase, f }) => at(phase === 'gather' ? 0.1 * f : phase === 'read' ? 0.15 : 0.15 + 0.85 * f) });
      done.push({ title: r.title, ...res });
    } catch (e) { error = e; break; }
    if (reader.book !== b) { busy(null); return; }
  }
  busy(null);
  if (error && !done.length) return toast(error.message);
  if (error) toast(`Stopped after ${done.length} ${done.length === 1 ? 'chapter' : 'chapters'}. ${error.message}`);
  const cost = done.filter((d) => !d.saved).reduce((sum, d) => sum + d.cost, 0);
  const all = done.map((d) => `${d.title}. ${d.text}`).join('\n\n');
  const v = await sheet({
    title: 'Chapter by chapter',
    body: summaryBody(done, { cost, saved: done.every((d) => d.saved), cut: done.some((d) => d.cut) }),
    items: [
      { label: 'Read them to me', sub: 'With the iPhone voice', value: 'speak' },
      { label: 'Share or copy', value: 'share' },
      { label: 'Carry on listening', value: 'play' },
    ],
    closeLabel: 'Close',
  });
  if (v === 'speak') speakAloud(all, 'Reading the summaries. Tap play to carry on with the book.');
  else if (v === 'share') shareText(`${b.title}: chapter summaries`, all);
  else if (v === 'play') onPlayTap();
}

/** Summaries (each {title?, text}) with a line on who wrote them and what they cost. */
function summaryBody(parts, { cost, saved, at, cut, partial }) {
  const body = el('div', { class: 'recap claude-summary' });
  for (const p of parts) {
    if (p.title) body.append(el('p', { class: 'recap-h' }, p.title, p.upto ? el('span', { class: 'sub' }, 'So far') : null));
    for (const para of p.text.split(/\n\s*\n/)) body.append(el('p', {}, para.trim()));
  }
  const when = at ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  body.append(el('p', { class: 'muted small' },
    saved ? `Written by Claude${when ? ` on ${when}` : ''} and saved, so reading it again is free.`
      : `Written by ${claude.MODEL_NAME} · cost ${claude.money(cost || 0)}.`,
    partial && parts.length === 1 ? ' Only what you’ve heard so far.' : '',
    cut ? ' It ran long and was cut short.' : ''));
  return body;
}

async function shareText(title, text) {
  if (navigator.share) return navigator.share({ title, text }).catch(() => {});
  try { await navigator.clipboard.writeText(`${title}\n\n${text}`); notice('Copied'); } catch { toast('Couldn’t copy on this phone.'); }
}

/** The book's Claude menu: a recap, this chapter, the one before, or every chapter so far. */
async function claudeMenu() {
  const b = reader.book;
  if (!(await claudeReady())) return;
  const rs = ranges(b);
  const ci = chapterAt(b, reader.page);
  const cur = rs.find((r) => r.index === ci);
  const prev = rs.find((r) => r.index === ci - 1);
  const perPage = Math.max(800, (await reader.content(reader.page)).text.length);
  const cost = (pages) => claude.money(claude.estimateCost(Math.min(claude.MAX_CHARS, pages * perPage)));
  const v = await sheet({
    title: 'Summaries from Claude',
    text: 'Claude only reads up to where you are, so nothing is given away.',
    items: [
      { label: 'Recap: the story so far', sub: `Everything up to here · ${cost(reader.page + 1)}`, value: 'recap' },
      cur ? { label: 'This chapter so far', sub: `${cur.title} · ${cost(reader.page - cur.page + 1)}`, value: 'cur' } : null,
      prev ? { label: 'The chapter before', sub: `${prev.title} · ${cost(prev.end - prev.page + 1)}`, value: 'prev' } : null,
      ci > 0 ? { label: 'Every chapter up to here', sub: `${ci + 1} summaries, one after another · ${claude.money(claude.estimateCost(Math.min(claude.MAX_CHARS, (reader.page + 1) * perPage), 1500 * (ci + 1)))} at most`, value: 'all' } : null,
      { label: 'Claude settings…', sub: `Spent so far: ${claude.money(claude.spent().dollars)}`, value: 'settings' },
    ],
  });
  if (v === 'recap') claudeSummary('recap');
  else if (v === 'cur') claudeSummary('chapter', cur);
  else if (v === 'prev') claudeSummary('chapter', prev);
  else if (v === 'all') claudeAllChapters();
  else if (v === 'settings') claudeSettings();
}

/** The end of a book: on to the next book in Up next, or a moment to mark it. */
async function onBookFinished() {
  const b = reader.book;
  if (!b) return;
  if (b.snap) return setStatusFlash('End of the page. Tap “Snap the next page” to carry on.');
  upNext.remove(b.id);
  const all = await books.listBooks();
  let nextId = upNext.get().find((id) => all.some((x) => x.id === id));
  // Nothing queued, but the screen is locked and the book is part of a series: go on to the next.
  const series = await nextInCollection(b);
  if (!nextId && series && document.hidden) { upNext.add(series.id); nextId = series.id; }
  if (nextId) {
    const next = all.find((x) => x.id === nextId);
    setStatusFlash(`Finished. Up next: ${next.title}`);
    // A moment to see it, unless the screen is locked (the phone may stop the page while it waits).
    if (!document.hidden) await new Promise((r) => setTimeout(r, 3000));
    if (reader.book !== b || reader.playing) return;
    upNext.remove(nextId);
    await openBook(nextId);
    if (reader.book?.id === nextId) reader.play();
    return;
  }
  const count = all.filter((x) => x.finished).length;
  const v = await sheet({
    title: `You finished “${b.title}”`,
    text: `That’s ${count === 1 ? 'your first book' : `${count} books`} finished with Pocket Reader.${stats.load().books[b.id] >= 60 ? ` You listened for ${fmtMins(stats.load().books[b.id])}.` : ''}`,
    items: [
      series ? { label: `Next in ${b.collection}: ${series.title}`, sub: 'Start it now', value: 'series' } : null,
      { label: 'Find another free book', value: 'free' },
      { label: 'Back to the library', value: 'lib' },
      b.marks?.length ? { label: 'Share your highlights and notes…', value: 'export' } : null,
    ],
    closeLabel: 'Stay here',
  });
  if (v === 'export') shareMarks([b]);
  else if (v === 'series') { await openBook(series.id); reader.play(); }
  else if (v === 'free' || v === 'lib') {
    $('#back-btn').click();
    if (v === 'free') $('#free-btn').click();
  }
}

/** Works out a book's language once, and offers a voice in it when it isn't English. */
async function checkLanguage(b) {
  if (b.langAsked) return;
  let text = '';
  for (let i = b.page; i < Math.min(b.pageCount, b.page + 6) && text.length < 6000; i++) {
    text += ' ' + (await books.pageText(b, i, false).catch(() => ''));
  }
  if (text.length < 6000 && b.page > 0) text += ' ' + (await books.pageText(b, 0, false).catch(() => ''));
  const lang = detectLanguage(text);
  if (!lang || reader.book !== b) return;
  b.lang = lang;
  b.langAsked = true;
  await books.saveBook(b);
  if (!LANGUAGES[lang] || reader.mode() !== 'neural' || voiceById(reader.voiceId)?.lang === lang) return;
  if (!b.voiceId) {
    // The voice came from another book. Use the last one used in this language, if there is one.
    const known = settingsNow().voices?.[lang] || (lang === 'en' ? 'en_US-lessac-medium' : null);
    if (known && voiceById(known)) return reader.setVoice(known);
  }
  if (lang === 'en') return;
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  const have = await downloadedVoiceIds();
  const v = await sheet({
    title: `This book looks like ${LANGUAGES[lang]}`,
    text: `An English voice would read it with the wrong accent. Choose a ${LANGUAGES[lang]} voice (it downloads once).`,
    items: [
      ...voicesIn(lang).map((x) => ({ label: x.label, sub: have.includes(x.id) ? 'On this phone' : `Download about ${x.size} MB`, value: x.id })),
      { label: 'Keep the current voice', value: 'keep' },
    ],
  });
  if (reader.book !== b) return;
  if (v && v !== 'keep') await reader.setVoice(v);
  renderReader(true);
  if (wasPlaying && !reader.playing) reader.play();
}

$('#back-btn').addEventListener('click', () => {
  lastBook.set(null); // went back on purpose: start in the library next time
  reader.close();
  show('library');
  renderLibrary();
});

async function renderPageText() {
  const page = reader.page;
  shownPage = page;
  const c = await reader.content(page);
  if (page !== reader.page) return;
  const box = $('#page-text');
  box.replaceChildren();
  if (!c.sentences.length) {
    box.append(el('div', { class: 'empty' }, 'No words found on this page.'));
  } else {
    // Paragraphs come from blank lines in the text; sentences become tappable spans.
    let p = el('p');
    let cursor = 0;
    c.sentences.forEach((s, i) => {
      const between = c.text.slice(cursor, s.start);
      if (/\n\s*\n/.test(between) && p.childNodes.length) { box.append(p); p = el('p'); }
      else if (between && p.childNodes.length) p.append(' ');
      const span = el('span', { class: 's', 'data-i': i }, c.text.slice(s.start, s.end));
      span.addEventListener('click', (e) => {
        if (Date.now() - lastLongPress <= 700) return;
        // Read-along: a tapped word is said on its own.
        if (reader.book?.kids) { const w = wordAt(span, e.clientX, e.clientY); if (w) return kidsSay(w, e.target.closest('.w') || span); }
        reader.tapSentence(i);
      });
      p.append(span);
      cursor = s.end;
    });
    box.append(p);
    showMarks();
    if (reader.book?.bilingual?.on) showTranslations(page);
  }
  $('#page-scroll').scrollTop = 0;
  highlight(true);
}

/** Learning a language: each sentence's translation under it, once it's made. */
async function showTranslations(page) {
  const trs = await reader.translationsFor(page).catch(() => null);
  if (!trs || reader.page !== page || shownPage !== page) return;
  const box = $('#page-text');
  box.classList.add('bilingual');
  for (const span of box.querySelectorAll('.s')) {
    const tr = trs[+span.dataset.i];
    if (tr && !(span.nextSibling?.classList?.contains('tr'))) span.after(el('span', { class: 'tr', lang: reader.book.bilingual.to }, tr));
  }
}

// ---------------- Bookmarks, highlights and notes ----------------
// Press and hold a sentence: look up a word, bookmark the spot, highlight it or add a note.
// A book keeps them as marks: [{id, page, sentence, text, bookmark, highlight, note, created}].

let lastLongPress = 0;
const marksOf = (b) => (b.marks ||= []);
const markAt = (page, i) => reader.book && marksOf(reader.book).find((m) => m.page === page && m.sentence === i);

function showMarks() {
  const box = $('#page-text');
  for (const span of box.querySelectorAll('.s')) {
    const m = markAt(reader.page, Number(span.dataset.i));
    span.classList.toggle('hl', !!m?.highlight);
    span.classList.toggle('bm', !!m?.bookmark);
    span.classList.toggle('noted', !!m?.note);
  }
}

(() => {
  const box = $('#page-text');
  let timer = null, start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  box.addEventListener('touchstart', (e) => {
    const span = e.target.closest('.s');
    if (!span || e.touches.length > 1) return;
    const t = e.touches[0];
    start = { x: t.clientX, y: t.clientY };
    cancel();
    timer = setTimeout(() => { timer = null; lastLongPress = Date.now(); navigator.vibrate?.(10); sentenceMenu(span, start.x, start.y); }, 480);
  }, { passive: true });
  box.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
  }, { passive: true });
  box.addEventListener('touchend', (e) => { cancel(); if (Date.now() - lastLongPress < 700) e.preventDefault(); });
  box.addEventListener('touchcancel', cancel);
  // A right click (computer), or a long press where the phone reports it this way.
  box.addEventListener('contextmenu', (e) => {
    const span = e.target.closest('.s');
    if (!span) return;
    e.preventDefault();
    if (sheetResolve && Date.now() - lastLongPress < 700) return; // the long press already opened it
    lastLongPress = Date.now();
    sentenceMenu(span, e.clientX, e.clientY);
  });
})();

/** The word at a point on the screen, inside a sentence's span. */
function wordAt(span, x, y) {
  const range = document.createRange();
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const m of node.textContent.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}]+)*/gu)) {
    range.setStart(node, m.index);
    range.setEnd(node, m.index + m[0].length);
    for (const r of range.getClientRects()) {
      if (x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 3 && y <= r.bottom + 3) return /\p{L}/u.test(m[0]) ? m[0] : null;
    }
  }
  return null;
}

async function sentenceMenu(span, x, y) {
  const b = reader.book;
  if (!b) return;
  const page = reader.page, i = Number(span.dataset.i);
  const text = span.textContent.trim();
  const word = wordAt(span, x, y);
  span.classList.add('pressed');
  const m = markAt(page, i);
  const v = await sheet({
    title: text.length > 90 ? text.slice(0, 88) + '…' : text,
    items: [
      word ? { label: `Look up “${word}”`, sub: 'Its meaning, from a dictionary', value: 'lookup' } : null,
      { label: m?.bookmark ? 'Remove bookmark' : 'Bookmark this spot', value: 'bookmark' },
      { label: m?.highlight ? 'Remove highlight' : 'Highlight', value: 'highlight' },
      { label: m?.note ? 'Edit note…' : 'Add a note…', sub: m?.note || null, value: 'note' },
      { label: 'Voice note…', sub: 'Say your note instead of typing it', value: 'voicenote' },
      { label: 'Read from here', value: 'here' },
      { label: 'Repeat…', sub: 'This sentence or paragraph, a few times', value: 'repeat' },
      { label: 'Translate', sub: `Into ${langName(translateTo(b))} · needs internet`, value: 'translate' },
      { label: 'Fix this sentence…', sub: 'Change the words the voice reads', value: 'fix' },
      { label: 'Share as a picture…', sub: 'A quote card for Messages, Photos or social media', value: 'card' },
      { label: 'Copy', value: 'copy' },
    ],
  });
  span.classList.remove('pressed');
  if (!v || reader.book !== b) return;
  if (v === 'lookup') return lookUp(word, { text, page, i });
  if (v === 'card') return shareQuote(b, text);
  if (v === 'repeat') return repeatMenu(page, i);
  if (v === 'translate') return translateMenu(b, text);
  if (v === 'fix') return fixSentence(b, page, i);
  if (v === 'here') { reader.tapSentence(i); if (!reader.playing) onPlayTap(); return; }
  if (v === 'copy') {
    try { await navigator.clipboard.writeText(text); } catch { toast('Couldn’t copy on this phone.'); }
    return;
  }
  let mark = m;
  if (!mark) {
    mark = { id: db.newId(), page, sentence: i, text: text.slice(0, 400), bookmark: false, highlight: false, note: '', created: Date.now() };
  }
  if (v === 'bookmark') mark.bookmark = !mark.bookmark;
  else if (v === 'highlight') mark.highlight = !mark.highlight;
  else if (v === 'note' || v === 'voicenote') {
    const n = await sheet({ title: 'Note', text: `Page ${page + 1}: “${text.slice(0, 120)}${text.length > 120 ? '…' : ''}”`, input: 'Your note', inputValue: mark.note, multiline: true, okLabel: 'Save', dictate: v === 'voicenote' ? 'now' : true });
    if (n == null) return;
    mark.note = n.trim();
  }
  saveMark(b, mark);
}

function saveMark(b, mark) {
  const list = marksOf(b).filter((x) => x.id !== mark.id);
  if (mark.bookmark || mark.highlight || mark.note) list.push(mark);
  list.sort((a, c) => a.page - c.page || a.sentence - c.sentence);
  b.marks = list;
  reader.savePosition();
  if (reader.book === b) showMarks();
}

async function marksMenu() {
  const b = reader.book;
  const list = marksOf(b);
  if (!list.length) {
    return toast('No bookmarks or notes yet. Press and hold a sentence to bookmark it, highlight it or add a note.');
  }
  const kinds = (m) => [m.bookmark && 'Bookmark', m.highlight && 'Highlight', m.note && 'Note'].filter(Boolean).join(' · ');
  const v = await sheet({
    title: 'Bookmarks and notes',
    items: [
      ...list.map((m) => {
        const ci = chapterAt(b, m.page);
        return {
          label: m.note || (m.text.length > 70 ? m.text.slice(0, 68) + '…' : m.text),
          sub: `${kinds(m)} · Page ${m.page + 1}${ci >= 0 ? ` · ${b.chapters[ci].title}` : ''}`,
          value: m.id,
        };
      }),
      { label: 'Share as a file…', sub: 'Markdown, for Notes, Obsidian, Notion or email', value: '__share' },
      { label: 'Copy all as text', sub: 'To paste into notes or a message', value: '__copy' },
    ],
    closeLabel: 'Done',
  });
  if (!v) return;
  if (v === '__share') return shareMarks([b]);
  if (v === '__copy') {
    const out = [`${b.title}${b.author ? ` — ${b.author}` : ''}`, ''];
    for (const m of list) {
      out.push(`Page ${m.page + 1}: “${m.text}”`);
      if (m.note) out.push(`Note: ${m.note}`);
      out.push('');
    }
    try { await navigator.clipboard.writeText(out.join('\n')); toast('Copied.'); } catch { toast('Couldn’t copy on this phone.'); }
    return;
  }
  const m = list.find((x) => x.id === v);
  if (!m) return;
  const a = await sheet({
    title: m.text.length > 90 ? m.text.slice(0, 88) + '…' : m.text,
    text: m.note ? `Note: ${m.note}` : '',
    items: [
      { label: 'Go there', sub: `Page ${m.page + 1}`, value: 'go' },
      { label: m.note ? 'Edit note…' : 'Add a note…', value: 'note' },
      { label: 'Delete', danger: true, value: 'del' },
    ],
  });
  if (a === 'go') { await reader.goTo(m.page, m.sentence); }
  else if (a === 'note') {
    const n = await sheet({ title: 'Note', input: 'Your note', inputValue: m.note, multiline: true, okLabel: 'Save', dictate: true });
    if (n != null) { m.note = n.trim(); if (!m.note && !m.bookmark && !m.highlight) m.bookmark = true; saveMark(b, m); }
  } else if (a === 'del') saveMark(b, { ...m, bookmark: false, highlight: false, note: '' });
}

// ---------------- Looking up a word ----------------

/** Shows a word's meaning. Reading pauses meanwhile and carries on after. */
// ---------------- Word list ----------------
// Every word looked up is kept with the sentence it was found in, to review and quiz later.

const WORDS_KEY = 'pr-words';
const words = {
  all() { try { const l = JSON.parse(localStorage.getItem(WORDS_KEY) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } },
  save(list) { try { localStorage.setItem(WORDS_KEY, JSON.stringify(list.slice(0, 500))); } catch {} },
  add(entry) { this.save([entry, ...this.all().filter((w) => w.word !== entry.word)]); },
  remove(word) { this.save(this.all().filter((w) => w.word !== word)); },
  update(word, patch) { this.save(this.all().map((w) => (w.word === word ? { ...w, ...patch } : w))); },
};

async function wordsMenu() {
  const list = words.all();
  if (!list.length) return toast('No words yet. Press and hold a word while reading and choose Look up: it’s kept here to review.');
  const v = await sheet({
    title: `Your words (${list.length})`,
    items: [
      list.length >= 3 ? { label: 'Quiz me', sub: 'Flashcards, the words you know least first', value: '__quiz' } : null,
      ...list.map((w) => ({ label: w.word, sub: w.def ? (w.def.length > 70 ? w.def.slice(0, 68) + '…' : w.def) : w.bookTitle, value: w.word })),
    ],
    closeLabel: 'Done',
  });
  if (!v) return;
  if (v === '__quiz') return quiz();
  wordCard(list.find((w) => w.word === v));
}

async function wordCard(w) {
  if (!w) return;
  const body = el('div', { class: 'definition' },
    w.phonetic ? el('div', { class: 'phonetic' }, w.phonetic) : null,
    w.pos ? el('div', { class: 'pos' }, w.pos) : null,
    w.def ? el('div', {}, w.def) : null,
    w.sentence ? el('div', { class: 'example' }, `“${w.sentence}”`) : null,
    w.bookTitle ? el('div', { class: 'muted small' }, `${w.bookTitle}${w.page != null ? `, page ${w.page + 1}` : ''}`) : null);
  const v = await sheet({
    title: w.word, body,
    items: [
      { label: 'Hear it', value: 'hear' },
      w.bookId ? { label: 'Go to where you found it', value: 'go' } : null,
      { label: 'Remove from the list', value: 'rm', danger: true },
    ],
    closeLabel: 'Back',
  });
  if (v === 'hear') { await hearWord(w.word); return wordCard(w); }
  if (v === 'go') {
    if (reader.book?.id !== w.bookId) { if (!(await books.getBook(w.bookId))) return toast('That book isn’t in your library any more.'); await openBook(w.bookId); }
    return reader.goTo(w.page ?? 0, w.si || 0);
  }
  if (v === 'rm') { words.remove(w.word); return wordsMenu(); }
  if (v === null) return wordsMenu();
}

/** Flashcards: up to 10 words, the ones known least (and not seen lately) first. */
async function quiz() {
  const deck = words.all().filter((w) => w.def)
    .sort((a, b) => (a.known || 0) - (b.known || 0) || (a.quizzed || 0) - (b.quizzed || 0)).slice(0, 10);
  let right = 0, done = 0;
  for (const w of deck) {
    const show = await sheet({
      title: w.word,
      text: `Card ${done + 1} of ${deck.length}. Do you remember what it means?`,
      body: w.sentence ? el('div', { class: 'definition' }, el('div', { class: 'example' }, `“${w.sentence}”`)) : null,
      items: [{ label: 'Show the meaning', value: 'show' }],
      closeLabel: 'Stop',
    });
    if (!show) break;
    const got = await sheet({
      title: w.word,
      body: el('div', { class: 'definition' }, w.pos ? el('div', { class: 'pos' }, w.pos) : null, el('div', {}, w.def)),
      items: [{ label: 'I knew it', value: 'yes' }, { label: 'I didn’t', value: 'no' }],
      closeLabel: 'Stop',
    });
    if (!got) break;
    done++;
    if (got === 'yes') right++;
    words.update(w.word, { known: Math.max(0, (w.known || 0) + (got === 'yes' ? 1 : -1)), quizzed: Date.now() });
  }
  if (done) toast(`${right} of ${done} known. ${right === done ? 'Well done!' : 'The ones you missed come up first next time.'}`);
}

async function lookUp(word, found = null) {
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  busy(`Looking up “${word}”…`, null, 3);
  let r = null, err = null;
  try { r = await define(word); } catch (e) { err = e; }
  busy(null);
  let body = null, text = '';
  if (r) {
    body = el('div', { class: 'definition' },
      r.phonetic ? el('div', { class: 'phonetic' }, r.phonetic) : null,
      r.senses.slice(0, 4).map((sense) => el('div', { class: 'sense' },
        sense.pos ? el('div', { class: 'pos' }, sense.pos) : null,
        el('ol', {}, sense.defs.map((d) => el('li', {}, d.text, d.example ? el('div', { class: 'example' }, `“${d.example}”`) : null))))));
    const first = r.senses.find((x) => x.defs?.length);
    const b = reader.book;
    words.add({
      word: (r.word || word).toLowerCase(), phonetic: r.phonetic || '', pos: first?.pos || '', def: first?.defs[0]?.text || '',
      sentence: found?.text?.slice(0, 300) || '', bookId: b?.id, bookTitle: b?.title, page: found?.page, si: found?.i, at: Date.now(),
    });
    text = 'Saved to your word list (⋯ › Word list).';
  } else text = err ? `${err.message} Looking up words needs the internet.` : 'No meaning found for this word.';
  await sheet({ title: r?.word || word, text, body, closeLabel: wasPlaying ? 'Keep listening' : 'Done' });
  if (wasPlaying && reader.book) reader.play();
}

function highlight(force) {
  const box = $('#page-text');
  const old = box.querySelector('.s.on');
  const span = box.querySelector(`.s[data-i="${reader.sentence}"]`);
  if (old && old !== span) { old.classList.remove('on'); unwrapWords(old); }
  if (!span) return;
  span.classList.add('on');
  startWordLoop();
  if ((reader.playing || force) && Date.now() - lastUserScroll > 4000) {
    const r = span.getBoundingClientRect();
    const sr = $('#page-scroll').getBoundingClientRect();
    if (r.top < sr.top + 20 || r.bottom > sr.bottom - 40) {
      $('#page-scroll').scrollBy({ top: r.top - sr.top - sr.height * 0.3, behavior: force ? 'auto' : 'smooth' });
    }
  }
}

// ---------------- Word by word ----------------
// The word being spoken is highlighted too. The voice doesn't say exactly when each word starts, so
// it's worked out from how far through the sentence the voice is, with longer words taking longer.

const wordsOn = () => !!reader.book?.kids || (settingsNow().wordHighlight !== false && !reader.bilingualSpeaks());

function wrapWords(span) {
  if (span.querySelector('.w')) return [...span.querySelectorAll('.w')];
  const text = span.textContent;
  span.replaceChildren();
  let last = 0;
  for (const m of text.matchAll(/\S+/g)) {
    if (m.index > last) span.append(text.slice(last, m.index));
    span.append(el('span', { class: 'w' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) span.append(text.slice(last));
  return [...span.querySelectorAll('.w')];
}
function unwrapWords(span) {
  if (span.querySelector('.w')) span.textContent = span.textContent;
}

/** The word at `f` (0..1) of the way through a sentence: each word's share is its length plus pauses. */
function wordIndexAt(words, f) {
  const weight = (w) => {
    const t = w.textContent;
    return t.replace(/[^\p{L}\p{N}]/gu, '').length + 1.5 + (/[,;:—–]$/.test(t) ? 3 : 0) + (/[.!?]["”’)]*$/.test(t) ? 4 : 0);
  };
  const ws = words.map(weight);
  const total = ws.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < ws.length; i++) {
    acc += ws[i];
    if (acc / total >= f) return i;
  }
  return ws.length - 1;
}

let wordLoop = 0;
function startWordLoop() {
  if (wordLoop || !wordsOn()) return;
  const tick = () => {
    wordLoop = 0;
    const span = $('#page-text .s.on');
    if (!span || $('#reader').hidden || !reader.playing || !wordsOn()) {
      if (span) span.querySelector('.w.now')?.classList.remove('now');
      return;
    }
    const f = reader.sentenceProgress();
    if (f != null) {
      const words = wrapWords(span);
      const i = wordIndexAt(words, f);
      const cur = span.querySelector('.w.now');
      if (cur !== words[i]) { cur?.classList.remove('now'); words[i]?.classList.add('now'); }
    }
    wordLoop = requestAnimationFrame(tick);
  };
  wordLoop = requestAnimationFrame(tick);
}
reader.addEventListener('change', () => { if (reader.playing) startWordLoop(); });

async function renderPageImage() {
  const wrap = $('#page-image-wrap');
  wrap.replaceChildren(el('div', { class: 'empty muted center' }, 'Loading page…'));
  const img = await books.pageImage(reader.book, reader.page);
  if (!img) { wrap.replaceChildren(el('p', { class: 'muted center' }, 'No picture for this page.')); return; }
  if (img instanceof Blob) {
    const u = URL.createObjectURL(img);
    const im = el('img', { src: u, alt: `Page ${reader.page + 1}` });
    im.onload = () => URL.revokeObjectURL(u);
    wrap.replaceChildren(im);
  } else wrap.replaceChildren(img);
}


function renderReader(forcePage) {
  if (!reader.book) return;
  const b = reader.book;
  if (forcePage || shownPage !== reader.page) {
    if (showingImage) renderPageImage();
    renderPageText();
  } else highlight(false);
  $('#page-text').hidden = showingImage;
  $('#page-text').classList.toggle('playing', reader.playing);
  $('#page-image-wrap').hidden = !showingImage;
  $('#page-label').textContent = `Page ${reader.page + 1} of ${b.pageCount}`;
  const ci = chapterAt(b, reader.page);
  $('#chapter-label').hidden = ci < 0;
  if (ci >= 0) $('#chapter-text').textContent = b.chapters[ci].title;
  const slider = $('#page-slider');
  slider.max = b.pageCount;
  if (!sliding) { slider.value = reader.page + 1; setTimelineFill(reader.page); }
  renderTicks(b);
  $('#time-left').textContent = timeLeftLabel(b);
  const active = reader.playing || reader.buildTarget;
  const want = active ? 'pause' : 'play';
  if ($('#play-btn').dataset.state !== want) { $('#play-btn').innerHTML = icon(want, 32); $('#play-btn').dataset.state = want; }
  $('#play-btn').setAttribute('aria-label', active ? 'Pause' : 'Play');
  renderProgress();
  $('#snap-next').hidden = !b.snap || !$('#undo-jump').hidden || !$('#loop-pill').hidden;
  $('#speed-btn').textContent = (reader.trainRate != null ? '↗ ' : '') + speedLabel(reader.playRate());
  $('#speed-btn').classList.toggle('on', reader.trainRate != null);
  const sleepOn = reader.sleepEnd || reader.sleepAtPageEnd || reader.sleepAtChapterEnd;
  $('#sleep-btn').classList.toggle('on', !!sleepOn);
  $('#sleep-text').textContent = reader.sleepAtClock ? clock(reader.sleepAtClock).replace(/\s?[ap]\.?m\.?$/i, '') : reader.sleepEnd ? `${Math.ceil((reader.sleepEnd - Date.now()) / 60000)}m` : reader.sleepAtPageEnd ? 'Page' : reader.sleepAtChapterEnd ? 'Chapter' : '';
  renderStatus();
}

// ---------------- Finish times ----------------
// The time left can also show when it ends on the clock: tap it to switch.

const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const TIME_MODES = ['left', 'clock', 'chapter', 'finish'];

/** When the book is likely finished at the listening pace of the last two weeks (or the daily goal). */
function finishDay(secsLeft) {
  const perDay = Math.max(stats.summary().perDay, (goals().minutes || 20) * 60 * 0.5, 300);
  const days = secsLeft / perDay;
  if (days < 1) return 'today';
  const d = new Date();
  d.setDate(d.getDate() + Math.ceil(days - 0.25));
  if (days < 6.5) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function timeLeftLabel(b) {
  const left = reader.secondsLeft();
  if (!left) return '';
  const to = b.stopAfterPage ? ` to p. ${b.stopAfterPage}` : '';
  const mode = settingsNow().timeLabel || 'left';
  if (mode === 'clock') return `Ends ${clock(Date.now() + left * 1000)}${to}`;
  if (mode === 'chapter') {
    const ch = reader.chapterSecondsLeft();
    if (ch != null) return `Chapter ends ${clock(Date.now() + ch * 1000)}`;
  }
  if (mode === 'finish') { const d = finishDay(left); return d === 'today' ? 'Done today' : `Done by ${d}`; }
  return `${fmtTime(left)} left${to}`;
}

$('#time-left').addEventListener('click', () => {
  const b = reader.book;
  if (!b) return;
  let i = TIME_MODES.indexOf(settingsNow().timeLabel || 'left');
  do i = (i + 1) % TIME_MODES.length; while (TIME_MODES[i] === 'chapter' && !b.chapters?.length);
  saveSettings({ timeLabel: TIME_MODES[i] });
  renderReader(false);
  notice({ left: 'Time left to the end', clock: 'When the book ends if you keep listening', chapter: 'When this chapter ends if you keep listening',
    finish: 'When you’ll finish, at your usual listening each day' }[TIME_MODES[i]], 2500);
});

/**
 * While audio, the voice or a page image is being made ready: the play button's ring fills up and a
 * bar under the status line shows how far along it is, with the time left in the status text.
 */
let progressTimer = 0;
function renderProgress() {
  const w = reader.book ? reader.waitProgress() : null;
  const making = (reader.playing && reader.waiting && !reader.bridging) || !!reader.buildTarget || (!!w && w.what === 'voice' && reader.playing);
  for (const btn of [$('#play-btn'), $('#car-play')]) {
    btn.classList.toggle('making', making);
    btn.classList.toggle('known', making && !!w);
    if (w) btn.style.setProperty('--p', `${Math.max(0.02, w.f).toFixed(3)}turn`);
  }
  const bar = $('#status-bar');
  bar.hidden = !w;
  if (w) {
    $('#status-fill').style.width = `${(w.f * 100).toFixed(1)}%`;
    bar.setAttribute('aria-label', `${Math.round(w.f * 100)}% ready`);
  }
  // Keep it moving smoothly between the player's own updates.
  if (w && !progressTimer) progressTimer = setInterval(() => { renderProgress(); renderStatus(); }, 400);
  else if (!w && progressTimer) { clearInterval(progressTimer); progressTimer = 0; }
}
reader.addEventListener('progress', renderProgress);

function renderStatus() {
  const st = $('#status');
  let text = reader.status;
  let warn = /Couldn|wrong|Tap play/.test(text || '');
  if (reader.bridging && /^(Downloading|Loading) voice|^Setting up the voice/.test(text || '')) text += ' · the iPhone voice reads meanwhile';
  if (reader.bridging && text === 'Preparing audio…') text = '';
  if (!text && reader.mode() === 'system' && reader.playing) text = 'iPhone voice: reading stops if the screen locks.';
  const busyMaking = reader.playing || reader.prepareTarget || reader.buildTarget;
  if ((!text || text === 'Getting ready…') && reader.mode() === 'neural' && reader.readySecs != null && busyMaking) {
    const r = reader.readySecs;
    const made = reader.readyAudio || 0;
    const speed = reader.speedOfMaking();
    if (reader.buildTarget) {
      const left = Math.max(0, reader.buildTarget - made) / speed;
      text = `Building up audio so it won’t stop · starts in about ${fmtTime(left)}.${reader.keepingAlive ? ' You can lock the screen.' : ' Keep this screen open.'}`;
    } else if (reader.bridging) text = 'Reading with the iPhone voice while the natural voice gets ready…';
    else if (reader.waiting) text = 'Preparing audio…';
    else if (reader.prepareTarget && !reader.playing) {
      const left = Math.max(0, reader.prepareTarget - made) / speed;
      text = `Getting ready · ${Math.min(100, Math.round((made / reader.prepareTarget) * 100))}% · about ${fmtTime(left)} left. ${reader.keepingAlive ? 'You can lock the screen or use other apps.' : 'Keep Pocket Reader open.'}`;
    } else if (r >= 60) text = `${fmtTime(r)} of audio ready ahead · OK to lock the screen`;
    else text = 'Preparing audio ahead…';
  }
  if (!text && reader.bridging) text = 'Reading with the iPhone voice while the natural voice gets ready…';
  const w = reader.book ? reader.waitProgress() : null;
  if (w && w.left != null && w.left >= 1 && text && !/left|starts in/.test(text) && (w.what === 'voice' || w.what === 'audio' || w.what === 'page')) {
    text = text.replace(/…$/, '') + ` · about ${fmtLeft(w.left)} left`;
  }
  st.textContent = text || '';
  st.classList.toggle('warn', warn);
}

reader.addEventListener('change', () => renderReader(false));
reader.addEventListener('page', () => renderReader(true));
reader.addEventListener('ready', renderStatus);
reader.addEventListener('finished', onBookFinished);
reader.addEventListener('bedtime', () => setStatusFlash(`Bedtime: the sleep timer is set for ${settingsNow().bedtimeSleep || 30} minutes`));

// ---------------- Undo a jump ----------------
// After a jump (search, chapters, the timeline, a mark) a button offers the way back for a while.

let undoTimer = 0;
const placeName = (j) => {
  const b = reader.book;
  const ci = b ? chapterAt(b, j.page) : -1;
  return `page ${j.page + 1}${ci >= 0 ? ` · ${b.chapters[ci].title}` : ''}`;
};
reader.addEventListener('jumped', () => {
  const j = reader.lastJump;
  if (!j) return;
  $('#undo-text').textContent = j.page === reader.lastJumpTo?.page ? 'Back to where you were' : `Back to page ${j.page + 1}`;
  $('#undo-jump').hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { $('#undo-jump').hidden = true; }, 9000);
});
$('#undo-jump').addEventListener('click', () => {
  clearTimeout(undoTimer);
  $('#undo-jump').hidden = true;
  reader.undoJump();
});

async function jumpsMenu() {
  const list = [...(reader.book?.jumps || [])].reverse();
  if (!list.length) return toast('No jumps yet. When you jump somewhere (search, chapters, the timeline), the place you left is kept here.');
  const ago = (t) => {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString();
  };
  const v = await sheet({
    title: 'Places you jumped from',
    text: 'Tap one to go back there.',
    items: list.map((j, i) => ({ label: placeName(j).replace(/^p/, 'P'), sub: ago(j.at), value: i + 1 })),
  });
  if (v) reader.undoJump(list[v - 1]);
}
reader.addEventListener('rewound', () => setStatusFlash('Went back a little, to pick up where you were'));

// ---------------- Audio ready ahead ----------------
// A ring at the top right fills up as audio is made ahead of the listener: full means the usual
// 20 minutes (or what "Get ready to listen" asked for), or everything to the end.

function readyFraction() {
  if (reader.readySecs == null) return null;
  if (reader.readyToEnd && reader.readyAudio > 0) return 1;
  return Math.min(1, (reader.readyAudio || 0) / reader.readyGoal());
}

function renderAudioRing() {
  const btn = $('#audio-ring');
  const show = !!reader.book && reader.mode() === 'neural';
  btn.hidden = !show;
  if (!show) return;
  const f = readyFraction() ?? 0;
  const pct = Math.round(f * 100);
  $('#ring-fill').setAttribute('stroke-dasharray', `${pct} 100`);
  btn.classList.toggle('empty', pct === 0);
  btn.classList.toggle('making', reader.pumping && (reader.playing || reader.prepareTarget > 0 || reader.buildTarget > 0));
  const secs = reader.readySecs || 0;
  btn.setAttribute('aria-label', `Audio ready: ${secs ? fmtTime(secs) : 'none yet'}`);
}
reader.addEventListener('ready', renderAudioRing);
reader.addEventListener('change', renderAudioRing);

// After moving around the book (or opening it), look again at how much is ready from the new place.
let readyCheck = 0;
function checkReadySoon() {
  clearTimeout(readyCheck);
  readyCheck = setTimeout(() => { if (!reader.pumping) reader.refreshReady().catch(() => {}); }, 500);
}
reader.addEventListener('page', checkReadySoon);

$('#audio-ring').addEventListener('click', async () => {
  const secs = reader.readySecs || 0;
  const goal = reader.readyGoal() / reader.playRate();
  const making = reader.pumping && (reader.playing || reader.prepareTarget || reader.buildTarget);
  let text;
  if (reader.readyToEnd && secs) text = `All the rest is ready: ${fmtTime(secs)} of listening at ${speedLabel(reader.playRate())}.`;
  else if (secs) text = `${fmtTime(secs)} of listening is ready ahead, at ${speedLabel(reader.playRate())}. The ring is full at ${fmtTime(goal)}.`;
  else text = `No audio is ready from here yet. The ring fills up as audio is made, and is full at ${fmtTime(goal)} of listening.`;
  text += making ? ' Making more now.' : reader.playing ? '' : ' More is made while you listen, or with Get ready to listen.';
  if (secs >= 60) text += ' With a few minutes ready you can lock the screen.';
  const v = await sheet({
    title: 'Audio ready',
    text,
    items: [
      { label: 'Get ready to listen…', sub: 'Make audio ahead now, even while paused', value: 'prepare' },
      reader.prepareTarget ? { label: 'Stop getting ready', danger: true, value: 'cancel' } : null,
    ],
    closeLabel: 'Done',
  });
  if (v === 'prepare') prepareMenu();
  else if (v === 'cancel') reader.cancelPrepare();
});
reader.addEventListener('tick', () => renderReader(false));

// ---------------- Background music ----------------

/** Music plays while the book is being read. */
function syncMusic() {
  if (reader.playing && music.on) music.play();
  else if (!reader.playing) music.pause();
  if (reader.playing && ambient.on) ambient.play();
  else if (!reader.playing) ambient.pause();
  musicOn();
}
reader.addEventListener('change', syncMusic);
// The voice comes first: music isn't made while the reading is about to run out of audio (and only
// with plenty ready when nobody is waiting for the music).
music.shouldWait = (urgent) => reader.waiting || reader.buildTarget > 0 ||
  (reader.pumping && (reader.readySecs ?? 0) < (urgent ? 10 : 45));

// If the phone stops the reading as soon as the music starts, the two can't play together here:
// turn the music off and carry on reading.
reader.addEventListener('interrupted', () => {
  // Only music or a sound that started while the voice was already going (not both at once, as
  // when playing starts or AirPods go back in) can be what made the phone pause the reading.
  const justStarted = (x) => x.on && x.startedAt && Date.now() - x.startedAt < 3000 && x.startedAt - reader.playingSince > 1000;
  const m = justStarted(music), a = justStarted(ambient);
  if (!m && !a) return;
  if (m) music.setStyle('off');
  if (a) ambient.setSound('off');
  syncMusic();
  reader.play();
  const what = m && a ? 'Music and sound' : m ? 'Music' : 'Background sound';
  toast(`${what} turned off: this phone paused the reading when ${m && a ? 'they' : 'it'} started.`);
});

async function musicMenu() {
  const v = await sheet({
    title: 'Music and sounds',
    text: 'Calm music, a background sound, or both, quietly under the voice. All of it is made on your phone, so it needs no internet.',
    items: [
      { label: 'Music: Off', value: 'off', check: !music.on },
      ...Object.entries(STYLES).map(([k, s]) => ({ label: s.label, sub: s.sub, value: k, check: music.style === k })),
      music.on ? { label: 'Music volume…', sub: `${LEVELS[music.level].label} (next to the voice)`, value: 'level' } : null,
      music.on && music.title ? { label: 'Skip this song', sub: `Playing: ${music.title}`, value: 'skip' } : null,
      { label: 'Background sound…', sub: ambient.on ? `${ambient.label} · ${SOUND_LEVELS[ambient.level].label}` : 'Rain, ocean, café or fireplace', value: 'ambient', check: ambient.on },
    ],
    closeLabel: 'Done',
  });
  if (!v) return;
  music.unlock(); // still during the tap
  ambient.unlock();
  if (v === 'ambient') return ambientMenu();
  if (v === 'level') {
    const l = await sheet({
      title: 'Music volume',
      text: 'How loud the music is next to the voice. The phone’s volume buttons change both.',
      items: Object.entries(LEVELS).map(([k, x]) => ({ label: x.label, value: k, check: music.level === k })),
    });
    if (l) music.setLevel(l);
  } else if (v === 'skip') music.next();
  else music.setStyle(v);
  syncMusic();
}

async function ambientMenu() {
  const v = await sheet({
    title: 'Background sound',
    text: 'Plays under the voice, with the music too if that’s on.',
    items: [
      { label: 'Off', value: 'off', check: !ambient.on },
      ...Object.entries(SOUNDS).map(([k, x]) => ({ label: x.label, sub: x.sub, value: k, check: ambient.sound === k })),
      ambient.on ? { label: 'Volume…', sub: SOUND_LEVELS[ambient.level].label, value: 'level' } : null,
    ],
    closeLabel: 'Done',
  });
  if (!v) return;
  ambient.unlock();
  if (v === 'level') {
    const l = await sheet({
      title: 'Sound volume',
      items: Object.entries(SOUND_LEVELS).map(([k, x]) => ({ label: x.label, value: k, check: ambient.level === k })),
    });
    if (l) ambient.setLevel(l);
  } else ambient.setSound(v);
  syncMusic();
}
$('#music-btn').addEventListener('click', musicMenu);
const musicOn = () => $('#music-btn').classList.toggle('on', music.on || ambient.on);
music.addEventListener('change', musicOn);
ambient.addEventListener('change', musicOn);
musicOn();

$('#play-btn').addEventListener('click', onPlayTap);

/**
 * Play. When listening faster than this phone can make audio, offer to build up enough audio first
 * so playback never has to stop and wait.
 */
async function onPlayTap() {
  if (reader.playing) return reader.pause();
  if (reader.buildTarget) return reader.cancelPrepare();
  if (reader.book?.sleepStop) {
    // The sheet's tap then counts as the tap that starts the audio.
    if (await dozedOffMenu()) return;
  }
  if (music.on) music.unlock(); // must happen during the tap
  if (ambient.on) ambient.unlock();
  if (reader.mode() !== 'neural') return reader.play();
  reader.unlockAudio(); // must happen during the tap
  const plan = await reader.headStartPlan();
  if (plan.waitSecs < 20 || !reader.renderSpeed) {
    if (plan.waitSecs >= 3 && reader.renderSpeed) reader.buildUp(plan.needAudio);
    else reader.play();
    return;
  }
  const v = await sheet({
    title: 'Build up audio first?',
    text: `At ${speedLabel(plan.S)} you listen faster than this phone makes audio (about ${plan.R.toFixed(1)}×). ` +
      `To read to ${plan.label} without stopping, it needs about ${fmtTime(plan.waitSecs)} to build up audio first.`,
    items: [
      { label: 'Build up, then play', sub: `Starts by itself in about ${fmtTime(plan.waitSecs)} · keep this screen open`, value: 'build' },
      { label: 'Play now', sub: 'It may pause now and then to catch up', value: 'now' },
    ],
  });
  if (v === 'build') reader.buildUp(plan.needAudio);
  else if (v === 'now') reader.play();
}
$('#prev-btn').addEventListener('click', () => reader.jumpSentence(-1));
$('#next-btn').addEventListener('click', () => reader.jumpSentence(1));

// ---------------- Timeline ----------------
// The page slider, with a mark where each chapter starts.

const pageFraction = (b, page) => (b.pageCount > 1 ? page / (b.pageCount - 1) : 0);
const atFraction = (f) => `calc(var(--thumb) / 2 + (100% - var(--thumb)) * ${f})`;

function setTimelineFill(page) {
  const b = reader.book;
  if (!b) return;
  $('.timeline').style.setProperty('--f', pageFraction(b, page));
  // Chapters already passed are coloured in.
  for (const t of $('#chapter-ticks').children) t.classList.toggle('done', Number(t.dataset.page) <= page);
}

let ticksFor = '';
function renderTicks(b) {
  const list = (b.chapters || []).filter((c) => c.page > 0 && c.page < b.pageCount);
  const key = `${b.id}:${b.pageCount}:${list.map((c) => c.page).join(',')}`;
  if (key === ticksFor) return;
  ticksFor = key;
  const box = $('#chapter-ticks');
  box.classList.toggle('many', list.length > 40);
  box.replaceChildren(...list.map((c) => el('span', { class: 'tick', 'data-page': c.page, style: `left:${atFraction(pageFraction(b, c.page))}` })));
  setTimelineFill(sliding ? Number($('#page-slider').value) - 1 : reader.page);
}

let sliding = false;
$('#page-slider').addEventListener('input', (e) => {
  sliding = true;
  const b = reader.book;
  const page = Number(e.target.value) - 1;
  setTimelineFill(page);
  // While dragging: which chapter that page is in.
  const ci = chapterAt(b, page);
  $('#page-label').textContent = `Page ${page + 1} of ${b.pageCount}${ci >= 0 ? ` · ${b.chapters[ci].title}` : ''}`;
});
$('#page-slider').addEventListener('change', (e) => {
  sliding = false;
  reader.goTo(Number(e.target.value) - 1, 0);
});

const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3];
const speedLabel = (s) => `${Math.round(s * 100) / 100}×`;
$('#speed-btn').addEventListener('click', async () => {
  const t = trainSettings();
  const v = await sheet({
    title: 'Reading speed',
    items: [
      { label: 'Speed training…', sub: t.on ? trainSummary() : 'Start slower and speed up little by little, without noticing', value: 'train', check: t.on },
      ...SPEEDS.map((s) => ({ label: speedLabel(s), value: s, check: !t.on && s === reader.rate })),
    ],
  });
  if (v === 'train') return trainingMenu();
  if (v) {
    if (t.on) { saveTrainSettings({ on: false }); reader.trainStep(); setStatusFlash('Speed training is off'); }
    reader.setRate(v);
  }
});

// ---------------- Speed training ----------------

const MIN_STEPS = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
const DAY_STEPS = [2, 3, 4, 5, 7, 10, 14, 21, 30, 45, 60, 90];

/** All of speed training's settings on one sheet, changed live, with a graph of the speed-up. */
function trainingMenu() {
  const body = el('div', { class: 'look train' });
  const t = () => trainSettings();
  const summary = el('p', { class: 'train-summary' });
  const graph = el('div', { class: 'train-graph' });
  const refresh = () => {
    reader.trainStep();
    const x = t();
    summary.textContent = x.on ? trainSummary() : `Off. When on, it starts at ${speedLabel(x.from)} and reaches ${speedLabel(x.to)} after ${x.amount} ${x.unit === 'day' ? (x.amount === 1 ? 'day' : 'days') : 'minutes of listening'}.`;
    graph.replaceChildren(trainGraph(x));
    for (const r of body.querySelectorAll('[data-only]')) r.hidden = r.dataset.only !== (x.unit === 'min' ? 'min' : 'day') && r.dataset.only !== x.pace;
    renderReader(false);
  };
  const change = (patch) => { saveTrainSettings(patch); refresh(); };
  const row = (...a) => segRow(body, ...a);
  row('Speed training', [[true, 'On'], [false, 'Off']], () => t().on, (v) => { if (v && !t().on) resetTraining(); change({ on: v }); });
  body.append(summary, graph);
  // A speed, nudged by 0.05× either way.
  const stepper = (label, key) => {
    const value = el('span', { class: 'seg-value' }, speedLabel(t()[key]));
    const nudge = (d) => {
      const v = Math.round(Math.max(MIN_SPEED, Math.min(MAX_SPEED, t()[key] + d)) * 100) / 100;
      change({ [key]: v });
      value.textContent = speedLabel(v);
    };
    body.append(el('div', { class: 'look-row' }, el('div', { class: 'look-label' }, label),
      el('div', { class: 'seg' },
        el('button', { class: 'seg-btn', 'aria-label': `${label} slower`, onclick: () => nudge(-0.25) }, '−0.25'),
        el('button', { class: 'seg-btn', 'aria-label': `${label} a little slower`, onclick: () => nudge(-0.05) }, '−'),
        value,
        el('button', { class: 'seg-btn', 'aria-label': `${label} a little faster`, onclick: () => nudge(0.05) }, '+'),
        el('button', { class: 'seg-btn', 'aria-label': `${label} faster`, onclick: () => nudge(0.25) }, '+0.25'))));
  };
  stepper('Start at', 'from');
  stepper('End up at', 'to');
  row('Over', [['min', 'Minutes of listening'], ['day', 'Days']], () => t().unit, (v) => {
    const list = v === 'day' ? DAY_STEPS : MIN_STEPS;
    const amount = list.includes(t().amount) ? t().amount : v === 'day' ? 14 : 20;
    change({ unit: v, amount });
    amountValue.textContent = amountLabel();
  });
  const amountLabel = () => { const x = t(); return x.unit === 'day' ? `${x.amount} ${x.amount === 1 ? 'day' : 'days'}` : x.amount >= 60 && x.amount % 60 === 0 ? `${x.amount / 60} h` : `${x.amount} min`; };
  const amountValue = el('span', { class: 'seg-value wide' }, amountLabel());
  const moveAmount = (d) => {
    const list = t().unit === 'day' ? DAY_STEPS : MIN_STEPS;
    let i = list.findIndex((v) => v >= t().amount);
    if (i < 0) i = list.length - 1;
    i = Math.max(0, Math.min(list.length - 1, i + d));
    change({ amount: list[i] });
    amountValue.textContent = amountLabel();
  };
  body.append(el('div', { class: 'look-row' }, el('div', { class: 'look-label' }, 'How long it takes'),
    el('div', { class: 'seg' },
      el('button', { class: 'seg-btn', 'aria-label': 'Shorter', onclick: () => moveAmount(-1) }, '−'),
      amountValue,
      el('button', { class: 'seg-btn', 'aria-label': 'Longer', onclick: () => moveAmount(1) }, '+'))));
  row('Pace', [['steady', 'Steady'], ['slow-first', 'Slow start'], ['fast-first', 'Fast start'], ['steps', 'Steps']], () => t().pace, (v) => change({ pace: v }));
  const stepRow = el('div', { 'data-only': 'steps' });
  segRow(stepRow, 'Each step', [[0.05, '0.05×'], [0.1, '0.1×'], [0.25, '0.25×']], () => t().step, (v) => change({ step: v }));
  body.append(stepRow);
  const breakRow = el('div', { 'data-only': 'min' });
  segRow(breakRow, 'Start slow again after a break of', [[10, '10 min'], [30, '30 min'], [120, '2 hours'], [0, 'Never']], () => t().breakMins, (v) => change({ breakMins: v }));
  body.append(breakRow);
  body.append(el('button', { class: 'seg-btn wide-btn', onclick: () => { resetTraining(); refresh(); } }, 'Start over from the start speed'));
  refresh();
  return sheet({
    title: 'Speed training',
    text: 'The speed changes little by little as you listen (pauses don’t count), and the time left follows it.',
    body, closeLabel: 'Done',
  });
}

/** A small chart of the speed over the training, with a dot for now. */
function trainGraph(t) {
  const W = 320, H = 96, P = 8;
  const lo = Math.min(t.from, t.to) - 0.1, hi = Math.max(t.from, t.to) + 0.1;
  const x = (f) => P + f * (W - 2 * P), y = (r) => H - P - ((r - lo) / (hi - lo)) * (H - 2 * P - 14);
  let d = '';
  for (let i = 0; i <= 100; i++) d += `${i ? 'L' : 'M'}${x(i / 100).toFixed(1)},${y(speedAt(t, i / 100)).toFixed(1)}`;
  const f = t.on ? trainFraction(t, trainProgress()) : 0;
  const end = t.unit === 'day' ? `${t.amount} d` : t.amount >= 60 && t.amount % 60 === 0 ? `${t.amount / 60} h` : `${t.amount} min`;
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" aria-hidden="true">
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round"/>
    ${t.on ? `<circle cx="${x(f)}" cy="${y(speedAt(t, f))}" r="6" fill="var(--text)" stroke="var(--surface)" stroke-width="2"/>` : ''}
    <text x="${P}" y="${y(t.from) - 8}" font-size="12" fill="var(--muted)">${speedLabel(t.from)}</text>
    <text x="${W - P}" y="${y(t.to) - 8}" font-size="12" fill="var(--muted)" text-anchor="end">${speedLabel(t.to)} · ${end}</text>
  </svg>`;
  const box = el('div');
  box.innerHTML = svg;
  return box.firstElementChild;
}

reader.addEventListener('prepared', () => { if (!document.hidden) notice('Ready to listen'); });
reader.addEventListener('prepare-resumed', () => notice('Carrying on getting your audio ready'));
reader.addEventListener('trained', () => notice(`Speed training: you’re at ${speedLabel(trainSettings().to)} now`));
reader.addEventListener('train-restart', () => notice(`Speed training starts again at ${speedLabel(trainSettings().from)} after your break`));

$('#sleep-btn').addEventListener('click', async () => {
  const shake = settingsNow().sleepShake !== false;
  const v = await sheet({
    title: 'Sleep timer',
    text: 'Reading stops gently at the end of a sentence. Next time you play, you can go back to where you dozed off.',
    items: [
      { label: 'Off', value: 'off', check: !reader.sleepEnd && !reader.sleepAtPageEnd && !reader.sleepAtChapterEnd },
      reader.sleepEnd ? { label: 'Add 10 minutes', value: 'more' } : null,
      ...[5, 10, 15, 30, 45, 60, 90].map((m) => ({ label: `${m} minutes`, value: m })),
      { label: 'At the end of this page', value: 'page', check: reader.sleepAtPageEnd },
      reader.book.chapters?.length ? { label: 'At the end of this chapter', value: 'chapter', check: reader.sleepAtChapterEnd } : null,
      { label: reader.sleepAtClock ? `At ${clock(reader.sleepAtClock)}` : 'At a time…', sub: 'Stop at, say, 11 pm', value: 'clock', check: !!reader.sleepAtClock },
      hasMotion() ? { label: 'Shake the phone for 10 more minutes', sub: shake ? 'On · works while the screen is on' : 'Off', value: 'shake', check: shake } : null,
    ],
  });
  if (v === 'off') reader.setSleep(null);
  else if (v === 'clock') {
    const def = settingsNow().sleepClock || '23:00';
    const t = await sheet({ title: 'Stop reading at', input: 'Time', inputType: 'time', inputValue: def, okLabel: 'Set' });
    const m = t && /^(\d{1,2}):(\d{2})/.exec(t);
    if (!m) return;
    saveSettings({ sleepClock: t });
    reader.setSleepAt(+m[1], +m[2]);
    notice(`Reading stops at ${clock(reader.sleepAtClock)}`);
    if (shake) askMotion();
  } else if (v === 'more') reader.extendSleep(10);
  else if (v === 'shake') { saveSettings({ sleepShake: !shake }); if (!shake) askMotion(); }
  else if (v) { reader.setSleep(v); if (shake) askMotion(); }
});

// ---------------- Sleep timer: shake for more, and going back to where you dozed off ----------------

const settingsNow = () => { try { return JSON.parse(localStorage.getItem('pr-settings') || '{}'); } catch { return {}; } };
const hasMotion = () => typeof DeviceMotionEvent !== 'undefined' && ('ontouchstart' in window);
let motionAsked = false, motionOn = false;
/** iPhones ask permission for the motion sensor; it must be asked during a tap. */
function askMotion() {
  if (motionOn || !hasMotion()) return;
  const start = () => { motionOn = true; window.addEventListener('devicemotion', onMotion); };
  if (typeof DeviceMotionEvent.requestPermission === 'function') {
    if (motionAsked) return;
    motionAsked = true;
    DeviceMotionEvent.requestPermission().then((r) => { if (r === 'granted') start(); }).catch(() => { motionAsked = false; });
  } else start();
}
let shakes = [], lastShake = 0;
function onMotion(e) {
  const a = e.acceleration || e.accelerationIncludingGravity;
  if (!a || settingsNow().sleepShake === false) return;
  const g = e.acceleration ? 0 : 9.8;
  const force = Math.abs(Math.hypot(a.x || 0, a.y || 0, a.z || 0) - g);
  const now = Date.now();
  if (force < 14) return;
  shakes = shakes.filter((t) => now - t < 1200);
  shakes.push(now);
  // A few strong jolts within a second, and not again for a few seconds.
  if (shakes.length < 3 || now - lastShake < 4000) return;
  shakes = [];
  // While the timer runs, or for a few minutes after it stopped the reading.
  const justStopped = reader.sleepStoppedAt && now - reader.sleepStoppedAt < 5 * 60000 && !reader.playing;
  if (!reader.sleepEnd && !justStopped) return;
  lastShake = now;
  navigator.vibrate?.([60, 60, 60]);
  if (justStopped && reader.book) {
    if (reader.book.sleepStop) reader.book.sleepStop = null;
    reader.extendSleep(10);
    reader.play();
  } else reader.extendSleep(10);
  setStatusFlash('Sleep timer: 10 more minutes');
}
function setStatusFlash(text) {
  reader.setStatus(text);
  setTimeout(() => { if (reader.status === text) reader.setStatus(''); }, 4000);
}

/** Offers to go back to where the listener dozed off (before playing again). Returns true if handled. */
async function dozedOffMenu() {
  const b = reader.book;
  const st = b?.sleepStop;
  if (!st) return false;
  b.sleepStop = null;
  reader.savePosition();
  // Only soon after (within a day), and only if the place hasn't been moved since.
  if (Date.now() - st.at > 24 * 3600 * 1000 || !st.points?.length) return false;
  const end = st.points[st.points.length - 1];
  if (end.page !== reader.page || Math.abs(end.sentence - reader.sentence) > 1) return false;
  const back = (mins) => {
    const t = st.at - mins * 60000;
    return [...st.points].reverse().find((p) => p.t <= t) || null;
  };
  const p5 = back(5), p15 = back(15), first = st.points[0];
  const label = (p) => `${new Date(p.t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} · page ${p.page + 1}`;
  const v = await sheet({
    title: 'Fell asleep?',
    text: 'The sleep timer stopped the reading. Go back to where you might have dozed off:',
    items: [
      p5 ? { label: 'Back 5 minutes', sub: label(p5), value: p5 } : null,
      p15 && p15 !== p5 ? { label: 'Back 15 minutes', sub: label(p15), value: p15 } : null,
      first !== p5 && first !== p15 ? { label: 'Back to when the timer started', sub: label(first), value: first } : null,
      { label: 'Keep going from here', value: 'here' },
    ],
  });
  if (!v) return true;
  if (v !== 'here') await reader.goTo(v.page, v.sentence);
  return false;
}

$('#reader-menu-btn').addEventListener('click', async () => {
  const b = reader.book;
  const neural = reader.mode() === 'neural';
  const v = await sheet({
    title: b.title,
    items: [
      { label: 'Chapters…', sub: b.selected ? `Reading ${b.selected.length} of ${b.chapters.length} chapters` : 'Pick which chapters to read', value: 'chapters' },
      { label: 'Bookmarks and notes…', sub: b.marks?.length ? `${b.marks.length} saved` : 'Press and hold a sentence to add one', value: 'marks' },
      { label: 'Story so far…', sub: 'Your marks and the last part you heard', value: 'recap' },
      { label: 'Summaries from Claude…', sub: claude.hasKey() ? 'A recap of the story, or a chapter summary' : 'Set up: written recaps and chapter summaries', value: 'claude' },
      { label: 'Learn a language…', sub: b.bilingual?.on ? `On · ${langName(b.bilingual.to)}` : 'Each sentence, then its translation', value: 'bilingual', check: !!b.bilingual?.on },
      { label: 'Read-along for kids', sub: b.kids ? 'On · big words, tap a word to hear it' : 'Big words light up as they’re read', value: 'kids', check: !!b.kids },
      { label: 'Car mode', sub: 'Big buttons, easy to tap', value: 'car' },
      { label: 'Hand off to another device…', sub: 'Carry on on your iPad or another phone', value: 'handoff' },
      { label: 'Add a chapter here', sub: `Starts a chapter at page ${reader.page + 1}`, value: 'addch' },
      neural ? { label: 'Get ready to listen…', sub: 'Make audio ahead so it plays with the screen locked', value: 'prepare' } : null,
      { label: 'Voice…', sub: neural ? voiceById(reader.voiceId)?.label : 'iPhone voice', value: 'voice' },
      { label: 'Music and sounds…', sub: [music.on && STYLES[music.style].label, ambient.on && ambient.label].filter(Boolean).join(' + ') || 'Off', value: 'music' },
      { label: 'Search in this book…', value: 'search' },
      { label: 'People and places…', sub: 'Names in this book, and where they come up', value: 'names' },
      b.jumps?.length ? { label: 'Places you jumped from…', sub: 'Undo a jump', value: 'jumps' } : null,
      { label: 'Go to page…', value: 'goto' },
      { label: 'Fix this page’s text…', sub: b.fixed?.includes(reader.page) ? 'Changed · the original can be put back' : 'Correct what the voice reads on this page', value: 'fixpage' },
      { label: 'Where the book starts and ends…', sub: b.matter?.on ? `Pages ${b.matter.start + 1}–${b.matter.end} · skips the cover, contents, index…` : 'Skip the cover, contents, notes and index', value: 'matter' },
      { label: b.stopAfterPage ? `Stop after page ${b.stopAfterPage}…` : 'Stop after page…', value: 'stop' },
      { label: showingImage ? 'Show text' : 'Show page picture', value: 'image' },
      { label: 'Download…', sub: 'Save a video or audio of the reading', value: 'download' },
      { label: 'Listening stats', value: 'stats' },
      { label: 'Word list…', sub: 'Words you looked up, and a quiz', value: 'words' },
      { label: 'Pronunciation fixes…', sub: 'Words the voice says wrong', value: 'pron' },
      { label: 'Lock-screen buttons…', sub: SKIP_MODES[reader.skipMode()].label, value: 'skip' },
      { label: 'Text and theme…', sub: 'Size, font, sepia and dark, focus mode', value: 'look' },
      { label: 'Listening options…', sub: 'Voice boost, shorter pauses, chapter titles, bedtime', value: 'listen' },
      latestUpdate?.newer ? { label: `Update to version ${latestUpdate.latest}…`, sub: `You have ${APP_VERSION}`, value: 'update' } : null,
    ].filter(Boolean),
  });
  if (v === 'download') openDownload();
  else if (v === 'marks') marksMenu();
  else if (v === 'recap') storySoFar(false);
  else if (v === 'claude') claudeMenu();
  else if (v === 'bilingual') bilingualMenu();
  else if (v === 'kids') kidsMenu();
  else if (v === 'handoff') handoffMenu();
  else if (v === 'car') openCar();
  else if (v === 'stats') openStats();
  else if (v === 'pron') pronunciationMenu();
  else if (v === 'skip') skipMenu();
  else if (v === 'update') updateMenu(latestUpdate);
  else if (v === 'chapters') openChapters();
  else if (v === 'addch') addChapterHere();
  else if (v === 'prepare') prepareMenu();
  else if (v === 'voice') voiceMenu();
  else if (v === 'music') musicMenu();
  else if (v === 'goto') {
    const n = await sheet({ title: `Go to page (1–${b.pageCount})`, input: 'Page number', inputType: 'number', okLabel: 'Go' });
    if (n && Number(n) >= 1) reader.goTo(Math.min(Number(n), b.pageCount) - 1, 0);
  } else if (v === 'stop') {
    const n = await sheet({
      title: 'Stop after page', text: `Reading pauses when it finishes this page. You’re on page ${reader.page + 1}.`,
      input: 'Page number', inputType: 'number', inputValue: b.stopAfterPage || '', okLabel: 'Set',
      items: b.stopAfterPage ? [{ label: 'Read to the end', value: 'clear', danger: true }] : [],
    });
    if (n === 'clear') b.stopAfterPage = null;
    else if (n && Number(n) >= reader.page + 1) b.stopAfterPage = Math.min(Number(n), b.pageCount);
    reader.savePosition();
    renderReader(false);
  } else if (v === 'image') {
    showingImage = !showingImage;
    if (showingImage) renderPageImage();
    renderReader(false);
  } else if (v === 'look') lookMenu();
  else if (v === 'listen') listeningMenu();
  else if (v === 'search') searchBook();
  else if (v === 'names') namesMenu();
  else if (v === 'jumps') jumpsMenu();
  else if (v === 'words') wordsMenu();
  else if (v === 'fixpage') fixPage(b, reader.page);
  else if (v === 'matter') matterMenu(b);
});

// ---------------- Fixing the text ----------------

async function fixSentence(b, page, i) {
  const c = await reader.content(page);
  const s = c.sentences[i];
  if (!s) return;
  const before = c.text.slice(s.start, s.end);
  const fixed = await sheet({
    title: 'Fix this sentence',
    text: 'Change the words to what the voice should read. Only this page’s audio is made again.',
    input: 'The sentence', inputValue: before, multiline: true, okLabel: 'Save',
  });
  if (fixed == null || reader.book !== b || fixed.trim() === before.trim()) return;
  const text = c.text.slice(0, s.start) + fixed.trim() + c.text.slice(s.end);
  await reader.replacePageText(page, text);
  renderReader(true);
  notice('Fixed. Undo it under ⋯ › Fix this page’s text.');
}

async function fixPage(b, page) {
  const text = await books.pageText(b, page);
  const hasOrig = await reader.hasOriginalText(page);
  const v = await sheet({
    title: `Fix page ${page + 1}`,
    text: 'Correct mistakes in the text (from a scan, say) or take out what shouldn’t be read. Only this page’s audio is made again.',
    input: 'The page’s text', inputValue: text, multiline: true, okLabel: 'Save',
    items: hasOrig ? [{ label: 'Put back the original text', danger: true, value: '__orig' }] : [],
  });
  if (v == null || reader.book !== b) return;
  if (v === '__orig') { await reader.restorePageText(page); renderReader(true); return notice('The original text is back.'); }
  if (v === text) return;
  await reader.replacePageText(page, v);
  renderReader(true);
  notice('Saved. This page’s audio will be made again.');
}

// ---------------- Where the book starts and ends ----------------

async function matterMenu(b) {
  const m = b.matter;
  const title = (page) => { const i = chapterAt(b, page); return i >= 0 ? `“${b.chapters[i].title}”` : `page ${page + 1}`; };
  const text = m
    ? `${m.on ? 'Reading starts' : 'When on, reading starts'} at ${title(m.start)} (page ${m.start + 1})${m.end < b.pageCount ? ` and stops before ${title(m.end)} (page ${m.end + 1})` : ''}.`
      + (m.front?.length || m.back?.length ? ` Skipped: ${[...(m.front || []), ...(m.back || [])].join(', ')}.` : '')
    : 'Nothing here looks like a cover, contents, notes or an index. You can still choose where the book starts and ends.';
  const v = await sheet({
    title: 'Where the book starts and ends',
    text,
    items: [
      m ? { label: m.on ? 'Read everything instead' : 'Skip them', sub: m.on ? 'Include the cover, contents, notes and index' : 'Start at the real beginning, stop before the back matter', value: 'toggle' } : null,
      { label: `Start the book here`, sub: `Page ${reader.page + 1}`, value: 'start' },
      { label: `End the book after this page`, sub: `Page ${reader.page + 1}`, value: 'end' },
      m?.on && reader.page !== m.start ? { label: 'Go to the start', sub: `Page ${m.start + 1}`, value: 'go' } : null,
      { label: 'Look again', sub: 'Find the front and back matter from the chapters', value: 'again' },
    ].filter(Boolean),
  });
  if (!v || reader.book !== b) return;
  const base = m || { start: 0, end: b.pageCount, front: [], back: [] };
  if (v === 'toggle') b.matter = { ...m, on: !m.on };
  else if (v === 'start') b.matter = { ...base, on: true, start: reader.page, end: Math.max(base.end, reader.page + 1), front: [] };
  else if (v === 'end') b.matter = { ...base, on: true, end: reader.page + 1, start: Math.min(base.start, reader.page), back: [] };
  else if (v === 'go') return reader.goTo(m.start, 0);
  else if (v === 'again') {
    const { findMatter } = await import('./matter.js');
    const found = await findMatter(b, (p) => books.pageText(b, p, false));
    b.matter = found ? { ...found, on: true } : null;
    if (!found) toast('Nothing here looks like front or back matter.');
  }
  reader.savePosition();
  reader.emit();
  renderReader(false);
  if (b.matter?.on && v !== 'end') notice(`Reading starts at page ${b.matter.start + 1} and stops after page ${b.matter.end}.`);
}

// ---------------- Repeating a passage ----------------

async function repeatMenu(page, i) {
  const c = await reader.content(page);
  const ends = [...c.paragraphEnds].sort((a, x) => a - x);
  const pTo = ends.find((e) => e >= i) ?? c.sentences.length - 1;
  const pFrom = (ends.filter((e) => e < i).pop() ?? -1) + 1;
  const st = { what: 'sentence', times: 3, slower: false, ...(settingsNow().repeat || {}) };
  const body = el('div', { class: 'look' });
  segRow(body, 'Repeat', [['sentence', 'This sentence'], ['paragraph', pTo > pFrom ? `The paragraph (${pTo - pFrom + 1} sentences)` : 'The paragraph']], () => st.what, (v) => { st.what = v; });
  segRow(body, 'How many times', [[2, '2'], [3, '3'], [5, '5'], [10, '10'], [0, 'Until I stop']], () => st.times, (v) => { st.times = v; });
  segRow(body, 'Each time', [[false, 'Same speed'], [true, 'A little slower']], () => st.slower, (v) => { st.slower = v; });
  const v = await sheet({ title: 'Repeat', text: 'Good for learning a language, a speech or a hard passage.', body, items: [{ label: 'Start repeating', value: 'go' }] });
  if (v !== 'go') return;
  saveSettings({ repeat: st });
  const [from, to] = st.what === 'paragraph' ? [pFrom, pTo] : [i, i];
  reader.repeat(page, from, to, st.times || Infinity, st.slower);
}

reader.addEventListener('loop', () => {
  const L = reader.loop;
  $('#loop-pill').hidden = !L;
  if (!L) return;
  $('#undo-jump').hidden = true;
  $('#loop-text').textContent = `Repeating · ${L.times === Infinity ? `time ${L.round}` : `${L.round} of ${L.times}`}${L.factor < 1 ? ` · ${speedLabel(Math.round(reader.playRate() * 100) / 100)}` : ''}`;
});
$('#loop-pill').addEventListener('click', () => { reader.stopRepeat(); notice('Stopped repeating'); });

// ---------------- Translate ----------------

/** The language to translate into: the one chosen, else the phone's language, else English or Spanish. */
function translateTo(b) {
  const chosen = settingsNow().translateTo;
  const from = b?.lang || 'en';
  if (chosen && chosen !== from) return chosen;
  const phone = (navigator.language || 'en').slice(0, 2).toLowerCase();
  if (phone !== from && LANGS[phone]) return phone;
  return from === 'en' ? 'es' : 'en';
}

async function translateMenu(b, text) {
  const from = b.lang || 'en', to = translateTo(b);
  busy(`Translating into ${langName(to)}…`, null, Math.min(20, 2 + text.length / 400));
  let out;
  try { out = await translateText(text, from, to); } catch (e) {
    busy(null);
    return toast(navigator.onLine === false ? 'Translating needs an internet connection.' : `Couldn’t translate. ${e.message || ''}`);
  }
  busy(null);
  const v = await sheet({
    title: out,
    text: `${langName(to)} · from “${text.length > 140 ? text.slice(0, 138) + '…' : text}”. Translated by MyMemory, a free service (the sentence is sent to it).`,
    items: [
      { label: 'Hear it', sub: `In a ${langName(to)} voice from your phone`, value: 'hear' },
      { label: 'Copy', value: 'copy' },
      { label: 'Translate into another language…', sub: `Now ${langName(to)}`, value: 'lang' },
    ],
    closeLabel: 'Done',
  });
  if (v === 'hear' && window.speechSynthesis) {
    const u = new SpeechSynthesisUtterance(out);
    u.lang = to;
    const voice = speechSynthesis.getVoices().find((x) => x.lang?.toLowerCase().startsWith(to));
    if (voice) u.voice = voice;
    if (reader.playing) reader.pause();
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } else if (v === 'copy') {
    try { await navigator.clipboard.writeText(out); notice('Copied'); } catch { toast('Couldn’t copy on this phone.'); }
  } else if (v === 'lang') {
    const code = await sheet({ title: 'Translate into', items: Object.entries(LANGS).filter(([c]) => c !== from).map(([c, n]) => ({ label: n, value: c, check: c === to })) });
    if (code) { saveSettings({ translateTo: code }); translateMenu(b, text); }
  }
}

// ---------------- Learning a language ----------------
// Each sentence in the book's language, then its translation in a voice of that language (or the
// other way round), with the translation shown under each sentence.

async function bilingualMenu() {
  const b = reader.book;
  if (!b) return;
  const from = b.lang || 'en';
  const st = { to: translateTo(b), order: 'after', speak: true, ...(b.bilingual || {}), on: true };
  const body = el('div', { class: 'look' });
  segRow(body, 'Order', [['after', `${langName(from)} first`], ['before', `${langName(st.to)} first`]], () => st.order, (v) => { st.order = v; });
  segRow(body, 'The translation', [[true, 'Read out and shown'], [false, 'Shown only']], () => st.speak, (v) => { st.speak = v; });
  const dev = await isOnDevice(from, st.to);
  const { used, limit } = translateUsage();
  const where = dev ? 'Translated on this device.'
    : `Translated by MyMemory, a free online service: ${Math.max(0, limit - used).toLocaleString()} of ${limit.toLocaleString()} characters left today (a page is about 1,800). Pages already translated are kept, so listening again is free.`;
  const neural = reader.mode() === 'neural';
  const voiceNote = neural && st.speak ? (voicesIn(st.to).length ? ` The translation is read by a ${langName(st.to)} natural voice (it downloads once).` : ` There’s no natural ${langName(st.to)} voice, so choose the iPhone voice for this book to hear it.`) : '';
  const v = await sheet({
    title: 'Learn a language',
    text: `Each sentence, then its translation into ${langName(st.to)}. Pairs well with Repeat (press and hold a sentence) and the word list. ${where}${voiceNote}`,
    body,
    items: [
      { label: b.bilingual?.on ? 'Save' : 'Start', value: 'go' },
      { label: `Translate into: ${langName(st.to)}…`, value: 'lang' },
      !dev && !settingsNow().translateEmail ? { label: 'Allow more translations a day…', sub: `${DAILY_WITH_EMAIL.toLocaleString()} instead of ${DAILY_FREE.toLocaleString()} characters, with your email address`, value: 'email' } : null,
      b.bilingual?.on ? { label: 'Turn off', danger: true, value: 'off' } : null,
    ],
  });
  if (!v || reader.book !== b) return;
  if (v === 'lang') {
    const code = await sheet({ title: 'Translate into', items: Object.entries(LANGS).filter(([c]) => c !== from).map(([c, n]) => ({ label: n, sub: voicesIn(c).length ? 'Natural voice available' : null, value: c, check: c === st.to })) });
    if (code) { saveSettings({ translateTo: code }); b.bilingual = { ...st, to: code, on: !!b.bilingual?.on }; reader.savePosition(); }
    return bilingualMenu();
  }
  if (v === 'email') {
    const e = await sheet({ title: 'Your email address', text: 'MyMemory allows 10 times more translation a day when apps send an email address with it. It’s only sent to MyMemory, with each translation.', input: 'name@example.com', inputType: 'email', okLabel: 'Save' });
    if (e && /\S+@\S+\.\S+/.test(e)) saveSettings({ translateEmail: e.trim() });
    return bilingualMenu();
  }
  b.bilingual = v === 'off' ? { ...st, on: false } : st;
  reader.savePosition();
  await reader.refreshExtraVoice();
  renderReader(true);
  if (v === 'go') notice(st.speak ? `Each sentence, then ${langName(st.to)}. Press play.` : `${langName(st.to)} is shown under each sentence.`, 3500);
}

// ---------------- A voice for each character ----------------
// Who says each quote is worked out from the text ("said Elizabeth", whose turn it is). Each main
// character gets their own voice from one voice with many speakers in it, picked to suit men and
// women; with the iPhone voice, the phone's other voices are used.

const CAST_LINE = 'Well, I suppose that is perfectly true.';

/** The book's people and whether each is a man or a woman (worked out once). */
async function castPeople(b) {
  if (!b.names || b.namesPages !== b.pageCount) {
    busy('Finding the characters…', 0);
    const list = await findNames(b.pageCount, (i) => books.pageText(b, i, false), (f) => busy('Finding the characters…', f * 0.6), () => reader.book !== b);
    if (!list) { busy(null); return false; }
    b.names = list;
    b.namesPages = b.pageCount;
  }
  b.cast ||= {};
  if (!b.cast.gender) {
    busy('Finding the characters…', 0.6);
    const top = b.names.slice(0, 24).map((x) => x.name);
    b.cast.gender = await guessGenders(top, b.pageCount, (i) => books.pageText(b, i, false), (f) => busy('Finding the characters…', 0.6 + f * 0.4));
  }
  busy(null);
  await books.saveBook(b);
  return b.names.length > 0;
}

/** Sorts the speakers of the character voice into higher and lower voices, by listening to each once. */
async function sortCastVoices() {
  if (settingsNow().castPools) return true;
  busy('Downloading the character voices…', 0);
  const poll = setInterval(() => { const l = reader.loading; if (l) busy(l.f < 1 ? 'Downloading the character voices…' : 'Setting up the character voices…', l.f * 0.6); }, 300);
  try { await reader.ensureDialogueVoice(); } catch (e) { clearInterval(poll); busy(null); toast(`Couldn’t download the character voices. ${e.message || ''}`); return false; }
  clearInterval(poll);
  const f = [], m = [];
  const sids = Array.from({ length: 30 }, (_, k) => Math.round((k * (CAST_VOICE.speakers - 1)) / 29));
  for (let k = 0; k < sids.length; k++) {
    busy('Choosing voices for men and women…', 0.6 + (0.4 * k) / sids.length);
    try {
      const out = await reader.tts2.speak(CAST_LINE, 1, sids[k]);
      const hz = pitchOf(out.pcm, out.sampleRate);
      if (hz >= 165) f.push(sids[k]); else if (hz && hz <= 150) m.push(sids[k]);
    } catch { break; }
  }
  busy(null);
  saveSettings({ castPools: { f, m } });
  return true;
}

/** Gives each main character a different voice that suits them. */
function assignCast(b) {
  const pools = settingsNow().castPools || { f: [], m: [] };
  const used = new Set();
  b.cast.people ||= {};
  for (const { name } of b.names.slice(0, 16)) {
    if (b.cast.people[name] != null) { used.add(b.cast.people[name]); continue; }
    const g = b.cast.gender?.[name];
    const pool = (g && pools[g]?.length ? pools[g] : [...pools.f, ...pools.m]);
    const pick = pool.find((x) => !used.has(x)) ?? pool[used.size % Math.max(1, pool.length)];
    if (pick != null) { b.cast.people[name] = pick; used.add(pick); }
  }
  // Someone the book doesn't name: a voice nobody else has.
  b.cast.other = [...pools.f, ...pools.m].find((x) => !used.has(x)) ?? b.cast.other;
}

async function castMenu() {
  const b = reader.book;
  if (!b) return;
  if ((b.lang || 'en') !== 'en' && reader.mode() === 'neural') return toast('Character voices are for books in English for now. With the iPhone voice they work in any language.');
  if (!b.cast?.on) {
    const neural = reader.mode() === 'neural';
    const go = await sheet({
      title: 'A voice for each character',
      text: `Pocket Reader works out who says each line (“said Elizabeth”, or whose turn it is) and gives each main character their own voice${neural ? `. The character voices download once (about ${CAST_VOICE.size} MB) and use a little more of the phone’s memory` : ', from your iPhone’s voices'}. It’s a good guess, not perfect: you can change anyone’s voice.`,
      items: [{ label: 'Turn on', value: 'on' }],
    });
    if (go !== 'on' || reader.book !== b) return;
    if (!(await castPeople(b))) return toast('No characters found that come up often in this book.');
    b.cast.on = true;
    b.cast.v = (b.cast.v || 0) + 1;
    await reader.refreshExtraVoice();
    if (reader.mode() === 'neural' && !(await sortCastVoices())) { b.cast.on = false; await reader.refreshExtraVoice(); return; }
    assignCast(b);
    reader.savePosition();
    await reader.refreshExtraVoice();
  }
  const g = (n) => ({ f: 'woman', m: 'man' }[b.cast.gender?.[n]] || 'not sure');
  const people = b.names.slice(0, 16);
  const v = await sheet({
    title: 'Character voices',
    text: 'Tap a character to hear their voice or give them another one.',
    items: [
      ...people.map((x) => ({ label: x.name, sub: `${g(x.name)} · ${x.count} mentions · ${reader.mode() === 'neural' ? `voice ${(b.cast.people?.[x.name] ?? reader.castSid(x.name)) + 1}` : reader.castSystemVoice(x.name).voice?.name || 'iPhone voice'}`, value: 'p:' + x.name })),
      { label: 'Turn off character voices', danger: true, value: 'off' },
    ],
    closeLabel: 'Done',
  });
  if (!v || reader.book !== b) return;
  if (v === 'off') { b.cast.on = false; reader.savePosition(); await reader.refreshExtraVoice(); return notice('One voice for everyone again'); }
  const name = v.slice(2);
  const pick = await sheet({
    title: name,
    items: [
      { label: 'Hear their voice', value: 'hear' },
      { label: 'Try another voice', value: 'next' },
      { label: 'A woman’s voice', value: 'f', check: b.cast.gender?.[name] === 'f' },
      { label: 'A man’s voice', value: 'm', check: b.cast.gender?.[name] === 'm' },
    ],
  });
  if (!pick) return castMenu();
  if (pick === 'hear') await hearCast(name);
  else if (reader.mode() !== 'neural') {
    // The iPhone voice: the next of the phone's voices.
    if (pick === 'f' || pick === 'm') { b.cast.gender = { ...b.cast.gender, [name]: pick }; if (b.cast.sys) delete b.cast.sys[name]; }
    else {
      const all = (speechSynthesis?.getVoices() || []).filter((x) => x.lang.startsWith(b.lang || 'en') && x.voiceURI !== reader.systemVoice()?.voiceURI);
      const cur = reader.castSystemVoice(name).voice;
      const i = all.findIndex((x) => x.voiceURI === cur?.voiceURI);
      if (all.length) b.cast.sys = { ...b.cast.sys, [name]: all[(i + 1) % all.length].voiceURI };
    }
    reader.savePosition();
    await hearCast(name);
  } else {
    const pools = settingsNow().castPools || { f: [], m: [] };
    if (pick === 'f' || pick === 'm') b.cast.gender = { ...b.cast.gender, [name]: pick };
    const gender = b.cast.gender?.[name];
    const pool = gender && pools[gender]?.length ? pools[gender] : [...pools.f, ...pools.m];
    const cur = b.cast.people?.[name];
    const i = pool.indexOf(cur);
    b.cast.people = { ...b.cast.people, [name]: pool.length ? pool[(i + 1) % pool.length] : cur };
    b.cast.v = (b.cast.v || 0) + 1;
    reader.savePosition();
    await reader.refreshExtraVoice();
    await hearCast(name);
  }
  return castMenu();
}

async function hearCast(name) {
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  const line = `Hello, I'm ${name}.`;
  if (reader.mode() === 'neural') {
    busy('Saying it…', null, 3);
    try {
      await reader.ensureDialogueVoice();
      const out = await reader.tts2.speak(line, 1, reader.castSid(name));
      busy(null);
      const a = new Audio(wavURL(out.pcm, out.sampleRate));
      await a.play();
      await new Promise((r) => { a.onended = r; setTimeout(r, 6000); });
    } catch (e) { busy(null); toast(`Couldn’t play it. ${e.message || ''}`); }
  } else if (window.speechSynthesis) {
    const { voice, pitch } = reader.castSystemVoice(name);
    const u = new SpeechSynthesisUtterance(line);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.pitch = pitch;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    await new Promise((r) => { u.onend = r; setTimeout(r, 5000); });
  }
}

// ---------------- People and places ----------------

async function namesMenu() {
  const b = reader.book;
  if (!b) return;
  if (!b.names || b.namesPages !== b.pageCount) {
    let stop = false;
    busy('Finding names…', 0);
    const list = await findNames(b.pageCount, (i) => books.pageText(b, i, false),
      (f) => busy('Finding names…', f), () => stop || reader.book !== b);
    busy(null);
    if (!list) return;
    b.names = list;
    b.namesPages = b.pageCount;
    await books.saveBook(b);
  }
  if (!b.names.length) return toast('No names found that come up often. (Pages that are only a picture are included once they’ve been read.)');
  const v = await sheet({
    title: 'People and places',
    text: 'Names that come up most in this book. Tap one to find it.',
    items: b.names.map((x, i) => ({ label: x.name, sub: `${x.count} mentions · first on page ${x.page + 1}`, value: i + 1 })),
    closeLabel: 'Done',
  });
  if (v) nameMenu(b.names[v - 1]);
}

async function nameMenu(x) {
  const fixes = pronunciationFixes();
  const fix = fixes.find((f) => f.from.toLowerCase() === x.name.toLowerCase());
  const v = await sheet({
    title: x.name,
    text: `${x.count} mentions, first on page ${x.page + 1}.`,
    items: [
      { label: 'Go to the first mention', value: 'first' },
      { label: 'Next mention after here', value: 'next' },
      { label: 'Hear how it’s said', value: 'hear' },
      { label: fix ? `Said as “${fix.to}”: change…` : 'Fix how it’s said…', value: 'fix' },
    ],
    closeLabel: 'Back',
  });
  if (v === 'first') return findMention(x.name, 0, -1);
  if (v === 'next') return findMention(x.name, reader.page, reader.sentence);
  if (v === 'hear') { await hearWord(fix?.to || x.name); return nameMenu(x); }
  if (v === 'fix') {
    const to = await sheet({ title: `How to say “${x.name}”`, text: 'Spell it the way it sounds. Hyphens help: Kwee-kweg.', input: 'How it sounds', inputValue: fix?.to || '', okLabel: 'Save' });
    if (!to?.trim()) return nameMenu(x);
    await savePronunciations([...fixes.filter((f) => f !== fix), { from: x.name, to: to.trim() }]);
    return nameMenu(x);
  }
  if (v === null) return namesMenu();
}

/** Goes to the first place `name` comes up after (page, sentence). */
async function findMention(name, page, sentence) {
  const b = reader.book;
  const re = new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u');
  busy('Looking…', 0);
  try {
    for (let p = page; p < b.pageCount; p++) {
      if ((p - page) % 5 === 0) busy('Looking…', (p - page) / Math.max(1, b.pageCount - page));
      const text = await books.pageText(b, p, false).catch(() => '');
      if (!text) continue;
      const c = pageContent(text);
      for (let i = p === page ? sentence + 1 : 0; i < c.sentences.length; i++) {
        if (re.test(text.slice(c.sentences[i].start, c.sentences[i].end))) { busy(null); return reader.goTo(p, i); }
      }
    }
  } finally { busy(null); }
  toast(`No more mentions of ${name} after here.`);
}

// ---------------- Search in a book ----------------

// Lower case without accents, one character for one, so places found line up with the real text.
const fold = (t) => t.toLowerCase().replace(/[^\x00-\x7f]/g, (c) => c.normalize('NFD')[0] || c);
let lastSearch = '';
let searchRun = 0;

function searchBook() {
  const b = reader.book;
  if (!b) return;
  const field = el('input', { type: 'search', placeholder: 'Words to find', enterkeyhint: 'search', autocapitalize: 'off' });
  field.value = lastSearch;
  const note = el('p', { class: 'search-note' });
  const list = el('div', { class: 'search-results' });
  const form = el('form', { class: 'search-form' }, field);
  const body = el('div', {}, form, note, list);
  form.addEventListener('submit', (e) => { e.preventDefault(); field.blur(); run(); });

  async function run() {
    const q = fold(field.value.trim().replace(/\s+/g, ' '));
    lastSearch = field.value.trim();
    const n = ++searchRun;
    list.replaceChildren();
    if (q.length < 2) { note.textContent = 'Type at least two letters.'; return; }
    let found = 0;
    let skipped = 0;
    for (let i = 0; i < b.pageCount && found < 300; i++) {
      if (n !== searchRun || $('#sheet').hidden) return;
      if (i % 10 === 0) note.textContent = `Searching… page ${i + 1} of ${b.pageCount}`;
      const text = await books.pageText(b, i, false).catch(() => '');
      if (!text) { skipped++; continue; }
      const flat = fold(text.replace(/\s/g, ' '));
      let at = flat.indexOf(q);
      if (at < 0) continue;
      const c = pageContent(text);
      while (at >= 0 && found < 300) {
        const si = Math.max(0, c.sentences.findIndex((s) => at < s.end));
        // A little before and after, starting and ending on whole words.
        let from = Math.max(0, at - 50), to = Math.min(text.length, at + q.length + 70);
        if (from > 0) { const sp = text.indexOf(' ', from); if (sp >= 0 && sp < at) from = sp + 1; }
        if (to < text.length) { const sp = text.lastIndexOf(' ', to); if (sp > at + q.length) to = sp; }
        const clean = (t) => t.replace(/\s+/g, ' ');
        const row = el('button', { class: 'item search-hit' },
          el('span', {},
            el('span', { class: 'sub' }, `Page ${i + 1}`),
            (from > 0 ? '…' : '') + clean(text.slice(from, at)), el('b', {}, clean(text.slice(at, at + q.length))),
            clean(text.slice(at + q.length, to)) + (to < text.length ? '…' : '')));
        const page = i;
        row.addEventListener('click', () => { closeSheet(null); reader.goTo(page, si); });
        list.append(row);
        found++;
        at = flat.indexOf(q, at + q.length);
      }
    }
    if (n !== searchRun) return;
    note.textContent = (found ? `${found >= 300 ? 'The first 300' : found} place${found === 1 ? '' : 's'} found.` : 'Not found in this book.')
      + (skipped && b.kind !== 'text' ? ` Pages that are only a picture are searched once they’ve been read.` : '');
  }

  sheet({ title: `Search “${b.title}”`, body, closeLabel: 'Close' });
  setTimeout(() => field.focus(), 50);
  if (lastSearch) run();
}

/** A row of choices for a settings sheet: tapping one applies it straight away. */
function segRow(body, label, options, current, pick) {
  const btns = options.map(([value, text]) => {
    const b = el('button', { class: 'seg-btn' + (value === current() ? ' on' : ''), 'data-v': String(value) }, text);
    b.addEventListener('click', () => {
      pick(value);
      for (const x of btns) x.classList.toggle('on', x.dataset.v === String(current()));
      if (reader.book) highlight(true);
    });
    return b;
  });
  body.append(el('div', { class: 'look-row' }, el('div', { class: 'look-label' }, label), el('div', { class: 'seg' }, ...btns)));
}

/** Listening options: changes to how the audio is made, and bedtime mode. */
async function listeningMenu() {
  const body = el('div', { class: 'look' });
  const AUDIO = ['voiceBoost', 'shortPauses', 'chapterChime', 'skipClutter', 'textbook'];
  const audioNow = () => JSON.stringify(AUDIO.map((k) => (k === 'textbook' ? settingsNow()[k] || 'auto' : !!settingsNow()[k])));
  const before = audioNow();
  const onOff = [[true, 'On'], [false, 'Off']];
  const flag = (k) => () => !!settingsNow()[k];
  const setFlag = (k) => (v) => saveSettings({ [k]: v });
  segRow(body, 'iPhone voice while audio is made · reads at once, then the natural voice takes over', onOff, () => settingsNow().bridge !== false, (v) => { saveSettings({ bridge: v }); if (!v) { reader.stopBridge(); reader.emit(); } });
  segRow(body, 'Voice boost · clearer speech in the car, on a train or over noise', onOff, flag('voiceBoost'), setFlag('voiceBoost'));
  segRow(body, 'Shorter pauses · less silence between sentences (about 10% quicker)', onOff, flag('shortPauses'), setFlag('shortPauses'));
  segRow(body, 'Chapter titles · a soft chime and the title at each new chapter', onOff, flag('chapterChime'), setFlag('chapterChime'));
  segRow(body, 'Skip the clutter · leave out citations like [12] or (Smith, 2019), footnote numbers, web links and figure captions', onOff, flag('skipClutter'), setFlag('skipClutter'));
  segRow(body, 'Textbook mode · equations, tables and code read the way a person says them (“x squared plus 2”). Auto reads maths symbols only',
    [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], () => settingsNow().textbook || 'auto', (v) => saveSettings({ textbook: v }));
  segRow(body, 'Bedtime mode · dark screen, a little slower, and the sleep timer starts by itself',
    [['off', 'Off'], ['evening', '9 pm – 6 am'], ['on', 'Always']], () => settingsNow().bedtime || 'off',
    (v) => { saveSettings({ bedtime: v }); applyLook(); reader.useRate(reader.rate); });
  segRow(body, 'Bedtime sleep timer', [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 hour']],
    () => settingsNow().bedtimeSleep || 30, (v) => saveSettings({ bedtimeSleep: v }));
  await sheet({
    title: 'Listening options',
    text: 'AirPods: taking one out pauses the book, and putting it back carries on (with Automatic Ear Detection on in Bluetooth settings).',
    body, closeLabel: 'Done',
  });
  if (audioNow() !== before && reader.book) {
    // Audio already made doesn't have the change: make it again from here on.
    const wasPlaying = reader.playing;
    await reader.clearAudio();
    if (wasPlaying) reader.play();
  }
}

/** One sheet of live controls: each tap changes the page behind it straight away. */
function lookMenu() {
  const body = el('div', { class: 'look' });
  const row = (...a) => segRow(body, ...a);
  row('Theme', [['auto', 'Auto'], ['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark'], ['black', 'Black']],
    () => look.theme, (v) => saveLook({ theme: v }));
  row('Font', [['serif', 'Serif'], ['sans', 'Sans'], ['dyslexic', 'Dyslexic']], () => look.font, (v) => saveLook({ font: v }));
  const sizeLabel = el('span', { class: 'seg-value' }, `${look.size}`);
  const size = (d) => { saveLook({ size: Math.max(14, Math.min(36, look.size + d)) }); sizeLabel.textContent = `${look.size}`; highlight(true); };
  body.append(el('div', { class: 'look-row' }, el('div', { class: 'look-label' }, 'Text size'),
    el('div', { class: 'seg' },
      el('button', { class: 'seg-btn', 'aria-label': 'Smaller', onclick: () => size(-2) }, 'A−'), sizeLabel,
      el('button', { class: 'seg-btn big', 'aria-label': 'Larger', onclick: () => size(2) }, 'A+'))));
  row('Line spacing', [['tight', 'Tight'], ['normal', 'Normal'], ['roomy', 'Roomy']], () => look.spacing, (v) => saveLook({ spacing: v }));
  const onOff = [[true, 'On'], [false, 'Off']];
  row('Focus mode · fade all but the sentence being read', onOff, () => look.focus, (v) => saveLook({ focus: v }));
  row('Word by word · highlight the word being said', onOff, () => wordsOn(), (v) => { saveSettings({ wordHighlight: v }); if (!v) $('#page-text .w.now')?.classList.remove('now'); });
  row('Smart rewind · go back a little after a long pause', onOff, () => settingsNow().smartRewind !== false, (v) => saveSettings({ smartRewind: v }));
  return sheet({ title: 'Text and theme', body, closeLabel: 'Done' });
}

// ---------------- Settings ----------------

const SKIP_MODES = {
  time: { label: 'Back and ahead 15 seconds' },
  sentence: { label: 'Back and ahead a sentence' },
  chapter: { label: 'Previous and next chapter' },
  bookmark: { label: 'Bookmark hands-free', sub: 'Next (double-tap on AirPods) bookmarks the spot with a chime; back goes back a sentence' },
};

// Hands-free bookmarks: a soft chime so you know it worked without looking.
let chimeAudio = null;
function playChime() {
  try {
    if (!chimeAudio) {
      chimeAudio = new Audio(wavURL(chime(22050), 22050));
      chimeAudio.setAttribute('playsinline', '');
    }
    chimeAudio.volume = 0.6;
    chimeAudio.currentTime = 0;
    chimeAudio.play().catch(() => {});
  } catch {}
}
reader.addEventListener('remote-bookmark', () => {
  const b = reader.book;
  if (!b) return;
  const c = reader.contents.get(reader.page);
  const text = c ? sentenceText(c, reader.sentence) : '';
  const m = markAt(reader.page, reader.sentence);
  if (m?.bookmark) { playChime(); return notice('Already bookmarked'); }
  const mark = m || { id: db.newId(), page: reader.page, sentence: reader.sentence, text: text.slice(0, 400), bookmark: false, highlight: false, note: '', created: Date.now() };
  mark.bookmark = true;
  mark.handsFree = true;
  saveMark(b, mark);
  playChime();
  notice(`Bookmarked page ${reader.page + 1}`);
});

async function skipMenu() {
  const v = await sheet({
    title: 'Lock-screen and headphone buttons',
    text: 'What the skip buttons do on the lock screen, in the car and on headphones (double-tap for ahead, triple-tap for back).',
    items: Object.entries(SKIP_MODES).map(([k, m]) => ({ label: m.label, sub: m.sub, value: k, check: reader.skipMode() === k })),
  });
  if (v) reader.setSkipMode(v);
}

async function pronunciationMenu() {
  const list = pronunciationFixes();
  const v = await sheet({
    title: 'Pronunciation fixes',
    text: 'When the voice says a word wrong, tell it how to say it, spelled the way it sounds (for example Hermione → Her-my-oh-nee). The book’s text doesn’t change; audio already made is made again.',
    items: [
      { label: 'Add a word…', value: 'add' },
      ...list.map((f, i) => ({ label: `${f.from} → ${f.to}`, sub: 'Tap to change or remove', value: 'e' + i })),
    ],
    closeLabel: 'Done',
  });
  if (!v) return;
  const i = v === 'add' ? -1 : Number(v.slice(1));
  const old = list[i];
  if (old) {
    const a = await sheet({
      title: `${old.from} → ${old.to}`,
      items: [{ label: 'Hear it', value: 'hear' }, { label: 'Change…', value: 'edit' }, { label: 'Remove', danger: true, value: 'rm' }],
    });
    if (a === 'hear') { await hearWord(old.to); return pronunciationMenu(); }
    if (a === 'rm') { list.splice(i, 1); return savePronunciations(list); }
    if (a !== 'edit') return pronunciationMenu();
  }
  const from = await sheet({ title: 'The word, as written in the book', input: 'e.g. Hermione', inputValue: old?.from || '', okLabel: 'Next' });
  if (!from?.trim()) return;
  const to = await sheet({ title: `How to say “${from.trim()}”`, text: 'Spell it the way it sounds. Hyphens help: Her-my-oh-nee.', input: 'e.g. Her-my-oh-nee', inputValue: old?.to || '', okLabel: 'Save' });
  if (!to?.trim()) return;
  const fix = { from: from.trim(), to: to.trim() };
  if (old) list[i] = fix; else list.push(fix);
  await savePronunciations(list);
  const a = await sheet({ title: 'Saved', items: [{ label: `Hear “${fix.to}”`, value: 'hear' }], closeLabel: 'Done' });
  if (a === 'hear') hearWord(fix.to);
}

async function savePronunciations(list) {
  saveSettings({ pronounce: list });
  // Audio already made used the old way of saying it: make it again from here on.
  if (reader.book) {
    const wasPlaying = reader.playing;
    await reader.clearAudio();
    if (wasPlaying) reader.play();
  }
}

/** Says a word with the voice being used (system voice if none is downloaded yet). */
async function hearWord(text) {
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  try {
    if (reader.mode() === 'neural') {
      busy('Saying it…', null, 3);
      const wav = await reader.speakSample(text);
      busy(null);
      const a = new Audio(wav);
      await a.play();
      await new Promise((r) => { a.onended = r; setTimeout(r, 8000); });
      URL.revokeObjectURL(wav);
    } else if (window.speechSynthesis) {
      speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  } catch (e) {
    busy(null);
    toast('Couldn’t say it: ' + e.message);
  }
}

// ---------------- Listening stats ----------------

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  // Timers slow down with the screen locked, so the real time passed is counted (up to a minute).
  const secs = Math.min(60, (now - lastTick) / 1000);
  lastTick = now;
  if (reader.book && reader.playing && (!reader.waiting || reader.bridging)) {
    const before = stats.summary().today;
    stats.addListening(reader.book.id, secs);
    const g = goals();
    if (g.minutes && before < g.minutes * 60 && before + secs >= g.minutes * 60) {
      playChime();
      notice(`Daily goal reached: ${g.minutes} minutes 🎉`, 5000);
    }
    renderGoalRing();
  }
}, 5000);

// ---------------- Reading goals ----------------

const goals = () => ({ minutes: 20, books: 0, ...(settingsNow().goals || {}) });

/** Today's minutes against the daily goal, as a ring in the library's top bar. */
function renderGoalRing() {
  const g = goals();
  const today = stats.summary().today;
  const f = g.minutes ? Math.min(1, today / (g.minutes * 60)) : 0;
  const R = 13, C = 2 * Math.PI * R;
  const mins = Math.floor(today / 60);
  $('#goal-ring').innerHTML = `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
    <circle cx="16" cy="16" r="${R}" fill="none" stroke="var(--line)" stroke-width="3.5"/>
    ${g.minutes ? `<circle cx="16" cy="16" r="${R}" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round"
      stroke-dasharray="${(f * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 16 16)"/>` : ''}
    <text x="16" y="20" text-anchor="middle" font-size="${mins > 99 ? 8.5 : 11}" font-weight="700" fill="var(--text)">${f >= 1 ? '✓' : mins}</text></svg>`;
  $('#goal-ring').classList.toggle('done', f >= 1);
  $('#goal-ring').setAttribute('aria-label', g.minutes ? `Reading goal: ${mins} of ${g.minutes} minutes today` : `${mins} minutes today. Set a reading goal`);
}
$('#goal-ring').addEventListener('click', () => goalsMenu());

/** How the goals are going, in words, for the goals sheet and stats. */
async function goalLines() {
  const g = goals();
  const st = stats.summary();
  const lines = [];
  if (g.minutes) {
    const left = Math.max(0, g.minutes * 60 - st.today);
    lines.push(left ? `Today: ${fmtMins(st.today)} of ${g.minutes} min · ${fmtMins(left)} to go.` : `Today: ${fmtMins(st.today)} · daily goal reached.`);
    const met = st.week.filter((d) => d.secs >= g.minutes * 60).length;
    lines.push(`Goal met on ${met} of the last 7 days.`);
  }
  if (g.books) {
    const all = await books.listBooks();
    const year = new Date().getFullYear();
    const done = all.filter((b) => b.finished && new Date(b.finished).getFullYear() === year).length;
    const start = new Date(year, 0, 1).getTime(), end = new Date(year + 1, 0, 1).getTime();
    const expected = (g.books * (Date.now() - start)) / (end - start);
    const pace = done >= Math.floor(expected) ? 'on track' : `${Math.ceil(expected - done)} behind`;
    lines.push(`This year: ${done} of ${g.books} books · ${done >= g.books ? 'goal reached!' : pace}.`);
  }
  return { g, st, lines };
}

async function goalsMenu() {
  const body = el('div', { class: 'look' });
  const summary = el('p', { class: 'train-summary' });
  const refresh = async () => { summary.textContent = (await goalLines()).lines.join(' ') || 'No goals set.'; renderGoalRing(); };
  const set = (patch) => { saveSettings({ goals: { ...goals(), ...patch } }); refresh(); };
  body.append(summary);
  segRow(body, 'Minutes a day', [[0, 'Off'], [10, '10'], [15, '15'], [20, '20'], [30, '30'], [45, '45'], [60, '60'], [90, '90']], () => goals().minutes, (v) => set({ minutes: v }));
  segRow(body, 'Books a year', [[0, 'Off'], [6, '6'], [12, '12'], [24, '24'], [36, '36'], [52, '52']], () => goals().books, (v) => set({ books: v }));
  await refresh();
  const v = await sheet({ title: 'Reading goals', text: 'A little every day adds up. The ring in the top bar fills as you listen.', body, items: [{ label: 'Listening stats', value: 'stats' }], closeLabel: 'Done' });
  if (v === 'stats') openStats();
}

const fmtMins = (secs) => {
  const m = Math.round(secs / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
};

async function openStats() {
  const from = document.querySelector('.screen:not([hidden])')?.id || 'library';
  const st = stats.summary();
  const all = await books.listBooks();
  const box = $('#stats-body');
  const max = Math.max(...st.week.map((d) => d.secs), 60);
  const tile = (value, label) => el('div', { class: 'stat-tile' }, el('div', { class: 'stat-value' }, value), el('div', { class: 'stat-label' }, label));
  const days = st.week.map((d, i) => el('div', { class: 'day' + (i === 6 ? ' today' : '') },
    el('div', { class: 'day-bar-wrap' }, el('div', { class: 'day-bar', style: `height:${Math.max(d.secs ? 4 : 0, Math.round((d.secs / max) * 100))}%` })),
    el('div', { class: 'day-mins' }, d.secs >= 60 ? String(Math.round(d.secs / 60)) : ''),
    el('div', { class: 'day-name' }, i === 6 ? 'Today' : d.date.toLocaleDateString(undefined, { weekday: 'short' }))));
  // When each book will be finished at this pace.
  const done = all.filter((b) => b.finished).sort((a, b) => b.finished - a.finished);
  const yearDone = done.filter((b) => new Date(b.finished).getFullYear() === new Date().getFullYear()).length;
  const reading = all.filter((b) => st.books[b.id] && b.pageCount > 1 && !b.finished).sort((a, b) => (b.opened || 0) - (a.opened || 0)).slice(0, 5);
  const finish = reading.map((b) => {
    const pct = Math.round((b.page / Math.max(1, b.pageCount - 1)) * 100);
    let when = 'Listen a little each day to see when you’ll finish.';
    const left = reader.book?.id === b.id ? reader.secondsLeft() : (b.pageCount - b.page) * 1800 / reader.charsPerSecond / (b.rate || reader.rate);
    if (st.perDay >= 60 && left > 0) {
      const daysLeft = Math.ceil(left / st.perDay);
      const d = new Date(Date.now() + daysLeft * 86400000);
      when = daysLeft <= 1 ? 'You could finish it today.' :
        `At your pace (${fmtMins(st.perDay)} a day), you’ll finish around ${d.toLocaleDateString(undefined, { weekday: daysLeft < 7 ? 'long' : undefined, month: 'long', day: 'numeric' })}.`;
    }
    return el('li', { class: 'finish' },
      el('div', { class: 'finish-title' }, b.title),
      el('div', { class: 'progress' }, el('div', { style: `width:${pct}%` })),
      el('div', { class: 'muted small' }, `${pct}% · ${fmtMins(st.books[b.id])} listened · ${fmtTime(left)} left`),
      el('div', { class: 'small' }, when));
  });
  const gl = await goalLines();
  const g = gl.g;
  const bar = (f) => el('div', { class: 'progress' }, el('div', { style: `width:${Math.round(Math.min(1, f) * 100)}%` }));
  const goalBox = el('div', { class: 'goal-box' },
    g.minutes ? bar(st.today / (g.minutes * 60)) : null,
    g.books ? bar(yearDone / g.books) : null,
    el('p', { class: 'small' }, gl.lines.join(' ') || 'Set a daily or yearly goal to keep going.'),
    el('button', { class: 'seg-btn', onclick: () => goalsMenu().then(() => openStats()) }, g.minutes || g.books ? 'Change goals' : 'Set a goal'));
  box.replaceChildren(
    el('h3', { class: 'section-title' }, 'Goals'),
    goalBox,
    el('div', { class: 'stat-tiles' },
      tile(fmtMins(st.today), 'Today'),
      tile(fmtMins(st.weekSecs), 'Last 7 days'),
      tile(`${st.streak} ${st.streak === 1 ? 'day' : 'days'}`, 'Streak')),
    el('h3', { class: 'section-title' }, 'Minutes each day'),
    el('div', { class: 'week' }, days),
    el('p', { class: 'muted small center' }, `${fmtMins(st.total)} listened in all.${st.streak ? '' : ' Listen a minute or more each day to build a streak.'}`),
    reading.length ? el('h3', { class: 'section-title' }, 'Finishing your books') : null,
    reading.length ? el('ul', { class: 'finish-list' }, finish) : null,
    done.length ? el('h3', { class: 'section-title' }, `Finished · ${yearDone} this year`) : null,
    done.length ? el('ul', { class: 'finish-list' }, done.slice(0, 20).map((b) => el('li', { class: 'finish' },
      el('div', { class: 'finish-title' }, b.title),
      el('div', { class: 'muted small' }, `${new Date(b.finished).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}${st.books[b.id] ? ` · ${fmtMins(st.books[b.id])} listened` : ''}`)))) : null,
  );
  $('#stats-back').onclick = () => { show(from); if (from === 'reader') renderReader(true); };
  show('stats');
}

// ---------------- Car mode ----------------

function openCar() {
  show('car');
  renderCar();
  reader.requestWakeLock(); // the screen stays on while driving
}
function closeCar() {
  if (!reader.prepareTarget && !reader.buildTarget) reader.releaseWakeLock();
  show('reader');
  renderReader(true);
}
function renderCar() {
  if ($('#car').hidden || !reader.book) return;
  const b = reader.book;
  const ci = chapterAt(b, reader.page);
  $('#car-title').textContent = b.title;
  $('#car-chapter').textContent = ci >= 0 ? b.chapters[ci].title : `Page ${reader.page + 1} of ${b.pageCount}`;
  const active = reader.playing || reader.buildTarget;
  const want = active ? 'pause' : 'play';
  if ($('#car-play').dataset.state !== want) { $('#car-play').innerHTML = icon(want, 72); $('#car-play').dataset.state = want; }
  $('#car-play').setAttribute('aria-label', active ? 'Pause' : 'Play');
  renderProgress();
  const hasCh = !!b.chapters?.length;
  $('#car-prev-ch').disabled = !hasCh;
  $('#car-next-ch').disabled = !hasCh;
}
reader.addEventListener('change', renderCar);
$('#car-close').addEventListener('click', closeCar);
$('#car-play').addEventListener('click', onPlayTap);
$('#car-back').addEventListener('click', () => reader.skip(-15));
$('#car-ahead').addEventListener('click', () => reader.skip(15));
$('#car-prev-ch').addEventListener('click', () => reader.jumpChapter(-1));
$('#car-next-ch').addEventListener('click', () => reader.jumpChapter(1));
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#car').hidden) reader.requestWakeLock(); });

// ---------------- Backup ----------------

async function backupLibrary() {
  busy('Making the backup…', 0);
  let made;
  try {
    made = await makeBackup((f) => busy('Making the backup…', f));
  } catch (e) {
    busy(null);
    return toast('Couldn’t make the backup: ' + e.message);
  }
  busy(null);
  const file = new File([made.blob], made.name, { type: 'application/zip' });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const save = () => {
    const u = URL.createObjectURL(made.blob);
    const a = el('a', { href: u, download: made.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  };
  await sheet({
    title: 'Backup ready',
    text: `${made.books} ${made.books === 1 ? 'book' : 'books'}, ${(made.blob.size / 1e6).toFixed(1)} MB. Save it in Files (or iCloud Drive) so you can restore it on any phone. Audio isn’t included: it’s made again when you listen.`,
    items: [
      canShare ? { label: 'Save or share the file…', value: 'share', onTap: () => navigator.share({ files: [file], title: made.name }).catch(() => {}) } : null,
      { label: canShare ? 'Download it instead' : 'Download the file', value: 'dl', onTap: save },
    ],
    closeLabel: 'Done',
  });
}

async function shareQuote(b, text) {
  const blob = await quoteCard({ text, title: b.title, author: b.author, font: look.font });
  if (!blob) return toast('Couldn’t make the picture on this phone.');
  const u = URL.createObjectURL(blob);
  const preview = el('img', { src: u, class: 'quote-preview', alt: 'Quote card' });
  await offerFile(blob, `${b.title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 40).trim() || 'Quote'} - quote.png`, 'Quote card', '', preview);
  URL.revokeObjectURL(u);
}

/** Offers a made file: share it (Files, Notes, Mail…) or download it. Both need to start from a tap. */
function offerFile(blob, name, title, text, body = null) {
  const file = new File([blob], name, { type: blob.type });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const save = () => {
    const u = URL.createObjectURL(blob);
    const a = el('a', { href: u, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  };
  return sheet({
    title, text, body,
    items: [
      canShare ? { label: 'Save or share the file…', value: 'share', onTap: () => navigator.share({ files: [file], title: name }).catch(() => {}) } : null,
      { label: canShare ? 'Download it instead' : 'Download the file', value: 'dl', onTap: save },
    ],
    closeLabel: 'Done',
  });
}

/** Highlights, notes and bookmarks as Markdown: one book, or every book that has some (`list` null). */
function marksMarkdown(list) {
  const out = [];
  const many = list.length > 1;
  if (many) out.push('# Highlights and notes', '', `From Pocket Reader, ${new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}.`, '');
  const h = many ? '##' : '#';
  for (const b of list) {
    const marks = [...(b.marks || [])].sort((x, y) => x.page - y.page || x.sentence - y.sentence);
    out.push(`${h} ${b.title}`);
    if (b.author) out.push('', `*${b.author}*`);
    out.push('');
    let chapter = null;
    for (const m of marks) {
      const ci = chapterAt(b, m.page);
      const title = ci >= 0 ? b.chapters[ci].title : null;
      if (title && title !== chapter) { out.push(`${h}# ${title}`, ''); chapter = title; }
      out.push(...m.text.trim().split(/\n+/).map((line) => `> ${line}`), '');
      if (m.note) out.push(m.note.trim(), '');
      const kinds = [m.highlight && 'Highlight', m.bookmark && 'Bookmark', m.note && 'Note'].filter(Boolean).join(', ');
      out.push(`<sub>Page ${m.page + 1} · ${kinds}${m.created ? ` · ${new Date(m.created).toLocaleDateString()}` : ''}</sub>`, '');
    }
  }
  return out.join('\n');
}

async function shareMarks(list) {
  if (!list) list = (await books.listBooks()).filter((b) => b.marks?.length);
  list = list.filter((b) => b.marks?.length);
  if (!list.length) return toast('No highlights or notes yet. Press and hold a sentence while reading to add one.');
  const count = list.reduce((n, b) => n + b.marks.length, 0);
  const safe = (t) => t.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Book';
  const name = list.length === 1 ? `${safe(list[0].title)} - notes.md` : 'Pocket Reader - highlights and notes.md';
  const blob = new Blob([marksMarkdown(list)], { type: 'text/markdown' });
  await offerFile(blob, name, 'Highlights and notes',
    `${count} from ${list.length === 1 ? `“${list[0].title}”` : `${list.length} books`}, as a Markdown file. Notes, Obsidian, Notion and email can all open it.`);
}

$('#pick-backup').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let data;
  try { data = await readBackup(f); } catch (err) { return toast(err.message); }
  const when = new Date(data.info.created).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const v = await sheet({
    title: 'Restore this backup?',
    text: `Made ${when}, with ${data.info.books.length} ${data.info.books.length === 1 ? 'book' : 'books'}. Books you already have are kept (their bookmarks and notes from the backup are added). Settings are set as they were in the backup.`,
    items: [{ label: 'Restore', value: 'go' }],
  });
  if (v !== 'go') return;
  busy('Restoring…', 0);
  try {
    const r = await restore(data, (x) => busy('Restoring…', x));
    busy(null);
    await renderLibrary();
    toast(`Restored. ${r.added} ${r.added === 1 ? 'book' : 'books'} added${r.merged ? `, ${r.merged} already here` : ''}.`);
  } catch (err) {
    busy(null);
    toast('Couldn’t restore: ' + err.message);
  }
});

async function prepareMenu() {
  const b = reader.book;
  const S = reader.fastestRate();
  const options = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours']]
    .map(([m, label]) => ({ label: `${label} of listening`, audio: m * 60 * S }));
  const ci = chapterAt(b, reader.page);
  if (ci >= 0) {
    const r = ranges(b)[ci];
    let chars = 0;
    const c = reader.contents.get(reader.page);
    if (c) for (let i = reader.sentence; i < c.sentences.length; i++) chars += c.sentences[i].end - c.sentences[i].start;
    for (let p = reader.page + 1; p <= r.end; p++) chars += reader.contents.get(p)?.text.length ?? reader.avgPageChars();
    options.push({ label: 'The rest of this chapter', audio: reader.audioFor(chars) });
  }
  const all = reader.audioFor(reader.charsLeft());
  const shown = options.filter((o) => o.audio < all * 0.95);
  shown.push({ label: b.selected ? 'All the chapters you picked' : 'The rest of the book', audio: all });
  const items = [];
  for (const o of shown) {
    const wait = await reader.timeToMake(o.audio);
    items.push({
      label: o.label,
      sub: wait < 5 ? 'Already ready' : `Takes about ${fmtTime(wait)}${reader.renderSpeed ? '' : ' (a guess until it has made some audio)'}`,
      value: o.audio,
      onTap: () => reader.startKeepAlive(), // the phone only lets this start from a tap
    });
  }
  if (reader.prepareTarget) items.push({ label: 'Stop getting ready', value: 'cancel', danger: true });
  const v = await sheet({
    title: 'Get ready to listen',
    text: `Makes the audio now, at ${speedLabel(S)}, so you can listen without stopping. It keeps going when you lock the screen or switch apps (the lock screen shows how far along it is, and a chime plays when it’s ready). Closing Pocket Reader completely stops it; it picks up again next time you open the book.`,
    items,
  });
  if (v === 'cancel') reader.cancelPrepare();
  else if (v) reader.prepare(v);
}

async function voiceMenu(allLanguages = false) {
  const have = await downloadedVoiceIds();
  const lang = reader.book?.lang || 'en';
  const shown = allLanguages ? BUILT_IN_VOICES : voicesIn(lang);
  const v = await sheet({
    title: 'Voice for this book',
    text: 'Natural voices run on your phone and keep reading with the screen locked. Each one downloads once. Each book remembers its voice and speed.',
    items: [
      { label: 'iPhone voice', sub: 'Starts instantly, nothing to download. Good for reading something quickly; it stops when the screen locks', value: SYSTEM_VOICE, check: reader.voiceId === SYSTEM_VOICE },
      { label: 'While audio is being made', sub: reader.bridgeOn() ? 'The iPhone voice reads until the natural voice is ready ✓' : 'Wait for the natural voice', value: '__bridge' },
      { label: 'Hear the voices first…', sub: 'A short sample of each, before downloading', value: '__preview' },
      { label: 'A voice for each character…', sub: reader.book?.cast?.on ? 'On' : 'Who’s speaking is worked out from the text', value: '__cast', check: !!reader.book?.cast?.on },
      reader.mode() === 'neural' && !reader.book?.cast?.on ? { label: 'Dialogue in a second voice…', sub: reader.usesDialogueVoice() ? voiceById(reader.dialogueVoiceId).label : 'Off', value: '__dialogue' } : null,
      ...shown.map((x) => ({
        label: allLanguages && x.lang !== 'en' ? `${x.label} · ${LANGUAGES[x.lang]}` : x.label,
        sub: have.includes(x.id) ? 'On this phone' : `Download about ${x.size} MB`,
        value: x.id, check: reader.voiceId === x.id,
      })),
      allLanguages ? null : { label: 'Voices in other languages…', sub: Object.values(LANGUAGES).join(', '), value: '__all' },
    ],
  });
  if (!v) return;
  if (v === '__all') return voiceMenu(true);
  if (v === '__preview') return previewVoices();
  if (v === '__bridge') {
    const on = await sheet({
      title: 'While audio is being made',
      text: 'The natural voices take a moment to make their audio (and download once). Meanwhile the iPhone voice can read, then the natural voice takes over at the next sentence. iPhones stop their own voice when the screen locks; then it waits for the natural voice.',
      items: [
        { label: 'Read with the iPhone voice', sub: 'Starts at once', value: 'on', check: reader.bridgeOn() },
        { label: 'Wait for the natural voice', value: 'off', check: !reader.bridgeOn() },
      ],
    });
    if (on) { saveSettings({ bridge: on === 'on' }); if (on === 'on' && reader.playing && reader.waiting) reader.startBridge(reader.gen); else if (on === 'off') { reader.stopBridge(); reader.emit(); } }
    return;
  }
  if (v === '__dialogue') return dialogueMenu();
  if (v === '__cast') return castMenu();
  if (v === SYSTEM_VOICE) {
    const voices = (window.speechSynthesis?.getVoices() || []).filter((x) => x.lang.startsWith(lang));
    if (voices.length) {
      const current = reader.systemVoice();
      const uri = await sheet({
        title: 'iPhone voice',
        text: 'For better voices, download an Enhanced or Premium voice in Settings › Accessibility › Spoken Content › Voices.',
        items: voices.map((x) => ({ label: x.name, sub: x.lang, value: x.voiceURI, check: current?.voiceURI === x.voiceURI })),
      });
      if (uri) reader.setSystemVoice(uri);
    }
  }
  if (v !== reader.voiceId) reader.setVoice(v);
}

async function dialogueMenu() {
  const have = await downloadedVoiceIds();
  const narrator = voiceById(reader.voiceId);
  const v = await sheet({
    title: 'Dialogue in a second voice',
    text: `What characters say (in quotation marks) is read in another voice, and the rest by ${narrator?.label || 'the narrator'}. It uses a little more of the phone’s memory, and audio already made is made again.`,
    items: [
      { label: 'Off', sub: 'One voice for everything', value: 'off', check: !reader.usesDialogueVoice() },
      ...BUILT_IN_VOICES.filter((x) => x.id !== reader.voiceId && sameLanguage(x, narrator)).map((x) => ({
        label: x.label, sub: have.includes(x.id) ? 'On this phone' : `Download about ${x.size} MB`,
        value: x.id, check: reader.dialogueVoiceId === x.id && reader.usesDialogueVoice(),
      })),
    ],
  });
  if (!v) return;
  reader.setDialogueVoice(v === 'off' ? null : v);
}

let sample = null; // the voice sample playing
async function previewVoices(playing = null) {
  const wasPlaying = reader.playing;
  if (wasPlaying) reader.pause();
  const v = await sheet({
    title: 'Hear the voices',
    text: 'Tap a voice to hear it. This streams a few seconds of audio.',
    items: voicesIn(reader.book?.lang || 'en').map((x) => ({
      label: x.label, sub: playing === x.id ? 'Playing…' : x.size > 70 ? 'Higher quality' : null, value: x.id, check: reader.voiceId === x.id,
      // Started during the tap, so the phone lets it play.
      onTap: () => {
        sample?.pause();
        sample = new Audio(x.sampleUrl);
        sample.play().catch(() => toast('Couldn’t play the sample. Check your internet connection.'));
      },
    })),
    closeLabel: 'Done',
  });
  if (v) {
    const use = await sheet({
      title: voiceById(v).label,
      items: [
        { label: 'Hear it again', value: 'again', onTap: () => { sample?.pause(); sample = new Audio(voiceById(v).sampleUrl); sample.play().catch(() => {}); } },
        reader.voiceId !== v ? { label: 'Use this voice for this book', value: 'use' } : null,
        { label: 'Hear another voice', value: 'more' },
      ],
    });
    if (use === 'use') { sample?.pause(); return reader.setVoice(v); }
    if (use === 'again' || use === 'more') return previewVoices(use === 'again' ? v : null);
  }
  sample?.pause();
  sample = null;
}

// ---------------- Chapters ----------------

let finding = null; // {stop: bool} while chapters are being looked for

function openChapters() {
  show('chapters');
  renderChapters();
  const b = reader.book;
  if (!b.chapters?.length && !b.chaptersChecked) findChapters();
}

function closeChapters() {
  if (finding) finding.stop = true;
  show('reader');
  renderReader(true);
}
$('#ch-back').addEventListener('click', closeChapters);

async function findChapters() {
  const b = reader.book;
  const job = { stop: false };
  finding = job;
  $('#ch-empty').hidden = true;
  $('#ch-note').textContent = 'Looking for chapters…';
  try {
    const found = await books.findChapters(b,
      (done, total) => { if (!job.stop) $('#ch-note').textContent = `Looking for chapters… page ${done} of ${total}`; },
      () => job.stop || reader.book !== b);
    if (found == null) return;
  } catch (err) {
    $('#ch-note').textContent = 'Couldn’t look through this book: ' + err.message;
  } finally {
    if (finding === job) finding = null;
  }
  if (reader.book === b) { reader.metaLabel = null; reader.updateMetadata(); renderChapters(); }
}
$('#ch-find').addEventListener('click', findChapters);

function chapterMinutes(r) {
  const known = [...reader.contents.values()].filter((x) => x.sentences.length);
  const avg = known.length ? known.reduce((s, x) => s + x.text.length, 0) / known.length : 1800;
  return reader.timeFor((r.end - r.page + 1) * avg);
}

function renderChapters() {
  const b = reader.book;
  const list = $('#ch-list');
  list.replaceChildren();
  const rs = ranges(b);
  const sel = b.selected;
  const now = chapterAt(b, reader.page);
  if (!finding) {
    $('#ch-note').textContent = !rs.length ? '' :
      (b.chaptersFrom === 'bookmarks' ? 'From the PDF’s bookmarks. ' : b.chaptersFrom === 'book' ? 'From the book’s table of contents. ' : b.chaptersFrom === 'headings' ? 'Found from headings in the text. ' : '') +
      'Tick the chapters you want; reading skips the rest. Tap a name to go there.';
  }
  $('#ch-empty').hidden = !!rs.length || !!finding;
  for (const r of rs) {
    const on = !sel || sel.includes(r.index);
    const check = el('button', { class: 'ch-check', role: 'checkbox', 'aria-checked': String(on), 'aria-label': `Read ${r.title}` }, el('span', {}, on ? iconEl('check', 16) : ''));
    check.addEventListener('click', () => toggleChapter(r.index));
    const pages = r.end > r.page ? `Pages ${r.page + 1}–${r.end + 1}` : `Page ${r.page + 1}`;
    const main = el('button', { class: 'ch-main' },
      el('div', { class: 'ch-title' }, r.title),
      el('div', { class: 'ch-sub' }, r.index === now ? el('span', { class: 'ch-now' }, 'Now reading · ') : null,
        `${pages} · about ${fmtTime(chapterMinutes(r))}`));
    main.addEventListener('click', () => { closeChapters(); reader.goTo(r.page, 0); });
    const more = el('button', { class: 'icon-btn', 'aria-label': 'Chapter options' }, iconEl('more'));
    more.addEventListener('click', () => chapterMenu(r.index));
    list.append(el('li', { class: 'ch-row' + (on ? '' : ' off') }, check, main, more));
  }
  const count = sel ? sel.length : rs.length;
  $('#ch-play').disabled = !count;
  $('#ch-play').textContent = !rs.length ? 'Read' : sel ? `Read ${count} chapter${count === 1 ? '' : 's'}` : 'Read all chapters';
  $('#ch-all').hidden = $('#ch-none').hidden = !rs.length;
}

function setSelection(selected) {
  const b = reader.book;
  b.selected = selected && selected.length === b.chapters.length ? null : selected;
  reader.savePosition();
  reader.pump();
  renderChapters();
}

function toggleChapter(i) {
  const b = reader.book;
  const cur = b.selected ? [...b.selected] : b.chapters.map((_, k) => k);
  const at = cur.indexOf(i);
  if (at >= 0) cur.splice(at, 1); else cur.push(i);
  setSelection(cur.sort((x, y) => x - y));
}
$('#ch-all').addEventListener('click', () => setSelection(null));
$('#ch-none').addEventListener('click', () => setSelection([]));

$('#ch-play').addEventListener('click', async () => {
  const b = reader.book;
  if (reader.mode() === 'neural') reader.unlockAudio(); // must happen during the tap
  if (music.on) music.unlock();
  const rs = ranges(b).filter((r) => !b.selected || b.selected.includes(r.index));
  const cur = chapterAt(b, reader.page);
  const inside = !rs.length || rs.some((r) => r.index === cur);
  closeChapters();
  if (!inside) await reader.goTo(rs[0].page, 0);
  if (!reader.playing) reader.play();
});

async function chapterMenu(i) {
  const b = reader.book;
  const c = b.chapters[i];
  const v = await sheet({
    title: c.title,
    items: [
      { label: 'Read only this chapter', value: 'only' },
      { label: 'Summary from Claude', sub: c.page > reader.page ? 'You haven’t got here yet, so it gives away what happens' : chapterAt(b, reader.page) === i ? 'What you’ve heard of it so far' : 'The whole chapter', value: 'claude' },
      { label: 'Rename', value: 'rename' },
      { label: 'Remove this chapter mark', sub: 'Its pages join the chapter before', value: 'delete', danger: true },
    ],
  });
  if (v === 'only') { setSelection([i]); $('#ch-play').click(); }
  else if (v === 'claude') claudeSummary('chapter', ranges(b)[i]);
  else if (v === 'rename') {
    const name = await sheet({ title: 'Rename chapter', input: 'Name', inputValue: c.title, okLabel: 'Save' });
    if (name && name.trim()) { c.title = name.trim(); reader.savePosition(); reader.metaLabel = null; reader.updateMetadata(); renderChapters(); }
  } else if (v === 'delete') {
    b.chapters.splice(i, 1);
    if (b.selected) b.selected = b.selected.filter((k) => k !== i).map((k) => (k > i ? k - 1 : k));
    if (b.chapters.length === 1 && !b.chapters[0].own) b.chapters = [];
    setSelection(b.selected);
  }
}

$('#ch-menu').addEventListener('click', async () => {
  const b = reader.book;
  const v = await sheet({
    title: 'Chapters',
    items: [
      { label: `Add a chapter at page ${reader.page + 1}`, value: 'add' },
      { label: 'Look for chapters again', sub: 'Replaces the found chapters; keeps ones you added', value: 'find' },
      b.chapters?.length ? { label: 'Remove all chapters', value: 'clear', danger: true } : null,
    ].filter(Boolean),
  });
  if (v === 'add') addChapterHere(true);
  else if (v === 'find') findChapters();
  else if (v === 'clear') { b.chapters = []; b.selected = null; b.chaptersChecked = true; setSelection(null); }
});

async function addChapterHere(fromList) {
  const b = reader.book;
  const page = reader.page;
  const n = (b.chapters || []).filter((c) => c.title !== 'Beginning').length + 1;
  const name = await sheet({ title: `New chapter at page ${page + 1}`, input: 'Name', inputValue: `Chapter ${n}`, okLabel: 'Add' });
  if (!name || !name.trim()) return;
  const list = (b.chapters || []).filter((c) => c.page !== page);
  const wasAll = !b.selected;
  list.push({ title: name.trim(), page, own: true });
  list.sort((x, y) => x.page - y.page);
  if (list[0].page > 0) list.unshift({ title: 'Beginning', page: 0 });
  b.chapters = list;
  b.chaptersChecked = true;
  if (!wasAll) b.selected = null; // chapter numbers moved; start from "read all"
  reader.savePosition();
  reader.metaLabel = null;
  reader.updateMetadata();
  if (fromList) renderChapters(); else renderReader(false);
}

$('#chapter-label').addEventListener('click', openChapters);

// ---------------- Scanner ----------------

// ---------------- Snap and listen ----------------
// One photo of any page (a book, a letter, a menu) is straightened, read and spoken straight away:
// no editing, no naming. The iPhone voice starts at once while the natural voice gets ready.

let snapInto = null; // the snapped book to add the next page to, or null for a new one

function startSnap(into) {
  snapInto = into || null;
  // The phone only lets a page start speaking from a tap: open the way for it now.
  try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch {}
  if (reader.mode() === 'neural') reader.unlockAudio();
  $('#snap-photo').click();
}
$('#snap-btn').addEventListener('click', () => startSnap(null));
$('#snap-next').addEventListener('click', () => { if (reader.playing) reader.pause(); startSnap(reader.book); });

$('#snap-photo').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const into = snapInto;
  snapInto = null;
  const label = 'Reading the page…';
  busy(label, 0);
  try {
    const src = await fileToCanvas(file);
    busy(label, 0.04);
    const corners = detectCorners(src);
    const flat = cleanUp(straighten(src, corners, 0, 2200));
    src.width = src.height = 0;
    const blob = await canvasToBlob(flat, 'image/jpeg', 0.82);
    busy(label, 0.1);
    const text = await recognize(flat, flat.width, flat.height, (f) => busy(label, 0.1 + 0.88 * f));
    flat.width = flat.height = 0;
    if (!/[\p{L}]{3}/u.test(text)) { busy(null); return toast('No words found in that photo. Hold the phone straight above the page, with good light, and try again.'); }
    busy('Saving…', 0.99);
    let b;
    if (into && (await books.getBook(into.id))) {
      b = await books.getBook(into.id);
      const page = await books.addScanPage(b, blob, text);
      b.page = page; b.sentence = 0;
      await books.saveBook(b);
    } else {
      const time = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      const first = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].slice(0, 48);
      b = await books.addScan(first.length > 12 ? `${first}…` : `Snap ${time}`, [{ blob, text }]);
      b.snap = true;
      b.chapters = [];
      await books.saveBook(b);
    }
    busy(null);
    await openBook(b.id);
    reader.play();
  } catch (err) {
    busy(null);
    toast('Couldn’t read that photo. ' + (err.message || ''));
  }
});

let scanPages = []; // {file, corners, rotation, w, h, thumb}
let editing = null;

$('#scan-btn').addEventListener('click', () => {
  scanPages = [];
  renderScanList();
  show('scanner');
});

$('#scan-cancel').addEventListener('click', async () => {
  if (scanPages.length) {
    const ok = await sheet({ title: 'Throw away these pages?', items: [{ label: 'Throw away', value: true, danger: true }] });
    if (!ok) return;
  }
  for (const p of scanPages) URL.revokeObjectURL(p.thumb);
  scanPages = [];
  show('library');
});

async function addPhoto(file, edit) {
  busy('Finding the page…', null, 2);
  try {
    const canvas = await fileToCanvas(file);
    const page = { file, corners: detectCorners(canvas), rotation: 0, w: canvas.width, h: canvas.height, thumb: null };
    await makeThumb(page, canvas);
    scanPages.push(page);
    canvas.width = canvas.height = 0;
    renderScanList();
    busy(null);
    if (edit) openEditor(page);
  } catch (err) {
    busy(null);
    toast('Couldn’t use that picture. ' + (err.message || ''));
  }
}

async function makeThumb(page, canvas) {
  const flat = straighten(canvas, page.corners, page.rotation, 360);
  const blob = await canvasToBlob(flat, 'image/jpeg', 0.7);
  if (page.thumb) URL.revokeObjectURL(page.thumb);
  page.thumb = URL.createObjectURL(blob);
}

$('#take-photo').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await addPhoto(f, true);
});
$('#pick-photos').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) await addPhoto(f, false);
});

function renderScanList() {
  const list = $('#scan-list');
  list.replaceChildren();
  scanPages.forEach((p, i) => {
    const img = el('img', { class: 'thumb', src: p.thumb, alt: `Page ${i + 1}` });
    img.addEventListener('click', () => openEditor(p));
    const move = (d) => {
      const j = i + d;
      if (j < 0 || j >= scanPages.length) return;
      [scanPages[i], scanPages[j]] = [scanPages[j], scanPages[i]];
      renderScanList();
    };
    list.append(el('li', { class: 'scan-item' }, img,
      el('div', { class: 'moves' },
        el('button', { 'aria-label': 'Move earlier', onclick: () => move(-1), disabled: i === 0 }, iconEl('back', 20)),
        el('span', { class: 'num' }, String(i + 1)),
        el('button', { 'aria-label': 'Move later', onclick: () => move(1), disabled: i === scanPages.length - 1 }, iconEl('forward', 20)))));
  });
  $('#scan-done').disabled = !scanPages.length;
}

// Corner editor
let editCanvas = null, editScale = 1, editOffset = { x: 0, y: 0 }, editCorners = [], editRotation = 0;

async function openEditor(page) {
  editing = page;
  show('editor');
  busy('Loading…', null, 1);
  editCanvas = await fileToCanvas(page.file);
  busy(null);
  editCorners = page.corners.map((c) => ({ ...c }));
  editRotation = page.rotation;
  layoutEditor();
}

function layoutEditor() {
  const stage = $('#edit-stage');
  const W = stage.clientWidth, H = stage.clientHeight;
  const pad = 24;
  editScale = Math.min((W - pad * 2) / editCanvas.width, (H - pad * 2) / editCanvas.height);
  const dw = editCanvas.width * editScale, dh = editCanvas.height * editScale;
  editOffset = { x: (W - dw) / 2, y: (H - dh) / 2 };
  const c = $('#edit-canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = dw * dpr; c.height = dh * dpr;
  c.style.width = dw + 'px'; c.style.height = dh + 'px';
  c.style.left = editOffset.x + 'px'; c.style.top = editOffset.y + 'px';
  c.getContext('2d').drawImage(editCanvas, 0, 0, c.width, c.height);
  const svg = $('#edit-svg');
  svg.setAttribute('width', W); svg.setAttribute('height', H);
  drawHandles();
}

function drawHandles() {
  const svg = $('#edit-svg');
  const pts = editCorners.map((p) => ({ x: editOffset.x + p.x * editScale, y: editOffset.y + p.y * editScale }));
  const ns = 'http://www.w3.org/2000/svg';
  svg.replaceChildren();
  const poly = document.createElementNS(ns, 'polygon');
  poly.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
  poly.setAttribute('fill', 'rgba(240,138,75,.18)');
  poly.setAttribute('stroke', '#f08a4b');
  poly.setAttribute('stroke-width', '2');
  svg.append(poly);
  pts.forEach((p) => {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', p.x); c.setAttribute('cy', p.y); c.setAttribute('r', 14);
    c.setAttribute('fill', 'rgba(240,138,75,.35)'); c.setAttribute('stroke', '#fff'); c.setAttribute('stroke-width', '2');
    svg.append(c);
  });
  // Arrow showing which way is up after turning.
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4, cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const arrow = document.createElementNS(ns, 'path');
  arrow.setAttribute('d', `M${cx} ${cy + 20}V${cy - 20}M${cx - 13} ${cy - 7}L${cx} ${cy - 20}L${cx + 13} ${cy - 7}`);
  arrow.setAttribute('fill', 'none'); arrow.setAttribute('stroke', '#fff'); arrow.setAttribute('stroke-width', '4');
  arrow.setAttribute('stroke-linecap', 'round'); arrow.setAttribute('stroke-linejoin', 'round');
  arrow.setAttribute('transform', `rotate(${-editRotation * 90} ${cx} ${cy})`);
  svg.append(arrow);
}

let dragIdx = -1;
$('#edit-stage').addEventListener('pointerdown', (e) => {
  const r = $('#edit-stage').getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  let best = -1, bd = 50;
  editCorners.forEach((p, i) => {
    const d = Math.hypot(editOffset.x + p.x * editScale - x, editOffset.y + p.y * editScale - y);
    if (d < bd) { bd = d; best = i; }
  });
  dragIdx = best;
  if (best >= 0) $('#edit-stage').setPointerCapture(e.pointerId);
});
$('#edit-stage').addEventListener('pointermove', (e) => {
  if (dragIdx < 0) return;
  const r = $('#edit-stage').getBoundingClientRect();
  const x = (e.clientX - r.left - editOffset.x) / editScale, y = (e.clientY - r.top - editOffset.y) / editScale;
  editCorners[dragIdx] = { x: Math.max(0, Math.min(editCanvas.width, x)), y: Math.max(0, Math.min(editCanvas.height, y)) };
  drawHandles();
});
const endDrag = () => { dragIdx = -1; };
$('#edit-stage').addEventListener('pointerup', endDrag);
$('#edit-stage').addEventListener('pointercancel', endDrag);

$('#edit-rotate').addEventListener('click', () => { editRotation = (editRotation + 1) % 4; drawHandles(); });
$('#edit-full').addEventListener('click', () => {
  const W = editCanvas.width, H = editCanvas.height;
  editCorners = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
  drawHandles();
});
$('#edit-auto').addEventListener('click', () => { editCorners = detectCorners(editCanvas); drawHandles(); });
$('#edit-done').addEventListener('click', async () => {
  editing.corners = editCorners;
  editing.rotation = editRotation;
  await makeThumb(editing, editCanvas);
  closeEditor();
});
$('#edit-delete').addEventListener('click', () => {
  scanPages = scanPages.filter((p) => p !== editing);
  if (editing.thumb) URL.revokeObjectURL(editing.thumb);
  closeEditor();
});
function closeEditor() {
  editCanvas.width = editCanvas.height = 0;
  editCanvas = null;
  editing = null;
  renderScanList();
  show('scanner');
}
window.addEventListener('resize', () => { if (editCanvas) layoutEditor(); });

$('#scan-done').addEventListener('click', async () => {
  const today = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const title = await sheet({ title: 'Name this book', input: 'Title', inputValue: `Scan ${today}`, okLabel: 'Make book' });
  if (title == null) return;
  const out = [];
  try {
    for (let i = 0; i < scanPages.length; i++) {
      const step = (f) => busy(`Reading page ${i + 1} of ${scanPages.length}…`, (i + 0.1 + 0.9 * f) / scanPages.length);
      step(0);
      const p = scanPages[i];
      const src = await fileToCanvas(p.file);
      const flat = cleanUp(straighten(src, p.corners, p.rotation, 2200));
      src.width = src.height = 0;
      const blob = await canvasToBlob(flat, 'image/jpeg', 0.82);
      const text = await recognize(flat, flat.width, flat.height, step);
      flat.width = flat.height = 0;
      out.push({ blob, text });
    }
    busy('Saving…', null, 2);
    const b = await books.addScan(title.trim() || `Scan ${today}`, out);
    for (const p of scanPages) URL.revokeObjectURL(p.thumb);
    scanPages = [];
    busy(null);
    await openBook(b.id);
  } catch (err) {
    busy(null);
    toast('Something went wrong reading the pages. ' + (err.message || ''));
  }
});

// ---------------- Download ----------------

const SPEED_CHOICES = [1, 1.25, 1.5, 2, 2.5, 3];
const dl = { scope: null, format: 'video', speed: 1, split: localStorage.getItem('pr-dl-split') === '1', job: null, result: null, est: null, estToken: 0 };

/** A download's pages split where chapters start: [{ci, title, pages, chars}]. One part if the book has no chapters. */
function chapterParts(pages, chars) {
  const b = reader.book;
  const parts = [];
  pages.forEach((p, k) => {
    const ci = b.chapters?.length ? chapterAt(b, p) : -1;
    let part = parts[parts.length - 1];
    if (!part || part.ci !== ci) {
      part = { ci, title: ci >= 0 ? b.chapters[ci].title : `From page ${p + 1}`, pages: [], chars: [] };
      parts.push(part);
    }
    part.pages.push(p);
    part.chars.push(chars ? chars[k] : 0);
  });
  return parts;
}
const sum = (a) => a.reduce((s, x) => s + x, 0);

function choiceRow({ group, value, title, sub, iconName, checked, onPick }) {
  const row = el('button', { class: 'choice' + (checked ? ' on' : ''), role: 'radio', 'aria-checked': String(checked) },
    iconName ? el('span', { class: 'choice-ico' }, iconEl(iconName)) : null,
    el('span', { class: 'choice-text' }, el('span', { class: 'choice-title' }, title), sub ? el('span', { class: 'choice-sub' }, sub) : null),
    el('span', { class: 'radio' }, checked ? iconEl('check', 14) : ''));
  row.addEventListener('click', () => onPick(value));
  row.dataset.group = group;
  return row;
}

function dlScopes() {
  const b = reader.book;
  const out = [{ id: 'page', title: 'This page', sub: `Page ${reader.page + 1}`, pages: [reader.page] }];
  const rs = ranges(b);
  const ci = chapterAt(b, reader.page);
  if (ci >= 0) {
    const r = rs[ci];
    out.unshift({ id: 'chapter', title: 'This chapter', sub: `${r.title} · pages ${r.page + 1}–${r.end + 1}`, pages: range(r.page, r.end) });
  }
  if (b.selected?.length) {
    const pages = rs.filter((r) => b.selected.includes(r.index)).flatMap((r) => range(r.page, r.end));
    out.push({ id: 'picked', title: 'The chapters you picked', sub: `${b.selected.length} chapter${b.selected.length === 1 ? '' : 's'} · ${pages.length} pages`, pages });
  }
  const from = Math.max(1, Number($('#dl-from').value) || reader.page + 1);
  const to = Math.min(b.pageCount, Math.max(from, Number($('#dl-to').value) || from));
  out.push({ id: 'range', title: 'Pages…', sub: `Pages ${from}–${to}`, pages: range(from - 1, to - 1) });
  const m = b.matter?.on ? b.matter : null;
  out.push(m
    ? { id: 'book', title: 'The whole book', sub: `Pages ${m.start + 1}–${m.end} · without the front and back matter`, pages: range(m.start, m.end - 1) }
    : { id: 'book', title: 'The whole book', sub: `${b.pageCount} pages`, pages: range(0, b.pageCount - 1) });
  return out;
}
const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);

async function openDownload() {
  if (dl.job) { show('download'); return; }
  show('download');
  dl.result = null;
  $('#dl-setup').hidden = false;
  $('#dl-progress').hidden = true;
  $('#dl-done').hidden = true;
  $('#dl-from').value = reader.page + 1;
  $('#dl-to').value = Math.min(reader.book.pageCount, reader.page + 10);
  const scopes = dlScopes();
  if (!scopes.some((x) => x.id === dl.scope)) dl.scope = scopes[0].id;
  dl.speed = SPEED_CHOICES.includes(reader.rate) ? reader.rate : 1;
  await exporter.capabilities();
  renderDownloadSetup();
}

function renderDownloadSetup() {
  const scopes = dlScopes();
  $('#dl-scope').replaceChildren(...scopes.map((x) => choiceRow({
    group: 'scope', value: x.id, title: x.title, sub: x.sub, checked: dl.scope === x.id,
    onPick: (v) => { dl.scope = v; renderDownloadSetup(); },
  })));
  $('#dl-range').hidden = dl.scope !== 'range';
  $('#dl-format').replaceChildren(
    choiceRow({ group: 'format', value: 'video', iconName: 'video', title: 'Video', sub: 'The text, highlighted as it’s read · saves to Photos', checked: dl.format === 'video', onPick: (v) => { dl.format = v; renderDownloadSetup(); } }),
    choiceRow({ group: 'format', value: 'audio', iconName: 'audio', title: 'Audio only', sub: 'MP3 · saves to Files', checked: dl.format === 'audio', onPick: (v) => { dl.format = v; renderDownloadSetup(); } }),
    choiceRow({ group: 'format', value: 'book', iconName: 'books', title: 'Audiobook',
      sub: `${exporter.capabilitiesSync()?.audio?.mux === 'aac' ? 'M4B' : 'MP3'} with chapter marks, title and cover · for Apple Books and audiobook apps`,
      checked: dl.format === 'book', onPick: (v) => { dl.format = v; renderDownloadSetup(); } }));
  // Several chapters: one file, or one file per chapter (an audiobook is always one file, with chapter marks).
  const parts = chapterParts(scopes.find((x) => x.id === dl.scope).pages).length;
  $('#dl-split-wrap').hidden = parts < 2 || dl.format === 'book';
  if (parts >= 2) {
    const kind = dl.format === 'video' ? 'video' : 'MP3';
    const pick = (v) => { dl.split = v; try { localStorage.setItem('pr-dl-split', v ? '1' : '0'); } catch {} renderDownloadSetup(); };
    $('#dl-split').replaceChildren(
      choiceRow({ group: 'split', value: false, title: 'One file', sub: `Everything in one ${kind}`, checked: !dl.split, onPick: pick }),
      choiceRow({ group: 'split', value: true, title: 'One file per chapter', sub: `${parts} ${kind}s, saved together${dl.format === 'video' ? ' to Photos' : ''}`, checked: dl.split, onPick: pick }));
  }
  $('#dl-speed').replaceChildren(...SPEED_CHOICES.map((x) => {
    const b = el('button', { class: 'seg' + (dl.speed === x ? ' on' : ''), role: 'radio', 'aria-checked': String(dl.speed === x) }, speedLabel(x));
    b.addEventListener('click', () => { dl.speed = x; renderDownloadSetup(); });
    return b;
  }));
  $('#dl-go').textContent = 'Make download';
  $('#dl-go').disabled = false;
  $('#dl-cancel').hidden = true;
  updateEstimate();
}
$('#dl-from').addEventListener('change', renderDownloadSetup);
$('#dl-to').addEventListener('change', renderDownloadSetup);

/** Characters on each page (the text is read without OCR here; unknown pages use the average). */
async function pageChars(pages, token) {
  const b = reader.book;
  const avg = reader.avgPageChars();
  const out = [];
  for (const p of pages) {
    if (token !== dl.estToken) return null;
    let n = reader.contents.get(p)?.text.length;
    if (n == null) {
      try { n = (await books.pageText(b, p, false)).length || avg; } catch { n = avg; }
    }
    out.push(n);
  }
  return out;
}

function updateEstimate() {
  dl.est = null; // the old numbers belong to other choices (or another book)
  dl.estimating = workOutEstimate();
  return dl.estimating;
}

async function workOutEstimate() {
  const token = ++dl.estToken;
  const box = $('#dl-estimate');
  const scope = dlScopes().find((x) => x.id === dl.scope);
  box.replaceChildren(el('div', { class: 'muted small' }, 'Working out the size…'));
  const chars = await pageChars(scope.pages, token);
  if (!chars) return;
  const total = chars.reduce((a, b) => a + b, 0);
  const caps = await exporter.capabilities();
  if (token !== dl.estToken) return;
  const fast = dl.format !== 'video' || caps.fastVideo;
  const e = exporter.estimate({
    chars: total, sentences: Math.max(1, Math.round(total / 90)), speed: dl.speed, format: dl.format,
    charsPerSecond: reader.charsPerSecond, makeSpeed: reader.speedOfMaking(), fast,
  });
  const parts = chapterParts(scope.pages, chars);
  const split = dl.split && parts.length > 1 && dl.format !== 'book';
  dl.est = { ...e, chars, pages: scope.pages, scope, parts, split };
  const mb = e.bytes / 1e6;
  const rows = [
    ['Length', `about ${fmtTime(e.audioSecs)}`],
    ['Time to make', `about ${fmtTime(e.makeSecs)}`],
    [split ? 'Size, all files' : 'File size', `about ${mb < 1 ? '1' : Math.round(mb)} MB`],
  ];
  if (split) rows.splice(1, 0, ['Files', `${parts.length}, one per chapter`]);
  // The longest single file, for the memory warning below.
  const longest = split ? e.audioSecs * Math.max(...parts.map((x) => sum(x.chars))) / (total || 1) : e.audioSecs;
  const notes = [];
  if (dl.format === 'video' && !caps.fastVideo && caps.record) notes.push('This phone records the video in real time, so making it takes about as long as the video itself, after the audio is made.');
  if (dl.format === 'video' && !caps.fastVideo && !caps.record) notes.push('This browser can’t make videos. Choose Audio only.');
  if (!reader.renderSpeed) notes.push('Times are a guess until this phone has made some audio; they get more accurate after you listen for a bit.');
  if (dl.format === 'video' && longest > 3 * 3600) notes.push(parts.length > 1 && !split
    ? 'Very long videos may be too big for the phone’s memory. Choose One file per chapter.'
    : 'Very long videos may be too big for the phone’s memory. Try fewer pages.');
  box.replaceChildren(
    ...rows.map(([k, v]) => el('div', { class: 'est-row' }, el('span', {}, k), el('b', {}, v))),
    ...notes.map((n) => el('p', { class: 'muted small' }, n)));
  $('#dl-go').disabled = dl.format === 'video' && !caps.fastVideo && !caps.record;
}

$('#dl-back').addEventListener('click', () => { show('reader'); renderReader(true); });

$('#dl-go').addEventListener('click', async () => {
  if (dl.result) return saveDownloads(dl.result);
  if (dl.job) return;
  const unlocked = dl.format === 'video' ? exporter.unlockForRecording() : null; // needs the tap
  if (!dl.est) {
    // Still working out the size for the current choices: wait for it.
    $('#dl-go').disabled = true;
    try { await dl.estimating; } catch {} // it sets the button back as it finishes
    if (!dl.est || dl.job) return;
  }
  const b = reader.book;
  const est = dl.est;
  if (reader.playing) reader.pause();
  if (reader.prepareTarget) reader.cancelPrepare();
  const abort = new AbortController();
  dl.job = { abort };
  $('#dl-setup').hidden = true;
  $('#dl-progress').hidden = false;
  $('#dl-cancel').hidden = false;
  $('#dl-go').hidden = true;
  $('#dl-bar').style.width = '0%';
  $('#dl-stage').textContent = 'Loading the voice…';
  $('#dl-left').textContent = `About ${fmtTime(est.makeSecs)} to go`;
  reader.requestWakeLock();
  const started = Date.now();
  const scopeName = est.scope.id === 'chapter' ? b.chapters[chapterAt(b, est.pages[0])].title
    : est.scope.id === 'page' ? `Page ${est.pages[0] + 1}`
    : est.scope.id === 'book' ? 'Whole book' : est.scope.sub;
  const parts = est.split ? est.parts : [{ title: scopeName, pages: est.pages, chars: est.chars }];
  const set = parts.length > 1 ? { id: db.newId(), title: `${b.title} · ${scopeName}`, size: parts.length } : null;
  const totalChars = sum(est.chars) || 1;
  // With the real-time video method, part of each file's time goes to recording it after the audio is made.
  const realtime = dl.format === 'video' && !exporter.capabilitiesSync()?.fastVideo;
  const makeShare = realtime ? Math.max(0.05, 1 - est.audioSecs / est.makeSecs) : 1;
  const made = [];
  let doneChars = 0;
  try {
    await reader.ensureVoice();
    for (let k = 0; k < parts.length; k++) {
      const part = parts[k];
      const partChars = sum(part.chars) || 1;
      const result = await exporter.make({
        tts: reader.tts, title: b.title, author: b.author, cover: dl.format === 'book' ? await coverBytes(b) : null,
        speed: dl.speed, format: dl.format, signal: abort.signal, unlocked,
        onSpeed: (x) => reader.noteRenderSpeed(x),
        chapterOf: (p) => { const i = chapterAt(b, p); return i >= 0 ? b.chapters[i].title : null; },
        pages: part.pages.map((p, i) => ({ index: p, chars: part.chars[i], load: () => books.pageText(b, p) })),
        onProgress: ({ fraction, page, pages, stage }) => {
          const within = stage === 'recording' ? makeShare + (1 - makeShare) * fraction : makeShare * fraction;
          const overall = Math.min(1, (doneChars + within * partChars) / totalChars);
          $('#dl-bar').style.width = `${Math.round(overall * 100)}%`;
          const what = stage === 'recording' ? `Recording the video · ${Math.round(fraction * 100)}%` : `page ${page} of ${pages}`;
          $('#dl-stage').textContent = set ? `Chapter ${k + 1} of ${parts.length} · ${what}`
            : stage === 'recording' ? what : `Making the reading · ${what}`;
          const spent = (Date.now() - started) / 1000;
          const left = overall > 0.04 ? spent / overall - spent : est.makeSecs - spent;
          $('#dl-left').textContent = `About ${fmtTime(Math.max(1, left))} to go`;
        },
      });
      doneChars += partChars;
      // Numbered, so the files sort in reading order.
      const num = String(k + 1).padStart(String(parts.length).length, '0');
      const rec = {
        id: db.newId(), title: set ? `${b.title} · ${num} ${part.title}` : `${b.title} · ${scopeName}`,
        kind: dl.format, blob: result.blob, ext: result.ext, mime: result.mime,
        seconds: result.seconds || (est.audioSecs * partChars) / totalChars, size: result.blob.size, speed: dl.speed, created: Date.now(),
        ...(set ? { set: set.id, setTitle: set.title, setSize: set.size, part: k + 1, partTitle: part.title } : {}),
      };
      try {
        await db.put('downloads', rec, rec.id);
        // Hold on to the stored copy rather than the one in memory: a long book makes many big files.
        const back = await db.get('downloads', rec.id);
        if (back?.blob) rec.blob = back.blob;
      } catch {}
      made.push(rec);
    }
    showDownloadDone(made);
  } catch (err) {
    if (made.length) {
      // Keep the chapters already made.
      showDownloadDone(made, `Stopped after ${made.length} of ${parts.length} chapters.`);
      if (err.name !== 'AbortError') toast('Couldn’t make the rest. ' + (err.message || ''));
    } else {
      $('#dl-progress').hidden = true;
      $('#dl-setup').hidden = false;
      $('#dl-go').hidden = false;
      $('#dl-cancel').hidden = true;
      if (err.name !== 'AbortError') toast('Couldn’t make the download. ' + (err.message || ''));
      renderDownloadSetup();
    }
  } finally {
    dl.job = null;
    reader.releaseWakeLock();
  }
});

$('#dl-cancel').addEventListener('click', () => dl.job?.abort.abort());

/** The book's cover for an audiobook file: {bytes, type}, or null. */
async function coverBytes(b) {
  try {
    const blob = await books.coverImage(b);
    if (!blob || !/^image\/(jpeg|png)$/.test(blob.type)) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
  } catch { return null; }
}

const kindLabel = (rec, n = 1) => rec.kind === 'book' ? (n > 1 ? `${n} audiobooks` : 'Audiobook') : rec.kind === 'video' ? (n > 1 ? `${n} videos` : 'Video') : (n > 1 ? `${n} MP3s` : 'Audio');
const sizeLabel = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** The finished screen, for one file or a set of chapter files. `note` says why it stopped early. */
function showDownloadDone(recs, note) {
  dl.result = recs;
  const video = recs[0].kind === 'video';
  const many = recs.length > 1;
  $('#dl-progress').hidden = true;
  $('#dl-setup').hidden = true;
  $('#dl-done').hidden = false;
  $('#dl-done').classList.toggle('compact', many);
  $('#dl-done-title').textContent = many ? `Your ${kindLabel(recs[0], recs.length)} are ready` : 'Your download is ready';
  $('#dl-done-info').textContent = `${kindLabel(recs[0], recs.length)} · ${fmtTime(sum(recs.map((r) => r.seconds)))} · ${sizeLabel(sum(recs.map((r) => r.size)))}`;
  const how = video
    ? `Tap Save ${many ? 'all ' : ''}to Photos, then choose Save ${many ? 'Videos' : 'Video'}.`
    : recs[0].kind === 'book' ? `Tap Save to Files, or share it to Books or your audiobook app. ${recs[0].ext === 'm4b' ? 'In Apple Books it shows under Audiobooks, with its chapters.' : 'Audiobook apps show its chapters.'}`
    : `Tap Save ${many ? 'all ' : ''}to Files, then choose where to keep ${many ? 'them' : 'it'}.`;
  const kept = many ? 'They’re also kept under Downloads in your library.' : 'It’s also kept under Downloads in your library.';
  $('#dl-done-hint').textContent = [note, how, many ? 'Tap one below to save just that chapter.' : null, kept].filter(Boolean).join(' ');
  $('#dl-files').hidden = !many;
  $('#dl-files').replaceChildren(...(many ? recs.map(fileRow) : []));
  $('#dl-go').hidden = false;
  $('#dl-go').disabled = false;
  $('#dl-go').replaceChildren(iconEl('share', 20), el('span', {}, `Save ${many ? 'all ' : ''}to ${video ? 'Photos' : 'Files'}`));
  $('#dl-cancel').hidden = true;
}

/** One chapter file in a list: tap to save just that one. */
function fileRow(rec) {
  const row = el('li', { class: 'book' },
    el('div', { class: 'book-cover' }, iconEl(rec.kind === 'video' ? 'video' : 'audio')),
    el('div', { class: 'book-info' },
      el('div', { class: 'book-title' }, rec.part ? `${rec.part}. ${rec.partTitle}` : rec.title),
      el('div', { class: 'book-sub' }, `${fmtTime(rec.seconds)} · ${sizeLabel(rec.size)}`)),
    el('span', { class: 'icon-btn', 'aria-hidden': 'true' }, iconEl('share')));
  row.setAttribute('role', 'button');
  row.setAttribute('aria-label', `Save ${rec.partTitle || rec.title}`);
  row.addEventListener('click', () => saveDownloads([rec]));
  return row;
}

function fileName(rec) {
  return `${rec.title.replace(/[^\p{L}\p{N} .,()'_-]+/gu, ' - ').replace(/\s+/g, ' ').replace(/( - )+/g, ' - ').trim().slice(0, 80)}.${rec.ext}`;
}

/** Opens the share sheet for these files (all at once), or downloads them. */
async function saveDownloads(recs) {
  const r = await exporter.saveFiles(recs.map((rec) => ({ blob: rec.blob, name: fileName(rec), mime: rec.mime })));
  if (r === 'downloaded') toast('Saved to your Downloads folder.');
  else if (r === 'failed') toast(`This phone couldn’t save all ${recs.length} at once. Save them one at a time instead: tap each chapter in the list.`);
}

async function renderDownloads() {
  let list = [];
  try { list = (await db.all('downloads')).sort((a, b) => b.created - a.created); } catch {}
  // Chapter files made together show as one row.
  const groups = [];
  const sets = new Map();
  for (const rec of list) {
    if (!rec.set) { groups.push([rec]); continue; }
    if (!sets.has(rec.set)) { sets.set(rec.set, []); groups.push(sets.get(rec.set)); }
    sets.get(rec.set).push(rec);
  }
  for (const g of groups) g.sort((a, b) => (a.part || 0) - (b.part || 0));
  $('#downloads-section').hidden = !list.length;
  $('#download-list').replaceChildren(...groups.map(downloadRow));
}

function downloadRow(recs) {
  const first = recs[0];
  const many = !!first.set;
  const where = first.kind === 'video' ? 'Photos' : 'Files';
  const date = new Date(first.created).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const count = !many ? kindLabel(first)
    : recs.length < first.setSize ? `${recs.length} of ${kindLabel(first, first.setSize)}` : kindLabel(first, recs.length);
  const more = el('button', { class: 'icon-btn', 'aria-label': 'More' }, iconEl('more'));
  more.addEventListener('click', async (e) => {
    e.stopPropagation();
    const v = await sheet({
      title: many ? first.setTitle : first.title,
      items: [
        { label: many ? `Save all ${recs.length} to ${where}` : `Save to ${where}`, value: 'save' },
        many ? { label: 'Save one chapter…', value: 'one' } : null,
        { label: many ? `Delete all ${recs.length}` : 'Delete', value: 'delete', danger: true },
      ],
    });
    if (v === 'save') saveDownloads(recs);
    else if (v === 'one') {
      const rec = await sheet({
        title: first.setTitle,
        items: recs.map((r) => ({ label: `${r.part}. ${r.partTitle}`, sub: `${fmtTime(r.seconds)} · ${sizeLabel(r.size)}`, value: r })),
      });
      if (rec) saveDownloads([rec]);
    } else if (v === 'delete') {
      for (const r of recs) await db.del('downloads', r.id);
      renderDownloads();
    }
  });
  const row = el('li', { class: 'book' },
    el('div', { class: 'book-cover' }, iconEl(first.kind === 'video' ? 'video' : 'audio')),
    el('div', { class: 'book-info' },
      el('div', { class: 'book-title' }, many ? first.setTitle : first.title),
      el('div', { class: 'book-sub' }, `${count} · ${fmtTime(sum(recs.map((r) => r.seconds)))} · ${sizeLabel(sum(recs.map((r) => r.size)))} · ${date}`)),
    more);
  row.addEventListener('click', () => saveDownloads(recs));
  return row;
}

$('#download-btn').addEventListener('click', openDownload);

// ---------------- Start ----------------

async function start() {
  try { await navigator.storage?.persist?.(); } catch {}
  hydrateIcons();
  $('#app-version').textContent = `v${APP_VERSION}`;
  await books.ensureWelcome();
  await renderLibrary();
  // Pick up where you left off: reopen the book that was open when the app was last closed.
  const last = lastBook.get();
  if (await addFromLaunch().catch(() => false)) { /* opened the new one */ }
  else if (last) await openBook(last);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  const from = justUpdatedFrom();
  if (from) toast(`Updated to version ${APP_VERSION}. ${APP_NOTES}`);
  setTimeout(autoCheckUpdate, 3000);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) reader.savePosition(); });
window.addEventListener('pagehide', () => reader.savePosition());
start();
