import * as books from './books.js';
import * as db from './db.js';
import { Reader } from './player.js';
import { BUILT_IN_VOICES, SYSTEM_VOICE, voiceById, downloadedVoiceIds, removeVoice } from './voices.js';
import { fileToCanvas, detectCorners, straighten, cleanUp, canvasToBlob } from './imaging.js';
import { recognize } from './ocr.js';
import { ranges, chapterAt } from './chapters.js';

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
let fontSize = Number(localStorage.getItem('pr-font') || 19);
document.documentElement.style.setProperty('--font-size', fontSize + 'px');

// ---------------- Screens ----------------

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

function busy(text) {
  $('#busy').hidden = !text;
  if (text) $('#busy-text').textContent = text;
}

// ---------------- Sheets ----------------

let sheetResolve = null;
function closeSheet(value) {
  $('#sheet').hidden = true;
  $('#sheet-backdrop').hidden = true;
  const r = sheetResolve;
  sheetResolve = null;
  r?.(value);
}
$('#sheet-backdrop').addEventListener('click', () => closeSheet(null));

/** Bottom sheet. items: [{label, sub, check, danger, value}] → resolves the chosen value (or null). */
function sheet({ title, text, items = [], input, inputType = 'text', inputValue = '', okLabel = 'OK' }) {
  if (sheetResolve) closeSheet(null);
  const box = $('#sheet');
  box.replaceChildren();
  if (title) box.append(el('h3', {}, title));
  if (text) box.append(el('p', {}, text));
  let field = null;
  if (input) {
    field = el('input', { type: inputType, placeholder: input, inputmode: inputType === 'number' ? 'numeric' : null });
    field.value = inputValue;
    box.append(field);
    items = [{ label: okLabel, value: '__ok' }, ...items];
  }
  for (const it of items) {
    const b = el('button', { class: 'item' + (it.danger ? ' danger' : '') },
      el('span', {}, it.label, it.sub ? el('span', { class: 'sub' }, it.sub) : null),
      it.check ? el('span', { class: 'check' }, '✓') : null);
    b.addEventListener('click', () => closeSheet(it.value === '__ok' ? field.value : it.value));
    box.append(b);
  }
  box.append(el('button', { class: 'item cancel', onclick: () => closeSheet(null) }, 'Cancel'));
  $('#sheet-backdrop').hidden = false;
  box.hidden = false;
  if (field) {
    setTimeout(() => field.focus(), 50);
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter') closeSheet(field.value); });
  }
  return new Promise((resolve) => { sheetResolve = resolve; });
}

function toast(msg) {
  return sheet({ title: msg, items: [] });
}

// ---------------- Library ----------------

const coverURLs = [];
async function renderLibrary() {
  const list = $('#book-list');
  const all = await books.listBooks();
  for (const u of coverURLs.splice(0)) URL.revokeObjectURL(u);
  list.replaceChildren();
  $('#lib-empty').hidden = all.length > 0;
  for (const b of all) {
    const cover = el('div', { class: 'book-cover' }, (b.title.trim()[0] || '?').toUpperCase());
    if (b.kind === 'scan') {
      db.get('images', `${b.id}:0`).then((blob) => {
        if (!blob) return;
        const u = URL.createObjectURL(blob);
        coverURLs.push(u);
        cover.replaceChildren(el('img', { src: u, alt: '' }));
      });
    }
    const pct = b.pageCount > 1 ? Math.round((b.page / (b.pageCount - 1)) * 100) : 0;
    const more = el('button', { class: 'icon-btn', 'aria-label': 'More' }, '⋯');
    more.addEventListener('click', (e) => { e.stopPropagation(); bookMenu(b); });
    const row = el('li', { class: 'book' },
      cover,
      el('div', { class: 'book-info' },
        el('div', { class: 'book-title' }, b.title),
        el('div', { class: 'book-sub' }, `Page ${b.page + 1} of ${b.pageCount}`),
        el('div', { class: 'progress' }, el('div', { style: `width:${pct}%` }))),
      more);
    row.addEventListener('click', () => openBook(b.id));
    list.append(row);
  }
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#install-hint').hidden = standalone || !/iPhone|iPad|iPod/.test(navigator.userAgent);
}

async function bookMenu(b) {
  const choice = await sheet({
    title: b.title,
    items: [{ label: 'Rename', value: 'rename' }, { label: 'Delete', value: 'delete', danger: true }],
  });
  if (choice === 'rename') {
    const name = await sheet({ title: 'Rename', input: 'Title', inputValue: b.title, okLabel: 'Save' });
    if (name && name.trim()) { b.title = name.trim(); await books.saveBook(b); renderLibrary(); }
  } else if (choice === 'delete') {
    const sure = await sheet({ title: `Delete “${b.title}”?`, text: 'This removes the book and its audio from this phone.', items: [{ label: 'Delete', value: true, danger: true }] });
    if (sure) { await books.deleteBook(b.id); renderLibrary(); }
  }
}

