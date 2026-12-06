// Looking up a word: definitions from the Free Dictionary API (dictionaryapi.dev), or from Wiktionary
// when it doesn't know the word. Both let web apps ask directly.

/** {word, phonetic, senses: [{pos, defs: [{text, example}]}]}, or null if neither knows the word. */
export async function define(word) {
  const w = word.trim().toLowerCase().replace(/’/g, "'");
  if (!w) return null;
  for (const form of forms(w)) {
    const r = await freeDictionary(form).catch((e) => { if (e.name === 'NetworkError') throw e; return null; });
    if (r) return r;
  }
  for (const form of forms(w)) {
    const r = await wiktionary(form).catch(() => null);
    if (r) return r;
  }
  return null;
}

/** The word, then simpler forms of it ("whales" → "whale", "hurried" → "hurry"). */
function forms(w) {
  const out = [w];
  const add = (x) => { if (x.length > 2 && !out.includes(x)) out.push(x); };
  if (/'s$/.test(w)) add(w.slice(0, -2));
  if (/ies$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/(s|x|z|ch|sh)es$/.test(w)) add(w.slice(0, -2));
  if (/s$/.test(w) && !/ss$/.test(w)) add(w.slice(0, -1));
  if (/ied$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/ed$/.test(w)) { add(w.slice(0, -2)); add(w.slice(0, -1)); }
  if (/ing$/.test(w)) { add(w.slice(0, -3)); add(w.slice(0, -3) + 'e'); }
  if (/ly$/.test(w)) add(w.slice(0, -2));
  return out.slice(0, 4);
}

async function get(url) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    const e = new Error(navigator.onLine === false ? 'You’re offline.' : 'Couldn’t reach the dictionary.');
    e.name = 'NetworkError';
    throw e;
  }
  return res;
}

async function freeDictionary(w) {
  const res = await get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`);
  if (!res.ok) return null;
  const entries = await res.json();
  if (!Array.isArray(entries) || !entries.length) return null;
  const senses = [];
  for (const e of entries) {
    for (const m of e.meanings || []) {
      let s = senses.find((x) => x.pos === m.partOfSpeech);
      if (!s) senses.push((s = { pos: m.partOfSpeech || '', defs: [] }));
      for (const d of m.definitions || []) if (s.defs.length < 4) s.defs.push({ text: d.definition, example: d.example || '' });
    }
  }
  if (!senses.length) return null;
  const phonetic = entries.map((e) => e.phonetic || e.phonetics?.find((p) => p.text)?.text).find(Boolean) || '';
  return { word: entries[0].word || w, phonetic, senses };
}

async function wiktionary(w) {
  const res = await get(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`);
  if (!res.ok) return null;
  const data = await res.json();
  const strip = (html) => new DOMParser().parseFromString(html || '', 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
  const senses = (data.en || []).map((x) => ({
    pos: (x.partOfSpeech || '').toLowerCase(),
    defs: (x.definitions || []).map((d) => ({ text: strip(d.definition), example: strip(d.examples?.[0] || '') }))
      .filter((d) => d.text).slice(0, 4),
  })).filter((s) => s.defs.length);
  return senses.length ? { word: w, phonetic: '', senses } : null;
}
