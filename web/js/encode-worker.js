// MP3 encoding off the main thread. Audio is sent in pieces and comes back as one MP3 Blob.
// In:  {type:'start', id, sampleRate, kbps, channels?}  {type:'chunk', id, pcm?: Float32Array, right?: Float32Array, silence?: n}
//      {type:'end', id}  {type:'cancel', id}
// Out: {type:'done', id, blob}  {type:'error', id, message}
// Mono sessions send `pcm`; stereo sessions send `pcm` (left) and `right`.
import { Mp3Encoder } from '../vendor/media/lamejs.js';

const sessions = new Map();
const BLOCK = 1152;

function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const v = Math.max(-1, Math.min(1, f32[i]));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

function join(a, b) {
  if (!a.length) return b;
  const out = new Int16Array(a.length + b.length);
  out.set(a); out.set(b, a.length);
  return out;
}

/** Encodes whole blocks; the remainder waits for the next piece. `chans` holds one Int16Array per channel. */
function encode(s, chans) {
  const bufs = chans.map((c, i) => join(s.rest[i], c));
  const whole = bufs[0].length - (bufs[0].length % BLOCK);
  for (let i = 0; i < whole; i += BLOCK) {
    const out = s.channels === 2
      ? s.enc.encodeBuffer(bufs[0].subarray(i, i + BLOCK), bufs[1].subarray(i, i + BLOCK))
      : s.enc.encodeBuffer(bufs[0].subarray(i, i + BLOCK));
    if (out.length) s.parts.push(new Uint8Array(out));
  }
  s.rest = bufs.map((b) => b.slice(whole));
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'start') {
      const channels = m.channels === 2 ? 2 : 1;
      sessions.set(m.id, {
        enc: new Mp3Encoder(channels, m.sampleRate, m.kbps || 48), channels, parts: [],
        rest: Array.from({ length: channels }, () => new Int16Array(0)),
      });
    } else if (m.type === 'chunk') {
      const s = sessions.get(m.id);
      if (!s) return;
      let chans;
      if (m.pcm) chans = s.channels === 2 ? [toInt16(m.pcm), toInt16(m.right || m.pcm)] : [toInt16(m.pcm)];
      else chans = Array.from({ length: s.channels }, () => new Int16Array(m.silence || 0));
      encode(s, chans);
    } else if (m.type === 'end') {
      const s = sessions.get(m.id);
      if (!s) return;
      if (s.rest[0].length) {
        const pads = s.rest.map((r) => { const p = new Int16Array(BLOCK); p.set(r); return p; });
        const out = s.channels === 2 ? s.enc.encodeBuffer(pads[0], pads[1]) : s.enc.encodeBuffer(pads[0]);
        if (out.length) s.parts.push(new Uint8Array(out));
      }
      const tail = s.enc.flush();
      if (tail.length) s.parts.push(new Uint8Array(tail));
      sessions.delete(m.id);
      postMessage({ type: 'done', id: m.id, blob: new Blob(s.parts, { type: 'audio/mpeg' }) });
    } else if (m.type === 'cancel') {
      sessions.delete(m.id);
    }
  } catch (err) {
    sessions.delete(m.id);
    postMessage({ type: 'error', id: m.id, message: String(err?.message || err) });
  }
};