$('#pick-pdf').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  busy('Opening PDF…');
  try {
    const b = await books.addPDF(file);
    busy(null);
    await openBook(b.id);
  } catch (err) {
    busy(null);
    toast('Couldn’t open that PDF. ' + (err.message || ''));
  }
});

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
      { label: 'Delete all saved audio', sub: 'Audio is made again when you listen.', value: 'audio' },
      { label: 'Show the welcome guide', value: 'welcome' },
    ],
  });
  if (!choice) return;
  if (choice.startsWith('rm:')) { await removeVoice(choice.slice(3)); toast('Voice removed.'); }
  else if (choice === 'audio') { await reader.clearAudio(); toast('Saved audio deleted.'); }
  else if (choice === 'welcome') {
    await books.addWelcome();
    renderLibrary();
  }
});

// ---------------- Reader ----------------

let shownPage = -1;
let showingImage = false;
let lastUserScroll = 0;
$('#page-scroll').addEventListener('touchmove', () => { lastUserScroll = Date.now(); }, { passive: true });
$('#page-scroll').addEventListener('wheel', () => { lastUserScroll = Date.now(); }, { passive: true });

async function openBook(id) {
  const b = await books.getBook(id);
  if (!b) return;
  show('reader');
  $('#book-title').textContent = b.title;
  showingImage = false;
  shownPage = -1;
  $('#page-text').replaceChildren(el('div', { class: 'empty' }, 'Loading…'));
  await reader.open(b);
  renderReader(true);
}

$('#back-btn').addEventListener('click', () => {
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
      span.addEventListener('click', () => reader.tapSentence(i));
      p.append(span);
      cursor = s.end;
    });
    box.append(p);
  }
  $('#page-scroll').scrollTop = 0;
  highlight(true);
}

function highlight(force) {
  const box = $('#page-text');
  box.querySelector('.s.on')?.classList.remove('on');
  const span = box.querySelector(`.s[data-i="${reader.sentence}"]`);
  if (!span) return;
  span.classList.add('on');
  if ((reader.playing || force) && Date.now() - lastUserScroll > 4000) {
    const r = span.getBoundingClientRect();
    const sr = $('#page-scroll').getBoundingClientRect();
    if (r.top < sr.top + 20 || r.bottom > sr.bottom - 40) {
      $('#page-scroll').scrollBy({ top: r.top - sr.top - sr.height * 0.3, behavior: force ? 'auto' : 'smooth' });
    }
  }
}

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

