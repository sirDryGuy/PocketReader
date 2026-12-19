// Feeds: follow a blog or news site and its new posts arrive as short books in Up next, ready to
// listen to like a podcast. Reads RSS, Atom and JSON Feed.
//
// Many sites only share their feed with other websites' pages, not with apps like this one. Then the
// feed is read through rss2json.com, a free service that fetches it and passes it on.

const RELAY = 'https://api.rss2json.com/v1/api.json?rss_url=';
const COMMON = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'];

const text = (el, sel) => el.querySelector(sel)?.textContent?.trim() || '';

/** A feed's title and posts, newest first: {title, items: [{id, title, link, date, html, author}]}. */
export function parseFeed(body, url = '') {
  const t = body.trim();
  if (t.startsWith('{')) {
    const j = JSON.parse(t);
    if (j.items && j.feed) { // rss2json
      return { title: j.feed.title || url, items: j.items.map((x) => ({ id: x.guid || x.link || x.title, title: x.title || 'Post', link: x.link || '', date: Date.parse(x.pubDate) || 0, html: x.content || x.description || '', author: x.author || '' })) };
    }
    if (j.version?.includes('jsonfeed')) {
      return { title: j.title || url, items: (j.items || []).map((x) => ({ id: x.id || x.url, title: x.title || 'Post', link: x.url || '', date: Date.parse(x.date_published) || 0, html: x.content_html || x.content_text || x.summary || '', author: x.authors?.[0]?.name || '' })) };
    }
    throw new Error('That isn’t a feed.');
  }
  const doc = new DOMParser().parseFromString(t, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('That isn’t a feed.');
  const root = doc.documentElement;
  let items;
  if (root.localName === 'feed') { // Atom
    items = [...root.getElementsByTagName('entry')].map((e) => ({
      id: text(e, 'id') || e.querySelector('link')?.getAttribute('href') || text(e, 'title'),
      title: text(e, 'title') || 'Post',
      link: (e.querySelector('link[rel="alternate"]') || e.querySelector('link'))?.getAttribute('href') || '',
      date: Date.parse(text(e, 'published') || text(e, 'updated')) || 0,
      html: text(e, 'content') || text(e, 'summary'),
      author: text(e, 'author > name'),
    }));
    return { title: text(root, ':scope > title') || url, items: items.sort((a, b) => b.date - a.date) };
  }
  if (root.localName !== 'rss' && root.localName !== 'RDF') throw new Error('That isn’t a feed.');
  items = [...root.getElementsByTagName('item')].map((e) => {
    const encoded = e.getElementsByTagNameNS('http://purl.org/rss/1.0/modules/content/', 'encoded')[0]?.textContent || '';
    const creator = e.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'creator')[0]?.textContent || '';
    return {
      id: text(e, 'guid') || text(e, 'link') || text(e, 'title'),
      title: text(e, 'title') || 'Post',
      link: text(e, 'link'),
      date: Date.parse(text(e, 'pubDate')) || Date.parse(e.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'date')[0]?.textContent || '') || 0,
      html: encoded.length > text(e, 'description').length ? encoded : text(e, 'description'),
      author: creator || text(e, 'author'),
    };
  });
  const channel = root.querySelector('channel') || root;
  return { title: text(channel, ':scope > title') || url, items: items.sort((a, b) => b.date - a.date) };
}

async function get(url) {
  const r = await fetch(url, { mode: 'cors' });
  if (!r.ok) throw new Error(`The site answered ${r.status}.`);
  return r.text();
}

/** The feed linked from a web page (<link rel="alternate" type="application/rss+xml">). */
function feedLinkIn(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const l = doc.querySelector('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"], link[rel="alternate"][type*="feed+json"]');
  if (!l) return null;
  try { return new URL(l.getAttribute('href'), base).href; } catch { return null; }
}

/**
 * Fetches a feed from its address, or from a site's address (finding its feed). Returns
 * {url (the feed's own address), title, items, relayed (read through rss2json)}.
 */
export async function fetchFeed(input) {
  let url = input.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  // 1. Straight from the site.
  try {
    const body = await get(url);
    try { return { url, ...parseFeed(body, url), relayed: false }; } catch {}
    const link = feedLinkIn(body, url);
    if (link) {
      try { return { url: link, ...parseFeed(await get(link), link), relayed: false }; } catch {}
      return relayed(link);
    }
  } catch {}
  // 2. Through the relay: the address itself, then the usual places for a feed.
  try { return await relayed(url); } catch {}
  const origin = new URL(url).origin;
  for (const path of COMMON) {
    try { return await relayed(origin + path); } catch {}
  }
  throw new Error('Couldn’t find a feed there. Try the site’s feed address (it often ends in /feed or /rss).');
}

async function relayed(url) {
  const r = await fetch(RELAY + encodeURIComponent(url));
  if (!r.ok) throw new Error(`The feed reader answered ${r.status}.`);
  const j = await r.json();
  if (j.status !== 'ok') throw new Error(j.message || 'Not a feed.');
  return { url, ...parseFeed(JSON.stringify(j), url), relayed: true };
}

/** Posts not seen before (newest first), at most `max`. */
export function newItems(feed, seen, max = 3) {
  const s = new Set(seen || []);
  return feed.items.filter((x) => x.id && !s.has(x.id)).slice(0, max);
}
