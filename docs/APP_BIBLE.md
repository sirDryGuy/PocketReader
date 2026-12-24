# Pocket Reader: the app bible

Everything a future session needs to pick up this project without re-reading the whole codebase or
the chat history. Written at version 2.0.0 (December 2026). Keep it current: when you ship a release
or learn something the hard way, update the relevant section here.

Contents
1. What this is, and who it's for
2. How to work with the owner
3. Where things live (hosting, CI, branches)
4. The session's environment (network, GitHub, limits)
5. Release checklist (do every step, every time)
6. Architecture
7. Data model (IndexedDB, book object, settings, localStorage)
8. The reading engine (player.js) in depth
9. Screens and UI patterns (app.js)
10. Feature map: what each feature is and where it lives
11. iPhone and browser gotchas (lessons learned)
12. Testing
13. Version history
14. Known limits, unverified parts, open threads
15. The native iPhone app (dormant)

---

## 1. What this is, and who it's for

**Pocket Reader** turns books into listening on an iPhone: open a PDF, EPUB or text file, scan
paper pages with the camera, grab a free classic or a web article, and it reads aloud, keeping on
with the screen locked, like an audiobook.

- **Live app:** https://sirdryguy.github.io/PocketReader/ (a PWA the owner adds to their iPhone Home Screen).
- **Repo:** `sirDryGuy/PocketReader` (GitHub). The web app is in `web/`. There is also an older native
  SwiftUI app in `PocketReader/` that is no longer developed (section 15).
- **Why a web app:** the owner couldn't sideload the native app (Sideloadly failed; free Apple IDs
  have a 7-day limit). So on day one (2026-12-02) we switched to a web version on GitHub Pages.
- **The core trick:** Safari's built-in speech stops when the screen locks. So the app runs a
  neural voice (Piper, via ONNX Runtime in a worker) *on the phone*, turns text into MP3 audio a few
  pages ahead, and plays it through an ordinary `<audio>` element. iOS treats that as media, so it
  keeps going locked, with lock-screen and headphone controls.
- Everything runs on the phone. No server of our own. Books, audio and settings live in the
  browser's storage (IndexedDB and localStorage).

## 2. How to work with the owner

- **Not a developer.** Uses an iPhone and (for the native app) a Windows PC. Talks in short, plain
  requests, sometimes with typos ("merger" = merged). Explain in plain words, no jargon, no code in
  replies unless asked. Tell them what changed on *their phone* and how to get it ("tap Update").
- **Typical request shapes:**
  - "Suggest/Recommend 10 new features" → give a numbered list of 10, most useful first, each with
    a one-paragraph explanation. They almost always answer "Build all / add them all".
  - "Add them all and merge" / "merge when done" → build, test, release, PR, merge, verify publish.
  - Bug reports from real use ("error message about memory", "pause button jumps to the top left").
- **Merging:** for nearly every release they said "merge" or "merge when done". When a request
  *doesn't* say it (as with 2.0.0), the past rule has been: finish, open the PR, and ask in one line
  whether to merge. Never merge without the go-ahead for that request.
