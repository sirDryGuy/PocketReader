// Background music, composed and played on the phone: original songs in three styles (lofi, jazz,
// study), a new one every time, with no downloads.
//
// compose(style, seed, bars) writes a song as a list of notes; render(song, gain) plays it through an
// OfflineAudioContext (synth voices, drums, reverb) a few bars at a time and yields stereo PCM.

export const SAMPLE_RATE = 32000;

export const STYLES = {
  lofi: { label: 'Lofi', sub: 'Mellow beats, warm keys and vinyl crackle' },
  jazz: { label: 'Jazz', sub: 'Easy swing: piano, upright bass and brushes' },
  study: { label: 'Study', sub: 'Soft pads and piano, no drums' },
};

// ---------- Helpers ----------

/** Seeded random numbers (mulberry32), so a song can be made again exactly (e.g. at another volume). */
function random(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.range = (lo, hi) => lo + r() * (hi - lo);
  r.chance = (p) => r() < p;
  return r;
}

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Chord shapes without the root (the bass plays it), two inversions each, as semitones above the root.
const SHAPES = {
  maj7: [[4, 7, 11, 16], [7, 11, 12, 16]],
  maj9: [[4, 7, 11, 14], [11, 14, 16, 19]],
  six9: [[4, 9, 14, 19], [9, 14, 16, 19]],
  add9: [[4, 7, 12, 14], [7, 12, 14, 16]],
  m7: [[3, 7, 10, 12], [7, 10, 12, 15]],
  m9: [[3, 7, 10, 14], [10, 14, 15, 19]],
  m11: [[3, 10, 14, 17], [10, 15, 17, 19]],
  dom9: [[4, 10, 14, 19], [10, 14, 16, 19]],
  dom13: [[4, 10, 14, 21], [10, 14, 16, 21]],
  sus: [[5, 10, 14, 19], [10, 14, 17, 19]],
  m7b5: [[3, 6, 10, 12], [6, 10, 12, 15]],
};
// Chord tones (for melodies and bass), as pitch classes above the root.
const TONES = {
  maj7: [0, 4, 7, 11], maj9: [0, 4, 7, 11, 14], six9: [0, 4, 7, 9, 14], add9: [0, 4, 7, 14],
  m7: [0, 3, 7, 10], m9: [0, 3, 7, 10, 14], m11: [0, 3, 7, 10, 14, 17], dom9: [0, 4, 7, 10, 14],
  dom13: [0, 4, 7, 10, 14, 21], sus: [0, 5, 7, 10, 14], m7b5: [0, 3, 6, 10],
};

/** A chord voiced near `center` (MIDI), choosing the inversion that moves least. */
function voice(root, q, center, lo, hi) {
  let best = null;
  for (const shape of SHAPES[q]) {
    for (let base = lo - 24; base <= hi; base++) {
      if (((base % 12) + 12) % 12 !== root) continue;
      const notes = shape.map((i) => base + i);
      if (notes[0] < lo || notes[notes.length - 1] > hi) continue;
      const mean = notes.reduce((a, b) => a + b, 0) / notes.length;
      const cost = Math.abs(mean - center);
      if (!best || cost < best.cost) best = { notes, cost };
    }
  }
  return best ? best.notes : SHAPES[q][0].map((i) => 60 + root + i);
}

/** Nearest MIDI note to `near` whose pitch class is in `pcs`, within [lo, hi]. */
function nearestIn(pcs, near, lo, hi) {
  let best = null;
  for (let m = lo; m <= hi; m++) {
    if (!pcs.includes(((m % 12) + 12) % 12)) continue;
    if (best == null || Math.abs(m - near) < Math.abs(best - near)) best = m;
  }
  return best ?? near;
}

const pcsOf = (root, list) => list.map((i) => (root + i) % 12);

// Progressions: [degree above the key, chord quality] per bar.
const LOFI = [
  [[2, 'm9'], [7, 'dom13'], [0, 'maj9'], [9, 'm9']],
  [[5, 'maj9'], [4, 'm7'], [2, 'm9'], [0, 'maj9']],
  [[0, 'maj9'], [9, 'm9'], [5, 'maj9'], [7, 'sus']],
  [[9, 'm9'], [5, 'maj7'], [0, 'maj9'], [7, 'dom13']],
  [[5, 'maj9'], [7, 'dom9'], [4, 'm7'], [9, 'm9']],
  [[9, 'm11'], [2, 'm9'], [7, 'dom13'], [0, 'maj9']],
];
const JAZZ = [
  [[2, 'm9'], [7, 'dom13'], [0, 'maj9'], [9, 'dom13']],
  [[0, 'maj9'], [9, 'm9'], [2, 'm9'], [7, 'dom13'], [4, 'm7'], [9, 'dom13'], [2, 'm9'], [7, 'dom13']],
  [[11, 'm7b5'], [4, 'dom9'], [9, 'm9'], [9, 'm9'], [2, 'm9'], [7, 'dom13'], [0, 'maj9'], [0, 'six9']],
  [[0, 'six9'], [0, 'six9'], [2, 'm9'], [7, 'dom13'], [4, 'm7'], [9, 'dom13'], [2, 'm9'], [7, 'dom13']],
];
const STUDY = [
  [[0, 'add9'], [5, 'maj9']],
  [[9, 'm9'], [5, 'maj9'], [0, 'add9'], [7, 'sus']],
  [[0, 'maj9'], [4, 'm7'], [5, 'maj9'], [5, 'six9']],
  [[5, 'maj9'], [0, 'add9'], [9, 'm11'], [7, 'sus']],
];

