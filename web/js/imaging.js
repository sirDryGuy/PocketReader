// Page photo processing: finding the page, straightening it and cleaning up the lighting.

/** Loads an image file into a canvas, at most `maxSide` pixels on its long side. */
export async function fileToCanvas(file, maxSide = 2400) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function grayOf(canvas, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return g;
}

function otsu(g) {
  const hist = new Array(256).fill(0);
  for (const v of g) hist[Math.max(0, Math.min(255, v | 0))]++;
  const total = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

/** Guesses the four page corners [TL, TR, BR, BL] in canvas pixels. */
export function detectCorners(canvas) {
  const W = canvas.width, H = canvas.height;
  const fallback = () => {
    const ix = W * 0.04, iy = H * 0.04;
    return [{ x: ix, y: iy }, { x: W - ix, y: iy }, { x: W - ix, y: H - iy }, { x: ix, y: H - iy }];
  };
  try {
    const s = 300 / Math.max(W, H);
    const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
    const raw = grayOf(canvas, w, h);
    // Light blur.
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let acc = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) { acc += raw[yy * w + xx]; n++; }
      }
      g[y * w + x] = acc / n;
    }
    const t = otsu(g);
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < g.length; i++) mask[i] = g[i] > t ? 1 : 0;
    // Close small dark gaps (printed text) inside the page: dilate then erode.
    const morph = (src, val) => {
      const out = new Uint8Array(src.length);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let hit = !val;
        for (let dy = -2; dy <= 2 && hit !== val; dy++) for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          if (!!src[yy * w + xx] === val) { hit = val; break; }
        }
        out[y * w + x] = hit ? 1 : 0;
      }
      return out;
    };
    const closed = morph(morph(mask, true), false);
    // Largest bright region, preferring the one under the middle of the photo.
    const label = new Int32Array(w * h).fill(-1);
    let best = null;
    const stack = [];
    for (let i = 0; i < closed.length; i++) {
      if (!closed[i] || label[i] >= 0) continue;
      const id = i;
      let area = 0, center = false;
      let tl = Infinity, br = -Infinity, tr = -Infinity, bl = Infinity;
      let pTL, pBR, pTR, pBL;
      label[i] = id; stack.push(i);
      while (stack.length) {
        const p = stack.pop();
        const x = p % w, y = (p / w) | 0;
        area++;
        if (Math.abs(x - w / 2) < w * 0.1 && Math.abs(y - h / 2) < h * 0.1) center = true;
        if (x + y < tl) { tl = x + y; pTL = { x, y }; }
        if (x + y > br) { br = x + y; pBR = { x, y }; }
        if (x - y > tr) { tr = x - y; pTR = { x, y }; }
        if (x - y < bl) { bl = x - y; pBL = { x, y }; }
        const nb = [p - 1, p + 1, p - w, p + w];
        for (let k = 0; k < 4; k++) {
          const q = nb[k];
          if (q < 0 || q >= closed.length) continue;
          if ((k === 0 && x === 0) || (k === 1 && x === w - 1)) continue;
          if (closed[q] && label[q] < 0) { label[q] = id; stack.push(q); }
        }
      }
      const score = area * (center ? 3 : 1);
      if (!best || score > best.score) best = { score, area, quad: [pTL, pTR, pBR, pBL] };
    }
    if (!best) return fallback();
    const frac = best.area / (w * h);
    const q = best.quad;
    const quadArea = Math.abs(
      (q[0].x * q[1].y - q[1].x * q[0].y) + (q[1].x * q[2].y - q[2].x * q[1].y) +
      (q[2].x * q[3].y - q[3].x * q[2].y) + (q[3].x * q[0].y - q[0].x * q[3].y)) / 2;
    if (frac < 0.12 || frac > 0.97 || quadArea < best.area * 0.75) return fallback();
    return q.map((p) => ({ x: Math.min(W, Math.max(0, (p.x + 0.5) / s)), y: Math.min(H, Math.max(0, (p.y + 0.5) / s)) }));
  } catch {
    return fallback();
  }
}

