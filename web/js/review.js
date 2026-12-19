// Daily highlight review: a few of your highlights and notes come back each day, spaced out so they
// stick (like flashcards). Each mark keeps its own schedule: {due, step}.

const STEPS = [1, 3, 7, 16, 35, 90, 180]; // days until it comes back, after each "I remember it"
export const PER_DAY = 5;
const DAY = 864e5;

/** When a mark is next due: a day after it was made, then by its schedule. */
export const dueAt = (m) => m.review?.due ?? (m.created || 0) + DAY;

/** Highlights and notes due now, across all books: [{book, mark}], the most overdue first, at most PER_DAY. */
export function dueMarks(books, now = Date.now()) {
  const out = [];
  for (const b of books) for (const m of b.marks || []) {
    if ((m.highlight || m.note) && (m.text || m.note) && dueAt(m) <= now) out.push({ book: b, mark: m });
  }
  out.sort((a, c) => dueAt(a.mark) - dueAt(c.mark));
  return out.slice(0, PER_DAY);
}

/** After a review: remembered moves it further out; "again" brings it back tomorrow. */
export function schedule(m, remembered, now = Date.now()) {
  const step = remembered ? Math.min((m.review?.step ?? 0) + 1, STEPS.length - 1) : 0;
  m.review = { step, due: now + STEPS[step] * DAY - 3600e3, seen: now };
  return STEPS[step];
}
