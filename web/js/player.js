// The reading engine.
//
// Natural voices are turned into real audio files (MP3) on the phone, a few pages ahead of the
// listener, and played through one <audio> element. Because it's ordinary media playback, iOS keeps
// it going with the screen locked and shows lock-screen / headphone controls, like music.
//
// The "iPhone voice" option uses the browser's built-in speech instead: no download, but iOS stops it
// when the screen locks.

import * as db from './db.js';
import { pageText } from './books.js';
import { pageContent, sentenceText, speakable, dialogueParts, withoutClutter } from './text.js';
import { trimSilence, boostVoice, chime } from './audio-tweaks.js';
import { trainSettings, trainProgress, saveTrainProgress, trainingSpeed, trainedTimeFor, dayStart } from './training.js';
import { voiceById, voicesIn, SYSTEM_VOICE, DEFAULT_VOICE, CAST_VOICE } from './voices.js';
import { attributeSpeakers } from './characters.js';
import { translatePage } from './translate.js';
import { chapterAt, pageAllowed } from './chapters.js';
import { findMatter } from './matter.js';
import { TTSWorker, Mp3Stream, MP3_DELAY, silentWavURL, wavURL, settings, saveSettings } from './voice-engine.js';

const SENTENCE_GAP = 0.12;   // seconds of silence after a sentence
const PARAGRAPH_GAP = 0.45;  // …after a paragraph
const PAGE_GAP = 0.6;        // …after a page
const AHEAD_PLAYING = 20 * 60; // keep this many seconds of listening ready while playing
const URGENT = 12;           // below this many seconds ready, render small pieces to start sooner
const ICON = new URL('../icons/icon-512.png', import.meta.url).href;

export class Reader extends EventTarget {
  constructor() {
    super();
    const s = settings();
    this.rate = s.rate || 1;
    this.voiceId = s.voice || DEFAULT_VOICE;
    this.book = null;
    this.page = 0;
    this.sentence = 0;
    this.playing = false;
    this.waiting = false;
    this.bridging = false;     // reading with the iPhone voice while the natural voice's audio is made
    this.keepingAlive = false; // a near-silent sound keeps the app running while it gets ready
    document.addEventListener('visibilitychange', () => {
      // iPhones stop their own voice when the screen locks: wait for the natural voice's audio instead.
      if (document.hidden && this.bridging) { this.stopBridge(); this.emit(); }
      else if (!document.hidden && this.playing && this.waiting && !this.bridging) this.startBridge(this.gen);
    });
    this.status = '';
    this.sleepEnd = null;
    this.sleepAtPageEnd = false;
    this.contents = new Map();
    this.segments = new Map(); // `${page}:${from}` → segment
    this.meta = new Map();     // page → stored segment info (no audio loaded)
    this.current = null;       // segment being played
    this.gen = 0;              // bumps when the position jumps, cancelling stale render work
    this.prepareTarget = 0;    // seconds, when "Get ready to listen" is running
    this.pumping = false;
    this.voiceReady = null;
    this.charsPerSecond = s.cps || 14;
    this.renderSpeed = s.renderSpeed || 0; // seconds of audio this phone makes per second (0 = not measured yet)
    this.buildTarget = 0;      // audio seconds to build up before playing starts by itself
    this.restarts = 0;         // voice engine restarts in a row after errors
    this.dialogueVoiceId = null; // a second voice for what's in quotation marks (per book), or null
    this.tts2 = null;
    this.voice2Ready = null;

    this.audio = document.createElement('audio');
    this.audio.setAttribute('playsinline', '');
    this.audio.preload = 'auto';
    document.body.appendChild(this.audio);
    this.unlocked = false;
    this.audio.addEventListener('timeupdate', () => this.onTime());
    this.playingSince = 0; // when the voice last started (or carried on) playing
    // Moving on to the next piece of audio isn't a start; starting after a pause or a wait is.
    this.freshStart = false;
    this.audio.addEventListener('playing', () => {
      if (this.freshStart || !this.playingSince) this.playingSince = Date.now();
      this.freshStart = false;
    });
    this.audio.addEventListener('ended', () => this.onEnded());
    this.audio.addEventListener('pause', () => {
      // Paused by the phone itself: headphones or AirPods disconnected, a phone call, another app's audio.
      if (this.playing && !this.switching && !this.waiting && !this.audio.ended && this.mode() === 'neural' &&
          this.current && this.audio.getAttribute('src') === this.current.url) {
        this.notePause();
        this.playing = false;
        this.pausedBy = 'phone';
        this.status = 'Paused: headphones disconnected, a call, or another app’s sound. Tap play to carry on.';
        this.savePosition();
        this.updatePositionState();
        this.emit();
        this.emit('interrupted');
      }
    });
    this.audio.addEventListener('play', () => {
      // Started again by the phone (not through play()): carry on as if play was tapped.
      if (!this.playing && this.current && this.mode() === 'neural' && this.audio.getAttribute('src') === this.current.url) {
        this.playing = true;
        this.pausedBy = null;
        this.freshStart = true;
        this.endKeepAlive();
        this.trainResume();
        if (this.book) this.book.pausedAt = null;
        this.updatePositionState();
        this.emit();
        this.pump();
      }
    });
    this.setupMediaSession();
    this.trainRate = null;     // the speed training's speed now (null when it's off)
    this.lastTrainTick = Date.now();
    this.trainStep();
    setInterval(() => { this.checkSleep(); this.trainStep(); }, 1000);
  }

  mode() { return this.voiceId === SYSTEM_VOICE ? 'system' : 'neural'; }

  setPos(page, sentence) {
    const pageChanged = page !== this.page;
    this.page = page;
    this.sentence = sentence;
    if (pageChanged) { this.emit('page'); this.updateMetadata(); }
    this.emit();
  }

  emit(type = 'change') { this.dispatchEvent(new Event(type)); }

  setStatus(s) { if (s !== this.status) { this.status = s; this.emit(); } }

  // ---------- Book & position ----------

  async open(book) {
    this.stop();
    this.endBackgroundWork();
    this.book = book;
    this.readySecs = null;
    this.readyAudio = 0;
    this.status = '';
    this.page = Math.min(book.page || 0, Math.max(0, book.pageCount - 1));
    this.sentence = book.sentence || 0;
    this.contents.clear();
    this.dropSegments();
    this.sleepAtPageEnd = false;
    this.sleepAtChapterEnd = false;
    this.cancelSleep();
    this.loop = null;
    // Front and back matter, looked for once. A new book starts at its real beginning.
    if (!book.matterChecked) {
      book.matterChecked = true;
      const firstTime = !book.opened && !book.page && !book.sentence;
      try {
        const m = await findMatter(book, (p) => pageText(book, p, false));
        if (m) book.matter = { ...m, on: true };
      } catch {}
      if (this.book !== book) return;
      if (firstTime && book.matter?.on) this.page = book.matter.start;
    }
    // Each book keeps the voice and speed it was last listened to with (others use the last ones chosen).
    const s = settings();
    let voice = book.voiceId || s.voice || DEFAULT_VOICE;
    if (voice !== SYSTEM_VOICE && !voiceById(voice)) voice = DEFAULT_VOICE;
    // A book in another language starts with the last voice used in that language.
    if (!book.voiceId && book.lang && voice !== SYSTEM_VOICE && voiceById(voice).lang !== book.lang) {
      voice = s.voices?.[book.lang] || voicesIn(book.lang)[0]?.id || voice;
    }
    if (voice !== this.voiceId) this.useVoice(voice);
    const rate = book.rate || s.rate || 1;
    if (rate !== this.rate) this.useRate(rate);
    this.castMaps = new Map();
    this.trPages = new Map();
    const d = this.bilingualVoice(book) || (this.castOn(book) ? CAST_VOICE.id : book.dialogueVoice && voiceById(book.dialogueVoice) ? book.dialogueVoice : null);
    if (d !== this.dialogueVoiceId) this.useDialogueVoice(d);
    book.opened = Date.now();
    db.put('books', book);
    this.pruneAudio();
    this.emit();
    await this.content(this.page);
    if (this.sentence >= (this.contents.get(this.page)?.sentences.length || 0)) this.sentence = 0;
    this.emit();
    this.updateMetadata();
    // "Get ready to listen" was cut short (the app was closed): carry on.
    const prep = book.preparing;
    if (prep && this.book === book && this.mode() === 'neural' && Date.now() - prep.at < 2 * 86400000) {
      this.prepareTarget = prep.audio;
      this.setStatus('Carrying on getting ready…');
      this.requestWakeLock();
      this.pump();
      this.emit('prepare-resumed');
    } else if (prep) { book.preparing = null; }
  }

  close() {
    this.stop();
    this.endBackgroundWork();
    this.savePosition();
    this.book = null;
    this.dropSegments();
    this.contents.clear();
    this.status = '';
    this.readySecs = null;
    this.metaLabel = null;
    const ms = navigator.mediaSession;
    if (ms) { try { ms.metadata = null; ms.playbackState = 'none'; } catch {} }
  }

  /** Stops "Get ready" and "Build up" so nothing keeps working (or starts playing) after leaving the book. */
  endBackgroundWork() {
    this.prepareTarget = 0;
    this.buildTarget = 0;
    if (this.book?.preparing) { this.book.preparing = null; this.savePosition(); }
    this.stopKeepAlive();
    this.releaseWakeLock();
  }

  async content(page) {
    if (this.contents.has(page)) return this.contents.get(page);
    const book = this.book;
    const t0 = performance.now();
    const text = await pageText(book, page, (f = 0) => {
      if (page !== this.page) return;
      this.ocrProgress = this.loadProgress(f, t0);
      this.setStatus('Reading the page image…');
      this.emit('progress');
    });
    if (page === this.page) this.ocrProgress = null;
    if (book !== this.book) return pageContent('');
    const c = pageContent(text);
    this.contents.set(page, c);
    if (this.contents.size > 40) {
      for (const k of this.contents.keys()) if (Math.abs(k - this.page) > 10) this.contents.delete(k);
    }
    if (page === this.page && this.status === 'Reading the page image…') this.setStatus('');
    return c;
  }

  savePosition() {
    if (!this.book) return;
    this.book.page = this.page;
    this.book.sentence = this.sentence;
    db.put('books', this.book).catch(() => {});
  }

  // ---------- Undo a jump ----------
  // Each book keeps the last places jumped away from (search, chapters, the timeline, marks), so a
  // slip of the slider never loses the place.

