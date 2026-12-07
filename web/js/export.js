// Downloads: a reading as a video (the text, with each sentence highlighted as it's read) or as audio.
//
// Video is made one of two ways:
//  - fast: frames and sound are encoded directly (WebCodecs H.264 + AAC) into an MP4 — much faster than real time;
//  - real time: if this phone can't encode AAC sound, the video is recorded while the audio plays silently,
//    so making it takes as long as the video itself.

import { pageContent, sentenceText, speakable } from './text.js';
import { Mp3Stream, MP3_DELAY, silentWavURL } from './voice-engine.js';

const W = 720, H = 1280;
const SENTENCE_GAP = 0.12, PARAGRAPH_GAP = 0.45, PAGE_GAP = 0.6;
const VIDEO_CODECS = ['avc1.4d0028', 'avc1.42e028', 'avc1.640028', 'avc1.42001f'];

let caps = null;
export const capabilitiesSync = () => caps;
/** What this browser can encode. */
export async function capabilities() {
  if (caps) return caps;
  caps = { video: null, audio: null, record: null };
  try {
    if (window.VideoEncoder) {
      for (const codec of VIDEO_CODECS) {
        const r = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate: 900_000 });
        if (r.supported) { caps.video = codec; break; }
      }
    }
    if (window.AudioEncoder) {
      for (const [codec, sampleRate, mux] of [['mp4a.40.2', 22050, 'aac'], ['mp4a.40.2', 44100, 'aac'], ['mp4a.40.2', 48000, 'aac'], ['opus', 48000, 'opus']]) {
        // Opus inside MP4 doesn't save to the iPhone's Photos app, so only use it elsewhere.
        if (mux === 'opus' && /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) continue;
        const r = await AudioEncoder.isConfigSupported({ codec, sampleRate, numberOfChannels: 1, bitrate: 64000 });
        if (r.supported) { caps.audio = { codec, sampleRate, mux }; break; }
      }
    }
  } catch {}
  if (window.MediaRecorder && HTMLCanvasElement.prototype.captureStream) {
    caps.record = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || null;
  }
  caps.fastVideo = !!(caps.video && caps.audio);
  return caps;
}

// ---------- Drawing the text ----------

const FONT = '34px Georgia, "Times New Roman", serif';
const LINE = 54, MARGIN = 56, TOP = 150, BOTTOM = 130;

/** Lays out a page's text into lines of word runs tagged with their sentence. */
function layout(ctx, content) {
  ctx.font = FONT;
  const maxW = W - MARGIN * 2;
  const lines = [];
  let line = [], x = 0, y = 0;
  const space = ctx.measureText(' ').width;
  const newLine = (extra = 0) => { if (line.length) lines.push({ y, runs: line }); line = []; x = 0; y += LINE + extra; };
  let prevEnd = 0;
  content.sentences.forEach((s, si) => {
    if (/\n\s*\n/.test(content.text.slice(prevEnd, s.start)) && line.length) newLine(LINE * 0.45);
    prevEnd = s.end;
    for (const word of content.text.slice(s.start, s.end).split(/\s+/).filter(Boolean)) {
      const w = ctx.measureText(word).width;
      if (x > 0 && x + space + w > maxW) newLine();
      const gap = x > 0 ? space : 0;
      line.push({ x: x + gap, w, text: word, s: si, lead: gap });
      x += gap + w;
    }
  });
  newLine();
  return { lines, height: y };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawFrame(ctx, st) {
  const { lay, sentence, header, sub, progress } = st;
  ctx.fillStyle = '#f7f4ee';
  ctx.fillRect(0, 0, W, H);
  // Header
  ctx.fillStyle = '#c2571a';
  ctx.font = '600 26px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(clip(ctx, header, W - MARGIN * 2), MARGIN, 76);
  ctx.fillStyle = '#77716a';
  ctx.font = '24px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(clip(ctx, sub, W - MARGIN * 2), MARGIN, 112);
  // Text, scrolled so the sentence being read sits in the upper third.
  const area = H - TOP - BOTTOM;
  const first = lay.lines.find((l) => l.runs.some((r) => r.s === sentence));
  let scroll = first ? first.y - area * 0.3 : 0;
  scroll = Math.max(0, Math.min(scroll, lay.height - area));
  ctx.save();
  ctx.beginPath(); ctx.rect(0, TOP - 10, W, area + 20); ctx.clip();
  ctx.font = FONT;
  for (const l of lay.lines) {
    const y = TOP + l.y - scroll;
    if (y < TOP - LINE || y > TOP + area + LINE) continue;
    // Highlight behind the current sentence's words, joined into one band per line.
    const hl = l.runs.filter((r) => r.s === sentence);
    if (hl.length) {
      const x0 = MARGIN + hl[0].x - 6, x1 = MARGIN + hl[hl.length - 1].x + hl[hl.length - 1].w + 6;
      ctx.fillStyle = '#fde7a6';
      roundRect(ctx, x0, y - 4, x1 - x0, LINE - 6, 8);
      ctx.fill();
    }
    for (const r of l.runs) {
      ctx.fillStyle = r.s === sentence ? '#1d1b18' : r.s < sentence ? '#8a847c' : '#1d1b18';
      ctx.fillText(r.text, MARGIN + r.x, y + 38);
    }
  }
  ctx.restore();
  // Fade the text out at the top and bottom edges.
  for (const [y0, y1] of [[TOP - 12, TOP + 24], [H - BOTTOM + 12, H - BOTTOM - 24]]) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, 'rgba(247,244,238,1)'); g.addColorStop(1, 'rgba(247,244,238,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
  }
  // Footer progress
  ctx.fillStyle = '#e4ded4';
  roundRect(ctx, MARGIN, H - 78, W - MARGIN * 2, 8, 4); ctx.fill();
  ctx.fillStyle = '#c2571a';
  roundRect(ctx, MARGIN, H - 78, Math.max(8, (W - MARGIN * 2) * progress), 8, 4); ctx.fill();
  ctx.fillStyle = '#77716a';
  ctx.font = '22px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.fillText('Pocket Reader', MARGIN, H - 36);
}

