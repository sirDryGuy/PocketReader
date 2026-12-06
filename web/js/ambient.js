// Background sounds (rain, ocean, café, fireplace) under the reading voice, made on the phone.
// Each is a 45-second loop whose end fades into its start, so it repeats without a seam. It plays
// in its own looping <audio> element, alongside the music if that's on too.
//
// As with the music, iPhones don't let a page change an element's volume, so the level is part of
// the sound when it's made (making one takes well under a second).

import { wavBlob, silentWavURL, settings, saveSettings } from './voice-engine.js';
import * as db from './db.js';

export const SOUNDS = {
  rain: { label: 'Rain', sub: 'Steady rain on a window' },
  ocean: { label: 'Ocean', sub: 'Slow waves on a beach' },
  cafe: { label: 'Café', sub: 'Quiet talk and cups' },
  fire: { label: 'Fireplace', sub: 'A crackling fire' },
};
export const SOUND_LEVELS = {
  quiet: { label: 'Quiet', db: -22 },
  medium: { label: 'Medium', db: -16 },
  louder: { label: 'Louder', db: -11 },
};

const RATE = 22050;
const LOOP = 45;    // seconds
const FADE = 4;     // seconds the end fades into the start
const VERSION = 1;  // bump when the sounds change, so old ones are made again

export class Ambient extends EventTarget {
  constructor() {
    super();
    const s = settings();
    this.sound = SOUNDS[s.ambientSound] ? s.ambientSound : 'off';
    this.level = SOUND_LEVELS[s.ambientLevel] ? s.ambientLevel : 'medium';
    this.audio = document.createElement('audio');
    this.audio.setAttribute('playsinline', '');
    this.audio.loop = true;
    this.audio.preload = 'auto';
    document.body.appendChild(this.audio);
    this.url = null;
    this.wanted = false;
    this.unlocked = false;
    this.gen = 0;
    this.startedAt = 0; // when the sound last started playing
    this.audio.addEventListener('playing', () => { this.startedAt = Date.now(); });
  }

  get on() { return this.sound !== 'off'; }
  get label() { return this.on ? SOUNDS[this.sound].label : 'Off'; }
  emit() { this.dispatchEvent(new Event('change')); }

  /** Lets this element play later without a tap. Call during a tap. */
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    if (!this.audio.getAttribute('src')) {
      this.audio.src = silentWavURL();
      this.audio.play().catch(() => {});
    }
  }

  setSound(sound) {
    if (!SOUNDS[sound]) sound = 'off';
    if (sound === this.sound) return;
    this.sound = sound;
    saveSettings({ ambientSound: sound });
    this.load();
    this.emit();
  }

  setLevel(level) {
    if (!SOUND_LEVELS[level] || level === this.level) return;
    this.level = level;
    saveSettings({ ambientLevel: level });
    this.load(true);
    this.emit();
  }

  play() {
    this.wanted = true;
    if (!this.on) return;
    if (this.url && this.audio.getAttribute('src') === this.url) { if (this.audio.paused) this.audio.play().catch(() => {}); }
    else this.load();
  }

  pause() {
    this.wanted = false;
    this.audio.pause();
  }

  /** Puts the chosen sound in the element (made now if it hasn't been yet). */
  async load(keepPlace = false) {
    const gen = ++this.gen;
    if (!this.on) {
      this.audio.pause();
      return;
    }
    const at = keepPlace ? this.audio.currentTime : 0;
    const blob = await soundBlob(this.sound, this.level);
    if (gen !== this.gen) return;
    const old = this.url;
    this.url = URL.createObjectURL(blob);
    this.audio.src = this.url;
    if (at) this.audio.addEventListener('loadedmetadata', () => { try { this.audio.currentTime = at % LOOP; } catch {} }, { once: true });
    if (this.wanted) this.audio.play().catch(() => {});
    if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
  }
}

