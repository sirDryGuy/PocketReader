// Library: adding books and getting each page's text (cached).
import * as db from './db.js';
import { openPDF, pdfTitle, pageTextLayer, renderPage, letterCount } from './pdfdoc.js';
import { recognize } from './ocr.js';
import { cleanPlain } from './text.js';
import * as chapters from './chapters.js';
import { paginate } from './ebooks.js';

const docs = new Map(); // bookId → Promise<PDFDocumentProxy>
const inflight = new Map(); // `${id}:${page}` → Promise<string>

export async function listBooks() {
  const books = await db.all('books');
  return books.sort((a, b) => (b.opened || b.created) - (a.opened || a.created));
}

export const getBook = (id) => db.get('books', id);
export const saveBook = (book) => db.put('books', book);

export async function addPDF(file) {
  const doc = await openPDF(file);
  const id = db.newId();
  const name = (file.name || 'Document').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');
  const book = {
    id, kind: 'pdf', title: await pdfTitle(doc, name), pageCount: doc.numPages,
    created: Date.now(), opened: 0, page: 0, sentence: 0, stopAfterPage: null,
  };
  book.chapters = await chapters.fromOutline(doc);
  book.chaptersFrom = book.chapters.length ? 'bookmarks' : null;
  await db.put('files', file, id);
  await db.put('books', book);
  docs.set(id, Promise.resolve(doc));
  return book;
}

/** Saves scanned pages (JPEG blobs + recognized text) as a book. */
export async function addScan(title, pages) {
  const id = db.newId();
  for (let i = 0; i < pages.length; i++) {
    await db.put('images', pages[i].blob, `${id}:${i}`);
    await db.put('texts', pages[i].text, `${id}:${i}`);
  }
  const book = {
    id, kind: 'scan', title, pageCount: pages.length,
    created: Date.now(), opened: 0, page: 0, sentence: 0, stopAfterPage: null,
  };
  book.chapters = await chapters.fromText(async (i) => pages[i].text, pages.length);
  book.chaptersChecked = true;
  book.chaptersFrom = 'headings';
  await db.put('books', book);
  return book;
}

/** Adds one more photographed page to the end of a scanned book ("Snap the next page"). */
export async function addScanPage(book, blob, text) {
  const i = book.pageCount;
  await db.put('images', blob, `${book.id}:${i}`);
  await db.put('texts', text, `${book.id}:${i}`);
  book.pageCount = i + 1;
  await db.put('books', book);
  return i;
}

export async function addText(title, pageTexts) {
  const id = db.newId();
  for (let i = 0; i < pageTexts.length; i++) await db.put('texts', pageTexts[i], `${id}:${i}`);
  const book = {
    id, kind: 'text', title, pageCount: pageTexts.length,
    created: Date.now(), opened: 0, page: 0, sentence: 0, stopAfterPage: null,
  };
  await db.put('books', book);
  return book;
}

/**
 * Saves a book that came as text (EPUB, Gutenberg text, an article, pasted text): `parsed` is
 * {title, author, sections}. Pages are about a printed page each; each section starts a chapter.
 */
export async function addTextBook(parsed, extra = {}) {
  const { pages, chapters: found } = paginate(parsed);
  const id = db.newId();
  if (parsed.cover) await db.put('images', parsed.cover, `${id}:cover`);
  await db.putMany('texts', pages.map((t, i) => [`${id}:${i}`, t]));
  const list = chapters.normalize(found);
  const book = {
    id, kind: 'text', title: (parsed.title || 'Untitled').slice(0, 200), author: parsed.author || '', pageCount: pages.length,
    created: Date.now(), opened: 0, page: 0, sentence: 0, stopAfterPage: null,
    chapters: list, chaptersFrom: list.length ? 'book' : null, chaptersChecked: true, ...extra,
  };
  await db.put('books', book);
  return book;
}

function getDoc(book) {
  if (!docs.has(book.id)) {
    const p = db.get('files', book.id).then((blob) => {
      if (!blob) throw new Error('This PDF is missing from storage.');
      return openPDF(blob);
    });
    p.catch(() => docs.delete(book.id));
    docs.set(book.id, p);
  }
  return docs.get(book.id);
}

export function closeDocs() {
  for (const [id, p] of docs) p.then((d) => d.destroy()).catch(() => {});
  docs.clear();
}

/** Text of one page. Image-only PDF pages are read with OCR. `onOCR` is called when OCR starts. */
export function pageText(book, index, onOCR) {
  const key = `${book.id}:${index}`;
  if (inflight.has(key)) return inflight.get(key);
  if (onOCR === false) return quickText(book, index);
  const p = (async () => {
    const cached = await db.get('texts', key);
    if (typeof cached === 'string') return cached;
    if (book.kind !== 'pdf') return '';
    const doc = await getDoc(book);
    let text = await pageTextLayer(doc, index);
    if (letterCount(text) < 40) {
      onOCR?.(0);
      const canvas = await renderPage(doc, index, 2000);
      const ocr = await recognize(canvas, canvas.width, canvas.height, onOCR);
      if (ocr.length >= text.length) text = ocr;
      canvas.width = canvas.height = 0;
    }
    await db.put('texts', text, key);
    return text;
  })();
  inflight.set(key, p);
  p.finally(() => inflight.delete(key));
  return p;
}

