// Background music while a book is read: songs made on the phone (music-gen.js), turned into MP3 and
// played by their own <audio> element, so they keep going with the screen locked.
//
// iPhones don't let a web page change an audio element's volume, so the volume is part of each song
// when it's made. Changing the level makes the current song again at the new level and swaps it in.

import { compose, render, SAMPLE_RATE, STYLES } from './music-gen.js';
import { Mp3Stream, silentWavURL, settings, saveSettings } from './voice-engine.js';
import * as db from './db.js';

export { STYLES };

/** How far under the reading voice the music sits (dB). */
export const LEVELS = {
  quiet: { label: 'Quiet', db: -20 },
  medium: { label: 'Medium', db: -14 },
  louder: { label: 'Louder', db: -9 },
};
// Songs come out at about −19 LUFS, the voices at about −27 LUFS.
const gainFor = (level) => Math.pow(10, ((LEVELS[level] || LEVELS.medium).db - 27 + 19) / 20);

const BARS = { lofi: 64, jazz: 72, study: 48 };   // about 3 minutes each
const FIRST = { lofi: 24, jazz: 24, study: 20 };  // the very first song is shorter, so it starts sooner
const KEEP = 8;                                   // songs kept per style (about 2 MB each), for when new ones can't be made in time
const AHEAD = 1;                                  // songs made ahead

export class Music extends EventTarget {
  constructor() {
    super();
    const s = settings();
    this.style = STYLES[s.musicStyle] ? s.musicStyle : 'off';
    this.level = LEVELS[s.musicLevel] ? s.musicLevel : 'medium';
    this.audio = document.createElement('audio');
    this.audio.setAttribute('playsinline', '');
    this.audio.preload = 'auto';
    document.body.appendChild(this.audio);
    this.queue = [];       // songs made and waiting
    this.current = null;   // {title, style, level, seed, bars, duration, url}
    this.wanted = false;   // should be playing (the book is being read)
    this.unlocked = false;
    this.epoch = 0;        // bumps when the style or level changes, so songs being made for the old one are dropped
    this.filling = false;
    this.startedAt = 0;    // when music last started playing
    this.recent = loadRecent(); // songs played lately ("style:seed"), so saved songs aren't repeated soon
    this.skipPending = false; // "Skip" was tapped before the next song was ready
    this.releveling = false;  // the playing song is being made again at a new volume
    this.failures = 0;        // songs in a row that wouldn't play
    this.shouldWait = null; // (urgent) => true while making music would slow down something more important
    const isCurrent = () => this.current && this.audio.getAttribute('src') === this.current.url;
    this.audio.addEventListener('ended', () => { if (isCurrent()) this.advance(); });
    this.audio.addEventListener('playing', () => {
      if (isCurrent()) { this.startedAt = Date.now(); this.failures = 0; }
    });
    // A song that won't play (e.g. its saved copy was deleted): forget it and move on, rather than
    // going quiet. A few failures in a row means something is wrong, so it stops trying.
    this.audio.addEventListener('error', () => {
      if (!isCurrent()) return;
      const bad = this.current;
      this.current = null;
      URL.revokeObjectURL(bad.url);
      db.del('music', `${bad.style}:${bad.level}:${bad.seed}`).catch(() => {});
      if (++this.failures > 3) { console.warn('Music: songs won’t play'); this.emit(); return; }
      this.advance();
    });
  }

  get on() { return this.style !== 'off'; }
  get title() { return this.current?.title || ''; }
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

  setStyle(style) {
    if (!STYLES[style]) style = 'off';
    if (style === this.style) return;
    this.style = style;
    saveSettings({ musicStyle: style });
    this.reset();
    if (this.on) { if (this.wanted) this.advance(); else this.fill(); }
    this.emit();
  }

  setLevel(level) {
    if (!LEVELS[level] || level === this.level) return;
    this.level = level;
    saveSettings({ musicLevel: level });
    const cur = this.current;
    this.dropQueue();
    this.epoch++;
    if (cur) this.relevel(cur);
    this.fill();
    this.emit();
  }