/** The sound as a WAV file, made once and kept. */
export async function soundBlob(sound, level) {
  const key = `ambient:${sound}:${level}:${VERSION}`;
  const hit = await db.get('music', key).catch(() => null);
  if (hit?.blob) return hit.blob;
  const pcm = makeSound(sound, SOUND_LEVELS[level]?.db ?? -16);
  const blob = wavBlob(pcm, RATE);
  await db.put('music', { blob, sound, level, created: Date.now() }, key).catch(() => {});
  return blob;
}

// ---------------- Making the sounds ----------------

/** Mono samples of a seamless loop, at about `db` next to the voice. */
export function makeSound(sound, db = -16) {
  const n = LOOP * RATE, f = FADE * RATE;
  const rnd = random(sound.length * 7919 + 17);
  const raw = MAKERS[sound](n + f, rnd);
  // The end fades into the start: sample n - 1 is followed by sample 0, which is where raw[n] was.
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i < f) {
      const t = i / f;
      out[i] = raw[i] * Math.sin(t * Math.PI / 2) + raw[n + i] * Math.cos(t * Math.PI / 2);
    } else out[i] = raw[i];
  }
  // Level: the voice is at about −27 dB RMS; peaks are kept below clipping.
  let sum = 0, peak = 0;
  for (let i = 0; i < n; i++) { sum += out[i] * out[i]; peak = Math.max(peak, Math.abs(out[i])); }
  const rms = Math.sqrt(sum / n) || 1;
  const gain = Math.min(Math.pow(10, (-27 + db) / 20) / rms, 0.9 / (peak || 1));
  for (let i = 0; i < n; i++) out[i] *= gain;
  return out;
}

function random(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** A two-pole filter (the usual "biquad" low-pass, high-pass and band-pass shapes). */
function biquad(type, freq, q = 0.707) {
  const w = 2 * Math.PI * freq / RATE, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'low') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; }
  else if (type === 'high') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  const B0 = b0 / a0, B1 = b1 / a0, B2 = b2 / a0, A1 = a1 / a0, A2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = B0 * x + B1 * x1 + B2 * x2 - A1 * y1 - A2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

function pink(rnd) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out * 0.11;
  };
}

function brown(rnd) {
  let last = 0;
  return () => { last = (last + 0.02 * (rnd() * 2 - 1)) / 1.02; return last * 3.5; };
}

/** Short sounds dropped in at random: `rate` a second, each made by `hit(out, at, rnd)`. */
function scatter(out, rate, rnd, hit) {
  for (let t = 0; t < out.length;) {
    t += Math.round((-Math.log(1 - rnd()) / rate) * RATE);
    if (t < out.length) hit(out, t, rnd);
  }
}

/** A gentle wander between 0 and 1, changing over about `secs` seconds. */
function drift(rnd, secs) {
  let v = rnd(), target = rnd(), step = 1 / (secs * RATE);
  return () => {
    v += (target - v) * step * 4;
    if (Math.abs(target - v) < 0.02) target = rnd();
    return v;
  };
}