function clip(ctx, s, maxW) {
  if (ctx.measureText(s).width <= maxW) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

// ---------- Estimates ----------

/**
 * Rough numbers for a download. `chars` = characters of text, `sentences` = sentence count.
 * `makeSpeed` = seconds of audio this phone makes per second at normal speed.
 */
export function estimate({ chars, sentences, speed, format, charsPerSecond, makeSpeed, fast }) {
  const audioSecs = chars / charsPerSecond / speed;
  // Faster speech is quicker to make, roughly in proportion.
  const synth = audioSecs / makeSpeed;
  let makeSecs, bytes;
  if (format !== 'video') {
    makeSecs = synth * 1.05;
    bytes = audioSecs * 6000; // 48 kbps
  } else if (fast) {
    makeSecs = synth * 1.15 + sentences * 0.04;
    bytes = audioSecs * 8000 + sentences * 35000;
  } else {
    makeSecs = synth * 1.05 + audioSecs; // recorded in real time after the audio is made
    bytes = audioSecs * 150000;
  }
  return { audioSecs, makeSecs, bytes };
}

// ---------- Making ----------

/**
 * Makes a download.
 * pages: [{index, content}] (content from pageContent), or a function to load them lazily.
 * Returns {blob, ext, mime, seconds}.
 */
export async function make({ tts, title, author, cover, chapterOf, pages, speed, format, onProgress, onSpeed, signal, unlocked }) {
  const c = await capabilities();
  const total = pages.length;
  const totalChars = pages.reduce((s, p) => s + p.chars, 0) || 1;
  let doneChars = 0, busy = 0, made = 0;
  const check = () => { if (signal?.aborted) throw new DOMException('Stopped', 'AbortError'); };

  // Synthesize the whole selection in order, handing each sentence to `sink`.
  async function speakAll(sink) {
    for (let pi = 0; pi < total; pi++) {
      check();
      const content = pageContent(await pages[pi].load());
      await sink.page?.(pages[pi].index, content);
      const n = content.sentences.length;
      for (let i = 0; i < n; i++) {
        check();
        const text = speakable(sentenceText(content, i));
        let pcm = new Float32Array(0), rate = sink.rate || 22050;
        if (/[\p{L}\p{N}]/u.test(text)) {
          const t0 = performance.now();
          ({ pcm, sampleRate: rate } = await tts.speak(text, speed));
          busy += (performance.now() - t0) / 1000;
          made += (pcm.length / rate) * speed; // in seconds of normal-speed audio
          if (busy > 5) { onSpeed?.(made / busy); busy = 0; made = 0; }
        }
        const gapSecs = (i === n - 1 ? PAGE_GAP : content.paragraphEnds.has(i) ? PARAGRAPH_GAP : SENTENCE_GAP) / speed;
        await sink.sentence(i, pcm, rate, gapSecs);
        doneChars += text.length;
        onProgress?.({ fraction: doneChars / totalChars, page: pi + 1, pages: total, stage: 'making' });
      }
    }
    // Short downloads still teach the estimates how fast this phone is.
    if (busy > 1 && made > 2) onSpeed?.(made / busy);
  }

  if (format === 'book') return makeAudiobook({ c, title, author, cover, chapterOf, speakAll });

  if (format === 'audio') {
    let mp3 = null;
    try {
      await speakAll({
        sentence: (i, pcm, rate, gap) => {
          if (!mp3) mp3 = new Mp3Stream(rate, 64);
          if (pcm.length) mp3.push(pcm);
          mp3.silence(Math.round(gap * rate));
        },
      });
    } catch (err) {
      mp3?.cancel(); // otherwise the encoder keeps everything made so far
      throw err;
    }
    if (!mp3) throw new Error('There’s no text to read in what you picked.');
    return { blob: await mp3.finish(), ext: 'mp3', mime: 'audio/mpeg', seconds: mp3.seconds };
  }

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const header = title;
  const state = { lay: null, sentence: 0, header, sub: '', progress: 0, progressFn: () => doneChars / totalChars };
  const setPage = (index, content) => {
    state.lay = layout(ctx, content);
    state.sentence = 0;
    const ch = chapterOf?.(index);
    state.sub = `${ch ? ch + ' · ' : ''}Page ${index + 1}`;
  };

  if (c.fastVideo) return makeFast({ c, canvas, ctx, state, setPage, speakAll, check });
  if (c.record) return makeRealtime({ c, canvas, ctx, state, setPage, speakAll, check, onProgress, signal, unlocked });
  throw new Error('This browser can’t make videos. Try Audio only instead.');
}

/**
 * An audiobook: one file with chapter marks, title, author and cover. M4B (AAC) where this phone can
 * encode AAC, otherwise an MP3 with ID3 chapters.
 */
async function makeAudiobook({ c, title, author, cover, chapterOf, speakAll }) {
  const { m4bWithChapters, id3WithChapters } = await import('./audiobook.js');
  const chapters = [];
  let last;
  const mark = (index, t) => {
    const name = chapterOf?.(index) || (chapters.length ? null : title);
    if (name && name !== last) { chapters.push({ t, title: name }); last = name; }
  };
  const info = { chapters, title, author, cover };

  if (c.audio?.mux === 'aac') {
    const { Muxer, ArrayBufferTarget } = await import('../vendor/media/mp4-muxer.mjs');
    const outRate = c.audio.sampleRate;
    const muxer = new Muxer({ target: new ArrayBufferTarget(), audio: { codec: 'aac', sampleRate: outRate, numberOfChannels: 1 }, fastStart: false, firstTimestampBehavior: 'offset' });
    let failure = null;
    const aenc = new AudioEncoder({ output: (chunk, meta) => { try { muxer.addAudioChunk(chunk, meta); } catch (e) { failure = failure || e; } }, error: (e) => { failure = e; } });
    aenc.configure({ codec: c.audio.codec, sampleRate: outRate, numberOfChannels: 1, bitrate: 64000 });
    let t = 0;
    const push = (pcm, rate) => {
      const data = rate === outRate ? pcm : resample(pcm, rate, outRate);
      if (!data.length) return;
      const ad = new AudioData({ format: 'f32', sampleRate: outRate, numberOfFrames: data.length, numberOfChannels: 1, timestamp: Math.round(t * 1e6), data });
      aenc.encode(ad);
      ad.close();
      t += data.length / outRate;
    };
    try {
      await speakAll({
        page: (index) => mark(index, t),
        sentence: async (i, pcm, rate, gap) => {
          if (failure) throw failure;
          push(pcm, rate);
          push(new Float32Array(Math.round(gap * rate)), rate);
          while (aenc.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 5));
        },
      });
      if (!t) throw new Error('There’s no text to read in what you picked.');
      await aenc.flush();
      if (failure) throw failure;
    } finally {
      try { if (aenc.state !== 'closed') aenc.close(); } catch {}
    }
    muxer.finalize();
    const bytes = m4bWithChapters(muxer.target.buffer, { ...info, duration: t });
    return { blob: new Blob([bytes], { type: 'audio/mp4' }), ext: 'm4b', mime: 'audio/mp4', seconds: t, chapters };
  }

  let mp3 = null;
  try {
    await speakAll({
      page: (index) => mark(index, mp3 ? mp3.seconds + MP3_DELAY : 0),
      sentence: (i, pcm, rate, gap) => {
        if (!mp3) mp3 = new Mp3Stream(rate, 64);
        if (pcm.length) mp3.push(pcm);
        mp3.silence(Math.round(gap * rate));
      },
    });
  } catch (err) {
    mp3?.cancel();
    throw err;
  }
  if (!mp3) throw new Error('There’s no text to read in what you picked.');
  const audio = await mp3.finish();
  const tag = id3WithChapters({ ...info, duration: mp3.seconds });
  return { blob: new Blob([tag, audio], { type: 'audio/mpeg' }), ext: 'mp3', mime: 'audio/mpeg', seconds: mp3.seconds, chapters };
}