const WORDS = {
  lofi: [['Rainy', 'Late', 'Soft', 'Paper', 'Slow', 'Velvet', 'Quiet', 'Sunday', 'Faded', 'Warm', 'Hazy', 'Golden', 'Sleepy', 'Cloudy', 'Midnight'],
    ['Window', 'Coffee', 'Pages', 'Lamp', 'Streets', 'Tapes', 'Balcony', 'Notebook', 'Moon', 'Morning', 'Rooftops', 'Polaroids', 'Kettle', 'Clouds', 'Radio']],
  jazz: [['Blue', 'Midnight', 'Smoky', 'Velvet', 'Late', 'Easy', 'Autumn', 'Uptown', 'Little', 'Lazy', 'Sunday', 'Moonlit', 'Quiet', 'Corner', 'Low'],
    ['Avenue', 'Lounge', 'Waltz', 'Steps', 'Hour', 'Café', 'Train', 'Rain', 'Light', 'Room', 'Street', 'Night', 'Groove', 'Swing', 'Shuffle']],
  study: [['Still', 'Distant', 'Gentle', 'Open', 'Paper', 'Morning', 'Slow', 'Pale', 'Floating', 'Clear', 'Evening', 'Hushed', 'Soft', 'Long', 'Silver'],
    ['Fields', 'Light', 'Water', 'Snow', 'Hours', 'Rooms', 'Lanterns', 'Shore', 'Breath', 'Glass', 'Pages', 'Horizon', 'Garden', 'Drift', 'Sky']],
};

// ---------- Composing ----------

/**
 * A song: {style, seed, title, bpm, bars, barSec, duration, events: [{t, d, k, m, v}], tone, reverb, crackle, rain}.
 * Event times and lengths are in seconds; k is the instrument, m the MIDI note, v the loudness 0–1.
 */
export function compose(style, seed, bars) {
  const r = random(seed * 7919 + style.length * 104729);
  const song = style === 'jazz' ? jazz(r, bars) : style === 'study' ? study(r, bars) : lofi(r, bars);
  const [a, b] = WORDS[style];
  song.title = `${a[seed % a.length]} ${b[Math.floor(seed / a.length) % b.length]}`;
  Object.assign(song, { style, seed, bars });
  song.barSec = (60 / song.bpm) * 4;
  song.duration = bars * song.barSec;
  song.events.sort((x, y) => x.t - y.t);
  return song;
}

/** Turns (bar, beat) into seconds, swinging off-beat eighths. */
function clock(bpm, swing) {
  const spb = 60 / bpm;
  return (bar, beat) => {
    const whole = Math.floor(beat + 1e-9), frac = beat - whole;
    const f = Math.abs(frac - 0.5) < 1e-6 ? swing : frac;
    return (bar * 4 + whole + f) * spb;
  };
}

/** A melodic line over `nBars` bars: chord tones on strong beats, scale steps between. */
function line(r, { ev, at, spb, chordAt, scale, lo, hi, startBar, nBars, density, kind, vel, last, rhythm }) {
  const slots = rhythm || [];
  if (!rhythm) {
    for (let b = 0; b < nBars; b++) {
      for (let x = 0; x < 8; x++) {
        const beat = x / 2;
        const strong = x % 4 === 0;
        if (r.chance(density * (strong ? 1.2 : 0.8))) slots.push({ bar: b, beat });
      }
    }
    if (!slots.length) slots.push({ bar: 0, beat: 0 });
  }
  let note = last ?? Math.round((lo + hi) / 2);
  slots.forEach((s, i) => {
    const bar = startBar + s.bar;
    const [root, q] = chordAt(bar);
    const strong = s.beat % 2 === 0;
    if (strong) note = nearestIn(pcsOf(root, TONES[q]), note + r.pick([-2, -1, 0, 1, 2]), lo, hi);
    else {
      const step = r.pick([-2, -1, -1, 1, 1, 2]);
      const idx = scale.indexOf(((note % 12) + 12) % 12);
      if (idx >= 0) {
        const j = idx + step;
        const pc = scale[((j % scale.length) + scale.length) % scale.length];
        note = nearestIn([pc], note + Math.sign(step) * 2, lo, hi);
      } else note = nearestIn(scale, note, lo, hi);
    }
    const next = slots[i + 1];
    const startBeats = s.bar * 4 + s.beat;
    const endBeats = next ? next.bar * 4 + next.beat : startBeats + r.range(1.5, 3);
    const d = Math.max(0.25, Math.min(endBeats - startBeats, 3)) * spb * (next ? 0.92 : 1);
    ev.push({ t: at(bar, s.beat) + r.range(-0.01, 0.015), d, k: kind, m: note, v: vel * r.range(0.8, 1.05) });
  });
  return { note, rhythm: slots };
}

