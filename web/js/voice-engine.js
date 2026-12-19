// Shared pieces for making audio: the neural voice worker, MP3 encoding, settings.

export function settings() {
  try { return JSON.parse(localStorage.getItem('pr-settings') || '{}'); } catch { return {}; }
}
export function saveSettings(patch) {
  try { localStorage.setItem('pr-settings', JSON.stringify({ ...settings(), ...patch })); } catch {}
}

/** MP3 encoders add a little silence at the start; sentence times are shifted by this much. */
export const MP3_DELAY = 0.05;

export class TTSWorker {
  constructor() {
    this.w = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
    this.pending = new Map();
    this.seq = 0;
    this.onProgress = null;
    this.loadWaiter = null;
    this.w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') this.onProgress?.(m.loaded, m.total);
      else if (m.type === 'ready') { this.loadWaiter?.resolve(); this.loadWaiter = null; }
      else if (m.type === 'audio') { this.pending.get(m.id)?.resolve(m); this.pending.delete(m.id); }
      else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id != null && this.pending.has(m.id)) { this.pending.get(m.id).reject(err); this.pending.delete(m.id); }
        else if (this.loadWaiter) { this.loadWaiter.reject(err); this.loadWaiter = null; }
      }
    };
    this.w.onerror = (e) => {
      const err = new Error(e.message || 'Voice engine crashed');
      this.loadWaiter?.reject(err); this.loadWaiter = null;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }
  load(voice) {
    return new Promise((resolve, reject) => {
      this.loadWaiter = { resolve, reject };
      this.w.postMessage({ type: 'load', voice });
    });
  }
  /** Speaks `text` at `speed` (1 = normal), as `speaker` in a voice with many. Resolves {pcm: Float32Array, sampleRate}. */
  speak(text, speed = 1, speaker = 0) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.w.postMessage({ type: 'speak', id, text, speed, speaker });
    });
  }
  /** Stops the worker. Anything still waiting for it fails with an AbortError instead of waiting forever. */
  terminate() {
    this.w.terminate();
    const err = new DOMException('The voice was stopped.', 'AbortError');
    this.loadWaiter?.reject(err);
    this.loadWaiter = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}

let encoder = null;
const waiting = new Map();
let streamSeq = 0;
function encoderWorker() {
  if (!encoder) {
    encoder = new Worker(new URL('./encode-worker.js', import.meta.url), { type: 'module' });
    encoder.onmessage = (e) => {
      const m = e.data;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.type === 'done') w.resolve(m.blob); else w.reject(new Error(m.message));
    };
    encoder.onerror = (e) => {
      for (const w of waiting.values()) w.reject(new Error(e.message || 'Audio encoder crashed'));
      waiting.clear();
      encoder = null;
    };
  }
  return encoder;
}

/** Builds one MP3 from pieces of audio, encoded in a background worker. Mono, or stereo with channels = 2. */
export class Mp3Stream {
  constructor(sampleRate, kbps = 48, channels = 1) {
    this.id = ++streamSeq;
    this.sampleRate = sampleRate;
    this.samples = 0;
    encoderWorker().postMessage({ type: 'start', id: this.id, sampleRate, kbps, channels });
  }
  /** Adds audio: one channel, or left and right for stereo. */
  push(pcm, right) {
    this.samples += pcm.length;
    const copy = pcm.slice(); // the original may still be needed (e.g. for video)
    const r = right ? right.slice() : null;
    encoderWorker().postMessage({ type: 'chunk', id: this.id, pcm: copy, right: r }, r ? [copy.buffer, r.buffer] : [copy.buffer]);
  }
  silence(n) {
    this.samples += n;
    encoderWorker().postMessage({ type: 'chunk', id: this.id, silence: n });
  }
  get seconds() { return this.samples / this.sampleRate; }
  finish() {
    return new Promise((resolve, reject) => {
      waiting.set(this.id, { resolve, reject });
      encoderWorker().postMessage({ type: 'end', id: this.id });
    });
  }
  cancel() { encoder?.postMessage({ type: 'cancel', id: this.id }); }
}

export function silentWavURL() {
  return wavURL(new Float32Array(2205), 22050);
}

/** A playable WAV of mono samples (-1..1). */
export function wavURL(pcm, rate) {
  return URL.createObjectURL(wavBlob(pcm, rate));
}

export function wavBlob(pcm, rate) {
  const n = pcm.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

/** Seconds → "3 h 20 min", "12 min", "40 s". */
export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${sec} s`;
}
