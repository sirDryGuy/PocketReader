// MP3 encoding off the main thread. Audio is sent in pieces and comes back as one MP3 Blob.
// In:  {type:'start', id, sampleRate, kbps}  {type:'chunk', id, pcm?: Float32Array, silence?: n}  {type:'end', id}  {type:'cancel', id}
// Out: {type:'done', id, blob}  {type:'error', id, message}
import { Mp3Encoder } from '../vendor/media/lamejs.js';

const sessions = new Map();
const BLOCK = 1152;

function encode(s, int16) {
  // Keep whole blocks; carry the remainder to the next piece.
  let buf = int16;
  if (s.rest.length) {
    buf = new Int16Array(s.rest.length + int16.length);
    buf.set(s.rest); buf.set(int16, s.rest.length);
  }
  const whole = buf.length - (buf.length % BLOCK);
  for (let i = 0; i < whole; i += BLOCK) {
    const out = s.enc.encodeBuffer(buf.subarray(i, i + BLOCK));
    if (out.length) s.parts.push(new Uint8Array(out));
  }
  s.rest = buf.slice(whole);
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'start') {
      sessions.set(m.id, { enc: new Mp3Encoder(1, m.sampleRate, m.kbps || 48), parts: [], rest: new Int16Array(0) });
    } else if (m.type === 'chunk') {
      const s = sessions.get(m.id);
      if (!s) return;
      let int16;
      if (m.pcm) {
        int16 = new Int16Array(m.pcm.length);
        for (let i = 0; i < m.pcm.length; i++) {
          const v = Math.max(-1, Math.min(1, m.pcm[i]));
          int16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
        }
      } else int16 = new Int16Array(m.silence || 0);
      encode(s, int16);
    } else if (m.type === 'end') {
      const s = sessions.get(m.id);
      if (!s) return;
      if (s.rest.length) {
        const pad = new Int16Array(BLOCK);
        pad.set(s.rest);
        const out = s.enc.encodeBuffer(pad);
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