function lofi(r, bars) {
  const bpm = Math.round(r.range(70, 86));
  const swing = r.range(0.57, 0.63);
  const at = clock(bpm, swing);
  const spb = 60 / bpm;
  const key = Math.floor(r() * 12);
  const prog = r.pick(LOFI);
  const chordAt = (bar) => { const [deg, q] = prog[bar % prog.length]; return [(key + deg) % 12, q]; };
  const scale = pcsOf(key, [0, 2, 4, 7, 9]);
  const ev = [];
  const intro = bars >= 48 ? 4 : 2, outro = bars >= 48 ? 4 : 2;
  const brk = bars >= 48 ? Math.round(bars * 0.58) : -99;
  const kicks = [[0, 2.5], [0, 2.5, 3.25], [0, 0.75, 2.5], [0, 2, 2.5]];
  const mainKick = r.pick(kicks), altKick = r.pick(kicks);
  const keyPats = [[[0, 3.8, 1]], [[0, 2.4, 1], [2.5, 1.4, 0.7]], [[0, 1.4, 1], [1.5, 2.3, 0.85]]];
  let keyPat = r.pick(keyPats);
  let center = 64;
  let lead = null;
  for (let bar = 0; bar < bars; bar++) {
    const phase = bar < intro ? 'intro' : bar >= bars - outro ? 'outro' : bar >= brk && bar < brk + 4 ? 'break' : 'main';
    const [root, q] = chordAt(bar);
    if (bar % 8 === 0) keyPat = r.pick(keyPats);
    // Keys: lazy, slightly strummed chords.
    const notes = voice(root, q, center, 55, 79);
    center = center * 0.6 + (notes.reduce((a, b) => a + b, 0) / notes.length) * 0.4;
    const pat = bar === bars - 1 ? [[0, 6, 1]] : keyPat;
    for (const [beat, len, vel] of pat) {
      notes.forEach((m, i) => ev.push({ t: at(bar, beat) + 0.02 + i * r.range(0.008, 0.02), d: len * spb, k: 'keys', m, v: 0.6 * vel * r.range(0.85, 1) }));
    }
    // Bass.
    if (phase === 'main' || phase === 'break') {
      const b = 33 + ((root - 9 + 12) % 12);
      const soft = phase === 'break' ? 0.6 : 1;
      ev.push({ t: at(bar, 0) + 0.01, d: 1.4 * spb, k: 'bass', m: b, v: 0.85 * soft });
      ev.push({ t: at(bar, 2.5), d: 1 * spb, k: 'bass', m: r.chance(0.6) ? b : b + 7, v: 0.7 * soft });
      if (r.chance(0.35)) {
        const [nr] = chordAt(bar + 1);
        const nb = 33 + ((nr - 9 + 12) % 12);
        ev.push({ t: at(bar, 3.5), d: 0.45 * spb, k: 'bass', m: nb - 1, v: 0.55 * soft });
      }
    }
    // Drums.
    if (phase === 'main') {
      const fill = bar % 4 === 3;
      for (const beat of fill ? altKick : mainKick) ev.push({ t: at(bar, beat), d: 0.4, k: 'kick', m: 0, v: beat === 0 ? 0.95 : 0.75 });
      for (const beat of [1, 3]) ev.push({ t: at(bar, beat) + 0.015, d: 0.3, k: 'snare', m: 0, v: r.range(0.75, 0.9) });
      if (fill && r.chance(0.5)) ev.push({ t: at(bar, 3.75), d: 0.1, k: 'rim', m: 0, v: 0.35 });
      for (let x = 0; x < 8; x++) {
        const beat = x / 2;
        if (x % 2 && r.chance(0.12)) continue;
        const open = fill && x === 7 && r.chance(0.5);
        ev.push({ t: at(bar, beat), d: open ? 0.3 : 0.05, k: open ? 'ohat' : 'hat', m: 0, v: (x % 2 ? 0.45 : 0.7) * r.range(0.8, 1.1) });
      }
    } else if (phase === 'intro' && bar === intro - 1) {
      for (let x = 0; x < 8; x++) ev.push({ t: at(bar, x / 2), d: 0.05, k: 'hat', m: 0, v: x % 2 ? 0.3 : 0.45 });
    }
    // A sparse melody in every other 8 bars, phrased in pairs of bars.
    const melodic = (phase === 'main' && Math.floor((bar - intro) / 8) % 2 === 1) || phase === 'break';
    if (melodic && bar % 2 === 0) {
      const res = line(r, { ev, at, spb, chordAt, scale, lo: 67, hi: 81, startBar: bar, nBars: 2, density: 0.28, kind: 'lead', vel: 0.55, last: lead?.note,
        rhythm: lead && r.chance(0.5) ? lead.rhythm : null });
      lead = res;
    }
  }
  return { bpm, events: ev, tone: r.range(3600, 5200), reverb: 0.22, crackle: 0.5, rain: 0 };
}

