// PDF loading, page text extraction and page rendering (pdf.js).
import { order, assemble } from './text.js';

const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
let lib = null;

async function pdfjs() {
  if (!lib) {
    lib = await import(VENDOR + 'pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.mjs';
  }
  return lib;
}

export async function openPDF(blob) {
  const { getDocument } = await pdfjs();
  const data = new Uint8Array(await blob.arrayBuffer());
  return getDocument({ data, isEvalSupported: false }).promise;
}

export async function pdfTitle(doc, fallback) {
  try {
    const meta = await doc.getMetadata();
    const t = (meta?.info?.Title || '').trim();
    if (t && t.length > 2 && !/^untitled|\.pdf$|^microsoft word/i.test(t)) return t;
  } catch {}
  return fallback;
}

/**
 * The PDF's own text for a page, in reading order. Running headers and footers (a line such as
 * "Free eBooks at Planet eBook.com 12" or "34 Pride and Prejudice" repeated at the top or bottom of
 * nearby pages) are left out, so they aren't read aloud on every page.
 */
export async function pageTextLayer(doc, index) {
  const lines = await linesOf(doc, index);
  const near = [index - 1, index + 1, index - 2, index + 2].filter((j) => j >= 0 && j < doc.numPages);
  const others = await Promise.all(near.map((j) => linesOf(doc, j).then(edgeKeys).catch(() => null)));
  const kept = lines.filter((l) => {
    const zone = edgeZone(l);
    if (!zone) return true;
    const k = runningKey(l.text);
    return !others.some((e) => e && e[zone].has(k));
  });
  return assemble(order(kept));
}

// Lines near a page's top or bottom edge are where running headers and footers sit.
const EDGE = 0.1;
const edgeZone = (l) => (l.top < EDGE ? 'top' : l.bottom > 1 - EDGE ? 'bottom' : null);
/** A line's text without page numbers, for comparing headers and footers across pages. */
const runningKey = (t) => t.toLowerCase().replace(/\d+/g, ' ').replace(/[^\p{L}]+/gu, ' ').trim();
/** Keys of a page's lines that could be running headers or footers: {top: Set, bottom: Set}. */
function edgeKeys(lines) {
  const out = { top: new Set(), bottom: new Set() };
  for (const l of lines) {
    const zone = edgeZone(l);
    if (!zone || l.text.length > 90) continue;
    const k = runningKey(l.text);
    // Too short to be sure, or a chapter heading (those must stay, even on nearby pages).
    if (k.replace(/ /g, '').length < 4 || /^(chapter|chap|part|book|section|letter|act)\b/.test(k)) continue;
    out[zone].add(k);
  }
  return out;
}

// Recently read pages' lines, so comparing with nearby pages doesn't read each page many times.
const lineCache = new WeakMap(); // doc → Map(index → Promise<lines>)
function linesOf(doc, index) {
  let m = lineCache.get(doc);
  if (!m) { m = new Map(); lineCache.set(doc, m); }
  if (!m.has(index)) {
    const p = readLines(doc, index);
    m.set(index, p);
    p.catch(() => m.delete(index));
    if (m.size > 16) m.delete(m.keys().next().value);
  }
  return m.get(index);
}

/** A page's printed lines with positions (0..1, origin top-left). */
async function readLines(doc, index) {
  const page = await doc.getPage(index + 1);
  const vp = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const W = vp.width, H = vp.height;
  // Group text runs into printed lines.
  const runs = [];
  for (const it of content.items) {
    if (!('str' in it) || !it.str) continue;
    const [a, b, , d, e, f] = it.transform;
    const [x, y] = vp.convertToViewportPoint(e, f);
    const size = Math.hypot(a, b) || Math.abs(d) || 10;
    runs.push({ str: it.str, x, y, w: it.width * vp.scale, size });
  }
  runs.sort((p, q) => p.y - q.y || p.x - q.x);
  const lines = [];
  for (const r of runs) {
    const line = lines.find((l) => Math.abs(l.y - r.y) < Math.min(l.size, r.size) * 0.5);
    if (line) { line.runs.push(r); line.size = Math.max(line.size, r.size); }
    else lines.push({ y: r.y, size: r.size, runs: [r] });
  }
  const out = [];
  for (const l of lines) {
    l.runs.sort((p, q) => p.x - q.x);
    let text = '';
    let end = null;
    for (const r of l.runs) {
      if (end != null && !text.endsWith(' ') && !r.str.startsWith(' ') && r.x - end > l.size * 0.15) text += ' ';
      text += r.str;
      end = r.x + r.w;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const minX = Math.min(...l.runs.map((r) => r.x));
    const maxX = Math.max(...l.runs.map((r) => r.x + r.w));
    out.push({ text, minX: minX / W, maxX: maxX / W, top: (l.y - l.size) / H, bottom: l.y / H });
  }
  page.cleanup();
  return out;
}

/** Renders a page to a canvas about `targetWidth` pixels wide. */
export async function renderPage(doc, index, targetWidth = 1800) {
  const page = await doc.getPage(index + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = Math.min(4, targetWidth / vp1.width);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  return canvas;
}

export const letterCount = (s) => (s.match(/\p{L}/gu) || []).length;
