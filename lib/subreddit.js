// Subreddits: find every post back to a chosen date; each post is then saved like a thread.
// No chrome.* calls in here, so the tests can run all of it directly.
import { fromEpoch, fmtInt, oneLine, slug, pad, SIZE_MARK } from './util.js';

// Reddit's top-post lists and how far back each reaches, in days.
const TOP_WINDOWS = [['week', 7], ['month', 30], ['year', 365], ['all', Infinity]];
const TOP_NAMES = { week: 'the past week', month: 'the past month', year: 'the past year', all: 'all time' };

// /r/NAME, optionally with a sort tab (/new, /top, ...). Multireddits (/r/a+b) work too.
// Anything deeper (/r/NAME/comments/..., /r/NAME/wiki) is not a subreddit front page.
export function parseSubredditUrl(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (!/(^|\.)reddit\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/r\/([A-Za-z0-9_]{2,21}(?:\+[A-Za-z0-9_]{2,21})*)(?:\/(?:hot|new|top|rising|controversial|best))?\/?$/i);
  return m ? { name: m[1], origin: u.origin } : null;
}

// Addresses without the site part: the request is made from inside the Reddit tab, so it goes to
// whichever Reddit (www, old) that tab is on.
export function listPath(sr, list, after) {
  return `/r/${sr.name}/${list.sort}.json?limit=100&raw_json=1` + (list.t ? `&t=${list.t}` : '') + (after ? `&after=${after}` : '');
}

// The subreddit's own page for a list, used when Reddit refuses the list as data.
export function feedStart(sr, list) {
  return list.t ? `/r/${sr.name}/${list.sort}/?t=${list.t}` : `/r/${sr.name}/${list.sort}/`;
}

// Reddit's page gives times like 2026-11-18T14:03:00.123000+0000; returns seconds since 1970, or null.
export function parseRedditTime(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) {
    const n = Number(t);
    return n > 1e11 ? Math.floor(n / 1000) : n;
  }
  const ms = Date.parse(t.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return isNaN(ms) ? null : Math.floor(ms / 1000);
}

// The subreddit header read from its page -> the fields the index shows. Null if there's nothing.
export function aboutFromPage(a, name) {
  if (!a) return null;
  const title = String(a.title || '').trim();
  const members = String(a.subscribers ?? '').replace(/[,\s]/g, '');
  const out = {
    title: title && title.replace(/^r\//i, '').toLowerCase() !== String(name).toLowerCase() ? title : '',
    public_description: String(a.description || '').trim(),
    subscribers: members !== '' && isFinite(Number(members)) ? Number(members) : null,
  };
  return out.title || out.public_description || out.subscribers != null ? out : null;
}

// Posts read from Reddit's page -> the same shape as Reddit's post-list data.
export function feedToListing(posts) {
  const num = (x) => (x === '' || x == null || !isFinite(Number(x)) ? null : Number(x));
  const children = [];
  for (const p of posts || []) {
    const id = (String(p.id || '').match(/^t3_([a-z0-9]+)$/i)?.[1] || String(p.permalink || '').match(/\/comments\/([a-z0-9]+)/i)?.[1] || '').toLowerCase();
    if (!id) continue;
    children.push({ kind: 't3', data: {
      id, name: `t3_${id}`, title: p.title || '', author: p.author || '', subreddit_name_prefixed: p.subreddit || '',
      score: num(p.score), num_comments: num(p.comments), created_utc: parseRedditTime(p.created), permalink: p.permalink || '',
      url: p.link || '', link_flair_text: p.flair || '', over_18: !!p.nsfw, stickied: !!p.pinned,
    } });
  }
  return { kind: 'Listing', data: { after: null, children } };
}

// '2026-11-26' -> the start of that day in local time, as seconds since 1970. Null if not a real past date.
export function sinceFromDate(text, nowMs = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1 || d.getTime() > nowMs) return null;
  return Math.floor(d.getTime() / 1000);
}

export function newRun(sr, since, sinceLabel) {
  return {
    sr, since, sinceLabel, about: null, posts: [], seen: new Set(), listed: 0, newOldest: null,
    newEnd: '', topLists: [], listErrors: [], width: 3, stopNote: '', mode: 'page',
    moreRefused: {}, // { text, at }: Reddit refused a request for more comments (text = what it said, at = post number)
  };
}