function jazz(r, bars) {
  const bpm = Math.round(r.range(96, 122));
  const swing = 0.66;
  const at = clock(bpm, swing);
  const spb = 60 / bpm;
  const key = r.pick([5, 10, 3, 0, 7, 8]);
  const prog = r.pick(JAZZ);
  const chordAt = (bar) => { const [deg, q] = prog[bar % prog.length]; return [(key + deg) % 12, q]; };
  const scale = pcsOf(key, [0, 2, 4, 5, 7, 9, 11]);
  const ev = [];
  const intro = 4, outro = 4;
  const body = bars - intro - outro;
  const headLen = Math.min(16, Math.floor(body / 3 / 8) * 8 || 8);
  const comps = [[[0, 0.9], [1.5, 0.5]], [[1.5, 0.5], [3, 0.8]], [[0, 0.5], [2.5, 0.6]], [[2.5, 1.2]], [[0.5, 0.5], [2, 0.9]]];
  let center = 62;
  // The head melody: written once, played at the start and the end.
  const headEv = [];
  let last = null;
  for (let b = 0; b < headLen; b += 2) {
    const res = line(r, { ev: headEv, at: (bar, beat) => at(bar, beat), spb, chordAt, scale, lo: 65, hi: 84, startBar: b, nBars: 2,
      density: b % 4 === 0 ? 0.45 : 0.22, kind: 'vibe', vel: 0.6, last });
    last = res.note;
  }
  let walk = 40;
  for (let bar = 0; bar < bars; bar++) {
    const phase = bar < intro ? 'intro' : bar >= bars - outro ? 'outro' : 'main';
    const [root, q] = chordAt(bar);
    const [nroot] = chordAt(bar + 1);
    // Piano comping.
    const notes = voice(root, q, center, 52, 76);
    center = center * 0.6 + (notes.reduce((a, b) => a + b, 0) / notes.length) * 0.4;
    const pat = bar === bars - 1 ? [[0, 6]] : r.pick(comps);
    for (const [beat, len] of pat) {
      notes.forEach((m, i) => ev.push({ t: at(bar, beat) + i * 0.006 + r.range(0, 0.012), d: len * spb, k: 'piano', m, v: r.range(0.45, 0.6) }));
    }
    // Bass: two-feel in the intro, walking after.
    const tones = pcsOf(root, TONES[q]);
    if (phase === 'intro' || bar === bars - 1) {
      walk = nearestIn([root], walk, 31, 50);
      ev.push({ t: at(bar, 0), d: 1.9 * spb, k: 'ubass', m: walk, v: 0.8 });
      if (bar !== bars - 1) ev.push({ t: at(bar, 2), d: 1.9 * spb, k: 'ubass', m: nearestIn([(root + 7) % 12], walk, 31, 50), v: 0.7 });
    } else {
      const target = nearestIn([nroot], walk, 31, 50);
      walk = nearestIn([root], walk + r.pick([-3, 0, 3]), 31, 50);
      const steps = [walk, nearestIn(tones, walk + r.pick([3, 4, 5, -3]), 31, 50)];
      steps.push(nearestIn(tones.concat(scale), steps[1] + r.pick([2, -2, 3]), 31, 50));
      steps.push(target + (r.chance(0.5) ? 1 : -1)); // chromatic approach to the next root
      steps.forEach((m, i) => ev.push({ t: at(bar, i) + r.range(-0.005, 0.008), d: 0.9 * spb, k: 'ubass', m, v: i === 0 ? 0.85 : 0.72 }));
      walk = target;
    }
    // Drums: ride, hi-hat on 2 and 4, brushes.
    if (phase === 'main') {
      for (const beat of [0, 1, 1.5, 2, 3, 3.5]) ev.push({ t: at(bar, beat), d: 0.6, k: 'ride', m: 0, v: (beat % 1 ? 0.5 : beat % 2 ? 0.8 : 0.65) * r.range(0.85, 1.05) });
      for (const beat of [1, 3]) {
        ev.push({ t: at(bar, beat), d: 0.1, k: 'chick', m: 0, v: 0.6 });
        ev.push({ t: at(bar, beat) - 0.03, d: 0.3, k: 'brush', m: 0, v: 0.55 });
      }
      if (r.chance(0.2)) ev.push({ t: at(bar, 2.5), d: 0.2, k: 'brush', m: 0, v: 0.3 });
      ev.push({ t: at(bar, 0), d: 0.3, k: 'kick', m: 0, v: 0.25 }); // feathered bass drum
    }
    // Melody: the head at the start and end, freer lines in the middle.
    if (phase === 'main') {
      const pos = bar - intro;
      const inHead = pos < headLen || pos >= body - headLen;
      if (inHead) {
        const hb = pos < headLen ? pos : pos - (body - headLen);
        const shift = at(bar, 0) - at(hb, 0);
        for (const e of headEv) if (e.t >= at(hb, 0) - 0.05 && e.t < at(hb + 1, 0) - 0.05) ev.push({ ...e, t: e.t + shift });
      } else if (pos % 4 === 0) {
        const res = line(r, { ev, at, spb, chordAt, scale, lo: 65, hi: 86, startBar: bar, nBars: 2, density: 0.38, kind: 'vibe', vel: 0.5, last });
        last = res.note;
      }
    }
  }
  return { bpm, events: ev, tone: 10000, reverb: 0.25, crackle: r.chance(0.3) ? 0.15 : 0, rain: 0 };
}

