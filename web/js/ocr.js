// Text recognition (Tesseract) for scanned pages and image-only PDF pages.
import { order, assemble } from './text.js';

const VENDOR = new URL('../vendor/tesseract/', import.meta.url).href;
let workerP = null;
let idleTimer = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the text reader. Check your connection and try again.'));
    document.head.appendChild(s);
  });
}

async function getWorker() {
  clearTimeout(idleTimer);
  if (!workerP) {
    workerP = (async () => {
      if (!window.Tesseract) await loadScript(VENDOR + 'tesseract.min.js');
      return window.Tesseract.createWorker('eng', 1, {
        workerPath: VENDOR + 'worker.min.js',
        corePath: VENDOR + 'core/',
        langPath: VENDOR + 'lang/',
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
      });
    })();
    workerP.catch(() => { workerP = null; });
  }
  return workerP;
}

/** Frees the recognizer's memory a while after the last use. */
function scheduleRelease() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const p = workerP;
    workerP = null;
    try { (await p)?.terminate(); } catch {}
  }, 60000);
}

/** Recognizes the text on a canvas or image blob and returns it in reading order. */
export async function recognize(image, width, height) {
  const worker = await getWorker();
  try {
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    const lines = [];
    for (const b of data.blocks || []) {
      for (const p of b.paragraphs || []) {
        for (const l of p.lines || []) {
          const text = (l.text || '').replace(/\s+/g, ' ').trim();
          if (!text || l.confidence < 35) continue;
          lines.push({
            text,
            minX: l.bbox.x0 / width,
            maxX: l.bbox.x1 / width,
            top: l.bbox.y0 / height,
            bottom: l.bbox.y1 / height,
          });
        }
      }
    }
    if (!lines.length) return (data.text || '').trim();
    return assemble(order(lines));
  } finally {
    scheduleRelease();
  }
}
