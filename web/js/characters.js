// People and places: names that come up often in a book, found from capitalised words that aren't
// at the start of a sentence and hardly ever appear in lower case. No dictionary or internet needed.

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'sir', 'lady', 'lord', 'madame', 'monsieur', 'captain', 'colonel',
  'professor', 'uncle', 'aunt', 'father', 'mother', 'saint', 'st', 'king', 'queen', 'prince', 'princess', 'general', 'major',
  'lieutenant', 'sergeant', 'doctor', 'mister', 'master', 'mme', 'mlle', 'herr', 'frau', 'don', 'señor', 'señora']);
const NOT_NAMES = new Set(['i', 'god', 'chapter', 'part', 'book', 'volume', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october',
  'november', 'december', 'christmas', 'english', 'french', 'german', 'oh', 'ah', 'yes', 'no', 'ok', 'okay', 'the', 'a', 'an',
  'heaven', 'heavens', 'gutenberg', 'project', 'ebook', 'ebooks', 'contents', 'prologue', 'epilogue', 'note', 'notes']);

/**
 * Scans the book's pages (text only, no OCR) and returns [{name, count, page}] sorted by how often
 * each is mentioned. `pageText(i)` gives a page's text; `onProgress(f)` is told how far it's got.
 */
export async function findNames(pageCount, pageText, onProgress, shouldStop) {
  const cap = new Map();      // word → {mid, page}
  const lower = new Map();    // word → times seen in lower case
  const pairs = new Map();    // "First Last" → {n, page}
  for (let p = 0; p < pageCount; p++) {
    if (shouldStop?.()) return null;
    if (p % 20 === 0) { onProgress?.(p / pageCount); await new Promise((r) => setTimeout(r, 0)); }
    const text = await pageText(p).catch(() => '');
    if (!text) continue;
    const tokens = text.match(/[\p{L}’'-]+|[.!?:;"“”«»—]+/gu) || [];
    let start = true;   // at the start of a sentence (or a quote), where any word has a capital
    let prev = null;    // the name just before, for "First Last"
    for (const t of tokens) {
      if (!/\p{L}/u.test(t)) { if (/[.!?:"“”«»—]/.test(t)) start = true; prev = null; continue; }
      const w = t.replace(/[’'](s|ll|ve|m|re|d|t)$/i, '').replace(/^[’'-]+|[’'-]+$/g, '');
      if (w.length < 2) { start = false; prev = null; continue; }
      const first = w[0];
      if (first === first.toLowerCase()) {
        lower.set(w, (lower.get(w) || 0) + 1);
        start = false; prev = null; continue;
      }
      const key = w.toLowerCase();
      if (w === w.toUpperCase() || NOT_NAMES.has(key) || TITLES.has(key)) { start = false; prev = null; continue; }
      const e = cap.get(w) || { mid: 0, page: p };
      if (!start) e.mid++;
      cap.set(w, e);
      if (prev && !start) {
        const pair = `${prev} ${w}`;
        const q = pairs.get(pair) || { n: 0, page: p };
        q.n++;
        pairs.set(pair, q);
      }
      prev = w;
      start = false;
    }
  }
  const min = Math.max(3, Math.round(pageCount / 60));
  const isName = (w, e) => e.mid >= min && (lower.get(w.toLowerCase()) || 0) <= e.mid * 0.1;
  const out = [];
  for (const [w, e] of cap) if (isName(w, e)) out.push({ name: w, count: e.mid, page: e.page });
  for (const [pair, q] of pairs) {
    const [a, b] = pair.split(' ');
    if (q.n >= min && cap.has(a) && cap.has(b) && isName(a, cap.get(a)) && isName(b, cap.get(b))) out.push({ name: pair, count: q.n, page: q.page });
  }
  // "Moby" and "Dick" on their own, when they're nearly always "Moby Dick": keep just the pair.
  const pairNames = out.filter((x) => x.name.includes(' '));
  const kept = out.filter((x) => x.name.includes(' ') || !pairNames.some((pr) => pr.name.split(' ').includes(x.name) && pr.count >= x.count * 0.75));
  onProgress?.(1);
  return kept.sort((a, b) => b.count - a.count).slice(0, 60);
}