  /** Notes the place being left, if the jump is a real one (another page, or a few sentences away). */
  recordJump(toPage, toSentence) {
    const b = this.book;
    if (!b || (toPage === this.page && Math.abs(toSentence - this.sentence) <= 3)) return;
    const from = { page: this.page, sentence: this.sentence, at: Date.now() };
    const list = (b.jumps ||= []);
    const last = list[list.length - 1];
    if (last && last.page === from.page && Math.abs(last.sentence - from.sentence) <= 3) list.pop();
    list.push(from);
    if (list.length > 12) list.splice(0, list.length - 12);
    this.lastJump = from;
    this.lastJumpTo = { page: toPage, sentence: toSentence };
    this.emit('jumped');
  }

  /** Back to the place before the last jump (or a given earlier one). Undoing again comes back here. */
  async undoJump(to = null) {
    const list = this.book?.jumps;
    if (!list?.length) return;
    const i = to ? list.indexOf(to) : list.length - 1;
    if (i < 0) return;
    const [target] = list.splice(i, 1);
    this.recordJump(target.page, target.sentence);
    await this.goTo(target.page, target.sentence, false);
  }

  async goTo(page, sentence = 0, record = true) {
    if (!this.book) return;
    page = Math.max(0, Math.min(this.book.pageCount - 1, page));
    const L = this.loop;
    if (L && (page !== L.page || sentence < L.from || sentence > L.to)) this.stopRepeat(); // moved away from the passage
    if (record) this.recordJump(page, sentence);
    const wasPlaying = this.playing;
    this.gen++;
    if (wasPlaying && this.mode() === 'neural') {
      // Silence the old spot right away; loading the new page can take a while (e.g. reading a page image).
      this.waiting = true;
      this.current = null;
      this.audio.pause();
    }
    this.page = page;
    this.sentence = sentence;
    this.emit('page');
    this.emit();
    this.savePosition();
    this.updateMetadata();
    const c = await this.content(page);
    if (this.page !== page) return;
    if (this.sentence >= c.sentences.length) this.sentence = Math.max(0, c.sentences.length - 1);
    this.emit();
    if (wasPlaying) this.startAt(this.page, this.sentence);
  }

  async jumpSentence(delta) {
    if (!this.book) return;
    let page = this.page, s = this.sentence + delta;
    let c = await this.content(page);
    while (s < 0 && page > 0) { page--; c = await this.content(page); s = c.sentences.length + s; }
    while (s >= c.sentences.length && page < this.book.pageCount - 1) { s -= c.sentences.length; page++; c = await this.content(page); }
    s = Math.max(0, Math.min(s, c.sentences.length - 1));
    if (page !== this.page) return this.goTo(page, s, false);
    this.gen++;
    this.sentence = s;
    this.emit();
    this.savePosition();
    if (this.playing) this.startAt(page, s);
  }

  tapSentence(i) {
    const L = this.loop;
    if (L && (this.page !== L.page || i < L.from || i > L.to)) this.stopRepeat();
    this.recordJump(this.page, i);
    if (this.playing) { this.gen++; this.sentence = i; this.emit(); this.startAt(this.page, i); }
    else { this.sentence = i; this.emit(); this.savePosition(); }
  }

  // ---------- Controls ----------

  /** Changes the speed (for this book, and for books opened for the first time). */
  setRate(r) {
    this.useRate(r);
    saveSettings({ rate: r });
    if (this.book) { this.book.rate = r; this.savePosition(); }
    if (!this.pumping) this.refreshReady().catch(() => {});
  }

  // ---------- Bedtime ----------

  /** Bedtime mode is on now: always, or in the evening (9 pm to 6 am). */
  bedtimeNow() {
    const b = settings().bedtime;
    if (b === 'on') return true;
    if (b !== 'evening') return false;
    const h = new Date().getHours();
    return h >= 21 || h < 6;
  }

  /** The speed audio actually plays at: the chosen speed (or speed training's), a little slower at bedtime. */
  playRate() { return (this.trainRate ?? this.rate) * this.rateFactor(); }

  /** What changes the speed besides the chosen one: bedtime, and repeating a passage slower each time. */
  rateFactor() { return (this.bedtimeNow() ? 0.9 : 1) * (this.loop?.factor || 1); }

  /** Puts the current speed into the audio (and the lock screen). */
  applyRate() {
    const r = this.playRate();
    this.audio.defaultPlaybackRate = r;
    if (Math.abs(this.audio.playbackRate - r) > 0.001) this.audio.playbackRate = r;
    this.updatePositionState();
  }

  // ---------- Repeating a passage ----------

  /**
   * Repeats sentences `from`..`to` of `page`: `times` in all (Infinity = until stopped), each time a
   * little slower if `slower`. Starts at the beginning of the passage.
   */
  repeat(page, from, to, times, slower = false) {
    this.loop = { page, from, to, times, round: 1, slower, factor: 1 };
    this.applyRate();
    this.emit('loop');
    this.goTo(page, from, false);
    if (!this.playing) this.play();
  }

  /** Called at the end of the passage: again, or carry on. */
  loopAgain() {
    const L = this.loop;
    if (!L) return;
    if (L.round >= L.times) {
      // Done: carry on after the passage.
      this.stopRepeat();
      return this.nextPos(L.page, L.to).then((next) => {
        if (next) this.goTo(next.page, next.sentence, false);
        else this.finishedOrStopped(L.page, null);
      });
    }
    L.round++;
    if (L.slower) L.factor = Math.max(0.6, Math.round((L.factor - 0.1) * 100) / 100);
    this.applyRate();
    this.emit('loop');
    this.goTo(L.page, L.from, false);
  }

  stopRepeat() {
    if (!this.loop) return;
    this.loop = null;
    this.applyRate();
    this.emit('loop');
    this.emit();
  }

  // ---------- Fixing a page's text ----------

  /** Replaces a page's text (keeping the original once, to undo), and remakes only that page's audio. */
  async replacePageText(page, text) {
    const book = this.book;
    const key = `${book.id}:${page}`;
    const old = await pageText(book, page);
    if (old === text) return false;
    if (typeof (await db.get('texts', key + ':orig')) !== 'string') await db.put('texts', old, key + ':orig');
    await db.put('texts', text, key);
    book.fixed = [...new Set([...(book.fixed || []), page])].sort((a, b) => a - b);
    this.savePosition();
    await this.pageChanged(page);
    return true;
  }

  /** Puts a page's original text back. */
  async restorePageText(page) {
    const book = this.book;
    const key = `${book.id}:${page}`;
    const orig = await db.get('texts', key + ':orig');
    if (typeof orig !== 'string') return false;
    await db.put('texts', orig, key);
    await db.del('texts', key + ':orig');
    book.fixed = (book.fixed || []).filter((p) => p !== page);
    this.savePosition();
    await this.pageChanged(page);
    return true;
  }

  async hasOriginalText(page) {
    return typeof (await db.get('texts', `${this.book.id}:${page}:orig`)) === 'string';
  }

  /** Forgets a page's text and audio (in every voice) after its text changed. */
  async pageChanged(page) {
    const book = this.book;
    const wasPlaying = this.playing && this.page === page;
    if (wasPlaying) this.pause('you');
    this.contents.delete(page);
    this.meta.delete(page);
    for (const [k, seg] of this.segments) if (seg.page === page) { if (seg.url) URL.revokeObjectURL(seg.url); this.segments.delete(k); }
    if (this.current?.page === page) this.current = null;
    try {
      for (const k of await db.keys('audio')) {
        const [, id, p] = String(k).split(':');
        if (id === book.id && Number(p) === page) await db.del('audio', k);
      }
    } catch {}
    const c = await this.content(page);
    if (this.page === page && this.sentence >= c.sentences.length) this.sentence = Math.max(0, c.sentences.length - 1);
    this.emit('page');
    this.emit();
    this.emit('ready');
    if (wasPlaying) this.play();
  }

  // ---------- Speed training ----------

  /** Every second: counts listening time and moves the speed along. */
  trainStep() {
    const t = trainSettings();
    const now = Date.now();
    const dt = Math.min(5, (now - this.lastTrainTick) / 1000);
    this.lastTrainTick = now;
    if (!t.on) {
      if (this.trainRate != null) { this.trainRate = null; this.applyRate(); this.emit(); }
      return;
    }
    const p = trainProgress();
    const listening = this.playing && (this.bridging || (!this.waiting && (this.mode() === 'system' || !this.audio.paused)));
    if (listening) {
      p.secs += dt;
      p.lastAt = now;
      if (!p.startDay) p.startDay = dayStart(now);
      saveTrainProgress(p);
    }
    const r = trainingSpeed(t, p, now);
    if (this.trainRate == null || Math.abs(r - this.trainRate) >= 0.005) {
      const before = this.trainRate;
      this.trainRate = r;
      this.applyRate();
      this.emit();
      if (before != null && r === t.to && before !== t.to) this.emit('trained');
    }
  }

  /** Called on play: a long enough break starts the training slow again. */
  trainResume() {
    const t = trainSettings();
    if (!t.on) return;
    const p = trainProgress();
    const now = Date.now();
    if (t.unit === 'min' && t.breakMins > 0 && p.lastAt && now - p.lastAt > t.breakMins * 60000 && p.secs > 0) {
      p.secs = 0;
      saveTrainProgress(p);
      this.emit('train-restart');
    }
    if (!p.startDay) saveTrainProgress({ ...p, startDay: dayStart(now) });
    this.lastTrainTick = now;
    this.trainRate = null;
    this.trainStep();
  }

  useRate(r) {
    this.rate = r;
    this.applyRate();
    if (this.mode() === 'system' && this.playing) this.startAt(this.page, this.sentence);
    this.updatePositionState();
    this.emit();
  }

  /** Changes the voice (for this book, and for books opened for the first time). */
  async setVoice(id) {
    const wasPlaying = this.playing;
    this.stop();
    this.useVoice(id);
    const lang = voiceById(id)?.lang;
    saveSettings({ voice: id, ...(lang ? { voices: { ...settings().voices, [lang]: id } } : {}) });
    if (this.book) { this.book.voiceId = id; this.savePosition(); }
    this.emit();
    if (wasPlaying) this.play();
    else this.refreshReady().catch(() => {});
  }

  useVoice(id) {
    this.voiceId = id;
    this.voiceReady = null;
    this.tts?.terminate();
    this.tts = null;
    this.dropSegments();
  }

  /** A second voice for dialogue (what's in quotation marks) in this book, or null for one voice. */
  setDialogueVoice(id) {
    const wasPlaying = this.playing;
    this.stop();
    this.useDialogueVoice(id);
    if (this.book) { this.book.dialogueVoice = id; this.savePosition(); }
    this.emit();
    if (wasPlaying) this.play();
    else this.refreshReady().catch(() => {});
  }

  useDialogueVoice(id) {
    this.dialogueVoiceId = id || null;
    this.voice2Ready = null;
    this.tts2?.terminate();
    this.tts2 = null;
    this.dropSegments();
  }