function study(r, bars) {
  const bpm = Math.round(r.range(60, 68));
  const at = clock(bpm, 0.5);
  const spb = 60 / bpm;
  const key = Math.floor(r() * 12);
  const prog = r.pick(STUDY);
  const chordAt = (bar) => { const [deg, q] = prog[Math.floor(bar / 2) % prog.length]; return [(key + deg) % 12, q]; };
  const scale = pcsOf(key, [0, 2, 4, 7, 9]);
  const ev = [];
  let center = 62;
  let motif = null;
  for (let bar = 0; bar < bars; bar++) {
    const [root, q] = chordAt(bar);
    if (bar % 2 === 0) {
      const notes = voice(root, q, center, 50, 74);
      center = center * 0.7 + (notes.reduce((a, b) => a + b, 0) / notes.length) * 0.3;
      const len = (bar + 2 >= bars ? 10 : 8.2) * spb;
      notes.forEach((m) => ev.push({ t: at(bar, 0), d: len, k: 'pad', m, v: 0.6 }));
      if (bar >= 4 && bar < bars - 4) ev.push({ t: at(bar, 0), d: 7.5 * spb, k: 'sub', m: 36 + ((root - 0 + 12) % 12), v: 0.7 });
    }
    // Soft piano notes, often repeating the last figure.
    if (bar >= 2 && bar < bars - 1 && bar % 2 === 0) {
      const res = line(r, { ev, at, spb, chordAt, scale, lo: 64, hi: 86, startBar: bar, nBars: 2, density: 0.2, kind: 'bell', vel: 0.5,
        last: motif?.note, rhythm: motif && r.chance(0.6) ? motif.rhythm : null });
      motif = res;
    }
  }
  return { bpm, events: ev, tone: 7000, reverb: 0.4, crackle: 0, rain: r.chance(0.5) ? 0.5 : 0 };
}

// ---------- Rendering ----------

const PAN = { keys: 0, piano: -0.1, pad: 0, bass: 0, ubass: 0.05, sub: 0, kick: 0, snare: 0.08, rim: 0.12, hat: 0.3, ohat: 0.3, ride: 0.35, chick: 0.25, brush: -0.12, lead: -0.2, vibe: 0.22, bell: 0.15 };
const SEND = { keys: 0.45, piano: 0.4, pad: 0.8, bass: 0.03, ubass: 0.08, sub: 0, kick: 0.03, snare: 0.3, rim: 0.3, hat: 0.12, ohat: 0.2, ride: 0.3, chick: 0.15, brush: 0.3, lead: 0.55, vibe: 0.5, bell: 0.75 };
const RELEASE = { pad: 3, sub: 2, bell: 2.5, keys: 1, piano: 1, vibe: 2, lead: 1, bass: 0.5, ubass: 0.5 };
// Loudness so the styles sit at about the same level (checked by measuring rendered songs).
const TRIM = { lofi: 1.0, jazz: 1.0, study: 1.6 };

function noiseData(n) {
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return d;
}

/** A soft stereo room for the reverb. */
function impulse(seconds) {
  const n = Math.round(seconds * SAMPLE_RATE);
  const chans = [0, 1].map(() => {
    const d = new Float32Array(n);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4; // darker
      d[i] = lp * Math.pow(1 - i / n, 3.2);
    }
    return d;
  });
  return chans;
}