/** A page's text without OCR (for scanning a whole book quickly). Image-only pages give ''. */
async function quickText(book, index) {
  const key = `${book.id}:${index}`;
  const cached = await db.get('texts', key);
  if (typeof cached === 'string') return cached;
  if (book.kind !== 'pdf') return '';
  const text = await pageTextLayer(await getDoc(book), index);
  if (letterCount(text) < 40) return '';
  await db.put('texts', text, key);
  return text;
}

/**
 * Finds chapters: the PDF's bookmarks first, then headings in the text.
 * Saves them on the book and returns them.
 */
export async function findChapters(book, onProgress, shouldStop) {
  let list = [];
  let from = null;
  if (book.kind === 'pdf') {
    list = await chapters.fromOutline(await getDoc(book));
    if (list.length) from = 'bookmarks';
  }
  if (!list.length) {
    const found = await chapters.fromText((i) => pageText(book, i, false), book.pageCount, onProgress, shouldStop);
    if (found == null) return null; // stopped
    list = found;
    from = 'headings';
  }
  // Keep the listener's own chapters.
  const own = (book.chapters || []).filter((c) => c.own);
  book.chapters = chapters.normalize([...own, ...list.filter((c) => !own.some((o) => o.page === c.page))]);
  book.chaptersFrom = from;
  book.chaptersChecked = true;
  book.selected = null;
  await db.put('books', book);
  return book.chapters;
}

/**
 * A small picture for the library: an EPUB's cover, a scan's first page, or a PDF's first page
 * (drawn once and kept). null when the book has none.
 */
export async function coverImage(book) {
  const kept = await db.get('images', `${book.id}:cover`);
  if (kept) return kept;
  if (book.kind === 'scan') return db.get('images', `${book.id}:0`);
  if (book.kind !== 'pdf' || book.noCover) return null;
  try {
    const canvas = await renderPage(await getDoc(book), 0, 160);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
    canvas.width = canvas.height = 0;
    if (blob) await db.put('images', blob, `${book.id}:cover`);
    return blob;
  } catch {
    book.noCover = true;
    return null;
  }
}

/** A picture of the page, for the "show page" view. Returns a Blob or canvas. */
export async function pageImage(book, index) {
  if (book.kind === 'scan') return db.get('images', `${book.id}:${index}`);
  if (book.kind === 'pdf') return renderPage(await getDoc(book), index, 1400);
  return null;
}

export async function deleteBook(id) {
  docs.get(id)?.then((d) => d.destroy()).catch(() => {});
  docs.delete(id);
  await db.deleteBook(id);
}

export async function ensureWelcome() {
  const flag = localStorageGet('pr-welcomed');
  if (flag) return;
  // The flag is set only once the book is saved, so leaving the app mid-way doesn't lose it.
  if (!(await db.all('books')).length) await addWelcome();
  localStorageSet('pr-welcomed', '1');
}

export const addWelcome = () => addText('Welcome to Pocket Reader', WELCOME.map(cleanPlain));

function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

const WELCOME = [
`Welcome to Pocket Reader

Pocket Reader reads books out loud. Press the big play button at the bottom of the screen and it starts reading from where you left off. The sentence it is reading lights up, so you can follow along.

Tap any sentence to jump there. The arrows next to the play button skip back or ahead one sentence, and the slider moves through the pages.

The button on the left sets the speed. The moon on the right is a sleep timer. When time runs out, reading stops.`,
`Listening with the screen locked

The first time you press play, Pocket Reader downloads a natural voice, about sixty megabytes. After that it works without the internet.

The voice runs on your phone and turns the book into audio a few pages ahead of where you are listening. That audio keeps playing when you lock the screen, just like music, and you can pause or skip from the lock screen or your headphones.

The status line above the slider shows how much is ready. Before a long walk or drive, open the menu and choose Get ready to listen, so a good stretch of the book is prepared before you lock the phone.`,
`Reading a real book

Go back to your library and tap Scan. Take a photo of each page. Pocket Reader finds the page edges and straightens the page, and you can drag the corners if it guessed wrong. When you are done, tap Make book. The words on each page are recognized right on your phone.

Already have a PDF? Tap Open PDF and pick it from Files.

To keep a reading, tap the download button at the top of a book. You can save a video of the text, with each sentence highlighted as it is read, to your Photos, or save just the audio to Files.

Tip: add Pocket Reader to your Home Screen from the Safari share button, so it opens full screen like a normal app.`,
];
