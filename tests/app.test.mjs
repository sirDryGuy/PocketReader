// The app in a real browser (Chromium, sized like an iPhone). Nothing here reaches the internet:
// every request to another site is blocked, so the tests don't depend on outside services.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';
import { tinyPDF } from './fixtures.mjs';

let server, browser, base, version;

before(async () => {
  server = await startServer();
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
  version = (await readFile(new URL('../web/js/version.js', import.meta.url), 'utf8')).match(/APP_VERSION = '([^']+)'/)[1];
});
after(async () => { await browser?.close(); server?.close(); });

/** A fresh phone: empty storage, iPhone-sized, outside sites blocked, a stand-in iPhone voice. */
async function phone({ blockOutside = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  // Blocking requests turns off the browser's offline helper (service worker), so the offline test
  // leaves this out; it only ever opens the app's own files.
  if (blockOutside) await context.route((url) => !/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url.href), (r) => r.abort());
  // The test browser has no iPhone voice, so this one "speaks" each sentence in 40 ms a word.
  await context.addInitScript(() => {
    let cur = null, timer = null;
    const synth = {
      speaking: false, pending: false, paused: false, onvoiceschanged: null,
      getVoices: () => [{ name: 'Test voice', lang: 'en-US', voiceURI: 'test', localService: true, default: true }],
      speak(u) {
        synth.cancel(); cur = u; synth.speaking = true;
        setTimeout(() => u.onstart?.({}), 0);
        timer = setTimeout(() => { if (cur === u) { cur = null; synth.speaking = false; u.onend?.({}); } }, 40 * u.text.split(/\s+/).length);
      },
      cancel() { clearTimeout(timer); const u = cur; cur = null; synth.speaking = false; if (u) u.onerror?.({ error: 'interrupted' }); },
      pause() {}, resume() {}, addEventListener() {}, removeEventListener() {},
    };
    class Utterance { constructor(text) { this.text = text; this.rate = 1; this.voice = null; this.lang = ''; } }
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    window.SpeechSynthesisUtterance = Utterance;
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  return { context, page, errors };
}

async function openLibrary(page) {
  await page.goto(base);
  await page.locator('#library').waitFor();
  await page.locator('#book-list li').first().waitFor();
}

/** Opens a file through the library's Open file button. */
async function openFile(page, name, mimeType, buffer) {
  await page.locator('#pick-pdf').setInputFiles({ name, mimeType, buffer });
  await page.locator('#reader').waitFor({ state: 'visible' });
  await page.locator('#page-text .s').first().waitFor({ timeout: 30000 });
}

test('the app opens with no errors, shows its version and the welcome book', async () => {
  const { context, page, errors } = await phone();
  await openLibrary(page);
  assert.equal(await page.locator('#app-version').textContent(), `v${version}`);
  assert.match(await page.locator('#book-list').textContent(), /Welcome to Pocket Reader/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('a text book opens and is split into sentences', async () => {
  const { context, page, errors } = await phone();
  await openLibrary(page);
  const text = 'The Lighthouse\n\nThe keeper climbed the stairs. The lamp was cold. He lit it before the storm came in.\n';
  await openFile(page, 'The Lighthouse.txt', 'text/plain', Buffer.from(text));
  assert.match(await page.locator('#book-title').textContent(), /Lighthouse/);
  assert.match(await page.locator('#page-text').textContent(), /The lamp was cold\./);
  assert.ok(await page.locator('#page-text .s').count() >= 3);
  assert.deepEqual(errors, []);
  await context.close();
});

test('a PDF with a text layer opens and its words are read', async () => {
  const { context, page, errors } = await phone();
  await openLibrary(page);
  await openFile(page, 'Harbour notes.pdf', 'application/pdf', tinyPDF(['The boats came in at dawn.', 'Nobody had slept at all.']));
  assert.match(await page.locator('#page-text').textContent(), /boats came in at dawn/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the iPhone voice reads sentence after sentence, pauses, and the place is kept after reopening', async () => {
  const { context, page, errors } = await phone();
  await page.goto(base);
  await page.evaluate(() => localStorage.setItem('pr-settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('pr-settings') || '{}'), voice: 'system' })));
  await openLibrary(page);
  await page.locator('#book-list li').first().click();
  await page.locator('#page-text .s').first().waitFor();
  const at = () => page.evaluate(() => ({ page: window.pocketReader.page, sentence: window.pocketReader.sentence, playing: window.pocketReader.playing }));
  const start = await at();
  await page.locator('#play-btn').click();
  await page.waitForFunction((s) => window.pocketReader.sentence >= s + 3 || window.pocketReader.page > 0, start.sentence, { timeout: 20000 });
  assert.equal((await at()).playing, true);
  await page.locator('#play-btn').click();
  await page.waitForFunction(() => !window.pocketReader.playing);
  const paused = await at();
  // The highlighted sentence on screen is the one the voice reached.
  assert.equal(await page.locator('#page-text .s.on').getAttribute('data-i'), String(paused.sentence));
  await page.reload();
  await page.locator('#reader').waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.pocketReader.book);
  const back = await at();
  assert.equal(back.page, paused.page);
  assert.ok(Math.abs(back.sentence - paused.sentence) <= 1, `place moved from ${paused.sentence} to ${back.sentence}`);
  assert.deepEqual(errors, []);
  await context.close();
});

test('after one visit the app opens with no internet', async () => {
  const { context, page, errors } = await phone({ blockOutside: false });
  await openLibrary(page);
  // Wait for the offline helper (service worker) to finish saving the app's files.
  const ready = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then((r) => r.active?.state),
    new Promise((r) => setTimeout(() => r('not ready after 30 s'), 30000)),
  ]));
  assert.ok(['activating', 'activated'].includes(ready), `offline helper: ${ready}`);
  // Open it again the way the Home Screen icon does (a plain visit, not a reload).
  await page.goto(base); // now loaded through the service worker
  await page.locator('#book-list li').first().waitFor();
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the offline helper is not in charge of the page');
  await context.setOffline(true);
  await page.goto(base);
  await page.locator('#book-list li').first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#app-version').textContent(), `v${version}`);
  assert.deepEqual(errors, []);
  await context.close();
});

/** What the stand-in iPhone voice is asked to say, in order. */
async function recordSpeech(page) {
  await page.evaluate(() => {
    window.__said = [];
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => { window.__said.push({ text: u.text, lang: u.lang }); speak(u); };
  });
}
const useSystemVoice = (page) => page.evaluate(() => localStorage.setItem('pr-settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('pr-settings') || '{}'), voice: 'system' })));

test('waiting shows a bar and how long is left, not just a spinner', async () => {
  const { context, page, errors } = await phone();
  await context.route('https://slow.example.com/**', async (r) => { await new Promise((x) => setTimeout(x, 2500)); r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '<p>Short.</p>' }); });
  await openLibrary(page);
  await page.locator('#article-btn').click();
  await page.locator('#sheet textarea').fill('https://slow.example.com/a');
  await page.locator('#sheet .item', { hasText: 'Add' }).first().click();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('#busy').isVisible(), true);
  assert.ok(parseFloat(await page.locator('#busy-bar').evaluate((e) => e.style.width)) > 5, 'the bar moves');
  assert.match(await page.locator('#busy-left').textContent(), /left|Almost/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('learning a language: each sentence is followed by its translation', async () => {
  const { context, page, errors } = await phone();
  await context.route('https://api.mymemory.translated.net/**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q');
    r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ responseStatus: 200, responseData: { translatedText: `ES ${q}` } }) });
  });
  await openLibrary(page);
  await useSystemVoice(page);
  await openLibrary(page);
  await openFile(page, 'Garden.txt', 'text/plain', Buffer.from('The Garden\n\nThe roses were red. The sky was blue. A bird sang.\n'));
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Learn a language' }).click();
  await page.locator('#sheet .item', { hasText: /^\s*Start\s*$/ }).click();
  await page.locator('#page-text .tr').first().waitFor({ timeout: 15000 });
  assert.match(await page.locator('#page-text .tr').nth(1).textContent(), /^ES The roses were red\./);
  await recordSpeech(page);
  await page.locator('#play-btn').click();
  await page.waitForFunction(() => window.__said.length >= 4, null, { timeout: 15000 });
  await page.locator('#play-btn').click();
  const said = await page.evaluate(() => window.__said.slice(0, 4).map((x) => x.text));
  assert.deepEqual(said, ['The Garden', 'ES The Garden', 'The roses were red.', 'ES The roses were red.']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('feeds: a blog’s newest posts arrive in Up next', async () => {
  const { context, page, errors } = await phone();
  const body = (n) => Array.from({ length: 8 }, (_, i) => `<p>Paragraph ${i} of post ${n}, about tomatoes, soil and the weather this week.</p>`).join('');
  const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Veg Plot</title>${[1, 2, 3, 4].map((n) => `<item><title>Post ${n}</title><guid>p${n}</guid><link>https://veg.example.com/p${n}</link><pubDate>${new Date(2026, 10, n).toUTCString()}</pubDate><content:encoded><![CDATA[${body(n)}]]></content:encoded></item>`).join('')}</channel></rss>`;
  await context.route('https://veg.example.com/**', (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/rss+xml' }, body: rss }));
  await openLibrary(page);
  await page.locator('#lib-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Feeds' }).click();
  await page.locator('#sheet .item', { hasText: 'Add a feed' }).click();
  await page.locator('#sheet input').fill('https://veg.example.com/feed');
  await page.locator('#sheet .item', { hasText: 'Follow' }).first().click();
  await page.locator('#sheet .item', { hasText: 'Add them to Up next' }).click();
  await page.locator('#queue-list li').nth(2).waitFor({ timeout: 15000 });
  assert.deepEqual(await page.locator('#queue-list .book-title').allTextContents(), ['Post 2', 'Post 3', 'Post 4']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('hand off: the link carries the place, speed and highlights to another device', async () => {
  const a = await phone();
  await openLibrary(a.page);
  await a.page.locator('#book-list li').first().click();
  await a.page.locator('#page-text .s').first().waitFor();
  await a.page.evaluate(async () => {
    const r = window.pocketReader;
    r.book.marks = [{ id: 'k1', page: 1, sentence: 2, text: '', highlight: true, bookmark: false, note: 'Good bit', created: Date.now() }];
    await r.goTo(2, 3);
    r.setRate(1.5);
  });
  const url = await a.page.evaluate(async () => {
    const h = await import('./js/handoff.js');
    return h.handoffURL(h.handoffData(window.pocketReader.book, window.pocketReader.rate), location.origin + '/');
  });
  await a.context.close();
  const b = await phone();
  await openLibrary(b.page); // the welcome book is on every device
  await b.page.goto(url);
  await b.page.waitForFunction(() => window.pocketReader?.book?.marks?.length === 1, null, { timeout: 15000 });
  const got = await b.page.evaluate(() => ({ page: window.pocketReader.page, sentence: window.pocketReader.sentence, rate: window.pocketReader.rate, note: window.pocketReader.book.marks[0].note }));
  assert.deepEqual(got, { page: 2, sentence: 3, rate: 1.5, note: 'Good bit' });
  assert.deepEqual(b.errors, []);
  await b.context.close();
});

test('the time left can show when the book ends on the clock', async () => {
  const { context, page, errors } = await phone();
  await openLibrary(page);
  await page.locator('#book-list li').first().click();
  await page.locator('#page-text .s').first().waitFor();
  assert.match(await page.locator('#time-left').textContent(), /left/);
  await page.locator('#time-left').click();
  assert.match(await page.locator('#time-left').textContent(), /^Ends \d{1,2}:\d{2}/);
  await page.locator('#time-left').click();
  assert.match(await page.locator('#time-left').textContent(), /^Done (today|by )/);
  assert.deepEqual(errors, []);
  await context.close();
});

/** A stand-in for Claude's servers: checks keys, and streams back a summary. Returns the requests it got. */
async function fakeClaude(context, summary) {
  const got = [];
  await context.route('https://api.anthropic.com/**', async (r) => {
    const req = r.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*' };
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const headers = await req.allHeaders();
    const key = (headers.authorization || '').replace(/^Bearer /, '') || headers['x-api-key'];
    if (key !== 'sk-ant-good') {
      return r.fulfill({ status: 401, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
    }
    if (req.method() === 'GET') return r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'claude-haiku-5-5', type: 'model', display_name: 'Claude Haiku 5.5', created_at: '2026-01-01T00:00:00Z' }) });
    got.push({ body: req.postDataJSON(), headers });
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const text = summary(got.length);
    r.fulfill({
      status: 200, headers: { ...cors, 'content-type': 'text/event-stream' },
      body: ev('message_start', { message: { id: `msg_${got.length}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 1 } } })
        + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        + text.match(/.{1,12}/gs).map((t) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } })).join('')
        + ev('content_block_stop', { index: 0 })
        + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 400 } })
        + ev('message_stop', {}),
    });
  });
  return got;
}