/** Busses, reverb, tone and background layers for one section of a song. */
function mixer(ctx, song, sectionSec, ir) {
  const out = ctx.createGain();
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = song.tone;
  tone.Q.value = 0.4;
  tone.connect(out);
  const hp = ctx.createBiquadFilter(); // nothing below the bass (phone speakers can't play it anyway)
  hp.type = 'highpass';
  hp.frequency.value = 38;
  out.connect(hp);
  hp.connect(ctx.destination);
  const irBuf = ctx.createBuffer(2, ir[0].length, SAMPLE_RATE);
  irBuf.copyToChannel(ir[0], 0);
  irBuf.copyToChannel(ir[1], 1);
  const conv = ctx.createConvolver();
  conv.buffer = irBuf;
  const wet = ctx.createGain();
  wet.gain.value = song.reverb;
  conv.connect(wet);
  wet.connect(tone);
  const dry = ctx.createGain();
  dry.connect(tone);
  const noise = ctx.createBuffer(1, SAMPLE_RATE * 2, SAMPLE_RATE);
  noise.copyToChannel(noiseData(SAMPLE_RATE * 2), 0);
  // LFOs with a whole number of cycles per section, so they join up smoothly between sections.
  const lfo = (hz, depth, param) => {
    const o = ctx.createOscillator();
    o.frequency.value = Math.max(1, Math.round(hz * sectionSec)) / sectionSec;
    const g = ctx.createGain();
    g.gain.value = depth;
    o.connect(g); g.connect(param);
    o.start(0); o.stop(sectionSec + 30);
  };
  const busses = {};
  const bus = (k) => {
    if (busses[k]) return busses[k];
    const g = ctx.createGain();
    const p = ctx.createStereoPanner();
    p.pan.value = PAN[k] || 0;
    g.connect(p);
    p.connect(dry);
    if (SEND[k]) { const s = ctx.createGain(); s.gain.value = SEND[k]; p.connect(s); s.connect(conv); }
    if (k === 'keys' || k === 'piano') { g.gain.value = 0.88; lfo(k === 'keys' ? 4.2 : 0.2, 0.12, g.gain); }
    if (k === 'keys' || k === 'pad') lfo(0.12, 0.35, p.pan); // slow auto-pan
    busses[k] = g;
    return g;
  };
  // Vinyl crackle and rain.
  if (song.crackle) {
    const n = Math.round(sectionSec * SAMPLE_RATE);
    const buf = ctx.createBuffer(1, n, SAMPLE_RATE);
    const d = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      d[i] = (Math.random() * 2 - 1) * 0.006;
      if (Math.random() < 9 / SAMPLE_RATE) { const a = (Math.random() * 2 - 1) * 0.7; for (let j = 0; j < 4 && i + j < n; j++) d[i + j] += a * (1 - j / 4); }
    }
    buf.copyToChannel(d, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
    const g = ctx.createGain(); g.gain.value = song.crackle * 0.5;
    src.connect(hp); hp.connect(g); g.connect(tone);
    src.start(0);
  }
  if (song.rain) {
    const src = ctx.createBufferSource();
    src.buffer = noise; src.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 350;
    const g = ctx.createGain(); g.gain.value = song.rain * 0.06;
    src.connect(lp); lp.connect(hp); hp.connect(g); g.connect(out);
    src.start(0, Math.random() * 1.5); src.stop(sectionSec);
  }
  return { bus, noise };
}

/** Amplitude envelope: quick attack, decay towards `sustain`, release from `off`. */
function env(ctx, t, peak, attack, sustain, decayTau, off, releaseTau) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setTargetAtTime(sustain, t + attack, decayTau);
  g.gain.setTargetAtTime(0, Math.max(off, t + attack), releaseTau);
  return g;
}

function osc(ctx, type, f, t, stop, detune = 0) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = f;
  o.detune.value = detune;
  o.start(t); o.stop(stop);
  return o;
}

function noiseHit(ctx, mix, t, filter, freq, q, peak, tau, dest, attack = 0.001) {
  const src = ctx.createBufferSource();
  src.buffer = mix.noise;
  const f = ctx.createBiquadFilter();
  f.type = filter; f.frequency.value = freq; f.Q.value = q;
  const g = env(ctx, t, peak, attack, 0, tau, t + tau * 8, tau);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t, Math.random() * 1.5);
  src.stop(t + tau * 10 + 0.05);
}

/** Electric piano / piano / bell: two-operator FM with a short bright attack. */
function fmKeys(ctx, dest, t, d, f, v, p) {
  const off = t + d;
  const stop = off + p.release * 6 + 0.1;
  const det = (Math.random() - 0.5) * 8;
  const car = osc(ctx, 'sine', f, t, stop, det);
  const mod = osc(ctx, 'sine', f * p.ratio, t, stop, det);
  const mg = ctx.createGain();
  mg.gain.setValueAtTime(f * p.index * (0.6 + v * 0.6), t);
  mg.gain.setTargetAtTime(f * p.indexEnd, t, p.indexTau);
  mod.connect(mg); mg.connect(car.frequency);
  const low = f < 200 ? 0.7 : 1;
  const amp = env(ctx, t, v * p.level * low, 0.005, v * p.level * p.sustain * low, p.decay, off, p.release);
  car.connect(amp);
  if (p.tine) {
    const tine = osc(ctx, 'sine', f * 4, t, t + 0.5, det);
    const tg = env(ctx, t, v * p.tine, 0.002, 0, 0.05, t + 0.3, 0.05);
    tine.connect(tg); tg.connect(dest);
  }
  if (p.harm) {
    const h = osc(ctx, 'sine', f * 2, t, stop, det);
    const hg = env(ctx, t, v * p.level * p.harm, 0.004, 0, p.decay * 0.5, off, p.release);
    h.connect(hg); hg.connect(dest);
  }
  amp.connect(dest);
}

const KEYS = {
  keys: { ratio: 1, index: 1.8, indexEnd: 0.2, indexTau: 0.25, level: 0.16, sustain: 0.35, decay: 0.7, release: 0.15, tine: 0.035 },
  piano: { ratio: 1, index: 0.9, indexEnd: 0.08, indexTau: 0.12, level: 0.15, sustain: 0.15, decay: 0.45, release: 0.08, tine: 0.012, harm: 0.25 },
  bell: { ratio: 3.5, index: 0.7, indexEnd: 0.05, indexTau: 0.35, level: 0.1, sustain: 0.1, decay: 1.1, release: 0.6, tine: 0 },
};

