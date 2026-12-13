// Checks on the app's files that need no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';

const web = (p) => new URL(`../web/${p}`, import.meta.url);

test('every app file is in the offline list, and every file in the list exists', async () => {
  const sw = await readFile(web('sw.js'), 'utf8');
  const shell = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const js = (await readdir(web('js'))).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);
  const missing = js.filter((f) => !shell.includes(f));
  assert.deepEqual(missing, [], `sw.js SHELL is missing ${missing.join(', ')}: the app would break offline`);
  for (const f of shell) if (f !== './') await access(web(f));
});

test('the version and its notes are filled in', async () => {
  const v = await readFile(web('js/version.js'), 'utf8');
  assert.match(v, /APP_VERSION = '\d+\.\d+\.\d+'/);
  assert.match(v, /APP_NOTES = '[^']{10,}/);
});

test('every module the app imports exists', async () => {
  for (const f of (await readdir(web('js'))).filter((x) => x.endsWith('.js'))) {
    const src = await readFile(web(`js/${f}`), 'utf8');
    for (const [, path] of src.matchAll(/(?:import|from)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
      await access(new URL(path, web(`js/${f}`))).catch(() => assert.fail(`${f} imports ${path}, which doesn't exist`));
    }
  }
});
