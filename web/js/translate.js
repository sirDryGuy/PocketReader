// Translation: the phone's own translator where there is one (Chrome's built-in Translator, on the
// device), otherwise MyMemory, a free online service. Each sentence is translated once and kept, so
// going back, or listening again, costs nothing.
import * as db from './db.js';

export const LANGS = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', he: 'Hebrew', hi: 'Hindi', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', vi: 'Vietnamese', id: 'Indonesian', el: 'Greek', cs: 'Czech', ro: 'Romanian', da: 'Danish', fi: 'Finnish', no: 'Norwegian' };
export const langName = (code) => LANGS[code] || code;

const USE_KEY = 'pr-translate-use';
// MyMemory's free allowance per day: 5,000 characters, or 50,000 with an email address given.
export const DAILY_FREE = 5000, DAILY_WITH_EMAIL = 50000;

function settingsNow() { try { return JSON.parse(localStorage.getItem('pr-settings') || '{}'); } catch { return {}; } }
const today = () => new Date().toDateString();

/** Characters sent to the online service today, and how many are allowed. */
export function usage() {
  let u = {};
  try { u = JSON.parse(localStorage.getItem(USE_KEY) || '{}'); } catch {}
  const used = u.day === today() ? u.chars || 0 : 0;
  return { used, limit: settingsNow().translateEmail ? DAILY_WITH_EMAIL : DAILY_FREE };
}
function addUsage(n) {
  const { used } = usage();
  try { localStorage.setItem(USE_KEY, JSON.stringify({ day: today(), chars: used + n })); } catch {}
}

const onDevice = new Map(); // "en|es" → Promise<translator or null>
/** The browser's own translator (no internet, no limit), if it has one for this pair. */
function deviceTranslator(from, to) {
  const key = `${from}|${to}`;
  if (!onDevice.has(key)) {
    onDevice.set(key, (async () => {
      const T = globalThis.Translator;
      if (!T?.create || !T.availability) return null;
      // Only when it's ready on the device now (no waiting for a download); and never wait long to ask.
      const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
      try {
        const a = await within(T.availability({ sourceLanguage: from, targetLanguage: to }), 2000);
        if (a !== 'available') return null;
        return await within(T.create({ sourceLanguage: from, targetLanguage: to }), 4000);
      } catch { return null; }
    })());
  }
  return onDevice.get(key);
}

export const isOnDevice = async (from, to) => !!(await deviceTranslator(from, to));

const unescape = (s) => s.replace(/&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** Translates text (any length). */
export async function translateText(text, from, to) {
  if (!text.trim() || from === to) return text;
  const dev = await deviceTranslator(from, to);
  if (dev) return dev.translate(text);
  const pieces = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    if (new TextEncoder().encode(cur + ' ' + w).length > 450 && cur) { pieces.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) pieces.push(cur);
  const { used, limit } = usage();
  if (used + text.length > limit) throw Object.assign(new Error('Today’s free translation allowance is used up. It starts again tomorrow.'), { name: 'LimitError' });
  const email = settingsNow().translateEmail;
  const out = [];
  for (const q of pieces) {
    const r = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=${from}|${to}${email ? `&de=${encodeURIComponent(email)}` : ''}`);
    if (!r.ok) throw new Error(`The translation service answered ${r.status}.`);
    const j = await r.json();
    if (Number(j.responseStatus) === 429 || /QUOTA|LIMIT/i.test(j.responseDetails || '')) throw Object.assign(new Error('Today’s free translation allowance is used up. It starts again tomorrow.'), { name: 'LimitError' });
    if (Number(j.responseStatus) !== 200 || !j.responseData?.translatedText) throw new Error(j.responseDetails || 'No translation came back.');
    out.push(j.responseData.translatedText);
    addUsage(q.length);
  }
  return unescape(out.join(' '));
}

/**
 * The translation of each sentence of a page ([string|null]), kept in storage once made. `sentences`
 * are the page's sentence texts. Sentences that fail stay null and are tried again next time.
 */
export async function translatePage(bookId, page, sentences, from, to, onProgress) {
  const key = `${bookId}:${page}:tr:${to}`;
  let saved = null;
  try { saved = await db.get('texts', key); } catch {}
  const out = Array.isArray(saved) && saved.length === sentences.length ? saved : sentences.map(() => null);
  let changed = false, err = null, done = 0, next = 0;
  // A few at a time, so a page is ready in a few seconds.
  const worker = async () => {
    while (!err && next < sentences.length) {
      const i = next++;
      if (out[i] != null) continue;
      const s = sentences[i].trim();
      if (!/\p{L}/u.test(s)) { out[i] = s; continue; }
      try { out[i] = await translateText(s, from, to); changed = true; } catch (e) { err = e; }
      onProgress?.(++done / sentences.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (changed) db.put('texts', out, key).catch(() => {});
  if (err && out.every((x) => x == null)) throw err;
  return out;
}
