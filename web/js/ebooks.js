// Books that arrive as text rather than PDF pages: EPUB files, Project Gutenberg plain text and web
// articles. Each becomes {title, author, sections: [{title, paragraphs}]}, and paginate() turns that
// into pages of text with a chapter at each section.
import { unzipSync, strFromU8 } from '../vendor/fflate/fflate.mjs';
import { headingOf } from './chapters.js';

const PAGE_CHARS = 2400; // about a printed page

const clean = (s) => s.replace(/[­↩︎️]/g, '').replace(/[ \t\r\n ]+/g, ' ').trim();

// ---------- EPUB ----------

const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'dt', 'dd', 'td', 'th',
  'figcaption', 'div', 'section', 'article', 'header', 'footer', 'aside', 'tr', 'table', 'ul', 'ol', 'dl', 'body', 'hgroup', 'address', 'center']);
// Parts of a book that aren't read aloud.
const SKIP_TYPES = /\b(imprint|colophon|copyright-page|toc|loi|lot|landmarks|page-list|index|titlepage|halftitlepage|cover|endnotes|footnotes|rearnotes|footnote|endnote)\b/;

function parseXML(text, type = 'application/xhtml+xml') {
  let doc = new DOMParser().parseFromString(text, type);
  if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
  return doc;
}