/**
 * For the real-time video method, iOS only lets sound play if it was started from a tap.
 * Call this during the tap that starts the download; pass the result to make().
 */
export function unlockForRecording() {
  if (caps?.fastVideo) return null;
  try {
    const actx = new (window.AudioContext || window.webkitAudioContext)();
    actx.resume();
    const audio = new Audio();
    audio.setAttribute('playsinline', '');
    // A moment of silence, played now, so the element may play later without a tap.
    audio.src = silentWavURL();
    audio.play().catch(() => {});
    return { audio, actx };
  } catch {
    return null;
  }
}

async function makeFast({ c, canvas, ctx, state, setPage, speakAll, check }) {
  const { Muxer, ArrayBufferTarget } = await import('../vendor/media/mp4-muxer.mjs');
  const outRate = c.audio.sampleRate;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: W, height: H },
    audio: { codec: c.audio.mux, sampleRate: outRate, numberOfChannels: 1 },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });
  let failure = null;
  const guard = (fn) => (chunk, meta) => { try { fn(chunk, meta); } catch (e) { failure = failure || e; } };
  const venc = new VideoEncoder({ output: guard((chunk, meta) => muxer.addVideoChunk(chunk, meta)), error: (e) => { failure = e; } });
  venc.configure({ codec: c.video, width: W, height: H, bitrate: 900_000, latencyMode: 'quality' });
  const aenc = new AudioEncoder({ output: guard((chunk, meta) => muxer.addAudioChunk(chunk, meta)), error: (e) => { failure = e; } });
  aenc.configure({ codec: c.audio.codec, sampleRate: outRate, numberOfChannels: 1, bitrate: 64000 });

  let t = 0;          // seconds of sound written so far
  let lastKey = -100;
  let frames = 0;
  const pushFrame = async (time, duration) => {
    const key = time - lastKey >= 4 || frames === 0;
    if (key) lastKey = time;
    const f = new VideoFrame(canvas, { timestamp: Math.round(time * 1e6), duration: Math.max(1, Math.round(duration * 1e6)) });
    venc.encode(f, { keyFrame: key });
    f.close();
    frames++;
    while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 5));
  };
  // One picture per sentence, repeated every 2 s so the video can be scrubbed smoothly.
  const showFor = async (start, length) => {
    for (let ft = start; ft < start + length - 0.001; ft += 2) await pushFrame(ft, Math.min(2, start + length - ft));
  };
  const pushAudio = (pcm, rate) => {
    const data = rate === outRate ? pcm : resample(pcm, rate, outRate);
    if (!data.length) return;
    const ad = new AudioData({ format: 'f32', sampleRate: outRate, numberOfFrames: data.length, numberOfChannels: 1, timestamp: Math.round(t * 1e6), data });
    aenc.encode(ad);
    ad.close();
    t += data.length / outRate;
  };
  const closeEncoders = () => {
    for (const e of [venc, aenc]) { try { if (e.state !== 'closed') e.close(); } catch {} }
  };
  try {
    await speakAll({
      page: (index, content) => setPage(index, content),
      sentence: async (i, pcm, rate, gap) => {
        if (failure) throw failure;
        state.sentence = i;
        state.progress = state.progressFn();
        drawFrame(ctx, state);
        const start = t;
        pushAudio(pcm, rate);
        pushAudio(new Float32Array(Math.round(gap * rate)), rate);
        await showFor(start, t - start);
        while (aenc.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 5));
      },
    });
    if (!frames) throw new Error('There’s no text to read in what you picked.');
    await venc.flush();
    await aenc.flush();
    if (failure) throw failure;
  } finally {
    // Also when stopped or failed: phones only have a few encoders, and a left-open one can block the next try.
    closeEncoders();
  }
  muxer.finalize();
  return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), ext: 'mp4', mime: 'video/mp4', seconds: t };
}