const MAKERS = {
  rain(n, rnd) {
    const out = new Float32Array(n);
    const noise = pink(rnd), hp = biquad('high', 500), lp = biquad('low', 7000), body = biquad('low', 900);
    const deep = brown(rnd), swell = drift(rnd, 6);
    for (let i = 0; i < n; i++) {
      const hiss = lp(hp(noise()));
      out[i] = hiss * (0.75 + 0.25 * swell()) + body(deep()) * 0.25;
    }
    // Drops on the window: tiny bright ticks, some closer (louder) than others.
    scatter(out, 28, rnd, (o, at, r) => {
      const amp = 0.04 + 0.25 * r() ** 3, f = 2200 + r() * 3500, len = Math.round(RATE * (0.004 + r() * 0.01));
      const bp = biquad('band', f, 3);
      for (let i = 0; i < len && at + i < o.length; i++) o[at + i] += bp((r() * 2 - 1) * amp * Math.exp(-i / (len / 4)));
    });
    return out;
  },

  ocean(n, rnd) {
    const out = new Float32Array(n);
    const noise = pink(rnd), deep = brown(rnd);
    const lpA = biquad('low', 600), lpB = biquad('low', 2500), hp = biquad('high', 60);
    // Waves every 7 to 11 seconds: a rise, a crash, then a long wash back.
    const env = new Float32Array(n);
    for (let t = Math.round(rnd() * 3 * RATE); t < n;) {
      const len = Math.round((7 + rnd() * 4) * RATE), size = 0.6 + rnd() * 0.4;
      for (let i = 0; i < len * 1.6 && t + i < n; i++) {
        const x = i / len;
        const e = x < 0.3 ? Math.sin((x / 0.3) * Math.PI / 2) ** 2 : Math.exp(-(x - 0.3) * 2.2);
        env[t + i] = Math.max(env[t + i], e * size);
      }
      t += len;
    }
    for (let i = 0; i < n; i++) {
      const e = env[i];
      out[i] = hp(lpA(deep()) * (0.35 + 0.65 * e) + lpB(noise()) * (0.08 + 0.9 * e * e));
    }
    return out;
  },

  fire(n, rnd) {
    const out = new Float32Array(n);
    const deep = brown(rnd), lp = biquad('low', 380), roar = drift(rnd, 3), hiss = pink(rnd), hp = biquad('high', 3000);
    for (let i = 0; i < n; i++) out[i] = lp(deep()) * (0.5 + 0.5 * roar()) * 0.9 + hp(hiss()) * 0.03;
    // Crackles and pops: sometimes alone, sometimes a quick run of them.
    scatter(out, 5, rnd, (o, at, r) => {
      const run = r() < 0.3 ? 2 + Math.floor(r() * 5) : 1;
      for (let k = 0; k < run; k++) {
        const start = at + Math.round(k * r() * 0.08 * RATE);
        const amp = 0.4 + 1.4 * r() ** 2, len = Math.round(RATE * (0.002 + r() * 0.012));
        const bp = biquad('band', 1200 + r() * 4000, 1.5);
        for (let i = 0; i < len * 3 && start + i < o.length; i++) o[start + i] += bp((r() * 2 - 1) * amp * Math.exp(-i / len));
      }
    });
    return out;
  },

  cafe(n, rnd) {
    const out = new Float32Array(n);
    const room = brown(rnd), roomLp = biquad('low', 300);
    // Voices: a few people talking, each as speech-shaped noise switching on and off in syllables.
    const voices = Array.from({ length: 5 }, () => {
      const noise = pink(rnd), bp = biquad('band', 350 + rnd() * 900, 1.2), bp2 = biquad('band', 1200 + rnd() * 1400, 2);
      let syll = 0, phase = rnd(), talking = rnd() < 0.5, until = rnd() * 4 * RATE;
      const speed = (3.5 + rnd() * 2.5) / RATE, gain = 0.4 + rnd() * 0.6;
      return (i) => {
        if (i > until) { talking = !talking; until = i + (talking ? 2 + rnd() * 6 : 1 + rnd() * 5) * RATE; }
        phase += speed;
        if (phase >= 1) { phase -= 1; syll = talking ? 0.4 + rnd() * 0.6 : 0; }
        const e = syll * Math.sin(phase * Math.PI) ** 2;
        const x = noise();
        return (bp(x) + bp2(x) * 0.4) * e * gain;
      };
    });
    const muffle = biquad('low', 2200);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (const voice of voices) v += voice(i);
      out[i] = muffle(v) * 1.2 + roomLp(room()) * 0.1;
    }
    // Cups and spoons now and then: a few bell-like partials that ring briefly.
    scatter(out, 0.35, rnd, (o, at, r) => {
      const f = 1800 + r() * 2400, amp = 0.03 + r() * 0.06, len = Math.round(RATE * (0.15 + r() * 0.25));
      const parts = [1, 2.76, 5.4].map((m, k) => [f * m, amp / (k + 1)]);
      for (let i = 0; i < len && at + i < o.length; i++) {
        let v = 0;
        for (const [pf, pa] of parts) v += Math.sin(2 * Math.PI * pf * i / RATE) * pa;
        o[at + i] += v * Math.exp(-i / (len / 5));
      }
    });
    return out;
  },
};