const VOICES = {
  keys: (ctx, mix, t, d, m, v) => fmKeys(ctx, mix.bus('keys'), t, d, mtof(m), v, KEYS.keys),
  piano: (ctx, mix, t, d, m, v) => fmKeys(ctx, mix.bus('piano'), t, d, mtof(m), v, KEYS.piano),
  bell: (ctx, mix, t, d, m, v) => fmKeys(ctx, mix.bus('bell'), t, d, mtof(m), v, KEYS.bell),
  pad: (ctx, mix, t, d, m, v) => {
    const f = mtof(m), off = t + d, stop = off + 6;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.3;
    lp.frequency.setValueAtTime(500, t);
    lp.frequency.linearRampToValueAtTime(1100, t + d * 0.6);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(v * 0.035, t + 1.6);
    amp.gain.setTargetAtTime(0, off, 0.9);
    for (const det of [-9, 0, 8]) osc(ctx, 'sawtooth', f, t, stop, det).connect(lp);
    lp.connect(amp); amp.connect(mix.bus('pad'));
  },
  bass: (ctx, mix, t, d, m, v) => {
    const f = mtof(m), off = t + d, stop = off + 0.6;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 480;
    const amp = env(ctx, t, v * 0.24, 0.012, v * 0.17, 0.35, off, 0.06);
    osc(ctx, 'sine', f, t, stop).connect(lp);
    const tri = osc(ctx, 'triangle', f, t, stop);
    const tg = ctx.createGain(); tg.gain.value = 0.35; tri.connect(tg); tg.connect(lp);
    lp.connect(amp); amp.connect(mix.bus('bass'));
  },
  ubass: (ctx, mix, t, d, m, v) => {
    const f = mtof(m), off = t + d, stop = off + 0.6;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 850; lp.Q.value = 0.9;
    const amp = env(ctx, t, v * 0.3, 0.008, 0, 0.5, off, 0.05);
    const fund = osc(ctx, 'sine', f, t, stop);
    fund.frequency.setValueAtTime(f * 1.012, t);
    fund.frequency.exponentialRampToValueAtTime(f, t + 0.04);
    fund.connect(lp);
    const tri = osc(ctx, 'triangle', f, t, stop);
    const tg = ctx.createGain(); tg.gain.value = 0.3; tri.connect(tg); tg.connect(lp);
    lp.connect(amp); amp.connect(mix.bus('ubass'));
  },
  sub: (ctx, mix, t, d, m, v) => {
    const off = t + d;
    const amp = env(ctx, t, v * 0.2, 0.9, v * 0.2, 1, off, 0.9);
    osc(ctx, 'sine', mtof(m), t, off + 5).connect(amp);
    amp.connect(mix.bus('sub'));
  },
  lead: (ctx, mix, t, d, m, v) => {
    const f = mtof(m), off = t + d, stop = off + 1;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2000;
    const amp = env(ctx, t, v * 0.12, 0.03, v * 0.08, 0.4, off, 0.12);
    const o = osc(ctx, 'triangle', f, t, stop);
    const s = osc(ctx, 'sine', f, t, stop);
    const vib = osc(ctx, 'sine', 5, t, stop);
    const vg = ctx.createGain();
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.005, t + 0.4);
    vib.connect(vg); vg.connect(o.frequency); vg.connect(s.frequency);
    o.connect(lp); s.connect(lp);
    lp.connect(amp); amp.connect(mix.bus('lead'));
  },
  vibe: (ctx, mix, t, d, m, v) => {
    const f = mtof(m), off = t + d, stop = off + 3;
    const amp = env(ctx, t, v * 0.14, 0.003, 0, 1.0, off + 0.4, 0.4);
    osc(ctx, 'sine', f, t, stop).connect(amp);
    const hi = osc(ctx, 'sine', f * 4, t, t + 0.6);
    const hg = env(ctx, t, v * 0.04, 0.002, 0, 0.12, t + 0.4, 0.1);
    hi.connect(hg); hg.connect(mix.bus('vibe'));
    const trem = ctx.createGain(); trem.gain.value = 0.8;
    const lfo = osc(ctx, 'sine', 5.5, t, stop);
    const lg = ctx.createGain(); lg.gain.value = 0.2;
    lfo.connect(lg); lg.connect(trem.gain);
    amp.connect(trem); trem.connect(mix.bus('vibe'));
  },
  kick: (ctx, mix, t, d, m, v) => {
    const o = osc(ctx, 'sine', 140, t, t + 0.7);
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.11);
    const amp = env(ctx, t, v * 0.5, 0.002, 0, 0.13, t + 0.5, 0.05);
    o.connect(amp); amp.connect(mix.bus('kick'));
  },
  snare: (ctx, mix, t, d, m, v) => {
    noiseHit(ctx, mix, t, 'bandpass', 1900, 0.7, v * 0.32, 0.065, mix.bus('snare'));
    const body = osc(ctx, 'triangle', 185, t, t + 0.3);
    const bg = env(ctx, t, v * 0.22, 0.002, 0, 0.04, t + 0.2, 0.03);
    body.connect(bg); bg.connect(mix.bus('snare'));
  },
  rim: (ctx, mix, t, d, m, v) => {
    noiseHit(ctx, mix, t, 'bandpass', 3200, 3, v * 0.3, 0.012, mix.bus('rim'));
    const o = osc(ctx, 'triangle', 820, t, t + 0.1);
    const g = env(ctx, t, v * 0.18, 0.001, 0, 0.015, t + 0.06, 0.01);
    o.connect(g); g.connect(mix.bus('rim'));
  },
  hat: (ctx, mix, t, d, m, v) => noiseHit(ctx, mix, t, 'highpass', 7200, 0.7, v * 0.1, 0.018, mix.bus('hat')),
  ohat: (ctx, mix, t, d, m, v) => noiseHit(ctx, mix, t, 'highpass', 6800, 0.7, v * 0.08, 0.11, mix.bus('ohat')),
  ride: (ctx, mix, t, d, m, v) => {
    noiseHit(ctx, mix, t, 'bandpass', 7000, 0.6, v * 0.06, 0.3, mix.bus('ride'));
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4500;
    const g = env(ctx, t, v * 0.018, 0.001, 0, 0.35, t + 1.2, 0.2);
    for (const f of [523, 797, 1187]) osc(ctx, 'square', f, t, t + 1.8).connect(hp);
    hp.connect(g); g.connect(mix.bus('ride'));
  },
  chick: (ctx, mix, t, d, m, v) => noiseHit(ctx, mix, t, 'bandpass', 6000, 1, v * 0.05, 0.025, mix.bus('chick'), 0.004),
  brush: (ctx, mix, t, d, m, v) => noiseHit(ctx, mix, t, 'bandpass', 2600, 0.4, v * 0.07, 0.11, mix.bus('brush'), 0.05),
};

