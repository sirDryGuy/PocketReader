// Page text: reading order for OCR / PDF lines, paragraph assembly and sentence splitting.
// Lines use normalized coordinates (0..1, origin top-left): {text, minX, maxX, top, bottom}.
import { readTextbook } from './textbook.js';

const isLetter = (c) => /\p{L}/u.test(c);
const isUpper = (c) => !!c && isLetter(c) && c === c.toUpperCase() && c !== c.toLowerCase();
const isLower = (c) => !!c && isLetter(c) && c === c.toLowerCase() && c !== c.toUpperCase();

export function isFurniture(s) {
  const t = s.trim();
  if (/^[\divxlcIVXLC\s\-–—.]{1,10}$/.test(t)) return true;
  if (t.length >= 70) return false;
  const letters = [...t].filter(isLetter).join('');
  const shouting = letters.length > 0 && letters === letters.toUpperCase();
  const numbered = /^\d{1,4}\s+\S|\S\s+\d{1,4}$/.test(t);
  return shouting && numbered;
}

function isEndOfThought(s) {
  const t = (s || '').trim();
  if (!t) return true;
  return '.!?:"”’)'.includes(t[t.length - 1]);
}

/** Plain text lines (e.g. pasted text) → lines with paragraph breaks on blank lines. */
export function plainLines(raw) {
  const out = [];
  let pending = false;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) { pending = true; continue; }
    out.push({ text: t, breakBefore: pending });
    pending = false;
  }
  return out;
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function rows(lines, lineH) {
  const result = [];
  for (const line of [...lines].sort((a, b) => a.top - b.top)) {
    const mid = (line.top + line.bottom) / 2;
    const last = result[result.length - 1];
    if (last) {
      const ref = last[0];
      if (Math.abs((ref.top + ref.bottom) / 2 - mid) < lineH * 0.5) {
        last.push(line);
        last.sort((a, b) => a.minX - b.minX);
        continue;
      }
    }
    result.push([line]);
  }
  return result;
}

function findGutter(items) {
  const cands = items.filter((l) => l.maxX - l.minX < 0.6);
  let best = null;
  for (let x = 0.3; x <= 0.7001; x += 0.01) {
    const cover = cands.filter((l) => l.minX < x && l.maxX > x).length;
    if (!best || cover < best.cover) best = { x, cover };
  }
  if (!best || best.cover > Math.max(1, Math.floor(cands.length / 25))) return null;
  return best.x;
}

/** Puts positioned lines in reading order, handling two columns, headers and page numbers. */
export function order(input) {
  if (!input.length) return [];
  const lineH = Math.max(median(input.map((l) => l.bottom - l.top)), 0.005);
  let items = [...input];

  const byTop = [...items].sort((a, b) => a.top - b.top);
  if (byTop.length > 3) {
    const head = byTop[0];
    if (head.top < 0.08 && byTop[1].top - head.bottom > lineH * 1.8 && head.text.length < 70 &&
        (/\d/.test(head.text) || head.text === head.text.toUpperCase())) {
      items = items.filter((l) => l !== head);
    }
  }
  const foot = byTop[byTop.length - 1];
  if (byTop.length > 1 && foot.bottom > 0.92 && isFurniture(foot.text)) items = items.filter((l) => l !== foot);

  let groups = [items];
  const narrow = items.filter((l) => l.maxX - l.minX < 0.48);
  if (narrow.length >= 6) {
    const gutter = findGutter(items);
    if (gutter != null) {
      const left = items.filter((l) => l.maxX - l.minX < 0.6 && l.maxX <= gutter + 0.01);
      const right = items.filter((l) => l.maxX - l.minX < 0.6 && l.minX >= gutter - 0.01);
      if (left.length >= 3 && right.length >= 3) {
        const colTop = Math.min(...[...left, ...right].map((l) => l.top));
        const spanning = items.filter((l) => !left.includes(l) && !right.includes(l));
        groups = [spanning.filter((l) => l.top < colTop), left, right, spanning.filter((l) => l.top >= colTop)]
          .filter((g) => g.length);
      }
    }
  }

  const out = [];
  groups.forEach((group, gi) => {
    let prevBottom = null;
    rows(group, lineH).forEach((row, ri) => {
      const text = row.map((l) => l.text).join(' ');
      let brk = false;
      if (ri === 0) brk = gi > 0 && isEndOfThought(out[out.length - 1]?.text);
      else if (prevBottom != null && row[0].top - prevBottom > lineH * 0.9) brk = true;
      out.push({ text, breakBefore: brk });
      prevBottom = Math.max(...row.map((l) => l.bottom));
    });
  });
  return out;
}

