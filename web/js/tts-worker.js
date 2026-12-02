// Neural text-to-speech (Piper voices) running on the phone, inside a worker.
// Messages in:  {type:'load', voice}  {type:'speak', id, text, speed?}
// Messages out: {type:'progress', loaded, total}  {type:'ready'}  {type:'audio', id, pcm, sampleRate}  {type:'error', id?, message}
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { createPiperPhonemize } from '../vendor/piper/piper_phonemize.mjs';

const VENDOR = new URL('../vendor/', import.meta.url).href;
ort.env.wasm.wasmPaths = VENDOR + 'ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null;
let config = null;
let voiceId = null;

const VOICE_CACHE = 'pocketreader-voices-v1';

async function fetchCached(url, onProgress) {
  let cache = null;
  try { cache = await caches.open(VOICE_CACHE); } catch {}
  if (cache) {
    const hit = await cache.match(url);
    if (hit) return await hit.arrayBuffer();
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  let buf;
  if (res.body && onProgress) {
    const reader = res.body.getReader();
    const parts = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.length;
      onProgress(loaded, total);
    }
    const out = new Uint8Array(loaded);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    buf = out.buffer;
  } else {
    buf = await res.arrayBuffer();
  }
  if (cache) {
    try { await cache.put(url, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })); } catch {}
  }
  return buf;
}

// The phonemizer (espeak-ng) is created once and reused for every sentence.
let phonemizer = null;
let pendingIds = null;
async function getPhonemizer() {
  if (phonemizer) return phonemizer;
  phonemizer = await createPiperPhonemize({
    print: (line) => {
      try { const ids = JSON.parse(line).phoneme_ids; if (pendingIds) pendingIds.push(ids); } catch {}
    },
    printErr: () => {},
    locateFile: (f) => VENDOR + 'piper/' + f,
  });
  return phonemizer;
}

async function phonemeIds(text) {
  const mod = await getPhonemizer();
  pendingIds = [];
  mod.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const out = pendingIds;
  pendingIds = null;
  return out;
}

async function load(voice) {
  if (voiceId === voice.id && session) { postMessage({ type: 'ready' }); return; }
  session = null;
  const cfgBuf = await fetchCached(voice.configUrl);
  config = JSON.parse(new TextDecoder().decode(cfgBuf));
  const model = await fetchCached(voice.modelUrl, (loaded, total) => postMessage({ type: 'progress', loaded, total: total || voice.size || 0 }));
  await getPhonemizer();
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  voiceId = voice.id;
  postMessage({ type: 'ready' });
}

async function speak(text, speed = 1) {
  const all = await phonemeIds(text);
  const inf = config.inference || {};
  const sr = config.audio?.sample_rate || 22050;
  const chunks = [];
  for (const ids of all) {
    if (!ids || ids.length < 3) continue;
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / speed, inf.noise_w ?? 0.8]), [3]),
    };
    if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const out = await session.run(feeds);
    chunks.push(out.output.data);
  }
  const len = chunks.reduce((s, c) => s + c.length, 0);
  const pcm = new Float32Array(len);
  let o = 0;
  for (const c of chunks) { pcm.set(c, o); o += c.length; }
  return { pcm, sampleRate: sr };
}

// Requests run one at a time, in order.
let queue = Promise.resolve();
self.onmessage = (e) => {
  const msg = e.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') await load(msg.voice);
      else if (msg.type === 'speak') {
        const { pcm, sampleRate } = await speak(msg.text, msg.speed || 1);
        postMessage({ type: 'audio', id: msg.id, pcm, sampleRate }, [pcm.buffer]);
      }
    } catch (err) {
      postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err) });
    }
  });
};