// One page of a post list. Keeps the posts from `since` on that aren't in yet.
// `oldest` ignores pinned posts, which can be older than everything around them. Reddit's page
// doesn't always mark pinned posts, so for it (o.oldestIsLast) `oldest` is the page's last post.
export function ingestListing(run, json, via, o = {}) {
  const d = json?.data;
  if (!d || !Array.isArray(d.children)) throw new Error('unexpected reply for the post list');
  let added = 0;
  let count = 0;
  let oldest = null;
  let lastAt = null;
  for (const ch of d.children) {
    const x = ch && ch.data;
    if (!x || ch.kind !== 't3' || !x.id) continue;
    count++;
    const at = x.created_utc == null ? NaN : Number(x.created_utc);
    if (isFinite(at)) lastAt = at;
    if (!x.stickied && isFinite(at) && (oldest == null || at < oldest)) oldest = at;
    if (!(at >= run.since) || run.seen.has(x.id)) continue;
    run.seen.add(x.id);
    run.posts.push({ d: x, via, num: 0, file: '', result: null });
    added++;
  }
  return { added, count, oldest: o.oldestIsLast ? lastAt : oldest, after: d.after || null };
}

// When the newest-posts list runs out before the chosen date, which top-post lists can still turn
// up posts from the gap: each one that reaches back past where the newest list stopped, up to the
// first that reaches the chosen date.
export function topListsFor(newOldest, since, nowSec) {
  if (newOldest == null || newOldest <= since) return [];
  const out = [];
  for (const [t, days] of TOP_WINDOWS) {
    const start = nowSec - days * 86400;
    if (start >= newOldest) continue;
    out.push(t);
    if (start <= since) break;
  }
  return out;
}

// Newest first, numbered [1], [2], ... with a file name each.
export function numberPosts(run) {
  run.posts.sort((a, b) => (Number(b.d.created_utc) || 0) - (Number(a.d.created_utc) || 0));
  run.width = Math.max(3, String(run.posts.length).length);
  run.posts.forEach((p, i) => {
    p.num = i + 1;
    p.file = `posts/${pad(p.num, run.width)}_${slug(p.d.title, 50) || p.d.id}.md`;
  });
}

export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  if (m < 60) return `about ${m} min`;
  return `about ${Math.floor(m / 60)} h ${m % 60} min`;
}

export const topName = (t) => TOP_NAMES[t] || t;

export function viaLabel(via) {
  if (!via || via === 'new') return '';
  const t = String(via).replace(/^top-/, '');
  return `found in Reddit's top posts of ${TOP_NAMES[t] || t}`;
}

const plural = (n, word) => `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;
const points = (score) => (score == null || score === '' ? '' : `${fmtInt(score)} pt${Math.abs(Number(score)) === 1 ? '' : 's'}`);

function runNote(run) {
  const since = run.sinceLabel;
  const gone = 'Posts that were deleted or removed are not listed.';
  if (run.newEnd === 'date') return `This is every post Reddit lists from ${since} on. ${gone}`;
  if (run.newEnd === 'all' && run.mode === 'page') {
    return `Reddit's page for this subreddit stopped offering more posts after ${fmtInt(run.listed)} ` +
      `(back to ${fromEpoch(run.newOldest) || 'the oldest here'}), before ${since}. That usually means there are no older posts. ${gone}`;
  }
  if (run.newEnd === 'all') return `Reddit's list for this subreddit ends before ${since}, so this is every post it lists. ${gone}`;
  if (run.newEnd === 'cap') {
    const reach = fromEpoch(run.newOldest);
    const lists = run.topLists.map((t) => TOP_NAMES[t]).join(', ');
    let note = `Reddit only lists a subreddit's newest ~1,000 posts, and here they reach back only to ${reach}. `;
    note += lists
      ? `Older posts back to ${since} were looked for in Reddit's top-post lists (${lists}), which hold only the most ` +
        `upvoted ones, so less popular posts from before ${reach} are missing.`
      : `Posts from before ${reach} are missing.`;
    if (run.listErrors.length) note += " Some of those lists couldn't be read.";
    return note;
  }
  if (run.newEnd === 'error') {
    return `Reddit stopped answering while RedAnt was listing posts, so posts older than ${fromEpoch(run.newOldest) || 'the ones here'} may be missing.`;
  }
  if (run.newEnd === 'stopped') return 'You stopped RedAnt while it was still listing posts, so older posts may be missing.';
  return '';
}

