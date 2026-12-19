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

// ---------- Who is speaking ----------
// For giving each character their own voice: works out who says each quote from "said Elizabeth",
// "Darcy replied", a name in the narration around it, or the turns of a two-person conversation.

const SAY = 'said|says|asked|asks|replied|replies|answered|cried|whispered|shouted|called|exclaimed|added|continued|murmured|returned|observed|rejoined|remarked|began|went on|muttered|snapped|laughed|sighed|insisted|declared|repeated|demanded|told|explained|admitted|agreed|protested|interrupted|suggested|wondered|groaned|yelled|screamed|answered';
const MALE = /^(mr|sir|lord|king|prince|father|uncle|brother|master|mister|monsieur|herr|señor|don|captain|colonel|general|major|sergeant)\.?$/i;
const FEMALE = /^(mrs|ms|miss|lady|queen|princess|mother|aunt|sister|madame|mme|mlle|frau|señora|dame)\.?$/i;
const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 'm', 'f' or null for each name, from titles ("Mrs Bennet") and the he/she that follow it in the book. */
export async function guessGenders(names, pageCount, pageText, onProgress) {
  const score = new Map(names.map((n) => [n, 0])); // > 0 male, < 0 female
  const re = names.length ? new RegExp(`(?:\\b(\\p{L}+)\\.?\\s+)?\\b(${names.map(escape).sort((a, b) => b.length - a.length).join('|')})\\b([^.!?”"]{0,80})`, 'gu') : null;
  if (!re) return {};
  for (let p = 0; p < pageCount; p++) {
    if (p % 20 === 0) { onProgress?.(p / pageCount); await new Promise((r) => setTimeout(r, 0)); }
    const text = await pageText(p).catch(() => '');
    if (!text) continue;
    for (const m of text.matchAll(re)) {
      const [, title, name, after] = m;
      let s = 0;
      if (title && MALE.test(title)) s += 3;
      if (title && FEMALE.test(title)) s -= 3;
      // "he"/"she" after the name usually mean that person ("Darcy smiled and he…"); "him"/"her" are often
      // someone else ("Darcy looked at her"), so they don't count.
      const he = (after.match(/\b(he|himself)\b/gi) || []).length + 0.5 * (after.match(/\bhis\b/gi) || []).length;
      const she = (after.match(/\b(she|herself)\b/gi) || []).length + 0.5 * (after.match(/\bhers\b/gi) || []).length;
      s += Math.sign(he - she);
      score.set(name, (score.get(name) || 0) + s);
    }
  }
  onProgress?.(1);
  const out = {};
  for (const [n, s] of score) out[n] = s >= 2 ? 'm' : s <= -2 ? 'f' : null;
  return out;
}

/**
 * Who speaks each quote on a page: Map(sentence index → name, or '' when unknown). `names` are the
 * book's people; `carry` holds the last speakers from the page before ({last: [older, newer]}), and
 * is updated for the next page.
 */
export function attributeSpeakers(content, names, carry = { last: [] }, genders = {}) {
  const out = new Map();
  if (!names.length || !content.sentences.length) return out;
  const nameAlt = names.map(escape).sort((a, b) => b.length - a.length).join('|');
  const T = '(?:(?:Mr|Mrs|Ms|Miss|Dr|Sir|Lady|Lord|Captain|Aunt|Uncle)\\.?\\s+)?';
  const after = new RegExp(`(?:${SAY})\\s+${T}(${nameAlt})\\b`, 'u');           // “…,” said Elizabeth
  const before = new RegExp(`\\b(${nameAlt})\\s+(?:had\\s+)?(?:${SAY})\\b`, 'u');  // Elizabeth said, “…”
  const pronoun = new RegExp(`(?:${SAY})\\s+(he|she)\\b|\\b(he|she)\\s+(?:${SAY})\\b`, 'iu');
  const anyName = new RegExp(`\\b(${nameAlt})\\b`, 'u');
  const last = carry.last || [];
  const push = (n) => { if (!n) return; if (last[last.length - 1] !== n) last.push(n); while (last.length > 2) last.shift(); };
  // Paragraphs: runs of sentences up to each paragraph end.
  const ends = [...content.paragraphEnds].sort((a, b) => a - b);
  if (!ends.length || ends[ends.length - 1] < content.sentences.length - 1) ends.push(content.sentences.length - 1);
  let start = 0;
  for (const end of ends) {
    if (end < start) continue;
    const text = content.text.slice(content.sentences[start].start, content.sentences[end].end);
    const hasQuote = /[“"«]/.test(text);
    if (hasQuote) {
      // The words outside the quotation marks.
      const narration = text.replace(/[“"«][^”"»]*(?:[”"»]|$)/g, ' … ');
      let who = narration.match(after)?.[1] || narration.match(before)?.[1] || null;
      const pr = !who && narration.match(pronoun);
      if (pr) {
        // "she said": the woman named here, or the last woman to speak (likewise for "he").
        const g = /she/i.test(pr[1] || pr[2]) ? 'f' : 'm';
        const fits = (n) => !genders[n] || genders[n] === g;
        const named = narration.match(anyName)?.[1];
        // Otherwise, in a back-and-forth between two people, it's the other one's turn.
        who = (named && fits(named) ? named : null) || [...last].reverse().find((n) => genders[n] === g)
          || (last.length === 2 && fits(last[0]) ? last[0] : null) || [...last].reverse().find(fits) || null;
      }
      if (!who) {
        const named = narration.match(anyName)?.[1];
        if (named && narration.replace(/[\s….,;:!?—–-]/g, '').length > 3) who = named;
      }
      // Only a quote, no narration: the other person in a two-way conversation.
      if (!who && narration.replace(/[\s….,;:!?—–-]/g, '').length === 0 && last.length === 2) who = last[0];
      push(who);
      for (let i = start; i <= end; i++) out.set(i, who || '');
    }
    start = end + 1;
  }
  carry.last = last;
  return out;
}

/** The pitch of a voice in Hz (the median over its voiced parts), for telling high from low voices. */
export function pitchOf(pcm, rate) {
  const frame = 1024, minLag = Math.floor(rate / 400), maxLag = Math.floor(rate / 70);
  const f0s = [];
  for (let at = 0; at + frame + maxLag < pcm.length; at += frame / 2) {
    let energy = 0;
    for (let k = 0; k < frame; k++) energy += pcm[at + k] * pcm[at + k];
    if (energy / frame < 1e-4) continue;
    let best = 0, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0, e2 = 0;
      for (let k = 0; k < frame; k++) { s += pcm[at + k] * pcm[at + k + lag]; e2 += pcm[at + k + lag] * pcm[at + k + lag]; }
      const r = s / Math.sqrt(energy * e2 || 1);
      if (r > best) { best = r; bestLag = lag; }
    }
    if (best > 0.6) f0s.push(rate / bestLag);
  }
  if (!f0s.length) return null;
  f0s.sort((a, b) => a - b);
  return f0s[Math.floor(f0s.length / 2)];
}
