// Updating the app from inside it. The newest version's number (and a line about what's new) is read
// from version.js on the website; updating downloads every app file fresh, then restarts the app.
// Books, audio, music and reading places are in the phone's storage, so they're kept.
import { APP_VERSION } from './version.js';

/** -1, 0 or 1, comparing version numbers like "1.10.2". */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const fresh = (path) => fetch(`${path}?check=${Date.now()}`, { cache: 'no-store' });

/** {current, latest, notes, newer}. Throws when the website can't be reached. */
export async function checkForUpdate() {
  const res = await fresh('js/version.js');
  if (!res.ok) throw new Error(`The website answered ${res.status}.`);
  const text = await res.text();
  const latest = text.match(/APP_VERSION\s*=\s*['"]([\d.]+)['"]/)?.[1];
  if (!latest) throw new Error('Couldn’t read the latest version number.');
  const raw = text.match(/APP_NOTES\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/)?.[2] || '';
  const notes = raw.replace(/\\(.)/g, '$1'); // escaped quotes, e.g. don\'t
  return { current: APP_VERSION, latest, notes, newer: compareVersions(latest, APP_VERSION) > 0 };
}

/** The app files listed in the new service worker (so new files are included too). */
async function appFiles() {
  const fallback = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/version.js'];
  try {
    const res = await fresh('sw.js');
    const list = (await res.text()).match(/const SHELL = \[([\s\S]*?)\];/)?.[1];
    const files = list ? [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
    return files.length ? files : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Downloads the new version: every app file fresh from the website (so nothing old is left in any
 * cache) and the new offline worker. Then the caller restarts the app. onProgress(0..1).
 */
export async function downloadUpdate(onProgress) {
  const files = await appFiles();
  let done = 0;
  await Promise.all(files.map(async (f) => {
    // 'reload' skips the browser's cache and puts the fresh copy back in it; the offline worker
    // saves it too.
    const res = await fetch(f, { cache: 'reload' });
    if (!res.ok) throw new Error(`Couldn’t download ${f} (${res.status}).`);
    await res.arrayBuffer();
    onProgress?.(++done / files.length);
  }));
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => null);
  if (reg) {
    try {
      await reg.update();
      const sw = reg.installing || reg.waiting;
      if (sw) {
        // Wait (a little) for the new worker to take over, so the restart uses it.
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 15000);
          const check = () => { if (sw.state === 'activated' || sw.state === 'redundant') { clearTimeout(t); resolve(); } };
          sw.addEventListener('statechange', check);
          check();
        });
      }
    } catch {}
  }
}

// After an update, the app says once what's new.
const SEEN = 'pr-seen-version';
/** The version the app last ran as, if it was older than this one (else null). Remembers this one. */
export function justUpdatedFrom() {
  let seen = null;
  try { seen = localStorage.getItem(SEEN); localStorage.setItem(SEEN, APP_VERSION); } catch {}
  return seen && compareVersions(APP_VERSION, seen) > 0 ? seen : null;
}
