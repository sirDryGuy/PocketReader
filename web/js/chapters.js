// Chapters: found from a PDF's bookmarks, or from headings such as "Chapter 3" at the top of pages.
// A book stores chapters as [{title, page}] (sorted by page) and the chosen ones as `selected`
// (an array of chapter indexes, or null for "read everything").

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty'];
const NUM = `(\\d{1,3}|[ivxlc]{1,7}|(?:${WORDS.join('|')})(?:[\\s-](?:${WORDS.slice(1, 10).join('|')}))?)`;
const HEADING = new RegExp(`^(chapter|chap\\.|part|book|section|letter|act)\\s+${NUM}\\b\\s*[.:—–-]?\\s*(.{0,80})$`, 'i');
const NAMED = /^(prologue|epilogue|introduction|preface|foreword|afterword|conclusion|interlude|appendix(?:\s+[a-z0-9]{1,4})?|acknowledge?ments|author'?s note|a note on the text)\s*[.:]?$/i;

function romanValue(s) {
  const map = { i: 1, v: 5, x: 10, l: 50, c: 100 };
  let total = 0;
  const t = s.toLowerCase();
  for (let i = 0; i < t.length; i++) {
    const v = map[t[i]], n = map[t[i + 1]] || 0;
    if (!v) return NaN;
    total += v < n ? -v : v;
  }
  return total;
}

function numberValue(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (/^[ivxlc]+$/i.test(s)) return romanValue(s);
  const parts = s.toLowerCase().split(/[\s-]/);
  return parts.reduce((sum, w) => sum + Math.max(0, WORDS.indexOf(w)), 0);
}

const titleCase = (s) => s.toLowerCase()
  .replace(/(^|[\s(“"'-])(\p{L})/gu, (m, a, c) => a + c.toUpperCase())
  .replace(/\b(Chapter|Part|Book|Section|Act|Letter|Appendix)\s+([ivxlc]+)\b/gi, (m, w, n) => `${w} ${n.toUpperCase()}`);

function tidy(s) {
  s = s.replace(/\s+/g, ' ').trim();
  // ALL-CAPS headings read better in normal case.
  if (s.length > 3 && s === s.toUpperCase() && /[A-Z]{3}/.test(s)) s = titleCase(s);
  return s;
}

/** Chapters from the PDF's bookmarks (outline). Returns [] if there are none. */
export async function fromOutline(doc) {
  let outline;
  try { outline = await doc.getOutline(); } catch { return []; }
  if (!outline || !outline.length) return [];
  // A single top-level entry (often the book's title) usually holds the real chapters.
  let items = outline;
  while (items.length === 1 && items[0].items?.length) items = items[0].items;
  if (items.length < 3) {
    const flat = items.flatMap((it) => [it, ...(it.items || [])]);
    if (flat.length > items.length) items = flat;
  }
  const out = [];
  for (const it of items) {
    try {
      let dest = it.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (!Array.isArray(dest) || !dest[0]) continue;
      const ref = dest[0];
      const page = typeof ref === 'number' ? ref : await doc.getPageIndex(ref);
      const title = tidy(it.title || '');
      if (title && page >= 0) out.push({ title, page });
    } catch {}
  }
  return normalize(out);
}

/** Looks for chapter headings near the top of a page's text. Returns {title, num?} or null. */
export function headingOf(text) {
  const paras = (text || '').split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // A contents page lists many chapters: don't treat it as the start of one.
  const listed = paras.filter((p) => HEADING.test(p.slice(0, 90)) || NAMED.test(p)).length;
  if (listed >= 3) return null;
  for (let i = 0; i < Math.min(3, paras.length); i++) {
    const p = paras[i];
    if (p.length > 120) break; // reached the body text
    const m = p.match(HEADING);
    if (m) {
      const label = tidy(`${m[1]} ${m[2]}`);
      let rest = tidy(m[3] || '');
      // "Chapter 3" on its own, with the chapter's name in the next short paragraph.
      const next = paras[i + 1];
      if (!rest && next && next.length < 70 && !/[.!?,;]$/.test(next)) rest = tidy(next);
      if (rest && /[a-z]{3,}.*[.!?]$/.test(rest) && rest.length > 50) rest = ''; // that's a sentence, not a title
      return { title: rest ? `${label}: ${rest}` : label, kind: m[1].toLowerCase(), num: numberValue(m[2]) };
    }
    if (NAMED.test(p)) return { title: tidy(p.replace(/[.:]$/, '')), kind: 'named' };
  }
  // A bare number or Roman numeral alone at the top ("IV"), followed by body text.
  if (paras.length > 1 && /^([0-9]{1,3}|[IVXLC]{1,7})\.?$/.test(paras[0]) && paras[1].length > 60) {
    return { title: paras[0].replace(/\.$/, ''), kind: 'bare', num: numberValue(paras[0].replace(/\.$/, '')) };
  }
  return null;
}

/**
 * Chapters from page text. `getText(i)` returns a page's text ('' to skip).
 * `onProgress(done, total)` is called as pages are checked.
 */
export async function fromText(getText, pageCount, onProgress, shouldStop) {
  const found = [];
  for (let i = 0; i < pageCount; i++) {
    if (shouldStop?.()) return null;
    let text = '';
    try { text = await getText(i); } catch {}
    const h = headingOf(text);
    if (h) found.push({ ...h, page: i });
    if (i % 5 === 0) onProgress?.(i + 1, pageCount);
  }
  onProgress?.(pageCount, pageCount);
  // Bare numbers are only trusted when they count up like chapters (1, 2, 3…).
  const bare = found.filter((f) => f.kind === 'bare');
  let keepBare = false;
  if (bare.length >= 3) {
    let ups = 0;
    for (let i = 1; i < bare.length; i++) if (bare[i].num === bare[i - 1].num + 1) ups++;
    keepBare = ups >= (bare.length - 1) * 0.7;
  }
  const chosen = found.filter((f) => f.kind !== 'bare' || keepBare);
  // The same numbered heading twice (e.g. a running header) — keep the first.
  const seen = new Set();
  const out = [];
  for (const f of chosen) {
    const key = f.num != null ? `${f.kind}:${f.num}` : f.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: f.kind === 'bare' ? `Chapter ${f.title}` : f.title, page: f.page });
  }
  return normalize(out);
}

/** Sorted, one chapter per page, and a "Beginning" entry if the first chapter starts later on. */
export function normalize(list) {
  const byPage = new Map();
  for (const c of [...list].sort((a, b) => a.page - b.page)) if (!byPage.has(c.page)) byPage.set(c.page, c);
  const out = [...byPage.values()];
  if (out.length && out[0].page > 0) out.unshift({ title: 'Beginning', page: 0 });
  return out.length > 1 || out.some((c) => c.own) ? out : [];
}

/** Chapters with their last page filled in: [{title, page, end}]. */
export function ranges(book) {
  const ch = book.chapters || [];
  return ch.map((c, i) => ({ ...c, index: i, end: i + 1 < ch.length ? Math.max(c.page, ch[i + 1].page - 1) : book.pageCount - 1 }));
}

/** Index of the chapter containing `page`, or -1. */
export function chapterAt(book, page) {
  const ch = book.chapters || [];
  let idx = -1;
  for (let i = 0; i < ch.length; i++) if (ch[i].page <= page) idx = i;
  return idx;
}

/** Whether `page` should be read, given the chapters the listener picked. */
export function pageAllowed(book, page) {
  // Front and back matter (cover, contents… index, notes), unless switched off for this book.
  const m = book.matter;
  if (m?.on && (page < m.start || page >= m.end)) return false;
  if (!book.selected || !book.chapters?.length) return true;
  const i = chapterAt(book, page);
  return i < 0 ? book.selected.includes(0) : book.selected.includes(i);
}