/**
 * Plays the song a few bars at a time and yields {left, right} Float32Array pieces at SAMPLE_RATE,
 * multiplied by `gain` and gently limited.
 */
export async function* render(song, gain = 1) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const sectionBars = Math.max(2, Math.round(24 / song.barSec));
  const ir = impulse(2.4);
  const g = gain * (TRIM[song.style] || 1);
  let acc = [new Float32Array(0), new Float32Array(0)];
  let accStart = 0; // sample index of acc[0]
  let i0 = 0;
  for (let bar0 = 0; bar0 < song.bars; bar0 += sectionBars) {
    const bar1 = Math.min(song.bars, bar0 + sectionBars);
    const lastSection = bar1 >= song.bars;
    const c0 = bar0 * song.barSec, c1 = bar1 * song.barSec;
    const evs = [];
    while (i0 < song.events.length && (song.events[i0].t < c1 || lastSection)) evs.push(song.events[i0++]);
    // Long notes and the reverb ring on past the end of the section; they're added into the next one.
    let end = c1;
    for (const e of evs) end = Math.max(end, e.t + e.d + (RELEASE[e.k] || 0.3));
    end += 2.6;
    const len = Math.ceil((end - c0) * SAMPLE_RATE);
    const ctx = new OAC(2, len, SAMPLE_RATE);
    const mix = mixer(ctx, song, c1 - c0, ir);
    for (const e of evs) VOICES[e.k]?.(ctx, mix, Math.max(0, e.t - c0), e.d, e.m, e.v);
    const buf = await ctx.startRendering();
    const off = Math.round(c0 * SAMPLE_RATE) - accStart;
    if (acc[0].length < off + len) {
      acc = acc.map((a) => { const b = new Float32Array(off + len); b.set(a); return b; });
    }
    for (let ch = 0; ch < 2; ch++) {
      const src = buf.getChannelData(ch), dst = acc[ch];
      for (let i = 0; i < len; i++) dst[off + i] += src[i];
    }
    // Everything before the next section's start is final.
    let fin = lastSection ? acc[0].length : Math.round(c1 * SAMPLE_RATE) - accStart;
    if (lastSection) {
      // Trim the silent end and fade the last moment.
      let k = fin;
      while (k > 0 && Math.abs(acc[0][k - 1]) < 1e-4 && Math.abs(acc[1][k - 1]) < 1e-4) k--;
      fin = k;
      const fade = Math.min(fin, SAMPLE_RATE);
      for (let ch = 0; ch < 2; ch++) for (let i = 0; i < fade; i++) acc[ch][fin - fade + i] *= 1 - i / fade;
    }
    const piece = acc.map((a) => {
      const out = new Float32Array(fin);
      for (let i = 0; i < fin; i++) out[i] = Math.tanh(a[i] * g);
      return out;
    });
    acc = acc.map((a) => a.slice(fin));
    accStart += fin;
    yield { left: piece[0], right: piece[1] };
  }
}