// Solves the 3x3 homography that maps the unit square's corners to `quad`.
function homography(quad, outW, outH) {
  const src = [[0, 0], [outW, 0], [outW, outH], [0, outH]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const { x: u, y: v } = quad[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Gaussian elimination.
  const n = 8;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = b.map((v, i) => v / A[i][i]);
  return [...h, 1];
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Cuts the page out of the photo, straightens it and turns it `rotation` quarter-turns clockwise. */
export function straighten(canvas, quad, rotation = 0, maxSide = 2200) {
  let outW = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let outH = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const s = Math.min(1.5, maxSide / Math.max(outW, outH));
  outW = Math.max(16, Math.round(outW * s)); outH = Math.max(16, Math.round(outH * s));
  const H = homography(quad, outW, outH);
  const W = canvas.width, Hh = canvas.height;
  const src = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, Hh).data;
  const out = new ImageData(outW, outH);
  const o = out.data;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const den = H[6] * x + H[7] * y + 1;
      let u = (H[0] * x + H[1] * y + H[2]) / den;
      let v = (H[3] * x + H[4] * y + H[5]) / den;
      u = Math.min(W - 1.001, Math.max(0, u)); v = Math.min(Hh - 1.001, Math.max(0, v));
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
      const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
      const k = (y * outW + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = src[i00 + ch] * (1 - fx) + src[i10 + ch] * fx;
        const bot = src[i01 + ch] * (1 - fx) + src[i11 + ch] * fx;
        o[k + ch] = top * (1 - fy) + bot * fy;
      }
      o[k + 3] = 255;
    }
  }
  const flat = document.createElement('canvas');
  flat.width = outW; flat.height = outH;
  flat.getContext('2d').putImageData(out, 0, 0);
  return rotate(flat, rotation);
}

export function rotate(canvas, quarterTurns) {
  const r = ((quarterTurns % 4) + 4) % 4;
  if (!r) return canvas;
  const c = document.createElement('canvas');
  c.width = r % 2 ? canvas.height : canvas.width;
  c.height = r % 2 ? canvas.width : canvas.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((r * Math.PI) / 2);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return c;
}

/** Evens out shadows and makes the paper white and the print dark (grayscale). */
export function cleanUp(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  // Background brightness: shrink, take the local maximum to remove the print, blur back up.
  const sw = Math.max(4, Math.round(w / 24)), sh = Math.max(4, Math.round(h / 24));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const sd = sctx.getImageData(0, 0, sw, sh);
  let g = new Float32Array(sw * sh);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * sd.data[i * 4] + 0.587 * sd.data[i * 4 + 1] + 0.114 * sd.data[i * 4 + 2];
  for (let pass = 0; pass < 2; pass++) {
    const n = new Float32Array(g.length);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = Math.min(sw - 1, Math.max(0, x + dx)), yy = Math.min(sh - 1, Math.max(0, y + dy));
        m = Math.max(m, g[yy * sw + xx]);
      }
      n[y * sw + x] = m;
    }
    g = n;
  }
  for (let i = 0; i < g.length; i++) { const v = Math.max(40, g[i]); sd.data[i * 4] = sd.data[i * 4 + 1] = sd.data[i * 4 + 2] = v; }
  sctx.putImageData(sd, 0, 0);
  const bgc = document.createElement('canvas');
  bgc.width = w; bgc.height = h;
  const bctx = bgc.getContext('2d', { willReadFrequently: true });
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(small, 0, 0, w, h);
  const bg = bctx.getImageData(0, 0, w, h).data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let v = (gray / bg[i]) * 255;
    // Gentle contrast curve: paper to white, ink darker.
    v = (v - 60) * (255 / 180);
    v = Math.max(0, Math.min(255, v));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not save image'))), type, quality));
}
