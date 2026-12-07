// Audiobook files with chapters: an M4B (AAC in MP4, as Apple Books and audiobook apps expect) with a
// QuickTime chapter track and Nero chapter list, or an MP3 with ID3 chapter frames when this phone
// can't encode AAC. Also writes the title, author and cover.
//
// chapters: [{t (seconds), title}], in order, the first at 0.

const enc = new TextEncoder();
const u8 = (...parts) => {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32 = (v) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const u16 = (v) => new Uint8Array([(v >>> 8) & 255, v & 255]);
const u64 = (v) => u8(u32(Math.floor(v / 2 ** 32)), u32(v % 2 ** 32));
const str = (s) => enc.encode(s);
const fourcc = (t) => new Uint8Array([...t].map((c) => c.charCodeAt(0) & 255)); // '©nam' is one byte per letter
const box = (type, ...kids) => u8(u32(8 + kids.reduce((s, k) => s + k.length, 0)), fourcc(type), ...kids);
const full = (type, version, flags, ...kids) => box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...kids);
const zeros = (n) => new Uint8Array(n);
const MATRIX = u8(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

/** Reads the boxes in `d` between `start` and `end`: [{type, start, size, head}]. */
function boxes(d, start, end) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const out = [];
  for (let o = start; o + 8 <= end;) {
    let size = v.getUint32(o), head = 8;
    const type = String.fromCharCode(d[o + 4], d[o + 5], d[o + 6], d[o + 7]);
    if (size === 1) { size = Number(v.getBigUint64(o + 8)); head = 16; }
    if (size === 0) size = end - o;
    if (size < head) break;
    out.push({ type, start: o, size, head });
    o += size;
  }
  return out;
}

/**
 * Adds chapters, title, author and cover to an MP4 whose `moov` box is last (as mp4-muxer writes it
 * without fast start), and marks it as an audiobook. Returns the new file's bytes.
 */
