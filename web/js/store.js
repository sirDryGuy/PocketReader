// Free books: searching and downloading public-domain books from two libraries that let web apps
// fetch them directly:
//  - Standard Ebooks (standardebooks.org): about a thousand classics, carefully edited (EPUB).
//  - Project Gutenberg's collection at the Internet Archive (archive.org): tens of thousands (EPUB or text).

const SE = 'https://standardebooks.org';
const IA = 'https://archive.org';

/** Result: {source: 'se'|'pg', id, title, author, note}. */
export async function searchStandard(query) {
  const url = query
    ? `${SE}/ebooks?query=${encodeURIComponent(query)}&per-page=24`
    : `${SE}/ebooks?sort=popularity&per-page=24`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Standard Ebooks answered ${res.status}.`);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  return [...doc.querySelectorAll('li[typeof="schema:Book"]')].map((li) => {
    const path = li.getAttribute('about');
    const names = [...li.querySelectorAll('[property="schema:name"]')].map((n) => n.textContent.trim());
    return {
      source: 'se', id: path, title: names[0] || path.split('/')[3] || 'Untitled',
      author: [...li.querySelectorAll('.author [property="schema:name"]')].map((n) => n.textContent.trim()).join(', '),
      // (Its cover pictures can't be shown on other websites.)
      note: 'Standard Ebooks · carefully edited',
    };
  }).filter((b) => b.id);
}

export async function searchGutenberg(query) {
  const q = query.replace(/[():"\\]/g, ' ').trim();
  const terms = q ? `(title:(${q}) OR creator:(${q})) AND ` : '';
  const params = new URLSearchParams({
    q: `${terms}collection:gutenberg AND mediatype:texts`, rows: '30', output: 'json', 'sort[]': 'downloads desc',
  });
  for (const f of ['identifier', 'title', 'creator', 'downloads']) params.append('fl[]', f);
  const res = await fetch(`${IA}/advancedsearch.php?${params}`);
  if (!res.ok) throw new Error(`The Internet Archive answered ${res.status}.`);
  const docs = (await res.json()).response?.docs || [];
  return docs.map((d) => ({
    source: 'pg', id: d.identifier, title: d.title || d.identifier,
    author: tidyAuthor(Array.isArray(d.creator) ? d.creator[0] : d.creator || ''), note: 'Project Gutenberg',
  }));
}

/** "Melville, Herman, 1819-1891" → "Herman Melville". */
function tidyAuthor(a) {
  const m = a.replace(/,?\s*\d{3,4}\??-\d{0,4}\??\.?$/, '').match(/^([^,]+),\s*([^,]+)$/);
  return m ? `${m[2]} ${m[1]}`.trim() : a;
}

/** Both libraries; Standard Ebooks first (better editions), without duplicates of the same title. */
export async function searchAll(query) {
  const [se, pg] = await Promise.allSettled([searchStandard(query), searchGutenberg(query)]);
  const a = se.status === 'fulfilled' ? se.value : [];
  const b = pg.status === 'fulfilled' ? pg.value : [];
  if (!a.length && !b.length && (se.status === 'rejected' || pg.status === 'rejected')) {
    throw (se.reason || pg.reason);
  }
  const key = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
  const seen = new Set(a.map((x) => key(x.title)));
  const seenPg = new Set();
  const rest = b.filter((x) => { const k = key(x.title); if (seen.has(k) || seenPg.has(k)) return false; seenPg.add(k); return true; });
  return [...a, ...rest];
}

/** Reads a response's body, reporting progress (0..1, or null if the size isn't known). */
async function readAll(res, onProgress) {
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body?.getReader) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(total ? Math.min(1, got / total) : null, got);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Downloads a book: {kind: 'epub'|'txt', bytes}. */
export async function download(item, onProgress) {
  if (item.source === 'se') {
    // The book's page links its EPUB; the link first gives a small page that points at the file.
    let href = null;
    try {
      const page = await (await fetch(SE + item.id)).text();
      href = [...page.matchAll(/href="([^"]+\.epub)"/g)].map((m) => m[1]).find((h) => !/\.kepub\.epub$|_advanced\.epub$/.test(h));
    } catch {}
    if (!href) {
      const slug = item.id.split('/').slice(2).map((s) => s.replace(/_/g, '-')).join('_');
      href = `${item.id}/downloads/${slug}.epub`;
    }
    let res = await fetch(new URL(href, SE));
    if (!res.ok) throw new Error(`Standard Ebooks answered ${res.status}.`);
    if (!/epub|zip|octet/.test(res.headers.get('content-type') || '')) {
      const html = await res.text();
      const next = html.match(/url=([^"'\s>]+download-token[^"'\s>]*)/i)?.[1] || html.match(/href="([^"]+\.epub\?[^"]*)"/)?.[1];
      if (!next) throw new Error('Standard Ebooks didn’t give a download.');
      res = await fetch(new URL(next.replace(/&amp;/g, '&'), SE));
      if (!res.ok) throw new Error(`Standard Ebooks answered ${res.status}.`);
    }
    return { kind: 'epub', bytes: await readAll(res, onProgress) };
  }
  // Internet Archive: an EPUB if there is one (it has the chapters), else the plain text. Its
  // /cors/ address serves the file itself to web apps (/download/ redirects without permission).
  const meta = await (await fetch(`${IA}/metadata/${encodeURIComponent(item.id)}`)).json();
  const files = (meta.files || []).map((f) => f.name);
  const epubs = files.filter((n) => /\.epub$/i.test(n)).sort((x, y) => (/images/.test(x) ? 1 : 0) - (/images/.test(y) ? 1 : 0));
  const texts = files.filter((n) => /\.txt$/i.test(n) && !/_meta\.txt$|_djvu\.txt$/i.test(n))
    .sort((x, y) => rank(x) - rank(y));
  const name = epubs[0] || texts[0];
  if (!name) throw new Error('This book has no EPUB or text file to download.');
  const res = await fetch(`${IA}/cors/${encodeURIComponent(item.id)}/${name.split('/').map(encodeURIComponent).join('/')}`);
  if (!res.ok) throw new Error(`The Internet Archive answered ${res.status}.`);
  const bytes = await readAll(res, onProgress);
  return { kind: epubs[0] ? 'epub' : 'txt', bytes, latin1: !epubs[0] && /-8\.txt$/i.test(name) };
}
// Gutenberg's text files: "-0" is UTF-8, plain is ASCII, "-8" is Latin-1.
const rank = (n) => (/-0\.txt$/.test(n) ? 0 : /-8\.txt$/.test(n) ? 2 : 1);

/** Text from bytes: UTF-8, or Latin-1 when it isn't valid UTF-8. */
export function decodeText(bytes, latin1 = false) {
  if (!latin1) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {}
  }
  return new TextDecoder('iso-8859-1').decode(bytes);
}
