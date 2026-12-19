// Hand off: carry on a book on another device. A QR code holds the book (what it is and, for free
// books and articles, where to get it), your place, speed, highlights and notes. Scanning it on the
// other device moves them over. Nothing goes through a server.

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function squeeze(text, way) {
  const stream = new Blob([text]).stream().pipeThrough(way === 'in' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** What travels: small enough for a QR code a phone camera reads easily. */
export function handoffData(book, rate = 1) {
  const marks = (book.marks || []).filter((m) => m.highlight || m.note || m.bookmark)
    .map((m) => [m.page, m.sentence, (m.highlight ? 1 : 0) | (m.bookmark ? 2 : 0), m.note || '']);
  const src = book.sourceId ? { k: book.from === 'standardebooks' ? 'se' : 'ia', id: book.sourceId }
    : book.url ? { k: 'url', id: book.url } : null;
  return { v: 1, t: book.title, a: book.author || '', n: book.pageCount, p: book.page || 0, s: book.sentence || 0, r: rate || book.rate || 1, src, m: marks, at: Date.now() };
}

/** The address in the code: the app, with the hand-off in it (so the iPhone's Camera app opens it too). */
export async function handoffURL(data, base) {
  let d = { ...data };
  let url;
  // Leave out the oldest notes, then highlights, if it gets too big for a code that's easy to scan.
  for (;;) {
    url = `${base}?handoff=${toB64(await squeeze(JSON.stringify(d), 'in'))}`;
    if (url.length < 1400 || !d.m.length) break;
    d = { ...d, m: d.m.slice(1), cut: (d.cut || 0) + 1 };
  }
  return url;
}

export async function readHandoff(urlOrCode) {
  const m = /[?&]handoff=([A-Za-z0-9_-]+)/.exec(urlOrCode);
  if (!m) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(await squeeze(fromB64(m[1]), 'out')));
    return d?.v === 1 && d.t ? d : null;
  } catch { return null; }
}

const norm = (t) => (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The same book in this library: same title, and about the same length. */
export function findSameBook(all, d) {
  const same = all.filter((b) => norm(b.title) === norm(d.t));
  return same.find((b) => b.pageCount === d.n) || same.find((b) => Math.abs(b.pageCount - d.n) <= Math.max(2, d.n * 0.05)) || null;
}

/** Puts the place and marks onto this device's copy. Marks already here are kept. Returns how many marks were added. */
export function applyHandoff(book, d, textOf) {
  book.page = Math.min(d.p, book.pageCount - 1);
  book.sentence = d.s;
  if (d.r) book.rate = d.r;
  book.marks ||= [];
  let added = 0;
  for (const [page, sentence, flags, note] of d.m || []) {
    if (page >= book.pageCount) continue;
    let mk = book.marks.find((x) => x.page === page && x.sentence === sentence);
    if (!mk) {
      mk = { id: `h${Date.now().toString(36)}${added}`, page, sentence, text: textOf?.(page, sentence) || '', bookmark: false, highlight: false, note: '', created: Date.now() };
      book.marks.push(mk);
      added++;
    }
    if (flags & 1) mk.highlight = true;
    if (flags & 2) mk.bookmark = true;
    if (note && !mk.note) mk.note = note;
  }
  book.marks.sort((a, c) => a.page - c.page || a.sentence - c.sentence);
  return added;
}

/** Makes the QR code as an SVG element. */
export async function qrSVG(text) {
  const { default: qrcode } = await import('../vendor/qr/qrcode.mjs');
  const q = qrcode(0, 'L');
  q.addData(text, 'Byte');
  q.make();
  const wrap = document.createElement('div');
  wrap.innerHTML = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  const svg = wrap.firstElementChild;
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Hand-off code');
  return svg;
}

/** Reads a QR code from a camera frame (ImageData), or null. */
export async function scanFrame(imageData) {
  const { default: jsQR } = await import('../vendor/qr/jsqr.mjs');
  return jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'dontInvert' })?.data || null;
}