function resample(pcm, from, to) {
  const n = Math.round((pcm.length * to) / from);
  const out = new Float32Array(n);
  const k = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * k, i0 = Math.floor(x), f = x - i0;
    out[i] = (pcm[i0] || 0) * (1 - f) + (pcm[i0 + 1] ?? pcm[i0] ?? 0) * f;
  }
  return out;
}

async function makeRealtime({ c, canvas, ctx, state, setPage, speakAll, check, onProgress, signal, unlocked }) {
  // 1. Make all the audio (as one MP3) and remember when each sentence starts.
  const marks = []; // {t, page, content, sentence}
  let mp3 = null, pageInfo = null;
  try {
    await speakAll({
      page: (index, content) => { pageInfo = { index, content }; },
      sentence: (i, pcm, rate, gap) => {
        if (!mp3) mp3 = new Mp3Stream(rate, 64);
        marks.push({ t: mp3.seconds + (marks.length ? MP3_DELAY : 0), page: pageInfo.index, content: pageInfo.content, sentence: i });
        if (pcm.length) mp3.push(pcm);
        mp3.silence(Math.round(gap * rate));
      },
    });
  } catch (err) {
    mp3?.cancel();
    unlocked?.actx?.close().catch(() => {});
    throw err;
  }
  if (!mp3) throw new Error('There’s no text to read in what you picked.');
  const audioBlob = await mp3.finish();
  check();

  // 2. Play it silently into a recorder together with the drawn text.
  const url = URL.createObjectURL(audioBlob);
  const audio = unlocked?.audio || new Audio();
  audio.src = url;
  audio.preload = 'auto';
  const actx = unlocked?.actx || new (window.AudioContext || window.webkitAudioContext)();
  const dest = actx.createMediaStreamDestination();
  actx.createMediaElementSource(audio).connect(dest);
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: c.record, videoBitsPerSecond: 900_000, audioBitsPerSecond: 64000 });
  const parts = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  let mi = -1, shownPage = -1;
  const draw = () => {
    const now = audio.currentTime;
    let j = mi < 0 ? 0 : mi;
    while (j + 1 < marks.length && marks[j + 1].t <= now) j++;
    mi = j;
    const m = marks[j];
    if (m.page !== shownPage) { setPage(m.page, m.content); shownPage = m.page; }
    state.sentence = m.sentence;
    state.progress = audio.duration ? now / audio.duration : 0;
    // Redraw every tick: a canvas stream only sends frames when the canvas is painted.
    drawFrame(ctx, state);
    onProgress?.({ fraction: audio.duration ? now / audio.duration : 0, stage: 'recording' });
  };
  draw();
  await actx.resume();
  const done = new Promise((resolve, reject) => {
    rec.onstop = resolve;
    audio.onended = () => setTimeout(() => rec.state !== 'inactive' && rec.stop(), 300);
    audio.onerror = () => reject(new Error('Couldn’t play the audio for recording.'));
    signal?.addEventListener('abort', () => { audio.pause(); if (rec.state !== 'inactive') rec.stop(); reject(new DOMException('Stopped', 'AbortError')); });
  });
  rec.start(1000);
  await audio.play();
  const timer = setInterval(draw, 100);
  try {
    await done;
  } finally {
    clearInterval(timer);
    audio.pause();
    URL.revokeObjectURL(url);
    actx.close();
  }
  const type = c.record.split(';')[0];
  return { blob: new Blob(parts, { type }), ext: type === 'video/mp4' ? 'mp4' : 'webm', mime: type, seconds: mp3.seconds };
}

