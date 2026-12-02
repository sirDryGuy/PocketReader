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

/** The PDF's own text for a page, in reading order. */
export async function pageTextLayer(doc, index) {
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
  return assemble(order(out));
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