- **Always say the version number** at the end ("Version 1.8.0 is merged and live").
- **Their design preferences (hard rules):**
  - **No emojis as buttons.** Everything uses the one line-icon set (`web/js/icons.js`), one
    ordered, unified look across screens.
  - **No spinners.** Anything that loads shows a bar that fills and says roughly how long is left
    (2.0.0 request: "the spinning shape doesn't tell people how much longer they have to wait").
  - **Estimates everywhere:** how long audio will take to make, download sizes, time left in the
    book (and it must follow speed training's speed-up).
  - The audio-ready ring at the top right of a book is modelled on the Claude mobile app's
    token-usage ring (their request).
  - Full customizability when they love a feature (speed training: choose start speed, end speed,
    over how long).
- **What they test on:** a real iPhone with AirPods. They can't see our test browser, so report
  what you verified and what only they can check (locked-screen audio, AirPods, camera, share sheet).
- **Favourite features:** speed training ("the best"), background music, AirPods pause/resume.

## 3. Where things live (hosting, CI, branches)

- **Hosting:** GitHub Pages, source = GitHub Actions. `.github/workflows/pages.yml` ("Publish web
  app") runs on pushes to `main` that touch `web/**`, `tests/**` or the workflows. It first calls
  `.github/workflows/tests.yml` (the CI tests); **if a test fails, nothing is published**. Then it
  uploads `web/` as the Pages artifact.
- **Tests workflow** (`tests.yml`, "Tests") also runs on pull requests and on pushes to other branches.
- **Native build** (`build.yml`, "Build iPhone app") runs on pushes to `main` that *don't* touch
  `web/**`; it builds an unsigned `.ipa` on macOS and attaches it to a Release. Irrelevant to the web app.
- **Working branch:** `claude/pdf-reader-page-scanning-6hrit7`. After each merge, reset it to
  `origin/main` (`git fetch origin main && git checkout -B claude/pdf-reader-page-scanning-6hrit7 origin/main && git push --force-with-lease`).
- **Pages publish flakiness:** the deploy step has failed with GitHub-side errors several times and
  succeeded on re-run. Re-run with
  `gh api -X POST repos/sirDryGuy/PocketReader/actions/workflows/pages.yml/dispatches -f ref=main`.
- **PR #16 ("Run tests before every publish")** was merged by someone else (not in our sessions). It
  added `tests/` and made publishing depend on them.

## 4. The session's environment

- **GitHub:** only `gh api` (REST) works. No `gh pr`, no GraphQL.
  - Create a PR: `gh api repos/sirDryGuy/PocketReader/pulls -f title=… -f head=claude/pdf-reader-page-scanning-6hrit7 -f base=main -F body=@file.md`
  - Merge: `gh api -X PUT repos/sirDryGuy/PocketReader/pulls/N/merge -f merge_method=merge`
  - Watch runs: `gh api "repos/sirDryGuy/PocketReader/actions/runs?head_sha=$SHA" --jq '.workflow_runs[] | "\(.name):\(.status):\(.conclusion)"'`
  - Check what's live: `gh api repos/sirDryGuy/PocketReader/contents/web/js/version.js?ref=main --jq .content | base64 -d`
- **github.io is not reachable from the container.** Verify a publish through the Actions run and
  the contents API, never by loading the site.
- **Network allowlist** (a personal "PocketReader" environment was set up in Dec 2026): the usual
  package registries plus `gutendex.com`, `www.gutenberg.org`, `gutenberg.org`,
  `api.dictionaryapi.dev`, `en.wiktionary.org`, `huggingface.co`, `archive.org`, `standardebooks.org`.
  - **Hugging Face's large-file CDN (`*.cdn.hf.co`) is blocked**, so real Piper voice models can't
    be downloaded here. Small JSON configs work. Tests stand in a local voice (section 12). Don't
    ask the owner to widen access for this.
  - MyMemory, rss2json and most websites are blocked here; tests mock them.
- **Chromium + Playwright 1.63 are pre-installed** (`require('playwright')` works anywhere). Don't
  run `playwright install`.
- **Containers are ephemeral.** Anything only in `/tmp` (like the local end-to-end tests) is lost
  between sessions unless it's committed.
- **Commit rules:** end messages with the session's attribution lines; never put model names in
  commits or PRs; keep the owner's email private. Never commit `web/test` or `web/books-test` if you
  recreate them (they were symlinks to `/tmp` test assets, excluded via `.git/info/exclude`).

## 5. Release checklist

Every release, in this order:

1. **Version:** bump `APP_VERSION` and write `APP_NOTES` (one plain paragraph of what's new) in
   `web/js/version.js`. The app reads this file from the website to offer updates, and shows the
   notes after updating.
2. **Service worker:** bump `VERSION` in `web/sw.js` (`'v17'` at 2.0.0) and add **every new
   `web/js/*.js` file to `SHELL`**. Two reasons: offline use, and `update.js` reads the `SHELL`
   list out of `sw.js` to know which files to download fresh. `tests/files.test.mjs` fails if a
   `js/*.js` file is missing from `SHELL`. Files under `vendor/` are cached on first use and don't
   need listing.
3. **README.md:** add the feature to "What it does", new modules to the "Files (web)" table, new
   checks to the "Tests" list.
4. **Tests:** add CI tests in `tests/` for new features where possible (section 12). Run
   `cd tests && npm ci && npm test` (all must pass).
5. Commit, push the branch, open the PR (body: what changed in plain words, what was tested, what
   couldn't be checked; ends with the required attribution footer).
6. Merge only with the owner's go-ahead. Then watch "Publish web app" for the merge commit; re-run
   on GitHub-side failure. Confirm `main`'s `version.js` shows the new number.
7. Reset the working branch to `origin/main`.
8. Tell the owner the version number and how to get it (the in-app **Update** banner, or
   library **⋯ › Check for updates**).

Versioning: minor bump (1.x.0) for feature batches, patch for fixes, 2.0.0 for the big 10-feature +
loading-bars release.

## 6. Architecture

Vanilla JavaScript ES modules, no build step, no framework. `web/index.html` loads
`js/app.js` as a module. All third-party code is vendored in `web/vendor/` (the app never depends on
a CDN; voices are the only big download, from Hugging Face). `vendor/anthropic/sdk.mjs` is
`@anthropic-ai/sdk` 1.25.0 bundled into one ES module with esbuild
(`export { default } from '@anthropic-ai/sdk'` → `esbuild --bundle --format=esm --platform=browser --minify`, ~425 KB);
rebuild the same way to update it.

| File | Role |
| --- | --- |
| `index.html` | All screens as `<section class="screen">`: `library`, `store`, `reader`, `chapters`, `download`, `scanner`, `editor`, `stats`, `car`. Plus `#sheet` (bottom sheet), `#busy` (waiting box with bar), `#toast`. |
| `css/app.css` | One stylesheet. Colour tokens on `:root` (`--bg --surface --text --muted --line --accent --accent-soft --hl --mark --shadow --font-size`), dark mode, reading themes via `data-theme` (`light`, `sepia`, `dark`, `black`). |
| `js/app.js` (~4,400 lines) | All screens and menus. Owns the `Reader`, `Music` and `Ambient` instances (exposed as `window.pocketReader`, `window.pocketMusic`, `window.pocketAmbient` for debugging and tests). |
| `js/player.js` (~2,000 lines) | `Reader` class: the reading engine (section 8). |
| `js/tts-worker.js` | Piper voice in a Web Worker: ONNX Runtime (wasm) + espeak-ng phonemizer. Messages: `load`, `speak {text, speed, speaker}` → `audio {pcm, sampleRate}`. Voice files are cached in Cache Storage `pocketreader-voices-v1`. The phonemizer is recreated every 3,000 characters / 30 uses (memory leak fix, 1.5.1). |
| `js/voice-engine.js` | `TTSWorker` wrapper (`load(voice)`, `speak(text, speed=1, speaker=0)`), `Mp3Stream` (MP3 encoding in `encode-worker.js`, lamejs), `settings()` / `saveSettings()`, WAV helpers, `fmtTime`. |
| `js/voices.js` | `BUILT_IN_VOICES` (Piper voices: 11 English, 13 in es/fr/de/it/pt/nl), `CAST_VOICE` (`en_US-libritts_r-medium`, 904 speakers, ~79 MB), `SYSTEM_VOICE = 'system'` (the iPhone voice), `DEFAULT_VOICE = 'en_US-lessac-medium'`. |
| `js/books.js`, `js/db.js` | Library (add PDF/scan/text, page text with cache and OCR fallback, covers, welcome book) and the IndexedDB wrapper. |
| `js/text.js` | Reading order for OCR/PDF lines (two columns), paragraph assembly, sentence splitting (`pageContent`), `speakable()` (pronunciation fixes + textbook mode), dialogue detection (`dialogueParts`), clutter removal. |
| `js/pdfdoc.js`, `js/ocr.js`, `js/imaging.js` | pdf.js text/rendering (drops running headers/footers repeated on nearby pages); Tesseract OCR with progress; page detection, perspective straightening, shadow cleanup. |
| `js/chapters.js`, `js/matter.js` | Chapters from PDF outline or headings; front/back matter (cover, contents, index…) so books start at chapter 1. |
| `js/ebooks.js`, `js/store.js` | EPUB / Gutenberg text / article / pasted text → sections → pages (~2,400 chars each). Free books from Standard Ebooks and Gutenberg via archive.org. |
| `js/export.js`, `js/audiobook.js` | Downloads: MP4 video with highlighted text (WebCodecs, or real-time recording fallback), MP3, M4B/MP3 audiobooks with chapters. |
| `js/music.js`, `js/music-gen.js`, `js/ambient.js` | Background music composed on the phone (lofi/jazz/study) and ambient loops (rain/ocean/café/fireplace), each on its own `<audio>`. |
| `js/training.js` | Speed training maths (speed along a curve over listening minutes or days; time left along the curve). |
| `js/characters.js` | Name finding, `guessGenders`, `attributeSpeakers` (who says each quote), `pitchOf` (voice pitch). |
| `js/translate.js` | Translation: Chrome's on-device Translator (only if `'available'`, with timeouts) or MyMemory with a daily allowance. `translatePage` caches per page. |
| `js/textbook.js` | Maths/tables/code read as words. |
| `js/review.js` | Spaced repetition for highlights. |
| `js/feeds.js` | RSS/Atom/JSON Feed parsing, feed discovery, rss2json relay fallback. |
| `js/handoff.js` | Hand-off payload → deflate → base64url link → QR (vendor `qr/qrcode.mjs`), scanning (vendor `qr/jsqr.mjs`). |
| `js/claude.js` | Claude recaps/summaries (2.1.0): key in `pr-claude-key`, `buildRequest`, `summarize` (streaming), `costOf`/`money`, `explain` (readable errors), `fitText`, `tidy`. Lazy-loads `vendor/anthropic/sdk.mjs`. |
| `js/lookup.js`, `js/stats.js`, `js/backup.js`, `js/quote.js`, `js/language.js`, `js/audio-tweaks.js`, `js/icons.js`, `js/update.js`, `js/version.js` | Word lookup, listening stats, zip backup, quote cards, language detection, voice boost/silence trim/chime, icons, in-app update, version. |
| `sw.js` | Service worker. App files: network first with `cache: 'no-cache'` (so updates are never hidden), cache fallback offline. `vendor/`: cache first. `no-store` requests (update checks) bypass it. |

## 7. Data model

### IndexedDB (`pocketreader`, version 3), via `db.js`
| Store | Key | Value |
| --- | --- | --- |
| `books` | `book.id` (in-line) | the book object (below) |
| `files` | bookId | the PDF/EPUB Blob |
| `images` | `${bookId}:${page}` | scanned page JPEG |
| `texts` | `${bookId}:${page}` | page text (cache; OCR results). `…:orig` = original before "Fix the text". `…:tr:${lang}` = translations (array per sentence). |
| `audio` | `${voices}:${bookId}:${page}` or `…:${from}` | `{blob (MP3), from, to, starts[], ends[], duration, created}` |
| `downloads` | id | finished downloads |
| `music` | `${style}:${level}:${seed}` | generated songs |

The `voices` part of an audio key (`Reader.audioKey`): `voiceId`, or `voiceId+dialogueVoiceId` with a
second voice, plus `~${cast.v}` with character voices, plus `~tr-${to}-${order}` when a translation
is spoken. **Anything that changes the sound must change the key or clear the audio**, or old audio
plays. (Listening options clear all audio instead: `listeningMenu` compares before/after.)

### The book object (fields in use)
Core: `id, title, author, kind ('pdf'|'scan'|'text'), pageCount, created, opened, page, sentence,
lang, from ('feed'|store…), url, sourceId, noCover`.
Reading: `rate, voiceId, dialogueVoice, stopAfterPage, selected (chapter indexes or null), chapters
[{title, page}], chaptersFrom, chaptersChecked, matter {start, end, on}, matterChecked, fixed
[pages], jumps [{page, sentence, at}], pausedAt/pausedPage/pausedSentence (smart rewind), preparing
{audio, at} (resume "Get ready"), sleepStop {at, started, points} (dozed-off menu), finished, shelf
('reading'|'want'|'finished'), collection, seriesNo`.
Marks: `marks [{id, page, sentence, text, highlight, bookmark, note, created, review {step, due, seen}}]`.
People: `names [{name, count, first…}], namesPages`.
Claude (2.1.0): `claude {[key]: {text, cost, at, upto}}`, key `recap` or `ch:${page}:${title}`;
`upto` = `"page:sentence"` for a recap or a chapter heard partway (reused only from that exact place),
null for a whole chapter.
2.0 features: `snap` (Snap and listen book), `kids, kidsSize, kidsSleep`, `bilingual {on, to, order
'after'|'before', speak}`, `cast {on, v, gender {name: 'f'|'m'}, people {name: sid}, other, sys
{name: voiceURI}}`, `langAsked`, `quizzed`.

### `pr-settings` (localStorage JSON; `settings()`/`saveSettings()` in voice-engine.js, `settingsNow()` in app.js)
`voice, voices {lang: id}, rate, systemVoiceURI, cps (measured chars/sec), renderSpeed (measured
audio-sec made per sec), bridge (iPhone voice while audio is made; default on), voiceBoost,
shortPauses, chapterChime, skipClutter, textbook ('auto'|'on'|'off'), bedtime ('off'|'evening'|'on'),
bedtimeSleep, smartRewind, wordHighlight, skipMode ('time'|'sentence'|'chapter'|'bookmark'),
sleepShake, sleepClock, timeLabel ('left'|'clock'|'chapter'|'finish'), recap, review, goals,
train/trainProgress (speed training), musicStyle, musicLevel, ambientSound, ambientLevel,
pronounce (pronunciation fixes), translateTo, translateEmail, castPools {f: [sid], m: [sid]},
feeds [{url, title, seen[], last, error}], pendingHandoffs [], epoch, repeat`.

### Other localStorage keys
`pr-look` (theme/font/size/spacing), `pr-lib` (shelf/sort), `pr-queue` (Up next), `pr-last-book`
(reopen on launch), `pr-words` (word list), `pr-stats`, `pr-welcomed`, `pr-seen-version`,
`pr-music-seeds`, `pr-music-recent`, `pr-translate-use`, `pr-dl-split`, `pr-font`,
`pr-claude-key` (the person's Claude API key; never in backups or hand-off), `pr-claude-spent` ({dollars, count}).
Backups (`backup.js`) include all `pr-*` keys except `pr-(last-book|seen-version|music-seeds|music-recent|stats|claude-key)` (stats are merged).

## 8. The reading engine (`player.js`, class `Reader`)

Events it emits (app.js listens): `change` (re-render), `page`, `ready` (ready-ahead changed),
`progress`, `finished`, `jumped`, `loop`, `slept`, `bedtime`, `interrupted`, `remote-play`,
`remote-bookmark`, `trained`, `train-restart`, `rewound`, `prepared`, `prepare-resumed`, `tick`.

**Modes:** `mode()` is `'system'` (iPhone voice, `speechSynthesis`) or `'neural'` (Piper → MP3).

**Position & cancellation:** `page`, `sentence`. `this.gen` increments on every jump; async work
checks `gen !== this.gen` and bails. `playGen` stops old audio events moving the place back.

**Segments:** a segment is a piece of one page's audio from sentence `from` to `to`, with
`starts[]`/`ends[]` (seconds) per sentence. In memory: `this.segments` (`${page}:${from}` → seg with
object URL); stored info cached in `this.meta`. `findSegment(page, sentence, playable)` looks in
memory then IndexedDB. `preloadAfter` loads the next two and frees far ones.

**Making audio — `pump()` loop:** one at a time (`pumping`/`pumpAgain`). Keeps
`AHEAD_PLAYING` (20 min × fastest upcoming rate) of audio ready while playing, or
`prepareTarget`/`buildTarget`. Each pass: `readyAhead()` finds the first gap; `render(page, from,
limit, gen)` makes audio from there to the end of the page (or ~`limit` chars when short of time:
160 chars when the listener is waiting). After 2 engine crashes in a row it shows an error;
otherwise it restarts the worker and carries on.

**`render()`:** per sentence builds parts (dialogue split for a second voice; translation part
before/after for bilingual; chime + chapter title), speaks each with `tts` or `tts2` (`tts2.speak(text,
1, sid)` for character voices), applies trim/boost, pushes PCM into `Mp3Stream`, adds pauses
(0.12 s sentence, 0.45 s paragraph, 0.6 s page; ×0.45 with shorter pauses). It tracks `this.job
{chars, done, cur, tCur}` for the progress ring, measures `charsPerSecond` and `renderSpeed`, stores
the MP3 under `audioKey`, and starts playback if the listener was waiting for exactly this.

**Playback:** `startAt` → `playSegment` (sets `src`, seeks to the sentence start; Safari can't seek
before `loadedmetadata`, hence `pendingSeek`). `onTime` moves the sentence by `starts[]`, saves
position every sentence. `onEnded` goes to `nextPos` (skips empty pages and unpicked chapters),
handles stop-after-page/chapter, repeat loops, sleep stop.

**Bridge (1.9.0):** when audio isn't ready, `startBridge` reads the current sentence with the iPhone
voice; after each sentence `afterBridgeSentence` checks whether natural audio for the next sentence
exists and hands over. Stops when the page is hidden (iOS kills speech when locked). A watchdog
timer moves on if `onend` never fires. Setting `bridge: false` turns it off.

**Keep-alive (1.9.0):** "Get ready to listen" / "Build up" play a near-silent looping WAV on a second
`<audio>` so iOS keeps the app running when locked or switched away; lock screen shows "Getting
ready to listen · 40%"; a chime plays when done. `book.preparing` resumes it on next open.

**Progress (2.0.0):** `waitProgress()` → `{f, left, what}` where `what` is `voice` (download = 0–85%,
setup estimated 85–99%), `page` (OCR via `ocrProgress`), `build`, `audio` (from `this.job` at
`speedOfMaking() × charsPerSecond` chars/sec), `prepare`. `loadProgress(f, t0)` estimates time left
from elapsed time.

**Other parts:** speed (`setRate`, `playRate()` = training rate × bedtime 0.9 × repeat factor),
speed training (`trainStep` every second counts listening time), smart rewind (`rewindAmount`: 0/1/2/3/5
sentences by pause length), sleep timer (minutes, page end, chapter end, at a clock time; fades last
30 s where volume works; stops at a sentence end; `sleepLog` for "dozed off"), repeat (`loop`), fix
text (`replacePageText` remakes one page), Media Session (`setupMediaSession`: either 15-s seek or
track buttons, never both; AirPods out = `pause`, in = `play`), estimates (`secondsLeft`,
`chapterSecondsLeft`, `charsLeft`, `headStartPlan` for "build up first"), pruning audio (keeps only
the two most recently opened books, deletes pages more than 2 behind).

**Character voices:** `castOn()` (English, names known, not bilingual) → `CAST_VOICE` as `tts2`;
`speakersOnly(page)` runs `attributeSpeakers` with a carry-over between pages; `castSid(name)` picks
the speaker id (assigned, or hashed from the f/m pools, else `DEFAULT_CAST`). iPhone mode:
`castSystemVoice(name)` gives the top 16 names distinct Apple voices by gender regex, pitch-shifting
repeats; `cast.sys` overrides.

**Bilingual:** `bilingualVoice()` = the target language's Piper voice as `tts2`;
`translationsFor(page)` caches per page; iPhone mode adds a target-language utterance in
`systemParts`.

## 9. Screens and UI patterns (`app.js`)

- **Helpers:** `$` (querySelector), `el(tag, attrs, ...kids)` (attrs starting `on` become listeners),
  `show(id)` (switch screen), `sheet({title, text, body, items, input, …})` → Promise of the chosen
  `value` (null items are skipped, so menus write `cond ? {...} : null`), `segRow(body, label,
  options, current, pick)` (segmented control in sheets), `notice(msg, ms)` (small banner),
  `toast(msg)`, `busy(text, f, expect)` / `busy(null)` (waiting box), `estimateBar(expect)` (inline
  bar), `icon(name)` / `iconEl` / `hydrateIcons`.
- **`busy()` rules:** pass `f` (0–1) when progress is known; otherwise pass `expect` (typical seconds)
  and the bar estimates (`0.92·(1−e^(−1.6t/expect))`) with "About N s left" → "Almost done…" →
  "Taking longer than usual…". A new job starts when the text changes after digits are stripped;
  within a job the bar never goes backwards.
- **Reader rendering:** `renderReader(forcePage)` (text, labels, timeline, buttons),
  `renderPageText()` (sentences as `span.s[data-i]`, marks, translations), `highlight()`,
  word-by-word loop, `renderProgress()` (ring on `#play-btn`/`#car-play` via classes `making known`
  and CSS var `--p`; `#status-bar`), `renderStatus()` (status text + " · about X left"),
  `renderAudioRing()` (top-right ready ring), `renderTicks()` (chapter marks on the timeline).
- **Startup (`start()`):** persist storage, `ensureWelcome()`, `renderLibrary()`, handle launch URLs
  (`addFromLaunch`: `?handoff=`, `?add=`), else reopen `pr-last-book`; register `sw.js`; show
  "Updated to…" toast; `autoCheckUpdate` after 3 s (then hourly).
- **Menus:** library `⋯` (`#lib-menu-btn`), reader `⋯` (`#reader-menu-btn`), book long-press /
  `bookMenu`, sentence long-press `sentenceMenu`, voice menu `voiceMenu`, etc. Menu items are matched
  by label text in tests, so renaming a label can break tests.
- **The "busy" class collision (1.4.2 bug):** the play button once used class `busy`, which is also
  the full-screen waiting box's style; it flew to the top-left. Use distinct class names (`making`).

## 10. Feature map

| Feature (version) | Where | Notes |
| --- | --- | --- |
| Open PDF/EPUB/text, scan pages (1.0) | `books.js`, `imaging.js`, `ocr.js`, scanner/editor screens | Scans: corners draggable, rotate, reorder. |
| Locked-screen neural audio, Get ready to listen (1.0) | `player.js` | ~60 MB voice download once. |
| Chapters, pick chapters (1.1) | `chapters.js`, `#chapters` screen | Outline or headings; manual add/rename. |
| Build up for fast listening, estimates (1.1) | `headStartPlan`, `onPlayTap` | Asks "Build up audio first?" when listening faster than the phone makes audio. |
| Downloads: video/MP3, per-chapter files (1.1–1.3) | `export.js`, `#download` | Video: 720×1280 H.264+AAC; share sheet "Save Video". |
| Version in corner (1.2.1), bug fixes (1.2.2) | `version.js` | |
| Skip PDF running headers (1.3.0) | `pdfdoc.js` | e.g. "Free eBooks at Planet eBook.com". |
| Pick up where you left off (1.3.1) | `pr-last-book`, save every sentence | |
| Background music (1.4.0) | `music.js`, `music-gen.js` | Composed on the phone; volume baked in (iOS can't set volume); turns itself off if the phone pauses the voice. |
| In-app update (1.4.0) | `update.js` | Reads `version.js` + `SHELL` from the site. |
| 1.5.0 batch | | Bookmarks/highlights/notes, look up a word, free books store, stats, car mode + skip modes, voice per book + preview, pronunciation fixes, EPUB + articles, backup/restore, sleep timer upgrades (shake, dozed-off). |
| Memory fix, chapter ticks (1.5.1) | `tts-worker.js` phonemizer refresh | The espeak phonemizer leaked fixed memory; recreate every 3,000 chars. |
| Audio-ready ring (1.5.2) | `renderAudioRing` | Full = 20 min, or the Get-ready target, or to the end. |
| 1.6.0 batch | | Search in book, dialogue in a second voice, smart rewind, word-by-word highlight, Up next queue, other languages (+ detection), covers and shelves, themes/fonts (OpenDyslexic) + focus mode, collections, background sounds. |
| 1.7.0 batch | | AirPods pause/resume (Media Session), undo a jump, quote cards, word list + quiz, skip the clutter, chapter titles chime, bedtime mode, voice boost, shorter pauses, people and places, Markdown export of marks. |
| 1.8.0 batch | `training.js`, `audiobook.js`, `matter.js` | Speed training (fully customizable), audiobook M4B/MP3 chapters, fix the text, real start/end, repeat passage, translate a sentence, hands-free bookmark, voice notes, reading goals, send to Pocket Reader (`?add=`, clipboard). |
| 1.9.0 | `player.js` bridge + keep-alive | iPhone voice reads while audio is made; Get ready keeps going in background; iPhone voice first in list. |
| 2.0.0 loading bars | `busy`, `estimateBar`, `waitProgress`, `renderProgress` | Every wait shows a bar + time left. |
| Snap and listen | `startSnap`, `#snap-photo` handler, `#snap-next` | Straighten → clean → OCR → `addScan`/`addScanPage` → open → play. `book.snap`. |
| Learn a language | `bilingualMenu`, `translate.js`, player bilingual parts | MyMemory 5,000 chars/day free, 50,000 with email (`translateEmail`). Cache in `texts` `:tr:lang`. |
| A voice for each character | `castMenu`, `castPeople`, `sortCastVoices`, `assignCast`, `characters.js` | Phone samples 30 speakers' pitch (≥165 Hz f, ≤150 Hz m) once → `castPools`. |
| Daily highlight review | `review.js`, `renderReviewCard`, `reviewHighlights` | Steps 1,3,7,16,35,90,180 days; 5/day. |
| Story so far | `storySoFar`, `recapParts` | After >3 days away; not for finished or snap books. |
| Feeds | `feeds.js`, `feedsMenu`, `checkFeeds`, `feedBook` | Hourly while open; summary-only posts fetch the full article; new posts → Up next. |
| Read-along for kids | `applyKids`, `kidsSay`, `kidsMenu` | Word sizes big/bigger/huge, auto sleep timer (default 20 min). |
| Finish times | `timeLeftLabel`, `TIME_MODES`, `setSleepAt` | Tap time left to cycle; sleep "At a time…". |
| Textbook mode | `textbook.js`, `text.js speakable` | Auto (maths symbols only) / On (also ^ powers, fractions, tables, code) / Off. |
| Hand off | `handoff.js`, `handoffMenu`, `scanHandoff`, `receiveHandoff`, `placeHandoff` | Payload `{v:1,t,a,n,p,s,r,src{k:'se'|'ia'|'url',id},m:[[page,sentence,flags,note]]}`; unknown own files wait in `pendingHandoffs`. |
| Claude recaps and chapter summaries (2.1.0) | `claude.js`; app.js `claudeReady`, `claudePasteKey`, `claudeSettings`, `claudeMenu`, `getSummary`, `claudeSummary`, `claudeAllChapters`, `bookText`, `speakAloud` | Reader menu "Summaries from Claude…", chapter menu "Summary from Claude", Story so far "Ask Claude for a recap", library "Claude…". Model `claude-haiku-5-5` (owner's choice), effort low, streaming. Only text up to the current sentence is sent; text over `MAX_CHARS` (360k chars, ~90k tokens, keeps the cheaper under-100k-token price) keeps the most recent part plus saved earlier chapter summaries. |

## 11. iPhone and browser gotchas (lessons learned)

- **Audio must be unlocked from a tap.** `unlockAudio()` plays a silent WAV during the tap;
  music/ambient have `unlock()` too. Snap-and-listen speaks an empty utterance during the tap so
  speech can start later.
- **iOS stops `speechSynthesis` when the screen locks.** Hence neural MP3 audio for locked
  listening, and the bridge stops on `visibilitychange`.
- **iOS ignores `audio.volume`.** Music and ambient bake volume into the generated audio; the sleep
  fade only works where volume can be set.
- **Safari ignores seeking before `loadedmetadata`**, and reports time 0 meanwhile: don't save that
  as the position (`pendingSeek`).
- **Media Session:** iPhones show either seek (±15 s) or track buttons, so set only one pair. The
  phone's own `pause` (headphones out, call) fires the element's `pause` event: treat as
  interrupted, not user pause. AirPods ear detection sends `pause`/`play` actions.
- **Web apps can't run once swiped away.** Background work only lasts while audio plays
  (keep-alive trick). Resume unfinished work on next open.
- **Home Screen app and Safari tab have separate storage.**
- **Only App Store apps can be share-sheet targets on iOS**, so "Send to Pocket Reader" is
  clipboard-based (**Article or text › Add what I copied**) plus `?add=` links.
- **Share sheet:** send only the file (extra items can hide "Save Video").
- **Memory:** the espeak phonemizer leaks; recreate it periodically. Restart the worker on crash.
- **Chrome's Translator API** can hang on `availability()`/`create()`: only use it when
  `'available'`, with 2 s / 4 s timeouts.
- **Gender guessing:** only he/she/himself/herself (his/hers half) after a name count; "him/her"
  are objects ("Darcy looked at her") and mislead.
- **Tesseract progress steps arrive out of order:** `busy()` keeps the maximum within a stage.
- **Fractions:** "and/or" and "50/50" are not fractions; keep the regex narrow.
- **Welcome book:** the `pr-welcomed` flag is set only after the book is saved (2.0.0 fix; a
  reload mid-way used to lose it).

## 12. Testing

### CI suite (`tests/`, runs on GitHub, blocks publishing)
- `files.test.mjs`: every `js/*.js` in `SHELL` and vice versa, every imported module exists,
  version + notes present.
- `logic.test.mjs` (node unit tests): who says each line, pitch high/low, textbook mode, review spacing.
- `app.test.mjs` (Playwright, iPhone-sized Chromium, `server.mjs` serves `web/`, all outside
  requests blocked by default; a later `context.route` for a host overrides the block):
  opens with no errors; text book and PDF (`fixtures.mjs` `tinyPDF`); iPhone voice reads/pauses/
  keeps place (fake `speechSynthesis` that cancels on each speak); offline after one visit;
  2.0.0 adds: busy bar + time left, Learn a language (routed MyMemory), feeds (routed RSS → Up next),
  hand-off link round trip between two contexts, finish-time labels.
  2.1.0 adds: Claude (a stand-in `api.anthropic.com` via `context.route`: answers the CORS preflight
  by echoing `access-control-request-headers`, checks the key from `Authorization: Bearer`, streams
  SSE events) — wrong key caught, recap/chapter send only what's heard, saved ones reused, key not
  in backups. `logic.test.mjs` checks `buildRequest`, costs, `fitText`, `tidy`.
- Run locally: `cd tests && npm ci && npm test` (in this container Playwright is preinstalled).
- Tip: set settings only after the library has loaded (`openLibrary` first), then reload; and match
  sheet items exactly (e.g. `/^\s*Start\s*$/`) because the previous menu may still be on screen.

### Local end-to-end tests (not in the repo)
Earlier sessions kept ~60 longer Playwright scripts in `/tmp/claude-0/e2e` (`runall.sh` ran f20p,
f20a–c, f19, f18a–c, f17a–b, f16a–b, feat, ring, run, ch, build, dl, split, bugs, resume, foot,
music-e2e, music-guard, music2, upd, upd2). They're gone with the container. Their approach, if you
need to recreate one:
- Serve `web/` with `python3 -m http.server 8765`; for update tests, a copy in `e2e/site` on 8766
  with `version.js` rewritten.
- Route `https://huggingface.co/**` to a local Piper voice (`.onnx` + `.onnx.json`) so the real
  neural pipeline runs. Earlier sessions used `en_US-joe-medium` saved locally; it's gone now, and
  Hugging Face's large-file CDN is blocked here, so without a copy of a voice the neural-voice
  tests can't run (the iPhone-voice and UI tests still can).
- Fake `speechSynthesis` that **queues** utterances and logs `{text, voice, lang, pitch}`, with a
  few named voices (Samantha, Daniel, Karen, Fred, Moira, Monica es-ES).
- Route MyMemory and feed URLs with canned responses; fake camera via Chromium
  `--use-file-for-fake-video-capture` with a `.y4m` of a QR code.

### Never verified on a real device (ask the owner)
Locked-screen playback quality, AirPods behaviour, iPhone camera (scan, snap, QR), share sheet
saving, real LibriTTS-R character voice download and the f/m pool sorting, live MyMemory, rss2json,
on-device translation, a real Claude API key end to end (CORS from github.io, real costs, real
error texts for no credit / organization-scoped keys).

## 13. Version history

| Version | PR | Date | Highlights |
| --- | --- | --- | --- |
| (no number yet) | #1 | 2026-12-02 | Web version: scan, PDFs, locked-screen neural audio |
| (no number yet) | #2 | 12-02 | Chapters, unified icons, build-up, downloads |
| 1.2.1 | #3 | 12-02 | Version in corner |
| 1.2.2 | #4 | 12-02 | 7 bug fixes |
| 1.3.0 | #5 | 12-04 | Per-chapter download files; skip PDF running headers |
| 1.3.1 | (with #6) | 12-04 | Save place every sentence, reopen last book |
| 1.4.0 | #6 | 12-04 | Background music, in-app update |
| 1.4.1 | #7 | 12-04 | Music fixes |
| 1.4.2 | #8 | 12-04 | Play button jumping to top-left fixed |
| 1.5.0 | #9 | 12-06 | 10 features (bookmarks, lookup, store, stats, car mode, …) |
| 1.5.1 | #10 | 12-06 | Memory error fix, chapter marks |
| 1.5.2 | #11 | 12-06 | Audio-ready ring |
| 1.6.0 | #12 | 12-06 | 10 features (search, dialogue voice, smart rewind, …) |
| 1.7.0 | #13 | 12-07 | AirPods + 10 features |
| 1.8.0 | #14 | 12-07 | Speed training + 9 features |
| 1.9.0 | #15 | 12-07 | iPhone voice bridge, background get-ready |
| — | #16 | 12-13 | CI tests gate publishing (merged by someone else) |
| 2.0.0 | #17 | 12-19 | Loading bars + 10 features |
| 2.1.0 | (not merged yet) | 12-24 | Claude recaps and chapter summaries (own API key) |

## 14. Known limits, unverified parts, open threads

- **Claude sign-in:** the owner asked for "log in with your Claude subscription". Anthropic's terms
  don't allow third-party apps to offer Claude.ai login or use Free/Pro/Max credentials
  (code.claude.com/docs/en/legal-and-compliance, "Authentication and credential use"), so 2.1.0 uses
  the person's own API key instead. Don't build a subscription login.
- Character voices with natural voices were only tested with a single-speaker stand-in; the real
  904-speaker model and pitch sorting are unverified. Character voices with natural voices are
  English-only (any language with the iPhone voice).
- MyMemory's free allowance is small (about 3 pages a day without an email).
- Some feeds only work through rss2json (third-party relay).
- Hand-off of your own files needs the same file on the other device; free books/articles download.
- OCR is Tesseract in the browser: slow on long scanned books. Chapters in scanned PDFs are only
  found on pages already recognized.
- Audio storage is pruned to the two most recently opened books.
- Ideas suggested but not built yet: none outstanding (every suggested batch was built). The owner
  usually asks for a fresh list of 10.

## 15. The native iPhone app (dormant)

`PocketReader/*.swift` + `project.yml` (XcodeGen): a SwiftUI app using PDFKit, VisionKit, Vision,
AVFoundation (speech), NaturalLanguage. Built unsigned by `build.yml` on pushes to `main` outside
`web/`, released as `PocketReader.ipa` for Sideloadly. The owner couldn't install it, so all work
since 2026-12-02 has gone into the web app. Don't change it unless asked.