  play() {
    const was = this.wanted;
    this.wanted = true;
    if (!this.on) return;
    if (this.current) { if (this.audio.paused) this.audio.play().catch(() => {}); }
    else if (!was) this.advance(); // otherwise the first song starts as soon as it's made
  }

  pause() {
    this.wanted = false;
    this.audio.pause();
  }

  /** Skips to the next song (as soon as one is ready). */
  next() { if (this.on) this.advance(true); }

  /** Something the listener asked for is waiting on a new song. */
  get urgent() { return !this.current || this.skipPending || this.releveling; }

  // ---------- Inside ----------

  dropQueue() {
    for (const t of this.queue) URL.revokeObjectURL(t.url);
    this.queue = [];
  }

  reset() {
    this.epoch++;
    this.skipPending = false;
    this.releveling = false;
    this.dropQueue();
    this.audio.pause();
    if (this.current) {
      const url = this.current.url;
      this.current = null;
      this.audio.removeAttribute('src');
      this.audio.load();
      URL.revokeObjectURL(url);
    }
  }

  load(t, at = 0) {
    const old = this.current;
    this.current = t;
    const id = `${t.style}:${t.seed}`;
    this.recent = [id, ...this.recent.filter((s) => s !== id)].slice(0, 30);
    saveRecent(this.recent);
    this.audio.src = t.url;
    if (at > 0) {
      this.audio.addEventListener('loadedmetadata', () => {
        if (this.audio.getAttribute('src') === t.url) this.audio.currentTime = Math.min(at, Math.max(0, this.audio.duration - 0.5));
      }, { once: true });
    }
    if (this.wanted) this.audio.play().catch(() => {});
    if (old && old.url !== t.url) setTimeout(() => URL.revokeObjectURL(old.url), 1000);
    this.emit();
  }

  /** Moves on to the next song: a new one if it's ready, otherwise one made earlier. */
  async advance(skip = false) {
    const epoch = this.epoch;
    const before = this.current;
    this.skipPending = false;
    let t = this.queue.shift();
    if (!t) t = await this.stored().catch(() => null);
    // Stop if the style or level changed meanwhile, or another song was started meanwhile.
    if (epoch !== this.epoch || !this.on || this.current !== before) {
      if (t) { if (this.on && epoch === this.epoch && this.queue.length < AHEAD) this.queue.unshift(t); else URL.revokeObjectURL(t.url); }
      return;
    }
    if (t) this.load(t);
    else if (skip) this.skipPending = true; // fill() moves on when the next song is made
    else if (this.current) { this.audio.currentTime = 0; if (this.wanted) this.audio.play().catch(() => {}); }
    // Otherwise nothing has been made yet: fill() starts the first song when it's ready.
    this.fill();
  }

  /** Makes songs in the background until a few are waiting. */
  fill() {
    if (this.filling || !this.on) return;
    this.filling = true;
    (async () => {
      try {
        while (this.on && this.queue.length < AHEAD) {
          const epoch = this.epoch;
          let t;
          try {
            t = await this.make(this.style, this.level);
          } catch (e) {
            if (e?.name === 'AbortError') continue; // the style or level changed: make one for the new one
            throw e;
          }
          if (epoch !== this.epoch) { URL.revokeObjectURL(t.url); continue; }
          this.queue.push(t);
          if (this.skipPending || (!this.current && this.wanted)) this.advance();
        }
      } catch (e) {
        console.warn('Music', e);
      } finally {
        this.filling = false;
      }
    })();
  }

  /** The playing song again at the new level, picked up at the same moment. */
  async relevel(cur) {
    const epoch = this.epoch;
    this.releveling = true;
    try {
      const t = await this.make(cur.style, this.level, cur.seed, cur.bars);
      if (epoch !== this.epoch || this.current !== cur) { URL.revokeObjectURL(t.url); return; }
      this.load(t, this.audio.currentTime);
    } catch (e) {
      if (e?.name !== 'AbortError') console.warn('Music', e);
    } finally {
      if (epoch === this.epoch) this.releveling = false;
    }
  }

