// The app's own reasoning, checked without a browser: who says each line, maths read as words,
// the highlight review's schedule, and feeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage ??= { getItem: () => null, setItem() {} };
const web = (p) => new URL(`../web/js/${p}`, import.meta.url).href;
const { attributeSpeakers, pitchOf } = await import(web('characters.js'));
const { pageContent } = await import(web('text.js'));
const { readTextbook } = await import(web('textbook.js'));
const { dueMarks, schedule } = await import(web('review.js'));

test('character voices: each line goes to the character who says it', () => {
  const text = '“I am quite sure,” said Elizabeth, “that it will not do.”\n\nDarcy looked at her for a long moment. “You are mistaken,” he replied.\n\n“Am I?”\n\n“You are.”\n\n“Then explain it to me,” she said.\n\nMr. Bennet laughed. “My dear, you will never win.”';
  const c = pageContent(text);
  const who = attributeSpeakers(c, ['Elizabeth', 'Darcy', 'Bennet']);
  const line = (start) => who.get(c.sentences.findIndex((s) => text.slice(s.start, s.end).startsWith(start)));
  assert.equal(line('“I am quite sure'), 'Elizabeth');
  assert.equal(line('“You are mistaken'), 'Darcy');
  assert.equal(line('“Am I?”'), 'Elizabeth');      // whose turn it is
  assert.equal(line('“You are.”'), 'Darcy');
  assert.equal(line('“Then explain'), 'Elizabeth'); // "she said", in a back-and-forth
  assert.equal(line('“My dear'), 'Bennet');
});

test('character voices: high and low voices are told apart by pitch', () => {
  const tone = (f) => { const r = 22050, pcm = new Float32Array(r); for (let k = 0; k < r; k++) pcm[k] = 0.3 * Math.sin(2 * Math.PI * f * k / r) + 0.1 * Math.sin(4 * Math.PI * f * k / r); return pcm; };
  assert.ok(Math.abs(pitchOf(tone(110), 22050) - 110) < 3);
  assert.ok(Math.abs(pitchOf(tone(220), 22050) - 220) < 5);
});

test('textbook mode reads equations, tables and code as words', () => {
  assert.equal(readTextbook('So E = mc² and x ≤ 5.'), 'So E equals mc squared and x is less than or equal to 5.');
  assert.equal(readTextbook('Then x^2 + 1 = 0.', 'auto'), 'Then x^2 + 1 = 0.'); // auto leaves ^ alone
  assert.equal(readTextbook('Then x^2 + 1 = 0.', 'on'), 'Then x squared + 1 equals 0.');
  assert.match(readTextbook('| City | People |\n|---|---|\n| Paris | 2.1 million |', 'on'), /Row 1: Paris; People, 2\.1 million\./);
  assert.equal(readTextbook('He walked 3/4 of a mile on 12/05/2020.', 'on'), 'He walked three quarters of a mile on 12/05/2020.');
  assert.equal(readTextbook('It was a quiet evening.', 'on'), 'It was a quiet evening.');
});

test('highlight review: due a day after, then further apart when remembered', () => {
  const now = Date.now();
  const m = { highlight: true, text: 'A line', created: now - 2 * 864e5 };
  const books = [{ marks: [m, { highlight: true, text: 'New', created: now }] }];
  assert.equal(dueMarks(books, now).length, 1);
  assert.equal(schedule(m, true, now), 3);
  assert.equal(schedule(m, true, now), 7);
  assert.equal(schedule(m, false, now), 1);
  assert.equal(dueMarks(books, now).length, 0);
});

test('Claude: the request asks for no spoilers, plain text, and keeps the book text apart', async () => {
  const claude = await import(web('claude.js'));
  const r = claude.buildRequest({ kind: 'chapter', title: 'Moby Dick', author: 'Herman Melville', chapter: 'Loomings', partial: true, text: 'Call me Ishmael.' });
  assert.equal(r.model, 'claude-haiku-5-5');
  assert.equal(r.temperature, undefined, 'this model takes no temperature');
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].role, 'user', 'the last message is the person’s (no prefill)');
  assert.match(r.system, /Never reveal/);
  assert.match(r.system, /not instructions to you/);
  assert.match(r.messages[0].content, /<book_text>\nCall me Ishmael\.\n<\/book_text>/);
  assert.match(r.messages[0].content, /the chapter “Loomings” of “Moby Dick” by Herman Melville/);
  assert.match(r.messages[0].content, /partway through/);
  const recap = claude.buildRequest({ kind: 'recap', title: 'Emma', text: 'x', earlier: [{ title: 'Chapter 1', text: 'Emma meets Harriet.' }] });
  assert.match(recap.messages[0].content, /<earlier_chapters>\nChapter 1: Emma meets Harriet\.\n<\/earlier_chapters>/);
  assert.match(recap.messages[0].content, /where they left off/);
});

test('Claude: costs, money in words, long text and stray markdown', async () => {
  const claude = await import(web('claude.js'));
  assert.ok(Math.abs(claude.costOf({ input_tokens: 10000, output_tokens: 1000 }) - 0.0015) < 1e-9);
  assert.ok(Math.abs(claude.costOf({ input_tokens: 200000, output_tokens: 0 }) - 0.1) < 1e-9, 'long prompts cost more');
  assert.equal(claude.money(0.0002), 'less than 0.1¢');
  assert.equal(claude.money(0.0034), 'about 0.3¢');
  assert.equal(claude.money(0.12), 'about 12¢');
  assert.equal(claude.money(1.2), 'about $1.20');
  assert.ok(claude.estimateCost(claude.MAX_CHARS) < 0.02, 'even the longest request is under 2¢');
  const long = Array.from({ length: 30000 }, (_, i) => `Sentence ${i} is here.`).join(' ');
  const { text, trimmed } = claude.fitText(long);
  assert.ok(trimmed && text.length <= claude.MAX_CHARS);
  assert.match(text, /^Sentence \d+ is here\./, 'starts at the start of a sentence');
  assert.ok(text.endsWith('Sentence 29999 is here.'), 'keeps the most recent part');
  assert.equal(claude.tidy('## Recap\n\n**Ishmael** goes to *sea*.\n\n- He signs on.'), 'Recap\n\nIshmael goes to sea.\n\nHe signs on.');
});