// The file to hand over for a subreddit: what was asked for, what was saved, and one line per post
// pointing at its file. o: { version, capturedAt, sourceUrl, pictureFiles, totals }
export function renderIndex(run, o) {
  const a = run.about || {};
  const saved = run.posts.filter((p) => p.result?.ok);
  const comments = saved.reduce((sum, p) => sum + (p.result.comments || 0), 0);
  const fromTop = run.posts.filter((p) => p.via && p.via !== 'new').length;
  const L = [];

  L.push(`# r/${run.sr.name}: subreddit snapshot`, '', SIZE_MARK, '');
  L.push(`Saved by RedAnt ${o.version} on ${o.capturedAt}. Posts are numbered from newest [1] to oldest. Each post, ` +
    'with its comments, is its own file in the posts folder (the file is named at the end of its line below). ' +
    'Picture files are in the images folder.', '');

  const facts = [];
  facts.push(['Subreddit', `r/${run.sr.name}${a.title ? ` — ${oneLine(a.title)}` : ''}`]);
  facts.push(['About', oneLine(a.public_description)]);
  facts.push(['Members', a.subscribers != null ? fmtInt(a.subscribers) : '']);
  facts.push(['Created', fromEpoch(a.created_utc)]);
  facts.push(['Flags', [a.over18 && 'NSFW', a.quarantine && 'quarantined'].filter(Boolean).join(', ')]);
  facts.push(['Asked for', `every post from ${run.sinceLabel} (the start of that day, local time) until this was saved`]);
  facts.push(['Found', `${plural(run.posts.length, 'post')}${fromTop ? ` (${fmtInt(fromTop)} of them only through Reddit's top-post lists)` : ''}`]);
  let savedText = `${plural(saved.length, 'post')} with ${plural(comments, 'comment')} and ${plural(o.pictureFiles || 0, 'picture file')}`;
  const times = saved.map((p) => Number(p.d.created_utc)).filter((x) => isFinite(x) && x > 0);
  if (times.length) savedText += `, from ${fromEpoch(Math.max(...times))} back to ${fromEpoch(Math.min(...times))}`;
  facts.push(['Saved', savedText]);
  const notSaved = run.posts.length - saved.length;
  facts.push(['Not saved', notSaved ? `${plural(notSaved, 'post')}, marked NOT SAVED below` : '']);
  const tot = o.totals;
  if (tot && saved.length) {
    facts.push(['All post files together', `${fmtInt(tot.lines)} lines · ${fmtInt(tot.words)} words · ${fmtInt(tot.chars)} characters`]);
  }
  if (run.mode === 'data') {
    facts.push(['How the list was read', "as data from Reddit, because RedAnt couldn't read the subreddit's own page"]);
  }
  const mr = run.moreRefused || {};
  if (mr.text != null) {
    facts.push(['Comments cut short', `Reddit refused RedAnt's requests for more comments at post [${mr.at}] (${mr.text}), ` +
      'so RedAnt stopped asking. From there on, a big thread has only the comments Reddit sends at first (up to about 500); ' +
      'those posts say "not all could be loaded" below.']);
  }
  facts.push(['Note', runNote(run)]);
  facts.push(['Stopped', run.stopNote]);
  facts.push(['Source', o.sourceUrl]);
  for (const [k, v] of facts) if (v) L.push(`- **${k}:** ${v}`);

  L.push('', '## Posts (newest first)', '');
  if (!run.posts.length) L.push(`_(no posts from ${run.sinceLabel} on)_`, '');
  for (const p of run.posts) {
    const x = p.d;
    const bits = [fromEpoch(x.created_utc), x.author ? `u/${x.author}` : '', points(x.score)];
    if (p.result?.ok) {
      bits.push(`${plural(p.result.comments || 0, 'comment')} saved${p.result.partial ? ' (not all could be loaded)' : ''}`);
      if (p.result.pictures) bits.push(plural(p.result.pictures, 'picture'));
    } else if (x.num_comments != null) {
      bits.push(`${plural(Number(x.num_comments) || 0, 'comment')} on Reddit`);
    }
    if (x.link_flair_text) bits.push(`flair: ${oneLine(x.link_flair_text)}`);
    if (x.over_18) bits.push('NSFW');
    if (x.stickied) bits.push('pinned');
    bits.push(viaLabel(p.via));
    const where = p.result?.ok
      ? p.file
      : `NOT SAVED (${p.result?.error || 'RedAnt stopped before this post'})${x.permalink ? ` · https://www.reddit.com${x.permalink}` : ''}`;
    L.push(`- **[${p.num}]** ${oneLine(x.title) || '(untitled)'} · ${bits.filter(Boolean).join(' · ')} → ${where}`);
  }
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
