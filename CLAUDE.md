# Pocket Reader — notes for Claude sessions

**Read `docs/APP_BIBLE.md` before working on this project.** It covers the owner, the architecture,
the data model, the reading engine, every feature's location, iPhone gotchas, testing and history.
Update it when you ship a release or learn something new.

The essentials:

- The product is the web app in `web/` (vanilla JS modules, no build step), live at
  https://sirdryguy.github.io/PocketReader/ via GitHub Pages. `PocketReader/` (Swift) is a dormant
  native app; leave it alone unless asked.
- The owner isn't a developer and uses an iPhone. Reply in plain words, say what changes on their
  phone, and always give the version number. Merge only when they say so for that request (they
  usually say "merge when done").
- Design rules from the owner: no emojis as buttons (use `web/js/icons.js`), one unified look, no
  spinners (every wait shows a bar with the time left: `busy(text, f, expect)`), estimates for
  anything slow.
- Every release: bump `APP_VERSION` + `APP_NOTES` in `web/js/version.js`; bump `VERSION` in
  `web/sw.js` and add every new `web/js/*.js` file to `SHELL` (the in-app updater reads that list);
  update `README.md`; add tests; run `cd tests && npm ci && npm test`.
- Publishing runs the CI tests first (`.github/workflows/pages.yml` → `tests.yml`); a failing test
  blocks the release. Re-run the publish if GitHub's deploy step fails on its side.
- GitHub from the container: `gh api` REST only. github.io and Hugging Face's large-file CDN aren't
  reachable here; verify publishes via the Actions runs and the contents API.
- Anything that changes how audio sounds must change `Reader.audioKey()` or clear stored audio,
  or old audio keeps playing.