/**
 * Opens the share sheet for one or more files ("Save Video" / "Save N Videos" / "Save to Files"), or
 * downloads them where sharing isn't available. items: [{blob, name, mime}].
 * Returns 'shared', 'cancelled', 'downloaded', or 'failed' (several files couldn't be shared at once).
 */
export async function saveFiles(items) {
  const files = items.map((x) => new File([x.blob], x.name, { type: x.mime }));
  if (navigator.canShare?.({ files })) {
    try {
      // Only the files: sharing extra items alongside them can hide "Save Video" on iPhone.
      await navigator.share({ files });
      return 'shared';
    } catch (err) {
      if (err.name === 'AbortError') return 'cancelled';
      if (files.length > 1) return 'failed'; // e.g. too much at once; they can be saved one at a time
    }
  } else if (files.length > 1 && navigator.canShare?.({ files: files.slice(0, 1) })) {
    return 'failed'; // this phone shares files, just not this many together
  }
  for (const f of files) {
    const url = URL.createObjectURL(f);
    const a = document.createElement('a');
    a.href = url; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (files.length > 1) await new Promise((r) => setTimeout(r, 400)); // browsers drop downloads started too close together
  }
  return 'downloaded';
}

/** One file: see saveFiles. */
export const saveFile = (blob, name, mime) => saveFiles([{ blob, name, mime }]);