const epubType = (el) => (el.getAttribute?.('epub:type') || el.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') || '');
const localName = (el) => (el.localName || el.nodeName || '').toLowerCase();

/** Resolves `href` against the folder of `base` (paths inside the zip). */
function resolvePath(base, href) {
  const parts = base.split('/').slice(0, -1);
  for (const p of decodeURIComponent(href).split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

/** {title, author, sections}. */
export function readEpub(bytes) {
  const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), {
    filter: (f) => /\.(xml|opf|ncx|x?html?)$/i.test(f.name),
  });
  const text = (name) => (files[name] ? strFromU8(files[name]) : null);
  const container = text('META-INF/container.xml');
  if (!container) throw new Error('This isn’t an EPUB book (or it’s damaged).');
  const opfPath = parseXML(container, 'application/xml').getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
  const opf = opfPath && text(opfPath);
  if (!opf) throw new Error('This EPUB has no table of contents file.');
  const pkg = parseXML(opf, 'application/xml');
  const meta = (tag) => clean(pkg.getElementsByTagNameNS('*', tag)[0]?.textContent || '');
  const manifest = new Map();
  for (const it of pkg.getElementsByTagName('item')) {
    manifest.set(it.getAttribute('id'), { href: resolvePath(opfPath, it.getAttribute('href')), type: it.getAttribute('media-type'), props: it.getAttribute('properties') || '' });
  }
  const spine = [...pkg.getElementsByTagName('itemref')].map((r) => manifest.get(r.getAttribute('idref'))).filter((m) => m && /html/.test(m.type || 'html'));

  // Chapter titles from the table of contents: path (+ #anchor) → title.
  const toc = new Map();
  const add = (path, title) => {
    title = clean(title);
    // "I hope Mr. Bingley will like it. CHAPTER II." (a picture's caption before the heading) → "CHAPTER II."
    const h = title.match(/(?:^|[\s.”"])((?:chapter|part|book|act|letter|section)\s+[\divxlc]+\b.*)$/i);
    if (h && h.index > 0) title = h[1];
    // A contents page isn't a chapter (its list isn't read).
    if (!title || toc.has(path) || /^(table of )?contents\.?$/i.test(title)) return;
    toc.set(path, title);
  };
  const nav = [...manifest.values()].find((m) => /\bnav\b/.test(m.props));
  if (nav && text(nav.href)) {
    const d = parseXML(text(nav.href));
    const navs = [...d.getElementsByTagName('nav')];
    const tocNav = navs.find((n) => /\btoc\b/.test(epubType(n))) || navs[0];
    for (const a of tocNav ? tocNav.getElementsByTagName('a') : []) {
      const href = a.getAttribute('href');
      if (href) add(resolvePath(nav.href, href), a.textContent);
    }
  }
  if (!toc.size) {
    const ncxId = pkg.getElementsByTagName('spine')[0]?.getAttribute('toc');
    const ncx = ncxId && manifest.get(ncxId);
    if (ncx && text(ncx.href)) {
      const d = parseXML(text(ncx.href), 'application/xml');
      for (const np of d.getElementsByTagName('navPoint')) {
        const label = np.getElementsByTagName('text')[0]?.textContent;
        const src = np.getElementsByTagName('content')[0]?.getAttribute('src');
        if (src) add(resolvePath(ncx.href, src), label);
      }
    }
  }

  const sections = [];
  let current = null;
  // Older Gutenberg books have their license text in the book itself: reading stops where it starts.
  let ended = false;
  const push = (t) => {
    if (ended) return;
    const end = t.search(/(\*{3}\s*)?\bEND OF (THE |THIS )?PROJECT GUTENBERG/i);
    if (end >= 0) { ended = true; t = t.slice(0, end).trim(); }
    const start = t.match(/\*{3}\s*START OF[^*]*\*{3}/i);
    if (start) t = t.slice(start.index + start[0].length).trim();
    else if (/^The Project Gutenberg E-?(Book|text)\b/i.test(t) && /no cost|restrictions/i.test(t)) return;
    if (t && !/^(back|top|contents|↩︎?)$/i.test(t) && !isCredit(t)) current.paragraphs.push(t);
  };
  const start = (title) => { current = { title: title || '', paragraphs: [] }; sections.push(current); };
  for (const item of spine) {
    const src = text(item.href);
    if (!src) continue;
    const doc = parseXML(src);
    const body = doc.getElementsByTagName('body')[0];
    if (!body) continue;
    if (SKIP_TYPES.test(epubType(body)) || /(^|\/)(toc|nav|cover|titlepage|imprint|colophon|uncopyright|copyright|loi)\.x?html?$/i.test(item.href)) continue;
    // Gutenberg's license text and footnote numbers aren't read.
    for (const el of [...body.getElementsByTagName('*')]) {
      if (!el.isConnected) continue;
      const id = el.getAttribute('id') || '';
      const type = epubType(el);
      const name = localName(el);
      if (/^pg-(header|footer)$/.test(id) || SKIP_TYPES.test(type) || /\bnoteref\b/.test(type) ||
        ['script', 'style', 'nav', 'svg', 'math', 'sup'].includes(name) && !(name === 'sup' && !el.getElementsByTagName('a').length)) el.remove();
      else if (name === 'img') {
        // A decorated first letter drawn as a picture keeps its letter ("M" of "MR. BENNET").
        const alt = (el.getAttribute('alt') || '').trim();
        el.replaceWith(doc.createTextNode(alt.length <= 2 ? alt : ''));
      }
    }
    // A list of links within the book (a contents page) isn't read.
    for (const el of [...body.getElementsByTagName('*')]) {
      if (!el.isConnected || !['p', 'div', 'table', 'ul', 'ol', 'blockquote', 'section'].includes(localName(el))) continue;
      const all = clean(el.textContent).length;
      if (all < 40) continue;
      let linked = 0;
      for (const a of el.getElementsByTagName('a')) if (!/^[a-z]+:/i.test(a.getAttribute('href') || '')) linked += clean(a.textContent).length;
      if (linked / all > 0.6 && el.getElementsByTagName('a').length >= 3) el.remove();
    }
    const fileTitle = toc.get(item.href);
    if (fileTitle || !current) start(fileTitle || '');
    walk(body, item.href);
  }

  function walk(el, path) {
    for (const child of el.children) {
      const id = child.getAttribute('id');
      const anchorTitle = id && toc.get(`${path}#${id}`);
      if (anchorTitle && current.paragraphs.length) start(anchorTitle);
      else if (anchorTitle && !current.title) current.title = anchorTitle;
      const name = localName(child);
      const hasBlocks = [...child.children].some((c) => BLOCKS.has(localName(c)));
      if (BLOCKS.has(name) && !hasBlocks) {
        const t = clean(child.textContent);
        if (t) push(t);
      } else if (hasBlocks) walk(child, path);
      else if (name === 'br') { /* nothing */ }
      else {
        const t = clean(child.textContent);
        if (t) push(t);
      }
    }
  }

  return {
    title: meta('title') || 'Untitled book',
    author: meta('creator'),
    sections: sections.filter((s) => s.paragraphs.join('').length > 0),
    cover: epubCover(bytes, pkg, manifest),
  };
}

/** The book's cover picture as a Blob, or null. */
function epubCover(bytes, pkg, manifest) {
  try {
    const items = [...manifest.entries()];
    const isImage = (m) => /^image\/(jpeg|png|gif|webp)/.test(m?.type || '');
    let item = items.find(([, m]) => /\bcover-image\b/.test(m.props) && isImage(m))?.[1];
    if (!item) {
      const id = [...pkg.getElementsByTagName('meta')].find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
      if (id && isImage(manifest.get(id))) item = manifest.get(id);
    }
    if (!item) item = items.find(([id, m]) => isImage(m) && /cover/i.test(id + ' ' + m.href))?.[1];
    if (!item) return null;
    const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { filter: (f) => f.name === item.href });
    const data = files[item.href];
    return data && data.length > 100 && data.length < 8e6 ? new Blob([data], { type: item.type }) : null;
  } catch {
    return null;
  }
}

// "Produced by Daniel Lazarus, Jonesey, and David Widger": a Gutenberg credit line, not part of the book.
const isCredit = (t) => t.length < 300 && /^(produced|transcribed|e-?text prepared|prepared|updated editions?) by\b/i.test(t);

// ---------- Plain text (Project Gutenberg) ----------

/** {title, author, sections} from a plain-text book, leaving out Project Gutenberg's license text. */
export function readPlainText(raw, fallbackTitle = 'Untitled book') {
  let t = raw.replace(/\r\n?/g, '\n').replace(/^﻿/, '');
  const head = t.slice(0, 6000);
  const title = head.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || fallbackTitle;
  const author = head.match(/^Author:\s*(.+)$/m)?.[1]?.trim() || '';
  const s = t.search(/^\*{3}\s*START OF.*$/m);
  if (s >= 0) t = t.slice(t.indexOf('\n', s) + 1);
  const e = t.search(/^\*{3}\s*END OF/m);
  if (e >= 0) t = t.slice(0, e);
  const paragraphs = t.split(/\n\s*\n/).map((p) => clean(p)).filter((p) => p && !/^[*\s]+$/.test(p) && !isCredit(p));
  return { title, author, sections: sectionsFromParagraphs(paragraphs) };
}

/** Starts a section at each chapter heading ("CHAPTER 1. Loomings."), leaving out a table of contents. */
function sectionsFromParagraphs(paragraphs) {
  const heads = paragraphs.map((p) => (p.length < 120 ? headingOf(p) : null));
  // Lines of a contents list: headings with almost nothing between them. A run of three or more is
  // dropped, with what's between (and a "Contents" line just before it).
  const drop = new Set();
  let i = 0;
  while (i < paragraphs.length) {
    if (!heads[i]) { i++; continue; }
    const run = [i];
    let j = i + 1, gap = 0;
    while (j < paragraphs.length) {
      if (heads[j]) { if (gap < 300) { run.push(j); gap = 0; j++; continue; } break; }
      gap += paragraphs[j].length;
      if (gap >= 300) break;
      j++;
    }
    if (run.length >= 3) {
      const last = run[run.length - 1];
      for (let k = run[0]; k <= last; k++) drop.add(k);
      // Short lines right after the last heading are still the list ("Epilogue", "Etymology.").
      let k = last + 1;
      while (k < paragraphs.length && !heads[k] && paragraphs[k].length < 60) drop.add(k++);
      if (run[0] > 0 && /^(table of )?contents\.?$/i.test(paragraphs[run[0] - 1])) drop.add(run[0] - 1);
      i = Math.max(k, last + 1);
    } else i = j;
  }
  const sections = [{ title: '', paragraphs: [] }];
  paragraphs.forEach((p, k) => {
    if (drop.has(k)) return;
    if (heads[k]) sections.push({ title: heads[k].title, paragraphs: [p] });
    else sections[sections.length - 1].paragraphs.push(p);
  });
  return sections.filter((s) => s.paragraphs.length);
}

// ---------- Web articles ----------

/** {title, author, sections} from a web page's HTML: the main text, without menus and adverts. */
export function readArticle(html, url = '') {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = clean(doc.querySelector('meta[property="og:title"]')?.content || doc.querySelector('h1')?.textContent || doc.title || 'Article');
  const author = clean(doc.querySelector('meta[name="author"]')?.content || '');
  doc.querySelectorAll('script, style, noscript, nav, header, footer, aside, form, button, iframe, svg, figure, [role="navigation"], [aria-hidden="true"], .ad, .ads, .advert, .share, .social, .related, .comments, .newsletter').forEach((e) => e.remove());
  // The block with the most paragraph text is the article.
  let best = doc.querySelector('article, [itemprop="articleBody"], main');
  if (!best || textOfParagraphs(best) < 500) {
    let score = 0;
    for (const el of doc.querySelectorAll('div, section, main, article, td')) {
      const sc = textOfParagraphs(el, true);
      if (sc > score) { score = sc; best = el; }
    }
  }
  best ||= doc.body;
  const paragraphs = [...best.querySelectorAll('p, h2, h3, h4, li, blockquote, pre')]
    .filter((el) => !el.parentElement.closest('li, blockquote'))
    .map((el) => clean(el.textContent))
    .filter((t) => t.length > 1);
  if (!paragraphs.length && best.textContent) paragraphs.push(...best.textContent.split(/\n\s*\n/).map(clean).filter(Boolean));
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  return { title, author: author || host, sections: [{ title: '', paragraphs: [title, ...paragraphs.filter((p) => p !== title)] }] };
}

/** Paragraph text directly inside an element (its own <p>s, not those of nested blocks). */
function textOfParagraphs(el, direct = false) {
  let n = 0;
  for (const p of el.querySelectorAll(direct ? ':scope > p' : 'p')) n += p.textContent.length;
  return n;
}

/** Pasted text: paragraphs at blank lines (or at single line breaks if there are no blank lines). */
export function readPasted(text) {
  const t = text.replace(/\r\n?/g, '\n').trim();
  const parts = /\n\s*\n/.test(t) ? t.split(/\n\s*\n/) : t.split('\n');
  const paragraphs = parts.map(clean).filter(Boolean);
  const first = paragraphs[0] || 'Pasted text';
  const title = first.length <= 90 ? first : first.split(/(?<=[.!?])\s/)[0].slice(0, 80) + '…';
  return { title, author: '', sections: sectionsFromParagraphs(paragraphs) };
}

// ---------- Pages ----------

/** {pages: [text], chapters: [{title, page}]}: about a printed page each, a new page at each chapter. */
export function paginate({ sections }) {
  const pages = [];
  const chapters = [];
  for (const s of sections) {
    let paras = s.paragraphs.slice();
    // The chapter's name is read at its start, unless the text already begins with it.
    const key = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (s.title && !paras.slice(0, 3).some((p) => key(p).includes(key(s.title)) || key(s.title).includes(key(p)))) paras.unshift(s.title);
    if (s.title && sections.length > 1) chapters.push({ title: s.title, page: pages.length });
    let page = [];
    let size = 0;
    for (let p of paras) {
      // Very long paragraphs are split at a sentence end so a page stays a page.
      while (p.length > PAGE_CHARS * 1.5) {
        const cut = p.slice(0, PAGE_CHARS).search(/[.!?]["”’)]?\s[^.!?]*$/);
        const at = cut > PAGE_CHARS / 3 ? cut + 1 : PAGE_CHARS;
        if (page.length) { pages.push(page.join('\n\n')); page = []; size = 0; }
        pages.push(p.slice(0, at).trim());
        p = p.slice(at).trim();
      }
      if (size && size + p.length > PAGE_CHARS) { pages.push(page.join('\n\n')); page = []; size = 0; }
      page.push(p);
      size += p.length + 2;
    }
    if (page.length) pages.push(page.join('\n\n'));
  }
  if (!pages.length) pages.push('');
  return { pages, chapters };
}