function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${sec} s`;
}

function renderReader(forcePage) {
  if (!reader.book) return;
  const b = reader.book;
  if (forcePage || shownPage !== reader.page) {
    if (showingImage) renderPageImage();
    renderPageText();
  } else highlight(false);
  $('#page-text').hidden = showingImage;
  $('#page-image-wrap').hidden = !showingImage;
  $('#page-label').textContent = `Page ${reader.page + 1} of ${b.pageCount}`;
  const ci = chapterAt(b, reader.page);
  $('#chapter-label').hidden = ci < 0;
  if (ci >= 0) $('#chapter-label').textContent = `${b.chapters[ci].title}  ›`;
  const slider = $('#page-slider');
  slider.max = b.pageCount;
  if (!sliding) slider.value = reader.page + 1;
  const left = reader.secondsLeft();
  $('#time-left').textContent = left ? `${fmtTime(left)} left${b.stopAfterPage ? ` to p. ${b.stopAfterPage}` : ''}` : '';
  $('#play-btn').textContent = reader.playing ? '❚❚' : '▶';
  $('#play-btn').setAttribute('aria-label', reader.playing ? 'Pause' : 'Play');
  $('#play-btn').classList.toggle('busy', reader.playing && reader.waiting);
  $('#speed-btn').textContent = speedLabel(reader.rate);
  const sleepOn = reader.sleepEnd || reader.sleepAtPageEnd || reader.sleepAtChapterEnd;
  $('#sleep-btn').classList.toggle('on', !!sleepOn);
  $('#sleep-btn').textContent = reader.sleepEnd ? `☾ ${Math.ceil((reader.sleepEnd - Date.now()) / 60000)}m` : reader.sleepAtPageEnd ? '☾ page' : reader.sleepAtChapterEnd ? '☾ ch.' : '☾';
  renderStatus();
}

function renderStatus() {
  const st = $('#status');
  let text = reader.status;
  let warn = /Couldn|wrong|Tap play/.test(text || '');
  if (!text && reader.mode() === 'system' && reader.playing) text = 'iPhone voice: reading stops if the screen locks.';
  if ((!text || text === 'Getting ready…') && reader.mode() === 'neural' && reader.readySecs != null && (reader.playing || reader.prepareTarget)) {
    const r = reader.readySecs;
    if (reader.waiting) text = 'Preparing audio…';
    else if (reader.prepareTarget && !reader.playing) text = `Getting ready… ${fmtTime(r)} of ${fmtTime(reader.prepareTarget)} done. Keep this screen open.`;
    else if (r >= 60) text = `${fmtTime(r)} of audio ready ahead · OK to lock the screen`;
    else text = 'Preparing audio ahead…';
  }
  st.textContent = text || '';
  st.classList.toggle('warn', warn);
}

reader.addEventListener('change', () => renderReader(false));
reader.addEventListener('page', () => renderReader(true));
reader.addEventListener('ready', renderStatus);
reader.addEventListener('tick', () => renderReader(false));

$('#play-btn').addEventListener('click', () => reader.toggle());
$('#prev-btn').addEventListener('click', () => reader.jumpSentence(-1));
$('#next-btn').addEventListener('click', () => reader.jumpSentence(1));

let sliding = false;
$('#page-slider').addEventListener('input', (e) => {
  sliding = true;
  $('#page-label').textContent = `Page ${e.target.value} of ${reader.book.pageCount}`;
});
$('#page-slider').addEventListener('change', (e) => {
  sliding = false;
  reader.goTo(Number(e.target.value) - 1, 0);
});

const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3];
const speedLabel = (s) => `${s}×`;
$('#speed-btn').addEventListener('click', async () => {
  const v = await sheet({ title: 'Reading speed', items: SPEEDS.map((s) => ({ label: speedLabel(s), value: s, check: s === reader.rate })) });
  if (v) reader.setRate(v);
});

$('#sleep-btn').addEventListener('click', async () => {
  const v = await sheet({
    title: 'Sleep timer',
    items: [
      { label: 'Off', value: 'off', check: !reader.sleepEnd && !reader.sleepAtPageEnd && !reader.sleepAtChapterEnd },
      ...[5, 10, 15, 30, 45, 60, 90].map((m) => ({ label: `${m} minutes`, value: m })),
      { label: 'At the end of this page', value: 'page', check: reader.sleepAtPageEnd },
      reader.book.chapters?.length ? { label: 'At the end of this chapter', value: 'chapter', check: reader.sleepAtChapterEnd } : null,
    ],
  });
  if (v === 'off') reader.setSleep(null);
  else if (v) reader.setSleep(v);
});

$('#reader-menu-btn').addEventListener('click', async () => {
  const b = reader.book;
  const neural = reader.mode() === 'neural';
  const v = await sheet({
    title: b.title,
    items: [
      { label: 'Chapters…', sub: b.selected ? `Reading ${b.selected.length} of ${b.chapters.length} chapters` : 'Pick which chapters to read', value: 'chapters' },
      { label: 'Add a chapter here', sub: `Starts a chapter at page ${reader.page + 1}`, value: 'addch' },
      neural ? { label: 'Get ready to listen…', sub: 'Make audio ahead so it plays with the screen locked', value: 'prepare' } : null,
      { label: 'Voice…', sub: neural ? voiceById(reader.voiceId)?.label : 'iPhone voice', value: 'voice' },
      { label: 'Go to page…', value: 'goto' },
      { label: b.stopAfterPage ? `Stop after page ${b.stopAfterPage}…` : 'Stop after page…', value: 'stop' },
      { label: showingImage ? 'Show text' : 'Show page picture', value: 'image' },
      { label: 'Larger text', value: 'bigger' },
      { label: 'Smaller text', value: 'smaller' },
    ].filter(Boolean),
  });
  if (v === 'chapters') openChapters();
  else if (v === 'addch') addChapterHere();
  else if (v === 'prepare') prepareMenu();
  else if (v === 'voice') voiceMenu();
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
  } else if (v === 'bigger' || v === 'smaller') {
    fontSize = Math.max(14, Math.min(34, fontSize + (v === 'bigger' ? 2 : -2)));
    document.documentElement.style.setProperty('--font-size', fontSize + 'px');
    try { localStorage.setItem('pr-font', fontSize); } catch {}
    highlight(true);
  }
});

async function prepareMenu() {
  const v = await sheet({
    title: 'Get ready to listen',
    text: 'Keep Pocket Reader open while it makes the audio. Then you can lock the screen and listen without stopping.',
    items: [
      { label: '15 minutes ahead', value: 15 },
      { label: '30 minutes ahead', value: 30 },
      { label: '1 hour ahead', value: 60 },
      { label: '2 hours ahead', value: 120 },
      reader.prepareTarget ? { label: 'Stop getting ready', value: 'cancel', danger: true } : null,
    ].filter(Boolean),
  });
  if (v === 'cancel') reader.cancelPrepare();
  else if (v) reader.prepare(v);
}

async function voiceMenu() {
  const have = await downloadedVoiceIds();
  const v = await sheet({
    title: 'Voice',
    text: 'Natural voices run on your phone and keep reading with the screen locked. Each one downloads once.',
    items: [
      ...BUILT_IN_VOICES.map((x) => ({
        label: x.label,
        sub: have.includes(x.id) ? 'On this phone' : `Download about ${x.size} MB`,
        value: x.id, check: reader.voiceId === x.id,
      })),
      { label: 'iPhone voice', sub: 'No download, but it stops when the screen locks', value: SYSTEM_VOICE, check: reader.voiceId === SYSTEM_VOICE },
    ],
  });
  if (!v) return;
  if (v === SYSTEM_VOICE) {
    const voices = (window.speechSynthesis?.getVoices() || []).filter((x) => x.lang.startsWith('en'));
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
  return ((r.end - r.page + 1) * avg) / reader.charsPerSecond / reader.rate;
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
      (b.chaptersFrom === 'bookmarks' ? 'From the PDF’s bookmarks. ' : b.chaptersFrom === 'headings' ? 'Found from headings in the text. ' : '') +
      'Tick the chapters you want; reading skips the rest. Tap a name to go there.';
  }
  $('#ch-empty').hidden = !!rs.length || !!finding;
  for (const r of rs) {
    const on = !sel || sel.includes(r.index);
    const check = el('button', { class: 'ch-check', role: 'checkbox', 'aria-checked': String(on), 'aria-label': `Read ${r.title}` }, el('span', {}, on ? '✓' : ''));
    check.addEventListener('click', () => toggleChapter(r.index));
    const pages = r.end > r.page ? `Pages ${r.page + 1}–${r.end + 1}` : `Page ${r.page + 1}`;
    const main = el('button', { class: 'ch-main' },
      el('div', { class: 'ch-title' }, r.title),
      el('div', { class: 'ch-sub' }, r.index === now ? el('span', { class: 'ch-now' }, 'Now reading · ') : null,
        `${pages} · about ${fmtTime(chapterMinutes(r))}`));
    main.addEventListener('click', () => { closeChapters(); reader.goTo(r.page, 0); });
    const more = el('button', { class: 'icon-btn', 'aria-label': 'Chapter options' }, '⋯');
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
      { label: 'Rename', value: 'rename' },
      { label: 'Remove this chapter mark', sub: 'Its pages join the chapter before', value: 'delete', danger: true },
    ],
  });
  if (v === 'only') { setSelection([i]); $('#ch-play').click(); }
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
  busy('Finding the page…');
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
        el('button', { 'aria-label': 'Move earlier', onclick: () => move(-1), disabled: i === 0 }, '‹'),
        el('span', { class: 'num' }, String(i + 1)),
        el('button', { 'aria-label': 'Move later', onclick: () => move(1), disabled: i === scanPages.length - 1 }, '›'))));
  });
  $('#scan-done').disabled = !scanPages.length;
}

// Corner editor
let editCanvas = null, editScale = 1, editOffset = { x: 0, y: 0 }, editCorners = [], editRotation = 0;

async function openEditor(page) {
  editing = page;
  show('editor');
  busy('Loading…');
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
  const label = document.createElementNS(ns, 'text');
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4, cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  label.setAttribute('x', cx); label.setAttribute('y', cy);
  label.setAttribute('fill', '#fff'); label.setAttribute('font-size', '34'); label.setAttribute('text-anchor', 'middle');
  label.setAttribute('dominant-baseline', 'middle');
  label.setAttribute('transform', `rotate(${-editRotation * 90} ${cx} ${cy})`);
  label.textContent = '↑';
  svg.append(label);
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
      busy(`Reading page ${i + 1} of ${scanPages.length}…`);
      const p = scanPages[i];
      const src = await fileToCanvas(p.file);
      const flat = cleanUp(straighten(src, p.corners, p.rotation, 2200));
      src.width = src.height = 0;
      const blob = await canvasToBlob(flat, 'image/jpeg', 0.82);
      const text = await recognize(flat, flat.width, flat.height);
      flat.width = flat.height = 0;
      out.push({ blob, text });
    }
    busy('Saving…');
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

// ---------------- Start ----------------

async function start() {
  try { await navigator.storage?.persist?.(); } catch {}
  await books.ensureWelcome();
  await renderLibrary();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) reader.savePosition(); });
start();
