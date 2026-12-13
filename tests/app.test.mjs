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