/** Joins lines into paragraphs (separated by blank lines), re-joining hyphenated words. */
export function assemble(lines) {
  const lengths = lines.map((l) => l.text.length).sort((a, b) => a - b);
  const typical = lengths.length ? lengths[Math.floor((lengths.length * 3) / 4)] : 0;
  const paragraphs = [];
  let current = '';
  const flush = () => {
    const p = current.trim();
    if (p) paragraphs.push(p);
    current = '';
  };
  lines.forEach((line, i) => {
    const t = line.text.trim();
    if (!t) { flush(); return; }
    if (line.breakBefore) flush();
    if (!current) current = t;
    else if (current.endsWith('-') && isLower(t[0])) current = current.slice(0, -1) + t;
    else current += ' ' + t;
    const short = typical > 20 && t.length < typical * 0.6;
    const nextUpper = i + 1 < lines.length && isUpper(lines[i + 1].text[0]);
    if (short && !t.endsWith('-') && (isEndOfThought(t) || nextUpper)) flush();
  });
  flush();
  return paragraphs.join('\n\n');
}

/** Plain text with its own line breaks (e.g. from a simple PDF) → clean paragraphs. */
export function cleanPlain(raw) {
  const lines = plainLines(raw);
  if (lines.length && isFurniture(lines[0].text)) lines.shift();
  if (lines.length && isFurniture(lines[lines.length - 1].text)) lines.pop();
  return assemble(lines);
}

// ---- Sentences ----

const ABBREV = /(?:\b(?:Mr|Mrs|Ms|Dr|St|Prof|Sr|Jr|Mt|vs|etc|Gen|Col|Capt|Lt|Rev|Hon|No|Vol|Ch|Fig|pp|cf|al)\.|\b(?:e\.g|i\.e)\.|(?:^|\s)[A-Z]\.)\s*$/;

function splitLong(text, start, end) {
  if (end - start <= 280) return [[start, end]];
  const mid = start + (end - start) / 2;
  let best = -1;
  for (let i = start + 60; i < end - 60; i++) {
    const c = text[i];
    if ((c === ',' || c === ';' || c === ':') && text[i + 1] === ' ') {
      if (best < 0 || Math.abs(i - mid) < Math.abs(best - mid)) best = i;
    }
  }
  if (best < 0) return [[start, end]];
  let s2 = best + 1;
  while (s2 < end && /\s/.test(text[s2])) s2++;
  return [...splitLong(text, start, best + 1), ...splitLong(text, s2, end)];
}

/**
 * A page's text split into the sentences the reader speaks one at a time.
 * Returns {text, sentences: [{start, end}], paragraphEnds: Set<index>}.
 */
