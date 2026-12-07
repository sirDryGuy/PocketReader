// Speed training: reading starts at one speed and creeps up (or down) to another, over minutes of
// listening or over days. Speed changes with time spent listening, not clock time, so pauses don't
// count. Most people adapt without noticing and end up comfortable at a much faster speed.

import { settings, saveSettings } from './voice-engine.js';

export const TRAIN_DEFAULTS = {
  on: false,
  from: 1,           // starting speed
  to: 1.5,           // speed it ends up at
  amount: 20,        // how long it takes…
  unit: 'min',       // …in minutes of listening ('min') or days ('day')
  pace: 'steady',    // 'steady' | 'slow-first' | 'fast-first' | 'steps'
  step: 0.1,         // with 'steps': how big each jump is
  breakMins: 30,     // minutes mode: after a break this long, start slow again (0 = never)
};

export const MIN_SPEED = 0.5, MAX_SPEED = 3.5;

export function trainSettings() {
  return { ...TRAIN_DEFAULTS, ...(settings().train || {}) };
}
export function saveTrainSettings(patch) {
  saveSettings({ train: { ...trainSettings(), ...patch } });
}

/** Progress: seconds listened while training, when last listened, and the day it started. */
export function trainProgress() {
  return { secs: 0, lastAt: 0, startDay: 0, ...(settings().trainProgress || {}) };
}
export function saveTrainProgress(p) { saveSettings({ trainProgress: p }); }
export function resetTraining() { saveTrainProgress({ secs: 0, lastAt: 0, startDay: dayStart(Date.now()) }); }

export const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** How far through the training (0..1). */
export function trainFraction(t = trainSettings(), p = trainProgress(), now = Date.now()) {
  if (t.unit === 'day') {
    const days = Math.round((dayStart(now) - (p.startDay || dayStart(now))) / 86400000);
    return Math.max(0, Math.min(1, days / Math.max(1, t.amount)));
  }
  return Math.max(0, Math.min(1, p.secs / Math.max(60, t.amount * 60)));
}

/** The speed at fraction `f` of the way through. */
export function speedAt(t, f) {
  f = Math.max(0, Math.min(1, f));
  const shaped = t.pace === 'slow-first' ? f * f : t.pace === 'fast-first' ? 1 - (1 - f) * (1 - f) : f;
  let r = t.from + (t.to - t.from) * shaped;
  if (t.pace === 'steps') {
    const step = t.step || 0.1;
    const n = Math.floor(Math.abs(t.to - t.from) / step + 1e-9);
    const k = Math.min(n, Math.floor(f * (n + 1 - 1e-9)));
    r = f >= 1 ? t.to : t.from + Math.sign(t.to - t.from) * k * step;
  }
  return Math.round(r * 100) / 100;
}

/** The speed to play at now. */
export function trainingSpeed(t = trainSettings(), p = trainProgress(), now = Date.now()) {
  return speedAt(t, trainFraction(t, p, now));
}

/**
 * Seconds of listening for `chars` characters from now, following the training's speed-up
 * (`cps`: characters a second at 1×; `factor`: anything else slowing or speeding it, e.g. bedtime).
 */
export function trainedTimeFor(chars, cps, factor = 1, t = trainSettings(), p = trainProgress(), now = Date.now()) {
  if (t.unit === 'day') return chars / (cps * trainingSpeed(t, p, now) * factor);
  const end = Math.max(60, t.amount * 60);
  let secs = p.secs, time = 0;
  const STEP = 5;
  while (chars > 0 && secs < end) {
    const r = speedAt(t, secs / end) * factor;
    const c = cps * r * STEP;
    if (c >= chars) return time + chars / (cps * r);
    chars -= c; time += STEP; secs += STEP;
  }
  return time + chars / (cps * t.to * factor);
}

/** "Now 1.2×, reaching 1.5× after 12 more minutes of listening." */
export function trainSummary(t = trainSettings(), p = trainProgress(), now = Date.now()) {
  const cur = trainingSpeed(t, p, now);
  const f = trainFraction(t, p, now);
  const x = (s) => `${Math.round(s * 100) / 100}×`;
  if (f >= 1) return `At ${x(t.to)}, the speed you were working up to.`;
  if (t.unit === 'day') {
    const daysLeft = Math.ceil((1 - f) * t.amount);
    return `${x(cur)} today, reaching ${x(t.to)} in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}.`;
  }
  const minsLeft = Math.ceil(((1 - f) * t.amount * 60) / 60);
  return `Now ${x(cur)}, reaching ${x(t.to)} after ${minsLeft} more ${minsLeft === 1 ? 'minute' : 'minutes'} of listening.`;
}
