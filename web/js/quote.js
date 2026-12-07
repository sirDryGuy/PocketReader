// Quote cards: a sentence from a book set as a picture (4:5, for Messages, Photos or Instagram),
// in the reading theme's colours and font.

const W = 1080, H = 1350, PAD = 110;

const FONTS = {
  serif: '"New York", "Iowan Old Style", Georgia, serif',
  sans: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", system-ui, sans-serif',
  dyslexic: 'OpenDyslexic, system-ui, sans-serif',
};

/** Draws the card and returns it as a PNG Blob. */
export async function quoteCard({ text, title, author, font = 'serif' }) {
  const css = getComputedStyle(document.documentElement);
  const color = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const bg = color('--surface', '#ffffff'), ink = color('--text', '#1d1b18');
  const muted = color('--muted', '#77716a'), accent = color('--accent', '#c2571a'), line = color('--line', '#e4ded4');
  const family = FONTS[font] || FONTS.serif;
  try { await document.fonts.load(`48px ${family}`); } catch {}

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = color('--bg', bg);
  ctx.fillRect(0, H - 250, W, 250);
  ctx.fillStyle = line;
  ctx.fillRect(0, H - 250, W, 2);

  // The quote, as large as fits, under a big opening quotation mark; the two centred in the space.
  const quote = text.replace(/\s+/g, ' ').replace(/^["“”']+|["“”']+$/g, '').trim();
  const MARK = 150;
  const top = PAD + MARK, bottom = H - 250 - 60, width = W - PAD * 2;
  let size = 96, lines;
  for (; size >= 30; size -= 2) {
    ctx.font = `${size}px ${family}`;
    lines = wrap(ctx, quote, width);
    if (lines.length * size * 1.4 <= bottom - top) break;
  }
  if (lines.length * size * 1.4 > bottom - top) {
    // Still too long at the smallest size: cut it short.
    const keep = Math.floor((bottom - top) / (size * 1.4));
    lines = lines.slice(0, keep);
    lines[keep - 1] = lines[keep - 1].replace(/\s*\S*$/, '') + '…';
  }
  const block = lines.length * size * 1.4;
  const y0 = top + Math.max(0, (bottom - top - block) / 2);
  ctx.fillStyle = accent;
  ctx.font = `bold 220px ${FONTS.serif}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('“', PAD - 14, y0 - MARK + 160);
  ctx.fillStyle = ink;
  ctx.font = `${size}px ${family}`;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, PAD, y0 + i * size * 1.4));

  // Book and author at the bottom.
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = ink;
  ctx.font = `600 44px ${FONTS.sans}`;
  ctx.fillText(fit(ctx, title, width), PAD, H - 160);
  if (author) {
    ctx.fillStyle = muted;
    ctx.font = `38px ${FONTS.sans}`;
    ctx.fillText(fit(ctx, author, width), PAD, H - 108);
  }
  ctx.fillStyle = muted;
  ctx.globalAlpha = 0.7;
  ctx.font = `26px ${FONTS.sans}`;
  ctx.textAlign = 'right';
  ctx.fillText('Pocket Reader', W - 50, H - 40);
  ctx.globalAlpha = 1;

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function wrap(ctx, text, width) {
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (ctx.measureText(next).width <= width || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  while (text.length > 1 && ctx.measureText(text + '…').width > width) text = text.slice(0, -1);
  return text + '…';
}