test('Claude: a recap and a chapter summary of only what you’ve heard, with your own key', async () => {
  const { context, page, errors } = await phone();
  const got = await fakeClaude(context, (n) => (n === 1 ? 'Mara reached the **harbour** at dusk.\n\nShe waited for the ferry.' : 'In this chapter the ferry finally comes.'));
  await openLibrary(page);
  const para = (w) => Array.from({ length: 40 }, (_, i) => `${w} sentence number ${i} goes on about the grey sea and the gulls.`).join(' ');
  await openFile(page, 'Harbour.txt', 'text/plain', Buffer.from(`The Harbour\n\n${para('First')}\n\n${para('Second')}\n\n${para('Third')}\n\n${para('Fourth')}\n`));
  const pages = await page.evaluate(() => window.pocketReader.book.pageCount);
  assert.ok(pages >= 3, 'the test book has a few pages');
  await page.evaluate(async () => {
    const r = window.pocketReader;
    r.book.chapters = [{ title: 'Arrival', page: 0 }, { title: 'The Ferry', page: 2 }];
    await r.goTo(2, 1);
  });
  const heard = await page.evaluate(async () => { const c = await window.pocketReader.content(2); return c.sentences.map((s) => c.text.slice(s.start, s.end)); });

  // Setting up: a wrong key is caught straight away, a right one is kept on the phone.
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Summaries from Claude' }).click();
  await page.locator('#sheet .item', { hasText: 'I have a key' }).click();
  await page.locator('#sheet input').fill('sk-ant-bad');
  await page.locator('#sheet .item', { hasText: 'Save' }).click();
  await page.locator('#sheet h3', { hasText: 'didn’t accept the key' }).waitFor({ timeout: 15000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('pr-claude-key')), null);
  await page.locator('#sheet .item.cancel').click();
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Summaries from Claude' }).click();
  await page.locator('#sheet .item', { hasText: 'I have a key' }).click();
  await page.locator('#sheet input').fill('sk-ant-good');
  await page.locator('#sheet .item', { hasText: 'Save' }).click();

  // The recap: everything up to the sentence you're on, and nothing after it.
  await page.locator('#sheet .item', { hasText: 'Recap: the story so far' }).click();
  await page.locator('#sheet h3', { hasText: 'The story so far' }).waitFor({ timeout: 15000 });
  const shown = await page.locator('#sheet .claude-summary').textContent();
  assert.match(shown, /Mara reached the harbour at dusk\./, 'markdown is taken out');
  assert.match(shown, /Written by Claude Haiku 5\.5 · cost/);
  const req = got[0];
  assert.equal(req.body.model, 'claude-haiku-5-5');
  assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.match(req.body.system, /Never reveal/);
  const sent = req.body.messages[0].content;
  assert.match(sent, /First sentence number 0 goes on/);
  assert.ok(sent.includes(heard[1].trim()), 'the sentence you are on is included');
  assert.ok(!sent.includes(heard[2].trim()), 'nothing after where you are is sent');
  await page.locator('#sheet .item.cancel').click();

  // This chapter so far: from the chapter's start.
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Summaries from Claude' }).click();
  await page.locator('#sheet .item', { hasText: 'This chapter so far' }).click();
  await page.locator('#sheet h3', { hasText: 'The Ferry' }).waitFor({ timeout: 15000 });
  assert.match(await page.locator('#sheet .claude-summary').textContent(), /the ferry finally comes/);
  assert.match(got[1].body.messages[0].content, /the chapter “The Ferry”/);
  assert.ok(!got[1].body.messages[0].content.includes('First sentence number 0 '), 'only this chapter is sent');
  await page.locator('#sheet .item.cancel').click();

  // Asking again from the same place reads the saved one, without paying again.
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Summaries from Claude' }).click();
  await page.locator('#sheet .item', { hasText: 'Recap: the story so far' }).click();
  await page.locator('#sheet .claude-summary', { hasText: 'reading it again is free' }).waitFor();
  assert.equal(got.length, 2);
  await page.locator('#sheet .item.cancel').click();

  // Every chapter up to here: the ones already summarised aren't asked for again.
  await page.locator('#reader-menu-btn').click();
  await page.locator('#sheet .item', { hasText: 'Summaries from Claude' }).click();
  await page.locator('#sheet .item', { hasText: 'Every chapter up to here' }).click();
  await page.locator('#sheet h3', { hasText: 'Chapter by chapter' }).waitFor({ timeout: 15000 });
  const both = await page.locator('#sheet .claude-summary .recap-h').allTextContents();
  assert.deepEqual(both.map((t) => t.replace('So far', '').trim()), ['Arrival', 'The Ferry']);
  assert.equal(got.length, 3, 'only the chapter not done yet is asked for');
  assert.match(got[2].body.messages[0].content, /the chapter “Arrival”/);
  assert.doesNotMatch(got[2].body.messages[0].content, /partway through/, 'a chapter already heard is summarised whole');

  // The key stays on this phone: it isn't in a backup.
  const inBackup = await page.evaluate(async () => {
    const { makeBackup, readBackup } = await import('./js/backup.js');
    const { info } = await readBackup((await makeBackup()).blob);
    return JSON.stringify(info);
  });
  assert.match(inBackup, /pr-claude-spent/, 'the backup has the other Claude settings');
  assert.ok(!inBackup.includes('sk-ant-good'), 'but not the key');
  assert.deepEqual(errors, []);
  await context.close();
});
