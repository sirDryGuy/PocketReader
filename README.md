# Pocket Reader

Scan book pages or open PDFs, and listen to them on your iPhone, with the screen locked, like music.

There are two versions in this repo:

- **Web app** (`web/`). You open it in Safari and add it to your Home Screen. There's nothing to sideload and no 7-day limit. This is the easy one.
- **Native iPhone app** (`PocketReader/`). It needs sideloading. See further down.

## Web app

Address: **https://sirdryguy.github.io/PocketReader/**

### Turning it on (one time)

1. Merge this branch into `main`.
2. On GitHub, open the repo's **Settings › Pages**. Under **Build and deployment › Source**, choose **GitHub Actions**.
3. Every push to `main` that changes `web/` now publishes the site (`.github/workflows/pages.yml`). The first run takes a minute or two. You can watch it under the **Actions** tab.

### Putting it on your iPhone

1. Open the address above in **Safari**.
2. Tap the **Share** button, then **Add to Home Screen**.
3. Open Pocket Reader from the Home Screen icon. It runs full screen and works offline after the first use.

### Updating

The app checks for a new version when you open it (and about once an hour while it's open). When there is one, an **Update available** banner shows at the top of the library. Tap it, then **Update now**: the new version downloads, the app restarts, and it says what's new. Your books, audio, music and reading places are kept. You can also check yourself under **⋯ › Check for updates** in the library. The version you have is shown in the library's bottom corner.

A new version reaches the app once it's merged into `main` and the publish run has finished. Each release bumps `APP_VERSION` and writes a line about it in `APP_NOTES` (`web/js/version.js`).

### What it does

- **Open file:** pick a PDF, EPUB or plain-text book from Files. If a PDF page has no text layer (a scanned PDF), it's read with OCR. EPUB and Project Gutenberg text books get their chapters from the book itself, and the contents pages, footnote numbers and Gutenberg license text are left out.
- **Free books:** search thousands of public-domain classics and add one with a tap. Books come from [Standard Ebooks](https://standardebooks.org) (carefully edited, listed first) and [Project Gutenberg](https://www.gutenberg.org) through the Internet Archive.
- **Article or text:** paste a link to a web article, or paste any text, and it becomes a book. Most news sites don't let other apps read their pages; then the app explains how to copy the article's text in Safari and paste it instead.
- **Send to Pocket Reader from other apps:** **Article or text › Add what I copied** adds the link or text you copied in any app with one tap. On iPhone this is the quickest way: Apple doesn't let other apps send things straight into a web app on the Home Screen (only App Store apps can be in the share sheet), and a link opened from a Shortcut would open in Safari, whose storage is separate from the Home Screen app's. On Android, the installed app shows up in the share menu. On a computer, a bookmark (from **Send to Pocket Reader from other apps…**) adds the page you're on, and `…/PocketReader/?add=<a link or text>` adds anything.
- **Scan pages:** take photos (or pick them from Photos). It finds the page edges, straightens the page and evens out shadows. You can drag the corners, turn the page, or reorder pages. Then the words are recognized on the phone (Tesseract) and saved as a book.
- **Listening with the screen locked:** a natural neural voice (Piper) runs on the phone. It turns the book into real audio (compressed MP3, so it takes little space) a few pages ahead of you, and that audio plays through the normal media player. So it keeps going with the screen locked, and you get lock-screen and headphone controls (play/pause, skip 15 s).
  - The first time you press play, the voice downloads once (about 60 MB).
  - **No waiting to start:** while the natural voice downloads or makes the first audio (or after a jump to a page with no audio yet), the iPhone voice reads, and the natural voice takes over at the next sentence once its audio is ready. iPhones stop their own voice when the screen locks, so with the screen locked it waits for the natural voice instead. Turn it off in **⋯ › Listening options…** or the voice list.
  - A ring at the top right of a book fills up as audio is made ahead of you (full = 20 minutes of listening, or what **Get ready to listen** asked for, or everything to the end). It pulses while audio is being made; tap it to see how much is ready. The status line shows it too. **⋯ › Get ready to listen** makes 15 minutes to 2 hours of audio in advance. Do this before a walk or a drive.
  - **It keeps going in the background:** lock the screen or switch to another app and it carries on (a near-silent sound keeps the app running, the way reading does with the screen locked). The lock screen shows "Getting ready to listen · 40%", and a soft chime plays when it's done. Pausing it on the lock screen stops the background part.
  - **If Pocket Reader is closed completely** (swiped away), it stops: iPhones don't let web apps run at all once closed. Next time you open the book it picks up where it left off by itself.
- **Chapters:** found from the PDF's bookmarks, or from headings like "Chapter 3", "Part II" or "Prologue" at the top of pages (contents pages are ignored). Open **⋯ › Chapters…** or tap the chapter name above the text, then tick the chapters you want and tap **Read**. Reading skips the chapters you didn't pick. You can add, rename or remove chapters yourself (handy for scans), and the sleep timer can stop at the end of a chapter.
- **Listening fast without breaks:** the app measures how quickly your phone makes audio. If you listen faster than that (say 3× on a phone that makes audio at 2×), pressing play offers to **build up** audio first. It shows how long that takes, then starts by itself and never has to stop and wait. **⋯ › Get ready to listen** shows how long each choice takes to prepare, too.
- **Downloads:** tap the download button at the top of a book. You choose:
  - **What to include:** this page, this chapter, the chapters you picked, a page range, or the whole book.
  - **Format:** a **video** (the text, with each sentence highlighted as it's read; it saves to Photos through the share sheet's **Save Video**), **audio only** (MP3; it saves to Files), or an **audiobook**: one file with chapter marks, the title, author and cover, for Apple Books and audiobook apps. It's an M4B (AAC) where the phone can encode AAC, otherwise an MP3 with ID3 chapters.
  - **Files:** when what you include covers more than one chapter, make **one file** or **one file per chapter**. Chapter files are numbered in reading order and saved all at once (**Save Videos** in the share sheet), or tap one to save just that chapter. If you stop partway, the chapters already made are kept.
  - **Speed:** the reading speed for the download.

  Before you start, it shows the length, how long it will take to make, and the file size. Finished downloads stay under **Downloads** in the library, so you can save them again.
  - Videos are made much faster than real time where the browser can encode video directly (WebCodecs). Otherwise the video is recorded in real time, and the estimate says so.
- **Reading:** the sentence being read is highlighted, and you can tap any sentence to jump there. The timeline under the text has a mark where each chapter starts (marks you've passed are coloured in), and dragging it shows which chapter you'd land in. Speed runs from 0.75× to 3×. There's a "stop after page" option and an estimate of the time left. Each book remembers its place, and its own voice and speed.
- **Speed training:** tap the speed button › **Speed training…**. Reading starts at the speed you choose (say 1×) and creeps up to the one you're aiming for (say 2×) so gradually you don't notice. Everything is adjustable:
  - **Start at** and **End up at**, from 0.5× to 3.5× in steps of 0.05×.
  - **Over** minutes of listening (1 minute to 4 hours; pauses don't count) or days (2 to 90; each day a little faster).
  - **Pace:** steady, slow start (gentle at first, faster later), fast start, or in steps (of 0.05×, 0.1× or 0.25×).
  - **Start slow again after a break** of 10 minutes, 30 minutes or 2 hours, or never.
  
  A graph shows the speed-up with a dot for where you are, and the speed button shows the speed now (↗ 1.37×). The time left in the book follows the speed-up, so it drops faster as you go. Picking a fixed speed turns training off.
- **Where the book starts and ends:** a new book starts at its real beginning (chapter 1, after the cover, copyright page and contents) and stops before the notes, index and "about the author", found from the chapter titles. **⋯ › Where the book starts and ends…** shows what's skipped, reads everything instead, or sets the start and end to the page you're on. The time left only counts the book itself.
- **Fix the text:** press and hold a sentence › **Fix this sentence…**, or **⋯ › Fix this page's text…**, to correct a scanning mistake or take out something that shouldn't be read. Only that page's audio is made again, and the original can be put back.
- **Repeat a passage:** press and hold a sentence › **Repeat…**: the sentence or its paragraph 2, 3, 5 or 10 times or until you stop, optionally a little slower each time. A button shows which time it is; tap it to stop.
- **Translate:** press and hold a sentence › **Translate** shows it in your language (or one you pick), to hear in a phone voice or copy. It uses MyMemory, a free translation service, so it needs the internet and sends that sentence to it.
- **Voice notes:** press and hold a sentence › **Voice note…** writes down what you say (reading pauses meanwhile). Where the browser can't, use the microphone on the keyboard.
- **Reading goals:** a ring in the library's top bar fills with today's minutes against your daily goal (10 to 90 minutes, or off), with a chime when you reach it. Set a goal of books a year too; stats show how many days you met the goal this week and whether you're on track for the year.
- **Word by word:** while a sentence is read, the word being said is highlighted too. The voice doesn't report exactly when each word starts, so this is worked out from how far through the sentence it is (longer words and pauses take longer). Turn it off in **⋯ › Text and theme…**.
- **AirPods and headphones:** taking an AirPod out pauses the book, and putting it back in carries on (this uses the AirPods' Automatic Ear Detection, which is on by default). Your place is saved, the music and background sound pause with it, and if it was out for more than a few seconds smart rewind picks up a little earlier. Unplugging headphones or losing Bluetooth also pauses it. Headphone buttons and the lock screen play, pause and skip as usual.
- **Undo a jump:** after jumping somewhere (search, a chapter, the timeline, a bookmark, tapping a far-off sentence) a **Back to page…** button shows for a few seconds. **⋯ › Places you jumped from…** lists the last dozen, so a slip of the slider never loses your place.
- **Search in a book:** **⋯ › Search in this book…** finds words anywhere in the book and shows each place with the words around it; tap one to go there. (Pages that are only a picture are searched once they've been read.)
- **Bookmarks, highlights and notes:** press and hold a sentence to bookmark it, highlight it, add a note, copy it or read from there. **⋯ › Bookmarks and notes…** lists them; tap one to jump back, copy them all as text, or **Share as a file…**: a Markdown file (grouped by chapter, with your notes and page numbers) that Notes, Obsidian, Notion or email can open. **⋯ › Share all highlights and notes…** in the library does every book at once.
- **Look up a word:** press and hold a word and choose **Look up**. Reading pauses while the meaning shows (from the Free Dictionary, or Wiktionary), and carries on after.
- **Word list:** every word you look up is kept with the sentence you found it in. **⋯ › Word list…** lets you review them, hear them, go back to where you found them, and **Quiz me** with flashcards (the words you know least come up first).
- **Quote cards:** press and hold a sentence and choose **Share as a picture…**: the quote, the book and its author set on a card in your reading theme, ready for Messages, Photos or social media.
- **People and places:** **⋯ › People and places…** lists the names that come up most in the book (found from capitalised words, on the phone), with how often and where they first appear. Jump to the first or next mention, hear how the voice says it, and fix it if it's wrong.
- **Sleep timer:** stops gently at the end of a sentence (fading out where the phone allows). Shake the phone for 10 more minutes (while the screen is on, or within a few minutes after it stopped). Next time you press play, it offers to go back 5 or 15 minutes, or to when the timer started, in case you dozed off.
- **Car mode:** **⋯ › Car mode** shows huge buttons (play, 15 seconds back and ahead, previous and next chapter) and keeps the screen on.
- **Lock-screen and headphone buttons:** choose whether the skip buttons go back and ahead 15 seconds, a sentence, or a chapter (**⋯ › Lock-screen buttons…**). **Bookmark hands-free** makes "next" (a double-tap on AirPods, or the headphone button twice) bookmark the spot with a soft chime, without touching the phone; "previous" goes back a sentence.
- **Smart rewind:** after a pause, reading picks up a little before where it stopped so you catch the thread again: nothing for a few seconds, a sentence after a few minutes, two after an hour, up to five after a day or more. Turn it off in **⋯ › Text and theme…**.
- **Listening options:** **⋯ › Listening options…**:
  - **Voice boost** evens out loud and quiet parts and brings out speech, for the car, a train or a noisy room.
  - **Shorter pauses** trims the silence between sentences and paragraphs (about 10% quicker without speaking faster).
  - **Chapter titles** plays a soft chime and says the chapter's title at each new chapter.
  - **Skip the clutter** leaves out citations like [12] or (Smith, 2019), footnote numbers, web links (said as "a link") and figure or table captions. Handy for papers and non-fiction.
  - **Bedtime mode** (always, or from 9 pm to 6 am): the dark Black theme a little dimmer, reading 10% slower, and the sleep timer starts by itself (15 minutes to an hour) when you press play.
  - Changing the first four makes the audio again from where you are.
- **Text and theme:** **⋯ › Text and theme…** sets the theme (Auto, Light, Sepia, Dark or true Black), the font (Serif, Sans, or OpenDyslexic, which some people with dyslexia find easier), text size and line spacing. **Focus mode** fades everything but the sentence being read.
- **Collections:** in a book's **⋯** menu, **Collection…** puts it in a series or any group (with its number in the series, if you like). Each collection gets its own chip in the library and lists its books in order. Finishing a book offers the next one, and with the screen locked it carries straight on.
- **Shelves, covers and Up next:** the library shows each book's cover (from the EPUB, or the first page of a PDF or scan) and sorts books onto **Reading**, **Want to read** and **Finished** shelves; tap a shelf to see just those, and order books by recent, title or author. In a book's **⋯** menu, **Add to Up next** queues it: when the book you're listening to ends, the next one starts by itself. Finishing a book with nothing queued marks the moment, and stats list the books you've finished.
- **Listening stats:** minutes today and for each of the last 7 days, your streak, when you'll finish each book at your pace, and the books you've finished this year.
- **Pronunciation fixes:** when the voice says a word wrong, add how to say it (for example Hermione → Her-my-oh-nee). Only the speech changes, never the book's text. **Hear it** plays it in your voice.
- **Backup and restore:** **⋯ › Back up my library** in the library makes one file with your books, places, bookmarks, notes, settings and stats; save it in Files or iCloud Drive. **Restore from a backup…** puts it back, on this phone or a new one (audio isn't included; it's made again).
- **Background music and sounds:** tap the headphones at the top of a book (or **⋯ › Music and sounds…**) and pick **Lofi**, **Jazz** or **Study**. Calm music then plays quietly under the voice whenever the book is being read, and it keeps going with the screen locked.
  - The songs are composed and played on the phone, so there's always a new one (endless hours, never the same song twice) and nothing to download. Each is about 3 minutes; the first one takes a moment to make.
  - **Volume…** sets how loud the music is next to the voice: Quiet, Medium or Louder. (iPhones don't let web apps set an audio volume, so the volume is part of the song. Changing it makes the song again at the new level and picks up at the same spot.) **Skip this song** moves on to the next.
  - The voice comes first: music is only made while enough of the book's audio is ready. The last 8 songs of each style are kept, to play again if a new one can't be made in time.
  - If the phone pauses the reading the moment the music starts (some phones won't play two sounds at once), the music turns itself off and reading carries on.
  - **Background sound…** adds **Rain**, **Ocean**, **Café** or **Fireplace**, with its own volume, on its own or together with the music. Each is made on the phone as a 45-second loop that fades into itself, so it repeats without a seam.
- **Voices:** pick from about ten English voices (US and UK) under **⋯ › Voice**, and hear a sample of each before downloading. The **iPhone voice**, first in the list, uses Apple's built-in voices: it starts instantly with nothing to download or make, which suits reading something quickly, but iOS stops it when the screen locks. For nicer iPhone voices, download an Enhanced or Premium voice in Settings › Accessibility › Spoken Content › Voices.
  - **Other languages:** there are also voices in Spanish, French, German, Italian, Portuguese and Dutch. When you open a book, the app works out its language from its words; if it isn't English, it offers that language's voices (and after that, books in that language start with the voice you picked). **Voices in other languages…** in the voice list shows them all.
  - **Dialogue in a second voice:** **⋯ › Voice… › Dialogue in a second voice…** reads what characters say (anything in quotation marks) in another voice, and the rest in the narrator's. It uses a little more memory, and audio already made for the book is made again.

- **Loading bars with the time left:** everything that has to load or download (a voice, page recognition, a book from the store, an article, character voices, translations) shows a bar that fills up and says about how long is left. The play button gets a ring that fills as the first audio is made, and the status line under the text says "Making audio · about 8 s left". Where the app can't measure progress, the bar is an estimate from how long that step usually takes, and it says so when something is taking longer than usual.
- **Snap and listen:** the big **Snap and listen** button in the library takes a photo of a page (a book, a letter, a menu) and starts reading it as soon as the words are recognized. **Next page** under the text snaps the following page into the same book.
- **Learn a language:** **⋯ › Learn a language…** reads each sentence and then its translation (or the translation first), and shows the translation under each sentence. Pick the language, and whether the translation is read out or only shown. Translations come from MyMemory, a free service (5,000 characters a day, about three pages, or 50,000 with an email address), or from the phone itself where the browser can translate on the device. Pages already translated are kept, so listening again costs nothing. With the natural voice, the translation is read by a natural voice in that language.
- **A voice for each character:** **⋯ › Voice… › A voice for each character…** works out who says each line ("…," said Elizabeth) and gives every main character their own voice, women's voices for women and men's for men where the book makes it clear (from he and she around their name). With a natural voice it uses one voice model with hundreds of speakers (about 80 MB, downloads once); with the iPhone voice it picks different Apple voices. Hear each character, try another voice for one, or turn it off.
- **Daily highlight review:** a card in the library brings back a few of your highlights each day (5 at most), spaced further apart each time you remember one: after 1 day, then 3, 7, 16, 35, 90 and 180. Hear it read, mark that you remember it, see it again tomorrow, or open it in the book.
- **The story so far:** opening a book you haven't listened to for more than 3 days offers a short recap: the last few paragraphs you heard, to hear again or have read out, before carrying on. Turn it off from the recap itself.
- **Feeds:** **⋯ › Feeds…** in the library (or **Article or text › Follow a blog or news site…**) follows a blog, newsletter or news site by its web address. New posts are turned into books and put in **Up next**, so they play after what you're listening to. It checks every hour while the app is open, or tap **Check now**. When a site's feed only has a summary, the whole article is fetched. Sites whose feed can't be read straight from the phone go through rss2json, a free relay.
- **Read-along for kids:** **⋯ › Read-along for kids** shows big words, highlights each word as it's read, says any word you tap, and starts a sleep timer (20 minutes, or what you choose) when you press play.
- **Finish times:** tap the time left above the timeline to switch between the time left, the clock time the book ends ("Ends 10:42 pm"), when the chapter ends, and the day you'll finish at your usual pace. The sleep timer can also stop **at a time** (say 11 pm).
- **Textbook mode:** equations, symbols, tables and code are read as words, the way a person would say them: x² as "x squared", ≤ as "is less than or equal to", ½ as "one half", and table rows with their column names. **Auto** (the default) only reads clear maths symbols like ², √ and ≤; **On** also reads powers written with ^, letter fractions, tables and code. Set it in **⋯ › Listening options…**.
- **Hand off to another device:** **⋯ › Hand off to another device…** shows a QR code (or a link to share) with the book, your place, speed, bookmarks, highlights and notes. Scan it with the other phone's camera, or with **⋯ › Scan a hand-off code…** in the library, and it carries on from the same sentence. Free books and articles download themselves on the other phone; for your own files, add the same book there and the hand-off is applied when you do.
- **Recaps and chapter summaries from Claude:** **⋯ › Summaries from Claude…** in a book asks Claude (Claude Haiku 5.5) for a written recap of the story so far, a summary of the chapter you're in (as far as you've got), the chapter before, or every chapter up to here. Any chapter's own menu in **Chapters** has **Summary from Claude** too, and so does **Story so far**. Claude is only sent the text up to the sentence you're on, and is told never to guess ahead, so nothing is given away (a chapter you haven't reached says so before you ask). Summaries can be read aloud with the iPhone voice or shared, and they're saved with the book, so reading one again is free.
  - **Your own key:** Anthropic doesn't let other apps sign in with a Claude.ai subscription (Pro or Max), so it uses a Claude API key from the [Claude Console](https://platform.claude.com/keys/api-keys), paid as you go: add a little credit under Billing, create a key (with a workspace as its scope, not Organization) and paste it in when Pocket Reader asks. A chapter summary costs well under 1¢ and even a long recap about 1¢; the app shows each one's cost, and the total so far in **⋯ › Claude…** in the library.
  - **Privacy:** the key is kept only on this phone. It isn't in backups or hand-off links, and the app only sends it to Anthropic, along with the book text being summarised.

### Good to know

- Books, scans and audio are stored only on your phone, in the browser's storage. The Home Screen app and a Safari tab each have **separate** storage.
- Audio for pages you've already heard is deleted automatically to save space. **⋯ › Delete all saved audio** in the library clears the rest, including saved music.
- If audio ever stops while the phone is locked, it's usually because it caught up with the audio that was ready. Use **Get ready to listen** before locking.

### Tests

Every update is checked before it goes live. The publish run (`.github/workflows/pages.yml`) first runs the tests (`.github/workflows/tests.yml`), and if any fails nothing is published, so your phone keeps the version it has. The tests also run on every pull request.

They open the app in a real browser sized like an iPhone, with no internet beyond the app itself, and check that:

- it opens with no errors and shows its version and the welcome book;
- a text book and a PDF open and are split into sentences;
- the iPhone voice reads sentence after sentence (a stand-in voice, since the test browser has none), pauses, highlights the right sentence, and the place is kept after reopening;
- after one visit it opens with no internet;
- waiting shows a bar that fills and the time left;
- Learn a language shows each translation and reads each sentence, then its translation;
- a followed blog's newest posts arrive in Up next;
- a hand-off link carries the place, speed and notes to another phone;
- Claude setup catches a wrong key, a recap and a chapter summary send only what you've heard (against a stand-in for Claude's servers), saved summaries aren't paid for twice, and the key stays out of backups;
- the time left switches to the clock time the book ends and the day it'll be finished;
- lines of dialogue go to the character who says them, high and low voices are told apart, textbook mode reads equations and tables as words, highlight reviews are spaced further apart each time, and Claude requests ask for no spoilers and work out their cost;
- every app file is in the offline list, every module it imports exists, and the version has its notes.

To run them on a computer: `cd tests && npm ci && npx playwright install chromium && npm test`.

### Files (web)

| File | What it does |
| --- | --- |
| `web/js/player.js` | Reading engine: makes audio ahead, plays it with lock-screen controls, sleep timer, speed, position saving |
| `web/js/tts-worker.js` | Piper neural voice (ONNX Runtime + espeak-ng phonemizer) running in a background worker. The phonemizer has a small fixed memory that it slowly uses up, so a fresh one is started every few thousand characters |
| `web/js/chapters.js` | Finding chapters (bookmarks or headings) and which pages belong to the chosen chapters |
| `web/js/export.js` | Downloads: highlighted-text video (H.264 + AAC MP4, or real-time recording) and MP3 audio, with estimates |
| `web/js/voice-engine.js`, `web/js/encode-worker.js` | Voice worker wrapper and MP3 encoding (mono or stereo) in the background |
| `web/js/music-gen.js` | Background music: composes lofi, jazz and study songs (chords, bass, drums, melody) and plays them through synth voices and reverb with Web Audio, a few bars at a time |
| `web/js/music.js` | Background music player: makes songs ahead, saves them as MP3s, plays them on their own audio element alongside the voice, volume levels |
| `web/js/ambient.js` | Background sounds (rain, ocean, café, fireplace): synthesized from filtered noise, drops, crackles and murmur as seamless 45-second loops, played on a looping audio element |
| `web/js/language.js` | Guessing a book's language from its most common words |
| `web/js/audio-tweaks.js` | Listening options applied as audio is made: trimming silence, voice boost (presence and a gentle compressor), the chapter chime |
| `web/js/training.js` | Speed training: the speed at each point of the training, and the time left as the speed rises |
| `web/js/matter.js` | Front and back matter (cover, contents, notes, index) found from chapter titles |
| `web/js/audiobook.js` | Audiobook files: chapters, title, author and cover written into an M4B (chapter track and Nero chapters) or an MP3 (ID3 chapters) |
| `web/js/quote.js` | Quote cards: a sentence set as a picture in the reading theme |
| `web/js/characters.js` | People and places: names that come up often, found from capitalised words; who says each line of dialogue, characters' genders from the words around their name, and voice pitch for sorting speakers |
| `web/js/translate.js` | Translations for Learn a language: MyMemory (with a daily allowance) or the browser's own on-device translator, kept per page |
| `web/js/textbook.js` | Textbook mode: equations, symbols, tables and code turned into words to read |
| `web/js/review.js` | Daily highlight review: which highlights are due and when each comes back |
| `web/js/feeds.js` | Feeds: reading RSS, Atom and JSON feeds, finding a site's feed, and which posts are new |
| `web/js/handoff.js` | Hand-off: the place, speed and notes packed into a short link and QR code, and applied on the other device |
| `web/js/claude.js` | Claude: the key (kept on the phone), the summary request, costs, and readable errors |
| `web/js/icons.js` | The app's line icons |
| `web/js/version.js` | The version number shown in the library's corner and a line on what's new; the app reads it from the website to offer updates (bump it with each release) |
| `web/js/update.js` | Updating from inside the app: checks the website's version, downloads every app file fresh, then restarts |
| `web/js/text.js` | Reading order for two-column pages, drops page numbers and headers, paragraphs, sentence splitting, pronunciation fixes, finding dialogue (quoted speech) |
| `web/js/ebooks.js` | EPUB, plain-text, web-article and pasted-text books: chapters from the book's table of contents, leaving out contents pages, notes and license text |
| `web/js/store.js` | Free books: searching and downloading from Standard Ebooks and Project Gutenberg (via the Internet Archive) |
| `web/js/lookup.js` | Word meanings (Free Dictionary API, Wiktionary) |
| `web/js/stats.js` | Listening time per day and per book |
| `web/js/backup.js` | Backup and restore of the library in one .zip file |
| `web/js/pdfdoc.js` | PDF text and page rendering (pdf.js); skips running headers and footers that repeat on nearby pages (e.g. "Free eBooks at Planet eBook.com") |
| `web/js/ocr.js` | Text recognition (Tesseract) |
| `web/js/imaging.js` | Page detection, straightening and shadow cleanup for scans |
| `web/js/books.js`, `web/js/db.js` | Library and on-phone storage (IndexedDB) |
| `web/js/app.js`, `web/index.html`, `web/css/app.css` | Screens |
| `web/sw.js` | Offline support (app files are checked with the website each time, so updates aren't hidden by old cached copies) |
| `web/vendor/` | Copies of pdf.js, Tesseract, ONNX Runtime Web, the Piper phonemizer, an MP3 encoder (lamejs), an MP4 muxer, a zip library (fflate), QR code making and reading (qrcode-generator, MIT, and jsQR, Apache 2.0, in `vendor/qr/`), Anthropic's TypeScript library for Claude (Apache 2.0, bundled into one file in `vendor/anthropic/`, loaded only when Claude is first used) and the OpenDyslexic font (SIL Open Font License, in `vendor/fonts/`), so the app doesn't depend on other websites (voices still download from Hugging Face) |

---

## Native iPhone app

An iPhone app that reads books out loud.

- **Open PDF**: pick a PDF from Files, or share one to Pocket Reader from another app.
- **Scan pages**: the camera finds the page edges and straightens each page. You can reorder, rotate or remove pages, then tap **Make PDF**. The words on each page are recognized on the phone (Apple Vision), and the PDF gets an invisible text layer, so it's searchable in other apps too.
- **Photos**: turns pictures already in your camera roll into a PDF the same way.
- **Reading**: the sentence being read is highlighted, and you can tap any sentence to jump to it. It has speed control from 0.75× to 3×, a sleep timer, and a "stop after page" option. It shows the time left, keeps reading with the screen locked, and has lock-screen and headphone controls. Each book remembers its place.
- Scanned PDFs that have no text layer get read with OCR automatically, one page at a time.

It uses only Apple's built-in frameworks: SwiftUI, PDFKit, VisionKit, Vision, AVFoundation and NaturalLanguage.

### How it gets built

You can't compile iPhone apps on Windows, so GitHub builds it on a Mac in the cloud. Every push to `main` runs `.github/workflows/build.yml`. That workflow generates the Xcode project from `project.yml` with XcodeGen, builds an unsigned app, and attaches `PocketReader.ipa` to a new release on the repo's **Releases** page.

### Installing on your iPhone (free Apple ID)

One-time setup on the PC:

1. Install **Sideloadly** from sideloadly.io. It also needs Apple's **iTunes** and **iCloud** from apple.com (the website versions, not the Microsoft Store ones) for the USB driver.
2. On the iPhone, turn on **Settings › Privacy & Security › Developer Mode** and restart when it asks. The option only shows up after Sideloadly has installed an app once, so do step 3 first and come back here if needed.

Each install:

3. Download `PocketReader.ipa` from the latest release. Plug the iPhone into the PC and tap **Trust** on the phone.
4. Open Sideloadly, drag in the `.ipa`, type your Apple ID, and press **Start**. It signs the app with your Apple ID and installs it.
5. The first time only: on the iPhone go to **Settings › General › VPN & Device Management**, tap your Apple ID and tap **Trust**.

With a free Apple ID, the app stops opening after **7 days**. To renew it, plug in and run Sideloadly again. Your books are kept. With a paid Apple Developer account ($99/year) it lasts a year.

### Better voices

The default iPhone voices sound robotic. For a natural one, open **Settings › Accessibility › Spoken Content › Voices › English**, then download an **Enhanced** or **Premium** voice (for example "Ava (Premium)"). Pick it in Pocket Reader's **⋯ › Voice…** menu.

### Files (native)

| File | What it does |
| --- | --- |
| `PocketReader/PageText.swift` | Gets a page's text (PDF text layer or Vision OCR), puts two-column pages in reading order, drops page numbers and running headers, and splits text into sentences |
| `PocketReader/ReaderEngine.swift` | Speech playback, position saving, sleep timer, time-left estimate, lock-screen controls |
| `PocketReader/PDFMaker.swift` | Scanned pages → searchable PDF |
| `PocketReader/LibraryStore.swift` | Book list, PDF files, cached page text (stored in Application Support) |
| `PocketReader/*View.swift` | Screens |
| `project.yml` | XcodeGen project definition (bundle id, Info.plist keys, background audio) |