export function m4bWithChapters(buffer, { chapters, duration, title, author, cover }) {
  const d = new Uint8Array(buffer);
  const top = boxes(d, 0, d.length);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov || moov.start + moov.size !== d.length) throw new Error('Unexpected MP4 layout');
  const kids = boxes(d, moov.start + moov.head, moov.start + moov.size);
  const mvhd = kids.find((b) => b.type === 'mvhd');
  const dv = new DataView(d.buffer, d.byteOffset);
  const mvVersion = d[mvhd.start + 8];
  const timescale = dv.getUint32(mvhd.start + 8 + (mvVersion ? 20 : 12));
  const nextIdAt = mvhd.start + mvhd.size - 4;
  const chapId = Math.max(2, dv.getUint32(nextIdAt));
  const ms = Math.max(1, Math.round(duration * 1000));
  const list = chapters.length ? chapters : [{ t: 0, title: title || 'Chapter 1' }];

  // The chapter titles, as text samples (stored after the new moov).
  const samples = list.map((c) => { const t = str(c.title.slice(0, 200)); return u8(u16(t.length), t, box('encd', u32(0x100))); });
  const starts = list.map((c) => Math.max(0, Math.min(ms - 1, Math.round(c.t * 1000))));
  const durs = starts.map((s, i) => Math.max(1, (i + 1 < starts.length ? starts[i + 1] : ms) - s));

  // The same text sample description ffmpeg writes for chapter tracks.
  const textEntry = box('text', zeros(6), u16(1), u32(1), zeros(4 + 6 + 8), u16(1), zeros(6),
    box('ftab', u16(1), u16(1), zeros(1)));
  const stblFor = (offset) => box('stbl',
    full('stsd', 0, 0, u32(1), textEntry),
    full('stts', 0, 0, u32(durs.length), ...durs.map((x) => u8(u32(1), u32(x)))),
    full('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1)),
    full('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.length))),
    full('stco', 0, 0, u32(1), u32(offset)));
  const movieDur = Math.round(duration * timescale);
  const trakFor = (offset) => box('trak',
    full('tkhd', 0, 2, u32(0), u32(0), u32(chapId), u32(0), u32(movieDur), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(0), u32(0)),
    box('mdia',
      full('mdhd', 0, 0, u32(0), u32(0), u32(1000), u32(ms), u16(0x55c4), u16(0)),
      full('hdlr', 0, 0, u32(0), str('text'), zeros(12), str('Chapters'), zeros(1)),
      box('minf',
        box('gmhd', full('gmin', 0, 0, u16(0x40), u16(0x8000), u16(0x8000), u16(0x8000), u16(0), u16(0)), box('text', MATRIX)),
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        stblFor(offset))));

  // Nero chapters (read by many players) and iTunes-style title/author/cover.
  const chpl = full('chpl', 1, 0, u32(0), new Uint8Array([list.length]),
    ...list.map((c, i) => { const t = str(c.title.slice(0, 200)).slice(0, 255); return u8(u64(starts[i] * 10000), new Uint8Array([t.length]), t); }));
  const tag = (name, value) => box(name, full('data', 0, 1, u32(0), str(value)));
  const items = [];
  if (title) items.push(tag('©nam', title), tag('©alb', title));
  if (author) items.push(tag('©ART', author), tag('aART', author));
  items.push(tag('©gen', 'Audiobook'), tag('©too', 'Pocket Reader'));
  if (cover?.bytes?.length) items.push(box('covr', full('data', 0, cover.type === 'image/png' ? 14 : 13, u32(0), cover.bytes)));
  const meta = full('meta', 0, 0, full('hdlr', 0, 0, u32(0), str('mdir'), str('appl'), zeros(9)), box('ilst', ...items));
  const udta = box('udta', meta, chpl);

  // The rest of moov: the sound track gets a reference to the chapter track; any old udta is replaced.
  const rest = [];
  for (const k of kids) {
    const bytes = d.slice(k.start, k.start + k.size);
    if (k.type === 'udta') continue;
    if (k.type === 'mvhd') { new DataView(bytes.buffer).setUint32(bytes.length - 4, chapId + 1); rest.push(bytes); continue; }
    if (k.type === 'trak') {
      const inner = boxes(d, k.start + 8, k.start + k.size);
      const hdlr = findDeep(d, inner, ['mdia', 'hdlr']);
      const isSound = hdlr && String.fromCharCode(...d.slice(hdlr.start + 16, hdlr.start + 20)) === 'soun';
      if (isSound && !inner.some((b) => b.type === 'tref')) {
        const tk = inner.find((b) => b.type === 'tkhd');
        const parts = inner.map((b) => d.slice(b.start, b.start + b.size));
        const at = inner.indexOf(tk) + 1;
        parts.splice(at, 0, box('tref', box('chap', u32(chapId))));
        rest.push(box('trak', ...parts));
        continue;
      }
    }
    rest.push(bytes);
  }
  const before = d.slice(0, moov.start);
  // Mark it as an audiobook ("M4B ") in ftyp's major brand.
  const ftyp = top.find((b) => b.type === 'ftyp');
  if (ftyp) before.set(str('M4B '), ftyp.start + 8);
  const build = (offset) => box('moov', ...rest, trakFor(offset), udta);
  const size = build(0).length;
  const dataOffset = before.length + size + 8;
  const newMoov = build(dataOffset);
  return u8(before, newMoov, box('mdat', ...samples));
}

function findDeep(d, list, path) {
  let cur = list.find((b) => b.type === path[0]);
  for (let i = 1; cur && i < path.length; i++) cur = boxes(d, cur.start + cur.head, cur.start + cur.size).find((b) => b.type === path[i]);
  return cur;
}

// ---------- MP3 (ID3v2.3) ----------

const utf16 = (s) => {
  const out = new Uint8Array(2 + s.length * 2 + 2);
  out[0] = 0xff; out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + i * 2] = c & 255; out[3 + i * 2] = c >> 8; }
  return out;
};
const frame = (id, ...body) => { const b = u8(...body); return u8(str(id), u32(b.length), zeros(2), b); };
const textFrame = (id, s) => frame(id, new Uint8Array([1]), utf16(s));

/** An ID3v2.3 tag with title, author, cover and chapters, to go in front of the MP3's bytes. */
export function id3WithChapters({ chapters, duration, title, author, cover }) {
  const ms = Math.round(duration * 1000);
  const frames = [];
  if (title) frames.push(textFrame('TIT2', title), textFrame('TALB', title));
  if (author) frames.push(textFrame('TPE1', author));
  frames.push(textFrame('TCON', 'Audiobook'));
  if (cover?.bytes?.length) frames.push(frame('APIC', new Uint8Array([0]), str(cover.type || 'image/jpeg'), zeros(1), new Uint8Array([3]), zeros(1), cover.bytes));
  const list = chapters.length ? chapters : [{ t: 0, title: title || 'Chapter 1' }];
  const ids = list.map((_, i) => `ch${i}`);
  frames.push(frame('CTOC', str('toc'), zeros(1), new Uint8Array([0x03, list.length]), ...ids.map((id) => u8(str(id), zeros(1)))));
  list.forEach((c, i) => {
    const start = Math.max(0, Math.round(c.t * 1000));
    const end = i + 1 < list.length ? Math.round(list[i + 1].t * 1000) : ms;
    frames.push(frame('CHAP', str(ids[i]), zeros(1), u32(start), u32(Math.max(start, end)), u32(0xffffffff), u32(0xffffffff), textFrame('TIT2', c.title)));
  });
  const body = u8(...frames);
  const n = body.length;
  const size = new Uint8Array([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
  return u8(str('ID3'), new Uint8Array([3, 0, 0]), size, body);
}