  nextSeed(style) {
    let seeds = {};
    try { seeds = JSON.parse(localStorage.getItem('pr-music-seeds') || '{}'); } catch {}
    const n = (seeds[style] || 0) + 1;
    seeds[style] = n;
    try { localStorage.setItem('pr-music-seeds', JSON.stringify(seeds)); } catch {}
    return n;
  }

  /** A song as a playable track. Stops with an AbortError if the style or level changes meanwhile. */
  async make(style, level, seed, bars) {
    const epoch = this.epoch;
    const stale = () => { if (epoch !== this.epoch) throw new DOMException('Music changed', 'AbortError'); };
    const isNew = seed == null;
    if (isNew) seed = this.nextSeed(style);
    const key = `${style}:${level}:${seed}`;
    const hit = await db.get('music', key).catch(() => null);
    if (hit) return track(hit);
    bars ??= isNew && seed === 1 ? FIRST[style] : BARS[style];
    const song = compose(style, seed, bars);
    // 80 kbps: lamejs makes near-silent stereo at 64 kbps and below.
    const mp3 = new Mp3Stream(SAMPLE_RATE, 80, 2);
    try {
      // A few bars at a time, pausing whenever the reading voice needs the phone more.
      await this.idle(epoch);
      stale();
      for await (const { left, right } of render(song, gainFor(level))) {
        mp3.push(left, right);
        await this.idle(epoch);
        stale();
      }
    } catch (e) {
      mp3.cancel();
      throw e;
    }
    const blob = await mp3.finish();
    const rec = { blob, title: song.title, style, level, seed, bars, duration: mp3.seconds, created: Date.now() };
    await db.put('music', rec, key).catch(() => {});
    this.prune(style).catch(() => {});
    return track(rec);
  }

  async idle(epoch) {
    while (epoch === this.epoch && this.shouldWait?.(this.urgent)) await new Promise((r) => setTimeout(r, 1500));
  }

  /** A song made earlier at this style and level (not one played lately), or null. */
  async stored() {
    const rows = await db.range('music', `${this.style}:${this.level}:`, `${this.style}:${this.level}:￿`);
    if (!rows.length) return null;
    // The one heard longest ago (or never), and never the song that just played.
    const age = (r) => { const i = this.recent.indexOf(`${r.style}:${r.seed}`); return i < 0 ? Infinity : i; };
    const pool = rows.filter(([, r]) => !(this.current && r.seed === this.current.seed && r.style === this.current.style));
    if (!pool.length) return null;
    const best = Math.max(...pool.map(([, r]) => age(r)));
    const picks = pool.filter(([, r]) => age(r) === best);
    return track(picks[Math.floor(Math.random() * picks.length)][1]);
  }

  /** Keeps only the newest songs of a style. */
  async prune(style) {
    const rows = await db.range('music', `${style}:`, `${style}:￿`);
    if (rows.length <= KEEP) return;
    rows.sort((a, b) => b[1].created - a[1].created);
    for (const [k, r] of rows.slice(KEEP)) {
      if (this.current && r.seed === this.current.seed && r.style === this.current.style) continue;
      await db.del('music', k);
    }
  }
}

const RECENT = 'pr-music-recent';
function loadRecent() {
  try { const r = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(r) ? r : []; } catch { return []; }
}
function saveRecent(list) {
  try { localStorage.setItem(RECENT, JSON.stringify(list)); } catch {}
}

function track(rec) {
  return { title: rec.title, style: rec.style, level: rec.level, seed: rec.seed, bars: rec.bars, duration: rec.duration, url: URL.createObjectURL(rec.blob) };
}

/** Deletes every saved song. */
export async function clearMusic() {
  const ks = await db.keys('music');
  for (const k of ks) await db.del('music', k);
}
