// Small changes to the voice's audio as it's made (settings in "Listening options"):
// trimming the silence around sentences, a voice boost for noisy places, and a chime for new chapters.

/** The sentence without the quiet at its start and end (a few milliseconds are kept, so words aren't clipped). */
export function trimSilence(pcm, rate, keep = 0.03) {
  const loud = 0.012;
  let a = 0, b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < loud) a++;
  while (b > a && Math.abs(pcm[b]) < loud) b--;
  const pad = Math.round(keep * rate);
  a = Math.max(0, a - pad);
  b = Math.min(pcm.length - 1, b + pad);
  return a === 0 && b === pcm.length - 1 ? pcm : pcm.slice(a, b + 1);
}

/**
 * Voice boost: brings out the consonants a little and evens out loud and quiet parts (a gentle
 * compressor), then raises the level, so speech stays clear over a car or a train.
 */
export function boostVoice(pcm, rate) {
  const out = new Float32Array(pcm.length);
  // Presence: add back some of what's above ~1.5 kHz.
  const k = Math.exp(-2 * Math.PI * 1500 / rate);
  let low = 0;
  for (let i = 0; i < pcm.length; i++) {
    low = (1 - k) * pcm[i] + k * low;
    out[i] = pcm[i] + 0.45 * (pcm[i] - low);
  }
  // Compressor: above −26 dB, levels rise only a third as fast. Then +9 dB, and a soft limit.
  const att = Math.exp(-1 / (0.004 * rate)), rel = Math.exp(-1 / (0.12 * rate));
  const thr = Math.pow(10, -26 / 20), ratio = 3, makeup = Math.pow(10, 9 / 20);
  let env = 0;
  for (let i = 0; i < out.length; i++) {
    const x = Math.abs(out[i]);
    env = x > env ? att * env + (1 - att) * x : rel * env + (1 - rel) * x;
    const g = env > thr ? Math.pow(env / thr, 1 / ratio - 1) : 1;
    out[i] = Math.tanh(out[i] * g * makeup * 0.95) / 0.95;
  }
  return out;
}

/** A soft two-note chime (about a second), played before a new chapter. */
export function chime(rate) {
  const n = Math.round(rate * 1.1);
  const out = new Float32Array(n);
  const notes = [[659.25, 0], [987.77, 0.16]]; // E5, then B5
  for (const [f, start] of notes) {
    const s0 = Math.round(start * rate);
    for (let i = s0; i < n; i++) {
      const t = (i - s0) / rate;
      const env = Math.min(1, t / 0.008) * Math.exp(-t * 4.5);
      out[i] += 0.16 * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2.01 * t) * Math.exp(-t * 6));
    }
  }
  return out;
}
