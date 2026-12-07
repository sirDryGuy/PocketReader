// Front and back matter: the cover, copyright page, contents and dedication before a book starts, and
// the notes, index and "about the author" after it ends. Found from the chapter titles (and, for the
// pages before the first chapter, their text), so reading can start at chapter 1 and stop before the index.

const FRONT = /^(cover|title( page)?|half[- ]?title|copyright|contents|table of contents|dedication|epigraph|praise( for)?|also by|other (books|titles) by|books by|about the (publisher|book)|front ?matter|frontispiece|imprint|list of (illustrations|figures|tables|maps)|maps?|illustrations)\b/i;
const BACK = /^(index|general index|notes|endnotes|notes on (the )?sources|bibliography|references|works cited|sources|further reading|selected bibliography|glossary|acknowledge?ments?|about the authors?|about the translator|also by|other (books|titles) by|books by|credits|permissions|photo credits|illustration credits|colophon|reading group guide|discussion questions|a conversation with|copyright|back ?matter|end of (the )?project gutenberg|the full project gutenberg license)\b/i;
const FRONT_TEXT = /all rights reserved|\bISBN\b|copyright\s*(©|\(c\)|\d{4})|©\s*\d{4}|library of congress|printed in|first (published|edition)|^\s*contents\s*$/im;

const clean = (t) => String(t || '').replace(/^[\s\d.:_-]+(?=\D)/, '').replace(/[“”"']/g, '').trim();

/**
 * Where the book itself starts and ends: {start, end, front: [titles], back: [titles]} (end is the
 * first page not to read), or null when nothing looks like front or back matter.
 * `quickText(page)` gives a page's text without OCR.
 */
export async function findMatter(book, quickText) {
  const ch = book.chapters || [];
  if (ch.length < 2) return null;
  const front = [], back = [];
  let i = 0;
  for (; i < ch.length - 1; i++) {
    const t = clean(ch[i].title);
    if (FRONT.test(t)) { front.push(ch[i].title); continue; }
    // The pages before the first heading (named "Beginning"): front matter if short and they read like it.
    if (i === 0 && ch[0].title === 'Beginning') {
      const pages = ch[1].page - ch[0].page;
      if (pages <= Math.max(3, book.pageCount * 0.12)) {
        let text = '';
        for (let p = ch[0].page; p < ch[1].page && p < ch[0].page + 12; p++) text += '\n' + ((await quickText(p)) || '');
        const letters = (text.match(/\p{L}/gu) || []).length;
        if (FRONT_TEXT.test(text) || letters < 400) { front.push(ch[i].title); continue; }
      }
    }
    break;
  }
  let j = ch.length - 1;
  for (; j > i; j--) {
    const t = clean(ch[j].title);
    if (BACK.test(t)) { back.unshift(ch[j].title); continue; }
    break;
  }
  const start = ch[i].page;
  const end = j + 1 < ch.length ? ch[j + 1].page : book.pageCount;
  if (start <= 0 && end >= book.pageCount) return null;
  if (end <= start) return null;
  return { start, end, front, back };
}