export function pageContent(text, lang = 'en') {
  text = text || '';
  const sentences = [];
  const paragraphEnds = new Set();
  const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(lang || 'en', { granularity: 'sentence' }) : null;
  const paraRe = /[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g;
  let m;
  while ((m = paraRe.exec(text))) {
    const pStart = m.index;
    const para = m[0];
    let pieces = [];
    if (seg) {
      for (const s of seg.segment(para)) pieces.push([pStart + s.index, pStart + s.index + s.segment.length]);
    } else {
      const re = /[^.!?]+(?:[.!?]+["”’)\]]*|$)\s*/g;
      let mm;
      while ((mm = re.exec(para)) && mm[0]) pieces.push([pStart + mm.index, pStart + mm.index + mm[0].length]);
    }
    // Re-join pieces split after an abbreviation such as "Mr." or an initial.
    const merged = [];
    for (const p of pieces) {
      const prev = merged[merged.length - 1];
      if (prev && ABBREV.test(text.slice(prev[0], prev[1]))) prev[1] = p[1];
      else merged.push([...p]);
    }
    let added = false;
    for (let [s, e] of merged) {
      while (s < e && /\s/.test(text[s])) s++;
      while (e > s && /\s/.test(text[e - 1])) e--;
      if (e <= s || !/[\p{L}\p{N}]/u.test(text.slice(s, e))) continue;
      for (const [a, b] of splitLong(text, s, e)) sentences.push({ start: a, end: b });
      added = true;
    }
    if (added) paragraphEnds.add(sentences.length - 1);
  }
  return { text, sentences, paragraphEnds };
}

export function sentenceText(content, i) {
  const s = content.sentences[i];
  return s ? content.text.slice(s.start, s.end) : '';
}

/** Text tidied for speech: no line breaks, ligatures expanded, maths and tables read as words. */
export function speakable(s) {
  return fixPronunciation(readTextbook(s, textbookMode()))
    .replace(/\s+/g, ' ')
    .replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl').replace(/ﬀ/g, 'ff').replace(/ﬃ/g, 'ffi').replace(/ﬄ/g, 'ffl')
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .trim();
}

// ---------- Pronunciation fixes ----------
// The listener's list of words to say differently ("Hermione" → "Her-my-oh-nee"). Only what's spoken
// changes; the page shows the book's own words.

function textbookMode() {
  try { return JSON.parse(localStorage.getItem('pr-settings') || '{}').textbook || 'auto'; } catch { return 'auto'; }
}

let fixCache = { json: null, re: null, map: null };
export function pronunciationFixes() {
  try { return JSON.parse(localStorage.getItem('pr-settings') || '{}').pronounce || []; } catch { return []; }
}
function fixPronunciation(s) {
  const list = pronunciationFixes().filter((f) => f.from?.trim() && f.to?.trim());
  if (!list.length) return s;
  const json = JSON.stringify(list);
  if (fixCache.json !== json) {
    const esc = (w) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
    // Longer words first, so "St. John" wins over "St.".
    const sorted = [...list].sort((a, b) => b.from.length - a.from.length);
    fixCache = {
      json,
      re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${sorted.map((f) => esc(f.from)).join('|')})(?![\\p{L}\\p{N}])`, 'giu'),
      map: new Map(sorted.map((f) => [norm(f.from), f.to.trim()])),
    };
  }
  return s.replace(fixCache.re, (m) => fixCache.map.get(norm(m)) ?? m);
}
const norm = (w) => w.trim().toLowerCase().replace(/’/g, "'");

// ---------- Dialogue ----------

/**
 * Which characters of a page are inside quotation marks (“…”, "…", «…»). A quote that isn't closed
 * ends with its paragraph. Kept on the page's content once worked out.
 */
function quoteMask(content) {
  if (content.quoteMask) return content.quoteMask;
  const t = content.text;
  const mask = new Uint8Array(t.length);
  let inQuote = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '\n' && /\n\s*$/.test(t.slice(Math.max(0, i - 3), i))) inQuote = false; // a blank line: new paragraph
    if (ch === '“' || ch === '«') { inQuote = true; mask[i] = 1; continue; }
    if (ch === '”' || ch === '»') { mask[i] = 1; inQuote = false; continue; }
    if (ch === '"') {
      if (inQuote) { mask[i] = 1; inQuote = false; } else { inQuote = true; mask[i] = 1; }
      continue;
    }
    mask[i] = inQuote ? 1 : 0;
  }
  content.quoteMask = mask;
  return mask;
}

/**
 * A sentence split into what the narrator says and what's in quotation marks:
 * [{text, quote}], in order. Bits with no words (a comma, a dash) stay with the part before them.
 */
export function dialogueParts(content, i) {
  const s = content.sentences[i];
  if (!s) return [];
  const mask = quoteMask(content);
  const parts = [];
  let start = s.start;
  for (let k = s.start + 1; k <= s.end; k++) {
    if (k === s.end || mask[k] !== mask[start]) {
      parts.push({ text: content.text.slice(start, k), quote: !!mask[start] });
      start = k;
    }
  }
  const out = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (!/[\p{L}\p{N}]/u.test(p.text)) { if (prev) prev.text += p.text; else out.push(p); continue; }
    if (prev && !/[\p{L}\p{N}]/u.test(prev.text)) { prev.text += p.text; prev.quote = p.quote; continue; }
    if (prev && prev.quote === p.quote) { prev.text += p.text; continue; }
    out.push({ ...p });
  }
  return out.map((p) => ({ text: p.text.trim(), quote: p.quote })).filter((p) => p.text);
}

/**
 * "Skip the clutter" for papers and non-fiction: what the voice leaves out. Citations like [12] or
 * (Smith, 2019), footnote numbers stuck to words, web addresses, and figure or table captions
 * (the whole sentence). Only the speech changes, never the book's text.
 */
export function withoutClutter(s) {
  if (/^\s*(fig\.|figure|table|chart|source:|photo:|image:)\s*\d*/i.test(s) && s.length < 400) return '';
  return s
    .replace(/(https?:\/\/|www\.)[^\s,;)]+?(?=[.,;:!?)]*(\s|$))/gi, 'a link')
    .replace(/\s*\[\s*\d+(?:\s*[,;–-]\s*\d+)*\s*\]/g, '')
    .replace(/\s*\((?:see\s+)?(?:[A-Z][\p{L}'’-]+(?:\s+(?:et al\.?|and|&)\s*(?:[A-Z][\p{L}'’-]+)?)?,?\s+(?:\d{4}[a-z]?|n\.d\.)(?:,\s*(?:p|pp)\.\s*[\d–-]+)?(?:;\s*)?)+\)/gu, '')
    .replace(/[¹²³⁰⁴-⁹]+/g, '')
    .replace(/(\p{Ll}{3,}[.,;:!?”"’)]?)\d{1,3}(?=\s|$)/gu, '$1')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ');
}