  // ---------- Learning a language: each sentence, then its translation ----------

  /** The translation is spoken (not only shown under each sentence). */
  bilingualSpeaks(book = this.book) {
    return !!book?.bilingual?.on && book.bilingual.speak !== false;
  }

  /** After character voices or the language-learning settings change: the second voice to use, made again from here. */
  async refreshExtraVoice() {
    const b = this.book;
    if (!b) return;
    this.castMaps = new Map();
    this.trPages = new Map();
    this.trWarned = false;
    const d = this.bilingualVoice(b) || (this.castOn(b) ? CAST_VOICE.id : b.dialogueVoice && voiceById(b.dialogueVoice) ? b.dialogueVoice : null);
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    if (d !== this.dialogueVoiceId) this.useDialogueVoice(d);
    // The audio is kept under keys that include these settings, so other audio isn't lost; the
    // pieces in memory are made again with the new settings.
    this.stop();
    this.dropSegments();
    this.refreshReady().catch(() => {});
    this.emit();
    if (wasPlaying) this.play();
  }

  /** The natural voice for the translation's language, when the book's natural voice is used. */
  bilingualVoice(book = this.book) {
    if (!this.bilingualSpeaks(book)) return null;
    const to = book.bilingual.to;
    const v = settings().voices?.[to];
    return (v && voiceById(v) ? v : voicesIn(to)[0]?.id) || null;
  }

  /** The translations of a page's sentences ([string|null]), made once and kept. */
  translationsFor(page) {
    const b = this.book;
    if (!b?.bilingual?.on) return Promise.resolve(null);
    const key = `${page}:${b.bilingual.to}`;
    if (!this.trPages.has(key)) {
      const p = (async () => {
        const c = await this.content(page);
        return translatePage(b.id, page, c.sentences.map((_, i) => sentenceText(c, i).replace(/\s+/g, ' ')), b.lang || 'en', b.bilingual.to);
      })();
      p.catch((err) => {
        this.trPages.delete(key);
        if (this.book === b && !this.trWarned) { this.trWarned = true; this.setStatus(`No translation: ${err.message}`); }
      });
      this.trPages.set(key, p);
    }
    return this.trPages.get(key);
  }

  // ---------- A voice for each character ----------

  /** Character voices are on for this book (English books; the people have been found). */
  castOn(book = this.book) {
    return !!book?.cast?.on && (book.lang || 'en') === 'en' && !!book.names?.length && !this.bilingualSpeaks(book);
  }

  /** Who speaks each quote on a page: Map(sentence → name or ''). Worked out once per page. */
  async speakersFor(page) {
    return this.castOn() ? this.speakersOnly(page) : null;
  }

  /** The speaker (in the character voice) for a character: chosen when character voices were set up, or picked for them now. */
  castSid(name) {
    const cast = this.book.cast;
    if (name && cast.people?.[name] != null) return cast.people[name];
    const pools = settings().castPools || {};
    const g = name ? cast.gender?.[name] : null;
    let list = (g && pools[g]?.length ? pools[g] : null) || [...(pools.f || []), ...(pools.m || [])];
    if (!list.length) list = DEFAULT_CAST;
    if (!name) return cast.other ?? list[0];
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return list[h % list.length];
  }

