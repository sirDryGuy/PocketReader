// Listening stats: seconds listened per day and per book, kept on the phone.

const KEY = 'pr-stats';

export function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { days: s.days || {}, books: s.books || {} };
  } catch { return { days: {}, books: {} }; }
}
function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} }

/** "2026-12-06" in the phone's time zone. */
export const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function addListening(bookId, secs) {
  if (!(secs > 0)) return;
  const s = load();
  const k = dayKey();
  s.days[k] = (s.days[k] || 0) + secs;
  if (bookId) s.books[bookId] = (s.books[bookId] || 0) + secs;
  save(s);
}

/** Stats from a backup are added in: the larger count of each day wins. */
export function merge(other) {
  const s = load();
  for (const [k, v] of Object.entries(other?.days || {})) s.days[k] = Math.max(s.days[k] || 0, v);
  for (const [k, v] of Object.entries(other?.books || {})) s.books[k] = Math.max(s.books[k] || 0, v);
  save(s);
}

export function summary() {
  const s = load();
  const day = (offset) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - offset); return d; };
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = day(i);
    week.push({ date: d, secs: s.days[dayKey(d)] || 0 });
  }
  // Days in a row with at least a minute of listening, up to today (today can still be to come).
  const counts = (i) => (s.days[dayKey(day(i))] || 0) >= 60;
  let streak = 0;
  for (let i = counts(0) ? 0 : 1; counts(i); i++) streak++;
  const total = Object.values(s.days).reduce((a, b) => a + b, 0);
  const weekSecs = week.reduce((a, d) => a + d.secs, 0);
  // Listening per day lately: the last two weeks, counted from the first day listened.
  let recent = 0, span = 0;
  for (let i = 13; i >= 0; i--) {
    const v = s.days[dayKey(day(i))] || 0;
    if (v || span) { span++; recent += v; }
  }
  return { today: week[6].secs, week, weekSecs, streak, total, perDay: span ? recent / Math.max(span, 3) : 0, books: s.books };
}