  /** The iPhone voice for a character: another of the phone's voices, a little higher or lower. */
  castSystemVoice(name) {
    const lang = this.book?.lang || 'en';
    const narrator = this.systemVoice();
    const all = (window.speechSynthesis?.getVoices() || []).filter((v) => v.lang.startsWith(lang) && v.voiceURI !== narrator?.voiceURI);
    if (!all.length) return { voice: narrator, pitch: 1 };
    // The main characters, most mentioned first, each get a voice nobody before them has (while
    // there are enough), one that suits a man or a woman when that's known.
    const key = `${this.book.id}|${all.map((v) => v.voiceURI).join(',')}|${JSON.stringify(this.book.cast?.gender || {})}`;
    if (this.castSys?.key !== key) {
      const map = new Map(), used = new Map();
      for (const { name: n } of (this.book.names || []).slice(0, 16)) {
        const g = this.book.cast?.gender?.[n];
        const fit = g ? all.filter((v) => (g === 'f' ? APPLE_FEMALE : APPLE_MALE).test(v.name)) : [];
        const list = fit.length ? fit : all;
        const v = list.find((x) => !used.has(x.voiceURI)) || [...list].sort((a, b) => (used.get(a.voiceURI) || 0) - (used.get(b.voiceURI) || 0))[0];
        const times = used.get(v.voiceURI) || 0;
        used.set(v.voiceURI, times + 1);
        // A voice used twice: the second one a little higher or lower.
        map.set(n, { voice: v, pitch: [1, 1.12, 0.9, 1.2, 0.85][times % 5] });
      }
      this.castSys = { key, map };
    }
    const chosen = name && this.book.cast?.sys?.[name];
    if (chosen) { const v = all.find((x) => x.voiceURI === chosen); if (v) return { voice: v, pitch: 1 }; }
    if (name && this.castSys.map.has(name)) return this.castSys.map.get(name);
    let h = 7;
    for (const ch of name || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return { voice: all[h % all.length], pitch: [1, 0.92, 1.08][h % 3] };
  }

  /** Dialogue gets its own voice only with natural voices, and only a different one. */
  usesDialogueVoice() {
    return this.mode() === 'neural' && !!this.dialogueVoiceId && this.dialogueVoiceId !== this.voiceId;
  }

  setSleep(minutes) {
    this.sleepAtClock = null;
    this.sleepAtPageEnd = minutes === 'page';
    this.sleepAtChapterEnd = minutes === 'chapter';
    this.sleepEnd = typeof minutes === 'number' ? Date.now() + minutes * 60000 : null;
    this.sleepFinishing = false;
    this.setVolume(1);
    if (minutes && minutes !== 'off') this.startSleepLog();
    else this.sleepLog = null;
    this.emit();
  }

  /** Adds minutes to the sleep timer (e.g. after a shake). Starts reading again if it just stopped. */
  extendSleep(minutes) {
    this.sleepAtClock = null;
    const base = this.sleepEnd && this.sleepEnd > Date.now() ? this.sleepEnd : Date.now();
    this.sleepEnd = base + minutes * 60000;
    this.sleepFinishing = false;
    this.setVolume(1);
    if (!this.sleepLog) this.startSleepLog();
    this.emit();
  }

  cancelSleep() {
    this.sleepEnd = null;
    this.sleepFinishing = false;
    this.sleepLog = null;
    this.setVolume(1);
  }

  startSleepLog() {
    this.sleepLog = { started: Date.now(), points: [] };
    this.logSleepPoint();
  }

  logSleepPoint() {
    if (!this.sleepLog || !this.book) return;
    const pts = this.sleepLog.points;
    const last = pts[pts.length - 1];
    if (last && Date.now() - last.t < 55000) return;
    pts.push({ t: Date.now(), page: this.page, sentence: this.sentence });
    if (pts.length > 200) pts.shift();
  }

  /** Volume, where the phone lets a web page set it (iPhones don't, so there it stays the same). */
  setVolume(v) {
    try { this.audio.volume = Math.max(0, Math.min(1, v)); } catch {}
  }

  checkSleep() {
    if (this.playing) this.logSleepPoint();
    if (!this.sleepEnd) return;
    const left = this.sleepEnd - Date.now();
    // The last half minute fades out (where the volume can be changed).
    if (this.playing && left < 30000) this.setVolume(0.25 + 0.75 * Math.max(0, left) / 30000);
    if (left <= 0 && !this.sleepFinishing) {
      // Stop at the end of the sentence being read, rather than in the middle of a word.
      this.sleepFinishing = true;
      this.sleepFinishBy = Date.now() + 20000;
      if (!this.playing) { this.cancelSleep(); this.emit(); return; } // already paused: nothing to stop
    } else if (this.sleepFinishing && this.playing && Date.now() > this.sleepFinishBy) this.sleepStopped();
    if (this.sleepEnd) this.emit('tick');
  }

  /** The sleep timer has run out: stop, and remember where (so the listener can go back after dozing). */
  sleepStopped() {
    const log = this.sleepLog;
    this.sleepEnd = null;
    this.sleepFinishing = false;
    if (this.playing) this.pause();
    this.setVolume(1);
    if (this.book && log) {
      this.logSleepPoint();
      this.book.sleepStop = { at: Date.now(), started: log.started, points: log.points.slice() };
      this.savePosition();
    }
    this.sleepLog = null;
    this.sleepStoppedAt = Date.now();
    this.emit();
    this.emit('slept');
  }

  /** Must be called from a tap: it unlocks audio on iOS. */
  play() {
    if (!this.book) return;
    // Already going (e.g. a headphone "play" sent twice): don't start the sentence again.
    if (this.playing && (this.mode() !== 'neural' || this.waiting || !this.audio.paused)) return;
    this.pausedBy = null;
    this.freshStart = true;
    this.endKeepAlive();
    this.trainResume();
    if (this.mode() === 'neural') this.unlockAudio();
    if (!/Downloading|Loading/.test(this.status)) this.status = '';
    this.playing = true;
    if (this.book.shelf === 'want') this.book.shelf = 'reading';
    this.emit();
    // Bedtime: the sleep timer starts by itself if none is set.
    if (this.bedtimeNow() && !this.sleepEnd && !this.sleepAtPageEnd && !this.sleepAtChapterEnd) {
      this.setSleep(settings().bedtimeSleep || 30);
      this.emit('bedtime');
    }
    const back = this.rewindAmount();
    this.book.pausedAt = null;
    if (!back) return this.startAt(this.page, this.sentence);
    // Smart rewind: back a little after a pause, to pick up the thread.
    const gen = ++this.gen;
    this.positionBack(back).then((pos) => {
      if (gen !== this.gen || !this.playing) return;
      this.setPos(pos.page, pos.sentence);
      this.savePosition();
      this.emit('rewound');
      this.startAt(pos.page, pos.sentence);
    });
  }

  /** Sentences to go back after a pause: more the longer the pause. 0 when moved since, or turned off. */
  rewindAmount() {
    const b = this.book;
    if (!b?.pausedAt || settings().smartRewind === false) return 0;
    if (b.pausedPage !== this.page || b.pausedSentence !== this.sentence) return 0;
    const mins = (Date.now() - b.pausedAt) / 60000;
    return mins < 0.25 ? 0 : mins < 5 ? 1 : mins < 60 ? 2 : mins < 24 * 60 ? 3 : 5;
  }

  /** The place `n` sentences back from here (across pages). */
  async positionBack(n) {
    let page = this.page, s = this.sentence - n;
    while (s < 0 && page > 0) {
      page--;
      const c = await this.content(page);
      s += c.sentences.length;
    }
    return { page, sentence: Math.max(0, s) };
  }

  /** Remembered for smart rewind (and kept if the app is closed). */
  notePause() {
    if (!this.playing || !this.book) return;
    this.book.pausedAt = Date.now();
    this.book.pausedPage = this.page;
    this.book.pausedSentence = this.sentence;
  }

  pause(by = 'you') {
    this.notePause();
    if (this.playing) this.pausedBy = by;
    this.playing = false;
    if (!this.sleepEnd) this.setVolume(1);
    if (this.buildTarget) { this.buildTarget = 0; this.releaseWakeLock(); if (!this.prepareTarget) this.stopKeepAlive(); }
    this.waiting = false;
    this.switching = false;
    this.bridging = false;
    this.audio.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    this.savePosition();
    if (!this.prepareTarget) this.setStatus('');
    this.updatePositionState();
    this.emit();
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  stop() {
    if (this.playing) this.pause();
    this.gen++;
  }

  unlockAudio() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    if (this.unlocked) return;
    this.unlocked = true;
    this.audio.src = silentWavURL();
    this.audio.play().catch(() => {});
  }

  // ---------- Playback ----------

  async startAt(page, sentence) {
    const gen = ++this.gen;
    this.stopBridge();
    if (this.mode() === 'system') return this.speakSystem(gen);
    const c = await this.content(page);
    if (!c.sentences.length || sentence >= c.sentences.length) {
      const next = await this.nextPos(page, Math.max(-1, c.sentences.length - 1));
      if (gen !== this.gen || !this.playing) return;
      if (!next) return this.finishedOrStopped(page, null);
      this.setPos(next.page, next.sentence);
      return this.startAt(next.page, next.sentence);
    }
    const seg = await this.findSegment(page, sentence);
    if (gen !== this.gen || !this.playing) return;
    if (seg) {
      this.waiting = false;
      this.playSegment(seg, sentence);
    } else {
      this.waiting = true;
      this.audio.pause();
      this.emit();
      this.startBridge(gen);
    }
    this.pump();
  }

  playSegment(seg, sentence) {
    if (this.waiting) this.freshStart = true; // after a wait, not when moving on from the piece before
    this.current = seg;
    this.playGen = this.gen; // audio events from before a jump are ignored (see onTime / onEnded)
    this.setPos(seg.page, sentence);
    const t = seg.starts[sentence - seg.from] ?? 0;
    this.switching = true;
    const seek = () => { try { if (Math.abs(this.audio.currentTime - t) > 0.05) this.audio.currentTime = t; } catch {} };
    this.pendingSeek = false;
    if (this.audio.getAttribute('src') !== seg.url) {
      this.audio.src = seg.url;
      if (t > 0) {
        // Safari ignores seeking before the file's length is known. Until then the audio reports the
        // start of the file, which must not be taken (or saved) as the listener's place.
        this.pendingSeek = true;
        this.audio.addEventListener('loadedmetadata', () => {
          if (this.audio.getAttribute('src') !== seg.url) return; // another segment took over meanwhile
          seek();
          this.pendingSeek = false;
        }, { once: true });
      }
    } else seek();
    this.audio.defaultPlaybackRate = this.playRate();
    this.audio.playbackRate = this.playRate();
    const p = this.audio.play();
    if (p) p.then(() => { this.switching = false; this.audio.playbackRate = this.playRate(); })
      .catch((err) => {
        this.switching = false;
        if (err && err.name === 'NotAllowedError') { this.playing = false; this.setStatus('Tap play to continue.'); }
      });
    else this.switching = false;
    this.updateMetadata();
    this.updatePositionState();
    this.preloadAfter(seg);
    this.emit();
  }

  onTime() {
    const seg = this.current;
    // After a tap, skip or page change the old audio may still report its position until the new
    // spot starts; that must not move the reader back.
    if (!seg || !this.playing || this.mode() !== 'neural' || this.playGen !== this.gen || this.pendingSeek) return;
    const t = this.audio.currentTime;
    let i = 0;
    while (i + 1 < seg.starts.length && seg.starts[i + 1] <= t + 0.03) i++;
    const s = seg.from + i;
    if (s !== this.sentence || seg.page !== this.page) {
      const L = this.loop;
      if (L && (seg.page > L.page || (seg.page === L.page && s > L.to))) { this.loopAgain(); return; }
      if (this.sleepFinishing) {
        // Ends where the sentence ends: the next one isn't read (and is where reading picks up).
        this.page = seg.page;
        this.sentence = s;
        this.sleepStopped();
        return;
      }
      this.setPos(seg.page, s);
      this.updatePositionState();
      this.savePosition(); // every sentence, so nothing is lost if the phone closes the app
    }
  }

  async onEnded() {
    const seg = this.current;
    if (!seg || !this.playing || this.mode() !== 'neural' || this.playGen !== this.gen) return;
    const gen = this.gen;
    const L = this.loop;
    if (L && seg.page === L.page && seg.to >= L.to && seg.from <= L.to) { this.loopAgain(); return; }
    const next = await this.nextPos(seg.page, seg.to);
    if (this.sleepFinishing && gen === this.gen) {
      if (next) { this.page = next.page; this.sentence = next.sentence; this.emit('page'); }
      this.sleepStopped();
      return;
    }
    if (gen !== this.gen || !this.playing) return; // the listener moved meanwhile
    if (!next || this.stopsBefore(seg.page, next.page)) {
      this.finishedOrStopped(seg.page, next);
      return;
    }
    const nextSeg = this.segments.get(`${next.page}:${next.sentence}`) || (await this.findSegment(next.page, next.sentence));
    if (gen !== this.gen || !this.playing) return;
    this.setPos(next.page, next.sentence);
    if (nextSeg) this.playSegment(nextSeg, next.sentence);
    else { this.waiting = true; this.current = null; this.emit(); this.startBridge(gen); }
    this.savePosition();
    this.pump();
  }

  stopsBefore(page, nextPage) {
    if (nextPage === page) return false;
    if (this.sleepAtPageEnd) return true;
    if (this.sleepAtChapterEnd && chapterAt(this.book, page) !== chapterAt(this.book, nextPage)) return true;
    const stop = this.book.stopAfterPage;
    return stop != null && page + 1 >= stop;
  }

  finishedOrStopped(page, next) {
    this.pause();
    this.sleepAtPageEnd = false;
    this.sleepAtChapterEnd = false;
    if (next) { this.page = next.page; this.sentence = 0; this.savePosition(); }
    if (this.book.stopAfterPage != null && page + 1 >= this.book.stopAfterPage) {
      this.book.stopAfterPage = null;
      this.savePosition();
    }
    if (!next) this.setStatus(this.book.selected ? 'Finished the chapters you picked.' : 'The end of the book.');
    const finished = !next && !this.book.selected;
    if (finished) {
      this.book.finished = Date.now();
      this.book.shelf = 'finished';
      this.savePosition();
    }
    this.emit('page');
    this.emit();
    if (finished) this.emit('finished');
  }

  /** Position just after sentence `s` of `page`, skipping empty pages. null at the end of the book. */
  async nextPos(page, s) {
    let c = await this.content(page);
    if (s + 1 < c.sentences.length) return { page, sentence: s + 1 };
    for (let p = page + 1; p < this.book.pageCount; p++) {
      if (!pageAllowed(this.book, p)) continue; // a chapter the listener didn't pick
      c = await this.content(p);
      if (c.sentences.length) return { page: p, sentence: 0 };
    }
    return null;
  }

  // ---------- Audio segments ----------

  dropSegments() {
    for (const seg of this.segments.values()) if (seg.url) URL.revokeObjectURL(seg.url);
    this.segments.clear();
    this.meta = new Map();
    this.current = null;
  }

  /** Where a piece of a page's audio is stored. A page made in one go is stored under the page's own key. */
  audioKey(page, from = 0) {
    let voices = this.usesDialogueVoice() ? `${this.voiceId}+${this.dialogueVoiceId}${this.castOn() ? `~${this.book.cast.v || 0}` : ''}` : this.voiceId;
    if (this.bilingualSpeaks()) voices += `~tr-${this.book.bilingual.to}-${this.book.bilingual.order || 'after'}`;
    const base = `${voices}:${this.book.id}:${page}`;
    return from ? `${base}:${from}` : base;
  }

  /** The pieces of a page's audio in storage (info only, no audio loaded). */
  async storedPieces(page) {
    const base = this.audioKey(page);
    const out = [];
    const add = (key, r) => { if (r) out.push({ key, page, from: r.from || 0, to: r.to, starts: r.starts, ends: r.ends, duration: r.duration }); };
    try {
      add(base, await db.get('audio', base));
      for (const [key, r] of await db.range('audio', base + ':', base + ':￿')) add(key, r);
    } catch {}
    return out;
  }

  /**
   * A ready segment that contains (page, sentence), from memory or storage.
   * With playable = false only its info is needed, so the audio isn't loaded.
   */
  async findSegment(page, sentence, playable = true) {
    const inMemory = () => {
      for (const seg of this.segments.values()) {
        if (seg.page === page && seg.from <= sentence && sentence <= seg.to) return seg;
      }
      return null;
    };
    const mem = inMemory();
    if (mem || !this.book) return mem;
    const book = this.book;
    let pieces = this.meta.get(page);
    if (!pieces) {
      pieces = await this.storedPieces(page);
      if (book !== this.book) return null;
      this.meta.set(page, pieces);
    }
    const info = pieces.find((x) => x.from <= sentence && sentence <= x.to);
    if (!info || !playable) return info || null;
    const rec = await db.get('audio', info.key).catch(() => null);
    if (book !== this.book) return null;
    if (!rec) { this.meta.delete(page); return null; }
    const again = inMemory(); // loaded by another call meanwhile
    if (again) return again;
    const seg = { page, from: info.from, to: info.to, starts: info.starts, ends: info.ends, duration: info.duration, url: URL.createObjectURL(rec.blob) };
    this.segments.set(`${page}:${seg.from}`, seg);
    return seg;
  }

  /** Loads the next couple of segments into memory so they can start instantly, even when locked. */
  async preloadAfter(seg) {
    let pos = await this.nextPos(seg.page, seg.to);
    for (let n = 0; n < 2 && pos; n++) {
      const s = await this.findSegment(pos.page, pos.sentence);
      if (!s) break;
      pos = await this.nextPos(s.page, s.to);
    }
    // Free segments well behind the listener.
    for (const [k, s] of this.segments) {
      if (s !== this.current && (s.page < this.page - 1 || s.page > this.page + 8)) {
        URL.revokeObjectURL(s.url);
        this.segments.delete(k);
      }
    }
  }

  async ensureVoice() {
    if (this.voiceReady) return this.voiceReady;
    const voice = voiceById(this.voiceId) || voiceById(DEFAULT_VOICE);
    const tts = new TTSWorker();
    this.tts = tts;
    const t0 = performance.now();
    tts.onProgress = (loaded, total) => {
      if (this.tts !== tts) return;
      const pct = total ? Math.round((loaded / total) * 100) : 0;
      this.loading = total ? this.loadProgress(loaded / total, t0) : null;
      this.setStatus(total && loaded >= total ? 'Setting up the voice…' : total ? `Downloading voice… ${pct}%` : `Downloading voice… ${(loaded / 1e6).toFixed(0)} MB`);
    };
    this.setStatus('Loading voice…');
    const ready = tts.load(voice).then(() => { if (this.tts === tts) { this.loading = null; this.setStatus(''); } });
    ready.catch(() => { if (this.tts === tts) this.loading = null; });
    this.voiceReady = ready;
    ready.catch(() => {
      // Only forget this worker; a newer one (after a voice change) must be left alone.
      if (this.voiceReady === ready) this.voiceReady = null;
      if (this.tts === tts) this.tts = null;
      tts.terminate();
    });
    return ready;
  }

  async ensureDialogueVoice() {
    if (this.voice2Ready) return this.voice2Ready;
    const voice = voiceById(this.dialogueVoiceId);
    const tts = new TTSWorker();
    this.tts2 = tts;
    const t0 = performance.now();
    tts.onProgress = (loaded, total) => {
      if (this.tts2 !== tts) return;
      const pct = total ? Math.round((loaded / total) * 100) : 0;
      this.loading = total ? this.loadProgress(loaded / total, t0) : null;
      const what = voice.id === CAST_VOICE.id ? 'the character voices' : this.bilingualSpeaks() ? `the ${voice.label.split(' (')[0]} voice for the translation` : 'the dialogue voice';
      this.setStatus(total && loaded >= total ? `Setting up ${what}…` : `Downloading ${what}… ${pct}%`);
    };
    const ready = tts.load(voice).then(() => { if (this.tts2 === tts) this.loading = null; if (this.tts2 === tts && /dialogue voice|character voices|for the translation/.test(this.status)) this.setStatus(''); });
    ready.catch(() => { if (this.tts2 === tts) this.loading = null; });
    this.voice2Ready = ready;
    ready.catch(() => {
      if (this.voice2Ready === ready) this.voice2Ready = null;
      if (this.tts2 === tts) this.tts2 = null;
      tts.terminate();
    });
    return ready;
  }

  /** A short bit of speech in the current voice, as a playable URL (e.g. to try a pronunciation). */
  async speakSample(text) {
    await this.ensureVoice();
    const out = await this.tts.speak(speakable(text));
    return wavURL(out.pcm, out.sampleRate);
  }

  /** Seconds of audio ready from the current position onward, and where the ready audio runs out. */
  async readyAhead() {
    let secs = 0, audio = 0;
    let pos = { page: this.page, sentence: this.sentence };
    const c0 = await this.content(pos.page);
    if (pos.sentence >= c0.sentences.length) pos = await this.nextPos(pos.page, Math.max(-1, c0.sentences.length - 1));
    let first = true;
    for (let guard = 0; guard < 400 && pos; guard++) {
      const seg = await this.findSegment(pos.page, pos.sentence, false);
      if (!seg) return { secs, audio, gap: pos };
      const startT = first && this.current === seg ? this.audio.currentTime : seg.starts[pos.sentence - seg.from] || 0;
      secs += (seg.duration - startT) / this.playRate();
      audio += seg.duration - startT;
      first = false;
      if (this.stopPage() != null && seg.page + 1 >= this.stopPage()) return { secs, audio, gap: null };
      pos = await this.nextPos(seg.page, seg.to);
    }
    return { secs, audio, gap: null };
  }

  stopPage() { return this.book?.stopAfterPage ?? null; }

  /** Seconds of audio (at normal speed) the app tries to have ready ahead right now. */
  readyGoal() {
    return Math.max(this.prepareTarget, this.buildTarget) || AHEAD_PLAYING * this.fastestRate();
  }

  /** Works out how much audio is ready ahead (e.g. after moving), without making any. */
  async refreshReady() {
    if (!this.book || this.mode() !== 'neural') return;
    const book = this.book, gen = this.gen;
    const { secs, audio, gap } = await this.readyAhead();
    if (book !== this.book || gen !== this.gen) return;
    this.readySecs = secs;
    this.readyAudio = audio;
    this.readyToEnd = !gap;
    this.emit('ready');
  }

  /** Renders audio ahead of the listener until enough is ready. One loop runs at a time. */
  async pump() {
    if (this.mode() !== 'neural') return;
    // Already running: make sure it looks again once it finishes (e.g. it may be ending just now).
    if (this.pumping) { this.pumpAgain = true; return; }
    this.pumping = true;
    this.pumpAgain = false;
    try {
      while (this.book && (this.playing || this.prepareTarget || this.buildTarget)) {
        const gen = this.gen;
        const book = this.book;
        const { secs, audio, gap } = await this.readyAhead();
        // Targets are in seconds of audio (at normal speed).
        const target = Math.max(this.prepareTarget, this.buildTarget, this.playing ? AHEAD_PLAYING * this.fastestRate() : 0);
        this.readySecs = secs;
        this.readyAudio = audio;
        this.readyToEnd = !gap;
        this.emit('ready');
        if (this.buildTarget && (!gap || audio >= this.buildTarget)) {
          // Built up enough: start playing by itself.
          this.buildTarget = 0;
          this.releaseWakeLock();
          this.setStatus('');
          this.play();
          continue;
        }
        this.updatePrepareMeta();
        if (!gap || audio >= target) {
          if (this.prepareTarget) {
            this.prepareTarget = 0;
            if (this.book.preparing) { this.book.preparing = null; this.savePosition(); }
            this.releaseWakeLock();
            this.stopKeepAlive(!this.playing); // a chime: it's ready
            this.setStatus(gap ? 'Ready to listen.' : 'Ready to the end.');
            this.emit('prepared');
          }
          break;
        }
        try {
          await this.ensureVoice();
          if (this.usesDialogueVoice()) await this.ensureDialogueVoice();
        } catch (err) {
          this.setStatus('Couldn’t load the voice: ' + err.message + ' Check your connection, or pick the iPhone voice in the menu.');
          if (this.playing) this.pause();
          this.prepareTarget = 0;
          this.buildTarget = 0;
          break;
        }
        if (book !== this.book) break;
        // Running low while playing: make a smaller piece so it's ready in time. When the listener is
        // waiting, a sentence or two; otherwise as much as can be made before the ready audio runs out.
        let limit = 0;
        if (this.playing && secs < URGENT) {
          limit = this.bridging ? 320 : this.waiting || secs < 1 ? 160 : Math.max(160, secs * this.speedOfMaking() * this.charsPerSecond * 0.5);
        }
        let at = gap;
        // The iPhone voice is reading this sentence: start the natural voice's audio after it.
        if (this.bridging && gap.page === this.page && gap.sentence === this.sentence) at = (await this.nextPos(gap.page, gap.sentence)) || gap;
        await this.render(at.page, at.sentence, limit, gen);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') { // AbortError: the voice was changed; the new voice takes over
        console.error(err);
        if (this.restarts < 2) {
          // The voice engine ran out of memory (or crashed): start it fresh and carry on.
          this.restarts++;
          this.tts?.terminate();
          this.tts = null;
          this.voiceReady = null;
          this.tts2?.terminate();
          this.tts2 = null;
          this.voice2Ready = null;
          this.pumpAgain = true;
        } else {
          this.setStatus('Something went wrong making audio: ' + err.message + ' Try closing and reopening the app.');
        }
      }
    } finally {
      this.pumping = false;
      if (this.pumpAgain) { this.pumpAgain = false; this.pump(); }
      else this.refreshReady().catch(() => {}); // stopped making audio: the place may have moved meanwhile
    }
  }

  /**
   * Makes the audio for `page` from sentence `from` to the end of the page, or only about `limit`
   * characters of it when time is short. Stops early where audio for the page already exists.
   */
  async render(page, from, limit, gen) {
    const c = await this.content(page);
    const n = c.sentences.length;
    if (!n) return; // an empty page: reading skips it
    const book = this.book;
    const tts = this.tts;
    if (!tts) return;
    const tts2 = this.usesDialogueVoice() ? this.tts2 : null;
    if (this.usesDialogueVoice() && !tts2) return;
    const who = await this.speakersFor(page); // with character voices: who says each quote
    const bil = this.bilingualSpeaks() && tts2 ? this.book.bilingual : null;
    const trs = bil ? await this.translationsFor(page).catch(() => null) : null;
    const stale = () => book !== this.book || tts !== this.tts || (tts2 && tts2 !== this.tts2);
    const len = (i) => c.sentences[i].end - c.sentences[i].start;
    let to = n - 1;
    // Don't make again what's already made further on in this page.
    for (const s of [...this.segments.values(), ...(this.meta.get(page) || [])]) {
      if (s.page === page && s.from > from && s.from - 1 < to) to = s.from - 1;
    }
    if (limit) {
      let end = from, chars = len(from);
      while (end + 1 <= to && chars + len(end + 1) <= limit) { end++; chars += len(end); }
      to = end;
    }
    if (this.waiting && !this.bridging && page === this.page) this.setStatus('Preparing audio…');
    const starts = [], ends = [];
    let total = 0, rate = 0, chars = 0, busy = 0, made = 0;
    // Listening options (changing one deletes the audio made so far, so it's made again with it).
    const opt = settings();
    const gapScale = opt.shortPauses ? 0.45 : 1;
    const chapter = opt.chapterChime && from === 0 ? (book.chapters || []).find((ch) => ch.page === page && !(ch.page === 0 && ch.title === 'Beginning')) : null;
    let captionRest = false; // "Figure 3." was its own sentence: its caption text follows
    let mp3 = null;
    // How far along this piece is, for the progress ring on the play button.
    let jobChars = 0;
    for (let i = from; i <= to; i++) jobChars += len(i);
    const job = { page, from, to, chars: jobChars, done: 0, cur: 0, tCur: performance.now() };
    this.job = job;
    const abandon = () => { mp3?.cancel(); if (this.job === job) this.job = null; };
    try {
      for (let i = from; i <= to; i++) {
        if (i > from) job.done += len(i - 1);
        job.cur = len(i);
        job.tCur = performance.now();
        if (stale()) return abandon();
        if (gen !== this.gen && (page < this.page || page > this.page + 3)) return abandon(); // listener moved away
        // The listener is waiting for different audio: drop this job so theirs starts sooner.
        // (While the iPhone voice reads, the job is only dropped once the reading has gone past it.)
        if (this.waiting && this.playing && (this.bridging ? this.page > page || (this.page === page && this.sentence > to)
          : !(page === this.page && from <= this.sentence && this.sentence <= to))) return abandon();
        starts.push(i === from ? 0 : total / (rate || 22050) + MP3_DELAY);
        // The sentence, or its narration and dialogue parts in two voices, one after the other.
        const parts = tts2 && !bil ? dialogueParts(c, i) : [{ text: sentenceText(c, i), quote: false }];
        // Learning a language: the translation in a voice of that language, after (or before) the sentence.
        if (bil && trs?.[i]) {
          const tr = { text: trs[i], quote: true, translation: true };
          if (bil.order === 'before') parts.unshift(tr); else parts.push(tr);
        }
        const pcms = [];
        // A new chapter: a chime, then its title (unless the page starts with it anyway).
        let title = null;
        if (chapter && i === 0) {
          const first = speakable(sentenceText(c, 0)).toLowerCase();
          const t = speakable(chapter.title || '');
          if (t && !first.startsWith(t.toLowerCase().slice(0, 12))) title = t;
          parts.unshift({ text: title || '', quote: false, chime: true });
        }
        for (const part of parts) {
          if (part.chime) {
            if (!part.text) { pcms.push('chime'); continue; }
          }
          let text = opt.skipClutter && !part.chime ? withoutClutter(speakable(part.text)) : speakable(part.text);
          if (opt.skipClutter && !part.chime) {
            const raw = speakable(part.text);
            if (captionRest && raw.length < 250) text = '';
            captionRest = /^(fig\.?|figure|table|chart|plate|map)\s*\d+[a-z]?[.:]?$/i.test(raw.trim());
          }
          chars += text.length;
          if (!/[\p{L}\p{N}]/u.test(text)) continue;
          const t0 = performance.now();
          const out = part.quote && tts2 ? await tts2.speak(part.translation ? part.text : text, 1, who ? this.castSid(who.get(i)) : 0) : await tts.speak(text);
          busy += (performance.now() - t0) / 1000;
          if (!rate) rate = out.sampleRate;
          let p = out.sampleRate === rate ? out.pcm : resample(out.pcm, out.sampleRate, rate);
          if (opt.shortPauses) p = trimSilence(p, rate);
          if (opt.voiceBoost) p = boostVoice(p, rate);
          made += p.length / rate;
          if (part.chime) pcms.push('chime');
          if (part.translation && pcms.length) pcms.push(new Float32Array(Math.round(rate * 0.45))); // a pause between the two languages
          pcms.push(p);
          if (part.translation && bil.order === 'before') pcms.push(new Float32Array(Math.round(rate * 0.45)));
          if (part.chime) pcms.push(new Float32Array(Math.round(rate * 0.6))); // a pause after the title
        }
        if (!rate) rate = 22050;
        if (!mp3) mp3 = new Mp3Stream(rate);
        for (let p of pcms) {
          if (p === 'chime') { p = chime(rate); const pause = new Float32Array(Math.round(rate * 0.3)); mp3.push(p); mp3.push(pause); total += p.length + pause.length; continue; }
          mp3.push(p); total += p.length;
        }
        ends.push(total / rate + MP3_DELAY);
        const gap = Math.round(rate * gapScale * (i === n - 1 ? PAGE_GAP : c.paragraphEnds.has(i) ? PARAGRAPH_GAP : SENTENCE_GAP));
        mp3.silence(gap); total += gap;
      }
    } catch (err) {
      abandon();
      throw err;
    }
    if (this.job === job) this.job = null;
    const duration = total / rate + MP3_DELAY;
    if (duration > 3 && chars > 40) {
      this.charsPerSecond = this.charsPerSecond * 0.8 + (chars / (total / rate)) * 0.2;
      saveSettings({ cps: this.charsPerSecond });
    }
    if (made > 2 && busy > 0.2) this.noteRenderSpeed(made / busy);
    const blob = await mp3.finish();
    this.restarts = 0; // working again
    if (stale()) return;
    const seg = { page, from, to, starts, ends, duration, url: URL.createObjectURL(blob) };
    // Every piece is kept, so nothing has to be made again after the app closes or the listener goes back.
    db.put('audio', { blob, from, to, starts, ends, duration, created: Date.now() }, this.audioKey(page, from))
      .then(() => { if (book === this.book) this.meta.delete(page); }).catch(() => {});
    this.segments.set(`${page}:${from}`, seg);
    if (this.status === 'Preparing audio…') this.setStatus('');
    // If the listener is waiting for exactly this audio, start it.
    if (this.playing && this.waiting && !this.bridging && this.page === page && from <= this.sentence && this.sentence <= to) {
      this.waiting = false;
      this.playSegment(seg, this.sentence);
    }
    this.emit('ready');
  }

  /** "Get ready to listen": make `audioSecs` of audio (at normal speed) ahead, even while paused. */
  async prepare(audioSecs, { background = true } = {}) {
    if (this.mode() !== 'neural') return;
    this.prepareTarget = audioSecs;
    // Kept with the book: if the app is closed before it's done, it carries on when the book is opened again.
    this.book.preparing = { audio: audioSecs, at: Date.now() };
    this.savePosition();
    this.setStatus('Getting ready…');
    this.requestWakeLock();
    if (background) this.startKeepAlive();
    this.pump();
  }

  cancelPrepare() {
    this.prepareTarget = 0;
    this.buildTarget = 0;
    if (this.book?.preparing) { this.book.preparing = null; this.savePosition(); }
    this.releaseWakeLock();
    this.stopKeepAlive();
    this.setStatus('');
    this.emit();
  }

  /** Builds up `audioSecs` of audio, then starts playing by itself. Call from a tap. */
  buildUp(audioSecs) {
    if (!this.book) return;
    this.unlockAudio();
    this.buildTarget = audioSecs;
    this.requestWakeLock();
    this.startKeepAlive();
    this.emit();
    this.pump();
  }

  noteRenderSpeed(x) {
    this.renderSpeed = this.renderSpeed ? this.renderSpeed * 0.7 + x * 0.3 : x;
    saveSettings({ renderSpeed: this.renderSpeed });
  }

  /** Measured (or guessed) seconds of audio this phone makes per second. */
  speedOfMaking() { return this.renderSpeed || 2.5; }

  /** {f, left}: a fraction done and the seconds left, from how fast it has gone since `t0`. */
  loadProgress(f, t0) {
    const secs = (performance.now() - t0) / 1000;
    return { f, left: f > 0.02 && secs > 0.5 ? (secs * (1 - f)) / f : null };
  }

  /**
   * How far along the audio being waited for is: {f, left (seconds), what}, or null when nothing is
   * being waited for. Used for the ring on the play button and the bar under the status line.
   */
  waitProgress() {
    if (this.loading && (this.playing || this.prepareTarget || this.buildTarget)) {
      // Downloading is the first 85%; then the voice is set up, which takes a couple of seconds.
      const l = this.loading;
      if (l.f < 1) return { f: 0.85 * l.f, left: l.left == null ? null : l.left + 2, what: 'voice' };
      l.doneAt ||= performance.now();
      const secs = (performance.now() - l.doneAt) / 1000;
      return { f: 0.85 + 0.14 * (1 - Math.exp(-secs / 1.5)), left: Math.max(1, 2.5 - secs), what: 'voice' };
    }
    if (this.ocrProgress && this.playing) return { ...this.ocrProgress, what: 'page' };
    const made = this.readyAudio || 0, speed = this.speedOfMaking();
    if (this.buildTarget) return { f: Math.min(1, made / this.buildTarget), left: Math.max(0, this.buildTarget - made) / speed, what: 'build' };
    if (this.playing && this.waiting && !this.bridging) {
      const j = this.job;
      if (!j || !j.chars) return { f: 0, left: null, what: 'audio' };
      const perSec = speed * this.charsPerSecond; // characters of text made into audio per second
      const inCur = Math.min(0.9, (((performance.now() - j.tCur) / 1000) * perSec) / Math.max(1, j.cur)) * j.cur;
      const done = j.done + inCur;
      return { f: Math.min(0.99, done / j.chars), left: Math.max(0.5, (j.chars - done) / perSec), what: 'audio' };
    }
    if (this.prepareTarget && !this.playing) return { f: Math.min(1, made / this.prepareTarget), left: Math.max(0, this.prepareTarget - made) / speed, what: 'prepare' };
    return null;
  }

  /** Rough characters per page in this book, from the pages read so far. */
  avgPageChars() {
    let known = [...this.contents.values()].filter((x) => x.sentences.length);
    // A page with just a chapter heading says little about the rest.
    const full = known.filter((x) => x.text.length >= 300);
    if (full.length) known = full;
    else if (known.length && known.every((x) => x.text.length < 60)) return 1800;
    return known.length ? known.reduce((s, x) => s + x.text.length, 0) / known.length : 1800;
  }

  /** Seconds of audio (normal speed) for `chars` characters of text. */
  audioFor(chars) { return chars / this.charsPerSecond; }

  /**
   * What it takes to listen to the rest of what's chosen (picked chapters, stop page, or the book)
   * without breaks at the current speed. {scopeAudio, ready, needAudio, waitSecs, label}
   */
  async headStartPlan() {
    const { audio } = await this.readyAhead();
    const R = this.speedOfMaking(), S = this.fastestRate();
    const scopeAudio = this.audioFor(this.charsLeft());
    // Playback never catches up if (head start) ≥ total × (1 − R/S).
    const need = S > R ? Math.min(scopeAudio, scopeAudio * (1 - R / S) * 1.1 + 20) : Math.min(scopeAudio, 15);
    const waitSecs = Math.max(0, need - audio) / R;
    const label = this.book.selected ? 'the chapters you picked' : this.book.stopAfterPage ? `page ${this.book.stopAfterPage}` : 'the end of the book';
    return { scopeAudio, ready: audio, needAudio: need, waitSecs, label, R, S };
  }

  /** Seconds it will take to have `audioSecs` of audio ready from here. */
  async timeToMake(audioSecs) {
    const { audio } = await this.readyAhead();
    return Math.max(0, audioSecs - audio) / this.speedOfMaking();
  }

  async requestWakeLock() {
    try { this.wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  }
  releaseWakeLock() {
    try { this.wakeLock?.release(); } catch {}
    this.wakeLock = null;
  }

  /** Deletes stored audio for other books and for pages already listened to. */
  async pruneAudio() {
    try {
      const keys = await db.keys('audio');
      const books = await db.all('books');
      const recent = books.sort((a, b) => (b.opened || 0) - (a.opened || 0)).slice(0, 2).map((b) => b.id);
      for (const k of keys) {
        const [, bookId, page] = String(k).split(':');
        if (!recent.includes(bookId)) await db.del('audio', k);
        else if (bookId === this.book?.id && Number(page) < this.page - 2) await db.del('audio', k);
      }
    } catch {}
  }

  async clearAudio() {
    this.stop();
    this.dropSegments();
    const keys = await db.keys('audio');
    for (const k of keys) await db.del('audio', k);
    this.readySecs = 0;
    this.readyAudio = 0;
    this.readyToEnd = false;
    this.emit();
    this.emit('ready');
  }

  // ---------- Word by word ----------

  /** How far through the current sentence the voice is (0..1), or null if not known. */
  sentenceProgress() {
    if (!this.playing || (this.waiting && !this.bridging)) return null;
    if (this.mode() === 'system' || this.bridging) {
      const w = this.systemWord;
      return w && w.page === this.page && w.sentence === this.sentence ? w.fraction : null;
    }
    const seg = this.current;
    if (!seg || seg.page !== this.page || this.pendingSeek || this.playGen !== this.gen) return null;
    const i = this.sentence - seg.from;
    if (i < 0 || i > seg.to - seg.from) return null;
    const t0 = seg.starts[i] ?? 0;
    // Where the speech ends (older audio doesn't know: then just before the next sentence starts).
    const t1 = seg.ends?.[i] ?? ((seg.starts[i + 1] ?? seg.duration) - SENTENCE_GAP);
    if (t1 <= t0) return null;
    return Math.max(0, Math.min(1, (this.audio.currentTime - t0) / (t1 - t0)));
  }

  // ---------- The iPhone voice while audio is being made ----------

  /** Whether to read with the iPhone voice while the natural voice's audio isn't ready (on unless turned off). */
  bridgeOn() {
    return settings().bridge !== false && !!window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined';
  }

  /**
   * Reads the current sentence with the iPhone voice, then the next, until the natural voice's
   * audio is ready for the next sentence; then that takes over. Only while the screen is on
   * (iPhones stop their voice when the screen locks; then it waits for the audio as before).
   */
  startBridge(gen) {
    if (!this.bridgeOn() || document.hidden || !this.playing || !this.waiting || gen !== this.gen) return;
    this.bridgeSentence(gen);
  }

  async bridgeSentence(gen) {
    const c = await this.content(this.page);
    if (gen !== this.gen || !this.playing || !this.waiting || document.hidden) { this.bridging = false; return; }
    const text = speakable(sentenceText(c, this.sentence));
    if (!text) { this.bridging = false; return; }
    this.bridging = true;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = this.systemVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = Math.min(2, this.playRate());
    const page = this.page, sentence = this.sentence;
    this.systemWord = null;
    u.onboundary = (e) => {
      if (e.name !== 'word' || gen !== this.gen) return;
      this.systemWord = { page, sentence, fraction: text.length ? e.charIndex / text.length : 0 };
    };
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(this.bridgeTimer);
      if (gen === this.gen && this.bridging && this.page === page && this.sentence === sentence) this.afterBridgeSentence(gen);
    };
    u.onend = finish;
    // Phones sometimes never say a sentence ended: go on anyway after a generous while.
    clearTimeout(this.bridgeTimer);
    this.bridgeTimer = setTimeout(() => {
      if (done || gen !== this.gen || !this.bridging) return;
      try { speechSynthesis.cancel(); } catch {}
      finish();
    }, 3000 + (text.length / (12 * u.rate)) * 1500);
    u.onerror = (e) => {
      if (done || gen !== this.gen || e.error === 'interrupted' || e.error === 'canceled') return;
      done = true;
      clearTimeout(this.bridgeTimer);
      this.bridging = false; // can't speak: wait for the audio instead (it starts as soon as it's made)
      this.findSegment(this.page, this.sentence).then((seg) => {
        if (seg && gen === this.gen && this.playing && this.waiting && !this.bridging) { this.waiting = false; this.playSegment(seg, this.sentence); }
      });
      this.emit();
    };
    speechSynthesis.speak(u);
    this.emit();
  }

  /** The iPhone voice finished a sentence: on to the next, in the natural voice if its audio is ready. */
  async afterBridgeSentence(gen) {
    const L = this.loop;
    if (L && this.page === L.page && this.sentence >= L.to) { this.bridging = false; return this.loopAgain(); }
    if (this.sleepFinishing) { this.bridging = false; this.savePosition(); return this.sleepStopped(); }
    const next = await this.nextPos(this.page, this.sentence);
    if (gen !== this.gen || !this.playing) return;
    if (!next || this.stopsBefore(this.page, next.page)) { this.bridging = false; return this.finishedOrStopped(this.page, next); }
    this.setPos(next.page, next.sentence);
    this.savePosition();
    this.updateMetadata();
    const seg = await this.findSegment(next.page, next.sentence);
    if (gen !== this.gen || !this.playing) return;
    if (seg) {
      this.bridging = false;
      this.waiting = false;
      if (this.status === 'Preparing audio…') this.setStatus('');
      this.playSegment(seg, next.sentence);
      return;
    }
    this.bridgeSentence(gen);
    this.pump();
  }

  stopBridge() {
    clearTimeout(this.bridgeTimer);
    if (!this.bridging) return;
    this.bridging = false;
    try { speechSynthesis.cancel(); } catch {}
  }

  // ---------- Getting ready in the background ----------

  /**
   * While "Get ready to listen" runs, a near-silent sound plays on its own audio element, so the phone
   * keeps the app running after you switch apps or lock the screen (the way it does while reading).
   * The lock screen shows how far along it is. Must start from a tap. A chime plays when it's done.
   */
  startKeepAlive() {
    try {
      if (!this.keepAliveAudio) {
        const a = new Audio();
        a.setAttribute('playsinline', '');
        a.loop = true;
        // Not pure silence (some phones treat that as nothing playing): a whisper of noise, far below hearing.
        const rate = 8000, pcm = new Float32Array(rate * 5);
        for (let i = 0; i < pcm.length; i++) pcm[i] = (Math.random() - 0.5) * 0.0004;
        this.keepAliveURL = wavURL(pcm, rate);
        this.keepAliveAudio = a;
      }
      const a = this.keepAliveAudio;
      a.loop = true;
      a.src = this.keepAliveURL;
      a.play().then(() => {
        if ((!this.prepareTarget && !this.buildTarget) || this.playing) { a.pause(); return; } // done, stopped, or reading already
        this.keepingAlive = true; this.updatePrepareMeta(); this.emit();
      }).catch(() => {});
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    } catch {}
  }

  /** Reading starts: its own sound keeps the app running from now on. */
  endKeepAlive() {
    if (!this.keepingAlive) return;
    this.keepingAlive = false;
    this.keepAliveAudio.pause();
    this.metaLabel = null;
  }

  stopKeepAlive(chimeFirst = false) {
    const a = this.keepAliveAudio;
    if (!a || !this.keepingAlive) return;
    this.keepingAlive = false;
    if (chimeFirst) {
      a.loop = false;
      a.src = wavURL(chime(22050), 22050);
      a.play().catch(() => {});
    } else a.pause();
    this.metaLabel = null;
    this.updateMetadata();
    this.updatePositionState();
  }

  /** The lock screen while getting ready: how much is made. */
  updatePrepareMeta() {
    const ms = navigator.mediaSession;
    if (!ms || !this.book || !this.keepingAlive || this.playing || typeof MediaMetadata === 'undefined') return;
    const goal = this.prepareTarget || this.buildTarget;
    if (!goal) return;
    const pct = Math.min(99, Math.round(((this.readyAudio || 0) / goal) * 100));
    const label = `Getting ready to listen · ${pct}%`;
    if (this.metaLabel === label) return;
    this.metaLabel = label;
    try {
      ms.metadata = new MediaMetadata({ title: this.book.title, artist: label, album: 'Pocket Reader', artwork: [{ src: ICON, sizes: '512x512', type: 'image/png' }] });
      ms.playbackState = 'playing';
    } catch {}
  }

  // ---------- iPhone (system) voice ----------

  systemVoice() {
    const all = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    const id = settings().systemVoiceURI;
    const lang = this.book?.lang || 'en';
    const saved = all.find((v) => v.voiceURI === id);
    if (saved && saved.lang.startsWith(lang)) return saved;
    const mine = all.filter((v) => v.lang.startsWith(lang));
    return mine.find((v) => /premium|enhanced/i.test(v.name)) || (lang === 'en' && mine.find((v) => v.lang === 'en-US')) || mine[0] || saved || null;
  }

  setSystemVoice(uri) { saveSettings({ systemVoiceURI: uri }); }

  async speakSystem(gen) {
    if (!window.speechSynthesis) { this.setStatus('This browser has no built-in voice.'); this.pause(); return; }
    speechSynthesis.cancel();
    const c = await this.content(this.page);
    if (gen !== this.gen || !this.playing) return;
    if (this.sentence >= c.sentences.length) {
      const next = await this.nextPos(this.page, c.sentences.length - 1);
      if (!next || this.stopsBefore(this.page, next.page)) return this.finishedOrStopped(this.page, next);
      this.page = next.page; this.sentence = 0; this.emit('page'); this.emit(); this.updateMetadata();
      return this.speakSystem(gen);
    }
    const page = this.page, sentence = this.sentence;
    const parts = await this.systemParts(c, page, sentence);
    if (gen !== this.gen || !this.playing) return;
    const v = this.systemVoice();
    const total = parts.reduce((n, x) => n + (x.translation ? 0 : x.text.length), 0) || 1;
    let offset = 0;
    const us = parts.map((part) => {
      const u = new SpeechSynthesisUtterance(part.text);
      const voice = part.voice || v;
      if (voice) { u.voice = voice; u.lang = voice.lang; } else if (part.lang) u.lang = part.lang;
      if (part.pitch) u.pitch = part.pitch;
      u.rate = Math.min(2, this.playRate() * (part.translation ? 0.92 : 1));
      const at = offset;
      if (!part.translation) offset += part.text.length;
      u.onboundary = (e) => {
        if (e.name !== 'word' || gen !== this.gen || part.translation) return;
        this.systemWord = { page, sentence, fraction: (at + e.charIndex) / total };
      };
      u.onerror = (e) => { if (gen === this.gen && e.error !== 'interrupted' && e.error !== 'canceled') this.pause(); };
      return u;
    });
    this.systemWord = null;
    const u = us[us.length - 1];
    u.onend = () => {
      if (gen !== this.gen || !this.playing) return;
      if (this.loop && this.page === this.loop.page && this.sentence >= this.loop.to) { this.loopAgain(); return; }
      this.sentence++;
      if (this.sleepFinishing) { this.savePosition(); this.sleepStopped(); return; }
      if (this.sentence < c.sentences.length) this.emit();
      this.savePosition(); // every sentence, so nothing is lost if the phone closes the app
      this.speakSystem(gen);
    };
    for (const x of us) speechSynthesis.speak(x);
    this.emit();
  }

  /**
   * What the iPhone voice says for a sentence: [{text, voice?, pitch?, lang?, translation?}]. With
   * character voices, each quote in its character's voice; when learning a language, the translation too.
   */
  async systemParts(c, page, i) {
    const b = this.book;
    let parts = [{ text: speakable(sentenceText(c, i)) }];
    if (b?.cast?.on && b.names?.length && !b.bilingual?.on) {
      const who = await this.speakersOnly(page).catch(() => null);
      const name = who?.get(i);
      if (who && who.has(i)) {
        parts = dialogueParts(c, i).map((p) => {
          if (!p.quote) return { text: speakable(p.text) };
          const { voice, pitch } = this.castSystemVoice(name);
          return { text: speakable(p.text), voice, pitch };
        }).filter((p) => /[\p{L}\p{N}]/u.test(p.text));
        if (!parts.length) parts = [{ text: speakable(sentenceText(c, i)) }];
      }
    }
    if (this.bilingualSpeaks()) {
      const trs = await this.translationsFor(page).catch(() => null);
      const tr = trs?.[i];
      if (tr) {
        const to = b.bilingual.to;
        const all = window.speechSynthesis?.getVoices() || [];
        const mine = all.filter((x) => x.lang.toLowerCase().startsWith(to));
        const voice = mine.find((x) => /premium|enhanced/i.test(x.name)) || mine[0] || null;
        const part = { text: tr, voice, lang: to, translation: true };
        if (b.bilingual.order === 'before') parts.unshift(part); else parts.push(part);
      }
    }
    return parts;
  }

  /** Who speaks on a page, even with the iPhone voice (where castOn's natural-voice check doesn't apply). */
  async speakersOnly(page) {
    const b = this.book;
    if (!b?.cast?.on || !b.names?.length) return null;
    if (this.castMaps.has(page)) return this.castMaps.get(page).who;
    const prev = this.castMaps.get(page - 1);
    const carry = { last: [...(prev?.carry.last || [])] };
    const c = await this.content(page);
    const who = attributeSpeakers(c, b.names.map((x) => x.name), carry, b.cast.gender || {});
    this.castMaps.set(page, { who, carry });
    return who;
  }

  // ---------- Lock screen ----------

  /**
   * Lock-screen and headphone buttons. The skip buttons go back/ahead 15 seconds, a sentence or a
   * chapter (settings: skipMode 'time' | 'sentence' | 'chapter').
   */
  setupMediaSession() {
    const ms = navigator.mediaSession;
    if (!ms) return;
    const set = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
    // AirPods send these too: "pause" when one is taken out, "play" when it's put back in
    // (with Automatic Ear Detection on). Headphone buttons and the lock screen use them as well.
    set('play', () => { this.play(); this.emit('remote-play'); });
    set('pause', () => {
      // Paused on the lock screen while getting ready: stop running in the background (it carries on while the app is open).
      if (!this.playing && this.keepingAlive) return this.stopKeepAlive();
      this.pause('headphones');
    });
    set('stop', () => this.pause('headphones'));
    set('seekto', (d) => {
      if (this.current && d?.seekTime != null) { this.audio.currentTime = d.seekTime; this.onTime(); this.updatePositionState(); }
    });
    const mode = this.skipMode();
    // Bookmark mode: "next" (an AirPods double-tap) bookmarks the spot; "previous" goes back a sentence.
    const step = (dir) => (mode === 'bookmark' ? (dir > 0 ? this.emit('remote-bookmark') : this.jumpSentence(-1))
      : mode === 'chapter' ? this.jumpChapter(dir) : mode === 'sentence' ? this.jumpSentence(dir) : this.skip(dir * 15));
    // iPhones show either the 15-second buttons or the track buttons; only one pair is set.
    if (mode === 'time') {
      set('seekbackward', (d) => this.skip(-(d?.seekOffset || 15)));
      set('seekforward', (d) => this.skip(d?.seekOffset || 15));
      set('previoustrack', null);
      set('nexttrack', null);
    } else {
      set('seekbackward', null);
      set('seekforward', null);
      set('previoustrack', () => step(-1));
      set('nexttrack', () => step(1));
    }
  }

  skipMode() {
    const m = settings().skipMode;
    return ['time', 'sentence', 'chapter', 'bookmark'].includes(m) ? m : 'time';
  }

  setSkipMode(m) {
    saveSettings({ skipMode: m });
    this.setupMediaSession();
    this.emit();
  }

  /** The next chapter, or back to the start of this one (or the one before, if just started). */
  async jumpChapter(dir) {
    const b = this.book;
    if (!b) return;
    const list = b.chapters || [];
    if (!list.length) return this.jumpSentence(dir * 5);
    const ci = chapterAt(b, this.page);
    let target;
    if (dir > 0) target = list.find((c) => c.page > this.page);
    else {
      const cur = ci >= 0 ? list[ci] : null;
      const atStart = cur && cur.page === this.page && this.sentence < 3;
      target = cur && !atStart ? cur : list[Math.max(0, ci - 1)];
    }
    if (target) await this.goTo(target.page, 0);
  }

  async skip(seconds) {
    if (this.mode() !== 'neural' || !this.current) return this.jumpSentence(seconds > 0 ? 2 : -2);
    const t = this.audio.currentTime + seconds;
    if (t >= 0 && t < this.current.duration) {
      this.audio.currentTime = t;
      this.onTime();
      this.updatePositionState();
    } else {
      await this.jumpSentence(seconds > 0 ? 3 : -3);
    }
  }

  updateMetadata() {
    const ms = navigator.mediaSession;
    if (!ms || !this.book || typeof MediaMetadata === 'undefined') return;
    const ci = chapterAt(this.book, this.page);
    const chapter = ci >= 0 ? this.book.chapters[ci].title : null;
    const label = `Page ${this.page + 1} of ${this.book.pageCount}`;
    const key = label + this.book.title + chapter;
    if (this.metaLabel === key) return;
    this.metaLabel = key;
    try {
      ms.metadata = new MediaMetadata({
        title: chapter || this.book.title,
        artist: chapter ? `${this.book.title} · ${label}` : label,
        album: 'Pocket Reader',
        artwork: [{ src: ICON, sizes: '512x512', type: 'image/png' }],
      });
    } catch {}
  }

  updatePositionState() {
    const ms = navigator.mediaSession;
    if (!ms) return;
    try { ms.playbackState = this.playing ? 'playing' : 'paused'; } catch {}
    if (!this.current || !ms.setPositionState) return;
    try {
      ms.setPositionState({
        duration: this.current.duration,
        position: Math.min(this.current.duration, this.audio.currentTime || 0),
        playbackRate: this.playRate(),
      });
    } catch {}
  }

  // ---------- Estimates ----------

  /** Rough seconds left in the book (or to the stop page) at the current speed. */
  secondsLeft() {
    if (!this.book) return 0;
    return this.timeFor(this.charsLeft());
  }

  /** Seconds of listening to the end of this chapter, or null when the book has no chapters. */
  chapterSecondsLeft() {
    const chs = this.book?.chapters;
    if (!chs?.length) return null;
    const next = chs.map((c) => c.page).filter((p) => p > this.page).sort((a, b) => a - b)[0];
    return this.timeFor(this.charsLeft(this.page, this.sentence, Math.min(next ?? this.book.pageCount, this.book.pageCount)));
  }

  /** The sleep timer stops at a time of day ("11 pm"): today, or tomorrow if that's already past. */
  setSleepAt(hours, minutes) {
    const at = new Date();
    at.setHours(hours, minutes, 0, 0);
    if (at.getTime() <= Date.now() + 30000) at.setDate(at.getDate() + 1);
    this.setSleep(Math.max(1, (at.getTime() - Date.now()) / 60000));
    this.sleepAtClock = at.getTime();
  }

  /** Seconds of listening for `chars` characters from here, at the speed it will be (with speed training's speed-up). */
  timeFor(chars) {
    const t = trainSettings();
    if (t.on) return trainedTimeFor(chars, this.charsPerSecond, this.rateFactor(), t, trainProgress());
    return chars / this.charsPerSecond / this.playRate();
  }

  /** The fastest speed coming up (for making audio far enough ahead). */
  fastestRate() {
    const t = trainSettings();
    return Math.max(this.playRate(), t.on ? Math.max(t.from, t.to) * this.rateFactor() : 0);
  }

  /** Characters left from the current sentence to the end of what's chosen (estimated for unread pages). */
  charsLeft(fromPage = this.page, fromSentence = this.sentence, endPage = null) {
    if (!this.book) return 0;
    const c = this.contents.get(fromPage);
    let chars = 0;
    if (c) for (let i = fromSentence; i < c.sentences.length; i++) chars += c.sentences[i].end - c.sentences[i].start;
    const avg = this.avgPageChars();
    const end = endPage ?? this.stopPage() ?? this.book.pageCount;
    for (let p = fromPage + 1; p < end; p++) {
      if (!pageAllowed(this.book, p)) continue;
      const k = this.contents.get(p);
      chars += k ? k.text.length : avg;
    }
    return chars;
  }
}

// Speakers in the character voice to use before the phone has sorted them into higher and lower voices.
const DEFAULT_CAST = [3, 21, 40, 77, 102, 160, 231, 305, 388, 450, 512, 600, 680, 777, 850];
// Apple's voices, by name: for giving women and men in a book voices that fit.
const APPLE_FEMALE = /samantha|karen|moira|tessa|fiona|victoria|allison|ava|susan|zoe|nicky|serena|kate|veena|siri.*(female|voice [24])|joelle|kathy|princess/i;
const APPLE_MALE = /daniel|alex|fred|rishi|aaron|tom|oliver|arthur|gordon|lee|evan|nathan|ralph|reed|rocko|grandpa|junior|siri.*(male|voice [13])/i;

/** Mono samples at another sample rate (for two voices that differ). */
function resample(pcm, from, to) {
  const n = Math.round(pcm.length * to / from);
  const out = new Float32Array(n);
  const k = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * k, j = Math.floor(x), f = x - j;
    out[i] = (pcm[j] ?? 0) * (1 - f) + (pcm[j + 1] ?? pcm[j] ?? 0) * f;
  }
  return out;
}
